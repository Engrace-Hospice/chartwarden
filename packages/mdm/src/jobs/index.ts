// @chartwarden/mdm — MDM background jobs (M40-T08, §4.3, §7.5).
// The §4.3 queue catalog (pure descriptors) + the headline NPPES nightly-delta processor and the
// pure §7.5 drift-detection engine. The remaining §4.3 workers land with their consumers.

export {
  BAA_SCAN_LOOKAHEAD_DAYS,
  type BaaExpiryAlertPlan,
  type BaaExpirySeverity,
  type BaaExpiryWindow,
  type BaaScanRecord,
  daysUntil,
  planBaaExpiryAlerts,
  windowFor,
} from "./baa-scan";

export {
  type NppesDriftEvent,
  type NppesDriftKind,
  type NppesFreshRecord,
  type NppesKnownPhysician,
  detectNppesDrift,
} from "./drift";
export {
  type LicenseExpiryAlertPlan,
  type LicenseScanRecord,
  planLicenseExpiryAlerts,
} from "./license-scan";
export {
  type NppesNightlyPorts,
  type NppesNightlyResult,
  type NppesSyncLogEntry,
  runNppesNightlyDelta,
  runNppesWeeklyFull,
} from "./processors";

export {
  PROVISIONAL_AGING_MAX_IDS,
  PROVISIONAL_AGING_THRESHOLD_DAYS,
  type ProvisionalAgingPlan,
  type ProvisionalRow,
  planProvisionalAging,
} from "./provisional-aging";
export {
  M29_FALLBACK_THRESHOLD_HOURS,
  MDM_JOB_SCHEDULES,
  MDM_QUEUES,
  type MdmQueueName,
  repointQueueName,
} from "./queues";
