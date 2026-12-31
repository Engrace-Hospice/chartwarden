-- compat: expand
-- NTF-R2: support recipient-authorized RN episode summaries and per-episode history lookups.
CREATE INDEX alert_rn_coverage_episode_idx
  ON alert (organization_id, (payload->>'episodeId'), created_at DESC, id DESC)
  WHERE event_type = 'm37.shift.rn_uncovered'
    AND payload->>'episodeId' IS NOT NULL;
--> statement-breakpoint
CREATE INDEX notification_delivery_recipient_alert_idx
  ON notification_delivery (recipient_user_id, alert_id, alert_category, status);
