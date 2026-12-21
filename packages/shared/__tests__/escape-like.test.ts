import { describe, expect, it } from "vitest";
import { escapeLike } from "../src/text/escape-like";

describe("escapeLike", () => {
  it("leaves ordinary text unchanged", () => {
    expect(escapeLike("Alice Example")).toBe("Alice Example");
    expect(escapeLike("")).toBe("");
  });

  it("prefixes each wildcard so it matches itself", () => {
    expect(escapeLike("%")).toBe("\\%");
    expect(escapeLike("_")).toBe("\\_");
    expect(escapeLike("50%_off")).toBe("50\\%\\_off");
  });

  it("escapes the escape character first so it cannot unescape a following wildcard", () => {
    expect(escapeLike("\\")).toBe("\\\\");
    expect(escapeLike("\\%")).toBe("\\\\\\%");
  });

  it("keeps a contains-pattern anchored on the escaped text only", () => {
    expect(`%${escapeLike("a_b")}%`).toBe("%a\\_b%");
  });
});
