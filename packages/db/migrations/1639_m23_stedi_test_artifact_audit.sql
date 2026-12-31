-- compat: expand
-- Immutable Stedi Test artifact inserts leave an audit row without plaintext or ciphertext.
CREATE FUNCTION audit_stedi_test_submission_artifact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type,
    resource_kind, resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class)
  VALUES (NEW.organization_id, NULLIF(current_setting('app.user_id', true), '')::uuid,
    (CASE WHEN NULLIF(current_setting('app.user_id', true), '') IS NULL
      THEN 'system' ELSE 'user' END)::audit_actor_kind,
    'm23.stedi_test_submission_artifact.reserved', 'stedi_test_submission_artifact',
    NEW.id, COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', NULL, NULL,
    jsonb_build_object('claim_id', NEW.claim_id, 'submission_id', NEW.submission_id,
      'authorization_id', NEW.authorization_id, 'artifact_sha256', NEW.artifact_sha256),
    'compliance');
  RETURN NEW;
END $$;
ALTER FUNCTION audit_stedi_test_submission_artifact() OWNER TO chartwarden_audit_writer;
CREATE TRIGGER trg_audit_stedi_test_submission_artifact
  AFTER INSERT ON stedi_test_submission_artifact
  FOR EACH ROW EXECUTE FUNCTION audit_stedi_test_submission_artifact();
