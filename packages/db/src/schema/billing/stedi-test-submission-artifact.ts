import {
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "../organizations";
import { claimSubmission } from "./claim-submission";
import { syntheticClaimTransportAuthorization } from "./synthetic-claim-transport-authorization";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** Immutable tenant-encrypted 837I bytes for the isolated Stedi Test capability. */
export const stediTestSubmissionArtifact = pgTable(
  "stedi_test_submission_artifact",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    providerEntityId: uuid("provider_entity_id").notNull(),
    claimId: uuid("claim_id").notNull(),
    claimVersion: integer("claim_version").notNull(),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => claimSubmission.id, { onDelete: "restrict" }),
    authorizationId: uuid("authorization_id")
      .notNull()
      .references(() => syntheticClaimTransportAuthorization.id, { onDelete: "restrict" }),
    accountReference: text("account_reference").notNull(),
    credentialReference: text("credential_reference").notNull(),
    payerId: text("payer_id").notNull(),
    destinationEndpoint: text("destination_endpoint").notNull(),
    artifactSha256: text("artifact_sha256").notNull(),
    artifactCiphertext: bytea("artifact_ciphertext").notNull(),
    encryptionKeyVersion: text("encryption_key_version").notNull(),
    plaintextByteLength: integer("plaintext_byte_length").notNull(),
    reservedAt: timestamp("reserved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("stedi_test_submission_artifact_org_id_uq").on(t.organizationId, t.id),
    unique("stedi_test_submission_artifact_submission_uq").on(t.submissionId),
    unique("stedi_test_submission_artifact_authorization_uq").on(t.authorizationId),
    index("stedi_test_submission_artifact_claim_idx").on(
      t.organizationId,
      t.providerEntityId,
      t.claimId,
    ),
  ],
);
