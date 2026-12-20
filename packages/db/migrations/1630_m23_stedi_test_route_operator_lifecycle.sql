-- compat: contract
-- M23: let the existing M34 platform-operator control plane manage the reviewed Stedi Test route
-- through a narrow database capability. chartwarden_app remains SELECT-only; the route identity
-- stays append-only and only approved -> disabled/revoked transitions are available. The carrier role
-- is provisioned after migrations on a fresh database, so its grants are repeated by the role provisioner.

CREATE POLICY m23_stedi_test_route_operator_membership_read
  ON membership_role FOR SELECT TO chartwarden_admin
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT (membership_id, organization_id, role_id, expires_at)
  ON membership_role TO chartwarden_admin;--> statement-breakpoint
CREATE POLICY m23_stedi_test_route_operator_provider_read
  ON provider_entity FOR SELECT TO chartwarden_admin
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT (id, organization_id, status) ON provider_entity TO chartwarden_admin;--> statement-breakpoint
CREATE POLICY m23_stedi_test_route_operator_role_read
  ON role FOR SELECT TO chartwarden_admin
  USING (organization_id IS NULL);--> statement-breakpoint
GRANT SELECT (id, organization_id, key, enabled) ON role TO chartwarden_admin;--> statement-breakpoint

CREATE OR REPLACE FUNCTION m23_stedi_test_route_operator_is_active(
  p_actor_user_id uuid,
  p_actor_membership_id uuid,
  p_actor_organization_id uuid
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_previous_org text := current_setting('app.org_id', true);
  v_active boolean;
BEGIN
  IF p_actor_user_id IS NULL OR p_actor_membership_id IS NULL OR p_actor_organization_id IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.org_id', p_actor_organization_id::text, true);
  SELECT EXISTS (
    SELECT 1
      FROM membership m
      JOIN "user" u ON u.id = m.user_id AND u.status = 'active'
      JOIN membership_role mr ON mr.membership_id = m.id AND mr.organization_id = m.organization_id
      JOIN role r ON r.id = mr.role_id AND (r.organization_id = m.organization_id OR r.organization_id IS NULL)
     WHERE m.id = p_actor_membership_id
       AND m.user_id = p_actor_user_id
       AND m.organization_id = p_actor_organization_id
       AND m.status = 'active'
       AND r.organization_id IS NULL
       AND r.key = 'platform_ops'
       AND r.enabled = true
       AND (mr.expires_at IS NULL OR mr.expires_at > now())
  ) INTO v_active;
  PERFORM set_config('app.org_id', COALESCE(v_previous_org, ''), true);
  RETURN v_active;
END
$$;--> statement-breakpoint
ALTER FUNCTION m23_stedi_test_route_operator_is_active(uuid, uuid, uuid) OWNER TO chartwarden_admin;--> statement-breakpoint
REVOKE ALL ON FUNCTION m23_stedi_test_route_operator_is_active(uuid, uuid, uuid) FROM PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION guard_m23_stedi_test_payer_route() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Stedi Test payer route records are immutable; disable or revoke instead';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT m23_stedi_test_route_operator_is_active(
      NULLIF(current_setting('app.user_id', true), '')::uuid,
      NEW.approved_by_membership_id,
      NULLIF(current_setting('app.stedi_route_operator_organization_id', true), '')::uuid
    )
       OR NEW.status <> 'approved'
       OR NEW.version <> 1
       OR NEW.approved_at > now() + interval '1 minute'
       OR NEW.revoked_at IS NOT NULL
       OR NEW.revoked_by_membership_id IS NOT NULL
       OR NEW.revocation_reason_code IS NOT NULL THEN
      RAISE EXCEPTION 'Stedi Test payer route operator or initial state is invalid';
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
            'revoked_at','version','updated_at'])
       OR NOT m23_stedi_test_route_operator_is_active(
            NULLIF(current_setting('app.user_id', true), '')::uuid,
            CASE WHEN NEW.status = 'revoked'
              THEN NEW.revoked_by_membership_id
              ELSE NULLIF(current_setting('app.stedi_route_operator_membership_id', true), '')::uuid
            END,
            NULLIF(current_setting('app.stedi_route_operator_organization_id', true), '')::uuid
          ) THEN
      RAISE EXCEPTION 'Stedi Test payer route binding is immutable or operator is inactive';
    END IF;
    IF NEW.status = 'revoked' AND
       NEW.revoked_by_membership_id IS DISTINCT FROM
         NULLIF(current_setting('app.stedi_route_operator_membership_id', true), '')::uuid THEN
      RAISE EXCEPTION 'Stedi Test payer route revocation actor does not match operator context';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
ALTER FUNCTION guard_m23_stedi_test_payer_route() OWNER TO chartwarden_admin;--> statement-breakpoint

ALTER TABLE m23_stedi_test_payer_route
  ADD CONSTRAINT m23_stedi_test_route_no_overlap_any_account
  EXCLUDE USING gist (
    organization_id WITH =, provider_entity_id WITH =, payer_id WITH =,
    daterange(effective_from, effective_to, '[]') WITH &&
  ) WHERE (status = 'approved');--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_m23_stedi_test_payer_route() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor_user_id uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  INSERT INTO public.audit_event (organization_id, actor_user_id, actor_kind, actor_role, event_type, resource_kind, resource_id,
    correlation_id, outcome, severity, before, after, context, retention_class)
  VALUES (COALESCE(NEW.organization_id, OLD.organization_id), v_actor_user_id,
    CASE WHEN v_actor_user_id IS NULL THEN 'system'::public.audit_actor_kind ELSE 'user'::public.audit_actor_kind END,
    CASE WHEN v_actor_user_id IS NULL THEN NULL ELSE 'platform_ops' END,
    'm23.stedi_test_payer_route.' || lower(TG_OP), 'm23_stedi_test_payer_route', COALESCE(NEW.id, OLD.id),
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'warn',
    CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN public.audit_scrub(to_jsonb(OLD), ARRAY[]::text[]) END,
    CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN public.audit_scrub(to_jsonb(NEW), ARRAY[]::text[]) END,
    jsonb_build_object('provider_entity_id', COALESCE(NEW.provider_entity_id, OLD.provider_entity_id),
      'approved_by_membership_id', COALESCE(NEW.approved_by_membership_id, OLD.approved_by_membership_id),
      'revoked_by_membership_id', COALESCE(NEW.revoked_by_membership_id, OLD.revoked_by_membership_id),
      'operator_membership_id', NULLIF(current_setting('app.stedi_route_operator_membership_id', true), ''),
      'operator_ticket_reference', NULLIF(current_setting('app.stedi_route_ticket_reference', true), ''),
      'usage', 'test', 'transaction_type', '837i'), 'compliance');
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
ALTER FUNCTION audit_m23_stedi_test_payer_route() OWNER TO chartwarden_audit_writer;--> statement-breakpoint

CREATE FUNCTION m23_approve_stedi_test_payer_route(
  p_route_id uuid,
  p_organization_id uuid,
  p_provider_entity_id uuid,
  p_payer_id uuid,
  p_clearinghouse_config_id uuid,
  p_account_reference text,
  p_credential_reference text,
  p_credential_fingerprint text,
  p_credential_fingerprint_key_id text,
  p_clearinghouse_config_version integer,
  p_canonical_x12_payer_id text,
  p_external_payer_id text,
  p_submitter_id text,
  p_receiver_id text,
  p_receiver_application_code text,
  p_edi_profile_version integer,
  p_effective_from date,
  p_effective_to date,
  p_approval_reference text,
  p_actor_user_id uuid,
  p_actor_membership_id uuid,
  p_actor_organization_id uuid,
  p_approved_at timestamptz,
  p_correlation_id text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_existing m23_stedi_test_payer_route%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_organization_id IS NULL OR p_actor_user_id IS NULL OR p_actor_membership_id IS NULL
     OR p_actor_organization_id IS NULL THEN
    RAISE EXCEPTION 'Stedi Test route operator scope is invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.org_id', p_organization_id::text, true);
  PERFORM set_config('app.user_id', p_actor_user_id::text, true);
  PERFORM set_config('app.stedi_route_operator_organization_id', p_actor_organization_id::text, true);
  PERFORM set_config('app.stedi_route_operator_membership_id', p_actor_membership_id::text, true);
  PERFORM set_config('app.correlation_id', COALESCE(p_correlation_id, 'stedi-route-admin'), true);
  IF NOT m23_stedi_test_route_operator_is_active(p_actor_user_id, p_actor_membership_id, p_actor_organization_id) THEN
    RAISE EXCEPTION 'Stedi Test route operator is inactive or lacks platform_ops';
  END IF;
  IF p_organization_id IS NULL OR p_provider_entity_id IS NULL OR p_payer_id IS NULL
     OR p_clearinghouse_config_id IS NULL OR p_route_id IS NULL
     OR p_effective_from IS NULL OR (p_effective_to IS NOT NULL AND p_effective_to < p_effective_from)
     OR p_approval_reference IS NULL
     OR p_approval_reference !~ '^[A-Z][A-Z0-9]{1,9}-[0-9]{1,8}$'
     OR p_correlation_id IS NULL OR length(p_correlation_id) > 200 THEN
    RAISE EXCEPTION 'Stedi Test route approval input is invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_organization_id::text || ':' || p_provider_entity_id::text || ':' || p_payer_id::text || ':' ||
    p_effective_from::text || ':' || COALESCE(p_effective_to::text, 'open'), 0));

  IF NOT EXISTS (SELECT 1 FROM provider_entity
      WHERE id = p_provider_entity_id AND organization_id = p_organization_id AND status = 'active')
     OR NOT EXISTS (SELECT 1 FROM payer WHERE id = p_payer_id AND status = 'active' AND payer_id = p_canonical_x12_payer_id)
     OR NOT EXISTS (SELECT 1 FROM tenant_clearinghouse_config
      WHERE id = p_clearinghouse_config_id AND organization_id = p_organization_id
        AND vendor = 'stedi' AND mode = 'test' AND status IN ('verified','active')
        AND version = p_clearinghouse_config_version
        AND credential_fingerprint = p_credential_fingerprint
        AND credential_fingerprint_key_id = p_credential_fingerprint_key_id)
     OR NOT EXISTS (SELECT 1 FROM billing_edi_profile
      WHERE organization_id = p_organization_id AND provider_entity_id = p_provider_entity_id AND route_key = 'stedi'
        AND version = p_edi_profile_version AND submitter_id = p_submitter_id
        AND receiver_id = p_receiver_id AND receiver_application_code = p_receiver_application_code) THEN
    RAISE EXCEPTION 'Stedi Test route source configuration changed';
  END IF;

  SELECT * INTO v_existing
    FROM m23_stedi_test_payer_route
   WHERE organization_id = p_organization_id AND provider_entity_id = p_provider_entity_id
     AND payer_id = p_payer_id AND clearinghouse_config_id = p_clearinghouse_config_id
     AND effective_from = p_effective_from AND effective_to IS NOT DISTINCT FROM p_effective_to
   FOR UPDATE;
  IF FOUND THEN
    IF v_existing.status = 'approved'
       AND v_existing.account_reference = p_account_reference
       AND v_existing.credential_reference = p_credential_reference
       AND v_existing.credential_fingerprint = p_credential_fingerprint
       AND v_existing.credential_fingerprint_key_id = p_credential_fingerprint_key_id
       AND v_existing.clearinghouse_config_version = p_clearinghouse_config_version
       AND v_existing.canonical_x12_payer_id = p_canonical_x12_payer_id
       AND v_existing.external_payer_id = p_external_payer_id
       AND v_existing.submitter_id = p_submitter_id
       AND v_existing.receiver_id = p_receiver_id
       AND v_existing.receiver_application_code = p_receiver_application_code
       AND v_existing.edi_profile_version = p_edi_profile_version
       AND v_existing.approval_source = 'operator_reviewed_test_route'
       AND v_existing.approval_reference = p_approval_reference THEN
      RETURN v_existing.id;
    END IF;
    RAISE EXCEPTION 'conflicting or terminal Stedi Test route already exists';
  END IF;
  IF EXISTS (
    SELECT 1 FROM m23_stedi_test_payer_route r
     WHERE r.organization_id = p_organization_id
       AND r.provider_entity_id = p_provider_entity_id
       AND r.payer_id = p_payer_id
       AND r.status = 'approved'
       AND daterange(r.effective_from, r.effective_to, '[]') &&
           daterange(p_effective_from, p_effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'another approved Stedi Test route overlaps this payer period';
  END IF;

  INSERT INTO m23_stedi_test_payer_route (
    id, organization_id, provider_entity_id, payer_id, vendor, usage, transaction_type,
    clearinghouse_config_id, account_reference, credential_reference, credential_fingerprint,
    credential_fingerprint_key_id, clearinghouse_config_version, canonical_x12_payer_id,
    external_payer_id, submitter_id, receiver_id, receiver_application_code, edi_profile_version,
    effective_from, effective_to, status, approval_source, approval_reference, approved_by_membership_id,
    approved_at, version, created_at, updated_at
  ) VALUES (
    p_route_id, p_organization_id, p_provider_entity_id, p_payer_id, 'stedi', 'test', '837i',
    p_clearinghouse_config_id, p_account_reference, p_credential_reference, p_credential_fingerprint,
    p_credential_fingerprint_key_id, p_clearinghouse_config_version, p_canonical_x12_payer_id,
    p_external_payer_id, p_submitter_id, p_receiver_id, p_receiver_application_code, p_edi_profile_version,
    p_effective_from, p_effective_to, 'approved', 'operator_reviewed_test_route', p_approval_reference,
    p_actor_membership_id, p_approved_at, 1, p_approved_at, p_approved_at
  ) RETURNING id INTO v_id;
  RETURN v_id;
END $$;--> statement-breakpoint
ALTER FUNCTION m23_approve_stedi_test_payer_route(uuid,uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,text,text,text,integer,date,date,text,uuid,uuid,uuid,timestamptz,text) OWNER TO chartwarden_admin;--> statement-breakpoint
REVOKE ALL ON FUNCTION m23_approve_stedi_test_payer_route(uuid,uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,text,text,text,integer,date,date,text,uuid,uuid,uuid,timestamptz,text) FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'chartwarden_platform') THEN
    GRANT EXECUTE ON FUNCTION m23_approve_stedi_test_payer_route(uuid,uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,text,text,text,integer,date,date,text,uuid,uuid,uuid,timestamptz,text) TO chartwarden_platform;
  END IF;
END $$;--> statement-breakpoint

CREATE FUNCTION m23_transition_stedi_test_payer_route(
  p_route_id uuid,
  p_organization_id uuid,
  p_expected_version integer,
  p_transition text,
  p_revocation_reason_code text,
  p_ticket_reference text,
  p_actor_user_id uuid,
  p_actor_membership_id uuid,
  p_actor_organization_id uuid,
  p_now timestamptz,
  p_correlation_id text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_new_version integer;
BEGIN
  IF p_organization_id IS NULL OR p_actor_user_id IS NULL OR p_actor_membership_id IS NULL
     OR p_actor_organization_id IS NULL THEN
    RAISE EXCEPTION 'Stedi Test route operator scope is invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.org_id', p_organization_id::text, true);
  PERFORM set_config('app.user_id', p_actor_user_id::text, true);
  PERFORM set_config('app.stedi_route_operator_organization_id', p_actor_organization_id::text, true);
  PERFORM set_config('app.stedi_route_operator_membership_id', p_actor_membership_id::text, true);
  PERFORM set_config('app.stedi_route_ticket_reference', COALESCE(p_ticket_reference, ''), true);
  PERFORM set_config('app.correlation_id', COALESCE(p_correlation_id, 'stedi-route-admin'), true);
  IF NOT m23_stedi_test_route_operator_is_active(p_actor_user_id, p_actor_membership_id, p_actor_organization_id) THEN
    RAISE EXCEPTION 'Stedi Test route operator is inactive or lacks platform_ops';
  END IF;
  IF p_transition IS NULL OR p_transition NOT IN ('disable','revoke')
     OR p_expected_version IS NULL OR p_expected_version < 1
     OR p_ticket_reference IS NULL OR p_ticket_reference !~ '^[A-Z][A-Z0-9]{1,9}-[0-9]{1,8}$'
     OR p_now IS NULL OR p_correlation_id IS NULL
     OR (p_transition = 'revoke' AND p_revocation_reason_code NOT IN
       ('account_changed','route_changed','vendor_guidance_changed','operator_request'))
     OR (p_transition = 'disable' AND p_revocation_reason_code IS NOT NULL) THEN
    RAISE EXCEPTION 'Stedi Test route transition input is invalid' USING ERRCODE = '22023';
  END IF;

  UPDATE m23_stedi_test_payer_route
     SET status = CASE WHEN p_transition = 'disable' THEN 'disabled' ELSE 'revoked' END,
         revocation_reason_code = CASE WHEN p_transition = 'revoke' THEN p_revocation_reason_code ELSE NULL END,
         revoked_by_membership_id = CASE WHEN p_transition = 'revoke' THEN p_actor_membership_id ELSE NULL END,
         revoked_at = CASE WHEN p_transition = 'revoke' THEN p_now ELSE NULL END,
         version = version + 1,
         updated_at = p_now
   WHERE id = p_route_id AND organization_id = p_organization_id
     AND version = p_expected_version AND status = 'approved'
  RETURNING version INTO v_new_version;
  IF v_new_version IS NULL THEN
    RAISE EXCEPTION 'Stedi Test route is missing, changed or already terminal';
  END IF;
  RETURN v_new_version;
END $$;--> statement-breakpoint
ALTER FUNCTION m23_transition_stedi_test_payer_route(uuid,uuid,integer,text,text,text,uuid,uuid,uuid,timestamptz,text) OWNER TO chartwarden_admin;--> statement-breakpoint
REVOKE ALL ON FUNCTION m23_transition_stedi_test_payer_route(uuid,uuid,integer,text,text,text,uuid,uuid,uuid,timestamptz,text) FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'chartwarden_platform') THEN
    GRANT EXECUTE ON FUNCTION m23_transition_stedi_test_payer_route(uuid,uuid,integer,text,text,text,uuid,uuid,uuid,timestamptz,text) TO chartwarden_platform;
  END IF;
END $$;
