import { describe, expect, it } from "vitest";
import {
  type StediClaimReadinessEvidence,
  evaluateStediClaimReadiness,
  isNewStediOutboundAttempt,
  shouldPostStediTestClaim,
} from "./stedi-claim-readiness";

const base: StediClaimReadinessEvidence = {
  organizationId: "org-test",
  claimId: "claim-test",
  claimVersion: 12,
  claimState: "READY",
  latestValidationRunId: "run-current",
  validationRun: {
    id: "run-current",
    organizationId: "org-test",
    claimId: "claim-test",
    outcome: "all_pass",
    rulesFailed: 0,
    completedAt: new Date("2026-12-18T12:00:00.000Z"),
  },
  failedResults: [],
  overriddenResultIds: [],
};

describe("Stedi Test new-submission readiness", () => {
  it("allows READY with a completed current successful validation and no failures", () => {
    expect(evaluateStediClaimReadiness(base)).toEqual({ allowed: true });
  });

  it("allows a successful run with only a nonblocking warning finding", () => {
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: { ...base.validationRun!, outcome: "ready_for_submission", rulesFailed: 1 },
        failedResults: [{ id: "warning", severity: "warn" }],
      }),
    ).toEqual({ allowed: true });
  });

  it("allows an explicitly overridden blocking result only when the authoritative run is successful", () => {
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: { ...base.validationRun!, outcome: "ready_for_submission", rulesFailed: 1 },
        failedResults: [{ id: "finding", severity: "error" }],
        overriddenResultIds: ["finding"],
      }),
    ).toEqual({ allowed: true });
  });

  it.each(["DRAFT", "VALIDATING", "SUBMITTED"])("refuses claim state %s", (claimState) => {
    expect(evaluateStediClaimReadiness({ ...base, claimState })).toEqual({
      allowed: false,
      reason: "claim_not_ready",
    });
  });

  it("refuses a missing validation run and a run that is not the claim's current pointer", () => {
    expect(
      evaluateStediClaimReadiness({ ...base, validationRun: null, latestValidationRunId: null }),
    ).toEqual({ allowed: false, reason: "validation_missing_or_stale" });
    expect(
      evaluateStediClaimReadiness({
        ...base,
        latestValidationRunId: "run-newer",
      }),
    ).toEqual({ allowed: false, reason: "validation_missing_or_stale" });
  });

  it("refuses a run belonging to another claim or organization", () => {
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: { ...base.validationRun!, claimId: "other-claim" },
      }),
    ).toEqual({ allowed: false, reason: "validation_missing_or_stale" });
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: { ...base.validationRun!, organizationId: "other-org" },
      }),
    ).toEqual({ allowed: false, reason: "validation_missing_or_stale" });
  });

  it("refuses incomplete, unfinished, or unsuccessful validation results", () => {
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: { ...base.validationRun!, outcome: "failures_present" },
      }),
    ).toEqual({ allowed: false, reason: "validation_not_successful" });
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: {
          ...base.validationRun!,
          completedAt: new Date(Number.NaN),
        },
      }),
    ).toEqual({ allowed: false, reason: "validation_not_successful" });
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: { ...base.validationRun!, rulesFailed: 1 },
      }),
    ).toEqual({ allowed: false, reason: "validation_results_incomplete" });
  });

  it("refuses unresolved blocking findings even if the stored summary claims success", () => {
    expect(
      evaluateStediClaimReadiness({
        ...base,
        validationRun: { ...base.validationRun!, outcome: "ready_for_submission", rulesFailed: 1 },
        failedResults: [{ id: "unresolved", severity: "error" }],
      }),
    ).toEqual({ allowed: false, reason: "blocking_findings_unresolved" });
  });

  it("refuses authorization against a stale claim version", () => {
    expect(
      evaluateStediClaimReadiness({
        ...base,
        authorizationClaimVersion: 11,
      }),
    ).toEqual({ allowed: false, reason: "authorization_version_mismatch" });
    expect(
      evaluateStediClaimReadiness({
        ...base,
        authorizationClaimVersion: 12,
      }),
    ).toEqual({ allowed: true });
  });
});

describe("Stedi Test upload replay boundary", () => {
  it("requires current READY validation only for a fresh pending outbound attempt", () => {
    expect(
      isNewStediOutboundAttempt({
        submissionOutcome: "queued",
        dispatchState: "pending",
        reconcileOnly: false,
      }),
    ).toBe(true);
    expect(
      isNewStediOutboundAttempt({
        submissionOutcome: "queued",
        dispatchState: "in_doubt",
        reconcileOnly: true,
      }),
    ).toBe(false);
    expect(
      isNewStediOutboundAttempt({
        submissionOutcome: "queued",
        dispatchState: "sending",
        reconcileOnly: false,
      }),
    ).toBe(false);
    expect(
      isNewStediOutboundAttempt({
        submissionOutcome: "submitted",
        dispatchState: "finished",
        reconcileOnly: true,
      }),
    ).toBe(false);
  });

  it("permits one new pending submission and refuses reconciliation, replay and ambiguous sends", () => {
    expect(
      shouldPostStediTestClaim({
        submissionOutcome: "queued",
        dispatchState: "pending",
        reconcileOnly: false,
      }),
    ).toBe(true);
    for (const input of [
      { submissionOutcome: "queued", dispatchState: "pending", reconcileOnly: true },
      { submissionOutcome: "queued", dispatchState: "in_doubt", reconcileOnly: true },
      { submissionOutcome: "queued", dispatchState: "in_doubt", reconcileOnly: false },
      { submissionOutcome: "queued", dispatchState: "sending", reconcileOnly: false },
      { submissionOutcome: "submitted", dispatchState: "finished", reconcileOnly: false },
    ]) {
      expect(shouldPostStediTestClaim(input)).toBe(false);
    }
  });
});
