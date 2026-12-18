-- compat: expand
-- M36 ADR-0106 - the emergency guards (1300) refused EVERY delete, so the ON DELETE CASCADE from `message` could never run for a message that
-- carries an emergency: retention destruction (`DELETE FROM message`) failed for it with message_emergency_immutable. 1302's
-- message_group_tag_recipient_guard already solved this for its table; this gives the two 1300 guards the same exemption.
--   * message_emergency_guard: a DELETE is allowed only when the message the row points at no longer exists (the parent is already gone when its
--     RI action runs). Any other DELETE, and every UPDATE, is still refused.
--   * message_emergency_recipient_guard: a DELETE is allowed only when the emergency the row points at no longer exists (the cascade from the
--     emergency, itself removed by the cascade from its message). Any other DELETE is still refused; INSERT and the one acknowledgment UPDATE are
--     unchanged.
-- Nothing else changes: the app role still has no DELETE grant, an emergency is still written once, the audience is never reduced while the emergency
-- lives, and the audit triggers still record the cascaded rows. Both functions are CREATE OR REPLACE with the 1300 bodies plus the DELETE exemption.
CREATE OR REPLACE FUNCTION message_emergency_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only the cascade from a message that no longer exists may remove a row (the parent is already gone when its RI action runs).
    IF EXISTS (SELECT 1 FROM message m WHERE m.organization_id = OLD.organization_id AND m.id = OLD.message_id) THEN
      RAISE EXCEPTION 'message_emergency_immutable: an emergency is written once' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'message_emergency_immutable: an emergency is written once' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.created_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'message_emergency_actor: an emergency is recorded only by its author' USING ERRCODE = 'check_violation';
  END IF;
  -- Only the author of a live message may declare it an emergency; channel_id is derived, not trusted.
  SELECT m.channel_id INTO NEW.channel_id
    FROM message m
   WHERE m.organization_id = NEW.organization_id AND m.id = NEW.message_id
     AND m.deleted_at IS NULL AND m.author_user_id = v_actor;
  IF NEW.channel_id IS NULL THEN
    RAISE EXCEPTION 'message_emergency_message: only the author of a live message may declare it an emergency' USING ERRCODE = 'check_violation';
  END IF;
  -- The database clock decides both instants; the deadline is not client-chosen.
  NEW.created_at := now();
  NEW.deadline_at := now() + interval '15 minutes';
  RETURN NEW;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION message_emergency_recipient_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only the cascade from an emergency that no longer exists may remove a row (the parent is already gone when its RI action runs).
    IF EXISTS (SELECT 1 FROM message_emergency e WHERE e.organization_id = OLD.organization_id AND e.id = OLD.emergency_id) THEN
      RAISE EXCEPTION 'message_emergency_recipient_immutable: the audience is never reduced' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- The audience is written by the author, in the same transaction that created the emergency (so it is frozen at send), never
    -- includes the author, and starts unacknowledged.
    IF NOT EXISTS (
      SELECT 1 FROM message_emergency e
       WHERE e.organization_id = NEW.organization_id AND e.id = NEW.emergency_id
         AND e.created_by = v_actor AND e.created_by <> NEW.user_id
         AND e.created_at = now()) THEN
      RAISE EXCEPTION 'message_emergency_recipient_audience: the audience is set by the author at send and never includes them' USING ERRCODE = 'check_violation';
    END IF;
    NEW.acknowledged_at := NULL;
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  -- UPDATE: one move only, NULL -> the database clock, by that person themself.
  IF (to_jsonb(NEW) - 'acknowledged_at') IS DISTINCT FROM (to_jsonb(OLD) - 'acknowledged_at') THEN
    RAISE EXCEPTION 'message_emergency_recipient_immutable: only the acknowledgment instant is set' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.acknowledged_at IS NOT NULL OR NEW.acknowledged_at IS NULL THEN
    RAISE EXCEPTION 'message_emergency_recipient_once: an acknowledgment is recorded once and never withdrawn' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.user_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'message_emergency_recipient_self: only the person themself acknowledges' USING ERRCODE = 'check_violation';
  END IF;
  NEW.acknowledged_at := now();
  RETURN NEW;
END $$;
