// @chartwarden/messaging — out-of-band notification surface (M36-T06, spec §4.7).
//
// The PHI sanitization wrapper — the only path to out-of-band vendors. The vendor dispatchers
// (twilio/postmark/web-push) + the dependency-cruiser rule that forces every one of them through
// this chokepoint land with M36-T08; this barrel ships the sanitizer they will consume.

// Postmark HTTP adapter for the port above + env-driven bind decision (credentials only from env).
export {
  EmailDeliveryError,
  type EmailDeliveryErrorCode,
  POSTMARK_ENV,
  POSTMARK_LINK_DELIVERY_MAX_DURATION_MS,
  type PostmarkConfigResult,
  type PostmarkTransportOptions,
  createPostmarkTransactionalEmailTransport,
  postmarkConfigAttempted,
  resolvePostmarkConfig,
} from "./postmark-transactional-email";
export {
  type Alert,
  type Message,
  OUT_OF_BAND_CHANNELS,
  type OutOfBandChannel,
  type OutOfBandFallbackEvent,
  type OutOfBandFallbackReason,
  type RenderedOutOfBand,
  type SanitizedNotification,
  renderOutOfBand,
  sanitizeForEmergencyContactCall,
  sanitizeForOutOfBand,
  setOutOfBandFallbackObserver,
} from "./sanitize";
// FB-T14 — the M36-owned TRANSACTIONAL email transport (password reset / magic-link delivery; the
// auth `EmailTransport` seam binds to this at the composition root). DR/INT #14 (Postmark = M36).
export {
  type OutboundEmail,
  type TransactionalEmailTransport,
  createConsoleTransactionalEmailTransport,
  createNoopTransactionalEmailTransport,
  selectTransactionalEmailTransport,
} from "./transactional-email";
