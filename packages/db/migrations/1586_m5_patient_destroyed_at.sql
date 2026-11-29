-- compat: expand
-- M5 (CW-AC-54 follow-up, #1205): the durable marker that a patient row is a destruction tombstone. One nullable column the previous
-- release never reads or writes, plus a guard on it, so this is a pure expand.
--
-- WHY. M5's `clinical_record` eraser (a destruction certificate, D7/D8) deletes the patient's satellite rows and keeps the `patient` row
-- as a tombstone, because every module's foreign key points at it. Nothing on that row said it had been erased: the status flips to the
-- terminal `discharged` (an already `deceased` or `merged` row keeps its status, both CHECK-enforced), which an ordinary discharged
-- patient also reads. So a consumer asking "is there such a patient?" could not tell an erased patient from a live one, and M9 could
-- register a wound for one. `destroyed_at` is that marker: the eraser sets it when it tombstones the row, and M5's `PatientReader`
-- `existenceById` reads it (with the merge flag) without loading any identity.
--
--   destroyed_at   NULL = the eraser never ran on this row. Set once, by the eraser, in the tombstone's own transaction.
--
-- Set only by the destruction path, and write-once. The application role holds UPDATE on `patient`, so without a guard a bad write (or a
-- stolen app credential) could mark a LIVE patient destroyed, and every consumer would then refuse that patient for good; or clear the marker
-- of an erased one, and the gate would open. The trigger below refuses both: a change from NULL to a value only for a member of
-- `chartwarden_destruction` (the role the M5 eraser runs as; a superuser is a member of every role), and any change or clear of a value once
-- set. It fires for every role, a superuser included, and is ENABLE ALWAYS (so `session_replication_role = replica` does not skip it).
-- The limit, as for every guard in this schema: a database administrator who deliberately DROPs or DISABLEs the trigger can still clear or set
-- it. Writing the same value is not a change and is allowed. An INSERT is not guarded: a row inserted already marked is the inserting
-- tenant's own record refusing itself, and no application path writes the column on insert.
--
-- Tenancy, audit and grants need nothing new: the column is on an existing RLS-FORCEd, audited table, `chartwarden_app` and
-- `chartwarden_destruction` already hold table-level SELECT/UPDATE on it, and `trg_audit_patient` already snapshots every UPDATE.
ALTER TABLE "patient" ADD COLUMN "destroyed_at" timestamptz;--> statement-breakpoint

CREATE OR REPLACE FUNCTION patient_destroyed_at_write_once() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.destroyed_at IS NOT DISTINCT FROM OLD.destroyed_at THEN
    RETURN NEW;
  END IF;
  IF OLD.destroyed_at IS NOT NULL THEN
    RAISE EXCEPTION 'patient: destroyed_at is write-once (an erased patient cannot be marked as never erased)' USING ERRCODE = '23514';
  END IF;
  IF NOT pg_catalog.pg_has_role(current_user, 'chartwarden_destruction', 'MEMBER') THEN
    RAISE EXCEPTION 'patient: only the destruction role may mark a patient destroyed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "trg_patient_destroyed_at_write_once"
  BEFORE UPDATE ON "patient"
  FOR EACH ROW EXECUTE FUNCTION patient_destroyed_at_write_once();--> statement-breakpoint
ALTER TABLE "patient" ENABLE ALWAYS TRIGGER "trg_patient_destroyed_at_write_once";
