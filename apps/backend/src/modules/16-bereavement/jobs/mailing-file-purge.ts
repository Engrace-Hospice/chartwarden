// apps/backend/src/modules/16-bereavement/jobs/mailing-file-purge.ts — CW-BR-10: the retention purge of the rendered bereavement mailing batch files.
//
// WHAT IT PURGES. The M22 document of aggregate type `bereavement_mailing_batch` (a name-and-address list for every recipient of one batch): the object in the
// tenant bucket, every version of it, and the document's own state (`destroyed_tombstone`, no active version, cipher shredded; the `document` and
// `document_version` rows stay: ids, hash, size and the opaque key, no PHI). WHICH files are due is the pure rule in `../mailings/file-purge-plan.ts`
// (mailed + 13 months, cancelled + 30 days, a `ready` batch abandoned for 13 months, an unreferenced file after 7 days), and a hold always wins.
//
// THE SPLIT. M16 owns the rule, the runs and the per-run work; M22 owns the document, its versions and the object store, so the destroy goes through M22's
// published `OrgDocumentAccessProvider` seam (`listOrgDocumentsForPurge`, `destroyOrgDocument`), never M22's tables. M16 reads M4's legal-hold scope
// through the `legalHolds` port the composition root binds (`activeLegalHoldScopeForOrg`); unbound, the job REFUSES to run (a purge that cannot see a hold
// must not purge).
//
// WORKERS ARE NOT REQUESTS. Every tenant read opens `withOrgContext` with the org named explicitly, and each seam call runs inside
// `runWithRequestContext` for the same org (the seam reads the ambient context); one tenant's failure never starves the rest of the fan-out.
//
// THE GATE (ARCHITECTURE §24.2, CW-BR-10 follow-up #1226). Retention-expired PHI is destroyed only under an approved M4 destruction certificate, so an executing
// pass never destroys a file on its own say-so: it FILES A REQUEST (a pending M4 certificate of class `bereavement_mailing_file` plus M16's pre-destruction report
// of the exact files it names, `./mailing-file-purge-requests.ts`), waits for a compliance officer to approve it through M4's own routes, and destroys ONLY the
// files an approved, fresh request names (each still due, still unheld and the certificate still approved, re-read right before its destroy). A pending request
// is not an error (the next tick looks again); a request the officer held (rejected) is recorded on its certificate and the files stay; when the named files are
// done the certificate is closed (executed, or partial_refused when a hold or a changed state kept some) and `data.destruction_certified` is filed with it.
//
// BOUNDED, DRY-RUN CAPABLE, IDEMPOTENT, RESUMABLE.
//   · DRY RUN is the default: the plan is computed and logged (ids and counts only) and nothing is touched, requested or approved. EXECUTION IS DISABLED IN CODE
//     (`MAILING_FILE_PURGE_EXECUTE_SUPPORTED = false`, jobs/index.ts): the `execute` env switch alone destroys (and requests) nothing until the owner has decided
//     the retention class and that constant is flipped; both must be true, and then a certificate must still be approved. Tests enable the path through
//     `executionSupported`.
//   · A per-org CAP: a NEW request that would name more files than the cap is REFUSED WHOLE (nothing is requested, nothing destroyed for it) and the pass throws, so
//     the queue's retries run out and the platform's DLQ promotion alert (CW-MON-01 path, `attachDlqAlertsToAll`) fires. So does a list too long to evaluate.
//   · Each file is independent, destroyed objects-before-rows, and picked from STATE (a destroyed document is no longer listed), so a re-run after any
//     interruption continues where it stopped and a second run over a finished org is a no-op.
//   · The M4 hold scope is read again right before each destroy, under M4's per-org hold advisory lock held SHARED (the M36 protocol; see `purgeOneFile`),
//     so a hold applied in that instant either is seen or waits. A hold that still gets in after the objects went (an M22-level one) makes the file an ALARM
//     (`held_after_destroy`, counted as failed), never a quiet refusal.
// THE RECORD. Destroying flips the document row, and the audit triggers on `document` and `document_version` write one `audit_event` row each (ids, status
// and timestamps; the title, the object key and the cipher are denylisted). The log lines below carry ids and counts and never a name, an address or a key.
import { type DbClient, schema } from "@chartwarden/db";
import { runWithRequestContext, withOrgContext } from "@chartwarden/tenancy";
import type {
  DocumentAggregateType,
  DocumentId,
  IsoInstant,
  OrgDocumentAccessProvider,
  OrgId,
} from "@chartwarden/types";
import { messagingHoldLockName } from "@chartwarden/types";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getSeam } from "../../../bootstrap/index";
import {
  DEFAULT_MAILING_FILE_RETENTION,
  type MailingFilePurgeBasis,
  type MailingFileRetention,
  type PlanRun,
  type PlannedPurge,
  clampRetention,
  planMailingFilePurge,
} from "../mailings/file-purge-plan";
import {
  M16_MAILING_FILE_PURGE_DEFAULT_MAX_PER_RUN,
  M16_MAILING_FILE_PURGE_LIST_LIMIT,
  MAILING_FILE_PURGE_EXECUTE_SUPPORTED,
} from "./index";
import {
  type MailingFileCertificatePort,
  PURGE_REQUESTS_EXECUTED_PER_RUN,
  type PurgeRequest,
  documentsInFlight,
  fileMailingFilePurgeRequest,
  loadPurgeRequests,
  requestNotBefore,
} from "./mailing-file-purge-requests";

const RUN = schema.bereavementMailingRun;
const ITEM = schema.bereavementMailingItem;
const PLAN = schema.bereavementPlan;

const BATCH_TYPE: DocumentAggregateType = "bereavement_mailing_batch";
const DAY_MS = 86_400_000;
/** A cron-driven write names no acting membership (the mailing-workers convention). */
const SYSTEM_USER_ID = "";
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** M4's active legal-hold scope for one org (the structural slice of `activeLegalHoldScopeForOrg`; M16 does not import M4). */
export interface ActiveLegalHolds {
  /** An active hold names no patient: it covers the whole org. */
  readonly orgWide: boolean;
  /** Patients named by the patient-scoped active holds. */
  readonly patientIds: ReadonlySet<string>;
}

/** What the purge job needs (`M16WorkerDeps` satisfies it structurally). */
export interface MailingFilePurgeDeps {
  readonly db: DbClient;
  readonly activeOrgs?: {
    listActiveOrgs(): Promise<readonly { readonly organizationId: string }[]>;
  };
  /** M4's legal-hold read, bound at the composition root. Unbound => the job refuses to run. */
  readonly legalHolds?: { activeScopeForOrg(organizationId: string): Promise<ActiveLegalHolds> };
  /** M22's org-document seam; defaults to the registry's `OrgDocumentAccessProvider`. */
  readonly orgDocuments?: () => OrgDocumentAccessProvider;
  /**
   * M4's destruction-certificate seam (ARCHITECTURE §24.2), bound at the composition root. An EXECUTING pass without it refuses to run (a purge that cannot
   * file or check a certificate must not destroy); a dry run never needs it.
   */
  readonly certificates?: MailingFileCertificatePort;
  readonly mailingFilePurge?: {
    /** The operator's request to destroy (the env switch). It destroys ONLY when the code also allows it (see `executionSupported`); anything else is a DRY RUN. */
    readonly execute?: boolean;
    /**
     * Whether the code allows a destroy. Defaults to `MAILING_FILE_PURGE_EXECUTE_SUPPORTED` (false: execution is disabled in code until the owner decides the
     * retention class). Set by tests to prove the destroy path; the composition root NEVER sets it. Even when true, a file goes only under an approved certificate.
     */
    readonly executionSupported?: boolean;
    /** The most files one NEW request may name; a bigger one is refused whole. */
    readonly maxFilesPerOrgRun?: number;
    /** Lengthen the retention periods; each is clamped up to its floor. */
    readonly retention?: Partial<MailingFileRetention>;
  };
  now?: () => Date;
}

/** One org's pass, in counts. */
export interface MailingFilePurgeOutcome {
  readonly organizationId: string;
  readonly mode: "dry_run" | "execute";
  /** Files the seam listed (older than the shortest grace). */
  readonly listed: number;
  /** Files the rule made due (a dry run: would be destroyed). */
  readonly due: number;
  /** Files a hold protects. */
  readonly held: number;
  /** Files no rule makes due yet. */
  readonly retained: number;
  /** Files destroyed in this pass, all under an approved certificate. */
  readonly destroyed: number;
  /** Named files left alone at the last moment (a hold arrived, no longer due, the approval was lost, the run moved on, M22 refused). */
  readonly refused: number;
  /** Named files whose destroy threw; the next run retries them. */
  readonly failed: number;
  /** `ready` runs moved to `cancelled` because their file is abandoned. */
  readonly runsCancelled: number;
  /** Files named by a NEW request this pass filed for approval (0 when none was due or all are already in a request). */
  readonly requested: number;
  /** Files named by requests still waiting for a compliance officer (pending or held): not an error. */
  readonly awaitingApproval: number;
  /** Certificates this pass closed (executed or partial_refused). */
  readonly certificatesClosed: number;
}

/** A plan the job will not act on. The message carries counts only. */
export class MailingFilePurgeRefusedError extends Error {
  constructor(
    readonly code: "PLAN_TOO_LARGE" | "LIST_TOO_LARGE",
    message: string,
  ) {
    super(message);
    this.name = "MailingFilePurgeRefusedError";
  }
}

const log = (msg: string, meta: Record<string, unknown>): void => {
  // eslint-disable-next-line no-console -- standalone workers log via console (M9/M20 precedent). IDS AND COUNTS ONLY: never a name, an address or a key.
  console.log(msg, meta);
};

/** One org-scoped transaction, org-explicit (a worker has no request). */
function inOrg<T>(
  deps: MailingFilePurgeDeps,
  organizationId: string,
  fn: (tx: DbClient) => Promise<T>,
): Promise<T> {
  return withOrgContext(deps.db, { organizationId, userId: SYSTEM_USER_ID }, async (handle) =>
    fn(handle as DbClient),
  );
}

/** Run a seam call for one org: the seam reads the ambient request context. */
function asOrg<T>(organizationId: string, fn: () => Promise<T>): Promise<T> {
  return runWithRequestContext({ organizationId, userId: SYSTEM_USER_ID }, fn);
}

/** Of `runIds`, the runs holding a family of one of `patientIds` (a patient-scoped M4 hold). A non-uuid id fails CLOSED: it holds every run. */
async function runsOfHeldPatients(
  tx: DbClient,
  runIds: readonly string[],
  patientIds: ReadonlySet<string>,
): Promise<Set<string>> {
  const ids = [...patientIds];
  const patients = ids.filter((id) => UUID_SHAPE.test(id));
  // A held id that is not a uuid cannot be matched to anyone, so it must not be dropped (that would fail OPEN): every run then counts as holding a held patient.
  if (patients.length !== ids.length && runIds.length > 0) return new Set(runIds);
  if (runIds.length === 0 || patients.length === 0) return new Set();
  const rows = await tx
    .selectDistinct({ runId: ITEM.runId })
    .from(ITEM)
    .innerJoin(PLAN, eq(PLAN.id, ITEM.planId))
    .where(and(inArray(ITEM.runId, [...runIds]), inArray(PLAN.patientId, patients)));
  return new Set(rows.map((r) => r.runId));
}

/** The run (if any) that names each file. */
async function runsNaming(
  deps: MailingFilePurgeDeps,
  organizationId: string,
  documentIds: readonly string[],
  scope: ActiveLegalHolds,
): Promise<Map<string, PlanRun>> {
  if (documentIds.length === 0) return new Map();
  return inOrg(deps, organizationId, async (tx) => {
    const rows = await tx
      .select({
        runId: RUN.id,
        documentId: RUN.renderedDocumentId,
        status: RUN.status,
        version: RUN.version,
        mailedAt: RUN.mailedAt,
        generatedAt: RUN.generatedAt,
        updatedAt: RUN.updatedAt,
      })
      .from(RUN)
      .where(
        and(
          eq(RUN.organizationId, organizationId),
          inArray(RUN.renderedDocumentId, [...documentIds]),
        ),
      );
    const heldRuns = await runsOfHeldPatients(
      tx,
      rows.map((r) => r.runId),
      scope.patientIds,
    );
    const byDocument = new Map<string, PlanRun>();
    for (const r of rows) {
      if (r.documentId === null) continue;
      byDocument.set(r.documentId, {
        runId: r.runId,
        status: r.status,
        version: r.version,
        mailedAt: r.mailedAt,
        generatedAt: r.generatedAt,
        updatedAt: r.updatedAt,
        touchesHeldPatient: heldRuns.has(r.runId),
      });
    }
    return byDocument;
  });
}

type FileResult = "destroyed" | "refused" | "run_moved_on" | "held_after_destroy" | "approval_lost";
/** Is the request's certificate still approved and fresh? Re-read for every file, so an officer's hold after the approval stops the next destroy. */
type ApprovalGuard = (lockTx: DbClient) => Promise<boolean>;
type FileOutcome = { result: FileResult };
/** Run-cancel count shared with the caller: a cancel that was committed counts even when the destroy after it throws. */
type Tally = { runsCancelled: number };

/**
 * One due file. THE HOLD LOCK (the M36 protocol): M4 takes the per-org advisory lock EXCLUSIVE in every hold application (`POST /legal-holds`), so holding it
 * SHARED across the re-read, the run cancel and the destroy means a hold either committed before we look (and we see it) or waits until we are done. The
 * outer transaction only carries the lock; every step below opens its own.
 */
async function purgeOneFile(
  deps: MailingFilePurgeDeps,
  docs: OrgDocumentAccessProvider,
  legalHolds: NonNullable<MailingFilePurgeDeps["legalHolds"]>,
  organizationId: string,
  item: PlannedPurge,
  tally: Tally,
  approval: ApprovalGuard,
): Promise<FileOutcome> {
  return inOrg(deps, organizationId, async (lockTx) => {
    await lockTx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${messagingHoldLockName(organizationId)}, 0))`,
    );
    return purgeOneFileUnderLock(
      deps,
      docs,
      legalHolds,
      organizationId,
      item,
      tally,
      approval,
      lockTx,
    );
  });
}

/** Re-check the approval and M4 holds, cancel an abandoned `ready` run, destroy through the M22 seam. */
async function purgeOneFileUnderLock(
  deps: MailingFilePurgeDeps,
  docs: OrgDocumentAccessProvider,
  legalHolds: NonNullable<MailingFilePurgeDeps["legalHolds"]>,
  organizationId: string,
  item: PlannedPurge,
  tally: Tally,
  approval: ApprovalGuard,
  lockTx: DbClient,
): Promise<FileOutcome> {
  // First: nothing below (the run cancel included) may happen unless the approval still stands. The read is on THIS transaction, which stays open across the
  // destroy and locks the certificate row FOR SHARE, so an officer's hold waits for this file instead of racing it.
  if (!(await approval(lockTx))) return { result: "approval_lost" };
  const holds = await legalHolds.activeScopeForOrg(organizationId);
  if (holds.orgWide) return { result: "refused" };
  if (holds.patientIds.size > 0) {
    // an unreferenced file's recipients are unknown: any patient-scoped hold protects it
    const runId = item.runId;
    const heldRuns =
      runId === null
        ? null
        : await inOrg(deps, organizationId, (tx) =>
            runsOfHeldPatients(tx, [runId], holds.patientIds),
          );
    if (heldRuns === null || heldRuns.size > 0) return { result: "refused" };
  }

  if (item.cancelRunFirst && item.runId !== null && item.runVersion !== null) {
    const { runId, runVersion } = item;
    // A `ready` run must name a document, so the run goes first, in one compare-and-set on the version read at plan time.
    const cancelled = await inOrg(deps, organizationId, (tx) =>
      tx
        .update(RUN)
        .set({
          status: "cancelled",
          version: runVersion + 1,
          updatedAt: (deps.now ?? (() => new Date()))(),
        })
        .where(
          and(
            eq(RUN.id, runId),
            eq(RUN.organizationId, organizationId),
            eq(RUN.status, "ready"),
            eq(RUN.version, runVersion),
          ),
        )
        .returning({ id: RUN.id }),
    );
    if (cancelled.length === 0) return { result: "run_moved_on" };
    tally.runsCancelled += 1;
  }

  const outcome = await asOrg(organizationId, () =>
    docs.destroyOrgDocument({
      organizationId: organizationId as OrgId,
      documentId: item.documentId as DocumentId,
      allowedAggregateTypes: [BATCH_TYPE],
    }),
  );
  if ("destroyed" in outcome) return { result: "destroyed" };
  // A second destroy of a file another pass already finished is the idempotent resume, not a refusal.
  if (outcome.reason === "already_destroyed") return { result: "destroyed" };
  return { result: outcome.reason === "held_after_destroy" ? "held_after_destroy" : "refused" };
}

const idsByBasis = (due: readonly PlannedPurge[]): Record<MailingFilePurgeBasis, string[]> => ({
  mailed_retention: due.filter((d) => d.basis === "mailed_retention").map((d) => d.documentId),
  cancelled_grace: due.filter((d) => d.basis === "cancelled_grace").map((d) => d.documentId),
  cancelled_past_floor: due
    .filter((d) => d.basis === "cancelled_past_floor")
    .map((d) => d.documentId),
  abandoned_ready: due.filter((d) => d.basis === "abandoned_ready").map((d) => d.documentId),
  unreferenced: due.filter((d) => d.basis === "unreferenced").map((d) => d.documentId),
});

const UNBOUND_LEGAL_HOLDS =
  "M16_WORKER_PORT_UNBOUND: legalHolds.activeScopeForOrg — bind M4's active legal-hold read; a purge that cannot see a hold must not run";

/**
 * Whether a pass may destroy: the operator asked (`execute`, the env switch) AND the code allows it (`MAILING_FILE_PURGE_EXECUTE_SUPPORTED`, or a test's
 * `executionSupported`). Pure. With the code gate false, `execute: true` is a dry run that says so.
 */
export function resolvePurgeMode(config: MailingFilePurgeDeps["mailingFilePurge"]): {
  readonly mode: "dry_run" | "execute";
  readonly executeRequested: boolean;
  readonly executeDisabledInCode: boolean;
} {
  const executeRequested = config?.execute === true;
  const supported = config?.executionSupported ?? MAILING_FILE_PURGE_EXECUTE_SUPPORTED;
  return {
    mode: executeRequested && supported ? "execute" : "dry_run",
    executeRequested,
    executeDisabledInCode: executeRequested && !supported,
  };
}

/** One org's pass. Throws {@link MailingFilePurgeRefusedError} (nothing deleted) when the plan is too big to act on. */
export async function purgeMailingFilesForOrg(
  deps: MailingFilePurgeDeps,
  organizationId: string,
): Promise<MailingFilePurgeOutcome> {
  const legalHolds = deps.legalHolds;
  if (legalHolds === undefined) throw new Error(UNBOUND_LEGAL_HOLDS);
  const now = (deps.now ?? (() => new Date()))();
  const { mode, executeDisabledInCode } = resolvePurgeMode(deps.mailingFilePurge);
  const execute = mode === "execute";
  const cap = Math.max(
    1,
    Math.floor(
      deps.mailingFilePurge?.maxFilesPerOrgRun ?? M16_MAILING_FILE_PURGE_DEFAULT_MAX_PER_RUN,
    ),
  );
  const retention = clampRetention({
    ...DEFAULT_MAILING_FILE_RETENTION,
    ...deps.mailingFilePurge?.retention,
  });
  const docs = (deps.orgDocuments ?? (() => getSeam("OrgDocumentAccessProvider")))();

  const scope = await legalHolds.activeScopeForOrg(organizationId);
  // Nothing younger than the shortest grace can be due under any rule (the long ones count from the run, never before the render), so the list stops there.
  const shortestGraceDays = Math.min(retention.unreferencedGraceDays, retention.cancelledGraceDays);
  const createdBefore = new Date(now.getTime() - shortestGraceDays * DAY_MS);
  const listed = await asOrg(organizationId, () =>
    docs.listOrgDocumentsForPurge({
      organizationId: organizationId as OrgId,
      aggregateType: BATCH_TYPE,
      createdBefore: createdBefore.toISOString() as IsoInstant,
      limit: M16_MAILING_FILE_PURGE_LIST_LIMIT,
    }),
  );
  if ("denied" in listed) {
    throw new Error("m16-mailing-file-purge: the document seam refused the batch type");
  }
  if (listed.truncated) {
    throw new MailingFilePurgeRefusedError(
      "LIST_TOO_LARGE",
      `m16-mailing-file-purge: LIST_TOO_LARGE org=${organizationId} more than ${M16_MAILING_FILE_PURGE_LIST_LIMIT} files to evaluate; nothing was deleted`,
    );
  }

  const files = listed.documents.map((d) => ({
    documentId: d.documentId as string,
    createdAt: new Date(d.createdAt),
    heldByDocumentStore: d.held,
  }));
  const runsByDocument = await runsNaming(
    deps,
    organizationId,
    files.map((f) => f.documentId),
    scope,
  );
  const plan = planMailingFilePurge({
    files,
    runsByDocument,
    holds: { orgWide: scope.orgWide, patientScoped: scope.patientIds.size > 0 },
    retention,
    now,
  });
  const base = {
    organizationId,
    mode,
    listed: files.length,
    due: plan.due.length,
    held: plan.held,
    retained: plan.retained,
  } as const;

  if (!execute) {
    log(
      executeDisabledInCode
        ? "m16.mailing-file-purge: EXECUTE REQUESTED BUT DISABLED IN CODE (CW-BR-10: the retention class is not decided): DRY RUN, nothing requested or destroyed"
        : "m16.mailing-file-purge: DRY RUN (nothing destroyed)",
      {
        ...base,
        cap,
        wouldRefuse: plan.due.length > cap,
        executeDisabledInCode,
        documentIdsByBasis: idsByBasis(plan.due),
      },
    );
    return {
      ...base,
      destroyed: 0,
      refused: 0,
      failed: 0,
      runsCancelled: 0,
      requested: 0,
      awaitingApproval: 0,
      certificatesClosed: 0,
    };
  }

  const certificates = deps.certificates;
  if (certificates === undefined) throw new Error(UNBOUND_CERTIFICATES);
  const run: GatedRun = {
    deps,
    docs,
    certificates,
    legalHolds,
    organizationId,
    now,
    notBefore: requestNotBefore(now),
    dueById: new Map(plan.due.map((d) => [d.documentId, d])),
    listedIds: new Set(files.map((f) => f.documentId)),
    tally: { runsCancelled: 0, destroyed: 0, refused: 0, failed: 0, certificatesClosed: 0 },
  };
  const requests = await inOrg(deps, organizationId, (tx) =>
    loadPurgeRequests(tx, certificates, organizationId, now),
  );

  // 1. Destroy under what an officer has approved (oldest request first, bounded; the rest resume next tick).
  const approved = requests.filter((r) => r.phase === "approved").reverse();
  for (const request of approved.slice(0, PURGE_REQUESTS_EXECUTED_PER_RUN)) {
    await executeApprovedRequest(run, request);
  }
  // An approval that EXPIRED while some of its files were already destroyed (the others kept failing) is never acted on again, but those destroyed files must
  // still be certified: close it (once; a closed certificate is no longer `approved`) and file data.destruction_certified for what is gone.
  const staleApproved = requests.filter(
    (r) => r.phase === "expired" && r.certificateStatus === "approved",
  );
  for (const request of staleApproved.slice(0, PURGE_REQUESTS_EXECUTED_PER_RUN)) {
    await certifyStaleApproval(run, request);
  }

  // 2. File a request for what is due and not already in one. A pending or held request is not an error; the next tick looks again.
  const inFlight = documentsInFlight(requests);
  const unrequested = plan.due.filter((d) => !inFlight.has(d.documentId));
  const awaitingApproval = requests
    .filter((r) => r.phase === "pending" || r.phase === "held")
    .reduce((n, r) => n + r.documentIds.length, 0);
  if (unrequested.length > cap) {
    log("m16.mailing-file-purge: new request refused whole (nothing requested)", {
      ...base,
      cap,
      unrequested: unrequested.length,
    });
    throw new MailingFilePurgeRefusedError(
      "PLAN_TOO_LARGE",
      `m16-mailing-file-purge: PLAN_TOO_LARGE org=${organizationId} due=${unrequested.length} cap=${cap}; nothing was requested or deleted for it`,
    );
  }
  let requested = 0;
  if (unrequested.length > 0) {
    const createdAtByDocument = new Map(files.map((f) => [f.documentId, f.createdAt]));
    // Filing is serialised per organisation and re-checks what is in flight INSIDE the same transaction, so two overlapping passes (a stalled queue job
    // re-run) cannot file two requests naming the same files.
    const filed = await inOrg(deps, organizationId, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`m16-mailing-file-purge-request:${organizationId}`}, 0))`,
      );
      const current = documentsInFlight(
        await loadPurgeRequests(tx, certificates, organizationId, now),
      );
      const toFile = unrequested.filter((d) => !current.has(d.documentId));
      if (toFile.length === 0) return null;
      const report = await fileMailingFilePurgeRequest(tx, certificates, {
        organizationId,
        files: toFile,
        createdAtByDocument,
        retention,
      });
      return { ...report, files: toFile };
    });
    if (filed !== null) {
      requested = filed.files.length;
      log("m16.mailing-file-purge: destruction request filed, awaiting approval", {
        organizationId,
        certificateId: filed.certificateId,
        files: requested,
        basisCounts: filed.basisCounts,
        documentIds: filed.files.map((d) => d.documentId),
      });
    }
  }

  const { tally } = run;
  const outcome = {
    ...base,
    destroyed: tally.destroyed,
    refused: tally.refused,
    failed: tally.failed,
    runsCancelled: tally.runsCancelled,
    requested,
    awaitingApproval,
    certificatesClosed: tally.certificatesClosed,
  };
  log("m16.mailing-file-purge: org pass done", outcome);
  return outcome;
}

/** The unbound-certificates refusal: an executing pass that cannot file or check a destruction certificate must not destroy. */
const UNBOUND_CERTIFICATES =
  "M16_WORKER_PORT_UNBOUND: certificates — bind M4's destruction-certificate seam (createBereavementMailingFileCertificatePort); a purge that cannot file or check a certificate must not destroy";

/** Everything one executing pass shares while it acts on approved requests. */
interface GatedRun {
  readonly deps: MailingFilePurgeDeps;
  readonly docs: OrgDocumentAccessProvider;
  readonly certificates: MailingFileCertificatePort;
  readonly legalHolds: NonNullable<MailingFilePurgeDeps["legalHolds"]>;
  readonly organizationId: string;
  readonly now: Date;
  readonly notBefore: Date;
  /** Today's plan: a named file goes only while it is still in here (due and unheld). */
  readonly dueById: ReadonlyMap<string, PlannedPurge>;
  /** Not-yet-destroyed files the seam listed: a named file in neither map is already gone. */
  readonly listedIds: ReadonlySet<string>;
  readonly tally: Tally & {
    destroyed: number;
    refused: number;
    failed: number;
    certificatesClosed: number;
  };
}

/**
 * Act on ONE approved, fresh request: destroy exactly the files it names (each one still due and unheld, the approval re-read right before), then close its
 * certificate. A named file that is already gone counts as destroyed (an earlier tick did it); one that is listed but no longer due (a hold arrived, its run
 * moved on) stays and makes the certificate `partial_refused`. A file whose destroy threw leaves the certificate approved for the next tick.
 */
async function executeApprovedRequest(run: GatedRun, request: PurgeRequest): Promise<void> {
  const { deps, organizationId, certificates, tally } = run;
  // read on the file's own lock transaction (see purgeOneFileUnderLock): the certificate row stays locked FOR SHARE until the file's destroy is done
  const approval: ApprovalGuard = (lockTx) =>
    certificates.isLive(lockTx, {
      organizationId,
      certificateId: request.certificateId,
      notBefore: run.notBefore,
    });
  let gone = 0;
  let destroyedNow = 0;
  let refused = 0;
  let failed = 0;
  for (const documentId of request.documentIds) {
    const item = run.dueById.get(documentId);
    if (item === undefined) {
      if (run.listedIds.has(documentId)) {
        refused += 1;
        log("m16.mailing-file-purge: named file left alone (a hold or a changed state)", {
          organizationId,
          certificateId: request.certificateId,
          documentId,
        });
      } else {
        gone += 1;
      }
      continue;
    }
    try {
      const one = await purgeOneFile(
        deps,
        run.docs,
        run.legalHolds,
        organizationId,
        item,
        tally,
        approval,
      );
      if (one.result === "destroyed") {
        destroyedNow += 1;
        // the record of the purge: ids and the rule only (the audit triggers on `document` / `document_version` hold the durable copy)
        log("m16.mailing-file-purge: file destroyed", {
          organizationId,
          certificateId: request.certificateId,
          documentId: item.documentId,
          basis: item.basis,
          runId: item.runId,
        });
      } else if (one.result === "held_after_destroy") {
        // The bytes are gone but a hold got in: not a quiet refusal. Counted as FAILED so the tick throws and the DLQ alert fires for a human.
        failed += 1;
        log(
          "m16.mailing-file-purge: ALARM objects destroyed but the document is held (needs a human)",
          {
            organizationId,
            certificateId: request.certificateId,
            documentId: item.documentId,
            basis: item.basis,
            runId: item.runId,
          },
        );
      } else {
        refused += 1;
        log("m16.mailing-file-purge: file left alone at the last check", {
          organizationId,
          certificateId: request.certificateId,
          documentId: item.documentId,
          basis: item.basis,
          why: one.result,
        });
      }
    } catch (error) {
      failed += 1;
      // NEVER the message: a store error can echo a key. The class and the ids find it.
      log("m16.mailing-file-purge: file destroy failed (retried next run)", {
        organizationId,
        certificateId: request.certificateId,
        documentId: item.documentId,
        basis: item.basis,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  tally.destroyed += destroyedNow;
  tally.refused += refused;
  tally.failed += failed;
  // Something threw or alarmed: leave the certificate approved; the next tick resumes from the files' own state and closes it.
  if (failed > 0) return;
  const closed = await inOrg(deps, organizationId, (tx) =>
    certificates.close(
      tx,
      { organizationId, userId: null, actorKind: "system", correlationId: request.certificateId },
      {
        organizationId,
        certificateId: request.certificateId,
        executedAt: run.now,
        status: refused === 0 ? "executed" : "partial_refused",
        destroyed: gone + destroyedNow,
        refused,
      },
    ),
  );
  if (closed) tally.certificatesClosed += 1;
  log(
    closed
      ? "m16.mailing-file-purge: certificate closed"
      : "m16.mailing-file-purge: certificate not closed (it is no longer approved)",
    {
      organizationId,
      certificateId: request.certificateId,
      destroyed: gone + destroyedNow,
      refused,
    },
  );
}

/**
 * Certify what an EXPIRED approval already destroyed. Such a request is never acted on again, but a file destroyed under it while it was fresh is gone either
 * way, so its certificate is closed here (executed, or partial_refused when named files are still listed) and `data.destruction_certified` is filed for them.
 * A request with nothing gone is left alone (nothing was destroyed under it). Closing makes the certificate non-`approved`, so this runs once per request.
 */
async function certifyStaleApproval(run: GatedRun, request: PurgeRequest): Promise<void> {
  const { deps, organizationId, certificates, tally } = run;
  const gone = request.documentIds.filter((id) => !run.listedIds.has(id)).length;
  if (gone === 0) return;
  const refused = request.documentIds.length - gone;
  const closed = await inOrg(deps, organizationId, (tx) =>
    certificates.close(
      tx,
      { organizationId, userId: null, actorKind: "system", correlationId: request.certificateId },
      {
        organizationId,
        certificateId: request.certificateId,
        executedAt: run.now,
        status: refused === 0 ? "executed" : "partial_refused",
        destroyed: gone,
        refused,
      },
    ),
  );
  if (closed) tally.certificatesClosed += 1;
  log("m16.mailing-file-purge: expired approval certified for the files already destroyed", {
    organizationId,
    certificateId: request.certificateId,
    destroyed: gone,
    refused,
    closed,
  });
}

/** The daily fan-out: every active org, isolated. Throws (so the queue retries, then the DLQ alert fires) when any org was refused or any file failed. */
export async function runMailingFilePurgeCron(deps: MailingFilePurgeDeps): Promise<{
  orgs: number;
  destroyed: number;
  due: number;
  held: number;
  failedOrgs: number;
  failedFiles: number;
}> {
  const orgs = deps.activeOrgs;
  if (orgs === undefined) {
    throw new Error(
      "M16_WORKER_PORT_UNBOUND: activeOrgs.listActiveOrgs — bind the M2 active-org enumerator",
    );
  }
  if (deps.legalHolds === undefined) throw new Error(UNBOUND_LEGAL_HOLDS);
  if (resolvePurgeMode(deps.mailingFilePurge).mode === "execute" && !deps.certificates) {
    throw new Error(UNBOUND_CERTIFICATES);
  }
  const totals = { orgs: 0, destroyed: 0, due: 0, held: 0, failedOrgs: 0, failedFiles: 0 };
  for (const { organizationId } of await orgs.listActiveOrgs()) {
    totals.orgs += 1;
    try {
      const outcome = await purgeMailingFilesForOrg(deps, organizationId);
      totals.destroyed += outcome.destroyed;
      totals.due += outcome.due;
      totals.held += outcome.held;
      totals.failedFiles += outcome.failed;
    } catch (error) {
      totals.failedOrgs += 1;
      log("m16.mailing-file-purge: an org was refused or failed", {
        organizationId,
        code: error instanceof MailingFilePurgeRefusedError ? error.code : "ERROR",
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  log("m16.mailing-file-purge: tick done", totals);
  if (totals.failedOrgs > 0 || totals.failedFiles > 0) {
    throw new Error(
      `m16-mailing-file-purge: ${totals.failedOrgs} org(s) refused or failed, ${totals.failedFiles} file(s) failed; see the ids in the log`,
    );
  }
  return totals;
}
