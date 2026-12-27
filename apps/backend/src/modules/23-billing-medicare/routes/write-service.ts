// apps/backend/src/modules/23-billing-medicare/routes/write-service.ts — the M23 WRITE route-service
// CONTRACT (§4.1 mutating surface) + the per-command arg shapes + the cross-boundary PORTS the composition
// root binds at boot.
//
// Mirrors the M27 write-service.ts precedent: one interface the route handlers compose over, the command
// arg shapes, and the injected ports (the §4.10 transactional-outbox emitter, the §4.8 BullMQ producer, the
// M40 provider-CCN resolver, the M1 secret-cipher). The Drizzle backend (./write-service-drizzle)
// implements this. M23 carries NO PHI and NEVER the MBI digit (D13 / §3.6 / §8.7); money is INTEGER CENTS
// (D8). Every mutation emits its matching `m23.*` outbox event (events-by-m23.ts) in the SAME transaction
// (D2 outbox-only); the MAC-portal dispatch + the X12 generation are deferred to the §4.8 workers (the
// service emits the `*_requested` outbox row + records the submission attempt; the worker uploads and emits
// the terminal `submitted`/`accepted`/`rejected`).
import type { TypeOfBill, repositories } from "@chartwarden/billing";
import type { BillsOutsidePort } from "../services/external-notice-filing";
import type { PriorLiveEndedStayPort } from "../services/prior-election-closure";
import type { M23WriteActor } from "./actor";
import type { OnboardingDataChangeGuard } from "./onboarding-data-change";
import type {
  ClaimDetailView,
  ClaimSubmissionKind,
  MacCredentialView,
  NoeView,
  NoticeCorrectionView,
  NotrView,
  OverrideRole,
  RuleConfigView,
  ValidationOverrideView,
  ValidationSeverity,
} from "./read-service";

// ── injected ports (bound by the composition root at boot) ──────────────────────────────────────────────

/**
 * The §4.10 `m23.*` transactional-outbox emitter. `publish` writes the `outbox_event` row on the CALLER'S
 * tx so it commits in the same unit of work as the mutation; the dispatcher Value.Check's the payload
 * against the registered catalog schema (refuse-on-failure). Optional — best-effort until the dispatcher
 * binds (the M27 WriteOutboxPort precedent; the composition root passes `bindCallerModule("m23")`).
 */
export interface WriteOutboxPort {
  publish(
    tx: unknown,
    input: {
      readonly eventName: string;
      readonly payload: Record<string, unknown>;
      readonly organizationId: string;
      readonly aggregateKind: string;
      readonly aggregateId: string;
    },
  ): Promise<void>;
}

/**
 * The §4.8 BullMQ producer for the M23 worker queues (`claim.submit`, `noe.submit`, `notr.submit`,
 * `validation-run`, `eligibility.refresh`). `enqueue` is idempotency-keyed by `dedupeKey`. The default
 * Production must bind a worker capability before accepting one of these commands. The default port
 * refuses with 503 so a request cannot commit a queued submission that no worker can complete.
 */
export interface JobEnqueuePort {
  enqueue(
    queueName: string,
    dedupeKey: string,
    payload: Record<string, unknown>,
  ): Promise<{ readonly jobId: string }>;
}

/**
 * Resolves the 6-char CMS Certification Number for a ProviderEntity (M40 directory) — needed to derive the
 * D4 deterministic `claim_control_number`. M23 may not import M40's package, so this is a typed PORT the
 * composition root binds; the default deny-stub fails CLOSED (the M27 ProviderEntityPort precedent).
 */
export interface ProviderCcnPort {
  ccnForProviderEntity(
    tx: unknown,
    organizationId: string,
    providerEntityId: string,
  ): Promise<string>;
}

/** The row a MAC secret belongs to; bound into the cipher's AAD so a ciphertext cannot be moved to another row. */
export interface MacSecretContext {
  readonly providerEntityId: string;
  readonly macJurisdiction: string;
  /**
   * `mac_submitter_credential.id`: the row the secret is stored in, generated before the insert. The legacy format ignores it; the
   * ring format (`M23_SECRET_SEAL_SCHEME=ring`) binds it and refuses a context without one.
   */
  readonly rowId?: string;
}

/**
 * Encrypts a MAC-portal client secret under the per-tenant DEK (the M1 envelope-encryption helper) before it
 * is persisted to `mac_submitter_credential.client_secret_cipher`. The PLAINTEXT secret never enters the
 * repo; the service calls this port at the boundary. Fail-closed deny-stub default.
 */
export interface SecretCipherPort {
  encrypt(
    organizationId: string,
    plaintext: string,
    context: MacSecretContext,
  ): Promise<{ readonly cipher: string; readonly dekVersion: number }>;
}

/**
 * Records the §4.5 prominent M4 audit event for a validation override on the CALLER'S tx and returns its
 * `audit_event` id (persisted onto the NOT-NULL `validation_override.m4_audit_event_id`). M23 may not write
 * `audit_event` directly — it is a HELPER_ONLY_TABLE only `@chartwarden/audit` may insert into — so the
 * composition root binds this port over the `@chartwarden/audit` helper. Fail-closed deny-stub default (the
 * override route 503s until bound, never silently un-audited).
 */
export interface AuditEventPort {
  recordOverrideAudit(
    tx: unknown,
    input: {
      readonly organizationId: string;
      readonly actorMembershipId: string;
      readonly claimId: string;
      readonly validationRunId: string;
      readonly resultId: string;
      readonly ruleKey: string;
      readonly overrideRole: string;
      /** The acting user (the audit actor); the membership above is the billing-side identity. */
      readonly actorUserId: string;
      /** Request facts for the audit record; `correlationId` is also set as the transaction's `app.correlation_id`. */
      readonly correlationId: string;
      readonly requestId?: string;
      readonly sourceIp?: string;
      readonly userAgent?: string;
      /**
       * The compliance rationale (40-2000 chars, free text). It is persisted ONLY on `validation_override.reason`;
       * an implementation must NOT copy it into the audit event, an outbox payload or a log (record its length at most).
       */
      readonly reason: string;
    },
  ): Promise<{ readonly auditEventId: string }>;
}

/**
 * Do the face-to-face hold rules refuse this claim on M6's facts as they stand now? Read live at submit and
 * send: the validation run a READY claim rests on may predate a change.
 */
export type ClaimF2fHoldPort = (
  organizationId: string,
  claim: {
    readonly patientId: string;
    readonly admissionId: string;
    readonly serviceFrom: string;
    readonly serviceTo: string;
    readonly tob: TypeOfBill;
  },
  lines: readonly {
    readonly hcpcsCode: string | null;
    readonly revenueCode: string;
    readonly serviceDateFrom: string;
    readonly sourceFaceToFaceId: string | null;
  }[],
) => Promise<boolean>;

/** Deps the production M23 write service binds at boot (P3) — every cross-boundary edge is a port. */
export interface M23WriteServicePorts {
  /** The §4.10 `m23.*` transactional-outbox emitter (best-effort until the dispatcher binds). */
  readonly outbox?: WriteOutboxPort;
  /** The §4.8 BullMQ producer for the M23 worker queues (fail-closed 503 default). */
  readonly jobs?: JobEnqueuePort;
  /** M6's live face-to-face hold, checked at submit; no role overrides it. */
  readonly f2fHold?: ClaimF2fHoldPort;
  /** Resolves a ProviderEntity's CCN for control-number derivation (fail-closed default). */
  readonly providerCcn?: ProviderCcnPort;
  /** Encrypts the MAC-credential secret at the persistence boundary (fail-closed default). */
  readonly secretCipher?: SecretCipherPort;
  /** Records the prominent M4 override audit event + returns its id (fail-closed default). */
  readonly audit?: AuditEventPort;
  /**
   * The patient's latest earlier live-ended stay (an M6 fact). When bound, `submitNoe` refuses a readmission's NOE
   * while that stay has no NOTR / final claim filed (Claims Processing Manual ch. 11 §20.1.6). Absent in slices
   * that do not wire M6 — the check is then skipped.
   */
  readonly priorLiveEndedStay?: PriorLiveEndedStayPort;
  /**
   * Whether the organization bills outside ChartWarden (owner decision D4). When it does, `submitNoe` / `submitNotr` PARK the
   * notice for the tenant to file itself (nothing queued, sent or announced) and the tenant records the date it filed. Bound at
   * the composition root over `TenantClearinghouseReader`; absent = nobody bills outside. A read that throws fails closed (503).
   */
  readonly billsOutside?: BillsOutsidePort;
  /**
   * GAP-144 (spec #36) — the MAC sandbox probe behind `POST /billing/mac-credentials/:providerEntityId/test`.
   * Absent (no launch gateway configured) the route answers a typed 503 rather than a fabricated "ok".
   */
  readonly macSandbox?: MacSandboxProbePort;
  /**
   * Runs on the SAME transaction before a tenant-lane MAC credential save and returns its post-write finalizer. The guard holds the
   * shared go-live lock across the save; the finalizer revokes a pending attestation after the successful write. The operator lane's
   * `upsertMacCredentialOnTx` does NOT run it: that route voids on its own transaction.
   */
  readonly onOnboardingDataChanging?: OnboardingDataChangeGuard;
  /** Post-commit, best-effort wizard settle after a tenant MAC credential save. */
  readonly onMacCredentialChanged?: (organizationId: string) => Promise<void>;
  /** The post-commit settle failed; the credential remains committed and the failure is logged without credential data. */
  readonly logMacCredentialSettleError?: (
    cause: unknown,
    context: { readonly organizationId: string },
  ) => void;
  /** Injected clock (deterministic timestamps in tests). */
  readonly now?: () => Date;
}

/**
 * Probes a MAC jurisdiction's portal (the probe takes the jurisdiction only: it never reads or sends the credential). The shipped binding is the launch
 * gateway's portal health probe (`MacPortalPort.probeHealth`): it proves the MAC portal for that jurisdiction is
 * reachable from this deployment. It does NOT submit a synthetic test claim — the gateway contract has no
 * "test interchange" flag (ISA15=T) and no MAC sandbox credentials flow yet, so a credential's secret is first
 * exercised by the first real submission.
 */
export interface MacSandboxProbePort {
  probe(input: {
    readonly organizationId: string;
    readonly providerEntityId: string;
    readonly macJurisdiction: string;
  }): Promise<{ readonly ok: boolean; readonly detail: string }>;
}

/**
 * The outcome of the MAC portal check behind `POST /billing/mac-credentials/:providerEntityId/test` (PHI-free; the secret is never
 * involved). `ok` means the MAC portal for the jurisdiction answered. It does NOT validate the credential: the check sends no secret,
 * client id or submitter id, so the credential is first exercised by the first real submission. The names (`ok`, `lastSandboxTestAt`)
 * are the wire contract; the words must not promise more than the check does.
 */
export interface MacCredentialTestView {
  readonly providerEntityId: string;
  readonly macJurisdiction: string;
  readonly ok: boolean;
  readonly method: "portal_health_probe";
  readonly detail: string;
  readonly checkedAt: string;
  /** Present after the portal answered (the new `last_sandbox_test_at`, a portal-check time, not a credential-validity time); null when it did not. */
  readonly lastSandboxTestAt: string | null;
}

// ── accepted-view return shapes (async enqueue endpoints) ───────────────────────────────────────────────

export interface ValidationJobAcceptedView {
  readonly claimId: string;
  readonly validationRunId: string;
  readonly jobId: string;
}
export interface ClaimSubmissionAcceptedView {
  readonly submissionId: string;
  readonly jobId: string;
  readonly attemptIndex: number;
  readonly claimControlNumber: string;
  readonly externalPatientControlNumber: string;
}
export interface ClaimSubmissionRoutingBinding {
  readonly vendor: "claimmd" | "stedi";
  readonly accountReference: string;
  readonly mode: "test" | "production";
  readonly configId: string | null;
  readonly configVersion: number | null;
  readonly credentialFingerprint: string | null;
  readonly routeFingerprint: string;
}
export interface NoticeSubmissionAcceptedView {
  /** Null when the notice was parked (the organization bills outside ChartWarden): nothing was queued. */
  readonly submissionId: string | null;
  readonly jobId: string | null;
  readonly kind: Extract<ClaimSubmissionKind, "noe" | "notr">;
  /** `pending` when parked for the tenant to file with its biller; absent when ChartWarden queued the filing. */
  readonly externalFiling?: "pending";
}
export interface EligibilityCheckAcceptedView {
  readonly jobId: string;
  readonly patientId: string;
  readonly asOfServiceDate: string;
}

// ── command args ───────────────────────────────────────────────────────────────────────────────────────

/** One assembled claim line (the assembly orchestration derives these from clinical artifacts + HIPPS/SIA). */
export interface AssembledClaimLineInput {
  readonly lineNumber: number;
  /** UB-04 revenue code (the §3.3 `m23_claim_line_revenue_code` alphabet, e.g. `0651`). */
  readonly revenueCode: string;
  /** Q-code site-of-service (the `m23_claim_line_q_code` alphabet, e.g. `Q5001`). */
  readonly qCode: string;
  readonly levelOfCare:
    | "routine_home_care"
    | "continuous_home_care"
    | "inpatient_respite_care"
    | "general_inpatient_care";
  readonly hcpcsCode?: string;
  readonly serviceDateFrom: string;
  readonly serviceDateTo: string;
  readonly unitCount: number;
  readonly unitRateCents: number;
  readonly lineChargeCents: number;
  readonly levelOfCarePeriodId: string;
  readonly modifiers?: readonly string[];
  readonly icdPointerPositions?: readonly number[];
  readonly backingEncounterIds?: readonly string[];
}

export interface AssembleClaimArgs {
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly admissionId: string;
  readonly electionPeriodIdFrom: string;
  readonly electionPeriodIdTo: string;
  readonly patientPayerId: string;
  readonly tob: "811" | "812" | "813" | "814";
  readonly serviceFrom: string;
  readonly serviceTo: string;
  /** The MAC jurisdiction (the `mac_jurisdiction` alphabet, e.g. `ngs_j6`). */
  readonly macJurisdiction: string;
  readonly lines: readonly AssembledClaimLineInput[];
  /** Defaults to the sum of the lines' `lineChargeCents` when omitted. */
  readonly totalChargeCents?: number;
  /** Defaults to `totalChargeCents` when omitted (real HIPPS/SIA pricing is a follow-up). */
  readonly totalExpectedPaymentCents?: number;
}

export interface UpdateDraftClaimArgs {
  readonly expectedVersion: number;
  readonly lines: readonly AssembledClaimLineInput[];
  readonly totalChargeCents?: number;
  readonly totalExpectedPaymentCents?: number;
}

export interface ReplaceClaimArgs {
  /** The §3.3 ≥40-char replacement reason (CHECK-enforced; the service refuses a shorter reason). */
  readonly reason: string;
  readonly lines: readonly AssembledClaimLineInput[];
  readonly totalChargeCents?: number;
  readonly totalExpectedPaymentCents?: number;
}

export interface VoidClaimArgs {
  readonly reason: string;
  /** A void (TOB 818) usually carries no service lines; default empty. */
  readonly lines?: readonly AssembledClaimLineInput[];
}

export interface OverrideValidationResultArgs {
  readonly validationResultId: string;
  /** ≥40 chars (CHECK-enforced). */
  readonly reason: string;
  readonly overrideRole: OverrideRole;
}

export interface CreateRuleConfigArgs {
  readonly ruleKey: string;
  readonly isCustom?: boolean;
  readonly enabled?: boolean;
  readonly severity: ValidationSeverity;
  readonly overrideRoleRequired?: OverrideRole;
  readonly parameters?: Record<string, unknown>;
  readonly predicateDsl?: unknown;
  readonly setReason?: string;
  readonly ruleVersion?: number;
}

export interface UpdateRuleConfigArgs {
  readonly expectedVersion: number;
  readonly enabled?: boolean;
  readonly severity?: ValidationSeverity;
  readonly overrideRoleRequired?: OverrideRole;
  readonly parameters?: Record<string, unknown>;
  readonly predicateDsl?: unknown;
  readonly setReason?: string;
}

export interface DeleteRuleConfigArgs {
  readonly expectedVersion: number;
}

export interface CancelNoeArgs {
  /** The §2.2 guard fact: the upstream m6 election was reversed (else the cancel is refused, GUARD_FAILED). */
  readonly electionReversed: boolean;
}
export interface CancelNotrArgs {
  /** The §2.2 guard fact: the terminating m6 event was reversed (else the cancel is refused). */
  readonly terminatingEventReversed: boolean;
}
/** The date (`YYYY-MM-DD`) an organization that bills outside ChartWarden filed its NOE / NOTR itself. No free text. */
export interface RecordExternalFilingArgs {
  readonly filedOn: string;
}

/**
 * File a corrected NOE / NOTR for a rejected one (ch. 11 §20.1.1 / §20.1.2): the biller's reason (20–2000 chars)
 * and, optionally, the corrected notice date — NOE: the admission (election effective) date; NOTR: the effective
 * end (discharge / revocation) date. Everything else is copied from the rejected notice.
 */
export interface CorrectNoticeArgs {
  readonly reason: string;
  readonly correctedDate?: string | null;
}

export interface CheckEligibilityArgs {
  readonly patientId: string;
  readonly providerEntityId: string;
  readonly asOfServiceDate: string;
}

export interface UpsertMacCredentialArgs {
  readonly providerEntityId: string;
  readonly macJurisdiction: string;
  readonly submitterId: string;
  readonly tradingPartnerId: string;
  readonly clientId: string;
  /** Write-only plaintext; encrypted via {@link SecretCipherPort} before it reaches the repo (§3.6). */
  readonly clientSecret: string;
  readonly baaRecordRef?: string;
  readonly credentialExpiresAt?: string;
  /** Required on an update of an existing credential (§2.5 If-Match); absent on first create. */
  readonly expectedVersion?: number;
}

// ── the write service ─────────────────────────────────────────────────────────────────────────────────

/**
 * The M23 WRITE route-service contract — every mutating route in §4.1. Each method takes the server-
 * assembled {@link M23WriteActor}; the Drizzle backend opens one `withOrgContext` tx per call (RLS-scoped to
 * `app.org_id`), drives the pure @chartwarden/billing machines for the state transitions, enforces §2.5 version
 * checks (409 STALE_VERSION), and emits the matching `m23.*` outbox event in the same tx. The §6/§D14
 * step-up gate (claim submit/replace/void, validation override, MAC-credential admin) is re-checked here at
 * dispatch in addition to the route guard. `claim_line` is INTERNAL-WRITE-ONLY — only `assembleClaim` /
 * `updateDraftClaim` (re-assembly) / `replaceClaim` / `voidClaim` write lines; there is no line route.
 */
export interface M23WriteRouteService {
  // ── claim assembly + lifecycle ──
  assembleClaim(actor: M23WriteActor, args: AssembleClaimArgs): Promise<ClaimDetailView>;
  updateDraftClaim(
    actor: M23WriteActor,
    claimId: string,
    args: UpdateDraftClaimArgs,
  ): Promise<ClaimDetailView>;
  deleteDraftClaim(actor: M23WriteActor, claimId: string): Promise<void>;
  validateClaim(actor: M23WriteActor, claimId: string): Promise<ValidationJobAcceptedView>;
  submitClaim(
    actor: M23WriteActor,
    claimId: string,
    route: {
      readonly expectedVersion: number;
      readonly expectedRouteFingerprint?: string;
      readonly reviewedSourceFingerprint: string;
      readonly routingBinding?: ClaimSubmissionRoutingBinding;
    },
  ): Promise<ClaimSubmissionAcceptedView>;
  replaceClaim(
    actor: M23WriteActor,
    claimId: string,
    args: ReplaceClaimArgs,
  ): Promise<ClaimDetailView>;
  voidClaim(actor: M23WriteActor, claimId: string, args: VoidClaimArgs): Promise<ClaimDetailView>;

  // ── validation override ──
  overrideValidationResult(
    actor: M23WriteActor,
    claimId: string,
    args: OverrideValidationResultArgs,
  ): Promise<ValidationOverrideView>;

  // ── rule-config CRUD (tenant overlay; D5 platform-floor protected) ──
  createRuleConfig(actor: M23WriteActor, args: CreateRuleConfigArgs): Promise<RuleConfigView>;
  updateRuleConfig(
    actor: M23WriteActor,
    ruleConfigId: string,
    args: UpdateRuleConfigArgs,
  ): Promise<RuleConfigView>;
  deleteRuleConfig(
    actor: M23WriteActor,
    ruleConfigId: string,
    args: DeleteRuleConfigArgs,
  ): Promise<void>;

  // ── NOE / NOTR fast path ──
  submitNoe(actor: M23WriteActor, noeId: string): Promise<NoticeSubmissionAcceptedView>;
  cancelNoe(actor: M23WriteActor, noeId: string, args: CancelNoeArgs): Promise<NoeView>;
  submitNotr(actor: M23WriteActor, notrId: string): Promise<NoticeSubmissionAcceptedView>;
  cancelNotr(actor: M23WriteActor, notrId: string, args: CancelNotrArgs): Promise<NotrView>;
  /**
   * An organization that bills outside ChartWarden records the date it filed the NOE / NOTR itself (owner decision D4):
   * idempotent for the same date, 409 for a different one. Nothing is transmitted.
   */
  recordNoeExternalFiling(
    actor: M23WriteActor,
    noeId: string,
    args: RecordExternalFilingArgs,
  ): Promise<NoeView>;
  recordNotrExternalFiling(
    actor: M23WriteActor,
    notrId: string,
    args: RecordExternalFilingArgs,
  ): Promise<NotrView>;
  /** Draft the corrected NOE for a rejected one (idempotent: replays the correction in progress). */
  correctNoe(
    actor: M23WriteActor,
    noeId: string,
    args: CorrectNoticeArgs,
  ): Promise<NoticeCorrectionView<NoeView>>;
  /** Draft the corrected NOTR for a rejected one (idempotent: replays the correction in progress). */
  correctNotr(
    actor: M23WriteActor,
    notrId: string,
    args: CorrectNoticeArgs,
  ): Promise<NoticeCorrectionView<NotrView>>;

  // ── eligibility ──
  checkEligibility(
    actor: M23WriteActor,
    args: CheckEligibilityArgs,
  ): Promise<EligibilityCheckAcceptedView>;

  // (sequestration policy writes moved to `SequestrationPolicyRouteService`, F-212)

  // ── MAC credentials (step-up; secret encrypted at the boundary) ──
  upsertMacCredential(
    actor: M23WriteActor,
    args: UpsertMacCredentialArgs,
  ): Promise<MacCredentialView>;
  /**
   * The same upsert on the CALLER'S transaction (`tx` is already scoped to `actor.organizationId`). The platform
   * onboarding route (M34) uses it so the write, its tenant-status check and its audit row commit together.
   */
  upsertMacCredentialOnTx(
    tx: repositories.BillingDb,
    actor: M23WriteActor,
    args: UpsertMacCredentialArgs,
  ): Promise<MacCredentialView>;
  /**
   * GAP-144 (spec #36) — check that the MAC portal for a PE's credential's jurisdiction answers; stamps `last_sandbox_test_at` when it
   * does. It does NOT validate the credential (nothing of it is sent).
   */
  testMacCredential(actor: M23WriteActor, providerEntityId: string): Promise<MacCredentialTestView>;
}
