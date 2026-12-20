// Types shared by the M23 claim submit workers. They live in a leaf file so a worker that only needs the
// types (the isolated Stedi Test worker) does not import `m23-jobs.ts`, which imports that worker.
import type { repositories } from "@chartwarden/billing";
import type { StediTransport } from "@chartwarden/x12-837-client";
import type { createStediTestSubmissionArtifactStore } from "../services/stedi-test-submission-artifact";
import type { createStediTestSubmissionResponseStore } from "../services/stedi-test-submission-response";
import type { IsolatedStediTestRuntimeBinding } from "../services/synthetic-claim-transport";

export interface ClaimSubmitJob {
  readonly organizationId: string;
  readonly claimId: string;
  readonly submissionId: string;
  readonly claimControlNumber: string;
  readonly externalPatientControlNumber: string;
  readonly attemptIndex: number;
  readonly expectedRouteFingerprint?: string;
  readonly reviewedSourceFingerprint?: string;
  /** A queue hint only. The worker must re-read the matching durable authorization. */
  readonly syntheticAuthorizationId?: string;
}

/** What the isolated Stedi Test worker reads from the M23 worker dependencies (`M23WorkerDeps` reuses these members). */
export interface StediTestClaimWorkerDeps {
  /** The Drizzle client used by worker scopes. */
  readonly db: repositories.BillingDb;
  readonly now?: () => Date;
  readonly syntheticStediTestTransport?: {
    readonly credentialReference: string;
    readonly transport: Pick<
      StediTransport,
      "submitClaim" | "discoverTestClaimReceipt" | "discoverTestClaim277ca"
    >;
  };
  readonly syntheticStediArtifactStore?: ReturnType<typeof createStediTestSubmissionArtifactStore>;
  readonly syntheticStediResponseStore?: ReturnType<typeof createStediTestSubmissionResponseStore>;
  /** Only supplied by a verified task-owned integration-test composition. Production omits it. */
  readonly isolatedStediTestRuntimeBinding?: IsolatedStediTestRuntimeBinding;
}
