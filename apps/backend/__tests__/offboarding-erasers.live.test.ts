/**
 * The M30 quality, M33 reporting and M27 cost-report tenant-offboarding erasers as a real `chartwarden_destruction`
 * login (what DATABASE_DESTRUCTION_URL binds in production), on real Postgres. Their subject is an organization,
 * not a patient, so "everyone else" here is the other tenant and the platform-owned rows.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:offboarding:erasers:live
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { eraseTenantQuality } from "@chartwarden/quality";
import { eraseTenantReporting } from "@chartwarden/reporting";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createCostReportEraser,
  createDrizzleCostReportEraseStore,
} from "../src/modules/27-cost-report/erasers/cost-report-eraser";
import { createDrizzleQualityEraseStore } from "../src/modules/30-quality/erasers/quality-eraser";
import { createDrizzleReportingEraseStore } from "../src/modules/33-reporting/erasers/reporting-eraser";
import { LIVE_APP_ROLE_PASSWORD, dropLiveRoles, resetPublicSchema } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";

const words = (list: string): string[] => list.trim().split(/\s+/);

// Parents before children: seeding follows this order, and every child names its parent.
const QUALITY_DELETED = words(`measure_recompute_queue quality_measure_value cahps_vendor_binding
  cahps_export_job cahps_decedent_sample`);
const QUALITY_KEPT = words(`incident_report mortality_review sra_cycle sra_finding sra_remediation
  qapi_program qapi_indicator qapi_project qapi_pip qapi_governance_minutes cop_compliance_status
  infection_surveillance_event infection_outbreak_case cahps_result_summary`);
const REPORTING_DELETED =
  words(`report_definition report_definition_version report_view report_share
  report_schedule report_schedule_run report_run dashboard_tile_cache`);
const REPORTING_KEPT = ["report_drilldown_audit"];
const COST_KEPT =
  words(`cost_report cost_report_worksheet cost_report_snapshot cost_report_validation
  cost_report_validation_result cost_report_validation_override trial_balance_import wage_data_import
  bad_debt_record statistic_data ecr_submission cost_report_compliance_window`);
const EVERY_TABLE = [
  ...QUALITY_DELETED,
  ...QUALITY_KEPT,
  ...REPORTING_DELETED,
  ...REPORTING_KEPT,
  "cost_center_mapping",
  "cost_report_validation_rule",
  ...COST_KEPT,
];

/** child table → foreign-key column → the parent it must point at, so a wrong delete order fails. */
const PARENTS: Record<string, Record<string, string>> = {
  cahps_export_job: { vendor_binding_id: "cahps_vendor_binding" },
  sra_finding: { sra_cycle_id: "sra_cycle" },
  sra_remediation: { sra_finding_id: "sra_finding" },
  qapi_indicator: { qapi_program_id: "qapi_program" },
  qapi_project: { qapi_program_id: "qapi_program" },
  qapi_pip: { qapi_program_id: "qapi_program" },
  qapi_governance_minutes: { qapi_program_id: "qapi_program" },
  report_definition_version: { definition_id: "report_definition" },
  report_view: { definition_version_id: "report_definition_version" },
  report_share: { report_view_id: "report_view" },
  report_schedule: { report_view_id: "report_view" },
  report_schedule_run: { schedule_id: "report_schedule" },
  cost_report_worksheet: { cost_report_id: "cost_report" },
  cost_report_snapshot: { cost_report_id: "cost_report" },
  cost_report_validation: { cost_report_id: "cost_report" },
  cost_report_validation_result: {
    validation_id: "cost_report_validation",
    rule_id: "cost_report_validation_rule",
  },
  cost_report_validation_override: { validation_result_id: "cost_report_validation_result" },
  trial_balance_import: { cost_report_id: "cost_report" },
  wage_data_import: { cost_report_id: "cost_report" },
  bad_debt_record: { cost_report_id: "cost_report" },
  statistic_data: { cost_report_id: "cost_report" },
  ecr_submission: { cost_report_id: "cost_report", snapshot_id: "cost_report_snapshot" },
  cost_report_compliance_window: { cost_report_id: "cost_report" },
};

interface Column {
  name: string;
  type: string;
  label: string | null;
  required: boolean;
}

function filler({ type, label }: Column): unknown {
  if (label !== null) return label;
  if (type === "uuid") return randomUUID();
  if (type === "jsonb") return "{}";
  if (type === "boolean") return false;
  if (type === "integer" || type === "bigint") return 1;
  if (type === "date") return "2026-01-01";
  if (type.startsWith("timestamp")) return "2026-01-01T00:00:00Z";
  if (type === "text" || type.startsWith("character")) return randomUUID().slice(0, 8);
  throw new Error(`no filler for column type ${type}`);
}

const sizes = (snap: Record<string, unknown[]>) =>
  Object.fromEntries(Object.entries(snap).map(([table, r]) => [table, r.length]));
const each = (tables: readonly string[], n: number) =>
  Object.fromEntries(tables.map((table) => [table, n]));

describe.skipIf(!DB_URL)("M27 / M30 / M33 offboarding erasers — LIVE, destruction role", () => {
  let admin: Client;
  let destruction: ReturnType<typeof createDbClient>;

  /** Insert one row, filling every other required column from the catalog; returns its id, if it has one. */
  async function insert(table: string, values: Record<string, unknown>): Promise<string> {
    const columns = await admin.query<Column>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
              (SELECT enumlabel FROM pg_enum WHERE enumtypid = a.atttypid ORDER BY enumsortorder LIMIT 1) AS label,
              a.attnotnull AND NOT a.atthasdef AS required
         FROM pg_attribute a
        WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
      [table],
    );
    const id = randomUUID();
    const row: Record<string, unknown> = {
      ...Object.fromEntries(columns.rows.filter((c) => c.required).map((c) => [c.name, filler(c)])),
      ...(columns.rows.some((c) => c.name === "id") ? { id } : {}),
      ...values,
    };
    const names = Object.keys(row);
    await admin.query(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(row),
    );
    return id;
  }

  /** One row in every table for `org`, plus a second validation rule that no result names. */
  async function seedOrg(org: string): Promise<void> {
    const rule = await insert("cost_report_validation_rule", { organization_id: org });
    const ids = new Map([["cost_report_validation_rule", rule]]);
    for (const table of EVERY_TABLE.filter((t) => t !== "cost_report_validation_rule")) {
      const links = Object.fromEntries(
        Object.entries(PARENTS[table] ?? {}).map(([column, parent]) => [column, ids.get(parent)]),
      );
      ids.set(table, await insert(table, { ...links, organization_id: org }));
    }
    await insert("cost_report_validation_rule", { organization_id: org });
  }

  /** Every row of `table` owned by `org` (null = platform rows), as the superuser sees it. */
  async function rows(table: string, org: string | null): Promise<unknown[]> {
    const result = await admin.query<{ j: unknown }>(
      `SELECT to_jsonb(t) AS j FROM ${table} t WHERE organization_id IS NOT DISTINCT FROM $1
        ORDER BY to_jsonb(t)::text`,
      [org],
    );
    return result.rows.map((r) => r.j);
  }

  async function snapshot(tables: readonly string[], org: string) {
    const out: Record<string, unknown[]> = {};
    for (const table of tables) out[table] = await rows(table, org);
    return out;
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetPublicSchema(admin);
    await dropLiveRoles(admin);
    for (const file of readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      await admin.query(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
    for (const [org, slug] of [
      [ORG_A, "offboard-a"],
      [ORG_B, "offboard-b"],
    ]) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
        [org, slug],
      );
    }
    // Replica mode skips FK and guard triggers, so no unrelated provider / patient graph is needed. CHECKs still apply.
    await admin.query("SET session_replication_role = replica");
    await seedOrg(ORG_A);
    await seedOrg(ORG_B);
    await insert("report_run", {});
    await insert("cost_report_validation_rule", {});
    await admin.query("SET session_replication_role = origin");

    await admin.query(
      `ALTER ROLE chartwarden_destruction LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`,
    );
    const url = new URL(DB_URL as string);
    url.username = "chartwarden_destruction";
    url.password = LIVE_APP_ROLE_PASSWORD;
    destruction = createDbClient({ connectionString: url.toString() });
  }, 600_000);

  afterAll(async () => {
    await destruction?.close();
    if (admin) await admin.end();
  });

  it("the fixture holds a row in every table for both tenants", async () => {
    const expected = { ...each(EVERY_TABLE, 1), cost_report_validation_rule: 2 };
    expect(sizes(await snapshot(EVERY_TABLE, ORG_A))).toEqual(expected);
    expect(sizes(await snapshot(EVERY_TABLE, ORG_B))).toEqual(expected);
  });

  it("an organization with no rows erases nothing", async () => {
    const before = [await snapshot(EVERY_TABLE, ORG_A), await snapshot(EVERY_TABLE, ORG_B)];
    const stranger = randomUUID();
    const { db } = destruction;

    const quality = await eraseTenantQuality(stranger, createDrizzleQualityEraseStore(db));
    const reporting = await eraseTenantReporting(stranger, createDrizzleReportingEraseStore(db));
    const cost = createCostReportEraser(createDrizzleCostReportEraseStore(db));

    expect(quality.erased).toBe(0);
    expect(reporting.erased).toBe(0);
    expect((await cost.erase({} as never, stranger)).erased).toBe(0);
    expect([await snapshot(EVERY_TABLE, ORG_A), await snapshot(EVERY_TABLE, ORG_B)]).toEqual(
      before,
    );
  });

  it("quality: deletes the operational tables, keeps the survey evidence, then erases nothing", async () => {
    const kept = await snapshot(QUALITY_KEPT, ORG_A);
    const other = await snapshot(EVERY_TABLE, ORG_B);
    const store = createDrizzleQualityEraseStore(destruction.db);

    const first = await eraseTenantQuality(ORG_A, store);

    const deleted = QUALITY_DELETED.filter((table) => table !== "cahps_export_job");
    expect(first.tableCounts).toMatchObject(each(deleted, 1));
    expect(first.erased).toBe(deleted.length);
    expect(first.complianceClassRefused).toBe(QUALITY_KEPT.length);
    expect(sizes(await snapshot(deleted, ORG_A))).toEqual(each(deleted, 0));
    expect(await snapshot(QUALITY_KEPT, ORG_A)).toEqual(kept);
    expect(await snapshot(EVERY_TABLE, ORG_B)).toEqual(other);
    expect((await eraseTenantQuality(ORG_A, store)).erased).toBe(0);
  });

  // KNOWN GAP: cahps_export_job (migration 0421) grants the destruction role DELETE but has no RLS policy for it, so
  // the delete matches nothing and the sealed export files survive offboarding. Make this a plain `it` with the fix.
  it.fails("quality: destroys the CAHPS export jobs too", async () => {
    expect(await rows("cahps_export_job", ORG_A)).toEqual([]);
  });

  it("reporting: deletes children before parents, keeps drilldown audit and platform runs", async () => {
    const kept = await snapshot(REPORTING_KEPT, ORG_A);
    const other = await snapshot(EVERY_TABLE, ORG_B);
    const platform = await rows("report_run", null);
    const store = createDrizzleReportingEraseStore(destruction.db);

    const first = await eraseTenantReporting(ORG_A, store);

    expect(first.tableCounts).toEqual({ ...each(REPORTING_DELETED, 1), report_drilldown_audit: 0 });
    expect(first.erased).toBe(REPORTING_DELETED.length);
    expect(first.complianceClassRefused).toBe(1);
    expect(sizes(await snapshot(REPORTING_DELETED, ORG_A))).toEqual(each(REPORTING_DELETED, 0));
    expect(await snapshot(REPORTING_KEPT, ORG_A)).toEqual(kept);
    expect(platform).toHaveLength(1);
    expect(await rows("report_run", null)).toEqual(platform);
    expect(await snapshot(EVERY_TABLE, ORG_B)).toEqual(other);
    expect((await eraseTenantReporting(ORG_A, store)).erased).toBe(0);
  });

  it("cost report: deletes mappings and unreferenced rules, keeps the evidence chain", async () => {
    const kept = await snapshot(COST_KEPT, ORG_A);
    const other = await snapshot(EVERY_TABLE, ORG_B);
    const platform = await rows("cost_report_validation_rule", null);
    const store = createDrizzleCostReportEraseStore(destruction.db);
    const eraser = createCostReportEraser(store);

    expect((await eraser.erase({} as never, ORG_A)).erased).toBe(2);

    expect(await rows("cost_center_mapping", ORG_A)).toEqual([]);
    const rules = (await rows("cost_report_validation_rule", ORG_A)) as { id: string }[];
    expect(rules).toHaveLength(1);
    expect(kept.cost_report_validation_result).toEqual([
      expect.objectContaining({ rule_id: rules[0]?.id }),
    ]);
    expect(await store.countComplianceEvidence(ORG_A)).toEqual({
      ...each(COST_KEPT, 1),
      cost_report_validation_rule_retained: 1,
    });
    await expect(store.deleteComplianceEvidence(ORG_A)).rejects.toThrow(
      "elevated_destruction_cert_not_bound",
    );
    expect(await snapshot(COST_KEPT, ORG_A)).toEqual(kept);
    expect(platform.length).toBeGreaterThan(0);
    expect(await rows("cost_report_validation_rule", null)).toEqual(platform);
    expect(await snapshot(EVERY_TABLE, ORG_B)).toEqual(other);
    expect((await eraser.erase({} as never, ORG_A)).erased).toBe(0);
  });
});
