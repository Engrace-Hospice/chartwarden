import { describe, expect, it } from "vitest";
import { isClearinghouseNotChosenBillingBlock } from "../db/lib/seed-billing-hold";

describe("synthetic Billing seed holds", () => {
  it("classifies only the exact clearinghouse-not-chosen gate response as blocked", () => {
    expect(
      isClearinghouseNotChosenBillingBlock({
        error: {
          code: "CLAIMS_BILLING_ADDON_REQUIRED",
          details: [{ code: "clearinghouse_not_chosen" }],
        },
      }),
    ).toBe(true);
    expect(
      isClearinghouseNotChosenBillingBlock({
        error: {
          code: "CLAIMS_BILLING_ADDON_REQUIRED",
          details: [{ code: "vendor_baa_missing" }],
        },
      }),
    ).toBe(false);
    expect(
      isClearinghouseNotChosenBillingBlock({
        error: { code: "VALIDATION_FAILED", details: [{ code: "clearinghouse_not_chosen" }] },
      }),
    ).toBe(false);
  });
});
