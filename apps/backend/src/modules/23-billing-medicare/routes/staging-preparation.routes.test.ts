import {
  createInMemoryEffectivePermissionStore,
  registerEffectivePermissionResolver,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import type { FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../../bootstrap/index";
import type { StagingPreparationReservationService } from "../services/staging-preparation-reservation";
import { stediTestStagingRuntimeFromEnv } from "../services/stedi-test-staging-runtime";
import { registerStagingPreparationRoutes } from "./staging-preparation.routes";

const ORG = "10000000-0000-4000-8000-000000000001";
const USER = "10000000-0000-4000-8000-000000000002";
const MEMBERSHIP = "10000000-0000-4000-8000-000000000003";
const PROVIDER = "10000000-0000-4000-8000-000000000004";
const RESERVATION = "10000000-0000-4000-8000-000000000005";

function runtime() {
  return stediTestStagingRuntimeFromEnv({
    CHARTWARDEN_DEPLOYMENT_ENV: "staging",
    STEDI_TEST_STAGING_ENABLED: "true",
    STEDI_TEST_STAGING_DEPLOYMENT_ID: "s3c2b-route-test",
    STEDI_TEST_STAGING_ORGANIZATION_ID: ORG,
    STEDI_TEST_STAGING_PROVIDER_ENTITY_ID: PROVIDER,
    STEDI_TEST_STAGING_OPERATOR_USER_ID: USER,
    STEDI_TEST_STAGING_ELECTION_DATE: "2026-08-01",
    STEDI_TEST_STAGING_SERVICE_FROM: "2026-09-01",
    STEDI_TEST_STAGING_SERVICE_TO: "2026-09-07",
    STEDI_TEST_STAGING_FIXTURE_ID: "s3c2b-route-test",
    STEDI_TEST_STAGING_ACCOUNT_REFERENCE: `stedi:credential-sha256:${"a".repeat(64)}`,
    STEDI_TEST_STAGING_CREDENTIAL_REFERENCE: "chartwarden-stedi-api-key",
    STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT: "a".repeat(64),
    STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT_KEY_ID: "synthetic-key",
    STEDI_TEST_STAGING_ROUTE_FINGERPRINT: "b".repeat(64),
    NODE_ENV: "production",
    PROCESS_ROLE: "api",
    DATABASE_URL:
      "postgres://chartwarden_app@stedi-test-postgres:5432/cw_stedi_test_s3c2b-route-test",
    REDIS_URL: "redis://stedi-test-redis:6379/0",
  })!;
}

function authenticate(request: FastifyRequest): void {
  request.context.userId = request.headers["x-test-user"] as string;
  request.context.organizationId = request.headers["x-test-org"] as string;
  request.context.roles = ["org_admin"];
  request.context.providerEntityIds = [PROVIDER];
  request.context.attributes = {
    membershipId: MEMBERSHIP,
    actorKind: request.headers["x-test-actor-kind"] ?? "user",
    sessionId: request.headers["x-test-session"] ?? "session-1",
  };
}

const headers = {
  "x-test-user": USER,
  "x-test-org": ORG,
  "x-test-session": "authenticated-session-1",
};

function makeService() {
  return {
    preflight: vi.fn(async () => ({
      available: true as const,
      fixtureId: "s3c2b-route-test",
      routeVerification: "deferred_until_claim_exists" as const,
      dispatchEnabled: false as const,
    })),
    reserve: vi.fn(async () => ({
      reservationId: RESERVATION,
      state: "reserved" as const,
      referralExternalId: `stedi-staging:${RESERVATION}`,
      expiresAt: new Date("2026-12-21T12:00:00.000Z"),
    })),
    readHandoff: vi.fn(async () => ({
      reservationId: RESERVATION,
      reservationState: "reserved" as const,
      phase: "awaiting_referral" as const,
      version: 1,
      expiresAt: new Date("2026-12-21T12:00:00.000Z"),
      dispatchEnabled: false as const,
      referralCorrelation: `stedi-staging:${RESERVATION}`,
      nextAction: { action: "create_referral" as const, requiredRole: "intake_staff" as const },
    })),
    resume: vi.fn(async () => ({
      reservationId: RESERVATION,
      reservationState: "reserved" as const,
      phase: "awaiting_referral" as const,
      version: 1,
      expiresAt: new Date("2026-12-21T12:00:00.000Z"),
      dispatchEnabled: false as const,
      referralCorrelation: `stedi-staging:${RESERVATION}`,
      nextAction: { action: "create_referral" as const, requiredRole: "intake_staff" as const },
    })),
    revoke: vi.fn(async () => undefined),
    readGeneratedReferralId: vi.fn(),
    bindGeneratedPatient: vi.fn(),
    bindGeneratedAdmission: vi.fn(),
    bindGeneratedClaim: vi.fn(),
    complete: vi.fn(),
    markFailed: vi.fn(),
    expire: vi.fn(),
    readBoundTarget: vi.fn(),
  } as unknown as StagingPreparationReservationService;
}

describe("staging preparation operator routes", () => {
  afterEach(() => {
    resetAuthorizationContract();
    resetRbacEngine();
  });

  it("takes operator/session identity from authenticated context and returns only fixed staging actions", async () => {
    const permissions = createInMemoryEffectivePermissionStore([
      {
        orgId: ORG,
        userId: USER,
        grants: [
          {
            roleKey: "org_admin",
            enabled: true,
            expiresAt: null,
            permissionKeys: ["billing.claim.submit"],
          },
        ],
      },
    ]);
    registerEffectivePermissionResolver(permissions.store);
    const service = makeService();
    const app = buildServer({ authenticate, security: { rateLimitEnabled: false } });
    registerStagingPreparationRoutes(app, { service, runtime: runtime() });

    const started = await app.inject({
      method: "POST",
      url: "/api/v1/billing/stedi-test/staging/preparations",
      headers: { ...headers, "idempotency-key": "start-s3c2b-1" },
      payload: { userId: "attacker", providerEntityId: "attacker", dispatchEnabled: true },
    });
    expect(started.statusCode).toBe(201);
    expect(started.json()).toMatchObject({ reservationId: RESERVATION, dispatchEnabled: false });
    expect(service.reserve).toHaveBeenCalledWith({
      actor: expect.objectContaining({
        organizationId: ORG,
        userId: USER,
        membershipId: MEMBERSHIP,
        providerEntityId: PROVIDER,
        sessionId: "authenticated-session-1",
        actorKind: "user",
      }),
    });

    const status = await app.inject({
      method: "GET",
      url: `/api/v1/billing/stedi-test/staging/preparations/${RESERVATION}`,
      headers,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      phase: "awaiting_referral",
      nextAction: { action: "create_referral", requiredRole: "intake_staff" },
      dispatchEnabled: false,
    });
    await app.close();
  });

  it("requires the staging operator permission before calling the reservation capability", async () => {
    registerEffectivePermissionResolver(createInMemoryEffectivePermissionStore([]).store);
    const service = makeService();
    const app = buildServer({ authenticate, security: { rateLimitEnabled: false } });
    registerStagingPreparationRoutes(app, { service, runtime: runtime() });
    const denied = await app.inject({
      method: "POST",
      url: "/api/v1/billing/stedi-test/staging/preparations",
      headers: { ...headers, "idempotency-key": "start-denied" },
      payload: {},
    });
    expect(denied.statusCode).toBe(403);
    expect(service.reserve).not.toHaveBeenCalled();
    await app.close();
  });

  it("refuses an AI actor before it reaches the staging service", async () => {
    const permissions = createInMemoryEffectivePermissionStore([
      {
        orgId: ORG,
        userId: USER,
        grants: [
          {
            roleKey: "org_admin",
            enabled: true,
            expiresAt: null,
            permissionKeys: ["billing.claim.submit"],
          },
        ],
      },
    ]);
    registerEffectivePermissionResolver(permissions.store);
    const service = makeService();
    const app = buildServer({ authenticate, security: { rateLimitEnabled: false } });
    registerStagingPreparationRoutes(app, { service, runtime: runtime() });
    const denied = await app.inject({
      method: "POST",
      url: "/api/v1/billing/stedi-test/staging/preparations",
      headers: {
        ...headers,
        "x-test-actor-kind": "ai_assistant",
        "idempotency-key": "start-ai-denied",
      },
      payload: {},
    });
    expect(denied.statusCode).toBe(403);
    expect(service.reserve).not.toHaveBeenCalled();
    await app.close();
  });

  it("cannot mount when staging dispatch is enabled, and production has no staging runtime", async () => {
    const service = makeService();
    const app = appForRegistration();
    expect(() =>
      registerStagingPreparationRoutes(app, {
        service,
        runtime: { ...runtime(), dispatchEnabled: true },
      }),
    ).toThrow(/dispatch-disabled staging identity/);
    expect(
      stediTestStagingRuntimeFromEnv({
        CHARTWARDEN_DEPLOYMENT_ENV: "production",
        STEDI_TEST_STAGING_ENABLED: "false",
        NODE_ENV: "production",
        PROCESS_ROLE: "api",
      }),
    ).toBeNull();
    await app.close();
  });
});

function appForRegistration() {
  return buildServer({ authenticate, security: { rateLimitEnabled: false } });
}
