// apps/backend/src/modules/24-billing-medicaid/routes/read-service.ts — the M24 READ service interface (the
// §4.1 GET surface). The Drizzle implementation lives in read-service-drizzle.ts; a route test may bind an
// in-memory stand-in. Money crosses as integer cents; the seam read-views (seam-impls.ts) convert to
// cents-as-string. No Recipient ID is ever returned (only the masked last-4 fact; D12 / §3.6).
import type { MedicaidClaimRouteReadiness } from "@chartwarden/medicaid-adapters";
import type { M24Actor } from "./actor";

/** A §F09 cursor page: the items plus the opaque signed cursor of the next page. */
export interface CursorPage<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
}

export interface ClaimView {
  id: string;
  providerEntityId: string;
  patientId: string;
  admissionId: string;
  serviceState: string;
  kind: string;
  tob: string;
  serviceFrom: string;
  serviceTo: string;
  mcoId: string | null;
  medicaidProgramKind: string | null;
  canonicalPayerId: string | null;
  programResolutionSnapshot: unknown;
  medicareClaimId: string | null;
  rbArrangementId: string | null;
  /** Present on adjustment drafts; the original claim remains the active owner until verified completion. */
  replacesClaimId?: string | null;
  /** Set only by a future authoritative adjustment-completion path, never on draft preparation. */
  replacedByClaimId?: string | null;
  /** A directly linked local successor draft; this does not represent payer completion. */
  adjustmentSuccessor?: { id: string; tob: string; state: string } | null;
  /** More than one direct successor exists; the operator must reconcile lineage. */
  adjustmentLineageConflict?: boolean;
  /** True when M25 published a recoupment for this claim; M24 does not infer a reversal or release. */
  financialReconciliationRequired?: boolean;
  medicaidClaimControlNumber: string;
  state: string;
  version: number;
  validationRunIdLatest: string | null;
  eligibilityOutcomeSnapshot: string | null;
  /** Safe blocking explanation for the server-derived state/program route. */
  electronicSubmissionRefusal: string | null;
  /** Server-derived state + FFS/MCO capability. Never inferred from a client-provided route hint. */
  routeReadiness: MedicaidClaimRouteReadiness;
  createdAt: string;
  updatedAt: string;
}

export interface ClaimLineView {
  id: string;
  medicaidClaimId: string;
  lineNumber: number;
  serviceDate: string;
  serviceDateTo: string | null;
  revenueCode: string;
  qCode: string;
  levelOfCare: string;
  units: number;
  rateAtAssemblyCents: number;
  chargesCents: number;
  cobPaidCents: number | null;
  isRb: boolean;
  rbDayId: string | null;
}

export interface SubmissionView {
  id: string;
  medicaidClaimId: string;
  serviceState: string;
  channel: string;
  medicaidClaimControlNumber: string;
  attemptIndex: number;
  adapterVendor: string;
  adapterVersion: string;
  result: string;
  errorCode: string | null;
  nextPollAt: string | null;
  submittedAt: string | null;
  createdAt: string;
}

export interface AcknowledgmentView {
  id: string;
  medicaidClaimId: string;
  medicaidSubmissionId: string;
  kind: string;
  outcome: string;
  payerClaimControlNumber: string | null;
  acceptedLineNumbers: unknown;
  rejectedLineNumbers: unknown;
  errorCodes: unknown;
  receivedAt: string;
}

export interface ValidationRunView {
  id: string;
  medicaidClaimId: string;
  ruleRegistryVersion: string;
  triggeredBy: string;
  claimStateAtTrigger: string;
  at: string;
  completedAt: string | null;
  totalResults: number;
  failedResults: number;
  warnedResults: number;
  results?: ValidationResultView[];
}

export interface ValidationResultView {
  id: string;
  medicaidValidationRunId: string;
  ruleKey: string;
  ruleVersion: number;
  outcome: string;
  remediationSummary: string | null;
  remediationFixAction: string | null;
  at: string;
}

export interface ValidationOverrideView {
  id: string;
  medicaidValidationResultId: string;
  medicaidClaimId: string;
  ruleKey: string;
  overrideRoleApplied: string;
  reason: string;
  actorMembershipId: string;
  at: string;
}

/** One blocked claim, as it appears under the rule that is holding it (§5.1 #5). */
export interface ValidationWorklistClaimView {
  claimId: string;
  medicaidClaimControlNumber: string;
  patientId: string;
  serviceState: string;
  state: string;
  updatedAt: string;
}

/** The failing rule + every blocked claim it is holding. */
export interface ValidationWorklistGroupView {
  ruleKey: string;
  /** The remediation text from the most recent result for this rule (rules carry one summary). */
  remediationSummary: string | null;
  remediationFixAction: string | null;
  claims: ValidationWorklistClaimView[];
}

/**
 * The ORG-WIDE validation worklist (§5.1 #5): every claim in a blocked state, grouped by the rule that is
 * holding it. Computed in one query over each claim's LATEST validation run (claim.validation_run_id_latest),
 * counting only `fail` results that have NOT been overridden. `blockedClaimCount` is the honest denominator —
 * it counts blocked claims INCLUDING those with no readable failing rule, so a caller can tell the difference
 * between "nothing is blocked" and "blocked, but the rule detail did not resolve".
 */
export interface ValidationWorklistView {
  groups: ValidationWorklistGroupView[];
  blockedClaimCount: number;
  /** Blocked claims that appear under no rule group (no run yet, or every failure overridden). */
  unattributedClaimCount: number;
  /** True when the failing-result scan hit `limit` — the groups are then a partial view, never a silent one. */
  truncated: boolean;
}

export interface RuleConfigView {
  ruleKey: string;
  enabled: boolean;
  isCustom: boolean;
  customSeverity: string | null;
  customOverrideRole: string | null;
  /** The role the server requires to override this rule (registry value; null = not overridable). */
  overrideRoleRequired: string | null;
  regulatoryRequired: boolean;
  platformRequired: boolean;
  parametersOverlay: unknown;
  version: number | null;
  /** Present only for platform-floor rules (the §4.6 registry projection). */
  platformDefault?: {
    title: string;
    category: string;
    severity: string;
    regulatoryRequired: boolean;
    platformRequired: boolean;
    applicableStates: readonly string[];
  };
}

export interface EligibilityCheckView {
  id: string;
  patientId: string;
  patientPayerId: string;
  serviceState: string;
  asOfServiceDate: string;
  outcome: string;
  mcoId: string | null;
  recipientIdMaskedAtCheck: string | null;
  checkedAt: string;
  staleAt: string;
  errorMessage: string | null;
}

export interface RbArrangementView {
  id: string;
  patientId: string;
  providerEntityId: string;
  nfFacilityMdmId: string;
  nfFacilityNameSnapshot: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  nfPerDiemRoutineCents: number;
  nfPerDiemRespCents: number;
  nfPerDiemGipCents: number;
  passThroughPct: number;
  retentionPct: number;
  state: string;
  version: number;
  createdAt: string;
  days?: RbDayView[];
}

export interface RbDayView {
  id: string;
  rbArrangementId: string;
  patientId: string;
  serviceDate: string;
  locOfDay: string;
  perDiemCentsSnapshot: number;
  status: string;
  exclusionReason: string | null;
  medicaidClaimLineId: string | null;
  version: number;
}

export interface TradingPartnerCredentialView {
  id: string;
  providerEntityId: string;
  serviceState: string;
  channel: string;
  mcoId: string | null;
  tradingPartnerId: string;
  clientId: string | null;
  sftpHost: string | null;
  portalUrl: string | null;
  activeFrom: string;
  activeTo: string | null;
  lastSandboxTestAt: string | null;
  lastSandboxTestResult: string | null;
  version: number;
  /** Secrets are NEVER returned — only the presence flags. */
  hasClientSecret: boolean;
  hasSftpKey: boolean;
}

export interface ArAgingBucket {
  bucket: string;
  count: number;
  chargesCents: number;
}

export interface ArDashboardView {
  totalOpen: number;
  buckets: ArAgingBucket[];
  byState: Array<{ state: string; count: number; chargesCents: number }>;
}

export interface ArMetricsView {
  denialRate: number;
  openCount: number;
  byMco: Array<{ mcoId: string | null; count: number }>;
  aging: ArAgingBucket[];
}

export interface ClaimFilters {
  state?: string;
  kind?: string;
  mcoId?: string;
  serviceState?: string;
  patientId?: string;
  providerEntityId?: string;
}

export interface RbArrangementFilters {
  patientId?: string;
  nfFacilityMdmId?: string;
  serviceState?: string;
  state?: string;
}

export interface RbDayFilters {
  patientId?: string;
  rbArrangementId?: string;
  status?: string;
  from?: string;
  to?: string;
}

export interface EligibilityFilters {
  patientId?: string;
}

export interface M24ReadService {
  listClaims(
    actor: M24Actor,
    filters: ClaimFilters,
    cursor: string | undefined,
    limit: number,
  ): Promise<CursorPage<ClaimView>>;
  getClaim(actor: M24Actor, claimId: string): Promise<ClaimView | null>;
  listClaimLines(actor: M24Actor, claimId: string): Promise<ClaimLineView[]>;
  listSubmissions(actor: M24Actor, claimId: string): Promise<SubmissionView[]>;
  listAcknowledgments(actor: M24Actor, claimId: string): Promise<AcknowledgmentView[]>;
  getValidationRun(actor: M24Actor, runId: string): Promise<ValidationRunView | null>;
  listValidationRuns(actor: M24Actor, claimId: string): Promise<ValidationRunView[]>;
  listOverrides(actor: M24Actor): Promise<ValidationOverrideView[]>;
  /** §5.1 #5 — the org-wide blocked-claim worklist grouped by failing rule. `limit` caps the result scan. */
  validationWorklist(actor: M24Actor, limit: number): Promise<ValidationWorklistView>;
  listRuleConfig(actor: M24Actor): Promise<RuleConfigView[]>;
  listEligibilityChecks(
    actor: M24Actor,
    filters: EligibilityFilters,
  ): Promise<EligibilityCheckView[]>;
  listRbArrangements(actor: M24Actor, filters: RbArrangementFilters): Promise<RbArrangementView[]>;
  getRbArrangement(actor: M24Actor, arrangementId: string): Promise<RbArrangementView | null>;
  listRbDays(actor: M24Actor, filters: RbDayFilters): Promise<RbDayView[]>;
  listTradingPartnerCredentials(
    actor: M24Actor,
    providerEntityId?: string,
  ): Promise<TradingPartnerCredentialView[]>;
  arDashboard(actor: M24Actor, providerEntityId?: string): Promise<ArDashboardView>;
  arMetrics(actor: M24Actor, providerEntityId?: string): Promise<ArMetricsView>;
}
