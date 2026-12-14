// packages/auth/__tests__/two-factor-ring-seal.test.ts — the 2FA ring envelope (ADR-0034 §3 + ADR-0117): the shared 0x80
// envelope under a per-field key, bound to purpose + USER + FIELD + key id, with a key id stored beside it and a legacy
// read path. Infra-free; every key is synthetic fixed bytes and every user id a placeholder uuid.
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { open as openLegacy, seal as sealLegacy } from "../src/identity/two-factor-crypto";
import {
  LEGACY_TWO_FACTOR_KEY_ID,
  TWO_FACTOR_ACTIVE_KEY_ENV,
  TWO_FACTOR_RETIRED_KEYS_ENV,
  type TwoFactorKeySet,
  loadTwoFactorKeySet,
} from "../src/identity/two-factor-key-set";
import {
  TwoFactorOpenError,
  classifyTwoFactorValue,
  isTwoFactorKeyUnavailable,
  openTwoFactorValue,
  resealTwoFactorValue,
  sealTwoFactorValue,
} from "../src/identity/two-factor-ring-seal";

const KEY_A = Buffer.alloc(32, 0xa1);
const KEY_B = Buffer.alloc(32, 0xb2);
const KEY_C = Buffer.alloc(32, 0xc3);
const USER = "11111111-1111-4111-8111-111111110001";
const OTHER_USER = "22222222-2222-4222-8222-222222220002";

/** key A active under the legacy id (the host that changes nothing) */
const SET_A: TwoFactorKeySet = loadTwoFactorKeySet({
  [TWO_FACTOR_ACTIVE_KEY_ENV]: KEY_A.toString("base64"),
});
/** key B active, A retired under the legacy id it always had */
const SET_B_RETIRING_A: TwoFactorKeySet = loadTwoFactorKeySet({
  [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
  [TWO_FACTOR_RETIRED_KEYS_ENV]: `legacy:${KEY_A.toString("base64")}`,
});
/** key B active, A removed */
const SET_B_ALONE: TwoFactorKeySet = loadTwoFactorKeySet({
  [TWO_FACTOR_ACTIVE_KEY_ENV]: `k2:${KEY_B.toString("base64")}`,
});

const ringSeal = (
  plaintext: string,
  keySet: TwoFactorKeySet,
  over: { userId?: string; field?: "secret" | "backup_codes" } = {},
): string =>
  sealTwoFactorValue(plaintext, {
    keySet,
    scheme: "ring",
    userId: over.userId ?? USER,
    field: over.field ?? "secret",
  });

const openRing = (
  stored: string,
  keySet: TwoFactorKeySet,
  over: { userId?: string; field?: "secret" | "backup_codes" } = {},
) =>
  openTwoFactorValue(stored, {
    keySet,
    userId: over.userId ?? USER,
    field: over.field ?? "secret",
  });

describe("ring envelope — round trip and shape", () => {
  it("round-trips a value and names the sealing key beside the envelope", () => {
    // Arrange
    const plaintext = "synthetic-totp-secret-envelope";

    // Act
    const stored = ringSeal(plaintext, SET_A);
    const opened = openRing(stored, SET_A);

    // Assert
    expect(opened).toMatchObject({ plaintext, format: "ring", keyId: LEGACY_TWO_FACTOR_KEY_ID });
    expect(stored.startsWith(`${LEGACY_TWO_FACTOR_KEY_ID}:`)).toBe(true);
    expect(classifyTwoFactorValue(stored)).toBe("ring");
  });

  it("carries the shared 0x80 envelope version byte after the key id", () => {
    const stored = ringSeal("v", SET_B_ALONE);
    const envelope = Buffer.from(stored.slice("k2:".length), "base64");
    expect(envelope[0]).toBe(0x80);
  });

  it("uses a fresh nonce per seal (same plaintext, different ciphertext, both open)", () => {
    const first = ringSeal("same", SET_A);
    const second = ringSeal("same", SET_A);
    expect(first).not.toBe(second);
    expect(openRing(first, SET_A).plaintext).toBe("same");
    expect(openRing(second, SET_A).plaintext).toBe("same");
  });

  it("round-trips an empty value and a multi-byte value", () => {
    expect(openRing(ringSeal("", SET_A), SET_A).plaintext).toBe("");
    expect(openRing(ringSeal("héllo ✓ 日本", SET_A), SET_A).plaintext).toBe("héllo ✓ 日本");
  });

  it("seals the two fields under different derived keys (the same text never gives the same key stream)", () => {
    // A secret-field envelope opened as the backup-codes field fails even with the right user and key.
    const stored = ringSeal("shared-text", SET_A, { field: "secret" });
    expect(() => openRing(stored, SET_A, { field: "backup_codes" })).toThrow(TwoFactorOpenError);
  });
});

describe("ring envelope — what it is bound to", () => {
  it("refuses a ciphertext copied to ANOTHER USER", () => {
    const stored = ringSeal("belongs-to-user-one", SET_A);
    expect(() => openRing(stored, SET_A, { userId: OTHER_USER })).toThrow(TwoFactorOpenError);
  });

  it("refuses a ciphertext copied to the OTHER FIELD", () => {
    const stored = ringSeal("backup-codes-blob", SET_A, { field: "backup_codes" });
    expect(() => openRing(stored, SET_A, { field: "secret" })).toThrow(TwoFactorOpenError);
  });

  it("refuses an altered envelope, whichever byte is flipped", () => {
    const stored = ringSeal("tamper-me-please", SET_A);
    const prefix = `${LEGACY_TWO_FACTOR_KEY_ID}:`;
    const bytes = Buffer.from(stored.slice(prefix.length), "base64");
    for (const index of [0, 1, 12, bytes.length - 1]) {
      const flipped = Buffer.from(bytes);
      flipped[index] = (flipped[index] ?? 0) ^ 0xff;
      expect(() => openRing(`${prefix}${flipped.toString("base64")}`, SET_A)).toThrow(
        TwoFactorOpenError,
      );
    }
  });

  it("refuses a row relabelled with another configured key id (the id is bound, and the key differs)", () => {
    const stored = ringSeal("sealed-under-k2", SET_B_RETIRING_A);
    const relabelled = stored.replace(/^k2:/, "legacy:");
    expect(() => openRing(relabelled, SET_B_RETIRING_A)).toThrow(TwoFactorOpenError);
  });

  it("refuses a row sealed under another key that merely shares the id", () => {
    const otherHost = loadTwoFactorKeySet({
      [TWO_FACTOR_ACTIVE_KEY_ENV]: `legacy:${KEY_C.toString("base64")}`,
    });
    const stored = ringSeal("other-host", otherHost);
    expect(() => openRing(stored, SET_A)).toThrow(TwoFactorOpenError);
  });
});

describe("ring envelope — an unknown key id", () => {
  it("fails closed with a refusal that names the id and nothing secret", () => {
    // Arrange: a row sealed under k2, read by a host that holds only A
    const stored = ringSeal("secret-material-SENTINEL", SET_B_ALONE);

    // Act
    let error: unknown;
    try {
      openRing(stored, SET_A);
    } catch (caught) {
      error = caught;
    }

    // Assert
    expect(error).toBeInstanceOf(TwoFactorOpenError);
    const refusal = error as TwoFactorOpenError;
    expect(refusal.reason).toBe("unknown_key");
    expect(refusal.keyId).toBe("k2");
    expect(refusal.message).toContain("k2");
    expect(refusal.message).toContain("TWO_FACTOR_ENCRYPTION_KEY_RETIRED");
    expect(refusal.message).not.toContain("SENTINEL");
    expect(refusal.message).not.toContain(stored);
    expect(refusal.message).not.toContain(KEY_A.toString("base64"));
  });

  it("is not mistaken for plaintext: a ring-shaped value with an unknown id never passes through as-is", () => {
    const stored = ringSeal("x", SET_B_ALONE);
    expect(classifyTwoFactorValue(stored)).toBe("ring");
    expect(() => openRing(stored, SET_A)).toThrow(TwoFactorOpenError);
  });

  it.each([
    ["a trailing space", (stored: string) => `${stored} `],
    ["a base64url character", (stored: string) => `${stored.slice(0, -3)}-_x`],
    ["an empty body", (stored: string) => `${stored.slice(0, stored.indexOf(":"))}:`],
    ["a non-base64 body", (stored: string) => `${stored.slice(0, stored.indexOf(":"))}:%%%`],
  ])("is refused, never passed through as plain, when it is damaged by %s", (_name, damage) => {
    const damaged = damage(ringSeal("x", SET_A));

    expect(classifyTwoFactorValue(damaged)).toBe("ring");
    expect(() => openRing(damaged, SET_A)).toThrow(TwoFactorOpenError);
  });
});

describe("legacy read path", () => {
  it("opens a row sealed by the CURRENT format (built through the legacy seal) with the active key", () => {
    const legacy = sealLegacy("legacy-secret-envelope", KEY_A);
    expect(classifyTwoFactorValue(legacy)).toBe("legacy");
    expect(openRing(legacy, SET_A)).toMatchObject({
      plaintext: "legacy-secret-envelope",
      format: "legacy",
      keyId: LEGACY_TWO_FACTOR_KEY_ID,
    });
  });

  it("opens a legacy row with a RETIRED key and says which key opened it", () => {
    const legacy = sealLegacy("sealed-before-rotation", KEY_A);
    expect(openRing(legacy, SET_B_RETIRING_A)).toMatchObject({
      plaintext: "sealed-before-rotation",
      format: "legacy",
      keyId: "legacy",
    });
  });

  it("refuses a legacy row sealed under a key this host no longer holds", () => {
    const legacy = sealLegacy("orphaned", KEY_A);
    let error: unknown;
    try {
      openRing(legacy, SET_B_ALONE);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(TwoFactorOpenError);
    expect((error as TwoFactorOpenError).reason).toBe("no_key_opens");
    expect(isTwoFactorKeyUnavailable(error)).toBe(true);
    expect((error as TwoFactorOpenError).message).toContain("TWO_FACTOR_ENCRYPTION_KEY_RETIRED");
    expect((error as TwoFactorOpenError).message).not.toContain("orphaned");
    expect((error as TwoFactorOpenError).message).not.toContain(legacy);
  });

  it("refuses an altered legacy row", () => {
    const bytes = Buffer.from(sealLegacy("legacy-tamper", KEY_A), "base64");
    bytes[14] = (bytes[14] ?? 0) ^ 0xff;
    expect(() => openRing(bytes.toString("base64"), SET_A)).toThrow(TwoFactorOpenError);
  });

  it("treats a value that is neither format as plain (a row from before ADR-0034 stays readable)", () => {
    expect(classifyTwoFactorValue("not-a-sealed-token")).toBe("plain");
    expect(classifyTwoFactorValue('["code-one","code-two"]')).toBe("plain");
  });
});

describe("the write scheme", () => {
  it("writes the LEGACY format by default (an old release can still read it with the active key)", () => {
    const stored = sealTwoFactorValue("legacy-write", {
      keySet: SET_A,
      scheme: "legacy",
      userId: USER,
      field: "secret",
    });
    expect(classifyTwoFactorValue(stored)).toBe("legacy");
    expect(openLegacy(stored, KEY_A)).toBe("legacy-write");
  });

  it("writes the legacy format under the ACTIVE key after a rotation", () => {
    const stored = sealTwoFactorValue("legacy-write", {
      keySet: SET_B_RETIRING_A,
      scheme: "legacy",
      userId: USER,
      field: "backup_codes",
    });
    expect(openLegacy(stored, KEY_B)).toBe("legacy-write");
  });
});

describe("resealTwoFactorValue", () => {
  const input = (keySet: TwoFactorKeySet, scheme: "legacy" | "ring") => ({
    keySet,
    scheme,
    userId: USER,
    field: "secret" as const,
  });

  it("rewrites a legacy row into the ring envelope under the active key, plaintext unchanged", () => {
    const legacy = sealLegacy("move-me", KEY_A);
    const result = resealTwoFactorValue(legacy, input(SET_A, "ring"));
    expect(result.changed).toBe(true);
    expect(classifyTwoFactorValue(result.stored)).toBe("ring");
    expect(openRing(result.stored, SET_A)).toMatchObject({ plaintext: "move-me", keyId: "legacy" });
  });

  it("rewrites a row sealed under a retired key into the active key", () => {
    const old = ringSeal("rotate-me", SET_A);
    const result = resealTwoFactorValue(old, input(SET_B_RETIRING_A, "ring"));
    expect(result.changed).toBe(true);
    expect(result.stored.startsWith("k2:")).toBe(true);
    expect(openRing(result.stored, SET_B_ALONE).plaintext).toBe("rotate-me");
  });

  it("is idempotent: a row already in the ring envelope under the active key is left byte for byte alone", () => {
    const current = ringSeal("already-current", SET_B_ALONE);
    const result = resealTwoFactorValue(current, input(SET_B_ALONE, "ring"));
    expect(result).toMatchObject({ changed: false, stored: current });
  });

  it("changes nothing while the scheme is legacy (the flag is off)", () => {
    const legacy = sealLegacy("flag-off", KEY_A);
    expect(resealTwoFactorValue(legacy, input(SET_A, "legacy"))).toMatchObject({
      changed: false,
      stored: legacy,
    });
  });

  it("leaves a plain value alone (nothing sealed to move)", () => {
    expect(resealTwoFactorValue("plain-text", input(SET_A, "ring"))).toMatchObject({
      changed: false,
      stored: "plain-text",
    });
  });
});

describe("rotation rehearsal (key A → key B → A removed)", () => {
  it("opens old rows through the rotation, re-seals them under B, then fails closed on any row left under A", () => {
    // Arrange: A is active; one user's rows were sealed in the legacy format, another's already in the ring format.
    const userOneSecret = sealLegacy("user-one-secret", KEY_A);
    const userTwoSecret = sealTwoFactorValue("user-two-secret", {
      keySet: SET_A,
      scheme: "ring",
      userId: OTHER_USER,
      field: "secret",
    });

    // Act 1: rotate. B is active, A is retired. Both old rows are still readable.
    const stillReadable = [
      openTwoFactorValue(userOneSecret, {
        keySet: SET_B_RETIRING_A,
        userId: USER,
        field: "secret",
      }),
      openTwoFactorValue(userTwoSecret, {
        keySet: SET_B_RETIRING_A,
        userId: OTHER_USER,
        field: "secret",
      }),
    ];
    expect(stillReadable.map((opened) => opened.plaintext)).toEqual([
      "user-one-secret",
      "user-two-secret",
    ]);

    // Act 2: user one verifies, so their row is re-sealed under B. User two has not verified yet.
    const resealedOne = resealTwoFactorValue(userOneSecret, {
      keySet: SET_B_RETIRING_A,
      scheme: "ring",
      userId: USER,
      field: "secret",
    });
    expect(resealedOne.stored.startsWith("k2:")).toBe(true);

    // Act 3: A is removed from the retired list.
    // Assert: the re-sealed row opens; the row still under A refuses, with a reason that carries no key material.
    expect(
      openTwoFactorValue(resealedOne.stored, { keySet: SET_B_ALONE, userId: USER, field: "secret" })
        .plaintext,
    ).toBe("user-one-secret");
    let refusal: unknown;
    try {
      openTwoFactorValue(userTwoSecret, {
        keySet: SET_B_ALONE,
        userId: OTHER_USER,
        field: "secret",
      });
    } catch (caught) {
      refusal = caught;
    }
    expect(refusal).toBeInstanceOf(TwoFactorOpenError);
    expect((refusal as TwoFactorOpenError).reason).toBe("unknown_key");
    expect((refusal as TwoFactorOpenError).message).not.toContain("user-two-secret");
  });
});
