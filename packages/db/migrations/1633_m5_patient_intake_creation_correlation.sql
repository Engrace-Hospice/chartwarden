-- compat: expand
-- M5: make the generated patient identity recoverable when M6 loses its response after M5 commits.
-- The row holds only an opaque referral/version key and the M5-generated patient ID.

CREATE TABLE patient_intake_creation_correlation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  correlation_key text NOT NULL CHECK (
    correlation_key ~ '^m6-referral:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:patient$'
  ),
  patient_id uuid NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT patient_intake_creation_correlation_org_key_uq UNIQUE (organization_id, correlation_key)
);--> statement-breakpoint

CREATE INDEX patient_intake_creation_correlation_patient_idx
  ON patient_intake_creation_correlation (organization_id, patient_id);--> statement-breakpoint
ALTER TABLE patient_intake_creation_correlation ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE patient_intake_creation_correlation FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY patient_intake_creation_correlation_org
  ON patient_intake_creation_correlation FOR ALL TO chartwarden_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT ON patient_intake_creation_correlation TO chartwarden_app;--> statement-breakpoint

CREATE FUNCTION guard_patient_intake_creation_correlation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT'
     OR NEW.organization_id IS DISTINCT FROM NULLIF(current_setting('app.org_id', true), '')::uuid
     OR NEW.created_at > now() + interval '1 minute'
     OR NOT EXISTS (
       SELECT 1 FROM patient p
        WHERE p.id = NEW.patient_id AND p.organization_id = NEW.organization_id
     ) THEN
    RAISE EXCEPTION 'M5 patient intake correlation is immutable and organization scoped';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_patient_intake_creation_correlation
  BEFORE INSERT OR UPDATE OR DELETE ON patient_intake_creation_correlation
  FOR EACH ROW EXECUTE FUNCTION guard_patient_intake_creation_correlation();--> statement-breakpoint

CREATE FUNCTION audit_patient_intake_creation_correlation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type,
    resource_kind, resource_id, correlation_id, outcome, severity, before, after, context, retention_class)
  VALUES (NEW.organization_id, v_actor,
    CASE WHEN v_actor IS NULL THEN 'system'::audit_actor_kind ELSE 'user'::audit_actor_kind END,
    'm5.patient.intake_creation_correlated', 'patient', NEW.patient_id,
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', NULL, NULL,
    jsonb_build_object('correlation_record_id', NEW.id), 'compliance');
  RETURN NEW;
END $$;--> statement-breakpoint
ALTER FUNCTION audit_patient_intake_creation_correlation() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER trg_audit_patient_intake_creation_correlation
  AFTER INSERT ON patient_intake_creation_correlation
  FOR EACH ROW EXECUTE FUNCTION audit_patient_intake_creation_correlation();
