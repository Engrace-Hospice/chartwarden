-- compat: expand
-- M23: reserve an immutable synthetic staging identity before patient/admission/claim IDs exist.
-- Only the separately provisioned M23 staging bootstrap capability can write bindings. The
-- ordinary application role receives organization-scoped reads only.

CREATE TABLE m23_staging_preparation_reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deployment_id text NOT NULL CHECK (deployment_id ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  provider_entity_id uuid NOT NULL,
  fixture_id text NOT NULL CHECK (fixture_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  operator_user_id uuid NOT NULL,
  operator_membership_id uuid NOT NULL,
  election_effective_date date NOT NULL,
  service_from date NOT NULL,
  service_to date NOT NULL,
  account_reference text NOT NULL CHECK (account_reference ~ '^stedi:credential-sha256:[0-9a-f]{64}$'),
  credential_reference text NOT NULL CHECK (credential_reference = 'chartwarden-stedi-api-key'),
  credential_fingerprint text NOT NULL CHECK (credential_fingerprint ~ '^[0-9a-f]{64}$'),
  credential_fingerprint_key_id text NOT NULL CHECK (credential_fingerprint_key_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  route_fingerprint text CHECK (route_fingerprint IS NULL OR route_fingerprint ~ '^[0-9a-f]{64}$'),
  referral_external_id text NOT NULL,
  patient_id uuid,
  admission_id uuid,
  claim_id uuid,
  state text NOT NULL DEFAULT 'reserved'
    CHECK (state IN ('reserved','patient_bound','admission_bound','claim_bound','completed','failed','expired','revoked')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by_user_id uuid,
  revocation_reason text,
  failure_code text,
  audit_correlation_id text NOT NULL,
  CONSTRAINT m23_staging_preparation_window_ck CHECK (service_from <= service_to),
  CONSTRAINT m23_staging_preparation_state_binding_ck CHECK (
    (state IN ('reserved','failed') AND
      (admission_id IS NULL OR patient_id IS NOT NULL) AND
      (claim_id IS NULL OR admission_id IS NOT NULL))
    OR (state = 'patient_bound' AND patient_id IS NOT NULL AND admission_id IS NULL AND claim_id IS NULL)
    OR (state = 'admission_bound' AND patient_id IS NOT NULL AND admission_id IS NOT NULL AND claim_id IS NULL)
    OR (state IN ('claim_bound','completed') AND patient_id IS NOT NULL AND admission_id IS NOT NULL AND claim_id IS NOT NULL)
    OR (state = 'expired' AND expires_at <= updated_at AND
      (admission_id IS NULL OR patient_id IS NOT NULL) AND (claim_id IS NULL OR admission_id IS NOT NULL))
    OR (state = 'revoked' AND
      (admission_id IS NULL OR patient_id IS NOT NULL) AND (claim_id IS NULL OR admission_id IS NOT NULL))
  ),
  CONSTRAINT m23_staging_preparation_revocation_ck CHECK (
    (state = 'revoked') = (revoked_at IS NOT NULL AND revoked_by_user_id IS NOT NULL AND revocation_reason IS NOT NULL)
  ),
  CONSTRAINT m23_staging_preparation_referral_ck CHECK (referral_external_id = 'stedi-staging:' || id::text)
);--> statement-breakpoint

CREATE UNIQUE INDEX m23_staging_preparation_deployment_fixture_uq
  ON m23_staging_preparation_reservation (deployment_id, fixture_id);--> statement-breakpoint
CREATE UNIQUE INDEX m23_staging_preparation_referral_uq
  ON m23_staging_preparation_reservation (organization_id, referral_external_id);--> statement-breakpoint
CREATE UNIQUE INDEX m23_staging_preparation_patient_uq
  ON m23_staging_preparation_reservation (deployment_id, patient_id) WHERE patient_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX m23_staging_preparation_admission_uq
  ON m23_staging_preparation_reservation (deployment_id, admission_id) WHERE admission_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX m23_staging_preparation_claim_uq
  ON m23_staging_preparation_reservation (deployment_id, claim_id) WHERE claim_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX m23_staging_preparation_scope_idx
  ON m23_staging_preparation_reservation (organization_id, provider_entity_id, state);--> statement-breakpoint

ALTER TABLE m23_staging_preparation_reservation ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE m23_staging_preparation_reservation FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY m23_staging_preparation_app_read
  ON m23_staging_preparation_reservation FOR SELECT TO chartwarden_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_preparation_bootstrap
  ON m23_staging_preparation_reservation FOR ALL TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT ON m23_staging_preparation_reservation TO chartwarden_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON m23_staging_preparation_reservation TO m23_staging_synthetic_bootstrap;--> statement-breakpoint

-- The capability can prove only the domain-owned correlations needed to bind generated IDs. It receives no
-- patient content, clinical documents, election details, or other domain write authority.
CREATE POLICY m23_staging_preparation_referral_read
  ON referral FOR SELECT TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_preparation_patient_read
  ON patient FOR SELECT TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_preparation_admission_read
  ON admission FOR SELECT TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_staging_preparation_claim_read
  ON claim FOR SELECT TO m23_staging_synthetic_bootstrap
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT (id, organization_id, provider_entity_id, patient_id, external_referral_id,
              converted_admission_id)
  ON referral TO m23_staging_synthetic_bootstrap;--> statement-breakpoint
GRANT SELECT (id, organization_id, provider_entity_id)
  ON patient TO m23_staging_synthetic_bootstrap;--> statement-breakpoint
GRANT SELECT (id, organization_id, provider_entity_id, patient_id, referral_id)
  ON admission TO m23_staging_synthetic_bootstrap;--> statement-breakpoint
GRANT SELECT (id, organization_id, provider_entity_id, patient_id, admission_id, service_from,
              service_to, created_by_membership_id, created_at)
  ON claim TO m23_staging_synthetic_bootstrap;--> statement-breakpoint

CREATE FUNCTION guard_m23_staging_preparation_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_referral_id uuid;
  v_referral_patient_id uuid;
  v_referral_provider_id uuid;
  v_referral_admission_id uuid;
  v_patient_id uuid;
  v_patient_provider_id uuid;
  v_admission_patient_id uuid;
  v_admission_provider_id uuid;
  v_admission_referral_id uuid;
  v_claim_provider_id uuid;
  v_claim_patient_id uuid;
  v_claim_admission_id uuid;
  v_claim_service_from date;
  v_claim_service_to date;
  v_claim_membership_id uuid;
  v_claim_created_at timestamptz;
BEGIN
  IF TG_OP = 'DELETE' OR current_user <> 'm23_staging_synthetic_bootstrap'
     OR NOT m23_staging_database_matches(NEW.deployment_id) THEN
    RAISE EXCEPTION 'staging preparation reservation requires the isolated M23 bootstrap capability';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'reserved' OR NEW.patient_id IS NOT NULL OR NEW.admission_id IS NOT NULL
       OR NEW.claim_id IS NOT NULL OR NEW.route_fingerprint IS NOT NULL
       OR NEW.operator_user_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
       OR NEW.created_at > now() + interval '1 minute'
       OR NEW.expires_at <= now() OR NEW.expires_at > NEW.created_at + interval '24 hours'
       OR NEW.revoked_at IS NOT NULL OR NEW.revoked_by_user_id IS NOT NULL
       OR NEW.revocation_reason IS NOT NULL THEN
      RAISE EXCEPTION 'staging preparation reservation initial identity is invalid';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.deployment_id IS DISTINCT FROM OLD.deployment_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.provider_entity_id IS DISTINCT FROM OLD.provider_entity_id
     OR NEW.fixture_id IS DISTINCT FROM OLD.fixture_id
     OR NEW.operator_user_id IS DISTINCT FROM OLD.operator_user_id
     OR NEW.operator_membership_id IS DISTINCT FROM OLD.operator_membership_id
     OR NEW.election_effective_date IS DISTINCT FROM OLD.election_effective_date
     OR NEW.service_from IS DISTINCT FROM OLD.service_from
     OR NEW.service_to IS DISTINCT FROM OLD.service_to
     OR NEW.account_reference IS DISTINCT FROM OLD.account_reference
     OR NEW.credential_reference IS DISTINCT FROM OLD.credential_reference
     OR NEW.credential_fingerprint IS DISTINCT FROM OLD.credential_fingerprint
     OR NEW.credential_fingerprint_key_id IS DISTINCT FROM OLD.credential_fingerprint_key_id
     OR NEW.referral_external_id IS DISTINCT FROM OLD.referral_external_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.audit_correlation_id IS DISTINCT FROM OLD.audit_correlation_id
     OR NEW.version <> OLD.version + 1
     OR NEW.operator_user_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
     OR OLD.state IN ('expired','revoked')
     OR (OLD.state = 'completed' AND NEW.state <> 'revoked') THEN
    RAISE EXCEPTION 'staging preparation reservation identity is immutable or terminal';
  END IF;

  IF OLD.patient_id IS NOT NULL AND NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR OLD.admission_id IS NOT NULL AND NEW.admission_id IS DISTINCT FROM OLD.admission_id
     OR OLD.claim_id IS NOT NULL AND NEW.claim_id IS DISTINCT FROM OLD.claim_id
     OR (OLD.route_fingerprint IS NOT NULL AND NEW.route_fingerprint IS DISTINCT FROM OLD.route_fingerprint) THEN
    RAISE EXCEPTION 'staging preparation resource bindings are immutable';
  END IF;

  IF NEW.state = 'patient_bound' AND OLD.state IN ('reserved','failed')
     AND (OLD.patient_id IS NULL OR (OLD.state = 'failed' AND OLD.patient_id = NEW.patient_id))
     AND NEW.patient_id IS NOT NULL
     AND NEW.admission_id IS NULL AND NEW.claim_id IS NULL THEN
    SELECT id, patient_id, provider_entity_id INTO v_referral_id, v_referral_patient_id, v_referral_provider_id
      FROM referral
     WHERE organization_id = NEW.organization_id AND external_referral_id = NEW.referral_external_id;
    SELECT id, provider_entity_id INTO v_patient_id, v_patient_provider_id
      FROM patient
     WHERE organization_id = NEW.organization_id AND id = NEW.patient_id;
    IF v_referral_id IS NULL OR v_referral_patient_id IS DISTINCT FROM NEW.patient_id
       OR (v_referral_provider_id IS NOT NULL AND v_referral_provider_id <> NEW.provider_entity_id)
       OR v_patient_id IS NULL OR v_patient_provider_id IS DISTINCT FROM NEW.provider_entity_id THEN
      RAISE EXCEPTION 'staging patient binding does not match the reserved M6 referral and M5 patient';
    END IF;
  ELSIF NEW.state = 'admission_bound' AND OLD.state IN ('patient_bound','failed')
     AND OLD.patient_id IS NOT NULL AND NEW.patient_id = OLD.patient_id
     AND (OLD.admission_id IS NULL OR (OLD.state = 'failed' AND OLD.admission_id = NEW.admission_id))
     AND NEW.admission_id IS NOT NULL AND NEW.claim_id IS NULL THEN
    SELECT id, patient_id, provider_entity_id, converted_admission_id
      INTO v_referral_id, v_referral_patient_id, v_referral_provider_id, v_referral_admission_id
      FROM referral
     WHERE organization_id = NEW.organization_id AND external_referral_id = NEW.referral_external_id;
    SELECT patient_id, provider_entity_id, referral_id
      INTO v_admission_patient_id, v_admission_provider_id, v_admission_referral_id
      FROM admission
     WHERE organization_id = NEW.organization_id AND id = NEW.admission_id;
    IF v_referral_id IS NULL OR v_referral_patient_id <> NEW.patient_id
       OR (v_referral_provider_id IS NOT NULL AND v_referral_provider_id <> NEW.provider_entity_id)
       OR v_referral_admission_id IS DISTINCT FROM NEW.admission_id
       OR v_admission_referral_id IS DISTINCT FROM v_referral_id
       OR v_admission_patient_id IS DISTINCT FROM NEW.patient_id
       OR v_admission_provider_id IS DISTINCT FROM NEW.provider_entity_id THEN
      RAISE EXCEPTION 'staging admission binding does not match the reserved M6 referral and provider';
    END IF;
  ELSIF NEW.state = 'claim_bound' AND OLD.state IN ('admission_bound','failed')
     AND OLD.patient_id IS NOT NULL AND NEW.patient_id = OLD.patient_id
     AND OLD.admission_id IS NOT NULL AND NEW.admission_id = OLD.admission_id
     AND (OLD.claim_id IS NULL OR (OLD.state = 'failed' AND OLD.claim_id = NEW.claim_id))
     AND NEW.claim_id IS NOT NULL THEN
    SELECT provider_entity_id, patient_id, admission_id, service_from, service_to,
           created_by_membership_id, created_at
      INTO v_claim_provider_id, v_claim_patient_id, v_claim_admission_id, v_claim_service_from,
           v_claim_service_to, v_claim_membership_id, v_claim_created_at
      FROM claim
     WHERE organization_id = NEW.organization_id AND id = NEW.claim_id;
    IF v_claim_provider_id IS NULL OR v_claim_provider_id <> NEW.provider_entity_id
       OR v_claim_patient_id <> NEW.patient_id OR v_claim_admission_id <> NEW.admission_id
       OR v_claim_service_from <> NEW.service_from OR v_claim_service_to <> NEW.service_to
       OR v_claim_membership_id <> NEW.operator_membership_id
       OR v_claim_created_at < NEW.created_at THEN
      RAISE EXCEPTION 'staging claim binding does not match the reserved M23 assembly scope';
    END IF;
  ELSIF NEW.state = 'completed' AND OLD.state = 'claim_bound'
     AND NEW.patient_id = OLD.patient_id AND NEW.admission_id = OLD.admission_id
     AND NEW.claim_id = OLD.claim_id AND OLD.route_fingerprint IS NULL
     AND NEW.route_fingerprint IS NOT NULL THEN
    NULL;
  ELSIF NEW.state = 'failed' AND OLD.state NOT IN ('completed','expired','revoked') THEN
    NULL;
  ELSIF NEW.state = 'expired' AND OLD.state NOT IN ('completed','revoked') AND NEW.expires_at <= now() THEN
    NULL;
  ELSIF NEW.state = 'revoked' AND OLD.state NOT IN ('expired','revoked')
     AND NEW.revoked_by_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
     AND NEW.revocation_reason IS NOT NULL AND length(trim(NEW.revocation_reason)) BETWEEN 8 AND 500 THEN
    NEW.revoked_at := COALESCE(NEW.revoked_at, now());
  ELSE
    RAISE EXCEPTION 'staging preparation reservation transition is invalid';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_m23_staging_preparation_reservation
  BEFORE INSERT OR UPDATE OR DELETE ON m23_staging_preparation_reservation
  FOR EACH ROW EXECUTE FUNCTION guard_m23_staging_preparation_reservation();--> statement-breakpoint

CREATE FUNCTION audit_m23_staging_preparation_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type,
    resource_kind, resource_id, correlation_id, outcome, severity, before, after, context, retention_class)
  VALUES (COALESCE(NEW.organization_id, OLD.organization_id), v_actor,
    CASE WHEN v_actor IS NULL THEN 'system'::audit_actor_kind ELSE 'user'::audit_actor_kind END,
    CASE WHEN TG_OP = 'INSERT' THEN 'm23.staging_preparation.reserved'
      ELSE 'm23.staging_preparation.' || NEW.state END,
    'm23_staging_preparation_reservation', COALESCE(NEW.id, OLD.id),
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', NULL, NULL,
    jsonb_build_object('deployment_id', COALESCE(NEW.deployment_id, OLD.deployment_id),
      'fixture_id', COALESCE(NEW.fixture_id, OLD.fixture_id),
      'state', NEW.state,
      'patient_id', NEW.patient_id, 'admission_id', NEW.admission_id, 'claim_id', NEW.claim_id,
      'version', NEW.version), 'compliance');
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
ALTER FUNCTION audit_m23_staging_preparation_reservation() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER trg_audit_m23_staging_preparation_reservation
  AFTER INSERT OR UPDATE ON m23_staging_preparation_reservation
  FOR EACH ROW EXECUTE FUNCTION audit_m23_staging_preparation_reservation();
