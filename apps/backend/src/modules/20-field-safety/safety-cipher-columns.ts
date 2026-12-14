// apps/backend/src/modules/20-field-safety/safety-cipher-columns.ts — the sealed columns M20 writes and reads, each named once.
//
// The name is the COLUMN LABEL a ring value is bound to (ADR-0117, row-less variant): a value sealed for one column opens only when the
// reader names that same column, so a value copied from one column into another of the same organisation no longer opens. The legacy
// `v1.` format never bound a column and still does not (its AAD is one string per module), so the name is ignored there.
//
// Renaming one of these strings would strand every ring value written under it: they are pinned by stored vectors in
// `ring-seal-batch5-labels.test.ts`. A new sealed column gets a new entry here, never a reused one.
export const SAFETY_CIPHER_COLUMNS = [
  "safety_check_in.posted_coordinates_cipher",
  "safety_emergency_contact_consent.scope_detail_contact",
  "safety_incident.action_plan_cipher",
  "safety_incident.narrative_cipher",
  "safety_incident.witnesses_cipher",
  "safety_sos_alert.posted_coordinates_cipher",
  "safety_sos_alert.resolution_narrative_cipher",
  // read-only: the table is insert-only for the application role and has no writer today (see safety-crypto.ts)
  "safety_sos_location_stream.coordinates_cipher",
] as const;

export type SafetyCipherColumn = (typeof SAFETY_CIPHER_COLUMNS)[number];
