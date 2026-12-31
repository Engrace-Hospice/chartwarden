-- compat: expand
-- M36 attachments: the scan step may replace a still-pending attachment's object with its metadata-stripped copy.
--
-- 1075 made object_key and sha256_hex immutable and left byte_size out of the app role's UPDATE column list. The scan step
-- now writes the stripped bytes under a new key and records the new key, checksum and size in ONE update, so the recorded
-- checksum and size always describe the object the row points at.
--
-- Scope of the relaxation: only those three columns, only while the row is still `pending` and completed (a verdict is
-- final, and nothing is delivered before one), and the key may only stay or gain the `-stripped` suffix, so a row can never
-- be pointed at another object. The new values still satisfy the existing shape CHECKs. Tenant, channel,
-- uploader and message binding stay immutable; every other rule of the guard is unchanged.

GRANT UPDATE ("object_key", "sha256_hex", "byte_size") ON "message_attachment" TO chartwarden_app;--> statement-breakpoint

CREATE OR REPLACE FUNCTION message_attachment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.scan_state <> 'pending' AND NEW.scan_state IS DISTINCT FROM OLD.scan_state THEN
    RAISE EXCEPTION 'message_attachment scan_state % is final (cannot become %)', OLD.scan_state, NEW.scan_state
      USING ERRCODE = '23514';
  END IF;
  -- Only an uploaded-and-verified object can be judged clean (defence in depth next to the CHECKs).
  IF OLD.scan_state = 'pending' AND NEW.scan_state = 'clean'
     AND (NEW.completed_at IS NULL OR NEW.object_key IS NULL) THEN
    RAISE EXCEPTION 'message_attachment cannot become clean before its upload is completed'
      USING ERRCODE = '23514';
  END IF;
  IF OLD.completed_at IS NOT NULL AND NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'message_attachment completed_at is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.channel_id IS DISTINCT FROM OLD.channel_id
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by THEN
    RAISE EXCEPTION 'message_attachment tenant/channel/uploader identity is immutable'
      USING ERRCODE = '23514';
  END IF;
  -- The stored object (key, checksum, size) changes only as one rewrite of a completed, still-pending upload.
  IF (NEW.sha256_hex IS DISTINCT FROM OLD.sha256_hex
      OR NEW.object_key IS DISTINCT FROM OLD.object_key
      OR NEW.byte_size IS DISTINCT FROM OLD.byte_size)
     AND NOT (OLD.scan_state = 'pending' AND NEW.scan_state = 'pending' AND OLD.completed_at IS NOT NULL
              AND NEW.object_key IS NOT NULL AND NEW.sha256_hex IS NOT NULL
              AND NEW.object_key IN (OLD.object_key, OLD.object_key || '-stripped')) THEN
    RAISE EXCEPTION 'message_attachment object identity is immutable once scanned'
      USING ERRCODE = '23514';
  END IF;
  IF OLD.message_id IS NOT NULL AND NEW.message_id IS DISTINCT FROM OLD.message_id THEN
    RAISE EXCEPTION 'message_attachment is already bound to a message' USING ERRCODE = '23514';
  END IF;
  -- A bind may only point at a message in the attachment's own channel (the composite FK already pins the tenant).
  IF OLD.message_id IS NULL AND NEW.message_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM message m
        WHERE m.organization_id = NEW.organization_id AND m.id = NEW.message_id AND m.channel_id = NEW.channel_id) THEN
    RAISE EXCEPTION 'message_attachment can only be bound to a message in its own channel'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
