// #1238 — the three ops-alert webhook senders (platform-ops notice, DLQ promotion, security alert) on a REAL SOCKET, against a peer that
// closes a reused keep-alive connection after it read the request and before it answered (`_loopback-reset-peer.ts`).
//
// WHY. Bun 1.3.5's `fetch` (production's runtime) silently re-sends a POST when a reused keep-alive socket is closed by the peer before
// any answer, so one alert could reach the receiver twice from one attempt. `keepalive: false` opens a fresh connection per request.
// See outbound-claims-wire.test.ts for the same proof on the claims senders and for the control that pins the hazard on Bun 1.3.5.
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:outbound-wire:bun`).
// NOT VENDOR-VERIFIED: the peer is OUR double, the receiver host is fictional and every identifier is synthetic.
import type { SecurityAlert } from "@chartwarden/audit";
import { afterEach, describe, expect, it } from "vitest";
import { buildDlqPromotionSink } from "../src/bootstrap/dlq-alerts";
import { buildPlatformOpsNoticeSink } from "../src/bootstrap/platform-ops-notices";
import { buildSecurityAlertSink } from "../src/bootstrap/security-alert-sink";
import { type ResetPeer, loopbackFetch, settle, startResetPeer } from "./_loopback-reset-peer";

const RECEIVER_HOST = "ops-receiver.example.test";
const WEBHOOK_URL = `https://${RECEIVER_HOST}/hook`;
const quietLog = (): void => undefined;

const SECURITY_ALERT: SecurityAlert = {
  kind: "security_alert",
  rulesVersion: "test",
  runbook: "docs/runbooks/security-alert-review.md#access.break_glass_invoked",
  ruleId: "access.break_glass_invoked",
  title: "Emergency (break-glass) access was invoked",
  severity: "critical",
  lane: "org",
  controls: ["CW-MON-01"],
  organizationId: "00000000-0000-4000-8000-0000000000a1",
  subject: { kind: "event", ref: "00000000-0000-4000-8000-0000000000e1" },
  count: 1,
  windowFrom: "2026-11-26T11:30:00.000Z",
  windowTo: "2026-11-26T11:30:00.000Z",
  sampleEventIds: ["00000000-0000-4000-8000-0000000000e1"],
  fingerprint: "0123456789abcdef0123456789abcdef",
};

interface SenderCase {
  readonly name: string;
  /** Hands the sender its webhook over the given fetch and sends one alert. */
  readonly send: (fetchImpl: typeof fetch) => Promise<unknown>;
}

const SENDERS: readonly SenderCase[] = [
  {
    name: "platform-ops notice (POST webhook, fire and forget)",
    send: async (fetchImpl) =>
      buildPlatformOpsNoticeSink({ webhookUrl: WEBHOOK_URL, fetchImpl, log: quietLog })({
        kind: "wire.check",
        summary: "Synthetic notice",
        details: {},
        correlationId: "wire-correlation-1",
      }),
  },
  {
    name: "DLQ promotion (POST webhook, fire and forget)",
    send: async (fetchImpl) =>
      buildDlqPromotionSink({ webhookUrl: WEBHOOK_URL, fetchImpl, log: quietLog })({
        source: "wire.queue",
        error: "synthetic failure",
        occurredAt: "2026-01-01T00:00:00.000Z",
      }),
  },
  {
    name: "security alert (POST webhook, awaited)",
    send: async (fetchImpl) => {
      const status = await buildSecurityAlertSink({
        webhookUrl: WEBHOOK_URL,
        fetchImpl,
        log: quietLog,
      })(SECURITY_ALERT);
      // The reset reaches the caller as a failed delivery, never as a delivered one.
      expect(status).toBe("failed");
    },
  },
];

describe("ops-alert webhooks on a real socket: a reset reused connection reaches the peer once (#1238)", () => {
  let peer: ResetPeer | undefined;
  afterEach(async () => {
    await peer?.stop();
    peer = undefined;
  });

  it.each(SENDERS)("$name", async ({ send }) => {
    peer = await startResetPeer(() => ({ kind: "reset" }));
    await peer.warm();
    const net = loopbackFetch({ [RECEIVER_HOST]: peer.port });

    await send(net.fetch);
    await settle();

    expect(net.unrouted).toEqual([]);
    expect(net.sent).toHaveLength(1);
    expect(net.sent.every((s) => s.method === "POST" && s.keepalive === false)).toBe(true);
    const arrivals = peer.to("/hook");
    expect(arrivals).toHaveLength(1);
    // Bun honours `keepalive: false` with a connection of its own: it must not have ridden the pooled warm-up socket.
    if (process.versions.bun) expect(arrivals[0]?.connection).not.toBe(peer.warmConnection());
  });
});
