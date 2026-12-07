// apps/backend/__tests__/_loopback-reset-peer.ts — *** TEST DOUBLE — NOT ANY VENDOR *** (#1238).
//
// A REAL HTTP server on 127.0.0.1 that plays the one peer behaviour that makes Bun 1.3.5's `fetch` send a POST twice: a REUSED
// keep-alive socket that the peer closes after it read the whole request and before it answered. Bun 1.3.5 (production's runtime)
// re-sends the request by itself on a new connection, below every idempotency key, attempt store and retry rule the sender has, so
// the vendor receives 2 requests for 1 attempt. `keepalive: false` on the request leaves no reused socket to re-send on.
//
// HOW A TEST USES IT. `peer.warm()` makes one ordinary exchange through the runtime's real `fetch`, which leaves a pooled keep-alive
// socket to the peer. The sender under test then POSTs through `loopbackFetch`, which rewrites each vendor host to the peer's
// loopback port over the SAME real `fetch`. The peer's `answer` decides per request: reply, or `reset` (read the body, then destroy
// the socket without a status line). The assertion is then on `peer.requests`: the attempt reached the peer exactly once.
//
// WHAT THIS PROVES, AND WHAT IT DOES NOT. It proves the sender's request leaves with `keepalive: false` and, on a runtime that
// re-sends (Bun 1.3.5), that the vendor sees one request. It proves nothing about any vendor: no status, header or field name here
// is a vendor's (every body is invented). The vendor hosts a test names are never contacted: `loopbackFetch` refuses a host it was
// not given a port for. Never import this file from `src/`.

import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";

export const LOOPBACK_HOST = "127.0.0.1";
const WARM_PATH = "/__warm";
/**
 * The runtime's own `fetch`, captured when this module loads (before any test patches the global). A sender that calls the GLOBAL
 * `fetch` is driven by assigning `loopbackFetch(...).fetch` to `globalThis.fetch`; this keeps the double's own requests off that patch.
 */
const realFetch: typeof fetch = globalThis.fetch;

export interface PeerRequest {
  readonly method: string;
  /** Path and query, as the peer received them. */
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  /** Which TCP connection carried it (1-based): two requests with the same id shared one socket. */
  readonly connection: number;
}

export type PeerAnswer =
  | { readonly kind: "json"; readonly status: number; readonly body?: unknown }
  /** Read the whole request, then destroy the socket: no status line ever reaches the client. */
  | { readonly kind: "reset" };

/** The answer to a request nothing scripted. Invented, not any vendor's. */
export const OK_EMPTY: PeerAnswer = { kind: "json", status: 200, body: {} };

export interface ResetPeer {
  readonly port: number;
  /** Every request but the warm-up, in arrival order. */
  readonly requests: readonly PeerRequest[];
  /** The connection the warm-up rode: a request that arrives on it was sent over a reused socket. */
  readonly warmConnection: () => number | undefined;
  /** Requests whose path contains `fragment`. */
  readonly to: (fragment: string) => readonly PeerRequest[];
  /** One ordinary exchange through the runtime's real `fetch`, leaving a pooled keep-alive socket to this peer. */
  readonly warm: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

/** Start a peer. `answer` sees each request and its 1-based arrival count (retries included) and decides what the peer does. */
export async function startResetPeer(
  answer: (request: PeerRequest, n: number) => PeerAnswer,
): Promise<ResetPeer> {
  const requests: PeerRequest[] = [];
  const sockets = new Set<Socket>();
  const connectionIds = new Map<Socket, number>();
  let warmConnection: number | undefined;

  const connectionOf = (socket: Socket): number => {
    const known = connectionIds.get(socket);
    if (known !== undefined) return known;
    const next = connectionIds.size + 1;
    connectionIds.set(socket, next);
    return next;
  };

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const body = await readBody(req);
      const path = req.url ?? "/";
      const connection = connectionOf(req.socket);
      if (path === WARM_PATH) {
        warmConnection = connection;
        res.writeHead(200, { "content-type": "application/json", connection: "keep-alive" });
        res.end("{}");
        return;
      }
      const recorded: PeerRequest = {
        method: req.method ?? "GET",
        path,
        headers: req.headers,
        body,
        connection,
      };
      requests.push(recorded);
      const decided = answer(recorded, requests.length);
      if (decided.kind === "reset") {
        req.socket.destroy();
        return;
      }
      res.writeHead(decided.status, { "content-type": "application/json" });
      res.end(decided.body === undefined ? "" : JSON.stringify(decided.body));
    })();
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK_HOST, resolve));
  const { port } = server.address() as AddressInfo;

  return {
    port,
    requests,
    warmConnection: () => warmConnection,
    to: (fragment) => requests.filter((r) => r.path.includes(fragment)),
    warm: async () => {
      const res = await realFetch(`http://${LOOPBACK_HOST}:${port}${WARM_PATH}`);
      await res.text();
    },
    stop: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

export interface SentRequest {
  readonly host: string;
  readonly method: string;
  /** What the sender put in `init.keepalive` (`undefined` when it did not say). */
  readonly keepalive: boolean | undefined;
}

export interface LoopbackFetch {
  readonly fetch: typeof fetch;
  /** Every request the sender handed to fetch, in order, including ones to a host that was refused. */
  readonly sent: readonly SentRequest[];
  /** Hosts a request named that this fetch was not given a port for: refused, nothing left the machine. */
  readonly unrouted: readonly string[];
}

/**
 * A `fetch` that sends each request to `127.0.0.1:<port>` of the peer registered for its HOST (path, query, headers, body,
 * signal and every other init field untouched) over the runtime's REAL `fetch`. A host with no entry is refused, never forwarded.
 */
export function loopbackFetch(ports: Readonly<Record<string, number>>): LoopbackFetch {
  const sent: SentRequest[] = [];
  const unrouted: string[] = [];
  const routed = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    sent.push({
      host: url.host,
      method: init?.method ?? "GET",
      keepalive: init?.keepalive,
    });
    const port = ports[url.host];
    if (port === undefined) {
      unrouted.push(url.host);
      throw new Error("loopback fetch: host not registered, nothing was sent");
    }
    return realFetch(`http://${LOOPBACK_HOST}:${port}${url.pathname}${url.search}`, init);
  }) as typeof fetch;
  return { fetch: routed, sent, unrouted };
}

/** Let a runtime's own re-send (it happens before the failed `fetch` rejects, but not necessarily before the peer logs it) land. */
export const settle = (ms = 150): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
