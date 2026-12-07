import { describe, expect, it } from "vitest";
import {
  syntheticBillingTestIdentityMatches,
  syntheticBillingTestTargetFromEnv,
} from "../src/bootstrap/synthetic-billing-test-access";

const ORG = "8154d7b0-af0e-46fa-9231-3c0f989b4560";
const USER = "4bf234f5-4f15-42c2-b412-fe835668aa7f";
const CLINICIAN = "88f4fd9e-4232-4445-9dc4-cf312991d3f2";
const VALID_ENV = {
  NODE_ENV: "development",
  PROCESS_ROLE: "api",
  DATABASE_URL: "postgres://chartwarden_app:local@postgres:5432/bilch1t",
  BETTER_AUTH_URL: "http://localhost:53000",
  CLEARINGHOUSE_VENDOR: "claimmd",
  CLAIMMD_ACCOUNT_USAGE: "test",
  CLAIMMD_ACCOUNT_REFERENCE: "claimmd-test-main",
  CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: "",
  SYNTHETIC_BILLING_TEST_ORG_ID: ORG,
  SYNTHETIC_BILLING_TEST_USER_ID: USER,
};

const validIdentity = {
  organizationId: ORG,
  userId: USER,
  organizationSlug: "claimmd-test-hospice",
  organizationStatus: "created",
  organizationDisplayName: "ChartWarden Synthetic ClaimMD Hospice",
  tenantStatus: "onboarding",
  tenantLegalBusinessName: "ChartWarden Synthetic ClaimMD Hospice",
  tenantActivatedAt: null,
  membershipStatus: "active",
  userStatus: "active",
  userEmail: "billing.admin@claimmd-test.example.test",
};

describe("operator-enabled synthetic billing test access", () => {
  it("is disabled when the two operator-bound identities are absent", () => {
    expect(
      syntheticBillingTestTargetFromEnv({
        ...VALID_ENV,
        SYNTHETIC_BILLING_TEST_ORG_ID: undefined,
        SYNTHETIC_BILLING_TEST_USER_ID: undefined,
      }),
    ).toBeNull();
  });

  it("requires a complete local API configuration and a dedicated test database/account", () => {
    expect(syntheticBillingTestTargetFromEnv(VALID_ENV)).toEqual({
      organizationId: ORG,
      userId: USER,
    });
    expect(
      syntheticBillingTestTargetFromEnv({
        ...VALID_ENV,
        SYNTHETIC_BILLING_TEST_CLINICIAN_USER_ID: CLINICIAN,
      }),
    ).toEqual({ organizationId: ORG, userId: USER, clinicianUserId: CLINICIAN });
    for (const invalid of [
      { ...VALID_ENV, NODE_ENV: "production" },
      { ...VALID_ENV, PROCESS_ROLE: "worker" },
      { ...VALID_ENV, CLAIMMD_ACCOUNT_USAGE: "production" },
      { ...VALID_ENV, CLAIMMD_ACCOUNT_REFERENCE: "other-account" },
      { ...VALID_ENV, DATABASE_URL: "postgres://postgres:postgres@postgres:5432/bilch1t" },
      { ...VALID_ENV, DATABASE_URL: "postgres://app:secret@shared-staging:5432/bilch1t" },
      { ...VALID_ENV, DATABASE_URL: "postgres://app:secret@postgres:5432/chartwarden" },
      { ...VALID_ENV, BETTER_AUTH_URL: "https://app.example.com" },
      { ...VALID_ENV, CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS: ORG },
      { ...VALID_ENV, SYNTHETIC_BILLING_TEST_CLINICIAN_USER_ID: USER },
      { ...VALID_ENV, SYNTHETIC_BILLING_TEST_CLINICIAN_USER_ID: "not-a-uuid" },
    ]) {
      expect(() => syntheticBillingTestTargetFromEnv(invalid)).toThrow();
    }
  });

  it("refuses partial, malformed and non-synthetic target identities", () => {
    expect(() =>
      syntheticBillingTestTargetFromEnv({
        ...VALID_ENV,
        SYNTHETIC_BILLING_TEST_USER_ID: undefined,
      }),
    ).toThrow();
    expect(() =>
      syntheticBillingTestTargetFromEnv({
        ...VALID_ENV,
        SYNTHETIC_BILLING_TEST_ORG_ID: "not-a-uuid",
      }),
    ).toThrow();
    expect(
      syntheticBillingTestIdentityMatches(
        { ...VALID_ENV, SYNTHETIC_BILLING_TEST_ORG_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
        validIdentity,
      ),
    ).toBe(false);
  });

  it("requires the exact still-onboarding synthetic tenant and active synthetic user identity", () => {
    const target = { organizationId: ORG, userId: USER };
    expect(syntheticBillingTestIdentityMatches(target, validIdentity)).toBe(true);
    expect(
      syntheticBillingTestIdentityMatches(
        { organizationId: ORG, userId: USER, clinicianUserId: CLINICIAN },
        { ...validIdentity, userId: CLINICIAN, userEmail: "physician@claimmd-test.example.test" },
      ),
    ).toBe(true);
    for (const changed of [
      { ...validIdentity, organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      { ...validIdentity, userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      { ...validIdentity, organizationSlug: "another-tenant" },
      { ...validIdentity, organizationStatus: "active" },
      { ...validIdentity, organizationStatus: "suspended" },
      { ...validIdentity, organizationDisplayName: "Engrace Hospice" },
      { ...validIdentity, tenantStatus: "active" },
      { ...validIdentity, tenantActivatedAt: "2026-12-02T00:00:00.000Z" },
      { ...validIdentity, membershipStatus: "revoked" },
      { ...validIdentity, userStatus: "disabled" },
      { ...validIdentity, userEmail: "billing@example.com" },
    ]) {
      expect(syntheticBillingTestIdentityMatches(target, changed)).toBe(false);
    }
  });
});
