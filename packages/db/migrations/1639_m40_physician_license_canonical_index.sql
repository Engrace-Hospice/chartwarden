-- compat: expand
-- The live FK-index catalog check found that the M40 tenant lookup indexes start with
-- organization_id, while the RESTRICT foreign key to external_physician must be independently
-- index-backed for parent updates/deletes. Keep published migration 1625 immutable.
CREATE INDEX IF NOT EXISTS mdm_physician_license_canonical_physician_idx
  ON mdm_physician_license_evidence (canonical_physician_id);
