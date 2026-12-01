// apps/backend/src/modules/41-billing-commercial/jobs/ack-replay-tool.ts - the operator tool that replays held payer acknowledgments (#820, CW-PI-07).
//
// WHY A TOOL when the pull already replays every held row: the pull replays quietly, per provider entity, only while a worker runs and a
// clearinghouse is bound, and an operator cannot see what it would do. This is the on-demand, reviewable version: a read-only PLAN says
// what would replay and, for every row that would not, the CODE that blocks it (ack-replay-classify.ts); an APPLY, capped and attributed,
// replays only what the plan named. The per-reason verdicts are in docs/history/m41-ack-quarantine-followups.md and the runbook.
//
// SAFETY, by construction:
//   - it holds NO clearinghouse: the binding it hands the apply core has a vendor key and a transport that throws if ever called, so it
//     cannot send, resend or inquire, and "duplicate send" is not a state this code can reach;
//   - it applies through `applyValidEvent`, the very function the pull uses (receipt rule, vendor rule, scope rule, state transitions,
//     unique-key collapse), so a replay records only what the apply core accepts. What it does NOT reproduce is the pull's tenant gating
//     (the organization's resolved clearinghouse binding and active status): `--vendor` and `--org` are the operator's assertion, and the
//     tool holds no credential to resolve a binding;
//   - it NEVER abandons, deletes or rewrites a row it does not apply, and never touches a row past the 45-day window (`aged`): those stay
//     for the audited sweep (an inquiry, then `m41.claim.ack_abandoned`);
//   - one transaction per organization under `withOrgContext` (RLS as the caller's role plus explicit organization filters), with a lock
//     and a statement timeout; each row is locked FOR UPDATE and re-classified there, so a row another tick resolved in the meantime is
//     skipped, never applied twice;
//   - one `m41.claim.ack_replayed` event per replayed row, validated by the real catalog inside the same transaction (a payload that does
//     not validate throws and rolls the organization back), carrying the run id and the operator's labels; the run id is also the
//     correlation id of the table's row-level write audit;
//   - a replayed row is never replayed again, and an applied acknowledgment collapses on its unique key. A later run can still find rows
//     that became replayable meanwhile (for example a payer answer whose submission a clearinghouse-stage replay just settled).
// Output is ids and codes only: no control number, no event content, no names.
import { type DbClient, schema } from "@chartwarden/db";
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { CommercialOutboxPort, CommercialTx } from "../services/types";
import {
  ACK_POLL_MAX_AGE_DAYS,
  type AckApplyDeps,
  DAY_MS,
  REPLAYABLE_REASONS,
  applyValidEvent,
  inOrg,
  nowOf,
} from "./ack-apply";
import {
  type BlockedVerdict,
  type HeldRowFacts,
  type SubmissionFacts,
  classifyHeldRow,
} from "./ack-replay-classify";

/**
 * The clearinghouse streams the tool replays. `claimmd` is excluded on purpose: the platform's own Claim.MD account feeds the BIL-1.1
 * inbox, never this lane (`applyValidEvent` refuses it), and a tenant's own Claim.MD pull replays through the pull. `direct_mac` cannot
 * carry a commercial claim. ponytail: add a vendor here when its rows need the operator path.
 */
export const REPLAY_TOOL_VENDORS = ["stedi"] as const;
export type ReplayVendor = (typeof REPLAY_TOOL_VENDORS)[number];

/**
 * Held rows one organization's plan looks at (rows of the named stream younger than the 45-day window; the rest are counted, see
 * `excluded`); more is reported as `truncated` and an apply is refused (the plan would be incomplete).
 */
export const SCAN_LIMIT = 1000;
/** Bounds on one organization's apply transaction, so a stuck lock or a runaway statement fails the tenant (rolled back, safe to re-run). */
const APPLY_LOCK_TIMEOUT = "10s";
const APPLY_STATEMENT_TIMEOUT = "120s";

/** Guard for callers other than the CLI: only the allow-listed streams are replayed. */
function assertReplayVendor(vendor: string): asserts vendor is ReplayVendor {
  if (!(REPLAY_TOOL_VENDORS as readonly string[]).includes(vendor)) {
    throw new Error("REPLAY_VENDOR_UNSUPPORTED");
  }
}

export interface AckReplayDeps {
  readonly db: DbClient;
  /** The REAL catalog-validating publisher in production and in tests (never a no-op). */
  readonly outbox: CommercialOutboxPort;
  readonly now?: () => Date;
}

export interface PlannedReplay {
  readonly rowId: string;
  readonly reason: string;
}
export interface BlockedRow extends PlannedReplay {
  readonly verdict: BlockedVerdict;
}
export interface OrgReplayPlan {
  readonly organizationId: string;
  readonly vendor: ReplayVendor;
  readonly scanned: number;
  /** More unresolved replayable rows exist than {@link SCAN_LIMIT}: the plan is partial and `--apply` refuses it. */
  readonly truncated: boolean;
  readonly replay: readonly PlannedReplay[];
  readonly blocked: readonly BlockedRow[];
  /**
   * Held rows left out of the scan and counted instead (never touched): `aged` rows (created before the 45-day window, the sweep owns
   * them) and `foreignStream` rows (held from another stream than the named one, younger than the window).
   */
  readonly excluded: { readonly aged: number; readonly foreignStream: number };
  /** Unresolved `malformed` rows: nothing was kept to replay, a person closes them with the `resolve` route. */
  readonly reviewOnlyMalformed: number;
}

/** The operator-facing counts of a plan (the plan itself already holds ids and codes only). */
export interface OrgReplayReport extends OrgReplayPlan {
  readonly counts: {
    readonly replay: number;
    readonly blocked: Readonly<Record<string, number>>;
    readonly reviewOnlyMalformed: number;
  };
}

export function replayReport(plan: OrgReplayPlan): OrgReplayReport {
  const blocked: Record<string, number> = {};
  for (const b of plan.blocked) blocked[b.verdict] = (blocked[b.verdict] ?? 0) + 1;
  // the rows left out of the scan are blocked rows too (aged, foreign_stream), counted rather than listed
  if (plan.excluded.aged > 0) blocked.aged = (blocked.aged ?? 0) + plan.excluded.aged;
  if (plan.excluded.foreignStream > 0) {
    blocked.foreign_stream = (blocked.foreign_stream ?? 0) + plan.excluded.foreignStream;
  }
  return {
    ...plan,
    counts: {
      replay: plan.replay.length,
      blocked,
      reviewOnlyMalformed: plan.reviewOnlyMalformed,
    },
  };
}

/** A hard stop before any write: the plan is bigger than the cap, or incomplete. */
export class ReplayPlanRefusedError extends Error {
  constructor(
    readonly organizationId: string,
    readonly code: "plan_over_cap" | "plan_truncated",
    readonly planned: number,
    readonly maxRows: number,
  ) {
    super(
      `ack replay plan refused (${code}): ${planned} planned, cap ${maxRows}; nothing was written`,
    );
    this.name = "ReplayPlanRefusedError";
  }
}

const refuseClearinghouse = (): never => {
  throw new Error("REPLAY_TOOL_NEVER_CALLS_THE_CLEARINGHOUSE");
};

/** The apply core's deps: the named vendor stream, and a binding that cannot reach any clearinghouse. */
function applyDepsFor(deps: AckReplayDeps, vendor: ReplayVendor): AckApplyDeps {
  return {
    db: deps.db,
    outbox: deps.outbox,
    ...(deps.now ? { now: deps.now } : {}),
    binding: {
      vendor,
      transport: {
        fetchAcknowledgments: refuseClearinghouse,
        fetchClaimStatus: refuseClearinghouse,
      },
    },
    contexts: { contextFor: refuseClearinghouse },
  };
}

const heldColumns = () => {
  const Q = schema.commercialAckQuarantine;
  return {
    id: Q.id,
    eventId: Q.eventId,
    controlNumber: Q.controlNumber,
    reason: Q.reason,
    clearinghouseKey: Q.clearinghouseKey,
    event: Q.event,
    createdAt: Q.createdAt,
    providerEntityId: Q.providerEntityId,
  };
};

/** Every submission of the organization carrying one of these control numbers (any provider entity, any status), grouped by number. */
async function submissionsByControlNumber(
  tx: CommercialTx,
  organizationId: string,
  controlNumbers: readonly string[],
): Promise<ReadonlyMap<string, readonly SubmissionFacts[]>> {
  const grouped = new Map<string, SubmissionFacts[]>();
  if (controlNumbers.length === 0) return grouped;
  const S = schema.commercialSubmissions;
  const rows = await tx
    .select({
      controlNumber: S.controlNumber,
      claimId: S.claimId,
      providerEntityId: S.providerEntityId,
      status: S.status,
      clearinghouseKey: S.clearinghouseKey,
      requestedAt: S.requestedAt,
    })
    .from(S)
    .where(
      and(eq(S.organizationId, organizationId), inArray(S.controlNumber, [...controlNumbers])),
    );
  for (const { controlNumber, ...facts } of rows) {
    grouped.set(controlNumber, [...(grouped.get(controlNumber) ?? []), facts]);
  }
  return grouped;
}

/** READ ONLY. What would replay for one organization, and why each other held row would not. */
export async function planAckReplayForOrg(
  deps: AckReplayDeps,
  organizationId: string,
  vendor: ReplayVendor,
): Promise<OrgReplayPlan> {
  assertReplayVendor(vendor);
  const applyDeps = applyDepsFor(deps, vendor);
  const now = nowOf(applyDeps);
  const cutoff = new Date(now.getTime() - ACK_POLL_MAX_AGE_DAYS * DAY_MS);
  const Q = schema.commercialAckQuarantine;
  return inOrg(applyDeps, organizationId, async (tx) => {
    const unresolved = and(eq(Q.organizationId, organizationId), isNull(Q.resolvedAt));
    const replayableUnresolved = and(unresolved, inArray(Q.reason, [...REPLAYABLE_REASONS]));
    // Rows that can never replay here are counted, not scanned, so they cannot crowd the replayable ones out of the scan window:
    // aged (the row alone is past the window; classifyHeldRow would block it too, whatever else it would say first, so a pre-1279 row
    // with no stored event, or one a newer submission outlives, is counted here as aged) and held from another stream.
    const [excluded] = await tx
      .select({
        aged: sql<number>`count(*) filter (where ${Q.createdAt} < ${cutoff.toISOString()}::timestamptz)::int`,
        foreignStream: sql<number>`count(*) filter (where ${Q.createdAt} >= ${cutoff.toISOString()}::timestamptz and ${Q.clearinghouseKey} <> ${vendor})::int`,
      })
      .from(Q)
      .where(replayableUnresolved);
    const held = await tx
      .select(heldColumns())
      .from(Q)
      .where(and(replayableUnresolved, eq(Q.clearinghouseKey, vendor), gte(Q.createdAt, cutoff)))
      .orderBy(asc(Q.createdAt), asc(Q.id))
      .limit(SCAN_LIMIT + 1);
    const [malformed] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(Q)
      .where(and(unresolved, eq(Q.reason, "malformed")));
    const rows = held.slice(0, SCAN_LIMIT);
    const numbers = [...new Set(rows.flatMap((r) => (r.controlNumber ? [r.controlNumber] : [])))];
    const submissions = await submissionsByControlNumber(tx, organizationId, numbers);
    const replay: PlannedReplay[] = [];
    const blocked: BlockedRow[] = [];
    for (const row of rows) {
      const facts = row.controlNumber ? (submissions.get(row.controlNumber) ?? []) : [];
      const c = classifyHeldRow(row, facts, vendor, now);
      if (c.verdict === "replay") replay.push({ rowId: row.id, reason: row.reason });
      else blocked.push({ rowId: row.id, reason: row.reason, verdict: c.verdict });
    }
    return {
      organizationId,
      vendor,
      scanned: rows.length,
      truncated: held.length > SCAN_LIMIT,
      replay,
      blocked,
      excluded: { aged: excluded?.aged ?? 0, foreignStream: excluded?.foreignStream ?? 0 },
      reviewOnlyMalformed: malformed?.n ?? 0,
    };
  });
}

export interface ReplayApplyOptions {
  /** The most rows this organization's apply may replay; a bigger plan is refused whole. */
  readonly maxRows: number;
  /** Stitches the events of one run together. */
  readonly runId: string;
  /** The operator's short label and the run's reason label (slugs, validated by the CLI): self-asserted, recorded on every event. */
  readonly operator: string;
  readonly reason: string;
}

export interface ReplayedRow {
  readonly rowId: string;
  readonly claimId: string;
  readonly outcome: "applied" | "duplicate";
}
export interface SkippedRow {
  readonly rowId: string;
  /** A blocked verdict, `already_resolved` (another tick got there first) or `still_held` (the apply core would still hold it). */
  readonly code: BlockedVerdict | "already_resolved" | "still_held";
}
export interface OrgReplayApplyResult {
  readonly organizationId: string;
  readonly replayed: readonly ReplayedRow[];
  readonly skipped: readonly SkippedRow[];
}

/** One planned row, in the caller's organization transaction. */
async function replayOne(
  applyDeps: AckApplyDeps,
  tx: CommercialTx,
  plan: OrgReplayPlan,
  item: PlannedReplay,
  options: ReplayApplyOptions,
): Promise<ReplayedRow | SkippedRow> {
  const { organizationId, vendor } = plan;
  const Q = schema.commercialAckQuarantine;
  // claim the row first: another tick that resolved it (applied OR abandoned) must not be followed by a second way out
  const [row] = await tx
    .select(heldColumns())
    .from(Q)
    .where(and(eq(Q.id, item.rowId), eq(Q.organizationId, organizationId), isNull(Q.resolvedAt)))
    .for("update");
  if (!row) return { rowId: item.rowId, code: "already_resolved" };
  const facts = row.controlNumber
    ? ((await submissionsByControlNumber(tx, organizationId, [row.controlNumber])).get(
        row.controlNumber,
      ) ?? [])
    : [];
  // judged again under the lock with fresh facts (and the clock now): the plan may be minutes old
  const c = classifyHeldRow(row as HeldRowFacts, facts, vendor, nowOf(applyDeps));
  if (c.verdict !== "replay") return { rowId: row.id, code: c.verdict };

  const out = await applyValidEvent(
    applyDeps,
    tx,
    { organizationId, providerEntityId: row.providerEntityId },
    c.event,
  );
  if (out.result !== "applied" && out.result !== "duplicate") {
    return { rowId: row.id, code: out.result === "unmatched" ? "no_submission" : "still_held" };
  }
  const stamped = await tx
    .update(Q)
    .set({ resolvedAt: nowOf(applyDeps), resolution: "applied" })
    .where(and(eq(Q.id, row.id), eq(Q.organizationId, organizationId), isNull(Q.resolvedAt)))
    .returning({ id: Q.id });
  if (stamped.length === 0) return { rowId: row.id, code: "already_resolved" };
  const A = schema.commercialAcknowledgments;
  const [recorded] = await tx
    .select({ claimId: A.claimId })
    .from(A)
    .where(
      and(
        eq(A.organizationId, organizationId),
        eq(A.clearinghouseKey, vendor),
        eq(A.eventId, row.eventId),
      ),
    )
    .limit(1);
  // an applied or duplicate outcome always has its acknowledgment row; if not, fail closed and roll the organization back
  if (!recorded) throw new Error("REPLAY_ACK_NOT_RECORDED");
  await applyDeps.outbox.publish(tx, {
    eventName: "m41.claim.ack_replayed",
    organizationId,
    aggregateKind: "commercial_ack_quarantine",
    aggregateId: row.id,
    payload: {
      eventId: row.eventId,
      controlNumber: row.controlNumber,
      claimId: recorded.claimId,
      reason: row.reason,
      outcome: out.result,
      runId: options.runId,
      operatorLabel: options.operator,
      replayReason: options.reason,
    },
  });
  return { rowId: row.id, claimId: recorded.claimId, outcome: out.result };
}

/**
 * Apply ONE organization's plan: one transaction, the planned rows only, each judged again under its lock. Refuses (before any write) a
 * plan that is over the cap or truncated. Pass the plan from {@link planAckReplayForOrg}.
 */
export async function applyAckReplayForOrg(
  deps: AckReplayDeps,
  plan: OrgReplayPlan,
  options: ReplayApplyOptions,
): Promise<OrgReplayApplyResult> {
  const { organizationId } = plan;
  if (plan.truncated) {
    throw new ReplayPlanRefusedError(
      organizationId,
      "plan_truncated",
      plan.replay.length,
      options.maxRows,
    );
  }
  if (plan.replay.length > options.maxRows) {
    throw new ReplayPlanRefusedError(
      organizationId,
      "plan_over_cap",
      plan.replay.length,
      options.maxRows,
    );
  }
  assertReplayVendor(plan.vendor);
  const applyDeps = applyDepsFor(deps, plan.vendor);
  return inOrg(applyDeps, organizationId, async (tx) => {
    // bounded waits, and the run id as the correlation id of every row-level write audit this transaction produces (transaction-local)
    await tx.execute(
      sql`select set_config('lock_timeout', ${APPLY_LOCK_TIMEOUT}, true), set_config('statement_timeout', ${APPLY_STATEMENT_TIMEOUT}, true), set_config('app.correlation_id', ${options.runId}, true)`,
    );
    const replayed: ReplayedRow[] = [];
    const skipped: SkippedRow[] = [];
    for (const item of plan.replay) {
      const r = await replayOne(applyDeps, tx, plan, item, options);
      if ("outcome" in r) replayed.push(r);
      else skipped.push(r);
    }
    return { organizationId, replayed, skipped };
  });
}
