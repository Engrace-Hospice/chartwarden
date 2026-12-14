-- compat: expand
-- The audit images of `provider_entity` withhold the sealed identifier column `tax_id_encrypted`: the event, the row's
-- other columns and audit_scrub's "<changed>" marker for the withheld column are recorded exactly as for the columns the
-- other write-audit functions already withhold (1597, 1610, 1611).
--
-- Only `audit_phi_write_provider_entity()` is re-created, with its previous body (0013, then hardened by 1556) except for
-- one name in its scrub list and every name schema-qualified. Signature, SECURITY DEFINER, `pg_temp` last on the
-- search_path and the trigger binding are unchanged; CREATE OR REPLACE keeps the function's owner and grants. No table,
-- column, policy or grant changes.
--
-- Existing `audit_event` rows are append-only and are not changed by this migration. The audit read field list
-- (packages/audit AUDIT_FIELD_DENYLIST) holds the same column name.
--
-- WHY EXPAND. The previous release writes through the same trigger and never reads the column back out of an audit image,
-- so it runs unchanged on the new body. CREATE OR REPLACE FUNCTION takes no table lock; the wait for the function's
-- catalog row is bounded by the lock_timeout below. Safe to apply again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.audit_phi_write_provider_entity() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_after jsonb;
BEGIN
  v_before := CASE WHEN TG_OP IN ('UPDATE','DELETE')
    THEN public.audit_scrub(to_jsonb(OLD), ARRAY['tax_id_encrypted']::text[]) ELSE NULL END;
  v_after := CASE WHEN TG_OP IN ('INSERT','UPDATE')
    THEN public.audit_scrub(to_jsonb(NEW), ARRAY['tax_id_encrypted']::text[]) ELSE NULL END;
  INSERT INTO public.audit_event (
    organization_id, actor_user_id, actor_kind, event_type, resource_kind,
    resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class
  ) VALUES (
    COALESCE(NEW.organization_id, OLD.organization_id),
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    'user',
    'provider_entity.' || lower(TG_OP),
    'provider_entity',
    COALESCE(NEW.id, OLD.id),
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', v_before, v_after,
    jsonb_build_object(
      'provider_entity_id', NULLIF(current_setting('app.provider_entity_id', true), ''),
      'location_id', NULLIF(current_setting('app.location_id', true), '')),
    'compliance'
  );
  RETURN COALESCE(NEW, OLD);
END $$;
