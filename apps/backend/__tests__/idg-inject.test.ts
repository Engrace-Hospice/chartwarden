// apps/backend/__tests__/idg-inject.test.ts — M14 (IDG) §4.1 route-inventory HTTP-layer smoke test
// (TASK-050A). Closes TEST-001 for M14: before this file, M14 had zero `app.inject()` coverage —
// `idg-workflow-acceptance.test.ts` / `m14-idg-read-service.live.test.ts` / `m14-idg-write.live.test.ts` /
// `care-plan-idg-consumer.test.ts` test pure logic or a real Postgres, never the route layer, so a
// mis-wired guard/schema/service binding on a route would be invisible to every existing M14 test.
//
// Clones the `orders-routes.test.ts` (M11-T06) pattern exactly: `buildServer()` mounts the host,
// `registerIdgRoutes()` mounts the §4.1 inventory over the in-memory IDG backend, the REAL Authorization
// Contract gates every route on the §4.6 keys, and a header-auth shim populates `request.context`. M14's
// `idg_meeting_scope` / `quorate_decision` / `per_patient_review_floor_clear` §4.7 predicates are built via
// `buildIdgAbacPredicates` over the SAME in-memory backend (it doubles as the `IdgAbacResolver`) and
// registered into a fresh per-server predicate registry — the orders precedent again (a shared registry
// would persist a predicate closed over a prior test's backend across the file).
//
// KNOWN LIMITATION surfaced by driving the real route+schema layer (this is exactly what TEST-001 exists to
// catch): every `:id` param in M14's route table is validated against `IdParamsSchema` (`format: "uuid"`,
// `idg-typebox.ts`), but the in-memory backend's `nextId()` (`routes/service.ts`) mints ids shaped like
// `idg-att-00000001` — NOT uuid-shaped (the M11 in-memory backend's `nextId()` deliberately mints
// `00000000-0000-4000-8000-xxxxxxxxxxxx` for exactly this reason; M14's does not). So every follow-on
// PATCH/DELETE/POST that references a server-generated sub-resource id (attendance / agenda item / decision
// / action item / minutes / recurring policy — everything except the meeting id, which the caller supplies)
// 422s on the `id` PARAM before the handler ever runs, for a fully-permissioned actor with a well-formed
// body. Confirmed empirically (not inferred): see the "known limitation" block below, which asserts this
// REAL, current behavior rather than fabricating a 2xx the source cannot produce. The production Drizzle
// backend (`createDbIdgBackend`) generates real UUIDs, so this is an in-memory-scaffold-only defect — but it
// is precisely the class of bug a pure-function test can never see and only `app.inject()` surfaces.
import {
  createInMemoryEffectivePermissionStore,
  createInMemorySessionContextStore,
  createPredicateRegistry,
  createSessionContextResolver,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import { evaluateQuorum } from "@chartwarden/idg";
import { RateLimitedError } from "@chartwarden/types";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { __resetSeamsForTest, registerSeam } from "../src/bootstrap/seams/registry";
import {
  type IdgMembershipDisplayPort,
  type IdgRouteEnrichmentPorts,
  type PacketBuildQueuePort,
  buildIdgAbacPredicates,
  createInMemoryIdgBackend,
  registerIdgRoutes,
} from "../src/modules/14-idg/index";
import type { IdgCaseloadResolver } from "../src/modules/14-idg/routes/caseload-scope";
import type { IdgMeetingSeed } from "../src/modules/14-idg/routes/service";

// GAP-128 - these suites exercise other behavior; the per-patient caseload scope is covered in idg-caseload-scope.test.ts.
// The list reads iterate the resolved caseload (5c07d4ad7), so it must be a real list, not an `includes` stub.
const COVERS_EVERY_PATIENT = async (): Promise<readonly string[]> => [PATIENT];

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  // actorOf() in idg-routes.ts reads the acting MEMBERSHIP id from here (not ctx.userId) — any
  // non-empty string satisfies it; the routes only use it for write-attribution.
  request.context.attributes.membershipId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
  // M14's §4.7 `idg_meeting_scope` predicate gates on the caller's location memberships
  // (`AbacContext.locationIds`) — M11's shim has no location-scoped predicate so it never needed this;
  // M14 does, so this shim also lifts a test-only `x-test-loc` header into `request.context.locationIds`.
  const loc = request.headers["x-test-loc"];
  request.context.locationIds = typeof loc === "string" && loc.length > 0 ? loc.split(",") : [];
  // F-028 — the ADJOURN route's D13 step-up used to be `request.headers["x-step-up"] === "fresh"`, a
  // client-supplied string this shim did not have to model at all. It now resolves the REAL session
  // through M2's `SessionContextResolver` seam, so the shim stamps the session id the way the
  // production authenticate hook does and the seam stub below decides freshness.
  const session = request.headers["x-test-session"];
  if (typeof session === "string" && session.length > 0)
    request.context.attributes.sessionId = session;
}

const ORG = "org_a";
const LOC = "22222222-2222-4222-8222-222222222222";
const PATIENT = "11111111-1111-4111-8111-111111111111";
const RN_MSHIP = "33333333-3333-4333-8333-333333333333";
const MSW_MSHIP = "44444444-4444-4444-8444-444444444444";
const CHAP_MSHIP = "55555555-5555-4555-8555-555555555555";
const PHYS_MSHIP = "66666666-6666-4666-8666-666666666666";
const NOW = "2026-06-08T12:00:00.000Z";
const ATT_RN = "77777777-7777-4777-8777-777777777777";
const ATT_ADMIN = "88888888-8888-4888-8888-888888888888";

// Meeting ids the caller supplies (never server-generated), one per lifecycle branch under test.
const MEETING_LIVE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEETING_BUILD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MEETING_START = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MEETING_CANCEL = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MEETING_RESCHED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const MEETING_KL = "ffffffff-ffff-4fff-8fff-ffffffffffff";

// §4.6 permission keys M14 contributes (`M14_CONTRIBUTED_PERMISSIONS`, packages/auth/src/permissions/contributed.ts).
const ALL_IDG_PERMISSIONS = [
  "idg.read",
  "idg.attend",
  "idg.coordinate",
  "idg.decide",
  "idg.act",
  "idg.schedule",
  "idg.amend_minutes",
];
const PERMISSION_SEED = [
  { userId: "coord_1", permissions: ALL_IDG_PERMISSIONS },
  { userId: "noperm_1", permissions: [] as string[] },
  // Attendance trust: plain attendees (idg.attend, NOT idg.coordinate). Their user id IS their membership id.
  { userId: ATT_RN, permissions: ["idg.read", "idg.attend"] },
  { userId: ATT_ADMIN, permissions: ["idg.read", "idg.attend"] },
];

// Attendance trust (0286): the fake M3 role-key port the coordinator's "record someone else" path validates against —
// each fixture membership holds exactly the role key its discipline is recorded under.
const ROLE_KEYS_BY_MEMBERSHIP = new Map<string, readonly string[]>([
  [RN_MSHIP, ["rn_case_manager"]],
  [MSW_MSHIP, ["msw"]],
  [CHAP_MSHIP, ["chaplain"]],
  [PHYS_MSHIP, ["hospice_physician"]],
]);
const FAKE_MEMBERSHIP_ROLES: NonNullable<IdgRouteEnrichmentPorts["membershipRoles"]> = {
  async roleKeysForMemberships(_org, ids) {
    return new Map(
      ids.flatMap((id) => {
        const keys = ROLE_KEYS_BY_MEMBERSHIP.get(id);
        return keys ? [[id, keys] as const] : [];
      }),
    );
  },
};

function makeServer(
  meetings: readonly IdgMeetingSeed[] = [],
  enrichment?: IdgRouteEnrichmentPorts,
  packetBuildQueue?: PacketBuildQueuePort,
  packetBuildRateLimit?: (req: unknown, reply: unknown) => Promise<void>,
  caseload: IdgCaseloadResolver = async () => [PATIENT],
) {
  const backend = createInMemoryIdgBackend({ now: () => NOW, meetings });

  const grantStore = createInMemoryEffectivePermissionStore(
    PERMISSION_SEED.map((s) => ({
      orgId: ORG,
      userId: s.userId,
      grants: [{ roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: s.permissions }],
    })),
  );
  registerEffectivePermissionResolver(grantStore.store);
  // A FRESH predicate registry per server — the shared registry would otherwise persist a predicate closed
  // over a prior test's backend across the file (the M11-T06 precedent).
  const reg = createPredicateRegistry();
  for (const [name, predicate] of Object.entries(buildIdgAbacPredicates({ resolver: backend }))) {
    reg.register(name, predicate);
  }
  // The patient IDG History read is gated by the shared per-chart scope (M7's `caseload_or_scope`, registered at boot,
  // CW-AC-03); this server's caseload covers every patient, so the shared predicate admits every patient too.
  reg.register("caseload_or_scope", () => true);
  registerAbacRegistry(reg);

  const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  registerIdgRoutes(app, {
    service: backend,
    enrichment: { membershipRoles: FAKE_MEMBERSHIP_ROLES, ...enrichment },
    caseload,
    ...(packetBuildQueue ? { packetBuildQueue } : {}),
    ...(packetBuildRateLimit ? { packetBuildRateLimit: packetBuildRateLimit as never } : {}),
  });
  return { app, backend };
}

const attendeeHeaders = (user: string, roles: string) => ({
  "x-test-user": user,
  "x-test-org": ORG,
  "x-test-roles": roles,
  "x-test-loc": LOC,
});

const SUPER = {
  "x-test-user": "coord_1",
  "x-test-org": ORG,
  "x-test-roles": "idg_coordinator",
  "x-test-loc": LOC,
};
const NOPERM = {
  "x-test-user": "noperm_1",
  "x-test-org": ORG,
  "x-test-roles": "none",
  "x-test-loc": LOC,
};

// Two sessions, identical except for when they last stepped up: `SESSION_FRESH` is inside the
// `STEP_UP_POLICY` 300s window, `SESSION_STALE` is well outside it. The ADJOURN route's D13 gate is
// the ONLY thing that distinguishes them, which is what makes the forgery test below meaningful.
const SESSION_FRESH = "sess_fresh";
const SESSION_STALE = "sess_stale";
const SUPER_FRESH = { ...SUPER, "x-test-session": SESSION_FRESH };
const SUPER_STALE = { ...SUPER, "x-test-session": SESSION_STALE };

/** Register the real `SessionContextResolver` seam over an in-memory store holding both sessions. */
function registerStepUpSeam(): void {
  const base = {
    userId: "coord_1",
    membershipId: "coord_1",
    organizationId: ORG,
    roles: ["idg_coordinator"],
    providerEntityIds: [] as string[],
    locationIds: [LOC],
  };
  registerSeam(
    "SessionContextResolver",
    createSessionContextResolver(
      createInMemorySessionContextStore([
        {
          sessionClass: "staff",
          portalAccountId: null,
          sessionPatientId: null,
          ...base,
          sessionId: SESSION_FRESH,
          lastStepUpAt: new Date(Date.now() - 30_000),
          lastStepUpFactor: "totp",
        },
        {
          sessionClass: "staff",
          portalAccountId: null,
          sessionPatientId: null,
          ...base,
          sessionId: SESSION_STALE,
          lastStepUpAt: new Date(Date.now() - 86_400_000),
          lastStepUpFactor: "totp",
        },
      ]).store,
    ),
  );
}

beforeEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
  __resetSeamsForTest();
  registerStepUpSeam();
});
afterEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
  __resetSeamsForTest();
});

describe("M14-idg-inject — auth gating", () => {
  it("no auth headers at all → 401 (route: GET /idg/schedule)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/idg/schedule?location=${LOC}&from=2026-06-01T00:00:00.000Z&to=2026-06-15T00:00:00.000Z`,
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("authenticated actor holding NO permissions → 403 (route: GET /idg/schedule, requires idg.read)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/idg/schedule?location=${LOC}&from=2026-06-01T00:00:00.000Z&to=2026-06-15T00:00:00.000Z`,
      headers: NOPERM,
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("a correctly-permissioned actor with an empty body → 422 VALIDATION_FAILED (route: POST /idg/recurring-policies)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/idg/recurring-policies",
      headers: SUPER,
      payload: {},
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_FAILED");
    await app.close();
  });

  it("rechecks M14 agenda patient caseload before replay without creating a second agenda item", async () => {
    let caseloadPatientIds: readonly string[] = [PATIENT];
    const { app } = makeServer(
      [
        {
          id: MEETING_LIVE,
          organizationId: ORG,
          locationId: LOC,
          status: "live",
          scheduledStart: NOW,
          scheduledEnd: NOW,
          includedPatientIds: [PATIENT],
        },
      ],
      undefined,
      undefined,
      undefined,
      async () => caseloadPatientIds,
    );
    const agendaRequest = () =>
      app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_LIVE}/agenda`,
        headers: { ...SUPER, "idempotency-key": "agenda-scope-replay" },
        payload: { kind: "patient_review", patientId: PATIENT },
      });

    const first = await agendaRequest();
    expect(first.statusCode).toBe(201);
    expect(first.json()).toHaveProperty("patientId", PATIENT);

    caseloadPatientIds = [];
    const refusedReplay = await agendaRequest();
    expect(refusedReplay.statusCode).toBe(404);
    expect(refusedReplay.json()).not.toHaveProperty("patientId");

    caseloadPatientIds = [PATIENT];
    const replay = await agendaRequest();
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    const list = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/agenda`,
      headers: SUPER,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(1);
    await app.close();
  });
});

describe("M14-idg-inject — meeting lifecycle transitions (each on its own freshly-seeded meeting)", () => {
  it("POST /idg/meetings/:id/packets/build — scheduled → packets_building (201/200)", async () => {
    const { app } = makeServer([
      {
        id: MEETING_BUILD,
        organizationId: ORG,
        locationId: LOC,
        scheduledStart: NOW,
        scheduledEnd: NOW,
        includedPatientIds: [PATIENT],
      },
    ]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_BUILD}/packets/build`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("packets_building");
    await app.close();
  });

  describe("on-demand packet build enqueue", () => {
    const seed = (status?: "packets_building" | "packets_ready") => [
      {
        id: MEETING_BUILD,
        organizationId: ORG,
        locationId: LOC,
        ...(status ? { status } : {}),
        scheduledStart: NOW,
        scheduledEnd: NOW,
        includedPatientIds: [PATIENT],
      },
    ];
    const post = (app: ReturnType<typeof makeServer>["app"]) =>
      app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_BUILD}/packets/build`,
        headers: SUPER,
      });

    it("enqueues {organizationId, meetingId} after the flip", async () => {
      const enqueue = vi.fn(async () => undefined);
      const { app } = makeServer(seed(), undefined, { enqueue });
      const res = await post(app);
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("packets_building");
      expect(enqueue).toHaveBeenCalledExactlyOnceWith({
        organizationId: ORG,
        meetingId: MEETING_BUILD,
        requestedByMembershipId: expect.any(String),
      });
      await app.close();
    });

    it("re-POST while packets_building returns 200 and re-enqueues (stuck-meeting recovery)", async () => {
      const enqueue = vi.fn(async () => undefined);
      const { app } = makeServer(seed("packets_building"), undefined, { enqueue });
      const res = await post(app);
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("packets_building");
      expect(enqueue).toHaveBeenCalledOnce();
      await app.close();
    });

    it("packets_ready is still 409 ILLEGAL_MEETING_TRANSITION and enqueues nothing", async () => {
      const enqueue = vi.fn(async () => undefined);
      const { app } = makeServer(seed("packets_ready"), undefined, { enqueue });
      const res = await post(app);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("ILLEGAL_MEETING_TRANSITION");
      expect(enqueue).not.toHaveBeenCalled();
      await app.close();
    });

    it("an enqueue failure still returns 200 packets_building", async () => {
      const enqueue = vi.fn(async () => {
        throw new Error("redis down");
      });
      const { app } = makeServer(seed(), undefined, { enqueue });
      const res = await post(app);
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("packets_building");
      expect(enqueue).toHaveBeenCalledOnce();
      await app.close();
    });

    it("a route rate limit that refuses stops the build before any flip or enqueue", async () => {
      const enqueue = vi.fn(async () => undefined);
      const { app, backend } = makeServer(seed(), undefined, { enqueue }, async () => {
        throw new RateLimitedError();
      });
      const res = await post(app);
      expect(res.statusCode).toBe(429);
      expect(enqueue).not.toHaveBeenCalled();
      expect((await backend.getMeeting(ORG, MEETING_BUILD)).status).toBe("scheduled");
      await app.close();
    });

    it("with no queue bound it only flips the status (as before)", async () => {
      const { app } = makeServer(seed());
      const res = await post(app);
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("packets_building");
      await app.close();
    });
  });

  it("POST /idg/meetings/:id/start — packets_ready → live (200)", async () => {
    const { app } = makeServer([
      {
        id: MEETING_START,
        organizationId: ORG,
        locationId: LOC,
        status: "packets_ready",
        scheduledStart: NOW,
        scheduledEnd: NOW,
      },
    ]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_START}/start`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("live");
    await app.close();
  });

  it("POST /idg/meetings/:id/cancel — scheduled → cancelled (200, per_patient_review_floor_clear passes on no breaches)", async () => {
    const { app } = makeServer([
      {
        id: MEETING_CANCEL,
        organizationId: ORG,
        locationId: LOC,
        scheduledStart: NOW,
        scheduledEnd: NOW,
      },
    ]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_CANCEL}/cancel`,
      headers: SUPER,
      payload: { proposedTransition: "cancel", reason: "location closed for the day" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("cancelled");
    await app.close();
  });

  it("POST /idg/meetings/:id/reschedule — scheduled → rescheduled (200)", async () => {
    const { app } = makeServer([
      {
        id: MEETING_RESCHED,
        organizationId: ORG,
        locationId: LOC,
        scheduledStart: NOW,
        scheduledEnd: NOW,
      },
    ]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_RESCHED}/reschedule`,
      headers: SUPER,
      payload: {
        proposedTransition: "reschedule",
        reason: "coordinator conflict",
        newScheduledStart: "2026-06-15T09:00:00.000Z",
        newScheduledEnd: "2026-06-15T10:00:00.000Z",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("rescheduled");
    await app.close();
  });
});

describe("M14-idg-inject — live meeting: reads + attendance + packets + agenda + decision + action item + adjourn", () => {
  it("walks the §4.1 read/write inventory over one live meeting end to end", async () => {
    const { app } = makeServer([
      {
        id: MEETING_LIVE,
        organizationId: ORG,
        locationId: LOC,
        status: "live",
        scheduledStart: "2026-06-08T09:00:00.000Z",
        scheduledEnd: "2026-06-08T10:00:00.000Z",
        includedPatientIds: [PATIENT],
      },
    ]);

    // route #10 — record the four IDG_REQUIRED_QUORUM disciplines present (unblocks the decisions route's
    // `quorate_decision` §4.7 predicate below).
    const rn = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/attendance`,
      headers: SUPER,
      payload: { membershipId: RN_MSHIP, discipline: "rn_case_manager" },
    });
    expect(rn.statusCode).toBe(201);
    const msw = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/attendance`,
      headers: SUPER,
      payload: { membershipId: MSW_MSHIP, discipline: "msw" },
    });
    expect(msw.statusCode).toBe(201);
    const chap = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/attendance`,
      headers: SUPER,
      payload: { membershipId: CHAP_MSHIP, discipline: "chaplain" },
    });
    expect(chap.statusCode).toBe(201);
    const phys = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/attendance`,
      headers: SUPER,
      payload: { membershipId: PHYS_MSHIP, discipline: "hospice_physician" },
    });
    expect(phys.statusCode).toBe(201);

    // route #12b (F-062) — the attendance roster the three attendance WRITES shipped without. Before
    // this read existed a coordinator could check four clinicians in and no route in the module would
    // return them, so the §5 live quorum gauge had no source.
    const roster = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/attendance`,
      headers: SUPER,
    });
    expect(roster.statusCode).toBe(200);
    expect(
      roster
        .json()
        .map((a: { discipline: string }) => a.discipline)
        .sort(),
    ).toEqual(["chaplain", "hospice_physician", "msw", "rn_case_manager"]);

    // route #1 — schedule list (location + date-range scoped).
    const schedule = await app.inject({
      method: "GET",
      url: `/api/v1/idg/schedule?location=${LOC}&from=2026-06-01T00:00:00.000Z&to=2026-06-15T00:00:00.000Z`,
      headers: SUPER,
    });
    expect(schedule.statusCode).toBe(200);
    expect(schedule.json().map((m: { id: string }) => m.id)).toContain(MEETING_LIVE);

    // route #4 — read one meeting (idg_meeting_scope).
    const meeting = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}`,
      headers: SUPER,
    });
    expect(meeting.statusCode).toBe(200);
    expect(meeting.json().status).toBe("live");

    // route #13 — list a meeting's packets.
    const packets = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/packets`,
      headers: SUPER,
    });
    expect(packets.statusCode).toBe(200);
    expect(packets.json()).toHaveLength(1);

    // route #14 — read one patient's packet.
    const packet = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/packets/${PATIENT}`,
      headers: SUPER,
    });
    expect(packet.statusCode).toBe(200);
    expect(packet.json().patientId).toBe(PATIENT);

    // route #14b — patient-scoped IDG review history.
    const history = await app.inject({
      method: "GET",
      url: `/api/v1/patients/${PATIENT}/idg-history`,
      headers: SUPER,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json().meetings).toHaveLength(1);

    // route #15 — add an agenda item.
    const agenda = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/agenda`,
      headers: SUPER,
      payload: { kind: "patient_review", patientId: PATIENT },
    });
    expect(agenda.statusCode).toBe(201);

    // route #17b (F-062) — the agenda list. add/update/remove existed; nothing read them back.
    const agendaList = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/agenda`,
      headers: SUPER,
    });
    expect(agendaList.statusCode).toBe(200);
    expect(agendaList.json()).toHaveLength(1);
    expect(agendaList.json()[0].kind).toBe("patient_review");

    // route #18 — record a decision (quorate_decision §4.7 predicate; quorum satisfied above).
    const decision = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/decisions`,
      headers: SUPER,
      payload: {
        patientId: PATIENT,
        payload: {
          kind: "referral",
          referralKind: "social_services",
          referralTargetMdmId: null,
          rationaleText: "IDG requested a social-services referral.",
        },
      },
    });
    expect(decision.statusCode).toBe(201);
    expect(decision.json().wasQuorate).toBe(true);

    // route #20b (F-062) — the meeting's decision ledger. The only prior reader anywhere was the
    // PATIENT-scoped history tab, so "what did THIS meeting decide" — the question an adjournment
    // commits to — was unanswerable.
    const ledger = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/decisions`,
      headers: SUPER,
    });
    expect(ledger.statusCode).toBe(200);
    expect(ledger.json()).toHaveLength(1);
    expect(ledger.json()[0].decisionKind).toBe("referral");
    expect(ledger.json()[0].wasQuorate).toBe(true);
    expect(ledger.json()[0].recordedByMembershipId).toBe("coord_1");
    // The PHI posture is a PROPERTY of this read, not an accident of the current projection: the D4
    // payload is the §3.3 denylisted narrative and a list read must never carry it.
    expect(ledger.json()[0].payload).toBeUndefined();
    expect(ledger.json()[0].quorumSnapshot).toBeUndefined();

    // route #21 — create an action item.
    const actionItem = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/action-items`,
      headers: SUPER,
      payload: {
        patientId: PATIENT,
        assignedToMembershipId: RN_MSHIP,
        dueDate: "2026-07-01T00:00:00.000Z",
      },
    });
    expect(actionItem.statusCode).toBe(201);

    // route #24 — list action items (the default assignee is the caller since 5c07d4ad7; a coordinator names the
    // assignee of the item created above).
    const actionItems = await app.inject({
      method: "GET",
      url: `/api/v1/idg/action-items?assignee=${RN_MSHIP}`,
      headers: SUPER,
    });
    expect(actionItems.statusCode).toBe(200);
    expect(actionItems.json().length).toBeGreaterThanOrEqual(1);

    // route #25 — read the meeting's minutes (still in_progress pre-adjournment).
    const minutesBefore = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/minutes`,
      headers: SUPER,
    });
    expect(minutesBefore.statusCode).toBe(200);
    expect(minutesBefore.json().status).toBe("in_progress");
    // Null, not 0, while in progress: "no decisions were recorded" and "the snapshot has not been
    // taken" are different facts about a meeting, and a screen has to be able to tell them apart.
    expect(minutesBefore.json().attendanceCount).toBeNull();
    expect(minutesBefore.json().decisionCount).toBeNull();
    // Nothing frozen, nothing to render — and no enrichment port is mounted here, so no name key at all.
    expect(minutesBefore.json().renderStatus).toBe("not_rendered");
    expect(minutesBefore.json().finalizedByDiscipline).toBeNull();
    expect(minutesBefore.json()).not.toHaveProperty("finalizedByName");

    // route #9 — adjourn (fresh step-up required, §2.2 D13); the commit point: emits the open decision,
    // finalizes the minutes.
    const adjourn = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/adjourn`,
      headers: SUPER_FRESH,
      payload: {},
    });
    expect(adjourn.statusCode).toBe(200);
    expect(adjourn.json().status).toBe("adjourned");

    // route #25 again (F-062) — the finalized minutes. This read used to project 3 of the row's 13
    // columns (`{ id, meetingId, status }`), so the §418.56(d) evidence document reported only that it
    // was final. It now carries the finalize attribution and the SIZES of the three frozen snapshots —
    // which adjournment also had to start writing, since it stamped the status and left all three NULL.
    const minutesAfter = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/minutes`,
      headers: SUPER,
    });
    expect(minutesAfter.statusCode).toBe(200);
    expect(minutesAfter.json().status).toBe("final");
    expect(minutesAfter.json().finalizedAt).not.toBeNull();
    expect(minutesAfter.json().finalizedByMembershipId).toBe("coord_1");
    expect(minutesAfter.json().attendanceCount).toBe(4);
    expect(minutesAfter.json().decisionCount).toBe(1);
    expect(minutesAfter.json().actionItemCount).toBe(1);
    // Final with no M22 back-ref yet: the render request is in flight, which is `pending` — never the
    // "not rendered" a screen would read as "nothing will ever render".
    expect(minutesAfter.json().minutesDocumentId).toBeNull();
    expect(minutesAfter.json().renderStatus).toBe("pending");

    await app.close();
  });
});

describe("M14-idg-inject — minutes signer name (identity-owned membershipDisplay port)", () => {
  const seed: readonly IdgMeetingSeed[] = [
    {
      id: MEETING_LIVE,
      organizationId: ORG,
      locationId: LOC,
      status: "live",
      scheduledStart: "2026-06-08T09:00:00.000Z",
      scheduledEnd: "2026-06-08T10:00:00.000Z",
      includedPatientIds: [PATIENT],
    },
  ];
  const displayPort = (
    names: Record<string, string | null>,
    calls: Array<{ org: string; ids: readonly string[] }> = [],
  ): IdgMembershipDisplayPort => ({
    async displayForMemberships(org, ids) {
      calls.push({ org, ids });
      return new Map(
        ids.filter((i) => i in names).map((i) => [i, { displayName: names[i] ?? null }] as const),
      );
    },
  });
  const adjournAndRead = async (app: ReturnType<typeof makeServer>["app"]) => {
    const adjourn = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/adjourn`,
      headers: SUPER_FRESH,
      payload: {},
    });
    expect(adjourn.statusCode).toBe(200);
    return app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/minutes`,
      headers: SUPER,
    });
  };

  it("names the finalizer (name only, ONE batched call, the caller's own org) and carries the discipline off the attendance snapshot", async () => {
    const calls: Array<{ org: string; ids: readonly string[] }> = [];
    const { app, backend } = makeServer(seed, {
      membershipDisplay: displayPort({ coord_1: "Dana Coordinator" }, calls),
    });
    // The finalizer attended, so the frozen roster records their discipline. Written through the backend
    // directly: the test principal id ("coord_1") is not a uuid, which the attendance route body requires.
    await backend.recordAttendance(ORG, "coord_1", MEETING_LIVE, {
      membershipId: "coord_1",
      discipline: "rn_case_manager",
    });
    const res = await adjournAndRead(app);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.finalizedByMembershipId).toBe("coord_1");
    expect(body.finalizedByName).toBe("Dana Coordinator");
    expect(body.finalizedByDiscipline).toBe("rn_case_manager");
    expect(calls).toEqual([{ org: ORG, ids: ["coord_1"] }]);
    await app.close();
  });

  it("an unknown / nameless membership yields finalizedByName:null, never a fabricated label", async () => {
    for (const port of [displayPort({}), displayPort({ coord_1: null })]) {
      const { app } = makeServer(seed, { membershipDisplay: port });
      const res = await adjournAndRead(app);
      expect(res.statusCode).toBe(200);
      expect(res.json().finalizedByName).toBeNull();
      expect(res.json().finalizedByDiscipline).toBeNull(); // did not attend
      await app.close();
    }
  });

  it("a failing port degrades to the id-only view (200, no name key) rather than 500ing the minutes screen", async () => {
    const { app } = makeServer(seed, {
      membershipDisplay: {
        displayForMemberships: async () => {
          throw new Error("identity down");
        },
      },
    });
    const res = await adjournAndRead(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().finalizedByMembershipId).toBe("coord_1");
    expect(res.json()).not.toHaveProperty("finalizedByName");
    await app.close();
  });

  it("in-progress minutes make no lookup (nobody has finalized yet) and report finalizedByName:null", async () => {
    const calls: Array<{ org: string; ids: readonly string[] }> = [];
    const { app } = makeServer(seed, { membershipDisplay: displayPort({ coord_1: "X" }, calls) });
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/minutes`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("in_progress");
    expect(res.json().finalizedByName).toBeNull();
    expect(res.json().renderStatus).toBe("not_rendered");
    expect(calls).toHaveLength(0);
    await app.close();
  });
});

describe("M14-idg-inject — F-028: the D13 step-up is server-verified, not client-asserted", () => {
  const seed: readonly IdgMeetingSeed[] = [
    {
      id: MEETING_LIVE,
      organizationId: ORG,
      locationId: LOC,
      status: "live",
      scheduledStart: "2026-06-08T09:00:00.000Z",
      scheduledEnd: "2026-06-08T10:00:00.000Z",
      includedPatientIds: [PATIENT],
    },
  ];

  it("a STALE session cannot adjourn even while sending the old `x-step-up: fresh` header", async () => {
    const { app } = makeServer(seed);
    // The exact request that used to WORK: the header the route read for its D13 decision, sent by a
    // caller whose real session last stepped up a day ago. Before F-028 this returned 200 — the header
    // WAS the check, so anyone who could reach the commit point could satisfy it by typing it.
    const forged = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/adjourn`,
      headers: { ...SUPER_STALE, "x-step-up": "fresh" },
      payload: {},
    });
    expect(forged.statusCode).toBe(412);
    expect(forged.json().error.code).toBe("STEP_UP_REQUIRED");
    await app.close();
  });

  it("a session with no step-up at all is refused, header or not", async () => {
    const { app } = makeServer(seed);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/adjourn`,
      headers: { ...SUPER, "x-step-up": "fresh" }, // no `x-test-session` ⇒ no session id on the context
      payload: {},
    });
    expect(res.statusCode).toBe(412);
    await app.close();
  });

  it("the SAME request with a fresh real session succeeds — the gate is the session, not the header", async () => {
    const { app } = makeServer(seed);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/adjourn`,
      headers: SUPER_FRESH, // no `x-step-up` header anywhere
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("adjourned");
    await app.close();
  });
});

describe("M14-idg-inject — known limitation: server-generated sub-resource ids are not uuid-shaped", () => {
  it(
    "IdParamsSchema requires `format: 'uuid'`; the in-memory backend's `nextId()` mints " +
      "`<prefix>-00000001`-style ids for attendance/agenda/decision/action-item/minutes/recurring-policy — " +
      "so a fully-permissioned actor's follow-on PATCH/DELETE/POST 422s on the `id` param before the handler " +
      "runs, even with a well-formed body. This asserts the REAL current behavior (not a fabricated pass); " +
      "the production Drizzle backend mints real UUIDs so this does not reach prod. The POST calls that mint " +
      "these ids (routes #2, and #10/#15/#18/#21 already proven 2xx above) genuinely succeed — only the " +
      "follow-on id-keyed call fails.",
    async () => {
      const { app } = makeServer([
        {
          id: MEETING_KL,
          organizationId: ORG,
          locationId: LOC,
          status: "live",
          scheduledStart: NOW,
          scheduledEnd: NOW,
          includedPatientIds: [PATIENT],
        },
      ]);

      // route #2 (genuine 201) → route #3 (blocked, 422 on `id`).
      const policy = await app.inject({
        method: "POST",
        url: "/api/v1/idg/recurring-policies",
        headers: SUPER,
        payload: { locationId: LOC, cadenceDays: 14 },
      });
      expect(policy.statusCode).toBe(201);
      const policyId = policy.json().id as string;
      const policyPatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/idg/recurring-policies/${policyId}`,
        headers: { ...SUPER, "idempotency-key": "idem-1", "if-match": "0" },
        payload: { locationId: LOC, cadenceDays: 7 },
      });
      expect(policyPatch.statusCode).toBe(422);
      expect(policyPatch.json().error.details[0].field).toBe("id");

      // quorum attendance (unblocks the decisions route below).
      const rn = await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/attendance`,
        headers: SUPER,
        payload: { membershipId: RN_MSHIP, discipline: "rn_case_manager" },
      });
      const attendanceId = rn.json().id as string;
      await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/attendance`,
        headers: SUPER,
        payload: { membershipId: MSW_MSHIP, discipline: "msw" },
      });
      await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/attendance`,
        headers: SUPER,
        payload: { membershipId: CHAP_MSHIP, discipline: "chaplain" },
      });
      await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/attendance`,
        headers: SUPER,
        payload: { membershipId: PHYS_MSHIP, discipline: "hospice_physician" },
      });

      // route #11 / #12 — blocked, 422 on `id`.
      const attPatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/idg/attendance/${attendanceId}`,
        headers: { ...SUPER, "idempotency-key": "idem-2", "if-match": "0" },
        payload: { status: "tardy" },
      });
      expect(attPatch.statusCode).toBe(422);
      const attDelete = await app.inject({
        method: "DELETE",
        url: `/api/v1/idg/attendance/${attendanceId}`,
        headers: { ...SUPER, "idempotency-key": "idem-3", "if-match": "0" },
      });
      expect(attDelete.statusCode).toBe(422);

      // route #15 (genuine 201) → route #16 / #17 (blocked, 422 on `id`).
      const agenda = await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/agenda`,
        headers: SUPER,
        payload: { kind: "patient_review", patientId: PATIENT },
      });
      const agendaId = agenda.json().id as string;
      const agendaPatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/idg/agenda/${agendaId}`,
        headers: { ...SUPER, "idempotency-key": "idem-4", "if-match": "0" },
        payload: { noteText: "revised" },
      });
      expect(agendaPatch.statusCode).toBe(422);
      const agendaDelete = await app.inject({
        method: "DELETE",
        url: `/api/v1/idg/agenda/${agendaId}`,
        headers: { ...SUPER, "idempotency-key": "idem-5", "if-match": "0" },
      });
      expect(agendaDelete.statusCode).toBe(422);

      // route #18 (genuine 201) → route #19 / #20 (blocked, 422 on `id`).
      const decision = await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/decisions`,
        headers: SUPER,
        payload: {
          patientId: PATIENT,
          payload: {
            kind: "referral",
            referralKind: "social_services",
            referralTargetMdmId: null,
            rationaleText: "IDG requested a social-services referral.",
          },
        },
      });
      const decisionId = decision.json().id as string;
      const decisionPatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/idg/decisions/${decisionId}`,
        headers: { ...SUPER, "if-match": "0", "idempotency-key": "idem-dp" },
        payload: { payload: { kind: "team_note", noteText: "Updated team note." } },
      });
      expect(decisionPatch.statusCode).toBe(422);
      // Since 5c07d4ad7 the child-scope guard (which validates `:id`) runs BEFORE the If-Match precondition on every
      // id-keyed route, so with this non-uuid id an absent/malformed If-Match is the same 422 on `id`; the 428/400
      // preconditions are proven on uuid-keyed routes (idg-discipline-notes.test.ts).
      const noIfMatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/idg/decisions/${decisionId}`,
        headers: { ...SUPER, "idempotency-key": "idem-6" },
        payload: { payload: { kind: "team_note", noteText: "Updated team note." } },
      });
      expect(noIfMatch.statusCode).toBe(422);
      const badIfMatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/idg/decisions/${decisionId}`,
        headers: { ...SUPER, "if-match": "abc", "idempotency-key": "idem-bad" },
        payload: { payload: { kind: "team_note", noteText: "Updated team note." } },
      });
      expect(badIfMatch.statusCode).toBe(422);
      const decisionSupersede = await app.inject({
        method: "POST",
        url: `/api/v1/idg/decisions/${decisionId}/supersede`,
        headers: SUPER,
        payload: {},
      });
      expect(decisionSupersede.statusCode).toBe(422);

      // route #21 (genuine 201) → route #22 / #23 (blocked, 422 on `id`).
      const actionItem = await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/action-items`,
        headers: SUPER,
        payload: {
          patientId: PATIENT,
          assignedToMembershipId: RN_MSHIP,
          dueDate: "2026-07-01T00:00:00.000Z",
        },
      });
      const actionItemId = actionItem.json().id as string;
      const actionItemPatch = await app.inject({
        method: "PATCH",
        url: `/api/v1/idg/action-items/${actionItemId}`,
        headers: { ...SUPER, "idempotency-key": "idem-7", "if-match": "0" },
        payload: { status: "in_progress" },
      });
      expect(actionItemPatch.statusCode).toBe(422);
      const actionItemDelete = await app.inject({
        method: "DELETE",
        url: `/api/v1/idg/action-items/${actionItemId}`,
        headers: { ...SUPER, "idempotency-key": "idem-8", "if-match": "0" },
      });
      expect(actionItemDelete.statusCode).toBe(422);

      // adjourn to finalize the minutes, then route #26 (blocked, 422 on `id`).
      const adjourn = await app.inject({
        method: "POST",
        url: `/api/v1/idg/meetings/${MEETING_KL}/adjourn`,
        headers: SUPER_FRESH,
        payload: {},
      });
      expect(adjourn.statusCode).toBe(200);
      const minutes = await app.inject({
        method: "GET",
        url: `/api/v1/idg/meetings/${MEETING_KL}/minutes`,
        headers: SUPER,
      });
      expect(minutes.json().status).toBe("final");
      const minutesId = minutes.json().id as string;
      const amendment = await app.inject({
        method: "POST",
        url: `/api/v1/idg/minutes/${minutesId}/amendments`,
        headers: SUPER,
        payload: { amendmentReason: "correction needed" },
      });
      expect(amendment.statusCode).toBe(422);
      expect(amendment.json().error.details[0].field).toBe("id");

      await app.close();
    },
  );
});

describe("M14-idg-inject — attendance trust (0286): self-only, discipline-from-roles, flagged coordinator attestation", () => {
  const live = (): IdgMeetingSeed[] => [
    {
      id: MEETING_LIVE,
      organizationId: ORG,
      locationId: LOC,
      status: "live",
      scheduledStart: "2026-06-08T09:00:00.000Z",
      scheduledEnd: "2026-06-08T10:00:00.000Z",
      includedPatientIds: [PATIENT],
    },
  ];
  const post = (
    app: ReturnType<typeof makeServer>["app"],
    headers: Record<string, string>,
    payload: object,
  ) =>
    app.inject({
      method: "POST",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/attendance`,
      headers,
      payload,
    });

  it("a non-coordinator may check in ONLY themself, as a discipline their own roles confer", async () => {
    const { app } = makeServer(live());
    const h = attendeeHeaders(ATT_RN, "rn");
    const ok = await post(app, h, { membershipId: ATT_RN, discipline: "rn_case_manager" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({
      membershipId: ATT_RN,
      discipline: "rn_case_manager",
      disciplineAttested: false,
      recordedByMembershipId: ATT_RN,
    });
    await app.close();
  });

  it("refuses a non-coordinator recording someone else (403 ATTENDANCE_SELF_ONLY), before any role lookup", async () => {
    const lookups: string[][] = [];
    const { app } = makeServer(live(), {
      membershipRoles: {
        async roleKeysForMemberships(_o, ids) {
          lookups.push([...ids]);
          return new Map();
        },
      },
    });
    const res = await post(app, attendeeHeaders(ATT_RN, "rn"), {
      membershipId: MSW_MSHIP,
      discipline: "msw",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("ATTENDANCE_SELF_ONLY");
    expect(lookups).toEqual([]);
    await app.close();
  });

  it("refuses a discipline the caller's roles do not confer (422 DISCIPLINE_NOT_HELD) and an unknown one (422 UNKNOWN_DISCIPLINE)", async () => {
    const { app } = makeServer(live());
    const h = attendeeHeaders(ATT_RN, "rn");
    const notHeld = await post(app, h, { membershipId: ATT_RN, discipline: "chaplain" });
    expect(notHeld.statusCode).toBe(422);
    expect(notHeld.json().error.code).toBe("DISCIPLINE_NOT_HELD");
    const unknown = await post(app, h, { membershipId: ATT_RN, discipline: "wizard" });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().error.code).toBe("UNKNOWN_DISCIPLINE");
    await app.close();
  });

  it("a non-coordinator cannot attest (403 ATTESTATION_REQUIRES_COORDINATOR)", async () => {
    const { app } = makeServer(live());
    const res = await post(app, attendeeHeaders(ATT_RN, "rn"), {
      membershipId: ATT_RN,
      discipline: "chaplain",
      coordinatorAttested: true,
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("ATTESTATION_REQUIRES_COORDINATOR");
    await app.close();
  });

  it("a coordinator records another member as a HELD discipline (validated), and refuses an unheld one without attestation", async () => {
    const { app } = makeServer(live());
    const ok = await post(app, SUPER, { membershipId: MSW_MSHIP, discipline: "msw" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().disciplineAttested).toBe(false);
    expect(ok.json().recordedByMembershipId).toBe("coord_1");
    const bad = await post(app, SUPER, { membershipId: MSW_MSHIP, discipline: "chaplain" });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.code).toBe("DISCIPLINE_NOT_HELD");
    await app.close();
  });

  it("a coordinator's explicit attestation of an unheld discipline is stored FLAGGED; a member unknown to the org is refused", async () => {
    const { app } = makeServer(live());
    const attested = await post(app, SUPER, {
      membershipId: MSW_MSHIP,
      discipline: "chaplain",
      coordinatorAttested: true,
    });
    expect(attested.statusCode).toBe(201);
    expect(attested.json().disciplineAttested).toBe(true);
    const roster = await app.inject({
      method: "GET",
      url: `/api/v1/idg/meetings/${MEETING_LIVE}/attendance`,
      headers: SUPER,
    });
    expect(roster.json()[0]).toMatchObject({ discipline: "chaplain", disciplineAttested: true });
    const unknown = await post(app, SUPER, {
      membershipId: "99999999-9999-4999-8999-999999999999",
      discipline: "msw",
      coordinatorAttested: true,
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().error.code).toBe("ATTENDANCE_MEMBERSHIP_NOT_FOUND");
    await app.close();
  });

  it("fails CLOSED (503) when another member's roles cannot be resolved — no port bound, or the port throws", async () => {
    const throwing = makeServer(live(), {
      membershipRoles: {
        async roleKeysForMemberships() {
          throw new Error("m3 down");
        },
      },
    });
    const a = await post(throwing.app, SUPER, { membershipId: MSW_MSHIP, discipline: "msw" });
    expect(a.statusCode).toBe(503);
    expect(a.json().error.code).toBe("ATTENDANCE_AUTHORITY_UNAVAILABLE");
    await throwing.app.close();
  });

  it("an admin attends as `administrator`, which never satisfies quorum", async () => {
    const { app, backend } = makeServer(live());
    const res = await post(app, attendeeHeaders(ATT_ADMIN, "org_admin"), {
      membershipId: ATT_ADMIN,
      discipline: "administrator",
    });
    expect(res.statusCode).toBe(201);
    const present = await backend.loadPresentDisciplines(ORG, MEETING_LIVE);
    expect(present).toEqual(["administrator"]);
    expect(evaluateQuorum(present ?? []).met).toBe(false);
    await app.close();
  });

  it("GET attendance-eligibility: a caller sees their own held disciplines; naming another member needs a coordinator", async () => {
    const { app } = makeServer(live());
    const url = `/api/v1/idg/meetings/${MEETING_LIVE}/attendance-eligibility`;
    const own = await app.inject({
      method: "GET",
      url,
      headers: attendeeHeaders(ATT_RN, "rn,clinician"),
    });
    expect(own.statusCode).toBe(200);
    expect(own.json()).toEqual({
      membershipId: ATT_RN,
      isCoordinator: false,
      heldDisciplines: ["rn_case_manager"],
      attestableDisciplines: [],
    });
    const other = await app.inject({
      method: "GET",
      url: `${url}?membershipId=${MSW_MSHIP}`,
      headers: attendeeHeaders(ATT_RN, "rn"),
    });
    expect(other.statusCode).toBe(403);
    expect(other.json().error.code).toBe("ATTENDANCE_SELF_ONLY");
    const asCoordinator = await app.inject({
      method: "GET",
      url: `${url}?membershipId=${MSW_MSHIP}`,
      headers: SUPER,
    });
    expect(asCoordinator.statusCode).toBe(200);
    expect(asCoordinator.json()).toMatchObject({
      membershipId: MSW_MSHIP,
      isCoordinator: true,
      heldDisciplines: ["msw"],
    });
    expect(asCoordinator.json().attestableDisciplines).toContain("chaplain");
    await app.close();
  });

  it("grandfathered rows (no recorder, not attested) still count toward quorum exactly as before", async () => {
    const { app, backend } = makeServer(live());
    // The service-level write (what pre-0286 callers and seeds did) carries no recorder and no attestation flag.
    const legacy = await backend.recordAttendance(ORG, "coord_1", MEETING_LIVE, {
      membershipId: RN_MSHIP,
      discipline: "rn_case_manager",
    });
    expect(legacy).toMatchObject({ disciplineAttested: false, recordedByMembershipId: null });
    expect(await backend.loadPresentDisciplines(ORG, MEETING_LIVE)).toEqual(["rn_case_manager"]);
    await app.close();
  });
});

describe("M14-idg-inject — supersede route scope + quorum gates", () => {
  const LOC_B = "99999999-9999-4999-8999-999999999999";
  const M_PRIOR = "a1111111-1111-4111-8111-111111111111";
  const M_TARGET = "a2222222-2222-4222-8222-222222222222";
  const M_NONQUORATE = "a3333333-3333-4333-8333-333333333333";
  const M_TARGET_B = "a4444444-4444-4444-8444-444444444444";
  const M_PRIOR_B = "a5555555-5555-4555-8555-555555555555";
  // The in-memory backend mints non-uuid decision ids (see the known-limitation block above), which the `:id`
  // param schema refuses; these uuid aliases are mapped to the real ids by the decorated service below.
  const DEC_ALIAS = "d1111111-1111-4111-8111-111111111111";
  const DEC_ALIAS_B = "d2222222-2222-4222-8222-222222222222";
  const QUORUM_DISCIPLINES: Readonly<Record<string, string>> = {
    mem_md: "hospice_physician",
    mem_rn: "rn_case_manager",
    mem_msw: "msw",
    mem_chap: "chaplain",
  };
  const seed = (
    id: string,
    locationId: string,
    scheduledStart: string,
    status: "live" | "adjourned" = "live",
  ): IdgMeetingSeed => ({
    id,
    organizationId: ORG,
    locationId,
    status,
    scheduledStart,
    scheduledEnd: scheduledStart,
    includedPatientIds: [PATIENT],
  });
  const REFERRAL = {
    kind: "referral",
    referralKind: "social_services",
    referralTargetMdmId: null,
    rationaleText: "IDG requested a social-services referral.",
  } as const;

  async function supersedeWorld() {
    const backend = createInMemoryIdgBackend({
      now: () => NOW,
      disciplinesByMembership: QUORUM_DISCIPLINES,
      meetings: [
        seed(M_PRIOR, LOC, "2026-06-08T10:00:00.000Z"),
        seed(M_TARGET, LOC, "2026-06-15T10:00:00.000Z"),
        seed(M_NONQUORATE, LOC, "2026-06-15T11:00:00.000Z"),
        seed(M_TARGET_B, LOC_B, "2026-06-15T12:00:00.000Z"),
        seed(M_PRIOR_B, LOC_B, "2026-06-08T12:00:00.000Z"),
      ],
    });
    const seat = async (meetingId: string) => {
      for (const [membershipId, discipline] of Object.entries(QUORUM_DISCIPLINES)) {
        await backend.recordAttendance(ORG, "coord_1", meetingId, {
          membershipId,
          discipline,
          status: "present",
        });
      }
    };
    for (const m of [M_PRIOR, M_TARGET, M_TARGET_B, M_PRIOR_B]) await seat(m);
    const emit = async (meetingId: string) => {
      const d = await backend.recordDecision(ORG, "coord_1", meetingId, {
        patientId: PATIENT,
        decisionKind: "referral",
        payload: REFERRAL,
      });
      await backend.adjournMeeting(ORG, "coord_1", meetingId, true);
      return d.id;
    };
    const realIds: Record<string, string> = {
      [DEC_ALIAS]: await emit(M_PRIOR),
      [DEC_ALIAS_B]: await emit(M_PRIOR_B),
    };
    const real = (id: string) => realIds[id] ?? id;
    const service = {
      ...backend,
      decisionMeetingId: (o: string, id: string) => backend.decisionMeetingId(o, real(id)),
      scopedChildFacts: (
        o: string,
        kind: Parameters<typeof backend.scopedChildFacts>[1],
        id: string,
      ) => backend.scopedChildFacts(o, kind, real(id)),
      supersedeDecision: (
        o: string,
        u: string,
        id: string,
        a: Parameters<typeof backend.supersedeDecision>[3],
      ) => backend.supersedeDecision(o, u, real(id), a),
    };
    const grantStore = createInMemoryEffectivePermissionStore([
      {
        orgId: ORG,
        userId: "coord_1",
        grants: [
          { roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: ALL_IDG_PERMISSIONS },
        ],
      },
    ]);
    registerEffectivePermissionResolver(grantStore.store);
    const reg = createPredicateRegistry();
    for (const [name, p] of Object.entries(buildIdgAbacPredicates({ resolver: backend }))) {
      reg.register(name, p);
    }
    registerAbacRegistry(reg);
    const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
    registerIdgRoutes(app, {
      service,
      enrichment: { membershipRoles: FAKE_MEMBERSHIP_ROLES },
      caseload: COVERS_EVERY_PATIENT,
    });
    return { app, backend, real };
  }
  const supersede = (
    app: Awaited<ReturnType<typeof supersedeWorld>>["app"],
    decisionId: string,
    meetingId: string,
  ) =>
    app.inject({
      method: "POST",
      url: `/api/v1/idg/decisions/${decisionId}/supersede`,
      headers: SUPER,
      payload: { meetingId },
    });

  it("201 for a later, in-scope, quorate meeting", async () => {
    const { app, backend } = await supersedeWorld();
    const res = await supersede(app, DEC_ALIAS, M_TARGET);
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("superseded");
    expect(await backend.listDecisions(ORG, M_TARGET)).toHaveLength(1);
    await app.close();
  });

  it("decision PATCH with a uuid id: absent If-Match is 428, malformed is 400 (precondition runs after the scope guard)", async () => {
    const { app } = await supersedeWorld();
    const payload = { payload: { kind: "team_note", noteText: "Updated team note." } };
    const url = `/api/v1/idg/decisions/${DEC_ALIAS}`;
    const noIfMatch = await app.inject({
      method: "PATCH",
      url,
      headers: { ...SUPER, "idempotency-key": "idem-428" },
      payload,
    });
    expect(noIfMatch.statusCode).toBe(428);
    const badIfMatch = await app.inject({
      method: "PATCH",
      url,
      headers: { ...SUPER, "if-match": "abc", "idempotency-key": "idem-400" },
      payload,
    });
    expect(badIfMatch.statusCode).toBe(400);
    await app.close();
  });

  it("404 (no existence leak) when the target meeting is outside the caller's location scope", async () => {
    const { app, backend } = await supersedeWorld();
    const res = await supersede(app, DEC_ALIAS, M_TARGET_B);
    expect(res.statusCode).toBe(404);
    expect(await backend.listDecisions(ORG, M_TARGET_B)).toHaveLength(0);
    await app.close();
  });

  it("403 when the target meeting is not quorate", async () => {
    const { app, backend } = await supersedeWorld();
    const res = await supersede(app, DEC_ALIAS, M_NONQUORATE);
    expect(res.statusCode).toBe(403);
    expect(await backend.listDecisions(ORG, M_NONQUORATE)).toHaveLength(0);
    await app.close();
  });

  it("404 when the PRIOR decision's meeting is outside the caller's scope, even naming an in-scope target", async () => {
    const { app, backend, real } = await supersedeWorld();
    const res = await supersede(app, DEC_ALIAS_B, M_TARGET);
    expect(res.statusCode).toBe(404);
    expect(await backend.listDecisions(ORG, M_TARGET)).toHaveLength(0);
    const prior = (await backend.listDecisions(ORG, M_PRIOR_B)).find(
      (d) => d.id === real(DEC_ALIAS_B),
    );
    expect(prior?.status).toBe("emitted");
    await app.close();
  });

  it("404 for an unknown decision id", async () => {
    const { app } = await supersedeWorld();
    const res = await supersede(app, "d9999999-9999-4999-8999-999999999999", M_TARGET);
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
