// apps/backend/__tests__/m24-credential-runbook.test.ts — the operator's read-only SQL in the ops runbook (§8.3.3, "M24 credentials:
// operator steps") is the SQL the code runs, and the variables the steps name are the ones the code reads. A drift here means an
// operator verifies a rotation with a query that no longer matches the format, so it is held by a test, not by review.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CREDENTIAL_SEAL_SCHEME_ENV } from "../src/modules/24-billing-medicaid/credential-cipher";
import {
  CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV,
  CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL,
  CREDENTIAL_FORMAT_COUNT_SQL,
} from "../src/modules/24-billing-medicaid/jobs/credential-backfill";

const RUNBOOK = readFileSync(
  join(__dirname, "../../../docs/architecture/CHARTWARDEN_OPS_RUNBOOK_v0.1.md"),
  "utf8",
);
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

describe("M24 credential runbook", () => {
  it("carries the exact counts SQL the backfill command runs", () => {
    expect(squash(RUNBOOK)).toContain(squash(CREDENTIAL_FORMAT_COUNT_SQL));
  });

  it("names the variables and the command the steps use", () => {
    expect(RUNBOOK).toContain(CREDENTIAL_SEAL_SCHEME_ENV);
    expect(RUNBOOK).toContain(CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV);
    expect(RUNBOOK).toContain("bun run m24:credential-backfill");
    expect(RUNBOOK).toContain("M24 credentials: operator steps");
  });

  it("keeps the per-tenant query the same text with one organization parameter", () => {
    expect(CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL).toContain("t.organization_id = $1");
    expect(CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL.replace("t.organization_id = $1 AND ", "")).toBe(
      CREDENTIAL_FORMAT_COUNT_SQL,
    );
  });

  it("groups to counts: it selects a format and a DEK version per column, never a stored value", () => {
    const sqlText = squash(CREDENTIAL_FORMAT_COUNT_SQL);

    expect(sqlText).toMatch(/^SELECT t\.organization_id, c\.col AS "column",/);
    expect(sqlText).toContain("count(*) AS cells");
    expect(sqlText).toContain("GROUP BY 1, 2, 3, 4");
  });
});
