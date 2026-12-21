import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizations } from "../organizations";
import { patients } from "./patients";

/** Opaque M5 retry identity; it contains no patient demographics or billing evidence. */
export const patientIntakeCreationCorrelations = pgTable(
  "patient_intake_creation_correlation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    correlationKey: text("correlation_key").notNull(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("patient_intake_creation_correlation_org_key_uq").on(
      t.organizationId,
      t.correlationKey,
    ),
    index("patient_intake_creation_correlation_patient_idx").on(t.organizationId, t.patientId),
  ],
);

export type PatientIntakeCreationCorrelation =
  typeof patientIntakeCreationCorrelations.$inferSelect;
