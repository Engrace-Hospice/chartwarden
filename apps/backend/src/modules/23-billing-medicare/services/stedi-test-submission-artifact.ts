import { createHash, randomUUID } from "node:crypto";
import { auditRead } from "@chartwarden/audit";
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq } from "drizzle-orm";
import type { MedicareNoticeArtifactCipher } from "./medicare-notice-render-artifact-store";

const A = schema.stediTestSubmissionArtifact;
const sha256 = (x12: string) => createHash("sha256").update(x12, "utf8").digest("hex");
const aad = (organizationId: string, authorizationId: string, artifactId: string) =>
  `m23-stedi-test-837i:v1:${organizationId}:${authorizationId}:${artifactId}`;

/** A bounded qualification hold; no plaintext, credential or vendor response enters the error. */
export class StediTestArtifactHold extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "StediTestArtifactHold";
  }
}

export interface StediTestArtifactIdentity {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly claimId: string;
  readonly claimVersion: number;
  readonly submissionId: string;
  readonly authorizationId: string;
  readonly accountReference: string;
  readonly credentialReference: string;
  readonly payerId: string;
  readonly destinationEndpoint: string;
  readonly artifactSha256: string;
}

/** Store the exact bytes before dispatch; the SQL trigger binds every field to the immutable grant. */
export function createStediTestSubmissionArtifactStore(
  db: DbClient,
  cipher: MedicareNoticeArtifactCipher,
) {
  async function verified(row: typeof A.$inferSelect, identity: StediTestArtifactIdentity) {
    if (
      row.organizationId !== identity.organizationId ||
      row.providerEntityId !== identity.providerEntityId ||
      row.claimId !== identity.claimId ||
      row.claimVersion !== identity.claimVersion ||
      row.submissionId !== identity.submissionId ||
      row.authorizationId !== identity.authorizationId ||
      row.accountReference !== identity.accountReference ||
      row.credentialReference !== identity.credentialReference ||
      row.payerId !== identity.payerId ||
      row.destinationEndpoint !== identity.destinationEndpoint ||
      row.artifactSha256 !== identity.artifactSha256
    )
      throw new StediTestArtifactHold("STEDI_TEST_ARTIFACT_IDENTITY_CONFLICT");
    let x12: string;
    try {
      x12 = await cipher.open(
        row.organizationId,
        row.artifactCiphertext,
        aad(row.organizationId, row.authorizationId, row.id),
        row.encryptionKeyVersion,
      );
    } catch {
      throw new StediTestArtifactHold("STEDI_TEST_ARTIFACT_OPEN_FAILED");
    }
    if (
      x12.length === 0 ||
      Buffer.byteLength(x12, "utf8") !== row.plaintextByteLength ||
      sha256(x12) !== row.artifactSha256
    )
      throw new StediTestArtifactHold("STEDI_TEST_ARTIFACT_INTEGRITY_FAILED");
    return { id: row.id, x12, artifactSha256: row.artifactSha256 };
  }

  return {
    /** Caller supplies an already org-scoped transaction so grant + encrypted bytes can commit atomically. */
    async reserveOnTx(tx: DbClient, input: StediTestArtifactIdentity & { readonly x12: string }) {
      if (!input.x12.startsWith("ISA*") || sha256(input.x12) !== input.artifactSha256)
        throw new StediTestArtifactHold("STEDI_TEST_ARTIFACT_DIGEST_MISMATCH");
      const id = randomUUID();
      const sealed = await cipher.sealRing(
        input.organizationId,
        input.x12,
        aad(input.organizationId, input.authorizationId, id),
      );
      await tx
        .insert(A)
        .values({
          id,
          organizationId: input.organizationId,
          providerEntityId: input.providerEntityId,
          claimId: input.claimId,
          claimVersion: input.claimVersion,
          submissionId: input.submissionId,
          authorizationId: input.authorizationId,
          accountReference: input.accountReference,
          credentialReference: input.credentialReference,
          payerId: input.payerId,
          destinationEndpoint: input.destinationEndpoint,
          artifactSha256: input.artifactSha256,
          artifactCiphertext: sealed.cipher,
          encryptionKeyVersion: sealed.keyVersion,
          plaintextByteLength: Buffer.byteLength(input.x12, "utf8"),
        })
        .onConflictDoNothing();
      const rows = await tx
        .select()
        .from(A)
        .where(
          and(eq(A.organizationId, input.organizationId), eq(A.submissionId, input.submissionId)),
        )
        .limit(2);
      if (rows.length !== 1)
        throw new StediTestArtifactHold("STEDI_TEST_ARTIFACT_RESERVATION_FAILED");
      const recovered = await verified(rows[0]!, input);
      if (recovered.x12 !== input.x12)
        throw new StediTestArtifactHold("STEDI_TEST_ARTIFACT_IMMUTABILITY_CONFLICT");
      return { id: recovered.id, artifactSha256: recovered.artifactSha256 };
    },
    async read(identity: StediTestArtifactIdentity) {
      return withOrgContext(
        db,
        { organizationId: identity.organizationId, userId: "" },
        async (tx) => {
          const rows = await tx
            .select()
            .from(A)
            .where(
              and(
                eq(A.organizationId, identity.organizationId),
                eq(A.submissionId, identity.submissionId),
              ),
            )
            .limit(2);
          if (rows.length !== 1) throw new StediTestArtifactHold("STEDI_TEST_ARTIFACT_UNAVAILABLE");
          await auditRead(
            tx,
            {
              organizationId: identity.organizationId,
              userId: null,
              actorKind: "system",
              correlationId: `m23-stedi-test-artifact:${identity.submissionId}`,
            },
            {
              eventType: "m23.stedi_test_submission_artifact.retrieved",
              resourceKind: "stedi_test_submission_artifact",
              resourceId: rows[0]!.id,
              outcome: "success",
              context: {
                submissionId: identity.submissionId,
                authorizationId: identity.authorizationId,
              },
            },
          );
          return verified(rows[0]!, identity);
        },
      );
    },
  };
}
