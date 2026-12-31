import { describe, expect, it } from "vitest";
import { inspectStedi277Envelope } from "../qualification/stedi-f2b-r1-envelope";

const complete277 = [
  "ISA*00*          *00*          *ZZ*STEDI           *ZZ*CHARTWARDEN01  *261212*0041*^*00501*000000277*1*T*:~",
  "GS*HN*STEDI*CHARTWARDEN01*20261212*0041*277*X*005010X214~",
  "ST*277*0001*005010X214~BHT*0085*08*ACK-PCN*20261212*0041*TH~",
  "HL*1**20*1~HL*2*1*21*1~STC*A1:19:AY*20261212*WQ*213.21~",
  "NM1*PR*2*MEDICARE J6*****PI*06014~NM1*85*2*EXAMPLE HOSPICE OF OREGON*****XX*1234567893~",
  "HL*3*2*19*1~HL*4*3*PT*0~TRN*2*CW261212001~STC*A1:16:PR*20261212*WQ*213.21~",
  "DTP*472*D8*20261210~SE*13*0001~GE*1*277~IEA*1*000000277~",
].join("");

describe("F2B-R1 standalone X12 envelope check", () => {
  it("checks all envelope pairs, control identifiers, and declared segment counts", () => {
    expect(inspectStedi277Envelope(complete277)).toEqual({
      kind: "complete_interchange",
      segmentCounts: { ISA: 1, IEA: 1, GS: 1, GE: 1, ST: 1, SE: 1 },
      controlIdentifiersMatch: {
        interchange: true,
        functionalGroup: true,
        transactionSet: true,
      },
      declaredCountsMatch: {
        interchangeGroups: true,
        groupTransactions: true,
        transactionSegments: true,
      },
      transactionSegmentCount: 13,
    });
  });

  it.each([
    ["a missing interchange trailer", complete277.replace("IEA*1*000000277~", "")],
    [
      "a mismatched interchange control",
      complete277.replace("IEA*1*000000277~", "IEA*1*000000999~"),
    ],
    ["a mismatched group control", complete277.replace("GE*1*277~", "GE*1*999~")],
    ["a mismatched transaction control", complete277.replace("SE*13*0001~", "SE*13*9999~")],
    ["a wrong transaction segment count", complete277.replace("SE*13*0001~", "SE*12*0001~")],
  ] as const)("marks %s as incomplete or inconsistent", (_name, rawX12) => {
    expect(inspectStedi277Envelope(rawX12).kind).toBe("incomplete_or_inconsistent");
  });

  it("distinguishes an unparsable document", () => {
    expect(inspectStedi277Envelope("not X12").kind).toBe("unparseable");
  });
});
