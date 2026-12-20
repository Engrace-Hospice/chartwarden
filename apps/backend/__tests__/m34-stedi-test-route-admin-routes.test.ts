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
import type { StediTestRouteAdministrationPort } from "../src/bootstrap/stedi-test-route-administration-port";
import { registerStediTestRouteAdminRoutes } from "../src/modules/34-saas-tenant-platform/routes/platform/stedi-test-route-admin-routes";

const PLATFORM_ORG = "11111111-1111-4111-8111-111111111111";
const OPERATOR_USER = "22222222-2222-4222-8222-222222222222";
const MEMBERSHIP = "33333333-3333-4333-8333-333333333333";

type Call = {
  readonly operation: string;
  readonly operator: {
    readonly userId: string;
    readonly organizationId: string;
    readonly membershipId: string;
    readonly roles: readonly string[];
    readonly stepUpRecent: boolean;
  };
  readonly input?: unknown;
};

function authenticate(request: FastifyRequest): void {
  const userId = request.headers["x-test-user"];
  if (typeof userId !== "string") return;
  request.context.userId = userId;
  request.context.organizationId = String(request.headers["x-test-org"] ?? PLATFORM_ORG);
  request.context.roles = String(request.headers["x-test-roles"] ?? "")
    .split(",")
    .filter(Boolean);
  request.context.attributes.membershipId = String(
    request.headers["x-test-membership"] ?? MEMBERSHIP,
  );
  if (request.headers["x-step-up"] === "fresh") request.context.attributes.stepUpRecent = true;
  if (typeof request.headers["x-actor-kind"] === "string") {
    request.context.attributes.actorKind = request.headers["x-actor-kind"];
  }
}

const grants = (userId: string, permissionKeys: readonly string[]) => ({
  orgId: PLATFORM_ORG,
  userId,
  grants: [
    {
      roleKey: "platform_ops",
      enabled: true,
      expiresAt: null,
      permissionKeys: [...permissionKeys],
    },
  ],
});

function makeServer(calls: Call[]) {
  registerEffectivePermissionResolver(
    createInMemoryEffectivePermissionStore([
      grants(OPERATOR_USER, [
        "tenant_clearinghouse.read_platform",
        "tenant_clearinghouse.write_platform",
      ]),
      grants("44444444-4444-4444-8444-444444444444", ["tenant_clearinghouse.read_platform"]),
      grants("55555555-5555-4555-8555-555555555555", [
        "tenant_clearinghouse.read_platform",
        "tenant_clearinghouse.write_platform",
      ]),
    ]).store,
  );
  const predicates = createPredicateRegistry();
  predicates.register("tenant_platform_onboarding_staff", async (context) =>
    context.roles.includes("platform_ops"),
  );
  predicates.register("tenant_lifecycle_platform_ops", async (context) =>
    context.roles.includes("platform_ops"),
  );
  predicates.register(
    "step_up_recent",
    async (context) => context.attributes.stepUpRecent === true,
  );
  registerAbacRegistry(predicates);

  const service: StediTestRouteAdministrationPort = {
    async preflight(operator) {
      calls.push({ operation: "preflight", operator });
      return { dispatchEnabled: false } as never;
    },
    async approve(operator, input) {
      calls.push({ operation: "approve", operator, input });
      return { dispatchEnabled: false } as never;
    },
    async disable(operator, input) {
      calls.push({ operation: "disable", operator, input });
      return { status: "disabled", version: input.expectedVersion + 1 } as never;
    },
    async revoke(operator, input) {
      calls.push({ operation: "revoke", operator, input });
      return { status: "revoked", version: input.expectedVersion + 1 } as never;
    },
  };
  const app = buildServer({ authenticate, security: { rateLimitEnabled: false } });
  registerStediTestRouteAdminRoutes(app, { service });
  return app;
}

const operatorHeaders = {
  "x-test-user": OPERATOR_USER,
  "x-test-org": PLATFORM_ORG,
  "x-test-roles": "platform_ops",
  "x-test-membership": MEMBERSHIP,
};
const validWriteHeaders = (idempotencyKey: string) => ({
  ...operatorHeaders,
  "x-step-up": "fresh",
  "idempotency-key": idempotencyKey,
});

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

describe("M34 Stedi Test route administration HTTP guards", () => {
  it("requires the platform read permission and staff predicate", async () => {
    const calls: Call[] = [];
    const app = makeServer(calls);
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/v1/platform/stedi-test-payer-route" }))
          .statusCode,
      ).toBe(401);
      const noPermission = await app.inject({
        method: "GET",
        url: "/api/v1/platform/stedi-test-payer-route",
        headers: { ...operatorHeaders, "x-test-user": "66666666-6666-4666-8666-666666666666" },
      });
      expect(noPermission.statusCode).toBe(403);
      const wrongRole = await app.inject({
        method: "GET",
        url: "/api/v1/platform/stedi-test-payer-route",
        headers: {
          ...operatorHeaders,
          "x-test-user": "55555555-5555-4555-8555-555555555555",
          "x-test-roles": "support_staff",
        },
      });
      expect(wrongRole.statusCode).toBe(403);
      const allowed = await app.inject({
        method: "GET",
        url: "/api/v1/platform/stedi-test-payer-route",
        headers: operatorHeaders,
      });
      expect(allowed.statusCode).toBe(200);
      expect(calls.map((call) => call.operation)).toEqual(["preflight"]);
    } finally {
      await app.close();
    }
  });

  it("requires fresh step-up, a human actor and idempotency for approval; derives operator identity from session context", async () => {
    const calls: Call[] = [];
    const app = makeServer(calls);
    try {
      const path = "/api/v1/platform/stedi-test-payer-route/approve";
      const payload = { externalPayerId: "SYNTEST", approvalReference: "S3C1-12" };
      const staleStepUp = await app.inject({
        method: "POST",
        url: path,
        headers: { ...operatorHeaders, "idempotency-key": "route-no-step-up" },
        payload,
      });
      expect(staleStepUp.statusCode).toBe(403);
      const aiActor = await app.inject({
        method: "POST",
        url: path,
        headers: { ...validWriteHeaders("route-ai"), "x-actor-kind": "ai_agent" },
        payload,
      });
      expect(aiActor.statusCode).toBe(403);
      const missingIdempotency = await app.inject({
        method: "POST",
        url: path,
        headers: { ...operatorHeaders, "x-step-up": "fresh" },
        payload,
      });
      expect(missingIdempotency.statusCode).toBeGreaterThanOrEqual(400);
      const spoofed = await app.inject({
        method: "POST",
        url: path,
        headers: validWriteHeaders("route-spoof"),
        payload: { ...payload, operatorUserId: "77777777-7777-4777-8777-777777777777" },
      });
      expect(spoofed.statusCode).toBe(422);
      expect(calls).toHaveLength(0);

      const accepted = await app.inject({
        method: "POST",
        url: path,
        headers: validWriteHeaders("route-approved"),
        payload,
      });
      expect(accepted.statusCode).toBe(200);
      expect(calls).toMatchObject([
        {
          operation: "approve",
          operator: {
            userId: OPERATOR_USER,
            organizationId: PLATFORM_ORG,
            membershipId: MEMBERSHIP,
            roles: ["platform_ops"],
            stepUpRecent: true,
          },
          input: payload,
        },
      ]);
    } finally {
      await app.close();
    }
  });
});
