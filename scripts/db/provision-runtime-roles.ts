/**
 * ChartWarden — runtime LOGIN-role provisioning (task-15; the deployment precondition the
 * production-readiness audit left open).
 *
 * The migrations define NOLOGIN carrier roles (`chartwarden_app`, `chartwarden_admin`,
 * `chartwarden_destruction` — migration 0157, `tenant_platform_writer`, …) but deliberately never a
 * LOGIN credential (passwords do not belong in migrations). This script, run by an operator with a
 * superuser/owner connection, creates the two runtime login roles the composition root's optional
 * pools connect as:
 *
 *   · `chartwarden_platform_login` → DATABASE_PLATFORM_URL. Inherits the `chartwarden_platform` carrier
 *     (created here, grants enumerated below) and carries the BYPASSRLS ATTRIBUTE — an attribute is
 *     NOT inherited through role membership, so it must sit on the login role itself. Powers: the
 *     M35 §5.2 admin console's cross-tenant reads/writes, the platform-context enumerators (active
 *     orgs for the outbox relay + crons; the M36 D9 sole-tenant membership read), the M34
 *     org-offboarding eraser, and the `platform.bypass_invoked` audit INSERT every
 *     withPlatformContext entry writes.
 *
 *     WX-PR-025 (M33 §2.4 nightly MV refresh — genuinely cross-tenant): `report_mv.*` materialized
 *     views are also OWNED by `chartwarden_platform` here, and — UNLIKE every other use above —
 *     `chartwarden_platform` (the CARRIER, not just the login role) is ALSO given BYPASSRLS directly.
 *     Confirmed empirically: `REFRESH MATERIALIZED VIEW CONCURRENTLY` re-executes the MV's defining
 *     query under privileges resolved through the MV's OWNER (view-owner-style semantics), not the
 *     session role that issues the REFRESH command — so `chartwarden_platform_login`'s own BYPASSRLS
 *     attribute (sufficient for every ordinary query above, issued directly as that role) does NOT
 *     make a refresh see other tenants' rows; only the OWNER's own BYPASSRLS does. This is narrowly
 *     scoped to REFRESH's internal owner-context execution — `chartwarden_platform` stays NOLOGIN, so
 *     nothing can connect directly as it, and nothing in this codebase does `SET ROLE
 *     chartwarden_platform` (ordinary queries against `chartwarden_platform`'s grants already work correctly
 *     via automatic privilege INHERITANCE through `chartwarden_platform_login`, which needs no `SET
 *     ROLE`) — it does not widen what any session can read through the normal connection path.
 *   · `chartwarden_destruction_login` → DATABASE_DESTRUCTION_URL. Plain `IN ROLE chartwarden_destruction`
 *     (0157 already enumerates its DELETE/UPDATE grants + org-pinned RLS policies). NO BYPASSRLS —
 *     destruction is org-scoped by design.
 *   · `chartwarden_audit_archive_login` → the worker's archive pool (CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD, read from .audit-archive.env by
 *     this script and the worker alone; the worker builds the login's connection URL from it). Its one carrier is
 *     `chartwarden_audit_archiver` (migration 1582): the only role with EXECUTE on the audit.archive SECURITY DEFINER functions
 *     (closed audit months read whole, and detached). The platform carrier and login hold none of it and this script takes it back on
 *     every run and refuses to finish if the platform login can still call one. NOBYPASSRLS; a rotation is a re-run.
 *
 * Usage:
 *   PROVISION_DATABASE_URL=postgres://postgres:...@host/db \
 *   CHARTWARDEN_PLATFORM_PASSWORD=... CHARTWARDEN_DESTRUCTION_PASSWORD=... \
 *   bun run db:provision-roles
 *
 * Idempotent: roles are created only when absent; passwords/attributes are re-ALTERed on every run
 * (so a rotation is just a re-run with a new password); grants are additive re-grants.
 *
 * LEAST-PRIVILEGE POSTURE (documented, deliberate): the `chartwarden_platform` carrier's grant list is
 * ENUMERATED below — it is not `chartwarden_admin`. If a platform code path hits a missing grant it
 * fails loudly with 42501 and the fix is one line HERE, reviewed — never a blanket ALL.
 * The carrier holds NO SELECT on `audit_event`: CW-MON-01's security review reads the org-less sign-in events through the three
 * `m4_review_platform_*` SECURITY DEFINER readers (migration 1566; EXECUTE is granted below), whose owner can see org-less rows only.
 * ONE deliberate exception is a role MEMBERSHIP rather than an enumerated grant: `claimmd_capture` (the NOLOGIN role that
 * owns platform-side Claim.MD capture, inbox, resolution and delivery privileges, enumerated in migrations 1350/1351/1353/1354/1356/1357/1358/1360/1396),
 * granted here exactly as those migrations grant it when the carrier already exists. Migration 1567 removes its table-wide
 * and column-level SELECT plus the permissive policy on tenant-owned `claimmd_era_m25_stage`; no central capture or dispatcher
 * reads that M25 stage. This provisioner repeats only the membership needed for the other capture tables and does not restore stage access.
 */
import { readFileSync } from "node:fs";
import { Client } from "pg";

function runtimePassword(name: string): string | undefined {
  const inline = process.env[name];
  const file = process.env[`${name}_FILE`];
  if (inline !== undefined && file) {
    throw new Error(
      `${name} and ${name}_FILE cannot both be set; keep the password out of env_file`,
    );
  }
  if (!file) return inline;
  const value = readFileSync(file, "utf8").trimEnd();
  if (!value) throw new Error(`${name}_FILE is empty`);
  return value;
}

const url = process.env.PROVISION_DATABASE_URL ?? process.env.DATABASE_SUPERUSER_URL;
const platformPassword = process.env.CHARTWARDEN_PLATFORM_PASSWORD;
const destructionPassword = process.env.CHARTWARDEN_DESTRUCTION_PASSWORD;
// M36 WP 2.13: the only login that may call m36_reseal_message_revision (migration 1090). Operator-held, never an app credential.
const bodyBackfillPassword = process.env.CHARTWARDEN_BODY_BACKFILL_PASSWORD;
const m25EvaluatorPassword = runtimePassword("CHARTWARDEN_M25_EVALUATOR_PASSWORD");
const revokeM25Evaluator = process.env.CHARTWARDEN_M25_EVALUATOR_REVOKE === "true";
const m25EraSourcePassword = runtimePassword("CHARTWARDEN_M25_ERA_SOURCE_PASSWORD");
const revokeM25EraSource = process.env.CHARTWARDEN_M25_ERA_SOURCE_REVOKE === "true";
// CW-MON-01 follow-up 2: the only login that may run the audit.archive job's functions. Production delivers the password through the optional
// .audit-archive.env (provision and worker only), so an absent file and an empty value are both "unset".
const auditArchivePassword = runtimePassword("CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD") || undefined;
const revokeAuditArchive = process.env.CHARTWARDEN_AUDIT_ARCHIVE_REVOKE === "true";

if (!url) {
  console.error("PROVISION_DATABASE_URL (superuser/owner) is required");
  process.exit(1);
}
if (
  !platformPassword &&
  !destructionPassword &&
  !bodyBackfillPassword &&
  !m25EvaluatorPassword &&
  !revokeM25Evaluator &&
  !m25EraSourcePassword &&
  !revokeM25EraSource &&
  !auditArchivePassword &&
  !revokeAuditArchive
) {
  console.error(
    "set CHARTWARDEN_PLATFORM_PASSWORD, CHARTWARDEN_DESTRUCTION_PASSWORD and/or CHARTWARDEN_BODY_BACKFILL_PASSWORD (≥16 chars) — nothing to provision otherwise",
  );
  process.exit(1);
}
for (const [name, pw] of [
  ["CHARTWARDEN_PLATFORM_PASSWORD", platformPassword],
  ["CHARTWARDEN_DESTRUCTION_PASSWORD", destructionPassword],
  ["CHARTWARDEN_BODY_BACKFILL_PASSWORD", bodyBackfillPassword],
  ["CHARTWARDEN_M25_EVALUATOR_PASSWORD", m25EvaluatorPassword],
  ["CHARTWARDEN_M25_ERA_SOURCE_PASSWORD", m25EraSourcePassword],
  ["CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD", auditArchivePassword],
] as const) {
  if (pw !== undefined && pw.length < 16) {
    console.error(`${name} must be ≥16 characters`);
    process.exit(1);
  }
}
// The archive password becomes the password of the worker's connection URL (auditArchiveDatabaseUrl), and an operator may also splice it into
// DATABASE_AUDIT_ARCHIVE_URL by hand: a character with a meaning in a URL (/ @ : ? # %) would break the URL or misdirect the connection,
// and the pool is lazy, so it would only show when the job runs.
if (
  auditArchivePassword !== undefined &&
  (!/^[A-Za-z0-9._~-]+$/.test(auditArchivePassword) || auditArchivePassword.startsWith("REPLACE_"))
) {
  console.error(
    "CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD must be URL-safe (letters, digits, . _ ~ -) and not the example placeholder, for example `openssl rand -hex 24`",
  );
  process.exit(1);
}

/** The M35 §5.2 / M34 platform surface the carrier may read cross-tenant (SELECT). */
const PLATFORM_READ_TABLES = [
  // M1/M2 spine — the enumerators (active orgs; the M36 D9 sole-tenant membership read).
  "organization",
  // ADR-0049 D3: retired slugs are never reused, so the New tenant form's availability check reads them (names only, no PHI).
  "organization_slug_alias",
  "membership",
  "patient",
  // M1 feature flags - the M34 platform + tenant flag admin reads every tenant's flag rows (GAP-164).
  "feature_flag",
  // M4 destruction ceremony facts (certificate approval + active legal holds).
  "destruction_certificate",
  "legal_hold",
  // M34 control plane.
  "tenant_account",
  "tenant_account_status_event",
  "tenant_signup_intent",
  "tenant_signup_token",
  "tenant_invitation",
  "onboarding_task",
  "onboarding_task_template",
  "tenant_go_live_attestation",
  // Slice 7 (migration 1482): the operators' help inbox reads every tenant's requests; UPDATE is by column only (below).
  "tenant_help_request",
  "support_consent_grant",
  "support_session",
  "support_session_event",
  "platform_tenant_baa_record",
  "tenant_key_ring",
  "tenant_key_destruction_log",
  "tenant_export_job",
  "tenant_export_job_event",
  "dsar_export_job",
  "dsar_export_job_event",
  // M35 subscription billing (org-scoped rows read cross-tenant by the admin console).
  "plan",
  "plan_meter",
  "subscription",
  "subscription_state_history",
  "invoice",
  "invoice_line",
  "payment_method",
  "refund",
  "dunning_state",
  "promo_code",
  "promo_code_application",
  "usage_event",
  "usage_period_aggregate",
  "patient_active_period",
  "user_active_period",
  // ADR-0110 — the claims-billing add-on catalog and the per-org add-on rows (admin console list + usage).
  "addon",
  "subscription_addon",
  // Slice 2 (tenant pricing) — the census bands of a plan, the signed contract, the daily census and the monthly statement.
  "plan_census_band",
  "subscription_contract",
  "subscription_contract_mode",
  "patient_census_daily",
  "subscription_statement",
  "subscription_statement_review",
  // WX-PR-025 — M33 §2.4 nightly MV refresh source tables (see MV_REFRESH_MATERIALIZED_VIEWS below):
  // the refresh's re-executed defining query needs a real SELECT grant on each MV's source table,
  // independent of (in addition to) the owner-role BYPASSRLS that lets it see every tenant's rows.
  "admission", // mv_census_org_daily
  "encounter", // mv_encounter_productivity_membership_day
  "evv_event", // mv_evv_compliance_org_week
  // M28 §4.8 fhir.capability-snapshot-validator — re-reads the platform-shared signed snapshot before its
  // one-time INSERT (see PLATFORM_PROVISION_INSERT_TABLES).
  "fhir_capability_snapshot",
] as const;

/**
 * WX-PR-025 — the `report_mv.*` materialized views `chartwarden_platform` must OWN so the nightly
 * `report.mv_refresh` job (M33 §2.4) can genuinely `REFRESH MATERIALIZED VIEW CONCURRENTLY` a
 * cross-tenant rollup. Enumerated like everything else in this script (not a catalog-driven loop) —
 * a new MV added to `materialized_view_metadata` needs its schema-qualified name added here too, or
 * its own nightly refresh will hit the identical `permission denied` this migration fixes.
 */
const MV_REFRESH_MATERIALIZED_VIEWS = [
  "report_mv.mv_census_org_daily",
  "report_mv.mv_encounter_productivity_membership_day",
  "report_mv.mv_evv_compliance_org_week",
] as const;

/**
 * WX-PR-025 — the SECURITY DEFINER platform-writer functions (migrations 0186/0187/0188) that M33's
 * `mvRefresh`/`lagProbe` workers reach when `platformDb` is `chartwarden_platform_login`: the mandatory
 * `platform.bypass_invoked` audit write every `withPlatformContext` entry makes, the nullable-org
 * outbox emit (mvRefresh's 3 lifecycle events + lagProbe's threshold-transition events), and the
 * report_run/materialized_view_metadata platform writes WX-PR-024 added. Each is already narrowly
 * scoped in its own migration (organization_id hardcoded, never caller-supplied) — this only extends
 * WHO may call them, not what they can do.
 */
const PLATFORM_WRITER_FUNCTIONS = [
  "audit_writer_insert_platform_event(text, text, uuid, text, text, text, jsonb, text)",
  "report_writer_insert_platform_outbox_event(text, text, uuid, jsonb)",
  "report_writer_insert_platform_report_run(uuid, text, text, uuid, timestamptz, text, int)",
  "report_writer_update_platform_report_run(uuid, timestamptz, jsonb)",
  "report_writer_update_platform_mv_metadata(text, jsonb)",
  // F-033/#93 — the `platform.partition_rotate` cron's two entry points (migration 0224). Creating a
  // partition needs OWNERSHIP of the parent table, which `chartwarden_platform` deliberately does not have
  // and should not be given: making it a DDL role to solve a monthly maintenance task would hand every
  // platform job the ability to reshape the schema. `rotate_time_partitions` is SECURITY DEFINER and
  // takes an integer — every identifier it executes comes from `pg_catalog`, none from the caller — so
  // this grant widens WHO may rotate partitions, not what the platform role can do to the schema.
  "rotate_time_partitions(int)",
  "time_partition_coverage()",
  // The `audit.archive` job's three entry points (migration 0432: audit_archive_candidates, _read_batch, 1053: _detach) are NOT here:
  // since migration 1582 only the `chartwarden_audit_archiver` duty role may call them (AUDIT_ARCHIVE_FUNCTIONS below).
  // M34 onboarding wizard: is this user ChartWarden platform staff? The compliance officer and the go-live attester must not
  // be (migration 1097's SECURITY DEFINER holder reader; user ids only, platform-owned roles only). The platform pool reads it
  // when approval re-checks the attester, the tenant pool already holds EXECUTE from the migration.
  "m34_platform_role_holders(text[])",
  // M23 operator-reviewed Stedi Test route administration (migration 1630). These SECURITY DEFINER
  // functions validate the active platform_ops membership again; the carrier grants do not let
  // chartwarden_app or a tenant administrator write or reactivate a route.
  "m23_approve_stedi_test_payer_route(uuid,uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,text,text,text,integer,date,date,text,uuid,uuid,uuid,timestamptz,text)",
  "m23_transition_stedi_test_payer_route(uuid,uuid,integer,text,text,text,uuid,uuid,uuid,timestamptz,text)",
] as const;

/**
 * CW-MON-01 follow-up 2 (migration 1582) — the audit.archive job's SECURITY DEFINER functions (0432, 1053). One of them returns WHOLE rows
 * of every tenant's closed audit months and one detaches a closed month from `audit_event`, so only the `chartwarden_audit_archiver` duty
 * role holds EXECUTE; the platform carrier and login never do. Revoked from the carrier on every run (an older provisioner or a hand grant
 * cannot leave one behind) and checked against the login's effective privilege at the end of the platform block.
 */
const AUDIT_ARCHIVE_FUNCTIONS = [
  "audit_archive_candidates(integer)",
  "audit_archive_read_batch(text, uuid, integer)",
  "audit_archive_detach(text, bigint, boolean)",
] as const;

/** The M35 platform-only tables (migration 0143 — RLS with no chartwarden_app grant): full write. */
const PLATFORM_WRITE_TABLES = [
  "revenue_recognition_snapshot",
  "stripe_webhook_event",
  "patient_pseudonym_key",
  "stripe_api_call_audit",
  "platform_retained_invoice",
  "platform_retained_invoice_line",
] as const;

/** The §5.2 admin ACTIONS' mutation surface (refunds / dunning / promos) — INSERT+UPDATE only. */
const PLATFORM_MUTATE_TABLES = [
  // Slice 2 — the daily census snapshot and the monthly statement (a final row is frozen by its trigger). Tenants hold SELECT only.
  // `plan` and `plan_census_band` are NOT here: their grants are narrower than INSERT + table-wide UPDATE (see PLAN_PLATFORM_UPDATE_COLUMNS).
  "patient_census_daily",
  "subscription_statement",
  // ADR-0110 — platform-only grant/cancel of the claims-billing add-on (tenants hold SELECT only).
  "subscription_addon",
  "refund",
  "dunning_state",
  "promo_code",
  "promo_code_application",
] as const;

/** Narrow write surface required by the M34 tenant-provisioning saga and invitation acceptance. */
const PLATFORM_PROVISION_INSERT_TABLES = [
  "organization",
  "outbox_event",
  "tenant_account",
  "tenant_account_status_event",
  "tenant_key_destruction_log",
  "tenant_invitation",
  // M28 — the validator persists the signed CapabilityStatement once per release (INSERT only: a snapshot
  // is evidence and is never updated or deleted by the platform role).
  "fhir_capability_snapshot",
  // GAP-163: the support-session close sweep appends the `session.close` ledger row; slice 7 (7S): the operator's writes while a
  // session is open append `ops.write` rows, and the carrier is the only role that may (migration 1484 pins the tenant role).
  "support_session_event",
  // Slice 7 (7S, migration 1484): the platform route that starts a session inserts it (in the TENANT's organization). The carrier had
  // SELECT and UPDATE here but no INSERT, so an HTTP start answered 42501 even with the ports bound.
  "support_session",
  // GAP-164: `FeatureFlagAdmin.upsert` runs on the platform pool (a NULL-org global flag is unwritable from a tenant
  // connection by design); without these two grants every platform / tenant flag write was a 42501.
  "feature_flag",
  // Slice 2 — onboarding step 2 creates the tenant's subscription (INSERT; its UPDATE is by column only, see SUBSCRIPTION_PLATFORM_UPDATE_COLUMNS) and its signed contract.
  "subscription",
  "subscription_state_history",
  "subscription_contract",
  "subscription_contract_mode",
  "subscription_statement_review",
] as const;

const PLATFORM_PROVISION_UPDATE_TABLES = [
  "tenant_account",
  "tenant_key_ring",
  "tenant_signup_intent",
  "tenant_invitation",
  // GAP-164: the platform-ops onboarding skip.
  "onboarding_task",
  "feature_flag",
] as const;

/**
 * The `subscription` columns the platform carrier may UPDATE: exactly what the admin pause / resume / cancel write
 * (`adminPauseSubscription`, `adminResumeSubscription`, `adminCancelSubscription`, which run on this carrier through
 * `m35PlatformRunner`). Deliberately NOT here: `organization_id`, `plan_id` (a carrier that could re-point a subscription would move a
 * tenant's contract onto another plan or organisation), the billing period, trial, dunning and Stripe columns.
 */
const SUBSCRIPTION_PLATFORM_UPDATE_COLUMNS = [
  "status",
  "paused_at",
  "paused_until",
  "canceled_at",
  "cancel_at_period_end",
  "updated_at",
] as const;

/**
 * The `plan` columns the platform carrier may UPDATE (slice 2 plan editor + the legacy flat-tier editor). Deliberately NOT here: `id`,
 * `slug`, `tier`, `cadence`, `family_slug`, `version`, `supersedes_plan_id`, `created_at`. A published version's freeze keys on its
 * tier, so a carrier that could change `tier` could un-freeze a plan the database is meant to hold still; identity and lineage columns
 * are set at INSERT and never rewritten. The guard triggers (migration 1411) refuse the same changes even to a superuser.
 */
const PLAN_PLATFORM_UPDATE_COLUMNS = [
  "name",
  "description",
  "currency_code",
  "base_price_cents",
  "trial_period_days",
  "is_active",
  "valid_from",
  "valid_to",
  "deprecated_at",
  "stripe_product_id",
  "stripe_price_id",
  "per_user_price_cents",
  "billing_software_bps",
  "managed_billing_bps",
  "contract_term_months",
  "implementation_fee_cents",
  "minimum_monthly_cents",
  "published_at",
  "updated_at",
] as const;

/** The destruction_certificate columns the platform carrier may update: the same set as the app role (migration 1159), never the spend columns or data_class. */
const DESTRUCTION_CERTIFICATE_PLATFORM_UPDATE_COLUMNS = [
  "status",
  "approved_by",
  "executed_at",
  "record_count",
  "refusal_reason",
  "refused_rows_by_module",
  "dek_destroyed_at",
  "certificate_pdf_ref",
] as const;

/** The M34 org-offboarding eraser's DELETE targets (its 8 erase* methods, and the help requests its grant method removes first). */
const PLATFORM_ERASE_TABLES = [
  "onboarding_task",
  // Slice 7: the organization's help requests go before its grants (the grant FK restricts).
  "tenant_help_request",
  "support_consent_grant",
  "support_session",
  "platform_tenant_baa_record",
  "tenant_invitation",
  "tenant_signup_intent",
  "tenant_signup_token",
  "tenant_export_job",
  "tenant_export_job_event",
] as const;

async function main(): Promise<void> {
  const db = new Client({ connectionString: url });
  await db.connect();
  const run = async (sqlText: string): Promise<void> => {
    await db.query(sqlText);
  };
  const quoteLiteral = (v: string): string => `'${v.replaceAll("'", "''")}'`;

  const quoteIdentifier = (v: string): string => `"${v.replaceAll('"', '""')}"`;
  const terminateRoleSessions = async (roleName: string): Promise<void> => {
    await db.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND pid <> pg_backend_pid()",
      [roleName],
    );
  };
  const clearMemberships = async (loginName: string): Promise<void> => {
    const memberships = await db.query<{ role_name: string }>(
      "SELECT granted.rolname AS role_name FROM pg_auth_members membership " +
        "JOIN pg_roles granted ON granted.oid = membership.roleid " +
        "JOIN pg_roles member ON member.oid = membership.member " +
        "WHERE member.rolname = $1",
      [loginName],
    );
    for (const { role_name } of memberships.rows) {
      await run(`REVOKE ${quoteIdentifier(role_name)} FROM ${quoteIdentifier(loginName)};`);
    }
    // Also clear reverse memberships. A role that is a member OF this login inherits
    // its carrier grants even though the login itself has no unexpected memberships.
    const reverseMemberships = await db.query<{ member_name: string }>(
      "SELECT member.rolname AS member_name FROM pg_auth_members membership " +
        "JOIN pg_roles granted ON granted.oid = membership.roleid " +
        "JOIN pg_roles member ON member.oid = membership.member " +
        "WHERE granted.rolname = $1 AND member.rolname <> $1",
      [loginName],
    );
    for (const { member_name } of reverseMemberships.rows) {
      await run(`REVOKE ${quoteIdentifier(loginName)} FROM ${quoteIdentifier(member_name)};`);
    }
  };
  const assertNoOwnedObjects = async (roleName: string): Promise<void> => {
    const owned = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_shdepend " +
        "WHERE refclassid = 'pg_authid'::regclass " +
        "AND refobjid = (SELECT oid FROM pg_roles WHERE rolname = $1) AND deptype = 'o'",
      [roleName],
    );
    if (Number(owned.rows[0]?.count ?? "0") > 0)
      throw new Error(`${roleName} owns database objects; refusing runtime-role provisioning`);
  };
  const assertSafeCarrier = async (roleName: string, approvedLogin: string): Promise<void> => {
    const { rows } = await db.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolreplication: boolean;
      rolbypassrls: boolean;
      rolinherit: boolean;
      has_memberships: boolean;
    }>(
      "SELECT r.rolcanlogin,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolreplication," +
        "r.rolbypassrls,r.rolinherit,(EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) " +
        "OR EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member " +
        "WHERE m.roleid=r.oid AND member.rolname<>$2)) AS has_memberships " +
        "FROM pg_roles r WHERE r.rolname=$1",
      [roleName, approvedLogin],
    );
    const role = rows[0];
    if (
      !role ||
      role.rolcanlogin ||
      role.rolsuper ||
      role.rolcreatedb ||
      role.rolcreaterole ||
      role.rolreplication ||
      role.rolbypassrls ||
      role.rolinherit ||
      role.has_memberships
    )
      throw new Error(
        `${roleName} has unexpected attributes or memberships; refusing runtime-role provisioning`,
      );
  };
  const provisionIsolatedLogin = async (
    loginName: string,
    carrierName: string,
    password: string,
  ): Promise<void> => {
    await assertSafeCarrier(carrierName, loginName);
    await assertNoOwnedObjects(carrierName);
    await run(
      `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = ${quoteLiteral(loginName)}) THEN CREATE ROLE ${quoteIdentifier(loginName)}; END IF; END $$;`,
    );
    await assertNoOwnedObjects(loginName);
    // Revoke even the approved membership first so an old ADMIN OPTION cannot survive rotation.
    await clearMemberships(loginName);
    await run(
      `ALTER ROLE ${quoteIdentifier(loginName)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT PASSWORD ${quoteLiteral(password)};`,
    );
    await run(`GRANT ${quoteIdentifier(carrierName)} TO ${quoteIdentifier(loginName)};`);
    // A rotated password must also cut the sessions opened with the old one (a leaked credential's connection would
    // otherwise stay usable); the isolated process reconnects with the new secret file.
    await terminateRoleSessions(loginName);
  };
  const revokeIsolatedLogin = async (loginName: string): Promise<void> => {
    await run(
      `ALTER ROLE ${quoteIdentifier(loginName)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD NULL;`,
    );
    await clearMemberships(loginName);
    // Keep revocation explicit even if a future ALTER ROLE normalization changes its option list.
    await run(`ALTER ROLE ${quoteIdentifier(loginName)} PASSWORD NULL;`);
    await terminateRoleSessions(loginName);
  };

  try {
    if (revokeM25Evaluator) {
      await revokeIsolatedLogin("chartwarden_m25_evaluator_login");
      console.log("✓ chartwarden_m25_evaluator_login disabled and active sessions terminated");
    } else if (m25EvaluatorPassword) {
      const carrier = await db.query(
        "SELECT 1 FROM pg_roles WHERE rolname = 'chartwarden_m25_evaluator'",
      );
      if (carrier.rowCount === 0)
        throw new Error("chartwarden_m25_evaluator is missing — apply migration 1547 first");
      await provisionIsolatedLogin(
        "chartwarden_m25_evaluator_login",
        "chartwarden_m25_evaluator",
        m25EvaluatorPassword,
      );
      console.log(
        "✓ chartwarden_m25_evaluator_login provisioned (least-privilege, isolated carrier)",
      );
    }
    if (revokeM25EraSource) {
      await revokeIsolatedLogin("chartwarden_m25_era_source_login");
      console.log("✓ chartwarden_m25_era_source_login disabled and active sessions terminated");
    } else if (m25EraSourcePassword) {
      await provisionIsolatedLogin(
        "chartwarden_m25_era_source_login",
        "chartwarden_m25_era_source",
        m25EraSourcePassword,
      );
      console.log("✓ chartwarden_m25_era_source_login provisioned (function-only source reader)");
    }
    if (revokeAuditArchive) {
      await revokeIsolatedLogin("chartwarden_audit_archive_login");
      console.log("✓ chartwarden_audit_archive_login disabled and active sessions terminated");
    } else if (auditArchivePassword) {
      const carrier = await db.query(
        "SELECT 1 FROM pg_roles WHERE rolname = 'chartwarden_audit_archiver'",
      );
      if (carrier.rowCount === 0)
        throw new Error("chartwarden_audit_archiver is missing — apply migration 1582 first");
      await provisionIsolatedLogin(
        "chartwarden_audit_archive_login",
        "chartwarden_audit_archiver",
        auditArchivePassword,
      );
      console.log(
        "✓ chartwarden_audit_archive_login provisioned (audit.archive duty only, NOBYPASSRLS)",
      );
      console.log(
        "  → give the worker (the audit.archive job) the same password as CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD (production: .audit-archive.env, loaded by provision and worker only); it builds the login's URL itself. Elsewhere set DATABASE_AUDIT_ARCHIVE_URL=postgres://chartwarden_audit_archive_login:<pw>@<host>/<db>",
      );
    }
    if (platformPassword) {
      // ── the chartwarden_platform carrier + its enumerated grants ─────────────────────────────────
      await run(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chartwarden_platform') THEN
          CREATE ROLE chartwarden_platform NOLOGIN;
        END IF;
      END $$;`);
      await run("GRANT USAGE ON SCHEMA public TO chartwarden_platform;");
      for (const t of PLATFORM_READ_TABLES) {
        await run(`GRANT SELECT ON "${t}" TO chartwarden_platform;`);
      }
      // CW-MON-01 (migration 1566) — the security review's platform lane reads the org-less authentication events through three
      // bounded SECURITY DEFINER readers, never `audit_event` itself: EXECUTE on them, and the column grant migration 1561 gave
      // the carrier is revoked on every run (a re-run of an older provisioner cannot leave the broad grant behind).
      // Guarded: a database that has not had migration 1566 yet has no readers to grant (the review's platform lane then fails
      // loudly at its first read, and the migration itself grants EXECUTE when it runs).
      for (const fn of [
        "m4_review_platform_signals(text[], timestamptz, timestamptz, integer, boolean)",
        "m4_review_platform_cursor()",
        "m4_review_platform_raised_alerts(timestamptz, text[])",
      ]) {
        await run(`DO $$ BEGIN
          IF to_regprocedure('public.${fn}') IS NOT NULL THEN
            GRANT EXECUTE ON FUNCTION public.${fn} TO chartwarden_platform;
          END IF;
        END $$;`);
      }
      await run(
        'REVOKE SELECT ("id", "created_at", "organization_id", "actor_user_id", "event_type", "context") ON "audit_event" FROM chartwarden_platform;',
      );
      // M36 WP 2.13 (migration 1089) — the boot check counts message rows still on the legacy body envelope across
      // tenants. COLUMN grants on the scheme marker (generated from body_cipher's first byte) only: the platform login
      // can count the scheme, never read a byte of ciphertext or any message content.
      for (const t of ["message", "message_revision"]) {
        await run(
          `GRANT SELECT ("organization_id", "body_envelope_version") ON "${t}" TO chartwarden_platform;`,
        );
      }
      // Migration 1094: the poll option label carries the same marker under its own column name.
      await run(
        'GRANT SELECT ("organization_id", "label_envelope_version") ON "message_poll_option" TO chartwarden_platform;',
      );
      // F-236 — the M32 backend health sweep (worker) is the only writer of these two columns. A COLUMN
      // grant, not table UPDATE: the platform role may record a probe result, never re-pin a model, flip
      // `zdr_status`, or reactivate a backend (those stay `chartwarden_admin`, db:sync:ai-backends).
      await run('GRANT SELECT ON "ai_model_backend" TO chartwarden_platform;');
      await run(
        'GRANT UPDATE (last_health_status, last_health_check_at) ON "ai_model_backend" TO chartwarden_platform;',
      );
      // Central Claim.MD capture (migrations 1350 / 1356): the platform carrier reaches the account-wide response and ERA
      // streams/inboxes through membership of the NOLOGIN `claimmd_capture` role. Migration 1567 removes its former stage-table
      // read because capture and dispatch never read tenant-owned M25 ERA staging. The migrations grant the
      // membership only if `chartwarden_platform` already exists when they run, and nothing but this provisioner creates
      // it, so a fresh database (migrate, then provision) would leave the platform login with "permission denied" on every
      // central Claim.MD table. Repeat the grant here, like the other conditional carrier grants; it is idempotent and
      // skipped when the capture role is absent (provisioning before the first migrate: the migration then grants it).
      await run(`DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'claimmd_capture') THEN
          GRANT claimmd_capture TO chartwarden_platform;
        END IF;
      END $$;`);
      // M23 Claim.MD webhook (migration 1322): the receipt table is platform-only (the route stores, the sweep settles; no
      // DELETE: retention clears the cipher column). The sweep resolves a tenant from two COLUMN grants only: the
      // platform-unique provider NPI and the platform-unique live control number.
      // UPDATE is COLUMN-level: only what the sweep settles and the retention pass clears, never the stored receipt
      // (usage, ids, event_type/time, payload_sha256). REVOKE first so a re-provision takes back an older table grant.
      await run('GRANT SELECT, INSERT ON "claimmd_webhook_event" TO chartwarden_platform;');
      await run('REVOKE UPDATE ON "claimmd_webhook_event" FROM chartwarden_platform;');
      await run(
        'GRANT UPDATE ("derived_organization_id", "derived_provider_entity_id", "last_error_class", "processing_outcome", "entitlement_checked_at", "processed_at", "attempt_count", "payload_cipher", "payload_key_ref", "payload_cleared_at") ON "claimmd_webhook_event" TO chartwarden_platform;',
      );
      // The BAA register links only a signed BAA filed for the record's own tenant, judged in the write's transaction (the platform
      // credential writes the register): COLUMNS of `document` (its id, its organization and its kind), never a title, a patient or an
      // object key, and no other document table. Migration 1477 adds two more: the creator's membership id (go-live approval refuses the
      // operator who uploaded the signed agreement) and the lifecycle status (a destroyed tombstone is not a filed agreement).
      await run(
        'GRANT SELECT ("id", "organization_id", "aggregate_type", "created_by_membership_id", "status") ON "document" TO chartwarden_platform;',
      );
      // The NPI-verification admin list (migration 1326) also names the entity: legal_name joins that column grant.
      await run(
        'GRANT SELECT ("id", "organization_id", "npi", "legal_name") ON "provider_entity" TO chartwarden_platform;',
      );
      // Migration 1326: platform staff verify / revoke NPI ownership; the sweep routes only on a live verification.
      // No DELETE: a revoked row stays as evidence. UPDATE is COLUMN-level (revocation only): a verified npi or its
      // evidence can never be rewritten. REVOKE first so a re-provision takes back an older table grant.
      await run('GRANT SELECT, INSERT ON "provider_npi_verification" TO chartwarden_platform;');
      await run('REVOKE UPDATE ON "provider_npi_verification" FROM chartwarden_platform;');
      await run(
        'GRANT UPDATE ("revoked_at", "revoked_by_membership_id", "updated_at") ON "provider_npi_verification" TO chartwarden_platform;',
      );
      // Migration 1328: the platform operator approves or revokes a go-live attestation the tenant's compliance officer
      // filed. No INSERT (the tenant files it) and no DELETE (it is history); UPDATE is COLUMN-level, approve / revoke only,
      // so the attester, the time and the note can never be rewritten. REVOKE first so a re-provision takes back a table grant.
      // Migration 1332: the platform BAA register. INSERT and UPDATE are COLUMN-level: INSERT names what the create route
      // writes (not the subcontractor set or the tenant officer's attestation), UPDATE (status, dates, breach contacts,
      // document link, last writer), so a record's tenant / organisation / addendum version, who filed it and the tenant
      // compliance officer's attestation can never be rewritten from the platform side. SELECT and DELETE come from the
      // lists above.
      await run('REVOKE INSERT, UPDATE ON "platform_tenant_baa_record" FROM chartwarden_platform;');
      await run(
        'GRANT INSERT ("organization_id", "tenant_account_id", "addendum_version", "baa_status", "executed_on", "effective_on", "expires_on", "breach_notification_contact_email", "breach_notification_contact_phone", "document_id", "recorded_by_user_id") ON "platform_tenant_baa_record" TO chartwarden_platform;',
      );
      await run(
        'GRANT UPDATE ("baa_status", "executed_on", "effective_on", "expires_on", "breach_notification_contact_email", "breach_notification_contact_phone", "document_id", "updated_by_user_id") ON "platform_tenant_baa_record" TO chartwarden_platform;',
      );
      // Migration 1425: platform ops add or re-edit a non-canonical onboarding step. INSERT is table-wide (Drizzle's insert
      // names every column); UPDATE is COLUMN-level (the upsert's set), so a step's key, owner role and settings can never be
      // rewritten from the platform side. NOT `is_canonical`: the route never writes it (migration 1476 revokes it, and a trigger
      // refuses the carrier any canonical row). REVOKE first so a re-provision takes back an older table-wide or column grant.
      await run('REVOKE UPDATE ON "onboarding_task_template" FROM chartwarden_platform;');
      await run('GRANT INSERT ON "onboarding_task_template" TO chartwarden_platform;');
      await run(
        'GRANT UPDATE ("display_label", "description", "canonical_order") ON "onboarding_task_template" TO chartwarden_platform;',
      );
      // subscription_contract and subscription_contract_mode: INSERT above and never UPDATE (a signed contract does not change; the mode
      // history is append-only). REVOKE so a re-provision takes back any older table-wide or column grant.
      await run('REVOKE UPDATE ON "subscription_contract" FROM chartwarden_platform;');
      await run('REVOKE UPDATE ON "subscription_contract_mode" FROM chartwarden_platform;');
      // subscription: INSERT above (onboarding step 2), UPDATE by COLUMN only (the admin pause / resume / cancel). REVOKE first so a
      // re-provision takes back any older table-wide grant.
      await run('REVOKE UPDATE ON "subscription" FROM chartwarden_platform;');
      await run(
        `GRANT UPDATE (${SUBSCRIPTION_PLATFORM_UPDATE_COLUMNS.map((c) => `"${c}"`).join(", ")}) ON "subscription" TO chartwarden_platform;`,
      );
      // plan (slice 2): the editor INSERTs a draft and UPDATEs by COLUMN (never tier, slug, family, version, cadence, lineage,
      // created_at); the bands of a draft are only ever inserted and deleted, never updated in place. REVOKE first so a
      // re-provision takes back an older table-wide grant.
      await run('GRANT INSERT ON "plan" TO chartwarden_platform;');
      await run('REVOKE UPDATE ON "plan" FROM chartwarden_platform;');
      await run(
        `GRANT UPDATE (${PLAN_PLATFORM_UPDATE_COLUMNS.map((c) => `"${c}"`).join(", ")}) ON "plan" TO chartwarden_platform;`,
      );
      await run('GRANT INSERT, DELETE ON "plan_census_band" TO chartwarden_platform;');
      await run('REVOKE UPDATE ON "plan_census_band" FROM chartwarden_platform;');
      await run('REVOKE UPDATE ON "tenant_go_live_attestation" FROM chartwarden_platform;');
      await run(
        'GRANT UPDATE ("status", "approved_by_membership_id", "approved_by_user_id", "approved_at", "approval_reason", "revoked_by_membership_id", "revoked_by_user_id", "revoked_at", "revoke_reason", "updated_at") ON "tenant_go_live_attestation" TO chartwarden_platform;',
      );
      // tenant_help_request (migrations 1482, 1483): an operator's Resolve and the system sweep close a request, and the retention sweep
      // replaces a closed request's message with a placeholder. COLUMN-level UPDATE on the close columns plus `message` and
      // `message_purged_at` only, so the consent link, the approver and the requester can never be rewritten from the platform side
      // (the guard trigger lets `message` change only that one way, 90 days after the request closed).
      // REVOKE first so a re-provision takes back an older table-wide or column grant.
      await run('REVOKE UPDATE ON "tenant_help_request" FROM chartwarden_platform;');
      await run(
        'GRANT UPDATE ("status", "closed_by_actor_kind", "closed_by_user_id", "closed_at", "close_note", "updated_at", "message", "message_purged_at") ON "tenant_help_request" TO chartwarden_platform;',
      );
      // Approval re-checks the attester against the membership as it is NOW (still active, still holds compliance_officer).
      // Role grants are not a platform-wide read: COLUMN grants on exactly the columns that question needs (membership
      // itself is already in PLATFORM_READ_TABLES), never the role scope, grantor or permission rows.
      await run(
        'GRANT SELECT ("membership_id", "role_id", "organization_id", "expires_at") ON "membership_role" TO chartwarden_platform;',
      );
      await run(
        'GRANT SELECT ("id", "key", "enabled", "organization_id") ON "role" TO chartwarden_platform;',
      );
      await run(
        'GRANT SELECT ("organization_id", "provider_entity_id", "usage", "control_number", "status") ON "clearinghouse_submission_attempt" TO chartwarden_platform;',
      );
      // M23 (migrations 1435/1436): the boot check that no tenant holds the platform's own vendor key reads the fingerprint, its
      // key and whether it is held; never the organization or the release reason. REVOKE first so a re-provision takes back the
      // table grant an older run gave.
      await run(
        'REVOKE SELECT ON "tenant_clearinghouse_credential_reservation" FROM chartwarden_platform;',
      );
      await run(
        'GRANT SELECT ("id", "credential_fingerprint", "credential_fingerprint_key_id", "released_at") ON "tenant_clearinghouse_credential_reservation" TO chartwarden_platform;',
      );
      for (const t of PLATFORM_WRITE_TABLES) {
        await run(`GRANT SELECT, INSERT, UPDATE, DELETE ON "${t}" TO chartwarden_platform;`);
      }
      for (const t of PLATFORM_MUTATE_TABLES) {
        await run(`GRANT INSERT, UPDATE ON "${t}" TO chartwarden_platform;`);
      }
      for (const t of PLATFORM_PROVISION_INSERT_TABLES) {
        await run(`GRANT INSERT ON "${t}" TO chartwarden_platform;`);
      }
      for (const t of PLATFORM_PROVISION_UPDATE_TABLES) {
        await run(`GRANT UPDATE ON "${t}" TO chartwarden_platform;`);
      }
      // Create the login before the Medicaid review revocations below. A fresh migrate-then-provision
      // database has the carrier role only; existing installations already have this login. Both
      // orders must leave the shared platform credential without assessment writes.
      await run(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chartwarden_platform_login') THEN
          CREATE ROLE chartwarden_platform_login LOGIN IN ROLE chartwarden_platform;
        END IF;
      END $$;`);
      await run(
        `ALTER ROLE chartwarden_platform_login LOGIN BYPASSRLS PASSWORD ${quoteLiteral(platformPassword)};`,
      );
      await run("GRANT chartwarden_platform TO chartwarden_platform_login;");
      // M25 Medicaid ERA assessments are evaluator-owned facts. The general platform credential is
      // shared by API/worker/listener runtimes and must never regain assessment or history writes
      // through a later role-provisioning run. Until an isolated evaluator writer exists, keep the
      // records read-only to platform jobs and make the limitation explicit at provisioning time.
      for (const table of ["medicaid_era_review", "medicaid_era_review_history"]) {
        await run(`REVOKE ALL PRIVILEGES ON TABLE "${table}" FROM chartwarden_platform;`);
        await run(`REVOKE ALL PRIVILEGES ON TABLE "${table}" FROM chartwarden_platform_login;`);
      }
      await run(`DO $$
        DECLARE role_name text; table_name text; column_name text;
        BEGIN
          FOREACH role_name IN ARRAY ARRAY['chartwarden_platform', 'chartwarden_platform_login'] LOOP
            FOREACH table_name IN ARRAY ARRAY['medicaid_era_review', 'medicaid_era_review_history'] LOOP
              FOR column_name IN
                SELECT attname FROM pg_attribute
                 WHERE attrelid = table_name::regclass AND attnum > 0 AND NOT attisdropped
              LOOP
                EXECUTE format(
                  'REVOKE INSERT (%1$I), UPDATE (%1$I), REFERENCES (%1$I) ON TABLE %2$I FROM %3$I',
                  column_name, table_name, role_name
                );
              END LOOP;
            END LOOP;
          END LOOP;
        END $$;`);
      const medicaidEraWritePrivileges = await db.query<{ can_write: boolean }>(`
        SELECT EXISTS (
          SELECT 1
          FROM unnest(ARRAY['medicaid_era_review', 'medicaid_era_review_history']) AS table_name
          WHERE has_table_privilege('chartwarden_platform_login', table_name, 'INSERT')
             OR has_table_privilege('chartwarden_platform_login', table_name, 'UPDATE')
             OR has_table_privilege('chartwarden_platform_login', table_name, 'DELETE')
             OR has_table_privilege('chartwarden_platform_login', table_name, 'TRUNCATE')
        ) AS can_write
      `);
      if (medicaidEraWritePrivileges.rows[0]?.can_write) {
        throw new Error(
          "chartwarden_platform_login must remain read-only for Medicaid ERA assessment and history tables",
        );
      }
      const medicaidEraColumnWritePrivileges = await db.query<{ can_write: boolean }>(`
        SELECT EXISTS (
          SELECT 1
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          WHERE c.relname IN ('medicaid_era_review', 'medicaid_era_review_history')
            AND a.attnum > 0 AND NOT a.attisdropped
            AND (
              has_column_privilege('chartwarden_platform_login', c.oid, a.attnum, 'INSERT')
              OR has_column_privilege('chartwarden_platform_login', c.oid, a.attnum, 'UPDATE')
              OR has_column_privilege('chartwarden_platform_login', c.oid, a.attnum, 'REFERENCES')
            )
        ) AS can_write
      `);
      if (medicaidEraColumnWritePrivileges.rows[0]?.can_write) {
        throw new Error(
          "chartwarden_platform_login must not hold column-level writes on Medicaid ERA review tables",
        );
      }
      // Slice 7 (7S, migration 1484): the support tables are written by COLUMN. A session is closed (the sweep, a manual close, an
      // operator's Resolve) by two columns, a grant is revoked (Resolve) by three; nothing else on either row is ever rewritten from
      // the platform side, so a carrier that could (expires_at, actor_membership_id, scope) would hold unused authority over what a
      // tenant consented to. REVOKE first so a re-provision takes back an older table-wide grant.
      await run('REVOKE UPDATE ON "support_session" FROM chartwarden_platform;');
      await run(
        'GRANT UPDATE ("closed_at", "close_reason") ON "support_session" TO chartwarden_platform;',
      );
      await run('REVOKE UPDATE ON "support_consent_grant" FROM chartwarden_platform;');
      await run(
        'GRANT UPDATE ("revoked_at", "revoked_by_membership_id", "revocation_reason") ON "support_consent_grant" TO chartwarden_platform;',
      );
      // destruction_certificate (M34 offboarding files/refuses certificates): COLUMN grant only. Migration 1159 keeps the spend columns
      // (reserved_count, destroyed_count) and data_class out of every login's reach; the definer functions write the spend.
      await run('REVOKE UPDATE ON "destruction_certificate" FROM chartwarden_platform;');
      await run(
        `GRANT UPDATE (${DESTRUCTION_CERTIFICATE_PLATFORM_UPDATE_COLUMNS.map((c) => `"${c}"`).join(", ")}) ON "destruction_certificate" TO chartwarden_platform;`,
      );
      await run(
        "GRANT EXECUTE ON FUNCTION m34_provision_tenant_key_ring(uuid) TO chartwarden_platform;",
      );
      await run(
        "GRANT EXECUTE ON FUNCTION m34_destroy_tenant_key_ring(uuid, uuid) TO chartwarden_platform;",
      );
      for (const t of PLATFORM_ERASE_TABLES) {
        await run(`GRANT DELETE ON "${t}" TO chartwarden_platform;`);
      }
      // Every withPlatformContext entry writes its `platform.bypass_invoked` audit row.
      await run(`GRANT INSERT ON "audit_event" TO chartwarden_platform;`);

      // ── WX-PR-025: report_mv.* ownership + BYPASSRLS on the CARRIER (not just the login role) ──
      // `chartwarden_platform` must OWN each MV for `REFRESH MATERIALIZED VIEW CONCURRENTLY` to be a
      // permitted command at all — and, because REFRESH re-executes the defining query under
      // privileges resolved through the OWNER (not the issuing session role), the OWNER itself needs
      // BYPASSRLS for that re-executed query to see every tenant's rows. Without this second
      // BYPASSRLS grant, refresh either fails outright (no SELECT on the source table) or silently
      // "succeeds" with an EMPTY/wrong result (SELECT granted but RLS still filters every row) — see
      // this file's header comment for the full reasoning.
      await run("GRANT USAGE ON SCHEMA report_mv TO chartwarden_platform;");
      for (const mv of MV_REFRESH_MATERIALIZED_VIEWS) {
        await run(`ALTER MATERIALIZED VIEW ${mv} OWNER TO chartwarden_platform;`);
      }
      await run("ALTER ROLE chartwarden_platform WITH BYPASSRLS;");
      // chartwarden_platform reads materialized_view_metadata directly (not through chartwarden_app's
      // materialized_view_metadata_read_all policy — BYPASSRLS skips RLS entirely, but the base
      // table GRANT is still required regardless of BYPASSRLS).
      await run(`GRANT SELECT ON "materialized_view_metadata" TO chartwarden_platform;`);

      // ── the SECURITY DEFINER platform-writer functions M33's mvRefresh/lagProbe workers call when
      //    `platformDb` = chartwarden_platform_login (apps/backend/src/index.ts, WX-PR-025) — migrations
      //    0186/0187/0188 grant EXECUTE to `chartwarden_app` only (every OTHER module's withPlatformContext
      //    caller still runs on the tenant pool), so `chartwarden_platform` needs its own EXECUTE grant on
      //    each one it can reach. `chartwarden_platform` doesn't exist at migration time, so — like every
      //    other grant in this script — this can't live in a migration file either.
      for (const fn of PLATFORM_WRITER_FUNCTIONS) {
        await run(`GRANT EXECUTE ON FUNCTION ${fn} TO chartwarden_platform;`);
      }

      // CW-MON-01 follow-up 2 (migration 1582): the audit.archive functions read closed audit months whole and detach them, so the
      // platform carrier and login hold NO path to them: take every grant back on every run (a re-run of an older provisioner, or a
      // hand grant, cannot leave one), keep the duty role out of both, and refuse to finish if the login can still execute one (which
      // also catches a PUBLIC grant or a membership this script does not know of). Guarded: before the migration there is nothing to revoke.
      for (const fn of AUDIT_ARCHIVE_FUNCTIONS) {
        await run(`DO $$ BEGIN
          IF to_regprocedure('public.${fn}') IS NOT NULL THEN
            REVOKE ALL ON FUNCTION public.${fn} FROM chartwarden_platform, chartwarden_platform_login;
          END IF;
        END $$;`);
      }
      await run(`DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'chartwarden_audit_archiver') THEN
          REVOKE chartwarden_audit_archiver FROM chartwarden_platform, chartwarden_platform_login;
        END IF;
      END $$;`);
      const archivePathHeld = await db.query<{ signature: string }>(
        `SELECT f.signature FROM unnest($1::text[]) AS f(signature)
          WHERE to_regprocedure('public.' || f.signature) IS NOT NULL
            AND has_function_privilege('chartwarden_platform_login', to_regprocedure('public.' || f.signature), 'EXECUTE')`,
        [[...AUDIT_ARCHIVE_FUNCTIONS]],
      );
      if (archivePathHeld.rows.length > 0) {
        throw new Error(
          `chartwarden_platform_login can still execute ${archivePathHeld.rows.map((r) => r.signature).join(", ")}: only chartwarden_audit_archiver may (migration 1582); find the grant or membership that gives it and remove it`,
        );
      }

      // ── the login role (BYPASSRLS is an attribute — it lives HERE, not on the carrier) ───────
      console.log(
        "✓ chartwarden_platform_login provisioned (carrier chartwarden_platform + BYPASSRLS)",
      );
      console.log(
        "  → set DATABASE_PLATFORM_URL=postgres://chartwarden_platform_login:<pw>@<host>/<db>",
      );
    }

    if (destructionPassword) {
      const carrier = await db.query(
        `SELECT 1 FROM pg_roles WHERE rolname = 'chartwarden_destruction'`,
      );
      if (carrier.rowCount === 0) {
        throw new Error(
          "the chartwarden_destruction carrier does not exist — run migrations through 0157 first",
        );
      }
      await run(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chartwarden_destruction_login') THEN
          CREATE ROLE chartwarden_destruction_login LOGIN IN ROLE chartwarden_destruction;
        END IF;
      END $$;`);
      // Deliberately NO BYPASSRLS: 0157's policies pin destruction to the org context it runs under.
      await run(
        `ALTER ROLE chartwarden_destruction_login LOGIN NOBYPASSRLS PASSWORD ${quoteLiteral(destructionPassword)};`,
      );
      await run("GRANT chartwarden_destruction TO chartwarden_destruction_login;");
      console.log(
        "✓ chartwarden_destruction_login provisioned (carrier chartwarden_destruction, NOBYPASSRLS)",
      );
      console.log(
        "  → set DATABASE_DESTRUCTION_URL=postgres://chartwarden_destruction_login:<pw>@<host>/<db>",
      );
    }
    if (bodyBackfillPassword) {
      const carrier = await db.query(
        `SELECT 1 FROM pg_roles WHERE rolname = 'chartwarden_m36_reseal'`,
      );
      if (carrier.rowCount === 0) {
        throw new Error(
          "the chartwarden_m36_reseal carrier does not exist — run migrations through 1090 first",
        );
      }
      await run(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chartwarden_body_backfill_login') THEN
          CREATE ROLE chartwarden_body_backfill_login LOGIN IN ROLE chartwarden_m36_reseal;
        END IF;
      END $$;`);
      await run(
        `ALTER ROLE chartwarden_body_backfill_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${quoteLiteral(bodyBackfillPassword)};`,
      );
      await run("GRANT chartwarden_m36_reseal TO chartwarden_body_backfill_login;");
      console.log(
        "✓ chartwarden_body_backfill_login provisioned (carrier chartwarden_m36_reseal, NOBYPASSRLS)",
      );
      console.log(
        "  → set DATABASE_BODY_BACKFILL_URL=postgres://chartwarden_body_backfill_login:<pw>@<host>/<db> for scripts/m36-body-backfill.ts only",
      );
    }
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
