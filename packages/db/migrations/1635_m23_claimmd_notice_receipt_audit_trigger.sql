-- compat: expand
-- M23 — a notice receipt observation has no `notice_kind` column. Use a JSON record lookup in the shared
-- insert-audit trigger so PostgreSQL does not resolve a nonexistent NEW.notice_kind field for receipt rows.
CREATE OR REPLACE FUNCTION audit_phi_write_claimmd_notice_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
DECLARE v_id uuid; v_org uuid; v_context jsonb;
BEGIN
  v_id := COALESCE(NEW.id, OLD.id); v_org := COALESCE(NEW.organization_id, OLD.organization_id);
  v_context := CASE
    WHEN TG_TABLE_NAME = 'claimmd_notice_submission_evidence'
      THEN jsonb_build_object('notice_kind', to_jsonb(NEW)->>'notice_kind')
    ELSE jsonb_build_object('record_kind', 'receipt_observation')
  END;
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind, resource_id, correlation_id,
    outcome, severity, before, after, context, retention_class)
  VALUES (v_org, NULLIF(current_setting('app.user_id',true),'')::uuid, 'system', 'claimmd_notice_submission_evidence.insert',
    TG_TABLE_NAME, v_id, COALESCE(NULLIF(current_setting('app.correlation_id',true),''),'system'), 'success', 'info', NULL,
    audit_scrub(to_jsonb(NEW), ARRAY['billing_tin_ciphertext']), v_context, 'compliance');
  RETURN NEW;
END $fn$;
ALTER FUNCTION audit_phi_write_claimmd_notice_evidence() OWNER TO chartwarden_audit_writer;
