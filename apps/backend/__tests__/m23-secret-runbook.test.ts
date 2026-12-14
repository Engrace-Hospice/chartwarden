// apps/backend/__tests__/m23-secret-runbook.test.ts — the operator's read-only SQL in the ops runbook (§8.3.3, "M23 secrets: operator
// steps") is the SQL the code runs, and the variables the steps name are the ones the code reads. A drift here means an operator
// verifies a move with a query that no longer matches the format, so it is held by a test, not by review.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BACKFILL_ESCROW_DRILL_ENV,
  SECRET_FORMAT_COUNT_FOR_ORG_SQL,
  SECRET_FORMAT_COUNT_SQL,
} from "../src/modules/23-billing-medicare/jobs/secret-backfill";
import { M23_SECRET_SEAL_SCHEME_ENV } from "../src/modules/23-billing-medicare/secret-ring";

const RUNBOOK = readFileSync(
  join(__dirname, "../../../docs/architecture/CHARTWARDEN_OPS_RUNBOOK_v0.1.md"),
  "utf8",
);
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

describe("M23 secrets runbook", () => {
  it("carries the exact counts SQL the backfill command runs", () => {
    expect(squash(RUNBOOK)).toContain(squash(SECRET_FORMAT_COUNT_SQL));
  });

  it("names the variables and the command the steps use", () => {
    expect(RUNBOOK).toContain(M23_SECRET_SEAL_SCHEME_ENV);
    expect(RUNBOOK).toContain(BACKFILL_ESCROW_DRILL_ENV);
    expect(RUNBOOK).toContain("bun run m23:secret-backfill");
    expect(RUNBOOK).toContain("M23 secrets: operator steps");
  });

  it("states the master-key rule and the older-release rule", () => {
    const section = RUNBOOK.slice(RUNBOOK.indexOf("M23 secrets: operator steps"));
    expect(section).toContain("M24_CREDENTIAL_ENCRYPTION_KEY");
    expect(section).toMatch(/older (release|build)/i);
  });

  it("keeps the per-tenant query the same text with one organization parameter", () => {
    expect(SECRET_FORMAT_COUNT_FOR_ORG_SQL).toContain("s.organization_id = $1");
    expect(SECRET_FORMAT_COUNT_FOR_ORG_SQL.replace("s.organization_id = $1 AND ", "")).toBe(
      SECRET_FORMAT_COUNT_SQL,
    );
  });

  it("groups to counts: it selects a format and a DEK version per kind, never a stored value", () => {
    const sqlText = squash(SECRET_FORMAT_COUNT_SQL);

    expect(sqlText).toMatch(/^SELECT s\.organization_id, s\.kind,/);
    expect(sqlText).toContain("count(*) AS cells");
    expect(sqlText).toContain("GROUP BY 1, 2, 3, 4");
  });
});
