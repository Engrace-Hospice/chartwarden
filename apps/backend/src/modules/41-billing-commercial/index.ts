// apps/backend/src/modules/41-billing-commercial — Module 41 "Billing — Commercial" (ADR-0100). The public surface other code
// (the composition root in apps/backend/src/index.ts) imports. Built so far: payer plan model (#721) and claim assembly,
// validation, pre-authorization, coordination of benefits and audited overrides (#722). Submission, eligibility and
// remittance matching land with their own issues.

export { type M41ContributedPermissionKey, M41_CONTRIBUTED_PERMISSIONS } from "@chartwarden/auth";
export {
  M41_REGISTERED_ABAC_PREDICATES,
  buildCommercialAbacPredicates,
  registerM41AbacPredicates,
} from "./abac-predicates";
export { transitionForAck } from "./domain/ack-transition";
export { transitionForRemittance } from "./domain/remittance-transition";
// apps/backend/src/modules/41-billing-commercial - Billing - Commercial (ADR-0100). #724 lands eligibility (270/271) and enrollment.
export {
  type CommercialAdminService,
  createCommercialAdminService,
} from "./eligibility/admin-service";
export { buildCommercialContextPort } from "./eligibility/context";
export {
  type EligibilityFreshnessFinding,
  type EligibilityFreshnessInput,
  type EligibilityFreshnessSeverity,
  type EligibilityFreshnessStatus,
  type LatestEligibilityCheck,
  evaluateEligibilityFreshness,
} from "./eligibility/freshness";
export {
  type SendGateInput,
  type SendGateResult,
  evaluateSendGate,
} from "./eligibility/send-gate";
export {
  type CheckEligibilityArgs,
  type EligibilityCheckView,
  type EligibilityService,
  createEligibilityService,
} from "./eligibility/service";
export type { EligibilityStore } from "./eligibility/store";
export { buildDrizzleEligibilityStore } from "./eligibility/store-drizzle";
export {
  type CommercialBillingEraseCounts,
  type CommercialBillingEraseStore,
  createDrizzleCommercialBillingEraseStore,
} from "./erasers/commercial-billing-eraser";
export { CommercialRefusalError } from "./errors";
export { M41_OUTBOX_EVENTS } from "./events-by-m41";
export type { AckApplyDeps } from "./jobs/ack-apply";
export type { HeldQuarantineReport } from "./jobs/ack-held-replay";
export {
  type AckWorkerDeps,
  abandonForeignHeldEvents,
  applyAckEvent,
  createDrizzleAckCursorStore,
  heldQuarantineReport,
  listHeldRows,
  outstanding as outstandingAckWork,
  registerM41AckWorker,
  replayHeldEvents,
  resolveHeldRowByOperator,
  runAckPull,
  scheduleM41AckJobs,
} from "./jobs/ack-worker";
export {
  type QuarantinePruneDeps,
  registerM41QuarantinePruneWorker,
  runQuarantinePrune,
  scheduleM41QuarantinePrune,
} from "./jobs/quarantine-prune";
export { M41_CRON_QUEUES, M41_PLATFORM_JOB_ID, wireM41Tenancy } from "./jobs/queues";
export {
  ALWAYS_READY,
  type DrainReadiness,
  createDrainReadiness,
  createSharedDrainReadiness,
  scheduleWithRetry,
} from "./jobs/readiness";
export { type ScheduleProbe, createScheduleProbe } from "./jobs/schedule-probe";
export {
  type SubmissionWorkerDeps,
  registerM41SubmissionWorker,
  runSubmissionDrain,
  scheduleM41Jobs,
} from "./jobs/submission-worker";
export {
  CLEARINGHOUSE_ENROLLMENT_ALERT,
  M41_ENROLLMENT_REPORT_EVENT,
  buildM41EnrollmentReportConsumer,
} from "./outbox-consumers/m23-enrollment-reported";
export {
  type M41RemittanceConsumerDeps,
  type M41RemittanceOutboxPort,
  type M41RemittanceSkipReason,
  buildM41RemittanceConsumer,
} from "./outbox-consumers/m25-remittance";
export { registerCommercialAckQuarantineRoutes } from "./routes/ack-quarantine.routes";
export type { CommercialBillingRouteDeps } from "./routes/commercial-billing.routes";
export { registerCommercialBillingRoutes } from "./routes/commercial-billing.routes";
export { type M41RouteServices, mountM41Routes } from "./routes/mount";
export { hasNonVoidCommercialClaimForPatientPayer } from "./seams/patient-payer-claim-reference";
export type {
  AuthorizationView,
  CommercialAuthorizationService,
  RecordAuthorizationInput,
} from "./services/authorization-service";
export { buildCommercialAuthorizationService } from "./services/authorization-service";
export type {
  AssembledCommercialClaim,
  CommercialClaimAssemblyService,
} from "./services/claim-assembly";
export { buildCommercialClaimAssemblyService, resolveCoverages } from "./services/claim-assembly";
export type { CommercialClaimLifecycleService, ReadyResult } from "./services/claim-lifecycle";
export { buildCommercialClaimLifecycleService } from "./services/claim-lifecycle";
export type { CommercialClaimReadService } from "./services/claim-read-service";
export { buildCommercialClaimReadService } from "./services/claim-read-service";
export {
  type ClaimSendGateInput,
  type ClaimSendGateResult,
  type SendGateReason,
  evaluateClaimSendGate,
} from "./services/claim-send-gate";
export {
  type CommercialClaimStatusInquiryReader,
  buildCommercialClaimStatusInquiryReader,
} from "./services/claim-status-inquiry";
export {
  type CommercialClaimStatusService,
  buildCommercialClaimStatusService,
} from "./services/claim-status-service";
export type { EnrollmentReportService } from "./services/enrollment-report-service";
export {
  buildEnrollmentReportService,
  recordEnrollmentReport,
} from "./services/enrollment-report-service";
export {
  type M41HistoricalEraAttemptCandidate,
  readM41HistoricalEraCandidates,
} from "./services/historical-era-candidates";
export {
  countQueuedCommercialSubmissions,
  countQueuedCommercialSubmissionsOn,
} from "./services/queued-count";
export {
  type CommercialClaimReader,
  buildCommercialClaimReader,
  registerM41PublishedSeams,
} from "./services/remittance-match-seam";
export type {
  CommercialRenderParties,
  CommercialRenderPorts,
  CommercialSubscriberIdentity,
  Render837iResult,
} from "./services/render-837i";
export { buildCommercial837iRenderer } from "./services/render-837i";
export { buildCommercialRenderPorts } from "./services/render-ports";
export {
  type CommercialClearinghouseBinding,
  type CommercialSubmissionService,
  type SendGateView,
  type SubmissionView,
  type TimelineView,
  buildCommercialSubmissionService,
} from "./services/submission-service";
export type {
  AssembleCommercialClaimInput,
  CommercialActor,
  CommercialAuditPort,
  CommercialClaimSeams,
  CommercialOutboxPort,
} from "./services/types";
