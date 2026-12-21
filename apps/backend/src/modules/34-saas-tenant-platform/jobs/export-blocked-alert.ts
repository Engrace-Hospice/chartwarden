// apps/backend/src/modules/34-saas-tenant-platform/jobs/export-blocked-alert.ts
//
// The operator alert for an export or DSAR job the worker refused because no registered shard covers
// chart data. The ledger row is the record; this is the push that makes a stalled patient request or
// tenant export visible to the people who can fix the wiring.
//
// The payload is ids, a reason code and module keys: no patient id, no record content. Delivery is
// best-effort and its failure is logged, never propagated: the refusal has already been recorded, and
// an unreachable alert engine must not replace it with a different error.
import type { AlertEmitter } from "@chartwarden/messaging";
import type { ExportBlockedReport } from "@chartwarden/saas-tenant-platform";
import { getSeam } from "../../../bootstrap/index";

/** The alert `eventType` the seeded `export.blocked_no_chart_shard` rule matches on (alert-rules.ts). */
export const M34_EXPORT_BLOCKED_ALERT_EVENT = "m34.export.blocked_no_chart_shard";

export type ExportJobKind = "dsar_export" | "tenant_export";

export async function emitExportBlockedAlert(
  jobKind: ExportJobKind,
  report: ExportBlockedReport,
  resolveEmitter: () => AlertEmitter = () => getSeam("AlertEmitter") as AlertEmitter,
): Promise<void> {
  try {
    const delivery = await resolveEmitter().emit(report.orgId, {
      eventType: M34_EXPORT_BLOCKED_ALERT_EVENT,
      payload: {
        jobKind,
        jobId: report.jobId,
        orgId: report.orgId,
        reasonCode: report.reasonCode,
        registeredModuleKeys: report.registeredModuleKeys,
      },
      severity: "critical",
      // One page per job: a retry of the same blocked job is absorbed by the emitter's dedupe.
      correlationId: `export-blocked:${jobKind}:${report.jobId}`,
    });
    // An alert that resolved no recipient reached nobody: say so where an operator reads logs.
    if (delivery?.resolvedRecipientCount === 0) {
      console.warn(
        `${M34_EXPORT_BLOCKED_ALERT_EVENT} alert for ${jobKind} job ${report.jobId} (org ${report.orgId}) resolved no recipient: nobody was paged for this refusal.`,
      );
    }
  } catch (error) {
    // console.warn is the sink this app already uses outside a request scope (see saas-jobs.ts).
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(
      `${M34_EXPORT_BLOCKED_ALERT_EVENT} alert emit failed for ${jobKind} job ${report.jobId} (org ${report.orgId}): ${reason}. Check the job's event ledger for the refusal row.`,
    );
  }
}

/**
 * Record one refusal in both places it belongs: the job's ledger row (`writeLedger`) and the operator alert.
 * Each is attempted whatever the other does, so a ledger that cannot be written still pages the operator; a
 * ledger failure is rethrown afterwards (the alert emitter never throws).
 */
export async function recordExportRefusal(
  jobKind: ExportJobKind,
  report: ExportBlockedReport,
  writeLedger: () => Promise<unknown>,
  resolveEmitter?: () => AlertEmitter,
): Promise<void> {
  let ledgerFailure: { readonly error: unknown } | null = null;
  try {
    await writeLedger();
  } catch (error) {
    ledgerFailure = { error };
  }
  await emitExportBlockedAlert(jobKind, report, resolveEmitter);
  if (ledgerFailure) throw ledgerFailure.error;
}
