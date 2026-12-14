// The destination-checked HTTPS sender (`@chartwarden/shared/net/pinned-fetch`) on a REAL SOCKET, against a loopback TLS double.
//
// Required behaviour: an outbound request to a caller-named https address goes only to a public address that was
// checked, over a connection dialled to THAT address (the name is resolved once and never re-resolved), never follows a
// redirect, and never waits on a peer longer than its deadline or reads a response body.
//
// Runs under vitest (Node) in `bun run test` AND under `bun test` in production's Bun (`bun run test:outbound-wire:bun`):
// what a runtime does with TLS client options is a property of the runtime, so the dial is made over `node:tls` here.
// Runtime-neutral: no mocking library; the observables are what a wire peer sees (connections, requests) and what the
// caller gets back.
import { execFileSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type Server, createServer } from "node:https";
import { type AddressInfo, type Socket, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TLSSocket, createServer as createTlsServer } from "node:tls";
import { type SanitizedNotification, createWebPushTransport } from "@chartwarden/messaging";
import type { DestinationPolicy, DestinationRefusal, HostResolver } from "@chartwarden/shared/net";
import { createPinnedHttpsFetch } from "@chartwarden/shared/net/pinned-fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOST = "peer.example.test";
/** The production policy, loosened ONLY so the loopback double is reachable. */
const LOOPBACK_OK: DestinationPolicy = { allowLoopback: true, allowPrivate: false };
const PUBLIC_ONLY: DestinationPolicy = { allowLoopback: false, allowPrivate: false };

function makeSelfSignedCert(host: string): { cert: string; key: string } {
  const dir = mkdtempSync(join(tmpdir(), "pinned-fetch-tls-"));
  try {
    const keyPath = join(dir, "key.pem");
    const certPath = join(dir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        `/CN=${host}`,
        "-addext",
        `subjectAltName=DNS:${host}`,
      ],
      { stdio: "ignore" },
    );
    return { cert: readFileSync(certPath, "utf8"), key: readFileSync(keyPath, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface Double {
  readonly server: Server;
  port: number;
  readonly requests: Array<{ method: string; path: string; body: string }>;
  connections: number;
}

let tls: { cert: string; key: string };
let redirectTarget: Double;
let peer: Double;

async function startDouble(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<Double> {
  const requests: Double["requests"] = [];
  const server = createServer(tls, (req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => {
      requests.push({
        method: String(req.method),
        path: req.url ?? "/",
        body: Buffer.concat(parts).toString("utf8"),
      });
      handler(req, res);
    });
  });
  const double: Double = { server, port: 0, requests, connections: 0 };
  server.on("connection", () => {
    double.connections += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  double.port = (server.address() as AddressInfo).port;
  return double;
}

const toLoopback: HostResolver = async () => [{ address: "127.0.0.1", family: 4 }];

/** Accepts TCP and says nothing, so a TLS handshake against it never completes. `stop` also drops its connections. */
async function startSilentPeer(): Promise<{ port: number; stop: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

beforeAll(async () => {
  tls = makeSelfSignedCert(HOST);
  redirectTarget = await startDouble((_req, res) => res.writeHead(201).end());
  peer = await startDouble((req, res) => {
    switch (req.url) {
      case "/accept":
        return res.writeHead(201, { location: "https://peer.example.test/m/1" }).end();
      case "/redirect":
        res.writeHead(307, { location: `https://127.0.0.1:${redirectTarget.port}/x` });
        return res.end();
      case "/slow-body": {
        // Headers at once, then a body that never ends.
        res.writeHead(201, { "content-type": "application/json", "transfer-encoding": "chunked" });
        res.write("{");
        const timer = setInterval(() => res.write(" "), 10);
        res.on("close", () => clearInterval(timer));
        return;
      }
      case "/big-head":
        res.writeHead(201, { "x-pad": "a".repeat(64 * 1024) });
        return res.end();
      default:
        return res.writeHead(404).end();
    }
  });
});

afterAll(async () => {
  await Promise.all(
    [peer, redirectTarget].map(
      (d) => new Promise<void>((resolve) => d.server.close(() => resolve())),
    ),
  );
});

const urlOn = (double: Double, path: string): string => `https://${HOST}:${double.port}${path}`;
const send = (f: ReturnType<typeof createPinnedHttpsFetch>, url: string, body = "ciphertext") =>
  f(url, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });

describe("pinned https fetch on a real socket", () => {
  it("dials the address that was checked, sends the body, and returns the status and headers", async () => {
    const resolved: string[] = [];
    const f = createPinnedHttpsFetch({
      policy: LOOPBACK_OK,
      resolver: async (host) => {
        resolved.push(host);
        return toLoopback(host);
      },
      ca: tls.cert,
    });
    const res = await send(f, urlOn(peer, "/accept"), "hello-bytes");
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe("https://peer.example.test/m/1");
    expect(resolved).toEqual([HOST]);
    expect(peer.requests.at(-1)).toEqual({ method: "POST", path: "/accept", body: "hello-bytes" });
  });

  it("refuses a name that resolves to a non-public address before any connection is made", async () => {
    const refused: Array<[DestinationRefusal, string]> = [];
    const before = peer.connections;
    const f = createPinnedHttpsFetch({
      policy: PUBLIC_ONLY,
      resolver: toLoopback,
      ca: tls.cert,
      onRefused: (reason, host) => refused.push([reason, host]),
    });
    await expect(send(f, urlOn(peer, "/accept"))).rejects.toMatchObject({
      name: "DestinationRefusedError",
      code: "destination_loopback",
    });
    expect(peer.connections).toBe(before);
    expect(refused).toEqual([["destination_loopback", HOST]]);
  });

  it("refuses a name where ANY answer is not public", async () => {
    const before = peer.connections;
    const f = createPinnedHttpsFetch({
      policy: PUBLIC_ONLY,
      resolver: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
      ca: tls.cert,
    });
    await expect(send(f, urlOn(peer, "/accept"))).rejects.toMatchObject({
      code: "destination_private",
    });
    expect(peer.connections).toBe(before);
  });

  it("refuses link-local, metadata names and literals, and a non-https or credentialed url", async () => {
    const f = createPinnedHttpsFetch({ policy: PUBLIC_ONLY, resolver: toLoopback });
    const before = peer.connections;
    for (const [url, code] of [
      ["https://169.254.169.254/latest", "destination_link_local"],
      ["https://metadata.google.internal/x", "destination_metadata_host"],
      ["https://[::1]/x", "destination_loopback"],
      ["https://localhost/x", "destination_loopback"],
      ["http://peer.example.test/x", "destination_invalid_url"],
      ["https://user:pw@peer.example.test/x", "destination_invalid_url"],
      ["not a url", "destination_invalid_url"],
    ] as const) {
      await expect(send(f, url), url).rejects.toMatchObject({ code });
    }
    expect(peer.connections).toBe(before);
  });

  it("never follows a redirect: the 3xx is returned and its target sees no connection", async () => {
    const f = createPinnedHttpsFetch({ policy: LOOPBACK_OK, resolver: toLoopback, ca: tls.cert });
    const before = redirectTarget.connections;
    const res = await send(f, urlOn(peer, "/redirect"));
    expect(res.status).toBe(307);
    expect(redirectTarget.connections).toBe(before);
  });

  it("does not read the response body: a body that never ends cannot hold the caller", async () => {
    const f = createPinnedHttpsFetch({ policy: LOOPBACK_OK, resolver: toLoopback, ca: tls.cert });
    const started = Date.now();
    const res = await send(f, urlOn(peer, "/slow-body"));
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("gives up on a peer that accepts the connection and never answers, at its deadline", async () => {
    const { port, stop } = await startSilentPeer();
    try {
      const f = createPinnedHttpsFetch({
        policy: LOOPBACK_OK,
        resolver: toLoopback,
        ca: tls.cert,
        timeoutMs: 300,
      });
      const started = Date.now();
      await expect(send(f, `https://${HOST}:${port}/x`)).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await stop();
    }
  });

  it("honours the caller's abort signal", async () => {
    const { port, stop } = await startSilentPeer();
    try {
      const f = createPinnedHttpsFetch({ policy: LOOPBACK_OK, resolver: toLoopback, ca: tls.cert });
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100);
      await expect(
        f(`https://${HOST}:${port}/x`, { method: "POST", body: "x", signal: controller.signal }),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      await stop();
    }
  });

  it("treats an oversized response head as a failure, not an unbounded read", async () => {
    const f = createPinnedHttpsFetch({ policy: LOOPBACK_OK, resolver: toLoopback, ca: tls.cert });
    await expect(send(f, urlOn(peer, "/big-head"))).rejects.toBeDefined();
  });

  it("verifies the certificate against the url's host, not the address", async () => {
    const f = createPinnedHttpsFetch({ policy: LOOPBACK_OK, resolver: toLoopback });
    // No `ca`: the double's self-signed certificate is not trusted, so the handshake must fail.
    await expect(send(f, urlOn(peer, "/accept"))).rejects.toBeDefined();
  });

  it("reports a resolver failure as a plain failure, not a policy refusal", async () => {
    const f = createPinnedHttpsFetch({
      policy: PUBLIC_ONLY,
      resolver: async () => {
        throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
      },
    });
    const err = await send(f, urlOn(peer, "/accept")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { name: string }).name).not.toBe("DestinationRefusedError");
  });
});

// The response-head cap applies to the HEAD (status line through the blank line), not to body bytes that share a read with it.
// A scripted TLS peer writes each piece of its answer as its own read, so where the head and the body fall is exact.
const PIECE_GAP_MS = 30;
const HEAD_CAP = 512;
const STATUS_LINE = "HTTP/1.1 201 Created\r\n";
const REFUSED_HEAD = "no usable response from the destination";

interface ScriptedPeer {
  readonly port: number;
  readonly connections: () => number;
  readonly stop: () => Promise<void>;
}

/** Once the request has arrived, writes each piece in its own read (a pause between), then closes unless `keepOpen`. */
async function startScriptedPeer(
  pieces: readonly Buffer[],
  keepOpen: boolean,
): Promise<ScriptedPeer> {
  const sockets = new Set<TLSSocket>();
  let connections = 0;
  const server = createTlsServer({ cert: tls.cert, key: tls.key }, (socket) => {
    connections += 1;
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on("error", () => undefined);
    socket.once("data", () => {
      void (async () => {
        for (const piece of pieces) {
          socket.write(piece);
          await new Promise((resolve) => setTimeout(resolve, PIECE_GAP_MS));
        }
        if (!keepOpen) socket.end();
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A response head of exactly `total` bytes, the blank line included, padded with one header. */
function headOfLength(total: number): Buffer {
  const open = `${STATUS_LINE}x-pad: `;
  const pad = "a".repeat(total - open.length - "\r\n\r\n".length);
  return Buffer.from(`${open}${pad}\r\n\r\n`, "latin1");
}
const SMALL_HEAD = Buffer.from(`${STATUS_LINE}x-one: 1\r\n\r\n`, "latin1");
const bodyOf = (bytes: number): Buffer => Buffer.alloc(bytes, 0x62);

/** The sender under test: a small head cap so a few KiB of body is already "over the cap", or the production default. */
interface SenderTuning {
  readonly headCap?: number | "default";
  readonly timeoutMs?: number;
}
function pinnedFor({ headCap = HEAD_CAP, timeoutMs = 5000 }: SenderTuning = {}) {
  return createPinnedHttpsFetch({
    policy: LOOPBACK_OK,
    resolver: toLoopback,
    ca: tls.cert,
    timeoutMs,
    ...(headCap === "default" ? {} : { maxHeadBytes: headCap }),
  });
}

/** What the sender returns for a peer that answers with `pieces`: the response, or the error it rejected with. */
async function answered(
  pieces: readonly Buffer[],
  opts: { keepOpen?: boolean; over?: SenderTuning } = {},
): Promise<Response | Error> {
  const scripted = await startScriptedPeer(pieces, opts.keepOpen ?? false);
  try {
    return await send(pinnedFor(opts.over), `https://${HOST}:${scripted.port}/x`).catch(
      (e: unknown) => e as Error,
    );
  } finally {
    await scripted.stop();
  }
}

/** Refused for the size of the head: a plain failure at once, not the deadline and not a closed connection (the peer stays open). */
function expectHeadRefused(outcome: Response | Error): void {
  expect(outcome).toBeInstanceOf(Error);
  expect((outcome as Error).name).not.toBe("AbortError");
  expect((outcome as Error).message).toBe(REFUSED_HEAD);
}

describe("pinned https fetch response-head cap on a real socket", () => {
  it("accepts a small head followed by a body far over the cap in the same read, with the real status", async () => {
    const outcome = await answered([Buffer.concat([SMALL_HEAD, bodyOf(HEAD_CAP * 8)])], {
      keepOpen: true,
    });
    expect(outcome).toBeInstanceOf(Response);
    expect((outcome as Response).status).toBe(201);
    expect((outcome as Response).headers.get("x-one")).toBe("1");
    expect(await (outcome as Response).text()).toBe("");
  });

  // Node delivers at most 16 KiB per read, so only the small-cap cases above reproduce the old rejection there; this one pins the
  // production default end to end (a runtime that coalesces reads would reject it without the head-only cap).
  it("accepts a small head and a large body at the default cap", async () => {
    const outcome = await answered([Buffer.concat([SMALL_HEAD, bodyOf(40 * 1024)])], {
      keepOpen: true,
      over: { headCap: "default" },
    });
    expect((outcome as Response).status).toBe(201);
  });

  it("accepts a head of exactly the cap, alone or with a body in the same read", async () => {
    for (const pieces of [
      [headOfLength(HEAD_CAP)],
      [Buffer.concat([headOfLength(HEAD_CAP), bodyOf(HEAD_CAP * 4)])],
    ]) {
      const outcome = await answered(pieces, { keepOpen: true });
      expect(outcome, JSON.stringify(pieces.map((p) => p.length))).toBeInstanceOf(Response);
      expect((outcome as Response).status).toBe(201);
    }
  });

  it("refuses a head one byte over the cap, alone or with a body in the same read", async () => {
    for (const pieces of [
      [headOfLength(HEAD_CAP + 1)],
      [Buffer.concat([headOfLength(HEAD_CAP + 1), bodyOf(HEAD_CAP * 4)])],
    ]) {
      expectHeadRefused(await answered(pieces, { keepOpen: true }));
    }
  });

  it("reads a head that arrives in pieces, including one cut inside the blank line", async () => {
    const outcome = await answered(
      [
        SMALL_HEAD.subarray(0, 10),
        SMALL_HEAD.subarray(10, 30),
        SMALL_HEAD.subarray(30, -2),
        Buffer.concat([SMALL_HEAD.subarray(-2), bodyOf(HEAD_CAP * 4)]),
      ],
      { keepOpen: true },
    );
    expect(outcome).toBeInstanceOf(Response);
    expect((outcome as Response).status).toBe(201);
    expect((outcome as Response).headers.get("x-one")).toBe("1");
  });

  it("holds a head split across reads to the same cap", async () => {
    const cut = (head: Buffer): Buffer[] => [
      head.subarray(0, 100),
      head.subarray(100, 300),
      head.subarray(300),
    ];
    const atCap = await answered(cut(headOfLength(HEAD_CAP)), { keepOpen: true });
    expect((atCap as Response).status).toBe(201);
    expectHeadRefused(await answered(cut(headOfLength(HEAD_CAP + 1)), { keepOpen: true }));
  });

  it("refuses a response with no blank line within the cap, without waiting for the deadline", async () => {
    const started = Date.now();
    expectHeadRefused(
      await answered([Buffer.from(`${STATUS_LINE}x-pad: ${"a".repeat(HEAD_CAP * 2)}`, "latin1")], {
        keepOpen: true,
      }),
    );
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("keeps waiting for a partial head that is still under the cap, and gives up at the deadline", async () => {
    const outcome = await answered([Buffer.from(`${STATUS_LINE}x-one: 1\r\n`, "latin1")], {
      keepOpen: true,
      over: { timeoutMs: 300 },
    });
    expect((outcome as Error).name).toBe("AbortError");
  });
});

describe("web push over the pinned sender", () => {
  const b64u = (buf: Uint8Array): string => Buffer.from(buf).toString("base64url");
  const p256 = (): { publicKey: string; privateKey: string } => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
  };
  const vapid = p256();
  const subscriber = p256();
  const notification: SanitizedNotification = {
    notificationDeliveryId: "nd-head-cap",
    short: "You have a new alert",
    deepLink: "https://app.chartwarden.example/alerts/head-cap",
  };

  async function pushTo(
    peerAnswer: Buffer,
    over: SenderTuning,
  ): Promise<{ attempts: number; result: Awaited<ReturnType<typeof settleSend>> }> {
    const scripted = await startScriptedPeer([peerAnswer], true);
    try {
      const transport = createWebPushTransport({
        vapidPublicKey: vapid.publicKey,
        vapidPrivateKey: vapid.privateKey,
        subject: "mailto:ops@example.test",
        fetch: pinnedFor(over),
      });
      const destination = JSON.stringify({
        endpoint: `https://${HOST}:${scripted.port}/send/head-cap`,
        keys: { p256dh: subscriber.publicKey, auth: b64u(randomBytes(16)) },
      });
      const result = await settleSend(transport.send({ notification, destination }));
      return { attempts: scripted.connections(), result };
    } finally {
      await scripted.stop();
    }
  }
  const settleSend = <T>(pending: Promise<T>) =>
    pending.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error: error as { retryable?: boolean } }),
    );

  it("treats a 201 whose body arrives with its head as accepted, and sends once", async () => {
    const head = Buffer.from(
      `${STATUS_LINE}location: https://push.example.test/m/1\r\n\r\n`,
      "latin1",
    );
    for (const { over, body } of [
      { over: {}, body: bodyOf(HEAD_CAP * 8) },
      { over: { headCap: "default" } as const, body: bodyOf(40 * 1024) },
    ]) {
      const { attempts, result } = await pushTo(Buffer.concat([head, body]), over);
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result.ok && result.value).toMatchObject({
        vendorMessageId: "https://push.example.test/m/1",
        settlesOnAcceptance: true,
      });
      expect(attempts).toBe(1);
    }
  });
});
