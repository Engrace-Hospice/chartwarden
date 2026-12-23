import { describe, expect, it, vi } from "vitest";
import type { OfflineClearinghouseExecution } from "../offline-clearinghouse-execution";
import { isMedicareNoticeEnrollmentAuthorized } from "./medicare-notice-production-loader";

const scope = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  providerEntityId: "22222222-2222-4222-8222-222222222222",
  accountReference: "claimmd:test:synthetic-account",
  usage: "test",
} as const;

const offlineRoute = {
  transactionType: "837i",
  provenance: "offline_uat_contract",
} as const;

const pendingEnrollment = {
  status: "pending",
  verificationSource: "offline_uat_contract",
  verificationRef: "offline:chartwarden-bil-uat1d-1234abcd:837i",
  verifiedByMembershipId: null,
  verifiedAt: null,
} as const;

function offlineExecution(
  overrides: { route?: boolean; enrollment?: boolean; transaction?: boolean } = {},
) {
  return {
    authorizeRoute: vi.fn(async () => overrides.route ?? true),
    authorizePendingEnrollment: vi.fn(async () => overrides.enrollment ?? true),
    allowsTransaction: vi.fn(async () => overrides.transaction ?? true),
  } as unknown as OfflineClearinghouseExecution;
}

describe("Medicare notice enrollment authorization", () => {
  it("keeps an ordinarily verified enrollment on the existing production path", async () => {
    await expect(
      isMedicareNoticeEnrollmentAuthorized({
        ...scope,
        transaction: "noe",
        route: { transactionType: "837i", provenance: "operator_verified" },
        enrollment: { ...pendingEnrollment, status: "verified" },
        enrollmentCount: 1,
      }),
    ).resolves.toBe(true);
  });

  it("allows a pending enrollment only for an authorized offline NOE on its synthetic route", async () => {
    const execution = offlineExecution();
    await expect(
      isMedicareNoticeEnrollmentAuthorized({
        ...scope,
        transaction: "noe",
        route: offlineRoute,
        enrollment: pendingEnrollment,
        enrollmentCount: 1,
        offlineExecution: execution,
      }),
    ).resolves.toBe(true);
    expect(execution.authorizeRoute).toHaveBeenCalledWith({
      ...scope,
      transactionType: "837i",
      provenance: "offline_uat_contract",
    });
    expect(execution.authorizePendingEnrollment).toHaveBeenCalledWith({
      ...scope,
      transactionType: "837i",
      ...pendingEnrollment,
    });
    expect(execution.allowsTransaction).toHaveBeenCalledWith({ ...scope, transaction: "noe" });
  });

  it("refuses pending or ambiguous enrollment outside the exact offline NOE scope", async () => {
    const execution = offlineExecution();
    const base = {
      ...scope,
      transaction: "noe" as const,
      route: offlineRoute,
      enrollment: pendingEnrollment,
      enrollmentCount: 1,
    };
    await expect(isMedicareNoticeEnrollmentAuthorized(base)).resolves.toBe(false);
    await expect(
      isMedicareNoticeEnrollmentAuthorized({
        ...base,
        transaction: "notr",
        offlineExecution: execution,
      }),
    ).resolves.toBe(false);
    await expect(
      isMedicareNoticeEnrollmentAuthorized({
        ...base,
        route: { ...offlineRoute, provenance: "tenant" },
        offlineExecution: execution,
      }),
    ).resolves.toBe(false);
    await expect(
      isMedicareNoticeEnrollmentAuthorized({
        ...base,
        enrollmentCount: 2,
        offlineExecution: execution,
      }),
    ).resolves.toBe(false);
  });

  it("requires every runtime-owned offline authorization check to pass", async () => {
    const execution = offlineExecution({ enrollment: false });
    await expect(
      isMedicareNoticeEnrollmentAuthorized({
        ...scope,
        transaction: "noe",
        route: offlineRoute,
        enrollment: pendingEnrollment,
        enrollmentCount: 1,
        offlineExecution: execution,
      }),
    ).resolves.toBe(false);
  });
});
