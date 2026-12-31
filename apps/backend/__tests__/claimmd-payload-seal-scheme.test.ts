// The shared Claim.MD protected-payload cipher (ADR-0117): `CLAIMMD_PAYLOAD_SEAL_SCHEME` (legacy by default) picks the format NEW payloads are written in; a read
// dispatches on the prefix and understands both. Legacy is `v1.<keyId>.` then nonce, tag, ciphertext, sealed straight under the ring key; bound is
// `v2.<keyId>.` then the shared seal envelope (`0x80 | nonce | ct | tag`) under a per-purpose subkey of the ring key (HKDF-SHA256), bound to the purpose, the
// key id, the stream and the item. The key ring is the secret manager's, not a tenant DEK. Synthetic keys and payloads only.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV,
  type ClaimMdPayloadKeyRing,
  type ClaimMdPayloadSealScheme,
  claimMdPayloadSealSchemeFromEnv,
  createClaimMdProtectedPayloadCipher,
} from "../src/bootstrap/claimmd-payload-cipher";

const STREAM = "00000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000002:835";
const BODY = '{"era":"synthetic","amount":"12.34"}';
type Purpose = Parameters<typeof createClaimMdProtectedPayloadCipher>[1];

function ring(activeId = "k1"): ClaimMdPayloadKeyRing & { byId: Map<string, Buffer> } {
  return { activeId, byId: new Map([[activeId, randomBytes(32)]]) };
}
const cipherFor = (
  keys: ClaimMdPayloadKeyRing,
  scheme?: ClaimMdPayloadSealScheme,
  purpose: Purpose = "claimmd-era:v1",
  maxBytes?: number,
) => createClaimMdProtectedPayloadCipher(keys, purpose, maxBytes, scheme ? { scheme } : undefined);

describe("CLAIMMD_PAYLOAD_SEAL_SCHEME", () => {
  it("defaults to legacy when unset or blank, and reads bound ignoring case and padding", () => {
    expect(claimMdPayloadSealSchemeFromEnv({})).toBe("legacy");
    expect(claimMdPayloadSealSchemeFromEnv({ [CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV]: " " })).toBe(
      "legacy",
    );
    expect(claimMdPayloadSealSchemeFromEnv({ [CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV]: "Legacy" })).toBe(
      "legacy",
    );
    expect(claimMdPayloadSealSchemeFromEnv({ [CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV]: " BOUND " })).toBe(
      "bound",
    );
  });

  it("refuses a typo without echoing it", () => {
    const attempt = () =>
      claimMdPayloadSealSchemeFromEnv({ [CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV]: "bund-xyz" });
    expect(attempt).toThrow(CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV);
    expect(attempt).not.toThrow(/bund-xyz/);
  });

  it("an unset environment writes legacy, and a typo in the process environment stops the constructor", () => {
    const keys = ring();
    const sealed = createClaimMdProtectedPayloadCipher(keys, "claimmd-era:v1").seal(
      STREAM,
      ITEM,
      BODY,
    );
    expect(sealed.subarray(0, 3).toString()).toBe("v1.");
    const before = process.env[CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV];
    process.env[CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV] = "bund";
    try {
      expect(() => createClaimMdProtectedPayloadCipher(keys, "claimmd-era:v1")).toThrow(
        CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV,
      );
    } finally {
      if (before === undefined) delete process.env[CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV];
      else process.env[CLAIMMD_PAYLOAD_SEAL_SCHEME_ENV] = before;
    }
  });
});

describe("what is written", () => {
  it("writes the legacy v1. layout when no scheme is named, and under scheme legacy", () => {
    const keys = ring();
    for (const cipher of [cipherFor(keys), cipherFor(keys, "legacy")]) {
      const sealed = cipher.seal(STREAM, ITEM, BODY);
      expect(sealed.subarray(0, 6).toString()).toBe("v1.k1.");
      expect(sealed.byteLength).toBe(6 + 12 + 16 + Buffer.byteLength(BODY));
    }
  });

  it("writes `v2.<keyId>.` and the shared 0x80 envelope only under scheme bound, one byte longer, never the plaintext", () => {
    const sealed = cipherFor(ring(), "bound").seal(STREAM, ITEM, BODY);
    expect(sealed.subarray(0, 6).toString()).toBe("v2.k1.");
    expect(sealed[6]).toBe(0x80);
    expect(sealed.byteLength).toBe(6 + 1 + 12 + Buffer.byteLength(BODY) + 16);
    expect(sealed.toString("utf8")).not.toContain("synthetic");
  });

  it("uses a fresh nonce every time under bound", () => {
    const cipher = cipherFor(ring(), "bound");
    expect(cipher.seal(STREAM, ITEM, BODY).equals(cipher.seal(STREAM, ITEM, BODY))).toBe(false);
  });

  it("still refuses an over-size payload, under both schemes", () => {
    for (const scheme of ["legacy", "bound"] as const) {
      expect(() => cipherFor(ring(), scheme, "claimmd-era:v1", 8).seal(STREAM, ITEM, BODY)).toThrow(
        "exceeds configured size limit",
      );
    }
  });

  it("refuses a key ring that is unusable, under both schemes, and a key id with a dot under bound (the prefix could not be read back)", () => {
    for (const scheme of ["legacy", "bound"] as const) {
      expect(() =>
        cipherFor({ activeId: "k1", byId: new Map([["k1", randomBytes(16)]]) }, scheme),
      ).toThrow("key ring is unavailable");
      expect(() => cipherFor({ activeId: "k9", byId: new Map() }, scheme)).toThrow(
        "key ring is unavailable",
      );
    }
    expect(() => cipherFor(ring("k.1"), "bound")).toThrow("key ring is unavailable");
  });
});

describe("what is read", () => {
  it("round-trips under both schemes, for every purpose", () => {
    const purposes = [
      "claimmd-response:v1",
      "claimmd-era:v1",
      "claimmd-era-resolution:v1",
      "claimmd-era-stage:v1",
    ] as const;
    for (const scheme of ["legacy", "bound"] as const) {
      for (const purpose of purposes) {
        const cipher = cipherFor(ring(), scheme, purpose);
        expect(cipher.open(STREAM, ITEM, cipher.seal(STREAM, ITEM, BODY))).toBe(BODY);
      }
    }
  });

  it("each cipher opens the other's values, whatever its own scheme (rows are not rewritten)", () => {
    const keys = ring();
    const legacy = cipherFor(keys, "legacy").seal(STREAM, ITEM, BODY);
    const bound = cipherFor(keys, "bound").seal(STREAM, ITEM, BODY);
    for (const reader of [cipherFor(keys, "legacy"), cipherFor(keys, "bound")]) {
      expect(reader.open(STREAM, ITEM, legacy)).toBe(BODY);
      expect(reader.open(STREAM, ITEM, bound)).toBe(BODY);
    }
  });

  it("opens a value sealed under a retired key id after the active key moved on", () => {
    const keys = ring("k1");
    const old = cipherFor(keys, "bound").seal(STREAM, ITEM, BODY);
    keys.byId.set("k2", randomBytes(32));
    const fresh = cipherFor({ activeId: "k2", byId: keys.byId }, "bound");
    expect(fresh.seal(STREAM, ITEM, BODY).subarray(0, 6).toString()).toBe("v2.k2.");
    expect(fresh.open(STREAM, ITEM, old)).toBe(BODY);
  });

  it("refuses a bound value moved to another stream, item or purpose (ONE key for all: only the context can refuse)", () => {
    const keys = ring();
    const sealed = cipherFor(keys, "bound").seal(STREAM, ITEM, BODY);
    const other = "00000000-0000-4000-8000-0000000000f9";
    expect(() => cipherFor(keys, "bound").open(other, ITEM, sealed)).toThrow(
      "authentication failed",
    );
    expect(() => cipherFor(keys, "bound").open(STREAM, `${other}:835`, sealed)).toThrow(
      "authentication failed",
    );
    expect(() =>
      cipherFor(keys, "bound", "claimmd-era-stage:v1").open(STREAM, ITEM, sealed),
    ).toThrow("authentication failed");
  });

  it("refuses a bound value relabelled under another key id (same key bytes: only the authenticated label can refuse)", () => {
    const keys = ring("k1");
    keys.byId.set("k2", keys.byId.get("k1") as Buffer);
    const sealed = cipherFor(keys, "bound").seal(STREAM, ITEM, BODY);
    const relabelled = Buffer.concat([Buffer.from("v2.k2."), sealed.subarray(6)]);
    expect(() => cipherFor(keys, "bound").open(STREAM, ITEM, relabelled)).toThrow(
      "authentication failed",
    );
  });

  it("refuses a tampered, truncated, foreign-prefix or unknown-key value", () => {
    const cipher = cipherFor(ring(), "bound");
    const sealed = cipher.seal(STREAM, ITEM, BODY);
    for (const index of [8, 14, sealed.byteLength - 1]) {
      const corrupt = Buffer.from(sealed);
      corrupt[index] = (corrupt[index] ?? 0) ^ 0xff;
      expect(() => cipher.open(STREAM, ITEM, corrupt)).toThrow("authentication failed");
    }
    expect(() => cipher.open(STREAM, ITEM, sealed.subarray(0, 20))).toThrow();
    const swap = (prefix: string) => Buffer.concat([Buffer.from(prefix), sealed.subarray(6)]);
    expect(() => cipher.open(STREAM, ITEM, swap("v2.nokey."))).toThrow("key is unavailable");
    expect(() => cipher.open(STREAM, ITEM, swap("v3.k1."))).toThrow("ciphertext is invalid");
    expect(() => cipher.open(STREAM, ITEM, Buffer.alloc(0))).toThrow("ciphertext is invalid");
    expect(() =>
      cipher.open(STREAM, ITEM, Buffer.concat([Buffer.from("v2.k1."), Buffer.alloc(28)])),
    ).toThrow();
  });

  it("opens a value only with the bytes of the key it names", () => {
    const sealed = cipherFor(ring("k1"), "bound").seal(STREAM, ITEM, BODY);
    const wrongBytes = { activeId: "k1", byId: new Map([["k1", randomBytes(32)]]) };
    expect(() => cipherFor(wrongBytes, "bound").open(STREAM, ITEM, sealed)).toThrow(
      "authentication failed",
    );
  });
});
