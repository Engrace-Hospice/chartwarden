/**
 * M37-T11 — the IPU write lifecycle proven against real Postgres. Drives the production
 * `buildDrizzleIpuRouteService` as the NOBYPASSRLS `chartwarden_app` role: unit create, the admission
 * lifecycle (open → request-bed → assign-bed → discharge with the bed-cleaning cross-effects), the restraint
 * workflow (apply → reassess), and the `ipu_record` destruction eraser. Gated on a live DB:
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m37:write:live
 *
 * F-080 — the outbox port is CATALOG-VALIDATING, not a no-op. It used to be the default no-op, which is
 * why this suite drove `requestBed`, `assignBed`, `confirm` and `discharge` green while all four
 * answered 500 in production: the transactional publisher `Value.Check`s every payload against its §4.4
 * schema inside the mutation's own transaction, and `applyAdmissionTransition` emitted only
 * `{ ipuAdmissionId, organizationId }` for events that also require `unitId` / `bedId` +
 * `levelOfCarePeriodId` / `activatedAt` / `targetKind` / `completedAt` / `reason`. A no-op outbox skips
 * exactly the check that was failing, so the suite proved the state machine and nothing about the emit.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { Value } from "@sinclair/typebox/value";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eraseIpuRecord } from "../src/modules/37-ipu/eraser";
import { M37_OUTBOX_EVENTS } from "../src/modules/37-ipu/events-by-m37";
import type { RnCoverageFreshnessPolicy } from "../src/modules/37-ipu/rn-coverage-evaluation";
import { buildDrizzleIpuRouteService } from "../src/modules/37-ipu/routes/service-drizzle";
import {
  M37_SYSTEM_MEMBERSHIP_ID,
  bodyReleaseSweepActor,
  m6LcpAckActor,
} from "../src/modules/37-ipu/routes/system-actor";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";

/**
 * An outbox that PERSISTS NOTHING and VALIDATES EVERYTHING (F-080).
 *
 * The production publisher's third check — `Value.Check(entry.payloadSchema, payload)` — is the one a
 * no-op stub skips, and it is the one that was failing. This applies the same check against M37's own
 * §4.4 contribution and throws the way the real one does, so a payload that the route builds wrong
 * fails HERE rather than in a browser. It deliberately does not write `outbox_event`: the assertion is
 * on the payload's shape, and a real persister would drag the whole boot catalog in with it.
 */
// Keyed by plain `string`: the catalog's own `eventName` is the `m<N>.<a>.<b>` template type, and
// what arrives on a publish is whatever the producer passed — which is the thing being checked.
const M37_EVENT_SCHEMAS = new Map<string, (typeof M37_OUTBOX_EVENTS)[number]["payloadSchema"]>(
  M37_OUTBOX_EVENTS.map((e) => [e.eventName, e.payloadSchema]),
);
const VALIDATING_OUTBOX = {
  publish: async (_tx: unknown, event: { eventName: string; payload: unknown }) => {
    const schema = M37_EVENT_SCHEMAS.get(event.eventName);
    if (!schema) throw new Error(`m37 event not in events-by-m37.ts: ${event.eventName}`);
    if (!Value.Check(schema, event.payload)) {
      const details = [...Value.Errors(schema, event.payload)]
        .map((e) => `${e.path || "/"}: ${e.message}`)
        .join("; ");
      throw new Error(`payload_schema_violation ${event.eventName} — ${details}`);
    }
  },
} as never;

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG_A = "11111111-1111-1111-1111-111111111111";
const USER = "33333333-3333-3333-3333-333333333333";
const MEMBER = "44444444-4444-4444-4444-444444444444";
const PATIENT = "55555555-5555-5555-5555-555555555555";
const PE = "66666666-6666-6666-6666-666666666666";
const TEST_COVERAGE_FRESHNESS_POLICY = {
  status: "approved",
  policyReference: "synthetic-live-test-policy-only",
  maxObservationAgeMs: 60 * 60_000,
} satisfies RnCoverageFreshnessPolicy;

// ── F-069 — the fake M11 order register the restraint gate reads ──────────────────────────────────
//
// `hasOrderingOrder` used to be `body.orderingOrderId.length > 0`, so a restraint rested on whatever
// the caller typed. It resolves through `OrderProvider` now, and these four rows are the four answers
// that matter: a signed order for this patient, one for SOMEBODY ELSE, an unsigned draft, and an order
// naming no ordering physician.
const PHYSICIAN = "aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa";
const OTHER_PATIENT = "bbbbbbbb-0000-4000-8000-bbbbbbbbbbbb";
const SIGNED_ORDER = "ffffffff-ffff-4fff-8fff-ffffffffff01";
const OTHER_PATIENTS_ORDER = "ffffffff-ffff-4fff-8fff-ffffffffff02";
const UNSIGNED_ORDER = "ffffffff-ffff-4fff-8fff-ffffffffff03";
const ORDER_WITHOUT_PHYSICIAN = "ffffffff-ffff-4fff-8fff-ffffffffff04";
const UNKNOWN_ORDER = "ffffffff-ffff-4fff-8fff-ffffffffff99";

const ORDER_ROWS = new Map([
  [
    SIGNED_ORDER,
    {
      orderId: SIGNED_ORDER,
      patientId: PATIENT,
      status: "active",
      signedAt: "2026-08-27T09:00:00.000Z",
      orderingPhysicianMdmId: PHYSICIAN,
    },
  ],
  [
    OTHER_PATIENTS_ORDER,
    {
      orderId: OTHER_PATIENTS_ORDER,
      patientId: OTHER_PATIENT,
      status: "active",
      signedAt: "2026-08-27T09:00:00.000Z",
      orderingPhysicianMdmId: PHYSICIAN,
    },
  ],
  [
    UNSIGNED_ORDER,
    {
      orderId: UNSIGNED_ORDER,
      patientId: PATIENT,
      status: "draft",
      signedAt: null,
      orderingPhysicianMdmId: PHYSICIAN,
    },
  ],
  [
    ORDER_WITHOUT_PHYSICIAN,
    {
      orderId: ORDER_WITHOUT_PHYSICIAN,
      patientId: PATIENT,
      status: "active",
      signedAt: "2026-08-27T09:00:00.000Z",
      orderingPhysicianMdmId: null,
    },
  ],
]);
const ORDERS = {
  getOrder: async ({ orderId }: { orderId: string }) => ORDER_ROWS.get(orderId) ?? null,
};

// F-070 — the fake M6 admission register the discharge gate now reads. `status` is mutable per test so
// one case can exercise the refusal (M6 still active) and the next the pass (M6 discharged).
const M6_ADMISSIONS = new Map<string, { status: string; dischargedAt: string | null }>();
const ADMISSIONS = {
  getAdmissionSummary: async (_organizationId: string, admissionId: string) => {
    const row = M6_ADMISSIONS.get(admissionId);
    // The real M6 reader THROWS `AdmissionNotFoundError` for an unknown id; mirror that, because the
    // service must treat a throw as a refusal rather than letting it escape as a 500.
    if (!row) throw new Error(`admission ${admissionId} not found`);
    return row;
  },
};

/** The M2 session the fresh step-up ran on — the REAL assertion id writes bind to (never the membership id). */
const STEP_UP_SESSION = "eeeeeeee-0000-4000-8000-eeeeeeee00f1";
const actor = {
  organizationId: ORG_A,
  userId: USER,
  roles: [] as string[],
  membershipId: MEMBER,
  stepUpRecent: true,
  stepUpAssertionId: STEP_UP_SESSION as string | null,
};
const readActor = { organizationId: ORG_A, userId: USER, roles: [] as string[] };

describe.skipIf(!DB_URL)("M37 IPU write lifecycle — LIVE Postgres (M37-T11)", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  let svc: ReturnType<typeof buildDrizzleIpuRouteService>;

  async function resetSchema() {
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES) {
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
    }
  }
  async function applyMigrations() {
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort())
      await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetSchema();
    await applyMigrations();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A')",
      [ORG_A],
    );
    await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,'m37@x.test')`, [USER]);
    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    handle = createDbClient({
      connectionString: appRoleUrl(DB_URL as string),
    });
    // The `orders` seam is supplied because the restraint gate now RESOLVES the physician order rather
    // than checking the caller's string is non-empty (F-069); `ORDERS` below is the fake M11 register.
    svc = buildDrizzleIpuRouteService(handle.db, {
      orders: ORDERS,
      admissions: ADMISSIONS,
      outbox: VALIDATING_OUTBOX,
      rnCoverageFreshnessPolicy: TEST_COVERAGE_FRESHNESS_POLICY,
    });
  }, 120_000);

  afterAll(async () => {
    await handle?.close();
    if (admin) await admin.end();
  });

  async function seedRnCoverageObservation(unitId: string, isCovered: boolean): Promise<void> {
    const observedAt = new Date();
    await admin.query("BEGIN");
    try {
      await admin.query(
        `INSERT INTO ipu_rn_coverage_window
           (organization_id,unit_id,hour_start_at,is_covered,rn_assignment_ids,computed_at)
         VALUES ($1,$2,date_trunc('hour',$3::timestamptz),$4,'{}',$3)
         ON CONFLICT (unit_id,hour_start_at) DO UPDATE
           SET is_covered=EXCLUDED.is_covered,
               rn_assignment_ids=EXCLUDED.rn_assignment_ids,
               computed_at=EXCLUDED.computed_at`,
        [ORG_A, unitId, observedAt, isCovered],
      );
      await admin.query(
        `INSERT INTO ipu_rn_coverage_watchdog_state
           (organization_id,unit_id,last_observed_at,updated_at)
         VALUES ($1,$2,$3,$3)
         ON CONFLICT (organization_id,unit_id) DO UPDATE
           SET last_observed_at=EXCLUDED.last_observed_at, updated_at=EXCLUDED.updated_at
           WHERE ipu_rn_coverage_watchdog_state.last_observed_at < EXCLUDED.last_observed_at`,
        [ORG_A, unitId, observedAt],
      );
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
  }

  it("creates a unit and lists it", async () => {
    const unit = await svc.createUnit(actor, { facilityId: PE, displayName: "IPU 1", bedCount: 4 });
    expect(unit.isActive).toBe(true);
    const list = await svc.listUnits(readActor);
    expect(list.map((u) => u.id)).toContain(unit.id);
  });

  it("walks the admission lifecycle open → request-bed → assign-bed → discharge with bed cross-effects", async () => {
    const [unit] = await svc.listUnits(readActor);
    if (!unit)
      throw new Error("expected the unit from the 'creates a unit and lists it' test to exist");
    // Seed a room + a ready bed + an RN-coverage window for the current hour (as admin).
    const roomId = (
      await admin.query(
        "INSERT INTO ipu_room (organization_id,unit_id,room_number,kind,bed_count) VALUES ($1,$2,'101','private',1) RETURNING id",
        [ORG_A, unit.id],
      )
    ).rows[0].id;
    const bedId = (
      await admin.query(
        "INSERT INTO ipu_bed (organization_id,room_id,unit_id,bed_label,cleaning_status) VALUES ($1,$2,$3,'A','ready') RETURNING id",
        [ORG_A, roomId, unit.id],
      )
    ).rows[0].id;
    await seedRnCoverageObservation(unit.id, true);

    // open GIP admission (RN coverage active → passes the machine gate).
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "77777777-7777-7777-7777-777777777777",
      levelOfCarePeriodId: "88888888-8888-8888-8888-888888888888",
      providerEntityId: PE,
      unitId: unit.id,
      kind: "gip",
    });
    expect(adm.state).toBe("pending");

    const requested = await svc.requestBed(actor, adm.id, { unitId: unit.id });
    expect(requested.state).toBe("bed_pending");

    const assigned = await svc.assignBed(actor, adm.id, { bedId });
    expect(assigned.state).toBe("bed_assigned");
    // The bed is now reserved.
    const bedAfterAssign = (
      await admin.query("SELECT cleaning_status FROM ipu_bed WHERE id=$1", [bedId])
    ).rows[0];
    expect(bedAfterAssign.cleaning_status).toBe("reserved");

    // confirm() (bed_assigned → active) is the system-internal M6-ack route (§4.1 #15, not yet built); force
    // the state to `active` + the bed to `occupied` so the discharge path can be exercised end-to-end.
    await admin.query("UPDATE ipu_admission SET state='active' WHERE id=$1", [adm.id]);
    await admin.query("UPDATE ipu_bed SET cleaning_status='occupied' WHERE id=$1", [bedId]);

    // F-070 — the M6 admission is still `active`, so the discharge must refuse. Before this change the
    // request body carried the answer and this call succeeded with M6 in exactly this state.
    const M6_ADMISSION_ID = "77777777-7777-7777-7777-777777777777";
    M6_ADMISSIONS.set(M6_ADMISSION_ID, { status: "active", dischargedAt: null });
    await expect(svc.discharge(actor, adm.id, { reason: "to_home" })).rejects.toMatchObject({
      code: "ADMISSION_DISCHARGE_EVENT_MISSING",
    });
    // Still active, and the bed was NOT released — a refused discharge leaves no half-applied effects.
    expect((await svc.getAdmission(readActor, adm.id))?.state).toBe("active");
    expect(
      (await admin.query("SELECT cleaning_status FROM ipu_bed WHERE id=$1", [bedId])).rows[0]
        .cleaning_status,
    ).toBe("occupied");

    // M6 records the discharge; now the IPU stay may be closed out behind it.
    M6_ADMISSIONS.set(M6_ADMISSION_ID, {
      status: "discharged",
      dischargedAt: "2026-08-27T12:00:00.000Z",
    });
    const discharged = await svc.discharge(actor, adm.id, { reason: "to_home" });
    expect(discharged.state).toBe("discharged");
    // The bed went discharged_dirty and the assignment ended.
    const bedAfterDc = (
      await admin.query("SELECT cleaning_status FROM ipu_bed WHERE id=$1", [bedId])
    ).rows[0];
    expect(bedAfterDc.cleaning_status).toBe("discharged_dirty");
    const ba = (
      await admin.query("SELECT ended_at FROM ipu_bed_assignment WHERE ipu_admission_id=$1", [
        adm.id,
      ])
    ).rows[0];
    expect(ba.ended_at).not.toBeNull();
  });

  it("blocks a GIP open when the unit is RN-uncovered (412)", async () => {
    const unit2 = await svc.createUnit(actor, {
      facilityId: "12121212-1212-4121-8121-121212121212",
      displayName: "IPU 2 (no coverage)",
      bedCount: 2,
    });
    await expect(
      svc.openAdmission(actor, {
        patientId: "99999999-9999-9999-9999-999999999999",
        admissionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        levelOfCarePeriodId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        providerEntityId: PE,
        unitId: unit2.id,
        kind: "gip",
      }),
    ).rejects.toMatchObject({ code: "IPU_RN_COVERAGE_VERIFICATION_UNAVAILABLE", statusCode: 412 });
  });

  it("applies + reassesses a restraint", async () => {
    // Open an arranged admission (bypasses the coverage gate) to hang a restraint on.
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      levelOfCarePeriodId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      providerEntityId: PE,
      remoteFacilityId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      kind: "arranged",
    });
    const restraint = await svc.applyRestraint(actor, adm.id, {
      restraintKind: "soft_limb",
      restraintJustificationText: "x".repeat(120),
      orderingOrderId: SIGNED_ORDER,
      category: "behavioral",
      reassessmentIntervalMinutes: 15,
    });
    expect(restraint.state).toBe("active");
    // F-069 — the ordering physician comes from the ORDER, not from a second uuid the caller sends.
    const { rows: stored } = await admin.query(
      "SELECT ordering_physician_id, ordering_order_id FROM ipu_restraint_event WHERE id=$1",
      [restraint.id],
    );
    expect(stored[0].ordering_physician_id).toBe(PHYSICIAN);
    expect(stored[0].ordering_order_id).toBe(SIGNED_ORDER);
    // M37 follow-up — the stored step-up assertion is the SESSION's, not the actor's membership id.
    const { rows: assertion } = await admin.query(
      "SELECT applied_step_up_assertion_id FROM ipu_restraint_event WHERE id=$1",
      [restraint.id],
    );
    expect(assertion[0].applied_step_up_assertion_id).toBe(STEP_UP_SESSION);
    expect(assertion[0].applied_step_up_assertion_id).not.toBe(MEMBER);
    // …and a session carrying no assertion id (or no fresh step-up) cannot apply one at all.
    await expect(
      svc.applyRestraint({ ...actor, stepUpAssertionId: null }, adm.id, {
        restraintKind: "soft_limb",
        restraintJustificationText: "x".repeat(120),
        orderingOrderId: SIGNED_ORDER,
        category: "behavioral",
        reassessmentIntervalMinutes: 15,
      }),
    ).rejects.toMatchObject({ code: "RESTRAINT_STEP_UP_ASSERTION_MISSING", statusCode: 403 });
    const reassessed = await svc.reassessRestraint(actor, restraint.id, {
      outcome: "release",
      nextDueAt: new Date().toISOString(),
    });
    expect(reassessed.state).toBe("released");
  });

  // TASK-050A/TEST-001 fix verification (was a universal-deny bug on the route guard; the fix moved
  // enforcement into applyRestraint itself, mirroring openAdmission/requestBed's existing pattern) —
  // proves the new check works BOTH ways on a real GIP admission, not just that `arranged` bypasses it
  // (the case above already covered that).
  it("applies a restraint on a GIP admission when the unit's RN coverage is active", async () => {
    const unit = await svc.createUnit(actor, {
      facilityId: "77777777-7777-4777-8777-777777777771",
      displayName: "IPU Restraint Coverage",
      bedCount: 1,
    });
    await seedRnCoverageObservation(unit.id, true);
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "11111111-2222-4222-8222-222222222222",
      levelOfCarePeriodId: "22222222-3333-4333-8333-333333333333",
      providerEntityId: PE,
      unitId: unit.id,
      kind: "gip",
    });
    const restraint = await svc.applyRestraint(actor, adm.id, {
      restraintKind: "posey_vest",
      restraintJustificationText: "x".repeat(120),
      orderingOrderId: SIGNED_ORDER,
      category: "medical",
      reassessmentIntervalMinutes: 120,
    });
    expect(restraint.state).toBe("active");
  });

  it("rejects a restraint on a GIP admission when the unit's RN coverage is inactive (412)", async () => {
    const unit = await svc.createUnit(actor, {
      facilityId: "77777777-7777-4777-8777-777777777772",
      displayName: "IPU Restraint No Coverage",
      bedCount: 1,
    });
    // No ipu_rn_coverage_window row inserted for this unit — missing evidence is an explicit verification failure.
    // Open as `arranged` (bypasses openAdmission's own coverage gate — already proven separately by
    // the "blocks a GIP open when the unit is RN-uncovered" case above), then flip it to a GIP admission
    // on the uncovered unit directly, isolating applyRestraint's own check as the thing under test.
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "44444444-5555-4555-8555-555555555555",
      levelOfCarePeriodId: "66666666-7777-4777-8777-777777777777",
      providerEntityId: PE,
      remoteFacilityId: "77777777-8888-4888-8888-888888888888",
      kind: "arranged",
    });
    await admin.query(
      "UPDATE ipu_admission SET kind='gip', unit_id=$2, remote_facility_id=NULL WHERE id=$1",
      [adm.id, unit.id],
    );
    await expect(
      svc.applyRestraint(actor, adm.id, {
        restraintKind: "side_rail_4",
        restraintJustificationText: "x".repeat(120),
        orderingOrderId: SIGNED_ORDER,
        category: "medical",
        reassessmentIntervalMinutes: 120,
      }),
    ).rejects.toMatchObject({ code: "IPU_RN_COVERAGE_VERIFICATION_UNAVAILABLE", statusCode: 412 });
  });

  // ── F-069 · the CoP 418.110 physician-order requirement ─────────────────────────────────────────
  //
  // `validateRestraintApply` refuses without `hasOrderingOrder` and quotes the regulation, and the
  // service used to answer that with `body.orderingOrderId.length > 0`. Every case below passed before
  // this change — including the one where the order belongs to a different patient.
  it("refuses a restraint whose order does not exist, is another patient's, is unsigned, or names no physician", async () => {
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "99999999-1111-4111-8111-111111111111",
      levelOfCarePeriodId: "99999999-2222-4222-8222-222222222222",
      providerEntityId: PE,
      remoteFacilityId: "99999999-3333-4333-8333-333333333333",
      kind: "arranged",
    });
    const apply = (orderingOrderId: string) =>
      svc.applyRestraint(actor, adm.id, {
        restraintKind: "mitt",
        restraintJustificationText: "x".repeat(120),
        orderingOrderId,
        category: "medical",
        reassessmentIntervalMinutes: 120,
      });

    for (const orderId of [
      UNKNOWN_ORDER,
      OTHER_PATIENTS_ORDER,
      UNSIGNED_ORDER,
      ORDER_WITHOUT_PHYSICIAN,
    ]) {
      await expect(apply(orderId)).rejects.toMatchObject({ code: "RESTRAINT_ORDER_REQUIRED" });
    }

    // Nothing was written: a refused restraint leaves no row behind.
    const { rows } = await admin.query(
      "SELECT count(*)::int n FROM ipu_restraint_event WHERE ipu_admission_id=$1",
      [adm.id],
    );
    expect(rows[0].n).toBe(0);
  });

  it("refuses a restraint when the order seam is unbound — unreadable is not absent", async () => {
    const unbound = buildDrizzleIpuRouteService(handle.db);
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "99999999-4444-4444-8444-444444444444",
      levelOfCarePeriodId: "99999999-5555-4555-8555-555555555555",
      providerEntityId: PE,
      remoteFacilityId: "99999999-6666-4666-8666-666666666666",
      kind: "arranged",
    });
    await expect(
      unbound.applyRestraint(actor, adm.id, {
        restraintKind: "mitt",
        restraintJustificationText: "x".repeat(120),
        orderingOrderId: SIGNED_ORDER,
        category: "medical",
        reassessmentIntervalMinutes: 120,
      }),
    ).rejects.toThrow(/OrderProvider is not bound/);
  });

  // ── F-070 ──────────────────────────────────────────────────────────────────────────────────────

  it("refuses a discharge when the M6 admission seam is unbound — unreadable is not discharged", async () => {
    const unbound = buildDrizzleIpuRouteService(handle.db, { orders: ORDERS });
    const [unit] = await svc.listUnits(readActor);
    if (!unit) throw new Error("expected a unit");
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "aaaaaaaa-1111-4111-8111-111111111111",
      levelOfCarePeriodId: "aaaaaaaa-2222-4222-8222-222222222222",
      providerEntityId: PE,
      remoteFacilityId: "aaaaaaaa-3333-4333-8333-333333333333",
      kind: "arranged",
    });
    await admin.query("UPDATE ipu_admission SET state='active' WHERE id=$1", [adm.id]);
    await expect(unbound.discharge(actor, adm.id, { reason: "to_home" })).rejects.toMatchObject({
      code: "ADMISSION_DISCHARGE_EVENT_MISSING",
    });
  });

  // ── GAP-169 · m37.ipu.staff_member on restraint + the bed grid ─────────────────────────────────
  it("refuses an off-unit clinician on a built roster, and admits them once on the unit's roster", async () => {
    const unit = await svc.createUnit(actor, {
      facilityId: "77777777-7777-4777-8777-777777777769",
      displayName: "IPU Staff Member Rule",
      bedCount: 1,
    });
    await seedRnCoverageObservation(unit.id, true);
    const adm = await svc.openAdmission(actor, {
      patientId: PATIENT,
      admissionId: "99999999-aaaa-4aaa-8aaa-999999999991",
      levelOfCarePeriodId: "99999999-bbbb-4bbb-8bbb-999999999992",
      providerEntityId: PE,
      unitId: unit.id,
      kind: "gip",
    });
    // The roster is built, with SOMEONE ELSE on it: a day shift around now.
    const start = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const end = new Date(Date.now() + 6 * 3_600_000).toISOString();
    const shift = await svc.createShift(actor, {
      unitId: unit.id,
      shiftStartAt: start,
      shiftEndAt: end,
    });
    await svc.assignStaff(actor, shift.id, {
      membershipId: "99999999-cccc-4ccc-8ccc-999999999993",
      role: "rn",
    });
    const body = {
      restraintKind: "posey_vest" as const,
      restraintJustificationText: "x".repeat(120),
      orderingOrderId: SIGNED_ORDER,
      category: "medical" as const,
      reassessmentIntervalMinutes: 120,
    };
    await expect(svc.applyRestraint(actor, adm.id, body)).rejects.toMatchObject({
      statusCode: 403,
    });

    await svc.assignStaff(actor, shift.id, { membershipId: MEMBER, role: "rn" });
    const restraint = await svc.applyRestraint(actor, adm.id, body);
    expect(restraint.state).toBe("active");
    // An org-wide authority role is admitted regardless of the roster.
    const director = {
      ...actor,
      membershipId: "99999999-dddd-4ddd-8ddd-999999999994",
      roles: ["medical_director"],
    };
    const released = await svc.releaseRestraint(director, restraint.id);
    expect(released.state).not.toBe("active");
  });

  it("lists a shift's staff assignments, and unassign is scoped to the shift in the path", async () => {
    const [unit] = await svc.listUnits(readActor);
    if (!unit) throw new Error("expected a unit");
    const shift = await svc.createShift(actor, {
      unitId: unit.id,
      shiftStartAt: "2026-08-27T07:00:00.000Z",
      shiftEndAt: "2026-08-27T19:00:00.000Z",
      displayLabel: "Day",
    });
    expect(shift.assignments).toEqual([]);
    const other = await svc.createShift(actor, {
      unitId: unit.id,
      shiftStartAt: "2026-08-27T19:00:00.000Z",
      shiftEndAt: "2026-08-28T07:00:00.000Z",
    });
    const assignment = await svc.assignStaff(actor, shift.id, {
      membershipId: MEMBER,
      role: "charge_rn",
    });

    // The id is reachable from the LIST, not only from the 201 that created it.
    const listed = await svc.listShifts(readActor);
    const row = listed.find((s) => s.id === shift.id);
    expect(row?.assignments.map((a) => a.id)).toEqual([assignment.id]);
    expect(listed.find((s) => s.id === other.id)?.assignments).toEqual([]);

    // The path's shift id is part of the identity: another shift does not cancel this assignment.
    await expect(
      svc.unassignStaff(actor, other.id, { assignmentId: assignment.id }),
    ).rejects.toThrow();
    expect(
      (await admin.query("SELECT state FROM ipu_staff_assignment WHERE id=$1", [assignment.id]))
        .rows[0].state,
    ).toBe("tentative");

    const cancelled = await svc.unassignStaff(actor, shift.id, { assignmentId: assignment.id });
    expect(cancelled.state).toBe("cancelled");
  });

  it("lists visitor restrictions so one can be lifted by a later session", async () => {
    const [unit] = await svc.listUnits(readActor);
    if (!unit) throw new Error("expected a unit");
    const applied = await svc.applyVisitorRestriction(actor, {
      scope: "unit",
      unitId: unit.id,
      restrictionKind: "mask_required",
      rationale: "Respiratory outbreak on the unit.",
      sourceKind: "outbreak_surveillance",
    });

    const inForce = await svc.listVisitorRestrictions(readActor, { unitId: unit.id });
    expect(inForce.map((r) => r.id)).toContain(applied.id);
    expect(inForce.find((r) => r.id === applied.id)?.rationale).toBe(
      "Respiratory outbreak on the unit.",
    );

    await svc.liftVisitorRestriction(actor, { restrictionId: applied.id });
    expect(
      (await svc.listVisitorRestrictions(readActor, { unitId: unit.id })).map((r) => r.id),
    ).not.toContain(applied.id);
    expect(
      (await svc.listVisitorRestrictions(readActor, { unitId: unit.id, active: "false" })).map(
        (r) => r.id,
      ),
    ).toContain(applied.id);
  });

  // ── GAP-106 — body release / GIP attestation / M6 confirm no longer trust client-supplied facts ──────
  describe("GAP-106 trust boundary", () => {
    const FH_OK = "cccccccc-0000-4000-8000-cccccccc0001";
    const MD_OK = "dddddddd-0000-4000-8000-dddddddd0001";
    const MD_DEACTIVATED = "dddddddd-0000-4000-8000-dddddddd0002";
    const SESSION_ID = "eeeeeeee-0000-4000-8000-eeeeeeee0001";
    const DOC_OK = "99999999-0000-4000-8000-999999999901";
    const MD_ACTOR = {
      ...actor,
      roles: ["hospice_physician"],
      stepUpAssertionId: SESSION_ID,
    };
    const MDM = {
      resolveFuneralHome: async (_org: string, id: string) =>
        id === FH_OK ? { id, status: "active" } : null,
      resolvePhysician: async (_org: string, id: string) =>
        id === MD_OK
          ? { id, status: "active" }
          : id === MD_DEACTIVATED
            ? { id, status: "deactivated" }
            : null,
    };
    let releaseBodyId = "";
    const DOCS = {
      documentMetadata: async ({ documentId }: { documentId: string }) =>
        documentId === DOC_OK
          ? {
              aggregateType: "body_release_authorization",
              aggregateId: releaseBodyId,
              patientId: PATIENT,
              status: "active",
              activeVersionId: "99999999-0000-4000-8000-999999999902",
            }
          : null,
    };
    let gipSvc: ReturnType<typeof buildDrizzleIpuRouteService>;
    const GIP_DATA = {
      criterion_kind: "imminent_death_terminal_care",
      clinical_estimate_days_to_death: 3,
      signs_of_imminent_death: ["mottling"],
      rationale_for_inpatient_setting: "x".repeat(110),
      home_environment_assessment_text: "y".repeat(60),
    } as never;

    async function openBedAssignedGipAdmission(seq: number) {
      const [unit] = await svc.listUnits(readActor);
      if (!unit) throw new Error("expected the unit from the first test");
      const roomId = (
        await admin.query(
          "INSERT INTO ipu_room (organization_id,unit_id,room_number,kind,bed_count) VALUES ($1,$2,$3,'private',1) RETURNING id",
          [ORG_A, unit.id, `g106-${seq}`],
        )
      ).rows[0].id;
      const bedId = (
        await admin.query(
          "INSERT INTO ipu_bed (organization_id,room_id,unit_id,bed_label,cleaning_status) VALUES ($1,$2,$3,'A','ready') RETURNING id",
          [ORG_A, roomId, unit.id],
        )
      ).rows[0].id;
      // A GIP admission only opens while the unit's 24/7 RN coverage is active (D3).
      await seedRnCoverageObservation(unit.id, true);
      const lcp = `88888888-8888-4888-8888-${String(seq).padStart(12, "0")}`;
      const adm = await gipSvc.openAdmission(actor, {
        patientId: PATIENT,
        admissionId: `77777777-7777-4777-8777-${String(seq).padStart(12, "0")}`,
        levelOfCarePeriodId: lcp,
        providerEntityId: PE,
        unitId: unit.id,
        kind: "gip",
      });
      await gipSvc.requestBed(actor, adm.id, { unitId: unit.id });
      await gipSvc.assignBed(actor, adm.id, { bedId });
      return { adm, lcp };
    }

    it("GIP attestation: a non-MD, an unknown/deactivated M40 physician, or a session with no assertion is refused; the stored assertion is the session's", async () => {
      gipSvc = buildDrizzleIpuRouteService(handle.db, {
        orders: ORDERS,
        admissions: ADMISSIONS,
        outbox: VALIDATING_OUTBOX,
        releaseDocuments: DOCS as never,
        mdmDirectory: MDM,
        rnCoverageFreshnessPolicy: TEST_COVERAGE_FRESHNESS_POLICY,
      });
      const { adm } = await openBedAssignedGipAdmission(201);
      const body = { attestingPhysicianId: MD_OK, data: GIP_DATA };

      await expect(
        gipSvc.attestGip({ ...MD_ACTOR, roles: ["rn"] }, adm.id, body),
      ).rejects.toMatchObject({ code: "GIP_ATTESTER_NOT_ELIGIBLE" });
      await expect(
        gipSvc.attestGip(MD_ACTOR, adm.id, { ...body, attestingPhysicianId: MD_DEACTIVATED }),
      ).rejects.toMatchObject({ code: "GIP_ATTESTER_NOT_ELIGIBLE" });
      await expect(
        gipSvc.attestGip(MD_ACTOR, adm.id, {
          ...body,
          attestingPhysicianId: "dddddddd-0000-4000-8000-dddddddd0099",
        }),
      ).rejects.toMatchObject({ code: "GIP_ATTESTER_NOT_ELIGIBLE" });
      await expect(
        gipSvc.attestGip({ ...MD_ACTOR, stepUpAssertionId: null }, adm.id, body),
      ).rejects.toMatchObject({ code: "GIP_STEP_UP_ASSERTION_MISSING" });
      expect(
        (
          await admin.query(
            "SELECT count(*)::int n FROM gip_admission_criteria WHERE ipu_admission_id=$1",
            [adm.id],
          )
        ).rows[0].n,
      ).toBe(0);

      await gipSvc.attestGip(MD_ACTOR, adm.id, body);
      const row = (
        await admin.query(
          "SELECT step_up_assertion_id, attesting_membership_id FROM gip_admission_criteria WHERE ipu_admission_id=$1",
          [adm.id],
        )
      ).rows[0];
      expect(row.step_up_assertion_id).toBe(SESSION_ID);
      expect(row.step_up_assertion_id).not.toBe(MEMBER);
    });

    it("GIP reassessment: criterion no longer met needs the session's step-up and stores it; still-met stores none", async () => {
      gipSvc = buildDrizzleIpuRouteService(handle.db, {
        orders: ORDERS,
        admissions: ADMISSIONS,
        outbox: VALIDATING_OUTBOX,
        releaseDocuments: DOCS as never,
        mdmDirectory: MDM,
        rnCoverageFreshnessPolicy: TEST_COVERAGE_FRESHNESS_POLICY,
      });
      const { adm } = await openBedAssignedGipAdmission(202);
      await gipSvc.attestGip(MD_ACTOR, adm.id, { attestingPhysicianId: MD_OK, data: GIP_DATA });
      const rationale = "r".repeat(60);
      await expect(
        gipSvc.reassessGip({ ...MD_ACTOR, stepUpAssertionId: null }, adm.id, {
          criterionStillMet: false,
          rationale,
        }),
      ).rejects.toMatchObject({ code: "GIP_STEP_UP_ASSERTION_MISSING" });
      await expect(
        gipSvc.reassessGip({ ...MD_ACTOR, stepUpRecent: false }, adm.id, {
          criterionStillMet: false,
          rationale,
        }),
      ).rejects.toMatchObject({ code: "GIP_STEP_UP_ASSERTION_MISSING" });
      await gipSvc.reassessGip(MD_ACTOR, adm.id, { criterionStillMet: false, rationale });
      await gipSvc.reassessGip(
        { ...MD_ACTOR, stepUpAssertionId: null, stepUpRecent: false },
        adm.id,
        {
          criterionStillMet: true,
          rationale,
        },
      );
      const rows = (
        await admin.query(
          "SELECT criterion_still_met, step_up_assertion_id FROM gip_criteria_reassessment WHERE ipu_admission_id=$1 ORDER BY created_at",
          [adm.id],
        )
      ).rows;
      expect(rows).toHaveLength(2);
      expect(rows[0].step_up_assertion_id).toBe(SESSION_ID);
      expect(rows[0].step_up_assertion_id).not.toBe(MEMBER);
      expect(rows[1].step_up_assertion_id).toBeNull();
    });

    it("confirm: only the typed M6 LCP-ack actor, naming THIS admission's period, activates it", async () => {
      const { adm, lcp } = await openBedAssignedGipAdmission(204);
      await gipSvc.attestGip(MD_ACTOR, adm.id, { attestingPhysicianId: MD_OK, data: GIP_DATA });

      // A tenant write actor smuggled past the type (a role named "system" changes nothing) is refused,
      // and the admission has NOT activated.
      await expect(
        gipSvc.confirm({ ...actor, roles: ["system"] } as never, adm.id),
      ).rejects.toMatchObject({ statusCode: 403 });
      // An ack for a different level-of-care period is refused 409.
      await expect(
        gipSvc.confirm(m6LcpAckActor(ORG_A, "88888888-8888-4888-8888-0000000000ff"), adm.id),
      ).rejects.toMatchObject({ code: "IPU_LCP_ACK_MISMATCH" });
      expect((await gipSvc.getAdmission(readActor, adm.id))?.state).toBe("bed_assigned");

      const confirmed = await gipSvc.confirm(m6LcpAckActor(ORG_A, lcp), adm.id);
      expect(confirmed.state).toBe("active");
      const hist = (
        await admin.query(
          "SELECT by_membership_id FROM ipu_admission_state_history WHERE ipu_admission_id=$1 AND to_state='active'",
          [adm.id],
        )
      ).rows[0];
      expect(hist.by_membership_id).toBe(M37_SYSTEM_MEMBERSHIP_ID);
    });

    it("body release: M40 resolves the funeral home, M22 proves the document, postClose is the sweep's", async () => {
      const [unit] = await svc.listUnits(readActor);
      if (!unit) throw new Error("expected the unit from the first test");
      const adm = await gipSvc.openAdmission(actor, {
        patientId: PATIENT,
        admissionId: "77777777-7777-4777-8777-000000000203",
        levelOfCarePeriodId: "88888888-8888-4888-8888-000000000203",
        providerEntityId: PE,
        unitId: unit.id,
        kind: "gip",
      });
      releaseBodyId = (
        await admin.query(
          `INSERT INTO ipu_body_release (organization_id,ipu_admission_id,provider_entity_id,patient_id,death_event_id,pronouncing_physician_id,pronounced_at)
           VALUES ($1,$2,$3,$4,gen_random_uuid(),$5,now()) RETURNING id`,
          [ORG_A, adm.id, PE, PATIENT, MD_OK],
        )
      ).rows[0].id;

      // A random funeral home id → 422; the state did not move.
      await expect(
        gipSvc.advanceBodyRelease(actor, adm.id, {
          action: "identifyFuneralHome",
          funeralHomeId: "cccccccc-0000-4000-8000-cccccccc00ff",
        }),
      ).rejects.toMatchObject({ code: "BODY_RELEASE_FUNERAL_HOME_UNRESOLVED", statusCode: 422 });
      const identified = await gipSvc.advanceBodyRelease(actor, adm.id, {
        action: "identifyFuneralHome",
        funeralHomeId: FH_OK,
      });
      expect(identified.state).toBe("funeral_home_identified");

      // A random release document → 422; none at all → 412; the matching M22 document → released.
      await expect(
        gipSvc.advanceBodyRelease(actor, adm.id, {
          action: "releaseBody",
          releaseDocumentId: "99999999-0000-4000-8000-9999999999ff",
        }),
      ).rejects.toMatchObject({ code: "BODY_RELEASE_DOCUMENT_INVALID", statusCode: 422 });
      await expect(
        gipSvc.advanceBodyRelease(actor, adm.id, { action: "releaseBody" }),
      ).rejects.toMatchObject({ code: "BODY_RELEASE_DOCUMENT_REQUIRED" });
      const released = await gipSvc.advanceBodyRelease(actor, adm.id, {
        action: "releaseBody",
        releaseDocumentId: DOC_OK,
      });
      expect(released.state).toBe("released");

      // A tenant caller cannot postClose; the typed sweep actor can.
      await expect(
        gipSvc.advanceBodyRelease(actor, adm.id, { action: "postClose" }),
      ).rejects.toMatchObject({ code: "ILLEGAL_BODY_RELEASE_TRANSITION" });
      const closed = await gipSvc.advanceBodyRelease(bodyReleaseSweepActor(ORG_A), adm.id, {
        action: "postClose",
      });
      expect(closed.state).toBe("closed");
    });

    it("body release fails closed when the M22 / M40 seams are unbound (deny-stubs throw)", async () => {
      const unbound = buildDrizzleIpuRouteService(handle.db, {
        outbox: VALIDATING_OUTBOX,
        releaseDocuments: {
          documentMetadata: () => {
            throw new Error("DocumentReader deny-stub");
          },
        } as never,
        mdmDirectory: {
          resolveFuneralHome: () => {
            throw new Error("MdmEntityProvider deny-stub");
          },
          resolvePhysician: () => {
            throw new Error("MdmEntityProvider deny-stub");
          },
        },
      });
      const [row] = (await admin.query("SELECT ipu_admission_id FROM ipu_body_release LIMIT 1"))
        .rows;
      await expect(
        unbound.advanceBodyRelease(actor, row.ipu_admission_id, {
          action: "identifyFuneralHome",
          funeralHomeId: FH_OK,
        }),
      ).rejects.toMatchObject({ statusCode: expect.any(Number) });
      await expect(
        unbound.attestGip(MD_ACTOR, row.ipu_admission_id, {
          attestingPhysicianId: MD_OK,
          data: GIP_DATA,
        }),
      ).rejects.toMatchObject({ code: "GIP_ATTESTER_NOT_ELIGIBLE" });
    });
  });

  it("erases the patient's IPU record under a destruction cert", async () => {
    const before = (
      await admin.query("SELECT count(*)::int n FROM ipu_admission WHERE patient_id=$1", [PATIENT])
    ).rows[0].n;
    expect(before).toBeGreaterThan(0);
    const erased = await eraseIpuRecord(handle.db, ORG_A, PATIENT);
    expect(erased).toBeGreaterThan(0);
    const after = (
      await admin.query("SELECT count(*)::int n FROM ipu_admission WHERE patient_id=$1", [PATIENT])
    ).rows[0].n;
    expect(after).toBe(0);
    // The restraint event (a satellite) is gone too.
    const re = (await admin.query("SELECT count(*)::int n FROM ipu_restraint_event", [])).rows[0].n;
    expect(re).toBe(0);
  });
});
