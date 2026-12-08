-- compat: expand
-- M2 auth credentials must not be copied into the immutable audit log. The M1 generic trigger
-- captured row images verbatim, including session bearer tokens, password hashes, OAuth tokens,
-- and the encrypted TOTP secret / recovery-code material. Keep the event and nonsensitive identity
-- metadata while replacing those fields with the established audit change marker.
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

  IF TG_TABLE_NAME = 'account' THEN
    IF v_before IS NOT NULL THEN
      v_before := public.audit_scrub(v_before, ARRAY[
        'account_id', 'password_hash', 'access_token_encrypted', 'refresh_token_encrypted', 'id_token', 'scope'
      ]::text[]);
    END IF;
    IF v_after IS NOT NULL THEN
      v_after := public.audit_scrub(v_after, ARRAY[
        'account_id', 'password_hash', 'access_token_encrypted', 'refresh_token_encrypted', 'id_token', 'scope'
      ]::text[]);
    END IF;
  ELSIF TG_TABLE_NAME = 'session' THEN
    IF v_before IS NOT NULL THEN
      v_before := public.audit_scrub(v_before, ARRAY[
        'token', 'ip_address', 'user_agent', 'scope'
      ]::text[]);
    END IF;
    IF v_after IS NOT NULL THEN
      v_after := public.audit_scrub(v_after, ARRAY[
        'token', 'ip_address', 'user_agent', 'scope'
      ]::text[]);
    END IF;
  ELSIF TG_TABLE_NAME = 'two_factor' THEN
    IF v_before IS NOT NULL THEN
      v_before := public.audit_scrub(v_before, ARRAY[
        'secret_encrypted', 'backup_codes_encrypted'
      ]::text[]);
    END IF;
    IF v_after IS NOT NULL THEN
      v_after := public.audit_scrub(v_after, ARRAY[
        'secret_encrypted', 'backup_codes_encrypted'
      ]::text[]);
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
$$;
