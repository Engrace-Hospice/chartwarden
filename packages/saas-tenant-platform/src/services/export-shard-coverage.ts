// @chartwarden/saas-tenant-platform · services — the chart-data coverage guard for the export and DSAR
// workers. A job that finishes over shards holding no chart data hands the requester an empty bundle
// that looks complete, so both workers refuse before they change any job state.
import type { TenantExportShard } from "../seams";

/** Why a job was refused. Carried on the ledger row, the operator alert and the thrown error. */
export const EXPORT_BLOCKED_NO_CHART_DATA_SHARD = "no_chart_data_shard_registered" as const;
export type ExportBlockedReasonCode = typeof EXPORT_BLOCKED_NO_CHART_DATA_SHARD;

/** The `event_kind` of the ledger row a refused job leaves on its own job-event table. */
export const EXPORT_BLOCKED_EVENT_KIND = "export_blocked" as const;

/** What the worker hands its `recordExportBlocked` port (ids and module keys only, no record content). */
export interface ExportBlockedReport {
  readonly orgId: string;
  readonly jobId: string;
  readonly reasonCode: ExportBlockedReasonCode;
  readonly registeredModuleKeys: readonly string[];
}

/** Thrown by the workers after the refusal is recorded. The job row stays in its current open status. */
export class ExportShardCoverageError extends Error {
  readonly code = "EXPORT_SHARD_COVERAGE_MISSING" as const;
  constructor(
    readonly reasonCode: ExportBlockedReasonCode,
    readonly registeredModuleKeys: readonly string[],
    options?: { readonly cause?: unknown },
  ) {
    super(`export refused: ${reasonCode}`, options);
    this.name = "ExportShardCoverageError";
  }
}

/** True when at least one registered shard declares real chart-data coverage. */
export function hasChartDataShard(shards: readonly TenantExportShard[]): boolean {
  return shards.some((shard) => shard.coversChartData === true);
}

/**
 * Refuse the run when no registered shard covers chart data: record the refusal through the worker's
 * port, then throw {@link ExportShardCoverageError}. The refusal is the same whether or not it could be
 * recorded; a recording failure rides along as the error's `cause` (no job state has changed either way).
 */
export async function requireChartDataShard(
  shards: readonly TenantExportShard[],
  report: Pick<ExportBlockedReport, "orgId" | "jobId">,
  record: (report: ExportBlockedReport) => Promise<void>,
): Promise<void> {
  if (hasChartDataShard(shards)) return;
  const registeredModuleKeys = shards.map((shard) => shard.moduleKey);
  let recordFailure: unknown;
  try {
    await record({
      ...report,
      reasonCode: EXPORT_BLOCKED_NO_CHART_DATA_SHARD,
      registeredModuleKeys,
    });
  } catch (error) {
    recordFailure = error;
  }
  throw new ExportShardCoverageError(EXPORT_BLOCKED_NO_CHART_DATA_SHARD, registeredModuleKeys, {
    cause: recordFailure,
  });
}
