// apps/backend/src/modules/23-billing-medicare/jobs/secret-backfill.ts — move one tenant's IDLE M23 stored secrets (the MAC-portal client
// secret and the clearinghouse account key) onto the tenant key ring (runbook §8.3.3 "M23 secrets: operator steps", ADR-0117).
// The structure is M24's credential backfill (24-billing-medicaid/jobs/credential-backfill.ts; read that header for the reasoning); this
// header states what differs. It is a sibling and not an `--kind` option of that command because the two jobs share no table, no cipher
// port and no audit event, and module 23 may not import module 24.
//
// An operator runs it per tenant (scripts/m23-secret-backfill.ts) after `M23_SECRET_SEAL_SCHEME=ring` is live. A secret that is saved
// again is sealed in the ring format by the save itself; this moves the ones nobody re-enters, so no stored value depends on the legacy master key any more (the clearinghouse fingerprints still do).
//   * ONE PASS PER KIND, each resumable and idempotent: the work list is "rows whose secret is not a ring value under the tenant's ACTIVE
//     DEK version", a killed run is resumed by running it again, and a finished row is never seen twice.
//   * SAFE UNDER CONCURRENT WRITES: the new value is computed (and read back) OUTSIDE the write transaction and written with a
//     compare-and-set on the exact value that was read; a save that lands in between changes that value, the swap matches nothing and
//     the cell is counted `skippedConcurrent`.
//   * NOTHING IS REPAIRED: a value that does not open is reported `failed` (with a reason key) and left exactly as it is.
//   * THE ROW IS NOT EDITED: `version` and `updated_at` are untouched; the table's audit trigger records one row per re-sealed cell.
//   * RATE LIMITED: `batchSize` rows per transaction, `pauseMs` between batches, `maxRows` / `deadlineMs` per run.
//   * AUDITED: one `m23.secret_backfill.batch` row per batch inside that batch's own transaction and one `m23.secret_backfill.run` row at
//     the end. Ids and counts only; a database error is reduced to its SQLSTATE (the driver's message carries ciphertext parameters).
// The values are read and written with fixed SQL text over fixed identifiers (the two kinds below); only values are parameters.
import { randomUUID } from "node:crypto";
import { type AuditExecutor, audit } from "@chartwarden/audit";
import type { DbClient } from "@chartwarden/db";
import { systemOrgContext, withOrgContext } from "@chartwarden/tenancy";
import { type SQL, sql } from "drizzle-orm";
import { MAC_SECRET_RING_FORMAT_VERSION, type MacSecretRingCipher } from "../routes/secret-cipher";
import {
  type M23SecretKind,
  M23SecretRingError,
  M23_SECRET_SEAL_SCHEME_ENV,
  m23SecretSealSchemeFromEnv,
} from "../secret-ring";
import {
  CLEARINGHOUSE_SECRET_RING_FORMAT_VERSION,
  type ClearinghouseSecretRingCipher,
} from "../tenant-clearinghouse/secret-cipher";

/** The operator-set flag that records "the escrow restore drill passed" (the M36 / M24 rule: required in a production environment). */
export const BACKFILL_ESCROW_DRILL_ENV = "M23_SECRET_BACKFILL_ESCROW_DRILL_CONFIRMED";
const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_PAUSE_MS = 250;
const DEFAULT_MAX_ROWS = 5_000;
/** What the organization eraser overwrites a MAC secret with (billing-eraser.ts): not a secret, never moved. */
const SHREDDED_MARKER = "[SHREDDED]";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SECRET_KINDS_IN_ORDER: readonly M23SecretKind[] = ["mac_credential", "clearinghouse"];

interface KindSpec {
  readonly table: string;
  readonly cipherColumn: string;
  readonly versionColumn: string;
  /** What the version column records for a ring value (the format; the DEK version is the stored prefix). */
  readonly ringFormatVersion: number;
  /** The row facts the legacy format also binds, as `column AS alias` text. */
  readonly bindingSelect: string;
  /** A stored value that is not a secret and never moves. */
  readonly skipValue: string | null;
}

const SPECS: Readonly<Record<M23SecretKind, KindSpec>> = {
  mac_credential: {
    table: "mac_submitter_credential",
    cipherColumn: "client_secret_cipher",
    versionColumn: "client_secret_dek_version",
    ringFormatVersion: MAC_SECRET_RING_FORMAT_VERSION,
    bindingSelect:
      "provider_entity_id::text AS provider_entity_id, mac_jurisdiction::text AS mac_jurisdiction",
    skipValue: SHREDDED_MARKER,
  },
  clearinghouse: {
    table: "tenant_clearinghouse_config",
    cipherColumn: "secret_cipher",
    versionColumn: "secret_dek_version",
    ringFormatVersion: CLEARINGHOUSE_SECRET_RING_FORMAT_VERSION,
    bindingSelect: "vendor, mode",
    skipValue: null,
  },
};

export class SecretBackfillRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretBackfillRefusedError";
  }
}

type RunPhase =
  | "reading a batch"
  | "writing a batch"
  | "counting the remaining cells"
  | "writing the run audit row";

/** A database failure inside a run, reduced to its SQLSTATE. The driver's message is dropped: it carries the statement's parameters. */
export class SecretBackfillError extends Error {
  readonly sqlState: string | undefined;
  constructor(phase: RunPhase, sqlState: string | undefined) {
    super(
      `M23 secret backfill: a database error ended the run while ${phase}${
        sqlState ? ` (SQLSTATE ${sqlState})` : ""
      }; nothing in a failed batch was written, run it again to resume`,
    );
    this.name = "SecretBackfillError";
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
    throw new SecretBackfillError(phase, sqlStateOf(error));
  }
}

/**
 * A real run needs the ring scheme (a legacy scheme keeps writing legacy values, so the backfill could never converge, and a rollback
 * would then meet values the old release cannot read) and, in a production environment, the recorded escrow-drill confirmation. A dry
 * run changes nothing and is always allowed. The scheme is read the way the application reads it, so a typo refuses.
 */
export function assertSecretBackfillAllowed(
  env: Readonly<Record<string, string | undefined>>,
  dryRun: boolean,
): void {
  if (dryRun) return;
  if (m23SecretSealSchemeFromEnv(env) !== "ring") {
    throw new SecretBackfillRefusedError(
      `refusing to re-seal M23 secrets: ${M23_SECRET_SEAL_SCHEME_ENV} is not 'ring'. Flip the scheme first (runbook §8.3.3, "M23 secrets: operator steps"); a run under 'legacy' could not converge, and a rollback would meet values the previous release cannot read.`,
    );
  }
  // FAIL CLOSED: the confirmation is waived only where NODE_ENV says development or test (an operator's host shell usually has no NODE_ENV).
  const environment = env.NODE_ENV?.trim().toLowerCase();
  if (environment === "development" || environment === "test") return;
  if (env[BACKFILL_ESCROW_DRILL_ENV]?.trim().toLowerCase() !== "true") {
    throw new SecretBackfillRefusedError(
      `refusing to re-seal M23 secrets: ${BACKFILL_ESCROW_DRILL_ENV} is not 'true' (and NODE_ENV is not development or test). Set it only after the M34_TENANT_KEK escrow restore drill has passed and is on record (runbook §8.3.3).`,
    );
  }
}

export interface SecretBackfillCiphers {
  readonly mac: MacSecretRingCipher;
  readonly clearinghouse: ClearinghouseSecretRingCipher;
}

export interface SecretBackfillOptions {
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
  readonly onBatch?: (progress: { kind: M23SecretKind; scanned: number; migrated: number }) => void;
  /** Tests only: runs between computing a batch and writing it (to land a concurrent save in the gap). */
  readonly beforeWrite?: () => Promise<void>;
}

/** Cell tallies for one kind (one cell per row); `scanned` counts rows. */
export interface SecretBackfillCounts {
  readonly scanned: number;
  readonly migrated: number;
  readonly wouldMigrate: number;
  readonly skippedConcurrent: number;
  readonly failedKeyUnavailable: number;
  readonly failedUnreadable: number;
}

export interface SecretBackfillReport {
  readonly runId: string;
  readonly organizationId: string;
  readonly dryRun: boolean;
  /** The DEK version a value moved now is sealed under. */
  readonly activeKeyId: string;
  readonly counts: Readonly<Record<M23SecretKind, SecretBackfillCounts>>;
  /** Values still not under the active DEK version after this run, per kind. */
  readonly remainingStale: Readonly<Record<M23SecretKind, number>>;
  /** True only for a real run that ended with nothing stale. */
  readonly complete: boolean;
  readonly stoppedBy: "exhausted" | "max_rows" | "deadline";
}

const zeroCounts = (): SecretBackfillCounts => ({
  scanned: 0,
  migrated: 0,
  wouldMigrate: 0,
  skippedConcurrent: 0,
  failedKeyUnavailable: 0,
  failedUnreadable: 0,
});

type Tx = Parameters<Parameters<DbClient["transaction"]>[0]>[0];

const rowsOf = (result: unknown): ReadonlyArray<Record<string, unknown>> =>
  ((result as { rows?: unknown[] }).rows ?? result) as ReadonlyArray<Record<string, unknown>>;

/** "this cell holds a real value that is not a ring value under DEK version `keyId`" (a prefix test, never a LIKE pattern). */
function staleCondition(spec: KindSpec, keyId: string): SQL {
  const column = sql.raw(spec.cipherColumn);
  const skip = spec.skipValue === null ? sql`` : sql` AND ${column} <> ${spec.skipValue}`;
  return sql`(${column} IS NOT NULL AND ${column} <> ''${skip} AND NOT starts_with(${column}, ${`${keyId}:`}))`;
}

interface Candidate {
  readonly id: string;
  readonly stored: string;
  readonly row: Readonly<Record<string, unknown>>;
}

async function nextBatch(
  tx: Tx,
  kind: M23SecretKind,
  organizationId: string,
  keyId: string,
  after: string | null,
  limit: number,
): Promise<readonly Candidate[]> {
  const spec = SPECS[kind];
  const result = await tx.execute(
    sql`SELECT id::text AS id, ${sql.raw(spec.cipherColumn)} AS stored, ${sql.raw(spec.bindingSelect)}
        FROM ${sql.raw(spec.table)}
        WHERE organization_id = ${organizationId}::uuid
          AND ${staleCondition(spec, keyId)}
          AND (${after}::uuid IS NULL OR id > ${after}::uuid)
        ORDER BY id
        LIMIT ${limit}`,
  );
  return rowsOf(result).map((row) => ({ id: String(row.id), stored: String(row.stored), row }));
}

/** Values still not under the active DEK version, per kind (one tenant, inside its own system transaction). */
async function countStale(
  db: DbClient,
  organizationId: string,
  keyId: string,
): Promise<Record<M23SecretKind, number>> {
  return withOrgContext(db, systemOrgContext(organizationId), async (tx) => {
    const out: Record<M23SecretKind, number> = { mac_credential: 0, clearinghouse: 0 };
    for (const kind of SECRET_KINDS_IN_ORDER) {
      const spec = SPECS[kind];
      const result = await tx.execute(
        sql`SELECT count(*)::int AS n FROM ${sql.raw(spec.table)}
            WHERE organization_id = ${organizationId}::uuid AND ${staleCondition(spec, keyId)}`,
      );
      out[kind] = Number(rowsOf(result)[0]?.n ?? 0);
    }
    return out;
  });
}

type Plan =
  | { readonly kind: "move"; readonly from: string; readonly to: string }
  | { readonly kind: "failed"; readonly reason: "key_unavailable" | "unreadable" }
  | { readonly kind: "none" };

/** Compute (never write) the new value of one row's secret. Open, seal and read-back all happen here. */
async function planRow(
  ciphers: SecretBackfillCiphers,
  kind: M23SecretKind,
  organizationId: string,
  candidate: Candidate,
): Promise<Plan> {
  try {
    const moved =
      kind === "mac_credential"
        ? await ciphers.mac.reseal(
            organizationId,
            {
              providerEntityId: String(candidate.row.provider_entity_id),
              macJurisdiction: String(candidate.row.mac_jurisdiction),
              rowId: candidate.id,
            },
            candidate.stored,
          )
        : await ciphers.clearinghouse.reseal(
            organizationId,
            {
              // The row's own text: a value outside the cipher's vendor and mode sets fails to open, which is what is reported.
              vendor: String(candidate.row.vendor) as never,
              mode: String(candidate.row.mode) as never,
              rowId: candidate.id,
            },
            candidate.stored,
          );
    return moved.changed
      ? { kind: "move", from: candidate.stored, to: moved.stored }
      : { kind: "none" };
  } catch (error) {
    return {
      kind: "failed",
      reason: error instanceof M23SecretRingError ? error.reason : "unreadable",
    };
  }
}

/** Compare-and-set one cell: only where it still holds the value the plan was computed from. */
async function swapCell(
  tx: Tx,
  kind: M23SecretKind,
  organizationId: string,
  rowId: string,
  plan: Extract<Plan, { kind: "move" }>,
): Promise<boolean> {
  const spec = SPECS[kind];
  const cipher = sql.raw(spec.cipherColumn);
  const swapped = await tx.execute(
    sql`UPDATE ${sql.raw(spec.table)}
        SET ${cipher} = ${plan.to}, ${sql.raw(spec.versionColumn)} = ${spec.ringFormatVersion}
        WHERE organization_id = ${organizationId}::uuid AND id = ${rowId}::uuid AND ${cipher} = ${plan.from}
        RETURNING id`,
  );
  return rowsOf(swapped).length === 1;
}

type BatchTally = Omit<SecretBackfillCounts, "scanned">;
const zeroTally = (): BatchTally => ({
  migrated: 0,
  wouldMigrate: 0,
  skippedConcurrent: 0,
  failedKeyUnavailable: 0,
  failedUnreadable: 0,
});

/** Apply one batch's plans inside the batch's own tenant transaction. A dry run counts and writes nothing. */
async function applyBatch(
  tx: Tx,
  kind: M23SecretKind,
  organizationId: string,
  batch: readonly Candidate[],
  plans: ReadonlyMap<string, Plan>,
  dryRun: boolean,
): Promise<BatchTally> {
  let tally = zeroTally();
  for (const row of batch) {
    const plan = plans.get(row.id);
    if (!plan || plan.kind === "none") continue;
    if (plan.kind === "failed") {
      tally =
        plan.reason === "key_unavailable"
          ? { ...tally, failedKeyUnavailable: tally.failedKeyUnavailable + 1 }
          : { ...tally, failedUnreadable: tally.failedUnreadable + 1 };
    } else if (dryRun) {
      tally = { ...tally, wouldMigrate: tally.wouldMigrate + 1 };
    } else if (await swapCell(tx, kind, organizationId, row.id, plan)) {
      tally = { ...tally, migrated: tally.migrated + 1 };
    } else {
      tally = { ...tally, skippedConcurrent: tally.skippedConcurrent + 1 };
    }
  }
  return tally;
}

/** A batch or run in which a cell could not be moved is a `failure` at `warn`, so a detection keyed on non-success sees it (the CLI exits 1). */
function outcomeOf(tally: Pick<BatchTally, "failedKeyUnavailable" | "failedUnreadable">) {
  return tally.failedKeyUnavailable + tally.failedUnreadable > 0
    ? { outcome: "failure" as const, severity: "warn" as const }
    : { outcome: "success" as const, severity: "info" as const };
}

const systemContext = (organizationId: string, runId: string) => ({
  organizationId,
  userId: null,
  actorKind: "system" as const,
  correlationId: runId,
});

const addCounts = (
  total: SecretBackfillCounts,
  scanned: number,
  tally: BatchTally,
): SecretBackfillCounts => ({
  scanned: total.scanned + scanned,
  migrated: total.migrated + tally.migrated,
  wouldMigrate: total.wouldMigrate + tally.wouldMigrate,
  skippedConcurrent: total.skippedConcurrent + tally.skippedConcurrent,
  failedKeyUnavailable: total.failedKeyUnavailable + tally.failedKeyUnavailable,
  failedUnreadable: total.failedUnreadable + tally.failedUnreadable,
});

/** Re-seal one tenant's idle M23 secrets under the tenant key ring. See the file header for the guarantees. */
export async function backfillSecretsForOrg(
  deps: { readonly db: DbClient; readonly ciphers: SecretBackfillCiphers },
  organizationId: string,
  opts: SecretBackfillOptions = {},
): Promise<SecretBackfillReport> {
  const dryRun = opts.dryRun ?? false;
  // The gate lives in the library, not only the CLI: every real run needs the ring scheme, and in production the recorded drill.
  assertSecretBackfillAllowed(opts.env ?? process.env, dryRun);
  const batchSize = Math.max(1, opts.batchSize ?? DEFAULT_BATCH_SIZE);
  const maxRows = opts.maxRows ?? DEFAULT_MAX_ROWS;
  const pauseMs = opts.pauseMs ?? DEFAULT_PAUSE_MS;
  const now = opts.now ?? Date.now;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const runId = (opts.newRunId ?? randomUUID)();
  const startedAt = now();
  const counts: Record<M23SecretKind, SecretBackfillCounts> = {
    mac_credential: zeroCounts(),
    clearinghouse: zeroCounts(),
  };
  let examined = 0;
  let stopReason: SecretBackfillReport["stoppedBy"] = "exhausted";

  // Fail before touching a row if this tenant has no usable ring (absent / destroyed / KEK not configured).
  const keyId = await deps.ciphers.mac.activeKeyId(organizationId);

  for (const kind of SECRET_KINDS_IN_ORDER) {
    let cursor: string | null = null;
    while (stopReason === "exhausted") {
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
          nextBatch(tx, kind, organizationId, keyId, after, limit),
        ),
      );
      if (batch.length === 0) break;
      cursor = batch[batch.length - 1]?.id ?? cursor;

      // Everything that can fail on a value (open, seal, read-back) happens before the write transaction opens.
      const plans = new Map<string, Plan>();
      for (const row of batch) {
        plans.set(row.id, await planRow(deps.ciphers, kind, organizationId, row));
      }
      await opts.beforeWrite?.();

      const tally = await guarded("writing a batch", () =>
        withOrgContext(deps.db, systemOrgContext(organizationId), async (tx) => {
          const batchTally = await applyBatch(tx, kind, organizationId, batch, plans, dryRun);
          if (!dryRun) {
            await audit(tx as unknown as AuditExecutor, systemContext(organizationId, runId), {
              eventType: "m23.secret_backfill.batch",
              resourceKind: "m23_secret_backfill_run",
              resourceId: runId,
              ...outcomeOf(batchTally),
              context: { runId, kind, scanned: batch.length, activeKeyId: keyId, ...batchTally },
            });
          }
          return batchTally;
        }),
      );
      counts[kind] = addCounts(counts[kind], batch.length, tally);
      examined += batch.length;
      opts.onBatch?.({ kind, scanned: batch.length, migrated: tally.migrated });
      if (pauseMs > 0) await sleep(pauseMs);
    }
  }

  const remainingStale = await guarded("counting the remaining cells", () =>
    countStale(deps.db, organizationId, keyId),
  );
  const drained = SECRET_KINDS_IN_ORDER.every((kind) => remainingStale[kind] === 0);
  const complete = !dryRun && drained;
  const report: SecretBackfillReport = {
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
    const total = SECRET_KINDS_IN_ORDER.reduce<BatchTally>(
      (sum, kind) => ({
        migrated: sum.migrated + counts[kind].migrated,
        wouldMigrate: 0,
        skippedConcurrent: sum.skippedConcurrent + counts[kind].skippedConcurrent,
        failedKeyUnavailable: sum.failedKeyUnavailable + counts[kind].failedKeyUnavailable,
        failedUnreadable: sum.failedUnreadable + counts[kind].failedUnreadable,
      }),
      zeroTally(),
    );
    await guarded("writing the run audit row", () =>
      withOrgContext(deps.db, systemOrgContext(organizationId), (tx) =>
        audit(tx as unknown as AuditExecutor, systemContext(organizationId, runId), {
          eventType: "m23.secret_backfill.run",
          resourceKind: "m23_secret_backfill_run",
          resourceId: runId,
          ...outcomeOf(total),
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
// One row per (organization, kind, format, DEK version): how many stored secrets are in which shape. The shape is decided IN the
// database with the same patterns the application dispatches on: a ring value is `<DEK version>:<base64 of the 0x80 envelope>` (the
// base64 of a leading 0x80 byte starts with `g`); a legacy MAC value is the base64 of an envelope that starts with 0x02 (`A` followed
// by g..v), a legacy clearinghouse value one that starts with 0x01 (`A` followed by Q..f); `[SHREDDED]` is what the organization
// eraser leaves. The runbook carries this text verbatim (a test holds the two equal), so an operator can run it with `psql` as the app
// role, one tenant at a time, without this code.
const RING_SHAPE = "'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:g[A-Za-z0-9+/]*={0,2}$'";

export const SECRET_FORMAT_COUNT_SQL = `SELECT s.organization_id, s.kind,
  CASE
    WHEN s.v = '[SHREDDED]' THEN 'shredded'
    WHEN s.v ~ ${RING_SHAPE} THEN 'ring'
    WHEN s.v ~ s.legacy_shape THEN 'legacy'
    ELSE 'unrecognised'
  END AS format,
  CASE WHEN s.v <> '[SHREDDED]' AND s.v ~ ${RING_SHAPE} THEN split_part(s.v, ':', 1) END AS dek_version,
  count(*) AS cells
FROM (
  SELECT organization_id, 'mac_credential' AS kind, client_secret_cipher AS v, '^A[g-v][A-Za-z0-9+/]*={0,2}$' AS legacy_shape
    FROM mac_submitter_credential
  UNION ALL
  SELECT organization_id, 'clearinghouse', secret_cipher, '^A[Q-Za-f][A-Za-z0-9+/]*={0,2}$'
    FROM tenant_clearinghouse_config
) s
WHERE s.v IS NOT NULL AND s.v <> ''
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4`;

const ORG_FILTER_ANCHOR = "WHERE s.v IS NOT NULL AND s.v <> ''";

/** The same query for one tenant: the organization id is `$1`. */
export const SECRET_FORMAT_COUNT_FOR_ORG_SQL = SECRET_FORMAT_COUNT_SQL.replace(
  ORG_FILTER_ANCHOR,
  `WHERE s.organization_id = $1 AND s.v IS NOT NULL AND s.v <> ''`,
);

export interface SecretFormatCount {
  readonly organizationId: string;
  readonly kind: M23SecretKind;
  readonly format: "ring" | "legacy" | "shredded" | "unrecognised";
  readonly dekVersion: string | null;
  readonly cells: number;
}

/** Run the per-tenant counts inside the tenant's own system transaction. Counts only, no value leaves the database. */
export async function countSecretFormats(
  db: DbClient,
  organizationId: string,
): Promise<readonly SecretFormatCount[]> {
  if (!UUID_PATTERN.test(organizationId)) {
    throw new SecretBackfillRefusedError("the organization id must be a uuid");
  }
  // The id is validated above and sits in the text as a quoted literal: this query has no other parameter.
  const text = SECRET_FORMAT_COUNT_FOR_ORG_SQL.replace("$1", `'${organizationId}'`);
  const result = await guarded("counting the remaining cells", () =>
    withOrgContext(db, systemOrgContext(organizationId), (tx) => tx.execute(sql.raw(text))),
  );
  return rowsOf(result).map((r) => ({
    organizationId: String(r.organization_id),
    kind: r.kind as M23SecretKind,
    format: r.format as SecretFormatCount["format"],
    dekVersion:
      r.dek_version === null || r.dek_version === undefined ? null : String(r.dek_version),
    cells: Number(r.cells),
  }));
}
