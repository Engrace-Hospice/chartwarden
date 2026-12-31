// M10 §4.8 cron registration uses BullMQ Job Schedulers, under one stable id per queue. The BullMQ 5 bridge release
// removes legacy repeat metadata before the v6 runtime is introduced.
import { describe, expect, it, vi } from "vitest";

interface UpsertCall {
  queue: string;
  schedulerId: string;
  repeat: { pattern?: string };
  template: {
    name?: string;
    data?: unknown;
    opts?: {
      attempts?: number;
      backoff?: { type?: string; delay?: number };
      removeOnComplete?: boolean;
      removeOnFail?: boolean;
    };
  };
}
const upserts: UpsertCall[] = [];
const closed: string[] = [];
const failure = { upsertOn: null as string | null };
vi.mock("bullmq", () => ({
  Queue: class {
    constructor(public readonly name: string) {}
    async close() {
      closed.push(this.name);
    }
    async upsertJobScheduler(
      schedulerId: string,
      repeat: UpsertCall["repeat"],
      template: UpsertCall["template"],
    ) {
      if (failure.upsertOn === this.name) throw new Error("redis blip");
      upserts.push({ queue: this.name, schedulerId, repeat, template });
    }
  },
  Worker: class {},
}));

import { m10SchedulerId, scheduleM10Jobs } from "../src/modules/10-hope/jobs/cron-schedule";
import { M10_JOB_PARAMS, M10_JOB_SCHEDULES, M10_QUEUES } from "../src/modules/10-hope/jobs/index";

const reset = () => {
  upserts.length = 0;
  closed.length = 0;
  failure.upsertOn = null;
};

describe("scheduleM10Jobs", () => {
  it("upserts one scheduler per wired queue at its catalogued cadence", async () => {
    reset();

    await scheduleM10Jobs({});

    expect(upserts.map((u) => [u.queue, u.schedulerId, u.repeat.pattern])).toEqual([
      [
        M10_QUEUES.windows,
        m10SchedulerId(M10_QUEUES.windows),
        M10_JOB_SCHEDULES["hope-window-watchdog"],
      ],
      [M10_QUEUES.sfv, m10SchedulerId(M10_QUEUES.sfv), M10_JOB_SCHEDULES["sfv-watchdog"]],
      [
        M10_QUEUES.retention,
        m10SchedulerId(M10_QUEUES.retention),
        M10_JOB_SCHEDULES["hope-retention-scan"],
      ],
    ]);
  });

  it("registers the two watchdogs with attempts 1 and the retention scan with its catalogued attempts (the options a stored repeatable would have kept)", async () => {
    reset();

    await scheduleM10Jobs({});

    const optsOf = (queue: string) => upserts.find((u) => u.queue === queue)?.template.opts;
    expect(optsOf(M10_QUEUES.windows)).toMatchObject({
      attempts: 1,
      backoff: { type: "exponential", delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: false,
    });
    expect(optsOf(M10_QUEUES.sfv)).toMatchObject({ attempts: 1 });
    expect(optsOf(M10_QUEUES.retention)).toMatchObject({
      attempts: M10_JOB_PARAMS["hope-retention-scan"].attempts,
      backoff: { type: "exponential", delay: 120_000 },
    });
    // The template name stays the literal "scheduled": the workers do not dispatch on it, and renaming it would orphan
    // the repeatable already stored under that name.
    expect(upserts.map((u) => u.template.name)).toEqual(["scheduled", "scheduled", "scheduled"]);
  });

  it("uses the same scheduler ids across repeated registration", async () => {
    reset();

    await scheduleM10Jobs({});
    const firstIds = upserts.map((u) => [u.queue, u.schedulerId]);
    upserts.length = 0;
    await scheduleM10Jobs({});
    expect(upserts.map((u) => [u.queue, u.schedulerId])).toEqual(firstIds);
  });

  it("closes the queues it opened when an upsert fails", async () => {
    reset();
    failure.upsertOn = M10_QUEUES.sfv;

    await expect(scheduleM10Jobs({})).rejects.toThrow("redis blip");

    expect(closed).toEqual([M10_QUEUES.windows, M10_QUEUES.sfv]);
  });
});
