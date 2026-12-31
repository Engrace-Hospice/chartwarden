import { randomBytes } from "node:crypto";
import { openRingValue, splitRingValue } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import { createConsentInternalNotesCipher } from "./consent-crypto";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const ROW = "33333333-3333-4333-8333-333333333333";
const OTHER_ROW = "44444444-4444-4444-8444-444444444444";
const errors = {
  keyUnavailable: () => new Error("unavailable"),
  unreadable: () => new Error("unreadable"),
};

function open(
  stored: string,
  key: Buffer,
  slot: { organizationId?: string; rowId?: string; column?: string } = {},
): string {
  const ring = splitRingValue(stored);
  if (!ring) throw new Error("not a ring value");
  return openRingValue(
    ring,
    key,
    {
      purpose: "m39.consent-record",
      column: slot.column ?? "internal_notes_cipher",
      organizationId: slot.organizationId ?? ORG,
      rowId: slot.rowId ?? ROW,
    },
    errors,
  );
}

describe("M39 tenant-DEK internal-note encryption", () => {
  const key = randomBytes(32);
  const cipher = createConsentInternalNotesCipher({
    async dekForOrg() {
      return { version: "v7", key };
    },
  });

  it("round-trips, is randomized, versioned and keeps no plaintext", async () => {
    const a = await cipher.encrypt(ORG, ROW, "private note");
    const b = await cipher.encrypt(ORG, ROW, "private note");
    expect(a).toMatch(/^v7:/);
    expect(a).not.toContain("private note");
    expect(a).not.toBe(b);
    expect(open(a, key)).toBe("private note");
  });

  it("opens only for the organization, row, column and DEK it was sealed for", async () => {
    const stored = await cipher.encrypt(ORG, ROW, "private note");
    expect(() => open(stored, key, { organizationId: OTHER_ORG })).toThrow();
    expect(() => open(stored, key, { rowId: OTHER_ROW })).toThrow();
    expect(() => open(stored, key, { column: "scope_descriptor" })).toThrow();
    expect(() => open(stored, randomBytes(32))).toThrow();
    expect(() => open(stored.replace(/^v7:/, "v8:"), key)).toThrow(); // relabelled DEK version
  });

  it("does not read as the old dotted format", () => {
    expect(splitRingValue("v1.v7.bm9uY2U.dGFn.Y2lwaGVy")).toBeNull();
  });

  it("refuses a non-256-bit tenant key", async () => {
    const short = createConsentInternalNotesCipher({
      async dekForOrg() {
        return { version: "v1", key: randomBytes(16) };
      },
    });
    await expect(short.encrypt(ORG, ROW, "note")).rejects.toThrow("32 bytes");
  });
});
