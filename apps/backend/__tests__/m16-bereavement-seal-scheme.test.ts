// apps/backend/__tests__/m16-bereavement-seal-scheme.test.ts — M16's sealed `*_cipher` columns under the two seal schemes
// (ADR-0117): `legacy` (the default) writes the dotted `v1.<dekVersion>.<nonce>.<tag>.<ct>` blob, `ring` writes the shared ring
// value `<dekVersion>:<base64>` bound to organisation and column. Reads open both whatever the scheme. Keys and values synthetic.
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BEREAVEMENT_SEAL_SCHEME_ENV,
  BereavementCipherBlobError,
  type BereavementKeyProvider,
  bereavementSealSchemeFromEnv,
  createBereavementCipher,
} from "../src/modules/16-bereavement/bereavement-crypto";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const COLUMN = "bereaved_contact.phone" as const;
const OTHER_COLUMN = "bereaved_contact.email" as const;
const PLAINTEXT = "+1 555 010 0199";

const KEYS_BY_VERSION = new Map<string, Buffer>([
  ["7", Buffer.alloc(32, 0x07)],
  ["8", Buffer.alloc(32, 0x08)],
]);

function provider(current = "8", log: string[] = []): BereavementKeyProvider {
  return {
    dekForOrg: async () => ({ version: current, key: KEYS_BY_VERSION.get(current) as Buffer }),
    dekForOrgVersion: async (_org, version) => {
      log.push(version);
      const key = KEYS_BY_VERSION.get(version);
      if (!key) throw new Error("no such dek version");
      return { version, key };
    },
  };
}

const legacyCipher = (current = "8") => createBereavementCipher(provider(current));
const ringCipher = (current = "8") =>
  createBereavementCipher(provider(current), { scheme: "ring" });

/** A row written by the release before this change, built by hand (not by the code under test). */
function handWrittenLegacy(org: string, column: string, plaintext: string, version = "7"): string {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEYS_BY_VERSION.get(version) as Buffer, nonce);
  c.setAAD(Buffer.from(`m16:${column}:${org}`, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return [
    "v1",
    version,
    nonce.toString("base64url"),
    c.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

describe("M16 seal scheme setting", () => {
  it("defaults to legacy and reads ring from the environment", () => {
    expect(bereavementSealSchemeFromEnv({})).toBe("legacy");
    expect(bereavementSealSchemeFromEnv({ [BEREAVEMENT_SEAL_SCHEME_ENV]: "ring" })).toBe("ring");
  });

  it("names its variable M16_BEREAVEMENT_SEAL_SCHEME", () => {
    expect(BEREAVEMENT_SEAL_SCHEME_ENV).toBe("M16_BEREAVEMENT_SEAL_SCHEME");
  });

  it("refuses a typo in the environment by name, never echoing the value", () => {
    expect(() =>
      bereavementSealSchemeFromEnv({ [BEREAVEMENT_SEAL_SCHEME_ENV]: "rign-secret" }),
    ).toThrow("M16_BEREAVEMENT_SEAL_SCHEME must be 'legacy' or 'ring'");
  });

  it("refuses a typo handed to the constructor, never echoing the value", () => {
    expect(() => createBereavementCipher(provider(), { scheme: "rign-secret" as never })).toThrow(
      "M16_BEREAVEMENT_SEAL_SCHEME must be 'legacy' or 'ring'",
    );
  });
});

describe("M16 cipher write format", () => {
  it("writes the dotted v1 blob by default", async () => {
    const blob = await legacyCipher().encrypt(ORG, COLUMN, PLAINTEXT);
    expect(blob.startsWith("v1.8.")).toBe(true);
    expect(blob).not.toContain(":");
  });

  it("writes the ring value under the ring scheme, DEK version first, not a v1 blob", async () => {
    const blob = await ringCipher().encrypt(ORG, COLUMN, PLAINTEXT);
    expect(blob.startsWith("8:")).toBe(true);
    expect(blob.startsWith("v1.")).toBe(false);
    expect(blob).not.toContain(PLAINTEXT);
  });

  it("uses a fresh nonce for every ring seal", async () => {
    const cipher = ringCipher();
    expect(await cipher.encrypt(ORG, COLUMN, PLAINTEXT)).not.toBe(
      await cipher.encrypt(ORG, COLUMN, PLAINTEXT),
    );
  });

  it("refuses to seal under a DEK that is not 32 bytes, under either scheme", async () => {
    const short: BereavementKeyProvider = {
      dekForOrg: async () => ({ version: "8", key: Buffer.alloc(16) }),
    };
    await expect(createBereavementCipher(short).encrypt(ORG, COLUMN, PLAINTEXT)).rejects.toThrow(
      "tenant DEK must be 32 bytes",
    );
    await expect(
      createBereavementCipher(short, { scheme: "ring" }).encrypt(ORG, COLUMN, PLAINTEXT),
    ).rejects.toThrow("tenant DEK must be 32 bytes");
  });
});

describe("M16 cipher dual read", () => {
  it("opens a ring value through a cipher built with the legacy scheme", async () => {
    const blob = await ringCipher().encrypt(ORG, COLUMN, PLAINTEXT);
    expect(await legacyCipher().decrypt(ORG, COLUMN, blob)).toBe(PLAINTEXT);
  });

  it("opens a dotted value through a cipher built with the ring scheme", async () => {
    const blob = await legacyCipher().encrypt(ORG, COLUMN, PLAINTEXT);
    expect(await ringCipher().decrypt(ORG, COLUMN, blob)).toBe(PLAINTEXT);
  });

  it.each([
    ["legacy", legacyCipher],
    ["ring", ringCipher],
  ])("opens a hand-written v1 row under the %s scheme", async (_name, build) => {
    const blob = handWrittenLegacy(ORG, COLUMN, PLAINTEXT);
    expect(await build().decrypt(ORG, COLUMN, blob)).toBe(PLAINTEXT);
  });

  it("opens a ring value sealed under a rotated-out DEK version through dekForOrgVersion", async () => {
    const log: string[] = [];
    const old = createBereavementCipher(provider("7"), { scheme: "ring" });
    const blob = await old.encrypt(ORG, COLUMN, PLAINTEXT);
    const current = createBereavementCipher(provider("8", log), { scheme: "ring" });
    expect(await current.decrypt(ORG, COLUMN, blob)).toBe(PLAINTEXT);
    expect(log).toEqual(["7"]);
  });

  it("falls back to dekForOrg for a provider that cannot name a version, as the legacy reader does", async () => {
    const noVersion: BereavementKeyProvider = {
      dekForOrg: async () => ({ version: "7", key: KEYS_BY_VERSION.get("7") as Buffer }),
    };
    const cipher = createBereavementCipher(noVersion, { scheme: "ring" });
    const blob = await cipher.encrypt(ORG, COLUMN, PLAINTEXT);
    expect(await cipher.decrypt(ORG, COLUMN, blob)).toBe(PLAINTEXT);
  });
});

describe("M16 cipher refusals", () => {
  it("will not open a ring value in another organisation or another column", async () => {
    const cipher = ringCipher();
    const blob = await cipher.encrypt(ORG, COLUMN, PLAINTEXT);
    await expect(cipher.decrypt(OTHER_ORG, COLUMN, blob)).rejects.toThrow(
      BereavementCipherBlobError,
    );
    await expect(cipher.decrypt(ORG, OTHER_COLUMN, blob)).rejects.toThrow(
      BereavementCipherBlobError,
    );
  });

  it("will not open a dotted blob lifted into another organisation or column, as before", async () => {
    const cipher = ringCipher();
    const blob = await legacyCipher().encrypt(ORG, COLUMN, PLAINTEXT);
    await expect(cipher.decrypt(OTHER_ORG, COLUMN, blob)).rejects.toThrow(
      BereavementCipherBlobError,
    );
    await expect(cipher.decrypt(ORG, OTHER_COLUMN, blob)).rejects.toThrow(
      BereavementCipherBlobError,
    );
  });

  it("refuses a tampered ring value with one constant message", async () => {
    const cipher = ringCipher();
    const blob = await cipher.encrypt(ORG, COLUMN, PLAINTEXT);
    const flipped = `${blob.slice(0, -6)}${blob.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`;
    await expect(cipher.decrypt(ORG, COLUMN, flipped)).rejects.toThrow(
      "bereavement cipher blob failed to open",
    );
  });

  it("refuses a ring value relabelled to another DEK version", async () => {
    // Both versions hand back the SAME key bytes, so the only thing that differs after relabelling is the authenticated label.
    const sameKey = Buffer.alloc(32, 0x07);
    const cipher = createBereavementCipher(
      {
        dekForOrg: async () => ({ version: "7", key: sameKey }),
        dekForOrgVersion: async (_org, version) => ({ version, key: sameKey }),
      },
      { scheme: "ring" },
    );
    const blob = await cipher.encrypt(ORG, COLUMN, PLAINTEXT);
    expect(await cipher.decrypt(ORG, COLUMN, blob)).toBe(PLAINTEXT);
    const relabelled = `8${blob.slice(blob.indexOf(":"))}`;
    await expect(cipher.decrypt(ORG, COLUMN, relabelled)).rejects.toThrow(
      BereavementCipherBlobError,
    );
  });

  it("refuses a value that is neither format", async () => {
    await expect(ringCipher().decrypt(ORG, COLUMN, "plain")).rejects.toThrow(
      BereavementCipherBlobError,
    );
  });

  it("lets a key-provider outage on a ring open propagate untouched", async () => {
    const blob = await ringCipher().encrypt(ORG, COLUMN, PLAINTEXT);
    const down: BereavementKeyProvider = {
      dekForOrg: async () => {
        throw new Error("key service unavailable");
      },
      dekForOrgVersion: async () => {
        throw new Error("key service unavailable");
      },
    };
    await expect(
      createBereavementCipher(down, { scheme: "ring" }).decrypt(ORG, COLUMN, blob),
    ).rejects.toThrow("key service unavailable");
  });

  it("never puts plaintext or ids in a refusal", async () => {
    const cipher = ringCipher();
    const blob = await cipher.encrypt(ORG, COLUMN, PLAINTEXT);
    const err = await cipher.decrypt(OTHER_ORG, COLUMN, blob).catch((e: Error) => e);
    expect((err as Error).message).not.toContain(PLAINTEXT);
    expect((err as Error).message).not.toContain(OTHER_ORG);
  });
});
