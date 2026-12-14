// Shared Claim.MD protected-payload cipher. Account keys never enter this module; only the secret-manager key ring does.
//
// TWO STORED FORMATS, told apart by the three-byte prefix (a reader never tries one and falls back to the other):
//   v1.<keyId>. nonce(12) tag(16) ciphertext     sealed straight under the ring key, AAD `<purpose>:<stream>:<item>`. What every value written before the
//                                  `bound` scheme is, and what the `legacy` scheme still writes, so the previous release can read it.
//   v2.<keyId>. 0x80 nonce(12) ciphertext tag(16)   the shared seal envelope (ADR-0117, packages/shared seal-envelope.ts) under a per-purpose subkey of the
//                                  ring key (HKDF-SHA256, salt = purpose), bound to the purpose, the key id, the stream and the item.
// WHICH ONE IS WRITTEN is `CLAIMMD_PAYLOAD_SEAL_SCHEME` (`legacy`, the default, or `bound`), applied to `seal` only; a release that predates `v2.` cannot read
// it, so `bound` is switched on only after every process that reads these payloads runs this release. READS understand both. No backfill: a `v1.` payload
// stays `v1.`. The legacy code below is the hand-rolled cipher left in this file (arch:cipher-primitive baseline).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { SealOpenError, openEnvelope, sealEnvelope } from "@chartwarden/shared";

/** The variable that chooses the format NEW protected payloads use. Reads understand both whatever it says. */
export const CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV = "CLAIMMD_PAYLOAD_SEAL_SCHEME";
export type ClaimMdPayloadSealScheme = "legacy" | "bound";

/** `CLAIMMD_PAYLOAD_SEAL_SCHEME`: `legacy` (the default) or `bound`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function claimMdPayloadSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ClaimMdPayloadSealScheme {
  const raw = env[CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "bound") return "bound";
  throw new Error(`${CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV} must be 'legacy' or 'bound'`);
}

export interface ClaimMdPayloadCipherOptions {
  /** The format NEW payloads are written in. Default: `CLAIMMD_PAYLOAD_SEAL_SCHEME` from the process environment (legacy when unset). */
  readonly scheme?: ClaimMdPayloadSealScheme;
}

const SUBKEY_INFO = "claimmd-protected-payload";
const SUBKEY_BYTES = 32;

function subkeyFor(ringKey: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", ringKey, purpose, SUBKEY_INFO, SUBKEY_BYTES));
}

export interface ClaimMdPayloadKeyRing {
  readonly activeId: string;
  readonly byId: ReadonlyMap<string, Buffer>;
}
export interface ClaimMdProtectedPayloadCipher {
  seal(streamId: string, itemId: string, plaintext: string): Buffer;
  open(streamId: string, itemId: string, sealed: Buffer): string;
}

export function createClaimMdProtectedPayloadCipher(
  keys: ClaimMdPayloadKeyRing,
  purpose:
    | "claimmd-response:v1"
    | "claimmd-era:v1"
    | "claimmd-era-resolution:v1"
    | "claimmd-era-stage:v1",
  maxBytes = 32 * 1024 * 1024,
  options: ClaimMdPayloadCipherOptions = {},
): ClaimMdProtectedPayloadCipher {
  const scheme = options.scheme ?? claimMdPayloadSealSchemeFromEnv(process.env);
  const key = keys.byId.get(keys.activeId);
  if (!key || key.length !== 32 || !/^[A-Za-z0-9._-]{1,64}$/.test(keys.activeId))
    throw new Error("Claim.MD protected payload key ring is unavailable");
  // The prefix is read back up to its first dot after `v2.`, so a key id with a dot could be written but never read: refuse it up front.
  if (scheme === "bound" && keys.activeId.includes("."))
    throw new Error("Claim.MD protected payload key ring is unavailable");
  const aad = (streamId: string, itemId: string) => Buffer.from(`${purpose}:${streamId}:${itemId}`);
  return {
    seal(streamId, itemId, plaintext) {
      const bytes = Buffer.from(plaintext, "utf8");
      if (bytes.length > maxBytes)
        throw new Error("Claim.MD protected payload exceeds configured size limit");
      if (scheme === "bound") {
        const subkey = subkeyFor(key, purpose);
        try {
          const envelope = sealEnvelope(subkey, bytes, {
            purpose,
            fields: { keyId: keys.activeId, streamId, itemId },
          });
          return Buffer.concat([Buffer.from(`v2.${keys.activeId}.`), envelope]);
        } finally {
          subkey.fill(0);
          bytes.fill(0);
        }
      }
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(streamId, itemId));
      const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
      return Buffer.concat([
        Buffer.from(`v1.${keys.activeId}.`),
        nonce,
        cipher.getAuthTag(),
        encrypted,
      ]);
    },
    open(streamId, itemId, sealed) {
      const marker = sealed.indexOf(46, 3);
      const prefix = sealed.subarray(0, 3).toString();
      if ((prefix !== "v1." && prefix !== "v2.") || marker < 4 || marker > 70)
        throw new Error("Claim.MD protected payload ciphertext is invalid");
      const id = sealed.subarray(3, marker).toString();
      const oldKey = keys.byId.get(id);
      if (!oldKey || oldKey.length !== 32 || sealed.length < marker + 1 + 28)
        throw new Error("Claim.MD protected payload key is unavailable");
      const start = marker + 1;
      if (prefix === "v2.") {
        const subkey = subkeyFor(oldKey, purpose);
        try {
          const plaintext = openEnvelope(subkey, sealed.subarray(start), {
            purpose,
            fields: { keyId: id, streamId, itemId },
          });
          try {
            return plaintext.toString("utf8");
          } finally {
            plaintext.fill(0);
          }
        } catch (error) {
          if (error instanceof SealOpenError)
            throw new Error("Claim.MD protected payload authentication failed");
          throw error;
        } finally {
          subkey.fill(0);
        }
      }
      const decipher = createDecipheriv("aes-256-gcm", oldKey, sealed.subarray(start, start + 12));
      decipher.setAAD(aad(streamId, itemId));
      decipher.setAuthTag(sealed.subarray(start + 12, start + 28));
      try {
        return Buffer.concat([
          decipher.update(sealed.subarray(start + 28)),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        throw new Error("Claim.MD protected payload authentication failed");
      }
    },
  };
}
