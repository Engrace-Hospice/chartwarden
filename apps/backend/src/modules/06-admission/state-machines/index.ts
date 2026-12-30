// apps/backend/src/modules/06-admission/state-machines — M6-T04 (§2.3, §2.4, §2.5).
//
// The pure M6 domain core: the five §2.3 aggregate state machines (Admission, ElectionPeriod, CTI,
// F2F, LevelOfCarePeriod) + the §2.3.6 revocation/transfer/discharge command-cascades, the §2.4
// synchronous validation catalog, and the §2.5 in-transaction side-effect descriptors. Every function
// is pure and deterministic (the clock and all cross-module facts are injected) so the M6 service
// layer (M6-T06+) composes them inside the aggregate's optimistic-locked transaction. No IO, no
// cross-module schema import — guard facts (M5 privacy flags, M38 ICD-10, M39 consent, M40 NPI) are
// resolved by the caller and passed in.

export {
  ADMISSION_GRAPH,
  type AdmissionEvent,
  type AdmissionState,
  type AdmissionTransition,
  transitionAdmission,
} from "./admission";
export {
  CERTIFICATION_GRAPH,
  type CertificationEvent,
  type CertificationState,
  type CertificationTransition,
  transitionCertification,
} from "./certification";
export {
  type CommandCascade,
  planDischarge,
  planRevocation,
  planTransferOut,
  validateTransferIn,
} from "./commands";
export {
  type ElectionEndCause,
  type SideEffect,
  type TransitionResult,
  result,
} from "./effects";
export {
  ADDENDUM_TEXT_MINIMUM,
  type AddendumContentFacts,
  type AddendumItemInput,
  ELECTION_ADDENDUM_GRAPH,
  type ElectionAddendumEmission,
  type ElectionAddendumEvent,
  type ElectionAddendumEventType,
  type ElectionAddendumTransition,
  SETTLED_ADDENDUM_STATUSES,
  checkAddendumItems,
  exemptionEventFor,
  missingAddendumContent,
  transitionElectionAddendum,
} from "./election-addendum";
export {
  ELECTION_PERIOD_GRAPH,
  ELECTION_PERIOD_LENGTH_DAYS,
  type ElectionPeriodEvent,
  type ElectionPeriodState,
  type ElectionPeriodTransition,
  RECERT_SEQUENCE_FLOOR,
  electionPeriodKindForSequence,
  electionPeriodScheduledEnd,
  transitionElectionPeriod,
} from "./election-period";
export {
  AdmissionStateError,
  type M6ErrorCode,
  M6_ERROR_STATUS,
  require_,
} from "./errors";
export {
  F2F_ENCOUNTER_LOCATIONS,
  type F2fEncounterLocation,
  type SignedNoteFacts,
  TELEHEALTH_F2F_ALLOWED_THROUGH,
  TELEHEALTH_F2F_EXCLUSIONS_FROM,
  type TelehealthEligibilityAttestation,
  buildF2fTelehealthRecord,
  checkF2fModality,
  checkF2fSignedNote,
} from "./f2f-attestation-rules";
export {
  FACE_TO_FACE_GRAPH,
  type FaceToFaceEvent,
  type FaceToFaceState,
  type FaceToFaceTransition,
  transitionFaceToFace,
} from "./face-to-face";
export {
  LEVEL_OF_CARE_GRAPH,
  type LevelOfCareEvent,
  type LevelOfCareState,
  type LevelOfCareTransition,
  needsIpuBed,
  transitionLevelOfCare,
} from "./level-of-care";
export {
  CTI_SUBMIT_WINDOW,
  DEFERRED_VALIDATION_EVENTS,
  F2F_PRIOR_WINDOW,
  SYNC_VALIDATION_RULES,
  type SyncValidationRuleId,
  TEXT_MINIMUMS,
  checkAttendingSignature,
  checkBenefitPeriodSequence,
  checkCurativeCareAck,
  checkDeathCertifier,
  checkF2fOverride,
  checkF2fPerformer,
  checkF2fWindow,
  checkNoConcurrentElection,
  checkRepresentativeAuthority,
  checkTerminalDxAllowable,
  checkWindowOverride,
  daysBetween,
} from "./validation";
