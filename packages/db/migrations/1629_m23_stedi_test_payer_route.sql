-- compat: expand
-- M23: authoritative, Test-only Stedi institutional payer route binding.
-- This is a reviewed routing record, not Medicare enrollment and not permission to dispatch.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint

CREATE TABLE m23_stedi_test_payer_route (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  provider_entity_id uuid NOT NULL,
  payer_id uuid NOT NULL,
  vendor text NOT NULL DEFAULT 'stedi' CHECK (vendor = 'stedi'),
  usage text NOT NULL DEFAULT 'test' CHECK (usage = 'test'),
  transaction_type text NOT NULL DEFAULT '837i' CHECK (transaction_type = '837i'),
  clearinghouse_config_id uuid NOT NULL,
  account_reference text NOT NULL CHECK (account_reference ~ '^stedi:credential-sha256:[0-9a-f]{64}$'),
  credential_reference text NOT NULL CHECK (credential_reference = 'chartwarden-stedi-api-key'),
  credential_fingerprint text NOT NULL CHECK (credential_fingerprint ~ '^[0-9a-f]{64}$'),
  credential_fingerprint_key_id text NOT NULL CHECK (credential_fingerprint_key_id ~ '^[0-9a-f]{16}$'),
  clearinghouse_config_version integer NOT NULL CHECK (clearinghouse_config_version >= 1),
  canonical_x12_payer_id text NOT NULL CHECK (canonical_x12_payer_id ~ '^[A-Za-z0-9._-]{1,40}$'),
  external_payer_id text NOT NULL CHECK (external_payer_id ~ '^[A-Za-z0-9._-]{1,40}$'),
  submitter_id text NOT NULL CHECK (submitter_id ~ '^[A-Za-z0-9._-]{1,15}$'),
  receiver_id text NOT NULL CHECK (receiver_id ~ '^[A-Za-z0-9._-]{1,15}$'),
  receiver_application_code text NOT NULL CHECK (receiver_application_code ~ '^[A-Za-z0-9._-]{2,15}$'),
  edi_profile_version integer NOT NULL CHECK (edi_profile_version >= 1),
  effective_from date NOT NULL,
  effective_to date,
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','disabled','revoked')),
  approval_source text NOT NULL CHECK (approval_source IN ('vendor_written_confirmation','operator_reviewed_test_route')),
  approval_reference text NOT NULL CHECK (approval_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/#-]{2,199}$'),
  approved_by_membership_id uuid NOT NULL,
  approved_at timestamptz NOT NULL,
  revocation_reason_code text,
  revoked_by_membership_id uuid,
  revoked_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT m23_stedi_test_route_config_scope_fk
    FOREIGN KEY (clearinghouse_config_id, organization_id)
    REFERENCES tenant_clearinghouse_config(id, organization_id) ON DELETE RESTRICT,
  CONSTRAINT m23_stedi_test_route_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CONSTRAINT m23_stedi_test_route_revocation CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by_membership_id IS NOT NULL
      AND revocation_reason_code IN ('account_changed','route_changed','vendor_guidance_changed','operator_request'))
    OR (status <> 'revoked' AND revoked_at IS NULL AND revoked_by_membership_id IS NULL
      AND revocation_reason_code IS NULL)
  ),
  CONSTRAINT m23_stedi_test_route_no_overlap EXCLUDE USING gist (
    organization_id WITH =, provider_entity_id WITH =, payer_id WITH =,
    clearinghouse_config_id WITH =,
    daterange(effective_from, effective_to, '[]') WITH &&
  ) WHERE (status = 'approved')
);--> statement-breakpoint

CREATE INDEX m23_stedi_test_route_lookup_idx
  ON m23_stedi_test_payer_route
  (organization_id, provider_entity_id, payer_id, clearinghouse_config_id, effective_from);--> statement-breakpoint

ALTER TABLE m23_stedi_test_payer_route ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE m23_stedi_test_payer_route FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY m23_stedi_test_payer_route_app_read
  ON m23_stedi_test_payer_route FOR SELECT TO chartwarden_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY m23_stedi_test_payer_route_admin
  ON m23_stedi_test_payer_route FOR ALL TO chartwarden_admin
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT ON m23_stedi_test_payer_route TO chartwarden_app;--> statement-breakpoint
GRANT SELECT, INSERT ON m23_stedi_test_payer_route TO chartwarden_admin;--> statement-breakpoint
GRANT UPDATE (status, revocation_reason_code, revoked_by_membership_id, revoked_at, version, updated_at)
  ON m23_stedi_test_payer_route TO chartwarden_admin;--> statement-breakpoint

CREATE FUNCTION guard_m23_stedi_test_payer_route() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Stedi Test payer route records are immutable; disable or revoke instead';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM 1 FROM membership
     WHERE id = NEW.approved_by_membership_id
       AND organization_id = NEW.organization_id
       AND status = 'active';
    IF NOT FOUND
       OR NEW.status <> 'approved'
       OR NEW.version <> 1
       OR NEW.approved_at > now() + interval '1 minute'
       OR NEW.revoked_at IS NOT NULL
       OR NEW.revoked_by_membership_id IS NOT NULL
       OR NEW.revocation_reason_code IS NOT NULL THEN
      RAISE EXCEPTION 'Stedi Test payer route approval membership or initial state is invalid';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF current_user <> 'chartwarden_admin'
       OR OLD.status <> 'approved'
       OR NEW.status NOT IN ('disabled','revoked')
       OR NEW.version <> OLD.version + 1
       OR (to_jsonb(NEW) - ARRAY['status','revocation_reason_code','revoked_by_membership_id',
            'revoked_at','version','updated_at'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status','revocation_reason_code','revoked_by_membership_id',
            'revoked_at','version','updated_at']) THEN
      RAISE EXCEPTION 'Stedi Test payer route binding is immutable';
    END IF;
    IF NEW.status = 'revoked' THEN
      PERFORM 1 FROM membership
       WHERE id = NEW.revoked_by_membership_id
         AND organization_id = NEW.organization_id
         AND status = 'active';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Stedi Test payer route revocation membership is not active in the route organization';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER trg_guard_m23_stedi_test_payer_route
  BEFORE INSERT OR UPDATE OR DELETE ON m23_stedi_test_payer_route
  FOR EACH ROW EXECUTE FUNCTION guard_m23_stedi_test_payer_route();--> statement-breakpoint

CREATE FUNCTION audit_m23_stedi_test_payer_route() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO audit_event (organization_id, actor_user_id, actor_kind, event_type, resource_kind, resource_id,
    correlation_id, outcome, severity, before, after, context, retention_class)
  VALUES (COALESCE(NEW.organization_id, OLD.organization_id),
    NULL, 'system'::audit_actor_kind,
    'm23.stedi_test_payer_route.' || lower(TG_OP), 'm23_stedi_test_payer_route', COALESCE(NEW.id, OLD.id),
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'warn',
    CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN audit_scrub(to_jsonb(OLD), ARRAY[]::text[]) END,
    CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN audit_scrub(to_jsonb(NEW), ARRAY[]::text[]) END,
    jsonb_build_object('provider_entity_id', COALESCE(NEW.provider_entity_id, OLD.provider_entity_id),
      'approved_by_membership_id', COALESCE(NEW.approved_by_membership_id, OLD.approved_by_membership_id),
      'revoked_by_membership_id', COALESCE(NEW.revoked_by_membership_id, OLD.revoked_by_membership_id),
      'usage', 'test', 'transaction_type', '837i'), 'compliance');
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
ALTER FUNCTION audit_m23_stedi_test_payer_route() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER trg_audit_m23_stedi_test_payer_route
  AFTER INSERT OR UPDATE ON m23_stedi_test_payer_route
  FOR EACH ROW EXECUTE FUNCTION audit_m23_stedi_test_payer_route();
