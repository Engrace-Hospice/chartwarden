// apps/backend/src/m23-clearinghouse-audit.ts — the live `ClearinghouseAuditPort` (the m41-override-audit.ts pattern): binds the
// tenant clearinghouse route service's field-level audit row over the sanctioned `@chartwarden/audit` helper.
//
// WHAT IT RECORDS: the acting user and membership, the config row id, the NAMES of the changed fields and a few codes, with the
// request's correlation id, request id, source IP and user agent. The row-level trigger also writes sanitized before/after config
// snapshots, including the opaque BAA document reference and term dates; it scrubs the sealed credential and credential fingerprint.
// The operator-only history projection below returns only a prior expiry date and whether the current record uses the same document.
import { audit, createDbAuditQuery } from "@chartwarden/audit";
import { medicareReceiptDay } from "@chartwarden/billing";
import type { DbClient } from "@chartwarden/db";
import type { ClearinghouseAuditPort } from "./modules/23-billing-medicare/tenant-clearinghouse/audit-port";
import { documentKeyOf } from "./modules/23-billing-medicare/tenant-clearinghouse/baa";

export function buildClearinghouseAuditPort(db?: DbClient): ClearinghouseAuditPort {
  const auditQuery = db ? createDbAuditQuery(db) : null;
  return {
    async record(tx, entry) {
      await audit(
        tx as unknown as Parameters<typeof audit>[0],
        {
          organizationId: entry.organizationId,
          userId: entry.actorUserId,
          actorKind: "user",
          correlationId: entry.request?.correlationId ?? entry.request?.requestId ?? "",
          ...(entry.request?.requestId ? { requestId: entry.request.requestId } : {}),
          ...(entry.request?.sourceIp ? { sourceIp: entry.request.sourceIp } : {}),
          ...(entry.request?.userAgent ? { userAgent: entry.request.userAgent } : {}),
        },
        {
          eventType: entry.eventType,
          resourceKind: "tenant_clearinghouse_config",
          resourceId: entry.resourceId,
          outcome: entry.outcome ?? "success",
          severity: "warn",
          retentionClass: "compliance",
          context: {
            actorMembershipId: entry.actorMembershipId,
            changedFields: [...entry.changedFields],
            ...(entry.detail ?? {}),
          },
        },
      );
    },
    ...(auditQuery
      ? {
          async findPreviousLapsedBaa({ organizationId, resourceId, documentRef }) {
            const documentKey = documentKeyOf(documentRef);
            if (documentKey.length === 0) return null;
            let cursor: string | undefined;
            // One config row has low write volume. Page through a bounded 2,000 most recent audit events; a found result is exact,
            // while old/truncated history simply leaves the operator with the existing dated record and manual audit trail.
            for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
              const page = await auditQuery.searchEvents(organizationId, {
                resourceKind: "tenant_clearinghouse_config",
                resourceId,
                eventType: "tenant_clearinghouse_config.update",
                limit: 200,
                ...(cursor ? { cursor } : {}),
              });
              for (const event of page.items) {
                const before = event.before;
                const after = event.after;
                if (!before || !after) continue;
                const oldRecordAt = before.baa_recorded_at;
                const newRecordAt = after.baa_recorded_at;
                const oldDocumentRef = before.baa_document_ref;
                const newDocumentRef = after.baa_document_ref;
                const oldExpiry = before.baa_expires_on;
                if (
                  typeof oldRecordAt !== "string" ||
                  typeof newRecordAt !== "string" ||
                  oldRecordAt === newRecordAt ||
                  typeof oldDocumentRef !== "string" ||
                  typeof newDocumentRef !== "string" ||
                  documentKeyOf(oldDocumentRef) !== documentKey ||
                  documentKeyOf(newDocumentRef) !== documentKey ||
                  typeof oldExpiry !== "string" ||
                  !/^\d{4}-\d{2}-\d{2}$/u.test(oldExpiry) ||
                  oldExpiry >= medicareReceiptDay(new Date(event.createdAt))
                ) {
                  continue;
                }
                return { expiresOn: oldExpiry, reRecordedAt: event.createdAt };
              }
              if (!page.nextCursor) return null;
              cursor = page.nextCursor;
            }
            return null;
          },
        }
      : {}),
  };
}
