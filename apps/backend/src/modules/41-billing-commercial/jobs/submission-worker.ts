// apps/backend/src/modules/41-billing-commercial/jobs/submission-worker.ts - send queued commercial submissions through the platform
// ClearinghouseTransport (ADR-0053 D10, ADR-0100 D4/D5/D9). Mirrors M23's `transportUpload` posture:
//   - ONE path: `binding.transport.submitClaim`. No direct-to-payer channel, no fallback. `CLEARINGHOUSE_VENDOR` unset
//     (`binding.vendor === null`) means nothing is sent and the tick FAILS while anything is waiting (never a silent skip).
//   - the send gate is judged AGAIN at send time on the current facts (an authorization voided or an enrollment ended since the
//     request); a refusal ends the submission as `failed` and the claim stays `ready`.
//   - `submitted` is written only from the transport's receipt, in the same transaction as the submission's `sent`, the history row and
//     `m41.claim.submitted`. A degraded answer never moves the claim.
//   - the attempt store behind the transport is the idempotency authority (D6). The transport key is ONE per claim (`m41.claim.<claimId>`)
//     and the payload is deterministic across the claim's whole lineage of submissions (interchange number and stamp are copied from the
//     first), so a retry, a re-lease after a crash, or a second submission row all REPLAY the original receipt instead of filing twice.
//
// AMBIGUITY. A send is ambiguous once an attempt may have reached the transport without a definite answer. The worker marks
// `transport_call_started_at` just before the call and clears it only on a definite answer; a lease that finds it still set knows the
// previous attempt was interrupted and sets the sticky `ambiguous` flag. An ambiguous submission NEVER ends `failed`: every way out
// (exhausted attempts, a later refusal, a fault after the transport accepted, a throwing transport, CH_IN_DOUBT) ends `in_doubt`, which
// is never resent automatically and has a human exit (`reconcile`) or is resolved by a later acknowledgment. Only a definite
// refusal BEFORE any send, or a definite CH_UNAVAILABLE, may fail or requeue a submission that was never ambiguous.
// The 837I (it carries the member id) exists only in a local variable between render and send: never stored, never logged.
import { createHash } from "node:crypto";
import type { DbClient } from "@chartwarden/db";
import { schema } from "@chartwarden/db";
import { systemOrgContext, withOrgContext } from "@chartwarden/tenancy";
import { COMMERCIAL_SUBMISSION_MAX_ATTEMPTS, ChartWardenError } from "@chartwarden/types";
import {
  CH,
  type ClearinghouseTransport,
  claimMdFilename,
  extractX12SubmissionEvidence,
  scopeKey,
} from "@chartwarden/x12-837-client";
import { type ConnectionOptions, Queue, Worker } from "bullmq";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { claimsBillingAllowsWork } from "../../../bootstrap/claims-billing-gate";
import { upsertRepeatingJob } from "../../../bootstrap/queue-scheduler";
import {
  type ClaimMdReceiptIdentifier,
  type ClaimMdSubmissionEvidencePort,
  type TenantClaimMdEvidence,
  claimMdEvidenceFor,
} from "../../23-billing-medicare/claimmd-evidence/store";
import type { CommercialContextPort } from "../eligibility/service";
import { failureLabel, isPerOrgResolveFailure, withOrgBinding } from "../services/org-binding";
import type { Render837iArgs, Render837iResult } from "../services/render-837i";
import { evaluateGateForClaim } from "../services/submission-service";
import type { CommercialActor, CommercialOutboxPort, CommercialTx } from "../services/types";
import { M41_CRON_QUEUES, M41_JOB_SCHEDULES } from "./queues";
import { type UnboundAlertPort, reportUnboundWithWork } from "./unbound-alert";

type SubmissionRow = typeof schema.commercialSubmissions.$inferSelect;

/** Submissions looked at per org per tick. Each is leased on its own, just before it is sent. */
export const DRAIN_BATCH = 20;
/** A leased submission is not due again for this long. It covers ONE row's render and transport call (rows are leased one at a time). */
export const LEASE_MS = 5 * 60_000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;

export const FAILURE = {
  RENDER_INCOMPLETE: "COMMERCIAL_837I_INCOMPLETE",
  BILLING_NPI_MISSING: "COMMERCIAL_BILLING_NPI_MISSING",
  EXHAUSTED: "COMMERCIAL_SUBMISSION_EXHAUSTED",
  TRANSPORT_FAULT: "COMMERCIAL_TRANSPORT_FAULT",
  RECORD_FAULT: "COMMERCIAL_RECORD_FAULT",
  /** The facts the 837I is built from changed since the first attempt: void the claim and assemble it again. */
  PAYLOAD_CHANGED: "COMMERCIAL_PAYLOAD_CHANGED",
  SOURCE_BINDING_CHANGED: "COMMERCIAL_SOURCE_BINDING_CHANGED",
  SOURCE_BINDING_UNAVAILABLE: "COMMERCIAL_SOURCE_BINDING_UNAVAILABLE",
  INTERRUPTED: "COMMERCIAL_SEND_INTERRUPTED",
} as const;

export type SendOutcome =
  | { readonly kind: "retry"; readonly code: string; readonly ambiguous: boolean }
  | { readonly kind: "failed"; readonly code: string }
  | { readonly kind: "in_doubt"; readonly code: string };

/** What a degraded transport answer means for the submission. Pure. */
export function classifyTransportRefusal(code: string, ambiguous = false): SendOutcome {
  // The transport flags a degraded answer `ambiguous` when the payload MAY have reached the destination although the code is retryable
  // (a timeout or network error after the request left, a 5xx, "submitted but the attempt could not be recorded"). Such an attempt is
  // never clean: the row becomes ambiguous (it binds its payload hash and ends in_doubt on exhaustion). Only a clean, unflagged
  // pre-send refusal stays definite.
  if (ambiguous && code !== CH.UNAVAILABLE) return { kind: "in_doubt", code };
  if (code === CH.UNAVAILABLE) return { kind: "retry", code, ambiguous };
  if (code === CH.IN_DOUBT) return { kind: "in_doubt", code };
  // The transport already holds this claim's key with a DIFFERENT payload (or the control number under another key): an earlier
  // attempt DID reach it, so this is not a clean refusal. A person decides (reconcile); the worker never marks it failed.
  if (code === CH.IDEMPOTENCY_CONFLICT) return { kind: "in_doubt", code };
  return { kind: "failed", code };
}

/** Delay before attempt `n + 1` after `n` failed attempts: 1, 2, 4 ... minutes, capped at one hour. Pure. */
export function retryDelayMs(attemptsMade: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attemptsMade - 1));
}

/** The status a submission that cannot go on ends with: an ambiguous one is NEVER `failed`. Pure. */
export function endingFor(ambiguous: boolean): "failed" | "in_doubt" {
  return ambiguous ? "in_doubt" : "failed";
}

/** The ONE transport key of a claim (see the header). */
export const transportKeyFor = (claimId: string): string => `m41.claim.${claimId}`;

const SAFE_CODE = /^[A-Z0-9_]{1,64}$/;
const safeCode = (code: string): string => (SAFE_CODE.test(code) ? code : FAILURE.TRANSPORT_FAULT);

/** `vendor` null = unbound: the drain refuses to send anything for the organization. `forOrg` = per-organization (see org-binding.ts). */
export interface SubmissionBinding {
  readonly vendor: string | null;
  readonly transport: Pick<ClearinghouseTransport, "submitClaim">;
  /** Opaque fingerprint of the credential/account used by this resolved binding. */
  readonly accountReference?: string;
  /** `tenant` = built from the organization's own sealed credential: its Claim.MD evidence goes to its own store. */
  readonly account?: "tenant";
  readonly forOrg?: (organizationId: string) => Promise<SubmissionBinding>;
}

export interface SubmissionWorkerDeps {
  readonly db: DbClient;
  /** The platform clearinghouse binding (per organization when it carries `forOrg`). */
  readonly binding: SubmissionBinding;
  readonly contexts: CommercialContextPort;
  readonly renderer: {
    render(actor: CommercialActor, args: Render837iArgs): Promise<Render837iResult>;
  };
  /** Required for Claim.MD only; the repository commits evidence before the transport request. */
  readonly claimMdEvidence?: ClaimMdSubmissionEvidencePort;
  /** The stores a tenant's OWN Claim.MD account (`account: "tenant"`) records under; absent, such a send fails closed. */
  readonly tenantClaimMdEvidence?: TenantClaimMdEvidence;
  readonly outbox: CommercialOutboxPort;
  readonly activeOrgs: {
    listActiveOrgs(): Promise<readonly { readonly organizationId: string }[]>;
  };
  readonly now?: () => Date;
  /** One alert per org per window when an org has rows waiting and no live clearinghouse (the tick still carries on). */
  readonly alerts?: UnboundAlertPort;
  /** PHI-free log sink (ids and codes only). */
  readonly log?: (event: {
    readonly event: string;
    readonly code?: string;
    readonly submissionId?: string;
  }) => void;
}

const nowOf = (deps: SubmissionWorkerDeps): Date => (deps.now ?? (() => new Date()))();

/** The system principal a worker acts as: organization-wide scope, no human, never a step-up. */
function workerActor(sub: SubmissionRow): CommercialActor {
  return {
    organizationId: sub.organizationId,
    userId: "",
    membershipId: sub.requestedByMembershipId,
    actorKind: "system",
    stepUpRecent: false,
    billingScope: { all: true, providerEntityIds: [] },
  };
}

const inOrg = <T>(
  deps: SubmissionWorkerDeps,
  organizationId: string,
  fn: (tx: CommercialTx) => Promise<T>,
): Promise<T> => withOrgContext(deps.db, systemOrgContext(organizationId), fn);

/** Ids of due queued submissions. No lock: each row is leased on its own just before it is sent. */
async function listDue(deps: SubmissionWorkerDeps, organizationId: string): Promise<string[]> {
  return inOrg(deps, organizationId, async (tx) => {
    const S = schema.commercialSubmissions;
    const rows = await tx
      .select({ id: S.id })
      .from(S)
      .where(and(eq(S.status, "queued"), lte(S.nextAttemptAt, nowOf(deps))))
      .orderBy(asc(S.nextAttemptAt))
      .limit(DRAIN_BATCH);
    return rows.map((r) => r.id);
  });
}

async function publishFailed(
  deps: SubmissionWorkerDeps,
  tx: CommercialTx,
  sub: SubmissionRow,
  status: "failed" | "in_doubt",
  code: string,
): Promise<void> {
  await deps.outbox.publish(tx, {
    eventName: "m41.claim.submit_failed",
    organizationId: sub.organizationId,
    aggregateKind: "commercial_submission",
    aggregateId: sub.id,
    payload: { claimId: sub.claimId, submissionId: sub.id, status, code },
  });
}

type Leased =
  | { readonly kind: "send"; readonly sub: SubmissionRow }
  | { readonly kind: "ended" }
  | { readonly kind: "skip" };

/**
 * Take ONE due submission, just before it is sent: a row-locked, SKIP LOCKED claim of the row (another worker that already holds it
 * or has leased it is skipped), the attempt count bumped and `next_attempt_at` pushed out by the lease. A previous attempt that was
 * interrupted after it may have reached the transport (`transport_call_started_at` still set) makes the submission ambiguous; a
 * submission over the attempt cap ends here (`in_doubt` when ambiguous, `failed` otherwise).
 */
async function leaseOne(
  deps: SubmissionWorkerDeps,
  organizationId: string,
  id: string,
): Promise<Leased> {
  return inOrg(deps, organizationId, async (tx) => {
    const S = schema.commercialSubmissions;
    const at = nowOf(deps);
    const [row] = await tx
      .select()
      .from(S)
      .where(and(eq(S.id, id), eq(S.status, "queued"), lte(S.nextAttemptAt, at)))
      .for("update", { skipLocked: true });
    if (!row) return { kind: "skip" };
    const interrupted = row.transportCallStartedAt !== null;
    const ambiguous = row.ambiguous || interrupted;
    if (row.attemptCount >= COMMERCIAL_SUBMISSION_MAX_ATTEMPTS) {
      const status = endingFor(ambiguous);
      const code = ambiguous ? FAILURE.INTERRUPTED : FAILURE.EXHAUSTED;
      await tx
        .update(S)
        .set({
          status,
          ambiguous,
          transportCallStartedAt: null,
          lastFailureCode: code,
          updatedAt: at,
        })
        .where(eq(S.id, row.id));
      await publishFailed(deps, tx, row, status, code);
      return { kind: "ended" };
    }
    const [leased] = await tx
      .update(S)
      .set({
        attemptCount: row.attemptCount + 1,
        nextAttemptAt: new Date(at.getTime() + LEASE_MS),
        ambiguous,
        transportCallStartedAt: null,
        updatedAt: at,
      })
      .where(eq(S.id, row.id))
      .returning();
    return leased ? { kind: "send", sub: leased } : { kind: "skip" };
  });
}

/** End a submission: `failed` or `in_doubt`, with a stable code and the event. The claim is left as it is. */
async function endSubmission(
  deps: SubmissionWorkerDeps,
  sub: SubmissionRow,
  status: "failed" | "in_doubt",
  code: string,
  receiptId?: string,
): Promise<void> {
  const stable = safeCode(code);
  await inOrg(deps, sub.organizationId, async (tx) => {
    const S = schema.commercialSubmissions;
    const [ended] = await tx
      .update(S)
      .set({
        status,
        ambiguous: status === "in_doubt" ? true : sub.ambiguous,
        transportCallStartedAt: null,
        lastFailureCode: stable,
        ...(receiptId === undefined ? {} : { clearinghouseSubmissionId: receiptId.slice(0, 256) }),
        updatedAt: nowOf(deps),
      })
      .where(and(eq(S.id, sub.id), eq(S.status, "queued")))
      .returning({ id: S.id });
    if (!ended) return; // another tick already settled it
    await publishFailed(deps, tx, sub, status, stable);
  });
  deps.log?.({ event: `submission.${status}`, code: stable, submissionId: sub.id });
}

/** A definite refusal BEFORE anything was sent: `failed`, unless an earlier attempt was ambiguous (then `in_doubt`). */
const endWithoutSend = (deps: SubmissionWorkerDeps, sub: SubmissionRow, code: string) =>
  endSubmission(deps, sub, endingFor(sub.ambiguous), code);

/** The transport accepted: submission `sent`, claim `ready -> submitted`, history and event, in ONE transaction. */
async function recordAccepted(
  deps: SubmissionWorkerDeps,
  sub: SubmissionRow,
  receiptId: string,
): Promise<void> {
  await inOrg(deps, sub.organizationId, async (tx) => {
    const at = nowOf(deps);
    const S = schema.commercialSubmissions;
    const C = schema.commercialClaims;
    const [claim] = await tx.select().from(C).where(eq(C.id, sub.claimId)).for("update");
    const [sent] = await tx
      .update(S)
      .set({
        status: "sent",
        resolution: "receipt",
        clearinghouseSubmissionId: receiptId.slice(0, 256),
        sentAt: at,
        transportCallStartedAt: null,
        lastFailureCode: null,
        updatedAt: at,
      })
      .where(and(eq(S.id, sub.id), eq(S.status, "queued")))
      .returning({ id: S.id });
    if (!sent) {
      // An acknowledgment (or a person) settled the row first and its provenance stands, but the receipt id is still ours to keep.
      await tx
        .update(S)
        .set({ clearinghouseSubmissionId: receiptId.slice(0, 256), updatedAt: at })
        .where(
          and(eq(S.id, sub.id), eq(S.status, "sent"), sql`${S.clearinghouseSubmissionId} IS NULL`),
        );
      return;
    }
    if (claim?.state === "ready") {
      await tx.update(C).set({ state: "submitted", updatedAt: at }).where(eq(C.id, claim.id));
      await tx.insert(schema.commercialClaimStateHistory).values({
        organizationId: sub.organizationId,
        providerEntityId: sub.providerEntityId,
        locationId: sub.locationId,
        claimId: sub.claimId,
        fromState: "ready",
        toState: "submitted",
        actorKind: "system",
        actorMembershipId: null,
        validationRunId: null,
      });
    }
    await deps.outbox.publish(tx, {
      eventName: "m41.claim.submitted",
      organizationId: sub.organizationId,
      aggregateKind: "commercial_submission",
      aggregateId: sub.id,
      payload: {
        claimId: sub.claimId,
        submissionId: sub.id,
        controlNumber: sub.controlNumber,
        clearinghouseKey: sub.clearinghouseKey,
      },
    });
  });
  deps.log?.({ event: "submission.sent", submissionId: sub.id });
}

/**
 * Put a CH_UNAVAILABLE back in the queue after its backoff. When the transport flagged it `ambiguous` (the payload may have reached
 * the destination) the row becomes ambiguous for good, so it binds its payload and cannot end `failed`.
 */
async function requeue(
  deps: SubmissionWorkerDeps,
  sub: SubmissionRow,
  code: string,
  ambiguous: boolean,
): Promise<void> {
  const at = nowOf(deps);
  await inOrg(deps, sub.organizationId, async (tx) => {
    const S = schema.commercialSubmissions;
    await tx
      .update(S)
      .set({
        nextAttemptAt: new Date(at.getTime() + retryDelayMs(sub.attemptCount)),
        transportCallStartedAt: null,
        lastFailureCode: safeCode(code),
        ...(ambiguous ? { ambiguous: true } : {}),
        updatedAt: at,
      })
      .where(and(eq(S.id, sub.id), eq(S.status, "queued")));
  });
  deps.log?.({ event: "submission.retry", code: safeCode(code), submissionId: sub.id });
}

/** SHA-256 of the exact 837I. One-way, and the file itself is never stored. */
const hashOf = (x12: string): string => createHash("sha256").update(x12).digest("hex");

/** Persist exact Claim.MD identity before network I/O; other vendor sends retain their existing path. */
export async function reserveM41ClaimMdEvidence(input: {
  readonly vendor: string | null;
  readonly evidence?: ClaimMdSubmissionEvidencePort;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly locationId: string | null;
  readonly claimId: string;
  readonly submissionId: string;
  readonly controlNumber: string;
  readonly attemptCount: number;
  readonly payerId: string;
  readonly billingNpi: string;
  readonly usage: "test" | "production";
  readonly x12: string;
  readonly submittedLines?: readonly {
    readonly internalClaimLineId: string;
    readonly revenueCode: string;
    readonly procedureCode: string | null;
    readonly serviceFrom: string;
    readonly serviceTo: string;
    readonly units: string;
    readonly chargeCents: number;
  }[];
  readonly outboundReference: string;
  readonly now: Date;
}): Promise<string | null> {
  if (input.vendor !== "claimmd") return null;
  const evidence = input.evidence;
  if (!evidence || evidence.usage !== input.usage)
    throw new Error("CLAIMMD_EVIDENCE_NOT_CONFIGURED");
  let parsed: ReturnType<typeof extractX12SubmissionEvidence>;
  try {
    parsed = extractX12SubmissionEvidence(input.x12);
  } catch {
    throw new Error("CLAIMMD_X12_IDENTITY_INVALID");
  }
  if (parsed.claims.length !== 1) throw new Error("CLAIMMD_SINGLE_CLAIM_REQUIRED");
  const outbound = parsed.claims[0]!;
  if (
    outbound.pcn !== input.controlNumber ||
    outbound.payerId !== input.payerId ||
    outbound.billingNpi !== input.billingNpi
  )
    throw new Error("CLAIMMD_X12_IDENTITY_CONFLICT");
  try {
    return await evidence.reserve({
      organizationId: input.organizationId,
      providerEntityId: input.providerEntityId,
      locationId: input.locationId,
      claimId: input.claimId,
      billingModule: "M41",
      submissionId: input.submissionId,
      attemptKey: `${input.submissionId}:${input.attemptCount}`,
      accountReference: evidence.accountReference,
      usage: input.usage,
      x12Claim: outbound,
      ...(input.submittedLines === undefined ? {} : { submittedLines: input.submittedLines }),
      payloadSha256: parsed.payloadSha256,
      outboundX12: input.x12,
      outboundReference: input.outboundReference,
      reservedAt: input.now,
    });
  } catch {
    throw new Error("CLAIMMD_EVIDENCE_RESERVATION_FAILED");
  }
}

/**
 * Freeze what is about to be sent AND mark that the transport is about to be called (so an interruption from here on is known to be
 * ambiguous), in ONE transaction under the claim's row lock. The lock makes "read the claim's first hash, then write mine" atomic:
 * two submissions of one claim can never both bind different hashes.
 *
 * The transport holds one key per claim, so every attempt must render the same bytes. The comparison is against the FIRST hash of a
 * payload the transport MAY hold. A submission that ended `failed` without ever being ambiguous had only CLEAN refusals (a definite
 * refusal, or a CH_UNAVAILABLE the transport did NOT flag: refused before the request left), so the transport holds nothing and it
 * binds nothing: the user can fix the data and resend. A timeout or network error after the request left, a 5xx, or "submitted but the
 * attempt could not be recorded" come back flagged `ambiguous` (see `DegradedError.ambiguous`); such a row is marked ambiguous, so it
 * keeps binding and ends `in_doubt`. One that is `in_doubt`, `sent`, still queued, or was settled "not received" by a person
 * (`failed` but ambiguous) also binds.
 * A legacy row with no hash binds nothing (the comparison is skipped).
 */
export async function bindPayloadAndMarkCallStarted(
  deps: SubmissionWorkerDeps,
  sub: SubmissionRow,
  payloadHash: string,
  accountReference: string | undefined,
  usage: "test" | "production",
  accountRequired: boolean,
): Promise<"bound" | "changed"> {
  return inOrg(deps, sub.organizationId, async (tx) => {
    const S = schema.commercialSubmissions;
    await tx
      .select({ id: schema.commercialClaims.id })
      .from(schema.commercialClaims)
      .where(eq(schema.commercialClaims.id, sub.claimId))
      .for("update");
    const [current] = await tx
      .select({
        hash: S.payloadHash,
        accountReference: S.clearinghouseAccountReference,
        usage: S.clearinghouseUsage,
      })
      .from(S)
      .where(eq(S.id, sub.id))
      .for("update");
    if (!current) return "changed";
    // A legacy artifact cannot be attributed retroactively to the account and mode that sent it.
    if (
      current.hash !== null &&
      (current.usage === null || (accountRequired && current.accountReference === null))
    ) {
      return "changed";
    }
    if (
      (current.accountReference !== null &&
        current.accountReference !== (accountReference ?? null)) ||
      (current.usage !== null && current.usage !== usage)
    ) {
      return "changed";
    }
    const [first] = await tx
      .select({ hash: S.payloadHash })
      .from(S)
      .where(
        and(
          eq(S.claimId, sub.claimId),
          sql`${S.payloadHash} IS NOT NULL`,
          sql`NOT (${S.status} = 'failed' AND ${S.ambiguous} = false)`,
        ),
      )
      .orderBy(asc(S.requestedAt))
      .limit(1);
    if (first?.hash != null && first.hash !== payloadHash) return "changed";
    await tx
      .update(S)
      .set({
        transportCallStartedAt: nowOf(deps),
        payloadHash,
        clearinghouseAccountReference: accountReference ?? null,
        clearinghouseUsage: usage,
      })
      .where(and(eq(S.id, sub.id), eq(S.status, "queued")));
    return "bound";
  });
}

/** Judge the gate again on the current facts. Returns the refusal code, or null when sending may go ahead. */
async function regate(deps: SubmissionWorkerDeps, sub: SubmissionRow): Promise<string | null> {
  return inOrg(deps, sub.organizationId, async (tx) => {
    const [claim] = await tx
      .select()
      .from(schema.commercialClaims)
      .where(eq(schema.commercialClaims.id, sub.claimId));
    if (!claim) return "COMMERCIAL_CLAIM_NOT_FOUND";
    const gate = await evaluateGateForClaim(tx, claim, deps.binding.vendor, {
      ignoreLiveSubmission: true,
      now: nowOf(deps),
    });
    if (!gate.ok) return gate.reasons[0]?.code ?? "COMMERCIAL_SEND_REFUSED";
    return gate.clearinghousePayerId === sub.clearinghousePayerId
      ? null
      : "COMMERCIAL_ROUTE_CHANGED";
  });
}

/** After the transport ACCEPTED: record it, or - if recording faults - end `in_doubt` with the receipt, never `failed`, never a blind re-lease. */
async function recordAcceptedOrDoubt(
  deps: SubmissionWorkerDeps,
  sub: SubmissionRow,
  receiptId: string,
): Promise<void> {
  try {
    await recordAccepted(deps, sub, receiptId);
  } catch {
    // The file IS at the clearinghouse; only our record failed. If even the in-doubt record cannot be written the error surfaces,
    // `transport_call_started_at` is still set, and the next lease replays the receipt under the same key and tries again.
    await endSubmission(deps, sub, "in_doubt", FAILURE.RECORD_FAULT, receiptId);
  }
}

async function sendOne(deps: SubmissionWorkerDeps, sub: SubmissionRow): Promise<void> {
  const refusal = await regate(deps, sub);
  if (refusal !== null) return endWithoutSend(deps, sub, refusal);

  const context = await deps.contexts.contextFor(
    sub.organizationId,
    sub.providerEntityId,
    sub.clearinghousePayerId,
  );
  if (context === null) return endWithoutSend(deps, sub, FAILURE.BILLING_NPI_MISSING);

  let rendered: Render837iResult;
  try {
    rendered = await deps.renderer.render(workerActor(sub), {
      claimId: sub.claimId,
      interchangeControlNumber: sub.interchangeControlNumber,
      usage: context.usage === "production" ? "P" : "T",
      createdAt: sub.payloadStamp,
    });
  } catch (err) {
    // A typed refusal (blocked since the gate, no longer ready) is final; anything else is unexpected and re-delivered by the lease.
    if (err instanceof ChartWardenError) return endWithoutSend(deps, sub, err.code);
    throw err;
  }
  if (!rendered.ok) return endWithoutSend(deps, sub, FAILURE.RENDER_INCOMPLETE);

  // Freeze what was sent: the facts this 837I is built from (address, coverage, ...) may have changed since an earlier attempt. Then
  // the transport would answer an opaque idempotency conflict forever; say so in a stable code instead, before anything is sent.
  const payloadHash = hashOf(rendered.x12);
  const accountRequired = deps.binding.vendor === "stedi" || deps.binding.vendor === "claimmd";
  const sourceReference = deps.binding.accountReference;
  if (accountRequired && !sourceReference) {
    return endWithoutSend(deps, sub, FAILURE.SOURCE_BINDING_UNAVAILABLE);
  }
  if (
    (await bindPayloadAndMarkCallStarted(
      deps,
      sub,
      payloadHash,
      sourceReference,
      context.usage,
      accountRequired,
    )) === "changed"
  ) {
    return endWithoutSend(
      deps,
      sub,
      sub.payloadHash ? FAILURE.SOURCE_BINDING_CHANGED : FAILURE.PAYLOAD_CHANGED,
    );
  }
  // A tenant's own Claim.MD account records under its own store, the platform account under the platform's (never crossed).
  const claimMdEvidence = claimMdEvidenceFor(deps, sub.organizationId, context.usage).submission;
  let evidenceId: string | null;
  try {
    evidenceId = await reserveM41ClaimMdEvidence({
      vendor: deps.binding.vendor,
      evidence: claimMdEvidence,
      organizationId: sub.organizationId,
      providerEntityId: sub.providerEntityId,
      locationId: sub.locationId,
      claimId: sub.claimId,
      submissionId: sub.id,
      controlNumber: sub.controlNumber,
      attemptCount: sub.attemptCount,
      payerId: sub.clearinghousePayerId,
      billingNpi: context.billingNpi ?? "",
      usage: context.usage,
      x12: rendered.x12,
      submittedLines: rendered.submittedLines,
      outboundReference: claimMdFilename(scopeKey(context), transportKeyFor(sub.claimId), "x12"),
      now: nowOf(deps),
    });
  } catch (err) {
    return endWithoutSend(
      deps,
      sub,
      err instanceof Error && /^CLAIMMD_[A-Z_]+$/.test(err.message)
        ? err.message
        : "CLAIMMD_EVIDENCE_RESERVATION_FAILED",
    );
  }
  let outcome: SendOutcome | { readonly kind: "accepted"; readonly receiptId: string };
  let vendorIdentifiers: readonly { readonly field: string; readonly value: string }[] | undefined;
  let receiptReplayed = false;
  try {
    const result = await deps.binding.transport.submitClaim(context, {
      kind: "claim",
      controlNumber: sub.controlNumber,
      idempotencyKey: transportKeyFor(sub.claimId),
      payload: { format: "x12", x12: rendered.x12 },
    });
    vendorIdentifiers = result.ok ? result.data.vendorIdentifiers : undefined;
    receiptReplayed = result.ok && result.data.replayed;
    outcome = result.ok
      ? { kind: "accepted", receiptId: result.data.clearinghouseSubmissionId }
      : classifyTransportRefusal(result.degraded.code, result.degraded.ambiguous === true);
  } catch {
    // The port promises never to throw; if it does, whether the file left is unknown. Never resent blind.
    outcome = { kind: "in_doubt", code: FAILURE.TRANSPORT_FAULT };
  }
  switch (outcome.kind) {
    case "accepted": {
      if (evidenceId && claimMdEvidence) {
        const fieldNamespace: Record<string, "file" | "batch" | "claim" | "remote_claim" | "pcn"> =
          {
            fileid: "file",
            inboundid: "file",
            batchid: "batch",
            claimid: "claim",
            claimmd_id: "remote_claim",
            remote_claimid: "remote_claim",
            pcn: "pcn",
          };
        const identifiers = vendorIdentifiers?.flatMap(({ field, value }) => {
          const namespace = fieldNamespace[field];
          return namespace
            ? [
                {
                  field: field as ClaimMdReceiptIdentifier["field"],
                  namespace,
                  value,
                },
              ]
            : [];
        }) ?? [
          {
            field: "clearinghouseSubmissionId" as const,
            namespace: "opaque_submission" as const,
            value: outcome.receiptId,
          },
        ];
        try {
          await claimMdEvidence.observe({
            evidenceId,
            organizationId: sub.organizationId,
            accountReference: claimMdEvidence.accountReference,
            usage: context.usage,
            identifiers,
            source: vendorIdentifiers
              ? receiptReplayed
                ? "upload_reconciliation"
                : "upload_response"
              : "attempt_store_replay",
            sourceReference: sub.id,
            observedAt: nowOf(deps),
          });
        } catch {
          return endSubmission(deps, sub, "in_doubt", FAILURE.RECORD_FAULT, outcome.receiptId);
        }
      }
      return recordAcceptedOrDoubt(deps, sub, outcome.receiptId);
    }
    case "retry":
      return requeue(deps, sub, outcome.code, outcome.ambiguous);
    case "in_doubt":
      return endSubmission(deps, sub, "in_doubt", outcome.code);
    default:
      // a definite refusal: failed, unless an EARLIER attempt was ambiguous (that attempt's outcome is still unknown)
      return endSubmission(deps, sub, endingFor(sub.ambiguous), outcome.code);
  }
}

export interface DrainResult {
  readonly sent: number;
  readonly failures: readonly string[];
}

/** One org's tick. Failures are PHI-free labels (submission id and error class), collected so one bad row cannot stall the rest. */
export async function drainOrg(
  deps: SubmissionWorkerDeps,
  organizationId: string,
  /**
   * Asked before EACH row: false stops the drain and leaves the rest queued. The tick resolves the org's binding once, so without this
   * a config taken out of service mid-tick (a platform operator's BAA revoke) would still send up to DRAIN_BATCH more rows through the
   * binding the tick pinned. Absent = the binding is static (nothing can change it).
   */
  stillBound?: () => Promise<boolean>,
): Promise<DrainResult> {
  // ADR-0110 D7 — an org without the claims-billing add-on is skipped, not leased: its rows stay queued (no attempt spent)
  // and the next tick asks again. A failed entitlement read in enforce mode skips too (fail closed, no DLQ).
  if (
    !(await claimsBillingAllowsWork(organizationId, { queue: M41_CRON_QUEUES.submissionDrain }))
  ) {
    return { sent: 0, failures: [] };
  }
  const failures: string[] = [];
  let sent = 0;
  for (const id of await listDue(deps, organizationId)) {
    if (stillBound && !(await stillBound())) break; // out of service since the tick began: the rest stays queued
    try {
      const leased = await leaseOne(deps, organizationId, id);
      if (leased.kind !== "send") continue;
      await sendOne(deps, leased.sub);
      sent += 1;
    } catch (err) {
      failures.push(`submission ${id}: ${failureLabel(err)}`);
    }
  }
  return { sent, failures };
}

/** How many queued submissions of the org are due (used only to decide whether an unbound tick has anything to refuse). */
async function dueCount(deps: SubmissionWorkerDeps, organizationId: string): Promise<number> {
  return inOrg(deps, organizationId, async (tx) => {
    const S = schema.commercialSubmissions;
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(S)
      .where(and(eq(S.status, "queued"), lte(S.nextAttemptAt, nowOf(deps))));
    return row?.n ?? 0;
  });
}

/** The cron body. Throws after every org ran when anything FAILED, so BullMQ retries and the DLQ alert fires; an org that is merely unbound is reported, not failed. */
export async function runSubmissionDrain(deps: SubmissionWorkerDeps): Promise<DrainResult> {
  const failures: string[] = [];
  let sent = 0;
  for (const { organizationId } of await deps.activeOrgs.listActiveOrgs()) {
    try {
      // Resolved once per org: the rest of this org's tick uses ITS clearinghouse; another org's tick is never affected by it.
      let orgDeps: SubmissionWorkerDeps;
      try {
        orgDeps = await withOrgBinding(deps, organizationId, deps.log);
      } catch (err) {
        if (!isPerOrgResolveFailure(err)) throw err;
        // Its credential cannot be opened, or its config could not be read: that tenant's problem, reported like an unbound org
        // (with the code) and the tick carries on. Failing the shared tick would retry it into the DLQ for every tenant.
        const waiting = await dueCount(deps, organizationId);
        if (waiting > 0) {
          await reportUnboundWithWork(deps, {
            organizationId,
            queue: M41_CRON_QUEUES.submissionDrain,
            waiting,
            code: err.code,
          });
        }
        continue;
      }
      if (orgDeps.binding.vendor === null) {
        // Unbound: nothing may be sent, and nothing is skipped silently: an org with rows waiting is REPORTED (one alert per window,
        // and a log line) and the tick carries on. It is that tenant's setup, not a fault of this shared job: failing the tick would
        // retry it into the DLQ for every other tenant too. The rows stay queued until the tenant has a live clearinghouse.
        const waiting = await dueCount(orgDeps, organizationId);
        if (waiting > 0) {
          await reportUnboundWithWork(deps, {
            organizationId,
            queue: M41_CRON_QUEUES.submissionDrain,
            waiting,
          });
        }
        continue;
      }
      const res = await drainOrg(orgDeps, organizationId, async () => {
        // re-resolved per row from the ORIGINAL (per-org) binding; any failure to resolve stops the drain (fail closed, rows stay queued)
        try {
          return (await withOrgBinding(deps, organizationId, deps.log)).binding.vendor !== null;
        } catch {
          return false;
        }
      });
      sent += res.sent;
      failures.push(...res.failures);
    } catch (err) {
      failures.push(`org ${organizationId}: ${failureLabel(err)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`commercial submission drain failed: ${failures.join("; ")}`);
  }
  return { sent, failures };
}

const DRAIN_CONCURRENCY = 1;

/** Construct the drain worker (opens a Valkey connection; never at import). */
export function registerM41SubmissionWorker(
  connection: ConnectionOptions,
  deps: SubmissionWorkerDeps,
): Worker {
  return new Worker(M41_CRON_QUEUES.submissionDrain, async () => runSubmissionDrain(deps), {
    connection,
    concurrency: DRAIN_CONCURRENCY,
  });
}

/** Register the repeatable schedule. Returns the `Queue`s to `close()`. */
export async function scheduleM41Jobs(connection: ConnectionOptions): Promise<Queue[]> {
  const queue = new Queue(M41_CRON_QUEUES.submissionDrain, { connection });
  await upsertRepeatingJob(
    queue,
    "scheduled",
    {},
    { repeat: { pattern: M41_JOB_SCHEDULES.submissionDrain }, removeOnComplete: true },
  );
  return [queue];
}
