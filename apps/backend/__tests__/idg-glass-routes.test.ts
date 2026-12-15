/**
 * CW-AC-03 stage 8 — the IDG meeting routes under a break-glass grant, through real HTTP injection.
 *
 * The REAL IDG routes, the REAL `requireAbac` break-glass branch and the REAL break-glass contract run over the in-memory
 * IDG backend; only the glass store is a fake (it models the actor, organization, one patient and expiry). This is the
 * handler-level proof that each opened route returns only the glassed patient's rows: the pure filters are in
 * idg-caseload-scope.test.ts, the guard in break-glass-stage-scope.test.ts, and the same proof against Postgres is
 * s11-adversarial-stages.live.test.ts.
 */
import {
  createInMemoryEffectivePermissionStore,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { __resetSeamsForTest } from "../src/bootstrap/seams/registry";
import type { BreakGlassStore } from "../src/modules/03-authorization/authz-ports";
import { registerBreakGlassContract } from "../src/modules/03-authorization/contract";
import { registerIdgAbacPredicates } from "../src/modules/14-idg/abac-predicates";
import { createInMemoryIdgBackend, registerIdgRoutes } from "../src/modules/14-idg/index";

const ORG = "org_a";
const ACTOR = "user_rn";
const NOW_MS = Date.parse("2026-11-27T12:00:00.000Z");
const MEETING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_MEETING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LOC = "22222222-2222-4222-8222-222222222222";
const GLASSED = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const GLASS_ID = "99999999-9999-4999-8999-999999999999";
const COORDINATOR = "44444444-4444-4444-8444-444444444444";

/** The actor works at no location the meeting is at and holds no caseload row: only a glass can open it. */
function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  request.context.attributes.membershipId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  request.context.roles = ["rn_case_manager"];
  request.context.locationIds = [];
}
const headers = (user = ACTOR, org = ORG) => ({ "x-test-user": user, "x-test-org": org });

interface AuditRow {
  eventType: string;
  resourceId?: string;
  severity: string;
}

function fakeAuditDb() {
  const rows: AuditRow[] = [];
  const tx = {
    execute: async () => undefined,
    insert: () => ({ values: async (row: AuditRow) => void rows.push(row) }),
  };
  return { rows, db: { transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) } };
}

/** What the durable store enforces per request: the actor, the organization, the ONE patient and the expiry. */
const glassStore = (expiresAtMs: number | null): BreakGlassStore =>
  ({
    findActiveGrant: async (org: string, actor: string, patientId: string | null, nowMs: number) =>
      expiresAtMs !== null &&
      org === ORG &&
      actor === ACTOR &&
      patientId === GLASSED &&
      nowMs < expiresAtMs
        ? { eventId: GLASS_ID }
        : null,
  }) as unknown as BreakGlassStore;

async function makeServer(glassExpiresAtMs: number | null) {
  const backend = createInMemoryIdgBackend({
    now: () => "2026-11-27T12:00:00.000Z",
    meetings: [
      {
        id: MEETING,
        organizationId: ORG,
        locationId: LOC,
        status: "live",
        scheduledStart: "2026-11-27T11:00:00.000Z",
        scheduledEnd: "2026-11-27T13:00:00.000Z",
        includedPatientIds: [GLASSED, OTHER],
      },
      {
        id: OTHER_MEETING,
        organizationId: ORG,
        locationId: LOC,
        status: "live",
        scheduledStart: "2026-11-27T11:00:00.000Z",
        scheduledEnd: "2026-11-27T13:00:00.000Z",
        includedPatientIds: [OTHER],
      },
    ],
  });
  const agenda = (patientId: string | null) =>
    backend.addAgendaItem(ORG, COORDINATOR, MEETING, { kind: "other", patientId } as never);
  const glassedItem = await agenda(GLASSED);
  const otherItem = await agenda(OTHER);
  const meetingItem = await agenda(null);

  registerEffectivePermissionResolver(
    createInMemoryEffectivePermissionStore([
      {
        orgId: ORG,
        userId: ACTOR,
        grants: [{ roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: ["idg.read"] }],
      },
    ]).store,
  );
  registerAbacRegistry();
  registerIdgAbacPredicates({ resolver: backend });
  const audit = fakeAuditDb();
  registerBreakGlassContract({
    store: glassStore(glassExpiresAtMs),
    db: audit.db as never,
    now: () => NOW_MS,
  });

  const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  registerIdgRoutes(app, { service: backend, caseload: async () => [] });
  return {
    app,
    audit,
    glassedItem: glassedItem.id,
    otherItem: otherItem.id,
    meetingItem: meetingItem.id,
  };
}

beforeEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
  __resetSeamsForTest();
});
afterEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
  __resetSeamsForTest();
});

const LIVE = NOW_MS + 60 * 60_000;
const url = (suffix: string, patientId?: string, meeting = MEETING) =>
  `/api/v1/idg/meetings/${meeting}${suffix}${patientId ? `?patientId=${patientId}` : ""}`;

describe("IDG meeting routes under a glass over one patient (CW-AC-03 stage 8)", () => {
  it("opens the meeting, agenda, packet list and decisions, each narrowed to the glassed patient", async () => {
    const { app, audit, glassedItem, otherItem, meetingItem } = await makeServer(LIVE);

    const meeting = await app.inject({ method: "GET", url: url("", GLASSED), headers: headers() });
    expect(meeting.statusCode, meeting.body).toBe(200);
    expect(meeting.json()).toMatchObject({ id: MEETING });

    const agenda = await app.inject({
      method: "GET",
      url: url("/agenda", GLASSED),
      headers: headers(),
    });
    expect(agenda.statusCode, agenda.body).toBe(200);
    expect((agenda.json() as { id: string }[]).map((i) => i.id)).toEqual([glassedItem]);

    const packets = await app.inject({
      method: "GET",
      url: url("/packets", GLASSED),
      headers: headers(),
    });
    expect(packets.statusCode, packets.body).toBe(200);
    expect((packets.json() as { patientId: string }[]).map((p) => p.patientId)).toEqual([GLASSED]);

    const decisions = await app.inject({
      method: "GET",
      url: url("/decisions", GLASSED),
      headers: headers(),
    });
    expect(decisions.statusCode, decisions.body).toBe(200);

    for (const res of [meeting, agenda, packets, decisions]) {
      expect(res.body).not.toContain(OTHER);
      expect(res.body).not.toContain(otherItem);
      expect(res.body).not.toContain(meetingItem);
    }
    // one critical access row per opened read, each naming the glassed patient
    expect(audit.rows).toHaveLength(4);
    expect(audit.rows.every((r) => r.severity === "critical" && r.resourceId === GLASSED)).toBe(
      true,
    );
    await app.close();
  });

  it("refuses without a glass, after expiry, with no patient named and with another patient named", async () => {
    for (const expiresAt of [null, NOW_MS - 1]) {
      const { app, audit } = await makeServer(expiresAt);
      const res = await app.inject({
        method: "GET",
        url: url("/agenda", GLASSED),
        headers: headers(),
      });
      expect(res.statusCode, res.body).toBe(403);
      expect(audit.rows).toHaveLength(0);
      await app.close();
      resetAuthorizationContract();
      resetAbacRegistry();
    }
    const { app, audit } = await makeServer(LIVE);
    for (const patient of [undefined, OTHER, "not-a-uuid"]) {
      const res = await app.inject({
        method: "GET",
        url: url("/agenda", patient),
        headers: headers(),
      });
      expect(res.statusCode, `${patient} ${res.body}`).toBe(403);
    }
    // a meeting the glassed patient is not on
    const elsewhere = await app.inject({
      method: "GET",
      url: url("/agenda", GLASSED, OTHER_MEETING),
      headers: headers(),
    });
    expect(elsewhere.statusCode, elsewhere.body).toBe(403);
    expect(audit.rows).toHaveLength(0);
    await app.close();
  });

  it("keeps minutes, the roster, chart promotions, recert windows and every write shut", async () => {
    const { app, audit } = await makeServer(LIVE);
    for (const suffix of ["/minutes", "/attendance", "/chart-promotions", "/recert-windows"]) {
      const res = await app.inject({
        method: "GET",
        url: url(suffix, GLASSED),
        headers: headers(),
      });
      expect(res.statusCode, `${suffix} ${res.body}`).toBe(403);
    }
    const write = await app.inject({
      method: "POST",
      url: url("/cancel", GLASSED),
      headers: { ...headers(), "idempotency-key": "k-1" },
      payload: { reason: "synthetic cancel reason" },
    });
    expect([401, 403, 404]).toContain(write.statusCode);
    expect(audit.rows).toHaveLength(0);
    await app.close();
  });

  it("shows another tenant's clinician nothing", async () => {
    const { app, audit } = await makeServer(LIVE);
    const res = await app.inject({
      method: "GET",
      url: url("/agenda", GLASSED),
      headers: headers(ACTOR, "org_b"),
    });
    expect([403, 404]).toContain(res.statusCode);
    expect(res.body).not.toContain(GLASSED);
    expect(audit.rows).toHaveLength(0);
    await app.close();
  });
});
