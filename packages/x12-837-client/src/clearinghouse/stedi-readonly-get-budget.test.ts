import { describe, expect, it } from "vitest";
import { StediReadOnlyGetBudget } from "./stedi-readonly-get-budget";

describe("bounded read-only Stedi GET attempts", () => {
  it("reserves at most seven attempts and never restores an attempt after failure", () => {
    const budget = new StediReadOnlyGetBudget(7);
    expect(Array.from({ length: 7 }, () => budget.reserve())).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(budget.attempts).toBe(7);
    expect(() => budget.reserve()).toThrow("read-only GET request budget exhausted");
    expect(budget.attempts).toBe(7);
  });

  it("rejects invalid limits", () => {
    expect(() => new StediReadOnlyGetBudget(0)).toThrow(RangeError);
    expect(() => new StediReadOnlyGetBudget(1.5)).toThrow(RangeError);
  });
});
