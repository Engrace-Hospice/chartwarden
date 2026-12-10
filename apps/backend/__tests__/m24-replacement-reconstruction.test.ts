import { describe, expect, it } from "vitest";
import { planRbReplacementLines } from "../src/modules/24-billing-medicaid/replacement-reconstruction";

const ORG = "a1000000-0000-4000-8000-000000000001";
const PROVIDER = "a1000000-0000-4000-8000-000000000002";
const ORIGINAL = "a1000000-0000-4000-8000-000000000003";
const DAY_1 = "a1000000-0000-4000-8000-000000000011";
const DAY_2 = "a1000000-0000-4000-8000-000000000012";
const LINE_1 = "a1000000-0000-4000-8000-000000000021";

function sourceDay(
  overrides: Partial<{
    id: string;
    serviceDate: string;
    status: "pending" | "billable" | "billed" | "excluded" | "voided";
    locOfDay: string;
    locPeriodIdSnapshot: string;
    perDiemCentsSnapshot: number;
    locationId: string | null;
    medicaidClaimLineId: string | null;
    version: number;
  }> = {},
) {
  return {
    id: DAY_1,
    serviceDate: "2026-05-01",
    status: "billed" as const,
    locOfDay: "RHC",
    locPeriodIdSnapshot: "a1000000-0000-4000-8000-000000000031",
    perDiemCentsSnapshot: 12_500,
    locationId: null,
    medicaidClaimLineId: LINE_1,
    version: 2,
    ...overrides,
  };
}

function storedLine(overrides: Record<string, unknown> = {}) {
  return {
    id: LINE_1,
    lineNumber: 1,
    serviceDate: "2026-05-01",
    revenueCode: "0658",
    qCode: "Q5003",
    levelOfCare: "NF_RB",
    units: 1,
    rateAtAssemblyCents: 10_000,
    chargesCents: 10_000,
    isRb: true,
    rbDayId: DAY_1,
    locPeriodId: "a1000000-0000-4000-8000-000000000031",
    locationId: null,
    medicaidClaimId: ORIGINAL,
    providerEntityId: PROVIDER,
    organizationId: ORG,
    ...overrides,
  };
}

describe("planRbReplacementLines", () => {
  it("reconstructs amounts from the authoritative day snapshot while retaining original ownership", () => {
    const plan = planRbReplacementLines({
      predecessorId: ORIGINAL,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      storedLines: [storedLine()],
      dayRows: [sourceDay()],
      expectedEligibleDates: ["2026-05-01"],
    });

    expect(plan.ownershipConsistent).toBe(true);
    expect(plan.daySetUnchanged).toBe(true);
    expect(plan.proposedLines).toEqual([
      {
        lineNumber: 1,
        serviceDate: "2026-05-01",
        revenueCode: "0658",
        qCode: "Q5003",
        levelOfCare: "NF_RB",
        units: 1,
        rateAtAssemblyCents: 12_500,
        chargesCents: 12_500,
        isRb: true,
        rbDayId: DAY_1,
        locPeriodId: "a1000000-0000-4000-8000-000000000031",
        locationId: null,
      },
    ]);
    expect(plan.changedLines).toEqual([{ rbDayId: DAY_1, fields: ["rate", "charges"] }]);
    expect(sourceDay().medicaidClaimLineId).toBe(LINE_1);
  });

  it("reports added and removed service dates without treating them as reserved", () => {
    const added = sourceDay({
      id: DAY_2,
      serviceDate: "2026-05-02",
      status: "billable",
      medicaidClaimLineId: null,
      perDiemCentsSnapshot: 13_000,
    });
    const plan = planRbReplacementLines({
      predecessorId: ORIGINAL,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      storedLines: [storedLine()],
      dayRows: [sourceDay(), added],
      expectedEligibleDates: ["2026-05-02"],
    });

    expect(plan.retainedDays).toEqual([]);
    expect(plan.removedDays).toEqual(["2026-05-01"]);
    expect(plan.addedDays).toEqual(["2026-05-02"]);
    expect(plan.daySetUnchanged).toBe(false);
    expect(plan.proposedLines.map((line) => line.rbDayId)).toEqual([DAY_2]);
    expect(added.medicaidClaimLineId).toBeNull();
  });

  it("keeps an expected day unresolved when its historical per-diem snapshot is unavailable", () => {
    const plan = planRbReplacementLines({
      predecessorId: ORIGINAL,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      storedLines: [storedLine()],
      dayRows: [sourceDay({ perDiemCentsSnapshot: 0 })],
      expectedEligibleDates: ["2026-05-01"],
    });

    expect(plan.proposedLines).toEqual([]);
    expect(plan.unresolvedDates).toEqual(["2026-05-01"]);
    expect(plan.daySetUnchanged).toBe(true);
  });

  it("fails ownership consistency for a foreign, dangling, or multiply referenced footprint", () => {
    const foreignOwner = planRbReplacementLines({
      predecessorId: ORIGINAL,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      storedLines: [storedLine()],
      dayRows: [sourceDay({ medicaidClaimLineId: "a1000000-0000-4000-8000-000000000099" })],
      expectedEligibleDates: ["2026-05-01"],
    });
    const dangling = planRbReplacementLines({
      predecessorId: ORIGINAL,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      storedLines: [storedLine({ rbDayId: DAY_2 })],
      dayRows: [sourceDay()],
      expectedEligibleDates: ["2026-05-01"],
    });
    const duplicate = planRbReplacementLines({
      predecessorId: ORIGINAL,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      storedLines: [storedLine(), storedLine({ id: "a1000000-0000-4000-8000-000000000022" })],
      dayRows: [sourceDay()],
      expectedEligibleDates: ["2026-05-01"],
    });

    expect(foreignOwner.ownershipConsistent).toBe(false);
    expect(dangling.ownershipConsistent).toBe(false);
    expect(duplicate.ownershipConsistent).toBe(false);
  });
});
