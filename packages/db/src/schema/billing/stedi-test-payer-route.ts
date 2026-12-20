// @chartwarden/db — M23 approved Stedi Test-only institutional payer route (migration 1629).
// This reviewed route crosswalk is distinct from Medicare enrollment and cannot authorize dispatch.
import {
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "../organizations";
import { tenantClearinghouseConfig } from "./tenant-clearinghouse-config";

export const m23StediTestPayerRoute = pgTable(
  "m23_stedi_test_payer_route",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    providerEntityId: uuid("provider_entity_id").notNull(),
    payerId: uuid("payer_id").notNull(),
    vendor: text("vendor").notNull().default("stedi"),
    usage: text("usage").notNull().default("test"),
    transactionType: text("transaction_type").notNull().default("837i"),
    clearinghouseConfigId: uuid("clearinghouse_config_id").notNull(),
    accountReference: text("account_reference").notNull(),
    credentialReference: text("credential_reference").notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    credentialFingerprintKeyId: text("credential_fingerprint_key_id").notNull(),
    clearinghouseConfigVersion: integer("clearinghouse_config_version").notNull(),
    canonicalX12PayerId: text("canonical_x12_payer_id").notNull(),
    externalPayerId: text("external_payer_id").notNull(),
    submitterId: text("submitter_id").notNull(),
    receiverId: text("receiver_id").notNull(),
    receiverApplicationCode: text("receiver_application_code").notNull(),
    ediProfileVersion: integer("edi_profile_version").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    status: text("status").notNull().default("approved"),
    approvalSource: text("approval_source").notNull(),
    approvalReference: text("approval_reference").notNull(),
    approvedByMembershipId: uuid("approved_by_membership_id").notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
    revocationReasonCode: text("revocation_reason_code"),
    revokedByMembershipId: uuid("revoked_by_membership_id"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "m23_stedi_test_route_config_scope_fk",
      columns: [table.clearinghouseConfigId, table.organizationId],
      foreignColumns: [tenantClearinghouseConfig.id, tenantClearinghouseConfig.organizationId],
    }).onDelete("restrict"),
    index("m23_stedi_test_route_lookup_idx").on(
      table.organizationId,
      table.providerEntityId,
      table.payerId,
      table.clearinghouseConfigId,
      table.effectiveFrom,
    ),
  ],
);

export type M23StediTestPayerRoute = typeof m23StediTestPayerRoute.$inferSelect;
export type NewM23StediTestPayerRoute = typeof m23StediTestPayerRoute.$inferInsert;
