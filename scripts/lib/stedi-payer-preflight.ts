/** Narrow, non-persistent evidence parser for the Stedi Retrieve Payer preflight. */

export const STEDI_PAYER_PREFLIGHT_ENDPOINT = "https://payers.us.stedi.com/2024-04-01/payer/GXSZD";
export const STEDI_PAYER_PREFLIGHT_EXPECTED = Object.freeze({
  stediId: "GXSZD",
  primaryPayerId: "06014",
});

const TRANSACTION_SUPPORT_VALUES = ["SUPPORTED", "NOT_SUPPORTED", "ENROLLMENT_REQUIRED"] as const;
const ALL_TRANSACTION_SUPPORT_KEYS = [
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
const PROGRAMS = [
  "AUTOMOBILE_MEDICAL",
  "COMMERCIAL",
  "DISABILITY",
  "LIABILITY_MEDICAL",
  "MEDICAID",
  "MEDICARE",
  "MEDICARE_ADVANTAGE",
  "TITLE_V",
  "TRICARE",
  "VETERANS_AFFAIRS",
  "WORKERS_COMPENSATION",
] as const;
const COVERAGE_TYPES = ["medical", "dental", "vision"] as const;
const OPERATING_STATES = new Set([
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
  "DC",
  "PR",
  "VI",
  "GU",
  "AS",
  "MP",
  "FM",
  "NATIONAL",
]);
const REQUESTED_EFFECTIVE_DATE = ["SUPPORTED", "NOT_SUPPORTED"] as const;
const ENROLLMENT_TIMEFRAMES = ["INSTANT", "HOURS", "DAYS", "WEEKS", "OVER_4_WEEKS"] as const;
const ENROLLMENT_TYPES = ["ONE_CLICK", "MULTI_STEP"] as const;
const AGGREGATION_PREFERENCES = ["NPI", "TIN"] as const;

type TransactionSupportValue = (typeof TRANSACTION_SUPPORT_VALUES)[number];
type Program = (typeof PROGRAMS)[number];
type CoverageType = (typeof COVERAGE_TYPES)[number];
type RequestedEffectiveDate = (typeof REQUESTED_EFFECTIVE_DATE)[number];
type EnrollmentTimeframe = (typeof ENROLLMENT_TIMEFRAMES)[number];
type EnrollmentType = (typeof ENROLLMENT_TYPES)[number];
type AggregationPreference = (typeof AGGREGATION_PREFERENCES)[number];
type EnrollmentProcessMetadata = {
  readonly requestedEffectiveDate?: RequestedEffectiveDate;
  readonly supportedAggregationPreferences?: readonly AggregationPreference[];
  readonly timeframe?: EnrollmentTimeframe;
  readonly type?: EnrollmentType;
};
type TransactionEnrollmentProcesses = {
  readonly institutionalClaim?: Omit<EnrollmentProcessMetadata, "supportedAggregationPreferences">;
  readonly claimPayment?: EnrollmentProcessMetadata;
};

export type StediPayerPreflightMetadata = {
  readonly stediId: string;
  readonly primaryPayerId: string;
  readonly displayName: string;
  readonly aliases: readonly string[];
  readonly names: readonly string[];
  readonly programs: readonly Program[];
  readonly transactionSupport: {
    readonly institutionalClaimSubmission: TransactionSupportValue;
    readonly claimPayment: TransactionSupportValue;
    readonly claimStatus: TransactionSupportValue;
  };
  readonly operatingStates?: readonly string[];
  readonly coverageTypes?: readonly CoverageType[];
  readonly enrollment?: {
    readonly ptanRequired?: boolean;
    readonly transactionEnrollmentProcesses?: TransactionEnrollmentProcesses;
  };
};

export type StediPayerPreflightErrorCode =
  | "PAYER_RESPONSE_MALFORMED"
  | "PAYER_REQUIRED_FIELD_MISSING"
  | "PAYER_IDENTITY_MISMATCH";

export class StediPayerPreflightError extends Error {
  constructor(
    readonly code: StediPayerPreflightErrorCode,
    path: string,
  ) {
    super(`${code}: ${path}`);
    this.name = "StediPayerPreflightError";
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredRecord(value: unknown, path: string): JsonRecord {
  if (!isRecord(value)) throw new StediPayerPreflightError("PAYER_RESPONSE_MALFORMED", path);
  return value;
}

function requiredString(record: JsonRecord, key: string, path: string): string {
  if (!(key in record)) throw new StediPayerPreflightError("PAYER_REQUIRED_FIELD_MISSING", path);
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new StediPayerPreflightError("PAYER_RESPONSE_MALFORMED", path);
  }
  return value;
}

function requiredStringArray(record: JsonRecord, key: string, path: string): readonly string[] {
  if (!(key in record)) throw new StediPayerPreflightError("PAYER_REQUIRED_FIELD_MISSING", path);
  const value = record[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new StediPayerPreflightError("PAYER_RESPONSE_MALFORMED", path);
  }
  return [...value] as string[];
}

function optionalStringArray(
  record: JsonRecord,
  key: string,
  path: string,
  allowed?: ReadonlySet<string>,
): readonly string[] | undefined {
  if (!(key in record)) return undefined;
  const value = record[key];
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || (allowed !== undefined && !allowed.has(item)))
  ) {
    throw new StediPayerPreflightError("PAYER_RESPONSE_MALFORMED", path);
  }
  return [...value] as string[];
}

function requiredEnum<T extends string>(
  record: JsonRecord,
  key: string,
  path: string,
  allowed: readonly T[],
): T {
  if (!(key in record)) throw new StediPayerPreflightError("PAYER_REQUIRED_FIELD_MISSING", path);
  const value = record[key];
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new StediPayerPreflightError("PAYER_RESPONSE_MALFORMED", path);
  }
  return value as T;
}

function optionalEnum<T extends string>(
  record: JsonRecord,
  key: string,
  path: string,
  allowed: readonly T[],
): T | undefined {
  if (!(key in record)) return undefined;
  const value = record[key];
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new StediPayerPreflightError("PAYER_RESPONSE_MALFORMED", path);
  }
  return value as T;
}

function sanitizeEnrollmentProcess(
  value: unknown,
  path: string,
  includeAggregationPreferences: false,
): Omit<EnrollmentProcessMetadata, "supportedAggregationPreferences">;
function sanitizeEnrollmentProcess(
  value: unknown,
  path: string,
  includeAggregationPreferences: true,
): EnrollmentProcessMetadata;
function sanitizeEnrollmentProcess(
  value: unknown,
  path: string,
  includeAggregationPreferences: boolean,
): EnrollmentProcessMetadata {
  const process = requiredRecord(value, path);
  const requestedEffectiveDate = optionalEnum(
    process,
    "requestedEffectiveDate",
    `${path}.requestedEffectiveDate`,
    REQUESTED_EFFECTIVE_DATE,
  );
  const timeframe = optionalEnum(process, "timeframe", `${path}.timeframe`, ENROLLMENT_TIMEFRAMES);
  const type = optionalEnum(process, "type", `${path}.type`, ENROLLMENT_TYPES);
  let supportedAggregationPreferences: readonly AggregationPreference[] | undefined;
  if (includeAggregationPreferences && "supportedAggregationPreferences" in process) {
    const raw = process.supportedAggregationPreferences;
    if (
      !Array.isArray(raw) ||
      raw.some(
        (item) =>
          typeof item !== "string" ||
          !AGGREGATION_PREFERENCES.includes(item as AggregationPreference),
      )
    ) {
      throw new StediPayerPreflightError(
        "PAYER_RESPONSE_MALFORMED",
        `${path}.supportedAggregationPreferences`,
      );
    }
    supportedAggregationPreferences = [...raw] as AggregationPreference[];
  } else if (!includeAggregationPreferences && "supportedAggregationPreferences" in process) {
    throw new StediPayerPreflightError(
      "PAYER_RESPONSE_MALFORMED",
      `${path}.supportedAggregationPreferences`,
    );
  }

  return {
    ...(requestedEffectiveDate === undefined ? {} : { requestedEffectiveDate }),
    ...(supportedAggregationPreferences === undefined ? {} : { supportedAggregationPreferences }),
    ...(timeframe === undefined ? {} : { timeframe }),
    ...(type === undefined ? {} : { type }),
  };
}

function sanitizeEnrollment(value: unknown): StediPayerPreflightMetadata["enrollment"] | undefined {
  if (value === undefined) return undefined;
  const enrollment = requiredRecord(value, "payer.enrollment");
  let ptanRequired: boolean | undefined;
  if ("ptanRequired" in enrollment) {
    if (typeof enrollment.ptanRequired !== "boolean") {
      throw new StediPayerPreflightError(
        "PAYER_RESPONSE_MALFORMED",
        "payer.enrollment.ptanRequired",
      );
    }
    ptanRequired = enrollment.ptanRequired;
  }

  let transactionEnrollmentProcesses: TransactionEnrollmentProcesses | undefined;
  if ("transactionEnrollmentProcesses" in enrollment) {
    const processes = requiredRecord(
      enrollment.transactionEnrollmentProcesses,
      "payer.enrollment.transactionEnrollmentProcesses",
    );
    const institutionalClaim =
      "institutionalClaim" in processes
        ? sanitizeEnrollmentProcess(
            processes.institutionalClaim,
            "payer.enrollment.transactionEnrollmentProcesses.institutionalClaim",
            false,
          )
        : undefined;
    const claimPayment =
      "claimPayment" in processes
        ? sanitizeEnrollmentProcess(
            processes.claimPayment,
            "payer.enrollment.transactionEnrollmentProcesses.claimPayment",
            true,
          )
        : undefined;
    transactionEnrollmentProcesses = {
      ...(institutionalClaim === undefined ? {} : { institutionalClaim }),
      ...(claimPayment === undefined ? {} : { claimPayment }),
    };
  }

  return {
    ...(ptanRequired === undefined ? {} : { ptanRequired }),
    ...(transactionEnrollmentProcesses === undefined ? {} : { transactionEnrollmentProcesses }),
  };
}

/**
 * Validate the documented Retrieve Payer envelope, require the expected Oregon hospice identity,
 * and return only the narrow evidence allowlist. Unknown response fields are discarded.
 */
export function sanitizeStediPayerResponse(
  raw: unknown,
  expected: Readonly<{ stediId: string; primaryPayerId: string }> = STEDI_PAYER_PREFLIGHT_EXPECTED,
): StediPayerPreflightMetadata {
  const envelope = requiredRecord(raw, "response");
  const payer = requiredRecord(envelope.payer, "payer");

  const stediId = requiredString(payer, "stediId", "payer.stediId");
  const primaryPayerId = requiredString(payer, "primaryPayerId", "payer.primaryPayerId");
  if (stediId !== expected.stediId || primaryPayerId !== expected.primaryPayerId) {
    throw new StediPayerPreflightError("PAYER_IDENTITY_MISMATCH", "payer.stediId/primaryPayerId");
  }

  const displayName = requiredString(payer, "displayName", "payer.displayName");
  const aliases = requiredStringArray(payer, "aliases", "payer.aliases");
  const names = requiredStringArray(payer, "names", "payer.names");
  const rawPrograms = requiredStringArray(payer, "programs", "payer.programs");
  if (rawPrograms.some((program) => !PROGRAMS.includes(program as Program))) {
    throw new StediPayerPreflightError("PAYER_RESPONSE_MALFORMED", "payer.programs");
  }

  const support = requiredRecord(payer.transactionSupport, "payer.transactionSupport");
  // Validate the complete required OpenAPI support map, but expose only the three scoped fields.
  for (const key of ALL_TRANSACTION_SUPPORT_KEYS) {
    requiredEnum(support, key, `payer.transactionSupport.${key}`, TRANSACTION_SUPPORT_VALUES);
  }

  const operatingStates = optionalStringArray(
    payer,
    "operatingStates",
    "payer.operatingStates",
    OPERATING_STATES,
  );
  const coverageTypes = optionalStringArray(
    payer,
    "coverageTypes",
    "payer.coverageTypes",
    new Set(COVERAGE_TYPES),
  );
  const enrollment = sanitizeEnrollment(payer.enrollment);

  return {
    stediId,
    primaryPayerId,
    displayName,
    aliases,
    names,
    programs: rawPrograms as Program[],
    transactionSupport: {
      institutionalClaimSubmission: support.institutionalClaimSubmission as TransactionSupportValue,
      claimPayment: support.claimPayment as TransactionSupportValue,
      claimStatus: support.claimStatus as TransactionSupportValue,
    },
    ...(operatingStates === undefined ? {} : { operatingStates }),
    ...(coverageTypes === undefined ? {} : { coverageTypes: coverageTypes as CoverageType[] }),
    ...(enrollment === undefined ? {} : { enrollment }),
  };
}

export interface PayerLookupResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type PayerLookupFetch = (
  input: string,
  init: Readonly<RequestInit>,
) => Promise<PayerLookupResponse>;

export type StediPayerLookupEvidence = {
  readonly destination: typeof STEDI_PAYER_PREFLIGHT_ENDPOINT;
  readonly method: "GET";
  readonly requestCount: 1;
  readonly retries: 0;
  readonly redirectPolicy: "error";
  readonly retrievedAt: string;
  readonly status: number;
  readonly payer: StediPayerPreflightMetadata;
};

/** Makes exactly one fixed-destination GET and sanitizes the body before returning evidence. */
export async function fetchStediPayerPreflightEvidence(input: {
  readonly apiKey: string;
  readonly fetchImpl?: PayerLookupFetch;
  readonly now?: () => Date;
}): Promise<StediPayerLookupEvidence> {
  if (!input.apiKey.trim()) throw new Error("STEDI_TEST_API_KEY is required");
  const fetchImpl = input.fetchImpl ?? (fetch as PayerLookupFetch);
  const response = await fetchImpl(STEDI_PAYER_PREFLIGHT_ENDPOINT, {
    method: "GET",
    headers: {
      Authorization: input.apiKey,
      Accept: "application/json",
    },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`PAYER_LOOKUP_HTTP_${response.status}`);
  const raw = await response.json();
  const payer = sanitizeStediPayerResponse(raw);
  return {
    destination: STEDI_PAYER_PREFLIGHT_ENDPOINT,
    method: "GET",
    requestCount: 1,
    retries: 0,
    redirectPolicy: "error",
    retrievedAt: (input.now?.() ?? new Date()).toISOString(),
    status: response.status,
    payer,
  };
}
