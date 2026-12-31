// @chartwarden/messaging — webhook security layer (M36-T08, spec §4.9 / SD-056 / INT-016).
//
// The §4.9 inbound-webhook verification, shared by all three handlers (Twilio sms-status /
// voice-status, Postmark event): the signature / sender verifiers (§4.9.2, Twilio HMAC-SHA1 /
// Postmark IP-allowlist + bearer token), and the `WebhookError` the handler throws on rejection.
// Verification runs BEFORE any application logic and is the only thing that decides acceptance:
// no unsigned request header is trusted. The Fastify routes that compose these live in the M36
// module (apps/backend/src/modules/36-messaging/routes/webhook-routes.ts).
export { WebhookError } from "./errors";
export { type PostmarkVerifyRequest, verifyPostmarkWebhook } from "./verify-postmark";
export {
  type TwilioVerifyRequest,
  computeTwilioSignature,
  verifyTwilioSignature,
} from "./verify-twilio";
