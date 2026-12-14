/**
 * ChartWarden - the CW-PI-07 held-acknowledgment replay runner: argument parsing and the per-tenant orchestration behind
 * `scripts/m41-replay-held-acks.ts` (issue #820).
 *
 * DRY-RUN BY DEFAULT: without `--apply` it plans every tenant read-only and reports counts, row ids and codes. With `--apply` it first
 * plans EVERY tenant, refuses the whole run (nothing written, exit 3) when the replays in all tenants together exceed `--max-rows`
 * (or a tenant's plan was truncated), and only then applies tenant by tenant (one transaction each, one `m41.claim.ack_replayed`
 * event per replayed row; `--vendor` and `--org` are the operator's assertion, the tool resolves no clearinghouse binding). What replays, and what is left for the automatic sweep or a person, is documented in
 * `apps/backend/src/modules/41-billing-commercial/jobs/ack-replay-tool.ts` and `docs/runbooks/m41-ack-quarantine-replay.md`.
 *
 * Output is ids and codes only: no control number, no event content, no names.
 */
import {
  type AckReplayDeps,
  type OrgReplayApplyResult,
  type OrgReplayPlan,
  type OrgReplayReport,
  REPLAY_TOOL_VENDORS,
  ReplayPlanRefusedError,
  type ReplayVendor,
  applyAckReplayForOrg,
  planAckReplayForOrg,
  replayReport,
} from "../../apps/backend/src/modules/41-billing-commercial/jobs/ack-replay-tool";
import { connectionRefusal } from "./m25-preflight-guards";
import { errorCode } from "./visit-pairing-run";

export { assertRlsEnforcedRole } from "./visit-pairing-run";

/**
 * The connection strings this run may use: a non-local host must verify the server certificate and name (`sslmode=verify-full`, the same
 * rule as the M25 preflight). Returns a fixed message naming the variable, never the URL (it can hold a password), or null when fine.
 */
export function connectionProblem(env: NodeJS.ProcessEnv): string | null {
  for (const name of ["DATABASE_URL", "DATABASE_ADMIN_URL"] as const) {
    const url = env[name];
    if (url && connectionRefusal(url, env) !== null) {
      return `${name} is not a valid URL, or names a non-local host without sslmode=verify-full`;
    }
  }
  return null;
}

/** A conservative default: a first apply is expected to be small and reviewable. */
export const DEFAULT_MAX_ROWS = 25;
/** The largest cap an operator may ask for; a plan above it is a decision for engineering, not a flag. */
export const MAX_ROWS_CEILING = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Labels, not sentences: the operator's handle, and a ticket id such as INC-1234 (the catalog enforces the same two shapes). */
const OPERATOR = /^[a-z0-9][a-z0-9._-]{0,39}$/i;
const REASON = /^[A-Za-z][A-Za-z0-9]{1,9}-[0-9]{1,8}$/;
const FLAGS_WITH_VALUE = new Set(["--max-rows", "--org", "--operator", "--reason", "--vendor"]);

export interface RunArgs {
  readonly apply: boolean;
  readonly maxRows: number;
  /** Tenants to run for; null means every tenant the caller can list. */
  readonly orgIds: readonly string[] | null;
  readonly vendor: ReplayVendor;
  readonly operator: string;
  readonly reason: string;
}

export type ParseResult =
  | { readonly ok: true; readonly args: RunArgs }
  | { readonly ok: false; readonly message: string };

const fail = (message: string): ParseResult => ({ ok: false, message });

export function parseRunArgs(argv: readonly string[]): ParseResult {
  let apply = false;
  let maxRows = DEFAULT_MAX_ROWS;
  let operator = "";
  let reason = "";
  let vendor = "";
  const orgIds: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string;
    if (flag === "--apply") {
      apply = true;
      continue;
    }
    if (!FLAGS_WITH_VALUE.has(flag)) return fail(`unknown argument '${flag}'`);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) return fail(`${flag} needs a value`);
    if (flag === "--max-rows") {
      if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > MAX_ROWS_CEILING) {
        return fail(`--max-rows must be an integer from 1 to ${MAX_ROWS_CEILING}`);
      }
      maxRows = Number(value);
    } else if (flag === "--org") {
      if (!UUID.test(value)) return fail("--org must be an organization uuid");
      orgIds.push(value.toLowerCase());
    } else if (flag === "--vendor") {
      if (!(REPLAY_TOOL_VENDORS as readonly string[]).includes(value)) {
        return fail(`--vendor must be one of: ${REPLAY_TOOL_VENDORS.join(", ")}`);
      }
      vendor = value;
    } else if (flag === "--operator") {
      if (!OPERATOR.test(value)) {
        return fail("--operator must be a short label: letters, digits, . _ -");
      }
      operator = value;
    } else {
      if (!REASON.test(value)) {
        return fail("--reason must be a ticket id such as INC-1234 (letters, a dash, digits)");
      }
      reason = value;
    }
  }
  if (vendor === "") {
    return fail("--vendor <key> is required: the clearinghouse stream whose held rows to replay");
  }
  if (apply && (operator === "" || reason === "")) {
    return fail(
      "--apply requires --operator <label> and --reason <code> (both recorded on every event)",
    );
  }
  return {
    ok: true,
    args: {
      apply,
      maxRows,
      orgIds: orgIds.length > 0 ? [...new Set(orgIds)] : null,
      vendor: vendor as ReplayVendor,
      operator,
      reason,
    },
  };
}

export interface RunSummary {
  readonly mode: "dry-run" | "apply";
  readonly runId: string;
  readonly vendor: ReplayVendor;
  readonly maxRows: number;
  readonly plannedReplays: number;
  readonly blockedRows: number;
  /** True when any tenant's plan was partial (more held rows than one plan scans). */
  readonly truncated: boolean;
  /** True when `--apply` would be refused whole under this cap or because of a partial plan (reported by a dry run, enforced by apply). */
  readonly exceedsCap: boolean;
  readonly refused: boolean;
  readonly organizations: readonly OrgReplayReport[];
  readonly applied: readonly OrgReplayApplyResult[];
  readonly error?: string;
}

export interface RunResult {
  /** 0 ok, 1 a tenant failed (earlier tenants stay committed; re-run is safe), 3 plan refused (over the cap, or partial). */
  readonly exitCode: 0 | 1 | 3;
  readonly summary: RunSummary;
}

export async function runAckReplay(
  deps: AckReplayDeps,
  orgIds: readonly string[],
  args: RunArgs,
  runId: string,
): Promise<RunResult> {
  const mode = args.apply ? "apply" : "dry-run";
  const base = { mode, runId, vendor: args.vendor, maxRows: args.maxRows } as const;
  const plans: OrgReplayPlan[] = [];
  try {
    for (const orgId of orgIds) plans.push(await planAckReplayForOrg(deps, orgId, args.vendor));
  } catch (error) {
    return {
      exitCode: 1,
      summary: {
        ...base,
        plannedReplays: 0,
        blockedRows: 0,
        truncated: false,
        exceedsCap: false,
        refused: false,
        organizations: plans.map(replayReport),
        applied: [],
        error: errorCode(error, `tenant ${plans.length + 1} of ${orgIds.length}`),
      },
    };
  }
  const plannedReplays = plans.reduce((n, p) => n + p.replay.length, 0);
  const truncated = plans.some((p) => p.truncated);
  const report = {
    ...base,
    plannedReplays,
    blockedRows: plans.reduce(
      (n, p) => n + p.blocked.length + p.excluded.aged + p.excluded.foreignStream,
      0,
    ),
    truncated,
    exceedsCap: truncated || plannedReplays > args.maxRows,
    organizations: plans.map(replayReport),
  } as const;
  if (!args.apply) return { exitCode: 0, summary: { ...report, refused: false, applied: [] } };
  if (report.exceedsCap) return { exitCode: 3, summary: { ...report, refused: true, applied: [] } };

  const applied: OrgReplayApplyResult[] = [];
  let remaining = args.maxRows;
  for (const plan of plans) {
    if (plan.replay.length === 0) continue;
    try {
      const result = await applyAckReplayForOrg(deps, plan, {
        maxRows: remaining,
        runId,
        operator: args.operator,
        reason: args.reason,
      });
      applied.push(result);
      remaining -= result.replayed.length;
    } catch (error) {
      if (error instanceof ReplayPlanRefusedError) {
        return { exitCode: 3, summary: { ...report, refused: true, applied } };
      }
      const message = errorCode(error, `organization ${plan.organizationId}`);
      return { exitCode: 1, summary: { ...report, refused: false, applied, error: message } };
    }
  }
  return { exitCode: 0, summary: { ...report, refused: false, applied } };
}
