-- compat: expand
-- Correct the M40 physician-license evidence audit trigger created by 1625. That published migration was
-- already applied to disposable qualification databases; keep it immutable and make the correction
-- forward-only. pg_temp must be last so a caller-created temporary relation cannot shadow public audit
-- objects during trigger execution.
-- The operation is idempotent and changes only function configuration. Body, owner, grants and trigger
-- bindings remain as established by 1625.
ALTER FUNCTION audit_phi_write_mdm_physician_license_evidence() SET search_path = pg_catalog, public, pg_temp;
