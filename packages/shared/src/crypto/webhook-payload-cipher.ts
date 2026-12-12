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
// READING `v1`: `WEBHOOK_PAYLOAD_ACCEPT_V1` (default `true`) says whether a stored `v1.` value may still be opened. `false` refuses it with
// the same opaque `SealOpenError` and reports the vendor and a count (`onV1Refused`), nothing from the row; it needs the `bound` scheme.
// NO BACKFILL. A `v1` row stays `v1` until its payload is deleted: M23 drops the cipher of a settled receipt at 90 days and M35
// processes a Stripe event within minutes, so the legacy reader goes away with the last such row, not with a rewrite job.
//
// The `v1` code below is the one hand-rolled cipher left in this file (arch:cipher-primitive baseline): it exists to read, and
// under `legacy` to write, the old format byte for byte.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { SealOpenError, openEnvelope, sealEnvelope } from "./seal-envelope";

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

/** The variable that says whether a stored `v1.` payload may still be READ (both callers read it). Default `true`. */
export const WEBHOOK_PAYLOAD_ACCEPT_V1_ENV = "WEBHOOK_PAYLOAD_ACCEPT_V1";

/** `WEBHOOK_PAYLOAD_ACCEPT_V1`: `true` (the default) or `false`. Any other value refuses (and never echoes the value). */
export function webhookAcceptV1FromEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  const raw = env[WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]?.trim().toLowerCase();
  if (!raw || raw === "true") return true;
  if (raw === "false") return false;
  throw new WebhookPayloadKeyError(`${WEBHOOK_PAYLOAD_ACCEPT_V1_ENV} must be 'true' or 'false'`);
}

/** What one refused `v1.` read reports: the vendor and how many this cipher has refused so far. Nothing from the row. */
export interface WebhookV1Refusal {
  readonly vendor: string;
  readonly count: number;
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
  /**
   * Whether a stored `v1.` payload may be read. Default `true`. `false` refuses every `v1.` read with the opaque `SealOpenError`
   * and needs the `bound` scheme (a cipher that writes `v1.` must be able to read it back).
   */
  readonly acceptV1?: boolean;
  /** Called on each refused `v1.` read. A throwing callback never changes the refusal. */
  readonly onV1Refused?: (refusal: WebhookV1Refusal) => void;
}

/** The options both vendors build their cipher from: the seal scheme and the accept-`v1` switch, read from one environment. */
export function webhookCipherOptionsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  vendor: string,
  onV1Refused?: (refusal: WebhookV1Refusal) => void,
): WebhookPayloadCipherOptions {
  return {
    vendor,
    scheme: webhookSealSchemeFromEnv(env),
    acceptV1: webhookAcceptV1FromEnv(env),
    ...(onV1Refused ? { onV1Refused } : {}),
  };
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
  const acceptV1 = options.acceptV1 ?? true;
  if (!acceptV1 && scheme === "legacy") {
    throw new WebhookPayloadKeyError(
      `${WEBHOOK_PAYLOAD_ACCEPT_V1_ENV}=false needs ${WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV}=bound: the legacy scheme writes v1 payloads`,
    );
  }
  let refused = 0;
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
      if (!stored.startsWith(`${BOUND_FORMAT}.`)) {
        if (!acceptV1 && stored.startsWith(`${LEGACY_FORMAT}.`)) {
          refused += 1;
          try {
            options.onV1Refused?.({ vendor, count: refused });
          } catch {
            // the report is a log line: a failing sink must not turn the refusal into a different error
          }
          throw new SealOpenError();
        }
        return legacyOpen(key, stored);
      }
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
