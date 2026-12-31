-- compat: expand
-- Fixes two live-suite failures that 1614 and 1615 introduce (apps/backend/__tests__/definer-search-path.live.test.ts and
-- packages/db/migrations/__tests__/fk-index-coverage.live.test.ts). A new file, not an edit of those migrations: a private
-- database may already have applied them, so changing their text would drift their checksums (1609 made the same call).
--
-- 1. SECURITY DEFINER search_path. 1614 and 1615 create the two audit writers with `SET search_path = pg_catalog, public`: no
--    `pg_temp`, so Postgres searches the session's temp schema FIRST for a relation or type name. The rule is `pg_temp` LAST on
--    every definer (1486, 1487, 1546 and 1609 set the convention). ALTER FUNCTION changes only that setting: the body, the owner
--    (chartwarden_audit_writer), the SECURITY DEFINER attribute, volatility, trigger bindings and grants are untouched, so each
--    function behaves as 1614 and 1615 left it. Re-run safe: the same SET again is a no-op.
--
-- 2. Foreign-key supporting index. stedi_test_submission_response (authorization_id) -> synthetic_claim_transport_authorization
--    (an ON DELETE RESTRICT FK to a hard-deletable parent) leads no index; the suite requires one that starts with the FK's own
--    columns. Index name = constraint name + `_idx` (56 bytes, under the 63-byte limit).
--
-- EXPAND. Additive and idempotent (`IF NOT EXISTS`); the previous release is unaffected. No table, column, policy, grant or
-- trigger changes, so RLS, tenancy and audit are untouched.
--
-- LOCKS. Plain CREATE INDEX, not CONCURRENTLY: the runner applies each file inside BEGIN/COMMIT (1609, 1600 made the same call).
-- The build takes a SHARE lock on a table created by 1615 that only the isolated Stedi Test database writes, so it is empty or
-- tiny wherever it exists. The wait for the lock is bounded: a lock timeout (SQLSTATE 55P03) rolls the file back whole and it is
-- safe to run again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint

ALTER FUNCTION audit_stedi_test_submission_artifact() SET search_path = pg_catalog, public, pg_temp;--> statement-breakpoint
ALTER FUNCTION audit_stedi_test_submission_response() SET search_path = pg_catalog, public, pg_temp;--> statement-breakpoint

-- stedi_test_submission_response (authorization_id) -> synthetic_claim_transport_authorization, FK stedi_test_submission_response_authorization_id_fkey
CREATE INDEX IF NOT EXISTS "stedi_test_submission_response_authorization_id_fkey_idx" ON "stedi_test_submission_response" ("authorization_id");
