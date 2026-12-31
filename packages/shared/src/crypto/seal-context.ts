// @chartwarden/shared — the authenticated context a sealed envelope is bound to (see seal-envelope.ts).
//
// A context says WHAT a ciphertext is for: a `purpose` (the domain, e.g. "m24.trading-partner-credential") plus
// named `fields` (the owning tenant, the row, the column: whatever must not be swappable). It becomes the GCM AAD,
// so an envelope copied to another row, tenant, column or purpose fails to open.
//
// CANONICAL AAD ENCODING (injective: two different contexts never encode to the same bytes):
//     version(1) ‖ len(purpose) ‖ purpose ‖ fieldCount(4) ‖ { len(name) ‖ name ‖ len(value) ‖ value }…
// `len` is a 4-byte big-endian byte count, `purpose`/`name`/`value` are UTF-8, and the fields are sorted by name
// (byte order), so the order callers list them in is irrelevant. Every variable-length part carries its own fixed-width
// length, so the encoding can be parsed back unambiguously, which is exactly what injectivity means: ("ab","c") and
// ("a","bc") differ in their length prefixes and can never collide, and neither can a name that ends where a value begins.
//
// REFUSED, never repaired: a missing context, an empty purpose, no fields, an empty field value (an undefined id coerced to ""
// would contribute nothing to the context; a blank `rowId` or `organizationId` is refused the same way), a malformed name, more than MAX_FIELDS fields, a value over MAX_FIELD_VALUE_BYTES, a value that is
// not well-formed UTF-16 (a lone surrogate encodes as U+FFFD, so two different strings would share one encoding), and a
// context or `fields` that is not a plain data record (an inherited, symbol-keyed or non-enumerable property would
// otherwise be dropped without a word). Strings are bound byte for byte: NFC and NFD forms of the same text are different
// values and do not open each other's envelopes (fail closed). Field names are case-sensitive.
// Every refusal is a `SealUsageError` with a fixed message: it never echoes a name or a value.

/** A call that can never succeed whatever the data: wrong key length, bad context, wrong argument type. Depends on the arguments only, never on a stored envelope. */
export class SealUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealUsageError";
  }
}

/** What an envelope is bound to. `purpose` is the domain; `fields` name the row/tenant/column. At least one field is required. */
export interface SealContext {
  readonly purpose: string;
  readonly fields: Readonly<Record<string, string>>;
}

/** A validated context in canonical order (sorted by name). Produced only by {@link canonicalizeSealContext}. */
export interface CanonicalSealContext {
  readonly purpose: string;
  readonly fields: readonly (readonly [name: string, value: string])[];
}

const PURPOSE_PATTERN = /^[A-Za-z0-9_.:/-]{1,128}$/;
const FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
/** Field names that say WHOSE value this is: a blank one is refused, like an empty one. */
const IDENTITY_FIELDS: ReadonlySet<string> = new Set(["rowId", "organizationId"]);
const MAX_FIELDS = 16;
const MAX_FIELD_VALUE_BYTES = 1024;
const LENGTH_PREFIX_BYTES = 4;
/** A UTF-16 surrogate with no partner: Buffer.from(…, "utf8") turns it into U+FFFD, which would make the encoding non-injective. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** An own, enumerable, string-keyed data record: no inherited, symbol-keyed or hidden fields that `Object.keys` would skip. */
function isPlainFieldRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === Object.keys(value).length
  );
}

function checkedField(name: string, value: unknown): readonly [string, string] {
  if (!FIELD_NAME_PATTERN.test(name)) {
    throw new SealUsageError("seal context field names must match [A-Za-z][A-Za-z0-9_.-]{0,63}");
  }
  // value.length is checked before anything walks the string: a UTF-8 encoding is never shorter than its UTF-16 length.
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_FIELD_VALUE_BYTES) {
    throw new SealUsageError(
      `seal context field values must be non-empty strings of at most ${MAX_FIELD_VALUE_BYTES} bytes`,
    );
  }
  // An identity field that is only whitespace binds nothing a person could tell from an empty one.
  if (IDENTITY_FIELDS.has(name) && value.trim().length === 0) {
    throw new SealUsageError("seal context identity fields must not be blank");
  }
  if (LONE_SURROGATE.test(value) || Buffer.byteLength(value, "utf8") > MAX_FIELD_VALUE_BYTES) {
    throw new SealUsageError(
      `seal context field values must be well-formed and at most ${MAX_FIELD_VALUE_BYTES} bytes`,
    );
  }
  return [name, value];
}

/**
 * Validate `context` once and put its fields in canonical order. Reads only OWN properties of the context and of
 * `fields`, so an inherited `purpose`/`fields`, a class instance, a symbol-keyed or non-enumerable field is refused
 * rather than silently dropped. Throws {@link SealUsageError}; never echoes context content.
 */
export function canonicalizeSealContext(context: SealContext): CanonicalSealContext {
  if (typeof context !== "object" || context === null) {
    throw new SealUsageError("a seal context is required");
  }
  const purpose = Object.hasOwn(context, "purpose") ? context.purpose : undefined;
  if (typeof purpose !== "string" || !PURPOSE_PATTERN.test(purpose)) {
    throw new SealUsageError("seal context purpose must be 1-128 characters of [A-Za-z0-9_.:/-]");
  }
  const fields = Object.hasOwn(context, "fields") ? context.fields : undefined;
  if (!isPlainFieldRecord(fields)) {
    throw new SealUsageError("seal context fields must be a plain object of named string values");
  }
  const names = Object.keys(fields);
  if (names.length === 0 || names.length > MAX_FIELDS) {
    throw new SealUsageError(`seal context needs between 1 and ${MAX_FIELDS} fields`);
  }
  const checked = names.map((name) => checkedField(name, fields[name]));
  const sorted = [...checked].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { purpose, fields: sorted };
}

function lengthPrefixed(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  const prefix = Buffer.alloc(LENGTH_PREFIX_BYTES);
  prefix.writeUInt32BE(bytes.byteLength);
  return Buffer.concat([prefix, bytes]);
}

/** The GCM AAD for an already-canonicalized context under envelope `version`: the injective encoding in the file header. */
export function encodeSealAad(version: number, canonical: CanonicalSealContext): Buffer {
  const count = Buffer.alloc(LENGTH_PREFIX_BYTES);
  count.writeUInt32BE(canonical.fields.length);
  return Buffer.concat([
    Buffer.from([version]),
    lengthPrefixed(canonical.purpose),
    count,
    ...canonical.fields.flatMap(([name, value]) => [lengthPrefixed(name), lengthPrefixed(value)]),
  ]);
}
