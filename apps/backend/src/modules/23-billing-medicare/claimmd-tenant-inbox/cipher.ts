// TWO STORED FORMATS in `claimmd_tenant_response_batch.payload_cipher` (the `key_version` column beside it names the DEK version in both):
//   nonce(12) | tag(16) | ciphertext      the layout below, with no version byte. What the `legacy` scheme writes, so the previous release can read it.
//   0x80 | nonce(12) | ciphertext | tag(16)   the shared seal envelope itself (ADR-0117, packages/shared seal-envelope.ts) under a per-column subkey of the
//                                   tenant DEK (HKDF-SHA256), bound to the organisation, the batch row, the account, the usage, the cursor and the DEK
//                                   version (`key_version`, authenticated: a relabelled version fails).
// WHICH ONE IS WRITTEN is `M23_CLAIMMD_INBOX_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `seal` only; a release that predates the ring format
// cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release. READS understand both. The batch
// table refuses every UPDATE and DELETE (migration 1503), so a legacy row is never re-sealed and its reader stays as long as such a row exists.
// A legacy value carries no marker (its first byte is a random nonce byte), so a value that starts with 0x80 is tried as ring first and, when it does
// not authenticate, as legacy; every other first byte is legacy. Both formats are authenticated, so the retry cannot accept a wrong value.
// The legacy code is the hand-rolled cipher left in this file (arch:cipher-primitive baseline).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingValueErrors,
  type RingValueSpec,
  SEAL_ENVELOPE_VERSION,
  isRingKeyId,
  openRingValue,
  sealRingValue,
  splitRingValue,
} from "@chartwarden/shared";

/** The variable that chooses the format NEW tenant inbox batches use. Reads understand both whatever it says. */
export const CLAIMMD_INBOX_SEAL_SCHEME_ENV = "M23_CLAIMMD_INBOX_SEAL_SCHEME";
export type ClaimMdInboxSealScheme = "legacy" | "ring";

/** `M23_CLAIMMD_INBOX_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function claimMdInboxSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ClaimMdInboxSealScheme {
  const raw = env[CLAIMMD_INBOX_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(`${CLAIMMD_INBOX_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

export interface TenantClaimMdInboxCipherOptions {
  /** The format NEW values are written in. Default: `M23_CLAIMMD_INBOX_SEAL_SCHEME` from the process environment (legacy when unset). */
  readonly scheme?: ClaimMdInboxSealScheme;
}

/** What an authentication failure of a ring open is, so a legacy value that starts with 0x80 can be told from a key or usage fault. */
class RingUnreadable extends Error {}

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("TENANT_DEK_INVALID"),
  unreadable: () => new RingUnreadable("CLAIMMD_RESPONSE_CIPHER_INVALID"),
};

const MAX_PLAINTEXT_BYTES = 8 * 1024 * 1024;
const LEGACY_OVERHEAD_BYTES = 28;
/** One byte more than the legacy overhead: the ring layout adds its version byte. */
const MAX_CIPHERTEXT_BYTES = MAX_PLAINTEXT_BYTES + LEGACY_OVERHEAD_BYTES + 1;

export interface TenantClaimMdInboxKeys {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

export interface TenantClaimMdInboxAad {
  readonly organizationId: string;
  readonly accountId: string;
  readonly batchId: string;
  readonly usage: "test" | "production";
  readonly afterCursor: string;
}

const aad = (input: TenantClaimMdInboxAad, keyVersion: string) =>
  Buffer.from(
    JSON.stringify([
      "chartwarden",
      "m23_claimmd_tenant_response_batch",
      1,
      input.organizationId,
      input.accountId,
      input.usage,
      input.batchId,
      input.afterCursor,
      keyVersion,
    ]),
    "utf8",
  );

const ringSpec = (input: TenantClaimMdInboxAad): RingValueSpec => ({
  purpose: "m23.claimmd-tenant-response-batch",
  column: "payload_cipher",
  organizationId: input.organizationId,
  rowId: input.batchId,
  bindings: { accountId: input.accountId, usage: input.usage, afterCursor: input.afterCursor },
});

/** AES-256-GCM using the owning tenant DEK; key version and all identity coordinates are authenticated. */
export function createTenantClaimMdInboxCipher(
  keys: TenantClaimMdInboxKeys,
  options: TenantClaimMdInboxCipherOptions = {},
) {
  const scheme = options.scheme ?? claimMdInboxSealSchemeFromEnv(process.env);
  return {
    async seal(input: TenantClaimMdInboxAad & { readonly plaintext: string }) {
      if (Buffer.byteLength(input.plaintext, "utf8") > MAX_PLAINTEXT_BYTES)
        throw new Error("CLAIMMD_RESPONSE_TOO_LARGE");
      const dek = await keys.dekForOrg(input.organizationId);
      const { version, key } = dek;
      if (key.byteLength !== 32) throw new Error("TENANT_DEK_INVALID");
      if (scheme === "ring") {
        // the ring format authenticates the version label as a plain label (the legacy format took any of 1-128 characters)
        if (!isRingKeyId(version))
          throw new Error("tenant DEK version label is not supported by the ring format");
        // the stored text is `<version>:<base64 envelope>`; the version lives in `key_version`, so only the envelope is kept
        const text = sealRingValue(input.plaintext, dek, ringSpec(input), ringErrors);
        const parts = splitRingValue(text);
        if (!parts) throw new Error("TENANT_DEK_INVALID");
        return { keyVersion: version, ciphertext: parts.envelope };
      }
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(input, version));
      const ciphertext = Buffer.concat([cipher.update(input.plaintext, "utf8"), cipher.final()]);
      return {
        keyVersion: version,
        ciphertext: Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]),
      };
    },
    async open(
      input: TenantClaimMdInboxAad & {
        readonly ciphertext: Buffer;
        readonly keyVersion: string;
      },
    ) {
      if (input.ciphertext.length < 29 || input.ciphertext.length > MAX_CIPHERTEXT_BYTES)
        throw new Error("CLAIMMD_RESPONSE_CIPHER_INVALID");
      const { key } = await keys.dekForOrgVersion(input.organizationId, input.keyVersion);
      if (key.byteLength !== 32) throw new Error("TENANT_DEK_INVALID");
      const triedRing = input.ciphertext[0] === SEAL_ENVELOPE_VERSION;
      if (triedRing) {
        try {
          return openRingValue(
            { keyId: input.keyVersion, envelope: input.ciphertext },
            key,
            ringSpec(input),
            ringErrors,
          );
        } catch (error) {
          // Not a ring value after all: a legacy value whose random nonce starts with the same byte. Anything else is a real fault.
          if (!(error instanceof RingUnreadable)) throw error;
        }
      }
      const decipher = createDecipheriv("aes-256-gcm", key, input.ciphertext.subarray(0, 12));
      decipher.setAAD(aad(input, input.keyVersion));
      decipher.setAuthTag(input.ciphertext.subarray(12, 28));
      try {
        return Buffer.concat([
          decipher.update(input.ciphertext.subarray(28)),
          decipher.final(),
        ]).toString("utf8");
      } catch (error) {
        // A value that failed BOTH opens (it started with 0x80) is refused with the one opaque code; any other legacy failure keeps its old shape.
        if (triedRing) throw new Error("CLAIMMD_RESPONSE_CIPHER_INVALID");
        throw error;
      }
    },
  };
}

/** Versioned envelope retained inside ciphertext so JSON/XML source bytes remain exact and distinguishable. */
export function encodeTenantClaimMdSource(input: {
  readonly sourceFormat: "json" | "xml";
  readonly rawPayload: string;
}): string {
  return JSON.stringify({
    version: 1,
    sourceFormat: input.sourceFormat,
    rawPayload: input.rawPayload,
  });
}

export function decodeTenantClaimMdSource(plaintext: string): {
  readonly sourceFormat: "json" | "xml";
  readonly rawPayload: string;
} {
  const value: unknown = JSON.parse(plaintext);
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    value.version !== 1 ||
    !("sourceFormat" in value) ||
    (value.sourceFormat !== "json" && value.sourceFormat !== "xml") ||
    !("rawPayload" in value) ||
    typeof value.rawPayload !== "string"
  )
    throw new Error("CLAIMMD_RESPONSE_ENVELOPE_INVALID");
  return { sourceFormat: value.sourceFormat, rawPayload: value.rawPayload };
}
