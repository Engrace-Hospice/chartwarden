// apps/backend/src/modules/18-evv/jobs — M18's §4.8 workers (GAP-056): the late-check sweep, the aggregator
// submission prep / submitter / response poller, the GPS-spoof detector, and the `m18.dek-rotation`
// coordinate re-seal (consumer of `m34.tenant.dek_rotation_completed` + daily sweep).
export {
  type M18ActiveOrgListPort,
  type M18CronDeps,
  buildM18CronRunners,
  registerM18CronWorkers,
  runForEachActiveOrg,
  scheduleM18Jobs,
} from "./cron-workers";
export {
  type DekRotationDeps,
  type DekRotationResult,
  EvvCoordsResealError,
  type EvvCoordsResealStore,
  M18_DEK_ROTATION_CONSUMER,
  buildM18DekRotationConsumer,
  createDrizzleCoordsResealStore,
  needsReseal,
  resealOrgCoords,
} from "./dek-rotation";
export {
  type LateCheckSweepDeps,
  type LateCheckSweepResult,
  runLateCheckSweepForOrg,
} from "./late-check-sweep";
export {
  EVV_AGGREGATOR_STATES_ENV,
  type EvvAggregatorDeps,
  EvvAggregatorPortUnboundError,
  type EvvAggregatorRegistryPort,
  type EvvSubmissionFactsPort,
  createUnboundAggregatorCredentialStore,
  parseEvvAggregatorStateConfigs,
} from "./ports";
export { M18_CRON_QUEUES, M18_CRON_QUEUE_PARAMS, M18_CRON_SCHEDULES } from "./queues";
export {
  M18_SPOOF_DETECTOR_CONSUMER,
  type SpoofDetectOutcome,
  type SpoofVerdict,
  buildM18SpoofDetectorConsumer,
  detectSpoofForEvent,
  scoreSpoofSignals,
} from "./spoof-detector";
export {
  type M18SubmissionPrepConsumerDeps,
  M18_SUBMISSION_PREP_CONSUMER,
  type SubmissionPrepOutcome,
  buildM18SubmissionPrepConsumer,
  prepareAggregatorSubmission,
} from "./submission-prep";
export {
  type AggregatorTickResult,
  type AggregatorWorkerDeps,
  runAggregatorPollerForOrg,
  runAggregatorSubmitterForOrg,
} from "./submission-worker";
export { buildEvvAggregatorDeps, createEvvSubmissionFactsPort } from "./wiring";
