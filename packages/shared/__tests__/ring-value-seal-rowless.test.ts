// The row-less ring value: the same envelope and key derivation as the row-bound ring value, bound to the organisation, the
// column, the purpose and the DEK version but to no row. Keys, ids and plaintext are synthetic.
import { describe, expect, it } from "vitest";
import {
  type RingValueErrors,
  openRingValue,
  openRowlessRingValue,
  sealRingValue,
  sealRowlessRingValue,
  splitRingValue,
} from "../src/crypto/ring-value-seal";
import { SealUsageError } from "../src/crypto/seal-context";

const DEK = { version: "v3", key: Buffer.alloc(32, 0x41) };
const SPEC = { purpose: "test.rowless", column: "tbl.col_cipher", organizationId: "org-a" };
const PLAINTEXT = "synthetic value";

const errors: RingValueErrors = {
  keyUnavailable: (action) => new Error(`key ${action}`),
  unreadable: () => new Error("unreadable"),
};

function opened(stored: string, spec = SPEC, key = DEK.key): string {
  const ring = splitRingValue(stored);
  if (!ring) throw new Error("not a ring value");
  return openRowlessRingValue(ring, key, spec, errors);
}

describe("row-less ring value", () => {
  it("round-trips and names the DEK version before the envelope", () => {
    const stored = sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors);
    expect(stored.startsWith("v3:")).toBe(true);
    expect(opened(stored)).toBe(PLAINTEXT);
  });

  it("uses a fresh nonce for every seal", () => {
    expect(sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors)).not.toBe(
      sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors),
    );
  });

  it.each([
    ["another organisation", { ...SPEC, organizationId: "org-b" }],
    ["another column", { ...SPEC, column: "tbl.other_cipher" }],
    ["another purpose", { ...SPEC, purpose: "test.other" }],
    ["another binding", { ...SPEC, bindings: { environment: "production" } }],
  ])("does not open for %s", (_name, other) => {
    const stored = sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors);
    expect(() => opened(stored, other)).toThrow("unreadable");
  });

  it("does not open under another key", () => {
    const stored = sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors);
    expect(() => opened(stored, SPEC, Buffer.alloc(32, 0x42))).toThrow("unreadable");
  });

  it("does not open when relabelled to another DEK version", () => {
    const stored = sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors);
    expect(() => opened(`v4${stored.slice(stored.indexOf(":"))}`)).toThrow("unreadable");
  });

  it("is not interchangeable with a row-bound value", () => {
    const rowBound = sealRingValue(PLAINTEXT, DEK, { ...SPEC, rowId: "row-1" }, errors);
    expect(() => opened(rowBound)).toThrow("unreadable");
    const rowless = sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors);
    const ring = splitRingValue(rowless);
    if (!ring) throw new Error("not a ring value");
    expect(() => openRingValue(ring, DEK.key, { ...SPEC, rowId: "row-1" }, errors)).toThrow(
      "unreadable",
    );
  });

  it("ignores a row id smuggled into the spec", () => {
    const smuggled = { ...SPEC, rowId: "row-1" } as typeof SPEC;
    const stored = sealRowlessRingValue(PLAINTEXT, DEK, smuggled, errors);
    expect(opened(stored)).toBe(PLAINTEXT);
  });

  it("refuses a DEK that is not 32 bytes and a version the format cannot store", () => {
    expect(() =>
      sealRowlessRingValue(PLAINTEXT, { version: "v1", key: Buffer.alloc(16) }, SPEC, errors),
    ).toThrow("key seal");
    expect(() =>
      sealRowlessRingValue(PLAINTEXT, { version: "a:b", key: DEK.key }, SPEC, errors),
    ).toThrow("key seal");
    const stored = sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors);
    expect(() => opened(stored, SPEC, Buffer.alloc(16))).toThrow("key open");
  });

  it("refuses an empty organisation or column as a usage error", () => {
    expect(() =>
      sealRowlessRingValue(PLAINTEXT, DEK, { ...SPEC, organizationId: "" }, errors),
    ).toThrow(SealUsageError);
    expect(() => sealRowlessRingValue(PLAINTEXT, DEK, { ...SPEC, column: "" }, errors)).toThrow(
      SealUsageError,
    );
  });

  it("leaves the row-bound variant refusing a missing row id", () => {
    expect(() => sealRingValue(PLAINTEXT, DEK, { ...SPEC, rowId: "" }, errors)).toThrow(
      SealUsageError,
    );
  });

  it("refuses a row-bound spec whose rowId key is absent, instead of sealing or opening it row-less", () => {
    const withoutRow = { ...SPEC } as unknown as Parameters<typeof sealRingValue>[2];
    expect(() => sealRingValue(PLAINTEXT, DEK, withoutRow, errors)).toThrow(SealUsageError);
    const ring = splitRingValue(sealRowlessRingValue(PLAINTEXT, DEK, SPEC, errors));
    if (!ring) throw new Error("not a ring value");
    expect(() => openRingValue(ring, DEK.key, withoutRow, errors)).toThrow(SealUsageError);
  });

  it.each(["rowId", "organizationId", "column", "keyId"])(
    "refuses a binding named %s in either variant (it would shadow or forge a context field)",
    (name) => {
      const bindings = { [name]: "forged" };
      expect(() => sealRowlessRingValue(PLAINTEXT, DEK, { ...SPEC, bindings }, errors)).toThrow(
        SealUsageError,
      );
      expect(() =>
        sealRingValue(PLAINTEXT, DEK, { ...SPEC, rowId: "row-1", bindings }, errors),
      ).toThrow(SealUsageError);
    },
  );
});
