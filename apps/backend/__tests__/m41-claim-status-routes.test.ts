// The commercial status inquiry route composes RBAC, claim/caseload reach, fresh step-up, AI refusal,
// explicit confirmation and idempotency before it reaches the service. Transport use is tested at the adapter seam.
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { registerCommercialBillingRoutes } from "../src/modules/41-billing-commercial/routes/commercial-billing.routes";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROVIDER = "22222222-2222-4222-8222-222222222222";
const CLAIM = "33333333-3333-4333-8333-333333333333";
const STATUS_URL = `/api/v1/billing/commercial/claims/${CLAIM}/status-inquiry`;

function testAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || !user) return;
  request.context.userId = user;
  request.context.organizationId = ORG;
  request.context.roles = [];
  request.context.providerEntityIds = [PROVIDER];
  request.context.locationIds = [];
  request.context.attributes.membershipId = "66666666-6666-4666-8666-666666666666";
  if (request.headers["x-fresh"] === "1") request.context.attributes.stepUpRecent = true;
  if (request.headers["x-ai"] === "1") request.context.attributes.actorKind = "ai_assistant";
}

function makeServer() {
  registerEffectivePermissionResolver(
    createInMemoryEffectivePermissionStore([
      {
        orgId: ORG,
        userId: "reader",
        grants: [
          {
            roleKey: "test",
            enabled: true,
            expiresAt: null,
            permissionKeys: ["commercial_billing.read"],
          },
        ],
      },
      {
        orgId: ORG,
        userId: "sender",
        grants: [
          {
            roleKey: "test",
            enabled: true,
            expiresAt: null,
            permissionKeys: ["commercial_billing.read", "commercial_billing.submit"],
          },
        ],
      },
    ]).store,
  );
  const registry = createPredicateRegistry();
  registry.register("step_up_recent", async (ctx) => ctx.attributes.stepUpRecent === true);
  registry.register("commercial_claim_in_billing_caseload", async () => true);
  registry.register(
    "commercial_billing_provider_scope",
    async (_ctx, target) => (target as { providerEntityId?: string }).providerEntityId === PROVIDER,
  );
  registerAbacRegistry(registry);
  const app = buildServer({ authenticate: testAuth, security: { rateLimitEnabled: false } });
  const request = vi.fn(async () => ({
    claimId: CLAIM,
    available: true,
    reasonCode: null,
    message: "Payer status received.",
    clearinghouseKey: "stedi",
    payerId: "payer-1",
    submissionId: "77777777-7777-4777-8777-777777777777",
    requestedAt: "2026-12-09T12:00:00.000Z",
    result: "matched",
    state: "pending",
    categoryCode: "P1",
    statusCode: "P1",
    payerClaimNumber: "PCN-1",
    transactionControlNumber: "TXN-1",
  }));
  const stub: any = new Proxy(() => {}, {
    get: (target, key) =>
      key === "then" ? undefined : Reflect.has(target, key) ? Reflect.get(target, key) : stub,
    apply: () => stub,
  });
  stub.claimStatus = {
    request,
    capability: vi.fn(async () => ({
      claimId: CLAIM,
      available: false,
      reasonCode: "payer_not_accepted",
      message: "Payer acceptance required.",
      clearinghouseKey: "stedi",
      payerId: "payer-1",
      submissionId: "77777777-7777-4777-8777-777777777777",
    })),
  };
  // Only this route is injected; its dependencies are not reached until every route guard has passed.
  registerCommercialBillingRoutes(app, stub);
  return { app, request };
}

const key = () => ({
  "x-test-user": "sender",
  "x-fresh": "1",
  "idempotency-key": "status-claim-1",
});
const body = { confirmation: "CHECK_PAYER_CLAIM_STATUS" };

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

describe("M41 claim-status route gates", () => {
  it("requires authentication, submit permission, fresh step-up, non-AI actor and an idempotency key", async () => {
    const { app, request } = makeServer();
    expect((await app.inject({ method: "POST", url: STATUS_URL, payload: body })).statusCode).toBe(
      401,
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: STATUS_URL,
          payload: body,
          headers: { "x-test-user": "reader", "x-fresh": "1", "idempotency-key": "k" },
        })
      ).statusCode,
    ).toBe(403);
    const stale = await app.inject({
      method: "POST",
      url: STATUS_URL,
      payload: body,
      headers: { "x-test-user": "sender", "idempotency-key": "k" },
    });
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error.code).toBe("STEP_UP_REQUIRED");
    const ai = await app.inject({
      method: "POST",
      url: STATUS_URL,
      payload: body,
      headers: { ...key(), "x-ai": "1" },
    });
    expect(ai.statusCode).toBe(403);
    const noKey = await app.inject({
      method: "POST",
      url: STATUS_URL,
      payload: body,
      headers: { "x-test-user": "sender", "x-fresh": "1" },
    });
    expect(noKey.statusCode).toBe(400);
    expect(request).not.toHaveBeenCalled();
    await app.close();
  });

  it("requires explicit confirmation and invokes the status service once", async () => {
    const { app, request } = makeServer();
    const invalid = await app.inject({
      method: "POST",
      url: STATUS_URL,
      payload: { confirmation: "yes" },
      headers: key(),
    });
    expect(invalid.statusCode).toBe(400);
    expect(request).not.toHaveBeenCalled();

    const response = await app.inject({
      method: "POST",
      url: STATUS_URL,
      payload: body,
      headers: key(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      result: "matched",
      state: "pending",
      categoryCode: "P1",
    });
    expect(request).toHaveBeenCalledTimes(1);
    await app.close();
  });
});
