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
//                                        column and the DEK version. The two MESSAGE columns are ROW-LESS (the payload is sealed before its
//                                        row exists), so a value can be moved to another row of the same organisation and column and
//                                        still open, exactly as under the legacy AAD; it cannot cross organisations, columns or DEK
//                                        versions. The FEED CREDENTIAL (`external_feed_credential.secret`) is ROW-BOUND: its writer
//                                        generates the row id before the insert, so a ring bundle opens only for that row. A legacy value
//                                        never contains `:` (and binds no row, as before).
// WHICH ONE IS WRITTEN is `M29_INBOUND_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only. A release that predates
// the ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows (API, listener, parse
// worker) runs this release, and setting it back does not rewrite what `ring` wrote. READS open both whatever the setting. No backfill.
// The `v1.` code below is the hand-rolled cipher left in this file (arch:cipher-primitive baseline). The key provider is INJECTED
// (structural slice of M34's `TenantKeyProvider`).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingSealScheme,
  type RingValueErrors,
  type RingValueParts,
  type RingValueSpec,
  type RowlessRingValueSpec,
  checkedRingSealScheme,
  openRingValue,
  openRowlessRingValue,
  ringSealSchemeFromEnv,
  sealRingValue,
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

/** The one column whose ring value is bound to its row (the writer generates the row id before the insert). */
const ROW_BOUND_COLUMN: InboundSealedColumn = "external_feed_credential.secret";

/** A missing row id reaches the shared seal as an empty field and is refused there (a usage error), never read as row-less. */
const rowBoundSpec = (
  column: InboundSealedColumn,
  organizationId: string,
  rowId: string | undefined,
): RingValueSpec => ({ ...ringSpec(column, organizationId), rowId: rowId ?? "" });

function sealRing(
  plaintext: string,
  dek: { readonly version: string; readonly key: Buffer },
  column: InboundSealedColumn,
  organizationId: string,
  rowId: string | undefined,
): string {
  return column === ROW_BOUND_COLUMN
    ? sealRingValue(plaintext, dek, rowBoundSpec(column, organizationId, rowId), ringErrors)
    : sealRowlessRingValue(plaintext, dek, ringSpec(column, organizationId), ringErrors);
}

function openRing(
  ring: RingValueParts,
  key: Buffer,
  column: InboundSealedColumn,
  organizationId: string,
  rowId: string | undefined,
): string {
  return column === ROW_BOUND_COLUMN
    ? openRingValue(ring, key, rowBoundSpec(column, organizationId, rowId), ringErrors)
    : openRowlessRingValue(ring, key, ringSpec(column, organizationId), ringErrors);
}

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
  /** `rowId` is the id of the row the value is written to; it is required (and bound) for `external_feed_credential.secret` under the
   *  `ring` scheme and ignored for every other column and under `legacy`. */
  encrypt(
    organizationId: string,
    column: InboundSealedColumn,
    plaintext: string,
    rowId?: string,
  ): Promise<string>;
  /** `rowId` as for `encrypt`: the id of the row the sealed value was read from. */
  decrypt(
    organizationId: string,
    column: InboundSealedColumn,
    sealed: string,
    rowId?: string,
  ): Promise<string>;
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
    async encrypt(organizationId, column, plaintext, rowId) {
      if (scheme === "ring") {
        const dek = await keys.dekForOrg(organizationId);
        return sealRing(plaintext, dek, column, organizationId, rowId);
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
    async decrypt(organizationId, column, sealed, rowId) {
      // a legacy value never contains `:`, so a `<legal version>:` prefix says "ring"
      const ring = splitRingValue(sealed);
      if (ring) {
        const { key } = await keys.dekForOrgVersion(organizationId, ring.keyId);
        return openRing(ring, key, column, organizationId, rowId);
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
