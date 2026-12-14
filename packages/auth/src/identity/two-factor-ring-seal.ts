// @chartwarden/auth · identity — the 2FA "ring" envelope: the shared seal/open primitive (ADR-0117) under the 2FA key set
// (ADR-0034 §3). It replaces nothing on its own; `TWO_FACTOR_SEAL_SCHEME` decides which format NEW writes use, and every read
// understands both.
//
// STORED FORM (a text value, in `two_factor.secret_encrypted` and, as a JSON string, `backup_codes_encrypted`)
//   ring     `<keyId>:<base64 of the 0x80 envelope>`   (envelope = 0x80 ‖ nonce(12) ‖ ciphertext ‖ tag(16), seal-envelope.ts)
//   legacy   `<base64 of 0x01 ‖ nonce(12) ‖ ciphertext ‖ tag(16)>`   (two-factor-crypto.ts: the master key itself)
// A legacy value never contains `:` (it is plain base64), so a `<legal id>:` prefix says "ring" whatever follows it; the
// primitive then requires its own version byte 0x80 and a well-formed body, so the dispatch is the prefix and the rest is
// enforced, never guessed (a damaged ring value is refused, not passed through). Anything neither of the two is `plain` (a row
// written before ADR-0034, which the read path has always passed through).
//
// WHICH KEY SEALED A ROW: THE ID IS STORED BESIDE THE ENVELOPE, NOT TRIED. The primitive's layout has no key id, and the two
// ways to know are a prefix outside the envelope or trial decryption across the key set. The prefix wins here because
//   (1) an operator can count rows per key with a read-only query, no decryption, which is what proves a rotation has finished
//       before the old key is removed (a trial scheme can only learn it by decrypting every row);
//   (2) a row naming a key this host does not hold is refused BY NAME, with the exact env variable to put it in, instead of
//       silently failing under every key it did try (tenant-kek.ts makes the same choice and gives the same reason);
//   (3) the primitive is not key-committing (seal-envelope.ts says so): trying several keys in turn is exactly the use that
//       caveat is about, and one named key never is.
// The id is also bound into the authenticated context, so relabelling a row to another configured id fails, and the primitive
// needs no change. LEGACY rows carry no id, so they are tried against the active key and then each retired key (a short list;
// every key is operator-held, so the non-committing property does not come into play).
//
// KEYS. A per-field key is derived from the master with HKDF-SHA256: salt = the purpose label, info = the field, so the
// `secret` and `backup_codes` fields never share a key even when the master is shared, and the master itself is never used to
// encrypt a ring value. (The CURRENT legacy format uses the master directly; there is no HKDF in it.)
//
// CONTEXT = AAD: purpose `two_factor`, and the fields `userId`, `field` and `keyId`. A value copied to another user, to the
// other field, or relabelled under another key id does not open.
//
// ONE REFUSAL. Every failure to open throws `TwoFactorOpenError`: `unknown_key` (a ring row naming a key this host does not
// hold; the id is a public label and is echoed only when it is a legal id), `no_key_opens` (a legacy row, which names no key,
// that no configured key opens: after a rotation, a key removed too early) or `unreadable` (everything else). No message
// carries ciphertext, plaintext or key material.
import { Buffer } from "node:buffer";
import { hkdfSync } from "node:crypto";
import { openEnvelope, sealEnvelope } from "@chartwarden/shared";
import { isSealed, open as openLegacy, seal as sealLegacy } from "./two-factor-crypto";
import {
  TWO_FACTOR_RETIRED_KEYS_ENV,
  type TwoFactorKeySet,
  type TwoFactorSealScheme,
  isTwoFactorKeyId,
} from "./two-factor-key-set";

export type TwoFactorField = "secret" | "backup_codes";

/** The `purpose` of every ring envelope's authenticated context. */
export const TWO_FACTOR_SEAL_PURPOSE = "two_factor";

const KDF_BYTES = 32;
const RING_SEPARATOR = ":";
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

export interface TwoFactorValueInput {
  readonly keySet: TwoFactorKeySet;
  /** The owning user: bound into the envelope, so a value moved to another user's row does not open. */
  readonly userId: string;
  readonly field: TwoFactorField;
}

export interface TwoFactorSealInput extends TwoFactorValueInput {
  readonly scheme: TwoFactorSealScheme;
}

export interface OpenedTwoFactorValue {
  readonly plaintext: string;
  /** The format the value was stored in. */
  readonly format: "ring" | "legacy";
  /** The key that opened it (a legacy value names no key, so this is the one that worked). */
  readonly keyId: string;
}

/** What a re-seal attempt did. Metadata only: no user id, no key material, no value. */
export interface TwoFactorResealEvent {
  readonly outcome: "resealed" | "conflict" | "failed";
  /** The fields moved (`resealed`, `conflict`) or that were being examined (`failed`). */
  readonly fields: readonly TwoFactorField[];
  /** The id of the active key the row was being moved to. */
  readonly toKeyId: string;
}

/**
 * `unknown_key`: a ring value names a key this deployment does not hold. `no_key_opens`: a legacy value (it names no key) that
 * none of the configured keys opens, which after a rotation is almost always a key that was removed too early. `unreadable`:
 * anything else (altered, copied to another user or field, malformed).
 */
export type TwoFactorOpenFailure = "unknown_key" | "no_key_opens" | "unreadable";

const OPEN_FAILURE_MESSAGE: Readonly<Record<Exclude<TwoFactorOpenFailure, "unknown_key">, string>> =
  {
    no_key_opens: `a stored two-factor value is in the legacy format and none of the configured keys opens it (add the key it was sealed under to ${TWO_FACTOR_RETIRED_KEYS_ENV} if it was rotated out)`,
    unreadable: "a stored two-factor value could not be opened",
  };

/** Every refusal to open a stored 2FA value. Never carries ciphertext, plaintext or key material. */
export class TwoFactorOpenError extends Error {
  readonly reason: TwoFactorOpenFailure;
  readonly keyId?: string;
  constructor(reason: TwoFactorOpenFailure, keyId?: string) {
    super(
      reason === "unknown_key"
        ? `a stored two-factor value names key '${keyId}', which this deployment does not hold (add it to ${TWO_FACTOR_RETIRED_KEYS_ENV} if it was rotated out)`
        : OPEN_FAILURE_MESSAGE[reason],
    );
    this.name = "TwoFactorOpenError";
    this.reason = reason;
    if (keyId !== undefined) this.keyId = keyId;
  }
}

/** Is `error` a refusal because the key a value needs is not configured (rather than an altered or mismatched value)? */
export function isTwoFactorKeyUnavailable(error: unknown): boolean {
  return (
    error instanceof TwoFactorOpenError &&
    (error.reason === "unknown_key" || error.reason === "no_key_opens")
  );
}

/**
 * The key id and envelope bytes of a ring-SHAPED value (`<legal id>:<anything>`), or null. The legal id and the colon alone
 * route a value here: the primitive then enforces the 0x80 version byte and the length, so a ring value with a flipped version
 * byte, a stray character or an empty body is refused (an unreadable body becomes an empty envelope, which no key opens), never
 * mistaken for a plain value and handed to the next layer without its user binding.
 */
function splitRing(stored: string): { keyId: string; envelope: Buffer } | null {
  const sep = stored.indexOf(RING_SEPARATOR);
  if (sep <= 0) return null;
  const keyId = stored.slice(0, sep);
  if (!isTwoFactorKeyId(keyId)) return null;
  const body = stored.slice(sep + 1);
  return {
    keyId,
    envelope: BASE64_BODY.test(body) ? Buffer.from(body, "base64") : Buffer.alloc(0),
  };
}

/** `ring` (this module's envelope), `legacy` (the ADR-0034 §2 token) or `plain` (neither: passed through, as it always was). */
export function classifyTwoFactorValue(stored: string): "ring" | "legacy" | "plain" {
  if (splitRing(stored)) return "ring";
  return isSealed(stored) ? "legacy" : "plain";
}

function fieldKey(master: Buffer, field: TwoFactorField): Buffer {
  return Buffer.from(hkdfSync("sha256", master, TWO_FACTOR_SEAL_PURPOSE, field, KDF_BYTES));
}

function ringContext(keyId: string, input: TwoFactorValueInput) {
  return {
    purpose: TWO_FACTOR_SEAL_PURPOSE,
    fields: { userId: input.userId, field: input.field, keyId },
  } as const;
}

/**
 * Seal `plaintext` for one user and field. `legacy` writes the old format under the ACTIVE key (an old release can read it);
 * `ring` writes the new envelope under the active key's per-field key and names the key beside it.
 */
export function sealTwoFactorValue(plaintext: string, input: TwoFactorSealInput): string {
  const { active } = input.keySet;
  if (input.scheme === "legacy") return sealLegacy(plaintext, active.key);
  const key = fieldKey(active.key, input.field);
  try {
    const envelope = sealEnvelope(
      key,
      Buffer.from(plaintext, "utf8"),
      ringContext(active.id, input),
    );
    return `${active.id}${RING_SEPARATOR}${envelope.toString("base64")}`;
  } finally {
    key.fill(0);
  }
}

function openRingValue(
  ring: { keyId: string; envelope: Buffer },
  input: TwoFactorValueInput,
): OpenedTwoFactorValue {
  const master = input.keySet.keyById(ring.keyId);
  if (!master) throw new TwoFactorOpenError("unknown_key", ring.keyId);
  const key = fieldKey(master, input.field);
  try {
    const plaintext = openEnvelope(key, ring.envelope, ringContext(ring.keyId, input));
    try {
      return { plaintext: plaintext.toString("utf8"), format: "ring", keyId: ring.keyId };
    } finally {
      plaintext.fill(0);
    }
  } catch {
    throw new TwoFactorOpenError("unreadable");
  } finally {
    key.fill(0);
  }
}

function openLegacyValue(stored: string, input: TwoFactorValueInput): OpenedTwoFactorValue {
  for (const { id, key } of input.keySet.keys) {
    try {
      return { plaintext: openLegacy(stored, key), format: "legacy", keyId: id };
    } catch {
      // not this key; a value no key opens is refused below
    }
  }
  throw new TwoFactorOpenError("no_key_opens");
}

/**
 * Open a stored value for one user and field. Ring values are opened under the key they name; legacy values under the active
 * key and then the retired keys. A `plain` value is NOT handled here (see {@link classifyTwoFactorValue}); callers pass it
 * through. Throws {@link TwoFactorOpenError}.
 */
export function openTwoFactorValue(
  stored: string,
  input: TwoFactorValueInput,
): OpenedTwoFactorValue {
  const ring = splitRing(stored);
  if (ring) return openRingValue(ring, input);
  if (isSealed(stored)) return openLegacyValue(stored, input);
  throw new TwoFactorOpenError("unreadable");
}

export interface ResealedTwoFactorValue {
  readonly stored: string;
  readonly changed: boolean;
}

/**
 * Rewrite one stored value under the ACTIVE key in the ring envelope, when the scheme is `ring` and the value is legacy or
 * sealed under another key. Anything else (scheme `legacy`, a plain value, a value already current) is returned untouched, so
 * calling it again after a re-seal changes nothing. Throws {@link TwoFactorOpenError} when the value cannot be opened.
 */
export function resealTwoFactorValue(
  stored: string,
  input: TwoFactorSealInput,
): ResealedTwoFactorValue {
  if (input.scheme !== "ring") return { stored, changed: false };
  const kind = classifyTwoFactorValue(stored);
  if (kind === "plain") return { stored, changed: false };
  const opened = openTwoFactorValue(stored, input);
  if (opened.format === "ring" && opened.keyId === input.keySet.active.id) {
    return { stored, changed: false };
  }
  return { stored: sealTwoFactorValue(opened.plaintext, input), changed: true };
}
