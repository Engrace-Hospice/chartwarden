// The appeal packet's claim copy shows the HCPCS the claim was billed with: the line's own code, else its Q-code.
import { describe, expect, it } from "vitest";
import { toAppealClaimCopy } from "../src/modules/23-billing-medicare/cost-report-seams";

describe("toAppealClaimCopy", () => {
  it("prefers a line's HCPCS over its site Q-code", () => {
    const line = { lineNumber: 1, revenueCode: "0551", qCode: "Q5001" };
    const copy = toAppealClaimCopy(
      {} as never,
      [
        { ...line, hcpcsCode: "G0299" },
        { ...line, lineNumber: 2, hcpcsCode: null },
      ] as never,
    );

    expect(copy.lines.map((l) => l.hcpcsCode)).toEqual(["G0299", "Q5001"]);
  });
});
