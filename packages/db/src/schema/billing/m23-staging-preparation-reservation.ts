import { sql } from "drizzle-orm";
import {
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "../organizations";

export type M23StagingPreparationState =
  | "reserved"
  | "patient_bound"
  | "admission_bound"
  | "claim_bound"
  | "completed"
  | "failed"
  | "expired"
  | "revoked";

/** M23's durable, pre-creation identity for one isolated synthetic staging preparation. */
export const m23StagingPreparationReservation = pgTable(
  "m23_staging_preparation_reservation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deploymentId: text("deployment_id").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    providerEntityId: uuid("provider_entity_id").notNull(),
    fixtureId: text("fixture_id").notNull(),
    operatorUserId: uuid("operator_user_id").notNull(),
    operatorMembershipId: uuid("operator_membership_id").notNull(),
    electionEffectiveDate: date("election_effective_date").notNull(),
    serviceFrom: date("service_from").notNull(),
    serviceTo: date("service_to").notNull(),
    accountReference: text("account_reference").notNull(),
    credentialReference: text("credential_reference").notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    credentialFingerprintKeyId: text("credential_fingerprint_key_id").notNull(),
    routeFingerprint: text("route_fingerprint"),
    referralExternalId: text("referral_external_id").notNull(),
    patientId: uuid("patient_id"),
    admissionId: uuid("admission_id"),
    claimId: uuid("claim_id"),
    state: text("state").$type<M23StagingPreparationState>().notNull().default("reserved"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: uuid("revoked_by_user_id"),
    revocationReason: text("revocation_reason"),
    failureCode: text("failure_code"),
    auditCorrelationId: text("audit_correlation_id").notNull(),
  },
  (t) => [
    uniqueIndex("m23_staging_preparation_deployment_fixture_uq").on(t.deploymentId, t.fixtureId),
    uniqueIndex("m23_staging_preparation_referral_uq").on(t.organizationId, t.referralExternalId),
    uniqueIndex("m23_staging_preparation_patient_uq")
      .on(t.deploymentId, t.patientId)
      .where(sql`${t.patientId} IS NOT NULL`),
    uniqueIndex("m23_staging_preparation_admission_uq")
      .on(t.deploymentId, t.admissionId)
      .where(sql`${t.admissionId} IS NOT NULL`),
    uniqueIndex("m23_staging_preparation_claim_uq")
      .on(t.deploymentId, t.claimId)
      .where(sql`${t.claimId} IS NOT NULL`),
    index("m23_staging_preparation_scope_idx").on(t.organizationId, t.providerEntityId, t.state),
  ],
);

export type M23StagingPreparationReservation = typeof m23StagingPreparationReservation.$inferSelect;
export type NewM23StagingPreparationReservation =
  typeof m23StagingPreparationReservation.$inferInsert;
