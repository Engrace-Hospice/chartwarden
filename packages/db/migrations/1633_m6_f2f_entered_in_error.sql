-- compat: expand
-- M6 - auditable correction of a face-to-face record. A completed or attested row that was entered in error is MARKED
-- (status `entered_in_error`), never edited or deleted, and may be replaced by a new row. Who asked, why, who approved and
-- which row replaced it live in `face_to_face_correction` (one per corrected row). The mark takes the row out of the
-- `f2f_period_attested_idx` partial index, so the replacement can be attested with that index unchanged.
--
-- Rollback: a previous image does not know the mark. It reads a marked row as not attested, but its claim projection still
-- reads the row's date and modality, so it could report a corrected telehealth encounter. Do not roll back past this
-- migration once a row is marked without first holding G0679 claims.
ALTER TYPE "public"."f2f_encounter_status" ADD VALUE IF NOT EXISTS 'entered_in_error';--> statement-breakpoint
CREATE TABLE "face_to_face_correction" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL REFERENCES "organization"("id") ON DELETE RESTRICT,
  "provider_entity_id" uuid REFERENCES "provider_entity"("id") ON DELETE RESTRICT,
  "location_id" uuid REFERENCES "location"("id") ON DELETE RESTRICT,
  "face_to_face_encounter_id" uuid NOT NULL REFERENCES "face_to_face_encounter"("id") ON DELETE RESTRICT,
  "reason" text NOT NULL,
  "create_replacement" boolean NOT NULL,
  "requested_by_user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "requested_at" timestamptz NOT NULL DEFAULT now(),
  "approved_by_user_id" uuid REFERENCES "user"("id") ON DELETE RESTRICT,
  "approved_at" timestamptz,
  "replacement_face_to_face_encounter_id" uuid REFERENCES "face_to_face_encounter"("id") ON DELETE RESTRICT,
  CONSTRAINT "f2f_correction_reason_ck" CHECK (char_length(btrim("reason")) BETWEEN 20 AND 1000),
  CONSTRAINT "f2f_correction_approval_ck" CHECK (("approved_by_user_id" IS NULL) = ("approved_at" IS NULL)),
  CONSTRAINT "f2f_correction_second_person_ck" CHECK ("approved_by_user_id" <> "requested_by_user_id"),
  CONSTRAINT "f2f_correction_replacement_ck" CHECK (
    "replacement_face_to_face_encounter_id" IS NULL OR "approved_at" IS NOT NULL
  )
);--> statement-breakpoint
CREATE UNIQUE INDEX "f2f_correction_original_uq" ON "face_to_face_correction" ("face_to_face_encounter_id");--> statement-breakpoint
CREATE INDEX "f2f_correction_org_idx" ON "face_to_face_correction" ("organization_id");--> statement-breakpoint
CREATE INDEX "f2f_correction_provider_entity_idx" ON "face_to_face_correction" ("provider_entity_id");--> statement-breakpoint
CREATE INDEX "f2f_correction_location_idx" ON "face_to_face_correction" ("location_id");--> statement-breakpoint
CREATE INDEX "f2f_correction_requested_by_idx" ON "face_to_face_correction" ("requested_by_user_id");--> statement-breakpoint
CREATE INDEX "f2f_correction_approved_by_idx" ON "face_to_face_correction" ("approved_by_user_id");--> statement-breakpoint
CREATE INDEX "f2f_correction_replacement_idx" ON "face_to_face_correction" ("replacement_face_to_face_encounter_id");--> statement-breakpoint
ALTER TABLE "face_to_face_correction" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "face_to_face_correction" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "face_to_face_correction_org" ON "face_to_face_correction"
  FOR ALL TO chartwarden_app
  USING (organization_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
CREATE POLICY "face_to_face_correction_destruction" ON "face_to_face_correction"
  FOR ALL TO chartwarden_destruction
  USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "face_to_face_correction" TO chartwarden_app;--> statement-breakpoint
GRANT SELECT, DELETE ON "face_to_face_correction" TO chartwarden_destruction;--> statement-breakpoint
GRANT ALL ON "face_to_face_correction" TO chartwarden_admin;--> statement-breakpoint
-- M4 write-audit trigger, naming the acting user. The free-text reason never enters the diff.
CREATE FUNCTION audit_phi_write_face_to_face_correction() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.audit_event (
    organization_id, actor_user_id, actor_kind, event_type, resource_kind,
    resource_id, correlation_id, outcome, severity, before, after, context, retention_class
  ) VALUES (
    COALESCE(NEW.organization_id, OLD.organization_id),
    NULLIF(current_setting('app.user_id', true), '')::uuid,
    'user',
    'f2f.correction_' || lower(TG_OP),
    'f2f_correction',
    COALESCE(NEW.id, OLD.id),
    COALESCE(NULLIF(current_setting('app.correlation_id', true), ''), 'system'),
    'success', 'info',
    CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN public.audit_scrub(to_jsonb(OLD), ARRAY['reason']::text[]) END,
    CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN public.audit_scrub(to_jsonb(NEW), ARRAY['reason']::text[]) END,
    jsonb_build_object(
      'provider_entity_id', NULLIF(current_setting('app.provider_entity_id', true), ''),
      'location_id', NULLIF(current_setting('app.location_id', true), '')),
    'compliance'
  );
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
ALTER FUNCTION audit_phi_write_face_to_face_correction() OWNER TO chartwarden_audit_writer;--> statement-breakpoint
CREATE TRIGGER "trg_audit_face_to_face_correction"
  AFTER INSERT OR UPDATE OR DELETE ON face_to_face_correction
  FOR EACH ROW EXECUTE FUNCTION audit_phi_write_face_to_face_correction();--> statement-breakpoint
-- A request starts unapproved, on a record of its own organization; it is fixed once made, and an approved
-- correction never changes again.
CREATE FUNCTION face_to_face_correction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.approved_at IS NOT NULL OR NEW.approved_by_user_id IS NOT NULL
       OR NEW.replacement_face_to_face_encounter_id IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM public.face_to_face_encounter f
                       WHERE f.id = NEW.face_to_face_encounter_id AND f.organization_id = NEW.organization_id)
    THEN
      RAISE EXCEPTION 'face_to_face_correction must start as a request' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.approved_by_user_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.face_to_face_encounter f
                      WHERE f.id = NEW.face_to_face_encounter_id
                        AND f.performed_by_user_id <> NEW.approved_by_user_id)
  THEN
    RAISE EXCEPTION 'the approver must not be the clinician who performed the encounter'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.approved_at IS NOT NULL
     OR (to_jsonb(NEW) - 'approved_by_user_id' - 'approved_at' - 'replacement_face_to_face_encounter_id')
        IS DISTINCT FROM
        (to_jsonb(OLD) - 'approved_by_user_id' - 'approved_at' - 'replacement_face_to_face_encounter_id')
  THEN
    RAISE EXCEPTION 'face_to_face_correction is append-only' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "face_to_face_correction_guard" BEFORE INSERT OR UPDATE ON "face_to_face_correction"
  FOR EACH ROW EXECUTE FUNCTION face_to_face_correction_guard();--> statement-breakpoint
-- The mark needs an approved correction and changes nothing else; a marked row is frozen (only M22's back-reference to the
-- already-rendered document may still land).
CREATE FUNCTION face_to_face_entered_in_error_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status::text = 'entered_in_error' THEN
    IF (to_jsonb(NEW) - 'document_id' - 'version' - 'updated_at')
       IS DISTINCT FROM (to_jsonb(OLD) - 'document_id' - 'version' - 'updated_at') THEN
      RAISE EXCEPTION 'a face-to-face entered in error cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status::text = 'entered_in_error' THEN
    IF NOT EXISTS (
         SELECT 1 FROM face_to_face_correction c
          WHERE c.face_to_face_encounter_id = OLD.id AND c.approved_at IS NOT NULL
       )
       OR (to_jsonb(NEW) - 'status' - 'version' - 'updated_at')
          IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'version' - 'updated_at') THEN
      RAISE EXCEPTION 'marking a face-to-face entered in error needs an approved correction and changes nothing else'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "face_to_face_entered_in_error_guard" BEFORE UPDATE ON "face_to_face_encounter"
  FOR EACH ROW EXECUTE FUNCTION face_to_face_entered_in_error_guard();
