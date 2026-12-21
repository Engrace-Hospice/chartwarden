// apps/backend/src/modules/23-billing-medicare/jobs — M23 background-jobs adapter barrel (§4.8).
//
// The thin, infra-touching BullMQ wiring that turns the @chartwarden/billing PURE domain (the claim/noe/notr
// lifecycle reducers, the validation rule registry, the HIPPS/SIA/sequestration/TOB calculators, the
// control-number deriver) into running `Worker`s + the cron-schedule `Queue`s. @chartwarden/billing ships NO
// BullMQ catalog, so this folder holds BOTH the §4.8 queue catalog (`queues.ts`) AND the live `Worker`/`Queue`
// construction + processor logic (`m23-jobs.ts`). The composition root imports `registerM23DomainWorkers` /
// `registerM23LaunchWorkers` / `registerM23CronWorkers` / `scheduleM23Jobs` / `buildM23WorkerDeps` from here at
// boot. Nothing runs at import.

export {
  buildClaimPayerRouteStatus,
  buildClearinghouseContextPort,
  claimAccountReferenceFor,
} from "./clearinghouse-context";
export type { ClearinghouseContextPort, M23TransportDeps } from "./clearinghouse-submission";
export { buildDirectMacGateway, buildSubmissionControlNumberReader } from "./direct-mac-gateway";
export type {
  DirectMacGatewayOperationState,
  DirectMacGatewayReceiptStage,
  DirectMacGatewayReceiptV1,
  DirectMacNoticeAcknowledgmentProvenanceV1,
  DirectMacNoticeGatewayCapabilitiesV1,
  DirectMacNoticeGatewayCapabilityClass,
  DirectMacNoticeGatewayConformanceAttestation,
  DirectMacNoticeGatewayErrorCode,
  DirectMacNoticeGatewayHttpPort,
  DirectMacNoticeGatewayLookupV1,
  DirectMacNoticeGatewayReadiness,
  DirectMacNoticeGatewayRequestV1,
  DirectMacNoticeGatewayResponseV1,
  DirectMacNoticeReadinessEvidence,
  QualifiedDirectMacNoticeGateway,
  VersionedDirectMacNoticeGatewayClient,
} from "./direct-mac-notice-gateway-contract";
export {
  DIRECT_MAC_NOTICE_GATEWAY_CONFORMANCE_SUITE,
  DIRECT_MAC_NOTICE_GATEWAY_CONTRACT_VERSION,
  DIRECT_MAC_NOTICE_GATEWAY_PATHS,
  DirectMacNoticeGatewayError,
  buildDirectMacNoticeGatewayRequest,
  buildQualifiedDirectMacNoticeDispatchAdapter,
  classifyDirectMacNoticeGatewayCapability,
  createVersionedDirectMacNoticeGatewayClient,
  directMacNoticeGatewayReadiness,
  parseDirectMacNoticeAcknowledgmentProvenance,
  parseDirectMacNoticeGatewayCapabilities,
  parseDirectMacNoticeGatewayResponse,
  qualifyDirectMacNoticeGateway,
} from "./direct-mac-notice-gateway-contract";
export {
  ELIGIBILITY_FRESHNESS_DAYS,
  type HetsEligibilityPortDeps,
  type HetsProviderPort,
  type M23HetsConfig,
  buildHetsEligibilityPort,
  createM23HetsTransport,
  m23HetsConfigFromEnv,
} from "./hets-eligibility";
export {
  migrateLegacyValidationRunJobs,
  sweepLegacyValidationRunQueue,
} from "./legacy-validation-queue";
export {
  type ActiveOrgListPort,
  type ClaimSubmitJob,
  type ClaimSubmitRetryJob,
  type ClaimValidationRunnerPort,
  type EligibilityRefreshJob,
  type HetsEligibilityPort,
  type HetsEligibilityResult,
  type HetsHospiceHistory,
  type JobEnqueuePort,
  type M23ClaimSubmissionWorkerDeps,
  type M23WorkerDeps,
  type MacJurisdictionListPort,
  type MacPortalPort,
  type NoeSubmitJob,
  type NoticeWindowPort,
  type NotrSubmitJob,
  type Parsed277ca,
  type Parsed999,
  type RevalidateConsumerJob,
  type RevalidationTargetResolverPort,
  type ValidationRunJob,
  type WorkerAlertPort,
  type WorkerOutboxInput,
  type WorkerOutboxPort,
  type X12ClientPort,
  buildM23RevalidateEnqueuePort,
  buildM23SubmissionQueuePort,
  buildM23WorkerDeps,
  eligibilityParsedPayload,
  registerM23ClaimSubmissionWorkers,
  registerM23CronWorkers,
  registerM23DomainWorkers,
  registerM23LaunchWorkers,
  registerM23LegacyAckWorkers,
  registerM23NoticeSubmissionWorkers,
  registerM23PortalHealthWorker,
  registerM23TransportAckWorkers,
  registerM23WatchCronWorkers,
  runBaaExpiryWatch,
  scheduleM23Jobs,
  scheduleM23LaunchJobs,
  scheduleM23TransportAckJobs,
  scheduleM23WatchJobs,
  unboundWorkerPort,
} from "./m23-jobs";
export {
  buildClaimValidationRunner,
  buildM23ValidationRunner,
  buildM23WorkQueueEnqueuePort,
  buildNoticeWindowPort,
  m23WorkerActor,
} from "./m23-worker-ports";
export {
  type MacJurisdictionOrgSource,
  type OrgMacJurisdictionReader,
  buildDrizzleOrgMacCredentialReader,
  buildDrizzleOrgMacJurisdictionReader,
  buildMacFeedConfiguredReader,
  buildMacJurisdictionLister,
} from "./mac-jurisdictions";
export {
  type M23CronQueueName,
  type M23QueueName,
  type M23QueueParam,
  M23_CRON_QUEUES,
  M23_IDEMPOTENCY_KEYS,
  M23_JOB_SCHEDULES,
  M23_QUEUES,
  M23_QUEUE_PARAMS,
} from "./queues";
