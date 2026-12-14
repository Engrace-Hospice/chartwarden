// `claimmd_submission_evidence.billing_tin_ciphertext` and its notice twin (ADR-0117): `M23_CLAIMMD_EVIDENCE_SEAL_SCHEME` (legacy by default) picks the format
// NEW values are written in; a read dispatches on the stored text and understands both. Those tables refuse every UPDATE and DELETE, so a legacy row is
// never re-sealed and its reader stays. Legacy is the dotted `v1.<version>.<nonce>.<tag>.<ct>`; ring is `<dekVersion>:<base64 of the shared seal
// envelope>` under a per-column subkey of the tenant DEK, bound to the organisation, the evidence row, the provider entity, the attempt key, the record
// kind and the DEK version. Synthetic keys and a synthetic TIN only.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV,
  type ClaimMdEvidenceKeys,
  type ClaimMdEvidenceSealScheme,
  claimMdEvidenceSealSchemeFromEnv,
  createClaimMdEvidenceCipher,
} from "./cipher";

const ORG = "00000000-0000-4000-8000-000000000001";
const OTHER_ORG = "00000000-0000-4000-8000-0000000000f1";
const PROVIDER = "00000000-0000-4000-8000-000000000002";
const OTHER_PROVIDER = "00000000-0000-4000-8000-0000000000f2";
const EVIDENCE = "00000000-0000-4000-8000-000000000003";
const OTHER_EVIDENCE = "00000000-0000-4000-8000-0000000000f3";
const ATTEMPT = "attempt-synthetic";
const TIN = "123456789";

function ring() {
  const versions = new Map<string, Buffer>([["v1", randomBytes(32)]]);
  let current = "v1";
  const keys: ClaimMdEvidenceKeys = {
    async dekForOrg() {
      return { version: current, key: versions.get(current) as Buffer };
    },
    async dekForOrgVersion(_org, version) {
      const key = versions.get(version);
      if (!key) throw new Error("no such DEK version");
      return { version, key };
    },
  };
  return {
    versions,
    keys,
    rotate() {
      current = `v${versions.size + 1}`;
      versions.set(current, randomBytes(32));
    },
  };
}

const cipherFor = (r: ReturnType<typeof ring>, scheme?: ClaimMdEvidenceSealScheme) =>
  createClaimMdEvidenceCipher(r.keys, scheme ? { scheme } : undefined);
const slot = {
  evidenceId: EVIDENCE,
  organizationId: ORG,
  providerEntityId: PROVIDER,
  attemptKey: ATTEMPT,
};

describe("M23_CLAIMMD_EVIDENCE_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank, and reads ring ignoring case and padding", () => {
    expect(claimMdEvidenceSealSchemeFromEnv({})).toBe("legacy");
    expect(claimMdEvidenceSealSchemeFromEnv({ [CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV]: " " })).toBe(
      "legacy",
    );
    expect(claimMdEvidenceSealSchemeFromEnv({ [CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV]: "Legacy" })).toBe(
      "legacy",
    );
    expect(claimMdEvidenceSealSchemeFromEnv({ [CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV]: " RING " })).toBe(
      "ring",
    );
  });

  it("refuses a typo without echoing it", () => {
    const attempt = () =>
      claimMdEvidenceSealSchemeFromEnv({ [CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV]: "rign-xyz" });
    expect(attempt).toThrow(CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/rign-xyz/);
  });

  it("an unset environment writes legacy, and a typo in the process environment stops the constructor", async () => {
    const r = ring();
    const sealed = await createClaimMdEvidenceCipher(r.keys).seal({ ...slot, tin: TIN });
    expect(sealed.startsWith("v1.")).toBe(true);
    const before = process.env[CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV];
    process.env[CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV] = "rign";
    try {
      expect(() => createClaimMdEvidenceCipher(r.keys)).toThrow(CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV);
    } finally {
      if (before === undefined) delete process.env[CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV];
      else process.env[CLAIMMD_EVIDENCE_SEAL_SCHEME_ENV] = before;
    }
  });
});

describe("what is written", () => {
  it("writes the legacy v1. text when no scheme is named, and under scheme legacy", async () => {
    const r = ring();
    for (const cipher of [cipherFor(r), cipherFor(r, "legacy")]) {
      expect((await cipher.seal({ ...slot, tin: TIN })).startsWith("v1.")).toBe(true);
    }
  });

  it("writes `<dekVersion>:<base64>` only under scheme ring, never the plaintext, and inside the column's length CHECK", async () => {
    const sealed = await cipherFor(ring(), "ring").seal({ ...slot, tin: TIN });
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed).not.toContain(TIN);
    expect(Buffer.from(sealed.slice(3), "base64")[0]).toBe(0x80);
    expect(sealed.length).toBeGreaterThanOrEqual(32);
    expect(sealed.length).toBeLessThanOrEqual(2048);
  });

  it("refuses a DEK version label the ring format cannot carry, under ring only (legacy took any label)", async () => {
    const odd: ClaimMdEvidenceKeys = {
      dekForOrg: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
      dekForOrgVersion: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
    };
    await expect(
      createClaimMdEvidenceCipher(odd, { scheme: "ring" }).seal({ ...slot, tin: TIN }),
    ).rejects.toThrow(/version label/);
    expect(
      await createClaimMdEvidenceCipher(odd, { scheme: "legacy" }).seal({ ...slot, tin: TIN }),
    ).toMatch(/^v1\./);
  });

  it("refuses a DEK that is not 32 bytes on write, under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = createClaimMdEvidenceCipher(
        {
          dekForOrg: async () => ({ version: "v1", key: Buffer.alloc(16) }),
          dekForOrgVersion: async () => ({ version: "v1", key: Buffer.alloc(16) }),
        },
        { scheme },
      );
      await expect(cipher.seal({ ...slot, tin: TIN })).rejects.toThrow(/32 bytes/);
    }
  });
});

describe("what is read", () => {
  it("round-trips a claim and a notice TIN under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = cipherFor(ring(), scheme);
      for (const recordKind of [undefined, "claim", "notice"] as const) {
        const sealed = await cipher.seal({ ...slot, tin: TIN, recordKind });
        expect(await cipher.open({ ...slot, sealed, recordKind })).toBe(TIN);
      }
    }
  });

  it("each cipher opens the other's values, whatever its own scheme (legacy rows are never re-sealed)", async () => {
    const r = ring();
    const legacy = await cipherFor(r, "legacy").seal({ ...slot, tin: TIN });
    const bound = await cipherFor(r, "ring").seal({ ...slot, tin: TIN });
    for (const reader of [cipherFor(r, "legacy"), cipherFor(r, "ring")]) {
      expect(await reader.open({ ...slot, sealed: legacy })).toBe(TIN);
      expect(await reader.open({ ...slot, sealed: bound })).toBe(TIN);
    }
  });

  it("opens an old ring value after the key ring rotated, by the DEK version it names", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const before = await cipher.seal({ ...slot, tin: TIN });
    r.rotate();
    const after = await cipher.seal({ ...slot, tin: TIN });
    expect(before.startsWith("v1:")).toBe(true);
    expect(after.startsWith("v2:")).toBe(true);
    expect(await cipher.open({ ...slot, sealed: before })).toBe(TIN);
    expect(await cipher.open({ ...slot, sealed: after })).toBe(TIN);
  });

  it("refuses a ring value moved to another organisation, evidence row, provider entity, attempt or record kind (ONE key for all: only the context can refuse)", async () => {
    const cipher = cipherFor(ring(), "ring");
    const sealed = await cipher.seal({ ...slot, tin: TIN });
    const attempts = [
      cipher.open({ ...slot, organizationId: OTHER_ORG, sealed }),
      cipher.open({ ...slot, evidenceId: OTHER_EVIDENCE, sealed }),
      cipher.open({ ...slot, providerEntityId: OTHER_PROVIDER, sealed }),
      cipher.open({ ...slot, attemptKey: "attempt-other", sealed }),
      cipher.open({ ...slot, recordKind: "notice", sealed }),
    ];
    for (const attempt of attempts) await expect(attempt).rejects.toThrow();
  });

  it("refuses a ring value relabelled under another DEK version (same key bytes: only the authenticated label can refuse)", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const sealed = await cipher.seal({ ...slot, tin: TIN });
    r.versions.set("v2", r.versions.get("v1") as Buffer);
    const relabelled = `v2:${sealed.slice(sealed.indexOf(":") + 1)}`;
    await expect(cipher.open({ ...slot, sealed: relabelled })).rejects.toThrow();
  });

  it("refuses a tampered, truncated, foreign-version or malformed value, never returning a guess", async () => {
    const cipher = cipherFor(ring(), "ring");
    const sealed = await cipher.seal({ ...slot, tin: TIN });
    const body = Buffer.from(sealed.slice(3), "base64");
    const flipped = Buffer.from(body);
    flipped[20] = (flipped[20] ?? 0) ^ 0xff;
    for (const bad of [
      `v1:${flipped.toString("base64")}`,
      `v1:${body.subarray(0, 20).toString("base64")}`,
      "v1:",
      "v1:not base64!",
      "v404:abc",
      ":abc",
      "garbage",
      "",
    ]) {
      await expect(cipher.open({ ...slot, sealed: bad })).rejects.toThrow();
    }
  });

  it("a DEK that is not 32 bytes on read is refused", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const sealed = await cipher.seal({ ...slot, tin: TIN });
    r.versions.set("v1", randomBytes(16));
    await expect(cipher.open({ ...slot, sealed })).rejects.toThrow(/32 bytes/);
  });

  it("still refuses a malformed legacy value exactly as before", async () => {
    await expect(cipherFor(ring(), "ring").open({ ...slot, sealed: "v1.only" })).rejects.toThrow(
      /malformed/,
    );
  });
});
