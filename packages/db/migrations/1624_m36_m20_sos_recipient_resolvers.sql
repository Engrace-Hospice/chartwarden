-- compat: expand
-- NTF-S2: allow the existing M20-authoritative composed SOS audience in M36 alert_rule rows.
ALTER TYPE public.alert_recipient_resolver
  ADD VALUE IF NOT EXISTS 'field_safety_composed';
--> statement-breakpoint
ALTER TYPE public.alert_recipient_resolver
  ADD VALUE IF NOT EXISTS 'field_safety_composed_plus_poster';
