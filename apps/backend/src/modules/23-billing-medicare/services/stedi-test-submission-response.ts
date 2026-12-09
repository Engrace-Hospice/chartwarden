import { createHash, randomUUID } from "node:crypto";
import { auditRead } from "@chartwarden/audit";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import type { ClearinghouseContext, ClearinghouseSubmission } from "@chartwarden/x12-837-client";
import { and, eq } from "drizzle-orm";
import type { MedicareNoticeArtifactCipher } from "./medicare-notice-render-artifact-store";
import type { createStediTestSubmissionArtifactStore } from "./stedi-test-submission-artifact";

const A = schema.syntheticClaimTransportAuthorization;
const R = schema.stediTestSubmissionResponse;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const aad = (org: string, auth: string, row: string) =>
  `m23-stedi-test-response:v1:${org}:${auth}:${row}`;

export interface StediTestResponseInput {
  readonly context: ClearinghouseContext;
  readonly submission: ClearinghouseSubmission;
  readonly httpStatus: number;
  readonly rawBody: string;
  readonly initialAckState: "accepted" | "rejected" | "unverified";
  readonly vendorSubmissionId: string | null;
  readonly evidenceKind?: "submission_response" | "report_277ca";
}

/** The adapter calls this before reporting any receipt; a failed capture leaves its attempt unresolved. */
export function createStediTestSubmissionResponseStore(input: {
  db: DbClient;
  cipher: MedicareNoticeArtifactCipher;
  artifacts: ReturnType<typeof createStediTestSubmissionArtifactStore>;
  credentialReference: string;
}) {
  return {
    async read(identity: {
      organizationId: string;
      submissionId: string;
      authorizationId: string;
      requestSha256: string;
      evidenceKind?: "submission_response" | "report_277ca";
      vendorSubmissionId?: string;
    }) {
      return withOrgContext(
        input.db,
        { organizationId: identity.organizationId, userId: "" },
        async (tx) => {
          const rows = await tx
            .select()
            .from(R)
            .where(
              and(
                eq(R.organizationId, identity.organizationId),
                eq(R.submissionId, identity.submissionId),
                eq(R.authorizationId, identity.authorizationId),
                eq(R.responseKind, identity.evidenceKind ?? "submission_response"),
                identity.vendorSubmissionId
                  ? eq(R.vendorSubmissionId, identity.vendorSubmissionId)
                  : undefined,
              ),
            )
            .limit(2);
          if (rows.length !== 1) throw new Error("Stedi Test response evidence is unavailable");
          const row = rows[0]!;
          if (
            row.requestSha256 !== identity.requestSha256 ||
            row.credentialReference !== input.credentialReference
          )
            throw new Error("Stedi Test response evidence identity conflict");
          await auditRead(
            tx,
            {
              organizationId: identity.organizationId,
              userId: null,
              actorKind: "system",
              correlationId: `m23-stedi-test-response:${identity.submissionId}`,
            },
            {
              eventType: "m23.stedi_test_submission_response.retrieved",
              resourceKind: "stedi_test_submission_response",
              resourceId: row.id,
              outcome: "success",
              context: {
                submissionId: identity.submissionId,
                authorizationId: identity.authorizationId,
              },
            },
          );
          const rawBody = await input.cipher.open(
            identity.organizationId,
            row.responseCiphertext,
            aad(identity.organizationId, identity.authorizationId, row.id),
            row.encryptionKeyVersion,
          );
          if (
            sha256(rawBody) !== row.responseSha256 ||
            Buffer.byteLength(rawBody, "utf8") !== row.plaintextByteLength
          )
            throw new Error("Stedi Test response evidence integrity failed");
          return { row, rawBody };
        },
      );
    },
    async capture(response: StediTestResponseInput): Promise<void> {
      const { context, submission } = response;
      if (
        context.usage !== "test" ||
        submission.kind !== "claim" ||
        submission.payload.format !== "x12" ||
        !response.rawBody ||
        response.rawBody.length > 1_048_576 ||
        !/^[0-9a-f-]{36}$/.test(context.correlationId) ||
        submission.idempotencyKey !== context.correlationId
      )
        throw new Error("Stedi Test response attribution is unavailable");
      const auth = await withOrgContext(
        input.db,
        { organizationId: context.organizationId, userId: "" },
        async (tx) => {
          const rows = await tx
            .select()
            .from(A)
            .where(
              and(
                eq(A.organizationId, context.organizationId),
                eq(A.submissionId, context.correlationId),
              ),
            )
            .limit(2);
          if (rows.length !== 1) throw new Error("Stedi Test response grant is unavailable");
          return rows[0]!;
        },
      );
      if (
        auth.transportMode !== "stedi_test" ||
        auth.providerEntityId !== context.providerEntityId ||
        auth.credentialReference !== input.credentialReference ||
        auth.payerRoute !== context.payerId ||
        auth.accountUsage !== "test" ||
        sha256(submission.payload.x12) !== auth.artifactSha256 ||
        submission.controlNumber !==
          submission.payload.x12
            .split("~")
            .find((s) => s.startsWith("CLM*"))
            ?.split("*")[1]
      )
        throw new Error("Stedi Test response grant does not match the request");
      const artifact = await input.artifacts.read({
        organizationId: auth.organizationId,
        providerEntityId: auth.providerEntityId,
        claimId: auth.claimId,
        claimVersion: auth.claimVersion,
        submissionId: auth.submissionId,
        authorizationId: auth.id,
        accountReference: auth.accountReference,
        credentialReference: input.credentialReference,
        payerId: auth.payerRoute,
        destinationEndpoint: auth.destinationEndpoint ?? "",
        artifactSha256: auth.artifactSha256,
      });
      if (artifact.x12 !== submission.payload.x12)
        throw new Error("Stedi Test response request differs from the controlled artifact");
      const id = randomUUID();
      const sealed = await input.cipher.sealRing(
        context.organizationId,
        response.rawBody,
        aad(context.organizationId, auth.id, id),
      );
      await withOrgContext(
        input.db,
        { organizationId: context.organizationId, userId: "" },
        async (tx) => {
          await tx
            .insert(R)
            .values({
              id,
              organizationId: auth.organizationId,
              providerEntityId: auth.providerEntityId,
              claimId: auth.claimId,
              submissionId: auth.submissionId,
              authorizationId: auth.id,
              accountReference: auth.accountReference,
              credentialReference: input.credentialReference,
              requestSha256: auth.artifactSha256,
              responseSha256: sha256(response.rawBody),
              responseCiphertext: sealed.cipher,
              encryptionKeyVersion: sealed.keyVersion,
              plaintextByteLength: Buffer.byteLength(response.rawBody, "utf8"),
              httpStatus: response.httpStatus,
              responseKind: response.evidenceKind ?? "submission_response",
              initialAckState: response.initialAckState,
              vendorSubmissionId: response.vendorSubmissionId,
            })
            .onConflictDoNothing();
          const rows = await tx
            .select()
            .from(R)
            .where(
              and(
                eq(R.organizationId, context.organizationId),
                eq(R.submissionId, auth.submissionId),
                eq(R.responseKind, response.evidenceKind ?? "submission_response"),
                response.evidenceKind === "report_277ca"
                  ? eq(R.vendorSubmissionId, response.vendorSubmissionId ?? "")
                  : undefined,
              ),
            )
            .limit(2);
          if (rows.length !== 1) throw new Error("Stedi Test response capture is unavailable");
          const row = rows[0]!;
          if (
            row.authorizationId !== auth.id ||
            row.accountReference !== auth.accountReference ||
            row.credentialReference !== input.credentialReference ||
            row.requestSha256 !== auth.artifactSha256 ||
            row.responseSha256 !== sha256(response.rawBody) ||
            row.httpStatus !== response.httpStatus ||
            row.responseKind !== (response.evidenceKind ?? "submission_response") ||
            row.initialAckState !== response.initialAckState ||
            row.vendorSubmissionId !== response.vendorSubmissionId
          )
            throw new Error("Stedi Test response replay conflicts with original evidence");
          const opened = await input.cipher.open(
            context.organizationId,
            row.responseCiphertext,
            aad(context.organizationId, auth.id, row.id),
            row.encryptionKeyVersion,
          );
          if (
            opened !== response.rawBody ||
            Buffer.byteLength(opened, "utf8") !== row.plaintextByteLength
          )
            throw new Error("Stedi Test response evidence integrity failed");
        },
      );
    },
  };
}
