-- compat: expand
-- CW-BR-10 follow-up (#1226): the pre-destruction report of a mailing-file purge request. A brand-new table the previous release never reads or
-- writes, so this is a pure expand.
--
-- WHY. ARCHITECTURE §24.2 makes destruction of retention-expired PHI a workflow: a pre-destruction report, a compliance officer's approval, the
-- destruction, a retained certificate and `data.destruction_certified`. The approval and the certificate are M4's `destruction_certificate` row
-- (class `bereavement_mailing_file`), but that row carries only a count and a date range. This table is the rest of the report: the exact
-- documents the request NAMES, so an approved request destroys those files and no others (a file that became due, or whose hold was released,
-- after the request waits for the next one). One row per request, written in the same transaction as the pending certificate and never changed.
--
--   certificate_id   the M4 certificate this request is the report of. A plain uuid, NO foreign key (the certificate is another module's row;
--                    `message_destruction_batch` precedent), unique per organization: one report per certificate.
--   document_ids     the M22 batch documents the request names (ids only: no name, no address, no object key), never empty.
--   basis_counts     how many of them are due under each rule ({"mailed_retention": 3, ...}); counts only.
--   retention_rule   the periods in force when the request was filed ({"mailedDays": 396, ...}), so the approver and a later reader see which
--                    rule made the files due even after the configuration moves.
--
-- Tenancy: the table is ORG-LEVEL (one request spans every provider entity of the tenant, like `bereavement_mailing_run`) and holds ids and
-- counts, not a person, so it carries no provider_entity_id / location_id. Audit: the 1560 INSERT trigger pattern (ids only). The application
-- role may read and insert its own tenant's rows; UPDATE and DELETE are refused by a trigger that fires for a superuser too and is ENABLE ALWAYS.
-- The limits, as for every guard in this schema: no application role holds TRUNCATE, but the table owner or a superuser can still TRUNCATE it,
-- and a database administrator who deliberately DROPs or DISABLEs the trigger, or drops the table, can remove rows.
CREATE TABLE "bereavement_mailing_file_purge_request" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organization"("id") ON DELETE RESTRICT,
  "certificate_id" uuid NOT NULL,
  "document_ids" uuid[] NOT NULL,
  "planned_count" integer NOT NULL,
  "basis_counts" jsonb NOT NULL,
  "retention_rule" jsonb NOT NULL,
  "requested_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "bereavement_mailing_file_purge_request_certificate_unique" UNIQUE ("organization_id", "certificate_id"),
  CONSTRAINT "bereavement_mailing_file_purge_request_planned" CHECK ("planned_count" > 0 AND "planned_count" = cardinality("document_ids"))
);--> statement-breakpoint
CREATE INDEX "bereavement_mailing_file_purge_request_recent_idx" ON "bereavement_mailing_file_purge_request" ("organization_id", "requested_at" DESC);--> statement-breakpoint

ALTER TABLE "bereavement_mailing_file_purge_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bereavement_mailing_file_purge_request" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "bereavement_mailing_file_purge_request_org_isolation" ON "bereavement_mailing_file_purge_request"
  FOR ALL TO chartwarden_app
  USING ("organization_id" = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK ("organization_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT ON "bereavement_mailing_file_purge_request" TO chartwarden_app;--> statement-breakpoint

CREATE OR REPLACE FUNCTION bereavement_mailing_file_purge_request_append_only() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'bereavement_mailing_file_purge_request: a request report is append-only (it cannot be updated or deleted)' USING ERRCODE = '23514';
END $$;--> statement-breakpoint
CREATE TRIGGER "trg_bereavement_mailing_file_purge_request_append_only"
  BEFORE UPDATE OR DELETE ON "bereavement_mailing_file_purge_request"
  FOR EACH ROW EXECUTE FUNCTION bereavement_mailing_file_purge_request_append_only();--> statement-breakpoint
ALTER TABLE "bereavement_mailing_file_purge_request" ENABLE ALWAYS TRIGGER "trg_bereavement_mailing_file_purge_request_append_only";--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_phi_write_bereavement_mailing_file_purge_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_after jsonb;
BEGIN
  v_after := public.audit_scrub(to_jsonb(NEW), ARRAY[]::text[]);
  INSERT INTO public.audit_event (
    organization_id, actor_user_id, actor_kind, event_type, resource_kind, resource_id,
    correlation_id, outcome, severity, before, after, context, retention_class
  ) VALUES (
    NEW.organization_id,
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    CASE WHEN COALESCE(current_setting('app.user_id', true), '') = '' THEN 'system' ELSE 'user' END::audit_actor_kind,
    TG_TABLE_NAME || '.' || lower(TG_OP), TG_TABLE_NAME,
    NEW.id,
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info', NULL, v_after,
    '{}'::jsonb,
    'compliance'
  );
  RETURN NEW;
END $$;--> statement-breakpoint
ALTER FUNCTION audit_phi_write_bereavement_mailing_file_purge_request() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER "trg_audit_bereavement_mailing_file_purge_request"
  AFTER INSERT ON bereavement_mailing_file_purge_request
  FOR EACH ROW EXECUTE FUNCTION audit_phi_write_bereavement_mailing_file_purge_request();
