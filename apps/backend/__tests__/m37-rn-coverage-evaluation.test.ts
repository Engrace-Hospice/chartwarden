import { describe, expect, it } from "vitest";
import {
  type RnCoverageFreshnessPolicy,
  type RnCoverageObservation,
  evaluateRnCoverageObservation,
} from "../src/modules/37-ipu/rn-coverage-evaluation";

const HOUR = 3_600_000;
const NOW = new Date(Date.UTC(2026, 11, 18, 10, 7));
const CURRENT_HOUR = new Date(Math.floor(NOW.getTime() / HOUR) * HOUR);
const POLICY: RnCoverageFreshnessPolicy = {
  status: "approved",
  policyReference: "synthetic-test-policy-only",
  maxObservationAgeMs: 10 * 60_000,
};

function observation(overrides: Partial<RnCoverageObservation> = {}): RnCoverageObservation {
  return {
    organizationId: "org-1",
    unitId: "unit-1",
    hourStartAt: CURRENT_HOUR,
    isCovered: true,
    computedAt: new Date(NOW.getTime() - 5 * 60_000),
    ...overrides,
  };
}

function evaluate(
  row: RnCoverageObservation | null = observation(),
  overrides: Partial<Parameters<typeof evaluateRnCoverageObservation>[0]> = {},
) {
  return evaluateRnCoverageObservation({
    organizationId: "org-1",
    unitId: "unit-1",
    at: NOW,
    now: NOW,
    policy: POLICY,
    observation: row,
    lastSuccessfulObservationAt: row?.computedAt,
    ...overrides,
  });
}

describe("M37 current RN coverage evidence", () => {
  it("accepts a fresh covered observation within an explicitly supplied policy", () => {
    expect(evaluate().state).toBe("COVERED");
  });

  it("preserves fresh uncovered evidence as a coverage gap", () => {
    expect(evaluate(observation({ isCovered: false }))).toMatchObject({
      state: "UNCOVERED",
      reason: null,
    });
  });

  it("does not treat a future-planned row as fresh after its observation goes stale", () => {
    const planned = observation({
      hourStartAt: new Date(CURRENT_HOUR.getTime() + HOUR),
      computedAt: new Date(NOW.getTime() - 11 * 60_000),
    });
    const currentHourAfterPlanArrives = new Date(CURRENT_HOUR.getTime() + HOUR + 2 * 60_000);
    expect(
      evaluateRnCoverageObservation({
        organizationId: "org-1",
        unitId: "unit-1",
        at: currentHourAfterPlanArrives,
        now: currentHourAfterPlanArrives,
        policy: POLICY,
        observation: planned,
        lastSuccessfulObservationAt: planned.computedAt,
      }),
    ).toMatchObject({ state: "UNAVAILABLE", reason: "stale_observation" });
  });

  it("does not claim success when the production freshness policy is unapproved", () => {
    expect(evaluate(observation(), { policy: undefined })).toMatchObject({
      state: "UNAVAILABLE",
      reason: "freshness_policy_unapproved",
    });
  });

  it("reports missing grid and watchdog evidence separately", () => {
    expect(evaluate(null)).toMatchObject({ state: "UNAVAILABLE", reason: "missing_observation" });
    const row = observation();
    expect(evaluate(row, { lastSuccessfulObservationAt: null })).toMatchObject({
      state: "UNAVAILABLE",
      reason: "watchdog_observation_missing",
    });
  });

  it("rejects a future-dated computation, foreign unit, and wrong-hour row", () => {
    expect(evaluate(observation({ computedAt: new Date(NOW.getTime() + 1) }))).toMatchObject({
      state: "UNAVAILABLE",
      reason: "invalid_observation",
    });
    expect(evaluate(observation({ unitId: "unit-2" }))).toMatchObject({
      state: "UNAVAILABLE",
      reason: "invalid_observation",
    });
    expect(evaluate(observation({ organizationId: "org-2" }))).toMatchObject({
      state: "UNAVAILABLE",
      reason: "invalid_observation",
    });
    expect(
      evaluate(observation({ hourStartAt: new Date(CURRENT_HOUR.getTime() + HOUR) })),
    ).toMatchObject({
      state: "UNAVAILABLE",
      reason: "invalid_observation",
    });
  });

  it("treats a newer watermark as superseding the grid row", () => {
    const row = observation();
    expect(
      evaluate(row, { lastSuccessfulObservationAt: new Date(row.computedAt.getTime() + 1) }),
    ).toMatchObject({ state: "UNAVAILABLE", reason: "stale_observation" });
  });

  it("accepts the exact freshness boundary and rejects invalid policy values", () => {
    const boundaryRow = observation({
      computedAt: new Date(NOW.getTime() - POLICY.maxObservationAgeMs),
    });
    expect(evaluate(boundaryRow).state).toBe("COVERED");
    expect(
      evaluate(observation(), {
        policy: { ...POLICY, maxObservationAgeMs: 0 },
      }),
    ).toMatchObject({ state: "UNAVAILABLE", reason: "freshness_policy_invalid" });
  });
});
