-- compat: expand
-- Extend the scrub list of the write-audit triggers.
--
-- WHAT CHANGES. Two function bodies, nothing else (CREATE OR REPLACE keeps each function's owner, grants and trigger bindings;
-- the signature, SECURITY DEFINER and `SET search_path = pg_catalog, public, pg_temp` are exactly the current ones, and every
-- name in the bodies is schema-qualified).
--
--   1. public.chartwarden_audit_trigger() (the generic trigger, last written by 1597). The columns 1597 scrubs on account,
--      session and two_factor are restated unchanged; the token_hash column of auditor_magic_link, collaborator_link and
--      tenant_signup_token and the verification_token_hash column of delivery_endpoint join them. The per-table lists are
--      one CASE on TG_TABLE_NAME instead of one block per table, so the next table is one more WHEN.
--   2. public.audit_phi_write_organization_invitation() (0013 created it with an empty scrub list; organization_invitation is
--      not bound to the generic trigger). Its token_hash column is scrubbed in both images.
--
-- Every scrubbed column is replaced by audit_scrub's "<changed>" marker in BOTH images, so an event records that the row
-- changed and which of its other columns changed. Rows already written are not modified (audit_event is append-only and
-- hash-chained); the audit read API applies its field list (packages/audit AUDIT_FIELD_DENYLIST) to every image it returns.
--
-- The file restates 1597's lists in full, so it is correct whether or not 1597 has been applied first, and applying it again
-- changes nothing.
--
-- WHO RUNS IT. public.chartwarden_audit_trigger() is owned by the migration role; audit_phi_write_organization_invitation()
-- by chartwarden_audit_writer (the ALTER ... OWNER TO below only restates that, as 1592 does), so the role applying the file
-- must be a superuser or able to act as both.
--
-- WHY EXPAND. The previous release writes through the same triggers and never reads a scrubbed column back out of the audit
-- image, so it runs unchanged on the new bodies. No table, column, policy, grant or trigger binding changes. CREATE OR REPLACE
-- FUNCTION takes no table lock; the wait for the function's catalog row is bounded by the lock_timeout below.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.chartwarden_audit_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_after jsonb;
  v_org uuid;
  v_rid uuid;
  v_id text;
  v_scrub text[];
BEGIN
  IF TG_TABLE_NAME LIKE 'audit_event%'
     OR TG_TABLE_NAME = ANY (ARRAY['idempotency_key', 'outbox_event']) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_before := to_jsonb(OLD); v_after := NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    v_before := to_jsonb(OLD); v_after := to_jsonb(NEW);
  ELSE
    v_before := NULL; v_after := to_jsonb(NEW);
  END IF;

  -- The columns whose value never enters the log, per table (audit_scrub replaces each with the "<changed>" marker).
  v_scrub := CASE TG_TABLE_NAME
    WHEN 'account' THEN ARRAY[
      'account_id', 'password_hash', 'access_token_encrypted', 'refresh_token_encrypted', 'id_token', 'scope'
    ]::text[]
    WHEN 'session' THEN ARRAY['token', 'ip_address', 'user_agent', 'scope']::text[]
    WHEN 'two_factor' THEN ARRAY['secret_encrypted', 'backup_codes_encrypted']::text[]
    WHEN 'auditor_magic_link' THEN ARRAY['token_hash']::text[]
    WHEN 'collaborator_link' THEN ARRAY['token_hash']::text[]
    WHEN 'tenant_signup_token' THEN ARRAY['token_hash']::text[]
    WHEN 'delivery_endpoint' THEN ARRAY['verification_token_hash']::text[]
    ELSE NULL
  END;
  -- audit_scrub turns a NULL image into '{}', so only an image that exists is passed through it (an insert has no before,
  -- a delete no after), exactly as 1597 does.
  IF v_scrub IS NOT NULL THEN
    IF v_before IS NOT NULL THEN
      v_before := public.audit_scrub(v_before, v_scrub);
    END IF;
    IF v_after IS NOT NULL THEN
      v_after := public.audit_scrub(v_after, v_scrub);
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'organization' THEN
    v_org := COALESCE(v_after->>'id', v_before->>'id')::uuid;
  ELSE
    v_org := NULLIF(COALESCE(v_after->>'organization_id', v_before->>'organization_id'), '')::uuid;
  END IF;
  IF v_org IS NULL THEN
    v_org := NULLIF(current_setting('app.org_id', true), '')::uuid;
  END IF;

  v_id := NULLIF(COALESCE(v_after->>'id', v_before->>'id'), '');
  IF v_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_rid := v_id::uuid;
  ELSE
    v_rid := NULL;
  END IF;

  INSERT INTO public.audit_event (
    organization_id, actor_kind, event_type, resource_kind, resource_id,
    correlation_id, outcome, severity, before, after, retention_class
  ) VALUES (
    v_org, 'system', TG_TABLE_NAME || '.' || lower(TG_OP), TG_TABLE_NAME, v_rid,
    'db-trigger', 'success', 'info', v_before, v_after, 'compliance'
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.audit_phi_write_organization_invitation() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_after jsonb;
BEGIN
  v_before := CASE WHEN TG_OP IN ('UPDATE','DELETE')
    THEN public.audit_scrub(to_jsonb(OLD), ARRAY['token_hash']::text[]) ELSE NULL END;
  v_after := CASE WHEN TG_OP IN ('INSERT','UPDATE')
    THEN public.audit_scrub(to_jsonb(NEW), ARRAY['token_hash']::text[]) ELSE NULL END;
  INSERT INTO public.audit_event (
    organization_id, actor_user_id, actor_kind, event_type, resource_kind,
    resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class
  ) VALUES (
    COALESCE(NEW.organization_id, OLD.organization_id),
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    'user',
    'organization_invitation.' || lower(TG_OP),
    'organization_invitation',
    COALESCE(NEW.id, OLD.id),
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', v_before, v_after,
    jsonb_build_object(
      'provider_entity_id', NULLIF(current_setting('app.provider_entity_id', true), ''),
      'location_id', NULLIF(current_setting('app.location_id', true), '')),
    'compliance'
  );
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
ALTER FUNCTION public.audit_phi_write_organization_invitation() OWNER TO chartwarden_audit_writer;
