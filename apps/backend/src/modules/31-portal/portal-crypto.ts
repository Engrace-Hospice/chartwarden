// apps/backend/src/modules/31-portal/portal-crypto.ts — the DEK envelope over M31's one operator-written
// free-text column, `portal_account.status_change_reason_cipher` (#117).
//
// Mirrors M39's `consent-crypto.ts` exactly, including the port shape: the key provider is INJECTED, so
// this file takes no edge on M34 and the composition root binds `getTenantKeyProvider()`. The AAD binds
// the ciphertext to (module, table, column, tenant), so a blob lifted from another column or another org
// fails to open rather than decrypting into the wrong context.
//
// There is deliberately no `decrypt` on the REASON cipher. Nothing reads the reason back yet — the admin roster projects
// ids, enums and instants and never a cipher (the store's own rule) — and shipping an unused decrypt path
// would be a PHI read surface with no audit behind it. The version prefix is what makes adding one later
// safe: the DEK version travels with the blob, so rotation keeps historical rows openable.
//
// TWO STORED FORMATS (all three ciphers below), told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<dekVersion>.<nonce>.<tag>.<ct>   (base64url parts; the PHI cipher base64url-encodes the version too) the envelope above.
//                                        What every row written before the `ring` scheme is, and what the `legacy` scheme still
//                                        writes, so the previous release can read it. Never contains `:`.
//   <dekVersion>:<base64>                the shared ring value (ADR-0117, packages/shared ring-value-seal.ts): the shared seal
//                                        envelope under a per-column subkey of the tenant DEK (HKDF-SHA256), bound to the
//                                        organisation, the column and the DEK version. ROW-LESS: these writers seal before the row
//                                        exists and their interfaces carry no row id, so a value can be moved to another row of the
//                                        SAME organisation and column and still open, exactly as the legacy AAD allows; it cannot
//                                        cross an organisation, a column or a DEK version. The PHI cipher (which carries bytes, the
//                                        staged upload) seals the base64 of the plaintext bytes and a read returns those bytes; the
//                                        reason and room ciphers seal their UTF-8 text as it is.
// WHICH ONE IS WRITTEN is `M31_PORTAL_SEAL_SCHEME` (`legacy`, the default, or `ring`), one setting for the three ciphers, applied to
// `encrypt` only. A release that predates the ring format cannot read a ring value, so `ring` is switched on only after every process
// that reads these rows runs this release. READS open both whatever the scheme says. No backfill: a `v1.` row stays `v1.`. The `v1`
// readers and writers stay in this file (arch:cipher-primitive baseline).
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

/** The variable that chooses the format NEW portal values use (reason, room, PHI). Reads understand both whatever it says. */
export const PORTAL_SEAL_SCHEME_ENV = "M31_PORTAL_SEAL_SCHEME";

/** `M31_PORTAL_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function portalSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(PORTAL_SEAL_SCHEME_ENV, env);
}

export interface PortalCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

const SEAL_PURPOSE = "m31.portal";
const REASON_COLUMN = "portal_account.status_change_reason";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("portal envelope did not open"),
};

const ringSpec = (organizationId: string, column: string): RowlessRingValueSpec => ({
  purpose: SEAL_PURPOSE,
  column,
  organizationId,
});

/** The M34 key-ring slice this module needs: one per-tenant DEK, versioned. */
export interface PortalTenantKeyProvider {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
  /** GAP-095 — the historical DEK a sealed blob names (rotation keeps old blobs openable). */
  dekForOrgVersion?(
    organizationId: string,
    version: string,
  ): Promise<{ version: string; key: Buffer }>;
}

/** Seals one operator-written reason for one tenant. Absent from `PortalRouteDeps` ⇒ the route refuses. */
export interface PortalReasonCipher {
  encrypt(organizationId: string, plaintext: string): Promise<string>;
}

/** AES-256-GCM envelope; the DEK version is embedded so rotation retains decryptability. */
export function createPortalReasonCipher(
  keys: PortalTenantKeyProvider,
  options: PortalCipherOptions = {},
): PortalReasonCipher {
  const scheme = checkedRingSealScheme(PORTAL_SEAL_SCHEME_ENV, options.scheme);
  return {
    async encrypt(organizationId, plaintext) {
      const dek = await keys.dekForOrg(organizationId);
      if (scheme === "ring") {
        return sealRowlessRingValue(
          plaintext,
          dek,
          ringSpec(organizationId, REASON_COLUMN),
          ringErrors,
        );
      }
      const { version, key } = dek;
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(
        Buffer.from(`m31:portal_account:status_change_reason:${organizationId}`, "utf8"),
      );
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [
        "v1",
        version,
        nonce.toString("base64url"),
        tag.toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },
  };
}

// ── F-220 (#248): the two `telehealth_visit` vendor-room columns ─────────────────────────────────────────────
// `vendor_room_id_cipher` / `vendor_room_url_cipher` (both NOT NULL, §3.6 audit-denylisted) are written once, at
// the lazy room mint, through the SAME per-tenant DEK provider (`dekForOrg`/`getTenantKeyProvider`, the M39
// `consent-crypto.ts` / M8 `hearthnote-crypto.ts` / this file's reason cipher). GAP-095: the join route now opens the sealed url to hand
// the caller the real vendor room, and `/end` opens the id to close it at the vendor (previously unread — see `outbox-consumers/m17-visit-cancelled-
// telehealth.ts`), and an unused decrypt would be a PHI read surface with no audit behind it. The AAD binds the blob to
// (module, table, column, tenant), so a room id lifted into the url column — or into another org — fails to open.

/** The two sealed vendor-room columns. */
export type PortalRoomColumn = "vendor_room_id" | "vendor_room_url";

/** Seals one vendor-room value for one tenant. */
export interface PortalRoomCipher {
  encrypt(organizationId: string, column: PortalRoomColumn, plaintext: string): Promise<string>;
  /**
   * GAP-095 — opens a sealed room value so the join route can hand the caller the REAL vendor url (and the
   * end route can address the vendor room). Throws on a malformed / foreign / tampered blob.
   */
  decrypt(organizationId: string, column: PortalRoomColumn, envelope: string): Promise<string>;
}

/** AES-256-GCM envelope over the two `telehealth_visit` room columns; DEK version embedded for rotation. */
export function createPortalRoomCipher(
  keys: PortalTenantKeyProvider,
  options: PortalCipherOptions = {},
): PortalRoomCipher {
  const scheme = checkedRingSealScheme(PORTAL_SEAL_SCHEME_ENV, options.scheme);
  const ringColumn = (column: PortalRoomColumn): string => `telehealth_visit.${column}`;
  return {
    async encrypt(organizationId, column, plaintext) {
      const dek = await keys.dekForOrg(organizationId);
      if (scheme === "ring") {
        return sealRowlessRingValue(
          plaintext,
          dek,
          ringSpec(organizationId, ringColumn(column)),
          ringErrors,
        );
      }
      const { version, key } = dek;
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(`m31:telehealth_visit:${column}:${organizationId}`, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [
        "v1",
        version,
        nonce.toString("base64url"),
        tag.toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    },
    async decrypt(organizationId, column, envelope) {
      // A legacy value never contains `:`, so a `<legal version>:` prefix says "ring".
      const ring = splitRingValue(envelope);
      if (ring) {
        if (!keys.dekForOrgVersion)
          throw new Error("tenant key provider cannot open a versioned DEK");
        const { key } = await keys.dekForOrgVersion(organizationId, ring.keyId);
        return openRowlessRingValue(
          ring,
          key,
          ringSpec(organizationId, ringColumn(column)),
          ringErrors,
        );
      }
      // `v1.<dekVersion>.<nonce>.<tag>.<ct>` — base64url parts never contain "."; the version may.
      const parts = envelope.split(".");
      const [v] = parts;
      const [nonce, tag, ct] = parts.slice(-3);
      const version = parts.slice(1, -3).join(".");
      if (v !== "v1" || parts.length < 5 || !version || !nonce || !tag || ct === undefined) {
        throw new Error("unrecognised telehealth_visit room envelope");
      }
      if (!keys.dekForOrgVersion)
        throw new Error("tenant key provider cannot open a versioned DEK");
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: 16,
      });
      d.setAAD(Buffer.from(`m31:telehealth_visit:${column}:${organizationId}`, "utf8"));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
    },
  };
}

// ── GAP-092: the account contact columns + the staged-upload bytes ───────────────────────────────────────────────
// `portal_account.{display_name,email,phone}_cipher` (written at invitation issue) and
// `portal_document_upload.content_cipher` (the encrypted STAGING of a caregiver's upload) seal under the SAME
// per-tenant DEK provider. Unlike the reason / room ciphers this one OPENS what it seals, because the staged bytes
// must be handed to M22 on `upload-complete`. The AAD binds the blob to (module, table.column, tenant), so a blob
// lifted into another column or another org fails to open.

/** The sealed columns this cipher serves. */
export type PortalPhiColumn =
  | "portal_account.display_name_cipher"
  | "portal_account.email_cipher"
  | "portal_account.phone_cipher"
  | "portal_document_upload.content_cipher";

export interface PortalPhiCipher {
  /** Seal `plaintext`; `keyVersion` is the integer a `*_key_version` column records. */
  encrypt(
    organizationId: string,
    column: PortalPhiColumn,
    plaintext: Buffer | string,
  ): Promise<{ readonly envelope: string; readonly keyVersion: number }>;
  decrypt(organizationId: string, column: PortalPhiColumn, envelope: string): Promise<Buffer>;
}

const phiAad = (organizationId: string, column: PortalPhiColumn): Buffer =>
  Buffer.from(`m31:${column}:${organizationId}`, "utf8");

/** `v3` / `2026.v12` becomes the trailing run of numerals; anything without one becomes 1 (the integer column's default). */
function dekVersionInt(version: string): number {
  const runs = version.match(/\d+/g);
  const last = runs?.[runs.length - 1];
  const n = last === undefined ? 1 : Number.parseInt(last, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

export function createPortalPhiCipher(
  keys: PortalTenantKeyProvider,
  options: PortalCipherOptions = {},
): PortalPhiCipher {
  const scheme = checkedRingSealScheme(PORTAL_SEAL_SCHEME_ENV, options.scheme);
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
          keyVersion: dekVersionInt(version),
        };
      }
      if (key.byteLength !== 32) throw new Error("tenant DEK must be 32 bytes");
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(phiAad(organizationId, column));
      const ciphertext = Buffer.concat([
        cipher.update(typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext),
        cipher.final(),
      ]);
      const envelope = [
        "v1",
        Buffer.from(version, "utf8").toString("base64url"),
        nonce.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
      return { envelope, keyVersion: dekVersionInt(version) };
    },
    async decrypt(organizationId, column, envelope) {
      // A legacy value never contains `:`, so a `<legal version>:` prefix says "ring".
      const ring = splitRingValue(envelope);
      if (ring) {
        if (!keys.dekForOrgVersion)
          throw new Error("tenant key provider cannot open a versioned DEK");
        const { key } = await keys.dekForOrgVersion(organizationId, ring.keyId);
        return Buffer.from(
          openRowlessRingValue(ring, key, ringSpec(organizationId, column), ringErrors),
          "base64",
        );
      }
      const [v, versionB64, nonce, tag, ct] = envelope.split(".");
      if (v !== "v1" || !versionB64 || !nonce || !tag || ct === undefined) {
        throw new Error("unrecognised portal PHI envelope");
      }
      if (!keys.dekForOrgVersion)
        throw new Error("tenant key provider cannot open a versioned DEK");
      const version = Buffer.from(versionB64, "base64url").toString("utf8");
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: 16,
      });
      d.setAAD(phiAad(organizationId, column));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]);
    },
  };
}
