// #1238 — the M20 ops-page webhook sender (`createWebhookOpsPager`) on a REAL SOCKET, against a peer that closes a reused keep-alive
// connection after it read the request and before it answered (`_loopback-reset-peer.ts`).
//
// WHY. Bun 1.3.5's `fetch` (production's runtime) silently re-sends a POST when a reused keep-alive socket is closed by the peer before
// any answer, so one page could reach the receiver twice from one attempt. `keepalive: false` opens a fresh connection per request.
// See outbound-claims-wire.test.ts for the same proof on the claims senders and for the control that pins the hazard on Bun 1.3.5.
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:outbound-wire:bun`).
// NOT VENDOR-VERIFIED: the peer is OUR double and the receiver host is fictional.
import { afterEach, describe, expect, it } from "vitest";
import { createWebhookOpsPager } from "../src/modules/20-field-safety/jobs/terminus-port";
import { type ResetPeer, loopbackFetch, settle, startResetPeer } from "./_loopback-reset-peer";

const RECEIVER_HOST = "ops-receiver.example.test";

describe("ops-page webhook on a real socket: a reset reused connection reaches the peer once (#1238)", () => {
  let peer: ResetPeer | undefined;
  afterEach(async () => {
    await peer?.stop();
    peer = undefined;
  });

  it("POST /page", async () => {
    peer = await startResetPeer(() => ({ kind: "reset" }));
    await peer.warm();
    const net = loopbackFetch({ [RECEIVER_HOST]: peer.port });
    const pager = createWebhookOpsPager({
      url: `https://${RECEIVER_HOST}/page`,
      token: "wire-token-not-real",
      fetchImpl: net.fetch as never,
    });

    // The reset reaches the caller as a failed page, never as an acknowledged one.
    await expect(
      pager.pageOps({
        organizationId: "11111111-1111-4111-8111-111111111111",
        providerEntityId: "22222222-2222-4222-8222-222222222222",
        sosAlertId: "33333333-3333-4333-8333-333333333333",
        loopIteration: 0,
        at: "2026-01-01T00:00:00.000Z",
      }),
    ).rejects.toBeDefined();
    await settle();

    expect(net.unrouted).toEqual([]);
    expect(net.sent).toHaveLength(1);
    expect(net.sent.every((s) => s.method === "POST" && s.keepalive === false)).toBe(true);
    const arrivals = peer.to("/page");
    expect(arrivals).toHaveLength(1);
    // Bun honours `keepalive: false` with a connection of its own: it must not have ridden the pooled warm-up socket.
    if (process.versions.bun) expect(arrivals[0]?.connection).not.toBe(peer.warmConnection());
  });
});
