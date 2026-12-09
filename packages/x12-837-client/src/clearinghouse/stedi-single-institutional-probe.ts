import { createHash } from "node:crypto";

export const STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER = {
  primaryPayerId: "12M41",
  stediPayerId: "MDCKC",
  name: "MEDICARE OREGON PART A",
} as const;

const RUN_ID_PATTERN = /^\d{9}$/;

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
  const seIndex = segments.findIndex((segment) => segment.startsWith("SE*"));
  if (seIndex < 0) throw new Error("single institutional probe fixture lacks SE");
  const transactionSegmentCount = seIndex + 1 - 2; // ST through SE inclusive.
  segments[seIndex] = segments[seIndex]!.replace(/^SE\*\d+\*/, `SE*${transactionSegmentCount}*`);
  const setControl = (tag: string, fieldIndex: number) => {
    const indexes = segments.flatMap((segment, index) =>
      segment.startsWith(`${tag}*`) ? [index] : [],
    );
    if (indexes.length !== 1)
      throw new Error(`single institutional probe fixture has invalid ${tag} count`);
    const parts = segments[indexes[0]!]!.split("*");
    parts[fieldIndex] = runId;
    segments[indexes[0]!] = parts.join("*");
  };
  setControl("GS", 6);
  setControl("ST", 2);
  setControl("SE", 2);
  setControl("GE", 2);
  setControl("IEA", 1);
  x12 = `${segments.join("~")}~`;
  return {
    x12,
    patientControlNumber,
    artifactSha256: createHash("sha256").update(x12, "utf8").digest("hex"),
  };
}
