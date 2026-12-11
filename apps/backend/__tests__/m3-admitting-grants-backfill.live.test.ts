/**
 * Migration 1598 (admitting-clinician default-grant backfill) reaches only `system_locked` tenant roles, LIVE Postgres.
 *
 * 1598 re-applies the admitting grants (`admission.create`, `admission.read`, `billing.eligibility.read`) to roles
 * that already exist, because the M34 template materializer only ever writes grants onto roles it creates. The roles
 * that carry those grants as TEMPLATE defaults are the two `system_locked` ones, `medical_director` and
 * `director_of_nursing`. Every other key in the list (`rn`, `lpn`, `physician`, ...) is a tenant-created role: migration
 * 0379 granted those that existed when it ran, and a tenant may remove a key from a role it owns
 * (admitting-clinician-grants.ts, "NOT a `system_locked` floor"). Before the fix 1598 filtered on
 * `organization_id IS NOT NULL` alone, so it also re-added a grant a tenant had removed from such a role, and gave the
 * three keys to a tenant-created role that never held them. Its sibling 1599 already filters on `system_locked`.
 *
 * What it proves (assertions on `role_permission` rows, the migration applied exactly as the runner would):
 *   - a `system_locked` role with a matching key gets the three grants, with its own org id, and keeps its other grants;
 *   - a tenant-created (not `system_locked`) role with a matching key gets nothing, including a role whose grant a
 *     tenant had removed, and a `medical_director` a tenant created itself;
 *   - a `system_locked` role whose key is not in the list gets nothing;
 *   - a second application adds no row.
 *
 * Database state before 1598 is built by applying every migration below it; the rows above are then seeded and 1598
 * is applied on top (once, in `beforeAll`, so no test depends on another having run), as a deploy would apply it to an
 * existing tenant. Migration SQL runs on the migrator connection (the way `db:migrate` applies it); the suite asserts
 * on a data backfill, not on tenant isolation.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://... bun run test:m3:admitting-grants-backfill:live
 * For a local PG without pgvector: also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLiveRoles, resetPublicSchema } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const BACKFILL_FILE = "1598_m3_admitting_clinician_template_grants.sql";
const BACKFILL_ORDINAL = "1598";

const ORG_A = "77777777-7777-4777-8777-777777771598";
const ORG_B = "88888888-8888-4888-8888-888888881598";
const ORG_C = "99999999-9999-4999-8999-999999991598";

// The three keys 1598 hard-codes, spelled out here: this suite pins the frozen file, not the live constant.
const ADMITTING_KEYS = ["admission.create", "admission.read", "billing.eligibility.read"];
const OTHER_KEY = "patient.read";

describe.skipIf(!DB_URL)("M3 migration 1598 admitting-grant backfill, LIVE Postgres", () => {
  let admin: Client;
  const roleIds = new Map<string, string>();
  /** Admitting `role_permission` rows 1598 inserted when applied once to the seeded state. */
  let rowsAdded = 0;

  async function applyMigrationsBelowBackfill() {
    const stripVector = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql") && x.slice(0, 4) < BACKFILL_ORDINAL)
      .sort()) {
      let sqlText = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (stripVector)
        sqlText = sqlText.replace(
          /^.*EXTENSION IF NOT EXISTS "vector".*$/m,
          "-- (vector stripped)",
        );
      await admin.query(sqlText);
    }
  }

  /** Seed a tenant role and exactly the grants given (no template, no migration default). */
  async function seedRole(
    label: string,
    org: string,
    key: string,
    systemLocked: boolean,
    grants: readonly string[],
  ) {
    const { rows } = await admin.query(
      `INSERT INTO role (organization_id, key, name, category, scope_level, system_default, system_locked)
       VALUES ($1,$2,$2,'clinical_leadership','organization',$3,$3) RETURNING id`,
      [org, key, systemLocked],
    );
    const id = rows[0].id as string;
    roleIds.set(label, id);
    for (const permissionKey of grants) {
      await admin.query(
        "INSERT INTO role_permission (organization_id, role_id, permission_key) VALUES ($1,$2,$3)",
        [org, id, permissionKey],
      );
    }
  }

  const grantsOf = async (label: string): Promise<string[]> =>
    (
      await admin.query("SELECT permission_key FROM role_permission WHERE role_id=$1", [
        roleIds.get(label),
      ])
    ).rows
      .map((r: { permission_key: string }) => r.permission_key)
      .sort();

  const admittingGrantCount = async (): Promise<number> =>
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM role_permission WHERE permission_key = ANY($1)",
        [ADMITTING_KEYS],
      )
    ).rows[0].n as number;

  const applyBackfill = () =>
    admin.query(readFileSync(join(MIGRATIONS_DIR, BACKFILL_FILE), "utf8"));

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetPublicSchema(admin);
    await dropLiveRoles(admin);
    await applyMigrationsBelowBackfill();
    for (const [id, slug] of [
      [ORG_A, "m3ag-a"],
      [ORG_B, "m3ag-b"],
      [ORG_C, "m3ag-c"],
    ] as const) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,$2,$2,$2,'active')",
        [id, slug],
      );
    }

    // system_locked roles the M34 materializer creates (create-only, so they carry whatever a pre-fix template left).
    await seedRole("a-medical-director", ORG_A, "medical_director", true, []);
    await seedRole("a-don", ORG_A, "director_of_nursing", true, ["admission.read", OTHER_KEY]);
    await seedRole("b-medical-director", ORG_B, "medical_director", true, []);
    // A system_locked role whose key is not in the admitting list.
    await seedRole("a-compliance-officer", ORG_A, "compliance_officer", true, []);
    // Tenant-created roles: not system_locked, matching keys.
    await seedRole("a-rn-never-held", ORG_A, "rn", false, []);
    await seedRole("a-physician-removed-one", ORG_A, "physician", false, [
      "admission.create",
      "admission.read",
    ]);
    await seedRole("a-md-other-grant", ORG_A, "md", false, [OTHER_KEY]);
    await seedRole("c-own-medical-director", ORG_C, "medical_director", false, []);

    const before = await admittingGrantCount();
    await applyBackfill();
    rowsAdded = (await admittingGrantCount()) - before;
  }, 600_000);

  afterAll(async () => {
    await admin?.end();
  });

  it("grants all three keys to a system_locked role with a matching key", async () => {
    expect(await grantsOf("a-medical-director")).toEqual(ADMITTING_KEYS);
    expect(await grantsOf("b-medical-director")).toEqual(ADMITTING_KEYS);
    expect(await grantsOf("a-don")).toEqual([...ADMITTING_KEYS, OTHER_KEY].sort());
    // 3 (MD A) + 3 (MD B) + 2 (DON A already held admission.read)
    expect(rowsAdded).toBe(8);
  });

  it("writes each grant with the role's own organization id", async () => {
    const { rows } = await admin.query(
      `SELECT rp.organization_id, r.organization_id AS role_org
         FROM role_permission rp JOIN role r ON r.id = rp.role_id
        WHERE rp.role_id = ANY($1)`,
      [[roleIds.get("a-medical-director"), roleIds.get("b-medical-director")]],
    );
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.organization_id).toBe(row.role_org);
  });

  it("gives a tenant-created role that never held the keys nothing", async () => {
    expect(await grantsOf("a-rn-never-held")).toEqual([]);
    expect(await grantsOf("c-own-medical-director")).toEqual([]);
  });

  it("does not re-grant a key a tenant removed from a tenant-created role", async () => {
    expect(await grantsOf("a-physician-removed-one")).toEqual([
      "admission.create",
      "admission.read",
    ]);
    expect(await grantsOf("a-md-other-grant")).toEqual([OTHER_KEY]);
  });

  it("gives a system_locked role whose key is not in the list nothing", async () => {
    expect(await grantsOf("a-compliance-officer")).toEqual([]);
  });

  it("adds no row when applied a second time", async () => {
    const before = await admittingGrantCount();
    await applyBackfill();
    expect(await admittingGrantCount()).toBe(before);
  });
});
