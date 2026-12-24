-- 1625 — M40-LIC1: tenant-scoped, date-bounded physician-license evidence.
-- compat: expand
--
-- Keep mdm_license_record unchanged for its historical expiry-alert contract. A row there is not
-- verification evidence. This table records manual review provenance; it does not call a board API.

CREATE TABLE mdm_physician_license_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  canonical_physician_id uuid NOT NULL REFERENCES external_physician(id) ON DELETE RESTRICT,
  license_state text NOT NULL,
  license_identifier text,
  valid_from date NOT NULL,
  valid_through date NOT NULL,
  verification_status text NOT NULL,
  evidence_source_type text NOT NULL,
  source_reference text,
  verified_at timestamptz,
  verified_by uuid REFERENCES "user"(id) ON DELETE RESTRICT,
  provenance text NOT NULL,
  supersedes_evidence_id uuid REFERENCES mdm_physician_license_evidence(id) ON DELETE CASCADE,
  superseded_at timestamptz,
  superseded_by uuid REFERENCES "user"(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  recorded_by uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES "user"(id) ON DELETE RESTRICT,
  CONSTRAINT mdm_physician_license_state_shape CHECK (license_state ~ '^[A-Z]{2}$'),
  CONSTRAINT mdm_physician_license_interval CHECK (valid_through >= valid_from),
  CONSTRAINT mdm_physician_license_identifier_size CHECK (
    license_identifier IS NULL OR char_length(license_identifier) <= 64
  ),
  CONSTRAINT mdm_physician_license_source_reference_shape CHECK (
    source_reference IS NULL OR source_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$'
  ),
  CONSTRAINT mdm_physician_license_status CHECK (
    verification_status IN ('unverified','verified','rejected','revoked','superseded','synthetic_test')
  ),
  CONSTRAINT mdm_physician_license_source CHECK (
    evidence_source_type IN ('manual_state_board_review','documented_license_copy','synthetic_test_fixture')
  ),
  CONSTRAINT mdm_physician_license_provenance CHECK (provenance IN ('genuine','synthetic_test')),
  CONSTRAINT mdm_physician_license_provenance_status CHECK (
    (verification_status = 'verified'
      AND provenance = 'genuine'
      AND evidence_source_type IN ('manual_state_board_review','documented_license_copy')
      AND source_reference IS NOT NULL AND btrim(source_reference) <> ''
      AND verified_at IS NOT NULL AND verified_by IS NOT NULL
      AND revoked_at IS NULL AND revoked_by IS NULL
      AND superseded_at IS NULL AND superseded_by IS NULL)
    OR
    (verification_status = 'synthetic_test'
      AND provenance = 'synthetic_test'
      AND evidence_source_type = 'synthetic_test_fixture'
      AND source_reference IS NOT NULL AND btrim(source_reference) <> ''
      AND verified_at IS NULL AND verified_by IS NULL
      AND revoked_at IS NULL AND revoked_by IS NULL
      AND superseded_at IS NULL AND superseded_by IS NULL)
    OR
    (verification_status = 'revoked'
      AND provenance = 'genuine'
      AND evidence_source_type = 'manual_state_board_review'
      AND source_reference IS NOT NULL AND btrim(source_reference) <> ''
      AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL
      AND superseded_at IS NULL AND superseded_by IS NULL)
    OR
    (verification_status IN ('unverified','rejected')
      AND provenance = 'genuine'
      AND evidence_source_type IN ('manual_state_board_review','documented_license_copy')
      AND superseded_at IS NULL AND superseded_by IS NULL)
    OR
    (verification_status = 'superseded'
      AND provenance IN ('genuine','synthetic_test')
      AND superseded_at IS NOT NULL AND superseded_by IS NOT NULL)
  ),
  CONSTRAINT mdm_physician_license_superseded_pair CHECK (
    (superseded_at IS NULL) = (superseded_by IS NULL)
  ),
  CONSTRAINT mdm_physician_license_revoked_pair CHECK (
    (revoked_at IS NULL) = (revoked_by IS NULL)
  )
);--> statement-breakpoint

CREATE INDEX mdm_physician_license_lookup_idx
  ON mdm_physician_license_evidence
    (organization_id, canonical_physician_id, license_state, recorded_at);--> statement-breakpoint
CREATE UNIQUE INDEX mdm_physician_license_root_uq
  ON mdm_physician_license_evidence (organization_id, canonical_physician_id, license_state)
  WHERE supersedes_evidence_id IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX mdm_physician_license_successor_uq
  ON mdm_physician_license_evidence (supersedes_evidence_id)
  WHERE supersedes_evidence_id IS NOT NULL;--> statement-breakpoint

ALTER TABLE mdm_physician_license_evidence ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE mdm_physician_license_evidence FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY mdm_physician_license_evidence_org ON mdm_physician_license_evidence
  FOR ALL TO chartwarden_app
  USING (organization_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON mdm_physician_license_evidence TO chartwarden_app;--> statement-breakpoint
CREATE POLICY mdm_physician_license_evidence_destruction ON mdm_physician_license_evidence
  FOR ALL TO chartwarden_destruction
  USING (organization_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
GRANT SELECT, DELETE ON mdm_physician_license_evidence TO chartwarden_destruction;--> statement-breakpoint

CREATE FUNCTION guard_mdm_physician_license_evidence() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_parent mdm_physician_license_evidence%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user <> 'chartwarden_destruction' THEN
      RAISE EXCEPTION 'physician license evidence may only be deleted by tenant destruction';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (OLD.provenance = 'synthetic_test' AND current_user = 'chartwarden_app')
       OR OLD.verification_status = 'superseded'
       OR NEW.verification_status <> 'superseded'
       OR NEW.superseded_at IS NULL
       OR NEW.superseded_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
       OR (to_jsonb(NEW) - ARRAY['verification_status','superseded_at','superseded_by'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['verification_status','superseded_at','superseded_by']) THEN
      RAISE EXCEPTION 'physician license evidence is immutable except for one supersession transition';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.recorded_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'physician license evidence actor does not match the transaction actor';
  END IF;
  IF NEW.provenance = 'synthetic_test' AND current_user = 'chartwarden_app' THEN
    RAISE EXCEPTION 'synthetic physician license evidence may only be provisioned in isolated test setup';
  END IF;
  IF NEW.verification_status = 'verified'
     AND NEW.verified_by IS DISTINCT FROM NEW.recorded_by THEN
    RAISE EXCEPTION 'physician license verifier must be the recording actor';
  END IF;
  IF NEW.verification_status = 'revoked'
     AND NEW.revoked_by IS DISTINCT FROM NEW.recorded_by THEN
    RAISE EXCEPTION 'physician license revoker must be the recording actor';
  END IF;

  IF NEW.supersedes_evidence_id IS NOT NULL THEN
    SELECT * INTO v_parent
      FROM mdm_physician_license_evidence
      WHERE id = NEW.supersedes_evidence_id
      FOR UPDATE;
    IF NOT FOUND
       OR v_parent.organization_id <> NEW.organization_id
       OR v_parent.canonical_physician_id <> NEW.canonical_physician_id
       OR v_parent.license_state <> NEW.license_state
       OR v_parent.provenance <> NEW.provenance
       OR v_parent.verification_status = 'superseded' THEN
      RAISE EXCEPTION 'physician license evidence predecessor is not current in the same scope';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_mdm_physician_license_evidence
  BEFORE INSERT OR UPDATE OR DELETE ON mdm_physician_license_evidence
  FOR EACH ROW EXECUTE FUNCTION guard_mdm_physician_license_evidence();--> statement-breakpoint

CREATE FUNCTION audit_phi_write_mdm_physician_license_evidence() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_before jsonb;
  v_after jsonb;
  v_row mdm_physician_license_evidence%ROWTYPE;
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') THEN
    v_before := audit_scrub(to_jsonb(OLD), ARRAY['license_identifier']);
    v_row := OLD;
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN
    v_after := audit_scrub(to_jsonb(NEW), ARRAY['license_identifier']);
    v_row := NEW;
  END IF;
  INSERT INTO audit_event (
    organization_id, actor_user_id, actor_kind, event_type, resource_kind,
    resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class
  ) VALUES (
    v_row.organization_id,
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    CASE WHEN NULLIF(current_setting('app.user_id', true), '') IS NULL THEN 'system' ELSE 'user' END::audit_actor_kind,
    'mdm_physician_license_evidence.' || lower(TG_OP),
    'mdm_physician_license_evidence',
    v_row.id,
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', v_before, v_after,
    jsonb_build_object(
      'provider_entity_id', NULLIF(current_setting('app.provider_entity_id', true), ''),
      'location_id', NULLIF(current_setting('app.location_id', true), '')),
    'compliance'
  );
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
ALTER FUNCTION audit_phi_write_mdm_physician_license_evidence() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER trg_audit_mdm_physician_license_evidence
  AFTER INSERT OR UPDATE OR DELETE ON mdm_physician_license_evidence
  FOR EACH ROW EXECUTE FUNCTION audit_phi_write_mdm_physician_license_evidence();
