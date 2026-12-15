// apps/backend/src/modules/23-billing-medicare/secret-ring.ts — the "ring" format for the two M23 stored secrets, and the setting
// that chooses the format NEW writes use (ADR-0117, ops runbook §8.3.3 "M23 secrets: operator steps").
//
//   mac_credential   `mac_submitter_credential.client_secret_cipher`   (the MAC-portal client secret; routes/secret-cipher.ts)
//   clearinghouse    `tenant_clearinghouse_config.secret_cipher`       (the Stedi / Claim.MD account key; tenant-clearinghouse/secret-cipher.ts)
//
//   legacy (the default)  new values are each cipher's own envelope, keyed from the master key M24_CREDENTIAL_ENCRYPTION_KEY
//                         (`version ‖ nonce ‖ ciphertext ‖ tag`, base64). The previous release reads everything this writes.
//   ring                  new values are `<DEK version>:<base64 of the shared 0x80 envelope>` (packages/shared ring-value-seal.ts) under the
//                         TENANT's key-ring DEK (M34 `tenant_key_ring`), bound to the organization, the row id, the column, the DEK
//                         version and the same row facts the legacy format binds (MAC: provider entity + jurisdiction; clearinghouse:
//                         vendor + mode). A release that does not know this format cannot read these values (see the runbook).
// READS understand both whatever the scheme says: a `<DEK version>:` prefix is a ring value, anything else goes to the legacy reader.
// The two kinds use different purpose labels, so a value of one kind never opens as the other even on the same row id.
//
// THE KEY RING IS INJECTED (structural; module 23 has no edge on M34): the composition root binds `getTenantKeyProvider()` lazily,
// because M34 registers its provider during boot, after the routes mount.
//
// FAIL CLOSED. With the ring scheme and no usable ring for a tenant a write throws; there is no silent fallback to the legacy format.
// A read of a ring value throws ONE opaque error whatever went wrong (altered, moved to another row, tenant or column, a DEK version the
// ring no longer holds); the ciphers map it onto their own single message. Nothing here puts a value, a key or an id in an error.
import type { Buffer } from "node:buffer";
import {
  type RingValueErrors,
  type RingValueSpec,
  openRingValue,
  sealRingValue,
  splitRingValue,
} from "@chartwarden/shared";
import { DegradedError } from "@chartwarden/types";

/** The variable that chooses the format NEW writes use. Reads understand both whatever it says. */
export const M23_SECRET_SEAL_SCHEME_ENV = "M23_SECRET_SEAL_SCHEME";
export type M23SecretSealScheme = "legacy" | "ring";

type EnvLike = Readonly<Record<string, string | undefined>>;

/** `M23_SECRET_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value), it does not read as legacy. */
export function m23SecretSealSchemeFromEnv(env: EnvLike = process.env): M23SecretSealScheme {
  const raw = env[M23_SECRET_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(`${M23_SECRET_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

/**
 * Boot-time validation (called unconditionally from the composition root): a typo stops the boot, not the first credential save.
 * `ring` also needs the platform KEK and the platform pool (the ring is read through them) and the legacy master key (values not yet
 * moved still open with it, and the backfill reads them with it). The same prerequisites as `M24_CREDENTIAL_SEAL_SCHEME=ring`.
 */
export function assertM23SecretBootEnv(env: EnvLike = process.env): M23SecretSealScheme {
  const scheme = m23SecretSealSchemeFromEnv(env);
  if (scheme === "ring") {
    for (const key of [
      "M34_TENANT_KEK",
      "DATABASE_PLATFORM_URL",
      "M24_CREDENTIAL_ENCRYPTION_KEY",
    ]) {
      if (!env[key]?.trim()) {
        throw new Error(
          `${M23_SECRET_SEAL_SCHEME_ENV}=ring requires ${key} (the tenant ring is read through the platform KEK and pool, and legacy values still open with the master key)`,
        );
      }
    }
  }
  return scheme;
}

/** The slice of M34's `TenantKeyProvider` this module needs (structural: module 23 has no M34 edge). */
export interface SecretKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

/** Resolves `getTenantKeyProvider()` lazily (M34 registers it during boot, after the routes are mounted). */
export function lazySecretKeys(resolve: () => SecretKeyProvider): SecretKeyProvider {
  return {
    dekForOrg: (organizationId) => resolve().dekForOrg(organizationId),
    dekForOrgVersion: (organizationId, version) =>
      resolve().dekForOrgVersion(organizationId, version),
  };
}

export type M23SecretKind = "mac_credential" | "clearinghouse";

/** Per kind: the purpose label of the authenticated context and the column the value lives in. Distinct purposes, distinct subkeys. */
export const M23_SECRET_KINDS: Readonly<
  Record<M23SecretKind, { readonly purpose: string; readonly column: string }>
> = {
  mac_credential: { purpose: "m23_mac_credential", column: "client_secret_cipher" },
  clearinghouse: { purpose: "m23_clearinghouse_credential", column: "secret_cipher" },
};

/** Where one sealed value lives: the facts a ring value is bound to. */
export interface M23SecretSlot {
  readonly kind: M23SecretKind;
  readonly organizationId: string;
  /** The row's primary key. Known before the row exists: the application generates it. */
  readonly rowId: string;
  /** The row facts the legacy format also binds (MAC: providerEntityId, macJurisdiction; clearinghouse: vendor, mode). */
  readonly bindings: Readonly<Record<string, string>>;
}

export type M23SecretRingFailure = "key_unavailable" | "unreadable";

/** The one refusal of the ring path. The reason is metadata for a backfill report; the message is constant and carries nothing. */
export class M23SecretRingError extends Error {
  readonly reason: M23SecretRingFailure;
  constructor(reason: M23SecretRingFailure) {
    super(
      reason === "key_unavailable"
        ? "the tenant key ring could not supply the key for a stored M23 secret"
        : "a stored M23 secret could not be authenticated",
    );
    this.name = "M23SecretRingError";
    this.reason = reason;
  }
}

/**
 * A save under the ring setting for a tenant whose ring cannot supply a key answers 503 (the same answer M24 gives), never a legacy
 * value. Any other refusal is passed on unchanged.
 */
export async function sealOrDegrade<T>(seal: () => Promise<T>): Promise<T> {
  try {
    return await seal();
  } catch (error) {
    if (error instanceof M23SecretRingError && error.reason === "key_unavailable") {
      throw new DegradedError(
        "CREDENTIAL_KEY_UNAVAILABLE",
        "stored secrets cannot be saved: the tenant key ring is not available for this organization",
      );
    }
    throw error;
  }
}

const ERRORS: RingValueErrors = {
  keyUnavailable: () => new M23SecretRingError("key_unavailable"),
  unreadable: () => new M23SecretRingError("unreadable"),
};

const specOf = (slot: M23SecretSlot): RingValueSpec => ({
  purpose: M23_SECRET_KINDS[slot.kind].purpose,
  column: M23_SECRET_KINDS[slot.kind].column,
  organizationId: slot.organizationId,
  rowId: slot.rowId,
  bindings: slot.bindings,
});

/** Is this stored cell in the ring format? A prefix test only: pure, never throws. */
export function isRingSecret(stored: string): boolean {
  return splitRingValue(stored) !== null;
}

export interface ResealedSecret {
  readonly stored: string;
  readonly changed: boolean;
}

export interface SecretRing {
  /** The DEK version a ring value written now carries (and the version a backfill moves values to). */
  activeKeyId(organizationId: string): Promise<string>;
  seal(slot: M23SecretSlot, plaintext: string): Promise<string>;
  /** Open a ring value (the caller has checked {@link isRingSecret}). Throws {@link M23SecretRingError}. */
  open(slot: M23SecretSlot, stored: string): Promise<string>;
  /**
   * Move one value onto the tenant's ACTIVE DEK in the ring format. `openAny` opens whatever format the value is in (the cipher's
   * own read path). Unchanged for a value already under the active DEK version. The new value must read back to the same plaintext
   * before it is returned. Writes nothing: the caller owns the compare-and-set on the value it read.
   */
  reseal(
    slot: M23SecretSlot,
    stored: string,
    openAny: (stored: string) => Promise<string>,
  ): Promise<ResealedSecret>;
}

/** The ring over an injected key provider. Without one, every operation throws `key_unavailable`. */
export function buildSecretRing(keys?: SecretKeyProvider): SecretRing {
  async function activeDek(organizationId: string) {
    if (!keys) throw new M23SecretRingError("key_unavailable");
    try {
      const { version, key } = await keys.dekForOrg(organizationId);
      return { version, key };
    } catch {
      throw new M23SecretRingError("key_unavailable");
    }
  }

  async function dekAtVersion(organizationId: string, version: string): Promise<Buffer> {
    if (!keys) throw new M23SecretRingError("key_unavailable");
    try {
      const dek = await keys.dekForOrgVersion(organizationId, version);
      // A provider that answers for another version than the one asked is a bug: refuse rather than open under the wrong key.
      if (dek.version !== version) throw new M23SecretRingError("key_unavailable");
      return dek.key;
    } catch {
      throw new M23SecretRingError("key_unavailable");
    }
  }

  function requireRowId(slot: M23SecretSlot): void {
    if (!slot.rowId) throw new M23SecretRingError("unreadable");
  }

  async function open(slot: M23SecretSlot, stored: string): Promise<string> {
    requireRowId(slot);
    const parts = splitRingValue(stored);
    if (!parts) throw new M23SecretRingError("unreadable");
    const key = await dekAtVersion(slot.organizationId, parts.keyId);
    try {
      return openRingValue(parts, key, specOf(slot), ERRORS);
    } catch (error) {
      // A usage error (a malformed binding) is the caller's bug but must not echo content either: one refusal.
      throw error instanceof M23SecretRingError ? error : new M23SecretRingError("unreadable");
    }
  }

  async function seal(slot: M23SecretSlot, plaintext: string): Promise<string> {
    requireRowId(slot);
    const dek = await activeDek(slot.organizationId);
    try {
      return sealRingValue(plaintext, dek, specOf(slot), ERRORS);
    } catch (error) {
      throw error instanceof M23SecretRingError ? error : new M23SecretRingError("unreadable");
    }
  }

  return {
    async activeKeyId(organizationId) {
      return (await activeDek(organizationId)).version;
    },
    seal,
    open,
    async reseal(slot, stored, openAny) {
      const active = await activeDek(slot.organizationId);
      const parts = splitRingValue(stored);
      if (parts && parts.keyId === active.version) return { stored, changed: false };
      let plaintext: string;
      try {
        plaintext = await openAny(stored);
      } catch (error) {
        throw error instanceof M23SecretRingError ? error : new M23SecretRingError("unreadable");
      }
      const sealed = await seal(slot, plaintext);
      // The new value must read back to the SAME plaintext before it is allowed to replace the old one.
      if ((await open(slot, sealed)) !== plaintext) throw new M23SecretRingError("unreadable");
      return { stored: sealed, changed: true };
    },
  };
}
