// A tenant's first admin must be able to sign in and finish onboarding while the organization is still `created`, but no
// clinical route may open before go-live: the gate is an allowlist on the authenticate hook (see bootstrap/onboarding-org-gate.ts).
import {
  type ResolvedActor,
  STEP_UP_POLICY,
  type SessionContextResolver,
} from "@chartwarden/types";
import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { createSessionAuthenticate } from "../src/bootstrap/index";
import {
  PRE_ACTIVATION_ALLOWED_ROUTES,
  SYNTHETIC_BILLING_TEST_ROUTES,
  VENDOR_AUTH_ROUTE_TEMPLATE,
  createOrganizationStageReader,
  preActivationMayCall,
} from "../src/bootstrap/onboarding-org-gate";
import { liveNoteClosureGate } from "./_live-note-closure-gate";

const ORG = "33333333-3333-4333-8333-333333333333";
const actor: ResolvedActor = {
  userId: "11111111-1111-4111-8111-111111111111",
  membershipId: "22222222-2222-4222-8222-222222222222",
  organizationId: ORG,
  roles: ["org_admin"],
  providerEntityIds: [],
  locationIds: [],
  sessionClass: "staff",
  portalAccountId: null,
  sessionPatientId: null,
  deviceAttestation: null,
  externalActorId: null,
};
const resolver: SessionContextResolver = {
  resolveActor: async () => actor,
  resolveStepUpState: async () => null,
  resolveStepUpPolicy: async () => ({
    qualifyingFactors: STEP_UP_POLICY.qualifyingFactors,
    maxAgeSec: STEP_UP_POLICY.defaultMaxAgeSec,
  }),
};

/**
 * A request as the authenticate hook sees it: `url` is what the client sent, `routeOptions.url` the TEMPLATE Fastify matched
 * (`/api/v1/tenant/onboarding/:taskId/start`). The gate decides on the template; `template` defaults to the url's own path.
 */
function request(
  method: string,
  url: string,
  template?: string | null,
  params: Record<string, unknown> = {},
): FastifyRequest {
  const routeUrl = template === undefined ? (url.split("?")[0] ?? url) : (template ?? undefined);
  return {
    method,
    url,
    routeOptions: { url: routeUrl },
    params,
    headers: {},
    context: {
      userId: "",
      organizationId: "",
      roles: [],
      providerEntityIds: [],
      locationIds: [],
      attributes: {},
    },
  } as unknown as FastifyRequest;
}

/** `created` is the one confined stage the billing-step pairs are open to; `suspended` stands for every other confined status. */
const hook = (
  preActivation: boolean | (() => Promise<boolean>),
  activeOrganizationId: string | null = ORG,
  stage: "created" | "suspended" | "no-created-reader" = "created",
) =>
  createSessionAuthenticate({
    getSnapshot: async () => ({
      sessionId: "session-1",
      userId: actor.userId,
      activeOrganizationId,
    }),
    getResolver: () => resolver,
    organizationStage: {
      isConfined: typeof preActivation === "boolean" ? async () => preActivation : preActivation,
      ...(stage === "no-created-reader" ? {} : { isCreated: async () => stage === "created" }),
    },
    noteClosureGate: liveNoteClosureGate,
  });

const may = (
  method: string,
  template: string | undefined,
  rawUrl = template ?? "",
  organizationCreated?: boolean,
  syntheticBillingTest?: boolean,
  routeParams?: Record<string, unknown>,
) =>
  preActivationMayCall({
    method,
    routeTemplate: template,
    rawUrl,
    ...(routeParams === undefined ? {} : { routeParams }),
    ...(organizationCreated === undefined ? {} : { organizationCreated }),
    ...(syntheticBillingTest === undefined ? {} : { syntheticBillingTest }),
  });

/** The ten pairs the billing steps need (7A): open only while the organization is `created`. */
const BILLING_STEP_PAIRS = [
  ["GET", "/api/v1/tenant/clearinghouse"],
  ["PUT", "/api/v1/tenant/clearinghouse"],
  ["POST", "/api/v1/tenant/clearinghouse/baa"],
  ["POST", "/api/v1/tenant/clearinghouse/verify"],
  ["POST", "/api/v1/tenant/clearinghouse/activate"],
  ["GET", "/api/v1/subscription/pricing"],
  ["GET", "/api/v1/billing/mac-credentials"],
  ["GET", "/api/v1/billing/mac-credentials/:providerEntityId"],
  ["POST", "/api/v1/billing/mac-credentials"],
  ["POST", "/api/v1/billing/mac-credentials/:providerEntityId/test"],
] as const;

describe("preActivationMayCall: exact METHOD + route template pairs", () => {
  it.each([
    ["GET", "/api/v1/auth/context"],
    ["GET", "/api/v1/auth/csrf"],
    ["GET", "/api/v1/auth/memberships"],
    ["POST", "/api/v1/auth/select-organization"],
    ["POST", "/api/v1/auth/unlock"],
    ["GET", "/api/v1/me/permissions"],
    ["GET", "/api/v1/me/session"],
    ["POST", "/api/v1/sessions/step-up"],
    ["POST", "/api/v1/sessions/step-up/initiate"],
    ["GET", "/api/v1/tenant/onboarding"],
    ["POST", "/api/v1/tenant/onboarding/:taskId/attest"],
    ["POST", "/api/v1/tenant/onboarding/:taskId/skip"],
    ["POST", "/api/v1/tenant/onboarding/:taskId/start"],
    ["PATCH", "/api/v1/tenant/org-profile"],
    ["PUT", "/api/v1/tenant/compliance-officer"],
    ["POST", "/api/v1/tenant/go-live/attest"],
    ["GET", "/api/v1/tenant/account"],
    ["GET", "/api/v1/tenant/baa"],
    ["POST", "/api/v1/tenant/baa/:id/attest"],
    ["GET", "/api/v1/tenant/support-consent-grants"],
    ["POST", "/api/v1/tenant/support-consent-grants/:id/revoke"],
    ["GET", "/api/v1/tenant/support-sessions"],
    ["GET", "/api/v1/tenant/support-sessions/:id/events"],
    ["GET", "/api/v1/orgs/:id/members"],
    ["POST", "/api/v1/orgs/:id/invitations"],
    ["GET", "/api/v1/locations"],
    ["POST", "/api/v1/locations"],
    ["PATCH", "/api/v1/provider-entities/:id"],
    ["GET", "/api/v1/roles"],
    ["POST", "/api/v1/memberships/:id/roles"],
    ["GET", "/health"],
  ])("allows %s %s", (method, template) => {
    expect(may(method, template)).toBe(true);
  });

  it.each(BILLING_STEP_PAIRS)(
    "7A: %s %s is open to a `created` organization and to nothing else (no stage given: refused)",
    (method, template) => {
      expect(may(method, template, template, true)).toBe(true);
      expect(may(method, template, template, false)).toBe(false);
      expect(may(method, template)).toBe(false); // fail closed when the caller did not say the stage
    },
  );

  it.each([...SYNTHETIC_BILLING_TEST_ROUTES])(
    "synthetic billing preparation: %s is available only to the explicitly authorized synthetic test session",
    (pair) => {
      const [method, template] = pair.split(" ") as [string, string];
      const routeParams = template.includes(":kind") ? { kind: "physician" } : undefined;
      expect(may(method, template, template, true, true, routeParams)).toBe(true);
      expect(may(method, template, template, true, false, routeParams)).toBe(false);
      expect(may(method, template, template, false, true)).toBe(false);
      expect(may(method, template)).toBe(false);
    },
  );

  it("limits synthetic MDM access to physician and payer search/proposals", () => {
    for (const kind of ["physician", "payer"]) {
      expect(may("GET", "/api/v1/mdm/:kind/search", undefined, true, true, { kind })).toBe(true);
      expect(may("POST", "/api/v1/mdm/:kind/get-or-create", undefined, true, true, { kind })).toBe(
        true,
      );
    }
    for (const kind of ["facility", "pharmacy", "referral_source", "dme_vendor", "funeral_home"]) {
      expect(may("GET", "/api/v1/mdm/:kind/search", undefined, true, true, { kind })).toBe(false);
      expect(may("POST", "/api/v1/mdm/:kind/get-or-create", undefined, true, true, { kind })).toBe(
        false,
      );
    }
    expect(
      may("PATCH", "/api/v1/mdm/:kind/:id/overlay", undefined, true, true, {
        kind: "physician",
      }),
    ).toBe(false);
    expect(
      may("GET", "/api/v1/mdm/:kind/search", undefined, false, true, { kind: "physician" }),
    ).toBe(false);
    expect(
      may("GET", "/api/v1/mdm/:kind/search", undefined, true, false, { kind: "physician" }),
    ).toBe(false);
  });

  it("does not treat caller-selected URLs or non-allowlisted routes as synthetic preparation access", () => {
    expect(
      may(
        "POST",
        "/api/v1/billing/claims/:id/submit",
        "/api/v1/billing/claims/123/submit",
        true,
        true,
      ),
    ).toBe(false);
    expect(
      may("POST", "/api/v1/tenant/go-live/attest", "/api/v1/tenant/go-live/attest", true, true),
    ).toBe(true); // this remains the existing tenant route, not a synthetic-test exception
    expect(
      may("GET", "/api/v1/patients/:id/identifiers/:identifierId/reveal", "", true, true),
    ).toBe(false);
  });

  it.each([
    // the review's findings: roots that exposed tenant-wide exports, consent grants, staff, credentials and user provisioning
    ["GET", "/api/v1/tenant/dsar-export-jobs"],
    ["GET", "/api/v1/tenant/dsar-export-jobs/:id/download"],
    ["POST", "/api/v1/tenant/dsar-export-jobs"],
    ["GET", "/api/v1/tenant/tenant-export-jobs/:id/download"],
    ["POST", "/api/v1/tenant/tenant-export-jobs"],
    ["POST", "/api/v1/tenant/support-consent-grants"],
    ["GET", "/api/v1/tenant/feature-flags"],
    ["POST", "/api/v1/tenant/feature-flags/:flagKey"],
    ["GET", "/api/v1/orgs/:id/care-team-staff"],
    ["GET", "/api/v1/memberships/:membershipId/credentials"],
    ["POST", "/api/v1/memberships/:membershipId/credentials"],
    ["POST", "/api/v1/orgs/:orgId/users"],
    ["POST", "/api/v1/orgs/:orgId/users/:userId/password-reset"],
    ["DELETE", "/api/v1/orgs/:id/members/:mId"],
    ["POST", "/api/v1/roles"],
    ["DELETE", "/api/v1/roles/:id"],
    // clinical, billing and platform routes
    ["GET", "/api/v1/patients"],
    ["GET", "/api/v1/patients/:id/chart"],
    ["POST", "/api/v1/claims/:id/submit"],
    ["GET", "/api/v1/platform/organizations"],
    // the right path with the wrong method, and look-alikes
    ["DELETE", "/api/v1/tenant/onboarding"],
    ["POST", "/api/v1/tenant/account"],
    ["GET", "/api/v1/tenants"],
    ["GET", "/api/v1/tenant-export"],
    // 7A: only the exact billing pairs are open, never the method or sibling route beside them
    ["DELETE", "/api/v1/tenant/clearinghouse"],
    ["POST", "/api/v1/tenant/clearinghouse"],
    ["GET", "/api/v1/tenant/clearinghouse/verify"],
    ["PUT", "/api/v1/billing/mac-credentials"],
    ["GET", "/api/v1/billing/mac-credentials/:providerEntityId/test"],
    ["POST", "/api/v1/subscription/pricing"],
    ["GET", "/api/v1/billing/rate-tables"],
    ["POST", "/api/v1/billing/rate-tables"],
  ])("refuses %s %s", (method, template) => {
    expect(may(method, template)).toBe(false);
  });

  it("refuses a request that matched no route (a 404 has no template), whatever its path says", () => {
    expect(may("GET", undefined, "/api/v1/tenant/onboarding")).toBe(false);
    expect(may("GET", "", "/api/v1/tenant/onboarding")).toBe(false);
  });

  it("is decided on the matched TEMPLATE: a concrete path that merely looks allowed does not open another route", () => {
    // The router matched the export route; the URL borrowing an allowed prefix changes nothing.
    expect(
      may("GET", "/api/v1/tenant/dsar-export-jobs/:id/download", "/api/v1/tenant/onboarding/x"),
    ).toBe(false);
    // And the allowed route stays allowed whatever the concrete ids are.
    expect(
      may(
        "POST",
        "/api/v1/tenant/onboarding/:taskId/start",
        "/api/v1/tenant/onboarding/..%2fx/start",
      ),
    ).toBe(true);
  });

  it("the vendor auth catch-all is admitted only for a clean /api/auth/ path", () => {
    expect(may("GET", VENDOR_AUTH_ROUTE_TEMPLATE, "/api/auth/get-session")).toBe(true);
    expect(may("POST", VENDOR_AUTH_ROUTE_TEMPLATE, "/api/auth/two-factor/verify-totp?x=1")).toBe(
      true,
    );
    for (const raw of [
      "/api/auth/../v1/patients",
      "/api/auth/%2e%2e/v1/patients",
      "/api/auth/..%2fv1/patients",
      "/api/auth%5c..%5cpatients",
      "/api/auth/%zz",
      "/api/authx/anything",
      "",
    ]) {
      expect(may("GET", VENDOR_AUTH_ROUTE_TEMPLATE, raw), raw).toBe(false);
    }
  });

  it("every allowed entry is a bare METHOD + absolute template", () => {
    for (const entry of PRE_ACTIVATION_ALLOWED_ROUTES) {
      const [method, template, ...rest] = entry.split(" ");
      expect(rest, entry).toEqual([]);
      expect(["GET", "POST", "PUT", "PATCH", "DELETE"], entry).toContain(method);
      expect(template?.startsWith("/"), entry).toBe(true);
      expect(template?.endsWith("/") && template !== "/", entry).toBe(false);
      expect(template?.includes("*"), entry).toBe(false);
    }
  });
});

describe("authenticate on a not-yet-live organization", () => {
  it("refuses a clinical route with 403 ORGANIZATION_ONBOARDING, whatever the method", async () => {
    for (const [method, url] of [
      ["GET", "/api/v1/patients"],
      ["POST", "/api/v1/patients"],
      ["GET", "/api/v1/patients/abc"],
      ["PATCH", "/api/v1/admissions/abc"],
      ["POST", "/api/v1/claims/abc/submit"],
    ] as const) {
      await expect(hook(true)(request(method, url)), `${method} ${url}`).rejects.toMatchObject({
        code: "ORGANIZATION_ONBOARDING",
        statusCode: 403,
      });
    }
  });

  it("lets the onboarding, go-live, account and identity routes through, org-bound as usual", async () => {
    for (const [method, url, template] of [
      ["GET", "/api/v1/tenant/onboarding", undefined],
      ["POST", "/api/v1/tenant/go-live/attest", undefined],
      ["GET", "/api/v1/tenant/account", undefined],
      ["GET", "/api/v1/me/permissions", undefined],
      ["POST", `/api/v1/orgs/${ORG}/invitations`, "/api/v1/orgs/:id/invitations"],
      ["POST", "/api/v1/tenant/onboarding/abc/start", "/api/v1/tenant/onboarding/:taskId/start"],
    ] as const) {
      const req = request(method, url, template);
      await expect(hook(true)(req), `${method} ${url}`).resolves.toBeUndefined();
      expect(req.context.organizationId).toBe(ORG);
    }
  });

  it("refuses the export, consent, care-team, credentials and user-provisioning routes of a not-yet-live organization", async () => {
    for (const [method, url, template] of [
      [
        "GET",
        "/api/v1/tenant/dsar-export-jobs/abc/download",
        "/api/v1/tenant/dsar-export-jobs/:id/download",
      ],
      ["POST", "/api/v1/tenant/tenant-export-jobs", "/api/v1/tenant/tenant-export-jobs"],
      ["POST", "/api/v1/tenant/support-consent-grants", "/api/v1/tenant/support-consent-grants"],
      ["GET", `/api/v1/orgs/${ORG}/care-team-staff`, "/api/v1/orgs/:id/care-team-staff"],
      [
        "GET",
        "/api/v1/memberships/abc/credentials",
        "/api/v1/memberships/:membershipId/credentials",
      ],
      ["POST", `/api/v1/orgs/${ORG}/users`, "/api/v1/orgs/:orgId/users"],
    ] as const) {
      await expect(
        hook(true)(request(method, url, template)),
        `${method} ${url}`,
      ).rejects.toMatchObject({ code: "ORGANIZATION_ONBOARDING", statusCode: 403 });
    }
  });

  it("lets a `created` organization reach the billing steps, org-bound as usual", async () => {
    for (const [method, template] of BILLING_STEP_PAIRS) {
      const req = request(method, template.replace(":providerEntityId", "abc"), template);
      await expect(hook(true)(req), `${method} ${template}`).resolves.toBeUndefined();
      expect(req.context.organizationId).toBe(ORG);
    }
  });

  it("passes the authenticated user and bound organization to the synthetic-access reader", async () => {
    const isSyntheticBillingTest = vi.fn(async () => true);
    const authenticate = createSessionAuthenticate({
      getSnapshot: async () => ({
        sessionId: "session-1",
        userId: actor.userId,
        activeOrganizationId: ORG,
      }),
      getResolver: () => resolver,
      organizationStage: {
        isConfined: async () => true,
        isCreated: async () => true,
        isSyntheticBillingTest,
      },
      noteClosureGate: liveNoteClosureGate,
    });
    const req = request("GET", "/api/v1/patients", "/api/v1/patients");
    await expect(authenticate(req)).resolves.toBeUndefined();
    expect(isSyntheticBillingTest).toHaveBeenCalledWith(ORG, actor.userId);
    expect(req.context.organizationId).toBe(ORG);
  });

  it("narrows the onboarding exception to physician and payer MDM routes", async () => {
    const isSyntheticBillingTest = vi.fn(async () => true);
    const authenticate = createSessionAuthenticate({
      getSnapshot: async () => ({
        sessionId: "session-1",
        userId: actor.userId,
        activeOrganizationId: ORG,
      }),
      getResolver: () => resolver,
      organizationStage: {
        isConfined: async () => true,
        isCreated: async () => true,
        isSyntheticBillingTest,
      },
      noteClosureGate: liveNoteClosureGate,
    });
    await expect(
      authenticate(
        request("GET", "/api/v1/mdm/physician/search", "/api/v1/mdm/:kind/search", {
          kind: "physician",
        }),
      ),
    ).resolves.toBeUndefined();
    await expect(
      authenticate(
        request("POST", "/api/v1/mdm/facility/get-or-create", "/api/v1/mdm/:kind/get-or-create", {
          kind: "facility",
        }),
      ),
    ).rejects.toMatchObject({ code: "ORGANIZATION_ONBOARDING", statusCode: 403 });
    expect(isSyntheticBillingTest).toHaveBeenCalledTimes(1);
    expect(isSyntheticBillingTest).toHaveBeenCalledWith(ORG, actor.userId);
  });

  it("refuses synthetic preparation when the runtime reader is absent or denies the authenticated user", async () => {
    for (const reader of [undefined, async () => false]) {
      const authenticate = createSessionAuthenticate({
        getSnapshot: async () => ({
          sessionId: "session-1",
          userId: actor.userId,
          activeOrganizationId: ORG,
        }),
        getResolver: () => resolver,
        organizationStage: {
          isConfined: async () => true,
          isCreated: async () => true,
          ...(reader ? { isSyntheticBillingTest: reader } : {}),
        },
        noteClosureGate: liveNoteClosureGate,
      });
      await expect(
        authenticate(request("GET", "/api/v1/patients", "/api/v1/patients")),
      ).rejects.toMatchObject({ code: "ORGANIZATION_ONBOARDING", statusCode: 403 });
    }
  });

  it("refuses the billing steps to any other confined stage (suspended, closed, unknown): the wizard routes stay open to them", async () => {
    for (const [method, template] of BILLING_STEP_PAIRS) {
      await expect(
        hook(true, ORG, "suspended")(request(method, template, template)),
        `${method} ${template}`,
      ).rejects.toMatchObject({ code: "ORGANIZATION_ONBOARDING", statusCode: 403 });
    }
    await expect(
      hook(true, ORG, "suspended")(request("GET", "/api/v1/tenant/onboarding")),
    ).resolves.toBeUndefined();
  });

  it("refuses the billing steps when the reader cannot say whether the organization is `created` (fail closed)", async () => {
    const [method, template] = BILLING_STEP_PAIRS[0];
    await expect(
      hook(true, ORG, "no-created-reader")(request(method, template, template)),
    ).rejects.toMatchObject({ code: "ORGANIZATION_ONBOARDING" });
  });

  it("does not ask whether the organization is `created` for a route that does not need it", async () => {
    const isCreated = vi.fn(async () => true);
    const authenticate = createSessionAuthenticate({
      getSnapshot: async () => ({
        sessionId: "session-1",
        userId: actor.userId,
        activeOrganizationId: ORG,
      }),
      getResolver: () => resolver,
      organizationStage: { isConfined: async () => true, isCreated },
      noteClosureGate: liveNoteClosureGate,
    });
    await authenticate(request("GET", "/api/v1/tenant/onboarding"));
    expect(isCreated).not.toHaveBeenCalled();
  });

  it("refuses a request that matched no route (no template) rather than trusting its path", async () => {
    await expect(
      hook(true)(request("GET", "/api/v1/tenant/onboarding", null)),
    ).rejects.toMatchObject({ code: "ORGANIZATION_ONBOARDING" });
  });

  it("changes nothing once the organization is active", async () => {
    const req = request("GET", "/api/v1/patients");
    await expect(hook(false)(req)).resolves.toBeUndefined();
    expect(req.context.organizationId).toBe(ORG);
  });

  it("is not consulted before an organization is bound (the picker, sign-in)", async () => {
    const stage = vi.fn(async () => true);
    const req = request("GET", "/api/v1/auth/memberships");
    await expect(hook(stage, null)(req)).resolves.toBeUndefined();
    expect(stage).not.toHaveBeenCalled();
  });

  it("fails closed when the stage cannot be read: the request errors, it never skips the gate", async () => {
    const broken = hook(async () => {
      throw new Error("organization status unavailable");
    });
    await expect(broken(request("GET", "/api/v1/patients"))).rejects.toThrow(
      /organization status unavailable/,
    );
  });
});

describe("createOrganizationStageReader", () => {
  it("reads `active` as live and everything else as confined, caching briefly", async () => {
    let clock = 0;
    const read = vi.fn(async () => "created" as const);
    const reader = createOrganizationStageReader(read, { ttlMs: 1_000, now: () => clock });

    expect(await reader.isConfined(ORG)).toBe(true);
    expect(await reader.isConfined(ORG)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);

    clock = 1_000;
    read.mockResolvedValueOnce("active" as never);
    expect(await reader.isConfined(ORG)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("invalidate makes an activation visible at once", async () => {
    let status: "created" | "active" = "created";
    const reader = createOrganizationStageReader(async () => status, { ttlMs: 60_000 });
    expect(await reader.isConfined(ORG)).toBe(true);
    status = "active";
    expect(await reader.isConfined(ORG)).toBe(true); // still cached
    reader.invalidate(ORG);
    expect(await reader.isConfined(ORG)).toBe(false);
  });

  it("does not repopulate a stale entry when invalidated during an in-flight read", async () => {
    let release!: (status: "active") => void;
    const first = new Promise<"active">((resolve) => {
      release = resolve;
    });
    const read = vi
      .fn<() => Promise<"active" | "suspended">>()
      .mockImplementationOnce(() => first)
      .mockResolvedValue("suspended");
    const reader = createOrganizationStageReader(read, { ttlMs: 60_000 });

    const inFlight = reader.isConfined(ORG);
    reader.invalidate(ORG);
    release("active");
    expect(await inFlight).toBe(false);
    expect(await reader.isConfined(ORG)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("says `created` only for a created organization (one status read serves both questions), and invalidate resets it", async () => {
    let status: "created" | "active" | "suspended" | "closed" | null = "created";
    const read = vi.fn(async () => status);
    const reader = createOrganizationStageReader(read, { ttlMs: 60_000 });
    const isCreated = reader.isCreated;
    expect(isCreated).toBeDefined();
    expect(await isCreated?.(ORG)).toBe(true);
    expect(await reader.isConfined(ORG)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    for (const other of ["active", "suspended", "closed", null] as const) {
      status = other;
      reader.invalidate(ORG);
      expect(await isCreated?.(ORG), String(other)).toBe(false);
    }
  });

  it("confines anything but `active`, suspended, closed and unknown included (security L1: it used to fail open for those)", async () => {
    for (const status of ["created", "suspended", "closed", null] as const) {
      const reader = createOrganizationStageReader(async () => status);
      expect(await reader.isConfined(ORG), String(status)).toBe(true);
    }
    const live = createOrganizationStageReader(async () => "active");
    expect(await live.isConfined(ORG)).toBe(false);
  });
});
