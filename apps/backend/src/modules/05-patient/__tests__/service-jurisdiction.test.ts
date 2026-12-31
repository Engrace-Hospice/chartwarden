import { describe, expect, it } from "vitest";
import { serviceJurisdictionSpansFromAddressHistory } from "../address-reader";

const period = { from: "2026-01-01", to: "2026-01-31" };

describe("M5 service jurisdiction projection", () => {
  it("returns only the state and inclusive service dates", () => {
    expect(
      serviceJurisdictionSpansFromAddressHistory(
        [
          {
            country: "US",
            state: "or",
            effectiveFrom: "2025-12-01",
            effectiveTo: null,
          },
        ],
        period.from,
        period.to,
      ),
    ).toEqual([{ jurisdiction: "OR", serviceFrom: period.from, serviceTo: period.to }]);
  });

  it("splits contiguous service dates when the primary residence changes state", () => {
    expect(
      serviceJurisdictionSpansFromAddressHistory(
        [
          {
            country: "US",
            state: "OR",
            effectiveFrom: "2025-01-01",
            effectiveTo: "2026-01-15",
          },
          {
            country: "US",
            state: "WA",
            effectiveFrom: "2026-01-16",
            effectiveTo: null,
          },
        ],
        period.from,
        period.to,
      ),
    ).toEqual([
      { jurisdiction: "OR", serviceFrom: "2026-01-01", serviceTo: "2026-01-15" },
      { jurisdiction: "WA", serviceFrom: "2026-01-16", serviceTo: "2026-01-31" },
    ]);
  });

  it.each([
    { rows: [{ country: "US", state: "OR", effectiveFrom: "2026-01-02", effectiveTo: null }] },
    {
      rows: [
        { country: "US", state: "OR", effectiveFrom: "2025-01-01", effectiveTo: "2026-01-20" },
        { country: "US", state: "WA", effectiveFrom: "2026-01-15", effectiveTo: null },
      ],
    },
    { rows: [{ country: "CA", state: null, effectiveFrom: "2025-01-01", effectiveTo: null }] },
    { rows: [{ country: "US", state: null, effectiveFrom: "2025-01-01", effectiveTo: null }] },
    { rows: [] },
  ])("fails closed for gaps, overlaps, and missing/non-US state evidence", ({ rows }) => {
    expect(serviceJurisdictionSpansFromAddressHistory(rows, period.from, period.to)).toBeNull();
  });

  it("refuses malformed or reversed service dates", () => {
    expect(serviceJurisdictionSpansFromAddressHistory([], "2026-02-30", "2026-03-01")).toBeNull();
    expect(serviceJurisdictionSpansFromAddressHistory([], period.to, period.from)).toBeNull();
  });
});
