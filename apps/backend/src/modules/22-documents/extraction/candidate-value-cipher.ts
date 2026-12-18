// apps/backend/src/modules/22-documents/extraction/candidate-value-cipher.ts — the per-tenant DEK envelope
// for `extraction_candidate.value_cipher` (M22 §3.3 / §3.6; F-235, #248).
//
// An extracted field value is PHI lifted off a referral fax. It is stored ONLY as an AES-256-GCM envelope
// under the M34 tenant DEK (the `TenantKeyProvider` M12/M31/M39 ciphers use), AAD bound to
// (module, table, column, org) so a ciphertext copied into another tenant's row cannot be opened. The DEK
// VERSION travels inside the envelope (`v1.<dekVersion>.<nonce>.<tag>.<ct>`, the M39 consent-notes
// precedent — this table has no separate wrapped-DEK column), so a rotated key ring still decrypts.
//
// The writeback commit decrypts on the SERVER from the stored row; a value is never taken from a client at
// commit time.
//
// TWO STORED FORMATS, told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<b64url dekVersion>.<nonce>.<tag>.<ct>   (base64url) the envelope above. What every row written before the `ring` scheme is, and
//                                               what the `legacy` scheme still writes, so the previous release can read it.
//   <dekVersion>:<base64>                       the shared "ring value" (ADR-0117, packages/shared ring-value-seal.ts, row-less variant): the
//                                               shared seal envelope under a per-column subkey of the tenant DEK (HKDF-SHA256), bound to the
//                                               organisation, the column `value_cipher`, the purpose and the DEK version. NOT bound to a
//                                               candidate row: the cipher is called with no row id, so a value can be moved to another row of
//                                               the same organisation and still open: the same limit as the `v1` AAD above. A `v1` envelope
//                                               never contains `:`.
// WHICH ONE IS WRITTEN is `M22_CANDIDATE_VALUE_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only; a release that
// predates the ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this
// release. READS open both, whatever the setting says. No backfill: a `v1.` row stays `v1.`. The `v1` code below is the hand-rolled cipher
// left in this file (arch:cipher-primitive baseline).
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingSealScheme,
  type RingValueErrors,
  type RowlessRingValueSpec,
  checkedRingSealScheme,
  openRowlessRingValue,
  ringSealSchemeFromEnv,
  sealRowlessRingValue,
  splitRingValue,
} from "@chartwarden/shared";

/** The variable that chooses the format NEW sealed values use. Reads open both whatever it says. */
export const CANDIDATE_VALUE_SEAL_SCHEME_ENV = "M22_CANDIDATE_VALUE_SEAL_SCHEME";

/** `M22_CANDIDATE_VALUE_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function candidateValueSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(CANDIDATE_VALUE_SEAL_SCHEME_ENV, env);
}

export interface CandidateValueCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

/** The slice of M34's `TenantKeyProvider` this cipher needs (structural — M22 has no M34 edge). */
export interface CandidateValueKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

export interface CandidateValueCipher {
  encrypt(organizationId: string, plaintext: string): Promise<string>;
  decrypt(organizationId: string, envelope: string): Promise<string>;
}

const aad = (organizationId: string): Buffer =>
  Buffer.from(`m22:extraction_candidate:value_cipher:${organizationId}`, "utf8");

const RING_UNREADABLE = "extraction_candidate value envelope failed to open";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error(RING_UNREADABLE),
};

const ringSpec = (organizationId: string): RowlessRingValueSpec => ({
  purpose: "m22.extraction-candidate",
  column: "value_cipher",
  organizationId,
});

export function createCandidateValueCipher(
  keys: CandidateValueKeyProvider,
  options: CandidateValueCipherOptions = {},
): CandidateValueCipher {
  const scheme = checkedRingSealScheme(CANDIDATE_VALUE_SEAL_SCHEME_ENV, options.scheme);
  return {
    async encrypt(organizationId, plaintext) {
      const dek = await keys.dekForOrg(organizationId);
      const { version, key } = dek;
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      if (scheme === "ring") {
        return sealRowlessRingValue(plaintext, dek, ringSpec(organizationId), ringErrors);
      }
      const nonce = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, nonce);
      c.setAAD(aad(organizationId));
      const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
      return [
        "v1",
        Buffer.from(version, "utf8").toString("base64url"),
        nonce.toString("base64url"),
        c.getAuthTag().toString("base64url"),
        ct.toString("base64url"),
      ].join(".");
    },
    async decrypt(organizationId, envelope) {
      const ring = splitRingValue(envelope); // a `v1.` envelope never contains `:`, so a `<legal version>:` prefix says "ring"
      if (ring) {
        const { key } = await keys.dekForOrgVersion(organizationId, ring.keyId);
        return openRowlessRingValue(ring, key, ringSpec(organizationId), ringErrors);
      }
      const [v, versionB64, nonce, tag, ct] = envelope.split(".");
      if (v !== "v1" || !versionB64 || !nonce || !tag || ct === undefined) {
        throw new Error("unrecognised extraction_candidate value envelope");
      }
      const version = Buffer.from(versionB64, "base64url").toString("utf8");
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: 16,
      });
      d.setAAD(aad(organizationId));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
    },
  };
}
