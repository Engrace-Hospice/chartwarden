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
const STEDI_ENV = {
  NODE_ENV: "development",
  PROCESS_ROLE: "api",
  DATABASE_URL: "postgres://chartwarden_app:local@127.0.0.1:55441/bilch2r1",
  BETTER_AUTH_URL: "http://127.0.0.1:3001",
  SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
  STEDI_TEST_KEY_IS_TEST: "yes",
  STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
  SYNTHETIC_BILLING_TEST_ORG_ID: ORG,
  SYNTHETIC_BILLING_TEST_USER_ID: USER,
};

describe("operator-enabled synthetic billing test access", () => {
  it("binds Stedi preparation only to the separate local Test fixture", () => {
    const target = syntheticBillingTestTargetFromEnv(STEDI_ENV);
    expect(target).toEqual({ organizationId: ORG, userId: USER, transportMode: "stedi_test" });
    expect(
      syntheticBillingTestIdentityMatches(target!, {
        ...validIdentity,
        organizationSlug: "stedi-test-hospice",
        organizationDisplayName: "ChartWarden Synthetic Stedi Hospice",
        tenantLegalBusinessName: "ChartWarden Synthetic Stedi Hospice",
        userEmail: "operator@stedi-test.example.test",
      }),
    ).toBe(true);
    expect(
      syntheticBillingTestTargetFromEnv({
        ...STEDI_ENV,
        SYNTHETIC_BILLING_TEST_CLINICIAN_USER_ID: CLINICIAN,
      }),
    ).toMatchObject({ transportMode: "stedi_test", clinicianUserId: CLINICIAN });
    for (const invalid of [
      { ...STEDI_ENV, NODE_ENV: "production" },
      { ...STEDI_ENV, STEDI_TEST_KEY_IS_TEST: "no" },
      { ...STEDI_ENV, STEDI_API_KEY: "production-key" },
      { ...STEDI_ENV, CLEARINGHOUSE_VENDOR: "stedi" },
      { ...STEDI_ENV, DATABASE_URL: VALID_ENV.DATABASE_URL },
      { ...STEDI_ENV, SYNTHETIC_BILLING_TEST_CLINICIAN_USER_ID: USER },
    ])
      expect(() => syntheticBillingTestTargetFromEnv(invalid)).toThrow();
  });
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
        { organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", userId: USER },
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
