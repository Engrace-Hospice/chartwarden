// apps/backend/src/modules/06-admission/discharge — M6-T09 discharge / revocation / transfer / LOC
// (§6.3 reason-specific permission mapping + §7.6 workflows). PURE domain logic the route slice composes
// over: the §6.3 reason→permission derivation + per-reason narrative gates (permission-map), the
// M6-owned bereavement-eligibility rule (W-DC-01), the for-cause cosign cascade (W-DC-02), and the
// transfer-in inherited-period sequencing (W-DC-03). Revocation / transfer-out / LOC-change side-effect
// cascades live in the §2.3.6 command machines (state-machines/commands.ts, level-of-care.ts) the slice
// also drives — this submodule adds the cross-entity consequences the machines deliberately leave out.

export {
  type BereavementEligibility,
  type BereavementFacts,
  decideBereavementEligibility,
} from "./bereavement";
export * from "./discharge-details";
export {
  type ForCauseFiling,
  type ForCauseOutcome,
  type ForCauseResolution,
  fileForCauseDischarge,
  resolveForCauseDischarge,
} from "./for-cause";
export {
  DISCHARGE_FALLBACK_PERMISSION,
  DISCHARGE_POLICY,
  DISCHARGE_REASONS,
  type DischargeNarrativeIssue,
  type DischargePolicy,
  type DischargeReason,
  PLACES_OF_DEATH,
  type PlaceOfDeath,
  checkDischargeNarrative,
  checkPlaceOfDeath,
  deriveDischargePermissionKey,
  dischargeRequiresCosign,
  isDischargeReason,
  issueDetails,
  resolvePlaceOfDeath,
} from "./permission-map";
export {
  type TransferInInput,
  type TransferInPeriodPlan,
  type TransferInPlan,
  type TransferInSourceRefusal,
  isNpiCheckDigitValid,
  planTransferIn,
  transferInPeriodConflict,
  transferInSourceRefusal,
} from "./transfer-in";
