-- compat: expand
-- Correct SECURITY DEFINER paths on the M23 Claim.MD evidence triggers created or replaced by 1635/1636.
-- Those published migrations were already applied to disposable qualification databases; keep them immutable
-- and make the correction forward-only. pg_temp must be last so a caller-created temporary relation cannot
-- shadow public audit objects during trigger execution.
-- The operation is idempotent and changes only function configuration. Body, owner, grants and trigger
-- bindings remain as established by 1635/1636.
ALTER FUNCTION audit_phi_write_claimmd_notice_evidence() SET search_path = pg_catalog, public, pg_temp;--> statement-breakpoint
ALTER FUNCTION audit_phi_write_claimmd_submission_evidence() SET search_path = pg_catalog, public, pg_temp;
