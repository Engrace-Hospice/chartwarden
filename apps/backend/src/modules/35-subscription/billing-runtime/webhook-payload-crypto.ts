// apps/backend/src/modules/35-subscription/billing-runtime/webhook-payload-crypto.ts - GAP-058.
//
// The D15 at-rest protection for the raw Stripe webhook payload (`stripe_webhook_event.payload_ciphertext`). The cipher
// itself lives in @chartwarden/shared (shared with M23's Claim.MD receipts); this file keeps M35's key env name and key
// id so its behaviour and stored format are unchanged. The key comes from `M35_WEBHOOK_PAYLOAD_KEY` (base64, 32 bytes)
// - a SEPARATE secret from the Stripe credentials and the pseudonym KEK.
import {
  type WebhookPayloadCipher,
  type WebhookPayloadCipherOptions,
  WebhookPayloadKeyError,
  type WebhookSealScheme,
  type WebhookV1Refusal,
  createWebhookPayloadCipher as createSharedCipher,
  parseWebhookPayloadKey as parseSharedKey,
  webhookCipherOptionsFromEnv,
  webhookSealSchemeFromEnv,
} from "@chartwarden/shared";

export type { WebhookPayloadCipher, WebhookV1Refusal };
export { WebhookPayloadKeyError, webhookCipherOptionsFromEnv, webhookSealSchemeFromEnv };

/** The vendor bound into every `bound` envelope this module writes. */
export const M35_WEBHOOK_VENDOR = "stripe";

/** Parse a base64 32-byte key, or throw (a wrong-length key must never silently weaken the cipher). */
export function parseWebhookPayloadKey(base64Key: string): Buffer {
  return parseSharedKey(base64Key, "M35_WEBHOOK_PAYLOAD_KEY");
}

/** `reads` is `WEBHOOK_PAYLOAD_ACCEPT_V1` and its refusal report (see the shared cipher); the default reads `v1.` payloads. */
export function createWebhookPayloadCipher(
  key: Buffer,
  keyId = "m35-webhook-v1",
  scheme: WebhookSealScheme = "legacy",
  reads: Pick<WebhookPayloadCipherOptions, "acceptV1" | "onV1Refused"> = {},
): WebhookPayloadCipher {
  return createSharedCipher(key, keyId, { vendor: M35_WEBHOOK_VENDOR, scheme, ...reads });
}
