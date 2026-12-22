import { type DbClient, schema } from "@chartwarden/db";
import type { AlertEmitter } from "@chartwarden/messaging";
import { systemOrgContext, withOrgContext } from "@chartwarden/tenancy";
import type { CosignatureStatus } from "@chartwarden/types";
import { type ConnectionOptions, Queue, Worker } from "bullmq";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { upsertRepeatingJob } from "../../../bootstrap/queue-scheduler";
import {
  type ExistingAlertCorrelations,
  runNoteClosureSweep,
  scanOrgClosureState,
} from "../closure/closure-sweep";
import { transitionCosignature } from "../cosignature/cosignature";
import { decideCosignatureSlaStage, hoursBetween } from "../cosignature/sla-clock";
import type { EncounterWriteOutboxPort } from "../encounters-route-service-db";
import { SUPERVISOR_ROLE_KEYS } from "../supervisor-roles";
import { M8_JOB_SCHEDULES, M8_QUEUES, M8_QUEUE_PARAMS } from "./index";

export interface ActiveOrgListPort {
  listActiveOrgs(): Promise<readonly { readonly organizationId: string }[]>;
}

export interface M8WorkerDeps {
  readonly connection: ConnectionOptions;
  readonly db: DbClient;
  readonly outbox: EncounterWriteOutboxPort;
  readonly activeOrgs?: ActiveOrgListPort;
  readonly alerts?: AlertEmitter;
  /** The closure sweep's batched "already alerted?" read (M36 owns the alert table; the composition root injects it). */
  readonly existingAlertCorrelations?: ExistingAlertCorrelations;
  now?: () => Date;
}

function unbound<T>(port: string): Promise<T> {
  return Promise.reject(new Error(`M8_WORKER_PORT_UNBOUND: ${port}`));
}

function activeOrgsOf(deps: M8WorkerDeps): ActiveOrgListPort {
  return deps.activeOrgs ?? { listActiveOrgs: () => unbound("activeOrgs.listActiveOrgs") };
}

function alertEmitterOf(deps: M8WorkerDeps): AlertEmitter {
  return deps.alerts ?? { emit: async () => ({ alertId: "noop", resolvedRecipientCount: 0 }) };
}

export function buildM8WorkerDeps(deps: {
  connection: ConnectionOptions;
  db: DbClient;
  outbox: EncounterWriteOutboxPort;
  activeOrgs?: ActiveOrgListPort;
  alerts?: AlertEmitter;
  existingAlertCorrelations?: ExistingAlertCorrelations;
}): M8WorkerDeps {
  return { ...deps, now: () => new Date() };
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

async function supervisorMembershipId(
  db: DbClient,
  organizationId: string,
): Promise<string | null> {
  const M = schema.memberships;
  const MR = schema.membershipRoles;
  const R = schema.roles;
  return withOrgContext(db, systemOrgContext(organizationId), async (tx) => {
    const [row] = await tx
      .select({ membershipId: M.id })
      .from(M)
      .innerJoin(MR, eq(MR.membershipId, M.id))
      .innerJoin(R, eq(R.id, MR.roleId))
      .where(
        and(
          eq(M.organizationId, organizationId),
          eq(M.status, "active"),
          inArray(R.key, [...SUPERVISOR_ROLE_KEYS, "org_admin"]),
          eq(R.enabled, true),
          or(isNull(MR.expiresAt), gt(MR.expiresAt, new Date())),
        ),
      )
      // A real supervisor wins over a bare org_admin; invitedAt/id make the pick stable across runs.
      .orderBy(sql`(${R.key} = 'org_admin')`, asc(M.invitedAt), asc(M.id))
      .limit(1);
    return row?.membershipId ?? null;
  });
}

/**
 * The `encounter.attention` tick (every 15 minutes): the visit-note closure alerts (ADR-0113 D5), `m8.encounter.closure_at_risk |
 * closure_overdue | closure_escalated`, one stream replacing the old age-less unsigned / documentation-late sweep. The logic lives in
 * closure/closure-sweep.ts: it has no time window (a due stage is emitted until its alert exists, found through the injected batched
 * "already alerted?" read); a failing organization never stops the others, nor a failing alert its organization, and every failure
 * is rethrown together after the last one.
 */
export async function runEncounterAttentionCron(deps: M8WorkerDeps): Promise<void> {
  const alerts = alertEmitterOf(deps);
  await runNoteClosureSweep({
    listActiveOrgs: () => activeOrgsOf(deps).listActiveOrgs(),
    scanOrg: (organizationId) => scanOrgClosureState(deps.db, organizationId),
    emit: (organizationId, input) => alerts.emit(organizationId, input),
    ...(deps.existingAlertCorrelations
      ? { existingCorrelations: deps.existingAlertCorrelations }
      : {}),
    now: deps.now ?? (() => new Date()),
  });
}

/**
 * The cosignature SLA tick: 12h overdue alert, 24h escalation, 48h hard cap (§2.4 D3, ../cosignature/sla-clock.ts). It sweeps BOTH kinds of request with
 * one body (ADR-0114 VN-D30): the note's own (`cosignature_request`) and the one an amending addendum opened (`addendum_cosignature_request`, its own
 * `routed_at` clock). An amendment's alerts and events carry its `addendumId`; the two tables have the same columns, so one set of statements serves both.
 */
export async function runCosignatureSlaCron(deps: M8WorkerDeps): Promise<void> {
  const alerts = alertEmitterOf(deps);
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const OPEN = ["routed", "acknowledged", "escalated"] as const;
  const kinds = [
    { table: schema.cosignatureRequests, aggregateKind: "cosignature_request" },
    {
      // The same columns as `cosignature_request` (pinned by visit-note-draft-migration-pins.test.ts); typed as one table for the shared statements.
      table: schema.addendumCosignatureRequests as unknown as typeof schema.cosignatureRequests,
      aggregateKind: "addendum_cosignature_request",
    },
  ] as const;
  for (const { organizationId } of await activeOrgsOf(deps).listActiveOrgs()) {
    const supervisorId = await supervisorMembershipId(deps.db, organizationId);
    await withOrgContext(deps.db, systemOrgContext(organizationId), async (txRaw) => {
      const tx = txRaw as DbClient;
      for (const { table: CR, aggregateKind } of kinds) {
        const requests = await tx
          .select()
          .from(CR)
          .where(and(eq(CR.organizationId, organizationId), inArray(CR.status, [...OPEN])));
        for (const req of requests) {
          // An amendment's request names its addendum; a note's does not.
          const addendumId =
            "addendumId" in req && typeof req.addendumId === "string" ? req.addendumId : undefined;
          const subject = addendumId === undefined ? {} : { addendumId };
          const routedAt = iso(req.routedAt);
          const stage = decideCosignatureSlaStage({
            routedAtInstant: routedAt,
            asOfInstant: nowIso,
            currentStatus: req.status as CosignatureStatus,
          });
          if (stage === "none") continue;
          if (stage === "overdue") {
            await alerts.emit(organizationId, {
              eventType: "m8.encounter.cosignature_overdue",
              severity: "warn",
              correlationId: `m8:cosign-overdue:${req.id}`,
              payload: {
                encounterId: req.encounterId,
                ...subject,
                routedToMembershipId: req.routedToMembershipId,
                hoursOverdue: Math.floor(hoursBetween(routedAt, nowIso)),
                deepLink: "/work/cosignatures",
              },
            });
            continue;
          }
          if (supervisorId === null) {
            await alerts.emit(organizationId, {
              eventType: "m8.encounter.cosignature_overdue",
              severity: "critical",
              correlationId: `m8:cosign-supervisor-missing:${req.id}`,
              payload: {
                encounterId: req.encounterId,
                ...subject,
                routedToMembershipId: req.routedToMembershipId,
                deepLink: "/work/cosignatures",
              },
            });
            continue;
          }
          const transition = transitionCosignature(req.status as CosignatureStatus, {
            type: stage === "escalate" ? "escalate" : "reachHardCap",
            supervisorMembershipId: supervisorId,
            at: nowIso,
          });
          await tx
            .update(CR)
            .set({
              status: transition.to,
              escalatedAt: stage === "escalate" ? now : req.escalatedAt,
              hardCapAt: stage === "hard_cap" ? now : req.hardCapAt,
              version: Number(req.version) + 1,
              updatedAt: now,
            })
            .where(and(eq(CR.id, req.id), eq(CR.status, req.status)));
          await deps.outbox.publish(tx, {
            eventName:
              stage === "escalate"
                ? "m8.encounter.cosignature_escalated"
                : "m8.encounter.cosignature_hard_cap_reached",
            organizationId,
            aggregateKind,
            aggregateId: req.id,
            payload: {
              encounterId: req.encounterId,
              ...subject,
              routedToMembershipId: req.routedToMembershipId,
              supervisorMembershipId: supervisorId,
            },
          });
        }
      }
    });
  }
}

export function registerM8CronWorkers(deps: M8WorkerDeps): Worker[] {
  return [
    new Worker(M8_QUEUES.encounterAttention, async () => runEncounterAttentionCron(deps), {
      connection: deps.connection,
      concurrency: M8_QUEUE_PARAMS.encounterAttention.concurrency,
    }),
    new Worker(M8_QUEUES.cosignatureSla, async () => runCosignatureSlaCron(deps), {
      connection: deps.connection,
      concurrency: M8_QUEUE_PARAMS.cosignatureSla.concurrency,
    }),
  ];
}

export async function scheduleM8Jobs(connection: ConnectionOptions): Promise<Queue[]> {
  const attention = new Queue(M8_QUEUES.encounterAttention, { connection });
  await upsertRepeatingJob(
    attention,
    "scheduled",
    {},
    {
      repeat: { pattern: M8_JOB_SCHEDULES.encounterAttention },
      priority: M8_QUEUE_PARAMS.encounterAttention.priority,
      attempts: M8_QUEUE_PARAMS.encounterAttention.attempts,
      backoff: M8_QUEUE_PARAMS.encounterAttention.backoff,
      removeOnComplete: M8_QUEUE_PARAMS.encounterAttention.removeOnComplete,
      removeOnFail: M8_QUEUE_PARAMS.encounterAttention.removeOnFail,
    },
  );
  const cosignature = new Queue(M8_QUEUES.cosignatureSla, { connection });
  await upsertRepeatingJob(
    cosignature,
    "scheduled",
    {},
    {
      repeat: { pattern: M8_JOB_SCHEDULES.cosignatureSla },
      priority: M8_QUEUE_PARAMS.cosignatureSla.priority,
      attempts: M8_QUEUE_PARAMS.cosignatureSla.attempts,
      backoff: M8_QUEUE_PARAMS.cosignatureSla.backoff,
      removeOnComplete: M8_QUEUE_PARAMS.cosignatureSla.removeOnComplete,
      removeOnFail: M8_QUEUE_PARAMS.cosignatureSla.removeOnFail,
    },
  );
  return [attention, cosignature];
}
