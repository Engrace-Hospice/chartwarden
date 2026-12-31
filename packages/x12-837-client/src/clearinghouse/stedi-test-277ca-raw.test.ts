import { describe, expect, it } from "vitest";
import { parseStediTest277caRaw } from "./stedi-test-277ca-raw";

const raw = [
  "ISA*00*          *00*          *ZZ*STEDI           *ZZ*CHARTWARDEN01  *261212*0041*^*00501*000000277*1*T*:~",
  "GS*HN*STEDI*CHARTWARDEN01*20261212*0041*277*X*005010X214~",
  "ST*277*0001*005010X214~BHT*0085*08*ACK-PCN*20261212*0041*TH~",
  "HL*1**20*1~HL*2*1*21*1~STC*A1:19:AY*20261212*WQ*213.21~",
  "NM1*PR*2*MEDICARE J6*****PI*06014~NM1*85*2*EXAMPLE HOSPICE OF OREGON*****XX*1234567893~",
  "HL*3*2*19*1~HL*4*3*PT*0~TRN*2*CW261212001~STC*A1:16:PR*20261212*WQ*213.21~",
  "DTP*472*D8*20261210~SE*13*0001~GE*1*277~IEA*1*000000277~",
].join("");

const input = (rawX12 = raw) => ({
  rawX12,
  claimControlNumber: "CW261212001",
  expectedPayerId: "06014",
  expectedServiceDate: "2026-12-10",
  expectedCharge: "213.21",
  expectedProviderNpi: "1234567893",
});

describe("Stedi Test 277CA raw X12 parser", () => {
  it("correlates the actual X12 status hierarchy without creating financial evidence", () => {
    const result = parseStediTest277caRaw(input());
    expect(result.kind).toBe("valid");
    if (result.kind !== "valid") return;
    expect(result.summary).toMatchObject({
      patientControlNumber: "CW261212001",
      payerIdentifiers: ["06014"],
      providerNpis: ["1234567893"],
      receiverStatuses: [
        {
          levelCode: "21",
          categoryCode: "A1",
          statusCode: "19",
          entityCode: "AY",
          actionCode: "WQ",
          amount: "213.21",
        },
      ],
      claimStatuses: [
        {
          levelCode: "PT",
          categoryCode: "A1",
          statusCode: "16",
          entityCode: "PR",
          actionCode: "WQ",
          amount: "213.21",
        },
      ],
      rejectionStatuses: [],
      serviceDates: ["20261210"],
      testMode: true,
      financialAdjudication: false,
    });
  });

  it.each([
    ["wrong claim control", raw.replace("TRN*2*CW261212001", "TRN*2*OTHER")],
    ["wrong payer", raw.replace("PI*06014", "PI*12M41")],
    ["rejected status", raw.replace("A1:16:PR", "A8:510:PR")],
    ["wrong service date", raw.replace("D8*20261210", "D8*20261211")],
    ["wrong amount", raw.replace("WQ*213.21", "WQ*999.99")],
    ["production interchange", raw.replace("*T*:~", "*P*:~")],
  ] as const)("refuses %s", (_name, source) => {
    expect(parseStediTest277caRaw(input(source)).kind).not.toBe("valid");
  });
});
