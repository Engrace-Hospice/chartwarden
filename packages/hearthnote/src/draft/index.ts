// packages/hearthnote/src/draft/index.ts — S1 PR B. Visit-note draft compiler barrel.

export { type CanonicalValue, canonicalJson, normalizeText } from "./canonical";
export { compileDraft } from "./compile";
export {
  draftSourceNeeds,
  draftedSectionIds,
  emptyDraft,
  readsActiveOrders,
  readsAdmissionRecord,
  readsBenefitPeriod,
  templateHasDraftedSection,
} from "./scope";
export type {
  AdvanceDirectiveAcknowledgmentInput,
  BenefitPeriodDraftInput,
  CarePlanDraftInput,
  CarePlanGoalInput,
  CarePlanInterventionInput,
  CaregiverInput,
  CaregiverRelationship,
  CertificationDraftInput,
  DisciplinePlanDraftInput,
  DisciplinePlanGoalInput,
  DisciplinePlanInterventionInput,
  DisciplinePlanStatedBy,
  Draft,
  DraftDeps,
  DraftInputs,
  DraftSection,
  DraftSourceBase,
  DraftSourceKind,
  DraftSourceNeeds,
  DraftSourceRef,
  DraftedSection,
  EmptyDraftSection,
  FaceToFaceDraftInput,
  IdgFollowUpDraftInput,
  MedicationChangeInput,
  MedicationChangeKind,
  MedicationOrderInput,
  PreviousScaleReading,
  ScaleReadingInput,
  VitalsDraftInput,
  WeightBaselineInput,
  WeightDraftInput,
} from "./types";
export { DraftInputError, isCaregiverRelationship, isWeightUnit } from "./validate";
