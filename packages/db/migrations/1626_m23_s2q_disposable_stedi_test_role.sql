-- compat: expand
-- S2Q: permit an explicitly DBA-provisioned, disposable Stedi Test fixture without changing
-- the protected bilch2r1 authorization path. This migration never grants the role to an app role.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'm23_s2q_test_dispatch') THEN
    CREATE ROLE m23_s2q_test_dispatch NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
END $$;--> statement-breakpoint
CREATE FUNCTION m23_s2q_disposable_stedi_context() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT current_database() ~ '^s2q_[0-9]{8}_[a-z0-9]{4,16}$'
    AND pg_has_role(current_user, 'm23_s2q_test_dispatch', 'member')
$$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION m23_s2q_disposable_stedi_context() TO chartwarden_app;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles capability
    WHERE capability.rolname = 'm23_s2q_test_dispatch'
      AND (capability.rolcanlogin OR capability.rolsuper OR capability.rolcreatedb
        OR capability.rolcreaterole OR capability.rolreplication OR capability.rolbypassrls
        OR capability.rolinherit)
  ) THEN
    RAISE EXCEPTION 'm23_s2q_test_dispatch has unsafe role attributes; review it before S2Q migration';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members membership
    JOIN pg_roles capability ON capability.oid IN (membership.roleid, membership.member)
    WHERE capability.rolname = 'm23_s2q_test_dispatch'
  ) THEN
    RAISE EXCEPTION 'm23_s2q_test_dispatch has pre-existing memberships; review them before S2Q migration';
  END IF;
END $$;--> statement-breakpoint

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
      AND (
        (NEW.transport_mode IN ('fake', 'claimmd_test')
          AND current_database() = 'bilch1t' AND o.slug = 'claimmd-test-hospice')
        OR (NEW.transport_mode = 'stedi_test' AND o.slug = 'stedi-test-hospice'
          AND (
            current_database() = 'bilch2r1'
            OR (
              m23_s2q_disposable_stedi_context()
            )
          ))
      )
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

CREATE OR REPLACE FUNCTION guard_stedi_test_submission_artifact() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Stedi Test artifact is immutable'; END IF;
  IF (current_database() <> 'bilch2r1' AND NOT m23_s2q_disposable_stedi_context()) OR NOT EXISTS (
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
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_stedi_test_submission_response() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Stedi Test response is immutable'; END IF;
  IF (current_database() <> 'bilch2r1' AND NOT m23_s2q_disposable_stedi_context()) OR NOT EXISTS (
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
