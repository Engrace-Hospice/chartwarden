// @chartwarden/shared — at-rest cipher for a stored inbound webhook payload (lifted unchanged from M35's GAP-058
// `webhook-payload-crypto.ts` so M23's Claim.MD receipts use the same format; ADR-0117).
//
// TWO STORED FORMATS, told apart by their prefix (a reader never tries one and falls back to the other):
//   v1.<iv>.<tag>.<ciphertext>   (base64url) AES-256-GCM, random 96-bit IV. What every row written before this change
//                                is, and what the `legacy` scheme still writes so the previous release can read it.
//   v2.<envelope>                (base64url) the shared seal envelope (seal-envelope.ts, version byte 0x80). The AAD binds a
//                                purpose and three fields: the KEY ID, the EVENT ID and the VENDOR. A ciphertext copied onto
//                                another event's row, another vendor's table, or presented under another key id does not
//                                open, and every refusal is the one opaque `SealOpenError`.
// WHICH ONE IS WRITTEN is the caller's `scheme`: `legacy` (the default) or `bound` (`WEBHOOK_PAYLOAD_SEAL_SCHEME`). A release that
// predates `v2` refuses a `v2.` value as an unrecognised format, so `bound` is switched on only after every process that reads these
// rows understands it, and switching back to `legacy` does NOT rewrite what `bound` already wrote. READS always understand both.
//
// `dekRef` names the key id the payload was sealed under, so a caller can tell a row sealed under ANOTHER key from one that
// will not open. One cipher holds ONE key and decrypts only its own id: it never carries a previous key, so a rotated key does
// NOT decrypt old rows. (M23's Claim.MD sweep refuses a row under another id before decrypting; rotate only when no
// unsettled receipt remains.) Each caller owns a SEPARATE 32-byte key (base64 in its own env var) and names its VENDOR once, when
// it builds the cipher; the EVENT ID is passed per call. A direct key, not a KMS-wrapped envelope: the key id leaves room for
// that hardening.
//
// NO BACKFILL. A `v1` row stays `v1` until its payload is deleted: M23 drops the cipher of a settled receipt at 90 days and M35
// processes a Stripe event within minutes, so the legacy reader goes away with the last such row, not with a rewrite job.
//
// The `v1` code below is the one hand-rolled cipher left in this file (arch:cipher-primitive baseline): it exists to read, and
// under `legacy` to write, the old format byte for byte.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { openEnvelope, sealEnvelope } from "./seal-envelope";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const LEGACY_FORMAT = "v1";
const BOUND_FORMAT = "v2";
const SEAL_PURPOSE = "webhook-payload.v2";

/** The variable that chooses the format NEW writes use (both callers read it; reads understand both whatever it says). */
export const WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV = "WEBHOOK_PAYLOAD_SEAL_SCHEME";
export type WebhookSealScheme = "legacy" | "bound";

export class WebhookPayloadKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookPayloadKeyError";
  }
}

/** `WEBHOOK_PAYLOAD_SEAL_SCHEME`: `legacy` (the default) or `bound`. A typo refuses (and never echoes the value), it does not read as legacy. */
export function webhookSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): WebhookSealScheme {
  const raw = env[WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "bound") return "bound";
  throw new WebhookPayloadKeyError(
    `${WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV} must be 'legacy' or 'bound'`,
  );
}

/** Parse a base64 32-byte key, or throw (a wrong-length key must never silently weaken the cipher). */
export function parseWebhookPayloadKey(base64Key: string, envName: string): Buffer {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== KEY_BYTES) {
    throw new WebhookPayloadKeyError(
      `${envName} must decode to ${KEY_BYTES} bytes, got ${key.length}`,
    );
  }
  return key;
}

export interface WebhookPayloadCipherOptions {
  /** Who sends these payloads (`stripe`, `claimmd`): bound into every `v2` envelope, so one vendor's ciphertext never opens as another's. */
  readonly vendor: string;
  /** The format NEW writes use. Default `legacy`. */
  readonly scheme?: WebhookSealScheme;
}

export interface WebhookPayloadCipher {
  /** The id this cipher stamps on what it seals (`dekRef`) and the only id it can open: a stored `dekRef` that differs is another key's. */
  readonly keyId: string;
  readonly scheme: WebhookSealScheme;
  /** `eventId` is the vendor's id for the event (or whatever uniquely names the stored row); `bound` binds it, `legacy` ignores it. */
  encrypt(plaintext: string, eventId: string): { ciphertext: string; dekRef: string };
  /** Opens `v1` and `v2`. For `v2` the same `eventId` is required, else `SealOpenError`. */
  decrypt(ciphertext: string, eventId: string): string;
}

function legacySeal(key: Buffer, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [LEGACY_FORMAT, iv, tag, body]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
}

function legacyOpen(key: Buffer, stored: string): string {
  const [format, iv, tag, body] = stored.split(".");
  if (format !== LEGACY_FORMAT || !iv || !tag || body === undefined) {
    throw new WebhookPayloadKeyError("unrecognised webhook payload ciphertext format");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), {
    authTagLength: 16,
  });
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(body, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function createWebhookPayloadCipher(
  key: Buffer,
  keyId: string,
  options: WebhookPayloadCipherOptions,
): WebhookPayloadCipher {
  if (!keyId) throw new WebhookPayloadKeyError("a webhook payload cipher needs a key id");
  if (!options.vendor) throw new WebhookPayloadKeyError("a webhook payload cipher needs a vendor");
  const scheme = options.scheme ?? "legacy";
  const vendor = options.vendor;
  const contextFor = (eventId: string) => ({
    purpose: SEAL_PURPOSE,
    fields: { keyId, eventId, vendor },
  });
  return {
    keyId,
    scheme,
    encrypt(plaintext, eventId) {
      if (scheme === "legacy") return { ciphertext: legacySeal(key, plaintext), dekRef: keyId };
      const bytes = Buffer.from(plaintext, "utf8");
      let envelope: Buffer;
      try {
        envelope = sealEnvelope(key, bytes, contextFor(eventId));
      } finally {
        bytes.fill(0);
      }
      return { ciphertext: `${BOUND_FORMAT}.${envelope.toString("base64url")}`, dekRef: keyId };
    },
    decrypt(stored, eventId) {
      if (!stored.startsWith(`${BOUND_FORMAT}.`)) return legacyOpen(key, stored);
      const opened = openEnvelope(
        key,
        Buffer.from(stored.slice(BOUND_FORMAT.length + 1), "base64url"),
        contextFor(eventId),
      );
      try {
        return opened.toString("utf8");
      } finally {
        opened.fill(0);
      }
    },
  };
}
