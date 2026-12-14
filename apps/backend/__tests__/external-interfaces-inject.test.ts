import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// apps/backend/__tests__/external-interfaces-inject.test.ts — M29 (External Interfaces) §4.1/§4.2
// route-inventory HTTP-layer smoke test (TASK-050A / TEST-001).
//
// Before this file, M29 had ZERO `app.inject()` coverage: `m29-routes.test.ts` drives the in-memory
// `M29Store` directly (the §2.2 FSM + propose-then-review rules, no Fastify at all), and `m29-abac.test.ts`
// unit-tests the six §4.8 predicate functions in isolation. Neither ever calls `.inject()` through the FULL
// host (`buildServer()` + `mountM29Routes()`), so a mis-wired `requirePermission` key, a `requireAbac`
// predicate-name typo, or a schema drift on any of the thirty-three routes across the six §4.1/§4.2 plugin
// files would be invisible to every existing M29 test. This file closes that gap: `buildServer()` mounts
// the host, `mountM29Routes()` mounts every route via the single aggregator (`routes/mount.ts`), the REAL
// Authorization Contract gates every route on the real §4.7 permission keys, and a FRESH predicate registry
// is seeded with the real `buildM29AbacPredicates` (over a small hand-rolled resolver wrapping the SAME
// in-memory store) plus test-local stand-ins for the two predicates M29 composes on but does not own
// (`step_up_recent`, M3's — the M11/M28/M19 precedent; `inOrg` needs no stand-in, `createPredicateRegistry()`
// seeds it as an M3 intrinsic by default).
//
// `createInMemoryM29Store()` (exported from the module's top-level `index.ts`) returns `M29Store & { seed* }`
// — a strict superset of the `M29RouteServices.store` shape `mountM29Routes` composes over — so, per the
// M11 `createInMemoryOrderBackend` precedent this file clones, it is used directly with no adaptation.
//
// KNOWN, DOCUMENTED (NOT FABRICATED) NON-2xx ROUTES. Nine of the thirty-three routes cannot reach 2xx today
// even for a maximally-permissioned, well-formed caller — every one is a REAL Phase-1 posture the route's
// own file header already declares, asserted here as its true current status, not papered over:
//   - `GET/POST` on a specific inbound OR outbound HL7 message (single-read, decrypt, replay, retry — 5
//     routes in `message.routes.ts`) all answer 404 (or a store `NotFoundError` for replay/retry): the
//     in-memory store's message READ side is an honest stub this wave (`getInboundMessage`/
//     `getOutboundMessage` always return `null`; `replayInboundMessage`/`retryOutboundMessage` always throw
//     `NotFoundError`) — only the LIST routes return real (empty) pages. The Drizzle store fills this in;
//     the in-memory store never claims to.
//   - `GET /nppes/providers/:npi` answers 404 — `getNppesProvider` is likewise an honest always-null stub.
//   - `POST /nppes/sync-runs` answers 403 for a normal tenant actor — `nppes_platform_job_caller` is
//     platform-only by design (W-XI-12). This file also proves the guard chain is wired past that ABAC gate
//     (not merely closed by accident): the SAME request from a session carrying a platform-ops role reaches
//     the handler and — since GAP-045 — ENQUEUES a real sync run (202), or 503s when this deployment has no
//     queue connection. That allow arm used to be driven by a test-local `isPlatformOperator` attribute no
//     producer in the repo ever wrote, so it demonstrated the shim rather than the gate (F-030).
// None of these is a guessed status: each is read off the route/store source before being asserted.
//
// GAP-044/045 moved three routes off that list. `POST /nppes/sync-runs` now enqueues (above), and the two
// unmatched-lab review exits — `POST /observations/:id/attach-patient` and `.../discard` — are real writes
// against a seeded queue item, no longer 501s pointing at the FRONTEND task T-29.13.
import {
  createInMemoryEffectivePermissionStore,
  createPredicateRegistry,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { certPinFromPem } from "../src/modules/29-external-interfaces/feed/cert-pin";
import {
  type M29AbacResolver,
  type M29Store,
  M29_PERMISSION_KEY_LIST,
  type NppesSyncTriggerPort,
  buildM29AbacPredicates,
  createInMemoryM29Store,
  denyStubM29AbacResolver,
  mountM29Routes,
} from "../src/modules/29-external-interfaces/index";

// ── header-auth shim (the M11/M19/M28 precedent) ─────────────────────────────────────────────────────
function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
  const membership = request.headers["x-test-membership"];
  if (typeof membership === "string" && membership.length > 0) {
    request.context.attributes.membershipId = membership;
  }
  if (request.headers["x-step-up"] === "fresh") {
    request.context.attributes.stepUpRecent = true;
  }
}

const ORG = "org_a";
const NOW = "2026-06-08T12:00:00.000Z";

const MEMBER_SUPER = "10000000-0000-4000-8000-000000000001";
const MEMBER_SUPER2 = "10000000-0000-4000-8000-000000000002";
const MEMBER_NOPERM = "10000000-0000-4000-8000-000000000003";

const PROPOSAL_DETAIL = "20000000-0000-4000-8000-000000000001";
const PROPOSAL_ACCEPT = "20000000-0000-4000-8000-000000000002";
const PROPOSAL_REJECT = "20000000-0000-4000-8000-000000000003";
const PROPOSAL_DEFER = "20000000-0000-4000-8000-000000000004";

const OBS_ABNORMAL = "30000000-0000-4000-8000-000000000001";
/** The RESERVED observation id of a seeded unmatched-lab queue item (GAP-044) — no parent row bears it. */
const OBS_UNMATCHED = "30000000-0000-4000-8000-000000000002";
const OBS_PATIENT = "40000000-0000-4000-8000-000000000001";
const ATTACH_PATIENT = "40000000-0000-4000-8000-000000000002";
/** A patient with no `provider_entity_id` — the ARCH-011 refusal path on the manual bind. */
const PATIENT_NO_AGENCY = "40000000-0000-4000-8000-000000000003";
const PROVIDER_ENTITY = "50000000-0000-4000-8000-0000000000e1";

// The twenty-one §4.7 keys M29 contributes (`M29_PERMISSION_KEY_LIST`).
const ALL_M29_PERMISSIONS = [...M29_PERMISSION_KEY_LIST];
const PERMISSION_SEED = [
  { userId: "super_1", permissions: ALL_M29_PERMISSIONS },
  { userId: "super_2", permissions: ALL_M29_PERMISSIONS },
  { userId: "noperm_1", permissions: [] as string[] },
];

/**
 * A small hand-rolled `M29AbacResolver` over the SAME in-memory `M29Store` this file's `makeServer()`
 * builds. `holdsPermission` answers from a membership→permission-set map LOCAL to this file — deliberately
 * independent of the M29 RBAC grant seed above: the keys it resolves (`patient.create`, `admission.create`,
 * M29's own `external_interfaces.lab.review_unmatched`) are what the §4.8 predicates check against a
 * MEMBERSHIP's authority, not a userId's effective-permission set; the real Drizzle resolver
 * (`abac-resolver-drizzle.ts`) reads the platform's own effective-permission table — this is the test-local
 * stand-in for that read (the M28 `buildTestAbacResolver` precedent).
 */
function buildM29TestAbacResolver(
  store: M29Store,
  orgId: string,
  membershipPermissions: ReadonlyMap<string, ReadonlySet<string>>,
): M29AbacResolver {
  return {
    ...denyStubM29AbacResolver,
    async feedOrgId(feedId) {
      const feed = await store.getFeed(orgId, feedId);
      return feed ? orgId : null;
    },
    async proposalFacts(org, proposalId) {
      const p = await store.getProposal(org, proposalId);
      if (!p) return null;
      return { organizationId: org, ownerModule: p.ownerModule };
    },
    async observationFacts(org, observationId) {
      const o = await store.getObservation(org, observationId);
      if (!o) return null;
      return { organizationId: org, patientId: o.patientId };
    },
    async holdsPermission(_org, membershipId, key) {
      return membershipPermissions.get(membershipId)?.has(key) ?? false;
    },
    async isInCaseload() {
      // Every fixture below relies on the WIDE-SCOPE arm (`review_unmatched`) instead — see
      // `holdsPermission` above — so the narrow caseload arm never needs to resolve `true` in this file.
      return false;
    },
    async feedRevokeRequester(org, feedId) {
      // The store re-checks the stored first approver in its own tx; this stand-in only proves the predicate
      // resolves for an existing feed (the 403-on-self arm is asserted through the store above).
      const feed = await store.getFeed(org, feedId);
      return feed ? { requestedBy: null } : null;
    },
    async feedBaaSatisfied(org, feedId) {
      // Test-local stand-in for the real M40 BAA gate (`feed/baa-gate.ts` decides this for real, off
      // `baaContractRef`/`baaExpiresOn`/the M40 seam) — this file only needs to prove the ABAC predicate
      // NAME resolves and is wired on the activate route, so any existing feed satisfies it.
      const feed = await store.getFeed(org, feedId);
      return feed ? true : null;
    },
  };
}

function makeServer(
  opts: {
    nppesSyncTrigger?: NppesSyncTriggerPort;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
) {
  const store = createInMemoryM29Store({
    now: () => NOW,
    // The M5 `PatientReader` slice the manual unmatched-lab bind resolves its target through — the agency
    // it returns is what ARCH-011 requires on the materialized `lab_observation`.
    patients: {
      async findById({ id }) {
        if (id === ATTACH_PATIENT) return { id, providerEntityId: PROVIDER_ENTITY };
        if (id === PATIENT_NO_AGENCY) return { id, providerEntityId: null };
        return null;
      },
    },
  });

  const grantStore = createInMemoryEffectivePermissionStore(
    PERMISSION_SEED.map((s) => ({
      orgId: ORG,
      userId: s.userId,
      grants: [{ roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: s.permissions }],
    })),
  );
  registerEffectivePermissionResolver(grantStore.store);

  const membershipPermissions = new Map<string, ReadonlySet<string>>([
    [
      MEMBER_SUPER,
      new Set(["patient.create", "admission.create", "external_interfaces.lab.review_unmatched"]),
    ],
    [
      MEMBER_SUPER2,
      new Set(["patient.create", "admission.create", "external_interfaces.lab.review_unmatched"]),
    ],
  ]);
  const resolver = buildM29TestAbacResolver(store, ORG, membershipPermissions);

  // A FRESH predicate registry per server (the M11-T06 precedent — the shared registry would otherwise
  // persist a predicate closed over a prior test's store across the file). `createPredicateRegistry()`
  // seeds M3's intrinsics (`inOrg` among them) by default.
  const reg = createPredicateRegistry();
  for (const [name, predicate] of Object.entries(buildM29AbacPredicates({ resolver }))) {
    reg.register(name, predicate);
  }
  // `step_up_recent` is M3's predicate (composed via `requireStepUp` on every D18 step-up route, not owned
  // by M29); a fresh registry starts without it, so a permissive test-local stand-in is registered here
  // (the M11/M19/M28 precedent for a composed-but-foreign predicate).
  reg.register("step_up_recent", async (context) => context.attributes.stepUpRecent === true);
  registerAbacRegistry(reg);

  // Seed proposals + one lab observation the route tests below exercise (feeds are created via the HTTP
  // surface itself, in the lifecycle test — see `M29Store` §2.2, feeds have no meaningful "pre-seeded"
  // state worth faking).
  store.seedProposal(ORG, { id: PROPOSAL_DETAIL, proposalStatus: "pending", ownerModule: "m5" });
  store.seedProposal(ORG, { id: PROPOSAL_ACCEPT, proposalStatus: "pending", ownerModule: "m5" });
  store.seedProposal(ORG, { id: PROPOSAL_REJECT, proposalStatus: "pending", ownerModule: "m5" });
  store.seedProposal(ORG, { id: PROPOSAL_DEFER, proposalStatus: "pending", ownerModule: "m5" });
  store.seedObservation(ORG, {
    id: OBS_ABNORMAL,
    patientId: OBS_PATIENT,
    loincCode: "2345-7",
    loincDisplayText: "Glucose",
    abnormalSummary: "any_critical",
    values: [
      {
        obxSetId: 1,
        loincCode: "2345-7",
        loincDisplayText: "Glucose",
        valueType: "NM",
        numericValue: 410,
        stringValue: null,
        units: "mg/dL",
        referenceRange: "70-110",
        abnormalFlag: "HH",
      },
    ],
  });

  // One unmatched-lab queue item: the reserved observation id plus the OBX rows ingest persisted under
  // it. The `lab_observation` parent deliberately does NOT exist — the bind is what creates it.
  store.seedUnmatched(ORG, {
    observationId: OBS_UNMATCHED,
    values: [
      {
        obxSetId: 1,
        loincCode: "718-7",
        loincDisplayText: "Hemoglobin",
        terminologyValidation: "valid",
        abnormalFlag: "L",
        receivedAt: new Date(NOW),
      },
    ],
  });

  const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
  mountM29Routes(app, {
    store,
    ...(opts.nppesSyncTrigger ? { nppesSyncTrigger: opts.nppesSyncTrigger } : {}),
    ...(opts.env ? { env: opts.env } : {}),
  });
  return { app, store };
}

const SUPER = {
  "x-test-user": "super_1",
  "x-test-org": ORG,
  "x-test-roles": "administrator",
  "x-test-membership": MEMBER_SUPER,
  "x-step-up": "fresh",
};
/** SUPER plus a platform-ops role — the ONLY difference, so a 403→202 flip can only be the ABAC gate. */
const PLATFORM_OP = { ...SUPER, "x-test-roles": "administrator,platform_ops" };
const SUPER2 = {
  "x-test-user": "super_2",
  "x-test-org": ORG,
  "x-test-roles": "administrator",
  "x-test-membership": MEMBER_SUPER2,
  "x-step-up": "fresh",
};
const NOPERM = {
  "x-test-user": "noperm_1",
  "x-test-org": ORG,
  "x-test-roles": "none",
  "x-test-membership": MEMBER_NOPERM,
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

// ── auth gating — one 401 / one 403 / one 422 ────────────────────────────────────────────────────────
describe("M29-external-interfaces-inject — auth gating", () => {
  it("no auth headers at all → 401 (route: GET /api/admin/external-interfaces/feeds)", async () => {
    const { app } = makeServer();
    const res = await app.inject({ method: "GET", url: "/api/admin/external-interfaces/feeds" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("an authenticated actor holding NO permissions → 403 (same route)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/external-interfaces/feeds",
      headers: NOPERM,
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("a correctly-permissioned actor with an empty body → 422 VALIDATION_FAILED (route: POST /feeds)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/external-interfaces/feeds",
      headers: SUPER,
      payload: {},
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_FAILED");
    await app.close();
  });
});

// ── feed.routes.ts — §4.1.1: the full onboarding FSM over ONE feed, routes 1-10 ─────────────────────────
describe("M29-external-interfaces-inject — §4.1.1 feed + credential lifecycle (routes 1-10)", () => {
  it("create → list → get → update → activate (dual-approval) → mint/list credentials → health → suspend → revoke", async () => {
    const { app } = makeServer();

    // route 3 — POST /feeds (create; step-up).
    const created = await app.inject({
      method: "POST",
      url: "/api/admin/external-interfaces/feeds",
      headers: SUPER,
      payload: {
        kind: "adt_inbound",
        displayName: "Mercy Regional ADT",
        host: "mercy.example.org",
        port: 6000,
        protocol: "mllp_tls",
        baaContractRef: "BAA-2026-001",
      },
    });
    expect(created.statusCode).toBe(201);
    const feed = created.json().feed as { id: string; status: string };
    expect(feed.status).toBe("pending_approval");
    const feedId = feed.id;

    // route 1 — GET /feeds (list).
    const list = await app.inject({
      method: "GET",
      url: "/api/admin/external-interfaces/feeds",
      headers: SUPER,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((f: { id: string }) => f.id)).toContain(feedId);

    // route 2 — GET /feeds/:feedId (single detail).
    const single = await app.inject({
      method: "GET",
      url: `/api/admin/external-interfaces/feeds/${feedId}`,
      headers: SUPER,
    });
    expect(single.statusCode).toBe(200);
    expect(single.json().feed.id).toBe(feedId);

    // route 4 — PATCH /feeds/:feedId (edit metadata; step-up).
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/admin/external-interfaces/feeds/${feedId}`,
      headers: SUPER,
      payload: { displayName: "Mercy Regional ADT — Updated" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().feed.displayName).toBe("Mercy Regional ADT — Updated");

    // route 5 — POST /feeds/:feedId/activate — MUST be a DISTINCT membership from the proposer (D18); SUPER
    // created the feed, so SUPER2 is the compliance co-approver.
    const activated = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/feeds/${feedId}/activate`,
      headers: SUPER2,
    });
    expect(activated.statusCode).toBe(200);
    expect(activated.json().feed.status).toBe("active");

    // route 8 — POST /feeds/:feedId/credentials (mint; step-up).
    const minted = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/feeds/${feedId}/credentials`,
      headers: SUPER,
      payload: { kind: "mllp_channel_password", secret: "s3cr3t-test-value" },
    });
    expect(minted.statusCode).toBe(201);
    expect(minted.json().credential).not.toHaveProperty("secret");

    // route 9 — GET /feeds/:feedId/credentials (list; never ciphertext).
    const creds = await app.inject({
      method: "GET",
      url: `/api/admin/external-interfaces/feeds/${feedId}/credentials`,
      headers: SUPER,
    });
    expect(creds.statusCode).toBe(200);
    expect(creds.json().credentials).toHaveLength(1);

    // route 10 — GET /feeds/:feedId/health (rolling snapshot; null in the in-memory store — still 200).
    const health = await app.inject({
      method: "GET",
      url: `/api/admin/external-interfaces/feeds/${feedId}/health`,
      headers: SUPER,
    });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ health: null });

    // route 6 — POST /feeds/:feedId/suspend (reason required; step-up).
    const suspended = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/feeds/${feedId}/suspend`,
      headers: SUPER,
      payload: { reason: "cert-pin rotation window" },
    });
    expect(suspended.statusCode).toBe(200);
    expect(suspended.json().feed.status).toBe("suspended");

    // route 7 — POST /feeds/:feedId/revoke (terminal; step-up; GAP-153 dual approval held server-side).
    const revokeUrl = `/api/admin/external-interfaces/feeds/${feedId}/revoke`;
    const first = await app.inject({
      method: "POST",
      url: revokeUrl,
      headers: SUPER,
      payload: { reason: "partner offboarded" },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().revokePending).toBe(true);
    expect(first.json().feed.status).toBe("suspended");

    // The same actor cannot also be the second approver.
    const self = await app.inject({
      method: "POST",
      url: revokeUrl,
      headers: SUPER,
      payload: { reason: "partner offboarded" },
    });
    expect(self.statusCode).toBe(403);

    const revoked = await app.inject({
      method: "POST",
      url: revokeUrl,
      headers: SUPER2,
      payload: { reason: "partner offboarded" },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().feed.status).toBe("revoked");
    expect(revoked.json().revokePending).toBe(false);

    await app.close();
  });
});

// ── proposal.routes.ts — §4.1.2: ADT proposal review, routes 11-15 ──────────────────────────────────────
describe("M29-external-interfaces-inject — §4.1.2 inbound-proposal review (routes 11-15)", () => {
  it("route 11 — GET /inbound-proposals lists the review queue", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/external-interfaces/inbound-proposals",
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.length).toBeGreaterThanOrEqual(4);
    await app.close();
  });

  it("route 12 — GET /inbound-proposals/:id (owner-module ABAC gate passes for a m5-authorized actor)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: `/api/admin/external-interfaces/inbound-proposals/${PROPOSAL_DETAIL}`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().proposal.id).toBe(PROPOSAL_DETAIL);
    await app.close();
  });

  it("route 13 — POST /inbound-proposals/:id/accept applies via the owner-module seam (step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/inbound-proposals/${PROPOSAL_ACCEPT}/accept`,
      headers: SUPER,
      payload: { decisionNote: "verified against source" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().proposal.proposalStatus).toBe("accepted");
    await app.close();
  });

  it("route 14 — POST /inbound-proposals/:id/reject requires a ≥40-char rationale (step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/inbound-proposals/${PROPOSAL_REJECT}/reject`,
      headers: SUPER,
      payload: {
        rationale: "Duplicate ADT for a patient already discharged — no chart action warranted.",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().proposal.proposalStatus).toBe("rejected");
    await app.close();
  });

  it("route 15 — POST /inbound-proposals/:id/defer punts to a caseload-RN task, stays pending", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/inbound-proposals/${PROPOSAL_DEFER}/defer`,
      headers: SUPER,
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().proposal.proposalStatus).toBe("pending");
    await app.close();
  });
});

// ── message.routes.ts — §4.1.3: HL7 message search/replay/retry/decrypt, routes 16-22 ───────────────────
describe("M29-external-interfaces-inject — §4.1.3 message search (routes 16, 20 — genuine 200s)", () => {
  it.each([
    ["GET", "/api/admin/external-interfaces/messages/inbound"],
    ["GET", "/api/admin/external-interfaces/messages/outbound"],
  ] as const)(
    "%s %s → 200 empty page (list side is real; single-read side is not — see below)",
    async (method, url) => {
      const { app } = makeServer();
      const res = await app.inject({ method, url, headers: SUPER });
      expect(res.statusCode).toBe(200);
      expect(res.json().items).toEqual([]);
      await app.close();
    },
  );
});

describe("M29-external-interfaces-inject — §4.1.3 message single-read/replay/retry/decrypt (routes 17-19, 21-22 — documented 404s)", () => {
  const messageId = "50000000-0000-4000-8000-000000000001";

  it.each([
    ["GET", `/api/admin/external-interfaces/messages/inbound/${messageId}`],
    ["GET", `/api/admin/external-interfaces/messages/outbound/${messageId}`],
  ] as const)(
    "%s %s → 404 (the in-memory store's single-message read is an honest always-null stub)",
    async (method, url) => {
      const { app } = makeServer();
      const res = await app.inject({ method, url, headers: SUPER });
      expect(res.statusCode).toBe(404);
      await app.close();
    },
  );

  it("POST /messages/inbound/:id/decrypt → 404 (getInboundMessage is null before the 'no DEK' 501 is even reached; step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/messages/inbound/${messageId}/decrypt`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("POST /messages/inbound/:id/replay → 404 (replayInboundMessage always throws NotFoundError this wave; step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/messages/inbound/${messageId}/replay`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("POST /messages/outbound/:id/retry → 404 (retryOutboundMessage always throws NotFoundError this wave; step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/external-interfaces/messages/outbound/${messageId}/retry`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

// ── nppes.routes.ts — §4.1.4: NPPES administration, routes 23-25 ────────────────────────────────────────
describe("M29-external-interfaces-inject — §4.1.4 NPPES administration (routes 23-25)", () => {
  it("route 23 — GET /nppes/providers/:npi → 404 (getNppesProvider is an honest always-null stub)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/external-interfaces/nppes/providers/1234567890",
      headers: SUPER,
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("route 24 — GET /nppes/sync-runs → 200 (real, if empty, page)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/external-interfaces/nppes/sync-runs",
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([]);
    await app.close();
  });

  it("route 25 — POST /nppes/sync-runs from a tenant session → 403 (nppes_platform_job_caller is platform-only, W-XI-12; step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/external-interfaces/nppes/sync-runs",
      headers: SUPER,
      payload: {},
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("route 25 — the SAME request from a platform-operator session clears ABAC and ENQUEUES a run (GAP-045)", async () => {
    const enqueued: Array<{ kind: string; triggeredByMembershipId: string }> = [];
    const { app } = makeServer({
      nppesSyncTrigger: {
        async enqueue(input) {
          enqueued.push(input);
          return { syncRunId: "sync-run-1", jobId: "nppes-manual-sync-run-1" };
        },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/external-interfaces/nppes/sync-runs",
      headers: { ...PLATFORM_OP, "idempotency-key": "nppes-enqueue-manual" },
      payload: {},
    });
    // 202, not 200: an NPPES walk is thousands of rate-limited CMS requests — the route enqueues and
    // answers with the id `GET /nppes/sync-runs` will surface once the worker opens the run row.
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ syncRunId: "sync-run-1", status: "queued" });
    // No explicit `kind` in the body ⇒ a `manual` run stamped with the triggering platform actor.
    expect(enqueued).toEqual([{ kind: "manual", triggeredByMembershipId: MEMBER_SUPER }]);
    await app.close();
  });

  it("route 25 — an explicit `kind` forces that scheduled pass rather than a plain manual run", async () => {
    const enqueued: Array<{ kind: string }> = [];
    const { app } = makeServer({
      nppesSyncTrigger: {
        async enqueue(input) {
          enqueued.push(input);
          return { syncRunId: "sync-run-2", jobId: "nppes-manual-sync-run-2" };
        },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/external-interfaces/nppes/sync-runs",
      headers: { ...PLATFORM_OP, "idempotency-key": "nppes-enqueue-weekly" },
      payload: { kind: "weekly_dissemination" },
    });
    expect(res.statusCode).toBe(202);
    expect(enqueued[0]?.kind).toBe("weekly_dissemination");
    await app.close();
  });

  it("route 25 — requires an idempotency key before it can enqueue", async () => {
    const acceptedJobs: unknown[] = [];
    const { app } = makeServer({
      nppesSyncTrigger: {
        async enqueue(input) {
          acceptedJobs.push(input);
          return { syncRunId: "sync-run-no-key", jobId: "nppes-no-key" };
        },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/external-interfaces/nppes/sync-runs",
      headers: PLATFORM_OP,
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(acceptedJobs).toHaveLength(0);
    await app.close();
  });

  it("route 25 — an enqueue with an unknown outcome stays pending and same-key retry cannot enqueue again", async () => {
    const acceptedJobs: Array<{ kind: string; triggeredByMembershipId: string }> = [];
    const { app } = makeServer({
      nppesSyncTrigger: {
        async enqueue(input) {
          // The queue accepted the job, then its acknowledgement was lost to this process.
          acceptedJobs.push(input);
          throw new Error("synthetic lost queue acknowledgement");
        },
      },
    });
    const headers = { ...PLATFORM_OP, "idempotency-key": "nppes-ambiguous-queue-write" };
    const request = () =>
      app.inject({
        method: "POST",
        url: "/api/admin/external-interfaces/nppes/sync-runs",
        headers,
        payload: {},
      });

    const first = await request();
    const retry = await request();
    expect(first.statusCode).toBe(409);
    expect(first.json().error.code).toBe("IDEMPOTENCY_KEY_STUCK");
    expect(first.json().error.message).toMatch(
      /missing run row does not prove the job was not accepted/i,
    );
    expect(retry.statusCode).toBe(409);
    expect(retry.json().error.code).toBe("IDEMPOTENCY_IN_FLIGHT");
    expect(acceptedJobs).toHaveLength(1);
    await app.close();
  });

  it("route 25 — with NO queue connection the trigger 503s: 'no worker here', not 'no such feature'", async () => {
    const { app } = makeServer(); // trigger unbound — a db-only / REDIS-less boot
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/external-interfaces/nppes/sync-runs",
      headers: { ...PLATFORM_OP, "idempotency-key": "nppes-unbound-queue" },
      payload: {},
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.message).toMatch(/REDIS_URL/);
    await app.close();
  });
});

// ── ops.routes.ts — §4.1.5: read-mostly ops surface, routes 26-27 ───────────────────────────────────────
describe("M29-external-interfaces-inject — §4.1.5 ops surface (routes 26-27)", () => {
  it("route 26 — GET /health/aggregate → 200", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/external-interfaces/health/aggregate",
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().health).toHaveProperty("feedCount");
    await app.close();
  });

  it("route 27 — GET /metrics/listener-status → 200", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/external-interfaces/metrics/listener-status",
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().listeners).toEqual([]);
    await app.close();
  });
});

// ── labs.routes.ts — §4.2: clinician lab surface, routes 28-33 ──────────────────────────────────────────
describe("M29-external-interfaces-inject — §4.2 clinician lab surface (routes 28-33)", () => {
  it("route 28 — GET /observations lists caseload-scoped (here: wide-scope) observations", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/clinical/labs/observations",
      headers: { ...SUPER, "x-test-roles": "administrator,medical_director" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((o: { id: string }) => o.id)).toContain(OBS_ABNORMAL);
    await app.close();
  });

  it("route 28 — GAP-085: a non-org-wide role whose caseload cannot be resolved reads nothing (fails closed)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/clinical/labs/observations",
      headers: { ...SUPER, "x-test-roles": "registered_nurse" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([]);
    await app.close();
  });

  it("route 29 — GET /observations/unmatched surfaces the queue item WITH its result values (§5.2.4)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: "/api/clinical/labs/observations/unmatched",
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    const [item] = res.json().items;
    expect(item.observationId).toBe(OBS_UNMATCHED);
    expect(item.matchMethod).toBe("unmatched");
    // The reviewer cannot decide which patient a result belongs to from an id and a LOINC alone; the
    // detail panel is the whole point of the queue.
    expect(item.values).toHaveLength(1);
    expect(item.values[0]).toMatchObject({ loincCode: "718-7", abnormalFlag: "L" });
    await app.close();
  });

  it("route 30 — GET /observations/:id → 200 (caseload-or-scope ABAC passes via the wide-scope arm)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "GET",
      url: `/api/clinical/labs/observations/${OBS_ABNORMAL}`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().observation.id).toBe(OBS_ABNORMAL);
    await app.close();
  });

  it("route 31 — POST /observations/:id/attach-patient BINDS the unmatched result (GAP-044; step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/clinical/labs/observations/${OBS_UNMATCHED}/attach-patient`,
      headers: SUPER,
      payload: { patientId: ATTACH_PATIENT, note: "MRN typo on the sender side" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      observationId: OBS_UNMATCHED,
      resolution: "manually_matched",
      patientId: ATTACH_PATIENT,
    });
    // Bound items leave the queue.
    const queue = await app.inject({
      method: "GET",
      url: "/api/clinical/labs/observations/unmatched",
      headers: SUPER,
    });
    expect(queue.json().items).toHaveLength(0);
    await app.close();
  });

  it("route 31 — a second bind of the same result is a 409, not a silent re-bind", async () => {
    const { app } = makeServer();
    const bind = () =>
      app.inject({
        method: "POST",
        url: `/api/clinical/labs/observations/${OBS_UNMATCHED}/attach-patient`,
        headers: SUPER,
        payload: { patientId: ATTACH_PATIENT },
      });
    expect((await bind()).statusCode).toBe(200);
    expect((await bind()).statusCode).toBe(409);
    await app.close();
  });

  it("route 31 — a patient with no provider entity is refused (ARCH-011), not filed against a null agency", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/clinical/labs/observations/${OBS_UNMATCHED}/attach-patient`,
      headers: SUPER,
      payload: { patientId: PATIENT_NO_AGENCY },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toMatch(/provider entity/i);
    await app.close();
  });

  it("route 32 — POST /observations/:id/discard tombstones the queue item (GAP-044; step-up)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/clinical/labs/observations/${OBS_UNMATCHED}/discard`,
      headers: SUPER,
      payload: { reason: "duplicate result, already reconciled" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ observationId: OBS_UNMATCHED, resolution: "discarded" });
    const queue = await app.inject({
      method: "GET",
      url: "/api/clinical/labs/observations/unmatched",
      headers: SUPER,
    });
    expect(queue.json().items).toHaveLength(0);
    await app.close();
  });

  it("route 32 — a sub-10-character discard reason is refused at the boundary (§5.2.4)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/clinical/labs/observations/${OBS_UNMATCHED}/discard`,
      headers: SUPER,
      payload: { reason: "dupe" },
    });
    expect(res.statusCode).toBe(422);
    await app.close();
  });

  it("route 33 — POST /observations/:id/acknowledge-abnormal → 200 (RN clears the M36 badge on a flagged result)", async () => {
    const { app } = makeServer();
    const res = await app.inject({
      method: "POST",
      url: `/api/clinical/labs/observations/${OBS_ABNORMAL}/acknowledge-abnormal`,
      headers: SUPER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      acknowledged: true,
      observationId: OBS_ABNORMAL,
      acknowledgedBy: MEMBER_SUPER,
    });
    // GAP-152 — the acknowledgement is PERSISTED: a later read carries it, and a repeat keeps the first stamp.
    const stamped = res.json().acknowledgedAt as string;
    expect(stamped).toBeTruthy();
    const again = await app.inject({
      method: "POST",
      url: `/api/clinical/labs/observations/${OBS_ABNORMAL}/acknowledge-abnormal`,
      headers: SUPER,
    });
    expect(again.json().acknowledgedAt).toBe(stamped);
    await app.close();
  });
});

// ── F-181 — feed input policy: canonical cert pin, production `mllp_plain` refusal, destination deny ─────────
describe("M29-external-interfaces-inject — F-181 feed input policy", () => {
  const FEEDS = "/api/admin/external-interfaces/feeds";
  let certPem = "";
  beforeEach(() => {
    if (certPem) return;
    const dir = mkdtempSync(join(tmpdir(), "m29-feed-input-"));
    try {
      execFileSync("openssl", [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        join(dir, "k.pem"),
        "-out",
        join(dir, "c.pem"),
        "-days",
        "1",
        "-subj",
        "/CN=f178-lab-receiver",
      ]);
      certPem = readFileSync(join(dir, "c.pem"), "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const outbound = (over: Record<string, unknown> = {}) => ({
    kind: "orm_outbound",
    displayName: "Quest ORM",
    host: "lab.example.org",
    port: 6200,
    protocol: "mllp_tls",
    ...over,
  });

  it("a PEM on create is converted to the canonical DER-sha256 pin server-side", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const res = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ channelCertPem: certPem }),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().feed.channelCertPin).toBe(certPinFromPem(certPem));
    await app.close();
  });

  it("a raw 64-hex pin is still accepted unchanged", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const pin = "ab".repeat(32);
    const res = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ channelCertPin: pin }),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().feed.channelCertPin).toBe(pin);
    await app.close();
  });

  it("a PEM together with a DIFFERENT pin is refused (422 CERT_PIN_MISMATCH); garbage PEM is refused (422 CERT_PEM_INVALID)", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const mismatch = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ channelCertPem: certPem, channelCertPin: "cd".repeat(32) }),
    });
    expect(mismatch.statusCode).toBe(422);
    expect(JSON.stringify(mismatch.json())).toContain("CERT_PIN_MISMATCH");
    const garbage = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({
        channelCertPem: "-----BEGIN CERTIFICATE-----\nnot-a-cert\n-----END CERTIFICATE-----".padEnd(
          80,
          " ",
        ),
      }),
    });
    expect(garbage.statusCode).toBe(422);
    expect(JSON.stringify(garbage.json())).toContain("CERT_PEM_INVALID");
    await app.close();
  });

  it("production: creating an OUTBOUND mllp_plain feed is refused (422 PLAIN_MLLP_REFUSED); mllp_tls and non-production plain are fine", async () => {
    const prod = makeServer({ env: { NODE_ENV: "production" } });
    const refused = await prod.app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ protocol: "mllp_plain" }),
    });
    expect(refused.statusCode).toBe(422);
    expect(JSON.stringify(refused.json())).toContain("PLAIN_MLLP_REFUSED");
    const tlsOk = await prod.app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound(),
    });
    expect(tlsOk.statusCode).toBe(201);
    await prod.app.close();

    const dev = makeServer({ env: { NODE_ENV: "development" } });
    const devPlain = await dev.app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ protocol: "mllp_plain" }),
    });
    expect(devPlain.statusCode).toBe(201);
    await dev.app.close();
  });

  it("a plain outbound feed created before the deployment became production cannot be ACTIVATED in production", async () => {
    const env: Record<string, string | undefined> = { NODE_ENV: "development" };
    const { app } = makeServer({ env });
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ protocol: "mllp_plain" }),
    });
    expect(created.statusCode).toBe(201);
    const feedId = created.json().feed.id as string;
    env.NODE_ENV = "production";
    const activate = await app.inject({
      method: "POST",
      url: `${FEEDS}/${feedId}/activate`,
      headers: SUPER2,
    });
    expect(activate.statusCode).toBe(422);
    expect(JSON.stringify(activate.json())).toContain("PLAIN_MLLP_REFUSED");
    await app.close();
  });

  it("a link-local / metadata destination is refused on create and on update (422 DESTINATION_REFUSED)", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "development" } });
    const bad = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ host: "169.254.169.254" }),
    });
    expect(bad.statusCode).toBe(422);
    expect(JSON.stringify(bad.json())).toContain("DESTINATION_REFUSED");
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound(),
    });
    const feedId = created.json().feed.id as string;
    const upd = await app.inject({
      method: "PATCH",
      url: `${FEEDS}/${feedId}`,
      headers: SUPER,
      payload: { host: "metadata.google.internal" },
    });
    expect(upd.statusCode).toBe(422);
    expect(JSON.stringify(upd.json())).toContain("DESTINATION_REFUSED");
    await app.close();
  });
});

// ── F-182 — the production `mllp_plain` refusal covers INBOUND feeds too ────────────────────────────────────
describe("M29-external-interfaces-inject — F-182 inbound mllp_plain", () => {
  const FEEDS = "/api/admin/external-interfaces/feeds";
  const inbound = (over: Record<string, unknown> = {}) => ({
    kind: "adt_inbound",
    displayName: "Partner ADT",
    port: 6300,
    protocol: "mllp_tls",
    ...over,
  });

  it("production: creating an INBOUND mllp_plain feed is refused (422 PLAIN_MLLP_REFUSED, says inbound); inbound mllp_tls is fine", async () => {
    const prod = makeServer({ env: { NODE_ENV: "production" } });
    for (const kind of ["adt_inbound", "lab_inbound"]) {
      const refused = await prod.app.inject({
        method: "POST",
        url: FEEDS,
        headers: SUPER,
        payload: inbound({ kind, protocol: "mllp_plain" }),
      });
      expect(refused.statusCode).toBe(422);
      expect(JSON.stringify(refused.json())).toContain("PLAIN_MLLP_REFUSED");
      expect(JSON.stringify(refused.json())).toContain("inbound");
    }
    const tlsOk = await prod.app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: inbound(),
    });
    expect(tlsOk.statusCode).toBe(201);
    await prod.app.close();
  });

  it("non-production: an inbound mllp_plain feed can still be created (the listener enforces the opt-in at bind time)", async () => {
    const dev = makeServer({ env: { NODE_ENV: "development" } });
    const res = await dev.app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: inbound({ protocol: "mllp_plain" }),
    });
    expect(res.statusCode).toBe(201);
    await dev.app.close();
  });

  it("a plain INBOUND feed created before the deployment became production cannot be ACTIVATED in production", async () => {
    const env: Record<string, string | undefined> = { NODE_ENV: "development" };
    const { app } = makeServer({ env });
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: inbound({ protocol: "mllp_plain" }),
    });
    expect(created.statusCode).toBe(201);
    const feedId = created.json().feed.id as string;
    env.NODE_ENV = "production";
    const activate = await app.inject({
      method: "POST",
      url: `${FEEDS}/${feedId}/activate`,
      headers: SUPER2,
    });
    expect(activate.statusCode).toBe(422);
    expect(JSON.stringify(activate.json())).toContain("PLAIN_MLLP_REFUSED");
    await app.close();
  });
});

// ── F-183 — per-feed reclaim policy: receiver-dedupe flag + in_flight lease ──────────────────────────────────
describe("M29-external-interfaces-inject — F-183 feed reclaim policy", () => {
  const FEEDS = "/api/admin/external-interfaces/feeds";
  const outbound = (over: Record<string, unknown> = {}) => ({
    kind: "orm_outbound",
    displayName: "Quest ORM",
    host: "lab.example.org",
    port: 6300,
    protocol: "mllp_tls",
    ...over,
  });

  it("defaults are the SAFE ones: the receiver is NOT assumed to dedupe, and the lease is the platform default (null)", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const res = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound(),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().feed).toMatchObject({
      receiverDedupesControlId: false,
      inFlightLeaseSeconds: null,
    });
    await app.close();
  });

  it("create → get round-trips an explicit dedupe declaration and a per-feed lease", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ receiverDedupesControlId: true, inFlightLeaseSeconds: 120 }),
    });
    expect(created.statusCode).toBe(201);
    const feedId = created.json().feed.id as string;
    const got = await app.inject({ method: "GET", url: `${FEEDS}/${feedId}`, headers: SUPER });
    expect(got.statusCode).toBe(200);
    expect(got.json().feed).toMatchObject({
      receiverDedupesControlId: true,
      inFlightLeaseSeconds: 120,
    });
    await app.close();
  });

  it("update changes each independently; an omitted field is unchanged and an explicit null CLEARS the lease", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound({ receiverDedupesControlId: true, inFlightLeaseSeconds: 600 }),
    });
    const feedId = created.json().feed.id as string;

    const lease = await app.inject({
      method: "PATCH",
      url: `${FEEDS}/${feedId}`,
      headers: SUPER,
      payload: { inFlightLeaseSeconds: 900 },
    });
    expect(lease.statusCode).toBe(200);
    expect(lease.json().feed).toMatchObject({
      receiverDedupesControlId: true,
      inFlightLeaseSeconds: 900,
    });

    const flag = await app.inject({
      method: "PATCH",
      url: `${FEEDS}/${feedId}`,
      headers: SUPER,
      payload: { receiverDedupesControlId: false },
    });
    expect(flag.json().feed).toMatchObject({
      receiverDedupesControlId: false,
      inFlightLeaseSeconds: 900,
    });

    const cleared = await app.inject({
      method: "PATCH",
      url: `${FEEDS}/${feedId}`,
      headers: SUPER,
      payload: { inFlightLeaseSeconds: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().feed).toMatchObject({
      receiverDedupesControlId: false,
      inFlightLeaseSeconds: null,
    });
    await app.close();
  });

  // GAP-043 (§4.11.5) - per-feed listener-down threshold (tighten-only, 60..300 s) and expected quiet windows.
  it("listener-down config: defaults to null, round-trips on update, and null clears it", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound(),
    });
    expect(created.json().feed).toMatchObject({
      listenerDownThresholdSeconds: null,
      expectedQuietWindows: null,
    });
    const feedId = created.json().feed.id as string;
    const windows = [
      { days: [1, 2, 3, 4, 5], start: "20:00", end: "06:00", tz: "America/New_York" },
    ];
    const set = await app.inject({
      method: "PATCH",
      url: `${FEEDS}/${feedId}`,
      headers: SUPER,
      payload: { listenerDownThresholdSeconds: 120, expectedQuietWindows: windows },
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().feed).toMatchObject({
      listenerDownThresholdSeconds: 120,
      expectedQuietWindows: windows,
    });
    const cleared = await app.inject({
      method: "PATCH",
      url: `${FEEDS}/${feedId}`,
      headers: SUPER,
      payload: { listenerDownThresholdSeconds: null, expectedQuietWindows: null },
    });
    expect(cleared.json().feed).toMatchObject({
      listenerDownThresholdSeconds: null,
      expectedQuietWindows: null,
    });
    await app.close();
  });

  it("the threshold can be TIGHTENED to 60s but never loosened above the 5 minute default - 422", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound(),
    });
    const feedId = created.json().feed.id as string;
    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url: `${FEEDS}/${feedId}`, headers: SUPER, payload });
    expect((await patch({ listenerDownThresholdSeconds: 60 })).statusCode).toBe(200);
    expect((await patch({ listenerDownThresholdSeconds: 300 })).statusCode).toBe(200);
    for (const bad of [59, 301, 900, 0, 90.5]) {
      expect((await patch({ listenerDownThresholdSeconds: bad })).statusCode).toBe(422);
    }
    await app.close();
  });

  it("a quiet window with an unknown zone, equal start/end, or a malformed time is refused with a stable code - 422", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound(),
    });
    const feedId = created.json().feed.id as string;
    const patch = (window: Record<string, unknown>) =>
      app.inject({
        method: "PATCH",
        url: `${FEEDS}/${feedId}`,
        headers: SUPER,
        payload: {
          expectedQuietWindows: [{ days: [0], start: "01:00", end: "02:00", tz: "UTC", ...window }],
        },
      });
    const unknownZone = await patch({ tz: "Mars/Olympus" });
    expect(unknownZone.statusCode).toBe(422);
    expect(JSON.stringify(unknownZone.json())).toContain("QUIET_WINDOW_INVALID");
    expect((await patch({ start: "01:00", end: "01:00" })).statusCode).toBe(422);
    expect((await patch({ start: "25:00" })).statusCode).toBe(422);
    expect((await patch({ days: [7] })).statusCode).toBe(422);
    expect((await patch({})).statusCode).toBe(200);
    await app.close();
  });

  it("a lease outside the 60..3600 s bounds (or a non-integer / non-boolean value) is refused at the boundary — 422", async () => {
    const { app } = makeServer({ env: { NODE_ENV: "production" } });
    for (const bad of [59, 3601, 0, -5, 90.5]) {
      const res = await app.inject({
        method: "POST",
        url: FEEDS,
        headers: SUPER,
        payload: outbound({ inFlightLeaseSeconds: bad }),
      });
      expect(res.statusCode, `create lease ${bad}`).toBe(422);
    }
    const created = await app.inject({
      method: "POST",
      url: FEEDS,
      headers: SUPER,
      payload: outbound(),
    });
    const feedId = created.json().feed.id as string;
    for (const bad of [59, 3601, "300"]) {
      const res = await app.inject({
        method: "PATCH",
        url: `${FEEDS}/${feedId}`,
        headers: SUPER,
        payload: { inFlightLeaseSeconds: bad },
      });
      expect(res.statusCode, `update lease ${String(bad)}`).toBe(422);
    }
    const notBool = await app.inject({
      method: "PATCH",
      url: `${FEEDS}/${feedId}`,
      headers: SUPER,
      payload: { receiverDedupesControlId: "yes" },
    });
    expect(notBool.statusCode).toBe(422);
    // The bounds themselves are valid.
    for (const ok of [60, 3600]) {
      const res = await app.inject({
        method: "PATCH",
        url: `${FEEDS}/${feedId}`,
        headers: SUPER,
        payload: { inFlightLeaseSeconds: ok },
      });
      expect(res.statusCode, `update lease ${ok}`).toBe(200);
    }
    await app.close();
  });
});
