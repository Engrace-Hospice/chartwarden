import type { IpuRnCoverageAttentionEpisode } from "@chartwarden/types";
import { describe, expect, it } from "vitest";
import {
  countVerifiedRnCoverageEpisodes,
  projectRnCoverageEpisode,
} from "../src/modules/36-messaging/rn-coverage-attention";

const active: IpuRnCoverageAttentionEpisode = {
  episodeId: "episode-1",
  unitId: "unit-1",
  unitLabel: "IPU North",
  state: "active",
  lastKnownCoverage: "uncovered",
  firstObservedAt: "2026-12-18T10:00:00.000Z",
  lastVerifiedAt: "2026-12-18T10:05:00.000Z",
  resolvedAt: null,
};

describe("M36 RN coverage lifecycle projection", () => {
  it("projects current verified active and confirmed resolved states with their source times", () => {
    expect(projectRnCoverageEpisode(active)).toMatchObject({
      summary: "RN coverage gap",
      state: "active",
      details: { unitLabel: "IPU North", lastKnownCoverage: "uncovered" },
    });
    expect(
      projectRnCoverageEpisode({
        ...active,
        state: "resolved",
        lastKnownCoverage: "recovered",
        resolvedAt: "2026-12-18T10:10:00.000Z",
      }),
    ).toMatchObject({
      summary: "RN coverage restored",
      state: "resolved",
      details: { resolvedAt: "2026-12-18T10:10:00.000Z", lastKnownCoverage: "recovered" },
    });
  });

  it("represents source unavailability without implying resolution or current uncovered evidence", () => {
    expect(projectRnCoverageEpisode(undefined)).toMatchObject({
      summary: "RN coverage status unavailable",
      state: "unavailable",
      details: { firstObservedAt: null, lastKnownCoverage: null },
    });
    expect(projectRnCoverageEpisode({ ...active, state: "unavailable" })).toMatchObject({
      state: "unavailable",
      details: { lastKnownCoverage: "uncovered" },
    });
  });

  it("counts one episode regardless of repeated notifications and does not turn unavailable into zero", () => {
    expect(
      countVerifiedRnCoverageEpisodes(
        true,
        Array.from({ length: 48 }, () => active),
      ),
    ).toEqual({
      status: "available",
      value: 1,
    });
    expect(countVerifiedRnCoverageEpisodes(true, [{ ...active, state: "resolved" }])).toEqual({
      status: "available",
      value: 0,
    });
    expect(countVerifiedRnCoverageEpisodes(true, [{ ...active, state: "unavailable" }])).toEqual({
      status: "unavailable",
      value: null,
      reason: "source_unavailable",
    });
    expect(countVerifiedRnCoverageEpisodes(false, [])).toEqual({
      status: "unavailable",
      value: null,
      reason: "source_unavailable",
    });
  });
});
