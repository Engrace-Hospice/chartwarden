import { index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations } from "../organizations";
import { claimSubmission } from "./claim-submission";

/** Local qualification authorization. The mode is immutable and a fake grant cannot dispatch HTTP. */
export const syntheticClaimTransportAuthorization = pgTable(
  "synthetic_claim_transport_authorization",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    providerEntityId: uuid("provider_entity_id").notNull(),
    // Claim is partitioned on provider_entity_id; the matching logical parent is enforced by the trigger.
    claimId: uuid("claim_id").notNull(),
    claimVersion: integer("claim_version").notNull(),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => claimSubmission.id, { onDelete: "restrict" }),
    operatorMembershipId: uuid("operator_membership_id").notNull(),
    accountReference: text("account_reference").notNull(),
    accountNumber: text("account_number").notNull(),
    accountUsage: text("account_usage").$type<"test">().notNull(),
    transportMode: text("transport_mode")
      .$type<"fake" | "claimmd_test" | "stedi_test">()
      .notNull()
      .default("fake"),
    credentialReference: text("credential_reference"),
    routeApprovalReference: text("route_approval_reference"),
    destinationEndpoint: text("destination_endpoint"),
    payerRoute: text("payer_route").notNull(),
    payerRouteId: uuid("payer_route_id"),
    routeFingerprint: text("route_fingerprint").notNull(),
    artifactReference: text("artifact_reference").notNull(),
    artifactSha256: text("artifact_sha256").notNull(),
    renderedAt: timestamp("rendered_at", { withTimezone: true }).notNull(),
    interchangeControlNumber: integer("interchange_control_number").notNull(),
    validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    simulatedOutcome: text("simulated_outcome").$type<"accepted" | "rejected" | null>(),
    simulatedResponseId: text("simulated_response_id"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    testUploadResponseId: text("test_upload_response_id"),
    testUploadRecordedAt: timestamp("test_upload_recorded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("synthetic_claim_transport_org_id_uq").on(t.organizationId, t.id),
    unique("synthetic_claim_transport_submission_uq").on(t.submissionId),
    index("synthetic_claim_transport_claim_idx").on(t.organizationId, t.claimId),
  ],
);
