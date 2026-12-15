// apps/backend/src/modules/29-external-interfaces/listener — the MLLP listener supervisor process
// entrypoint (M29-T03, §4.11). This is the SIBLING process owned by M29 (§4.11: a separate OS process from
// the Fastify HTTP server, for crash isolation). It composes the pure supervisor (`supervisor.ts`) with the
// real IO: a TLS listener registry (§4.11.2) and, wired in the T08 boot task, the DB feed loader + the
// `getSeam("BaaStatusProvider")` gate + the M36 alert dispatcher.
//
// WHAT T03 SHIPS HERE. The real per-feed TLS listener registry (`createTlsListenerRegistry`) — mTLS,
// TLSv1.3-min, per-connection `handleMllpConnection`. WHAT IT DEFERS. The `SupervisorDeps` that reach into
// M1 (the DB `withPlatformContext` feed loader, the `getSeam` BAA gate, the M36 alert dispatcher) — those
// require the M1 dependsOn edge the T08 seam/route task adds, so the concrete `main()` composition lives
// with T08. This file exposes the registry + re-exports the supervisor so T08 wires `startListenerProcess`.
import net from "node:net";
import tls from "node:tls";
import { type MllpConnectionDeps, handleMllpConnection } from "./connection";
import {
  ConnectionGate,
  type ConnectionRefusal,
  DEFAULT_LISTENER_LIMITS,
  type ListenerLimits,
  normalizePeer,
} from "./connection-limits";
import {
  PlainListenerRefusedError,
  inboundPlainAllowed,
  listenerProtocolRefusal,
} from "./protocol-policy";
import type { ListenerRegistryPort, SupervisorFeedDescriptor } from "./supervisor";

export * from "./ack";
export * from "./circuit-breaker";
export * from "./connection";
export * from "./connection-limits";
export * from "./mllp-framing";
export * from "./protocol-policy";
export * from "./supervisor";

/** The per-feed mTLS material (decrypted from `external_feed_credential.secret_cipher` via M2 envelope KMS
 *  by the injected loader — the plaintext PEMs never persist). */
export interface TlsCredentialMaterial {
  readonly serverCertPem: string;
  readonly serverKeyPem: string;
  /** The pinned expected client CA (§8.7 D23 per-feed cert pin) — required for mTLS. */
  readonly expectedClientCaPem: string;
}

/** The injected IO the TLS registry needs per feed. */
export interface TlsListenerRegistryDeps {
  /** Load + decrypt the active mTLS credential for a feed (§4.11.2). */
  loadCredential(feed: SupervisorFeedDescriptor): Promise<TlsCredentialMaterial>;
  /** The per-connection handler deps (the ingest sink, ACK minting, clock) for a feed. */
  connectionDeps(feed: SupervisorFeedDescriptor): MllpConnectionDeps;
  log(level: "info" | "warn", event: string, fields: Record<string, unknown>): void;
  /** F-182 — may a `mllp_plain` listener bind? Omitted ⇒ `inboundPlainAllowed(process.env)` (never in
   *  production, opt-in elsewhere) — FAIL CLOSED. */
  allowPlainProtocol?: boolean;
  /** Per-feed connection limits; each omitted value takes {@link DEFAULT_LISTENER_LIMITS} (spec values, see that file). */
  limits?: Partial<ListenerLimits>;
}

/** How long a TLS peer has to complete the handshake before its socket is dropped. */
const MLLP_TLS_HANDSHAKE_TIMEOUT_MS = 10_000;
/** A refusal is logged at most this often per reason per feed, so a flood cannot also flood the log. */
const REFUSAL_LOG_INTERVAL_MS = 10_000;

/**
 * The per-connection handler for ONE feed: admit the connection through the feed's {@link ConnectionGate} (feed-wide cap,
 * per-peer cap, per-peer rate), or close it with one throttled log line naming the feed, the rule and the peer address.
 */
function admittingHandler(
  feed: SupervisorFeedDescriptor,
  connDeps: MllpConnectionDeps,
  deps: TlsListenerRegistryDeps,
): (socket: net.Socket) => void {
  const gate = new ConnectionGate({ ...DEFAULT_LISTENER_LIMITS, ...deps.limits });
  const lastLoggedAt = new Map<ConnectionRefusal, number>();
  return (socket) => {
    // Captured now: `remoteAddress` is undefined once the socket has closed, and the release must use the same key.
    const peer = socket.remoteAddress;
    const refusal = gate.admit(peer);
    if (refusal !== null) {
      const now = Date.now();
      if (now - (lastLoggedAt.get(refusal) ?? 0) >= REFUSAL_LOG_INTERVAL_MS) {
        lastLoggedAt.set(refusal, now);
        deps.log("warn", "hl7.listener.connection_refused", {
          feedId: feed.id,
          reason: refusal,
          peer: normalizePeer(peer),
        });
      }
      socket.destroy();
      return;
    }
    socket.once("close", () => gate.release(peer));
    handleMllpConnection(socket, feed, connDeps);
  };
}

/**
 * A TLS peer that fails the handshake (no client certificate, one from an unrelated CA) never reaches
 * {@link handleMllpConnection}, so nothing else listens to its socket. Node reports it as `tlsClientError`; Bun emits
 * the verification error on the socket itself, and an 'error' event nobody listens for ends the whole process. Both are
 * logged, throttled so a flood of bad peers cannot also flood the log.
 */
function logUnadmittedTlsPeers(
  server: net.Server,
  feed: SupervisorFeedDescriptor,
  deps: TlsListenerRegistryDeps,
): void {
  let lastLoggedAt = 0;
  const onPeerError = (): void => {
    const now = Date.now();
    if (now - lastLoggedAt < REFUSAL_LOG_INTERVAL_MS) return;
    lastLoggedAt = now;
    deps.log("warn", "hl7.listener.tls_peer_error", { feedId: feed.id });
  };
  server.on("tlsClientError", onPeerError);
  server.on("connection", (socket: net.Socket) => socket.on("error", onPeerError));
}

/**
 * The real §4.11.2 listener registry: one TLS (or, for a `mllp_plain` test feed, plain-TCP) MLLP server per
 * feed. mTLS is required for `mllp_tls` (`requestCert` + `rejectUnauthorized`, TLSv1.3-min, per-feed pinned
 * CA); a rejected client cert never reaches `handleMllpConnection`. `stop` closes the server and is
 * idempotent. Binding to `0.0.0.0:<feed.port>` on an isolated port — never the public ingress (§4.11).
 */
export function createTlsListenerRegistry(deps: TlsListenerRegistryDeps): ListenerRegistryPort {
  const servers = new Map<string, net.Server>();

  return {
    async start(feed: SupervisorFeedDescriptor): Promise<void> {
      if (servers.has(feed.id)) return;
      // F-182 — the bind point is the last line of defence: a caller that bypassed the supervisor's gate still
      // cannot open a cleartext socket the deployment forbids. Refuses BEFORE `net.createServer`.
      const allowPlain = deps.allowPlainProtocol ?? inboundPlainAllowed(process.env);
      if (listenerProtocolRefusal(feed.protocol, allowPlain) !== null) {
        deps.log("warn", "hl7.listener.plain_refused", { feedId: feed.id });
        throw new PlainListenerRefusedError(feed.id);
      }
      const connDeps = deps.connectionDeps(feed);
      const handleAdmitted = admittingHandler(feed, connDeps, deps);

      let server: net.Server;
      if (feed.protocol === "mllp_plain") {
        // Non-production plain TCP only (F-182: refused above unless the explicit opt-in is set outside
        // production — the arch posture is mTLS, §8.7).
        server = net.createServer(handleAdmitted);
      } else {
        const cred = await deps.loadCredential(feed);
        server = tls.createServer(
          {
            cert: cred.serverCertPem,
            key: cred.serverKeyPem,
            ca: cred.expectedClientCaPem,
            requestCert: true,
            rejectUnauthorized: true,
            minVersion: "TLSv1.3",
            // A connection that has not completed the handshake is closed after the handshake timeout, not the 120 s default.
            handshakeTimeout: MLLP_TLS_HANDSHAKE_TIMEOUT_MS,
          },
          handleAdmitted,
        );
        logUnadmittedTlsPeers(server, feed, deps);
      }

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(feed.port, "0.0.0.0", () => {
          server.off("error", reject);
          resolve();
        });
      });
      servers.set(feed.id, server);
      deps.log("info", "hl7.listener.bound", { feedId: feed.id, port: feed.port });
    },

    async stop(feedId: string, reason: "suspended" | "revoked" | "shutdown"): Promise<void> {
      const server = servers.get(feedId);
      if (!server) return;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      servers.delete(feedId);
      deps.log("info", "hl7.listener.unbound", { feedId, reason });
    },

    boundFeedIds(): readonly string[] {
      return [...servers.keys()];
    },
  };
}
