// apps/backend/src/modules/29-external-interfaces/inbound/inbound-crypto.ts — GAP-086. The per-tenant DEK envelope
// over the INBOUND side's sealed columns: `hl7_message_inbound.payload_cipher` / `.parsed_segments_cipher` and
// `external_feed_credential.secret_cipher` (the listener's mTLS bundle).
//
// TWO STORED FORMATS, told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<dekVersion>.<nonce>.<tag>.<ct>   the same AES-256-GCM house format as `outbound/dispatch-crypto.ts`; the AAD binds module +
//                                        table + column + tenant, so a blob lifted into another column or another org fails to open,
//                                        and the DEK version rides in the envelope so a rotated key ring still opens historical rows.
//                                        What every row written before the `ring` scheme is, and what the `legacy` scheme still writes.
//   <dekVersion>:<base64>                the shared "ring value" (ADR-0117, packages/shared ring-value-seal.ts): the shared seal envelope
//                                        under a per-column subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the
//                                        column and the DEK version. ROW-LESS: this cipher is called with no row id (the payload is sealed
//                                        before its row exists), so a value can be moved to another row of the same organisation and
//                                        column and still open, exactly as under the legacy AAD; it cannot cross organisations, columns
//                                        or DEK versions. A legacy value never contains `:`.
// WHICH ONE IS WRITTEN is `M29_INBOUND_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only. A release that predates
// the ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows (API, listener, parse
// worker) runs this release, and setting it back does not rewrite what `ring` wrote. READS open both whatever the setting. No backfill.
// The `v1.` code below is the hand-rolled cipher left in this file (arch:cipher-primitive baseline). The key provider is INJECTED
// (structural slice of M34's `TenantKeyProvider`).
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

/** The variable that chooses the format NEW inbound-side values are sealed in. Reads open both whatever it says. */
export const INBOUND_SEAL_SCHEME_ENV = "M29_INBOUND_SEAL_SCHEME";

/** `M29_INBOUND_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function inboundSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(INBOUND_SEAL_SCHEME_ENV, env);
}

export interface InboundCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

const RING_PURPOSE = "m29.hl7-inbound";
const UNREADABLE = "m29 inbound cipher envelope did not open";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error(UNREADABLE),
};

const ringSpec = (column: InboundSealedColumn, organizationId: string): RowlessRingValueSpec => ({
  purpose: RING_PURPOSE,
  column,
  organizationId,
});

export interface InboundTenantKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

/** The sealed inbound-side columns (each names its own AAD). */
export type InboundSealedColumn =
  | "hl7_message_inbound.payload"
  | "hl7_message_inbound.parsed_segments"
  | "external_feed_credential.secret";

export interface InboundCipher {
  encrypt(organizationId: string, column: InboundSealedColumn, plaintext: string): Promise<string>;
  decrypt(organizationId: string, column: InboundSealedColumn, sealed: string): Promise<string>;
}

const aad = (column: InboundSealedColumn, organizationId: string): Buffer =>
  Buffer.from(`m29:${column}:${organizationId}`, "utf8");

/** True when `value` has the shape of an envelope this cipher wrote, in either format (vs a legacy sha256 digest). */
export function isSealedEnvelope(value: string): boolean {
  const parts = value.split(".");
  return (parts.length === 5 && parts[0] === "v1") || splitRingValue(value) !== null;
}

export function createInboundCipher(
  keys: InboundTenantKeyProvider,
  options: InboundCipherOptions = {},
): InboundCipher {
  const scheme = checkedRingSealScheme(INBOUND_SEAL_SCHEME_ENV, options.scheme);
  return {
    async encrypt(organizationId, column, plaintext) {
      if (scheme === "ring") {
        const dek = await keys.dekForOrg(organizationId);
        return sealRowlessRingValue(plaintext, dek, ringSpec(column, organizationId), ringErrors);
      }
      const { version, key } = await keys.dekForOrg(organizationId);
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(column, organizationId));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [
        "v1",
        version,
        nonce.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },
    async decrypt(organizationId, column, sealed) {
      // a legacy value never contains `:`, so a `<legal version>:` prefix says "ring"
      const ring = splitRingValue(sealed);
      if (ring) {
        const { key } = await keys.dekForOrgVersion(organizationId, ring.keyId);
        return openRowlessRingValue(ring, key, ringSpec(column, organizationId), ringErrors);
      }
      const parts = sealed.split(".");
      if (parts.length !== 5 || parts[0] !== "v1") {
        throw new Error(`malformed ${column} cipher envelope`);
      }
      const [, version, nonceB64, tagB64, ctB64] = parts as [
        string,
        string,
        string,
        string,
        string,
      ];
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonceB64, "base64url"), {
        authTagLength: 16,
      });
      decipher.setAAD(aad(column, organizationId));
      decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(ctB64, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
