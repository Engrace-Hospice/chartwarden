import { repositories } from "@chartwarden/billing";
import type { DbClient } from "@chartwarden/db";
import type * as schema from "@chartwarden/db/schema";

export interface StediClaimReadinessEvidence {
  readonly organizationId: string;
  readonly claimId: string;
  readonly claimVersion: number;
  readonly claimState: string;
  readonly latestValidationRunId: string | null;
  readonly authorizationClaimVersion?: number;
  readonly validationRun: {
    readonly id: string;
    readonly organizationId: string;
    readonly claimId: string;
    readonly outcome: string;
    readonly rulesFailed: number;
    readonly completedAt: Date;
  } | null;
  readonly failedResults: readonly { readonly id: string; readonly severity: string }[];
  readonly overriddenResultIds: readonly string[];
}

export type StediClaimReadinessFailure =
  | "claim_not_ready"
  | "authorization_version_mismatch"
  | "validation_missing_or_stale"
  | "validation_not_successful"
  | "validation_results_incomplete"
  | "blocking_findings_unresolved";

export type StediClaimReadiness =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: StediClaimReadinessFailure };

/** Pure decision shared by authorization and the worker's last pre-dispatch check. */
export function evaluateStediClaimReadiness(
  evidence: StediClaimReadinessEvidence,
): StediClaimReadiness {
  if (evidence.claimState !== "READY") return { allowed: false, reason: "claim_not_ready" };
  if (
    evidence.authorizationClaimVersion !== undefined &&
    evidence.authorizationClaimVersion !== evidence.claimVersion
  ) {
    return { allowed: false, reason: "authorization_version_mismatch" };
  }

  const run = evidence.validationRun;
  if (
    !run ||
    !evidence.latestValidationRunId ||
    run.id !== evidence.latestValidationRunId ||
    run.organizationId !== evidence.organizationId ||
    run.claimId !== evidence.claimId
  ) {
    return { allowed: false, reason: "validation_missing_or_stale" };
  }
  if (
    !(run.completedAt instanceof Date) ||
    !Number.isFinite(run.completedAt.getTime()) ||
    !["all_pass", "ready_for_submission"].includes(run.outcome)
  ) {
    return { allowed: false, reason: "validation_not_successful" };
  }
  if (run.rulesFailed !== evidence.failedResults.length) {
    return { allowed: false, reason: "validation_results_incomplete" };
  }

  const overridden = new Set(evidence.overriddenResultIds);
  if (
    evidence.failedResults.some(
      (result) => result.severity === "error" && !overridden.has(result.id),
    )
  ) {
    return { allowed: false, reason: "blocking_findings_unresolved" };
  }
  return { allowed: true };
}

/** Load the claim's current authoritative validation evidence under the caller's existing org-scoped tx. */
export async function readStediClaimReadiness(
  tx: DbClient,
  claim: Pick<
    schema.Claim,
    "id" | "organizationId" | "version" | "state" | "latestValidationRunId"
  >,
  authorizationClaimVersion?: number,
): Promise<StediClaimReadiness> {
  const runRepository = new repositories.ValidationRunRepository(tx as never);
  const pointedRun = claim.latestValidationRunId
    ? await runRepository.findById(claim.latestValidationRunId)
    : null;
  const mostRecentRun = await runRepository.findLatestForClaim(claim.id);
  const run = pointedRun && mostRecentRun?.id === pointedRun.id ? pointedRun : null;
  const failedResults = run
    ? await new repositories.ValidationResultRepository(tx as never).listFailuresForRun(run.id, {
        limit: 500,
      })
    : [];
  const overrides = failedResults.length
    ? await new repositories.ValidationOverrideRepository(tx as never).listByResultIds(
        failedResults.map((result) => result.id),
      )
    : [];

  return evaluateStediClaimReadiness({
    organizationId: claim.organizationId,
    claimId: claim.id,
    claimVersion: claim.version,
    claimState: claim.state,
    latestValidationRunId: claim.latestValidationRunId,
    ...(authorizationClaimVersion === undefined ? {} : { authorizationClaimVersion }),
    validationRun: run,
    failedResults,
    overriddenResultIds: overrides.map((override) => override.resultId),
  });
}

/** Only a fresh pending submission needs current claim readiness; recovery uses the immutable attempt artifact. */
export function isNewStediOutboundAttempt(input: {
  readonly submissionOutcome: string;
  readonly dispatchState: string;
  readonly reconcileOnly: boolean;
}): boolean {
  return (
    input.submissionOutcome === "queued" &&
    input.dispatchState === "pending" &&
    !input.reconcileOnly
  );
}

/** A replay, ambiguous send, or reconciliation-only job must never invoke the outbound Stedi POST. */
export function shouldPostStediTestClaim(input: {
  readonly submissionOutcome: string;
  readonly dispatchState: string;
  readonly reconcileOnly: boolean;
}): boolean {
  return isNewStediOutboundAttempt(input);
}
