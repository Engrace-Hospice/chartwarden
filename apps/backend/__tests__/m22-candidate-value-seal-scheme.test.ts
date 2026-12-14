// apps/backend/__tests__/m22-candidate-value-seal-scheme.test.ts — `extraction_candidate.value_cipher` under the two seal schemes
// (ADR-0117): `legacy` (the default) writes the dotted `v1.<b64url dekVersion>.<nonce>.<tag>.<ct>` envelope, `ring` writes the shared
// ring value `<dekVersion>:<base64>` bound to organisation and column. Reads open both whatever the scheme. Keys and values synthetic.
import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CANDIDATE_VALUE_SEAL_SCHEME_ENV,
  type CandidateValueKeyProvider,
  candidateValueSealSchemeFromEnv,
  createCandidateValueCipher,
} from "../src/modules/22-documents/extraction/candidate-value-cipher";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PLAINTEXT = "Synthetic Patient, DOB 1901-01-01";

const KEYS_BY_VERSION = new Map<string, Buffer>([
  ["v1", Buffer.alloc(32, 0x01)],
  ["v2", Buffer.alloc(32, 0x02)],
]);

function provider(current = "v2", log: string[] = []): CandidateValueKeyProvider {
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

const legacyCipher = (current = "v2") => createCandidateValueCipher(provider(current));
const ringCipher = (current = "v2", log: string[] = []) =>
  createCandidateValueCipher(provider(current, log), { scheme: "ring" });

/** A row written by the release before this change, built by hand (not by the code under test). */
function handWrittenLegacy(org: string, plaintext: string, version = "v1"): string {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEYS_BY_VERSION.get(version) as Buffer, nonce);
  c.setAAD(Buffer.from(`m22:extraction_candidate:value_cipher:${org}`, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return [
    "v1",
    Buffer.from(version, "utf8").toString("base64url"),
    nonce.toString("base64url"),
    c.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

describe("M22 candidate value seal scheme setting", () => {
  it("names its variable M22_CANDIDATE_VALUE_SEAL_SCHEME", () => {
    expect(CANDIDATE_VALUE_SEAL_SCHEME_ENV).toBe("M22_CANDIDATE_VALUE_SEAL_SCHEME");
  });

  it("defaults to legacy and reads ring from the environment", () => {
    expect(candidateValueSealSchemeFromEnv({})).toBe("legacy");
    expect(candidateValueSealSchemeFromEnv({ [CANDIDATE_VALUE_SEAL_SCHEME_ENV]: "ring" })).toBe(
      "ring",
    );
  });

  it("refuses a typo in the environment by name, never echoing the value", () => {
    expect(() =>
      candidateValueSealSchemeFromEnv({ [CANDIDATE_VALUE_SEAL_SCHEME_ENV]: "rign-secret" }),
    ).toThrow("M22_CANDIDATE_VALUE_SEAL_SCHEME must be 'legacy' or 'ring'");
  });

  it("refuses a typo handed to the constructor, never echoing the value", () => {
    expect(() =>
      createCandidateValueCipher(provider(), { scheme: "rign-secret" as never }),
    ).toThrow("M22_CANDIDATE_VALUE_SEAL_SCHEME must be 'legacy' or 'ring'");
  });
});

describe("M22 candidate value write format", () => {
  it("writes the dotted v1 envelope by default", async () => {
    const sealed = await legacyCipher().encrypt(ORG, PLAINTEXT);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain(":");
  });

  it("writes the ring value under the ring scheme, DEK version first, not a v1 envelope", async () => {
    const sealed = await ringCipher().encrypt(ORG, PLAINTEXT);
    expect(sealed.startsWith("v2:")).toBe(true);
    expect(sealed.startsWith("v1.")).toBe(false);
    expect(sealed).not.toContain("Synthetic");
  });

  it("uses a fresh nonce for every ring seal", async () => {
    const cipher = ringCipher();
    expect(await cipher.encrypt(ORG, PLAINTEXT)).not.toBe(await cipher.encrypt(ORG, PLAINTEXT));
  });

  it("refuses to seal under a DEK that is not 32 bytes, under either scheme", async () => {
    const short: CandidateValueKeyProvider = {
      dekForOrg: async () => ({ version: "v2", key: Buffer.alloc(16) }),
      dekForOrgVersion: async () => ({ version: "v2", key: Buffer.alloc(16) }),
    };
    await expect(createCandidateValueCipher(short).encrypt(ORG, PLAINTEXT)).rejects.toThrow(
      "tenant DEK must be 32 bytes",
    );
    await expect(
      createCandidateValueCipher(short, { scheme: "ring" }).encrypt(ORG, PLAINTEXT),
    ).rejects.toThrow("tenant DEK must be 32 bytes");
  });
});

describe("M22 candidate value dual read", () => {
  it("opens a ring value through a cipher built with the legacy scheme", async () => {
    const sealed = await ringCipher().encrypt(ORG, PLAINTEXT);
    expect(await legacyCipher().decrypt(ORG, sealed)).toBe(PLAINTEXT);
  });

  it("opens a dotted value through a cipher built with the ring scheme", async () => {
    const sealed = await legacyCipher().encrypt(ORG, PLAINTEXT);
    expect(await ringCipher().decrypt(ORG, sealed)).toBe(PLAINTEXT);
  });

  it.each([
    ["legacy", legacyCipher],
    ["ring", ringCipher],
  ])("opens a hand-written v1 row under the %s scheme", async (_name, build) => {
    const sealed = handWrittenLegacy(ORG, PLAINTEXT);
    expect(await build().decrypt(ORG, sealed)).toBe(PLAINTEXT);
  });

  it("opens a ring value sealed under a rotated-out DEK version through dekForOrgVersion", async () => {
    const log: string[] = [];
    const sealed = await ringCipher("v1").encrypt(ORG, PLAINTEXT);
    expect(await ringCipher("v2", log).decrypt(ORG, sealed)).toBe(PLAINTEXT);
    expect(log).toEqual(["v1"]);
  });
});

describe("M22 candidate value refusals", () => {
  it("will not open a ring value in another organisation", async () => {
    const sealed = await ringCipher().encrypt(ORG, PLAINTEXT);
    await expect(ringCipher().decrypt(OTHER_ORG, sealed)).rejects.toThrow(
      "extraction_candidate value envelope failed to open",
    );
  });

  it("will not open a dotted envelope lifted into another organisation, as before", async () => {
    const sealed = await legacyCipher().encrypt(ORG, PLAINTEXT);
    await expect(ringCipher().decrypt(OTHER_ORG, sealed)).rejects.toThrow();
  });

  it("refuses a tampered ring value with one constant message", async () => {
    const sealed = await ringCipher().encrypt(ORG, PLAINTEXT);
    const flipped = `${sealed.slice(0, -6)}${sealed.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`;
    await expect(ringCipher().decrypt(ORG, flipped)).rejects.toThrow(
      "extraction_candidate value envelope failed to open",
    );
  });

  it("refuses a ring value relabelled to another DEK version", async () => {
    // Both versions hand back the SAME key bytes, so the only thing that differs after relabelling is the authenticated label.
    const sameKey = Buffer.alloc(32, 0x01);
    const cipher = createCandidateValueCipher(
      {
        dekForOrg: async () => ({ version: "v1", key: sameKey }),
        dekForOrgVersion: async (_org, version) => ({ version, key: sameKey }),
      },
      { scheme: "ring" },
    );
    const sealed = await cipher.encrypt(ORG, PLAINTEXT);
    expect(await cipher.decrypt(ORG, sealed)).toBe(PLAINTEXT);
    const relabelled = `v2${sealed.slice(sealed.indexOf(":"))}`;
    await expect(cipher.decrypt(ORG, relabelled)).rejects.toThrow(
      "extraction_candidate value envelope failed to open",
    );
  });

  it("refuses a value that is neither format", async () => {
    await expect(ringCipher().decrypt(ORG, "plain")).rejects.toThrow(
      "unrecognised extraction_candidate value envelope",
    );
  });

  it("never puts plaintext or ids in a refusal", async () => {
    const sealed = await ringCipher().encrypt(ORG, PLAINTEXT);
    const err = await ringCipher()
      .decrypt(OTHER_ORG, sealed)
      .catch((e: Error) => e);
    expect((err as Error).message).not.toContain("Synthetic");
    expect((err as Error).message).not.toContain(OTHER_ORG);
  });
});
