// BullMQ recurring-job registration. Job Schedulers (`upsertJobScheduler`) are the supported schedule model.
// Legacy v5 repeatable metadata must be migrated and removed before any v6 process is deployed; see the BullMQ
// migration runbook. This module intentionally has no v5-only Redis compatibility calls.
import type { JobsOptions, Queue, RepeatOptions } from "bullmq";

/** What the helper needs of a `Queue` (so a test can hand it a small fake). */
export type SchedulerQueue = Pick<Queue, "name" | "upsertJobScheduler">;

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
 * Register a recurring job with `upsertJobScheduler` under a fixed id.
 *
 * Why not `queue.add(..., { repeat })`: BullMQ keeps the first-registered delayed job and its options, so a changed
 * attempts/backoff on an already-registered key never takes effect, and removing the API in v6 would strand it. An
 * upsert under a fixed id is idempotent (a re-boot keeps the pending tick's time) and replaces the options on every boot.
 *
 * The one-time v5-to-v6 rollout must remove legacy repeatable metadata before v6 starts. Runtime registration here
 * never reads or mutates that removed format. A queue carries one scheduler per stable scheduler id.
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
}
