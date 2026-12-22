-- compat: expand
-- Supports the unit_id foreign key of the RN coverage watchdog state: a parent delete scans this column.
CREATE INDEX IF NOT EXISTS ipu_rn_coverage_watchdog_state_unit_id_idx
  ON ipu_rn_coverage_watchdog_state (unit_id);
