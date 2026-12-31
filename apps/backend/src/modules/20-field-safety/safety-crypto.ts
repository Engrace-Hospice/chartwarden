// apps/backend/src/modules/20-field-safety/safety-crypto.ts — GAP-060: the per-tenant DEK envelope over M20's
// `_cipher` bytea columns (SOS / check-in coordinates, incident narrative, witnesses, action plan, resolution).
//
// Mirrors M8's `hearthnote-crypto.ts`: the key provider is INJECTED (no edge on M34; the composition root binds
// `getTenantKeyProvider()`), AES-256-GCM, the DEK version travels in the envelope so a rotation leaves historical
// rows openable, and the AAD binds the blob to (module, tenant) so a blob lifted into another tenant fails to
// open rather than decrypting into the wrong record. The stored value is the UTF-8 bytes of
// `v1.<dekVersion>.<nonce>.<tag>.<ciphertext>` (base64url parts), which is what the bytea columns hold.
//
// `decrypt` THROWS on anything it cannot authenticate, including M20-F16's no-coordinate sentinel — callers
// (`openCipher`, the §8.6 coordinate decipher) turn that into "unavailable", never into text.
//
// TWO STORED FORMATS (bytea holding UTF-8 text), told apart by the stored text (a reader never tries one and falls back to the other):
//   v1.<dekVersion>.<nonce>.<tag>.<ct>   (base64url parts) the envelope above. What every row written before the `ring` scheme is, and what the
//                                        `legacy` scheme still writes, so the previous release can read it. Never contains `:`.
//   <dekVersion>:<base64>                the shared ring value (ADR-0117, packages/shared ring-value-seal.ts): the shared seal envelope under a
//                                        per-label subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the purpose, the label
//                                        and the DEK version. ROW-LESS: the writers seal before the row exists, the port carries no row id
//                                        and the readers (M32's incident projection among them) are handed only the bytes, so a value can be
//                                        moved to another row of the SAME organisation and still open, exactly as the legacy AAD allows; it
//                                        cannot cross an organisation, a label or a DEK version. The label is the COLUMN
//                                        (safety-cipher-columns.ts): every write and read names the column it belongs to, so a value
//                                        copied into another column of the same organisation does not open. The legacy format has one
//                                        AAD for the whole module and ignores the column.
// WHICH ONE IS WRITTEN is `M20_FIELD_SAFETY_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `encrypt` only. A release that predates
// the ring format cannot read a ring value, so `ring` is switched on only after every process that reads these rows runs this release. READS
// open both whatever the scheme says. No backfill: a `v1.` row stays `v1.`, and the legacy reader stays in this file (arch:cipher-primitive
// baseline). THE SCOPE is the three tables the application role may UPDATE (`safety_check_in`, `safety_sos_alert`, `safety_incident`).
// `safety_sos_location_stream` is insert-only for that role, so a value written there could never be re-sealed: it has no writer today,
// and if one is added it must not be handed this cipher while the scheme is `ring`.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  type RingSealScheme,
  type RingValueErrors,
  type RowlessRingValueSpec,
  checkedRingSealScheme,
  isRingKeyId,
  openRowlessRingValue,
  ringSealSchemeFromEnv,
  sealRowlessRingValue,
  splitRingValue,
} from "@chartwarden/shared";
import { ChartWardenError } from "@chartwarden/types";
import { decodeCoordinates } from "./routes/coordinates";
import type { SafetyDecipherPort } from "./routes/read-service-drizzle";
import type { SafetyCipherPort } from "./routes/write-service";
import type { SafetyCipherColumn } from "./safety-cipher-columns";

/** The M34 key-ring slice this module needs. `dekForOrgVersion` is what makes rotation survivable. */
export interface SafetyTenantKeyProvider {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ version: string; key: Buffer }>;
}

const SCHEME = "v1";
const DEK_BYTES = 32;
const NONCE_BYTES = 12;
/** GCM tag length, pinned on decrypt: without it Node accepts a truncated (4-15 byte) tag. */
const TAG_BYTES = 16;

const aadFor = (organizationId: string): Buffer =>
  Buffer.from(`m20:field_safety:cipher:${organizationId}`, "utf8");

/** The variable that chooses the format NEW M20 sealed columns use. Reads understand both whatever it says. */
export const FIELD_SAFETY_SEAL_SCHEME_ENV = "M20_FIELD_SAFETY_SEAL_SCHEME";

/** `M20_FIELD_SAFETY_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function fieldSafetySealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(FIELD_SAFETY_SEAL_SCHEME_ENV, env);
}

export interface SafetyCipherOptions {
  /** The format NEW values are written in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

const SEAL_PURPOSE = "m20.field-safety";

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes"),
  unreadable: () => new Error("M20 cipher envelope did not open"),
};

/** The column label is required: a missing one (a caller outside the type system) is refused by the shared seal, never sealed under a default. */
const ringSpec = (organizationId: string, column: SafetyCipherColumn): RowlessRingValueSpec => ({
  purpose: SEAL_PURPOSE,
  column,
  organizationId,
});

/**
 * M34 errors that mean "this tenant has no usable key ring" (never provisioned, crypto-shredded, or the KEK adapter
 * is unbound). Matched by `name`: M20 has no import edge on M34, and the M34 classes set it. Anything else out of
 * the provider (a KMS timeout, a dropped DB connection) is a transient fault and must not read as "no key".
 */
const KEY_ABSENT_ERRORS: ReadonlySet<string> = new Set([
  "TenantKeyMissing",
  "TenantKeyDestroyed",
  "M34InfraPortUnbound",
]);

/** Codes `encryptOrNull` degrades on: the alert still goes out, without a location. */
const KEY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "SAFETY_CIPHER_UNBOUND",
  "SAFETY_KEY_UNAVAILABLE",
]);

/**
 * A key the tenant does not have is a stable 503 `SAFETY_CIPHER_UNBOUND` (#596, F-039: otherwise a generic 500);
 * a provider fault is a retryable 503 `SAFETY_KEY_UNAVAILABLE` and is reported through `onKeyFault` so it is
 * alerted on, not mistaken for a tenant that was never keyed (#666).
 */
async function resolveDek(
  keys: SafetyTenantKeyProvider,
  organizationId: string,
  onKeyFault: ((cause: unknown) => void) | undefined,
): Promise<{ version: string; key: Buffer }> {
  try {
    return await keys.dekForOrg(organizationId);
  } catch (cause) {
    const absent = cause instanceof Error && KEY_ABSENT_ERRORS.has(cause.name);
    if (!absent) {
      try {
        onKeyFault?.(cause);
      } catch {
        // a failing reporter must not replace the 503 and cost a panic alert its degraded path
      }
    }
    const refusal = absent
      ? new ChartWardenError(
          "SAFETY_CIPHER_UNBOUND",
          "this organization's encryption key is not available, so this record cannot be stored encrypted; nothing was recorded",
          503,
        )
      : new ChartWardenError(
          "SAFETY_KEY_UNAVAILABLE",
          "the encryption key service is unavailable, so this record cannot be stored encrypted; nothing was recorded; try again, and contact support if it persists",
          503,
        );
    refusal.cause = cause; // logged with the handled error; never sent to the client
    throw refusal;
  }
}

/**
 * Best-effort coordinate encryption for the panic paths (#622). A bound cipher over a tenant with no usable key ring
 * (or a faulting key provider) throws `SAFETY_CIPHER_UNBOUND` / `SAFETY_KEY_UNAVAILABLE`; for an SOS press or a check-in that must not cost the alert, so it answers `null`
 * and the caller stores the no-coordinate sentinel. Any other failure is a real fault and still propagates.
 */
export async function encryptOrNull(
  cipher: SafetyCipherPort,
  input: {
    readonly organizationId: string;
    readonly plaintext: string;
    readonly column: SafetyCipherColumn;
  },
): Promise<Buffer | null> {
  try {
    return await cipher.encrypt(input);
  } catch (err) {
    if (err instanceof ChartWardenError && KEY_REFUSAL_CODES.has(err.code)) return null;
    throw err;
  }
}

/** Build the write-side cipher and read-side decipher over one tenant key provider. */
export function createSafetyCiphers(
  keys: SafetyTenantKeyProvider,
  onKeyFault?: (cause: unknown) => void,
  options: SafetyCipherOptions = {},
): {
  readonly cipher: SafetyCipherPort;
  readonly decipher: SafetyDecipherPort;
} {
  const scheme = checkedRingSealScheme(FIELD_SAFETY_SEAL_SCHEME_ENV, options.scheme);
  const cipher: SafetyCipherPort = {
    async encrypt({ organizationId, plaintext, column }) {
      const dek = await resolveDek(keys, organizationId, onKeyFault);
      const { version, key } = dek;
      if (key.byteLength !== DEK_BYTES) throw new Error("tenant DEK must be 32 bytes");
      if (scheme === "ring") {
        // the ring format stores the version label beside the value, so it must be a plain label (the legacy format took any text)
        if (!isRingKeyId(version)) {
          throw new Error("tenant DEK version label cannot be stored in the ring format");
        }
        return Buffer.from(
          sealRowlessRingValue(plaintext, dek, ringSpec(organizationId, column), ringErrors),
          "utf8",
        );
      }
      const nonce = randomBytes(NONCE_BYTES);
      const c = createCipheriv("aes-256-gcm", key, nonce);
      c.setAAD(aadFor(organizationId));
      const ciphertext = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
      const envelope = [
        SCHEME,
        version,
        nonce.toString("base64url"),
        c.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
      return Buffer.from(envelope, "utf8");
    },
  };

  const decipher: SafetyDecipherPort = {
    async decrypt({ organizationId, cipher: stored, column }) {
      const text = Buffer.from(stored).toString("utf8");
      // A legacy value never contains `:`, so a `<legal version>:` prefix says "ring". A body that is not a ring body (the no-coordinate
      // sentinel `m20:no-coordinate-consent` is one) is refused here, before any key is asked for, exactly as a malformed v1 text is.
      const ringValue = splitRingValue(text);
      if (ringValue) {
        if (ringValue.envelope.byteLength === 0)
          throw new Error("M20 cipher envelope is malformed");
        const { key } = await keys.dekForOrgVersion(organizationId, ringValue.keyId);
        return openRowlessRingValue(ringValue, key, ringSpec(organizationId, column), ringErrors);
      }
      const [format, version, nonce, tag, ciphertext] = text.split(".");
      if (format !== SCHEME || !version || !nonce || !tag || ciphertext === undefined) {
        throw new Error("M20 cipher envelope is malformed");
      }
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: TAG_BYTES,
      });
      d.setAAD(aadFor(organizationId));
      const authTag = Buffer.from(tag, "base64url");
      if (authTag.byteLength !== TAG_BYTES) throw new Error("M20 cipher envelope is malformed");
      d.setAuthTag(authTag);
      return Buffer.concat([d.update(Buffer.from(ciphertext, "base64url")), d.final()]).toString(
        "utf8",
      );
    },
  };

  return { cipher, decipher };
}

/**
 * §8.6 — the `SafetyCoordinateDecipher` M32's incident projection needs: open one `posted_coordinates_cipher`
 * inside M20's boundary and answer a coordinate, or `null` for the no-consent sentinel / an unreadable blob
 * (never `0,0`). The org comes from the ambient request scope, which is what RLS pinned the read to.
 */
export function createCoordinateDecipher(
  decipher: SafetyDecipherPort,
  orgOf: () => string | undefined,
): (cipher: Uint8Array) => Promise<{ readonly lat: number; readonly lng: number } | null> {
  return async (cipher) => {
    const organizationId = orgOf();
    if (organizationId === undefined || organizationId === "") return null;
    try {
      const decoded = decodeCoordinates(
        await decipher.decrypt({
          organizationId,
          cipher,
          column: "safety_sos_alert.posted_coordinates_cipher",
        }),
      );
      return decoded === null ? null : { lat: decoded.lat, lng: decoded.lng };
    } catch {
      return null;
    }
  };
}

/** Resolves `getTenantKeyProvider()` lazily (M34 registers it during boot, after the seams are wired). */
export function lazyTenantKeys(resolve: () => SafetyTenantKeyProvider): SafetyTenantKeyProvider {
  return {
    dekForOrg: (organizationId) => resolve().dekForOrg(organizationId),
    dekForOrgVersion: (organizationId, version) =>
      resolve().dekForOrgVersion(organizationId, version),
  };
}
