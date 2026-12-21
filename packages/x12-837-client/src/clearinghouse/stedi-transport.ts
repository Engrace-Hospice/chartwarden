import { createHash } from "node:crypto";
import { read277caStatusDates } from "../acks/ack-dates";
// @chartwarden/x12-837-client — the Stedi ClearinghouseTransport, SUBMIT SIDE (ADR-0053; contract:
// docs/audits/clearinghouse-integration/STEDI_TRANSPORT_CONTRACT_20261011.md).
//
// Implemented: submitClaim and submitNotice, and fetchClaimStatus (276/277, vendor-UNVERIFIED, needs an inquiry; #820). Everything else answers CH_NOT_WIRED (fail closed) until its contract
// rows are verified: validateOnly must never call a submission endpoint, acks/835/status/events need the receive-side
// PR, eligibility the later one.
//
// Rules this file enforces so a caller cannot get them wrong:
//   - idempotency is kept by OUR attempt store (scoped to org, provider and usage), never trusted to Stedi's 24 h key;
//   - a raw X12 payload is checked locally (ISA15 matches the usage, Stedi's observed edits pass) BEFORE anything is
//     sent; a JSON document (built by our mapper) is checked for its usageIndicator only, so test traffic cannot reach
//     production or the reverse, and a known rejection is not filed;
//   - the Idempotency-Key sent to Stedi is scoped by (org, provider, usage): Stedi's key space is account-wide and one
//     platform credential serves every tenant;
//   - adjustments are refused without a send (Q17 open);
//   - an ambiguous failure retains its reservation and the same wire Idempotency-Key within Stedi's 24-hour window;
//   - no result, reason or log carries the API key, a response body or an edit description (codes and rule names only);
//   - no method throws.
import { X12FormatError, tokenizeInterchange } from "../eligibility/x12-envelope";
import { type X12WorkerResult, degraded } from "../types";
import {
  PlatformControlNumberTaken,
  type SubmissionAttempt,
  type SubmissionAttemptStore,
} from "./attempt-store";
import {
  STEDI_CLAIM_STATUS_URL,
  buildClaimStatusRequest,
  parseClaimStatusResponse,
} from "./stedi-claim-status";
import { checkStediEdits } from "./stedi-edit-rules";
import {
  type StediTest277caDiscovery,
  type StediTestTransactionDiscovery,
  discoverStediTest277ca,
  discoverStediTestRawClaim,
} from "./stedi-test-transaction-discovery";
import { identityOf, scopeKey } from "./submission-identity";
import {
  type AckEvent,
  CH,
  type ClaimStatus,
  type ClaimStatusInquiry,
  type ClearinghouseContext,
  type ClearinghouseEligibilityRequest,
  type ClearinghouseEligibilityResult,
  type ClearinghouseEvent,
  type ClearinghouseSubmission,
  type ClearinghouseTransport,
  type Page,
  type RawWebhook,
  type RemittanceFile,
  type SubmissionReceipt,
  type ValidationReport,
} from "./types";

export const STEDI_API_KEY_ENV = "STEDI_API_KEY";
const BASE_URL =
  "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1";
const REQUEST_TIMEOUT_MS = 30_000;
/*
 * NO_REUSED_CONNECTION (#1238): every POST here goes out with `keepalive: false`, so it opens its own connection. Bun 1.3.5's `fetch`
 * (production's runtime) re-sends a POST ITSELF when a REUSED keep-alive connection is closed by the peer before any answer, so Stedi
 * would receive a submission twice from one attempt, beneath the attempt store and the ambiguous-send handling below. The wire
 * Idempotency-Key makes a replay inside Stedi's window safe only if Stedi honours it (unverified against a sandbox 2xx), so the
 * duplicate is prevented here, not left to the vendor. Pinned on a real socket by apps/backend/__tests__/outbound-claims-wire.test.ts.
 */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,24}$/;
const MAX_REPORTED_CODES = 5;

type EnvMap = Readonly<Record<string, string | undefined>>;

export interface StediTransportOptions {
  /** The platform API key (test or production key). Never logged, never returned. */
  readonly apiKey: string;
  readonly attempts: SubmissionAttemptStore;
  /** Injected so tests (and a future circuit breaker) own the network. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /** PHI-free signals that need a human or a reconciler (see {@link StediAnomaly}). */
  readonly onAnomaly?: (anomaly: StediAnomaly) => void;
  /** Injected clock, for the reservation windows. Defaults to the system clock. */
  readonly now?: () => Date;
  /** Protected application boundary; raw Test responses must never be logged or returned in an error. */
  readonly onTestClaimResponse?: (response: {
    readonly context: ClearinghouseContext;
    readonly submission: ClearinghouseSubmission;
    readonly httpStatus: number;
    readonly rawBody: string;
    readonly initialAckState: "accepted" | "rejected" | "unverified";
    readonly vendorSubmissionId: string | null;
  }) => Promise<void>;
  /** Set only by the isolated synthetic Test factory; production transports cannot run Test discovery. */
  readonly enableTestReconciliation?: boolean;
}

/** Things that cannot be expressed in a result but must not pass silently. No payload, no response body. */
export type StediAnomaly =
  | {
      readonly type: "sent_but_unrecorded";
      readonly idempotencyKey: string;
      readonly clearinghouseSubmissionId: string;
    }
  | { readonly type: "stale_reservation"; readonly idempotencyKey: string }
  /** direct_mac: an upload may have reached the MAC portal, which does not dedupe; an operator must settle it. */
  | { readonly type: "in_doubt"; readonly idempotencyKey: string }
  | { readonly type: "derived_submission_id"; readonly idempotencyKey: string };

const RECORD_ATTEMPTS = 3;
/** A reservation younger than this may still be mid-send: nothing else sends it. */
const IN_FLIGHT_MS = 15 * 60_000;
/** Stedi replays a repeated Idempotency-Key for 24 h; past that a re-send could file a duplicate. */
const KEY_WINDOW_MS = 24 * 60 * 60_000;
/** Stop re-sending this long before Stedi's key window ends: a send takes up to REQUEST_TIMEOUT_MS to land. */
const KEY_WINDOW_MARGIN_MS = 5 * 60_000;
/**
 * After an ambiguous failure the first request may still be processing at Stedi; wait this long before the retake so
 * two requests with one wire key are not in flight together.
 */
const SETTLE_MS = 60_000;

/**
 * True once a re-send under the same wire key could no longer be replayed by Stedi (or would land too close to the
 * end of its window). Past this the transport refuses and an operator settles the attempt.
 */
export function settleGuard(now: Date): { firstReservedBefore: string; reservedBefore: string } {
  return {
    firstReservedBefore: new Date(
      now.getTime() - (KEY_WINDOW_MS - KEY_WINDOW_MARGIN_MS),
    ).toISOString(),
    reservedBefore: new Date(now.getTime() - IN_FLIGHT_MS).toISOString(),
  };
}

export function pastKeyWindow(firstReservedAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(firstReservedAt) >= KEY_WINDOW_MS - KEY_WINDOW_MARGIN_MS;
}

/** The outcome of one POST: taken (with Stedi's id), or not. `ambiguous` = the request may still have been filed. */
type SendResult =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly result: X12WorkerResult<never>;
      readonly ambiguous: boolean;
      readonly retainReservation?: boolean;
    };

/** The key Stedi sees: unique per (org, provider, usage, caller key), well under the 255-character limit. */
function wireIdempotencyKey(scope: string, idempotencyKey: string): string {
  return createHash("sha256").update(`${scope}\n${idempotencyKey}`).digest("hex");
}

/** Builds the transport from the platform environment, reading only STEDI_API_KEY. */
export function createStediTransportFromEnv(
  env: EnvMap,
  attempts: SubmissionAttemptStore,
  extras: Pick<StediTransportOptions, "fetch" | "onAnomaly" | "now"> = {},
): StediTransport {
  const apiKey = env[STEDI_API_KEY_ENV]?.trim();
  if (!apiKey) throw new Error(`${STEDI_API_KEY_ENV} is required for CLEARINGHOUSE_VENDOR=stedi`);
  return new StediTransport({ apiKey, attempts, ...extras });
}

const notImplemented = <T>(what: string): Promise<X12WorkerResult<T>> =>
  Promise.resolve(degraded<T>(CH.NOT_WIRED, `stedi ${what} is not implemented in this build`));

const refuse = <T>(reason: string): X12WorkerResult<T> => degraded<T>(CH.INVALID_REQUEST, reason);

/** Reason a payload must not be sent, or null. PHI-free: positions and rule names only. */
function x12Problem(
  x12: string,
  ctx: ClearinghouseContext,
  submission: ClearinghouseSubmission,
): string | null {
  const { usage } = ctx;
  try {
    const { segments } = tokenizeInterchange(x12);
    const isa = segments.find((s) => s[0] === "ISA");
    // ISA13 is an interchange number. The claim business key is CLM01, not ISA13.
    if (submission.kind === "claim") {
      const claims = segments.filter((s) => s[0] === "CLM");
      if (claims.length !== 1 || claims[0]?.[1] !== submission.controlNumber)
        return "controlNumber does not match the single CLM01";
      if (!/^[0-9]{9}$/.test(isa?.[13] ?? "")) return "ISA13 is not nine digits";
      if (segments.find((s) => s[0] === "ST")?.[3] !== "005010X223A2")
        return "ST03 is not the institutional implementation version";
      if (segments.find((s) => s[0] === "GS")?.[8] !== "005010X223A2")
        return "GS08 is not the institutional implementation version";
      const payer = segments.find((s) => s[0] === "NM1" && s[1] === "PR");
      if (payer?.[9] !== ctx.payerId) return "payer NM109 does not match the context";
    } else if (isa?.[13]?.trim() !== submission.controlNumber) {
      return "controlNumber does not match ISA13";
    }
    const isa15 = isa?.[15];
    if (isa15 !== (usage === "test" ? "T" : "P")) {
      return `ISA15 does not match usage ${usage}`;
    }
    const billingNpi = segments.find((s) => s[0] === "NM1" && s[1] === "85")?.[9];
    if (ctx.billingNpi !== undefined && billingNpi !== ctx.billingNpi)
      return "the billing provider NPI does not match the context";
    const findings = checkStediEdits(x12);
    if (findings.length > 0) {
      return `fails Stedi edit checks: ${[...new Set(findings.map((f) => f.rule))].join(", ")}`;
    }
    return null;
  } catch (e) {
    if (e instanceof X12FormatError) return "payload is not a readable X12 interchange";
    return "payload could not be checked";
  }
}

function jsonProblem(
  document: unknown,
  ctx: ClearinghouseContext,
  controlNumber: string,
): string | null {
  const { usage } = ctx;
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    return "JSON document must be an object";
  }
  // U: the field name follows Stedi's institutional JSON (billing.npi); unverified against a 2xx. Fails closed.
  const npi = (document as { billing?: { npi?: unknown } }).billing?.npi;
  if (ctx.billingNpi !== undefined && npi !== ctx.billingNpi)
    return "the billing provider NPI does not match the context";
  const patientControlNumber = (
    document as { claimInformation?: { patientControlNumber?: unknown } }
  ).claimInformation?.patientControlNumber;
  if (patientControlNumber !== controlNumber)
    return "patientControlNumber does not match submission controlNumber";
  const indicator = (document as { usageIndicator?: unknown }).usageIndicator;
  return indicator === (usage === "test" ? "T" : "P")
    ? null
    : `usageIndicator does not match usage ${usage}`;
}

async function readJson(
  res: Response,
): Promise<{ raw: string; parsed: Record<string, unknown> | null }> {
  let raw: string;
  try {
    raw = await res.text();
  } catch {
    return { raw: "", parsed: null };
  }
  if (raw.length > 1_048_576) return { raw: "", parsed: null };
  try {
    const parsed: unknown = JSON.parse(raw);
    return {
      raw,
      parsed:
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null,
    };
  } catch {
    return { raw, parsed: null };
  }
}

/** Error codes from a Stedi 4xx body, restricted to short code-shaped strings (never descriptions). */
function errorCodes(body: Record<string, unknown> | null): string[] {
  const out: string[] = [];
  const top = body?.code;
  if (typeof top === "string" && SAFE_CODE.test(top)) out.push(top);
  const list = body?.errors;
  if (Array.isArray(list)) {
    for (const item of list) {
      const code = (item as { code?: unknown } | null)?.code;
      if (typeof code === "string" && SAFE_CODE.test(code)) out.push(code);
    }
  }
  return [...new Set(out)].slice(0, MAX_REPORTED_CODES);
}

/**
 * Statuses that prove Stedi did NOT take the request. Anything else (5xx, 408, 409 "in progress", 3xx, unknown) may
 * have been filed, so the reservation is kept and the retry re-sends under the same wire key rather than releasing the
 * control number for a fresh one.
 */
const DEFINITIVE_REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 422, 429]);

/** Caller-supplied ids end up in logs and the audit trail: keep them opaque, short and PHI-shaped-free. */
const KEY_SHAPE = /^[A-Za-z0-9_.:-]{1,128}$/;
const CONTROL_NUMBER_SHAPE = /^[A-Za-z0-9-]{1,64}$/;
const MAX_VENDOR_ID_LENGTH = 200;

function failure<T>(status: number, body: Record<string, unknown> | null): X12WorkerResult<T> {
  const codes = errorCodes(body);
  if (
    codes.some((code) =>
      ["ENROLLMENT_REQUIRED", "PROVIDER_NOT_ENROLLED", "NOT_ENROLLED"].includes(code),
    )
  ) {
    return degraded<T>(CH.NOT_ENROLLED, "the provider is not enrolled for this Stedi operation");
  }
  if (codes.includes("ACCOUNT_NOT_PROVISIONED")) {
    return degraded<T>(
      CH.NOT_PROVISIONED,
      "the Stedi account is not provisioned for this operation",
    );
  }
  if (status === 401 || status === 403) {
    return degraded<T>(CH.NOT_WIRED, "Stedi rejected the platform credential");
  }
  if (status === 409) {
    return degraded<T>(CH.IDEMPOTENCY_CONFLICT, "Stedi reports the idempotency key was reused");
  }
  if (status === 429 || status >= 500) {
    return degraded<T>(CH.UNAVAILABLE, `Stedi answered HTTP ${status}`);
  }
  const suffix = codes.length > 0 ? ` (${codes.join(", ")})` : "";
  return degraded<T>(CH.INVALID_REQUEST, `Stedi refused the request, HTTP ${status}${suffix}`);
}

/** The status endpoint distinguishes a bad key (401) from account-level AccessDenied (403). */
function claimStatusFailure<T>(
  status: number,
  body: Record<string, unknown> | null,
): X12WorkerResult<T> {
  if (status === 403) {
    const mapped = failure<T>(status, body);
    if (
      !mapped.ok &&
      (mapped.degraded.code === CH.NOT_ENROLLED || mapped.degraded.code === CH.NOT_PROVISIONED)
    ) {
      return mapped;
    }
    return degraded<T>(CH.NOT_PROVISIONED, "the Stedi account is not authorized for claim status");
  }
  return failure(status, body);
}

function vendorSubmissionIdOf(body: Record<string, unknown> | null): string | null {
  const reference = body?.claimReference as { correlationId?: unknown } | undefined;
  if (
    typeof reference?.correlationId === "string" &&
    reference.correlationId &&
    reference.correlationId.length <= MAX_VENDOR_ID_LENGTH
  ) {
    return reference.correlationId;
  }
  const meta = body?.meta as { traceId?: unknown } | undefined;
  if (
    typeof meta?.traceId === "string" &&
    meta.traceId &&
    meta.traceId.length <= MAX_VENDOR_ID_LENGTH
  ) {
    return meta.traceId;
  }
  return null;
}

const derivedSubmissionId = (idempotencyKey: string): string => `stedi:${idempotencyKey}`;

function submissionIdOf(body: Record<string, unknown> | null, idempotencyKey: string): string {
  return vendorSubmissionIdOf(body) ?? derivedSubmissionId(idempotencyKey);
}

/** The synchronous 277CA is a Stedi edit decision, never evidence of payer acceptance. */
function initialTestAckState(
  body: Record<string, unknown> | null,
  controlNumber: string,
): "accepted" | "rejected" | "unverified" {
  if (typeof body?.x12 !== "string") return "unverified";
  try {
    const { segments } = tokenizeInterchange(body.x12);
    if (segments.find((s) => s[0] === "ISA")?.[15] !== "T") return "unverified";
    if (segments.find((s) => s[0] === "ST")?.[1] !== "277") return "unverified";
    if (segments.find((s) => s[0] === "ST")?.[3] !== "005010X214") return "unverified";
    const claims = read277caStatusDates(body.x12);
    if (claims.length !== 1 || claims[0]?.claimControlNumber !== controlNumber) return "unverified";
    const category = claims[0].statusCategoryCode;
    if (category === "A1") return "accepted";
    if (category && /^A[3678]$/.test(category)) return "rejected";
    return "unverified";
  } catch {
    return "unverified";
  }
}

/** A sent attempt always carries the vendor id and the receipt time; anything else is not a receipt. */
function receiptOf(a: SubmissionAttempt, replayed: boolean): SubmissionReceipt | null {
  if (a.status !== "sent" || a.clearinghouseSubmissionId === null || a.receivedAt === null) {
    return null;
  }
  return {
    clearinghouseSubmissionId: a.clearinghouseSubmissionId,
    idempotencyKey: a.idempotencyKey,
    controlNumber: a.controlNumber,
    receivedAt: a.receivedAt,
    replayed,
  };
}

export class StediTransport implements ClearinghouseTransport {
  readonly vendor = "stedi" as const;
  private readonly apiKey: string;
  private readonly attempts: SubmissionAttemptStore;
  private readonly fetchImpl: typeof fetch;
  private readonly onTestClaimResponse?: StediTransportOptions["onTestClaimResponse"];
  private readonly enableTestReconciliation: boolean;
  private readonly onAnomaly: (anomaly: StediAnomaly) => void;
  private readonly now: () => Date;

  constructor(options: StediTransportOptions) {
    this.apiKey = options.apiKey;
    this.attempts = options.attempts;
    this.fetchImpl = options.fetch ?? fetch;
    this.onTestClaimResponse = options.onTestClaimResponse;
    this.enableTestReconciliation = options.enableTestReconciliation === true;
    this.onAnomaly = options.onAnomaly ?? (() => {});
    this.now = options.now ?? (() => new Date());
  }

  /** Read-only discovery for a held Test attempt; it never releases the outbound reservation. */
  discoverTestClaimReceipt(input: {
    readonly x12: string;
    readonly claimControlNumber: string;
    readonly dispatchStartedAt: Date;
  }): Promise<StediTestTransactionDiscovery> {
    if (!this.enableTestReconciliation)
      return Promise.resolve({ kind: "unresolved", reason: "test_reconciliation_disabled" });
    return discoverStediTestRawClaim({ ...input, apiKey: this.apiKey, fetch: this.fetchImpl });
  }

  /** Read-only later 277CA lookup. Test mode never uses the real-time 276/277 endpoint. */
  discoverTestClaim277ca(input: {
    readonly claimControlNumber: string;
    readonly dispatchStartedAt: Date;
  }): Promise<StediTest277caDiscovery> {
    if (!this.enableTestReconciliation)
      return Promise.resolve({ kind: "unresolved", reason: "test_reconciliation_disabled" });
    return discoverStediTest277ca({
      ...input,
      apiKey: this.apiKey,
      fetch: this.fetchImpl,
      now: this.now(),
    });
  }

  submitClaim(
    ctx: ClearinghouseContext,
    submission: ClearinghouseSubmission,
  ): Promise<X12WorkerResult<SubmissionReceipt>> {
    if (submission.kind !== "claim") {
      return Promise.resolve(refuse("submitClaim accepts kind=claim only"));
    }
    if (submission.adjustment) {
      return Promise.resolve(
        refuse("replacement and void are not supported through Stedi yet (Q17 is open)"),
      );
    }
    return this.submit(ctx, submission);
  }

  submitNotice(
    ctx: ClearinghouseContext,
    submission: ClearinghouseSubmission,
  ): Promise<X12WorkerResult<SubmissionReceipt>> {
    if (
      submission.kind !== "noe" &&
      submission.kind !== "notr" &&
      submission.kind !== "transfer_notice"
    ) {
      return Promise.resolve(refuse("submitNotice accepts kind=noe, notr or transfer_notice only"));
    }
    if (submission.adjustment) {
      return Promise.resolve(refuse("a notice cannot carry a claim adjustment"));
    }
    if (submission.payload.format !== "x12") {
      return Promise.resolve(refuse("notices are sent as raw X12"));
    }
    return this.submit(ctx, submission);
  }

  private async submit(
    ctx: ClearinghouseContext,
    submission: ClearinghouseSubmission,
  ): Promise<X12WorkerResult<SubmissionReceipt>> {
    const { payload } = submission;
    if (ctx.usage === "production" && !ctx.billingNpi) {
      return refuse("billingNpi is required for production usage");
    }
    if (!KEY_SHAPE.test(submission.idempotencyKey)) {
      return refuse("idempotencyKey must be 1-128 characters of A-Z a-z 0-9 _ . : -");
    }
    if (!CONTROL_NUMBER_SHAPE.test(submission.controlNumber)) {
      return refuse("controlNumber must be 1-64 characters of A-Z a-z 0-9 -");
    }
    const problem =
      payload.format === "x12"
        ? x12Problem(payload.x12, ctx, submission)
        : jsonProblem(payload.document, ctx, submission.controlNumber);
    if (problem) return refuse(problem);
    let scope: string;
    let identity: string;
    try {
      scope = scopeKey(ctx);
      identity = identityOf(submission);
    } catch {
      return refuse("submission could not be fingerprinted");
    }
    const reservedAt = this.now().toISOString();
    const held = await this.reserve(ctx, submission, {
      organizationId: ctx.organizationId,
      providerEntityId: ctx.providerEntityId,
      scope,
      usage: ctx.usage,
      idempotencyKey: submission.idempotencyKey,
      controlNumber: submission.controlNumber,
      kind: submission.kind,
      identity,
      status: "reserved",
      clearinghouseSubmissionId: null,
      firstReservedAt: reservedAt,
      reservedAt,
      receivedAt: null,
    });
    if (held) return held;

    const sent = await this.send(ctx, scope, submission);
    if (!sent.ok) {
      if (sent.ambiguous || sent.retainReservation) {
        if (ctx.usage !== "test") {
          // Production keeps the legacy same-key retry policy within Stedi's documented replay window.
          await this.abandonQuietly(ctx.organizationId, scope, submission, reservedAt);
        }
      } else {
        await this.releaseQuietly(ctx.organizationId, scope, submission);
      }
      // The request left (a timeout, a network error, a 5xx): tell the caller the file MAY have been filed even though the code is a
      // retryable CH_UNAVAILABLE, so it never treats a later failure of the same payload as clean.
      return sent.ambiguous && !sent.result.ok
        ? degraded(sent.result.degraded.code, sent.result.degraded.reason, true)
        : sent.result;
    }
    return this.complete(ctx, scope, submission, sent.id);
  }

  /**
   * Reserves the submission. Returns the result to hand back when this call must NOT send (replay, conflict, held),
   * or null when it owns the reservation and should send.
   */
  private async reserve(
    ctx: ClearinghouseContext,
    submission: ClearinghouseSubmission,
    attempt: SubmissionAttempt,
  ): Promise<X12WorkerResult<SubmissionReceipt> | null> {
    try {
      const { attempt: existing, reserved } = await this.attempts.reserve(attempt);
      if (reserved) return null;
      if (existing.scope !== attempt.scope || existing.idempotencyKey !== attempt.idempotencyKey) {
        return degraded(
          CH.IDEMPOTENCY_CONFLICT,
          "the control number was already submitted under another key",
        );
      }
      if (existing.identity !== attempt.identity) {
        return degraded(
          CH.IDEMPOTENCY_CONFLICT,
          "the idempotency key was used for a different submission",
        );
      }
      if (existing.status === "voided") {
        return degraded(
          CH.IDEMPOTENCY_CONFLICT,
          "an operator voided this key after a stuck attempt; use a new idempotency key and control number",
        );
      }
      if (existing.status === "sent") {
        const receipt = receiptOf(existing, true);
        return receipt
          ? { ok: true, data: receipt }
          : degraded(CH.UNAVAILABLE, "the earlier attempt's record is incomplete");
      }

      // Test qualification requires an observed reconciliation decision before another outbound request.
      // The worker may retry the job, but this durable reservation keeps every retry off the wire.
      // The existing operator settlement path can resolve the held attempt after the key window.
      if (ctx.usage === "test") {
        if (pastKeyWindow(existing.firstReservedAt, this.now())) {
          this.onAnomaly({ type: "stale_reservation", idempotencyKey: attempt.idempotencyKey });
        }
        return degraded(
          CH.UNAVAILABLE,
          "the earlier Stedi Test attempt is unresolved and requires reconciliation before another send",
          true,
        );
      }

      const age = this.now().getTime() - Date.parse(existing.reservedAt);
      if (pastKeyWindow(existing.firstReservedAt, this.now())) {
        this.onAnomaly({ type: "stale_reservation", idempotencyKey: attempt.idempotencyKey });
        return degraded(
          CH.UNAVAILABLE,
          "an earlier attempt is past the vendor's key window and needs reconciliation before a re-send",
        );
      }
      if (!(age >= IN_FLIGHT_MS)) {
        return degraded(
          CH.UNAVAILABLE,
          "an earlier attempt at this submission may still be in flight",
        );
      }
      const won = await this.attempts.retake(
        ctx.organizationId,
        attempt.scope,
        submission.idempotencyKey,
        existing.reservedAt,
        attempt.reservedAt,
      );
      return won
        ? null
        : degraded(CH.UNAVAILABLE, "an earlier attempt at this submission may still be in flight");
    } catch (e) {
      if (e instanceof PlatformControlNumberTaken) {
        return degraded(
          CH.IDEMPOTENCY_CONFLICT,
          "the control number is already in use on this platform; allocate a new one",
        );
      }
      return degraded(CH.UNAVAILABLE, "the submission record could not be reserved");
    }
  }

  private async abandonQuietly(
    organizationId: string,
    scope: string,
    submission: ClearinghouseSubmission,
    reservedAt: string,
  ): Promise<void> {
    try {
      const backdated = new Date(Date.parse(reservedAt) - IN_FLIGHT_MS + SETTLE_MS).toISOString();
      await this.attempts.retake(
        organizationId,
        scope,
        submission.idempotencyKey,
        reservedAt,
        backdated,
      );
    } catch {
      // The reservation ages out of the in-flight window on its own.
    }
  }

  private async releaseQuietly(
    organizationId: string,
    scope: string,
    submission: ClearinghouseSubmission,
  ): Promise<void> {
    try {
      await this.attempts.release(organizationId, scope, submission.idempotencyKey);
    } catch {
      // The reservation ages out and is retaken; nothing was filed.
    }
  }

  /**
   * Stedi has taken the submission; mark our record sent. Retried a few times, because losing it means a later
   * retry (after Stedi's 24 h key window, or under a new key) could file a duplicate. If the record cannot be made
   * the caller gets a retryable result and the reconciler gets a PHI-free anomaly.
   */
  private async complete(
    ctx: ClearinghouseContext,
    scope: string,
    submission: ClearinghouseSubmission,
    clearinghouseSubmissionId: string,
  ): Promise<X12WorkerResult<SubmissionReceipt>> {
    for (let i = 0; i < RECORD_ATTEMPTS; i++) {
      try {
        const stored = await this.attempts.complete(
          ctx.organizationId,
          scope,
          submission.idempotencyKey,
          clearinghouseSubmissionId,
          this.now().toISOString(),
        );
        const receipt = stored === null ? null : receiptOf(stored, false);
        if (receipt === null) break; // the reservation is gone; retrying cannot recreate it
        return { ok: true, data: receipt };
      } catch {
        // retry
      }
    }
    this.onAnomaly({
      type: "sent_but_unrecorded",
      idempotencyKey: submission.idempotencyKey,
      clearinghouseSubmissionId,
    });
    return degraded(
      CH.UNAVAILABLE,
      "submitted to Stedi but the attempt could not be recorded; retry with the same key and reconcile",
      true,
    );
  }

  /** One POST. Never throws. */
  private async send(
    ctx: ClearinghouseContext,
    scope: string,
    submission: ClearinghouseSubmission,
  ): Promise<SendResult> {
    const { payload } = submission;
    const url = `${BASE_URL}/${payload.format === "x12" ? "raw-x12-submission" : "submission"}`;
    const body = payload.format === "x12" ? { x12: payload.x12 } : payload.document;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: this.apiKey,
          "Content-Type": "application/json",
          "Idempotency-Key": wireIdempotencyKey(scope, submission.idempotencyKey),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        // A 30x must never silently turn the POST into a GET or follow to another origin.
        redirect: "error",
        keepalive: false, // see NO_REUSED_CONNECTION
      });
    } catch {
      return {
        ok: false,
        result: degraded(CH.UNAVAILABLE, "Stedi could not be reached"),
        ambiguous: true,
      };
    }
    const { raw, parsed } = await readJson(res);
    const initialAck =
      ctx.usage === "test" && submission.kind === "claim"
        ? initialTestAckState(parsed, submission.controlNumber)
        : "accepted";
    const vendorSubmissionId = vendorSubmissionIdOf(parsed);
    if (ctx.usage === "test" && submission.kind === "claim" && this.onTestClaimResponse) {
      try {
        if (!raw) throw new Error("missing protected response body");
        await this.onTestClaimResponse({
          context: ctx,
          submission,
          httpStatus: res.status,
          rawBody: raw,
          initialAckState: initialAck,
          vendorSubmissionId,
        });
      } catch {
        return {
          ok: false,
          result: degraded(CH.UNAVAILABLE, "Stedi Test response evidence could not be protected"),
          ambiguous: true,
        };
      }
    }
    if (!res.ok) {
      return {
        ok: false,
        result: failure(res.status, parsed),
        ambiguous: !DEFINITIVE_REFUSALS.has(res.status),
        retainReservation: ctx.usage === "test" && initialAck === "rejected",
      };
    }
    const id = submissionIdOf(parsed, submission.idempotencyKey);
    const reference = parsed?.claimReference as
      | { patientControlNumber?: unknown; payerId?: unknown }
      | undefined;
    if (
      parsed?.status !== "SUCCESS" ||
      (ctx.usage === "test" && !vendorSubmissionId) ||
      initialAck !== "accepted" ||
      (submission.kind === "claim" &&
        reference?.patientControlNumber !== undefined &&
        reference.patientControlNumber !== submission.controlNumber) ||
      (ctx.usage !== "test" &&
        submission.kind === "claim" &&
        reference?.payerId !== undefined &&
        reference.payerId !== ctx.payerId)
    ) {
      return {
        ok: false,
        result: degraded(
          initialAck === "rejected" ? CH.INVALID_REQUEST : CH.UNAVAILABLE,
          initialAck === "rejected"
            ? "Stedi Test edits rejected the claim; the acknowledgment requires protected reconciliation"
            : "Stedi returned an unverified or mismatched submission response",
        ),
        ambiguous: initialAck !== "rejected",
        retainReservation: initialAck === "rejected",
      };
    }
    if (id === derivedSubmissionId(submission.idempotencyKey)) {
      this.onAnomaly({ type: "derived_submission_id", idempotencyKey: submission.idempotencyKey });
    }
    return { ok: true, id };
  }

  validateOnly(
    _ctx: ClearinghouseContext,
    _submission: ClearinghouseSubmission,
  ): Promise<X12WorkerResult<ValidationReport>> {
    // MUST NOT call a submission endpoint: on a provisioned account a payload that passes edits is filed.
    return notImplemented("validateOnly (no dry-run endpoint is documented)");
  }

  checkEligibility(
    _ctx: ClearinghouseContext,
    _req: ClearinghouseEligibilityRequest,
  ): Promise<X12WorkerResult<ClearinghouseEligibilityResult>> {
    return notImplemented("eligibility");
  }

  fetchAcknowledgments(
    _ctx: ClearinghouseContext,
    _cursor: string | null,
  ): Promise<X12WorkerResult<Page<AckEvent>>> {
    return notImplemented("acknowledgments");
  }

  fetchRemittances(
    _ctx: ClearinghouseContext,
    _cursor: string | null,
  ): Promise<X12WorkerResult<Page<RemittanceFile>>> {
    return notImplemented("remittances");
  }

  async fetchClaimStatus(
    ctx: ClearinghouseContext,
    controlNumber: string,
    inquiry?: ClaimStatusInquiry,
  ): Promise<X12WorkerResult<ClaimStatus>> {
    // Stedi's current contract requires production usage and a production API key; Test API keys do not support 276/277.
    // STEDI_TEST_API_KEY is never read by this adapter. An explicit test context is refused before HTTP.
    if (ctx.usage !== "production") {
      return degraded(
        CH.NOT_WIRED,
        "Stedi real-time claim status is unavailable for Test-mode claims",
      );
    }
    if (!inquiry) {
      return refuse("claim status: an inquiry (subscriber, provider, service dates) is required");
    }
    if (!ctx.billingNpi) {
      return refuse(
        "claim status: the billing provider NPI is missing from the clearinghouse context",
      );
    }
    if (inquiry.billingProvider.npi !== ctx.billingNpi) {
      return degraded(CH.IDENTITY_MISMATCH, "the billing provider NPI does not match the context");
    }
    const built = buildClaimStatusRequest({
      ...inquiry,
      controlNumber,
      payerId: ctx.payerId,
      canonicalPayerId: inquiry.canonicalPayerId ?? ctx.canonicalPayerId,
      billingNpi: ctx.billingNpi,
      today: this.now().toISOString().slice(0, 10),
    });
    if (!built.ok) return { ok: false, degraded: built.degraded };
    let res: Response;
    try {
      res = await this.fetchImpl(STEDI_CLAIM_STATUS_URL, {
        method: "POST",
        headers: { Authorization: this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(built.data),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: "error",
        keepalive: false,
      });
    } catch {
      return degraded(CH.UNAVAILABLE, "Stedi could not be reached");
    }
    const { parsed } = await readJson(res);
    if (!res.ok) return claimStatusFailure(res.status, parsed);
    const payerIds = [ctx.payerId, inquiry.canonicalPayerId ?? ctx.canonicalPayerId].filter(
      (id, index, all): id is string =>
        typeof id === "string" && id.length > 0 && all.indexOf(id) === index,
    );
    return parseClaimStatusResponse(
      {
        controlNumber,
        patientControlNumber: inquiry.patientControlNumber,
        payerClaimNumber: inquiry.payerClaimNumber,
        payerIds,
        billingNpi: ctx.billingNpi,
      },
      parsed,
    );
  }

  verifyAndParseEvent(_webhook: RawWebhook): Promise<X12WorkerResult<ClearinghouseEvent>> {
    return notImplemented("event verification");
  }
}
