-- compat: contract
-- BIL-CH2-R1: extend the existing local grant only for the isolated Stedi Test database.
-- The Claim.MD grant and its bilch1t restrictions remain unchanged.
ALTER TABLE synthetic_claim_transport_authorization
  ADD COLUMN destination_endpoint text;
ALTER TABLE synthetic_claim_transport_authorization
  DROP CONSTRAINT synthetic_claim_transport_authorization_account_reference_check,
  DROP CONSTRAINT synthetic_claim_transport_authorization_account_number_check,
  DROP CONSTRAINT synthetic_claim_transport_authorization_payer_route_check,
  DROP CONSTRAINT synthetic_claim_transport_authorizatio_artifact_reference_check;
ALTER TABLE synthetic_claim_transport_authorization
  ADD CONSTRAINT synthetic_transport_account_reference_check CHECK (
    (transport_mode IN ('fake', 'claimmd_test') AND account_reference = 'claimmd-test-main') OR
    (transport_mode = 'stedi_test' AND account_reference = 'engrace-hospice-test')
  ),
  ADD CONSTRAINT synthetic_transport_account_number_check CHECK (
    (transport_mode IN ('fake', 'claimmd_test') AND account_number = '34652') OR
    (transport_mode = 'stedi_test' AND account_number ~ '^[A-Z0-9]{1,15}$')
  ),
  ADD CONSTRAINT synthetic_transport_payer_route_check CHECK (
    (transport_mode IN ('fake', 'claimmd_test') AND payer_route = '02001') OR
    (transport_mode = 'stedi_test' AND payer_route ~ '^[A-Z0-9-]{1,30}$')
  ),
  ADD CONSTRAINT synthetic_transport_artifact_reference_check CHECK (
    artifact_reference = 'synthetic-render:' || submission_id::text || ':' || artifact_sha256
  ),
  ADD CONSTRAINT synthetic_transport_endpoint_check CHECK (
    (transport_mode IN ('fake', 'claimmd_test') AND destination_endpoint IS NULL) OR
    (transport_mode = 'stedi_test' AND destination_endpoint =
      'https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission')
  );

CREATE OR REPLACE FUNCTION guard_synthetic_claim_transport_authorization() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'synthetic transport authorizations cannot be deleted'; END IF;
  IF NOT (
    (NEW.transport_mode = 'fake' AND NEW.destination_endpoint IS NULL
      AND NEW.credential_reference IS NULL AND NEW.route_approval_reference IS NULL
      AND NEW.payer_route_id IS NULL AND NEW.test_upload_response_id IS NULL
      AND NEW.test_upload_recorded_at IS NULL)
    OR (NEW.transport_mode = 'claimmd_test' AND NEW.destination_endpoint IS NULL
      AND NEW.payer_route_id IS NOT NULL
      AND COALESCE(NEW.credential_reference ~ '^fixture:[a-zA-Z0-9_-]{1,80}$', false)
      AND COALESCE(NEW.route_approval_reference ~ '^fixture:[a-zA-Z0-9_-]{1,80}$', false)
      AND ((NEW.test_upload_response_id IS NULL AND NEW.test_upload_recorded_at IS NULL)
        OR (NEW.test_upload_response_id IS NOT NULL AND NEW.test_upload_recorded_at IS NOT NULL))
      AND NEW.simulated_outcome IS NULL AND NEW.simulated_response_id IS NULL
      AND NEW.completed_at IS NULL)
    OR (NEW.transport_mode = 'stedi_test' AND NEW.payer_route_id IS NULL
      AND NEW.destination_endpoint =
        'https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission'
      AND COALESCE(NEW.credential_reference ~ '^fixture:[a-zA-Z0-9_-]{1,80}$', false)
      AND COALESCE(NEW.route_approval_reference ~ '^fixture:[a-zA-Z0-9_-]{1,80}$', false)
      AND NEW.test_upload_response_id IS NULL AND NEW.test_upload_recorded_at IS NULL
      AND NEW.simulated_outcome IS NULL AND NEW.simulated_response_id IS NULL
      AND NEW.completed_at IS NULL)
  ) THEN RAISE EXCEPTION 'synthetic transport mode or test result is invalid'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'revoked_at' - 'simulated_outcome' - 'simulated_response_id'
        - 'completed_at' - 'test_upload_response_id' - 'test_upload_recorded_at')
      IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'simulated_outcome' - 'simulated_response_id'
        - 'completed_at' - 'test_upload_response_id' - 'test_upload_recorded_at')
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
      OR (OLD.simulated_outcome IS NOT NULL AND NEW.simulated_outcome IS DISTINCT FROM OLD.simulated_outcome)
      OR (OLD.completed_at IS NOT NULL AND NEW.completed_at IS DISTINCT FROM OLD.completed_at)
      OR (OLD.test_upload_recorded_at IS NOT NULL AND NEW.test_upload_recorded_at IS DISTINCT FROM OLD.test_upload_recorded_at)
      OR (NEW.simulated_outcome IS NOT NULL AND NEW.revoked_at IS NOT NULL)
      OR (NEW.test_upload_recorded_at IS NOT NULL AND NEW.revoked_at IS NOT NULL)
    THEN RAISE EXCEPTION 'synthetic transport authorization identity or result is immutable'; END IF;
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at AND EXISTS (
      SELECT 1 FROM claim_submission s WHERE s.id = OLD.submission_id AND s.dispatch_state <> 'pending'
    ) THEN RAISE EXCEPTION 'a dispatched synthetic authorization cannot be revoked'; END IF;
    IF NEW.test_upload_recorded_at IS DISTINCT FROM OLD.test_upload_recorded_at
       AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    THEN RAISE EXCEPTION 'only the worker system actor may record a test upload'; END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM organization o JOIN tenant_account t ON t.organization_id = o.id
    WHERE o.id = NEW.organization_id AND o.status = 'created'
      AND t.status = 'onboarding' AND t.activated_at IS NULL
      AND ((NEW.transport_mode IN ('fake', 'claimmd_test')
            AND current_database() = 'bilch1t' AND o.slug = 'claimmd-test-hospice')
        OR (NEW.transport_mode = 'stedi_test'
            AND current_database() = 'bilch2r1' AND o.slug = 'stedi-test-hospice'))
  ) THEN RAISE EXCEPTION 'synthetic transport is restricted to its private qualification tenant'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM claim c JOIN claim_submission s ON s.claim_id = c.id
    WHERE c.id = NEW.claim_id AND c.organization_id = NEW.organization_id
      AND c.provider_entity_id = NEW.provider_entity_id AND c.version = NEW.claim_version
      AND s.id = NEW.submission_id AND s.organization_id = NEW.organization_id
      AND s.provider_entity_id = NEW.provider_entity_id AND s.kind = 'claim_837i'
      AND s.outcome = 'queued' AND s.dispatch_state = 'pending'
      AND s.clearinghouse_vendor = CASE WHEN NEW.transport_mode = 'stedi_test' THEN 'stedi' ELSE 'claimmd' END
      AND s.clearinghouse_mode = 'test'
      AND s.clearinghouse_account_reference = NEW.account_reference
      AND s.expected_route_fingerprint = NEW.route_fingerprint
  ) THEN RAISE EXCEPTION 'synthetic transport claim or submission binding does not match'; END IF;
  IF NEW.artifact_reference <> 'synthetic-render:' || NEW.submission_id::text || ':' || NEW.artifact_sha256 THEN
    RAISE EXCEPTION 'synthetic transport artifact identity does not match its submission and digest';
  END IF;
  IF NEW.transport_mode = 'claimmd_test' AND NOT EXISTS (
    SELECT 1 FROM claimmd_medicare_payer_route r JOIN claim c ON c.id = NEW.claim_id
    WHERE r.id = NEW.payer_route_id AND r.organization_id = NEW.organization_id
      AND r.provider_entity_id = NEW.provider_entity_id
      AND r.account_reference = NEW.account_reference AND r.usage = 'test'
      AND r.external_payer_id = NEW.payer_route AND r.transaction_type = '837i'
      AND r.status = 'inactive' AND r.effective_from <= c.service_from
      AND (r.effective_to IS NULL OR r.effective_to >= c.service_to)
  ) THEN RAISE EXCEPTION 'synthetic test route binding is unavailable'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM membership m JOIN "user" u ON u.id = m.user_id
    WHERE m.id = NEW.operator_membership_id AND m.organization_id = NEW.organization_id
      AND m.status = 'active' AND u.status = 'active'
      AND ((NEW.transport_mode IN ('fake', 'claimmd_test')
            AND u.email LIKE '%@claimmd-test.example.test')
        OR (NEW.transport_mode = 'stedi_test'
            AND u.email LIKE '%@stedi-test.example.test'))
  ) THEN RAISE EXCEPTION 'synthetic transport operator is not an active test member'; END IF;
  RETURN NEW;
END $$;

CREATE TABLE stedi_test_submission_artifact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  provider_entity_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  claim_version integer NOT NULL CHECK (claim_version > 0),
  submission_id uuid NOT NULL REFERENCES claim_submission(id) ON DELETE RESTRICT,
  authorization_id uuid NOT NULL REFERENCES synthetic_claim_transport_authorization(id) ON DELETE RESTRICT,
  account_reference text NOT NULL,
  credential_reference text NOT NULL,
  payer_id text NOT NULL,
  destination_endpoint text NOT NULL,
  artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
  artifact_ciphertext bytea NOT NULL,
  encryption_key_version text NOT NULL,
  plaintext_byte_length integer NOT NULL CHECK (plaintext_byte_length > 0),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stedi_test_submission_artifact_org_id_uq UNIQUE (organization_id, id),
  CONSTRAINT stedi_test_submission_artifact_submission_uq UNIQUE (submission_id),
  CONSTRAINT stedi_test_submission_artifact_authorization_uq UNIQUE (authorization_id)
);
CREATE INDEX stedi_test_submission_artifact_claim_idx
  ON stedi_test_submission_artifact (organization_id, provider_entity_id, claim_id);
ALTER TABLE stedi_test_submission_artifact ENABLE ROW LEVEL SECURITY;
ALTER TABLE stedi_test_submission_artifact FORCE ROW LEVEL SECURITY;
CREATE POLICY stedi_test_submission_artifact_org ON stedi_test_submission_artifact
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON stedi_test_submission_artifact TO chartwarden_app;

CREATE FUNCTION guard_stedi_test_submission_artifact() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Stedi Test artifact is immutable'; END IF;
  IF current_database() <> 'bilch2r1' OR NOT EXISTS (
    SELECT 1 FROM synthetic_claim_transport_authorization a
    WHERE a.id = NEW.authorization_id AND a.transport_mode = 'stedi_test'
      AND a.organization_id = NEW.organization_id AND a.provider_entity_id = NEW.provider_entity_id
      AND a.claim_id = NEW.claim_id AND a.claim_version = NEW.claim_version
      AND a.submission_id = NEW.submission_id AND a.account_reference = NEW.account_reference
      AND a.credential_reference = NEW.credential_reference AND a.payer_route = NEW.payer_id
      AND a.destination_endpoint = NEW.destination_endpoint
      AND a.artifact_sha256 = NEW.artifact_sha256 AND a.revoked_at IS NULL
      AND a.valid_until > now()
  ) THEN RAISE EXCEPTION 'Stedi Test artifact authorization binding is invalid'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_guard_stedi_test_submission_artifact
  BEFORE INSERT OR UPDATE OR DELETE ON stedi_test_submission_artifact
  FOR EACH ROW EXECUTE FUNCTION guard_stedi_test_submission_artifact();
