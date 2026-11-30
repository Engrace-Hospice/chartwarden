/**
 * CW-AC-06 — minimum-necessary list and audit reads, LIVE Postgres as the NOBYPASSRLS `chartwarden_app` role.
 *
 * Two reads the register row names, proven over the real HTTP routes, the real Drizzle services and the real
 * RLS policies. Authentication (user, org, roles, from `x-test-*` headers) and the permission grants are stubbed,
 * as in every route-level live suite, so the session-to-org binding is proven elsewhere; the M5 caseload seam is
 * the real Drizzle store over `patient_assignment`:
 *
 *   1. `GET /api/v1/admissions` (the census) returns a COMPUTED whole-year age — never a date of birth — and only
 *      for patients the caller may see: the caller's own org (RLS alone holds when the SQL predicate names the
 *      other org), and, for a non-org-wide role, the open caseload. Wrong permission, no org context and
 *      another tenant's session read nothing. The read lands its `admission.list_viewed` audit row (count, no
 *      DOB, no age); a census narrowed to one patient is also accounted against that patient.
 *   2. `GET /api/v1/audit/events` resolves `actorName` ONLY through a membership in the caller's org: an actor
 *      who belongs to the other tenant, to no tenant, or who is the system is never named. A caller without
 *      `audit.read` is refused, another tenant's events and ids are invisible in both directions, and an
 *      elevated (platform-role) read leaves the `audit.elevated_access` meta-event while a routine one does not.
 *
 * The census is mounted with the catalog-validating M6 outbox (never NOOP_OUTBOX); neither read emits an outbox
 * event, so the publisher is exercised only as wiring.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:ac-06:minimum-necessary-reads:live
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbAuditChainReader } from "@chartwarden/audit";
import {
  createInMemoryEffectivePermissionStore,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import { createDbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { M5_AUDIT_DENYLIST } from "@chartwarden/types";
import { sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { mountAuditRoutes } from "../src/modules/04-audit/index";
import {
  runIntegritySampleForOrg,
  runSealPartitionsForOrg,
} from "../src/modules/04-audit/jobs/audit-integrity-job";
import { registerPatientSeams } from "../src/modules/05-patient/index";
import {
  patientAdmissionIdentitiesInTx,
  patientAgeYearsInTx,
} from "../src/modules/05-patient/patient-admission-identity";
import { createDrizzleCaseloadStore } from "../src/modules/05-patient/seams/drizzle-stores";
import { mountAdmissionRoutes } from "../src/modules/06-admission/index";
import { appRoleConnectionString, dropLiveRoles, resetPublicSchema } from "./_live-app-role";
import { validatingM6Outbox } from "./_m6-outbox";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");

const ORG_A = "11111111-1111-4111-8111-1111111ac060";
const ORG_B = "22222222-2222-4222-8222-2222222ac060";

// Synthetic staff, actors and patients only (no real identifiers).
const U_ORG_WIDE_A = "a0000000-0000-4000-8000-0000000ac061"; // compliance officer: org-wide scope, both grants
const U_RN_A = "a0000000-0000-4000-8000-0000000ac062"; // RN with one patient on the open caseload
const U_RN_EMPTY_A = "a0000000-0000-4000-8000-0000000ac063"; // RN with nobody on the caseload
const U_NO_GRANT_A = "a0000000-0000-4000-8000-0000000ac064"; // org-wide role but no permission grant
const U_PLATFORM_A = "a0000000-0000-4000-8000-0000000ac065"; // platform role holding audit.read
const U_ORG_WIDE_B = "a0000000-0000-4000-8000-0000000ac066";

const ACT_A_ONLY = "b0000000-0000-4000-8000-0000000ac061"; // named user, member of A only
const ACT_A_USERNAME = "b0000000-0000-4000-8000-0000000ac062"; // no display name, only a username; member of A
const ACT_BOTH = "b0000000-0000-4000-8000-0000000ac063"; // named user, member of A and B
const ACT_B_ONLY = "b0000000-0000-4000-8000-0000000ac064"; // named user, member of B only
const ACT_NO_MEMBER = "b0000000-0000-4000-8000-0000000ac065"; // named user, member of nothing
const ACT_NAMELESS = "b0000000-0000-4000-8000-0000000ac066"; // member of A with neither a name nor a username

const PROBE_KIND = "ac06_probe";
const PROBE_EVENT = "ac06.probe.touched";
const CENSUS_EVENT = "admission.list_viewed";
const ELEVATED_EVENT = "audit.elevated_access";

/** The migration that rewrites `audit_phi_write_patient()` (CW-AC-06 follow-up), and the marker `audit_scrub` writes. */
const PATIENT_SCRUB_MIGRATION = "1592_m5_patient_audit_image_demographics_scrub.sql";
const PATIENT_FUNCTION = "audit_phi_write_patient";
const SCRUB_MARKER = "<changed>";

type AuditCatalog = {
  functions: Array<{ name: string; def: string; owner: string; definer: boolean; config: string }>;
  triggers: Array<{ table: string; name: string; def: string }>;
};

/** Every audit function (body hash, owner, SECURITY DEFINER, search_path) and every audit trigger definition. */
async function auditCatalog(client: Client): Promise<AuditCatalog> {
  const functions = await client.query(
    `SELECT p.proname AS name, md5(pg_get_functiondef(p.oid)) AS def, pg_get_userbyid(p.proowner) AS owner,
            p.prosecdef AS definer, coalesce(p.proconfig::text, '') AS config
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.proname LIKE '%audit%'
      ORDER BY p.proname`,
  );
  const triggers = await client.query(
    `SELECT c.relname AS "table", t.tgname AS name, pg_get_triggerdef(t.oid) AS def
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgname LIKE '%audit%'
      ORDER BY c.relname, t.tgname`,
  );
  return { functions: functions.rows, triggers: triggers.rows };
}

/** The whole-year ages the seeded dates of birth encode. */
const AGE_A1 = 83; // the birthday passed 100 days ago
const AGE_A2 = 71; // the 72nd birthday is a week away: still 71, never rounded up
const AGE_B1 = 58; // the birthday passed 30 days ago

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
}

describe.skipIf(!DB_URL)(
  "CW-AC-06 minimum-necessary list and audit reads — LIVE Postgres, NOBYPASSRLS app role",
  () => {
    let admin: Client;
    let handle: ReturnType<typeof createDbClient>;
    let app: FastifyInstance;
    let catalogBefore: AuditCatalog | undefined;
    let catalogAfter: AuditCatalog | undefined;
    const patientOf: Record<string, string> = {};
    const dobOf: Record<string, string> = {};
    const eventOf: Record<string, string> = {};

    async function user(id: string, name: string | null, displayUsername: string | null = null) {
      await admin.query(
        `INSERT INTO "user" (id, email, name, display_username, status) VALUES ($1,$2,$3,$4,'active')`,
        [id, `${id}@ac06.test`, name, displayUsername],
      );
    }
    async function member(userId: string, org: string) {
      await admin.query(
        "INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active')",
        [userId, org],
      );
    }
    async function patient(key: string, org: string, dobSql: string) {
      const { rows } = await admin.query(
        `INSERT INTO patient (organization_id, mrn, legal_first_name, legal_last_name, dob, sex_assigned_at_birth, status)
         VALUES ($1,$2,$3,'Census',${dobSql},'F','active') RETURNING id, to_char(dob,'YYYY-MM-DD') AS dob`,
        [org, `MRN-AC06-${key}`, `Pat${key}`],
      );
      patientOf[key] = rows[0].id as string;
      dobOf[key] = rows[0].dob as string;
    }
    async function admission(key: string, org: string, pe: string, loc: string) {
      await admin.query(
        `INSERT INTO admission (organization_id, provider_entity_id, location_id, patient_id,
           admitted_by_physician_id, status, admission_at, activated_at)
         VALUES ($1,$2,$3,$4,gen_random_uuid(),'active', now() - interval '1 day', now() - interval '1 day')`,
        [org, pe, loc, patientOf[key]],
      );
    }
    async function probeEvent(key: string, org: string, actor: string | null) {
      const { rows } = await admin.query(
        `INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind,
           resource_id, outcome, severity, context, correlation_id, retention_class)
         VALUES ($1,$2,$3,$4,$5,gen_random_uuid(),'success','info','{}'::jsonb,$6,'operational')
         RETURNING id`,
        [org, actor, actor ? "user" : "system", PROBE_EVENT, PROBE_KIND, `corr-ac06-${key}`],
      );
      eventOf[key] = rows[0].id as string;
    }
    async function orgFixtures(org: string, n: number) {
      const pe = (
        await admin.query(
          `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
           VALUES ($1,$2,$3,$4,'enc','12-31') RETURNING id`,
          [org, `CCN-AC06${n}`, `AC06 ${n}`, `NPI-AC06${n}`],
        )
      ).rows[0].id as string;
      const loc = (
        await admin.query(
          `INSERT INTO location (provider_entity_id, name, address_line1, city, state, postal_code, timezone)
           VALUES ($1,$2,'1 St','Town','OR','97000','America/Los_Angeles') RETURNING id`,
          [pe, `Loc AC06 ${n}`],
        )
      ).rows[0].id as string;
      return { pe, loc };
    }

    type Opts = { org?: string | null; roles?: readonly string[] };
    /** One GET as `asUser` (null: no session at all). `org: null` is a session with no organization context. */
    const get = (url: string, asUser: string | null, opts: Opts = {}) => {
      const headers: Record<string, string> = {};
      if (asUser) headers["x-test-user"] = asUser;
      if (opts.org !== null) headers["x-test-org"] = opts.org ?? ORG_A;
      if (opts.roles) headers["x-test-roles"] = opts.roles.join(",");
      return app.inject({ method: "GET", url, headers });
    };
    const census = (asUser: string | null, opts: Opts = {}) =>
      get("/api/v1/admissions", asUser, opts);
    const auditSearch = (asUser: string | null, opts: Opts & { query?: string } = {}) =>
      get(
        `/api/v1/audit/events?resourceKind=${PROBE_KIND}${opts.query ? `&${opts.query}` : ""}`,
        asUser,
        opts,
      );

    type CensusItem = {
      patientId?: string | null;
      patient: { id: string; firstName: string; lastName: string; mrn: string } | null;
      patientAgeYears?: number | null;
    };
    type AuditItem = {
      id: string;
      organizationId: string | null;
      actorUserId: string | null;
      actorName?: string | null;
    };

    /** Audit rows of one event type in one org, as the superuser sees them (the proof the row landed). */
    async function auditRows(org: string, eventType: string) {
      const { rows } = await admin.query(
        `SELECT actor_user_id::text AS actor, resource_kind, outcome, severity, context
           FROM audit_event WHERE organization_id = $1 AND event_type = $2 ORDER BY created_at`,
        [org, eventType],
      );
      return rows as Array<{
        actor: string | null;
        resource_kind: string;
        outcome: string;
        severity: string;
        context: Record<string, unknown>;
      }>;
    }

    const orgWide = { roles: ["compliance_officer"] } as const;

    beforeAll(async () => {
      admin = new Client({ connectionString: DB_URL });
      await admin.connect();
      await resetPublicSchema(admin);
      await dropLiveRoles(admin);
      for (const f of readdirSync(MIGRATIONS_DIR)
        .filter((x) => x.endsWith(".sql"))
        .sort()) {
        // The patient scrub migration is the one under test: snapshot every audit function and trigger around it.
        if (f === PATIENT_SCRUB_MIGRATION) catalogBefore = await auditCatalog(admin);
        await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
        if (f === PATIENT_SCRUB_MIGRATION) catalogAfter = await auditCatalog(admin);
      }

      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'ac06-a','A','A'),($2,'ac06-b','B','B')",
        [ORG_A, ORG_B],
      );
      const a = await orgFixtures(ORG_A, 1);
      const b = await orgFixtures(ORG_B, 2);

      for (const [id, name] of [
        [U_ORG_WIDE_A, "Olga Orgwide"],
        [U_RN_A, "Rae Nurse"],
        [U_RN_EMPTY_A, "Ned Nocase"],
        [U_NO_GRANT_A, "Gus Nogrant"],
        [U_PLATFORM_A, "Pia Platform"],
        [U_ORG_WIDE_B, "Bree Orgwide"],
      ] as const)
        await user(id, name);
      await user(ACT_A_ONLY, "Ada Actor");
      await user(ACT_A_USERNAME, null, "actor-two");
      await user(ACT_BOTH, "Bo Both");
      await user(ACT_B_ONLY, "Bea Otherorg");
      await user(ACT_NO_MEMBER, "Nia Nomember");
      await user(ACT_NAMELESS, null);
      for (const u of [
        U_ORG_WIDE_A,
        U_RN_A,
        U_RN_EMPTY_A,
        U_NO_GRANT_A,
        U_PLATFORM_A,
        ACT_A_ONLY,
        ACT_A_USERNAME,
        ACT_BOTH,
        ACT_NAMELESS,
      ])
        await member(u, ORG_A);
      for (const u of [U_ORG_WIDE_B, ACT_BOTH, ACT_B_ONLY]) await member(u, ORG_B);

      // Dates of birth relative to the database clock, so the whole-year ages hold on any day the suite runs.
      // The 72-year step lands the leap-day case on a leap year.
      await patient(
        "A1",
        ORG_A,
        `(current_date - interval '${AGE_A1} years' - interval '100 days')::date`,
      );
      await patient("A2", ORG_A, `(current_date + 7 - interval '${AGE_A2 + 1} years')::date`);
      await patient(
        "B1",
        ORG_B,
        `(current_date - interval '${AGE_B1} years' - interval '30 days')::date`,
      );
      await admission("A1", ORG_A, a.pe, a.loc);
      await admission("A2", ORG_A, a.pe, a.loc);
      await admission("B1", ORG_B, b.pe, b.loc);

      // The RN's caseload: A1 is an open assignment, A2 an ended one (it must not widen the caseload).
      await admin.query(
        `INSERT INTO patient_assignment (patient_id, organization_id, clinician_user_id, role, assigned_at)
         VALUES ($1,$2,$3,'primary_rn',CURRENT_DATE)`,
        [patientOf.A1, ORG_A, U_RN_A],
      );
      await admin.query(
        `INSERT INTO patient_assignment (patient_id, organization_id, clinician_user_id, role, assigned_at, unassigned_at)
         VALUES ($1,$2,$3,'primary_rn',CURRENT_DATE - 30, CURRENT_DATE - 1)`,
        [patientOf.A2, ORG_A, U_RN_A],
      );

      // Audit probes. Tenant A's log carries events whose actor is a member of A, of both, of B only, of nothing,
      // and no actor at all; tenant B's log carries one of an A-only actor, one of a shared actor, one of its own.
      await probeEvent("a-member", ORG_A, ACT_A_ONLY);
      await probeEvent("a-username", ORG_A, ACT_A_USERNAME);
      await probeEvent("a-both", ORG_A, ACT_BOTH);
      await probeEvent("a-other-tenant-actor", ORG_A, ACT_B_ONLY);
      await probeEvent("a-no-member-actor", ORG_A, ACT_NO_MEMBER);
      await probeEvent("a-system", ORG_A, null);
      await probeEvent("a-nameless", ORG_A, ACT_NAMELESS);
      await probeEvent("b-a-only-actor", ORG_B, ACT_A_ONLY);
      await probeEvent("b-both", ORG_B, ACT_BOTH);
      await probeEvent("b-member", ORG_B, ACT_B_ONLY);

      // Throws unless the url really logs in as NOBYPASSRLS `chartwarden_app` (a superuser would make every
      // cross-tenant assertion below vacuous).
      handle = createDbClient({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });

      resetAuthorizationContract();
      resetRbacEngine();
      resetAbacRegistry();
      registerAbacRegistry();
      const grant = (orgId: string, userId: string, permissionKeys: string[]) => ({
        orgId,
        userId,
        grants: [{ roleKey: "seed", enabled: true, expiresAt: null, permissionKeys }],
      });
      registerEffectivePermissionResolver(
        createInMemoryEffectivePermissionStore([
          grant(ORG_A, U_ORG_WIDE_A, ["admission.read", "audit.read"]),
          grant(ORG_A, U_RN_A, ["admission.read"]),
          grant(ORG_A, U_RN_EMPTY_A, ["admission.read"]),
          grant(ORG_A, U_NO_GRANT_A, []),
          grant(ORG_A, U_PLATFORM_A, ["audit.read"]),
          grant(ORG_B, U_ORG_WIDE_B, ["admission.read", "audit.read"]),
        ]).store,
      );
      // The REAL M5 CaseloadProvider over `patient_assignment`: the census narrows non-org-wide roles to it.
      registerPatientSeams({
        db: handle.db,
        caseload: { store: createDrizzleCaseloadStore(handle.db) },
      });
      app = buildServer({
        db: handle.db,
        authenticate: headerAuth,
        security: { rateLimitEnabled: false },
      });
      mountAdmissionRoutes(app, handle.db, validatingM6Outbox());
      mountAuditRoutes(app, handle.db);
      await app.ready();
    }, 240_000);

    afterAll(async () => {
      await app?.close();
      await handle?.close();
      if (admin) await admin.end();
    });

    beforeEach(async () => {
      await admin.query("DELETE FROM audit_event WHERE event_type IN ($1,$2)", [
        CENSUS_EVENT,
        ELEVATED_EVENT,
      ]);
    });

    it("runs as the NOBYPASSRLS app role, and the other tenant's rows exist for a role that bypasses RLS", async () => {
      const who = (await handle.db.execute(
        sql`SELECT current_user AS who, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`,
      )) as unknown as { rows: Array<{ who: string; rolsuper: boolean; rolbypassrls: boolean }> };
      expect(who.rows[0]).toEqual({ who: "chartwarden_app", rolsuper: false, rolbypassrls: false });
      // Without RLS the other tenant's patient is there: the isolation below is the policy's doing.
      const seen = await admin.query("SELECT organization_id FROM patient WHERE id = $1", [
        patientOf.B1,
      ]);
      expect(seen.rows[0].organization_id).toBe(ORG_B);
    });

    describe("admission census — computed age, never a date of birth", () => {
      it("ALLOW: an org-wide role with admission.read lists its own org's census with whole-year ages", async () => {
        const res = await census(U_ORG_WIDE_A, orgWide);
        expect(res.statusCode).toBe(200);
        const items = res.json().items as CensusItem[];
        const byPatient = new Map(items.map((i) => [i.patientId, i]));
        expect([...byPatient.keys()].sort()).toEqual([patientOf.A1, patientOf.A2].sort());
        expect(byPatient.get(patientOf.A1)?.patientAgeYears).toBe(AGE_A1);
        expect(byPatient.get(patientOf.A2)?.patientAgeYears).toBe(AGE_A2);
        expect(byPatient.get(patientOf.A1)?.patient).toEqual({
          id: patientOf.A1,
          firstName: "PatA1",
          lastName: "Census",
          mrn: "MRN-AC06-A1",
        });
      });

      it("MINIMUM-NECESSARY: no date of birth leaves the census, as a key or as a value", async () => {
        const res = await census(U_ORG_WIDE_A, orgWide);
        expect(res.statusCode).toBe(200);
        for (const key of ["A1", "A2", "B1"]) expect(res.body).not.toContain(dobOf[key] as string);
        const keys: string[] = [];
        const walk = (node: unknown): void => {
          if (Array.isArray(node)) {
            for (const element of node) walk(element);
            return;
          }
          if (node && typeof node === "object")
            for (const [k, v] of Object.entries(node)) {
              keys.push(k);
              walk(v);
            }
        };
        walk(res.json());
        expect(keys.filter((k) => /dob|birth/i.test(k))).toEqual([]);
        expect(keys).toContain("patientAgeYears");
      });

      it("CASELOAD: a non-org-wide role sees only its open caseload, with that patient's age", async () => {
        const res = await census(U_RN_A, { roles: ["rn"] });
        expect(res.statusCode).toBe(200);
        const items = res.json().items as CensusItem[];
        // A2's assignment ended: the patient and the age stay out.
        expect(items.map((i) => i.patientId)).toEqual([patientOf.A1]);
        expect(items[0]?.patientAgeYears).toBe(AGE_A1);
        expect(res.body).not.toContain(patientOf.A2 as string);
      });

      it("CASELOAD: a non-org-wide role with nobody on its caseload reads an empty census", async () => {
        const res = await census(U_RN_EMPTY_A, { roles: ["rn"] });
        expect(res.statusCode).toBe(200);
        expect(res.json().items).toEqual([]);
      });

      it("DENY wrong role: an org-wide role without the admission.read grant is 403 and reads nothing", async () => {
        const res = await census(U_NO_GRANT_A, orgWide);
        expect(res.statusCode).toBe(403);
        expect(await auditRows(ORG_A, CENSUS_EVENT)).toHaveLength(0);
      });

      it("DENY missing attribute: no organization context and no session at all are 401 and read nothing", async () => {
        const noOrg = await census(U_ORG_WIDE_A, { org: null, ...orgWide });
        const noSession = await census(null);
        expect(noOrg.statusCode).toBe(401);
        expect(noSession.statusCode).toBe(401);
        expect(await auditRows(ORG_A, CENSUS_EVENT)).toHaveLength(0);
        expect(await auditRows(ORG_B, CENSUS_EVENT)).toHaveLength(0);
      });

      it("DENY wrong tenant: a grant held in one org does not carry to another (the per-org grant store; the ISOLATION cases carry the tenant proof)", async () => {
        const res = await census(U_ORG_WIDE_A, { org: ORG_B, ...orgWide });
        expect(res.statusCode).toBe(403);
        for (const org of [ORG_A, ORG_B])
          expect(await auditRows(org, CENSUS_EVENT)).toHaveLength(0);
      });

      it("ISOLATION: each tenant's census holds only its own patients, in both directions", async () => {
        const fromB = await census(U_ORG_WIDE_B, { org: ORG_B, ...orgWide });
        expect(fromB.statusCode).toBe(200);
        const itemsB = fromB.json().items as CensusItem[];
        expect(itemsB.map((i) => i.patientId)).toEqual([patientOf.B1]);
        expect(itemsB[0]?.patientAgeYears).toBe(AGE_B1);
        for (const key of ["A1", "A2"]) expect(fromB.body).not.toContain(patientOf[key] as string);

        const fromA = await census(U_ORG_WIDE_A, orgWide);
        expect(fromA.body).not.toContain(patientOf.B1 as string);
      });

      it("PREDICATE AND RLS: the age and identity reads return nothing across tenants; with the predicate naming the other org, the policy alone empties the result, and with the right org, the predicate alone does", async () => {
        const ids = [patientOf.A1, patientOf.A2, patientOf.B1] as string[];
        const ages = (txOrg: string, literalOrg: string) =>
          withOrgContext(handle.db, { organizationId: txOrg, userId: "" }, (tx) =>
            patientAgeYearsInTx(tx, literalOrg, ids),
          );
        const identities = (txOrg: string, literalOrg: string) =>
          withOrgContext(handle.db, { organizationId: txOrg, userId: "" }, (tx) =>
            patientAdmissionIdentitiesInTx(tx, literalOrg, ids),
          );

        expect(Object.fromEntries(await ages(ORG_A, ORG_A))).toEqual({
          [patientOf.A1 as string]: AGE_A1,
          [patientOf.A2 as string]: AGE_A2,
        });
        expect(Object.fromEntries(await ages(ORG_B, ORG_B))).toEqual({
          [patientOf.B1 as string]: AGE_B1,
        });
        // The SQL predicate names one org, the transaction is the other's: the policy alone empties the result.
        expect((await ages(ORG_A, ORG_B)).size).toBe(0);
        expect((await ages(ORG_B, ORG_A)).size).toBe(0);
        expect([...(await identities(ORG_A, ORG_A)).keys()].sort()).toEqual(
          [patientOf.A1, patientOf.A2].sort(),
        );
        expect((await identities(ORG_A, ORG_B)).size).toBe(0);
        expect((await identities(ORG_B, ORG_A)).size).toBe(0);
      });

      it("AUDIT: the census read lands one admission.list_viewed row in the caller's org, with the count and no DOB or age", async () => {
        const res = await census(U_ORG_WIDE_A, orgWide);
        expect(res.statusCode).toBe(200);

        const rows = await auditRows(ORG_A, CENSUS_EVENT);
        expect(rows).toHaveLength(1);
        const [row] = rows;
        expect(row?.actor).toBe(U_ORG_WIDE_A);
        expect(row?.resource_kind).toBe("admission");
        expect(row?.outcome).toBe("success");
        expect(row?.context.count).toBe(2);
        // The unfiltered census names no single patient: the row is a count, not an attribution.
        expect(row?.context.patientId).toBeUndefined();
        const serialized = JSON.stringify(row?.context);
        for (const key of ["A1", "A2"]) expect(serialized).not.toContain(dobOf[key] as string);
        expect(serialized).not.toMatch(/dob|birth|ageYears/i);
        // The read is accounted in the caller's tenant only…
        expect(await auditRows(ORG_B, CENSUS_EVENT)).toHaveLength(0);

        // …and the other tenant's own read lands in its own log, never in A's.
        const fromB = await census(U_ORG_WIDE_B, { org: ORG_B, ...orgWide });
        expect(fromB.statusCode).toBe(200);
        expect(await auditRows(ORG_B, CENSUS_EVENT)).toHaveLength(1);
        expect(await auditRows(ORG_A, CENSUS_EVENT)).toHaveLength(1);
      });

      it("AUDIT: a census narrowed to one patient discloses that patient, so the read is accounted against them (who-touched-this-chart)", async () => {
        const res = await get(
          `/api/v1/admissions?patientId=${patientOf.A1}`,
          U_ORG_WIDE_A,
          orgWide,
        );
        expect(res.statusCode).toBe(200);
        expect((res.json().items as CensusItem[]).map((i) => i.patientId)).toEqual([patientOf.A1]);

        const rows = await auditRows(ORG_A, CENSUS_EVENT);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.context.patientId).toBe(patientOf.A1);
        expect(rows[0]?.context.count).toBe(1);

        // The per-patient access history (the accounting join on context.patientId) lists the census view…
        const access = await get(`/api/v1/audit/patients/${patientOf.A1}/access`, U_ORG_WIDE_A);
        expect(access.statusCode).toBe(200);
        const seen = (
          access.json().items as Array<{ eventType: string; actorUserId: string | null }>
        ).filter((e) => e.eventType === CENSUS_EVENT);
        expect(seen).toEqual([expect.objectContaining({ actorUserId: U_ORG_WIDE_A })]);
        // …and the other patient's history shows nothing of it.
        const other = await get(`/api/v1/audit/patients/${patientOf.A2}/access`, U_ORG_WIDE_A);
        expect(
          (other.json().items as Array<{ eventType: string }>).filter(
            (e) => e.eventType === CENSUS_EVENT,
          ),
        ).toEqual([]);
      });

      it("AUDIT: the patient id is accounted in one spelling, so a capitalised ?patientId= cannot hide the read from the patient's history", async () => {
        const res = await get(
          `/api/v1/admissions?patientId=${(patientOf.A1 as string).toUpperCase()}`,
          U_ORG_WIDE_A,
          orgWide,
        );
        expect(res.statusCode).toBe(200);
        expect((res.json().items as CensusItem[]).map((i) => i.patientId)).toEqual([patientOf.A1]);

        const rows = await auditRows(ORG_A, CENSUS_EVENT);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.context.patientId).toBe(patientOf.A1);
        const access = await get(`/api/v1/audit/patients/${patientOf.A1}/access`, U_ORG_WIDE_A);
        expect(
          (access.json().items as Array<{ eventType: string }>).filter(
            (e) => e.eventType === CENSUS_EVENT,
          ),
        ).toHaveLength(1);
      });

      it("CASELOAD: a non-org-wide role asking for a patient outside its caseload gets an empty census, whatever the filter", async () => {
        const res = await get(`/api/v1/admissions?patientId=${patientOf.A2}`, U_RN_A, {
          roles: ["rn"],
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().items).toEqual([]);
      });
    });

    describe("audit search — actorName resolves only inside the caller's org", () => {
      const nameOf = (items: AuditItem[], key: string) =>
        items.find((i) => i.id === eventOf[key])?.actorName;
      const idsWithPrefix = (prefix: string) =>
        Object.entries(eventOf)
          .filter(([key]) => key.startsWith(prefix))
          .map(([, id]) => id)
          .sort();

      it("ALLOW: audit.read lists the org's events, naming each actor with a membership in that org", async () => {
        const res = await auditSearch(U_ORG_WIDE_A);
        expect(res.statusCode).toBe(200);
        const items = res.json().items as AuditItem[];
        expect(items.map((i) => i.id).sort()).toEqual(idsWithPrefix("a-"));
        expect(nameOf(items, "a-member")).toBe("Ada Actor");
        // No display name on file: the username stands in, never the email.
        expect(nameOf(items, "a-username")).toBe("actor-two");
        expect(nameOf(items, "a-both")).toBe("Bo Both");
        expect(res.body).not.toContain("@ac06.test");
      });

      it("MINIMUM-NECESSARY: an actor of another tenant, of no tenant, or the system is never named", async () => {
        const res = await auditSearch(U_ORG_WIDE_A);
        const items = res.json().items as AuditItem[];
        expect(nameOf(items, "a-other-tenant-actor")).toBeNull();
        expect(nameOf(items, "a-no-member-actor")).toBeNull();
        expect(nameOf(items, "a-system")).toBeNull();
        // A member with neither a name nor a username has nothing to show: no name, and never the email in its place.
        expect(nameOf(items, "a-nameless")).toBeNull();
        // The row is still listed (the id is the org's own fact); only the name is withheld.
        expect(items.find((i) => i.id === eventOf["a-other-tenant-actor"])?.actorUserId).toBe(
          ACT_B_ONLY,
        );
        for (const leaked of ["Bea Otherorg", "Nia Nomember"])
          expect(res.body).not.toContain(leaked);
      });

      it("ISOLATION: the other tenant's log names its own members and withholds A-only actors, in both directions", async () => {
        const res = await auditSearch(U_ORG_WIDE_B, { org: ORG_B });
        expect(res.statusCode).toBe(200);
        const items = res.json().items as AuditItem[];
        expect(items.map((i) => i.id).sort()).toEqual(idsWithPrefix("b-"));
        expect(items.every((i) => i.organizationId === ORG_B)).toBe(true);
        expect(nameOf(items, "b-member")).toBe("Bea Otherorg");
        expect(nameOf(items, "b-both")).toBe("Bo Both");
        // A member of A is no member of B: B reads no name for an A-only actor.
        expect(nameOf(items, "b-a-only-actor")).toBeNull();
        expect(res.body).not.toContain("Ada Actor");
      });

      it("ISOLATION: a filter on another tenant's actor or event id surfaces none of that tenant's rows", async () => {
        const byActor = await auditSearch(U_ORG_WIDE_A, { query: `actorUserId=${ACT_B_ONLY}` });
        expect((byActor.json().items as AuditItem[]).map((i) => i.id)).toEqual([
          eventOf["a-other-tenant-actor"],
        ]);

        const own = await get(`/api/v1/audit/events/${eventOf["a-member"]}`, U_ORG_WIDE_A);
        expect(own.statusCode).toBe(200);
        const crossFromA = await get(`/api/v1/audit/events/${eventOf["b-member"]}`, U_ORG_WIDE_A);
        expect(crossFromA.statusCode).toBe(404);
        const crossFromB = await get(`/api/v1/audit/events/${eventOf["a-member"]}`, U_ORG_WIDE_B, {
          org: ORG_B,
        });
        expect(crossFromB.statusCode).toBe(404);
      });

      it("DENY wrong role: a member without audit.read is 403", async () => {
        for (const asUser of [U_NO_GRANT_A, U_RN_A])
          expect((await auditSearch(asUser, orgWide)).statusCode).toBe(403);
      });

      it("DENY missing attribute: no organization context and no session are 401", async () => {
        expect((await auditSearch(U_ORG_WIDE_A, { org: null })).statusCode).toBe(401);
        expect((await auditSearch(null)).statusCode).toBe(401);
      });

      it("DENY wrong tenant: a grant held in one org does not carry to another (the per-org grant store; the ISOLATION cases carry the tenant proof)", async () => {
        expect((await auditSearch(U_ORG_WIDE_A, { org: ORG_B })).statusCode).toBe(403);
      });

      it("AUDIT: a routine read leaves no meta-event; an elevated (platform-role) read lands audit.elevated_access", async () => {
        const routine = await auditSearch(U_ORG_WIDE_A, orgWide);
        expect(routine.statusCode).toBe(200);
        expect(await auditRows(ORG_A, ELEVATED_EVENT)).toHaveLength(0);

        const elevated = await auditSearch(U_PLATFORM_A, { roles: ["platform_support"] });
        expect(elevated.statusCode).toBe(200);
        const rows = await auditRows(ORG_A, ELEVATED_EVENT);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.actor).toBe(U_PLATFORM_A);
        expect(rows[0]?.resource_kind).toBe("audit_event");
        expect(rows[0]?.severity).toBe("warn");
        expect(rows[0]?.context.query).toBe("GET /api/v1/audit/events");
        // The meta-event is in the reader's tenant only.
        expect(await auditRows(ORG_B, ELEVATED_EVENT)).toHaveLength(0);
      });
    });

    describe("patient write-audit image — identifying columns scrubbed at write time (migration 1592)", () => {
      // Synthetic values, each distinctive enough to be searched for as text anywhere in an audit row.
      const NEW = {
        mrn: "MRN-AC06-SCRUB1",
        first: "Scrubfirst",
        middle: "Scrubmid",
        last: "Scrublast",
        suffix: "SCRUBSFX",
        dob: "1944-03-05",
        gender: "GI-SCRUB-1",
        orientation: "SO-SCRUB-1",
        pronouns: "PR-SCRUB-1",
        marital: "MS-SCRUB-1",
        race: "RACE-SCRUB-1",
        ethnicity: "ETH-SCRUB-1",
      } as const;
      const UPDATED_DOB = "1944-03-06";
      const UPDATED_MARITAL = "MS-SCRUB-2";
      const DECEASED_ON = "2026-11-20";
      const SENSITIVE_UPDATE = { gender: "GI-SCRUB-2", race: "RACE-SCRUB-2" } as const;
      const LEGACY = { mrn: "MRN-AC06-LEGACY1", dob: "1931-07-08", race: "RACE-LEGACY-1" } as const;
      /** Every value written for the new patient, as text: none may appear in any audit row. */
      const RAW_VALUES = [
        ...Object.values(NEW),
        ...Object.values(SENSITIVE_UPDATE),
        UPDATED_DOB,
        UPDATED_MARITAL,
        DECEASED_ON,
      ] as string[];
      const SCRUBBED_COLUMNS: readonly string[] = M5_AUDIT_DENYLIST.patient;
      /** The sensitive-category columns: a change to one is reported as the single token, never by column name. */
      const SENSITIVE_COLUMNS = [
        "gender_identity_code",
        "sexual_orientation_code",
        "pronouns_code",
        "marital_status_code",
        "race_codes",
        "ethnicity_codes",
      ] as const;
      const SENSITIVE_TOKEN = "sensitive_demographics";

      let patientId: string;
      let throwawayId: string;
      let legacyPatientId: string;
      let legacyEventId: string;
      let nonScrubbedUpdateRef: string;

      type ImageRow = {
        id: string;
        org: string;
        actor: string | null;
        event_type: string;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
        context: Record<string, unknown>;
      };
      const imageRows = async (id: string): Promise<ImageRow[]> =>
        (
          await admin.query(
            `SELECT id::text AS id, organization_id::text AS org, actor_user_id::text AS actor, event_type,
                    before, after, context
               FROM audit_event WHERE resource_kind = 'patient' AND resource_id = $1 ORDER BY created_at, id`,
            [id],
          )
        ).rows;
      const textOf = (row: ImageRow) => JSON.stringify([row.before, row.after, row.context]);
      type AppTx = Parameters<Parameters<typeof handle.db.transaction>[0]>[0];
      const asApp = <T>(org: string, userId: string, fn: (tx: AppTx) => Promise<T>): Promise<T> =>
        withOrgContext(handle.db, { organizationId: org, userId }, fn);

      beforeAll(async () => {
        // A patient written through the real app role in tenant A: insert, then an update that moves two named scrubbed
        // columns and one sensitive-category column, then one that moves only sensitive-category columns, then one that
        // moves only a column that is not scrubbed.
        const inserted = await asApp(ORG_A, U_ORG_WIDE_A, async (tx) => {
          const res = (await tx.execute(
            sql`INSERT INTO patient (organization_id, mrn, legal_first_name, legal_middle_name, legal_last_name,
                  legal_name_suffix, dob, sex_assigned_at_birth, gender_identity_code, sexual_orientation_code,
                  pronouns_code, marital_status_code, race_codes, ethnicity_codes, status)
                VALUES (${ORG_A}::uuid, ${NEW.mrn}, ${NEW.first}, ${NEW.middle}, ${NEW.last}, ${NEW.suffix},
                  ${NEW.dob}::date, 'F', ${NEW.gender}, ${NEW.orientation}, ${NEW.pronouns}, ${NEW.marital},
                  ARRAY[${NEW.race}]::text[], ARRAY[${NEW.ethnicity}]::text[], 'active') RETURNING id`,
          )) as unknown as { rows: Array<{ id: string }> };
          return res.rows[0]?.id as string;
        });
        patientId = inserted;
        await asApp(ORG_A, U_ORG_WIDE_A, (tx) =>
          tx.execute(
            sql`UPDATE patient SET dob = ${UPDATED_DOB}::date, marital_status_code = ${UPDATED_MARITAL},
                  deceased_date = ${DECEASED_ON}::date WHERE id = ${patientId}::uuid`,
          ),
        );
        await asApp(ORG_A, U_ORG_WIDE_A, (tx) =>
          tx.execute(
            sql`UPDATE patient SET gender_identity_code = ${SENSITIVE_UPDATE.gender},
                  race_codes = ARRAY[${SENSITIVE_UPDATE.race}]::text[] WHERE id = ${patientId}::uuid`,
          ),
        );
        nonScrubbedUpdateRef = "c0000000-0000-4000-8000-0000000ac0cc";
        await asApp(ORG_A, U_ORG_WIDE_A, (tx) =>
          tx.execute(
            sql`UPDATE patient SET npp_acknowledgment_doc_ref = ${nonScrubbedUpdateRef}::uuid
                 WHERE id = ${patientId}::uuid`,
          ),
        );

        // A throwaway patient inserted and deleted (the app role has no DELETE; the trigger covers every role).
        throwawayId = (
          await admin.query(
            `INSERT INTO patient (organization_id, mrn, legal_first_name, legal_last_name, dob, sex_assigned_at_birth)
             VALUES ($1,'MRN-AC06-GONE1','Gonefirst','Gonelast','1950-05-05','M') RETURNING id::text AS id`,
            [ORG_A],
          )
        ).rows[0].id;
        await admin.query("DELETE FROM patient WHERE id = $1", [throwawayId]);

        // A pre-1592 row: what the OLD trigger wrote for a patient update (the three legal names scrubbed, every other
        // column raw). It is written as the superuser, because the app role cannot touch audit_event by design.
        legacyPatientId = (
          await admin.query(
            `INSERT INTO patient (organization_id, mrn, legal_first_name, legal_last_name, dob, sex_assigned_at_birth,
                                  race_codes, legal_name_suffix, status)
             VALUES ($1,$2,'Legacyfirst','Legacylast',$3,'F',ARRAY[$4]::text[],'LEGSFX','active') RETURNING id::text AS id`,
            [ORG_A, LEGACY.mrn, LEGACY.dob, LEGACY.race],
          )
        ).rows[0].id;
        const oldImage = (
          await admin.query(
            `SELECT audit_scrub(to_jsonb(p), ARRAY['legal_first_name','legal_middle_name','legal_last_name'])::text AS img
               FROM patient p WHERE p.id = $1`,
            [legacyPatientId],
          )
        ).rows[0].img as string;
        legacyEventId = (
          await admin.query(
            `INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind,
               resource_id, outcome, severity, before, after, context, correlation_id, retention_class)
             VALUES ($1,NULL,'system','patient.update','patient',$2,'success','info',$3::jsonb,$3::jsonb,
               '{}'::jsonb,'corr-ac06-legacy','compliance') RETURNING id::text AS id`,
            [ORG_A, legacyPatientId, oldImage],
          )
        ).rows[0].id;
      }, 120_000);

      it("AT REST: an insert through the app role writes an image with no identifying value, and every scrubbed column is the marker", async () => {
        const [insert] = (await imageRows(patientId)).filter(
          (r) => r.event_type === "patient.insert",
        );
        expect(insert).toBeDefined();
        expect(insert?.org).toBe(ORG_A);
        expect(insert?.actor).toBe(U_ORG_WIDE_A);
        expect(insert?.before).toBeNull();
        for (const column of SCRUBBED_COLUMNS)
          expect(insert?.after?.[column], `after.${column}`).toBe(SCRUB_MARKER);
        // Non-identifying columns stay readable: the image still says which patient, which tenant, what state.
        expect(insert?.after).toMatchObject({
          id: patientId,
          organization_id: ORG_A,
          status: "active",
        });
        const text = textOf(insert as ImageRow);
        for (const value of RAW_VALUES) expect(text).not.toContain(value);
        // An insert has no old row to compare: no changed-column list.
        expect(insert?.context.changed_scrubbed_columns).toBeUndefined();
      });

      it("AT REST: an update scrubs both images and records, by name only, which scrubbed columns changed", async () => {
        const updates = (await imageRows(patientId)).filter(
          (r) => r.event_type === "patient.update",
        );
        expect(updates).toHaveLength(3);
        const [identifying, sensitiveOnly, plain] = updates as [ImageRow, ImageRow, ImageRow];
        for (const row of updates)
          for (const column of SCRUBBED_COLUMNS) {
            expect(row.before?.[column], `before.${column}`).toBe(SCRUB_MARKER);
            expect(row.after?.[column], `after.${column}`).toBe(SCRUB_MARKER);
          }
        // What moved, sorted, never a value and never a hash: the identity-integrity columns by name; a change to any
        // sensitive-category column (marital status here) is the single token, whichever columns they were.
        expect(identifying.context.changed_scrubbed_columns).toEqual([
          "deceased_date",
          "dob",
          SENSITIVE_TOKEN,
        ]);
        expect(sensitiveOnly.context.changed_scrubbed_columns).toEqual([SENSITIVE_TOKEN]);
        expect(plain.context.changed_scrubbed_columns).toEqual([]);
        // The log never tells an audit reader WHICH sensitive attribute changed: no such column name is in any context.
        for (const row of updates)
          for (const column of SENSITIVE_COLUMNS)
            expect(JSON.stringify(row.context), column).not.toContain(column);
        // The columns that are not scrubbed keep their diff: the last update moved only the document reference.
        expect(plain.before?.npp_acknowledgment_doc_ref).toBeNull();
        expect(plain.after?.npp_acknowledgment_doc_ref).toBe(nonScrubbedUpdateRef);
        // The existing context keys are intact.
        expect(identifying.context).toHaveProperty("provider_entity_id");
        expect(identifying.context).toHaveProperty("location_id");
        for (const row of updates) {
          expect(row.org).toBe(ORG_A);
          expect(row.actor).toBe(U_ORG_WIDE_A);
          for (const value of RAW_VALUES) expect(textOf(row)).not.toContain(value);
        }
      });

      it("AT REST: a delete writes the old image scrubbed and no new one", async () => {
        const rows = await imageRows(throwawayId);
        expect(rows.map((r) => r.event_type)).toEqual(["patient.insert", "patient.delete"]);
        const [, removed] = rows as [ImageRow, ImageRow];
        expect(removed.after).toBeNull();
        for (const column of SCRUBBED_COLUMNS)
          expect(removed.before?.[column], `before.${column}`).toBe(SCRUB_MARKER);
        expect(removed.before).toMatchObject({ id: throwawayId, organization_id: ORG_A });
        for (const row of rows)
          for (const value of ["MRN-AC06-GONE1", "Gonefirst", "Gonelast", "1950-05-05"])
            expect(textOf(row)).not.toContain(value);
        expect(removed.context.changed_scrubbed_columns).toBeUndefined();
      });

      it("AT REST: no audit row of a patient written after the migration holds a raw identifying value, in its before, after, context or correlation id", async () => {
        const probe = (value: string) =>
          admin.query(
            `SELECT count(*)::int AS n FROM audit_event WHERE resource_kind = 'patient' AND resource_id = $1
               AND (before::text LIKE '%' || $2 || '%' OR after::text LIKE '%' || $2 || '%'
                    OR context::text LIKE '%' || $2 || '%' OR correlation_id LIKE '%' || $2 || '%')`,
            [patientId, value],
          );
        for (const value of RAW_VALUES) expect((await probe(value)).rows[0].n).toBe(0);
        // The probe finds a value where one is: the pre-1592 row below holds its MRN raw (the control for the zero counts).
        const control = await admin.query(
          "SELECT after->>'mrn' AS mrn, after->>'dob' AS dob FROM audit_event WHERE id = $1",
          [legacyEventId],
        );
        expect(control.rows[0]).toEqual({ mrn: LEGACY.mrn, dob: LEGACY.dob });
      });

      it("READ API: the new rows return no identifying value, the scrubbed columns read blank, and the changed-column names reach the reader", async () => {
        const list = await get(`/api/v1/audit/events?patientId=${patientId}`, U_ORG_WIDE_A);
        expect(list.statusCode).toBe(200);
        const items = list.json().items as Array<{
          id: string;
          eventType: string;
          before: Record<string, unknown> | null;
          after: Record<string, unknown> | null;
          context: Record<string, unknown>;
        }>;
        expect(items.map((i) => i.eventType).sort()).toEqual([
          "patient.insert",
          "patient.update",
          "patient.update",
          "patient.update",
        ]);
        for (const value of RAW_VALUES) expect(list.body).not.toContain(value);
        // The context a reader gets back names no sensitive attribute: only the identity-integrity names and the one token.
        expect(JSON.stringify(items.map((i) => i.context))).not.toMatch(
          /gender_identity|sexual_orientation|pronouns|marital_status|race_codes|ethnicity_codes/,
        );
        for (const item of items)
          for (const column of SCRUBBED_COLUMNS) {
            if (item.before) expect(item.before[column], `before.${column}`).toBe("[REDACTED]");
            expect(item.after?.[column], `after.${column}`).toBe("[REDACTED]");
          }
        const moved = items
          .filter((i) => i.eventType === "patient.update")
          .map((i) => i.context.changed_scrubbed_columns);
        expect(moved).toContainEqual(["deceased_date", "dob", SENSITIVE_TOKEN]);
        expect(moved).toContainEqual([SENSITIVE_TOKEN]);
        expect(moved).toContainEqual([]);

        const [first] = items;
        const detail = await get(`/api/v1/audit/events/${first?.id}`, U_ORG_WIDE_A);
        expect(detail.statusCode).toBe(200);
        for (const value of RAW_VALUES) expect(detail.body).not.toContain(value);
      });

      it("READ API: a row written BEFORE the migration still holds its values at rest, and the read API blanks every one, in the list and by id", async () => {
        // At rest the old row is untouched (the log is append-only; the migration does not rewrite it).
        const rest = await admin.query(
          "SELECT before->>'mrn' AS mrn, after->>'dob' AS dob, after->'race_codes' AS race, after->>'legal_name_suffix' AS sfx FROM audit_event WHERE id = $1",
          [legacyEventId],
        );
        expect(rest.rows[0]).toEqual({
          mrn: LEGACY.mrn,
          dob: LEGACY.dob,
          race: [LEGACY.race],
          sfx: "LEGSFX",
        });

        const list = await get(`/api/v1/audit/events?patientId=${legacyPatientId}`, U_ORG_WIDE_A);
        expect(list.statusCode).toBe(200);
        const [item] = (list.json().items as Array<{ id: string }>).filter(
          (i) => i.id === legacyEventId,
        );
        expect(item).toBeDefined();
        const detail = await get(`/api/v1/audit/events/${legacyEventId}`, U_ORG_WIDE_A);
        expect(detail.statusCode).toBe(200);
        for (const body of [list.body, detail.body]) {
          for (const value of [LEGACY.mrn, LEGACY.dob, LEGACY.race, "LEGSFX"])
            expect(body).not.toContain(value);
        }
        const image = detail.json() as {
          before: Record<string, unknown>;
          after: Record<string, unknown>;
        };
        for (const side of [image.before, image.after]) {
          for (const column of SCRUBBED_COLUMNS) expect(side[column], column).toBe("[REDACTED]");
          // Not identifying, so still readable.
          expect(side).toMatchObject({
            id: legacyPatientId,
            organization_id: ORG_A,
            status: "active",
          });
        }
      });

      it("ISOLATION: another tenant reads none of this patient's images through the API, and its own audit read sees no row of them", async () => {
        const list = await get("/api/v1/audit/events?resourceKind=patient", U_ORG_WIDE_B, {
          org: ORG_B,
        });
        expect(list.statusCode).toBe(200);
        const items = list.json().items as Array<{ organizationId: string; resourceId: string }>;
        expect(items.length).toBeGreaterThan(0); // B has its own patient's images: the control for "sees nothing of A's"
        expect(items.every((i) => i.organizationId === ORG_B)).toBe(true);
        for (const id of [patientId, legacyPatientId, throwawayId])
          expect(list.body).not.toContain(id);
        for (const value of [...RAW_VALUES, LEGACY.mrn, LEGACY.dob])
          expect(list.body).not.toContain(value);

        const own = (await imageRows(patientId))[0] as ImageRow;
        const cross = await get(`/api/v1/audit/events/${own.id}`, U_ORG_WIDE_B, { org: ORG_B });
        expect(cross.statusCode).toBe(404);
        const crossLegacy = await get(`/api/v1/audit/events/${legacyEventId}`, U_ORG_WIDE_B, {
          org: ORG_B,
        });
        expect(crossLegacy.statusCode).toBe(404);

        // RLS alone (the app role, the table, no route): the image rows exist for tenant A and not for tenant B.
        const countFor = (org: string) =>
          asApp(org, "", async (tx) => {
            const res = (await tx.execute(
              sql`SELECT count(*)::int AS n FROM audit_event WHERE resource_id = ${patientId}::uuid`,
            )) as unknown as { rows: Array<{ n: number }> };
            return res.rows[0]?.n as number;
          });
        expect(await countFor(ORG_A)).toBe(4); // the insert and the three updates
        expect(await countFor(ORG_B)).toBe(0);
      });

      it("ISOLATION: another tenant's session cannot write the patient, and a refused write leaves no image", async () => {
        const before = (await imageRows(patientId)).length;
        const patientAudits = async () =>
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM audit_event WHERE resource_kind = 'patient' AND event_type LIKE 'patient.%'",
            )
          ).rows[0].n as number;
        const auditsBefore = await patientAudits();
        // An UPDATE under the other tenant's context matches no row (the policy hides it), so the row trigger never fires.
        const touched = await asApp(ORG_B, U_ORG_WIDE_B, async (tx) => {
          const res = (await tx.execute(
            sql`UPDATE patient SET dob = '1900-01-01'::date WHERE id = ${patientId}::uuid RETURNING id`,
          )) as unknown as { rows: unknown[] };
          return res.rows.length;
        });
        expect(touched).toBe(0);
        expect((await imageRows(patientId)).length).toBe(before);
        // An INSERT naming tenant A from tenant B's context fails the policy's WITH CHECK, and its transaction (the audit
        // row the trigger would write included) rolls back: the patient does not exist and no image of it does.
        await expect(
          asApp(ORG_B, U_ORG_WIDE_B, (tx) =>
            tx.execute(
              sql`INSERT INTO patient (organization_id, mrn, legal_first_name, legal_last_name, dob, sex_assigned_at_birth)
                  VALUES (${ORG_A}::uuid, 'MRN-AC06-XTENANT', 'Crossfirst', 'Crosslast', '1960-06-06'::date, 'F')`,
            ),
          ),
        ).rejects.toThrow();
        const stray = await admin.query(
          "SELECT count(*)::int AS n FROM patient WHERE mrn = 'MRN-AC06-XTENANT'",
        );
        expect(stray.rows[0].n).toBe(0);
        expect(await patientAudits()).toBe(auditsBefore);
        // Every image of the patient is in its own tenant's log and no other.
        const strays = await admin.query(
          "SELECT count(*)::int AS n FROM audit_event WHERE resource_id = ANY($1) AND organization_id <> $2",
          [[patientId, legacyPatientId, throwawayId], ORG_A],
        );
        expect(strays.rows[0].n).toBe(0);
      });

      it("SCOPE: migration 1592 rewrites audit_phi_write_patient() and nothing else; the hardened settings, owner and every other audit function and trigger are identical", () => {
        expect(catalogBefore, "catalog snapshot before 1592").toBeDefined();
        expect(catalogAfter, "catalog snapshot after 1592").toBeDefined();
        const before = catalogBefore as AuditCatalog;
        const after = catalogAfter as AuditCatalog;
        expect(after.functions.map((f) => f.name)).toEqual(before.functions.map((f) => f.name));

        const others = (c: AuditCatalog) => c.functions.filter((f) => f.name !== PATIENT_FUNCTION);
        expect(others(after)).toEqual(others(before));
        // Every audit trigger, the patient one included, is the definition it was (the binding is restated, not changed).
        expect(after.triggers).toEqual(before.triggers);
        expect(before.triggers.some((t) => t.name === "trg_audit_patient")).toBe(true);

        const oldFn = before.functions.find((f) => f.name === PATIENT_FUNCTION);
        const newFn = after.functions.find((f) => f.name === PATIENT_FUNCTION);
        expect(oldFn).toBeDefined();
        expect(newFn?.def).not.toBe(oldFn?.def);
        expect(newFn?.owner).toBe(oldFn?.owner);
        expect(newFn?.definer).toBe(true);
        expect(newFn?.config).toBe(oldFn?.config);
        expect(newFn?.config).toContain("search_path=pg_catalog, public, pg_temp");
      });

      it("HASH CHAIN: rows written by the new trigger are sealed and verify as `match`, and an out-of-band edit of one is detected", async () => {
        // The sealing job writes its own audit events in the current month, so the rows to seal are moved (as the
        // superuser, content untouched) to a closed month two back: what is sealed is the trigger's own output.
        const moved = await admin.query(
          `UPDATE audit_event
              SET created_at = (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '2 months'
                                + interval '10 days 10 hours') AT TIME ZONE 'UTC'
            WHERE organization_id = $1 AND resource_id = ANY($2)
        RETURNING to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month`,
          [ORG_A, [patientId, throwawayId]],
        );
        expect(moved.rowCount).toBe(6); // N1: insert + 3 updates; the throwaway: insert + delete
        const month = moved.rows[0].month as string;
        const deps = {
          db: handle.db,
          listOrgs: async () => [{ organizationId: ORG_A }],
          reader: createDbAuditChainReader(handle.db),
          alerts: { emit: async () => undefined },
          isHashChainEnabled: () => true,
          sampleSize: 10,
        };
        const { sealed } = await runSealPartitionsForOrg(deps, ORG_A);
        expect(sealed).toEqual([month]);
        const clean = await runIntegritySampleForOrg(deps, ORG_A);
        expect(clean.result).toBe("match");
        expect(clean.eventsHashed).toBe(6);

        // The control: the seal really covers the trigger's rows. Re-introduce one raw value out of band and it is caught.
        const victim = (await imageRows(patientId))[0] as ImageRow;
        await admin.query(
          "UPDATE audit_event SET after = after || jsonb_build_object('mrn', $2::text) WHERE id = $1",
          [victim.id, NEW.mrn],
        );
        await expect(runIntegritySampleForOrg(deps, ORG_A)).rejects.toThrow(/chain_hash_mismatch/);
      });
    });
  },
);
