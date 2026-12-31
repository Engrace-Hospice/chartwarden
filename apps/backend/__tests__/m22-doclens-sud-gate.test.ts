// apps/backend/__tests__/m22-doclens-sud-gate.test.ts — GAP-067: the DocLens review surface must not hand
// decrypted 42 CFR Part 2 content to every `intake.review` holder.
//
// Two layers, because the control is enforced at both (route predicate composes, service layer redacts):
//   1. the pure gate (`sud-content-gate.ts`) the service applies to a loaded workspace / page request;
//   2. the real routes through the full M1 chain via `inject`, with the REAL guards composing
//      `extraction_reviewer_eligible` + `sud_consent_present`, over a fake service that applies the gate.
// No DB: the live-suite cases that exercise the Drizzle service are in f237-doclens-review.live.test.ts.
import {
  createInMemoryEffectivePermissionStore,
  createPredicateRegistry,
  expandSuperadminRoles,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
  stripPlatformAuthority,
} from "@chartwarden/auth";
import type { DbClient } from "@chartwarden/db";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import {
  type ReviewWorkspace,
  type ReviewWorkspaceService,
  assertBatchStillFiledUnder,
  batchProvenFiledPatientOnly,
} from "../src/modules/22-documents/extraction/review-workspace";
import {
  type WardenLensPlatformSupportAccess,
  registerDocLensReviewWorkspaceRoutes,
} from "../src/modules/22-documents/extraction/review-workspace-routes";
import {
  type SudContentAccess,
  type SudStatus,
  assertSudPageReadable,
  redactSudWorkspace,
  resolveSudContentAccess,
} from "../src/modules/22-documents/extraction/sud-content-gate";

const ORG = "org_a";
const BATCH = "b0000000-0000-4000-8000-0000000000aa";
const PATIENT = "11111111-1111-4111-8111-111111111111";
const SUPPORT_SESSION = "22222222-2222-4222-8222-222222222222";
const PLATFORM_ORG = "33333333-3333-4333-8333-333333333333";

function workspaceFixture(sudStatus: ReviewWorkspace["sud"]["status"]): ReviewWorkspace {
  return {
    batch: {
      id: BATCH,
      status: "in_review",
      sourceChannel: "fax",
      uploadedAt: "2026-10-01T00:00:00.000Z",
      documentId: "d0000000-0000-4000-8000-000000000001",
      patientId: PATIENT,
      patientName: "Doclens, Mae",
      referralId: null,
      identityStatus: null,
      recordsRequestConflict: null,
    },
    sud: {
      status: sudStatus,
      detectorRef: "rules@1",
      resolvedAt: null,
      resolvedByMembershipId: null,
      contentRedacted: false,
      indicators: [
        { page: 2, category: "medication", ruleId: "r1", term: "Methadone", bbox: [1, 2, 3, 4] },
      ],
    },
    pages: [],
    documents: [],
    jobs: [],
    review: null,
    candidates: [
      {
        id: "e1",
        jobId: "j1",
        documentType: "hp",
        fieldPath: "patient.phoneHome",
        description: null,
        riskLevel: "low",
        confidence: 0.99,
        value: "(503) 555-0142",
        page: 1,
        bbox: [0, 0, 1, 1],
        vision: { status: "not_required", observedValue: null },
        sudDetected: false,
        codingFlags: [],
        writebackTarget: true,
        redacted: false,
        decision: null,
      },
      {
        id: "e2",
        jobId: "j1",
        documentType: "hp",
        fieldPath: "medications[0].name",
        description: null,
        riskLevel: "high",
        confidence: 0.9,
        value: "Methadone 20 mg",
        page: 2,
        bbox: [0, 0, 1, 1],
        vision: { status: "disagreed", observedValue: "Methadone 20 mg PO q8h" },
        sudDetected: true,
        codingFlags: [{ kind: "k", code: "F11.20", suggest: [], detail: "opioid dependence" }],
        writebackTarget: false,
        redacted: false,
        decision: {
          id: "dec1",
          decision: "edit",
          editedValue: "Methadone 30 mg",
          reason: "dose per MAR",
          partOfBulkApprove: false,
          decidedAt: "2026-10-01T01:00:00.000Z",
        },
      },
    ],
  };
}

const access = (o: {
  eligible: boolean;
  consent: boolean;
  administratorOverride?: boolean;
}): SudContentAccess => ({
  administratorOverride: async () => o.administratorOverride === true,
  reviewerEligible: async () => o.eligible,
  consentPresent: async () => o.consent,
});

describe("GAP-067 — pure SUD content gate", () => {
  it("redacts SUD-detected candidates and the evidence for a viewer without access", () => {
    const out = redactSudWorkspace(workspaceFixture("detected"));
    const sud = out.candidates.find((c) => c.id === "e2");
    expect(sud).toMatchObject({
      value: null,
      redacted: true,
      codingFlags: [],
      vision: { status: "disagreed", observedValue: null },
      decision: { editedValue: null, reason: null },
    });
    expect(out.sud.indicators).toEqual([]);
    expect(out.sud.contentRedacted).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/methadone|F11\.20|opioid/i);
  });

  it("leaves non-SUD candidates in the same batch readable", () => {
    const out = redactSudWorkspace(workspaceFixture("detected"));
    expect(out.candidates.find((c) => c.id === "e1")).toMatchObject({
      value: "(503) 555-0142",
      redacted: false,
    });
  });

  it("does not mutate the loaded workspace", () => {
    const ws = workspaceFixture("confirmed");
    redactSudWorkspace(ws);
    expect(ws.candidates[1]?.value).toBe("Methadone 20 mg");
    expect(ws.sud.indicators).toHaveLength(1);
  });

  it("denies when no access is supplied, and when a probe throws or answers false", async () => {
    const target = { sudStatus: "confirmed", patientId: PATIENT } as const;
    expect(await resolveSudContentAccess(undefined, target)).toBe(false);
    expect(await resolveSudContentAccess(access({ eligible: false, consent: true }), target)).toBe(
      false,
    );
    expect(
      await resolveSudContentAccess(
        {
          reviewerEligible: async () => true,
          consentPresent: async () => {
            throw new Error("consent seam down");
          },
        },
        target,
      ),
    ).toBe(false);
    expect(
      await resolveSudContentAccess(
        {
          reviewerEligible: async () => {
            throw new Error("predicate down");
          },
          consentPresent: async () => true,
        },
        target,
      ),
    ).toBe(false);
    expect(await resolveSudContentAccess(access({ eligible: true, consent: true }), target)).toBe(
      true,
    );
  });

  it("asks the consent probe about the BATCH's patient, never anything else", async () => {
    const seen: string[] = [];
    await resolveSudContentAccess(
      {
        reviewerEligible: async () => true,
        consentPresent: async (patientId) => {
          seen.push(patientId);
          return true;
        },
      },
      { sudStatus: "confirmed", patientId: PATIENT },
    );
    expect(seen).toEqual([PATIENT]);
  });

  it("admits an explicit tenant-administrator override before licence or consent probes", async () => {
    const probes: string[] = [];
    const allowed = await resolveSudContentAccess(
      {
        administratorOverride: async () => {
          probes.push("administrator");
          return true;
        },
        reviewerEligible: async () => {
          probes.push("licence");
          return false;
        },
        consentPresent: async () => {
          probes.push("consent");
          return false;
        },
      },
      { sudStatus: "confirmed", patientId: PATIENT },
    );
    expect(allowed).toBe(true);
    expect(probes).toEqual(["administrator"]);
  });

  it("fails closed when the administrator-override probe throws", async () => {
    expect(
      await resolveSudContentAccess(
        {
          administratorOverride: async () => {
            throw new Error("role resolution failed");
          },
          reviewerEligible: async () => false,
          consentPresent: async () => true,
        },
        { sudStatus: "confirmed", patientId: PATIENT },
      ),
    ).toBe(false);
  });

  // The behaviour matrix (status x licensed-eligible x consent). `true` = Part 2 content readable.
  const MATRIX: ReadonlyArray<readonly [SudStatus, boolean, boolean, boolean]> = [
    // status, eligible, consent, readable
    ["not_detected", false, false, true], // not Part 2 content
    ["not_detected", true, true, true],
    ["rejected", false, false, true], // a false positive is not Part 2 content
    ["rejected", true, false, true],
    ["detected", true, false, true], // adjudicating a detection is internal use: no consent needed
    ["detected", true, true, true],
    ["detected", false, true, false], // consent never substitutes for the licence
    ["detected", false, false, false],
    ["confirmed", true, true, true],
    ["confirmed", true, false, false], // confirmed Part 2 content needs consent on file again
    ["confirmed", false, true, false],
    ["confirmed", false, false, false],
  ];
  it.each(MATRIX)(
    "matrix: %s eligible=%s consent=%s -> readable=%s",
    async (status, eligible, consent, readable) => {
      const target = { sudStatus: status, patientId: PATIENT };
      expect(await resolveSudContentAccess(access({ eligible, consent }), target)).toBe(readable);
    },
  );

  it("a detected batch needs no consent lookup, so a down consent seam cannot blind the adjudicator", async () => {
    const consentCalls: string[] = [];
    const ok = await resolveSudContentAccess(
      {
        reviewerEligible: async () => true,
        consentPresent: async (p) => {
          consentCalls.push(p);
          throw new Error("consent seam down");
        },
      },
      { sudStatus: "detected", patientId: PATIENT },
    );
    expect(ok).toBe(true);
    expect(consentCalls).toEqual([]);
  });

  it("a patientless batch: detected is adjudicable by an eligible reviewer, confirmed is denied", async () => {
    const a = access({ eligible: true, consent: true });
    expect(await resolveSudContentAccess(a, { sudStatus: "detected", patientId: null })).toBe(true);
    expect(await resolveSudContentAccess(a, { sudStatus: "confirmed", patientId: null })).toBe(
      false,
    );
  });

  it("page images: a detected or confirmed batch is refused (403) without access; others pass", () => {
    expect(() => assertSudPageReadable("detected", false)).toThrowError(/Part 2|restricted/i);
    expect(() => assertSudPageReadable("confirmed", false)).toThrowError();
    expect(() => assertSudPageReadable("detected", true)).not.toThrow();
    expect(() => assertSudPageReadable("not_detected", false)).not.toThrow();
    expect(() => assertSudPageReadable("rejected", false)).not.toThrow();
  });
});

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────
interface Persona {
  readonly licensed: boolean;
  readonly consent: boolean;
  readonly roles?: readonly string[];
  readonly actorKind?: "user" | "ai" | "system";
}

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  request.context.attributes.membershipId = user;
  request.context.attributes.actorKind = PERSONAS[user]?.actorKind ?? "user";
  request.context.organizationId = ORG;
  request.context.roles = PERSONAS[user]?.roles ? [...PERSONAS[user]!.roles!] : ["rn"];
  // What the platform console guard does to a request from outside PLATFORM_CONSOLE_ALLOWED_CIDRS (CW-AC-22), through the real helper.
  if (request.headers["x-test-stripped"] === "1") stripPlatformAuthority(request.context);
}

const PERSONAS: Record<string, Persona> = {
  rn_ok: { licensed: true, consent: true },
  rn_no_consent: { licensed: true, consent: false },
  aide_consent: { licensed: false, consent: true },
  rn_seam_down: { licensed: true, consent: true },
  tenant_administrator: { licensed: false, consent: false, roles: ["administrator"] },
  tenant_org_admin: { licensed: false, consent: false, roles: ["org_admin"] },
  platform_superadmin: {
    licensed: false,
    consent: false,
    roles: expandSuperadminRoles(["superadmin"]),
  },
  platform_operator: { licensed: false, consent: false, roles: ["platform_ops"] },
  // A platform operator who ALSO holds a real tenant administrator row (a platform home org, a single-tenant deployment).
  platform_operator_tenant_admin: {
    licensed: false,
    consent: false,
    roles: ["platform_ops", "administrator"],
  },
  ai_administrator: {
    licensed: false,
    consent: false,
    roles: ["administrator"],
    actorKind: "ai",
  },
  ai_superadmin: {
    licensed: false,
    consent: false,
    roles: expandSuperadminRoles(["superadmin"]),
    actorKind: "ai",
  },
  system_administrator: {
    licensed: false,
    consent: false,
    roles: ["administrator"],
    actorKind: "system",
  },
};

function makeServer(
  sudStatus: ReviewWorkspace["sud"]["status"] = "detected",
  opts: {
    supportAllowed?: boolean;
    workspaceFails?: boolean;
    renderFails?: boolean;
    supportScope?: "organization_scoped" | "patient_scoped";
    /** A db the read-audit hook writes through; omitted = no emission (the default for these route tests). */
    auditDb?: DbClient;
  } = {},
) {
  const routeAuditConfigs: Record<string, { failClosed?: boolean } | undefined> = {};
  const calls = {
    routeAuditConfigs,
    contentScopes: [] as Array<
      | { readonly patientContentOnly: boolean; readonly expectedPatientId: string | null }
      | undefined
    >,
    consentPatients: [] as string[],
    /** The patient a response asked the read audit to name (`readAuditPatientId`). */
    auditedPatients: [] as unknown[],
    renders: 0,
    supportResolutions: [] as string[],
    supportAudits: [] as Array<{
      patientId: string | null;
      resourceKind: string;
      pageNumber?: number;
    }>,
  };
  const store = createInMemoryEffectivePermissionStore(
    Object.keys(PERSONAS).map((userId) => ({
      orgId: ORG,
      userId,
      grants: [
        { roleKey: "seed", enabled: true, expiresAt: null, permissionKeys: ["intake.review"] },
      ],
    })),
  );
  registerEffectivePermissionResolver(store.store);
  const reg = createPredicateRegistry();
  reg.register("extraction_reviewer_eligible", async (context, target) =>
    target.sudReview === true ? PERSONAS[context.userId]?.licensed === true : false,
  );
  reg.register("sud_consent_present", async (context, target) => {
    if (context.userId === "rn_seam_down") throw new Error("consent seam unavailable");
    calls.consentPatients.push(String(target.patientId));
    return PERSONAS[context.userId]?.consent === true && target.patientId === PATIENT;
  });
  registerAbacRegistry(reg);

  const service = {
    async getBatchPatientId() {
      return PATIENT;
    },
    async getWorkspace(
      _org: string,
      _id: string,
      _membership: string,
      access?: SudContentAccess,
      scope?: { readonly patientContentOnly: boolean; readonly expectedPatientId: string | null },
    ) {
      calls.contentScopes.push(scope);
      if (opts.workspaceFails) throw new Error("synthetic workspace failure");
      const ws = workspaceFixture(sudStatus);
      const allowed = await resolveSudContentAccess(access, {
        sudStatus,
        patientId: ws.batch.patientId,
      });
      return allowed ? ws : redactSudWorkspace(ws);
    },
    async renderPage(
      _org: string,
      _id: string,
      _page: number,
      _correlationId: string,
      access?: SudContentAccess,
      scope?: { readonly patientContentOnly: boolean; readonly expectedPatientId: string | null },
    ) {
      calls.contentScopes.push(scope);
      if (opts.renderFails) throw new Error("synthetic render failure");
      assertSudPageReadable(
        sudStatus,
        await resolveSudContentAccess(access, { sudStatus, patientId: PATIENT }),
      );
      calls.renders += 1;
      return { png: new Uint8Array([1]), pageWidth: 1, pageHeight: 1, patientId: PATIENT };
    },
  } as unknown as ReviewWorkspaceService;

  const platformSupportAccess: WardenLensPlatformSupportAccess = {
    async runAuthorizedRead(input, resolvePatient, read) {
      calls.supportResolutions.push(input.supportSessionId);
      if (opts.supportAllowed === false) throw new Error("support session denied");
      const patientId = await resolvePatient(ORG);
      const result = await read(ORG, patientId, opts.supportScope ?? "organization_scoped");
      calls.supportAudits.push({
        patientId,
        resourceKind: input.resourceKind,
        ...(input.pageNumber === undefined ? {} : { pageNumber: input.pageNumber }),
      });
      return result;
    },
  };

  const app = buildServer({
    authenticate: headerAuth,
    security: { rateLimitEnabled: false },
    ...(opts.auditDb ? { db: opts.auditDb, readAuditPrefixes: ["/api/v1/intake"] } : {}),
  });
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      routeAuditConfigs[`${method} ${route.url}`] = (
        route.config as { auditRead?: { failClosed?: boolean } } | undefined
      )?.auditRead;
    }
  });
  app.addHook("onSend", async (request) => {
    calls.auditedPatients.push(request.context.attributes.readAuditPatientId);
  });
  registerDocLensReviewWorkspaceRoutes(app, service, platformSupportAccess);
  return { app, calls };
}

const as = (user: string) => ({ "x-test-user": user });
const workspaceUrl = `/api/v1/intake/uploads/${BATCH}/workspace`;
const imageUrl = `/api/v1/intake/uploads/${BATCH}/pages/1/image`;
const platformWorkspaceUrl = `/api/v1/platform/organizations/${PLATFORM_ORG}/intake/uploads/${BATCH}/workspace?supportSessionId=${SUPPORT_SESSION}`;
const platformImageUrl = `/api/v1/platform/organizations/${PLATFORM_ORG}/intake/uploads/${BATCH}/pages/1/image?supportSessionId=${SUPPORT_SESSION}`;

beforeEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
});
afterEach(() => {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
});

describe("GAP-067 — DocLens review routes compose the Part 2 need-to-know check", () => {
  it("a licensed reviewer with Part 2 consent on file sees a confirmed batch's SUD values and evidence", async () => {
    const { app, calls } = makeServer("confirmed");
    const res = await app.inject({ method: "GET", url: workspaceUrl, headers: as("rn_ok") });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.sud.contentRedacted).toBe(false);
    expect(body.sud.indicators).toHaveLength(1);
    expect(body.candidates[1].value).toBe("Methadone 20 mg");
    // The predicate is asked about the BATCH's patient (server-derived), not a client-supplied one.
    expect(calls.consentPatients).toEqual([PATIENT]);
  });

  it("a tenant page-image read asks the read audit to name the patient the packet is filed under", async () => {
    const { app, calls } = makeServer("confirmed");
    const res = await app.inject({ method: "GET", url: imageUrl, headers: as("rn_ok") });
    expect(res.statusCode).toBe(200);
    expect(calls.auditedPatients).toEqual([PATIENT]);
  });

  it("every Part 2 content read route, tenant and platform, declares a fail-closed read audit", () => {
    const { calls } = makeServer("confirmed");
    const configs = calls.routeAuditConfigs;
    for (const route of [
      "GET /api/v1/intake/uploads/:id/workspace",
      "GET /api/v1/intake/uploads/:id/pages/:page/image",
      "GET /api/v1/platform/organizations/:organizationId/intake/uploads/:id/workspace",
      "GET /api/v1/platform/organizations/:organizationId/intake/uploads/:id/pages/:page/image",
    ]) {
      expect(configs[route]?.failClosed, route).toBe(true);
    }
  });

  it("refuses both tenant reads, returning no record, when the read-audit write fails", async () => {
    let auditWrites = 0;
    const failingDb = {
      transaction: async () => {
        auditWrites += 1;
        throw new Error("synthetic audit outage");
      },
    } as unknown as DbClient;
    const { app } = makeServer("confirmed", { auditDb: failingDb });
    for (const url of [workspaceUrl, imageUrl]) {
      const before = auditWrites;
      const res = await app.inject({ method: "GET", url, headers: as("rn_ok") });
      expect(auditWrites, `${url} reached the audit write`).toBe(before + 1);
      expect(res.statusCode, url).toBe(500);
      expect(res.body, url).not.toContain("Methadone");
      expect(res.headers["content-type"], url).not.toContain("image/png");
    }
  });

  it("a licensed reviewer with NO consent sees a PENDING detection (adjudicating it is internal use)", async () => {
    const { app, calls } = makeServer("detected");
    const res = await app.inject({
      method: "GET",
      url: workspaceUrl,
      headers: as("rn_no_consent"),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().sud.contentRedacted).toBe(false);
    expect(res.json().candidates[1].value).toBe("Methadone 20 mg");
    expect(calls.consentPatients).toEqual([]);
  });

  it("a licensed reviewer with NO consent gets a CONFIRMED batch's SUD values and evidence redacted", async () => {
    const { app } = makeServer("confirmed");
    const res = await app.inject({
      method: "GET",
      url: workspaceUrl,
      headers: as("rn_no_consent"),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().sud).toMatchObject({ contentRedacted: true, indicators: [] });
    expect(res.json().candidates[1]).toMatchObject({ value: null, redacted: true });
    expect(res.body).not.toMatch(/methadone/i);
    // Non-SUD fields on the same batch remain available for review.
    expect(res.json().candidates[0].value).toBe("(503) 555-0142");
  });

  it("a licensed reviewer WITH consent reads a confirmed batch", async () => {
    const { app } = makeServer("confirmed");
    const res = await app.inject({ method: "GET", url: workspaceUrl, headers: as("rn_ok") });
    expect(res.json().candidates[1].value).toBe("Methadone 20 mg");
  });

  it("an unlicensed reviewer is redacted even when consent is on file, pending or confirmed", async () => {
    const { app } = makeServer("detected");
    const res = await app.inject({ method: "GET", url: workspaceUrl, headers: as("aide_consent") });
    expect(res.statusCode).toBe(200);
    expect(res.json().candidates[1].value).toBeNull();
  });

  it.each(["tenant_administrator", "tenant_org_admin"])(
    "%s reads a confirmed batch and its page without a clinical licence or patient consent",
    async (user) => {
      const { app, calls } = makeServer("confirmed");
      const workspace = await app.inject({ method: "GET", url: workspaceUrl, headers: as(user) });
      expect(workspace.statusCode).toBe(200);
      expect(workspace.json().sud.contentRedacted).toBe(false);
      expect(workspace.json().candidates[1].value).toBe("Methadone 20 mg");
      expect(calls.consentPatients).toEqual([]);

      const page = await app.inject({ method: "GET", url: imageUrl, headers: as(user) });
      expect(page.statusCode).toBe(200);
      expect(calls.renders).toBe(1);
    },
  );

  it.each(["platform_superadmin", "platform_operator", "ai_administrator", "ai_superadmin"])(
    "%s cannot use the tenant-administrator Part 2 bypass",
    async (user) => {
      const { app, calls } = makeServer("confirmed");
      const workspace = await app.inject({ method: "GET", url: workspaceUrl, headers: as(user) });
      expect(workspace.statusCode).toBe(200);
      expect(workspace.json().sud.contentRedacted).toBe(true);

      const page = await app.inject({ method: "GET", url: imageUrl, headers: as(user) });
      expect(page.statusCode).toBe(403);
      expect(calls.renders).toBe(0);
    },
  );

  it.each([
    ["from the console's own network", {}],
    [
      "from outside PLATFORM_CONSOLE_ALLOWED_CIDRS, where the platform roles are stripped",
      { "x-test-stripped": "1" },
    ],
  ])(
    "a platform operator who also holds a tenant administrator role is denied the Part 2 bypass %s (a strip must not turn the denial into an admit)",
    async (_where, extra) => {
      const { app, calls } = makeServer("confirmed");
      const headers = { ...as("platform_operator_tenant_admin"), ...extra };
      const workspace = await app.inject({ method: "GET", url: workspaceUrl, headers });
      expect(workspace.statusCode).toBe(200);
      expect(workspace.json().sud.contentRedacted).toBe(true);

      const page = await app.inject({ method: "GET", url: imageUrl, headers });
      expect(page.statusCode).toBe(403);
      expect(calls.renders).toBe(0);
    },
  );

  it("a human superadmin uses only the dedicated support-session path for workspace and image reads", async () => {
    const { app, calls } = makeServer("confirmed");
    const workspace = await app.inject({
      method: "GET",
      url: platformWorkspaceUrl,
      headers: as("platform_superadmin"),
    });
    expect(workspace.statusCode).toBe(200);
    expect(workspace.headers["cache-control"]).toBe("no-store");
    expect(workspace.json().sud.contentRedacted).toBe(false);
    expect(workspace.json().candidates[1].value).toBe("Methadone 20 mg");

    const page = await app.inject({
      method: "GET",
      url: platformImageUrl,
      headers: as("platform_superadmin"),
    });
    expect(page.statusCode).toBe(200);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(calls.supportResolutions).toEqual([SUPPORT_SESSION, SUPPORT_SESSION]);
    expect(calls.supportAudits).toEqual([
      { patientId: PATIENT, resourceKind: "intake_review_workspace" },
      { patientId: PATIENT, resourceKind: "intake_page_image", pageNumber: 1 },
    ]);
  });

  it.each([
    ["patient_scoped", true],
    ["organization_scoped", false],
  ] as const)(
    "a %s support session asks the service for patient-only content: %s",
    async (supportScope, patientContentOnly) => {
      const { app, calls } = makeServer("confirmed", { supportScope });
      for (const url of [platformWorkspaceUrl, platformImageUrl]) {
        const response = await app.inject({
          method: "GET",
          url,
          headers: as("platform_superadmin"),
        });
        expect(response.statusCode).toBe(200);
      }
      expect(calls.contentScopes).toEqual([
        { patientContentOnly, expectedPatientId: PATIENT },
        { patientContentOnly, expectedPatientId: PATIENT },
      ]);
    },
  );

  it("a support read stays valid only while the batch is filed under the authorized patient", () => {
    const scope = { patientContentOnly: false, expectedPatientId: PATIENT };
    expect(() => assertBatchStillFiledUnder(scope, PATIENT)).not.toThrow();
    expect(() => assertBatchStillFiledUnder(scope, "another-patient")).toThrow(/re-filed/);
    expect(() => assertBatchStillFiledUnder(scope, null)).toThrow(/re-filed/);
    expect(() => assertBatchStillFiledUnder(undefined, "anything")).not.toThrow();
  });

  it("the tenant administrator routes never ask for patient-only content", async () => {
    const { app, calls } = makeServer("confirmed");
    for (const url of [workspaceUrl, imageUrl]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: as("tenant_administrator"),
      });
      expect(response.statusCode).toBe(200);
    }
    expect(calls.contentScopes).toEqual([undefined, undefined]);
  });

  describe("a patient-scoped grant reads a batch only when the filed patient is proven", () => {
    const page = (
      identityStatus: string | null,
      identityResolution: string | null = null,
      extra: {
        duplicateOfPage?: number | null;
        pageRangeStart?: number;
        pageRangeEnd?: number;
      } = {},
    ) => ({
      identityStatus,
      identityResolution,
      duplicateOfPage: extra.duplicateOfPage ?? null,
      pageRangeStart: extra.pageRangeStart ?? 1,
      pageRangeEnd: extra.pageRangeEnd ?? 2,
    });
    const batch = { identityStatus: "match", recordsRequestConflictKind: null as string | null };

    it.each([
      ["no classified document yet", batch, []],
      ["no identity check yet", { ...batch, identityStatus: null }, [page("match")]],
      ["no identity target", { ...batch, identityStatus: "no_target" }, [page(null)]],
      ["an unverified batch", { ...batch, identityStatus: "unverified" }, [page("unverified")]],
      ["a possible match", { ...batch, identityStatus: "possible" }, [page("possible")]],
      ["a mismatch", { ...batch, identityStatus: "mismatch" }, [page("mismatch")]],
      ["another patient's document", batch, [page("match"), page("match", "other_patient")]],
      ["an unresolved mismatch page", batch, [page("match"), page("mismatch")]],
      ["an unverified page", batch, [page("unverified")]],
      ["a page with no identity check", batch, [page(null)]],
      [
        "a re-sent copy no reviewer has confirmed (the duplicate mark is a fuzzy text match, not identity)",
        batch,
        [
          page("match"),
          page(null, null, { duplicateOfPage: 1, pageRangeStart: 3, pageRangeEnd: 3 }),
        ],
      ],
      [
        "a records-request code naming another patient",
        { ...batch, recordsRequestConflictKind: "code_names_another_patient" },
        [page("match")],
      ],
    ] as const)("refuses %s", (_name, b, pages) => {
      expect(batchProvenFiledPatientOnly(b, pages)).toBe(false);
    });

    it("refuses an image page that no classified document covers", () => {
      const pages = [page("match", null, { pageRangeStart: 1, pageRangeEnd: 2 })];
      expect(batchProvenFiledPatientOnly(batch, pages, 2)).toBe(true);
      expect(batchProvenFiledPatientOnly(batch, pages, 3)).toBe(false);
    });

    it.each([
      [
        "matching documents",
        batch,
        [page("match"), page("match", null, { pageRangeStart: 3, pageRangeEnd: 3 })],
      ],
      [
        "a reviewer-confirmed mismatch",
        batch,
        [page("match"), page("mismatch", "same_patient", { pageRangeStart: 3, pageRangeEnd: 3 })],
      ],
      [
        "a re-sent copy a reviewer confirmed as the filed patient's",
        batch,
        [
          page("match"),
          page(null, "same_patient", { duplicateOfPage: 1, pageRangeStart: 3, pageRangeEnd: 3 }),
        ],
      ],
    ] as const)("allows %s", (_name, b, pages) => {
      expect(batchProvenFiledPatientOnly(b, pages)).toBe(true);
    });
  });

  it.each([
    ["workspace", platformWorkspaceUrl, { workspaceFails: true }],
    ["page image", platformImageUrl, { renderFails: true }],
  ] as const)(
    "does not record a successful support %s read when preparation fails",
    async (_kind, url, opts) => {
      const { app, calls } = makeServer("confirmed", opts);
      const response = await app.inject({
        method: "GET",
        url,
        headers: as("platform_superadmin"),
      });
      expect(response.statusCode).toBe(500);
      expect(calls.supportAudits).toEqual([]);
    },
  );

  it.each(["tenant_administrator", "tenant_org_admin", "platform_operator", "ai_superadmin"])(
    "%s cannot enter the dedicated superadmin support-session path",
    async (user) => {
      const { app, calls } = makeServer("confirmed");
      const response = await app.inject({
        method: "GET",
        url: platformWorkspaceUrl,
        headers: as(user),
      });
      expect(response.statusCode).toBe(403);
      expect(calls.supportResolutions).toEqual([]);
      expect(calls.supportAudits).toEqual([]);
    },
  );

  it("a system principal carrying an administrator key is denied the PHI read routes", async () => {
    const { app, calls } = makeServer("confirmed");
    const workspace = await app.inject({
      method: "GET",
      url: workspaceUrl,
      headers: as("system_administrator"),
    });
    expect(workspace.statusCode).toBe(403);

    const page = await app.inject({
      method: "GET",
      url: imageUrl,
      headers: as("system_administrator"),
    });
    expect(page.statusCode).toBe(403);
    expect(calls.renders).toBe(0);
  });

  it("fails closed (redacts a confirmed batch) when the consent seam throws", async () => {
    const { app } = makeServer("confirmed");
    const res = await app.inject({ method: "GET", url: workspaceUrl, headers: as("rn_seam_down") });
    expect(res.statusCode).toBe(200);
    expect(res.json().sud.contentRedacted).toBe(true);
    expect(res.body).not.toMatch(/methadone/i);
  });

  it("the page image of a CONFIRMED batch is a 403 without consent, and never rendered", async () => {
    const { app, calls } = makeServer("confirmed");
    const res = await app.inject({ method: "GET", url: imageUrl, headers: as("rn_no_consent") });
    expect(res.statusCode).toBe(403);
    expect(calls.renders).toBe(0);
  });

  it("the page image of a PENDING detection renders for a licensed reviewer without consent", async () => {
    const { app, calls } = makeServer("detected");
    const res = await app.inject({ method: "GET", url: imageUrl, headers: as("rn_no_consent") });
    expect(res.statusCode).toBe(200);
    expect(calls.renders).toBe(1);
  });

  it("the page image of a PENDING detection is still a 403 for an unlicensed reviewer", async () => {
    const { app, calls } = makeServer("detected");
    const res = await app.inject({ method: "GET", url: imageUrl, headers: as("aide_consent") });
    expect(res.statusCode).toBe(403);
    expect(calls.renders).toBe(0);
  });

  it("the page image of a SUD-flagged batch renders for a licensed reviewer with consent", async () => {
    const { app, calls } = makeServer("detected");
    const res = await app.inject({ method: "GET", url: imageUrl, headers: as("rn_ok") });
    expect(res.statusCode).toBe(200);
    expect(calls.renders).toBe(1);
  });

  it("the page image of a non-SUD batch is unaffected", async () => {
    const { app } = makeServer("not_detected");
    const res = await app.inject({ method: "GET", url: imageUrl, headers: as("rn_no_consent") });
    expect(res.statusCode).toBe(200);
  });
});
