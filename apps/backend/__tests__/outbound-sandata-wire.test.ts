// #1238 — the Sandata EVV sender on a REAL SOCKET, against a peer that closes a reused keep-alive connection after it read the request
// and before it answered (`_loopback-reset-peer.ts`).
//
// WHY. Bun 1.3.5's `fetch` (production's runtime) silently re-sends a POST when a reused keep-alive socket is closed by the peer before
// any answer, so one visit submission could reach the state aggregator twice from ONE attempt, below the adapter's idempotency key and
// its retry schedule. `keepalive: false` opens a fresh connection per request. See outbound-claims-wire.test.ts for the same proof on
// the claims senders and for the control that pins the hazard on Bun 1.3.5.
//
// WHAT FAILS WITHOUT THE FIX, per runtime: every runtime fails the `keepalive: false` assertion; Bun (any version) also fails the
// fresh-connection assertion; Bun 1.3.5 also sees the peer receive the attempt twice.
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:outbound-wire:bun`).
// NOT VENDOR-VERIFIED: the peer is OUR double, the paths and bodies are this repo's working assumption, and the host is invented.
import { createHttpSandataTransport } from "@chartwarden/evv-aggregators";
import { afterEach, describe, expect, it } from "vitest";
import { type ResetPeer, loopbackFetch, settle, startResetPeer } from "./_loopback-reset-peer";

const SANDATA_HOST = "sandata.fixture.invalid";
const CREDENTIALS = {
  providerEntityId: "pe-wire",
  secrets: { username: "wire-user-not-real", password: "wire-password-not-real" },
};

describe("the Sandata sender on a real socket: a reset reused connection reaches the peer once (#1238)", () => {
  const stops: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });
  const resettingPeer = async (): Promise<ResetPeer> => {
    const peer = await startResetPeer(() => ({ kind: "reset" }));
    stops.push(() => peer.stop());
    return peer;
  };

  it("runs under the runtime it is meant to prove (production's Bun in the CI step)", () => {
    if (process.env.OUTBOUND_WIRE_EXPECT_BUN === "1") expect(process.versions.bun).toBeTruthy();
    else expect(process.versions.node).toBeTruthy();
  });

  it("a visit submission (POST /submissions) is sent once, with its own connection", async () => {
    const peer = await resettingPeer();
    await peer.warm();
    const net = loopbackFetch({ [SANDATA_HOST]: peer.port });
    const transport = createHttpSandataTransport({
      baseUrl: `https://${SANDATA_HOST}`,
      fetchImpl: net.fetch,
      clock: () => new Date("2026-11-30T12:00:00.000Z"),
    });

    const result = await transport.post({
      body: { visitId: "visit-wire-1", serviceTypeCode: "T1019" },
      idempotencyKey: "idem-wire-1",
      credentials: CREDENTIALS,
    });
    await settle();

    // The reset surfaces as a retryable transport failure, never as an accepted submission.
    expect(result.result).toBe("transport_failure");
    // Nothing went anywhere but the loopback peer.
    expect(net.unrouted).toEqual([]);
    // One attempt: one request left the sender, and it said "open your own connection".
    expect(net.sent).toHaveLength(1);
    expect(net.sent[0]?.method).toBe("POST");
    expect(net.sent[0]?.keepalive).toBe(false);
    // And the peer received it once: no runtime re-sent it over a reused socket.
    const arrivals = peer.to("/submissions");
    expect(arrivals).toHaveLength(1);
    expect(arrivals[0]?.headers["idempotency-key"]).toBe("idem-wire-1");
    // Bun honours `keepalive: false` with a connection of its own: it must not have ridden the pooled warm-up socket.
    if (process.versions.bun) expect(arrivals[0]?.connection).not.toBe(peer.warmConnection());
  });
});
