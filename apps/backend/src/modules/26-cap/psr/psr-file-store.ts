// apps/backend/src/modules/26-cap/psr/psr-file-store.ts — the DEK-encrypted PS&R raw-file store (M26 §3.3,
// GAP-078). The CSV carries MBIs + per-beneficiary payment detail, so the object-store bytes are an
// AES-256-GCM envelope under the M34 tenant DEK (the `TenantKeyProvider` the M12/M22/M31 ciphers use), AAD
// bound to (module, table, org) so a ciphertext copied into another tenant's key cannot be opened. The DEK
// VERSION travels in the envelope so a rotated key ring still decrypts. The raw object client (MinIO) and the
// key provider are injected structurally — M26 has no M22/M34 import edge; the composition root binds both.
//
// TWO STORED FORMATS, told apart by the object's prefix (a reader never tries one and falls back to the other). The object is UTF-8 text:
//   v1.<b64url dekVersion>.<nonce>.<tag>.<ciphertext>   AES-256-GCM under the tenant DEK, AAD = module/table/org only. What every object written
//                                                       before the `ring` scheme is, and what the `legacy` scheme still writes, so the previous
//                                                       release can read it. This file keeps the hand-rolled cipher to read (and, under
//                                                       `legacy`, write) it byte for byte (arch:cipher-primitive baseline).
//   v2.<b64url dekVersion>.<b64url envelope>            the shared seal envelope (ADR-0117, packages/shared seal-envelope.ts) under a per-purpose
//                                                       subkey of the tenant DEK (HKDF-SHA256), bound to the organisation, the OBJECT KEY, the
//                                                       purpose and the DEK version (all authenticated). An object copied to another organisation
//                                                       or another key, or relabelled under another DEK version, does not open.
// WHICH ONE IS WRITTEN is `M26_PSR_SEAL_SCHEME` (`legacy`, the default, or `ring`), applied to `put` only. A release that predates `v2.` cannot
// read a `v2.` object, so flip it only after every API and worker host runs a release that has it; setting it back does not rewrite what `ring`
// wrote. READS understand both whatever the scheme says. No backfill: a `v1.` object stays `v1.` until its import is purged. The bytes are not
// text (a PS&R file may be Latin-1), so they are sealed as bytes, never through a string.
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { SealOpenError, isRingKeyId, openEnvelope, sealEnvelope } from "@chartwarden/shared";
import type { PsrFileStorePort } from "./psr-reconcile";

/** The slice of M34's `TenantKeyProvider` this store needs. */
export interface PsrKeyProvider {
  dekForOrg(organizationId: string): Promise<{ readonly version: string; readonly key: Buffer }>;
  dekForOrgVersion(
    organizationId: string,
    version: string,
  ): Promise<{ readonly version: string; readonly key: Buffer }>;
}

/** The raw tenant-bucket object client (MinIO in production). */
export interface PsrObjectClient {
  putObject(args: { organizationId: string; objectKey: string; bytes: Uint8Array }): Promise<void>;
  getObject(args: { organizationId: string; objectKey: string }): Promise<Uint8Array>;
}

/** The variable that chooses the format NEW PS&R objects are written in. Reads understand both whatever it says. */
export const PSR_SEAL_SCHEME_ENV = "M26_PSR_SEAL_SCHEME";
export type PsrSealScheme = "legacy" | "ring";

/** `M26_PSR_SEAL_SCHEME`: `legacy` (the default) or `ring`. A typo refuses (and never echoes the value); it is not read as legacy. */
export function psrSealSchemeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): PsrSealScheme {
  const raw = env[PSR_SEAL_SCHEME_ENV]?.trim().toLowerCase();
  if (!raw || raw === "legacy") return "legacy";
  if (raw === "ring") return "ring";
  throw new Error(`${PSR_SEAL_SCHEME_ENV} must be 'legacy' or 'ring'`);
}

const LEGACY_FORMAT = "v1";
const RING_FORMAT = "v2";
const DEK_BYTES = 32;
const SEAL_PURPOSE = "m26.psr-import-file";
const SEAL_COLUMN = "object";
const UNREADABLE = "PS&R file could not be opened";

const aad = (organizationId: string): Buffer =>
  Buffer.from(`m26:cap_psr_import:file:${organizationId}`, "utf8");

/** The purpose's own subkey of the tenant DEK: the DEK itself is shared with every other module that seals under the tenant ring. */
const subkey = (dek: Buffer): Buffer =>
  Buffer.from(hkdfSync("sha256", dek, SEAL_PURPOSE, SEAL_COLUMN, DEK_BYTES));

const contextFor = (organizationId: string, objectKey: string, keyId: string) =>
  ({
    purpose: SEAL_PURPOSE,
    fields: { organizationId, objectKey, column: SEAL_COLUMN, keyId },
  }) as const;

function legacySeal(key: Buffer, version: string, organizationId: string, bytes: Uint8Array) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(organizationId));
  const ct = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return [
    LEGACY_FORMAT,
    Buffer.from(version, "utf8").toString("base64url"),
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

function ringSeal(
  dek: Buffer,
  version: string,
  organizationId: string,
  objectKey: string,
  bytes: Uint8Array,
): string {
  const key = subkey(dek);
  try {
    const envelope = sealEnvelope(key, bytes, contextFor(organizationId, objectKey, version));
    return [
      RING_FORMAT,
      Buffer.from(version, "utf8").toString("base64url"),
      envelope.toString("base64url"),
    ].join(".");
  } finally {
    key.fill(0);
  }
}

export function createPsrFileStore(deps: {
  readonly keys: PsrKeyProvider;
  readonly objects: PsrObjectClient;
  /** The format NEW objects are written in. Default `legacy`. */
  readonly scheme?: PsrSealScheme;
}): PsrFileStorePort {
  const scheme = deps.scheme ?? "legacy";

  async function openLegacy(organizationId: string, parts: readonly string[]): Promise<Buffer> {
    const [, versionB64, nonce, tag, ct] = parts;
    if (parts.length !== 5 || !versionB64 || !nonce || !tag || ct === undefined) {
      throw new Error("unrecognised PS&R file envelope");
    }
    const version = Buffer.from(versionB64, "base64url").toString("utf8");
    const { key } = await deps.keys.dekForOrgVersion(organizationId, version);
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), {
      authTagLength: 16,
    });
    decipher.setAAD(aad(organizationId));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]);
  }

  async function openRing(
    organizationId: string,
    objectKey: string,
    parts: readonly string[],
  ): Promise<Buffer> {
    const [, versionB64, body] = parts;
    if (parts.length !== 3 || !versionB64 || !body) throw new Error(UNREADABLE);
    const version = Buffer.from(versionB64, "base64url").toString("utf8");
    // The label comes from the stored object: refuse a malformed one before it reaches the provider. A provider failure (outage, retired
    // version) propagates as itself, so an operator does not read it as a tampered file.
    if (!isRingKeyId(version)) throw new Error(UNREADABLE);
    const { key: dek } = await deps.keys.dekForOrgVersion(organizationId, version);
    if (dek.byteLength !== DEK_BYTES) throw new Error(UNREADABLE);
    const key = subkey(dek);
    try {
      return openEnvelope(
        key,
        Buffer.from(body, "base64url"),
        contextFor(organizationId, objectKey, version),
      );
    } catch (error) {
      if (error instanceof SealOpenError) throw new Error(UNREADABLE); // one refusal: the cipher is no oracle
      throw error;
    } finally {
      key.fill(0);
    }
  }

  return {
    async put(organizationId, storageKey, bytes) {
      const { version, key } = await deps.keys.dekForOrg(organizationId);
      if (key.byteLength !== DEK_BYTES) throw new Error("tenant DEK must be 32 bytes");
      const envelope =
        scheme === "ring"
          ? ringSeal(key, version, organizationId, storageKey, bytes)
          : legacySeal(key, version, organizationId, bytes);
      await deps.objects.putObject({
        organizationId,
        objectKey: storageKey,
        bytes: Buffer.from(envelope, "utf8"),
      });
    },
    async get(organizationId, storageKey) {
      const raw = await deps.objects.getObject({ organizationId, objectKey: storageKey });
      const parts = Buffer.from(raw).toString("utf8").split(".");
      if (parts[0] === RING_FORMAT) return openRing(organizationId, storageKey, parts);
      if (parts[0] === LEGACY_FORMAT) return openLegacy(organizationId, parts);
      throw new Error("unrecognised PS&R file envelope");
    },
  };
}
