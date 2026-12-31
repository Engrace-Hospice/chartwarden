// #1238 — the Daily.co telehealth sender (recording start/stop and participant-token POSTs) on a REAL SOCKET, against a peer that closes a
// reused keep-alive connection after it read the request and before it answered (`_loopback-reset-peer.ts`).
//
// WHY. Bun 1.3.5's `fetch` (production's runtime) silently re-sends a POST when a reused keep-alive socket is closed by the peer before
// any answer, so one attempt could start a recording twice. `keepalive: false` opens a fresh connection per request. See
// outbound-claims-wire.test.ts for the same proof on the claims senders and for the control that pins the hazard on Bun 1.3.5.
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:outbound-wire:bun`).
// NOT VENDOR-VERIFIED: the peer is OUR double and every body it serves is invented.
import { DailyCoTelehealthProvider } from "@chartwarden/telehealth-client";
import { afterEach, describe, expect, it } from "vitest";
import { type ResetPeer, loopbackFetch, settle, startResetPeer } from "./_loopback-reset-peer";

const DAILY_HOST = "api.daily.co";

interface SenderCase {
  readonly name: string;
  /** Path fragment of the one request whose single arrival is asserted. */
  readonly target: string;
  readonly send: (provider: DailyCoTelehealthProvider) => Promise<unknown>;
}

const SENDERS: readonly SenderCase[] = [
  {
    name: "start recording (POST /rooms/<room>/recordings/start)",
    target: "/recordings/start",
    send: (provider) => provider.startRecording("tlh_wire_room"),
  },
  {
    name: "stop recording (POST /rooms/<room>/recordings/<id>/stop)",
    target: "/stop",
    send: (provider) => provider.stopRecording("tlh_wire_room", "wire-recording-1"),
  },
  {
    name: "participant token (POST /meeting-tokens)",
    target: "/meeting-tokens",
    send: (provider) =>
      provider.mintParticipantToken({
        vendorRoomId: "tlh_wire_room",
        participantKind: "patient",
        ttlSeconds: 1_800,
      }),
  },
];

describe("Daily.co sender on a real socket: a reset reused connection reaches the peer once (#1238)", () => {
  const stops: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });
  const peerFor = async (): Promise<ResetPeer> => {
    const peer = await startResetPeer(() => ({ kind: "reset" }));
    stops.push(() => peer.stop());
    return peer;
  };

  it.each(SENDERS)("$name", async ({ target, send }) => {
    const peer = await peerFor();
    await peer.warm();
    const net = loopbackFetch({ [DAILY_HOST]: peer.port });
    const provider = new DailyCoTelehealthProvider({
      endpoint: `https://${DAILY_HOST}/v1`,
      apiKey: "wire-api-key-not-real",
      roomNameSecret: "wire-room-secret-not-real",
      webhookSecret: "wire-webhook-secret-not-real",
      now: () => "2026-01-01T00:00:00.000Z",
      fetchImpl: net.fetch as never,
    });

    // The reset reaches the caller as a failure (a retryable degraded error), never as an accepted send.
    await expect(send(provider)).rejects.toBeDefined();
    await settle();

    expect(net.unrouted).toEqual([]);
    expect(net.sent).toHaveLength(1);
    expect(net.sent.every((s) => s.method === "POST" && s.keepalive === false)).toBe(true);
    const arrivals = peer.to(target);
    expect(arrivals).toHaveLength(1);
    // Bun honours `keepalive: false` with a connection of its own: it must not have ridden the pooled warm-up socket.
    if (process.versions.bun) expect(arrivals[0]?.connection).not.toBe(peer.warmConnection());
  });
});
