// apps/backend/src/modules/24-billing-medicaid/routes/m24-typebox.ts — M24 (§4.2) request/response schemas.
//
// TypeBox request bodies, list queries, and response DTOs for the §4.1 Billing — Medicaid routes (claims,
// validation, rule config, eligibility, R&B arrangements/days, trading-partner credentials, platform admin).
// The OpenAPI enrichment registry (scripts/openapi/enrichments.ts) layers these onto the auto-discovered
// routes so the generated client (packages/ui/src/core/api/schema.ts) types the M24 surface the P4 web
// screens call — the M26 `m26-typebox` / M27 `cost-report-typebox` precedent. Named `m24-typebox` (NOT
// `*schema*`) so the table-ownership import heuristic never mistakes a TypeBox import for a Drizzle one.
//
// The shapes MIRROR the module's own service interfaces — read-service.ts (`*View`) and write-service.ts
// (`*Input`) — and the string-literal unions mirror the FROZEN `@chartwarden/db` pgEnum value lists
// (packages/db/src/schema/medicaid-billing/enums.ts) plus the @chartwarden/medicaid-adapters contract unions;
// the schema wins on conflict. Money is ALWAYS integer cents (D8). Org/actor/membership binding is server-
// side (request.context) — no body or query carries an org id or an acting membership id. A Recipient ID is
// never returned (only the masked last-4 fact; D12 / §3.6) and credential secrets are write-only (the read
// DTO carries presence flags only).
import { pageLimit, pageQuery } from "@chartwarden/shared/route-kit";
import { ValidationError } from "@chartwarden/types";
import { type Static, type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  MAX_ASSEMBLY_SERVICE_SPAN_DAYS,
  MEDICAID_SERVICE_SPAN_TOO_LONG,
} from "../claim-range-guards";

function check<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) {
    const first = [...Value.Errors(schema, value)][0];
    const field = first ? first.path.replace(/^\//, "").replace(/\//g, ".") || "(root)" : "(root)";
    throw new ValidationError("request validation failed", [
      { field, code: "INVALID", message: first?.message ?? "invalid request" },
    ]);
  }
  return value as Static<T>;
}

/**
 * Validate a request BODY against its §4.2 schema at the route boundary. A failure raises M1's
 * VALIDATION_FAILED envelope with the offending field path (the M27 `cost-report-typebox` precedent), so a
 * malformed request is rejected BEFORE it reaches a service rather than surfacing as a downstream type error.
 *
 * Deliberately does NOT run `Value.Convert`: a JSON body already carries real types, and coercing it would
 * silently repair genuinely wrong input — `nfPerDiemRoutineCents: 210.5` would truncate to 210, turning a
 * client bug into a money bug. A body that sends the wrong type is rejected, not rounded. Queries are the
 * only place coercion is legitimate (everything arrives as a string) — use `parseQuery` there.
 */
export function parse<T extends TSchema>(schema: T, raw: unknown): Static<T> {
  return check(schema, raw ?? {});
}

/**
 * Validate a request QUERY against its §4.2 schema, converting the declared scalars first — `?limit=25`
 * arrives as the string "25" and must land as a number. Same VALIDATION_FAILED envelope on failure.
 */
export function parseQuery<T extends TSchema>(schema: T, raw: unknown): Static<T> {
  return check(schema, Value.Convert(schema, raw ?? {}));
}

/**
 * Cross-field check for a dated record body: `effectiveTo`, when present, must not precede `effectiveFrom`
 * (ISO dates compare as strings). Without it the database CHECK rejects the row and the caller sees a 500.
 */
export function assertEffectiveRange(body: {
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | undefined;
}): void {
  if (body.effectiveTo !== undefined && body.effectiveTo < body.effectiveFrom) {
    throw new ValidationError("request validation failed", [
      {
        field: "effectiveTo",
        code: "INVALID",
        message: "effectiveTo must not be earlier than effectiveFrom",
      },
    ]);
  }
}

const lit = <T extends string>(xs: readonly T[]) => Type.Union(xs.map((x) => Type.Literal(x)));
const uuid = () => Type.String({ format: "uuid" });
const isoInstant = () => Type.String({ format: "date-time" });
const isoDate = () => Type.String({ format: "date" });
const nullableStr = () => Type.Union([Type.String(), Type.Null()]);
const nullableInt = () => Type.Union([Type.Integer(), Type.Null()]);
const cents = () => Type.Integer({ description: "Integer cents (D8)" });

// ── §3.3 vocab mirrors (canonical pgEnums live in @chartwarden/db/schema/medicaid-billing/enums.ts) ─────────
const CLAIM_STATE = [
  "DRAFT",
  "VALIDATING",
  "FAILED_VALIDATION",
  "READY",
  "AWAITING_MEDICARE_PRIMARY",
  "FAILED_MEDICARE_PRIMARY",
  "SUBMITTED",
  "POLLING",
  "ACK_PENDING",
  "ACK_TIMEOUT",
  "ACK_ACCEPTED",
  "ACK_REJECTED",
  "ACK_PARTIAL",
  "PAID",
  "DENIED",
  "REPLACED",
  "VOIDED",
  "ABANDONED",
] as const;
const CLAIM_KIND = ["combined_hospice_rb", "hospice_only", "rb_only"] as const;
const CLAIM_LINE_LOC = ["RHC", "CHC", "IRC", "GIP", "NF_RB"] as const;
const TOB = ["811", "812", "813", "814", "817", "818"] as const;
const SUBMISSION_RESULT = [
  "pending",
  "accepted_sync",
  "pending_async",
  "rejected_sync",
  "transport_failure",
  "timeout",
  "cancelled",
] as const;
const ACK_KIND = ["sync_999", "sync_277ca", "async_state_specific"] as const;
const ACK_OUTCOME = ["accepted", "rejected", "partial"] as const;
const VALIDATION_OUTCOME = ["pass", "fail", "warn", "info", "skip_not_applicable"] as const;
const ELIGIBILITY_OUTCOME = ["active", "inactive", "unknown", "mco_assignment", "error"] as const;
const RB_ARRANGEMENT_STATE = ["DRAFT", "ACTIVE", "EXPIRED", "TERMINATED", "SUPERSEDED"] as const;
const RB_DAY_STATUS = ["pending", "billable", "excluded", "voided", "billed"] as const;
const CHANNEL = [
  "direct_mmis",
  "cco_clearinghouse",
  "sftp",
  "portal",
  "state_proprietary",
] as const;
/** §4.7 override-eligible roles (the claimed role is re-checked server-side against the actor's grants). */
const OVERRIDE_ROLE = [
  "billing_manager",
  "compliance_officer",
  "medical_director",
  "org_admin",
] as const;
/** The rb_day statuses a §5.1 manual override may set (`billed` is system-only). */
const RB_DAY_OVERRIDE_STATUS = ["pending", "billable", "excluded", "voided"] as const;
/** A two-letter USPS state code — the M24 service state (Phase 1 ships the Oregon adapter). */
const StateCode = Type.String({ minLength: 2, maxLength: 2, pattern: "^[A-Z]{2}$" });

const RouteReadinessDto = Type.Object({
  serviceState: StateCode,
  programKind: lit([
    "ffs_open_card",
    "managed_care",
    "other_managed_care",
    "unresolved",
    "ambiguous",
    "unsupported",
  ] as const),
  programAssignmentVerified: Type.Boolean(),
  requestedChannel: Type.Union([lit(["cco_clearinghouse"] as const), Type.Null()]),
  localPreparationAvailable: Type.Literal(true),
  transportConfigured: Type.Boolean(),
  providerEnrollmentVerified: Type.Literal(false),
  tradingPartnerCertificationVerified: Type.Literal(false),
  outboundFormat: Type.Literal("unverified"),
  submissionAvailable: Type.Literal(false),
  status: lit([
    "transport_unconfigured",
    "certification_pending",
    "unsupported_program_route",
    "unsupported_state_program",
  ] as const),
  reasonCode: Type.String(),
  message: Type.String(),
});

// ── request bodies (§4.2) ───────────────────────────────────────────────────────────────────────────────

/**
 * The preview and assembly price one object per calendar day, so the service window is capped at
 * MAX_ASSEMBLY_SERVICE_SPAN_DAYS days (inclusive); the service refuses a longer window with
 * VALIDATION_FAILED / MEDICAID_SERVICE_SPAN_TOO_LONG before any day expansion.
 */
const SERVICE_SPAN_NOTE = `The service window (serviceFrom through serviceTo, inclusive) must not exceed ${MAX_ASSEMBLY_SERVICE_SPAN_DAYS} days; a longer window is refused with VALIDATION_FAILED (detail code ${MEDICAID_SERVICE_SPAN_TOO_LONG}).`;

/** POST /api/v1/medicaid-claims — assemble a draft over a patient + service range (§2.1). */
const AssembleClaimFields = {
  patientId: uuid(),
  admissionId: uuid(),
  providerEntityId: uuid(),
  serviceFrom: Type.String({ format: "date", description: SERVICE_SPAN_NOTE }),
  serviceTo: Type.String({ format: "date", description: SERVICE_SPAN_NOTE }),
};

export const AssembleClaimBody = Type.Union([
  Type.Object(
    { ...AssembleClaimFields, kind: lit(["hospice_only"] as const) },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...AssembleClaimFields, kind: lit(["rb_only"] as const), rbArrangementId: uuid() },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...AssembleClaimFields,
      kind: lit(["combined_hospice_rb"] as const),
      rbArrangementId: uuid(),
    },
    { additionalProperties: false },
  ),
]);

/** Read-only preview inputs: no claim kind, Medicare claim id, organization id or actor id is accepted. */
export const AssemblyPreviewBody = Type.Object(
  {
    patientId: uuid(),
    admissionId: uuid(),
    providerEntityId: uuid(),
    serviceFrom: Type.String({ format: "date", description: SERVICE_SPAN_NOTE }),
    serviceTo: Type.String({ format: "date", description: SERVICE_SPAN_NOTE }),
  },
  { additionalProperties: false },
);

/** POST /api/v1/medicaid-chc-pricing-preparations — server-resolved local CHC pricing only. */
export const ChcPricingPreparationBody = Type.Object(
  {
    patientId: uuid(),
    admissionId: uuid(),
    providerEntityId: uuid(),
    serviceDate: isoDate(),
  },
  { additionalProperties: false },
);
const ChcPricingVerification = Type.Union([
  Type.Object({
    status: Type.Literal("current"),
    preparationId: uuid(),
    version: Type.Integer({ minimum: 1 }),
    fingerprint: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  }),
  Type.Object({
    status: lit(["stale", "unresolved", "ambiguous", "unsupported"] as const),
    reasonCode: Type.String({ minLength: 1 }),
  }),
]);
export const ChcPricingPreparationResponse = Type.Object({
  id: uuid(),
  preparationId: uuid(),
  version: Type.Integer({ minimum: 1 }),
  serviceDate: isoDate(),
  observedMinutes: nullableInt(),
  qualifiedMinutes: nullableInt(),
  reimbursementHours: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  rateCentsPerHour: Type.Union([cents(), Type.Null()]),
  estimatedReimbursementCents: Type.Union([cents(), Type.Null()]),
  billedChargeCents: Type.Union([cents(), Type.Null()]),
  institutionalUnits: Type.Literal("unqualified"),
  institutionalFormatQualified: Type.Literal(false),
  verification: ChcPricingVerification,
});
const AssemblyPreviewCoverage = Type.Object({
  status: lit(["uniform", "none", "changes", "ambiguous", "unavailable"] as const),
  coverageKind: nullableStr(),
  rank: Type.Union([Type.Integer(), Type.Null()]),
});
const AssemblyPreviewPricingStatus = lit([
  "fully_resolved",
  "partially_resolved",
  "unresolved",
  "ambiguous",
  "unsupported",
  "unavailable",
] as const);
const AssemblyPreviewPricingSegment = Type.Object({
  serviceFrom: isoDate(),
  serviceTo: isoDate(),
  serviceCategory: Type.Union([
    lit(["RHC", "CHC", "IRC", "GIP", "IN_HOME_RESPITE"] as const),
    Type.Null(),
  ]),
  serviceLocationKind: Type.Union([lit(["home", "facility"] as const), Type.Null()]),
  status: lit(["resolved", "partial", "unresolved", "ambiguous", "unsupported"] as const),
  rateStatus: lit(["qualified", "missing", "ambiguous", "unverified", "unsupported"] as const),
  unitBasis: Type.Union([lit(["per_day", "per_hour"] as const), Type.Null()]),
  rateCents: Type.Union([cents(), Type.Null()]),
  rateLocalityCode: nullableStr(),
  rateEffectiveFrom: Type.Union([isoDate(), Type.Null()]),
  rateEffectiveTo: Type.Union([isoDate(), Type.Null()]),
  rateSourceKind: nullableStr(),
  rateEvidenceVersion: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  methodologyVersion: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  pricingMethod: Type.Union([
    lit(["per_day", "per_hour", "fixed_contract_unit"] as const),
    Type.Null(),
  ]),
  quantityConversionMethod: Type.Union([
    lit(["daily_units", "hourly_prorated_minutes", "hourly_each_hour_or_part"] as const),
    Type.Null(),
  ]),
  minimumDurationMethod: Type.Union([
    lit(["not_applicable", "not_required", "minimum_minutes"] as const),
    Type.Null(),
  ]),
  minimumClinicalMinutes: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  roundingBoundary: Type.Union([
    lit(["not_applicable", "service_day", "segment"] as const),
    Type.Null(),
  ]),
  chargeCeilingMethod: Type.Union([
    lit(["none", "lower_of_rate_and_usual_charge", "contract_maximum"] as const),
    Type.Null(),
  ]),
  chargeCeilings: Type.Array(
    Type.Object({
      method: lit(["lower_of_rate_and_usual_charge", "contract_maximum"] as const),
      amountCents: cents(),
      boundary: lit(["service_day", "segment"] as const),
    }),
  ),
  quantityStatus: lit(["verified", "missing", "unverified"] as const),
  baseReimbursementCents: Type.Union([cents(), Type.Null()]),
  reimbursementEstimateCents: Type.Union([cents(), Type.Null()]),
  actualBilledChargeCents: Type.Union([cents(), Type.Null()]),
  electionDayRange: Type.Optional(
    Type.Object({
      basis: Type.Literal("current_signed_election_calendar_days_v1"),
      dayFrom: Type.Integer({ minimum: 1 }),
      dayTo: Type.Integer({ minimum: 1 }),
      rateBucketFrom: Type.Integer({ minimum: 1 }),
      rateBucketTo: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    }),
  ),
  ircEpisodeDayRange: Type.Optional(
    Type.Object({
      episodeStartDate: isoDate(),
      dayFrom: Type.Integer({ minimum: 1 }),
      dayTo: Type.Integer({ minimum: 1 }),
    }),
  ),
  reasonCodes: Type.Array(Type.String()),
});
const AssemblyPreviewRbCompleteness = Type.Object({
  status: lit(["complete", "incomplete", "blocked", "unresolved"] as const),
  expectedEligibleDayCount: Type.Integer({ minimum: 0 }),
  availableEligibleDayCount: Type.Integer({ minimum: 0 }),
  missingExpectedDayCount: Type.Integer({ minimum: 0 }),
  excludedDayCount: Type.Integer({ minimum: 0 }),
  nonBillableDayCount: Type.Integer({ minimum: 0 }),
  assignedDayCount: Type.Integer({ minimum: 0 }),
  unresolvedDayCount: Type.Integer({ minimum: 0 }),
  missingExpectedDays: Type.Array(isoDate(), { maxItems: 30 }),
  excludedDays: Type.Array(Type.Object({ serviceDate: isoDate(), reasonCode: Type.String() }), {
    maxItems: 30,
  }),
  nonBillableDays: Type.Array(Type.Object({ serviceDate: isoDate(), reasonCode: Type.String() }), {
    maxItems: 30,
  }),
  assignedDays: Type.Array(isoDate(), { maxItems: 30 }),
  unresolvedDays: Type.Array(Type.Object({ serviceDate: isoDate(), reasonCode: Type.String() }), {
    maxItems: 30,
  }),
  detailsTruncated: Type.Boolean(),
});

export const AssemblyPreviewResponse = Type.Object({
  primaryCoverage: AssemblyPreviewCoverage,
  medicaidCoverage: AssemblyPreviewCoverage,
  payerResponsibility: lit([
    "medicaid_primary",
    "medicare_primary_medicaid_secondary",
    "other_primary",
    "unresolved",
  ] as const),
  recordedEligibility: Type.Object({
    status: lit(["current", "stale", "not_recorded", "unavailable"] as const),
    outcome: nullableStr(),
    serviceState: nullableStr(),
    asOfServiceDate: Type.Union([isoDate(), Type.Null()]),
    checkedAt: Type.Union([isoInstant(), Type.Null()]),
    staleAt: Type.Union([isoInstant(), Type.Null()]),
  }),
  claimKinds: Type.Array(
    Type.Object({
      kind: lit(CLAIM_KIND),
      payerPolicy: lit(["permitted", "blocked", "unresolved"] as const),
      reasonCode: nullableStr(),
    }),
  ),
  rbArrangements: Type.Array(
    Type.Object({
      id: uuid(),
      facilityName: Type.String(),
      effectiveFrom: isoDate(),
      effectiveTo: Type.Union([isoDate(), Type.Null()]),
      billableDayCount: Type.Integer({ minimum: 0 }),
      rbDayCompleteness: AssemblyPreviewRbCompleteness,
      status: lit(["candidate", "blocked", "unresolved"] as const),
      reasonCode: nullableStr(),
    }),
  ),
  arrangementListStatus: lit(["available", "unavailable"] as const),
  medicareEvidence: Type.Object({
    match: lit([
      "not_applicable",
      "unresolved",
      "unavailable",
      "none",
      "ambiguous",
      "single",
    ] as const),
    evidenceStatus: nullableStr(),
    rangeRelation: nullableStr(),
    remittanceAdviceRecorded: Type.Union([Type.Boolean(), Type.Null()]),
  }),
  stateBillingPolicy: lit([
    "not_applicable_to_primary_medicaid",
    "unconfirmed",
    "unresolved",
  ] as const),
  programResponsibility: Type.Object({
    status: lit([
      "verified",
      "missing",
      "pending",
      "rejected",
      "expired",
      "revoked",
      "ambiguous",
      "changes",
      "unsupported",
      "unavailable",
    ] as const),
    programKind: Type.Union([
      lit([
        "ffs_open_card",
        "managed_care",
        "other_managed_care",
        "unsupported",
        "unresolved",
        "ambiguous",
      ] as const),
      Type.Null(),
    ]),
    canonicalPayerId: Type.Union([uuid(), Type.Null()]),
    canonicalPayerName: nullableStr(),
    reasonCode: Type.String(),
  }),
  payerAuthorizationEvidence: Type.Object({
    clinicalDocuments: lit(["missing", "unverified", "available"] as const),
    notification: lit(["missing", "unverified", "prepared", "sent", "acknowledged"] as const),
    authorization: lit([
      "missing",
      "unverified",
      "pending",
      "approved",
      "denied",
      "expired",
      "revoked",
      "ambiguous",
    ] as const),
    policyQualification: Type.Literal("unqualified"),
    reasonCodes: Type.Array(Type.String()),
  }),
  enrollmentReadiness: Type.Array(
    Type.Object({
      kind: Type.String(),
      status: lit([
        "not_applicable",
        "missing",
        "pending",
        "verified",
        "expired",
        "revoked",
        "ambiguous",
        "unavailable",
      ] as const),
      reasonCode: Type.String(),
      vendorPayerId: nullableStr(),
    }),
  ),
  selectedClearinghouse: Type.Object({
    status: lit(["selected", "missing", "unavailable"] as const),
    vendor: nullableStr(),
    configurationStatus: nullableStr(),
  }),
  tradingPartnerCredential: Type.Object({
    status: lit([
      "configured",
      "missing",
      "expired",
      "future",
      "partial",
      "ambiguous",
      "unavailable",
    ] as const),
    reasonCode: Type.String(),
  }),
  pricing: Type.Object({
    status: AssemblyPreviewPricingStatus,
    assessedAt: isoInstant(),
    coversRequestedPeriod: Type.Boolean(),
    requiredInputs: Type.Array(Type.String()),
    segments: Type.Array(AssemblyPreviewPricingSegment),
    reimbursementEstimateTotalCents: Type.Union([cents(), Type.Null()]),
    actualBilledChargeTotalCents: Type.Union([cents(), Type.Null()]),
    submissionAvailable: Type.Literal(false),
  }),
  electronicSubmissionAvailable: Type.Literal(false),
  isAdvisorySnapshot: Type.Literal(true),
});

/** PATCH /api/v1/medicaid-claims/:id — no tenant-supplied payer/MCO routing mutation is supported. */
export const UpdateDraftClaimBody = Type.Object({}, { additionalProperties: false });

/** POST …/:id/submit — the channel hint is advisory; the adapter resolves the real channel (§4.4). */
export const SubmitClaimBody = Type.Object(
  { channelHint: Type.Optional(lit(CHANNEL)) },
  { additionalProperties: false },
);

/** POST …/:id/replace — replacement preparation is currently fail-closed; reason is bounded for audit safety. */
export const ReplaceClaimBody = Type.Object(
  {
    reason: Type.String({ minLength: 40, maxLength: 500 }),
    previewDigest: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  },
  { additionalProperties: false },
);

const ReplacementPreviewLine = Type.Object({
  lineNumber: Type.Integer({ minimum: 1 }),
  serviceDate: isoDate(),
  revenueCode: Type.String({ minLength: 1, maxLength: 4 }),
  qCode: Type.String({ minLength: 1, maxLength: 8 }),
  levelOfCare: Type.String({ minLength: 1, maxLength: 16 }),
  units: Type.Integer({ minimum: 1 }),
  rateAtAssemblyCents: cents(),
  chargesCents: cents(),
  rbDayId: Type.Union([uuid(), Type.Null()]),
});

/** Read-only authoritative replacement reconstruction; never means payer adjustment qualification. */
export const ReplacementPreviewResponse = Type.Object({
  status: lit(["reviewable", "blocked"] as const),
  originalClaimId: uuid(),
  originalVersion: Type.Integer({ minimum: 1 }),
  originalState: Type.String(),
  replacementTob: Type.Union([Type.String(), Type.Null()]),
  previewDigest: Type.Union([Type.String({ pattern: "^[0-9a-f]{64}$" }), Type.Null()]),
  externalQualification: lit(["not_qualified"] as const),
  originalLines: Type.Array(ReplacementPreviewLine, { maxItems: 5000 }),
  proposedLines: Type.Array(ReplacementPreviewLine, { maxItems: 5000 }),
  originalChargesCents: nullableInt(),
  originalPaidAmountCents: nullableInt(),
  proposedChargesCents: nullableInt(),
  retainedDays: Type.Array(isoDate(), { maxItems: 5000 }),
  removedDays: Type.Array(isoDate(), { maxItems: 5000 }),
  addedDays: Type.Array(isoDate(), { maxItems: 5000 }),
  unresolvedDates: Type.Array(isoDate(), { maxItems: 5000 }),
  changedLines: Type.Array(
    Type.Object({
      rbDayId: uuid(),
      fields: Type.Array(Type.String(), { maxItems: 16 }),
    }),
    { maxItems: 5000 },
  ),
  blockers: Type.Array(Type.Object({ code: Type.String(), message: Type.String() }), {
    maxItems: 30,
  }),
  persistedSuccessor: Type.Union([Type.Object({ id: uuid(), state: Type.String() }), Type.Null()]),
});

/** POST …/:id/void — prepares a local TOB-818 draft. Reason is bounded for audit safety. */
export const VoidClaimBody = Type.Object(
  { reason: Type.String({ minLength: 40, maxLength: 500 }) },
  { additionalProperties: false },
);

/** POST …/:id/abandon — the reason is required by the service when an R&B reservation is released. */
export const AbandonClaimBody = Type.Object(
  { reason: Type.Optional(Type.String({ maxLength: 500 })) },
  { additionalProperties: false },
);

/** POST /api/v1/medicaid-validation-results/:id/override — §D14 step-up + role-eligibility server-side. */
export const ApplyOverrideBody = Type.Object(
  {
    reason: Type.String({ minLength: 40 }),
    overrideRoleClaimed: lit(OVERRIDE_ROLE),
  },
  { additionalProperties: false },
);

/** PATCH /api/v1/medicaid-rule-config/:ruleKey — the per-tenant overlay (regulatory-required rules lock). */
export const EditRuleConfigBody = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    parametersOverlay: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
);

/** POST /api/v1/medicaid-rule-config/custom — a tenant custom rule over the §11 predicate DSL. */
export const CreateCustomRuleBody = Type.Object(
  {
    ruleKey: Type.String({ minLength: 3, maxLength: 128 }),
    customPredicateDsl: Type.Unknown(),
    customSeverity: lit(["error", "warn", "info"] as const),
    customOverrideRole: Type.Optional(lit(OVERRIDE_ROLE)),
  },
  { additionalProperties: false },
);

/** POST /api/v1/medicaid-eligibility-checks — refresh a patient's state/MCO eligibility as of a date. */
export const RefreshEligibilityBody = Type.Object(
  {
    patientId: uuid(),
    patientPayerId: uuid(),
    asOfServiceDate: isoDate(),
    providerEntityId: Type.Optional(uuid()),
  },
  { additionalProperties: false },
);

/** POST /api/v1/rb-arrangements — the NF Room & Board pass-through contract (§2.4). */
export const CreateRbArrangementBody = Type.Object(
  {
    patientId: uuid(),
    providerEntityId: uuid(),
    nfFacilityMdmId: uuid(),
    effectiveFrom: isoDate(),
    effectiveTo: Type.Optional(isoDate()),
    nfPerDiemRoutineCents: cents(),
    nfPerDiemRespCents: cents(),
    nfPerDiemGipCents: cents(),
    passThroughPct: Type.Number({ minimum: 0, maximum: 100 }),
    retentionPct: Type.Number({ minimum: 0, maximum: 100 }),
    contractDocumentId: Type.Optional(uuid()),
  },
  { additionalProperties: false },
);

/** PATCH /api/v1/rb-arrangements/:id — DRAFT-only edits (rates + end date). */
export const EditRbArrangementBody = Type.Object(
  {
    effectiveTo: Type.Optional(isoDate()),
    nfPerDiemRoutineCents: Type.Optional(cents()),
    nfPerDiemRespCents: Type.Optional(cents()),
    nfPerDiemGipCents: Type.Optional(cents()),
  },
  { additionalProperties: false },
);

/** POST /api/v1/rb-arrangements/:id/terminate — reason ≥40 chars (server CHECK-enforced). */
export const TerminateRbArrangementBody = Type.Object(
  { reason: Type.String({ minLength: 40 }) },
  { additionalProperties: false },
);

/** PATCH /api/v1/rb-days/:id — flip a single day's status; `excluded` requires an exclusion reason. */
export const OverrideRbDayBody = Type.Object(
  {
    status: lit(RB_DAY_OVERRIDE_STATUS),
    exclusionReason: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
  },
  { additionalProperties: false },
);

/** POST /api/v1/state-medicaid-trading-partner-credentials — secrets are WRITE-ONLY (never read back). */
export const UpsertCredentialBody = Type.Object(
  {
    providerEntityId: uuid(),
    serviceState: StateCode,
    channel: lit(CHANNEL),
    mcoId: Type.Optional(uuid()),
    tradingPartnerId: Type.String({ minLength: 1, maxLength: 128 }),
    clientId: Type.Optional(Type.String({ maxLength: 256 })),
    clientSecret: Type.Optional(Type.String({ maxLength: 4096 })),
    sftpHost: Type.Optional(Type.String({ maxLength: 256 })),
    sftpUser: Type.Optional(Type.String({ maxLength: 256 })),
    sftpKey: Type.Optional(Type.String({ maxLength: 16384 })),
    portalUrl: Type.Optional(Type.String({ maxLength: 1024 })),
    activeFrom: isoDate(),
    activeTo: Type.Optional(isoDate()),
  },
  { additionalProperties: false },
);

const EvidenceReference = Type.String({
  minLength: 6,
  maxLength: 200,
  pattern: "^(doc|registry|approval|ticket):[A-Za-z0-9._/-]{1,190}$",
});
export const RecordProgramAssignmentBody = Type.Object(
  {
    patientId: uuid(),
    patientPayerId: uuid(),
    admissionId: uuid(),
    providerEntityId: uuid(),
    serviceState: StateCode,
    programKind: lit([
      "ffs_open_card",
      "managed_care",
      "other_managed_care",
      "unsupported",
      "unresolved",
    ] as const),
    canonicalPayerId: Type.Optional(uuid()),
    effectiveFrom: isoDate(),
    effectiveTo: Type.Optional(isoDate()),
    sourceKind: lit(["manual_candidate", "payer_document", "state_response", "imported"] as const),
    evidenceReference: Type.Optional(EvidenceReference),
  },
  { additionalProperties: false },
);
export const RecordEnrollmentEvidenceBody = Type.Object(
  {
    providerEntityId: uuid(),
    serviceState: StateCode,
    programKind: Type.Optional(
      lit(["ffs_open_card", "managed_care", "other_managed_care"] as const),
    ),
    canonicalPayerId: Type.Optional(uuid()),
    clearinghouse: Type.Optional(lit(["stedi", "claimmd", "other"] as const)),
    vendorAccountRef: Type.Optional(
      Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" }),
    ),
    sourceEnvironment: Type.Optional(lit(["test", "production"] as const)),
    evidenceFreshUntil: Type.Optional(Type.String({ format: "date" })),
    vendorPayerId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    transactionType: Type.Optional(lit(["837I", "835"] as const)),
    evidenceKind: lit([
      "state_medicaid_provider_enrollment",
      "mco_participation",
      "837i_enrollment",
      "835_era_enrollment",
      "clearinghouse_payer_route",
      "institutional_format_qualification",
      "payer_transport_certification",
      "production_activation_approval",
    ] as const),
    effectiveFrom: isoDate(),
    effectiveTo: Type.Optional(isoDate()),
  },
  { additionalProperties: false },
);
export const VerifyProgramAssignmentBody = Type.Object(
  {
    expectedVersion: Type.Integer({ minimum: 1 }),
    verificationSource: lit([
      "state_portal",
      "payer_written_confirmation",
      "executed_contract",
    ] as const),
    evidenceReference: EvidenceReference,
    providerEntityId: uuid(),
    patientId: uuid(),
  },
  { additionalProperties: false },
);
export const VerifyEnrollmentEvidenceBody = Type.Object(
  {
    expectedVersion: Type.Integer({ minimum: 1 }),
    verificationSource: lit([
      "state_portal",
      "payer_written_confirmation",
      "clearinghouse_written_confirmation",
      "executed_contract",
      "clearinghouse_sandbox",
      "internal_approval",
    ] as const),
    evidenceReference: EvidenceReference,
    providerEntityId: uuid(),
  },
  { additionalProperties: false },
);
export const RevokeProgramAssignmentBody = Type.Object(
  {
    expectedVersion: Type.Integer({ minimum: 1 }),
    reasonCode: lit(["source_corrected", "payer_withdrawal", "coverage_changed", "other"] as const),
    providerEntityId: uuid(),
    patientId: uuid(),
  },
  { additionalProperties: false },
);
export const RevokeEnrollmentEvidenceBody = Type.Object(
  {
    expectedVersion: Type.Integer({ minimum: 1 }),
    reasonCode: lit(["source_corrected", "payer_withdrawal", "coverage_changed", "other"] as const),
    providerEntityId: uuid(),
  },
  { additionalProperties: false },
);
export const RecordPayerReadinessResponse = Type.Object({
  id: uuid(),
  status: Type.Literal("pending"),
});
export const VerifyPayerReadinessResponse = Type.Object({
  status: Type.Literal("verified"),
  version: Type.Integer(),
});
export const RevokePayerReadinessResponse = Type.Object({
  status: Type.Literal("revoked"),
  version: Type.Integer(),
});

/** POST /api/v1/admin/platform-medicaid-rules — platform-floor rule registration (platform admin only). */
export const RegisterPlatformRuleBody = Type.Object(
  {
    ruleKey: Type.String({ minLength: 3, maxLength: 128 }),
    title: Type.String({ minLength: 1, maxLength: 256 }),
    category: Type.String({ minLength: 1, maxLength: 64 }),
    severity: lit(["error", "warn", "info"] as const),
  },
  { additionalProperties: false },
);

/** POST /api/v1/admin/state-rate-schedule-load — queues a state rate-schedule load (platform admin only). */
export const LoadRateScheduleBody = Type.Object(
  { serviceState: StateCode, effectiveYear: Type.Integer({ minimum: 2000, maximum: 2999 }) },
  { additionalProperties: false },
);

// ── list queries (§4.1) ─────────────────────────────────────────────────────────────────────────────────

/** GET /api/v1/medicaid-claims — cursor-paginated claim workbench filters. */
export const ClaimListQuery = Type.Object(
  {
    state: Type.Optional(lit(CLAIM_STATE)),
    kind: Type.Optional(lit(CLAIM_KIND)),
    mcoId: Type.Optional(uuid()),
    serviceState: Type.Optional(StateCode),
    patientId: Type.Optional(uuid()),
    providerEntityId: Type.Optional(uuid()),
    ...pageQuery(),
  },
  { additionalProperties: false },
);

/** GET /api/v1/rb-arrangements. */
export const RbArrangementListQuery = Type.Object(
  {
    patientId: Type.Optional(uuid()),
    nfFacilityMdmId: Type.Optional(uuid()),
    serviceState: Type.Optional(StateCode),
    state: Type.Optional(lit(RB_ARRANGEMENT_STATE)),
  },
  { additionalProperties: false },
);

/** GET /api/v1/rb-days. */
export const RbDayListQuery = Type.Object(
  {
    patientId: Type.Optional(uuid()),
    rbArrangementId: Type.Optional(uuid()),
    status: Type.Optional(lit(RB_DAY_STATUS)),
    from: Type.Optional(isoDate()),
    to: Type.Optional(isoDate()),
  },
  { additionalProperties: false },
);

/** GET /api/v1/medicaid-eligibility-checks. */
export const EligibilityListQuery = Type.Object(
  { patientId: Type.Optional(uuid()) },
  { additionalProperties: false },
);

/** GET /api/v1/medicaid-validation-worklist — caps the failing-result scan (the response says if it hit). */
export const ValidationWorklistQuery = Type.Object(
  { limit: pageLimit({ max: 2000 }) },
  { additionalProperties: false },
);

/** GET /api/v1/state-medicaid-trading-partner-credentials + the AR reads — optional PE narrowing. */
export const ProviderEntityQuery = Type.Object(
  { providerEntityId: Type.Optional(uuid()) },
  { additionalProperties: false },
);

// ── response DTOs (mirror read-service.ts `*View`) ───────────────────────────────────────────────────────

export const ClaimDto = Type.Object({
  id: uuid(),
  providerEntityId: uuid(),
  patientId: uuid(),
  admissionId: uuid(),
  serviceState: StateCode,
  kind: lit(CLAIM_KIND),
  tob: lit(TOB),
  serviceFrom: isoDate(),
  serviceTo: isoDate(),
  mcoId: Type.Union([uuid(), Type.Null()]),
  medicaidProgramKind: Type.Union([
    lit([
      "ffs_open_card",
      "managed_care",
      "other_managed_care",
      "unsupported",
      "unresolved",
      "ambiguous",
    ] as const),
    Type.Null(),
  ]),
  canonicalPayerId: Type.Union([uuid(), Type.Null()]),
  programResolutionSnapshot: Type.Union([Type.Unknown(), Type.Null()]),
  medicareClaimId: Type.Union([uuid(), Type.Null()]),
  rbArrangementId: Type.Union([uuid(), Type.Null()]),
  replacesClaimId: Type.Optional(Type.Union([uuid(), Type.Null()])),
  replacedByClaimId: Type.Optional(Type.Union([uuid(), Type.Null()])),
  adjustmentSuccessor: Type.Optional(
    Type.Union([Type.Object({ id: uuid(), tob: lit(TOB), state: lit(CLAIM_STATE) }), Type.Null()]),
  ),
  adjustmentLineageConflict: Type.Optional(Type.Boolean()),
  financialReconciliationRequired: Type.Optional(Type.Boolean()),
  medicaidClaimControlNumber: Type.String(),
  state: lit(CLAIM_STATE),
  version: Type.Integer(),
  validationRunIdLatest: Type.Union([uuid(), Type.Null()]),
  eligibilityOutcomeSnapshot: Type.Union([lit(ELIGIBILITY_OUTCOME), Type.Null()]),
  electronicSubmissionRefusal: nullableStr(),
  routeReadiness: RouteReadinessDto,
  createdAt: isoInstant(),
  updatedAt: isoInstant(),
});

export const RbDayReleaseSummaryDto = Type.Object({
  releasedDayCount: Type.Integer({ minimum: 1 }),
  billableDayCount: Type.Integer({ minimum: 0 }),
  excludedDayCount: Type.Integer({ minimum: 0 }),
  voidedDayCount: Type.Integer({ minimum: 0 }),
});

export const AbandonClaimDto = Type.Composite([
  ClaimDto,
  Type.Object({ roomAndBoardRelease: Type.Optional(RbDayReleaseSummaryDto) }),
]);

/** The §F09 cursor page envelope every M24 cursor-paginated read returns. */
export const ClaimListResponse = Type.Object({
  items: Type.Array(ClaimDto),
  nextCursor: nullableStr(),
});

export const ClaimLineDto = Type.Object({
  id: uuid(),
  medicaidClaimId: uuid(),
  lineNumber: Type.Integer(),
  serviceDate: isoDate(),
  serviceDateTo: Type.Union([isoDate(), Type.Null()]),
  revenueCode: Type.String(),
  qCode: Type.String(),
  levelOfCare: lit(CLAIM_LINE_LOC),
  units: Type.Integer(),
  rateAtAssemblyCents: cents(),
  chargesCents: cents(),
  cobPaidCents: Type.Union([cents(), Type.Null()]),
  isRb: Type.Boolean(),
  rbDayId: Type.Union([uuid(), Type.Null()]),
});
export const ClaimLineListResponse = Type.Array(ClaimLineDto);

export const SubmissionDto = Type.Object({
  id: uuid(),
  medicaidClaimId: uuid(),
  serviceState: StateCode,
  channel: lit(CHANNEL),
  medicaidClaimControlNumber: Type.String(),
  attemptIndex: Type.Integer(),
  adapterVendor: Type.String(),
  adapterVersion: Type.String(),
  result: lit(SUBMISSION_RESULT),
  errorCode: nullableStr(),
  nextPollAt: Type.Union([isoInstant(), Type.Null()]),
  submittedAt: Type.Union([isoInstant(), Type.Null()]),
  createdAt: isoInstant(),
});
export const SubmissionListResponse = Type.Array(SubmissionDto);

export const AcknowledgmentDto = Type.Object({
  id: uuid(),
  medicaidClaimId: uuid(),
  medicaidSubmissionId: uuid(),
  kind: lit(ACK_KIND),
  outcome: lit(ACK_OUTCOME),
  payerClaimControlNumber: nullableStr(),
  acceptedLineNumbers: Type.Array(Type.Integer()),
  rejectedLineNumbers: Type.Array(Type.Integer()),
  errorCodes: Type.Array(Type.String()),
  receivedAt: isoInstant(),
});
export const AcknowledgmentListResponse = Type.Array(AcknowledgmentDto);

export const ValidationResultDto = Type.Object({
  id: uuid(),
  medicaidValidationRunId: uuid(),
  ruleKey: Type.String(),
  ruleVersion: Type.Integer(),
  outcome: lit(VALIDATION_OUTCOME),
  remediationSummary: nullableStr(),
  remediationFixAction: nullableStr(),
  at: isoInstant(),
});

export const ValidationRunDto = Type.Object({
  id: uuid(),
  medicaidClaimId: uuid(),
  ruleRegistryVersion: Type.String(),
  triggeredBy: Type.String(),
  claimStateAtTrigger: lit(CLAIM_STATE),
  at: isoInstant(),
  completedAt: Type.Union([isoInstant(), Type.Null()]),
  totalResults: Type.Integer(),
  failedResults: Type.Integer(),
  warnedResults: Type.Integer(),
  results: Type.Optional(Type.Array(ValidationResultDto)),
});
export const ValidationRunListResponse = Type.Array(ValidationRunDto);

/** §5.1 #5 — the org-wide worklist: blocked claims grouped by the failing rule that is holding them. */
export const ValidationWorklistDto = Type.Object({
  groups: Type.Array(
    Type.Object({
      ruleKey: Type.String(),
      remediationSummary: nullableStr(),
      remediationFixAction: nullableStr(),
      claims: Type.Array(
        Type.Object({
          claimId: uuid(),
          medicaidClaimControlNumber: Type.String(),
          patientId: uuid(),
          serviceState: StateCode,
          state: lit(CLAIM_STATE),
          updatedAt: isoInstant(),
        }),
      ),
    }),
  ),
  /** Every claim in a blocked state — the honest denominator, including ones under no group. */
  blockedClaimCount: Type.Integer(),
  /** Blocked claims attributable to no rule (no run yet, or every failure already overridden). */
  unattributedClaimCount: Type.Integer(),
  /** True when the scan hit `limit` — the groups are a partial view, and the caller must say so. */
  truncated: Type.Boolean(),
});

export const ValidationOverrideDto = Type.Object({
  id: uuid(),
  medicaidValidationResultId: uuid(),
  medicaidClaimId: uuid(),
  ruleKey: Type.String(),
  overrideRoleApplied: lit(OVERRIDE_ROLE),
  reason: Type.String(),
  actorMembershipId: uuid(),
  at: isoInstant(),
});
export const ValidationOverrideListResponse = Type.Array(ValidationOverrideDto);

export const RuleConfigDto = Type.Object({
  ruleKey: Type.String(),
  enabled: Type.Boolean(),
  isCustom: Type.Boolean(),
  customSeverity: nullableStr(),
  customOverrideRole: nullableStr(),
  overrideRoleRequired: nullableStr(),
  regulatoryRequired: Type.Boolean(),
  platformRequired: Type.Boolean(),
  parametersOverlay: Type.Unknown(),
  version: nullableInt(),
  platformDefault: Type.Optional(
    Type.Object({
      title: Type.String(),
      category: Type.String(),
      severity: Type.String(),
      regulatoryRequired: Type.Boolean(),
      platformRequired: Type.Boolean(),
      applicableStates: Type.Array(StateCode),
    }),
  ),
});
export const RuleConfigListResponse = Type.Array(RuleConfigDto);

/** Recipient IDs are NEVER returned — only the masked last-4 fact (D12 / §3.6). */
export const EligibilityCheckDto = Type.Object({
  id: uuid(),
  patientId: uuid(),
  patientPayerId: uuid(),
  serviceState: StateCode,
  asOfServiceDate: isoDate(),
  outcome: lit(ELIGIBILITY_OUTCOME),
  mcoId: Type.Union([uuid(), Type.Null()]),
  recipientIdMaskedAtCheck: nullableStr(),
  checkedAt: isoInstant(),
  staleAt: isoInstant(),
  errorMessage: nullableStr(),
});
export const EligibilityCheckListResponse = Type.Array(EligibilityCheckDto);

export const RbDayDto = Type.Object({
  id: uuid(),
  rbArrangementId: uuid(),
  patientId: uuid(),
  serviceDate: isoDate(),
  locOfDay: lit(CLAIM_LINE_LOC),
  perDiemCentsSnapshot: cents(),
  status: lit(RB_DAY_STATUS),
  exclusionReason: nullableStr(),
  medicaidClaimLineId: Type.Union([uuid(), Type.Null()]),
  version: Type.Integer(),
});
export const RbDayListResponse = Type.Array(RbDayDto);

export const RbArrangementDto = Type.Object({
  id: uuid(),
  patientId: uuid(),
  providerEntityId: uuid(),
  nfFacilityMdmId: uuid(),
  nfFacilityNameSnapshot: Type.String(),
  effectiveFrom: isoDate(),
  effectiveTo: Type.Union([isoDate(), Type.Null()]),
  nfPerDiemRoutineCents: cents(),
  nfPerDiemRespCents: cents(),
  nfPerDiemGipCents: cents(),
  passThroughPct: Type.Number(),
  retentionPct: Type.Number(),
  state: lit(RB_ARRANGEMENT_STATE),
  version: Type.Integer(),
  createdAt: isoInstant(),
  days: Type.Optional(Type.Array(RbDayDto)),
});
export const RbArrangementListResponse = Type.Array(RbArrangementDto);

/** Secrets are never read back — only the presence flags (§3.6). */
export const TradingPartnerCredentialDto = Type.Object({
  id: uuid(),
  providerEntityId: uuid(),
  serviceState: StateCode,
  channel: lit(CHANNEL),
  mcoId: Type.Union([uuid(), Type.Null()]),
  tradingPartnerId: Type.String(),
  clientId: nullableStr(),
  sftpHost: nullableStr(),
  portalUrl: nullableStr(),
  activeFrom: isoDate(),
  activeTo: Type.Union([isoDate(), Type.Null()]),
  lastSandboxTestAt: Type.Union([isoInstant(), Type.Null()]),
  lastSandboxTestResult: nullableStr(),
  version: Type.Integer(),
  hasClientSecret: Type.Boolean(),
  hasSftpKey: Type.Boolean(),
});
export const TradingPartnerCredentialListResponse = Type.Array(TradingPartnerCredentialDto);

const ArAgingBucketDto = Type.Object({
  bucket: Type.String(),
  count: Type.Integer(),
  chargesCents: cents(),
});

export const ArDashboardDto = Type.Object({
  totalOpen: Type.Integer(),
  buckets: Type.Array(ArAgingBucketDto),
  byState: Type.Array(
    Type.Object({ state: StateCode, count: Type.Integer(), chargesCents: cents() }),
  ),
});

export const ArMetricsDto = Type.Object({
  denialRate: Type.Number({ description: "0..1 fraction of terminal claims denied" }),
  openCount: Type.Integer(),
  byMco: Type.Array(
    Type.Object({ mcoId: Type.Union([uuid(), Type.Null()]), count: Type.Integer() }),
  ),
  aging: Type.Array(ArAgingBucketDto),
});

// ── small command acknowledgements ──────────────────────────────────────────────────────────────────────

export const ValidateClaimResponse = Type.Object({ validationRunId: uuid() });
export const ApplyOverrideResponse = Type.Object({ overrideId: uuid() });
export const CreateCustomRuleResponse = Type.Object({ ruleKey: Type.String() });
export const RefreshEligibilityResponse = Type.Object({
  checkId: uuid(),
  outcome: lit(ELIGIBILITY_OUTCOME),
});
export const UpsertCredentialResponse = Type.Object({ id: uuid() });
export const TestCredentialResponse = Type.Object({
  ok: Type.Boolean(),
  errorMessage: Type.Optional(Type.String()),
});
export const LoadRateScheduleResponse = Type.Object({ queued: Type.Boolean() });
