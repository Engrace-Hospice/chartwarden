import { createHash } from "node:crypto";

export const STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER = {
  primaryPayerId: "06014",
  stediPayerId: "GXSZD",
  name: "Medicare J6 Home Health and Hospice",
} as const;

/** Completed synthetic service date selected for the replacement Test-mode probe. */
export const STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE = "2026-12-10" as const;

const RUN_ID_PATTERN = /^\d{9}$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A deterministic, synthetic one-claim artifact for the narrowly scoped Stedi vendor probe. */
export function buildStediSingleInstitutionalProbe(
  fixture: string,
  runId: string,
): {
  readonly x12: string;
  readonly patientControlNumber: string;
  readonly artifactSha256: string;
} {
  if (!RUN_ID_PATTERN.test(runId)) throw new Error("single institutional probe run id is invalid");
  const serviceDateParts = STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE.match(ISO_DATE_PATTERN);
  if (!serviceDateParts) throw new Error("single institutional probe service date is invalid");
  const serviceDate = `${serviceDateParts[1]}${serviceDateParts[2]}${serviceDateParts[3]}`;
  const patientControlNumber = `CW${runId}`;
  let x12 = fixture.trim().replace(/\r?\n/g, "");

  const isa13 = x12.match(/ISA\*[^~]*\*([^*]+)\*1\*T\*:/);
  if (!isa13) throw new Error("single institutional probe fixture lacks a Test ISA envelope");
  x12 = x12.replace(isa13[1]!, runId);

  const bht = x12.match(/BHT\*[^*]*\*[^*]*\*([^*~]+)/);
  const clm = x12.match(/CLM\*([^*~]+)/);
  if (!bht || !clm)
    throw new Error("single institutional probe fixture lacks BHT or CLM correlation");
  x12 = x12
    .replace(bht[1]!, patientControlNumber)
    .replace(`CLM*${clm[1]}`, `CLM*${patientControlNumber}`);

  const payer = /NM1\*PR\*2\*[^*~]+\*{5}PI\*[^*~]+/;
  if (!payer.test(x12)) throw new Error("single institutional probe fixture lacks payer identity");
  x12 = x12.replace(
    payer,
    `NM1*PR*2*${STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.name}*****PI*${STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId}`,
  );

  const segments = x12.split("~").filter(Boolean);
  const indexesFor = (tag: string) =>
    segments.flatMap((segment, index) => (segment.startsWith(`${tag}*`) ? [index] : []));
  const singleIndex = (tag: string) => {
    const indexes = indexesFor(tag);
    if (indexes.length !== 1)
      throw new Error(`single institutional probe fixture has invalid ${tag} count`);
    return indexes[0]!;
  };
  const setDate = (qualifier: "434" | "472", value: string) => {
    const indexes = indexesFor(`DTP*${qualifier}`);
    if (indexes.length !== 1)
      throw new Error(`single institutional probe fixture has invalid DTP ${qualifier} count`);
    const parts = segments[indexes[0]!]!.split("*");
    if (qualifier === "434") parts[3] = `${value}-${value}`;
    else parts[3] = value;
    segments[indexes[0]!] = parts.join("*");
  };
  // Keep the fixture's admission date (DTP*435) as historical context while moving both
  // the statement period and line service date to the explicitly selected completed date.
  setDate("434", serviceDate);
  setDate("472", serviceDate);
  const stIndex = singleIndex("ST");
  const seIndex = singleIndex("SE");
  if (stIndex >= seIndex)
    throw new Error("single institutional probe fixture has invalid ST/SE order");
  const transactionSegmentCount = seIndex - stIndex + 1; // ST through SE inclusive.
  const se = segments[seIndex]!.split("*");
  se[1] = String(transactionSegmentCount);
  segments[seIndex] = se.join("*");

  const groupCount = indexesFor("GS").length;
  const transactionSetCount = indexesFor("ST").length;
  if (groupCount !== 1 || transactionSetCount !== 1)
    throw new Error(
      "single institutional probe fixture must contain one functional group and transaction set",
    );

  const setField = (tag: string, fieldIndex: number, value: string) => {
    const index = singleIndex(tag);
    const fields = segments[index]!.split("*");
    fields[fieldIndex] = value;
    segments[index] = fields.join("*");
  };
  setField("GS", 6, runId);
  setField("ST", 2, runId);
  setField("SE", 2, runId);
  setField("GE", 1, String(transactionSetCount));
  setField("GE", 2, runId);
  setField("IEA", 1, String(groupCount));
  setField("IEA", 2, runId);
  x12 = `${segments.join("~")}~`;
  return {
    x12,
    patientControlNumber,
    artifactSha256: createHash("sha256").update(x12, "utf8").digest("hex"),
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
