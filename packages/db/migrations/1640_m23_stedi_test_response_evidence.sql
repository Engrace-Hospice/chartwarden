-- compat: expand
-- Exact synchronous Stedi Test response body, encrypted under the tenant ring and bound to the upload grant.
CREATE TABLE stedi_test_submission_response (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  provider_entity_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  submission_id uuid NOT NULL REFERENCES claim_submission(id) ON DELETE RESTRICT,
  authorization_id uuid NOT NULL REFERENCES synthetic_claim_transport_authorization(id) ON DELETE RESTRICT,
  account_reference text NOT NULL,
  credential_reference text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  response_sha256 text NOT NULL CHECK (response_sha256 ~ '^[0-9a-f]{64}$'),
  response_ciphertext bytea NOT NULL,
  encryption_key_version text NOT NULL,
  plaintext_byte_length integer NOT NULL CHECK (plaintext_byte_length > 0),
  http_status integer NOT NULL CHECK (http_status BETWEEN 100 AND 599),
  initial_ack_state text NOT NULL CHECK (initial_ack_state IN ('accepted','rejected','unverified')),
  vendor_submission_id text,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stedi_test_response_org_id_uq UNIQUE (organization_id, id),
  CONSTRAINT stedi_test_response_submission_uq UNIQUE (submission_id)
);
ALTER TABLE stedi_test_submission_response ENABLE ROW LEVEL SECURITY;
ALTER TABLE stedi_test_submission_response FORCE ROW LEVEL SECURITY;
CREATE POLICY stedi_test_submission_response_org ON stedi_test_submission_response
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON stedi_test_submission_response TO chartwarden_app;

CREATE FUNCTION guard_stedi_test_submission_response() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Stedi Test response is immutable'; END IF;
  IF current_database() <> 'bilch2r1' OR NOT EXISTS (
    SELECT 1 FROM synthetic_claim_transport_authorization a
    JOIN stedi_test_submission_artifact f ON f.authorization_id = a.id
    WHERE a.id = NEW.authorization_id AND a.transport_mode = 'stedi_test'
      AND a.organization_id = NEW.organization_id AND a.provider_entity_id = NEW.provider_entity_id
      AND a.claim_id = NEW.claim_id AND a.submission_id = NEW.submission_id
      AND a.account_reference = NEW.account_reference
      AND a.credential_reference = NEW.credential_reference
      AND a.artifact_sha256 = NEW.request_sha256
      AND f.submission_id = NEW.submission_id AND f.artifact_sha256 = NEW.request_sha256
  ) THEN RAISE EXCEPTION 'Stedi Test response attribution is invalid'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_guard_stedi_test_submission_response
  BEFORE INSERT OR UPDATE OR DELETE ON stedi_test_submission_response
  FOR EACH ROW EXECUTE FUNCTION guard_stedi_test_submission_response();

CREATE FUNCTION audit_stedi_test_submission_response() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type,
    resource_kind, resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class)
  VALUES (NEW.organization_id, NULL, 'system',
    'm23.stedi_test_submission_response.captured', 'stedi_test_submission_response',
    NEW.id, 'm23-stedi-test-response:' || NEW.submission_id::text,
    'success', 'info', NULL, NULL,
    jsonb_build_object('claim_id', NEW.claim_id, 'submission_id', NEW.submission_id,
      'authorization_id', NEW.authorization_id, 'response_sha256', NEW.response_sha256,
      'initial_ack_state', NEW.initial_ack_state), 'compliance');
  RETURN NEW;
END $$;
ALTER FUNCTION audit_stedi_test_submission_response() OWNER TO chartwarden_audit_writer;
CREATE TRIGGER trg_audit_stedi_test_submission_response
  AFTER INSERT ON stedi_test_submission_response
  FOR EACH ROW EXECUTE FUNCTION audit_stedi_test_submission_response();
