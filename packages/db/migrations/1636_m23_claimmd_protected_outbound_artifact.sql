-- compat: expand
-- M23 — retain the exact outbound Claim.MD X12 as a tenant-DEK sealed immutable artifact.
-- Existing rows remain readable with NULL; new sends must persist and read back the artifact before transport.
ALTER TABLE claimmd_submission_evidence
  ADD COLUMN payload_ciphertext text;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_phi_write_claimmd_submission_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
DECLARE v_before jsonb; v_after jsonb; v_id uuid; v_org uuid; v_module text;
BEGIN
  v_id := COALESCE(NEW.id, OLD.id);
  v_org := COALESCE(NEW.organization_id, OLD.organization_id);
  IF TG_TABLE_NAME = 'claimmd_submission_evidence' THEN
    v_module := COALESCE(NEW.billing_module, OLD.billing_module);
  ELSIF TG_TABLE_NAME = 'claimmd_submission_line_evidence' THEN
    v_module := 'submission_line_evidence';
  ELSE
    v_module := 'receipt_observation';
  END IF;
  v_before := CASE WHEN TG_OP IN ('UPDATE','DELETE')
    THEN audit_scrub(to_jsonb(OLD), ARRAY['billing_tin_ciphertext','payload_ciphertext']) ELSE NULL END;
  v_after := CASE WHEN TG_OP IN ('INSERT','UPDATE')
    THEN audit_scrub(to_jsonb(NEW), ARRAY['billing_tin_ciphertext','payload_ciphertext']) ELSE NULL END;
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind, resource_id, correlation_id,
    outcome, severity, before, after, context, retention_class)
  VALUES (v_org, NULLIF(current_setting('app.user_id',true),'')::uuid, 'system',
    'claimmd_submission_evidence.'||lower(TG_OP), TG_TABLE_NAME, v_id,
    COALESCE(NULLIF(current_setting('app.correlation_id',true),''),'system'), 'success', 'info',
    v_before, v_after, jsonb_build_object('billing_module', v_module), 'compliance');
  RETURN COALESCE(NEW, OLD);
END $fn$;
--> statement-breakpoint
ALTER FUNCTION audit_phi_write_claimmd_submission_evidence() OWNER TO chartwarden_audit_writer;
