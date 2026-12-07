import type { ClaimDocument837iDetail } from "@chartwarden/billing";
import { type Claim837iInput, build837iClaim } from "@chartwarden/x12-837-client";
import { describe, expect, it } from "vitest";
import {
  type Synthetic837iExpectedParties,
  inspectSynthetic837iPreview,
} from "../services/claim-837i-synthetic-preview";

const input: Claim837iInput = {
  envelope: {
    senderId: "CHARTWARDEN01",
    receiverId: "STEDI",
    applicationReceiverCode: "STEDI",
    interchangeControlNumber: 101,
    usage: "T",
    createdAt: new Date("2026-12-04T12:00:00.000Z"),
  },
  submitter: {
    name: "Synthetic Hospice",
    id: "CHARTWARDEN01",
    contactName: "Billing Office",
    contactPhone: "5035550100",
  },
  receiver: { name: "Test Receiver", id: "STEDI" },
  billingProvider: {
    organizationName: "Synthetic Hospice",
    npi: "1234567893",
    taxId: "931234567",
    address: { line1: "123 Test St", city: "Portland", state: "OR", postalCode: "97201" },
  },
  subscriber: {
    firstName: "Jane",
    lastName: "Testpatient",
    mbi: "1EG4TE5MK73",
    address: { line1: "123 Test St", city: "Portland", state: "OR", postalCode: "97201" },
    birthDate: "1940-03-15",
    sex: "F",
  },
  payer: { name: "Test Payer", payerId: "STEDI" },
  attendingPhysician: { firstName: "Alex", lastName: "Example", npi: "1245319599" },
  claim: {
    controlNumber: "SYNTHETIC-CLAIM-01",
    frequency: "2",
    statementFromDate: "2026-12-04",
    statementThroughDate: "2026-12-04",
    admissionDate: "2026-12-03",
    admissionTypeCode: "1",
    admissionSource: "1",
    patientStatus: "30",
    principalDiagnosis: "C34.90",
    otherDiagnoses: [],
    conditionCodes: [],
    occurrenceCodes: [],
    occurrenceSpans: [],
    valueCodes: [{ code: "61", amount: "38900" }],
    lines: [
      {
        revenueCode: "0651",
        hcpcs: "Q5001",
        chargeCents: 26088,
        units: 1,
        unitBasis: "DA",
        serviceDate: "2026-12-04",
      },
    ],
  },
};
const claim = input.claim;
const lines = claim.lines.map((line, index) => ({
  sourceLineId: `synthetic-line-${index + 1}`,
  lineNumber: index + 1,
  revenueCode: line.revenueCode,
  hcpcs: line.hcpcs ?? "",
  modifiers: line.modifiers ?? [],
  units: line.units,
  chargeCents: line.chargeCents,
  noncoveredCents: line.noncoveredCents ?? 0,
  serviceDateFrom: line.serviceDate,
  serviceDateTo: line.serviceThroughDate ?? line.serviceDate,
}));
const document: ClaimDocument837iDetail = {
  claimId: "synthetic-claim",
  claimControlNumber: claim.controlNumber,
  tob: `81${claim.frequency}`,
  serviceFrom: claim.statementFromDate,
  serviceTo: claim.statementThroughDate,
  admissionTypeCode: claim.admissionTypeCode,
  admissionSourceCode: claim.admissionSource,
  valueCodes: claim.valueCodes.map((value) => ({ code: value.code, cbsaCode: value.amount })),
  dischargeCodes: {
    patientStatus: claim.patientStatus,
    conditionCodes: claim.conditionCodes,
    occurrenceCodes: claim.occurrenceCodes,
  },
  occurrenceSpans: [],
  frequency: claim.frequency,
  admissionDate: claim.admissionDate,
  lines,
  totalChargeCents: lines.reduce((total, line) => total + line.chargeCents, 0),
  nonCoveredChargeCents: lines.reduce((total, line) => total + line.noncoveredCents, 0),
  diagnoses: [{ icd10Code: claim.principalDiagnosis, sequence: 1, qualifier: "ABK" }],
  attendingPhysician: input.attendingPhysician,
  certifyingPhysician: null,
  payerClaimControlNumber: null,
};
const expected: Synthetic837iExpectedParties = {
  accountNumber: "CHARTWARDEN01",
  submitterId: "CHARTWARDEN01",
  receiverId: "STEDI",
  providerNpi: input.billingProvider.npi,
  providerTin: input.billingProvider.taxId,
  payerId: input.payer.payerId,
};

describe("inspectSynthetic837iPreview", () => {
  it("accepts a structurally consistent 837I matching its claim document and synthetic parties", () => {
    const result = inspectSynthetic837iPreview(build837iClaim(input), document, expected);

    expect(result).toEqual({
      ok: true,
      inspection: {
        lineCount: lines.length,
        billedCents: document.totalChargeCents,
        transactionControlNumber: "0101",
        interchangeControlNumber: "000000101",
      },
    });
  });

  it("refuses a rendered line that differs from the persisted claim document", () => {
    const x12 = build837iClaim(input).replace(
      "SV2*0651*HC:Q5001*260.88",
      "SV2*0651*HC:Q5001*261.88",
    );

    const result = inspectSynthetic837iPreview(x12, document, expected);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.gaps.map((item) => item.field)).toContain("claim.lines[1]");
  });
});
