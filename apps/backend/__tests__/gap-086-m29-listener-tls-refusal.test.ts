// GAP-086 — a TLS peer refused at the handshake (no client certificate, one from an unrelated CA) is logged and
// costs the listener process nothing. On Bun the verification error is emitted on the peer's socket before the
// connection is admitted; with nobody listening it was an uncaught exception. Real sockets, a throwaway PKI, synthetic frames.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  type MllpConnectionDeps,
  type SupervisorFeedDescriptor,
  createTlsListenerRegistry,
} from "../src/modules/29-external-interfaces/listener";
import {
  type TlsFixtures,
  createTlsFixtures,
  freePort,
  hasOpenssl,
  sendMllp,
} from "./_m29-tls-fixtures";

const MSH = "MSH|^~\\&|SENDAPP|SENDFAC|RECVAPP|RECVFAC|20260802120000||ADT^A01|MSGID1|P|2.5.1\r";

const feed: SupervisorFeedDescriptor = {
  id: "feed-tls-refusal-1",
  organizationId: "org-1",
  kind: "adt_inbound",
  displayName: "Synthetic ADT",
  port: 0,
  protocol: "mllp_tls",
  status: "active",
  baaContractRef: "baa-1",
  sendingFacilityAllowlist: ["SENDFAC"],
};

describe.skipIf(!hasOpenssl())(
  "the TLS listener refuses an untrusted peer without crashing",
  () => {
    let fixtures: TlsFixtures;
    const stops: Array<() => Promise<void>> = [];
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown): void => {
      uncaught.push(err);
    };

    beforeAll(() => {
      fixtures = createTlsFixtures();
      return () => fixtures.dispose();
    });
    afterEach(async () => {
      process.off("uncaughtException", onUncaught);
      for (const stop of stops.splice(0)) await stop();
    });

    async function startListener() {
      const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
      const port = await freePort();
      const connectionDeps: MllpConnectionDeps = {
        sink: {
          isDuplicate: async () => false,
          ingest: async () => "aa",
          recordRejected: async () => undefined,
        },
        mintAckControlId: () => "ACK-1",
        now: () => new Date("2026-08-02T12:00:00Z"),
        hl7Timestamp: () => "20260802120000",
        readTimeoutMs: 30_000,
        log: () => undefined,
      };
      const registry = createTlsListenerRegistry({
        loadCredential: async () => ({
          serverCertPem: fixtures.serverCertPem,
          serverKeyPem: fixtures.serverKeyPem,
          expectedClientCaPem: fixtures.clientCaPem,
        }),
        connectionDeps: () => connectionDeps,
        log: (_level, event, fields) => {
          logs.push({ event, fields });
        },
      });
      await registry.start({ ...feed, port });
      stops.push(() => registry.stop(feed.id, "shutdown"));
      return { port, logs };
    }

    it("logs a peer with no certificate and one from an unrelated CA, and raises no uncaught exception", async () => {
      process.on("uncaughtException", onUncaught);
      const { port, logs } = await startListener();

      await expect(sendMllp({ port, trust: fixtures.serverCaPem }, MSH)).rejects.toThrow();
      await expect(
        sendMllp(
          {
            port,
            trust: fixtures.serverCaPem,
            cert: fixtures.strangerCertPem,
            key: fixtures.strangerKeyPem,
          },
          MSH,
        ),
      ).rejects.toThrow();

      await vi.waitFor(() =>
        expect(logs.some((l) => l.event === "hl7.listener.tls_peer_error")).toBe(true),
      );
      // let any late socket error surface before judging
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(uncaught).toEqual([]);
      const refusal = logs.find((l) => l.event === "hl7.listener.tls_peer_error");
      expect(refusal?.fields).toEqual({ feedId: feed.id });
    });
  },
);
