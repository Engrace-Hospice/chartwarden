import { describe, expect, it } from "vitest";
import { type OverrideRow, toCsv } from "./override-audit-csv";

const row: OverrideRow = {
  claimId: "claim-1",
  claimControlNumber: "CCN-0001",
  ruleKey: "m23.rule.example",
  severity: "error",
  overrideRoleApplied: "billing_manager",
  overrideMembershipId: "membership-1",
  reason: "Documented by the compliance officer after the payer confirmed the date.",
  appliedAt: "2026-12-01T10:00:00Z",
};

describe("override audit CSV", () => {
  it("quotes every cell and doubles embedded quotes", () => {
    const [, line] = toCsv([{ ...row, reason: 'He said "ok"' }]).split("\r\n");
    expect(line).toContain('"He said ""ok"""');
    expect(line?.startsWith('"CCN-0001","m23.rule.example"')).toBe(true);
  });

  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\tcmd", "\rcmd"])(
    "neutralises a formula-leading reason %j",
    (reason) => {
      const csv = toCsv([{ ...row, reason }]);
      expect(csv).toContain(`,"'${reason}",`);
    },
  );

  it("neutralises a formula in any column, not only the reason", () => {
    const [, line] = toCsv([{ ...row, claimControlNumber: '=HYPERLINK("x")' }]).split("\r\n");
    expect(line?.startsWith(`"'=HYPERLINK(""x"")",`)).toBe(true);
  });

  it("does not prefix a formula character that is not the first character", () => {
    const [, line] = toCsv([{ ...row, reason: "a=b and c+d" }]).split("\r\n");
    expect(line).toContain(',"a=b and c+d",');
  });

  it("joins the header and each row with CRLF", () => {
    const lines = toCsv([row, { ...row, claimControlNumber: "CCN-0002" }]).split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]?.startsWith('"CCN-0002"')).toBe(true);
  });

  it("leaves an ordinary reason untouched", () => {
    const [, line] = toCsv([row]).split("\r\n");
    expect(line).toContain(`,"${row.reason}",`);
  });

  it("writes the header row first", () => {
    const [header] = toCsv([row]).split("\r\n");
    expect(header?.startsWith('"Claim control #","Rule key"')).toBe(true);
  });
});
