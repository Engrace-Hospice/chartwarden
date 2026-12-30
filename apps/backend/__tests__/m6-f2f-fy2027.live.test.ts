/**
 * FY2027 hospice CoP — LIVE Postgres proof (real NOBYPASSRLS `chartwarden_app` role, real catalog-validating
 * outbox) of the face-to-face changes (docs/research/FY2027_HOSPICE_COP_RESEARCH.md §3–4):
 *
 *   · R-F2F-05 — `completeF2f` persists `encounter_location` and, for telehealth, the § 418.22(a)(4)(ii)(A)–(C)
 *     attestation (`telehealth_eligibility`, migration 0390); telehealth without the attestation and a
 *     disqualifying attestation are refused 422 and the row stays `scheduled`; the 0390 CHECK refuses an
 *     attestation on an in-person row.
 *   · R-F2F-06 — `attestF2f` accepts a linked M8 note signed by the performer on the encounter date (bound
 *     over M8's real `signedEncounterNoteForOrg`), persists `encounter_id` with no narrative; a note signed by
 *     someone else / unsigned / on another date is refused 422.
 *   · CR 14495 — `claimAssemblyRangeContextForOrg` returns a PENDING period's telehealth F2F (modality
 *     `telehealth`) for a claim range that covers the encounter date but not the period.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m6:f2f-fy2027:live
 * For a local PG without pgvector: also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  createInMemoryEffectivePermissionStore,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import { createDbClient } from "@chartwarden/db";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { registerAdmissionAbacPredicates } from "../src/modules/06-admission/abac-predicates";
import {
  createDbAdmissionAbacResolver,
  createDbAdmissionRouteService,
} from "../src/modules/06-admission/admission-route-service-db";
import { addCalendarDays } from "../src/modules/06-admission/certification/window-math";
import { buildM6F2fNoteAddendumConsumer } from "../src/modules/06-admission/outbox-consumers/m8-f2f-note-addendum";
import { orgToday } from "../src/modules/06-admission/readmission-service-db";
import { registerAdmissionRoutes } from "../src/modules/06-admission/routes/admission-routes";
import { SYSTEM_F2F_ACTOR } from "../src/modules/06-admission/routes/service";
import { claimAssemblyRangeContextForOrg } from "../src/modules/06-admission/seams/drizzle-store";
import {
  TELEHEALTH_F2F_POLICY_VERSION,
  type TelehealthEligibilityAttestation,
} from "../src/modules/06-admission/state-machines/f2f-attestation-rules";
import { signedEncounterNoteForOrg } from "../src/modules/08-encounters/seams/drizzle-store";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";
import { admitViaQualifiedReferral, registerM5IntakeSeams } from "./_m6-admit";
import { validatingM6Outbox } from "./_m6-outbox";

const F2F_ATTESTATION_NARRATIVE =
  "Face-to-face encounter performed by the hospice clinician; findings support a terminal prognosis of six months or less (GAP-022 fixture).";

const NARRATIVE_OK =
  "Metastatic non-small-cell lung cancer with progressive functional decline despite treatment; patient has elected comfort-focused care. The prognosis of six months or less is supported by serial decline in functional status, nutritional intake and symptom burden.";
const CTI_CLINICAL = {
  terminalDiagnosisIcd10: "C34.90",
  prognosisStatement:
    "Life expectancy of 6 months or less if the terminal illness runs its normal course.",
  narrative: NARRATIVE_OK,
  clinicalFindings: { ppsScore: 40, weightLossPercent6mo: 12, dyspneaAtRest: true },
};

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG_A = "11111111-1111-1111-1111-111111112027";
const ORG_B = "22222222-2222-2222-2222-222222222027";
const USER = "33333333-3333-3333-3333-333333332027";
const MD = "55555555-5555-5555-5555-555555552027";
const ATTENDING = "77777777-7777-7777-7777-777777772027";
const PROVIDER_ENTITY = "88888888-8888-8888-8888-888888882027";

const DRAFT = {
  electedProviderEntityId: PROVIDER_ENTITY,
  electedAttendingPhysicianId: ATTENDING,
  waiverAcknowledged: true,
} as const;
const SIGN = { signingPatientName: "Pat Patient", signingRole: "patient" } as const;

// Days from the ORG's today: the service refuses a future encounter by its local day, not UTC's.
const dayOffset = (offset: number): string => addCalendarDays(orgToday(), offset);

describe.skipIf(!DB_URL)(
  "FY2027 R-F2F-05/06 + CR 14495 range facts — LIVE Postgres (chartwarden_app role)",
  () => {
    let admin: Client;
    let handle: ReturnType<typeof createDbClient>;
    let svc: ReturnType<typeof createDbAdmissionRouteService>;

    async function resetSchema() {
      await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
      await admin.query("DROP SCHEMA IF EXISTS report_mv CASCADE");
      await admin.query("CREATE SCHEMA public");
      for (const r of [...ROLES, "report_writer"])
        await admin.query(
          `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
            `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
        );
    }
    async function applyMigrations() {
      const strip = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
      for (const f of readdirSync(MIGRATIONS_DIR)
        .filter((x) => x.endsWith(".sql"))
        .sort()) {
        let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
        if (strip) {
          sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "?vector"?.*$/gm, "-- (vector stripped)");
          sql = sql.replace(/\bvector\(\d+\)/g, "text");
          sql = sql.replace(/^.*USING hnsw \(.*$/gm, "-- (hnsw stripped)");
        }
        await admin.query(sql);
      }
    }

    /** Period-1 activation ceremony through production writes only. */
    async function activate(patientId = randomUUID()) {
      const { admissionId } = await admitViaQualifiedReferral(svc, admin, {
        hospicePhysicianId: MD,
        organizationId: ORG_A,
        actorUserId: USER,
        patientId,
      });
      const periodId = (await svc.listElectionPeriods(ORG_A, admissionId))?.[0]?.id as string;
      const nor = await svc.acknowledgeNor(
        ORG_A,
        admissionId,
        { deliveryMethod: "electronic_witnessed", acknowledgedByRole: "patient" },
        USER,
      );
      const es = await svc.draftElectionStatement(ORG_A, admissionId, periodId, DRAFT);
      await svc.signElection(ORG_A, es.id, es.version, USER, SIGN);
      const cti = await svc.draftCti(
        ORG_A,
        {
          electionPeriodId: periodId,
          hospiceMedicalDirectorId: MD,
          attendingPhysicianId: ATTENDING,
          ...CTI_CLINICAL,
          isRecert: false,
        },
        USER,
      );
      await svc.signCtiHospiceMd(ORG_A, cti.id, cti.version, USER);
      await svc.activateAdmission(ORG_A, admissionId, nor.version);
      return { admissionId, periodId, patientId };
    }

    /** Activate period 2 through production (recert, no F2F needed), then open PENDING period 3. */
    async function pending3() {
      const a = await activate();
      const p2 = await svc.createElectionPeriod(ORG_A, a.admissionId);
      const cti2 = await svc.draftCti(
        ORG_A,
        { electionPeriodId: p2.id, hospiceMedicalDirectorId: MD, ...CTI_CLINICAL, isRecert: true },
        USER,
      );
      await svc.signCtiHospiceMd(ORG_A, cti2.id, cti2.version, USER);
      const p3 = await svc.createElectionPeriod(ORG_A, a.admissionId);
      const cti3 = await svc.draftCti(
        ORG_A,
        { electionPeriodId: p3.id, hospiceMedicalDirectorId: MD, ...CTI_CLINICAL, isRecert: true },
        USER,
      );
      return { ...a, p2Id: p2.id, periodId: p3.id, cti: cti3 };
    }

    const schedule = async (periodId: string) =>
      svc.scheduleF2f(ORG_A, {
        admissionId: (
          await admin.query("SELECT admission_id FROM election_period WHERE id=$1", [periodId])
        ).rows[0].admission_id,
        electionPeriodId: periodId,
        scheduledClinicianId: USER,
        clinicianRole: "hospice_md",
        actor: SYSTEM_F2F_ACTOR,
      });
    const setStart = (periodId: string, start: string | null) =>
      admin.query("UPDATE election_period SET expected_start = $2 WHERE id=$1", [periodId, start]);
    const f2fRow = async (id: string) =>
      (
        await admin.query(
          `SELECT status, encounter_location::text AS loc, telehealth_eligibility AS te,
                encounter_id, attestation_narrative
           FROM face_to_face_encounter WHERE id=$1`,
          [id],
        )
      ).rows[0] as {
        status: string;
        loc: string | null;
        te: Record<string, unknown> | null;
        encounter_id: string | null;
        attestation_narrative: string | null;
      };
    const ELIGIBLE = {
      patientInMoratoriumArea: false,
      hospiceUnderEnhancedOversight: false,
      performerMedicareEnrolledOrOptedOut: true,
      audioVideoTwoWayRealTime: true,
      patientPresent: true,
      platformSource: "external",
      patientLocation: { setting: "patient_home", state: "OR" },
      performerNpi: "1234567893",
      performerEnrollmentBasis: "medicare_enrolled",
      performerEnrollmentVerifiedOn: "2026-06-01",
      oversightVerifiedOn: "2026-06-01",
    } as const;
    /** A telehealth completion as the performer (the scheduled clinician is USER). */
    const completeTelehealth = (
      f: { id: string; version: number },
      claim: TelehealthEligibilityAttestation | null = ELIGIBLE,
      actor: string = USER,
      organizationId: string = ORG_A,
    ) =>
      svc.completeF2f(
        organizationId,
        f.id,
        f.version,
        dayOffset(-1),
        { encounterLocation: "telehealth", telehealthEligibility: claim },
        actor,
      );

    let membershipUser = "";
    let membershipOther = "";
    /** A face-to-face note as M8 stores it: linked to one F2F row, with its modality and filled sections. */
    async function seedNote(note: {
      patientId: string;
      admissionId: string;
      membershipId: string;
      serviceDate: string;
      f2fId: string;
      signed?: boolean;
      type?: string;
      modality?: "in_person" | "video" | "telephonic";
      sections?: readonly string[];
      signedAt?: Date;
    }): Promise<string> {
      const signed = note.signed ?? true;
      const id = (
        await admin.query(
          `INSERT INTO encounter (organization_id, patient_id, admission_id, encounter_type, discipline,
           authored_by_membership_id, service_date, status, signed_at, vocab_version_id,
           face_to_face_encounter_id, visit_modality, visit_modality_confirmed_at, visit_modality_confirmed_by)
         VALUES ($1,$2,$3,$9::encounter_type,'md',$4,$5,$6::encounter_status,$7,
                 CASE WHEN $6 = 'draft' THEN NULL ELSE gen_random_uuid() END,
                 $8,$10::encounter_visit_modality,now(),$4) RETURNING id`,
          [
            ORG_A,
            note.patientId,
            note.admissionId,
            note.membershipId,
            note.serviceDate,
            signed ? "signed" : "draft",
            signed ? (note.signedAt ?? new Date()) : null,
            note.f2fId,
            note.type ?? "face_to_face",
            note.modality ?? "in_person",
          ],
        )
      ).rows[0].id as string;
      const sections = (note.sections ?? ["prognosis", "f2f_attestation"]).map((sectionId) => ({
        sectionId,
        entries: [],
        hasFreeText: true,
      }));
      await admin.query(
        `INSERT INTO hearthnote_selection (organization_id, encounter_id, template_key, template_version, selections)
         VALUES ($1,$2,'md_face_to_face','1',$3::jsonb)`,
        [ORG_A, id, JSON.stringify({ sections })],
      );
      return id;
    }

    beforeAll(async () => {
      admin = new Client({ connectionString: DB_URL });
      await admin.connect();
      await resetSchema();
      await applyMigrations();
      await admin.query(
        `INSERT INTO organization (id,slug,legal_name,display_name)
       VALUES ($1,'org-fy27a','A','A'), ($2,'org-fy27b','B','B')`,
        [ORG_A, ORG_B],
      );
      await admin.query(
        `INSERT INTO "user" (id,email,name) VALUES ($1,'fy27@x.test','Fy Performer'), ($2,'fy27-md@x.test',NULL), ($3,'fy27-att@x.test',NULL)`,
        [USER, MD, ATTENDING],
      );
      await admin.query(
        `INSERT INTO provider_entity (id,organization_id,legal_name,ccn,npi,tax_id_encrypted,fiscal_year_end)
         VALUES ($1,$2,'A Hospice','342027','2222222027','\\x00','12-31')`,
        [PROVIDER_ENTITY, ORG_A],
      );
      membershipUser = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [USER, ORG_A],
        )
      ).rows[0].id;
      membershipOther = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [MD, ORG_A],
        )
      ).rows[0].id;
      await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
      handle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
      registerM5IntakeSeams(handle.db);
      svc = createDbAdmissionRouteService(
        handle.db,
        validatingM6Outbox(),
        undefined,
        {
          async belongsToOrg(organizationId: string, providerEntityId: string) {
            const { rows } = await admin.query(
              "SELECT 1 FROM provider_entity WHERE id=$1 AND organization_id=$2",
              [providerEntityId, organizationId],
            );
            return rows.length > 0;
          },
        },
        undefined,
        undefined,
        undefined,
        {
          signedNoteFor: (orgId, encounterId) =>
            signedEncounterNoteForOrg(handle.db, orgId, encounterId),
        },
      );
    }, 180_000);

    afterAll(async () => {
      await handle?.close();
      if (admin) await admin.end();
    });

    describe("R-F2F-05 — telehealth modality on completion", () => {
      it("persists the dated version-2 evidence and keeps it after the source records change", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await completeTelehealth(f);
        const row = await f2fRow(f.id);
        expect(row.status).toBe("completed");
        expect(row.loc).toBe("telehealth");
        const { performerNpi, ...facts } = ELIGIBLE;
        expect(row.te).toMatchObject({
          ...facts,
          schemaVersion: 2,
          hospice: {
            organizationId: ORG_A,
            organizationLegalName: "A",
            providerEntityId: PROVIDER_ENTITY,
            providerLegalName: "A Hospice",
            ccn: "342027",
            npi: "2222222027",
          },
          performer: { userId: USER, name: "Fy Performer", role: "hospice_md", npi: performerNpi },
          policyVersion: TELEHEALTH_F2F_POLICY_VERSION,
          attestedByUserId: USER,
        });
        expect(typeof row.te?.attestedAt).toBe("string");
        const audit = await admin.query(
          "SELECT actor_user_id FROM audit_event WHERE resource_id = $1 AND event_type = 'f2f.update'",
          [f.id],
        );
        expect(audit.rows).toEqual([{ actor_user_id: USER }]);

        // D: captured at completion, never recomputed.
        const rename = async (user: string, hospice: string) => {
          await admin.query(`UPDATE "user" SET name = $2 WHERE id = $1`, [USER, user]);
          await admin.query("UPDATE provider_entity SET legal_name = $2 WHERE id = $1", [
            PROVIDER_ENTITY,
            hospice,
          ]);
        };
        await rename("Renamed Performer", "Renamed Hospice");
        expect((await f2fRow(f.id)).te).toEqual(row.te);
        await rename("Fy Performer", "A Hospice");
      });

      it("refuses a non-performer, another tenant, a missing fact and a nameless performer; row stays scheduled", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await expect(completeTelehealth(f, ELIGIBLE, MD)).rejects.toMatchObject({
          code: "F2F_INVALID_PERFORMER",
          statusCode: 422,
        });
        await expect(completeTelehealth(f, ELIGIBLE, USER, ORG_B)).rejects.toMatchObject({
          statusCode: 404,
        });
        const { audioVideoTwoWayRealTime: _av, ...noAudioVideo } = ELIGIBLE;
        await expect(completeTelehealth(f, noAudioVideo)).rejects.toMatchObject({
          code: "F2F_TELEHEALTH_EVIDENCE_REQUIRED",
          statusCode: 422,
        });
        await admin.query(`UPDATE "user" SET name = NULL WHERE id = $1`, [USER]);
        await expect(completeTelehealth(f)).rejects.toMatchObject({
          code: "F2F_TELEHEALTH_EVIDENCE_REQUIRED",
        });
        await admin.query(`UPDATE "user" SET name = 'Fy Performer' WHERE id = $1`, [USER]);
        expect(await f2fRow(f.id)).toMatchObject({ status: "scheduled", te: null });
      });

      it("persists an in-person location with no attestation", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await svc.completeF2f(ORG_A, f.id, f.version, dayOffset(-1), {
          encounterLocation: "patient_home",
          telehealthEligibility: null,
        });
        expect(await f2fRow(f.id)).toMatchObject({
          status: "completed",
          loc: "patient_home",
          te: null,
        });
      });

      it("refuses telehealth without the attestation, and with a disqualifying answer; row stays scheduled", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await expect(completeTelehealth(f, null)).rejects.toMatchObject({
          code: "F2F_TELEHEALTH_ATTESTATION_REQUIRED",
          statusCode: 422,
        });
        await expect(
          completeTelehealth(f, { ...ELIGIBLE, hospiceUnderEnhancedOversight: true }),
        ).rejects.toMatchObject({ code: "F2F_TELEHEALTH_NOT_PERMITTED", statusCode: 422 });
        expect((await f2fRow(f.id)).status).toBe("scheduled");
      });

      it("migration 0390's CHECK refuses an attestation on an in-person encounter", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await svc.completeF2f(ORG_A, f.id, f.version, dayOffset(-1), {
          encounterLocation: "patient_home",
          telehealthEligibility: null,
        });
        await expect(
          admin.query(
            `UPDATE face_to_face_encounter SET telehealth_eligibility = '{"x":1}'::jsonb WHERE id=$1`,
            [f.id],
          ),
        ).rejects.toThrow(/f2f_telehealth_eligibility_ck/);
      });
    });

    describe("R-F2F-06 — attestation via a linked signed clinical note", () => {
      async function completed() {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        const done = await svc.completeF2f(ORG_A, f.id, f.version, dayOffset(-1), {
          encounterLocation: "patient_home",
          telehealthEligibility: null,
        });
        return { ...p, f2fId: f.id, version: done.version };
      }

      const matching = (c: Awaited<ReturnType<typeof completed>>) => ({
        patientId: c.patientId,
        admissionId: c.admissionId,
        membershipId: membershipUser,
        serviceDate: dayOffset(-1),
        f2fId: c.f2fId,
      });
      const signedAtOf = async (id: string) =>
        (
          await admin.query(
            "SELECT attestation_signed_at FROM face_to_face_encounter WHERE id=$1",
            [id],
          )
        ).rows[0].attestation_signed_at as Date | null;

      it("a matching linked note attests with no narrative, at the note's signature time", async () => {
        const c = await completed();
        const signedAt = new Date(Date.now() - 3_600_000);
        const note = await seedNote({ ...matching(c), signedAt });
        const r = await svc.attestF2f(ORG_A, c.f2fId, c.version, USER, null, note, 0);
        expect(r.state).toBe("attested");
        expect(await f2fRow(c.f2fId)).toMatchObject({
          status: "attested",
          encounter_id: note,
          attestation_narrative: null,
        });
        expect(await signedAtOf(c.f2fId)).toEqual(signedAt);
      });

      it("a video note attests a telehealth encounter", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        const done = await completeTelehealth(f);
        const c = { ...p, f2fId: f.id, version: done.version };
        const note = await seedNote({ ...matching(c), modality: "video" });
        const r = await svc.attestF2f(ORG_A, c.f2fId, c.version, USER, null, note, 0);
        expect(r.state).toBe("attested");
      });

      const addAddendum = (encounterId: string) =>
        admin.query(
          `INSERT INTO encounter_addendum
             (organization_id, encounter_id, authored_by_membership_id, reason, status, signed_at)
           VALUES ($1,$2,$3,'Synthetic correction of the visit findings','signed',now())`,
          [ORG_A, encounterId, membershipUser],
        );
      const deliver = (organizationId: string, encounterId: string) =>
        buildM6F2fNoteAddendumConsumer({
          db: handle.db,
          outbox: validatingM6Outbox(),
          signedNotes: {
            signedNoteFor: (orgId, id) => signedEncounterNoteForOrg(handle.db, orgId, id),
          },
        }).handle({ organizationId, payload: { encounterId } });
      const heldFor = async (patientId: string) =>
        (
          await claimAssemblyRangeContextForOrg(handle.db, ORG_A, patientId, {
            from: dayOffset(-5),
            to: dayOffset(0),
          })
        )?.faceToFace.find((x) => x.electionPeriodSequence === 3)?.correctionHold;

      it("refuses the version shown before an addendum, then accepts the new one", async () => {
        const c = await completed();
        const note = await seedNote(matching(c));
        await addAddendum(note);
        await expect(
          svc.attestF2f(ORG_A, c.f2fId, c.version, USER, null, note, 0),
        ).rejects.toMatchObject({ code: "F2F_ATTESTATION_NOTE_STALE", statusCode: 409 });
        expect((await f2fRow(c.f2fId)).status).toBe("completed");
        const r = await svc.attestF2f(ORG_A, c.f2fId, c.version, USER, null, note, 1);
        expect(r.state).toBe("attested");
      });

      it("a later addendum returns the row to completed and holds the claim until re-accepted", async () => {
        // Telehealth: the encounter date puts it on the earlier period's claim (the G0679 line).
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        const done = await completeTelehealth(f);
        const c = { ...p, f2fId: f.id, version: done.version };
        const note = await seedNote({ ...matching(c), modality: "video" });
        await svc.attestF2f(ORG_A, c.f2fId, c.version, USER, null, note, 0);
        await addAddendum(note);

        // Another tenant's delivery resolves no note and changes nothing.
        await deliver(ORG_B, note);
        expect((await f2fRow(c.f2fId)).status).toBe("attested");
        expect(await heldFor(c.patientId)).toBeUndefined();

        const audited = async () =>
          (
            await admin.query(
              "SELECT 1 FROM audit_event WHERE organization_id=$1 AND resource_id=$2",
              [ORG_A, c.f2fId],
            )
          ).rowCount ?? 0;
        const before = await audited();
        await deliver(ORG_A, note);
        expect(await audited()).toBeGreaterThan(before);
        expect((await f2fRow(c.f2fId)).status).toBe("completed");
        expect(await signedAtOf(c.f2fId)).toBeNull();
        expect(await heldFor(c.patientId)).toBe(true);
        // Its G0679 date stays flagged, so a second attested record could not leave the line billable.
        const range = await claimAssemblyRangeContextForOrg(handle.db, ORG_A, c.patientId, {
          from: dayOffset(-5),
          to: dayOffset(0),
        });
        expect(range?.faceToFace.flatMap((x) => x.correctedTelehealthDates ?? [])).toEqual([
          dayOffset(-1),
        ]);

        const version = (await svc.getF2f(ORG_A, c.f2fId))?.version as number;
        await svc.attestF2f(ORG_A, c.f2fId, version, USER, null, note, 1);
        expect(await heldFor(c.patientId)).toBeUndefined();
        // Redelivery after re-acceptance leaves it alone.
        await deliver(ORG_A, note);
        expect((await f2fRow(c.f2fId)).status).toBe("attested");
        expect(await heldFor(c.patientId)).toBeUndefined();
      });

      it.each([
        ["signed by someone other than the performer", () => ({ membershipId: membershipOther })],
        ["unsigned", () => ({ signed: false })],
        ["dated on another day", () => ({ serviceDate: dayOffset(-2) })],
        ["of another note type", () => ({ type: "idg_followup" })],
        ["linked to another F2F row", () => ({ f2fId: PROVIDER_ENTITY })],
        ["of another modality", () => ({ modality: "video" as const })],
        ["without clinical findings", () => ({ sections: ["f2f_attestation"] })],
        ["without the performer attestation", () => ({ sections: ["prognosis"] })],
      ])("refuses a note %s", async (_label, over) => {
        const c = await completed();
        const note = await seedNote({ ...matching(c), ...over() });
        await expect(
          svc.attestF2f(ORG_A, c.f2fId, c.version, USER, null, note, 0),
        ).rejects.toMatchObject({ code: "F2F_ATTESTATION_NOTE_INVALID", statusCode: 422 });
        expect((await f2fRow(c.f2fId)).status).toBe("completed");
        expect(await signedAtOf(c.f2fId)).toBeNull();
      });

      it("refuses both or neither attestation source", async () => {
        const c = await completed();
        await expect(
          svc.attestF2f(ORG_A, c.f2fId, c.version, USER, null, null),
        ).rejects.toMatchObject({
          code: "F2F_ATTESTATION_SOURCE_REQUIRED",
        });
        const note = await seedNote(matching(c));
        await expect(
          svc.attestF2f(ORG_A, c.f2fId, c.version, USER, F2F_ATTESTATION_NARRATIVE, note),
        ).rejects.toMatchObject({ code: "F2F_ATTESTATION_SOURCE_REQUIRED" });
      });
    });

    describe("correction — a face-to-face entered in error", () => {
      const REASON = "Recorded against the wrong patient; the visit did not happen.";

      async function completed() {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        const done = await completeTelehealth(f);
        return { ...p, f2fId: f.id, version: done.version };
      }
      async function attested() {
        const c = await completed();
        const signed = await svc.attestF2f(
          ORG_A,
          c.f2fId,
          c.version,
          USER,
          F2F_ATTESTATION_NARRATIVE,
        );
        return { ...c, version: signed.version };
      }
      const request = (id: string, createReplacement = true, org: string = ORG_A) =>
        svc.requestF2fCorrection(org, id, { reason: REASON, createReplacement }, USER);
      const approve = (id: string, version: number, actor: string = MD, org: string = ORG_A) =>
        svc.approveF2fCorrection(org, id, version, actor);
      const snapshot = async (id: string) =>
        (
          await admin.query(
            `SELECT to_jsonb(f) - 'status' - 'version' - 'updated_at' - 'document_id' AS j
               FROM face_to_face_encounter f WHERE id=$1`,
            [id],
          )
        ).rows[0].j;
      const rowsFor = async (periodId: string) =>
        (
          await admin.query(
            `SELECT id, status::text FROM face_to_face_encounter
              WHERE election_period_id=$1 ORDER BY created_at, id`,
            [periodId],
          )
        ).rows as { id: string; status: string }[];
      const projected = async (patientId: string) =>
        (
          await claimAssemblyRangeContextForOrg(handle.db, ORG_A, patientId, {
            from: dayOffset(-5),
            to: dayOffset(0),
          })
        )?.faceToFace.find((x) => x.electionPeriodSequence === 3);

      it("keeps the original unchanged, links the replacement, audits it and counts only the replacement", async () => {
        const c = await attested();
        const before = await snapshot(c.f2fId);
        await request(c.f2fId);
        // A request alone changes nothing.
        expect((await f2fRow(c.f2fId)).status).toBe("attested");

        const r = await approve(c.f2fId, c.version);
        expect(r.state).toBe("entered_in_error");
        const replacementId = r.replacementId as string;
        expect(await snapshot(c.f2fId)).toEqual(before);
        expect(await rowsFor(c.periodId)).toEqual([
          { id: c.f2fId, status: "entered_in_error" },
          { id: replacementId, status: "scheduled" },
        ]);

        // Both stay readable, with who, why and when.
        expect(await svc.getF2f(ORG_A, c.f2fId)).toMatchObject({
          state: "entered_in_error",
          correction: {
            reason: REASON,
            requestedByUserId: USER,
            approvedByUserId: MD,
            replacementFaceToFaceId: replacementId,
          },
        });
        expect(await svc.getF2f(ORG_A, replacementId)).toMatchObject({
          state: "scheduled",
          correctsFaceToFaceId: c.f2fId,
        });
        const audit = await admin.query(
          `SELECT event_type, actor_user_id FROM audit_event
            WHERE event_type LIKE 'f2f.correction_%' AND organization_id=$1
              AND resource_id IN (SELECT id FROM face_to_face_correction
                                   WHERE face_to_face_encounter_id=$2)
            ORDER BY event_type`,
          [ORG_A, c.f2fId],
        );
        expect(audit.rows).toEqual([
          { event_type: "f2f.correction_insert", actor_user_id: USER },
          { event_type: "f2f.correction_update", actor_user_id: MD },
        ]);

        // Held until the replacement is attested, then only the replacement counts.
        expect(await projected(c.patientId)).toMatchObject({
          attested: false,
          correctionHold: true,
        });
        const replacement = await svc.getF2f(ORG_A, replacementId);
        const done = await completeTelehealth({
          id: replacementId,
          version: replacement?.version as number,
        });
        await svc.attestF2f(ORG_A, replacementId, done.version, USER, F2F_ATTESTATION_NARRATIVE);
        expect(await projected(c.patientId)).toMatchObject({ attested: true });
        expect((await projected(c.patientId))?.correctionHold).toBeUndefined();
        // Both same-date records stay distinguishable by id: the original never becomes billable again.
        expect(
          (await projected(c.patientId))?.telehealthSources.map((s) => [s.faceToFaceId, s.status]),
        ).toEqual([
          [c.f2fId, "entered_in_error"],
          [replacementId, "attested"],
        ]);
      });

      it("holds the claim when the record is not replaced", async () => {
        const c = await attested();
        await request(c.f2fId, false);
        expect((await approve(c.f2fId, c.version)).replacementId).toBeNull();
        expect(await projected(c.patientId)).toEqual({
          electionPeriodSequence: 3,
          attested: false,
          encounterDate: null,
          modality: null,
          correctionHold: true,
          correctedTelehealthDates: [dayOffset(-1)],
          telehealthSources: [
            {
              faceToFaceId: c.f2fId,
              encounterDate: dayOffset(-1),
              status: "entered_in_error",
              supersededByInPerson: false,
            },
          ],
        });
        // The patient screen shows the period with no face-to-face, so a new one can be scheduled.
        const screen = await svc.getPatientElectionCertification(ORG_A, c.patientId);
        expect(screen.periods.find((x) => x.sequenceNumber === 3)?.faceToFace).toBeNull();
      });

      it("does not hold a period that needs no face-to-face, only remembers the corrected date", async () => {
        const p = await pending3();
        await setStart(p.p2Id, dayOffset(10));
        const f = await schedule(p.p2Id);
        const done = await completeTelehealth(f);
        await request(f.id, false);
        await approve(f.id, done.version);
        const range = await claimAssemblyRangeContextForOrg(handle.db, ORG_A, p.patientId, {
          from: dayOffset(-5),
          to: dayOffset(0),
        });
        const second = range?.faceToFace.find((x) => x.electionPeriodSequence === 2);
        expect(second?.correctedTelehealthDates).toEqual([dayOffset(-1)]);
        expect(second?.correctionHold).toBeUndefined();
      });

      it("the database refuses a correction inserted already approved", async () => {
        const c = await attested();
        await expect(
          admin.query(
            `INSERT INTO face_to_face_correction
               (organization_id, provider_entity_id, location_id, face_to_face_encounter_id, reason,
                create_replacement, requested_by_user_id, approved_by_user_id, approved_at)
             SELECT organization_id, provider_entity_id, location_id, id, $2, false, $3, $4, now()
               FROM face_to_face_encounter WHERE id=$1`,
            [c.f2fId, REASON, USER, MD],
          ),
        ).rejects.toThrow(/must start as a request/);
      });

      it("refuses a second request, a second approval and the requester approving their own", async () => {
        const c = await attested();
        await expect(approve(c.f2fId, c.version)).rejects.toMatchObject({
          code: "F2F_CORRECTION_NOT_REQUESTED",
          statusCode: 422,
        });
        await request(c.f2fId);
        await expect(request(c.f2fId)).rejects.toMatchObject({
          code: "F2F_CORRECTION_EXISTS",
          statusCode: 409,
        });
        await expect(approve(c.f2fId, c.version, USER)).rejects.toMatchObject({
          code: "F2F_CORRECTION_SECOND_PERSON",
          statusCode: 422,
        });
        await approve(c.f2fId, c.version);
        await expect(approve(c.f2fId, c.version + 1)).rejects.toMatchObject({
          code: "ILLEGAL_TRANSITION",
        });
        await expect(request(c.f2fId)).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
      });

      it("refuses the clinician who performed the encounter as approver", async () => {
        const c = await attested(); // performed by USER
        await svc.requestF2fCorrection(
          ORG_A,
          c.f2fId,
          { reason: REASON, createReplacement: true },
          ATTENDING,
        );
        await expect(approve(c.f2fId, c.version, USER)).rejects.toMatchObject({
          code: "F2F_CORRECTION_SECOND_PERSON",
          statusCode: 422,
        });
        await expect(
          admin.query(
            `UPDATE face_to_face_correction SET approved_by_user_id=$2, approved_at=now()
              WHERE face_to_face_encounter_id=$1`,
            [c.f2fId, USER],
          ),
        ).rejects.toThrow(/performed the encounter/);
        expect((await f2fRow(c.f2fId)).status).toBe("attested");
        expect(await rowsFor(c.periodId)).toHaveLength(1);
      });

      it("lets the privacy officer read the record over HTTP, audited, and only in their tenant", async () => {
        const c = await attested();
        // The grant an existing tenant gets: migration 1634 applied over its privacy officer role.
        const role = (
          await admin.query(
            `INSERT INTO role (organization_id, key, name, category)
             VALUES ($1, 'hipaa_privacy_officer', 'Privacy Officer', 'compliance_quality')
             RETURNING id`,
            [ORG_A],
          )
        ).rows[0];
        await admin.query(
          readFileSync(join(MIGRATIONS_DIR, "1634_m6_f2f_correction_permissions.sql"), "utf8"),
        );
        const granted = (
          await admin.query(
            "SELECT permission_key FROM role_permission WHERE role_id=$1 ORDER BY 1",
            [role.id],
          )
        ).rows.map((r) => r.permission_key as string);
        expect(granted).toEqual(["f2f.correct", "f2f.read"]);

        resetAuthorizationContract();
        resetRbacEngine();
        registerEffectivePermissionResolver(
          createInMemoryEffectivePermissionStore(
            [ORG_A, ORG_B].map((orgId) => ({
              orgId,
              userId: ATTENDING,
              grants: [
                {
                  roleKey: "hipaa_privacy_officer",
                  enabled: true,
                  expiresAt: null,
                  permissionKeys: granted,
                },
              ],
            })),
          ).store,
        );
        registerAbacRegistry();
        registerAdmissionAbacPredicates({ resolver: createDbAdmissionAbacResolver(handle.db) });
        const app = buildServer({
          db: handle.db,
          security: { rateLimitEnabled: false },
          authenticate: (request) => {
            request.context.userId = ATTENDING;
            request.context.organizationId = String(request.headers["x-test-org"]);
            request.context.roles = ["hipaa_privacy_officer"];
          },
        });
        registerAdmissionRoutes(app, { service: svc });
        const read = (org: string) =>
          app.inject({
            method: "GET",
            url: `/api/v1/face-to-face/${c.f2fId}`,
            headers: { "x-test-org": org },
          });
        const events = async () =>
          (
            await admin.query(
              `SELECT organization_id, actor_user_id FROM audit_event
                WHERE resource_kind='face_to_face' AND resource_id=$1 AND event_type LIKE '%view%'`,
              [c.f2fId],
            )
          ).rows;
        try {
          expect((await read(ORG_B)).statusCode).toBe(404);
          expect(await events()).toEqual([]);
          const ok = await read(ORG_A);
          expect(ok.statusCode).toBe(200);
          expect(ok.json().state).toBe("attested");
          expect(await events()).toEqual([{ organization_id: ORG_A, actor_user_id: ATTENDING }]);
        } finally {
          await app.close();
          resetAuthorizationContract();
          resetRbacEngine();
        }
      });

      it("refuses a scheduled record", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await expect(request(f.id)).rejects.toMatchObject({
          code: "ILLEGAL_TRANSITION",
          statusCode: 409,
        });
      });

      it("another tenant finds nothing and writes nothing", async () => {
        const c = await attested();
        await expect(request(c.f2fId, true, ORG_B)).rejects.toMatchObject({ statusCode: 404 });
        await request(c.f2fId);
        await expect(approve(c.f2fId, c.version, MD, ORG_B)).rejects.toMatchObject({
          statusCode: 404,
        });
        expect(await svc.getF2f(ORG_B, c.f2fId)).toBeNull();
        expect((await f2fRow(c.f2fId)).status).toBe("attested");
        expect(await rowsFor(c.periodId)).toHaveLength(1);
      });

      it("two approvals at once leave one replacement", async () => {
        const c = await attested();
        await request(c.f2fId);
        const results = await Promise.allSettled([
          approve(c.f2fId, c.version, MD),
          approve(c.f2fId, c.version, ATTENDING),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
        expect(await rowsFor(c.periodId)).toHaveLength(2);
      });

      it("an approval racing an attestation leaves one consistent record", async () => {
        const c = await completed();
        await request(c.f2fId);
        const [approval] = await Promise.allSettled([
          approve(c.f2fId, c.version),
          svc.attestF2f(ORG_A, c.f2fId, c.version, USER, F2F_ATTESTATION_NARRATIVE),
        ]);
        // Whichever wins the version check, the loser writes nothing.
        const rows = await rowsFor(c.periodId);
        expect(rows).toHaveLength(approval.status === "fulfilled" ? 2 : 1);
        expect(rows.find((r) => r.id === c.f2fId)?.status).toBe(
          approval.status === "fulfilled" ? "entered_in_error" : "attested",
        );
      });

      it("the database refuses an unapproved mark, a rewritten request and an edit after the mark", async () => {
        const c = await attested();
        const mark = () =>
          admin.query("UPDATE face_to_face_encounter SET status='entered_in_error' WHERE id=$1", [
            c.f2fId,
          ]);
        await expect(mark()).rejects.toThrow(/needs an approved correction/);
        await request(c.f2fId);
        await expect(mark()).rejects.toThrow(/needs an approved correction/);
        await expect(
          admin.query(
            "UPDATE face_to_face_correction SET reason=$2 WHERE face_to_face_encounter_id=$1",
            [c.f2fId, "A different reason written after the fact."],
          ),
        ).rejects.toThrow(/append-only/);
        await approve(c.f2fId, c.version);
        await expect(
          admin.query("UPDATE face_to_face_encounter SET encounter_date=NULL WHERE id=$1", [
            c.f2fId,
          ]),
        ).rejects.toThrow(/cannot be changed/);
      });
    });

    describe("CR 14495 — the claim range context carries the telehealth F2F of a PENDING period", () => {
      it("reports the pending period's telehealth F2F (modality) for a range covering the encounter date", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await completeTelehealth(f);
        const ctx = await claimAssemblyRangeContextForOrg(handle.db, ORG_A, p.patientId, {
          from: dayOffset(-5),
          to: dayOffset(0),
        });
        expect(ctx).not.toBeNull();
        expect(ctx?.electionPeriods.map((e) => e.sequence)).not.toContain(3);
        expect(ctx?.faceToFace).toContainEqual({
          electionPeriodSequence: 3,
          attested: false,
          encounterDate: dayOffset(-1),
          modality: "telehealth",
          telehealthSources: [
            {
              faceToFaceId: f.id,
              encounterDate: dayOffset(-1),
              status: "completed",
              supersededByInPerson: false,
            },
          ],
        });
        // Another tenant reads nothing of it.
        await expect(
          claimAssemblyRangeContextForOrg(handle.db, ORG_B, p.patientId, {
            from: dayOffset(-5),
            to: dayOffset(0),
          }),
        ).resolves.toBeNull();
      });

      it("reports every telehealth record of one period, not only the one that represents it", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const first = await schedule(p.periodId);
        await completeTelehealth(first);
        const second = await schedule(p.periodId);
        await completeTelehealth(second);
        const ctx = await claimAssemblyRangeContextForOrg(handle.db, ORG_A, p.patientId, {
          from: dayOffset(-5),
          to: dayOffset(0),
        });
        expect(
          ctx?.faceToFace.flatMap((x) => x.telehealthSources.map((s) => s.faceToFaceId)).sort(),
        ).toEqual([first.id, second.id].sort());
      });

      it("does not report a pending period's IN-PERSON F2F outside the period", async () => {
        const p = await pending3();
        await setStart(p.periodId, dayOffset(10));
        const f = await schedule(p.periodId);
        await svc.completeF2f(ORG_A, f.id, f.version, dayOffset(-1), {
          encounterLocation: "patient_home",
          telehealthEligibility: null,
        });
        const ctx = await claimAssemblyRangeContextForOrg(handle.db, ORG_A, p.patientId, {
          from: dayOffset(-5),
          to: dayOffset(0),
        });
        expect(ctx?.faceToFace.some((x) => x.electionPeriodSequence === 3)).toBe(false);
      });
    });
  },
);
