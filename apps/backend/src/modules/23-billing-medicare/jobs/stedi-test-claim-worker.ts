import { repositories } from "@chartwarden/billing";
import type { DbClient } from "@chartwarden/db";
import { schema } from "@chartwarden/db";
import { TenantAccountRepository } from "@chartwarden/saas-tenant-platform";
import { withOrgContext } from "@chartwarden/tenancy";
import {
  type ClearinghouseContext,
  type ClearinghouseSubmission,
  read277caStatusDates,
  tokenizeInterchange,
} from "@chartwarden/x12-837-client";
import { and, eq } from "drizzle-orm";
import { readProviderIdentityOnTx } from "../../../bootstrap/provider-entity-resolver";
import {
  isNewStediOutboundAttempt,
  readStediClaimReadiness,
  shouldPostStediTestClaim,
} from "../services/stedi-claim-readiness";
import {
  STEDI_TEST_RAW_ENDPOINT,
  syntheticStediTestRuntimeAllowed,
} from "../services/synthetic-claim-transport";
import type { ClaimSubmitJob, StediTestClaimWorkerDeps } from "./claim-submit-types";

const A = schema.syntheticClaimTransportAuthorization;
const { ClaimSubmissionRepository, ClaimAcknowledgmentRepository } = repositories;
type NewClaimAck = Parameters<InstanceType<typeof ClaimAcknowledgmentRepository>["append"]>[0];

/** Isolated Test upload. Its grant, encrypted bytes and dispatch fence are rechecked before the one POST. */
export async function runSyntheticStediClaimSubmit(
  deps: StediTestClaimWorkerDeps,
  job: ClaimSubmitJob,
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly reconcileOnly?: boolean } = {},
): Promise<void> {
  if (
    !job.syntheticAuthorizationId ||
    !syntheticStediTestRuntimeAllowed(env, "worker", deps.isolatedStediTestRuntimeBinding) ||
    !deps.syntheticStediArtifactStore ||
    !deps.syntheticStediResponseStore ||
    !deps.syntheticStediTestTransport ||
    job.organizationId !== env.SYNTHETIC_BILLING_TEST_ORG_ID ||
    job.claimId !==
      (deps.isolatedStediTestRuntimeBinding?.claimId ?? env.SYNTHETIC_BILCH2R1_CLAIM_ID)
  )
    throw new Error("isolated Stedi Test worker is unavailable");
  const adapter = deps.syntheticStediTestTransport;
  if (!adapter) throw new Error("isolated Stedi Test adapter is unavailable");
  const now = (deps.now ?? (() => new Date()))();
  const ctx = { organizationId: job.organizationId, userId: "" };
  const candidate = await withOrgContext(deps.db, ctx, async (tx) => {
    const [auth] = await tx
      .select()
      .from(A)
      .where(
        and(
          eq(A.id, job.syntheticAuthorizationId as string),
          eq(A.organizationId, job.organizationId),
        ),
      )
      .limit(1);
    const [claim] = await tx
      .select()
      .from(schema.claim)
      .where(
        and(eq(schema.claim.id, job.claimId), eq(schema.claim.organizationId, job.organizationId)),
      )
      .limit(1);
    const submission = await new ClaimSubmissionRepository(tx as never).findById(job.submissionId);
    const [org] = await tx
      .select({ slug: schema.organizations.slug, status: schema.organizations.status })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, job.organizationId))
      .limit(1);
    const account = await new TenantAccountRepository(
      tx as unknown as DbClient,
    ).findByOrganizationId(job.organizationId);
    const [operator] = auth
      ? await tx
          .select({
            status: schema.memberships.status,
            userId: schema.memberships.userId,
            userStatus: schema.users.status,
            email: schema.users.email,
          })
          .from(schema.memberships)
          .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
          .where(
            and(
              eq(schema.memberships.id, auth.operatorMembershipId),
              eq(schema.memberships.organizationId, job.organizationId),
            ),
          )
          .limit(1)
      : [];
    const laterReportReconciliation = Boolean(
      options.reconcileOnly &&
        submission?.outcome === "submitted" &&
        submission.dispatchState === "finished" &&
        submission.workerCorrelationId,
    );
    const [existingReport] = laterReportReconciliation
      ? await tx
          .select({ id: schema.stediTestSubmissionResponse.id })
          .from(schema.stediTestSubmissionResponse)
          .where(
            and(
              eq(schema.stediTestSubmissionResponse.organizationId, job.organizationId),
              eq(schema.stediTestSubmissionResponse.submissionId, job.submissionId),
              eq(schema.stediTestSubmissionResponse.responseKind, "report_277ca"),
            ),
          )
          .limit(1)
      : [];
    const newOutboundAttempt = submission
      ? isNewStediOutboundAttempt({
          submissionOutcome: submission.outcome,
          dispatchState: submission.dispatchState,
          reconcileOnly: options.reconcileOnly ?? false,
        })
      : false;
    const readiness =
      auth && claim && newOutboundAttempt
        ? await readStediClaimReadiness(tx, claim, auth.claimVersion)
        : { allowed: true as const };
    if (
      !auth ||
      !claim ||
      !submission ||
      !org ||
      !operator ||
      org.slug !== "stedi-test-hospice" ||
      org.status !== "created" ||
      account?.status !== "onboarding" ||
      account.activatedAt !== null ||
      operator.status !== "active" ||
      operator.userStatus !== "active" ||
      operator.userId !== env.SYNTHETIC_BILLING_TEST_USER_ID ||
      !operator.email?.endsWith("@stedi-test.example.test") ||
      auth.transportMode !== "stedi_test" ||
      auth.revokedAt !== null ||
      (!laterReportReconciliation && auth.validUntil <= now) ||
      auth.claimId !== claim.id ||
      (newOutboundAttempt && auth.claimVersion !== claim.version) ||
      (newOutboundAttempt && job.expectedRouteFingerprint !== auth.routeFingerprint) ||
      auth.providerEntityId !== claim.providerEntityId ||
      auth.providerEntityId !==
        (deps.isolatedStediTestRuntimeBinding?.providerEntityId ??
          env.SYNTHETIC_BILCH2R1_PROVIDER_ID) ||
      auth.submissionId !== submission.id ||
      auth.accountReference !== env.STEDI_TEST_ACCOUNT_REFERENCE ||
      auth.credentialReference !== env.STEDI_TEST_CREDENTIAL_REF ||
      auth.credentialReference !== adapter.credentialReference ||
      auth.accountNumber !== env.STEDI_TEST_SUBMITTER_ID ||
      auth.payerRoute !== env.STEDI_TEST_PAYER_ID ||
      auth.destinationEndpoint !== STEDI_TEST_RAW_ENDPOINT ||
      auth.routeFingerprint !==
        (deps.isolatedStediTestRuntimeBinding?.routeFingerprint ??
          env.SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT) ||
      auth.payerRouteId !== null ||
      submission.organizationId !== job.organizationId ||
      submission.providerEntityId !== claim.providerEntityId ||
      submission.claimId !== claim.id ||
      submission.kind !== "claim_837i" ||
      submission.claimControlNumber !== job.claimControlNumber ||
      submission.externalPatientControlNumber !== job.externalPatientControlNumber ||
      submission.attemptIndex !== job.attemptIndex ||
      (newOutboundAttempt &&
        job.reviewedSourceFingerprint !== submission.reviewedSourceFingerprint) ||
      submission.clearinghouseVendor !== "stedi" ||
      submission.clearinghouseMode !== "test" ||
      submission.clearinghouseAccountReference !== auth.accountReference ||
      submission.expectedRouteFingerprint !== auth.routeFingerprint ||
      (newOutboundAttempt && !submission.reviewedSourceFingerprint) ||
      submission.clearinghouseConfigId !== null ||
      (newOutboundAttempt && claim.state !== "READY") ||
      (newOutboundAttempt && !readiness.allowed) ||
      (laterReportReconciliation && !["VALIDATING", "READY", "SUBMITTED"].includes(claim.state))
    )
      throw new Error("Stedi Test grant does not match current claim, operator and account facts");
    if (existingReport) return null;
    if (laterReportReconciliation) {
      const provider = await readProviderIdentityOnTx(
        tx as unknown as DbClient,
        job.organizationId,
        claim.providerEntityId,
      );
      if (!provider?.npi) throw new Error("Stedi Test billing provider is unavailable");
      return {
        auth,
        billingNpi: provider.npi,
        macJurisdiction: claim.macJurisdiction,
        reviewedSourceFingerprint: submission.reviewedSourceFingerprint,
        submissionOutcome: submission.outcome,
        dispatchState: submission.dispatchState,
        dispatchToken: submission.dispatchToken,
        dispatchStartedAt: submission.dispatchStartedAt,
        alreadyReceived: true,
      };
    }
    if (submission.outcome !== "queued" || submission.dispatchState === "finished") return null;
    if (!["pending", "sending", "in_doubt"].includes(submission.dispatchState))
      throw new Error("Stedi Test submission dispatch state is invalid");
    if (options.reconcileOnly && submission.dispatchState === "pending")
      throw new Error("Stedi Test reconciliation cannot initiate an upload");
    const provider = await readProviderIdentityOnTx(
      tx as unknown as DbClient,
      job.organizationId,
      claim.providerEntityId,
    );
    if (!provider?.npi) throw new Error("Stedi Test billing provider is unavailable");
    return {
      auth,
      billingNpi: provider.npi,
      macJurisdiction: claim.macJurisdiction,
      reviewedSourceFingerprint: submission.reviewedSourceFingerprint,
      submissionOutcome: submission.outcome,
      dispatchState: submission.dispatchState,
      dispatchToken: submission.dispatchToken,
      dispatchStartedAt: submission.dispatchStartedAt,
      alreadyReceived: false,
    };
  });
  if (!candidate) return;
  const {
    auth,
    billingNpi,
    macJurisdiction,
    reviewedSourceFingerprint,
    submissionOutcome,
    dispatchState,
    dispatchToken,
    dispatchStartedAt,
  } = candidate;
  // A duplicate delivery can observe a live sender between the durable reservation and its response.
  // Leave that reservation alone; an explicit reconciliation path handles a sender that actually died.
  if (dispatchState === "sending" && !options.reconcileOnly) return;
  const newOutboundAttempt = isNewStediOutboundAttempt({
    submissionOutcome,
    dispatchState,
    reconcileOnly: options.reconcileOnly ?? false,
  });
  const expectedDispatchState: "sending" | "in_doubt" =
    dispatchState === "in_doubt" ? "in_doubt" : "sending";
  const artifact = await deps.syntheticStediArtifactStore.read({
    organizationId: auth.organizationId,
    providerEntityId: auth.providerEntityId,
    claimId: auth.claimId,
    claimVersion: auth.claimVersion,
    submissionId: auth.submissionId,
    authorizationId: auth.id,
    accountReference: auth.accountReference,
    credentialReference: auth.credentialReference as string,
    payerId: auth.payerRoute,
    destinationEndpoint: STEDI_TEST_RAW_ENDPOINT,
    artifactSha256: auth.artifactSha256,
  });
  const segments = artifact.x12
    .split("~")
    .filter(Boolean)
    .map((s) => s.split("*"));
  if (
    segments.find((s) => s[0] === "ISA")?.[15] !== "T" ||
    segments.find((s) => s[0] === "ISA")?.[8]?.trim() !== "STEDITEST" ||
    segments.find((s) => s[0] === "GS")?.[3] !== "STEDITEST" ||
    segments.find((s) => s[0] === "GS")?.[8] !== "005010X223A2" ||
    segments.find((s) => s[0] === "ST")?.[3] !== "005010X223A2" ||
    segments.find((s) => s[0] === "CLM")?.[1] !== job.claimControlNumber ||
    segments.find((s) => s[0] === "NM1" && s[1] === "PR")?.[9] !== auth.payerRoute
  )
    throw new Error("Stedi Test controlled artifact identity is invalid");
  if (candidate.alreadyReceived) {
    if (!dispatchStartedAt) return;
    await persistLaterStedi277ca({
      deps,
      adapter,
      job,
      auth,
      billingNpi,
      macJurisdiction,
      artifactX12: artifact.x12,
      dispatchStartedAt,
    });
    return;
  }
  const token = await withOrgContext(deps.db, ctx, async (tx) => {
    const dispatchNow = (deps.now ?? (() => new Date()))();
    const [locked] = await tx.select().from(A).where(eq(A.id, auth.id)).for("update").limit(1);
    const [claim] = await tx
      .select()
      .from(schema.claim)
      .where(
        and(eq(schema.claim.id, job.claimId), eq(schema.claim.organizationId, job.organizationId)),
      )
      .for("update")
      .limit(1);
    const currentReadiness =
      claim && newOutboundAttempt
        ? await readStediClaimReadiness(tx, claim, auth.claimVersion)
        : { allowed: true as const };
    if (
      !locked ||
      locked.revokedAt !== null ||
      locked.validUntil <= dispatchNow ||
      (newOutboundAttempt && locked.claimVersion !== claim?.version) ||
      (newOutboundAttempt && claim?.state !== "READY") ||
      (newOutboundAttempt && !currentReadiness.allowed) ||
      locked.artifactSha256 !== artifact.artifactSha256 ||
      locked.submissionId !== job.submissionId ||
      locked.providerEntityId !==
        (deps.isolatedStediTestRuntimeBinding?.providerEntityId ??
          env.SYNTHETIC_BILCH2R1_PROVIDER_ID) ||
      locked.accountReference !== env.STEDI_TEST_ACCOUNT_REFERENCE ||
      locked.credentialReference !== env.STEDI_TEST_CREDENTIAL_REF ||
      locked.accountNumber !== env.STEDI_TEST_SUBMITTER_ID ||
      locked.payerRoute !== env.STEDI_TEST_PAYER_ID ||
      locked.routeApprovalReference !== env.STEDI_TEST_ROUTE_APPROVAL_REF ||
      locked.routeFingerprint !==
        (deps.isolatedStediTestRuntimeBinding?.routeFingerprint ??
          env.SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT) ||
      locked.destinationEndpoint !== STEDI_TEST_RAW_ENDPOINT ||
      !syntheticStediTestRuntimeAllowed(env, "worker", deps.isolatedStediTestRuntimeBinding)
    )
      throw new Error("Stedi Test grant was revoked or changed before dispatch");
    if (dispatchState !== "pending") return dispatchToken;
    const reserved = await new ClaimSubmissionRepository(tx as never).beginDispatch(
      job.submissionId,
      reviewedSourceFingerprint,
      dispatchNow,
    );
    return reserved.kind === "claimed" ? reserved.token : null;
  });
  if (!token) return;
  let result: Awaited<ReturnType<typeof adapter.transport.submitClaim>> | null = null;
  try {
    if (
      shouldPostStediTestClaim({
        submissionOutcome,
        dispatchState,
        reconcileOnly: options.reconcileOnly ?? false,
      })
    ) {
      result = await adapter.transport.submitClaim(
        {
          organizationId: job.organizationId,
          providerEntityId: auth.providerEntityId,
          payerId: auth.payerRoute,
          correlationId: job.submissionId,
          usage: "test",
          billingNpi,
        },
        {
          kind: "claim",
          controlNumber: job.claimControlNumber,
          idempotencyKey: job.submissionId,
          payload: { format: "x12", x12: artifact.x12 },
        },
      );
    }
  } catch {
    await withOrgContext(deps.db, ctx, async (tx) => {
      await new ClaimSubmissionRepository(tx as never).markDispatchInDoubt(
        job.submissionId,
        token,
        "STEDI_TEST_RECONCILIATION_REQUIRED",
      );
    });
    return;
  }
  let protectedResponse: Awaited<
    ReturnType<NonNullable<typeof deps.syntheticStediResponseStore>["read"]>
  > | null = null;
  try {
    protectedResponse = await deps.syntheticStediResponseStore.read({
      organizationId: job.organizationId,
      submissionId: job.submissionId,
      authorizationId: auth.id,
      requestSha256: auth.artifactSha256,
    });
  } catch {
    // The attempted upload may have reached Stedi. The dispatch fence below remains in doubt.
  }
  const response = protectedResponse?.row;
  if (!response && options.reconcileOnly && dispatchStartedAt) {
    const discovery = await adapter.transport.discoverTestClaimReceipt({
      x12: artifact.x12,
      claimControlNumber: job.claimControlNumber,
      dispatchStartedAt,
    });
    if (discovery.kind === "received") {
      await persistLaterStedi277ca({
        deps,
        adapter,
        job,
        auth,
        billingNpi,
        macJurisdiction,
        artifactX12: artifact.x12,
        dispatchStartedAt,
      });
      await withOrgContext(deps.db, ctx, async (tx) => {
        await new ClaimSubmissionRepository(tx as never).finishDispatch(
          job.submissionId,
          token,
          expectedDispatchState,
          {
            outcome: "submitted",
            outcomeReason: null,
            generatedFileUri: `stedi-test-artifact:${artifact.id}`,
            submittedAt: dispatchStartedAt,
            workerCorrelationId: discovery.transactionId,
          },
        );
      });
      // The transaction input proves receipt only. A separate 277CA remains outstanding.
      return;
    }
  }
  let ackCodes: string[] = [];
  if (protectedResponse && response?.initialAckState !== "unverified") {
    try {
      const body = JSON.parse(protectedResponse.rawBody) as { x12?: unknown };
      if (typeof body.x12 !== "string") throw new Error("missing 277CA");
      const claims = read277caStatusDates(body.x12);
      if (claims.length !== 1 || claims[0]?.claimControlNumber !== job.claimControlNumber)
        throw new Error("277CA claim correlation failed");
      ackCodes = tokenizeInterchange(body.x12)
        .segments.filter((s) => s[0] === "STC")
        .flatMap((s) => (s[1] ?? "").split(/[:>]/).slice(0, 2))
        .filter((code) => /^[A-Z0-9]{1,10}$/.test(code))
        .slice(0, 12);
    } catch {
      protectedResponse = null;
    }
  }
  await withOrgContext(deps.db, ctx, async (tx) => {
    const submissions = new ClaimSubmissionRepository(tx as never);
    const response = protectedResponse?.row;
    if (
      response &&
      (response.initialAckState === "accepted" || response.initialAckState === "rejected")
    ) {
      await new ClaimAcknowledgmentRepository(tx as never).append({
        organizationId: job.organizationId,
        submissionId: job.submissionId,
        claimId: job.claimId,
        kind: "ack_277ca",
        stage: "clearinghouse",
        macJurisdiction,
        ackFileUri: `stedi-test-response:${response.id}`,
        ackReceivedAt: response.receivedAt,
        parsedPayload: {
          outcome: response.initialAckState,
          source: "stedi_initial_edits",
          reasonCodes: ackCodes,
          vendorSubmissionId: response.vendorSubmissionId,
        },
        outcomeStatus: response.initialAckState,
      });
    }
    if (
      (result === null || result.ok) &&
      response?.initialAckState === "accepted" &&
      response.vendorSubmissionId &&
      (result === null || response.vendorSubmissionId === result.data.clearinghouseSubmissionId)
    ) {
      await submissions.finishDispatch(job.submissionId, token, expectedDispatchState, {
        outcome: "submitted",
        outcomeReason: null,
        generatedFileUri: `stedi-test-artifact:${artifact.id}`,
        submittedAt: (deps.now ?? (() => new Date()))(),
        workerCorrelationId: response.vendorSubmissionId,
      });
    } else if (
      (result === null || !result.ok) &&
      response?.initialAckState === "rejected" &&
      response.requestSha256 === auth.artifactSha256
    ) {
      await submissions.finishDispatch(job.submissionId, token, expectedDispatchState, {
        outcome: "failed_portal",
        outcomeReason: "STEDI_TEST_EDIT_REJECTED",
        generatedFileUri: `stedi-test-artifact:${artifact.id}`,
        submittedAt: null,
        workerCorrelationId: response.vendorSubmissionId,
      });
    } else if (dispatchState !== "in_doubt") {
      await submissions.markDispatchInDoubt(
        job.submissionId,
        token,
        "STEDI_TEST_RECONCILIATION_REQUIRED",
      );
    }
  });
}

/** Explicit operator action: read Stedi's transaction inventory, never repeat the upload. */
export function reconcileSyntheticStediClaimSubmit(
  deps: StediTestClaimWorkerDeps,
  job: ClaimSubmitJob,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  return runSyntheticStediClaimSubmit(deps, job, env, { reconcileOnly: true });
}

async function persistLaterStedi277ca(input: {
  readonly deps: StediTestClaimWorkerDeps;
  readonly adapter: NonNullable<StediTestClaimWorkerDeps["syntheticStediTestTransport"]>;
  readonly job: ClaimSubmitJob;
  readonly auth: typeof A.$inferSelect;
  readonly billingNpi: string;
  readonly macJurisdiction: string;
  readonly artifactX12: string;
  readonly dispatchStartedAt: Date;
}): Promise<void> {
  const laterAck = await input.adapter.transport.discoverTestClaim277ca({
    claimControlNumber: input.job.claimControlNumber,
    dispatchStartedAt: input.dispatchStartedAt,
  });
  if (laterAck.kind !== "received") return;
  const context: ClearinghouseContext = {
    organizationId: input.job.organizationId,
    providerEntityId: input.auth.providerEntityId,
    payerId: input.auth.payerRoute,
    correlationId: input.job.submissionId,
    usage: "test",
    billingNpi: input.billingNpi,
  };
  const responseSubmission: ClearinghouseSubmission = {
    kind: "claim",
    controlNumber: input.job.claimControlNumber,
    idempotencyKey: input.job.submissionId,
    payload: { format: "x12", x12: input.artifactX12 },
  };
  await input.deps.syntheticStediResponseStore!.capture({
    context,
    submission: responseSubmission,
    httpStatus: 200,
    rawBody: laterAck.rawBody,
    initialAckState: laterAck.outcome,
    vendorSubmissionId: laterAck.transactionId,
    evidenceKind: "report_277ca",
  });
  const report = await input.deps.syntheticStediResponseStore!.read({
    organizationId: input.job.organizationId,
    submissionId: input.job.submissionId,
    authorizationId: input.auth.id,
    requestSha256: input.auth.artifactSha256,
    evidenceKind: "report_277ca",
    vendorSubmissionId: laterAck.transactionId,
  });
  await withOrgContext(
    input.deps.db,
    { organizationId: input.job.organizationId, userId: "" },
    async (tx) => {
      await new ClaimAcknowledgmentRepository(tx as never).append({
        organizationId: input.job.organizationId,
        submissionId: input.job.submissionId,
        claimId: input.job.claimId,
        kind: "ack_277ca",
        stage: "clearinghouse",
        macJurisdiction: input.macJurisdiction as NewClaimAck["macJurisdiction"],
        ackFileUri: `stedi-test-report:${input.job.organizationId}:${laterAck.transactionId}`,
        ackReceivedAt: report.row.receivedAt,
        parsedPayload: {
          outcome: laterAck.outcome,
          source: "stedi_test_report",
          syntheticTestMode: true,
          vendorTransactionId: laterAck.transactionId,
          payerIdentifiers: laterAck.payerIdentifiers,
          reasonCodes: laterAck.reasonCodes,
          protectedEvidenceId: report.row.id,
        },
        outcomeStatus: laterAck.outcome,
      });
    },
  );
}
