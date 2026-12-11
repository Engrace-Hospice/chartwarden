import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tokenizeInterchange } from "../eligibility/x12-envelope";
import {
  STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER,
  STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE,
  buildStediSingleInstitutionalProbe,
  matchesApprovedStediSingleInstitutionalProbeDigest,
} from "./stedi-single-institutional-probe";
import { extractX12SubmissionEvidence } from "./submission-evidence";

describe("single institutional Stedi probe artifact", () => {
  it("builds a unique, completed-date Test 837I for the confirmed Oregon hospice payer route", () => {
    expect(STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER).toEqual({
      primaryPayerId: "06014",
      stediPayerId: "GXSZD",
      name: "Medicare J6 Home Health and Hospice",
    });
    const fixture = readFileSync(
      join(__dirname, "__fixtures__", "stedi-single-institutional-probe.x12"),
      "utf8",
    );
    const artifact = buildStediSingleInstitutionalProbe(fixture, "123456789");
    const segments = tokenizeInterchange(artifact.x12).segments;
    const one = (tag: string) => segments.filter((segment) => segment[0] === tag);
    expect(one("ISA")).toHaveLength(1);
    expect(one("ISA")[0]?.[13]).toBe("123456789");
    expect(one("ISA")[0]?.[15]).toBe("T");
    expect(one("GS")[0]?.[6]).toBe("123456789");
    expect(one("GS")[0]?.[8]).toBe("005010X223A2");
    expect(one("ST")[0]?.[2]).toBe("123456789");
    expect(one("ST")[0]?.[3]).toBe("005010X223A2");
    expect(one("BHT")[0]?.[3]).toBe(artifact.patientControlNumber);
    expect(one("CLM")).toHaveLength(1);
    expect(one("CLM")[0]?.[1]).toBe(artifact.patientControlNumber);
    expect(one("CLM")[0]?.[2]).toBe("213.21");
    expect(one("NM1").find((segment) => segment[1] === "PR")?.[9]).toBe(
      STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER.primaryPayerId,
    );
    const serviceDate = STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE.replaceAll("-", "");
    expect(one("DTP").find((segment) => segment[1] === "434")?.[3]).toBe(
      `${serviceDate}-${serviceDate}`,
    );
    expect(one("DTP").find((segment) => segment[1] === "435")?.[3]).toBe("20261208");
    expect(one("DTP").find((segment) => segment[1] === "472")?.[3]).toBe(serviceDate);
    expect(one("SV2")).toHaveLength(1);
    expect(one("SV2")[0]?.[1]).toBe("0651");
    expect(one("SV2")[0]?.[3]).toBe("213.21");
    expect(one("SE")[0]?.[1]).toBe(
      String(segments.findIndex((segment) => segment[0] === "SE") - 1),
    );
    expect(one("SE")[0]?.[2]).toBe("123456789");
    expect(one("GE")[0]?.[1]).toBe("1");
    expect(one("GE")[0]?.[2]).toBe("123456789");
    expect(one("GE")[0]?.[2]).toBe(one("GS")[0]?.[6]);
    expect(one("ST")[0]?.[2]).toBe(one("SE")[0]?.[2]);
    expect(one("IEA")[0]?.[1]).toBe("1");
    expect(one("IEA")[0]?.[2]).toBe(one("ISA")[0]?.[13]);
    expect(one("IEA")[0]?.[2]).toBe("123456789");
    const evidence = extractX12SubmissionEvidence(artifact.x12, "123456789");
    expect(evidence.transactionSet).toBe("837I");
    expect(evidence.claims).toHaveLength(1);
    expect(evidence.claims[0]?.pcn).toBe(artifact.patientControlNumber);
    expect(artifact.artifactSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(
      matchesApprovedStediSingleInstitutionalProbeDigest(artifact.x12, artifact.artifactSha256),
    ).toBe(true);
    expect(matchesApprovedStediSingleInstitutionalProbeDigest(artifact.x12, "f".repeat(64))).toBe(
      false,
    );
    expect(matchesApprovedStediSingleInstitutionalProbeDigest(artifact.x12, undefined)).toBe(false);
  });

  it("refuses a non-numeric or wrong-length interchange control seed", () => {
    const fixture =
      "ISA*00*          *00*          *ZZ*CHARTWARDEN01  *ZZ*STEDITEST      *261208*1200*^*00501*000000901*1*T*:~";
    expect(() => buildStediSingleInstitutionalProbe(fixture, "not-a-run-id")).toThrow(
      "single institutional probe run id is invalid",
    );
  });
});
