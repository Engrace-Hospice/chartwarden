-- compat: expand
-- Keep the isolated simulation guard aligned with canonical org-scoped RLS.
CREATE OR REPLACE FUNCTION guard_synthetic_claim_transport_authorization() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'synthetic transport authorizations cannot be deleted';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'revoked_at' - 'simulated_outcome' - 'simulated_response_id' - 'completed_at')
      IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'simulated_outcome' - 'simulated_response_id' - 'completed_at')
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
      OR (OLD.simulated_outcome IS NOT NULL AND NEW.simulated_outcome IS DISTINCT FROM OLD.simulated_outcome)
      OR (OLD.completed_at IS NOT NULL AND NEW.completed_at IS DISTINCT FROM OLD.completed_at)
      OR (NEW.simulated_outcome IS NOT NULL AND NEW.revoked_at IS NOT NULL)
    THEN RAISE EXCEPTION 'synthetic transport authorization identity or result is immutable'; END IF;
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at AND EXISTS (
      SELECT 1 FROM claim_submission s
      WHERE s.id = OLD.submission_id AND s.dispatch_state <> 'pending'
    ) THEN RAISE EXCEPTION 'a dispatched synthetic authorization cannot be revoked'; END IF;
    RETURN NEW;
  END IF;
  IF current_database() <> 'bilch1t' OR NOT EXISTS (
    SELECT 1 FROM organization o JOIN tenant_account t ON t.organization_id = o.id
    WHERE o.id = NEW.organization_id AND o.slug = 'claimmd-test-hospice'
      AND o.status = 'created' AND t.status = 'onboarding' AND t.activated_at IS NULL
  ) THEN RAISE EXCEPTION 'synthetic transport is restricted to the private qualification tenant'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM claim c JOIN claim_submission s ON s.claim_id = c.id
    WHERE c.id = NEW.claim_id AND c.organization_id = NEW.organization_id
      AND c.provider_entity_id = NEW.provider_entity_id AND c.version = NEW.claim_version
      AND s.id = NEW.submission_id AND s.organization_id = NEW.organization_id
      AND s.provider_entity_id = NEW.provider_entity_id AND s.kind = 'claim_837i'
      AND s.outcome = 'queued' AND s.dispatch_state = 'pending'
      AND s.clearinghouse_vendor = 'claimmd' AND s.clearinghouse_mode = 'test'
      AND s.clearinghouse_account_reference = NEW.account_reference
      AND s.expected_route_fingerprint = NEW.route_fingerprint
  ) THEN RAISE EXCEPTION 'synthetic transport claim or submission binding does not match'; END IF;
  IF NEW.artifact_reference <> 'synthetic-render:' || NEW.submission_id::text || ':' || NEW.artifact_sha256 THEN
    RAISE EXCEPTION 'synthetic transport artifact identity does not match its submission and digest';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM membership m JOIN "user" u ON u.id = m.user_id
    WHERE m.id = NEW.operator_membership_id AND m.organization_id = NEW.organization_id
      AND m.status = 'active' AND u.status = 'active'
      AND u.email LIKE '%@claimmd-test.example.test'
  ) THEN RAISE EXCEPTION 'synthetic transport operator is not an active test member'; END IF;
  RETURN NEW;
END $$;
