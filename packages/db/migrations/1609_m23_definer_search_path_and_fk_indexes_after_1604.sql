-- compat: expand
-- Fixes two live-suite failures that 1562, 1564 and 1604 introduced on main (CI run 48163392866, merge of PR #1300).
-- A new file, not an edit of those migrations: they are already part of the tree (and 1604 may be applied in a private
-- database), so changing their text would drift their checksums.
--
-- 1. SECURITY DEFINER search_path (apps/backend/__tests__/definer-search-path.live.test.ts). 1604 re-created
--    audit_synthetic_claim_transport_authorization() with `SET search_path = pg_catalog, public`: no `pg_temp`, so Postgres
--    searches the session's temp schema FIRST for a relation or type name. The rule is `pg_temp` LAST on every definer
--    (1486, 1487 and 1546 set the convention). ALTER FUNCTION changes only that setting: the body, the owner
--    (chartwarden_audit_writer, set by 1601 and kept by the CREATE OR REPLACE in 1602 and 1604), the SECURITY DEFINER
--    attribute, volatility, trigger bindings and grants are untouched, so the function behaves as 1604 left it. Like those
--    two CREATE OR REPLACE statements it needs the function's owner or a role that may act as it. Re-run safe: the same SET
--    again is a no-op. It is the only definer the suite reports on main.
--
-- 2. Foreign-key supporting indexes (packages/db/migrations/__tests__/fk-index-coverage.live.test.ts, GAP-178; same rule and
--    same fix as 0480 and 1600). Re-derived from the catalog of a database freshly migrated from main by running the suite:
--    five ON DELETE RESTRICT FKs on hard-deletable parents lead no index. The existing (organization_id, <fk column>) index
--    of 1564 and the scope index of 1562 do not satisfy the suite because they do not start with the FK's own columns.
--    Column order below is the FK's own; index name = constraint name + `_idx` (two names are exactly 63 bytes, the limit).
--
-- EXPAND. Additive and idempotent (`IF NOT EXISTS`); the previous release is unaffected. No table, column, policy, grant or
-- trigger changes, so RLS, tenancy and audit are untouched.
--
-- LOCKS. Plain CREATE INDEX, not CONCURRENTLY: the runner applies each file inside BEGIN/COMMIT and CONCURRENTLY cannot run in a
-- transaction block (1600, 1453 and 1080 made the same call). Each build takes a SHARE lock that blocks writes to its table
-- until the file commits. The three tables were created by 1562, 1564 and 1601, so they are recent; production sizes are not
-- known here (as in 1600).
-- The wait for the locks is bounded: a lock timeout (SQLSTATE 55P03) rolls the file back whole and it is safe to run again.
-- The timeout bounds the wait, not the index builds. On a large table an operator may pre-build the exact index CONCURRENTLY
-- out of band first (dropping any INVALID leftover): IF NOT EXISTS then records it without a rebuild.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint

ALTER FUNCTION audit_synthetic_claim_transport_authorization() SET search_path = pg_catalog, public, pg_temp;--> statement-breakpoint

-- encounter_in_home_respite_evidence (source_encounter_id) -> encounter, FK encounter_in_home_respite_evidence_source_encounter_id_fkey
CREATE INDEX IF NOT EXISTS "encounter_in_home_respite_evidence_source_encounter_id_fkey_idx" ON "encounter_in_home_respite_evidence" ("source_encounter_id");--> statement-breakpoint
-- medicaid_election_history_evidence (admission_id) -> admission, FK medicaid_election_history_evidence_admission_id_fkey
CREATE INDEX IF NOT EXISTS "medicaid_election_history_evidence_admission_id_fkey_idx" ON "medicaid_election_history_evidence" ("admission_id");--> statement-breakpoint
-- medicaid_election_history_evidence (election_period_id) -> election_period, FK medicaid_election_history_evidence_election_period_id_fkey
CREATE INDEX IF NOT EXISTS "medicaid_election_history_evidence_election_period_id_fkey_idx" ON "medicaid_election_history_evidence" ("election_period_id");--> statement-breakpoint
-- medicaid_election_history_evidence (organization_id, supersedes_id) -> medicaid_election_history_evidence, FK medicaid_election_history_evidence_supersedes_org_fk
CREATE INDEX IF NOT EXISTS "medicaid_election_history_evidence_supersedes_org_fk_idx" ON "medicaid_election_history_evidence" ("organization_id", "supersedes_id");--> statement-breakpoint
-- synthetic_claim_transport_authorization (payer_route_id) -> claimmd_medicare_payer_route, FK synthetic_claim_transport_authorization_payer_route_id_fkey
CREATE INDEX IF NOT EXISTS "synthetic_claim_transport_authorization_payer_route_id_fkey_idx" ON "synthetic_claim_transport_authorization" ("payer_route_id");
