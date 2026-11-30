// @chartwarden/db — `bereavement_mailing_file_purge_request` (M16, CW-BR-10 follow-up #1226, migration 1593). The pre-destruction report of one
// ARCHITECTURE §24.2 request to purge rendered mailing batch files: the exact documents it names, the count per rule and the periods in force.
// The approval and the certificate are M4's `destruction_certificate` row (`certificate_id`, a plain uuid with no foreign key: another module's
// row). ORG-LEVEL (one request spans every provider entity, like `bereavement_mailing_run`) and ids-and-counts only, so no PE/location columns.
// Append-only for every role (a trigger refuses UPDATE and DELETE); the application role reads and inserts its own tenant's rows.
import { index, integer, jsonb, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations } from "../organizations";

export const bereavementMailingFilePurgeRequest = pgTable(
  "bereavement_mailing_file_purge_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    certificateId: uuid("certificate_id").notNull(),
    /** The M22 batch documents the request names (ids only). */
    documentIds: uuid("document_ids").array().notNull(),
    plannedCount: integer("planned_count").notNull(),
    /** Files due per rule, e.g. `{"mailed_retention": 3}`. */
    basisCounts: jsonb("basis_counts").$type<Record<string, number>>().notNull(),
    /** The periods in force when the request was filed, e.g. `{"mailedDays": 396}`. */
    retentionRule: jsonb("retention_rule").$type<Record<string, number>>().notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    onePerCertificate: unique("bereavement_mailing_file_purge_request_certificate_unique").on(
      t.organizationId,
      t.certificateId,
    ),
    recentIdx: index("bereavement_mailing_file_purge_request_recent_idx").on(
      t.organizationId,
      t.requestedAt.desc(),
    ),
  }),
);

export type BereavementMailingFilePurgeRequest =
  typeof bereavementMailingFilePurgeRequest.$inferSelect;
export type NewBereavementMailingFilePurgeRequest =
  typeof bereavementMailingFilePurgeRequest.$inferInsert;
