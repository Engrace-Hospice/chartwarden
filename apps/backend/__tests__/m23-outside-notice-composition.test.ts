import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const rootSource = readFileSync(join(__dirname, "../src/index.ts"), "utf8");

describe("M23 outside-biller notice application composition", () => {
  it("binds the mounted notice services to the live tenant choice", () => {
    expect(rootSource).toMatch(/const m23BillsOutside\s*=\s*createM23BillsOutsidePort\(\);/);
    expect(rootSource).toMatch(
      /writeService:\s*buildM23ApplicationNoticeWriteService\(dbHandle\.db,\s*\{[\s\S]{0,1400}?billsOutside:\s*m23BillsOutside,/,
    );
    expect(rootSource).toMatch(
      /transferNoticeService:\s*buildM23ApplicationTransferNoticeService\(dbHandle\.db,\s*\{[\s\S]{0,700}?billsOutside:\s*m23BillsOutside,/,
    );
  });
});
