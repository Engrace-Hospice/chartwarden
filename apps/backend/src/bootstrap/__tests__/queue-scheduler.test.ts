// #1269 — every recurring job is registered with `upsertJobScheduler` under one id per (queue, job name), and a legacy
// `add({ repeat })` trigger an earlier deploy left in Redis is removed, never beside the scheduler (it would tick twice).
// The real-BullMQ behaviour is proven in `m36-integrity-jobs.live.test.ts`; this pins what the helper asks of the Queue.
import { describe, expect, it, vi } from "vitest";
import { type SchedulerQueue, repeatingSchedulerId, upsertRepeatingJob } from "../queue-scheduler";

interface Entry {
  readonly key: string;
  readonly name: string;
}

function fakeQueue(entries: readonly Entry[], upsertFails = false) {
  const calls: string[] = [];
  const upsertJobScheduler = vi.fn(async (..._args: unknown[]) => {
    calls.push("upsert");
    if (upsertFails) throw new Error("redis blip");
    return undefined;
  });
  const removeRepeatableByKey = vi.fn(async (key: string) => {
    calls.push(`remove:${key}`);
    return true;
  });
  const queue = {
    name: "m99-sweep",
    upsertJobScheduler,
    getRepeatableJobs: vi.fn(async () => entries),
    removeRepeatableByKey,
  } as unknown as SchedulerQueue;
  return { queue, calls, upsertJobScheduler, removeRepeatableByKey };
}

describe("upsertRepeatingJob", () => {
  it("upserts one scheduler per queue and job name, carrying the cadence and the job template", async () => {
    const { queue, upsertJobScheduler } = fakeQueue([]);

    await upsertRepeatingJob(
      queue,
      "scheduled",
      { tick: true },
      {
        repeat: { pattern: "*/5 * * * *", tz: "UTC" },
        attempts: 3,
        backoff: { type: "fixed", delay: 60_000 },
        removeOnComplete: true,
      },
    );

    expect(upsertJobScheduler).toHaveBeenCalledWith(
      "m99-sweep.scheduled",
      { pattern: "*/5 * * * *", tz: "UTC" },
      {
        name: "scheduled",
        data: { tick: true },
        opts: { attempts: 3, backoff: { type: "fixed", delay: 60_000 }, removeOnComplete: true },
      },
    );
    expect(repeatingSchedulerId("m99-sweep", "scheduled")).toBe("m99-sweep.scheduled");
  });

  it("names the scheduler after a `jobId` the caller gave (the old option identified the registration), and keeps it out of the template", async () => {
    const { queue, upsertJobScheduler } = fakeQueue([]);

    await upsertRepeatingJob(
      queue,
      "daily",
      {},
      { repeat: { pattern: "0 3 * * *" }, jobId: "m99-daily", attempts: 2 },
    );

    expect(upsertJobScheduler).toHaveBeenCalledWith(
      "m99-daily",
      { pattern: "0 3 * * *" },
      { name: "daily", data: {}, opts: { attempts: 2 } },
    );
  });

  it("passes an `every` interval through unchanged", async () => {
    const { queue, upsertJobScheduler } = fakeQueue([]);

    await upsertRepeatingJob(queue, "sweep", {}, { repeat: { every: 30_000 } });

    expect(upsertJobScheduler.mock.calls[0]?.[1]).toEqual({ every: 30_000 });
  });

  it("removes a legacy repeatable under the job name AFTER the upsert, and nothing else", async () => {
    const { queue, calls, removeRepeatableByKey } = fakeQueue([
      // what an earlier deploy left in Redis: `add({ repeat })` keys are `name:jobId:endDate:tz:pattern`
      { key: "scheduled::::*/5 * * * *", name: "scheduled" },
      { key: "scheduled::::*/10 * * * *", name: "scheduled" },
      // the scheduler this call upserts (BullMQ lists schedulers beside legacy repeatables)
      { key: "m99-sweep.scheduled", name: "scheduled" },
      // another job on the same queue
      { key: "other::::0 * * * *", name: "other" },
    ]);

    await upsertRepeatingJob(queue, "scheduled", {}, { repeat: { pattern: "*/5 * * * *" } });

    expect(calls).toEqual([
      "upsert",
      "remove:scheduled::::*/5 * * * *",
      "remove:scheduled::::*/10 * * * *",
    ]);
    expect(removeRepeatableByKey).toHaveBeenCalledTimes(2);
  });

  it("leaves a legacy trigger in place when the upsert fails (a failed boot never leaves zero schedules)", async () => {
    const { queue, removeRepeatableByKey } = fakeQueue(
      [{ key: "scheduled::::*/5 * * * *", name: "scheduled" }],
      true,
    );

    await expect(
      upsertRepeatingJob(queue, "scheduled", {}, { repeat: { pattern: "*/5 * * * *" } }),
    ).rejects.toThrow("redis blip");

    expect(removeRepeatableByKey).not.toHaveBeenCalled();
  });
});
