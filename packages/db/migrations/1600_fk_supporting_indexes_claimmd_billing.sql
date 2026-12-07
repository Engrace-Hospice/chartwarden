-- compat: expand
-- Supporting indexes for the 17 foreign keys the FK-index live suite reports as unindexed on main
-- (packages/db/migrations/__tests__/fk-index-coverage.live.test.ts, GAP-178; same rule and same fix as 0480).
--
-- WHY. A foreign key whose referencing columns lead no index makes every DELETE/UPDATE of the PARENT row scan the
-- whole child table. These are ON DELETE RESTRICT FKs on hard-deletable parents (claimmd_* evidence/batch/account/stage
-- tables, subscription, support_consent_grant, tenant_clearinghouse_config, commercial_claim, organization), so they are
-- not covered by the suite's soft-deleted-parent exception, and that exception list is not touched.
--
-- HOW THE SET WAS CHOSEN. Re-derived from the CATALOG (`pg_constraint` x `pg_index`) of a database freshly migrated from
-- this tree, by running the suite itself: every FK on a non-partition `public` table whose column list is not, in FK
-- order, the leading prefix of some valid index key. An existing index on only the first column(s), or on the same
-- columns in another order, does not satisfy the suite, so those FKs are included. Column order below is the FK's own.
-- Index name = constraint name + `_idx` (the longest is exactly 63 bytes, the identifier limit).
--
-- EXPAND. Additive and idempotent (`IF NOT EXISTS`); the previous release is unaffected. No table, column, policy, grant
-- or trigger changes, so RLS, tenancy and audit are untouched.
--
-- LOCKS. Plain CREATE INDEX, not CONCURRENTLY: the runner applies each file inside BEGIN/COMMIT (scripts/db/migrate.ts)
-- and CONCURRENTLY cannot run in a transaction block (1453 and 1080 made the same call). Each build takes a SHARE lock
-- that blocks writes to its table, and the locks accumulate until the file commits (16 tables). Production table sizes are
-- not known here; 14 of the 16 tables were created by migrations 1261 through 1504, so they are recent, and the two
-- older ones are claim_submission (0075) and support_session (0051). The wait for the locks
-- is bounded: a session idle in a transaction on one of these tables would otherwise stall the window, and every writer
-- queued behind our request. A lock timeout (SQLSTATE 55P03) rolls the file back whole and it is safe to run again; the
-- timeout bounds the wait, not the index builds, and does not cover a deadlock with a writer that touches two of these
-- tables in the opposite order (Postgres then aborts either this file or that writer, SQLSTATE 40P01). On a large table an operator may
-- pre-build the exact index CONCURRENTLY out of band first (dropping any INVALID leftover): IF NOT EXISTS then records it
-- without a rebuild.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint

-- claimmd_ack_application (evidence_id, organization_id, account_reference, usage) -> claimmd_submission_evidence, FK claimmd_ack_application_evidence_fk
CREATE INDEX IF NOT EXISTS "claimmd_ack_application_evidence_fk_idx" ON "claimmd_ack_application" ("evidence_id", "organization_id", "account_reference", "usage");--> statement-breakpoint
-- claimmd_era_delivery (resolution_id) -> claimmd_era_resolution, FK claimmd_era_delivery_resolution_id_fkey
CREATE INDEX IF NOT EXISTS "claimmd_era_delivery_resolution_id_fkey_idx" ON "claimmd_era_delivery" ("resolution_id");--> statement-breakpoint
-- claimmd_era_posting_event (stage_id) -> claimmd_era_m25_stage, FK claimmd_era_posting_event_stage_id_fkey
CREATE INDEX IF NOT EXISTS "claimmd_era_posting_event_stage_id_fkey_idx" ON "claimmd_era_posting_event" ("stage_id");--> statement-breakpoint
-- claimmd_notice_receipt_observation (evidence_id, organization_id, account_reference, usage) -> claimmd_notice_submission_evidence, FK claimmd_notice_receipt_scope_fk
CREATE INDEX IF NOT EXISTS "claimmd_notice_receipt_scope_fk_idx" ON "claimmd_notice_receipt_observation" ("evidence_id", "organization_id", "account_reference", "usage");--> statement-breakpoint
-- claimmd_response_event (batch_id) -> claimmd_response_batch, FK claimmd_response_event_batch_id_fkey
CREATE INDEX IF NOT EXISTS "claimmd_response_event_batch_id_fkey_idx" ON "claimmd_response_event" ("batch_id");--> statement-breakpoint
-- claimmd_submission_line_evidence (evidence_id, organization_id, account_reference, usage) -> claimmd_submission_evidence, FK claimmd_submission_line_evidence_scope_fk
CREATE INDEX IF NOT EXISTS "claimmd_submission_line_evidence_scope_fk_idx" ON "claimmd_submission_line_evidence" ("evidence_id", "organization_id", "account_reference", "usage");--> statement-breakpoint
-- claimmd_submission_receipt_observation (organization_id) -> organization, FK claimmd_submission_receipt_observation_organization_id_fkey
CREATE INDEX IF NOT EXISTS "claimmd_submission_receipt_observation_organization_id_fkey_idx" ON "claimmd_submission_receipt_observation" ("organization_id");--> statement-breakpoint
-- claimmd_tenant_response_account_credential (account_id, organization_id, usage) -> claimmd_tenant_response_account, FK claimmd_tenant_response_account_credential_account_fk
CREATE INDEX IF NOT EXISTS "claimmd_tenant_response_account_credential_account_fk_idx" ON "claimmd_tenant_response_account_credential" ("account_id", "organization_id", "usage");--> statement-breakpoint
-- claimmd_tenant_response_batch (account_id, organization_id, usage) -> claimmd_tenant_response_account, FK claimmd_tenant_response_batch_account_fk
CREATE INDEX IF NOT EXISTS "claimmd_tenant_response_batch_account_fk_idx" ON "claimmd_tenant_response_batch" ("account_id", "organization_id", "usage");--> statement-breakpoint
-- claimmd_tenant_response_item (batch_id, organization_id, account_id) -> claimmd_tenant_response_batch, FK claimmd_tenant_response_item_batch_fk
CREATE INDEX IF NOT EXISTS "claimmd_tenant_response_item_batch_fk_idx" ON "claimmd_tenant_response_item" ("batch_id", "organization_id", "account_id");--> statement-breakpoint
-- claimmd_tenant_response_item_outcome (item_id, organization_id, account_id) -> claimmd_tenant_response_item, FK claimmd_tenant_response_item_outcome_item_fk
CREATE INDEX IF NOT EXISTS "claimmd_tenant_response_item_outcome_item_fk_idx" ON "claimmd_tenant_response_item_outcome" ("item_id", "organization_id", "account_id");--> statement-breakpoint
-- claim_submission (clearinghouse_config_id, organization_id) -> tenant_clearinghouse_config, FK claim_submission_clearinghouse_config_org_fk
CREATE INDEX IF NOT EXISTS "claim_submission_clearinghouse_config_org_fk_idx" ON "claim_submission" ("clearinghouse_config_id", "organization_id");--> statement-breakpoint
-- commercial_claim (correction_of_claim_id, organization_id) -> commercial_claim, FK commercial_claim_correction_parent_fk
CREATE INDEX IF NOT EXISTS "commercial_claim_correction_parent_fk_idx" ON "commercial_claim" ("correction_of_claim_id", "organization_id");--> statement-breakpoint
-- commercial_claim (correction_root_claim_id, organization_id) -> commercial_claim, FK commercial_claim_correction_root_fk
CREATE INDEX IF NOT EXISTS "commercial_claim_correction_root_fk_idx" ON "commercial_claim" ("correction_root_claim_id", "organization_id");--> statement-breakpoint
-- medicare_notice_render_artifact (render_identity_id) -> medicare_notice_render_identity, FK medicare_notice_render_artifact_render_identity_id_fkey
CREATE INDEX IF NOT EXISTS "medicare_notice_render_artifact_render_identity_id_fkey_idx" ON "medicare_notice_render_artifact" ("render_identity_id");--> statement-breakpoint
-- subscription_statement (subscription_id, organization_id, plan_id) -> subscription, FK subscription_statement_ownership_fk
CREATE INDEX IF NOT EXISTS "subscription_statement_ownership_fk_idx" ON "subscription_statement" ("subscription_id", "organization_id", "plan_id");--> statement-breakpoint
-- support_session (support_consent_grant_id, organization_id) -> support_consent_grant, FK support_session_grant_org_fk
CREATE INDEX IF NOT EXISTS "support_session_grant_org_fk_idx" ON "support_session" ("support_consent_grant_id", "organization_id");
