// @chartwarden/shared — M1 Foundation platform helpers (outbox dispatcher + idempotency).
// Per the manifest, packages/shared owns the outbox publish/dispatcher and the
// idempotency middleware (HELPER-ONLY writers of outbox_event / idempotency_key).

export {
  type RingSealScheme,
  checkedRingSealScheme,
  ringSealSchemeFromEnv,
} from "./crypto/ring-seal-scheme";
export {
  type RingValueDek,
  type RingValueErrors,
  type RingValueParts,
  type RingValueSpec,
  type RowlessRingValueSpec,
  isRingKeyId,
  openRingValue,
  openRowlessRingValue,
  sealRingValue,
  sealRowlessRingValue,
  splitRingValue,
} from "./crypto/ring-value-seal";
export { type SealContext, SealUsageError } from "./crypto/seal-context";
export {
  SEAL_ENVELOPE_VERSION,
  SealOpenError,
  openEnvelope,
  sealEnvelope,
} from "./crypto/seal-envelope";
export * from "./crypto/webhook-payload-cipher";
export * from "./idempotency/idempotency";
export * from "./outbox/publish";
export * from "./outbox-events/catalog-rows";
export * from "./outbox-events/events-by-m1";
export * from "./outbox-events/registry";
export * from "./text/patient-identifier";
