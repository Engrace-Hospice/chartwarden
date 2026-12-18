// M36 WP 5.7 (ADR-0089, PROPOSED), D6 - the artefact's encryption at rest. One fresh random 256-bit data key per job, wrapped by the tenant KEK
// through the SAME adapter M34 uses for tenant data keys (`PlatformKekAdapter`: mint + wrap, then unwrap; no new key format). The wrapped key is
// stored on the job row and dropped at expiry, which makes the stored object unreadable even if the delete fails.
//
// THE ARTEFACT IS THE SHARED SEAL ENVELOPE (ADR-0117, packages/shared seal-envelope.ts): version 0x80 | nonce(12) | ciphertext | tag(16), sealed
// under the per-job data key with the context (purpose, organizationId, jobId), so an artefact cannot be opened under another tenant or another
// job. The data key is already unique to the job and never reused, so it is used directly (no subkey). Nothing here logs or throws a plaintext byte.
//
// ONE FORMAT, NO FLAG (a cutover). An artefact lives 24 hours (EXPORT_LINK_TTL_HOURS) and its wrapped key is dropped at expiry, so nothing
// written by an earlier release is worth reading once its link is gone. The retired layout began with the byte 0x01; it is NOT opened any
// more, and the reader names it (`ExportLegacyFormatError`) so the download route answers "expired" rather than a server error. Deploy
// replaces the code at once: a job that was `ready` in the old format and is downloaded after the deploy is refused and must be requested again.
// The change is one-way: a release without it cannot open the new layout (it answers a server error, not "expired"), so recreate the api and
// the worker together, and a rollback leaves every artefact sealed since the deploy unreadable until its 24 hours are up.
import { createHash } from "node:crypto";
import { SealOpenError, SealUsageError, openEnvelope, sealEnvelope } from "@chartwarden/shared";
import type { PlatformKekAdapter } from "../../../bootstrap/tenant-kek";

const KEY_LEN = 32;
const SEAL_PURPOSE = "m36.messaging-export-artefact";
/** The first byte of the retired layout. Never written again, never opened. */
const RETIRED_FORMAT_BYTE = 0x01;

export class ExportCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportCryptoError";
  }
}

/** The stored artefact is in the retired pre-0x80 format: it is refused, not opened. The download route maps this to "expired". */
export class ExportLegacyFormatError extends ExportCryptoError {
  constructor() {
    super("export: the artefact is in a retired format and can no longer be opened");
    this.name = "ExportLegacyFormatError";
  }
}

/** Mint a data key and wrap it under the tenant KEK; unwrap a stored one. */
export interface ExportKeyWrap {
  /** A fresh data key and its wrapped form (`<kekId>:<base64>`). The caller zeroizes `dek` after use. */
  mint(organizationId: string): Promise<{ readonly dek: Buffer; readonly wrapped: string }>;
  unwrap(organizationId: string, wrapped: string): Promise<Buffer>;
}

export function createExportKeyWrap(kek: PlatformKekAdapter): ExportKeyWrap {
  const unwrap = async (organizationId: string, wrapped: string): Promise<Buffer> => {
    const split = wrapped.lastIndexOf(":");
    if (split < 1) throw new ExportCryptoError("export: malformed wrapped key");
    const dek = await kek.unwrap({
      organizationId,
      kekId: wrapped.slice(0, split),
      kekWrappedCiphertext: Buffer.from(wrapped.slice(split + 1), "base64"),
    });
    if (dek.length !== KEY_LEN)
      throw new ExportCryptoError("export: unwrapped key has a bad length");
    return dek;
  };
  return {
    async mint(organizationId) {
      // The adapter zeroizes the key it mints, so open the wrapped copy: the one place the plaintext key exists is this call's result.
      const { wrappedCiphertextB64, kekId } = await kek.mintAndWrapDek({ organizationId });
      const wrapped = `${kekId}:${wrappedCiphertextB64}`;
      return { dek: await unwrap(organizationId, wrapped), wrapped };
    },
    unwrap,
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const sealContext = (ctx: { readonly organizationId: string; readonly jobId: string }) =>
  ({
    purpose: SEAL_PURPOSE,
    fields: { organizationId: ctx.organizationId, jobId: ctx.jobId },
  }) as const;

export function sealArtefact(
  plaintext: Uint8Array,
  dek: Buffer,
  ctx: { readonly organizationId: string; readonly jobId: string },
): Buffer {
  if (dek.length !== KEY_LEN) throw new ExportCryptoError("export: data key must be 32 bytes");
  try {
    return sealEnvelope(dek, plaintext, sealContext(ctx));
  } catch (error) {
    if (error instanceof SealUsageError) throw new ExportCryptoError("export: cannot seal");
    throw error;
  }
}

/**
 * Open an envelope. Throws `ExportCryptoError` (never the plaintext, never the cause) on a wrong key, wrong tenant/job, tamper or bad format,
 * and its `ExportLegacyFormatError` subclass for the retired 0x01 layout (refused by its first byte, before any key is used).
 */
export function openArtefact(
  envelope: Uint8Array,
  dek: Buffer,
  ctx: { readonly organizationId: string; readonly jobId: string },
): Buffer {
  if (envelope[0] === RETIRED_FORMAT_BYTE) throw new ExportLegacyFormatError();
  try {
    return openEnvelope(dek, envelope, sealContext(ctx));
  } catch (error) {
    if (error instanceof SealOpenError) {
      throw new ExportCryptoError("export: artefact failed authentication");
    }
    if (error instanceof SealUsageError) throw new ExportCryptoError("export: cannot open");
    throw error;
  }
}
