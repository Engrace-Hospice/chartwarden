// apps/backend/src/modules/29-external-interfaces — the External Interfaces backend module (M29).
//
// M29-T03 lands the feed onboarding lifecycle (§2.2 `external_feed` FSM), the M40 BAA gate (D16), the
// credential rotation planner, and the MLLP listener lifecycle (§4.11: framing, per-connection ACK/NAK,
// the listener-down circuit breaker, the supervisor orchestration, and the real TLS listener registry).
// M29-T04 lands the inbound ADT domain (§4.6/§4.12): the ADT segment projection, the deterministic
// five-level patient-match cascade (D6), the cascade-outcome router, and the propose-then-review proposal
// lifecycle (§2.2/§4.1.2 — builder, decision core, review FSM) whose accept event closes the M5/M6 deny-stubs.
// M29-T05 lands the inbound ORU lab domain (§4.6 D7/D8). M29-T06 lands the outbound ORM^O01 sender (§4.12,
// W-XI-07..09): the pure ORM^O01 wire builder, the BAA-gated dispatch planner (fail-closed pre-persist), the
// ACK-correlation core (AA→transmitted / AR→failed no-retry / AE→retryable / orphan-discard), and the D9
// retry/DLQ policy — closing the M11 `hl7_orm` outbound forward-seam via `m29.lab_order.transmitted` /
// `m29.lab_order.transmission_failed`. Every core is PURE / IO-injected; the ORU/ORM ingest sinks, the seam
// bindings, and the operator/clinician routes land in T07–T09. Xero GL / Gusto payroll stay Phase-2
// (XI_ACCOUNTING_GL_FLAG OFF).
//
// M29-T08 adds the HTTP surface: the §4.1 operator routes + §4.2 clinician routes over the Drizzle route
// store (+ in-memory for tests), the twenty-one §4.7 permission keys, the six §4.8 ABAC predicates + their
// Drizzle resolver, and the five §4.4 published seams over the Drizzle published-seam store.

export {
  HL7_OWNER_MODULE_WRITE_PERMISSION,
  type M29AbacDeps,
  type M29AbacResolver,
  type M29RegisteredAbacPredicate,
  M29_ABAC_PREDICATES,
  buildM29AbacPredicates,
  denyStubM29AbacResolver,
  registerM29AbacPredicates,
} from "./abac-predicates";
export {
  type M29AbacDrizzleDeps,
  type M29CaseloadPort,
  type M29EffectivePermissionReader,
  buildDrizzleM29AbacResolver,
} from "./abac-resolver-drizzle";
// task-11 — the §4.10 outbox surface: the event catalog + the store's publish port (structural).
export { M29_OUTBOX_EVENTS } from "./events-by-m29";
export {
  type BaaGateDecision,
  type BaaGateRefuseReason,
  ExternalFeedBaaRefusedError,
  type ExternalInterfaceBaaGate,
  type ExternalInterfaceBaaResult,
  decideBaaGate,
  evaluateFeedActivationBaaGate,
} from "./feed/baa-gate";
export {
  type CredentialRotationPlan,
  type CredentialRotationRow,
  EXTERNAL_FEED_CREDENTIAL_INITIAL_STATUS,
  canRetireCredential,
  planCredentialRotation,
} from "./feed/credential-lifecycle";
export {
  EXTERNAL_FEED_INITIAL_STATUS,
  EXTERNAL_FEED_TERMINAL_STATUSES,
  EXTERNAL_FEED_TRANSITIONS,
  canExternalFeedTransition,
  externalFeedCoApprovalSatisfied,
  externalFeedEdgeBindsListener,
  externalFeedEdgeRequiresComplianceCoApproval,
  externalFeedServePosture,
  externalFeedTransition,
} from "./feed/lifecycle";
// ── M29-T04: inbound ADT — projection · match cascade · outcome routing · proposal lifecycle ─────────────
export {
  type AdtAddress,
  type AdtIdentifier,
  type AdtPatientCandidate,
  type AdtVisitContext,
  HL7_DEFAULT_SEPARATORS,
  type Hl7Separators,
  type ProjectedAdt,
  extractSsnLast4,
  hl7DateToIso,
  projectAdt,
  readSeparators,
  splitSegments,
} from "./inbound/hl7-adt-projection";
// ── M29-T05: inbound ORU labs — projection · terminology · SUD · abnormal · resolve · attach planning ─────
export {
  type ProjectedObr,
  type ProjectedObx,
  type ProjectedOru,
  projectOru,
} from "./inbound/hl7-oru-projection";
// GAP-086 — the real MLLP listener process + inbound parse worker.
export {
  INBOUND_SEAL_SCHEME_ENV,
  type InboundCipher,
  type InboundCipherOptions,
  type InboundTenantKeyProvider,
  createInboundCipher,
  inboundSealSchemeFromEnv,
  isSealedEnvelope,
} from "./inbound/inbound-crypto";
export {
  type M29InboundSeamPorts,
  SUD_TEST_LOINC_VALUE_SET,
  buildM29InboundSeamPorts,
} from "./inbound/inbound-seam-ports";
export {
  computeAbnormalSummary,
  isCriticalFlagSet,
  mapAbnormalFlag,
  selectValueFlag,
} from "./inbound/lab-abnormal";
export {
  type LabAbnormalFlagPayload,
  type LabAttachInput,
  type LabAttachPlan,
  type LabAttachedPayload,
  type LabOutboxEvent,
  type LabPdfHandshakePayload,
  type LabReceivedPayload,
  type LabUnmatchedPayload,
  SUD_REDACTED_SENTINEL,
  planLabAttach,
} from "./inbound/lab-attach-planner";
export {
  type LabOrderPort,
  type LabPatientResolution,
  type LabResolveDeps,
  type LabResolveInput,
  resolveLabPatient,
} from "./inbound/lab-patient-resolver";
export {
  type LabConsentPort,
  type LabSudDecision,
  type LabSudDeps,
  type LabSudInput,
  type LabSudTerminologyPort,
  decideLabSudRedaction,
} from "./inbound/lab-sud-redaction";
export {
  type LabTerminologyPort,
  type TerminologyCheckInput,
  classifyObservationTerminology,
} from "./inbound/lab-terminology";
export {
  type CascadeDeps,
  type CascadeInput,
  type CascadeLog,
  type CascadePid,
  L4_CONFIDENCE,
  L5_CONFIDENCE,
  type MatchOutcome,
  isValidSsnLast4,
  matchPatient,
} from "./inbound/match-cascade";
export {
  type ExtractedPdf,
  OBX_ENCAPSULATED_DATA_TYPE,
  decodeEncapsulatedPdf,
  extractPdfAttachments,
} from "./inbound/obx-pdf";
export {
  type CascadeMessageContext,
  type CascadeMessageProjection,
  type CascadeNoMatchPayload,
  type CascadeResolvedCandidatePayload,
  type CascadeResolvedConfidentPayload,
  type CascadeResolvedEvent,
  projectCascadeForMessage,
  routeCascadeOutcome,
} from "./inbound/outcome-router";
export {
  PARSE_MAX_ATTEMPTS,
  PROPOSAL_REVIEW_SLA_MS,
  ParseRejected,
  type ParseSweepDeps,
  type ParseWorkerDeps,
  type SweepResult,
  runParseSweep,
  runParseSweepForOrg,
  startParseWorker,
} from "./inbound/parse-worker";
export {
  type BuildAckInput,
  type InboundAckDisposition,
  buildAckFrame,
  buildAckMessage,
} from "./listener/ack";
export {
  LISTENER_DOWN_THRESHOLD_FLOOR_MS,
  type ListenerCircuitDecision,
  type ListenerCircuitInput,
  type ListenerCircuitState,
  type ListenerProbeResult,
  evaluateListenerCircuit,
} from "./listener/circuit-breaker";
export {
  MLLP_READ_TIMEOUT_MS,
  type MllpConnectionDeps,
  type MllpIngestSink,
  type MllpSocket,
  handleMllpConnection,
  isSenderAllowed,
  processInboundFrame,
} from "./listener/connection";
export {
  CredentialLoadError,
  createCredentialLoader,
  parseCredentialBundle,
} from "./listener/credential-loader";
export { createDrizzleFeedLoader } from "./listener/feed-loader";
// GAP-043 - the worker-role listener-health watcher (decides listener_down where it survives the listener dying).
export {
  type FeedHealthWatchDeps,
  type FeedWatchStore,
  HEARTBEAT_STALE_MS,
  type WatchedFeed,
  decideFeedWatch,
  runFeedHealthWatch,
} from "./listener/health-watch";
export {
  M29_FEED_HEALTH_WATCH_QUEUE,
  registerM29FeedHealthWatchWorker,
  resolveFeedHealthWatchConfig,
  scheduleM29FeedHealthWatchJob,
} from "./listener/health-watch-job";
export { createDrizzleFeedWatchStore } from "./listener/health-watch-store-drizzle";
export {
  type TlsCredentialMaterial,
  type TlsListenerRegistryDeps,
  createTlsListenerRegistry,
} from "./listener/index";
export { createDrizzleIngestSinkFactory, summarizeInboundSegments } from "./listener/ingest-sink";
export {
  MLLP_CR,
  MLLP_FS,
  MLLP_VT,
  MllpFrameBuffer,
  MllpFramingError,
  MllpMshParseError,
  type MshEnvelope,
  encodeMllpFrame,
  parseMshEnvelope,
  sha256Hex,
} from "./listener/mllp-framing";
export {
  LISTENER_RECONCILE_INTERVAL_MS,
  type ListenerAlertPort,
  type ListenerProcessDeps,
  type ListenerProcessHandle,
  type ReconcileSummary,
  startListenerProcess,
} from "./listener/process";
export { parseQuietWindows } from "./listener/quiet-window";
export {
  type FeedBootOutcome,
  LISTENER_DRAIN_DEADLINE_MS,
  type ListenerRegistryPort,
  type SupervisorAlert,
  type SupervisorBootSummary,
  type SupervisorDeps,
  type SupervisorFeedDescriptor,
  bootFeedListeners,
  drainAndShutdown,
  feedBindsInboundListener,
  handleFeedActivated,
  handleFeedStopped,
  startFeedListener,
} from "./listener/supervisor";
export { probeTcpPort } from "./listener/tcp-probe";
export {
  type NppesManualSyncTrigger,
  type NppesSyncJobData,
  type NppesSyncWorkerDeps,
  buildNppesManualSyncTrigger,
  buildNppesSyncOrchestrator,
  registerNppesSyncWorker,
  runNppesSyncJob,
  scheduleNppesSyncJob,
} from "./nppes/cron-workers";

// ── M29-T07: NPPES sync — Luhn validate · API projection · rate limiter · client · cache diff · orchestrator ─
export { isValidNpi } from "./nppes/npi-validate";
export {
  type HttpFetch,
  type HttpFetchInit,
  type HttpFetchResponse,
  NppesClient,
  type NppesClientConfig,
  type NppesFetchPort,
  RetryableHttpError,
} from "./nppes/nppes-client";
export {
  type NppesOutboxPublishPort,
  type NppesOutboxSinkDeps,
  buildNppesOutboxSink,
} from "./nppes/outbox-sink";
export {
  type CacheUpsertDecision,
  type CachedProviderView,
  type ProviderCachePort,
  buildProviderRow,
  decideCacheUpsert,
  toSnapshot,
} from "./nppes/provider-cache";
export { RateLimiter, type RateLimiterConfig } from "./nppes/rate-limiter";
export {
  type NppesAddress,
  type NppesApiRawResult,
  type NppesApiResponse,
  type NppesBasic,
  type NppesFetchResult,
  type NppesIdentifier,
  type NppesIndividualProvider,
  type NppesTaxonomy,
  classifyNppesResponse,
  primaryTaxonomyCode,
  projectProvider,
} from "./nppes/response-projection";
export { NPPES_SYNC_SCHEDULE, type NppesSyncSchedule } from "./nppes/schedule";
// GAP-045 — the boot-side halves the orchestrator was always missing: the three Drizzle ports, the
// platform-wide outbox sink, and the BullMQ worker + nightly repeatable + manual-trigger enqueue.
export {
  createDrizzleNppesProviderCache,
  createDrizzleNppesSyncRunStore,
  lastCompletedNppesSyncAt,
} from "./nppes/stores-drizzle";
export type {
  NppesOutboxEvent,
  NppesOutboxSink,
  NppesProviderSnapshot,
  ProviderDeactivatedPayload,
  ProviderSyncedPayload,
  SyncRunCompletedPayload,
  SyncRunFailedPayload,
  SyncRunStartedPayload,
} from "./nppes/sync-events";
export {
  NPPES_CHECKPOINT_EVERY,
  NPPES_CIRCUIT_BREAKER_CONSECUTIVE_FAILURES,
  type NppesNpiSourcePort,
  NppesSyncOrchestrator,
  type NppesSyncRequest,
  type NppesSyncRunStorePort,
  NppesTenantTriggerRefusedError,
  type NppesTriggerScope,
  type SyncOrchestratorDeps,
  type SyncResult,
  type SyncRunCounts,
} from "./nppes/sync-orchestrator";
export {
  type AckCorrelationInput,
  type AckCorrelationResult,
  type AckStatusUpdate,
  type CorrelatedOutboundRow,
  type ParsedAck,
  correlateAck,
  parseAckMsa,
} from "./outbound/ack-correlation";
// ── M29-T08: outbound ORM dispatch worker (F-175/#248) — the real IO shell over T06's pure cores ──────────
export {
  OUTBOUND_SEAL_SCHEME_ENV,
  type OutboundPayloadCipher,
  type OutboundPayloadCipherOptions,
  type OutboundTenantKeyProvider,
  createOutboundPayloadCipher,
  outboundSealSchemeFromEnv,
} from "./outbound/dispatch-crypto";
export {
  ORM_SOURCE_KIND,
  type OutboundDispatchInput,
  type OutboundDispatchPlan,
  type OutboundRowDraft,
  outboundIdempotencyKey,
  planOutboundDispatch,
} from "./outbound/dispatch-planner";
export {
  M29_OUTBOUND_DISPATCH_CONSUMER,
  type OutboundAlertPort,
  type OutboundDispatchWorkerDeps,
  type OutboundRetrySweepDeps,
  buildM29OutboundDispatchConsumer,
  registerM29OutboundRetrySweepWorker,
  runOutboundRetrySweepOnce,
  scheduleM29OutboundRetrySweepJob,
} from "./outbound/dispatch-worker";
export {
  type FeedIdentityField,
  type FeedResolutionFailureReason,
  type FeedResolutionResult,
  OUTBOUND_SENDING_APPLICATION,
  type OutboundFeedCandidateRow,
  type OutboundFeedResolver,
  type ResolvedFeedTransport,
  type ResolvedOutboundFeed,
  type RetryFeedResolutionResult,
  buildDrizzleOutboundFeedResolver,
  selectOutboundFeed,
} from "./outbound/feed-resolver";
// F-188 — the read-only outbound/inbound evidence M11's attested recovery checks a `not_received_by_lab` against.
export { ormOutboundEvidenceForOrder } from "./outbound/order-dispatch-dedupe";
// ── M29-T06: outbound ORM — ORM^O01 builder · dispatch planning · ACK correlation · retry/DLQ policy ──────
export {
  type BuildOrmInput,
  type OrmEndpoint,
  type OrmSegmentSummary,
  buildOrmO01,
  escapeHl7,
  isoDateToHl7,
  isoToHl7Timestamp,
  summarizeSegments,
} from "./outbound/orm-o01";
export type {
  LabOrderTransmissionFailedPayload,
  LabOrderTransmissionFailureReason,
  LabOrderTransmittedPayload,
  OutboundAlert,
  OutboundAuditRecord,
  OutboundOutboxEvent,
} from "./outbound/outbound-events";
export {
  M29_OUTBOUND_CRON_QUEUES,
  M29_OUTBOUND_JOB_SCHEDULES,
  M29_OUTBOUND_QUEUE_PARAMS,
  M29_OUTBOUND_RETRY_SWEEP_BATCH_SIZE,
} from "./outbound/queues";
export { type FeedRateLimiter, createFeedRateLimiter } from "./outbound/rate-limiter";
export { resolveOutboundBaaResult } from "./outbound/resolve-baa";
export {
  OUTBOUND_BACKOFF_MS,
  OUTBOUND_MAX_ATTEMPTS,
  type RetryDecision,
  type RetryDecisionInput,
  type RetryOutboundRow,
  type RetryStatusUpdate,
  decideRetry,
} from "./outbound/retry-policy";
// F-201 — the two M29 facts M11's stuck-order recovery is injected with (BAA gate + the feed a held order went to).
export { ormOutboundFeedsForOrders, outboundBaaCleared } from "./outbound/stuck-order-support";
// F-165 (#248) — `m5.patient.deceased` → freeze every still-pending `hl7_inbound_proposal` for the
// decedent (see the file header for what this does NOT build: the real-time post-death A01/A04 refusal).
export {
  type M29PatientDeceasedConsumerDeps,
  M29_PATIENT_DECEASED_CONSUMER,
  buildM29PatientDeceasedConsumer,
} from "./outbox-consumers/m5-patient-deceased";
export {
  type M29ContributedPermissionKey,
  type M29PermissionKey,
  M29_CONTRIBUTED_PERMISSIONS,
  M29_PERMISSION_KEY_LIST,
  M29_STEP_UP_PERMISSION_KEYS,
} from "./permission-keys";
export {
  type AcceptCommand,
  type DeferCommand,
  type ProposalAcceptedPayload,
  ProposalAlreadyDecidedError,
  type ProposalDecisionCommand,
  type ProposalDecisionResult,
  type ProposalDecisionUpdate,
  type ProposalExpiredPayload,
  ProposalRejectRationaleRequiredError,
  type ProposalRejectedPayload,
  type ProposalSnapshot,
  type RejectCommand,
  decideProposal,
  expireProposal,
} from "./proposals/decision";
export {
  HL7_INBOUND_PROPOSAL_INITIAL_STATUS,
  HL7_INBOUND_PROPOSAL_TERMINAL_STATUSES,
  HL7_INBOUND_PROPOSAL_TRANSITIONS,
  canDecideProposal,
  canHl7InboundProposalTransition,
  hl7InboundProposalTransition,
  hl7ProposalReviewPosture,
} from "./proposals/lifecycle";
export {
  type AdtMessageType,
  MESSAGE_TYPE_ROUTING,
  type MessageTypeRouting,
  type NoMatchBehavior,
  isSupportedAdt,
} from "./proposals/message-type-routing";
export {
  type BuildProposalInput,
  type ProposalCreatedPayload,
  type ProposalPlan,
  type RoutingDroppedPayload,
  planProposal,
} from "./proposals/proposal-builder";
export {
  type M29RouteServices,
  type M29Store,
  M29StoreError,
  type NppesSyncTriggerPort,
  createDrizzleM29Store,
  createInMemoryM29Store,
  mountM29Routes,
} from "./routes/index";
export type {
  DrizzleM29StoreDeps,
  M29WriteOutboxPort,
} from "./routes/store-drizzle";
export {
  type M29PublishedSeamDeps,
  type M29PublishedSeamStore,
  createDrizzleM29PublishedSeamStore,
  registerM29PublishedSeams,
} from "./seams/index";
export { M29_PLATFORM_JOB_ID, wireM29Tenancy } from "./wiring";
