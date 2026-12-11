// @chartwarden/shared — the one seal/open primitive for symmetric encryption at rest (ADR-0117).
//
// FIXED, NOT CONFIGURABLE. AES-256-GCM through node:crypto, a fresh random 12-byte nonce per seal, a 16-byte tag that
// open pins and verifies, a 32-byte key. A caller cannot name an algorithm, a nonce length, a tag length or a nonce:
// there is no parameter for any of them, and `sealEnvelope` takes exactly (key, plaintext, context).
//
// ENVELOPE LAYOUT (bytes; the caller chooses how to store them: bytea, base64, …):
//     version(1) ‖ nonce(12) ‖ ciphertext(n) ‖ tag(16)            minimum 29 bytes (an empty plaintext is allowed)
// Why this layout. A survey of the repo's 31 hand-rolled ciphers found these families: dotted base64url strings
// (`v1.[keyVersion.]nonce.tag.ct`, 17 files), `version ‖ verLen ‖ keyVersion ‖ nonce ‖ tag ‖ ct` and two nonce-first
// tag-before-ciphertext binary forms (4 files), one tag-last dotted token, the web-push aes-128-gcm wire format, and
// `version ‖ nonce ‖ ct ‖ tag` (8 files: tenant-kek, the M24 and two M23 credential ciphers, two-factor, the M35 pseudonym
// envelope, the M36 export envelope and the legacy M36 body envelope). The last is the one binary layout that several
// unrelated modules already share, and it is what node's `cipher.update/final/getAuthTag` produce in order, so it is the layout
// this module writes. The other families differ in where the tag sits and in carrying a key version or a string encoding;
// this module does not implement them. The version byte is the room left for that: `open` dispatches on it, so a later
// version can carry a second layout (for example one with a key-version header) without changing this one.
//
// VERSION BYTE. 0x80 is version 1 of this module. Bytes 0x00-0x7F belong to the legacy ciphers (0x01 and 0x02 are in
// use there, with different layouts and AADs), so a stored first byte says which implementation owns the row and a reader
// never has to try one and fall back to another. Any other byte is refused. The byte is also part of the AAD, so it cannot
// be rewritten to steer an envelope into a different parser.
//
// CONTEXT = AAD. The `context` argument is required and is bound as the GCM AAD in the injective encoding defined in
// seal-context.ts (purpose + named fields, length-prefixed, version byte first). An envelope opens only under the exact
// context it was sealed under: change the tenant, the row, the column or the purpose and it fails.
//
// ADOPTION IS LAYOUT-COMPATIBLE, NOT AAD-COMPATIBLE. A legacy envelope of the same byte layout was sealed with a different
// (or no) AAD, so this module cannot open it, and re-sealing it means writing version 0x80. Adopting a cipher is therefore a
// lazy re-seal on write plus a read path that still understands the legacy bytes; it is not a rename. The ciphertext
// layout is what stays stable.
//
// ONE OPAQUE FAILURE. `openEnvelope` throws `SealOpenError` for every outcome that depends on the stored bytes, the key or the
// context: wrong key, wrong context, tampered nonce/ciphertext/tag/version, truncated or over-long envelope, unknown version.
// The message is constant, there is no `cause`, and nothing about the input is echoed, so a caller cannot tell which
// check failed (no padding/format oracle). `SealUsageError` (seal-context.ts) is the other error: it depends on the ARGUMENTS
// only (a key that is not 32 bytes, a missing or empty context) and is raised before the envelope is looked at.
//
// NONCE LIMIT, AND WHY KEYS ARE PER PURPOSE. NIST SP 800-38D §8.3 caps the number of GCM invocations under one key at 2^32 when
// the 96-bit nonces are random, to keep the chance of a repeated nonce negligible (a repeated nonce breaks the confidentiality
// and authenticity guarantees of GCM). This module cannot count across processes, so it does not pretend to: the CALLER must give each
// purpose (and each tenant, for tenant data) its own key, and rotate before a key nears that count. A key shared across
// tenants or purposes shares the budget; do not do that.
//
// CONSTANT TIME. The tag comparison happens inside OpenSSL's GCM implementation (constant-time); this file compares nothing
// secret itself. The structural checks (length, version byte) look only at the stored bytes, never at a secret.
//
// KEYS AND BUFFERS. The key is used in place: never copied, stored, logged or put in an error. GCM decrypts before it
// verifies, so the decrypted bytes exist before the tag check: they are held in scratch memory that is zeroed on every path
// and are never returned unless the tag verified. The returned plaintext is copied into a Buffer of its own (not a slice
// of node's shared Buffer pool, so its `.buffer` holds nothing else); zero it (`.fill(0)`) when it is secret and no longer needed.
//
// NOT KEY-COMMITTING. AES-GCM authenticates under one key but does not commit to it: one envelope can be built that opens
// under two chosen keys. This does not matter with independent random 256-bit keys; it matters only if a caller tries several
// keys in turn (a rotation read path) over keys from an untrusted source. A later version byte can add a key id.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SealContext } from "./seal-context";
import { SealUsageError, canonicalizeSealContext, encodeSealAad } from "./seal-context";

/** Version byte of this module's envelope (layout above). 0x00-0x7F are the legacy ciphers'. */
export const SEAL_ENVELOPE_VERSION = 0x80;

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const VERSION_BYTES = 1;
const MIN_ENVELOPE_BYTES = VERSION_BYTES + NONCE_BYTES + TAG_BYTES;

/** Every failure of `openEnvelope` that depends on the envelope, the key or the context. Constant message, no cause. */
export class SealOpenError extends Error {
  constructor() {
    super("sealed envelope could not be opened");
    this.name = "SealOpenError";
  }
}

/** A real Uint8Array (a Buffer is one): not another typed array, a DataView, a KeyObject, a string, and not a cross-realm lookalike. */
function isUint8Array(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

function assertKey(key: Uint8Array): void {
  if (!isUint8Array(key) || key.byteLength !== KEY_BYTES) {
    throw new SealUsageError(`the sealing key must be exactly ${KEY_BYTES} bytes`);
  }
}

function assertBytes(value: Uint8Array, what: string): void {
  if (!isUint8Array(value)) {
    throw new SealUsageError(`${what} must be a Uint8Array`);
  }
}

/** Copy `parts` into one Buffer that owns its own ArrayBuffer (never a slice of node's shared pool), then zero the parts. */
function ownedConcat(parts: readonly Buffer[]): Buffer {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = Buffer.allocUnsafeSlow(total);
  let offset = 0;
  for (const part of parts) {
    part.copy(out, offset);
    offset += part.byteLength;
    part.fill(0);
  }
  return out;
}

/**
 * Seal `plaintext` under `key`, bound to `context`. Returns `version ‖ nonce ‖ ciphertext ‖ tag`.
 * Throws `SealUsageError` for a key that is not 32 bytes or a missing/empty/invalid context.
 */
export function sealEnvelope(key: Uint8Array, plaintext: Uint8Array, context: SealContext): Buffer {
  assertKey(key);
  assertBytes(plaintext, "the plaintext");
  const aad = encodeSealAad(SEAL_ENVELOPE_VERSION, canonicalizeSealContext(context));
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([
    Buffer.from([SEAL_ENVELOPE_VERSION]),
    nonce,
    ciphertext,
    cipher.getAuthTag(),
  ]);
}

/**
 * Open an envelope made by {@link sealEnvelope} under the same `key` and `context`.
 * Throws `SealUsageError` for bad arguments (before the envelope is read) and `SealOpenError` for anything else.
 */
export function openEnvelope(key: Uint8Array, envelope: Uint8Array, context: SealContext): Buffer {
  assertKey(key);
  assertBytes(envelope, "the envelope");
  const canonical = canonicalizeSealContext(context);
  const length = envelope.byteLength;
  // The only supported version today; a later version would dispatch here to its own parser and AAD.
  const version = envelope[0];
  if (length < MIN_ENVELOPE_BYTES || version !== SEAL_ENVELOPE_VERSION) {
    throw new SealOpenError();
  }
  const scratch: Buffer[] = [];
  try {
    const decipher = createDecipheriv(
      ALGORITHM,
      key,
      envelope.subarray(VERSION_BYTES, VERSION_BYTES + NONCE_BYTES),
      {
        authTagLength: TAG_BYTES,
      },
    );
    decipher.setAAD(encodeSealAad(version, canonical));
    decipher.setAuthTag(envelope.subarray(length - TAG_BYTES, length));
    scratch.push(
      decipher.update(envelope.subarray(VERSION_BYTES + NONCE_BYTES, length - TAG_BYTES)),
    );
    scratch.push(decipher.final());
    return ownedConcat(scratch);
  } catch {
    // Anything node raises here (a failed tag, an odd buffer) is the same refusal; the half-decrypted bytes are wiped.
    for (const part of scratch) part.fill(0);
    throw new SealOpenError();
  }
}
