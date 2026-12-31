import { randomUUID } from "node:crypto";
/**
 * M8L-T02 — the Drizzle encounter WRITE lifecycle, proven against real Postgres.
 *
 * Drives the writes as the NOBYPASSRLS `chartwarden_app` role: draft creation, vitals/mileage authoring,
 * finalize (pins the vocab version), the §2.3 sign machine (RN direct-sign, the §7.4 D1 F2F dual-write,
 * and the LPN cosignature routing), the §2.4 D3 cosignature chain (acknowledge → sign), void, and the
 * addendum aggregate (draft → finalize → sign). Like the M7 write suite (and unlike the M6 outbox slices,
 * which ran against a NOOP) it binds the REAL catalog-validating transactional publisher
 * (buildBootOutboxCatalog([M8_OUTBOX_EVENTS]) → the caller's tx) and asserts the `m8.*` rows land in
 * `outbox_event` — so the boot-catalog wiring + the LOCKED `m8.encounter.signed` payload are proven, not
 * assumed. RLS + §7.7 optimistic concurrency + §2.7 immutability-after-sign are exercised end-to-end.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m8:write:live
 * For a local PG without pgvector: also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInMemorySessionContextStore, createSessionContextResolver } from "@chartwarden/auth";
import { type StoredConsent, createInMemoryConsentStore } from "@chartwarden/consent";
import { createDbClient } from "@chartwarden/db";
import type { RecordedWound } from "@chartwarden/hearthnote";
import {
  VOCAB_VERSION,
  activeNarrativeVocabRelease,
  narrativeVocabReleaseById,
} from "@chartwarden/narrative-vocab";
import { runWithRequestContext, withOrgContext } from "@chartwarden/tenancy";
import { LATE_ENTRY_REASON_MIN_CHARS } from "@chartwarden/types";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createOutboxDispatcher } from "../src/bootstrap/outbox-dispatcher";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import { consentEvaluatorDenyStub } from "../src/bootstrap/seams/providers";
import { getSeam, registerSeam } from "../src/bootstrap/seams/registry";
import { createCareTeamProvider } from "../src/modules/05-patient/seams/care-team-provider";
import { createDrizzleCareTeamStore } from "../src/modules/05-patient/seams/drizzle-stores";
import {
  createAdmissionStatusReader,
  createDrizzleAdmissionReaderStore,
  createFaceToFaceReader,
} from "../src/modules/06-admission/index";
import {
  createCarePlanReader,
  createDrizzleCarePlanReaderStore,
} from "../src/modules/07-care-plan/index";
import { createDrizzleEncounterEraseStore } from "../src/modules/08-encounters/erasers/encounter-eraser";
import { createDrizzleFindingsService } from "../src/modules/08-encounters/findings/index";
import {
  type EncounterWriteOutboxPort,
  M8_OUTBOX_EVENTS,
  buildM8VisitPublishedConsumer,
  createDbEncounterRouteService,
  createHearthnoteCiphers,
} from "../src/modules/08-encounters/index";
import {
  billableEncountersInRangeForOrg,
  createDrizzleEncounterReaderStore,
} from "../src/modules/08-encounters/seams/drizzle-store";
import { noWoundReader } from "../src/modules/08-encounters/wound-reader";
import { M17_OUTBOX_EVENTS } from "../src/modules/17-scheduling/index";
import { registerConsentSeams } from "../src/modules/39-consent/index";
import { requiredSectionSelections, requiredVitalsCapture } from "./_hearthnote-fixtures";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const USER = "33333333-3333-3333-3333-333333333333";
/** patient_id / admission_id are NOT NULL but carry NO FK — literals are fine (as the RLS/read suites do). */
const PATIENT = "44444444-4444-4444-4444-444444444444";
const ADMISSION = "55555555-5555-5555-5555-555555555555";
/** A recent-but-past service date (the encounter_service_date_not_future CHECK forbids the future). */
const SERVICE_DATE = "2026-01-15";
/** A primary sign: the clinician confirms the visit was in person (required for the Medicare-countable disciplines). */
const SIGN_ARGS = { at: SERVICE_DATE as never, visitModality: "in_person" as const };
/** A fall recorded for the patient two days before SERVICE_DATE (Quality's incident register, faked at the port). */
const RECORDED_FALL = "f1111111-1111-4111-8111-111111111111";
const LIVE_NOW = "2026-01-16T17:00:00Z"; // org-local (America/New_York) 2026-01-16, one day after SERVICE_DATE
// `encounter_signature.session_id` is a uuid column — session ids in this system are uuids.
const SESSION_A = "66666666-6666-6666-6666-666666666666";
/** The patient's RN case manager (#124): a DIFFERENT user from the signer, with their own membership —
 *  so "routed to the case manager" and "routed to whoever signed" cannot look the same. */
const USER_RN_CM = "88888888-8888-8888-8888-888888888888";
/** A session id the store never seeds — `resolveStepUpState` resolves it to `null` (never fresh). */
const STALE_SESSION = "77777777-7777-7777-7777-777777777777";

/** §2.6 selection trees (#114). Real template sections + real `@chartwarden/narrative-vocab` codes. */
const EMPTY_TREE = { sections: [] };
const TREE = {
  sections: [
    {
      sectionId: "assessment",
      entries: [{ code: "nv.cv.stable" }, { code: "nv.cv.edema", params: { edema_grade: "2+" } }],
    },
  ],
};
/**
 * The REAL AES-256-GCM envelopes over a fixed test DEK — not a reversible stand-in. The production key
 * provider resolves through M34's key ring (a deny-stub until #105); everything above it, including the
 * per-column AAD binding this suite relies on, is the shipping code.
 */
const TEST_DEK = { version: "test-v1", key: Buffer.alloc(32, 7) };
const CIPHERS = createHearthnoteCiphers({
  async dekForOrg() {
    return TEST_DEK;
  },
  async dekForOrgVersion(_org: string, version: string) {
    return { version, key: TEST_DEK.key };
  },
});

describe.skipIf(!DB_URL)("M8 encounter write lifecycle — LIVE Postgres (M8L-T02)", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  /** A real `chartwarden_destruction` login — the role the eraser runs as (0157, 1517-1519 grants). */
  let destructionHandle: ReturnType<typeof createDbClient>;
  let svc: ReturnType<typeof createDbEncounterRouteService>;
  /** The same service with NO DEK envelope bound — the §3.6 / §2.6 refusal paths. */
  let noCipherSvc: ReturnType<typeof createDbEncounterRouteService>;
  /** The same service with a recorded fall in Quality's incident register (WF09), so the link path runs against the TABLE. */
  let fallSvc: ReturnType<typeof createDbEncounterRouteService>;
  /** A service whose M9 wound reader is counted (`woundReads`: the encounters it was asked about) and scripted (`recordedWounds`). */
  let woundSvc: ReturnType<typeof createDbEncounterRouteService>;
  const woundReads: string[] = [];
  let recordedWounds: readonly RecordedWound[] = [];
  /** What the faked M7 reader answers (see the seam registration in beforeAll). */
  let carePlanOverdue: unknown = null;
  // The audience the stub reader was last asked under (the F-064 care-plan link check passes the ACTOR, R-80).
  let lastElementsViewer: unknown = null;
  const LINK_ACTOR_ROLES = ["rn"] as const;
  /** §2.6 check 3 (#125) — what the faked M9 reader answers `latestBatch` for any scale asked. */
  let latestScales: Set<string> = new Set();
  /** The RN case manager's membership id — what a cosignature must route to (#124). */
  let CASE_MANAGER_MEMBERSHIP_ID: string;
  const membershipOf: Record<string, string> = {};
  /** The real caller signing (§3.3/D13) — `resolveSignatureProvenance` resolves SESSION_A's step-up
   *  through the SessionContextResolver seam registered in beforeAll (fresh, webauthn). */
  let ACTOR_A: { membershipId: string; sessionId: string };
  /** What finalize is told of its caller: the addendum's author, with no roles (a free addendum reads no draft). */
  const finalizerOf = (membershipId: string) => ({ roles: [], membershipId, userId: undefined });
  let FINALIZER_A: ReturnType<typeof finalizerOf>;
  /** PARAM-004/CoP-418.104(c) follow-up — signing writes an `encounter_signature` row, which has NOT
   *  NULL provider_entity_id/location_id. F-064 (#159): `createDraft` now RESOLVES the encounter's
   *  siting from M6's `AdmissionStatusReader` (the REAL reader over the seeded active admission row),
   *  rather than a value the harness stamps on afterwards. */
  let SITING_A: { providerEntityId: string; locationId: string };

  async function resetSchema() {
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES)
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
  }
  async function applyMigrations() {
    const stripVector = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (stripVector) {
        sql = sql.replace(
          /^.*EXTENSION IF NOT EXISTS "?vector"?.*$/gm,
          "-- (vector extension stripped)",
        );
        sql = sql.replace(/\bvector\(\d+\)/g, "text");
        sql = sql.replace(/^.*USING hnsw \(.*$/gm, "-- (hnsw index stripped)");
      }
      await admin.query(sql);
    }
  }

  /** The `m8.*` events persisted for an aggregate, event-type only (asserts the catalog wiring). */
  async function eventsFor(aggregateId: string): Promise<string[]> {
    const { rows } = await admin.query(
      "SELECT event_type FROM outbox_event WHERE aggregate_id=$1 ORDER BY created_at, event_type",
      [aggregateId],
    );
    return rows.map((r) => r.event_type as string);
  }

  async function seedOrg(org: string, slug: string) {
    membershipOf[org] = (
      await admin.query(
        `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
        [USER, org],
      )
    ).rows[0].id as string;
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetSchema();
    await applyMigrations();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A'),($2,'org-b','B','B')",
      [ORG_A, ORG_B],
    );
    await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,'m8w@x.test')`, [USER]);
    await seedOrg(ORG_A, "org-a");
    await seedOrg(ORG_B, "org-b");
    const pe = await admin.query(
      `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
       VALUES ($1, '01-1234', 'M8 Test PE', '1234567890', 'enc', '12-31') RETURNING id`,
      [ORG_A],
    );
    const loc = await admin.query(
      `INSERT INTO location (provider_entity_id, name, address_line1, city, state, postal_code, timezone)
       VALUES ($1, 'M8 Test Loc', '1 Main St', 'Town', 'NY', '10001', 'America/New_York') RETURNING id`,
      [pe.rows[0].id],
    );
    SITING_A = { providerEntityId: pe.rows[0].id as string, locationId: loc.rows[0].id as string };
    await admin.query(
      `INSERT INTO admission (id, organization_id, provider_entity_id, location_id, patient_id, status, admission_at, activated_at)
       VALUES ($1,$2,$3,$4,$5,'active',$6,$6)`,
      // activated before the earliest late-entry fixture date (GAP-013: service dates back to 2025-12-20)
      [ADMISSION, ORG_A, SITING_A.providerEntityId, SITING_A.locationId, PATIENT, "2025-12-01"],
    );
    ACTOR_A = { membershipId: membershipOf[ORG_A], sessionId: SESSION_A };
    FINALIZER_A = finalizerOf(ACTOR_A.membershipId);
    const sessions = createInMemorySessionContextStore([
      {
        sessionClass: "staff",
        portalAccountId: null,
        sessionPatientId: null,
        sessionId: SESSION_A,
        userId: USER,
        membershipId: membershipOf[ORG_A],
        organizationId: ORG_A,
        roles: [],
        providerEntityIds: [],
        locationIds: [],
        lastStepUpAt: new Date(),
        lastStepUpFactor: "webauthn",
      },
    ]);
    registerSeam("SessionContextResolver", createSessionContextResolver(sessions.store));
    // §2.4 D3 / §2.6 check 10 (#124) — the cosignature routes to the patient's RN case manager, which
    // M5's CareTeamProvider answers off `patient_assignment` + `membership`. Bound to the REAL M5
    // Drizzle store over the same database, not a fake: the whole point of the fix is that M8 stopped
    // inventing this answer, so a fake here would put the invention back one layer out.
    //
    // That needs a real `patient` row — the rest of this suite gets away with a literal `patient_id`
    // because `encounter.patient_id` carries no FK, but `patient_assignment.patient_id` does.
    await admin.query(
      `INSERT INTO patient (id, organization_id, provider_entity_id, location_id, mrn,
                            legal_first_name, legal_last_name, dob, sex_assigned_at_birth, status)
       VALUES ($1,$2,$3,$4,'MRN-M8W','Test','Patient','1950-01-01','F','active')`,
      [PATIENT, ORG_A, SITING_A.providerEntityId, SITING_A.locationId],
    );
    await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,'m8cm@x.test')`, [USER_RN_CM]);
    CASE_MANAGER_MEMBERSHIP_ID = (
      await admin.query(
        `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
        [USER_RN_CM, ORG_A],
      )
    ).rows[0].id as string;
    await admin.query(
      `INSERT INTO patient_assignment (patient_id, organization_id, provider_entity_id, location_id,
                                       clinician_user_id, role, assigned_at)
       VALUES ($1,$2,$3,$4,$5,'primary_rn',CURRENT_DATE)`,
      [PATIENT, ORG_A, SITING_A.providerEntityId, SITING_A.locationId, USER_RN_CM],
    );
    // §2.6 check 6 (#121) — the gate consults M7's CarePlanReader at finalize and sign. In production
    // the composition root binds M7's real reader; here a fake stands in, because M7's Drizzle store
    // reads under the CALLER'S ambient request context and this suite drives the service directly with
    // none. `carePlanOverdue` is the switch the overdue tests below flip.
    registerSeam("CarePlanReader", {
      // F-064 — `addCarePlanLink` validates the refs against the patient's relevant plan elements;
      // these are the PROBLEM/GOAL ids the care-plan-link cases below link.
      relevantElementsForEncounter: async (
        _patientId: unknown,
        _encounterType: unknown,
        _discipline: unknown,
        _admissionId: unknown,
        viewer: unknown,
      ) => {
        lastElementsViewer = viewer;
        return {
          planId: "66666666-6666-4666-8666-666666666666",
          patientId: PATIENT,
          problems: [{ problemId: "44444444-4444-4444-8444-444444444444", sudRelated: false }],
          goals: [
            {
              goalId: "55555555-5555-4555-8555-555555555555",
              problemId: "44444444-4444-4444-8444-444444444444",
            },
          ],
          interventions: [],
          redacted: false,
        };
      },
      isReviewOverdue: async () => carePlanOverdue,
      fifteenDayCycleCountsForOrg: async () => ({ numerator: 0, denominator: 0 }),
      terminologyCodeUsageForOrg: async () => [],
      linkSummary: async () => null,
    } as never);
    // §2.6 check 3 (#125) — the gate consults M9's LatestAssessmentProvider for recert_visit's PPS/ESAS
    // roster. Faked for the same reason CarePlanReader is: M9's real store also reads under the
    // caller's ambient request context, which this suite (driving the service directly) has none of.
    // `latestScales` is the switch the check-3 tests below flip.
    registerSeam("LatestAssessmentProvider", {
      latest: async () => null,
      latestBatch: async (_patientId: unknown, scaleTypes: readonly string[]) =>
        scaleTypes.filter((s) => latestScales.has(s)).map((scaleType) => ({ scaleType }) as never),
    } as never);
    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    handle = createDbClient({
      connectionString: appRoleUrl(DB_URL as string),
    });
    await admin.query(
      `ALTER ROLE chartwarden_destruction LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`,
    );
    const destructionUrl = new URL(DB_URL as string);
    destructionUrl.username = "chartwarden_destruction";
    destructionUrl.password = LIVE_APP_ROLE_PASSWORD;
    destructionHandle = createDbClient({ connectionString: destructionUrl.toString() });
    // F-064 (#159) — M6's REAL `AdmissionStatusReader` over the seeded active admission: `createDraft`
    // validates the admission (org/patient/status/service window) and resolves the encounter's ARCH-011
    // siting through it. Without it the write path has no siting and the assertions below would be
    // testing the harness rather than the code.
    registerSeam(
      "AdmissionStatusReader",
      createAdmissionStatusReader(createDrizzleAdmissionReaderStore(handle.db)),
    );
    // M6's REAL reader again: draft creation and the link action check the F2F row through it.
    registerSeam(
      "FaceToFaceReader",
      createFaceToFaceReader(createDrizzleAdmissionReaderStore(handle.db)),
    );
    // Registered after the app-role client exists — the M5 store reads `patient_assignment` under RLS as
    // `chartwarden_app`, the same role M8's own writes run as.
    registerSeam("CareTeamProvider", createCareTeamProvider(createDrizzleCareTeamStore(handle.db)));
    const txPublisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M8_OUTBOX_EVENTS]));
    const outbox: EncounterWriteOutboxPort = {
      publish: (tx, e) => txPublisher.publish(tx as never, { ...e, callerModule: "m8" }),
    };
    // Cipher-bound, as production is: the composition root always constructs the envelopes (only the KEY
    // resolve is deny-stubbed). `noCipherSvc` is the same service with none, for the §3.6 refusal cases.
    // GAP-013: the late-entry tier is measured against the org-local day, so the clock is pinned to the
    // day after SERVICE_DATE — every case below that is not about lateness stays in the `normal` tier.
    const liveClock = () => new Date(LIVE_NOW);
    // No M9 is wired in this suite, so the services state no wounds BY NAME (`noWoundReader`): the production reader fails closed.
    svc = createDbEncounterRouteService(
      handle.db,
      outbox,
      CIPHERS,
      liveClock,
      undefined,
      noWoundReader,
    );
    noCipherSvc = createDbEncounterRouteService(
      handle.db,
      outbox,
      undefined,
      liveClock,
      undefined,
      noWoundReader,
    );
    woundSvc = createDbEncounterRouteService(handle.db, outbox, CIPHERS, liveClock, undefined, {
      async woundsForEncounter({ encounterId }) {
        woundReads.push(encounterId);
        return recordedWounds;
      },
    });
    fallSvc = createDbEncounterRouteService(
      handle.db,
      outbox,
      CIPHERS,
      liveClock,
      {
        async recentFalls() {
          return [
            {
              incidentId: RECORDED_FALL,
              occurredAt: new Date("2026-01-13T15:00:00Z"),
              severity: "moderate",
            },
          ];
        },
      },
      noWoundReader,
    );
  }, 120_000);

  afterAll(async () => {
    await handle?.close();
    await destructionHandle?.close();
    if (admin) await admin.end();
  });

  let f2fSequence = 10;
  /** One F2F row on its own benefit period of `admissionId`; returns its id. */
  async function seedF2f(
    status = "completed",
    admissionId: string = ADMISSION,
    organizationId: string = ORG_A,
    encounterDate: string | null = SERVICE_DATE,
  ): Promise<string> {
    const period = await admin.query(
      `INSERT INTO election_period (organization_id, admission_id, sequence_number, period_kind, status,
         effective_at, scheduled_end_at)
       VALUES ($1,$2,$3,'sixty_day','active',$4::date,$4::date + 59) RETURNING id`,
      [organizationId, admissionId, ++f2fSequence, SERVICE_DATE],
    );
    const row = await admin.query(
      `INSERT INTO face_to_face_encounter (organization_id, election_period_id, performed_by_user_id,
         performer_role, encounter_date, status)
       VALUES ($1,$2,$3,'hospice_md',$4,$5) RETURNING id`,
      [organizationId, period.rows[0].id, USER, encounterDate, status],
    );
    return row.rows[0].id as string;
  }

  /** Create an org-A draft with the given type/discipline; returns the created id. */
  async function draft(
    encounterType: string,
    discipline: string,
    extra: {
      faceToFaceEncounterId?: string;
      serviceDate?: string;
      document?: boolean;
      captureVitals?: boolean;
    } = {},
  ): Promise<string> {
    const d = await svc.createDraft(ORG_A, membershipOf[ORG_A], {
      patientId: PATIENT,
      admissionId: ADMISSION,
      encounterType: encounterType as never,
      discipline: discipline as never,
      serviceDate: (extra.serviceDate ?? SERVICE_DATE) as never,
      ...(extra.faceToFaceEncounterId
        ? { faceToFaceEncounterId: extra.faceToFaceEncounterId }
        : {}),
    });
    // F-064 — the harness used to stamp the siting here, because `createDraft` never did. That is the
    // shape every one of these gaps has taken: the suite supplies the fact its own production path
    // cannot produce, so the gate is proven and the producer is not. `createDraft` resolves it from M6
    // now, and `encounter is sited at createDraft` below asserts exactly that.
    // Document it to the §2.6 gate's floor (#121) unless the caller is testing the gate itself. Every
    // finalize/sign case below went through this draft helper and documented NOTHING before the gate
    // was real — and signed anyway.
    if (extra.document !== false) {
      await svc.updateSelections(
        ORG_A,
        d.id,
        0,
        requiredSectionSelections(encounterType as never, discipline as never),
        null,
      );
    }
    // §2.6 check 2 (#125) — same posture as `document`: capture the roster `requiredVitalsFor` itself
    // names for this pair, unless the caller is exercising check 2's own refusal/escape-hatch behavior.
    if (extra.captureVitals !== false) {
      const vitals = requiredVitalsCapture(encounterType as never, discipline as never);
      if (vitals) await svc.captureVitals(ORG_A, d.id, vitals, null);
    }
    return d.id;
  }

  it("createDraft persists a draft and emits m8.encounter.created", async () => {
    const d = await svc.createDraft(ORG_A, membershipOf[ORG_A], {
      patientId: PATIENT,
      admissionId: ADMISSION,
      encounterType: "routine_visit" as never,
      discipline: "rn" as never,
      serviceDate: SERVICE_DATE as never,
    });
    expect(d.status).toBe("draft");
    expect(d.version).toBe(0);
    const detail = await svc.getEncounter(ORG_A, d.id);
    expect(detail.discipline).toBe("rn");
    expect(await eventsFor(d.id)).toContain("m8.encounter.created");
  });

  it("captureVitals computes BMI, derives abnormal flags, and emits m8.vitals.captured", async () => {
    const id = await draft("routine_visit", "rn");
    const r = await svc.captureVitals(
      ORG_A,
      id,
      {
        bpSystolic: 150,
        bpDiastolic: 95,
        weight: "80",
        weightUnit: "kg",
        height: "180",
        heightUnit: "cm",
      },
      null,
    );
    expect(r.bmi).toBe("24.7");
    expect(r.abnormalFlags).toContain("bp_systolic");
    expect(await eventsFor(r.vitalsId)).toContain("m8.vitals.captured");
    // An out-of-envelope reading is a precise 422 (defence-in-depth before the DB CHECK).
    await expect(svc.captureVitals(ORG_A, id, { spo2: 20 }, null)).rejects.toMatchObject({
      statusCode: 422,
    });
  });

  it("captureMileage stores the authoritative miles (D10) and emits m8.mileage.captured", async () => {
    const id = await draft("routine_visit", "rn");
    const r = await svc.captureMileage(
      ORG_A,
      id,
      {
        odometerStart: 1000,
        odometerEnd: 1012,
        source: "odometer",
      },
      null,
    );
    expect(r.milesDriven).toBe("12");
    expect(await eventsFor(r.mileageId)).toContain("m8.mileage.captured");
  });

  it("finalize → sign (RN, no cosign) → signed; emits finalized + the LOCKED m8.encounter.signed", async () => {
    const id = await draft("routine_visit", "rn");
    const fin = await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    expect(fin.status).toBe("finalized");
    // 2, not 1: documenting the note to the §2.6 gate's floor (#121) is itself a versioned edit.
    expect(fin.version).toBe(2);
    const [row] = (await admin.query("SELECT vocab_version_id FROM encounter WHERE id=$1", [id]))
      .rows;
    expect(row.vocab_version_id).not.toBeNull(); // D11 pinned at finalize
    const signed = await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    expect(signed.status).toBe("signed");
    expect(signed.cosignatureRequestId).toBeNull();
    const events = await eventsFor(id);
    expect(events).toContain("m8.encounter.finalized");
    expect(events).toContain("m8.encounter.signed");
    // GAP-177 — a visit-less (ad-hoc/retroactive) encounter also records the M17 reconciliation fact.
    expect(events).toContain("m8.encounter.orphan_recorded");
  });

  it("sign requires a fresh step-up (D13) — a stale step-up is 412", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await expect(
      svc.sign(
        ORG_A,
        id,
        { membershipId: membershipOf[ORG_A], sessionId: STALE_SESSION },
        { at: SERVICE_DATE as never },
      ),
    ).rejects.toMatchObject({ statusCode: 412 });
  });

  describe("GAP-013 — late-entry tier is computed, reified, and gated", () => {
    const REASON =
      "Documentation delayed: the tablet was offline for the whole visit and sync failed";
    const OVERRIDE_REASON =
      "Supervisor reviewed the visit record and confirms the late documentation is valid";
    const ADMIN_REASON =
      "Director review: the visit was real and billable, the clinician was on approved leave and the note could not be completed earlier";
    const tierOf = async (id: string) =>
      (
        await admin.query("SELECT late_entry_tier, late_entry_reason FROM encounter WHERE id=$1", [
          id,
        ])
      ).rows[0] as { late_entry_tier: string; late_entry_reason: string | null };
    const signedTier = async (id: string) =>
      (
        await admin.query(
          "SELECT payload FROM outbox_event WHERE aggregate_id=$1 AND event_type='m8.encounter.signed'",
          [id],
        )
      ).rows[0]?.payload.lateEntryTier as string | undefined;

    it("a same-/next-day note finalizes and signs as normal with no reason", async () => {
      const id = await draft("routine_visit", "rn");
      await svc.finalize(ORG_A, id, SERVICE_DATE as never);
      await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      expect((await tierOf(id)).late_entry_tier).toBe("normal");
      expect(await signedTier(id)).toBe("normal");
    });

    it("3 days late: finalize needs the reason (422), then reifies late_entry and signs carrying it", async () => {
      const id = await draft("routine_visit", "rn", { serviceDate: "2026-01-13" });
      await expect(svc.finalize(ORG_A, id, SERVICE_DATE as never)).rejects.toMatchObject({
        statusCode: 422,
        code: "LATE_ENTRY_REASON_REQUIRED",
      });
      await svc.finalize(ORG_A, id, SERVICE_DATE as never, { lateEntryReason: REASON });
      expect(await tierOf(id)).toEqual({
        late_entry_tier: "late_entry",
        late_entry_reason: REASON,
      });
      await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      expect(await signedTier(id)).toBe("late_entry");
    });

    it("the service reads the shared 40-character minimum itself: 39 characters is as good as none (nothing stored), 40 is kept", async () => {
      const id = await draft("routine_visit", "rn", { serviceDate: "2026-01-13" });
      const reasonOf = (length: number) => "late-".repeat(20).slice(0, length);
      await expect(
        svc.finalize(ORG_A, id, SERVICE_DATE as never, {
          lateEntryReason: reasonOf(LATE_ENTRY_REASON_MIN_CHARS - 1),
        }),
      ).rejects.toMatchObject({ statusCode: 422, code: "LATE_ENTRY_REASON_REQUIRED" });
      expect(await tierOf(id)).toEqual({ late_entry_tier: "normal", late_entry_reason: null });
      await svc.finalize(ORG_A, id, SERVICE_DATE as never, {
        lateEntryReason: reasonOf(LATE_ENTRY_REASON_MIN_CHARS),
      });
      expect(await tierOf(id)).toEqual({
        late_entry_tier: "late_entry",
        late_entry_reason: reasonOf(LATE_ENTRY_REASON_MIN_CHARS),
      });
    });

    it("6 days late: sign is refused until a Clinical Supervisor override is recorded", async () => {
      const id = await draft("routine_visit", "rn", { serviceDate: "2026-01-10" });
      await svc.finalize(ORG_A, id, SERVICE_DATE as never, { lateEntryReason: REASON });
      await expect(svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).rejects.toMatchObject({
        code: "SIGNIFICANT_LATE_ENTRY_OVERRIDE_REQUIRED",
      });
      // the administrative route is the wrong tier for 6 days
      await expect(
        svc.administrativeOverride(ORG_A, id, {
          actorMembershipId: membershipOf[ORG_A],
          reason: ADMIN_REASON,
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: "LATE_ENTRY_TIER_MISMATCH" });
      await svc.lateEntryOverride(ORG_A, id, {
        actorMembershipId: membershipOf[ORG_A],
        reason: OVERRIDE_REASON,
      });
      const overridden = await tierOf(id);
      expect(overridden.late_entry_tier).toBe("significant_late_entry");
      expect(overridden.late_entry_reason).toBe(REASON); // the author's own reason is kept
      await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      expect(await signedTier(id)).toBe("significant_late_entry");
      const override = (
        await admin.query(
          "SELECT payload FROM outbox_event WHERE aggregate_id=$1 AND event_type='m8.encounter.late_entry_override'",
          [id],
        )
      ).rows[0];
      expect(override.payload.daysLate).toBe(6);
    });

    it("27 days late: only the director's administrative override clears the sign", async () => {
      const id = await draft("routine_visit", "rn", { serviceDate: "2025-12-20" });
      await svc.finalize(ORG_A, id, SERVICE_DATE as never, { lateEntryReason: REASON });
      await expect(
        svc.lateEntryOverride(ORG_A, id, {
          actorMembershipId: membershipOf[ORG_A],
          reason: OVERRIDE_REASON,
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: "LATE_ENTRY_TIER_MISMATCH" });
      await expect(svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).rejects.toMatchObject({
        code: "ADMINISTRATIVE_LATE_OVERRIDE_REQUIRED",
      });
      await svc.administrativeOverride(ORG_A, id, {
        actorMembershipId: membershipOf[ORG_A],
        reason: ADMIN_REASON,
      });
      await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      expect(await signedTier(id)).toBe("administrative_override");
    });
  });

  it("LPN sign routes to cosign_pending; acknowledge → cosign signs the encounter (§2.4/§7.2)", async () => {
    const id = await draft("routine_visit", "lpn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const signed = await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    expect(signed.status).toBe("cosign_pending");
    expect(signed.cosignatureRequestId).not.toBeNull();
    expect(await eventsFor(id)).toContain("m8.encounter.signed");
    const cr = signed.cosignatureRequestId as string;
    expect(await eventsFor(cr)).toContain("m8.encounter.cosignature_routed");
    // §2.4 — "routed to the assigned RN case manager". It used to route to `signedByMembershipId`, so
    // the LPN who signed the note owned its cosignature queue entry and its 12h/24h/48h escalations
    // (#124). Asserted against the ROW, and against the signer specifically, so a stand-in that happened
    // to be non-null could not satisfy it.
    const routed = await admin.query(
      "SELECT routed_to_membership_id FROM cosignature_request WHERE id=$1",
      [cr],
    );
    expect(routed.rows[0].routed_to_membership_id).toBe(CASE_MANAGER_MEMBERSHIP_ID);
    expect(routed.rows[0].routed_to_membership_id).not.toBe(ACTOR_A.membershipId);
    // The cosignature queue surfaces it; the RN acknowledges then cosigns.
    const queue = await svc.cosignatureQueue(ORG_A);
    expect(queue.encounters.some((e) => e.id === id)).toBe(true);
    // GAP-029 — the cosigner is NOT the author: the case-manager membership cosigns (the author, ACTOR_A,
    // is refused at the service level — see the next case).
    const COSIGNER_A = { membershipId: CASE_MANAGER_MEMBERSHIP_ID, sessionId: SESSION_A };
    const ack = await svc.cosignAcknowledge(ORG_A, id, COSIGNER_A, SERVICE_DATE as never);
    expect(ack.status).toBe("acknowledged");
    const done = await svc.cosignSign(ORG_A, id, COSIGNER_A, {
      isQualifiedRn: true,
      at: SERVICE_DATE as never,
    });
    expect(done.status).toBe("cosigned");
    expect(done.cosignedAt).toBeTruthy();
    expect(await eventsFor(id)).toContain("m8.encounter.cosigned");
  });

  it("GAP-029 — the author cannot acknowledge or cosign their own LPN note (403, workflow untouched)", async () => {
    const id = await draft("routine_visit", "lpn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    await expect(
      svc.cosignAcknowledge(ORG_A, id, ACTOR_A, SERVICE_DATE as never),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      svc.cosignSign(ORG_A, id, ACTOR_A, { isQualifiedRn: true, at: SERVICE_DATE as never }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect((await svc.getCosignature(ORG_A, id)).status).toBe("routed");
  });

  it("§7.4 D1 — an F2F encounter signs as one atomic unit (no cosign); a missing M6 id is 412", async () => {
    // Without the M6 face_to_face_encounter_id the dual-write guard fires (F2F_DUAL_WRITE_REQUIRED → 412).
    const bare = await draft("face_to_face", "md");
    await svc.finalize(ORG_A, bare, SERVICE_DATE as never);
    await expect(svc.sign(ORG_A, bare, ACTOR_A, SIGN_ARGS)).rejects.toMatchObject({
      statusCode: 412,
    });
    // With it present, the sign completes as `signed` (MD/NP never route to cosignature).
    const period = await admin.query(
      `INSERT INTO election_period (organization_id, admission_id, sequence_number, period_kind, status,
         effective_at, scheduled_end_at)
       VALUES ($1,$2,3,'sixty_day','active',$3::date,$3::date + 59) RETURNING id`,
      [ORG_A, ADMISSION, SERVICE_DATE],
    );
    const row = await admin.query(
      `INSERT INTO face_to_face_encounter (organization_id, election_period_id, performed_by_user_id,
         performer_role, encounter_date, status)
       VALUES ($1,$2,$3,'hospice_md',$4,'completed') RETURNING id`,
      [ORG_A, period.rows[0].id, USER, SERVICE_DATE],
    );
    const f2f = await draft("face_to_face", "md", { faceToFaceEncounterId: row.rows[0].id });
    await svc.finalize(ORG_A, f2f, SERVICE_DATE as never);
    const signed = await svc.sign(ORG_A, f2f, ACTOR_A, SIGN_ARGS);
    expect(signed.status).toBe("signed");
    expect(await eventsFor(f2f)).toContain("m8.encounter.signed");
    // Signing the linked note does not attest the F2F row: only the performer's M6 step does.
    const after = await admin.query(
      "SELECT status, encounter_id, attestation_signed_at FROM face_to_face_encounter WHERE id=$1",
      [row.rows[0].id],
    );
    expect(after.rows).toEqual([
      { status: "completed", encounter_id: null, attestation_signed_at: null },
    ]);
  });

  const linkOf = async (encounterId: string): Promise<string | null> =>
    (
      await admin.query("SELECT face_to_face_encounter_id FROM encounter WHERE id=$1", [
        encounterId,
      ])
    ).rows[0].face_to_face_encounter_id as string | null;

  it("a seeded draft is linked to its F2F row and can then be signed", async () => {
    const id = await draft("face_to_face", "md");
    const rowId = await seedF2f("completed");
    await expect(svc.linkFaceToFace(ORG_A, id, rowId, USER)).resolves.toEqual({
      encounterId: id,
      faceToFaceEncounterId: rowId,
    });
    expect(await linkOf(id)).toBe(rowId);
    const { rows: audit } = await admin.query(
      `SELECT actor_user_id, after->>'face_to_face_encounter_id' AS linked FROM audit_event
        WHERE resource_id=$1 AND event_type='encounter.update' ORDER BY created_at DESC LIMIT 1`,
      [id],
    );
    expect(audit).toEqual([{ actor_user_id: USER, linked: rowId }]);
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await expect(svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).resolves.toMatchObject({
      status: "signed",
    });
    // The link is fixed once the note leaves draft.
    await expect(svc.linkFaceToFace(ORG_A, id, await seedF2f(), USER)).rejects.toMatchObject({
      code: "ILLEGAL_TRANSITION",
    });
    expect(await linkOf(id)).toBe(rowId);
  });

  it("an unknown, attested, corrected or other-admission F2F row reads as not found", async () => {
    const otherPatient = randomUUID();
    const otherAdmission = randomUUID();
    await admin.query(
      `INSERT INTO admission (id, organization_id, provider_entity_id, location_id, patient_id, status, admission_at, activated_at)
       VALUES ($1,$2,$3,$4,$5,'active',$6,$6)`,
      [
        otherAdmission,
        ORG_A,
        SITING_A.providerEntityId,
        SITING_A.locationId,
        otherPatient,
        "2025-12-01",
      ],
    );
    const refused = [
      randomUUID(),
      await seedF2f("attested"),
      await seedF2f("entered_in_error"),
      await seedF2f("completed", otherAdmission),
    ];
    const id = await draft("face_to_face", "md");
    for (const rowId of refused) {
      await expect(svc.linkFaceToFace(ORG_A, id, rowId, USER)).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(
        draft("face_to_face", "md", { faceToFaceEncounterId: rowId }),
      ).rejects.toMatchObject({ statusCode: 404 });
    }
    expect(await linkOf(id)).toBeNull();
  });

  it("with no row named, links the one open row that fits the note's date and never guesses", async () => {
    const on = "2025-12-20";
    const id = await draft("face_to_face", "md", { serviceDate: on });
    const link = () => svc.linkFaceToFace(ORG_A, id, undefined, USER);
    await expect(link()).rejects.toMatchObject({ statusCode: 404 });

    const scheduled = await seedF2f("scheduled", ADMISSION, ORG_A, null);
    await expect(link()).resolves.toEqual({ encounterId: id, faceToFaceEncounterId: scheduled });

    // A face-to-face already dated the note's day wins over one that is only scheduled.
    const dated = await seedF2f("completed", ADMISSION, ORG_A, on);
    await expect(link()).resolves.toEqual({ encounterId: id, faceToFaceEncounterId: dated });

    await seedF2f("completed", ADMISSION, ORG_A, on);
    await expect(link()).rejects.toMatchObject({ statusCode: 409 });
    expect(await linkOf(id)).toBe(dated);

    // A scheduled row whose period starts more than 30 days after the note is not this note's.
    const early = await draft("face_to_face", "md", { serviceDate: "2025-12-01" });
    await expect(svc.linkFaceToFace(ORG_A, early, undefined, USER)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("another tenant can neither link this note nor see this F2F row", async () => {
    const id = await draft("face_to_face", "md");
    const rowId = await seedF2f();
    await expect(svc.linkFaceToFace(ORG_B, id, rowId, USER)).rejects.toMatchObject({
      statusCode: 404,
    });
    const reader = createFaceToFaceReader(createDrizzleAdmissionReaderStore(handle.db));
    await expect(reader.getF2fLinkTarget(ORG_B, rowId)).resolves.toBeNull();
    await expect(reader.getF2fLinkTarget(ORG_A, rowId)).resolves.toMatchObject({
      admissionId: ADMISSION,
      patientId: PATIENT,
      status: "completed",
    });
    expect(await linkOf(id)).toBeNull();
  });

  it("void from draft is a terminal admin action; emits m8.encounter.voided", async () => {
    const id = await draft("routine_visit", "rn");
    const reason = "documented void reason meeting the 40-character minimum length rule";
    const v = await svc.voidEncounter(ORG_A, id, {
      actorMembershipId: CASE_MANAGER_MEMBERSHIP_ID,
      isAdmin: true,
      reason,
      at: SERVICE_DATE as never,
    });
    expect(v.status).toBe("voided");
    expect(await eventsFor(id)).toContain("m8.encounter.voided");
    // CW-CL-10: the voiding admin is attributed, not the draft's author.
    const voided = await admin.query(
      "SELECT voided_by, authored_by_membership_id FROM encounter WHERE id=$1",
      [id],
    );
    expect(voided.rows[0].voided_by).toBe(CASE_MANAGER_MEMBERSHIP_ID);
    expect(voided.rows[0].voided_by).not.toBe(voided.rows[0].authored_by_membership_id);
    // A non-admin void is refused (403) before any write.
    const id2 = await draft("routine_visit", "rn");
    await expect(
      svc.voidEncounter(ORG_A, id2, {
        actorMembershipId: CASE_MANAGER_MEMBERSHIP_ID,
        isAdmin: false,
        reason,
        at: SERVICE_DATE as never,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("G: a create that carries a first reason is ONE write: the reason is on the draft, and a refused one leaves no draft behind", async () => {
    const base = {
      patientId: PATIENT,
      admissionId: ADMISSION,
      encounterType: "routine_visit" as const,
      discipline: "rn" as const,
      serviceDate: SERVICE_DATE as never,
    };
    const count = async (): Promise<number> =>
      Number(
        (
          await admin.query("SELECT count(*)::int AS n FROM encounter WHERE organization_id=$1", [
            ORG_A,
          ])
        ).rows[0].n,
      );
    const before = await count();

    // Two reasons that contradict each other: refused by the draft-save rule INSIDE the create transaction, so nothing is written.
    await expect(
      svc.createDraft(ORG_A, membershipOf[ORG_A], {
        ...base,
        initialSections: [
          {
            sectionId: "chief_concern",
            entries: [{ code: "nv.reason.routine" }, { code: "nv.reason.pain" }],
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "INVALID_SELECTION" });
    expect(await count()).toBe(before);

    // A valid one lands the draft and its selection row together, at the version a selections write would have given it.
    const made = await svc.createDraft(ORG_A, membershipOf[ORG_A], {
      ...base,
      initialSections: [{ sectionId: "chief_concern", entries: [{ code: "nv.reason.pain" }] }],
    });
    expect(made.version).toBe(1);
    expect(await count()).toBe(before + 1);
    const view = await svc.getSelections(ORG_A, made.id);
    expect(view.version).toBe(1);
    expect(view.layer1Preview).toContain("This visit is for pain assessment and management.");
  });

  it("addendum on a signed encounter: draft → finalize → sign; emits m8.encounter.addendum_signed", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    const a = await svc.createAddendum(ORG_A, id, {
      reason: "Correcting the signed encounter documentation.",
      authorMembershipId: ACTOR_A.membershipId,
    });
    expect(a.status).toBe("draft");
    const addendumNote = await svc.updateAddendumSelections(ORG_A, id, a.id, TREE);
    expect(addendumNote.layer1Preview).toContain("cardiovascularly stable");
    // The addendum's note is its OWN hearthnote_selection row, keyed by addendum_id (#114).
    const addendumRows = await admin.query(
      "SELECT template_key FROM hearthnote_selection WHERE addendum_id=$1",
      [a.id],
    );
    expect(addendumRows.rowCount).toBe(1);
    expect(addendumRows.rows[0].template_key).toBe("routine_visit:rn");
    const fin = await svc.finalizeAddendum(ORG_A, id, a.id, FINALIZER_A);
    expect(fin.status).toBe("finalized");
    const signed = await svc.signAddendum(ORG_A, id, a.id, ACTOR_A, SIGN_ARGS);
    expect(signed.status).toBe("signed");
    expect(await eventsFor(id)).toContain("m8.encounter.addendum_signed");
  });

  // ── §2.6 the assembled-output pin (#122) ────────────────────────────────────────────────────────
  //
  // `hearthnote_assembled_output` had never been written by anything but the eraser. The §2.3 machine has
  // emitted `{ kind: "persist_assembled_output" }` at every finalize since M8-T04 and no service performed
  // it, so the "byte-identical" narrative was reassembled from the selection tree on every read.

  it("§2.6 — finalize PINS the assembled narrative, sealed, and never in the clear", async () => {
    // `draft()` documents every REQUIRED section with `nv.cv.stable`, whose phrase is the string this
    // test looks for in (and never in) the sealed columns.
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);

    const out = await admin.query(
      `SELECT kind, encounter_id, addendum_id, layer1_cipher, layer2_cipher, final_cipher,
              layer2_eligibility, layer2_involved_at_finalize, assembly_template_key, vocab_version_id
         FROM hearthnote_assembled_output WHERE encounter_id=$1`,
      [id],
    );
    expect(out.rowCount).toBe(1);
    const row = out.rows[0];
    expect(row.kind).toBe("primary_finalize");
    expect(row.addendum_id).toBeNull();
    expect(row.assembly_template_key).toBe("routine_visit:rn");
    // D5's finalize-time reification, from the module's own eligibility ladder: the platform
    // `hearthnote.layer2` flag is OFF in Phase 1, so the ladder's outermost gate is the answer.
    expect(row.layer2_eligibility).toBe("kill_switch_active");
    expect(row.layer2_involved_at_finalize).toBe(false);
    expect(row.layer2_cipher).toBeNull(); // the layer2_consistency CHECK, satisfied by derivation
    // The narrative is PHI: neither cipher column may contain it.
    expect(row.layer1_cipher).not.toContain("cardiovascularly stable");
    expect(row.final_cipher).not.toContain("cardiovascularly stable");
    expect(row.final_cipher.startsWith("v1.")).toBe(true);
    // The D11 pin the encounter claims and the version the note was assembled under are ONE value.
    const enc = await admin.query("SELECT vocab_version_id FROM encounter WHERE id=$1", [id]);
    expect(row.vocab_version_id).toBe(enc.rows[0].vocab_version_id);
  });

  it("§2.6 — the pinned bytes survive a change to the tree they were assembled from", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const atFinalize = await svc.renderPayload(ORG_A, id);
    expect(atFinalize.pinned).toBe(true);
    expect(atFinalize.final).toContain("cardiovascularly stable");

    // Rewrite the inputs underneath the pinned note — the shape of a `@chartwarden/narrative-vocab` release that edits a shipped
    // phrase, or of the `${patient}` slot resolving for the first time. Done in SQL because that is a change the SERVICE did not
    // make: a signed or later note refuses a selections write (409 IMMUTABLE_AFTER_SIGN), while a finalized-not-yet-signed one still
    // accepts it today and does not re-pin, which is the other way the stored tree can come to differ from the pinned text.
    await admin.query(
      `UPDATE hearthnote_selection
          SET selections = jsonb_set(selections, '{sections,0,entries,0,code}', '"nv.resp.unlabored"')
        WHERE encounter_id=$1`,
      [id],
    );
    // The tree really did change: the stored row says so, and the selections read returns the changed tree...
    expect(
      (
        await admin.query(
          "SELECT selections->'sections'->0->'entries'->0->>'code' AS code FROM hearthnote_selection WHERE encounter_id=$1",
          [id],
        )
      ).rows[0].code,
    ).toBe("nv.resp.unlabored");
    const tree = await svc.getSelections(ORG_A, id);
    expect(tree.sections[0]?.entries[0]?.code).toBe("nv.resp.unlabored");
    // ...but a PINNED note answers its pinned preview (what was assembled at finalize, unedited so equal to the final bytes) and is
    // never flagged stale: it is not recomputed from the tree, the wounds or the weights as they stand now.
    expect(tree.layer1Preview).toBe(atFinalize.final);
    expect(tree.editedNarrativeStale).toBe(false);

    const afterEdit = await svc.renderPayload(ORG_A, id);
    expect(afterEdit.final).toBe(atFinalize.final);
    expect(afterEdit.pinned).toBe(true);
  });

  it("§2.6 — a draft renders as an UNPINNED preview, distinguishably", async () => {
    const id = await draft("routine_visit", "rn");
    const preview = await svc.renderPayload(ORG_A, id);
    expect(preview.pinned).toBe(false);
    expect(preview.final).toContain("cardiovascularly stable");
    expect(
      (await admin.query("SELECT 1 FROM hearthnote_assembled_output WHERE encounter_id=$1", [id]))
        .rowCount,
    ).toBe(0);
  });

  it("§2.6 — an addendum finalize pins its OWN output against the parent's template", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    const a = await svc.createAddendum(ORG_A, id, {
      reason: "Correcting the signed encounter documentation.",
      authorMembershipId: ACTOR_A.membershipId,
    });
    await svc.updateAddendumSelections(ORG_A, id, a.id, TREE);
    await svc.finalizeAddendum(ORG_A, id, a.id, FINALIZER_A);

    const out = await admin.query(
      `SELECT kind, encounter_id, assembly_template_key, vocab_version_id
         FROM hearthnote_assembled_output WHERE addendum_id=$1`,
      [a.id],
    );
    expect(out.rowCount).toBe(1);
    expect(out.rows[0].kind).toBe("addendum_finalize");
    expect(out.rows[0].encounter_id).toBeNull(); // the parent_xor CHECK
    // An addendum to an RN routine visit is written against the RN routine-visit template, so it is
    // pinned against that template and the PARENT's pinned vocabulary version.
    expect(out.rows[0].assembly_template_key).toBe("routine_visit:rn");
    const enc = await admin.query("SELECT vocab_version_id FROM encounter WHERE id=$1", [id]);
    expect(out.rows[0].vocab_version_id).toBe(enc.rows[0].vocab_version_id);
  });

  it("§2.6 — with no DEK bound, finalize REFUSES and leaves the encounter in draft", async () => {
    const id = await draft("routine_visit", "rn");
    // The assembled narrative is prose by construction and its columns are NOT NULL, so unlike the
    // selection tree there is no codes-in-the-clear half to write without a key. This is the whole
    // blast radius of #122 until #105 binds the KEK adapter, made executable rather than asserted.
    await expect(noCipherSvc.finalize(ORG_A, id, SERVICE_DATE as never)).rejects.toMatchObject({
      statusCode: 503,
      code: "HEARTHNOTE_CIPHER_UNBOUND",
    });
    expect((await svc.getEncounter(ORG_A, id)).status).toBe("draft");
    expect(
      (await admin.query("SELECT 1 FROM hearthnote_assembled_output WHERE encounter_id=$1", [id]))
        .rowCount,
    ).toBe(0);
  });

  // ── a findings PUT and finalize serialise on the encounter row (WF09) ──────────────────────────────────────────────
  //
  // Finalize pins the note; a findings PUT (ADLs, nutrition) writes a record the pinned note must state. Both take the same row lock on
  // the encounter first, so there is no window in which a PUT reads `draft`, finalize pins, and the PUT then commits a record the
  // signed note does not state: either the PUT lands before finalize reads the findings (and the note states it) or it waits and is
  // refused (409 NOTE_PINNED_AT_FINALIZE). Vitals and selections writes do not take the lock (they are allowed on a finalized note).
  describe("a findings PUT and finalize serialise", () => {
    const ADL_BODY = { items: { bathing: "limited_assist" } } as const;
    const STATES_ADL = "limited assistance with bathing";
    const adlRows = async (id: string): Promise<number> =>
      Number(
        (
          await admin.query("SELECT count(*)::int AS n FROM encounter_adl WHERE encounter_id=$1", [
            id,
          ])
        ).rows[0].n,
      );
    const holdLock = async (id: string): Promise<Client> => {
      const holder = new Client({ connectionString: DB_URL });
      await holder.connect();
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM encounter WHERE id=$1 FOR NO KEY UPDATE", [id]);
      return holder;
    };
    const released = new WeakSet<Client>();
    /** End the holder's transaction and connection once (a `finally` may call this again after the test already did). */
    const release = async (holder: Client, how: "COMMIT" | "ROLLBACK"): Promise<void> => {
      if (released.has(holder)) return;
      released.add(holder);
      await holder.query(how).catch(() => undefined);
      await holder.end();
    };
    const parked = async (run: Promise<unknown>): Promise<boolean> => {
      let settled = false;
      run.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      return !settled;
    };

    it("finalize waits for a writer that holds the encounter row, and then pins what that writer committed", async () => {
      const id = await draft("routine_visit", "rn");
      const holder = await holdLock(id);
      try {
        // The writer (a PUT that already read `draft`) commits its record while still holding the lock.
        await holder.query(
          `INSERT INTO encounter_adl (organization_id, encounter_id, bathing, created_by_membership_id, updated_by_membership_id)
           VALUES ($1,$2,'limited_assist',$3,$3)`,
          [ORG_A, id, membershipOf[ORG_A]],
        );
        const finalize = svc.finalize(ORG_A, id, SERVICE_DATE as never);
        expect(await parked(finalize), "finalize is parked on the encounter row lock").toBe(true);
        await release(holder, "COMMIT");
        await finalize;
      } finally {
        await release(holder, "ROLLBACK");
      }
      const note = await svc.renderPayload(ORG_A, id);
      expect(note.pinned).toBe(true);
      expect(note.final).toContain(STATES_ADL);
    });

    it("a PUT waits for finalize's lock and is then refused: the record is not stored and the pinned note does not state it", async () => {
      const id = await draft("routine_visit", "rn");
      const findings = createDrizzleFindingsService({
        db: handle.db,
        clock: () => new Date(LIVE_NOW),
      });
      const holder = await holdLock(id);
      let put: Promise<unknown>;
      try {
        put = findings.putAdl(ORG_A, id, ADL_BODY, membershipOf[ORG_A]);
        put.catch(() => undefined);
        expect(await parked(put), "the PUT is parked on the encounter row lock").toBe(true);
        // While the lock is held the encounter is finalized (what finalize commits under the same lock).
        await holder.query(
          "UPDATE encounter SET status='finalized', vocab_version_id=gen_random_uuid() WHERE id=$1",
          [id],
        );
        await release(holder, "COMMIT");
        await expect(put).rejects.toMatchObject({
          code: "NOTE_PINNED_AT_FINALIZE",
          statusCode: 409,
        });
      } finally {
        await release(holder, "ROLLBACK");
      }
      expect(await adlRows(id)).toBe(0);
    });

    it("racing for real (Promise.all) always ends consistent: either the pinned note states the record, or the PUT was refused 409", async () => {
      const findings = createDrizzleFindingsService({
        db: handle.db,
        clock: () => new Date(LIVE_NOW),
      });
      const outcomes = { landed: 0, refused: 0 };
      for (let round = 0; round < 8; round++) {
        const id = await draft("routine_visit", "rn");
        const [put, fin] = await Promise.allSettled([
          findings.putAdl(ORG_A, id, ADL_BODY, membershipOf[ORG_A]),
          svc.finalize(ORG_A, id, SERVICE_DATE as never),
        ]);
        expect(fin.status, `round ${round}: finalize`).toBe("fulfilled");
        const note = await svc.renderPayload(ORG_A, id);
        expect(note.pinned, `round ${round}`).toBe(true);
        if (put.status === "fulfilled") {
          outcomes.landed++;
          expect(await adlRows(id), `round ${round}: stored`).toBe(1);
          expect(note.final, `round ${round}: the pinned note states what was stored`).toContain(
            STATES_ADL,
          );
        } else {
          outcomes.refused++;
          expect(put.reason, `round ${round}`).toMatchObject({ code: "NOTE_PINNED_AT_FINALIZE" });
          expect(await adlRows(id), `round ${round}: nothing stored`).toBe(0);
          expect(note.final, `round ${round}: the pinned note does not state it`).not.toContain(
            STATES_ADL,
          );
        }
      }
      expect(outcomes.landed + outcomes.refused).toBe(8);
    });
  });

  it("§2.6 — a PINNED note reads no wounds, and a wound recorded after sign changes neither its text nor its edit-stale flag", async () => {
    const id = await draft("routine_visit", "rn");
    // An unpinned note previews live, so it consults M9 for the wounds the visit recorded.
    woundReads.length = 0;
    recordedWounds = [];
    const draftView = await woundSvc.getSelections(ORG_A, id);
    expect(woundReads).toEqual([id]);
    // The author edits the note text, then finalizes and signs it unchanged.
    await woundSvc.updateSelections(
      ORG_A,
      id,
      draftView.version,
      { sections: draftView.sections, editedNarrative: "The author's own words about this visit." },
      membershipOf[ORG_A],
    );
    await woundSvc.finalize(ORG_A, id, SERVICE_DATE as never);
    await woundSvc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    const before = await woundSvc.getSelections(ORG_A, id);

    // A wound is recorded for the visit afterwards (or one of its observations is corrected): M9's answer is now different.
    recordedWounds = [{ site: "sacrum", etiology: "pressure_injury", stage: "stage_2" }];
    woundReads.length = 0;
    const render = await woundSvc.renderPayload(ORG_A, id);
    const after = await woundSvc.getSelections(ORG_A, id);

    // The signed note is its pin: no wound read at all (a non-seam M9 error could otherwise turn the render of a legal document into
    // a 500), the text is what was signed, and the flag a clinician acts on cannot flip on a note that was signed unchanged.
    expect(woundReads).toEqual([]);
    expect(render).toMatchObject({
      pinned: true,
      clinicianEdited: true,
      final: "The author's own words about this visit.",
    });
    expect(after.editedNarrativeStale).toBe(false);
    expect(after.layer1Preview).not.toContain("sacrum");
    expect(after).toEqual(before);
    recordedWounds = [];
  });

  it("§3.6 — the crypto-shred now has something to shred: an erased note's ciphers go empty", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    // The eraser has always handled `hearthnote_assembled_output` — it ran against a table that had never
    // held a row. This is the first time the §3.6 cipher-column shred has had one. Only the shred is driven
    // here, as the real `chartwarden_destruction` login: the app role (`handle`) holds UPDATE on no sealed
    // table by design (append-only), and the eraser never runs as it.
    const store = createDrizzleEncounterEraseStore(destructionHandle.db);
    await store.cryptoEraseHearthnote(ORG_A, PATIENT);
    const out = await admin.query(
      "SELECT layer1_cipher, final_cipher FROM hearthnote_assembled_output WHERE encounter_id=$1",
      [id],
    );
    expect(out.rowCount).toBe(1);
    expect(out.rows[0].layer1_cipher).toBe("");
    expect(out.rows[0].final_cipher).toBe("");
    // And the render refuses rather than serving an empty note as if it were the record.
    await expect(svc.renderPayload(ORG_A, id)).rejects.toBeTruthy();
  });

  // ── §2.6 D5 Layer-2 (#123) ───────────────────────────────────────────────────────────────────────

  it("§2.6 D5 — enhance answers the ladder's reason, and the same reason the pinned row records", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const out = await svc.enhanceHearthnote(ORG_A, id);
    expect(out).toEqual({ enhanced: false, reason: "kill_switch_active" });
    // The route and `hearthnote_assembled_output.layer2_eligibility` resolve through the SAME ladder,
    // so they cannot say different things about why Layer 2 did not run for this encounter.
    const row = await admin.query(
      "SELECT layer2_eligibility FROM hearthnote_assembled_output WHERE encounter_id=$1",
      [id],
    );
    expect(row.rows[0].layer2_eligibility).toBe(out.reason);
  });

  it("§2.6 D5 — the decision route's 404 is a real absence: a REAL modification row gets a 200", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const outputId = (
      await admin.query("SELECT id FROM hearthnote_assembled_output WHERE encounter_id=$1", [id])
    ).rows[0].id as string;

    // An id that names nothing → 404. On its own this is unfalsifiable — a hard-coded refusal looks
    // identical — so the row below is what makes it a real read.
    await expect(
      svc.recordModificationDecision(ORG_A, id, "2f1d4c9e-0000-4000-8000-000000000001"),
    ).rejects.toMatchObject({ statusCode: 404 });

    // Nothing in the product writes `hearthnote_llm_modification` (the Layer-2 dispatch is unbuilt), so
    // this suite writes one directly — the only way to prove the lookup resolves rather than refuses.
    const modId = (
      await admin.query(
        `INSERT INTO hearthnote_llm_modification
           (organization_id, provider_entity_id, location_id, assembled_output_id,
            prompt_template_key, prompt_template_version, model_id,
            tokens_input, tokens_output, latency_ms, diff_json, called_by_membership_id)
         VALUES ($1,$2,$3,$4,'hearthnote.enhance','v1','claude-test',0,0,0,'[]'::jsonb,$5)
         RETURNING id`,
        [ORG_A, SITING_A.providerEntityId, SITING_A.locationId, outputId, membershipOf[ORG_A]],
      )
    ).rows[0].id as string;
    expect(await svc.recordModificationDecision(ORG_A, id, modId)).toEqual({
      modificationId: modId,
    });

    // And it is scoped to its own encounter: the same real modification, asked for under a DIFFERENT
    // encounter, is not found. The route used to echo any id back under any encounter.
    const other = await draft("routine_visit", "rn");
    await expect(svc.recordModificationDecision(ORG_A, other, modId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("§3.6 — the two envelopes are bound to their columns: a blob cannot be moved between them", async () => {
    const sealed = await CIPHERS.freeText.seal(ORG_A, "Family to call if pain escalates.");
    // Same key, same scheme, different AAD — so a free-text envelope written into `final_cipher` fails
    // to open rather than decrypting into the wrong column, and vice versa.
    await expect(
      CIPHERS.narrative.open(ORG_A, sealed, "hearthnote_assembled_output.final_cipher"),
    ).rejects.toThrow();
    // And the org is in the AAD too: another tenant's key ring cannot open this one's note.
    await expect(CIPHERS.freeText.open(ORG_B, sealed)).rejects.toThrow();
  });

  it("§7.7 optimistic concurrency — a stale updateSelections is 409 STALE_VERSION, a fresh one bumps the version", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    await expect(svc.updateSelections(ORG_A, id, 99, EMPTY_TREE, null)).rejects.toMatchObject({
      statusCode: 409,
    });
    const bumped = await svc.updateSelections(ORG_A, id, 0, EMPTY_TREE, null);
    expect(bumped.version).toBe(1);
  });

  it("§2.7 immutability — editing a signed encounter is refused (IMMUTABLE_AFTER_SIGN → 409)", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    await expect(svc.captureVitals(ORG_A, id, { heartRate: 72 }, null)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  // #92 — the vitals read-back, against real rows under the NOBYPASSRLS `chartwarden_app` role. The pure
  // suite proves the projection over in-memory Maps; only this proves the SELECT returns the columns
  // the write actually persisted, that `captured_at` orders them, and that RLS scopes them by tenant.
  it("#92 listVitals round-trips the persisted measurements, newest capture first", async () => {
    // captureVitals: false — this test asserts the EXACT row list its own two captures produce; the
    // #125 auto-capture default would add a third.
    const id = await draft("routine_visit", "rn", { captureVitals: false });
    const first = await svc.captureVitals(
      ORG_A,
      id,
      {
        heartRate: 60,
        temperature: "37.1",
        temperatureUnit: "c",
      },
      null,
    );
    // A distinct `captured_at` — the ordering claim is about the real clock, not an id tiebreak.
    await new Promise((r) => setTimeout(r, 25));
    const second = await svc.captureVitals(
      ORG_A,
      id,
      {
        bpSystolic: 150,
        bpDiastolic: 95,
        spo2: 97,
        painScore: 4,
        painScale: "nrs_0_10",
        weight: "80",
        weightUnit: "kg",
        height: "180",
        heightUnit: "cm",
        bloodGlucose: 110,
        bloodGlucoseUnit: "mg_dl",
      },
      null,
    );

    const read = await svc.listVitals(ORG_A, id);
    expect(read.encounterId).toBe(id);
    expect(read.vitals.map((v) => v.id)).toEqual([second.vitalsId, first.vitalsId]);

    const [newest, oldest] = read.vitals;
    if (!newest || !oldest) throw new Error("expected two vitals sets");
    expect(newest.bpSystolic).toBe(150);
    expect(newest.bpDiastolic).toBe(95);
    expect(newest.spo2).toBe(97);
    expect(newest.painScore).toBe(4);
    expect(newest.painScale).toBe("nrs_0_10");
    expect(newest.weight).toBe("80");
    expect(newest.height).toBe("180");
    expect(newest.bloodGlucose).toBe(110);
    expect(newest.bloodGlucoseUnit).toBe("mg_dl");
    // Stored BMI comes back as stored; flags re-derive to the same answer the write returned.
    expect(newest.bmi).toBe(second.bmi);
    expect(newest.abnormalFlags).toEqual(second.abnormalFlags);
    // A measurement nobody took reads as null on a row that exists — not as a missing key.
    expect(oldest.heartRate).toBe(60);
    expect(oldest.temperature).toBe("37.1");
    expect(oldest.spo2).toBeNull();
    expect(oldest.bmi).toBeNull();
  });

  it("listVitals reports a legacy weight and height with no usable unit instead of letting them vanish", async () => {
    const id = await draft("routine_visit", "rn", { captureVitals: false });
    expect(await svc.listVitals(ORG_A, id)).toMatchObject({
      weightUnitMissing: false,
      heightUnitMissing: false,
    });
    // `vitals.weight_unit` / `height_unit` are nullable with no CHECK, so rows like this exist from before units were required.
    await admin.query(
      `INSERT INTO vitals (organization_id, encounter_id, captured_at, weight, height) VALUES ($1,$2,now(),'150','68')`,
      [ORG_A, id],
    );
    const read = await svc.listVitals(ORG_A, id);
    expect(read.weightUnitMissing).toBe(true);
    expect(read.heightUnitMissing).toBe(true);
    // ...and the note states neither (a unit is never guessed), so the stored values are not silently turned into a BMI.
    const note = await svc.getSelections(ORG_A, id);
    expect(note.layer1Preview).not.toContain("150");
    expect(note.layer1Preview).not.toContain("BMI");
  });

  it("#92 listVitals survives the encounter being signed (the record stays retrievable)", async () => {
    // captureVitals: false + the full roster in ONE call — §2.6 check 2 (#125) now requires it for a
    // routine_visit to finalize at all, and this test's own assertion is the exact single row it wrote.
    const id = await draft("routine_visit", "rn", { captureVitals: false });
    const written = await svc.captureVitals(
      ORG_A,
      id,
      {
        heartRate: 72,
        bpSystolic: 118,
        bpDiastolic: 76,
        respiratoryRate: 16,
        temperature: "98.6",
        temperatureUnit: "f",
        spo2: 98,
        painScore: 0,
        painScale: "nrs_0_10",
      },
      null,
    );
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    // Writing is refused after signing (§2.7); READING must not be — 42 CFR 418.104 requires the
    // signed record be retrievable, and it is the signed state the record exists in.
    const read = await svc.listVitals(ORG_A, id);
    expect(read.vitals.map((v) => v.id)).toEqual([written.vitalsId]);
    expect(read.vitals[0]?.heartRate).toBe(72);
  });

  it("#92 RLS — org B cannot read org A's vitals, and gets a non-leaking 404 not an empty list", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.captureVitals(ORG_A, id, { heartRate: 72 }, null);
    await expect(svc.listVitals(ORG_B, id)).rejects.toMatchObject({ statusCode: 404 });
  });

  // ── §2.6 HearthNote selections (#114) ─────────────────────────────────────────────────────────────
  //
  // The two selections PATCHes published a required body, parsed none of it, bumped `version` and
  // returned 200. Nothing had ever written a `hearthnote_selection` row — the only code that touched the
  // three hearthnote tables was the ERASER. These cases drive the real Drizzle path as the NOBYPASSRLS
  // role and read the row back out of Postgres.

  it("§2.6 — the tree is PERSISTED to hearthnote_selection and reads back assembled", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    const written = await svc.updateSelections(ORG_A, id, 0, TREE, null);
    expect(written.version).toBe(1);
    expect(written.layer1Preview).toContain("2+ dependent edema");

    // The row exists. Asserted against the TABLE, not the service, because "nothing writes this table"
    // is the finding — a service that returns the right shape from memory would satisfy a weaker test.
    const rows = await admin.query(
      "SELECT template_key, template_version, selections, free_text_cipher, provider_entity_id FROM hearthnote_selection WHERE encounter_id=$1",
      [id],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].template_key).toBe("routine_visit:rn");
    expect(rows.rows[0].selections.sections).toHaveLength(1);
    // No cipher is bound in this suite, so the tree carries no free text and the column stays NULL —
    // never plaintext prose in a column named `_cipher`.
    expect(rows.rows[0].free_text_cipher).toBeNull();

    const read = await svc.getSelections(ORG_A, id);
    expect(read.sections).toEqual(TREE.sections);
    expect(read.layer1Preview).toBe(written.layer1Preview);
  });

  it("§2.6 — a second PATCH UPDATES the one row rather than adding a second (mig 0225)", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    await svc.updateSelections(ORG_A, id, 0, TREE, null);
    await svc.updateSelections(
      ORG_A,
      id,
      1,
      {
        sections: [{ sectionId: "assessment", entries: [{ code: "nv.neuro.alert" }] }],
      },
      null,
    );
    const rows = await admin.query(
      "SELECT version, selections FROM hearthnote_selection WHERE encounter_id=$1",
      [id],
    );
    // Before 0225 the "unique" indexes were plain indexes, so this would have been two rows and every
    // reader afterwards would have had to guess which one was the note.
    expect(rows.rowCount).toBe(1);
    expect(Number(rows.rows[0].version)).toBe(1);
    const read = await svc.getSelections(ORG_A, id);
    expect(read.sections[0]?.entries[0]?.code).toBe("nv.neuro.alert");
  });

  it("§3.6 — free text is REFUSED with no cipher bound, and nothing is written", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    await expect(
      noCipherSvc.updateSelections(
        ORG_A,
        id,
        0,
        {
          sections: [{ sectionId: "plan", entries: [], freeText: "Family to call overnight." }],
        },
        null,
      ),
    ).rejects.toMatchObject({ statusCode: 503, code: "HEARTHNOTE_CIPHER_UNBOUND" });
    const rows = await admin.query("SELECT 1 FROM hearthnote_selection WHERE encounter_id=$1", [
      id,
    ]);
    expect(rows.rowCount).toBe(0);
    // The refusal is a refusal, not a partial write: the encounter's own version did not move either.
    expect((await svc.getEncounter(ORG_A, id)).version).toBe(0);
  });

  it("§3.6 — with a cipher bound, the prose round-trips and is NEVER stored in the clear", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    const prose = "Family to call if pain escalates overnight.";
    const written = await svc.updateSelections(
      ORG_A,
      id,
      0,
      {
        sections: [{ sectionId: "plan", entries: [], freeText: prose }],
      },
      null,
    );
    expect(written.layer1Preview).toContain(prose);

    const rows = await admin.query(
      "SELECT selections, free_text_cipher FROM hearthnote_selection WHERE encounter_id=$1",
      [id],
    );
    expect(rows.rows[0].free_text_cipher).not.toBeNull();
    expect(rows.rows[0].free_text_cipher).not.toContain(prose);
    // And it is not hiding in the structured column either — the split is the §3.6 minimization rule.
    expect(JSON.stringify(rows.rows[0].selections)).not.toContain(prose);

    const read = await svc.getSelections(ORG_A, id);
    expect(read.sections[0]?.freeText).toBe(prose);
  });

  it("the M22 render seam 404s with no note, and serves the assembled one after a PATCH", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    // Was a 200 with `final: ""` — an empty note reported as a successful render.
    await expect(svc.renderPayload(ORG_A, id)).rejects.toMatchObject({ statusCode: 404 });
    await svc.updateSelections(ORG_A, id, 0, TREE, null);
    const rendered = await svc.renderPayload(ORG_A, id);
    expect(rendered.final).toContain("Assessment");
    expect(rendered.final).toContain("cardiovascularly stable");
  });

  it("RLS — org B cannot read or write org A's hearthnote_selection (non-leaking 404)", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    await svc.updateSelections(ORG_A, id, 0, TREE, null);
    await expect(svc.getSelections(ORG_B, id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(svc.updateSelections(ORG_B, id, 1, TREE, null)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(svc.renderPayload(ORG_B, id)).rejects.toMatchObject({ statusCode: 404 });
    // Org A's note is untouched by org B's attempt.
    expect((await svc.getSelections(ORG_A, id)).sections).toEqual(TREE.sections);
  });

  // ── §2.6 Layer-3 compliance gate (#121) ───────────────────────────────────────────────────────────
  //
  // `transitionEncounter` enforced `gatePreviewPassed`/`gatePassed` correctly and all four callers in
  // this file's subject handed it the literal `true`, so an encounter with nothing documented in any of
  // its four required sections finalized, signed, and emitted `m8.encounter.signed`. These cases drive
  // the real Drizzle path and assert against the TABLE — the row must still be a draft afterwards.

  it("§2.6 — an undocumented encounter does not finalize, and the ROW stays draft", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    await expect(svc.finalize(ORG_A, id, SERVICE_DATE as never)).rejects.toMatchObject({
      statusCode: 422,
      code: "COMPLIANCE_GATE_FAILED",
    });
    const rows = await admin.query("SELECT status, vocab_version_id FROM encounter WHERE id=$1", [
      id,
    ]);
    expect(rows.rows[0].status).toBe("draft");
    // The D11 pin is a finalize side-effect, so a refused finalize must not have left one behind.
    expect(rows.rows[0].vocab_version_id).toBeNull();
    expect(await eventsFor(id)).not.toContain("m8.encounter.finalized");
  });

  it("§2.6 — a note documented short of its required sections is refused, per section", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    // Only two of the four required sections for routine_visit × rn.
    await svc.updateSelections(
      ORG_A,
      id,
      0,
      {
        sections: [
          { sectionId: "chief_concern", entries: [{ code: "nv.cv.stable" }] },
          { sectionId: "assessment", entries: [{ code: "nv.neuro.alert" }] },
        ],
      },
      null,
    );
    const err = await svc.finalize(ORG_A, id, SERVICE_DATE as never).catch((e: unknown) => e);
    const details = (err as { details?: Array<{ field?: string }> }).details ?? [];
    expect(details.map((d) => d.field).sort()).toEqual(["plan", "vitals_review"]);
  });

  // WF09 step 1 — the slot and contradiction rules on the REAL write path, against the TABLE. The in-memory
  // service pins the rule; this proves the Drizzle service enforces it inside its transaction.
  it("WF09 — an out-of-range slot value is refused on the real write path, and nothing is stored", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    await expect(
      svc.updateSelections(
        ORG_A,
        id,
        0,
        {
          sections: [
            {
              sectionId: "assessment",
              entries: [{ code: "nv.resp.dyspnea", params: { o2_lpm: 79 } }],
            },
          ],
        },
        null,
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: "INVALID_SELECTION" });
    const rows = await admin.query("SELECT 1 FROM hearthnote_selection WHERE encounter_id=$1", [
      id,
    ]);
    expect(rows.rowCount).toBe(0);
  });

  it("WF09 — a half-filled statement saves as a draft but is refused at finalize, and the ROW stays draft", async () => {
    const id = await draft("routine_visit", "rn", { document: false, captureVitals: false });
    const sections = requiredSectionSelections(
      "routine_visit" as never,
      "rn" as never,
    ).sections.map((s) =>
      s.sectionId === "assessment"
        ? { ...s, entries: [{ code: "nv.cv.edema", params: { edema_grade: "" } }] }
        : s,
    );
    await svc.updateSelections(ORG_A, id, 0, { sections }, null);
    const vitals = requiredVitalsCapture("routine_visit" as never, "rn" as never);
    if (vitals) await svc.captureVitals(ORG_A, id, vitals, null);

    await expect(svc.finalize(ORG_A, id, SERVICE_DATE as never)).rejects.toMatchObject({
      statusCode: 422,
      code: "INVALID_SELECTION",
    });
    const row = await admin.query("SELECT status, vocab_version_id FROM encounter WHERE id=$1", [
      id,
    ]);
    expect(row.rows[0].status).toBe("draft");
    expect(row.rows[0].vocab_version_id).toBeNull();
  });

  it("WF09 — the note states the visit's vitals: on the draft read, on the write preview, and in the bytes pinned at finalize", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.captureVitals(
      ORG_A,
      id,
      { heartRate: 91, temperature: "98.6", temperatureUnit: "f" as never },
      null,
    );

    const read = await svc.getSelections(ORG_A, id);
    expect(read.layer1Preview).toContain("Vital Signs Review\nVital signs: ");
    expect(read.layer1Preview).toContain("heart rate 91 bpm");
    expect(read.layer1Preview).toContain("temperature 98.6 °F");

    const saved = await svc.updateSelections(
      ORG_A,
      id,
      read.version,
      { sections: read.sections },
      null,
    );
    expect(saved.layer1Preview).toBe(read.layer1Preview);

    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const pinned = await svc.renderPayload(ORG_A, id);
    expect(pinned.pinned).toBe(true);
    expect(pinned.final).toContain("heart rate 91 bpm");
  });

  it("WF09 — a linked fall is stored on the row, stated in the note, pinned at finalize, and cleared with the reason", async () => {
    const id = await draft("routine_visit", "rn");
    const row = async () =>
      (
        await admin.query(
          "SELECT fall_incident_id, to_char(fall_occurred_on, 'YYYY-MM-DD') AS on FROM encounter WHERE id=$1",
          [id],
        )
      ).rows[0] as { fall_incident_id: string | null; on: string | null };
    const read = await fallSvc.getSelections(ORG_A, id);
    const withReason = (code: string) =>
      read.sections.map((s) =>
        s.sectionId === "chief_concern" ? { ...s, entries: [{ code }] } : s,
      );

    expect((await fallSvc.listFallIncidents(ORG_A, id, null)).incidents).toEqual([
      { incidentId: RECORDED_FALL, occurredOn: "2026-01-13", severity: "moderate" },
    ]);

    // Linking a fall the register does not hold for this patient is refused, and nothing is stored.
    await expect(
      fallSvc.updateSelections(
        ORG_A,
        id,
        read.version,
        {
          sections: withReason("nv.reason.fall_followup"),
          fallIncidentId: "f9999999-9999-4999-8999-999999999999",
        },
        null,
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: "INVALID_SELECTION" });
    expect(await row()).toEqual({ fall_incident_id: null, on: null });

    const saved = await fallSvc.updateSelections(
      ORG_A,
      id,
      read.version,
      { sections: withReason("nv.reason.fall_followup"), fallIncidentId: RECORDED_FALL },
      null,
    );
    expect(saved.layer1Preview).toContain(
      "This visit is a follow-up after a recent fall. The fall occurred on 2026-01-13.",
    );
    expect(await row()).toEqual({ fall_incident_id: RECORDED_FALL, on: "2026-01-13" });
    expect((await fallSvc.getSelections(ORG_A, id)).fallIncident).toEqual({
      incidentId: RECORDED_FALL,
      occurredOn: "2026-01-13",
    });

    // Another reason clears the link, in the row and in what the note says.
    const other = await fallSvc.updateSelections(
      ORG_A,
      id,
      saved.version,
      { sections: withReason("nv.reason.pain") },
      null,
    );
    expect(other.layer1Preview).not.toContain("The fall occurred");
    expect(await row()).toEqual({ fall_incident_id: null, on: null });

    // Back to the fall: the date is in the bytes pinned at finalize.
    const relinked = await fallSvc.updateSelections(
      ORG_A,
      id,
      other.version,
      { sections: withReason("nv.reason.fall_followup"), fallIncidentId: RECORDED_FALL },
      null,
    );
    expect(relinked.layer1Preview).toContain("The fall occurred on 2026-01-13.");
    await fallSvc.finalize(ORG_A, id, SERVICE_DATE as never);
    const pinned = await fallSvc.renderPayload(ORG_A, id);
    expect(pinned.pinned).toBe(true);
    expect(pinned.final).toContain("The fall occurred on 2026-01-13.");
  });

  it("WF09 — the author's edit of the note text is sealed with the draft, refused when stale, and is what is pinned and flagged at finalize", async () => {
    const id = await draft("routine_visit", "rn");
    const EDIT = "Mrs. W was seen at home. She is comfortable and her daughter is at the bedside.";
    const read0 = await svc.getSelections(ORG_A, id);
    const save = (version: number, body: Record<string, unknown>) =>
      svc.updateSelections(ORG_A, id, version, { sections: read0.sections, ...body }, null);

    const saved = await save(read0.version, { editedNarrative: EDIT });
    const view = await svc.getSelections(ORG_A, id);
    expect(view.editedNarrative).toBe(EDIT);
    expect(view.editedNarrativeStale).toBe(false);
    expect(view.layer1Preview).toBe(saved.layer1Preview); // the generated text is untouched

    // The edit is sealed: the prose column never holds it in the clear.
    const cipher = (
      await admin.query("SELECT free_text_cipher FROM hearthnote_selection WHERE encounter_id=$1", [
        id,
      ])
    ).rows[0].free_text_cipher as string;
    expect(cipher).not.toContain("daughter");

    // The vitals change after the edit: it is stale, and finalizing on it is refused with the row still a draft.
    await svc.captureVitals(ORG_A, id, { heartRate: 88 }, null);
    expect((await svc.getSelections(ORG_A, id)).editedNarrativeStale).toBe(true);
    await expect(svc.finalize(ORG_A, id, SERVICE_DATE as never)).rejects.toMatchObject({
      statusCode: 409,
      code: "NARRATIVE_EDIT_STALE",
    });
    expect(
      (await admin.query("SELECT status FROM encounter WHERE id=$1", [id])).rows[0].status,
    ).toBe("draft");
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM hearthnote_assembled_output WHERE encounter_id=$1",
          [id],
        )
      ).rows[0].n,
    ).toBe(0);

    // Applying the text again rebases it; finalize pins the author's text, flagged, with the generated text kept beside it.
    await save((await svc.getSelections(ORG_A, id)).version, { editedNarrative: EDIT });
    expect((await svc.getSelections(ORG_A, id)).editedNarrativeStale).toBe(false);
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const pinned = await svc.renderPayload(ORG_A, id);
    expect(pinned).toMatchObject({ final: EDIT, pinned: true, clinicianEdited: true });
    const row = (
      await admin.query(
        "SELECT clinician_edited FROM hearthnote_assembled_output WHERE encounter_id=$1",
        [id],
      )
    ).rows[0];
    expect(row.clinician_edited).toBe(true);
    expect((await svc.getEncounter(ORG_A, id)).finalDocumentationEdited).toBe(true);
  });

  it("WF09 — a note that was never edited pins the generated text, unflagged", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const pinned = await svc.renderPayload(ORG_A, id);
    expect(pinned.clinicianEdited).toBe(false);
    expect((await svc.getEncounter(ORG_A, id)).finalDocumentationEdited).toBe(false);
  });

  it("§2.6 check 2 (#125) — a routine_visit missing a required vital is refused at finalize, per field; clinically_not_indicated is a real escape", async () => {
    const id = await draft("routine_visit", "rn", { captureVitals: false });
    // Every roster field but BP: the gate runs as a PREVIEW at finalize (same as check 1), so a note
    // missing a required vital never reaches `finalized` in the first place.
    await svc.captureVitals(
      ORG_A,
      id,
      {
        heartRate: 72,
        respiratoryRate: 16,
        temperature: "98.6",
        temperatureUnit: "f",
        spo2: 98,
        painScore: 0,
        painScale: "nrs_0_10",
      },
      null,
    );
    const err = await svc.finalize(ORG_A, id, SERVICE_DATE as never).catch((e: unknown) => e);
    const details = (err as { details?: Array<{ field?: string; code?: string }> }).details ?? [];
    expect(details).toContainEqual(expect.objectContaining({ field: "bp", code: "MISSING_VITAL" }));
    const draftRow = await admin.query("SELECT status FROM encounter WHERE id=$1", [id]);
    expect(draftRow.rows[0].status).toBe("draft");

    // The same encounter, with BP marked clinically not indicated and a reason ≥20 chars, finalizes
    // and signs — the escape hatch, reachable for the first time (#125's acceptance criterion).
    await svc.captureVitals(
      ORG_A,
      id,
      {
        clinicallyNotIndicatedFields: ["bp"],
        clinicallyNotIndicatedReason: "patient refused cuff placement this visit",
      },
      null,
    );
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    const signed = await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    expect(signed.status).toBe("signed");
  });

  it("§2.6 check 3 (#125) — a recert_visit missing a required scale blocks the SIGN of a fully documented note; the row stays finalized on the refusal", async () => {
    latestScales = new Set(["pps", "esas_r"]); // both present — finalize sees a satisfied gate.
    try {
      const id = await draft("recert_visit", "rn");
      await svc.finalize(ORG_A, id, SERVICE_DATE as never);
      latestScales = new Set(["pps"]); // ESAS drops out before sign — mirrors the M7-overdue shape.
      await expect(svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).rejects.toMatchObject({
        statusCode: 422,
        code: "COMPLIANCE_GATE_FAILED",
      });
      const rows = await admin.query("SELECT status FROM encounter WHERE id=$1", [id]);
      expect(rows.rows[0].status).toBe("finalized");
      expect(await eventsFor(id)).not.toContain("m8.encounter.signed");

      latestScales = new Set(["pps", "esas_r"]);
      const signed = await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      expect(signed.status).toBe("signed");
    } finally {
      latestScales = new Set();
    }
  });

  it("§2.6 check 6 — an overdue M7 care plan blocks the SIGN of a fully documented note", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    carePlanOverdue = {
      planId: "cp_1",
      patientId: PATIENT,
      overdue: true,
      initialOverdue: false,
      reviewOverdue: true,
      initialDueAt: "2026-01-06T00:00:00.000Z",
      nextReviewDueAt: "2026-01-20T00:00:00.000Z",
    };
    try {
      await expect(svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).rejects.toMatchObject({
        statusCode: 422,
        code: "COMPLIANCE_GATE_FAILED",
      });
      const rows = await admin.query("SELECT status FROM encounter WHERE id=$1", [id]);
      expect(rows.rows[0].status).toBe("finalized");
      expect(await eventsFor(id)).not.toContain("m8.encounter.signed");
      // No signature provenance row either — a refused sign leaves no CoP 418.104(c) trail.
      const sigs = await admin.query("SELECT 1 FROM encounter_signature WHERE encounter_id=$1", [
        id,
      ]);
      expect(sigs.rowCount).toBe(0);
    } finally {
      carePlanOverdue = null;
    }
    // With the plan back in window the same encounter signs — so the block was the plan, not the note.
    const signed = await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    expect(signed.status).toBe("signed");
  });

  it("§2.6 — an addendum with nothing in it does not finalize", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
    const a = await svc.createAddendum(ORG_A, id, {
      reason: "Correcting the signed encounter documentation.",
      authorMembershipId: ACTOR_A.membershipId,
    });
    await expect(svc.finalizeAddendum(ORG_A, id, a.id, FINALIZER_A)).rejects.toMatchObject({
      statusCode: 422,
      code: "COMPLIANCE_GATE_FAILED",
    });
    const rows = await admin.query("SELECT status FROM encounter_addendum WHERE id=$1", [a.id]);
    expect(rows.rows[0].status).toBe("draft");
  });

  // ── §2.6 check 10 / §2.4 D3 — the cosigner-exists guard (#124) ────────────────────────────────────

  it("§2.6 check 10 — an LPN note refuses to sign when the patient has no RN case manager", async () => {
    const id = await draft("routine_visit", "lpn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await admin.query(
      "UPDATE patient_assignment SET unassigned_at = CURRENT_DATE WHERE patient_id=$1 AND role='primary_rn'",
      [PATIENT],
    );
    try {
      await expect(svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).rejects.toMatchObject({
        statusCode: 422,
        code: "NO_ELIGIBLE_COSIGNER",
      });
      // A refused sign writes NOTHING: the row is still finalized, there is no CoP 418.104(c)
      // signature row, and no cosignature_request routed at nobody.
      const enc = await admin.query("SELECT status FROM encounter WHERE id=$1", [id]);
      expect(enc.rows[0].status).toBe("finalized");
      expect(
        (await admin.query("SELECT 1 FROM encounter_signature WHERE encounter_id=$1", [id]))
          .rowCount,
      ).toBe(0);
      expect(
        (await admin.query("SELECT 1 FROM cosignature_request WHERE encounter_id=$1", [id]))
          .rowCount,
      ).toBe(0);
      expect(await eventsFor(id)).not.toContain("m8.encounter.signed");
    } finally {
      await admin.query(
        "UPDATE patient_assignment SET unassigned_at = NULL WHERE patient_id=$1 AND role='primary_rn'",
        [PATIENT],
      );
    }
    // Re-assigned, the SAME encounter signs — so the refusal was the missing case manager, not the note.
    expect((await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).status).toBe("cosign_pending");
  });

  it("§2.6 check 10 — a case manager whose MEMBERSHIP has lapsed is not an eligible cosigner", async () => {
    const id = await draft("routine_visit", "lpn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    // The assignment stays open; only the membership goes. An RN who has left the agency cannot
    // cosign, and routing to their stale membership id would send the duty to nobody.
    await admin.query("UPDATE membership SET status='revoked' WHERE id=$1", [
      CASE_MANAGER_MEMBERSHIP_ID,
    ]);
    try {
      await expect(svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).rejects.toMatchObject({
        statusCode: 422,
        code: "NO_ELIGIBLE_COSIGNER",
      });
    } finally {
      await admin.query("UPDATE membership SET status='active' WHERE id=$1", [
        CASE_MANAGER_MEMBERSHIP_ID,
      ]);
    }
  });

  it("§2.6 check 10 — an RN note never asks the question: no case manager, still signs", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);
    await admin.query(
      "UPDATE patient_assignment SET unassigned_at = CURRENT_DATE WHERE patient_id=$1 AND role='primary_rn'",
      [PATIENT],
    );
    try {
      // Only lpn/chha route a cosignature (§2.3), so the guard must not become a new way for an RN
      // note to fail — the discipline decides, not the assignment roster.
      expect((await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS)).status).toBe("signed");
    } finally {
      await admin.query(
        "UPDATE patient_assignment SET unassigned_at = NULL WHERE patient_id=$1 AND role='primary_rn'",
        [PATIENT],
      );
    }
  });

  // ── §2.7 D11 the vocabulary version pin (#128) ────────────────────────────────────────────────────
  //
  // Finalize used to write ONE constant sentinel uuid (`…0000d8`) into `encounter.vocab_version_id` on
  // every encounter the platform had ever signed. It satisfied the `encounter_vocab_pinned_when_finalized`
  // CHECK and identified nothing, so §2.6 check 12 could be evaluated against it in neither direction and
  // `checkVocabVersion` — the §2.7 guard, written in M8-T04 — was reached by no production path.
  //
  // The pure suite proves the rule over the in-memory slice. Only these prove the value that actually
  // lands in Postgres, on both tables, and that they cannot disagree.

  const RETIRED_SENTINEL = "00000000-0000-4000-8000-0000000000d8";

  it("#128 finalize pins the real corpus release on the encounter row — never the sentinel", async () => {
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);

    const { rows } = await admin.query("SELECT vocab_version_id FROM encounter WHERE id=$1", [id]);
    const pinned = rows[0].vocab_version_id as string;
    expect(pinned).not.toBe(RETIRED_SENTINEL);
    expect(pinned).toBe(activeNarrativeVocabRelease(VOCAB_VERSION).id);
    // The stored uuid decodes back to a named corpus — the whole point of D11 for a retained record.
    expect(narrativeVocabReleaseById(pinned)?.version).toBe(VOCAB_VERSION);
  });

  it("#128 the encounter row and its assembled output carry the SAME pin", async () => {
    // Resolved once per finalize, so the version the bytes were assembled under cannot drift from the
    // version the encounter claims. #122 pinned the bytes; this is what they are pinned AGAINST.
    const id = await draft("routine_visit", "rn");
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);

    const enc = await admin.query("SELECT vocab_version_id FROM encounter WHERE id=$1", [id]);
    const out = await admin.query(
      "SELECT vocab_version_id FROM hearthnote_assembled_output WHERE encounter_id=$1",
      [id],
    );
    expect(out.rows.length).toBe(1);
    expect(out.rows[0].vocab_version_id).toBe(enc.rows[0].vocab_version_id);
    expect(out.rows[0].vocab_version_id).not.toBe(RETIRED_SENTINEL);
  });

  it("#128 the §2.7 guard REFUSES a draft authored against an older corpus, and the row stays draft", async () => {
    const id = await draft("routine_visit", "rn");
    // Model the mid-draft corpus flip: the selections were saved under an earlier release. The column
    // is written by the production upsert, so this is the same fact finalize reads, not a stand-in.
    await admin.query("UPDATE hearthnote_selection SET template_version=$1 WHERE encounter_id=$2", [
      "narrative-vocab@2026.05.0",
      id,
    ]);

    await expect(svc.finalize(ORG_A, id, SERVICE_DATE as never)).rejects.toMatchObject({
      code: "VOCAB_VERSION_MISMATCH",
    });

    const { rows } = await admin.query(
      "SELECT status, vocab_version_id FROM encounter WHERE id=$1",
      [id],
    );
    expect(rows[0].status).toBe("draft");
    expect(rows[0].vocab_version_id).toBeNull(); // the transition did not happen at all
    // …and no assembled output was pinned for a note that never finalized.
    const out = await admin.query(
      "SELECT 1 FROM hearthnote_assembled_output WHERE encounter_id=$1",
      [id],
    );
    expect(out.rows.length).toBe(0);
  });

  it("#128 re-saving the selections restamps the corpus and the finalize then succeeds", async () => {
    const id = await draft("routine_visit", "rn");
    await admin.query("UPDATE hearthnote_selection SET template_version=$1 WHERE encounter_id=$2", [
      "narrative-vocab@2026.05.0",
      id,
    ]);
    await expect(svc.finalize(ORG_A, id, SERVICE_DATE as never)).rejects.toThrow();

    const before = await svc.getEncounter(ORG_A, id);
    await svc.updateSelections(
      ORG_A,
      id,
      before?.version as number,
      requiredSectionSelections("routine_visit" as never, "rn" as never),
      null,
    );
    await svc.finalize(ORG_A, id, SERVICE_DATE as never);

    const { rows } = await admin.query("SELECT vocab_version_id FROM encounter WHERE id=$1", [id]);
    expect(rows[0].vocab_version_id).toBe(activeNarrativeVocabRelease(VOCAB_VERSION).id);
  });

  it("#128 a draft voided before it ever finalized pins a real release, satisfying the CHECK", async () => {
    // `encounter_vocab_pinned_when_finalized` demands a pin for every non-draft row, and a voided draft
    // has never assembled anything. It used to take the sentinel; it now takes the corpus current at
    // the void — decodable, and still never confusable with a signed note's pin.
    const id = await draft("routine_visit", "rn");
    await svc.voidEncounter(ORG_A, id, {
      actorMembershipId: CASE_MANAGER_MEMBERSHIP_ID,
      isAdmin: true,
      reason: "documented void reason meeting the 40-character minimum length rule",
      at: SERVICE_DATE as never,
    });

    const { rows } = await admin.query(
      "SELECT status, vocab_version_id FROM encounter WHERE id=$1",
      [id],
    );
    expect(rows[0].status).toBe("voided");
    expect(rows[0].vocab_version_id).not.toBe(RETIRED_SENTINEL);
    expect(narrativeVocabReleaseById(rows[0].vocab_version_id as string)).not.toBeNull();
  });

  // ── F-064 (#159) — care-plan links, at the row ────────────────────────────────────────────────────
  //
  // `POST .../care-plan-links` parsed a body carrying the M7 problem/goal/intervention refs, passed NONE
  // of them on, persisted nothing, and answered 201 with the ENCOUNTER's id as `linkId`. The route
  // service blamed only the un-threaded refs. The other half is here, and is what made the insert
  // IMPOSSIBLE rather than merely unwritten: `encounter_care_plan_link.provider_entity_id` /
  // `location_id` were NOT NULL while the encounter they copy from carried null in both, because 0128
  // relaxed that pair on every OTHER encounter satellite and left this table out.
  describe("F-064 — the care-plan link persists", () => {
    const PROBLEM = "44444444-4444-4444-8444-444444444444";
    const GOAL = "55555555-5555-4555-8555-555555555555";

    it("encounter is sited at createDraft, from M6 — the column 0128 deferred", async () => {
      const id = await draft("routine_visit", "rn");
      const { rows } = await admin.query(
        "SELECT provider_entity_id, location_id FROM encounter WHERE id = $1",
        [id],
      );
      // Both were NULL on every encounter the platform had ever written, and the harness used to patch
      // them in so the signature row's NOT NULLs would hold.
      expect(rows[0].provider_entity_id).toBe(SITING_A.providerEntityId);
      expect(rows[0].location_id).toBe(SITING_A.locationId);
    });

    it("inserts a real row carrying the M7 refs, and returns ITS id", async () => {
      const id = await draft("routine_visit", "rn");
      const link = await svc.addCarePlanLink(
        ORG_A,
        membershipOf[ORG_A],
        id,
        { problemId: PROBLEM, goalId: GOAL },
        LINK_ACTOR_ROLES,
      );
      expect(link.id).not.toBe(id); // the old `linkId` was the encounter's own id
      const { rows } = await admin.query(
        "SELECT * FROM encounter_care_plan_link WHERE encounter_id = $1",
        [id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].problem_id).toBe(PROBLEM);
      expect(rows[0].goal_id).toBe(GOAL);
      expect(rows[0].intervention_id).toBeNull();
      // Copied from the encounter, which is why the encounter had to be sited first.
      expect(rows[0].provider_entity_id).toBe(SITING_A.providerEntityId);
      expect(rows[0].removed_at).toBeNull();
    });

    it("asks the reader under the ACTOR audience (session roles + membership), never patient_level (R-80)", async () => {
      const id = await draft("routine_visit", "rn");
      lastElementsViewer = null;
      await svc.addCarePlanLink(ORG_A, membershipOf[ORG_A], id, { problemId: PROBLEM }, [
        "rn_case_manager",
      ]);
      // The reader's store resolves the per-actor Part 2 verdict from exactly this identity; the service
      // never asserts a verdict itself, and never falls back to the patient-level rule.
      expect(lastElementsViewer).toEqual({
        actor: { roles: ["rn_case_manager"], membershipId: membershipOf[ORG_A] },
      });
    });

    it("refuses a link naming no element before the DB CHECK can raise a 23514", async () => {
      const id = await draft("routine_visit", "rn");
      await expect(
        svc.addCarePlanLink(ORG_A, membershipOf[ORG_A], id, {}, LINK_ACTOR_ROLES),
      ).rejects.toMatchObject({
        code: "CARE_PLAN_LINK_REF_REQUIRED",
        statusCode: 422,
      });
      const { rows } = await admin.query(
        "SELECT count(*)::int AS n FROM encounter_care_plan_link WHERE encounter_id = $1",
        [id],
      );
      expect(rows[0].n).toBe(0);
    });

    it("removal is a soft invalidate: the row survives, the link stops listing", async () => {
      const id = await draft("routine_visit", "rn");
      const link = await svc.addCarePlanLink(
        ORG_A,
        membershipOf[ORG_A],
        id,
        { problemId: PROBLEM },
        LINK_ACTOR_ROLES,
      );
      await svc.removeCarePlanLink(ORG_A, membershipOf[ORG_A], id, link.id);
      expect((await svc.listCarePlanLinks(ORG_A, id)).links).toEqual([]);
      const { rows } = await admin.query(
        "SELECT removed_at, removed_by_membership_id FROM encounter_care_plan_link WHERE id = $1",
        [link.id],
      );
      // `chartwarden_app` holds DELETE on no M8 table (§3.6 append-only), and the M4 write-audit trail is
      // only as good as the rows it describes — so the row stays, marked and attributed.
      expect(rows).toHaveLength(1);
      expect(rows[0].removed_at).not.toBeNull();
      expect(rows[0].removed_by_membership_id).toBe(membershipOf[ORG_A]);
    });

    it("removing an already-removed link is a 404, not a second success", async () => {
      const id = await draft("routine_visit", "rn");
      const link = await svc.addCarePlanLink(
        ORG_A,
        membershipOf[ORG_A],
        id,
        { problemId: PROBLEM },
        LINK_ACTOR_ROLES,
      );
      await svc.removeCarePlanLink(ORG_A, membershipOf[ORG_A], id, link.id);
      await expect(
        svc.removeCarePlanLink(ORG_A, membershipOf[ORG_A], id, link.id),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it("the removal-consistency CHECK refuses an instant with no actor", async () => {
      // `encounter_care_plan_link_removal_consistent` — a removal with no actor is unattributable, and
      // an actor with no instant is not a removal. Only the constraint can prove this.
      const id = await draft("routine_visit", "rn");
      const link = await svc.addCarePlanLink(
        ORG_A,
        membershipOf[ORG_A],
        id,
        { problemId: PROBLEM },
        LINK_ACTOR_ROLES,
      );
      await expect(
        admin.query("UPDATE encounter_care_plan_link SET removed_at = now() WHERE id = $1", [
          link.id,
        ]),
      ).rejects.toThrow(/encounter_care_plan_link_removal_consistent/);
    });
  });

  it("RLS — org B cannot read or write org A's encounter (non-leaking 404)", async () => {
    const id = await draft("routine_visit", "rn", { document: false });
    await expect(svc.getEncounter(ORG_B, id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(svc.finalize(ORG_B, id, SERVICE_DATE as never)).rejects.toMatchObject({
      statusCode: 404,
    });
    const { encounters } = await svc.listEncounters(ORG_B);
    expect(encounters.every((e) => e.id !== id)).toBe(true);
  });

  // ── GAP-069 / GAP-070 — the M8 seam store runs on the REAL tables, as `chartwarden_app` under RLS ─────────
  describe("seam store over the real tables (GAP-069 / GAP-070)", () => {
    const REQ = { organizationId: ORG_A, userId: USER } as never;
    const seamStore = () =>
      createDrizzleEncounterReaderStore(handle.db, {
        outbox: {
          publish: (tx, e) =>
            buildTxOutboxPublisher(buildBootOutboxCatalog([M8_OUTBOX_EVENTS])).publish(
              tx as never,
              { ...e, callerModule: "m8" },
            ),
        },
        narrativeCipher: CIPHERS.narrative,
      });

    it("EncounterCreator writes a real draft row (no phantom id) and emits m8.encounter.created", async () => {
      const { encounterId } = await runWithRequestContext(REQ, () =>
        seamStore().insertDraftEncounter({
          patientId: PATIENT,
          admissionId: ADMISSION,
          encounterType: "telephonic" as never,
          discipline: "rn" as never,
          serviceDate: SERVICE_DATE as never,
          authorMembershipId: membershipOf[ORG_A],
          visitId: null,
        }),
      );
      const { rows } = await admin.query(
        "SELECT status, organization_id, provider_entity_id, location_id FROM encounter WHERE id=$1",
        [encounterId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("draft");
      expect(rows[0].organization_id).toBe(ORG_A);
      expect(rows[0].provider_entity_id).toBe(SITING_A.providerEntityId);
      expect(await eventsFor(encounterId)).toContain("m8.encounter.created");
    });

    it("MileagePayrollReader returns the signed encounter's authoritative miles; a draft's are not payable", async () => {
      const signedId = await draft("routine_visit", "rn");
      await svc.captureMileage(
        ORG_A,
        signedId,
        {
          odometerStart: 2000,
          odometerEnd: 2018,
          source: "odometer",
        },
        null,
      );
      await svc.finalize(ORG_A, signedId, SERVICE_DATE as never);
      await svc.sign(ORG_A, signedId, ACTOR_A, SIGN_ARGS);
      const draftId = await draft("routine_visit", "rn");
      await svc.captureMileage(
        ORG_A,
        draftId,
        {
          odometerStart: 3000,
          odometerEnd: 3050,
          source: "odometer",
        },
        null,
      );
      const rows = await runWithRequestContext(REQ, () =>
        seamStore().mileageForClinician(membershipOf[ORG_A], {
          from: SERVICE_DATE as never,
          to: SERVICE_DATE as never,
        }),
      );
      const forSigned = rows.find((r) => r.encounterId === signedId);
      expect(forSigned?.milesDriven).toBe(18);
      expect(rows.some((r) => r.encounterId === draftId)).toBe(false);
      // RLS: org B's request context sees none of org A's mileage.
      const other = await runWithRequestContext(
        { organizationId: ORG_B, userId: USER } as never,
        () =>
          seamStore().mileageForClinician(membershipOf[ORG_A], {
            from: SERVICE_DATE as never,
            to: SERVICE_DATE as never,
          }),
      );
      expect(other).toEqual([]);
    });

    it("SignedEncountersReader.renderPayloadFor opens the pinned narrative of a signed encounter", async () => {
      const id = await draft("routine_visit", "rn");
      await svc.finalize(ORG_A, id, SERVICE_DATE as never);
      await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      const viaRoute = await svc.renderPayload(ORG_A, id);
      const viaSeam = await runWithRequestContext(REQ, () => seamStore().renderPayload(id));
      expect(viaSeam?.final).toBe(viaRoute.final);
      expect(viaSeam?.final.length).toBeGreaterThan(0);
      expect(viaSeam?.addenda).toEqual([]);
    });

    it("a visit with an M18 bracket signs evv_present, PERSISTS it, and the reader reports it (HVLDL numerator)", async () => {
      const visitId = randomUUID();
      registerSeam("EvvBracketResolver", {
        resolveBracket: async () => ({
          checkInEventId: randomUUID(),
          checkOutEventId: randomUUID(),
          startedAt: "2026-01-15T14:00:00.000Z",
          endedAt: "2026-01-15T15:00:00.000Z",
          bracketState: "evv_present",
        }),
      } as never);
      const d = await svc.createDraft(ORG_A, membershipOf[ORG_A], {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit" as never,
        discipline: "rn" as never,
        serviceDate: SERVICE_DATE as never,
        visitId,
      });
      await svc.updateSelections(
        ORG_A,
        d.id,
        0,
        requiredSectionSelections("routine_visit" as never, "rn" as never),
        null,
      );
      const vitals = requiredVitalsCapture("routine_visit" as never, "rn" as never);
      if (vitals) await svc.captureVitals(ORG_A, d.id, vitals, null);
      await svc.finalize(ORG_A, d.id, SERVICE_DATE as never);
      await svc.sign(ORG_A, d.id, ACTOR_A, SIGN_ARGS);

      const { rows } = await admin.query(
        "SELECT evv_bracket_state, evv_check_in_event_id, started_at, ended_at FROM encounter WHERE id=$1",
        [d.id],
      );
      expect(rows[0].evv_bracket_state).toBe("evv_present");
      expect(rows[0].evv_check_in_event_id).not.toBeNull();
      const digests = await seamStore().signedEncountersForPatientSince(
        ORG_A,
        PATIENT,
        "2026-01-01T00:00:00.000Z",
      );
      const mine = digests.find((x) => x.encounterId === d.id);
      expect(mine?.evvBracketState).toBe("evv_present");
      expect(mine?.durationMinutes).toBe(60);
      const { rows: ev } = await admin.query(
        "SELECT payload FROM outbox_event WHERE aggregate_id=$1 AND event_type='m8.encounter.signed'",
        [d.id],
      );
      expect(ev[0].payload.evvBracketState).toBe("evv_present");
    });

    it("an encounter with no resolvable bracket signs evv_missing_documented in the event AND the reader (one NULL rule)", async () => {
      registerSeam("EvvBracketResolver", { resolveBracket: async () => null } as never);
      const id = await draft("routine_visit", "rn");
      await svc.finalize(ORG_A, id, SERVICE_DATE as never);
      await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      const { rows: ev } = await admin.query(
        "SELECT payload FROM outbox_event WHERE aggregate_id=$1 AND event_type='m8.encounter.signed'",
        [id],
      );
      expect(ev[0].payload.evvBracketState).toBe("evv_missing_documented");
      const digests = await seamStore().signedEncountersForPatientSince(
        ORG_A,
        PATIENT,
        "2026-01-01T00:00:00.000Z",
      );
      expect(digests.find((x) => x.encounterId === id)?.evvBracketState).toBe(
        "evv_missing_documented",
      );
    });
  });

  // Migration 1510 — how a visit was delivered and where its documented time came from. The HARD PRINCIPLE under
  // test: a time is never fabricated (EVV wins, otherwise only what the clinician typed) and a modality is never
  // defaulted to in_person.
  describe("visit delivery at sign (migration 1510)", () => {
    const row = async (id: string) =>
      (
        await admin.query(
          `SELECT status, visit_modality, visit_modality_confirmed_at, visit_modality_confirmed_by,
                  started_at, ended_at, time_source FROM encounter WHERE id=$1`,
          [id],
        )
      ).rows[0];
    const finalized = async (type = "routine_visit", discipline = "rn"): Promise<string> => {
      const id = await draft(type, discipline);
      await svc.finalize(ORG_A, id, SERVICE_DATE as never);
      return id;
    };
    const noEvv = () =>
      registerSeam("EvvBracketResolver", { resolveBracket: async () => null } as never);
    const range = { from: SERVICE_DATE, to: SERVICE_DATE };
    // Every test signs as the same author on the same service date, and a documented bracket may not overlap another one the
    // author documented. So each test starts with no brackets on the books (the freeze trigger is stepped around for this
    // fixture reset only).
    afterEach(async () => {
      await admin.query("ALTER TABLE encounter DISABLE TRIGGER trg_encounter_delivery_freeze");
      try {
        await admin.query(
          "UPDATE encounter SET started_at=NULL, ended_at=NULL, time_source=NULL WHERE started_at IS NOT NULL",
        );
      } finally {
        await admin.query("ALTER TABLE encounter ENABLE TRIGGER trg_encounter_delivery_freeze");
      }
    });
    /** Puts a signed visit back to "never confirmed", as a pre-1510 row is. trg_encounter_delivery_freeze (rightly) refuses to
     *  un-confirm a signed visit, so this fixture, and only this fixture, steps around it. */
    const unconfirm = async (id: string): Promise<void> => {
      await admin.query("ALTER TABLE encounter DISABLE TRIGGER trg_encounter_delivery_freeze");
      try {
        await admin.query(
          `UPDATE encounter SET visit_modality=NULL, visit_modality_confirmed_at=NULL,
                  visit_modality_confirmed_by=NULL WHERE id=$1`,
          [id],
        );
      } finally {
        await admin.query("ALTER TABLE encounter ENABLE TRIGGER trg_encounter_delivery_freeze");
      }
    };

    it("refuses an RN sign with no modality: 422 MODALITY_CONFIRMATION_REQUIRED, nothing written", async () => {
      noEvv();
      const id = await finalized();
      await expect(
        svc.sign(ORG_A, id, ACTOR_A, { at: SERVICE_DATE as never }),
      ).rejects.toMatchObject({ statusCode: 422, code: "MODALITY_CONFIRMATION_REQUIRED" });
      const r = await row(id);
      expect(r.status).toBe("finalized");
      expect(r.visit_modality).toBeNull();
    });

    it("a telephonic encounter opens seeded but UNCONFIRMED, and still has to be confirmed at sign", async () => {
      noEvv();
      const id = await finalized("telephonic", "rn");
      const seeded = await row(id);
      expect(seeded.visit_modality).toBe("telephonic");
      expect(seeded.visit_modality_confirmed_at).toBeNull();
      await expect(
        svc.sign(ORG_A, id, ACTOR_A, { at: SERVICE_DATE as never }),
      ).rejects.toMatchObject({ code: "MODALITY_CONFIRMATION_REQUIRED" });
    });

    it("the confirmed modality is written with who and when", async () => {
      noEvv();
      const id = await finalized();
      await svc.sign(ORG_A, id, ACTOR_A, { at: SERVICE_DATE as never, visitModality: "video" });
      const r = await row(id);
      expect(r.visit_modality).toBe("video");
      expect(r.visit_modality_confirmed_at).not.toBeNull();
      expect(r.visit_modality_confirmed_by).toBe(ACTOR_A.membershipId);
    });

    it("a physician is not asked: signs with no modality and none is invented", async () => {
      noEvv();
      const id = await draft("face_to_face", "md", { faceToFaceEncounterId: await seedF2f() });
      await svc.finalize(ORG_A, id, SERVICE_DATE as never);
      const signed = await svc.sign(ORG_A, id, ACTOR_A, { at: SERVICE_DATE as never });
      expect(signed.status).toBe("signed");
      const r = await row(id);
      expect([r.visit_modality, r.visit_modality_confirmed_at]).toEqual([null, null]);
    });

    it("no EVV and no typed times: started_at / ended_at / time_source stay NULL (never fabricated)", async () => {
      noEvv();
      const id = await finalized();
      await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
      const r = await row(id);
      expect([r.started_at, r.ended_at, r.time_source]).toEqual([null, null, null]);
      const mine = (
        await billableEncountersInRangeForOrg(
          handle.db,
          ORG_A,
          SITING_A.providerEntityId,
          PATIENT,
          range,
        )
      ).find((x) => x.encounterId === id);
      expect(mine?.durationMinutes).toBeNull();
    });

    it("clinician-entered times are stored with time_source 'clinician' and reach the billable reader unrounded", async () => {
      noEvv();
      const id = await finalized();
      await svc.sign(ORG_A, id, ACTOR_A, {
        ...SIGN_ARGS,
        startedAt: "2026-01-15T14:00:00.000Z", // 09:00 org-local, the service date
        endedAt: "2026-01-15T14:52:30.000Z",
      });
      const r = await row(id);
      expect(r.time_source).toBe("clinician");
      expect(new Date(r.started_at).toISOString()).toBe("2026-01-15T14:00:00.000Z");
      const mine = (
        await billableEncountersInRangeForOrg(
          handle.db,
          ORG_A,
          SITING_A.providerEntityId,
          PATIENT,
          range,
        )
      ).find((x) => x.encounterId === id);
      expect(mine).toMatchObject({
        durationMinutes: 52.5,
        visitModality: "in_person",
        visitModalityConfirmed: true,
        timeSource: "clinician",
      });
    });

    it("typed times are refused (503 EVV_BRACKET_UNAVAILABLE) while M18 cannot be asked; no times still signs; a retry once M18 answers stores them", async () => {
      registerSeam("EvvBracketResolver", {
        resolveBracket: async () => {
          throw new Error("m18 unreachable");
        },
      } as never);
      const mk = async (): Promise<string> => {
        const d = await svc.createDraft(ORG_A, membershipOf[ORG_A], {
          patientId: PATIENT,
          admissionId: ADMISSION,
          encounterType: "routine_visit" as never,
          discipline: "rn" as never,
          serviceDate: SERVICE_DATE as never,
          visitId: randomUUID(),
        });
        await svc.updateSelections(
          ORG_A,
          d.id,
          0,
          requiredSectionSelections("routine_visit" as never, "rn" as never),
          null,
        );
        const vitals = requiredVitalsCapture("routine_visit" as never, "rn" as never);
        if (vitals) await svc.captureVitals(ORG_A, d.id, vitals, null);
        await svc.finalize(ORG_A, d.id, SERVICE_DATE as never);
        return d.id;
      };
      const typed = {
        ...SIGN_ARGS,
        startedAt: "2026-01-15T14:00:00.000Z",
        endedAt: "2026-01-15T14:30:00.000Z",
      };
      const refused = await mk();
      const failure = await svc.sign(ORG_A, refused, ACTOR_A, typed).then(
        () => null,
        (e: unknown) => e,
      );
      expect(failure).toMatchObject({ statusCode: 503, code: "EVV_BRACKET_UNAVAILABLE" });
      // The M18 failure is kept as the cause (for the server log's cause chain), not swallowed and not in the response message.
      expect((failure as Error).cause).toMatchObject({ message: "m18 unreachable" });
      expect((failure as Error).message).not.toContain("m18 unreachable");
      const untouched = await row(refused);
      expect(untouched.status).toBe("finalized");
      expect(untouched.started_at).toBeNull();
      expect(untouched.time_source).toBeNull();
      // The same visit signs with no typed times (EVV is never a sign gate): nothing is invented, the columns stay NULL.
      await svc.sign(ORG_A, refused, ACTOR_A, SIGN_ARGS);
      expect(await row(refused)).toMatchObject({
        status: "signed",
        started_at: null,
        time_source: null,
      });
      // Once M18 answers "no bracket", the typed times are the clinician's and are stored as such.
      noEvv();
      const retried = await mk();
      await svc.sign(ORG_A, retried, ACTOR_A, typed);
      expect(await row(retried)).toMatchObject({ status: "signed", time_source: "clinician" });
    });

    it("typed times may not overlap another in-person bracket the same author documented; touching brackets and no times are fine", async () => {
      noEvv();
      const at = (hhmmss: string) => `2026-01-15T${hhmmss}.000Z`;
      const first = await finalized();
      await svc.sign(ORG_A, first, ACTOR_A, {
        ...SIGN_ARGS,
        startedAt: at("16:00:00"),
        endedAt: at("16:50:00"),
      });
      const second = await finalized();
      await expect(
        svc.sign(ORG_A, second, ACTOR_A, {
          ...SIGN_ARGS,
          startedAt: at("16:30:00"),
          endedAt: at("17:00:00"),
        }),
      ).rejects.toMatchObject({ statusCode: 422, code: "VISIT_TIME_OVERLAP" });
      expect((await row(second)).status).toBe("finalized");
      // Touching is not overlapping, and signing without times is never blocked.
      await svc.sign(ORG_A, second, ACTOR_A, {
        ...SIGN_ARGS,
        startedAt: at("16:50:00"),
        endedAt: at("17:20:00"),
      });
      expect(await row(second)).toMatchObject({ status: "signed", time_source: "clinician" });
      const third = await finalized();
      await svc.sign(ORG_A, third, ACTOR_A, SIGN_ARGS);
      expect(await row(third)).toMatchObject({ status: "signed", started_at: null });
    });

    it("two overlapping typed signs by one author racing in the same instant: exactly one bracket is stored", async () => {
      noEvv();
      const at = (hhmmss: string) => `2026-01-15T${hhmmss}.000Z`;
      const a = await finalized();
      const b = await finalized();
      // Without the per-author advisory lock both reads see no clash (neither sees the other's uncommitted row) and both commit.
      const outcomes = await Promise.allSettled([
        svc.sign(ORG_A, a, ACTOR_A, {
          ...SIGN_ARGS,
          startedAt: at("19:00:00"),
          endedAt: at("19:40:00"),
        }),
        svc.sign(ORG_A, b, ACTOR_A, {
          ...SIGN_ARGS,
          startedAt: at("19:20:00"),
          endedAt: at("20:00:00"),
        }),
      ]);
      expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
      const refused = outcomes.find((o): o is PromiseRejectedResult => o.status === "rejected");
      expect(refused?.reason).toMatchObject({ statusCode: 422, code: "VISIT_TIME_OVERLAP" });
      const stored = [await row(a), await row(b)].filter((r) => r.time_source === "clinician");
      expect(stored).toHaveLength(1);
    });

    it("the database refuses what the service refuses: typed times and a confirmed mode are frozen after sign, and the coherence CHECKs hold", async () => {
      noEvv();
      const id = await finalized();
      await svc.sign(ORG_A, id, ACTOR_A, {
        ...SIGN_ARGS,
        startedAt: "2026-01-15T18:00:00.000Z",
        endedAt: "2026-01-15T18:30:00.000Z",
      });
      const attempt = async (sqlText: string): Promise<string> => {
        try {
          await admin.query(sqlText, [id]);
        } catch (e) {
          return (e as Error).message;
        }
        return "ACCEPTED";
      };
      expect(
        await attempt("UPDATE encounter SET ended_at = ended_at + interval '1 hour' WHERE id=$1"),
      ).toMatch(/M8_ENCOUNTER_DELIVERY_FROZEN/);
      expect(await attempt("UPDATE encounter SET time_source='evv' WHERE id=$1")).toMatch(
        /M8_ENCOUNTER_DELIVERY_FROZEN/,
      );
      expect(await attempt("UPDATE encounter SET visit_modality='telephonic' WHERE id=$1")).toMatch(
        /M8_ENCOUNTER_DELIVERY_FROZEN/,
      );
      // Incoherent writes fail on the CHECKs (on an unsigned row, so the freeze is not what answers).
      const draftId = await draft("routine_visit", "rn");
      const incoherent = async (sqlText: string): Promise<string> => {
        try {
          await admin.query(sqlText, [draftId]);
        } catch (e) {
          return (e as Error).message;
        }
        return "ACCEPTED";
      };
      expect(
        await incoherent("UPDATE encounter SET visit_modality_confirmed_at=now() WHERE id=$1"),
      ).toMatch(/encounter_visit_modality_confirmation_chk/);
      expect(await incoherent("UPDATE encounter SET time_source='clinician' WHERE id=$1")).toMatch(
        /encounter_time_source_times_chk/,
      );
      expect(
        await incoherent(
          "UPDATE encounter SET time_source='clinician', started_at=now(), ended_at=now() - interval '1 minute' WHERE id=$1",
        ),
      ).toMatch(/encounter_clinician_times_ordered_chk/);
    });

    it("EVV always wins: typed times are ignored and time_source is 'evv'", async () => {
      registerSeam("EvvBracketResolver", {
        resolveBracket: async () => ({
          checkInEventId: randomUUID(),
          checkOutEventId: randomUUID(),
          startedAt: "2026-01-15T15:00:00.000Z",
          endedAt: "2026-01-15T15:40:00.000Z",
          bracketState: "evv_present",
        }),
      } as never);
      const visitId = randomUUID();
      const d = await svc.createDraft(ORG_A, membershipOf[ORG_A], {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit" as never,
        discipline: "rn" as never,
        serviceDate: SERVICE_DATE as never,
        visitId,
      });
      await svc.updateSelections(
        ORG_A,
        d.id,
        0,
        requiredSectionSelections("routine_visit" as never, "rn" as never),
        null,
      );
      const vitals = requiredVitalsCapture("routine_visit" as never, "rn" as never);
      if (vitals) await svc.captureVitals(ORG_A, d.id, vitals, null);
      await svc.finalize(ORG_A, d.id, SERVICE_DATE as never);
      expect((await svc.getEncounter(ORG_A, d.id)).evvBracketPresent).toBe(true);
      await svc.sign(ORG_A, d.id, ACTOR_A, {
        ...SIGN_ARGS,
        startedAt: "2026-01-15T14:00:00.000Z",
        endedAt: "2026-01-15T14:59:00.000Z",
      });
      const r = await row(d.id);
      expect(r.time_source).toBe("evv");
      expect(new Date(r.started_at).toISOString()).toBe("2026-01-15T15:00:00.000Z");
      expect(new Date(r.ended_at).toISOString()).toBe("2026-01-15T15:40:00.000Z");
    });

    it.each([
      ["an end before the start", "2026-01-15T15:00:00.000Z", "2026-01-15T14:00:00.000Z"],
      ["a time in the future", "2026-01-16T16:30:00.000Z", "2026-01-16T17:30:00.000Z"],
      ["a start on another local day", "2026-01-14T14:00:00.000Z", "2026-01-14T15:00:00.000Z"],
      [
        "offset-less times (read in server-local time otherwise)",
        "2026-01-15T09:00:00",
        "2026-01-15T09:50:00",
      ],
      ["a visit longer than 8 hours", "2026-01-15T13:00:00.000Z", "2026-01-15T21:30:00.000Z"],
    ])(
      "422 VISIT_TIME_INVALID for %s, and the note stays unsigned",
      async (_name, startedAt, endedAt) => {
        noEvv();
        const id = await finalized();
        await expect(
          svc.sign(ORG_A, id, ACTOR_A, { ...SIGN_ARGS, startedAt, endedAt }),
        ).rejects.toMatchObject({ statusCode: 422, code: "VISIT_TIME_INVALID" });
        const r = await row(id);
        expect(r.status).toBe("finalized");
        expect(r.started_at).toBeNull();
      },
    );

    it("a documented visit of exactly 8 hours (with an explicit offset) is stored as 'clinician'", async () => {
      noEvv();
      const id = await finalized();
      await svc.sign(ORG_A, id, ACTOR_A, {
        ...SIGN_ARGS,
        startedAt: "2026-01-15T08:00:00-05:00", // 13:00Z, the service date org-local
        endedAt: "2026-01-15T16:00:00-05:00",
      });
      const r = await row(id);
      expect(r.time_source).toBe("clinician");
      expect(new Date(r.started_at).toISOString()).toBe("2026-01-15T13:00:00.000Z");
      expect(new Date(r.ended_at).toISOString()).toBe("2026-01-15T21:00:00.000Z");
    });

    it("422 MODALITY_CONFLICTS_WITH_VISIT_TYPE: a telephonic encounter type is not signed as in person or video, and stays unsigned", async () => {
      noEvv();
      for (const visitModality of ["in_person", "video"] as const) {
        const id = await finalized("telephonic", "rn");
        await expect(
          svc.sign(ORG_A, id, ACTOR_A, { at: SERVICE_DATE as never, visitModality }),
        ).rejects.toMatchObject({ statusCode: 422, code: "MODALITY_CONFLICTS_WITH_VISIT_TYPE" });
        const r = await row(id);
        expect([r.status, r.visit_modality_confirmed_at]).toEqual(["finalized", null]);
      }
      const id = await finalized("telephonic", "rn");
      await svc.sign(ORG_A, id, ACTOR_A, {
        at: SERVICE_DATE as never,
        visitModality: "telephonic",
      });
      expect((await row(id)).visit_modality).toBe("telephonic");
    });

    it("the sign UPDATE is audited with the real actor (not a NULL actor)", async () => {
      noEvv();
      const id = await finalized();
      await svc.sign(ORG_A, id, { ...ACTOR_A, userId: USER }, SIGN_ARGS);
      const { rows } = await admin.query(
        `SELECT actor_user_id, before->>'visit_modality' AS before_modality,
                after->>'visit_modality' AS after_modality
           FROM audit_event
          WHERE resource_id=$1 AND event_type='encounter.update' AND after->>'status'='signed'`,
        [id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor_user_id: USER, after_modality: "in_person" });
    });

    describe("confirmVisitModality (rows signed before the column existed)", () => {
      /** A signed RN encounter whose modality is back to NULL, as a pre-1510 row would be. */
      const legacySigned = async (): Promise<string> => {
        noEvv();
        const id = await finalized();
        await svc.sign(ORG_A, id, ACTOR_A, SIGN_ARGS);
        await unconfirm(id);
        return id;
      };

      it("the author confirms the modality; only the three modality columns change; the audit trigger records it", async () => {
        const id = await legacySigned();
        const before = await row(id);
        const { rows: auditBefore } = await admin.query(
          "SELECT count(*)::int AS n FROM audit_event WHERE resource_id=$1 AND event_type='encounter.update'",
          [id],
        );
        const out = await svc.confirmVisitModality(ORG_A, id, ACTOR_A, {
          visitModality: "telephonic",
        });
        expect(out.visitModality).toBe("telephonic");
        const after = await row(id);
        expect(after).toMatchObject({
          status: before.status,
          visit_modality: "telephonic",
          visit_modality_confirmed_by: ACTOR_A.membershipId,
        });
        expect(after.visit_modality_confirmed_at).not.toBeNull();
        const { rows: signedAt } = await admin.query(
          "SELECT signed_at FROM encounter WHERE id=$1",
          [id],
        );
        expect(signedAt[0].signed_at).not.toBeNull();
        const { rows: auditAfter } = await admin.query(
          "SELECT count(*)::int AS n FROM audit_event WHERE resource_id=$1 AND event_type='encounter.update'",
          [id],
        );
        expect(auditAfter[0].n).toBeGreaterThan(auditBefore[0].n);
      });

      it("403 for anyone but the author", async () => {
        const id = await legacySigned();
        await expect(
          svc.confirmVisitModality(
            ORG_A,
            id,
            { membershipId: randomUUID(), sessionId: SESSION_A },
            { visitModality: "in_person" },
          ),
        ).rejects.toMatchObject({ statusCode: 403 });
        expect((await row(id)).visit_modality).toBeNull();
      });

      it("409 on an encounter that is not signed yet", async () => {
        noEvv();
        const id = await finalized();
        await expect(
          svc.confirmVisitModality(ORG_A, id, ACTOR_A, { visitModality: "in_person" }),
        ).rejects.toMatchObject({ statusCode: 409, code: "ILLEGAL_TRANSITION" });
      });

      it("404 across tenants (RLS)", async () => {
        const id = await legacySigned();
        await expect(
          svc.confirmVisitModality(ORG_B, id, ACTOR_A, { visitModality: "in_person" }),
        ).rejects.toMatchObject({ statusCode: 404 });
      });

      const mod = async (id: string) =>
        (
          await admin.query(
            `SELECT visit_modality, visit_modality_confirmed_at, visit_modality_confirmed_by, updated_at
               FROM encounter WHERE id=$1`,
            [id],
          )
        ).rows[0];

      it("409 MODALITY_ALREADY_CONFIRMED: a second confirm is refused and the stored modality / confirmer / instant do not move", async () => {
        const id = await legacySigned();
        await svc.confirmVisitModality(ORG_A, id, ACTOR_A, { visitModality: "telephonic" });
        const confirmed = await mod(id);
        // Flipping a confirmed `telephonic` to `in_person` is the SIA-unlocking move this route must refuse.
        await expect(
          svc.confirmVisitModality(ORG_A, id, ACTOR_A, { visitModality: "in_person" }),
        ).rejects.toMatchObject({ statusCode: 409, code: "MODALITY_ALREADY_CONFIRMED" });
        await expect(
          svc.confirmVisitModality(ORG_A, id, ACTOR_A, { visitModality: "telephonic" }),
        ).rejects.toMatchObject({ statusCode: 409, code: "MODALITY_ALREADY_CONFIRMED" });
        expect(await mod(id)).toEqual(confirmed);
      });

      it("409 MODALITY_ALREADY_CONFIRMED on a visit whose modality was confirmed at sign (not only after a legacy confirm)", async () => {
        noEvv();
        const id = await finalized();
        await svc.sign(ORG_A, id, ACTOR_A, {
          at: SERVICE_DATE as never,
          visitModality: "telephonic",
        });
        const signed = await mod(id);
        await expect(
          svc.confirmVisitModality(ORG_A, id, ACTOR_A, { visitModality: "in_person" }),
        ).rejects.toMatchObject({ statusCode: 409, code: "MODALITY_ALREADY_CONFIRMED" });
        expect(await mod(id)).toEqual(signed);
      });

      it("the guard is part of the UPDATE: a confirm that lost the race to a concurrent winner gets the 409 and overwrites nothing", async () => {
        const id = await legacySigned();
        // A second connection confirms the row but has not committed yet: the service's read still sees an
        // UNCONFIRMED row, so only the `visit_modality_confirmed_at IS NULL` predicate on its UPDATE stands
        // between it and overwriting the winner once the winner commits.
        const rival = new Client({ connectionString: DB_URL });
        await rival.connect();
        try {
          await rival.query("BEGIN");
          await rival.query(
            `UPDATE encounter SET visit_modality='telephonic', visit_modality_confirmed_at=now(),
                    visit_modality_confirmed_by=$2 WHERE id=$1`,
            [id, ACTOR_A.membershipId],
          );
          const loser = svc.confirmVisitModality(ORG_A, id, ACTOR_A, {
            visitModality: "in_person",
          });
          const settled = loser.then(
            () => "won",
            (e: { code?: string }) => e.code,
          );
          await new Promise((resolve) => setTimeout(resolve, 300)); // let it read and block on the row lock
          await rival.query("COMMIT");
          expect(await settled).toBe("MODALITY_ALREADY_CONFIRMED");
        } finally {
          await rival.end();
        }
        expect((await mod(id)).visit_modality).toBe("telephonic");
      });

      it("the audit row carries before/after of the three modality columns, the real actor, and a moved updated_at", async () => {
        const id = await legacySigned();
        const before = await mod(id);
        await svc.confirmVisitModality(
          ORG_A,
          id,
          { ...ACTOR_A, userId: USER },
          {
            visitModality: "telephonic",
          },
        );
        const { rows } = await admin.query(
          `SELECT actor_user_id, before, after FROM audit_event
            WHERE resource_id=$1 AND event_type='encounter.update'
            ORDER BY created_at DESC LIMIT 1`,
          [id],
        );
        const audit = rows[0];
        expect(audit.actor_user_id).toBe(USER);
        expect(audit.before).toMatchObject({
          visit_modality: null,
          visit_modality_confirmed_at: null,
          visit_modality_confirmed_by: null,
        });
        expect(audit.after).toMatchObject({
          visit_modality: "telephonic",
          visit_modality_confirmed_by: ACTOR_A.membershipId,
        });
        expect(audit.after.visit_modality_confirmed_at).not.toBeNull();
        expect(audit.after.updated_at).not.toBe(audit.before.updated_at);
        // updated_at is stamped with the confirmation instant (the service clock), in the same UPDATE.
        const after = await mod(id);
        expect(new Date(after.updated_at).getTime()).toBe(Date.parse(LIVE_NOW));
        expect(new Date(after.visit_modality_confirmed_at).getTime()).toBe(Date.parse(LIVE_NOW));
      });

      it("422 MODALITY_CONFLICTS_WITH_VISIT_TYPE: a telephonic encounter type cannot be confirmed in person or video; telephonic is allowed", async () => {
        noEvv();
        const id = await finalized("telephonic", "rn");
        await svc.sign(ORG_A, id, ACTOR_A, {
          at: SERVICE_DATE as never,
          visitModality: "telephonic",
        });
        await unconfirm(id);
        for (const visitModality of ["in_person", "video"] as const) {
          await expect(
            svc.confirmVisitModality(ORG_A, id, ACTOR_A, { visitModality }),
          ).rejects.toMatchObject({ statusCode: 422, code: "MODALITY_CONFLICTS_WITH_VISIT_TYPE" });
        }
        expect((await mod(id)).visit_modality_confirmed_at).toBeNull();
        await svc.confirmVisitModality(ORG_A, id, ACTOR_A, { visitModality: "telephonic" });
        expect((await mod(id)).visit_modality).toBe("telephonic");
      });
    });
  });

  // R-80/R-82, end to end. Every other M8 link test above runs against a stub reader, so none of them proves that the
  // service's actor audience reaches the REAL reader and the REAL evaluator. Here `addCarePlanLink` runs over the real
  // `CarePlanReader` (Drizzle store, RLS as `chartwarden_app`) and the real in-memory M39 evaluator, against an active
  // care plan holding a Part 2 problem for the encounter's patient and admission. Placed last: it swaps the
  // CarePlanReader stub (restored in `finally`) and binds an evaluator the earlier tests never needed.
  describe("R-82 — addCarePlanLink applies the per-ACTOR Part 2 rule through the real reader and evaluator", () => {
    const namedMembership = () => membershipOf[ORG_A];
    const OTHER_MEMBERSHIP = "99999999-9999-4999-8999-999999999999";
    const PART2_PROBLEM_TEXT = "SYNTHETIC-PART2-PROBLEM";

    const releaseNaming = (membershipId: string): StoredConsent => ({
      id: randomUUID(),
      organizationId: ORG_A,
      patientId: PATIENT,
      typeKey: "42_cfr_part_2_release",
      status: "active",
      version: 1,
      effectiveAtMs: Date.parse("2020-01-01T00:00:00Z"),
      expiresAtMs: null,
      survivesDeath: false,
      scopeDescriptor: null,
      recipients: [
        {
          removedAtMs: null,
          expiresAtMs: null,
          recipientResolvedKind: "workforce_member",
          recipientResolvedId: membershipId,
        },
      ],
    });

    /** Seeds an active care plan (this encounter's patient + admission) with one Part 2 problem; returns its id. */
    async function seedPart2Problem(): Promise<string> {
      const carePlanId = (
        await admin.query(
          `INSERT INTO care_plan (organization_id, provider_entity_id, location_id, patient_id, admission_id,
             status, initial_due_at) VALUES ($1,$2,$3,$4,$5,'active', now() + interval '5 days') RETURNING id`,
          [ORG_A, SITING_A.providerEntityId, SITING_A.locationId, PATIENT, ADMISSION],
        )
      ).rows[0].id as string;
      return (
        await admin.query(
          `INSERT INTO problem (organization_id, provider_entity_id, location_id, care_plan_id, description, kind, sud_related)
           VALUES ($1,$2,$3,$4,$5,'related',true) RETURNING id`,
          [ORG_A, SITING_A.providerEntityId, SITING_A.locationId, carePlanId, PART2_PROBLEM_TEXT],
        )
      ).rows[0].id as string;
    }

    /**
     * Runs `fn` with the real reader + an evaluator over `consents` bound, then restores the stub reader and the
     * evaluator that was bound before (the registry has no unregister: with none bound, the boot deny-stub that
     * `validateSeams` binds to an unwired seam goes back, so the in-memory evaluator never outlives the case).
     */
    async function withRealSeams<T>(consents: StoredConsent[], fn: () => Promise<T>): Promise<T> {
      const stubReader = getSeam("CarePlanReader");
      let priorEvaluator: unknown;
      try {
        priorEvaluator = getSeam("ConsentEvaluator");
      } catch {
        // None bound yet (this suite never registers one outside this helper).
      }
      registerSeam(
        "CarePlanReader",
        createCarePlanReader(createDrizzleCarePlanReaderStore(handle.db)),
      );
      registerConsentSeams({
        store: createInMemoryConsentStore({ consents, deceasedPatientIds: new Set() }).store,
      });
      try {
        // The real reader's store reads under the caller's ambient request context (the route supplies it).
        return await runWithRequestContext({ organizationId: ORG_A, userId: USER } as never, fn);
      } finally {
        registerSeam("CarePlanReader", stubReader);
        registerSeam("ConsentEvaluator", priorEvaluator ?? consentEvaluatorDenyStub);
      }
    }

    async function link(
      problem: string,
      actor: { membershipId: string; roles: readonly string[] },
    ) {
      const encounterId = await draft("routine_visit", "rn", {
        document: false,
        captureVitals: false,
      });
      const result = await svc.addCarePlanLink(
        ORG_A,
        actor.membershipId,
        encounterId,
        { problemId: problem },
        actor.roles,
      );
      return { encounterId, result };
    }

    let problemId: string;
    beforeAll(async () => {
      problemId = await seedPart2Problem();
    });

    it("a nurse the release does NOT name is refused 'problem is not valid for this encounter' and no link row is written; the member it names links", async () => {
      await withRealSeams([releaseNaming(namedMembership())], async () => {
        const encounterId = await draft("routine_visit", "rn", {
          document: false,
          captureVitals: false,
        });
        await expect(
          svc.addCarePlanLink(ORG_A, OTHER_MEMBERSHIP, encounterId, { problemId }, ["rn"]),
        ).rejects.toMatchObject({
          message: "problem is not valid for this encounter",
          statusCode: 422,
        });
        const { rows } = await admin.query(
          "SELECT count(*)::int AS n FROM encounter_care_plan_link WHERE encounter_id = $1",
          [encounterId],
        );
        expect(rows[0].n).toBe(0);

        const named = await svc.addCarePlanLink(
          ORG_A,
          namedMembership(),
          encounterId,
          { problemId },
          ["rn"],
        );
        expect(named.id).toBeTruthy();
      });
    });

    it("the RN case manager links the Part 2 problem when no release is on file (the picker shows it), a plain nurse does not", async () => {
      await withRealSeams([], async () => {
        const caseManager = await link(problemId, {
          membershipId: OTHER_MEMBERSHIP,
          roles: ["rn", "rn_case_manager"],
        });
        expect(caseManager.result.id).toBeTruthy();

        await expect(
          link(problemId, { membershipId: OTHER_MEMBERSHIP, roles: ["rn"] }),
        ).rejects.toMatchObject({ message: "problem is not valid for this encounter" });
      });
    });
  });

  // ── M17 -> M8 visit-publication seed consumer (`m8.seed-visit-encounter`) ────────────────────────────
  // The consumer INSERTs the draft straight into `encounter`, bypassing `checkEncounterDisciplinePair`
  // (which guards only the route and the EncounterCreator seam), and there is no DB CHECK on the pair. So
  // an `m17.visit.published` event that carries a pair M8 spec §2.2/§2.7 calls illegal must be refused
  // here, or a draft with that pair is minted. A throw is this module's bad-payload convention: the relay
  // retries, then parks the row as `failed` (never silently dropped).
  describe("m8.seed-visit-encounter — the legal-pair guard (M8 §2.2 / §2.7), as the app role", () => {
    const VISIT_SEED_DATE = "2026-01-14";
    const consumer = () => {
      const txPublisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M8_OUTBOX_EVENTS]));
      return buildM8VisitPublishedConsumer({
        db: handle.db,
        outbox: {
          publish: (tx, e) => txPublisher.publish(tx as never, { ...e, callerModule: "m8" }),
        },
        isAdmissionActive: async () => true,
      });
    };
    const published = (visitId: string, encounterType: string, assignedDiscipline: string) => ({
      visitId,
      patientId: PATIENT,
      admissionId: ADMISSION,
      assignedMembershipId: membershipOf[ORG_A],
      assignedDiscipline,
      encounterType,
      serviceDate: VISIT_SEED_DATE,
      organizationId: ORG_A,
      providerEntityId: SITING_A.providerEntityId,
      locationId: SITING_A.locationId,
    });
    const draftsFor = async (visitId: string) =>
      (
        await admin.query(
          "SELECT id, encounter_type, discipline, status FROM encounter WHERE visit_id = $1",
          [visitId],
        )
      ).rows;

    it("a legal pair seeds a draft and publishes m8.encounter.created with the same pair", async () => {
      const visitId = randomUUID();
      await consumer().handle({
        organizationId: ORG_A,
        payload: published(visitId, "routine_visit", "lpn"),
      });
      const drafts = await draftsFor(visitId);
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatchObject({
        encounter_type: "routine_visit",
        discipline: "lpn",
        status: "draft",
      });
      const { rows } = await admin.query(
        "SELECT payload FROM outbox_event WHERE aggregate_id = $1 AND event_type = 'm8.encounter.created'",
        [drafts[0].id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].payload).toMatchObject({
        encounterType: "routine_visit",
        discipline: "lpn",
        visitId,
      });
    });

    // What an RN recert visit (recert_visit) and an RN level-of-care-change visit (routine_visit) publish.
    it.each([
      ["recert_visit", "rn"],
      ["routine_visit", "rn"],
    ])(
      "the pair an RN recert or loc_change visit publishes (%s, %s) seeds a draft",
      async (encounterType, discipline) => {
        const visitId = randomUUID();
        await consumer().handle({
          organizationId: ORG_A,
          payload: published(visitId, encounterType, discipline),
        });
        expect(await draftsFor(visitId)).toMatchObject([
          { encounter_type: encounterType, discipline, status: "draft" },
        ]);
      },
    );

    it.each([
      ["routine_visit", "np"],
      ["routine_visit", "md"],
      ["recert_visit", "np"],
      ["face_to_face", "rn"],
      ["chha_visit", "rn"],
    ])(
      "an illegal pair (%s, %s) is refused with INVALID_ENCOUNTER_DISCIPLINE_PAIR: no draft, no m8.encounter.created",
      async (encounterType, discipline) => {
        const visitId = randomUUID();
        const eventsBefore = (
          await admin.query(
            "SELECT count(*)::int AS n FROM outbox_event WHERE event_type = 'm8.encounter.created'",
          )
        ).rows[0].n as number;
        const err = await consumer()
          .handle({ organizationId: ORG_A, payload: published(visitId, encounterType, discipline) })
          .then(
            () => null,
            (e: unknown) => e as Error,
          );
        expect(err?.message).toMatch(/INVALID_ENCOUNTER_DISCIPLINE_PAIR/);
        // ids and codes only: the message names the visit and the two enum codes, nothing else.
        expect(err?.message).toContain(visitId);
        expect(err?.message).not.toContain(PATIENT);
        expect(await draftsFor(visitId)).toHaveLength(0);
        const eventsAfter = (
          await admin.query(
            "SELECT count(*)::int AS n FROM outbox_event WHERE event_type = 'm8.encounter.created'",
          )
        ).rows[0].n as number;
        expect(eventsAfter).toBe(eventsBefore);
      },
    );

    // The consumer throws on an illegal pair (the bad-payload convention). The real dispatcher must retry it and
    // then park it as `failed` (the DLQ terminal): never mint a draft, never silently drop the row.
    it("through the real dispatcher an illegal-pair m17.visit.published is retried, then parked as failed with no draft and a dead-letter signal", async () => {
      const catalog = buildBootOutboxCatalog([M17_OUTBOX_EVENTS, M8_OUTBOX_EVENTS]);
      const txPublisher = buildTxOutboxPublisher(catalog);
      const deadLetters: Array<{ eventId: string; eventType: string; attemptCount: number }> = [];
      let nowMs = Date.now();
      const dispatcher = createOutboxDispatcher({
        db: handle.db,
        orgs: { listActiveOrgs: async () => [{ organizationId: ORG_A }] },
        consumers: [consumer()],
        eventCatalog: catalog,
        options: {
          // The suite leaves many older pending rows for ORG_A; claim them all so the new row is reached on tick 1.
          batchSize: 1000,
          maxAttempts: 2,
          backoffBaseMs: 1,
          backoffCapMs: 1,
          clock: () => nowMs,
          log: () => {},
          onDeadLetter: (e) =>
            deadLetters.push({
              eventId: e.eventId,
              eventType: e.eventType,
              attemptCount: e.attemptCount,
            }),
        },
      });

      const visitId = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG_A, userId: "" }, (tx) =>
        txPublisher.publish(tx as never, {
          eventName: "m17.visit.published",
          organizationId: ORG_A,
          aggregateKind: "visit",
          aggregateId: visitId,
          callerModule: "m17",
          payload: {
            ...published(visitId, "routine_visit", "np"),
            visitPurpose: "huv1",
            visitSetting: "patient_home",
            scheduledStartedAt: "2026-01-14T17:00:00.000Z",
            scheduledEndedAt: "2026-01-14T18:00:00.000Z",
            patientAddressId: null,
            externalFacilityId: null,
            parentRecurringVisitId: null,
            parentProposalId: null,
          },
        }),
      );

      await dispatcher.tick();
      nowMs += 60_000;
      await dispatcher.tick();

      const row = (
        await admin.query(
          "SELECT id, status, attempt_count FROM outbox_event WHERE aggregate_id = $1 AND event_type = 'm17.visit.published'",
          [visitId],
        )
      ).rows[0];
      expect(row).toMatchObject({ status: "failed", attempt_count: 2 });
      // Scoped to THIS visit's row: the shared org may hold other rows the dispatcher also drained.
      expect(deadLetters.filter((d) => d.eventId === row.id)).toEqual([
        { eventId: row.id, eventType: "m17.visit.published", attemptCount: 2 },
      ]);
      expect(await draftsFor(visitId)).toHaveLength(0);
    });
  });
});
