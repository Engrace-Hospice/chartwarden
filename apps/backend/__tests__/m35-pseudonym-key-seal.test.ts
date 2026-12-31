// M35 `patient_pseudonym_key.key_material_ciphertext` (ADR-0117): the legacy 61-byte envelope (first byte 0x01) and the shared seal envelope
// (first byte 0x80, also 61 bytes for a 32-byte key) share one column. `M35_PSEUDONYM_SEAL_SCHEME` (legacy by default) picks what NEW rows
// are written as; a read dispatches on the first byte and understands both. Synthetic keys only.
import { createCipheriv, randomBytes } from "node:crypto";
import { SEAL_ENVELOPE_VERSION, sealEnvelope } from "@chartwarden/shared";
import {
  PSEUDONYM_SEAL_SCHEME_ENV,
  PseudonymKekError,
  type PseudonymKekRing,
  openPseudonymKeyMaterial,
  pseudonymSealSchemeFromEnv,
  sealPseudonymKeyMaterial,
} from "@chartwarden/subscription-billing";
import { describe, expect, it } from "vitest";

const KEK_ID = "kek-1";
const EPOCH = "epoch-1";
const KEK = randomBytes(32);
const KEY = randomBytes(32);
const ring: PseudonymKekRing = {
  active: { kekId: KEK_ID, key: KEK },
  byId: new Map([[KEK_ID, KEK]]),
};

const bytesOf = (b64: string): Buffer => Buffer.from(b64, "base64");
const b64 = (bytes: Buffer): string => bytes.toString("base64");

/** The legacy layout built by hand: the oracle for "the legacy reader still opens what the old release wrote". */
function legacyFixture(kek: Buffer, kekId: string, epoch: string, key: Buffer): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", kek, nonce);
  cipher.setAAD(Buffer.from(`chartwarden-m35-pseudonym-key:v1:${kekId}:${epoch}`, "utf8"));
  const ct = Buffer.concat([cipher.update(key), cipher.final()]);
  return b64(Buffer.concat([Buffer.from([1]), nonce, ct, cipher.getAuthTag()]));
}

describe("M35_PSEUDONYM_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank", () => {
    expect(pseudonymSealSchemeFromEnv({})).toBe("legacy");
    expect(pseudonymSealSchemeFromEnv({ [PSEUDONYM_SEAL_SCHEME_ENV]: "  " })).toBe("legacy");
    expect(pseudonymSealSchemeFromEnv({ [PSEUDONYM_SEAL_SCHEME_ENV]: "LEGACY" })).toBe("legacy");
  });

  it("reads bound, ignoring case and padding", () => {
    expect(pseudonymSealSchemeFromEnv({ [PSEUDONYM_SEAL_SCHEME_ENV]: " Bound " })).toBe("bound");
  });

  it("refuses a typo without echoing it, instead of reading it as legacy", () => {
    const attempt = () =>
      pseudonymSealSchemeFromEnv({ [PSEUDONYM_SEAL_SCHEME_ENV]: "bund-secret" });
    expect(attempt).toThrow(PSEUDONYM_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/bund-secret/);
  });
});

describe("what is written", () => {
  it("writes the legacy envelope (0x01, 61 bytes) when no scheme is named", () => {
    const wrapped = bytesOf(sealPseudonymKeyMaterial(ring, EPOCH, KEY).ciphertextB64);
    expect(wrapped.length).toBe(61);
    expect(wrapped[0]).toBe(1);
  });

  it("writes the legacy envelope under scheme legacy", () => {
    const wrapped = bytesOf(sealPseudonymKeyMaterial(ring, EPOCH, KEY, "legacy").ciphertextB64);
    expect(wrapped[0]).toBe(1);
  });

  it("writes the shared seal envelope (0x80, still 61 bytes) only under scheme bound", () => {
    const sealed = sealPseudonymKeyMaterial(ring, EPOCH, KEY, "bound");
    const wrapped = bytesOf(sealed.ciphertextB64);
    expect(sealed.kekId).toBe(KEK_ID);
    expect(wrapped.length).toBe(61);
    expect(wrapped[0]).toBe(SEAL_ENVELOPE_VERSION);
  });
});

describe("what is read", () => {
  it("opens a legacy row written by the previous release (hand-built)", () => {
    const fixture = legacyFixture(KEK, KEK_ID, EPOCH, KEY);
    expect(openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, fixture).equals(KEY)).toBe(true);
  });

  it("opens a bound row it wrote, and a legacy row it wrote, from the same function", () => {
    const bound = sealPseudonymKeyMaterial(ring, EPOCH, KEY, "bound").ciphertextB64;
    const legacy = sealPseudonymKeyMaterial(ring, EPOCH, KEY, "legacy").ciphertextB64;
    expect(openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, bound).equals(KEY)).toBe(true);
    expect(openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, legacy).equals(KEY)).toBe(true);
  });

  it("opens a bound row under a retired KEK that is still in the ring", () => {
    const retired = randomBytes(32);
    const old: PseudonymKekRing = {
      active: { kekId: "kek-0", key: retired },
      byId: new Map([["kek-0", retired]]),
    };
    const sealed = sealPseudonymKeyMaterial(old, EPOCH, KEY, "bound");
    const rotated: PseudonymKekRing = {
      active: { kekId: KEK_ID, key: KEK },
      byId: new Map([
        [KEK_ID, KEK],
        ["kek-0", retired],
      ]),
    };
    expect(
      openPseudonymKeyMaterial(rotated, sealed.kekId, EPOCH, sealed.ciphertextB64).equals(KEY),
    ).toBe(true);
  });

  it("refuses a bound row copied onto another epoch, another KEK id, or opened under another KEK", () => {
    const sealed = sealPseudonymKeyMaterial(ring, EPOCH, KEY, "bound").ciphertextB64;
    expect(() => openPseudonymKeyMaterial(ring, KEK_ID, "epoch-2", sealed)).toThrow(
      PseudonymKekError,
    );
    const aliased: PseudonymKekRing = {
      active: ring.active,
      byId: new Map([
        [KEK_ID, KEK],
        ["kek-2", KEK],
      ]),
    };
    expect(() => openPseudonymKeyMaterial(aliased, "kek-2", EPOCH, sealed)).toThrow(
      PseudonymKekError,
    );
    const other: PseudonymKekRing = {
      active: ring.active,
      byId: new Map([[KEK_ID, randomBytes(32)]]),
    };
    expect(() => openPseudonymKeyMaterial(other, KEK_ID, EPOCH, sealed)).toThrow(PseudonymKekError);
  });

  it("refuses a value sealed for another column of the same row (the column is in the context)", () => {
    const envelope = sealEnvelope(KEK, KEY, {
      purpose: "m35.pseudonym-key",
      fields: { kekId: KEK_ID, keyEpoch: EPOCH, column: "key_kms_ref" },
    });
    expect(() => openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, b64(envelope))).toThrow(
      PseudonymKekError,
    );
  });

  it("refuses a relabelled version byte in both directions", () => {
    const bound = bytesOf(sealPseudonymKeyMaterial(ring, EPOCH, KEY, "bound").ciphertextB64);
    const legacy = bytesOf(legacyFixture(KEK, KEK_ID, EPOCH, KEY));
    const asLegacy = Buffer.from(bound);
    asLegacy[0] = 1;
    const asBound = Buffer.from(legacy);
    asBound[0] = SEAL_ENVELOPE_VERSION;
    expect(() => openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, b64(asLegacy))).toThrow(
      PseudonymKekError,
    );
    expect(() => openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, b64(asBound))).toThrow(
      PseudonymKekError,
    );
    for (const version of [0x00, 0x02, 0x7f, 0x81, 0xff]) {
      const odd = Buffer.from(bound);
      odd[0] = version;
      expect(() => openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, b64(odd))).toThrow(
        PseudonymKekError,
      );
    }
  });

  it("refuses a tampered or truncated bound row, with an error that carries no key material", () => {
    const bound = bytesOf(sealPseudonymKeyMaterial(ring, EPOCH, KEY, "bound").ciphertextB64);
    const flipped = Buffer.from(bound);
    flipped[30] = (flipped[30] ?? 0) ^ 0xff;
    for (const bad of [flipped, bound.subarray(0, 60)]) {
      let message = "";
      try {
        openPseudonymKeyMaterial(ring, KEK_ID, EPOCH, b64(bad));
      } catch (error) {
        expect(error).toBeInstanceOf(PseudonymKekError);
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(KEK.toString("base64"));
      expect(message).not.toContain(KEY.toString("hex"));
    }
  });

  it("refuses an unknown KEK id by name, before any bytes are opened", () => {
    const sealed = sealPseudonymKeyMaterial(ring, EPOCH, KEY, "bound").ciphertextB64;
    expect(() => openPseudonymKeyMaterial(ring, "kek-404", EPOCH, sealed)).toThrow(/kek-404/);
  });

  it("still refuses plaintext that is not 32 bytes, under either scheme", () => {
    for (const scheme of ["legacy", "bound"] as const) {
      expect(() => sealPseudonymKeyMaterial(ring, EPOCH, randomBytes(16), scheme)).toThrow(
        PseudonymKekError,
      );
    }
  });
});
