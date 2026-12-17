// @chartwarden/x12-837-client — M23-owned TypeScript client to the Python `x12-worker` sidecar (pyx12).
//
// PACKAGE NAMING: the M23 spec calls this `packages/x12-worker-client`; the locked manifest + scaffold
// use `packages/x12-837-client` (architecture wins). ALL of M23's X12 sidecar client code lives here;
// map every spec reference of "x12-worker-client" to this package.
//
// This is the ONLY place outside the Python `x12-worker` sidecar where X12 wire-format work is reached
// and the ONLY place where MAC portal URLs / endpoints / credentials are named (architecture §25.14
// adapter mandate, spec §8.5). dependency-cruiser (task 20) will forbid `@anthropic-ai/sdk` here and
// forbid one `mac-portal/<juris>` module importing another — the jurisdiction modules are independent.
//
// Barrel discipline: the shared CONTRACT comes from ./types (the extracted leaf). Concrete values are
// re-exported from ./client and ./mac-portal/*, all of which import ONLY from ./types — never from this
// index — so the no-circular fitness rule (the M27 index↔client cycle gotcha) holds.

export type { Ack999EnvelopeDates, ClaimStatusDate } from "./acks/ack-dates";
// ─── 999 / 277CA payer dates (STC02, GS04, ISA09) — the NOE/NOTR payer status date, ADR-0037 TypeScript ──────
export { read277caStatusDates, read999EnvelopeDates } from "./acks/ack-dates";
export type { Ack999TransactionSet, Parsed999Detail } from "./acks/parse-999";
export { parse999 } from "./acks/parse-999";
export type { RoutedAckEvent } from "./acks/route-ack-event";
export { routeAckEvent } from "./acks/route-ack-event";
export {
  Claim837iBuildError,
  type Claim837iInput,
  type ClaimDocument,
  type ClaimLine,
  type ClaimOccurrenceSpan,
  type ClaimOtherPayer,
  build837iClaim,
} from "./claims/build-837i-claim";
export type {
  AttemptResolution,
  AttemptStatus,
  AttemptUsage,
  InterchangeMemo,
  ReserveResult,
  SettleGuard,
  SubmissionAttempt,
  SubmissionAttemptStore,
} from "./clearinghouse/attempt-store";
export { InMemoryAttemptStore, PlatformControlNumberTaken } from "./clearinghouse/attempt-store";
export type {
  AttemptStoreContractCase,
  AttemptStoreContractIds,
} from "./clearinghouse/attempt-store-contract";
export {
  ATTEMPT_STORE_CONTRACT,
  CONTRACT_OPERATOR_ID,
  IN_MEMORY_CONTRACT_IDS,
  reservation as attemptReservationFixture,
} from "./clearinghouse/attempt-store-contract";
export type {
  ClaimMdEraDetailsRead,
  ClaimMdEraDiscoveryCommitPort,
  ClaimMdEraDiscoveryResult,
  ClaimMdEraFileRead,
  ClaimMdEraListItem,
  ClaimMdEraListPage,
  ClaimMdEraListRead,
  ClaimMdEraPagePort,
  ClaimMdEraUsage,
} from "./clearinghouse/claimmd-account-era";
export {
  captureClaimMdEraListPage,
  createClaimMdAccountEraReader,
  discoverClaimMdEraSnapshot,
} from "./clearinghouse/claimmd-account-era";
export type {
  AccountResponsePage,
  AccountResponseRead,
  CapturedResponseEvent,
  ClaimMdUsage,
} from "./clearinghouse/claimmd-account-response";
export {
  captureAccountResponsePage,
  createClaimMdAccountResponseReader,
  decodeClaimMdCapturedPayload,
  encodeClaimMdCapturedPayload,
} from "./clearinghouse/claimmd-account-response";
export {
  CLAIMMD_PROBE_DAY,
  type ConnectionProbeOutcome,
  probeClaimMdAccountKey,
} from "./clearinghouse/claimmd-probe";
export type { ClaimMdRequestCounter } from "./clearinghouse/claimmd-rate-limit";
export type { ClaimMdAnomaly, ClaimMdTransportOptions } from "./clearinghouse/claimmd-transport";
export {
  CLAIMMD_ACCOUNT_KEY_ENV,
  CLAIMMD_ACCOUNT_USAGE_ENV,
  ClaimMdTransport,
  claimMdFilename,
  createClaimMdTransportFromEnv,
} from "./clearinghouse/claimmd-transport";
export type {
  ClaimMdDelivery,
  ClaimMdDeliveryEvent,
  ClaimMdSignatureVerdict,
} from "./clearinghouse/claimmd-webhook";
export {
  CLAIMMD_EVENT_ID_MAX,
  CLAIMMD_MAX_SPLIT_EVENTS,
  CLAIMMD_SIGNATURE_HEADER,
  claimMdReceiptOutcome,
  classifyClaimMdSignature,
  parseClaimMdDelivery,
  verifyClaimMdSignature,
} from "./clearinghouse/claimmd-webhook";
export type {
  ClaimMdCapture,
  ParsedClaimMdCapture,
} from "./clearinghouse/claimmd-webhook-capture";
export {
  CLAIMMD_CAPTURE_FORMAT,
  CLAIMMD_CAPTURE_MAX_BODY_BYTES,
  buildClaimMdCapture,
  parseClaimMdCapture,
} from "./clearinghouse/claimmd-webhook-capture";
export type {
  ClaimMdReplayReport,
  ClaimMdReportEvent,
} from "./clearinghouse/claimmd-webhook-replay";
export {
  CLAIMMD_WEBHOOK_FIELDS_UNVERIFIED,
  analyzeClaimMdCapture,
  renderClaimMdReplayReport,
} from "./clearinghouse/claimmd-webhook-replay";
export type {
  ClearinghouseHarness,
  ConformanceCapability,
  ConformanceCase,
  ConformanceOutcome,
  ConformancePayloads,
  ConformanceScript,
  HarnessFactory,
} from "./clearinghouse/conformance";
export {
  ALL_CONFORMANCE_CAPABILITIES,
  CLEARINGHOUSE_CONFORMANCE_CASES,
  DEFAULT_SCOPE,
  SYNTHETIC_MBI,
  runClearinghouseConformance,
  runConformance,
} from "./clearinghouse/conformance";
export type {
  DirectMacAnomaly,
  DirectMacGateway,
  DirectMacTransportOptions,
} from "./clearinghouse/direct-mac-transport";
export {
  CredentialRejectedError,
  DirectMacTransport,
  UploadNotSentError,
} from "./clearinghouse/direct-mac-transport";
export type {
  EligibilityBinding,
  EligibilityTransportFactories,
} from "./clearinghouse/eligibility-vendor-registry";
export {
  ELIGIBILITY_VENDOR_ENV,
  bindEligibilityTransport,
  parseEligibilityVendor,
} from "./clearinghouse/eligibility-vendor-registry";
export type { EpisodeAlertTransportOptions } from "./clearinghouse/episode-alert-transport";
export {
  EPISODE_ALERT_API_KEY_ENV,
  EPISODE_ALERT_BASE_URL_ENV,
  EpisodeAlertTransport,
  createEpisodeAlertTransportFromEnv,
} from "./clearinghouse/episode-alert-transport";
export type { X12NoticeEvidence } from "./clearinghouse/notice-submission-evidence";
export { extractX12NoticeEvidence } from "./clearinghouse/notice-submission-evidence";
export { compareStediClaimJsonToX12 } from "./clearinghouse/stedi-claim-agreement";
export {
  type StediAddress,
  type StediClaimJson,
  buildStediClaimJson,
} from "./clearinghouse/stedi-claim-json";
export type { StediEditFinding, StediEditRule } from "./clearinghouse/stedi-edit-rules";
export { checkStediEdits } from "./clearinghouse/stedi-edit-rules";
export type { StediReconciliationGetKind } from "./clearinghouse/stedi-readonly-get-budget";
export {
  STEDI_KNOWN_ACK_RECOVERY_STORAGE_HOST,
  StediReadOnlyGetBudget,
  isStediKnownAckRecoveryGetAllowed,
  isStediKnownAckRecoveryRequestAllowed,
  isStediReconciliationGetAllowed,
} from "./clearinghouse/stedi-readonly-get-budget";
export type {
  StediRaw277ParseResult,
  StediRaw277Status,
  StediRaw277Summary,
} from "./clearinghouse/stedi-test-277ca-raw";
export { parseStediTest277caRaw } from "./clearinghouse/stedi-test-277ca-raw";
export type {
  Stedi277ReportParseResult,
  Stedi277ReportStatus,
  Stedi277ReportSummary,
} from "./clearinghouse/stedi-test-277ca-report";
export { parseStediTest277caReport } from "./clearinghouse/stedi-test-277ca-report";
export type {
  Stedi837Candidate,
  Stedi837ControlIdentity,
} from "./clearinghouse/stedi-test-original-837-discovery";
export {
  buildStediOriginal837SearchUrl,
  parseStediOriginal837ListPage,
} from "./clearinghouse/stedi-test-original-837-discovery";
export type {
  StediStandaloneAckSummary,
  StediStandaloneReconciliation,
  StediStandaloneRequestEvidence,
  StediStandaloneStatus,
} from "./clearinghouse/stedi-test-standalone-reconciliation";
export {
  parseStandalone277ca,
  reconcileStediTestStandaloneClaim,
} from "./clearinghouse/stedi-test-standalone-reconciliation";
export type {
  StediArtifactAccountBinding,
  StediDocumentUrlInspection,
  StediDocumentUrlRefusal,
  StediInputRedirectInspection,
  StediTemporaryDocumentDownload,
  StediTemporaryDocumentDownloadResult,
} from "./clearinghouse/stedi-test-temporary-document";
export {
  downloadStediInputDocument,
  inspectStediInputRedirect,
  inspectStediTemporaryDocumentUrl,
  readBoundedStediInputBody,
} from "./clearinghouse/stedi-test-temporary-document";
export type { StediAnomaly, StediTransportOptions } from "./clearinghouse/stedi-transport";
export {
  STEDI_API_KEY_ENV,
  StediTransport,
  createStediTransportFromEnv,
  pastKeyWindow,
  settleGuard,
} from "./clearinghouse/stedi-transport";
export type {
  X12ClaimEvidence,
  X12SubmissionEvidence,
  X12SubmittedServiceLineEvidence,
} from "./clearinghouse/submission-evidence";
export {
  X12EvidenceError,
  extractX12SubmissionEvidence,
} from "./clearinghouse/submission-evidence";
export { scopeKey } from "./clearinghouse/submission-identity";
export type {
  ClearinghouseBinding,
  ClearinghouseTransportFactories,
  ClearinghouseTransportFactory,
} from "./clearinghouse/transport-registry";
export {
  CLEARINGHOUSE_VENDOR_ENV,
  NOT_WIRED_TRANSPORT,
  PRODUCTION_CLEARINGHOUSE_VENDORS,
  UNBOUND_BAA_EXPIRED,
  UNBOUND_BAA_REVOKED,
  UNBOUND_BINDING,
  UNBOUND_NOT_ACTIVE,
  UNBOUND_NOT_CHOSEN,
  UNBOUND_OUTSIDE,
  type UnboundReason,
  bindClearinghouseTransport,
  bindingForOrg,
  cursorVendorKey,
  isPerOrgBinding,
  parseClearinghouseVendor,
} from "./clearinghouse/transport-registry";
export type {
  AckDisposition,
  AckEvent,
  AckStage,
  ClaimAdjustment,
  ClaimStatus,
  ClaimStatusInquiry,
  ClearinghouseCommercialEligibilityRequest,
  ClearinghouseContext,
  ClearinghouseEligibilityRequest,
  ClearinghouseEligibilityResult,
  ClearinghouseErrorCode,
  ClearinghouseEvent,
  ClearinghouseEventKind,
  ClearinghouseMedicareEligibilityRequest,
  ClearinghouseScope,
  ClearinghouseSubmission,
  ClearinghouseTransport,
  ClearinghouseVendor,
  EligibilitySearchFacts,
  Page,
  RawWebhook,
  RemittanceFile,
  SubmissionKind,
  SubmissionPayload,
  SubmissionReceipt,
  SubmissionState,
  ValidationIssue,
  ValidationReport,
} from "./clearinghouse/types";
// ─── ClearinghouseTransport port and conformance cases (ADR-0053; the in-memory reference is in ./testing) ─────────
export {
  CH,
  CLEARINGHOUSE_EVENT_KINDS,
  RETRYABLE_CODES,
  isCommercialEligibilityRequest,
  isCredentialRejection,
} from "./clearinghouse/types";
export { CLEARINGHOUSE_USAGE_ENV, clearinghouseUsageFromEnv } from "./clearinghouse/usage";
export type {
  X12WorkerClientDeps,
  X12WorkerClientFactory,
  X12WorkerHttpPort,
  X12WorkerHttpRequest,
  X12WorkerHttpResponse,
} from "./client";
// ─── The X12 worker client shape + fail-closed factory (from ./client) ──────────────────────────
export {
  LiveX12WorkerClient,
  NO_X12_WORKER_PORT,
  createX12WorkerClient,
  x12WorkerClient,
} from "./client";
export type {
  DdeConformanceCase,
  DdeConformanceOutcome,
  DdeConformanceScript,
  DdeHarness,
} from "./dde/conformance";
export {
  DDE_CONFORMANCE_CASES,
  DDE_DEFAULT_SCOPE,
  DDE_UNENROLLED_OPERATOR,
  runDdeConformance,
} from "./dde/conformance";
export {
  EPISODE_ALERT_DDE_API_KEY_ENV,
  EPISODE_ALERT_DDE_BASE_URL_ENV,
  EpisodeAlertDdeProvider,
  createEpisodeAlertDdeProviderFromEnv,
} from "./dde/episode-alert-dde-provider";
export type { EpisodeAlertDdeWire } from "./dde/episode-alert-dde-wire";
export { EA_DDE_FACTS, EA_DDE_WIRE, WIRE_UNVERIFIED } from "./dde/episode-alert-dde-wire";
export type {
  DdeProviderBinding,
  DdeProviderFactories,
  DdeProviderFactory,
} from "./dde/provider-registry";
export {
  DDE_PROVIDER_ENV,
  NOT_WIRED_DDE_PROVIDER,
  PRODUCTION_DDE_PROVIDERS,
  bindDdeProvider,
  parseDdeProvider,
} from "./dde/provider-registry";
export type {
  DdeAccessProvider,
  DdeBeneficiary,
  DdeContext,
  DdeDisposition,
  DdeErrorCode,
  DdeOperation,
  DdeOperationKind,
  DdeOperationState,
  DdeOperationStatus,
  DdeOutcome,
  DdeProviderReportedVendor,
  DdeProviderVendor,
  DdeReceipt,
  DdeScope,
} from "./dde/types";
export { DDE, DDE_RETRYABLE_CODES } from "./dde/types";
export type { Hets270Request } from "./eligibility/build-270";
// ─── HETS 270/271 eligibility codec + transport (ADR-0037: TypeScript, not the sidecar) ─────────────
// Pure 270 builder / 271 parser / hospice-history derivation, the CORE MIME transport port, and the
// fixture-backed sandbox transport (dev/test only). Each module imports only its eligibility siblings.
export {
  HETS_DEFAULT_SERVICE_TYPES,
  Hets270BuildError,
  MBI_PATTERN,
  build270,
} from "./eligibility/build-270";
export type {
  Hets271Scenario,
  Synthetic271Context,
  SyntheticHospicePeriod,
} from "./eligibility/fixtures";
export { HETS_271_SCENARIOS, synthetic271 } from "./eligibility/fixtures";
export type {
  HospiceHistory,
  HospicePeriod,
  NextPeriodBasis,
} from "./eligibility/hospice-history";
export {
  HETS_HOSPICE_PERIOD_RETURN_CAP,
  deriveHospiceHistory,
} from "./eligibility/hospice-history";
export type {
  Hets271Outcome,
  Hets271Rejection,
  HospiceRecord,
  HospiceRevocationCode,
  Parsed271,
  PartAEntitlement,
} from "./eligibility/parse-271";
export {
  HETS_271_MAX_CHARS,
  HETS_271_MAX_HOSPICE_RECORDS,
  MbiLeakError,
  assertNoMbi,
  parse271,
} from "./eligibility/parse-271";
export type { SandboxHetsTransportOptions } from "./eligibility/sandbox-transport";
export { createSandboxHetsTransport } from "./eligibility/sandbox-transport";
export type {
  CoreMimeHetsTransportConfig,
  HetsFetch,
  HetsTransport,
  HetsTransportRequest,
  HetsTransportResponse,
} from "./eligibility/transport";
export {
  HetsTransportError,
  buildCoreMimeForm,
  coreSenderId,
  createCoreMimeHetsTransport,
} from "./eligibility/transport";
export { X12FormatError, tokenizeInterchange } from "./eligibility/x12-envelope";
export { CgsJ15PortalClient, createCgsJ15PortalClient } from "./mac-portal/cgs-j15";
export type {
  NgsJ6PortalHttpPort,
  NgsJ6PortalHttpRequest,
  NgsJ6PortalHttpResponse,
} from "./mac-portal/ngs-j6";
// ─── MAC portal clients — launch case + six deny-stubs (from ./mac-portal/*) ─────────────────────
export { NgsJ6PortalClient, createNgsJ6PortalClient } from "./mac-portal/ngs-j6";
export { NgsJkPortalClient, createNgsJkPortalClient } from "./mac-portal/ngs-jk";
export { NoridianJePortalClient, createNoridianJePortalClient } from "./mac-portal/noridian-je";
export { NoridianJfPortalClient, createNoridianJfPortalClient } from "./mac-portal/noridian-jf";
export { PalmettoJjPortalClient, createPalmettoJjPortalClient } from "./mac-portal/palmetto-jj";
export { PalmettoJmPortalClient, createPalmettoJmPortalClient } from "./mac-portal/palmetto-jm";
export {
  Notice837iBuildError,
  type Notice837iInput,
  type NoticeDocument,
  type NoticeKind,
  build837iNotice,
} from "./notices/build-837i-notice";
export type {
  TransferNotice837iInput,
  TransferNoticeDocumentInput,
  X12Address,
  X12PersonName,
  X12Physician,
} from "./notices/build-837i-transfer-notice";
// ─── Medicare hospice transfer notice 837I (TOB 81C/82C, correction, 8xD void) — ADR-0037 TypeScript ─────────
export {
  TransferNotice837iBuildError,
  build837iTransferNotice,
  isValidNpi,
} from "./notices/build-837i-transfer-notice";
export type {
  AckError,
  AckOutcome,
  ClaimAckStatus,
  DegradedError,
  Eligibility270Request,
  Eligibility271Result,
  EligibilityOutcome,
  Generate837iNoeRequest,
  Generate837iNotrRequest,
  Generate837iRequest,
  Generated837i,
  MacJurisdiction,
  MacPortalClient,
  MacPortalReceipt,
  MacPortalStatus,
  MacPortalStatusRequest,
  MacPortalStatusState,
  MacPortalSubmitRequest,
  Parse277caRequest,
  Parse999Request,
  Parsed277ca,
  Parsed999,
  SubmitterContext,
  X12WorkerClient,
  X12WorkerResult,
} from "./types";
// ─── Shared adapter CONTRACT (from ./types) ─────────────────────────────────────────────────────
export {
  LAUNCH_JURISDICTION,
  MAC_PORTAL_NOT_WIRED,
  NotImplementedError,
  X12_WORKER_NOT_WIRED,
  degraded,
} from "./types";
export { X12BuildError, transactionSetControlNumber } from "./x12/writer";
