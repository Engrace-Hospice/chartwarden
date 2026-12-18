// apps/backend/src/modules/30-quality/cahps/phi-cipher.ts — GAP-087. The per-tenant DEK envelope M30's CAHPS
// pipeline seals PHI under: the caregiver contact on `cahps_decedent_sample`, the rendered vendor file on
// `cahps_export_job`, and the vendor-binding configuration (API keys) on `cahps_vendor_binding`.
//
// AES-256-GCM, AAD bound to (module, table, column, tenant) so a blob lifted into another column or another org
// fails to open. The DEK VERSION travels inside the envelope (`v1.<b64url version>.<nonce>.<tag>.<ct>`, the
// M22 candidate-value / M39 consent-notes precedent) so a rotated key ring still opens historical rows. The key
// provider is INJECTED (structural slice of M34's `TenantKeyProvider`), so M30 takes no M34 edge.
//
// TWO STORED FORMATS, told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<b64url version>.<nonce>.<tag>.<ct>   the envelope above. What every row written before the `ring` scheme is, and what the
//                                            `legacy` scheme still writes, so the previous release can read it. Never contains `:`.
//   <dekVersion>:<base64>                    the shared ring value (ADR-0117, packages/shared ring-value-seal.ts): the shared seal
//                                            envelope under a per-column subkey of the tenant DEK (HKDF-SHA256), bound to the
//                                            organisation, the column and the DEK version. ROW-LESS: the writers hold no row id at seal
//                                            time (the caregiver contact and the vendor configuration are sealed before the insert), so a
//                                            value can be moved to another row of the SAME organisation and column and still open, exactly
//                                            as the legacy AAD allows; it cannot cross an organisation, a column or a DEK version. The
//                                            sealed text is the base64 of the plaintext BYTES (the export file and the contact are bytes),
//                                            and a read returns those bytes.
// WHICH ONE IS WRITTEN is `M30_CAHPS_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only. A release that predates the
// ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release. READS
// open both whatever the scheme says. No backfill: a `v1.` row stays `v1.`. The `v1` reader and writer below stay in this file (arch:cipher-primitive
// baseline).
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

/** The variable that chooses the format NEW CAHPS PHI values use. Reads understand both whatever it says. */
export const CAHPS_SEAL_SCHEME_ENV = "M30_CAHPS_SEAL_SCHEME";

/** `M30_CAHPS_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function cahpsSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(CAHPS_SEAL_SCHEME_ENV, env);
}

export interface CahpsPhiCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

const SEAL_PURPOSE = "m30.cahps-phi";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("CAHPS PHI envelope did not open"),
};

const ringSpec = (organizationId: string, column: CahpsSealedColumn): RowlessRingValueSpec => ({
  purpose: SEAL_PURPOSE,
  column,
  organizationId,
});

/** The slice of M34's `TenantKeyProvider` this cipher needs. */
export interface CahpsKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

/** The three sealed columns (the AAD names them, so a blob never opens as a different column). */
export type CahpsSealedColumn =
  | "cahps_decedent_sample.primary_caregiver_contact_cipher"
  | "cahps_export_job.file_cipher"
  | "cahps_vendor_binding.configuration_cipher";

export interface CahpsPhiCipher {
  /** Seal `plaintext`; `keyVersion` is the integer the `*_key_version` columns record. */
  encrypt(
    organizationId: string,
    column: CahpsSealedColumn,
    plaintext: Buffer | string,
  ): Promise<{ readonly envelope: string; readonly keyVersion: number }>;
  decrypt(organizationId: string, column: CahpsSealedColumn, envelope: string): Promise<Buffer>;
}

const aad = (organizationId: string, column: CahpsSealedColumn): Buffer =>
  Buffer.from(`m30:${column}:${organizationId}`, "utf8");

/** `v3` / `3` / `2026-09-01.v3` → 3; anything without a digit run → 1 (the integer column's default). */
export function keyVersionInt(version: string): number {
  const digits = version.match(/\d+/g);
  const last = digits?.[digits.length - 1];
  const n = last === undefined ? 1 : Number.parseInt(last, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

export function createCahpsPhiCipher(
  keys: CahpsKeyProvider,
  options: CahpsPhiCipherOptions = {},
): CahpsPhiCipher {
  const scheme = checkedRingSealScheme(CAHPS_SEAL_SCHEME_ENV, options.scheme);
  return {
    async encrypt(organizationId, column, plaintext) {
      const dek = await keys.dekForOrg(organizationId);
      const { version, key } = dek;
      if (scheme === "ring") {
        const bytes = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext;
        return {
          envelope: sealRowlessRingValue(
            bytes.toString("base64"),
            dek,
            ringSpec(organizationId, column),
            ringErrors,
          ),
          keyVersion: keyVersionInt(version),
        };
      }
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      const nonce = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, nonce);
      c.setAAD(aad(organizationId, column));
      const ct = Buffer.concat([
        c.update(typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext),
        c.final(),
      ]);
      const envelope = [
        "v1",
        Buffer.from(version, "utf8").toString("base64url"),
        nonce.toString("base64url"),
        c.getAuthTag().toString("base64url"),
        ct.toString("base64url"),
      ].join(".");
      return { envelope, keyVersion: keyVersionInt(version) };
    },
    async decrypt(organizationId, column, envelope) {
      // A legacy value never contains `:`, so a `<legal version>:` prefix says "ring".
      const ring = splitRingValue(envelope);
      if (ring) {
        const { key } = await keys.dekForOrgVersion(organizationId, ring.keyId);
        return Buffer.from(
          openRowlessRingValue(ring, key, ringSpec(organizationId, column), ringErrors),
          "base64",
        );
      }
      const [v, versionB64, nonce, tag, ct] = envelope.split(".");
      if (v !== "v1" || !versionB64 || !nonce || !tag || ct === undefined) {
        throw new Error("unrecognised CAHPS PHI envelope");
      }
      const version = Buffer.from(versionB64, "base64url").toString("utf8");
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: 16,
      });
      d.setAAD(aad(organizationId, column));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]);
    },
  };
}
