// @chartwarden/auth · identity — the 2FA at-rest key SET: one ACTIVE key plus a RETIRED list, each with an id
// (M2, ADR-0034 §3, the two-key read path that section reserved the version byte for).
//
// Mirrors `apps/backend/src/bootstrap/tenant-kek.ts` (active `<id>:<key>` plus a comma-separated retired list), written out
// again here because packages/auth cannot import an app. Same id alphabet and the same rule that a malformed value STOPS
// the boot rather than quietly degrading.
//
// ENVIRONMENT
//   TWO_FACTOR_ENCRYPTION_KEY          the ACTIVE key: `<id>:<base64 32 bytes>`, or the bare `<base64 32 bytes>` every host runs
//                                      today (then its id is `legacy`, so a host that changes nothing keeps running).
//   TWO_FACTOR_ENCRYPTION_KEY_RETIRED  comma-separated `<id>:<base64 32 bytes>`, read-only: rows sealed under them still open.
//                                      Every entry names its id (the key that used to be a bare value is listed as `legacy:<key>`).
//   TWO_FACTOR_SEAL_SCHEME             `legacy` (default; writes the old format) or `ring` (writes the new envelope under the
//                                      active key). The read path ALWAYS understands both. See two-factor-ring-seal.ts.
//
// The ids are stored beside the ciphertext (`<id>:<base64 envelope>`), so they are labels, not secrets, but they are immutable:
// an id is bound into the envelope's authenticated context, and renaming it makes every row it sealed refuse to open.
//
// Nothing in here logs, and no error carries key material or a value from the environment.
import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";

export const TWO_FACTOR_ACTIVE_KEY_ENV = "TWO_FACTOR_ENCRYPTION_KEY";
export const TWO_FACTOR_RETIRED_KEYS_ENV = "TWO_FACTOR_ENCRYPTION_KEY_RETIRED";
export const TWO_FACTOR_SEAL_SCHEME_ENV = "TWO_FACTOR_SEAL_SCHEME";

/** The id of an active key given in the bare form (what every host runs today). */
export const LEGACY_TWO_FACTOR_KEY_ID = "legacy";

const KEY_BYTES = 32;
/** Same alphabet and length as `tenant-kek.ts`; never contains `:` (the separator in the env value and in a stored row). */
const KEY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** One 2FA key: the id a stored row names, and 32 bytes. */
export interface TwoFactorKey {
  readonly id: string;
  readonly key: Buffer;
}

/** The active key plus every key this deployment can still open rows with. */
export interface TwoFactorKeySet {
  readonly active: TwoFactorKey;
  /** Active first, then the retired keys in the order the operator listed them. */
  readonly keys: readonly TwoFactorKey[];
  /** The key a stored id names, or undefined when this deployment does not hold it. */
  keyById(id: string): Buffer | undefined;
}

/** Which format NEW writes use. Reads always understand both. */
export type TwoFactorSealScheme = "legacy" | "ring";

/** Raised for any 2FA key configuration problem. Never carries key material or an environment value. */
export class TwoFactorKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TwoFactorKeyError";
  }
}

/** Is `id` a legal key id (1-64 chars of `[A-Za-z0-9._-]`, no separator)? */
export function isTwoFactorKeyId(id: string): boolean {
  return KEY_ID_PATTERN.test(id);
}

function decodeKey(rawKey: string, envName: string, what: string): Buffer {
  const key = Buffer.from(rawKey.trim(), "base64");
  if (key.length !== KEY_BYTES) {
    throw new TwoFactorKeyError(
      `${envName}: ${what} must decode to ${KEY_BYTES} base64 bytes (got ${key.length})`,
    );
  }
  return key;
}

/** `<id>:<base64>`, or, when `allowBare`, the bare `<base64>` of the legacy single-key deployment. */
function parseEntry(raw: string, envName: string, allowBare: boolean): TwoFactorKey {
  const sep = raw.indexOf(":");
  if (sep < 0 && allowBare) {
    return { id: LEGACY_TWO_FACTOR_KEY_ID, key: decodeKey(raw, envName, "the key") };
  }
  if (sep <= 0) {
    throw new TwoFactorKeyError(`${envName}: each entry must be '<keyId>:<base64 32-byte key>'`);
  }
  const id = raw.slice(0, sep).trim();
  if (!KEY_ID_PATTERN.test(id)) {
    throw new TwoFactorKeyError(
      `${envName}: a key id must be 1-64 chars of [A-Za-z0-9._-] (it is stored beside every sealed value)`,
    );
  }
  return { id, key: decodeKey(raw.slice(sep + 1), envName, "a key") };
}

function sameKey(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function buildKeySet(active: TwoFactorKey, retired: readonly TwoFactorKey[]): TwoFactorKeySet {
  const keys = [active, ...retired];
  const byId = new Map(keys.map((entry) => [entry.id, entry.key] as const));
  return { active, keys, keyById: (id) => byId.get(id) };
}

/**
 * A key set holding exactly one key (the legacy single-key deployment, or a caller that injects its key directly).
 * The key must be 32 bytes.
 */
export function twoFactorKeySetOfKey(
  key: Buffer,
  id: string = LEGACY_TWO_FACTOR_KEY_ID,
): TwoFactorKeySet {
  if (key.length !== KEY_BYTES) {
    throw new TwoFactorKeyError(`the 2FA key must be ${KEY_BYTES} bytes (got ${key.length})`);
  }
  if (!KEY_ID_PATTERN.test(id)) throw new TwoFactorKeyError("the 2FA key id is not a legal id");
  return buildKeySet({ id, key }, []);
}

/**
 * Load the key set from the environment. Fail-closed: an absent active key, a malformed or wrong-length key, an id that
 * is not legal, a retired entry with no id, a duplicate id, an id that collides with the active one, or the same key
 * material listed under two ids all THROW (a typo must stop the boot, not drop a retired key and leave its rows unreadable).
 */
export function loadTwoFactorKeySet(
  env: Readonly<Record<string, string | undefined>>,
): TwoFactorKeySet {
  const activeRaw = env[TWO_FACTOR_ACTIVE_KEY_ENV]?.trim();
  if (!activeRaw) {
    throw new TwoFactorKeyError(
      `${TWO_FACTOR_ACTIVE_KEY_ENV} is required (2FA secret encryption — fail-closed)`,
    );
  }
  const active = parseEntry(activeRaw, TWO_FACTOR_ACTIVE_KEY_ENV, true);
  const retired: TwoFactorKey[] = [];
  for (const entry of (env[TWO_FACTOR_RETIRED_KEYS_ENV] ?? "").split(",").map((s) => s.trim())) {
    if (!entry) continue;
    const parsed = parseEntry(entry, TWO_FACTOR_RETIRED_KEYS_ENV, false);
    const held = [active, ...retired];
    if (held.some((other) => other.id === parsed.id)) {
      throw new TwoFactorKeyError(
        `${TWO_FACTOR_RETIRED_KEYS_ENV}: key id '${parsed.id}' is declared twice (ids must be unique, the active key's included)`,
      );
    }
    const sameMaterial = held.find((other) => sameKey(other.key, parsed.key));
    if (sameMaterial) {
      throw new TwoFactorKeyError(
        `${TWO_FACTOR_RETIRED_KEYS_ENV}: the key listed as '${parsed.id}' is the same key as '${sameMaterial.id}'`,
      );
    }
    retired.push(parsed);
  }
  return buildKeySet(active, retired);
}

/** How a caller may hand the verifiers their keys: a whole key set, one bare key, or nothing (read the environment). */
export interface TwoFactorKeyOptions {
  readonly keySet?: TwoFactorKeySet;
  /** One 32-byte key under the legacy id. Ignored when `keySet` is given. */
  readonly encryptionKey?: Buffer;
  readonly scheme?: TwoFactorSealScheme;
}

/** The key set an options bag names, else the environment's. Throws {@link TwoFactorKeyError}. */
export function resolveTwoFactorKeySet(options: TwoFactorKeyOptions): TwoFactorKeySet {
  if (options.keySet) return options.keySet;
  if (options.encryptionKey) return twoFactorKeySetOfKey(options.encryptionKey);
  return loadTwoFactorKeySet(process.env);
}

/** The write scheme an options bag names, else the environment's. */
export function resolveTwoFactorScheme(options: TwoFactorKeyOptions): TwoFactorSealScheme {
  return options.scheme ?? twoFactorSealSchemeFromEnv(process.env);
}

/** `TWO_FACTOR_SEAL_SCHEME`: `legacy` (default, also when unset) or `ring`. Anything else throws, without echoing the value. */
export function twoFactorSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): TwoFactorSealScheme {
  const raw = env[TWO_FACTOR_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new TwoFactorKeyError(`${TWO_FACTOR_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

/**
 * The boot check, run in EVERY environment: a bad scheme or a malformed key set stops the boot. The key set is parsed when
 * anything about it is configured (an active key, a retired list, or the `ring` scheme); with none of those set, a dev/test
 * boot that never touches 2FA still starts, and the active key stays a lazy fail-closed requirement (production requires it
 * through the env validation). Returns the scheme so the caller can log which format new writes use.
 */
export function assertTwoFactorBootEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): TwoFactorSealScheme {
  const scheme = twoFactorSealSchemeFromEnv(env);
  const configured =
    Boolean(env[TWO_FACTOR_ACTIVE_KEY_ENV]?.trim()) ||
    Boolean(env[TWO_FACTOR_RETIRED_KEYS_ENV]?.trim()) ||
    scheme === "ring";
  if (configured) loadTwoFactorKeySet(env);
  return scheme;
}
