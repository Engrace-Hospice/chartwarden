// apps/backend/src/modules/04-audit/mailing-file-destruction-workflow.ts - the transaction-scoped M4 destruction-certificate seam the M16 mailing-file
// purge calls (CW-BR-10 follow-up, #1226; ARCHITECTURE §24.2). Precedent: messaging-hold-workflow.ts (the M36 `message.*` certificates).
//
// M4 owns `destruction_certificate`; the purge worker is handed these functions at the composition root and never touches the table. The workflow:
//   1. the purge opens a PENDING certificate of class `bereavement_mailing_file` (`open`): the pre-destruction report's count, date range and method
//      (the named documents are M16's own `bereavement_mailing_file_purge_request` row, filed in the same transaction);
//   2. a compliance officer approves or holds it through M4's own routes (`POST /destruction-certificates/:id/approve|hold`: permission, step-up, a
//      live legal-hold pre-check). The purge approves nothing;
//   3. the purge destroys only the named documents under an APPROVED, FRESH certificate (`isLive` is re-read before every destroy), then closes it
//      (`close`): approved -> executed | partial_refused, once, and files `data.destruction_certified` (the signed certificate as an audit
//      artifact, ARCHITECTURE §24.2 step 6, `compliance` retention class) in the same transaction.
// No other consumer acts on a certificate of this class: M4's own `execute_destruction` sweep and the integrity job act on `audit_event.*` classes only, and
// M34's tenant-shred preflight (`shred-preflight.ts`) refuses any certificate whose method is not `crypto_erasure` (this class uses `secure_delete`). (M34's
// key-ring definer function itself checks only status and organization, existing behaviour that is not class-pinned.) The spend columns
// (`destroyed_count` / `reserved_count`, migration 1159) are not used: the named set is fixed and the destroy is resumable from the files' own state, so
// nothing can be spent twice and nothing beyond the request can be destroyed.
// THE APPROVAL IS LOCKED AGAINST THE DESTROY: `isLive` reads the certificate row FOR SHARE on the caller's connection, which also holds the per-org hold lock
// across the file's destroy, so M4's hold route (a row UPDATE) waits until that file is done instead of racing it. The next file's read then sees `held`.
import { type AuditContext, audit } from "@chartwarden/audit";
import { type DbClient, schema } from "@chartwarden/db";
import { BEREAVEMENT_MAILING_FILE_DESTRUCTION_CLASS } from "@chartwarden/types";
import { and, eq, gte, inArray } from "drizzle-orm";

const CERT = schema.destructionCertificates;
const CLASS = BEREAVEMENT_MAILING_FILE_DESTRUCTION_CLASS;

export interface OpenMailingFileRequestInput {
  readonly organizationId: string;
  /** The number of documents the request names (what the approver approves). */
  readonly recordCount: number;
  /** The creation range of the named files. */
  readonly rangeStart: Date;
  readonly rangeEnd: Date;
}

/** Open a PENDING certificate of the mailing-file class. The caller (M16) makes it idempotent: it opens one only when no live request exists. */
export async function openMailingFileRequest(
  tx: DbClient,
  input: OpenMailingFileRequestInput,
): Promise<{ readonly id: string }> {
  const [row] = await tx
    .insert(CERT)
    .values({
      organizationId: input.organizationId,
      dataClass: CLASS,
      recordCount: input.recordCount,
      dateRangeStart: input.rangeStart,
      dateRangeEnd: input.rangeEnd,
      method: "secure_delete",
    })
    .returning({ id: CERT.id });
  if (!row) throw new Error("destruction_certificate insert returned no row");
  return { id: row.id };
}

/** A mailing-file certificate as the purge reads it: its state and when it was opened (the freshness clock). */
export interface MailingFileCertificateState {
  readonly status: string;
  readonly createdAt: Date;
}

/** Status and age of the given certificates (id -> state), only those of this organization AND of the mailing-file class. */
export async function mailingFileCertificateStates(
  tx: DbClient,
  organizationId: string,
  certificateIds: readonly string[],
): Promise<ReadonlyMap<string, MailingFileCertificateState>> {
  if (certificateIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: CERT.id, status: CERT.status, createdAt: CERT.createdAt })
    .from(CERT)
    .where(
      and(
        eq(CERT.organizationId, organizationId),
        eq(CERT.dataClass, CLASS),
        inArray(CERT.id, [...certificateIds]),
      ),
    );
  return new Map(rows.map((r) => [r.id, { status: r.status, createdAt: r.createdAt }]));
}

/**
 * Is the certificate still approved and fresh (opened at or after `notBefore`)? Re-read before every destroy, with the row locked FOR SHARE until the caller's
 * transaction ends (the caller keeps that transaction open across the destroy), so a concurrent `POST .../hold` waits for the file instead of racing it.
 */
export async function mailingFileCertificateIsLive(
  tx: DbClient,
  input: {
    readonly organizationId: string;
    readonly certificateId: string;
    readonly notBefore: Date;
  },
): Promise<boolean> {
  const rows = await tx
    .select({ id: CERT.id })
    .from(CERT)
    .where(
      and(
        eq(CERT.organizationId, input.organizationId),
        eq(CERT.id, input.certificateId),
        eq(CERT.dataClass, CLASS),
        eq(CERT.status, "approved"),
        gte(CERT.createdAt, input.notBefore),
      ),
    )
    .for("share")
    .limit(1);
  return rows.length > 0;
}

export interface CloseMailingFileCertificateInput {
  readonly organizationId: string;
  readonly certificateId: string;
  readonly executedAt: Date;
  /** `executed`: every named file is gone. `partial_refused`: some were left alone at the last moment (a hold arrived, no longer due), possibly all. */
  readonly status: "executed" | "partial_refused";
  /** Named files destroyed (this run and any earlier one). */
  readonly destroyed: number;
  /** Named files left alone at the last moment (a hold arrived, no longer due). */
  readonly refused: number;
}

/**
 * Close an approved certificate once: approved -> `status` (the WHERE names the source state, so a second call changes nothing and reports false). When
 * anything was destroyed it files `data.destruction_certified` in the same transaction, so no destroyed file is left without the certified event: when the
 * certificate is NOT approved any more (an officer held it after some files were already gone) the transition does not apply, but the event is still filed,
 * with `status: not_closed` and the certificate's current status, because the files are gone either way. A certificate another call already closed
 * (executed or partial_refused) files nothing again. The context is ids and counts only. Runs in the caller's tenant transaction.
 */
export async function closeMailingFileCertificate(
  tx: DbClient,
  auditContext: AuditContext,
  input: CloseMailingFileCertificateInput,
): Promise<boolean> {
  const closed = await tx
    .update(CERT)
    .set({
      status: input.status,
      executedAt: input.executedAt,
      refusalReason: input.refused > 0 ? "named_files_held_or_no_longer_due" : null,
    })
    .where(
      and(
        eq(CERT.organizationId, input.organizationId),
        eq(CERT.id, input.certificateId),
        eq(CERT.dataClass, CLASS),
        eq(CERT.status, "approved"),
      ),
    )
    .returning({ id: CERT.id });
  const transitioned = closed.length > 0;
  if (input.destroyed <= 0) return transitioned;
  let currentStatus: string = input.status;
  if (!transitioned) {
    const [row] = await tx
      .select({ status: CERT.status })
      .from(CERT)
      .where(
        and(
          eq(CERT.organizationId, input.organizationId),
          eq(CERT.id, input.certificateId),
          eq(CERT.dataClass, CLASS),
        ),
      )
      .limit(1);
    // not ours (or already closed and certified by an earlier call): nothing to file
    if (row === undefined || row.status === "executed" || row.status === "partial_refused") {
      return false;
    }
    currentStatus = row.status;
  }
  await audit(tx, auditContext, {
    eventType: "data.destruction_certified",
    resourceKind: "destruction_certificate",
    resourceId: input.certificateId,
    outcome: "success",
    severity: "warn",
    retentionClass: "compliance",
    context: {
      certificateId: input.certificateId,
      dataClass: CLASS,
      organizationId: input.organizationId,
      rowsErased: input.destroyed,
      refusedCount: input.refused,
      status: transitioned ? input.status : "not_closed",
      ...(transitioned ? {} : { certificateStatus: currentStatus }),
    },
  });
  return transitioned;
}

/** The seam M16's purge declares structurally (`MailingFileCertificatePort`), bound at the composition root. */
export function createBereavementMailingFileCertificatePort() {
  return {
    open: openMailingFileRequest,
    states: mailingFileCertificateStates,
    isLive: mailingFileCertificateIsLive,
    close: closeMailingFileCertificate,
  };
}
