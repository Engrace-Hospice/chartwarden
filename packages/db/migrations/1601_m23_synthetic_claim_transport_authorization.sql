-- compat: expand
-- BIL-CH1T: a disposable, local-only simulation reservation. It cannot authorize a vendor call.
CREATE TABLE synthetic_claim_transport_authorization (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  provider_entity_id uuid NOT NULL,
  -- claim is partitioned; the insert trigger validates claim/org/provider/version as one identity.
  claim_id uuid NOT NULL,
  claim_version integer NOT NULL CHECK (claim_version > 0),
  submission_id uuid NOT NULL UNIQUE REFERENCES claim_submission(id) ON DELETE RESTRICT,
  operator_membership_id uuid NOT NULL,
  account_reference text NOT NULL CHECK (account_reference = 'claimmd-test-main'),
  account_number text NOT NULL CHECK (account_number = '34652'),
  account_usage text NOT NULL CHECK (account_usage = 'test'),
  payer_route text NOT NULL CHECK (payer_route = '02001'),
  route_fingerprint text NOT NULL CHECK (route_fingerprint ~ '^[0-9a-f]{64}$'),
  artifact_reference text NOT NULL CHECK (artifact_reference ~ '^synthetic-render:[0-9a-f-]{36}:[0-9a-f]{64}$'),
  artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
  rendered_at timestamptz NOT NULL,
  interchange_control_number integer NOT NULL CHECK (interchange_control_number BETWEEN 1 AND 999999999),
  valid_until timestamptz NOT NULL,
  revoked_at timestamptz,
  simulated_outcome text CHECK (simulated_outcome IN ('accepted','rejected')),
  simulated_response_id text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT synthetic_claim_transport_org_id_uq UNIQUE (organization_id, id),
  CONSTRAINT synthetic_claim_transport_validity CHECK (valid_until > created_at AND valid_until <= created_at + interval '1 day'),
  CONSTRAINT synthetic_claim_transport_result CHECK (
    (simulated_outcome IS NULL AND simulated_response_id IS NULL AND completed_at IS NULL) OR
    (simulated_outcome IS NOT NULL AND simulated_response_id IS NOT NULL AND completed_at IS NOT NULL)
  )
);
CREATE INDEX synthetic_claim_transport_claim_idx ON synthetic_claim_transport_authorization (organization_id, claim_id);
ALTER TABLE synthetic_claim_transport_authorization ENABLE ROW LEVEL SECURITY;
ALTER TABLE synthetic_claim_transport_authorization FORCE ROW LEVEL SECURITY;
CREATE POLICY synthetic_claim_transport_org ON synthetic_claim_transport_authorization
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON synthetic_claim_transport_authorization TO chartwarden_app;

CREATE FUNCTION guard_synthetic_claim_transport_authorization() RETURNS trigger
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
    IF NEW.simulated_outcome IS DISTINCT FROM OLD.simulated_outcome
       AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    THEN RAISE EXCEPTION 'only the worker system actor may record a simulated response'; END IF;
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       AND NULLIF(current_setting('app.user_id', true), '') IS NULL
    THEN RAISE EXCEPTION 'an authenticated operator must revoke synthetic transport authorization'; END IF;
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
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
      AND m.status = 'active' AND u.status = 'active'
      AND u.email LIKE '%@claimmd-test.example.test'
  ) THEN RAISE EXCEPTION 'synthetic transport operator is not an active test member'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_guard_synthetic_claim_transport_authorization
  BEFORE INSERT OR UPDATE OR DELETE ON synthetic_claim_transport_authorization
  FOR EACH ROW EXECUTE FUNCTION guard_synthetic_claim_transport_authorization();

CREATE FUNCTION audit_synthetic_claim_transport_authorization() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind, resource_id,
    correlation_id, outcome, severity, before, after, context, retention_class)
  VALUES (NEW.organization_id, NULLIF(current_setting('app.user_id', true), '')::uuid,
    CASE WHEN NULLIF(current_setting('app.user_id', true), '') IS NULL THEN 'system' ELSE 'user' END,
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
ALTER FUNCTION audit_synthetic_claim_transport_authorization() OWNER TO chartwarden_audit_writer;
CREATE TRIGGER trg_audit_synthetic_claim_transport_authorization
  AFTER INSERT OR UPDATE ON synthetic_claim_transport_authorization
  FOR EACH ROW EXECUTE FUNCTION audit_synthetic_claim_transport_authorization();
