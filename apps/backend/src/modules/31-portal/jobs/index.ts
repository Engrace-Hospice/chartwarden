// apps/backend/src/modules/31-portal/jobs — M31's cron tier (F-222, #248): the daily post-discharge-grace sweep.

export {
  registerM31LateJoinWatchdogWorker,
  registerM31PostDischargeGraceWorker,
  registerM31SignatureReminderWorker,
  registerM31VendorSwitchOffWorker,
  scheduleM31LateJoinWatchdogJob,
  scheduleM31PostDischargeGraceJob,
  scheduleM31SignatureReminderJob,
  scheduleM31VendorSwitchOffJob,
} from "./cron-workers";
export {
  M31_LATE_JOIN_WINDOW_MS,
  lateJoinEndReason,
  runLateJoinWatchdogOnce,
} from "./late-join-watchdog";
export {
  type M31ActiveOrgListPort,
  type M31DischargeGracePort,
  type PostDischargeGraceOrgResult,
  type PostDischargeGraceSweepDeps,
  effectiveGraceDays,
  graceCutoffDate,
  runPostDischargeGraceSweepOnce,
} from "./post-discharge-grace-sweep";
export {
  M31_CRON_QUEUES,
  M31_GRACE_SWEEP_MAX_REVOCATIONS_PER_ORG_PER_RUN,
  M31_GRACE_SWEEP_MAX_SCAN_PER_ORG_PER_RUN,
  M31_GRACE_SWEEP_SCAN_PAGE_SIZE,
  M31_JOB_SCHEDULES,
  M31_POST_DISCHARGE_GRACE_FLOOR_DAYS,
  M31_QUEUE_PARAMS,
  M31_WORKER_SYSTEM_USER_ID,
} from "./queues";
export {
  M31_SIGNATURE_REMINDER_INTERVAL_MS,
  M31_SIGNATURE_REMINDER_MAX_PER_ORG_PER_RUN,
  type SignatureReminderOrgResult,
  type SignatureReminderSweepDeps,
  runSignatureReminderSweepOnce,
} from "./signature-reminder-sweep";
export {
  type ConsentRevokedVisitCloseDeps,
  M31_CONSENT_LAPSED_CORRELATION_ID,
  createTelehealthConsentProbe,
  endVisitsForRevokedConsent,
} from "./telehealth-switch-off-sweep";
export { M31_PLATFORM_JOB_ID, wireM31Tenancy } from "./wiring";
