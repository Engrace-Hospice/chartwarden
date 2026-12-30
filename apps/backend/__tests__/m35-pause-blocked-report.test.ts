import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PauseBlockedEvent } from "../src/modules/35-subscription/billing-runtime/jobs";
import {
  forgetBlocked,
  forgetBlockedOutside,
  reportBlockedPause,
} from "../src/modules/35-subscription/billing-runtime/pause-blocked-report";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-01-15T00:00:00Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);

const blocked = (subscriptionId: string, organizationId = "org-1"): PauseBlockedEvent => ({
  organizationId,
  subscriptionId,
  olderLiveSubscriptionId: "sub-older",
  trigger: "lapsed_pause",
});

describe("m35 blocked-pause report", () => {
  const log = vi.fn();
  const onPauseBlocked = vi.fn();
  const sinks = { log, onPauseBlocked };
  const reported = () => onPauseBlocked.mock.calls.map(([event]) => event.subscriptionId);

  beforeEach(() => {
    forgetBlockedOutside(new Set()); // the gate is module state
    log.mockReset();
    onPauseBlocked.mockReset();
  });

  it("logs and alerts once, then again only after a day", () => {
    reportBlockedPause(sinks, blocked("sub-1"), NOW);
    reportBlockedPause(sinks, blocked("sub-1"), later(DAY_MS - 1));
    expect(reported()).toEqual(["sub-1"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[1]).toEqual({ organizationId: "org-1", subscriptionId: "sub-1" });

    reportBlockedPause(sinks, blocked("sub-1"), later(DAY_MS));
    expect(reported()).toEqual(["sub-1", "sub-1"]);
  });

  it("forgetBlocked lets that organization report again, and no other", () => {
    reportBlockedPause(sinks, blocked("sub-1"), NOW);
    reportBlockedPause(sinks, blocked("sub-2", "org-2"), NOW);

    forgetBlocked("org-1");
    reportBlockedPause(sinks, blocked("sub-1"), NOW);
    reportBlockedPause(sinks, blocked("sub-2", "org-2"), NOW);

    expect(reported()).toEqual(["sub-1", "sub-2", "sub-1"]);
  });

  it("forgetBlocked keeps the report of the subscription that is still blocked", () => {
    reportBlockedPause(sinks, blocked("sub-1"), NOW);

    forgetBlocked("org-1", "sub-1");
    reportBlockedPause(sinks, blocked("sub-1"), NOW);

    expect(reported()).toEqual(["sub-1"]);
  });

  it("forgets a subscription once another of its organization is the blocked one", () => {
    reportBlockedPause(sinks, blocked("sub-1"), NOW);
    reportBlockedPause(sinks, blocked("sub-2"), NOW);
    reportBlockedPause(sinks, blocked("sub-1"), NOW);

    expect(reported()).toEqual(["sub-1", "sub-2", "sub-1"]);
  });

  it("forgetBlockedOutside forgets only the organizations the sweep did not visit", () => {
    reportBlockedPause(sinks, blocked("sub-1"), NOW);
    reportBlockedPause(sinks, blocked("sub-2", "org-2"), NOW);

    forgetBlockedOutside(new Set(["org-1"]));
    reportBlockedPause(sinks, blocked("sub-1"), NOW);
    reportBlockedPause(sinks, blocked("sub-2", "org-2"), NOW);

    expect(reported()).toEqual(["sub-1", "sub-2", "sub-2"]);
  });

  it("logs a failing alert sink under `err` and does not throw", () => {
    const err = new Error("sink down");
    onPauseBlocked.mockImplementationOnce(() => {
      throw err;
    });

    expect(() => reportBlockedPause(sinks, blocked("sub-1"), NOW)).not.toThrow();
    expect(log).toHaveBeenLastCalledWith("m35 blocked-pause alert failed", {
      organizationId: "org-1",
      subscriptionId: "sub-1",
      err,
    });
  });
});
