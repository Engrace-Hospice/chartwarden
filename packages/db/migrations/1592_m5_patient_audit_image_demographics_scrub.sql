-- compat: expand
-- M5 (CW-AC-06 follow-up): the patient write-audit trigger stops copying the identifying demographics into audit_event.before/after.
--
-- WHY. audit_phi_write_patient() (0021) scrubbed only the three legal-name columns, so every patient insert, update and delete wrote
-- the rest of the row into the compliance-retained, append-only log: dob, mrn, sex assigned at birth, gender identity, sexual
-- orientation, pronouns, marital status, race, ethnicity and the deceased date (and the name suffix). The audit read API now blanks
-- the ones on its field denylist (CW-AC-06), but an identifier at rest in a second table is a second copy of the PHI it describes:
-- the image is read by an exporter, a backup, an archived partition, a SIEM feed, none of which pass through that route. The
-- patient row is the one place those values live; the audit row records THAT the patient changed, never the value.
--
-- WHAT CHANGES. Only the function body (CREATE OR REPLACE keeps the owner and the grants; the signature, SECURITY DEFINER and
-- `SET search_path = pg_catalog, public, pg_temp` (1556's hardened form) are exactly the current ones). Every column below is
-- replaced by audit_scrub's "<changed>" marker in BOTH images, as the legal names always were. The trigger binding is restated
-- unchanged (CREATE OR REPLACE TRIGGER, PG14+) so the file is self-contained for scripts/check-audit-denylist-sync.ts, the way
-- 0164 does it. Nothing else is touched: no other table's audit function, no table, no grant, no policy.
--
-- AUDIT USEFULNESS. A scrubbed image alone cannot say WHICH of the scrubbed columns changed (the marker is the same whether or
-- not the value moved). On an UPDATE the event's `context.changed_scrubbed_columns` therefore lists, sorted, what moved between the
-- old and the new row (an empty array: nothing did): the identity-integrity columns BY NAME (the four legal-name parts, mrn, dob,
-- sex_assigned_at_birth, deceased_date: the corrections a record-integrity review looks for), and the sensitive-category columns
-- (gender identity, sexual orientation, pronouns, marital status, race, ethnicity) collapsed to the ONE token
-- `sensitive_demographics`, so the log never tells an audit.read holder WHICH sensitive attribute of a patient changed (the same
-- rule the M8 audit actions follow). No value and no hash is written: a hash of a date of birth (a few tens of thousands of
-- possible values) or of an MRN (a short, patterned identifier) is reversible by enumeration, so it would be a re-identification
-- aid rather than a record. The limit of the choice: the log still shows that a given patient's dob (say) changed at a given time
-- and by whom, never what to or from, and that SOME sensitive demographic changed, never which. Names already written cannot be
-- removed from an append-only log, which is why the narrower form is the one shipped.
--
-- LOCK. CREATE OR REPLACE FUNCTION takes no table lock, but restating the trigger (CREATE OR REPLACE TRIGGER) takes SHARE ROW
-- EXCLUSIVE on `patient`: reads proceed, inserts, updates and deletes wait. It is granted at once unless a patient write is open;
-- otherwise the wait is bounded by the `lock_timeout` below and every new patient writer queues behind it meanwhile. The file runs
-- in one transaction, so a timeout rolls the function change back too and the deploy fails closed (1546 bounds its waits the same way).
--
-- ROWS ALREADY WRITTEN ARE NOT TOUCHED. audit_event is append-only and hash-chained (audit_seal covers each month's rows): an
-- UPDATE here would break every seal, and the archived partitions are outside this database's reach. Those images keep their
-- values at rest; the audit read API blanks the same columns for them (packages/audit AUDIT_FIELD_DENYLIST). Removing them from
-- the table needs a documented re-seal or a separate vault, which is the operator's decision, not this migration's.
--
-- WHY EXPAND. The previous release writes patients through the same trigger and never reads the demographics back out of the audit
-- image, so it runs unchanged on the new body; this is a pure expand.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_phi_write_patient() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cols text[] := ARRAY['legal_first_name', 'legal_middle_name', 'legal_last_name', 'legal_name_suffix', 'mrn', 'dob', 'sex_assigned_at_birth', 'gender_identity_code', 'sexual_orientation_code', 'pronouns_code', 'marital_status_code', 'race_codes', 'ethnicity_codes', 'deceased_date']::text[];
  -- The sensitive-category subset of v_cols: a change to any of them is reported as the one token, never by name.
  v_sensitive text[] := ARRAY['gender_identity_code', 'sexual_orientation_code', 'pronouns_code', 'marital_status_code', 'race_codes', 'ethnicity_codes']::text[];
  v_before jsonb;
  v_after jsonb;
  v_context jsonb;
BEGIN
  v_before := CASE WHEN TG_OP IN ('UPDATE','DELETE')
    THEN public.audit_scrub(to_jsonb(OLD), v_cols) ELSE NULL END;
  v_after := CASE WHEN TG_OP IN ('INSERT','UPDATE')
    THEN public.audit_scrub(to_jsonb(NEW), v_cols) ELSE NULL END;
  v_context := jsonb_build_object(
    'provider_entity_id', NULLIF(current_setting('app.provider_entity_id', true), ''),
    'location_id', NULLIF(current_setting('app.location_id', true), ''));
  IF TG_OP = 'UPDATE' THEN
    v_context := v_context || jsonb_build_object('changed_scrubbed_columns', COALESCE(
      (SELECT to_jsonb(array_agg(DISTINCT n ORDER BY n))
         FROM (SELECT CASE WHEN c = ANY(v_sensitive) THEN 'sensitive_demographics' ELSE c END AS n
                 FROM unnest(v_cols) AS c
                WHERE to_jsonb(OLD) -> c IS DISTINCT FROM to_jsonb(NEW) -> c) AS moved),
      '[]'::jsonb));
  END IF;
  INSERT INTO public.audit_event (
    organization_id, actor_user_id, actor_kind, event_type, resource_kind,
    resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class
  ) VALUES (
    COALESCE(NEW.organization_id, OLD.organization_id),
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    'user',
    'patient.' || lower(TG_OP),
    'patient',
    COALESCE(NEW.id, OLD.id),
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', v_before, v_after,
    v_context,
    'compliance'
  );
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
ALTER FUNCTION audit_phi_write_patient() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE OR REPLACE TRIGGER "trg_audit_patient" AFTER INSERT OR UPDATE OR DELETE ON patient
  FOR EACH ROW EXECUTE FUNCTION audit_phi_write_patient();
