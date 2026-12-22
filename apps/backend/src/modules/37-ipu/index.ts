// apps/backend/src/modules/37-ipu — M37 Inpatient Unit (IPU) Management backend module entrypoint.
//
// The pure §2 domain kernels live in @chartwarden/inpatient (T03–T10); this module is the HTTP/adapter surface.
// As of T11b it exposes the §4.7 ABAC predicate registration; the §4.1 routes + Drizzle route service +
// §4.4 outbox catalog + §7.7 eraser + SeamRegistry registration land across the remaining T11 slices.

// §4.6 — the permission keys M37 contributes to M3 (declared in @chartwarden/auth; re-exported for the route
// layer's requirePermission handlers).
export { type M37ContributedPermissionKey, M37_CONTRIBUTED_PERMISSIONS } from "@chartwarden/auth";
// D16 — the AI-prohibited-zone boot validator (§8.6). Re-exported from @chartwarden/inpatient; the composition
// root invokes it in a db-present onReady hook against the real M32 AIPromptRegistry seam.
export {
  IpuAIBlockViolation,
  type IpuAiPromptRegistryPort,
  validateIpuAIBlock,
} from "@chartwarden/inpatient";
export {
  type M37RegisteredAbacPredicate,
  M37_REGISTERED_ABAC_PREDICATES,
  buildM37AbacPredicates,
  registerM37AbacPredicates,
} from "./abac/predicates";
// F-158-followup (#248) — the §4.5 `m6.admission.discharged` cascade-discharge consumer, M37's first.
export {
  type AdmissionDischargedConsumerDeps,
  M37_ADMISSION_DISCHARGED_CONSUMER,
  buildM37AdmissionDischargedConsumer,
} from "./consumers/m6-admission-discharged";
// F-172 (#248) — the §2.2 `recordDeath` producer: `m6.discharge.death` → `transitionAdmission(...,
// {type: "recordDeath"})` → `m37.ipu_admission.death_recorded` + the auto-opened `ipu_body_release` row.
export {
  type DeathRecordedConsumerDeps,
  M37_DEATH_RECORDED_CONSUMER,
  buildM37DeathRecordedConsumer,
} from "./consumers/m6-discharge-death";
// M6 -> M37 LCP handshake: `m6.level_of_care.activated` -> `confirm` as the typed `m6LcpAckActor`.
export {
  type LcpActivatedConsumerDeps,
  M37_LCP_ACTIVATED_CONSUMER,
  buildDrizzleLcpAdmissionLookup,
  buildM37LcpActivatedConsumer,
} from "./consumers/m6-lcp-activated";
// GAP-107 (M37 §2.6 / D7) — the IV-continuous safety overlay WRITER (M12 order signed -> overlay row; order
// discontinued/completed -> overlay retired) and the §4.8 `iv-bedside-check-watchdog` cron.
export {
  type IvOverlayConsumerDeps,
  type IvOverlayOrderFacts,
  M37_IV_OVERLAY_DEACTIVATE_CONSUMER,
  M37_IV_OVERLAY_SIGNED_CONSUMER,
  buildM37IvOverlayOnOrderEndedConsumer,
  buildM37IvOverlayOnOrderSignedConsumer,
} from "./consumers/m12-medication-order-iv-overlay";
// §7.7 — the `ipu_record` destruction eraser (registered over the Phase-0 deny-stub by the composition root).
export { eraseIpuRecord, registerIpuErasers } from "./eraser";
// §4.4 — the outbox event catalog (the composition root merges it into the boot catalog).
export { M37_OUTBOX_EVENTS } from "./events-by-m37";
export {
  type M37WorkerDeps,
  buildM37WorkerDeps,
  registerM37CronWorkers,
  runRnCoverageWatchdogCron,
  scheduleM37Jobs,
} from "./jobs/cron-workers";
// F-071 (#174) — the §4.8 `ipu.rn-coverage-watchdog` cron: the producer for the `ipu_rn_coverage_window`
// materialized invariant the admission / transfer gates and unit board consume.
export {
  COVERAGE_LOOKAHEAD_HOURS,
  COVERAGE_LOOKBACK_HOURS,
  COVERAGE_WINDOW_HOURS,
  M37_JOB_SCHEDULES,
  M37_QUEUES,
  M37_QUEUE_PARAMS,
  planCoverageAlerts,
  resolveAlertHorizonHours,
} from "./jobs/index";
export {
  type IvActivityPort,
  type IvBedsideWatchdogDeps,
  M37_IV_BEDSIDE_QUEUE,
  M37_IV_BEDSIDE_SCHEDULE,
  registerM37IvBedsideWorker,
  runIvBedsideCheckWatchdog,
  scheduleM37IvBedsideWatchdog,
} from "./jobs/iv-bedside-watchdog";
// Batch 11 — the five §4.8 crons GAP-105 left unbuilt (reservation expiry, equipment inspection, nursing note,
// transfer completion, post-close settlement).
export {
  M37_LIFECYCLE_JOBS,
  runEquipmentInspectionWatchdogCron,
  runNursingNoteShiftWatchdogCron,
  runPostCloseSettlementSweepCron,
  runReservationExpiryWatchdogCron,
  runTransferCompletionWatchdogCron,
} from "./jobs/lifecycle-workers";
// GAP-105 — the five remaining §4.8 watchdog crons (irc-cap, census, restraint, bed-cleaning, GIP staleness).
export {
  M37_WATCHDOG_JOBS,
  runBedCleaningSlaWatchdogCron,
  runCensusSnapshotBuilderCron,
  runGipCriteriaStalenessSweepCron,
  runIrcCapWatchdogCron,
  runRestraintReassessmentWatchdogCron,
} from "./jobs/watchdog-workers";
export {
  RN_COVERAGE_FRESHNESS_POLICY,
  type RnCoverageEvaluation,
  type RnCoverageFreshnessPolicy,
  type RnCoverageObservation,
  evaluateRnCoverageObservation,
} from "./rn-coverage-evaluation";
// §4.1 — the route mount + Drizzle route service (T11b core spine).
export { type M37MountDeps, mountM37Routes } from "./routes/mount";
export type { IpuRouteService } from "./routes/service";
export {
  type IpuRouteServiceDeps,
  type WriteOutboxPort,
  buildDrizzleIpuRouteService,
} from "./routes/service-drizzle";
// §4.11 — M37's published IPU reader seams (registered over the deny-stubs by the composition root).
export {
  buildIpuSeams,
  getIpuAdmissionStatusReader,
  getIpuOrderReader,
  getIpuRoomingFactsReader,
  getIpuVisitorConsentGate,
  registerIpuSeams,
} from "./seams";
export { M37_PLATFORM_JOB_ID, wireM37Tenancy } from "./wiring";
