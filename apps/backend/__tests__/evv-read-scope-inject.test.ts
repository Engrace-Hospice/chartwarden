// apps/backend/__tests__/evv-read-scope-inject.test.ts — the M18 EVV event reads (`evv.read`, declared
// `caseload_or_scope`) are narrowed to the caller: an org-wide scope role or a team-wide visit reader sees every
// event; anyone else sees the events of patients on their caseload (plus the one patient a pinned session names)
// and the events they posted themselves. A row outside that reads as absent (404), exactly like a row that does
// not exist. The list honours its date-range / GPS-quality filters and is bounded.
import {
  createInMemoryEffectivePermissionStore,
  createPredicateRegistry,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { __resetSeamsForTest } from "../src/bootstrap/seams/registry";
import { systemCapture } from "../src/modules/18-evv/capture-guards";
import { EvvRouteService, registerEvvRoutes } from "../src/modules/18-evv/index";

const ORG = "org_a";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "11111111-1111-4111-8111-111111111112";
const P3 = "11111111-1111-4111-8111-111111111113";
const V1 = "22222222-2222-4222-8222-222222222221"; // P1, assigned rn_1
const V2 = "22222222-2222-4222-8222-222222222222"; // P2, assigned rn_2
const V3 = "22222222-2222-4222-8222-222222222223"; // P3, assigned rn_3
const MISSING_VISIT = "22222222-2222-4222-8222-2222222222ff";
const MISSING_EVENT = "eeeeeeee-eeee-4eee-8eee-0000000000ff";
const T1 = "2026-06-08T12:00:00.000Z";
const T2 = "2026-06-08T13:00:00.000Z";
const T3 = "2026-06-08T14:00:00.000Z";

const userIdOf = (membership: string) => `user-of-${membership}`;

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  // The user id and the membership id differ in production; keep them different here so a mix-up between
  // the caseload lookup (user id) and the own-events rule (membership id) cannot pass.
  request.context.userId = userIdOf(user);
  request.context.attributes.membershipId = user;
  request.context.organizationId = ORG;
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
  const pinned = request.headers["x-test-session-patient"];
  if (typeof pinned === "string" && pinned.length > 0)
    request.context.attributes.sessionPatientId = pinned;
}

const as = (user: string, roles = "rn_field", pinnedPatient?: string) => ({
  "x-test-user": user,
  "x-test-roles": roles,
  ...(pinnedPatient ? { "x-test-session-patient": pinnedPatient } : {}),
});
const RN_1 = as("rn_1"); // posts for V1; caseload [P3]
const RN_NO_CASELOAD = as("rn_4"); // posts nothing
const RN_2 = as("rn_2");
const COMPLIANCE = as("co_1", "compliance_officer");
const TEAM_READER = as("sched_1", "scheduler");

const grant = (membership: string, permissionKeys: string[]) => ({
  orgId: ORG,
  userId: userIdOf(membership),
  grants: [{ roleKey: "seed", enabled: true, expiresAt: null, permissionKeys }],
});

let eventIds: Record<string, string>;
let app: FastifyInstance;
let backend: EvvRouteService;

/** uuid-shaped ids, so the minted event ids round-trip through the `:eventId` param schema. */
function withUuidIds(service: EvvRouteService): EvvRouteService {
  let n = 0;
  (service as unknown as { nextEventId: () => string }).nextEventId = () =>
    `eeeeeeee-eeee-4eee-8eee-${(++n).toString().padStart(12, "0")}`;
  return service;
}

const capture = (visitId: string, by: string, capturedAt: string, accuracyM = 10) =>
  backend.recordCapture(
    ORG,
    by,
    "check_in",
    { visitId, coords: { lat: 40, lng: -75 }, accuracyM, capturedAt },
    systemCapture("test seed"),
  );

type CaseloadLookup = (q: { organizationId: string; userId: string }) => Promise<readonly string[]>;

async function boot(caseloadPatientIds?: CaseloadLookup) {
  backend = withUuidIds(
    new EvvRouteService({
      visits: [
        { visitId: V1, patientId: P1, assignedMembershipId: "rn_1" },
        { visitId: V2, patientId: P2, assignedMembershipId: "rn_2" },
        { visitId: V3, patientId: P3, assignedMembershipId: "rn_3" },
      ].map((v) => ({
        organizationId: ORG,
        ...v,
        scheduledStartedAt: T1,
        scheduledEndedAt: T3,
      })),
    }),
  );
  eventIds = {
    V1: (await capture(V1, "rn_1", T1)).eventId,
    V2: (await capture(V2, "rn_2", T2, 40)).eventId,
    V3: (await capture(V3, "rn_3", T3)).eventId,
  };
  registerEffectivePermissionResolver(
    createInMemoryEffectivePermissionStore([
      grant("rn_1", ["evv.read"]),
      grant("rn_2", ["evv.read"]),
      grant("rn_4", ["evv.read"]),
      grant("co_1", ["evv.read"]),
      grant("sched_1", ["evv.read", "visit.read_team"]),
    ]).store,
  );
  registerAbacRegistry(createPredicateRegistry());
  app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  registerEvvRoutes(app, {
    service: backend,
    assertMayStartVisit: async () => undefined,
    ...(caseloadPatientIds ? { caseloadPatientIds } : {}),
  });
}

const rn1Caseload: CaseloadLookup = async (q) => (q.userId === userIdOf("rn_1") ? [P3] : []);
const failingCaseload: CaseloadLookup = async () => {
  throw new Error("caseload seam unavailable");
};

const listIds = async (headers: Record<string, string>, query = "") => {
  const res = await app.inject({ method: "GET", url: `/api/v1/evv/events${query}`, headers });
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: string }[]).map((e) => e.id);
};
const eventStatus = async (headers: Record<string, string>, id: string | undefined) =>
  (await app.inject({ method: "GET", url: `/api/v1/evv/events/${id}`, headers })).statusCode;
const bracketStatus = async (headers: Record<string, string>, visitId: string) =>
  (await app.inject({ method: "GET", url: `/api/v1/evv/visits/${visitId}/bracket`, headers }))
    .statusCode;

beforeEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
  __resetSeamsForTest();
});
afterEach(async () => {
  await app.close();
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
  __resetSeamsForTest();
});

describe("EVV event list is narrowed to the caller", () => {
  it("returns the caller's own events and their caseload's, and nothing else", async () => {
    await boot(rn1Caseload);
    expect((await listIds(RN_1)).sort()).toEqual([eventIds.V1, eventIds.V3].sort());
  });

  it("returns only the caller's own events when the caseload cannot be resolved", async () => {
    await boot(failingCaseload);
    expect(await listIds(RN_2)).toEqual([eventIds.V2]);
    expect(await listIds(RN_NO_CASELOAD)).toEqual([]);
  });

  it("returns nothing for a caller with no caseload and no events", async () => {
    await boot(async () => []);
    expect(await listIds(RN_NO_CASELOAD)).toEqual([]);
  });

  it("adds the one patient a pinned session names", async () => {
    await boot(async () => []);
    expect(await listIds(as("rn_4", "rn_field", P2))).toEqual([eventIds.V2]);
  });

  it("does not let a patient filter widen the scope", async () => {
    await boot(rn1Caseload);
    expect(await listIds(RN_1, `?patient=${P2}`)).toEqual([]);
    expect(await listIds(RN_1, `?patient=${P3}`)).toEqual([eventIds.V3]);
  });

  it("returns every event to an org-wide scope role and to a team-wide visit reader", async () => {
    await boot(failingCaseload);
    const all = [eventIds.V1, eventIds.V2, eventIds.V3].sort();
    expect((await listIds(COMPLIANCE)).sort()).toEqual(all);
    expect((await listIds(TEAM_READER)).sort()).toEqual(all);
  });

  it("fails closed to the caller's own events when the caseload seam is unregistered", async () => {
    await boot();
    expect(await listIds(RN_2)).toEqual([eventIds.V2]);
  });
});

describe("EVV event detail and visit bracket are narrowed to the caller", () => {
  it("serves an event the caller posted or whose patient is on their caseload", async () => {
    await boot(rn1Caseload);
    expect(await eventStatus(RN_1, eventIds.V1)).toBe(200);
    expect(await eventStatus(RN_1, eventIds.V3)).toBe(200);
  });

  it("answers an out-of-scope event exactly like one that does not exist", async () => {
    await boot(rn1Caseload);
    const hidden = await app.inject({
      method: "GET",
      url: `/api/v1/evv/events/${eventIds.V2}`,
      headers: RN_1,
    });
    const absent = await app.inject({
      method: "GET",
      url: `/api/v1/evv/events/${MISSING_EVENT}`,
      headers: RN_1,
    });
    expect(hidden.statusCode).toBe(404);
    expect(absent.statusCode).toBe(404);
    expect(hidden.json().error?.code ?? hidden.json().code).toBe(
      absent.json().error?.code ?? absent.json().code,
    );
  });

  it("serves any event to an org-wide scope role and to a team-wide visit reader", async () => {
    await boot(failingCaseload);
    for (const id of [eventIds.V1, eventIds.V2, eventIds.V3]) {
      expect(await eventStatus(COMPLIANCE, id)).toBe(200);
      expect(await eventStatus(TEAM_READER, id)).toBe(200);
    }
  });

  it("serves the bracket of an assigned visit and of a caseload patient's visit only", async () => {
    await boot(rn1Caseload);
    expect(await bracketStatus(RN_1, V1)).toBe(200);
    expect(await bracketStatus(RN_1, V3)).toBe(200);
    expect(await bracketStatus(RN_1, V2)).toBe(404);
    expect(await bracketStatus(RN_1, MISSING_VISIT)).toBe(404);
  });

  it("serves every bracket to an org-wide scope role and to a team-wide visit reader", async () => {
    await boot(failingCaseload);
    for (const visit of [V1, V2, V3]) {
      expect(await bracketStatus(COMPLIANCE, visit)).toBe(200);
      expect(await bracketStatus(TEAM_READER, visit)).toBe(200);
    }
  });
});

describe("EVV event list filters and bound", () => {
  it("honours the from / to date range", async () => {
    await boot(failingCaseload);
    const from = await listIds(COMPLIANCE, `?from=${encodeURIComponent(T2)}`);
    expect(from.sort()).toEqual([eventIds.V2, eventIds.V3].sort());
    const to = await listIds(COMPLIANCE, `?to=${encodeURIComponent(T2)}`);
    expect(to.sort()).toEqual([eventIds.V1, eventIds.V2].sort());
  });

  it("honours the gpsQuality filter", async () => {
    await boot(failingCaseload);
    expect(await listIds(COMPLIANCE, "?gpsQuality=acceptable")).toEqual([eventIds.V2]);
    expect(await listIds(COMPLIANCE, "?gpsQuality=nonsense")).toEqual([]);
  });

  it("returns the newest events first and never more than the list bound", async () => {
    await boot(failingCaseload);
    const base = Date.parse(T3);
    for (let i = 1; i <= 505; i += 1) {
      await capture(V1, "rn_1", new Date(base + i * 1000).toISOString());
    }
    const res = await app.inject({ method: "GET", url: "/api/v1/evv/events", headers: COMPLIANCE });
    const rows = res.json() as { capturedAt: string }[];
    expect(rows).toHaveLength(500);
    expect(rows[0]?.capturedAt).toBe(new Date(base + 505 * 1000).toISOString());
    expect(rows.at(-1)?.capturedAt).toBe(new Date(base + 6 * 1000).toISOString());
  });
});
