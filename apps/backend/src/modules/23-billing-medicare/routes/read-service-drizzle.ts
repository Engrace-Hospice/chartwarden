import {
  type ArAgingDto,
  type CursorPage,
  type MetricsBucket,
  canonicalRemediation,
  canonicalRuleKey,
  claimStateCodec,
  repositories,
  siaViewOf,
  storedRuleKeySpellings,
} from "@chartwarden/billing";
// apps/backend/src/modules/23-billing-medicare/routes/read-service-drizzle.ts — the Drizzle-backed
// M23ReadRouteService (§4.1 GET surface: claim list/detail/lines/state-history/submissions/acks,
// validation runs, NOE/NOTR list/detail, eligibility, rule-config, sequestration policy, MAC credentials,
// AR/metrics).
//
// Implements the {@link M23ReadRouteService} the route plugins compose over, but every read opens ONE
// `withOrgContext(db, {organizationId, userId}, tx => …)` transaction (the M1 @chartwarden/tenancy helper) so
// Postgres RLS scopes every statement to `app.org_id` — keeping tenant scoping in one home. Inside the tx
// it reads through the @chartwarden/billing data-port REPOSITORIES (each takes the `tx` handle) and projects
// rows to the deliberately-narrowed read DTOs. Mirrors the M27 routes/read-service-drizzle.ts precedent (one
// `read(actor, fn)` helper, one builder returning the service, DTO mappers above it). M23 carries NO PHI and
// NEVER the MBI digit (D13 / §3.6 / §8.7); money is INTEGER CENTS (D8).
//
// IMPORT BOUNDARY: the `@chartwarden/db` runtime root barrel remains forbidden in this route adapter;
// the `@chartwarden/db/schema` leaf (a FOUNDATION_HELPER) supplies the table objects the AR/metrics
// aggregations need, and `withOrgContext` comes from the always-importable `@chartwarden/tenancy` foundation.
// `BillingDb` (the repo handle) is `NodePgDatabase<typeof schema>`, reconstructed in the package — a tx
// handle is assignable to it, so the repos + the local aggregation queries share the same `tx`.
import * as schema from "@chartwarden/db/schema";
import { decodeKeysetCursor, encodeCursor } from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import { NotFoundError } from "@chartwarden/types";
import { and, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import {
  type ClaimAttentionView,
  type ClaimStayEndFactsPort,
  claimAttention,
} from "../services/claim-attention";
import { type PriorStayFact, resolveRhcCarryOver } from "../services/rhc-carry-over";
import type { M23ReadActor } from "./actor";
import { projectHospicePeriods } from "./hospice-periods";
import { mapNoe, mapNotr } from "./notice-views";
import type {
  ClaimAcknowledgmentView,
  ClaimAssemblyPatientView,
  ClaimAssemblyPayerCoverageView,
  ClaimDetailView,
  ClaimLineView,
  ClaimListFilter,
  ClaimStateHistoryView,
  ClaimSubmissionView,
  ClaimSummaryView,
  ClaimValidationOverviewView,
  EligibilityCheckView,
  InDoubtSubmissionFilter,
  InDoubtSubmissionView,
  M23ReadRouteService,
  MacCredentialView,
  MetricsFilter,
  NoeListFilter,
  NoeProtectedTransportEvidenceView,
  NoeView,
  NoticeAttemptSummaryView,
  NotrListFilter,
  NotrView,
  RuleConfigListFilter,
  RuleConfigView,
  ValidationOverrideAuditView,
  ValidationOverrideView,
  ValidationResultView,
  ValidationRunDetailView,
  ValidationRunOutcome,
  ValidationRunView,
} from "./read-service";
import { claimDischargeCodesView, perDiemClassPricingView } from "./read-service";

type BillingDb = repositories.BillingDb;

/**
 * Composition deps the Drizzle read backend binds at boot. Intentionally minimal — every read scopes itself
 * through `withOrgContext`. The clock defaults so the boot wiring can omit it in dev.
 */
export interface M23ReadServicePorts {
  readonly now?: () => Date;
  /**
   * M6's batched stay-end facts (`claimStayEndFactsForOrg`), bound at the composition root. When absent the claim
   * reads carry no `attention` block and an `attention` list filter returns an empty page.
   */
  readonly stayEndFacts?: ClaimStayEndFactsPort;
  /**
   * Whether this deployment has a HETS transport bound (`M23_HETS_TRANSPORT`). Only shapes the
   * hospice-periods `status` when no resolved check is on file (`hets_not_configured` vs `no_check_on_file`).
   */
  readonly hetsConfigured?: boolean;
  /**
   * M6's earlier stays for a patient (`priorEpisodesForOrg`), bound at the composition root: the hospice-periods
   * read merges them with the HETS history into the RHC carry-over for a requested election date. When absent
   * the carry-over counts the HETS history alone.
   */
  readonly priorStays?: PriorStaysPort;
}

/** M6 — a patient's earlier (ended) stays with us, org-explicit. */
export interface PriorStaysPort {
  forPatient(organizationId: string, patientId: string): Promise<readonly PriorStayFact[]>;
}

/** The most claims one `attention`-filtered list request scans (M6 facts are live, so it cannot be SQL). */
export const ATTENTION_SCAN_MAX_CLAIMS = 1000;

// ── small projection helpers ───────────────────────────────────────────────────────────────────────────

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const isoReq = (d: Date): string => d.toISOString();
const json = (v: unknown): Readonly<Record<string, unknown>> =>
  (v && typeof v === "object" ? v : {}) as Readonly<Record<string, unknown>>;
const strArr = (v: unknown): readonly string[] => (Array.isArray(v) ? (v as string[]) : []);
const numArr = (v: unknown): readonly number[] => (Array.isArray(v) ? (v as number[]) : []);

function mapClaimSummary(row: repositories.ClaimRecord): ClaimSummaryView {
  return {
    claimId: row.id,
    organizationId: row.organizationId,
    providerEntityId: row.providerEntityId,
    patientId: row.patientId,
    admissionId: row.admissionId,
    tob: row.tob,
    state: row.state,
    serviceFrom: row.serviceFrom,
    serviceTo: row.serviceTo,
    claimControlNumber: row.claimControlNumber,
    payerClaimControlNumber: row.payerClaimControlNumber ?? null,
    macJurisdiction: row.macJurisdiction,
    totalChargeCents: row.totalChargeCents,
    totalExpectedPaymentCents: row.totalExpectedPaymentCents,
    version: row.version,
  };
}

function mapValidationRun(row: schema.ValidationRun): ValidationRunView {
  return {
    validationRunId: row.id,
    claimId: row.claimId,
    trigger: row.trigger,
    outcome: row.outcome,
    rulesExecuted: row.rulesExecuted,
    rulesPassed: row.rulesPassed,
    rulesFailed: row.rulesFailed,
    rulesWarn: row.rulesWarn,
    rulesInfo: row.rulesInfo,
    startedAt: isoReq(row.startedAt),
    completedAt: isoReq(row.completedAt),
    durationMs: row.durationMs,
    initiatedByMembershipId: row.initiatedByMembershipId ?? null,
  };
}

const OVERRIDE_AUDIT_PAGE_DEFAULT = 50;
const OVERRIDE_AUDIT_PAGE_MAX = 200;

function mapOverride(row: schema.ValidationOverride): ValidationOverrideView {
  return {
    overrideId: row.id,
    resultId: row.resultId,
    overrideMembershipId: row.overrideMembershipId,
    overrideRoleApplied: row.overrideRoleApplied,
    reason: row.reason,
    appliedAt: isoReq(row.appliedAt),
  };
}

function mapEligibility(row: repositories.EligibilityCheckRecord): EligibilityCheckView {
  return {
    checkId: row.id,
    providerEntityId: row.providerEntityId,
    patientId: row.patientId,
    asOfServiceDate: row.asOfServiceDate,
    outcome: row.outcome,
    parsedPayload: json(row.parsedPayload),
    checkedAt: isoReq(row.checkedAt),
    staleAt: isoReq(row.staleAt),
  };
}

function mapRuleConfig(row: schema.ValidationRuleConfig): RuleConfigView {
  return {
    ruleConfigId: row.id,
    organizationId: row.organizationId,
    ruleKey: canonicalRuleKey(row.ruleKey),
    ruleVersion: row.ruleVersion,
    isCustom: row.isCustom,
    enabled: row.enabled,
    severity: row.severity,
    overrideRoleRequired: row.overrideRoleRequired ?? null,
    parameters: json(row.parameters),
    regulatoryRequiredSnapshot: row.regulatoryRequiredSnapshot,
    predicateDsl: row.predicateDsl ?? null,
    setByMembershipId: row.setByMembershipId,
    setReason: row.setReason ?? null,
    version: row.version,
    createdAt: isoReq(row.createdAt),
    updatedAt: isoReq(row.updatedAt),
  };
}

function mapMacCredential(row: repositories.MacSubmitterCredentialSafeRecord): MacCredentialView {
  return {
    credentialId: row.id,
    organizationId: row.organizationId,
    providerEntityId: row.providerEntityId,
    macJurisdiction: row.macJurisdiction,
    submitterId: row.submitterId,
    tradingPartnerId: row.tradingPartnerId,
    clientId: row.clientId,
    // `client_secret_cipher` is NOT NULL on every persisted credential and is dropped by the safe
    // projection, so the secret-is-set flag is true without ever reading the cipher itself (§3.6).
    hasSecret: true,
    baaRecordRef: row.baaRecordRef ?? null,
    credentialExpiresAt: iso(row.credentialExpiresAt),
    lastSandboxTestAt: iso(row.lastSandboxTestAt),
    version: row.version,
    createdAt: isoReq(row.createdAt),
    updatedAt: isoReq(row.updatedAt),
  };
}

function mapSubmission(row: schema.ClaimSubmission): ClaimSubmissionView {
  return {
    submissionId: row.id,
    providerEntityId: row.providerEntityId,
    kind: row.kind,
    claimId: row.claimId ?? null,
    noeId: row.noeId ?? null,
    notrId: row.notrId ?? null,
    transferNoticeId: row.transferNoticeId ?? null,
    claimControlNumber: row.claimControlNumber,
    externalPatientControlNumber: row.externalPatientControlNumber ?? null,
    attemptIndex: row.attemptIndex,
    outcome: row.outcome,
    dispatchState: row.dispatchState as ClaimSubmissionView["dispatchState"],
    dispatchReasonCode: row.dispatchReasonCode ?? null,
    outcomeReason: row.outcomeReason ?? null,
    generatedFileUri: row.generatedFileUri ?? null,
    submittedAt: iso(row.submittedAt),
    createdAt: isoReq(row.createdAt),
  };
}

function mapAck(row: schema.ClaimAcknowledgment): ClaimAcknowledgmentView {
  const parsedPayload = json(row.parsedPayload);
  const raw =
    typeof parsedPayload === "object" && parsedPayload !== null && !Array.isArray(parsedPayload)
      ? (parsedPayload as Record<string, unknown>)
      : null;
  const provenance = raw?.syntheticProvenance;
  const offlineSimulation =
    typeof provenance === "object" &&
    provenance !== null &&
    !Array.isArray(provenance) &&
    (provenance as Record<string, unknown>).source === "offline_uat_contract";
  const safePayload = raw
    ? Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "syntheticProvenance"))
    : parsedPayload;
  return {
    acknowledgmentId: row.id,
    submissionId: row.submissionId,
    claimId: row.claimId ?? null,
    kind: row.kind,
    macJurisdiction: row.macJurisdiction,
    ackReceivedAt: isoReq(row.ackReceivedAt),
    parsedAt: isoReq(row.parsedAt),
    outcomeStatus: row.outcomeStatus,
    parsedPayload: safePayload as ClaimAcknowledgmentView["parsedPayload"],
    offlineSimulation,
    createdAt: isoReq(row.createdAt),
  };
}

function mapStateHistory(row: repositories.ClaimStateHistoryRecord): ClaimStateHistoryView {
  return {
    historyId: row.id,
    claimId: row.claimId,
    fromState: row.fromState,
    toState: row.toState,
    at: isoReq(row.at),
    actorMembershipId: row.actorMembershipId ?? null,
    actorKind: row.actorKind,
    reason: row.reason ?? null,
    validationRunId: row.validationRunId ?? null,
    submissionId: row.submissionId ?? null,
    acknowledgmentId: row.acknowledgmentId ?? null,
    remittanceAdviceId: row.remittanceAdviceId ?? null,
  };
}

function mapLine(row: repositories.ClaimLineRecord): ClaimLineView {
  return {
    claimLineId: row.id,
    claimId: row.claimId,
    lineNumber: row.lineNumber,
    revenueCode: row.revenueCode,
    qCode: row.qCode,
    levelOfCare: row.levelOfCare,
    hcpcsCode: row.hcpcsCode ?? null,
    serviceDateFrom: row.serviceDateFrom,
    serviceDateTo: row.serviceDateTo,
    unitCount: row.unitCount,
    unitRateCents: row.unitRateCents,
    lineChargeCents: row.lineChargeCents,
    levelOfCarePeriodId: row.levelOfCarePeriodId,
    modifiers: strArr(row.modifiers),
    icdPointerPositions: numArr(row.icdPointerPositions),
    backingEncounterIds: strArr(row.backingEncounterIds),
  };
}

// ── the builder ──────────────────────────────────────────────────────────────────────────────────────

/** The AR-aging states (a claim with an outstanding receivable: dispatched but not yet paid/closed). */
const AR_OPEN_DB_STATES = ["SUBMITTED", "ACK_PENDING", "ACK_ACCEPTED", "ACK_PARTIAL"] as const;
const FINAL_CLAIM_DB_STATES = [
  "SUBMITTED",
  "ACK_PENDING",
  "ACK_ACCEPTED",
  "ACK_PARTIAL",
  "PAID",
  "PARTIAL_PAID",
  "DENIED",
] as const;
// Only the hospice discharge final bill (TOB 814) is evidence for the discharge-alive NOTR exception.
// An initial 811 on the same admission must never suppress a NOTR deadline.
const FINAL_CLAIM_TOBS = ["814"] as const;

async function loadNoticeAttempts(
  tx: BillingDb,
  organizationId: string,
  submissionIds: readonly (string | null | undefined)[],
): Promise<Map<string, NoticeAttemptSummaryView>> {
  const ids = [...new Set(submissionIds.filter((id): id is string => typeof id === "string"))];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      id: schema.claimSubmission.id,
      attemptIndex: schema.claimSubmission.attemptIndex,
      outcome: schema.claimSubmission.outcome,
      dispatchState: schema.claimSubmission.dispatchState,
      dispatchStartedAt: schema.claimSubmission.dispatchStartedAt,
      submittedAt: schema.claimSubmission.submittedAt,
      createdAt: schema.claimSubmission.createdAt,
    })
    .from(schema.claimSubmission)
    .where(
      and(
        eq(schema.claimSubmission.organizationId, organizationId),
        inArray(schema.claimSubmission.id, ids),
      ),
    );
  const state = (value: string): NoticeAttemptSummaryView["dispatchState"] | null => {
    if (value === "pending" || value === "sending" || value === "in_doubt" || value === "finished")
      return value;
    return null;
  };
  return new Map(
    rows.flatMap((row) => {
      const dispatchState = state(row.dispatchState);
      if (!dispatchState) return [];
      return [
        [
          row.id,
          {
            submissionId: row.id,
            attemptIndex: row.attemptIndex,
            outcome: row.outcome,
            dispatchState,
            dispatchStartedAt: row.dispatchStartedAt?.toISOString() ?? null,
            submittedAt: row.submittedAt?.toISOString() ?? null,
            createdAt: row.createdAt.toISOString(),
          },
        ] as const,
      ];
    }),
  );
}

async function finalClaimAdmissionIds(
  tx: BillingDb,
  rows: readonly repositories.NotrRecord[],
): Promise<Set<string>> {
  const candidates = rows.filter((row) => row.triggerKind === "discharge");
  const first = candidates[0];
  if (!first) return new Set();
  const result = await tx
    .select({ admissionId: schema.claim.admissionId })
    .from(schema.claim)
    .where(
      and(
        eq(schema.claim.organizationId, first.organizationId),
        inArray(schema.claim.tob, [...FINAL_CLAIM_TOBS]),
        inArray(schema.claim.state, [...FINAL_CLAIM_DB_STATES]),
        // The exception is tied to the final claim for this exact discharge date, not any 814
        // from another episode/date belonging to the same admission.
        or(
          ...candidates.map((row) =>
            and(
              eq(schema.claim.admissionId, row.admissionId),
              eq(schema.claim.serviceTo, row.effectiveEndDate),
            ),
          ),
        ),
      ),
    );
  return new Set(result.map((row) => row.admissionId));
}

/**
 * Build the Drizzle-backed {@link M23ReadRouteService}. Every method opens one `withOrgContext` transaction
 * (RLS-scoped to the actor's org) and reads through the @chartwarden/billing repositories on the tx handle. The
 * route plugins gate each method on the §4.6 permission + §4.7 ABAC predicate BEFORE the call reaches here.
 */
export function buildDrizzleM23ReadService(
  db: BillingDb,
  ports: M23ReadServicePorts = {},
): M23ReadRouteService {
  const now = ports.now ?? (() => new Date());
  const read = <T>(actor: M23ReadActor, fn: (tx: BillingDb) => Promise<T>): Promise<T> =>
    withOrgContext<BillingDb, T>(
      db,
      { organizationId: actor.organizationId, userId: actor.userId },
      fn,
    );

  /** Resolve a claim by id under RLS, enforcing the org match (404 otherwise). */
  const loadClaim = async (
    tx: BillingDb,
    actor: M23ReadActor,
    claimId: string,
  ): Promise<repositories.ClaimRecord> => {
    const row = await new repositories.ClaimRepository(tx).findById(claimId);
    if (!row || row.organizationId !== actor.organizationId) throw new NotFoundError("claim");
    return row;
  };

  /** A safe boolean projection only; never return the stored synthetic authority object or vendor payload. */
  const hasOfflineSyntheticNoeAcknowledgment = async (
    tx: BillingDb,
    row: repositories.NoeRecord,
  ): Promise<boolean> => {
    if (!row.latestAcknowledgmentId || !row.latestSubmissionId) return false;
    const ack = await new repositories.ClaimAcknowledgmentRepository(tx).findById(
      row.latestAcknowledgmentId,
    );
    if (
      !ack ||
      ack.organizationId !== row.organizationId ||
      ack.submissionId !== row.latestSubmissionId
    ) {
      return false;
    }
    const payload = ack.parsedPayload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
    const provenance = (payload as Record<string, unknown>).syntheticProvenance;
    return (
      typeof provenance === "object" &&
      provenance !== null &&
      !Array.isArray(provenance) &&
      (provenance as Record<string, unknown>).source === "offline_uat_contract"
    );
  };

  /**
   * Return only safe persisted evidence facts. The X12, beneficiary fields, credential reference, external receipt identifiers,
   * and ciphertext stay inside their protected owner tables. The artifact is encrypted and finalized; receipt observations are
   * normalized identifiers written by the Claim.MD evidence port.
   */
  const readNoeProtectedTransportEvidence = async (
    tx: BillingDb,
    row: repositories.NoeRecord,
  ): Promise<NoeProtectedTransportEvidenceView> => {
    if (!row.latestSubmissionId) {
      return {
        artifactPersisted: false,
        receiptEvidencePersisted: false,
        receiptObservationCount: 0,
        acknowledgmentCount: 0,
        lastReceiptObservedAt: null,
      };
    }
    const identities = await tx
      .select({
        id: schema.medicareNoticeRenderIdentity.id,
        accountReference: schema.medicareNoticeRenderIdentity.accountReference,
        usage: schema.medicareNoticeRenderIdentity.usage,
      })
      .from(schema.medicareNoticeRenderIdentity)
      .where(
        and(
          eq(schema.medicareNoticeRenderIdentity.organizationId, row.organizationId),
          eq(schema.medicareNoticeRenderIdentity.providerEntityId, row.providerEntityId),
          eq(schema.medicareNoticeRenderIdentity.noticeId, row.id),
          eq(schema.medicareNoticeRenderIdentity.noticeKind, "noe"),
          eq(schema.medicareNoticeRenderIdentity.submissionId, row.latestSubmissionId),
        ),
      )
      .limit(2);
    const identity = identities.length === 1 ? identities[0] : undefined;
    if (!identity) {
      return {
        artifactPersisted: false,
        receiptEvidencePersisted: false,
        receiptObservationCount: 0,
        acknowledgmentCount: 0,
        lastReceiptObservedAt: null,
      };
    }
    const artifacts = await tx
      .select({
        state: schema.medicareNoticeRenderArtifact.state,
        contentSha256: schema.medicareNoticeRenderArtifact.contentSha256,
        plaintextByteLength: schema.medicareNoticeRenderArtifact.plaintextByteLength,
      })
      .from(schema.medicareNoticeRenderArtifact)
      .where(
        and(
          eq(schema.medicareNoticeRenderArtifact.organizationId, row.organizationId),
          eq(schema.medicareNoticeRenderArtifact.renderIdentityId, identity.id),
        ),
      )
      .limit(2);
    const artifact = artifacts.length === 1 ? artifacts[0] : undefined;
    const receiptRows = await tx
      .select({
        observedAt: schema.claimmdNoticeReceiptObservations.observedAt,
        source: schema.claimmdNoticeReceiptObservations.observationSource,
      })
      .from(schema.claimmdNoticeReceiptObservations)
      .innerJoin(
        schema.claimmdNoticeSubmissionEvidence,
        eq(
          schema.claimmdNoticeReceiptObservations.evidenceId,
          schema.claimmdNoticeSubmissionEvidence.id,
        ),
      )
      .where(
        and(
          eq(schema.claimmdNoticeReceiptObservations.organizationId, row.organizationId),
          eq(schema.claimmdNoticeSubmissionEvidence.organizationId, row.organizationId),
          eq(schema.claimmdNoticeSubmissionEvidence.providerEntityId, row.providerEntityId),
          eq(schema.claimmdNoticeSubmissionEvidence.noticeId, row.id),
          eq(schema.claimmdNoticeSubmissionEvidence.noticeKind, "noe"),
          eq(schema.claimmdNoticeSubmissionEvidence.submissionId, row.latestSubmissionId),
          eq(schema.claimmdNoticeSubmissionEvidence.accountReference, identity.accountReference),
          eq(schema.claimmdNoticeSubmissionEvidence.usage, identity.usage),
        ),
      );
    const acknowledgments = await tx
      .select({ id: schema.claimAcknowledgment.id })
      .from(schema.claimAcknowledgment)
      .where(
        and(
          eq(schema.claimAcknowledgment.organizationId, row.organizationId),
          eq(schema.claimAcknowledgment.submissionId, row.latestSubmissionId),
        ),
      );
    const lastReceiptObservedAt = receiptRows
      .map((receipt) => receipt.observedAt)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    return {
      artifactPersisted:
        artifact?.state === "finalized" &&
        /^[a-f0-9]{64}$/.test(artifact.contentSha256) &&
        artifact.plaintextByteLength > 0,
      receiptEvidencePersisted: receiptRows.length > 0,
      receiptObservationCount: receiptRows.length,
      acknowledgmentCount: acknowledgments.length,
      lastReceiptObservedAt: lastReceiptObservedAt?.toISOString() ?? null,
    };
  };

  /** Attach each claim's {@link ClaimAttentionView} from ONE batched M6 stay-end read (no-op when unbound). */
  const withAttention = async <C extends ClaimSummaryView>(
    actor: M23ReadActor,
    claims: readonly C[],
  ): Promise<C[]> => {
    if (!ports.stayEndFacts || claims.length === 0) return [...claims];
    const rows = await ports.stayEndFacts.forAdmissions(
      actor.organizationId,
      claims.map((c) => c.admissionId),
    );
    const byAdmission = new Map(rows.map((r) => [r.admissionId, r]));
    return claims.map((c) => ({
      ...c,
      attention: claimAttention(c, byAdmission.get(c.admissionId)) satisfies ClaimAttentionView,
    }));
  };

  /** Attach each claim's newest validation run (outcome + time) with ONE batched query for the page. */
  const withValidation = async (
    actor: M23ReadActor,
    claims: readonly ClaimSummaryView[],
  ): Promise<ClaimSummaryView[]> => {
    if (claims.length === 0) return [];
    const runs = await read(actor, (tx) =>
      new repositories.ValidationRunRepository(tx).findLatestForClaims(
        claims.map((c) => c.claimId),
      ),
    );
    const byClaim = new Map(runs.map((r) => [r.claimId, r]));
    return claims.map((c) => {
      const run = byClaim.get(c.claimId);
      return {
        ...c,
        latestValidationSummary: run
          ? { outcome: run.outcome, runAt: isoReq(run.completedAt) }
          : null,
      };
    });
  };

  return {
    async listInDoubtSubmissions(actor, filter: InDoubtSubmissionFilter, cursor, limit) {
      const size = Math.min(Math.max(limit ?? 30, 1), 100);
      const after = decodeKeysetCursor(actor.organizationId, cursor, "instant");
      return read(actor, async (tx) => {
        const S = schema.claimSubmission;
        const C = schema.claim;
        const rows = await tx
          .select({
            submissionId: S.id,
            attemptIndex: S.attemptIndex,
            claimId: C.id,
            claimControlNumber: C.claimControlNumber,
            providerEntityId: S.providerEntityId,
            reasonCode: S.dispatchReasonCode,
            occurredAt: S.dispatchStartedAt,
            createdAt: S.createdAt,
            sortTs: sql<string>`${S.dispatchStartedAt}::text`,
          })
          .from(S)
          .innerJoin(
            C,
            and(
              eq(C.id, S.claimId),
              eq(C.organizationId, actor.organizationId),
              eq(C.providerEntityId, S.providerEntityId),
            ),
          )
          .where(
            and(
              eq(S.organizationId, actor.organizationId),
              eq(S.kind, "claim_837i"),
              eq(S.dispatchState, "in_doubt"),
              filter.providerEntityId ? eq(S.providerEntityId, filter.providerEntityId) : undefined,
              filter.providerEntityScope
                ? filter.providerEntityScope.length
                  ? inArray(C.providerEntityId, [...filter.providerEntityScope])
                  : sql`false`
                : undefined,
              after
                ? sql`(${S.dispatchStartedAt}, ${S.id}) < (${after.a}::timestamptz, ${after.id}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(S.dispatchStartedAt), desc(S.id))
          .limit(size + 1);
        const hasMore = rows.length > size;
        const kept = hasMore ? rows.slice(0, size) : rows;
        const last = kept.at(-1);
        const items: InDoubtSubmissionView[] = kept.map((row) => ({
          submissionId: row.submissionId,
          attemptIndex: row.attemptIndex,
          claimId: row.claimId,
          claimControlNumber: row.claimControlNumber,
          providerEntityId: row.providerEntityId,
          reasonCode: row.reasonCode,
          occurredAt: isoReq(row.occurredAt ?? row.createdAt),
          status: "in_doubt",
          payer: "Medicare",
        }));
        return {
          items,
          hasMore,
          nextCursor:
            hasMore && last
              ? encodeCursor(actor.organizationId, { a: last.sortTs, id: last.submissionId })
              : null,
          count: { kind: "lower_bound", value: items.length },
        } satisfies CursorPage<InDoubtSubmissionView> & {
          count: { kind: "lower_bound"; value: number };
        };
      });
    },
    async getSubmissionForInvestigation(actor, submissionId) {
      return read(actor, async (tx) => {
        const S = schema.claimSubmission;
        const C = schema.claim;
        const [row] = await tx
          .select({
            submissionId: S.id,
            attemptIndex: S.attemptIndex,
            claimId: C.id,
            claimControlNumber: C.claimControlNumber,
            providerEntityId: S.providerEntityId,
            status: S.dispatchState,
            reasonCode: S.dispatchReasonCode,
            occurredAt: S.dispatchStartedAt,
            createdAt: S.createdAt,
          })
          .from(S)
          .innerJoin(
            C,
            and(
              eq(C.id, S.claimId),
              eq(C.organizationId, actor.organizationId),
              eq(C.providerEntityId, S.providerEntityId),
            ),
          )
          .where(
            and(
              eq(S.id, submissionId),
              eq(S.organizationId, actor.organizationId),
              eq(S.kind, "claim_837i"),
              actor.providerEntityScope
                ? actor.providerEntityScope.length
                  ? inArray(C.providerEntityId, [...actor.providerEntityScope])
                  : sql`false`
                : undefined,
            ),
          )
          .limit(1);
        if (!row) throw new NotFoundError("in-doubt submission not found");
        return {
          submissionId: row.submissionId,
          attemptIndex: row.attemptIndex,
          claimId: row.claimId,
          claimControlNumber: row.claimControlNumber,
          providerEntityId: row.providerEntityId,
          reasonCode: row.reasonCode,
          occurredAt: isoReq(row.occurredAt ?? row.createdAt),
          status: row.status,
          payer: "Medicare",
        } satisfies InDoubtSubmissionView;
      });
    },
    async getInDoubtSubmission(actor, submissionId) {
      const source = await this.getSubmissionForInvestigation(actor, submissionId);
      if (source.status !== "in_doubt") throw new NotFoundError("in-doubt submission not found");
      return source as InDoubtSubmissionView;
    },
    async listAssemblyPatients(actor, providerEntityId, search, limit) {
      const normalizedSearch = search?.trim();
      const conditions = [
        eq(schema.admissions.organizationId, actor.organizationId),
        eq(schema.admissions.providerEntityId, providerEntityId),
        eq(schema.admissions.status, "active"),
        eq(schema.patients.organizationId, actor.organizationId),
        eq(schema.patients.status, "active"),
        eq(schema.patientPayers.organizationId, actor.organizationId),
        eq(schema.patientPayers.rank, 1),
        eq(schema.patientPayers.coverageKind, "medicare_ffs"),
        sql`${schema.patientPayers.effectiveFrom} <= CURRENT_DATE`,
        sql`(${schema.patientPayers.effectiveTo} IS NULL OR ${schema.patientPayers.effectiveTo} >= CURRENT_DATE)`,
      ];
      if (normalizedSearch) {
        const pattern = `%${normalizedSearch.replace(/[\\%_]/g, "\\$&")}%`;
        conditions.push(
          or(
            ilike(schema.patients.legalFirstName, pattern),
            ilike(schema.patients.legalLastName, pattern),
            ilike(schema.patients.mrn, pattern),
            ilike(
              sql`${schema.patients.legalLastName} || ', ' || ${schema.patients.legalFirstName}`,
              pattern,
            ),
          ) as (typeof conditions)[number],
        );
      }
      return read(actor, async (tx) => {
        const rows = await tx
          .select({
            patientId: schema.patients.id,
            firstName: schema.patients.legalFirstName,
            lastName: schema.patients.legalLastName,
            mrn: schema.patients.mrn,
          })
          .from(schema.admissions)
          .innerJoin(
            schema.patients,
            and(
              eq(schema.patients.id, schema.admissions.patientId),
              eq(schema.patients.organizationId, schema.admissions.organizationId),
            ),
          )
          .innerJoin(
            schema.patientPayers,
            and(
              eq(schema.patientPayers.patientId, schema.patients.id),
              eq(schema.patientPayers.organizationId, schema.patients.organizationId),
            ),
          )
          .where(and(...conditions))
          .orderBy(
            schema.patients.legalLastName,
            schema.patients.legalFirstName,
            schema.patients.id,
          )
          .limit(Math.max(1, Math.min(limit ?? 25, 50)));
        const unique = new Map<string, ClaimAssemblyPatientView>();
        for (const row of rows) unique.set(row.patientId, row);
        return [...unique.values()];
      });
    },

    async listAssemblyPatientPayers(actor, providerEntityId, patientId) {
      return read(actor, async (tx) => {
        const rows = await tx
          .select({
            id: schema.patientPayers.id,
            coverageKind: schema.patientPayers.coverageKind,
            rank: schema.patientPayers.rank,
            effectiveFrom: schema.patientPayers.effectiveFrom,
            effectiveTo: schema.patientPayers.effectiveTo,
          })
          .from(schema.admissions)
          .innerJoin(
            schema.patients,
            and(
              eq(schema.patients.id, schema.admissions.patientId),
              eq(schema.patients.organizationId, schema.admissions.organizationId),
            ),
          )
          .innerJoin(
            schema.patientPayers,
            and(
              eq(schema.patientPayers.patientId, schema.patients.id),
              eq(schema.patientPayers.organizationId, schema.patients.organizationId),
            ),
          )
          .where(
            and(
              eq(schema.admissions.organizationId, actor.organizationId),
              eq(schema.admissions.providerEntityId, providerEntityId),
              eq(schema.admissions.patientId, patientId),
              eq(schema.admissions.status, "active"),
              eq(schema.patients.organizationId, actor.organizationId),
              eq(schema.patients.status, "active"),
              eq(schema.patientPayers.organizationId, actor.organizationId),
            ),
          )
          .orderBy(
            schema.patientPayers.rank,
            schema.patientPayers.effectiveFrom,
            schema.patientPayers.id,
          );
        return rows.map(
          (row): ClaimAssemblyPayerCoverageView => ({
            id: row.id,
            coverageKind: row.coverageKind,
            rank: row.rank,
            effectiveFrom: row.effectiveFrom,
            effectiveTo: row.effectiveTo,
          }),
        );
      });
    },

    async listClaims(actor, filter: ClaimListFilter, cursor, limit) {
      const pageOf = (from: string | undefined) =>
        read(actor, (tx) =>
          new repositories.ClaimRepository(tx).listByOrgPage(
            actor.organizationId,
            {
              providerEntityId: filter.providerEntityId,
              patientId: filter.patientId,
              state: filter.state,
              providerEntityScope: filter.providerEntityScope,
            },
            from,
            limit,
          ),
        );
      if (filter.attention === undefined) {
        const page = await pageOf(cursor);
        return {
          items: await withValidation(
            actor,
            await withAttention(actor, page.items.map(mapClaimSummary)),
          ),
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        } satisfies CursorPage<ClaimSummaryView>;
      }
      // Attention filter: scan whole repository pages (so the returned cursor never skips a claim), keep the
      // matches, stop once a page's worth matched or the scan bound is reached; `nextCursor` resumes the scan.
      const flag = filter.attention;
      if (!ports.stayEndFacts) return { items: [], nextCursor: null, hasMore: false };
      const wanted = limit ?? repositories.DEFAULT_PAGE_SIZE;
      const items: ClaimSummaryView[] = [];
      let from = cursor;
      let scanned = 0;
      for (;;) {
        const page = await pageOf(from);
        scanned += page.items.length;
        const decorated = await withAttention(actor, page.items.map(mapClaimSummary));
        items.push(...decorated.filter((c) => c.attention?.flags.includes(flag)));
        from = page.nextCursor ?? undefined;
        if (!page.hasMore || !from) {
          return {
            items: await withValidation(actor, items),
            nextCursor: null,
            hasMore: false,
          };
        }
        if (items.length >= wanted || scanned >= ATTENTION_SCAN_MAX_CLAIMS) {
          return {
            items: await withValidation(actor, items),
            nextCursor: from,
            hasMore: true,
          };
        }
      }
    },

    async getClaim(actor, claimId) {
      const detail = await read(actor, async (tx) => {
        const row = await loadClaim(tx, actor, claimId);
        const latestRun = await new repositories.ValidationRunRepository(tx).findLatestForClaim(
          claimId,
        );
        const perDiemClass = await new repositories.PerDiemRateCalculationRepository(
          tx,
        ).findByClaim(claimId);
        const sia = await new repositories.SiaCalculationRepository(tx).findLatestSiaByClaim(
          claimId,
        );
        return {
          ...mapClaimSummary(row),
          electionPeriodIdFrom: row.electionPeriodIdFrom,
          electionPeriodIdTo: row.electionPeriodIdTo,
          patientPayerId: row.patientPayerId,
          sequestrationAppliedPct: row.sequestrationAppliedPct,
          sequestrationPolicyId: row.sequestrationPolicyId,
          replacesClaimId: row.replacesClaimId ?? null,
          replacedByClaimId: row.replacedByClaimId ?? null,
          replacementReason: row.replacementReason ?? null,
          latestValidationRunId: row.latestValidationRunId ?? null,
          latestSubmissionId: row.latestSubmissionId ?? null,
          acknowledgmentDocumentId: row.acknowledgmentDocumentId ?? null,
          dischargeCodes: claimDischargeCodesView(row),
          attention: null,
          latestValidation: latestRun ? mapValidationRun(latestRun) : null,
          pricing: {
            perDiemClass: perDiemClass
              ? perDiemClassPricingView(perDiemClass, { admissionId: row.admissionId })
              : null,
            sia: sia ? siaViewOf(sia) : null,
          },
          createdAt: isoReq(row.createdAt),
          updatedAt: isoReq(row.updatedAt),
        } satisfies ClaimDetailView;
      });
      const [decorated] = await withAttention(actor, [detail]);
      return { ...detail, attention: decorated?.attention ?? null };
    },

    async listClaimLines(actor, claimId) {
      return read(actor, async (tx) => {
        await loadClaim(tx, actor, claimId);
        const rows = await new repositories.ClaimLineRepository(tx).listForClaim(claimId);
        return rows.map(mapLine);
      });
    },

    async listClaimStateHistory(actor, claimId, cursor, limit) {
      return read(actor, async (tx) => {
        await loadClaim(tx, actor, claimId);
        const page = await new repositories.ClaimStateHistoryRepository(tx).listForClaimPage(
          claimId,
          cursor,
          limit,
        );
        return {
          items: page.items.map(mapStateHistory),
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        } satisfies CursorPage<ClaimStateHistoryView>;
      });
    },

    async listClaimSubmissions(actor, claimId) {
      return read(actor, async (tx) => {
        await loadClaim(tx, actor, claimId);
        const rows = await new repositories.ClaimSubmissionRepository(tx).listForClaim(claimId);
        return rows.map(mapSubmission);
      });
    },

    async listClaimAcknowledgments(actor, claimId) {
      return read(actor, async (tx) => {
        await loadClaim(tx, actor, claimId);
        const rows = await new repositories.ClaimAcknowledgmentRepository(tx).listForClaim(claimId);
        return rows.map(mapAck);
      });
    },

    async listValidationRuns(actor, claimId) {
      return read(actor, async (tx) => {
        await loadClaim(tx, actor, claimId);
        const rows = await new repositories.ValidationRunRepository(tx).listForClaim(claimId);
        return rows.map(mapValidationRun);
      });
    },

    async getValidationRun(actor, claimId, validationRunId) {
      return read(actor, async (tx) => {
        await loadClaim(tx, actor, claimId);
        const run = await new repositories.ValidationRunRepository(tx).findById(validationRunId);
        if (!run || run.organizationId !== actor.organizationId || run.claimId !== claimId) {
          throw new NotFoundError("validation run");
        }
        const results = await new repositories.ValidationResultRepository(tx).listForRun(
          validationRunId,
        );
        const overrideRepo = new repositories.ValidationOverrideRepository(tx);
        const overrides = await overrideRepo.listByResultIds(results.map((r) => r.id));
        const overrideByResult = new Map(overrides.map((o) => [o.resultId, o]));
        const mappedResults: ValidationResultView[] = results.map((r) => {
          const override = overrideByResult.get(r.id) ?? null;
          return {
            resultId: r.id,
            validationRunId: r.validationRunId,
            ruleKey: canonicalRuleKey(r.ruleKey),
            ruleVersion: r.ruleVersion,
            severity: r.severity,
            outcome: r.outcome,
            remediation: canonicalRemediation(json(r.remediation)),
            overridden: override !== null,
            override: override ? mapOverride(override) : null,
            recordedAt: isoReq(r.recordedAt),
          };
        });
        return {
          ...mapValidationRun(run),
          results: mappedResults,
        } satisfies ValidationRunDetailView;
      });
    },

    async listNoes(actor, filter: NoeListFilter, cursor, limit) {
      return read(actor, async (tx) => {
        const repo = new repositories.NoeRepository(tx);
        const page = await repo.listByOrgPage(actor.organizationId, filter, cursor, limit);
        const corrections = await repo.listCorrectionsForMany(page.items.map((r) => r.id));
        const attempts = await loadNoticeAttempts(
          tx,
          actor.organizationId,
          page.items.map((r) => r.latestSubmissionId),
        );
        const items = [];
        for (const row of page.items) {
          items.push(
            mapNoe(
              row,
              corrections,
              now(),
              attempts.get(row.latestSubmissionId ?? "") ?? null,
              await hasOfflineSyntheticNoeAcknowledgment(tx, row),
            ),
          );
        }
        return {
          items,
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        } satisfies CursorPage<NoeView>;
      });
    },

    async getNoe(actor, noeId) {
      return read(actor, async (tx) => {
        const repo = new repositories.NoeRepository(tx);
        const row = await repo.findById(noeId);
        if (!row || row.organizationId !== actor.organizationId) throw new NotFoundError("noe");
        const attempts = await loadNoticeAttempts(tx, actor.organizationId, [
          row.latestSubmissionId,
        ]);
        return mapNoe(
          row,
          await repo.listCorrectionsOf(row.id),
          now(),
          attempts.get(row.latestSubmissionId ?? "") ?? null,
          await hasOfflineSyntheticNoeAcknowledgment(tx, row),
          await readNoeProtectedTransportEvidence(tx, row),
        );
      });
    },

    async listNotrs(actor, filter: NotrListFilter, cursor, limit) {
      return read(actor, async (tx) => {
        const repo = new repositories.NotrRepository(tx);
        const page = await repo.listByOrgPage(actor.organizationId, filter, cursor, limit);
        const corrections = await repo.listCorrectionsForMany(page.items.map((r) => r.id));
        const finalClaims = await finalClaimAdmissionIds(tx, page.items);
        const attempts = await loadNoticeAttempts(
          tx,
          actor.organizationId,
          page.items.map((r) => r.latestSubmissionId),
        );
        return {
          items: page.items.map((r) =>
            mapNotr(
              r,
              corrections,
              now(),
              finalClaims.has(r.admissionId),
              attempts.get(r.latestSubmissionId ?? "") ?? null,
            ),
          ),
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        } satisfies CursorPage<NotrView>;
      });
    },

    async getNotr(actor, notrId) {
      return read(actor, async (tx) => {
        const repo = new repositories.NotrRepository(tx);
        const row = await repo.findById(notrId);
        if (!row || row.organizationId !== actor.organizationId) throw new NotFoundError("notr");
        const finalClaims = await finalClaimAdmissionIds(tx, [row]);
        const attempts = await loadNoticeAttempts(tx, actor.organizationId, [
          row.latestSubmissionId,
        ]);
        return mapNotr(
          row,
          await repo.listCorrectionsOf(row.id),
          now(),
          finalClaims.has(row.admissionId),
          attempts.get(row.latestSubmissionId ?? "") ?? null,
        );
      });
    },

    async listEligibilityChecks(actor, patientId) {
      return read(actor, async (tx) => {
        const rows = await new repositories.EligibilityCheckRepository(tx).listForPatient(
          actor.organizationId,
          patientId,
        );
        return rows.map(mapEligibility);
      });
    },

    async getLatestEligibility(actor, patientId) {
      return read(actor, async (tx) => {
        const row = await new repositories.EligibilityCheckRepository(tx).findLatestForPatient(
          actor.organizationId,
          patientId,
        );
        return row ? mapEligibility(row) : null;
      });
    },

    async getHospicePeriods(actor, patientId, electionDate) {
      const view = await read(actor, async (tx) => {
        const repo = new repositories.EligibilityCheckRepository(tx);
        const resolved = await repo.findLatestResolvedForPatient(actor.organizationId, patientId);
        const latest = await repo.findLatestForPatient(actor.organizationId, patientId);
        return {
          resolved,
          view: projectHospicePeriods({
            patientId,
            hetsConfigured: ports.hetsConfigured ?? false,
            resolved,
            latest,
            now: now(),
          }),
        };
      });
      if (!electionDate) return view.view;
      // M6 opens its own org-scoped transaction (one connection per tx), so it is read after ours closes.
      const priorStays = ports.priorStays
        ? await ports.priorStays.forPatient(actor.organizationId, patientId)
        : [];
      return {
        ...view.view,
        rhcCarryOver: resolveRhcCarryOver({
          electionDate,
          priorStays,
          fallbackPriorDays: 0,
          check: view.resolved,
          now: now(),
        }),
      };
    },

    async listRuleConfigs(actor, filter: RuleConfigListFilter, cursor, limit) {
      return read(actor, async (tx) => {
        const page = await new repositories.ValidationRuleConfigRepository(tx).listByOrgPage(
          actor.organizationId,
          filter,
          cursor,
          limit,
        );
        return {
          items: page.items.map(mapRuleConfig),
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        } satisfies CursorPage<RuleConfigView>;
      });
    },

    async getRuleConfig(actor, ruleConfigId) {
      return read(actor, async (tx) => {
        const row = await new repositories.ValidationRuleConfigRepository(tx).findById(
          ruleConfigId,
        );
        if (!row || row.organizationId !== actor.organizationId)
          throw new NotFoundError("rule config");
        return mapRuleConfig(row);
      });
    },

    async listMacCredentials(actor, cursor, limit) {
      return read(actor, async (tx) => {
        const page = await new repositories.MacSubmitterCredentialRepository(tx).listByOrgPage(
          actor.organizationId,
          cursor,
          limit,
        );
        return {
          items: page.items.map(mapMacCredential),
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        } satisfies CursorPage<MacCredentialView>;
      });
    },

    async getMacCredential(actor, providerEntityId) {
      return read(actor, async (tx) => {
        const row = await new repositories.MacSubmitterCredentialRepository(
          tx,
        ).findByProviderEntity(providerEntityId);
        if (!row || row.organizationId !== actor.organizationId) return null;
        return mapMacCredential(row);
      });
    },

    async listValidationOverrides(actor, filter, cursor, limit) {
      const pageSize = Math.min(
        Math.max(limit ?? OVERRIDE_AUDIT_PAGE_DEFAULT, 1),
        OVERRIDE_AUDIT_PAGE_MAX,
      );
      const after = decodeKeysetCursor(actor.organizationId, cursor, "instant");
      return read(actor, async (tx) => {
        const O = schema.validationOverride;
        const R = schema.validationResult;
        const V = schema.validationRun;
        const C = schema.claim;
        const rows = await tx
          .select({
            override: O,
            claimId: V.claimId,
            ruleKey: R.ruleKey,
            m4AuditEventId: O.m4AuditEventId,
          })
          .from(O)
          .innerJoin(R, eq(R.id, O.resultId))
          .innerJoin(V, eq(V.id, R.validationRunId))
          .innerJoin(C, eq(C.id, V.claimId))
          .where(
            and(
              eq(O.organizationId, actor.organizationId),
              eq(C.providerEntityId, filter.providerEntityId),
              filter.ruleKey
                ? inArray(R.ruleKey, [...storedRuleKeySpellings(filter.ruleKey)])
                : undefined,
              filter.overrideMembershipId
                ? eq(O.overrideMembershipId, filter.overrideMembershipId)
                : undefined,
              filter.appliedFrom ? gte(O.appliedAt, new Date(filter.appliedFrom)) : undefined,
              filter.appliedTo ? lte(O.appliedAt, new Date(filter.appliedTo)) : undefined,
              after
                ? sql`(${O.appliedAt}, ${O.id}) < (${new Date(after.a)}, ${after.id}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(O.appliedAt), desc(O.id))
          .limit(pageSize + 1);
        const hasMore = rows.length > pageSize;
        const kept = hasMore ? rows.slice(0, pageSize) : rows;
        const last = kept[kept.length - 1];
        return {
          items: kept.map((r) => ({
            ...mapOverride(r.override),
            claimId: r.claimId,
            ruleKey: canonicalRuleKey(r.ruleKey),
            m4AuditEventId: r.m4AuditEventId,
          })),
          nextCursor:
            hasMore && last
              ? encodeCursor(actor.organizationId, {
                  a: last.override.appliedAt.toISOString(),
                  id: last.override.id,
                })
              : null,
          hasMore,
        } satisfies CursorPage<ValidationOverrideAuditView>;
      });
    },

    async getClaimMetrics(actor, filter: MetricsFilter): Promise<readonly MetricsBucket[]> {
      return read(actor, (tx) => aggregateByState(tx, actor.organizationId, filter));
    },

    async getClaimValidationOverview(actor, scope): Promise<ClaimValidationOverviewView> {
      const groups = await read(actor, (tx) =>
        new repositories.ValidationRunRepository(tx).summarizeLatestByOutcome(
          actor.organizationId,
          scope.providerEntityScope,
        ),
      );
      const byOutcome: Record<ValidationRunOutcome, number> = {
        all_pass: 0,
        failures_present: 0,
        overrides_required: 0,
        ready_for_submission: 0,
      };
      let neverValidated = 0;
      let oldest: Date | null = null;
      for (const g of groups) {
        if (g.outcome === null) neverValidated += g.claims;
        else byOutcome[g.outcome] += g.claims;
        if (g.oldestRunAt && (!oldest || g.oldestRunAt < oldest)) oldest = g.oldestRunAt;
      }
      return {
        totalClaims: groups.reduce((n, g) => n + g.claims, 0),
        neverValidated,
        byOutcome,
        oldestLatestRunAt: oldest ? oldest.toISOString() : null,
      };
    },

    async getArAging(actor, filter: MetricsFilter): Promise<ArAgingDto> {
      return read(actor, async (tx) => {
        const C = schema.claim;
        const rows = await tx
          .select({
            createdAt: C.createdAt,
            amountCents: C.totalExpectedPaymentCents,
          })
          .from(C)
          .where(
            and(
              eq(C.organizationId, actor.organizationId),
              filter.providerEntityId ? eq(C.providerEntityId, filter.providerEntityId) : undefined,
              inArray(C.state, [...AR_OPEN_DB_STATES]),
            ),
          );
        const at = now().getTime();
        const buckets = { b0: 0, b31: 0, b61: 0, b90: 0 };
        for (const r of rows) {
          const ageDays = Math.floor((at - r.createdAt.getTime()) / 86_400_000);
          if (ageDays <= 30) buckets.b0 += r.amountCents;
          else if (ageDays <= 60) buckets.b31 += r.amountCents;
          else if (ageDays <= 90) buckets.b61 += r.amountCents;
          else buckets.b90 += r.amountCents;
        }
        return {
          bucket0to30Cents: buckets.b0,
          bucket31to60Cents: buckets.b31,
          bucket61to90Cents: buckets.b61,
          bucket90PlusCents: buckets.b90,
        } satisfies ArAgingDto;
      });
    },
  };
}

// ── aggregation helpers (kept below the builder; pure Drizzle over the tx handle) ──────────────────────

function buildMetricsWhere(organizationId: string, filter: MetricsFilter) {
  const C = schema.claim;
  return and(
    eq(C.organizationId, organizationId),
    filter.providerEntityId ? eq(C.providerEntityId, filter.providerEntityId) : undefined,
  );
}

async function aggregateByState(
  tx: repositories.BillingDb,
  organizationId: string,
  filter: MetricsFilter,
): Promise<readonly MetricsBucket[]> {
  const C = schema.claim;
  const rows = await tx
    .select({ state: C.state, totalChargeCents: C.totalChargeCents })
    .from(C)
    .where(buildMetricsWhere(organizationId, filter));
  const acc = new Map<string, { count: number; amountCents: number }>();
  for (const r of rows) {
    const key = claimStateCodec.fromDb(r.state);
    const cur = acc.get(key) ?? { count: 0, amountCents: 0 };
    cur.count += 1;
    cur.amountCents += r.totalChargeCents;
    acc.set(key, cur);
  }
  return [...acc.entries()].map(([key, v]) => ({
    key,
    count: v.count,
    amountCents: v.amountCents,
  }));
}
