/**
 * FY2027 CR 14495 — claim assembly emits one separately dated G0679 line (revenue code 0657) per TELEHEALTH
 * recertification face-to-face whose encounter date falls in the claim span, for dates of service on/after
 * 2027-01-01 only. Pure test of `buildG0679LineInputs` (the helper `assemble()` appends after the per-diem
 * lines). Units / charge are the UNCONFIRMED constants from `@chartwarden/billing`.
 */
import {
  type FaceToFaceSnapshot,
  G0679_UNITS_PER_ENCOUNTER,
  G0679_UNIT_CHARGE_CENTS,
} from "@chartwarden/billing";
import { describe, expect, it } from "vitest";
import { buildG0679LineInputs } from "../src/modules/23-billing-medicare/services/claim-assembly";
import {
  type M6ClaimRangeReader,
  buildClaimF2fHold,
} from "../src/modules/23-billing-medicare/services/claim-assembly-seam-adapters";
import { carryF2fSources } from "../src/modules/23-billing-medicare/services/f2f-line-sources";

type ClaimRange = Awaited<ReturnType<M6ClaimRangeReader["forRange"]>>;

const LOC = [
  {
    levelOfCarePeriodId: "loc-1",
    levelOfCare: "routine_home_care" as const,
    from: "2026-11-01",
    to: "2027-03-31",
  },
];

/** A period snapshot with the one telehealth record its pick implies. */
const f2f = (overrides: Partial<FaceToFaceSnapshot>): FaceToFaceSnapshot => {
  const pick = {
    electionPeriodSequence: 3,
    attested: true,
    encounterDate: "2027-01-20",
    modality: "telehealth" as const,
    ...overrides,
  };
  return {
    ...pick,
    telehealthSources:
      overrides.telehealthSources ??
      (pick.modality === "telehealth" && pick.encounterDate
        ? [
            {
              faceToFaceId: `f2f-${pick.encounterDate}`,
              encounterDate: pick.encounterDate,
              status: pick.attested ? "attested" : "completed",
              supersededByInPerson: false,
            },
          ]
        : []),
  };
};

const build = (
  faceToFace: readonly FaceToFaceSnapshot[],
  serviceFrom = "2027-01-01",
  serviceTo = "2027-01-31",
) =>
  buildG0679LineInputs({
    orgId: "org-1",
    faceToFace,
    serviceFrom,
    serviceTo,
    resolvedLoc: LOC,
    qCode: "Q5001",
    icdPointerPositions: [1],
    firstLineNumber: 2,
  });

describe("buildG0679LineInputs (CR 14495)", () => {
  it("emits a dated G0679 / 0657 line for a telehealth encounter in a 2027 span", () => {
    const lines = build([f2f({})]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      lineNumber: 2,
      revenueCode: "0657",
      hcpcsCode: "G0679",
      serviceDateFrom: "2027-01-20",
      serviceDateTo: "2027-01-20",
      unitCount: G0679_UNITS_PER_ENCOUNTER,
      unitRateCents: G0679_UNIT_CHARGE_CENTS,
      lineChargeCents: G0679_UNITS_PER_ENCOUNTER * G0679_UNIT_CHARGE_CENTS,
      levelOfCare: "routine_home_care",
      levelOfCarePeriodId: "loc-1",
      qCode: "Q5001",
    });
  });

  it("emits nothing for an in-person or unrecorded-modality encounter", () => {
    expect(build([f2f({ modality: "in_person" }), f2f({ modality: null })])).toEqual([]);
  });

  it("emits nothing for a telehealth encounter dated before 2027-01-01", () => {
    expect(build([f2f({ encounterDate: "2026-12-15" })], "2026-12-01", "2026-12-31")).toEqual([]);
  });

  it("emits nothing for a telehealth encounter outside the claim span", () => {
    expect(build([f2f({ encounterDate: "2027-02-10" })])).toEqual([]);
  });

  it("numbers multiple lines consecutively after the per-diem lines", () => {
    const lines = build([
      f2f({ encounterDate: "2027-01-25", electionPeriodSequence: 4 }),
      f2f({ encounterDate: "2027-01-05" }),
    ]);
    expect(lines.map((l) => [l.lineNumber, l.serviceDateFrom])).toEqual([
      [2, "2027-01-05"],
      [3, "2027-01-25"],
    ]);
  });

  it("emits one line per attested record, each naming its source, and none for an unattested one", () => {
    const source = (faceToFaceId: string, status: "attested" | "completed") => ({
      faceToFaceId,
      encounterDate: "2027-01-20",
      status,
      supersededByInPerson: false,
    });
    const lines = build([
      f2f({ telehealthSources: [source("b", "attested"), source("unattested", "completed")] }),
      f2f({ electionPeriodSequence: 4, telehealthSources: [source("a", "attested")] }),
    ]);
    expect(lines.map((l) => [l.lineNumber, l.sourceFaceToFaceId])).toEqual([
      [2, "a"],
      [3, "b"],
    ]);
  });

  it("an edit or replacement keeps each G0679 line's source, and only theirs", () => {
    const line = (serviceDateFrom: string, hcpcsCode: string, revenueCode = "0657") => ({
      hcpcsCode,
      revenueCode,
      serviceDateFrom,
    });
    const stored = [
      { ...line("2027-01-20", "G0679"), sourceFaceToFaceId: "a" },
      { ...line("2027-01-20", "G0679"), sourceFaceToFaceId: "b" },
    ];
    expect(
      carryF2fSources(
        [
          line("2027-01-20", "Q5001", "0651"),
          line("2027-01-20", "G0679"),
          line("2027-01-20", "G0679"),
          line("2027-01-21", "G0679"),
        ],
        stored,
      ),
    ).toEqual([null, "a", "b", null]);
  });

  it("the submit / send hold reads M6 as it stands now", async () => {
    const claim = {
      patientId: "patient-1",
      admissionId: "admission-1",
      serviceFrom: "2027-01-01",
      serviceTo: "2027-01-31",
      tob: "813" as const,
    };
    const held = (faceToFace: readonly FaceToFaceSnapshot[] | null, hcpcsCode: string | null) =>
      buildClaimF2fHold({
        forRange: async (_org, _patient, range) => {
          // The claim's own stay.
          expect(range).toMatchObject({ admissionId: "admission-1" });
          return faceToFace === null ? null : ({ faceToFace } as unknown as ClaimRange);
        },
      })("org-1", claim, [
        {
          hcpcsCode,
          revenueCode: "0657",
          serviceDateFrom: "2027-01-20",
          sourceFaceToFaceId: null,
        },
      ]);
    await expect(held([], null)).resolves.toBe(false);
    // Attested after the claim was validated: no line reports it yet.
    await expect(held([f2f({})], null)).resolves.toBe(true);
    // No admission facts at all: a G0679 line cannot be backed.
    await expect(held(null, "G0679")).resolves.toBe(true);
  });

  it("refuses when no level-of-care period covers the encounter date", () => {
    expect(() =>
      buildG0679LineInputs({
        orgId: "org-1",
        faceToFace: [f2f({})],
        serviceFrom: "2027-01-01",
        serviceTo: "2027-01-31",
        resolvedLoc: [],
        qCode: "Q5001",
        icdPointerPositions: [],
        firstLineNumber: 1,
      }),
    ).toThrow(/no level-of-care period/);
  });
});
