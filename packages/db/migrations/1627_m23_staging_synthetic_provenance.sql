-- 1627 — M23 durable, isolated Stedi Test synthetic evidence provenance.
-- compat: expand
--
-- This is a provenance boundary, not a dispatch grant. The staging bootstrap role is NOLOGIN and is not
-- granted to chartwarden_app. An operator must provision membership only in the separately isolated
-- staging database. The S2Q capability from 1626 is unchanged and is not reused for staging.

ALTER TABLE validation_run
  ADD COLUMN evidence_provenance text NOT NULL DEFAULT 'ordinary';--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'm23_staging_synthetic_bootstrap') THEN
    CREATE ROLE m23_staging_synthetic_bootstrap NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles capability
    WHERE capability.rolname = 'm23_staging_synthetic_bootstrap'
      AND (capability.rolcanlogin OR capability.rolsuper OR capability.rolcreatedb
        OR capability.rolcreaterole OR capability.rolreplication OR capability.rolbypassrls
        OR capability.rolinherit)
  ) THEN
    RAISE EXCEPTION 'm23_staging_synthetic_bootstrap has unsafe role attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members membership
    JOIN pg_roles capability ON capability.oid IN (membership.roleid, membership.member)
    WHERE capability.rolname = 'm23_staging_synthetic_bootstrap'
  ) THEN
    RAISE EXCEPTION 'm23_staging_synthetic_bootstrap has pre-existing memberships';
  END IF;
END $$;--> statement-breakpoint
CREATE FUNCTION m23_staging_database_matches(p_deployment_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p_deployment_id ~ '^[a-z0-9][a-z0-9-]{2,39}$'
    AND current_database() = 'cw_stedi_test_' || p_deployment_id
$$;--> statement-breakpoint

CREATE TABLE m23_staging_synthetic_provenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  provider_entity_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  admission_id uuid NOT NULL,
  election_effective_date date NOT NULL,
  service_from date NOT NULL,
  service_to date NOT NULL,
  claim_id uuid NOT NULL,
  claim_version integer NOT NULL CHECK (claim_version >= 0),
  deployment_id text NOT NULL CHECK (deployment_id ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  fixture_id text NOT NULL CHECK (fixture_id ~ '^[A-Za-z0-9._-]{1,80}$'),
  account_reference text NOT NULL CHECK (account_reference ~ '^stedi:credential-sha256:[0-9a-f]{64}$'),
  credential_reference text NOT NULL CHECK (credential_reference = 'chartwarden-stedi-api-key'),
  credential_fingerprint text NOT NULL CHECK (credential_fingerprint ~ '^[0-9a-f]{64}$'),
  route_fingerprint text NOT NULL CHECK (route_fingerprint ~ '^[0-9a-f]{64}$'),
  evidence_source_type text NOT NULL DEFAULT 'staging_operator_bootstrap'
    CHECK (evidence_source_type = 'staging_operator_bootstrap'),
  physician_license_bindings jsonb NOT NULL CHECK (
    jsonb_typeof(physician_license_bindings) = 'array'
    AND jsonb_array_length(physician_license_bindings) BETWEEN 1 AND 4
  ),
  noe_scenario text NOT NULL CHECK (noe_scenario IN (
    'accepted','rejected','missing_acknowledgment','duplicate_acknowledgment',
    'out_of_order_acknowledgment','late_acceptance'
  )),
  noe_test_clock timestamptz NOT NULL,
  noe_event_ids jsonb NOT NULL CHECK (
    jsonb_typeof(noe_event_ids) = 'array' AND jsonb_array_length(noe_event_ids) BETWEEN 3 AND 5
  ),
  content_fingerprint text NOT NULL CHECK (content_fingerprint ~ '^[0-9a-f]{64}$'),
  provenance text NOT NULL DEFAULT 'synthetic_test' CHECK (provenance = 'synthetic_test'),
  bootstrap_actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by_user_id uuid,
  revocation_reason text,
  CONSTRAINT m23_staging_synthetic_expiry CHECK (expires_at > created_at),
  CONSTRAINT m23_staging_synthetic_service_period CHECK (service_to >= service_from),
  CONSTRAINT m23_staging_synthetic_revocation_pair CHECK (
    (revoked_at IS NULL AND revoked_by_user_id IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by_user_id IS NOT NULL
      AND revocation_reason IN ('operator_revoked','fixture_replaced','evidence_invalidated'))
  )
);--> statement-breakpoint
CREATE UNIQUE INDEX m23_staging_synthetic_fixture_uq
  ON m23_staging_synthetic_provenance (deployment_id, fixture_id);--> statement-breakpoint
CREATE UNIQUE INDEX m23_staging_synthetic_active_claim_uq
  ON m23_staging_synthetic_provenance (deployment_id, claim_id)
  WHERE revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX m23_staging_synthetic_scope_idx
  ON m23_staging_synthetic_provenance (organization_id, claim_id, created_at);--> statement-breakpoint

ALTER TABLE m23_staging_synthetic_provenance ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE m23_staging_synthetic_provenance FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY m23_staging_synthetic_provenance_app_read
  ON m23_staging_synthetic_provenance FOR SELECT TO chartwarden_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_synthetic_provenance_bootstrap
  ON m23_staging_synthetic_provenance FOR ALL TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_synthetic_claim_bootstrap_read
  ON claim FOR SELECT TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_synthetic_noe_bootstrap_read
  ON noe_record FOR SELECT TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO m23_staging_synthetic_bootstrap;--> statement-breakpoint
GRANT SELECT ON m23_staging_synthetic_provenance TO chartwarden_app;--> statement-breakpoint
GRANT SELECT, INSERT ON m23_staging_synthetic_provenance TO m23_staging_synthetic_bootstrap;--> statement-breakpoint
GRANT SELECT ON claim, noe_record TO m23_staging_synthetic_bootstrap;--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by_user_id, revocation_reason)
  ON m23_staging_synthetic_provenance TO m23_staging_synthetic_bootstrap;--> statement-breakpoint

CREATE FUNCTION guard_m23_staging_synthetic_provenance() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_claim claim%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'staging synthetic provenance is immutable';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF current_user <> 'm23_staging_synthetic_bootstrap'
       OR OLD.revoked_at IS NOT NULL
       OR NEW.revoked_at IS NULL
       OR NEW.revoked_by_user_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
       OR NEW.revocation_reason IS NULL
       OR (to_jsonb(NEW) - ARRAY['revoked_at','revoked_by_user_id','revocation_reason'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['revoked_at','revoked_by_user_id','revocation_reason']) THEN
      RAISE EXCEPTION 'staging synthetic provenance permits one authorized revocation only';
    END IF;
    RETURN NEW;
  END IF;

  IF current_user <> 'm23_staging_synthetic_bootstrap'
     OR NOT m23_staging_database_matches(NEW.deployment_id)
     OR NEW.bootstrap_actor_user_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
     OR NEW.created_at > now() + interval '1 minute'
     OR NEW.expires_at <= now()
     OR NEW.expires_at > NEW.created_at + interval '24 hours'
     OR NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'staging synthetic provenance bootstrap is not authorized in this database';
  END IF;

  SELECT * INTO v_claim FROM claim WHERE id = NEW.claim_id;
  IF NOT FOUND OR v_claim.organization_id <> NEW.organization_id
     OR v_claim.provider_entity_id <> NEW.provider_entity_id
     OR v_claim.patient_id <> NEW.patient_id OR v_claim.admission_id <> NEW.admission_id
     OR v_claim.service_from <> NEW.service_from OR v_claim.service_to <> NEW.service_to
     OR v_claim.version <> NEW.claim_version OR v_claim.state NOT IN ('VALIDATING','READY') THEN
    RAISE EXCEPTION 'staging synthetic provenance does not match the current claim scope';
  END IF;
  IF EXISTS (
    SELECT 1 FROM noe_record n
    WHERE n.organization_id = NEW.organization_id AND n.admission_id = NEW.admission_id
  ) THEN
    RAISE EXCEPTION 'operational NOE history prevents synthetic NOE provenance';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.physician_license_bindings) AS item(license)
    WHERE COALESCE(license->>'verificationStatus', '') <> 'synthetic_test'
       OR COALESCE(license->>'provenance', '') <> 'synthetic_test'
       OR COALESCE(license->>'evidenceSourceType', '') <> 'synthetic_test_fixture'
       OR COALESCE((license->>'validFrom')::date, '0001-01-01'::date) > NEW.service_from
       OR COALESCE((license->>'validThrough')::date, '0001-01-01'::date) < NEW.service_to
  ) THEN
    RAISE EXCEPTION 'staging synthetic provenance requires date-covered synthetic M40 evidence';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_m23_staging_synthetic_provenance
  BEFORE INSERT OR UPDATE OR DELETE ON m23_staging_synthetic_provenance
  FOR EACH ROW EXECUTE FUNCTION guard_m23_staging_synthetic_provenance();--> statement-breakpoint

CREATE FUNCTION audit_m23_staging_synthetic_provenance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_actor uuid;
  v_event text;
BEGIN
  v_actor := CASE WHEN TG_OP = 'INSERT' THEN NEW.bootstrap_actor_user_id ELSE NEW.revoked_by_user_id END;
  v_event := CASE WHEN TG_OP = 'INSERT'
    THEN 'm23.staging_synthetic_provenance.created'
    ELSE 'm23.staging_synthetic_provenance.revoked' END;
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type,
    resource_kind, resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class)
  VALUES (NEW.organization_id, v_actor, 'user'::audit_actor_kind, v_event,
    'm23_staging_synthetic_provenance', NEW.id,
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', NULL, NULL,
    jsonb_build_object('deployment_id', NEW.deployment_id, 'fixture_id', NEW.fixture_id,
      'claim_id', NEW.claim_id, 'account_reference', NEW.account_reference,
      'credential_reference', NEW.credential_reference, 'route_fingerprint', NEW.route_fingerprint,
      'content_fingerprint', NEW.content_fingerprint, 'expires_at', NEW.expires_at,
      'revocation_reason', NEW.revocation_reason),
    'compliance');
  RETURN NEW;
END $$;--> statement-breakpoint
ALTER FUNCTION audit_m23_staging_synthetic_provenance() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER trg_audit_m23_staging_synthetic_provenance
  AFTER INSERT OR UPDATE ON m23_staging_synthetic_provenance
  FOR EACH ROW EXECUTE FUNCTION audit_m23_staging_synthetic_provenance();--> statement-breakpoint

CREATE TABLE m23_staging_synthetic_validation_binding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  provenance_id uuid NOT NULL REFERENCES m23_staging_synthetic_provenance(id) ON DELETE RESTRICT,
  claim_id uuid NOT NULL,
  validation_run_id uuid NOT NULL,
  source_claim_version integer NOT NULL CHECK (source_claim_version >= 0),
  ready_claim_version integer NOT NULL CHECK (ready_claim_version > 0),
  run_input_hash text NOT NULL CHECK (run_input_hash ~ '^[0-9a-f]{64}$'),
  content_fingerprint text NOT NULL CHECK (content_fingerprint ~ '^[0-9a-f]{64}$'),
  bound_at timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX m23_staging_synthetic_validation_run_uq
  ON m23_staging_synthetic_validation_binding (validation_run_id);--> statement-breakpoint
CREATE INDEX m23_staging_synthetic_validation_claim_idx
  ON m23_staging_synthetic_validation_binding (organization_id, claim_id, bound_at);--> statement-breakpoint
ALTER TABLE m23_staging_synthetic_validation_binding ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE m23_staging_synthetic_validation_binding FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY m23_staging_synthetic_validation_app
  ON m23_staging_synthetic_validation_binding FOR SELECT TO chartwarden_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_synthetic_validation_insert
  ON m23_staging_synthetic_validation_binding FOR INSERT TO chartwarden_app
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT ON m23_staging_synthetic_validation_binding TO chartwarden_app;--> statement-breakpoint
GRANT SELECT ON m23_staging_synthetic_validation_binding TO m23_staging_synthetic_bootstrap;--> statement-breakpoint

CREATE FUNCTION guard_m23_staging_synthetic_validation_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_provenance m23_staging_synthetic_provenance%ROWTYPE;
  v_claim claim%ROWTYPE;
  v_run validation_run%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' OR current_user <> 'chartwarden_app' THEN
    RAISE EXCEPTION 'synthetic validation binding is append-only and service-owned';
  END IF;
  SELECT * INTO v_provenance FROM m23_staging_synthetic_provenance
    WHERE id = NEW.provenance_id AND organization_id = NEW.organization_id;
  SELECT * INTO v_claim FROM claim WHERE id = NEW.claim_id;
  SELECT * INTO v_run FROM validation_run WHERE id = NEW.validation_run_id;
  IF NOT FOUND OR v_provenance.id IS NULL OR v_claim.id IS NULL OR v_run.id IS NULL
     OR NOT m23_staging_database_matches(v_provenance.deployment_id)
     OR v_provenance.revoked_at IS NOT NULL OR v_provenance.expires_at <= now()
     OR v_provenance.content_fingerprint <> NEW.content_fingerprint
     OR v_provenance.claim_id <> NEW.claim_id
     OR v_provenance.organization_id <> NEW.organization_id
     OR v_provenance.claim_version <> NEW.source_claim_version
     OR v_claim.organization_id <> NEW.organization_id OR v_claim.state <> 'READY'
     OR v_claim.provider_entity_id <> v_provenance.provider_entity_id
     OR v_claim.patient_id <> v_provenance.patient_id
     OR v_claim.admission_id <> v_provenance.admission_id
     OR v_claim.service_from <> v_provenance.service_from
     OR v_claim.service_to <> v_provenance.service_to
     OR v_claim.version <> NEW.ready_claim_version
     OR v_claim.latest_validation_run_id <> NEW.validation_run_id
     OR v_run.organization_id <> NEW.organization_id OR v_run.claim_id <> NEW.claim_id
     OR v_run.outcome NOT IN ('all_pass','ready_for_submission')
     OR v_run.evidence_provenance <> 'synthetic_test'
     OR v_run.run_input_hash <> NEW.run_input_hash THEN
    RAISE EXCEPTION 'synthetic validation binding does not match current successful claim validation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_m23_staging_synthetic_validation_binding
  BEFORE INSERT OR UPDATE OR DELETE ON m23_staging_synthetic_validation_binding
  FOR EACH ROW EXECUTE FUNCTION guard_m23_staging_synthetic_validation_binding();--> statement-breakpoint

CREATE FUNCTION audit_m23_staging_synthetic_validation_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type,
    resource_kind, resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class)
  VALUES (NEW.organization_id,
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    (CASE WHEN NULLIF(current_setting('app.user_id', true), '') IS NULL
      THEN 'system' ELSE 'user' END)::audit_actor_kind,
    'm23.staging_synthetic_validation.bound', 'm23_staging_synthetic_validation_binding', NEW.id,
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', NULL, NULL,
    jsonb_build_object('claim_id', NEW.claim_id, 'validation_run_id', NEW.validation_run_id,
      'provenance_id', NEW.provenance_id, 'run_input_hash', NEW.run_input_hash,
      'content_fingerprint', NEW.content_fingerprint, 'ready_claim_version', NEW.ready_claim_version),
    'compliance');
  RETURN NEW;
END $$;--> statement-breakpoint
ALTER FUNCTION audit_m23_staging_synthetic_validation_binding() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER trg_audit_m23_staging_synthetic_validation_binding
  AFTER INSERT ON m23_staging_synthetic_validation_binding
  FOR EACH ROW EXECUTE FUNCTION audit_m23_staging_synthetic_validation_binding();--> statement-breakpoint

CREATE FUNCTION guard_m23_synthetic_validation_provenance() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.evidence_provenance NOT IN ('ordinary','synthetic_test') THEN
    RAISE EXCEPTION 'validation evidence provenance is not recognized';
  END IF;
  IF TG_OP <> 'INSERT' AND NEW.evidence_provenance IS DISTINCT FROM OLD.evidence_provenance THEN
    RAISE EXCEPTION 'validation evidence provenance is immutable';
  END IF;
  IF NEW.evidence_provenance = 'synthetic_test'
     AND NOT m23_s2q_disposable_stedi_context()
     AND NOT EXISTS (
       SELECT 1 FROM m23_staging_synthetic_provenance p
       JOIN claim c ON c.id = NEW.claim_id
       WHERE p.organization_id = NEW.organization_id AND p.claim_id = NEW.claim_id
         AND p.claim_version = c.version AND p.revoked_at IS NULL AND p.expires_at > now()
         AND m23_staging_database_matches(p.deployment_id)
     ) THEN
    RAISE EXCEPTION 'synthetic validation evidence requires an active isolated provenance record';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_m23_synthetic_validation_provenance
  BEFORE INSERT OR UPDATE ON validation_run
  FOR EACH ROW EXECUTE FUNCTION guard_m23_synthetic_validation_provenance();--> statement-breakpoint

CREATE FUNCTION guard_m23_staging_synthetic_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_synthetic_validation boolean;
BEGIN
  IF NEW.claim_id IS NULL THEN RETURN NEW; END IF;
  SELECT EXISTS (
    SELECT 1 FROM claim c JOIN validation_run r ON r.id = c.latest_validation_run_id
    WHERE c.id = NEW.claim_id AND c.organization_id = NEW.organization_id
      AND r.evidence_provenance = 'synthetic_test'
  ) INTO v_synthetic_validation;
  IF NOT v_synthetic_validation THEN RETURN NEW; END IF;

  IF NEW.clearinghouse_vendor = 'stedi' AND NEW.clearinghouse_mode = 'test'
     AND m23_s2q_disposable_stedi_context() THEN
    RETURN NEW;
  END IF;
  IF NEW.clearinghouse_vendor = 'stedi' AND NEW.clearinghouse_mode = 'test'
     AND EXISTS (
       SELECT 1 FROM m23_staging_synthetic_validation_binding b
       JOIN m23_staging_synthetic_provenance p ON p.id = b.provenance_id
       JOIN claim c ON c.id = NEW.claim_id
       WHERE b.organization_id = NEW.organization_id AND b.claim_id = NEW.claim_id
         AND b.validation_run_id = c.latest_validation_run_id
         AND b.ready_claim_version = c.version
         AND p.provider_entity_id = NEW.provider_entity_id
         AND p.account_reference = NEW.clearinghouse_account_reference
         AND p.route_fingerprint = NEW.expected_route_fingerprint
         AND p.revoked_at IS NULL AND p.expires_at > now()
         AND m23_staging_database_matches(p.deployment_id)
     ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'synthetic validation evidence cannot authorize this clearinghouse submission';
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_m23_staging_synthetic_submission
  BEFORE INSERT ON claim_submission
  FOR EACH ROW EXECUTE FUNCTION guard_m23_staging_synthetic_submission();
