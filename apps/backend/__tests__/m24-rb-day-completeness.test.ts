import { describe, expect, it } from "vitest";
import { evaluateRbDayCompleteness } from "../src/modules/24-billing-medicaid/routes/write-service-drizzle";

const ORG = "11111111-1111-4111-8111-111111111111";
const PATIENT = "22222222-2222-4222-8222-222222222222";
const PROVIDER = "33333333-3333-4333-8333-333333333333";
const ARRANGEMENT = "44444444-4444-4444-8444-444444444444";
const LOCATION = "55555555-5555-4555-8555-555555555555";
const RHC_PERIOD = "66666666-6666-4666-8666-666666666666";
const IRC_PERIOD = "77777777-7777-4777-8777-777777777777";
const DAY_MS = 86_400_000;

const arrangement = {
  id: ARRANGEMENT,
  organizationId: ORG,
  patientId: PATIENT,
  providerEntityId: PROVIDER,
  locationId: LOCATION,
  nfFacilityMdmId: "88888888-8888-4888-8888-888888888888",
  nfFacilityNameSnapshot: "Synthetic Nursing Facility",
  effectiveFrom: new Date("2026-05-01T00:00:00.000Z"),
  effectiveTo: null,
  contractDocumentId: "99999999-9999-4999-8999-999999999999",
  contractStartedAt: new Date("2026-05-01T00:00:00.000Z"),
  contractTerminatedAt: null,
  state: "ACTIVE" as const,
  nfPerDiemRoutineCents: 20_000,
  nfPerDiemRespCents: 25_000,
  nfPerDiemGipCents: 80_000,
};

const admission = {
  admissionAt: new Date("2026-05-01T00:00:00.000Z"),
  status: "active" as const,
  stayEndFacts: {
    dischargeDate: null,
    dischargeReason: null,
    deceasedDate: null,
    pendingDischargeDates: [],
    transferOut: null,
    revocationDate: null,
  },
};

const rhc = {
  id: RHC_PERIOD,
  levelOfCare: "routine_home_care" as const,
  effectiveAt: new Date("2026-05-01T00:00:00.000Z"),
  endedAt: null,
  facilityId: null,
  ipuBedAssignmentId: null,
};

function dayRow(
  date: string,
  input: {
    status?: "billable" | "excluded" | "pending" | "voided" | "billed";
    organizationId?: string;
    providerEntityId?: string;
    rbArrangementId?: string;
    locOfDay?: "RHC" | "CHC" | "IRC" | "GIP";
    locPeriodIdSnapshot?: string;
    perDiemCentsSnapshot?: number;
    exclusionReason?: string | null;
    medicaidClaimLineId?: string | null;
  } = {},
) {
  return {
    id: `day-${date}`,
    organizationId: input.organizationId ?? ORG,
    patientId: PATIENT,
    providerEntityId: input.providerEntityId ?? PROVIDER,
    locationId: LOCATION,
    rbArrangementId: input.rbArrangementId ?? ARRANGEMENT,
    serviceDate: new Date(`${date}T00:00:00.000Z`),
    status: input.status ?? ("billable" as const),
    locOfDay: input.locOfDay ?? ("RHC" as const),
    locPeriodIdSnapshot: input.locPeriodIdSnapshot ?? RHC_PERIOD,
    perDiemCentsSnapshot: input.perDiemCentsSnapshot ?? 20_000,
    exclusionReason: input.exclusionReason ?? null,
    medicaidClaimLineId: input.medicaidClaimLineId ?? null,
  };
}

function evaluate(input: {
  serviceTo: string;
  periods?: Parameters<typeof evaluateRbDayCompleteness>[0]["periods"];
  dayRows?: Parameters<typeof evaluateRbDayCompleteness>[0]["dayRows"];
  admissionSnapshot?: Parameters<typeof evaluateRbDayCompleteness>[0]["admission"];
  ownClaimLineIds?: ReadonlySet<string>;
}) {
  return evaluateRbDayCompleteness({
    arrangement,
    organizationId: ORG,
    patientId: PATIENT,
    providerEntityId: PROVIDER,
    serviceFrom: "2026-05-01",
    serviceTo: input.serviceTo,
    periods: input.periods ?? [rhc],
    dayRows: input.dayRows ?? [],
    admission: input.admissionSnapshot ?? admission,
    ownClaimLineIds: input.ownClaimLineIds,
  });
}

function rhcRows(count: number) {
  return Array.from({ length: count }, (_, index) =>
    dayRow(
      new Date(Date.parse("2026-05-01T00:00:00.000Z") + index * DAY_MS).toISOString().slice(0, 10),
    ),
  );
}

describe("M24 Room & Board expected-day completeness", () => {
  it("accepts a complete expected eligible period", () => {
    const result = evaluate({ serviceTo: "2026-05-03", dayRows: rhcRows(3) });

    expect(result).toMatchObject({
      expectedEligibleDayCount: 3,
      availableEligibleDayCount: 3,
      missingExpectedDayCount: 0,
      unresolvedDayCount: 0,
      claimableServiceDates: ["2026-05-01", "2026-05-02", "2026-05-03"],
    });
  });

  it("reports every absent expected eligible date rather than treating the present subset as complete", () => {
    const result = evaluate({ serviceTo: "2026-05-07", dayRows: rhcRows(6) });

    expect(result.expectedEligibleDayCount).toBe(7);
    expect(result.availableEligibleDayCount).toBe(6);
    expect(result.missingExpectedDayCount).toBe(1);
    expect(result.missingExpectedDays).toEqual(["2026-05-07"]);
  });

  it("reports multiple missing eligible days with a bounded date list", () => {
    const result = evaluate({ serviceTo: "2026-05-07", dayRows: rhcRows(4) });

    expect(result.expectedEligibleDayCount).toBe(7);
    expect(result.availableEligibleDayCount).toBe(4);
    expect(result.missingExpectedDayCount).toBe(3);
    expect(result.missingExpectedDays).toEqual(["2026-05-05", "2026-05-06", "2026-05-07"]);
  });

  it("classifies RHC and IRC days from the same LOC rules without requiring an excluded day row", () => {
    const result = evaluate({
      serviceTo: "2026-05-04",
      periods: [
        rhc,
        {
          id: IRC_PERIOD,
          levelOfCare: "inpatient_respite_care",
          effectiveAt: new Date("2026-05-03T00:00:00.000Z"),
          endedAt: null,
          facilityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          ipuBedAssignmentId: null,
        },
      ],
      dayRows: [dayRow("2026-05-01"), dayRow("2026-05-02")],
    });

    expect(result.expectedEligibleDayCount).toBe(2);
    expect(result.availableEligibleDayCount).toBe(2);
    expect(result.missingExpectedDayCount).toBe(0);
    expect(result.nonBillableDays).toEqual([
      { serviceDate: "2026-05-03", reasonCode: "respite at non-arranged facility" },
      { serviceDate: "2026-05-04", reasonCode: "respite at non-arranged facility" },
    ]);
  });

  it("recognizes a reasoned explicit exclusion while preserving the other available dates", () => {
    const result = evaluate({
      serviceTo: "2026-05-02",
      dayRows: [
        dayRow("2026-05-01", {
          status: "excluded",
          exclusionReason: "Operator reviewed facility ledger",
        }),
        dayRow("2026-05-02"),
      ],
    });

    expect(result).toMatchObject({
      expectedEligibleDayCount: 2,
      availableEligibleDayCount: 1,
      excludedDayCount: 1,
      missingExpectedDayCount: 0,
      unresolvedDayCount: 0,
    });
  });

  it("keeps pending, contradictory identity, and stale snapshots unresolved", () => {
    const pending = evaluate({
      serviceTo: "2026-05-01",
      dayRows: [dayRow("2026-05-01", { status: "pending" })],
    });
    const wrongArrangement = evaluate({
      serviceTo: "2026-05-01",
      dayRows: [dayRow("2026-05-01", { rbArrangementId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })],
    });
    const staleRate = evaluate({
      serviceTo: "2026-05-01",
      dayRows: [dayRow("2026-05-01", { perDiemCentsSnapshot: 19_000 })],
    });

    expect(pending.unresolvedDays[0]?.reasonCode).toBe("MEDICAID_RB_DAYS_PENDING_RECONCILIATION");
    expect(wrongArrangement.unresolvedDays[0]?.reasonCode).toBe(
      "MEDICAID_RB_DAY_IDENTITY_MISMATCH",
    );
    expect(staleRate.unresolvedDays[0]?.reasonCode).toBe("MEDICAID_RB_DAY_SNAPSHOT_INVALID");
  });

  it("blocks competing ownership but accepts the validating claim's own reserved day", () => {
    const competing = evaluate({
      serviceTo: "2026-05-01",
      dayRows: [dayRow("2026-05-01", { status: "billed", medicaidClaimLineId: "line-other" })],
    });
    const own = evaluate({
      serviceTo: "2026-05-01",
      dayRows: [dayRow("2026-05-01", { status: "billed", medicaidClaimLineId: "line-current" })],
      ownClaimLineIds: new Set(["line-current"]),
    });

    expect(competing.assignedDays).toEqual(["2026-05-01"]);
    expect(own).toMatchObject({
      availableEligibleDayCount: 1,
      assignedDayCount: 0,
      claimableServiceDates: ["2026-05-01"],
    });
  });

  it("uses half-open LOC ends, admission start, and the existing inclusive death-date rule", () => {
    const halfOpen = evaluate({
      serviceTo: "2026-05-03",
      periods: [{ ...rhc, endedAt: new Date("2026-05-03T00:00:00.000Z") }],
      dayRows: [dayRow("2026-05-01"), dayRow("2026-05-02")],
    });
    const beforeAdmission = evaluate({
      serviceTo: "2026-05-02",
      admissionSnapshot: { ...admission, admissionAt: new Date("2026-05-02T00:00:00.000Z") },
      periods: [{ ...rhc, effectiveAt: new Date("2026-05-02T00:00:00.000Z") }],
      dayRows: [dayRow("2026-05-02")],
    });
    const death = evaluate({
      serviceTo: "2026-05-03",
      periods: [{ ...rhc, endedAt: new Date("2026-05-03T00:00:00.000Z") }],
      admissionSnapshot: {
        ...admission,
        status: "discharged",
        stayEndFacts: {
          ...admission.stayEndFacts,
          dischargeDate: "2026-05-03",
          dischargeReason: "death",
          deceasedDate: "2026-05-03",
        },
      },
      dayRows: [...rhcRows(2), dayRow("2026-05-03")],
    });

    expect(halfOpen.expectedEligibleDayCount).toBe(2);
    expect(halfOpen.unresolvedDays).toContainEqual({
      serviceDate: "2026-05-03",
      reasonCode: "MEDICAID_RB_LOC_DAY_UNRESOLVED",
    });
    expect(beforeAdmission).toMatchObject({ expectedEligibleDayCount: 1, nonBillableDayCount: 1 });
    expect(death).toMatchObject({ expectedEligibleDayCount: 3, availableEligibleDayCount: 3 });
  });

  it("treats a transfer-out boundary as authoritative and accepts its voided day", () => {
    const result = evaluate({
      serviceTo: "2026-05-04",
      admissionSnapshot: {
        ...admission,
        status: "discharged",
        stayEndFacts: {
          ...admission.stayEndFacts,
          transferOut: { effectiveDate: "2026-05-03" },
        },
      },
      dayRows: [
        dayRow("2026-05-01"),
        dayRow("2026-05-02"),
        dayRow("2026-05-03", { status: "voided" }),
      ],
    });

    expect(result).toMatchObject({
      expectedEligibleDayCount: 2,
      availableEligibleDayCount: 2,
      missingExpectedDayCount: 0,
      unresolvedDayCount: 0,
      nonBillableDayCount: 2,
    });
  });
});
