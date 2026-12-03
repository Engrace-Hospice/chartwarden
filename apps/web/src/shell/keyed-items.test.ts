import { describe, expect, it } from "vitest";
import { keyedByText } from "./keyed-items";

describe("keyedByText", () => {
  it("keeps keys unique when the same text repeats", () => {
    const keyed = keyedByText(["a", "b", "a", "a"], (text) => text);

    expect(keyed.map((entry) => entry.key)).toEqual(["a#1", "b#1", "a#2", "a#3"]);
  });

  it("preserves item order and exposes the source index", () => {
    const keyed = keyedByText([{ id: "x" }, { id: "y" }], (entry) => entry.id);

    expect(keyed.map((entry) => [entry.item.id, entry.index])).toEqual([
      ["x", 0],
      ["y", 1],
    ]);
  });

  it("returns an empty list for no items", () => {
    expect(keyedByText([], () => "")).toEqual([]);
  });
});
