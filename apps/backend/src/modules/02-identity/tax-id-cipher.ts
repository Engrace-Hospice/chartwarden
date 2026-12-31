// apps/backend/src/modules/02-identity/tax-id-cipher.ts — the envelope cipher for `provider_entity.tax_id_encrypted`.
//
// The EIN is sealed under the tenant's OWN DEK from M34's key ring, the same shape as M20's `safety-crypto` and M8's
// `hearthnote-crypto`: the key provider is INJECTED (the composition root binds `getTenantKeyProvider()`, so M2 takes no
// edge on M34), AES-256-GCM, and the DEK version travels in the envelope so a key rotation leaves historical rows
// openable. The AAD binds the blob to this purpose, the tenant AND the owning provider_entity row, so a blob lifted into
// another tenant, another row of the same tenant, or another column sealed under the same DEK, refuses to open instead
// of decrypting into the wrong record.
//
// TWO STORED FORMATS in the `tax_id_encrypted` text column, told apart by the stored text (a reader never tries one and falls back to the other):
//   v2.<dekVersion>.<nonce>.<tag>.<ciphertext>   (base64url parts) the envelope above. What every row written before the `ring` scheme is, and what
//                                   the `legacy` scheme still writes, so the previous release can read it. Never contains `:`.
//   <dekVersion>:<base64>           the shared "ring value" (ADR-0117, packages/shared ring-value-seal.ts): the shared seal envelope under a per-column
//                                   subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the provider_entity row, the column and the
//                                   DEK version. A relabelled version fails authentication.
// WHICH ONE IS WRITTEN is `M2_TAX_ID_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only; a release that predates the ring format
// cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release. READS understand both. No
// backfill: a `v2.` row stays `v2.`. The legacy code below is the hand-rolled cipher left in this file (arch:cipher-primitive baseline).
//
// Fail-closed: an unbound key ring throws from `dekForOrg`, so there is no path that stores an EIN in the clear.
// `decrypt` exists to prove the format and for a future billing/support reader; no route returns a tax id.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingValueErrors,
  type RingValueSpec,
  isRingKeyId,
  openRingValue,
  sealRingValue,
  splitRingValue,
} from "@chartwarden/shared";

/** The variable that chooses the format NEW sealed tax ids use. Reads understand both whatever it says. */
export const TAX_ID_SEAL_SCHEME_ENV = "M2_TAX_ID_SEAL_SCHEME";
export type TaxIdSealScheme = "legacy" | "ring";

/** `M2_TAX_ID_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function taxIdSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): TaxIdSealScheme {
  const raw = env[TAX_ID_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(`${TAX_ID_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

export interface TaxIdCipherOptions {
  /** The format NEW values are written in. Default: `M2_TAX_ID_SEAL_SCHEME` from the process environment (legacy when unset). */
  readonly scheme?: TaxIdSealScheme;
}

/** The M34 key-ring slice this module needs. `dekForOrgVersion` is what makes rotation survivable. */
export interface TaxIdKeyProvider {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ version: string; key: Buffer }>;
}

export interface TaxIdCipher {
  encrypt(input: {
    organizationId: string;
    providerEntityId: string;
    plaintext: string;
  }): Promise<string>;
  decrypt(input: {
    organizationId: string;
    providerEntityId: string;
    sealed: string;
  }): Promise<string>;
}

// v2: the AAD gained the provider-entity id; a v1 envelope is rejected as malformed (demo data is reseeded).
const SCHEME = "v2";
const DEK_BYTES = 32;
const NONCE_BYTES = 12;
/** GCM tag length, pinned on decrypt: without it Node accepts a truncated (4-15 byte) tag. */
const TAG_BYTES = 16;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Both ids are uuids; refusing anything else keeps the ":"-joined AAD unambiguous for every future caller. */
const aadFor = (organizationId: string, providerEntityId: string): Buffer => {
  if (!UUID_PATTERN.test(organizationId) || !UUID_PATTERN.test(providerEntityId))
    throw new Error("tax-id AAD requires uuid organization and provider-entity ids");
  return Buffer.from(`m2:provider_entity:tax_id:${organizationId}:${providerEntityId}`, "utf8");
};

const SEAL_PURPOSE = "m2.provider-entity-tax-id";
const SEAL_COLUMN = "tax_id_encrypted";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("tax-id envelope could not be opened"),
};

/** The same uuid check the legacy AAD makes; ids are lowercased so the case a caller spells them in never changes what opens. */
const ringSpec = (organizationId: string, providerEntityId: string): RingValueSpec => {
  if (!UUID_PATTERN.test(organizationId) || !UUID_PATTERN.test(providerEntityId))
    throw new Error("tax-id AAD requires uuid organization and provider-entity ids");
  return {
    purpose: SEAL_PURPOSE,
    column: SEAL_COLUMN,
    organizationId: organizationId.toLowerCase(),
    rowId: providerEntityId.toLowerCase(),
  };
};

export function createTaxIdCipher(
  keys: TaxIdKeyProvider,
  options: TaxIdCipherOptions = {},
): TaxIdCipher {
  const scheme = options.scheme ?? taxIdSealSchemeFromEnv(process.env);
  return {
    async encrypt({ organizationId, providerEntityId, plaintext }) {
      if (scheme === "ring") {
        const spec = ringSpec(organizationId, providerEntityId);
        const dek = await keys.dekForOrg(organizationId);
        // the ring format stores the version label beside the value, so it must be a plain label (the legacy format took any)
        if (!isRingKeyId(dek.version))
          throw new Error("tenant DEK version label is not supported by the ring format");
        return sealRingValue(plaintext, dek, spec, ringErrors);
      }
      const { version, key } = await keys.dekForOrg(organizationId);
      if (key.byteLength !== DEK_BYTES) throw new Error("tenant DEK must be 32 bytes");
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aadFor(organizationId, providerEntityId));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [
        SCHEME,
        version,
        nonce.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },

    async decrypt({ organizationId, providerEntityId, sealed }) {
      const ringValue = splitRingValue(sealed); // a legacy value never contains `:`, so a `<legal version>:` prefix says "ring"
      if (ringValue) {
        const spec = ringSpec(organizationId, providerEntityId);
        const { key } = await keys.dekForOrgVersion(organizationId, ringValue.keyId);
        return openRingValue(ringValue, key, spec, ringErrors);
      }
      const parts = sealed.split(".");
      const [scheme, version, nonce, tag, ciphertext] = parts;
      if (
        parts.length !== 5 ||
        scheme !== SCHEME ||
        !version ||
        !nonce ||
        !tag ||
        ciphertext === undefined
      ) {
        throw new Error("tax-id envelope is malformed");
      }
      const authTag = Buffer.from(tag, "base64url");
      const nonceBytes = Buffer.from(nonce, "base64url");
      if (authTag.byteLength !== TAG_BYTES || nonceBytes.byteLength !== NONCE_BYTES) {
        throw new Error("tax-id envelope is malformed");
      }
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      if (key.byteLength !== DEK_BYTES) throw new Error("tenant DEK must be 32 bytes");
      const decipher = createDecipheriv("aes-256-gcm", key, nonceBytes, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(aadFor(organizationId, providerEntityId));
      decipher.setAuthTag(authTag);
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
