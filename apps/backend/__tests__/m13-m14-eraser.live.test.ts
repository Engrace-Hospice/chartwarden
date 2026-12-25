/**
 * M13 `emar_record`, M14 `idg_record` and M15 `discipline_plan_record` erasers — the Drizzle destruction path, logged
 * in as the real `chartwarden_destruction` role on real Postgres. The unit suite drives in-memory stores, which have no
 * grants, policies, triggers or CHECKs. Also the destruction role's row policies on `cahps_export_job` and
 * `transfer_notice_record` (#1439), checked with direct statements under an organisation context.
 *
 * Each party (the target, another patient, the same patient id in another tenant) holds its own rows; what survives
 * is compared by primary key. Fixtures are inserted by the superuser with `session_replication_role = replica` (no
 * foreign keys or triggers on the seed), so only the rows the erasers touch need to exist; CHECK constraints still
 * apply. The erase itself runs with every trigger on.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:emar-idg:eraser:live
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDrizzleEmarEraseStore,
  eraseEmarRecord,
} from "../src/modules/13-emar/erasers/emar-eraser";
import {
  createDrizzleIdgEraseStore,
  eraseIdgRecord,
} from "../src/modules/14-idg/erasers/idg-eraser";
import {
  createDrizzleDisciplinePlanEraseStore,
  eraseDisciplinePlanRecord,
} from "../src/modules/15-discipline-care-plans/erasers/discipline-plan-eraser";
import {
  LIVE_APP_ROLE_PASSWORD,
  appRoleConnectionString,
  dropLiveRoles,
  resetPublicSchema,
} from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const BOUNDARY = "2026-03-01T00:00:00.000Z";
const OLD = "2026-01-15T12:00:00.000Z";
const NEW = "2026-05-15T12:00:00.000Z";

const SNAPSHOTS = [
  "attendance_snapshot",
  "decision_list_snapshot",
  "action_item_list_snapshot",
  "discipline_note_snapshot",
];

type Row = Record<string, unknown>;
/** table → ids of the rows seeded into it. */
type Ids = Map<string, string[]>;

describe.skipIf(!DB_URL)("M13, M14 and M15 erasers — LIVE Postgres, destruction role", () => {
  let admin: Client;
  let destruction: ReturnType<typeof createDbClient>;
  let appPool: ReturnType<typeof createDbClient>;

  /** Insert one row, filling every NOT NULL column that has no default with a value of its type. */
  async function insert(table: string, values: Row): Promise<string> {
    const { rows } = await admin.query<{ name: string; type: string; label: string | null }>(
      `SELECT a.attname AS name, format_type(a.atttypid, NULL) AS type,
              (SELECT enumlabel FROM pg_enum e WHERE e.enumtypid = a.atttypid ORDER BY enumsortorder LIMIT 1) AS label
         FROM pg_attribute a
        WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
          AND NOT a.atthasdef AND a.attidentity = ''`,
      [table],
    );
    const filler = (type: string, label: string | null): unknown => {
      if (label !== null) return label;
      if (type === "uuid") return randomUUID();
      if (type.startsWith("timestamp") || type === "date") return OLD;
      if (type.startsWith("time")) return "12:00";
      if (type === "boolean") return false;
      if (type === "jsonb" || type === "json") return "{}";
      if (type.endsWith("[]")) return "{}";
      if (/int|numeric|double|real/.test(type)) return 1;
      // Unique: several of these columns (token digests) carry unique constraints.
      return `synthetic-${randomUUID()}`;
    };
    const row: Row = {
      id: randomUUID(),
      ...Object.fromEntries(rows.map((c) => [c.name, filler(c.type, c.label)])),
      ...values,
    };
    const names = Object.keys(row);
    await admin.query(
      `INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(",")})`,
      Object.values(row),
    );
    return row.id as string;
  }

  const surviving = async (ids: Ids): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    for (const [table, rowIds] of ids) {
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE id = ANY($1::uuid[])`,
        [rowIds],
      );
      out[table] = rows[0]?.n ?? 0;
    }
    return out;
  };
  const seeded = (ids: Ids): Record<string, number> =>
    Object.fromEntries([...ids].map(([table, rowIds]) => [table, rowIds.length]));
  const none = (ids: Ids): Record<string, number> =>
    Object.fromEntries([...ids.keys()].map((table) => [table, 0]));

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetPublicSchema(admin);
    await dropLiveRoles(admin);
    const stripVector = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const file of readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      let sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      if (stripVector) {
        sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "?vector"?.*$/gm, "-- (vector stripped)");
        sql = sql.replace(/\bvector\(\d+\)/g, "text");
        sql = sql.replace(/^.*USING hnsw \(.*$/gm, "-- (hnsw stripped)");
      }
      await admin.query(sql);
    }
    // The erasers' audit triggers write audit_event rows, which need their organization to exist.
    for (const [index, org] of [ORG_A, ORG_B].entries()) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
        [org, `eraser-live-${index}`],
      );
    }
    await admin.query(
      `ALTER ROLE chartwarden_destruction LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`,
    );
    const url = new URL(DB_URL as string);
    url.username = "chartwarden_destruction";
    url.password = LIVE_APP_ROLE_PASSWORD;
    destruction = createDbClient({ connectionString: url.toString() });
    appPool = createDbClient({
      connectionString: await appRoleConnectionString(admin, DB_URL as string),
    });
  }, 600_000);

  afterAll(async () => {
    await destruction?.close();
    await appPool?.close();
    await admin?.end();
  });

  describe("emar_record", () => {
    const patient = randomUUID();

    /** One administration with its whole child tree, plus one of each patient-keyed satellite, all dated `at`. */
    async function seedEmar(org: string, patientId: string, at: string): Promise<Ids> {
      const base = { organization_id: org };
      const mine = { ...base, patient_id: patientId };
      const administration = await insert("administration_record", {
        ...mine,
        administered_at: at,
      });
      const child = { ...base, administration_record_id: administration };
      const deployment = await insert("comfort_kit_deployment", mine);
      const worksheet = await insert("medication_reconciliation_worksheet", mine);
      return new Map([
        ["administration_record", [administration]],
        ["prn_administration", [await insert("prn_administration", child)]],
        ["administration_witness", [await insert("administration_witness", child)]],
        [
          "barcode_scan_event",
          [
            await insert("barcode_scan_event", { ...child, patient_id: patientId, created_at: at }),
            // A refused (near-miss) scan has no administration and is reached by patient id.
            await insert("barcode_scan_event", {
              ...mine,
              administration_record_id: null,
              created_at: at,
            }),
          ],
        ],
        [
          "administration_offline_queue",
          [
            await insert("administration_offline_queue", {
              ...base,
              synced_administration_record_id: administration,
            }),
          ],
        ],
        ["scheduled_dose", [await insert("scheduled_dose", mine)]],
        ["missed_dose", [await insert("missed_dose", mine)]],
        ["comfort_kit_deployment", [deployment]],
        [
          "comfort_kit_drawdown",
          [
            await insert("comfort_kit_drawdown", {
              ...base,
              comfort_kit_deployment_id: deployment,
            }),
          ],
        ],
        ["medication_reconciliation_worksheet", [worksheet]],
        [
          "medication_reconciliation_decision",
          [
            await insert("medication_reconciliation_decision", {
              ...base,
              worksheet_id: worksheet,
            }),
          ],
        ],
      ]);
    }

    let targetOld: Ids;
    let targetNew: Ids;
    let others: Ids[];
    let policy: Ids;

    beforeAll(async () => {
      await admin.query("SET session_replication_role = replica");
      targetOld = await seedEmar(ORG_A, patient, OLD);
      targetNew = await seedEmar(ORG_A, patient, NEW);
      others = [
        await seedEmar(ORG_A, randomUUID(), OLD),
        // The same patient id under another tenant: only RLS keeps the certificate away from it.
        await seedEmar(ORG_B, patient, OLD),
      ];
      policy = new Map([
        [
          "administration_policy",
          [await insert("administration_policy", { organization_id: ORG_A })],
        ],
      ]);
      await admin.query("SET session_replication_role = DEFAULT");
    });

    const erase = (db: ReturnType<typeof createDbClient>) =>
      eraseEmarRecord(ORG_A, patient, createDrizzleEmarEraseStore(db.db), {
        retentionAsOf: BOUNDARY,
      });

    it("refuses on the app pool and leaves every row in place", async () => {
      await expect(erase(appPool)).rejects.toThrow();
      expect(await surviving(targetOld)).toEqual(seeded(targetOld));
    });

    it("destroys the patient's subtree and nothing of another patient or tenant", async () => {
      const { counts } = await erase(destruction);
      // Administrations and scans honour the boundary; the schedule, comfort-kit and reconciliation rows go
      // whatever their date.
      expect(counts).toEqual({
        administrations: 1,
        prnAdministrations: 1,
        witnesses: 1,
        barcodeScans: 2,
        offlineQueueRows: 1,
        scheduledDoses: 2,
        missedDoses: 2,
        comfortKitDeployments: 2,
        comfortKitDrawdowns: 2,
        reconciliationWorksheets: 2,
        reconciliationDecisions: 2,
        partitionsDropped: 0,
      });
      expect(await surviving(targetOld)).toEqual(none(targetOld));
      expect(await surviving(targetNew)).toEqual({
        ...seeded(targetNew),
        scheduled_dose: 0,
        missed_dose: 0,
        comfort_kit_deployment: 0,
        comfort_kit_drawdown: 0,
        medication_reconciliation_worksheet: 0,
        medication_reconciliation_decision: 0,
      });
      for (const other of others) expect(await surviving(other)).toEqual(seeded(other));
      expect(await surviving(policy)).toEqual(seeded(policy));
      expect((await erase(destruction)).erased).toBe(0);
    });
  });

  describe("idg_record", () => {
    const patient = randomUUID();
    const meeting = randomUUID();

    async function seedIdg(org: string, patientId: string, at: string): Promise<Ids> {
      const common = { organization_id: org, idg_meeting_id: meeting, patient_id: patientId };
      const base = { ...common, created_at: at };
      const agenda = await insert("idg_agenda_item", base);
      const decision = await insert("idg_decision", { ...base, agenda_item_id: agenda });
      return new Map([
        ["idg_agenda_item", [agenda]],
        ["idg_decision", [decision]],
        [
          "idg_action_item",
          [await insert("idg_action_item", { ...base, idg_decision_id: decision })],
        ],
        ["idg_discipline_note", [await insert("idg_discipline_note", base)]],
        ["idg_patient_packet", [await insert("idg_patient_packet", { ...common, built_at: at })]],
      ]);
    }

    let targetOld: Ids;
    let targetNew: Ids;
    let others: Ids[];
    let minutes: string;
    let otherTenantMinutes: string;
    let ack: string;
    let laterAction: string;
    let laterDecision: string;

    beforeAll(async () => {
      await admin.query("SET session_replication_role = replica");
      targetOld = await seedIdg(ORG_A, patient, OLD);
      targetNew = await seedIdg(ORG_A, patient, NEW);
      others = [await seedIdg(ORG_A, randomUUID(), OLD), await seedIdg(ORG_B, patient, OLD)];
      const named = JSON.stringify([{ patientId: patient }]);
      const snapshots = Object.fromEntries(SNAPSHOTS.map((column) => [column, named]));
      const meetingOf = { idg_meeting_id: meeting, ...snapshots };
      minutes = await insert("idg_minutes", { organization_id: ORG_A, ...meetingOf });
      otherTenantMinutes = await insert("idg_minutes", { organization_id: ORG_B, ...meetingOf });
      // Rows that survive the erase (newer than the boundary) but point at rows that do not.
      const [oldDecision] = targetOld.get("idg_decision") ?? [];
      const [oldAgenda] = targetOld.get("idg_agenda_item") ?? [];
      const later = {
        organization_id: ORG_A,
        idg_meeting_id: meeting,
        patient_id: patient,
        created_at: NEW,
      };
      ack = await insert("idg_decision_application_ack", {
        organization_id: ORG_A,
        idg_decision_id: oldDecision,
        target_module: "m15",
      });
      laterAction = await insert("idg_action_item", { ...later, idg_decision_id: oldDecision });
      laterDecision = await insert("idg_decision", { ...later, agenda_item_id: oldAgenda });
      await admin.query("SET session_replication_role = DEFAULT");
    });

    const erase = () =>
      eraseIdgRecord(ORG_A, patient, createDrizzleIdgEraseStore(destruction.db), {
        retentionAsOf: BOUNDARY,
      });

    it("destroys the patient's rows before the boundary and redacts the surviving minutes", async () => {
      const { counts } = await erase();
      expect(counts).toEqual({
        packets: 1,
        decisions: 1,
        actionItems: 1,
        agendaItems: 1,
        disciplineNotes: 1,
        minutesRedacted: 1,
      });
      expect(await surviving(targetOld)).toEqual(none(targetOld));
      expect(await surviving(targetNew)).toEqual(seeded(targetNew));
      for (const other of others) expect(await surviving(other)).toEqual(seeded(other));

      const digest = createHash("sha256").update(patient).digest("hex");
      const textOf = async (id: string): Promise<string[]> => {
        const { rows } = await admin.query<Record<string, string>>(
          `SELECT ${SNAPSHOTS.map((column) => `${column}::text AS ${column}`).join(",")} FROM idg_minutes WHERE id = $1`,
          [id],
        );
        return SNAPSHOTS.map((column) => rows[0]?.[column] ?? "");
      };
      for (const snapshot of await textOf(minutes)) {
        expect(snapshot).toContain(digest);
        expect(snapshot).not.toContain(patient);
      }
      for (const snapshot of await textOf(otherTenantMinutes)) expect(snapshot).toContain(patient);

      const { rows: links } = await admin.query(
        `SELECT (SELECT count(*)::int FROM idg_decision_application_ack WHERE id = $1) AS acks,
                (SELECT idg_decision_id FROM idg_action_item WHERE id = $2) AS decision,
                (SELECT agenda_item_id FROM idg_decision WHERE id = $3) AS agenda`,
        [ack, laterAction, laterDecision],
      );
      expect(links).toEqual([{ acks: 0, decision: null, agenda: null }]);
      expect((await erase()).erased).toBe(0);
    });
  });

  /** As the destruction login with `app.org_id` set to `org`: run one statement and return the ids it reports. */
  const asDestruction = async (org: string, statement: ReturnType<typeof sql>): Promise<string[]> =>
    withOrgContext(destruction.db, { organizationId: org, userId: "" }, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(statement);
      return rows.map((row) => row.id);
    });
  const idList = (ids: string[]) =>
    sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    );

  describe("discipline_plan_record", () => {
    const patient = randomUUID();
    const otherPatient = randomUUID();
    const SENTINEL = "[ERASED under M4 destruction certificate — 42 CFR retention satisfied]";
    const PAYLOAD = JSON.stringify({ note: "synthetic" });

    /** One plan root with one row in each of its eight child tables, including a signed version and an amendment. */
    async function seedPlan(org: string, patientId: string) {
      const base = { organization_id: org };
      const plan = await insert("discipline_care_plan", {
        ...base,
        patient_id: patientId,
        spiritual_care_declined: "synthetic decline",
        spiritual_care_declined_at: OLD,
      });
      const child = { ...base, plan_id: plan, created_at: OLD };
      const version = await insert("discipline_care_plan_version", {
        ...child,
        sequence: 1,
        status: "signed",
        state_snapshot: PAYLOAD,
        required_signer_set: PAYLOAD,
      });
      const signed = {
        ...child,
        status: "signed",
        data: PAYLOAD,
        signed_at: OLD,
        signed_by_membership_id: randomUUID(),
      };
      const original = await insert("discipline_assessment", signed);
      const amendment = await insert("discipline_assessment", {
        ...signed,
        amends_assessment_id: original,
        amendment_reason: "synthetic correction",
      });
      const ids: Ids = new Map([
        ["discipline_care_plan_version", [version]],
        [
          "discipline_care_plan_signature",
          [await insert("discipline_care_plan_signature", { ...base, version_id: version })],
        ],
        [
          "discipline_plan_idg_decision_application",
          [
            await insert("discipline_plan_idg_decision_application", {
              ...base,
              patient_id: patientId,
              plan_id: plan,
              version_id: version,
              status: "applied",
              mutations_applied: 1,
            }),
          ],
        ],
        ["discipline_goal", [await insert("discipline_goal", child)]],
        [
          "discipline_intervention",
          [await insert("discipline_intervention", { ...child, frequency_value: "1:visit:week" })],
        ],
        ["discipline_assessment", [original, amendment]],
        [
          "aide_supervisory_visit",
          [
            await insert("aide_supervisory_visit", {
              ...child,
              aide_performance_satisfactory: true,
            }),
          ],
        ],
        ["volunteer_assignment", [await insert("volunteer_assignment", child)]],
      ]);
      return { plan, original, amendment, ids };
    }

    type Plan = Awaited<ReturnType<typeof seedPlan>>;
    const everything = (party: Plan): Ids =>
      new Map([...party.ids, ["discipline_care_plan", [party.plan]]]);
    /** Every column of every seeded row, as text: equal before and after means untouched. */
    const contents = async (ids: Ids): Promise<Record<string, string[]>> => {
      const out: Record<string, string[]> = {};
      for (const [table, rowIds] of ids) {
        const { rows } = await admin.query<{ row: string }>(
          `SELECT to_jsonb(t)::text AS row FROM ${table} t WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [rowIds],
        );
        out[table] = rows.map((r) => r.row);
      }
      return out;
    };

    let target: Plan;
    let others: Plan[];
    let newVersion: string;
    let newAmendment: string;
    let workforce: Ids;

    beforeAll(async () => {
      await admin.query("SET session_replication_role = replica");
      target = await seedPlan(ORG_A, patient);
      // The same patient id under another tenant, and another patient of the same tenant.
      others = [await seedPlan(ORG_A, otherPatient), await seedPlan(ORG_B, patient)];
      // Newer than the boundary: kept by the delete, but their payloads are still scrubbed.
      const later = { organization_id: ORG_A, plan_id: target.plan, created_at: NEW };
      newVersion = await insert("discipline_care_plan_version", {
        ...later,
        sequence: 2,
        status: "signed",
        state_snapshot: PAYLOAD,
        required_signer_set: PAYLOAD,
      });
      newAmendment = await insert("discipline_assessment", {
        ...later,
        status: "signed",
        data: PAYLOAD,
        signed_at: NEW,
        signed_by_membership_id: randomUUID(),
        amends_assessment_id: target.original,
        amendment_reason: "synthetic correction",
      });
      const volunteer = { organization_id: ORG_A, volunteer_membership_id: randomUUID() };
      const ledger = await insert("volunteer_hour_ledger", {
        organization_id: ORG_A,
        fiscal_year: 2026,
      });
      workforce = new Map([
        ["volunteer_compliance_gate", [await insert("volunteer_compliance_gate", volunteer)]],
        ["volunteer_hour_ledger", [ledger]],
        [
          "volunteer_hour_entry",
          [await insert("volunteer_hour_entry", { ...volunteer, ledger_id: ledger })],
        ],
      ]);
      await admin.query("SET session_replication_role = DEFAULT");
    });

    const erase = (db: ReturnType<typeof createDbClient>, org: string, patientId: string) =>
      eraseDisciplinePlanRecord(org, patientId, createDrizzleDisciplinePlanEraseStore(db.db), {
        retentionAsOf: BOUNDARY,
      });

    it("refuses on the app pool and leaves rows and payloads as they were", async () => {
      const before = await contents(everything(target));
      await expect(erase(appPool, ORG_A, patient)).rejects.toMatchObject({
        cause: { message: expect.stringContaining("permission denied") },
      });
      expect(await contents(everything(target))).toEqual(before);
    });

    it("sees and deletes nothing under another organisation's context", async () => {
      const before = await contents(everything(target));
      expect((await erase(destruction, ORG_B, otherPatient)).erased).toBe(0);
      for (const [table, rowIds] of everything(target)) {
        const where = sql`FROM ${sql.identifier(table)} WHERE id IN (${idList(rowIds)})`;
        expect(await asDestruction(ORG_A, sql`SELECT id ${where}`)).toHaveLength(rowIds.length);
        expect(await asDestruction(ORG_B, sql`SELECT id ${where}`)).toEqual([]);
        // The plan root is tombstoned, never deleted: the role holds no DELETE on it.
        if (table !== "discipline_care_plan") {
          expect(await asDestruction(ORG_B, sql`DELETE ${where} RETURNING id`)).toEqual([]);
        }
      }
      expect(await contents(everything(target))).toEqual(before);
    });

    it("scrubs, destroys the subtree and tombstones the plan, leaving everyone else as they were", async () => {
      const untouched = async () => ({
        others: await Promise.all(others.map((party) => contents(everything(party)))),
        workforce: await contents(workforce),
      });
      const before = await untouched();

      const { scrubbed, counts } = await erase(destruction, ORG_A, patient);
      expect(counts).toEqual({
        goals: 1,
        interventions: 1,
        assessments: 2,
        signatures: 1,
        versions: 1,
        supervisoryVisits: 1,
        volunteerAssignments: 1,
        plansTombstoned: 1,
      });
      expect(scrubbed).toBe(5);
      expect(await surviving(target.ids)).toEqual(none(target.ids));
      expect(await untouched()).toEqual(before);

      const { rows } = await admin.query(
        `SELECT p.spiritual_care_declined AS declined, p.spiritual_care_declined_at AS declined_at,
                v.state_snapshot AS snapshot, v.required_signer_set AS signers,
                a.data, a.amendment_reason AS reason
           FROM discipline_care_plan p, discipline_care_plan_version v, discipline_assessment a
          WHERE p.id = $1 AND v.id = $2 AND a.id = $3`,
        [target.plan, newVersion, newAmendment],
      );
      expect(rows).toEqual([
        {
          declined: null,
          declined_at: null,
          snapshot: null,
          signers: null,
          data: {},
          reason: SENTINEL,
        },
      ]);

      const again = await erase(destruction, ORG_A, patient);
      expect(again.erased).toBe(0);
    });
  });

  describe("row policies for cahps_export_job and transfer_notice_record", () => {
    async function seedPair(table: string, values: Row): Promise<[string, string]> {
      await admin.query("SET session_replication_role = replica");
      const own = await insert(table, { ...values, organization_id: ORG_A });
      const foreign = await insert(table, { ...values, organization_id: ORG_B });
      await admin.query("SET session_replication_role = DEFAULT");
      return [own, foreign];
    }

    it("lets the destruction role read and delete its own organisation's CAHPS export job only", async () => {
      const [own, foreign] = await seedPair("cahps_export_job", {});
      const where = sql`FROM cahps_export_job WHERE id IN (${idList([own, foreign])})`;
      expect(await asDestruction(ORG_A, sql`SELECT id ${where}`)).toEqual([own]);
      expect(await asDestruction(ORG_A, sql`DELETE ${where} RETURNING id`)).toEqual([own]);
      expect(await surviving(new Map([["cahps_export_job", [own, foreign]]]))).toEqual({
        cahps_export_job: 1,
      });
      expect(await asDestruction(ORG_B, sql`SELECT id ${where}`)).toEqual([foreign]);
    });

    it("lets the destruction role read its own organisation's transfer notice only", async () => {
      const [own, foreign] = await seedPair("transfer_notice_record", {
        action: "original",
        tob: "81C",
      });
      const where = sql`FROM transfer_notice_record WHERE id IN (${idList([own, foreign])})`;
      expect(await asDestruction(ORG_A, sql`SELECT id ${where}`)).toEqual([own]);
      expect(await asDestruction(ORG_B, sql`SELECT id ${where}`)).toEqual([foreign]);
      const { rows } = await admin.query<{ roles: string; qual: string; check: string }>(
        `SELECT roles::text, qual, with_check AS check FROM pg_policies
          WHERE tablename = 'transfer_notice_record' AND policyname = 'transfer_notice_record_destruction'`,
      );
      expect(rows).toEqual([
        {
          roles: "{chartwarden_destruction}",
          qual: expect.stringContaining("app.org_id"),
          check: expect.stringContaining("app.org_id"),
        },
      ]);
    });
  });
});
