// apps/backend/__tests__/encounter-routes.test.ts — M8-T09 route-inventory + §4.5 RBAC gating + §4.6
// `cosigner_role_match` ABAC + §7.7 optimistic-concurrency smoke tests (M8 spec §4.1, §4.2, §4.5, §4.6).
//
// Exercises M8's routes through the FULL M1 middleware chain via Fastify `inject`, no live infra:
// buildServer() mounts the host, registerEncounterRoutes() mounts the §4.1 inventory over the in-memory
// encounter backend. The REAL Authorization Contract gates every route on the §4.5 keys; a header-auth
// shim populates request.context. The §4.6 predicate M8 owns is registered into the shared ABAC registry
// over the slice's resolver. Covers: RBAC gating (2xx with key, 403 without), cross-tenant 404, the
// finalize→sign happy path, the §7.7 If-Match version race (409 STALE_VERSION), and the cosigner
// predicate (RN ∧ not-self-author).
import {
  M3_INTRINSIC_PREDICATES,
  createInMemoryEffectivePermissionStore,
  createInMemorySessionContextStore,
  createPredicateRegistry,
  createSessionContextResolver,
  isStepUpRecent,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import { STEP_UP_POLICY } from "@chartwarden/types";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { __resetSeamsForTest, getSeam, registerSeam } from "../src/bootstrap/seams/registry";
import {
  buildEncounterAbacPredicates,
  createInMemoryEncounterBackend,
  registerEncounterRoutes,
} from "../src/modules/08-encounters/index";
import type { FallIncidentReader } from "../src/modules/08-encounters/routes/fall-link";
import { requiredSectionSelections } from "./_hearthnote-fixtures";

/**
 * GAP-014: a FRESH `createPredicateRegistry()` per server/test — reusing the shared module-level
 * `abacRegistry` singleton (the old `resetAbacRegistry(); registerAbacRegistry(); registerEncounterAbacPredicates(...)`
 * pattern) would silently pin every test after the first to whatever backend the FIRST test's
 * registration closed over (`registerPredicateIdempotent`'s same-source-string reboot check can't
 * tell two DIFFERENT in-memory backends apart — see the GAP-011 memory note). Since this file's
 * sign/cosign-sign routes also gate on M3's `step_up_recent` (normally registered by
 * `registerAuthorizationAbacPredicates()` into that SAME shared singleton, which a fresh registry
 * bypasses), the fresh registry's seed reimplements `step_up_recent` inline over the same
 * `SessionContextResolver` seam + `isStepUpRecent` decision the real M3 predicate uses — not a
 * second, divergent copy of the DECISION, just a second registration site for the same pure check.
 */
function stepUpRecentPredicate(context: {
  organizationId: string;
  attributes: Record<string, unknown>;
}) {
  const sessionId =
    typeof context.attributes.sessionId === "string" ? context.attributes.sessionId : null;
  if (!sessionId || !context.organizationId) return Promise.resolve(false);
  return getSeam("SessionContextResolver")
    .resolveStepUpState({ orgId: context.organizationId }, sessionId)
    .then((state) => isStepUpRecent(state, STEP_UP_POLICY, Date.now()));
}

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
  // The sign/cosign-sign routes' requireStepUp(...) gate + signingActorOf() both read these — reusing
  // the test user id as both the membership id and the M2 session id keeps it consistent with the
  // in-memory backend's `authoredByUserId` seed data (self-cosign checks key off the same identifier).
  // GAP-029: a test may give the actor a membership id DISTINCT from the user id (the real-world shape).
  const membership = request.headers["x-test-membership"];
  request.context.attributes.membershipId =
    typeof membership === "string" && membership.length > 0 ? membership : user;
  request.context.attributes.sessionId = user;
  // The authenticate hook stamps the principal kind; the `/internal/...` seams are system-only (#678).
  const kind = request.headers["x-test-actor-kind"];
  request.context.attributes.actorKind = typeof kind === "string" ? kind : "user";
  // #680 — a service principal carries no membership.
  if (request.headers["x-test-no-membership"] === "1") {
    request.context.attributes.membershipId = undefined;
  }
}

const ORG = "org_a";
const ORG_B = "org_b";
const PATIENT = "11111111-1111-4111-8111-111111111111";
const ADMISSION = "33333333-3333-4333-8333-333333333333";
// F-064 — M7 care-plan element refs (logical uuids; the table carries no cross-module FK).
const PROBLEM = "44444444-4444-4444-8444-444444444444";
const GOAL = "55555555-5555-4555-8555-555555555555";
const INTERVENTION = "66666666-6666-4666-8666-666666666666";
// pre-seeded cosign_pending encounters (uuid-shaped slice ids).
const ENC_BY_LPN = "a0000000-0000-4000-8000-000000000001";
const ENC_BY_RN = "a0000000-0000-4000-8000-000000000002";
const ENC_B = "b0000000-0000-4000-8000-000000000003";

const ALL_AUTHOR = [
  "encounter.read",
  "encounter.author",
  "encounter.finalize",
  "encounter.sign",
  "encounter.cosign",
  "encounter.addendum_author",
  "vitals.author",
  "mileage.author",
];

const PERMISSION_SEED = [
  { userId: "rn_1", permissions: ALL_AUTHOR },
  { userId: "rn_2", permissions: ALL_AUTHOR },
  { userId: "user_of_rn_1", permissions: ALL_AUTHOR },
  { userId: "sup_1", permissions: ALL_AUTHOR },
  { userId: "lpn_cos", permissions: ["encounter.read", "encounter.cosign"] },
  { userId: "viewer_1", permissions: ["encounter.read"] },
  { userId: "svc_m22", permissions: ["encounter.read_internal"] },
  // GAP-014 — the three override routes (D13: step-up; §6: caseload scope on release + late-entry).
  {
    userId: "ovr_1",
    permissions: [
      "encounter.read",
      "encounter.late_entry_override",
      "encounter.administrative_override",
      "encounter.cosign_supervisor_release",
    ],
  },
];

function makeServer(
  options: {
    isInCaseload?: (q: {
      organizationId: string;
      userId: string;
      patientId: string;
    }) => Promise<boolean>;
    /** GAP-182 — the caller's caseload for the org-wide list narrowing (default: PATIENT). */
    caseload?: readonly string[];
    /** GAP-182 — the caseload seam rejects (the list must fail CLOSED). */
    caseloadFails?: boolean;
    /** WF09 — the patient's recorded falls (M30's incident register in production). */
    falls?: FallIncidentReader;
  } = {},
) {
  const backend = createInMemoryEncounterBackend({
    ...(options.falls === undefined ? {} : { falls: options.falls }),
    encounters: [
      {
        id: ENC_BY_LPN,
        organizationId: ORG,
        patientId: PATIENT,
        discipline: "lpn",
        status: "cosign_pending",
        authoredByUserId: "lpn_1",
        cosignature: "routed",
      },
      {
        id: ENC_BY_RN,
        organizationId: ORG,
        patientId: PATIENT,
        discipline: "lpn",
        status: "cosign_pending",
        authoredByUserId: "rn_1",
        cosignature: "routed",
      },
      {
        id: ENC_B,
        organizationId: ORG_B,
        patientId: PATIENT,
        status: "draft",
        authoredByUserId: "rn_1",
      },
    ],
  });

  const grantStore = createInMemoryEffectivePermissionStore(
    PERMISSION_SEED.flatMap((s) =>
      [ORG, ORG_B].map((org) => ({
        orgId: org,
        userId: s.userId,
        grants: [
          { roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: s.permissions },
        ],
      })),
    ),
  );
  registerEffectivePermissionResolver(grantStore.store);
  resetAbacRegistry();
  const registry = createPredicateRegistry({
    ...M3_INTRINSIC_PREDICATES,
    step_up_recent: stepUpRecentPredicate,
  });
  const predicates = buildEncounterAbacPredicates({
    resolver: backend.resolver,
    isInCaseload: options.isInCaseload ?? (async () => true),
  });
  for (const [name, fn] of Object.entries(predicates)) registry.register(name, fn);
  registerAbacRegistry(registry);
  // Every seeded actor starts with a FRESH step-up (real M3 step_up_recent decision, real M2 seam) —
  // the sign/cosign-sign routes' requireStepUp(...) gate needs this to reach the route handler at
  // all. `put` lets an individual test push a STALE session for one actor to exercise the deny path
  // for real.
  __resetSeamsForTest();
  const sessions = createInMemorySessionContextStore(
    PERMISSION_SEED.map((s) => ({
      sessionId: s.userId,
      userId: s.userId,
      membershipId: s.userId,
      organizationId: ORG,
      roles: [],
      providerEntityIds: [],
      locationIds: [],
      lastStepUpAt: new Date(),
      lastStepUpFactor: "webauthn" as const,
      sessionClass: "staff",
      portalAccountId: null,
      sessionPatientId: null,
    })),
  );
  registerSeam("SessionContextResolver", createSessionContextResolver(sessions.store));

  const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  registerEncounterRoutes(app, {
    service: backend.service,
    caseloadPatientIds: async () => {
      if (options.caseloadFails) throw new Error("caseload seam unavailable");
      return options.caseload ?? [PATIENT];
    },
  });
  return { app, backend, sessions };
}

const RN = { "x-test-user": "rn_1", "x-test-org": ORG, "x-test-roles": "rn" };
const RN2 = { "x-test-user": "rn_2", "x-test-org": ORG, "x-test-roles": "rn" };
const SUPERVISOR = {
  "x-test-user": "sup_1",
  "x-test-org": ORG,
  "x-test-roles": "clinical_supervisor",
};
const VIEWER = { "x-test-user": "viewer_1", "x-test-org": ORG, "x-test-roles": "auditor" };
const LPN_COSIGNER = { "x-test-user": "lpn_cos", "x-test-org": ORG, "x-test-roles": "lpn" };
/** The system principal the M22 render seam (route 31) is called as. */
const INTERNAL = {
  "x-test-user": "svc_m22",
  "x-test-org": ORG,
  "x-test-roles": "system",
  "x-test-actor-kind": "system",
  "x-test-no-membership": "1",
};

beforeEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
});
afterEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
});

describe("M8-T09 — encounter routes (§4.1, §4.5 RBAC gating)", () => {
  it("POST /encounters creates a draft for an authorized author (201)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("draft");
    expect(res.json().id).toMatch(/^e0000000-/);
  });

  it("422 on an illegal (encounter_type × discipline) pair at draft creation (§2.7)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "face_to_face", // md|np only
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INVALID_ENCOUNTER_DISCIPLINE_PAIR");
  });

  it("a therapist role authors a pt_visit as `pt` (201); an RN cannot author as `pt` (403) and `pt` cannot file an RN visit type (422)", async () => {
    const { app } = makeServer();
    const PT = { ...RN, "x-test-roles": "pt" };
    const create = (headers: Record<string, string>, encounterType: string, discipline: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/encounters",
        headers,
        payload: {
          patientId: PATIENT,
          admissionId: ADMISSION,
          encounterType,
          discipline,
          serviceDate: "2026-06-20",
        },
      });

    const ok = await create(PT, "pt_visit", "pt");
    expect(ok.statusCode).toBe(201);
    expect(ok.json().status).toBe("draft");

    expect((await create(RN, "pt_visit", "pt")).statusCode).toBe(403);

    const illegal = await create(PT, "routine_visit", "pt");
    expect(illegal.statusCode).toBe(422);
    expect(illegal.json().error.code).toBe("INVALID_ENCOUNTER_DISCIPLINE_PAIR");
  });

  it("403 when the caller lacks encounter.author", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: VIEWER,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it("GET reads are visible to a read-only viewer (200)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${ENC_BY_LPN}`,
      headers: VIEWER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(ENC_BY_LPN);
  });

  it("a cross-tenant encounter is a non-leaking 404", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${ENC_B}`,
      headers: RN,
    });
    expect(res.statusCode).toBe(404);
  });

  it("GAP-014: a clinician outside the patient's caseload is denied (404) reading the encounter", async () => {
    const { app } = makeServer({ isInCaseload: async () => false });
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${ENC_BY_LPN}`,
      headers: RN,
    });
    expect(res.statusCode).toBe(404);
  });

  it("GAP-014: a clinician outside the patient's caseload is denied (404) creating an encounter", async () => {
    const { app } = makeServer({ isInCaseload: async () => false });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    expect(res.statusCode).toBe(404);
  });

  it("GAP-014: caseload membership restores access (200) for the same clinician", async () => {
    const { app } = makeServer({ isInCaseload: async () => true });
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${ENC_BY_LPN}`,
      headers: RN,
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("M8-T09 — finalize → sign happy path (§2.3)", () => {
  it("an RN routine_visit draft finalizes then signs", async () => {
    const { app } = makeServer();
    const draft = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    const id = draft.json().id as string;

    // The §2.6 Layer-3 gate (#121) refuses a note with nothing in it, so the happy path documents one
    // first — which is what this test always claimed to be exercising. Before the gate was real it
    // finalized and signed an encounter carrying zero selections, and passed.
    const documented = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: requiredSectionSelections("routine_visit", "rn"),
    });
    expect(documented.statusCode).toBe(200);

    const finalize = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: {},
    });
    expect(finalize.statusCode).toBe(200);
    expect(finalize.json().status).toBe("finalized");

    const sign = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true },
    });
    expect(sign.statusCode).toBe(200);
    expect(sign.json().status).toBe("signed");
  });

  it("the finalize and the sign are handed the SESSION's roles and membership for the visit-note draft, never anything from the body (ADR-0114)", async () => {
    const { app, backend } = makeServer();
    const finalizeSpy = vi.spyOn(backend.service, "finalize");
    const signSpy = vi.spyOn(backend.service, "sign");
    const draft = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    const id = draft.json().id as string;
    await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: requiredSectionSelections("routine_visit", "rn"),
    });
    const finalize = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: {},
    });
    expect(finalize.statusCode).toBe(200);
    expect(finalizeSpy.mock.calls[0]?.[3]).toMatchObject({
      viewer: { roles: ["rn"], membershipId: "rn_1" },
    });
    const sign = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true },
    });
    expect(sign.statusCode).toBe(200);
    expect(signSpy.mock.calls[0]?.[2]).toMatchObject({ membershipId: "rn_1", roles: ["rn"] });
  });

  it("403 (requireStepUp) when the caller's session step-up is stale", async () => {
    const { app, sessions } = makeServer();
    const draft = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    const id = draft.json().id as string;
    await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: requiredSectionSelections("routine_visit", "rn"),
    });
    const finalized = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: {},
    });
    // Asserted so the 403 below can only be the step-up gate: an undocumented draft never reaches
    // `finalized`, and a sign attempt on a still-`draft` row would 403 at the preHandler for a
    // different reason entirely.
    expect(finalized.statusCode).toBe(200);
    // Push rn_1's session past the 300s step-up floor (PARAM-004/CoP-418.104(c) follow-up — freshness
    // is now a real server-side check via requireStepUp, not a client-supplied timestamp; a stale
    // step-up denies at the ABAC gate (403) rather than reaching the old service-layer 412 domain check.
    sessions.put({
      sessionId: "rn_1",
      userId: "rn_1",
      membershipId: "rn_1",
      organizationId: ORG,
      roles: [],
      providerEntityIds: [],
      locationIds: [],
      lastStepUpAt: new Date(Date.now() - 10 * 60 * 1000),
      lastStepUpFactor: "webauthn",
      sessionClass: "staff",
      portalAccountId: null,
      sessionPatientId: null,
    });

    const sign = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true },
    });
    expect(sign.statusCode).toBe(403);
  });
});

describe("GAP-014 — override routes compose D13 step-up and caseload scope", () => {
  const OVERRIDER = {
    "x-test-user": "ovr_1",
    "x-test-org": ORG,
    "x-test-roles": "clinical_director",
  };
  const STALE = {
    sessionId: "ovr_1",
    userId: "ovr_1",
    membershipId: "ovr_1",
    organizationId: ORG,
    roles: [],
    providerEntityIds: [],
    locationIds: [],
    lastStepUpAt: new Date(Date.now() - 10 * 60 * 1000),
    lastStepUpFactor: "webauthn" as const,
    sessionClass: "staff",
    portalAccountId: null,
    sessionPatientId: null,
  };
  const AT = new Date().toISOString();
  const ROUTES = [
    ["late-entry-override", { reason: "x".repeat(45), stepUpAuthAt: AT }],
    ["administrative-override", { reason: "x".repeat(105), stepUpAuthAt: AT }],
    ["cosignature/supervisor-release", { reason: "x".repeat(45), stepUpAuthAt: AT }],
  ] as const;

  for (const [route, payload] of ROUTES) {
    it(`${route}: a stale step-up is refused with STEP_UP_REQUIRED`, async () => {
      const { app, sessions } = makeServer();
      sessions.put(STALE);
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/encounters/${ENC_BY_LPN}/${route}`,
        headers: OVERRIDER,
        payload,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("STEP_UP_REQUIRED");
    });

    it(`${route}: a fresh step-up passes the step-up gate`, async () => {
      const { app } = makeServer();
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/encounters/${ENC_BY_LPN}/${route}`,
        headers: OVERRIDER,
        payload,
      });
      expect(res.json()?.error?.code).not.toBe("STEP_UP_REQUIRED");
      expect(res.statusCode).not.toBe(404);
    });
  }

  for (const [route, payload] of ROUTES.filter(([r]) => r !== "administrative-override")) {
    it(`${route}: an out-of-caseload overrider gets a 404`, async () => {
      const { app } = makeServer({ isInCaseload: async () => false });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/encounters/${ENC_BY_LPN}/${route}`,
        headers: OVERRIDER,
        payload,
      });
      expect(res.statusCode).toBe(404);
    });
  }
});

describe("M8-T09 — §7.7 optimistic concurrency on selections PATCH", () => {
  it("428 without If-Match; 409 STALE_VERSION on a stale version", async () => {
    const { app } = makeServer();
    const draft = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    const id = draft.json().id as string;

    // `{ sections: [] }` is the empty tree. It used to be `{ selections: {} }` against a schema that
    // validated nothing and a handler that read nothing (#114).
    const noMatch = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
      payload: { sections: [] },
    });
    expect(noMatch.statusCode).toBe(428);

    const ok = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: { sections: [] },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().version).toBe(1);

    const stale = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: { sections: [] },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("STALE_VERSION");
  });
});

// #114 — the two selections PATCHes published a required body, parsed none of it, bumped the version and
// returned 200. The clinician's note was accepted and dropped; nothing had ever written a
// `hearthnote_selection` row, and no read existed through which the loss could be seen.
describe("M8 §2.6 — the HearthNote selection tree round-trips (#114)", () => {
  const TREE = {
    sections: [
      {
        sectionId: "assessment",
        entries: [{ code: "nv.cv.stable" }, { code: "nv.cv.edema", params: { edema_grade: "2+" } }],
      },
      { sectionId: "plan", entries: [], freeText: "Family to call if pain escalates overnight." },
    ],
  };

  async function draft(app: Awaited<ReturnType<typeof makeServer>>["app"]): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    return res.json().id as string;
  }

  it("writes the tree and reads it back through a caller-facing route", async () => {
    const { app } = makeServer();
    const id = await draft(app);

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: TREE,
    });
    expect(patched.statusCode).toBe(200);
    // The response is the assembled note, not an empty string — the entry's `${edema_grade}` param and
    // the verbatim free text are both in it.
    expect(patched.json().layer1Preview).toContain("cardiovascularly stable");
    expect(patched.json().layer1Preview).toContain("2+ dependent edema");
    expect(patched.json().layer1Preview).toContain("Family to call if pain escalates overnight.");

    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().templateKey).toBe("routine_visit:rn");
    expect(read.json().sections).toEqual(TREE.sections);
    expect(read.json().layer1Preview).toBe(patched.json().layer1Preview);
  });

  it("WF09: the note carries the vitals recorded on the visit, on read and on write", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const record = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: `/api/v1/encounters/${id}/vitals`,
        headers: RN,
        payload,
      });
    const preview = async (): Promise<string> =>
      (
        await app.inject({ method: "GET", url: `/api/v1/encounters/${id}/selections`, headers: RN })
      ).json().layer1Preview as string;

    expect(await preview()).toBe("");
    const first = await record({
      bpSystolic: 128,
      bpDiastolic: 88,
      heartRate: 78,
      temperature: "97.8",
      temperatureUnit: "f",
    });
    expect(first.statusCode).toBeLessThan(300);
    expect(await preview()).toBe(
      "Vital Signs Review\nVital signs: blood pressure 128/88 mmHg, heart rate 78 bpm, temperature 97.8 °F.",
    );

    // A later capture replaces only what it measured; the rest of the earlier set still stands.
    await record({ heartRate: 90 });
    expect(await preview()).toContain(
      "blood pressure 128/88 mmHg, heart rate 90 bpm, temperature 97.8 °F.",
    );

    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    const patched = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": String(read.json().version) },
      payload: TREE,
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().layer1Preview).toContain("Vital signs: blood pressure 128/88 mmHg");
    expect(patched.json().layer1Preview).toContain("2+ dependent edema");
  });

  it("the template route serves the MENU the tree is built from — sections AND their vocabulary (F-063)", async () => {
    // The composer's blocker, and the reason the authoring surface did not exist: `PATCH .../selections`
    // carries `sectionId`/`code` as free strings and rejects an unknown one (the two cases below), so a
    // client needs to know which sections this encounter's template has and which codes each accepts.
    // `resolveTemplate` + `entriesFor` had existed since M8-T05 and were on nobody's wire.
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/template`,
      headers: RN,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().templateKey).toBe("routine_visit:rn");
    const sections = res.json().sections as {
      sectionId: string;
      required: boolean;
      entries: { code: string; slots: string[] }[];
    }[];
    // The menu must agree with what the write path accepts, in BOTH directions — that is the whole
    // point of serving it rather than shipping the corpus to the browser.
    expect(sections.map((x) => x.sectionId)).toContain("assessment");
    const assessment = sections.find((x) => x.sectionId === "assessment");
    expect(assessment?.required).toBe(true);
    const codes = assessment?.entries.map((e) => e.code) ?? [];
    expect(codes).toContain("nv.cv.stable");
    expect(codes).toContain("nv.cv.edema");
    // `slots` is what the client must send as `params`: the phrase's placeholders minus the two the
    // assembly context fills. `nv.cv.edema` interpolates `${edema_grade}`, which the round-trip above
    // sends and the assembled narrative renders as "2+ dependent edema".
    expect(assessment?.entries.find((e) => e.code === "nv.cv.edema")?.slots).toEqual([
      "edema_grade",
    ]);
    expect(assessment?.entries.find((e) => e.code === "nv.cv.stable")?.slots).toEqual([]);
  });

  // ── WF09 step 1 — slot values and contradictory statements are refused by the SERVER ───────────────
  //
  // The composer accepted "oxygen at 79 L/min via nasal cannula", "requires 14 assistance with transfers"
  // and "pain well controlled" beside "pain limiting function": the phrase interpolates any string. The
  // rule lives on the write path so a client other than the composer cannot store them either.
  const patchTree = (
    app: Awaited<ReturnType<typeof makeServer>>["app"],
    id: string,
    sections: unknown[],
  ) =>
    app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: { sections },
    });

  it("refuses an oxygen flow no nasal cannula delivers, naming the section to fix", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await patchTree(app, id, [
      { sectionId: "assessment", entries: [{ code: "nv.resp.dyspnea", params: { o2_lpm: 79 } }] },
    ]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INVALID_SELECTION");
    expect(res.json().error.details).toEqual([
      expect.objectContaining({ field: "assessment", code: "SLOT_INVALID" }),
    ]);
    // Nothing was stored: the read-back still has the empty tree the draft started with.
    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(read.json().sections).toEqual([]);
  });

  it("refuses 'pain controlled' and 'pain limiting function' in the same note", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await patchTree(app, id, [
      {
        sectionId: "symptom_management",
        entries: [
          { code: "nv.sym.pain_controlled", params: { pain_score: 5 } },
          { code: "nv.sym.pain_uncontrolled", params: { pain_score: 6 } },
        ],
      },
    ]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details).toEqual([
      expect.objectContaining({ field: "symptom_management", code: "EXCLUSIVE_CONFLICT" }),
    ]);
  });

  it("refuses a param that is not one of the statement's own slots: a context-slot key cannot replace the patient or the date, and the note never carries it", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    for (const params of [
      { pain_score: 4, patient: "Jane Roe, who is ordered off hospice," },
      { pain_score: 4, serviceDate: "1999-01-01" },
      { pain_score: 4, o2_lpm: 2 }, // another statement's slot
    ]) {
      const res = await patchTree(app, id, [
        { sectionId: "symptom_management", entries: [{ code: "nv.sym.pain_controlled", params }] },
      ]);
      expect(res.statusCode, JSON.stringify(params)).toBe(422);
      expect(res.json().error.code).toBe("INVALID_SELECTION");
      expect(res.json().error.details).toEqual([
        expect.objectContaining({ field: "symptom_management", code: "SLOT_UNKNOWN" }),
      ]);
    }
    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(JSON.stringify(read.json())).not.toContain("Jane Roe");
  });

  it("lets a draft save a half-filled statement, but finalize refuses it", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const base = requiredSectionSelections("routine_visit", "rn").sections;
    const sections = base.map((s) =>
      s.sectionId === "assessment"
        ? { ...s, entries: [{ code: "nv.cv.edema", params: { edema_grade: "" } }] }
        : s,
    );
    expect((await patchTree(app, id, sections)).statusCode).toBe(200);

    const finalize = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: {},
    });
    expect(finalize.statusCode).toBe(422);
    expect(finalize.json().error.code).toBe("INVALID_SELECTION");
    expect(finalize.json().error.details).toEqual([
      expect.objectContaining({ field: "assessment", code: "SLOT_INCOMPLETE" }),
    ]);
  });

  it("serves no statements for the sections that are prose — Reason for Visit is not a body-system list", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/template`,
      headers: RN,
    });
    const sections = res.json().sections as {
      sectionId: string;
      entries: { code: string; category: string; exclusiveGroup: string | null }[];
    }[];
    for (const prose of ["vitals_review", "plan"]) {
      expect(sections.find((s) => s.sectionId === prose)?.entries, prose).toEqual([]);
    }
    // The clinical sections still carry theirs.
    expect(sections.find((s) => s.sectionId === "assessment")?.entries.length).toBeGreaterThan(0);

    // WF09 step 2 — Reason for Visit is a choice of visit reasons, never a body-system finding.
    const reasons = sections.find((s) => s.sectionId === "chief_concern")?.entries ?? [];
    expect(reasons.length).toBeGreaterThanOrEqual(8);
    expect(reasons.every((e) => e.category === "visit_reason")).toBe(true);
    expect(reasons.every((e) => e.exclusiveGroup === "visit-reason")).toBe(true);
    expect(reasons.map((e) => e.code)).toContain("nv.reason.fall_followup");
  });

  it("WF09: a chosen reason is the note's Reason for Visit, and a second one is refused", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const save = (reasonCodes: string[], version: string) =>
      app.inject({
        method: "PATCH",
        url: `/api/v1/encounters/${id}/selections`,
        headers: { ...RN, "if-match": version },
        payload: {
          sections: [
            { sectionId: "chief_concern", entries: reasonCodes.map((code) => ({ code })) },
          ],
        },
      });

    const ok = await save(["nv.reason.fall_followup"], "0");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().layer1Preview).toBe(
      "Reason for Visit\nThis visit is a follow-up after a recent fall.",
    );

    const two = await save(["nv.reason.routine", "nv.reason.pain"], "1");
    expect(two.statusCode).toBe(422);
    expect(two.json().error.code).toBe("INVALID_SELECTION");
  });

  it("WF09: the reasons a visit offers are readable before the encounter exists, per discipline", async () => {
    const { app } = makeServer();
    const reasonsFor = async (encounterType: string, discipline: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/encounters/visit-reasons?encounterType=${encounterType}&discipline=${discipline}`,
        headers: { ...RN, "x-test-roles": discipline },
      });
      expect(res.statusCode).toBe(200);
      return (res.json().reasons as { code: string; label: string }[]).map((r) => r.code);
    };
    expect(await reasonsFor("routine_visit", "rn")).toContain("nv.reason.fall_followup");
    expect(await reasonsFor("chaplain_visit", "chaplain")).toContain("nv.reason.ritual");
    expect(await reasonsFor("chaplain_visit", "chaplain")).not.toContain("nv.reason.wound");
    expect(await reasonsFor("pt_visit", "pt")).toContain("nv.reason.therapy_evaluation");
    // Not a visit's own reason: nothing to choose.
    expect(await reasonsFor("bereavement_contact", "msw")).toEqual([]);
  });

  it("WF09: a visit started on site with a reason has it saved on the draft, and the note reads it", async () => {
    const { app } = makeServer();
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
        reasonCode: "nv.reason.pain",
      },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json().version).toBe(1);

    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(read.json().layer1Preview).toContain(
      "Reason for Visit\nThis visit is for pain assessment and management.",
    );
  });

  it("WF09: a reason this visit is not offered is refused, and leaves no draft behind", async () => {
    const { app } = makeServer();
    const before = await app.inject({ method: "GET", url: "/api/v1/encounters", headers: RN });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
        reasonCode: "nv.reason.ritual",
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INVALID_SELECTION");
    const after = await app.inject({ method: "GET", url: "/api/v1/encounters", headers: RN });
    expect(after.json()).toEqual(before.json());
  });

  it("WF09: the reason is saved IN the create, never in a second write that could fail and leave a draft behind", async () => {
    const { app, backend } = makeServer();
    const createDraft = vi.spyOn(backend.service, "createDraft");
    const updateSelections = vi.spyOn(backend.service, "updateSelections");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
        reasonCode: "nv.reason.pain",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(createDraft.mock.calls[0]?.[2]).toMatchObject({
      initialSections: [{ entries: [{ code: "nv.reason.pain" }] }],
    });
    expect(updateSelections).not.toHaveBeenCalled();
  });

  it("WF09: a create whose initial selections cannot be saved creates nothing (atomic), so a retry cannot make a second draft", async () => {
    const { app, backend } = makeServer();
    const before = await app.inject({ method: "GET", url: "/api/v1/encounters", headers: RN });
    // Two reasons that contradict each other: the draft-save rule refuses them, and the create goes with them.
    await expect(
      backend.service.createDraft(ORG, "rn_1", {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20" as never,
        initialSections: [
          {
            sectionId: "chief_concern",
            entries: [{ code: "nv.reason.routine" }, { code: "nv.reason.pain" }],
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "INVALID_SELECTION" });
    const after = await app.inject({ method: "GET", url: "/api/v1/encounters", headers: RN });
    expect(after.json()).toEqual(before.json());
  });

  it("the template route publishes each slot's constraint and each statement's exclusive group", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/template`,
      headers: RN,
    });
    const entries = (
      res.json().sections as {
        entries: {
          code: string;
          slotSpecs: Record<string, { kind: string }>;
          exclusiveGroup: string | null;
        }[];
      }[]
    ).flatMap((s) => s.entries);
    const pain = entries.find((e) => e.code === "nv.sym.pain_controlled");
    expect(pain?.exclusiveGroup).toBe("pain-status");
    expect(pain?.slotSpecs.pain_score?.kind).toBe("integer");
    const stable = entries.find((e) => e.code === "nv.cv.stable");
    expect(stable?.exclusiveGroup).toBeNull();
    expect(stable?.slotSpecs).toEqual({});
  });

  // ── F-064 (#159) — care-plan links ────────────────────────────────────────────────────────────────
  //
  // These three routes had NO test of any kind. `POST .../care-plan-links` parsed a body carrying the M7
  // problem/goal/intervention refs, passed NONE of them on — `addCarePlanLink(organizationId,
  // encounterId)` took no third argument — persisted nothing, and answered 201 Created with the
  // ENCOUNTER's own id under the name `linkId`. `DELETE` returned 204 having removed nothing. There was
  // no `GET`. Every assertion below fails against that implementation.
  it("persists the M7 refs the body carries, and returns the LINK's id", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
      payload: { problemId: PROBLEM, interventionId: INTERVENTION },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    // The old response's `linkId` WAS the encounter id. A caller that stored it held an encounter id
    // under a link-shaped name, and nothing distinguished that from a working create.
    expect(body.id).not.toBe(id);
    expect(body.encounterId).toBe(id);
    expect(body.problemId).toBe(PROBLEM);
    expect(body.interventionId).toBe(INTERVENTION);
    expect(body.goalId).toBeNull();
    await app.close();
  });

  it("hands the SESSION's roles and membership to the link service, so the check is per-actor (R-80)", async () => {
    const { app, backend } = makeServer();
    const id = await draft(app);
    const spy = vi.spyOn(backend.service, "addCarePlanLink");
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: { ...RN, "x-test-roles": "rn,rn_case_manager", "x-test-membership": "mem_rn_1" },
      payload: { problemId: PROBLEM },
    });
    expect(res.statusCode).toBe(201);
    // Actor = the membership id (not the user id), and the trailing argument is the session's role keys:
    // the DB service builds `{ actor: { roles, membershipId } }` from these, never `"patient_level"`.
    expect(spy).toHaveBeenCalledWith(ORG, "mem_rn_1", id, { problemId: PROBLEM }, [
      "rn",
      "rn_case_manager",
    ]);
    await app.close();
  });

  it("reads the links back — the table would be write-only without the GET", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const before = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
    });
    expect(before.json().links).toEqual([]);
    await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
      payload: { goalId: GOAL },
    });
    const after = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
    });
    expect(after.json().links).toHaveLength(1);
    expect(after.json().links[0].goalId).toBe(GOAL);
    await app.close();
  });

  it("refuses a link naming no element with a 422, not a raw CHECK violation", async () => {
    // `encounter_care_plan_link_at_least_one` is a DB CHECK, so an empty body would have surfaced as a
    // `23514` — a 500 carrying a Postgres constraint name.
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
      payload: {},
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error?.code ?? res.json().code).toBe("CARE_PLAN_LINK_REF_REQUIRED");
    await app.close();
  });

  it("removal actually removes: the link stops being listed", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
      payload: { problemId: PROBLEM },
    });
    const linkId = created.json().id as string;
    const del = await app.inject({
      method: "DELETE",
      url: `/api/v1/encounters/${id}/care-plan-links/${linkId}`,
      headers: RN,
    });
    expect(del.statusCode).toBe(204);
    const after = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
    });
    // The old DELETE returned 204 having removed nothing, which is indistinguishable from this.
    expect(after.json().links).toEqual([]);
    await app.close();
  });

  it("removing a link that is absent or already removed is a 404, not another 204", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/care-plan-links`,
      headers: RN,
      payload: { problemId: PROBLEM },
    });
    const linkId = created.json().id as string;
    await app.inject({
      method: "DELETE",
      url: `/api/v1/encounters/${id}/care-plan-links/${linkId}`,
      headers: RN,
    });
    const second = await app.inject({
      method: "DELETE",
      url: `/api/v1/encounters/${id}/care-plan-links/${linkId}`,
      headers: RN,
    });
    expect(second.statusCode).toBe(404);
    await app.close();
  });

  it("mileage reads back the row its writes create (F-063)", async () => {
    // `POST`/`PATCH .../mileage` wrote a real row and no route returned it — the write-only shape #92
    // fixed for vitals, on the table beside it.
    const { app } = makeServer();
    const id = await draft(app);
    const before = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/mileage`,
      headers: RN,
    });
    expect(before.statusCode).toBe(200);
    // null rather than 404: the encounter exists and has no mileage, which is an answer.
    expect(before.json()).toBeNull();

    const posted = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/mileage`,
      headers: RN,
      payload: {
        milesDriven: "12.4",
        source: "manual_override",
        manualOverrideReason: "the vehicle odometer was unreadable at the start of the visit",
      },
    });
    expect(posted.statusCode).toBe(201);

    const after = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/mileage`,
      headers: RN,
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().milesDriven).toBe("12.4");
    expect(after.json().source).toBe("manual_override");
  });

  it("a fresh draft reads back an EMPTY tree — absent is distinguishable from written", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().sections).toEqual([]);
    expect(read.json().layer1Preview).toBe("");
  });

  it("refuses a vocabulary code the corpus does not have — and stores nothing", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: { sections: [{ sectionId: "assessment", entries: [{ code: "nv.not.a.code" }] }] },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("UNKNOWN_VOCAB_CODE");
    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(read.json().sections).toEqual([]);
  });

  // `assembleLayer1` walks the TEMPLATE's sections and looks each one up in the selection, so a section
  // the template does not have is never visited — it would be stored and then vanish from every render.
  it("refuses a section the template does not have, rather than storing content that never renders", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: { sections: [{ sectionId: "not_a_section", entries: [{ code: "nv.cv.stable" }] }] },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("UNKNOWN_TEMPLATE_SECTION");
  });

  it("the M22 render seam serves the assembled note, and 404s when there is none to render", async () => {
    const { app } = makeServer();
    const id = await draft(app);

    // #680: the other two seams also serve a membership-less service principal.
    for (const url of [
      `/api/v1/internal/encounters/billable?encounterIds=${id}`,
      "/api/v1/internal/encounters/signed-since?since=2026-01-01T00:00:00Z",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: INTERNAL });
      expect(res.statusCode, url).toBe(200);
    }

    // #678: a human session is refused even when it holds the key — the seam is system-principal-only.
    const human = await app.inject({
      method: "GET",
      url: `/api/v1/internal/encounters/${id}/render-payload`,
      headers: { ...INTERNAL, "x-test-actor-kind": "user", "x-test-no-membership": "0" },
    });
    expect(human.statusCode).toBe(403);

    // Was `{ final: "" }` with a 200 — a renderable answer for a note that does not exist.
    const empty = await app.inject({
      method: "GET",
      url: `/api/v1/internal/encounters/${id}/render-payload`,
      headers: INTERNAL,
    });
    expect(empty.statusCode).toBe(404);

    await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: TREE,
    });
    const rendered = await app.inject({
      method: "GET",
      url: `/api/v1/internal/encounters/${id}/render-payload`,
      headers: INTERNAL,
    });
    expect(rendered.statusCode).toBe(200);
    expect(rendered.json().final).toContain("Assessment");
    expect(rendered.json().final).toContain("cardiovascularly stable");
    // A draft has nothing pinned, so this is a live re-assembly — and it says so on the wire (#122).
    expect(rendered.json().pinned).toBe(false);

    // Document the rest of the §2.6 required set so the gate lets this finalize (TREE deliberately
    // populates only two sections), then capture the preview the pin must match.
    await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "1" },
      payload: requiredSectionSelections("routine_visit", "rn"),
    });
    const preview = await app.inject({
      method: "GET",
      url: `/api/v1/internal/encounters/${id}/render-payload`,
      headers: INTERNAL,
    });
    expect(preview.json().pinned).toBe(false);

    // Finalize pins it. Afterwards the same route serves the PINNED bytes, and a renderer can tell the
    // legal record from a preview of one without asking what status the encounter is in.
    const finalized = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: { at: "2026-06-20" },
    });
    expect(finalized.statusCode).toBe(200);
    const pinned = await app.inject({
      method: "GET",
      url: `/api/v1/internal/encounters/${id}/render-payload`,
      headers: INTERNAL,
    });
    expect(pinned.json().pinned).toBe(true);
    expect(pinned.json().final).toBe(preview.json().final);
  });

  // ── §2.6 D5 Layer-2 (#123) ───────────────────────────────────────────────────────────────────────

  it("the Layer-2 enhance route answers the D5 ladder's reason, not a fabricated modification id", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/hearthnote/enhance`,
      headers: RN,
      payload: { style: { tone: "formal", brevity: "concise" } },
    });
    expect(res.statusCode).toBe(200);
    // Was `{ modificationId: <the ENCOUNTER's own id> }` — an identifier for something else entirely.
    expect(res.json()).toEqual({ enhanced: false, reason: "kill_switch_active" });
    expect(res.json().modificationId).toBeUndefined();
    expect(JSON.stringify(res.json())).not.toContain(id);
  });

  it("a per-passage decision against a modification that does not exist is a 404, not an echo", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    // Was a 200 echoing back whatever id the caller invented. Nothing writes
    // `hearthnote_llm_modification`, so every id names nothing — and the route now says so.
    const res = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/hearthnote/modifications/2f1d4c9e-0000-4000-8000-000000000001/decisions`,
      headers: RN,
      payload: { decision: "accept" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("an addendum keeps its own tree, against its parent's template", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    // An addendum is only legal on a signed/cosigned parent (409 ILLEGAL_TRANSITION otherwise), so the
    // parent is documented, finalized and signed first.
    const documented = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: requiredSectionSelections("routine_visit", "rn"),
    });
    expect(documented.statusCode).toBe(200);
    const finalized = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: {},
    });
    expect(finalized.statusCode).toBe(200);
    const signed = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true },
    });
    expect(signed.statusCode).toBe(200);
    const parentBefore = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(parentBefore.statusCode).toBe(200);

    const created = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/addenda`,
      headers: RN,
      payload: { reason: "late clarification of the evening pain plan" },
    });
    expect(created.statusCode).toBe(201);
    const addendumId = created.json().id as string;

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/addenda/${addendumId}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: { sections: [{ sectionId: "plan", entries: [], freeText: "Clarifying the plan." }] },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().layer1Preview).toContain("Clarifying the plan.");

    const read = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/addenda/${addendumId}/selections`,
      headers: RN,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().templateKey).toBe("routine_visit:rn");
    expect(read.json().layer1Preview).toContain("Clarifying the plan.");
    // The parent's own tree is untouched — the addendum is a separate row, not an overwrite.
    const parent = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/selections`,
      headers: RN,
    });
    expect(parent.json().sections).toEqual(parentBefore.json().sections);
    expect(JSON.stringify(parent.json().sections)).not.toContain("Clarifying the plan.");
  });
});

describe("M8-T09 — §4.6 cosigner_role_match ABAC predicate", () => {
  it("a non-RN cosigner is refused (403)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_LPN}/cosignature/acknowledge`,
      headers: LPN_COSIGNER,
      payload: {},
    });
    expect(res.statusCode).toBe(403);
  });

  it("an RN cannot cosign their own encounter (no self-cosign, 403)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/cosignature/acknowledge`,
      headers: RN,
      payload: {},
    });
    expect(res.statusCode).toBe(403);
  });

  it("an RN who is not the author may acknowledge (200)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_LPN}/cosignature/acknowledge`,
      headers: RN,
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("acknowledged");
  });
});

describe("GAP-029 — no self-cosign compares membership to membership", () => {
  // rn_1 is the AUTHOR MEMBERSHIP of ENC_BY_RN; this caller is that same membership under a different
  // USER id (the real-world shape). The predicate used to compare the author membership with
  // context.userId, so this self-cosign sailed through.
  const AUTHOR_AS_COSIGNER = {
    "x-test-user": "user_of_rn_1",
    "x-test-membership": "rn_1",
    "x-test-org": ORG,
    "x-test-roles": "rn",
  };

  it("a physician role (hospice_physician) may author as md; an RN may not (403)", async () => {
    const { app } = makeServer();
    const post = (roles: string, discipline: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/encounters",
        headers: { ...RN, "x-test-roles": roles },
        payload: {
          patientId: PATIENT,
          admissionId: ADMISSION,
          encounterType: "routine_visit",
          discipline,
          serviceDate: "2026-06-20",
        },
      });
    expect((await post("hospice_physician", "md")).statusCode).not.toBe(403);
    expect((await post("rn", "md")).statusCode).toBe(403);
  });

  it("the author cannot acknowledge their own encounter's cosignature (403)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/cosignature/acknowledge`,
      headers: AUTHOR_AS_COSIGNER,
      payload: {},
    });
    expect(res.statusCode).toBe(403);
  });

  it("the author cannot cosign-sign their own encounter (403)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/cosignature/sign`,
      headers: AUTHOR_AS_COSIGNER,
      payload: { attestationConfirmed: true },
    });
    expect(res.statusCode).toBe(403);
  });

  it("an RN cannot author an 'lpn' encounter — discipline comes from the caller's roles, not the body (403)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "lpn",
        serviceDate: "2026-06-20",
      },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("GAP-028 — M8 author ABAC (is_author / is_author_or_supervisor / is_addendum_author)", () => {
  type Server = ReturnType<typeof makeServer>;
  const VITALS_BODY = { bpSystolic: 120, bpDiastolic: 80, heartRate: 70 };

  async function draftBy(app: Server["app"], headers: Record<string, string>): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    return res.json().id as string;
  }

  async function finalizedBy(app: Server["app"], headers: Record<string, string>): Promise<string> {
    const id = await draftBy(app, headers);
    await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...headers, "if-match": "0" },
      payload: requiredSectionSelections("routine_visit", "rn"),
    });
    const fin = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers,
      payload: {},
    });
    expect(fin.statusCode).toBe(200);
    return id;
  }

  const sign = (app: Server["app"], id: string, headers: Record<string, string>) =>
    app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers,
      payload: { attestationConfirmed: true },
    });

  it("403 when another clinician (holding encounter.sign) signs someone else's note", async () => {
    const { app } = makeServer();
    const id = await finalizedBy(app, RN);
    const res = await sign(app, id, RN2);
    expect(res.statusCode).toBe(403);
    // the author can still sign it — the refusal changed nothing.
    expect((await sign(app, id, RN)).statusCode).toBe(200);
  });

  it("403 when another clinician finalizes someone else's note", async () => {
    const { app } = makeServer();
    const id = await draftBy(app, RN);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN2,
      payload: {},
    });
    expect(res.statusCode).toBe(403);
  });

  it("vitals: a non-author is refused (403) but the author and a supervisor are allowed", async () => {
    const { app } = makeServer();
    const id = await draftBy(app, RN);
    const url = `/api/v1/encounters/${id}/vitals`;
    expect(
      (await app.inject({ method: "POST", url, headers: RN2, payload: VITALS_BODY })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: "POST", url, headers: SUPERVISOR, payload: VITALS_BODY }))
        .statusCode,
    ).not.toBe(403);
    expect(
      (await app.inject({ method: "POST", url, headers: RN, payload: VITALS_BODY })).statusCode,
    ).not.toBe(403);
  });

  it("selections PATCH: a non-author is refused (403)", async () => {
    const { app } = makeServer();
    const id = await draftBy(app, RN);
    const res = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN2, "if-match": "0" },
      payload: requiredSectionSelections("routine_visit", "rn"),
    });
    expect(res.statusCode).toBe(403);
  });

  it("ADR-0113: every authoring write hands the service the CALLER's membership id, so a supervisor's edit is never the author's", async () => {
    const { app, backend } = makeServer();
    const id = await draftBy(app, RN);
    const spies = {
      captureVitals: vi.spyOn(backend.service, "captureVitals"),
      editVitals: vi.spyOn(backend.service, "editVitals"),
      updateSelections: vi.spyOn(backend.service, "updateSelections"),
      captureMileage: vi.spyOn(backend.service, "captureMileage"),
      editMileage: vi.spyOn(backend.service, "editMileage"),
    };
    const mileage = {
      odometerStart: 1,
      odometerEnd: 5,
      source: "manual_override",
      manualOverrideReason: "route offline",
    };
    for (const [headers, caller] of [
      [SUPERVISOR, "sup_1"],
      [RN, "rn_1"],
    ] as const) {
      const vitals = await app.inject({
        method: "POST",
        url: `/api/v1/encounters/${id}/vitals`,
        headers,
        payload: VITALS_BODY,
      });
      const vitalsId = (vitals.json() as { vitalsId?: string }).vitalsId ?? "v-unknown";
      await app.inject({
        method: "PATCH",
        url: `/api/v1/encounters/${id}/vitals/${vitalsId}`,
        headers: { ...headers, "if-match": "0" },
        payload: VITALS_BODY,
      });
      await app.inject({
        method: "PATCH",
        url: `/api/v1/encounters/${id}/selections`,
        headers: { ...headers, "if-match": "0" },
        payload: requiredSectionSelections("routine_visit", "rn"),
      });
      await app.inject({
        method: "POST",
        url: `/api/v1/encounters/${id}/mileage`,
        headers,
        payload: mileage,
      });
      await app.inject({
        method: "PATCH",
        url: `/api/v1/encounters/${id}/mileage`,
        headers: { ...headers, "if-match": "0" },
        payload: mileage,
      });
      // The actor is the LAST argument of each write (index 3 for the three-argument writes, 4 for the others).
      expect(spies.captureVitals.mock.lastCall?.[3], `captureVitals as ${caller}`).toBe(caller);
      expect(spies.editVitals.mock.lastCall?.[4], `editVitals as ${caller}`).toBe(caller);
      expect(spies.updateSelections.mock.lastCall?.[4], `updateSelections as ${caller}`).toBe(
        caller,
      );
      expect(spies.captureMileage.mock.lastCall?.[3], `captureMileage as ${caller}`).toBe(caller);
      expect(spies.editMileage.mock.lastCall?.[3], `editMileage as ${caller}`).toBe(caller);
    }
  });

  it("routes 4-7/9-14 read as 404 when the patient is outside the caller's caseload", async () => {
    const { app } = makeServer({
      isInCaseload: async (q) => q.userId === "rn_1",
    });
    const id = await draftBy(app, RN);
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ["POST", `/api/v1/encounters/${id}/vitals`, VITALS_BODY],
      [
        "POST",
        `/api/v1/encounters/${id}/mileage`,
        {
          odometerStart: 1,
          odometerEnd: 5,
          source: "manual_override",
          manualOverrideReason: "route offline",
        },
      ],
      ["POST", `/api/v1/encounters/${id}/evv-reconcile`, { evvMissingReason: "device offline" }],
      ["POST", `/api/v1/encounters/${id}/finalize`, {}],
      ["POST", `/api/v1/encounters/${id}/sign`, { attestationConfirmed: true }],
      ["POST", `/api/v1/encounters/${id}/hearthnote/enhance`, {}],
    ];
    for (const [method, url, payload] of cases) {
      const res = await app.inject({ method: method as "POST", url, headers: RN2, payload });
      expect(res.statusCode, url).toBe(404);
    }
  });

  it("GET /encounters/:id lists the addenda with server status, reason and author (GAP-027)", async () => {
    const { app } = makeServer();
    const id = await finalizedBy(app, RN);
    expect((await sign(app, id, RN)).statusCode).toBe(200);
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/addenda`,
      headers: RN2,
      payload: { reason: "late clarification of the evening pain plan" },
    });
    const addendumId = created.json().id as string;
    const read = await app.inject({ method: "GET", url: `/api/v1/encounters/${id}`, headers: RN });
    expect(read.statusCode).toBe(200);
    expect(read.json().addenda).toEqual([
      expect.objectContaining({
        id: addendumId,
        status: "draft",
        reason: "late clarification of the evening pain plan",
        authoredByUserId: "rn_2",
        signedAt: null,
      }),
    ]);
  });

  it("an addendum is attributed to the CALLER, not the parent's author", async () => {
    const { app, backend } = makeServer();
    const id = await finalizedBy(app, RN);
    expect((await sign(app, id, RN)).statusCode).toBe(200);
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/addenda`,
      headers: RN2,
      payload: { reason: "late clarification of the evening pain plan" },
    });
    expect(created.statusCode).toBe(201);
    const addendumId = created.json().id as string;
    expect(await backend.resolver.loadAddendumAuthor(ORG, id, addendumId)).toBe("rn_2");

    // the addendum's author may edit it; the parent's author may not.
    const url = `/api/v1/encounters/${id}/addenda/${addendumId}/selections`;
    const payload = { sections: [{ sectionId: "plan", entries: [], freeText: "Clarify." }] };
    expect(
      (await app.inject({ method: "PATCH", url, headers: { ...RN, "if-match": "0" }, payload }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: "PATCH", url, headers: { ...RN2, "if-match": "0" }, payload }))
        .statusCode,
    ).toBe(200);
    // finalize and sign are likewise addendum-author only.
    const base = `/api/v1/encounters/${id}/addenda/${addendumId}`;
    expect(
      (await app.inject({ method: "POST", url: `${base}/finalize`, headers: RN, payload: {} }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/sign`,
          headers: RN,
          payload: { attestationConfirmed: true },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("predicates fail closed on missing ids and unknown addenda", async () => {
    const { backend } = makeServer();
    const preds = buildEncounterAbacPredicates({
      resolver: backend.resolver,
      isInCaseload: async () => true,
    });
    const ctx = {
      organizationId: ORG,
      userId: "rn_1",
      roles: ["rn"],
      attributes: { membershipId: "rn_1" },
    } as never;
    expect(await preds.is_author?.(ctx, {})).toBe(false);
    expect(await preds.is_author_or_supervisor?.(ctx, {})).toBe(false);
    expect(await preds.is_addendum_author?.(ctx, { encounterId: ENC_B })).toBe(false);
    expect(
      await preds.is_addendum_author?.(ctx, { encounterId: ENC_BY_RN, addendumId: "nope" }),
    ).toBe(false);
  });
});

describe("GAP-182 — GET /encounters is narrowed to the caller's caseload", () => {
  const list = (app: ReturnType<typeof makeServer>["app"], headers: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/v1/encounters", headers });

  it("returns the caseload patient's encounters to a non-org-wide role", async () => {
    const { app } = makeServer({ caseload: [PATIENT] });
    const res = await list(app, RN);
    expect(res.statusCode).toBe(200);
    expect(res.json().encounters.length).toBeGreaterThan(0);
    await app.close();
  });

  it("returns nothing for a patient who is not on the caller's caseload", async () => {
    const { app } = makeServer({ caseload: [] });
    const res = await list(app, RN);
    expect(res.statusCode).toBe(200);
    expect(res.json().encounters).toEqual([]);
    await app.close();
  });

  it("an org-wide scope role (clinical_supervisor is NOT one; medical_director is) sees all rows", async () => {
    const { app } = makeServer({ caseload: [] });
    const res = await list(app, { ...RN, "x-test-roles": "medical_director" });
    expect(res.statusCode).toBe(200);
    expect(res.json().encounters.length).toBeGreaterThan(0);
    await app.close();
  });

  it("fails closed when the caseload cannot be resolved", async () => {
    const { app } = makeServer({ caseloadFails: true });
    const res = await list(app, RN);
    expect(res.statusCode).toBe(200);
    expect(res.json().encounters).toEqual([]);
    await app.close();
  });
});

describe("M8 visit modality — sign body and the legacy confirm route", () => {
  type Server = ReturnType<typeof makeServer>;

  async function finalizedRnDraft(
    app: Server["app"],
    encounterType: "routine_visit" | "telephonic" = "routine_visit",
  ): Promise<string> {
    const draft = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType,
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    const id = draft.json().id as string;
    await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "0" },
      payload: requiredSectionSelections(encounterType, "rn"),
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: {},
    });
    return id;
  }

  const read = (app: Server["app"], id: string) =>
    app.inject({ method: "GET", url: `/api/v1/encounters/${id}`, headers: RN });

  it("a sign body carrying a modality marks the encounter's modality confirmed", async () => {
    const { app } = makeServer();
    const id = await finalizedRnDraft(app);
    const sign = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true, visitModality: "video" },
    });
    expect(sign.statusCode).toBe(200);
    const view = (await read(app, id)).json();
    expect(view.visitModality).toBe("video");
    expect(view.visitModalityConfirmed).toBe(true);
    await app.close();
  });

  it("422 for a modality outside the vocabulary", async () => {
    const { app } = makeServer();
    const id = await finalizedRnDraft(app);
    const sign = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true, visitModality: "carrier_pigeon" },
    });
    expect(sign.statusCode).toBe(422);
    await app.close();
  });

  it("POST /visit-modality confirms the modality on an already-signed encounter", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/visit-modality`,
      headers: RN,
      payload: { attestationConfirmed: true, visitModality: "in_person" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().visitModality).toBe("in_person");
    expect(typeof res.json().visitModalityConfirmedAt).toBe("string");
    const view = (await read(app, ENC_BY_RN)).json();
    expect(view.visitModality).toBe("in_person");
    expect(view.visitModalityConfirmed).toBe(true);
    await app.close();
  });

  const confirm = (app: Server["app"], id: string, visitModality: string) =>
    app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/visit-modality`,
      headers: RN,
      payload: { attestationConfirmed: true, visitModality },
    });

  it("409 MODALITY_ALREADY_CONFIRMED when the modality is already confirmed: the stored value does not move", async () => {
    const { app } = makeServer();
    expect((await confirm(app, ENC_BY_RN, "telephonic")).statusCode).toBe(200);
    const again = await confirm(app, ENC_BY_RN, "in_person"); // flipping it would unlock the SIA payment
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("MODALITY_ALREADY_CONFIRMED");
    const view = (await read(app, ENC_BY_RN)).json();
    expect(view.visitModality).toBe("telephonic");
    expect(view.visitModalityConfirmed).toBe(true);
    // Even re-sending the same value is refused: it is a one-time confirmation, not an idempotent upsert.
    expect((await confirm(app, ENC_BY_RN, "telephonic")).statusCode).toBe(409);
    await app.close();
  });

  it("422 MODALITY_CONFLICTS_WITH_VISIT_TYPE: a telephonic encounter type cannot be signed as in person or video", async () => {
    const { app } = makeServer();
    for (const visitModality of ["in_person", "video"]) {
      const id = await finalizedRnDraft(app, "telephonic");
      const sign = await app.inject({
        method: "POST",
        url: `/api/v1/encounters/${id}/sign`,
        headers: RN,
        payload: { attestationConfirmed: true, visitModality },
      });
      expect(sign.statusCode).toBe(422);
      expect(sign.json().error.code).toBe("MODALITY_CONFLICTS_WITH_VISIT_TYPE");
      expect((await read(app, id)).json().visitModalityConfirmed).toBe(false);
    }
    const id = await finalizedRnDraft(app, "telephonic");
    const ok = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true, visitModality: "telephonic" },
    });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("422 MODALITY_CONFLICTS_WITH_VISIT_TYPE on the confirm route for a signed telephonic encounter; telephonic is allowed", async () => {
    const { app } = makeServer();
    const id = await finalizedRnDraft(app, "telephonic");
    // The in-memory slice does not require a modality at sign, so this is a signed, still-unconfirmed row.
    const sign = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: { attestationConfirmed: true },
    });
    expect(sign.statusCode).toBe(200);
    for (const visitModality of ["in_person", "video"]) {
      const res = await confirm(app, id, visitModality);
      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe("MODALITY_CONFLICTS_WITH_VISIT_TYPE");
    }
    expect((await read(app, id)).json().visitModalityConfirmed).toBe(false);
    expect((await confirm(app, id, "telephonic")).statusCode).toBe(200);
    await app.close();
  });

  it("422 for a clinician time that is not a short RFC 3339 string (length cap before parsing)", async () => {
    const { app } = makeServer();
    const id = await finalizedRnDraft(app);
    const sign = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/sign`,
      headers: RN,
      payload: {
        attestationConfirmed: true,
        visitModality: "in_person",
        startedAt: `2026-06-20T10:00:00Z${" ".repeat(64)}`,
        endedAt: "2026-06-20T10:30:00Z",
      },
    });
    expect(sign.statusCode).toBe(422);
    await app.close();
  });

  it("403 when someone other than the author confirms the modality", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/visit-modality`,
      headers: RN2,
      payload: { attestationConfirmed: true, visitModality: "in_person" },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("403 for a caller without encounter.sign", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/visit-modality`,
      headers: VIEWER,
      payload: { attestationConfirmed: true, visitModality: "in_person" },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("403 (requireStepUp) when the caller's step-up is stale", async () => {
    const { app, sessions } = makeServer();
    sessions.put({
      sessionId: "rn_1",
      userId: "rn_1",
      membershipId: "rn_1",
      organizationId: ORG,
      roles: [],
      providerEntityIds: [],
      locationIds: [],
      lastStepUpAt: new Date(Date.now() - 10 * 60 * 1000),
      lastStepUpFactor: "webauthn",
      sessionClass: "staff",
      portalAccountId: null,
      sessionPatientId: null,
    });
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/visit-modality`,
      headers: RN,
      payload: { attestationConfirmed: true, visitModality: "in_person" },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("409 on an encounter that is not signed yet (the modality is confirmed at signing)", async () => {
    const { app } = makeServer();
    const id = await finalizedRnDraft(app);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/visit-modality`,
      headers: RN,
      payload: { attestationConfirmed: true, visitModality: "in_person" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("ILLEGAL_TRANSITION");
    await app.close();
  });

  it("422 without the attestation", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/visit-modality`,
      headers: RN,
      payload: { visitModality: "in_person" },
    });
    expect(res.statusCode).toBe(422);
    await app.close();
  });
});

describe("T-02b — POST /face-to-face-link guards", () => {
  const F2F_ROW = "f2f00000-0000-4000-8000-000000000001";
  const link = async (headers: Record<string, string>, faceToFaceEncounterId = F2F_ROW) => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/encounters/${ENC_BY_RN}/face-to-face-link`,
      headers,
      payload: { faceToFaceEncounterId },
    });
    await app.close();
    return res;
  };

  it("409 once the note has left draft", async () => {
    const res = await link(RN);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("ILLEGAL_TRANSITION");
  });

  it("403 for a caller who may not author, and for someone else's note", async () => {
    expect((await link(VIEWER)).statusCode).toBe(403);
    expect((await link(RN2)).statusCode).toBe(403);
  });

  it("422 for a malformed row id", async () => {
    expect((await link(RN, "not-a-uuid")).statusCode).toBe(422);
  });
});

describe("WF09 — the fall a follow-up visit follows up", () => {
  const FALL_A = "f1111111-1111-4111-8111-111111111111"; // 2026-06-18, two days before the visit
  const FALL_B = "f2222222-2222-4222-8222-222222222222"; // 2026-06-01
  const FALL_AFTER = "f3333333-3333-4333-8333-333333333333"; // after the visit: cannot be followed up by it
  const FALL_OLD = "f4444444-4444-4444-8444-444444444444"; // far outside the lookback
  const falls: FallIncidentReader = {
    async recentFalls() {
      return [
        { incidentId: FALL_B, occurredAt: new Date("2026-06-01T09:00:00Z"), severity: "minor" },
        { incidentId: FALL_AFTER, occurredAt: new Date("2026-06-21T09:00:00Z"), severity: "minor" },
        { incidentId: FALL_A, occurredAt: new Date("2026-06-18T14:00:00Z"), severity: "moderate" },
        { incidentId: FALL_OLD, occurredAt: new Date("2026-01-02T09:00:00Z"), severity: "severe" },
      ];
    },
  };

  type Server = ReturnType<typeof makeServer>;
  async function draft(app: Server["app"]): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    return res.json().id as string;
  }
  const save = (
    app: Server["app"],
    id: string,
    version: number,
    reason: string,
    fallIncidentId?: string | null,
  ) =>
    app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": String(version) },
      payload: {
        sections: [{ sectionId: "chief_concern", entries: [{ code: reason }] }],
        ...(fallIncidentId === undefined ? {} : { fallIncidentId }),
      },
    });
  const read = async (app: Server["app"], id: string) =>
    (
      await app.inject({ method: "GET", url: `/api/v1/encounters/${id}/selections`, headers: RN })
    ).json();

  it("lists the falls the visit can follow up: newest first, none after the visit, none beyond the lookback", async () => {
    const { app } = makeServer({ falls });
    const id = await draft(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/fall-incidents`,
      headers: RN,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      patientId: PATIENT, // the visit's patient: what attributes the read to them in the §164.528 accounting
      incidents: [
        { incidentId: FALL_A, occurredOn: "2026-06-18", severity: "moderate" },
        { incidentId: FALL_B, occurredOn: "2026-06-01", severity: "minor" },
      ],
      unavailable: false,
    });
  });

  it("states the linked fall's date in the note, and keeps the link across a later save", async () => {
    const { app } = makeServer({ falls });
    const id = await draft(app);
    const linked = await save(app, id, 0, "nv.reason.fall_followup", FALL_A);
    expect(linked.statusCode).toBe(200);
    expect(linked.json().layer1Preview).toBe(
      "Reason for Visit\nThis visit is a follow-up after a recent fall. The fall occurred on 2026-06-18.",
    );
    expect((await read(app, id)).fallIncident).toEqual({
      incidentId: FALL_A,
      occurredOn: "2026-06-18",
    });

    // A save that says nothing about the fall leaves it linked.
    const again = await save(app, id, 1, "nv.reason.fall_followup");
    expect(again.statusCode).toBe(200);
    expect((await read(app, id)).fallIncident?.incidentId).toBe(FALL_A);
  });

  it("clears the link when the reason is no longer a follow-up after a fall, and when it is cleared", async () => {
    const { app } = makeServer({ falls });
    const id = await draft(app);
    await save(app, id, 0, "nv.reason.fall_followup", FALL_A);

    const other = await save(app, id, 1, "nv.reason.pain");
    expect(other.json().layer1Preview).not.toContain("The fall occurred");
    expect((await read(app, id)).fallIncident).toBeNull();

    await save(app, id, 2, "nv.reason.fall_followup", FALL_B);
    const cleared = await save(app, id, 3, "nv.reason.fall_followup", null);
    expect(cleared.json().layer1Preview).not.toContain("The fall occurred");
    expect((await read(app, id)).fallIncident).toBeNull();
  });

  it("refuses a fall that is not recorded for this patient in the days before the visit", async () => {
    const { app } = makeServer({ falls });
    const id = await draft(app);
    for (const bad of [FALL_AFTER, FALL_OLD, "f9999999-9999-4999-8999-999999999999"]) {
      const res = await save(app, id, 0, "nv.reason.fall_followup", bad);
      expect(res.statusCode, bad).toBe(422);
      expect(res.json().error.code).toBe("INVALID_SELECTION");
    }
    expect((await read(app, id)).fallIncident).toBeNull();
  });

  it("refuses a fall linked to any other reason", async () => {
    const { app } = makeServer({ falls });
    const id = await draft(app);
    const res = await save(app, id, 0, "nv.reason.pain", FALL_A);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INVALID_SELECTION");
  });

  it("reports the register as unavailable rather than as having no falls, and the note still saves", async () => {
    const down: FallIncidentReader = {
      async recentFalls() {
        throw new Error("incident register unavailable");
      },
    };
    const { app } = makeServer({ falls: down });
    const id = await draft(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/fall-incidents`,
      headers: RN,
    });
    expect(res.statusCode).toBe(200);
    // Not "no falls": the register could not be read, and the read is still attributed to the patient.
    expect(res.json()).toEqual({ patientId: PATIENT, incidents: [], unavailable: true });
    expect((await save(app, id, 0, "nv.reason.fall_followup")).statusCode).toBe(200);
  });

  it("a note that was never linked reads exactly as before", async () => {
    const { app } = makeServer({ falls });
    const id = await draft(app);
    const res = await save(app, id, 0, "nv.reason.fall_followup");
    expect(res.json().layer1Preview).toBe(
      "Reason for Visit\nThis visit is a follow-up after a recent fall.",
    );
  });

  it("is limited to the encounter's author or supervisor", async () => {
    const { app } = makeServer({ falls });
    const id = await draft(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/encounters/${id}/fall-incidents`,
      headers: VIEWER,
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("WF09 — the author's edit of the note text", () => {
  type Server = ReturnType<typeof makeServer>;
  const REQUIRED = requiredSectionSelections("routine_visit", "rn");
  async function draft(app: Server["app"]): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/encounters",
      headers: RN,
      payload: {
        patientId: PATIENT,
        admissionId: ADMISSION,
        encounterType: "routine_visit",
        discipline: "rn",
        serviceDate: "2026-06-20",
      },
    });
    return res.json().id as string;
  }
  const patch = (app: Server["app"], id: string, version: number, body: Record<string, unknown>) =>
    app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": String(version) },
      payload: { ...REQUIRED, ...body },
    });
  const read = async (app: Server["app"], id: string) =>
    (
      await app.inject({ method: "GET", url: `/api/v1/encounters/${id}/selections`, headers: RN })
    ).json();
  const finalize = (app: Server["app"], id: string) =>
    app.inject({
      method: "POST",
      url: `/api/v1/encounters/${id}/finalize`,
      headers: RN,
      payload: {},
    });
  const EDIT = "Mrs. W was seen at home. She is comfortable and her daughter is at the bedside.";

  it("stores the edit beside the generated text, and reads it back flagged and not stale", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const saved = await patch(app, id, 0, { editedNarrative: EDIT });
    expect(saved.statusCode).toBe(200);
    const view = await read(app, id);
    expect(view.editedNarrative).toBe(EDIT);
    expect(view.editedNarrativeStale).toBe(false);
    // The generated text is always kept, and is not the edit.
    expect(view.layer1Preview).not.toBe(EDIT);
    expect(view.layer1Preview).toContain("Reason for Visit");
  });

  it("keeps the edit across a later save that says nothing about it, and discards it on null", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    await patch(app, id, 0, { editedNarrative: EDIT });
    expect((await patch(app, id, 1, {})).statusCode).toBe(200);
    expect((await read(app, id)).editedNarrative).toBe(EDIT);
    expect((await patch(app, id, 2, { editedNarrative: null })).statusCode).toBe(200);
    expect((await read(app, id)).editedNarrative).toBeNull();
  });

  it("does not count text identical to the generated note as an edit, and refuses empty text", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const first = await patch(app, id, 0, {});
    const generated = first.json().layer1Preview as string;
    expect((await patch(app, id, 1, { editedNarrative: generated })).statusCode).toBe(200);
    expect((await read(app, id)).editedNarrative).toBeNull();

    const blank = await patch(app, id, 2, { editedNarrative: "   " });
    expect(blank.statusCode).toBe(422);
    expect(blank.json().error.code).toBe("INVALID_NARRATIVE_EDIT");
  });

  it("marks the edit stale when the note moves underneath it, and refuses to finalize on it until it is applied again", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    await patch(app, id, 0, { editedNarrative: EDIT });

    // The selections change after the edit was made.
    const moved = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "1" },
      payload: {
        sections: [
          ...REQUIRED.sections,
          {
            sectionId: "symptom_management",
            entries: [{ code: "nv.sym.pain_controlled", params: { pain_score: 2 } }],
          },
        ],
      },
    });
    expect(moved.statusCode).toBe(200);
    expect((await read(app, id)).editedNarrativeStale).toBe(true);

    const refused = await finalize(app, id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe("NARRATIVE_EDIT_STALE");

    // Reviewing and applying the same text again rebases it onto the note as it now reads.
    const again = await app.inject({
      method: "PATCH",
      url: `/api/v1/encounters/${id}/selections`,
      headers: { ...RN, "if-match": "2" },
      payload: {
        sections: [
          ...REQUIRED.sections,
          {
            sectionId: "symptom_management",
            entries: [{ code: "nv.sym.pain_controlled", params: { pain_score: 2 } }],
          },
        ],
        editedNarrative: EDIT,
      },
    });
    expect(again.statusCode).toBe(200);
    expect((await read(app, id)).editedNarrativeStale).toBe(false);
    expect((await finalize(app, id)).statusCode).toBe(200);
  });

  it("signs the author's text, flagged as edited", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    await patch(app, id, 0, { editedNarrative: EDIT });
    expect((await finalize(app, id)).statusCode).toBe(200);

    const view = (
      await app.inject({ method: "GET", url: `/api/v1/encounters/${id}`, headers: RN })
    ).json();
    expect(view.finalDocumentation).toBe(EDIT);
    expect(view.finalDocumentationEdited).toBe(true);
  });

  it("a note that was never edited finalizes as generated, unflagged", async () => {
    const { app } = makeServer();
    const id = await draft(app);
    const saved = await patch(app, id, 0, {});
    expect((await finalize(app, id)).statusCode).toBe(200);
    const view = (
      await app.inject({ method: "GET", url: `/api/v1/encounters/${id}`, headers: RN })
    ).json();
    expect(view.finalDocumentation).toBe(saved.json().layer1Preview);
    expect(view.finalDocumentationEdited).toBe(false);
  });
});
