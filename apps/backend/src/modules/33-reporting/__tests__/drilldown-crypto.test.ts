// GAP-056 - the drilldown audit's filter context is sealed under the per-tenant DEK instead of denying every emit.
import { randomBytes } from "node:crypto";
import { openRingValue, splitRingValue } from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import { createDrilldownFilterEncryption } from "../drilldown-crypto";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const ROW = "33333333-3333-4333-8333-333333333333";
const OTHER_ROW = "44444444-4444-4444-8444-444444444444";
const KEY = randomBytes(32);
const PURPOSE = "m33.report-drilldown-audit";
const COLUMN = "query_filters_cipher";
const errors = {
  keyUnavailable: () => new Error("unavailable"),
  unreadable: () => new Error("unreadable"),
};

function open(
  stored: string,
  slot: { organizationId?: string; rowId?: string; column?: string; key?: Buffer } = {},
): string {
  const ring = splitRingValue(stored);
  if (!ring) throw new Error("not a ring value");
  return openRingValue(
    ring,
    slot.key ?? KEY,
    {
      purpose: PURPOSE,
      column: slot.column ?? COLUMN,
      organizationId: slot.organizationId ?? ORG,
      rowId: slot.rowId ?? ROW,
    },
    errors,
  );
}

describe("createDrilldownFilterEncryption", () => {
  const port = createDrilldownFilterEncryption({
    dekForOrg: async () => ({ version: "7", key: KEY }),
  });
  const seal = (plaintext: string, organizationId = ORG, rowId = ROW) =>
    port.encryptFilters({ organizationId, rowId, plaintext });

  it("round-trips through the shared ring format and never contains the plaintext", async () => {
    const plaintext = JSON.stringify({ patientId: "p-1" });
    const stored = await seal(plaintext);
    expect(stored.startsWith("7:")).toBe(true);
    expect(stored).not.toContain("p-1");
    expect(open(stored)).toBe(plaintext);
  });

  it("opens only for the organization, row, column and DEK it was sealed for", async () => {
    const stored = await seal("x");
    expect(() => open(stored, { organizationId: OTHER_ORG })).toThrow();
    expect(() => open(stored, { rowId: OTHER_ROW })).toThrow();
    expect(() => open(stored, { column: "other_column" })).toThrow();
    expect(() => open(stored, { key: randomBytes(32) })).toThrow();
    expect(() => open(stored.replace(/^7:/, "8:"))).toThrow(); // relabelled DEK version
  });

  it("does not read as the old dotted format", () => {
    expect(splitRingValue("v1.7.bm9uY2U.dGFn.Y2lwaGVy")).toBeNull();
  });

  it("uses a fresh nonce per call", async () => {
    expect(await seal("x")).not.toBe(await seal("x"));
  });

  it("rejects (fail-closed) when the key provider fails or returns a short key", async () => {
    const broken = createDrilldownFilterEncryption({
      dekForOrg: async () => {
        throw new Error("kms down");
      },
    });
    await expect(
      broken.encryptFilters({ organizationId: ORG, rowId: ROW, plaintext: "x" }),
    ).rejects.toThrow();
    const short = createDrilldownFilterEncryption({
      dekForOrg: async () => ({ version: "1", key: Buffer.alloc(16) }),
    });
    await expect(
      short.encryptFilters({ organizationId: ORG, rowId: ROW, plaintext: "x" }),
    ).rejects.toThrow(/32 bytes/);
  });
});
