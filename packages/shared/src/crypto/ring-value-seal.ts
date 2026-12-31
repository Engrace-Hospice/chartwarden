// @chartwarden/shared — the "ring value" format: a stored text cell sealed with the shared envelope (seal-envelope.ts) under a
// per-column subkey of a tenant key-ring DEK, with the DEK version written beside the envelope. Used by the M24 trading-partner
// credential columns and the two M23 stored secrets; each caller owns its purpose label, its column names and its error types.
//
// STORED FORM   `<dekVersion>:<base64 of the 0x80 envelope>`
// A legacy value of these columns is plain base64 and never contains `:`, so a `<legal version>:` prefix says "ring" whatever
// follows it; the envelope primitive then requires its own version byte and a well-formed body, so the dispatch is the prefix and
// the rest is enforced, never guessed.
//
// THE VERSION IS STORED BESIDE THE ENVELOPE, AND BOUND INTO THE CONTEXT. An operator can count cells per DEK version with a
// read-only query and no decryption, a cell naming a version the ring can no longer supply is refused by name, and relabelling a
// cell to another version fails authentication (`keyId` is one of the authenticated fields).
//
// KEYS. The tenant DEK is not used to encrypt: a subkey is derived from it with HKDF-SHA256 (salt = purpose, info = column), so two
// purposes or two columns never share a key and each has its own GCM nonce budget. Destroying the tenant ring destroys every subkey.
//
// CONTEXT = AAD: the purpose plus `organizationId`, `rowId` (the row's primary key, a uuid the application generates BEFORE sealing),
// `column`, `keyId` and any caller-named `bindings` (other facts of the row the value must stay with). A value copied to another
// organization, row or column, or relabelled under another DEK version, does not open.
//
// ROW-LESS VARIANT (`sealRowlessRingValue` / `openRowlessRingValue`): the same stored form, subkey and envelope, with the context
// holding no `rowId`. For a column whose writer has no row id at seal time and no way to be given one; the value is bound to the
// organization, the column, the purpose, any bindings and the DEK version, but not to a row. It never opens as a row-bound value,
// nor the reverse. Choose it deliberately: a row-bound value is the stronger binding.
import { Buffer } from "node:buffer";
import { hkdfSync } from "node:crypto";
import { SealUsageError, canonicalizeSealContext } from "./seal-context";
import { openEnvelope, sealEnvelope } from "./seal-envelope";

const DEK_BYTES = 32;
const KDF_BYTES = 32;
const RING_SEPARATOR = ":";
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

/** What the caller's own error types are: each module keeps its own class and message, the helper only decides when to raise one. */
export interface RingValueErrors {
  /** The ring cannot supply a usable DEK (a key that is not 32 bytes, an unusable version label). */
  readonly keyUnavailable: (action: "seal" | "open", keyId?: string) => Error;
  /** A stored value that does not parse or authenticate: altered, moved, malformed. One constant message. */
  readonly unreadable: () => Error;
}

/** Where one sealed value lives, and the label of the purpose it belongs to. */
export interface RingValueSpec {
  readonly purpose: string;
  readonly column: string;
  readonly organizationId: string;
  readonly rowId: string;
  /** Further facts of the row that are authenticated with the value (named fields, non-empty strings). */
  readonly bindings?: Readonly<Record<string, string>>;
}

/**
 * Where a ROW-LESS sealed value lives: the organisation and the column, no row. For a file whose callers hold no stable row id at
 * seal time and whose interface cannot carry one. A value so sealed can be moved to another row of the same organisation and
 * column and still open (no row binding); it cannot be moved to another organisation, column, purpose or DEK version, and it never
 * opens as a row-bound value or the reverse (the row-bound context has one more field). Prefer the row-bound variant where a row id
 * exists.
 */
export type RowlessRingValueSpec = Omit<RingValueSpec, "rowId">;

/** A tenant DEK at one version, as the M34 `TenantKeyProvider` returns it. */
export interface RingValueDek {
  readonly version: string;
  readonly key: Buffer;
}

export interface RingValueParts {
  readonly keyId: string;
  readonly envelope: Buffer;
}

/** Is `value` a DEK version this format can store beside an envelope? */
export function isRingKeyId(value: string): boolean {
  return KEY_ID_PATTERN.test(value);
}

/** Split a stored cell into DEK version and envelope when it has the ring shape; null otherwise. Pure, never throws. */
export function splitRingValue(stored: string): RingValueParts | null {
  const separator = stored.indexOf(RING_SEPARATOR);
  if (separator <= 0) return null;
  const keyId = stored.slice(0, separator);
  if (!KEY_ID_PATTERN.test(keyId)) return null;
  const body = stored.slice(separator + 1);
  return {
    keyId,
    // An unreadable body becomes an empty envelope, which no key opens: refused, never mistaken for another format.
    envelope: BASE64_BODY.test(body) ? Buffer.from(body, "base64") : Buffer.alloc(0),
  };
}

function subkey(dek: Buffer, spec: Pick<RingValueSpec, "purpose" | "column">): Buffer {
  return Buffer.from(hkdfSync("sha256", dek, spec.purpose, spec.column, KDF_BYTES));
}

/**
 * What a value is bound to: the spec, and whether a row is part of it. The kind is decided by WHICH FUNCTION the caller used, never
 * by what the spec object happens to contain: a row-bound call always carries its `rowId` (a missing or empty one reaches the
 * primitive as an empty field and is refused), a row-less call never does.
 */
interface Slot {
  readonly spec: RowlessRingValueSpec;
  readonly row: { readonly rowId: unknown } | null;
}

const rowBoundSlot = (spec: RingValueSpec): Slot => ({ spec, row: { rowId: spec.rowId } });

/** A row-less spec rebuilt field by field, so a `rowId` that rode in on a wider object never reaches the context. */
const rowlessSlot = (spec: RowlessRingValueSpec): Slot => ({
  spec: {
    purpose: spec.purpose,
    column: spec.column,
    organizationId: spec.organizationId,
    ...(spec.bindings ? { bindings: spec.bindings } : {}),
  },
  row: null,
});

/** The context fields the helper writes itself: a caller binding with one of these names would shadow or forge it. */
const RESERVED_FIELDS: readonly string[] = ["organizationId", "rowId", "column", "keyId"];

function contextOf(keyId: string, slot: Slot) {
  const { spec, row } = slot;
  if (Object.keys(spec.bindings ?? {}).some((name) => RESERVED_FIELDS.includes(name))) {
    throw new SealUsageError("ring value bindings may not use the reserved field names");
  }
  return {
    purpose: spec.purpose,
    fields: {
      ...spec.bindings,
      organizationId: spec.organizationId,
      ...(row ? { rowId: row.rowId as string } : {}),
      column: spec.column,
      keyId,
    },
  } as const;
}

/** Seal `plaintext` for one slot under `dek` and name the DEK version beside the envelope. */
export function sealRingValue(
  plaintext: string,
  dek: RingValueDek,
  spec: RingValueSpec,
  errors: RingValueErrors,
): string {
  return sealSlot(plaintext, dek, rowBoundSlot(spec), errors);
}

/** {@link sealRingValue} for a value bound to the organisation and column only ({@link RowlessRingValueSpec}). */
export function sealRowlessRingValue(
  plaintext: string,
  dek: RingValueDek,
  spec: RowlessRingValueSpec,
  errors: RingValueErrors,
): string {
  return sealSlot(plaintext, dek, rowlessSlot(spec), errors);
}

function sealSlot(
  plaintext: string,
  dek: RingValueDek,
  slot: Slot,
  errors: RingValueErrors,
): string {
  if (!KEY_ID_PATTERN.test(dek.version) || dek.key.byteLength !== DEK_BYTES) {
    throw errors.keyUnavailable("seal");
  }
  // The context is validated BEFORE it feeds the key derivation, so a non-string purpose or column is a usage error, never a raw
  // TypeError out of HKDF.
  const context = contextOf(dek.version, slot);
  canonicalizeSealContext(context);
  const key = subkey(dek.key, slot.spec);
  const bytes = Buffer.from(plaintext, "utf8");
  try {
    const envelope = sealEnvelope(key, bytes, context);
    return `${dek.version}${RING_SEPARATOR}${envelope.toString("base64")}`;
  } finally {
    key.fill(0);
    bytes.fill(0);
  }
}

/**
 * Open a ring value for one slot under the DEK of the version it names. Throws the caller's `unreadable` error for anything that
 * does not authenticate and its `keyUnavailable` error for a DEK that is not 32 bytes. A bad slot (an empty row id) is the caller's
 * bug and surfaces as the primitive's usage error.
 */
export function openRingValue(
  ring: RingValueParts,
  dekKey: Buffer,
  spec: RingValueSpec,
  errors: RingValueErrors,
): string {
  return openSlot(ring, dekKey, rowBoundSlot(spec), errors);
}

/** {@link openRingValue} for a value sealed with {@link sealRowlessRingValue}. */
export function openRowlessRingValue(
  ring: RingValueParts,
  dekKey: Buffer,
  spec: RowlessRingValueSpec,
  errors: RingValueErrors,
): string {
  return openSlot(ring, dekKey, rowlessSlot(spec), errors);
}

function openSlot(
  ring: RingValueParts,
  dekKey: Buffer,
  slot: Slot,
  errors: RingValueErrors,
): string {
  if (dekKey.byteLength !== DEK_BYTES) throw errors.keyUnavailable("open", ring.keyId);
  const context = contextOf(ring.keyId, slot);
  canonicalizeSealContext(context);
  const key = subkey(dekKey, slot.spec);
  try {
    const plaintext = openEnvelope(key, ring.envelope, context);
    try {
      return plaintext.toString("utf8");
    } finally {
      plaintext.fill(0);
    }
  } catch (error) {
    if (error instanceof SealUsageError) throw error;
    throw errors.unreadable();
  } finally {
    key.fill(0);
  }
}
