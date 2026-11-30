// apps/backend/__tests__/break-glass-policy.test.ts — CW-AC-03 follow-up (#1220): the per-user daily cap on break-glass
// invokes and the per-tenant co-sign policy, through the real M1 middleware chain and the REAL Authorization Contract
// (Fastify `inject`, in-memory ports). The durable half (atomic count under concurrency, RLS, the organization write-audit
// trigger) is proved against Postgres in ac-01-break-glass-cosign.live.test.ts.
import {
  createInMemoryEffectivePermissionStore,
  registerEffectivePermissionResolver,
  resetAuthorizationContract,
  resetRbacEngine,
  setAbacEvaluator,
} from "@chartwarden/auth";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { createInMemoryAuditExecutor } from "../src/modules/02-identity/index";
import {
  BreakGlassCapReachedError,
  type BreakGlassPatientExists,
  breakGlassPatientExistsOver,
  createFixedPermissionResolver,
  createInMemoryAuditorSessionMinter,
  createInMemoryBreakGlassPolicyStore,
  createInMemoryBreakGlassStore,
  createInMemoryComplianceNotifier,
  createInMemoryEngagementStore,
  createInMemoryMembershipRoleStore,
  createInMemoryRoleStore,
  readBreakGlassPolicy,
  registerAuthorizationRoutes,
  registerBreakGlassContract,
} from "../src/modules/03-authorization/index";

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  request.context.roles = [];
}

const PERMISSION_SEED = [
  { organizationId: "org_a", userId: "rn_1", permissions: ["breakglass.invoke"] },
  { organizationId: "org_a", userId: "rn_2", permissions: ["breakglass.invoke"] },
  { organizationId: "org_b", userId: "rn_b", permissions: ["breakglass.invoke"] },
  {
    organizationId: "org_a",
    userId: "co_1",
    permissions: ["breakglass.read", "breakglass.cosign"],
  },
  // Reads the policy (the compliance view) but may not change it.
  { organizationId: "org_a", userId: "viewer_1", permissions: ["breakglass.read"] },
  {
    organizationId: "org_a",
    userId: "admin_1",
    permissions: ["breakglass_policy.manage", "breakglass.read"],
  },
  {
    organizationId: "org_b",
    userId: "admin_b",
    permissions: ["breakglass_policy.manage", "breakglass.read"],
  },
];

const as = (user: string, org: string) => ({ "x-test-user": user, "x-test-org": org });
const RN_1 = as("rn_1", "org_a");
const RN_2 = as("rn_2", "org_a");
const RN_B = as("rn_b", "org_b");
const CO_1 = as("co_1", "org_a");
const VIEWER = as("viewer_1", "org_a");
const ADMIN = as("admin_1", "org_a");
const ADMIN_B = as("admin_b", "org_b");

const PATIENT = "11111111-1111-4111-8111-111111111111";
const REASON = "covering nurse, chest pain emergency";
const DEFAULT_CAP = 5;

/** Whether the session is step-up fresh: the test's stand-in for M3's `step_up_recent` predicate. */
let stepUpFresh = true;

function makeServer(
  opts: {
    policy?: boolean;
    initial?: Record<string, object>;
    /** The patient-existence port; default: every patient exists (these suites are about the cap and the policy). */
    patientExists?: BreakGlassPatientExists;
  } = {},
) {
  const breakGlass = createInMemoryBreakGlassStore();
  const auditSink = createInMemoryAuditExecutor();
  const perms = createFixedPermissionResolver(PERMISSION_SEED);
  const grants = createInMemoryEffectivePermissionStore(
    PERMISSION_SEED.map((s) => ({
      orgId: s.organizationId,
      userId: s.userId,
      grants: [{ roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: s.permissions }],
    })),
  );
  registerEffectivePermissionResolver(grants.store);
  registerBreakGlassContract({ store: breakGlass.store, audit: auditSink.executor });
  setAbacEvaluator((predicate) => predicate === "step_up_recent" && stepUpFresh);

  const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  const policyStore = createInMemoryBreakGlassPolicyStore(opts.initial ?? {});
  registerAuthorizationRoutes(app, {
    roles: createInMemoryRoleStore().store,
    membershipRoles: createInMemoryMembershipRoleStore().store,
    breakGlass: breakGlass.store,
    engagements: createInMemoryEngagementStore().store,
    auditorSessions: createInMemoryAuditorSessionMinter().minter,
    notifier: createInMemoryComplianceNotifier().notifier,
    effectivePermissions: perms.resolver,
    audit: auditSink.executor,
    // The co-sign read follows the policy store, exactly as production wires it.
    cosignPolicy: async (organizationId) => (await policyStore.get(organizationId)).cosignRequired,
    patientExists: opts.patientExists ?? (async () => true),
    ...(opts.policy === false ? {} : { policy: policyStore }),
  });
  return { app, breakGlass, auditSink };
}

const invoke = (app: FastifyInstance, headers: Record<string, string>) =>
  app.inject({
    method: "POST",
    url: "/api/v1/breakglass",
    headers,
    payload: { reason: REASON, targetPatientId: PATIENT },
  });

const putPolicy = (app: FastifyInstance, payload: Record<string, unknown>, headers = ADMIN) =>
  app.inject({ method: "PUT", url: "/api/v1/breakglass/policy", headers, payload });

beforeEach(() => {
  stepUpFresh = true;
  resetAuthorizationContract();
  resetRbacEngine();
});
afterEach(() => {
  vi.useRealTimers();
  resetAuthorizationContract();
  resetRbacEngine();
});

describe("CW-AC-03 per-user daily cap on break-glass invokes", () => {
  it("refuses the invoke past the tenant's cap in the standard error envelope", async () => {
    const { app, breakGlass } = makeServer({ initial: { org_a: { dailyInvokeCap: 2 } } });
    expect((await invoke(app, RN_1)).statusCode).toBe(201);
    expect((await invoke(app, RN_1)).statusCode).toBe(201);

    const refused = await invoke(app, RN_1);
    expect(refused.statusCode).toBe(429);
    const { error } = refused.json();
    expect(error.code).toBe("BREAKGLASS_DAILY_CAP_REACHED");
    expect(error.message).toContain("2 of 2");
    expect(typeof error.correlationId).toBe("string");
    // The refused invoke opened nothing.
    expect(breakGlass.all()).toHaveLength(2);
    await app.close();
  });

  it("writes one critical cap_reached row with counts only: no patient, no reason", async () => {
    const { app, auditSink } = makeServer({ initial: { org_a: { dailyInvokeCap: 1 } } });
    await invoke(app, RN_1);
    await invoke(app, RN_1);

    const rows = auditSink.rows.filter((r) => r.eventType === "m3.breakglass.cap_reached");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      severity: "critical",
      outcome: "denied",
      actorUserId: "rn_1",
      organizationId: "org_a",
      context: { cap: 1, used: 1, windowHours: 24 },
    });
    const serialized = JSON.stringify(rows[0]);
    expect(serialized).not.toContain(PATIENT);
    expect(serialized).not.toContain("chest pain");
    await app.close();
  });

  it("does not touch another user, or another tenant", async () => {
    const { app } = makeServer({ initial: { org_a: { dailyInvokeCap: 1 } } });
    expect((await invoke(app, RN_1)).statusCode).toBe(201);
    expect((await invoke(app, RN_1)).statusCode).toBe(429);
    // A colleague in the same tenant has their own allowance; the other tenant runs on its own policy (the default).
    expect((await invoke(app, RN_2)).statusCode).toBe(201);
    expect((await invoke(app, RN_B)).statusCode).toBe(201);
    await app.close();
  });

  it("a revoked grant does not hand the quota back", async () => {
    const { app } = makeServer({ initial: { org_a: { dailyInvokeCap: 1 } } });
    const first = await invoke(app, RN_1);
    const revoke = await app.inject({
      method: "POST",
      url: `/api/v1/breakglass/${first.json().breakGlassId}/revoke`,
      headers: CO_1,
    });
    expect(revoke.statusCode).toBe(200);
    expect((await invoke(app, RN_1)).statusCode).toBe(429);
    await app.close();
  });

  it("applies the registered default (5) when the tenant set none", async () => {
    const { app } = makeServer();
    for (let i = 0; i < DEFAULT_CAP; i += 1) {
      expect((await invoke(app, RN_1)).statusCode).toBe(201);
    }
    expect((await invoke(app, RN_1)).statusCode).toBe(429);
    await app.close();
  });

  it("a wiring with no policy store still enforces the default cap, and has no policy routes", async () => {
    const { app } = makeServer({ policy: false });
    for (let i = 0; i < DEFAULT_CAP; i += 1) {
      expect((await invoke(app, RN_1)).statusCode).toBe(201);
    }
    expect((await invoke(app, RN_1)).statusCode).toBe(429);
    const policy = await app.inject({
      method: "GET",
      url: "/api/v1/breakglass/policy",
      headers: ADMIN,
    });
    expect(policy.statusCode).toBe(404);
    await app.close();
  });

  it("counts a rolling 24 hours: a grant older than that no longer counts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T08:00:00Z"));
    const { store } = createInMemoryBreakGlassStore();
    const open = () =>
      store.invoke({
        organizationId: "org_a",
        actorUserId: "rn_1",
        targetPatientId: PATIENT,
        reason: REASON,
        cosignRequired: false,
        ttlSeconds: 4 * 3600,
        dailyInvokeCap: 1,
      });
    await open();

    vi.setSystemTime(new Date("2026-11-28T07:59:00Z")); // 23h59m later: still in the window
    expect(() => open()).toThrow(BreakGlassCapReachedError);
    vi.setSystemTime(new Date("2026-11-28T08:00:01Z")); // just past 24h
    await expect(Promise.resolve(open())).resolves.toMatchObject({ status: "active" });
  });
});

describe("CW-AC-03 per-tenant co-sign requirement", () => {
  it("is off for a tenant that never set it: the glass opens active", async () => {
    const { app } = makeServer();
    const policy = await app.inject({
      method: "GET",
      url: "/api/v1/breakglass/policy",
      headers: VIEWER,
    });
    expect(policy.json()).toEqual({ cosignRequired: false, dailyInvokeCap: DEFAULT_CAP });
    expect((await invoke(app, RN_1)).json().status).toBe("active");
    await app.close();
  });

  it("when required, the invoke opens nothing until a DIFFERENT person co-signs", async () => {
    const { app, breakGlass } = makeServer({ initial: { org_a: { cosignRequired: true } } });
    const invoked = await invoke(app, RN_1);
    expect(invoked.statusCode).toBe(201);
    expect(invoked.json().status).toBe("cosign_pending");
    // No access: the §2.2 branch finds no grant for this actor and patient.
    expect(await breakGlass.store.findActiveGrant("org_a", "rn_1", PATIENT, Date.now())).toBeNull();

    const cosigned = await app.inject({
      method: "POST",
      url: `/api/v1/breakglass/${invoked.json().breakGlassId}/cosign`,
      headers: CO_1,
    });
    expect(cosigned.json().status).toBe("active");
    expect(
      await breakGlass.store.findActiveGrant("org_a", "rn_1", PATIENT, Date.now()),
    ).not.toBeNull();
    await app.close();
  });

  it("a tenant that turns it on through the policy route gets the stricter invoke", async () => {
    const { app } = makeServer();
    expect((await invoke(app, RN_1)).json().status).toBe("active");
    expect((await putPolicy(app, { cosignRequired: true })).statusCode).toBe(200);
    // The cap and the co-sign requirement are separate controls: turning one on leaves the other at its default.
    expect((await invoke(app, RN_2)).json().status).toBe("cosign_pending");
    await app.close();
  });
});

describe("CW-AC-03 policy change is gated and audited", () => {
  it("needs breakglass_policy.manage: a reader is refused, and sees the policy read-only", async () => {
    const { app } = makeServer();
    expect((await putPolicy(app, { dailyInvokeCap: 50 }, VIEWER)).statusCode).toBe(403);
    expect((await putPolicy(app, { dailyInvokeCap: 50 }, RN_1)).statusCode).toBe(403);
    const read = await app.inject({
      method: "GET",
      url: "/api/v1/breakglass/policy",
      headers: VIEWER,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().dailyInvokeCap).toBe(DEFAULT_CAP);
    // The clinician who invokes cannot even read the policy.
    expect(
      (await app.inject({ method: "GET", url: "/api/v1/breakglass/policy", headers: RN_1 }))
        .statusCode,
    ).toBe(403);
    await app.close();
  });

  it("needs a fresh step-up: the permission alone changes nothing", async () => {
    const { app, auditSink } = makeServer();
    stepUpFresh = false;
    const refused = await putPolicy(app, { dailyInvokeCap: 50 });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe("STEP_UP_REQUIRED");
    expect(auditSink.rows.some((r) => r.eventType === "m3.breakglass.policy_changed")).toBe(false);

    stepUpFresh = true;
    const read = await app.inject({
      method: "GET",
      url: "/api/v1/breakglass/policy",
      headers: ADMIN,
    });
    expect(read.json().dailyInvokeCap).toBe(DEFAULT_CAP);
    await app.close();
  });

  it("answers the new policy and audits the old and the new value", async () => {
    const { app, auditSink } = makeServer();
    const res = await putPolicy(app, { cosignRequired: true, dailyInvokeCap: 3 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cosignRequired: true, dailyInvokeCap: 3 });

    const row = auditSink.rows.find((r) => r.eventType === "m3.breakglass.policy_changed");
    expect(row).toMatchObject({
      severity: "warn",
      outcome: "success",
      actorUserId: "admin_1",
      organizationId: "org_a",
      before: { cosignRequired: false, dailyInvokeCap: DEFAULT_CAP },
      after: { cosignRequired: true, dailyInvokeCap: 3 },
    });
    await app.close();
  });

  it("a partial change keeps the other value, and a changed cap takes effect on the next invoke", async () => {
    const { app } = makeServer({ initial: { org_a: { cosignRequired: true } } });
    const res = await putPolicy(app, { dailyInvokeCap: 1 });
    expect(res.json()).toEqual({ cosignRequired: true, dailyInvokeCap: 1 });
    expect((await invoke(app, RN_1)).statusCode).toBe(201);
    expect((await invoke(app, RN_1)).statusCode).toBe(429);
    await app.close();
  });

  it.each([
    ["a cap of 0 (the cap can never be switched off)", { dailyInvokeCap: 0 }],
    ["a cap over the ceiling", { dailyInvokeCap: 101 }],
    ["a non-integer cap", { dailyInvokeCap: 2.5 }],
    ["an empty body", {}],
    ["an unknown field", { cosignRequired: true, anything: 1 }],
  ])("rejects %s with 422 and writes no audit row", async (_label, payload) => {
    const { app, auditSink } = makeServer();
    const res = await putPolicy(app, payload);
    expect(res.statusCode).toBe(422);
    expect(auditSink.rows.some((r) => r.eventType === "m3.breakglass.policy_changed")).toBe(false);
    await app.close();
  });

  it("is per tenant: one tenant's change does not move another's", async () => {
    const { app } = makeServer();
    await putPolicy(app, { cosignRequired: true, dailyInvokeCap: 2 });
    const other = await app.inject({
      method: "GET",
      url: "/api/v1/breakglass/policy",
      headers: ADMIN_B,
    });
    expect(other.json()).toEqual({ cosignRequired: false, dailyInvokeCap: DEFAULT_CAP });
    await app.close();
  });
});

describe("CW-AC-03 the invoke must name a live patient of the organization (#1220)", () => {
  const LIVE = { merged: false, destroyed: false };
  const ABSENT = "99999999-9999-4999-8999-999999999999";
  const ERASED = "77777777-7777-4777-8777-777777777777";
  const HEX_PATIENT = "abcdefab-cdef-4abc-8abc-abcdefabcdef";

  /** A stand-in for M5's id-only `existenceById`: org-scoped, id compared case-insensitively like Postgres, nothing else. */
  function fakeExistenceReader(rows: Record<string, { merged: boolean; destroyed: boolean }>) {
    const calls: Array<{ organizationId: string; id: string }> = [];
    const reader = {
      existenceById: async (input: { organizationId: string; id: string }) => {
        calls.push(input);
        return rows[`${input.organizationId}:${input.id.toLowerCase()}`] ?? null;
      },
    };
    return { calls, reader, patientExists: breakGlassPatientExistsOver(() => reader) };
  }

  const invokeFor = (app: FastifyInstance, headers: Record<string, string>, id: string) =>
    app.inject({
      method: "POST",
      url: "/api/v1/breakglass",
      headers,
      payload: { reason: REASON, targetPatientId: id },
    });

  /** The response with the per-request correlation id blanked: two refusals that differ only in it are the same refusal. */
  const shape = (res: { json(): unknown }): string =>
    JSON.stringify(res.json()).replace(/"correlationId":"[^"]*"/, '"correlationId":"<id>"');

  it("refuses an id that is no patient: one 404, nothing opened, and one reason-only audit row", async () => {
    const { patientExists } = fakeExistenceReader({});
    const { app, breakGlass, auditSink } = makeServer({ patientExists });
    const res = await invokeFor(app, RN_1, ABSENT);

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
    expect(res.json().error.message).toBe("patient not found"); // the id the caller typed is not echoed
    expect(breakGlass.all()).toHaveLength(0);
    expect(auditSink.rows.some((r) => r.eventType === "m3.breakglass.invoked")).toBe(false);
    const refused = auditSink.rows.filter((r) => r.eventType === "m3.breakglass.invoke_refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({
      severity: "warn",
      outcome: "denied",
      actorUserId: "rn_1",
      organizationId: "org_a",
      context: { reason: "patient_not_found" },
    });
    expect(JSON.stringify(refused[0])).not.toContain(ABSENT);
    await app.close();
  });

  it("answers an absent id, another tenant's patient and an erased patient identically", async () => {
    const { patientExists } = fakeExistenceReader({
      [`org_b:${PATIENT}`]: LIVE, // a real patient, of ANOTHER tenant
      [`org_a:${ERASED}`]: { merged: false, destroyed: true }, // the eraser's tombstone
    });
    const { app, auditSink } = makeServer({ patientExists });
    const absent = await invokeFor(app, RN_1, ABSENT);
    const otherTenant = await invokeFor(app, RN_1, PATIENT);
    const erased = await invokeFor(app, RN_1, ERASED);

    for (const res of [absent, otherTenant, erased]) expect(res.statusCode).toBe(404);
    expect(shape(otherTenant)).toBe(shape(absent));
    expect(shape(erased)).toBe(shape(absent));
    // The trail cannot tell them apart either: the same reason, and no id.
    const rows = auditSink.rows.filter((r) => r.eventType === "m3.breakglass.invoke_refused");
    expect(rows.map((r) => JSON.stringify(r.context))).toEqual(
      Array(3).fill('{"reason":"patient_not_found"}'),
    );
    await app.close();
  });

  it("costs no quota: a refused invoke does not count toward the daily cap", async () => {
    const { patientExists } = fakeExistenceReader({ [`org_a:${PATIENT}`]: LIVE });
    const { app } = makeServer({ patientExists, initial: { org_a: { dailyInvokeCap: 1 } } });
    expect((await invokeFor(app, RN_1, ABSENT)).statusCode).toBe(404);
    expect((await invokeFor(app, RN_1, ABSENT)).statusCode).toBe(404);
    expect((await invokeFor(app, RN_1, PATIENT)).statusCode).toBe(201); // the one real invoke still has its slot
    expect((await invokeFor(app, RN_1, PATIENT)).statusCode).toBe(429);
    await app.close();
  });

  it("a merged-away id still opens (its survivor is the live chart), as for every other consumer of the read", async () => {
    const { patientExists } = fakeExistenceReader({
      [`org_a:${PATIENT}`]: { merged: true, destroyed: false },
    });
    const { app } = makeServer({ patientExists });
    expect((await invokeFor(app, RN_1, PATIENT)).statusCode).toBe(201);
    await app.close();
  });

  it("asks the seam with the organization from the request context and the id as typed (the seam compares uuids case-insensitively)", async () => {
    const { calls, patientExists } = fakeExistenceReader({ [`org_a:${HEX_PATIENT}`]: LIVE });
    const { app } = makeServer({ patientExists });
    const upper = HEX_PATIENT.toUpperCase();
    expect((await invokeFor(app, RN_1, upper)).statusCode).toBe(201);
    expect(calls).toEqual([{ organizationId: "org_a", id: upper }]);
    await app.close();
  });

  it("a seam failure is a 500, never 'exists': nothing is opened", async () => {
    const down = breakGlassPatientExistsOver(() => ({
      existenceById: async () => {
        throw new Error("PatientReader is not bound");
      },
    }));
    const { app, breakGlass } = makeServer({ patientExists: down });
    expect((await invokeFor(app, RN_1, PATIENT)).statusCode).toBe(500);
    expect(breakGlass.all()).toHaveLength(0);
    await app.close();
  });

  it("breakGlassPatientExistsOver: absent and erased are not patients, live and merged-away are", async () => {
    const answer = (found: { merged: boolean; destroyed: boolean } | null) =>
      breakGlassPatientExistsOver(() => ({ existenceById: async () => found }))("org_a", PATIENT);
    expect(await answer(null)).toBe(false);
    expect(await answer({ merged: false, destroyed: true })).toBe(false);
    expect(await answer({ merged: true, destroyed: true })).toBe(false);
    expect(await answer(LIVE)).toBe(true);
    expect(await answer({ merged: true, destroyed: false })).toBe(true);
  });
});

describe("readBreakGlassPolicy", () => {
  it("reads the registered defaults for an absent or empty settings object", () => {
    expect(readBreakGlassPolicy(null)).toEqual({ cosignRequired: false, dailyInvokeCap: 5 });
    expect(readBreakGlassPolicy({})).toEqual({ cosignRequired: false, dailyInvokeCap: 5 });
  });

  it("reads a malformed stored value as that key's registered default: a bad cap is 5 (never 'no cap'), a bad co-sign is off", () => {
    expect(
      readBreakGlassPolicy({ breakglass_daily_invoke_cap: 0, breakglass_cosign_required: "yes" }),
    ).toEqual({ cosignRequired: false, dailyInvokeCap: 5 });
    expect(readBreakGlassPolicy({ breakglass_daily_invoke_cap: 500 }).dailyInvokeCap).toBe(5);
  });

  it("reads a valid stored policy", () => {
    expect(
      readBreakGlassPolicy({ breakglass_daily_invoke_cap: 12, breakglass_cosign_required: true }),
    ).toEqual({ cosignRequired: true, dailyInvokeCap: 12 });
  });
});
