// @chartwarden/reporting — `withReportSession` UNIT TESTS (M33 §8.1.2 / D3 / D14).
//
// The wrapper every M33 read goes through. Pure over two injected ports (the M1 `read_replica_session` helper and
// the lag gate), so the suite uses recording fakes and no database. It pins:
//   1. THE SESSION REQUEST — the RLS scope (`orgId`), the read-only flag and the tier's `statement_timeout`
//      (5s tile / 30s export / 300s scheduled) reach the port, and the caller's `fn` runs inside the port's session.
//   2. FAIL-CLOSED SCOPE — an empty `orgId` is refused before any port is touched (an unset `app.org_id` returns
//      zero rows by construction, so a missing scope is a bug, not an empty result).
//   3. THE D14 GATE — a breached replica (lag strictly over the threshold, or the breaker open) never runs `fn`:
//      the cache fallback is served when the caller has one, else `DegradedError("report-replica", …)`.
//   4. NO SWALLOWING — an error from `fn`, the fallback or the lag probe reaches the caller.
import {
  type ReadReplicaSessionPort,
  type ReplicaLagGatePort,
  type ReplicaLagGateReading,
  type ReplicaSessionRequest,
  type ReportSessionTier,
  withReportSession,
} from "@chartwarden/reporting";
import { DegradedError } from "@chartwarden/types";
import { describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-0000-0000-0000000000aa";
const DEFAULT_THRESHOLD_SECONDS = 600;

/** The handle the fake replica session hands `fn` (opaque to the wrapper). */
const DB = { handle: "replica-tx" } as never;

function replicaPort(): { port: ReadReplicaSessionPort; requests: ReplicaSessionRequest[] } {
  const requests: ReplicaSessionRequest[] = [];
  const port: ReadReplicaSessionPort = {
    withSession: async (req, fn) => {
      requests.push(req);
      return fn(DB);
    },
  };
  return { port, requests };
}

function lagGate(reading: ReplicaLagGateReading): ReplicaLagGatePort {
  return { read: async () => reading };
}

const HEALTHY: ReplicaLagGateReading = { lagSeconds: 3, breakerOpen: false };

describe("withReportSession — the session request", () => {
  it.each<[ReportSessionTier, number]>([
    ["tile", 5_000],
    ["export", 30_000],
    ["scheduled", 300_000],
  ])(
    "opens a read-only session scoped to the org with the %s tier's %i ms statement_timeout",
    async (tier, timeoutMs) => {
      const { port, requests } = replicaPort();

      await withReportSession({ orgId: ORG, tier }, { replica: port }, async () => "rows");

      expect(requests).toEqual([{ orgId: ORG, statementTimeoutMs: timeoutMs, readOnly: true }]);
    },
  );

  it("runs fn against the handle the replica session provides and returns its result", async () => {
    const { port } = replicaPort();
    const fn = vi.fn(async (db: unknown) => ({ seen: db }));

    const result = await withReportSession({ orgId: ORG, tier: "tile" }, { replica: port }, fn);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ seen: DB });
  });

  it("reads the replica without a gate when no lag port is bound", async () => {
    const { port, requests } = replicaPort();
    const onDegradedFallback = vi.fn(async () => "cache");

    const result = await withReportSession(
      { orgId: ORG, tier: "tile", onDegradedFallback },
      { replica: port },
      async () => "replica",
    );

    expect(result).toBe("replica");
    expect(requests).toHaveLength(1);
    expect(onDegradedFallback).not.toHaveBeenCalled();
  });
});

describe("withReportSession — fail-closed scope", () => {
  it("refuses an empty orgId before it reads the lag gate or opens a session", async () => {
    const { port, requests } = replicaPort();
    const lag = { read: vi.fn(async () => HEALTHY) };
    const fn = vi.fn(async () => "rows");

    await expect(
      withReportSession({ orgId: "", tier: "tile" }, { replica: port, lag }, fn),
    ).rejects.toMatchObject({ name: "ReportSessionScopeMissing" });

    expect(lag.read).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    expect(fn).not.toHaveBeenCalled();
  });

  it("does not serve the cache fallback for an empty orgId", async () => {
    const { port } = replicaPort();
    const onDegradedFallback = vi.fn(async () => "cache");

    await expect(
      withReportSession(
        { orgId: "", tier: "tile", onDegradedFallback },
        { replica: port, lag: lagGate({ lagSeconds: 9_999, breakerOpen: true }) },
        async () => "rows",
      ),
    ).rejects.toMatchObject({ name: "ReportSessionScopeMissing" });

    expect(onDegradedFallback).not.toHaveBeenCalled();
  });
});

describe("withReportSession — the D14 lag gate", () => {
  it("reads the replica when the lag is under the threshold and never consults the fallback", async () => {
    const { port, requests } = replicaPort();
    const onDegradedFallback = vi.fn(async () => "cache");

    const result = await withReportSession(
      { orgId: ORG, tier: "tile", onDegradedFallback },
      { replica: port, lag: lagGate(HEALTHY) },
      async () => "replica",
    );

    expect(result).toBe("replica");
    expect(requests).toHaveLength(1);
    expect(onDegradedFallback).not.toHaveBeenCalled();
  });

  it("treats a lag exactly at the default threshold as healthy (the breach is strictly over)", async () => {
    const { port, requests } = replicaPort();

    const result = await withReportSession(
      { orgId: ORG, tier: "tile", onDegradedFallback: async () => "cache" },
      {
        replica: port,
        lag: lagGate({ lagSeconds: DEFAULT_THRESHOLD_SECONDS, breakerOpen: false }),
      },
      async () => "replica",
    );

    expect(result).toBe("replica");
    expect(requests).toHaveLength(1);
  });

  it("serves the fallback and never runs fn or opens a session when the lag is over the default threshold", async () => {
    const { port, requests } = replicaPort();
    const fn = vi.fn(async () => "replica");
    const onDegradedFallback = vi.fn(async () => "cache");

    const result = await withReportSession(
      { orgId: ORG, tier: "tile", onDegradedFallback },
      {
        replica: port,
        lag: lagGate({ lagSeconds: DEFAULT_THRESHOLD_SECONDS + 1, breakerOpen: false }),
      },
      fn,
    );

    expect(result).toBe("cache");
    expect(onDegradedFallback).toHaveBeenCalledTimes(1);
    expect(fn).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it("throws DegradedError('report-replica') naming the lag and the threshold when it is breached and there is no fallback", async () => {
    const { port, requests } = replicaPort();
    const fn = vi.fn(async () => "replica");

    const failure = await withReportSession(
      { orgId: ORG, tier: "export" },
      { replica: port, lag: lagGate({ lagSeconds: 601, breakerOpen: false }) },
      fn,
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DegradedError);
    expect((failure as DegradedError).code).toBe("DEGRADED");
    expect((failure as DegradedError).message).toBe(
      "report-replica: read replica lag 601s exceeds 600s and no cache fallback is available",
    );
    expect(fn).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it("treats an open breaker as breached even when the sampled lag is zero (fallback served)", async () => {
    const { port, requests } = replicaPort();
    const fn = vi.fn(async () => "replica");

    const result = await withReportSession(
      { orgId: ORG, tier: "tile", onDegradedFallback: async () => "cache" },
      { replica: port, lag: lagGate({ lagSeconds: 0, breakerOpen: true }) },
      fn,
    );

    expect(result).toBe("cache");
    expect(fn).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it("treats an open breaker as breached with no fallback (degrades)", async () => {
    const { port, requests } = replicaPort();

    await expect(
      withReportSession(
        { orgId: ORG, tier: "scheduled" },
        { replica: port, lag: lagGate({ lagSeconds: 0, breakerOpen: true }) },
        async () => "replica",
      ),
    ).rejects.toBeInstanceOf(DegradedError);

    expect(requests).toHaveLength(0);
  });

  it("honours a lower custom threshold: a lag the default would accept now degrades, and the message names it", async () => {
    const { port } = replicaPort();

    await expect(
      withReportSession(
        { orgId: ORG, tier: "tile", lagThresholdSeconds: 30 },
        { replica: port, lag: lagGate({ lagSeconds: 31, breakerOpen: false }) },
        async () => "replica",
      ),
    ).rejects.toThrow("read replica lag 31s exceeds 30s");
  });

  it("honours a higher custom threshold: a lag the default would refuse is still read from the replica", async () => {
    const { port, requests } = replicaPort();

    const result = await withReportSession(
      { orgId: ORG, tier: "tile", lagThresholdSeconds: 900 },
      { replica: port, lag: lagGate({ lagSeconds: 800, breakerOpen: false }) },
      async () => "replica",
    );

    expect(result).toBe("replica");
    expect(requests).toHaveLength(1);
  });
});

describe("withReportSession — errors are never swallowed", () => {
  it("propagates an error thrown by fn and does not serve the fallback in its place", async () => {
    const { port } = replicaPort();
    const onDegradedFallback = vi.fn(async () => "cache");
    const boom = new Error("canceling statement due to statement timeout");

    await expect(
      withReportSession(
        { orgId: ORG, tier: "tile", onDegradedFallback },
        { replica: port, lag: lagGate(HEALTHY) },
        async () => {
          throw boom;
        },
      ),
    ).rejects.toBe(boom);

    expect(onDegradedFallback).not.toHaveBeenCalled();
  });

  it("propagates an error thrown by the fallback", async () => {
    const { port } = replicaPort();
    const boom = new Error("valkey unavailable");

    await expect(
      withReportSession(
        {
          orgId: ORG,
          tier: "tile",
          onDegradedFallback: async () => {
            throw boom;
          },
        },
        { replica: port, lag: lagGate({ lagSeconds: 0, breakerOpen: true }) },
        async () => "replica",
      ),
    ).rejects.toBe(boom);
  });

  it("does not fall through to the replica when the lag probe itself fails", async () => {
    const { port, requests } = replicaPort();
    const boom = new Error("lag probe unavailable");
    const fn = vi.fn(async () => "replica");

    await expect(
      withReportSession(
        { orgId: ORG, tier: "tile", onDegradedFallback: async () => "cache" },
        {
          replica: port,
          lag: {
            read: async () => {
              throw boom;
            },
          },
        },
        fn,
      ),
    ).rejects.toBe(boom);

    expect(fn).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it("propagates an error from opening the replica session itself", async () => {
    const boom = new Error("replica and primary both down");
    const port: ReadReplicaSessionPort = {
      withSession: async () => {
        throw boom;
      },
    };

    await expect(
      withReportSession({ orgId: ORG, tier: "tile" }, { replica: port }, async () => "rows"),
    ).rejects.toBe(boom);
  });
});
