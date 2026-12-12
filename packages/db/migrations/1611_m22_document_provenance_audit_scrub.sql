-- compat: expand
-- The audit images of the document and document-upload tables withhold their provenance metadata columns
-- (`document.metadata`, `document_upload.source_metadata`): the event, the row's other columns and the marker for a
-- withheld column are recorded exactly as for the columns these functions already withhold.
--
-- Only the two table-specific functions are re-created, each with its previous body except for one more column in its
-- scrub list and `pg_temp` last on its search_path. The generic trigger function and `audit_scrub` are not touched, and
-- no other table's trigger changes. Restating the two triggers briefly locks `document` and `document_upload`
-- (bounded by the lock_timeout below).
-- The scrub lists are mirrored in `M22_AUDIT_DENYLIST` (packages/types/src/documents.ts), which `arch:audit-denylist-sync` compares
-- with the text of this file:
--   document          'title'                                              + 'metadata'
--   document_upload   'title', 'object_key', 'expected_sha256_hex'         + 'source_metadata'
--
-- Both functions keep SECURITY DEFINER and their owner (CREATE OR REPLACE changes neither), and the 1062 convention applies:
-- `pg_temp` is LAST on the search_path and the helper and the audit table are schema-qualified. The triggers are restated
-- unchanged so each function and its binding sit in one block. Existing `audit_event` rows are append-only and are not
-- changed by this migration. Safe to apply again: every statement is a CREATE OR REPLACE.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_phi_write_document() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_after jsonb;
BEGIN
  v_before := CASE WHEN TG_OP IN ('UPDATE','DELETE')
    THEN public.audit_scrub(to_jsonb(OLD), ARRAY['title', 'metadata']::text[]) ELSE NULL END;
  v_after := CASE WHEN TG_OP IN ('INSERT','UPDATE')
    THEN public.audit_scrub(to_jsonb(NEW), ARRAY['title', 'metadata']::text[]) ELSE NULL END;
  INSERT INTO public.audit_event (
    organization_id, actor_user_id, actor_kind, event_type, resource_kind,
    resource_id, correlation_id, outcome, severity, before, after,
    context, retention_class
  ) VALUES (
    COALESCE(NEW.organization_id, OLD.organization_id),
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    'user',
    'document.' || lower(TG_OP),
    'document',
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
CREATE OR REPLACE TRIGGER "trg_audit_document" AFTER INSERT OR UPDATE OR DELETE ON document
  FOR EACH ROW EXECUTE FUNCTION audit_phi_write_document();--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_phi_write_document_upload() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_after jsonb;
  v_org uuid;
  v_rid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_before := public.audit_scrub(to_jsonb(OLD), ARRAY['title', 'object_key', 'expected_sha256_hex', 'source_metadata']::text[]); v_after := NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    v_before := public.audit_scrub(to_jsonb(OLD), ARRAY['title', 'object_key', 'expected_sha256_hex', 'source_metadata']::text[]);
    v_after := public.audit_scrub(to_jsonb(NEW), ARRAY['title', 'object_key', 'expected_sha256_hex', 'source_metadata']::text[]);
  ELSE
    v_before := NULL;
    v_after := public.audit_scrub(to_jsonb(NEW), ARRAY['title', 'object_key', 'expected_sha256_hex', 'source_metadata']::text[]);
  END IF;
  v_org := NULLIF(COALESCE(v_after->>'organization_id', v_before->>'organization_id'), '')::uuid;
  v_rid := NULLIF(COALESCE(v_after->>'id', v_before->>'id'), '')::uuid;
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
CREATE OR REPLACE TRIGGER "document_upload_audit"
  AFTER INSERT OR UPDATE OR DELETE ON document_upload
  FOR EACH ROW EXECUTE FUNCTION audit_phi_write_document_upload();
