// apps/backend/src/modules/24-billing-medicaid/jobs/credential-backfill.ts — move one tenant's IDLE trading-partner credential
// secrets onto the tenant key ring (runbook §8.3.3, ADR-0117). The structure is the M36 body backfill's
// (36-messaging/jobs/body-backfill.ts); read that header for the reasoning, this one states what differs.
//
// This is NOT a request and NOT a scheduled job: an operator runs it per tenant (scripts/m24-credential-backfill.ts) after
// `M24_CREDENTIAL_SEAL_SCHEME=ring` is live. Rows a user edits are moved by the credential write itself (`carryCredential`); this
// moves the ones nobody edits, so that the legacy master key can eventually be retired and the old DEK versions dropped after a
// rotation. It is org-explicit (a worker is not a request) and runs each batch in its own `withOrgContext` system transaction.
//   * RESUMABLE and IDEMPOTENT: the work list is "rows with a column that is not yet under the tenant's ACTIVE DEK version"; a
//     killed run is resumed by running it again, and a row that is finished is never seen twice.
//   * SAFE UNDER CONCURRENT WRITES: the new value is computed (and read back) OUTSIDE the write transaction, and written with a
//     compare-and-set on the exact value that was read, one column at a time. A save that lands in between changes that value,
//     the swap matches nothing, and the column is counted `skippedConcurrent` (the next run sees its new state).
//   * NOTHING IS REPAIRED: a value that does not open is reported `failed` (with a reason key) and left exactly as it is.
//   * THE ROW IS NOT EDITED: `version` and `updated_at` are untouched (this is not a business change); the table audit trigger adds
//     one row per re-sealed cell (the swap is one UPDATE per column) with the ciphertext scrubbed (migration 0097).
//   * RATE LIMITED: `batchSize` rows per transaction, `pauseMs` between batches, `maxRows` / `deadlineMs` per run.
//   * AUDITED: one `m24.credential_backfill.batch` row per batch inside that batch's own transaction (so an interruption leaves an
//     exact trail) and one `m24.credential_backfill.run` row at the end. Ids and counts only.
//   * NEVER LOGS A VALUE: a database error is reduced to its SQLSTATE (the driver's own message carries the statement's
//     parameters, which are ciphertext), and a report holds counts and public labels.
// The row id is the primary key and the AAD binds it, so a re-seal reads a value under the slot it sits in and seals it under the
// same slot: moving a value to another row is not something this can do.
import { randomUUID } from "node:crypto";
import { type AuditExecutor, audit } from "@chartwarden/audit";
import { type DbClient, schema } from "@chartwarden/db";
import { systemOrgContext, withOrgContext } from "@chartwarden/tenancy";
import { and, asc, eq, gt, or, sql } from "drizzle-orm";
import {
  CREDENTIAL_SEAL_SCHEME_ENV,
  type CredentialCipherPort,
  credentialSealSchemeFromEnv,
  resealFailureReason,
} from "../credential-cipher";
import { CREDENTIAL_COLUMNS, type CredentialColumn } from "../credential-ring-seal";

const TP = schema.stateMedicaidTradingPartnerCredential;

/** The operator-set flag that records "the escrow restore drill passed" (the M36 rule: required in a production environment). */
export const CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV =
  "M24_CREDENTIAL_BACKFILL_ESCROW_DRILL_CONFIRMED";
const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_PAUSE_MS = 250;
const DEFAULT_MAX_ROWS = 5_000;
const PLACEHOLDER = "ENC:deferred";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLUMN_OF = {
  client_secret_cipher: TP.clientSecretCipher,
  sftp_key_cipher: TP.sftpKeyCipher,
  additional_config_cipher: TP.additionalConfigCipher,
} as const satisfies Record<CredentialColumn, unknown>;

const SET_OF = {
  client_secret_cipher: (value: string) => ({ clientSecretCipher: value }),
  sftp_key_cipher: (value: string) => ({ sftpKeyCipher: value }),
  additional_config_cipher: (value: string) => ({ additionalConfigCipher: value }),
} as const satisfies Record<CredentialColumn, (value: string) => object>;

export class CredentialBackfillRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialBackfillRefusedError";
  }
}

type RunPhase =
  | "reading a batch"
  | "writing a batch"
  | "counting the remaining cells"
  | "writing the run audit row";

/** A database failure inside a run, reduced to its SQLSTATE. The driver's message is dropped: it carries the statement's parameters. */
export class CredentialBackfillError extends Error {
  readonly sqlState: string | undefined;
  constructor(phase: RunPhase, sqlState: string | undefined) {
    super(
      `M24 credential backfill: a database error ended the run while ${phase}${
        sqlState ? ` (SQLSTATE ${sqlState})` : ""
      }; nothing in a failed batch was written, run it again to resume`,
    );
    this.name = "CredentialBackfillError";
    this.sqlState = sqlState;
  }
}

function sqlStateOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

async function guarded<T>(phase: RunPhase, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new CredentialBackfillError(phase, sqlStateOf(error));
  }
}

/**
 * A real run needs the ring scheme (a legacy scheme keeps writing legacy rows, so the backfill could never converge, and a rollback
 * would then meet rows the old release cannot read) and, in a production environment, the recorded escrow-drill confirmation. A dry
 * run changes nothing and is always allowed. The scheme is read the way the application reads it, so a typo refuses.
 */
export function assertCredentialBackfillAllowed(
  env: Readonly<Record<string, string | undefined>>,
  dryRun: boolean,
): void {
  if (dryRun) return;
  if (credentialSealSchemeFromEnv(env) !== "ring") {
    throw new CredentialBackfillRefusedError(
      `refusing to re-seal trading-partner credentials: ${CREDENTIAL_SEAL_SCHEME_ENV} is not 'ring'. Flip the scheme first (runbook §8.3.3, "M24 credentials: operator steps"); a run under 'legacy' could not converge, and a rollback would meet rows the previous release cannot read.`,
    );
  }
  // FAIL CLOSED: the confirmation is waived only where NODE_ENV says development or test. An operator's host shell usually has no
  // NODE_ENV at all, and a gate keyed on the exact string "production" would then let a run against the production database
  // through. It is still a self-attestation (an operator can set the variable), not proof that the drill happened.
  const environment = env.NODE_ENV?.trim().toLowerCase();
  if (environment === "development" || environment === "test") return;
  if (env[CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV]?.trim().toLowerCase() !== "true") {
    throw new CredentialBackfillRefusedError(
      `refusing to re-seal trading-partner credentials: ${CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV} is not 'true' (and NODE_ENV is not development or test). Set it only after the M34_TENANT_KEK escrow restore drill has passed and is on record (runbook §8.3.3).`,
    );
  }
}

export interface CredentialBackfillOptions {
  readonly dryRun?: boolean;
  /** Environment the gate reads (default `process.env`); tests inject. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly batchSize?: number;
  readonly pauseMs?: number;
  /** Stop after this many rows have been examined in this run (the next run resumes). */
  readonly maxRows?: number;
  /** Stop starting new batches after this many ms. */
  readonly deadlineMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly newRunId?: () => string;
  readonly onBatch?: (progress: CredentialBackfillBatchProgress) => void;
  /** Tests only: runs between computing a batch and writing it (to land a concurrent save in the gap). */
  readonly beforeWrite?: () => Promise<void>;
}

export interface CredentialBackfillBatchProgress {
  readonly scanned: number;
  readonly migrated: number;
}

/** Column-level tallies (a row can have up to three columns to move); `scanned` counts rows. */
export interface CredentialBackfillCounts {
  readonly scanned: number;
  readonly migrated: number;
  readonly wouldMigrate: number;
  readonly skippedConcurrent: number;
  readonly failedKeyUnavailable: number;
  readonly failedUnreadable: number;
}

export interface CredentialBackfillReport {
  readonly runId: string;
  readonly organizationId: string;
  readonly dryRun: boolean;
  /** The DEK version a value moved now is sealed under. */
  readonly activeKeyId: string;
  readonly counts: CredentialBackfillCounts;
  /** Cells (not rows) still not under the active DEK version after this run, per column. */
  readonly remainingStale: Readonly<Record<CredentialColumn, number>>;
  /** True only for a real run that ended with nothing stale. */
  readonly complete: boolean;
  readonly stoppedBy: "exhausted" | "max_rows" | "deadline";
}

const zeroCounts = (): CredentialBackfillCounts => ({
  scanned: 0,
  migrated: 0,
  wouldMigrate: 0,
  skippedConcurrent: 0,
  failedKeyUnavailable: 0,
  failedUnreadable: 0,
});

type Tx = Parameters<Parameters<DbClient["transaction"]>[0]>[0];

/** "this column holds a real value that is not a ring value under DEK version `keyId`" (a prefix test, never a LIKE pattern). */
function staleColumn(column: CredentialColumn, keyId: string) {
  const c = COLUMN_OF[column];
  return sql`(${c} IS NOT NULL AND ${c} <> '' AND ${c} <> ${PLACEHOLDER} AND NOT starts_with(${c}, ${`${keyId}:`}))`;
}

interface Candidate {
  readonly id: string;
  readonly values: Readonly<Record<CredentialColumn, string | null>>;
}

async function nextBatch(
  tx: Tx,
  organizationId: string,
  keyId: string,
  after: string | null,
  limit: number,
): Promise<readonly Candidate[]> {
  const rows = await tx
    .select({
      id: TP.id,
      client_secret_cipher: TP.clientSecretCipher,
      sftp_key_cipher: TP.sftpKeyCipher,
      additional_config_cipher: TP.additionalConfigCipher,
    })
    .from(TP)
    .where(
      and(
        eq(TP.organizationId, organizationId),
        or(...CREDENTIAL_COLUMNS.map((column) => staleColumn(column, keyId))),
        after ? gt(TP.id, after) : undefined,
      ),
    )
    .orderBy(asc(TP.id))
    .limit(limit);
  return rows.map(({ id, ...values }) => ({ id, values }));
}

/** Cells still not under the active DEK version, per column (one tenant, inside its own system transaction). */
async function countStale(
  db: DbClient,
  organizationId: string,
  keyId: string,
): Promise<Record<CredentialColumn, number>> {
  return withOrgContext(db, systemOrgContext(organizationId), async (tx) => {
    const out = { client_secret_cipher: 0, sftp_key_cipher: 0, additional_config_cipher: 0 };
    for (const column of CREDENTIAL_COLUMNS) {
      const [row] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(TP)
        .where(and(eq(TP.organizationId, organizationId), staleColumn(column, keyId)));
      out[column] = Number(row?.n ?? 0);
    }
    return out;
  });
}

type ColumnPlan =
  | {
      readonly kind: "move";
      readonly column: CredentialColumn;
      readonly from: string;
      readonly to: string;
    }
  | { readonly kind: "failed"; readonly reason: "key_unavailable" | "unreadable" };

/** Compute (never write) the new value of every column of one row that is not under the active DEK. Open, seal and read-back all happen here. */
async function planRow(
  cipher: CredentialCipherPort,
  organizationId: string,
  row: Candidate,
): Promise<readonly ColumnPlan[]> {
  const plans: ColumnPlan[] = [];
  for (const column of CREDENTIAL_COLUMNS) {
    const stored = row.values[column];
    if (stored === null) continue;
    try {
      const moved = await cipher.reseal({ organizationId, rowId: row.id, column }, stored);
      if (moved.changed) plans.push({ kind: "move", column, from: stored, to: moved.stored });
    } catch (error) {
      plans.push({ kind: "failed", reason: resealFailureReason(error) });
    }
  }
  return plans;
}

/** Compare-and-set one column: only where it still holds the value the plan was computed from. */
async function swapColumn(
  tx: Tx,
  organizationId: string,
  rowId: string,
  plan: Extract<ColumnPlan, { kind: "move" }>,
): Promise<boolean> {
  const swapped = await tx
    .update(TP)
    .set(SET_OF[plan.column](plan.to))
    .where(
      and(
        eq(TP.organizationId, organizationId),
        eq(TP.id, rowId),
        sql`${COLUMN_OF[plan.column]} = ${plan.from}`,
      ),
    )
    .returning({ id: TP.id });
  return swapped.length === 1;
}

type BatchTally = Omit<CredentialBackfillCounts, "scanned">;

/** Apply one batch's plans inside the batch's own tenant transaction. A dry run counts and writes nothing. */
async function applyBatch(
  tx: Tx,
  organizationId: string,
  batch: readonly Candidate[],
  plans: ReadonlyMap<string, readonly ColumnPlan[]>,
  dryRun: boolean,
): Promise<BatchTally> {
  let tally: BatchTally = {
    migrated: 0,
    wouldMigrate: 0,
    skippedConcurrent: 0,
    failedKeyUnavailable: 0,
    failedUnreadable: 0,
  };
  for (const row of batch) {
    for (const plan of plans.get(row.id) ?? []) {
      if (plan.kind === "failed") {
        tally =
          plan.reason === "key_unavailable"
            ? { ...tally, failedKeyUnavailable: tally.failedKeyUnavailable + 1 }
            : { ...tally, failedUnreadable: tally.failedUnreadable + 1 };
      } else if (dryRun) {
        tally = { ...tally, wouldMigrate: tally.wouldMigrate + 1 };
      } else if (await swapColumn(tx, organizationId, row.id, plan)) {
        tally = { ...tally, migrated: tally.migrated + 1 };
      } else {
        tally = { ...tally, skippedConcurrent: tally.skippedConcurrent + 1 };
      }
    }
  }
  return tally;
}

/** A batch or run in which a cell could not be moved is a `failure` at `warn`, so a detection keyed on non-success sees it (the CLI exits 1). */
function outcomeOf(tally: Pick<BatchTally, "failedKeyUnavailable" | "failedUnreadable">) {
  const failed = tally.failedKeyUnavailable + tally.failedUnreadable > 0;
  return failed
    ? { outcome: "failure" as const, severity: "warn" as const }
    : { outcome: "success" as const, severity: "info" as const };
}

function systemContext(organizationId: string, runId: string) {
  return {
    organizationId,
    userId: null,
    actorKind: "system" as const,
    correlationId: runId,
  };
}

/** Re-seal one tenant's idle trading-partner credential secrets under the tenant key ring. See the file header for the guarantees. */
export async function backfillCredentialsForOrg(
  deps: { readonly db: DbClient; readonly cipher: CredentialCipherPort },
  organizationId: string,
  opts: CredentialBackfillOptions = {},
): Promise<CredentialBackfillReport> {
  const dryRun = opts.dryRun ?? false;
  // The gate lives in the library, not only the CLI: every real run needs the ring scheme, and in production the recorded drill.
  assertCredentialBackfillAllowed(opts.env ?? process.env, dryRun);
  const batchSize = Math.max(1, opts.batchSize ?? DEFAULT_BATCH_SIZE);
  const maxRows = opts.maxRows ?? DEFAULT_MAX_ROWS;
  const pauseMs = opts.pauseMs ?? DEFAULT_PAUSE_MS;
  const now = opts.now ?? Date.now;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const runId = (opts.newRunId ?? randomUUID)();
  const startedAt = now();
  let counts = zeroCounts();
  let examined = 0;
  let stopReason: CredentialBackfillReport["stoppedBy"] = "exhausted";

  // Fail before touching a row if this tenant has no usable ring (absent / destroyed / KEK not configured).
  const keyId = await deps.cipher.activeKeyId(organizationId);

  let cursor: string | null = null;
  for (;;) {
    if (examined >= maxRows) {
      stopReason = "max_rows";
      break;
    }
    if (opts.deadlineMs !== undefined && now() - startedAt >= opts.deadlineMs) {
      stopReason = "deadline";
      break;
    }
    const after: string | null = cursor;
    const limit = Math.min(batchSize, maxRows - examined);
    const batch: readonly Candidate[] = await guarded("reading a batch", () =>
      withOrgContext(deps.db, systemOrgContext(organizationId), (tx) =>
        nextBatch(tx, organizationId, keyId, after, limit),
      ),
    );
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1]?.id ?? cursor;

    // Everything that can fail on a value (open, seal, read-back) happens before the write transaction opens.
    const plans = new Map<string, readonly ColumnPlan[]>();
    for (const row of batch) plans.set(row.id, await planRow(deps.cipher, organizationId, row));
    await opts.beforeWrite?.();

    const tally = await guarded("writing a batch", () =>
      withOrgContext(deps.db, systemOrgContext(organizationId), async (tx) => {
        const batchTally = await applyBatch(tx, organizationId, batch, plans, dryRun);
        if (!dryRun) {
          await audit(tx as unknown as AuditExecutor, systemContext(organizationId, runId), {
            eventType: "m24.credential_backfill.batch",
            resourceKind: "m24_credential_backfill_run",
            resourceId: runId,
            ...outcomeOf(batchTally),
            context: { runId, scanned: batch.length, activeKeyId: keyId, ...batchTally },
          });
        }
        return batchTally;
      }),
    );
    counts = {
      scanned: counts.scanned + batch.length,
      migrated: counts.migrated + tally.migrated,
      wouldMigrate: counts.wouldMigrate + tally.wouldMigrate,
      skippedConcurrent: counts.skippedConcurrent + tally.skippedConcurrent,
      failedKeyUnavailable: counts.failedKeyUnavailable + tally.failedKeyUnavailable,
      failedUnreadable: counts.failedUnreadable + tally.failedUnreadable,
    };
    examined += batch.length;
    opts.onBatch?.({ scanned: batch.length, migrated: tally.migrated });
    if (pauseMs > 0) await sleep(pauseMs);
  }

  const remainingStale = await guarded("counting the remaining cells", () =>
    countStale(deps.db, organizationId, keyId),
  );
  const drained = CREDENTIAL_COLUMNS.every((column) => remainingStale[column] === 0);
  const complete = !dryRun && drained;
  const report: CredentialBackfillReport = {
    runId,
    organizationId,
    dryRun,
    activeKeyId: keyId,
    counts,
    remainingStale,
    complete,
    stoppedBy: complete ? "exhausted" : stopReason,
  };
  if (!dryRun) {
    await guarded("writing the run audit row", () =>
      withOrgContext(deps.db, systemOrgContext(organizationId), (tx) =>
        audit(tx as unknown as AuditExecutor, systemContext(organizationId, runId), {
          eventType: "m24.credential_backfill.run",
          resourceKind: "m24_credential_backfill_run",
          resourceId: runId,
          ...outcomeOf(counts),
          context: {
            runId,
            activeKeyId: keyId,
            stoppedBy: report.stoppedBy,
            complete,
            counts,
            remainingStale,
          },
        }),
      ),
    );
  }
  return report;
}

// --- the read-only counts (no ciphertext leaves the database) ---------------------------------------------------------------------
// One row per (organization, column, format, DEK version): how many cells are in which shape. The shape is decided IN the database
// with the same patterns the application dispatches on (`parseStoredCredential`): a ring value is `<DEK version>:<base64 of the 0x80
// envelope>` (the base64 of a leading 0x80 byte starts with `g`), a legacy value is the base64 of an envelope that starts with 0x01
// (`A` followed by Q..f), `ENC:deferred` is the pre-crypto placeholder. The runbook carries this text verbatim (a test holds the two
// equal), so an operator can run it with `psql` as the app role, one tenant at a time, without this code.
const RING_SHAPE = "'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:g[A-Za-z0-9+/]*={0,2}$'";
const LEGACY_SHAPE = "'^A[Q-Za-f][A-Za-z0-9+/]*={0,2}$'";

export const CREDENTIAL_FORMAT_COUNT_SQL = `SELECT t.organization_id, c.col AS "column",
  CASE
    WHEN c.v = 'ENC:deferred' THEN 'placeholder'
    WHEN c.v ~ ${RING_SHAPE} THEN 'ring'
    WHEN c.v ~ ${LEGACY_SHAPE} THEN 'legacy'
    ELSE 'unrecognised'
  END AS format,
  CASE WHEN c.v <> 'ENC:deferred' AND c.v ~ ${RING_SHAPE} THEN split_part(c.v, ':', 1) END AS dek_version,
  count(*) AS cells
FROM state_medicaid_trading_partner_credential t
CROSS JOIN LATERAL (VALUES
  ('client_secret_cipher', t.client_secret_cipher),
  ('sftp_key_cipher', t.sftp_key_cipher),
  ('additional_config_cipher', t.additional_config_cipher)
) AS c(col, v)
WHERE c.v IS NOT NULL AND c.v <> ''
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4`;

const ORG_FILTER_ANCHOR = "WHERE c.v IS NOT NULL AND c.v <> ''";

/** The same query for one tenant: the organization id is `$1`. */
export const CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL = CREDENTIAL_FORMAT_COUNT_SQL.replace(
  ORG_FILTER_ANCHOR,
  `WHERE t.organization_id = $1 AND c.v IS NOT NULL AND c.v <> ''`,
);

export interface CredentialFormatCount {
  readonly organizationId: string;
  readonly column: CredentialColumn;
  readonly format: "ring" | "legacy" | "placeholder" | "unrecognised";
  readonly dekVersion: string | null;
  readonly cells: number;
}

/** Run the per-tenant counts inside the tenant's own system transaction. Counts only, no value leaves the database. */
export async function countCredentialFormats(
  db: DbClient,
  organizationId: string,
): Promise<readonly CredentialFormatCount[]> {
  if (!UUID_PATTERN.test(organizationId)) {
    throw new CredentialBackfillRefusedError("the organization id must be a uuid");
  }
  // The id is validated above and sits in the text as a quoted literal: this query has no other parameter.
  const text = CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL.replace("$1", `'${organizationId}'`);
  const result = await guarded("counting the remaining cells", () =>
    withOrgContext(db, systemOrgContext(organizationId), (tx) => tx.execute(sql.raw(text))),
  );
  const rows = ((result as unknown as { rows?: unknown[] }).rows ?? result) as ReadonlyArray<
    Record<string, unknown>
  >;
  return rows.map((r) => ({
    organizationId: String(r.organization_id),
    column: r.column as CredentialColumn,
    format: r.format as CredentialFormatCount["format"],
    dekVersion:
      r.dek_version === null || r.dek_version === undefined ? null : String(r.dek_version),
    cells: Number(r.cells),
  }));
}
