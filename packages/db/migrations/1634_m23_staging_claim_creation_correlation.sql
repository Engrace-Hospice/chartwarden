-- compat: expand
-- M23: bind a staging reservation to the exact claim created by its assembly transaction.
-- The correlation is optional and cannot authorize submission; ordinary claim assembly omits it.

ALTER TABLE claim
  ADD COLUMN staging_preparation_reservation_id uuid;--> statement-breakpoint

CREATE INDEX claim_staging_preparation_reservation_idx
  ON claim (staging_preparation_reservation_id)
  WHERE staging_preparation_reservation_id IS NOT NULL;--> statement-breakpoint

GRANT SELECT (staging_preparation_reservation_id)
  ON claim TO m23_staging_synthetic_bootstrap;--> statement-breakpoint

CREATE FUNCTION guard_m23_staging_claim_creation_correlation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_deployment_id text;
  v_state text;
  v_organization_id uuid;
  v_provider_entity_id uuid;
  v_patient_id uuid;
  v_admission_id uuid;
  v_service_from date;
  v_service_to date;
  v_membership_id uuid;
  v_operator_user_id uuid;
  v_created_at timestamptz;
  v_expires_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.staging_preparation_reservation_id IS DISTINCT FROM OLD.staging_preparation_reservation_id THEN
      RAISE EXCEPTION 'staging claim creation correlation is immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.staging_preparation_reservation_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF current_user <> 'chartwarden_app'
     OR NULLIF(current_setting('app.org_id', true), '')::uuid IS DISTINCT FROM NEW.organization_id
     OR NULLIF(current_setting('app.user_id', true), '')::uuid IS NULL THEN
    RAISE EXCEPTION 'staging claim correlation requires an organization-scoped M23 assembly';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.staging_preparation_reservation_id::text, 0)
  );

  SELECT deployment_id, state, organization_id, provider_entity_id, patient_id, admission_id,
         service_from, service_to, operator_membership_id, operator_user_id, created_at, expires_at
    INTO v_deployment_id, v_state, v_organization_id, v_provider_entity_id, v_patient_id,
         v_admission_id, v_service_from, v_service_to, v_membership_id, v_operator_user_id,
         v_created_at, v_expires_at
    FROM m23_staging_preparation_reservation
   WHERE id = NEW.staging_preparation_reservation_id
     AND organization_id = NEW.organization_id;

  IF v_deployment_id IS NULL
     OR NOT m23_staging_database_matches(v_deployment_id)
     OR v_state <> 'admission_bound'
     OR v_organization_id IS DISTINCT FROM NEW.organization_id
     OR v_provider_entity_id IS DISTINCT FROM NEW.provider_entity_id
     OR v_patient_id IS DISTINCT FROM NEW.patient_id
     OR v_admission_id IS DISTINCT FROM NEW.admission_id
     OR v_service_from IS DISTINCT FROM NEW.service_from
     OR v_service_to IS DISTINCT FROM NEW.service_to
     OR v_membership_id IS DISTINCT FROM NEW.created_by_membership_id
     OR v_operator_user_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
     OR NEW.created_at < v_created_at
     OR v_expires_at <= now()
     OR NEW.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'claim does not match the active staging preparation reservation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM claim existing
     WHERE existing.organization_id = NEW.organization_id
       AND existing.staging_preparation_reservation_id = NEW.staging_preparation_reservation_id
  ) THEN
    RAISE EXCEPTION 'staging preparation reservation already owns an assembled claim';
  END IF;

  RETURN NEW;
END $$;--> statement-breakpoint

CREATE TRIGGER trg_guard_m23_staging_claim_creation_correlation
  BEFORE INSERT OR UPDATE ON claim
  FOR EACH ROW EXECUTE FUNCTION guard_m23_staging_claim_creation_correlation();
