// #1269 — every recurring job is registered with `upsertJobScheduler` under one stable id per (queue, job name).
// v5 repeatable metadata is migrated before a v6 deployment; the helper uses no removed repeatable APIs.
import { describe, expect, it, vi } from "vitest";
import { type SchedulerQueue, repeatingSchedulerId, upsertRepeatingJob } from "../queue-scheduler";

function fakeQueue(upsertFails = false) {
  const upsertJobScheduler = vi.fn(async (..._args: unknown[]) => {
    if (upsertFails) throw new Error("redis blip");
    return undefined;
  });
  const queue = {
    name: "m99-sweep",
    upsertJobScheduler,
  } as unknown as SchedulerQueue;
  return { queue, upsertJobScheduler };
}

describe("upsertRepeatingJob", () => {
  it("upserts one scheduler per queue and job name, carrying the cadence and the job template", async () => {
    const { queue, upsertJobScheduler } = fakeQueue();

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
    const { queue, upsertJobScheduler } = fakeQueue();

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
    const { queue, upsertJobScheduler } = fakeQueue();

    await upsertRepeatingJob(queue, "sweep", {}, { repeat: { every: 30_000 } });

    expect(upsertJobScheduler.mock.calls[0]?.[1]).toEqual({ every: 30_000 });
  });

  it("fails closed when Redis rejects the scheduler upsert", async () => {
    const { queue } = fakeQueue(true);

    await expect(
      upsertRepeatingJob(queue, "scheduled", {}, { repeat: { pattern: "*/5 * * * *" } }),
    ).rejects.toThrow("redis blip");
  });
});
