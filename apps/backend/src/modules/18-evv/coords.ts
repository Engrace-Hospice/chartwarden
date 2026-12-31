// apps/backend/src/modules/18-evv/coords.ts — the ONE definition of how a captured GPS coordinate is
// stored in and recovered from `evv_event.coords_cipher` / `evv_geofence_evaluation.device_coords_cipher`.
//
// HISTORY. GAP-032: the write encoded the coordinate inline and both reads answered a hardcoded (0, 0), so
// this file was created to own both halves of the format. GAP-133: that format was `base64("lat,lng")`
// stamped `coords_dek_version = 1` — encoding, not encryption, in a column whose name and version stamp both
// claimed the M18 §D10 per-tenant DEK envelope. This file now IS that envelope.
//
// THE ENVELOPE (§D10). Mirrors M20's `safety-crypto.ts` (itself M8's `hearthnote-crypto.ts`): the key provider
// is INJECTED — M18 has no edge on M34; the composition root binds `getTenantKeyProvider()` — AES-256-GCM
// under the tenant's M34 DEK (32 random bytes, wrapped under the platform KEK in `tenant_key_ring`, so the
// M34 cryptographic shred really does make these rows unreadable). The AAD binds the blob to (module,
// tenant), so a ciphertext lifted into another tenant's row fails to open instead of decrypting into the
// wrong patient's record. The DEK version travels INSIDE the envelope, so a rotation leaves historical rows
// openable; `coords_dek_version` (text since migration 0491) is stamped with the SAME version the key ring
// returned for the seal — the real one, not a constant. Stored value (text column):
//     v1.<dekVersion>.<nonce b64url>.<tag b64url>.<ciphertext b64url>      plaintext = "<lat>,<lng>"
//
// FAIL CLOSED. With no key bound (`UNBOUND_EVV_COORDS_CIPHER`, or M34's own unbound-KEK stub refusing
// `dekForOrg`) a SEAL THROWS and the capture is refused — there is no fallback to the old encoding, because a
// coordinate written in the clear into a `_cipher` column makes D10 and the M34 crypto-shred a lie. On read,
// a key that is missing/destroyed/unknown-version, an envelope that fails GCM authentication, or a decrypted
// payload that is not a valid coordinate all THROW (M18 spec §3.4: "decryption fails-loud if the per-tenant
// DEK is missing at read time — no silent fallback").
//
// ROTATION. When M34 rotates the tenant DEK, the §4.8 `m18.dek-rotation` worker (`jobs/dek-rotation.ts`) opens
// each non-legacy row under the version its envelope names and seals it again under the current one, in the
// FORMAT THE ROW ALREADY HAS, through the SECURITY DEFINER `evv_reseal_coords` (migration 0494, widened to the
// ring value by 1619; the only path the append-only trigger allows to touch these columns); the geofence
// snapshot moves in the same call so the two `_cipher` columns stay identical.
//
// TWO STORED FORMATS, told apart by the stored text (a reader never tries one and falls back to the other):
//     v1.<dekVersion>.<nonce>.<tag>.<ciphertext>   (base64url) the envelope above. What every row written before the `ring` scheme is,
//                                                  and what the `legacy` scheme still writes, so the previous release can read it.
//     <dekVersion>:<base64>                        the shared "ring value" (ADR-0117, packages/shared ring-value-seal.ts, row-less
//                                                  variant): the shared seal envelope under a per-column subkey of the tenant DEK
//                                                  (HKDF-SHA256), bound to the organisation, the column label `evv.coords`, the purpose
//                                                  `m18.evv` and the DEK version. NOT bound to a row: the capture seals the coordinate
//                                                  ONCE, before the row exists, and writes the same string into both `_cipher` columns
//                                                  (`evv_event.coords_cipher`, `evv_geofence_evaluation.device_coords_cipher`), so both
//                                                  copies share one label and one purpose. A v1 value never contains ':'.
// WHICH ONE IS WRITTEN is `M18_EVV_COORDS_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to a capture's `seal` only; a release
// that predates the ring format reads a ring value as "unavailable" and never re-seals it, so `ring` is switched on only after every
// process that reads these rows runs this release. READS open both, whatever the setting says. No backfill: a `v1.` row stays `v1.`
// (the rotation keeps each row's format, and `evv_reseal_coords` refuses a change of format). The `v1` code below is the hand-rolled
// cipher left in this file (arch:cipher-primitive baseline).
//
// LEGACY ROWS (pre-GAP-133, `base64("lat,lng")`). Prod is demo data and is fixed by reseeding, so there is
// no backfill. Those rows are recognised by FORMAT — base64 has neither '.' nor ':', so it can never be mistaken for an
// envelope or a ring value — and read as `null` ("coordinate unavailable"): they are never decoded, never crash a read, and
// never consult a key. Migration 0491 re-stamps their `coords_dek_version` from the misleading `1` to
// `LEGACY_COORDS_DEK_VERSION` so the schema stops claiming they are encrypted. Callers already surface
// `null` as `lat: null` / `lng: null` (GAP-032), never as a zero pair. A value that carries ':' but is not a ring value is
// none of the three: it is reported as malformed, never read as legacy.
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

/** The variable that chooses the format NEW captures are sealed in. Reads open both whatever it says. */
export const EVV_COORDS_SEAL_SCHEME_ENV = "M18_EVV_COORDS_SEAL_SCHEME";

/** `M18_EVV_COORDS_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function evvCoordsSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RingSealScheme {
  return ringSealSchemeFromEnv(EVV_COORDS_SEAL_SCHEME_ENV, env);
}

export interface EvvCoordsCipherOptions {
  /** The format a capture's NEW coordinate is sealed in. Default `legacy`. */
  readonly scheme?: RingSealScheme;
}

/** The purpose and column label every ring value of this module is sealed under: one for BOTH copies, because both hold the same bytes. */
export const EVV_COORDS_RING_PURPOSE = "m18.evv";
export const EVV_COORDS_RING_COLUMN = "evv.coords";

/** A WGS-84 coordinate as captured by the device. */
export interface StoredCoordinate {
  readonly lat: number;
  readonly lng: number;
}

/** The M34 key-ring slice this module needs. `dekForOrgVersion` is what makes rotation survivable. */
export interface EvvCoordsKeyProvider {
  dekForOrg(organizationId: string): Promise<{ version: string; key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ version: string; key: Buffer }>;
}

/** What the capture writes: the envelope for both `_cipher` columns + the DEK version it was sealed under. */
export interface SealedCoords {
  readonly cipher: string;
  readonly dekVersion: string;
}

/** The two stored formats a sealed coordinate can have: the dotted `v1.` envelope and the shared ring value. */
export type EvvCoordsFormat = "v1" | "ring";

/** The two halves of the D10 envelope. Both are org-explicit: the AAD needs the owning tenant. */
export interface EvvCoordsCipher {
  /**
   * Encrypt a coordinate under the org's CURRENT DEK. Throws when no key is bound — never encodes in the clear.
   * `format` names the stored format; absent, the cipher's seal scheme decides (a capture). The rotation passes the format the
   * row already has, so a re-seal never changes it.
   */
  seal(
    organizationId: string,
    coords: StoredCoordinate,
    format?: EvvCoordsFormat,
  ): Promise<SealedCoords>;
  /**
   * Recover a stored coordinate. `null` for an absent payload or a legacy pre-GAP-133 row; THROWS on a missing
   * key, a payload that fails authentication, or a decrypted value that is not a coordinate.
   */
  open(organizationId: string, stored: string | null | undefined): Promise<StoredCoordinate | null>;
}

/** The `coords_dek_version` migration 0491 stamps on every pre-GAP-133 (base64, unencrypted) row. */
export const LEGACY_COORDS_DEK_VERSION = "legacy-unencrypted";

/** Raised when a coordinate must be sealed or opened and no tenant key provider is bound. */
export class EvvCoordsKeyUnboundError extends Error {
  constructor(action: "seal" | "open") {
    super(
      `no per-tenant DEK is bound for M18 EVV coordinates, so the coordinate cannot be ${
        action === "seal"
          ? "stored encrypted (the capture is refused rather than written in the clear)"
          : "decrypted"
      }`,
    );
    this.name = "EvvCoordsKeyUnboundError";
  }
}

const SCHEME = "v1";
const ENVELOPE_PREFIX = `${SCHEME}.`;
const DEK_BYTES = 32;
const NONCE_BYTES = 12;
/** GCM tag length, pinned on decrypt: without it Node accepts a truncated (4-15 byte) tag. */
const TAG_BYTES = 16;
const MAX_LAT = 90;
const MAX_LNG = 180;

const aadFor = (organizationId: string): Buffer =>
  Buffer.from(`m18:evv:coords:${organizationId}`, "utf8");

/** What a stored coordinate is, decided by its text alone. */
export type StoredCoordsFormat = EvvCoordsFormat | "legacy" | "malformed";

/**
 * The shape this module WRITES for a ring value: a version label with neither '.' nor ':' (the writer refuses both, and migration 1619
 * checks the same shape), a colon, and a standard base64 body. Narrower than the shared value pattern, so a damaged or hand-written
 * value (a '.' in the label, a non-base64 body, a trailing newline) is `malformed` here and in `evv_reseal_coords` alike.
 */
const WRITTEN_RING_VALUE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}:[A-Za-z0-9+/]+={0,2}$/;

/**
 * Which format a stored value is. A ring value carries `<dekVersion>:` and a `v1.` envelope never contains ':', so the ring check
 * comes first and is decisive; legacy pre-GAP-133 base64 has neither '.' nor ':'. A value that carries ':' but is not a ring value
 * as this module writes it (including a dotted `v1.` value with a ':' in its version) is none of the three: `malformed`, never
 * `legacy`. Pure, never throws.
 */
export function storedCoordsFormat(stored: string): StoredCoordsFormat {
  if (WRITTEN_RING_VALUE.test(stored) && splitRingValue(stored)) return "ring";
  if (stored.includes(":")) return "malformed";
  return stored.startsWith(ENVELOPE_PREFIX) ? "v1" : "legacy";
}

/** True when the stored value is a legacy pre-GAP-133 base64 payload: neither a D10 envelope nor a ring value. */
export function isLegacyStoredCoords(stored: string | null | undefined): boolean {
  return !!stored && storedCoordsFormat(stored) === "legacy";
}

function isValidCoordinate(c: StoredCoordinate): boolean {
  return (
    Number.isFinite(c.lat) &&
    Number.isFinite(c.lng) &&
    Math.abs(c.lat) <= MAX_LAT &&
    Math.abs(c.lng) <= MAX_LNG
  );
}

/** Parse the authenticated plaintext. Throws — an authenticated non-coordinate is an integrity fault. */
function parsePlaintext(plaintext: string): StoredCoordinate {
  const parts = plaintext.split(",");
  const coords = { lat: Number(parts[0]), lng: Number(parts[1]) };
  if (parts.length !== 2 || !isValidCoordinate(coords)) {
    throw new Error("M18 coords envelope decrypted to a value that is not a coordinate");
  }
  return coords;
}

const ringErrors: RingValueErrors = {
  keyUnavailable: () => new Error("tenant DEK must be 32 bytes and its version a plain label"),
  unreadable: () => new Error("M18 coords ring value failed to open"),
};

const ringSpec = (organizationId: string): RowlessRingValueSpec => ({
  purpose: EVV_COORDS_RING_PURPOSE,
  column: EVV_COORDS_RING_COLUMN,
  organizationId,
});

/** Open a ring value under the DEK version it names. A key-provider failure propagates as it is; a value that does not open is refused. */
async function openRing(
  keys: EvvCoordsKeyProvider,
  organizationId: string,
  stored: string,
): Promise<StoredCoordinate> {
  const ring = splitRingValue(stored);
  if (!ring) throw new Error("M18 coords envelope is malformed");
  const { key } = await keys.dekForOrgVersion(organizationId, ring.keyId);
  return parsePlaintext(openRowlessRingValue(ring, key, ringSpec(organizationId), ringErrors));
}

/** Build the D10 coordinate envelope over one tenant key provider. */
export function createEvvCoordsCipher(
  keys: EvvCoordsKeyProvider,
  options: EvvCoordsCipherOptions = {},
): EvvCoordsCipher {
  const sealScheme = checkedRingSealScheme(EVV_COORDS_SEAL_SCHEME_ENV, options.scheme);
  return {
    async seal(organizationId, coords, format = sealScheme === "ring" ? "ring" : "v1") {
      if (!isValidCoordinate(coords)) {
        throw new Error("refusing to seal an out-of-range or non-finite coordinate");
      }
      const dek = await keys.dekForOrg(organizationId);
      const { version, key } = dek;
      if (key.byteLength !== DEK_BYTES) throw new Error("tenant DEK must be 32 bytes");
      // No '.' (a v1 value splits on it) and no ':' (a ring value is recognised by it): either would let one format read as the other.
      if (!version || version.includes(".") || version.includes(":")) {
        throw new Error("tenant DEK version must be non-empty and contain no '.' or ':'");
      }
      if (format === "ring") {
        const cipher = sealRowlessRingValue(
          `${coords.lat},${coords.lng}`,
          dek,
          ringSpec(organizationId),
          ringErrors,
        );
        return { cipher, dekVersion: version };
      }
      const nonce = randomBytes(NONCE_BYTES);
      const c = createCipheriv("aes-256-gcm", key, nonce);
      c.setAAD(aadFor(organizationId));
      const ciphertext = Buffer.concat([
        c.update(`${coords.lat},${coords.lng}`, "utf8"),
        c.final(),
      ]);
      const cipher = [
        SCHEME,
        version,
        nonce.toString("base64url"),
        c.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
      return { cipher, dekVersion: version };
    },

    async open(organizationId, stored) {
      if (!stored) return null;
      const format = storedCoordsFormat(stored);
      if (format === "legacy") return null;
      if (format === "malformed") throw new Error("M18 coords envelope is malformed");
      if (format === "ring") return openRing(keys, organizationId, stored);
      const [scheme, version, nonce, tag, ciphertext, ...rest] = stored.split(".");
      if (
        scheme !== SCHEME ||
        !version ||
        !nonce ||
        !tag ||
        ciphertext === undefined ||
        rest.length > 0
      ) {
        throw new Error("M18 coords envelope is malformed");
      }
      const { key } = await keys.dekForOrgVersion(organizationId, version);
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
        authTagLength: TAG_BYTES,
      });
      d.setAAD(aadFor(organizationId));
      const authTag = Buffer.from(tag, "base64url");
      if (authTag.byteLength !== TAG_BYTES) throw new Error("M18 coords envelope is malformed");
      d.setAuthTag(authTag);
      const plaintext = Buffer.concat([
        d.update(Buffer.from(ciphertext, "base64url")),
        d.final(),
      ]).toString("utf8");
      return parsePlaintext(plaintext);
    },
  };
}

/**
 * The fail-closed default when no key provider is injected: every seal throws (no capture is written with
 * clear coordinates), and opening a real envelope throws. Absent and legacy payloads still read as `null`,
 * because answering them needs no key.
 */
export const UNBOUND_EVV_COORDS_CIPHER: EvvCoordsCipher = {
  async seal() {
    throw new EvvCoordsKeyUnboundError("seal");
  },
  async open(_organizationId, stored) {
    if (!stored || isLegacyStoredCoords(stored)) return null;
    throw new EvvCoordsKeyUnboundError("open");
  },
};

/** One coordinate a list read could not open (unknown/destroyed DEK version, tampered or foreign blob). */
export interface EvvCoordsFault {
  readonly organizationId: string;
  readonly eventId: string;
  readonly error: unknown;
}
export type EvvCoordsFaultReporter = (fault: EvvCoordsFault) => void;

/** Default reporter: a process warning (stderr), so an integrity fault is never silent when no logger is bound. */
export const WARN_EVV_COORDS_FAULT: EvvCoordsFaultReporter = ({
  organizationId,
  eventId,
  error,
}) => {
  process.emitWarning(
    `M18 coords could not be opened (org ${organizationId}, event ${eventId}): ${
      error instanceof Error ? error.message : String(error)
    }`,
    { code: "WX_M18_COORDS_FAULT" },
  );
};

/**
 * Open one row of a multi-clinician list read. A single unreadable envelope must not take down every
 * clinician's location (one bad row would otherwise 500 the agency map): it reads as unavailable (null) and is
 * reported. Single-row reads keep calling `open` directly and fail loud.
 */
export async function openCoordsForList(
  cipher: EvvCoordsCipher,
  organizationId: string,
  eventId: string,
  stored: string | null | undefined,
  report: EvvCoordsFaultReporter,
): Promise<StoredCoordinate | null> {
  try {
    return await cipher.open(organizationId, stored);
  } catch (error) {
    report({ organizationId, eventId, error });
    return null;
  }
}

/** Resolves `getTenantKeyProvider()` lazily (M34 registers it during boot, after the seams are wired). */
export function lazyEvvCoordsKeys(resolve: () => EvvCoordsKeyProvider): EvvCoordsKeyProvider {
  return {
    dekForOrg: (organizationId) => resolve().dekForOrg(organizationId),
    dekForOrgVersion: (organizationId, version) =>
      resolve().dekForOrgVersion(organizationId, version),
  };
}
