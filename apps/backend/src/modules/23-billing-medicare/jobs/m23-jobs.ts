import { createHash, randomUUID } from "node:crypto";
import {
  type ClaimDocument837i,
  type ClaimState,
  type ClaimTransitionEvent,
  DDE_WATCHDOG_LOOKAHEAD_DAYS,
  type EligibilityOutcome,
  canTransition as canClaimTransition,
  deriveControlNumber,
  generateExternalPatientControlNumber,
  medicareReceiptDay,
  noeMachine,
  parseControlNumber,
  reduce as reduceClaim,
  repositories,
} from "@chartwarden/billing";
import type { DbClient } from "@chartwarden/db";
import * as schema from "@chartwarden/db/schema";
import { TenantAccountRepository } from "@chartwarden/saas-tenant-platform";
// apps/backend/src/modules/23-billing-medicare/jobs/m23-jobs.ts — M23 LIVE BullMQ wiring for the §4.8 jobs.
//
// The thin, infra-touching adapter that turns the @chartwarden/billing PURE domain (the claim/noe/notr lifecycle
// reducers, the validation rule registry, the HIPPS/SIA/sequestration/TOB calculators, the control-number
// deriver) into running BullMQ `Worker`s + the cron-schedule `Queue`s. @chartwarden/billing ships NO BullMQ
// catalog (P1/P2 = pure), so this file holds BOTH the worker construction AND the processor LOGIC — mirroring
// apps/backend/src/modules/27-cost-report/jobs/m27-jobs.ts file-for-file in posture:
//   • `new Worker(queue, processor, { connection, concurrency })` + `new Queue(...)`; injected connection; the
//     caller owns lifecycle/`close()`. NOTHING runs at import (constructing a Worker is what opens the Valkey
//     connection — that happens only inside these functions, never in tests / at module load).
//   • per-job `withOrgContext(orgId)` RLS envelope (every §4.8 WORK queue is ORG-scoped, F09): the worker opens
//     the tx on the org from the job payload and REBUILDS the repos over that tx so every write carries
//     `app.org_id` (without it the RLS WITH CHECK denies the insert).
//   • Claim submit/retry use the authoritative in-process 837I renderer and org-scoped clearinghouse transport;
//     they do not depend on the legacy HTTP X12/MAC gateway. Legacy notice and raw-ack groups remain explicitly
//     capability-gated on their X12/MAC ports. Unbound orgs and unavailable capabilities fail closed at execution.
//   • D2 outbox-only: every state transition emits its §4.10 `m23.*` event through the injected outbox IN THE
//     SAME transaction as the mutation (the composition root binds the catalog-validating tx publisher with
//     `bindCallerModule("m23")`).
//
// IMPORT BOUNDARY (the M23 kernel lesson — differs from M27): M23 declares M1 and M34 dependencies for narrow
// owner readers/repositories. The claim kernel still supplies `repositories.BillingDb`; M23 does not read
// M1/M34-owned tables directly, and the one row/insert TYPE it needs is derived from the repo's own method
// param (`NewClaimAck`).
//
// M23 carries NO PHI and NEVER the MBI digit (D13 / §3.6 / §8.7) — every payload is IDs + aggregate billing
// facts only. The MBI is unlocked + zeroed entirely inside the bound HETS seam, never crossing into this file.
// The actor id a §4.8 worker's `withOrgContext` carries is the empty-string system sentinel (M4 NULLIFs it).
//
// AI-BLOCK (D13): no `@chartwarden/ai-platform` import anywhere here; a background job has no acting user.
import { CONSUMER_USER_ID } from "@chartwarden/shared/route-kit";
import { systemOrgContext, withOrgContext } from "@chartwarden/tenancy";
import {
  CH,
  CLEARINGHOUSE_VENDOR_ENV,
  type ClearinghouseTransport,
  type HospiceHistory,
  type StediClaimJson,
  assertNoMbi,
  parseClearinghouseVendor,
  scopeKey,
} from "@chartwarden/x12-837-client";
import { type ConnectionOptions, Queue, Worker } from "bullmq";
import { and, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import {
  type HoldableJob,
  holdUnlessClaimsBillingEntitled,
} from "../../../bootstrap/claims-billing-gate";
import { readProviderIdentityOnTx } from "../../../bootstrap/provider-entity-resolver";
import { upsertRepeatingJob } from "../../../bootstrap/queue-scheduler";
import { isPlatformClaimMdAccount, shouldRunLegacyClaimMdAckPoll } from "../claimmd-capture/config";
import { claimMdEvidenceAccountMatches, claimMdEvidenceFor } from "../claimmd-evidence/store";
import type { WorkerAlertPort } from "../services/alert-ports";
import { buildClaim837iPersistencePort, loadAndRender837i } from "../services/claim-837i-loader";
import { type Claim837iSubmitDeps, renderClaimForTransport } from "../services/claim-837i-submit";
import { reviewedClaimSourceIsStale } from "../services/claim-preview-integrity";
import type { DdeWatchdogPort } from "../services/dde-watchdog";
import { failNoticeAttemptBeforeDispatch } from "../services/external-notice-filing";
import type { MedicareNoticeDispatchStateMachine } from "../services/medicare-notice-dispatch";
import type { MedicareNoticeIssueObservation } from "../services/medicare-notice-operational-issues";
import { noticeDeadlineIssueObservation } from "../services/medicare-notice-operational-issues";
import {
  MedicareNoticeRenderHold,
  type MedicareNoticeRenderer,
} from "../services/medicare-notice-renderer";
import {
  type SyntheticClaimRenderer,
  invokeSyntheticClaimMdFakeUpload,
  syntheticArtifactDigest,
  syntheticClaimMdTestArtifactMatches,
  syntheticClaimMdTestRuntimeAllowed,
  syntheticFakeTransportRuntimeAllowed,
} from "../services/synthetic-claim-transport";
import { BAA_EXPIRY_WARN_DAYS, baaDaysLeft, baaEnded } from "../tenant-clearinghouse/baa";
import type { BaaEnding } from "../tenant-clearinghouse/baa-expiry-notice";
import { reportRevokedResponsesPending } from "../tenant-clearinghouse/revoked-responses-alert";
import { isVoidM23Claim } from "../void-claim";
import { CLAIMMD_M23_PAYER_ROUTES_ENV, CLEARINGHOUSE_PAYER_ID_ENV } from "./clearinghouse-context";
import {
  ClearinghouseTransportError,
  type M23TransportDeps,
  OFFLINE_CLEARINGHOUSE_AUTHORITY_STALE,
  type TransportAck,
  activeTransport,
  assertOrgBound,
  authorizeOfflineClearinghouseTransaction,
  failureLabel,
  hasPerOrgTransport,
  priorClaimAttempt,
  pullTransportAcks,
  submissionKeyFor,
  transportForOrg,
  transportUpload,
  transportUploadPerOrg,
} from "./clearinghouse-submission";
import {
  type ClearinghouseState,
  clearinghouseStateFor,
  holdJobWhileUnbound,
  isCredentialUnreadable,
  reportClearinghouseUnresolved,
} from "./clearinghouse-unbound-hold";
import {
  type AckPayerDates,
  type OfflineSyntheticClearinghouseAckProvenance,
  applyNoticeAck,
  sanitizeAckReasonCodes,
} from "./notice-ack-jobs";
import {
  M23_NOTICE_PARK_QUEUES,
  assertNoticeMayTransmit,
  noticeIdOfJob,
  noticeSubmissionIdOfJob,
  parkNoticeForExternalFiling,
  settleNoticeJobAttempt,
} from "./notice-external-filing";
import {
  type M23CronQueueName,
  type M23QueueParam,
  M23_CRON_QUEUES,
  M23_JOB_SCHEDULES,
  M23_QUEUES,
  M23_QUEUE_PARAMS,
  m23JobId,
} from "./queues";
import {
  type GenerateTransferNotice,
  type TransferNoticeSubmitJob,
  applyTransferNoticeAck,
} from "./transfer-notice-jobs";

const {
  ClaimRepository,
  ClaimSubmissionRepository,
  ClaimAcknowledgmentRepository,
  EligibilityCheckRepository,
  NoeRepository,
  NotrRepository,
  ValidationRunRepository,
  ValidationResultRepository,
  ValidationOverrideRepository,
} = repositories;

/** The package-kernel Drizzle handle (a `withOrgContext` tx satisfies it structurally). */
type BillingDb = repositories.BillingDb;

const M23_CRON_LOCK_DURATION_MS = 10 * 60_000;

/**
 * The `claim_acknowledgment` insert shape — DERIVED from the repo's own `append` param (rather than importing
 * the M1-owned db schema leaf) so this module takes no schema-leaf import at all (the M23 import boundary +
 * the table-ownership check's import-token false-positive both stay satisfied).
 */
type NewClaimAck = Parameters<InstanceType<typeof ClaimAcknowledgmentRepository>["append"]>[0];

// ── the fail-closed unbound-port thunk (the M27 `unboundWorkerPort` precedent) ────────────────────────────

/**
 * Throw a typed `M23WorkerPortUnbound` for a still-missing infra/seam port. Called LAZILY inside a port method
 * body so the throw happens only when a JOB RUNS — never at port-bundle construction. NEVER fails open: a
 * missing port denies + fails the job rather than fabricating a submission / acknowledgment / eligibility result.
 */
export function unboundWorkerPort(portName: string, hint: string): never {
  throw new Error(`M23WorkerPortUnbound: ${portName} — ${hint}`);
}

// ── §4.8 job payloads (the producer fans these onto the WORK queues) ──────────────────────────────────────
//
// INTEGRATION CONTRACT: the ALREADY-BUILT `routes/write-service-drizzle.ts` producer enqueues payloads WITHOUT
// `organizationId` (its dedupe key `${org}:${id}…` carries it). Because every §4.8 WORK queue is ORG-scoped,
// the composition-root `JobEnqueuePort` adapter MUST enrich each job's `data` with `organizationId` (parse it
// from the dedupe key) before `Queue.add`. The workers below read `organizationId` from `job.data` and
// fail-closed when it is absent.

export interface ClaimSubmitJob {
  readonly organizationId: string;
  readonly claimId: string;
  readonly submissionId: string;
  readonly claimControlNumber: string;
  readonly externalPatientControlNumber: string;
  readonly attemptIndex: number;
  readonly expectedRouteFingerprint?: string;
  readonly reviewedSourceFingerprint?: string;
  /** A queue hint only. The worker must re-read the matching durable authorization. */
  readonly syntheticAuthorizationId?: string;
}
export interface ClaimSubmitRetryJob {
  readonly organizationId: string;
  readonly claimId: string;
  readonly submissionId: string;
  readonly attemptIndex: number;
  readonly expectedRouteFingerprint?: string;
}
export interface NoeSubmitJob {
  readonly organizationId: string;
  readonly noeId: string;
  /** The `claim_submission` attempt this job was enqueued for (the submit route appended it QUEUED). Required. */
  readonly submissionId: string;
}
export interface NotrSubmitJob {
  readonly organizationId: string;
  readonly notrId: string;
  /** See {@link NoeSubmitJob.submissionId}. */
  readonly submissionId: string;
}
export interface EligibilityRefreshJob {
  readonly organizationId: string;
  readonly patientId: string;
  readonly providerEntityId: string;
  readonly asOfServiceDate: string;
}
export interface ValidationRunJob {
  readonly organizationId: string;
  readonly claimId: string;
  readonly validationRunId: string;
  readonly trigger: string;
}
export interface RevalidateConsumerJob {
  readonly organizationId: string;
  /** The originating outbox event id (the §4.8 `(event_id, target_claim_id)` idempotency tuple). */
  readonly eventId: string;
  readonly eventName: string;
  /** The changed upstream fact's payload (id-keyed; the resolver maps it to affected claims). */
  readonly eventPayload: Record<string, unknown>;
}

// ── injected ports (the composition root binds; every genuinely-missing one carries a lazy fail-closed thunk) ──

/** A single §4.10 `m23.*` outbox emission (mirrors the M23 service `OutboxEmitInput`). */
export interface WorkerOutboxInput {
  readonly eventName: string;
  readonly payload: Record<string, unknown>;
  /** `null` only for a genuinely platform-wide event (no single tenant it belongs to, e.g. the MAC-portal
   *  health probe — a MAC jurisdiction serves many provider entities across many orgs) — mirrors
   *  {@link OutboxPublishInput.organizationId} (apps/backend/src/bootstrap/outbox-persister.ts) exactly;
   *  widened from `string` (F-1xx, #248) so `runMacPortalHealth`'s platform-status emit type-checks against
   *  the SAME `deps.outbox` binding every org-scoped `m23.*` emit in this file already uses. */
  readonly organizationId: string | null;
  readonly aggregateKind: string;
  readonly aggregateId: string;
}

/** The §4.10 `m23.*` transactional-outbox emitter (writes the `outbox_event` row on the worker's tx). */
export interface WorkerOutboxPort {
  publish(tx: BillingDb, input: WorkerOutboxInput): Promise<void>;
}

export type { WorkerAlertPort } from "../services/alert-ports";

/** The x12-837-client sidecar (`generate-837i`/`generate-noe`/`generate-notr`/`eligibility-270`/`parse-*`). */
export interface X12ClientPort {
  generate837i(input: {
    readonly organizationId: string;
    readonly claimId: string;
    readonly claimControlNumber: string;
    /** The claim facts the gateway renders (`@chartwarden/billing` `ClaimDocument837i`): today the TOB, the
     *  service window and the CMS Pub. 100-04 Ch. 11 §30.3 discharge codes → CL103 / HI*BG / HI*BH. */
    readonly claimDocument: ClaimDocument837i;
  }): Promise<{ readonly x12: string; readonly correlationId: string }>;
  generateNoe(input: {
    readonly organizationId: string;
    readonly noeId: string;
    readonly noeControlNumber: string;
  }): Promise<{ readonly x12: string; readonly correlationId: string }>;
  generateNotr(input: {
    readonly organizationId: string;
    readonly notrId: string;
    readonly notrControlNumber: string;
  }): Promise<{ readonly x12: string; readonly correlationId: string }>;
  /** The 8xC / 8xD transfer notice (`POST /generate-transfer-notice`); the reference rendering is
   *  `build837iTransferNotice` in `@chartwarden/x12-837-client`. Optional so older bindings stay valid —
   *  an absent binding fails the job closed (`unboundWorkerPort`). */
  generateTransferNotice?: GenerateTransferNotice;
  parse999(input: {
    readonly macJurisdiction: string;
    readonly rawFileUri: string;
  }): Promise<readonly Parsed999[]>;
  parse277ca(input: {
    readonly macJurisdiction: string;
    readonly rawFileUri: string;
  }): Promise<readonly Parsed277ca[]>;
}

/** A parsed 999 result line (PHI-free: control number + functional-group ack status + reason codes). */
export interface Parsed999 {
  readonly organizationId: string;
  readonly claimId: string;
  readonly submissionId: string;
  readonly claimControlNumber: string;
  readonly accepted: boolean;
  readonly reasonCodes: readonly string[];
  readonly ackFileUri: string;
  /** The 999's own GS04 functional group date (ISO) — a 999 has no status date (`read999EnvelopeDates`). */
  readonly functionalGroupDate?: string | null;
  /** The 999's ISA09 interchange date (ISO), the fallback when GS04 is absent. */
  readonly interchangeDate?: string | null;
  /**
   * Set by a clearinghouse adapter (`routeAckEvent`, ADR-0053 D2): the answer is the clearinghouse's, not the MAC's. It
   * rides the 999 edge, so it can reach `ack_pending` but never `ack_accepted`, and is recorded as such.
   */
  readonly stage?: "clearinghouse";
}

/** A parsed 277CA result (PHI-free: claim-level accept/reject/partial + payer control number + reason codes). */
export interface Parsed277ca {
  readonly organizationId: string;
  readonly claimId: string;
  readonly submissionId: string;
  readonly outcome: "accepted" | "rejected" | "partial";
  readonly payerClaimControlNumber: string;
  readonly reasonCodes: readonly string[];
  readonly ackFileUri: string;
  /** STC02 — the MAC's status information effective date (ISO) for this claim / notice (`read277caStatusDates`). */
  readonly statusEffectiveDate?: string | null;
}

/** The MAC-portal transport (upload generated files; pull pending ack files; probe availability). */
export interface MacPortalPort {
  upload(input: {
    readonly organizationId: string;
    /** The submitting provider entity (M40); the transport resolves the MAC jurisdiction from its credential. */
    readonly providerEntityId: string;
    readonly effectiveDate?: string;
    readonly kind: "claim_837i" | "noe" | "notr" | "transfer_notice";
    readonly x12: string;
    /** The same claim as Stedi's JSON; a Stedi-bound transport sends this instead of the raw X12. */
    readonly stediJson?: StediClaimJson;
    readonly controlNumber: string;
    readonly idempotencyKey?: string;
    /** Present for claim submissions so Claim.MD evidence binds the real M23 source attempt. */
    readonly claimId?: string;
    readonly submissionId?: string;
    readonly attemptIndex?: number;
    readonly locationId?: string | null;
    readonly noticeId?: string;
    readonly expectedRouteFingerprint?: string;
    /** Immutable validation source fingerprint captured by the prepared submission. */
    readonly reviewedSourceFingerprint?: string;
    readonly submittedLines?: readonly {
      readonly internalClaimLineId: string | null;
      readonly revenueCode: string;
      readonly procedureCode: string | null;
      readonly serviceFrom: string;
      readonly serviceTo: string;
      readonly units: string;
      readonly chargeCents: number;
    }[];
  }): Promise<{
    readonly accepted: boolean;
    readonly generatedFileUri: string;
  }>;
  /** List pending 999 ack files for a MAC jurisdiction (the cron poller's source). */
  pullPending999(macJurisdiction: string): Promise<readonly { readonly rawFileUri: string }[]>;
  pullPending277ca(macJurisdiction: string): Promise<readonly { readonly rawFileUri: string }[]>;
  /** HEAD on the portal-status-page; `true` when up (the §4.8 mac-portal.health probe). */
  probeHealth(macJurisdiction: string): Promise<boolean>;
}

/**
 * The hospice election / benefit-period history derived from a HETS 271 (Companion Guide §7.16). Built by
 * `deriveHospiceHistory` in `@chartwarden/x12-837-client`; carries no MBI (NPIs + dates + codes only).
 */
export type HetsHospiceHistory = HospiceHistory;

/** One HETS round-trip result. PHI-minimal: no MBI, no name, no DOB (D13 / §3.6 / §8.7). */
export interface HetsEligibilityResult {
  readonly outcome: EligibilityOutcome;
  /** PHI-free reason code when the outcome is not a resolved Part A answer (`mbi_not_on_file`, `HETS_TIMEOUT`, …). */
  readonly reason: string | null;
  readonly partAEffectiveDate: string | null;
  readonly partATerminationDate: string | null;
  readonly hospiceElectionOnFile: boolean;
  /** The hospice history, or null when no usable 271 came back (transport error, AAA, 999, no MBI on file). */
  readonly hospice: HetsHospiceHistory | null;
  /** AAA rejections as `<loop>:<AAA03>` (e.g. `2100C:72`). */
  readonly rejectionCodes: readonly string[];
  /** Which transport answered — `sandbox` results are synthetic and flagged as such downstream. */
  readonly transport: "core_mime" | "sandbox";
  /** The TRN trace number of the 270 (PHI-free), stored as `worker_correlation_id`. */
  readonly correlationId: string | null;
  /** Always null today: the raw 271 echoes the MBI, so it is never stored (D13). */
  readonly responseFileUri: string | null;
  readonly staleAt: Date;
}

/**
 * The HETS 270/271 eligibility seam (§4.4). The bound impl (`hets-eligibility.ts`) unlocks the patient MBI via
 * the M5 `MbiUnlockReader`, builds + sends the 270, parses the 271 and releases the MBI — so the MBI NEVER
 * crosses into this file (D13 / §3.6). Unbound (no `M23_HETS_TRANSPORT`) it fails closed on call.
 */
export interface HetsEligibilityPort {
  check(input: {
    readonly organizationId: string;
    readonly patientId: string;
    readonly providerEntityId: string;
    readonly asOfServiceDate: string;
    /**
     * The id the worker INTENDS to append the `eligibility_check` row under — the MBI-disclosure audit's subject (a
     * uuid). The disclosure audit commits in the M5 reader's own transaction, so if the worker later fails or the job
     * retries, that audit may name a row that was never persisted (expected over-audit; the audit is not deferred).
     */
    readonly eligibilityCheckId: string;
  }): Promise<HetsEligibilityResult>;
}

/** The §2.2 NOE/NOTR window stamp — sets `window_breached_at` (the append-only repos expose no plain update). */
export interface NoticeWindowPort {
  recordBreach(input: {
    readonly tx: BillingDb;
    readonly kind: "noe" | "notr";
    readonly noticeId: string;
    readonly expectedVersion: number;
    readonly breachedAt: Date;
  }): Promise<void>;
}

/**
 * The validation-run executor (the `validation-run` queue's processor delegate). Bound by the composition root
 * to the M23 `claim-validation-service` so the rule-library run + result persistence + claim transition live in
 * ONE home (not duplicated here). Runs inside the worker's `withOrgContext` tx. FAIL-CLOSED until bound.
 */
export interface ClaimValidationRunnerPort {
  run(input: {
    readonly tx: BillingDb;
    readonly organizationId: string;
    readonly claimId: string;
    readonly validationRunId: string;
    readonly trigger: string;
  }): Promise<void>;
}

/**
 * The §4.8 revalidation target resolver (the `revalidate.consumer` shaping seam). Given a consumed upstream
 * event (`m5.patient.*`, `m6.election.*`, `m8.encounter.signed`, `m40.canonical.updated`, …), it returns every
 * M23 claim in VALIDATING or READY that depends on the changed fact. FAIL-CLOSED until bound (the consumer
 * skips no claim silently — it throws so a missing resolver is a loud no-op, never a fabricated empty set).
 */
export interface RevalidationTargetResolverPort {
  resolve(input: {
    readonly tx: BillingDb;
    readonly organizationId: string;
    readonly eventName: string;
    readonly eventPayload: Record<string, unknown>;
  }): Promise<readonly { readonly claimId: string }[]>;
}

/** Enqueue a follow-on `validation-run` job (the revalidate consumer's producer side). FAIL-CLOSED until bound. */
export interface JobEnqueuePort {
  enqueue(
    queueName: string,
    dedupeKey: string,
    payload: Record<string, unknown>,
  ): Promise<{ readonly jobId: string }>;
}

/** The platform active-org enumerator the per-org crons fan across (M2; under `withPlatformContext`). */
export interface ActiveOrgListPort {
  listActiveOrgs(): Promise<readonly { readonly organizationId: string }[]>;
}

/** The MAC-jurisdiction enumerator the per-jurisdiction ack-pull + portal-health crons fan across. */
export interface MacJurisdictionListPort {
  listJurisdictions(): Promise<readonly { readonly macJurisdiction: string }[]>;
}

/** BullMQ sink used by the transactional-outbox submission-request consumer. */
export function buildM23SubmissionQueuePort(connection: ConnectionOptions): {
  readonly port: {
    enqueue(
      queueName:
        | "claim.submit"
        | "claim.submit.retry"
        | "noe.submit"
        | "notr.submit"
        | "transfer_notice.submit",
      jobId: string,
      payload: Record<string, unknown>,
    ): Promise<void>;
  };
  readonly queues: readonly Queue[];
} {
  const cache = new Map<string, Queue>();
  const queueFor = (name: string) => {
    let queue = cache.get(name);
    if (!queue) {
      queue = new Queue(name, { connection });
      cache.set(name, queue);
    }
    return queue;
  };
  return {
    port: {
      async enqueue(queueName, jobId, payload) {
        const params =
          queueName === "claim.submit"
            ? M23_QUEUE_PARAMS.claimSubmit
            : queueName === "claim.submit.retry"
              ? M23_QUEUE_PARAMS.claimSubmitRetry
              : queueName === "noe.submit"
                ? M23_QUEUE_PARAMS.noeSubmit
                : queueName === "transfer_notice.submit"
                  ? M23_QUEUE_PARAMS.transferNoticeSubmit
                  : M23_QUEUE_PARAMS.notrSubmit;
        await queueFor(queueName).add(queueName, payload, {
          jobId: m23JobId(queueName, jobId),
          attempts: params.attempts,
          backoff: params.backoff,
          removeOnComplete: { count: 500 },
          removeOnFail: false,
        });
      },
    },
    get queues() {
      return [...cache.values()];
    },
  };
}

/**
 * F-153 (#248) — the `revalidate.consumer` PRODUCER: a BullMQ sink for the six live
 * `outbox-consumers/m23-revalidate-triggers.ts` bindings. `runRevalidateConsumer` (this file, above) has been
 * a registered, running worker since the launch-worker set landed; nothing has ever added a job to this
 * queue. The jobId is the ORIGINATING OUTBOX EVENT id — a redelivery of the same upstream event is a
 * BullMQ-level no-op before the resolver ever runs a second time (the per-target `validation-run` fan-out
 * inside `runRevalidateConsumer` carries its own, separate `(org, claim, event)` idempotency key regardless).
 */
export function buildM23RevalidateEnqueuePort(connection: ConnectionOptions | undefined): {
  readonly port: {
    enqueue(job: RevalidateConsumerJob): Promise<{ readonly jobId: string }>;
  };
  readonly queues: readonly Queue[];
} {
  if (!connection) {
    return {
      port: {
        async enqueue() {
          unboundWorkerPort(
            "revalidateEnqueue",
            "no Valkey connection configured — cannot enqueue 'revalidate.consumer' (set the queue connection at boot)",
          );
        },
      },
      queues: [],
    };
  }
  const queue = new Queue(M23_QUEUES.revalidateConsumer, { connection });
  return {
    port: {
      async enqueue(job) {
        const jobId = `m23:${M23_QUEUES.revalidateConsumer}:${job.eventId}`;
        await queue.add(M23_QUEUES.revalidateConsumer, job, {
          jobId,
          attempts: M23_QUEUE_PARAMS.revalidateConsumer.attempts,
          backoff: M23_QUEUE_PARAMS.revalidateConsumer.backoff,
          removeOnComplete: { count: 500 },
          removeOnFail: false,
        });
        return { jobId };
      },
    },
    queues: [queue],
  };
}

// ── the dep bag the composition root injects ──────────────────────────────────────────────────────────────

/**
 * The dependencies the live M23 worker wiring binds the §4.8 worker/cron ports over. The bindable infra (the
 * Valkey connection + the org-scoped Drizzle client) is wired to real adapters; every still-missing
 * cross-module / platform / x12 / portal port carries a LAZY fail-closed thunk default until the integrator
 * binds it — so the host boots green with zero adapters present (RULE 4).
 */
export interface M23WorkerDeps {
  /** The Valkey/Redis connection the `Worker`/`Queue` open over (injected; the M27 jobs shape). */
  readonly connection: ConnectionOptions;
  /** The Drizzle client used by worker scopes; claim submit/retry processors open multiple short phases. */
  readonly db: BillingDb;
  /** Injected clock (deterministic in tests; every instant is stamped through this). */
  now?: () => Date;
  // ── bindable cross-module / platform / x12 / portal ports (lazy fail-closed default until bound) ──
  readonly outbox?: WorkerOutboxPort;
  readonly alerts?: WorkerAlertPort;
  readonly x12?: X12ClientPort;
  readonly macPortal?: MacPortalPort;
  /**
   * The bound clearinghouse transport (ADR-0053, #707). When `transport.binding.vendor` is set the claim/NOE/NOTR submit
   * and retry workers and the ack pulls use it and never the legacy `macPortal` (X12 generation still comes from `x12`).
   * Unset or an unbound binding keeps the legacy ports.
   */
  readonly transport?: M23TransportDeps;
  /** When account-wide Claim.MD capture or dispatch is active, disable provider-scoped legacy ack polls. */
  readonly claimMdResponseCaptureActive?: boolean;
  readonly claimMdAckDispatcherActive?: boolean;
  /** Platform Claim.MD production submissions stay held until the account-wide response path is enabled. */
  readonly claimMdPlatformResponseReconciliationReady?: boolean;
  /**
   * The 837I loader's ports (admission, MBI unlock, patient identity/address, parties). When a clearinghouse vendor is
   * bound the claim submit/retry workers render the claim through the loader with these, and fail the attempt on a gap;
   * they never fall back to the sidecar's thin document. `registerM23LaunchWorkers` refuses to build without them.
   */
  readonly claim837i?: Claim837iSubmitDeps;
  /** Internal-only authoritative notice renderer. It prepares/retrieves encrypted artifacts; it never uploads. */
  readonly noticeRenderer?: MedicareNoticeRenderer;
  /** Durable artifact-to-attempt fencing. Composed now, invoked only after gateway qualification. */
  readonly noticeDispatch?: MedicareNoticeDispatchStateMachine;
  /** Replaces {@link renderClaimForTransport} (the suites that exercise transport semantics, not rendering). */
  readonly renderClaim?: typeof renderClaimForTransport;
  /** Exact institutional renderer for the isolated, non-transmitting qualification lane. */
  readonly syntheticClaimRenderer?: SyntheticClaimRenderer;
  /** Institutional loader bound to the persisted inactive test route; absent in ordinary workers. */
  readonly syntheticClaim837i?: Claim837iSubmitDeps;
  /** Built by isolated application composition; defaults to a network-denying fetch and never uses the production binding. */
  readonly syntheticClaimMdTestTransport?: {
    readonly credentialReference: string;
    readonly transport: Pick<ClearinghouseTransport, "submitClaim">;
  };
  readonly hets?: HetsEligibilityPort;
  readonly noticeWindow?: NoticeWindowPort;
  readonly validationRunner?: ClaimValidationRunnerPort;
  readonly revalidationTargets?: RevalidationTargetResolverPort;
  readonly enqueue?: JobEnqueuePort;
  readonly activeOrgs?: ActiveOrgListPort;
  /** Tenant and platform-ops notice for an active tenant-held clearinghouse BAA near or past its recorded end date. */
  readonly onBaaEnding?: (ending: BaaEnding) => void;
  readonly jurisdictions?: MacJurisdictionListPort;
  /** ADR-0052 — files a DDE work item for each at-risk NOE/NOTR the window-watch crons walk (absent ⇒ no item). */
  readonly ddeWatchdog?: DdeWatchdogPort;
  /** Persist the same window-watch evidence for the unified operational issue worklist. */
  readonly noticeIssueSync?: {
    synchronize(
      organizationId: string,
      observations: readonly MedicareNoticeIssueObservation[],
    ): Promise<void>;
    flushNotifications(organizationId: string): Promise<number>;
    evaluateOrganization?(organizationId: string): Promise<void>;
  };
  /** Structured logger for failures that must not abort the cron (ids only, never PHI). */
  readonly logger?: { error(fields: Record<string, unknown>, message: string): void };
  /**
   * What the acknowledgment pull does for an organization whose vendor BAA a platform operator revoked (it is skipped): tell the
   * tenant when responses may still be owed. Absent = the stock reporter over `db` and `alerts` (revoked-responses-alert.ts).
   */
  readonly reportRevokedResponses?: (organizationId: string) => Promise<void>;
}

/** Dependencies the common claim submit/retry workers consume. Legacy ports are optional fallbacks only;
 * Claim.MD/Stedi use `transport` and the authoritative loader, and never need a MAC/X12 gateway to register. */
export type M23ClaimSubmissionWorkerDeps = Pick<
  M23WorkerDeps,
  | "connection"
  | "db"
  | "now"
  | "outbox"
  | "alerts"
  | "x12"
  | "macPortal"
  | "transport"
  | "claimMdPlatformResponseReconciliationReady"
  | "claim837i"
  | "renderClaim"
  | "syntheticClaimRenderer"
  | "syntheticClaim837i"
  | "syntheticClaimMdTestTransport"
  | "logger"
>;

// ── the bound port bundles (bind what we can; lazy throw-on-call for the genuinely-missing infra) ───────────

function outboxOf(deps: Pick<M23WorkerDeps, "outbox">): WorkerOutboxPort {
  return (
    deps.outbox ?? {
      publish: () =>
        unboundWorkerPort(
          "outbox.publish",
          "bind the live transactional-outbox dispatcher (bindCallerModule('m23') — every §4.10 m23.* emit)",
        ),
    }
  );
}

function alertsOf(deps: Pick<M23WorkerDeps, "alerts">): WorkerAlertPort {
  return (
    deps.alerts ?? {
      dispatch: () =>
        unboundWorkerPort(
          "alerts.dispatch",
          "bind the M36 alert router (the §4.9 M23_ALERT_RULES typed alerts)",
        ),
    }
  );
}

function x12Of(deps: Pick<M23WorkerDeps, "x12">): X12ClientPort {
  const u = (fn: string) =>
    unboundWorkerPort(
      `x12.${fn}`,
      "bind the x12-837-client sidecar (generate-837i/noe/notr, parse-999/277ca)",
    );
  return (
    deps.x12 ?? {
      generate837i: () => u("generate837i"),
      generateNoe: () => u("generateNoe"),
      generateNotr: () => u("generateNotr"),
      parse999: () => u("parse999"),
      parse277ca: () => u("parse277ca"),
    }
  );
}

function macPortalOf(
  deps: Pick<M23WorkerDeps, "macPortal" | "transport">,
  resolvedOrgTransport?: M23TransportDeps | null,
): MacPortalPort {
  const u = (fn: string) =>
    unboundWorkerPort(
      `macPortal.${fn}`,
      "bind the MAC-portal transport (x12-837-client/mac-portal/<juris>.ts)",
    );
  const legacy: MacPortalPort = deps.macPortal ?? {
    upload: () => u("upload"),
    pullPending999: () => u("pullPending999"),
    pullPending277ca: () => u("pullPending277ca"),
    probeHealth: () => u("probeHealth"),
  };
  // #707: a configured vendor owns every upload; the legacy portal is never the fallback. (The pending-file pulls and
  // the health probe stay legacy: the ack crons branch on `activeTransport` before they reach the portal.)
  // Tenant clearinghouses: every organization resolves its own transport and never falls back to the legacy portal.
  if (hasPerOrgTransport(deps)) {
    if (resolvedOrgTransport === undefined)
      return { ...legacy, upload: transportUploadPerOrg(deps) };
    // The caller already checked this immutable submission's binding against one authoritative
    // per-org resolution. Keep that exact adapter for the send; resolving again here could route
    // the upload through a config changed after validation.
    if (resolvedOrgTransport === null) {
      return {
        ...legacy,
        upload: async () => {
          throw new Error("the organization's clearinghouse binding is unavailable");
        },
      };
    }
    return { ...legacy, upload: transportUpload(resolvedOrgTransport) };
  }
  const transport = activeTransport(deps);
  return transport ? { ...legacy, upload: transportUpload(transport) } : legacy;
}

function hetsOf(deps: M23WorkerDeps): HetsEligibilityPort {
  return (
    deps.hets ?? {
      check: () =>
        unboundWorkerPort(
          "hets.check",
          "bind the HETS 270/271 seam (unlocks the M5 MbiUnlockReader MBI + zeroes it; MBI never persists, §3.6)",
        ),
    }
  );
}

function noticeWindowOf(deps: M23WorkerDeps): NoticeWindowPort {
  return (
    deps.noticeWindow ?? {
      recordBreach: () =>
        unboundWorkerPort(
          "noticeWindow.recordBreach",
          "bind the noe-notr-state-service window-breach stamp (sets window_breached_at version-checked)",
        ),
    }
  );
}

function validationRunnerOf(deps: M23WorkerDeps): ClaimValidationRunnerPort {
  return (
    deps.validationRunner ?? {
      run: () =>
        unboundWorkerPort(
          "validationRunner.run",
          "bind the M23 claim-validation-service (runs the rule library + persists results + transitions the claim)",
        ),
    }
  );
}

function revalidationTargetsOf(deps: M23WorkerDeps): RevalidationTargetResolverPort {
  return (
    deps.revalidationTargets ?? {
      resolve: () =>
        unboundWorkerPort(
          "revalidationTargets.resolve",
          "bind the revalidation-target resolver (changed-fact event → affected VALIDATING/READY claims)",
        ),
    }
  );
}

function enqueueOf(deps: M23WorkerDeps): JobEnqueuePort {
  return (
    deps.enqueue ?? {
      enqueue: () =>
        unboundWorkerPort(
          "enqueue.enqueue",
          "bind the JobEnqueuePort producer (the revalidate consumer's fan-out)",
        ),
    }
  );
}

function activeOrgsOf(deps: Pick<M23WorkerDeps, "activeOrgs">): ActiveOrgListPort {
  return (
    deps.activeOrgs ?? {
      listActiveOrgs: () =>
        unboundWorkerPort(
          "activeOrgs.listActiveOrgs",
          "bind the M2 active-org enumerator (the per-org cron fan-out) under withPlatformContext",
        ),
    }
  );
}

function jurisdictionsOf(deps: M23WorkerDeps): MacJurisdictionListPort {
  return (
    deps.jurisdictions ?? {
      listJurisdictions: () =>
        unboundWorkerPort(
          "jurisdictions.listJurisdictions",
          "bind the MAC-jurisdiction enumerator (the per-jurisdiction ack-pull + portal-health crons)",
        ),
    }
  );
}

// ── shared helpers ──────────────────────────────────────────────────────────────────────────────────────

/** Drive the pure §2.2 claim reducer for a worker-side transition; returns the next state or throws on illegal. */
function nextClaimState(from: ClaimState, event: ClaimTransitionEvent): ClaimState {
  const result = reduceClaim(from, event);
  if (result.error) {
    throw new Error(`illegal claim transition ${from} --${event}--> (${result.error})`);
  }
  return result.state;
}

/**
 * The unresolved BLOCKING (error-severity, un-overridden) failures of a claim's latest validation run
 * (§2.3) — the SAME query `routes/write-service-drizzle.ts`'s `submitClaim` runs before enqueueing the
 * `claim.submit` job. Duplicated rather than imported: the route slice and the worker slice don't share a
 * module, and the guard the pure reducer enforces on `submit` needs this recomputed HERE too, at the
 * moment the worker is about to actually transition READY → SUBMITTED (not just at enqueue time).
 */
async function unresolvedBlockingFailuresForClaim(tx: BillingDb, claimId: string): Promise<number> {
  const run = await new ValidationRunRepository(tx).findLatestForClaim(claimId);
  if (!run) return Number.POSITIVE_INFINITY; // never validated → cannot be READY-clean
  const failures = await new ValidationResultRepository(tx).listFailuresForRun(run.id);
  if (failures.length === 0) return 0;
  const overrides = await new ValidationOverrideRepository(tx).listByResultIds(
    failures.map((f) => f.id),
  );
  const overridden = new Set(overrides.map((o) => o.resultId));
  return failures.filter((f) => f.severity === "error" && !overridden.has(f.id)).length;
}

/**
 * Preflight the pure §2.3 `submit` guard against the claim's LIVE unresolved-blocking-failure count
 * BEFORE the worker physically transmits anything to the MAC. Without this, `nextClaimState(claim.state,
 * "submit")` always fails `GUARD_FAILED` (the guard is fail-closed on an omitted context — see
 * `packages/billing/src/machines/claim.ts`), which used to throw only AFTER the real 837I upload had
 * already happened, rolling back the terminalize write inside the same tx with no retry and no alert
 * (the claim stayed stuck in `ready` forever while the MAC had already received it). Returns the
 * post-submit state on success, or the reducer's error code when the claim is no longer submit-eligible
 * (a concurrent `revalidate` moved it out of `ready`, or a new blocking failure appeared since the route
 * enqueued the job) — callers MUST check this before calling the x12/MAC-portal ports.
 */
async function preflightClaimSubmit(
  tx: BillingDb,
  claim: repositories.ClaimRecord,
): Promise<{ readonly to: ClaimState } | { readonly error: string }> {
  const unresolvedBlockingFailures = await unresolvedBlockingFailuresForClaim(tx, claim.id);
  const result = reduceClaim(claim.state, "submit", {
    unresolvedBlockingFailures,
  });
  return result.error ? { error: result.error } : { to: result.state };
}

/** A stable RFC-4122-shaped uuid derived from a seed (sha256 → v4 layout), so replays collapse to one id. */
export function deterministicUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = ["8", "9", "a", "b"][Number.parseInt(hex[16] ?? "0", 16) % 4] as string;
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** The NOE/NOTR filing window (days). `m23.{noe,notr}.window_warning` reports how far into it a notice is. */
const NOTICE_WINDOW_DAYS = 5;

/**
 * Whole-day count from `now` to a `yyyy-mm-dd` window target (negative when past). "Today" is the Eastern (CMS) calendar day, the
 * same one the record service and the DDE lookahead judge by: UTC runs a day ahead in the Eastern evening and would call the
 * target day itself a breach.
 */
function daysToTarget(targetDate: string, now: Date): number {
  const target = new Date(`${targetDate}T00:00:00.000Z`).getTime();
  const today = new Date(`${medicareReceiptDay(now)}T00:00:00.000Z`).getTime();
  return Math.round((target - today) / (24 * 60 * 60 * 1000));
}

/**
 * The generate-837i claim document for a persisted claim. THROWS when the discharge codes are not resolved
 * (`patient_status_code` NULL) — the submit preflight already requires a passing validation run, whose
 * `bereavement_discharge_legitimacy` rule blocks unresolved codes, so this is defense in depth: the throw
 * lands in the caller's catch and fails the attempt (`failed_worker`) rather than sending a claim without
 * a patient status.
 */
export function claimDocumentFor(
  claim: {
    readonly id: string;
    readonly tob: string;
    readonly serviceFrom: string;
    readonly serviceTo: string;
    readonly patientStatusCode: string | null;
    readonly conditionCodes: unknown;
    readonly occurrenceCodes: unknown;
    /** Migration 0378 — the derived occurrence spans (late-NOE OSC 77). Absent on a pre-0378 caller shape. */
    readonly occurrenceSpans?: unknown;
    /** Migration 1057 — UB-04 FL 14 / FL 15, from the M6 admission. Absent on a pre-1057 caller shape. */
    readonly admissionTypeCode?: string | null;
    readonly admissionSourceCode?: string | null;
    /** Migration 1059 — wage-index value codes 61 / G8. Absent on a pre-1059 caller shape. */
    readonly valueCodes?: unknown;
  },
  claimControlNumber: string,
): ClaimDocument837i {
  if (claim.patientStatusCode === null) {
    throw new Error(`claim ${claim.id} has no patient discharge status (re-validate the claim)`);
  }
  const conditionCodes = Array.isArray(claim.conditionCodes)
    ? claim.conditionCodes.filter((c): c is string => typeof c === "string")
    : [];
  const occurrenceCodes = Array.isArray(claim.occurrenceCodes)
    ? claim.occurrenceCodes.flatMap((o: unknown) => {
        const r = o as { code?: unknown; date?: unknown } | null;
        return r && typeof r.code === "string" && typeof r.date === "string"
          ? [{ code: r.code, date: r.date }]
          : [];
      })
    : [];
  const occurrenceSpans = Array.isArray(claim.occurrenceSpans)
    ? claim.occurrenceSpans.flatMap((o: unknown) => {
        const r = o as { code?: unknown; from?: unknown; through?: unknown } | null;
        return r &&
          typeof r.code === "string" &&
          typeof r.from === "string" &&
          typeof r.through === "string"
          ? [{ code: r.code, from: r.from, through: r.through }]
          : [];
      })
    : [];
  return {
    claimId: claim.id,
    claimControlNumber,
    tob: claim.tob,
    serviceFrom: claim.serviceFrom,
    serviceTo: claim.serviceTo,
    admissionTypeCode: claim.admissionTypeCode ?? null,
    admissionSourceCode: claim.admissionSourceCode ?? null,
    valueCodes: Array.isArray(claim.valueCodes)
      ? claim.valueCodes.flatMap((v: unknown) => {
          const r = v as { code?: unknown; cbsaCode?: unknown } | null;
          return r && typeof r.code === "string" && typeof r.cbsaCode === "string"
            ? [{ code: r.code, cbsaCode: r.cbsaCode }]
            : [];
        })
      : [],
    dischargeCodes: { patientStatus: claim.patientStatusCode, conditionCodes, occurrenceCodes },
    occurrenceSpans,
  };
}

/**
 * The 837I for one claim attempt. With a clearinghouse vendor bound it is the loader's render of the persisted claim (a
 * gap throws, so the caller records `failed_worker` with the gap names); with none it is the legacy sidecar document.
 */
async function generateClaim837i(
  tx: BillingDb,
  deps: Pick<M23WorkerDeps, "transport" | "claim837i" | "renderClaim" | "x12">,
  organizationId: string,
  claim: Parameters<typeof claimDocumentFor>[0] & { readonly providerEntityId: string },
  claimControlNumber: string,
  externalPatientControlNumber: string,
  /**
   * The org's transport, resolved by the CALLER (see {@link transportForOrg}): resolving it here, inside the caller's open
   * transaction, took a second pooled connection while that transaction held one, which can starve the pool when every
   * submit worker is mid-job.
   */
  transport: M23TransportDeps | null,
): Promise<{
  readonly x12: string;
  readonly stediJson?: StediClaimJson;
  readonly correlationId: string;
  readonly sourceFingerprint: string | null;
  readonly submittedLines?: Awaited<ReturnType<typeof renderClaimForTransport>>["submittedLines"];
}> {
  if (!transport) {
    const legacyContext = deps.transport?.contexts;
    const legacyAttempts = deps.transport?.attempts;
    if (deps.claim837i && legacyContext && legacyAttempts) {
      // Keep the legacy MAC upload route, but use the same authoritative renderer as preparation so
      // the bytes sent are the business content the operator reviewed. The vendor binding is absent;
      // only the route/transport selection remains legacy.
      const rendered = await renderClaimForTransport({
        tx,
        deps: deps.claim837i,
        contextFor: legacyContext.contextFor,
        organizationId,
        claim,
        claimControlNumber: externalPatientControlNumber,
        interchangeFor: async (context) => {
          const memo = await legacyAttempts.allocateInterchangeNumber(
            organizationId,
            scopeKey(context),
            submissionKeyFor("claim", claimControlNumber),
            context.usage,
          );
          return { interchangeNumber: Number(memo.number), renderedAt: memo.renderedAt };
        },
      });
      return { ...rendered, correlationId: randomUUID() };
    }
    const legacy = await x12Of(deps).generate837i({
      organizationId,
      claimId: claim.id,
      claimControlNumber: externalPatientControlNumber,
      claimDocument: claimDocumentFor(claim, externalPatientControlNumber),
    });
    return { ...legacy, sourceFingerprint: null };
  }
  // An organization with no live clearinghouse is refused here, before the claim is rendered for a vendor it does not have.
  assertOrgBound(transport, "claim_837i");
  if (!deps.claim837i && !deps.renderClaim) {
    return unboundWorkerPort(
      "claim837i",
      "bind the 837I loader ports (admission, MBI unlock, patients, addresses, parties) beside the clearinghouse transport",
    );
  }
  const attempts = transport.attempts;
  const rendered = await (deps.renderClaim ?? renderClaimForTransport)({
    tx,
    deps: deps.claim837i as Claim837iSubmitDeps,
    contextFor: transport.contexts.contextFor,
    organizationId,
    claim,
    claimControlNumber: externalPatientControlNumber,
    // Remembered under the key the transport files this submission under, so a redelivery renders the same ISA13.
    interchangeFor: async (context) => {
      if (!attempts) {
        throw new Error(
          "the clearinghouse attempt store is not bound, so an 837I interchange number cannot be allocated",
        );
      }
      const memo = await attempts.allocateInterchangeNumber(
        organizationId,
        scopeKey(context),
        submissionKeyFor("claim", claimControlNumber),
        context.usage,
      );
      return { interchangeNumber: Number(memo.number), renderedAt: memo.renderedAt };
    },
  });
  // A `submitted` attempt must carry a worker correlation id (the terminalize trigger); the sidecar used to mint it.
  return { ...rendered, correlationId: randomUUID() };
}

// ── the §4.8 WORK processors (each runs INSIDE the worker's per-job withOrgContext tx) ──────────────────────

/**
 * `claim.submit` (§4.8): drain `m23.claim.submit_requested` — generate the 837I via the x12 sidecar, upload to
 * the MAC portal, drive the §2.2 READY/DRAFT → SUBMITTED transition (pure reducer, version-checked), and emit
 * `m23.claim.submitted`. On a portal failure emit `m23.claim.submission_failed` (the retry queue pickup signal)
 * and rethrow so BullMQ records the failed attempt. All x12/portal calls sit behind the fail-closed binds.
 */
/** @deprecated Use `runClaimSubmit`; retained temporarily for historical direct processor tests only. */
export async function runClaimSubmitWithinLegacyTransaction(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: ClaimSubmitJob,
): Promise<void> {
  const outbox = outboxOf(deps);
  const claims = new ClaimRepository(tx);
  const submissions = new ClaimSubmissionRepository(tx);
  const now = (deps.now ?? (() => new Date()))();

  const claim = await claims.findById(job.claimId);
  if (!claim) throw new Error(`claim ${job.claimId} not found`);
  const reservedSubmission = await submissions.findById(job.submissionId);
  if (
    !reservedSubmission ||
    reservedSubmission.claimId !== job.claimId ||
    reservedSubmission.organizationId !== job.organizationId ||
    reservedSubmission.attemptIndex !== job.attemptIndex
  ) {
    throw new Error("claim submission reservation does not match the worker job");
  }
  // Tenant clearinghouses: the vendor is the ORG's own (per-organization binding), never the platform's.
  // (This deprecated processor is handed an already-open transaction, so it cannot resolve before it; it resolves once.)
  const orgTransport = await transportForOrg(deps, job.organizationId);
  const claimMd = orgTransport?.binding.vendor === "claimmd";
  if (
    claimMd &&
    (!job.reviewedSourceFingerprint ||
      job.reviewedSourceFingerprint !== reservedSubmission.reviewedSourceFingerprint)
  ) {
    await submissions.terminalize(job.submissionId, {
      outcome: "held_stale_source",
      outcomeReason: "CLAIM_PREVIEW_STALE",
      generatedFileUri: null,
      submittedAt: null,
      workerCorrelationId: null,
    });
    return;
  }

  // Preflight the §2.3 submit guard BEFORE transmitting anything — never physically upload a claim that
  // is no longer submit-eligible (see {@link preflightClaimSubmit}).
  const preflight = await preflightClaimSubmit(tx, claim);
  if ("error" in preflight) {
    const reason = `claim is no longer submit-eligible (${preflight.error}, state=${claim.state})`;
    await submissions.terminalize(job.submissionId, {
      outcome: "failed_worker",
      outcomeReason: reason,
      generatedFileUri: null,
      submittedAt: null,
      workerCorrelationId: null,
    });
    await outbox.publish(tx, {
      eventName: "m23.claim.submission_failed",
      organizationId: job.organizationId,
      aggregateKind: "claim",
      aggregateId: job.claimId,
      payload: {
        claimId: job.claimId,
        submissionId: job.submissionId,
        attemptIndex: job.attemptIndex,
        ...(job.expectedRouteFingerprint
          ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
          : {}),
        reason,
      },
    });
    return;
  }

  let generated: {
    readonly x12: string;
    readonly stediJson?: StediClaimJson;
    readonly correlationId: string | null;
    readonly sourceFingerprint: string | null;
    readonly submittedLines?: Awaited<ReturnType<typeof generateClaim837i>>["submittedLines"];
  } | null = null;
  let uploaded: {
    readonly accepted: boolean;
    readonly generatedFileUri: string;
  } | null = null;
  try {
    generated = await generateClaim837i(
      tx,
      deps,
      job.organizationId,
      claim,
      job.claimControlNumber,
      reservedSubmission.externalPatientControlNumber ?? "",
      orgTransport,
    );
    if (
      reviewedClaimSourceIsStale(
        reservedSubmission.reviewedSourceFingerprint,
        generated.sourceFingerprint,
        claimMd,
      )
    ) {
      await submissions.terminalize(job.submissionId, {
        outcome: "held_stale_source",
        outcomeReason: "CLAIM_PREVIEW_STALE",
        generatedFileUri: null,
        submittedAt: null,
        workerCorrelationId: generated.correlationId,
      });
      return;
    }
    uploaded = await macPortalOf(deps, orgTransport).upload({
      organizationId: job.organizationId,
      providerEntityId: claim.providerEntityId,
      effectiveDate: claim.serviceFrom,
      kind: "claim_837i",
      x12: generated.x12,
      stediJson: generated.stediJson,
      submittedLines: generated.submittedLines,
      controlNumber: job.claimControlNumber,
      claimId: job.claimId,
      submissionId: job.submissionId,
      attemptIndex: job.attemptIndex,
      expectedRouteFingerprint: job.expectedRouteFingerprint,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await submissions.terminalize(job.submissionId, {
      outcome: generated ? "failed_portal" : "failed_worker",
      outcomeReason: reason,
      generatedFileUri: null,
      submittedAt: null,
      workerCorrelationId: generated?.correlationId ?? null,
    });
    await outbox.publish(tx, {
      eventName: "m23.claim.submission_failed",
      organizationId: job.organizationId,
      aggregateKind: "claim",
      aggregateId: job.claimId,
      payload: {
        claimId: job.claimId,
        submissionId: job.submissionId,
        attemptIndex: job.attemptIndex,
        ...(job.expectedRouteFingerprint
          ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
          : {}),
        reason,
      },
    });
    return;
  }

  if (!uploaded || !generated) {
    throw new Error("submission transport returned without a complete result");
  }
  if (!uploaded.accepted) {
    const reason = "MAC portal rejected the 837I upload";
    await submissions.terminalize(job.submissionId, {
      outcome: "failed_portal",
      outcomeReason: reason,
      generatedFileUri: uploaded.generatedFileUri,
      submittedAt: null,
      workerCorrelationId: generated.correlationId,
    });
    await outbox.publish(tx, {
      eventName: "m23.claim.submission_failed",
      organizationId: job.organizationId,
      aggregateKind: "claim",
      aggregateId: job.claimId,
      payload: {
        claimId: job.claimId,
        submissionId: job.submissionId,
        attemptIndex: job.attemptIndex,
        ...(job.expectedRouteFingerprint
          ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
          : {}),
        reason,
      },
    });
    return;
  }

  await submissions.terminalize(job.submissionId, {
    outcome: "submitted",
    outcomeReason: null,
    generatedFileUri: uploaded.generatedFileUri,
    submittedAt: now,
    workerCorrelationId: generated.correlationId,
  });

  const result = await claims.transitionToState(job.claimId, claim.version, preflight.to);
  if (!result.ok)
    throw new Error(`claim ${job.claimId} version conflict on submit (${result.currentVersion})`);

  await outbox.publish(tx, {
    eventName: "m23.claim.submitted",
    organizationId: job.organizationId,
    aggregateKind: "claim",
    aggregateId: job.claimId,
    payload: {
      claimId: job.claimId,
      submissionId: job.submissionId,
      claimControlNumber: job.claimControlNumber,
      macJurisdiction: claim.macJurisdiction,
      submittedAt: now.toISOString(),
    },
  });
}

/**
 * `claim.submit.retry` (§4.8): retry the MAC-portal upload with exponential backoff (BullMQ-managed, max 5
 * attempts via {@link M23_QUEUE_PARAMS}). Appends a NEW `claim_submission` attempt row, re-uploads, and on
 * success transitions the claim. When the attempt budget is exhausted it emits `m23.claim.submission_stalled`
 * (severity=critical) so the §4.9 stalled alert fires. Mirrors {@link runClaimSubmit}'s submit path.
 */
/** @deprecated Use `runClaimSubmitRetry`; retained temporarily for historical direct processor tests only. */
export async function runClaimSubmitRetryWithinLegacyTransaction(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: ClaimSubmitRetryJob,
): Promise<void> {
  const outbox = outboxOf(deps);
  const claims = new ClaimRepository(tx);
  const submissions = new ClaimSubmissionRepository(tx);
  const now = (deps.now ?? (() => new Date()))();
  const attemptIndex = job.attemptIndex + 1;

  const claim = await claims.findById(job.claimId);
  if (!claim) throw new Error(`claim ${job.claimId} not found`);
  const priorSubmission = await submissions.findById(job.submissionId);
  if (
    !priorSubmission ||
    priorSubmission.claimId !== job.claimId ||
    priorSubmission.attemptIndex !== job.attemptIndex
  ) {
    throw new Error(`claim submission ${job.submissionId} does not match the retry request`);
  }

  if (attemptIndex >= M23_QUEUE_PARAMS.claimSubmitRetry.attempts) {
    await outbox.publish(tx, {
      eventName: "m23.claim.submission_stalled",
      organizationId: job.organizationId,
      aggregateKind: "claim",
      aggregateId: job.claimId,
      payload: {
        claimId: job.claimId,
        submissionId: job.submissionId,
        attemptIndex,
        expectedRouteFingerprint: job.expectedRouteFingerprint,
        reason: "retry budget exhausted",
      },
    });
    await alertsOf(deps).dispatch({
      alertCode: "m23.claim.submission_stalled",
      severity: "critical",
      organizationId: job.organizationId,
      payload: {
        claimId: job.claimId,
        submissionId: job.submissionId,
        attemptIndex,
        ...(job.expectedRouteFingerprint
          ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
          : {}),
      },
    });
    return;
  }

  // #706/#707: a prior attempt left IN DOUBT at the clearinghouse (the file may have reached the MAC portal, which does
  // not dedupe) must be reconciled, not re-sent under a fresh control number.
  // An operator's settlement (the clearinghouse-attempt resolve route) is the way out: "not filed" voids the key so a
  // fresh control number may be sent; "filed" means the claim is already at the MAC and must not be sent again.
  let filedAs: string | null = null;
  const transport = await transportForOrg(deps, job.organizationId);
  if (transport?.binding.vendor && priorSubmission.outcomeReason?.includes(CH.IN_DOUBT)) {
    const earlier = await priorClaimAttempt(
      transport,
      job.organizationId,
      claim.providerEntityId,
      priorSubmission.claimControlNumber,
    );
    if (earlier?.status === "sent" && earlier.clearinghouseSubmissionId) {
      filedAs = `clearinghouse:${transport.binding.vendor}:${earlier.clearinghouseSubmissionId}`;
    } else if (earlier?.status !== "voided") {
      // Deliberate dead end (#754): `released` (the vendor provably did not take it) is NOT retryable here. `find`
      // hides released rows, so it is indistinguishable from "no record", and a submission still marked in doubt
      // beside a released attempt is a state no worker path produces (a redelivered submit overwrites the reason).
      // Fail closed and let the stalled alert page a human; the resolve routes only act on reserved rows.
      throw new Error(
        `claim submission ${job.submissionId} is in doubt at the clearinghouse (${CH.IN_DOUBT}); reconcile it before retrying`,
      );
    }
  }

  // Preflight the §2.3 submit guard BEFORE transmitting anything — mirrors {@link runClaimSubmit}. A
  // concurrent `revalidate` (or a new blocking failure) since the last attempt means this claim must not
  // be re-transmitted; fail this attempt instead (the retry budget check above still applies on the next
  // delivery, so a permanently-ineligible claim eventually stalls+alerts rather than retrying forever).
  const preflight = await preflightClaimSubmit(tx, claim);
  if ("error" in preflight) {
    const reason = `claim is no longer submit-eligible (${preflight.error}, state=${claim.state})`;
    const recorded = await submissions.append({
      organizationId: job.organizationId,
      providerEntityId: claim.providerEntityId,
      kind: "claim_837i",
      claimId: job.claimId,
      claimControlNumber: priorSubmission.claimControlNumber,
      attemptIndex,
      outcome: "failed_worker",
      outcomeReason: reason,
      reviewedSourceFingerprint: priorSubmission.reviewedSourceFingerprint,
      generatedFileUri: null,
      submittedAt: null,
      workerCorrelationId: null,
    });
    // A redelivery after this attempt already succeeded collapses onto its row (idempotent append): nothing failed.
    if (recorded.outcome !== "failed_worker") return;
    await outbox.publish(tx, {
      eventName: "m23.claim.submission_failed",
      organizationId: job.organizationId,
      aggregateKind: "claim",
      aggregateId: job.claimId,
      payload: {
        claimId: job.claimId,
        submissionId: job.submissionId,
        attemptIndex,
        ...(job.expectedRouteFingerprint
          ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
          : {}),
        reason,
      },
    });
    return;
  }

  const parsedControlNumber = parseControlNumber(priorSubmission.claimControlNumber);
  if (!parsedControlNumber) {
    throw new Error(`claim submission ${job.submissionId} has an invalid control number`);
  }
  // A claim settled as filed keeps its control number: the MAC's acknowledgments arrive under it.
  const claimControlNumber =
    filedAs === null
      ? deriveControlNumber({
          ccn: parsedControlNumber.ccn,
          serviceFrom: claim.serviceFrom,
          claimId: claim.id,
          attemptIndex,
        })
      : priorSubmission.claimControlNumber;
  const externalPatientControlNumber =
    filedAs === null
      ? generateExternalPatientControlNumber()
      : priorSubmission.externalPatientControlNumber;
  if (!externalPatientControlNumber)
    throw new Error(
      "historical submission has no external patient control number; retry requires review",
    );

  let generated: {
    readonly x12: string;
    readonly stediJson?: StediClaimJson;
    readonly correlationId: string | null;
    readonly sourceFingerprint: string | null;
    readonly submittedLines?: Awaited<ReturnType<typeof generateClaim837i>>["submittedLines"];
  } | null = null;
  let uploaded: {
    readonly accepted: boolean;
    readonly generatedFileUri: string;
  } | null = null;
  let failureReason: string | null = null;
  try {
    if (filedAs !== null) {
      uploaded = { accepted: true, generatedFileUri: filedAs };
    } else {
      generated = await generateClaim837i(
        tx,
        deps,
        job.organizationId,
        claim,
        claimControlNumber,
        externalPatientControlNumber,
        transport,
      );
      if (
        reviewedClaimSourceIsStale(
          priorSubmission.reviewedSourceFingerprint,
          generated.sourceFingerprint,
          transport?.binding.vendor === "claimmd",
        )
      ) {
        await submissions.append({
          organizationId: job.organizationId,
          providerEntityId: claim.providerEntityId,
          kind: "claim_837i",
          claimId: job.claimId,
          claimControlNumber,
          externalPatientControlNumber,
          clearinghouseVendor: priorSubmission.clearinghouseVendor,
          clearinghouseAccountReference: priorSubmission.clearinghouseAccountReference,
          clearinghouseMode: priorSubmission.clearinghouseMode,
          clearinghouseConfigId: priorSubmission.clearinghouseConfigId,
          clearinghouseConfigVersion: priorSubmission.clearinghouseConfigVersion,
          clearinghouseCredentialFingerprint: priorSubmission.clearinghouseCredentialFingerprint,
          expectedRouteFingerprint: priorSubmission.expectedRouteFingerprint,
          attemptIndex,
          outcome: "held_stale_source",
          outcomeReason: "CLAIM_PREVIEW_STALE",
          reviewedSourceFingerprint: priorSubmission.reviewedSourceFingerprint,
          generatedFileUri: null,
          submittedAt: null,
          workerCorrelationId: generated.correlationId,
        });
        return;
      }
      uploaded = await macPortalOf(deps, transport).upload({
        organizationId: job.organizationId,
        providerEntityId: claim.providerEntityId,
        kind: "claim_837i",
        x12: generated.x12,
        stediJson: generated.stediJson,
        submittedLines: generated.submittedLines,
        controlNumber: externalPatientControlNumber,
        idempotencyKey: `m23.claim.${claimControlNumber}`,
        claimId: job.claimId,
        submissionId: job.submissionId,
        attemptIndex,
        expectedRouteFingerprint: job.expectedRouteFingerprint,
      });
      if (!uploaded.accepted) failureReason = "MAC portal rejected the retry upload";
    }
  } catch (err) {
    failureReason = err instanceof Error ? err.message : String(err);
  }

  const submission = await submissions.append({
    organizationId: job.organizationId,
    providerEntityId: claim.providerEntityId,
    kind: "claim_837i",
    claimId: job.claimId,
    claimControlNumber,
    externalPatientControlNumber,
    clearinghouseVendor: priorSubmission.clearinghouseVendor,
    clearinghouseAccountReference: priorSubmission.clearinghouseAccountReference,
    clearinghouseMode: priorSubmission.clearinghouseMode,
    clearinghouseConfigId: priorSubmission.clearinghouseConfigId,
    clearinghouseConfigVersion: priorSubmission.clearinghouseConfigVersion,
    clearinghouseCredentialFingerprint: priorSubmission.clearinghouseCredentialFingerprint,
    expectedRouteFingerprint: priorSubmission.expectedRouteFingerprint,
    attemptIndex,
    reviewedSourceFingerprint: priorSubmission.reviewedSourceFingerprint,
    outcome: failureReason ? (generated ? "failed_portal" : "failed_worker") : "submitted",
    outcomeReason: failureReason,
    generatedFileUri: uploaded?.generatedFileUri ?? null,
    submittedAt: failureReason ? null : now,
    workerCorrelationId: generated?.correlationId ?? null,
  });

  if (failureReason) {
    await outbox.publish(tx, {
      eventName: "m23.claim.submission_failed",
      organizationId: job.organizationId,
      aggregateKind: "claim",
      aggregateId: job.claimId,
      payload: {
        claimId: job.claimId,
        submissionId: submission.id,
        attemptIndex,
        ...(job.expectedRouteFingerprint
          ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
          : {}),
        reason: failureReason,
      },
    });
    return;
  }

  const result = await claims.transitionToState(job.claimId, claim.version, preflight.to);
  if (!result.ok) throw new Error(`claim ${job.claimId} version conflict on retry submit`);
  await outbox.publish(tx, {
    eventName: "m23.claim.submitted",
    organizationId: job.organizationId,
    aggregateKind: "claim",
    aggregateId: job.claimId,
    payload: {
      claimId: job.claimId,
      submissionId: submission.id,
      claimControlNumber,
      macJurisdiction: claim.macJurisdiction,
      submittedAt: now.toISOString(),
    },
  });
}

/**
 * Registered claim-submit path. Preparation and finalization each use a short tenant transaction;
 * the external transport is deliberately called after the preparation transaction has committed.
 */
/**
 * Isolated synthetic Claim.MD path. Fake grants use no network transport; a distinct fixture-bound
 * genuine-test grant may call only the explicitly injected test adapter. Neither mode emits
 * m23.claim.submitted or changes the claim state.
 */
export async function runSyntheticClaimSubmit(
  deps: M23ClaimSubmissionWorkerDeps,
  job: ClaimSubmitJob,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<void> {
  if (
    !job.syntheticAuthorizationId ||
    !(
      syntheticFakeTransportRuntimeAllowed(env, "worker") ||
      syntheticClaimMdTestRuntimeAllowed(env, "worker")
    ) ||
    job.organizationId !== env.SYNTHETIC_BILLING_TEST_ORG_ID ||
    (!deps.syntheticClaimRenderer && !deps.syntheticClaim837i)
  ) {
    throw new Error("synthetic test transport is unavailable");
  }
  const A = schema.syntheticClaimTransportAuthorization;
  const ctx = systemOrgContext(job.organizationId);
  const now = (deps.now ?? (() => new Date()))();
  const request = await withOrgContext(deps.db, ctx, async (tx) => {
    const [auth] = await tx
      .select()
      .from(A)
      .where(eq(A.id, job.syntheticAuthorizationId as string))
      .limit(1);
    const [claim] = await tx
      .select()
      .from(schema.claim)
      .where(eq(schema.claim.id, job.claimId))
      .limit(1);
    const submission = await new ClaimSubmissionRepository(tx as unknown as BillingDb).findById(
      job.submissionId,
    );
    const [identity] = await tx
      .select({
        slug: schema.organizations.slug,
        status: schema.organizations.status,
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, job.organizationId))
      .limit(1);
    const tenantAccount = await new TenantAccountRepository(
      tx as unknown as DbClient,
    ).findByOrganizationId(job.organizationId);
    const [member] = auth
      ? await tx
          .select({
            status: schema.memberships.status,
            userId: schema.memberships.userId,
            userStatus: schema.users.status,
            email: schema.users.email,
          })
          .from(schema.memberships)
          .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
          .where(
            and(
              eq(schema.memberships.id, auth.operatorMembershipId),
              eq(schema.memberships.organizationId, job.organizationId),
            ),
          )
          .limit(1)
      : [];
    if (
      !auth ||
      !claim ||
      !submission ||
      !identity ||
      !member ||
      identity.slug !== "claimmd-test-hospice" ||
      identity.status !== "created" ||
      tenantAccount?.status !== "onboarding" ||
      tenantAccount.activatedAt !== null ||
      member.status !== "active" ||
      member.userId !== env.SYNTHETIC_BILLING_TEST_USER_ID ||
      member.userStatus !== "active" ||
      !member.email?.endsWith("@claimmd-test.example.test") ||
      auth.organizationId !== job.organizationId ||
      auth.providerEntityId !== claim.providerEntityId ||
      job.claimId !== env.SYNTHETIC_BILCH1T_CLAIM_ID ||
      claim.providerEntityId !== env.SYNTHETIC_BILCH1T_PROVIDER_ID ||
      auth.claimId !== claim.id ||
      auth.claimVersion !== claim.version ||
      auth.submissionId !== submission.id ||
      auth.accountReference !== "claimmd-test-main" ||
      auth.accountNumber !== "34652" ||
      auth.accountUsage !== "test" ||
      (auth.transportMode === "claimmd_test"
        ? !syntheticClaimMdTestRuntimeAllowed(env, "worker") ||
          auth.credentialReference !== env.SYNTHETIC_BILCH1T_CREDENTIAL_REF ||
          auth.routeApprovalReference !== env.SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF ||
          auth.payerRouteId === null ||
          !deps.syntheticClaim837i ||
          deps.syntheticClaimMdTestTransport?.credentialReference !== auth.credentialReference
        : auth.transportMode !== "fake" ||
          auth.credentialReference !== null ||
          auth.routeApprovalReference !== null ||
          auth.payerRouteId !== null) ||
      auth.payerRoute !== "02001" ||
      auth.routeFingerprint !== env.SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT ||
      auth.revokedAt !== null ||
      auth.validUntil <= now ||
      submission.organizationId !== job.organizationId ||
      submission.providerEntityId !== claim.providerEntityId ||
      submission.claimId !== claim.id ||
      submission.kind !== "claim_837i" ||
      submission.claimControlNumber !== job.claimControlNumber ||
      submission.externalPatientControlNumber !== job.externalPatientControlNumber ||
      submission.attemptIndex !== job.attemptIndex ||
      submission.clearinghouseVendor !== "claimmd" ||
      submission.clearinghouseMode !== "test" ||
      submission.clearinghouseAccountReference !== auth.accountReference ||
      submission.expectedRouteFingerprint !== auth.routeFingerprint ||
      submission.clearinghouseConfigId !== null ||
      !["VALIDATING", "READY"].includes(claim.state)
    ) {
      throw new Error(
        "synthetic test transport authorization does not match current claim and account facts",
      );
    }
    if (auth.transportMode === "claimmd_test" && auth.testUploadRecordedAt !== null) return null;
    if (
      auth.simulatedOutcome !== null &&
      auth.simulatedResponseId !== null &&
      auth.completedAt !== null
    ) {
      return null;
    }
    if (auth.completedAt !== null) {
      throw new Error("synthetic test transport authorization has an incomplete terminal state");
    }
    if (submission.outcome !== "queued" || submission.dispatchState !== "pending") return null;
    return {
      organizationId: job.organizationId,
      providerEntityId: claim.providerEntityId,
      claimId: claim.id,
      submissionId: submission.id,
      claimControlNumber: submission.claimControlNumber,
      externalPatientControlNumber: submission.externalPatientControlNumber as string,
      renderedAt: auth.renderedAt,
      interchangeControlNumber: auth.interchangeControlNumber,
      tob: claim.tob,
      serviceFrom: claim.serviceFrom,
      serviceTo: claim.serviceTo,
      totalChargeCents: claim.totalChargeCents,
      diagnosisSnapshot: claim.diagnosisSnapshot,
      accountReference: auth.accountReference,
      accountNumber: auth.accountNumber,
      accountUsage: auth.accountUsage,
      transportMode: auth.transportMode,
      credentialReference: auth.credentialReference,
      routeApprovalReference: auth.routeApprovalReference,
      payerRouteId: auth.payerRouteId,
      payerRoute: auth.payerRoute,
      artifactSha256: auth.artifactSha256,
      artifactReference: auth.artifactReference,
    };
  });
  if (!request) return; // A committed send reservation is never replayed blindly.
  let x12: string;
  if (request.transportMode === "claimmd_test") {
    const institutional = deps.syntheticClaim837i;
    if (!institutional) throw new Error("synthetic institutional loader is unavailable");
    x12 = await withOrgContext(deps.db, ctx, async (tx) => {
      const loaded = await loadAndRender837i(
        {
          ...institutional,
          persistence: buildClaim837iPersistencePort(tx as unknown as BillingDb),
          parties: institutional.parties(tx as unknown as DbClient),
          accountReference: "claimmd-test-main",
          accountReferenceFor: undefined,
        },
        {
          claimId: request.claimId,
          context: {
            organizationId: request.organizationId,
            providerEntityId: request.providerEntityId,
            payerId: request.payerRoute,
            correlationId: request.submissionId,
            usage: "test",
            billingNpi: "1111111112",
          },
          interchangeControlNumber: request.interchangeControlNumber,
          createdAt: request.renderedAt,
          claimControlNumber: request.claimControlNumber,
        },
      );
      if (!loaded.ok) {
        const fields =
          loaded.kind === "gaps"
            ? loaded.gaps.map((g) => `${g.field}:${g.reason}`).join(",")
            : "claim_not_found";
        throw new Error(`synthetic institutional 837I has unresolved gaps: ${fields}`);
      }
      return loaded.rendered.reveal().x12;
    });
  } else {
    if (!deps.syntheticClaimRenderer) throw new Error("synthetic fake renderer is unavailable");
    x12 = await deps.syntheticClaimRenderer.render(request);
  }
  if (
    syntheticArtifactDigest(x12) !== request.artifactSha256 ||
    request.artifactReference !==
      `synthetic-render:${job.submissionId}:${request.artifactSha256}` ||
    !x12.startsWith("ISA*") ||
    !x12.includes("ST*837*") ||
    !x12.includes("SE*") ||
    !x12.includes("IEA*") ||
    (request.transportMode === "claimmd_test" &&
      !syntheticClaimMdTestArtifactMatches(x12, request.claimControlNumber))
  ) {
    await withOrgContext(deps.db, ctx, async (tx) => {
      const row = await new ClaimSubmissionRepository(tx as unknown as BillingDb).findById(
        job.submissionId,
      );
      if (row?.outcome === "queued" && row.dispatchState === "pending")
        await new ClaimSubmissionRepository(tx as unknown as BillingDb).terminalize(row.id, {
          outcome: "held_stale_source",
          outcomeReason: "CLAIM_PREVIEW_STALE",
          generatedFileUri: null,
          submittedAt: null,
          workerCorrelationId: null,
        });
    });
    return;
  }
  const token = await withOrgContext(deps.db, ctx, async (tx) => {
    const [auth] = await tx
      .select()
      .from(A)
      .where(eq(A.id, job.syntheticAuthorizationId as string))
      .for("update")
      .limit(1);
    const [claim] = await tx
      .select({
        version: schema.claim.version,
        serviceFrom: schema.claim.serviceFrom,
        serviceTo: schema.claim.serviceTo,
      })
      .from(schema.claim)
      .where(eq(schema.claim.id, job.claimId))
      .limit(1);
    let testConfigurationMatches = true;
    if (auth?.transportMode === "claimmd_test" && claim) {
      const [profile] = await tx
        .select({ id: schema.billingEdiProfile.id })
        .from(schema.billingEdiProfile)
        .where(
          and(
            eq(schema.billingEdiProfile.organizationId, job.organizationId),
            eq(schema.billingEdiProfile.providerEntityId, auth.providerEntityId),
            eq(schema.billingEdiProfile.routeKey, "claimmd"),
            eq(schema.billingEdiProfile.submitterId, "34652"),
            eq(schema.billingEdiProfile.receiverId, "CLAIMMD"),
            eq(schema.billingEdiProfile.receiverApplicationCode, "CLAIMMD"),
          ),
        )
        .limit(1);
      const [route] = await tx
        .select({ id: schema.claimmdMedicarePayerRoute.id })
        .from(schema.claimmdMedicarePayerRoute)
        .where(
          and(
            eq(schema.claimmdMedicarePayerRoute.organizationId, job.organizationId),
            eq(schema.claimmdMedicarePayerRoute.providerEntityId, auth.providerEntityId),
            eq(schema.claimmdMedicarePayerRoute.accountReference, auth.accountReference),
            eq(schema.claimmdMedicarePayerRoute.usage, "test"),
            eq(schema.claimmdMedicarePayerRoute.externalPayerId, auth.payerRoute),
            eq(schema.claimmdMedicarePayerRoute.id, auth.payerRouteId as string),
            eq(schema.claimmdMedicarePayerRoute.transactionType, "837i"),
            eq(schema.claimmdMedicarePayerRoute.status, "inactive"),
            lte(schema.claimmdMedicarePayerRoute.effectiveFrom, claim.serviceFrom),
            or(
              isNull(schema.claimmdMedicarePayerRoute.effectiveTo),
              gte(schema.claimmdMedicarePayerRoute.effectiveTo, claim.serviceTo),
            ),
          ),
        )
        .limit(1);
      const provider = await readProviderIdentityOnTx(
        tx as unknown as DbClient,
        job.organizationId,
        auth.providerEntityId,
      );
      testConfigurationMatches = Boolean(profile && route && provider?.npi === "1111111112");
    }
    if (
      !auth ||
      !testConfigurationMatches ||
      auth.revokedAt !== null ||
      auth.validUntil <= (deps.now ?? (() => new Date()))() ||
      auth.claimVersion !== claim?.version ||
      auth.artifactSha256 !== syntheticArtifactDigest(x12) ||
      (auth.transportMode === "claimmd_test"
        ? !syntheticClaimMdTestRuntimeAllowed(env, "worker") ||
          auth.credentialReference !== request.credentialReference ||
          auth.routeApprovalReference !== request.routeApprovalReference ||
          auth.payerRouteId !== request.payerRouteId ||
          deps.syntheticClaimMdTestTransport?.credentialReference !== auth.credentialReference
        : auth.transportMode !== "fake")
    )
      throw new Error("synthetic test transport authorization was revoked or became stale");
    const reserved = await new ClaimSubmissionRepository(tx as unknown as BillingDb).beginDispatch(
      job.submissionId,
      null,
      (deps.now ?? (() => new Date()))(),
    );
    return reserved.kind === "claimed" ? reserved.token : null;
  });
  if (!token) return;
  const isGenuineTest = request.transportMode === "claimmd_test";
  let simulatedResponseId: string;
  if (isGenuineTest) {
    const adapter = deps.syntheticClaimMdTestTransport;
    if (!adapter || !syntheticClaimMdTestRuntimeAllowed(env, "worker"))
      throw new Error("synthetic Claim.MD test transport is unavailable");
    const result = await adapter.transport.submitClaim(
      {
        organizationId: job.organizationId,
        providerEntityId: request.providerEntityId,
        payerId: request.payerRoute,
        correlationId: job.submissionId,
        usage: "test",
        billingNpi: "1111111112",
      },
      {
        kind: "claim",
        controlNumber: request.claimControlNumber,
        idempotencyKey: job.submissionId,
        payload: { format: "x12", x12 },
      },
    );
    if (!result.ok)
      throw new Error(`synthetic Claim.MD test adapter refused: ${result.degraded.code}`);
    if (result.data.replayed) throw new Error("synthetic Claim.MD test adapter replay was refused");
    simulatedResponseId = result.data.clearinghouseSubmissionId;
  } else {
    simulatedResponseId = invokeSyntheticClaimMdFakeUpload({
      accountReference: request.accountReference,
      accountNumber: request.accountNumber,
      usage: request.accountUsage,
      payerRoute: request.payerRoute,
      submissionId: job.submissionId,
      artifactSha256: request.artifactSha256,
      x12,
    }).responseId;
  }
  await withOrgContext(deps.db, ctx, async (tx) => {
    const submissions = new ClaimSubmissionRepository(tx as unknown as BillingDb);
    const finished = await submissions.finishDispatch(job.submissionId, token, "sending", {
      outcome: "failed_portal",
      outcomeReason: isGenuineTest
        ? "SYNTHETIC_CLAIMMD_TEST_UPLOAD_RECORDED"
        : "SYNTHETIC_FAKE_TRANSPORT_COMPLETE",
      generatedFileUri: null,
      submittedAt: null,
      workerCorrelationId: simulatedResponseId,
    });
    if (!finished) return;
    await tx
      .update(A)
      .set(
        isGenuineTest
          ? {
              testUploadResponseId: simulatedResponseId,
              testUploadRecordedAt: (deps.now ?? (() => new Date()))(),
            }
          : {
              simulatedOutcome: "accepted",
              simulatedResponseId,
              completedAt: (deps.now ?? (() => new Date()))(),
            },
      )
      .where(
        and(eq(A.id, job.syntheticAuthorizationId as string), eq(A.submissionId, job.submissionId)),
      );
  });
}

export async function runClaimSubmit(
  _workerTx: BillingDb,
  deps: M23ClaimSubmissionWorkerDeps,
  job: ClaimSubmitJob,
): Promise<void> {
  const ctx = systemOrgContext(job.organizationId);
  // Tenant clearinghouses: the vendor is the ORG's own (a per-organization binding; null = legacy ports or no live
  // clearinghouse), resolved once, outside any transaction.
  const orgTransport = await transportForOrg(deps, job.organizationId);
  const claimMd = orgTransport?.binding.vendor === "claimmd";
  const prepared = await withOrgContext(deps.db, ctx, async (tx) => {
    const claims = new ClaimRepository(tx as unknown as BillingDb);
    const submissions = new ClaimSubmissionRepository(tx as unknown as BillingDb);
    const claim = await claims.findById(job.claimId);
    if (!claim) throw new Error("M23 claim submission target not found");
    const submission = await submissions.findById(job.submissionId);
    if (
      submission &&
      submission.claimId === job.claimId &&
      submission.organizationId === job.organizationId &&
      submission.providerEntityId === claim.providerEntityId &&
      submission.attemptIndex === job.attemptIndex &&
      (!submission.externalPatientControlNumber || !job.externalPatientControlNumber)
    ) {
      if (submission.outcome === "queued" && submission.dispatchState === "pending") {
        await submissions.terminalize(job.submissionId, {
          outcome: "held_stale_source",
          outcomeReason: "EXTERNAL_PCN_REQUIRES_REVIEW",
          generatedFileUri: null,
          submittedAt: null,
          workerCorrelationId: null,
        });
      }
      return null;
    }
    if (
      !submission ||
      submission.claimId !== job.claimId ||
      submission.organizationId !== job.organizationId ||
      submission.providerEntityId !== claim.providerEntityId ||
      submission.attemptIndex !== job.attemptIndex ||
      submission.claimControlNumber !== job.claimControlNumber ||
      submission.externalPatientControlNumber !== job.externalPatientControlNumber
    ) {
      throw new Error("claim submission reservation does not match the worker job");
    }
    if (submission.outcome !== "queued" || submission.dispatchState === "finished") return null;
    if (
      submission.expectedRouteFingerprint !== null &&
      job.expectedRouteFingerprint !== undefined &&
      submission.expectedRouteFingerprint !== job.expectedRouteFingerprint
    ) {
      if (submission.dispatchState === "pending")
        await submissions.terminalize(job.submissionId, {
          outcome: "held_stale_source",
          outcomeReason: "CLEARINGHOUSE_ROUTE_CHANGED",
          generatedFileUri: null,
          submittedAt: null,
          workerCorrelationId: null,
        });
      return null;
    }
    const hasPersistedClearinghouseBinding = Boolean(
      submission.clearinghouseVendor ||
        submission.clearinghouseAccountReference ||
        submission.clearinghouseMode ||
        submission.clearinghouseConfigId ||
        submission.clearinghouseConfigVersion ||
        submission.clearinghouseCredentialFingerprint ||
        submission.expectedRouteFingerprint,
    );
    if (
      hasPersistedClearinghouseBinding &&
      !(await claimSubmissionBindingMatches(tx as unknown as BillingDb, submission, orgTransport))
    ) {
      if (submission.dispatchState === "pending")
        await submissions.terminalize(job.submissionId, {
          outcome: "held_stale_source",
          outcomeReason: "CLEARINGHOUSE_BINDING_CHANGED",
          generatedFileUri: null,
          submittedAt: null,
          workerCorrelationId: null,
        });
      return null;
    }
    if (submission.dispatchState === "sending" || submission.dispatchState === "in_doubt") {
      return { kind: "already_started" as const, claim, submission };
    }
    const jobFingerprint = job.reviewedSourceFingerprint ?? null;
    if (
      jobFingerprint !== submission.reviewedSourceFingerprint ||
      (claimMd && jobFingerprint === null)
    ) {
      await submissions.terminalize(job.submissionId, {
        outcome: "held_stale_source",
        outcomeReason: "CLAIM_PREVIEW_STALE",
        generatedFileUri: null,
        submittedAt: null,
        workerCorrelationId: null,
      });
      return null;
    }
    const preflight = await preflightClaimSubmit(tx as unknown as BillingDb, claim);
    if ("error" in preflight) {
      await submissions.terminalize(job.submissionId, {
        outcome: "failed_worker",
        outcomeReason: "CLAIM_NO_LONGER_ELIGIBLE",
        generatedFileUri: null,
        submittedAt: null,
        workerCorrelationId: null,
      });
      await outboxOf(deps).publish(tx as unknown as BillingDb, {
        eventName: "m23.claim.submission_failed",
        organizationId: job.organizationId,
        aggregateKind: "claim",
        aggregateId: job.claimId,
        payload: {
          claimId: job.claimId,
          submissionId: job.submissionId,
          attemptIndex: job.attemptIndex,
          ...(job.expectedRouteFingerprint
            ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
            : {}),
          reason: "CLAIM_NO_LONGER_ELIGIBLE",
        },
      });
      return null;
    }
    let generated: Awaited<ReturnType<typeof generateClaim837i>>;
    try {
      generated = await generateClaim837i(
        tx as unknown as BillingDb,
        deps,
        job.organizationId,
        claim,
        job.claimControlNumber,
        job.externalPatientControlNumber,
        orgTransport,
      );
    } catch {
      await submissions.terminalize(job.submissionId, {
        outcome: "failed_worker",
        outcomeReason: "CLAIM_PREPARATION_FAILED",
        generatedFileUri: null,
        submittedAt: null,
        workerCorrelationId: null,
      });
      await outboxOf(deps).publish(tx as unknown as BillingDb, {
        eventName: "m23.claim.submission_failed",
        organizationId: job.organizationId,
        aggregateKind: "claim",
        aggregateId: job.claimId,
        payload: {
          claimId: job.claimId,
          submissionId: job.submissionId,
          attemptIndex: job.attemptIndex,
          ...(job.expectedRouteFingerprint
            ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
            : {}),
          reason: "CLAIM_PREPARATION_FAILED",
        },
      });
      return null;
    }
    if (
      reviewedClaimSourceIsStale(
        submission.reviewedSourceFingerprint,
        generated.sourceFingerprint,
        claimMd,
      )
    ) {
      await submissions.terminalize(job.submissionId, {
        outcome: "held_stale_source",
        outcomeReason: "CLAIM_PREVIEW_STALE",
        generatedFileUri: null,
        submittedAt: null,
        workerCorrelationId: generated.correlationId,
      });
      return null;
    }
    const reservation = await submissions.beginDispatch(
      job.submissionId,
      submission.reviewedSourceFingerprint,
      (deps.now ?? (() => new Date()))(),
    );
    if (reservation.kind !== "claimed")
      return reservation.kind === "already_started"
        ? { kind: "already_started" as const, claim, submission: reservation.row }
        : null;
    return { kind: "prepared" as const, claim, generated, token: reservation.token, submission };
  });

  if (!prepared) return;
  if (prepared.kind === "already_started") {
    // Reconcile only from the durable clearinghouse attempt store. Never resend a committed dispatch.
    const transport = orgTransport?.binding.vendor ? orgTransport : null;
    if (!transport) return;
    if (transport.binding.vendor === "claimmd") {
      const recoveryContext = await transport.contexts.contextFor(
        job.organizationId,
        prepared.claim.providerEntityId,
        {
          payerRoute: "skip",
          effectiveDate: prepared.claim.serviceFrom,
        },
      );
      const evidence = claimMdEvidenceFor(
        transport,
        job.organizationId,
        recoveryContext.usage,
      ).submission;
      if (!evidence?.lookupSubmissionIdentity) return;
      const original = await evidence.lookupSubmissionIdentity(
        job.organizationId,
        job.submissionId,
      );
      // Routing/enrollment may have changed after dispatch started. Reconcile only with the original account/mode;
      // if ownership changed, retain the in-doubt state for an authorized recovery path and never query the new account.
      if (!claimMdEvidenceAccountMatches(original, evidence)) return;
    }
    const remote = await priorClaimAttempt(
      transport,
      job.organizationId,
      prepared.claim.providerEntityId,
      job.claimControlNumber,
    );
    if (remote?.status !== "sent" || !remote.clearinghouseSubmissionId) return;
    await withOrgContext(deps.db, ctx, async (tx) => {
      const submissions = new ClaimSubmissionRepository(tx as unknown as BillingDb);
      const claims = new ClaimRepository(tx as unknown as BillingDb);
      const row = await submissions.findById(job.submissionId);
      if (!row || !["sending", "in_doubt"].includes(row.dispatchState) || !row.dispatchToken)
        return;
      const now = (deps.now ?? (() => new Date()))();
      const finalized = await submissions.finishDispatch(
        row.id,
        row.dispatchToken,
        row.dispatchState as "sending" | "in_doubt",
        {
          outcome: "submitted",
          outcomeReason: null,
          generatedFileUri: `clearinghouse:${transport.binding.vendor}:${remote.clearinghouseSubmissionId}`,
          submittedAt: now,
          workerCorrelationId: randomUUID(),
        },
      );
      if (!finalized) return;
      const current = await claims.findById(job.claimId);
      if (current) {
        const currentPreflight = await preflightClaimSubmit(tx as unknown as BillingDb, current);
        if (!("error" in currentPreflight))
          await claims.transitionToState(job.claimId, current.version, currentPreflight.to);
      }
      await outboxOf(deps).publish(tx as unknown as BillingDb, {
        eventName: "m23.claim.submitted",
        organizationId: job.organizationId,
        aggregateKind: "claim",
        aggregateId: job.claimId,
        payload: {
          claimId: job.claimId,
          submissionId: job.submissionId,
          claimControlNumber: job.claimControlNumber,
          macJurisdiction: prepared.claim.macJurisdiction,
          submittedAt: now.toISOString(),
        },
      });
    });
    return;
  }

  let uploaded: Awaited<ReturnType<ReturnType<typeof macPortalOf>["upload"]>>;
  try {
    uploaded = await macPortalOf(deps, orgTransport).upload({
      organizationId: job.organizationId,
      providerEntityId: prepared.claim.providerEntityId,
      effectiveDate: prepared.claim.serviceFrom,
      kind: "claim_837i",
      x12: prepared.generated.x12,
      stediJson: prepared.generated.stediJson,
      submittedLines: prepared.generated.submittedLines,
      controlNumber: job.externalPatientControlNumber,
      idempotencyKey: `m23.claim.${job.claimControlNumber}`,
      claimId: job.claimId,
      submissionId: job.submissionId,
      attemptIndex: job.attemptIndex,
      expectedRouteFingerprint: job.expectedRouteFingerprint,
      reviewedSourceFingerprint: job.reviewedSourceFingerprint,
    });
  } catch (error) {
    if (error instanceof ClearinghouseTransportError && !error.ambiguous) {
      await withOrgContext(deps.db, ctx, async (tx) => {
        const submissions = new ClaimSubmissionRepository(tx as unknown as BillingDb);
        const outbox = outboxOf(deps);
        const finalized = await submissions.finishDispatch(
          job.submissionId,
          prepared.token,
          "sending",
          {
            outcome: "failed_portal",
            outcomeReason:
              error.code === OFFLINE_CLEARINGHOUSE_AUTHORITY_STALE
                ? "CLEARINGHOUSE_AUTHORITY_CHANGED"
                : error.code,
            generatedFileUri: null,
            submittedAt: null,
            workerCorrelationId: prepared.generated.correlationId,
          },
        );
        if (!finalized) return;
        await outbox.publish(tx as unknown as BillingDb, {
          eventName: "m23.claim.submission_failed",
          organizationId: job.organizationId,
          aggregateKind: "claim",
          aggregateId: job.claimId,
          payload: {
            claimId: job.claimId,
            submissionId: job.submissionId,
            attemptIndex: job.attemptIndex,
            ...(job.expectedRouteFingerprint
              ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
              : {}),
            reason: error.code,
          },
        });
      });
      deps.logger?.error(
        { component: "m23.claim.submit", outcome: "failed_portal", reasonCode: error.code },
        "Claim submission was refused before an uncertain send",
      );
      return;
    }
    await withOrgContext(deps.db, ctx, (tx) =>
      new ClaimSubmissionRepository(tx as unknown as BillingDb).markDispatchInDoubt(
        job.submissionId,
        prepared.token,
        "TRANSPORT_OUTCOME_UNCERTAIN",
      ),
    );
    deps.logger?.error(
      { component: "m23.claim.submit", outcome: "in_doubt" },
      "Claim submission transport outcome requires reconciliation",
    );
    return;
  }

  await withOrgContext(deps.db, ctx, async (tx) => {
    const claims = new ClaimRepository(tx as unknown as BillingDb);
    const submissions = new ClaimSubmissionRepository(tx as unknown as BillingDb);
    const outbox = outboxOf(deps);
    const now = (deps.now ?? (() => new Date()))();
    if (!uploaded.accepted) {
      const finalized = await submissions.finishDispatch(
        job.submissionId,
        prepared.token,
        "sending",
        {
          outcome: "failed_portal",
          outcomeReason: "CLAIM_TRANSPORT_REJECTED",
          generatedFileUri: uploaded.generatedFileUri,
          submittedAt: null,
          workerCorrelationId: prepared.generated.correlationId,
        },
      );
      if (!finalized) return;
      await outbox.publish(tx as unknown as BillingDb, {
        eventName: "m23.claim.submission_failed",
        organizationId: job.organizationId,
        aggregateKind: "claim",
        aggregateId: job.claimId,
        payload: {
          claimId: job.claimId,
          submissionId: job.submissionId,
          attemptIndex: job.attemptIndex,
          ...(job.expectedRouteFingerprint
            ? { expectedRouteFingerprint: job.expectedRouteFingerprint }
            : {}),
          reason: "CLAIM_TRANSPORT_REJECTED",
        },
      });
      return;
    }
    const finalized = await submissions.finishDispatch(
      job.submissionId,
      prepared.token,
      "sending",
      {
        outcome: "submitted",
        outcomeReason: null,
        generatedFileUri: uploaded.generatedFileUri,
        submittedAt: now,
        workerCorrelationId: prepared.generated.correlationId,
      },
    );
    if (!finalized) return;
    const current = await claims.findById(job.claimId);
    if (current && current.version === prepared.claim.version) {
      const currentPreflight = await preflightClaimSubmit(tx as unknown as BillingDb, current);
      if (!("error" in currentPreflight)) {
        await claims.transitionToState(job.claimId, current.version, currentPreflight.to);
      }
    }
    await outbox.publish(tx as unknown as BillingDb, {
      eventName: "m23.claim.submitted",
      organizationId: job.organizationId,
      aggregateKind: "claim",
      aggregateId: job.claimId,
      payload: {
        claimId: job.claimId,
        submissionId: job.submissionId,
        claimControlNumber: job.claimControlNumber,
        macJurisdiction: prepared.claim.macJurisdiction,
        submittedAt: now.toISOString(),
      },
    });
  });
}

/** Compare the immutable submission-time route with the current tenant configuration before dispatch. */
export async function claimSubmissionBindingMatches(
  tx: BillingDb,
  submission: import("@chartwarden/db/schema").ClaimSubmission,
  transport: M23TransportDeps | null,
): Promise<boolean> {
  const expectedVendor = submission.clearinghouseVendor;
  if (
    !expectedVendor ||
    !submission.clearinghouseAccountReference ||
    !submission.clearinghouseMode ||
    !submission.expectedRouteFingerprint
  )
    return false;
  if (!transport || transport.binding.vendor !== expectedVendor) return false;
  const transaction = tx as BillingDb & { select?: (...args: unknown[]) => unknown };
  // Lightweight repository fakes exercise the vendor/route fence; production Drizzle handles always expose select().
  if (typeof transaction.select !== "function") {
    return (
      submission.clearinghouseConfigId === null &&
      submission.clearinghouseConfigVersion === null &&
      submission.clearinghouseCredentialFingerprint === null
    );
  }
  const [current] = await tx
    .select({
      id: schema.tenantClearinghouseConfig.id,
      organizationId: schema.tenantClearinghouseConfig.organizationId,
      vendor: schema.tenantClearinghouseConfig.vendor,
      mode: schema.tenantClearinghouseConfig.mode,
      version: schema.tenantClearinghouseConfig.version,
      credentialFingerprint: schema.tenantClearinghouseConfig.credentialFingerprint,
      credentialFingerprintKeyId: schema.tenantClearinghouseConfig.credentialFingerprintKeyId,
      status: schema.tenantClearinghouseConfig.status,
      baaExpiresOn: schema.tenantClearinghouseConfig.baaExpiresOn,
      baaRevokedAt: schema.tenantClearinghouseConfig.baaRevokedAt,
      baaVendor: schema.tenantClearinghouseConfig.baaVendor,
      baaEffectiveDate: schema.tenantClearinghouseConfig.baaEffectiveDate,
      baaDocumentRef: schema.tenantClearinghouseConfig.baaDocumentRef,
      baaVerifiedAt: schema.tenantClearinghouseConfig.baaVerifiedAt,
      hasSecretCipher: sql<boolean>`${schema.tenantClearinghouseConfig.secretCipher} IS NOT NULL`,
    })
    .from(schema.tenantClearinghouseConfig)
    .where(eq(schema.tenantClearinghouseConfig.organizationId, submission.organizationId))
    .limit(1);
  if (submission.clearinghouseConfigId === null) {
    // The only valid no-row binding is the explicitly configured platform fallback. A tenant row, even inactive,
    // supersedes that fallback and must never be silently bypassed.
    return (
      !current &&
      submission.clearinghouseConfigVersion === null &&
      submission.clearinghouseCredentialFingerprint === null
    );
  }
  const immutableBindingMatches = Boolean(
    current &&
      current.id === submission.clearinghouseConfigId &&
      current.organizationId === submission.organizationId &&
      current.vendor === expectedVendor &&
      current.mode === submission.clearinghouseMode &&
      current.version === submission.clearinghouseConfigVersion &&
      current.credentialFingerprint === submission.clearinghouseCredentialFingerprint,
  );
  if (!immutableBindingMatches || !current) return false;

  const ordinaryConfigurationReady =
    current.status === "active" &&
    current.baaRevokedAt === null &&
    // Rejudge BAA expiry at worker execution, not when the preview was made.
    !baaEnded(current.baaExpiresOn, medicareReceiptDay(new Date()));
  const offlineConfigurationReady = Boolean(
    transport.offlineExecution &&
      expectedVendor === "claimmd" &&
      submission.clearinghouseMode === "test" &&
      (await transport.offlineExecution.authorizeConfiguration(submission.organizationId, current)),
  );
  if (!ordinaryConfigurationReady && !offlineConfigurationReady) return false;

  if (offlineConfigurationReady) {
    // Offline account authorization does not waive the live route check. Resolve the current
    // persisted institutional route under the same tenant context and require the fingerprint
    // captured by preparation to remain exact before the worker proceeds.
    try {
      const [claim] = await tx
        .select({
          id: schema.claim.id,
          providerEntityId: schema.claim.providerEntityId,
          serviceFrom: schema.claim.serviceFrom,
        })
        .from(schema.claim)
        .where(
          and(
            eq(schema.claim.id, submission.claimId as string),
            eq(schema.claim.organizationId, submission.organizationId),
          ),
        )
        .limit(1);
      if (!claim || claim.providerEntityId !== submission.providerEntityId) return false;
      const context = await transport.contexts.contextFor(
        submission.organizationId,
        claim.providerEntityId,
        { effectiveDate: claim.serviceFrom, claimId: claim.id },
      );
      if (
        context.usage !== "test" ||
        context.claimMdRouteFingerprint !== submission.expectedRouteFingerprint
      )
        return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Resolve a retry from the row that actually won the idempotent append race. */
export function persistedRetryAttempt(
  row: Pick<
    schema.ClaimSubmission,
    | "id"
    | "claimControlNumber"
    | "externalPatientControlNumber"
    | "attemptIndex"
    | "dispatchState"
    | "outcome"
  >,
): {
  readonly claimControlNumber: string;
  readonly externalPatientControlNumber: string;
  readonly attemptIndex: number;
  readonly submissionId: string;
} | null {
  if (row.dispatchState !== "pending" || row.outcome !== "queued") return null;
  if (!row.externalPatientControlNumber) {
    throw new Error(
      "persisted retry has no external patient control number; retry requires review",
    );
  }
  return {
    claimControlNumber: row.claimControlNumber,
    externalPatientControlNumber: row.externalPatientControlNumber,
    attemptIndex: row.attemptIndex,
    submissionId: row.id,
  };
}

/** Retry requests append the next immutable attempt, then use the same split prepare/send/finalize path. */
export async function runClaimSubmitRetry(
  _workerTx: BillingDb,
  deps: M23ClaimSubmissionWorkerDeps,
  job: ClaimSubmitRetryJob,
): Promise<void> {
  const ctx = systemOrgContext(job.organizationId);
  const next = await withOrgContext(deps.db, ctx, async (tx) => {
    const claims = new ClaimRepository(tx as unknown as BillingDb);
    const submissions = new ClaimSubmissionRepository(tx as unknown as BillingDb);
    const claim = await claims.findById(job.claimId);
    const prior = await submissions.findById(job.submissionId);
    if (
      !claim ||
      !prior ||
      prior.organizationId !== job.organizationId ||
      prior.claimId !== job.claimId ||
      prior.providerEntityId !== claim.providerEntityId ||
      prior.attemptIndex !== job.attemptIndex
    )
      throw new Error("claim retry does not match its durable submission");
    if (!prior.externalPatientControlNumber)
      throw new Error(
        "historical submission has no external patient control number; retry requires review",
      );
    // Queue redelivery after a terminal successful/held attempt must be a no-op. Only known retryable failures
    // may allocate the next immutable attempt; otherwise a late job could append a spurious failed attempt.
    if (
      prior.dispatchState === "finished" &&
      prior.outcome !== "failed_portal" &&
      prior.outcome !== "failed_worker"
    )
      return null;
    if (prior.dispatchState === "sending" || prior.dispatchState === "in_doubt") {
      // The earlier request may have reached the payer. Reconcile through the clearinghouse attempt store;
      // otherwise leave it held for operator review. Never create a fresh control number in this state.
      return {
        reconcile: true as const,
        claimControlNumber: prior.claimControlNumber,
        externalPatientControlNumber: prior.externalPatientControlNumber,
        attemptIndex: prior.attemptIndex,
        submissionId: prior.id,
        reviewedSourceFingerprint: prior.reviewedSourceFingerprint,
      };
    }
    const nextIndex = prior.attemptIndex + 1;
    if (nextIndex >= M23_QUEUE_PARAMS.claimSubmitRetry.attempts) {
      await outboxOf(deps).publish(tx as unknown as BillingDb, {
        eventName: "m23.claim.submission_stalled",
        organizationId: job.organizationId,
        aggregateKind: "claim",
        aggregateId: job.claimId,
        payload: {
          claimId: job.claimId,
          submissionId: prior.id,
          attemptIndex: nextIndex,
          expectedRouteFingerprint: job.expectedRouteFingerprint,
          reason: "retry budget exhausted",
        },
      });
      await alertsOf(deps).dispatch({
        alertCode: "m23.claim.submission_stalled",
        severity: "critical",
        organizationId: job.organizationId,
        payload: { claimId: job.claimId, submissionId: prior.id, attemptIndex: nextIndex },
      });
      return null;
    }
    const parsed = parseControlNumber(prior.claimControlNumber);
    if (!parsed) throw new Error("claim retry has an invalid original control number");
    const claimControlNumber = deriveControlNumber({
      ccn: parsed.ccn,
      serviceFrom: claim.serviceFrom,
      claimId: claim.id,
      attemptIndex: nextIndex,
    });
    const externalPatientControlNumber = generateExternalPatientControlNumber();
    const row = await submissions.append({
      organizationId: job.organizationId,
      providerEntityId: claim.providerEntityId,
      kind: "claim_837i",
      claimId: claim.id,
      claimControlNumber,
      externalPatientControlNumber,
      clearinghouseVendor: prior.clearinghouseVendor,
      clearinghouseAccountReference: prior.clearinghouseAccountReference,
      clearinghouseMode: prior.clearinghouseMode,
      clearinghouseConfigId: prior.clearinghouseConfigId,
      clearinghouseConfigVersion: prior.clearinghouseConfigVersion,
      clearinghouseCredentialFingerprint: prior.clearinghouseCredentialFingerprint,
      expectedRouteFingerprint: prior.expectedRouteFingerprint,
      attemptIndex: nextIndex,
      outcome: "queued",
      reviewedSourceFingerprint: prior.reviewedSourceFingerprint,
      outcomeReason: null,
      generatedFileUri: null,
      submittedAt: null,
      workerCorrelationId: null,
    });
    const persisted = persistedRetryAttempt(row);
    if (!persisted) return null;
    return {
      reconcile: false as const,
      ...persisted,
      reviewedSourceFingerprint: prior.reviewedSourceFingerprint,
    };
  });
  if (!next) return;
  if (next.reconcile) {
    await runClaimSubmit(deps.db, deps, {
      organizationId: job.organizationId,
      claimId: job.claimId,
      claimControlNumber: next.claimControlNumber,
      externalPatientControlNumber: next.externalPatientControlNumber,
      attemptIndex: next.attemptIndex,
      submissionId: next.submissionId,
      expectedRouteFingerprint: job.expectedRouteFingerprint,
      ...(next.reviewedSourceFingerprint
        ? { reviewedSourceFingerprint: next.reviewedSourceFingerprint }
        : {}),
    });
    return;
  }
  await runClaimSubmit(deps.db, deps, {
    organizationId: job.organizationId,
    claimId: job.claimId,
    submissionId: next.submissionId,
    claimControlNumber: next.claimControlNumber,
    externalPatientControlNumber: next.externalPatientControlNumber,
    attemptIndex: next.attemptIndex,
    expectedRouteFingerprint: job.expectedRouteFingerprint,
    ...(next.reviewedSourceFingerprint
      ? { reviewedSourceFingerprint: next.reviewedSourceFingerprint }
      : {}),
  });
}

/**
 * `noe.submit` (§4.8): validate the durable queued attempt and hold before generation until CM-4A's
 * authoritative source loader and internal renderer are wired. The current legacy X12 sidecar is
 * intentionally not used as a production notice-generation fallback.
 */
export async function runNoeSubmit(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: NoeSubmitJob,
): Promise<void> {
  const noes = new NoeRepository(tx);
  // Locked to the end of this transaction (past the upload): a concurrent record / park waits and loses its version check.
  const noe = await noes.findByIdForUpdate(job.noeId);
  if (!noe) throw new Error(`noe_record ${job.noeId} not found`);
  const settled = await settleNoticeJobAttempt(tx, {
    organizationId: job.organizationId,
    submissionId: job.submissionId,
    kind: "noe",
    noticeId: noe.id,
    providerEntityId: noe.providerEntityId,
    controlNumber: noe.noeControlNumber,
    externalFilingStatus: noe.externalFilingStatus,
  });
  if (!settled.proceed) {
    // Recover the narrow crash window after the one-use dispatch outcome committed but before the
    // NOE READY→SUBMITTED state transition committed. The linked durable attempt proves ownership.
    const existing = await new ClaimSubmissionRepository(tx).findById(job.submissionId);
    if (
      existing?.organizationId === job.organizationId &&
      existing.kind === "noe" &&
      existing.noeId === noe.id &&
      existing.outcome === "submitted" &&
      noe.state === "ready"
    ) {
      await markNoeSubmitted(
        tx,
        deps,
        noes,
        noe,
        job.submissionId,
        existing.submittedAt ?? new Date(),
      );
    }
    return;
  }

  // Close filed or already-settled attempts before consulting transport availability. A missing or
  // revoked route must not strand a notice that has already been filed outside ChartWarden. For a
  // still-queued attempt, the same fresh account/route/transaction policy used by holdBeforeRun is
  // checked before rendering or upload; the worker never treats its queue payload as authorization.
  await assertNoticeMayTransmit(deps, job.organizationId, "noe", {
    providerEntityId: noe.providerEntityId,
    effectiveDate: noe.electionEffectiveDate,
  });

  if (!deps.noticeRenderer || !deps.noticeDispatch || !deps.transport) {
    throw new Error("M23_NOTICE_DISPATCH_NOT_AUTHORIZED");
  }
  let rendered: Awaited<ReturnType<MedicareNoticeRenderer["renderNoe"]>>;
  try {
    rendered = await deps.noticeRenderer.renderNoe({
      organizationId: job.organizationId,
      noticeId: noe.id,
      submissionId: job.submissionId,
    });
    if (rendered.kind !== "noe") throw new Error("M23_NOTICE_RENDER_IDENTITY_INVALID");
  } catch (error) {
    // Rendering is before reservation and before the HTTP boundary. Record a known non-send so a
    // later authorized API submit can create a fresh attempt after the source is corrected. Never
    // persist arbitrary renderer messages: upstream exceptions can contain protected values.
    // The renderer's typed codes are intentionally PHI-safe (they contain only a prerequisite code
    // and optional schema path). Preserve those codes in the durable attempt so the operator can
    // correct the owning source instead of seeing an opaque generic failure.
    const reason =
      error instanceof MedicareNoticeRenderHold
        ? `${error.code}${
            error.field && /^[A-Za-z0-9_.-]{1,64}$/.test(error.field) ? `:${error.field}` : ""
          }`
        : error instanceof Error && /^M23_NOTICE_RENDER_[A-Z_]+$/.test(error.message)
          ? error.message
          : "NOTICE_RENDER_FAILED";
    await failNoticeAttemptBeforeDispatch(
      new ClaimSubmissionRepository(tx),
      settled.attempt,
      reason,
    );
    return;
  }
  // Recheck after rendering so a route/account revocation or drift cannot be hidden by artifact work.
  await assertNoticeMayTransmit(deps, job.organizationId, "noe", {
    providerEntityId: noe.providerEntityId,
    effectiveDate: noe.electionEffectiveDate,
  });
  const reservation = await deps.noticeDispatch.reserve(
    rendered,
    (deps.now ?? (() => new Date()))(),
  );
  if (reservation.kind === "already_started") return;

  let uploadInvoked = false;
  try {
    // Last fresh authorization check immediately before the adapter call.
    await assertNoticeMayTransmit(deps, job.organizationId, "noe", {
      providerEntityId: noe.providerEntityId,
      effectiveDate: noe.electionEffectiveDate,
    });
    uploadInvoked = true;
    const receipt = await transportUploadPerOrg({ transport: deps.transport })({
      organizationId: job.organizationId,
      providerEntityId: noe.providerEntityId,
      effectiveDate: noe.electionEffectiveDate,
      kind: "noe",
      x12: rendered.x12,
      controlNumber: noe.noeControlNumber,
      idempotencyKey: submissionKeyFor("noe", noe.noeControlNumber),
      submissionId: job.submissionId,
      attemptIndex: settled.attempt.attemptIndex,
      noticeId: noe.id,
    });
    if (!receipt.accepted) throw new Error("M23_NOTICE_UPLOAD_NOT_ACCEPTED");
    const submittedAt = (deps.now ?? (() => new Date()))();
    await deps.noticeDispatch.finishTransportReceipt({
      organizationId: job.organizationId,
      submissionId: job.submissionId,
      dispatchToken: reservation.identity.dispatchToken,
      receiptReference: receipt.generatedFileUri,
      correlationId: job.submissionId,
      receivedAt: submittedAt,
    });
    await markNoeSubmitted(tx, deps, noes, noe, job.submissionId, submittedAt);
  } catch (error) {
    const code = failureLabel(error)
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, "_")
      .slice(0, 64);
    if (uploadInvoked && (!(error instanceof ClearinghouseTransportError) || error.ambiguous)) {
      await deps.noticeDispatch.markInDoubt({
        organizationId: job.organizationId,
        submissionId: job.submissionId,
        dispatchToken: reservation.identity.dispatchToken,
        reasonCode: code || "NOTICE_UPLOAD_UNCERTAIN",
      });
      return;
    }
    await deps.noticeDispatch.finishKnownNotSent({
      organizationId: job.organizationId,
      submissionId: job.submissionId,
      dispatchToken: reservation.identity.dispatchToken,
      reasonCode: code || "NOTICE_UPLOAD_REFUSED",
    });
  }
}

async function markNoeSubmitted(
  tx: BillingDb,
  deps: M23WorkerDeps,
  noes: InstanceType<typeof NoeRepository>,
  noe: repositories.NoeRecord,
  submissionId: string,
  submittedAt: Date,
): Promise<void> {
  if (noe.state === "submitted") return;
  if (noe.state !== "ready") throw new Error("M23_NOE_SUBMIT_STATE_CHANGED");
  const stepped = noeMachine.reduce(noe.state, "submit");
  if (stepped.error) throw new Error(`M23_NOE_SUBMIT_${stepped.error}`);
  const result = await noes.transitionToState(noe.id, noe.version, stepped.state, {
    latestSubmissionId: submissionId,
  });
  if (!result.ok) throw new Error("M23_NOE_SUBMIT_VERSION_CONFLICT");
  await outboxOf(deps).publish(tx, {
    eventName: "m23.noe.submitted",
    organizationId: noe.organizationId,
    aggregateKind: "noe_record",
    aggregateId: noe.id,
    payload: { noeId: noe.id, submissionId, submittedAt: submittedAt.toISOString() },
  });
}

/** `notr.submit`: fail closed like {@link runNoeSubmit} until authoritative notice facts are wired. */
export async function runNotrSubmit(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: NotrSubmitJob,
): Promise<void> {
  const notrs = new NotrRepository(tx);

  const notr = await notrs.findByIdForUpdate(job.notrId);
  if (!notr) throw new Error(`notr_record ${job.notrId} not found`);
  const settled = await settleNoticeJobAttempt(tx, {
    organizationId: job.organizationId,
    submissionId: job.submissionId,
    kind: "notr",
    noticeId: notr.id,
    providerEntityId: notr.providerEntityId,
    controlNumber: notr.notrControlNumber,
    externalFilingStatus: notr.externalFilingStatus,
  });
  if (!settled.proceed) return;

  await assertNoticeMayTransmit(deps, job.organizationId, "notr", {
    providerEntityId: notr.providerEntityId,
    effectiveDate: notr.effectiveEndDate,
  });

  throw new Error("M23_NOTICE_DISPATCH_NOT_AUTHORIZED");
}

/** `transfer_notice.submit`: fail closed until its authoritative facts and internal renderer are wired. */
export async function runTransferNoticeSubmitJob(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: TransferNoticeSubmitJob,
): Promise<void> {
  // Transfer notices use the preflight's internal artifact preparation only. This processor is
  // intentionally not a transport path until a secure artifact-aware MAC contract is verified.
  void tx;
  void deps;
  void job;
  throw new Error("M23_NOTICE_DISPATCH_NOT_AUTHORIZED");
}

/**
 * The `eligibility_check.parsed_payload` (§3.6) — coverage flags + the structured hospice history. NO MBI / NO
 * name / NO DOB. `hospicePeriods` is null when HETS returned no usable hospice section (so a reader can tell
 * "no history" from "not asked"). The hospice fields are what `GET /billing/eligibility/hospice-periods` reads.
 */
export function eligibilityParsedPayload(result: HetsEligibilityResult): Record<string, unknown> {
  const h = result.hospice;
  return {
    partAActive: result.outcome === "active_part_a",
    partAEffectiveDate: result.partAEffectiveDate,
    partATerminationDate: result.partATerminationDate,
    hospiceElectionOnFile: result.hospiceElectionOnFile,
    hospicePeriods: h ? h.periods.map((p) => ({ ...p })) : null,
    hospiceElectionOpen: h ? h.electionOpen : null,
    hospiceHistoryTruncated: h ? h.truncated : null,
    hospiceNextPeriodNumber: h ? h.nextPeriodNumber : null,
    hospiceNextPeriodBasis: h ? h.nextPeriodBasis : null,
    rejectionCodes: [...result.rejectionCodes],
    reason: result.reason,
    transport: result.transport,
  };
}

/**
 * `eligibility.refresh` (§4.4 / §4.8): drain `m23.eligibility.refresh_requested` — run the HETS 270/271 check
 * (the bound seam unlocks + zeroes the MBI internally; the MBI never crosses this file), APPEND the
 * `eligibility_check` row (append-only; outcome codec mapped at the repo boundary), and emit
 * `m23.eligibility.checked`.
 */
export async function runEligibilityRefresh(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: EligibilityRefreshJob,
): Promise<void> {
  const outbox = outboxOf(deps);
  const checks = new EligibilityCheckRepository(tx);

  // Minted up front so the MBI-disclosure audit written during the check names the row appended below. That audit
  // commits in the M5 reader's own tx: on a later failure/retry it may name a check that was never persisted
  // (expected over-audit; the disclosure audit is deliberately not deferred).
  const eligibilityCheckId = randomUUID();
  const result = await hetsOf(deps).check({
    organizationId: job.organizationId,
    patientId: job.patientId,
    providerEntityId: job.providerEntityId,
    asOfServiceDate: job.asOfServiceDate,
    eligibilityCheckId,
  });

  const parsedPayload = eligibilityParsedPayload(result);
  // Persistence-boundary guard (§8.7): an MBI-shaped token in the payload aborts the write (no row, no event).
  assertNoMbi(parsedPayload);
  const row = await checks.append({
    id: eligibilityCheckId,
    organizationId: job.organizationId,
    providerEntityId: job.providerEntityId,
    patientId: job.patientId,
    asOfServiceDate: job.asOfServiceDate,
    outcome: result.outcome,
    parsedPayload,
    rawResponseFileUri: result.responseFileUri,
    workerCorrelationId: result.correlationId,
    staleAt: result.staleAt,
  });

  await outbox.publish(tx, {
    eventName: "m23.eligibility.checked",
    organizationId: job.organizationId,
    aggregateKind: "patient",
    aggregateId: job.patientId,
    // The §4.10 catalog shape (`checkId`, `checkedAt`, `staleAt`) — the real catalog-validating publisher
    // refuses a payload missing any of them, which would roll the freshly-appended check back.
    payload: {
      checkId: row.id,
      patientId: job.patientId,
      asOfServiceDate: job.asOfServiceDate,
      outcome: result.outcome,
      checkedAt: row.checkedAt.toISOString(),
      staleAt: result.staleAt.toISOString(),
    },
  });
}

/**
 * `validation-run` (§4.8): drain a validation-run job (the `validateClaim` route + the revalidate consumer both
 * enqueue this). Delegates to the bound {@link ClaimValidationRunnerPort} (the M23 claim-validation-service) so
 * the rule-library run + result persistence + claim transition + `m23.claim.*` emits live in ONE home. The
 * runner runs inside this worker's `withOrgContext` tx. FAIL-CLOSED until the runner is bound.
 */
async function runValidationRun(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: ValidationRunJob,
): Promise<void> {
  await validationRunnerOf(deps).run({
    tx,
    organizationId: job.organizationId,
    claimId: job.claimId,
    validationRunId: job.validationRunId,
    trigger: job.trigger,
  });
}

/**
 * `revalidate.consumer` (§4.8): for a consumed upstream change event, resolve every M23 claim in VALIDATING or
 * READY that depends on the changed fact (the fail-closed {@link RevalidationTargetResolverPort}) and enqueue a
 * `validation-run` per target with trigger `re_validation_after_correction`. Idempotent on (event_id, claim_id)
 * via the {@link M23_IDEMPOTENCY_KEYS.revalidateConsumer} dedupe key so redelivery is a no-op.
 */
export async function runRevalidateConsumer(
  tx: BillingDb,
  deps: M23WorkerDeps,
  job: RevalidateConsumerJob,
): Promise<void> {
  const claims = new ClaimRepository(tx);
  const enqueue = enqueueOf(deps);

  const targets = await revalidationTargetsOf(deps).resolve({
    tx,
    organizationId: job.organizationId,
    eventName: job.eventName,
    eventPayload: job.eventPayload,
  });

  for (const { claimId } of targets) {
    const claim = await claims.findById(claimId);
    if (!claim || (claim.state !== "validating" && claim.state !== "ready")) continue;
    // Deterministic per (event, claim) — idempotent — and a real uuid: it becomes `validation_run.id`.
    const validationRunId = deterministicUuid(`${job.eventId}:${claimId}`);
    await enqueue.enqueue(
      M23_QUEUES.validationRun,
      `${job.organizationId}:${claimId}:${job.eventId}`,
      {
        organizationId: job.organizationId,
        claimId,
        validationRunId,
        trigger: "re_validation_after_correction",
      },
    );
  }
}

// ── the §4.8 CRON processors (per-MAC-jurisdiction ack pulls + per-org watchdogs) ──────────────────────────

// `ack.pull-999` / `ack.pull-277ca` (§4.8 cron): for each MAC jurisdiction, pull pending ack files from the
// portal, parse them via the x12 sidecar and, per result under that result's own org `withOrgContext`, route
// the ack by its submission's subject kind (claim / NOE / NOTR / transfer notice): APPEND a
// `claim_acknowledgment` row and drive the subject's §2.2 transition. 999 advances ACK staging; 277CA drives
// ACK_PENDING → ACK_ACCEPTED / ACK_REJECTED (/ ACK_PARTIAL for a claim). Portal/x12 calls sit behind fail-closed
// binds.

/** The submission an acknowledgment answers. Under the ack's own org (RLS), so another org's reads as unknown. */
type AckedSubmission = NonNullable<
  Awaited<ReturnType<InstanceType<typeof ClaimSubmissionRepository>["findById"]>>
>;

/** Every parsed acknowledgment line the two crons route (999 and 277CA, normalised). */
interface RoutedAck {
  readonly organizationId: string;
  readonly kind: "ack_999" | "ack_277ca";
  /** Omitted = derived from `kind` (999 = clearinghouse, 277CA = payer). */
  readonly stage?: "clearinghouse" | "payer";
  readonly outcome: "accepted" | "rejected" | "partial";
  readonly payerControlNumber: string | null;
  readonly reasonCodes: readonly string[];
  readonly macJurisdiction: string;
  readonly ackFileUri: string;
  readonly receivedAt: Date;
  /** The payer-stamped dates the gateway parsed (a notice's `payer_status_date`). */
  readonly payerDates?: AckPayerDates;
  readonly syntheticProvenance?: OfflineSyntheticClearinghouseAckProvenance;
}

/**
 * Route one acknowledgment by its submission's subject kind: a transfer notice (8xC / 8xD), a NOE, a NOTR or a
 * claim. An ack whose submission is unknown (or another org's) is skipped — there is nothing to record it
 * against, and the `claim_acknowledgment.submission_id` FK would refuse it.
 */
async function routeAck(
  tx: BillingDb,
  deps: M23WorkerDeps,
  submissionId: string,
  parsed: RoutedAck,
): Promise<void> {
  const submission = await new ClaimSubmissionRepository(tx).findById(submissionId);
  if (!submission) return;
  // Only code-shaped reason codes go on, whichever subject they land on (no free text / PHI from the gateway).
  const ack = { ...parsed, reasonCodes: sanitizeAckReasonCodes(parsed.reasonCodes) };
  if (submission.kind === "transfer_notice") {
    await applyTransferNoticeAck(tx, outboxOf(deps), { ...ack, submissionId });
    return;
  }
  if (submission.kind === "noe" || submission.kind === "notr") {
    const state = await applyNoticeAck(
      tx,
      { outbox: outboxOf(deps), alerts: alertsOf(deps) },
      {
        id: submission.id,
        kind: submission.kind,
        noeId: submission.noeId ?? null,
        notrId: submission.notrId ?? null,
      },
      ack,
    );
    const noticeId = submission.kind === "noe" ? submission.noeId : submission.notrId;
    if (noticeId && state) {
      await followUpNoticeAck(deps, tx, {
        kind: submission.kind,
        noticeId,
        state,
        organizationId: ack.organizationId,
      });
    }
    return;
  }
  await applyClaimAck(tx, deps, submission, ack);
}

/**
 * ADR-0052: a claim the MAC rejected at the payer stage (277CA) becomes ONE `rtp_correction` DDE item. Runs in its own
 * savepoint AFTER the rejection is recorded: a queue failure is logged (ids only) and rolled back alone, so it can never
 * undo the acknowledgment or the claim transition (which have already been decided and published). A missed item is
 * recoverable by hand (`POST /dde-items`, type `rtp_correction`). Idempotent: an item already open for the claim, or a
 * replayed ack (the claim is no longer `ack_pending`, so this is never reached twice), creates nothing.
 */
async function queueRtpCorrection(
  deps: M23WorkerDeps,
  tx: BillingDb,
  claim: { readonly providerEntityId: string; readonly patientId: string },
  organizationId: string,
  acknowledgmentId: string,
  rejectionCodes: readonly string[],
  claimId: string,
): Promise<void> {
  const watchdog = deps.ddeWatchdog;
  if (!watchdog) return;
  try {
    await tx.transaction(async (savepoint) => {
      await watchdog.ensureClaimRtpItem(savepoint as unknown as BillingDb, {
        organizationId,
        claimId,
        providerEntityId: claim.providerEntityId,
        patientId: claim.patientId,
        acknowledgmentId,
        rejectionCodes,
      });
    });
  } catch (err) {
    // Never log `err.message`: a Postgres error can embed row/key detail (patient or claim ids, an MBI). Ids plus the
    // error class and SQLSTATE/constraint are enough to find the failure. `logger` is optional on the worker deps; when
    // absent the failure is deliberately not reported (the rollback and the by-hand `POST /dde-items` path still hold).
    const pgError = err as { code?: unknown; constraint?: unknown } | null;
    deps.logger?.error(
      {
        organizationId,
        claimId,
        errorName: err instanceof Error ? err.name : typeof err,
        ...(typeof pgError?.code === "string" ? { code: pgError.code } : {}),
        ...(typeof pgError?.constraint === "string" ? { constraint: pgError.constraint } : {}),
      },
      "dde rtp queueing failed",
    );
  }
}

/** Log a savepoint-isolated DDE follow-up failure: ids, error class and SQLSTATE only (never `err.message`). */
function logDdeFollowUpFailure(
  deps: M23WorkerDeps,
  fields: Record<string, string>,
  err: unknown,
  message: string,
): void {
  const pgError = err as { code?: unknown; constraint?: unknown } | null;
  deps.logger?.error(
    {
      ...fields,
      errorName: err instanceof Error ? err.name : typeof err,
      ...(typeof pgError?.code === "string" ? { code: pgError.code } : {}),
      ...(typeof pgError?.constraint === "string" ? { constraint: pgError.constraint } : {}),
    },
    message,
  );
}

/**
 * ADR-0052 amendment: what a notice's electronic acknowledgment means for the DDE queue. A payer-stage (277CA) REJECTION
 * of an NOE/NOTR files its DDE item immediately (the notice row is terminal-rejected and never reaches the window-watch,
 * yet the 5-day clock is still running); a 277CA ACCEPTANCE closes any open item (the MAC already has it). Own savepoint:
 * a failure is logged and never undoes the acknowledgment.
 */
async function followUpNoticeAck(
  deps: M23WorkerDeps,
  tx: BillingDb,
  notice: {
    readonly kind: "noe" | "notr";
    readonly noticeId: string;
    readonly state: string;
    readonly organizationId: string;
  },
): Promise<void> {
  const watchdog = deps.ddeWatchdog;
  if (!watchdog) return;
  const subjectKind = notice.kind === "noe" ? "noe_record" : "notr_record";
  try {
    await tx.transaction(async (savepoint) => {
      const sp = savepoint as unknown as BillingDb;
      if (notice.state === "ack_accepted") {
        await watchdog.supersedeForSubject(sp, {
          organizationId: notice.organizationId,
          subjectKind,
          subjectId: notice.noticeId,
        });
        return;
      }
      if (notice.state !== "ack_rejected") return;
      const row =
        notice.kind === "noe"
          ? await new NoeRepository(sp).findById(notice.noticeId)
          : await new NotrRepository(sp).findById(notice.noticeId);
      // The stage is read off the notice, not the ack being processed: a late 999 acceptance can catch up an earlier
      // stored 277CA rejection in the same call. Only a payer-stage (277CA) rejection reached the MAC.
      if (row?.rejectionStage !== "277ca") return;
      await watchdog.ensureNoticeItem(sp, {
        organizationId: notice.organizationId,
        itemType: notice.kind,
        noticeId: row.id,
        providerEntityId: row.providerEntityId,
        patientId: row.patientId,
        deadlineAt: row.windowTargetAt,
      });
    });
  } catch (err) {
    logDdeFollowUpFailure(
      deps,
      { organizationId: notice.organizationId, kind: notice.kind, noticeId: notice.noticeId },
      err,
      "dde notice follow-up failed",
    );
  }
}

/** A 277CA acceptance of a claim closes its open DDE items (an RTP/entry the MAC has since accepted). */
async function supersedeClaimItems(
  deps: M23WorkerDeps,
  tx: BillingDb,
  organizationId: string,
  claimId: string,
  acknowledgmentId: string,
): Promise<void> {
  const watchdog = deps.ddeWatchdog;
  if (!watchdog) return;
  try {
    await tx.transaction(async (savepoint) => {
      await watchdog.supersedeForSubject(savepoint as unknown as BillingDb, {
        organizationId,
        subjectKind: "claim",
        subjectId: claimId,
        acknowledgmentId,
      });
    });
  } catch (err) {
    logDdeFollowUpFailure(deps, { organizationId, claimId }, err, "dde claim supersede failed");
  }
}

/** The claim twin of {@link applyNoticeAck}: 999 advances ACK staging; 277CA drives ACK_PENDING → accepted/rejected/partial. */
async function applyClaimAck(
  tx: BillingDb,
  deps: M23WorkerDeps,
  submission: AckedSubmission,
  ack: RoutedAck,
): Promise<void> {
  const claimId = submission.claimId;
  if (!claimId) return;
  const reasonCodes = [...ack.reasonCodes];
  if (ack.stage === "clearinghouse" && ack.kind !== "ack_999") {
    throw new Error(
      "claim ack: a clearinghouse-stage answer must be an ack_999 (it cannot reach ack_accepted)",
    );
  }
  const recorded = await new ClaimAcknowledgmentRepository(tx).append({
    organizationId: ack.organizationId,
    submissionId: submission.id,
    claimId,
    kind: ack.kind,
    stage: ack.stage ?? (ack.kind === "ack_999" ? "clearinghouse" : "payer"),
    macJurisdiction: ack.macJurisdiction as NewClaimAck["macJurisdiction"],
    ackFileUri: ack.ackFileUri,
    ackReceivedAt: ack.receivedAt,
    parsedPayload: {
      ...(ack.kind === "ack_999"
        ? { accepted: ack.outcome === "accepted", reasonCodes }
        : { outcome: ack.outcome, payerClaimControlNumber: ack.payerControlNumber, reasonCodes }),
      ...(ack.syntheticProvenance ? { syntheticProvenance: ack.syntheticProvenance } : {}),
    },
    outcomeStatus: ack.outcome,
  });
  const claims = new ClaimRepository(tx);
  const claim = await claims.findById(claimId);
  if (!claim) return;
  const event: ClaimTransitionEvent =
    ack.kind === "ack_999"
      ? ack.outcome === "accepted"
        ? "ack_999_accepted"
        : "ack_999_rejected"
      : ack.outcome === "accepted"
        ? "ack_277ca_accepted"
        : ack.outcome === "partial"
          ? "ack_277ca_partial"
          : "ack_277ca_rejected";
  if (!canClaimTransition(claim.state, event)) return;
  await claims.transitionToState(
    claimId,
    claim.version,
    nextClaimState(claim.state, event),
    event === "ack_999_accepted" ? { clearinghouseAcceptedAt: ack.receivedAt } : {},
  );
  const emit = (eventName: string, payload: Record<string, unknown>) =>
    outboxOf(deps).publish(tx, {
      eventName,
      organizationId: ack.organizationId,
      aggregateKind: "claim",
      aggregateId: claimId,
      payload: { claimId, acknowledgmentId: recorded.id, ...payload },
    });
  // Payloads match the catalog (`events-by-m23.ts`) — the catalog-validating publisher refuses anything else.
  if (event === "ack_999_rejected" || event === "ack_277ca_rejected") {
    await emit("m23.claim.rejected", {
      rejectionStage:
        event === "ack_277ca_rejected"
          ? "277ca"
          : ack.stage === "clearinghouse"
            ? "clearinghouse"
            : "999",
      rejectionCodes: reasonCodes,
    });
    if (event === "ack_277ca_rejected") {
      await queueRtpCorrection(
        deps,
        tx,
        claim,
        ack.organizationId,
        recorded.id,
        reasonCodes,
        claimId,
      );
    }
  } else if (event === "ack_277ca_accepted") {
    await emit("m23.claim.acknowledged", { payerClaimControlNumber: ack.payerControlNumber ?? "" });
    await supersedeClaimItems(deps, tx, ack.organizationId, claimId, recorded.id);
  } else if (event === "ack_277ca_partial") {
    // The 277CA parse carries no per-line accept/reject sets yet.
    await emit("m23.claim.acknowledgment_partial", {
      acceptedLineNumbers: [],
      rejectedLineNumbers: [],
      rejectionCodes: reasonCodes,
    });
  }
}

/**
 * Apply every parsed ack of a run, each in its own org's `withOrgContext`. One failing ack (a version conflict, an
 * unavailable alert router) must not strand the acks behind it: it is collected, the rest are applied, and the run
 * then fails with a PHI-free summary so BullMQ retries it (every ack is idempotent, so a retry re-applies only what
 * failed).
 */
async function applyAcks(
  deps: M23WorkerDeps,
  acks: readonly { readonly submissionId: string; readonly ack: RoutedAck }[],
): Promise<void> {
  const failures: string[] = [];
  for (const { submissionId, ack } of acks) {
    try {
      await withOrgContext(
        deps.db,
        { organizationId: ack.organizationId, userId: CONSUMER_USER_ID },
        (txAny) => routeAck(txAny as unknown as BillingDb, deps, submissionId, ack),
      );
    } catch (err) {
      failures.push(`${ack.kind} for submission ${submissionId}: ${(err as Error).message}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `${failures.length} of ${acks.length} acknowledgment(s) failed: ${failures.join("; ")}`,
    );
  }
}

/**
 * The ack crons over the bound transport (#707): pull each credentialed provider entity's acknowledgments, map the
 * transport's control number back to our submission row, and hand the result to the same router as the legacy path.
 * An acknowledgment for a control number we have no submission for is skipped (nothing to record it against).
 */
export async function runTransportAckPull(
  deps: M23WorkerDeps,
  kind: "ack_999" | "ack_277ca",
): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const failures: string[] = [];
  for (const { organizationId } of await activeOrgsOf(deps).listActiveOrgs()) {
    // Tenant clearinghouses: each organization pulls from ITS OWN vendor; one with no live clearinghouse has nothing to
    // pull (skipped, not a failure). A binding that cannot be resolved fails that organization only.
    let orgTransport: M23TransportDeps | null;
    try {
      orgTransport = await transportForOrg(deps, organizationId);
    } catch (err) {
      // That tenant's problem (its credential cannot be opened, its config read failed), not the shared job's: reported for
      // the organization (code or class only) and the tick carries on; failing it would retry the job into the DLQ for every tenant.
      await reportClearinghouseUnresolved(
        { alerts: deps.alerts, logger: deps.logger },
        {
          queue: kind === "ack_999" ? M23_CRON_QUEUES.ackPull999 : M23_CRON_QUEUES.ackPull277ca,
          organizationId,
          code: failureLabel(err),
        },
      );
      continue;
    }
    if (!orgTransport || orgTransport.binding.vendor === null) {
      // A revoked or expired BAA is not a silent skip: acknowledgments for claims already sent may sit at the vendor (once-a-day alert per org).
      if (
        orgTransport?.binding.unboundReason === "baa_revoked" ||
        orgTransport?.binding.unboundReason === "baa_expired"
      ) {
        try {
          await (
            deps.reportRevokedResponses ??
            ((org: string) =>
              reportRevokedResponsesPending(
                {
                  db: deps.db as unknown as DbClient,
                  alerts: deps.alerts,
                  log: (e) =>
                    deps.logger?.error({ ...e }, "clearinghouse revoked responses pending"),
                },
                { organizationId: org },
              ))
          )(organizationId);
        } catch {
          // best effort: the report never fails the tick (the other tenants' pulls must still run)
        }
      }
      continue;
    }
    // The platform's Claim.MD account: its /services/response/ feed is account-wide and normalized, not literal 999/277CA.
    // BIL-1.1 captures it centrally and only the gated BIL-1.3 dispatcher interprets it. A tenant's OWN Claim.MD account is
    // not in that capture and keeps this poll, capture on or off (owner decision 2026-11-08).
    if (isPlatformClaimMdAccount(orgTransport.binding)) continue;
    // Each page is applied before its cursor advances (#749), so a failed apply throws out of the handler and the
    // page is read again next tick.
    const onPage = async (page: readonly TransportAck[]): Promise<void> => {
      const acks: { submissionId: string; ack: RoutedAck }[] = [];
      for (const t of page) {
        const submission = await withOrgContext(
          deps.db,
          { organizationId, userId: CONSUMER_USER_ID },
          (txAny) =>
            new ClaimSubmissionRepository(txAny as unknown as BillingDb).findLatestAttempt(
              t.providerEntityId,
              t.controlNumber,
            ),
        );
        if (!submission) {
          // The cursor moves past this page, so an ack with no submission is not seen again: leave a trail (our own
          // control number and ids only, never PHI). Attempts are written before the send, so this is not expected.
          deps.logger?.error(
            {
              kind,
              organizationId,
              providerEntityId: t.providerEntityId,
              controlNumber: t.controlNumber,
            },
            "clearinghouse acknowledgment has no submission to record against; skipped",
          );
          continue;
        }
        let syntheticProvenance: OfflineSyntheticClearinghouseAckProvenance | undefined;
        if (orgTransport.offlineExecution && submission.kind === "noe" && submission.noeId) {
          const notice = await withOrgContext(deps.db, { organizationId, userId: "" }, (tx) =>
            new NoeRepository(tx as BillingDb).findById(submission.noeId!),
          );
          const authorized = notice
            ? await authorizeOfflineClearinghouseTransaction(orgTransport, {
                organizationId,
                providerEntityId: submission.providerEntityId,
                effectiveDate: notice.electionEffectiveDate,
                transaction: "noe",
              })
            : null;
          // A local response must never be promoted to an ordinary payer acknowledgment when
          // its exact offline capability or account/route binding has disappeared.
          if (!authorized) throw new Error("M23_OFFLINE_NOE_ACKNOWLEDGMENT_AUTHORIZATION_REVOKED");
          syntheticProvenance = {
            source: "offline_uat_contract",
            runtimeProject: orgTransport.offlineExecution.runtimeProject,
            accountReference: orgTransport.offlineExecution.accountReference,
            routeFingerprint: authorized.claimMdRouteFingerprint!,
          };
        }
        if (
          orgTransport.offlineExecution &&
          submission.kind === "claim_837i" &&
          submission.claimId
        ) {
          const offlineClaimEvidence = await withOrgContext(
            deps.db,
            { organizationId, userId: "" },
            async (tx) => {
              const [evidence] = await tx
                .select()
                .from(schema.claimmdSubmissionEvidence)
                .where(
                  and(
                    eq(schema.claimmdSubmissionEvidence.organizationId, organizationId),
                    eq(schema.claimmdSubmissionEvidence.billingModule, "M23"),
                    eq(schema.claimmdSubmissionEvidence.submissionId, submission.id),
                    eq(schema.claimmdSubmissionEvidence.claimId, submission.claimId as string),
                  ),
                )
                .limit(1);
              return evidence ?? null;
            },
          );
          if (
            !offlineClaimEvidence ||
            submission.clearinghouseVendor !== "claimmd" ||
            submission.clearinghouseMode !== "test" ||
            submission.clearinghouseAccountReference !==
              orgTransport.offlineExecution.accountReference ||
            offlineClaimEvidence.accountReference !==
              orgTransport.offlineExecution.accountReference ||
            offlineClaimEvidence.usage !== "test"
          ) {
            throw new Error("M23_OFFLINE_837I_ACKNOWLEDGMENT_BINDING_INVALID");
          }
          const currentContext = await orgTransport.contexts.contextFor(
            organizationId,
            submission.providerEntityId,
            {
              // `claimmd_submission_evidence.service_from` is the renderer's X12 YYYYMMDD value,
              // not the domain's ISO date. Let the context resolver read the current claim's
              // authoritative service date, while the immutable artifact remains bound above by
              // the submission, account, and evidence identity.
              claimId: submission.claimId,
            },
          );
          if (
            currentContext.usage !== "test" ||
            !currentContext.claimMdRouteFingerprint ||
            currentContext.claimMdRouteFingerprint !== submission.expectedRouteFingerprint
          ) {
            throw new Error("M23_OFFLINE_837I_ACKNOWLEDGMENT_ROUTE_CHANGED");
          }
          syntheticProvenance = {
            source: "offline_uat_contract",
            runtimeProject: orgTransport.offlineExecution.runtimeProject,
            accountReference: orgTransport.offlineExecution.accountReference,
            routeFingerprint: currentContext.claimMdRouteFingerprint,
          };
        }
        acks.push({
          submissionId: submission.id,
          ack: {
            organizationId,
            kind: t.kind,
            stage: t.stage,
            outcome: t.outcome,
            payerControlNumber: t.payerControlNumber,
            reasonCodes: t.reasonCodes,
            macJurisdiction: t.macJurisdiction,
            ackFileUri: t.ackFileUri,
            receivedAt: now(),
            ...(syntheticProvenance ? { syntheticProvenance } : {}),
            payerDates:
              t.kind === "ack_999"
                ? { functionalGroupDate: t.day, interchangeDate: null }
                : { statusEffectiveDate: t.day },
          },
        });
      }
      await applyAcks(deps, acks);
    };
    try {
      const pulled = await pullTransportAcks(orgTransport, organizationId, kind, onPage);
      failures.push(...pulled.failures);
      for (const q of pulled.quarantined) {
        // Skipped, not retried: the cursor moves past it (a retry would only re-read the same unroutable event).
        deps.logger?.error(
          { ...q },
          "clearinghouse acknowledgment is unroutable; quarantined and skipped",
        );
      }
      if (pulled.backlog.length > 0) {
        // Visible and prompt: log it and fail the run so BullMQ retries (with backoff) instead of waiting a full
        // cron interval. Every page read so far was applied and its cursor stored, so the retry resumes.
        deps.logger?.error(
          { kind, entities: pulled.backlog },
          "clearinghouse ack pull hit the per-tick page cap; the rest resumes on the retry",
        );
        failures.push(`ack backlog (page cap) for ${pulled.backlog.join(", ")}`);
      }
    } catch (err) {
      // A code or class, never the message: this string reaches job data and logs.
      failures.push(`org ${organizationId}: ${failureLabel(err)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `clearinghouse ack pull: ${failures.length} failure(s): ${failures.join("; ")}`,
    );
  }
}

/** `ack.pull-999` (§4.8 cron). Exported for the transfer-notice and NOE/NOTR live suites. */
export async function runAckPull999(deps: M23WorkerDeps): Promise<void> {
  if (hasPerOrgTransport(deps)) return runTransportAckPull(deps, "ack_999");
  const transport = activeTransport(deps);
  if (
    !shouldRunLegacyClaimMdAckPoll({
      captureActive: deps.claimMdResponseCaptureActive === true,
      dispatcherActive: deps.claimMdAckDispatcherActive === true,
      vendor: transport?.binding.vendor,
    })
  )
    return;
  if (transport) return runTransportAckPull(deps, "ack_999");
  const portal = macPortalOf(deps);
  const x12 = x12Of(deps);
  const now = deps.now ?? (() => new Date());
  const acks: { submissionId: string; ack: RoutedAck }[] = [];
  for (const { macJurisdiction } of await jurisdictionsOf(deps).listJurisdictions()) {
    for (const file of await portal.pullPending999(macJurisdiction)) {
      for (const result of await x12.parse999({ macJurisdiction, rawFileUri: file.rawFileUri })) {
        acks.push({
          submissionId: result.submissionId,
          ack: {
            organizationId: result.organizationId,
            kind: "ack_999",
            ...(result.stage ? { stage: result.stage } : {}),
            outcome: result.accepted ? "accepted" : "rejected",
            payerControlNumber: null,
            reasonCodes: result.reasonCodes,
            macJurisdiction,
            ackFileUri: result.ackFileUri,
            receivedAt: now(),
            payerDates: {
              functionalGroupDate: result.functionalGroupDate ?? null,
              interchangeDate: result.interchangeDate ?? null,
            },
          },
        });
      }
    }
  }
  await applyAcks(deps, acks);
}

/** `ack.pull-277ca` (§4.8 cron): the 277CA twin of {@link runAckPull999} (accepted/rejected/partial outcomes). */
export async function runAckPull277ca(deps: M23WorkerDeps): Promise<void> {
  if (hasPerOrgTransport(deps)) return runTransportAckPull(deps, "ack_277ca");
  const transport = activeTransport(deps);
  if (
    !shouldRunLegacyClaimMdAckPoll({
      captureActive: deps.claimMdResponseCaptureActive === true,
      dispatcherActive: deps.claimMdAckDispatcherActive === true,
      vendor: transport?.binding.vendor,
    })
  )
    return;
  if (transport) return runTransportAckPull(deps, "ack_277ca");
  const portal = macPortalOf(deps);
  const x12 = x12Of(deps);
  const now = deps.now ?? (() => new Date());
  const acks: { submissionId: string; ack: RoutedAck }[] = [];
  for (const { macJurisdiction } of await jurisdictionsOf(deps).listJurisdictions()) {
    for (const file of await portal.pullPending277ca(macJurisdiction)) {
      for (const result of await x12.parse277ca({ macJurisdiction, rawFileUri: file.rawFileUri })) {
        acks.push({
          submissionId: result.submissionId,
          ack: {
            organizationId: result.organizationId,
            kind: "ack_277ca",
            outcome: result.outcome,
            payerControlNumber: result.payerClaimControlNumber,
            reasonCodes: result.reasonCodes,
            macJurisdiction,
            ackFileUri: result.ackFileUri,
            receivedAt: now(),
            payerDates: { statusEffectiveDate: result.statusEffectiveDate ?? null },
          },
        });
      }
    }
  }
  await applyAcks(deps, acks);
}

/**
 * ADR-0052 — file a DDE work item for each in-flight notice whose filing window is near, via the bound watchdog.
 * Each notice runs in its OWN savepoint: one that makes the watchdog throw (a "poison" notice) is rolled back alone and
 * reported, and the notices after it still get their items. Returns the failures instead of throwing, so the
 * transaction commits what succeeded.
 */
async function queueDdeWork(
  deps: M23WorkerDeps,
  tx: BillingDb,
  organizationId: string,
  kind: "noe" | "notr",
  now: Date,
): Promise<unknown[]> {
  const watchdog = deps.ddeWatchdog;
  if (!watchdog) return [];
  // The lookahead is counted from the Eastern (CMS) calendar day, not the UTC date.
  const today = new Date(`${medicareReceiptDay(now)}T00:00:00Z`);
  today.setUTCDate(today.getUTCDate() + DDE_WATCHDOG_LOOKAHEAD_DAYS);
  const through = today.toISOString().slice(0, 10);
  const notices =
    kind === "noe"
      ? await new NoeRepository(tx).listDdeWatchCandidates(organizationId, through)
      : await new NotrRepository(tx).listDdeWatchCandidates(organizationId, through);
  const failures: unknown[] = [];
  for (const notice of notices) {
    try {
      await tx.transaction(async (savepoint) => {
        await watchdog.ensureNoticeItem(savepoint as unknown as BillingDb, {
          organizationId,
          itemType: kind,
          noticeId: notice.id,
          providerEntityId: notice.providerEntityId,
          patientId: notice.patientId,
          deadlineAt: notice.windowTargetAt,
        });
      });
    } catch (err) {
      failures.push(err);
    }
  }
  return failures;
}

/**
 * True when the org's clearinghouse choice is `outside`. A binding that cannot be resolved is NOT "outside": the item is filed
 * as before (a silent skip would hide an at-risk notice from the queue behind a broken credential read).
 */
async function billsOutsideChartWarden(
  deps: Pick<M23WorkerDeps, "transport">,
  organizationId: string,
): Promise<boolean> {
  try {
    const state = await clearinghouseStateFor(deps, organizationId);
    return state.state === "unbound" && state.reason === "outside";
  } catch {
    return false;
  }
}

/**
 * Run {@link queueDdeWork} for one org in its OWN transaction, AFTER the window warnings / breach stamps committed, so
 * a failure here can never roll back a window alert. Returns every failure (a whole-transaction error, or one per poison
 * notice) instead of throwing, so the other orgs still get their warnings and items; the cron throws one
 * `AggregateError` once every org has been served.
 */
async function queueDdeWorkIsolated(
  deps: M23WorkerDeps,
  organizationId: string,
  kind: "noe" | "notr",
  now: Date,
): Promise<unknown[]> {
  if (!deps.ddeWatchdog) return [];
  // An org that bills outside ChartWarden files its notices through its own biller: the DDE queue is ChartWarden-side work
  // (its routes are gated for that org), so an item would be a dead end. Decided HERE, before the transaction opens (the
  // binding read is its own connection). The deadline watch above is untouched.
  if (await billsOutsideChartWarden(deps, organizationId)) return [];
  try {
    return await withOrgContext(
      deps.db,
      { organizationId, userId: CONSUMER_USER_ID },
      async (txAny) => queueDdeWork(deps, txAny as unknown as BillingDb, organizationId, kind, now),
    );
  } catch (err) {
    return [err];
  }
}

/** Collect the DDE failures across orgs, log each with its org id (ids only, no PHI), then throw them together. */
function reportDdeFailures(
  deps: M23WorkerDeps,
  kind: "noe" | "notr",
  byOrg: readonly { organizationId: string; failures: readonly unknown[] }[],
): void {
  const all: unknown[] = [];
  for (const { organizationId, failures } of byOrg) {
    for (const err of failures) {
      all.push(err);
      // The message only: a database error can embed bound parameters, and the full set is already in the AggregateError.
      deps.logger?.error(
        { organizationId, kind, error: err instanceof Error ? err.message : String(err) },
        "dde watchdog failed",
      );
    }
  }
  if (all.length === 0) return;
  const orgs = [
    ...new Set(byOrg.filter((o) => o.failures.length > 0).map((o) => o.organizationId)),
  ];
  throw new AggregateError(
    all,
    `dde watchdog (${kind}) failed for ${all.length} notice(s)/org(s): ${orgs.join(", ")}`,
  );
}

/**
 * `noe.window-watch` (§4.8 cron, every 30 min): for each active org, walk the NOE rows whose 5-day window is
 * approaching and still un-acknowledged — emit `m23.noe.window_warning` at day 3 and, at day 5+1 (past target),
 * stamp `window_breached_at` (the fail-closed {@link NoticeWindowPort}) + emit `m23.noe.window_breached` and the
 * §4.9 system-locked alert. Pure day math + the candidate repo are real; the breach stamp is the one lazy seam.
 */
export async function runNoeWindowWatch(deps: M23WorkerDeps): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const asOf = medicareReceiptDay(now); // the Eastern (CMS) day, see daysToTarget
  const orgs = await activeOrgsOf(deps).listActiveOrgs();

  const ddeFailures: { organizationId: string; failures: readonly unknown[] }[] = [];
  for (const { organizationId } of orgs) {
    const issueObservations: MedicareNoticeIssueObservation[] = [];
    await withOrgContext(deps.db, { organizationId, userId: CONSUMER_USER_ID }, async (txAny) => {
      const tx = txAny as unknown as BillingDb;
      const noes = new NoeRepository(tx);
      const outbox = outboxOf(deps);
      const candidates = await noes.listWindowWatchCandidates(organizationId, asOf);
      for (const noe of candidates) {
        const days = daysToTarget(noe.windowTargetAt, now);
        const issue = noticeDeadlineIssueObservation({
          noticeType: "noe",
          noticeId: noe.id,
          sourceVersion: noe.version,
          daysToDeadline: days,
        });
        if (issue) issueObservations.push(issue);
        if (days < 0) {
          await noticeWindowOf(deps).recordBreach({
            tx,
            kind: "noe",
            noticeId: noe.id,
            expectedVersion: noe.version,
            breachedAt: now,
          });
          await outbox.publish(tx, {
            eventName: "m23.noe.window_breached",
            organizationId,
            aggregateKind: "noe",
            aggregateId: noe.id,
            payload: {
              noeId: noe.id,
              admissionId: noe.admissionId,
              breachedAt: now.toISOString(),
            },
          });
        } else if (days <= 2) {
          await outbox.publish(tx, {
            eventName: "m23.noe.window_warning",
            organizationId,
            aggregateKind: "noe",
            aggregateId: noe.id,
            payload: {
              noeId: noe.id,
              admissionId: noe.admissionId,
              daysIntoWindow: NOTICE_WINDOW_DAYS - days,
            },
          });
        }
      }
    });
    // ADR-0052: after (and apart from) the warnings / breach stamps above, so a failure here cannot undo them.
    const failures = await queueDdeWorkIsolated(deps, organizationId, "noe", now);
    if (deps.noticeIssueSync?.evaluateOrganization) {
      try {
        await deps.noticeIssueSync.evaluateOrganization(organizationId);
      } catch (error) {
        failures.push(error);
      }
    } else if (deps.noticeIssueSync && issueObservations.length) {
      try {
        await deps.noticeIssueSync.synchronize(organizationId, issueObservations);
      } catch (error) {
        failures.push(error);
      }
    }
    if (deps.noticeIssueSync) {
      try {
        await deps.noticeIssueSync.flushNotifications(organizationId);
      } catch (error) {
        failures.push(error);
      }
    }
    ddeFailures.push({ organizationId, failures });
  }
  reportDdeFailures(deps, "noe", ddeFailures);
}

/** `notr.window-watch` (§4.8 cron): the NOTR twin of {@link runNoeWindowWatch}. */
export async function runNotrWindowWatch(deps: M23WorkerDeps): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const asOf = medicareReceiptDay(now); // the Eastern (CMS) day, see daysToTarget
  const orgs = await activeOrgsOf(deps).listActiveOrgs();

  const ddeFailures: { organizationId: string; failures: readonly unknown[] }[] = [];
  for (const { organizationId } of orgs) {
    const issueObservations: MedicareNoticeIssueObservation[] = [];
    await withOrgContext(deps.db, { organizationId, userId: CONSUMER_USER_ID }, async (txAny) => {
      const tx = txAny as unknown as BillingDb;
      const notrs = new NotrRepository(tx);
      const outbox = outboxOf(deps);
      const candidates = await notrs.listWindowWatchCandidates(organizationId, asOf);
      for (const notr of candidates) {
        const days = daysToTarget(notr.windowTargetAt, now);
        const issue = noticeDeadlineIssueObservation({
          noticeType: "notr",
          noticeId: notr.id,
          sourceVersion: notr.version,
          daysToDeadline: days,
        });
        if (issue) issueObservations.push(issue);
        if (days < 0) {
          await noticeWindowOf(deps).recordBreach({
            tx,
            kind: "notr",
            noticeId: notr.id,
            expectedVersion: notr.version,
            breachedAt: now,
          });
          await outbox.publish(tx, {
            eventName: "m23.notr.window_breached",
            organizationId,
            aggregateKind: "notr",
            aggregateId: notr.id,
            payload: {
              notrId: notr.id,
              admissionId: notr.admissionId,
              breachedAt: now.toISOString(),
            },
          });
        } else if (days <= 2) {
          await outbox.publish(tx, {
            eventName: "m23.notr.window_warning",
            organizationId,
            aggregateKind: "notr",
            aggregateId: notr.id,
            payload: {
              notrId: notr.id,
              admissionId: notr.admissionId,
              daysIntoWindow: NOTICE_WINDOW_DAYS - days,
            },
          });
        }
      }
    });
    // ADR-0052: after (and apart from) the warnings / breach stamps above, so a failure here cannot undo them.
    const failures = await queueDdeWorkIsolated(deps, organizationId, "notr", now);
    if (deps.noticeIssueSync?.evaluateOrganization) {
      try {
        await deps.noticeIssueSync.evaluateOrganization(organizationId);
      } catch (error) {
        failures.push(error);
      }
    } else if (deps.noticeIssueSync && issueObservations.length) {
      try {
        await deps.noticeIssueSync.synchronize(organizationId, issueObservations);
      } catch (error) {
        failures.push(error);
      }
    }
    if (deps.noticeIssueSync) {
      try {
        await deps.noticeIssueSync.flushNotifications(organizationId);
      } catch (error) {
        failures.push(error);
      }
    }
    ddeFailures.push({ organizationId, failures });
  }
  reportDdeFailures(deps, "notr", ddeFailures);
}

/**
 * `eligibility.stale-watch` (§4.8 cron, daily 06:00 org TZ): for each active org, list `eligibility_check` rows
 * past `stale_at` and emit `m23.eligibility.expired` + the §4.9 alert per affected patient (the row is
 * append-only, so "marking stale" is the emitted signal, not a row mutation — the next refresh appends a fresh row).
 */
export async function runEligibilityStaleWatch(deps: M23WorkerDeps): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const orgs = await activeOrgsOf(deps).listActiveOrgs();

  for (const { organizationId } of orgs) {
    await withOrgContext(deps.db, { organizationId, userId: CONSUMER_USER_ID }, async (txAny) => {
      const tx = txAny as unknown as BillingDb;
      const checks = new EligibilityCheckRepository(tx);
      const outbox = outboxOf(deps);
      const stale = await checks.listStaleForOrg(organizationId, now);
      for (const check of stale) {
        // The table is append-only: an older stale row is superseded by a fresher check, and a patient
        // whose LATEST check is current is not expired — only the latest row decides (and it is unique
        // per patient, so no further de-duplication is needed).
        const latest = await checks.findLatestForPatient(organizationId, check.patientId);
        if (latest && latest.id !== check.id) continue;
        await outbox.publish(tx, {
          eventName: "m23.eligibility.expired",
          organizationId,
          aggregateKind: "patient",
          aggregateId: check.patientId,
          payload: {
            patientId: check.patientId,
            lastCheckedAt: check.checkedAt.toISOString(),
          },
        });
        await alertsOf(deps).dispatch({
          alertCode: "m23.eligibility.expired",
          severity: "warn",
          organizationId,
          payload: { patientId: check.patientId },
        });
      }
    });
  }
}

/**
 * `tenant-clearinghouse.baa-expiry-watch` (every 15 minutes): inspect only active tenant-owned configuration end-date metadata under
 * each active organization's ordinary RLS context. It does not open credentials or contact the vendor. The resolver remains the
 * independent enforcement gate; this scan only ensures idle accounts still receive their existing warning/expired notices.
 */
export async function runBaaExpiryWatch(
  deps: Pick<M23WorkerDeps, "db" | "activeOrgs" | "onBaaEnding" | "now">,
): Promise<void> {
  const today = medicareReceiptDay((deps.now ?? (() => new Date()))());
  const orgs = await activeOrgsOf(deps).listActiveOrgs();
  const C = schema.tenantClearinghouseConfig;

  for (const { organizationId } of orgs) {
    await withOrgContext(deps.db, { organizationId, userId: CONSUMER_USER_ID }, async (txAny) => {
      const tx = txAny as unknown as BillingDb;
      const rows = await tx
        .select({ expiresOn: C.baaExpiresOn })
        .from(C)
        .where(
          and(
            eq(C.status, "active"),
            inArray(C.vendor, ["stedi", "claimmd"]),
            isNotNull(C.baaExpiresOn),
          ),
        );
      for (const row of rows) {
        const expiresOn = row.expiresOn;
        if (expiresOn === null) continue;
        const daysLeft = baaDaysLeft(expiresOn, today);
        if (daysLeft === null || daysLeft > BAA_EXPIRY_WARN_DAYS) continue;
        deps.onBaaEnding?.({ organizationId, expiresOn, daysLeft });
      }
    });
  }
}

/** Per-jurisdiction breaker state (§4.8 mac-portal.health): `lastUpAt` is refreshed on EVERY up tick (not
 *  only at a transition), so the `lastSeenUpAt` fact the `.unavailable` payload carries is the actual last
 *  observed-up instant, not merely "since the current streak began." `downedAt` is the instant the CURRENT
 *  down streak began (set once, at the down transition; carried forward on subsequent still-down ticks so
 *  the eventual `.recovered` payload reports the true outage start rather than the last tick before it). */
export interface MacPortalBreakerState {
  readonly up: boolean;
  readonly lastUpAt: Date | null;
  readonly downedAt: Date | null;
}

/** Deterministic per-jurisdiction synthetic aggregate id — MAC jurisdictions have no uuid PK anywhere in
 *  the schema (`MacJurisdictionListPort.listJurisdictions()` returns a plain code like `"ngs-j6"`, and
 *  `outbox_event.aggregate_id` is a NOT NULL `uuid` column). Stable across ticks/restarts (the same
 *  jurisdiction code always hashes to the same id) and formatted as a valid v4/variant-8 uuid literal — the
 *  `LAG_PROBE_SINGLETON_AGGREGATE_ID` precedent (`33-reporting/jobs/m33-jobs.ts`) extended to a per-key
 *  derivation rather than one fixed literal, since MAC-portal health is per-jurisdiction, not a platform
 *  singleton like the replica-lag probe. */
function macPortalAggregateId(macJurisdiction: string): string {
  const hex = createHash("sha256").update(`m23.mac_portal:${macJurisdiction}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * `mac-portal.health` (§4.8 cron, every 5 min): per MAC jurisdiction probe the portal (HEAD via the bound
 * transport) and, on a state TRANSITION, emit `m23.mac_portal.unavailable` (down) or `m23.mac_portal.recovered`
 * (back up) to the outbox — the catalogued `declaredConsumers: ["m1"]` event M1's `system_status`-writing
 * platform consumer binds to — plus the §4.9 system-locked alert. A simple in-memory circuit-breaker holds
 * last-known state across ticks (the worker process is the breaker's home; a durable store is the follow-up).
 *
 * Platform-scoped (no org tx, no single tenant this event belongs to — `organizationId: null`). This goes
 * through the SAME `deps.outbox` (`bindCallerModule(txOutboxPublisher, "m23")`) every org-scoped `m23.*` emit
 * in this file already uses: a `null` organizationId does NOT need a `withPlatformContext`-opened tx the way
 * an ordinary platform-scoped READ does — `buildTxOutboxPublisher`'s persist step routes a null-org record
 * through the `report_writer_insert_platform_outbox_event` SECURITY DEFINER function (migration 0186),
 * EXECUTE-granted directly to `chartwarden_app` with no GUC precondition, so the plain `deps.db` handle (never
 * wrapped in `withOrgContext` here) is the correct tx to pass — the exact same shape M33's own platform-wide
 * `m33.lag.exceeded`/`.recovered` emits already use (`deps.outboxPublisher!.publish(db, {organizationId: null,
 * ...})`, `m33-jobs.ts`).
 */
export async function runMacPortalHealth(
  deps: M23WorkerDeps,
  breaker: Map<string, MacPortalBreakerState>,
): Promise<void> {
  const portal = macPortalOf(deps);
  const alerts = alertsOf(deps);
  const outbox = outboxOf(deps);
  const now = (deps.now ?? (() => new Date()))();
  const jurisdictions = await jurisdictionsOf(deps).listJurisdictions();

  for (const { macJurisdiction } of jurisdictions) {
    const up = await portal.probeHealth(macJurisdiction);
    const prev = breaker.get(macJurisdiction);

    if (prev === undefined) {
      // First probe for this jurisdiction this process lifetime: seed state, no transition to report.
      breaker.set(macJurisdiction, {
        up,
        lastUpAt: up ? now : null,
        downedAt: up ? null : now,
      });
      continue;
    }

    if (prev.up === up) {
      // No transition — still refresh `lastUpAt` on every up tick so it reflects the true last-observed-up
      // instant (not merely "since the streak began") the next time this jurisdiction goes down.
      if (up) breaker.set(macJurisdiction, { up: true, lastUpAt: now, downedAt: null });
      continue;
    }

    const aggregateId = macPortalAggregateId(macJurisdiction);
    if (up) {
      const downedAt = prev.downedAt ?? now; // prev.up === false guarantees this was set at the down transition
      await outbox.publish(deps.db, {
        eventName: "m23.mac_portal.recovered",
        organizationId: null,
        aggregateKind: "mac_jurisdiction",
        aggregateId,
        payload: {
          macJurisdiction,
          downedAt: downedAt.toISOString(),
          recoveredAt: now.toISOString(),
        },
      });
      breaker.set(macJurisdiction, { up: true, lastUpAt: now, downedAt: null });
    } else {
      await outbox.publish(deps.db, {
        eventName: "m23.mac_portal.unavailable",
        organizationId: null,
        aggregateKind: "mac_jurisdiction",
        aggregateId,
        payload: {
          macJurisdiction,
          lastSeenUpAt: prev.lastUpAt ? prev.lastUpAt.toISOString() : null,
          downedAt: now.toISOString(),
        },
      });
      breaker.set(macJurisdiction, { up: false, lastUpAt: prev.lastUpAt, downedAt: now });
    }
    await alerts.dispatch({
      alertCode: up ? "m23.mac_portal.recovered" : "m23.mac_portal.unavailable",
      severity: up ? "info" : "critical",
      organizationId: "", // platform-status event (no single tenant)
      payload: { macJurisdiction, up },
    });
  }
}

// ── live worker construction (the M27 m27-jobs.ts template) ────────────────────────────────────────────────

/**
 * ADR-0110 D7 — the queues that START new claims-billing work: a job for an org without the add-on is HELD (moved back
 * to delayed, no attempt spent, no DLQ), never failed. NOE / NOTR / transfer-notice submission, acknowledgment pulls,
 * validation and revalidation are deliberately absent (CMS deadlines; finish in-flight work).
 */
export const M23_CLAIMS_BILLING_GATED_QUEUES: ReadonlySet<string> = new Set([
  M23_QUEUES.claimSubmit,
  M23_QUEUES.claimSubmitRetry,
  M23_QUEUES.eligibilityRefresh,
]);

/**
 * Hold a gated queue's job for an org without the add-on — unless it submits a VOID claim (ADR-0110: voids stay
 * available), read from the stored claim under the job's org. A failed void lookup holds (fail closed).
 */
async function holdNewClaimsWork(
  deps: Pick<M23WorkerDeps, "db">,
  job: HoldableJob,
  token: string | undefined,
  queue: string,
  data: { readonly organizationId: string; readonly claimId?: unknown },
): Promise<void> {
  if (!M23_CLAIMS_BILLING_GATED_QUEUES.has(queue)) return;
  const { organizationId, claimId } = data;
  await holdUnlessClaimsBillingEntitled(job, token, organizationId, queue, {
    exempt:
      typeof claimId === "string"
        ? () => isVoidM23Claim(deps.db, organizationId, claimId)
        : undefined,
  });
}

/**
 * The queues whose jobs send a claim (or a Medicare transfer notice, 8xC / 8xD) through the org's own clearinghouse. Such a job for
 * an org whose clearinghouse is not live (nothing chosen yet, a draft / verified config, or `outside`) is HELD, not failed: the
 * tenant has not finished setup (or files elsewhere), and the work is fine. The transfer notice has no "filed outside" marker of its
 * own, so an `outside` org's stays held rather than parked. (`eligibility.refresh` is HETS, not the clearinghouse, so it is not
 * here; the NOE / NOTR queues are `M23_NOTICE_PARK_QUEUES`: they are held too, except that `outside` PARKS the notice.)
 */
export const M23_CLAIM_TRANSPORT_QUEUES: ReadonlySet<string> = new Set([
  M23_QUEUES.claimSubmit,
  M23_QUEUES.claimSubmitRetry,
  M23_QUEUES.transferNoticeSubmit,
]);

/** The queues whose held job may cost a CMS deadline: the NOE and NOTR queues and the transfer notice. Their hold alert is critical. */
const M23_DEADLINE_NOTICE_QUEUES: ReadonlySet<string> = new Set([
  ...M23_NOTICE_PARK_QUEUES.keys(),
  M23_QUEUES.transferNoticeSubmit,
]);

/**
 * Everything a worker asks BEFORE it opens the job's transaction: the claims-billing gate (ADR-0110 D7), then, for the claim,
 * transfer-notice and NOE / NOTR queues, whether the org's clearinghouse is live. Either answer holds the job (moved back to
 * delayed, no attempt spent, no DLQ) by throwing BullMQ's DelayedError. Returns undefined when the job may run, and `"parked"`
 * when it is DONE without running: a NOE / NOTR job of an org that bills outside ChartWarden (owner decision D4) parks the notice
 * for the tenant to file itself and transmits nothing; the caller completes the job.
 */
export async function holdBeforeRun(
  deps: Pick<
    M23WorkerDeps,
    | "db"
    | "transport"
    | "x12"
    | "macPortal"
    | "alerts"
    | "logger"
    | "claimMdPlatformResponseReconciliationReady"
    | "noticeRenderer"
  >,
  job: HoldableJob,
  token: string | undefined,
  queue: string,
  data: {
    readonly organizationId: string;
    readonly claimId?: unknown;
    readonly noeId?: unknown;
    readonly notrId?: unknown;
    readonly submissionId?: unknown;
  },
): Promise<"parked" | undefined> {
  await holdNewClaimsWork(deps, job, token, queue, data);
  const noticeKind = M23_NOTICE_PARK_QUEUES.get(queue);
  if (!noticeKind && !M23_CLAIM_TRANSPORT_QUEUES.has(queue)) return undefined;
  // A held NOE / NOTR / transfer notice may cost a CMS deadline (and shadow mode does not shield it): its alert is critical.
  const severity = M23_DEADLINE_NOTICE_QUEUES.has(queue) ? "critical" : "warn";
  let state: ClearinghouseState;
  try {
    state = await clearinghouseStateFor(deps, data.organizationId);
  } catch (err) {
    // CH-7: a stored credential that cannot be opened is that tenant's to re-enter, like a draft config: HOLD the job and say so
    // once (as a shared cron does for the org, reportClearinghouseUnresolved) instead of failing it into the retry / DLQ path.
    // Anything else (a database fault reading the config) still fails the job, loudly, for a retry.
    if (!isCredentialUnreadable(err)) throw err;
    return holdJobWhileUnbound({
      deps,
      job,
      token,
      queue,
      organizationId: data.organizationId,
      reason: err.code,
      severity,
    });
  }
  if (state.state === "bound") {
    const isNoticeSubmission =
      M23_NOTICE_PARK_QUEUES.has(queue) || queue === M23_QUEUES.transferNoticeSubmit;
    if (isNoticeSubmission) {
      const orgTransport = await transportForOrg(deps, data.organizationId);
      const vendor = orgTransport?.binding.vendor ?? null;
      if (vendor === null) {
        return holdJobWhileUnbound({
          deps,
          job,
          token,
          queue,
          organizationId: data.organizationId,
          reason: "M23_NOTICE_TRANSPORT_UNBOUND",
          severity,
        });
      }
      // A Claim.MD NOE can pass only through the exact task-owned offline capability, the current
      // tenant account, and its current persisted payer route. The queue payload supplies only the
      // NOE id; every authority fact is re-read under the application's organization context.
      let offlineNoeAllowed = false;
      if (
        vendor === "claimmd" &&
        noticeKind === "noe" &&
        orgTransport?.offlineExecution &&
        typeof data.noeId === "string"
      ) {
        try {
          const notice = await withOrgContext(
            deps.db,
            { organizationId: data.organizationId, userId: "" },
            (tx) => new NoeRepository(tx as BillingDb).findById(data.noeId as string),
          );
          if (notice && notice.organizationId === data.organizationId) {
            offlineNoeAllowed =
              (await authorizeOfflineClearinghouseTransaction(orgTransport, {
                organizationId: data.organizationId,
                providerEntityId: notice.providerEntityId,
                effectiveDate: notice.electionEffectiveDate,
                transaction: "noe",
              })) !== null;
          }
        } catch {
          offlineNoeAllowed = false;
        }
      }
      // Genuine Claim.MD/Stedi notice support remains unverified. Only an exact offline NOE
      // contract may pass this pre-run gate; NOTR and transfer notices stay held.
      if (vendor !== null && vendor !== "direct_mac" && !offlineNoeAllowed) {
        return holdJobWhileUnbound({
          deps,
          job,
          token,
          queue,
          organizationId: data.organizationId,
          reason: `M23_NOTICE_${vendor.toUpperCase()}_CAPABILITY_UNVERIFIED`,
          severity,
        });
      }
      // Direct MAC still requires its actual portal and legacy gateway capabilities; never fake them
      // or fall back to a tenant's unrelated clearinghouse account.
      if (vendor === "direct_mac" && (!deps.x12 || !deps.macPortal)) {
        return holdJobWhileUnbound({
          deps,
          job,
          token,
          queue,
          organizationId: data.organizationId,
          reason: "M23_NOTICE_DIRECT_MAC_GATEWAY_UNAVAILABLE",
          severity,
        });
      }
      // The repository has no verified gateway-server contract for artifact identity, remote
      // idempotency, or outcome lookup. A worker guaranteed to remain held must not unlock MBI or
      // render X12 merely to produce another artifact. Renderer binding is retained for explicitly
      // authorized internal render operations; it is not invoked as a side effect of this hold.
      const noticeRenderer = deps.noticeRenderer;
      if (vendor === "direct_mac" && !noticeRenderer) {
        return holdJobWhileUnbound({
          deps,
          job,
          token,
          queue,
          organizationId: data.organizationId,
          reason: "M23_NOTICE_AUTHORITATIVE_RENDERER_NOT_BOUND",
          severity,
        });
      }
      if (vendor === "direct_mac") {
        return holdJobWhileUnbound({
          deps,
          job,
          token,
          queue,
          organizationId: data.organizationId,
          reason: "M23_NOTICE_GATEWAY_ARTIFACT_CONTRACT_UNSUPPORTED",
          severity,
        });
      }
    }
    if (
      (queue === M23_QUEUES.claimSubmit || queue === M23_QUEUES.claimSubmitRetry) &&
      deps.claimMdPlatformResponseReconciliationReady !== true
    ) {
      const orgBinding = await transportForOrg(deps, data.organizationId);
      if (orgBinding && isPlatformClaimMdAccount(orgBinding.binding)) {
        return holdJobWhileUnbound({
          deps,
          job,
          token,
          queue,
          organizationId: data.organizationId,
          reason: "CLAIMMD_RESPONSE_RECONCILIATION_NOT_READY",
          severity: "critical",
        });
      }
    }
    return undefined;
  }
  if (noticeKind && state.reason === "outside") {
    await parkNoticeForExternalFiling(deps, {
      organizationId: data.organizationId,
      kind: noticeKind,
      noticeId: noticeIdOfJob(noticeKind, data),
      // Main's contract: a notice job always carries its attempt; one without it is malformed and fails loudly.
      submissionId: noticeSubmissionIdOfJob(noticeKind, data),
    });
    return "parked";
  }
  return holdJobWhileUnbound({
    deps,
    job,
    token,
    queue,
    organizationId: data.organizationId,
    reason: state.reason,
    severity,
  });
}

/**
 * The three §4.8 WORK queues that need no X12 / MAC-portal infrastructure: `eligibility.refresh`,
 * `validation-run` and `revalidate.consumer` (GAP-070). The composition root constructs them whenever a queue
 * connection exists — NOT behind the launch gateway, which only the submission workers need. Before this nothing
 * built a Worker for any of them (the registrar that did had no caller), so revalidation jobs piled up in the
 * queue and every validation/eligibility request was refused with 503.
 */
export function registerM23DomainWorkers(deps: M23WorkerDeps): Worker[] {
  const orgWorker = <D extends { organizationId: string }>(
    queue: string,
    concurrency: number,
    run: (tx: BillingDb, workerDeps: M23WorkerDeps, data: D) => Promise<void>,
  ): Worker =>
    new Worker(
      queue,
      async (job, token) => {
        const data = job.data as D;
        if (!data.organizationId) throw new Error(`M23 ${queue} organizationId missing`);
        // These three queues are never parked (only a NOE / NOTR queue is), but the verdict is honoured all the same.
        if ((await holdBeforeRun(deps, job, token, queue, data)) === "parked") return;
        await withOrgContext(
          deps.db,
          { organizationId: data.organizationId, userId: CONSUMER_USER_ID },
          (tx) => run(tx as unknown as BillingDb, deps, data),
        );
      },
      { connection: deps.connection, concurrency },
    );
  return [
    orgWorker<EligibilityRefreshJob>(
      M23_QUEUES.eligibilityRefresh,
      M23_QUEUE_PARAMS.eligibilityRefresh.concurrency,
      runEligibilityRefresh,
    ),
    orgWorker<ValidationRunJob>(
      M23_QUEUES.validationRun,
      M23_QUEUE_PARAMS.validationRun.concurrency,
      runValidationRun,
    ),
    orgWorker<RevalidateConsumerJob>(
      M23_QUEUES.revalidateConsumer,
      M23_QUEUE_PARAMS.revalidateConsumer.concurrency,
      runRevalidateConsumer,
    ),
  ];
}

/**
 * The per-org watchdog crons that need only the database, the outbox, the alert router and the active-org
 * enumerator (GAP-069): NOE window-watch, NOTR window-watch and eligibility stale-watch. Separate from the
 * ack-pull / portal-health crons (which need the MAC portal) so a deployment without the launch gateway still
 * watches its filing windows.
 */
export function registerM23WatchCronWorkers(deps: M23WorkerDeps): Worker[] {
  const cron = (queue: string, concurrency: number, run: () => Promise<void>): Worker =>
    new Worker(queue, async () => run(), {
      connection: deps.connection,
      concurrency,
      lockDuration: M23_CRON_LOCK_DURATION_MS,
    });
  return [
    cron(M23_CRON_QUEUES.noeWindowWatch, M23_QUEUE_PARAMS.noeWindowWatch.concurrency, () =>
      runNoeWindowWatch(deps),
    ),
    cron(M23_CRON_QUEUES.notrWindowWatch, M23_QUEUE_PARAMS.notrWindowWatch.concurrency, () =>
      runNotrWindowWatch(deps),
    ),
    cron(
      M23_CRON_QUEUES.eligibilityStaleWatch,
      M23_QUEUE_PARAMS.eligibilityStaleWatch.concurrency,
      () => runEligibilityStaleWatch(deps),
    ),
    cron(M23_CRON_QUEUES.baaExpiryWatch, M23_QUEUE_PARAMS.baaExpiryWatch.concurrency, () =>
      runBaaExpiryWatch(deps),
    ),
  ];
}

/** The MAC-portal health cron (needs the portal transport; the composition root builds it behind the launch gateway). */
export function registerM23PortalHealthWorker(deps: M23WorkerDeps): Worker[] {
  const portalBreaker = new Map<string, MacPortalBreakerState>();
  return [
    new Worker(
      M23_CRON_QUEUES.macPortalHealth,
      async () => runMacPortalHealth(deps, portalBreaker),
      {
        connection: deps.connection,
        concurrency: M23_QUEUE_PARAMS.macPortalHealth.concurrency,
        lockDuration: M23_CRON_LOCK_DURATION_MS,
      },
    ),
  ];
}

/**
 * #707: a deployment that names a clearinghouse vendor must hand the workers that binding. Building them without it
 * would quietly send through the legacy portal while the platform believes it is bound; refuse instead.
 */
export function assertTransportInjected(
  env: Readonly<Record<string, string | undefined>>,
  deps: Pick<M23WorkerDeps, "transport">,
): void {
  // Tenant clearinghouses: any organization may be bound at runtime, so there is no single vendor to compare. (The payer-id
  // env var below still matters to every claim; its absence is a loud per-claim payer gap and a boot warning, not a refusal.)
  if (hasPerOrgTransport(deps)) return;
  const vendor = parseClearinghouseVendor(
    env[CLEARINGHOUSE_VENDOR_ENV],
    env.NODE_ENV === "production",
  );
  if (vendor === null) return;
  if (deps.transport?.binding.vendor !== vendor) {
    throw new Error(
      `M23LaunchCapabilityIncomplete: ${CLEARINGHOUSE_VENDOR_ENV}=${vendor} but the workers were built without that clearinghouse binding`,
    );
  }
  // Claim.MD requires a provider/MAC/account/environment-scoped route. A global payer override cannot establish it.
  // Other transports retain their legacy global X12 payer configuration semantics.
  if (vendor === "claimmd") {
    if (env[CLEARINGHOUSE_PAYER_ID_ENV]?.trim()) {
      throw new Error(
        `M23LaunchCapabilityIncomplete: ${CLEARINGHOUSE_PAYER_ID_ENV} cannot authorize Claim.MD routing`,
      );
    }
    if (!env[CLAIMMD_M23_PAYER_ROUTES_ENV]?.trim()) {
      throw new Error(
        `M23LaunchCapabilityIncomplete: ${vendor} requires ${CLAIMMD_M23_PAYER_ROUTES_ENV}`,
      );
    }
  } else if (!env[CLEARINGHOUSE_PAYER_ID_ENV]?.trim()) {
    throw new Error(
      `M23LaunchCapabilityIncomplete: ${CLEARINGHOUSE_VENDOR_ENV}=${vendor} requires ${CLEARINGHOUSE_PAYER_ID_ENV} (the X12 payer id of an active M40 payer)`,
    );
  }
}

/** Common durable claim submission capability. X12/MAC ports are optional legacy fallbacks and are not required to register. */
export function registerM23ClaimSubmissionWorkers(
  deps: M23ClaimSubmissionWorkerDeps,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Worker[] {
  assertTransportInjected(env, deps);
  if ((activeTransport(deps) || hasPerOrgTransport(deps)) && !deps.claim837i) {
    throw new Error(
      "M23LaunchCapabilityIncomplete: a clearinghouse vendor is bound but the workers were built without the 837I loader ports (claim837i)",
    );
  }
  const submissionWorker = <D extends { organizationId: string }>(
    queue: string,
    concurrency: number,
    run: (tx: BillingDb, workerDeps: M23ClaimSubmissionWorkerDeps, data: D) => Promise<void>,
  ) =>
    new Worker(
      queue,
      async (job, token) => {
        const data = job.data as D;
        if (!data.organizationId) throw new Error(`M23 ${queue} organizationId missing`);
        if (
          queue === M23_QUEUES.claimSubmit &&
          typeof (data as unknown as ClaimSubmitJob).syntheticAuthorizationId === "string"
        ) {
          // Only a separate persisted synthetic grant can take this branch. It does not use orgTransport.
          return runSyntheticClaimSubmit(deps, data as unknown as ClaimSubmitJob, env);
        }
        if (
          queue === M23_QUEUES.claimSubmitRetry &&
          typeof (data as unknown as ClaimSubmitJob).syntheticAuthorizationId === "string"
        ) {
          throw new Error(
            "synthetic test transport cannot be used on the retry or live transport queue",
          );
        }
        // Before transport: billing entitlement and the org's active clearinghouse must permit the send.
        if ((await holdBeforeRun(deps, job, token, queue, data)) === "parked") return;
        return run(deps.db, deps, data);
      },
      { connection: deps.connection, concurrency },
    );
  return [
    submissionWorker(
      M23_QUEUES.claimSubmit,
      M23_QUEUE_PARAMS.claimSubmit.concurrency,
      runClaimSubmit,
    ),
    submissionWorker(
      M23_QUEUES.claimSubmitRetry,
      M23_QUEUE_PARAMS.claimSubmitRetry.concurrency,
      runClaimSubmitRetry,
    ),
  ];
}

/** Notice queue consumers are always registered; preflight holds unsupported vendors and missing MAC capabilities. */
export function registerM23NoticeSubmissionWorkers(deps: M23WorkerDeps): Worker[] {
  const orgWorker = <D extends { organizationId: string }>(
    queue: string,
    concurrency: number,
    run: (tx: BillingDb, workerDeps: M23WorkerDeps, data: D) => Promise<void>,
  ) =>
    new Worker(
      queue,
      async (job, token) => {
        const data = job.data as D;
        if (!data.organizationId) throw new Error(`M23 ${queue} organizationId missing`);
        if ((await holdBeforeRun(deps, job, token, queue, data)) === "parked") return;
        await withOrgContext(
          deps.db,
          {
            organizationId: data.organizationId,
            userId: CONSUMER_USER_ID,
          },
          (tx) => run(tx as unknown as BillingDb, deps, data),
        );
      },
      { connection: deps.connection, concurrency },
    );
  return [
    orgWorker(M23_QUEUES.noeSubmit, M23_QUEUE_PARAMS.noeSubmit.concurrency, runNoeSubmit),
    orgWorker(M23_QUEUES.notrSubmit, M23_QUEUE_PARAMS.notrSubmit.concurrency, runNotrSubmit),
    orgWorker(
      M23_QUEUES.transferNoticeSubmit,
      M23_QUEUE_PARAMS.transferNoticeSubmit.concurrency,
      runTransferNoticeSubmitJob,
    ),
  ];
}

/** Transport-native ack polling uses each clearinghouse's API and never requires raw X12 or a MAC portal. */
export function registerM23TransportAckWorkers(deps: M23WorkerDeps): Worker[] {
  if (!deps.transport || (!deps.transport.binding.vendor && !hasPerOrgTransport(deps))) {
    throw new Error(
      "M23TransportAckCapabilityIncomplete: no platform or organization transport is bound",
    );
  }
  const cron = (queue: string, run: () => Promise<void>) =>
    new Worker(queue, async () => run(), {
      connection: deps.connection,
      concurrency: 1,
      lockDuration: M23_CRON_LOCK_DURATION_MS,
    });
  return [
    cron(M23_CRON_QUEUES.ackPull999, () => runAckPull999(deps)),
    cron(M23_CRON_QUEUES.ackPull277ca, () => runAckPull277ca(deps)),
  ];
}

/** Raw-file acknowledgment polling is available only when the complete legacy X12/MAC gateway is present. */
export function registerM23LegacyAckWorkers(deps: M23WorkerDeps): Worker[] {
  if (!deps.x12 || !deps.macPortal || !deps.jurisdictions) {
    throw new Error(
      "M23MacAckCapabilityIncomplete: x12, macPortal, and jurisdictions are required",
    );
  }
  if (activeTransport(deps) || hasPerOrgTransport(deps)) {
    throw new Error("M23MacAckCapabilityIncomplete: transport-native ack workers own these queues");
  }
  const cron = (queue: string, run: () => Promise<void>) =>
    new Worker(queue, async () => run(), {
      connection: deps.connection,
      concurrency: 1,
      lockDuration: M23_CRON_LOCK_DURATION_MS,
    });
  return [
    cron(M23_CRON_QUEUES.ackPull999, () => runAckPull999(deps)),
    cron(M23_CRON_QUEUES.ackPull277ca, () => runAckPull277ca(deps)),
  ];
}

/** Backward-compatible composition helper for callers that intentionally build the full legacy launch slice. */
export function registerM23LaunchWorkers(
  deps: M23WorkerDeps,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Worker[] {
  if (!deps.x12 || !deps.macPortal || !deps.outbox || !deps.jurisdictions) {
    throw new Error(
      "M23LaunchCapabilityIncomplete: x12, macPortal, outbox, and jurisdictions are required",
    );
  }
  assertTransportInjected(env, deps);
  const ackWorkers =
    activeTransport(deps) || hasPerOrgTransport(deps)
      ? registerM23TransportAckWorkers(deps)
      : registerM23LegacyAckWorkers(deps);
  return [
    ...registerM23ClaimSubmissionWorkers(deps, env),
    ...registerM23NoticeSubmissionWorkers(deps),
    ...ackWorkers,
  ];
}

/**
 * Construct the §4.8 CRON workers (the per-MAC-jurisdiction ack pulls + portal health, and the per-org window /
 * stale watchdogs). The cron tick carries no payload — each processor reads its own ports (the org / jurisdiction
 * enumerators) and opens `withOrgContext` INSIDE itself (it fans across orgs). Concurrency 1 — a cron tick is a
 * singleton. Returns the workers; the caller owns `close()`. Mirrors `registerM23DomainWorkers`; nothing runs at import.
 */
export function registerM23CronWorkers(deps: M23WorkerDeps): Worker[] {
  const { connection } = deps;
  const cron = (queue: string, concurrency: number, run: () => Promise<void>): Worker =>
    new Worker(queue, async () => run(), {
      connection,
      concurrency,
      lockDuration: M23_CRON_LOCK_DURATION_MS,
    });

  return [
    cron(M23_CRON_QUEUES.ackPull999, M23_QUEUE_PARAMS.ackPull999.concurrency, () =>
      runAckPull999(deps),
    ),
    cron(M23_CRON_QUEUES.ackPull277ca, M23_QUEUE_PARAMS.ackPull277ca.concurrency, () =>
      runAckPull277ca(deps),
    ),
    ...registerM23WatchCronWorkers(deps),
    ...registerM23PortalHealthWorker(deps),
  ];
}

/**
 * Register the §4.8 repeatable cron schedules ({@link M23_JOB_SCHEDULES}) on their dedicated
 * {@link M23_CRON_QUEUES}. Returns the schedule `Queue`s so the composition root can `close()` them. Mirrors
 * `scheduleM27Jobs`: one `Queue` per cron, `add('scheduled', {}, { repeat: { pattern } })`. Each tick is consumed
 * by the matching `registerM23CronWorkers` worker. Nothing runs at import.
 */
export async function scheduleM23Jobs(connection: ConnectionOptions): Promise<Queue[]> {
  const schedules: readonly [
    M23CronQueueName,
    string,
    (typeof M23_QUEUE_PARAMS)[keyof typeof M23_QUEUE_PARAMS],
  ][] = [
    [M23_CRON_QUEUES.ackPull999, M23_JOB_SCHEDULES.ackPull999, M23_QUEUE_PARAMS.ackPull999],
    [M23_CRON_QUEUES.ackPull277ca, M23_JOB_SCHEDULES.ackPull277ca, M23_QUEUE_PARAMS.ackPull277ca],
    [
      M23_CRON_QUEUES.noeWindowWatch,
      M23_JOB_SCHEDULES.noeWindowWatch,
      M23_QUEUE_PARAMS.noeWindowWatch,
    ],
    [
      M23_CRON_QUEUES.notrWindowWatch,
      M23_JOB_SCHEDULES.notrWindowWatch,
      M23_QUEUE_PARAMS.notrWindowWatch,
    ],
    [
      M23_CRON_QUEUES.eligibilityStaleWatch,
      M23_JOB_SCHEDULES.eligibilityStaleWatch,
      M23_QUEUE_PARAMS.eligibilityStaleWatch,
    ],
    [
      M23_CRON_QUEUES.baaExpiryWatch,
      M23_JOB_SCHEDULES.baaExpiryWatch,
      M23_QUEUE_PARAMS.baaExpiryWatch,
    ],
    [
      M23_CRON_QUEUES.macPortalHealth,
      M23_JOB_SCHEDULES.macPortalHealth,
      M23_QUEUE_PARAMS.macPortalHealth,
    ],
  ];
  const queues: Queue[] = [];
  for (const [name, pattern, params] of schedules) {
    const queue = new Queue(name, { connection });
    await upsertRepeatingJob(
      queue,
      "scheduled",
      {},
      {
        repeat: { pattern },
        attempts: params.attempts,
        backoff: params.backoff,
        removeOnComplete: { count: 500 },
        removeOnFail: false,
      },
    );
    queues.push(queue);
  }
  return queues;
}

/** Schedule the watchdog crons (window-watch x2, eligibility stale-watch and tenant BAA expiry-watch). */
export async function scheduleM23WatchJobs(connection: ConnectionOptions): Promise<Queue[]> {
  const schedules: readonly [
    M23CronQueueName,
    string,
    (typeof M23_QUEUE_PARAMS)[keyof typeof M23_QUEUE_PARAMS],
  ][] = [
    [
      M23_CRON_QUEUES.noeWindowWatch,
      M23_JOB_SCHEDULES.noeWindowWatch,
      M23_QUEUE_PARAMS.noeWindowWatch,
    ],
    [
      M23_CRON_QUEUES.notrWindowWatch,
      M23_JOB_SCHEDULES.notrWindowWatch,
      M23_QUEUE_PARAMS.notrWindowWatch,
    ],
    [
      M23_CRON_QUEUES.eligibilityStaleWatch,
      M23_JOB_SCHEDULES.eligibilityStaleWatch,
      M23_QUEUE_PARAMS.eligibilityStaleWatch,
    ],
    [
      M23_CRON_QUEUES.baaExpiryWatch,
      M23_JOB_SCHEDULES.baaExpiryWatch,
      M23_QUEUE_PARAMS.baaExpiryWatch,
    ],
  ];
  return Promise.all(
    schedules.map(async ([name, pattern, params]) => {
      const queue = new Queue(name, { connection });
      await upsertRepeatingJob(
        queue,
        "scheduled",
        {},
        {
          repeat: { pattern },
          attempts: params.attempts,
          backoff: params.backoff,
          removeOnComplete: { count: 500 },
          removeOnFail: false,
        },
      );
      return queue;
    }),
  );
}

/** Schedule only the transport-native acknowledgment polls when no legacy gateway is configured. */
export async function scheduleM23TransportAckJobs(connection: ConnectionOptions): Promise<Queue[]> {
  const schedules: readonly [M23CronQueueName, string, M23QueueParam][] = [
    [M23_CRON_QUEUES.ackPull999, M23_JOB_SCHEDULES.ackPull999, M23_QUEUE_PARAMS.ackPull999],
    [M23_CRON_QUEUES.ackPull277ca, M23_JOB_SCHEDULES.ackPull277ca, M23_QUEUE_PARAMS.ackPull277ca],
  ];
  return Promise.all(
    schedules.map(async ([name, pattern, params]) => {
      const queue = new Queue(name, { connection });
      await upsertRepeatingJob(
        queue,
        "scheduled",
        {},
        {
          repeat: { pattern },
          attempts: params.attempts,
          backoff: params.backoff,
          removeOnComplete: { count: 500 },
          removeOnFail: false,
        },
      );
      return queue;
    }),
  );
}

/** Schedule only the launch acknowledgment reconciliation ticks. */
export async function scheduleM23LaunchJobs(connection: ConnectionOptions): Promise<Queue[]> {
  const schedules: readonly [
    M23CronQueueName,
    string,
    (typeof M23_QUEUE_PARAMS)[keyof typeof M23_QUEUE_PARAMS],
  ][] = [
    [M23_CRON_QUEUES.ackPull999, M23_JOB_SCHEDULES.ackPull999, M23_QUEUE_PARAMS.ackPull999],
    [M23_CRON_QUEUES.ackPull277ca, M23_JOB_SCHEDULES.ackPull277ca, M23_QUEUE_PARAMS.ackPull277ca],
  ];
  return Promise.all(
    schedules.map(async ([name, pattern, params]) => {
      const queue = new Queue(name, { connection });
      await upsertRepeatingJob(
        queue,
        "scheduled",
        {},
        {
          repeat: { pattern },
          attempts: params.attempts,
          backoff: params.backoff,
          removeOnComplete: { count: 500 },
          removeOnFail: false,
        },
      );
      return queue;
    }),
  );
}

/** Build the {@link M23WorkerDeps} from the composition-root primitives (the M27 `buildM27WorkerDeps` shape). */
export function buildM23WorkerDeps(deps: {
  connection: ConnectionOptions;
  db: BillingDb;
  now?: () => Date;
  outbox?: WorkerOutboxPort;
  alerts?: WorkerAlertPort;
  x12?: X12ClientPort;
  macPortal?: MacPortalPort;
  transport?: M23TransportDeps;
  claimMdResponseCaptureActive?: boolean;
  claimMdAckDispatcherActive?: boolean;
  claimMdPlatformResponseReconciliationReady?: boolean;
  claim837i?: Claim837iSubmitDeps;
  noticeRenderer?: MedicareNoticeRenderer;
  noticeDispatch?: MedicareNoticeDispatchStateMachine;
  renderClaim?: typeof renderClaimForTransport;
  syntheticClaim837i?: M23WorkerDeps["syntheticClaim837i"];
  syntheticClaimMdTestTransport?: M23WorkerDeps["syntheticClaimMdTestTransport"];
  hets?: HetsEligibilityPort;
  noticeWindow?: NoticeWindowPort;
  validationRunner?: ClaimValidationRunnerPort;
  revalidationTargets?: RevalidationTargetResolverPort;
  enqueue?: JobEnqueuePort;
  activeOrgs?: ActiveOrgListPort;
  onBaaEnding?: M23WorkerDeps["onBaaEnding"];
  jurisdictions?: MacJurisdictionListPort;
  ddeWatchdog?: DdeWatchdogPort;
  noticeIssueSync?: M23WorkerDeps["noticeIssueSync"];
  logger?: { error(fields: Record<string, unknown>, message: string): void };
}): M23WorkerDeps {
  return {
    connection: deps.connection,
    db: deps.db,
    now: deps.now ?? (() => new Date()),
    outbox: deps.outbox,
    alerts: deps.alerts,
    x12: deps.x12,
    macPortal: deps.macPortal,
    transport: deps.transport,
    claimMdResponseCaptureActive: deps.claimMdResponseCaptureActive,
    claimMdAckDispatcherActive: deps.claimMdAckDispatcherActive,
    claimMdPlatformResponseReconciliationReady: deps.claimMdPlatformResponseReconciliationReady,
    claim837i: deps.claim837i,
    noticeRenderer: deps.noticeRenderer,
    noticeDispatch: deps.noticeDispatch,
    renderClaim: deps.renderClaim,
    syntheticClaim837i: deps.syntheticClaim837i,
    syntheticClaimMdTestTransport: deps.syntheticClaimMdTestTransport,
    hets: deps.hets,
    noticeWindow: deps.noticeWindow,
    validationRunner: deps.validationRunner,
    revalidationTargets: deps.revalidationTargets,
    enqueue: deps.enqueue,
    activeOrgs: deps.activeOrgs,
    onBaaEnding: deps.onBaaEnding,
    jurisdictions: deps.jurisdictions,
    ddeWatchdog: deps.ddeWatchdog,
    noticeIssueSync: deps.noticeIssueSync,
    logger: deps.logger,
  };
}

// BOUND ONLY WHEN CONFIGURED (these throw only when a job runs, RULE 4):
//   • the HETS 270/271 seam (`deps.hets`) — bound by the composition root over `hets-eligibility.ts` when
//     `M23_HETS_TRANSPORT` is set (CORE MIME to CMS / a clearinghouse, or the dev/test sandbox) and M5's
//     `MbiUnlockReader` is registered. Unset, it stays unbound and the route-side gate refuses eligibility
//     checks (503), so no request is accepted that this worker cannot complete.
// STILL UNBOUND:
//   • the x12-837-client sidecar (`deps.x12`) + MAC-portal transport (`deps.macPortal`) outside the launch
//     gateway, and the MAC-jurisdiction enumerator beyond the single launch jurisdiction.
// BOUND in the composition root (apps/backend/src/index.ts): outbox, alerts (M36), activeOrgs (M23 platform job),
// noticeWindow, validationRunner, revalidationTargets and the validation-run/eligibility enqueue producer.
