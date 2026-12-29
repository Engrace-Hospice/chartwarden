-- compat: expand
-- M23 - which face-to-face a G0679 claim line reports (`face_to_face_encounter.id`, logical cross-module FK). NULL on every
-- other line, and on G0679 lines assembled before this column; those claims are held until they are assembled again.
--
-- Rollback: the column is safe to leave in place. The face-to-face holds ship with this release; after rolling it back, hold
-- claims that carry a G0679 line by hand.
-- No unique index on (claim_id, source): on an existing table it is not an `expand` change. Assembly writes one line per
-- record, and the `f2f_g0679_hold` rule holds a claim where two lines name the same one.
ALTER TABLE "claim_line" ADD COLUMN "source_face_to_face_id" uuid;
