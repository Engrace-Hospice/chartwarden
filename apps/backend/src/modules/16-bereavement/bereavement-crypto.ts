// apps/backend/src/modules/16-bereavement/bereavement-crypto.ts — the per-tenant DEK envelope for M16's six
// `*_cipher` columns (GAP-129): `bereaved_contact.{email,phone,mailing_address,care_goals}_cipher`,
// `bereavement_physician_letter.personal_note_cipher` and `bereavement_contact_log.contact_notes_cipher`.
//
// Mirrors M31's `portal-crypto.ts` / M39's `consent-crypto.ts` / M12's `body-crypto.ts`: AES-256-GCM, the tenant DEK
// resolved through an INJECTED key provider (the composition root binds M34's `getTenantKeyProvider()`, so this file
// takes no edge on M34), and the AAD bound to (module, table, column, tenant) so a blob lifted into another column or
// another org fails to open. The DEK VERSION travels inside the blob (`v1.<dekVersion>.<nonce>.<tag>.<ciphertext>`),
// so rotation keeps historical rows openable via `dekForOrgVersion`.
//
// Before this, every `*_cipher` column was written NULL and a counselor's phone number, email and notes were
// discarded — the 13-month program had no stored way to contact anyone (GAP-129).
//
// TWO STORED FORMATS, told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<dekVersion>.<nonce>.<tag>.<ciphertext>   (base64url) the envelope above. What every row written before the `ring` scheme is, and
//                                                what the `legacy` scheme still writes, so the previous release can read it.
//   <dekVersion>:<base64>                        the shared "ring value" (ADR-0117, packages/shared ring-value-seal.ts, row-less variant): the
//                                                shared seal envelope under a per-column subkey of the tenant DEK (HKDF-SHA256), bound to the
//                                                organisation, the column (as named in `BereavementCipherColumn`), the purpose and the DEK
//                                                version. NOT bound to a row: this cipher is called with no row id (a row is sealed before it
//                                                has one), so a value can be moved to another row of the same organisation and column and
//                                                still open: the same limit as the `v1` AAD above. A `v1` blob never contains `:`.
// WHICH ONE IS WRITTEN is `M16_BEREAVEMENT_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only; a release that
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
export const BEREAVEMENT_SEAL_SCHEME_ENV = "M16_BEREAVEMENT_SEAL_SCHEME";

/** `M16_BEREAVEMENT_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function bereavementSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(BEREAVEMENT_SEAL_SCHEME_ENV, env);
}

export interface BereavementCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

/** The M34 key-ring slice this module needs. */
export interface BereavementKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion?(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

/** The sealed columns. */
export type BereavementCipherColumn =
  | "bereaved_contact.email"
  | "bereaved_contact.phone"
  | "bereaved_contact.mailing_address"
  | "bereaved_contact.care_goals"
  | "bereavement_physician_letter.personal_note"
  | "bereavement_contact_log.contact_notes"
  // ADR-0109 D10 (PR 3) — a virtual support group's / memorial service's meeting link.
  | "bereavement_support_group.join_url"
  | "bereavement_memorial_service.join_url";

export interface BereavementCipher {
  encrypt(
    organizationId: string,
    column: BereavementCipherColumn,
    plaintext: string,
  ): Promise<string>;
  decrypt(organizationId: string, column: BereavementCipherColumn, blob: string): Promise<string>;
}

/** The blob itself cannot be opened (an unrecognised format, a tampered or lifted ciphertext, a failed auth tag). NOT a key-provider outage: those propagate untouched. */
export class BereavementCipherBlobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BereavementCipherBlobError";
  }
}

const BLOB_VERSION = "v1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;

const aad = (organizationId: string, column: BereavementCipherColumn): Buffer =>
  Buffer.from(`m16:${column}:${organizationId}`, "utf8");

const RING_PURPOSE = "m16.bereavement";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new BereavementCipherBlobError("bereavement cipher blob failed to open"),
};

const ringSpec = (
  organizationId: string,
  column: BereavementCipherColumn,
): RowlessRingValueSpec => ({ purpose: RING_PURPOSE, column, organizationId });

export function createBereavementCipher(
  keys: BereavementKeyProvider,
  options: BereavementCipherOptions = {},
): BereavementCipher {
  const scheme = checkedRingSealScheme(BEREAVEMENT_SEAL_SCHEME_ENV, options.scheme);
  return {
    async encrypt(organizationId, column, plaintext) {
      const dek = await keys.dekForOrg(organizationId);
      const { version, key } = dek;
      if (key.byteLength !== KEY_BYTES) throw new Error("tenant DEK must be 32 bytes");
      if (scheme === "ring") {
        return sealRowlessRingValue(plaintext, dek, ringSpec(organizationId, column), ringErrors);
      }
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(organizationId, column));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [
        BLOB_VERSION,
        version,
        nonce.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },
    async decrypt(organizationId, column, blob) {
      const ring = splitRingValue(blob); // a `v1.` blob never contains `:`, so a `<legal version>:` prefix says "ring"
      if (ring) {
        // The key provider's own failures propagate as they are (see below); only a value that does not open is a blob error.
        const { key } = keys.dekForOrgVersion
          ? await keys.dekForOrgVersion(organizationId, ring.keyId)
          : await keys.dekForOrg(organizationId);
        return openRowlessRingValue(ring, key, ringSpec(organizationId, column), ringErrors);
      }
      const [v, dekVersion, nonce, tag, ct] = blob.split(".");
      if (v !== BLOB_VERSION || !dekVersion || !nonce || !tag || !ct) {
        throw new BereavementCipherBlobError("unrecognised bereavement cipher blob");
      }
      // The key provider's own failures (an outage, a rotated-out version) propagate as they are: they are retryable, a bad blob is not.
      const { key } = keys.dekForOrgVersion
        ? await keys.dekForOrgVersion(organizationId, dekVersion)
        : await keys.dekForOrg(organizationId);
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
          authTagLength: 16,
        });
        decipher.setAAD(aad(organizationId, column));
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        return Buffer.concat([
          decipher.update(Buffer.from(ct, "base64url")),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        throw new BereavementCipherBlobError("bereavement cipher blob failed to open");
      }
    },
  };
}
