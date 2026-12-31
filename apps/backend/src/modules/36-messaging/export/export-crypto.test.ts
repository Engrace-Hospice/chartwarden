// WP 5.7 - the artefact envelope (round trip, tamper, wrong tenant/job/key), the wrap helper over the real KEK adapter, and the reader's refusals.
import { createCipheriv, randomBytes } from "node:crypto";
import { SEAL_ENVELOPE_VERSION } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import { createPlatformKekAdapter } from "../../../bootstrap/tenant-kek";
import {
  ExportCryptoError,
  ExportLegacyFormatError,
  createExportKeyWrap,
  openArtefact,
  sealArtefact,
  sha256Hex,
} from "./export-crypto";
import { createExportArtefactReader } from "./export-reader";

const ORG = "00000000-0000-4000-8000-00000000000a";
const OTHER_ORG = "00000000-0000-4000-8000-00000000000c";
const JOB = "00000000-0000-4000-8000-0000000000b1";
const ctx = { organizationId: ORG, jobId: JOB };
const plain = Buffer.from(JSON.stringify({ manifest: {}, messages: [{ body: "hello" }] }));

const kekAdapter = () => {
  const active = { kekId: "kek-1", key: randomBytes(32) };
  return createPlatformKekAdapter({ active, byId: new Map([[active.kekId, active.key]]) } as never);
};

/** The retired format (version byte 0x01, AAD `chartwarden-m36-export:v1:<org>:<job>`), built by hand so the refusal is tested against real legacy bytes. */
function legacyArtefact(dek: Buffer): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dek, nonce);
  cipher.setAAD(Buffer.from(`chartwarden-m36-export:v1:${ORG}:${JOB}`, "utf8"));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, ct, cipher.getAuthTag()]);
}

describe("artefact envelope", () => {
  it("round-trips and never stores the plaintext", () => {
    const dek = randomBytes(32);
    const sealed = sealArtefact(plain, dek, ctx);
    expect(sealed.includes(Buffer.from("hello"))).toBe(false);
    expect(openArtefact(sealed, dek, ctx).equals(plain)).toBe(true);
  });

  it("is the shared seal envelope: version 0x80, then nonce, ciphertext and a 16-byte tag", () => {
    const sealed = sealArtefact(plain, randomBytes(32), ctx);
    expect(sealed[0]).toBe(SEAL_ENVELOPE_VERSION);
    expect(sealed.length).toBe(1 + 12 + plain.length + 16);
  });

  it("detects a flipped byte, a wrong key, another tenant and another job", () => {
    const dek = randomBytes(32);
    const sealed = sealArtefact(plain, dek, ctx);
    const flipped = Buffer.from(sealed);
    flipped[20] = (flipped[20] ?? 0) ^ 0xff;
    expect(() => openArtefact(flipped, dek, ctx)).toThrow(ExportCryptoError);
    expect(() => openArtefact(sealed, randomBytes(32), ctx)).toThrow(ExportCryptoError);
    expect(() => openArtefact(sealed, dek, { ...ctx, organizationId: OTHER_ORG })).toThrow(
      ExportCryptoError,
    );
    expect(() => openArtefact(sealed, dek, { ...ctx, jobId: OTHER_ORG })).toThrow(
      ExportCryptoError,
    );
    expect(() => openArtefact(Buffer.from([9, 9]), dek, ctx)).toThrow(ExportCryptoError);
  });

  it("refuses a relabelled version byte and a tag cut short", () => {
    const dek = randomBytes(32);
    const sealed = sealArtefact(plain, dek, ctx);
    for (const version of [0x00, 0x01, 0x02, 0x81, 0xff]) {
      const relabelled = Buffer.from(sealed);
      relabelled[0] = version;
      expect(() => openArtefact(relabelled, dek, ctx)).toThrow(ExportCryptoError);
    }
    expect(() => openArtefact(sealed.subarray(0, sealed.length - 4), dek, ctx)).toThrow(
      ExportCryptoError,
    );
  });

  it("refuses a data key that is not 32 bytes, on seal and on open", () => {
    expect(() => sealArtefact(plain, randomBytes(16), ctx)).toThrow(ExportCryptoError);
    const sealed = sealArtefact(plain, randomBytes(32), ctx);
    expect(() => openArtefact(sealed, randomBytes(16), ctx)).toThrow(ExportCryptoError);
  });

  it("refuses the retired 0x01 format by name and never opens it (a 24-hour artefact: the link is gone)", () => {
    const dek = randomBytes(32);
    const legacy = legacyArtefact(dek);
    expect(() => openArtefact(legacy, dek, ctx)).toThrow(ExportLegacyFormatError);
    expect(() => openArtefact(legacy, dek, ctx)).toThrow(ExportCryptoError);
  });
});

describe("tenant key wrap", () => {
  it("mints a data key the stored wrapped form opens, and refuses another tenant", async () => {
    const keys = createExportKeyWrap(kekAdapter());
    const { dek, wrapped } = await keys.mint(ORG);
    expect(dek).toHaveLength(32);
    expect((await keys.unwrap(ORG, wrapped)).equals(dek)).toBe(true);
    await expect(keys.unwrap(OTHER_ORG, wrapped)).rejects.toThrow();
  });
});

describe("artefact reader", () => {
  async function stored() {
    const keys = createExportKeyWrap(kekAdapter());
    const { dek, wrapped } = await keys.mint(ORG);
    const sealed = sealArtefact(plain, dek, ctx);
    const ref = {
      jobId: JOB,
      organizationId: ORG,
      artefactKey: `messaging-export/${JOB}.enc`,
      wrappedDek: wrapped,
      artefactSha256: sha256Hex(plain),
      artefactBytes: sealed.length,
    };
    return { keys, sealed, ref };
  }

  it("returns the verified plaintext", async () => {
    const { keys, sealed, ref } = await stored();
    const read = createExportArtefactReader({ get: async () => sealed, keys });
    expect(Buffer.from(await read(ref)).equals(plain)).toBe(true);
  });

  it("refuses when the wrapped key is gone (expired)", async () => {
    const { keys, sealed, ref } = await stored();
    const read = createExportArtefactReader({ get: async () => sealed, keys });
    await expect(read({ ...ref, wrappedDek: null as unknown as string })).rejects.toThrow(
      /expired/,
    );
  });

  it("refuses an artefact stored in the retired 0x01 format with the named legacy error", async () => {
    const { keys, ref } = await stored();
    const dek = await keys.unwrap(ORG, ref.wrappedDek);
    const legacy = legacyArtefact(dek);
    await expect(
      createExportArtefactReader({ get: async () => legacy, keys })(ref),
    ).rejects.toThrow(ExportLegacyFormatError);
  });

  it("refuses a missing object, a flipped byte and a wrong digest", async () => {
    const { keys, sealed, ref } = await stored();
    await expect(createExportArtefactReader({ get: async () => null, keys })(ref)).rejects.toThrow(
      /missing/,
    );
    const flipped = Buffer.from(sealed);
    flipped[30] = (flipped[30] ?? 0) ^ 1;
    await expect(
      createExportArtefactReader({ get: async () => flipped, keys })(ref),
    ).rejects.toThrow(ExportCryptoError);
    await expect(
      createExportArtefactReader({ get: async () => sealed, keys })({
        ...ref,
        artefactSha256: "0".repeat(64),
      }),
    ).rejects.toThrow(/digest/);
  });
});
