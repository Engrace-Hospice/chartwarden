// `provider_entity.tax_id_encrypted` (ADR-0117): `M2_TAX_ID_SEAL_SCHEME` (legacy by default) picks the format NEW values are written in; a read
// dispatches on the stored text and understands both. Legacy is the dotted `v2.<dekVersion>.<nonce>.<tag>.<ct>`; ring is `<dekVersion>:<base64 of the
// shared seal envelope>` under a per-column subkey of the tenant DEK, bound to the organisation, the provider-entity row, the column and the DEK
// version. Synthetic keys and a synthetic EIN only.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  TAX_ID_SEAL_SCHEME_ENV,
  type TaxIdKeyProvider,
  type TaxIdSealScheme,
  createTaxIdCipher,
  taxIdSealSchemeFromEnv,
} from "../src/modules/02-identity/tax-id-cipher";

const EIN = "12-3456789";
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const PE_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PE_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function keyRing() {
  const versions = new Map<string, Buffer>([["v1", randomBytes(32)]]);
  let current = "v1";
  const provider: TaxIdKeyProvider = {
    async dekForOrg() {
      return { version: current, key: versions.get(current) as Buffer };
    },
    async dekForOrgVersion(_org, version) {
      const key = versions.get(version);
      if (!key) throw new Error(`no such DEK version ${version}`);
      return { version, key };
    },
  };
  return {
    versions,
    provider,
    rotate() {
      current = `v${versions.size + 1}`;
      versions.set(current, randomBytes(32));
    },
  };
}

const cipherFor = (ring: ReturnType<typeof keyRing>, scheme?: TaxIdSealScheme) =>
  createTaxIdCipher(ring.provider, scheme ? { scheme } : undefined);
const slot = (organizationId: string, providerEntityId: string) => ({
  organizationId,
  providerEntityId,
});

describe("M2_TAX_ID_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank, and reads ring ignoring case and padding", () => {
    expect(taxIdSealSchemeFromEnv({})).toBe("legacy");
    expect(taxIdSealSchemeFromEnv({ [TAX_ID_SEAL_SCHEME_ENV]: "  " })).toBe("legacy");
    expect(taxIdSealSchemeFromEnv({ [TAX_ID_SEAL_SCHEME_ENV]: "Legacy" })).toBe("legacy");
    expect(taxIdSealSchemeFromEnv({ [TAX_ID_SEAL_SCHEME_ENV]: " RING " })).toBe("ring");
  });

  it("refuses a typo without echoing it", () => {
    const attempt = () => taxIdSealSchemeFromEnv({ [TAX_ID_SEAL_SCHEME_ENV]: "rign-xyz" });
    expect(attempt).toThrow(TAX_ID_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/rign-xyz/);
  });

  it("an unset environment writes legacy, and a typo in the process environment stops the constructor", async () => {
    const ring = keyRing();
    const sealed = await createTaxIdCipher(ring.provider).encrypt({
      ...slot(ORG_A, PE_1),
      plaintext: EIN,
    });
    expect(sealed.startsWith("v2.")).toBe(true);
    const before = process.env[TAX_ID_SEAL_SCHEME_ENV];
    process.env[TAX_ID_SEAL_SCHEME_ENV] = "rign";
    try {
      expect(() => createTaxIdCipher(ring.provider)).toThrow(TAX_ID_SEAL_SCHEME_ENV);
    } finally {
      if (before === undefined) delete process.env[TAX_ID_SEAL_SCHEME_ENV];
      else process.env[TAX_ID_SEAL_SCHEME_ENV] = before;
    }
  });
});

describe("what is written", () => {
  it("writes the legacy v2. text when no scheme is named, and under scheme legacy", async () => {
    const ring = keyRing();
    for (const cipher of [cipherFor(ring), cipherFor(ring, "legacy")]) {
      const sealed = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
      expect(sealed.startsWith("v2.v1.")).toBe(true);
    }
  });

  it("writes `<dekVersion>:<base64>` only under scheme ring, and never the plaintext", async () => {
    const sealed = await cipherFor(keyRing(), "ring").encrypt({
      ...slot(ORG_A, PE_1),
      plaintext: EIN,
    });
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed).not.toContain("3456789");
    expect(Buffer.from(sealed.slice(3), "base64")[0]).toBe(0x80);
  });

  it("uses a fresh nonce every time under ring", async () => {
    const cipher = cipherFor(keyRing(), "ring");
    const a = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    const b = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    expect(a).not.toBe(b);
  });

  it("refuses a DEK version label the ring format cannot carry, under ring only (legacy took any label)", async () => {
    const odd: TaxIdKeyProvider = {
      dekForOrg: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
      dekForOrgVersion: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
    };
    await expect(
      createTaxIdCipher(odd, { scheme: "ring" }).encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN }),
    ).rejects.toThrow(/version label/);
    await expect(
      createTaxIdCipher(odd, { scheme: "legacy" }).encrypt({
        ...slot(ORG_A, PE_1),
        plaintext: EIN,
      }),
    ).resolves.toMatch(/^v2\./);
  });

  it("refuses a non-uuid id under ring too, and a DEK that is not 32 bytes under both schemes", async () => {
    const ring = keyRing();
    await expect(
      cipherFor(ring, "ring").encrypt({ ...slot(`${PE_1}:${ORG_A}`, PE_1), plaintext: EIN }),
    ).rejects.toThrow(/uuid/);
    for (const scheme of ["legacy", "ring"] as const) {
      const short = createTaxIdCipher(
        {
          dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }),
          dekForOrgVersion: async () => ({ version: "v1", key: Buffer.alloc(16) }),
        },
        { scheme },
      );
      await expect(short.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN })).rejects.toThrow(
        /32 bytes/,
      );
    }
  });
});

describe("what is read", () => {
  it("round-trips under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = cipherFor(keyRing(), scheme);
      const sealed = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
      expect(await cipher.decrypt({ ...slot(ORG_A, PE_1), sealed })).toBe(EIN);
    }
  });

  it("each cipher opens the other's values, whatever its own scheme", async () => {
    const ring = keyRing();
    const legacy = await cipherFor(ring, "legacy").encrypt({
      ...slot(ORG_A, PE_1),
      plaintext: EIN,
    });
    const bound = await cipherFor(ring, "ring").encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    for (const reader of [cipherFor(ring, "legacy"), cipherFor(ring, "ring")]) {
      expect(await reader.decrypt({ ...slot(ORG_A, PE_1), sealed: legacy })).toBe(EIN);
      expect(await reader.decrypt({ ...slot(ORG_A, PE_1), sealed: bound })).toBe(EIN);
    }
  });

  it("opens an old ring value after the key ring rotated, by the DEK version it names", async () => {
    const ring = keyRing();
    const cipher = cipherFor(ring, "ring");
    const before = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    ring.rotate();
    const after = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    expect(before.startsWith("v1:")).toBe(true);
    expect(after.startsWith("v2:")).toBe(true);
    expect(await cipher.decrypt({ ...slot(ORG_A, PE_1), sealed: before })).toBe(EIN);
    expect(await cipher.decrypt({ ...slot(ORG_A, PE_1), sealed: after })).toBe(EIN);
  });

  it("refuses a ring value moved to another organisation or another provider entity (ONE key for all: only the context can refuse)", async () => {
    const ring = keyRing();
    const cipher = cipherFor(ring, "ring");
    const sealed = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    await expect(cipher.decrypt({ ...slot(ORG_B, PE_1), sealed })).rejects.toThrow();
    await expect(cipher.decrypt({ ...slot(ORG_A, PE_2), sealed })).rejects.toThrow();
  });

  it("treats the organisation and row ids case-insensitively", async () => {
    const cipher = cipherFor(keyRing(), "ring");
    const sealed = await cipher.encrypt({
      ...slot(ORG_A.toUpperCase(), PE_1.toUpperCase()),
      plaintext: EIN,
    });
    expect(await cipher.decrypt({ ...slot(ORG_A, PE_1), sealed })).toBe(EIN);
  });

  it("refuses a ring value relabelled under another DEK version (same key bytes: only the authenticated label can refuse)", async () => {
    const ring = keyRing();
    const cipher = cipherFor(ring, "ring");
    const sealed = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    ring.versions.set("v2", ring.versions.get("v1") as Buffer);
    const relabelled = `v2:${sealed.slice(sealed.indexOf(":") + 1)}`;
    await expect(cipher.decrypt({ ...slot(ORG_A, PE_1), sealed: relabelled })).rejects.toThrow();
  });

  it("refuses a tampered, truncated, foreign-version or malformed value, never returning a guess", async () => {
    const cipher = cipherFor(keyRing(), "ring");
    const sealed = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    const body = Buffer.from(sealed.slice(3), "base64");
    const flipped = Buffer.from(body);
    flipped[20] = (flipped[20] ?? 0) ^ 0xff;
    const asLegacyByte = Buffer.from(body);
    asLegacyByte[0] = 2;
    for (const bad of [
      `v1:${flipped.toString("base64")}`,
      `v1:${body.subarray(0, 20).toString("base64")}`,
      `v1:${asLegacyByte.toString("base64")}`,
      "v1:",
      "v1:not base64!",
      "v404:abc",
      ":abc",
      "garbage",
      "",
    ]) {
      await expect(cipher.decrypt({ ...slot(ORG_A, PE_1), sealed: bad })).rejects.toThrow();
    }
  });

  it("a DEK that is not 32 bytes on read is refused", async () => {
    const ring = keyRing();
    const cipher = cipherFor(ring, "ring");
    const sealed = await cipher.encrypt({ ...slot(ORG_A, PE_1), plaintext: EIN });
    ring.versions.set("v1", randomBytes(16));
    await expect(cipher.decrypt({ ...slot(ORG_A, PE_1), sealed })).rejects.toThrow(/32 bytes/);
  });

  it("still refuses a malformed legacy value exactly as before", async () => {
    const cipher = cipherFor(keyRing(), "ring");
    await expect(
      cipher.decrypt({ ...slot(ORG_A, PE_1), sealed: "not-an-envelope" }),
    ).rejects.toThrow(/malformed/);
  });
});
