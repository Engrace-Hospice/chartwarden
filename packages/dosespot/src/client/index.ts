// @chartwarden/dosespot — the DoseSpot adapter boundary (M12-T06, spec §2.5 / §4.10 / D5). The ONLY package
// allowed to talk to DoseSpot: it owns the typed `DoseSpotClient` contract, the per-tenant circuit breaker,
// the typed `DegradedError` / `RetryableError`, the per-call backoff schedule, and the Phase-1 deny-stub.
// The live HTTP transport (`http.ts`) binds at boot with the per-tenant clinic credentials; until then the
// deny-stub keeps the draft/queue path (D11) functional. Re-exports the whole client surface.

export {
  type BreakerSnapshot,
  type BreakerState,
  DOSESPOT_CIRCUIT_BREAKER_CONFIG,
  type DoseSpotCircuitBreakerConfig,
  INITIAL_BREAKER_SNAPSHOT,
  applyOutcome,
  didTransition,
  evaluateBreaker,
  openCircuitError,
} from "./circuit-breaker";
export type {
  DoseSpotCallOptions,
  DoseSpotClient,
  DoseSpotCredentials,
  DoseSpotEpcsSessionResponse,
  DoseSpotMedHistoryItem,
  DoseSpotMedHistoryPayload,
  DoseSpotMedHistoryResponse,
  DoseSpotNewRxPayload,
  DoseSpotNewRxResponse,
  DoseSpotNewRxResume,
  DoseSpotPatientPayload,
  DoseSpotPatientResponse,
  DoseSpotPrescriberPayload,
  DoseSpotPrescriberResponse,
  DoseSpotPrescriptionStatusResponse,
  DoseSpotRefillResponsePayload,
  DoseSpotRxBenefitPayload,
  DoseSpotRxBenefitResponse,
} from "./contract";
export {
  DOSESPOT_ENDPOINTS,
  type DoseSpotEndpoint,
  type DoseSpotEndpointName,
  type EndpointVerification,
  TOKEN_ENDPOINT,
  buildPath,
  unverifiedEndpoints,
} from "./endpoints";
export {
  DOSESPOT_PRODUCTION_ENABLED_ENV,
  DOSESPOT_SANDBOX_DEFAULT_BASE_URL,
  DOSESPOT_SANDBOX_ENABLED_ENV,
  type DoseSpotEnvironment,
  type DoseSpotEnvironmentResolution,
  environmentAllowsLive,
  isSandboxEnabled,
  resolveDoseSpotEnvironment,
  subscriptionKeyFallback,
} from "./environments";
export {
  ConfigUnavailableError,
  DegradedError,
  type DoseSpotOperation,
  NotEnabledError,
  RetryableError,
  UnconfirmedOutcomeError,
  isConfigUnavailableError,
  isDegradedError,
  isNotEnabledError,
  isRetryableError,
  isUnconfirmedOutcomeError,
} from "./errors";
export {
  DOSESPOT_REQUEST_TIMEOUT_MS,
  type DoseSpotFetch,
  type HttpDoseSpotClientDeps,
  NEWRX_PROGRESS_MAX_ENTRIES,
  createHttpDoseSpotClient,
} from "./http";
export { WIRE_FIELD_MAPPING_VERIFIED, phaseOfStatus, sigDirections } from "./mappers";
export {
  type ConnectionProbeOutcome,
  type DoseSpotConnectionProbe,
  type HttpConnectionProbeDeps,
  createHttpDoseSpotConnectionProbe,
} from "./probe";
export {
  DOSESPOT_RETRY_CONFIG,
  type DoseSpotRetryConfig,
  classifyRetryableStatus,
  computeBackoffDelays,
  nextRetryDecision,
} from "./retry";
export {
  DOSESPOT_ENV_BOUND_TARGET,
  DOSESPOT_TENANT_CONFIGS_ENV,
  type DoseSpotConfigLookup,
  type DoseSpotConfigPurpose,
  type DoseSpotTenantConfig,
  type DoseSpotTenantConfigResolver,
  type DoseSpotTenantConfigSource,
  createEnvTenantConfigResolver,
  createLayeredTenantConfigResolver,
  createUnboundTenantConfigResolver,
  parseTenantConfig,
  targetOfConfig,
} from "./tenant-config";
export { createExpirySweeper, pruneExpired } from "./token-cache";
export { createUnboundDoseSpotClient } from "./unbound";
