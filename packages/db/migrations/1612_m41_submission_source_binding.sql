-- compat: expand
-- Preserve the account and mode that actually sent an M41 claim. Historical rows remain unattributed (NULL).
ALTER TABLE commercial_submission
  ADD COLUMN clearinghouse_account_reference text,
  ADD COLUMN clearinghouse_usage text;
--> statement-breakpoint
GRANT UPDATE (clearinghouse_account_reference, clearinghouse_usage)
  ON commercial_submission TO chartwarden_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_commercial_submission_source_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.clearinghouse_usage IS NOT NULL
     AND NEW.clearinghouse_usage NOT IN ('test', 'production') THEN
    RAISE EXCEPTION 'commercial submission source mode is invalid';
  END IF;
  IF NEW.clearinghouse_account_reference IS NOT NULL AND NEW.clearinghouse_usage IS NULL THEN
    RAISE EXCEPTION 'commercial submission source account requires a source mode';
  END IF;
  IF OLD.clearinghouse_account_reference IS NOT NULL
     AND NEW.clearinghouse_account_reference IS DISTINCT FROM OLD.clearinghouse_account_reference THEN
    RAISE EXCEPTION 'commercial submission source account is immutable';
  END IF;
  IF OLD.clearinghouse_usage IS NOT NULL
     AND NEW.clearinghouse_usage IS DISTINCT FROM OLD.clearinghouse_usage THEN
    RAISE EXCEPTION 'commercial submission source mode is immutable';
  END IF;
  IF OLD.payload_hash IS NOT NULL AND (
    (OLD.clearinghouse_account_reference IS NULL AND NEW.clearinghouse_account_reference IS NOT NULL)
    OR (OLD.clearinghouse_usage IS NULL AND NEW.clearinghouse_usage IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'commercial submission source cannot be backfilled after artifact binding';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER commercial_submission_source_binding_guard
  BEFORE UPDATE ON commercial_submission
  FOR EACH ROW EXECUTE FUNCTION guard_commercial_submission_source_binding();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_phi_write_commercial_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_before jsonb; v_after jsonb; v_cols text[] := ARRAY['clearinghouse_account_reference']::text[];
BEGIN
  v_before := CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN audit_scrub(to_jsonb(OLD), v_cols) ELSE NULL END;
  v_after := CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN audit_scrub(to_jsonb(NEW), v_cols) ELSE NULL END;
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind, resource_id, correlation_id, outcome, severity, before, after, context, retention_class)
  VALUES (COALESCE(NEW.organization_id, OLD.organization_id), NULLIF(current_setting('app.user_id', true), '')::uuid, 'system', 'commercial_submission.' || lower(TG_OP), 'commercial_submission', COALESCE(NEW.id, OLD.id), COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'), 'success', 'info', v_before, v_after, jsonb_build_object('provider_entity_id', NULLIF(current_setting('app.provider_entity_id', true), '')), 'compliance');
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
ALTER FUNCTION audit_phi_write_commercial_submission() OWNER TO chartwarden_audit_writer;
--> statement-breakpoint
-- Fix the immediately preceding M23 test-authorization audit trigger's definer path without changing its behavior.
ALTER FUNCTION audit_synthetic_claim_transport_authorization()
  SET search_path = pg_catalog, public, pg_temp;
