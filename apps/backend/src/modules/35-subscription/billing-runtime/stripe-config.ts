// apps/backend/src/modules/35-subscription/billing-runtime/stripe-config.ts - GAP-058.
//
// Config-driven binding of the Stripe transport. Every piece is OPTIONAL and independent, and the absence of
// any one leaves that capability fail-closed (never a silent no-op that looks like billing worked):
//
//   STRIPE_SECRET_KEY           outbound calls (payment-method verification, refund execution). Unset => the
//                               bound client is the fail-closed port; attach refuses 503; refunds stay approved.
//   STRIPE_WEBHOOK_SECRET       inbound HMAC verification. Unset => POST /api/v1/webhooks/stripe is 503.
//   M35_WEBHOOK_PAYLOAD_KEY     base64 32-byte AES key for the stored webhook payload (D15). Unset => the
//                               webhook route is 503 (a payload is never stored in the clear) and the
//                               handler sweep is not scheduled.
//   WEBHOOK_PAYLOAD_SEAL_SCHEME `legacy` (default) or `bound`: the format NEW payloads are stored in (shared with M23).
//   WEBHOOK_PAYLOAD_ACCEPT_V1   `true` (default) or `false`: whether a stored `v1.` payload may still be read (needs `bound`).
//   STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS  optional whole days: a processed event's sealed payload is cleared that long after it
//                               finished processing. Unset keeps every payload.
//   STRIPE_API_BASE_URL         optional override (Stripe's mock server / a sandbox proxy).
import {
  type StripeClient,
  createFetchStripeHttpPort,
  createStripeClient,
} from "@chartwarden/subscription-billing";
import { stripePayloadRetentionDaysFromEnv } from "../../../bootstrap/webhook-retention-env";
import {
  M35_WEBHOOK_VENDOR,
  type WebhookPayloadCipher,
  type WebhookV1Refusal,
  createWebhookPayloadCipher,
  parseWebhookPayloadKey,
  webhookCipherOptionsFromEnv,
} from "./webhook-payload-crypto";

export interface M35StripeConfig {
  /** `STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS`; `undefined` (unset) keeps every sealed payload. */
  readonly payloadRetentionDays: number | undefined;
  /** Present only when `STRIPE_SECRET_KEY` is set. */
  readonly client: StripeClient | undefined;
  readonly webhookSecret: string | undefined;
  readonly cipher: WebhookPayloadCipher | undefined;
}

const nonEmpty = (v: string | undefined): string | undefined =>
  v !== undefined && v.trim().length > 0 ? v.trim() : undefined;

/** Read the Stripe bindings from the environment. A malformed payload key throws (fail loud at boot). */
export function loadM35StripeConfig(
  env: NodeJS.ProcessEnv,
  onV1Refused?: (refusal: WebhookV1Refusal) => void,
): M35StripeConfig {
  const secretKey = nonEmpty(env.STRIPE_SECRET_KEY);
  const baseUrl = nonEmpty(env.STRIPE_API_BASE_URL);
  const payloadKey = nonEmpty(env.M35_WEBHOOK_PAYLOAD_KEY);
  // the cipher settings are read only when a payload key is set, as before
  const cipherOptions = payloadKey
    ? webhookCipherOptionsFromEnv(env, M35_WEBHOOK_VENDOR)
    : undefined;
  return {
    payloadRetentionDays: stripePayloadRetentionDaysFromEnv(env),
    client: secretKey
      ? createStripeClient(
          createFetchStripeHttpPort({ secretKey, ...(baseUrl ? { baseUrl } : {}) }),
        )
      : undefined,
    webhookSecret: nonEmpty(env.STRIPE_WEBHOOK_SECRET),
    cipher:
      payloadKey && cipherOptions
        ? createWebhookPayloadCipher(
            parseWebhookPayloadKey(payloadKey),
            undefined,
            cipherOptions.scheme,
            {
              acceptV1: cipherOptions.acceptV1,
              ...(onV1Refused ? { onV1Refused } : {}),
            },
          )
        : undefined,
  };
}
