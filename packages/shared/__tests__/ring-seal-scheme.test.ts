// The per-module seal-scheme setting shared by the files that move off a hand-rolled cipher onto the ring value
// (ADR-0117): `legacy` is the default, `ring` is the new format, anything else refuses and never echoes the value.
import { describe, expect, it } from "vitest";
import { checkedRingSealScheme, ringSealSchemeFromEnv } from "../src/crypto/ring-seal-scheme";

const NAME = "M99_EXAMPLE_SEAL_SCHEME";

describe("ringSealSchemeFromEnv", () => {
  it.each([
    [undefined, "legacy"],
    ["", "legacy"],
    ["  ", "legacy"],
    ["legacy", "legacy"],
    [" LEGACY ", "legacy"],
    ["ring", "ring"],
    [" Ring ", "ring"],
  ])("reads %j as %s", (raw, expected) => {
    expect(ringSealSchemeFromEnv(NAME, { [NAME]: raw })).toBe(expected);
  });

  it("refuses a typo by naming the variable and never echoing the value", () => {
    let message = "";
    try {
      ringSealSchemeFromEnv(NAME, { [NAME]: "rign-secret" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(`${NAME} must be 'legacy' or 'ring'`);
  });

  it("does not read another variable", () => {
    expect(ringSealSchemeFromEnv(NAME, { OTHER: "ring" })).toBe("legacy");
  });
});

describe("checkedRingSealScheme", () => {
  it("defaults an absent scheme to legacy", () => {
    expect(checkedRingSealScheme(NAME, undefined)).toBe("legacy");
  });

  it("accepts the two schemes as they are", () => {
    expect(checkedRingSealScheme(NAME, "legacy")).toBe("legacy");
    expect(checkedRingSealScheme(NAME, "ring")).toBe("ring");
  });

  it("refuses anything else, including a differently cased value, without echoing it", () => {
    for (const bad of ["Ring", "bound", "", 1, null, {}]) {
      expect(() => checkedRingSealScheme(NAME, bad)).toThrow(`${NAME} must be 'legacy' or 'ring'`);
    }
  });
});
