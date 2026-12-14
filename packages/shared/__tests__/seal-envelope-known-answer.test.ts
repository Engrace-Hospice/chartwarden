// Known-answer tests for the seal/open primitive. The module offers no way to pick a nonce, so the nonce source
// (node:crypto's randomBytes) is replaced HERE, in the test, with a fixed value; the module under test is unchanged.
// Three independent checks: a pinned golden envelope, the same envelope recomputed by hand with node:crypto and a
// hand-built AAD, and the published GCM specification vector that anchors the platform's AES-256-GCM itself.
import { createCipheriv, createDecipheriv } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  nonce: Buffer.alloc(0),
  randomBytesSizes: [] as number[],
  decipherCalls: [] as unknown[][],
  cipherCalls: [] as unknown[][],
}));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number): Buffer => {
      spies.randomBytesSizes.push(size);
      return Buffer.from(spies.nonce);
    },
    createCipheriv: (...args: unknown[]) => {
      spies.cipherCalls.push(args);
      return (actual.createCipheriv as (...forwarded: unknown[]) => unknown)(...args);
    },
    createDecipheriv: (...args: unknown[]) => {
      spies.decipherCalls.push(args);
      return (actual.createDecipheriv as (...forwarded: unknown[]) => unknown)(...args);
    },
  };
});

import type { SealContext } from "../src/crypto/seal-context";
import { SealOpenError, openEnvelope, sealEnvelope } from "../src/crypto/seal-envelope";

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const NONCE = Buffer.from("a0a1a2a3a4a5a6a7a8a9aaab", "hex");
const PLAINTEXT = Buffer.from("chartwarden seal known answer", "utf8");
const CONTEXT: SealContext = {
  purpose: "cw.test.seal",
  fields: { row: "row-9", org: "org-1", column: "secret" },
};

// version 0x80, then length-prefixed purpose, the field count, and each field (sorted by name) as name then value.
const GOLDEN_AAD_HEX =
  "800000000c63772e746573742e7365616c0000000300000006636f6c756d6e00000006736563726574" +
  "000000036f7267000000056f72672d3100000003726f7700000005726f772d39";
const GOLDEN_ENVELOPE_HEX =
  "80a0a1a2a3a4a5a6a7a8a9aaab85701d5f31bc63cd0600e9f3741fa1b250c7377fe5d9620df27d51e30d0bb258c9ed02e5825c92d4958793e0ca";

const u32 = (n: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
};
const lengthPrefixed = (text: string): Buffer =>
  Buffer.concat([u32(Buffer.byteLength(text)), Buffer.from(text, "utf8")]);

beforeEach(() => {
  spies.nonce = NONCE;
  spies.randomBytesSizes.length = 0;
  spies.decipherCalls.length = 0;
  spies.cipherCalls.length = 0;
});

describe("seal/open known answers", () => {
  it("seals to the pinned golden envelope", () => {
    const envelope = sealEnvelope(KEY, PLAINTEXT, CONTEXT);

    expect(envelope.toString("hex")).toBe(GOLDEN_ENVELOPE_HEX);
  });

  it("opens the pinned golden envelope", () => {
    const opened = openEnvelope(KEY, Buffer.from(GOLDEN_ENVELOPE_HEX, "hex"), CONTEXT);

    expect(opened.toString("utf8")).toBe("chartwarden seal known answer");
  });

  it("matches AES-256-GCM computed independently with a hand-built AAD", () => {
    const aad = Buffer.concat([
      Buffer.from([0x80]),
      lengthPrefixed("cw.test.seal"),
      u32(3),
      lengthPrefixed("column"),
      lengthPrefixed("secret"),
      lengthPrefixed("org"),
      lengthPrefixed("org-1"),
      lengthPrefixed("row"),
      lengthPrefixed("row-9"),
    ]);
    const cipher = createCipheriv("aes-256-gcm", KEY, NONCE, { authTagLength: 16 });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(PLAINTEXT), cipher.final()]);
    const expected = Buffer.concat([Buffer.from([0x80]), NONCE, ciphertext, cipher.getAuthTag()]);

    expect(aad.toString("hex")).toBe(GOLDEN_AAD_HEX);
    expect(sealEnvelope(KEY, PLAINTEXT, CONTEXT).equals(expected)).toBe(true);
  });

  it("asks for exactly 12 random bytes per seal, and for nothing when opening", () => {
    sealEnvelope(KEY, PLAINTEXT, CONTEXT);
    sealEnvelope(KEY, PLAINTEXT, CONTEXT);
    openEnvelope(KEY, Buffer.from(GOLDEN_ENVELOPE_HEX, "hex"), CONTEXT);

    expect(spies.randomBytesSizes).toEqual([12, 12]);
  });

  it("seals with aes-256-gcm, the nonce it drew and the tag length pinned to 16", () => {
    sealEnvelope(KEY, PLAINTEXT, CONTEXT);

    expect(spies.cipherCalls).toHaveLength(1);
    const [algorithm, key, nonce, options] = spies.cipherCalls[0] ?? [];
    expect(algorithm).toBe("aes-256-gcm");
    expect(Buffer.from(key as Uint8Array).equals(KEY)).toBe(true);
    expect(Buffer.from(nonce as Uint8Array).equals(NONCE)).toBe(true);
    expect(options).toEqual({ authTagLength: 16 });
  });

  it("opens with aes-256-gcm, the 12-byte nonce from the envelope and the tag length pinned to 16", () => {
    openEnvelope(KEY, Buffer.from(GOLDEN_ENVELOPE_HEX, "hex"), CONTEXT);

    expect(spies.decipherCalls).toHaveLength(1);
    const [algorithm, key, nonce, options] = spies.decipherCalls[0] ?? [];
    expect(algorithm).toBe("aes-256-gcm");
    expect(Buffer.from(key as Uint8Array).equals(KEY)).toBe(true);
    expect(Buffer.from(nonce as Uint8Array).equals(NONCE)).toBe(true);
    expect(options).toEqual({ authTagLength: 16 });
  });

  it("refuses the pinned envelope under another context or another key", () => {
    const golden = Buffer.from(GOLDEN_ENVELOPE_HEX, "hex");

    expect(() => openEnvelope(KEY, golden, { ...CONTEXT, purpose: "cw.test.other" })).toThrow(
      SealOpenError,
    );
    expect(() => openEnvelope(Buffer.alloc(32, 7), golden, CONTEXT)).toThrow(SealOpenError);
  });
});

describe("the platform AES-256-GCM matches the published GCM specification vector", () => {
  // McGrew & Viega, "The Galois/Counter Mode of Operation (GCM)", Test Case 16 (AES-256, 96-bit IV, 20-byte AAD).
  const key = Buffer.from(
    "feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308",
    "hex",
  );
  const iv = Buffer.from("cafebabefacedbaddecaf888", "hex");
  const aad = Buffer.from("feedfacedeadbeeffeedfacedeadbeefabaddad2", "hex");
  const plaintext = Buffer.from(
    "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
    "hex",
  );
  const ciphertext =
    "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662";
  const tag = "76fc6ece0f4e1768cddf8853bb2d551b";

  it("encrypts to the published ciphertext and tag", () => {
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);

    expect(encrypted.toString("hex")).toBe(ciphertext);
    expect(cipher.getAuthTag().toString("hex")).toBe(tag);
  });

  it("decrypts the published ciphertext and rejects a changed tag", () => {
    const open = (tagHex: string): Buffer => {
      const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
      decipher.setAAD(aad);
      decipher.setAuthTag(Buffer.from(tagHex, "hex"));
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, "hex")), decipher.final()]);
    };

    expect(open(tag).equals(plaintext)).toBe(true);
    expect(() => open("76fc6ece0f4e1768cddf8853bb2d551c")).toThrow();
  });
});
