/**
 * M13 `emar_record` and M14 `idg_record` erasers — the Drizzle destruction path, logged in as the real
 * `chartwarden_destruction` role on real Postgres. The unit suite drives in-memory stores, which have no grants,
 * policies, triggers or CHECKs.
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

describe.skipIf(!DB_URL)("M13 eMAR and M14 IDG erasers — LIVE Postgres, destruction role", () => {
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
});
