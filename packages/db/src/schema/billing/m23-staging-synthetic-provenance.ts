import { sql } from "drizzle-orm";
import {
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "../organizations";

/** M23's immutable provenance for one operator-approved, isolated Stedi Test claim fixture. */
export interface M23StagingSyntheticLicenseBinding {
  readonly evidenceId: string;
  readonly physicianId: string;
  readonly jurisdiction: string;
  readonly validFrom: string;
  readonly validThrough: string;
  readonly verificationStatus: "synthetic_test";
  readonly provenance: "synthetic_test";
  readonly evidenceSourceType: "synthetic_test_fixture";
}

export type M23StagingSyntheticNoeScenario =
  | "accepted"
  | "rejected"
  | "missing_acknowledgment"
  | "duplicate_acknowledgment"
  | "out_of_order_acknowledgment"
  | "late_acceptance";

export const m23StagingSyntheticProvenance = pgTable(
  "m23_staging_synthetic_provenance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    providerEntityId: uuid("provider_entity_id").notNull(),
    patientId: uuid("patient_id").notNull(),
    admissionId: uuid("admission_id").notNull(),
    electionEffectiveDate: date("election_effective_date").notNull(),
    serviceFrom: date("service_from").notNull(),
    serviceTo: date("service_to").notNull(),
    claimId: uuid("claim_id").notNull(),
    claimVersion: integer("claim_version").notNull(),
    deploymentId: text("deployment_id").notNull(),
    fixtureId: text("fixture_id").notNull(),
    accountReference: text("account_reference").notNull(),
    credentialReference: text("credential_reference").notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    routeFingerprint: text("route_fingerprint").notNull(),
    evidenceSourceType: text("evidence_source_type")
      .$type<"staging_operator_bootstrap">()
      .notNull()
      .default("staging_operator_bootstrap"),
    physicianLicenseBindings: jsonb("physician_license_bindings")
      .$type<readonly M23StagingSyntheticLicenseBinding[]>()
      .notNull(),
    noeScenario: text("noe_scenario").$type<M23StagingSyntheticNoeScenario>().notNull(),
    noeTestClock: timestamp("noe_test_clock", { withTimezone: true }).notNull(),
    noeEventIds: jsonb("noe_event_ids").$type<readonly string[]>().notNull(),
    contentFingerprint: text("content_fingerprint").notNull(),
    provenance: text("provenance").$type<"synthetic_test">().notNull().default("synthetic_test"),
    bootstrapActorUserId: uuid("bootstrap_actor_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: uuid("revoked_by_user_id"),
    revocationReason: text("revocation_reason"),
  },
  (t) => [
    uniqueIndex("m23_staging_synthetic_fixture_uq").on(t.deploymentId, t.fixtureId),
    uniqueIndex("m23_staging_synthetic_active_claim_uq")
      .on(t.deploymentId, t.claimId)
      .where(sql`${t.revokedAt} IS NULL`),
    index("m23_staging_synthetic_scope_idx").on(t.organizationId, t.claimId, t.createdAt),
  ],
);

/** Binds an ordinary M23 validation run to one immutable synthetic evidence snapshot. */
export const m23StagingSyntheticValidationBinding = pgTable(
  "m23_staging_synthetic_validation_binding",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provenanceId: uuid("provenance_id")
      .notNull()
      .references(() => m23StagingSyntheticProvenance.id, { onDelete: "restrict" }),
    claimId: uuid("claim_id").notNull(),
    validationRunId: uuid("validation_run_id").notNull(),
    sourceClaimVersion: integer("source_claim_version").notNull(),
    readyClaimVersion: integer("ready_claim_version").notNull(),
    runInputHash: text("run_input_hash").notNull(),
    contentFingerprint: text("content_fingerprint").notNull(),
    boundAt: timestamp("bound_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("m23_staging_synthetic_validation_run_uq").on(t.validationRunId),
    index("m23_staging_synthetic_validation_claim_idx").on(t.organizationId, t.claimId, t.boundAt),
  ],
);

export type M23StagingSyntheticProvenance = typeof m23StagingSyntheticProvenance.$inferSelect;
export type NewM23StagingSyntheticProvenance = typeof m23StagingSyntheticProvenance.$inferInsert;
export type M23StagingSyntheticValidationBinding =
  typeof m23StagingSyntheticValidationBinding.$inferSelect;
export type NewM23StagingSyntheticValidationBinding =
  typeof m23StagingSyntheticValidationBinding.$inferInsert;
