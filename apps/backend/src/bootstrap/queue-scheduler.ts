// BullMQ recurring-job registration (#1269, stage 1 of the BullMQ 6 migration). BullMQ 6 removes the legacy
// repeatable-job API (`queue.add(name, data, { repeat })`, `getRepeatableJobs`, `removeRepeatableByKey`); a Job
// Scheduler (`upsertJobScheduler`) is its replacement and is already available on BullMQ 5. Every cron/interval
// registration goes through `upsertRepeatingJob`, so the scheduler id, the idempotent upsert and the removal of the
// legacy trigger an earlier deploy left in Redis are decided in one place.
import type { JobsOptions, Queue, RepeatOptions } from "bullmq";

/** What the helper needs of a `Queue` (so a test can hand it a small fake). */
export type SchedulerQueue = Pick<
  Queue,
  "name" | "upsertJobScheduler" | "getRepeatableJobs" | "removeRepeatableByKey"
>;

/** The options of the old `queue.add(name, data, { repeat, ...jobOptions })` call: `repeat` is the cadence, the rest
 * is the job template every tick copies. `delay` is refused by the type (a scheduler sets it). `jobId`, which the old
 * call used to tell two repeatables apart, now names the scheduler instead of any one tick. */
export type RepeatingJobOptions = Omit<JobsOptions, "repeat" | "delay"> & {
  readonly repeat: Omit<RepeatOptions, "key">;
};

/** The default scheduler id: one per (queue, job name). The job name stays what the old `add` used: the workers may
 * dispatch on it, and a legacy trigger is recognised (and removed) by it. */
export const repeatingSchedulerId = (queueName: string, jobName: string): string =>
  `${queueName}.${jobName}`;

/**
 * Register a recurring job: `upsertJobScheduler` under a fixed id, then drop any legacy repeatable under the same
 * job name.
 *
 * Why not `queue.add(..., { repeat })`: BullMQ keeps the first-registered delayed job and its options, so a changed
 * attempts/backoff on an already-registered key never takes effect, and removing the API in v6 would strand it. An
 * upsert under a fixed id is idempotent (a re-boot keeps the pending tick's time) and replaces the options on every boot.
 *
 * A legacy trigger beside the scheduler would run every tick twice, so each legacy trigger under the job name is
 * removed AFTER the upsert succeeded (a failed upsert leaves the legacy trigger, never zero schedules). During a
 * rolling deploy an old replica that still registers the legacy trigger can re-create it until a new replica next
 * boots: a transient double tick, which these idempotent sweeps absorb. A queue carries ONE schedule per job name.
 *
 * Differences from the legacy `add` that are accepted, not hidden:
 *  - an upsert recomputes a cron's next slot from now, so a tick already overdue at boot (the backend was down across
 *    its slot) is skipped to the next slot instead of running at once;
 *  - an `every` schedule's first tick is due at registration (once, on the first boot after the migration) where the
 *    legacy one waited for the next interval;
 *  - rolling back to a release that still calls `add({ repeat })` re-creates the legacy trigger, so each tick runs twice
 *    until a release with this helper next boots.
 */
export async function upsertRepeatingJob(
  queue: SchedulerQueue,
  name: string,
  data: unknown,
  { repeat, jobId, ...template }: RepeatingJobOptions,
): Promise<void> {
  const schedulerId = jobId ?? repeatingSchedulerId(queue.name, name);
  await queue.upsertJobScheduler(schedulerId, repeat, { name, data, opts: template });
  await removeLegacyRepeatables(queue, name, schedulerId);
}

// ponytail: the legacy-trigger cleanup is the only user of the APIs BullMQ 6 removes; delete it (and the two Pick keys
// above) in the BullMQ 6 bump, once every environment has booted this release.
async function removeLegacyRepeatables(
  queue: SchedulerQueue,
  name: string,
  schedulerId: string,
): Promise<void> {
  // BullMQ lists schedulers beside legacy repeatables, so the scheduler's own key is excluded.
  for (const entry of await queue.getRepeatableJobs()) {
    if (entry.name === name && entry.key !== schedulerId) {
      await queue.removeRepeatableByKey(entry.key);
    }
  }
}
