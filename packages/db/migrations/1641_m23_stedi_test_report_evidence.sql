-- compat: contract
-- Loosens one-response-per-submission uniqueness so immutable later 277CA reports can coexist with the original response.
ALTER TABLE stedi_test_submission_response
  ADD COLUMN response_kind text NOT NULL DEFAULT 'submission_response'
    CHECK (response_kind IN ('submission_response', 'report_277ca'));

ALTER TABLE stedi_test_submission_response
  DROP CONSTRAINT stedi_test_response_submission_uq;
CREATE UNIQUE INDEX stedi_test_response_submission_uq
  ON stedi_test_submission_response (submission_id)
  WHERE response_kind = 'submission_response';
CREATE UNIQUE INDEX stedi_test_response_report_uq
  ON stedi_test_submission_response (submission_id, vendor_submission_id)
  WHERE response_kind = 'report_277ca';

CREATE OR REPLACE FUNCTION guard_stedi_test_submission_response() RETURNS trigger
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
  ) OR (NEW.response_kind = 'report_277ca' AND NEW.vendor_submission_id IS NULL) THEN
    RAISE EXCEPTION 'Stedi Test response attribution is invalid';
  END IF;
  RETURN NEW;
END $$;
