// @chartwarden/messaging — Secure Messaging & Alerts (Module 36).
//
// Public surface of the package. M36-T01 ships the `channel_kind` discriminator (§2.3) and
// the type-level mirror of the §3.2 enum surface — the shared kind/enum types every later
// task builds on. M36-T04 adds the pure resolution & fan-out engine (§2.1; re-exported below).
// The Drizzle schema (M36-T02) and RLS/audit triggers (M36-T03) landed; M36-T05 adds the
// alert-payload catalog + Foundation Registry (§3.11–3.12) and the platform-default alert-rule
// seed (§3.10). The MessagingProvider/AlertEmitter seams + PHI sanitization wrapper (M36-T06),
// routes (M36-T07), realtime/jobs/webhook/cache (M36-T08), cross-module composition (M36-T09),
// and screens/eraser (M36-T10) land in their own tasks.

// M36 WP 4.2 acknowledgment-request aggregate - pure state machine and deadline rules
export * from "./ack-requests/ack-rules";
export * from "./ack-requests/ack-timer-rules";
export type { AlertPayloadCatalogViolation, AlertPayloadRegistry } from "./alert-payloads";
// ── M36-T05 alert-payload catalog (Foundation Registry + boot gate) — §3.11–3.12 ──────────
export {
  AlertPayloadCollisionError,
  alertPayloadCatalogRows,
  assertAlertPayloadCatalogValid,
  buildAlertPayloadCatalog,
  createAlertPayloadRegistry,
  isRegisteredPayloadType,
  validateAlertPayloadCatalog,
} from "./alert-payloads";
export type {
  AttentionBehaviorPolicy,
  AttentionBusinessIdentity,
  AttentionBusinessSemantic,
  AttentionGroupingPolicy,
  AttentionLifecycleState,
  AttentionOccurrence,
  AttentionSeverity,
  ConservativeAttentionPolicy,
  ResolvedAttentionPolicy,
} from "./attention/attention-policy";
// NTF-R1 attention behavior policies and authorization-first pure projection.
export {
  ATTENTION_BEHAVIOR_POLICIES,
  ATTENTION_BUSINESS_SEMANTICS,
  createAttentionPolicyRegistry,
  resolveAttentionPolicy,
} from "./attention/attention-policy";
export type {
  AttentionGroupIdentity,
  AttentionProjectedItem,
  AttentionProjection,
  AttentionProjectionOptions,
  AttentionReadSnapshot,
} from "./attention/attention-projection";
export {
  applyAttentionReadSnapshot,
  captureAttentionReadSnapshot,
  pageAttentionHistory,
  paginateAttentionProjection,
  projectAttentionOccurrences,
} from "./attention/attention-projection";
export type { MessagingCache } from "./cache";
// ── M36-T08 cache & invalidation (§4.8) — key grammar + TTLs + in-memory cache ────────────────
export {
  MESSAGING_CACHE_TTL_SECONDS,
  createInMemoryMessagingCache,
  hashResolverArgs,
  recipientResolverKey,
  recipientResolverPrefix,
  roomMembershipKey,
  unreadCountKey,
} from "./cache";
// M36 WP 3.9 care-team sync - pure rules
export * from "./care-team";
export type {
  ComposedDispatchRequest,
  CompositionResolverPorts,
  CrossModuleComposerPorts,
  CrossModuleCompositionInput,
  CrossModuleCompositionResult,
  EffectiveNotificationTemplate,
  InMemoryComposerOptions,
  NotificationTemplateRow,
  RecordedComposedDispatch,
  RenderedTemplate,
  TenantTemplateOverlayRow,
} from "./compose";
// ── M36-T09 cross-module notification composition (§4.11, §3.13, ADR-0024) ─────────────────
// Composition + recipient resolution for the referral / critical-results / transmission-failure
// families moved from M14 to M36 (SD-017): load the `notification_template`, render from the
// source event payload, resolve recipients via the ADR-0024 resolvers, dispatch catalog-validated.
export {
  COMPOSITION_RESOLVER_NAMES,
  // ADR-0024 recipient resolvers (register onto M36's open registry without changing its core)
  COMPOSITION_RESOLVER_ROLE_KEYS,
  MissingTemplateVariableError,
  TemplateOverlayMismatchError,
  UnknownNotificationTemplateError,
  UnregisteredComposedPayloadError,
  // the composer + its in-memory boot/test seam
  composeAndDispatch,
  createInMemoryCrossModuleComposer,
  registerCompositionResolvers,
  renderTemplate,
  // template resolution + render (floor + tighten-only tenant overlay)
  resolveTemplate,
} from "./compose";
// ── FB-T05 message body envelope crypto (§3.4 / M36-F03) — per-tenant DEK seal/open + sha256 ───
export {
  type BodyEnvelopeScheme,
  type RingBodyDek,
  bodyEnvelopeScheme,
  deriveOrgDek,
  loadMessagingKek,
  messageBodySha256,
  openMessageBody,
  openMessageBodyRing,
  ringEnvelopeVersion,
  sealMessageBody,
  sealMessageBodyRing,
} from "./crypto";
export type {
  InMemoryMessagingEraseStore,
  MessagingEraseResult,
  MessagingEraseSeed,
  MessagingEraseStore,
  SeedCrossTenantRow,
  SeedMessage,
  SeedStructuralRow,
} from "./destruction";
// ── M36-T10 D9 tenant-offboarding destruction (§7.8) — DEK crypto-erase + structural delete ──
export {
  DekDestroyedError,
  createInMemoryMessagingEraseStore,
  eraseTenantMessaging,
} from "./destruction";
export type {
  ApnsOptions,
  ApnsRequest,
  ApnsResponse,
  ClaimedDelivery,
  DispatchOutcome,
  DispatchPorts,
  FakeTransportCall,
  FcmOptions,
  FcmServiceAccount,
  NativeDestination,
  NativePushProvider,
  OutOfBandTransport,
  OutOfBandTransportChannel,
  OutOfBandTransports,
  PostmarkAlertEmailOptions,
  ResolvedDestination,
  TransportSendRequest,
  TransportSendResult,
  TwilioSender,
  TwilioSmsOptions,
  TwilioVoiceOptions,
  VendorCallbackKind,
  VendorFetch,
  VendorTransition,
  WebPushOptions,
} from "./dispatch";
// ── GAP-101 out-of-band dispatch (§4.4 / §4.7) + vendor-callback reconcile (§4.9) — transport seams,
//    retry/backoff policy, the per-delivery dispatch decision and the idempotent status mapping ──────
export {
  DELIVERY_CLAIM_LEASE_MS,
  DELIVERY_SWEEP_BATCH_LIMIT,
  DELIVERY_SWEEP_INTERVAL_MS,
  NATIVE_EMERGENCY_ANDROID_CHANNEL,
  NATIVE_EMERGENCY_BODY,
  NATIVE_EMERGENCY_TITLE,
  NATIVE_PUSH_BODY,
  NATIVE_PUSH_TITLE,
  NATIVE_PUSH_TYPE,
  PUSH_TOKEN_UNREGISTERED,
  TRANSPORT_NOT_CONFIGURED,
  TransportError,
  backoffDelayMs,
  buildVapidAuthorization,
  canTransition,
  createApnsTransport,
  createDenyTransport,
  createDenyTransports,
  createFakeTransports,
  createFcmTransport,
  createPostmarkAlertEmailTransport,
  createPushRouter,
  createTwilioSmsTransport,
  createTwilioVoiceTransport,
  createWebPushTransport,
  dispatchClaimedDelivery,
  encodeNativeDestination,
  encryptWebPushPayload,
  hasAttemptsLeft,
  isValidNativePushToken,
  mapVendorStatus,
  parseFcmServiceAccount,
  parseNativeDestination,
  queueParametersFor,
  sendPostmarkEmail,
  sendTwilioSms,
} from "./dispatch";
export type { DraftKey, DraftView, MessageDraftService, SaveDraftInput } from "./drafts";
// WP 2.5 server-side drafts (interface + conflict rule shared with the backend's Drizzle impl).
export {
  MAX_DRAFT_BODY_LENGTH,
  MAX_DRAFT_REFERENCES,
  assertDraftWithinLimits,
  createInMemoryDraftService,
  decideDraftSave,
  draftConflictError,
  isEmptyDraft,
  isEmptySbar,
  sbarToStore,
} from "./drafts";
export * from "./escalation/shift-window";
// M36 WP 3.5 clinical handoffs - pure rules and tenant policy
export * from "./handoffs";
export type { AlertEmitter, RecipientResolver } from "./interfaces/alert-emitter";
export { NoEligibleAlertRecipientsError } from "./interfaces/alert-emitter";
export type {
  AnnouncementReader,
  AnnouncementReceiptPerson,
  AnnouncementReceiptView,
  AnnouncementService,
  CreateDepartmentChannelInput,
  DepartmentChannelKind,
} from "./interfaces/announcement-service";
// WP 2.9 — announcement receipts + department channels (its own service; the in-memory slice implements both).
export { RECEIPT_LIST_LIMIT } from "./interfaces/announcement-service";
export type {
  AttentionCounter,
  AttentionCounters,
  AttentionHistoryOccurrence,
  AttentionHistoryPage,
  AttentionInboxItem,
  AttentionInboxPage,
  AttentionPageAnchor,
} from "./interfaces/attention";
export type {
  AlertCategory,
  AlertOutcome,
  AlertPayloadSeverity,
  AlertRecipientResolver,
  AlertSeverity,
  ChannelKind,
  ChannelKindDescriptor,
  ChannelMemberRole,
  ChannelMemberSource,
  ChannelMembershipSource,
  ChannelRetentionClass,
  ChannelSubjectRequirement,
  DeliveryEndpointChannel,
  DeliveryEndpointProvider,
  DeliveryEndpointVerification,
  MessageAuthorKind,
  MessageBodyKind,
  MessageReceiptStatus,
  MessageStatus,
  NotificationChannel,
  NotificationStatus,
  PresenceStatus,
  SettledAlertOutcome,
} from "./interfaces/kinds";
export { CHANNEL_KINDS, CHANNEL_KIND_DESCRIPTORS } from "./interfaces/kinds";
// ── M36-T06 published seam CONTRACTS (§4.6) — the surfaces every consumer imports ─────────
export type {
  AttachmentInput,
  MessageAttachmentView,
  MessageReferenceInput,
  MessageReferenceKind,
  MessagingProvider,
  ResolvedMessage,
  ResolvedMessageReference,
} from "./interfaces/provider";
export type { MessageReactionPinService } from "./interfaces/reaction-pin";
// ── M36-T07 route-facing application service (§4.1–4.2) — the surface the REST inventory uses ─
export type {
  AlertInboxItem,
  AlertRulePatch,
  AlertRuleView,
  CareTeamConversation,
  ChannelDetail,
  ChannelLastMessage,
  ChannelMemberView,
  ChannelSummary,
  DeliveryEndpointInput,
  DeliveryEndpointView,
  DmEligibleStaffMember,
  MentionCandidate,
  MentionNonMember,
  MessagingRouteService,
  NotificationPreferencesInput,
  NotificationPreferencesView,
  ValidatedClinicalLinkInput,
} from "./interfaces/route-service";
export type {
  DlqAuditRecord,
  DlqLanding,
  HashMismatchEvent,
  HashVerifyPorts,
  HashVerifyRunResult,
  HashVerifySampleRow,
  MessageHoldCriteria,
  MessageHoldFacts,
  MessagingQueueName,
  QueueBackoff,
  QueueParameters,
  RetentionCandidate,
  RetentionScanPlan,
} from "./jobs";
// ── M36-T08 jobs (§4.4 / §4.4.1) — queue catalog + parameters + pure processors ───────────────
export {
  MESSAGING_JOB_SCHEDULES,
  MESSAGING_QUEUES,
  MESSAGING_QUEUE_PARAMETERS,
  buildDlqAuditRecord,
  createInMemoryHashVerifyPorts,
  messageHeldBy,
  planRetentionDestruction,
  runHashVerify,
} from "./jobs";
// M36 WP 3.10 medication-clarification flow - pure rules
export * from "./medication-question";
export {
  CLINICAL_LEAD_ROLE,
  type MemberAdminActor,
  ORG_ADMIN_ROLE,
  type PatientLocationResolver,
  assertMayArchiveChannel,
  mayManageChannelMembers,
  mayManageChannelMembersResolved,
} from "./member-admin";
export type {
  Alert,
  EmailDeliveryErrorCode,
  Message,
  OutOfBandChannel,
  OutboundEmail,
  PostmarkConfigResult,
  PostmarkTransportOptions,
  SanitizedNotification,
  TransactionalEmailTransport,
} from "./notification";
// ── M36-T06 PHI sanitization wrapper (§4.7) — the only path to out-of-band channels ───────
// ── FB-T14 transactional email transport (M36-owned outbound email; DR/INT #14, Postmark) ──
export {
  EmailDeliveryError,
  OUT_OF_BAND_CHANNELS,
  type OutOfBandFallbackEvent,
  type OutOfBandFallbackReason,
  POSTMARK_ENV,
  POSTMARK_LINK_DELIVERY_MAX_DURATION_MS,
  type RenderedOutOfBand,
  createConsoleTransactionalEmailTransport,
  createNoopTransactionalEmailTransport,
  createPostmarkTransactionalEmailTransport,
  postmarkConfigAttempted,
  renderOutOfBand,
  resolvePostmarkConfig,
  sanitizeForEmergencyContactCall,
  sanitizeForOutOfBand,
  selectTransactionalEmailTransport,
  setOutOfBandFallbackObserver,
} from "./notification";
// M36 WP 3.7 chart promotion - pure request/outcome rules
export * from "./promotions";
export type {
  AlertDeliveredEvent,
  AlertNewEvent,
  ChannelArchivedEvent,
  ChannelMemberEvent,
  ConnectChannelMembership,
  MessageDeletedEvent,
  MessageEditedEvent,
  MessageHintKind,
  MessageHintOutboxEvent,
  MessageNewEvent,
  MessageReadEvent,
  PresenceUserActiveEvent,
  RealtimeHint,
  RoomSetInput,
  ServerEventEnvelope,
} from "./realtime";
// ── M36-T08 realtime event & room CONTRACT (§4.3) — pure room-set + sanitized event payloads ──
export {
  MESSAGING_CLIENT_EVENTS,
  // event name catalogs
  MESSAGING_SERVER_EVENTS,
  // ADR-0054 hints (PHI-free "something changed" signals)
  REALTIME_HINT_EVENT,
  // room grammar + connect-time room-set computation
  accountRoom,
  billingRoom,
  buildMessageHint,
  careTeamRoom,
  computeRoomSet,
  disciplineRoom,
  fieldSafetyRoom,
  idgRoom,
  isMessageHintOutboxEvent,
  locationRoom,
  onCallRoom,
  orgRoom,
  userRoom,
} from "./realtime";
export type {
  AlertContext,
  ChannelDecision,
  DeliveryRollupRow,
  DeliverySettlement,
  FanOutInput,
  FanOutPolicy,
  FanOutResult,
  PlannedDelivery,
  PolicyAckClass,
  PolicyInput,
  PolicyReason,
  PolicyTrailEntry,
  QuietHoursConfig,
  QuietHoursRange,
  RecipientPreferences,
  RecipientResolverFn,
  RecipientSourcePorts,
  ResolverArgs,
  RoutingMap,
  ShiftState,
} from "./resolution";
// ── M36-T04 resolution & fan-out (§2.1) — the pure core dispatch path ─────────────────────
export {
  // WP 4.6 notification policy (ADR-0073)
  DESIGNATED_EVENT_TYPES,
  // per-recipient channel selection (§3.6)
  FLOOR_CHANNEL,
  PLATFORM_CHANNEL_FLOOR,
  SNOOZABLE_EVENT_TYPES,
  SUPERVISOR_PAGE_EVENT_TYPES,
  UnknownRecipientResolverError,
  computeOutcome,
  // recipient resolution (dynamic at emit time, §2.1.3)
  createRecipientResolverRegistry,
  decideChannels,
  designatedClassOf,
  isSnoozableEvent,
  isTerminalDeliveryStatus,
  isVacationActive,
  isWithinQuietHours,
  localWallClock,
  // fan-out planner + outcome roll-up (§2.4.3, §2.4.4)
  planFanOut,
  planFanOutDetailed,
  preferredOutOfBandChannels,
  resolveRecipients,
  // F-109 — the live-delivery-set roll-up `computeOutcome` never had a caller for.
  rollUpAlertOutcome,
  severityAtLeast,
  suppressedByQuietHours,
} from "./resolution";
// M36 WP 3.8 lifecycle review queue - pure rules
export * from "./review";
// M36 WP 3.3 SBAR tenant policy
export * from "./sbar/sbar-policy";
export * from "./sbar/sbar-write";
export type {
  CreateScheduledMessageInput,
  ScheduleBlockReason,
  ScheduledMessageStatus,
  ScheduledMessageView,
  ScheduledSendService,
} from "./scheduled-send";
// WP 2.6 scheduled send (pure rules + service interface shared with the backend's Drizzle impl and dispatcher).
export {
  DEFAULT_MAX_SCHEDULED_PER_USER,
  MAX_DISPATCH_ATTEMPTS,
  MAX_SCHEDULED_BODY_LENGTH,
  MAX_SCHEDULE_HORIZON_MS,
  MIN_SCHEDULE_LEAD_MS,
  SCHEDULE_BLOCK_REASONS,
  assertScheduleTime,
  normalizeScheduleTimeZone,
  scheduleBlockReasonFor,
  scheduleBlockedMessage,
} from "./scheduled-send";
export type {
  AlertEmitterPorts,
  EmitAlertRule,
  InMemoryAlertEmitterOptions,
  PersistedAlert,
  RecordedAlert,
} from "./seams";
// ── M36-T06 `AlertEmitter` seam IMPLEMENTATION (§4.6) — T04 engine wired over injected ports ─
export { createAlertEmitter, createInMemoryAlertEmitter } from "./seams";
// ── M36 WP 2.7b chunk C1 (ADR-0058, Proposed): pure global blind-token search foundations (tokenizer, tags, padding, cursor, key port) ─
export * from "./search/global";
export type {
  MessageSearchInput,
  MessageSearchResult,
  MessageSearchService,
} from "./search/message-search";
export {
  SEARCH_DEFAULT_PAGE_SIZE,
  SEARCH_MAX_PAGE_SIZE,
  SEARCH_MAX_QUERY_LENGTH,
  SEARCH_MAX_SCAN_PER_REQUEST,
  SEARCH_MAX_TERMS,
  SEARCH_MIN_QUERY_LENGTH,
  assertSearchHasCriteria,
  bodyMatchesTerms,
  normalizeSearchText,
  parseSearchQuery,
  searchPageSize,
} from "./search/message-search";
export type {
  AlertRuleSeedViolation,
  EffectiveRuleRow,
  LockedRulePatch,
  NotificationTemplateSeedViolation,
  PlatformAlertRuleRow,
  PlatformAlertRuleSeed,
  PlatformNotificationTemplateRow,
} from "./seed";
// ── M36-T05 platform-default alert-rule seed (§3.10) + §7.4 system_locked invariants ──────
export {
  // GAP-102 locked-rule tighten-only floor
  ALERT_SEVERITY_RANK,
  PLATFORM_DEFAULT_ALERT_RULES,
  // M36-T09 platform-floor notification template seed (§3.13.1 Phase C, ADR-0024)
  PLATFORM_NOTIFICATION_TEMPLATES,
  SYSTEM_LOCKED_EVENT_TYPES,
  assertAlertRuleSeedValid,
  assertLockedRulePatchAllowed,
  assertNotificationTemplateSeedValid,
  isSystemLockedEventType,
  selectEffectiveAlertRules,
  toNewAlertRuleRows,
  toNewNotificationTemplateRows,
  validateAlertRuleSeed,
  validateNotificationTemplateSeed,
} from "./seed";
export type {
  InMemoryMessagingSeed,
  InMemoryMessagingServiceOptions,
} from "./store/in-memory-service";
export { createInMemoryMessagingService } from "./store/in-memory-service";
// M36 WP 3.4 communication tasks - pure rules
export * from "./tasks";
// ── M36 WP 2.8 message templates & saved replies: model, PHI lint, platform seed, in-memory service ─
export * from "./templates";
// M36 WP 4.1 urgent clinical message - pure write rules
export * from "./urgent/urgent-rules";
export type { PostmarkVerifyRequest, TwilioVerifyRequest } from "./webhooks";
// ── M36-T08 webhook security (§4.9 / SD-056 / INT-016) — signature / sender verifiers ──
export {
  WebhookError,
  computeTwilioSignature,
  verifyPostmarkWebhook,
  verifyTwilioSignature,
} from "./webhooks";
