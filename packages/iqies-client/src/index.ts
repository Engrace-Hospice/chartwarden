// @chartwarden/iqies-client — the M10 iQIES adapter package (D6, spec §4.10 / §4.10.1). The ONLY package
// allowed to talk to iQIES: it owns the CMS HOPE submission envelope model, the per-PE circuit breaker,
// the typed `DegradedError`, the MinIO envelope-storage convention, and the typed adapter contract that
// M10's submission workers consume. M10-T07 lands the typed surface + pure logic + the deny-stub
// (`createUnboundIqiesAdapter`). There is no `transport.ts` to write: iQIES has no submission API (CMS HOPE
// Implementation FAQs Q30), so submission is a manual portal upload of the package M10 generates. No HTTP
// client is imported here — the contract is kept for a future CMS API.

export {
  type AcceptanceItemOutcome,
  type AcceptanceReport,
  type IqiesAdapter,
  type SubmitBatchRequest,
  type SubmitBatchResult,
  type SubmitCorrectionRequest,
  type SubmitCorrectionResult,
  createUnboundIqiesAdapter,
} from "./adapter";
export {
  type BreakerSnapshot,
  type BreakerState,
  INITIAL_BREAKER_SNAPSHOT,
  IQIES_CIRCUIT_BREAKER_CONFIG,
  type IqiesCircuitBreakerConfig,
  applyOutcome,
  evaluateBreaker,
  openCircuitError,
} from "./circuit-breaker";
export {
  type HopeEnvelopeItem,
  type HopeSubmissionEnvelope,
  assembleEnvelopeCanonical,
  envelopeSha256,
} from "./envelope";
export { DegradedError, type IqiesOperation, isDegradedError } from "./errors";
export { IQIES_ENVELOPE_OBJECT_LOCK, buildEnvelopeStorageUri } from "./storage";
