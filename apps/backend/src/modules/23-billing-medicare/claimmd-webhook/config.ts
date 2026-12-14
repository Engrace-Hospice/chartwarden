// apps/backend/src/modules/23-billing-medicare/claimmd-webhook/config.ts — whether the Claim.MD webhook ingress is bound.
// All of CLAIMMD_WEBHOOK_ENABLED=true, CLAIMMD_ACCOUNT_KEY, CLAIMMD_ACCOUNT_USAGE, CLAIMMD_WEBHOOK_PAYLOAD_KEY and a
// platform runner (DATABASE_PLATFORM_URL) must be present; otherwise the route answers 503 and one warning names what is
// missing (names only, never a value). A payload key of the wrong length throws: it must never silently weaken the cipher.
import {
  type WebhookPayloadCipher,
  type WebhookV1Refusal,
  createWebhookPayloadCipher,
  parseWebhookPayloadKey,
  webhookCipherOptionsFromEnv,
} from "@chartwarden/shared";
import type { ClaimMdPlatformRunner, ClaimMdUsage } from "./receipt-store";

export const CLAIMMD_WEBHOOK_PAYLOAD_KEY_ENV = "CLAIMMD_WEBHOOK_PAYLOAD_KEY";
/**
 * The id stamped on every sealed receipt (`payload_key_ref`); the sweep opens only rows sealed under THIS id and refuses any other
 * before decrypting (outcome `payload_key_mismatch`, terminal `failed` after CLAIMMD_KEY_FAULT_GRACE_DAYS). The process holds one
 * key, so to rotate, change this id and CLAIMMD_WEBHOOK_PAYLOAD_KEY together, and only once no receipt is unsettled (processed_at
 * NULL with a cipher; an `awaiting_entitlement` row counts): rows sealed under the old id are never decrypted again, and while
 * any exist the sweep warns every minute (`claimmd.webhook.unsettled_under_other_key`, counts only). Settled rows lose their
 * cipher at 90 days anyway. (CW-AC-05B, ADR-0053 amendment "Key rotation")
 */
export const CLAIMMD_WEBHOOK_KEY_ID = "claimmd-webhook-v1";
/** The vendor bound into every `bound` payload envelope (`WEBHOOK_PAYLOAD_SEAL_SCHEME`, shared with M35). */
export const CLAIMMD_WEBHOOK_VENDOR = "claimmd";

export interface ClaimMdWebhookConfig {
  readonly usage: ClaimMdUsage | null;
  /** Present only when every prerequisite is. */
  readonly bound: {
    readonly usage: ClaimMdUsage;
    readonly accountKey: string;
    readonly cipher: WebhookPayloadCipher;
    readonly runner: ClaimMdPlatformRunner;
  } | null;
  /** Names of what is missing (empty when bound or when the feature is simply off). */
  readonly missing: readonly string[];
}

type Env = Record<string, string | undefined>;

export function claimMdWebhookConfigFromEnv(
  env: Env,
  runner: ClaimMdPlatformRunner | undefined,
  onV1Refused?: (refusal: WebhookV1Refusal) => void,
): ClaimMdWebhookConfig {
  const rawUsage = env.CLAIMMD_ACCOUNT_USAGE?.trim();
  const usage: ClaimMdUsage | null =
    rawUsage === "test" || rawUsage === "production" ? rawUsage : null;
  if (env.CLAIMMD_WEBHOOK_ENABLED !== "true") return { usage, bound: null, missing: [] };
  const accountKey = env.CLAIMMD_ACCOUNT_KEY ?? "";
  const payloadKey = env[CLAIMMD_WEBHOOK_PAYLOAD_KEY_ENV]?.trim() ?? "";
  const missing = [
    ...(accountKey ? [] : ["CLAIMMD_ACCOUNT_KEY"]),
    ...(usage ? [] : ["CLAIMMD_ACCOUNT_USAGE"]),
    ...(payloadKey ? [] : [CLAIMMD_WEBHOOK_PAYLOAD_KEY_ENV]),
    ...(runner ? [] : ["DATABASE_PLATFORM_URL"]),
  ];
  if (missing.length > 0 || !usage || !runner) return { usage, bound: null, missing };
  const cipher = createWebhookPayloadCipher(
    parseWebhookPayloadKey(payloadKey, CLAIMMD_WEBHOOK_PAYLOAD_KEY_ENV),
    CLAIMMD_WEBHOOK_KEY_ID,
    webhookCipherOptionsFromEnv(env, CLAIMMD_WEBHOOK_VENDOR, onV1Refused),
  );
  return { usage, bound: { usage, accountKey, cipher, runner }, missing: [] };
}
