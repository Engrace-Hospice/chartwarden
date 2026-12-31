// apps/backend/src/modules/24-billing-medicaid/routes/write-service-drizzle.ts — the Drizzle-backed M24 WRITE
// service. Each command runs under withOrgContext (RLS), validates the §2.2 transition via the pure
// @chartwarden/medicaid-adapters reducers, stamps the acting membership, writes an append-only
// medicaid_claim_state_history row, and emits the §4.11 outbox event on the caller's tx (transactional
// outbox). A bad transition → INVALID_TRANSITION (409); a stale If-Match → STALE_VERSION (409); a missing
// row → NOT_FOUND. Money is INTEGER cents; no MBI/Recipient ID enters an outbox payload (D12 / D13 / §3.6).
//
// DEFERRAL (the M25/M26 posture): commands that need an unbound consumed reader DEGRADE to a structured typed
// error / queued no-op rather than crashing — assembleClaim (M5/M6/M40 readers), refreshEligibility (M5
// unlock + the per-state 270/271 adapter), testCredential + submitClaim adapter wire I/O (the state adapter),
// loadRateSchedule (M40), registerPlatformRule (rules are the frozen code registry). Each is noted at its site.
import { createHash, randomUUID } from "node:crypto";
import type { ClaimReader } from "@chartwarden/billing";
import { type DbClient, schema } from "@chartwarden/db";
import {
  DEFAULT_MEDICAID_RULES,
  DEFAULT_MEDICAID_RULE_SET_VERSION,
  type MedicaidValidationContext,
  type PayerRatePolicyFact,
  type PlaceOfServiceFacilityKind,
  type PlaceOfServiceResidenceKind,
  assessHospicePricing,
  claimStructureFailure,
  deriveMedicaidControlNumber,
  deriveMedicaidTobFromAdmission,
  electronicSubmissionRefusal,
  evaluateMedicaidPayerResponsibility,
  isMedicaidCadenceBearingClaim,
  medicaidClaimMachine,
  medicaidClaimRouteReadiness,
  parseMedicaidControlNumber,
  rbArrangementMachine,
  resolvePayerAuthorizationEvidence,
  runMedicaidRules,
} from "@chartwarden/medicaid-adapters";
import { StaleVersionError } from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import {
  ChartWardenError,
  type CoverageForRange,
  ForbiddenError,
  NotFoundError,
  type PatientCoverageReader,
} from "@chartwarden/types";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { assertTxScopedToOrg } from "../../../bootstrap/onboarding-credential-port";
import type { MedicaidElectionHistoryReader } from "../../06-admission/seams/medicaid-election-history";
import {
  type CurrentLocPeriodForClaim,
  hospiceClaimLineSnapshotIssue,
  inclusiveDeathLocPeriodId,
  m6LocClaimEndDate,
} from "../claim-hospice-line-snapshot";
import {
  type PatientLifecycleForClaim,
  admissionServiceRangeIssue,
  assertAssemblyServiceSpan,
  inclusiveLocEndDateForAdmission,
  patientLifecycleServiceRangeIssue,
} from "../claim-range-guards";
import { type CredentialCipherPort, carryCredential } from "../credential-cipher";
import {
  type CredentialColumn,
  CredentialKeyUnavailableError,
  type CredentialSlot,
} from "../credential-ring-seal";
import {
  MS_PER_DAY,
  RB_SYSTEM_EXCLUSION_REASONS,
  deriveRbDays,
  utcDayStart,
} from "../jobs/rb-day-sweep";
import { qualifyMedicaidProgramClassification } from "../medicaid-payer-classification";
import type {
  GipPricingStayReader,
  InHomeRespiteEvidenceReaderPort,
  IrcPricingEpisodeReader,
} from "../pricing/rhc-pricing-snapshot";
import {
  type RHCPricePlanResult,
  assertSupportedRhcPricingSnapshotPayload,
  databasePricingSnapshotFingerprint,
  lockHospiceBillingEvidenceScope,
  lockMedicaidRatePolicyScope,
  rateRowAsFact,
  readMedicaidGipBillingEvidence,
  readMedicaidHospiceBillingEvidence,
  readMedicaidIrcBillingEvidence,
  resolveGipDailyPricingPlan,
  resolveIrcDailyPricingPlan,
  resolveRhcDailyPricingPlan,
  rethrowUnlessDomainError,
  verifyStoredRhcPricingSnapshots,
} from "../pricing/rhc-pricing-snapshot";
import { planRbReplacementLines } from "../replacement-reconstruction";
import type { M24Actor } from "./actor";
import {
  ENROLLMENT_REQUIREMENTS,
  enrollmentRequirementStatus,
  tradingPartnerCredentialStatus,
} from "./enrollment-readiness";
import {
  previewProgramResponsibility,
  readTenantClearinghouseAccount,
  resolveProgramResponsibility,
  resolveProviderPayerRoute,
  routeRowsForPayer,
  routeVendorPayerId,
  verificationSourceAllowed,
} from "./program-responsibility";
import type { ClaimView, RbArrangementView } from "./read-service";
import { resolveServiceState } from "./service-state";
import type {
  ApplyOverrideInput,
  AssembleClaimInput,
  AssemblyPreviewArrangement,
  AssemblyPreviewClaimKind,
  AssemblyPreviewCoverage,
  AssemblyPreviewPricing,
  AssemblyPreviewRbCompleteness,
  AssemblyPreviewView,
  CreateCustomRuleInput,
  CreateRbArrangementInput,
  EditRbArrangementInput,
  EditRuleConfigInput,
  LoadRateScheduleInput,
  M24WriteService,
  OverrideRbDayInput,
  PreviewClaimAssemblyInput,
  RefreshEligibilityInput,
  RegisterPlatformRuleInput,
  ReplaceClaimInput,
  ReplacementPreviewLine,
  ReplacementPreviewView,
  SubmitClaimInput,
  TerminateRbArrangementInput,
  UpdateDraftClaimInput,
  UpsertCredentialInput,
  VoidClaimInput,
  WriteOutboxPort,
} from "./write-service";

const NOOP_OUTBOX: WriteOutboxPort = { async publish() {} };
type Tx = Parameters<Parameters<DbClient["transaction"]>[0]>[0];

class ConflictError extends ChartWardenError {
  constructor(code: string, message: string) {
    super(code, message, 409);
    this.name = "ConflictError";
  }
}
class UnprocessableError extends ChartWardenError {
  constructor(code: string, message: string) {
    super(code, message, 422);
    this.name = "UnprocessableError";
  }
}
class DegradedError extends ChartWardenError {
  constructor(code: string, message: string) {
    super(code, message, 503);
    this.name = "DegradedError";
  }
}

/** A lineage cap makes the historical read bounded; exceeding it refuses pricing instead of truncating. */
export const MEDICAID_RATE_POLICY_LINEAGE_MAX_ROWS = 5_000;

export interface MedicaidRatePolicyLineageScope {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly canonicalPayerId: string;
  readonly programKind: "oregon_ffs" | "managed_care";
  readonly serviceState: string;
  readonly serviceTo: string;
  readonly assessedAt: string;
}

/**
 * Read the complete in-scope rate correction lineage as of an explicit assessment instant.
 * Deliberately do not filter effective_to: a correction may narrow or revoke the predecessor's
 * former range, and dropping that successor would make the superseded predecessor appear active.
 * `effective_from <= serviceTo` excludes rates that cannot govern this window; `created_at` preserves
 * the engine's point-in-time semantics. The row cap is fail-closed, never a silent truncation.
 */
export async function readMedicaidRatePolicyLineage(
  tx: Tx,
  scope: MedicaidRatePolicyLineageScope,
): Promise<(typeof schema.medicaidPayerRatePolicy.$inferSelect)[]> {
  const assessedAt = new Date(scope.assessedAt);
  if (!Number.isFinite(assessedAt.getTime())) {
    throw new DegradedError(
      "MEDICAID_RATE_POLICY_ASSESSMENT_TIME_INVALID",
      "the payer-rate assessment time is invalid; pricing cannot be resolved",
    );
  }
  await assertTxScopedToOrg(tx, scope.organizationId);
  await lockMedicaidRatePolicyScope(tx, {
    organizationId: scope.organizationId,
    providerEntityId: scope.providerEntityId,
    canonicalPayerId: scope.canonicalPayerId,
    serviceState: scope.serviceState,
  });
  const rate = schema.medicaidPayerRatePolicy;
  const rows = await tx
    .select()
    .from(rate)
    .where(
      and(
        eq(rate.organizationId, scope.organizationId),
        eq(rate.providerEntityId, scope.providerEntityId),
        eq(rate.canonicalPayerId, scope.canonicalPayerId),
        eq(rate.programKind, scope.programKind),
        eq(rate.serviceState, scope.serviceState),
        lte(rate.effectiveFrom, scope.serviceTo),
        lte(rate.createdAt, assessedAt),
      ),
    )
    .orderBy(rate.effectiveFrom, rate.id)
    .limit(MEDICAID_RATE_POLICY_LINEAGE_MAX_ROWS + 1);
  if (rows.length > MEDICAID_RATE_POLICY_LINEAGE_MAX_ROWS) {
    throw new DegradedError(
      "MEDICAID_RATE_POLICY_LINEAGE_LIMIT_EXCEEDED",
      "payer-rate history exceeds the supported assessment limit; pricing remains unresolved",
    );
  }
  return rows;
}

const iso = (d: Date | string | null): string =>
  d === null ? "" : d instanceof Date ? d.toISOString() : new Date(d).toISOString();
const day = (d: Date | string | null): string => iso(d).slice(0, 10);
const dayN = (d: Date | string | null): string | null => (d === null ? null : day(d));

const ASSEMBLY_INPUT_ERRORS = {
  rbArrangementForbidden: [
    "MEDICAID_RB_ARRANGEMENT_NOT_APPLICABLE",
    "A hospice-only claim cannot include a Room & Board arrangement.",
  ],
  rbArrangementRequired: [
    "MEDICAID_RB_ARRANGEMENT_REQUIRED",
    "Select an applicable Room & Board arrangement for this claim kind.",
  ],
  medicareLinkUnsupported: [
    "MEDICAID_MEDICARE_LINKAGE_UNSUPPORTED",
    "A Medicare claim identifier is not verified adjudication or payment evidence. Medicare-linked COB assembly is not available yet.",
  ],
} as const;

function assertAssemblyRequestShape(input: AssembleClaimInput): void {
  assertAssemblyServiceSpan(input.serviceFrom, input.serviceTo);
  if (input.medicareClaimId !== undefined) {
    throw new ConflictError(...ASSEMBLY_INPUT_ERRORS.medicareLinkUnsupported);
  }
  if (input.kind === "hospice_only" && input.rbArrangementId) {
    throw new ConflictError(...ASSEMBLY_INPUT_ERRORS.rbArrangementForbidden);
  }
  if (input.kind !== "hospice_only" && !input.rbArrangementId) {
    throw new ConflictError(...ASSEMBLY_INPUT_ERRORS.rbArrangementRequired);
  }
}

function claimStructureError(
  failure: ReturnType<typeof claimStructureFailure>,
): { code: string; message: string } | null {
  if (!failure) return null;
  switch (failure) {
    case "rb_arrangement_forbidden":
      return {
        code: "MEDICAID_RB_ARRANGEMENT_NOT_APPLICABLE",
        message: "A hospice-only claim cannot include a Room & Board arrangement.",
      };
    case "rb_arrangement_required":
      return {
        code: "MEDICAID_RB_ARRANGEMENT_REQUIRED",
        message: "Select an applicable Room & Board arrangement for this claim kind.",
      };
    case "hospice_lines_required":
      return {
        code: "MEDICAID_HOSPICE_LINES_REQUIRED",
        message: "This claim kind requires at least one valid hospice level-of-care line.",
      };
    case "rb_lines_required":
      return {
        code: "MEDICAID_RB_LINES_REQUIRED",
        message: "This claim kind requires at least one available, billable Room & Board day.",
      };
    case "hospice_lines_forbidden":
      return {
        code: "MEDICAID_HOSPICE_LINES_NOT_APPLICABLE",
        message: "An R&B-only claim cannot contain hospice level-of-care lines.",
      };
    case "rb_lines_forbidden":
      return {
        code: "MEDICAID_RB_LINES_NOT_APPLICABLE",
        message: "A hospice-only claim cannot contain Room & Board lines.",
      };
  }
}

type RbArrangementRow = typeof schema.rbArrangement.$inferSelect;

type RbArrangementAssemblyFacts = Pick<
  RbArrangementRow,
  | "id"
  | "organizationId"
  | "patientId"
  | "providerEntityId"
  | "locationId"
  | "nfFacilityMdmId"
  | "nfFacilityNameSnapshot"
  | "effectiveFrom"
  | "effectiveTo"
  | "contractDocumentId"
  | "contractStartedAt"
  | "contractTerminatedAt"
  | "state"
  | "nfPerDiemRespCents"
  | "nfPerDiemGipCents"
  | "nfPerDiemRoutineCents"
>;

function arrangementEndDate(arrangement: RbArrangementAssemblyFacts): string | null {
  const effectiveTo = dayN(arrangement.effectiveTo);
  switch (arrangement.state) {
    case "ACTIVE":
      return effectiveTo;
    case "EXPIRED":
      return effectiveTo;
    case "TERMINATED":
      return arrangement.contractTerminatedAt
        ? ([effectiveTo, day(arrangement.contractTerminatedAt)].filter(Boolean).sort()[0] ?? null)
        : null;
    case "SUPERSEDED":
      return effectiveTo;
    case "DRAFT":
      return null;
  }
}

export function arrangementIssue(
  arrangement: RbArrangementAssemblyFacts,
  organizationId: string,
  patientId: string,
  providerEntityId: string,
  serviceFrom: string,
  serviceTo: string,
  serviceDate?: string,
): { code: string; message: string } | null {
  if (
    arrangement.organizationId !== organizationId ||
    arrangement.patientId !== patientId ||
    arrangement.providerEntityId !== providerEntityId
  ) {
    return {
      code: "MEDICAID_RB_ARRANGEMENT_IDENTITY_MISMATCH",
      message: "The selected R&B arrangement is not valid for this patient and provider entity.",
    };
  }
  if (!arrangement.contractDocumentId || !arrangement.contractStartedAt) {
    return {
      code: "MEDICAID_RB_ARRANGEMENT_CONTRACT_UNVERIFIED",
      message: "The R&B arrangement lacks the contract evidence required for billing.",
    };
  }
  const endDate = arrangementEndDate(arrangement);
  if (arrangement.state === "DRAFT" || (arrangement.state !== "ACTIVE" && endDate === null)) {
    return {
      code: "MEDICAID_RB_ARRANGEMENT_STATE_UNVERIFIED",
      message: "The R&B arrangement state does not establish an effective billing period.",
    };
  }
  const startDate = day(arrangement.effectiveFrom);
  if (serviceDate) {
    if (serviceDate < startDate || (endDate !== null && serviceDate > endDate)) {
      return {
        code: "MEDICAID_RB_ARRANGEMENT_DATE_MISMATCH",
        message: "An R&B service day falls outside the arrangement's effective billing dates.",
      };
    }
  } else if (startDate > serviceTo || (endDate !== null && endDate < serviceFrom)) {
    return {
      code: "MEDICAID_RB_ARRANGEMENT_OUTSIDE_SERVICE_RANGE",
      message: "The R&B arrangement does not cover any date in this claim's service range.",
    };
  }
  if (!arrangement.nfFacilityMdmId || !arrangement.nfFacilityNameSnapshot.trim()) {
    return {
      code: "MEDICAID_RB_FACILITY_IDENTITY_MISSING",
      message: "The R&B arrangement does not contain a verified facility identity.",
    };
  }
  return null;
}

function throwAssemblyIssue(issue: { code: string; message: string }): never {
  throw new ConflictError(issue.code, issue.message);
}

type RbDayAssemblyFacts = Pick<
  typeof schema.rbDay.$inferSelect,
  | "organizationId"
  | "id"
  | "patientId"
  | "providerEntityId"
  | "locationId"
  | "rbArrangementId"
  | "serviceDate"
  | "status"
  | "locOfDay"
  | "locPeriodIdSnapshot"
  | "perDiemCentsSnapshot"
  | "exclusionReason"
  | "medicaidClaimLineId"
>;

export function rbDayIssue(
  rbDay: RbDayAssemblyFacts,
  arrangement: RbArrangementAssemblyFacts,
  organizationId: string,
  input: AssembleClaimInput,
): { code: string; message: string } | null {
  if (
    rbDay.organizationId !== organizationId ||
    rbDay.patientId !== input.patientId ||
    rbDay.providerEntityId !== input.providerEntityId ||
    rbDay.rbArrangementId !== arrangement.id ||
    rbDay.locationId !== arrangement.locationId
  ) {
    return {
      code: "MEDICAID_RB_DAY_IDENTITY_MISMATCH",
      message:
        "A Room & Board day does not match this claim's organization, patient, provider, or arrangement.",
    };
  }
  const serviceDate = day(rbDay.serviceDate);
  const arrangementIssueResult = arrangementIssue(
    arrangement,
    organizationId,
    input.patientId,
    input.providerEntityId,
    input.serviceFrom,
    input.serviceTo,
    serviceDate,
  );
  if (arrangementIssueResult) return arrangementIssueResult;
  if (rbDay.locOfDay !== "RHC" && rbDay.locOfDay !== "CHC") {
    return {
      code: "MEDICAID_RB_DAY_NOT_BILLABLE",
      message: "A Room & Board day has an ineligible level-of-care snapshot and cannot be billed.",
    };
  }
  if (rbDay.status !== "billable") {
    return {
      code: "MEDICAID_RB_DAY_NOT_BILLABLE",
      message: "A Room & Board day is not currently classified as billable.",
    };
  }
  if (
    rbDay.perDiemCentsSnapshot <= 0 ||
    rbDay.perDiemCentsSnapshot !== arrangement.nfPerDiemRoutineCents ||
    rbDay.medicaidClaimLineId !== null
  ) {
    return {
      code: "MEDICAID_RB_DAY_SNAPSHOT_INVALID",
      message: "A Room & Board day has an inconsistent rate, exclusion, or ownership snapshot.",
    };
  }
  return null;
}

export function rbDayLocSnapshotIssue(
  rbDay: Pick<RbDayAssemblyFacts, "serviceDate" | "locOfDay" | "locPeriodIdSnapshot">,
  periods: readonly {
    id: string;
    levelOfCare:
      | "routine_home_care"
      | "continuous_home_care"
      | "inpatient_respite_care"
      | "general_inpatient_care";
    effectiveAt: Date;
    endedAt: Date | null;
  }[],
  inclusiveEndDate?: string | null,
): { code: string; message: string } | null {
  const serviceDate = day(rbDay.serviceDate);
  const period = periods.find((candidate) => candidate.id === rbDay.locPeriodIdSnapshot);
  const latestPeriodForDay = periods
    .filter((candidate) => day(candidate.effectiveAt) <= serviceDate)
    .sort((a, b) => b.effectiveAt.getTime() - a.effectiveAt.getTime())[0];
  const expectedLoc =
    period?.levelOfCare === "routine_home_care"
      ? "RHC"
      : period?.levelOfCare === "continuous_home_care"
        ? "CHC"
        : null;
  if (
    !period ||
    latestPeriodForDay?.id !== period.id ||
    expectedLoc === null ||
    expectedLoc !== rbDay.locOfDay ||
    day(period.effectiveAt) > serviceDate ||
    (period.endedAt !== null &&
      serviceDate >= day(period.endedAt) &&
      !(inclusiveEndDate === serviceDate && day(period.endedAt) === serviceDate))
  ) {
    return {
      code: "MEDICAID_RB_DAY_LOC_SNAPSHOT_STALE",
      message:
        "A Room & Board day no longer matches an eligible hospice level-of-care period for this admission.",
    };
  }
  return null;
}

const RB_COMPLETENESS_DETAIL_LIMIT = 30;

type RbCompletenessDayRow = Pick<
  typeof schema.rbDay.$inferSelect,
  | "id"
  | "organizationId"
  | "patientId"
  | "providerEntityId"
  | "locationId"
  | "rbArrangementId"
  | "serviceDate"
  | "status"
  | "locOfDay"
  | "locPeriodIdSnapshot"
  | "perDiemCentsSnapshot"
  | "exclusionReason"
  | "medicaidClaimLineId"
>;

export interface RbDayCompletenessResult {
  readonly expectedEligibleDayCount: number;
  readonly availableEligibleDayCount: number;
  readonly missingExpectedDayCount: number;
  readonly nonBillableDayCount: number;
  readonly excludedDayCount: number;
  readonly assignedDayCount: number;
  readonly unresolvedDayCount: number;
  readonly missingExpectedDays: readonly string[];
  readonly nonBillableDays: readonly { serviceDate: string; reasonCode: string }[];
  readonly excludedDays: readonly { serviceDate: string; reasonCode: string }[];
  readonly assignedDays: readonly string[];
  readonly unresolvedDays: readonly { serviceDate: string; reasonCode: string }[];
  readonly detailsTruncated: boolean;
  /** Internal claim-line set; the preview does not expose this unbounded list. */
  readonly claimableServiceDates: readonly string[];
}

/**
 * Apply the daily materializer's owner-backed day derivation to the full requested window, then compare that
 * expected classification with every persisted patient day. Missing RHC/CHC rows are materialization gaps;
 * no LOC coverage is not itself a billable day. This result is shared by preview, locked assembly and claim
 * validation so each path uses the same effective-date, LOC, death-date and rate semantics.
 */
export function evaluateRbDayCompleteness(input: {
  readonly arrangement: RbArrangementAssemblyFacts;
  readonly organizationId: string;
  readonly patientId: string;
  readonly providerEntityId: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly periods: readonly {
    readonly id: string;
    readonly levelOfCare:
      | "routine_home_care"
      | "continuous_home_care"
      | "inpatient_respite_care"
      | "general_inpatient_care";
    readonly effectiveAt: Date;
    readonly endedAt: Date | null;
    readonly facilityId?: string | null;
    readonly ipuBedAssignmentId?: string | null;
  }[];
  readonly dayRows: readonly RbCompletenessDayRow[];
  readonly admission: RbAdmissionSnapshot;
  /** Claim-line ids owned by this claim; used only during validation. */
  readonly ownClaimLineIds?: ReadonlySet<string>;
}): RbDayCompletenessResult {
  const arrangementFrom = utcDayStart(input.arrangement.effectiveFrom);
  const arrangementToValue = arrangementEndDate(input.arrangement);
  const requestedFrom = Date.parse(`${input.serviceFrom}T00:00:00.000Z`);
  const requestedTo = Date.parse(`${input.serviceTo}T00:00:00.000Z`);
  const admissionStart = input.admission.admissionAt
    ? utcDayStart(input.admission.admissionAt)
    : null;
  const fromDay = Math.max(requestedFrom, arrangementFrom, admissionStart ?? requestedFrom);
  const toDay = Math.min(
    requestedTo,
    arrangementToValue ? Date.parse(`${arrangementToValue}T00:00:00.000Z`) : requestedTo,
  );
  const deathDate =
    input.admission?.stayEndFacts.dischargeReason === "death"
      ? (input.admission.stayEndFacts.deceasedDate ?? input.admission.stayEndFacts.dischargeDate)
      : null;
  const derivedDays =
    admissionStart !== null && fromDay <= toDay
      ? deriveRbDays({
          arrangement: {
            nfFacilityMdmId: input.arrangement.nfFacilityMdmId,
            nfPerDiemRoutineCents: input.arrangement.nfPerDiemRoutineCents,
            nfPerDiemRespCents: input.arrangement.nfPerDiemRespCents,
            nfPerDiemGipCents: input.arrangement.nfPerDiemGipCents,
          },
          periods: input.periods.map((period) => ({
            periodId: period.id,
            levelOfCare: period.levelOfCare,
            effectiveAt: period.effectiveAt,
            endedAt: period.endedAt,
            facilityId: period.facilityId ?? null,
            ipuBedAssignmentId: period.ipuBedAssignmentId ?? null,
          })),
          fromDay,
          toDay,
          existingDays: new Set<number>(),
          inclusiveEndDate: deathDate,
        })
      : [];
  const expectedDays: (typeof derivedDays)[number][] = [];
  const excludedByStayEnd: string[] = [];
  const unresolvedByStayEnd: { serviceDate: string; reasonCode: string }[] = [];
  for (const expected of derivedDays) {
    const serviceDate = expected.serviceDate.toISOString().slice(0, 10);
    const endIssue = rbDayAdmissionEndIssue({ serviceDate: expected.serviceDate }, input.admission);
    if (endIssue?.code === "MEDICAID_RB_DAY_OUTSIDE_ADMISSION") {
      excludedByStayEnd.push(serviceDate);
    } else if (endIssue) {
      unresolvedByStayEnd.push({ serviceDate, reasonCode: endIssue.code });
    } else {
      expectedDays.push(expected);
    }
  }
  const expectedByDate = new Map(
    expectedDays.map((expected) => [expected.serviceDate.toISOString().slice(0, 10), expected]),
  );
  const rowsByDate = new Map<string, RbCompletenessDayRow[]>();
  for (const row of input.dayRows) {
    const serviceDate = day(row.serviceDate);
    const rows = rowsByDate.get(serviceDate) ?? [];
    rows.push(row);
    rowsByDate.set(serviceDate, rows);
  }

  const missingExpectedDays: string[] = [];
  const nonBillableDays: { serviceDate: string; reasonCode: string }[] = [];
  const excludedDays: { serviceDate: string; reasonCode: string }[] = [];
  const assignedDays: string[] = [];
  const unresolvedDays: { serviceDate: string; reasonCode: string }[] = [];
  const claimableServiceDates: string[] = [];
  const seenMissing = new Set<string>();
  const seenNonBillable = new Set<string>();
  const seenExcluded = new Set<string>();
  const seenAssigned = new Set<string>();
  const seenUnresolved = new Set<string>();
  let availableEligibleDayCount = 0;
  let expectedEligibleDayCount = 0;

  const addUnresolved = (serviceDate: string, reasonCode: string) => {
    if (seenUnresolved.has(serviceDate)) return;
    seenUnresolved.add(serviceDate);
    unresolvedDays.push({ serviceDate, reasonCode });
  };
  const addNonBillable = (serviceDate: string, reasonCode: string) => {
    if (seenNonBillable.has(serviceDate)) return;
    seenNonBillable.add(serviceDate);
    nonBillableDays.push({ serviceDate, reasonCode });
  };
  const addExcluded = (serviceDate: string, reasonCode: string) => {
    if (seenExcluded.has(serviceDate)) return;
    seenExcluded.add(serviceDate);
    excludedDays.push({ serviceDate, reasonCode });
  };
  const addAssigned = (serviceDate: string) => {
    if (seenAssigned.has(serviceDate)) return;
    seenAssigned.add(serviceDate);
    assignedDays.push(serviceDate);
  };
  for (const serviceDate of excludedByStayEnd)
    addNonBillable(serviceDate, "MEDICAID_RB_DAY_VOIDED_BY_STAY_END");
  for (const item of unresolvedByStayEnd) addUnresolved(item.serviceDate, item.reasonCode);
  if (admissionStart === null) {
    addUnresolved(input.serviceFrom, "MEDICAID_ADMISSION_START_UNVERIFIED");
  }

  const arrangementEnd = arrangementToValue
    ? Date.parse(`${arrangementToValue}T00:00:00.000Z`)
    : requestedTo;
  for (let serviceDay = requestedFrom; serviceDay <= requestedTo; serviceDay += MS_PER_DAY) {
    const serviceDate = new Date(serviceDay).toISOString().slice(0, 10);
    if (serviceDay < arrangementFrom || serviceDay > arrangementEnd) {
      addNonBillable(serviceDate, "MEDICAID_RB_OUTSIDE_ARRANGEMENT_EFFECTIVE_DATES");
      continue;
    }
    if (admissionStart === null) continue;
    if (serviceDay < admissionStart) {
      addNonBillable(serviceDate, "MEDICAID_RB_BEFORE_ADMISSION");
      continue;
    }
    if (serviceDay < fromDay || serviceDay > toDay || expectedByDate.has(serviceDate)) continue;
    const endIssue = rbDayAdmissionEndIssue({ serviceDate: new Date(serviceDay) }, input.admission);
    if (endIssue?.code === "MEDICAID_RB_DAY_OUTSIDE_ADMISSION") {
      addNonBillable(serviceDate, "MEDICAID_RB_DAY_VOIDED_BY_STAY_END");
    } else if (endIssue) {
      addUnresolved(serviceDate, endIssue.code);
    } else {
      addUnresolved(serviceDate, "MEDICAID_RB_LOC_DAY_UNRESOLVED");
    }
  }
  const identityMatches = (row: RbCompletenessDayRow) =>
    row.organizationId === input.organizationId &&
    row.patientId === input.patientId &&
    row.providerEntityId === input.providerEntityId &&
    row.rbArrangementId === input.arrangement.id &&
    row.locationId === input.arrangement.locationId;
  const snapshotMatches = (row: RbCompletenessDayRow, expected: (typeof expectedDays)[number]) =>
    row.locOfDay === expected.locOfDay &&
    row.locPeriodIdSnapshot === expected.locPeriodIdSnapshot &&
    row.perDiemCentsSnapshot === expected.perDiemCentsSnapshot;
  const hasValidExplicitExclusion = (row: RbCompletenessDayRow) =>
    row.status === "excluded" &&
    typeof row.exclusionReason === "string" &&
    row.exclusionReason.trim().length > 0 &&
    !RB_SYSTEM_EXCLUSION_REASONS.has(row.exclusionReason);
  const ownLine = (row: RbCompletenessDayRow) =>
    row.medicaidClaimLineId !== null &&
    input.ownClaimLineIds?.has(row.medicaidClaimLineId) === true;

  for (const [serviceDate, expected] of expectedByDate) {
    const rows = rowsByDate.get(serviceDate) ?? [];
    if (expected.status === "billable") expectedEligibleDayCount += 1;
    if (rows.length === 0) {
      if (expected.status === "billable") {
        if (!seenMissing.has(serviceDate)) {
          seenMissing.add(serviceDate);
          missingExpectedDays.push(serviceDate);
        }
      } else {
        addNonBillable(serviceDate, expected.exclusionReason ?? "LOC_NOT_BILLABLE");
      }
      continue;
    }
    if (rows.length !== 1) {
      addUnresolved(serviceDate, "MEDICAID_RB_DAY_DUPLICATE_DATE");
      continue;
    }
    const row = rows[0];
    if (!row) continue;
    if (!identityMatches(row)) {
      addUnresolved(serviceDate, "MEDICAID_RB_DAY_IDENTITY_MISMATCH");
      continue;
    }
    if (expected.status === "billable" && (row.status === "billable" || row.status === "billed")) {
      const admissionIssue = input.admission ? rbDayAdmissionEndIssue(row, input.admission) : null;
      const locIssue = rbDayLocSnapshotIssue(row, input.periods, deathDate);
      if (admissionIssue || locIssue) {
        addUnresolved(
          serviceDate,
          admissionIssue?.code ?? locIssue?.code ?? "MEDICAID_RB_DAY_SNAPSHOT_INVALID",
        );
        continue;
      }
    }
    if (row.status === "pending") {
      addUnresolved(serviceDate, "MEDICAID_RB_DAYS_PENDING_RECONCILIATION");
      continue;
    }
    if (row.status === "billed") {
      if (ownLine(row)) {
        if (expected.status === "billable" && snapshotMatches(row, expected)) {
          availableEligibleDayCount += 1;
          claimableServiceDates.push(serviceDate);
        } else {
          addUnresolved(serviceDate, "MEDICAID_RB_DAY_LOC_SNAPSHOT_STALE");
        }
      } else {
        assignedDays.push(serviceDate);
      }
      continue;
    }
    if (row.status === "voided") {
      const endIssue = input.admission ? rbDayAdmissionEndIssue(row, input.admission) : null;
      if (
        row.medicaidClaimLineId === null &&
        endIssue?.code === "MEDICAID_RB_DAY_OUTSIDE_ADMISSION"
      ) {
        addNonBillable(serviceDate, "MEDICAID_RB_DAY_VOIDED_BY_STAY_END");
      } else {
        addUnresolved(serviceDate, "MEDICAID_RB_DAY_VOIDED_WITHOUT_STAY_END_EVIDENCE");
      }
      continue;
    }
    if (row.status === "excluded") {
      if (row.medicaidClaimLineId !== null) {
        addUnresolved(serviceDate, "MEDICAID_RB_DAY_SNAPSHOT_INVALID");
      } else if (hasValidExplicitExclusion(row) && snapshotMatches(row, expected)) {
        addExcluded(serviceDate, "MEDICAID_RB_DAY_OPERATOR_EXCLUDED");
      } else if (
        expected.status === "excluded" &&
        row.exclusionReason === expected.exclusionReason &&
        snapshotMatches(row, expected)
      ) {
        addNonBillable(serviceDate, expected.exclusionReason ?? "LOC_NOT_BILLABLE");
      } else {
        addUnresolved(serviceDate, "MEDICAID_RB_DAY_EXCLUSION_STALE");
      }
      continue;
    }
    if (expected.status !== "billable") {
      addUnresolved(serviceDate, "MEDICAID_RB_DAY_LOC_SNAPSHOT_STALE");
    } else if (
      row.medicaidClaimLineId !== null ||
      row.perDiemCentsSnapshot <= 0 ||
      !snapshotMatches(row, expected)
    ) {
      addUnresolved(serviceDate, "MEDICAID_RB_DAY_SNAPSHOT_INVALID");
    } else {
      availableEligibleDayCount += 1;
      claimableServiceDates.push(serviceDate);
    }
  }

  for (const [serviceDate, rows] of rowsByDate) {
    if (expectedByDate.has(serviceDate)) continue;
    for (const row of rows) {
      if (!identityMatches(row)) {
        addUnresolved(serviceDate, "MEDICAID_RB_DAY_IDENTITY_MISMATCH");
      } else if (row.status === "billed") {
        if (ownLine(row)) addUnresolved(serviceDate, "MEDICAID_RB_DAY_OUTSIDE_EXPECTED_PERIOD");
        else addAssigned(serviceDate);
      } else if (
        row.status === "voided" &&
        row.medicaidClaimLineId === null &&
        input.admission &&
        rbDayAdmissionEndIssue(row, input.admission)?.code === "MEDICAID_RB_DAY_OUTSIDE_ADMISSION"
      ) {
        addNonBillable(serviceDate, "MEDICAID_RB_DAY_VOIDED_BY_STAY_END");
      } else if (hasValidExplicitExclusion(row)) {
        addUnresolved(serviceDate, "MEDICAID_RB_DAY_EXCLUSION_WITHOUT_EXPECTED_EVIDENCE");
      } else {
        addUnresolved(serviceDate, "MEDICAID_RB_DAY_WITHOUT_EXPECTED_EVIDENCE");
      }
    }
  }

  const sortUnique = <T extends string | { serviceDate: string }>(values: readonly T[]): T[] =>
    [
      ...new Map(
        values.map((value) => [typeof value === "string" ? value : value.serviceDate, value]),
      ).values(),
    ].sort((a, b) => {
      const left = typeof a === "string" ? a : a.serviceDate;
      const right = typeof b === "string" ? b : b.serviceDate;
      return left.localeCompare(right);
    });
  const allDetails = [
    ...missingExpectedDays,
    ...nonBillableDays.map((item) => item.serviceDate),
    ...excludedDays.map((item) => item.serviceDate),
    ...assignedDays,
    ...unresolvedDays.map((item) => item.serviceDate),
  ];
  const result = {
    expectedEligibleDayCount,
    availableEligibleDayCount,
    missingExpectedDayCount: missingExpectedDays.length,
    nonBillableDayCount: nonBillableDays.length,
    excludedDayCount: excludedDays.length,
    assignedDayCount: assignedDays.length,
    unresolvedDayCount: unresolvedDays.length,
    missingExpectedDays: sortUnique(missingExpectedDays).slice(0, RB_COMPLETENESS_DETAIL_LIMIT),
    nonBillableDays: sortUnique(nonBillableDays).slice(0, RB_COMPLETENESS_DETAIL_LIMIT),
    excludedDays: sortUnique(excludedDays).slice(0, RB_COMPLETENESS_DETAIL_LIMIT),
    assignedDays: sortUnique(assignedDays).slice(0, RB_COMPLETENESS_DETAIL_LIMIT),
    unresolvedDays: sortUnique(unresolvedDays).slice(0, RB_COMPLETENESS_DETAIL_LIMIT),
    detailsTruncated: allDetails.length > RB_COMPLETENESS_DETAIL_LIMIT,
    claimableServiceDates: sortUnique(claimableServiceDates),
  };
  return result;
}

type RbAdmissionSnapshot = {
  readonly admissionAt: Date | null;
  readonly status:
    | "referred"
    | "pending"
    | "notice_of_rights_acknowledged"
    | "active"
    | "on_hold"
    | "discharged"
    | "bereavement"
    | "closed";
  readonly stayEndFacts: {
    readonly dischargeDate: string | null;
    readonly dischargeReason: string | null;
    readonly deceasedDate: string | null;
    readonly pendingDischargeDates: readonly string[];
    readonly transferOut: { readonly effectiveDate: string } | null;
    readonly revocationDate: string | null;
  };
};

/** Fail closed when a pre-materialized day lies on/after a non-death stay end or after death. */
export function rbDayAdmissionEndIssue(
  rbDay: Pick<RbDayAssemblyFacts, "serviceDate">,
  admission: RbAdmissionSnapshot,
): { code: string; message: string } | null {
  const { dischargeDate, dischargeReason, deceasedDate, transferOut, revocationDate } =
    admission.stayEndFacts;
  const serviceDate = day(rbDay.serviceDate);
  if (admission.stayEndFacts.pendingDischargeDates.some((date) => serviceDate >= date)) {
    return {
      code: "MEDICAID_RB_ADMISSION_END_PENDING",
      message:
        "A discharge for this admission is awaiting required approval. Reconcile the discharge before billing Room & Board days on or after its effective date.",
    };
  }
  const terminalStatus =
    admission.status === "discharged" ||
    admission.status === "bereavement" ||
    admission.status === "closed";
  const endFacts = [
    ...(dischargeDate
      ? [
          {
            date: dischargeReason === "death" ? (deceasedDate ?? dischargeDate) : dischargeDate,
            includesDate: dischargeReason === "death",
          },
        ]
      : []),
    ...(transferOut ? [{ date: transferOut.effectiveDate, includesDate: false }] : []),
    ...(revocationDate ? [{ date: revocationDate, includesDate: false }] : []),
  ];
  if (!terminalStatus && endFacts.length === 0) return null;
  if (!terminalStatus || endFacts.length !== 1) {
    return {
      code: "MEDICAID_RB_ADMISSION_END_UNVERIFIED",
      message:
        "The admission end date or reason cannot be established consistently; reconcile the stay before billing Room & Board days.",
    };
  }
  const end = endFacts[0];
  if (!end) return null;
  if (serviceDate > end.date || (serviceDate === end.date && !end.includesDate)) {
    return {
      code: "MEDICAID_RB_DAY_OUTSIDE_ADMISSION",
      message:
        "A Room & Board day is on or after the effective end of this admission and cannot be included in this claim.",
    };
  }
  return null;
}

type RbClaimLineFacts = Pick<
  typeof schema.medicaidClaimLine.$inferSelect,
  | "id"
  | "organizationId"
  | "providerEntityId"
  | "locationId"
  | "locPeriodId"
  | "medicaidClaimId"
  | "serviceDate"
  | "revenueCode"
  | "qCode"
  | "levelOfCare"
  | "units"
  | "rateAtAssemblyCents"
  | "stateRateScheduleIdSnapshot"
  | "chargesCents"
  | "isRb"
  | "rbDayId"
>;

/** Verify a stored R&B line still owns the exact billed day and current eligible LOC snapshot. */
export function rbClaimLineIssue(input: {
  readonly line: RbClaimLineFacts;
  readonly rbDay: RbDayAssemblyFacts;
  readonly arrangement: RbArrangementAssemblyFacts;
  readonly organizationId: string;
  readonly patientId: string;
  readonly providerEntityId: string;
  readonly claimId: string;
  readonly arrangementId: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly admission: RbAdmissionSnapshot;
  readonly locPeriods: readonly {
    id: string;
    levelOfCare:
      | "routine_home_care"
      | "continuous_home_care"
      | "inpatient_respite_care"
      | "general_inpatient_care";
    effectiveAt: Date;
    endedAt: Date | null;
  }[];
}): { code: string; message: string } | null {
  const { line, rbDay, arrangement } = input;
  if (
    !line.isRb ||
    line.rbDayId !== rbDay.id ||
    line.medicaidClaimId !== input.claimId ||
    line.organizationId !== input.organizationId ||
    line.providerEntityId !== input.providerEntityId ||
    line.locationId !== rbDay.locationId ||
    line.locationId !== arrangement.locationId ||
    rbDay.organizationId !== input.organizationId ||
    rbDay.patientId !== input.patientId ||
    rbDay.providerEntityId !== input.providerEntityId ||
    rbDay.locationId !== arrangement.locationId ||
    rbDay.rbArrangementId !== input.arrangementId ||
    arrangement.id !== input.arrangementId ||
    rbDay.status !== "billed" ||
    rbDay.medicaidClaimLineId !== line.id
  ) {
    return {
      code: "MEDICAID_RB_DAY_CLAIM_OWNERSHIP_MISMATCH",
      message:
        "A Room & Board claim line no longer matches the billed day and its current claim owner. Reconcile the claim before validation.",
    };
  }
  const serviceDate = day(rbDay.serviceDate);
  if (serviceDate < input.serviceFrom || serviceDate > input.serviceTo) {
    return {
      code: "MEDICAID_RB_DAY_SERVICE_RANGE_MISMATCH",
      message:
        "A Room & Board day linked to this claim falls outside the claim's service period. Reconcile the claim before validation.",
    };
  }
  const arrangementProblem = arrangementIssue(
    arrangement,
    input.organizationId,
    input.patientId,
    input.providerEntityId,
    input.serviceFrom,
    input.serviceTo,
    serviceDate,
  );
  if (arrangementProblem) return arrangementProblem;
  if (
    day(line.serviceDate) !== serviceDate ||
    line.levelOfCare !== "NF_RB" ||
    line.locPeriodId !== rbDay.locPeriodIdSnapshot ||
    line.units !== 1 ||
    line.revenueCode !== "0658" ||
    line.qCode !== "Q5003" ||
    line.rateAtAssemblyCents !== rbDay.perDiemCentsSnapshot ||
    line.chargesCents !== rbDay.perDiemCentsSnapshot ||
    line.stateRateScheduleIdSnapshot !== null
  ) {
    return {
      code: "MEDICAID_RB_DAY_CLAIM_LINE_MISMATCH",
      message:
        "A Room & Board line no longer matches its billed day snapshot. Reconcile the claim before validation.",
    };
  }
  const deathDate =
    input.admission.stayEndFacts.dischargeReason === "death"
      ? (input.admission.stayEndFacts.deceasedDate ?? input.admission.stayEndFacts.dischargeDate)
      : null;
  return (
    rbDayAdmissionEndIssue(rbDay, input.admission) ??
    rbDayLocSnapshotIssue(rbDay, input.locPeriods, deathDate)
  );
}

/**
 * Refuse to store a secret when no cipher port is bound, rather than dropping it. The pre-crypto placeholder
 * accepted the secret and wrote a sentinel — the caller believed it was saved. Failing loudly is the only
 * honest option when the KEK is absent.
 */
function unboundCredentialCipher(verb: "stored" | "read"): never {
  throw new DegradedError(
    "CREDENTIAL_CRYPTO_UNBOUND",
    `credential secrets cannot be ${verb} — M24_CREDENTIAL_ENCRYPTION_KEY is not configured`,
  );
}
const UNBOUND_CIPHER: CredentialCipherPort = {
  scheme: "legacy",
  seal: () => unboundCredentialCipher("stored"),
  open: () => unboundCredentialCipher("read"),
  reseal: () => unboundCredentialCipher("read"),
  activeKeyId: () => unboundCredentialCipher("read"),
};

/** What one credential column should do in a write: take a value, stay as it is, or move onto the tenant ring in the same UPDATE. */
type CredentialColumnWrite =
  | { readonly kind: "set"; readonly value: string }
  | { readonly kind: "keep" }
  | { readonly kind: "reseal"; readonly value: string; readonly replaces: string };

/**
 * Decide one secret column of a credential save. A SUBMITTED secret is sealed (under the configured scheme, bound to the row id the
 * row will carry). An omitted one stays exactly as stored, except that under the ring scheme it is moved onto the tenant's active DEK
 * (`carryCredential`: never throws, a failed move keeps the stored value). A tenant whose ring cannot supply a key is a 503 for the
 * submitted case: there is no fallback to the legacy format.
 */
async function planCredentialColumn(
  cipher: CredentialCipherPort,
  slot: CredentialSlot,
  submitted: string | null | undefined,
  stored: string | null | undefined,
): Promise<CredentialColumnWrite> {
  if (submitted != null) {
    try {
      return { kind: "set", value: await cipher.seal(slot, submitted) };
    } catch (error) {
      if (error instanceof CredentialKeyUnavailableError) {
        throw new DegradedError(
          "CREDENTIAL_KEY_UNAVAILABLE",
          "credential secrets cannot be stored — the tenant key ring is not available for this organization",
        );
      }
      throw error;
    }
  }
  const carried = await carryCredential(cipher, slot, stored);
  return carried.replaces !== undefined && carried.value !== null
    ? { kind: "reseal", value: carried.value, replaces: carried.replaces }
    : { kind: "keep" };
}

/** The UPDATE value for a column: the new value, or the same value only where the column still holds what was read (compare-and-set). */
function credentialColumnValue(
  column: AnyPgColumn,
  write: Exclude<CredentialColumnWrite, { kind: "keep" }>,
) {
  return write.kind === "set"
    ? write.value
    : sql`CASE WHEN ${column} = ${write.replaces} THEN ${write.value} ELSE ${column} END`;
}

/** Tell the cipher's observer how a lazy re-seal ended (metadata only). The compare-and-set lost if the column no longer holds our value. */
function reportCredentialReseal(
  cipher: CredentialCipherPort,
  columnName: CredentialColumn,
  write: CredentialColumnWrite,
  storedAfter: string | null | undefined,
): void {
  if (write.kind !== "reseal") return;
  cipher.report?.({
    outcome: storedAfter === write.value ? "resealed" : "conflict",
    column: columnName,
  });
}

/**
 * How the write path resolves a patient's Medicaid and actual primary coverage. Bound at the composition root to M5's §3.4
 * `PatientCoverageReader` seam (via getSeam); left undefined in a slice/test, where the paths that need it
 * degrade with a precise message instead of a blanket "readers unbound".
 */
export interface CoverageResolverPort {
  activeMedicaidCoverage(input: {
    organizationId: string;
    patientId: string;
    onDate: string;
  }): Promise<{ id: string; payerId: string; subscriberId: string; rank: number } | null>;
  claimCoverageForRange(input: {
    organizationId: string;
    patientId: string;
    from: string;
    to: string;
  }): Promise<{ medicaid: CoverageForRange; primary: CoverageForRange }>;
  claimCoverageSnapshotInTransaction(
    transaction: unknown,
    input: {
      organizationId: string;
      patientId: string;
      from: string;
      to: string;
    },
  ): Promise<{
    medicaid: CoverageForRange;
    primary: CoverageForRange;
    patientLifecycle: PatientLifecycleForClaim | null;
  }>;
}

/**
 * The production {@link CoverageResolverPort} over M5's §3.4 `PatientCoverageReader` seam, resolved at CALL time so
 * registration order does not matter. Claim assembly resolves Medicaid and all-kind primary coverage range-wide;
 * its transaction path derives both from one M5 row-locked snapshot. Eligibility refresh remains a point read.
 */
export function buildM24MedicaidCoverageResolver(
  reader: () => Pick<
    PatientCoverageReader,
    "activeCoverageOfKind" | "coverageForRange" | "coverageSnapshotForRangeInTransaction"
  >,
): CoverageResolverPort {
  return {
    async activeMedicaidCoverage(q) {
      const found = await reader().activeCoverageOfKind({
        organizationId: q.organizationId,
        patientId: q.patientId,
        coverageKind: "medicaid",
        onDate: q.onDate,
      });
      return found
        ? {
            id: found.id,
            payerId: found.payerId,
            subscriberId: found.subscriberId,
            rank: found.rank,
          }
        : null;
    },
    async claimCoverageForRange(q) {
      const r = reader();
      const range = { from: q.from, to: q.to };
      const [medicaid, primary] = await Promise.all([
        r.coverageForRange({
          organizationId: q.organizationId,
          patientId: q.patientId,
          ...range,
          coverageKind: "medicaid",
        }),
        r.coverageForRange({
          organizationId: q.organizationId,
          patientId: q.patientId,
          ...range,
        }),
      ]);
      return { medicaid, primary };
    },
    async claimCoverageSnapshotInTransaction(transaction, q) {
      const snapshot = await reader().coverageSnapshotForRangeInTransaction(transaction, {
        organizationId: q.organizationId,
        patientId: q.patientId,
        from: q.from,
        to: q.to,
        coverageKind: "medicaid",
      });
      return {
        medicaid: snapshot.resolution,
        primary: snapshot.primaryResolution,
        patientLifecycle: snapshot.patientLifecycle,
      };
    },
  };
}

function coverageResolutionKey(resolution: CoverageForRange): string {
  return resolution.status === "uniform"
    ? `uniform:${resolution.coverage.id}:${resolution.coverage.payerId}:${resolution.coverage.rank}:${resolution.coverage.coverageKind}`
    : `${resolution.status}:${resolution.onDate}`;
}

function requireUniformClaimCoverage(
  resolution: CoverageForRange,
  role: "medicaid" | "primary",
): Extract<CoverageForRange, { status: "uniform" }>["coverage"] {
  if (resolution.status === "uniform") return resolution.coverage;

  if (role === "medicaid") {
    switch (resolution.status) {
      case "none":
        throw new ConflictError(
          "MEDICAID_COVERAGE_NOT_IN_FORCE",
          "No single Medicaid coverage is in force for the complete service window. Correct the coverage dates or split the claim at the coverage change.",
        );
      case "changes":
        throw new ConflictError(
          "MEDICAID_COVERAGE_CHANGED",
          `Medicaid coverage changes within the service window (starting ${resolution.onDate}). Correct the coverage dates or split the claim at that boundary.`,
        );
      case "ambiguous":
        throw new ConflictError(
          "MEDICAID_COVERAGE_AMBIGUOUS",
          `More than one Medicaid coverage has the same highest rank on ${resolution.onDate}. Resolve the coverage overlap before assembling a claim.`,
        );
    }
  }

  switch (resolution.status) {
    case "none":
      throw new ConflictError(
        "MEDICAID_PRIMARY_COVERAGE_MISSING",
        "The patient's primary coverage is missing for part or all of this service window. Correct the coverage record before assembling a Medicaid claim.",
      );
    case "changes":
      throw new ConflictError(
        "MEDICAID_PRIMARY_COVERAGE_CHANGED",
        `The patient's highest-ranked coverage changes within the service window (starting ${resolution.onDate}). Correct the coverage dates or split the claim at that boundary.`,
      );
    case "ambiguous":
      throw new ConflictError(
        "MEDICAID_PRIMARY_COVERAGE_AMBIGUOUS",
        `More than one coverage has the same highest rank on ${resolution.onDate}. Resolve the overlap before assembling a Medicaid claim.`,
      );
  }
}

function assertMedicaidPayerResponsibility(
  kind: AssembleClaimInput["kind"],
  medicaid: Extract<CoverageForRange, { status: "uniform" }>["coverage"],
  primary: Extract<CoverageForRange, { status: "uniform" }>["coverage"],
): void {
  const decision = evaluateMedicaidPayerResponsibility({
    claimKind: kind,
    medicaidCoverageId: medicaid.id,
    medicaidRank: medicaid.rank,
    primaryCoverageId: primary.id,
    primaryCoverageKind: primary.coverageKind,
    primaryRank: primary.rank,
  });
  if (decision.allowed) return;

  switch (decision.reason) {
    case "rank_one_coverage_missing":
      throw new ConflictError(
        "MEDICAID_PRIMARY_COVERAGE_MISSING",
        "No rank-1 coverage is established for the complete service window. Medicaid ranked second or higher cannot be treated as primary; correct the coverage records before assembly.",
      );
    case "tertiary_medicaid_unsupported":
      throw new ConflictError(
        "MEDICAID_TERTIARY_BILLING_UNSUPPORTED",
        "Tertiary Medicaid billing is not authorized by the current payer-responsibility policy.",
      );
    case "coverage_identity_conflict":
      throw new ConflictError(
        "MEDICAID_COVERAGE_RESOLUTION_CONFLICT",
        "The selected Medicaid coverage does not match the resolved rank-1 payer. Review the coverage records before assembly.",
      );
    case "medicare_hospice_is_primary":
      throw new ConflictError(
        "MEDICARE_PRIMARY_HOSPICE_RESPONSIBILITY",
        "Medicare is primary for hospice-covered services. Assemble those services through M23; no secondary Medicaid hospice-only claim is assembled here.",
      );
    case "medicare_secondary_rb_format_unconfirmed":
      throw new ConflictError(
        "MEDICAID_SECONDARY_RB_FORMAT_UNVERIFIED",
        "Medicaid may have a distinct Room & Board responsibility for a qualifying Medicare-primary patient, but the applicable secondary R&B-only claim format is unverified. This is not a Medicaid eligibility denial; assembly remains blocked pending state-format confirmation.",
      );
    case "medicare_secondary_combined_format_unconfirmed":
      throw new ConflictError(
        "MEDICAID_SECONDARY_COMBINED_FORMAT_UNVERIFIED",
        "The secondary combined hospice and Room & Board claim format and its Medicare COB treatment are unverified. This is not a Medicaid eligibility denial; assembly remains blocked pending state-format confirmation.",
      );
    case "third_party_liability_policy_unconfirmed":
      throw new ConflictError(
        "MEDICAID_TPL_POLICY_UNVERIFIED",
        "The applicable Medicaid third-party-liability policy for this primary payer and claim kind is not established. Resolve payer responsibility before assembly.",
      );
  }
}

function coveragePreview(resolution: CoverageForRange): AssemblyPreviewCoverage {
  return resolution.status === "uniform"
    ? {
        status: "uniform",
        coverageKind: resolution.coverage.coverageKind,
        rank: resolution.coverage.rank,
      }
    : { status: resolution.status, coverageKind: null, rank: null };
}

const PRICING_LOC_BY_M6: Record<
  | "routine_home_care"
  | "continuous_home_care"
  | "inpatient_respite_care"
  | "general_inpatient_care",
  "RHC" | "CHC" | "IRC" | "GIP"
> = {
  routine_home_care: "RHC",
  continuous_home_care: "CHC",
  inpatient_respite_care: "IRC",
  general_inpatient_care: "GIP",
};

function ratePolicyFactFromRow(
  row: typeof schema.medicaidPayerRatePolicy.$inferSelect,
): PayerRatePolicyFact {
  return {
    ...row,
    programKind: row.programKind as PayerRatePolicyFact["programKind"],
    serviceCategory: row.serviceCategory as PayerRatePolicyFact["serviceCategory"],
    unitBasis: row.unitBasis as PayerRatePolicyFact["unitBasis"],
    pricingMethod: row.pricingMethod as PayerRatePolicyFact["pricingMethod"],
    quantityConversionMethod:
      row.quantityConversionMethod as PayerRatePolicyFact["quantityConversionMethod"],
    minimumDurationMethod:
      row.minimumDurationMethod as PayerRatePolicyFact["minimumDurationMethod"],
    minimumClinicalMinutes: row.minimumClinicalMinutes,
    maximumClinicalMinutes: row.maximumClinicalMinutes,
    roundingMode: row.roundingMode as PayerRatePolicyFact["roundingMode"],
    roundingBoundary: row.roundingBoundary as PayerRatePolicyFact["roundingBoundary"],
    chargeCeilingMethod: row.chargeCeilingMethod as PayerRatePolicyFact["chargeCeilingMethod"],
    chargeCeilingBoundary:
      row.chargeCeilingBoundary as PayerRatePolicyFact["chargeCeilingBoundary"],
    electionDayBasis: row.electionDayBasis as PayerRatePolicyFact["electionDayBasis"],
    qualityReportingApplicability:
      row.qualityReportingApplicability as PayerRatePolicyFact["qualityReportingApplicability"],
    qualityReportingStatus:
      row.qualityReportingStatus as PayerRatePolicyFact["qualityReportingStatus"],
    sourceKind: row.sourceKind as PayerRatePolicyFact["sourceKind"],
    verificationStatus: row.verificationStatus as PayerRatePolicyFact["verificationStatus"],
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const nextIsoDay = (value: string): string =>
  new Date(Date.parse(`${value}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

/** True when the segments, in date order, tile [from, to] with no gap and no overlap. */
function segmentsTilePeriod(
  segments: readonly { readonly serviceFrom: string; readonly serviceTo: string }[],
  from: string,
  to: string,
): boolean {
  if (segments.length === 0) return false;
  let expected = from;
  for (const segment of [...segments].sort((a, b) => a.serviceFrom.localeCompare(b.serviceFrom))) {
    if (segment.serviceFrom !== expected || segment.serviceTo < segment.serviceFrom) return false;
    expected = nextIsoDay(segment.serviceTo);
  }
  return expected === nextIsoDay(to);
}

function serviceLocationKindFromPricingFacts(
  facts: Record<string, unknown>,
): "home" | "facility" | null {
  const serviceLocation = facts.serviceLocation;
  if (!serviceLocation || typeof serviceLocation !== "object") return null;
  const kind = (serviceLocation as Record<string, unknown>).kind;
  return kind === "home" || kind === "facility" ? kind : null;
}

function serviceLocationKindFromResidenceSpans(
  spans: readonly { kind: string; effectiveFrom: string; effectiveTo: string | null }[],
  from: string,
  to: string,
): "home" | "facility" | null {
  const covering = spans.filter(
    (span) => span.effectiveFrom <= from && (span.effectiveTo === null || span.effectiveTo >= to),
  );
  if (covering.length !== 1) return null;
  return covering[0]!.kind === "home" || covering[0]!.kind === "facility"
    ? covering[0]!.kind
    : null;
}

function pricingPreviewLineContext(facts: Record<string, unknown>): {
  electionDayRange?: {
    basis: "current_signed_election_calendar_days_v1";
    dayFrom: number;
    dayTo: number;
    rateBucketFrom: number;
    rateBucketTo: number | null;
  };
  ircEpisodeDayRange?: { episodeStartDate: string; dayFrom: number; dayTo: number };
} {
  const electionDay = facts.electionDay;
  if (electionDay && typeof electionDay === "object") {
    const value = electionDay as Record<string, unknown>;
    if (
      value.basis === "current_signed_election_calendar_days_v1" &&
      Number.isSafeInteger(value.dayFrom) &&
      Number.isSafeInteger(value.dayTo) &&
      Number.isSafeInteger(value.rateBucketFrom) &&
      (value.rateBucketTo === null || Number.isSafeInteger(value.rateBucketTo))
    ) {
      return {
        electionDayRange: {
          basis: value.basis,
          dayFrom: value.dayFrom as number,
          dayTo: value.dayTo as number,
          rateBucketFrom: value.rateBucketFrom as number,
          rateBucketTo: value.rateBucketTo as number | null,
        },
      };
    }
  }
  const episode = facts.episode;
  if (episode && typeof episode === "object") {
    const value = episode as Record<string, unknown>;
    if (
      typeof value.episodeStartLocalDate === "string" &&
      Number.isSafeInteger(value.consecutiveDayFrom) &&
      Number.isSafeInteger(value.consecutiveDayTo)
    ) {
      return {
        ircEpisodeDayRange: {
          episodeStartDate: value.episodeStartLocalDate,
          dayFrom: value.consecutiveDayFrom as number,
          dayTo: value.consecutiveDayTo as number,
        },
      };
    }
  }
  return {};
}

function pricingPreviewFromAssessment(
  assessment: ReturnType<typeof assessHospicePricing>,
  requiredInputs: readonly string[],
): AssemblyPreviewPricing {
  return {
    status: assessment.status,
    assessedAt: assessment.assessedAt,
    coversRequestedPeriod: assessment.coversRequestedPeriod,
    requiredInputs,
    segments: assessment.segments.map((segment) => ({
      serviceFrom: segment.serviceFrom,
      serviceTo: segment.serviceTo,
      serviceCategory: segment.serviceCategory,
      serviceLocationKind: null,
      status: segment.status,
      rateStatus: segment.rateEvidence
        ? "qualified"
        : segment.status === "ambiguous"
          ? "ambiguous"
          : segment.reasonCodes.includes("RATE_SOURCE_UNVERIFIED")
            ? "unverified"
            : segment.status === "unsupported"
              ? "unsupported"
              : "missing",
      unitBasis: segment.rateEvidence?.unitBasis ?? segment.quantity?.unitBasis ?? null,
      rateCents: segment.rateEvidence?.rateCents ?? null,
      rateLocalityCode: segment.rateEvidence?.localityCode ?? null,
      rateEffectiveFrom: segment.rateEvidence?.effectiveFrom ?? null,
      rateEffectiveTo: segment.rateEvidence?.effectiveTo ?? null,
      rateSourceKind: segment.rateEvidence?.sourceKind ?? null,
      rateEvidenceVersion: segment.rateEvidence?.version ?? null,
      methodologyVersion: segment.rateEvidence?.methodologyVersion ?? null,
      pricingMethod:
        segment.rateEvidence?.pricingMethod === "per_day" ||
        segment.rateEvidence?.pricingMethod === "per_hour" ||
        segment.rateEvidence?.pricingMethod === "fixed_contract_unit"
          ? segment.rateEvidence.pricingMethod
          : null,
      quantityConversionMethod:
        segment.rateEvidence?.quantityConversionMethod === "daily_units" ||
        segment.rateEvidence?.quantityConversionMethod === "hourly_prorated_minutes" ||
        segment.rateEvidence?.quantityConversionMethod === "hourly_each_hour_or_part"
          ? segment.rateEvidence.quantityConversionMethod
          : null,
      minimumDurationMethod:
        segment.rateEvidence?.minimumDurationMethod === "not_applicable" ||
        segment.rateEvidence?.minimumDurationMethod === "not_required" ||
        segment.rateEvidence?.minimumDurationMethod === "minimum_minutes"
          ? segment.rateEvidence.minimumDurationMethod
          : null,
      minimumClinicalMinutes: segment.rateEvidence?.minimumClinicalMinutes ?? null,
      roundingBoundary:
        segment.rateEvidence?.roundingBoundary === "not_applicable" ||
        segment.rateEvidence?.roundingBoundary === "service_day" ||
        segment.rateEvidence?.roundingBoundary === "segment"
          ? segment.rateEvidence.roundingBoundary
          : null,
      chargeCeilingMethod:
        segment.rateEvidence?.chargeCeilingMethod === "none" ||
        segment.rateEvidence?.chargeCeilingMethod === "lower_of_rate_and_usual_charge" ||
        segment.rateEvidence?.chargeCeilingMethod === "contract_maximum"
          ? segment.rateEvidence.chargeCeilingMethod
          : null,
      chargeCeilings: segment.appliedCeilings,
      // "verified" is claimed only for a resolved segment that produced an estimate from that evidence; an
      // unsupported/partial segment with evidence present but no estimate is not a verified quantity.
      quantityStatus:
        segment.quantityEvidence.length === 0
          ? "missing"
          : segment.status === "resolved"
            ? "verified"
            : "unverified",
      baseReimbursementCents: segment.baseReimbursementCents,
      reimbursementEstimateCents: segment.reimbursementEstimateCents,
      actualBilledChargeCents: null,
      reasonCodes: segment.reasonCodes,
    })),
    reimbursementEstimateTotalCents: assessment.reimbursementEstimateTotalCents,
    actualBilledChargeTotalCents: null,
    submissionAvailable: false,
  };
}

function rhcPricingRequiredInputs(reasonCode: string): readonly string[] {
  // The profile/residence mismatches each have their own remedy; the generic residence text below would
  // send the user to the wrong one (or, for the first two, to a rate that is not the problem).
  switch (reasonCode) {
    case "RHC_Q5001_REQUIRES_HOME_RESIDENCE":
      return [
        "Q5001 billing evidence prices a home residence: record Q5002 evidence for a facility residence, or correct the M5 residence",
      ];
    case "RHC_Q5002_REQUIRES_FACILITY_RESIDENCE":
      return [
        "Q5002 billing evidence prices an assisted-living facility residence: record the M5 facility residence, or use Q5001 evidence for a home residence",
      ];
    case "RHC_Q5002_REQUIRES_ASSISTED_LIVING":
      return [
        "Only an assisted-living facility is priced locally; this M5 residence is another facility kind and needs a reviewed pricing profile",
      ];
    case "RHC_DAILY_LOCAL_PROFILE_UNSUPPORTED":
      return [
        "Verified billing evidence coded Q5001 (home) or Q5002 (assisted living); no other local RHC code is priced",
      ];
    default:
      break;
  }
  if (reasonCode.includes("RESIDENCE") || reasonCode.includes("FACILITY_KIND")) {
    return [
      "An effective M5 patient residence covering every service day",
      "For facility residence, an active M40 facility classified as assisted living",
      "Verified local RHC coding and billed-charge evidence",
    ];
  }
  if (reasonCode.includes("OVERLAPPING") || reasonCode.includes("AMBIGUOUS")) {
    return ["Resolve conflicting or overlapping billing evidence before pricing"];
  }
  if (reasonCode.includes("PERIOD_INCOMPLETE") || reasonCode.includes("COVERAGE_GAP")) {
    return ["Verified billing evidence must cover every service date without gaps"];
  }
  return [
    "Verified locality, quality-reporting, charge, coding and daily RHC evidence",
    "A qualified payer-specific rate covering every service date",
  ];
}

function ircPricingRequiredInputs(reasonCode: string): readonly string[] {
  if (reasonCode.includes("FACILITY") || reasonCode.includes("STAY")) {
    return [
      "One current M37 arranged admission and hospital stay linked to this M6 IRC period",
      "Verified hospital identity and a continuous, supported episode service window",
      "Verified local IRC billing evidence and payer rate covering every service date",
    ];
  }
  if (reasonCode.includes("EPISODE") || reasonCode.includes("SEQUENCE")) {
    return [
      "A current M37 IRC episode with complete day sequence and no unsupported transfer or resumption",
      "Verified local IRC billing evidence and payer rate covering every service date",
    ];
  }
  return [
    "Verified M37 IRC episode and remote-stay evidence linked to the M6 inpatient-respite period",
    "Verified hospital facility identity, local coding evidence and payer rate for every service date",
  ];
}

function billingEvidenceReasonCode(result: {
  readonly status: string;
  readonly reasonCode?: string;
}): string {
  if (result.status === "verified") return "VERIFIED";
  if (result.status === "segmentation_required") {
    return "BILLING_EVIDENCE_SEGMENTATION_REQUIRED";
  }
  return result.reasonCode ?? "BILLING_EVIDENCE_UNRESOLVED";
}

function unresolvedPricingPreview(input: {
  readonly from: string;
  readonly to: string;
  readonly reasonCode: string;
  readonly requiredInputs: readonly string[];
  readonly serviceCategory?: AssemblyPreviewPricing["segments"][number]["serviceCategory"];
  readonly serviceLocationKind?: AssemblyPreviewPricing["segments"][number]["serviceLocationKind"];
  readonly status?: AssemblyPreviewPricing["status"];
  /** The instant the caller assessed at, when it has one (a preview read under locks); otherwise now. */
  readonly assessedAt?: string;
}): AssemblyPreviewPricing {
  // The single segment is a placeholder spanning the request, not an assessment: no day was priced, so it
  // does not "cover" the period. An ambiguous or unsupported outcome keeps its own segment status. The RATE
  // is called ambiguous only when the reason names a rate: an ambiguity from the billing evidence, the M6
  // level of care or the residence says nothing about the rate, so the rate stays "missing" there.
  const outcome =
    input.status === "ambiguous" || input.status === "unsupported" ? input.status : null;
  const rateOutcome =
    outcome === "ambiguous" && !/^(MEDICAID_)?RATE_/.test(input.reasonCode) ? null : outcome;
  return {
    status: input.status ?? "unresolved",
    assessedAt: input.assessedAt ?? new Date().toISOString(),
    coversRequestedPeriod: false,
    requiredInputs: input.requiredInputs,
    segments: [
      {
        serviceFrom: input.from,
        serviceTo: input.to,
        serviceCategory: input.serviceCategory ?? null,
        serviceLocationKind: input.serviceLocationKind ?? null,
        status: outcome ?? "unresolved",
        rateStatus: rateOutcome ?? "missing",
        unitBasis: null,
        rateCents: null,
        rateLocalityCode: null,
        rateEffectiveFrom: null,
        rateEffectiveTo: null,
        rateSourceKind: null,
        rateEvidenceVersion: null,
        methodologyVersion: null,
        pricingMethod: null,
        quantityConversionMethod: null,
        minimumDurationMethod: null,
        minimumClinicalMinutes: null,
        roundingBoundary: null,
        chargeCeilingMethod: null,
        chargeCeilings: [],
        quantityStatus: "missing",
        baseReimbursementCents: null,
        reimbursementEstimateCents: null,
        actualBilledChargeCents: null,
        reasonCodes: [input.reasonCode],
      },
    ],
    reimbursementEstimateTotalCents: null,
    actualBilledChargeTotalCents: null,
    submissionAvailable: false,
  };
}

function coverageRefusalCode(
  role: "medicaid" | "primary",
  resolution: CoverageForRange,
): string | null {
  if (resolution.status === "uniform") return null;
  if (role === "medicaid") {
    return {
      none: "MEDICAID_COVERAGE_NOT_IN_FORCE",
      changes: "MEDICAID_COVERAGE_CHANGED",
      ambiguous: "MEDICAID_COVERAGE_AMBIGUOUS",
    }[resolution.status];
  }
  return {
    none: "MEDICAID_PRIMARY_COVERAGE_MISSING",
    changes: "MEDICAID_PRIMARY_COVERAGE_CHANGED",
    ambiguous: "MEDICAID_PRIMARY_COVERAGE_AMBIGUOUS",
  }[resolution.status];
}

function payerPolicyReasonCode(reason: string): string {
  switch (reason) {
    case "rank_one_coverage_missing":
      return "MEDICAID_PRIMARY_COVERAGE_MISSING";
    case "tertiary_medicaid_unsupported":
      return "MEDICAID_TERTIARY_BILLING_UNSUPPORTED";
    case "coverage_identity_conflict":
      return "MEDICAID_COVERAGE_RESOLUTION_CONFLICT";
    case "medicare_hospice_is_primary":
      return "MEDICARE_PRIMARY_HOSPICE_RESPONSIBILITY";
    case "medicare_secondary_rb_format_unconfirmed":
      return "MEDICAID_SECONDARY_RB_FORMAT_UNVERIFIED";
    case "medicare_secondary_combined_format_unconfirmed":
      return "MEDICAID_SECONDARY_COMBINED_FORMAT_UNVERIFIED";
    case "third_party_liability_policy_unconfirmed":
      return "MEDICAID_TPL_POLICY_UNVERIFIED";
    default:
      return "MEDICAID_PAYER_RESPONSIBILITY_UNRESOLVED";
  }
}

function claimKindPreviews(
  medicaid: CoverageForRange,
  primary: CoverageForRange,
): AssemblyPreviewClaimKind[] {
  const kinds: AssembleClaimInput["kind"][] = ["hospice_only", "rb_only", "combined_hospice_rb"];
  if (medicaid.status !== "uniform" || primary.status !== "uniform") {
    const reasonCode =
      coverageRefusalCode("medicaid", medicaid) ?? coverageRefusalCode("primary", primary);
    return kinds.map((kind) => ({ kind, payerPolicy: "unresolved", reasonCode }));
  }
  return kinds.map((kind) => {
    const decision = evaluateMedicaidPayerResponsibility({
      claimKind: kind,
      medicaidCoverageId: medicaid.coverage.id,
      medicaidRank: medicaid.coverage.rank,
      primaryCoverageId: primary.coverage.id,
      primaryCoverageKind: primary.coverage.coverageKind,
      primaryRank: primary.coverage.rank,
    });
    return {
      kind,
      payerPolicy: decision.allowed ? "permitted" : "blocked",
      reasonCode: decision.allowed ? null : payerPolicyReasonCode(decision.reason),
    };
  });
}

/**
 * How the write path resolves a provider entity's CMS Certification Number (the control-number namespace,
 * D4). `provider_entity` is M1-owned — the table-ownership gate forbids this module's own Drizzle schema
 * from touching it, so the read lives at the composition root (outside every module's codePaths) and is
 * injected here, mirroring `CoverageResolverPort`'s "degrade with a precise message" posture when absent.
 */
export interface ProviderEntityCcnReader {
  ccnForProviderEntity(organizationId: string, providerEntityId: string): Promise<string | null>;
}

/** M40's canonical, merge-aware payer identity reader. A candidate UUID alone is never payer proof. */
export interface CanonicalPayerIdentityReader {
  resolvePayer(
    organizationId: string,
    canonicalPayerId: string,
  ): Promise<{
    id: string;
    displayName: string;
    kind: string;
    stateCode: string | null;
    status: "active" | "deactivated" | "provisional";
  } | null>;
  medicaidProgramClassifications?(
    organizationId: string,
    canonicalPayerId: string,
    serviceState: string,
    serviceFrom: string,
    serviceTo: string,
  ): Promise<readonly import("@chartwarden/mdm").MedicaidPayerProgramClassification[]>;
}
export interface TenantClearinghouseReadPort {
  selectedTenantRoute(organizationId: string): Promise<{
    source: "tenant" | "platform_env" | "none";
    vendor: string | null;
    status: string | null;
  }>;
}

/** M6-owned transaction-bound admission snapshot and row lock shared by claim cadence and LOC writes. */
export interface AdmissionCadenceReaderPort {
  previewSnapshotInTransaction?(
    transaction: unknown,
    organizationId: string,
    admissionId: string,
  ): Promise<{
    patientId: string;
    providerEntityId: string | null;
    admissionAt: Date | null;
    version?: number;
    locationId: string | null;
    serviceAddressState: string | null;
    dischargedAt: Date | null;
    status:
      | "referred"
      | "pending"
      | "notice_of_rights_acknowledged"
      | "active"
      | "on_hold"
      | "discharged"
      | "bereavement"
      | "closed";
    stayEndFacts: RbAdmissionSnapshot["stayEndFacts"];
  } | null>;
  cadenceSnapshotInTransaction(
    transaction: unknown,
    organizationId: string,
    admissionId: string,
  ): Promise<{
    patientId: string;
    providerEntityId: string | null;
    admissionAt: Date | null;
    version?: number;
    locationId: string | null;
    serviceAddressState: string | null;
    dischargedAt: Date | null;
    status:
      | "referred"
      | "pending"
      | "notice_of_rights_acknowledged"
      | "active"
      | "on_hold"
      | "discharged"
      | "bereavement"
      | "closed";
    stayEndFacts: RbAdmissionSnapshot["stayEndFacts"];
  } | null>;
  /** Current LOC rows on the same transaction, after cadenceSnapshotInTransaction has locked the admission. */
  periodsForAdmissionInTransaction?(
    transaction: unknown,
    organizationId: string,
    admissionId: string,
  ): Promise<
    ReadonlyArray<{
      id: string;
      version?: number;
      updatedAt?: Date;
      levelOfCare:
        | "routine_home_care"
        | "continuous_home_care"
        | "inpatient_respite_care"
        | "general_inpatient_care";
      effectiveAt: Date;
      endedAt: Date | null;
      facilityId: string | null;
      ipuBedAssignmentId: string | null;
    }>
  >;
}

/** Resolve state-specific adjustment TOBs through the registered MedicaidAdapter. */
export interface MedicaidAdjustmentAdapterResolverPort {
  adapterForState(state: string): {
    replacementTob(originalTob: string): string;
    voidTob(originalTob: string): string;
  } | null;
}

/** M6's `level_of_care_period` raw list (per-line assembly follow-up). `level_of_care_period` is M6-owned —
 * same "composition-root escape valve" posture as `ProviderEntityCcnReader` (the read lives outside every
 * module's codePaths: M6's `createAdmissionLocPeriodsReader`, bound in apps/backend/src/index.ts), injected here as a narrow port). `facilityId`/
 * `ipuBedAssignmentId` (place-of-service follow-up) are the same two pre-existing M6 columns, just now
 * also selected — M6's own write path does not populate them for IRC/GIP yet (a separate, pre-existing
 * M6-T04 gap — `changeLoc` hardcodes `facilityId: null`), so they read null in practice until that lands;
 * reading them regardless costs nothing and needs no further M24 change once M6 starts writing them. */
export interface LevelOfCarePeriodReaderPort {
  periodsForAdmission(
    organizationId: string,
    admissionId: string,
  ): Promise<
    ReadonlyArray<{
      id: string;
      levelOfCare:
        | "routine_home_care"
        | "continuous_home_care"
        | "inpatient_respite_care"
        | "general_inpatient_care";
      effectiveAt: Date;
      endedAt: Date | null;
      facilityId: string | null;
      ipuBedAssignmentId: string | null;
      version?: number;
      updatedAt?: Date;
    }>
  >;
}

/** `facility.kind` (M40) for a batch of facility ids (place-of-service follow-up). `facility` is
 * NON_ORG_SCOPED/M40-owned — same composition-root escape-valve posture as `LevelOfCarePeriodReaderPort`.
 * Batched (not per-id) so resolving a claim's LOC periods + residence never issues more than one query. */
export interface FacilityKindReaderPort {
  kindsFor(
    facilityIds: readonly string[],
  ): Promise<ReadonlyMap<string, PlaceOfServiceFacilityKind>>;
  /** M40-backed read on the M24 assembly/validation transaction when supported by the composition. */
  kindsForInTransaction?(
    transaction: unknown,
    facilityIds: readonly string[],
  ): Promise<ReadonlyMap<string, PlaceOfServiceFacilityKind>>;
}

/**
 * M40's LIVE `MdmEntityProvider` seam, narrowed to the one question an R&B arrangement asks it
 * (GAP-040): what is this nursing facility's canonical display name, right now, at contract time?
 *
 * `rb_arrangement.nf_facility_name_snapshot` is a SNAPSHOT — the name as it stood when the contract was
 * signed, deliberately frozen against later MDM renames, and surfaced verbatim through the read API. It
 * was written as the literal string "[unresolved — M40 facility resolver deferred]" on every create,
 * even though M40's provider has been registered over a Drizzle store at boot since M40 landed.
 *
 * Resolved through the SEAM rather than a direct `facility` read (the `FacilityKindReaderPort`
 * escape-valve above) because the seam chases `merged_into_id` (§7.2): a facility canonical that was
 * merged after the tenant picked it must snapshot the SURVIVOR's name, not a dead row's.
 */
export interface FacilityNameResolverPort {
  resolveFacility(
    orgId: string,
    id: string,
  ): Promise<{ readonly canonical: { readonly displayName: string } } | null>;
}

/** M5's LIVE `PatientAddressReader` seam. Local daily-RHC pricing requires one verified primary residence
 * span for the whole claim window: a home for Q5001 evidence, an M40 assisted-living facility for Q5002
 * evidence. A missing, overlapping, changing, or other-kind residence fails closed. */
export interface ResidenceReaderPort {
  residenceAt(
    organizationId: string,
    patientId: string,
    asOfDate: string,
  ): Promise<{ kind: PlaceOfServiceResidenceKind; facilityId: string | null } | null>;
  /** Transaction-bound effective residence history used to qualify local RHC service location. */
  residencesBetweenInTransaction(
    transaction: unknown,
    organizationId: string,
    patientId: string,
    from: string,
    to: string,
  ): Promise<
    readonly {
      addressId: string;
      kind: PlaceOfServiceResidenceKind;
      facilityId: string | null;
      effectiveFrom: string;
      effectiveTo: string | null;
    }[]
  >;
}

/** M8's LIVE `SignedEncountersReader` seam, narrowed to what claim assembly needs (backing-encounter
 * evidence for a line, not the full digest). Bound at the composition root via `getSeam`. Optional: an
 * absent binding degrades to zero linked encounters rather than blocking assembly — the LOC period is the
 * authoritative billing basis; encounter linkage is supplementary audit evidence, not a NOT-NULL input. */
export interface SignedEncounterWindowReaderPort {
  encountersInWindow(
    organizationId: string,
    patientId: string,
    from: string,
    to: string,
  ): Promise<
    ReadonlyArray<{
      encounterId: string;
      serviceDate: string;
      organizationId?: string;
      providerEntityId?: string | null;
      patientId?: string;
      admissionId?: string;
      status?: string;
      discipline?: string;
      signedAt?: string;
      startedAt?: string | null;
      endedAt?: string | null;
      timeSource?: "evv" | "clinician" | null;
      sourceVersion?: number;
      evvBracketState?: string;
    }>
  >;
}

const LOC_BY_M6_ENUM: Record<
  | "routine_home_care"
  | "continuous_home_care"
  | "inpatient_respite_care"
  | "general_inpatient_care",
  "RHC" | "CHC" | "IRC" | "GIP"
> = {
  routine_home_care: "RHC",
  continuous_home_care: "CHC",
  inpatient_respite_care: "IRC",
  general_inpatient_care: "GIP",
};

export function buildDrizzleM24WriteService(
  db: DbClient,
  outbox: WriteOutboxPort = NOOP_OUTBOX,
  cipher: CredentialCipherPort = UNBOUND_CIPHER,
  coverage?: CoverageResolverPort,
  ccnReader?: ProviderEntityCcnReader,
  locPeriodReader?: LevelOfCarePeriodReaderPort,
  signedEncounters?: SignedEncounterWindowReaderPort,
  facilityKindReader?: FacilityKindReaderPort,
  residenceReader?: ResidenceReaderPort,
  facilityNames?: FacilityNameResolverPort,
  /** S11: false when the state's gateway is not wired in this deployment (Oregon with no launch gateway). */
  isGatewayBound: (state: string) => boolean = () => true,
  admissionCadenceReader?: AdmissionCadenceReaderPort,
  adjustmentAdapters?: MedicaidAdjustmentAdapterResolverPort,
  medicareClaimReader?: () => Pick<ClaimReader, "medicareSecondaryContext">,
  canonicalPayerReader?: CanonicalPayerIdentityReader,
  tenantClearinghouseReader?: TenantClearinghouseReadPort,
  electionHistoryReader?: MedicaidElectionHistoryReader,
  ircPricingEpisodeReader?: IrcPricingEpisodeReader,
  gipPricingStayReader?: GipPricingStayReader,
  inHomeRespiteEvidenceReader?: InHomeRespiteEvidenceReaderPort,
): M24WriteService {
  const C = schema.medicaidClaim;
  const SUB = schema.medicaidSubmission;
  const ACK = schema.medicaidAcknowledgment;
  const VR = schema.medicaidValidationRun;
  const VRES = schema.medicaidValidationResult;
  const VOV = schema.medicaidValidationOverride;
  const RC = schema.medicaidValidationRuleConfig;
  const A = schema.rbArrangement;
  const RD = schema.rbDay;
  const TP = schema.stateMedicaidTradingPartnerCredential;
  const EC = schema.medicaidEligibilityCheck;
  const SH = schema.medicaidClaimStateHistory;
  const SPC = schema.medicaidStatePlanCode;
  const PA = schema.medicaidProgramAssignment;
  const EE = schema.medicaidEnrollmentEvidence;
  const PAE = schema.medicaidPayerAuthorizationEvent;
  const L = schema.medicaidClaimLine;
  const LE = schema.medicaidClaimLineEncounter;
  const RULES_BY_KEY = new Map(DEFAULT_MEDICAID_RULES.map((r) => [r.key, r]));

  async function loadClaim(tx: Tx, claimId: string, lockForUpdate = false) {
    const q = tx.select().from(C).where(eq(C.id, claimId)).limit(1);
    const rows = await (lockForUpdate ? q.for("update") : q);
    if (!rows[0]) throw new NotFoundError("medicaid claim not found");
    return rows[0];
  }

  async function buildReplacementPlan(
    tx: Tx,
    actor: M24Actor,
    requestedClaimId: string,
    options: {
      readonly lockForUpdate: boolean;
      readonly expectedVersion?: number | null;
      readonly allowPersistedReplacementReview?: boolean;
    },
  ) {
    const requested = await loadClaim(tx, requestedClaimId);
    if (
      (requested.replacesClaimId !== null &&
        (!options.allowPersistedReplacementReview || requested.tob !== "817")) ||
      (requested.replacesClaimId === null && (requested.tob === "817" || requested.tob === "818"))
    ) {
      throw new ConflictError(
        "MEDICAID_ADJUSTMENT_CHAIN_UNSUPPORTED",
        "Replacement reconstruction must target the original claim. A persisted adjustment cannot be used to start another replacement chain.",
      );
    }
    const originalBeforeLocks = requested.replacesClaimId
      ? await loadClaim(tx, requested.replacesClaimId)
      : requested;
    const originalId = originalBeforeLocks.id;
    if (!actor.providerEntityIds?.includes(originalBeforeLocks.providerEntityId)) {
      throw new ForbiddenError("the actor is not authorized for this Medicaid provider entity");
    }
    if (originalBeforeLocks.kind !== "rb_only") {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_KIND_UNSUPPORTED",
        "Internal replacement reconstruction currently supports separate Room & Board claims only. The original claim and its ownership remain unchanged.",
      );
    }
    if (originalBeforeLocks.medicareClaimId !== null) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_COB_UNSUPPORTED",
        "A Medicare-linked secondary claim cannot be reconstructed for Medicaid replacement preparation.",
      );
    }
    // Match the established lifecycle order used by validation and L2 abandonment: M24 claim first,
    // followed by M5, M6, arrangement, and ordered day rows. Assembly and the day reconciler do not
    // acquire an existing claim row after their owner-fact locks, so they cannot form a reverse edge.
    const original = options.lockForUpdate
      ? await loadClaim(tx, originalId, true)
      : await loadClaim(tx, originalId);
    if (
      original.version !== originalBeforeLocks.version ||
      original.providerEntityId !== originalBeforeLocks.providerEntityId ||
      original.patientId !== originalBeforeLocks.patientId ||
      original.admissionId !== originalBeforeLocks.admissionId ||
      original.patientPayerId !== originalBeforeLocks.patientPayerId ||
      original.rbArrangementId !== originalBeforeLocks.rbArrangementId
    ) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_SOURCE_CHANGED",
        "The original claim changed while replacement evidence was being resolved. Reload the claim and review a fresh preview.",
      );
    }
    if (options.expectedVersion !== undefined) assertVersion(original, options.expectedVersion);
    if (!coverage) {
      throw new DegradedError(
        "MEDICAID_COVERAGE_READER_UNBOUND",
        "replacement reconstruction requires M5's transaction-bound coverage reader",
      );
    }
    if (!admissionCadenceReader?.cadenceSnapshotInTransaction) {
      throw new DegradedError(
        "MEDICAID_ADMISSION_CADENCE_READER_UNBOUND",
        "replacement reconstruction requires M6's transaction-bound admission reader",
      );
    }
    if (!admissionCadenceReader.periodsForAdmissionInTransaction) {
      throw new DegradedError(
        "MEDICAID_LOC_PERIOD_TRANSACTION_READER_UNBOUND",
        "replacement reconstruction requires M6's transaction-bound level-of-care reader",
      );
    }

    // Existing-claim lifecycle order: M24 claim -> M5 coverage -> M6 admission/LOC -> arrangement -> day rows.
    const payerSnapshot = await coverage.claimCoverageSnapshotInTransaction(tx, {
      organizationId: actor.organizationId,
      patientId: original.patientId,
      from: day(original.serviceFrom),
      to: day(original.serviceTo),
    });
    const medicaidCoverage = requireUniformClaimCoverage(payerSnapshot.medicaid, "medicaid");
    const primaryCoverage = requireUniformClaimCoverage(payerSnapshot.primary, "primary");
    assertMedicaidPayerResponsibility(original.kind, medicaidCoverage, primaryCoverage);
    const lifecycleIssue = patientLifecycleServiceRangeIssue(
      payerSnapshot.patientLifecycle,
      day(original.serviceTo),
    );
    if (lifecycleIssue) throw new ConflictError(lifecycleIssue.code, lifecycleIssue.message);
    const admission = await admissionCadenceReader.cadenceSnapshotInTransaction(
      tx,
      actor.organizationId,
      original.admissionId,
    );
    if (
      !admission ||
      admission.patientId !== original.patientId ||
      admission.providerEntityId !== original.providerEntityId
    ) {
      throw new ConflictError(
        "MEDICAID_ADMISSION_IDENTITY_MISMATCH",
        "The original claim's patient, provider, and admission identity could not be verified.",
      );
    }
    const admissionIssue = admissionServiceRangeIssue(admission, day(original.serviceTo));
    if (admissionIssue) throw new ConflictError(admissionIssue.code, admissionIssue.message);
    const periods = await admissionCadenceReader.periodsForAdmissionInTransaction(
      tx,
      actor.organizationId,
      original.admissionId,
    );
    if (medicaidCoverage.id !== original.patientPayerId) {
      throw new ConflictError(
        "MEDICAID_COVERAGE_CHANGED",
        "The original claim's Medicaid coverage is no longer the coverage resolved for its service period.",
      );
    }
    if (original.serviceState !== admission.serviceAddressState?.trim().toUpperCase()) {
      throw new ConflictError(
        "MEDICAID_SERVICE_JURISDICTION_UNRESOLVED",
        "The original claim's service jurisdiction no longer matches the admission's service address.",
      );
    }
    const serviceFrom = day(original.serviceFrom);
    const serviceTo = day(original.serviceTo);
    if (!original.statePlanCodeId || !original.statePlanCodeSnapshot) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_STATE_PLAN_SNAPSHOT_MISSING",
        "The original claim has no state-plan snapshot for its historical service period.",
      );
    }
    const statePlanRows = await tx
      .select({ id: SPC.id, planCode: SPC.planCode })
      .from(SPC)
      .where(
        and(
          eq(SPC.id, original.statePlanCodeId),
          eq(SPC.stateCode, original.serviceState),
          eq(SPC.isStateDefault, true),
          lte(SPC.effectiveFrom, new Date(`${serviceFrom}T00:00:00.000Z`)),
          or(
            isNull(SPC.effectiveTo),
            gte(SPC.effectiveTo, new Date(`${serviceFrom}T00:00:00.000Z`)),
          ),
        ),
      )
      .limit(1);
    if (
      statePlanRows.length !== 1 ||
      statePlanRows[0]!.planCode !== original.statePlanCodeSnapshot
    ) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_STATE_PLAN_SNAPSHOT_STALE",
        "The historical state-plan snapshot no longer matches the authoritative catalog for the claim's service date.",
      );
    }
    const programRows = await tx
      .select({
        id: PA.id,
        programKind: PA.programKind,
        canonicalPayerId: PA.canonicalPayerId,
        status: PA.status,
        effectiveFrom: PA.effectiveFrom,
        effectiveTo: PA.effectiveTo,
      })
      .from(PA)
      .where(
        and(
          eq(PA.organizationId, actor.organizationId),
          eq(PA.patientId, original.patientId),
          eq(PA.patientPayerId, medicaidCoverage.id),
          eq(PA.admissionId, original.admissionId),
          eq(PA.providerEntityId, original.providerEntityId),
          eq(PA.serviceState, original.serviceState),
          lte(PA.effectiveFrom, serviceTo),
          or(isNull(PA.effectiveTo), gte(PA.effectiveTo, serviceFrom)),
        ),
      )
      .orderBy(PA.effectiveFrom, PA.id)
      .for("share");
    const programResolution = resolveProgramResponsibility(
      programRows.map((row) => ({
        id: row.id,
        programKind: row.programKind as
          | "ffs_open_card"
          | "managed_care"
          | "other_managed_care"
          | "unsupported",
        canonicalPayerId: row.canonicalPayerId,
        status: row.status,
        effectiveFrom: day(row.effectiveFrom),
        effectiveTo: row.effectiveTo ? day(row.effectiveTo) : null,
      })),
      serviceFrom,
      serviceTo,
    );
    const programSnapshot = original.programResolutionSnapshot as {
      status?: unknown;
      assignmentIds?: unknown;
      payerSnapshot?: { id?: unknown; kind?: unknown; stateCode?: unknown } | null;
    } | null;
    if (
      programResolution.status !== "verified" ||
      programResolution.assignmentIds.length !== 1 ||
      programResolution.assignmentIds[0] !== original.programAssignmentId ||
      programResolution.canonicalPayerId !== original.canonicalPayerId ||
      programResolution.programKind !== original.medicaidProgramKind ||
      programSnapshot?.status !== "verified" ||
      !Array.isArray(programSnapshot.assignmentIds) ||
      programSnapshot.assignmentIds.length !== 1 ||
      programSnapshot.assignmentIds[0] !== programResolution.assignmentIds[0] ||
      programSnapshot.payerSnapshot?.id !== programResolution.canonicalPayerId ||
      programSnapshot.payerSnapshot?.kind !== "medicaid" ||
      programSnapshot.payerSnapshot?.stateCode !== original.serviceState
    ) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_PROGRAM_IDENTITY_CHANGED",
        "The original claim's verified payer program no longer matches current assignment evidence for its service period.",
      );
    }
    if (!canonicalPayerReader) {
      throw new DegradedError(
        "MEDICAID_CANONICAL_PAYER_READER_UNBOUND",
        "replacement reconstruction requires M40's canonical payer identity reader",
      );
    }
    const canonicalPayer = await canonicalPayerReader.resolvePayer(
      actor.organizationId,
      programResolution.canonicalPayerId,
    );
    if (
      !canonicalPayer ||
      canonicalPayer.kind !== "medicaid" ||
      canonicalPayer.stateCode !== original.serviceState ||
      canonicalPayer.status !== "active"
    ) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_CANONICAL_PAYER_UNRESOLVED",
        "The current canonical Medicaid payer identity is missing, inactive, or does not match the claim's service state.",
      );
    }
    if (!canonicalPayerReader.medicaidProgramClassifications) {
      throw new DegradedError(
        "MEDICAID_PAYER_CLASSIFICATION_READER_UNBOUND",
        "replacement reconstruction requires M40's verified payer-program classification reader",
      );
    }
    const classifications = await canonicalPayerReader.medicaidProgramClassifications(
      actor.organizationId,
      canonicalPayer.id,
      original.serviceState,
      serviceFrom,
      serviceTo,
    );
    const classification = qualifyMedicaidProgramClassification(
      classifications,
      programResolution.programKind,
      canonicalPayer.id,
      original.serviceState,
      serviceFrom,
      serviceTo,
    );
    if (!classification.qualified) {
      throw new ConflictError(
        classification.reasonCode,
        "Current verified payer-program classification does not support this claim's complete historical service period.",
      );
    }
    if (original.state !== "PAID") {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_REMITTANCE_REQUIRED",
        "Replacement preparation requires a recorded M25 paid outcome. A technical acknowledgment or an uncertain, rejected, denied, or pending claim does not establish adjudication.",
      );
    }
    const paidHistory = await tx
      .select({ id: SH.id })
      .from(SH)
      .where(
        and(
          eq(SH.organizationId, actor.organizationId),
          eq(SH.medicaidClaimId, original.id),
          eq(SH.fromState, "ACK_ACCEPTED"),
          eq(SH.toState, "PAID"),
          eq(SH.triggerSource, "consumer"),
          eq(SH.reason, "remittance_paid"),
        ),
      )
      .limit(1);
    if (paidHistory.length === 0) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_REMITTANCE_EVIDENCE_MISSING",
        "The original claim has no matching M25 remittance history. Reconcile its financial evidence before replacement preparation.",
      );
    }
    const successfulSubmissions = await tx
      .select({ submittedAt: SUB.submittedAt })
      .from(SUB)
      .where(
        and(
          eq(SUB.organizationId, actor.organizationId),
          eq(SUB.medicaidClaimId, original.id),
          inArray(SUB.result, ["accepted_sync", "pending_async"]),
        ),
      )
      .limit(5);
    if (!successfulSubmissions.some((submission) => submission.submittedAt !== null)) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_SUBMISSION_EVIDENCE_MISSING",
        "The original claim has no completed outbound submission record. A remittance history row alone does not establish the required submission provenance.",
      );
    }
    const recoupments = await tx
      .select({ id: SH.id })
      .from(SH)
      .where(
        and(
          eq(SH.organizationId, actor.organizationId),
          eq(SH.medicaidClaimId, original.id),
          sql`${SH.reason} LIKE 'remittance_recouped:%'`,
        ),
      )
      .limit(1);
    if (recoupments.length > 0) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_FINANCIAL_RECONCILIATION_REQUIRED",
        "M25 recorded a remittance recoupment. Resolve the financial reconciliation before preparing a replacement.",
      );
    }

    const adapter = adjustmentAdapters?.adapterForState(original.serviceState) ?? null;
    if (!adapter) {
      throw new DegradedError(
        "MEDICAID_ADJUSTMENT_ADAPTER_UNAVAILABLE",
        `no Medicaid adapter is available to derive the replacement TOB for ${original.serviceState}`,
      );
    }
    let replacementTob: string;
    try {
      replacementTob = adapter.replacementTob(original.tob);
    } catch {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_TOB_UNSUPPORTED",
        "The configured Medicaid adapter does not define a replacement bill type for this original claim.",
      );
    }
    if (!/^\d{3,4}$/.test(replacementTob)) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_TOB_UNSUPPORTED",
        "The configured Medicaid adapter returned an invalid replacement bill type.",
      );
    }
    // M24's persisted adjustment constraint currently allows only the institutional replacement family.
    // Keep adapter derivation authoritative and refuse a new family until its schema/validator contract lands.
    if (replacementTob !== "817") {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_TOB_SCHEMA_UNSUPPORTED",
        "The adapter-derived replacement bill type is outside M24's currently supported local adjustment schema.",
      );
    }

    if (original.replacesClaimId !== null || original.replacedByClaimId !== null) {
      throw new ConflictError(
        "MEDICAID_ADJUSTMENT_CHAIN_UNSUPPORTED",
        "This claim is already part of a completed or unresolved adjustment chain.",
      );
    }
    const related = await tx
      .select({ id: C.id, state: C.state })
      .from(C)
      .where(and(eq(C.organizationId, actor.organizationId), eq(C.replacesClaimId, original.id)))
      .orderBy(C.createdAt, C.id)
      .limit(21);
    const abandonedIds = related.filter((row) => row.state === "ABANDONED").map((row) => row.id);
    const activeIds = related.filter((row) => row.state !== "ABANDONED").map((row) => row.id);
    if (abandonedIds.length > 0) {
      const cancelHistory = await tx
        .select({ medicaidClaimId: SH.medicaidClaimId, reason: SH.reason })
        .from(SH)
        .where(
          and(
            eq(SH.organizationId, actor.organizationId),
            inArray(SH.medicaidClaimId, abandonedIds),
            sql`${SH.reason} LIKE 'adjustment_cancelled_pre_submission:%'`,
          ),
        );
      const safelyCancelled = new Set(cancelHistory.map((row) => row.medicaidClaimId));
      const [priorSubmissions, priorAcknowledgments] = await Promise.all([
        tx
          .select({ medicaidClaimId: SUB.medicaidClaimId })
          .from(SUB)
          .where(
            and(
              eq(SUB.organizationId, actor.organizationId),
              inArray(SUB.medicaidClaimId, abandonedIds),
            ),
          ),
        tx
          .select({ medicaidClaimId: ACK.medicaidClaimId })
          .from(ACK)
          .where(
            and(
              eq(ACK.organizationId, actor.organizationId),
              inArray(ACK.medicaidClaimId, abandonedIds),
            ),
          ),
      ]);
      const externallyVisible = new Set([
        ...priorSubmissions.map((row) => row.medicaidClaimId),
        ...priorAcknowledgments.map((row) => row.medicaidClaimId),
      ]);
      const unsafeAbandoned = abandonedIds.filter(
        (id) => !safelyCancelled.has(id) || externallyVisible.has(id),
      );
      if (unsafeAbandoned.length > 0) activeIds.push(...unsafeAbandoned);
    }
    if (activeIds.length > 0) {
      throw new ConflictError(
        "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS",
        "An uncancelled replacement or void draft already references this claim. Review its adjustment lineage before preparing another.",
      );
    }
    if (related.length > 20) {
      throw new ConflictError(
        "MEDICAID_ADJUSTMENT_LINEAGE_LIMIT_EXCEEDED",
        "The adjustment history exceeds the supported local review limit.",
      );
    }

    if (!original.rbArrangementId || original.rbDayCountSnapshot === null) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_RB_SNAPSHOT_MISSING",
        "The original Room & Board claim does not contain a complete arrangement and day-count snapshot.",
      );
    }
    const arrangementQuery = tx
      .select()
      .from(A)
      .where(and(eq(A.organizationId, actor.organizationId), eq(A.id, original.rbArrangementId)))
      .limit(1);
    const arrangementRows = options.lockForUpdate
      ? await arrangementQuery.for("update")
      : await arrangementQuery;
    const arrangement = arrangementRows[0];
    if (!arrangement) throw new NotFoundError("R&B arrangement not found");
    const arrangementProblem = arrangementIssue(
      arrangement,
      actor.organizationId,
      original.patientId,
      original.providerEntityId,
      day(original.serviceFrom),
      day(original.serviceTo),
    );
    if (arrangementProblem)
      throw new ConflictError(arrangementProblem.code, arrangementProblem.message);

    const originalLines = await tx
      .select()
      .from(L)
      .where(
        and(
          eq(L.organizationId, actor.organizationId),
          eq(L.providerEntityId, original.providerEntityId),
          eq(L.medicaidClaimId, original.id),
        ),
      )
      .orderBy(L.lineNumber);
    if (originalLines.length === 0 || originalLines.length > 5_000) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_LINE_SET_UNSUPPORTED",
        "The original claim does not have a bounded, complete Room & Board line set for reconstruction.",
      );
    }
    const originalLineIds = originalLines.map((line) => line.id);
    const relatedDayIds = [
      ...new Set(originalLines.flatMap((line) => (line.rbDayId ? [line.rbDayId] : []))),
    ];
    const dayScopes = [
      and(
        eq(RD.patientId, original.patientId),
        gte(RD.serviceDate, new Date(`${day(original.serviceFrom)}T00:00:00.000Z`)),
        lte(RD.serviceDate, new Date(`${day(original.serviceTo)}T00:00:00.000Z`)),
      ),
      inArray(RD.medicaidClaimLineId, originalLineIds),
      ...(relatedDayIds.length > 0 ? [inArray(RD.id, relatedDayIds)] : []),
    ];
    const dayQuery = tx
      .select()
      .from(RD)
      .where(and(eq(RD.organizationId, actor.organizationId), or(...dayScopes)))
      .orderBy(RD.serviceDate, RD.id);
    const dayRows = options.lockForUpdate ? await dayQuery.for("update") : await dayQuery;
    if (dayRows.length > 5_000) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_DAY_SET_LIMIT_EXCEEDED",
        "The Room & Board evidence set exceeds the supported replacement review limit.",
      );
    }

    const completeness = evaluateRbDayCompleteness({
      arrangement,
      organizationId: actor.organizationId,
      patientId: original.patientId,
      providerEntityId: original.providerEntityId,
      serviceFrom: day(original.serviceFrom),
      serviceTo: day(original.serviceTo),
      periods,
      dayRows,
      admission,
      ownClaimLineIds: new Set(originalLineIds),
    });
    const plan = planRbReplacementLines({
      predecessorId: original.id,
      organizationId: actor.organizationId,
      providerEntityId: original.providerEntityId,
      storedLines: originalLines.map((line) => ({
        id: line.id,
        lineNumber: line.lineNumber,
        serviceDate: day(line.serviceDate),
        revenueCode: line.revenueCode,
        qCode: line.qCode,
        levelOfCare: line.levelOfCare,
        units: line.units,
        rateAtAssemblyCents: line.rateAtAssemblyCents,
        chargesCents: line.chargesCents,
        isRb: line.isRb,
        rbDayId: line.rbDayId ?? null,
        locPeriodId: line.locPeriodId,
        locationId: line.locationId ?? null,
        medicaidClaimId: line.medicaidClaimId,
        providerEntityId: line.providerEntityId,
        organizationId: line.organizationId,
      })),
      dayRows: dayRows.map((row) => ({
        id: row.id,
        serviceDate: day(row.serviceDate),
        status: row.status,
        locOfDay: row.locOfDay,
        locPeriodIdSnapshot: row.locPeriodIdSnapshot,
        perDiemCentsSnapshot: row.perDiemCentsSnapshot,
        locationId: row.locationId ?? null,
        medicaidClaimLineId: row.medicaidClaimLineId ?? null,
        version: row.version,
      })),
      expectedEligibleDates: [
        ...completeness.claimableServiceDates,
        ...completeness.missingExpectedDays,
      ],
    });

    const blockers: { code: string; message: string }[] = [];
    const block = (code: string, message: string) => blockers.push({ code, message });
    if (originalLines.some((line) => !line.isRb)) {
      block(
        "MEDICAID_REPLACEMENT_KIND_UNSUPPORTED",
        "Internal replacement reconstruction currently supports separate Room & Board claims only.",
      );
    }
    if (original.rbDayCountSnapshot !== originalLines.filter((line) => line.isRb).length) {
      block(
        "MEDICAID_REPLACEMENT_RB_SNAPSHOT_MISMATCH",
        "The original Room & Board line set does not match its saved day-count snapshot.",
      );
    }
    if (!plan.ownershipConsistent) {
      block(
        "MEDICAID_REPLACEMENT_OWNERSHIP_INCONSISTENT",
        "The original claim lines and currently owned Room & Board days do not form one complete, unique ownership footprint.",
      );
    }
    if (completeness.missingExpectedDayCount > 0) {
      block(
        "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION",
        "An authoritative eligible Room & Board day has not been materialized. Reconcile the day records before replacement preparation.",
      );
    }
    if (completeness.assignedDayCount > 0) {
      block(
        "MEDICAID_RB_DAYS_ALREADY_ASSIGNED",
        "An expected Room & Board day belongs to a different claim and cannot be included in this replacement proposal.",
      );
    }
    if (completeness.unresolvedDayCount > 0) {
      block(
        "MEDICAID_RB_DAY_COMPLETENESS_UNRESOLVED",
        "Current clinical, arrangement, or Room & Board evidence does not establish a complete replacement day set.",
      );
    }
    if (!plan.daySetUnchanged) {
      block(
        "MEDICAID_REPLACEMENT_DAY_SET_CHANGE_UNQUALIFIED",
        "This local preparation currently requires the corrected proposal to retain the original Room & Board service-day set. Added or removed days remain under the original owner's reservation until a qualified completion workflow exists.",
      );
    }
    if (plan.unresolvedDates.length > 0) {
      block(
        "MEDICAID_REPLACEMENT_SOURCE_PRICING_UNRESOLVED",
        "Current Room & Board day classification or per-diem snapshot is unavailable for one or more expected dates. Reconcile the source day evidence before preparing a replacement.",
      );
    }

    const childRows = await tx
      .select({ id: C.id, state: C.state })
      .from(C)
      .where(and(eq(C.organizationId, actor.organizationId), eq(C.replacesClaimId, original.id)))
      .orderBy(C.createdAt, C.id)
      .limit(21);
    let persistedSuccessor: { id: string; state: string } | null = null;
    if (requested.replacesClaimId === original.id) {
      persistedSuccessor = { id: requested.id, state: requested.state };
      if (
        requested.tob !== replacementTob ||
        requested.state === "ABANDONED" ||
        requested.rbArrangementId !== original.rbArrangementId
      ) {
        block(
          "MEDICAID_REPLACEMENT_DRAFT_STALE",
          "The persisted local replacement draft is cancelled or no longer matches the current replacement reconstruction.",
        );
      }
      const persistedLines = await tx
        .select()
        .from(L)
        .where(
          and(
            eq(L.organizationId, actor.organizationId),
            eq(L.providerEntityId, requested.providerEntityId),
            eq(L.medicaidClaimId, requested.id),
          ),
        )
        .orderBy(L.lineNumber);
      const persistedRepresentationMatches =
        persistedLines.length === plan.proposedLines.length &&
        persistedLines.every((line, index) => {
          const proposed = plan.proposedLines[index];
          return (
            proposed !== undefined &&
            line.isRb &&
            line.rbDayId === proposed.rbDayId &&
            day(line.serviceDate) === proposed.serviceDate &&
            line.revenueCode === proposed.revenueCode &&
            line.qCode === proposed.qCode &&
            line.levelOfCare === proposed.levelOfCare &&
            line.units === proposed.units &&
            line.rateAtAssemblyCents === proposed.rateAtAssemblyCents &&
            line.chargesCents === proposed.chargesCents &&
            line.locPeriodId === proposed.locPeriodId &&
            (line.locationId ?? null) === proposed.locationId
          );
        });
      if (!persistedRepresentationMatches) {
        block(
          "MEDICAID_REPLACEMENT_DRAFT_STALE",
          "The stored replacement lines no longer match a complete reconstruction from current authoritative facts.",
        );
      }
    } else {
      const activeChildren = childRows.filter((row) => row.state !== "ABANDONED");
      if (childRows.length > 20) {
        block(
          "MEDICAID_ADJUSTMENT_LINEAGE_LIMIT_EXCEEDED",
          "The adjustment history exceeds the supported local review limit.",
        );
      }
      const abandonedChildren = childRows
        .filter((row) => row.state === "ABANDONED")
        .map((row) => row.id);
      if (abandonedChildren.length > 0) {
        const [cancelHistory, priorSubmissions, priorAcknowledgments] = await Promise.all([
          tx
            .select({ medicaidClaimId: SH.medicaidClaimId })
            .from(SH)
            .where(
              and(
                eq(SH.organizationId, actor.organizationId),
                inArray(SH.medicaidClaimId, abandonedChildren),
                sql`${SH.reason} LIKE 'adjustment_cancelled_pre_submission:%'`,
              ),
            ),
          tx
            .select({ medicaidClaimId: SUB.medicaidClaimId })
            .from(SUB)
            .where(
              and(
                eq(SUB.organizationId, actor.organizationId),
                inArray(SUB.medicaidClaimId, abandonedChildren),
              ),
            ),
          tx
            .select({ medicaidClaimId: ACK.medicaidClaimId })
            .from(ACK)
            .where(
              and(
                eq(ACK.organizationId, actor.organizationId),
                inArray(ACK.medicaidClaimId, abandonedChildren),
              ),
            ),
        ]);
        const safelyCancelled = new Set(cancelHistory.map((row) => row.medicaidClaimId));
        const externalEffects = new Set([
          ...priorSubmissions.map((row) => row.medicaidClaimId),
          ...priorAcknowledgments.map((row) => row.medicaidClaimId),
        ]);
        for (const id of abandonedChildren) {
          if (!safelyCancelled.has(id) || externalEffects.has(id)) {
            activeChildren.push({ id, state: "ABANDONED" });
          }
        }
      }
      if (activeChildren.length > 0) {
        persistedSuccessor =
          activeChildren.length === 1
            ? { id: activeChildren[0]!.id, state: activeChildren[0]!.state }
            : null;
        block(
          "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS",
          "An uncancelled replacement or void draft already references this claim. Review its adjustment lineage.",
        );
      }
    }

    const originalLinesView: ReplacementPreviewLine[] = originalLines.map((line) => ({
      lineNumber: line.lineNumber,
      serviceDate: day(line.serviceDate),
      revenueCode: line.revenueCode,
      qCode: line.qCode,
      levelOfCare: line.levelOfCare,
      units: line.units,
      rateAtAssemblyCents: line.rateAtAssemblyCents,
      chargesCents: line.chargesCents,
      rbDayId: line.rbDayId ?? null,
    }));
    const proposedLinesView: ReplacementPreviewLine[] = plan.proposedLines.map((line) => ({
      lineNumber: line.lineNumber,
      serviceDate: line.serviceDate,
      revenueCode: line.revenueCode,
      qCode: line.qCode,
      levelOfCare: line.levelOfCare,
      units: line.units,
      rateAtAssemblyCents: line.rateAtAssemblyCents,
      chargesCents: line.chargesCents,
      rbDayId: line.rbDayId,
    }));
    const digestFacts = {
      original: {
        id: original.id,
        version: original.version,
        state: original.state,
        providerEntityId: original.providerEntityId,
        patientId: original.patientId,
        patientPayerId: original.patientPayerId,
        admissionId: original.admissionId,
        serviceState: original.serviceState,
        serviceFrom: day(original.serviceFrom),
        serviceTo: day(original.serviceTo),
        programResolutionSnapshot: original.programResolutionSnapshot,
        rbArrangementId: original.rbArrangementId,
        rbDayCountSnapshot: original.rbDayCountSnapshot,
      },
      coverage: [
        coverageResolutionKey(payerSnapshot.medicaid),
        coverageResolutionKey(payerSnapshot.primary),
      ],
      program: {
        assignmentIds: programResolution.assignmentIds,
        programKind: programResolution.programKind,
        canonicalPayerId: canonicalPayer.id,
        payerDisplayName: canonicalPayer.displayName,
        classification: {
          id: classification.classification.id,
          classification: classification.classification.classification,
          effectiveFrom: classification.classification.effectiveFrom,
          effectiveTo: classification.classification.effectiveTo,
          verificationStatus: classification.classification.verificationStatus,
          sourceKind: classification.classification.sourceKind,
          sourceReference: classification.classification.sourceReference,
        },
      },
      statePlan: { id: statePlanRows[0]!.id, planCode: statePlanRows[0]!.planCode },
      admission: { version: admission.version ?? null, stayEndFacts: admission.stayEndFacts },
      periods: periods.map((period) => ({
        id: period.id,
        version: period.version ?? null,
        levelOfCare: period.levelOfCare,
        effectiveAt: period.effectiveAt.toISOString(),
        endedAt: period.endedAt?.toISOString() ?? null,
      })),
      arrangement: {
        id: arrangement.id,
        version: arrangement.version,
        state: arrangement.state,
        effectiveFrom: day(arrangement.effectiveFrom),
        effectiveTo: dayN(arrangement.effectiveTo),
      },
      lines: originalLines.map((line) => ({
        id: line.id,
        lineNumber: line.lineNumber,
        serviceDate: day(line.serviceDate),
        revenueCode: line.revenueCode,
        qCode: line.qCode,
        levelOfCare: line.levelOfCare,
        units: line.units,
        rateAtAssemblyCents: line.rateAtAssemblyCents,
        chargesCents: line.chargesCents,
        isRb: line.isRb,
        rbDayId: line.rbDayId ?? null,
        locPeriodId: line.locPeriodId,
        locationId: line.locationId ?? null,
      })),
      days: dayRows
        .map((row) => ({
          id: row.id,
          serviceDate: day(row.serviceDate),
          status: row.status,
          locOfDay: row.locOfDay,
          locPeriodIdSnapshot: row.locPeriodIdSnapshot,
          perDiemCentsSnapshot: row.perDiemCentsSnapshot,
          locationId: row.locationId ?? null,
          medicaidClaimLineId: row.medicaidClaimLineId ?? null,
          version: row.version,
        }))
        .sort((a, b) => a.serviceDate.localeCompare(b.serviceDate) || a.id.localeCompare(b.id)),
      expectedDates: [...completeness.claimableServiceDates].sort(),
      replacementTob,
    };
    const previewDigest = createHash("sha256").update(JSON.stringify(digestFacts)).digest("hex");
    const view: ReplacementPreviewView = {
      status: blockers.length === 0 ? "reviewable" : "blocked",
      originalClaimId: original.id,
      originalVersion: original.version,
      originalState: original.state,
      replacementTob,
      previewDigest: blockers.length === 0 ? previewDigest : null,
      externalQualification: "not_qualified",
      originalLines: originalLinesView,
      proposedLines: proposedLinesView,
      originalChargesCents: originalLines.length
        ? originalLines.reduce((total, line) => total + line.chargesCents, 0)
        : null,
      originalPaidAmountCents: null,
      proposedChargesCents: plan.proposedLines.length
        ? plan.proposedLines.reduce((total, line) => total + line.chargesCents, 0)
        : null,
      retainedDays: plan.retainedDays,
      removedDays: plan.removedDays,
      addedDays: plan.addedDays,
      unresolvedDates: plan.unresolvedDates,
      changedLines: plan.changedLines,
      blockers: blockers.slice(0, 30),
      persistedSuccessor,
    };
    return {
      original,
      arrangement,
      dayRows,
      completeness,
      plan,
      view,
      replacementTob,
      programResolution,
      canonicalPayer,
      statePlan: statePlanRows[0]!,
    };
  }

  async function facilityKindsInTransaction(
    tx: Tx,
    spans: readonly { facilityId: string | null }[],
  ): Promise<ReadonlyMap<string, PlaceOfServiceFacilityKind>> {
    const ids = [...new Set(spans.flatMap((span) => (span.facilityId ? [span.facilityId] : [])))];
    // Pricing reads M40 only through the locked, status-filtered in-transaction method; without it no
    // facility kind is known and a facility residence fails closed (RHC_FACILITY_KIND_UNRESOLVED).
    if (ids.length === 0 || !facilityKindReader?.kindsForInTransaction) return new Map();
    return facilityKindReader.kindsForInTransaction(tx, ids);
  }

  /**
   * GAP-040 — resolve the NF's canonical display name for the contract snapshot. FAILS the write when
   * the resolver is unbound or the id resolves to nothing: an R&B arrangement names a real nursing
   * facility the agency has a pass-through contract with, and a snapshot that says anything other than
   * that facility's name is worse than no arrangement at all — it is surfaced verbatim on the
   * arrangement view and read as the contracted party. A placeholder is not a degraded answer here, it
   * is a wrong one.
   */
  async function resolveNfFacilityName(orgId: string, facilityMdmId: string): Promise<string> {
    if (!facilityNames) {
      throw new DegradedError(
        "MDM_FACILITY_RESOLVER_UNBOUND",
        "the NF facility name cannot be snapshotted — M40's MdmEntityProvider is not bound",
      );
    }
    const resolved = await facilityNames.resolveFacility(orgId, facilityMdmId);
    if (!resolved) {
      throw new ChartWardenError(
        "NF_FACILITY_NOT_FOUND",
        `no M40 facility resolves for '${facilityMdmId}' — pick the facility from the master-data list`,
        422,
      );
    }
    return resolved.canonical.displayName;
  }
  function assertVersion(row: { version: number }, expected: number | null): void {
    if (expected !== null && row.version !== expected) {
      throw new StaleVersionError("the If-Match version is stale; reload and retry");
    }
  }
  async function recordHistory(
    tx: Tx,
    orgId: string,
    claimId: string,
    fromState: (typeof C.state.enumValues)[number] | null,
    toState: (typeof C.state.enumValues)[number],
    actorMembershipId: string,
    reason: string | null,
  ): Promise<void> {
    await tx.insert(SH).values({
      organizationId: orgId,
      medicaidClaimId: claimId,
      fromState,
      toState,
      reason,
      triggerSource: "user",
      actorMembershipId,
    });
  }

  async function releaseRbDaysForAbandonedDraft(
    tx: Tx,
    actor: M24Actor,
    claim: typeof C.$inferSelect,
    lines: (typeof L.$inferSelect)[],
    input: import("./write-service").AbandonClaimInput,
  ): Promise<import("./write-service").RbDayReleaseSummary> {
    const reason = input.reason;
    const rbLines = lines.filter((line) => line.isRb);
    if (!new Set(["DRAFT", "FAILED_VALIDATION", "READY"]).has(claim.state)) {
      throw new ConflictError(
        "MEDICAID_RB_ABANDONMENT_STATE_UNSUPPORTED",
        "Room & Board reservations can be released only from a never-submitted draft state. Submitted, rejected, replaced, voided, or unresolved claims require the established lifecycle reconciliation path.",
      );
    }
    if (!actor.providerEntityIds?.includes(claim.providerEntityId)) {
      throw new ForbiddenError("the actor is not authorized for this Medicaid provider entity");
    }
    if (input.expectedVersion === null) {
      throw new ConflictError(
        "MEDICAID_CLAIM_VERSION_REQUIRED",
        "Reload the Room & Board draft and provide its current version before releasing day reservations.",
      );
    }
    if (!reason || reason.trim().length < 40 || reason.length > 500) {
      throw new ConflictError(
        "MEDICAID_RB_ABANDON_REASON_REQUIRED",
        "Provide a reason of 40 to 500 characters for releasing Room & Board reservations. Do not include clinical details or patient identifiers.",
      );
    }
    if (
      claim.kind === "hospice_only" ||
      claim.rbArrangementId === null ||
      claim.rbDayCountSnapshot === null ||
      rbLines.length === 0
    ) {
      throw new ConflictError(
        "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT",
        "The draft's Room & Board ownership snapshot is incomplete. No day reservation was released; reconcile the claim and day references.",
      );
    }
    if (
      claim.rbDayCountSnapshot !== rbLines.length ||
      rbLines.some((line) => line.rbDayId === null) ||
      new Set(rbLines.map((line) => line.rbDayId)).size !== rbLines.length ||
      lines.some((line) => !line.isRb && line.rbDayId !== null)
    ) {
      throw new ConflictError(
        "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT",
        "The draft's saved Room & Board line set does not match its day-count snapshot. No day reservation was released.",
      );
    }

    const priorSubmittedStates = [
      "SUBMITTED",
      "POLLING",
      "ACK_PENDING",
      "ACK_TIMEOUT",
      "ACK_ACCEPTED",
      "ACK_REJECTED",
      "ACK_PARTIAL",
      "PAID",
      "DENIED",
      "AWAITING_MEDICARE_PRIMARY",
      "FAILED_MEDICARE_PRIMARY",
      "REPLACED",
      "VOIDED",
    ] as const;
    const submissions = await tx
      .select({ id: SUB.id })
      .from(SUB)
      .where(and(eq(SUB.organizationId, actor.organizationId), eq(SUB.medicaidClaimId, claim.id)))
      .limit(1);
    const acknowledgments = await tx
      .select({ id: ACK.id })
      .from(ACK)
      .where(and(eq(ACK.organizationId, actor.organizationId), eq(ACK.medicaidClaimId, claim.id)))
      .limit(1);
    const priorHistory = await tx
      .select({ id: SH.id })
      .from(SH)
      .where(
        and(
          eq(SH.organizationId, actor.organizationId),
          eq(SH.medicaidClaimId, claim.id),
          or(
            inArray(SH.fromState, [...priorSubmittedStates]),
            inArray(SH.toState, [...priorSubmittedStates]),
          ),
        ),
      )
      .limit(1);
    if (
      submissions.length > 0 ||
      acknowledgments.length > 0 ||
      priorHistory.length > 0 ||
      claim.medicareClaimId !== null ||
      claim.replacesClaimId !== null ||
      claim.replacedByClaimId !== null
    ) {
      throw new ConflictError(
        "MEDICAID_RB_SUBMISSION_EVIDENCE_PRESENT",
        "This Room & Board claim has submission, acknowledgment, adjudication, or successor evidence and cannot use draft ownership release.",
      );
    }
    const relatedClaim = await tx
      .select({ id: C.id })
      .from(C)
      .where(
        and(
          eq(C.organizationId, actor.organizationId),
          or(eq(C.replacesClaimId, claim.id), eq(C.replacedByClaimId, claim.id)),
        ),
      )
      .limit(1);
    if (relatedClaim.length > 0) {
      throw new ConflictError(
        "MEDICAID_RB_SUCCESSOR_RELATIONSHIP_PRESENT",
        "This claim is connected to a replacement or void lifecycle and cannot release days through draft abandonment.",
      );
    }

    if (!residenceReader?.residencesBetweenInTransaction) {
      throw new DegradedError(
        "MEDICAID_RB_RELEASE_RESIDENCE_READER_UNBOUND",
        "Room & Board day release requires M5's transaction-bound residence history.",
      );
    }
    if (!admissionCadenceReader?.periodsForAdmissionInTransaction) {
      throw new DegradedError(
        "MEDICAID_LOC_PERIOD_TRANSACTION_READER_UNBOUND",
        "Room & Board day release requires M6's current level-of-care snapshot on the claim transaction.",
      );
    }

    const from = day(claim.serviceFrom);
    const to = day(claim.serviceTo);
    const residenceSpans = await residenceReader.residencesBetweenInTransaction(
      tx,
      actor.organizationId,
      claim.patientId,
      from,
      to,
    );
    // The persisted claim row is already locked as the lifecycle serialization point, matching
    // validation and submission. Within the owner-backed evidence rows, preserve M5 -> M6 -> M24:
    // the residence seam holds M5's patient namespace lock, then cadenceSnapshot locks admission.
    // Assembly and the day sweep use that same fact-owner order and do not acquire an existing claim
    // row afterward, so they cannot form a reverse edge back to this lifecycle lock.
    const admission = admissionCadenceReader.cadenceSnapshotInTransaction
      ? await admissionCadenceReader.cadenceSnapshotInTransaction(
          tx,
          actor.organizationId,
          claim.admissionId,
        )
      : null;
    if (
      !admission ||
      admission.patientId !== claim.patientId ||
      admission.providerEntityId !== claim.providerEntityId ||
      admission.admissionAt === null
    ) {
      throw new ConflictError(
        "MEDICAID_ADMISSION_IDENTITY_MISMATCH",
        "The admission identity could not be verified for Room & Board day release. No day reservation was released.",
      );
    }
    const periods = await admissionCadenceReader.periodsForAdmissionInTransaction(
      tx,
      actor.organizationId,
      claim.admissionId,
    );

    const arrangementRows = await tx
      .select()
      .from(A)
      .where(and(eq(A.organizationId, actor.organizationId), eq(A.id, claim.rbArrangementId)))
      .limit(1)
      .for("update");
    const arrangement = arrangementRows[0];
    if (!arrangement) {
      throw new ConflictError(
        "MEDICAID_RB_ARRANGEMENT_IDENTITY_MISMATCH",
        "The draft's Room & Board arrangement could not be verified. No day reservation was released.",
      );
    }
    const arrangementIdentityIssue = arrangementIssue(
      arrangement,
      actor.organizationId,
      claim.patientId,
      claim.providerEntityId,
      from,
      to,
    );
    if (arrangementIdentityIssue) {
      throw new ConflictError(arrangementIdentityIssue.code, arrangementIdentityIssue.message);
    }

    const lineIds = rbLines.map((line) => line.id);
    const dayRows = await tx
      .select()
      .from(RD)
      .where(
        and(
          eq(RD.organizationId, actor.organizationId),
          or(
            and(
              eq(RD.patientId, claim.patientId),
              lte(RD.serviceDate, new Date(`${to}T00:00:00.000Z`)),
              gte(RD.serviceDate, new Date(`${from}T00:00:00.000Z`)),
            ),
            inArray(RD.medicaidClaimLineId, lineIds),
          ),
        ),
      )
      .orderBy(RD.serviceDate, RD.id)
      .for("update");
    const lineById = new Map(lines.map((line) => [line.id, line]));
    const daysById = new Map(dayRows.map((row) => [row.id, row]));
    const referencedRows = dayRows.filter(
      (row) => row.medicaidClaimLineId !== null && lineById.has(row.medicaidClaimLineId),
    );
    const pointerCounts = new Map<string, number>();
    for (const row of referencedRows) {
      const lineId = row.medicaidClaimLineId!;
      pointerCounts.set(lineId, (pointerCounts.get(lineId) ?? 0) + 1);
    }
    const footprintValid = rbLines.every((line) => {
      const row = daysById.get(line.rbDayId!);
      return (
        row !== undefined &&
        pointerCounts.get(line.id) === 1 &&
        row.organizationId === actor.organizationId &&
        row.providerEntityId === claim.providerEntityId &&
        row.patientId === claim.patientId &&
        row.rbArrangementId === claim.rbArrangementId &&
        row.locationId === arrangement.locationId &&
        row.medicaidClaimLineId === line.id &&
        row.status === "billed" &&
        line.organizationId === actor.organizationId &&
        line.providerEntityId === claim.providerEntityId &&
        line.medicaidClaimId === claim.id &&
        line.isRb &&
        line.levelOfCare === "NF_RB" &&
        (line.serviceDateTo === null || day(line.serviceDateTo) === day(line.serviceDate)) &&
        day(row.serviceDate) === day(line.serviceDate) &&
        day(line.serviceDate) >= from &&
        day(line.serviceDate) <= to &&
        line.locPeriodId === row.locPeriodIdSnapshot &&
        line.rateAtAssemblyCents === row.perDiemCentsSnapshot &&
        line.chargesCents === row.perDiemCentsSnapshot &&
        row.version > 0
      );
    });
    if (!footprintValid || referencedRows.length !== rbLines.length) {
      throw new ConflictError(
        "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT",
        "The draft's Room & Board line and current day ownership references do not match in both directions. No day reservation was released; request operator reconciliation.",
      );
    }

    // A dangling billed pointer in this patient/service window cannot safely be attributed to a different
    // claim. Refuse the operation instead of releasing a subset around an unknown owner.
    const rangeRows = dayRows.filter(
      (row) =>
        row.patientId === claim.patientId &&
        day(row.serviceDate) >= from &&
        day(row.serviceDate) <= to,
    );
    const rangePointers = rangeRows
      .filter((row) => row.status === "billed" && row.medicaidClaimLineId !== null)
      .map((row) => row.medicaidClaimLineId!);
    if (rangePointers.length > 0) {
      const resolvedPointers = await tx
        .select({ id: L.id })
        .from(L)
        .where(
          and(
            eq(L.organizationId, actor.organizationId),
            inArray(L.id, [...new Set(rangePointers)]),
          ),
        );
      if (resolvedPointers.length !== new Set(rangePointers).size) {
        throw new ConflictError(
          "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT",
          "A Room & Board day in the service window has an unresolved claim-line owner. No day reservation was released; request operator reconciliation.",
        );
      }
    }

    const plan: {
      row: typeof RD.$inferSelect;
      status: "billable" | "excluded" | "voided";
      locOfDay?: (typeof RD.$inferSelect)["locOfDay"];
      locPeriodIdSnapshot?: string;
      perDiemCentsSnapshot?: number;
      exclusionReason: string | null;
    }[] = [];
    for (const line of rbLines) {
      const row = daysById.get(line.rbDayId!)!;
      const serviceDate = day(row.serviceDate);
      const stayIssue = rbDayAdmissionEndIssue(row, admission);
      if (stayIssue && stayIssue.code !== "MEDICAID_RB_DAY_OUTSIDE_ADMISSION") {
        throw new ConflictError(stayIssue.code, stayIssue.message);
      }
      if (stayIssue?.code === "MEDICAID_RB_DAY_OUTSIDE_ADMISSION") {
        plan.push({ row, status: "voided", exclusionReason: row.exclusionReason });
        continue;
      }
      const dayArrangementIssue = arrangementIssue(
        arrangement,
        actor.organizationId,
        claim.patientId,
        claim.providerEntityId,
        from,
        to,
        serviceDate,
      );
      if (dayArrangementIssue) {
        throw new ConflictError(dayArrangementIssue.code, dayArrangementIssue.message);
      }
      const [derived] = deriveRbDays({
        arrangement,
        periods: periods.map((period) => ({
          periodId: period.id,
          levelOfCare: period.levelOfCare,
          effectiveAt: period.effectiveAt,
          endedAt: period.endedAt,
          facilityId: period.facilityId,
          ipuBedAssignmentId: period.ipuBedAssignmentId,
        })),
        fromDay: Date.parse(`${serviceDate}T00:00:00.000Z`),
        toDay: Date.parse(`${serviceDate}T00:00:00.000Z`),
        existingDays: new Set(),
        inclusiveEndDate:
          admission.stayEndFacts.dischargeReason === "death"
            ? (admission.stayEndFacts.deceasedDate ?? admission.stayEndFacts.dischargeDate)
            : null,
      });
      if (!derived) {
        throw new ConflictError(
          "MEDICAID_RB_RELEASE_CLASSIFICATION_UNRESOLVED",
          "Current clinical evidence does not establish a safe Room & Board day classification. No day reservation was released; reconcile the admission and level-of-care history.",
        );
      }
      const hasOperatorReason =
        row.exclusionReason !== null && !RB_SYSTEM_EXCLUSION_REASONS.has(row.exclusionReason);
      if (hasOperatorReason && derived.status !== "billable") {
        throw new ConflictError(
          "MEDICAID_RB_RELEASE_OVERRIDE_CONFLICT",
          "A recorded Room & Board operator override conflicts with current clinical classification. No day reservation was released; reconcile the day while retaining its reason.",
        );
      }
      if (derived.status === "billable") {
        const coveringResidences = residenceSpans.filter(
          (span) =>
            span.effectiveFrom <= serviceDate &&
            (span.effectiveTo === null || span.effectiveTo >= serviceDate),
        );
        if (
          coveringResidences.length !== 1 ||
          coveringResidences[0]?.kind !== "facility" ||
          coveringResidences[0]?.facilityId !== arrangement.nfFacilityMdmId
        ) {
          throw new ConflictError(
            "MEDICAID_RB_RELEASE_RESIDENCE_UNRESOLVED",
            "Current residence evidence does not establish the arranged nursing-facility residence for every released billable day. No day reservation was released; reconcile the residence record.",
          );
        }
      }
      plan.push({
        row,
        status: derived.status,
        locOfDay: derived.locOfDay,
        locPeriodIdSnapshot: derived.locPeriodIdSnapshot,
        perDiemCentsSnapshot: derived.perDiemCentsSnapshot,
        exclusionReason: hasOperatorReason
          ? row.exclusionReason
          : derived.status === "excluded"
            ? derived.exclusionReason
            : null,
      });
    }

    const summary: import("./write-service").RbDayReleaseSummary = {
      releasedDayCount: 0,
      billableDayCount: 0,
      excludedDayCount: 0,
      voidedDayCount: 0,
    };
    for (const item of plan) {
      const updated = await tx
        .update(RD)
        .set({
          status: item.status,
          medicaidClaimLineId: null,
          ...(item.locOfDay ? { locOfDay: item.locOfDay } : {}),
          ...(item.locPeriodIdSnapshot ? { locPeriodIdSnapshot: item.locPeriodIdSnapshot } : {}),
          ...(item.perDiemCentsSnapshot !== undefined
            ? { perDiemCentsSnapshot: item.perDiemCentsSnapshot }
            : {}),
          exclusionReason: item.exclusionReason,
          version: item.row.version + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(RD.organizationId, actor.organizationId),
            eq(RD.providerEntityId, claim.providerEntityId),
            eq(RD.patientId, claim.patientId),
            eq(RD.id, item.row.id),
            eq(RD.rbArrangementId, claim.rbArrangementId),
            eq(RD.status, "billed"),
            eq(RD.medicaidClaimLineId, item.row.medicaidClaimLineId!),
            eq(RD.version, item.row.version),
          ),
        )
        .returning({ id: RD.id });
      if (updated.length !== 1) {
        throw new ConflictError(
          "MEDICAID_RB_DAY_CONSUMPTION_CONFLICT",
          "A Room & Board day changed during draft abandonment. The operation was rolled back; reload and reconcile the claim.",
        );
      }
      summary.releasedDayCount += 1;
      if (item.status === "billable") summary.billableDayCount += 1;
      else if (item.status === "excluded") summary.excludedDayCount += 1;
      else summary.voidedDayCount += 1;
    }
    return summary;
  }

  async function abandonPreSubmissionClaim(
    tx: Tx,
    actor: M24Actor,
    claim: typeof C.$inferSelect,
    input: import("./write-service").AbandonClaimInput,
  ): Promise<{
    claim: typeof C.$inferSelect;
    roomAndBoardRelease?: import("./write-service").RbDayReleaseSummary;
  }> {
    const preSubmission = new Set(["DRAFT", "FAILED_VALIDATION", "READY"]);
    if (claim.organizationId !== actor.organizationId) {
      throw new NotFoundError("medicaid claim not found");
    }
    if (actor.providerEntityIds && !actor.providerEntityIds.includes(claim.providerEntityId)) {
      throw new ForbiddenError("the actor is not authorized for this Medicaid provider entity");
    }
    if ((claim.tob === "817" || claim.tob === "818") && claim.replacesClaimId !== null) {
      if (!actor.providerEntityIds?.includes(claim.providerEntityId)) {
        throw new ForbiddenError("the actor is not authorized for this Medicaid provider entity");
      }
      if (claim.state !== "DRAFT") {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_CANCELLATION_STATE_UNSUPPORTED",
          "A local adjustment can be cancelled only while it remains an unsubmitted DRAFT.",
        );
      }
      if (input.expectedVersion === null) {
        throw new ConflictError(
          "MEDICAID_CLAIM_VERSION_REQUIRED",
          "Reload the adjustment draft and provide its current version before cancelling it.",
        );
      }
      if (!input.reason || input.reason.trim().length < 40 || input.reason.length > 500) {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_CANCELLATION_REASON_REQUIRED",
          "Provide a reason of 40 to 500 characters for cancelling this local adjustment draft. Do not include clinical details or patient identifiers.",
        );
      }
      const [submissions, acknowledgments] = await Promise.all([
        tx
          .select({ id: SUB.id })
          .from(SUB)
          .where(
            and(eq(SUB.organizationId, actor.organizationId), eq(SUB.medicaidClaimId, claim.id)),
          )
          .limit(1),
        tx
          .select({ id: ACK.id })
          .from(ACK)
          .where(
            and(eq(ACK.organizationId, actor.organizationId), eq(ACK.medicaidClaimId, claim.id)),
          )
          .limit(1),
      ]);
      if (submissions.length > 0 || acknowledgments.length > 0) {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_EXTERNAL_EVIDENCE_PRESENT",
          "This adjustment has submission or acknowledgment evidence and cannot be cancelled as a local draft.",
        );
      }
      const predecessor = await loadClaim(tx, claim.replacesClaimId);
      if (
        predecessor.providerEntityId !== claim.providerEntityId ||
        predecessor.patientId !== claim.patientId ||
        predecessor.admissionId !== claim.admissionId ||
        predecessor.patientPayerId !== claim.patientPayerId ||
        predecessor.rbArrangementId !== claim.rbArrangementId
      ) {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_LINEAGE_IDENTITY_MISMATCH",
          "The local adjustment does not match its predecessor identity; preserve it for reconciliation.",
        );
      }
      const children = await tx
        .select({ id: C.id })
        .from(C)
        .where(and(eq(C.organizationId, actor.organizationId), eq(C.replacesClaimId, claim.id)))
        .limit(1);
      if (children.length > 0) {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS",
          "This adjustment draft has a successor relationship and cannot be cancelled locally.",
        );
      }
      const reduced = medicaidClaimMachine.reduce(claim.state, "abandon");
      if (reduced.error) {
        throw new ConflictError("INVALID_TRANSITION", `cannot abandon from ${claim.state}`);
      }
      const now = new Date();
      const updated = await tx
        .update(C)
        .set({
          state: "ABANDONED",
          version: claim.version + 1,
          updatedAt: now,
          updatedByMembershipId: actor.userId,
        })
        .where(
          and(
            eq(C.id, claim.id),
            eq(C.organizationId, actor.organizationId),
            eq(C.version, claim.version),
          ),
        )
        .returning();
      if (!updated[0])
        throw new StaleVersionError("the adjustment changed; reload before cancelling");
      await recordHistory(
        tx,
        actor.organizationId,
        claim.id,
        claim.state,
        "ABANDONED",
        actor.userId,
        `adjustment_cancelled_pre_submission:${input.reason.trim()}`,
      );
      return { claim: updated[0] };
    }
    const lines = await tx
      .select()
      .from(L)
      .where(and(eq(L.organizationId, actor.organizationId), eq(L.medicaidClaimId, claim.id)));
    const hasRb =
      claim.kind !== "hospice_only" ||
      claim.rbArrangementId !== null ||
      claim.rbDayCountSnapshot !== null ||
      lines.some((line) => line.isRb);
    let roomAndBoardRelease: import("./write-service").RbDayReleaseSummary | undefined;
    if (hasRb) {
      roomAndBoardRelease = await releaseRbDaysForAbandonedDraft(tx, actor, claim, lines, input);
    } else if (preSubmission.has(claim.state)) {
      const submissions = await tx
        .select({ id: SUB.id })
        .from(SUB)
        .where(and(eq(SUB.organizationId, actor.organizationId), eq(SUB.medicaidClaimId, claim.id)))
        .limit(1);
      if (submissions.length > 0) {
        throw new ConflictError(
          "MEDICAID_CLAIM_SUBMISSION_EXISTS",
          "This claim has a submission record and cannot use the pre-submission abandonment path.",
        );
      }
    }
    const reduced = medicaidClaimMachine.reduce(claim.state, "abandon");
    if (reduced.error) {
      throw new ConflictError("INVALID_TRANSITION", `cannot abandon from ${claim.state}`);
    }
    const now = new Date();
    const updated = await tx
      .update(C)
      .set({
        state: "ABANDONED",
        version: claim.version + 1,
        updatedAt: now,
        updatedByMembershipId: actor.userId,
      })
      .where(
        and(
          eq(C.id, claim.id),
          eq(C.organizationId, actor.organizationId),
          eq(C.version, claim.version),
        ),
      )
      .returning();
    if (!updated[0]) throw new StaleVersionError("the claim changed; reload before abandoning");
    await recordHistory(
      tx,
      actor.organizationId,
      claim.id,
      claim.state,
      "ABANDONED",
      actor.userId,
      roomAndBoardRelease
        ? `abandon_rb_pre_submission: ${input.reason!.trim()}`
        : claim.state === "ACK_REJECTED"
          ? "abandon_rejected_submission"
          : "abandon_pre_submission",
    );
    return { claim: updated[0], ...(roomAndBoardRelease ? { roomAndBoardRelease } : {}) };
  }

  function toClaimView(r: typeof C.$inferSelect): ClaimView {
    return {
      id: r.id,
      providerEntityId: r.providerEntityId,
      patientId: r.patientId,
      admissionId: r.admissionId,
      serviceState: r.serviceState,
      kind: r.kind,
      tob: r.tob,
      serviceFrom: day(r.serviceFrom),
      serviceTo: day(r.serviceTo),
      mcoId: r.mcoId ?? null,
      medicaidProgramKind: r.medicaidProgramKind ?? null,
      canonicalPayerId: r.canonicalPayerId ?? null,
      programResolutionSnapshot: r.programResolutionSnapshot ?? null,
      medicareClaimId: r.medicareClaimId ?? null,
      rbArrangementId: r.rbArrangementId ?? null,
      replacesClaimId: r.replacesClaimId ?? null,
      replacedByClaimId: r.replacedByClaimId ?? null,
      medicaidClaimControlNumber: r.medicaidClaimControlNumber,
      state: r.state,
      version: r.version,
      validationRunIdLatest: r.validationRunIdLatest ?? null,
      eligibilityOutcomeSnapshot: r.eligibilityOutcomeSnapshot ?? null,
      // `programAssignmentVerified` reads the assembly-time snapshot, not the assignment's live status: revoking an
      // assignment does not reach a claim already assembled. Latent while `submissionAvailable` is hard-false; the
      // seam (submissionEvidenceForLine) re-reads the live status, and so must any path that starts to send.
      electronicSubmissionRefusal:
        electronicSubmissionRefusal(
          r.serviceState,
          isGatewayBound(r.serviceState),
          r.mcoId ?? null,
          r.medicaidProgramKind ?? "unresolved",
          (r.programResolutionSnapshot as { status?: unknown } | null)?.status === "verified",
        )?.message ?? null,
      routeReadiness: medicaidClaimRouteReadiness(
        r.serviceState,
        r.mcoId ?? null,
        isGatewayBound(r.serviceState),
        r.medicaidProgramKind ?? "unresolved",
        (r.programResolutionSnapshot as { status?: unknown } | null)?.status === "verified",
      ),
      createdAt: iso(r.createdAt),
      updatedAt: iso(r.updatedAt),
    };
  }
  function toArrangementView(r: typeof A.$inferSelect): RbArrangementView {
    return {
      id: r.id,
      patientId: r.patientId,
      providerEntityId: r.providerEntityId,
      nfFacilityMdmId: r.nfFacilityMdmId,
      nfFacilityNameSnapshot: r.nfFacilityNameSnapshot,
      effectiveFrom: day(r.effectiveFrom),
      effectiveTo: dayN(r.effectiveTo),
      nfPerDiemRoutineCents: r.nfPerDiemRoutineCents,
      nfPerDiemRespCents: r.nfPerDiemRespCents,
      nfPerDiemGipCents: r.nfPerDiemGipCents,
      passThroughPct: r.passThroughPct,
      retentionPct: r.retentionPct,
      state: r.state,
      version: r.version,
      createdAt: iso(r.createdAt),
    };
  }

  /** Insert or version-bump one provider entity's state trading-partner credential, on `tx` (RLS already scoped). */
  async function upsertCredentialRow(
    tx: Tx,
    actor: M24Actor,
    input: UpsertCredentialInput,
  ): Promise<{ id: string }> {
    const existing = await tx
      .select()
      .from(TP)
      .where(
        and(
          eq(TP.organizationId, actor.organizationId),
          eq(TP.providerEntityId, input.providerEntityId),
          eq(TP.serviceState, input.serviceState),
          eq(TP.channel, input.channel),
        ),
      )
      .limit(1);
    // §8.7 envelope encryption. A submitted secret is SEALED (never stored plaintext, never returned by any read); an omitted secret
    // leaves the stored cipher untouched, so a PATCH-shaped upsert cannot silently blank a credential. With no key bound the seal
    // THROWS — storing a sentinel and reporting success is what the placeholder did wrong. The row id is decided BEFORE sealing
    // (the application supplies it on insert; the column default is unused) because a ring value is bound to it (credential-
    // ring-seal.ts); the existing row's id is used on update. Under `M24_CREDENTIAL_SEAL_SCHEME=ring` an omitted secret is also
    // moved onto the tenant's active DEK in the UPDATE below, as a compare-and-set that cannot overwrite a concurrent save.
    const existingRow = existing[0];
    const id = existingRow?.id ?? randomUUID();
    const slot = (column: CredentialColumn): CredentialSlot => ({
      organizationId: actor.organizationId,
      rowId: id,
      column,
    });
    const clientSecretWrite = await planCredentialColumn(
      cipher,
      slot("client_secret_cipher"),
      input.clientSecret,
      existingRow?.clientSecretCipher,
    );
    const sftpKeyWrite = await planCredentialColumn(
      cipher,
      slot("sftp_key_cipher"),
      input.sftpKey,
      existingRow?.sftpKeyCipher,
    );
    let version: number;
    if (existingRow) {
      version = existingRow.version + 1;
      const updated = await tx
        .update(TP)
        .set({
          mcoId: input.mcoId ?? null,
          tradingPartnerId: input.tradingPartnerId,
          clientId: input.clientId ?? null,
          ...(clientSecretWrite.kind === "keep"
            ? {}
            : {
                clientSecretCipher: credentialColumnValue(TP.clientSecretCipher, clientSecretWrite),
              }),
          sftpHost: input.sftpHost ?? null,
          sftpUser: input.sftpUser ?? null,
          ...(sftpKeyWrite.kind === "keep"
            ? {}
            : { sftpKeyCipher: credentialColumnValue(TP.sftpKeyCipher, sftpKeyWrite) }),
          portalUrl: input.portalUrl ?? null,
          activeFrom: new Date(input.activeFrom),
          activeTo: input.activeTo ? new Date(input.activeTo) : null,
          version,
          updatedAt: new Date(),
          updatedByMembershipId: actor.userId,
        })
        .where(eq(TP.id, id))
        .returning({ clientSecretCipher: TP.clientSecretCipher, sftpKeyCipher: TP.sftpKeyCipher });
      reportCredentialReseal(
        cipher,
        "client_secret_cipher",
        clientSecretWrite,
        updated[0]?.clientSecretCipher,
      );
      reportCredentialReseal(cipher, "sftp_key_cipher", sftpKeyWrite, updated[0]?.sftpKeyCipher);
    } else {
      version = 1;
      await tx.insert(TP).values({
        id,
        organizationId: actor.organizationId,
        providerEntityId: input.providerEntityId,
        serviceState: input.serviceState,
        channel: input.channel,
        mcoId: input.mcoId ?? null,
        tradingPartnerId: input.tradingPartnerId,
        clientId: input.clientId ?? null,
        clientSecretCipher: clientSecretWrite.kind === "set" ? clientSecretWrite.value : null,
        sftpHost: input.sftpHost ?? null,
        sftpUser: input.sftpUser ?? null,
        sftpKeyCipher: sftpKeyWrite.kind === "set" ? sftpKeyWrite.value : null,
        portalUrl: input.portalUrl ?? null,
        activeFrom: new Date(input.activeFrom),
        activeTo: input.activeTo ? new Date(input.activeTo) : null,
        createdByMembershipId: actor.userId,
        updatedByMembershipId: actor.userId,
      });
    }
    await outbox.publish(tx, {
      eventName: "m24.medicaid_trading_partner.updated",
      organizationId: actor.organizationId,
      aggregateKind: "state_medicaid_trading_partner_credential",
      aggregateId: id,
      payload: {
        organizationId: actor.organizationId,
        providerEntityId: input.providerEntityId,
        state: input.serviceState,
        channel: input.channel,
        mcoId: input.mcoId ?? null,
        version,
      },
    });
    return { id };
  }

  return {
    async previewClaimAssembly(actor, input): Promise<AssemblyPreviewView> {
      if (input.serviceFrom > input.serviceTo) {
        throw new ConflictError(
          "MEDICAID_SERVICE_RANGE_INVALID",
          "service start must not follow service end",
        );
      }
      assertAssemblyServiceSpan(input.serviceFrom, input.serviceTo);
      const previewAdmissionSnapshot = admissionCadenceReader?.previewSnapshotInTransaction;
      if (!admissionCadenceReader || !previewAdmissionSnapshot) {
        throw new DegradedError(
          "MEDICAID_ADMISSION_CADENCE_READER_UNBOUND",
          "the preview cannot verify patient/provider scope without M6's read-only admission snapshot",
        );
      }

      let coverageSnapshot: { medicaid: CoverageForRange; primary: CoverageForRange } | null = null;
      try {
        coverageSnapshot = coverage
          ? await coverage.claimCoverageForRange({
              organizationId: actor.organizationId,
              patientId: input.patientId,
              from: input.serviceFrom,
              to: input.serviceTo,
            })
          : null;
      } catch {
        // A preview reports an unavailable source without turning a reader failure into a denial or a pass.
        coverageSnapshot = null;
      }

      const medicaidResolution = coverageSnapshot?.medicaid ?? null;
      const primaryResolution = coverageSnapshot?.primary ?? null;
      const medicaidView: AssemblyPreviewCoverage = medicaidResolution
        ? coveragePreview(medicaidResolution)
        : { status: "unavailable", coverageKind: null, rank: null };
      const primaryView: AssemblyPreviewCoverage = primaryResolution
        ? coveragePreview(primaryResolution)
        : { status: "unavailable", coverageKind: null, rank: null };
      const claimKinds: AssemblyPreviewClaimKind[] =
        medicaidResolution && primaryResolution
          ? claimKindPreviews(medicaidResolution, primaryResolution)
          : ["hospice_only", "rb_only", "combined_hospice_rb"].map((kind) => ({
              kind: kind as AssembleClaimInput["kind"],
              payerPolicy: "unresolved",
              reasonCode: "MEDICAID_COVERAGE_READER_UNBOUND",
            }));
      const payerResponsibility: AssemblyPreviewView["payerResponsibility"] =
        medicaidResolution?.status === "uniform" && primaryResolution?.status === "uniform"
          ? primaryResolution.coverage.rank === 1 &&
            medicaidResolution.coverage.rank === 1 &&
            primaryResolution.coverage.coverageKind === "medicaid" &&
            primaryResolution.coverage.id === medicaidResolution.coverage.id
            ? "medicaid_primary"
            : primaryResolution.coverage.rank !== 1
              ? "unresolved"
              : primaryResolution.coverage.coverageKind === "medicare_ffs"
                ? medicaidResolution.coverage.rank === 2
                  ? "medicare_primary_medicaid_secondary"
                  : "unresolved"
                : medicaidResolution.coverage.rank === 2
                  ? "other_primary"
                  : "unresolved"
          : "unresolved";

      let arrangements: AssemblyPreviewArrangement[] = [];
      let arrangementListStatus: AssemblyPreviewView["arrangementListStatus"] = "unavailable";
      let recordedEligibility: AssemblyPreviewView["recordedEligibility"] = {
        status: "unavailable",
        outcome: null,
        serviceState: null,
        asOfServiceDate: null,
        checkedAt: null,
        staleAt: null,
      };
      let programResponsibility: AssemblyPreviewView["programResponsibility"] = {
        status: "unavailable",
        programKind: null,
        canonicalPayerId: null,
        canonicalPayerName: null,
        reasonCode: "PROGRAM_RESPONSIBILITY_UNAVAILABLE",
      };
      let pricing: AssemblyPreviewPricing = unresolvedPricingPreview({
        from: input.serviceFrom,
        to: input.serviceTo,
        reasonCode: "MEDICAID_PRICING_EVIDENCE_UNAVAILABLE",
        requiredInputs: [
          "Verified payer/program responsibility",
          "Service locality",
          "Clinical quantity evidence",
        ],
        status: "unavailable",
      });
      let payerAuthorizationEvidence: AssemblyPreviewView["payerAuthorizationEvidence"] = {
        clinicalDocuments: "missing",
        notification: "missing",
        authorization: "missing",
        policyQualification: "unqualified",
        reasonCodes: ["PAYER_AUTHORIZATION_POLICY_UNQUALIFIED", "PAYER_AUTHORIZATION_UNRESOLVED"],
      };
      let enrollmentReadiness: AssemblyPreviewView["enrollmentReadiness"] =
        ENROLLMENT_REQUIREMENTS.map((kind) => ({
          kind,
          status: "unavailable",
          reasonCode: "READINESS_CONTEXT_UNAVAILABLE",
        }));
      let selectedClearinghouse: AssemblyPreviewView["selectedClearinghouse"] = {
        status: "missing",
        vendor: null,
        configurationStatus: null,
      };
      let tenantClearinghouseAccount: {
        source: string;
        vendor: string | null;
        status: string | null;
      } | null = null;
      let tradingPartnerCredential: AssemblyPreviewView["tradingPartnerCredential"] = {
        status: "unavailable",
        reasonCode: "SERVICE_JURISDICTION_UNAVAILABLE",
      };
      tenantClearinghouseAccount = await readTenantClearinghouseAccount(
        tenantClearinghouseReader,
        actor.organizationId,
      );

      if (admissionCadenceReader) {
        const previewReads = await withOrgContext(db, actor, async (tx) => {
          const admissionSnapshot = await previewAdmissionSnapshot.call(
            admissionCadenceReader,
            tx,
            actor.organizationId,
            input.admissionId,
          );
          if (!admissionSnapshot) throw new NotFoundError("admission");
          if (
            admissionSnapshot.patientId !== input.patientId ||
            admissionSnapshot.providerEntityId !== input.providerEntityId
          ) {
            throw new ConflictError(
              "MEDICAID_ADMISSION_IDENTITY_MISMATCH",
              "the admission does not belong to the selected patient and provider entity",
            );
          }

          const rangeFrom = new Date(`${input.serviceFrom}T00:00:00.000Z`);
          const rangeTo = new Date(`${input.serviceTo}T00:00:00.000Z`);
          const [arrangementRows, dayRows, credentialRows] = await Promise.all([
            tx
              .select()
              .from(A)
              .where(
                and(
                  eq(A.organizationId, actor.organizationId),
                  eq(A.patientId, input.patientId),
                  eq(A.providerEntityId, input.providerEntityId),
                  lte(A.effectiveFrom, rangeTo),
                  or(isNull(A.effectiveTo), gte(A.effectiveTo, rangeFrom)),
                ),
              )
              .orderBy(desc(A.effectiveFrom))
              .limit(50),
            tx
              .select()
              .from(RD)
              .where(
                and(
                  eq(RD.organizationId, actor.organizationId),
                  eq(RD.providerEntityId, input.providerEntityId),
                  eq(RD.patientId, input.patientId),
                  gte(RD.serviceDate, rangeFrom),
                  lte(RD.serviceDate, rangeTo),
                ),
              )
              .orderBy(RD.serviceDate, RD.id),
            tx
              .select({
                serviceState: TP.serviceState,
                activeFrom: TP.activeFrom,
                activeTo: TP.activeTo,
              })
              .from(TP)
              .where(
                and(
                  eq(TP.organizationId, actor.organizationId),
                  eq(TP.providerEntityId, input.providerEntityId),
                ),
              )
              .orderBy(TP.activeFrom, TP.id),
          ]);
          const eligibilityRows =
            medicaidResolution?.status === "uniform"
              ? await tx
                  .select({
                    outcome: EC.outcome,
                    serviceState: EC.serviceState,
                    asOfServiceDate: EC.asOfServiceDate,
                    checkedAt: EC.checkedAt,
                    staleAt: EC.staleAt,
                  })
                  .from(EC)
                  .where(
                    and(
                      eq(EC.organizationId, actor.organizationId),
                      eq(EC.providerEntityId, input.providerEntityId),
                      eq(EC.patientId, input.patientId),
                      eq(EC.patientPayerId, medicaidResolution.coverage.id),
                      gte(EC.asOfServiceDate, rangeFrom),
                      lte(EC.asOfServiceDate, rangeTo),
                    ),
                  )
                  .orderBy(desc(EC.asOfServiceDate), desc(EC.checkedAt))
                  .limit(1)
              : [];
          const serviceState = admissionSnapshot.serviceAddressState?.trim().toUpperCase() ?? null;
          const projectedTradingPartnerCredential =
            serviceState && /^[A-Z]{2}$/.test(serviceState)
              ? tradingPartnerCredentialStatus(
                  credentialRows.filter((row) => row.serviceState === serviceState),
                  input.serviceFrom,
                  input.serviceTo,
                )
              : { status: "unavailable" as const, reasonCode: "SERVICE_JURISDICTION_UNRESOLVED" };
          const eligibility = eligibilityRows[0];
          const projectedEligibility: AssemblyPreviewView["recordedEligibility"] =
            medicaidResolution?.status !== "uniform"
              ? {
                  status: "unavailable",
                  outcome: null,
                  serviceState: null,
                  asOfServiceDate: null,
                  checkedAt: null,
                  staleAt: null,
                }
              : eligibility
                ? {
                    status: eligibility.staleAt.getTime() > Date.now() ? "current" : "stale",
                    outcome: String(eligibility.outcome),
                    serviceState: eligibility.serviceState,
                    asOfServiceDate: day(eligibility.asOfServiceDate),
                    checkedAt: iso(eligibility.checkedAt),
                    staleAt: iso(eligibility.staleAt),
                  }
                : {
                    status: "not_recorded",
                    outcome: null,
                    serviceState: null,
                    asOfServiceDate: null,
                    checkedAt: null,
                    staleAt: null,
                  };

          const programRows =
            medicaidResolution?.status === "uniform" &&
            serviceState &&
            /^[A-Z]{2}$/.test(serviceState)
              ? await tx
                  .select({
                    id: PA.id,
                    programKind: PA.programKind,
                    canonicalPayerId: PA.canonicalPayerId,
                    status: PA.status,
                    effectiveFrom: PA.effectiveFrom,
                    effectiveTo: PA.effectiveTo,
                  })
                  .from(PA)
                  .where(
                    and(
                      eq(PA.organizationId, actor.organizationId),
                      eq(PA.patientId, input.patientId),
                      eq(PA.patientPayerId, medicaidResolution.coverage.id),
                      eq(PA.admissionId, input.admissionId),
                      eq(PA.providerEntityId, input.providerEntityId),
                      eq(PA.serviceState, serviceState),
                      lte(PA.effectiveFrom, input.serviceTo),
                      or(isNull(PA.effectiveTo), gte(PA.effectiveTo, input.serviceFrom)),
                    ),
                  )
                  .orderBy(PA.effectiveFrom, PA.id)
              : [];
          let projectedProgramResponsibility: AssemblyPreviewView["programResponsibility"] =
            !serviceState || !/^[A-Z]{2}$/.test(serviceState)
              ? {
                  status: "unavailable",
                  programKind: null,
                  canonicalPayerId: null,
                  canonicalPayerName: null,
                  reasonCode: "SERVICE_JURISDICTION_UNRESOLVED",
                }
              : medicaidResolution?.status !== "uniform"
                ? {
                    status: "unavailable",
                    programKind: null,
                    canonicalPayerId: null,
                    canonicalPayerName: null,
                    reasonCode: "MEDICAID_COVERAGE_UNRESOLVED",
                  }
                : previewProgramResponsibility(
                    resolveProgramResponsibility(
                      programRows.map((row) => ({
                        id: row.id,
                        programKind: row.programKind as
                          | "ffs_open_card"
                          | "managed_care"
                          | "other_managed_care"
                          | "unsupported",
                        canonicalPayerId: row.canonicalPayerId,
                        status: row.status,
                        effectiveFrom: day(row.effectiveFrom),
                        effectiveTo: row.effectiveTo ? day(row.effectiveTo) : null,
                      })),
                      input.serviceFrom,
                      input.serviceTo,
                    ),
                  );
          const verifiedPayerId = projectedProgramResponsibility.canonicalPayerId;
          const verifiedProgramKind = projectedProgramResponsibility.programKind;
          if (projectedProgramResponsibility.status === "verified") {
            // A verified resolution always carries a payer id, a program kind and a service state; a null
            // here fails closed into the unresolved branch below rather than reaching the reader.
            const payer =
              verifiedPayerId && serviceState
                ? await canonicalPayerReader?.resolvePayer(actor.organizationId, verifiedPayerId)
                : null;
            if (
              !payer ||
              !verifiedProgramKind ||
              !serviceState ||
              payer.status !== "active" ||
              payer.kind !== "medicaid" ||
              payer.stateCode !== serviceState
            ) {
              projectedProgramResponsibility = {
                status: "unavailable",
                programKind: "unresolved",
                canonicalPayerId: null,
                canonicalPayerName: null,
                reasonCode: canonicalPayerReader
                  ? "CANONICAL_PAYER_UNRESOLVED"
                  : "CANONICAL_PAYER_READER_UNBOUND",
              };
            } else {
              const classifications = await canonicalPayerReader?.medicaidProgramClassifications?.(
                actor.organizationId,
                payer.id,
                serviceState,
                input.serviceFrom,
                input.serviceTo,
              );
              const classification = qualifyMedicaidProgramClassification(
                classifications ?? [],
                verifiedProgramKind,
                payer.id,
                serviceState,
                input.serviceFrom,
                input.serviceTo,
              );
              projectedProgramResponsibility = classification.qualified
                ? {
                    ...projectedProgramResponsibility,
                    canonicalPayerId: payer.id,
                    canonicalPayerName: payer.displayName,
                  }
                : {
                    status: "unavailable",
                    programKind: "unresolved",
                    canonicalPayerId: null,
                    canonicalPayerName: null,
                    reasonCode: classification.reasonCode,
                  };
            }
          }
          const enrollmentRows =
            serviceState && /^[A-Z]{2}$/.test(serviceState)
              ? await tx
                  .select()
                  .from(EE)
                  .where(
                    and(
                      eq(EE.organizationId, actor.organizationId),
                      eq(EE.providerEntityId, input.providerEntityId),
                      eq(EE.serviceState, serviceState),
                      lte(EE.effectiveFrom, input.serviceTo),
                      or(isNull(EE.effectiveTo), gte(EE.effectiveTo, input.serviceFrom)),
                    ),
                  )
                  .orderBy(EE.effectiveFrom, EE.id)
              : [];
          const authorizationRows =
            medicaidResolution?.status === "uniform" &&
            projectedProgramResponsibility.status === "verified" &&
            projectedProgramResponsibility.canonicalPayerId
              ? await tx
                  .select({
                    id: PAE.id,
                    canonicalPayerId: PAE.canonicalPayerId,
                    serviceFrom: PAE.serviceFrom,
                    serviceTo: PAE.serviceTo,
                    eventKind: PAE.eventKind,
                    evidenceStatus: PAE.evidenceStatus,
                    supersedesId: PAE.supersedesId,
                    createdAt: PAE.createdAt,
                  })
                  .from(PAE)
                  .where(
                    and(
                      eq(PAE.organizationId, actor.organizationId),
                      eq(PAE.providerEntityId, input.providerEntityId),
                      eq(PAE.patientId, input.patientId),
                      eq(PAE.patientPayerId, medicaidResolution.coverage.id),
                      eq(PAE.admissionId, input.admissionId),
                      eq(PAE.canonicalPayerId, projectedProgramResponsibility.canonicalPayerId),
                      lte(PAE.serviceFrom, input.serviceTo),
                      gte(PAE.serviceTo, input.serviceFrom),
                    ),
                  )
                  .orderBy(PAE.createdAt, PAE.id)
              : [];
          const authorizationProjection = resolvePayerAuthorizationEvidence({
            canonicalPayerId: projectedProgramResponsibility.canonicalPayerId ?? "",
            serviceFrom: input.serviceFrom,
            serviceTo: input.serviceTo,
            events: authorizationRows.map((row) => ({
              id: row.id,
              canonicalPayerId: row.canonicalPayerId,
              serviceFrom: day(row.serviceFrom),
              serviceTo: day(row.serviceTo),
              eventKind: row.eventKind,
              evidenceStatus: row.evidenceStatus,
              supersedesId: row.supersedesId,
              createdAt: iso(row.createdAt),
            })),
          });
          const projectedPayerAuthorizationEvidence: AssemblyPreviewView["payerAuthorizationEvidence"] =
            {
              clinicalDocuments: authorizationProjection.clinicalDocuments,
              notification: authorizationProjection.notification,
              authorization: authorizationProjection.authorization,
              policyQualification: "unqualified",
              reasonCodes: [
                ...authorizationProjection.reasonCodes,
                "PAYER_AUTHORIZATION_POLICY_UNQUALIFIED",
              ],
            };
          const routeRowsForProvider = routeRowsForPayer(
            enrollmentRows,
            projectedProgramResponsibility.canonicalPayerId,
          );
          selectedClearinghouse = resolveProviderPayerRoute(
            routeRowsForProvider.map((row) => ({
              clearinghouse: row.clearinghouse,
              status: row.status,
              effectiveFrom: day(row.effectiveFrom),
              effectiveTo: row.effectiveTo ? day(row.effectiveTo) : null,
            })),
            input.serviceFrom,
            input.serviceTo,
            tenantClearinghouseAccount,
          );
          const vendorPayerId = routeVendorPayerId(
            routeRowsForProvider,
            selectedClearinghouse.vendor,
            input.serviceFrom,
            input.serviceTo,
          );
          const projectedEnrollmentReadiness: AssemblyPreviewView["enrollmentReadiness"] =
            ENROLLMENT_REQUIREMENTS.map((kind) => ({
              ...enrollmentRequirementStatus(
                enrollmentRows,
                kind,
                input.serviceFrom,
                input.serviceTo,
                projectedProgramResponsibility.canonicalPayerId,
                projectedProgramResponsibility.programKind,
                selectedClearinghouse.vendor,
                kind === "835_era_enrollment"
                  ? "835"
                  : kind === "state_medicaid_provider_enrollment" || kind === "mco_participation"
                    ? null
                    : "837I",
              ),
              vendorPayerId: kind === "clearinghouse_payer_route" ? vendorPayerId : null,
            }));

          return {
            admissionSnapshot,
            serviceState,
            projectedTradingPartnerCredential,
            projectedEligibility,
            projectedProgramResponsibility,
            projectedPayerAuthorizationEvidence,
            projectedEnrollmentReadiness,
            arrangementRows,
            dayRows,
          };
        });
        recordedEligibility = previewReads.projectedEligibility;
        programResponsibility = previewReads.projectedProgramResponsibility;
        payerAuthorizationEvidence = previewReads.projectedPayerAuthorizationEvidence;
        enrollmentReadiness = previewReads.projectedEnrollmentReadiness;
        tradingPartnerCredential = previewReads.projectedTradingPartnerCredential;

        let rawPeriods: Awaited<
          ReturnType<LevelOfCarePeriodReaderPort["periodsForAdmission"]>
        > | null = null;
        if (locPeriodReader) {
          try {
            rawPeriods = await locPeriodReader.periodsForAdmission(
              actor.organizationId,
              input.admissionId,
            );
          } catch {
            rawPeriods = null;
          }
        }

        const assessedAt = new Date().toISOString();
        const rateProgramKind =
          programResponsibility.status === "verified" &&
          programResponsibility.programKind === "ffs_open_card"
            ? "oregon_ffs"
            : programResponsibility.status === "verified" &&
                programResponsibility.programKind === "managed_care"
              ? "managed_care"
              : null;
        const respiteEvidence = inHomeRespiteEvidenceReader
          ? await withOrgContext(db, actor, (tx) =>
              inHomeRespiteEvidenceReader.readInTransaction(tx, {
                organizationId: actor.organizationId,
                providerEntityId: input.providerEntityId,
                patientId: input.patientId,
                admissionId: input.admissionId,
                serviceFrom: day(input.serviceFrom),
                serviceTo: day(input.serviceTo),
              }),
            )
          : null;
        if (respiteEvidence && respiteEvidence.status !== "none") {
          const ambiguous =
            respiteEvidence.status === "ambiguous" || respiteEvidence.status === "scope_conflict";
          pricing = unresolvedPricingPreview({
            from: input.serviceFrom,
            to: input.serviceTo,
            reasonCode:
              respiteEvidence.status === "current"
                ? "IN_HOME_RESPITE_POLICY_UNQUALIFIED"
                : "IN_HOME_RESPITE_EVIDENCE_UNRESOLVED",
            requiredInputs: [
              "Resolve how this delivered in-home respite service relates to the claim's other hospice level of care",
              "Qualified in-home respite reimbursement policy and institutional billing format",
            ],
            status: ambiguous ? "ambiguous" : "unresolved",
            serviceCategory: "IN_HOME_RESPITE",
            assessedAt,
          });
        } else if (
          payerResponsibility !== "medicaid_primary" ||
          programResponsibility.status !== "verified" ||
          !programResponsibility.canonicalPayerId ||
          !recordedEligibility.serviceState
        ) {
          pricing = unresolvedPricingPreview({
            from: input.serviceFrom,
            to: input.serviceTo,
            reasonCode:
              payerResponsibility !== "medicaid_primary"
                ? "MEDICAID_PRIMARY_PAYER_REQUIRED"
                : "MEDICAID_PROGRAM_RESPONSIBILITY_UNRESOLVED",
            requiredInputs: [
              "Verified primary Medicaid payer responsibility for the complete service period",
              "Verified canonical Medicaid program and payer identity",
            ],
            status: "unresolved",
          });
        } else if (recordedEligibility.serviceState !== "OR" || !rateProgramKind) {
          pricing = unresolvedPricingPreview({
            from: input.serviceFrom,
            to: input.serviceTo,
            reasonCode: "PRICING_METHOD_UNSUPPORTED",
            requiredInputs: [
              "An implemented, source-qualified rate policy for this state and program",
            ],
            status: "unsupported",
          });
        } else {
          try {
            // M6 LOC windows are half-open; only a matching death discharge extends the terminal period
            // through the inclusive date of death.
            const inclusiveEndDate = inclusiveLocEndDateForAdmission(
              previewReads.admissionSnapshot,
            );
            const deathPeriodId = rawPeriods
              ? inclusiveDeathLocPeriodId(rawPeriods, inclusiveEndDate)
              : null;
            const locClaimEnd = (period: { id: string; endedAt: Date | null }) =>
              m6LocClaimEndDate(
                period.endedAt,
                period.id === deathPeriodId ? inclusiveEndDate : null,
              );
            const rhcOnly =
              Boolean(rawPeriods?.length) &&
              rawPeriods!.every((period) => {
                const from = day(period.effectiveAt);
                const to = locClaimEnd(period) ?? input.serviceTo;
                return (
                  from > input.serviceTo ||
                  to < input.serviceFrom ||
                  period.levelOfCare === "routine_home_care"
                );
              });
            const ircOverlaps = (rawPeriods ?? []).filter((period) => {
              const from = day(period.effectiveAt);
              const to = locClaimEnd(period) ?? input.serviceTo;
              return from <= input.serviceTo && to >= input.serviceFrom;
            });
            const ircOnly =
              ircOverlaps.length === 1 && ircOverlaps[0]!.levelOfCare === "inpatient_respite_care";
            const gipOnly =
              ircOverlaps.length === 1 && ircOverlaps[0]!.levelOfCare === "general_inpatient_care";
            const supportedDailyOnly = rhcOnly || ircOnly || gipOnly;
            const admissionVersion = previewReads.admissionSnapshot.version;
            if (
              rateProgramKind === "managed_care" &&
              supportedDailyOnly &&
              rawPeriods &&
              admissionVersion !== undefined &&
              programResponsibility.canonicalPayerId
            ) {
              const result = await withOrgContext(db, actor, async (tx) => {
                // Admission/election rows are read first, then the evidence/rate locks, matching assembly's
                // admission -> pricing lock order. The clock is read after locks so committed corrections
                // observed while waiting are part of the assessment instant.
                const electionHistory = electionHistoryReader
                  ? await electionHistoryReader.readInTransaction(tx, {
                      organizationId: actor.organizationId,
                      providerEntityId: input.providerEntityId,
                      patientId: input.patientId,
                      admissionId: input.admissionId,
                    })
                  : null;
                await lockHospiceBillingEvidenceScope(
                  tx,
                  {
                    organizationId: actor.organizationId,
                    providerEntityId: input.providerEntityId,
                    patientId: input.patientId,
                    admissionId: input.admissionId,
                    canonicalPayerId: programResponsibility.canonicalPayerId!,
                    programKind: "managed_care",
                    serviceState: recordedEligibility.serviceState!,
                  },
                  gipOnly ? "GIP" : ircOnly ? "IRC" : "RHC",
                );
                const assessedAt = new Date().toISOString();
                const scope = {
                  organizationId: actor.organizationId,
                  providerEntityId: input.providerEntityId,
                  patientId: input.patientId,
                  admissionId: input.admissionId,
                  admissionVersion,
                  canonicalPayerId: programResponsibility.canonicalPayerId!,
                  programKind: "managed_care" as const,
                  serviceState: recordedEligibility.serviceState!,
                  serviceFrom: input.serviceFrom,
                  serviceTo: input.serviceTo,
                  assessedAt,
                  inclusiveEndDate,
                };
                const residenceSpans = residenceReader
                  ? await residenceReader.residencesBetweenInTransaction(
                      tx,
                      actor.organizationId,
                      input.patientId,
                      input.serviceFrom,
                      input.serviceTo,
                    )
                  : [];
                const serviceLocationKind = serviceLocationKindFromResidenceSpans(
                  residenceSpans,
                  input.serviceFrom,
                  input.serviceTo,
                );
                const evidence = gipOnly
                  ? await readMedicaidGipBillingEvidence(tx, scope)
                  : ircOnly
                    ? await readMedicaidIrcBillingEvidence(tx, scope)
                    : await readMedicaidHospiceBillingEvidence(tx, scope);
                if (
                  evidence.status !== "verified" &&
                  (ircOnly || gipOnly || evidence.status !== "segmentation_required")
                ) {
                  return {
                    plan: {
                      status: "unresolved" as const,
                      reasonCode: billingEvidenceReasonCode(evidence),
                    },
                    serviceLocationKind: ircOnly || gipOnly ? null : serviceLocationKind,
                    assessedAt,
                  };
                }
                const rateRows = await readMedicaidRatePolicyLineage(tx, {
                  organizationId: actor.organizationId,
                  providerEntityId: input.providerEntityId,
                  canonicalPayerId: programResponsibility.canonicalPayerId!,
                  programKind: "managed_care",
                  serviceState: recordedEligibility.serviceState!,
                  serviceTo: input.serviceTo,
                  assessedAt,
                });
                if (ircOnly) {
                  const locPeriod = ircOverlaps[0]!;
                  const episode = ircPricingEpisodeReader
                    ? await ircPricingEpisodeReader.readInTransaction(tx, {
                        organizationId: actor.organizationId,
                        providerEntityId: input.providerEntityId,
                        patientId: input.patientId,
                        admissionId: input.admissionId,
                        locPeriodId: locPeriod.id,
                        serviceFrom: input.serviceFrom,
                        serviceTo: input.serviceTo,
                      })
                    : null;
                  const facilityKinds = episode
                    ? await facilityKindsInTransaction(tx, [{ facilityId: episode.facilityId }])
                    : new Map<string, PlaceOfServiceFacilityKind>();
                  const plan =
                    evidence.status === "verified"
                      ? resolveIrcDailyPricingPlan({
                          scope,
                          evidence: evidence.row,
                          locPeriods: rawPeriods,
                          rates: rateRows.map(rateRowAsFact),
                          episode,
                          facilityKinds,
                        })
                      : {
                          status: "unresolved" as const,
                          reasonCode: billingEvidenceReasonCode(evidence),
                        };
                  return {
                    plan,
                    serviceLocationKind: plan.status === "resolved" ? ("facility" as const) : null,
                    assessedAt,
                  };
                }
                if (gipOnly) {
                  const locPeriod = ircOverlaps[0]!;
                  const stay = gipPricingStayReader
                    ? await gipPricingStayReader.readInTransaction(tx, {
                        organizationId: actor.organizationId,
                        providerEntityId: input.providerEntityId,
                        patientId: input.patientId,
                        admissionId: input.admissionId,
                        locPeriodId: locPeriod.id,
                        serviceFrom: input.serviceFrom,
                        serviceTo: input.serviceTo,
                        assessedAt,
                      })
                    : null;
                  const facilityKinds = stay
                    ? await facilityKindsInTransaction(tx, [{ facilityId: stay.facilityId }])
                    : new Map<string, PlaceOfServiceFacilityKind>();
                  const plan =
                    evidence.status === "verified"
                      ? resolveGipDailyPricingPlan({
                          scope,
                          evidence: evidence.row,
                          locPeriods: rawPeriods,
                          rates: rateRows.map(rateRowAsFact),
                          stay,
                          facilityKinds,
                        })
                      : {
                          status: "unresolved" as const,
                          reasonCode: billingEvidenceReasonCode(evidence),
                        };
                  return {
                    plan,
                    serviceLocationKind: plan.status === "resolved" ? ("facility" as const) : null,
                    assessedAt,
                  };
                }
                const facilityKinds = await facilityKindsInTransaction(tx, residenceSpans);
                const plan = resolveRhcDailyPricingPlan({
                  scope,
                  evidence:
                    evidence.status === "verified"
                      ? evidence.row
                      : evidence.status === "segmentation_required"
                        ? evidence.rows
                        : [],
                  locPeriods: rawPeriods,
                  rates: rateRows.map(rateRowAsFact),
                  residenceSpans,
                  facilityKinds,
                  electionHistory,
                });
                return { plan, serviceLocationKind, assessedAt };
              });
              if (result.plan.status === "resolved") {
                const segments = result.plan.lines.map((line) => ({
                  serviceFrom: line.serviceFrom,
                  serviceTo: line.serviceTo,
                  serviceCategory: gipOnly
                    ? ("GIP" as const)
                    : ircOnly
                      ? ("IRC" as const)
                      : ("RHC" as const),
                  serviceLocationKind: serviceLocationKindFromPricingFacts(line.integrityFacts),
                  status: "resolved" as const,
                  rateStatus: "qualified" as const,
                  unitBasis: "per_day" as const,
                  rateCents: line.rateCents,
                  rateLocalityCode: line.rate.localityCode,
                  rateEffectiveFrom: line.rate.effectiveFrom,
                  rateEffectiveTo: line.rate.effectiveTo,
                  rateSourceKind: line.rate.sourceKind,
                  rateEvidenceVersion: line.rate.version,
                  methodologyVersion: line.rate.methodologyVersion,
                  pricingMethod: line.rate.pricingMethod as
                    | "per_day"
                    | "per_hour"
                    | "fixed_contract_unit",
                  quantityConversionMethod: line.rate.quantityConversionMethod as
                    | "daily_units"
                    | "hourly_prorated_minutes"
                    | "hourly_each_hour_or_part",
                  minimumDurationMethod: line.rate.minimumDurationMethod as
                    | "not_applicable"
                    | "not_required"
                    | "minimum_minutes",
                  minimumClinicalMinutes: line.rate.minimumClinicalMinutes,
                  roundingBoundary: line.rate.roundingBoundary as
                    | "not_applicable"
                    | "service_day"
                    | "segment",
                  chargeCeilingMethod: line.rate.chargeCeilingMethod as
                    | "none"
                    | "lower_of_rate_and_usual_charge"
                    | "contract_maximum",
                  quantityStatus: "verified" as const,
                  baseReimbursementCents: line.baseReimbursementCents,
                  reimbursementEstimateCents: line.reimbursementEstimateCents,
                  actualBilledChargeCents: line.chargesCents,
                  reasonCodes: line.appliedCeilings.length > 0 ? ["CONTRACT_CEILING_APPLIED"] : [],
                  chargeCeilings: line.appliedCeilings,
                  ...pricingPreviewLineContext(line.integrityFacts),
                }));
                pricing = {
                  status: "fully_resolved",
                  assessedAt: result.assessedAt,
                  coversRequestedPeriod: segmentsTilePeriod(
                    segments,
                    input.serviceFrom,
                    input.serviceTo,
                  ),
                  requiredInputs: [],
                  segments,
                  reimbursementEstimateTotalCents: result.plan.lines.reduce(
                    (total, line) => total + line.reimbursementEstimateCents,
                    0,
                  ),
                  actualBilledChargeTotalCents: result.plan.lines.reduce(
                    (total, line) => total + line.chargesCents,
                    0,
                  ),
                  submissionAvailable: false,
                };
              } else {
                pricing = unresolvedPricingPreview({
                  from: input.serviceFrom,
                  to: input.serviceTo,
                  reasonCode: result.plan.reasonCode,
                  requiredInputs: ircOnly
                    ? ircPricingRequiredInputs(result.plan.reasonCode)
                    : gipOnly
                      ? [
                          "Current M37 GIP admission, confirmed own-IPU bed, and daily clinical evidence",
                        ]
                      : rhcPricingRequiredInputs(result.plan.reasonCode),
                  serviceLocationKind: result.serviceLocationKind,
                  status: result.plan.status,
                  serviceCategory: gipOnly ? "GIP" : ircOnly ? "IRC" : "RHC",
                  assessedAt: result.assessedAt,
                });
              }
            } else {
              const policyRows = await withOrgContext(db, actor, (tx) =>
                readMedicaidRatePolicyLineage(tx, {
                  organizationId: actor.organizationId,
                  providerEntityId: input.providerEntityId,
                  canonicalPayerId: programResponsibility.canonicalPayerId!,
                  programKind: rateProgramKind,
                  serviceState: recordedEligibility.serviceState!,
                  serviceTo: input.serviceTo,
                  assessedAt,
                }),
              );
              const days: Parameters<typeof assessHospicePricing>[0]["days"][number][] = [];
              for (const period of rawPeriods ?? []) {
                const serviceCategory = PRICING_LOC_BY_M6[period.levelOfCare];
                const periodFrom = period.effectiveAt.toISOString().slice(0, 10);
                const periodTo = locClaimEnd(period) ?? input.serviceTo;
                const from = periodFrom < input.serviceFrom ? input.serviceFrom : periodFrom;
                const to = periodTo > input.serviceTo ? input.serviceTo : periodTo;
                if (from > to) continue;
                const startMs = Date.parse(`${from}T00:00:00.000Z`);
                const endMs = Date.parse(`${to}T00:00:00.000Z`);
                for (let time = startMs; time <= endMs; time += 86_400_000) {
                  days.push({
                    serviceDate: new Date(time).toISOString().slice(0, 10),
                    serviceCategory,
                    unitBasis: serviceCategory === "CHC" ? "per_hour" : "per_day",
                    localityCode: null,
                    localityEvidence: null,
                    electionDayEvidence: null,
                    inpatientRespiteDayEvidence: null,
                    quantity: null,
                    quantityEvidence: null,
                    providerUsualCharge: null,
                    payerContext: {
                      organizationId: actor.organizationId,
                      providerEntityId: input.providerEntityId,
                      canonicalPayerId: programResponsibility.canonicalPayerId!,
                      programKind: rateProgramKind,
                      serviceState: recordedEligibility.serviceState!,
                      assessedAt,
                      qualityReporting: {
                        applicability: "unknown",
                        providerStatus: "unknown",
                        evidenceReference: null,
                        evidenceVersion: null,
                        verifiedAt: null,
                        effectiveFrom: null,
                        effectiveTo: null,
                      },
                    },
                  });
                }
              }
              const assessment = assessHospicePricing({
                serviceFrom: input.serviceFrom,
                serviceTo: input.serviceTo,
                assessedAt,
                days,
                rates: policyRows.map(ratePolicyFactFromRow),
              });
              const requiredInputs = new Set<string>([
                rateProgramKind === "oregon_ffs"
                  ? "Service-location CBSA or other authoritative OHA rate locality"
                  : "Authoritative service-location locality required by the provider-specific contract",
                "Verified quality-reporting applicability and provider status required by the selected rate evidence",
                "Authoritative clinical quantity for each service date",
                ...(days.some((entry) => entry.serviceCategory === "RHC") &&
                rateProgramKind === "oregon_ffs"
                  ? ["Authoritative hospice election day number for RHC bucket selection"]
                  : []),
                ...(days.some((entry) => entry.serviceCategory === "IRC")
                  ? ["Authoritative consecutive inpatient-respite day and episode evidence"]
                  : []),
              ]);
              if (
                policyRows.some(
                  (row) =>
                    row.verificationStatus === "verified" &&
                    row.chargeCeilingMethod === "lower_of_rate_and_usual_charge",
                )
              ) {
                requiredInputs.add(
                  "Provider usual-charge evidence required by the selected rate policy",
                );
              }
              if (!policyRows.some((row) => row.verificationStatus === "verified")) {
                requiredInputs.add(
                  rateProgramKind === "oregon_ffs"
                    ? "Verified, source-backed OHA fee-for-service rate evidence"
                    : "Verified provider-specific contractual rate evidence for this payer and service",
                );
              }
              pricing = pricingPreviewFromAssessment(assessment, [...requiredInputs]);
            }
          } catch (error) {
            // A typed refusal (history cap, unbound reader, ...) degrades the preview; anything else is a
            // defect or a lost connection and must not be shown as "evidence unavailable".
            rethrowUnlessDomainError("m24.assembly_preview.pricing_unavailable", error);
            pricing = unresolvedPricingPreview({
              from: input.serviceFrom,
              to: input.serviceTo,
              reasonCode: "MEDICAID_RATE_EVIDENCE_UNAVAILABLE",
              requiredInputs: ["M24 payer-rate evidence reader is unavailable"],
              status: "unavailable",
            });
          }
        }

        arrangements = previewReads.arrangementRows.map((arrangement) => {
          const arrangementError = arrangementIssue(
            arrangement,
            actor.organizationId,
            input.patientId,
            input.providerEntityId,
            input.serviceFrom,
            input.serviceTo,
          );
          let reasonCode = arrangementError?.code ?? null;
          let billableDayCount = 0;
          let status: AssemblyPreviewArrangement["status"] = reasonCode ? "blocked" : "candidate";
          let rbDayCompleteness: AssemblyPreviewRbCompleteness = {
            status: "unresolved",
            expectedEligibleDayCount: 0,
            availableEligibleDayCount: 0,
            missingExpectedDayCount: 0,
            excludedDayCount: 0,
            nonBillableDayCount: 0,
            assignedDayCount: 0,
            unresolvedDayCount: 0,
            missingExpectedDays: [],
            excludedDays: [],
            nonBillableDays: [],
            assignedDays: [],
            unresolvedDays: [],
            detailsTruncated: false,
          };
          if (!reasonCode && !rawPeriods) {
            status = "unresolved";
            reasonCode = "MEDICAID_LOC_PERIOD_READER_UNBOUND";
          }
          if (!reasonCode && rawPeriods) {
            const completeness = evaluateRbDayCompleteness({
              arrangement,
              organizationId: actor.organizationId,
              patientId: input.patientId,
              providerEntityId: input.providerEntityId,
              serviceFrom: input.serviceFrom,
              serviceTo: input.serviceTo,
              periods: rawPeriods,
              dayRows: previewReads.dayRows,
              admission: previewReads.admissionSnapshot,
            });
            billableDayCount = completeness.availableEligibleDayCount;
            rbDayCompleteness = {
              status:
                completeness.unresolvedDayCount > 0
                  ? "unresolved"
                  : completeness.missingExpectedDayCount > 0
                    ? "incomplete"
                    : completeness.assignedDayCount > 0
                      ? "blocked"
                      : "complete",
              expectedEligibleDayCount: completeness.expectedEligibleDayCount,
              availableEligibleDayCount: completeness.availableEligibleDayCount,
              missingExpectedDayCount: completeness.missingExpectedDayCount,
              excludedDayCount: completeness.excludedDayCount,
              nonBillableDayCount: completeness.nonBillableDayCount,
              assignedDayCount: completeness.assignedDayCount,
              unresolvedDayCount: completeness.unresolvedDayCount,
              missingExpectedDays: completeness.missingExpectedDays,
              excludedDays: completeness.excludedDays,
              nonBillableDays: completeness.nonBillableDays,
              assignedDays: completeness.assignedDays,
              unresolvedDays: completeness.unresolvedDays,
              detailsTruncated: completeness.detailsTruncated,
            };
            if (completeness.assignedDayCount > 0) {
              reasonCode = "MEDICAID_RB_DAYS_ALREADY_ASSIGNED";
            } else if (completeness.unresolvedDayCount > 0) {
              const unresolved = completeness.unresolvedDays[0]?.reasonCode;
              reasonCode =
                unresolved === "MEDICAID_RB_DAYS_PENDING_RECONCILIATION"
                  ? unresolved
                  : "MEDICAID_RB_DAY_COMPLETENESS_UNRESOLVED";
            } else if (completeness.missingExpectedDayCount > 0) {
              reasonCode = "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION";
            } else if (billableDayCount === 0) {
              reasonCode = "MEDICAID_NO_BILLABLE_RB_DAYS";
            }
            if (reasonCode) status = "blocked";
          }
          return {
            id: arrangement.id,
            facilityName: arrangement.nfFacilityNameSnapshot,
            effectiveFrom: day(arrangement.effectiveFrom),
            effectiveTo: dayN(arrangement.effectiveTo),
            billableDayCount,
            rbDayCompleteness,
            status,
            reasonCode,
          };
        });
        arrangementListStatus = rawPeriods !== null ? "available" : "unavailable";
        // Only one configured service state is returned; eligibility remains a separate recorded fact.
        if (!recordedEligibility.serviceState) {
          recordedEligibility = {
            ...recordedEligibility,
            serviceState: previewReads.serviceState,
          };
        }
      }

      let medicareEvidence: AssemblyPreviewView["medicareEvidence"] = {
        match:
          primaryResolution?.status !== "uniform"
            ? "unresolved"
            : primaryResolution.coverage.coverageKind !== "medicare_ffs"
              ? "not_applicable"
              : "unavailable",
        evidenceStatus: null,
        rangeRelation: null,
        remittanceAdviceRecorded: null,
      };
      if (
        medicareClaimReader &&
        primaryResolution?.status === "uniform" &&
        primaryResolution.coverage.coverageKind === "medicare_ffs"
      ) {
        try {
          const matches = await medicareClaimReader().medicareSecondaryContext(
            actor.organizationId,
            input.patientId,
            { from: input.serviceFrom, to: input.serviceTo },
            {
              providerEntityId: input.providerEntityId,
              admissionId: input.admissionId,
              primaryCoverageId: primaryResolution.coverage.id,
            },
          );
          if (matches.length === 0) {
            medicareEvidence = { ...medicareEvidence, match: "none" };
          } else if (matches.length > 1) {
            medicareEvidence = { ...medicareEvidence, match: "ambiguous" };
          } else {
            const match = matches[0]!;
            medicareEvidence = {
              match: "single",
              evidenceStatus: match.evidenceStatus,
              rangeRelation: match.rangeRelation,
              remittanceAdviceRecorded: match.remittanceAdviceRecorded,
            };
          }
        } catch {
          medicareEvidence = { ...medicareEvidence, match: "unavailable" };
        }
      }

      const stateBillingPolicy: AssemblyPreviewView["stateBillingPolicy"] =
        payerResponsibility === "medicaid_primary"
          ? "not_applicable_to_primary_medicaid"
          : payerResponsibility === "unresolved"
            ? "unresolved"
            : "unconfirmed";
      return {
        primaryCoverage: primaryView,
        medicaidCoverage: medicaidView,
        payerResponsibility,
        recordedEligibility,
        claimKinds,
        rbArrangements: arrangements,
        arrangementListStatus,
        medicareEvidence,
        stateBillingPolicy,
        programResponsibility,
        payerAuthorizationEvidence,
        enrollmentReadiness,
        selectedClearinghouse,
        tradingPartnerCredential,
        pricing,
        electronicSubmissionAvailable: false,
        isAdvisorySnapshot: true,
      };
    },

    // ── route 1 — assemble. The claim row needs three externally-owned values: `patient_payer_id` (M5),
    // `service_state` (the state-level service/credential scope; it does not classify FFS vs MCO) and
    // `state_plan_code_id` (WX-PR-011:
    // resolved from the M24-owned `medicaid_state_plan_code` platform catalog — see the schema file's
    // deviation note on why this is self-owned rather than routed through M40's entity-merge engine).
    // M5's §3.4 PatientCoverageReader gives coverage; the service state comes from the locked M6 admission
    // service-address snapshot. A trading-partner credential only configures transport after that state
    // is determined and cannot establish payer responsibility or permission to transmit.
    //
    // PER-LINE ASSEMBLY: M6 LOC periods are transaction-bound. The currently implemented hospice pricing
    // slice is evidence-backed managed-care Oregon daily RHC; it splits at LOC and payer-rate boundaries
    // and persists immutable pricing snapshots. Unsupported LOC/program/quantity/coding cases fail closed.
    // M24's `rb_day` sweep still creates separate NF_RB lines from the facility's own contracted per-diem,
    // never the state schedule (audit finding M24-F02). `kind` gates which family runs. Backing M8 encounter
    // links remain supplementary and are written only when the signed-encounters reader is bound.
    async assembleClaim(actor: M24Actor, input: AssembleClaimInput): Promise<ClaimView> {
      assertAssemblyRequestShape(input);
      if (!coverage) {
        throw new DegradedError(
          "MEDICAID_COVERAGE_READER_UNBOUND",
          "claim assembly requires M5's PatientCoverageReader seam (not bound in this environment)",
        );
      }
      const preflight = await coverage.claimCoverageForRange({
        organizationId: actor.organizationId,
        patientId: input.patientId,
        from: input.serviceFrom,
        to: input.serviceTo,
      });
      const preflightMedicaid = requireUniformClaimCoverage(preflight.medicaid, "medicaid");
      const preflightPrimary = requireUniformClaimCoverage(preflight.primary, "primary");
      assertMedicaidPayerResponsibility(input.kind, preflightMedicaid, preflightPrimary);
      if (!admissionCadenceReader) {
        throw new DegradedError(
          "MEDICAID_ADMISSION_CADENCE_READER_UNBOUND",
          "claim assembly requires M6's admission status reader to derive the claim cadence (not bound in this environment)",
        );
      }
      return withOrgContext(db, actor, async (tx) => {
        // #877 — re-resolve under a row lock in the claim-write transaction. Coverage replacement
        // now waits until this claim commits, and a change already committed after the optimistic
        // preflight is refused before anything is inserted.
        const locked = await coverage.claimCoverageSnapshotInTransaction(tx, {
          organizationId: actor.organizationId,
          patientId: input.patientId,
          from: input.serviceFrom,
          to: input.serviceTo,
        });
        if (
          coverageResolutionKey(locked.medicaid) !== coverageResolutionKey(preflight.medicaid) ||
          coverageResolutionKey(locked.primary) !== coverageResolutionKey(preflight.primary)
        ) {
          throw new ConflictError(
            "MEDICAID_COVERAGE_CHANGED",
            "Primary or Medicaid coverage changed while this claim was being assembled. Reload coverage and assemble again.",
          );
        }
        const lockedMedicaid = requireUniformClaimCoverage(locked.medicaid, "medicaid");
        const lockedPrimary = requireUniformClaimCoverage(locked.primary, "primary");
        assertMedicaidPayerResponsibility(input.kind, lockedMedicaid, lockedPrimary);
        const patientLifecycleIssue = patientLifecycleServiceRangeIssue(
          locked.patientLifecycle,
          input.serviceTo,
        );
        if (patientLifecycleIssue) {
          throw new ConflictError(patientLifecycleIssue.code, patientLifecycleIssue.message);
        }
        // The M6 admission row is the per-admission serialization point. FOR UPDATE makes concurrent
        // assemblers derive cadence sequentially and also serializes against discharge writers.
        const admission = await admissionCadenceReader.cadenceSnapshotInTransaction(
          tx,
          actor.organizationId,
          input.admissionId,
        );
        if (!admission) {
          throw new NotFoundError("admission");
        }
        if (
          admission.patientId !== input.patientId ||
          admission.providerEntityId !== input.providerEntityId
        ) {
          throw new ConflictError(
            "MEDICAID_ADMISSION_IDENTITY_MISMATCH",
            "the admission does not belong to the selected patient and provider entity",
          );
        }
        const admissionIssue = admissionServiceRangeIssue(admission, input.serviceTo);
        if (admissionIssue) {
          throw new ConflictError(admissionIssue.code, admissionIssue.message);
        }
        const inclusiveLocEndDate = inclusiveLocEndDateForAdmission(admission);
        if (!admissionCadenceReader.periodsForAdmissionInTransaction) {
          throw new DegradedError(
            "MEDICAID_LOC_PERIOD_TRANSACTION_READER_UNBOUND",
            "claim assembly requires M6's transaction-bound level-of-care reader",
          );
        }
        const rawPeriods = await admissionCadenceReader.periodsForAdmissionInTransaction(
          tx,
          actor.organizationId,
          input.admissionId,
        );
        let rbArrangement: RbArrangementRow | null = null;
        const selectedRbDays: (typeof schema.rbDay.$inferSelect)[] = [];
        if (input.kind !== "hospice_only") {
          const arrangementRows = await tx
            .select()
            .from(A)
            .where(
              and(eq(A.organizationId, actor.organizationId), eq(A.id, input.rbArrangementId!)),
            )
            .limit(1)
            .for("update");
          rbArrangement = arrangementRows[0] ?? null;
          if (!rbArrangement) throw new NotFoundError("R&B arrangement not found");
          const serviceFrom = day(input.serviceFrom);
          const serviceTo = day(input.serviceTo);
          const issue = arrangementIssue(
            rbArrangement,
            actor.organizationId,
            input.patientId,
            input.providerEntityId,
            serviceFrom,
            serviceTo,
          );
          if (issue) throwAssemblyIssue(issue);

          // Lock every patient day in the requested interval, not only the selected arrangement's
          // currently-billable rows. A day already owned by another claim or a conflicting arrangement
          // must not disappear from a partial assembly. Stable ordering keeps overlapping claims aligned.
          const dayRows = await tx
            .select()
            .from(RD)
            .where(
              and(
                eq(RD.organizationId, actor.organizationId),
                eq(RD.patientId, input.patientId),
                gte(RD.serviceDate, new Date(`${serviceFrom}T00:00:00.000Z`)),
                lte(RD.serviceDate, new Date(`${serviceTo}T00:00:00.000Z`)),
              ),
            )
            .orderBy(RD.serviceDate, RD.id)
            .for("update");
          if (dayRows.some((rbd) => rbd.status === "billed")) {
            throw new ConflictError(
              "MEDICAID_RB_DAYS_ALREADY_ASSIGNED",
              "One or more Room & Board days in this service range already belong to a claim. Reconcile the existing claim before assembling an overlapping claim.",
            );
          }
          if (dayRows.some((rbd) => rbd.status === "pending")) {
            throw new ConflictError(
              "MEDICAID_RB_DAYS_PENDING_RECONCILIATION",
              "One or more Room & Board days in this service range are not yet classified for billing. Reconcile the day records before assembling this claim.",
            );
          }
          for (const rbd of dayRows) {
            if (rbd.status === "voided") {
              if (rbd.medicaidClaimLineId !== null) {
                throw new ConflictError(
                  "MEDICAID_RB_DAY_SNAPSHOT_INVALID",
                  "A voided Room & Board day still references a claim line and requires reconciliation.",
                );
              }
              continue;
            }
            if (rbd.status === "excluded") {
              if (rbd.medicaidClaimLineId !== null) {
                throw new ConflictError(
                  "MEDICAID_RB_DAY_SNAPSHOT_INVALID",
                  "An excluded Room & Board day still references a claim line and requires reconciliation.",
                );
              }
              continue;
            }
            const dayIssue = rbDayIssue(rbd, rbArrangement, actor.organizationId, input);
            if (dayIssue) throwAssemblyIssue(dayIssue);
            const admissionEndIssue = rbDayAdmissionEndIssue(rbd, admission);
            if (admissionEndIssue) throwAssemblyIssue(admissionEndIssue);
            const inclusiveDeathDate =
              admission.stayEndFacts.dischargeReason === "death"
                ? (admission.stayEndFacts.deceasedDate ?? admission.stayEndFacts.dischargeDate)
                : null;
            const locIssue = rbDayLocSnapshotIssue(rbd, rawPeriods, inclusiveDeathDate);
            if (locIssue) throwAssemblyIssue(locIssue);
            selectedRbDays.push(rbd);
          }
          const completeness = evaluateRbDayCompleteness({
            arrangement: rbArrangement,
            organizationId: actor.organizationId,
            patientId: input.patientId,
            providerEntityId: input.providerEntityId,
            serviceFrom: input.serviceFrom,
            serviceTo: input.serviceTo,
            periods: rawPeriods,
            dayRows,
            admission,
          });
          if (completeness.missingExpectedDayCount > 0) {
            throw new ConflictError(
              "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION",
              "One or more authoritative eligible Room & Board days have not been materialized. Reconcile the Room & Board day records before assembly.",
            );
          }
          if (
            completeness.unresolvedDayCount > 0 ||
            completeness.claimableServiceDates.length !== selectedRbDays.length
          ) {
            throw new ConflictError(
              "MEDICAID_RB_DAY_COMPLETENESS_UNRESOLVED",
              "Room & Board day evidence does not establish a complete, consistent service period. Reconcile the day and clinical records before assembly.",
            );
          }
          if (selectedRbDays.length === 0) {
            throw new ConflictError(
              "MEDICAID_NO_BILLABLE_RB_DAYS",
              "No available billable Room & Board days exist for the selected arrangement and service range.",
            );
          }
        }
        // Service jurisdiction comes from the locked M6 admission's recorded service address.
        // A trading-partner credential configures a route after jurisdiction is known; it cannot
        // make an otherwise unrelated service appear to be in its state.
        const serviceState = admission.serviceAddressState?.trim().toUpperCase() ?? null;
        if (!serviceState || !/^[A-Z]{2}$/.test(serviceState)) {
          throw new ConflictError(
            "MEDICAID_SERVICE_JURISDICTION_UNRESOLVED",
            "the admission has no valid service-address state; record the service location before assembling a Medicaid claim",
          );
        }
        const from = new Date(input.serviceFrom);
        const planRows = await tx
          .select({ id: SPC.id, planCode: SPC.planCode })
          .from(SPC)
          .where(
            and(
              eq(SPC.stateCode, serviceState),
              eq(SPC.isStateDefault, true),
              lte(SPC.effectiveFrom, from),
              or(isNull(SPC.effectiveTo), gte(SPC.effectiveTo, from)),
            ),
          )
          .orderBy(desc(SPC.effectiveFrom))
          .limit(1);
        const plan = planRows[0];
        if (!plan) {
          throw new DegradedError(
            "MEDICAID_STATE_PLAN_CODE_CATALOG_MISSING",
            `no active medicaid_state_plan_code default row is loaded for state ${serviceState} as of ${day(input.serviceFrom)} — load the platform catalog before assembling a ${serviceState} claim`,
          );
        }
        // Program identity is separate from M5's coverage row. Only verified assignments that
        // cover the complete inclusive claim window can produce a resolved payer snapshot.
        const programRows = await tx
          .select({
            id: PA.id,
            programKind: PA.programKind,
            canonicalPayerId: PA.canonicalPayerId,
            status: PA.status,
            effectiveFrom: PA.effectiveFrom,
            effectiveTo: PA.effectiveTo,
            payerSnapshot: PA.payerSnapshot,
          })
          .from(PA)
          .where(
            and(
              eq(PA.organizationId, actor.organizationId),
              eq(PA.patientId, input.patientId),
              eq(PA.patientPayerId, lockedMedicaid.id),
              eq(PA.admissionId, input.admissionId),
              eq(PA.providerEntityId, input.providerEntityId),
              eq(PA.serviceState, serviceState),
              lte(PA.effectiveFrom, input.serviceTo),
              or(isNull(PA.effectiveTo), gte(PA.effectiveTo, input.serviceFrom)),
            ),
          )
          .orderBy(PA.effectiveFrom, PA.id)
          .for("share");
        let programResolution = resolveProgramResponsibility(
          programRows.map((row) => ({
            id: row.id,
            programKind: row.programKind as
              | "ffs_open_card"
              | "managed_care"
              | "other_managed_care"
              | "unsupported",
            canonicalPayerId: row.canonicalPayerId,
            status: row.status,
            effectiveFrom: day(row.effectiveFrom),
            effectiveTo: row.effectiveTo ? day(row.effectiveTo) : null,
          })),
          day(input.serviceFrom),
          day(input.serviceTo),
        );
        let canonicalPayer: Awaited<ReturnType<CanonicalPayerIdentityReader["resolvePayer"]>> =
          null;
        if (programResolution.status === "verified") {
          canonicalPayer = canonicalPayerReader
            ? await canonicalPayerReader.resolvePayer(
                actor.organizationId,
                programResolution.canonicalPayerId,
              )
            : null;
          if (!canonicalPayer) {
            programResolution = {
              status: "unavailable",
              programKind: "unresolved",
              canonicalPayerId: null,
              assignmentIds: programResolution.assignmentIds,
              reasonCode: canonicalPayerReader
                ? "CANONICAL_PAYER_UNRESOLVED"
                : "CANONICAL_PAYER_READER_UNBOUND",
            };
          } else if (
            canonicalPayer.kind !== "medicaid" ||
            canonicalPayer.stateCode !== serviceState ||
            canonicalPayer.status !== "active"
          ) {
            programResolution = {
              status: "unsupported",
              programKind: "unsupported",
              canonicalPayerId: null,
              assignmentIds: programResolution.assignmentIds,
              reasonCode: "CANONICAL_PAYER_STATE_OR_KIND_MISMATCH",
            };
            canonicalPayer = null;
          } else {
            const classifications = await canonicalPayerReader?.medicaidProgramClassifications?.(
              actor.organizationId,
              canonicalPayer.id,
              serviceState,
              day(input.serviceFrom),
              day(input.serviceTo),
            );
            const classification = qualifyMedicaidProgramClassification(
              classifications ?? [],
              programResolution.programKind,
              canonicalPayer.id,
              serviceState,
              day(input.serviceFrom),
              day(input.serviceTo),
            );
            if (!classification.qualified) {
              programResolution = {
                status: "unavailable",
                programKind: "unresolved",
                canonicalPayerId: null,
                assignmentIds: programResolution.assignmentIds,
                reasonCode: classification.reasonCode,
              };
              canonicalPayer = null;
            } else {
              programResolution = { ...programResolution, canonicalPayerId: canonicalPayer.id };
            }
          }
        }
        const programAssignmentId =
          programResolution.status === "verified" && programResolution.assignmentIds.length === 1
            ? programResolution.assignmentIds[0]!
            : null;
        const selectedProgram =
          programResolution.status === "verified"
            ? programRows.find((row) => row.id === programResolution.assignmentIds[0])
            : null;
        if (!ccnReader) {
          throw new DegradedError(
            "MEDICAID_CCN_READER_UNBOUND",
            "claim assembly requires the provider-entity CCN reader (not bound in this environment)",
          );
        }
        const ccn = await ccnReader.ccnForProviderEntity(
          actor.organizationId,
          input.providerEntityId,
        );
        if (!ccn) {
          throw new ConflictError(
            "MEDICAID_PROVIDER_ENTITY_NOT_FOUND",
            "the provider entity on this claim does not exist or carries no CCN",
          );
        }
        const claimId = randomUUID();
        const controlNumber = deriveMedicaidControlNumber({
          ccn,
          serviceState,
          serviceFrom: day(input.serviceFrom),
          claimId,
          attemptIndex: 0,
        });
        const priorClaims = await tx
          .select({
            state: C.state,
            tob: C.tob,
            kind: C.kind,
            serviceFrom: C.serviceFrom,
            serviceTo: C.serviceTo,
          })
          .from(C)
          .where(
            and(eq(C.organizationId, actor.organizationId), eq(C.admissionId, input.admissionId)),
          );
        const overlappingHospiceClaim =
          input.kind === "rb_only"
            ? null
            : priorClaims.find(
                (prior) =>
                  prior.kind !== "rb_only" &&
                  isMedicaidCadenceBearingClaim(prior) &&
                  day(prior.serviceFrom) <= input.serviceTo &&
                  day(prior.serviceTo) >= input.serviceFrom,
              );
        if (overlappingHospiceClaim) {
          throw new ConflictError(
            "MEDICAID_HOSPICE_SERVICE_RANGE_ALREADY_CLAIMED",
            "An active hospice claim already covers one or more service dates in this range. Reconcile or correct the existing claim before assembling another draft.",
          );
        }
        const hasPriorClaimForAdmission = priorClaims.some(isMedicaidCadenceBearingClaim);
        const tob = deriveMedicaidTobFromAdmission({
          hasPriorClaimForAdmission,
          dischargedAt: dayN(admission.dischargedAt),
          serviceTo: day(input.serviceTo),
        });
        const inserted = await tx
          .insert(C)
          .values({
            id: claimId,
            organizationId: actor.organizationId,
            providerEntityId: input.providerEntityId,
            patientId: input.patientId,
            patientPayerId: lockedMedicaid.id,
            admissionId: input.admissionId,
            serviceState,
            kind: input.kind,
            tob,
            serviceFrom: new Date(input.serviceFrom),
            serviceTo: new Date(input.serviceTo),
            statePlanCodeId: plan.id,
            statePlanCodeSnapshot: plan.planCode,
            medicaidProgramKind: programResolution.programKind,
            canonicalPayerId:
              programResolution.status === "verified" ? programResolution.canonicalPayerId : null,
            programAssignmentId,
            programResolutionSnapshot: {
              status: programResolution.status,
              reasonCode: programResolution.reasonCode,
              assignmentIds: programResolution.assignmentIds,
              serviceFrom: day(input.serviceFrom),
              serviceTo: day(input.serviceTo),
              serviceState,
              payerSnapshot: canonicalPayer
                ? {
                    id: canonicalPayer.id,
                    displayName: canonicalPayer.displayName,
                    stateCode: canonicalPayer.stateCode,
                    kind: canonicalPayer.kind,
                  }
                : (selectedProgram?.payerSnapshot ?? null),
            },
            mcoId:
              programResolution.status === "verified" &&
              programResolution.programKind === "managed_care"
                ? programResolution.canonicalPayerId
                : null,
            mcoSnapshot:
              programResolution.status === "verified" &&
              programResolution.programKind === "managed_care"
                ? canonicalPayer
                  ? {
                      id: canonicalPayer.id,
                      displayName: canonicalPayer.displayName,
                      stateCode: canonicalPayer.stateCode,
                      kind: canonicalPayer.kind,
                    }
                  : (selectedProgram?.payerSnapshot ?? null)
                : null,
            rbArrangementId: input.rbArrangementId ?? null,
            medicareClaimId: null,
            rbDayCountSnapshot: selectedRbDays.length,
            medicaidClaimControlNumber: controlNumber,
            state: "DRAFT",
            createdByMembershipId: actor.userId,
            updatedByMembershipId: actor.userId,
          })
          .returning();

        // Per-line assembly writes only the currently supported, source-backed RHC daily pricing slice.
        // R&B remains on its existing path; CHC/IRC/GIP/FFS without their own qualified evidence fail closed.
        let nextLineNumber = 1;
        if (input.kind !== "rb_only") {
          const deathPeriodId = inclusiveDeathLocPeriodId(rawPeriods, inclusiveLocEndDate);
          const hasOverlappingLocDays = rawPeriods.some((period) => {
            const periodFrom = day(period.effectiveAt);
            const periodTo =
              m6LocClaimEndDate(
                period.endedAt,
                period.id === deathPeriodId ? inclusiveLocEndDate : null,
              ) ?? day(input.serviceTo);
            return periodFrom <= day(input.serviceTo) && periodTo >= day(input.serviceFrom);
          });
          if (!hasOverlappingLocDays) {
            throw new ConflictError(
              "MEDICAID_NO_BILLABLE_LOC_DAYS",
              "no supported hospice level-of-care days overlap this claim window",
            );
          }
          const overlappingLocPeriods = rawPeriods.filter((period) => {
            const from = day(period.effectiveAt);
            const to = m6LocClaimEndDate(period.endedAt) ?? day(input.serviceTo);
            return from <= day(input.serviceTo) && to >= day(input.serviceFrom);
          });
          const ircOnly =
            overlappingLocPeriods.length === 1 &&
            overlappingLocPeriods[0]!.levelOfCare === "inpatient_respite_care";
          const gipOnly =
            overlappingLocPeriods.length === 1 &&
            overlappingLocPeriods[0]!.levelOfCare === "general_inpatient_care";
          if (
            overlappingLocPeriods.some(
              (period) => period.levelOfCare === "inpatient_respite_care",
            ) &&
            (!ircOnly || input.kind !== "hospice_only")
          ) {
            throw new DegradedError(
              "MEDICAID_IRC_MIXED_SERVICE_UNSUPPORTED",
              "local IRC preparation requires one continuous IRC level of care without another service or Room and Board",
            );
          }
          if (
            overlappingLocPeriods.some(
              (period) => period.levelOfCare === "general_inpatient_care",
            ) &&
            (!gipOnly || input.kind !== "hospice_only")
          ) {
            throw new DegradedError(
              "MEDICAID_GIP_MIXED_SERVICE_UNSUPPORTED",
              "local own-IPU GIP preparation requires one continuous GIP level of care without another service or Room and Board",
            );
          }
          const encounters = signedEncounters
            ? await signedEncounters.encountersInWindow(
                actor.organizationId,
                input.patientId,
                input.serviceFrom,
                input.serviceTo,
              )
            : [];
          if (
            programResolution.status !== "verified" ||
            programResolution.programKind !== "managed_care" ||
            !programResolution.canonicalPayerId
          ) {
            throw new DegradedError(
              "MEDICAID_RATE_POLICY_UNRESOLVED",
              "the supported local RHC pricing path requires verified managed-care payer identity",
            );
          }
          // Take the rate and evidence locks BEFORE reading the clock: a rate or evidence correction that commits
          // while this waits is then older than assessedAt, so the engine prices its head and the snapshot insert
          // guard (which refuses a row that has a successor) accepts the result.
          await lockHospiceBillingEvidenceScope(
            tx,
            {
              organizationId: actor.organizationId,
              providerEntityId: input.providerEntityId,
              patientId: input.patientId,
              admissionId: input.admissionId,
              canonicalPayerId: programResolution.canonicalPayerId,
              programKind: "managed_care",
              serviceState,
            },
            gipOnly ? "GIP" : ircOnly ? "IRC" : "RHC",
          );
          const electionHistory = electionHistoryReader
            ? await electionHistoryReader.readInTransaction(tx, {
                organizationId: actor.organizationId,
                providerEntityId: input.providerEntityId,
                patientId: input.patientId,
                admissionId: input.admissionId,
              })
            : null;
          const assessedAt = new Date().toISOString();
          const priceScope = {
            organizationId: actor.organizationId,
            providerEntityId: input.providerEntityId,
            patientId: input.patientId,
            admissionId: input.admissionId,
            admissionVersion: admission.version,
            canonicalPayerId: programResolution.canonicalPayerId,
            programKind: "managed_care" as const,
            serviceState,
            serviceFrom: day(input.serviceFrom),
            serviceTo: day(input.serviceTo),
            assessedAt,
            inclusiveEndDate: inclusiveLocEndDate,
          };
          if (!inHomeRespiteEvidenceReader) {
            throw new DegradedError(
              "MEDICAID_IN_HOME_RESPITE_READER_UNAVAILABLE",
              "M8 in-home respite evidence must be checked before local hospice pricing",
            );
          }
          const respiteProjection = await inHomeRespiteEvidenceReader.readInTransaction(tx, {
            organizationId: actor.organizationId,
            providerEntityId: input.providerEntityId,
            patientId: input.patientId,
            admissionId: input.admissionId,
            serviceFrom: priceScope.serviceFrom,
            serviceTo: priceScope.serviceTo,
          });
          if (respiteProjection.status !== "none") {
            throw new DegradedError(
              respiteProjection.status === "current"
                ? "MEDICAID_IN_HOME_RESPITE_POLICY_UNQUALIFIED"
                : "MEDICAID_IN_HOME_RESPITE_EVIDENCE_UNRESOLVED",
              "delivered in-home respite overlaps this claim window; its relationship to the other hospice service and billing policy is unresolved",
            );
          }
          const evidenceResult = gipOnly
            ? await readMedicaidGipBillingEvidence(tx, priceScope)
            : ircOnly
              ? await readMedicaidIrcBillingEvidence(tx, priceScope)
              : await readMedicaidHospiceBillingEvidence(tx, priceScope);
          const evidenceReasonCode = billingEvidenceReasonCode(evidenceResult);
          if (
            ((ircOnly || gipOnly) && evidenceResult.status !== "verified") ||
            (!ircOnly &&
              !gipOnly &&
              evidenceResult.status !== "verified" &&
              evidenceResult.status !== "segmentation_required")
          ) {
            throw new DegradedError(
              "MEDICAID_BILLING_EVIDENCE_UNRESOLVED",
              `source-backed locality, quality, charge, and local coding evidence is ${evidenceReasonCode.toLowerCase().replaceAll("_", " ")}`,
            );
          }
          const rateRows = await readMedicaidRatePolicyLineage(tx, {
            organizationId: actor.organizationId,
            providerEntityId: input.providerEntityId,
            canonicalPayerId: programResolution.canonicalPayerId,
            programKind: "managed_care",
            serviceState,
            serviceTo: priceScope.serviceTo,
            assessedAt,
          });
          let pricingPlan: RHCPricePlanResult;
          if (ircOnly) {
            const locPeriod = overlappingLocPeriods[0]!;
            const episode = ircPricingEpisodeReader
              ? await ircPricingEpisodeReader.readInTransaction(tx, {
                  organizationId: actor.organizationId,
                  providerEntityId: input.providerEntityId,
                  patientId: input.patientId,
                  admissionId: input.admissionId,
                  locPeriodId: locPeriod.id,
                  serviceFrom: priceScope.serviceFrom,
                  serviceTo: priceScope.serviceTo,
                })
              : null;
            const facilityKinds = episode
              ? await facilityKindsInTransaction(tx, [{ facilityId: episode.facilityId }])
              : new Map<string, PlaceOfServiceFacilityKind>();
            pricingPlan =
              evidenceResult.status === "verified"
                ? resolveIrcDailyPricingPlan({
                    scope: priceScope,
                    evidence: evidenceResult.row,
                    locPeriods: rawPeriods,
                    rates: rateRows.map(rateRowAsFact),
                    episode,
                    facilityKinds,
                  })
                : {
                    status: "unresolved" as const,
                    reasonCode: billingEvidenceReasonCode(evidenceResult),
                  };
          } else if (gipOnly) {
            const locPeriod = overlappingLocPeriods[0]!;
            const stay = gipPricingStayReader
              ? await gipPricingStayReader.readInTransaction(tx, {
                  organizationId: actor.organizationId,
                  providerEntityId: input.providerEntityId,
                  patientId: input.patientId,
                  admissionId: input.admissionId,
                  locPeriodId: locPeriod.id,
                  serviceFrom: priceScope.serviceFrom,
                  serviceTo: priceScope.serviceTo,
                  assessedAt,
                })
              : null;
            const facilityKinds = stay
              ? await facilityKindsInTransaction(tx, [{ facilityId: stay.facilityId }])
              : new Map<string, PlaceOfServiceFacilityKind>();
            pricingPlan =
              evidenceResult.status === "verified"
                ? resolveGipDailyPricingPlan({
                    scope: priceScope,
                    evidence: evidenceResult.row,
                    locPeriods: rawPeriods,
                    rates: rateRows.map(rateRowAsFact),
                    stay,
                    facilityKinds,
                  })
                : {
                    status: "unresolved",
                    reasonCode: billingEvidenceReasonCode(evidenceResult),
                  };
          } else {
            const residenceSpans = residenceReader
              ? await residenceReader.residencesBetweenInTransaction(
                  tx,
                  actor.organizationId,
                  input.patientId,
                  priceScope.serviceFrom,
                  priceScope.serviceTo,
                )
              : [];
            const facilityKinds = await facilityKindsInTransaction(tx, residenceSpans);
            pricingPlan = resolveRhcDailyPricingPlan({
              scope: priceScope,
              evidence:
                evidenceResult.status === "verified"
                  ? evidenceResult.row
                  : evidenceResult.status === "segmentation_required"
                    ? evidenceResult.rows
                    : [],
              locPeriods: rawPeriods,
              rates: rateRows.map(rateRowAsFact),
              residenceSpans,
              facilityKinds,
              electionHistory,
            });
          }
          if (pricingPlan.status !== "resolved") {
            throw new DegradedError(
              "MEDICAID_RATE_POLICY_UNRESOLVED",
              `the local ${gipOnly ? "GIP" : ircOnly ? "IRC" : "RHC"} daily pricing facts are ${pricingPlan.reasonCode.toLowerCase().replaceAll("_", " ")}`,
            );
          }
          if (pricingPlan.lines.length === 0) {
            throw new ConflictError(
              "MEDICAID_NO_BILLABLE_LOC_DAYS",
              "no supported RHC service days overlap this claim window",
            );
          }
          for (const planLine of pricingPlan.lines) {
            const insertedLine = await tx
              .insert(L)
              .values({
                organizationId: actor.organizationId,
                providerEntityId: input.providerEntityId,
                medicaidClaimId: claimId,
                lineNumber: nextLineNumber,
                serviceDate: new Date(planLine.serviceFrom),
                serviceDateTo: new Date(planLine.serviceTo),
                revenueCode: planLine.revenueCode,
                qCode: planLine.hcpcsCode,
                levelOfCare:
                  planLine.integrityFacts.levelOfCare === "GIP"
                    ? "GIP"
                    : planLine.integrityFacts.levelOfCare === "IRC"
                      ? "IRC"
                      : "RHC",
                locPeriodId: planLine.locPeriodId,
                units: planLine.units,
                rateAtAssemblyCents: planLine.rateCents,
                stateRateScheduleIdSnapshot: null,
                payerRatePolicyIdSnapshot: planLine.rate.id,
                chargesCents: planLine.chargesCents,
                isRb: false,
              })
              .returning({ id: L.id });
            const snapshotFacts = {
              ...planLine.integrityFacts,
              medicaidClaimId: claimId,
              claimLineId: insertedLine[0]!.id,
              assessmentTimestamp: assessedAt,
            };
            await tx.insert(schema.medicaidClaimLinePricingSnapshot).values({
              organizationId: actor.organizationId,
              providerEntityId: input.providerEntityId,
              medicaidClaimId: claimId,
              medicaidClaimLineId: insertedLine[0]!.id,
              payerRatePolicyId: planLine.rate.id,
              billingEvidenceId: planLine.evidence.id,
              snapshotSchemaVersion: planLine.snapshotSchemaVersion,
              assessedAt: new Date(assessedAt),
              fingerprint: await databasePricingSnapshotFingerprint(tx, snapshotFacts),
              snapshot: assertSupportedRhcPricingSnapshotPayload(
                snapshotFacts,
                planLine.snapshotSchemaVersion,
              ),
              createdByMembershipId: actor.userId,
            });
            for (const encounter of encounters.filter(
              (candidate) =>
                candidate.serviceDate >= planLine.serviceFrom &&
                candidate.serviceDate <= planLine.serviceTo &&
                candidate.organizationId === actor.organizationId &&
                candidate.providerEntityId === input.providerEntityId &&
                candidate.patientId === input.patientId &&
                candidate.admissionId === input.admissionId &&
                (candidate.status === "signed" || candidate.status === "cosigned"),
            )) {
              await tx.insert(LE).values({
                medicaidClaimLineId: insertedLine[0]!.id,
                encounterId: encounter.encounterId,
                organizationId: actor.organizationId,
              });
            }
            nextLineNumber += 1;
          }
        }
        if (input.kind !== "hospice_only" && rbArrangement) {
          for (const rbd of selectedRbDays) {
            const insertedLine = await tx
              .insert(L)
              .values({
                organizationId: actor.organizationId,
                providerEntityId: input.providerEntityId,
                medicaidClaimId: claimId,
                lineNumber: nextLineNumber++,
                serviceDate: rbd.serviceDate,
                serviceDateTo: rbd.serviceDate,
                revenueCode: "0658",
                qCode: "Q5003",
                levelOfCare: "NF_RB",
                locPeriodId: rbd.locPeriodIdSnapshot,
                units: 1,
                rateAtAssemblyCents: rbd.perDiemCentsSnapshot,
                stateRateScheduleIdSnapshot: null,
                chargesCents: rbd.perDiemCentsSnapshot,
                isRb: true,
                rbDayId: rbd.id,
                locationId: rbd.locationId,
              })
              .returning({ id: L.id });
            const transitioned = await tx
              .update(RD)
              .set({
                status: "billed",
                medicaidClaimLineId: insertedLine[0]!.id,
                version: sql`${RD.version} + 1`,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(RD.id, rbd.id),
                  eq(RD.organizationId, actor.organizationId),
                  eq(RD.version, rbd.version),
                  eq(RD.status, "billable"),
                  isNull(RD.medicaidClaimLineId),
                ),
              )
              .returning({ id: RD.id });
            if (transitioned.length !== 1) {
              throw new ConflictError(
                "MEDICAID_RB_DAY_CONSUMPTION_CONFLICT",
                "A Room & Board day changed while this claim was being assembled. Reload the day records before retrying.",
              );
            }
          }
        }

        const assembledLineFlags = await tx
          .select({ isRb: L.isRb })
          .from(L)
          .where(
            and(
              eq(L.organizationId, actor.organizationId),
              eq(L.providerEntityId, input.providerEntityId),
              eq(L.medicaidClaimId, claimId),
            ),
          );
        const structureFailure = claimStructureFailure({
          kind: input.kind,
          hasRbArrangement: inserted[0]!.rbArrangementId !== null,
          hospiceLineCount: assembledLineFlags.filter((line) => !line.isRb).length,
          rbLineCount: assembledLineFlags.filter((line) => line.isRb).length,
        });
        const structureError = claimStructureError(structureFailure);
        if (structureError) throwAssemblyIssue(structureError);

        await recordHistory(
          tx,
          actor.organizationId,
          claimId,
          null,
          "DRAFT",
          actor.userId,
          "assemble",
        );
        await outbox.publish(tx, {
          eventName: "m24.medicaid_claim.draft_created",
          organizationId: actor.organizationId,
          aggregateKind: "medicaid_claim",
          aggregateId: claimId,
          payload: {
            organizationId: actor.organizationId,
            claimId,
            providerEntityId: input.providerEntityId,
            patientId: input.patientId,
            admissionId: input.admissionId,
            state: "DRAFT",
            kind: input.kind,
            tob,
            serviceFrom: new Date(input.serviceFrom).toISOString(),
            serviceTo: new Date(input.serviceTo).toISOString(),
          },
        });
        return toClaimView(inserted[0]!);
      });
    },

    async updateDraftClaim(actor, claimId, input: UpdateDraftClaimInput) {
      return withOrgContext(db, actor, async (tx) => {
        const claim = await loadClaim(tx, claimId);
        if (claim.state !== "DRAFT")
          throw new ConflictError("CLAIM_NOT_DRAFT", "only a DRAFT claim is editable");
        assertVersion(claim, input.expectedVersion);
        const updated = await tx
          .update(C)
          .set({
            version: claim.version + 1,
            updatedAt: new Date(),
            updatedByMembershipId: actor.userId,
          })
          .where(eq(C.id, claimId))
          .returning();
        return toClaimView(updated[0]!);
      });
    },

    async deleteDraftClaim(actor, claimId, expectedVersion) {
      await withOrgContext(db, actor, async (tx) => {
        const claim = await loadClaim(tx, claimId, true);
        if (claim.state !== "DRAFT")
          throw new ConflictError("CLAIM_NOT_DRAFT", "only a DRAFT claim is deletable");
        assertVersion(claim, expectedVersion);
        // The application role has no DELETE grant on claims and the assembly history is append-only.
        // Do not turn this DELETE endpoint into an undocumented soft delete; use the explicit lifecycle.
        throw new ConflictError(
          "MEDICAID_DRAFT_DELETE_UNSUPPORTED",
          "Assembled claims retain their lines and append-only history. Use the audited abandon action; an R&B draft with reserved days remains blocked until those days can be safely reconciled.",
        );
      });
    },

    async validateClaim(actor, claimId) {
      return withOrgContext(db, actor, async (tx) => {
        // Lock first so applyOverride (which locks the claim to check the latest run) serialises against this run.
        // Lock order is claim -> run/result inserts here; applyOverride takes only the claim lock, so no cycle.
        const claim = await loadClaim(tx, claimId, true);
        if (claim.state === "ABANDONED") {
          throw new ConflictError(
            "MEDICAID_CLAIM_ABANDONED",
            "An abandoned Medicaid claim is retained for history and cannot be validated or returned to an active billing state.",
          );
        }
        if (claim.replacesClaimId !== null || claim.tob === "817" || claim.tob === "818") {
          throw new ConflictError(
            "MEDICAID_ADJUSTMENT_INTERNAL_REVIEW_ONLY",
            "Local adjustment drafts use the replacement reconstruction review. Ordinary validation cannot mark an unqualified replacement or void as ready for submission.",
          );
        }
        const lineRows = await tx
          .select()
          .from(schema.medicaidClaimLine)
          .where(eq(schema.medicaidClaimLine.medicaidClaimId, claimId))
          .orderBy(schema.medicaidClaimLine.lineNumber);
        const structureFailure = claimStructureFailure({
          kind: claim.kind,
          hasRbArrangement: claim.rbArrangementId !== null,
          hospiceLineCount: lineRows.filter((line) => !line.isRb).length,
          rbLineCount: lineRows.filter((line) => line.isRb).length,
        });
        if (lineRows.some((line) => !line.isRb && line.rbDayId !== null)) {
          throw new ConflictError(
            "MEDICAID_CLAIM_STRUCTURE_INVALID",
            "A non-R&B line references a Room & Board day. Reconcile the claim before validation.",
          );
        }
        const structureError = claimStructureError(structureFailure);
        if (structureError) {
          throw new ConflictError(
            "MEDICAID_CLAIM_STRUCTURE_INVALID",
            "This claim's line families do not match its claim kind. It cannot be validated for readiness.",
          );
        }
        if (
          claim.rbDayCountSnapshot !== null &&
          claim.rbDayCountSnapshot !== lineRows.filter((line) => line.isRb).length
        ) {
          throw new ConflictError(
            "MEDICAID_RB_DAY_COUNT_MISMATCH",
            "The claim's Room & Board day snapshot does not match its stored lines. Reconcile the claim before validation.",
          );
        }
        if (claim.medicareClaimId !== null) {
          throw new ConflictError(
            "MEDICAID_MEDICARE_LINKAGE_UNSUPPORTED",
            "A Medicare claim identifier alone is not adjudication or payment evidence. This unsupported COB claim cannot be validated.",
          );
        }

        if (!coverage) {
          throw new DegradedError(
            "MEDICAID_COVERAGE_READER_UNBOUND",
            "claim validation requires M5's range-wide coverage reader to recheck payer responsibility",
          );
        }
        const payerSnapshot = await coverage.claimCoverageSnapshotInTransaction(tx, {
          organizationId: actor.organizationId,
          patientId: claim.patientId,
          from: day(claim.serviceFrom),
          to: day(claim.serviceTo),
        });
        const patientLifecycleIssue = patientLifecycleServiceRangeIssue(
          payerSnapshot.patientLifecycle,
          day(claim.serviceTo),
        );
        if (patientLifecycleIssue) {
          throw new ConflictError(patientLifecycleIssue.code, patientLifecycleIssue.message);
        }
        const resolvedMedicaid = requireUniformClaimCoverage(payerSnapshot.medicaid, "medicaid");
        const resolvedPrimary = requireUniformClaimCoverage(payerSnapshot.primary, "primary");
        if (resolvedMedicaid.id !== claim.patientPayerId) {
          throw new ConflictError(
            "MEDICAID_COVERAGE_CHANGED",
            "The Medicaid coverage linked to this draft is no longer the coverage resolved for its full service period.",
          );
        }
        assertMedicaidPayerResponsibility(claim.kind, resolvedMedicaid, resolvedPrimary);
        if (!admissionCadenceReader) {
          throw new DegradedError(
            "MEDICAID_ADMISSION_CADENCE_READER_UNBOUND",
            "claim validation requires M6's admission status reader to recheck the stay-end facts",
          );
        }
        const admission = await admissionCadenceReader.cadenceSnapshotInTransaction(
          tx,
          actor.organizationId,
          claim.admissionId,
        );
        if (
          !admission ||
          admission.patientId !== claim.patientId ||
          admission.providerEntityId !== claim.providerEntityId
        ) {
          throw new ConflictError(
            "MEDICAID_ADMISSION_IDENTITY_MISMATCH",
            "The admission identity could not be verified for this claim. Reconcile the patient and provider scope before validation.",
          );
        }
        const admissionIssue = admissionServiceRangeIssue(admission, day(claim.serviceTo));
        if (admissionIssue) {
          throw new ConflictError(admissionIssue.code, admissionIssue.message);
        }
        const hospiceLines = lineRows.filter((line) => !line.isRb);
        const rbLines = lineRows.filter((line) => line.isRb);
        let currentLocPeriods: readonly CurrentLocPeriodForClaim[] | null = null;
        let hospiceClaimSnapshotVerified = claim.kind === "rb_only";
        let hospicePricingSnapshotVerified = claim.kind === "rb_only";
        let hospiceInstitutionalFormatQualified = claim.kind === "rb_only";
        if (claim.kind !== "rb_only") {
          if (!admissionCadenceReader.periodsForAdmissionInTransaction) {
            throw new DegradedError(
              "MEDICAID_LOC_PERIOD_TRANSACTION_READER_UNBOUND",
              "Hospice-line validation requires M6's current LOC snapshot on the claim transaction",
            );
          }
          currentLocPeriods = await admissionCadenceReader.periodsForAdmissionInTransaction(
            tx,
            actor.organizationId,
            claim.admissionId,
          );
          const snapshotIssue = hospiceClaimLineSnapshotIssue({
            lines: hospiceLines,
            periods: currentLocPeriods,
            organizationId: actor.organizationId,
            providerEntityId: claim.providerEntityId,
            claimId: claim.id,
            serviceFrom: day(claim.serviceFrom),
            serviceTo: day(claim.serviceTo),
            inclusiveEndDate: inclusiveLocEndDateForAdmission(admission),
          });
          if (snapshotIssue) throw new ConflictError(snapshotIssue.code, snapshotIssue.message);
          hospiceClaimSnapshotVerified = true;
          try {
            if (
              claim.canonicalPayerId &&
              claim.medicaidProgramKind === "managed_care" &&
              canonicalPayerReader?.medicaidProgramClassifications
            ) {
              // Locks before the clock (as in assembly): a rate or evidence correction that commits while
              // this waits is then part of the instant being assessed, so the stored snapshot is checked
              // against the current head, never a superseded one.
              await lockHospiceBillingEvidenceScope(
                tx,
                {
                  organizationId: actor.organizationId,
                  providerEntityId: claim.providerEntityId,
                  patientId: claim.patientId,
                  admissionId: claim.admissionId,
                  canonicalPayerId: claim.canonicalPayerId,
                  programKind: "managed_care",
                  serviceState: claim.serviceState,
                },
                hospiceLines.length > 0 && hospiceLines.every((line) => line.levelOfCare === "IRC")
                  ? "IRC"
                  : hospiceLines.length > 0 &&
                      hospiceLines.every((line) => line.levelOfCare === "GIP")
                    ? "GIP"
                    : "RHC",
              );
              const electionHistory = electionHistoryReader
                ? await electionHistoryReader.readInTransaction(tx, {
                    organizationId: actor.organizationId,
                    providerEntityId: claim.providerEntityId,
                    patientId: claim.patientId,
                    admissionId: claim.admissionId,
                  })
                : null;
              const assessedAt = new Date().toISOString();
              const rateRows = await readMedicaidRatePolicyLineage(tx, {
                organizationId: actor.organizationId,
                providerEntityId: claim.providerEntityId,
                canonicalPayerId: claim.canonicalPayerId,
                programKind: "managed_care",
                serviceState: claim.serviceState,
                serviceTo: day(claim.serviceTo),
                assessedAt,
              });
              const pricingVerification = await verifyStoredRhcPricingSnapshots({
                tx,
                claim,
                lines: lineRows,
                locPeriods: currentLocPeriods,
                admissionVersion: admission.version,
                inclusiveEndDate: inclusiveLocEndDateForAdmission(admission),
                rateRows,
                payerReader: {
                  resolvePayer: canonicalPayerReader.resolvePayer,
                  medicaidProgramClassifications:
                    canonicalPayerReader.medicaidProgramClassifications,
                },
                residenceReader,
                facilityKindReader,
                electionHistory,
                ircEpisodeReader: ircPricingEpisodeReader,
                gipPricingStayReader,
                inHomeRespiteEvidenceReader,
                assessedAt,
              });
              hospicePricingSnapshotVerified = pricingVerification.pricingSnapshotVerified;
              hospiceInstitutionalFormatQualified =
                pricingVerification.institutionalFormatQualified;
            }
          } catch (error) {
            // Fail closed on a typed refusal. Anything else may have aborted this transaction, so it is
            // rethrown rather than letting a later statement fail with "transaction is aborted".
            rethrowUnlessDomainError("m24.claim_validation.pricing_snapshot_unverified", error);
            hospicePricingSnapshotVerified = false;
            hospiceInstitutionalFormatQualified = false;
          }
        }
        if (rbLines.length > 0) {
          if (
            !claim.rbArrangementId ||
            claim.rbDayCountSnapshot !== rbLines.length ||
            rbLines.some((line) => line.rbDayId === null) ||
            new Set(rbLines.map((line) => line.rbDayId)).size !== rbLines.length
          ) {
            throw new ConflictError(
              "MEDICAID_RB_DAY_COUNT_MISMATCH",
              "The Room & Board lines do not identify a complete, unique billed-day snapshot. Reconcile the claim before validation.",
            );
          }
          if (!admissionCadenceReader.periodsForAdmissionInTransaction) {
            throw new DegradedError(
              "MEDICAID_LOC_PERIOD_TRANSACTION_READER_UNBOUND",
              "Room & Board validation requires M6's current LOC snapshot on the claim transaction",
            );
          }
          const [arrangement] = await tx
            .select()
            .from(A)
            .where(and(eq(A.organizationId, actor.organizationId), eq(A.id, claim.rbArrangementId)))
            .limit(1)
            .for("share");
          if (!arrangement) {
            throw new ConflictError(
              "MEDICAID_RB_ARRANGEMENT_IDENTITY_MISMATCH",
              "The Room & Board arrangement for this claim is unavailable in the current tenant scope.",
            );
          }
          currentLocPeriods ??= await admissionCadenceReader.periodsForAdmissionInTransaction(
            tx,
            actor.organizationId,
            claim.admissionId,
          );
          const rbDayIds = rbLines.map((line) => line.rbDayId as string);
          const serviceFrom = day(claim.serviceFrom);
          const serviceTo = day(claim.serviceTo);
          const rbDays = await tx
            .select()
            .from(RD)
            .where(
              and(
                eq(RD.organizationId, actor.organizationId),
                eq(RD.patientId, claim.patientId),
                gte(RD.serviceDate, new Date(`${serviceFrom}T00:00:00.000Z`)),
                lte(RD.serviceDate, new Date(`${serviceTo}T00:00:00.000Z`)),
              ),
            )
            .orderBy(RD.serviceDate, RD.id)
            .for("share");
          const rbDayById = new Map(rbDays.map((rbDay) => [rbDay.id, rbDay]));
          if (rbDayIds.some((rbDayId) => !rbDayById.has(rbDayId))) {
            throw new ConflictError(
              "MEDICAID_RB_DAY_CLAIM_OWNERSHIP_MISMATCH",
              "One or more Room & Board lines no longer resolve to a billed day in this claim's tenant and patient scope.",
            );
          }
          const completeness = evaluateRbDayCompleteness({
            arrangement,
            organizationId: actor.organizationId,
            patientId: claim.patientId,
            providerEntityId: claim.providerEntityId,
            serviceFrom,
            serviceTo,
            periods: currentLocPeriods,
            dayRows: rbDays,
            admission,
            ownClaimLineIds: new Set(rbLines.map((line) => line.id)),
          });
          if (completeness.missingExpectedDayCount > 0) {
            throw new ConflictError(
              "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION",
              "One or more authoritative eligible Room & Board days are missing from this claim's stored day evidence. Reconcile the draft before validation.",
            );
          }
          if (completeness.assignedDayCount > 0) {
            throw new ConflictError(
              "MEDICAID_RB_DAYS_ALREADY_ASSIGNED",
              "One or more expected Room & Board days belong to a different claim. Reconcile ownership before validation.",
            );
          }
          if (completeness.unresolvedDayCount > 0) {
            const detailCode = completeness.unresolvedDays[0]?.reasonCode;
            throw new ConflictError(
              detailCode?.startsWith("MEDICAID_RB_")
                ? detailCode
                : "MEDICAID_RB_DAY_COMPLETENESS_UNRESOLVED",
              "Room & Board day evidence does not establish a complete, consistent service period. Reconcile the day and clinical records before validation.",
            );
          }
          const expectedLineDates = [...completeness.claimableServiceDates].sort();
          const actualLineDates = rbLines.map((line) => day(line.serviceDate)).sort();
          if (
            expectedLineDates.length !== actualLineDates.length ||
            expectedLineDates.some((serviceDate, index) => serviceDate !== actualLineDates[index])
          ) {
            throw new ConflictError(
              "MEDICAID_RB_DAY_COUNT_MISMATCH",
              "The stored Room & Board lines do not cover the complete authoritative set of eligible service days.",
            );
          }
          for (const line of rbLines) {
            const rbDay = rbDayById.get(line.rbDayId as string);
            if (!rbDay) {
              throw new ConflictError(
                "MEDICAID_RB_DAY_CLAIM_OWNERSHIP_MISMATCH",
                "A Room & Board line no longer resolves to its billed day.",
              );
            }
            const issue = rbClaimLineIssue({
              line,
              rbDay,
              arrangement,
              organizationId: actor.organizationId,
              patientId: claim.patientId,
              providerEntityId: claim.providerEntityId,
              claimId: claim.id,
              arrangementId: claim.rbArrangementId,
              serviceFrom: day(claim.serviceFrom),
              serviceTo: day(claim.serviceTo),
              admission,
              locPeriods: currentLocPeriods,
            });
            if (issue) throw new ConflictError(issue.code, issue.message);
          }
        }
        const dualCoverageRecorded =
          resolvedPrimary.coverageKind === "medicare_ffs" &&
          resolvedPrimary.rank === 1 &&
          resolvedMedicaid.coverageKind === "medicaid" &&
          resolvedMedicaid.rank === 2;

        // M5 coverage is server-resolved inside this claim transaction. A Medicare claim id is not used as
        // a proxy for dual coverage; the secondary claim paths remain blocked by the payer-policy gate.
        const ctx: MedicaidValidationContext = {
          orgId: actor.organizationId,
          asOfDate: day(claim.serviceFrom),
          serviceState: claim.serviceState,
          claim: {
            claimId: claim.id,
            providerEntityId: claim.providerEntityId,
            patientId: claim.patientId,
            admissionId: claim.admissionId,
            serviceState: claim.serviceState,
            kind: claim.kind,
            tob: claim.tob as MedicaidValidationContext["claim"]["tob"],
            serviceFrom: day(claim.serviceFrom),
            serviceTo: day(claim.serviceTo),
            replacesClaimId: claim.replacesClaimId ?? null,
            medicareClaimId: claim.medicareClaimId ?? null,
            primaryPayerCoverageId: resolvedPrimary.id,
            rbArrangementId: claim.rbArrangementId ?? null,
            hasConcurrentMedicareAndMedicaidCoverage: dualCoverageRecorded,
          },
          lines: lineRows.map((l) => ({
            claimLineId: l.id,
            serviceDate: day(l.serviceDate),
            levelOfCare: l.levelOfCare,
            revenueCode: l.revenueCode,
            qCode: l.qCode,
            modifiers: [
              l.hcpcsModifier1,
              l.hcpcsModifier2,
              l.hcpcsModifier3,
              l.hcpcsModifier4,
            ].filter((m): m is string => typeof m === "string" && m.length > 0),
            rateAtAssemblyCents: l.rateAtAssemblyCents,
            isRb: l.isRb,
            backingEncounterIds: [],
          })),
          eligibility: null,
          recipientIdFormatValid: null,
          mcoRouting: null,
          nfResidentDays: [],
          rbArrangement: null,
          rbDays: [],
          // Every persisted R&B line above was matched to its current arrangement, billed day and M6 LOC snapshot.
          rbClaimSnapshotVerified: true,
          hospiceClaimSnapshotVerified,
          // Repriced against current M6 LOC, M24 source evidence/rate lineage, and M40 payer identity.
          // Historical legacy lines, stale evidence, and unsupported LOCs remain false.
          hospicePricingSnapshotVerified,
          hospiceInstitutionalFormatQualified,
          rateLookups: [],
          payerResponsibility: { status: "permitted", reasonCode: null },
          evvBrackets: [],
          capProjection: null,
          modifiersSatisfied: null,
          documentationSatisfied: null,
          adapterMetadata: {
            acceptsDocumentedMissingEvv: false,
            combinesHospiceAndRb: claim.kind === "combined_hospice_rb",
            supportedTobs: [claim.tob],
          },
          seams: {
            eligibilityBound: false,
            rbBound: false,
            rateScheduleBound: false,
            capProjectionBound: false,
            mdmBound: false,
            adapterBound: false,
          },
        };

        const summary = runMedicaidRules(DEFAULT_MEDICAID_RULES, ctx);
        const runId = randomUUID();
        const now = new Date();
        await tx.insert(VR).values({
          id: runId,
          organizationId: actor.organizationId,
          medicaidClaimId: claimId,
          ruleRegistryVersion: DEFAULT_MEDICAID_RULE_SET_VERSION,
          triggeredBy: "manual",
          claimStateAtTrigger: claim.state,
          idempotencyKey: `${claimId}:${now.getTime()}`,
          actorMembershipId: actor.userId,
          completedAt: now,
          totalResults: summary.results.length,
          failedResults: summary.failedCount,
          warnedResults: summary.warningCount,
        });
        const failedRuleKeys: string[] = [];
        for (const r of summary.results) {
          const skipReason = r.annotations?.skipReason;
          const outcome = skipReason
            ? ("skip_not_applicable" as const)
            : r.passed
              ? ("pass" as const)
              : r.severity === "warn"
                ? ("warn" as const)
                : r.severity === "info"
                  ? ("info" as const)
                  : ("fail" as const);
          if (outcome === "fail") failedRuleKeys.push(r.ruleKey);
          await tx.insert(VRES).values({
            organizationId: actor.organizationId,
            medicaidValidationRunId: runId,
            ruleKey: r.ruleKey,
            ruleVersion: RULES_BY_KEY.get(r.ruleKey)?.version ?? 1,
            outcome,
            remediationSummary: r.message.length > 0 ? r.message : null,
          });
        }

        const nextState = summary.blockingFailures === 0 ? "READY" : "FAILED_VALIDATION";
        await tx
          .update(C)
          .set({
            state: nextState,
            validationRunIdLatest: runId,
            updatedAt: now,
            updatedByMembershipId: actor.userId,
          })
          .where(eq(C.id, claimId));
        await recordHistory(
          tx,
          actor.organizationId,
          claimId,
          claim.state,
          "VALIDATING",
          actor.userId,
          "validate",
        );
        await recordHistory(
          tx,
          actor.organizationId,
          claimId,
          "VALIDATING",
          nextState,
          actor.userId,
          null,
        );

        await outbox.publish(tx, {
          eventName: "m24.medicaid_claim.validation_started",
          organizationId: actor.organizationId,
          aggregateKind: "medicaid_claim",
          aggregateId: claimId,
          payload: {
            organizationId: actor.organizationId,
            claimId,
            validationRunId: runId,
            trigger: "manual",
          },
        });
        await outbox.publish(
          tx,
          nextState === "READY"
            ? {
                eventName: "m24.medicaid_claim.ready_for_submission",
                organizationId: actor.organizationId,
                aggregateKind: "medicaid_claim",
                aggregateId: claimId,
                payload: { organizationId: actor.organizationId, claimId, validationRunId: runId },
              }
            : {
                eventName: "m24.medicaid_claim.validation_failed",
                organizationId: actor.organizationId,
                aggregateKind: "medicaid_claim",
                aggregateId: claimId,
                payload: {
                  organizationId: actor.organizationId,
                  claimId,
                  validationRunId: runId,
                  failedRuleKeys,
                },
              },
        );
        return { validationRunId: runId };
      });
    },

    async submitClaim(actor, claimId, input: SubmitClaimInput) {
      return withOrgContext(db, actor, async (tx) => {
        // Serialize against pre-submission abandonment. A READY claim must not be abandoned while a
        // concurrent submit path is deciding whether it can create a durable attempt.
        const claim = await loadClaim(tx, claimId, true);
        assertVersion(claim, input.expectedVersion);
        if (claim.replacesClaimId !== null || claim.tob === "817" || claim.tob === "818") {
          throw new ChartWardenError(
            "MEDICAID_ADJUSTMENT_TRANSMISSION_UNQUALIFIED",
            "Medicaid replacement and void adjustments are not qualified for external transmission. No submission attempt or queue event was created.",
            422,
          );
        }
        const reduced = medicaidClaimMachine.reduce(claim.state, "submit", {
          unresolvedBlockingFailures: 0,
        });
        if (reduced.error)
          throw new ConflictError("INVALID_TRANSITION", `cannot submit from ${claim.state}`);
        // S11 (#711): refuse BEFORE any state change, submission row or outbox event, so no submit job is enqueued.
        // The verified flag is the assembly-time snapshot, not the assignment's live status; re-read the live
        // status here before any route can become sendable (see toClaimView).
        const refusal = electronicSubmissionRefusal(
          claim.serviceState,
          isGatewayBound(claim.serviceState),
          claim.mcoId ?? null,
          claim.medicaidProgramKind ?? "unresolved",
          (claim.programResolutionSnapshot as { status?: unknown } | null)?.status === "verified",
        );
        if (refusal) throw new ChartWardenError(refusal.code, refusal.message, 422);
        const submissionId = randomUUID();
        const submittedAt = new Date();
        // Client hints cannot select or authorize a destination. This is reached only if the readiness
        // gate can prove a sendable route; all routes in the current registry are blocked above.
        const channel = claim.mcoId ? "cco_clearinghouse" : "direct_mmis";
        // Adapter wire I/O is DEFERRED — the submission row is created in `pending` and the per-state submit
        // worker drives the real envelope when the adapter binds (§4.5/§4.9). The state advances to SUBMITTED.
        await tx.insert(SUB).values({
          id: submissionId,
          organizationId: actor.organizationId,
          medicaidClaimId: claimId,
          providerEntityId: claim.providerEntityId,
          serviceState: claim.serviceState,
          channel,
          mcoIdSnapshot: claim.mcoId ?? null,
          medicaidClaimControlNumber: claim.medicaidClaimControlNumber,
          attemptIndex: 0,
          adapterVendor: "deferred",
          adapterVersion: "0",
          result: "pending",
          createdByMembershipId: actor.userId,
        });
        const updated = await tx
          .update(C)
          .set({
            state: "SUBMITTED",
            version: claim.version + 1,
            updatedAt: submittedAt,
            updatedByMembershipId: actor.userId,
          })
          .where(eq(C.id, claimId))
          .returning();
        await recordHistory(
          tx,
          actor.organizationId,
          claimId,
          claim.state,
          "SUBMITTED",
          actor.userId,
          "submit",
        );
        await outbox.publish(tx, {
          eventName: "m24.medicaid_claim.submit_requested",
          organizationId: actor.organizationId,
          aggregateKind: "medicaid_claim",
          aggregateId: claimId,
          payload: {
            organizationId: actor.organizationId,
            claimId,
            submissionId,
            medicaidClaimControlNumber: claim.medicaidClaimControlNumber,
            attemptIndex: 0,
            channel,
            mcoId: claim.mcoId ?? null,
          },
        });
        await outbox.publish(tx, {
          eventName: "m24.medicaid_claim.submitted",
          organizationId: actor.organizationId,
          aggregateKind: "medicaid_claim",
          aggregateId: claimId,
          payload: {
            organizationId: actor.organizationId,
            claimId,
            submissionId,
            medicaidClaimControlNumber: claim.medicaidClaimControlNumber,
            state: "SUBMITTED",
            channel,
            mcoId: claim.mcoId ?? null,
            submittedAt: submittedAt.toISOString(),
          },
        });
        return toClaimView(updated[0]!);
      });
    },

    async previewReplacementClaim(actor, claimId) {
      return withOrgContext(
        db,
        actor,
        async (tx) =>
          (
            await buildReplacementPlan(tx, actor, claimId, {
              lockForUpdate: false,
              allowPersistedReplacementReview: true,
            })
          ).view,
      );
    },
    async replaceClaim(actor, claimId, input: ReplaceClaimInput) {
      return buildReplacementClaim(actor, claimId, input);
    },
    async voidClaim(actor, claimId, input: VoidClaimInput) {
      return buildSuccessorClaim(actor, claimId, input.expectedVersion, "818", input.reason);
    },

    async abandonClaim(actor, claimId, input) {
      return withOrgContext(db, actor, async (tx) => {
        const claim = await loadClaim(tx, claimId, true);
        assertVersion(claim, input.expectedVersion);
        const result = await abandonPreSubmissionClaim(tx, actor, claim, input);
        return {
          ...toClaimView(result.claim),
          ...(result.roomAndBoardRelease
            ? { roomAndBoardRelease: result.roomAndBoardRelease }
            : {}),
        };
      });
    },

    async applyOverride(actor, resultId, input: ApplyOverrideInput) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx.select().from(VRES).where(eq(VRES.id, resultId)).limit(1);
        const result = rows[0];
        if (!result) throw new NotFoundError("validation result not found");
        const runRows = await tx
          .select({ claimId: VR.medicaidClaimId })
          .from(VR)
          .where(eq(VR.id, result.medicaidValidationRunId))
          .limit(1);
        const claimId = runRows[0]?.claimId;
        if (!claimId) throw new NotFoundError("validation run");
        // The applied role is server-derived, never the client's claim: the actor must HOLD the claimed role and it
        // must be the role the rule requires (a rule with no required role cannot be overridden).
        const rule = RULES_BY_KEY.get(result.ruleKey);
        if (!rule) {
          throw new UnprocessableError(
            "OVERRIDE_RULE_UNKNOWN",
            `rule ${result.ruleKey} is not in the rules registry and cannot be overridden`,
          );
        }
        const requiredRole = rule.overrideRoleRequired;
        if (
          !requiredRole ||
          input.overrideRoleClaimed !== requiredRole ||
          !actor.roles.includes(requiredRole)
        ) {
          throw new ForbiddenError("override role not held or not the role this rule requires");
        }
        if (result.outcome !== "fail") {
          throw new UnprocessableError(
            "OVERRIDE_RESULT_NOT_FAILED",
            `only a failed validation result can be overridden (outcome is ${result.outcome})`,
          );
        }
        // Lock the claim row: a concurrent revalidate updates it (validationRunIdLatest), so it cannot supersede the run
        // between this check and the insert.
        const claimRows = await tx
          .select({ latestRunId: C.validationRunIdLatest })
          .from(C)
          .where(eq(C.id, claimId))
          .limit(1)
          .for("update");
        if (claimRows[0]?.latestRunId !== result.medicaidValidationRunId) {
          throw new ConflictError(
            "OVERRIDE_RESULT_SUPERSEDED",
            "the validation result is not in the claim's latest validation run",
          );
        }
        const overrideId = randomUUID();
        // ON CONFLICT DO NOTHING (not catch-and-rethrow): a unique violation would abort the tx.
        const inserted = await tx
          .insert(VOV)
          .values({
            id: overrideId,
            organizationId: actor.organizationId,
            medicaidValidationResultId: resultId,
            medicaidClaimId: claimId,
            ruleKey: result.ruleKey,
            overrideRoleApplied: requiredRole,
            reason: input.reason,
            stepUpAuthTokenAt: new Date(),
            actorMembershipId: actor.userId,
          })
          .onConflictDoNothing({ target: VOV.medicaidValidationResultId })
          .returning({ id: VOV.id });
        if (inserted.length === 0) {
          throw new ConflictError(
            "OVERRIDE_ALREADY_APPLIED",
            "this validation result already has an override",
          );
        }
        await outbox.publish(tx, {
          eventName: "m24.medicaid_claim.override_applied",
          organizationId: actor.organizationId,
          aggregateKind: "medicaid_claim",
          aggregateId: claimId,
          payload: {
            organizationId: actor.organizationId,
            claimId,
            validationRunId: result.medicaidValidationRunId,
            resultId,
            overrideId,
            ruleKey: result.ruleKey,
            overrideRoleApplied: requiredRole,
          },
        });
        return { overrideId };
      });
    },

    async editRuleConfig(actor, ruleKey, input: EditRuleConfigInput) {
      await withOrgContext(db, actor, async (tx) => {
        const existing = await tx
          .select()
          .from(RC)
          .where(and(eq(RC.ruleKey, ruleKey), eq(RC.organizationId, actor.organizationId)))
          .limit(1);
        const regReq = RULES_BY_KEY.get(ruleKey)?.regulatoryRequired ?? false;
        if (existing[0]) {
          assertVersion(existing[0], input.expectedVersion);
          await tx
            .update(RC)
            .set({
              enabled: input.enabled ?? existing[0].enabled,
              parametersOverlay: input.parametersOverlay ?? existing[0].parametersOverlay,
              version: existing[0].version + 1,
              updatedAt: new Date(),
              updatedByMembershipId: actor.userId,
            })
            .where(eq(RC.id, existing[0].id));
        } else {
          await tx.insert(RC).values({
            organizationId: actor.organizationId,
            ruleKey,
            enabled: input.enabled ?? true,
            parametersOverlay: input.parametersOverlay ?? null,
            isCustom: false,
            regulatoryRequiredSnapshot: regReq,
            updatedByMembershipId: actor.userId,
          });
        }
      });
    },

    async createCustomRule(actor, input: CreateCustomRuleInput) {
      await withOrgContext(db, actor, async (tx) => {
        await tx.insert(RC).values({
          organizationId: actor.organizationId,
          ruleKey: input.ruleKey,
          enabled: true,
          isCustom: true,
          customPredicateDsl: input.customPredicateDsl,
          customSeverity: input.customSeverity,
          customOverrideRole: input.customOverrideRole ?? null,
          regulatoryRequiredSnapshot: false,
          updatedByMembershipId: actor.userId,
        });
      });
      return { ruleKey: input.ruleKey };
    },

    async deleteCustomRule(actor, ruleKey, expectedVersion) {
      await withOrgContext(db, actor, async (tx) => {
        const existing = await tx
          .select()
          .from(RC)
          .where(
            and(
              eq(RC.ruleKey, ruleKey),
              eq(RC.organizationId, actor.organizationId),
              eq(RC.isCustom, true),
            ),
          )
          .limit(1);
        if (!existing[0]) throw new NotFoundError("custom rule not found");
        assertVersion(existing[0], expectedVersion);
        await tx.delete(RC).where(eq(RC.id, existing[0].id));
      });
    },

    // ── route 22 — refresh eligibility (DEFERRED: the M5 MedicaidIdUnlockReader + the per-state 270/271
    // adapter are unbound; the row's service_state comes from M5. Degrades to a typed 503; the route exists). ──
    // The per-state 270/271 adapter is still unbound (no live MMIS to ask), but that is no reason to
    // refuse to record a check. M5's §3.4 coverage read supplies the payer + the masked recipient-id tail,
    // so the row is written with outcome `unknown` — an honest "we could not confirm", which the §11
    // freshness rule then treats as a finding. Previously this 503'd and no row existed at all, so the
    // eligibility history and MCO timeline could never populate.
    async refreshEligibility(actor, input: RefreshEligibilityInput) {
      if (!coverage) {
        throw new DegradedError(
          "MEDICAID_COVERAGE_READER_UNBOUND",
          "eligibility refresh requires M5's PatientCoverageReader seam (not bound in this environment)",
        );
      }
      const resolved = await coverage.activeMedicaidCoverage({
        organizationId: actor.organizationId,
        patientId: input.patientId,
        onDate: input.asOfServiceDate,
      });
      if (!resolved) {
        throw new ConflictError(
          "MEDICAID_COVERAGE_NOT_IN_FORCE",
          "this patient holds no Medicaid coverage in force on the requested service date",
        );
      }
      // GAP-196: the state comes from the credentials in force on the service date (narrowed to the named
      // provider entity when the caller gives one), not from whichever row `LIMIT 1` returned.
      const asOf = new Date(input.asOfServiceDate);
      const credentials = await withOrgContext(db, actor, async (tx) =>
        tx
          .select({
            serviceState: TP.serviceState,
            activeFrom: TP.activeFrom,
            activeTo: TP.activeTo,
          })
          .from(TP)
          .where(
            and(
              eq(TP.organizationId, actor.organizationId),
              input.providerEntityId ? eq(TP.providerEntityId, input.providerEntityId) : undefined,
            ),
          ),
      );
      const stateResolution = resolveServiceState(credentials, asOf);
      if (stateResolution.kind === "none") {
        throw new ConflictError(
          "MEDICAID_NO_ACTIVE_TRADING_PARTNER",
          "no state trading-partner credential is configured — the service state cannot be determined",
        );
      }
      if (stateResolution.kind === "ambiguous") {
        throw new ConflictError(
          "MEDICAID_SERVICE_STATE_AMBIGUOUS",
          `trading-partner credentials are active in several states (${stateResolution.states.join(", ")}) — name the provider entity to check eligibility against`,
        );
      }
      const serviceState = stateResolution.state;
      // Only the last 4 of the member id is ever persisted (D12 / §3.6) — the full recipient id is read
      // from the seam, used to derive the tail, and dropped on this line.
      const maskedTail = resolved.subscriberId.slice(-4);
      const checkedAt = new Date();
      const staleAt = new Date(checkedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
      const checkId = randomUUID();
      await withOrgContext(db, actor, async (tx) => {
        await tx.insert(schema.medicaidEligibilityCheck).values({
          id: checkId,
          organizationId: actor.organizationId,
          providerEntityId: input.providerEntityId ?? null,
          patientId: input.patientId,
          patientPayerId: resolved.id,
          serviceState,
          asOfServiceDate: new Date(input.asOfServiceDate),
          outcome: "unknown",
          recipientIdMaskedAtCheck: maskedTail,
          checkedAt,
          staleAt,
          errorMessage:
            "no state eligibility adapter is wired for this service state — coverage was resolved from the record, not confirmed with the state",
        });
        // The payload must match the REGISTERED §4.11 payloadSchema exactly — the catalog-validating
        // publisher throws on a mismatch and rolls this insert back with it.
        await outbox.publish(tx, {
          eventName: "m24.medicaid_eligibility.checked",
          organizationId: actor.organizationId,
          aggregateKind: "medicaid_eligibility_check",
          aggregateId: checkId,
          payload: {
            organizationId: actor.organizationId,
            checkId,
            patientId: input.patientId,
            asOfServiceDate: new Date(input.asOfServiceDate).toISOString(),
            outcome: "unknown",
            mcoId: null,
            checkedAt: checkedAt.toISOString(),
            staleAt: staleAt.toISOString(),
          },
        });
      });
      return { checkId, outcome: "unknown" };
    },

    async createRbArrangement(actor, input: CreateRbArrangementInput) {
      // GAP-040 — snapshot the NF's canonical name from M40 BEFORE the transaction opens: the seam runs
      // its own org-scoped read, and holding a write tx across it would pin a pooled connection for the
      // duration of someone else's query.
      const nfFacilityNameSnapshot = await resolveNfFacilityName(
        actor.organizationId,
        input.nfFacilityMdmId,
      );
      return withOrgContext(db, actor, async (tx) => {
        const inserted = await tx
          .insert(A)
          .values({
            organizationId: actor.organizationId,
            patientId: input.patientId,
            providerEntityId: input.providerEntityId,
            nfFacilityMdmId: input.nfFacilityMdmId,
            nfFacilityNameSnapshot,
            effectiveFrom: new Date(input.effectiveFrom),
            effectiveTo: input.effectiveTo ? new Date(input.effectiveTo) : null,
            nfPerDiemRoutineCents: input.nfPerDiemRoutineCents,
            nfPerDiemRespCents: input.nfPerDiemRespCents,
            nfPerDiemGipCents: input.nfPerDiemGipCents,
            passThroughPct: input.passThroughPct,
            retentionPct: input.retentionPct,
            contractDocumentId: input.contractDocumentId ?? null,
            state: "DRAFT",
            createdByMembershipId: actor.userId,
            updatedByMembershipId: actor.userId,
          })
          .returning();
        return toArrangementView(inserted[0]!);
      });
    },

    async editRbArrangement(actor, arrangementId, input: EditRbArrangementInput) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(A)
          .where(and(eq(A.organizationId, actor.organizationId), eq(A.id, arrangementId)))
          .limit(1)
          .for("update");
        const arr = rows[0];
        if (!arr) throw new NotFoundError("R&B arrangement not found");
        if (arr.state !== "DRAFT")
          throw new ConflictError("ARRANGEMENT_NOT_DRAFT", "only a DRAFT arrangement is editable");
        assertVersion(arr, input.expectedVersion);
        const updated = await tx
          .update(A)
          .set({
            effectiveTo:
              input.effectiveTo === undefined ? arr.effectiveTo : new Date(input.effectiveTo),
            nfPerDiemRoutineCents: input.nfPerDiemRoutineCents ?? arr.nfPerDiemRoutineCents,
            nfPerDiemRespCents: input.nfPerDiemRespCents ?? arr.nfPerDiemRespCents,
            nfPerDiemGipCents: input.nfPerDiemGipCents ?? arr.nfPerDiemGipCents,
            version: arr.version + 1,
            updatedAt: new Date(),
            updatedByMembershipId: actor.userId,
          })
          .where(eq(A.id, arrangementId))
          .returning();
        return toArrangementView(updated[0]!);
      });
    },

    async activateRbArrangement(actor, arrangementId, expectedVersion) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(A)
          .where(and(eq(A.organizationId, actor.organizationId), eq(A.id, arrangementId)))
          .limit(1)
          .for("update");
        const arr = rows[0];
        if (!arr) throw new NotFoundError("R&B arrangement not found");
        assertVersion(arr, expectedVersion);
        const reduced = rbArrangementMachine.reduce(arr.state, "activate");
        if (reduced.error)
          throw new ConflictError("INVALID_TRANSITION", `cannot activate from ${arr.state}`);
        const updated = await tx
          .update(A)
          .set({
            state: "ACTIVE",
            contractStartedAt: new Date(),
            version: arr.version + 1,
            updatedAt: new Date(),
            updatedByMembershipId: actor.userId,
          })
          .where(eq(A.id, arrangementId))
          .returning();
        const row = updated[0]!;
        await outbox.publish(tx, {
          eventName: "m24.rb_arrangement.activated",
          organizationId: actor.organizationId,
          aggregateKind: "rb_arrangement",
          aggregateId: row.id,
          payload: {
            organizationId: actor.organizationId,
            rbArrangementId: row.id,
            patientId: row.patientId,
            nfFacilityMdmId: row.nfFacilityMdmId,
            effectiveFrom: day(row.effectiveFrom),
            effectiveTo: dayN(row.effectiveTo),
          },
        });
        return toArrangementView(row);
      });
    },

    async terminateRbArrangement(actor, arrangementId, input: TerminateRbArrangementInput) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(A)
          .where(and(eq(A.organizationId, actor.organizationId), eq(A.id, arrangementId)))
          .limit(1)
          .for("update");
        const arr = rows[0];
        if (!arr) throw new NotFoundError("R&B arrangement not found");
        assertVersion(arr, input.expectedVersion);
        const reduced = rbArrangementMachine.reduce(arr.state, "terminate");
        if (reduced.error)
          throw new ConflictError("INVALID_TRANSITION", `cannot terminate from ${arr.state}`);
        const terminatedAt = new Date();
        const updated = await tx
          .update(A)
          .set({
            state: "TERMINATED",
            contractTerminatedAt: terminatedAt,
            terminationReason: input.reason,
            version: arr.version + 1,
            updatedAt: terminatedAt,
            updatedByMembershipId: actor.userId,
          })
          .where(eq(A.id, arrangementId))
          .returning();
        const row = updated[0]!;
        await outbox.publish(tx, {
          eventName: "m24.rb_arrangement.ended",
          organizationId: actor.organizationId,
          aggregateKind: "rb_arrangement",
          aggregateId: row.id,
          payload: {
            organizationId: actor.organizationId,
            rbArrangementId: row.id,
            endedState: "TERMINATED",
            endedAt: terminatedAt.toISOString(),
            reason: input.reason,
          },
        });
        return toArrangementView(row);
      });
    },

    async overrideRbDay(actor, rbDayId, input: OverrideRbDayInput) {
      await withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(RD)
          .where(and(eq(RD.organizationId, actor.organizationId), eq(RD.id, rbDayId)))
          .limit(1)
          .for("update");
        const rbDay = rows[0];
        if (!rbDay) throw new NotFoundError("R&B day not found");
        assertVersion(rbDay, input.expectedVersion);
        if (rbDay.status === "billed" || rbDay.medicaidClaimLineId !== null) {
          throw new ConflictError(
            "MEDICAID_RB_DAY_CLAIM_OWNED",
            "This Room & Board day is attached to a claim. Reconcile the claim lifecycle before changing the day.",
          );
        }
        const updated = await tx
          .update(RD)
          .set({
            status: input.status,
            exclusionReason: input.exclusionReason ?? rbDay.exclusionReason,
            version: rbDay.version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(RD.organizationId, actor.organizationId),
              eq(RD.id, rbDayId),
              eq(RD.version, rbDay.version),
              isNull(RD.medicaidClaimLineId),
              inArray(RD.status, ["pending", "billable", "excluded", "voided"]),
            ),
          )
          .returning({ id: RD.id });
        if (!updated[0]) throw new NotFoundError("R&B day not found");
      });
    },

    async upsertCredential(actor, input: UpsertCredentialInput) {
      return withOrgContext(db, actor, (tx) => upsertCredentialRow(tx, actor, input));
    },

    // The SAME upsert on the CALLER'S transaction (`tx` already scoped to `actor.organizationId`): the platform
    // onboarding route keeps the write, its tenant-status check and its audit row in one unit of work.
    async upsertCredentialOnTx(tx, actor, input: UpsertCredentialInput) {
      await assertTxScopedToOrg(tx, actor.organizationId);
      return upsertCredentialRow(tx as Tx, actor, input);
    },

    // ── route 34 — test credential (DEFERRED: the per-state sandbox adapter is unbound; records the attempt
    // result as deferred, never throws). ──
    async testCredential(actor, credentialId) {
      return withOrgContext(db, actor, async (tx) => {
        const updated = await tx
          .update(TP)
          .set({
            lastSandboxTestAt: new Date(),
            lastSandboxTestResult: "deferred",
            lastSandboxTestError: "state sandbox adapter not wired (deferred, §4.5)",
          })
          .where(eq(TP.id, credentialId))
          .returning({ id: TP.id });
        if (!updated[0]) throw new NotFoundError("credential not found");
        return { ok: false, errorMessage: "state sandbox adapter not wired (deferred)" };
      });
    },

    // ── route 37 — register platform rule (the §4.6 rule registry is the FROZEN code-defined
    // DEFAULT_MEDICAID_RULES; there is no platform-rule table. Accepted as a no-op until a dynamic
    // platform-rule store lands — the M26 platform-constant posture). ──
    async registerPlatformRule(_actor, _input: RegisterPlatformRuleInput) {
      return;
    },

    // ── route 38 — load rate schedule (platform-only; delegates to the M40 loader, which is unbound.
    // Accepted as a queued no-op — the M40 delegation binds later). ──
    async loadRateSchedule(_actor, _input: LoadRateScheduleInput) {
      return { queued: true };
    },

    async recordProgramAssignment(actor, input) {
      const membershipId = actor.membershipId;
      if (!membershipId) throw new ForbiddenError("an active membership is required");
      if (input.programKind === "ffs_open_card" && !input.canonicalPayerId) {
        throw new ConflictError(
          "MEDICAID_FFS_PAYER_REQUIRED",
          "an explicit M40 payer identity is required to record FFS/Open Card",
        );
      }
      if (!coverage)
        throw new DegradedError(
          "MEDICAID_COVERAGE_READER_UNBOUND",
          "M5 coverage verification is unavailable",
        );
      return withOrgContext(db, actor, async (tx) => {
        const snapshot = await coverage.claimCoverageSnapshotInTransaction(tx, {
          organizationId: actor.organizationId,
          patientId: input.patientId,
          from: input.effectiveFrom,
          to: input.effectiveTo ?? input.effectiveFrom,
        });
        const medicaid = requireUniformClaimCoverage(snapshot.medicaid, "medicaid");
        if (medicaid.id !== input.patientPayerId) {
          throw new ConflictError(
            "MEDICAID_PROGRAM_COVERAGE_MISMATCH",
            "the selected patient coverage is not the M5 Medicaid coverage active for the assignment date",
          );
        }
        const admission = admissionCadenceReader
          ? await admissionCadenceReader.cadenceSnapshotInTransaction(
              tx,
              actor.organizationId,
              input.admissionId,
            )
          : null;
        if (!admission)
          throw new DegradedError(
            "MEDICAID_ADMISSION_CADENCE_READER_UNBOUND",
            "M6 admission validation is unavailable",
          );
        if (
          admission.patientId !== input.patientId ||
          admission.providerEntityId !== input.providerEntityId ||
          admission.serviceAddressState?.trim().toUpperCase() !== input.serviceState
        ) {
          throw new ConflictError(
            "MEDICAID_PROGRAM_ADMISSION_MISMATCH",
            "the assignment does not match the admission patient, provider entity, and service jurisdiction",
          );
        }
        const inserted = await tx
          .insert(PA)
          .values({
            organizationId: actor.organizationId,
            patientId: input.patientId,
            patientPayerId: input.patientPayerId,
            admissionId: input.admissionId,
            providerEntityId: input.providerEntityId,
            serviceState: input.serviceState,
            programKind: input.programKind,
            canonicalPayerId: input.canonicalPayerId ?? null,
            status: "pending",
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo ?? null,
            sourceKind: input.sourceKind,
            evidenceReference: input.evidenceReference ?? null,
            recordedByMembershipId: membershipId,
            version: 1,
          })
          .returning({ id: PA.id });
        return { id: inserted[0]!.id, status: "pending" as const };
      });
    },

    async recordEnrollmentEvidence(actor, input) {
      const membershipId = actor.membershipId;
      if (!membershipId) throw new ForbiddenError("an active membership is required");
      return withOrgContext(db, actor, async (tx) => {
        const inserted = await tx
          .insert(EE)
          .values({
            organizationId: actor.organizationId,
            providerEntityId: input.providerEntityId,
            serviceState: input.serviceState,
            programKind: input.programKind ?? null,
            canonicalPayerId: input.canonicalPayerId ?? null,
            clearinghouse: input.clearinghouse ?? null,
            vendorAccountRef: input.vendorAccountRef ?? null,
            sourceEnvironment: input.sourceEnvironment ?? null,
            vendorPayerId: input.vendorPayerId ?? null,
            transactionType: input.transactionType ?? null,
            evidenceKind: input.evidenceKind,
            status: "pending",
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo ?? null,
            evidenceFreshUntil: input.evidenceFreshUntil ?? null,
            recordedByMembershipId: membershipId,
            version: 1,
          })
          .returning({ id: EE.id });
        return { id: inserted[0]!.id, status: "pending" as const };
      });
    },

    async verifyProgramAssignment(actor, id, input) {
      const membershipId = actor.membershipId;
      if (!membershipId) throw new ForbiddenError("an active membership is required");
      if (!verificationSourceAllowed("program_assignment", input.verificationSource, true)) {
        throw new ConflictError(
          "MEDICAID_ASSIGNMENT_VERIFICATION_SOURCE_INVALID",
          "program responsibility must be verified against state or payer evidence",
        );
      }
      if (!canonicalPayerReader)
        throw new DegradedError(
          "MEDICAID_CANONICAL_PAYER_READER_UNBOUND",
          "M40 payer verification is unavailable",
        );
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(PA)
          .where(and(eq(PA.organizationId, actor.organizationId), eq(PA.id, id)))
          .limit(1)
          .for("update");
        const row = rows[0];
        if (!row) throw new NotFoundError("program assignment");
        if (row.providerEntityId !== input.providerEntityId || row.patientId !== input.patientId)
          throw new NotFoundError("program assignment");
        if (row.version !== input.expectedVersion)
          throw new ConflictError(
            "STALE_VERSION",
            "the program assignment changed; reload it before verification",
          );
        // Only an unverified record can be verified: a revoked, rejected or superseded row must never flip back
        // (and re-verifying a verified row would overwrite who verified it and against what).
        if (row.status !== "candidate" && row.status !== "pending")
          throw new ConflictError(
            "MEDICAID_ASSIGNMENT_NOT_PENDING",
            "only a pending program assignment can be verified",
          );
        if (row.recordedByMembershipId === membershipId)
          throw new ForbiddenError("the person who recorded an assignment cannot verify it");
        if (!row.canonicalPayerId)
          throw new ConflictError(
            "MEDICAID_CANONICAL_PAYER_REQUIRED",
            "this assignment names no M40 payer; record a new assignment with the payer identity",
          );
        const payer = await canonicalPayerReader.resolvePayer(
          actor.organizationId,
          row.canonicalPayerId,
        );
        if (
          !payer ||
          payer.status !== "active" ||
          payer.kind !== "medicaid" ||
          payer.stateCode !== row.serviceState
        ) {
          throw new ConflictError(
            "MEDICAID_CANONICAL_PAYER_MISMATCH",
            "the selected M40 payer is not an active Medicaid payer for this service state",
          );
        }
        const assignmentFrom = day(row.effectiveFrom);
        const assignmentTo = day(row.effectiveTo ?? row.effectiveFrom);
        const classifications = await canonicalPayerReader.medicaidProgramClassifications?.(
          actor.organizationId,
          payer.id,
          row.serviceState,
          assignmentFrom,
          assignmentTo,
        );
        const classificationDecision = qualifyMedicaidProgramClassification(
          classifications ?? [],
          row.programKind,
          payer.id,
          row.serviceState,
          assignmentFrom,
          assignmentTo,
        );
        if (!classificationDecision.qualified) {
          throw new ConflictError(
            classificationDecision.reasonCode,
            "M40 has no single source-verified payer classification compatible with this assignment and service period",
          );
        }
        const updated = await tx
          .update(PA)
          .set({
            status: "verified",
            canonicalPayerClassificationId: classificationDecision.classification.id,
            verifiedAt: new Date(),
            verifiedByMembershipId: membershipId,
            verificationSource: input.verificationSource,
            evidenceReference: input.evidenceReference,
            version: row.version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(PA.organizationId, actor.organizationId),
              eq(PA.id, id),
              eq(PA.version, input.expectedVersion),
            ),
          )
          .returning({ version: PA.version });
        if (!updated[0])
          throw new ConflictError(
            "STALE_VERSION",
            "the program assignment changed during verification",
          );
        return { status: "verified" as const, version: updated[0].version };
      });
    },

    async verifyEnrollmentEvidence(actor, id, input) {
      const membershipId = actor.membershipId;
      if (!membershipId) throw new ForbiddenError("an active membership is required");
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(EE)
          .where(and(eq(EE.organizationId, actor.organizationId), eq(EE.id, id)))
          .limit(1)
          .for("update");
        const row = rows[0];
        if (!row) throw new NotFoundError("enrollment evidence");
        if (row.providerEntityId !== input.providerEntityId)
          throw new NotFoundError("enrollment evidence");
        if (row.version !== input.expectedVersion)
          throw new ConflictError(
            "STALE_VERSION",
            "the enrollment evidence changed; reload it before verification",
          );
        if (row.status !== "pending")
          throw new ConflictError(
            "MEDICAID_ENROLLMENT_NOT_PENDING",
            "only pending enrollment evidence can be verified",
          );
        if (row.recordedByMembershipId === membershipId)
          throw new ForbiddenError("the person who recorded evidence cannot verify it");
        if (!verificationSourceAllowed(row.evidenceKind, input.verificationSource)) {
          throw new ConflictError(
            "MEDICAID_EVIDENCE_VERIFICATION_SOURCE_INVALID",
            "the verification source is not acceptable for this evidence type",
          );
        }
        // Only state provider enrollment is payer-independent; any other kind verified without a payer would
        // otherwise read as evidence for every payer.
        if (row.evidenceKind !== "state_medicaid_provider_enrollment" && !row.canonicalPayerId) {
          throw new ConflictError(
            "MEDICAID_EVIDENCE_PAYER_REQUIRED",
            "this evidence type must name the M40 payer it applies to",
          );
        }
        if (row.canonicalPayerId) {
          const payer = await canonicalPayerReader?.resolvePayer(
            actor.organizationId,
            row.canonicalPayerId,
          );
          if (
            !payer ||
            payer.status !== "active" ||
            payer.kind !== "medicaid" ||
            payer.stateCode !== row.serviceState
          ) {
            throw new ConflictError(
              "MEDICAID_CANONICAL_PAYER_MISMATCH",
              "the selected M40 payer is not an active Medicaid payer for this service state",
            );
          }
        }
        if (
          (row.evidenceKind === "clearinghouse_payer_route" ||
            row.evidenceKind === "institutional_format_qualification" ||
            row.evidenceKind === "payer_transport_certification") &&
          (!row.clearinghouse || !row.canonicalPayerId || !row.transactionType)
        ) {
          throw new ConflictError(
            "MEDICAID_ROUTE_EVIDENCE_INCOMPLETE",
            "a verified route must name the clearinghouse, canonical payer, and transaction type",
          );
        }
        if (
          row.evidenceKind === "clearinghouse_payer_route" &&
          (!row.vendorPayerId || !row.transactionType)
        ) {
          throw new ConflictError(
            "MEDICAID_VENDOR_PAYER_MAPPING_REQUIRED",
            "a verified payer route must name the vendor payer identifier and transaction type",
          );
        }
        if (
          row.evidenceKind === "production_activation_approval" &&
          (!row.clearinghouse || !row.canonicalPayerId)
        ) {
          throw new ConflictError(
            "MEDICAID_ACTIVATION_EVIDENCE_INCOMPLETE",
            "production approval must name the clearinghouse and canonical payer",
          );
        }
        // Readiness counts these five kinds only as 837I evidence (ENROLLMENT_REQUIREMENTS in the preview), so a verified
        // row of another transaction type would read "missing" with no hint why; refuse it here instead.
        if (
          (row.evidenceKind === "837i_enrollment" ||
            row.evidenceKind === "institutional_format_qualification" ||
            row.evidenceKind === "clearinghouse_payer_route" ||
            row.evidenceKind === "payer_transport_certification" ||
            row.evidenceKind === "production_activation_approval") &&
          row.transactionType !== "837I"
        ) {
          throw new ConflictError(
            "MEDICAID_837I_EVIDENCE_TRANSACTION_MISMATCH",
            "institutional enrollment, format qualification, payer route, transport certification and production approval must name transaction 837I",
          );
        }
        if (row.evidenceKind === "835_era_enrollment" && row.transactionType !== "835") {
          throw new ConflictError(
            "MEDICAID_835_EVIDENCE_TRANSACTION_MISMATCH",
            "ERA enrollment must name transaction 835",
          );
        }
        if (
          row.evidenceKind === "835_era_enrollment" &&
          (!row.clearinghouse ||
            !row.vendorAccountRef ||
            !row.sourceEnvironment ||
            !row.canonicalPayerId ||
            !row.programKind ||
            !row.effectiveTo ||
            !row.evidenceFreshUntil)
        ) {
          throw new ChartWardenError(
            "MEDICAID_835_SOURCE_ACCOUNT_REQUIRED",
            "verified ERA enrollment must identify its payer program, account, environment, and complete evidence dates",
            409,
          );
        }
        if (row.evidenceKind === "835_era_enrollment") {
          if (!canonicalPayerReader)
            throw new DegradedError(
              "MEDICAID_CANONICAL_PAYER_READER_UNBOUND",
              "M40 payer verification is unavailable",
            );
          const classifications = await canonicalPayerReader.medicaidProgramClassifications?.(
            actor.organizationId,
            row.canonicalPayerId!,
            row.serviceState,
            day(row.effectiveFrom),
            day(row.effectiveTo!),
          );
          const classification = qualifyMedicaidProgramClassification(
            classifications ?? [],
            row.programKind!,
            row.canonicalPayerId!,
            row.serviceState,
            day(row.effectiveFrom),
            day(row.effectiveTo!),
          );
          if (!classification.qualified) {
            throw new ConflictError(
              classification.reasonCode,
              "M40 does not provide one source-verified payer classification compatible with the ERA enrollment evidence",
            );
          }
        }
        const updated = await tx
          .update(EE)
          .set({
            status: "verified",
            verificationSource: input.verificationSource,
            evidenceReference: input.evidenceReference,
            verifiedAt: new Date(),
            verifiedByMembershipId: membershipId,
            version: row.version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(EE.organizationId, actor.organizationId),
              eq(EE.id, id),
              eq(EE.version, input.expectedVersion),
            ),
          )
          .returning({ version: EE.version });
        if (!updated[0])
          throw new ConflictError(
            "STALE_VERSION",
            "the enrollment evidence changed during verification",
          );
        return { status: "verified" as const, version: updated[0].version };
      });
    },

    async revokeProgramAssignment(actor, id, input) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(PA)
          .where(and(eq(PA.organizationId, actor.organizationId), eq(PA.id, id)))
          .limit(1)
          .for("update");
        const row = rows[0];
        if (
          !row ||
          row.providerEntityId !== input.providerEntityId ||
          row.patientId !== input.patientId
        )
          throw new NotFoundError("program assignment");
        if (row.version !== input.expectedVersion)
          throw new ConflictError(
            "STALE_VERSION",
            "the program assignment changed; reload it before revocation",
          );
        if (row.status !== "verified")
          throw new ConflictError(
            "MEDICAID_ASSIGNMENT_NOT_VERIFIED",
            "only a verified program assignment can be revoked",
          );
        const updated = await tx
          .update(PA)
          .set({
            status: "revoked",
            revocationReason: input.reasonCode,
            version: row.version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(PA.organizationId, actor.organizationId),
              eq(PA.id, id),
              eq(PA.version, input.expectedVersion),
            ),
          )
          .returning({ version: PA.version });
        if (!updated[0])
          throw new ConflictError(
            "STALE_VERSION",
            "the program assignment changed during revocation",
          );
        return { status: "revoked" as const, version: updated[0].version };
      });
    },

    async revokeEnrollmentEvidence(actor, id, input) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(EE)
          .where(and(eq(EE.organizationId, actor.organizationId), eq(EE.id, id)))
          .limit(1)
          .for("update");
        const row = rows[0];
        if (!row || row.providerEntityId !== input.providerEntityId)
          throw new NotFoundError("enrollment evidence");
        if (row.version !== input.expectedVersion)
          throw new ConflictError(
            "STALE_VERSION",
            "the enrollment evidence changed; reload it before revocation",
          );
        if (row.status !== "verified")
          throw new ConflictError(
            "MEDICAID_ENROLLMENT_NOT_VERIFIED",
            "only verified enrollment evidence can be revoked",
          );
        const updated = await tx
          .update(EE)
          .set({
            status: "revoked",
            revocationReason: input.reasonCode,
            version: row.version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(EE.organizationId, actor.organizationId),
              eq(EE.id, id),
              eq(EE.version, input.expectedVersion),
            ),
          )
          .returning({ version: EE.version });
        if (!updated[0])
          throw new ConflictError(
            "STALE_VERSION",
            "the enrollment evidence changed during revocation",
          );
        return { status: "revoked" as const, version: updated[0].version };
      });
    },
  };

  async function buildReplacementClaim(
    actor: M24Actor,
    originalClaimId: string,
    input: ReplaceClaimInput,
  ): Promise<ClaimView> {
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion === null) {
      throw new ConflictError(
        "MEDICAID_CLAIM_VERSION_REQUIRED",
        "Reload the original claim and provide its current version before preparing a replacement draft.",
      );
    }
    if (input.reason.trim().length < 40 || input.reason.length > 500) {
      throw new ConflictError(
        "MEDICAID_ADJUSTMENT_REASON_REQUIRED",
        "Provide a reason of 40 to 500 characters. Do not include clinical details or patient identifiers.",
      );
    }
    if (!/^[0-9a-f]{64}$/.test(input.previewDigest)) {
      throw new ConflictError(
        "MEDICAID_REPLACEMENT_PREVIEW_REQUIRED",
        "Review the current server-generated replacement preview before preparing this local draft.",
      );
    }

    return withOrgContext(db, actor, async (tx) => {
      const candidate = await buildReplacementPlan(tx, actor, originalClaimId, {
        lockForUpdate: true,
        expectedVersion: input.expectedVersion,
      });
      if (candidate.view.status !== "reviewable" || !candidate.view.previewDigest) {
        const blocker = candidate.view.blockers[0];
        throw new ConflictError(
          blocker?.code ?? "MEDICAID_REPLACEMENT_RECONSTRUCTION_BLOCKED",
          blocker?.message ??
            "The current facts do not support a complete internal replacement draft.",
        );
      }
      if (candidate.view.previewDigest !== input.previewDigest) {
        throw new ConflictError(
          "MEDICAID_REPLACEMENT_PREVIEW_STALE",
          "Authoritative claim, coverage, admission, arrangement, or day facts changed after preview. Review a fresh replacement preview.",
        );
      }

      const original = candidate.original;
      const parsed = parseMedicaidControlNumber(original.medicaidClaimControlNumber);
      if (!parsed) {
        throw new ConflictError(
          "MEDICAID_CONTROL_NUMBER_INVALID",
          "The original control number is malformed; replacement preparation is blocked until it is reconciled.",
        );
      }
      const newId = randomUUID();
      const controlNumber = deriveMedicaidControlNumber({
        ccn: parsed.ccn,
        serviceState: original.serviceState,
        serviceFrom: day(original.serviceFrom),
        claimId: newId,
        attemptIndex: 0,
      });
      const inserted = await tx
        .insert(C)
        .values({
          id: newId,
          organizationId: actor.organizationId,
          providerEntityId: original.providerEntityId,
          locationId: original.locationId ?? null,
          patientId: original.patientId,
          patientPayerId: original.patientPayerId,
          admissionId: original.admissionId,
          serviceState: original.serviceState,
          kind: original.kind,
          tob: candidate.replacementTob,
          serviceFrom: original.serviceFrom,
          serviceTo: original.serviceTo,
          statePlanCodeId: candidate.statePlan.id,
          statePlanCodeSnapshot: candidate.statePlan.planCode,
          medicaidProgramKind: candidate.programResolution.programKind,
          canonicalPayerId: candidate.programResolution.canonicalPayerId,
          programAssignmentId: candidate.programResolution.assignmentIds[0]!,
          programResolutionSnapshot: {
            status: candidate.programResolution.status,
            reasonCode: candidate.programResolution.reasonCode,
            assignmentIds: candidate.programResolution.assignmentIds,
            serviceFrom: day(original.serviceFrom),
            serviceTo: day(original.serviceTo),
            serviceState: original.serviceState,
            payerSnapshot: {
              id: candidate.canonicalPayer.id,
              displayName: candidate.canonicalPayer.displayName,
              stateCode: candidate.canonicalPayer.stateCode,
              kind: candidate.canonicalPayer.kind,
            },
          },
          mcoId: original.mcoId ?? null,
          mcoSnapshot: original.mcoSnapshot ?? null,
          medicareClaimId: null,
          medicareSecondaryContextSnapshot: null,
          rbArrangementId: candidate.arrangement.id,
          rbDayCountSnapshot: candidate.plan.proposedLines.length,
          medicaidClaimControlNumber: controlNumber,
          state: "DRAFT",
          replacesClaimId: original.id,
          createdByMembershipId: actor.userId,
          updatedByMembershipId: actor.userId,
        })
        .returning();
      for (const line of candidate.plan.proposedLines) {
        await tx.insert(L).values({
          organizationId: actor.organizationId,
          providerEntityId: original.providerEntityId,
          locationId: line.locationId,
          medicaidClaimId: newId,
          lineNumber: line.lineNumber,
          serviceDate: new Date(`${line.serviceDate}T00:00:00.000Z`),
          serviceDateTo: new Date(`${line.serviceDate}T00:00:00.000Z`),
          revenueCode: line.revenueCode,
          qCode: line.qCode,
          levelOfCare: line.levelOfCare,
          locPeriodId: line.locPeriodId,
          units: line.units,
          rateAtAssemblyCents: line.rateAtAssemblyCents,
          stateRateScheduleIdSnapshot: null,
          payerRatePolicyIdSnapshot: null,
          chargesCents: line.chargesCents,
          cobPaidCents: null,
          patientResponsibilityCents: null,
          isRb: true,
          rbDayId: line.rbDayId,
        });
      }
      await recordHistory(
        tx,
        actor.organizationId,
        newId,
        null,
        "DRAFT",
        actor.userId,
        `replacement_prepared:${input.reason.trim()};preview_sha256:${input.previewDigest}`,
      );
      return toClaimView(inserted[0]!);
    });
  }

  /** Prepare a local TOB-818 successor draft; void preparation remains separate from replacement reconstruction. */
  async function buildSuccessorClaim(
    actor: M24Actor,
    originalClaimId: string,
    expectedVersion: number | null,
    tob: "817" | "818",
    reason: string,
  ): Promise<ClaimView> {
    return withOrgContext(db, actor, async (tx) => {
      // Serialize all adjustment preparation on the original claim. The predecessor is still the
      // financial/day owner until a separately supported authoritative completion contract exists.
      const original = await loadClaim(tx, originalClaimId, true);
      assertVersion(original, expectedVersion);
      if (actor.providerEntityIds && !actor.providerEntityIds.includes(original.providerEntityId)) {
        throw new ForbiddenError("the actor is not authorized for this Medicaid provider entity");
      }
      if (reason.trim().length < 40 || reason.length > 500) {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_REASON_REQUIRED",
          "Provide a reason of 40 to 500 characters for the adjustment request. Do not include clinical details or patient identifiers.",
        );
      }

      if (original.state !== "PAID") {
        throw new ConflictError(
          "MEDICAID_VOID_REQUIRES_ADJUDICATED_CLAIM",
          "A void draft can be prepared only for a claim with a recorded M25 remittance outcome. Technical acknowledgment, pending, rejected, or unknown submissions do not establish payer adjudication.",
        );
      }

      if (original.replacesClaimId !== null || original.tob === "817" || original.tob === "818") {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_CHAIN_UNSUPPORTED",
          "A successor claim cannot start another replacement or void chain until the original adjustment has an authoritative, reconciled completion outcome.",
        );
      }

      // PAID/DENIED is written by M25's remittance consumer. Require the append-only consumer
      // evidence as well as the state so a stale or manually altered state cannot authorize a void.
      const remittanceHistory = await tx
        .select({ id: SH.id })
        .from(SH)
        .where(
          and(
            eq(SH.organizationId, actor.organizationId),
            eq(SH.medicaidClaimId, original.id),
            eq(SH.toState, "PAID"),
            eq(SH.triggerSource, "consumer"),
            eq(SH.reason, "remittance_paid"),
          ),
        )
        .limit(1);
      if (remittanceHistory.length === 0) {
        throw new ConflictError(
          "MEDICAID_VOID_REMITTANCE_EVIDENCE_MISSING",
          "The claim state has no matching M25 remittance history. Reconcile the financial evidence before preparing a void.",
        );
      }
      const recoupmentHistory = await tx
        .select({ id: SH.id })
        .from(SH)
        .where(
          and(
            eq(SH.organizationId, actor.organizationId),
            eq(SH.medicaidClaimId, original.id),
            sql`${SH.reason} LIKE 'remittance_recouped:%'`,
          ),
        )
        .limit(1);
      if (recoupmentHistory.length > 0) {
        throw new ConflictError(
          "MEDICAID_VOID_FINANCIAL_RECONCILIATION_REQUIRED",
          "M25 recorded a remittance recoupment for this claim. Resolve the outstanding financial reconciliation before preparing a void; the current claim and Room & Board owner remain unchanged.",
        );
      }

      if (original.replacedByClaimId !== null) {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS",
          "This claim already has an adjustment successor. Review its lineage before starting another adjustment.",
        );
      }
      const existingSuccessors = await tx
        .select({ id: C.id, state: C.state })
        .from(C)
        .where(and(eq(C.organizationId, actor.organizationId), eq(C.replacesClaimId, original.id)))
        .orderBy(C.createdAt, C.id)
        .limit(21)
        .for("update");
      const abandonedSuccessors = existingSuccessors
        .filter((row) => row.state === "ABANDONED")
        .map((row) => row.id);
      let activeSuccessors = existingSuccessors.filter((row) => row.state !== "ABANDONED");
      if (abandonedSuccessors.length > 0) {
        const [cancelHistory, priorSubmissions, priorAcknowledgments] = await Promise.all([
          tx
            .select({ medicaidClaimId: SH.medicaidClaimId })
            .from(SH)
            .where(
              and(
                eq(SH.organizationId, actor.organizationId),
                inArray(SH.medicaidClaimId, abandonedSuccessors),
                sql`${SH.reason} LIKE 'adjustment_cancelled_pre_submission:%'`,
              ),
            ),
          tx
            .select({ medicaidClaimId: SUB.medicaidClaimId })
            .from(SUB)
            .where(
              and(
                eq(SUB.organizationId, actor.organizationId),
                inArray(SUB.medicaidClaimId, abandonedSuccessors),
              ),
            ),
          tx
            .select({ medicaidClaimId: ACK.medicaidClaimId })
            .from(ACK)
            .where(
              and(
                eq(ACK.organizationId, actor.organizationId),
                inArray(ACK.medicaidClaimId, abandonedSuccessors),
              ),
            ),
        ]);
        const cancellationIds = new Set(cancelHistory.map((row) => row.medicaidClaimId));
        const externalIds = new Set([
          ...priorSubmissions.map((row) => row.medicaidClaimId),
          ...priorAcknowledgments.map((row) => row.medicaidClaimId),
        ]);
        activeSuccessors = [
          ...activeSuccessors,
          ...abandonedSuccessors
            .filter((id) => !cancellationIds.has(id) || externalIds.has(id))
            .map((id) => ({ id, state: "ABANDONED" as const })),
        ];
      }
      if (activeSuccessors.length > 0 || existingSuccessors.length > 20) {
        throw new ConflictError(
          "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS",
          "This claim has an uncancelled or unreconciled adjustment successor. Review its lineage before starting another adjustment.",
        );
      }

      const newId = randomUUID();
      const parsed = parseMedicaidControlNumber(original.medicaidClaimControlNumber);
      if (!parsed) {
        throw new ConflictError(
          "MEDICAID_CONTROL_NUMBER_INVALID",
          "the original claim control number is malformed; replacement or void creation is blocked until it is corrected",
        );
      }
      const controlNumber = deriveMedicaidControlNumber({
        ccn: parsed.ccn,
        serviceState: original.serviceState,
        serviceFrom: day(original.serviceFrom),
        claimId: newId,
        attemptIndex: 0,
      });
      const adapter = adjustmentAdapters?.adapterForState(original.serviceState) ?? null;
      if (!adapter) {
        throw new DegradedError(
          "MEDICAID_ADJUSTMENT_ADAPTER_UNAVAILABLE",
          `no Medicaid adapter is available to derive the ${tob} adjustment TOB for ${original.serviceState}`,
        );
      }
      const successorTob = adapter.voidTob(original.tob);
      const inserted = await tx
        .insert(C)
        .values({
          id: newId,
          organizationId: actor.organizationId,
          providerEntityId: original.providerEntityId,
          locationId: original.locationId ?? null,
          patientId: original.patientId,
          patientPayerId: original.patientPayerId,
          admissionId: original.admissionId,
          serviceState: original.serviceState,
          kind: original.kind,
          tob: successorTob,
          serviceFrom: original.serviceFrom,
          serviceTo: original.serviceTo,
          statePlanCodeId: original.statePlanCodeId,
          statePlanCodeSnapshot: original.statePlanCodeSnapshot,
          mcoId: original.mcoId ?? null,
          mcoSnapshot: original.mcoSnapshot ?? null,
          // The successor bills the same dated program responsibility as the claim it replaces or voids; without
          // these a verified original would produce a successor with no program kind that can never qualify.
          medicaidProgramKind: original.medicaidProgramKind ?? null,
          canonicalPayerId: original.canonicalPayerId ?? null,
          programAssignmentId: original.programAssignmentId ?? null,
          programResolutionSnapshot: original.programResolutionSnapshot ?? null,
          medicareClaimId: original.medicareClaimId ?? null,
          medicareSecondaryContextSnapshot: original.medicareSecondaryContextSnapshot ?? null,
          rbArrangementId: original.rbArrangementId ?? null,
          medicaidClaimControlNumber: controlNumber,
          state: "DRAFT",
          replacesClaimId: original.id,
          createdByMembershipId: actor.userId,
          updatedByMembershipId: actor.userId,
        })
        .returning();
      await recordHistory(
        tx,
        actor.organizationId,
        newId,
        null,
        "DRAFT",
        actor.userId,
        `818:void_prepared:${reason}`,
      );
      return toClaimView(inserted[0]!);
    });
  }
}
