// `patient_identifier.value_encrypted` (ADR-0117): `M5_IDENTIFIER_SEAL_SCHEME` (legacy by default) picks the format NEW values are written in; a read
// dispatches on the first byte and understands both. Legacy is `0x01 | verLen | dekVersion | nonce | tag | ct`; ring is the UTF-8 text
// `<dekVersion>:<base64 of the shared seal envelope>` (first byte is a version character, never 0x01) under a per-column subkey of the tenant DEK,
// bound to the organisation, the identifier row, the column, the kind and the DEK version. Synthetic keys and a synthetic SSN only.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  IDENTIFIER_SEAL_SCHEME_ENV,
  IdentifierCipherIntegrityError,
  IdentifierCipherUnboundError,
  type IdentifierKeyProvider,
  type IdentifierSealScheme,
  createPatientIdentifierCipher,
  identifierSealSchemeFromEnv,
} from "../src/modules/05-patient/identifiers/identifier-cipher";

const ORG_A = "00000000-0000-4000-8000-00000000000a";
const ORG_B = "00000000-0000-4000-8000-00000000000b";
const ROW = "11111111-1111-4111-8111-111111111111";
const OTHER_ROW = "22222222-2222-4222-8222-222222222222";
const SSN = "123456789";

function ring() {
  const deks = new Map<string, Buffer>();
  const current = new Map<string, string>();
  const destroyed = new Set<string>();
  const dek = (org: string, version: string): Buffer => {
    const k = `${org}/${version}`;
    if (!deks.has(k)) deks.set(k, randomBytes(32));
    return deks.get(k) as Buffer;
  };
  const keys: IdentifierKeyProvider = {
    async dekForOrg(org) {
      if (destroyed.has(org)) throw new Error("TenantKeyDestroyed");
      const version = current.get(org) ?? "1";
      return { version, key: dek(org, version) };
    },
    async dekForOrgVersion(org, version) {
      if (destroyed.has(org)) throw new Error("TenantKeyDestroyed");
      return { version, key: dek(org, version) };
    },
  };
  return {
    keys,
    deks,
    dek,
    rotate: (org: string, version: string) => void current.set(org, version),
    destroy: (org: string) => void destroyed.add(org),
  };
}

const cipherFor = (r: ReturnType<typeof ring>, scheme?: IdentifierSealScheme) =>
  createPatientIdentifierCipher(r.keys, scheme ? { scheme } : undefined);

describe("M5_IDENTIFIER_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank, and reads ring ignoring case and padding", () => {
    expect(identifierSealSchemeFromEnv({})).toBe("legacy");
    expect(identifierSealSchemeFromEnv({ [IDENTIFIER_SEAL_SCHEME_ENV]: " " })).toBe("legacy");
    expect(identifierSealSchemeFromEnv({ [IDENTIFIER_SEAL_SCHEME_ENV]: "LEGACY" })).toBe("legacy");
    expect(identifierSealSchemeFromEnv({ [IDENTIFIER_SEAL_SCHEME_ENV]: " Ring " })).toBe("ring");
  });

  it("refuses a typo without echoing it", () => {
    const attempt = () => identifierSealSchemeFromEnv({ [IDENTIFIER_SEAL_SCHEME_ENV]: "rign-xyz" });
    expect(attempt).toThrow(IDENTIFIER_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/rign-xyz/);
  });

  it("an unset environment writes legacy, and a typo in the process environment stops the constructor", async () => {
    const r = ring();
    const sealed = await createPatientIdentifierCipher(r.keys).seal(ORG_A, ROW, "ssn", SSN);
    expect(sealed.ciphertext[0]).toBe(0x01);
    const before = process.env[IDENTIFIER_SEAL_SCHEME_ENV];
    process.env[IDENTIFIER_SEAL_SCHEME_ENV] = "rign";
    try {
      expect(() => createPatientIdentifierCipher(r.keys)).toThrow(IDENTIFIER_SEAL_SCHEME_ENV);
    } finally {
      if (before === undefined) delete process.env[IDENTIFIER_SEAL_SCHEME_ENV];
      else process.env[IDENTIFIER_SEAL_SCHEME_ENV] = before;
    }
  });
});

describe("what is written", () => {
  it("writes the legacy 0x01 envelope when no scheme is named, and under scheme legacy", async () => {
    const r = ring();
    for (const cipher of [cipherFor(r), cipherFor(r, "legacy")]) {
      const sealed = await cipher.seal(ORG_A, ROW, "ssn", SSN);
      expect(sealed.ciphertext[0]).toBe(0x01);
      expect(sealed.dekVersion).toBe("1");
    }
  });

  it("writes `<dekVersion>:<base64>` text only under scheme ring, names the DEK version, and never the plaintext", async () => {
    const sealed = await cipherFor(ring(), "ring").seal(ORG_A, ROW, "ssn", SSN);
    const text = sealed.ciphertext.toString("utf8");
    expect(sealed.dekVersion).toBe("1");
    expect(text.startsWith("1:")).toBe(true);
    expect(sealed.ciphertext[0]).not.toBe(0x01);
    expect(Buffer.from(text.slice(2), "base64")[0]).toBe(0x80);
    expect(text).not.toContain(SSN);
    expect(sealed.ciphertext.toString("hex")).not.toContain(Buffer.from(SSN).toString("hex"));
  });

  it("uses a fresh nonce every time under ring", async () => {
    const cipher = cipherFor(ring(), "ring");
    const a = await cipher.seal(ORG_A, ROW, "ssn", SSN);
    const b = await cipher.seal(ORG_A, ROW, "ssn", SSN);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it("refuses a DEK version label the ring format cannot carry as the unbound-key error, under ring only (legacy took any label)", async () => {
    const odd: IdentifierKeyProvider = {
      dekForOrg: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
      dekForOrgVersion: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
    };
    await expect(
      createPatientIdentifierCipher(odd, { scheme: "ring" }).seal(ORG_A, ROW, "ssn", SSN),
    ).rejects.toThrow(IdentifierCipherUnboundError);
    const legacy = await createPatientIdentifierCipher(odd, { scheme: "legacy" }).seal(
      ORG_A,
      ROW,
      "ssn",
      SSN,
    );
    expect(legacy.ciphertext[0]).toBe(0x01);
  });

  it("refuses an unbound key ring under ring, with the same error as under legacy", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const r = ring();
      r.destroy(ORG_A);
      await expect(cipherFor(r, scheme).seal(ORG_A, ROW, "ssn", SSN)).rejects.toThrow(
        IdentifierCipherUnboundError,
      );
    }
  });

  it("refuses a DEK that is not 32 bytes on write, under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = createPatientIdentifierCipher(
        {
          dekForOrg: async () => ({ version: "1", key: Buffer.alloc(16) }),
          dekForOrgVersion: async () => ({ version: "1", key: Buffer.alloc(16) }),
        },
        { scheme },
      );
      await expect(cipher.seal(ORG_A, ROW, "ssn", SSN)).rejects.toThrow(/32 bytes/);
    }
  });
});

describe("what is read", () => {
  it("round-trips ssn and state_id under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = cipherFor(ring(), scheme);
      const ssn = await cipher.seal(ORG_A, ROW, "ssn", SSN);
      expect(await cipher.open(ORG_A, ROW, "ssn", ssn.ciphertext)).toBe(SSN);
      const state = await cipher.seal(ORG_A, OTHER_ROW, "state_id", "X1234567");
      expect(await cipher.open(ORG_A, OTHER_ROW, "state_id", state.ciphertext)).toBe("X1234567");
    }
  });

  it("each cipher opens the other's values, whatever its own scheme", async () => {
    const r = ring();
    const legacy = await cipherFor(r, "legacy").seal(ORG_A, ROW, "ssn", SSN);
    const bound = await cipherFor(r, "ring").seal(ORG_A, ROW, "ssn", SSN);
    for (const reader of [cipherFor(r, "legacy"), cipherFor(r, "ring")]) {
      expect(await reader.open(ORG_A, ROW, "ssn", legacy.ciphertext)).toBe(SSN);
      expect(await reader.open(ORG_A, ROW, "ssn", bound.ciphertext)).toBe(SSN);
    }
  });

  it("opens an old ring value after the key ring rotated, by the DEK version it names", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const before = await cipher.seal(ORG_A, ROW, "ssn", SSN);
    r.rotate(ORG_A, "2");
    const after = await cipher.seal(ORG_A, OTHER_ROW, "ssn", SSN);
    expect(before.dekVersion).toBe("1");
    expect(after.dekVersion).toBe("2");
    expect(await cipher.open(ORG_A, ROW, "ssn", before.ciphertext)).toBe(SSN);
    expect(await cipher.open(ORG_A, OTHER_ROW, "ssn", after.ciphertext)).toBe(SSN);
  });

  it("does not open a ring value under another tenant, another row or another kind", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const { ciphertext } = await cipher.seal(ORG_A, ROW, "ssn", SSN);
    await expect(cipher.open(ORG_B, ROW, "ssn", ciphertext)).rejects.toThrow(
      IdentifierCipherIntegrityError,
    );
    await expect(cipher.open(ORG_A, OTHER_ROW, "ssn", ciphertext)).rejects.toThrow(
      IdentifierCipherIntegrityError,
    );
    await expect(cipher.open(ORG_A, ROW, "state_id", ciphertext)).rejects.toThrow(
      IdentifierCipherIntegrityError,
    );
  });

  it("refuses a ring value relabelled under another DEK version (same key bytes: only the authenticated label can refuse)", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const { ciphertext } = await cipher.seal(ORG_A, ROW, "ssn", SSN);
    r.deks.set(`${ORG_A}/2`, r.dek(ORG_A, "1"));
    const relabelled = Buffer.from(`2:${ciphertext.toString("utf8").slice(2)}`, "utf8");
    await expect(cipher.open(ORG_A, ROW, "ssn", relabelled)).rejects.toThrow(
      IdentifierCipherIntegrityError,
    );
  });

  it("refuses a tampered, truncated or malformed ring value with the integrity error, never a guess", async () => {
    const cipher = cipherFor(ring(), "ring");
    const { ciphertext } = await cipher.seal(ORG_A, ROW, "ssn", SSN);
    const body = Buffer.from(ciphertext.toString("utf8").slice(2), "base64");
    const flipped = Buffer.from(body);
    flipped[20] = (flipped[20] ?? 0) ^ 0xff;
    const asLegacyByte = Buffer.from(body);
    asLegacyByte[0] = 1;
    for (const bad of [
      `1:${flipped.toString("base64")}`,
      `1:${body.subarray(0, 20).toString("base64")}`,
      `1:${asLegacyByte.toString("base64")}`,
      "1:",
      "1:not base64!",
      "1",
      "garbage",
    ]) {
      await expect(cipher.open(ORG_A, ROW, "ssn", Buffer.from(bad, "utf8"))).rejects.toThrow(
        IdentifierCipherIntegrityError,
      );
    }
  });

  it("a destroyed ring refuses reads of a ring value with the unbound-key error", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const { ciphertext } = await cipher.seal(ORG_A, ROW, "ssn", SSN);
    r.destroy(ORG_A);
    await expect(cipher.open(ORG_A, ROW, "ssn", ciphertext)).rejects.toThrow(
      IdentifierCipherUnboundError,
    );
  });

  it("still refuses the empty crypto-shred sentinel and an unknown scheme byte", async () => {
    const cipher = cipherFor(ring(), "ring");
    await expect(cipher.open(ORG_A, ROW, "ssn", Buffer.alloc(0))).rejects.toThrow(
      IdentifierCipherIntegrityError,
    );
    await expect(cipher.open(ORG_A, ROW, "ssn", Buffer.from([0x09, 1, 0x31]))).rejects.toThrow(
      IdentifierCipherIntegrityError,
    );
  });

  it("the blind index is the same whichever scheme sealed the value", async () => {
    const r = ring();
    const legacy = await cipherFor(r, "legacy").blindIndex(ORG_A, SSN);
    const bound = await cipherFor(r, "ring").blindIndex(ORG_A, SSN);
    expect(bound.token.equals(legacy.token)).toBe(true);
  });
});
