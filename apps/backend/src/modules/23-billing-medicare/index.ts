// apps/backend/src/modules/23-billing-medicare — Module 23 (Billing — Medicare) backend surface.
//
// The public boot surface the composition root (apps/backend/src/index.ts) imports to wire M23 at boot,
// mirroring the M27/M30/M33/M34 NN-module/index.ts precedent. P1 ships the CONTRACT surfaces only: the §4.10
// outbox-event catalog and the §4.6 contributed permission keys. The §4.7 ABAC predicate resolvers, the
// §4.1 route mount, the §4.8 BullMQ workers (claim/NOE/NOTR submit + retry, 999/277CA ack pulls, eligibility
// refresh, NOE/NOTR window-watch, MAC-portal health, the revalidate consumer), the §3.7 eraser registration,
// and the Drizzle-backed services land in P2/P3 (the M27 backend index is the shape this grows into).
//
// NB the §4.3 published reader seams (ClaimReader / ClaimDayProjectionProvider / ClaimSubmissionReader /
// ClaimMetricsProvider / MacCredentialAdmin) + the §4.4 consumed-seam bundle (M5/M6/M8/M18 readers, the M26
// CapProjectionProvider forward-seam deny-stub, M22/M36/M38/M40 seams, and the self-published
// `@chartwarden/x12-837-client` X12WorkerClient) live in `@chartwarden/billing` / `@chartwarden/x12-837-client`. They are
// NOT wired into the M1 SeamRegistry here yet because M23's seam names are not yet members of the M1
// `SeamContracts` / `REQUIRED_SEAMS` (M1-owned); until then M23 is reachable cross-module via its §4.10 outbox
// events (the D2 outbox-only posture). Nothing here runs at import; the composition root opts M23 in at boot.
//
// AI-BLOCK (D13): Module 32 cannot create/modify/witness/resolve any M23 row. The dependency-cruiser boundary
// (no `packages/ai-platform/*` import from this module or `packages/billing` / `packages/x12-837-client`) and
// the per-route `actor_kind='ai_*'` reject land alongside the route mount in P3.
import { M23_OUTBOX_EVENTS } from "./events-by-m23";
import { M23_CONTRIBUTED_PERMISSIONS, M23_PERMISSION_KEY_LIST } from "./permission-keys";

// §4.10 — the M23 outbox-event catalog (the dispatcher validates each `m23.*` publish against it). The
// composition root merges this into the platform event catalog at boot (the M27/M30/M33/M34 precedent).
export { M23_OUTBOX_EVENTS } from "./events-by-m23";
export { hasNonVoidMedicareClaimForPatientPayer } from "./seams/patient-payer-claim-reference";
/** Owner-exported read-only Claim.MD submission evidence for M25 ERA identity resolution. */
export {
  readClaimMdEraSubmissionFacts,
  type ClaimMdEraSubmissionFact,
} from "./claimmd-identity/era-evidence-reader";
export {
  readM23HistoricalEraCandidates,
  readClaimMdEraCandidateEvidence,
  type HistoricalEraAttemptCandidate,
  type ClaimMdEraCandidateEvidence,
} from "./claimmd-identity/historical-era-candidates";
export {
  claimMdResponseCaptureEnabled,
  CLAIMMD_RESPONSE_CAPTURE_ENABLED_ENV,
} from "./claimmd-capture/config";
export {
  startClaimMdResponseCaptureWorker,
  CLAIMMD_RESPONSE_CAPTURE_INTERVAL_MS,
} from "./claimmd-capture/worker";
export { createClaimMdOperationalReader } from "./claimmd-capture/operational-reader";

// §4.6 — the twenty-eight permission keys M23 contributes to M3's catalog (the auth-package mirror-row
// projector consumes `M23_CONTRIBUTED_PERMISSIONS`; routes gate on these keys via requirePermission).
export {
  type M23ContributedPermissionKey,
  type M23PermissionKey,
  M23_CONTRIBUTED_PERMISSIONS,
  M23_PERMISSION_KEY_LIST,
} from "./permission-keys";

// §4.7 — the four ABAC predicate resolvers (`provider_entity_billing_scope`,
// `claim_in_billing_manager_caseload`, `override_role_eligible`, `regulatory_required_rule_protected`)
// M23 owns + registers into M3's named-predicate registry. `registerM23AbacPredicates` is invoked at boot by
// the composition root, idempotently; passing `{ db }` resolves owner facts via the Drizzle resolver under
// RLS. With no db handle it defaults to the fail-closed deny-stub (the M27 precedent).
export {
  type ReadingM23AbacDeps,
  type ReadingM23AbacResolver,
  type M23RegisteredAbacPredicate,
  M23_REGISTERED_ABAC_PREDICATES,
  ORG_WIDE_BILLING_SCOPE_ROLES,
  buildDrizzleM23AbacResolver,
  denyStubM23AbacResolver,
  registerM23AbacPredicates,
} from "./abac-predicates";

// §4.1 — the route plugins + the Drizzle-backed READ + WRITE route-service builders + the boot-time
// claim-assembly service. The composition root mounts these over the Drizzle services when a DB client is
// present (the M27 `mountM27Routes` precedent). The assembly service's cross-module reader seams are
// fail-closed deny-stubs at boot (RULE 4) until they register in the M1 SeamRegistry.
export {
  type M23CombinedRouteService,
  type M23RouteServices,
  type M23ReadRouteService,
  type M23WriteRouteService,
  type M23ReadServicePorts,
  type M23WriteServicePorts,
  type WriteOutboxPort,
  buildDrizzleM23ReadService,
  buildDrizzleM23WriteService,
  buildMacSecretCipherFromEnv,
  buildDrizzleRateTableService,
  buildDrizzleVisitChargeService,
  buildDrizzleWageIndexService,
  buildDrizzlePlatformAdminService,
  buildDrizzleNpiVerificationService,
  buildMacOnboardingCredentialPort,
  buildDrizzleSequestrationPolicyService,
  buildDrizzleEdiProfileService,
  buildDrizzleMedicareProviderRoutingService,
  buildClaimMdMedicareRoutingService,
  type ClaimMdMedicareRoutingService,
  type MedicareProviderRoutingService,
  buildNoeExceptionReviewService,
  type NoeExceptionReviewService,
  type NoeExceptionEvidenceReader,
  buildMedicareNoticeWorklistService,
  buildMedicareNoticeOperationalIssueEvaluator,
  buildDrizzleArtifactReadinessReader,
  type MedicareNoticeWorklistService,
} from "./routes/index";
export {
  buildMedicareNoticeOperationalIssueService,
  type MedicareNoticeOperationalIssueService,
} from "./services/medicare-notice-operational-issues";
export { mountM23Routes } from "./routes/mount";
export {
  type Claim837iPartiesDeps,
  type ProviderBillingFacts,
  type SealedProviderFacts,
  buildClaim837iPartiesPortFactory,
  buildClaim837iProviderReader,
  buildDrizzleEdiProfileReader,
} from "./services/claim-837i-parties";
export {
  createMedicareNoticeRenderer,
  MedicareNoticeRenderHold,
  type MedicareNoticeArtifactStore,
  type MedicareNoticeKind,
  type MedicareNoticeRenderIdentity,
  type MedicareNoticeRenderIdentityStore,
  type MedicareNoticeRenderReservation,
  type MedicareNoticeSourceLoader,
  type RenderedMedicareNotice,
} from "./services/medicare-notice-renderer";
export { buildDrizzleMedicareNoticeRenderIdentityStore } from "./services/medicare-notice-render-identity-store";
export {
  buildDrizzleMedicareNoticeRenderArtifactStore,
  MedicareNoticeArtifactKeyUnavailableError,
} from "./services/medicare-notice-render-artifact-store";
export {
  createAuthoritativeMedicareNoticeSourceLoader,
  MEDICARE_NOTICE_MAPPER_VERSION,
  MEDICARE_NOTICE_MBI_DISCLOSURE_PURPOSE,
  type MedicareNoticeClinicalPort,
  type MedicareNoticeLoaderDeps,
  type MedicareNoticePersistencePort,
  type MedicareNoticeProviderFactsPort,
  type MedicareNoticeRoutePort,
} from "./services/medicare-notice-source-loader";
export {
  buildDrizzleMedicareNoticePersistence,
  buildDrizzleMedicareNoticeRoutePort,
} from "./services/medicare-notice-production-loader";
export {
  type PriorElectionClosure,
  type PriorLiveEndedStayPort,
  PriorElectionNotClosedError,
  priorElectionClosureForOrg,
} from "./services/prior-election-closure";
export {
  type M23BootAssemblyPorts,
  buildM23BootAssemblySeams,
  buildM23BootAssemblyService,
} from "./services/boot-assembly";
export type { ProviderCcnPort } from "./routes/write-service";

// §3.7 / §8.4 — the M4 destruction-registry `billing_record` eraser. Registered over the Phase-0 deny-stub by
// the composition root's `registerModuleErasers` hook; M23 cannot import the M1 bootstrap registry, so the
// `registerEraser` hook is INJECTED by the composition root (the eraser import-boundary note).
export {
  type BillingEraserDeps,
  type BillingSurveyorHoldProbe,
  type DrizzleBillingEraseStoreOptions,
  type RegisterEraserHook,
  BILLING_DATA_CLASS,
  createBillingEraser,
  createDrizzleBillingEraseStore,
  registerBillingErasers,
} from "./erasers/billing-eraser";

// §4.4 / §4.10 — the upstream outbox consumers (M5/M6/M8/M18/M40 LIVE; M25/M26 forward-seam deny-stubs). Like
// the former `registerM23Consumers` registrar is deleted (GAP-205, dead scaffolding); live topics bind
// through `./outbox-consumers/*`.
export {
  type M23ConsumerPorts,
  type M23UpstreamSubscription,
  M23_OUTBOX_SUBSCRIPTIONS,
  dispatchM23UpstreamEvent,
} from "./consumers/index";

// §4.8 — the LIVE BullMQ worker/cron boot surface. The composition root constructs the §4.8 work-queue
// Workers + the cron consumers + the repeatable cron-schedule Queues over the injected Valkey connection,
// binding only `{ connection, db }`; every infra/seam/x12/portal port stays fail-closed-unbound at boot
// (RULE 4 — the typed thunks throw only when a JOB RUNS, so boot stays green). Nothing here runs at import.
export {
  M23_CRON_QUEUES,
  type M23CronQueueName,
  M23_IDEMPOTENCY_KEYS,
  M23_JOB_SCHEDULES,
  type M23QueueName,
  type M23QueueParam,
  M23_QUEUE_PARAMS,
  M23_QUEUES,
  type M23WorkerDeps,
  type M23ClaimSubmissionWorkerDeps,
  buildM23WorkerDeps,
  buildM23SubmissionQueuePort,
  buildM23RevalidateEnqueuePort,
  registerM23CronWorkers,
  registerM23DomainWorkers,
  registerM23ClaimSubmissionWorkers,
  registerM23NoticeSubmissionWorkers,
  registerM23TransportAckWorkers,
  registerM23LegacyAckWorkers,
  sweepLegacyValidationRunQueue,
  registerM23PortalHealthWorker,
  registerM23LaunchWorkers,
  registerM23WatchCronWorkers,
  runBaaExpiryWatch,
  scheduleM23Jobs,
  scheduleM23LaunchJobs,
  scheduleM23WatchJobs,
  scheduleM23TransportAckJobs,
  buildClaimValidationRunner,
  buildM23ValidationRunner,
  buildM23WorkQueueEnqueuePort,
  buildNoticeWindowPort,
  buildDrizzleOrgMacCredentialReader,
  buildDrizzleOrgMacJurisdictionReader,
  buildMacFeedConfiguredReader,
  buildClaimPayerRouteStatus,
  claimAccountReferenceFor,
  buildClearinghouseContextPort,
  buildDirectMacGateway,
  buildSubmissionControlNumberReader,
  type ClearinghouseContextPort,
  type M23TransportDeps,
  buildMacJurisdictionLister,
  buildHetsEligibilityPort,
  createM23HetsTransport,
  m23HetsConfigFromEnv,
  type HetsProviderPort,
  type M23HetsConfig,
} from "./jobs/index";
export {
  M23_CLAIMMD_WEBHOOK_JOB_ID,
  M23_NPI_VERIFICATION_JOB_ID,
  M23_PLATFORM_JOB_ID,
  wireM23Tenancy,
} from "./wiring";
export { buildClaimValidationContextPort } from "./services/claim-validation-context-port";
export { buildClaimStateService } from "./services/claim-state-service";
export { buildClaimValidationService } from "./services/claim-validation-service";

export {
  createM23LaunchGateway,
  m23LaunchGatewayConfigFromEnv,
} from "./jobs/launch-gateway";
export type { M23LaunchGatewayConfig } from "./jobs/launch-gateway";
export {
  DIRECT_MAC_NOTICE_GATEWAY_CONFORMANCE_SUITE,
  DIRECT_MAC_NOTICE_GATEWAY_CONTRACT_VERSION,
  DIRECT_MAC_NOTICE_GATEWAY_PATHS,
  classifyDirectMacNoticeGatewayCapability,
  DirectMacNoticeGatewayError,
  buildDirectMacNoticeGatewayRequest,
  buildQualifiedDirectMacNoticeDispatchAdapter,
  createVersionedDirectMacNoticeGatewayClient,
  directMacNoticeGatewayReadiness,
  parseDirectMacNoticeAcknowledgmentProvenance,
  parseDirectMacNoticeGatewayCapabilities,
  parseDirectMacNoticeGatewayResponse,
  qualifyDirectMacNoticeGateway,
} from "./jobs/direct-mac-notice-gateway-contract";
export type {
  DirectMacNoticeAcknowledgmentProvenanceV1,
  DirectMacNoticeGatewayCapabilitiesV1,
  DirectMacNoticeGatewayCapabilityClass,
  DirectMacNoticeGatewayConformanceAttestation,
  DirectMacNoticeGatewayLookupV1,
  DirectMacNoticeGatewayReadiness,
  DirectMacNoticeReadinessEvidence,
  DirectMacNoticeGatewayRequestV1,
  DirectMacNoticeGatewayResponseV1,
  QualifiedDirectMacNoticeGateway,
  VersionedDirectMacNoticeGatewayClient,
} from "./jobs/direct-mac-notice-gateway-contract";

export {
  buildM23OutboxBackedSubmissionGate,
  buildM23SubmissionRequestConsumer,
  buildM23WorkRequestConsumer,
  M23_SUBMISSION_REQUEST_EVENTS,
} from "./outbox-consumers/submit-requests";

// F-106 — M23's live NOE-draft consumer: the first writer `noe_record` has ever had.
export {
  type M23NoeDraftConsumerDeps,
  M23_NOE_DRAFT_CONSUMER,
  NOE_FILING_WINDOW_DAYS,
  buildM23NoeDraftConsumer,
  noeWindowTargetAt,
} from "./outbox-consumers/m6-election-period-started";

// F-107 — M23's live NOTR-draft consumer: the first writer `notr_record` has ever had.
export {
  type M23NotrDraftConsumerDeps,
  M23_NOTR_DRAFT_CONSUMER,
  M23_NOTR_TRIGGER_BY_EVENT,
  NOTR_FILING_WINDOW_DAYS,
  buildM23NotrDraftConsumer,
  notrWindowTargetAt,
  planNotrDraft,
} from "./outbox-consumers/m6-notr-triggers";

// The receiving hospice's Medicare transfer notice (TOB 8xC): the draft consumer off `m6.transfer.created`
// direction `in`, and the worklist service (confirm prior billing / submit / cancel / correct / void / redraft).
export {
  type M23TransferNoticeDraftConsumerDeps,
  type TransferInFacts,
  type TransferInFactsResolver,
  M23_TRANSFER_NOTICE_DRAFT_CONSUMER,
  buildM23TransferNoticeDraftConsumer,
  planTransferNoticeDraft,
} from "./outbox-consumers/m6-transfer-in-notice";
export {
  type TransferNoticeService,
  type TransferNoticeView,
  TRANSFER_NOTICE_SUBMIT_QUEUE,
  buildTransferNoticeService,
} from "./services/transfer-notice-service";

// ADR-0052 — the DDE work queue (human work tracking for Medicare Direct Data Entry) + its watchdog hook.
export {
  type DdeQueueService,
  type DdeItemView,
  buildDdeQueueService,
} from "./services/dde-queue-service";
export { buildDdeBeneficiaryPort } from "./services/dde-beneficiary";
// #793 — the DDE provider's daily change report ingest (cursor store + cron worker).
export { createDrizzleDdeChangeStore } from "./dde-change-store";
export {
  registerDdeDailyChangeWorker,
  scheduleDdeDailyChange,
} from "./jobs/dde-daily-change";
// #767 — the daily DDE queue aging alert (store + cron worker).
export { createDrizzleDdeAgingStore } from "./dde-aging-store";
export { registerDdeAgingAlertWorker, scheduleDdeAgingAlert } from "./jobs/dde-aging-alert";
export {
  type DdeNoticeAtRisk,
  type DdeWatchdogPort,
  buildDdeWatchdog,
} from "./services/dde-watchdog";

// GAP-037 — M23's live `m25.remittance.claim_*` consumer: the 835 → claim-adjudication feedback loop.
export {
  buildM23RemittanceConsumer,
  M23_REMITTANCE_CONSUMER,
} from "./outbox-consumers/m25-remittance";

// F-153 (#248) — the §4.8 `revalidate.consumer` producer side: six live bindings for the M6/M8 facts that
// can re-open a VALIDATING/READY claim's validation.
export {
  type M23RevalidateTriggerConsumerDeps,
  type M23RevalidateTriggerEventName,
  M23_REVALIDATE_TRIGGER_EVENTS,
  buildM23RevalidateTriggerConsumerFor,
  buildM23RevalidateTriggerConsumers,
  type RevalidateEnqueuePort,
} from "./outbox-consumers/m23-revalidate-triggers";
export { buildDrizzleRevalidationTargetResolver } from "./outbox-consumers/m23-revalidation-target-resolver";
// F-162 (#248) — the seventh revalidate-trigger: m18.evv.late_check_resolved, resolved through an
// injected M8 visitId→encounterId port (see the file for why this needed a new M8 seam function first).
export {
  M23_LATE_CHECK_RESOLVED_EVENT,
  type M23LateCheckResolvedConsumerDeps,
  type M8EncounterIdsForVisitsReader,
  buildM23LateCheckResolvedConsumer,
} from "./outbox-consumers/m18-late-check-resolved";

// §4.4 — the M23→M27 cost-report published seam (PatientDaysProvider): the billed-and-accepted patient-day
// census the cost-report Worksheet-D reconciliation reads. The composition root registers it into the M1
// SeamRegistry in `wireModuleSeams` (the M26 `registerM26PublishedSeams` precedent — M23's first M1 publish).
export {
  type PatientDaysProvider,
  buildM23PatientDaysProvider,
  registerM23PublishedSeams,
} from "./cost-report-seams";

// §D13 — the AI-block surfaces: the boot validator over M32's prompt-template registry (empty-safe, NOT
// boot-wired — no precedent module wires one; exported + tested directly), the owned-table matcher, the
// only-admitted read-only `validation_ai_advisory` reader seam + its deny-stub, and the AI-governance audit
// channel classifier. The per-route `actor_kind='ai_*'` reject lives in ./routes/actor.ts; the import
// boundary is the `m23-billing-no-ai-platform` dependency-cruiser rule.
export {
  type AiAdvisoryReader,
  type BillingAiPromptRegistryPort,
  type BillingAuditChannel,
  type M23OwnedTableFamily,
  type PromptTemplateDescriptor,
  type PromptTemplateRegistry,
  type ValidationAiAdvisoryDto,
  ADVISORY_DISPLAY_EVENT_TYPE,
  AiBlockViolationError,
  M23_OWNED_TABLE_EXACT,
  M23_OWNED_TABLE_FAMILIES,
  auditChannelForBillingEvent,
  buildAdvisoryDisplayAuditEvent,
  denyAiAdvisoryReader,
  outputTypeTargetsBilling,
  validateAiBlockForBilling,
  validateBillingAiBlockAtBoot,
} from "./ai-block";

/**
 * Boot-contract accessor — returns the §4.10 + §4.6 contract surfaces for boot-catalog UPSERT convenience
 * (the M27 precedent). The composition root imports `M23_OUTBOX_EVENTS` + the permission catalog directly;
 * this helper keeps a single named accessor for tests/tooling.
 */
export function getM23BootContracts() {
  return {
    outboxEvents: M23_OUTBOX_EVENTS,
    contributedPermissions: M23_CONTRIBUTED_PERMISSIONS,
    permissionKeyList: M23_PERMISSION_KEY_LIST,
  } as const;
}

// ADR-0053 amendment ("build it"): an operator's BAA revoke -> M36 alert to the tenant + platform-ops notice on every revoke.
export {
  M23_BAA_REVOKED_EVENT,
  type M23BaaRevokedDeps,
  buildM23BaaRevokedConsumer,
} from "./outbox-consumers/baa-revoked";

// Owner decision (round 2, Q4): the late external NOE / NOTR filing event -> M36 alert + platform-ops notice.
export {
  M23_NOTICE_FILED_LATE_EVENTS,
  type M23NoticeFiledLateDeps,
  buildM23NoticeFiledLateConsumer,
} from "./outbox-consumers/notice-filed-externally-late";

// F-164 (#248) — the m25.taxonomy.unmapped_code_observed consumer, M23's last originally
// `handlers-unbound` pair: the §11.A/D13 30-day rolling occurrence tracker + threshold alert.
export {
  M23_TAXONOMY_UNMAPPED_CODE_OBSERVED_ALERT_CODE,
  M23_TAXONOMY_UNMAPPED_CODE_OBSERVED_EVENT,
  type M23TaxonomyUnmappedCodeConsumerDeps,
  buildM23TaxonomyUnmappedCodeObservedConsumer,
} from "./outbox-consumers/m25-taxonomy-unmapped-code-observed";

export {
  MedicareNoticeDispatchHold,
  type MedicareNoticeDispatchHoldCode,
  type MedicareNoticeDispatchIdentity,
  type MedicareNoticeDispatchReservation,
  type MedicareNoticeDispatchStateMachine,
  buildMedicareNoticeDispatchStateMachine,
} from "./services/medicare-notice-dispatch";
