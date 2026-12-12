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
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type Server, createServer } from "node:https";
import { type AddressInfo, type Socket, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
