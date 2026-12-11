import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tokenizeInterchange } from "../eligibility/x12-envelope";
import {
  STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER,
  STEDI_SINGLE_INSTITUTIONAL_PROBE_SERVICE_DATE,
  buildStediSingleInstitutionalProbe,
  matchesApprovedStediSingleInstitutionalProbeDigest,
  validateStediSingleInstitutionalProbeDates,
  verifyStediSingleInstitutionalProbeForDispatch,
} from "./stedi-single-institutional-probe";
import { extractX12SubmissionEvidence } from "./submission-evidence";

describe("single institutional Stedi probe artifact", () => {
  const createdAt = new Date("2026-12-11T22:56:00.000Z");
  const probeFixture = () =>
    readFileSync(join(__dirname, "__fixtures__", "stedi-single-institutional-probe.x12"), "utf8");

  it("builds a unique, completed-date Test 837I for the confirmed Oregon hospice payer route", () => {
    expect(STEDI_SINGLE_INSTITUTIONAL_PROBE_PAYER).toEqual({
      primaryPayerId: "06014",
      stediPayerId: "GXSZD",
      name: "Medicare J6 Home Health and Hospice",
    });
    const artifact = buildStediSingleInstitutionalProbe(probeFixture(), "123456789", createdAt);
    const segments = tokenizeInterchange(artifact.x12).segments;
    const one = (tag: string) => segments.filter((segment) => segment[0] === tag);
    expect(one("ISA")).toHaveLength(1);
    expect(one("ISA")[0]?.[9]).toBe("261211");
    expect(one("ISA")[0]?.[10]).toBe("2256");
    expect(one("ISA")[0]?.[13]).toBe("123456789");
    expect(one("ISA")[0]?.[15]).toBe("T");
    expect(one("GS")[0]?.[6]).toBe("123456789");
    expect(one("GS")[0]?.[4]).toBe("20261211");
    expect(one("GS")[0]?.[5]).toBe("2256");
    expect(one("GS")[0]?.[8]).toBe("005010X223A2");
    expect(one("ST")[0]?.[2]).toBe("123456789");
    expect(one("ST")[0]?.[3]).toBe("005010X223A2");
    expect(one("BHT")[0]?.[3]).toBe(artifact.patientControlNumber);
    expect(one("BHT")[0]?.[4]).toBe("20261211");
    expect(one("BHT")[0]?.[5]).toBe("2256");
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
    expect(artifact.transactionCreatedAt).toBe(createdAt.toISOString());
    expect(validateStediSingleInstitutionalProbeDates(artifact.x12)).toMatchObject({
      valid: true,
      transactionDate: "20261211",
      statementFromDate: "20261210",
      statementThroughDate: "20261210",
      serviceDates: ["20261210"],
      issues: [],
    });
    expect(
      matchesApprovedStediSingleInstitutionalProbeDigest(artifact.x12, artifact.artifactSha256),
    ).toBe(true);
    expect(matchesApprovedStediSingleInstitutionalProbeDigest(artifact.x12, "f".repeat(64))).toBe(
      false,
    );
    expect(
      matchesApprovedStediSingleInstitutionalProbeDigest(
        artifact.x12,
        "6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af",
      ),
    ).toBe(false);
    expect(matchesApprovedStediSingleInstitutionalProbeDigest(artifact.x12, undefined)).toBe(false);
    expect(
      verifyStediSingleInstitutionalProbeForDispatch({
        x12: artifact.x12,
        approvedSha256: artifact.artifactSha256,
        expectedSha256: artifact.artifactSha256,
        expectedByteLength: Buffer.byteLength(artifact.x12, "utf8"),
        expectedControlNumber: "123456789",
        expectedPatientControlNumber: "CW123456789",
        expectedPayerId: "06014",
        expectedServiceDate: "20261210",
      }),
    ).toMatchObject({ valid: true, issues: [] });
  });

  it("refuses a non-numeric or wrong-length interchange control seed", () => {
    const fixture =
      "ISA*00*          *00*          *ZZ*CHARTWARDEN01  *ZZ*STEDITEST      *261208*1200*^*00501*000000901*1*T*:~";
    expect(() => buildStediSingleInstitutionalProbe(fixture, "not-a-run-id", createdAt)).toThrow(
      "single institutional probe run id is invalid",
    );
  });

  it("reproduces and refuses 2026-12-10 service dates with a 2026-12-08 transaction date", () => {
    const valid = buildStediSingleInstitutionalProbe(probeFixture(), "123456789", createdAt).x12;
    const stale = valid
      .replace(
        "ISA*00*          *00*          *ZZ*CHARTWARDEN01  *ZZ*STEDITEST      *261211*2256",
        "ISA*00*          *00*          *ZZ*CHARTWARDEN01  *ZZ*STEDITEST      *261208*1200",
      )
      .replace(
        "GS*HC*CHARTWARDEN01*STEDITEST*20261211*2256",
        "GS*HC*CHARTWARDEN01*STEDITEST*20261208*1200",
      )
      .replace("BHT*0019*00*CW123456789*20261211*2256", "BHT*0019*00*CW123456789*20261208*1200");
    expect(extractX12SubmissionEvidence(stale, "123456789").claims[0]?.serviceFrom).toBe(
      "20261210",
    );
    expect(validateStediSingleInstitutionalProbeDates(stale)).toMatchObject({
      valid: false,
      transactionDate: "20261208",
      issues: expect.arrayContaining([
        "STATEMENT_PERIOD_AFTER_TRANSACTION",
        "SERVICE_DATE_AFTER_TRANSACTION",
      ]),
    });
    const staleDigest = createHash("sha256").update(stale, "utf8").digest("hex");
    const dispatch = verifyStediSingleInstitutionalProbeForDispatch({
      x12: stale,
      approvedSha256: staleDigest,
      expectedSha256: staleDigest,
      expectedByteLength: Buffer.byteLength(stale, "utf8"),
      expectedControlNumber: "123456789",
      expectedPatientControlNumber: "CW123456789",
      expectedPayerId: "06014",
      expectedServiceDate: "20261210",
    });
    expect(dispatch.valid).toBe(false);
    expect(dispatch.issues).toContain("DATE_VALIDATION_FAILED");
  });

  it("accepts prior and same-day service dates, while refusing a service date after creation", () => {
    const prior = buildStediSingleInstitutionalProbe(
      probeFixture(),
      "123456789",
      new Date("2026-12-11T00:01:00.000Z"),
    );
    const sameDay = buildStediSingleInstitutionalProbe(
      probeFixture(),
      "123456789",
      new Date("2026-12-10T00:01:00.000Z"),
    );
    expect(validateStediSingleInstitutionalProbeDates(prior.x12).valid).toBe(true);
    expect(validateStediSingleInstitutionalProbeDates(sameDay.x12)).toMatchObject({
      valid: true,
      transactionDate: "20261210",
    });
    expect(() =>
      buildStediSingleInstitutionalProbe(
        probeFixture(),
        "123456789",
        new Date("2026-12-09T23:59:00.000Z"),
      ),
    ).toThrow("single institutional probe service date is later than its creation date");
  });

  it("refuses reversed statement periods, service dates outside the period, and invalid birth dates", () => {
    const x12 = buildStediSingleInstitutionalProbe(probeFixture(), "123456789", createdAt).x12;
    const reversed = x12.replace("DTP*434*RD8*20261210-20261210", "DTP*434*RD8*20261211-20261210");
    const outside = x12.replace("DTP*472*D8*20261210", "DTP*472*D8*20261209");
    const admissionAfterStatement = x12.replace("DTP*435*D8*20261208", "DTP*435*D8*20261211");
    const invalidBirth = x12.replace("DMG*D8*19400315*F", "DMG*D8*19400230*F");
    expect(validateStediSingleInstitutionalProbeDates(reversed).issues).toContain(
      "INVALID_STATEMENT_PERIOD",
    );
    expect(validateStediSingleInstitutionalProbeDates(outside).issues).toContain(
      "SERVICE_DATE_OUTSIDE_STATEMENT",
    );
    expect(validateStediSingleInstitutionalProbeDates(admissionAfterStatement).issues).toContain(
      "ADMISSION_DATE_AFTER_STATEMENT",
    );
    expect(validateStediSingleInstitutionalProbeDates(invalidBirth).issues).toContain(
      "INVALID_BIRTH_DATE",
    );
  });

  it("detects ISA/GS/BHT creation-field drift that structural parsing alone accepts", () => {
    const x12 = buildStediSingleInstitutionalProbe(probeFixture(), "123456789", createdAt).x12;
    const mismatched = x12.replace(
      "BHT*0019*00*CW123456789*20261211*2256",
      "BHT*0019*00*CW123456789*20261210*2256",
    );
    expect(() => extractX12SubmissionEvidence(mismatched, "123456789")).not.toThrow();
    expect(validateStediSingleInstitutionalProbeDates(mismatched).issues).toContain(
      "CREATION_DATE_MISMATCH",
    );
  });
});
