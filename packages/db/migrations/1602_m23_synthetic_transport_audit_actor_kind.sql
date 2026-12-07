-- compat: expand
-- The local simulation audit trigger must cast its CASE expression to the audit enum.
CREATE OR REPLACE FUNCTION audit_synthetic_claim_transport_authorization() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind, resource_id,
    correlation_id, outcome, severity, before, after, context, retention_class)
  VALUES (NEW.organization_id, NULLIF(current_setting('app.user_id', true), '')::uuid,
    (CASE WHEN NULLIF(current_setting('app.user_id', true), '') IS NULL THEN 'system' ELSE 'user' END)::audit_actor_kind,
    CASE WHEN TG_OP = 'INSERT' THEN 'm23.synthetic_transport.authorized'
      WHEN NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN 'm23.synthetic_transport.revoked'
      ELSE 'm23.synthetic_transport.simulated' END,
    'synthetic_claim_transport_authorization', NEW.id,
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', NULL, NULL,
    jsonb_build_object('claim_id', NEW.claim_id, 'submission_id', NEW.submission_id,
      'operator_membership_id', NEW.operator_membership_id, 'simulated_outcome', NEW.simulated_outcome), 'compliance');
  RETURN NEW;
END $$;
