-- 1628 — M40 restricted synthetic physician-license setup for isolated Stedi staging.
-- compat: expand
--
-- This adds no write authority to chartwarden_app. A separately provisioned staging operator login may
-- SET ROLE to this non-login capability only in the exact disposable/staging database namespace.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'm40_staging_synthetic_bootstrap') THEN
    CREATE ROLE m40_staging_synthetic_bootstrap NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles capability
    WHERE capability.rolname = 'm40_staging_synthetic_bootstrap'
      AND (capability.rolcanlogin OR capability.rolsuper OR capability.rolcreatedb
        OR capability.rolcreaterole OR capability.rolreplication OR capability.rolbypassrls
        OR capability.rolinherit)
  ) THEN
    RAISE EXCEPTION 'm40_staging_synthetic_bootstrap has unsafe role attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members membership
    JOIN pg_roles capability ON capability.oid IN (membership.roleid, membership.member)
    WHERE capability.rolname = 'm40_staging_synthetic_bootstrap'
  ) THEN
    RAISE EXCEPTION 'm40_staging_synthetic_bootstrap has pre-existing memberships';
  END IF;
END $$;--> statement-breakpoint

CREATE POLICY mdm_physician_license_evidence_staging_synthetic_insert
  ON mdm_physician_license_evidence FOR INSERT TO m40_staging_synthetic_bootstrap
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND current_database() ~ '^cw_stedi_test_[a-z0-9][a-z0-9-]{2,39}$'
  );--> statement-breakpoint

GRANT USAGE ON SCHEMA public TO m40_staging_synthetic_bootstrap;--> statement-breakpoint
GRANT INSERT ON mdm_physician_license_evidence TO m40_staging_synthetic_bootstrap;--> statement-breakpoint

CREATE OR REPLACE FUNCTION guard_mdm_physician_license_evidence() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_parent mdm_physician_license_evidence%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user <> 'chartwarden_destruction' THEN
      RAISE EXCEPTION 'physician license evidence may only be deleted by tenant destruction';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (OLD.provenance = 'synthetic_test' AND current_user = 'chartwarden_app')
       OR OLD.verification_status = 'superseded'
       OR NEW.verification_status <> 'superseded'
       OR NEW.superseded_at IS NULL
       OR NEW.superseded_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid
       OR (to_jsonb(NEW) - ARRAY['verification_status','superseded_at','superseded_by'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['verification_status','superseded_at','superseded_by']) THEN
      RAISE EXCEPTION 'physician license evidence is immutable except for one supersession transition';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.recorded_by IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'physician license evidence actor does not match the transaction actor';
  END IF;
  IF NEW.provenance = 'synthetic_test' AND current_user = 'chartwarden_app' THEN
    RAISE EXCEPTION 'synthetic physician license evidence may only be provisioned in isolated test setup';
  END IF;
  IF current_user = 'm40_staging_synthetic_bootstrap'
     AND (current_database() !~ '^cw_stedi_test_[a-z0-9][a-z0-9-]{2,39}$'
       OR NEW.verification_status <> 'synthetic_test'
       OR NEW.provenance <> 'synthetic_test'
       OR NEW.evidence_source_type <> 'synthetic_test_fixture'
       OR NEW.verified_at IS NOT NULL OR NEW.verified_by IS NOT NULL
       OR NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL
       OR NEW.superseded_at IS NOT NULL OR NEW.superseded_by IS NOT NULL
       OR NEW.supersedes_evidence_id IS NOT NULL) THEN
    RAISE EXCEPTION 'staging M40 capability may insert synthetic test evidence only';
  END IF;
  IF NEW.verification_status = 'verified'
     AND NEW.verified_by IS DISTINCT FROM NEW.recorded_by THEN
    RAISE EXCEPTION 'physician license verifier must be the recording actor';
  END IF;
  IF NEW.verification_status = 'revoked'
     AND NEW.revoked_by IS DISTINCT FROM NEW.recorded_by THEN
    RAISE EXCEPTION 'physician license revoker must be the recording actor';
  END IF;

  IF NEW.supersedes_evidence_id IS NOT NULL THEN
    SELECT * INTO v_parent
      FROM mdm_physician_license_evidence
      WHERE id = NEW.supersedes_evidence_id
      FOR UPDATE;
    IF NOT FOUND
       OR v_parent.organization_id <> NEW.organization_id
       OR v_parent.canonical_physician_id <> NEW.canonical_physician_id
       OR v_parent.license_state <> NEW.license_state
       OR v_parent.provenance <> NEW.provenance
       OR v_parent.verification_status = 'superseded' THEN
      RAISE EXCEPTION 'physician license evidence predecessor is not current in the same scope';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
