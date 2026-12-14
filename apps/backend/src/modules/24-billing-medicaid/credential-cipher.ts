// apps/backend/src/modules/24-billing-medicaid/credential-cipher.ts — the M24 trading-partner credential cipher PORT: which format
// NEW writes use (`M24_CREDENTIAL_SEAL_SCHEME`), the read path that understands both, and the move of a value onto the tenant key
// ring (ADR-0117, ops runbook §8.3.3).
//
//   legacy (the default)  new values are `credential-crypto.ts`'s envelope: HKDF(M24_CREDENTIAL_ENCRYPTION_KEY, org).
//                         The previous release reads everything this writes, so this scheme rolls back freely.
//   ring                  new values are `credential-ring-seal.ts`'s envelope under the TENANT's key-ring DEK (M34
//                         `tenant_key_ring`), bound to org + row + column + DEK version. A release that does not know the ring
//                         format cannot read them (see the runbook for the rollback rule).
// READS always understand both, whatever the scheme: a value is dispatched by its shape (a `<DEK version>:` prefix is a ring value,
// anything else goes to the legacy reader, which checks the version byte 0x01), so flipping the scheme never leaves a row unreadable and a
// deployment can run the ring reader long before it writes the ring. The legacy KEK is still required while any legacy row can
// exist, and a legacy value is opened WITHOUT touching the tenant key ring.
//
// THE KEY RING IS INJECTED (structural; module 24 has no edge on M34, the identifier-cipher.ts precedent): the composition root binds
// `getTenantKeyProvider()` lazily (`lazyCredentialKeys`), because M34 registers its provider during boot, after the routes mount.
//
// FAIL CLOSED. With the ring scheme and no usable ring for a tenant (no KEK configured, absent, destroyed, an unreadable DEK) a write throws
// `CredentialKeyUnavailableError`: there is no silent fallback to the legacy format, which would hide a mis-provisioned tenant and
// write a row the shred would not destroy. A read of a ring value whose DEK version the ring cannot supply throws the same error,
// naming only the public version label; a value that does not authenticate throws `CredentialUnreadableError`.
//
// RE-SEAL. `reseal` moves one value onto the tenant's ACTIVE DEK (a legacy value, or a ring value under an older DEK version), checks
// that the new envelope reads back to the same plaintext, and returns it WITHOUT writing anything: the caller owns the
// compare-and-set on the value it read (`carryCredential` for the lazy path on a credential write, `jobs/credential-backfill.ts` for
// idle rows). It never "repairs": a value that does not open is refused, not replaced.
import type { Buffer } from "node:buffer";
import {
  deriveOrgCredentialDek,
  isUsableCipher,
  loadCredentialKek,
  openCredentialSecret,
  sealCredentialSecret,
} from "./credential-crypto";
import {
  type CredentialColumn,
  type CredentialDek,
  CredentialKeyUnavailableError,
  type CredentialSlot,
  CredentialUnreadableError,
  openRingCredential,
  parseStoredCredential,
  sealRingCredential,
} from "./credential-ring-seal";

/** The variable that chooses the format NEW writes use. Reads understand both whatever it says. */
export const CREDENTIAL_SEAL_SCHEME_ENV = "M24_CREDENTIAL_SEAL_SCHEME";
export type CredentialSealScheme = "legacy" | "ring";

type EnvLike = Readonly<Record<string, string | undefined>>;

/** `M24_CREDENTIAL_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value), it does not read as legacy. */
export function credentialSealSchemeFromEnv(env: EnvLike = process.env): CredentialSealScheme {
  const raw = env[CREDENTIAL_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(`${CREDENTIAL_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

/**
 * Boot-time validation (called unconditionally from the composition root, beside `assertM36BodyBootEnv`): a typo stops the boot, not
 * the first credential save. `ring` also needs the platform KEK and the platform pool (the ring is read through them) and the LEGACY
 * key (rows not yet moved still open with it, and the backfill reads them with it).
 */
export function assertM24CredentialBootEnv(env: EnvLike = process.env): CredentialSealScheme {
  const scheme = credentialSealSchemeFromEnv(env);
  if (scheme === "ring") {
    for (const key of [
      "M34_TENANT_KEK",
      "DATABASE_PLATFORM_URL",
      "M24_CREDENTIAL_ENCRYPTION_KEY",
    ]) {
      if (!env[key]?.trim()) {
        throw new Error(
          `${CREDENTIAL_SEAL_SCHEME_ENV}=ring requires ${key} (the tenant ring is read through the platform KEK and pool, and legacy rows still open with the legacy key)`,
        );
      }
    }
  }
  return scheme;
}

/** The slice of M34's `TenantKeyProvider` this cipher needs (structural: module 24 has no M34 edge). */
export interface CredentialKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

/** Resolves `getTenantKeyProvider()` lazily (M34 registers it during boot, after the routes are mounted). */
export function lazyCredentialKeys(resolve: () => CredentialKeyProvider): CredentialKeyProvider {
  return {
    dekForOrg: (organizationId) => resolve().dekForOrg(organizationId),
    dekForOrgVersion: (organizationId, version) =>
      resolve().dekForOrgVersion(organizationId, version),
  };
}

/** Why a move onto the ring could not happen. Metadata only. */
export type CredentialResealFailure = "key_unavailable" | "unreadable";

/** What a lazy re-seal attempt did, for one column. No org, no row, no key, no value: a rotation's progress, never its content. */
export interface CredentialResealEvent {
  readonly outcome: "resealed" | "conflict" | "failed";
  readonly column: CredentialColumn;
  readonly reason?: CredentialResealFailure;
}

export interface ResealedCredential {
  readonly stored: string;
  readonly changed: boolean;
}

export interface CredentialCipherPort {
  /** The format `seal` writes. */
  readonly scheme: CredentialSealScheme;
  /** Seal under the configured scheme (`ring`: the tenant's active DEK; `legacy`: the master-key derivation). */
  seal(slot: CredentialSlot, plaintext: string): Promise<string>;
  /** Open either format. */
  open(slot: CredentialSlot, stored: string): Promise<string>;
  /**
   * Move one value onto the tenant's ACTIVE DEK in the ring format, whatever the scheme (the backfill's dry run uses it under
   * `legacy`). Unchanged for an empty cell, the placeholder and a value already under the active DEK. Writes nothing.
   */
  reseal(slot: CredentialSlot, stored: string): Promise<ResealedCredential>;
  /** The DEK version a ring value written now would carry (the version the backfill moves rows to). */
  activeKeyId(organizationId: string): Promise<string>;
  /** Receives lazy re-seal outcomes (metadata only). */
  readonly report?: (event: CredentialResealEvent) => void;
}

export interface CredentialCipherOptions {
  /** The legacy master key. Default: loaded from `M24_CREDENTIAL_ENCRYPTION_KEY` NOW, so a missing key fails the boot. */
  readonly kek?: Buffer;
  /** The tenant key ring. Without one, a ring operation throws `CredentialKeyUnavailableError`. */
  readonly keys?: CredentialKeyProvider;
  /** Default: `M24_CREDENTIAL_SEAL_SCHEME` from `env`. */
  readonly scheme?: CredentialSealScheme;
  readonly env?: EnvLike;
  readonly report?: (event: CredentialResealEvent) => void;
}

/**
 * The production cipher port. The legacy KEK is read ONCE at construction (boot), so a missing key fails the composition root
 * rather than the first tenant write; the ring is read per call (the provider owns its own caching).
 */
export function buildCredentialCipherPort(
  options: CredentialCipherOptions = {},
): CredentialCipherPort {
  const kek = options.kek ?? loadCredentialKek();
  const scheme = options.scheme ?? credentialSealSchemeFromEnv(options.env ?? process.env);
  const { keys } = options;
  const legacyDek = (organizationId: string) => deriveOrgCredentialDek(kek, organizationId);

  async function activeDek(organizationId: string): Promise<CredentialDek> {
    if (!keys) throw new CredentialKeyUnavailableError("seal");
    try {
      const { version, key } = await keys.dekForOrg(organizationId);
      return { version, key };
    } catch {
      throw new CredentialKeyUnavailableError("seal");
    }
  }

  async function dekAtVersion(organizationId: string, version: string): Promise<Buffer> {
    if (!keys) throw new CredentialKeyUnavailableError("open", version);
    try {
      const dek = await keys.dekForOrgVersion(organizationId, version);
      // A provider that answers for another version than the one asked is a bug: refuse rather than open under the wrong key.
      if (dek.version !== version) throw new CredentialKeyUnavailableError("open", version);
      return dek.key;
    } catch {
      throw new CredentialKeyUnavailableError("open", version);
    }
  }

  async function open(slot: CredentialSlot, stored: string): Promise<string> {
    const shape = parseStoredCredential(stored);
    if (shape.kind === "ring") {
      return openRingCredential(shape, await dekAtVersion(slot.organizationId, shape.keyId), slot);
    }
    if (shape.kind === "placeholder") {
      // Keeps its own message: it tells the operator to re-enter the credential.
      return openCredentialSecret(stored, legacyDek(slot.organizationId));
    }
    if (shape.kind === "legacy") {
      try {
        return openCredentialSecret(stored, legacyDek(slot.organizationId));
      } catch {
        throw new CredentialUnreadableError();
      }
    }
    throw new CredentialUnreadableError();
  }

  return {
    scheme,
    ...(options.report ? { report: options.report } : {}),
    async seal(slot, plaintext) {
      if (scheme === "ring") {
        return sealRingCredential(plaintext, await activeDek(slot.organizationId), slot);
      }
      return sealCredentialSecret(plaintext, legacyDek(slot.organizationId));
    },
    open,
    async reseal(slot, stored) {
      const shape = parseStoredCredential(stored);
      if (shape.kind === "empty" || shape.kind === "placeholder") return { stored, changed: false };
      const active = await activeDek(slot.organizationId);
      if (shape.kind === "ring" && shape.keyId === active.version)
        return { stored, changed: false };
      const plaintext = await open(slot, stored);
      const sealed = sealRingCredential(plaintext, active, slot);
      // The new envelope must read back to the SAME plaintext before it is allowed to replace the old one.
      const readBack = parseStoredCredential(sealed);
      if (
        readBack.kind !== "ring" ||
        openRingCredential(readBack, active.key, slot) !== plaintext
      ) {
        throw new CredentialUnreadableError();
      }
      return { stored: sealed, changed: true };
    },
    async activeKeyId(organizationId) {
      return (await activeDek(organizationId)).version;
    },
  };
}

/** The reason a failed move is reported under. */
export function resealFailureReason(error: unknown): CredentialResealFailure {
  return error instanceof CredentialKeyUnavailableError ? "key_unavailable" : "unreadable";
}

export interface CarriedCredential {
  /** What the row should hold. */
  readonly value: string | null;
  /** Set when `value` is a re-seal of this exact stored value: write it only where the column still holds it (compare-and-set). */
  readonly replaces?: string;
}

/**
 * The lazy re-seal of a value a credential write leaves in place (the secret was not re-submitted): under the ring scheme, move it
 * onto the active DEK. NEVER throws: a re-seal that cannot happen (no ring for the tenant, a value that does not open) keeps the
 * stored value, reports metadata only, and the next write tries again. The caller applies `value` only where the column still holds
 * `replaces`, so a concurrent write is never overwritten. A read does not call this: a worker holding a plaintext for a submission
 * must not also write.
 */
export async function carryCredential(
  port: CredentialCipherPort,
  slot: CredentialSlot,
  current: string | null | undefined,
): Promise<CarriedCredential> {
  if (!isUsableCipher(current)) return { value: current ?? null };
  const stored = current as string;
  if (port.scheme !== "ring") return { value: stored };
  try {
    const moved = await port.reseal(slot, stored);
    if (moved.changed) return { value: moved.stored, replaces: stored };
  } catch (error) {
    port.report?.({
      outcome: "failed",
      column: slot.column,
      reason: resealFailureReason(error),
    });
  }
  return { value: stored };
}
