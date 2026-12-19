// @chartwarden/db — M40's tenant-scoped, dated physician-license verification history.
// The legacy mdm_license_record remains the expiry-alert source; its rows are not verification evidence.
import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "../organizations";
import { users } from "../users";
import { externalPhysicians } from "./external-physicians";

export type MdmPhysicianLicenseVerificationStatus =
  | "unverified"
  | "verified"
  | "rejected"
  | "revoked"
  | "superseded"
  | "synthetic_test";
export type MdmPhysicianLicenseEvidenceSource =
  | "manual_state_board_review"
  | "documented_license_copy"
  | "synthetic_test_fixture";
export type MdmPhysicianLicenseProvenance = "genuine" | "synthetic_test";

export const mdmPhysicianLicenseEvidence = pgTable(
  "mdm_physician_license_evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    canonicalPhysicianId: uuid("canonical_physician_id")
      .notNull()
      .references(() => externalPhysicians.id, { onDelete: "restrict" }),
    licenseState: text("license_state").notNull(),
    licenseIdentifier: text("license_identifier"),
    validFrom: date("valid_from").notNull(),
    validThrough: date("valid_through").notNull(),
    verificationStatus: text("verification_status")
      .$type<MdmPhysicianLicenseVerificationStatus>()
      .notNull(),
    evidenceSourceType: text("evidence_source_type")
      .$type<MdmPhysicianLicenseEvidenceSource>()
      .notNull(),
    sourceReference: text("source_reference"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "restrict" }),
    provenance: text("provenance").$type<MdmPhysicianLicenseProvenance>().notNull(),
    supersedesEvidenceId: uuid("supersedes_evidence_id"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    supersededBy: uuid("superseded_by").references(() => users.id, { onDelete: "restrict" }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "restrict" }),
  },
  (t) => [
    foreignKey({
      name: "mdm_physician_license_supersedes_fk",
      columns: [t.supersedesEvidenceId],
      foreignColumns: [t.id],
    }).onDelete("cascade"),
    index("mdm_physician_license_lookup_idx").on(
      t.organizationId,
      t.canonicalPhysicianId,
      t.licenseState,
      t.recordedAt,
    ),
    uniqueIndex("mdm_physician_license_root_uq")
      .on(t.organizationId, t.canonicalPhysicianId, t.licenseState)
      .where(sql`${t.supersedesEvidenceId} IS NULL`),
    uniqueIndex("mdm_physician_license_successor_uq")
      .on(t.supersedesEvidenceId)
      .where(sql`${t.supersedesEvidenceId} IS NOT NULL`),
    check("mdm_physician_license_state_shape", sql`${t.licenseState} ~ '^[A-Z]{2}$'`),
    check("mdm_physician_license_interval", sql`${t.validThrough} >= ${t.validFrom}`),
    check(
      "mdm_physician_license_identifier_size",
      sql`${t.licenseIdentifier} IS NULL OR char_length(${t.licenseIdentifier}) <= 64`,
    ),
    check(
      "mdm_physician_license_source_reference_shape",
      sql`${t.sourceReference} IS NULL OR ${t.sourceReference} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$'`,
    ),
  ],
);

export type MdmPhysicianLicenseEvidenceRow = typeof mdmPhysicianLicenseEvidence.$inferSelect;
export type NewMdmPhysicianLicenseEvidenceRow = typeof mdmPhysicianLicenseEvidence.$inferInsert;
