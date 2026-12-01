// apps/backend/src/modules/16-bereavement/jobs/mailing-file-purge-requests.ts — CW-BR-10 follow-up (#1226): the ARCHITECTURE §24.2 destruction REQUEST of the
// mailing-file purge. M4 owns the approval and the certificate (a `destruction_certificate` of class `bereavement_mailing_file`, reached only through the
// `MailingFileCertificatePort` the composition root binds); M16 owns the pre-destruction report beside it (`bereavement_mailing_file_purge_request`: the exact
// documents the request names, the count per rule, the periods in force). A request is filed in ONE transaction with its pending certificate, and the purge
// destroys only the documents an APPROVED, FRESH request names.
//
// A request's phase, from its certificate:
//   pending   waiting for a compliance officer. Not an error: the next tick looks again. Its files are not requested a second time.
//   approved  fresh and approved: the purge may destroy the named files (each one re-checked, see `purgeOneFile`).
//   held      an officer held (rejected) it. Recorded on the certificate and its audit event; the files stay, and are not asked for again until it expires.
//   closed    executed or partial_refused: the purge closed it. Nothing left to do.
//   expired   older than the validity (35 days), or its certificate is not there: never acted on, its files may be requested again.
import { type DbClient, schema } from "@chartwarden/db";
import { BEREAVEMENT_MAILING_FILE_REQUEST_VALIDITY_DAYS } from "@chartwarden/types";
import { desc, eq } from "drizzle-orm";
import type { MailingFileRetention, PlannedPurge } from "../mailings/file-purge-plan";

const REQ = schema.bereavementMailingFilePurgeRequest;
const DAY_MS = 86_400_000;

/** Recent requests read per org per pass (older ones are long expired). */
export const PURGE_REQUEST_LOOKBACK = 50;
/** Approved requests executed per org per pass; the rest resume next tick. */
export const PURGE_REQUESTS_EXECUTED_PER_RUN = 3;

/** M4's destruction-certificate seam for the purge, bound at the composition root (`createBereavementMailingFileCertificatePort`). Structural: M16 imports nothing of M4. */
export interface MailingFileCertificatePort {
  /** Open a PENDING certificate of the mailing-file class: the report's count and date range. */
  open(
    tx: DbClient,
    input: {
      readonly organizationId: string;
      readonly recordCount: number;
      readonly rangeStart: Date;
      readonly rangeEnd: Date;
    },
  ): Promise<{ readonly id: string }>;
  /** Status and age of this organization's certificates of the class (an id of another class or tenant is absent). */
  states(
    tx: DbClient,
    organizationId: string,
    certificateIds: readonly string[],
  ): Promise<ReadonlyMap<string, { readonly status: string; readonly createdAt: Date }>>;
  /**
   * Still approved and opened at or after `notBefore`? Re-read before every destroy, on the CALLER'S transaction: the row is locked FOR SHARE until that
   * transaction ends, so an officer's hold (a row UPDATE) waits for the file's destroy instead of racing it.
   */
  isLive(
    tx: DbClient,
    input: {
      readonly organizationId: string;
      readonly certificateId: string;
      readonly notBefore: Date;
    },
  ): Promise<boolean>;
  /** approved -> executed | partial_refused, once (false when it was not approved any more); files `data.destruction_certified` when anything was destroyed. */
  close(
    tx: DbClient,
    auditContext: {
      readonly organizationId: string;
      readonly userId: null;
      readonly actorKind: "system";
      readonly correlationId: string;
    },
    input: {
      readonly organizationId: string;
      readonly certificateId: string;
      readonly executedAt: Date;
      readonly status: "executed" | "partial_refused";
      readonly destroyed: number;
      readonly refused: number;
    },
  ): Promise<boolean>;
}

export type PurgeRequestPhase = "pending" | "approved" | "held" | "closed" | "expired";

export interface PurgeRequest {
  readonly certificateId: string;
  /** The documents the request names (ids only). */
  readonly documentIds: readonly string[];
  readonly phase: PurgeRequestPhase;
  /** The certificate's own status (null when M4 reports none). An `expired` request whose certificate is still `approved` may hold files destroyed in time. */
  readonly certificateStatus: string | null;
}

/** The oldest certificate opening an approval may still act on. */
export const requestNotBefore = (now: Date): Date =>
  new Date(now.getTime() - BEREAVEMENT_MAILING_FILE_REQUEST_VALIDITY_DAYS * DAY_MS);

/** Pure: the phase of a request from its certificate's state (absent = expired: never acted on). */
export function classifyRequest(
  state: { readonly status: string; readonly createdAt: Date } | undefined,
  notBefore: Date,
): PurgeRequestPhase {
  if (state === undefined) return "expired";
  if (state.status === "executed" || state.status === "partial_refused") return "closed";
  if (state.createdAt.getTime() < notBefore.getTime()) return "expired";
  if (state.status === "pending") return "pending";
  if (state.status === "approved") return "approved";
  if (state.status === "held") return "held";
  return "expired";
}

/** The org's recent requests, newest first, each with its phase. */
export async function loadPurgeRequests(
  tx: DbClient,
  certificates: MailingFileCertificatePort,
  organizationId: string,
  now: Date,
): Promise<readonly PurgeRequest[]> {
  const rows = await tx
    .select({ certificateId: REQ.certificateId, documentIds: REQ.documentIds })
    .from(REQ)
    .where(eq(REQ.organizationId, organizationId))
    .orderBy(desc(REQ.requestedAt), desc(REQ.id))
    .limit(PURGE_REQUEST_LOOKBACK);
  const states = await certificates.states(
    tx,
    organizationId,
    rows.map((r) => r.certificateId),
  );
  const notBefore = requestNotBefore(now);
  return rows.map((r) => ({
    certificateId: r.certificateId,
    documentIds: r.documentIds,
    phase: classifyRequest(states.get(r.certificateId), notBefore),
    certificateStatus: states.get(r.certificateId)?.status ?? null,
  }));
}

/** Documents a request that is still in flight (pending, approved or held) already names: they are not requested again. */
export function documentsInFlight(requests: readonly PurgeRequest[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const request of requests) {
    if (request.phase === "closed" || request.phase === "expired") continue;
    for (const id of request.documentIds) ids.add(id);
  }
  return ids;
}

/**
 * File one request for `files` in the caller's tenant transaction: the pending certificate (M4) and the pre-destruction report beside it. Ids, counts
 * and periods only: never a name, an address or an object key. `files` is non-empty.
 */
export async function fileMailingFilePurgeRequest(
  tx: DbClient,
  certificates: MailingFileCertificatePort,
  input: {
    readonly organizationId: string;
    readonly files: readonly PlannedPurge[];
    /** Creation time of each named file (the report's date range). */
    readonly createdAtByDocument: ReadonlyMap<string, Date>;
    readonly retention: MailingFileRetention;
  },
): Promise<{ readonly certificateId: string; readonly basisCounts: Record<string, number> }> {
  const times = input.files
    .map((f) => input.createdAtByDocument.get(f.documentId)?.getTime())
    .filter((t): t is number => t !== undefined);
  if (input.files.length === 0 || times.length !== input.files.length) {
    throw new Error("m16-mailing-file-purge: a request needs at least one named, listed file");
  }
  const basisCounts: Record<string, number> = {};
  for (const f of input.files) basisCounts[f.basis] = (basisCounts[f.basis] ?? 0) + 1;
  const certificate = await certificates.open(tx, {
    organizationId: input.organizationId,
    recordCount: input.files.length,
    rangeStart: new Date(Math.min(...times)),
    rangeEnd: new Date(Math.max(...times)),
  });
  await tx.insert(REQ).values({
    organizationId: input.organizationId,
    certificateId: certificate.id,
    documentIds: input.files.map((f) => f.documentId),
    plannedCount: input.files.length,
    basisCounts,
    retentionRule: { ...input.retention },
  });
  return { certificateId: certificate.id, basisCounts };
}
