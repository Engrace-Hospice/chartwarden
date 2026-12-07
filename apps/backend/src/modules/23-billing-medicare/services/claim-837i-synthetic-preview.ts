import { type ClaimDocument837iDetail, gap } from "@chartwarden/billing";

export interface Synthetic837iExpectedParties {
  readonly accountNumber: string;
  readonly submitterId: string;
  readonly receiverId: string;
  readonly providerNpi: string;
  readonly providerTin: string;
  readonly payerId: string;
}

export interface Synthetic837iPreviewInspection {
  readonly lineCount: number;
  readonly billedCents: number;
  readonly transactionControlNumber: string;
  readonly interchangeControlNumber: string;
}

export type Synthetic837iPreviewInspectionResult =
  | { readonly ok: true; readonly inspection: Synthetic837iPreviewInspection }
  | {
      readonly ok: false;
      readonly gaps: readonly { readonly field: string; readonly reason: string }[];
    };

/**
 * Structural cross-check for the explicitly non-transmitting local test preview. This does not qualify the payer
 * route: it proves that the built transaction carries the configured synthetic parties and the actual persisted
 * claim document's identity, dates, diagnoses, service lines and billed charges.
 */
export function inspectSynthetic837iPreview(
  x12: string,
  document: ClaimDocument837iDetail,
  expected: Synthetic837iExpectedParties,
): Synthetic837iPreviewInspectionResult {
  const segments = x12
    .split("~")
    .filter(Boolean)
    .map((segment) => segment.split("*"));
  const errors: { field: string; reason: string }[] = [];
  const fail = (field: string) => errors.push(gap(field, "inconsistent"));
  const one = (tag: string): string[][] => segments.filter((segment) => segment[0] === tag);
  const isa = segments[0];
  const gs = one("GS")[0];
  const st = one("ST")[0];
  const se = one("SE")[0];
  const ge = one("GE")[0];
  const iea = one("IEA")[0];
  const bht = one("BHT")[0];
  const clm = one("CLM")[0];
  const hi = one("HI").flatMap((segment) => segment.slice(1));
  const sv2 = one("SV2");

  if (!isa || isa[0] !== "ISA" || isa[1] !== "00" || isa[3] !== "00" || isa[15] !== "T") {
    fail("envelope.usageAndSecurity");
  }
  if (
    !isa ||
    isa[5] !== "ZZ" ||
    isa[6]?.trim() !== expected.accountNumber ||
    isa[7] !== "ZZ" ||
    isa[8]?.trim() !== expected.receiverId ||
    isa[11] !== "^" ||
    isa[12] !== "00501" ||
    isa[14] !== "1" ||
    isa[16] !== ":"
  ) {
    fail("envelope.identitiesAndVersion");
  }
  if (
    !gs ||
    gs[1] !== "HC" ||
    gs[2] !== expected.accountNumber ||
    gs[3] !== expected.receiverId ||
    gs[8] !== "005010X223A2"
  ) {
    fail("group.envelope");
  }
  if (!st || st[1] !== "837" || st[3] !== "005010X223A2") fail("transaction.envelope");
  if (
    one("ISA").length !== 1 ||
    one("IEA").length !== 1 ||
    one("GS").length !== 1 ||
    one("GE").length !== 1 ||
    one("ST").length !== 1 ||
    one("SE").length !== 1
  ) {
    fail("transaction.count");
  }
  if (!se || !st || se[2] !== st[2]) fail("transaction.controlNumber");
  if (!ge || ge[1] !== "1" || !gs || ge[2] !== gs[6]) fail("group.controlNumber");
  if (!iea || iea[1] !== "1" || !isa || iea[2] !== isa[13]) fail("interchange.controlNumber");

  const seIndex = segments.findIndex((segment) => segment[0] === "SE");
  const stIndex = segments.findIndex((segment) => segment[0] === "ST");
  if (stIndex < 0 || seIndex < stIndex || !se || Number(se[1]) !== seIndex - stIndex + 1) {
    fail("transaction.segmentCount");
  }

  const submitter = one("NM1").find((segment) => segment[1] === "41");
  const receiver = one("NM1").find((segment) => segment[1] === "40");
  const provider = one("NM1").find((segment) => segment[1] === "85");
  const payer = one("NM1").find((segment) => segment[1] === "PR");
  const tin = one("REF").find((segment) => segment[1] === "EI");
  if (!submitter || submitter[8] !== "46" || submitter[9] !== expected.submitterId) {
    fail("submitter.identity");
  }
  if (!receiver || receiver[8] !== "46" || receiver[9] !== expected.receiverId) {
    fail("receiver.identity");
  }
  if (!provider || provider[8] !== "XX" || provider[9] !== expected.providerNpi) {
    fail("billingProvider.identity");
  }
  if (!tin || tin[2] !== expected.providerTin) fail("billingProvider.taxId");
  if (!payer || payer[8] !== "PI" || payer[9] !== expected.payerId) fail("payer.identity");

  if (!bht || bht[1] !== "0019" || bht[2] !== "00" || bht[3] !== document.claimControlNumber) {
    fail("claim.transactionIdentity");
  }
  if (!clm || clm[1] !== document.claimControlNumber || clm[5] !== `81:A:${document.frequency}`) {
    fail("claim.identity");
  }
  const expectedTotal = document.lines.reduce((sum, line) => sum + line.chargeCents, 0);
  if (
    document.lines.length === 0 ||
    expectedTotal <= 0 ||
    expectedTotal !== document.totalChargeCents
  ) {
    fail("claim.billedTotal");
  }
  if (!clm || clm[2] !== dollars(expectedTotal)) fail("claim.billedTotal");

  const serviceDates = one("DTP").filter((segment) => segment[1] === "434");
  if (
    serviceDates.length !== 1 ||
    serviceDates[0]?.[2] !== "RD8" ||
    serviceDates[0]?.[3] !== `${x12Date(document.serviceFrom)}-${x12Date(document.serviceTo)}`
  ) {
    fail("claim.serviceDates");
  }
  const admissionDates = one("DTP").filter((segment) => segment[1] === "435");
  if (
    admissionDates.length !== 1 ||
    !["D8", "DT"].includes(admissionDates[0]?.[2] ?? "") ||
    !admissionDates[0]?.[3]?.startsWith(x12Date(document.admissionDate))
  ) {
    fail("claim.admissionDate");
  }

  const expectedDiagnoses = document.diagnoses.map(
    (diagnosis) => `${diagnosis.qualifier}:${diagnosis.icd10Code.replaceAll(".", "")}`,
  );
  const actualDiagnoses = hi.filter((item) => item.startsWith("ABK:") || item.startsWith("ABF:"));
  if (
    expectedDiagnoses.filter((item) => item.startsWith("ABK:")).length !== 1 ||
    actualDiagnoses.length !== expectedDiagnoses.length ||
    actualDiagnoses.some((item, index) => item !== expectedDiagnoses[index])
  ) {
    fail("claim.diagnosisSequence");
  }

  const serviceLines = one("LX");
  if (sv2.length !== document.lines.length || serviceLines.length !== document.lines.length) {
    fail("claim.lineCount");
  }
  for (const [index, line] of document.lines.entries()) {
    const serviceLine = serviceLines[index];
    const segment = sv2[index];
    if (!serviceLine || serviceLine[1] !== String(index + 1)) {
      fail(`claim.lines[${index + 1}].identifier`);
    }
    if (
      !segment ||
      segment[1] !== line.revenueCode ||
      segment[2] !==
        (line.hcpcs
          ? `HC:${line.hcpcs}${line.modifiers.length ? `:${line.modifiers.join(":")}` : ""}`
          : "") ||
      segment[3] !== dollars(line.chargeCents) ||
      segment[5] !== String(line.units)
    ) {
      fail(`claim.lines[${index + 1}]`);
    }
    const lineDate = one("DTP").filter((candidate) => candidate[1] === "472")[index];
    const expectedDate = `${x12Date(line.serviceDateFrom)}${
      line.serviceDateTo === line.serviceDateFrom ? "" : `-${x12Date(line.serviceDateTo)}`
    }`;
    if (
      !lineDate ||
      lineDate[2] !== (line.serviceDateTo === line.serviceDateFrom ? "D8" : "RD8") ||
      lineDate[3] !== expectedDate
    ) {
      fail(`claim.lines[${index + 1}].serviceDate`);
    }
  }

  return errors.length > 0
    ? { ok: false, gaps: errors }
    : {
        ok: true,
        inspection: {
          lineCount: sv2.length,
          billedCents: expectedTotal,
          transactionControlNumber: st?.[2] ?? "",
          interchangeControlNumber: isa?.[13] ?? "",
        },
      };
}

function dollars(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function x12Date(value: string): string {
  return value.replaceAll("-", "");
}
