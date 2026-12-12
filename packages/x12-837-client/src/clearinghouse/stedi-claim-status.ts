// Stedi's documented real-time 276/277 JSON contract (issue #820).
// This operation is production-only: Stedi documents that test claims and Test API keys are unsupported for real-time status.
// The subscriber block is transient PHI. The parser returns only status codes and identifiers, never vendor text or the body.
import { type X12WorkerResult, degraded } from "../types";
import { CH, type ClaimStatus, type ClaimStatusInquiry, type ClaimStatusState } from "./types";

export const STEDI_CLAIM_STATUS_PATH = "/2024-04-01/change/medicalnetwork/claimstatus/v2";
export const STEDI_CLAIM_STATUS_URL = `https://healthcare.us.stedi.com${STEDI_CLAIM_STATUS_PATH}`;

export type StediClaimStatusInquiry = ClaimStatusInquiry & {
  /** Our patient control number for correlation only. Stedi creates its own inquiry control number. */
  readonly controlNumber: string;
  readonly payerId: string;
  readonly billingNpi: string;
  readonly today: string;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_NUMBER_SHAPE = /^[A-Za-z0-9-]{1,64}$/;
const PAYER_ID_SHAPE = /^[A-Za-z0-9]{2,80}$/;
const MEMBER_ID_SHAPE = /^[^\s\p{Cc}]{1,80}$/u;
const STATUS_CODE_SHAPE = /^[A-Z][0-9A-Z]{1,2}$/;
const hasReservedDelimiter = (value: string): boolean => /[~*:^]/.test(value);

const isRealDate = (value: string): boolean =>
  ISO_DATE.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) &&
  new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const compact = (iso: string): string => iso.replaceAll("-", "");

/** The request body, or a PHI-free refusal. Matches Stedi's published JSON base request. */
export function buildClaimStatusRequest(
  q: StediClaimStatusInquiry,
): X12WorkerResult<Record<string, unknown>> {
  if (!CONTROL_NUMBER_SHAPE.test(q.controlNumber)) {
    return degraded(CH.INVALID_REQUEST, "claim status: unusable patient control number");
  }
  if (q.controlNumber !== q.patientControlNumber) {
    return degraded(
      CH.INVALID_REQUEST,
      "claim status: patient control number does not match the inquiry",
    );
  }
  if (!PAYER_ID_SHAPE.test(q.payerId) || !/^\d{10}$/.test(q.billingNpi)) {
    return degraded(
      CH.INVALID_REQUEST,
      "claim status: payer or billing provider identity is incomplete",
    );
  }
  if (
    ![q.serviceFrom, q.serviceTo, q.subscriber.dateOfBirth, q.today].every(isRealDate) ||
    q.serviceFrom > q.serviceTo ||
    q.serviceTo > q.today
  ) {
    return degraded(CH.INVALID_REQUEST, "claim status: service dates are invalid or in the future");
  }
  if (
    !MEMBER_ID_SHAPE.test(q.subscriber.memberId) ||
    !q.subscriber.firstName.trim() ||
    !q.subscriber.lastName.trim() ||
    !q.billingProvider.organizationName.trim() ||
    [
      q.subscriber.memberId,
      q.subscriber.firstName,
      q.subscriber.lastName,
      q.billingProvider.organizationName,
    ].some(hasReservedDelimiter)
  ) {
    return degraded(
      CH.INVALID_REQUEST,
      "claim status: required subscriber or provider information is incomplete",
    );
  }
  if (q.billingProvider.npi !== q.billingNpi) {
    return degraded(
      CH.IDENTITY_MISMATCH,
      "claim status: billing provider does not match the clearinghouse context",
    );
  }

  return {
    ok: true,
    data: {
      tradingPartnerServiceId: q.payerId,
      providers: [
        {
          organizationName: q.billingProvider.organizationName,
          npi: q.billingProvider.npi,
          providerType: "BillingProvider",
        },
      ],
      subscriber: {
        memberId: q.subscriber.memberId,
        firstName: q.subscriber.firstName,
        lastName: q.subscriber.lastName,
        dateOfBirth: compact(q.subscriber.dateOfBirth),
        ...(q.subscriber.gender ? { gender: q.subscriber.gender } : {}),
      },
      encounter: {
        beginningDateOfService: compact(q.serviceFrom),
        endDateOfService: compact(q.serviceTo),
      },
    },
  };
}

/** X12 277 categories stay separate from acknowledgment states; the original codes remain available for operator review. */
const CATEGORY_STATE: Readonly<Record<string, ClaimStatusState>> = {
  A0: "acknowledged",
  // X12 A1 is receipt only; it explicitly does not mean acceptance for adjudication.
  A1: "claim_received",
  A2: "accepted_for_adjudication",
  A3: "rejected",
  A4: "not_found",
  // X12 A5 describes a split upon acceptance into adjudication.
  A5: "accepted_for_adjudication",
  A6: "rejected",
  A7: "rejected",
  A8: "rejected",
  D0: "not_found",
  F0: "finalized",
  F1: "finalized_paid",
  F2: "finalized_denied",
  F3: "finalized_revised",
  F4: "finalized_no_payment",
  P0: "pending",
  P1: "pending",
  P2: "pending",
  P3: "waiting_for_information",
  P4: "waiting_for_information",
  P5: "pending",
  E0: "processing_error",
  E1: "processing_error",
  E2: "processing_error",
  E3: "processing_error",
  E4: "processing_error",
};

interface ExpectedIdentity {
  readonly controlNumber: string;
  readonly patientControlNumber: string;
  readonly payerClaimNumber?: string;
  readonly payerIds: readonly string[];
  readonly billingNpi: string;
}

function mismatch(reason: string): X12WorkerResult<ClaimStatus> {
  return degraded(CH.IDENTITY_MISMATCH, `claim status: ${reason}`);
}

function invalid(reason: string): X12WorkerResult<ClaimStatus> {
  return degraded(CH.INVALID_RESPONSE, `claim status: ${reason}`);
}

/** Map only a uniquely correlated response. A status response never becomes an acknowledgment event. */
export function parseClaimStatusResponse(
  expected: ExpectedIdentity,
  body: unknown,
): X12WorkerResult<ClaimStatus> {
  const root = record(body);
  if (!root) {
    return invalid("the answer is not a successful claim-status document");
  }
  if (root.errorResponse !== undefined) {
    const vendorError = record(root.errorResponse);
    if (!vendorError) return invalid("the answer contains an invalid vendor error response");
    if (
      (vendorError.code !== undefined && typeof vendorError.code !== "string") ||
      (vendorError.description !== undefined && typeof vendorError.description !== "string") ||
      (vendorError.errors !== undefined && !Array.isArray(vendorError.errors))
    ) {
      return invalid("the answer contains an invalid vendor error response");
    }
    const details = Array.isArray(vendorError.errors) ? vendorError.errors.map(record) : [];
    if (
      details.some(
        (item) =>
          !item ||
          (item.code !== undefined && typeof item.code !== "string") ||
          (item.description !== undefined && typeof item.description !== "string"),
      )
    ) {
      return invalid("the answer contains an invalid vendor error response");
    }
    const codes = [vendorError.code, ...details.map((item) => item?.code)].filter(
      (code): code is string => typeof code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(code),
    );
    if (
      codes.some((code) =>
        ["ENROLLMENT_REQUIRED", "PROVIDER_NOT_ENROLLED", "NOT_ENROLLED"].includes(code),
      )
    ) {
      return degraded(CH.NOT_ENROLLED, "the provider is not enrolled for this Stedi operation");
    }
    if (codes.includes("ACCOUNT_NOT_PROVISIONED")) {
      return degraded(
        CH.NOT_PROVISIONED,
        "the Stedi account is not provisioned for this operation",
      );
    }
    // Stedi documents errorResponse as a vendor failure envelope. Keep the distinction from malformed 2xx data
    // without surfacing descriptions, field values, transaction identifiers, or any other vendor response text.
    return degraded(CH.UNAVAILABLE, "Stedi returned an error for the claim-status inquiry");
  }
  if (Array.isArray(root.errors) && root.errors.length > 0) {
    return invalid("the answer contains an unrecognized error collection");
  }
  const syntaxError = root.implementationTransactionSetSyntaxError;
  if (typeof syntaxError === "string" && syntaxError.length > 0) {
    return degraded(CH.INVALID_REQUEST, "claim status: Stedi rejected the 276 request syntax");
  }
  if (syntaxError !== undefined && syntaxError !== null && typeof syntaxError !== "string") {
    return invalid("the answer contains an invalid syntax-error field");
  }
  if (root.transactionSetAcknowledgement !== undefined) {
    if (typeof root.transactionSetAcknowledgement !== "string") {
      return invalid("the answer contains an invalid transaction acknowledgment");
    }
    if (root.transactionSetAcknowledgement !== "A" && root.transactionSetAcknowledgement !== "E") {
      return degraded(CH.INVALID_REQUEST, "claim status: the payer rejected the 276 request");
    }
  }
  if (root.transactionSetAcknowledgement === "E") {
    return degraded(CH.INVALID_REQUEST, "claim status: the 276 request was accepted with errors");
  }

  const returnedPayerIds = [
    root.tradingPartnerServiceId,
    record(root.payer)?.payerIdentification,
  ].filter((value): value is string => typeof value === "string");
  if (returnedPayerIds.length === 0) return invalid("the answer omitted its payer identity");
  if (returnedPayerIds.some((payerId) => !expected.payerIds.includes(payerId))) {
    return mismatch("the answer names a different payer");
  }

  if (!Array.isArray(root.providers)) return invalid("the answer omitted provider identity");
  const returnedNpis = root.providers
    .map(record)
    .filter((provider): provider is Record<string, unknown> => provider !== null)
    .filter((provider) => provider.providerType === "BillingProvider")
    .map((provider) => provider.npi)
    .filter((npi): npi is string => typeof npi === "string");
  if (returnedNpis.length !== 1 || returnedNpis[0] !== expected.billingNpi) {
    return mismatch("the answer names a different or ambiguous billing provider");
  }

  if (!Array.isArray(root.claims)) return invalid("the answer omitted its claims collection");
  const claimRows = root.claims.map(record);
  if (
    claimRows.some((item) => {
      const claimStatus = record(item?.claimStatus);
      if (!item || !claimStatus) return true;
      const patientControl = claimStatus.patientAccountNumber;
      const payerClaim = claimStatus.tradingPartnerClaimNumber;
      return (
        (patientControl !== undefined && typeof patientControl !== "string") ||
        (payerClaim !== undefined && typeof payerClaim !== "string") ||
        (typeof patientControl !== "string" && typeof payerClaim !== "string")
      );
    })
  ) {
    return invalid("the answer contains incomplete claim identity information");
  }
  if (root.claims.length === 0) {
    return {
      ok: true,
      data: {
        controlNumber: expected.controlNumber,
        state: "not_found",
        latest: null,
        match: "no_match",
        categoryCode: null,
        statusCode: null,
        payerClaimNumber: null,
        transactionControlNumber:
          typeof root.controlNumber === "string" ? root.controlNumber : null,
      },
    };
  }

  const hasConflictingIdentity = claimRows.some((item) => {
    const status = record(record(item)?.claimStatus);
    if (!status) return false;
    const patientControl = status.patientAccountNumber;
    const payerClaim = status.tradingPartnerClaimNumber;
    const matchesKnownIdentifier =
      patientControl === expected.patientControlNumber ||
      (expected.payerClaimNumber !== undefined && payerClaim === expected.payerClaimNumber);
    const conflictsWithKnownIdentifier =
      (typeof patientControl === "string" && patientControl !== expected.patientControlNumber) ||
      (expected.payerClaimNumber !== undefined &&
        typeof payerClaim === "string" &&
        payerClaim !== expected.payerClaimNumber);
    return matchesKnownIdentifier && conflictsWithKnownIdentifier;
  });
  if (hasConflictingIdentity) {
    return mismatch("the answer contains conflicting patient or payer claim identifiers");
  }

  const matchingClaims = claimRows.filter((item) => {
    const status = record(record(item)?.claimStatus);
    if (!status) return false;
    const patientControl = status.patientAccountNumber;
    const payerClaim = status.tradingPartnerClaimNumber;
    const matchesKnownIdentifier =
      patientControl === expected.patientControlNumber ||
      (expected.payerClaimNumber !== undefined && payerClaim === expected.payerClaimNumber);
    const conflictsWithKnownIdentifier =
      (typeof patientControl === "string" && patientControl !== expected.patientControlNumber) ||
      (expected.payerClaimNumber !== undefined &&
        typeof payerClaim === "string" &&
        payerClaim !== expected.payerClaimNumber);
    return matchesKnownIdentifier && !conflictsWithKnownIdentifier;
  });
  if (matchingClaims.length === 0) {
    return {
      ok: true,
      data: {
        controlNumber: expected.controlNumber,
        state: "not_found",
        latest: null,
        match: "no_match",
        categoryCode: null,
        statusCode: null,
        payerClaimNumber: null,
        transactionControlNumber:
          typeof root.controlNumber === "string" ? root.controlNumber : null,
      },
    };
  }
  if (matchingClaims.length !== 1) {
    return degraded(
      CH.AMBIGUOUS_RESPONSE,
      "claim status: multiple payer claims match this claim identity",
    );
  }

  const selected = record(matchingClaims[0]);
  const claimStatus = record(selected?.claimStatus);
  const categoryCode = claimStatus?.statusCategoryCode;
  const statusCode = claimStatus?.statusCode;
  if (typeof categoryCode !== "string" || !STATUS_CODE_SHAPE.test(categoryCode)) {
    return invalid("the matched claim has no recognizable status category code");
  }
  const categoryState =
    CATEGORY_STATE[categoryCode] ??
    (categoryCode.startsWith("R") ? "request_for_additional_information" : undefined);
  if (!categoryState) {
    return invalid("the matched claim has an unrecognized status category code");
  }
  if (
    statusCode !== undefined &&
    (typeof statusCode !== "string" || !/^[A-Z0-9]{1,3}$/.test(statusCode))
  ) {
    return invalid("the matched claim has an invalid status code");
  }

  const payerClaimNumber = claimStatus?.tradingPartnerClaimNumber;
  const noMatch = categoryCode === "A4" || categoryCode === "D0";
  return {
    ok: true,
    data: {
      controlNumber: expected.controlNumber,
      state: categoryState,
      latest: null,
      match: noMatch ? "no_match" : "matched",
      categoryCode,
      statusCode: typeof statusCode === "string" ? statusCode : null,
      payerClaimNumber: typeof payerClaimNumber === "string" ? payerClaimNumber : null,
      transactionControlNumber:
        typeof root.controlNumber === "string"
          ? root.controlNumber
          : typeof selected?.controlNumber === "string"
            ? selected.controlNumber
            : null,
    },
  };
}
