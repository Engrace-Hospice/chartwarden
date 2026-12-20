import { describe, expect, it, vi } from "vitest";
import {
  bindStediTestStagingTarget,
  createStediTestStagingFetch,
  matchesStediTestStagingClaim,
  matchesStediTestStagingTarget,
  stediTestStagingRuntimeFromEnv,
} from "./stedi-test-staging-runtime";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROVIDER = "22222222-2222-4222-8222-222222222222";
const CLAIM = "33333333-3333-4333-8333-333333333333";
const PATIENT = "44444444-4444-4444-8444-444444444444";
const ADMISSION = "55555555-5555-4555-8555-555555555555";
const USER = "66666666-6666-4666-8666-666666666666";

const baseEnv = {
  CHARTWARDEN_DEPLOYMENT_ENV: "staging",
  STEDI_TEST_STAGING_ENABLED: "true",
  STEDI_TEST_STAGING_DEPLOYMENT_ID: "staging-demo-01",
  STEDI_TEST_STAGING_ORGANIZATION_ID: ORG,
  STEDI_TEST_STAGING_PROVIDER_ENTITY_ID: PROVIDER,
  STEDI_TEST_STAGING_OPERATOR_USER_ID: USER,
  STEDI_TEST_STAGING_ELECTION_DATE: "2026-12-01",
  STEDI_TEST_STAGING_SERVICE_FROM: "2026-12-01",
  STEDI_TEST_STAGING_SERVICE_TO: "2026-12-05",
  STEDI_TEST_STAGING_FIXTURE_ID: "fixture-stedi-01",
  STEDI_TEST_STAGING_ACCOUNT_REFERENCE: `stedi:credential-sha256:${"b".repeat(64)}`,
  STEDI_TEST_STAGING_CREDENTIAL_REFERENCE: "chartwarden-stedi-api-key",
  STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT: "a".repeat(64),
  STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT_KEY_ID: "staging-key-01",
  STEDI_TEST_STAGING_ROUTE_FINGERPRINT: "c".repeat(64),
  NODE_ENV: "production",
  PROCESS_ROLE: "api",
  DATABASE_URL:
    "postgres://chartwarden_app:fixture@stedi-test-postgres:5432/cw_stedi_test_staging-demo-01",
  REDIS_URL: "redis://:fixture@stedi-test-redis:6379/0",
} as const;

describe("server-owned Stedi Test staging runtime", () => {
  it("is absent outside staging and inert when staging is default-disabled", () => {
    expect(stediTestStagingRuntimeFromEnv({})).toBeNull();
    expect(stediTestStagingRuntimeFromEnv({ CHARTWARDEN_DEPLOYMENT_ENV: "staging" })).toMatchObject(
      { status: "disabled", dispatchEnabled: false, target: null },
    );
  });

  it("requires production-mode process roles and isolated database/Redis identities", () => {
    expect(() => stediTestStagingRuntimeFromEnv({ ...baseEnv, PROCESS_ROLE: "all" })).toThrow(
      "Stedi Test staging configuration is invalid",
    );
    expect(() =>
      stediTestStagingRuntimeFromEnv({
        ...baseEnv,
        DATABASE_URL: "postgres://chartwarden_app:fixture@postgres:5432/production",
      }),
    ).toThrow("Stedi Test staging configuration is invalid");
    expect(() =>
      stediTestStagingRuntimeFromEnv({ ...baseEnv, REDIS_URL: "redis://valkey:6379/0" }),
    ).toThrow("Stedi Test staging configuration is invalid");
  });

  it("keeps generated IDs out of configuration and binds a strict target after reservation read", () => {
    const configured = stediTestStagingRuntimeFromEnv(baseEnv)!;
    expect(configured.target).toBeNull();
    expect(() =>
      stediTestStagingRuntimeFromEnv({ ...baseEnv, STEDI_TEST_STAGING_CLAIM_ID: CLAIM }),
    ).toThrow("Stedi Test staging configuration is invalid");
    const runtime = bindStediTestStagingTarget(configured, {
      claimId: CLAIM,
      patientId: PATIENT,
      admissionId: ADMISSION,
      routeFingerprint: "c".repeat(64),
    });
    expect(runtime).toMatchObject({
      status: "disabled",
      reasonCode: "egress_not_approved",
      dispatchEnabled: false,
      target: {
        organizationId: ORG,
        providerEntityId: PROVIDER,
        claimId: CLAIM,
        patientId: PATIENT,
        admissionId: ADMISSION,
        operatorUserId: USER,
        fixtureId: "fixture-stedi-01",
        accountReference: `stedi:credential-sha256:${"b".repeat(64)}`,
        credentialReference: "chartwarden-stedi-api-key",
        routeFingerprint: "c".repeat(64),
        maximumClaimSubmissions: 1,
      },
    });
    expect(
      matchesStediTestStagingClaim(runtime!, {
        organizationId: ORG,
        providerEntityId: PROVIDER,
        claimId: CLAIM,
        patientId: PATIENT,
        admissionId: ADMISSION,
        userId: USER,
      }),
    ).toBe(false);
    expect(
      matchesStediTestStagingTarget(runtime!, {
        organizationId: ORG,
        providerEntityId: PROVIDER,
        claimId: CLAIM,
        patientId: PATIENT,
        admissionId: ADMISSION,
        userId: USER,
      }),
    ).toBe(true);

    const approvedConfigured = stediTestStagingRuntimeFromEnv({
      ...baseEnv,
      STEDI_TEST_STAGING_EGRESS_APPROVED: "true",
      STEDI_TEST_STAGING_CAMPAIGN_APPROVAL_REF: "OPS-TEST-2026-01",
    })!;
    const approved = bindStediTestStagingTarget(approvedConfigured, {
      claimId: CLAIM,
      patientId: PATIENT,
      admissionId: ADMISSION,
      routeFingerprint: "c".repeat(64),
    });
    expect(approved).toMatchObject({
      status: "disabled",
      reasonCode: "campaign_authorization_required",
      dispatchEnabled: false,
    });
    expect(
      matchesStediTestStagingClaim(approved!, {
        organizationId: ORG,
        providerEntityId: PROVIDER,
        claimId: CLAIM,
        patientId: PATIENT,
        admissionId: ADMISSION,
        userId: USER,
      }),
    ).toBe(false);
    expect(
      matchesStediTestStagingClaim(approved!, {
        organizationId: ORG,
        providerEntityId: PROVIDER,
        claimId: "77777777-7777-4777-8777-777777777777",
        userId: USER,
      }),
    ).toBe(false);
  });

  it("requires an approval reference for egress and rejects production credential fallback", () => {
    expect(() =>
      stediTestStagingRuntimeFromEnv({
        ...baseEnv,
        STEDI_TEST_STAGING_EGRESS_APPROVED: "true",
      }),
    ).toThrow("Stedi Test staging configuration is invalid");
    expect(() =>
      stediTestStagingRuntimeFromEnv({ ...baseEnv, STEDI_API_KEY: "synthetic-sentinel" }),
    ).toThrow("Stedi Test staging configuration is invalid");
    expect(() =>
      stediTestStagingRuntimeFromEnv({
        ...baseEnv,
        STEDI_TEST_STAGING_ENABLED: "true",
        CHARTWARDEN_DEPLOYMENT_ENV: "production",
      }),
    ).toThrow("Stedi Test staging configuration is invalid");
    expect(() =>
      stediTestStagingRuntimeFromEnv({ ...baseEnv, CLEARINGHOUSE_VENDOR: "claimmd" }),
    ).toThrow("Stedi Test staging configuration is invalid");
  });

  it("allows only the exact raw-837I POST endpoint and forces redirect refusal", async () => {
    const configured = stediTestStagingRuntimeFromEnv({
      ...baseEnv,
      STEDI_TEST_STAGING_EGRESS_APPROVED: "true",
      STEDI_TEST_STAGING_CAMPAIGN_APPROVAL_REF: "OPS-TEST-2026-01",
    })!;
    const runtime = {
      ...configured,
      status: "ready" as const,
      reasonCode: null,
      dispatchEnabled: true,
    };
    const delegate = vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      expect(init?.credentials).toBe("omit");
      return new Response("{}", { status: 200 });
    });
    const fetch = createStediTestStagingFetch(runtime, delegate as typeof globalThis.fetch);
    await fetch(
      "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission",
      { method: "POST" },
    );
    expect(delegate).toHaveBeenCalledTimes(1);
    await expect(fetch("https://example.invalid/claim", { method: "POST" })).rejects.toThrow(
      "Stedi Test staging destination refused",
    );
    await expect(
      fetch(
        "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission",
        { method: "GET" },
      ),
    ).rejects.toThrow("Stedi Test staging destination refused");
    expect(delegate).toHaveBeenCalledTimes(1);
  });

  it("does not call a fetch delegate while dispatch is disabled", async () => {
    const runtime = stediTestStagingRuntimeFromEnv(baseEnv)!;
    const delegate = vi.fn();
    await expect(
      createStediTestStagingFetch(runtime, delegate as typeof globalThis.fetch)(
        "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission",
        { method: "POST" },
      ),
    ).rejects.toThrow("Stedi Test staging egress is disabled");
    expect(delegate).not.toHaveBeenCalled();
  });
});
