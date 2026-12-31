// `claimmd_tenant_response_batch.payload_cipher` (ADR-0117): `M23_CLAIMMD_INBOX_SEAL_SCHEME` (legacy by default) picks the format NEW batches are written in; a read
// understands both. The batch table refuses every UPDATE and DELETE, so a legacy row is never re-sealed and its reader stays. Legacy is `nonce | tag | ct`
// with no version byte; ring is the shared seal envelope itself (`0x80 | nonce | ct | tag`) under a per-column subkey of the tenant DEK, bound to the
// organisation, the batch row, the account, the usage, the cursor and the DEK version (the `key_version` column carries the label). A legacy row has no
// marker, so a value starting with 0x80 is tried as ring first and, when it does not authenticate, as legacy (both are authenticated; neither opens the
// other's bytes). Synthetic keys and payloads only.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CLAIMMD_INBOX_SEAL_SCHEME_ENV,
  type ClaimMdInboxSealScheme,
  type TenantClaimMdInboxKeys,
  claimMdInboxSealSchemeFromEnv,
  createTenantClaimMdInboxCipher,
} from "./cipher";

const identity = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  accountId: "00000000-0000-4000-8000-000000000002",
  batchId: "00000000-0000-4000-8000-000000000003",
  usage: "test" as const,
  afterCursor: "123",
};
const BODY = '{"claim":[{"pcn":"synthetic"}]}';
const MAX_BYTES = 8 * 1024 * 1024;

function ring() {
  const versions = new Map<string, Buffer>([["dek-1", randomBytes(32)]]);
  let current = "dek-1";
  const keys: TenantClaimMdInboxKeys = {
    async dekForOrg() {
      return { version: current, key: versions.get(current) as Buffer };
    },
    async dekForOrgVersion(_org, version) {
      const key = versions.get(version);
      if (!key) throw new Error("key unavailable");
      return { version, key };
    },
  };
  return {
    versions,
    keys,
    rotate() {
      current = `dek-${versions.size + 1}`;
      versions.set(current, randomBytes(32));
    },
  };
}

const cipherFor = (r: ReturnType<typeof ring>, scheme?: ClaimMdInboxSealScheme) =>
  createTenantClaimMdInboxCipher(r.keys, scheme ? { scheme } : undefined);
const opened = (sealed: { ciphertext: Buffer; keyVersion: string }) => ({
  ...identity,
  ciphertext: sealed.ciphertext,
  keyVersion: sealed.keyVersion,
});

describe("M23_CLAIMMD_INBOX_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank, and reads ring ignoring case and padding", () => {
    expect(claimMdInboxSealSchemeFromEnv({})).toBe("legacy");
    expect(claimMdInboxSealSchemeFromEnv({ [CLAIMMD_INBOX_SEAL_SCHEME_ENV]: " " })).toBe("legacy");
    expect(claimMdInboxSealSchemeFromEnv({ [CLAIMMD_INBOX_SEAL_SCHEME_ENV]: "Legacy" })).toBe(
      "legacy",
    );
    expect(claimMdInboxSealSchemeFromEnv({ [CLAIMMD_INBOX_SEAL_SCHEME_ENV]: " RING " })).toBe(
      "ring",
    );
  });

  it("refuses a typo without echoing it", () => {
    const attempt = () =>
      claimMdInboxSealSchemeFromEnv({ [CLAIMMD_INBOX_SEAL_SCHEME_ENV]: "rign-xyz" });
    expect(attempt).toThrow(CLAIMMD_INBOX_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/rign-xyz/);
  });

  it("a typo in the process environment stops the constructor", () => {
    const before = process.env[CLAIMMD_INBOX_SEAL_SCHEME_ENV];
    process.env[CLAIMMD_INBOX_SEAL_SCHEME_ENV] = "rign";
    try {
      expect(() => createTenantClaimMdInboxCipher(ring().keys)).toThrow(
        CLAIMMD_INBOX_SEAL_SCHEME_ENV,
      );
    } finally {
      if (before === undefined) delete process.env[CLAIMMD_INBOX_SEAL_SCHEME_ENV];
      else process.env[CLAIMMD_INBOX_SEAL_SCHEME_ENV] = before;
    }
  });
});

describe("what is written", () => {
  it("writes the legacy layout when no scheme is named, and under scheme legacy (no version byte: 12-byte nonce first)", async () => {
    const r = ring();
    for (const cipher of [cipherFor(r), cipherFor(r, "legacy")]) {
      const sealed = await cipher.seal({ ...identity, plaintext: BODY });
      expect(sealed.keyVersion).toBe("dek-1");
      expect(sealed.ciphertext.byteLength).toBe(12 + 16 + Buffer.byteLength(BODY));
    }
  });

  it("writes the shared 0x80 envelope only under scheme ring, one byte longer, naming the DEK version, never the plaintext", async () => {
    const sealed = await cipherFor(ring(), "ring").seal({ ...identity, plaintext: BODY });
    expect(sealed.keyVersion).toBe("dek-1");
    expect(sealed.ciphertext[0]).toBe(0x80);
    expect(sealed.ciphertext.byteLength).toBe(1 + 12 + Buffer.byteLength(BODY) + 16);
    expect(sealed.ciphertext.toString("utf8")).not.toContain("synthetic");
  });

  it("keeps a maximum-size body inside the column's length CHECK (29 to 8388800 bytes), and an empty body too", async () => {
    const cipher = cipherFor(ring(), "ring");
    const biggest = await cipher.seal({ ...identity, plaintext: "x".repeat(MAX_BYTES) });
    expect(biggest.ciphertext.byteLength).toBeLessThanOrEqual(8388800);
    expect(await cipher.open(opened(biggest))).toBe("x".repeat(MAX_BYTES));
    const empty = await cipher.seal({ ...identity, plaintext: "" });
    expect(empty.ciphertext.byteLength).toBeGreaterThanOrEqual(29);
  });

  it("refuses a DEK version label the ring format cannot carry, under ring only (legacy took any label)", async () => {
    const odd: TenantClaimMdInboxKeys = {
      dekForOrg: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
      dekForOrgVersion: async () => ({ version: "2026-01-01 T00:00", key: randomBytes(32) }),
    };
    await expect(
      createTenantClaimMdInboxCipher(odd, { scheme: "ring" }).seal({
        ...identity,
        plaintext: BODY,
      }),
    ).rejects.toThrow(/version label/);
    const legacy = await createTenantClaimMdInboxCipher(odd, { scheme: "legacy" }).seal({
      ...identity,
      plaintext: BODY,
    });
    expect(legacy.keyVersion).toBe("2026-01-01 T00:00");
  });

  it("still refuses an over-size body and a DEK that is not 32 bytes, under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      await expect(
        cipherFor(ring(), scheme).seal({ ...identity, plaintext: "x".repeat(MAX_BYTES + 1) }),
      ).rejects.toThrow("CLAIMMD_RESPONSE_TOO_LARGE");
      const short = createTenantClaimMdInboxCipher(
        {
          dekForOrg: async () => ({ version: "dek-1", key: Buffer.alloc(16) }),
          dekForOrgVersion: async () => ({ version: "dek-1", key: Buffer.alloc(16) }),
        },
        { scheme },
      );
      await expect(short.seal({ ...identity, plaintext: BODY })).rejects.toThrow(
        "TENANT_DEK_INVALID",
      );
    }
  });
});

describe("what is read", () => {
  it("round-trips under both schemes", async () => {
    for (const scheme of ["legacy", "ring"] as const) {
      const cipher = cipherFor(ring(), scheme);
      const sealed = await cipher.seal({ ...identity, plaintext: BODY });
      expect(await cipher.open(opened(sealed))).toBe(BODY);
    }
  });

  it("each cipher opens the other's values, whatever its own scheme (legacy rows are never re-sealed)", async () => {
    const r = ring();
    const legacy = await cipherFor(r, "legacy").seal({ ...identity, plaintext: BODY });
    const bound = await cipherFor(r, "ring").seal({ ...identity, plaintext: BODY });
    for (const reader of [cipherFor(r, "legacy"), cipherFor(r, "ring")]) {
      expect(await reader.open(opened(legacy))).toBe(BODY);
      expect(await reader.open(opened(bound))).toBe(BODY);
    }
  });

  it("opens a legacy value whose random nonce happens to start with the 0x80 byte", async () => {
    const r = ring();
    const legacyCipher = cipherFor(r, "legacy");
    for (let attempt = 0; attempt < 20000; attempt += 1) {
      const sealed = await legacyCipher.seal({ ...identity, plaintext: BODY });
      if (sealed.ciphertext[0] !== 0x80) continue;
      expect(await cipherFor(r, "ring").open(opened(sealed))).toBe(BODY);
      return;
    }
    throw new Error("no legacy value with a 0x80 first byte in 20000 tries");
  });

  it("opens an old ring value after the key ring rotated, by the key_version it carries", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const before = await cipher.seal({ ...identity, plaintext: BODY });
    r.rotate();
    const after = await cipher.seal({ ...identity, plaintext: BODY });
    expect(before.keyVersion).toBe("dek-1");
    expect(after.keyVersion).toBe("dek-2");
    expect(await cipher.open(opened(before))).toBe(BODY);
    expect(await cipher.open(opened(after))).toBe(BODY);
  });

  it("fails closed when the archived key is unavailable", async () => {
    const r = ring();
    const sealed = await cipherFor(r, "ring").seal({ ...identity, plaintext: BODY });
    const missing = createTenantClaimMdInboxCipher(
      {
        dekForOrg: r.keys.dekForOrg,
        dekForOrgVersion: async () => {
          throw new Error("key unavailable");
        },
      },
      { scheme: "ring" },
    );
    await expect(missing.open(opened(sealed))).rejects.toThrow("key unavailable");
  });

  it("refuses a ring value moved to another organisation, account, batch, usage or cursor (ONE key for all: only the context can refuse)", async () => {
    const cipher = cipherFor(ring(), "ring");
    const sealed = await cipher.seal({ ...identity, plaintext: BODY });
    const attempts = [
      cipher.open({ ...opened(sealed), organizationId: "00000000-0000-4000-8000-000000000099" }),
      cipher.open({ ...opened(sealed), accountId: "00000000-0000-4000-8000-000000000099" }),
      cipher.open({ ...opened(sealed), batchId: "00000000-0000-4000-8000-000000000099" }),
      cipher.open({ ...opened(sealed), usage: "production" }),
      cipher.open({ ...opened(sealed), afterCursor: "124" }),
    ];
    for (const attempt of attempts) await expect(attempt).rejects.toThrow();
  });

  it("refuses a ring value relabelled under another key_version (same key bytes: only the authenticated label can refuse)", async () => {
    const r = ring();
    const cipher = cipherFor(r, "ring");
    const sealed = await cipher.seal({ ...identity, plaintext: BODY });
    r.versions.set("dek-9", r.versions.get("dek-1") as Buffer);
    await expect(cipher.open({ ...opened(sealed), keyVersion: "dek-9" })).rejects.toThrow();
  });

  it("gives one opaque error for a 0x80-prefixed value that neither format opens, whatever the scheme", async () => {
    const r = ring();
    const sealed = await cipherFor(r, "ring").seal({ ...identity, plaintext: BODY });
    const corrupt = Buffer.from(sealed.ciphertext);
    corrupt[corrupt.byteLength - 1] = (corrupt[corrupt.byteLength - 1] ?? 0) ^ 0xff;
    expect(corrupt[0]).toBe(0x80);
    for (const scheme of ["legacy", "ring"] as const) {
      await expect(
        cipherFor(r, scheme).open({ ...opened(sealed), ciphertext: corrupt }),
      ).rejects.toThrow("CLAIMMD_RESPONSE_CIPHER_INVALID");
    }
  });

  it("refuses a tampered, truncated or too-short value", async () => {
    const cipher = cipherFor(ring(), "ring");
    const sealed = await cipher.seal({ ...identity, plaintext: BODY });
    for (const index of [1, 14, sealed.ciphertext.byteLength - 1]) {
      const corrupt = Buffer.from(sealed.ciphertext);
      corrupt[index] = (corrupt[index] ?? 0) ^ 0xff;
      await expect(cipher.open({ ...opened(sealed), ciphertext: corrupt })).rejects.toThrow();
    }
    await expect(
      cipher.open({ ...opened(sealed), ciphertext: sealed.ciphertext.subarray(0, 40) }),
    ).rejects.toThrow();
    await expect(cipher.open({ ...opened(sealed), ciphertext: Buffer.alloc(28) })).rejects.toThrow(
      "CLAIMMD_RESPONSE_CIPHER_INVALID",
    );
  });
});
