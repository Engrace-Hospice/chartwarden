import { describe, expect, it, vi } from "vitest";
import {
  STEDI_PAYER_PREFLIGHT_ENDPOINT,
  StediPayerPreflightError,
  fetchStediPayerPreflightEvidence,
  sanitizeStediPayerResponse,
} from "../lib/stedi-payer-preflight";

const supportKeys = [
  "claimPayment",
  "claimPaymentAdviceWithElectronicFundsTransfer",
  "claimStatus",
  "coordinationOfBenefits",
  "dentalClaimSubmission",
  "electronicFundsTransfer",
  "eligibilityCheck",
  "institutionalClaimSubmission",
  "professionalClaimSubmission",
  "unsolicitedClaimAttachment",
] as const;

function responseFixture() {
  return {
    payer: {
      stediId: "GXSZD",
      primaryPayerId: "06014",
      displayName: "Medicare J6 Home Health and Hospice",
      aliases: ["06014", "OREGON-HOSPICE"],
      names: ["Medicare J6 Home Health and Hospice"],
      programs: ["MEDICARE"],
      operatingStates: ["OR"],
      coverageTypes: ["medical"],
      transactionSupport: Object.fromEntries(
        supportKeys.map((key) => [
          key,
          key === "institutionalClaimSubmission" || key === "claimPayment"
            ? "ENROLLMENT_REQUIRED"
            : key === "claimStatus"
              ? "NOT_SUPPORTED"
              : "SUPPORTED",
        ]),
      ),
      enrollment: {
        ptanRequired: true,
        transactionEnrollmentProcesses: {
          institutionalClaim: {
            requestedEffectiveDate: "NOT_SUPPORTED",
            timeframe: "WEEKS",
            type: "MULTI_STEP",
          },
          claimPayment: {
            requestedEffectiveDate: "SUPPORTED",
            supportedAggregationPreferences: ["NPI", "TIN"],
            timeframe: "DAYS",
            type: "MULTI_STEP",
          },
          professionalClaim: { type: "ONE_CLICK", accessToken: "fixture-token-must-not-escape" },
        },
        credential: "fixture-credential-must-not-escape",
      },
      transactionSupportCredential: "fixture-secret-must-not-escape",
      payerApiKey: "fixture-key-must-not-escape",
    },
    accessToken: "fixture-top-level-token-must-not-escape",
  };
}

describe("Stedi payer preflight evidence", () => {
  it("retains typed nested payer metadata and exact values while dropping unlisted content", () => {
    const raw = responseFixture();
    const evidence = sanitizeStediPayerResponse(raw);

    expect(evidence).toEqual({
      stediId: "GXSZD",
      primaryPayerId: "06014",
      displayName: "Medicare J6 Home Health and Hospice",
      aliases: ["06014", "OREGON-HOSPICE"],
      names: ["Medicare J6 Home Health and Hospice"],
      programs: ["MEDICARE"],
      operatingStates: ["OR"],
      coverageTypes: ["medical"],
      transactionSupport: {
        institutionalClaimSubmission: "ENROLLMENT_REQUIRED",
        claimPayment: "ENROLLMENT_REQUIRED",
        claimStatus: "NOT_SUPPORTED",
      },
      enrollment: {
        ptanRequired: true,
        transactionEnrollmentProcesses: {
          institutionalClaim: {
            requestedEffectiveDate: "NOT_SUPPORTED",
            timeframe: "WEEKS",
            type: "MULTI_STEP",
          },
          claimPayment: {
            requestedEffectiveDate: "SUPPORTED",
            supportedAggregationPreferences: ["NPI", "TIN"],
            timeframe: "DAYS",
            type: "MULTI_STEP",
          },
        },
      },
    });

    const serialized = JSON.stringify(evidence);
    expect(serialized).not.toContain("fixture-token-must-not-escape");
    expect(serialized).not.toContain("fixture-credential-must-not-escape");
    expect(serialized).not.toContain("fixture-secret-must-not-escape");
    expect(serialized).not.toContain("fixture-key-must-not-escape");
    expect(serialized).not.toContain("fixture-top-level-token-must-not-escape");
    expect(raw.payer.transactionSupportCredential).toBe("fixture-secret-must-not-escape");
  });

  it("fails explicitly when required payer identity fields are missing or mismatched", () => {
    const missingStediId = responseFixture();
    delete (missingStediId.payer as { stediId?: string }).stediId;
    expect(() => sanitizeStediPayerResponse(missingStediId)).toThrowError(
      expect.objectContaining({
        code: "PAYER_REQUIRED_FIELD_MISSING",
        message: expect.stringContaining("payer.stediId"),
      }),
    );

    const missingPrimaryId = responseFixture();
    delete (missingPrimaryId.payer as { primaryPayerId?: string }).primaryPayerId;
    expect(() => sanitizeStediPayerResponse(missingPrimaryId)).toThrowError(
      expect.objectContaining({
        code: "PAYER_REQUIRED_FIELD_MISSING",
        message: expect.stringContaining("payer.primaryPayerId"),
      }),
    );

    const mismatch = responseFixture();
    mismatch.payer.primaryPayerId = "12M41";
    expect(() => sanitizeStediPayerResponse(mismatch)).toThrowError(
      expect.objectContaining({
        code: "PAYER_IDENTITY_MISMATCH",
        message: expect.stringContaining("payer.stediId/primaryPayerId"),
      }),
    );
  });

  it("preserves absent optional metadata as absent and rejects malformed present values", () => {
    const withoutOptional = responseFixture();
    delete (withoutOptional.payer as { coverageTypes?: string[] }).coverageTypes;
    delete (withoutOptional.payer as { operatingStates?: string[] }).operatingStates;
    delete (withoutOptional.payer as { enrollment?: unknown }).enrollment;
    const evidence = sanitizeStediPayerResponse(withoutOptional);
    expect("coverageTypes" in evidence).toBe(false);
    expect("operatingStates" in evidence).toBe(false);
    expect("enrollment" in evidence).toBe(false);

    const malformed = responseFixture();
    malformed.payer.coverageTypes = "medical" as never;
    expect(() => sanitizeStediPayerResponse(malformed)).toThrowError(
      expect.objectContaining({
        code: "PAYER_RESPONSE_MALFORMED",
        message: expect.stringContaining("payer.coverageTypes"),
      }),
    );

    const missingSupport = responseFixture();
    delete (missingSupport.payer.transactionSupport as Record<string, unknown>)
      .institutionalClaimSubmission;
    expect(() => sanitizeStediPayerResponse(missingSupport)).toThrowError(
      expect.objectContaining({
        code: "PAYER_REQUIRED_FIELD_MISSING",
        message: expect.stringContaining("payer.transactionSupport.institutionalClaimSubmission"),
      }),
    );
  });

  it("rejects unknown transaction statuses and malformed enrollment-process details", () => {
    const unsupportedValue = responseFixture();
    unsupportedValue.payer.transactionSupport.claimStatus = "UNKNOWN";
    expect(() => sanitizeStediPayerResponse(unsupportedValue)).toThrowError(
      expect.objectContaining({ code: "PAYER_RESPONSE_MALFORMED" }),
    );

    const malformedEnrollment = responseFixture();
    malformedEnrollment.payer.enrollment.transactionEnrollmentProcesses.claimPayment.timeframe =
      "MONTHS" as never;
    expect(() => sanitizeStediPayerResponse(malformedEnrollment)).toThrowError(
      expect.objectContaining({
        code: "PAYER_RESPONSE_MALFORMED",
        message: expect.stringContaining("claimPayment.timeframe"),
      }),
    );
  });

  it("returns complete decision evidence from one fixed GET without redirects or retry", async () => {
    const fetchMock = vi.fn(async (input: string, init: Readonly<RequestInit>) => {
      expect(input).toBe(STEDI_PAYER_PREFLIGHT_ENDPOINT);
      expect(init.method).toBe("GET");
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({
        Authorization: "synthetic-test-key-do-not-log",
        Accept: "application/json",
      });
      return { ok: true, status: 200, json: async () => responseFixture() };
    });

    const result = await fetchStediPayerPreflightEvidence({
      apiKey: "synthetic-test-key-do-not-log",
      fetchImpl: fetchMock,
      now: () => new Date("2026-12-11T22:00:00.000Z"),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      destination: STEDI_PAYER_PREFLIGHT_ENDPOINT,
      method: "GET",
      requestCount: 1,
      retries: 0,
      redirectPolicy: "error",
      retrievedAt: "2026-12-11T22:00:00.000Z",
      status: 200,
      payer: {
        stediId: "GXSZD",
        primaryPayerId: "06014",
        transactionSupport: {
          institutionalClaimSubmission: "ENROLLMENT_REQUIRED",
          claimPayment: "ENROLLMENT_REQUIRED",
          claimStatus: "NOT_SUPPORTED",
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain("synthetic-test-key-do-not-log");
  });

  it("surfaces typed identity failures without exposing response values", () => {
    const mismatch = responseFixture();
    mismatch.payer.stediId = "WRONG";
    try {
      sanitizeStediPayerResponse(mismatch);
      throw new Error("expected identity mismatch");
    } catch (error) {
      expect(error).toBeInstanceOf(StediPayerPreflightError);
      expect((error as StediPayerPreflightError).code).toBe("PAYER_IDENTITY_MISMATCH");
      expect((error as Error).message).not.toContain("WRONG");
    }
  });
});
