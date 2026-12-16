-- compat: expand
-- M37 NTF-R2 — persist only RN coverage episode transitions observed by the existing watchdog.
-- The episode ledger is presentation/history metadata; clinical restrictions continue to read the
-- independently rebuilt ipu_rn_coverage_window grid.
CREATE TABLE ipu_rn_coverage_episode (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  unit_id uuid NOT NULL REFERENCES inpatient_unit(id) ON DELETE RESTRICT,
  first_observed_at timestamptz NOT NULL,
  last_observed_at timestamptz NOT NULL,
  last_verified_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolution_evidence text,
  CONSTRAINT ipu_rn_coverage_episode_observed_order_ck CHECK (
    first_observed_at <= last_observed_at AND last_observed_at <= last_verified_at
  ),
  CONSTRAINT ipu_rn_coverage_episode_resolution_ck CHECK (
    (resolved_at IS NULL AND resolution_evidence IS NULL)
    OR (resolved_at IS NOT NULL AND resolution_evidence = 'coverage_grid_observed_covered')
  )
);--> statement-breakpoint
CREATE UNIQUE INDEX ipu_rn_coverage_episode_active_uq
  ON ipu_rn_coverage_episode (organization_id, unit_id)
  WHERE resolved_at IS NULL;--> statement-breakpoint
CREATE INDEX ipu_rn_coverage_episode_org_state_idx
  ON ipu_rn_coverage_episode (organization_id, resolved_at, last_verified_at);--> statement-breakpoint
CREATE INDEX ipu_rn_coverage_episode_unit_observed_idx
  ON ipu_rn_coverage_episode (unit_id, first_observed_at);--> statement-breakpoint
ALTER TABLE ipu_rn_coverage_episode ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ipu_rn_coverage_episode FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY ipu_rn_coverage_episode_org ON ipu_rn_coverage_episode
  FOR ALL TO chartwarden_app
  USING (organization_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ipu_rn_coverage_episode TO chartwarden_app;--> statement-breakpoint
GRANT ALL ON ipu_rn_coverage_episode TO chartwarden_admin;--> statement-breakpoint
CREATE TRIGGER ipu_rn_coverage_episode_audit
  AFTER INSERT OR UPDATE OR DELETE ON ipu_rn_coverage_episode
  FOR EACH ROW EXECUTE FUNCTION chartwarden_audit_trigger();
--> statement-breakpoint
CREATE TABLE ipu_rn_coverage_watchdog_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) ON DELETE RESTRICT,
  unit_id uuid NOT NULL REFERENCES inpatient_unit(id) ON DELETE RESTRICT,
  last_observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX ipu_rn_coverage_watchdog_state_unit_uq
  ON ipu_rn_coverage_watchdog_state (organization_id, unit_id);--> statement-breakpoint
ALTER TABLE ipu_rn_coverage_watchdog_state ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ipu_rn_coverage_watchdog_state FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY ipu_rn_coverage_watchdog_state_org ON ipu_rn_coverage_watchdog_state
  FOR ALL TO chartwarden_app
  USING (organization_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ipu_rn_coverage_watchdog_state TO chartwarden_app;--> statement-breakpoint
GRANT ALL ON ipu_rn_coverage_watchdog_state TO chartwarden_admin;--> statement-breakpoint
CREATE TRIGGER ipu_rn_coverage_watchdog_state_audit
  AFTER INSERT OR UPDATE OR DELETE ON ipu_rn_coverage_watchdog_state
  FOR EACH ROW EXECUTE FUNCTION chartwarden_audit_trigger();
