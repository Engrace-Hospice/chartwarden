import type { AttentionCounter } from "@chartwarden/messaging";
import type { IpuRnCoverageAttentionEpisode } from "@chartwarden/types";

export function projectRnCoverageEpisode(source: IpuRnCoverageAttentionEpisode | undefined): {
  readonly summary: string;
  readonly state: IpuRnCoverageAttentionEpisode["state"];
  readonly details: {
    readonly state: IpuRnCoverageAttentionEpisode["state"];
    readonly unitLabel: string | null;
    readonly firstObservedAt: string | null;
    readonly lastVerifiedAt: string | null;
    readonly resolvedAt: string | null;
    readonly lastKnownCoverage: IpuRnCoverageAttentionEpisode["lastKnownCoverage"];
  };
} {
  const state = source?.state ?? "unavailable";
  return {
    summary:
      state === "active"
        ? "RN coverage gap"
        : state === "resolved"
          ? "RN coverage restored"
          : "RN coverage status unavailable",
    state,
    details: {
      state,
      unitLabel: source?.unitLabel ?? null,
      firstObservedAt: source?.firstObservedAt ?? null,
      lastVerifiedAt: source?.lastVerifiedAt ?? null,
      resolvedAt: source?.resolvedAt ?? null,
      lastKnownCoverage: source?.lastKnownCoverage ?? null,
    },
  };
}

/**
 * Count unique, source-verified active RN episodes. If any visible episode cannot be verified, the
 * result is unavailable instead of a misleading partial count or zero.
 */
export function countVerifiedRnCoverageEpisodes(
  sourceAvailable: boolean,
  rows: readonly IpuRnCoverageAttentionEpisode[],
): AttentionCounter {
  if (!sourceAvailable) return { status: "unavailable", value: null, reason: "source_unavailable" };
  const unique = new Map<string, IpuRnCoverageAttentionEpisode>();
  for (const row of rows) {
    const existing = unique.get(row.episodeId);
    if (existing && (existing.unitId !== row.unitId || existing.state !== row.state)) {
      return { status: "unavailable", value: null, reason: "source_unavailable" };
    }
    unique.set(row.episodeId, row);
  }
  if ([...unique.values()].some((row) => row.state === "unavailable")) {
    return { status: "unavailable", value: null, reason: "source_unavailable" };
  }
  return {
    status: "available",
    value: [...unique.values()].filter((row) => row.state === "active").length,
  };
}
