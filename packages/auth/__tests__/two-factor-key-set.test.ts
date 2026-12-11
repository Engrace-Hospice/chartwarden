// packages/auth/__tests__/two-factor-key-set.test.ts — the 2FA active-key-plus-retired-list configuration (ADR-0034 §3).
// Pure parsing; every key here is synthetic fixed bytes. The cases mirror tenant-kek.test.ts's configuration block, plus the
// bare-key compatibility a host that changes nothing depends on.
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import {
  LEGACY_TWO_FACTOR_KEY_ID,
  TWO_FACTOR_ACTIVE_KEY_ENV,
  TWO_FACTOR_RETIRED_KEYS_ENV,
  TWO_FACTOR_SEAL_SCHEME_ENV,
  TwoFactorKeyError,
  assertTwoFactorBootEnv,
  loadTwoFactorKeySet,
  twoFactorKeySetOfKey,
  twoFactorSealSchemeFromEnv,
} from "../src/identity/two-factor-key-set";

const KEY_A = Buffer.alloc(32, 0xa1).toString("base64");
const KEY_B = Buffer.alloc(32, 0xb2).toString("base64");
const KEY_C = Buffer.alloc(32, 0xc3).toString("base64");

describe("loadTwoFactorKeySet — the active key", () => {
  it("loads the bare key every host runs today under the legacy id", () => {
    const set = loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: KEY_A });
    expect(set.active.id).toBe(LEGACY_TWO_FACTOR_KEY_ID);
    expect(set.active.key.equals(Buffer.alloc(32, 0xa1))).toBe(true);
    expect(set.keys).toHaveLength(1);
  });

  it("loads an id-prefixed active key under that id", () => {
    const set = loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2026-12:${KEY_B}` });
    expect(set.active.id).toBe("k2026-12");
    expect(set.keyById("k2026-12")?.equals(Buffer.alloc(32, 0xb2))).toBe(true);
  });

  it("refuses an absent active key (fail-closed)", () => {
    expect(() => loadTwoFactorKeySet({})).toThrow(/is required/);
    expect(() => loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: "   " })).toThrow(
      /is required/,
    );
  });

  it("refuses a retired list with no active key", () => {
    expect(() => loadTwoFactorKeySet({ [TWO_FACTOR_RETIRED_KEYS_ENV]: `k1:${KEY_A}` })).toThrow(
      /is required/,
    );
  });

  it("refuses a key that does not decode to 32 bytes, bare or id-prefixed", () => {
    const short = Buffer.alloc(16, 1).toString("base64");
    expect(() => loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: short })).toThrow(
      /32 base64 bytes/,
    );
    expect(() => loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: `k1:${short}` })).toThrow(
      /32 base64 bytes/,
    );
  });

  it("refuses an illegal key id", () => {
    for (const id of ["has space", "-leading-dash", "a".repeat(65), "semi;colon"]) {
      expect(() => loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: `${id}:${KEY_A}` })).toThrow(
        TwoFactorKeyError,
      );
    }
    expect(() => loadTwoFactorKeySet({ [TWO_FACTOR_ACTIVE_KEY_ENV]: `:${KEY_A}` })).toThrow(
      TwoFactorKeyError,
    );
  });
});

describe("loadTwoFactorKeySet — the retired list", () => {
  it("lists the active key first and keeps the operator's order for the retired ones", () => {
    const set = loadTwoFactorKeySet({
      [TWO_FACTOR_ACTIVE_KEY_ENV]: `k3:${KEY_C}`,
      [TWO_FACTOR_RETIRED_KEYS_ENV]: `k2:${KEY_B}, legacy:${KEY_A}`,
    });
    expect(set.keys.map((entry) => entry.id)).toEqual(["k3", "k2", "legacy"]);
    expect(set.active.id).toBe("k3");
    expect(set.keyById("legacy")?.equals(Buffer.alloc(32, 0xa1))).toBe(true);
    expect(set.keyById("missing")).toBeUndefined();
  });

  it("tolerates blank entries (a trailing comma) but refuses a retired entry with no id", () => {
    expect(() =>
      loadTwoFactorKeySet({
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B}`,
        [TWO_FACTOR_RETIRED_KEYS_ENV]: `k1:${KEY_A},,`,
      }),
    ).not.toThrow();
    expect(() =>
      loadTwoFactorKeySet({
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B}`,
        [TWO_FACTOR_RETIRED_KEYS_ENV]: KEY_A,
      }),
    ).toThrow(/<keyId>:<base64 32-byte key>/);
  });

  it("refuses a duplicate retired id, and an id that collides with the active one", () => {
    expect(() =>
      loadTwoFactorKeySet({
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k3:${KEY_C}`,
        [TWO_FACTOR_RETIRED_KEYS_ENV]: `k1:${KEY_A},k1:${KEY_B}`,
      }),
    ).toThrow(/declared twice/);
    expect(() =>
      loadTwoFactorKeySet({
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k1:${KEY_C}`,
        [TWO_FACTOR_RETIRED_KEYS_ENV]: `k1:${KEY_A}`,
      }),
    ).toThrow(/declared twice/);
  });

  it("refuses a retired `legacy` id while the active key is the bare legacy-id key", () => {
    expect(() =>
      loadTwoFactorKeySet({
        [TWO_FACTOR_ACTIVE_KEY_ENV]: KEY_B,
        [TWO_FACTOR_RETIRED_KEYS_ENV]: `legacy:${KEY_A}`,
      }),
    ).toThrow(/declared twice/);
  });

  it("refuses the same key material listed under two ids (the active key pasted into the retired list)", () => {
    expect(() =>
      loadTwoFactorKeySet({
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B}`,
        [TWO_FACTOR_RETIRED_KEYS_ENV]: `k1:${KEY_B}`,
      }),
    ).toThrow(/same key as 'k2'/);
  });

  it("refuses a malformed or wrong-length retired entry", () => {
    for (const bad of [`k1:${Buffer.alloc(16, 2).toString("base64")}`, "k1:", "k1"]) {
      expect(() =>
        loadTwoFactorKeySet({
          [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B}`,
          [TWO_FACTOR_RETIRED_KEYS_ENV]: bad,
        }),
      ).toThrow(TwoFactorKeyError);
    }
  });

  it("never puts key material or an environment value in an error message", () => {
    const problems: string[] = [];
    const attempts: Record<string, string>[] = [
      { [TWO_FACTOR_ACTIVE_KEY_ENV]: `k1:${Buffer.alloc(16, 9).toString("base64")}` },
      { [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B}`, [TWO_FACTOR_RETIRED_KEYS_ENV]: `k1:${KEY_B}` },
      {
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B}`,
        [TWO_FACTOR_RETIRED_KEYS_ENV]: `bad id:${KEY_A}`,
      },
    ];
    for (const env of attempts) {
      try {
        loadTwoFactorKeySet(env);
      } catch (error) {
        problems.push((error as Error).message);
      }
    }
    expect(problems).toHaveLength(attempts.length);
    for (const message of problems) {
      for (const secret of [KEY_A, KEY_B, KEY_C, Buffer.alloc(16, 9).toString("base64")]) {
        expect(message).not.toContain(secret);
      }
    }
  });
});

describe("twoFactorKeySetOfKey", () => {
  it("wraps one 32-byte key under the legacy id and refuses any other length", () => {
    const set = twoFactorKeySetOfKey(Buffer.alloc(32, 7));
    expect(set.active.id).toBe(LEGACY_TWO_FACTOR_KEY_ID);
    expect(() => twoFactorKeySetOfKey(Buffer.alloc(31, 7))).toThrow(TwoFactorKeyError);
  });
});

describe("twoFactorSealSchemeFromEnv", () => {
  it("defaults to legacy when unset or blank, and accepts either value in any case", () => {
    expect(twoFactorSealSchemeFromEnv({})).toBe("legacy");
    expect(twoFactorSealSchemeFromEnv({ [TWO_FACTOR_SEAL_SCHEME_ENV]: "  " })).toBe("legacy");
    expect(twoFactorSealSchemeFromEnv({ [TWO_FACTOR_SEAL_SCHEME_ENV]: " Legacy " })).toBe("legacy");
    expect(twoFactorSealSchemeFromEnv({ [TWO_FACTOR_SEAL_SCHEME_ENV]: "RING" })).toBe("ring");
  });

  it("refuses a typo without echoing it", () => {
    let message = "";
    try {
      twoFactorSealSchemeFromEnv({ [TWO_FACTOR_SEAL_SCHEME_ENV]: "rign-SENTINEL" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/must be 'legacy' or 'ring'/);
    expect(message).not.toContain("SENTINEL");
  });
});

describe("assertTwoFactorBootEnv", () => {
  it("starts a boot that configures nothing (a dev boot that never touches 2FA)", () => {
    expect(assertTwoFactorBootEnv({})).toBe("legacy");
  });

  it("accepts a legacy single-key host unchanged", () => {
    expect(assertTwoFactorBootEnv({ [TWO_FACTOR_ACTIVE_KEY_ENV]: KEY_A })).toBe("legacy");
  });

  it("stops the boot on a malformed key set, a retired list without an active key, or a bad scheme", () => {
    expect(() =>
      assertTwoFactorBootEnv({
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k1:${Buffer.alloc(8).toString("base64")}`,
      }),
    ).toThrow(TwoFactorKeyError);
    expect(() => assertTwoFactorBootEnv({ [TWO_FACTOR_RETIRED_KEYS_ENV]: `k1:${KEY_A}` })).toThrow(
      /is required/,
    );
    expect(() => assertTwoFactorBootEnv({ [TWO_FACTOR_SEAL_SCHEME_ENV]: "rign" })).toThrow(
      /must be 'legacy' or 'ring'/,
    );
  });

  it("refuses the ring scheme without an active key", () => {
    expect(() => assertTwoFactorBootEnv({ [TWO_FACTOR_SEAL_SCHEME_ENV]: "ring" })).toThrow(
      /is required/,
    );
    expect(
      assertTwoFactorBootEnv({
        [TWO_FACTOR_SEAL_SCHEME_ENV]: "ring",
        [TWO_FACTOR_ACTIVE_KEY_ENV]: `k1:${KEY_A}`,
      }),
    ).toBe("ring");
  });
});
