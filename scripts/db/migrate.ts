/**
 * ChartWarden — the production migration path (TASK-040E, OPS-016; also usable for local dev).
 *
 * Applies every `packages/db/migrations/*.sql` in lexical order against a Postgres DB, connecting
 * as a SUPERUSER/OWNER (the files CREATE EXTENSION / CREATE ROLE / own tables — genuinely elevated
 * DDL, not something this script can downgrade without rewriting every historical migration; the
 * PR-reviewed SQL running through a gated CI/CD pipeline is the real safety boundary here, not the
 * connecting role). What IS split out is the one thing that touches live credentials/policy on
 * EVERY invocation: enabling LOGIN, setting the password, and toggling BYPASSRLS on `chartwarden_app`
 * (`bootstrapAppRole`, below). That is a ONE-TIME bootstrap (or a deliberate password rotation), not
 * a per-deploy action, so `--schema-only` skips it — the per-deploy pipeline runs ONLY
 * `applyMigrations()`, touching no role/credential state. A plain (no-flag) run does both, for
 * local/first-time-environment convenience.
 *
 * IDEMPOTENT: each applied migration is recorded in a `_chartwarden_migration` tracking table (filename
 * + sha256 checksum), so a re-run applies only the NEW files and skips the rest — the runner is safe
 * to invoke against a populated DB. Each migration + its tracking row commit in a single
 * transaction, so a crash mid-file never leaves it half-recorded.
 *
 * DRIFT: an already-applied file whose contents changed since is detected via checksum mismatch. By
 * default this only warns (a developer's local DB drifting after a rebase shouldn't hard-fail their
 * afternoon). Pass `--strict` — the pre-deploy `migration-gate` CI job always does — to turn drift
 * into a hard failure instead of a warning.
 *
 * ADOPTING AN ALREADY-MIGRATED DB (`--baseline`): a DB migrated before this tracker existed has an
 * empty tracking table, so a normal run would try to re-apply everything and fail on the first
 * CREATE that already exists. Run `bun run db:migrate:baseline` ONCE to RECORD every current
 * migration as applied WITHOUT running it — asserting "this DB is already at head". Only do this
 * when the DB truly is fully migrated; afterwards plain `db:migrate` is a no-op until new files land.
 *
 * Flags:
 *   --baseline      record every current migration as applied WITHOUT running it (see above)
 *   --strict        checksum drift on an already-applied file is a hard failure, not a warning
 *   --schema-only   apply pending migrations only; skip the chartwarden_app LOGIN/password/BYPASSRLS
 *                   bootstrap (the per-deploy step — see header)
 *   --hold-contract refuse (exit 75, nothing applied) when any pending migration from 1288 on is not a
 *                   verified `-- compat: expand`; deploy.sh sets it. An empty ledger is exempt. An operator
 *                   applies a held migration by hand, without this flag, after the drain it needs.
 *
 * Env (Bun auto-loads `.env`):
 *   DATABASE_ADMIN_URL   superuser/owner conn string for DDL (falls back to DATABASE_URL)
 *   CHARTWARDEN_APP_PASSWORD password set on the chartwarden_app login role (default "chartwarden_app";
 *                        irrelevant with --schema-only)
 *
 * Run:
 *   bun run db:migrate                              one-time/local: apply + bootstrap chartwarden_app
 *   bun run db:migrate:baseline                      adopt an already-migrated DB
 *   bun run db:migrate:deploy                        per-deploy: apply only, fail on any drift
 *     (= bun run scripts/db/migrate.ts --strict --schema-only)
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { pendingNeedingOperator } from "../check-migration-compat";
import { firstRow } from "./lib/query-rows";

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, "..", "..", "packages", "db", "migrations");
const APP_ROLE = "chartwarden_app";
/** Runtime bookkeeping table (created by this script, not a migration; unowned by any module). */
const TRACK_TABLE = "_chartwarden_migration";
/**
 * Pre-rename ledger name. Only used to upgrade a database that still has the legacy TABLE (one-time
 * rename) and to drop the former rollback-compat VIEW of this name.
 */
const LEGACY_TRACK_TABLE = "_wardenx_migration";
const LEDGER_LOCK_KEY = "chartwarden:migration-ledger";

/** relkind of `name` in the current schema ('r' table, 'v' view, ...) or null if absent. */
async function relkindOf(db: Client, name: string): Promise<string | null> {
  const { rows } = await db.query<{ relkind: string }>(
    `SELECT c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relname = $1`,
    [name],
  );
  return rows[0]?.relkind ?? null;
}

/**
 * Make `_chartwarden_migration` the ledger, transactionally and idempotently (advisory-locked so two
 * concurrent runners cannot race the rename):
 *   - old table only      -> RENAME it (rows, checksums, PK, owner, grants survive);
 *   - neither             -> fresh ledger table;
 *   - new table           -> no-op, plus DROP the old compat VIEW if one is still there (never a table);
 *   - both are tables, or the old name is a view without the new table -> throw (never guess).
 */
export async function ensureLedger(db: Client): Promise<void> {
  await db.query("BEGIN");
  try {
    // Fail the deploy fast instead of hanging if a session sits idle-in-transaction on the ledger while RENAME waits for ACCESS EXCLUSIVE.
    await db.query("SET LOCAL lock_timeout = '30s'");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [LEDGER_LOCK_KEY]);
    const next = await relkindOf(db, TRACK_TABLE);
    const legacy = await relkindOf(db, LEGACY_TRACK_TABLE);
    if (next !== null && next !== "r") {
      throw new Error(`${TRACK_TABLE} exists but is not a table (relkind ${next})`);
    }
    if (next === "r") {
      if (legacy === "r") {
        throw new Error(
          `both ${LEGACY_TRACK_TABLE} and ${TRACK_TABLE} are tables; refusing to guess which ledger is authoritative - reconcile manually`,
        );
      }
      if (legacy === "v") await db.query(`DROP VIEW ${LEGACY_TRACK_TABLE}`);
    } else if (legacy === "r") {
      await db.query(`ALTER TABLE ${LEGACY_TRACK_TABLE} RENAME TO ${TRACK_TABLE}`);
    } else if (legacy === null) {
      await db.query(
        `CREATE TABLE ${TRACK_TABLE} (
           filename   text PRIMARY KEY,
           checksum   text NOT NULL,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
    } else {
      throw new Error(
        `${LEGACY_TRACK_TABLE} is a non-table relation (relkind ${legacy}) and ${TRACK_TABLE} does not exist`,
      );
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

/**
 * A recovery merge inserted 0240/0241 ahead of four migrations that some deployed databases had
 * already recorded as 0236–0239. The SQL files are byte-for-byte unchanged; only their filenames
 * changed. Keep the compatibility bridge here rather than recreating schema objects or requiring
 * every existing environment to hand-edit its migration ledger.
 *
 * New databases only ever see the names on the left. For an existing ledger, the runner adopts the
 * left-hand name only after proving its checksum is identical to the old, applied filename.
 */
const HISTORICAL_FILENAME_RENAMES: ReadonlyMap<string, string> = new Map([
  ["0242_passkey_name_optional.sql", "0236_passkey_name_optional.sql"],
  ["0243_alert_receipts.sql", "0237_alert_receipts.sql"],
  ["0244_cti_f2f_alert_deadlines.sql", "0238_cti_f2f_alert_deadlines.sql"],
  ["0245_verbal_order_readback_effective_at.sql", "0239_verbal_order_readback_effective_at.sql"],
  // Two branches both took ordinal 1063 (M23 ack-stage split, M36 structured message references). The M23 file was
  // already applied in production, so the M36 file moved to the next free ordinal; its bytes are unchanged.
  ["1065_m36_structured_message_references.sql", "1063_m36_structured_message_references.sql"],
  // Keep a checksum-verified bridge for databases that recorded the temporary FK-index rename during BIL-2 integration.
  [
    "1382_fk_supporting_indexes_code_status_emergency_recipient.sql",
    "1378_fk_supporting_indexes_code_status_emergency_recipient.sql",
  ],
  // The FK-supporting-index migration retains its already-applied 1378 filename from origin/main. The BIL-2
  // migrations moved their former 1378-1381 ordinals to 1382-1385; adopt old ledger names only after checksum proof.
  [
    "1382_m23_claim_reviewed_source_fingerprint.sql",
    "1378_m23_claim_reviewed_source_fingerprint.sql",
  ],
  ["1383_m23_claim_submission_dispatch_state.sql", "1379_m23_claim_submission_dispatch_state.sql"],
  [
    "1384_m41_clearinghouse_rejection_corrections.sql",
    "1380_m41_clearinghouse_rejection_corrections.sql",
  ],
  ["1385_m41_correction_metadata_not_null.sql", "1381_m41_correction_metadata_not_null.sql"],
  // The S7 integration moved the already-deployed M36 death-notification sequence out of ordinals
  // 1454-1456 after those ordinals collided with M25/M34 work. Migration 1478 is byte-identical.
  // Migrations 1479/1480 received the ack-actor correction after production applied their legacy
  // names; their exact deployed checksums are accepted below and 1481 applies that delta forward.
  ["1478_m36_death_notification.sql", "1454_m36_death_notification.sql"],
  ["1479_m36_death_notification_funeral_send.sql", "1455_m36_death_notification_funeral_send.sql"],
  [
    "1480_m36_death_notification_disclosure_integrity.sql",
    "1456_m36_death_notification_disclosure_integrity.sql",
  ],
  // The published main line owns ordinals 1494-1501. M23's unpublished local migrations moved
  // forward to 1502-1507; retain checksum-verified adoption for private ledgers that used the
  // former local names. A filename collision with main is accepted only when the SQL checksum
  // proves it is the same M23 migration.
  [
    "1502_m23_medicare_notice_operational_issues.sql",
    "1494_m23_medicare_notice_operational_issues.sql",
  ],
  ["1503_m23_claimmd_tenant_response_inbox.sql", "1495_m23_claimmd_tenant_response_inbox.sql"],
  [
    "1504_m23_claimmd_tenant_response_outcomes.sql",
    "1496_m23_claimmd_tenant_response_outcomes.sql",
  ],
  [
    "1505_m23_claim_submission_external_identity_binding.sql",
    "1497_m23_claim_submission_external_identity_binding.sql",
  ],
  [
    "1506_m23_claim_submission_clearinghouse_config_org_fk.sql",
    "1498_m23_claim_submission_clearinghouse_config_org_fk.sql",
  ],
  [
    "1507_m23_claim_submission_hold_reasons_and_rls.sql",
    "1499_m23_claim_submission_hold_reasons_and_rls.sql",
  ],
  // The Stedi qualification branch used 1605-1608 before main's migrations occupied those ordinals.
  // Main's M41 migration also used 1605. These are filename-only changes; adoption below still
  // requires the recorded legacy checksum to match the canonical file byte-for-byte.
  ["1612_m41_submission_source_binding.sql", "1605_m41_submission_source_binding.sql"],
  [
    "1613_m23_stedi_test_authorization_artifact.sql",
    "1605_m23_stedi_test_authorization_artifact.sql",
  ],
  ["1614_m23_stedi_test_artifact_audit.sql", "1606_m23_stedi_test_artifact_audit.sql"],
  ["1615_m23_stedi_test_response_evidence.sql", "1607_m23_stedi_test_response_evidence.sql"],
  ["1616_m23_stedi_test_report_evidence.sql", "1608_m23_stedi_test_report_evidence.sql"],
]);

const HISTORICAL_FILENAME_RENAME_LEGACY_CHECKSUMS: ReadonlyMap<string, readonly string[]> = new Map(
  [
    [
      "1479_m36_death_notification_funeral_send.sql",
      ["70a713ace1fedde081da6209dcf0ef9bbe755d60e36f05dc5db506f55c894268"],
    ],
    [
      "1480_m36_death_notification_disclosure_integrity.sql",
      ["db72f50bca94c0db6922a51eee08adb551487f6caa15828f913cb562542f31c2"],
    ],
  ],
);

export interface ApplyMigrationsOptions {
  /** Defaults to the repo's real `packages/db/migrations` — override only for tests. */
  readonly migrationsDir?: string;
  /** Record every current migration as applied WITHOUT running it (adopt an already-migrated DB). */
  readonly baseline?: boolean;
  /** Checksum drift on an already-applied file throws instead of only warning. */
  readonly strict?: boolean;
  /** An applied ledger row whose migration file no longer exists throws instead of only warning. */
  readonly strictOrphans?: boolean;
  /**
   * Refuse, before executing anything, a batch whose pending files are not all proven `expand`
   * (see pendingNeedingOperator). deploy.sh sets it. A DB with an empty ledger is exempt: it has no
   * old writers to drain. An operator applies a held migration by hand (no flag) after the drain.
   */
  readonly holdContract?: boolean;
}

/** Exit status of a refusal that needs an operator (deploy.sh's HOLD_EXIT, EX_TEMPFAIL). */
export const CONTRACT_HOLD_EXIT = 75;

export class ContractMigrationHold extends Error {
  constructor(readonly files: readonly string[]) {
    super(
      [
        `${files.length} pending migration(s) are not proven expand-compatible and were NOT applied: ${files.join(", ")}.`,
        "Applying one can break the running release (its header says what must be drained first; see docs/runbooks).",
        "Drain as the migration's header and runbook require, then apply it by hand with `bun run db:migrate:deploy`.",
      ].join(" "),
    );
    this.name = "ContractMigrationHold";
  }
}

export interface ApplyMigrationsResult {
  /** Migration files actually executed this run (empty on a no-op re-run or a --baseline run). */
  readonly ran: readonly string[];
  /** Migration files that were pending before this run started. */
  readonly pending: readonly string[];
  /** Already-applied files whose on-disk contents no longer match their recorded checksum. */
  readonly drifted: readonly string[];
  /** Tracking rows whose migration file is gone from disk (renamed/deleted after being applied). */
  readonly orphaned: readonly string[];
}

/**
 * The schema-application core — no role/credential logic, no `process.exit`. Throws on a migration
 * SQL failure (already rolled back) or, with `strict: true`, on any checksum drift. Callable
 * directly by tests against a throwaway database; the CLI below is a thin wrapper over it.
 */
export async function applyMigrations(
  db: Client,
  opts: ApplyMigrationsOptions = {},
): Promise<ApplyMigrationsResult> {
  const migrationsDir = opts.migrationsDir ?? MIGRATIONS_DIR;

  // The tracking table records which migrations have run (filename + content checksum). Created
  // (or renamed from its pre-rename name) here rather than in a migration so the runner can consult
  // it before applying anything.
  await ensureLedger(db);
  const applied = new Map<string, string>();
  for (const row of (
    await db.query<{ filename: string; checksum: string }>(
      `SELECT filename, checksum FROM ${TRACK_TABLE}`,
    )
  ).rows) {
    applied.set(row.filename, row.checksum);
  }

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // Migrate only the verified historical filename aliases above. This is deliberately not a
  // generic "same checksum means same migration" heuristic: two independent migrations can have
  // identical SQL, while a filename is the migration ledger's identity. A changed old file is left
  // alone unless its exact deployed checksum is explicitly registered with a forward migration that
  // applies the delta, so the normal pending/drift path remains fail-closed.
  for (const [currentFilename, legacyFilename] of HISTORICAL_FILENAME_RENAMES) {
    const legacyChecksum = applied.get(legacyFilename);
    if (legacyChecksum === undefined || !files.includes(currentFilename)) continue;
    const currentChecksum = createHash("sha256")
      .update(readFileSync(join(migrationsDir, currentFilename), "utf8"))
      .digest("hex");
    const acceptedLegacyChecksums =
      HISTORICAL_FILENAME_RENAME_LEGACY_CHECKSUMS.get(currentFilename) ?? [];
    if (legacyChecksum !== currentChecksum && !acceptedLegacyChecksums.includes(legacyChecksum)) {
      continue;
    }

    // A few locally recovered ledgers already contain both aliases. The current filename is the
    // canonical entry, so remove only the byte-identical obsolete duplicate. Do not retire the
    // legacy row if the canonical row itself is drifted: preserve both pieces of evidence and fail.
    if (applied.has(currentFilename)) {
      const canonicalChecksum = applied.get(currentFilename);
      if (canonicalChecksum !== currentChecksum) {
        throw new Error(
          `cannot retire historical migration alias ${legacyFilename}: canonical ${currentFilename} has checksum drift`,
        );
      }
      await db.query(`DELETE FROM ${TRACK_TABLE} WHERE filename = $1`, [legacyFilename]);
      applied.delete(legacyFilename);
      console.log(`  ↻ retired historical migration alias ${legacyFilename}`);
      continue;
    }

    await db.query(`UPDATE ${TRACK_TABLE} SET filename = $1, checksum = $2 WHERE filename = $3`, [
      currentFilename,
      currentChecksum,
      legacyFilename,
    ]);
    applied.delete(legacyFilename);
    applied.set(currentFilename, currentChecksum);
    console.log(`  ↻ adopted historical migration name ${legacyFilename} → ${currentFilename}`);
  }

  if (opts.baseline) {
    const untracked = files.filter((f) => !applied.has(f));
    for (const f of untracked) {
      const checksum = createHash("sha256")
        .update(readFileSync(join(migrationsDir, f), "utf8"))
        .digest("hex");
      await db.query(
        `INSERT INTO ${TRACK_TABLE}(filename, checksum) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [f, checksum],
      );
    }
    console.log(
      `Baselined: recorded ${untracked.length} migration(s) as applied WITHOUT running them ` +
        `(${applied.size} already tracked). Assuming this DB is at head.`,
    );
    return { ran: [], pending: [], drifted: [], orphaned: [] };
  }

  const fileSet = new Set(files);
  const orphaned = [...applied.keys()].filter((f) => !fileSet.has(f)).sort();
  for (const f of orphaned) {
    console.log(
      `  ⚠ ${f} is recorded as applied but its file no longer exists (renamed or deleted)`,
    );
  }
  if (opts.strictOrphans && orphaned.length > 0) {
    throw new Error(
      `--strict-orphans: ${orphaned.length} applied migration(s) have no file: ${orphaned.join(", ")}`,
    );
  }

  const pending = files.filter((f) => !applied.has(f));
  console.log(
    `${files.length} migration file(s) in ${migrationsDir}; ${applied.size} already applied, ` +
      `${pending.length} pending.`,
  );
  const drifted: string[] = [];
  for (const f of files) {
    const sql = readFileSync(join(migrationsDir, f), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const priorChecksum = applied.get(f);
    if (priorChecksum !== undefined) {
      if (priorChecksum !== checksum) {
        console.log(`  ⚠ ${f} already applied, but its contents changed since (checksum drift)`);
        drifted.push(f);
      }
    }
  }

  // Deployment uses --strict. Detect an edited historical migration before executing any pending
  // file: migrations commit one-by-one, so checking only after the loop can otherwise leave the
  // schema ahead of the code image that the deploy rolls back to.
  if (opts.strict && drifted.length > 0) {
    throw new Error(
      `--strict: ${drifted.length} already-applied migration(s) have checksum drift: ${drifted.join(", ")}`,
    );
  }

  // All-or-nothing and before the first DDL: migrations commit one by one, so a hold found mid-batch would
  // leave the schema half-advanced for a release that was never deployed against it.
  if (opts.holdContract && applied.size > 0) {
    const held = pendingNeedingOperator(
      pending.map((file) => ({ file, sql: readFileSync(join(migrationsDir, file), "utf8") })),
    );
    if (held.length > 0) throw new ContractMigrationHold(held);
  }

  const ran: string[] = [];
  for (const f of pending) {
    const sql = readFileSync(join(migrationsDir, f), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    process.stdout.write(`  • ${f} … `);
    try {
      // The migration and its tracking row commit atomically: a crash never half-records a file.
      await db.query("BEGIN");
      await db.query(sql);
      await db.query(`INSERT INTO ${TRACK_TABLE}(filename, checksum) VALUES ($1,$2)`, [
        f,
        checksum,
      ]);
      await db.query("COMMIT");
      console.log("ok");
      ran.push(f);
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      console.log("FAIL");
      throw new Error(
        `Migration ${f} failed (rolled back): ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }
  console.log(`Applied ${ran.length} new migration(s).`);

  return { ran, pending, drifted, orphaned };
}

export interface BootstrapAppRoleOptions {
  readonly appPassword: string;
  readonly isProduction: boolean;
  /** BYPASSRLS is an explicit, development-only opt-in — see the branch below. */
  readonly bypassRlsRequested: boolean;
}

/** Quote a PostgreSQL identifier without changing its value; identifiers cannot be bind parameters. */
export function quotePgIdentifier(identifier: string): string {
  if (!identifier || identifier.includes("\0")) {
    throw new Error("PostgreSQL identifier is invalid");
  }
  return `"${identifier.replaceAll('"', '""')}"`;
}

/**
 * Enable LOGIN + set the password on the RLS app role (`chartwarden_app`) so the backend can connect
 * directly as it, and set its BYPASSRLS attribute per policy. This is the ONE-TIME (or
 * rotation-time) step `--schema-only` skips — see the file header for why it's split out.
 */
export async function bootstrapAppRole(db: Client, opts: BootstrapAppRoleOptions): Promise<void> {
  console.log(`Enabling LOGIN on ${APP_ROLE} …`);
  // Both the role name and the password are escaped BY POSTGRES (`%I` / `%L`) rather than
  // interpolated: ALTER ROLE takes no bind parameters, so the statement is built with `format()`
  // server-side and then executed. A password containing a quote is a broken migration at best.
  const { rows } = await db.query<{ stmt: string }>(
    "SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS stmt",
    [APP_ROLE, opts.appPassword],
  );
  await db.query(firstRow({ rows }, "migrate: statement lookup").stmt);
  // CONNECT on the database (PUBLIC has it by default, but be explicit/idempotent).
  await db.query(`GRANT CONNECT ON DATABASE ${quotePgIdentifier(db.database)} TO ${APP_ROLE}`);

  // BYPASSRLS makes all RLS policies decorative for the connecting role, so it is opt-in and
  // refused outside development. Some cross-org reads (M26 cap) genuinely need a connection RLS
  // cannot scope; the production answer is a SECOND pooled credential for those reads, not a blanket
  // bypass on the app role. (The pre-org `/auth/memberships` picker no longer needs one: it reads
  // through the m2_list_own_memberships SECURITY DEFINER function, migration 0231.)
  // Until that pool exists, a local single-org demo opts in explicitly with CHARTWARDEN_DEV_BYPASSRLS=1.
  if (opts.bypassRlsRequested && !opts.isProduction) {
    console.log(
      `⚠️  DEV ONLY: granting BYPASSRLS to ${APP_ROLE} (RLS is not enforced for this role)`,
    );
    await db.query(`ALTER ROLE ${APP_ROLE} WITH BYPASSRLS`);
  } else {
    // Idempotent and safe to run against a cluster where a previous migrate granted it.
    await db.query(`ALTER ROLE ${APP_ROLE} WITH NOBYPASSRLS`);
    if (opts.bypassRlsRequested) {
      console.log("✗ CHARTWARDEN_DEV_BYPASSRLS ignored: NODE_ENV=production. BYPASSRLS revoked.");
    } else {
      console.log(
        `RLS enforced for ${APP_ROLE} (set CHARTWARDEN_DEV_BYPASSRLS=1 only for local demos that need the\n  cross-org reads RLS cannot scope, e.g. M26 cap).`,
      );
    }
  }
}

// ── CLI entrypoint ──────────────────────────────────────────────────────────────────────────────────

const BASELINE = process.argv.includes("--baseline");
const STRICT = process.argv.includes("--strict");
const STRICT_ORPHANS = process.argv.includes("--strict-orphans");
const SCHEMA_ONLY = process.argv.includes("--schema-only");
const HOLD_CONTRACT = process.argv.includes("--hold-contract");
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const BYPASSRLS_REQUESTED = process.env.CHARTWARDEN_DEV_BYPASSRLS === "1";

async function main(): Promise<void> {
  const url = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_ADMIN_URL (or DATABASE_URL) is required");
  // A guessable default password on a LOGIN role is only tolerable on a throwaway local cluster.
  if (IS_PRODUCTION && !SCHEMA_ONLY && !process.env.CHARTWARDEN_APP_PASSWORD) {
    throw new Error(
      `CHARTWARDEN_APP_PASSWORD is required when NODE_ENV=production — refusing to set the default login password on ${APP_ROLE}. (Pass --schema-only for the per-deploy step, which never touches this credential.)`,
    );
  }
  const appPassword = process.env.CHARTWARDEN_APP_PASSWORD ?? "chartwarden_app";

  const db = new Client({ connectionString: url });
  // A migration's RAISE WARNING (e.g. 1501: tenant roles keyed `superadmin`) otherwise reaches only the server log,
  // so the operator applying it never sees it. Warnings only: the ~800 `DROP ... IF EXISTS` statements each raise a
  // NOTICE on a fresh database, and printing those would bury the one line this exists to show.
  db.on("notice", (n) => {
    if (n.severity === "WARNING") console.warn(`[migrate] WARNING: ${n.message}`);
  });
  await db.connect();
  try {
    await applyMigrations(db, {
      migrationsDir: MIGRATIONS_DIR,
      baseline: BASELINE,
      strict: STRICT,
      strictOrphans: STRICT_ORPHANS,
      holdContract: HOLD_CONTRACT,
    });
    if (SCHEMA_ONLY) {
      console.log(
        "--schema-only: skipping chartwarden_app LOGIN/password/BYPASSRLS bootstrap (run a plain " +
          "`bun run db:migrate` once per environment, or after a password rotation).",
      );
      console.log("✓ migrations complete.");
    } else {
      await bootstrapAppRole(db, {
        appPassword,
        isProduction: IS_PRODUCTION,
        bypassRlsRequested: BYPASSRLS_REQUESTED,
      });
      console.log("✓ migrations complete; chartwarden_app is LOGIN-enabled.");
    }
  } finally {
    await db.end();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    if (err instanceof ContractMigrationHold) {
      console.error(`!! DEPLOY HOLD: ${err.message}`);
      process.exit(CONTRACT_HOLD_EXIT);
    }
    console.error(err);
    process.exit(1);
  });
}
