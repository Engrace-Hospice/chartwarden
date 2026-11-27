// apps/backend/src/modules/10-hope — M10 (HOPE Engine) backend module surface.
//
// M10-T05 lands the three §2 / D10 owned seams (HopeTimepointProvider / HopeJ2051Provider /
// HopeSubmissionProvider) registered into the M1 registry via `registerHopeSeams` (driven from the
// composition root's wireModuleSeams()).
// M10-T06 adds the §4.1 route inventory + §4.6 perms (in @chartwarden/auth) + §4.7 ABAC predicates + the §2.4
// outbox catalog + the §4.8 BullMQ job catalog & pure scans + the §4.9 M36 alert builders (in @chartwarden/hope).
import type { DbClient } from "@chartwarden/db";
import type { FastifyInstance } from "fastify";
import { registerHopeAbacPredicates as _registerM10Abac } from "./abac-predicates";
import { type HopeWriteOutboxPort, createDbHopeBackend } from "./hope-route-service-db";
import type { HopeCancelHoldPort } from "./hope-submission-cancel-db";
import { type HopeRouteDeps, registerHopeRoutes as _registerM10Routes } from "./routes/hope-routes";

/**
 * M10L — mount the M10 HOPE routes over the PRODUCTION Drizzle backend (RLS-scoped under `withOrgContext`).
 * One object satisfies BOTH the §4.1 HopeRouteService and the §4.7 HopeAbacResolver, so it registers as the
 * route service AND the ABAC resolver. Reads and the write lifecycle (record → sign → correct, SFV
 * completion, schedule skip, submission assemble/retry) are live over Drizzle; every state transition emits
 * its `m10.hope.*` event on the passed transactional-outbox publisher (the composition root binds M1's
 * catalog-validating publisher pinned to caller-module `m10`). Replaces the in-memory scaffold mount for M10.
 * `legalHolds` is the M4 legal-hold read (run on the cancel's own transaction) that a package cancel's byte purge is gated on;
 * without it a cancel keeps the bytes (fail closed). `sfvCompletionRateLimit` is REQUIRED: it bounds the SFV completion route per
 * actor (the denied-probe audit rows), and a mount that forgot it would leave that route unlimited without a trace; see
 * `HopeRouteDeps`. `signRateLimit` is REQUIRED for the same reason on `POST /hope/assessments/:id/sign`. The first three are
 * spelt out as `undefined` by a caller that has none.
 */
export function mountHopeRoutes(
  app: FastifyInstance,
  db: DbClient,
  outbox: HopeWriteOutboxPort | undefined,
  legalHolds: HopeCancelHoldPort | undefined,
  sfvCompletionRateLimit: HopeRouteDeps["sfvCompletionRateLimit"],
  signRateLimit: HopeRouteDeps["signRateLimit"],
): void {
  const backend = createDbHopeBackend(db, outbox, undefined, legalHolds);
  _registerM10Abac({ resolver: backend });
  _registerM10Routes(app, { service: backend, sfvCompletionRateLimit, signRateLimit });
}

export { type HopeWriteOutboxPort, createDbHopeBackend } from "./hope-route-service-db";
export {
  type HopeAdmissionPrefillResult,
  type HopeAdmissionPrefillService,
  type HopePrefillAnswer,
  buildHopeAdmissionPrefillAnswers,
  createHopeAdmissionPrefillService,
  isHopeCoverageInForceOn,
  mapHopeCoverageKind,
  mapHopeEthnicityCodes,
  mapHopePreferredLanguage,
  mapHopeRaceCodes,
  mapHopeResidenceSite,
  mapHopeSexAssignedAtBirth,
  shouldApplyHopeAdmissionPrefill,
} from "./hope-admission-prefill-service";
export {
  type HopeAnswerPatchAction,
  type HopeAnswerPatchChange,
  type HopeAnswerPatchResult,
  type HopeAssessmentAnswerService,
  HopeAssessmentImmutableError,
  HopeAssessmentSpecMissingError,
  type HopeAssessmentItemState,
  type HopeAssessmentWorkspace,
  HopeAnswerVersionConflictError,
  HopeDuplicateAnswerChangeError,
  HopeInvalidAnswerValueError,
  HopeItemInactiveForIscError,
  HopeProtectedItemWriteError,
  type HopeWorkspaceItem,
  type HopeWorkspaceSection,
  HopeItemNotApplicableError,
  createHopeAssessmentAnswerService,
  normalizeHopeAnswerValue,
} from "./hope-answer-service";
export {
  type HopeAnswerMap,
  type HopeAnswerSnapshot,
  type HopeApplicabilityEngine,
  type HopeApplicabilityItemResult,
  type HopeApplicabilityReason,
  type HopeApplicabilityResult,
  type HopeApplicabilityRule,
  HopeApplicabilityRuleCycleError,
  HopeApplicabilitySpecUnsupportedError,
  type HopeApplicabilityState,
  assertAcyclicApplicabilityRules,
} from "./spec/applicability";
export { createHopeApplicabilityEngine } from "./spec/applicability-registry";
export {
  type HopeFindingKind,
  type HopeRuleFinding,
  type HopeValidationAssessment,
  type HopeValidationContext,
  type HopeValidationEngine,
  type HopeValidationItem,
  type HopeValidationMode,
  type HopeValidationResult,
  type HopeValidationRule,
  type HopeValidationSeverity,
  HopeValidationSpecUnsupportedError,
} from "./spec/validation";
export { createHopeValidationEngine } from "./spec/validation-registry";
export {
  HOPE_V1_00_1_APPLICABILITY_RULES,
  createHopeV1_00_1ApplicabilityEngine,
} from "./spec/v1_00_1/applicability";
export {
  HOPE_V1_00_1_VALIDATION_RULES,
  createHopeV1_00_1ValidationEngine,
} from "./spec/v1_00_1/validation";
export {
  type HopeReadinessBlocker,
  type HopeReviewReadModel,
  type HopeSectionReview,
  type HopeAssessmentReadinessService,
  HopeAssessmentNotReadyToSignError,
  createHopeAssessmentReadinessService,
} from "./hope-readiness-service";
export {
  type HopeJ2051TriggerState,
  type HopeSfvReconciliationResult,
  type HopeSfvService,
  HOPE_J2051_ITEM_CODES,
  createHopeSfvService,
  deriveHopeJ2051TriggerState,
  hopeSfvDueAtFromJ2050B,
} from "./hope-sfv-service";
export {
  type HopeValidationFindingView,
  type HopeValidationRunView,
  type HopeValidationService,
  HopeValidationFindingSitingError,
  createHopeValidationService,
} from "./hope-validation-service";
export {
  type HopeIsc,
  type HopeSpecRegistry,
  HopeAssessmentSpecNotInitializedError,
  HopeSpecItemNotFoundError,
  HopeSpecItemValueNotAllowedError,
  HopeSpecNotFoundForTargetDateError,
  HopeSpecRegistryError,
  HopeSpecVersionOverlapError,
  createHopeSpecRegistry,
} from "./hope-spec-registry";
export {
  type HopeAssessmentAnswerWriter,
  type HopeReasonForRecord,
  type HopeRecordInitialization,
  type HopeRecordType,
  HopeUnsupportedOfficialRecordKindError,
  createHopeAssessmentAnswerWriter,
  initializeHopeCorrection,
  initializeNewHopeRecord,
} from "./hope-record-initializer";
export {
  type HopeOrgRollupSeed,
  type HopeOrgRollupStore,
  type HopeSeamDeps,
  type HopeSeamSeed,
  type HopeSeamStore,
  type J2051SeverityEntry,
  type J2051TriggerRow,
  type SfvTimelinessRow,
  type SubmissionPostureRow,
  type TimepointCompletionRow,
  createDrizzleHopeOrgRollupStore,
  createHopeJ2051Provider,
  createHopeOrgRollupProvider,
  createHopeSubmissionProvider,
  createHopeTimepointProvider,
  createInMemoryHopeOrgRollupStore,
  createInMemoryHopeSeamStore,
  getHopeJ2051Provider,
  getHopeOrgRollupProvider,
  getHopeSubmissionProvider,
  getHopeTimepointProvider,
  getLatestAssessmentProviderForHope,
  hopeAssessmentPatientIdForOrg,
  IDG_HOPE_CONTEXT_MAX_PATIENTS,
  type IdgHopeContext,
  idgHopeContextForOrg,
  registerHopeSeams,
} from "./seams/index";
// M10-T06 — the §4.1 route inventory over an in-memory backend + the §4.7 ABAC predicates M10 owns
// (`hope.authorDisciplineAllowed` / `hope.sfvAuthorAllowed` / `hope.correctionAuthorAllowed`). The §4.6
// permission keys M10 contributes to M3 live in @chartwarden/auth (M10_CONTRIBUTED_PERMISSIONS).
export {
  type HopeAbacDeps,
  type HopeAbacResolver,
  type HopeAssessmentAbacFacts,
  M10_ABAC_PREDICATES,
  buildHopeAbacPredicates,
  hopeDisciplinesOf,
  registerHopeAbacPredicates,
} from "./abac-predicates";
export { type HopeRouteDeps, registerHopeRoutes } from "./routes/hope-routes";
export { hopeRecordScopeOf } from "./hope-uuid";
export {
  type CorrectTimepointArgs,
  type HopeAssessmentView,
  type HopeComplianceView,
  type HopeRouteSeed,
  type HopeRouteService,
  type HopeScheduleView,
  type HopeSfvView,
  type HopeSubmissionView,
  type HopeWorkflowItemStatus,
  type HopeWorkflowSfvView,
  type HopeWorkflowStateView,
  type HopeWorkflowSummaryView,
  type HopeWorkflowTimepointView,
  type RecordSfvArgs,
  type RecordTimepointArgs,
  type RecordedHopeEvent,
  type SignTimepointArgs,
  type HopeSignResult,
  buildWorkflowState,
  createInMemoryHopeBackend,
} from "./routes/service";
// M10-T06 — the §2.4 outbox contract (the full `m10.hope.*` taxonomy; check-fitness-gaps.ts scans
// events-by-m10.ts for naming + ownership + declared consumers).
export { M10_OUTBOX_EVENTS } from "./events-by-m10";
// #48 — the LIVE `m6.admission.activated` / `m6.admission.discharged` → timepoint-schedule consumer and
// the write path it shares with the §4.1 route-20 admin regenerate. Nothing wrote `hope_timepoint_schedule`
// before these, so the whole CMS capture-window model sat on an empty table.
export {
  M10_ADMISSION_ACTIVATED_EVENT,
  M10_ADMISSION_DISCHARGED_EVENT,
  M10_SCHEDULING_CONSUMER_NAME,
  buildM10AdmissionSchedulingConsumer,
} from "./outbox-consumers/m6-admission-scheduling";
export {
  HOPE_SCHEDULE_TIME_ZONE,
  type SchedulingSiting,
  regenerateSchedulesForAdmission,
  schedulingSitingFor,
  writeSchedules,
} from "./scheduling/schedule-writer";
// M10-T06 — the §4.8 BullMQ queue catalog + the pure window / SFV watchdog + alert-dispatch scans.
export {
  type HopeScheduleSnapshot,
  type HopeScheduleTransition,
  type HopeWindowWatchdogPlan,
  type PlannedHopeAlert,
  type PlannedHopeEvent,
  type SfvAlertCandidate,
  type SfvWatchdogPlan,
  type SfvWatchdogSnapshot,
  type SfvWatchdogTransition,
  type TimepointAlertCandidate,
  M10_DLQ,
  M10_JOB_PARAMS,
  M10_JOB_SCHEDULES,
  M10_QUEUES,
  jobIdempotencyKey,
  planHopeAlertDispatch,
  planHopeWindowWatchdog,
  planSfvWatchdog,
} from "./jobs/index";
// TASK-040D — the LIVE `hope-window-watchdog` / `sfv-watchdog` BullMQ Worker/Queue construction (the
// M25 precedent) + the platform-tenancy registration their active-org fan-out needs.
export {
  type ActiveOrgListPort as M10ActiveOrgListPort,
  type AssembleTickOutcome,
  type HopeOutboxPublishPort,
  type IqiesAdapterPort,
  type M10WorkerDeps,
  type PlannedM10AlertEmission,
  type ReconcileTickOutcome,
  type SubmissionItemValidator,
  type SubmitTickOutcome,
  IQIES_BATCHES_PER_TICK,
  IQIES_SUBMIT_BLOCKED_RULE,
  buildM10WorkerDeps,
  planM10AlertEmissions,
  registerM10CronWorkers,
  runAssembleSubmissionCron,
  runHopeWindowWatchdogCron,
  runIqiesReconcileCron,
  runIqiesSubmitCron,
  runSfvWatchdogCron,
  runSubmissionJob,
  transmitCorrelationId,
} from "./jobs/cron-workers";
export { m10SchedulerId, scheduleM10Jobs } from "./jobs/cron-schedule";
export { M10_PLATFORM_JOB_ID, wireM10Tenancy } from "./wiring";
export {
  M10_M6_ADMISSION_WORKFLOW_CONSUMER,
  type M10AdmissionWorkflowOutboxPort,
  buildM10AdmissionWorkflowConsumer,
} from "./outbox-consumers/m6-admission-workflow";
// M10-T07 — the §4.10 iQIES submission worker loop: the pure assemble / submit-readiness / transmit /
// reconcile / correction-RFA processors over the `hope:submission` queue (the adapter call + MinIO put +
// SHA-256 are the boot-bound driver's only IO; the @chartwarden/iqies-client adapter is the D6 boundary).
export {
  type AssemblableAssessment,
  type AssembleSubmissionsPlan,
  type CorrectionContext,
  type CorrectionRfaPlan,
  type PlannedSubmission,
  type PlannedSubmissionEvent,
  type PlannedSubmissionFinding,
  type PlannedSubmissionItem,
  type ReconcileItemOutcome,
  type ReconcileItemTransition,
  type ReconcilePlan,
  type SubmissionItemValidation,
  type SubmitReadiness,
  type TransmitResultPlan,
  buildSubmissionEnvelope,
  decideSubmitReadiness,
  planAssembleSubmissions,
  planCorrectionRfa,
  planReconcile,
  planTransmitResult,
  submissionPeriodFor,
} from "./jobs/submission";
// F-058 (#150) — the Drizzle read/write half of the AUTOMATED §4.10 stage 1 (restored from the lost
// Aug 25–30 history). Production `assembleSubmission` uses the manual iQIES package path instead, which
// writes its own `hope_submission_item` rows; these back only the unscheduled cron-stage runners.
export {
  type AssemblableScan,
  type PersistedSubmission,
  assemblableAssessmentsForOrg,
  persistAssembledSubmission,
  queuedSubmissionCountForOrg,
} from "./jobs/assemble-store";
// F-072 (#177) — the Drizzle half of §4.10 stages 2 and 3.
export {
  type PickedSubmission,
  type PickedSubmissionItem,
  applyItemTransition,
  claimSubmissionForTransmit,
  inFlightSubmissionsForOrg,
  pendingItemsForSubmission,
  queuedSubmissionsForOrg,
  recordReconcileOutcome,
  recordTransmit,
  releaseSubmission,
  writeValidationFindings,
} from "./jobs/submission-store";
// M10-T08 — the `hope_record` data eraser (§8.4). registerHopeErasers stands the REAL eraser over the
// Phase-0 deny-stub; invoked from the composition root's wireModuleErasers() before validateErasers(). The
// pure retention/partition core (earliestErasableInstant / isHopeErasureBlocked / eraseHopeRecord) is unit
// tested across all four §9.1 paths (partition-drop, mixed-partition row-delete, retention-block, override).
export {
  type HopeEraseCounts,
  type HopeEraseOptions,
  type HopeEraseStore,
  type HopeEraserDeps,
  type InMemoryHopeEraseSeed,
  type SubmittedAssessmentRef,
  HopeRetentionBlockedError,
  addYears,
  createDrizzleHopeEraseStore,
  createHopeEraser,
  createInMemoryHopeEraseStore,
  earliestErasableInstant,
  eraseHopeRecord,
  isHopeErasureBlocked,
  registerHopeErasers,
} from "./erasers/hope-eraser";
