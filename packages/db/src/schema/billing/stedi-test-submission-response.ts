import { customType, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations } from "../organizations";
import { claimSubmission } from "./claim-submission";
import { syntheticClaimTransportAuthorization } from "./synthetic-claim-transport-authorization";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** Immutable original HTTP response encrypted under the synthetic tenant's ring. */
export const stediTestSubmissionResponse = pgTable(
  "stedi_test_submission_response",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    providerEntityId: uuid("provider_entity_id").notNull(),
    claimId: uuid("claim_id").notNull(),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => claimSubmission.id, { onDelete: "restrict" }),
    authorizationId: uuid("authorization_id")
      .notNull()
      .references(() => syntheticClaimTransportAuthorization.id, { onDelete: "restrict" }),
    accountReference: text("account_reference").notNull(),
    credentialReference: text("credential_reference").notNull(),
    requestSha256: text("request_sha256").notNull(),
    responseSha256: text("response_sha256").notNull(),
    responseCiphertext: bytea("response_ciphertext").notNull(),
    encryptionKeyVersion: text("encryption_key_version").notNull(),
    plaintextByteLength: integer("plaintext_byte_length").notNull(),
    httpStatus: integer("http_status").notNull(),
    initialAckState: text("initial_ack_state")
      .$type<"accepted" | "rejected" | "unverified">()
      .notNull(),
    vendorSubmissionId: text("vendor_submission_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("stedi_test_response_org_id_uq").on(t.organizationId, t.id),
    unique("stedi_test_response_submission_uq").on(t.submissionId),
  ],
);
