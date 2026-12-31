// apps/backend/src/bootstrap/two-factor-env.ts - the production env rules for the 2FA at-rest key set (M2, ADR-0034 §3).
//
// `env.ts` may not import `@chartwarden/auth` (the bootstrap validation runs before any module loads), so the rules the
// runtime reader enforces (packages/auth/src/identity/two-factor-key-set.ts) are written out again here, and
// `two-factor-env.test.ts` runs both over the same cases so they cannot drift apart.
//
//   TWO_FACTOR_ENCRYPTION_KEY          `<base64 32 bytes>` (the id is then `legacy`) or `<keyId>:<base64 32 bytes>`
//   TWO_FACTOR_ENCRYPTION_KEY_RETIRED  comma-separated `<keyId>:<base64 32 bytes>`
//   TWO_FACTOR_SEAL_SCHEME             `legacy` | `ring`
//
// A problem string never echoes a key or the scheme value. (An id is a public label, stored beside every sealed value; the runtime
// reader may name a duplicated one.)
import { Buffer } from "node:buffer";

const KEY_BYTES = 32;
const KEY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const LEGACY_KEY_ID = "legacy";

interface KeyEntry {
  readonly id: string;
  /** The key, canonically re-encoded, so the same 32 bytes written two ways compare equal. */
  readonly material: string;
}

/** A parsed `<id>:<key>` (or, for the active key, bare) entry, or the problem with it. */
function parseEntry(raw: string, allowBare: boolean): KeyEntry | string {
  const sep = raw.indexOf(":");
  let id = LEGACY_KEY_ID;
  let body = raw;
  if (sep >= 0 || !allowBare) {
    if (sep <= 0) return "each entry must be '<keyId>:<base64 32-byte key>'";
    id = raw.slice(0, sep).trim();
    if (!KEY_ID_PATTERN.test(id)) return "a key id must be 1-64 chars of [A-Za-z0-9._-]";
    body = raw.slice(sep + 1);
  }
  const key = Buffer.from(body.trim(), "base64");
  if (key.length !== KEY_BYTES) return `must decode to ${KEY_BYTES} base64 bytes`;
  return { id, material: key.toString("base64") };
}

/** The rule for `TWO_FACTOR_ENCRYPTION_KEY` (already known to be non-empty). */
export function twoFactorActiveKeyProblem(value: string): string | null {
  const parsed = parseEntry(value.trim(), true);
  return typeof parsed === "string" ? parsed : null;
}

/**
 * The rule for `TWO_FACTOR_ENCRYPTION_KEY_RETIRED` (already known to be non-empty): every entry is `<id>:<key>`, no id repeats
 * (the active key's included), and no key is listed under two ids. Blank entries (a trailing comma) are tolerated.
 */
export function twoFactorRetiredKeysProblem(
  retired: string,
  activeRaw: string | undefined,
): string | null {
  const active = activeRaw?.trim() ? parseEntry(activeRaw.trim(), true) : null;
  const held: KeyEntry[] = active && typeof active !== "string" ? [active] : [];
  for (const raw of retired.split(",").map((entry) => entry.trim())) {
    if (!raw) continue;
    const parsed = parseEntry(raw, false);
    if (typeof parsed === "string") return parsed;
    if (held.some((other) => other.id === parsed.id)) {
      return "declares a key id twice (ids must be unique, the active key's included)";
    }
    if (held.some((other) => other.material === parsed.material)) {
      return "lists one key under two ids";
    }
    held.push(parsed);
  }
  return null;
}

/** The rule for `TWO_FACTOR_SEAL_SCHEME` (already known to be non-empty). */
export function twoFactorSealSchemeProblem(value: string): string | null {
  const scheme = value.trim().toLowerCase();
  return scheme === "legacy" || scheme === "ring" ? null : "must be 'legacy' or 'ring'";
}
