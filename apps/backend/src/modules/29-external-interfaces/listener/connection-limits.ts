// apps/backend/src/modules/29-external-interfaces/listener/connection-limits.ts — how many inbound MLLP connections a
// feed serves, and how many one peer address may hold or open (M29-T03, §4.11; spec §10 threat table). PURE: the caller
// asks `admit` when a connection arrives and `release` when it closes. One gate per feed.
//
// Limits and where each value comes from:
//   · maxConnections 16          — the spec's `MAX_CONCURRENT_CONNECTIONS_PER_FEED` (T-29.04, spec §4.11 floors).
//   · maxConnectionsPerIpPerMinute 100 — the spec's per-IP connection rate limit (threat table: platform floor 100/min).
//   · maxConnectionsPerIp 4      — NOT in the spec: a conservative choice. A partner's integration engine normally holds
//     one connection (a few if it pools); 4 leaves headroom while stopping one address from taking a feed's 16 slots.

export interface ListenerLimits {
  /** Concurrent connections one feed serves. */
  readonly maxConnections: number;
  /** Concurrent connections one peer address may hold on a feed. */
  readonly maxConnectionsPerIp: number;
  /** Connections one peer address may open on a feed in any 60 s. */
  readonly maxConnectionsPerIpPerMinute: number;
}

export const DEFAULT_LISTENER_LIMITS: ListenerLimits = {
  maxConnections: 16,
  maxConnectionsPerIp: 4,
  maxConnectionsPerIpPerMinute: 100,
};

export type ConnectionRefusal = "feed_capacity" | "per_ip_concurrent" | "per_ip_rate";

const RATE_WINDOW_MS = 60_000;
/** Above this many peers with recorded arrivals, expired ones are swept so a scan from many addresses cannot grow the map. */
const PRUNE_THRESHOLD = 1024;
const IPV4_MAPPED_PREFIX = "::ffff:";

/** One key per peer: the IPv4-mapped form of an address is the same peer as the plain one. */
export function normalizePeer(address: string | undefined): string {
  if (!address) return "unknown";
  const lower = address.toLowerCase();
  return lower.startsWith(IPV4_MAPPED_PREFIX) ? lower.slice(IPV4_MAPPED_PREFIX.length) : lower;
}

export class ConnectionGate {
  private readonly limits: ListenerLimits;
  private readonly clock: () => number;
  private readonly openByPeer = new Map<string, number>();
  private readonly arrivals = new Map<string, number[]>();
  private total = 0;

  constructor(limits: ListenerLimits = DEFAULT_LISTENER_LIMITS, clock: () => number = Date.now) {
    this.limits = limits;
    this.clock = clock;
  }

  /** Connections currently admitted and not yet released. */
  get open(): number {
    return this.total;
  }

  /** null = admitted (and counted: the caller MUST `release` it on close); otherwise why it was refused (not counted). */
  admit(address: string | undefined): ConnectionRefusal | null {
    const peer = normalizePeer(address);
    if (this.total >= this.limits.maxConnections) return "feed_capacity";
    if ((this.openByPeer.get(peer) ?? 0) >= this.limits.maxConnectionsPerIp) {
      return "per_ip_concurrent";
    }
    const now = this.clock();
    const recent = (this.arrivals.get(peer) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
    if (recent.length >= this.limits.maxConnectionsPerIpPerMinute) {
      this.arrivals.set(peer, recent);
      return "per_ip_rate";
    }
    this.arrivals.set(peer, [...recent, now]);
    this.openByPeer.set(peer, (this.openByPeer.get(peer) ?? 0) + 1);
    this.total += 1;
    if (this.arrivals.size > PRUNE_THRESHOLD) this.prune(now);
    return null;
  }

  release(address: string | undefined): void {
    const peer = normalizePeer(address);
    const held = this.openByPeer.get(peer) ?? 0;
    if (held <= 1) this.openByPeer.delete(peer);
    else this.openByPeer.set(peer, held - 1);
    if (held > 0) this.total -= 1;
  }

  private prune(now: number): void {
    for (const [peer, times] of this.arrivals) {
      if (!this.openByPeer.has(peer) && times.every((at) => now - at >= RATE_WINDOW_MS)) {
        this.arrivals.delete(peer);
      }
    }
  }
}
