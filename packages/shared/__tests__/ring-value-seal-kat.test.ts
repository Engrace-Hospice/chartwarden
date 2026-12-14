// Known-answer vectors for the stored ring value. Each stored string below was produced once by the code under test from the fixed,
// synthetic DEK, and is pinned here: a change of the HKDF salt (purpose) or info (column), of a context field NAME (organizationId,
// rowId, column, keyId), of the canonical AAD encoding, of the envelope layout or of the stored form makes it stop opening. The
// vectors are valid stored data; never regenerate one to make a failing run pass, treat the failure as a format break.
import { describe, expect, it } from "vitest";
import {
  type RingValueErrors,
  openRingValue,
  openRowlessRingValue,
  splitRingValue,
} from "../src/crypto/ring-value-seal";

const DEK = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const SPEC = {
  purpose: "kat.ring-value",
  column: "kat_table.kat_cipher",
  organizationId: "00000000-0000-4000-8000-0000000000a1",
};
const ROW_ID = "00000000-0000-4000-8000-0000000000c3";
const PLAINTEXT = "known answer plaintext";

const ROW_BOUND = "v7:gPOit+70MmuclqXcvdOv9V7sz5ySXaErmS9lNgsLWXSHwuthZEKfbSE/6N1LBsjoY+mB";
const ROW_LESS = "v7:gMNXnnSHntB/uBWlu6HIKWlZRKm0f9lvOddJDF10zC5CBCF84RVkR+GTw5oye6LZzsm7";
const ROW_BOUND_WITH_BINDING =
  "v7:gO0JG/KwZOecjA/fwVn1MuwjmI6UUNQybmkrPtTZdAekAO4jy+uONWrQs5/OLvrkou7h";

// Binding names that sort differently by byte order and by locale ("Zone" before "alpha" only by byte), and values that are
// non-ASCII, so the field order and the byte-count length prefixes are pinned too.
const ROW_BOUND_WITH_NON_ASCII_BINDINGS =
  "v7:gBYTSibNK3NctoOYumng+2GzKRb756PH7BSN3EQRKpEzJUbLWIRfSHmDK4MspMEBDecr";

const errors: RingValueErrors = {
  keyUnavailable: () => new Error("key"),
  unreadable: () => new Error("unreadable"),
};

function parts(stored: string) {
  const ring = splitRingValue(stored);
  if (!ring) throw new Error("not a ring value");
  return ring;
}

describe("ring value known answers (fixed DEK)", () => {
  it("opens the row-bound vector", () => {
    expect(openRingValue(parts(ROW_BOUND), DEK, { ...SPEC, rowId: ROW_ID }, errors)).toBe(
      PLAINTEXT,
    );
  });

  it("opens the row-less vector", () => {
    expect(openRowlessRingValue(parts(ROW_LESS), DEK, SPEC, errors)).toBe(PLAINTEXT);
  });

  it("opens the row-bound vector that carries a binding", () => {
    const spec = { ...SPEC, rowId: ROW_ID, bindings: { environment: "production" } };
    expect(openRingValue(parts(ROW_BOUND_WITH_BINDING), DEK, spec, errors)).toBe(PLAINTEXT);
  });

  it("opens the row-bound vector whose bindings are mixed-case names and non-ASCII values", () => {
    const spec = { ...SPEC, rowId: ROW_ID, bindings: { Zone: "Zürich-東京", alpha: "ß" } };
    expect(openRingValue(parts(ROW_BOUND_WITH_NON_ASCII_BINDINGS), DEK, spec, errors)).toBe(
      PLAINTEXT,
    );
  });

  it("names the DEK version before the colon and puts the 0x80 envelope version byte first", () => {
    for (const stored of [ROW_BOUND, ROW_LESS, ROW_BOUND_WITH_BINDING]) {
      const ring = parts(stored);
      expect(ring.keyId).toBe("v7");
      expect(ring.envelope[0]).toBe(0x80);
    }
  });

  it("does not open any vector as the other variant", () => {
    expect(() => openRowlessRingValue(parts(ROW_BOUND), DEK, SPEC, errors)).toThrow("unreadable");
    expect(() => openRingValue(parts(ROW_LESS), DEK, { ...SPEC, rowId: ROW_ID }, errors)).toThrow(
      "unreadable",
    );
  });

  // A legacy dotted value never contains a colon (the DEK version is `vN`, the rest is base64url), so no legal key id can precede
  // a first colon in one: `splitRingValue` reads it as "not ring" and the legacy reader opens it.
  it("reads no legacy dotted value as a ring value", () => {
    const base64url = "A-Za_z09".repeat(8);
    for (const version of ["v1", "v2", "v10", "v123"]) {
      expect(splitRingValue(`v1.${version}.${base64url}.${base64url}.${base64url}`)).toBeNull();
    }
    expect(splitRingValue("v1.v2.AAAA.BBBB.CCCC")).toBeNull();
  });

  it.each([
    ["purpose", { purpose: "kat.ring-value2" }],
    ["column", { column: "kat_table.kat_cipher2" }],
    ["organisation", { organizationId: "00000000-0000-4000-8000-0000000000a2" }],
  ])("does not open the row-less vector for another %s", (_name, change) => {
    expect(() =>
      openRowlessRingValue(parts(ROW_LESS), DEK, { ...SPEC, ...change }, errors),
    ).toThrow("unreadable");
  });
});
