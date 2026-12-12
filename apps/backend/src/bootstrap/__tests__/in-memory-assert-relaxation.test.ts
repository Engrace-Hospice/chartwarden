// A production boot that continues past standing in-memory bindings (CHARTWARDEN_INMEM_ASSERT=warn) says so loudly and
// leaves one critical audit row carrying the written reason, like the other boot-time relaxations (mfa-relaxation.test.ts).
import { describe, expect, it } from "vitest";
import {
  INMEM_ASSERT_RELAXED_EVENT,
  recordInMemoryAssertRelaxation,
} from "../in-memory-assert-relaxation";

type Env = {
  NODE_ENV?: string;
  CHARTWARDEN_INMEM_ASSERT?: string;
  CHARTWARDEN_INMEM_ASSERT_REASON?: string;
};

const build = (overrides: { tolerated?: number; env?: Env; failAudit?: boolean }) => {
  const events: Record<string, unknown>[] = [];
  const logs: { level: "warn" | "error"; context: Record<string, unknown>; message: string }[] = [];
  const run = () =>
    recordInMemoryAssertRelaxation({
      tolerated: overrides.tolerated ?? 2,
      env: overrides.env ?? {},
      processRole: "api",
      audit: async (event) => {
        if (overrides.failAudit) throw new Error("audit writer down");
        events.push(event as unknown as Record<string, unknown>);
      },
      log: {
        warn: (context, message) => logs.push({ level: "warn", context, message }),
        error: (context, message) => logs.push({ level: "error", context, message }),
      },
    });
  return { run, events, logs };
};

const RELAXED: Env = {
  NODE_ENV: "production",
  CHARTWARDEN_INMEM_ASSERT: "warn",
  CHARTWARDEN_INMEM_ASSERT_REASON: "  CHG-0002 attestation challenge store is per-process  ",
};

describe("recordInMemoryAssertRelaxation", () => {
  it("names the event under the platform namespace", () => {
    expect(INMEM_ASSERT_RELAXED_EVENT).toBe("platform.in_memory_assertion_relaxed");
  });

  it("writes nothing and says nothing when no binding was tolerated", async () => {
    const { run, events, logs } = build({ tolerated: 0, env: RELAXED });
    await run();
    expect(events).toEqual([]);
    expect(logs).toEqual([]);
  });

  it.each([
    ["enforcing in production", { NODE_ENV: "production", CHARTWARDEN_INMEM_ASSERT: "enforce" }],
    ["unset in production (enforces)", { NODE_ENV: "production" }],
    ["warn outside production (the development default)", { NODE_ENV: "development" }],
    ["an explicit warn outside production", { NODE_ENV: "test", CHARTWARDEN_INMEM_ASSERT: "warn" }],
  ])("writes nothing while %s", async (_label, env) => {
    const { run, events, logs } = build({ env });
    await run();
    expect(events).toEqual([]);
    expect(logs).toEqual([]);
  });

  it("a relaxed production boot warns and writes ONE critical row carrying the reason and the count", async () => {
    const { run, events, logs } = build({ env: RELAXED, tolerated: 3 });
    await run();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "platform.in_memory_assertion_relaxed",
      resourceKind: "boot_assertion",
      outcome: "success",
      severity: "critical",
      retentionClass: "compliance",
      context: {
        reason: "CHG-0002 attestation challenge store is per-process",
        bindings: 3,
        processRole: "api",
        nodeEnv: "production",
      },
    });
    expect(logs.map((l) => l.level)).toEqual(["warn"]);
  });

  it("reads the flag the way the assertion does (case and whitespace do not hide it)", async () => {
    const { run, events } = build({ env: { ...RELAXED, CHARTWARDEN_INMEM_ASSERT: " Warn " } });
    await run();
    expect(events).toHaveLength(1);
  });

  it("a failed audit write refuses the boot, so the relaxation is never unrecorded", async () => {
    const { run, logs } = build({ env: RELAXED, failAudit: true });
    await expect(run()).rejects.toThrow(/relaxation unaudited/);
    expect(logs.map((l) => l.level)).toEqual(["warn", "error"]);
  });
});
