// apps/backend/src/modules/23-billing-medicare/services/claim-assembly-facts.ts
//
// The ONE place the claim-affecting facts are read from the consumed reader seams (M6 admission / election /
// certification / F2F / level of care, M40 provider + clinical participants, M23 reference data, M8 encounters,
// M18 EVV, M7 diagnoses, M38 terminology, M26 cap projection). Extracted from `claim-assembly.ts` so the
// assembly (which builds a DRAFT claim from these facts) and the re-validation path (GAP-070: the
// `validation-run` worker re-materialises the §11.A `ValidationContext` for an EXISTING claim) read them the
// same way and cannot drift apart. Behaviour of the assembly is unchanged: the block below is the former
// "walk the reader seams" step, moved verbatim (only the typed result object is new).
import {
  type BillableEncounterSnapshot,
  type Cents,
  ChcHoursError,
  type ClaimAssemblySeams,
  type DateRange,
  type FiscalYearPricing,
  type InpatientStay,
  type PerDiemRateTable,
  type SiaCalculationResult,
  type SiaSnapshot,
  type SiaVisitInput,
  type SignedEncounterSnapshot,
  type ValueCodeAreas,
  WageIndexAreaError,
  type WageIndexAreaFactors,
  addDaysIso,
  calculatePerDiemClassByFiscalYear,
  calculateSia,
  claimDischargeCodes,
  qCodeForPlaceOfService,
  siaAmountCents,
  splitAtFiscalYears,
  wageIndexFactorForLevelOfCare,
} from "@chartwarden/billing";
import { ChartWardenError } from "@chartwarden/types";

/** The CMS hospice fiscal year STARTING year for a service date (the rate year flips each Oct 1). */
export function hospiceFiscalYearStarting(serviceFrom: string): number {
  const year = Number(serviceFrom.slice(0, 4));
  const month = Number(serviceFrom.slice(5, 7));
  return month >= 10 ? year : year - 1;
}

export interface AssemblyFactsInput {
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  /**
   * The requesting actor for ordinary assembly or the worker actor for revalidation. The isolated Billing UAT
   * worker is represented by an empty user ID and may use only the exact task-local synthetic wage-index lane.
   */
  readonly actorUserId?: string;
}

export async function readAssemblyFacts(
  seams: ClaimAssemblySeams,
  orgId: string,
  input: AssemblyFactsInput,
) {
  const { providerEntityId, patientId, serviceFrom, serviceTo, actorUserId } = input;
  const range: DateRange = { from: serviceFrom, to: serviceTo };
  const admission = await seams.admission.resolveForRange(orgId, patientId, range);
  if (!admission) {
    throw new ChartWardenError(
      "PATIENT_NOT_ELECTED",
      "no hospice admission covers the service window",
      409,
    );
  }
  if (admission.deceasedDate !== null && admission.deceasedDate < serviceFrom) {
    throw new ChartWardenError(
      "PATIENT_DECEASED_BEFORE_FROM",
      "the patient died before the claim's service_from",
      409,
    );
  }

  const resolvedPeriods = [
    ...(await seams.electionPeriods.coveringRange(orgId, patientId, range)),
  ].sort((a, b) =>
    a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0,
  );
  if (resolvedPeriods.length === 0) {
    throw new ChartWardenError(
      "PATIENT_NOT_ELECTED",
      "no active election covers the service window",
      409,
    );
  }
  const certifications = await seams.certifications.forPatient(orgId, patientId, range);
  // FY2027 — the election addendum facts (42 CFR 418.24(c)); undefined when the M6 reader is not bound.
  const electionAddendum = seams.electionAddendum
    ? await seams.electionAddendum.forAdmission(orgId, admission.admissionId)
    : undefined;
  const faceToFace = await seams.faceToFace.forPatient(orgId, patientId, range);
  const resolvedLoc = await seams.levelOfCare.periodsInRange(orgId, patientId, range);
  // Wage-index value codes (61 / G8): the CBSA areas of the residence (period end) and of the facility that
  // delivered the inpatient care; undefined when the CBSA geography is unbound.
  const valueAreas = seams.cbsa
    ? await seams.cbsa.areasFor(orgId, patientId, range, inpatientStaysOf(resolvedLoc, range))
    : undefined;

  const pe = await seams.mdm.resolveProviderEntity(orgId, providerEntityId, serviceFrom);
  if (!pe) {
    throw new ChartWardenError(
      "PROVIDER_ENTITY_UNRESOLVED",
      "the provider entity could not be resolved (M40)",
      422,
    );
  }
  const fiscalYearStarting = hospiceFiscalYearStarting(serviceFrom);
  const wageIndex = await seams.referenceData.wageIndexForCcn(
    pe.ccn,
    fiscalYearStarting,
    orgId,
    actorUserId,
  );
  if (!wageIndex) {
    throw new ChartWardenError(
      "WAGE_INDEX_UNAVAILABLE",
      `no authoritative wage-index factor is available for CCN ${pe.ccn} fiscal year starting ${fiscalYearStarting} (D12); enter it (POST /api/v1/billing/wage-indexes, permission billing.wage_index.admin) and retry`,
      422,
    );
  }
  const rateScope = { orgId, providerEntityId, serviceFrom };
  const rateTable = await seams.referenceData.perDiemRateTable(
    pe.macJurisdiction,
    fiscalYearStarting,
    rateScope,
  );
  const seqPolicy = await seams.referenceData.activeSequestrationPolicy(
    orgId,
    providerEntityId,
    serviceFrom,
  );
  if (!seqPolicy) {
    throw new ChartWardenError(
      "SEQUESTRATION_POLICY_UNAVAILABLE",
      `no sequestration policy covers service date ${serviceFrom} for provider entity ${providerEntityId} (D11); enter the Medicare sequestration schedule for that period (POST /api/v1/billing/sequestration-policies, permission billing.sequestration_policy.edit) and retry`,
      422,
    );
  }

  // Each fiscal year the claim touches is priced with its OWN rate table, provider wage index and area indexes (the
  // rates change on Oct 1); the first year reuses what was just read.
  const fiscalYearPricing = await readFiscalYearPricing(seams, {
    orgId,
    actorUserId,
    providerEntityId,
    patientId,
    macJurisdiction: pe.macJurisdiction,
    ccn: pe.ccn,
    range,
    resolvedLoc,
    first: { rateTable, wageIndex },
    claimAreas: valueAreas,
  });

  const billableEncounters = await seams.billableEncounters.forRange(
    orgId,
    providerEntityId,
    patientId,
    range,
  );
  const billableIds = billableEncounters
    .filter((e) => e.billability === "billable") // D10: awaiting_cosignature excluded entirely
    .map((e) => e.encounterId);
  const evvBrackets = await seams.evvCompliance.bracketsForEncounters(orgId, billableIds);
  const mdmResolution = await seams.mdm.resolveClinicalParticipants(
    orgId,
    patientId,
    serviceFrom,
    range,
  );
  // F-209 (#251) — the claim's real diagnosis sequence (M7), read BEFORE terminology so M38 can resolve
  // `icd10Billable` for exactly these codes. Persisted on the claim as `diagnosis_snapshot` (migration 1068) and
  // re-derived with the physician NPIs on every re-validation until the claim is submitted.
  const diagnosisRead = await seams.diagnoses.forRange(orgId, patientId, range);
  const icd10Sequence = diagnosisRead.sequence;
  const terminology = await seams.terminology.resolveForClaim(
    orgId,
    serviceFrom,
    icd10Sequence.map((d) => d.code),
  );
  // Line pointer policy (documented, deliberately simple): every line points at the TERMINAL diagnosis
  // position(s) only. Hospice per-diem lines all bill the terminal illness; a related/unrelated
  // condition is claim-level context, never a line-level pointer. No terminal ⇒ no pointer (the
  // `icd10_sequencing` rule reports the missing principal).
  const icdPointerPositions = icd10Sequence
    .filter((d) => d.relationship === "terminal")
    .map((d) => d.position);
  // M26 §11.A cap projection (D8). Cap year is the federal FY (Oct–Sep): a service date in Oct–Dec
  // belongs to the NEXT FY. The provider degrades to status:"unavailable" when M26 is unbound or has no
  // projection — the cap rules then warn-skip; a bound projection makes them live (warn-or-block, D8).
  const capServiceYear = Number(serviceFrom.slice(0, 4));
  const capServiceMonth = Number(serviceFrom.slice(5, 7));
  const capYear = capServiceMonth >= 10 ? capServiceYear + 1 : capServiceYear;
  const [capOrg, capPatient] = await Promise.all([
    seams.capProjection.projectionForOrg(orgId, providerEntityId, capYear),
    seams.capProjection.projectionForPatient(orgId, patientId, capYear),
  ]);
  const capProjectionBound = capOrg.status === "ok" && capPatient.status === "ok";
  const capProjectionCtx = capProjectionBound
    ? {
        patientWithinCap: capPatient.withinCap ?? true,
        orgPctOfCap: capOrg.pctOfCap ?? 0,
        ipuWithinCap: capOrg.ipuWithinCap ?? true,
      }
    : null;

  // The SIA reads `billableEncounters` (which carry modality, billability and documented time), not the separate
  // signed-encounter feed it used to; `signedEncounters` stays on the facts only because the validation context type
  // still carries it. Deprecated: nothing reads it, so it is no longer queried.
  const signedEncounters: readonly SignedEncounterSnapshot[] = [];
  return {
    actorUserId,
    admission,
    resolvedPeriods,
    certifications,
    electionAddendum,
    valueAreas,
    faceToFace,
    resolvedLoc,
    pe,
    fiscalYearStarting,
    wageIndex,
    rateScope,
    rateTable,
    fiscalYearPricing,
    seqPolicy,
    billableEncounters,
    evvBrackets,
    mdmResolution,
    diagnosisRead,
    icd10Sequence,
    terminology,
    icdPointerPositions,
    capProjectionBound,
    capProjectionCtx,
    signedEncounters,
  };
}

export type AssemblyFacts = Awaited<ReturnType<typeof readAssemblyFacts>>;

const INPATIENT_LEVELS_OF_CARE: ReadonlySet<string> = new Set([
  "general_inpatient_care",
  "inpatient_respite_care",
]);

/** The claim's inpatient (GIP / inpatient respite) level-of-care periods, clipped to `within`. */
function inpatientStaysOf(
  resolvedLoc: readonly {
    levelOfCarePeriodId: string;
    levelOfCare: string;
    from: string;
    to: string;
  }[],
  within: DateRange,
): InpatientStay[] {
  return resolvedLoc
    .filter((p) => INPATIENT_LEVELS_OF_CARE.has(p.levelOfCare))
    .map((p) => ({
      levelOfCarePeriodId: p.levelOfCarePeriodId,
      from: p.from > within.from ? p.from : within.from,
      to: p.to < within.to ? p.to : within.to,
    }))
    .filter((r) => r.from <= r.to);
}

interface PricingReadInput {
  readonly orgId: string;
  readonly actorUserId?: string;
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly macJurisdiction: Parameters<ClaimAssemblySeams["referenceData"]["perDiemRateTable"]>[0];
  readonly ccn: string;
  readonly range: DateRange;
  readonly resolvedLoc: readonly {
    levelOfCarePeriodId: string;
    levelOfCare: string;
    from: string;
    to: string;
  }[];
  /** The rate table and provider wage index already read for the claim's first fiscal year. */
  readonly first: {
    readonly rateTable: PerDiemRateTable;
    readonly wageIndex: { readonly factorDecimal: string };
  };
  /** The period-end areas (value codes 61 / G8); reused as the pricing areas when the claim is one fiscal year. */
  readonly claimAreas: ValueCodeAreas | undefined;
}

/** The claim's resolved areas re-indexed for one fiscal year (same codes; that year's published index, or none). */
async function indexedForFiscalYear(
  cbsa: NonNullable<ClaimAssemblySeams["cbsa"]>,
  areas: ValueCodeAreas,
  fiscalYearStarting: number,
): Promise<ValueCodeAreas> {
  const reindex = async (a: ValueCodeAreas["residence"]): Promise<ValueCodeAreas["residence"]> =>
    a?.status === "resolved"
      ? { ...a, wageIndex: await cbsa.wageIndexForArea(a.cbsaCode, fiscalYearStarting) }
      : a;
  return { residence: await reindex(areas.residence), facility: await reindex(areas.facility) };
}

/** Rate table + wage indexes for every fiscal year in the claim range (one entry unless it crosses Oct 1). */
async function readFiscalYearPricing(
  seams: ClaimAssemblySeams,
  input: PricingReadInput,
): Promise<ReadonlyMap<number, FiscalYearPricing>> {
  const parts = splitAtFiscalYears(input.range.from, input.range.to);
  const out = new Map<number, FiscalYearPricing>();
  for (const [index, part] of parts.entries()) {
    const rateTable =
      index === 0
        ? input.first.rateTable
        : await seams.referenceData.perDiemRateTable(
            input.macJurisdiction,
            part.fiscalYearStarting,
            {
              orgId: input.orgId,
              providerEntityId: input.providerEntityId,
              serviceFrom: part.from,
            },
          );
    const wageIndex =
      index === 0
        ? input.first.wageIndex
        : await seams.referenceData.wageIndexForCcn(
            input.ccn,
            part.fiscalYearStarting,
            input.orgId,
            input.actorUserId,
          );
    if (!wageIndex) {
      throw new ChartWardenError(
        "WAGE_INDEX_UNAVAILABLE",
        `no authoritative wage-index factor is available for CCN ${input.ccn} fiscal year starting ${part.fiscalYearStarting} (D12); the claim crosses Oct 1 and each fiscal year is priced with its own index. Enter it (POST /api/v1/billing/wage-indexes, permission billing.wage_index.admin) and retry`,
        422,
      );
    }
    // The Pricer wage-adjusts with the CBSA the claim REPORTS (value codes 61 / G8: end of the billing period, the
    // latest inpatient facility), so every fiscal-year part keeps those codes and takes ITS year's index for them.
    const areas =
      parts.length === 1 || !input.claimAreas || !seams.cbsa
        ? input.claimAreas
        : await indexedForFiscalYear(seams.cbsa, input.claimAreas, part.fiscalYearStarting);
    out.set(part.fiscalYearStarting, {
      fiscalYearStarting: part.fiscalYearStarting,
      rateTable,
      wageIndexFactorDecimal: wageIndex.factorDecimal,
      ...(areas ? { wageIndexAreaFactors: wageIndexAreaFactorsOf(areas) } : {}),
    });
  }
  return out;
}

/** The area wage indexes the resolved value-code areas publish; `null` where an area did not resolve. */
function wageIndexAreaFactorsOf(areas: ValueCodeAreas): WageIndexAreaFactors {
  const indexOf = (a: ValueCodeAreas["residence"]) =>
    a?.status === "resolved" ? a.wageIndex : null;
  return { residence: indexOf(areas.residence), facility: indexOf(areas.facility) };
}

/**
 * D7 — the HIPPS per-diem derivation over the resolved level-of-care periods + rate table. Shared by the
 * assembly (which builds the claim lines from it) and the re-validation path (which compares the persisted
 * lines against a fresh derivation, so a changed LOC/rate/wage-index surfaces as a failing rule).
 */
export function computeClaimPerDiemClass(
  facts: AssemblyFacts,
  window: { readonly serviceFrom: string; readonly serviceTo: string },
  /** Two-tier RHC — the prior hospice days the stay continues (ours + other hospices', `rhc-carry-over.ts`);
   *  absent ⇒ M6's own-stays count. */
  rhcPriorDays?: number,
): ReturnType<typeof calculatePerDiemClassByFiscalYear> {
  const { admission, resolvedLoc, pe, fiscalYearPricing } = facts;
  try {
    return calculatePerDiemClassByFiscalYear(
      {
        claimServiceFrom: window.serviceFrom,
        claimServiceTo: window.serviceTo,
        hospiceAdmissionDate: admission.hospiceAdmissionDate,
        // Two-tier RHC - a readmission within 60 days continues the prior stays' day count.
        priorHospiceDays: rhcPriorDays ?? admission.rhcPriorHospiceDays ?? 0,
        levelOfCarePeriods: resolvedLoc.map((p) => ({
          levelOfCare: p.levelOfCare,
          from: p.from,
          to: p.to,
          chcDocumentedHours: p.chcDocumentedHours,
        })),
        wageIndexCcn: pe.ccn,
      },
      // Each day is priced with its own fiscal year's rates and wage indexes, using the CBSAs the claim reports (home
      // care by the residence CBSA, inpatient care by the facility CBSA - Pub. 100-04 ch. 11 s30.3; see `wage-index-area.ts`).
      (fiscalYearStarting) => {
        const pricing = fiscalYearPricing.get(fiscalYearStarting);
        if (!pricing) {
          throw new ChartWardenError(
            "FISCAL_YEAR_PRICING_UNAVAILABLE",
            `no rates were read for the fiscal year starting ${fiscalYearStarting}`,
            422,
          );
        }
        return pricing;
      },
    );
  } catch (err) {
    if (err instanceof WageIndexAreaError) {
      const where = err.source === "residence" ? "patient residence" : "inpatient facility";
      throw new ChartWardenError(
        "WAGE_INDEX_AREA_UNRESOLVED",
        `${err.message}; correct the ${where} address (ZIP code) and retry`,
        422,
      );
    }
    // F-211 — CHC is paid hourly; an undocumented / sub-8h / >24h / non-quarter-hour CHC day cannot be priced.
    if (err instanceof ChcHoursError) {
      throw new ChartWardenError("CHC_HOURS_UNPRICEABLE", err.message, 422);
    }
    throw err;
  }
}

/** UB-04 patient status codes that mean the patient died (home, facility, unknown place). */
const DEATH_STATUS_CODES: ReadonlySet<string> = new Set(["40", "41", "42"]);
const ROUTINE_HOME_CARE = "routine_home_care";

/** What `computeClaimSia` needs to know about the claim it prices the add-on for. */
export interface ClaimSiaClaim {
  readonly orgId: string;
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
}

/**
 * Medicare adjusts the PRIOR month's claim when the last 7 days of life straddle a month boundary (hospices bill
 * calendar months; the add-on is priced from each visit line on the claim for its own date). Nothing special is
 * submitted for it: this advisory tells billing the money moves on a claim that is not the one being assembled.
 */
export interface PriorClaimAdvisory {
  readonly from: string;
  readonly to: string;
  readonly units: number;
  /**
   * What those units are worth at the death year's CHC rate. `null` = NOT PRICED (the rate or wage index for that
   * year is unavailable): an advisory is informational and must never block the claim it rides on, and it is never
   * shown as a fabricated `0`. Zero units price to an exact `0`.
   */
  readonly cents: Cents | null;
}

export interface ClaimSia {
  readonly result: SiaCalculationResult;
  /** The rate the add-on was priced with; `null` when nothing was payable so no rate was resolved. */
  readonly pricing: {
    readonly chcHourlyRateCents: Cents;
    readonly fiscalYear: number;
    readonly wageIndexFactor: string;
  } | null;
  readonly priorClaimAdvisory: PriorClaimAdvisory | null;
}

const siaVisitOf = (e: BillableEncounterSnapshot): SiaVisitInput => ({
  encounterId: e.encounterId,
  serviceDate: e.serviceDate,
  discipline: e.discipline ?? "",
  encounterType: e.encounterType ?? null,
  billability: e.billability,
  durationMinutes: e.durationMinutes ?? null,
  modality: e.modality ?? null,
  modalityConfirmed: e.modalityConfirmed ?? false,
  timeSource: e.timeSource ?? null,
});

const rhcSpansOf = (periods: AssemblyFacts["resolvedLoc"]) =>
  periods
    .filter((p) => p.levelOfCare === ROUTINE_HOME_CARE)
    .map((p) => ({ from: p.from, to: p.to }));

/**
 * The part of the SIA window that sits in the previous calendar month, evaluated the same way; `null` when the whole
 * window is on this claim or no RN/MSW visit sat in the earlier part.
 */
async function priorClaimUnits(
  seams: ClaimAssemblySeams,
  claim: ClaimSiaClaim,
  deathDate: string,
): Promise<{ from: string; to: string; units: number } | null> {
  const windowFrom = addDaysIso(deathDate, -6);
  if (windowFrom >= claim.serviceFrom) return null;
  const range: DateRange = { from: windowFrom, to: addDaysIso(claim.serviceFrom, -1) };
  const [encounters, loc] = await Promise.all([
    seams.billableEncounters.forRange(claim.orgId, claim.providerEntityId, claim.patientId, range),
    seams.levelOfCare.periodsInRange(claim.orgId, claim.patientId, range),
  ]);
  const prior = calculateSia({
    deceasedDate: deathDate,
    visits: encounters.map(siaVisitOf),
    rhcPeriods: rhcSpansOf(loc),
    claimWindow: range,
    chcHourlyRateCents: 0,
  });
  return prior.hasCandidateVisits ? { ...range, units: prior.paidUnits } : null;
}

/**
 * D6 — the SIA add-on for the claim that ends in the patient's death (`null` when none applies: not a death claim, or
 * no RN/MSW visit in the window to explain). Evaluated by the shared units engine over M8's billable encounters, on
 * routine-home-care days only and clamped to THIS claim's service dates; a snapshot with zero payable units is still
 * returned (with the per-visit reasons) so billing can see why an add-on is missing. The CHC rate and wage index are
 * resolved only when something is payable, so a claim with nothing to pay can never fail on them.
 */
export async function computeClaimSia(
  seams: ClaimAssemblySeams,
  facts: AssemblyFacts,
  claim: ClaimSiaClaim,
): Promise<ClaimSia | null> {
  const deathDate = facts.admission.deceasedDate;
  if (deathDate === null || deathDate > claim.serviceTo) return null;
  // The same derivation the validation context and the assembly use (claim-discharge): only the claim that ENDS the stay
  // in a death carries status 40/41/42, so an interim claim (or one with an unresolved place of death) has no SIA.
  const { codes } = claimDischargeCodes(facts.admission, facts.resolvedPeriods, claim.serviceTo);
  if (!DEATH_STATUS_CODES.has(codes.patientStatus ?? "")) return null;
  // A visit at a hospice's own inpatient facility (Q5006) is reported weekly, not as visit lines (visit-lines.ts), so the
  // claim carries no line the MAC could price the add-on from: forecasting one would promise money nothing backs. The
  // Q-code is derived from the M40 place of service exactly as assembly and the validation context derive it.
  if (qCodeForPlaceOfService(facts.mdmResolution.placeOfService) === "Q5006") return null;

  const input = {
    deceasedDate: deathDate,
    visits: facts.billableEncounters.map(siaVisitOf),
    rhcPeriods: rhcSpansOf(facts.resolvedLoc),
    claimWindow: { from: claim.serviceFrom, to: claim.serviceTo },
  };
  const unpriced = calculateSia({ ...input, chcHourlyRateCents: 0 });
  const prior = await priorClaimUnits(seams, claim, deathDate);
  if (!unpriced.hasCandidateVisits && prior === null) return null;

  // THIS claim's payment depends on the rate, so a payable add-on fails closed (typed 422) when it cannot be priced.
  if (unpriced.present) {
    const pricing = await resolveSiaPricing(seams, facts, deathDate);
    return {
      result: calculateSia({ ...input, chcHourlyRateCents: pricing.chcHourlyRateCents }),
      pricing,
      priorClaimAdvisory: advisoryOf(prior, pricing),
    };
  }
  // A claim that pays nothing itself (only the prior month's claim earns units) is never blocked by an advisory: it is
  // priced best-effort and `cents` stays null when the death year's inputs are unavailable.
  const advisoryPricing =
    (prior?.units ?? 0) > 0 ? await resolveSiaPricingForAdvisory(seams, facts, deathDate) : null;
  return {
    result: unpriced,
    pricing: null,
    priorClaimAdvisory: advisoryOf(prior, advisoryPricing),
  };
}

function advisoryOf(
  prior: { from: string; to: string; units: number } | null,
  pricing: { chcHourlyRateCents: Cents } | null,
): PriorClaimAdvisory | null {
  if (prior === null) return null;
  const cents =
    pricing !== null
      ? siaAmountCents(prior.units, pricing.chcHourlyRateCents)
      : prior.units === 0
        ? 0 // zero units are worth exactly zero: not a guess
        : null; // units without a rate: not priced
  return { from: prior.from, to: prior.to, units: prior.units, cents };
}

/** The advisory's rate: any typed refusal (rate table / wage index missing for the death year) is "not priced". */
async function resolveSiaPricingForAdvisory(
  seams: ClaimAssemblySeams,
  facts: AssemblyFacts,
  deathDate: string,
) {
  try {
    return await resolveSiaPricing(seams, facts, deathDate);
  } catch (err) {
    if (err instanceof ChartWardenError) return null;
    throw err;
  }
}

async function resolveSiaPricing(
  seams: ClaimAssemblySeams,
  facts: AssemblyFacts,
  deathDate: string,
) {
  const { siaFiscalYear, siaWageIndex, siaScope } = await siaPricing(
    seams,
    facts,
    deathDate,
    facts.actorUserId,
  );
  const chcHourlyRateCents = await seams.referenceData.chcHourlyRateCents(
    siaFiscalYear,
    siaWageIndex,
    siaScope,
  );
  // A rate that is not a positive whole number of cents is a missing rate in disguise (a zero would price the add-on at
  // $0 and still pass the amount check): fail closed rather than store a payable add-on worth nothing.
  if (!Number.isInteger(chcHourlyRateCents) || chcHourlyRateCents <= 0) {
    throw new ChartWardenError(
      "CHC_HOURLY_RATE_INVALID",
      `the CHC hourly rate resolved for fiscal year ${siaFiscalYear} is not a positive amount; the SIA add-on is priced with it. Correct the hospice rate table's CHC hourly rate and the wage index (POST /api/v1/billing/rate-tables/:id/supersede) and retry`,
      422,
    );
  }
  return { chcHourlyRateCents, fiscalYear: siaFiscalYear, wageIndexFactor: siaWageIndex };
}

/**
 * The SIA as the §11.A validation rules see it: `null` unless something is payable. `doubleCounted` is `false` by
 * construction (one snapshot per claim, and the claim-duplicate rules own cross-claim duplication); a sibling-claim
 * read would be the upgrade if a real double-count path ever appears.
 */
export function siaSnapshotOf(sia: ClaimSia | null): SiaSnapshot | null {
  if (sia === null || !sia.result.present || sia.pricing === null) return null;
  const { evaluation } = sia.result;
  if (evaluation.window === null) return null; // unreachable when present (there is a date of death)
  return {
    present: true,
    qualifyingVisitCount: sia.result.qualifyingVisits.length,
    paidUnits: sia.result.paidUnits,
    chcHourlyRateCents: sia.pricing.chcHourlyRateCents,
    window: evaluation.window,
    days: evaluation.days.map((d) => ({ date: d.date, paidUnits: d.paidUnits })),
    amountCents: sia.result.siaAddOnCents,
    doubleCounted: false,
  };
}

/**
 * What the SIA is priced with. The SIA is paid at the CHC hourly rate of the fiscal year the PATIENT DIED in (the SIA
 * window ends on the death date), wage-adjusted on the same basis as the claim's continuous-home-care days: that
 * year's index for the claim's reported residence CBSA where the claim is priced by area, else the provider's index.
 * The death can fall in a fiscal year the claim does not touch (a claim ending Sep 30, a death on Oct 1), so that
 * year's inputs are read on demand; if they are unavailable this FAILS CLOSED (typed 422) - there is no fallback to
 * the claim's first year or the provider's index.
 */
async function siaPricing(
  seams: ClaimAssemblySeams,
  facts: AssemblyFacts,
  deceasedDate: string,
  actorUserId?: string,
): Promise<{
  siaFiscalYear: number;
  siaWageIndex: string;
  siaScope: AssemblyFacts["rateScope"];
}> {
  const { fiscalYearStarting, rateScope, pe, valueAreas } = facts;
  const deathFiscalYear = hospiceFiscalYearStarting(deceasedDate);
  let pricing:
    | Pick<FiscalYearPricing, "wageIndexFactorDecimal" | "wageIndexAreaFactors">
    | undefined = facts.fiscalYearPricing.get(deathFiscalYear);
  if (!pricing) {
    const providerIndex = await seams.referenceData.wageIndexForCcn(
      pe.ccn,
      deathFiscalYear,
      rateScope.orgId,
      actorUserId,
    );
    if (!providerIndex) {
      throw new ChartWardenError(
        "WAGE_INDEX_UNAVAILABLE",
        `no authoritative wage-index factor is available for CCN ${pe.ccn} fiscal year starting ${deathFiscalYear} (D12), the year of the death; the SIA add-on is priced with it. Enter it (POST /api/v1/billing/wage-indexes, permission billing.wage_index.admin) and retry`,
        422,
      );
    }
    const areas =
      valueAreas && seams.cbsa
        ? await indexedForFiscalYear(seams.cbsa, valueAreas, deathFiscalYear)
        : valueAreas;
    pricing = {
      wageIndexFactorDecimal: providerIndex.factorDecimal,
      ...(areas ? { wageIndexAreaFactors: wageIndexAreaFactorsOf(areas) } : {}),
    };
  }
  let siaWageIndex: string;
  try {
    siaWageIndex = wageIndexFactorForLevelOfCare(
      "continuous_home_care",
      pricing.wageIndexFactorDecimal,
      pricing.wageIndexAreaFactors,
    );
  } catch (err) {
    if (err instanceof WageIndexAreaError) {
      throw new ChartWardenError(
        "WAGE_INDEX_AREA_UNRESOLVED",
        `${err.message}; the SIA add-on is priced as continuous home care. Correct the patient residence address (ZIP code) and retry`,
        422,
      );
    }
    throw err;
  }
  // The rate table is the version effective on the date priced: the claim's first day, or the death date when it
  // falls in a different fiscal year than the claim's first.
  const siaScope =
    deathFiscalYear === fiscalYearStarting
      ? rateScope
      : { ...rateScope, serviceFrom: deceasedDate };
  return { siaFiscalYear: deathFiscalYear, siaWageIndex, siaScope };
}
