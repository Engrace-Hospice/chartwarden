// @chartwarden/billing · claim-assembly-seams — the injected reader-port SHAPES of the claim assembly
// (M5/M6/M7/M8/M18/M26/M38/M40 + platform reference data). Payer-neutral: the Medicare (M23) assembly and the
// commercial (M41) lane read claim facts through the same ports, so one bound adapter serves both.
import type { ValueCodeAreas } from "./cbsa";
import type { IsoDate, LevelOfCare } from "./contracts";
import type { Cents } from "./domain/money";
import type { PerDiemRateTable } from "./per-diem-class/calculator";
import type { BillingDb, ClaimRecord } from "./repositories";
import type { BillingRuleRegistry } from "./rules/_registry";
import type {
  BillableEncounterSnapshot,
  CertificationSnapshot,
  ElectionAddendumSnapshot,
  ElectionPeriodSnapshot,
  EvvBracketSnapshot,
  FaceToFaceSnapshot,
  Icd10Pointer,
  LevelOfCarePeriodSnapshot,
  MdmResolution,
  SignedEncounterSnapshot,
  TerminologyResolution,
} from "./rules/types";
import type { CapProjectionProvider } from "./seams";
import type { VisitChargeVersion } from "./visit-charges";

/** The MAC jurisdiction alphabet (the frozen `mac_jurisdiction` enum), derived — never re-listed. */
type MacJurisdiction = ClaimRecord["macJurisdiction"];

// ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Injected ports — the SHAPE of seam injection. Each return value reuses a `@chartwarden/billing` aggregate
// snapshot type so the service and the §11.A rule context speak one vocabulary. The composition root binds
// the live M5/M6/M8/M18/M38/M40 readers + the platform reference-data + the transactional-outbox ports.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** An inclusive ISO calendar-date window. */
export interface DateRange {
  readonly from: IsoDate;
  readonly to: IsoDate;
}

/** M5 — the patient-payer / coordination-of-benefits resolution for the Medicare-primary gate (D15). */
export interface MedicarePrimaryResolution {
  /** The `patient_payer` snapshot id stamped onto the claim (NEVER the MBI). */
  readonly patientPayerId: string;
  /** True iff Medicare FFS Part A is the PRIMARY payer across the window (D15 assembly gate). */
  readonly medicarePrimary: boolean;
  /**
   * True when Medicare is NOT primary but a Medicare Advantage coverage ranks ahead of (or stands in for) the missing
   * Original Medicare row (#772). Hospice for such a patient is an Original Medicare claim to the MAC (42 CFR 422.320(c)),
   * so the refusal says how to record the coverage instead of the generic "Medicare is not primary".
   */
  readonly medicareAdvantageEnrollee?: boolean;
}

export interface PatientPayerReader {
  medicarePrimaryForRange(
    orgId: string,
    patientId: string,
    range: DateRange,
  ): Promise<MedicarePrimaryResolution | null>;
  medicarePrimaryForRangeInTransaction(
    transaction: unknown,
    orgId: string,
    patientId: string,
    range: DateRange,
  ): Promise<MedicarePrimaryResolution | null>;
}

/** M6 — the admission anchor facts the assembly + the HIPPS day-of-stay bucket + the TOB derivation need. */
export interface AdmissionContext {
  readonly admissionId: string;
  /** The hospice election/admission date — day 1 of THIS stay in the ADR-0001 RHC day-60 tier count (D7). */
  readonly hospiceAdmissionDate: IsoDate;
  /** M6 `admission.admission_type_code` / `admission_source_code` (UB-04 FL 14 / FL 15, NUBC strings); null/absent = not recorded. */
  readonly admissionTypeCode?: string | null;
  readonly admissionSourceCode?: string | null;
  /** The provider entity the admission belongs to (`null`/absent = not recorded). M41 binds the patient to the billed entity with it. */
  readonly providerEntityId?: string | null;
  /** Earlier stays' hospice days carried into the RHC day count (readmission within 60 days); absent = 0. */
  readonly rhcPriorHospiceDays?: number;
  /** M6's earlier stays with us (the facts behind `rhcPriorHospiceDays`), merged with the HETS cross-hospice
   *  history by `computeRhcCarryOver`. Absent (older readers / fakes) ⇒ `rhcPriorHospiceDays` is used as is. */
  readonly rhcPriorStays?: readonly {
    readonly admissionId: string;
    readonly startedOn: IsoDate | null;
    readonly endedOn: IsoDate | null;
    readonly otherHospice?: { readonly npi: string | null };
  }[];
  /** The COMPLETED `discharge_event` only (a voided or pending-cosign row is not a discharge). */
  readonly dischargeDate: IsoDate | null;
  readonly dischargeReason: string | null;
  /** M5/M6 date of death (drives SIA + the PATIENT_DECEASED_BEFORE_FROM gate); `null` ⇒ alive. */
  readonly deceasedDate: IsoDate | null;
  /** M6 `discharge_event.place_of_death` (`home` / `facility` / `unknown`); claim patient status 40/41/42. */
  readonly placeOfDeath: string | null;
  /** The completed `discharge_event.id` (addresses the record a blocked claim needs completed). Optional so
   *  older fakes/fixtures stay valid; absent ⇒ unknown. */
  readonly dischargeEventId?: string | null;
  /** M6 transfer-OUT (no `discharge_event` row); `receivingCareSetting` drives claim patient status 50/51. */
  readonly transferOut: {
    readonly transferEventId?: string;
    readonly effectiveDate: IsoDate;
    readonly receivingCareSetting: string | null;
  } | null;
}

export interface AdmissionContextReader {
  resolveForRange(
    orgId: string,
    patientId: string,
    range: DateRange,
  ): Promise<AdmissionContext | null>;
}

/** M6 — an election period covering the window, carrying its id (the claim's election-scope columns). */
export interface ResolvedElectionPeriod extends ElectionPeriodSnapshot {
  readonly electionPeriodId: string;
}

export interface ElectionPeriodReader {
  coveringRange(
    orgId: string,
    patientId: string,
    range: DateRange,
  ): Promise<readonly ResolvedElectionPeriod[]>;
}

/** M6 — certification (CTI) facts per election period. */
export interface CertificationReader {
  forPatient(
    orgId: string,
    patientId: string,
    range: DateRange,
  ): Promise<readonly CertificationSnapshot[]>;
}

/** M6 — face-to-face attestation facts (required for periods ≥ 3). */
export interface FaceToFaceReader {
  forPatient(
    orgId: string,
    patientId: string,
    range: DateRange,
  ): Promise<readonly FaceToFaceSnapshot[]>;
}

/** M6 — a level-of-care period within the window, carrying its id (the claim_line's `level_of_care_period_id`). */
export interface ResolvedLevelOfCarePeriod extends LevelOfCarePeriodSnapshot {
  readonly levelOfCarePeriodId: string;
}

export interface LevelOfCareReader {
  periodsInRange(
    orgId: string,
    patientId: string,
    range: DateRange,
  ): Promise<readonly ResolvedLevelOfCarePeriod[]>;
}

/** M8 — billable-encounter resolution (D10). `awaiting_cosignature` visits are surfaced but EXCLUDED from lines. */
export interface BillableEncounterReader {
  forRange(
    orgId: string,
    providerEntityId: string,
    patientId: string,
    range: DateRange,
  ): Promise<readonly BillableEncounterSnapshot[]>;
}

/** M8 — signed encounters in the last-7-days-of-life window (drives the SIA add-on). */
export interface SignedEncountersReader {
  inWindow(
    orgId: string,
    patientId: string,
    window: DateRange,
  ): Promise<readonly SignedEncounterSnapshot[]>;
}

/** M18 — EVV bracket state per backing encounter (D9). */
export interface EvvComplianceReader {
  bracketsForEncounters(
    orgId: string,
    encounterIds: readonly string[],
  ): Promise<readonly EvvBracketSnapshot[]>;
}

/** M40 — the provider-entity directory entry (CCN + MAC jurisdiction + CBSA) for the control-number + rates. */
export interface ProviderEntityDirectoryEntry {
  /** 6-char CMS Certification Number — the deterministic control-number anchor (D4). */
  readonly ccn: string;
  readonly macJurisdiction: MacJurisdiction;
  readonly cbsaCode: string | null;
}

/** M40 — master-data resolution: the provider-entity directory + the clinical participants (physicians/POS). */
export interface MdmEntityProvider {
  resolveProviderEntity(
    orgId: string,
    providerEntityId: string,
    effectiveDate: IsoDate,
  ): Promise<ProviderEntityDirectoryEntry | null>;
  resolveClinicalParticipants(
    orgId: string,
    patientId: string,
    asOf: IsoDate,
    /** F-213 — the claim's whole service range, so `placeOfService` can be resolved over the range
     *  rather than at `asOf` alone (a range can span a move). Absent = `[asOf, asOf]`. */
    range?: DateRange,
  ): Promise<MdmResolution>;
}

/**
 * M7 — the claim's ICD-10 diagnosis sequence over the service window (F-209, #251): position 1..12, code,
 * relationship. Code + relationship only (no free-text description). Empty when the patient has no active,
 * coded problem in the window — the `icd10_sequencing` rule then fails honestly ("no ICD-10 diagnosis sequence").
 *
 * F-214 (#251) — the owning module (M7) has ALREADY applied the 42 CFR Part 2 consent gate: a `sud_related`
 * diagnosis with no valid release on file is absent from `sequence` (positions re-ranked contiguously) and
 * reported only as a NON-PHI summary — a count + whether the principal was among them, never a code.
 */
export interface DiagnosisSequenceResult {
  readonly sequence: readonly Icd10Pointer[];
  readonly withheldForConsentCount: number;
  readonly terminalWithheldForConsent: boolean;
}
export interface DiagnosisSequenceReader {
  forRange(orgId: string, patientId: string, range: DateRange): Promise<DiagnosisSequenceResult>;
}

/**
 * M38 — terminology resolution (value-set membership + ICD billability) as-of `claim.service_from`.
 * `icd10Codes` (F-209) are the claim's diagnosis codes; `icd10Billable` is resolved for exactly these.
 */
export interface TerminologyProvider {
  resolveForClaim(
    orgId: string,
    asOfDate: IsoDate,
    icd10Codes?: readonly string[],
  ): Promise<TerminologyResolution>;
}

/** Platform reference-data resolution (the CMS rate file, wage index, sequestration schedule). */
export interface WageIndexResolution {
  /** The wage-index factor as a decimal STRING (e.g. `"0.9234"`) — never a float (D12). */
  readonly factorDecimal: string;
  readonly cbsaCode: string | null;
}

export interface SequestrationPolicyResolution {
  /** The `sequestration_policy` row id snapshotted onto the claim. */
  readonly sequestrationPolicyId: string;
  /** Decimal STRING (e.g. `"2.00"`) — never a float (D11). */
  readonly percentage: string;
  readonly effectiveFrom: IsoDate;
  readonly effectiveTo: IsoDate | null;
}

/**
 * F-210 — who/when the TENANT-ENTERED rate table is read for: the rate table is org + provider-entity scoped and
 * effective-dated, so the reader needs more than the (MAC, fiscal year) the CMS-file design assumed.
 */
export interface RateLookupScope {
  readonly orgId: string;
  readonly providerEntityId: string;
  /** The claim's service-from date; the rate version whose effective window covers it is the one priced from. */
  readonly serviceFrom: IsoDate;
}

export interface BillingReferenceDataReader {
  /**
   * The per-diem base rate table (PRE-wage-index) in effect on `scope.serviceFrom`, TENANT-ENTERED (F-210). Throws the
   * typed `RATE_TABLE_MISSING` (422) when no table covers the date — never a guess and never `SEAM_UNBOUND`.
   */
  perDiemRateTable(
    macJurisdiction: MacJurisdiction,
    fiscalYearStarting: number,
    scope: RateLookupScope,
  ): Promise<PerDiemRateTable>;
  /** The wage-index-ADJUSTED CHC hourly rate (whole cents) the SIA add-on is priced at (same `RATE_TABLE_MISSING`). */
  chcHourlyRateCents(
    fiscalYearStarting: number,
    wageIndexFactorDecimal: string,
    scope: RateLookupScope,
  ): Promise<Cents>;
  /**
   * The CMS hospice wage index for a CCN + fiscal year, or `null` (the caller fails closed `WAGE_INDEX_UNAVAILABLE`).
   * F-211: `orgId` lets the reader prefer the TENANT-ENTERED value (`tenant_wage_index`) over a platform AUTHORITATIVE
   * `wage_index_factor` row; a non-authoritative placeholder row never qualifies.
   */
  wageIndexForCcn(
    ccn: string,
    fiscalYearStarting: number,
    orgId: string,
    /** Optional request actor. Omitted by background readers, which must not consume local-only fixtures. */
    userId?: string,
  ): Promise<WageIndexResolution | null>;
  activeSequestrationPolicy(
    orgId: string,
    providerEntityId: string,
    serviceFrom: IsoDate,
  ): Promise<SequestrationPolicyResolution | null>;
  /**
   * The LIVE tenant-entered visit-charge schedule versions (a charge per 15-minute unit per discipline) whose windows
   * intersect the claim's service range — a claim can span a schedule change. Empty when none is entered; claim
   * assembly then FAILS CLOSED (`VISIT_CHARGE_MISSING`) if the claim bills a visit, never defaulting a charge.
   */
  visitChargeVersions(
    orgId: string,
    providerEntityId: string,
    range: DateRange,
  ): Promise<readonly VisitChargeVersion[]>;
}

/** §4.10 transactional outbox — the emit commits in the SAME transaction as the assembly mutation (D2). */
export interface AssemblyOutboxPort {
  publish(
    tx: BillingDb,
    event: {
      readonly eventName: string;
      readonly payload: Record<string, unknown>;
      readonly organizationId: string;
      readonly aggregateKind: string;
      readonly aggregateId: string;
    },
  ): Promise<void>;
}

/**
 * FY2027 — M6's election statement addendum facts for one admission (42 CFR 418.24(c)), feeding the
 * `election_addendum_signed` rule. Bound at the composition root to M6's `electionAddendumComplianceForOrg`.
 */
export interface ElectionAddendumComplianceReader {
  forAdmission(orgId: string, admissionId: string): Promise<ElectionAddendumSnapshot>;
}

/**
 * The CBSA each wage-index value code is read from (61 residence, G8 inpatient facility), already resolved from the
 * patient's / facility's ZIP against the platform geography. Optional: absent ⇒ the claim carries no value codes and
 * the `cbsa_value_codes_present` rule SKIPs.
 */
/** A general-inpatient / inpatient-respite level-of-care period on the claim, clipped to the claim range. */
export interface InpatientStay extends DateRange {
  /** The M6 level-of-care period id; M37's `ipu_admission` is keyed by it (where the stay was delivered). */
  readonly levelOfCarePeriodId: string;
}

export interface HospiceCbsaReader {
  /**
   * The areas behind value code 61 (residence CBSA at the END of the billing period) and G8 (the latest facility that
   * served the beneficiary, among the claim's inpatient `stays`) — CMS Pub. 100-04 ch. 11 s30.3.
   */
  areasFor(
    orgId: string,
    patientId: string,
    range: DateRange,
    stays: readonly InpatientStay[],
  ): Promise<ValueCodeAreas>;
  /**
   * The published wage index for an area code in a fiscal year. The Pricer wage-adjusts the whole claim with the CBSA
   * the claim reports (value codes 61 / G8), so a claim crossing Oct 1 keeps its end-of-period codes and takes each
   * fiscal year's index for them. `null` = none published (unresolved).
   */
  wageIndexForArea(cbsaCode: string, fiscalYearStarting: number): Promise<string | null>;
}

/** The full injected seam bundle the assembly service depends on. */
export interface ClaimAssemblySeams {
  readonly patientPayer: PatientPayerReader; // M5
  readonly admission: AdmissionContextReader; // M6
  readonly electionPeriods: ElectionPeriodReader; // M6
  readonly certifications: CertificationReader; // M6
  readonly faceToFace: FaceToFaceReader; // M6
  readonly levelOfCare: LevelOfCareReader; // M6
  readonly diagnoses: DiagnosisSequenceReader; // M7 (F-209)
  readonly billableEncounters: BillableEncounterReader; // M8
  readonly signedEncounters: SignedEncountersReader; // M8
  readonly evvCompliance: EvvComplianceReader; // M18
  readonly mdm: MdmEntityProvider; // M40
  readonly terminology: TerminologyProvider; // M38
  readonly capProjection: CapProjectionProvider; // M26 — §11.A pre-submission cap rules (degrades, D8)
  readonly referenceData: BillingReferenceDataReader; // platform reference data (M23/M1-owned)
  /** M5/M40 ZIPs + M23 geography — the wage-index value codes 61 / G8. Optional: absent ⇒ rule SKIPs. */
  readonly cbsa?: HospiceCbsaReader;
  /** M6 — FY2027 election addendum facts. Optional: absent ⇒ the rule SKIPs `seam_not_bound`. */
  readonly electionAddendum?: ElectionAddendumComplianceReader;
  /** The §11.A rule registry — built + FROZEN at composition (platform-default + MAC + tenant overlays). */
  readonly ruleRegistry: BillingRuleRegistry;
  readonly outbox: AssemblyOutboxPort; // §4.10
  /** Injected clock (deterministic timestamps in tests). */
  readonly now?: () => Date;
}
