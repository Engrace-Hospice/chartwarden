// apps/backend/src/modules/23-billing-medicare/routes/secret-cipher.ts — the M23 MAC-portal client-secret cipher
// (the §4.4 `SecretCipherPort`, §3.6 `mac_submitter_credential.client_secret_cipher`).
//
// This follows the repo's existing envelope convention rather than inventing one (the M24 trading-partner
// `credential-crypto`, the M36 `body-crypto`, ADR-0045 KEK custody): one master KEK from the environment is the
// root, each tenant's DEK is HKDF-SHA256-derived from KEK + org id, and a secret is sealed with AES-256-GCM under a
// fresh random 96-bit nonce.
//   KEK    the SAME `M24_CREDENTIAL_ENCRYPTION_KEY` (32 bytes base64) the Medicaid credential cipher uses. It is already
//          required and shape-checked by `bootstrap/env.ts` in production, so no new deploy secret is introduced. M23 may
//          not import M24 (module boundary), hence this small independent implementation.
//   DEK    HKDF-SHA256(KEK, info = LABELS.dekInfoPrefix + orgId). The label is M23-specific, so an M23
//          envelope can never be opened with an M24 or M36 key even though the KEK is shared (domain separation).
//   AAD    LABELS.aadPrefix + version + orgId + providerEntityId + macJurisdiction. It binds the envelope to the
//          ROW it was sealed for: a ciphertext copied to another tenant, another provider entity or another MAC jurisdiction
//          of the same org fails authentication, and the version byte is itself authenticated (it cannot be flipped).
//   FORMAT base64( version(1) ‖ nonce(12) ‖ ciphertext ‖ tag(16) ) in the `text` cipher column. The version byte is the
//          format version (2: row-bound AAD) and is what is returned as `dekVersion` (persisted in
//          `client_secret_dek_version`). No version-1 rows ever existed, so version 1 is not accepted.
// Fail-closed: a missing or wrong-length KEK throws; an unopenable envelope (tamper, wrong org, wrong key, bad version,
// the eraser's shred marker) throws and never yields an empty secret. Plaintext is never logged or placed in an error.
//
// SECOND FORMAT (`M23_SECRET_SEAL_SCHEME=ring`, secret-ring.ts): new values are sealed under the TENANT's key-ring DEK as
// `<DEK version>:<base64 envelope>`, bound to the organization, `mac_submitter_credential.id`, the column and the row's provider
// entity and jurisdiction. `decrypt` opens either format by the shape of the stored value (a `<DEK version>:` prefix is a ring
// value; the legacy format is plain base64 and never has a colon) and a ring value that does not open throws the same single message
// as a legacy one. `client_secret_dek_version` then records the FORMAT (3); the DEK version is the stored prefix.
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import {
  type M23SecretSealScheme,
  type M23SecretSlot,
  type ResealedSecret,
  type SecretKeyProvider,
  buildSecretRing,
  isRingSecret,
  m23SecretSealSchemeFromEnv,
} from "../secret-ring";
import type { MacSecretContext, SecretCipherPort } from "./write-service";

/** The current key/format version stamped on every new envelope and into `client_secret_dek_version`. */
export const MAC_SECRET_CIPHER_VERSION = 2;
/** What `client_secret_dek_version` records for a ring value: the format. Which DEK version sealed it is the stored prefix. */
export const MAC_SECRET_RING_FORMAT_VERSION = 3;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const MIN_ENVELOPE_LEN = 1 + NONCE_LEN + TAG_LEN;
// Cryptographic labels: the HKDF info + the AAD prefix used together. The ChartWarden rename is complete; the legacy
// `wardenx-m23-...` set is no longer readable.
interface Labels {
  readonly dekInfoPrefix: string;
  readonly aadPrefix: string;
}
const LABELS: Labels = {
  dekInfoPrefix: "chartwarden-m23-mac-credential-dek:",
  aadPrefix: "chartwarden-m23-mac-credential:v",
};
/** The env var carrying the master KEK (shared with M24; required in production by `bootstrap/env.ts`). */
export const MAC_SECRET_KEK_ENV = "M24_CREDENTIAL_ENCRYPTION_KEY";

/**
 * A {@link SecretCipherPort} that can also open what it sealed (the MAC submit worker's side of the round trip).
 * The error a failed `decrypt` throws is for server-side logs only: a caller MUST NOT put its message in an HTTP
 * response, an event or an audit payload (the future worker that calls this logs a fixed code, never the ciphertext).
 */
export interface MacSecretCipher extends SecretCipherPort {
  decrypt(organizationId: string, context: MacSecretContext, cipher: string): Promise<string>;
}

/** The cipher the composition root and the backfill build: the port plus the format choice and the move onto the tenant ring. */
export interface MacSecretRingCipher extends MacSecretCipher {
  /** The format `encrypt` writes. */
  readonly scheme: M23SecretSealScheme;
  /** The DEK version a ring value written now carries. Throws when the tenant has no usable ring. */
  activeKeyId(organizationId: string): Promise<string>;
  /** Move one stored value onto the tenant's ACTIVE DEK, whatever the scheme. Writes nothing; the caller does the compare-and-set. */
  reseal(
    organizationId: string,
    context: MacSecretContext,
    stored: string,
  ): Promise<ResealedSecret>;
}

export interface MacSecretCipherOptions {
  /** Default `legacy`. The composition root passes the scheme read from `M23_SECRET_SEAL_SCHEME`. */
  readonly scheme?: M23SecretSealScheme;
  /** The tenant key ring. Without one a ring operation throws. */
  readonly keys?: SecretKeyProvider;
}

/** Parse the base64 KEK. Fail-closed: absent or not exactly 32 bytes throws (never a zero or truncated key). */
export function loadMacSecretKek(raw: string | undefined): Buffer {
  if (!raw?.trim()) {
    throw new Error(
      `${MAC_SECRET_KEK_ENV} is required to encrypt MAC portal credentials (fail-closed)`,
    );
  }
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== KEY_LEN) {
    throw new Error(`${MAC_SECRET_KEK_ENV} must decode to ${KEY_LEN} bytes (got ${key.length})`);
  }
  return key;
}

const deriveDek = (kek: Buffer, organizationId: string, labels: Labels): Buffer =>
  Buffer.from(
    hkdfSync(
      "sha256",
      kek,
      Buffer.alloc(0),
      `${labels.dekInfoPrefix}${organizationId.toLowerCase()}`,
      KEY_LEN,
    ),
  );

const aadFor = (
  labels: Labels,
  version: number,
  organizationId: string,
  context: MacSecretContext,
): Buffer =>
  Buffer.from(
    [
      `${labels.aadPrefix}${version}`,
      organizationId.toLowerCase(),
      context.providerEntityId.toLowerCase(),
      context.macJurisdiction,
    ].join("|"),
    "utf8",
  );

/** What a ring value is bound to, spelled the way the legacy format spells it (lowercase ids). */
const ringSlot = (organizationId: string, context: MacSecretContext): M23SecretSlot => ({
  kind: "mac_credential",
  organizationId: organizationId.toLowerCase(),
  rowId: (context.rowId ?? "").toLowerCase(),
  bindings: {
    providerEntityId: context.providerEntityId.toLowerCase(),
    macJurisdiction: context.macJurisdiction,
  },
});

/** Build the cipher over a validated KEK. The KEK is copied, so the caller may zero its own buffer. */
export function buildMacSecretCipher(
  kek: Buffer,
  options: MacSecretCipherOptions = {},
): MacSecretRingCipher {
  if (kek.length !== KEY_LEN) throw new Error(`MAC secret KEK must be ${KEY_LEN} bytes`);
  const root = Buffer.from(kek);
  const scheme = options.scheme ?? "legacy";
  const ring = buildSecretRing(options.keys);

  /** Either format, by the shape of the stored value. A ring refusal is an `M23SecretRingError`, a legacy one a plain error. */
  const readAny = (organizationId: string, context: MacSecretContext, sealed: string) =>
    isRingSecret(sealed)
      ? ring.open(ringSlot(organizationId, context), sealed)
      : legacyDecrypt(organizationId, context, sealed);

  async function legacyDecrypt(
    organizationId: string,
    context: MacSecretContext,
    sealed: string,
  ): Promise<string> {
    const raw = Buffer.from(sealed, "base64");
    if (raw.length < MIN_ENVELOPE_LEN) throw new Error("MAC secret cipher: malformed ciphertext");
    if (raw[0] !== MAC_SECRET_CIPHER_VERSION) {
      throw new Error(`MAC secret cipher: unsupported version ${raw[0]}`);
    }
    // Every failure is the same generic error: no label is named.
    const decipher = createDecipheriv(
      "aes-256-gcm",
      deriveDek(root, organizationId, LABELS),
      raw.subarray(1, 1 + NONCE_LEN),
    );
    decipher.setAAD(aadFor(LABELS, MAC_SECRET_CIPHER_VERSION, organizationId, context));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_LEN));
    try {
      return Buffer.concat([
        decipher.update(raw.subarray(1 + NONCE_LEN, raw.length - TAG_LEN)),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      // fall through to the one generic refusal
    }
    // The node error text is not interesting and must not become an oracle; say only that it did not open.
    throw new Error("MAC secret cipher: ciphertext failed authentication");
  }

  return {
    scheme,
    activeKeyId: (organizationId) => ring.activeKeyId(organizationId.toLowerCase()),
    reseal: (organizationId, context, stored) =>
      ring.reseal(ringSlot(organizationId, context), stored, (value) =>
        readAny(organizationId, context, value),
      ),
    async encrypt(organizationId, plaintext, context) {
      if (scheme === "ring") {
        return {
          cipher: await ring.seal(ringSlot(organizationId, context), plaintext),
          dekVersion: MAC_SECRET_RING_FORMAT_VERSION,
        };
      }
      const nonce = randomBytes(NONCE_LEN);
      const cipher = createCipheriv("aes-256-gcm", deriveDek(root, organizationId, LABELS), nonce);
      cipher.setAAD(aadFor(LABELS, MAC_SECRET_CIPHER_VERSION, organizationId, context));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const envelope = Buffer.concat([
        Buffer.from([MAC_SECRET_CIPHER_VERSION]),
        nonce,
        ciphertext,
        cipher.getAuthTag(),
      ]);
      return { cipher: envelope.toString("base64"), dekVersion: MAC_SECRET_CIPHER_VERSION };
    },
    async decrypt(organizationId, context, sealed) {
      if (!isRingSecret(sealed)) return legacyDecrypt(organizationId, context, sealed);
      try {
        return await readAny(organizationId, context, sealed);
      } catch {
        // One message for every ring refusal (altered, another row, tenant or column, a DEK version the ring no longer holds).
        throw new Error("MAC secret cipher: ciphertext failed authentication");
      }
    },
  };
}

/**
 * The production binding: read the KEK once at boot and the scheme from `M23_SECRET_SEAL_SCHEME`. Returns undefined when the KEK is
 * unset (credential writes then 503). `keys` is the tenant key ring, bound lazily by the composition root.
 */
export function buildMacSecretCipherFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  keys?: SecretKeyProvider,
): MacSecretRingCipher | undefined {
  if (!env[MAC_SECRET_KEK_ENV]?.trim()) return undefined;
  return buildMacSecretCipher(loadMacSecretKek(env[MAC_SECRET_KEK_ENV]), {
    scheme: m23SecretSealSchemeFromEnv(env),
    ...(keys ? { keys } : {}),
  });
}
