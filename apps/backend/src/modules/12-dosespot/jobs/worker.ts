import type { DbClient, schema } from "@chartwarden/db";
import {
  type DoseSpotClient,
  type DoseSpotTenantConfigResolver,
  buildPatientUpsertPayload,
  createUnboundDoseSpotClient,
  isDegradedError,
  patientSyncIdempotencyKey,
} from "@chartwarden/dosespot";
// apps/backend/src/modules/12-dosespot/jobs/worker.ts — the `dosespot_sync_queue` drain worker
// (M12 `handlers-unbound` group, #248).
//
// DATA-PLANE-VS-SCHEDULING-PLANE DECISION (per this pass's own instruction to reason it, not copy the
// nearest file). Two real precedents exist in this codebase for "how does an outbox-triggered fact
// become a background job": M30's F-150 build (`30-quality/outbox-consumers/upstream-consumer-ports.ts`)
// enqueues into a plain Postgres table (`measure_recompute_queue`) with NO BullMQ involved anywhere in
// that path, because "the worker already existed and only needed a producer" — its DRAIN is `m30-jobs.ts`'s
// existing BullMQ `measure_recompute` worker, which polls the table. M11's `jobs/standing-spawn-worker.ts`
// is the opposite shape: a pure hourly BullMQ Queue+Worker with NO Postgres queue table at all, because
// there is nothing to DEBOUNCE — `spawnDueStandingOrders` recomputes "what's due" fresh from
// `standing_order` state on every tick.
//
// This module needs BOTH halves, for two independent reasons. (1) DEBOUNCE NEEDS A DB TABLE, NOT A
// BULLMQ JOB ID: the requirement is "two triggers for the same patient close together collapse onto one
// pending job" — BullMQ's own dedup is a `jobId` string comparison at `.add()` time, which cannot express
// "collapse onto whichever job is still PENDING" once a job has started processing (a `jobId` reused after
// completion just re-adds); a Postgres partial-unique index on `status = 'pending'` expresses exactly the
// state-dependent debounce needed, and DOES SO IN THE SAME TRANSACTION as the outbox delivery — a BullMQ
// `.add()` call cannot participate in the Postgres transaction the outbox dispatcher wraps consumer
// `handle()` calls in, so a crash between "decided" and "`.add()`" could lose the enqueue or (if `.add()`
// succeeds but the surrounding tx then rolls back) leave a BullMQ job for a decision the DB never
// recorded. (2) THE DRAIN DESERVES ITS OWN SCHEDULED WORKER PROCESS, NOT AN INLINE CALL: unlike M30's
// `enqueueRecompute` (a same-process DB write with no network I/O), draining THIS queue means an outbound
// HTTP call to a third-party vendor (DoseSpot) with its own retry/circuit-breaker/backoff policy
// (`@chartwarden/dosespot`'s `client/circuit-breaker.ts` + `retry.ts`) — exactly the "real vendor call
// justifies a distinct worker process" case this pass's own instructions named. So: a Postgres table
// (`./schema.ts`, `./repository.ts`) is the debounced work list the outbox consumers write into
// transactionally (`./sync-trigger-bindings.ts`), and a BullMQ repeatable Queue+Worker (below) is the
// scheduled process that drains it — the `M11_STANDING_SPAWN_QUEUE`/`registerM11StandingSpawnWorker`
// shape, fanning out over active orgs the same way, just polling a debounced table instead of
// recomputing from scratch.
//
// THE VENDOR-CALL BOUNDARY IS HONEST, NOT FABRICATED. `deps.doseSpotClient` defaults to
// `createUnboundDoseSpotClient()` (`@chartwarden/dosespot`) — confirmed no `DOSESPOT_*` env var or HTTP base
// URL exists anywhere in this repository, so building a "working" transport here would fabricate an
// integration that does not exist. Every processed row therefore fails closed with a `DegradedError`
// (`retryable: false`, INT-009's own contract) and is marked `failed` with a clear, structured
// `last_error` — never a fabricated success.
//
// F-230 (#248): everything on OUR side of that boundary is now real and runs only from a real vendor
// response. A successful `upsertPatient` records the vendor id in `dosespot_patient_sync` (+ emits
// `m12.dosespot_patient_synced`); a `medhx_fetch` resolves that id through the REAL
// `createDrizzleDosespotPatientIdResolver` (null -> an honest "no DoseSpot-side patient id is recorded"
// failure, vendor never called), pulls, and folds `ingestPullResult` (`../history/ingest.ts`) in: ledger +
// records + `m12.medication_history_pulled`, one org-scoped tx, idempotent on the queue row id. With the
// unbound client the vendor call rejects and none of that runs — no row, no event. The other edge that
// used to be deferred (resolving the M5 demographic snapshot for a `patient_sync` job) is REAL:
// `createDrizzlePatientSyncSnapshotResolver` is a thin adapter over M5's own org-explicit
// `dosespotSyncDemographicsForOrg` seam, injected as a port (M5's `patient_address`/`patient_phone` are
// not in `check-table-ownership.ts`'s cross-module-read exempt set, so a direct schema read here would
// be a boundary violation even though M5 is a declared dependency) — see `./vendor-boundary.ts`'s header.
import { CONSUMER_USER_ID } from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import type { ConnectionOptions } from "bullmq";
import { Queue, Worker } from "bullmq";
import { upsertRepeatingJob } from "../../../bootstrap/queue-scheduler";
import type { DoseSpotWriteOutboxPort } from "../dosespot-route-service-db";
import { ingestMedicationHistoryPull } from "../history/ingest";
import { readRegistrationTarget, vendorWriteIsCurrent } from "../tenant-config/registration-target";
import {
  createDrizzleDosespotPatientIdResolver,
  patientSyncWasRetargeted,
  recordPatientSyncFailure,
  recordPatientSyncSuccess,
} from "./patient-sync-store";
import { DosespotSyncQueueRepository } from "./repository";
import { invalidateRxBenefitCacheForPatient } from "./rx-benefit-prewarm";
import { type SyncFaultOutcome, classifySyncFault } from "./sync-outcome";
import { syncPreflight } from "./sync-preflight";
import {
  type DosespotPatientIdResolver,
  type DosespotSyncDemographicsForOrg,
  type PatientSyncSnapshotResolver,
  createDrizzlePatientSyncSnapshotResolver,
} from "./vendor-boundary";

type DosespotSyncQueueRow = schema.DosespotSyncQueueRow;

const PATIENT_NOT_SYNCED_TEXT =
  "no DoseSpot-side patient id is recorded for this patient — the prior patient-sync has not succeeded yet";
/** A fetch for a patient whose vendor id a registration move cleared: the patient is not registered at the clinic the registration names now. */
export const PATIENT_NOT_AT_CURRENT_CLINIC_TEXT =
  "this patient is not registered at the DoseSpot clinic the registration now names (it moved to another clinic); the medication history was not pulled. A patient sync registers the patient and the next admission or recertification pulls it";
const REGISTRATION_MOVED_SYNC_TEXT =
  "the DoseSpot registration moved to another clinic while the patient was being synced; the patient syncs again under the new registration";

export const M12_DOSESPOT_SYNC_QUEUE = "dosespot.sync_queue_drain";
/** Every 2 minutes — this queue is patient-facing (DoseSpot demographic sync + MedHx availability for
 *  prescribing) rather than a nightly aggregate, but not SLA-timed like M20's SOS watchdog either. */
export const M12_DOSESPOT_SYNC_SCHEDULE = "*/2 * * * *";
export const M12_PLATFORM_JOB_ID_LABEL = "m12.dosespot_sync_drain";

export interface ActiveOrgListPort {
  listActiveOrgs(): Promise<readonly { organizationId: string }[]>;
}

export interface DoseSpotSyncWorkerDeps {
  readonly db: DbClient;
  readonly activeOrgs: ActiveOrgListPort;
  /** Defaults to the Phase-1 deny-stub — the only implementation that exists anywhere today. */
  readonly doseSpotClient?: DoseSpotClient;
  /** Defaults to the REAL resolver built from `demographicsForOrg` (see `./vendor-boundary.ts`) — not a
   *  deny-stub. Required unless `snapshotResolver` is supplied directly (e.g. a test double). */
  readonly snapshotResolver?: PatientSyncSnapshotResolver;
  /** M5's org-explicit `dosespotSyncDemographicsForOrg` seam, injected as a port — see the file header
   *  for why this cannot be a direct schema read. Used only to build the default `snapshotResolver`. */
  readonly demographicsForOrg?: DosespotSyncDemographicsForOrg;
  /** Defaults to the REAL `dosespot_patient_sync`-backed resolver (F-230, migration 0303): `null` until a
   *  successful `upsertPatient` has recorded the vendor-side id. */
  readonly dosespotPatientIdResolver?: DosespotPatientIdResolver;
  /** Publishes `m12.dosespot_patient_synced` on a real (future) successful upsert. Optional — a missing
   *  port just means the completion event is not announced; the row is still marked completed. */
  readonly outbox?: DoseSpotWriteOutboxPort;
  /**
   * The same resolver the client reads. With it, a tenant that registered DoseSpot but is not live (deactivated, rotating its key, not yet
   * activated) or whose config cannot be read has its rows left `pending` and untouched (`sync-preflight.ts`); without it every org is drained.
   */
  readonly config?: Pick<DoseSpotTenantConfigResolver, "configFor">;
  /** A structured warning (pino's `(fields, message)` shape): org ids and error classes only, never a message that could carry a value. */
  readonly warn?: (fields: Record<string, string | number>, message: string) => void;
  readonly batchSize?: number;
  readonly now?: () => Date;
  readonly connection?: ConnectionOptions;
}

/** One claimed row's outcome, processed OUTSIDE any held DB transaction (the vendor call is network I/O;
 *  holding a Postgres lock across it would serialize the whole org's queue behind the slowest call). */
async function processRow(
  deps: DoseSpotSyncWorkerDeps,
  row: DosespotSyncQueueRow,
  orgHasRegistration: boolean,
): Promise<void> {
  const doseSpotClient = deps.doseSpotClient ?? createUnboundDoseSpotClient();
  const snapshotResolver =
    deps.snapshotResolver ??
    createDrizzlePatientSyncSnapshotResolver(
      deps.demographicsForOrg ??
        (() => {
          throw new Error(
            "DoseSpotSyncWorkerDeps: neither snapshotResolver nor demographicsForOrg was supplied — the " +
              "composition root must inject M5's dosespotSyncDemographicsForOrg seam (see ./vendor-boundary.ts)",
          );
        }),
    );
  const dosespotPatientIdResolver =
    deps.dosespotPatientIdResolver ?? createDrizzleDosespotPatientIdResolver(deps.db);
  const now = deps.now ?? (() => new Date());

  let outcome: { kind: "completed" } | SyncFaultOutcome;
  let errorClass = "unknown";
  /** The clinic a patient upsert began under, once it has (see below): a failure after the registration moved off it may be the move's doing. */
  let roundTripTarget: string | undefined;
  try {
    if (row.kind === "patient_sync") {
      const snapshot = await snapshotResolver.resolve(row.organizationId, row.patientId);
      if (snapshot === null) {
        // Genuinely no such patient under this org any more — nothing to sync, not a failure.
        outcome = { kind: "completed" };
      } else {
        // The clinic the registration names as this round trip begins: the id the vendor answers with is only recorded while it still does
        // (a move clears every patient's vendor id; an old-clinic id written after the clear would stand, and nothing clears it again).
        const target = await withOrgContext(
          deps.db,
          { organizationId: row.organizationId, userId: CONSUMER_USER_ID },
          (tx) => readRegistrationTarget(tx as DbClient, row.organizationId),
        );
        roundTripTarget = target;
        // GAP-037 — a patient already known to DoseSpot is EDITED, never re-created (no duplicate chart).
        const knownDosespotPatientId = await dosespotPatientIdResolver.resolve(
          row.organizationId,
          row.patientId,
        );
        const payload = {
          ...buildPatientUpsertPayload(snapshot),
          ...(knownDosespotPatientId ? { existingDosespotPatientId: knownDosespotPatientId } : {}),
        };
        // scoped to the clinic this round trip began under: the patient's `updated_at` does not move with the registration, so the bare key would
        // be the one the OLD clinic already answered (plan.ts says why; only a digest of the target is in it)
        const idempotencyKey = patientSyncIdempotencyKey(row.patientId, snapshot.updatedAt, target);
        // The unbound deny-stub (the default when no client is injected) rejects here; the HTTP adapter sends the upsert. It is told the clinic this
        // round trip began under and refuses to send under another (its config is resolved again for the request: packages/dosespot, http.ts).
        const response = await doseSpotClient.upsertPatient(
          row.organizationId,
          payload,
          idempotencyKey,
          { expectedTarget: target },
        );
        const outboxPort = deps.outbox;
        // §2.6 "on success": record the vendor-returned id (the ONLY writer of `dosespot_patient_sync`'s
        // id — reached only with a real `upsertPatient` response) and announce it in the SAME tx.
        const recorded = await withOrgContext(
          deps.db,
          { organizationId: row.organizationId, userId: CONSUMER_USER_ID },
          async (tx) => {
            // FIRST: the registration may have moved to another clinic while the vendor call ran (registration-target.ts)
            if (!(await vendorWriteIsCurrent(tx as DbClient, row.organizationId, target))) {
              return false;
            }
            await recordPatientSyncSuccess(tx as DbClient, {
              organizationId: row.organizationId,
              patientId: row.patientId,
              dosespotPatientId: response.dosespotPatientId,
              syncedAt: new Date(response.upsertedAt),
            });
            if (outboxPort) {
              await outboxPort.publish(tx, {
                eventName: "m12.dosespot_patient_synced",
                organizationId: row.organizationId,
                aggregateKind: "patient",
                aggregateId: row.patientId,
                payload: {
                  patientId: row.patientId,
                  dosespotPatientId: response.dosespotPatientId,
                  syncedAt: response.upsertedAt,
                },
              });
            }
            return true;
          },
        );
        if (!recorded) {
          // the patient now exists at the OLD clinic: nothing is recorded, and the row waits to run again under the new registration
          deps.warn?.(
            {
              organizationId: row.organizationId,
              patientId: row.patientId,
              class: "registration_moved",
            },
            "M12 sync drain: the DoseSpot registration moved to another clinic during the patient sync; the vendor patient id was dropped and the row runs again",
          );
          outcome = { kind: "defer", error: REGISTRATION_MOVED_SYNC_TEXT };
        } else if (row.invalidateRxBenefitCache) {
          // GAP-037 — demographics / payer changed: the cached coverage may no longer be true, so drop it
          // (the prewarm cron repopulates). Same org scope, after the id is recorded.
          await withOrgContext(
            deps.db,
            { organizationId: row.organizationId, userId: CONSUMER_USER_ID },
            (tx) =>
              invalidateRxBenefitCacheForPatient(tx as DbClient, row.organizationId, row.patientId),
          );
        }
        if (recorded) outcome = { kind: "completed" };
      }
    } else {
      const dosespotPatientId = await dosespotPatientIdResolver.resolve(
        row.organizationId,
        row.patientId,
      );
      if (dosespotPatientId === null) {
        // Two different reasons for "no id": never synced, or synced under the clinic the registration USED to name (a move cleared the id). Both end
        // the row (the pull needs an id and nothing here registers a patient: only an order, or a demographic change, does), but the second says so,
        // and it is told apart from a sync that merely has not happened yet.
        const retargeted = await patientSyncWasRetargeted(
          deps.db,
          row.organizationId,
          row.patientId,
        );
        outcome = {
          kind: "failed",
          error: retargeted ? PATIENT_NOT_AT_CURRENT_CLINIC_TEXT : PATIENT_NOT_SYNCED_TEXT,
        };
      } else {
        if (!deps.outbox) {
          // Persisting a pull without announcing it would leave `m12.medication_history_pulled` silent; the
          // composition root always injects the publisher, so a missing port is a wiring error, not a skip.
          throw new Error(
            "DoseSpotSyncWorkerDeps.outbox is required to ingest a MedicationHistory pull (F-230)",
          );
        }
        // §2.8 D10: pull the last 12 months. Reached only with a real vendor client; today the unbound
        // deny-stub rejects here and nothing below runs (no row, no event).
        const sinceDate = new Date(now());
        sinceDate.setUTCMonth(sinceDate.getUTCMonth() - 12);
        const result = await doseSpotClient.pullMedicationHistory(row.organizationId, {
          dosespotPatientId,
          sinceDate: sinceDate.toISOString().slice(0, 10),
        });
        // `ingestPullResult` (spec §4.3): persist ledger + records and emit `m12.medication_history_pulled`
        // in one org-scoped tx — only from this REAL pull result; idempotent on the queue row id.
        const outboxPort = deps.outbox;
        await withOrgContext(
          deps.db,
          { organizationId: row.organizationId, userId: CONSUMER_USER_ID },
          (tx) =>
            ingestMedicationHistoryPull(tx as DbClient, outboxPort, {
              organizationId: row.organizationId,
              patientId: row.patientId,
              dosespotPatientId,
              sourceJobId: row.id,
              result,
            }),
        );
        outcome = { kind: "completed" };
      }
    }
  } catch (error) {
    errorClass = isDegradedError(error)
      ? error.retryable
        ? "degraded_retryable"
        : "degraded_non_retryable"
      : error instanceof Error
        ? error.name
        : "unknown";
    outcome = classifySyncFault(error, { attemptCount: row.attemptCount, orgHasRegistration });
  }

  await withOrgContext(
    deps.db,
    { organizationId: row.organizationId, userId: CONSUMER_USER_ID },
    async (tx) => {
      const repo = new DosespotSyncQueueRepository(tx as DbClient);
      let settled = outcome;
      // A patient upsert that FAILED after the registration moved to another clinic may have failed because of it (an edit of the old clinic's patient
      // id, refused under the new one, is refused for good): it must not end the row. It waits and runs again under the new registration, like a
      // success that overlapped the move (a plain read: nothing is written on this verdict, so it needs no lock).
      if (
        (settled.kind === "failed" || settled.kind === "requeue") &&
        roundTripTarget !== undefined &&
        (await readRegistrationTarget(tx as DbClient, row.organizationId)) !== roundTripTarget
      ) {
        deps.warn?.(
          {
            organizationId: row.organizationId,
            patientId: row.patientId,
            class: "registration_moved",
          },
          "M12 sync drain: a patient sync failed after the DoseSpot registration moved to another clinic; the row waits and runs again",
        );
        settled = { kind: "defer", error: REGISTRATION_MOVED_SYNC_TEXT };
      }
      if (settled.kind === "completed") await repo.markCompleted(row.id, now());
      else if (settled.kind === "failed") await repo.markFailed(row.id, settled.error, now());
      else if (settled.kind === "defer") await repo.defer(row.id, settled.error, now());
      else await repo.requeue(row.id, settled.error, now());
      // §2.6 "on failure": record the sync outcome + bump `retry_count` (no id is ever invented). A row that only WAITS for the registration
      // (`defer`) did not fail: the patient's last outcome is left as it was.
      if (
        row.kind === "patient_sync" &&
        (settled.kind === "failed" || settled.kind === "requeue")
      ) {
        await recordPatientSyncFailure(tx as DbClient, {
          organizationId: row.organizationId,
          patientId: row.patientId,
          errorClass,
          at: now(),
        });
      }
    },
  );
}

/**
 * A claimed row whose outcome could not be written (a database fault inside its settle, rolled back whole): it is still `processing`. End it as `failed`
 * with the error's class only, and say so with ids and the class. If even that cannot be written the database is unreachable: the error propagates, which
 * fails the org's pass (the job's own retry then runs the drain again) rather than pretending the row was settled.
 */
async function endUnrecordableRow(
  deps: DoseSpotSyncWorkerDeps,
  row: DosespotSyncQueueRow,
  error: unknown,
): Promise<void> {
  const cause = error instanceof Error ? error.name : "unknown";
  deps.warn?.(
    { organizationId: row.organizationId, patientId: row.patientId, cause },
    "M12 sync drain: a row's outcome could not be recorded; it was ended as failed and the org's other rows went on",
  );
  await withOrgContext(
    deps.db,
    { organizationId: row.organizationId, userId: CONSUMER_USER_ID },
    (tx) =>
      new DosespotSyncQueueRepository(tx as DbClient).markFailed(
        row.id,
        `the drain could not record this row's outcome (${cause})`,
        (deps.now ?? (() => new Date()))(),
      ),
  );
}

/**
 * One drain tick: fan out over every active org, claim its pending rows (`FOR UPDATE SKIP LOCKED`,
 * `./repository.ts`), and process each outside the claiming transaction. One org's failure does not stop
 * the others (`M11_STANDING_SPAWN`/`M20 SOS watchdog` precedent — `AggregateError` at the end).
 */
export async function runDoseSpotSyncQueueDrain(deps: DoseSpotSyncWorkerDeps): Promise<void> {
  const failures: unknown[] = [];
  for (const { organizationId } of await deps.activeOrgs.listActiveOrgs()) {
    try {
      const preflight = await syncPreflight(deps, organizationId);
      if (!preflight.drain) {
        // a registered tenant that is not live (or whose config cannot be read): its rows wait, unclaimed and unchanged
        if (preflight.fault !== null) {
          deps.warn?.(
            {
              organizationId,
              cause: preflight.fault instanceof Error ? preflight.fault.name : "unknown",
            },
            "M12 sync drain: the org's DoseSpot config could not be read; its rows were left pending",
          );
        }
        continue;
      }
      const claimed = await withOrgContext(
        deps.db,
        { organizationId, userId: CONSUMER_USER_ID },
        async (tx) => {
          const repo = new DosespotSyncQueueRepository(tx as DbClient);
          return repo.claimBatchForOrg(
            organizationId,
            deps.batchSize ?? 25,
            deps.now?.() ?? new Date(),
          );
        },
      );
      for (const row of claimed) {
        try {
          await processRow(deps, row, preflight.orgHasRegistration);
        } catch (error) {
          // one row whose outcome could not be recorded must not strand the rest of the batch in `processing` (the claim takes only `pending` rows,
          // so nothing would release them): end it, with the error's class only (never its message), and go on
          await endUnrecordableRow(deps, row, error);
        }
      }
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      `M12_DOSESPOT_SYNC_DRAIN: ${failures.length} org failure(s)`,
    );
}

export function registerDoseSpotSyncQueueWorker(deps: DoseSpotSyncWorkerDeps): Worker {
  if (!deps.connection) throw new Error("registerDoseSpotSyncQueueWorker: connection is required");
  return new Worker(M12_DOSESPOT_SYNC_QUEUE, async () => runDoseSpotSyncQueueDrain(deps), {
    connection: deps.connection,
    concurrency: 1,
  });
}

export async function scheduleDoseSpotSyncQueueDrain(
  connection: ConnectionOptions,
): Promise<Queue> {
  const queue = new Queue(M12_DOSESPOT_SYNC_QUEUE, { connection });
  await upsertRepeatingJob(
    queue,
    "drain",
    {},
    {
      repeat: { pattern: M12_DOSESPOT_SYNC_SCHEDULE },
      jobId: "m12-dosespot-sync-drain",
      attempts: 3,
      backoff: { type: "exponential", delay: 60_000 },
      removeOnComplete: true,
      removeOnFail: false,
    },
  );
  return queue;
}
