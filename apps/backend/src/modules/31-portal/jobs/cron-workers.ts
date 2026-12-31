// apps/backend/src/modules/31-portal/jobs/cron-workers.ts — the BullMQ Worker + repeatable Queue for M31's
// `m31.post-discharge-grace.cron` (F-222, #248). The M29 `registerM29OutboundRetrySweepWorker` /
// `scheduleM29OutboundRetrySweepJob` template: the processor is `runPostDischargeGraceSweepOnce`, driven
// directly by tests without BullMQ.
import { type ConnectionOptions, Queue, Worker } from "bullmq";
import { upsertRepeatingJob } from "../../../bootstrap/queue-scheduler";
import { type LateJoinWatchdogDeps, runLateJoinWatchdogOnce } from "./late-join-watchdog";
import {
  type PostDischargeGraceSweepDeps,
  runPostDischargeGraceSweepOnce,
} from "./post-discharge-grace-sweep";
import { M31_CRON_QUEUES, M31_JOB_SCHEDULES, M31_QUEUE_PARAMS } from "./queues";
import {
  type SignatureReminderSweepDeps,
  runSignatureReminderSweepOnce,
} from "./signature-reminder-sweep";
import {
  type VendorSwitchOffSweepDeps,
  createVendorSwitchOffSweep,
} from "./telehealth-switch-off-sweep";

/** Construct the Worker. The caller owns the lifecycle (`close()` on shutdown). */
export function registerM31PostDischargeGraceWorker(
  deps: PostDischargeGraceSweepDeps & { readonly connection: ConnectionOptions },
): Worker {
  return new Worker(
    M31_CRON_QUEUES.postDischargeGrace,
    async () => {
      const results = await runPostDischargeGraceSweepOnce(deps);
      return results.map((r) => ({
        organizationId: r.organizationId,
        revokedPatients: r.revokedPatients,
        revokedGrants: r.revokedGrants,
        capped: r.capped,
      }));
    },
    {
      connection: deps.connection,
      concurrency: M31_QUEUE_PARAMS.postDischargeGrace.concurrency,
    },
  );
}

/** Register the repeatable daily schedule. Returns the Queue so the composition root can `close()` it. */
export async function scheduleM31PostDischargeGraceJob(
  connection: ConnectionOptions,
): Promise<Queue> {
  const queue = new Queue(M31_CRON_QUEUES.postDischargeGrace, { connection });
  await upsertRepeatingJob(
    queue,
    "tick",
    {},
    { repeat: { pattern: M31_JOB_SCHEDULES.postDischargeGrace, tz: "UTC" } },
  );
  return queue;
}

/** GAP-159 - the 5-minute telehealth late-join watchdog Worker. */
export function registerM31LateJoinWatchdogWorker(
  deps: LateJoinWatchdogDeps & { readonly connection: ConnectionOptions },
): Worker {
  return new Worker(M31_CRON_QUEUES.lateJoinWatchdog, async () => runLateJoinWatchdogOnce(deps), {
    connection: deps.connection,
    concurrency: M31_QUEUE_PARAMS.lateJoinWatchdog.concurrency,
  });
}

/** GAP-159 - register the watchdog's repeatable schedule; returns the Queue for the root to `close()`. */
export async function scheduleM31LateJoinWatchdogJob(
  connection: ConnectionOptions,
): Promise<Queue> {
  const queue = new Queue(M31_CRON_QUEUES.lateJoinWatchdog, { connection });
  await upsertRepeatingJob(
    queue,
    "tick",
    {},
    { repeat: { pattern: M31_JOB_SCHEDULES.lateJoinWatchdog, tz: "UTC" } },
  );
  return queue;
}

/** The every-minute Worker that ends open video visits: all while the video switch is off, else lapsed consent. */
export function registerM31VendorSwitchOffWorker(
  deps: VendorSwitchOffSweepDeps & { readonly connection: ConnectionOptions },
): Worker {
  const sweep = createVendorSwitchOffSweep(deps);
  return new Worker(
    M31_CRON_QUEUES.vendorSwitchOff,
    async () => {
      const result = await sweep();
      // Fail the job after every organization has had its turn, so anything left open raises the alert.
      if (result.failed > 0) throw new Error(`video visit close: ${result.failed} not closed`);
      return result;
    },
    {
      connection: deps.connection,
      concurrency: M31_QUEUE_PARAMS.vendorSwitchOff.concurrency,
    },
  );
}

/** Register the switch-off sweep's repeatable schedule; returns the Queue for the root to `close()`. */
export async function scheduleM31VendorSwitchOffJob(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(M31_CRON_QUEUES.vendorSwitchOff, { connection });
  await upsertRepeatingJob(
    queue,
    "tick",
    {},
    {
      repeat: { pattern: M31_JOB_SCHEDULES.vendorSwitchOff, tz: "UTC" },
      removeOnComplete: 100,
      removeOnFail: 500,
    },
  );
  return queue;
}

/** ADR-0107 D7 - the daily signature-request reminder Worker. */
export function registerM31SignatureReminderWorker(
  deps: SignatureReminderSweepDeps & { readonly connection: ConnectionOptions },
): Worker {
  return new Worker(
    M31_CRON_QUEUES.signatureReminder,
    async () => runSignatureReminderSweepOnce(deps),
    {
      connection: deps.connection,
      concurrency: M31_QUEUE_PARAMS.signatureReminder.concurrency,
    },
  );
}

/** ADR-0107 D7 - register the reminder's repeatable daily schedule; returns the Queue for the root to `close()`. */
export async function scheduleM31SignatureReminderJob(
  connection: ConnectionOptions,
): Promise<Queue> {
  const queue = new Queue(M31_CRON_QUEUES.signatureReminder, { connection });
  await upsertRepeatingJob(
    queue,
    "tick",
    {},
    { repeat: { pattern: M31_JOB_SCHEDULES.signatureReminder, tz: "UTC" } },
  );
  return queue;
}
