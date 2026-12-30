-- compat: expand
-- M6 - which version of a signed visit note a face-to-face attestation accepted, and when that note later changed. The note
-- is `encounter_id` and its signature time is `attestation_signed_at`; the version is the count of signed addenda on it.
-- A later addendum returns the row to `completed` and stamps `attestation_note_changed_at` until it is accepted again.
--
-- Rollback: a previous image ignores both columns. A returned row reads as not attested there too, but that image does not
-- hold the claim that carries the row's G0679 line. Do not roll back past this migration while a row is stamped without
-- holding those claims by hand.
ALTER TABLE "face_to_face_encounter" ADD COLUMN "attestation_note_version" integer;--> statement-breakpoint
ALTER TABLE "face_to_face_encounter" ADD COLUMN "attestation_note_changed_at" timestamptz;
