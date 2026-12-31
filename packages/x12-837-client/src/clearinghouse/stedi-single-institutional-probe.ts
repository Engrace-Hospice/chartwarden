import { createHash } from "node:crypto";
import { tokenizeInterchange } from "../eligibility/x12-envelope";
import { extractX12SubmissionEvidence } from "./submission-evidence";

export const STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER = {
  primaryPayerId: "06014",
  stediPayerId: "GXSZD",
  name: "Medicare J6 Home Health and Hospice",
} as const;

/** Completed synthetic service date selected for the replacement Test-mode probe. */
export const STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE = "2026-12-10" as const;

const RUN_ID_PATTERN = /^\d{9}$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export type StediSingleProbeDateIssue =
  | "INVALID_X12"
  | "MISSING_OR_DUPLICATE_DATE_SEGMENT"
  | "INVALID_CREATION_DATE_OR_TIME"
  | "CREATION_DATE_MISMATCH"
  | "INVALID_STATEMENT_PERIOD"
  | "STATEMENT_PERIOD_AFTER_TRANSACTION"
  | "INVALID_ADMISSION_DATE"
  | "ADMISSION_DATE_AFTER_TRANSACTION"
  | "ADMISSION_DATE_AFTER_STATEMENT"
  | "INVALID_SERVICE_DATE"
  | "SERVICE_DATE_OUTSIDE_STATEMENT"
  | "SERVICE_DATE_AFTER_TRANSACTION"
  | "INVALID_BIRTH_DATE"
  | "UNREVIEWED_DATE_FIELD";

export interface StediSingleProbeDateValidation {
  readonly valid: boolean;
  readonly issues: readonly StediSingleProbeDateIssue[];
  readonly transactionDate: string | null;
  readonly statementFromDate: string | null;
  readonly statementThroughDate: string | null;
  readonly serviceDates: readonly string[];
}

export interface StediSingleProbeDispatchExpectation {
  readonly x12: string;
  readonly approvedSha256: string | undefined;
  readonly expectedSha256: string;
  readonly expectedByteLength: number;
  readonly expectedControlNumber: string;
  readonly expectedPatientControlNumber: string;
  readonly expectedPayerId: string;
  readonly expectedServiceDate: string;
}

export type StediSingleProbeDispatchIssue =
  | "ARTIFACT_DIGEST_MISMATCH"
  | "ARTIFACT_SIZE_MISMATCH"
  | "INDEPENDENT_X12_REJECTED"
  | "IDENTITY_OR_CONTROL_MISMATCH"
  | "NOT_TEST_USAGE"
  | "DATE_VALIDATION_FAILED";

function validX12Date(value: string | undefined): value is string {
  if (!value || !/^\d{8}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Apply the date relationships documented for this one synthetic 837I probe.
 * This is intentionally not a generic DTP-qualifier policy engine.
 */
export function validateStediSingleInstitutionalProbeDates(
  x12: string,
): StediSingleProbeDateValidation {
  const issues = new Set<StediSingleProbeDateIssue>();
  let segments: readonly (readonly string[])[];
  try {
    segments = tokenizeInterchange(x12).segments;
  } catch {
    return {
      valid: false,
      issues: ["INVALID_X12"],
      transactionDate: null,
      statementFromDate: null,
      statementThroughDate: null,
      serviceDates: [],
    };
  }
  const one = (tag: string): readonly string[] | undefined => {
    const found = segments.filter((segment) => segment[0] === tag);
    if (found.length !== 1) {
      issues.add("MISSING_OR_DUPLICATE_DATE_SEGMENT");
      return undefined;
    }
    return found[0];
  };
  const oneDtp = (qualifier: string): readonly string[] | undefined => {
    const found = segments.filter((segment) => segment[0] === "DTP" && segment[1] === qualifier);
    if (found.length !== 1) {
      issues.add("MISSING_OR_DUPLICATE_DATE_SEGMENT");
      return undefined;
    }
    return found[0];
  };
  const isa = one("ISA");
  const gs = one("GS");
  const bht = one("BHT");
  const statement = oneDtp("434");
  const admission = oneDtp("435");
  const serviceSegments = segments.filter(
    (segment) => segment[0] === "DTP" && segment[1] === "472",
  );
  if (serviceSegments.length === 0) issues.add("MISSING_OR_DUPLICATE_DATE_SEGMENT");

  const isaDate = isa?.[9];
  const isaTime = isa?.[10];
  const gsDate = gs?.[4];
  const gsTime = gs?.[5];
  const bhtDate = bht?.[4];
  const bhtTime = bht?.[5];
  const validGsDate = validX12Date(gsDate) ? gsDate : null;
  const validBhtDate = validX12Date(bhtDate) ? bhtDate : null;
  const creationFieldsValid =
    validGsDate !== null &&
    validBhtDate !== null &&
    typeof isaDate === "string" &&
    /^\d{6}$/.test(isaDate) &&
    typeof isaTime === "string" &&
    /^(?:[01]\d|2[0-3])[0-5]\d$/.test(isaTime) &&
    typeof gsTime === "string" &&
    /^(?:[01]\d|2[0-3])[0-5]\d$/.test(gsTime) &&
    typeof bhtTime === "string" &&
    /^(?:[01]\d|2[0-3])[0-5]\d$/.test(bhtTime);
  if (!creationFieldsValid) issues.add("INVALID_CREATION_DATE_OR_TIME");
  if (
    creationFieldsValid &&
    (isaDate !== validGsDate.slice(2) ||
      validGsDate !== validBhtDate ||
      isaTime !== gsTime ||
      gsTime !== bhtTime)
  ) {
    issues.add("CREATION_DATE_MISMATCH");
  }
  const transactionDate = validGsDate;

  const statementRange = statement?.[2] === "RD8" ? statement[3]?.split("-") : [];
  const statementFromDate = statementRange?.[0] ?? null;
  const statementThroughDate = statementRange?.[1] ?? null;
  if (
    !statement ||
    statementRange?.length !== 2 ||
    !validX12Date(statementFromDate ?? undefined) ||
    !validX12Date(statementThroughDate ?? undefined) ||
    (statementFromDate !== null &&
      statementThroughDate !== null &&
      statementFromDate > statementThroughDate)
  ) {
    issues.add("INVALID_STATEMENT_PERIOD");
  }
  if (
    transactionDate &&
    statementThroughDate &&
    validX12Date(statementThroughDate) &&
    statementThroughDate > transactionDate
  ) {
    issues.add("STATEMENT_PERIOD_AFTER_TRANSACTION");
  }

  const admissionDate = admission?.[2] === "D8" ? admission[3] : undefined;
  if (!validX12Date(admissionDate)) issues.add("INVALID_ADMISSION_DATE");
  else {
    if (transactionDate && admissionDate > transactionDate)
      issues.add("ADMISSION_DATE_AFTER_TRANSACTION");
    if (
      statementThroughDate &&
      validX12Date(statementThroughDate) &&
      admissionDate > statementThroughDate
    ) {
      issues.add("ADMISSION_DATE_AFTER_STATEMENT");
    }
  }

  const serviceDates: string[] = [];
  for (const segment of serviceSegments) {
    const dates =
      segment[2] === "D8"
        ? [segment[3]]
        : segment[2] === "RD8"
          ? (segment[3]?.split("-") ?? [])
          : [];
    if (dates.length < 1 || dates.length > 2 || dates.some((date) => !validX12Date(date))) {
      issues.add("INVALID_SERVICE_DATE");
      continue;
    }
    const [from, through = from] = dates as [string, string?];
    if (from > through) {
      issues.add("INVALID_SERVICE_DATE");
      continue;
    }
    serviceDates.push(from, ...(through === from ? [] : [through]));
    if (
      statementFromDate &&
      statementThroughDate &&
      (from < statementFromDate || through > statementThroughDate)
    ) {
      issues.add("SERVICE_DATE_OUTSIDE_STATEMENT");
    }
    if (transactionDate && through > transactionDate) issues.add("SERVICE_DATE_AFTER_TRANSACTION");
  }

  for (const segment of segments.filter((row) => row[0] === "DTP")) {
    if (
      !["434", "435", "472"].includes(segment[1] ?? "") &&
      ["D8", "RD8"].includes(segment[2] ?? "")
    ) {
      issues.add("UNREVIEWED_DATE_FIELD");
    }
  }

  const birthSegments = segments.filter((segment) => segment[0] === "DMG");
  for (const segment of birthSegments) {
    if (segment[1] === "D8" && !validX12Date(segment[2])) issues.add("INVALID_BIRTH_DATE");
  }

  return {
    valid: issues.size === 0,
    issues: [...issues],
    transactionDate,
    statementFromDate: validX12Date(statementFromDate ?? undefined) ? statementFromDate : null,
    statementThroughDate: validX12Date(statementThroughDate ?? undefined)
      ? statementThroughDate
      : null,
    serviceDates,
  };
}

/** Exact offline pre-dispatch gate shared by the dedicated runner and its regression tests. */
export function verifyStediSingleInstitutionalProbeForDispatch(
  expectation: StediSingleProbeDispatchExpectation,
): { readonly valid: boolean; readonly issues: readonly StediSingleProbeDispatchIssue[] } {
  const issues = new Set<StediSingleProbeDispatchIssue>();
  const digest = createHash("sha256").update(expectation.x12, "utf8").digest("hex");
  if (
    digest !== expectation.expectedSha256 ||
    !matchesApprovedStediSingleInstitutionalProbeDigest(
      expectation.x12,
      expectation.approvedSha256,
    ) ||
    expectation.approvedSha256 !== expectation.expectedSha256
  ) {
    issues.add("ARTIFACT_DIGEST_MISMATCH");
  }
  if (Buffer.byteLength(expectation.x12, "utf8") !== expectation.expectedByteLength)
    issues.add("ARTIFACT_SIZE_MISMATCH");

  let structural: ReturnType<typeof extractX12SubmissionEvidence> | null = null;
  let segments: readonly (readonly string[])[] = [];
  try {
    structural = extractX12SubmissionEvidence(expectation.x12, expectation.expectedControlNumber);
    segments = tokenizeInterchange(expectation.x12).segments;
  } catch {
    issues.add("INDEPENDENT_X12_REJECTED");
  }
  if (structural) {
    const isa = segments.filter((segment) => segment[0] === "ISA");
    const gs = segments.filter((segment) => segment[0] === "GS");
    const st = segments.filter((segment) => segment[0] === "ST");
    const se = segments.filter((segment) => segment[0] === "SE");
    const ge = segments.filter((segment) => segment[0] === "GE");
    const iea = segments.filter((segment) => segment[0] === "IEA");
    const claim = structural.claims[0];
    if (
      structural.transactionSet !== "837I" ||
      structural.claims.length !== 1 ||
      claim?.pcn !== expectation.expectedPatientControlNumber ||
      claim?.payerId !== expectation.expectedPayerId ||
      claim?.serviceFrom !== expectation.expectedServiceDate ||
      claim?.serviceTo !== expectation.expectedServiceDate ||
      isa.length !== 1 ||
      gs.length !== 1 ||
      st.length !== 1 ||
      se.length !== 1 ||
      ge.length !== 1 ||
      iea.length !== 1 ||
      isa[0]?.[13] !== expectation.expectedControlNumber ||
      gs[0]?.[6] !== expectation.expectedControlNumber ||
      st[0]?.[2] !== expectation.expectedControlNumber ||
      se[0]?.[2] !== expectation.expectedControlNumber ||
      ge[0]?.[1] !== "1" ||
      ge[0]?.[2] !== expectation.expectedControlNumber ||
      iea[0]?.[1] !== "1" ||
      iea[0]?.[2] !== expectation.expectedControlNumber ||
      segments.filter((segment) => segment[0] === "BHT").length !== 1 ||
      segments.find((segment) => segment[0] === "BHT")?.[3] !==
        expectation.expectedPatientControlNumber ||
      !st[0] ||
      !se[0] ||
      Number(se[0][1]) !== segments.indexOf(se[0]) - segments.indexOf(st[0]) + 1
    ) {
      issues.add("IDENTITY_OR_CONTROL_MISMATCH");
    }
    if (isa[0]?.[15] !== "T") issues.add("NOT_TEST_USAGE");
  }
  if (!validateStediSingleInstitutionalProbeDates(expectation.x12).valid)
    issues.add("DATE_VALIDATION_FAILED");

  return { valid: issues.size === 0, issues: [...issues] };
}

/** A deterministic, synthetic one-claim artifact for the narrowly scoped Stedi vendor probe. */
export function buildStediSingleInstitutionalProbe(
  fixture: string,
  runId: string,
  createdAt: Date,
): {
  readonly x12: string;
  readonly patientControlNumber: string;
  readonly artifactSha256: string;
  readonly transactionCreatedAt: string;
} {
  if (!RUN_ID_PATTERN.test(runId)) throw new Error("single institutional probe run id is invalid");
  if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime()))
    throw new Error("single institutional probe creation time is invalid");
  const serviceDateParts = STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE.match(ISO_DATE_PATTERN);
  if (!serviceDateParts) throw new Error("single institutional probe service date is invalid");
  const serviceDate = `${serviceDateParts[1]}${serviceDateParts[2]}${serviceDateParts[3]}`;
  const transactionDate = `${createdAt.getUTCFullYear()}${String(createdAt.getUTCMonth() + 1).padStart(2, "0")}${String(createdAt.getUTCDate()).padStart(2, "0")}`;
  const transactionTime = `${String(createdAt.getUTCHours()).padStart(2, "0")}${String(createdAt.getUTCMinutes()).padStart(2, "0")}`;
  if (serviceDate > transactionDate)
    throw new Error("single institutional probe service date is later than its creation date");
  const patientControlNumber = `CW${runId}`;
  let x12 = fixture.trim().replace(/\r?\n/g, "");

  const segments = x12
    .split("~")
    .filter(Boolean)
    .map((segment) => segment.split("*"));
  const indexesFor = (tag: string) =>
    segments.flatMap((segment, index) => (segment[0] === tag ? [index] : []));
  const singleIndex = (tag: string) => {
    const indexes = indexesFor(tag);
    if (indexes.length !== 1)
      throw new Error(`single institutional probe fixture has invalid ${tag} count`);
    return indexes[0]!;
  };
  const setField = (tag: string, fieldIndex: number, value: string) => {
    segments[singleIndex(tag)]![fieldIndex] = value;
  };
  const isa = segments[singleIndex("ISA")]!;
  if (isa[15] !== "T")
    throw new Error("single institutional probe fixture lacks a Test ISA envelope");
  isa[9] = transactionDate.slice(2);
  isa[10] = transactionTime;
  isa[13] = runId;
  setField("GS", 4, transactionDate);
  setField("GS", 5, transactionTime);
  setField("BHT", 4, transactionDate);
  setField("BHT", 5, transactionTime);
  const bht = segments[singleIndex("BHT")]!;
  const clm = x12.match(/CLM\*([^*~]+)/);
  if (!bht || !clm)
    throw new Error("single institutional probe fixture lacks BHT or CLM correlation");
  bht[3] = patientControlNumber;
  const clmIndex = segments.findIndex((segment) => segment[0] === "CLM");
  if (clmIndex < 0 || indexesFor("CLM").length !== 1)
    throw new Error("single institutional probe fixture has invalid CLM count");
  segments[clmIndex]![1] = patientControlNumber;

  const payer = /NM1\*PR\*2\*[^*~]+\*{5}PI\*[^*~]+/;
  const payerIndex = segments.findIndex((segment) => segment[0] === "NM1" && segment[1] === "PR");
  if (!payer.test(x12) || payerIndex < 0)
    throw new Error("single institutional probe fixture lacks payer identity");
  segments[payerIndex]![3] = STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.name;
  segments[payerIndex]![9] = STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId;

  const setDate = (qualifier: "434" | "472", value: string) => {
    const indexes = segments.flatMap((segment, index) =>
      segment[0] === "DTP" && segment[1] === qualifier ? [index] : [],
    );
    if (indexes.length !== 1)
      throw new Error(`single institutional probe fixture has invalid DTP ${qualifier} count`);
    if (qualifier === "434") segments[indexes[0]!]![3] = `${value}-${value}`;
    else segments[indexes[0]!]![3] = value;
  };
  // Keep the fixture's admission date (DTP*435) as historical context. The statement
  // period and service-line date remain the selected completed service date.
  setDate("434", serviceDate);
  setDate("472", serviceDate);
  const stIndex = singleIndex("ST");
  const seIndex = singleIndex("SE");
  if (stIndex >= seIndex)
    throw new Error("single institutional probe fixture has invalid ST/SE order");
  const transactionSegmentCount = seIndex - stIndex + 1; // ST through SE inclusive.
  const se = segments[seIndex]!;
  se[1] = String(transactionSegmentCount);

  const groupCount = indexesFor("GS").length;
  const transactionSetCount = indexesFor("ST").length;
  if (groupCount !== 1 || transactionSetCount !== 1)
    throw new Error(
      "single institutional probe fixture must contain one functional group and transaction set",
    );

  setField("GS", 6, runId);
  setField("ST", 2, runId);
  setField("SE", 2, runId);
  setField("GE", 1, String(transactionSetCount));
  setField("GE", 2, runId);
  setField("IEA", 1, String(groupCount));
  setField("IEA", 2, runId);
  x12 = `${segments.map((segment) => segment.join("*")).join("~")}~`;
  const dateValidation = validateStediSingleInstitutionalProbeDates(x12);
  if (!dateValidation.valid)
    throw new Error(
      `single institutional probe dates are inconsistent: ${dateValidation.issues.join(",")}`,
    );
  return {
    x12,
    patientControlNumber,
    artifactSha256: createHash("sha256").update(x12, "utf8").digest("hex"),
    transactionCreatedAt: createdAt.toISOString(),
  };
}

/** Verify the caller-approved digest against the exact private artifact bytes before transport. */
export function matchesApprovedStediSingleInstitutionalProbeDigest(
  x12: string,
  approvedSha256: string | undefined,
): boolean {
  if (!approvedSha256 || !/^[0-9a-f]{64}$/.test(approvedSha256)) return false;
  return createHash("sha256").update(x12, "utf8").digest("hex") === approvedSha256;
}
