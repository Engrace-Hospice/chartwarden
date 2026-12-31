import { describe, expect, it } from "vitest";
import {
  type StediClaimStatusInquiry,
  buildClaimStatusRequest,
  parseClaimStatusResponse,
} from "./stedi-claim-status";
import { CH } from "./types";

const INQUIRY: StediClaimStatusInquiry = {
  controlNumber: "000000042",
  patientControlNumber: "000000042",
  payerId: "60054",
  billingProvider: { organizationName: "Synthetic Hospice", npi: "1234567893" },
  subscriber: {
    memberId: "SYN123456",
    firstName: "Test",
    lastName: "Patient",
    dateOfBirth: "1950-02-03",
  },
  serviceFrom: "2026-03-01",
  serviceTo: "2026-03-31",
  today: "2026-04-01",
  billingNpi: "1234567893",
};
const answer = (...codes: string[]) => ({
  tradingPartnerServiceId: "60054",
  providers: [{ npi: "1234567893", providerType: "BillingProvider" }],
  controlNumber: "000000042",
  claims: [
    {
      claimStatus: {
        patientAccountNumber: "000000042",
        tradingPartnerClaimNumber: "PAYER-77",
        statusCategoryCode: codes[0],
        statusCode: codes[1],
      },
    },
  ],
});
const state = (b: unknown) => {
  const r = parseClaimStatusResponse(
    {
      controlNumber: "000000042",
      patientControlNumber: "000000042",
      payerIds: ["60054"],
      billingNpi: "1234567893",
    },
    b,
  );
  return r.ok ? r.data.state : r.degraded.code;
};

describe("Stedi claim status (unverified, unbound)", () => {
  it("builds the request with compact dates", () => {
    const r = buildClaimStatusRequest(INQUIRY);
    expect(r.ok && r.data).toMatchObject({
      tradingPartnerServiceId: "60054",
      providers: [{ npi: "1234567893", providerType: "BillingProvider" }],
      subscriber: { dateOfBirth: "19500203" },
      encounter: { beginningDateOfService: "20260301", endDateOfService: "20260331" },
    });
  });

  it("refuses bad input without echoing it", () => {
    for (const bad of [
      { ...INQUIRY, controlNumber: "a b" },
      { ...INQUIRY, payerId: "" },
      { ...INQUIRY, serviceTo: "03/31/2026" },
      { ...INQUIRY, subscriber: { ...INQUIRY.subscriber, memberId: "" } },
      { ...INQUIRY, subscriber: { ...INQUIRY.subscriber, lastName: "Patient*Test" } },
    ]) {
      const r = buildClaimStatusRequest(bad);
      expect(!r.ok && r.degraded.code).toBe(CH.INVALID_REQUEST);
      expect(JSON.stringify(r)).not.toContain("Patient");
    }
  });

  it("maps known category codes to a status state", () => {
    expect(state(answer("A0"))).toBe("acknowledged");
    expect(state(answer("A1", "19"))).toBe("claim_received");
    expect(state(answer("A2", "20"))).toBe("accepted_for_adjudication");
    expect(state(answer("A5"))).toBe("accepted_for_adjudication");
    expect(state(answer("F1"))).toBe("finalized_paid");
    expect(state(answer("F2"))).toBe("finalized_denied");
    expect(state(answer("F3"))).toBe("finalized_revised");
    expect(state(answer("F4"))).toBe("finalized_no_payment");
    expect(state(answer("A7"))).toBe("rejected");
    expect(state(answer("P1"))).toBe("pending");
    expect(state(answer("P3"))).toBe("waiting_for_information");
  });

  it("uses claim-level status and does not promote a paid service-line status to the claim", () => {
    const claimLevelPending = answer("P1", "P1");
    const response = {
      ...claimLevelPending,
      claims: [
        {
          ...claimLevelPending.claims[0],
          serviceDetails: [
            {
              service: { procedureId: "SYNTHETIC-HCPCS" },
              status: [{ statusCategoryCode: "F1", statusCode: "65" }],
            },
          ],
        },
      ],
    };
    expect(state(response)).toBe("pending");
  });

  it("returns a correlated status without inventing an acknowledgment", () => {
    const ok = parseClaimStatusResponse(
      {
        controlNumber: "000000042",
        patientControlNumber: "000000042",
        payerIds: ["60054"],
        billingNpi: "1234567893",
      },
      answer("F1"),
    );
    expect(ok.ok && ok.data.latest).toBeNull();
    expect(ok.ok && ok.data.payerClaimNumber).toBe("PAYER-77");
  });

  it("distinguishes no match, ambiguous, identity mismatch and malformed status", () => {
    const expected = {
      controlNumber: "000000042",
      patientControlNumber: "000000042",
      payerClaimNumber: "PAYER-77",
      payerIds: ["60054"],
      billingNpi: "1234567893",
    };
    expect(state({ ...answer(), claims: [] })).toBe("not_found");
    for (const categoryCode of ["A4", "D0"]) {
      expect(parseClaimStatusResponse(expected, answer(categoryCode, "35"))).toMatchObject({
        ok: true,
        data: {
          state: "not_found",
          match: "no_match",
          categoryCode,
          statusCode: "35",
          payerClaimNumber: "PAYER-77",
        },
      });
    }
    expect(
      parseClaimStatusResponse(expected, {
        ...answer(),
        claims: [answer().claims[0], answer().claims[0]],
      }),
    ).toMatchObject({ ok: false, degraded: { code: CH.AMBIGUOUS_RESPONSE } });
    expect(
      parseClaimStatusResponse(expected, { ...answer(), tradingPartnerServiceId: "OTHER" }),
    ).toMatchObject({ ok: false, degraded: { code: CH.IDENTITY_MISMATCH } });
    const conflictingClaim = answer("F1");
    conflictingClaim.claims[0]!.claimStatus.tradingPartnerClaimNumber = "PAYER-OTHER";
    expect(parseClaimStatusResponse(expected, conflictingClaim)).toMatchObject({
      ok: false,
      degraded: { code: CH.IDENTITY_MISMATCH },
    });
    expect(state(answer("Z9"))).toBe(CH.INVALID_RESPONSE);
    expect(state({ ...answer(), claims: [{ notAStatus: true }] })).toBe(CH.INVALID_RESPONSE);
    expect(state({ ...answer(), errors: [{ code: "x" }] })).toBe(CH.INVALID_RESPONSE);
    expect(state(null)).toBe(CH.INVALID_RESPONSE);
  });

  it("classifies Stedi's documented errorResponse without exposing vendor text", () => {
    const expected = {
      controlNumber: "000000042",
      patientControlNumber: "000000042",
      payerIds: ["60054"],
      billingNpi: "1234567893",
    };
    expect(
      parseClaimStatusResponse(expected, {
        errorResponse: {
          code: "ENROLLMENT_REQUIRED",
          description: "sensitive vendor diagnostic text",
        },
      }),
    ).toMatchObject({
      ok: false,
      degraded: {
        code: CH.NOT_ENROLLED,
        reason: "the provider is not enrolled for this Stedi operation",
      },
    });
    expect(
      parseClaimStatusResponse(expected, {
        errorResponse: {
          code: "ACCOUNT_NOT_PROVISIONED",
          errors: [{ code: "ACCESS_DENIED", description: "sensitive vendor diagnostic text" }],
        },
      }),
    ).toMatchObject({ ok: false, degraded: { code: CH.NOT_PROVISIONED } });
    const generic = parseClaimStatusResponse(expected, {
      errorResponse: {
        code: "PAYER_SYSTEM_ERROR",
        description: "sensitive vendor diagnostic text",
      },
    });
    expect(generic).toMatchObject({ ok: false, degraded: { code: CH.UNAVAILABLE } });
    expect(JSON.stringify(generic)).not.toContain("sensitive vendor diagnostic text");
    expect(parseClaimStatusResponse(expected, { errorResponse: "malformed" })).toMatchObject({
      ok: false,
      degraded: { code: CH.INVALID_RESPONSE },
    });
    expect(
      parseClaimStatusResponse(expected, { errorResponse: { errors: "malformed" } }),
    ).toMatchObject({ ok: false, degraded: { code: CH.INVALID_RESPONSE } });
  });

  it("does not mistake a rejected 276 request for a payer no-match", () => {
    expect(
      parseClaimStatusResponse(
        {
          controlNumber: "000000042",
          patientControlNumber: "000000042",
          payerIds: ["60054"],
          billingNpi: "1234567893",
        },
        { ...answer(), transactionSetAcknowledgement: "R", claims: [] },
      ),
    ).toMatchObject({ ok: false, degraded: { code: CH.INVALID_REQUEST } });
    expect(
      parseClaimStatusResponse(
        {
          controlNumber: "000000042",
          patientControlNumber: "000000042",
          payerIds: ["60054"],
          billingNpi: "1234567893",
        },
        { ...answer(), transactionSetAcknowledgement: "E", claims: [] },
      ),
    ).toMatchObject({ ok: false, degraded: { code: CH.INVALID_REQUEST } });
    expect(
      parseClaimStatusResponse(
        {
          controlNumber: "000000042",
          patientControlNumber: "000000042",
          payerIds: ["60054"],
          billingNpi: "1234567893",
        },
        { ...answer("F1"), transactionSetAcknowledgement: "E" },
      ),
    ).toMatchObject({ ok: false, degraded: { code: CH.INVALID_REQUEST } });
  });
});
