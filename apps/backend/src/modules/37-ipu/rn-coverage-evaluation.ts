/** Current-evidence evaluation for M37's planned hourly coverage grid.
 *
 * A row in `ipu_rn_coverage_window` is useful for planning, but it is clinical evidence only when its
 * organization, unit, hour, successful-watchdog watermark and computation time agree with an explicitly
 * approved platform freshness policy. There is deliberately no default policy: clinical approval must
 * set one before a positive grid row can authorize a gated operation.
 */

export interface RnCoverageFreshnessPolicy {
  readonly status: "approved";
  readonly policyReference: string;
  readonly maxObservationAgeMs: number;
}

/** No production threshold is enabled until the clinical owner approves its reference and value. */
export const RN_COVERAGE_FRESHNESS_POLICY: RnCoverageFreshnessPolicy | null = null;

export interface RnCoverageObservation {
  readonly organizationId: string;
  readonly unitId: string;
  readonly hourStartAt: Date;
  readonly isCovered: boolean;
  readonly computedAt: Date;
}

export type RnCoverageUnavailableReason =
  | "freshness_policy_unapproved"
  | "freshness_policy_invalid"
  | "missing_observation"
  | "watchdog_observation_missing"
  | "invalid_observation"
  | "stale_observation";

export type RnCoverageEvaluation =
  | {
      readonly state: "COVERED" | "UNCOVERED";
      readonly observedAt: Date;
      readonly reason: null;
    }
  | {
      readonly state: "UNAVAILABLE";
      readonly observedAt: Date | null;
      readonly reason: RnCoverageUnavailableReason;
    };

const HOUR_MS = 60 * 60 * 1000;

/**
 * Evaluate one row against a server-owned instant and the unit's successful-observation watermark.
 * Future planning rows remain stored; they are not accepted for another hour, a different unit, or a
 * different organization. Equality at the configured freshness boundary is considered current.
 */
export function evaluateRnCoverageObservation(input: {
  readonly organizationId: string;
  readonly unitId: string;
  readonly at: Date;
  readonly now: Date;
  readonly policy: RnCoverageFreshnessPolicy | null | undefined;
  readonly observation: RnCoverageObservation | null | undefined;
  readonly lastSuccessfulObservationAt: Date | null | undefined;
}): RnCoverageEvaluation {
  const policy = input.policy;
  if (
    policy?.status !== "approved" ||
    typeof policy.policyReference !== "string" ||
    !policy.policyReference.trim()
  ) {
    return { state: "UNAVAILABLE", observedAt: null, reason: "freshness_policy_unapproved" };
  }
  if (!Number.isFinite(policy.maxObservationAgeMs) || policy.maxObservationAgeMs <= 0) {
    return { state: "UNAVAILABLE", observedAt: null, reason: "freshness_policy_invalid" };
  }
  const atMs = input.at instanceof Date ? input.at.getTime() : Number.NaN;
  const nowMs = input.now instanceof Date ? input.now.getTime() : Number.NaN;
  if (!Number.isFinite(atMs) || !Number.isFinite(nowMs) || atMs > nowMs) {
    return { state: "UNAVAILABLE", observedAt: null, reason: "invalid_observation" };
  }
  const observation = input.observation;
  if (!observation) {
    return { state: "UNAVAILABLE", observedAt: null, reason: "missing_observation" };
  }

  const observedAtMs =
    observation.computedAt instanceof Date ? observation.computedAt.getTime() : Number.NaN;
  const rowHourMs =
    observation.hourStartAt instanceof Date ? observation.hourStartAt.getTime() : Number.NaN;
  const expectedHourMs = Math.floor(atMs / HOUR_MS) * HOUR_MS;
  if (
    observation.organizationId !== input.organizationId ||
    observation.unitId !== input.unitId ||
    !Number.isFinite(observedAtMs) ||
    !Number.isFinite(rowHourMs) ||
    rowHourMs !== expectedHourMs ||
    observedAtMs > nowMs
  ) {
    return { state: "UNAVAILABLE", observedAt: null, reason: "invalid_observation" };
  }

  const watermark = input.lastSuccessfulObservationAt;
  if (!watermark) {
    return {
      state: "UNAVAILABLE",
      observedAt: observation.computedAt,
      reason: "watchdog_observation_missing",
    };
  }
  const watermarkMs = watermark instanceof Date ? watermark.getTime() : Number.NaN;
  if (!Number.isFinite(watermarkMs) || watermarkMs > nowMs || watermarkMs < observedAtMs) {
    return {
      state: "UNAVAILABLE",
      observedAt: observation.computedAt,
      reason: "invalid_observation",
    };
  }
  if (watermarkMs > observedAtMs || nowMs - observedAtMs > policy.maxObservationAgeMs) {
    return {
      state: "UNAVAILABLE",
      observedAt: observation.computedAt,
      reason: "stale_observation",
    };
  }

  return {
    state: observation.isCovered ? "COVERED" : "UNCOVERED",
    observedAt: observation.computedAt,
    reason: null,
  };
}
