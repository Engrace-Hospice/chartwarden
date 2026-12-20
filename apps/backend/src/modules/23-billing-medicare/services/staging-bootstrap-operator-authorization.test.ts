import {
  resetEffectivePermissionResolver,
  setEffectivePermissionResolver,
} from "@chartwarden/auth";
import type { SessionContextResolver } from "@chartwarden/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStagingBootstrapOperatorAuthorizationService } from "./staging-bootstrap-operator-authorization";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const MEMBERSHIP = "33333333-3333-4333-8333-333333333333";
const PROVIDER = "44444444-4444-4444-8444-444444444444";
const CLAIM = "55555555-5555-4555-8555-555555555555";
const SESSION = "session-s3c-test";
const NOW = new Date("2026-12-20T12:00:00.000Z");

const { auditMock } = vi.hoisted(() => ({ auditMock: vi.fn() }));
vi.mock("@chartwarden/audit", () => ({ audit: (...args: unknown[]) => auditMock(...args) }));
vi.mock("@chartwarden/tenancy", () => ({
  withOrgContext: async (_db: unknown, _scope: unknown, operation: (tx: unknown) => unknown) =>
    operation({}),
}));

function fixtureResolver(): SessionContextResolver {
  return {
    async resolveActor() {
      return {
        userId: USER,
        membershipId: MEMBERSHIP,
        organizationId: ORG,
        roles: ["org_admin"],
        providerEntityIds: [PROVIDER],
        locationIds: [],
        sessionClass: "staff",
        portalAccountId: null,
        sessionPatientId: null,
        deviceAttestation: null,
        externalActorId: null,
        engagementId: null,
        auditorStage: null,
      };
    },
    async resolveStepUpState() {
      return { lastStepUpAt: new Date(NOW.getTime() - 60_000), lastStepUpFactor: "webauthn" };
    },
    async resolveStepUpPolicy() {
      return { qualifyingFactors: ["webauthn", "totp"], maxAgeSec: 300 };
    },
  };
}

function fixture() {
  const resolver = fixtureResolver();
  const runtime = {
    deployment: "staging" as const,
    status: "disabled" as const,
    reasonCode: "campaign_authorization_required" as const,
    dispatchEnabled: false,
    egressApprovalReference: null,
    target: {
      deploymentId: "s3c-test",
      organizationId: ORG,
      providerEntityId: PROVIDER,
      claimId: CLAIM,
      patientId: "66666666-6666-4666-8666-666666666666",
      admissionId: "77777777-7777-4777-8777-777777777777",
      operatorUserId: USER,
      electionEffectiveDate: "2026-08-01",
      serviceFrom: "2026-08-01",
      serviceTo: "2026-08-07",
      fixtureId: "s3c-test-fixture",
      accountReference: `stedi:credential-sha256:${"a".repeat(64)}`,
      credentialReference: "chartwarden-stedi-api-key" as const,
      credentialFingerprint: "b".repeat(64),
      credentialFingerprintKeyId: "synthetic-key-01",
      routeFingerprint: "c".repeat(64),
      maximumClaimSubmissions: 1 as const,
    },
  };
  const actor = {
    organizationId: ORG,
    userId: USER,
    membershipId: MEMBERSHIP,
    providerEntityId: PROVIDER,
    sessionId: SESSION,
    actorKind: "user",
    correlationId: "s3c-auth-test",
  };
  return {
    resolver,
    runtime,
    actor,
    service: buildStagingBootstrapOperatorAuthorizationService({
      db: {} as never,
      sessionContextResolver: resolver,
      clock: () => NOW,
    }),
  };
}

beforeEach(() => {
  auditMock.mockClear();
  setEffectivePermissionResolver(() => new Set(["billing.claim.submit"]));
});
afterEach(() => resetEffectivePermissionResolver());

describe("staging bootstrap operator authorization", () => {
  it("requires the resolved active session, provider scope, M3 permission and fresh M2 step-up", async () => {
    const { service, runtime, actor } = fixture();
    await expect(service.authorize({ actor, runtime })).resolves.toMatchObject({
      userId: USER,
      membershipId: MEMBERSHIP,
      roleKeys: ["org_admin"],
      correlationId: "s3c-auth-test",
    });
    expect(auditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: USER, organizationId: ORG }),
      expect.objectContaining({
        outcome: "success",
        eventType: "m23.staging.bootstrap.operator_authorization",
      }),
    );
  });

  it("denies an actor outside the pinned staging operator scope", async () => {
    const { service, runtime, actor } = fixture();
    await expect(
      service.authorize({
        actor: { ...actor, userId: "88888888-8888-4888-8888-888888888888" },
        runtime,
      }),
    ).rejects.toMatchObject({ reason: "staging_operator_mismatch" });
    expect(auditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ outcome: "denied" }),
    );
  });

  it("denies when the current M3 permission resolver does not grant billing submission", async () => {
    setEffectivePermissionResolver(() => new Set());
    const { service, runtime, actor } = fixture();
    await expect(service.authorize({ actor, runtime })).rejects.toMatchObject({
      reason: "staging_operator_unauthorized",
    });
  });

  it("denies a missing or expired server-side session context", async () => {
    const { runtime, actor } = fixture();
    const missingSession: SessionContextResolver = {
      async resolveActor() {
        return null;
      },
      async resolveStepUpState() {
        return null;
      },
      async resolveStepUpPolicy() {
        return { qualifyingFactors: ["webauthn"], maxAgeSec: 300 };
      },
    };
    const service = buildStagingBootstrapOperatorAuthorizationService({
      db: {} as never,
      sessionContextResolver: missingSession,
      clock: () => NOW,
    });
    await expect(service.authorize({ actor, runtime })).rejects.toMatchObject({
      reason: "staging_operator_unauthorized",
    });
  });

  it("denies stale step-up evidence using the normal M2 policy", async () => {
    const { runtime, actor } = fixture();
    const staleResolver = {
      ...fixtureResolver(),
      async resolveStepUpState() {
        return {
          lastStepUpAt: new Date(NOW.getTime() - 10 * 60_000),
          lastStepUpFactor: "webauthn" as const,
        };
      },
    };
    const service = buildStagingBootstrapOperatorAuthorizationService({
      db: {} as never,
      sessionContextResolver: staleResolver,
      clock: () => NOW,
    });
    await expect(service.authorize({ actor, runtime })).rejects.toMatchObject({
      reason: "staging_operator_step_up_required",
    });
  });
});
