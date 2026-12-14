// apps/backend/src/modules/24-billing-medicaid/credential-ring-seal.ts — the M24 "ring" envelope: the shared seal/open primitive
// (ADR-0117, packages/shared/src/crypto/seal-envelope.ts) under a per-column subkey of the TENANT'S key-ring DEK (M34
// `tenant_key_ring`, ADR-0038/0045), for the trading-partner credential columns of `state_medicaid_trading_partner_credential`.
// It replaces nothing on its own: `credential-cipher.ts` chooses which format NEW writes use (`M24_CREDENTIAL_SEAL_SCHEME`) and
// every read understands both. The current ("legacy") format, `credential-crypto.ts`, is untouched.
//
// STORED FORM (a text value, in `client_secret_cipher` / `sftp_key_cipher` / `additional_config_cipher`)
//   ring     `<dekVersion>:<base64 of the 0x80 envelope>`      envelope = 0x80 ‖ nonce(12) ‖ ciphertext ‖ tag(16)
//   legacy   `<base64 of 0x01 ‖ nonce(12) ‖ ciphertext ‖ tag(16)>`   HKDF(M24_CREDENTIAL_ENCRYPTION_KEY, org)
//   other    the pre-crypto placeholder `ENC:deferred`, an empty cell, or something neither of the two (refused on open)
// A legacy value is plain base64 and never contains `:`, so a `<legal id>:` prefix says "ring" whatever follows it; the primitive
// then requires its own version byte 0x80 and a well-formed body, so the dispatch is the prefix and the rest is enforced, never
// guessed. The placeholder `ENC:deferred` has the shape of a ring value (`ENC` is a legal id), so it is recognised FIRST.
//
// WHICH DEK SEALED A ROW: THE VERSION IS STORED BESIDE THE ENVELOPE (the design of the two-factor ring, packages/auth
// two-factor-ring-seal.ts, so the repo has one pattern). The primitive's layout has no key id, and the two ways to know are a
// prefix outside the envelope or trial decryption across the DEK versions. The prefix wins for the same reasons: an operator can
// count rows per DEK version with a read-only query and no decryption (the proof that a rotation has finished before an old DEK
// version is dropped), a row naming a version the ring can no longer supply is refused BY NAME, and the primitive is not
// key-committing, so trying several keys in turn is exactly the use its header warns about. The version is also bound into the
// authenticated context (`keyId`), so relabelling a row to another version fails and the primitive needs no change. (identifier-
// cipher.ts puts the version inside its own layout; the shared 0x80 layout has no room for one, and changing it would fork the
// primitive.)
//
// KEYS. The tenant DEK itself is not used to encrypt: a per-column subkey is derived from it with HKDF-SHA256 (salt = the purpose
// label, info = the column), so `client_secret_cipher` and `sftp_key_cipher` never share a key and each column has its own GCM
// nonce budget (seal-envelope.ts: the caller must give each purpose its own key; the tenant DEK is shared with every other module
// that seals under it). Destroying the tenant ring destroys every subkey with it.
//
// CONTEXT = AAD: purpose `m24_credential` and the fields `organizationId`, `rowId` (the credential row's primary key, a uuid the
// application generates BEFORE sealing, so a row being created is bound to the id it will be inserted with), `column` and `keyId`.
// A value copied to another org, another row, another column, or relabelled under another DEK version does not open. The row id is
// the primary key, which no code path changes; a row copied or re-keyed by hand needs its values re-entered.
//
// ONE REFUSAL SHAPE. `CredentialUnreadableError` for a value that does not authenticate or parse (altered, moved, malformed: one
// constant message), `CredentialKeyUnavailableError` for a ring that cannot supply the DEK (absent, destroyed, the version gone).
// Neither message carries ciphertext, plaintext, key material or an id other than the public DEK-version label.
// The split / seal / open mechanics are the shared ring-value helper's (packages/shared/src/crypto/ring-value-seal.ts); this file
// keeps the M24 purpose, the column list, the slot shape and the M24 error types.
import { Buffer } from "node:buffer";
import {
  type RingValueErrors,
  type RingValueSpec,
  isRingKeyId,
  openRingValue,
  sealRingValue,
  splitRingValue,
} from "@chartwarden/shared";
import { LEGACY_DEFERRED_SENTINEL } from "./credential-crypto";

/** The `purpose` of every ring envelope's authenticated context (the label an operator reads in the runbook). */
export const CREDENTIAL_SEAL_PURPOSE = "m24_credential";

/** The credential columns that hold a sealed value, named as in the table (the column purpose in the context). */
export const CREDENTIAL_COLUMNS = [
  "client_secret_cipher",
  "sftp_key_cipher",
  "additional_config_cipher",
] as const;
export type CredentialColumn = (typeof CREDENTIAL_COLUMNS)[number];

/** Where one sealed value lives: the three things a ring value is bound to. */
export interface CredentialSlot {
  readonly organizationId: string;
  /** `state_medicaid_trading_partner_credential.id`. Known before the row exists: the application generates it. */
  readonly rowId: string;
  readonly column: CredentialColumn;
}

/** A tenant DEK at one version, as the M34 `TenantKeyProvider` returns it. */
export interface CredentialDek {
  readonly version: string;
  readonly key: Buffer;
}

export interface RingCredentialShape {
  readonly kind: "ring";
  readonly keyId: string;
  readonly envelope: Buffer;
}

export type StoredCredentialShape =
  | RingCredentialShape
  | { readonly kind: "legacy" }
  | { readonly kind: "placeholder" }
  | { readonly kind: "empty" }
  | { readonly kind: "unrecognised" };

const LEGACY_VERSION_BYTE = 0x01;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

/** The tenant key ring could not supply the DEK a value needs (absent or destroyed ring, a version no longer held, a bad key). */
export class CredentialKeyUnavailableError extends Error {
  readonly keyId?: string;
  constructor(action: "seal" | "open", keyId?: string) {
    const label = keyId !== undefined && isRingKeyId(keyId) ? ` (DEK version '${keyId}')` : "";
    super(
      `the tenant key ring could not supply the key to ${action} a stored M24 credential${label}`,
    );
    this.name = "CredentialKeyUnavailableError";
    if (keyId !== undefined && isRingKeyId(keyId)) this.keyId = keyId;
  }
}

/** A stored value that does not parse or authenticate: altered, copied to another org, row or column, or malformed. */
export class CredentialUnreadableError extends Error {
  constructor() {
    super("a stored M24 credential could not be authenticated");
    this.name = "CredentialUnreadableError";
  }
}

/** Is `value` a DEK version this format can store beside an envelope? */
export function isCredentialKeyId(value: string): boolean {
  return isRingKeyId(value);
}

function splitRing(stored: string): RingCredentialShape | null {
  const parts = splitRingValue(stored);
  return parts ? { kind: "ring", ...parts } : null;
}

/** Which format a stored cell is in. Pure: no key, no I/O, and it never throws. */
export function parseStoredCredential(stored: string | null | undefined): StoredCredentialShape {
  if (stored === null || stored === undefined || stored === "") return { kind: "empty" };
  if (stored === LEGACY_DEFERRED_SENTINEL) return { kind: "placeholder" };
  const ring = splitRing(stored);
  if (ring) return ring;
  if (BASE64_BODY.test(stored) && Buffer.from(stored, "base64")[0] === LEGACY_VERSION_BYTE) {
    return { kind: "legacy" };
  }
  return { kind: "unrecognised" };
}

const ERRORS: RingValueErrors = {
  keyUnavailable: (action, keyId) => new CredentialKeyUnavailableError(action, keyId),
  unreadable: () => new CredentialUnreadableError(),
};

const specOf = (slot: CredentialSlot): RingValueSpec => ({
  purpose: CREDENTIAL_SEAL_PURPOSE,
  column: slot.column,
  organizationId: slot.organizationId,
  rowId: slot.rowId,
});

/** Seal `plaintext` for one slot under `dek` and name the DEK version beside the envelope. */
export function sealRingCredential(
  plaintext: string,
  dek: CredentialDek,
  slot: CredentialSlot,
): string {
  return sealRingValue(plaintext, dek, specOf(slot), ERRORS);
}

/**
 * Open a ring value for one slot under the DEK of the version it names. Throws {@link CredentialUnreadableError} for anything
 * that does not authenticate and {@link CredentialKeyUnavailableError} for a DEK that is not 32 bytes.
 */
export function openRingCredential(
  ring: RingCredentialShape,
  dekKey: Buffer,
  slot: CredentialSlot,
): string {
  // A bad slot (an empty row id) is the caller's bug, not a statement about the stored bytes: the helper lets it through as is.
  return openRingValue(ring, dekKey, specOf(slot), ERRORS);
}
