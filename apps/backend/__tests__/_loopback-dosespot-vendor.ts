// apps/backend/__tests__/_loopback-dosespot-vendor.ts — *** TEST DOUBLE — NOT DOSESPOT *** (CW-AC-21 / CW-AC-23).
//
// A REAL HTTP server on 127.0.0.1 that plays DoseSpot's side of the wire, so the adapter's transport behaviour (a refused
// connection, a socket dropped after the request was read, a hung answer, a redirect, a truncated body) happens on a REAL socket in
// the runtime under test (Node under vitest, Bun 1.3.5 under `bun test`, which is production's), not as an error object a test
// threw. The injected-`fetch` fakes in `packages/dosespot/__tests__/http-client.test.ts` stay: they are faster and cover the logic;
// this covers the one thing they cannot, which is that the runtime really produces the error shapes the adapter recognises.
//
// WHAT THIS PROVES, AND WHAT IT DOES NOT. It proves OUR behaviour GIVEN an answer of the shape our contract expects. It proves
// NOTHING about real DoseSpot: every status, field name and header below is OUR contract's or invented, and each canned answer
// carries its provenance in `VENDOR_FIXTURES` (nothing here is `sandbox-recorded`: no sandbox run has happened). A field name that
// is right here and wrong at DoseSpot would pass every test that uses this file. Never import it from `src/`.
//
// A test registers whatever host name the code under test expects (a `*.invalid` one in the wire suite, the platform's public staging host in the
// live suites) and `loopbackFetch` rewrites every request to 127.0.0.1, refusing any host it was not told about, so a test can never reach a
// real DoseSpot host through it.

import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { DoseSpotFetch } from "@chartwarden/dosespot";

/** Where a canned answer came from. `sandbox-recorded` is reserved for the sandbox run (docs/runbooks/m12-dosespot-sandbox-readiness.md). */
export type FixtureProvenance =
  | "swagger-documented" // named in the public staging swagger read on 2026-10-06 (docs/history/m12-dosespot-adapter.md), never run
  | "oauth2-assumed" // the generic OAuth2 shape; DoseSpot's own token answer is unconfirmed
  | "invented" // OUR guess at an answer the swagger does not show
  | "sandbox-recorded"; // a redacted answer copied from a real sandbox run (none yet)

export interface VendorFixture {
  readonly status: number;
  readonly body: unknown;
  readonly provenance: FixtureProvenance;
}

/**
 * The answer SHAPES the double serves by default, each with where it came from. The defaults take their status and shape from here (a
 * create answers `{ Id }` with the next id, a send answers a list echoing the ids it was asked for). The failure modes a test scripts
 * inline (a 500, a drop, a hang, an empty or unreadable body, a redirect) are not vendor shapes and carry no provenance.
 */
export const VENDOR_FIXTURES = {
  tokenOk: {
    status: 200,
    body: { access_token: "fixture-bearer-not-a-real-token", expires_in: 3600 },
    provenance: "oauth2-assumed",
  },
  clinicianCreated: { status: 200, body: { Id: 7001 }, provenance: "swagger-documented" },
  patientCreated: { status: 200, body: { Id: 501 }, provenance: "swagger-documented" },
  prescriptionCreated: { status: 200, body: { Id: 9001 }, provenance: "swagger-documented" },
  // the send's answer: the swagger says a list of IdentifierResponse; the adapter requires our id to be echoed in it
  sendEchoed: { status: 200, body: [{ Id: 9001 }], provenance: "invented" },
} as const satisfies Record<string, VendorFixture>;

export type Route = "token" | "clinician" | "patient" | "create" | "send" | "other";

export type Behaviour =
  | {
      readonly kind: "json";
      readonly status: number;
      readonly body?: unknown;
      readonly text?: string;
      /** The request reached the pharmacy network: the prescription counts as delivered whatever the answer says. */
      readonly delivers?: boolean;
    }
  /** Read the whole request, then destroy the socket: no status line ever reaches the client. */
  | { readonly kind: "drop"; readonly delivers?: boolean }
  /** Read the whole request and never answer. */
  | { readonly kind: "hang"; readonly delivers?: boolean }
  /** Send a 200 status line and the start of a body, then destroy the socket. */
  | { readonly kind: "truncate"; readonly delivers?: boolean }
  | {
      readonly kind: "redirect";
      readonly status: 301 | 302 | 307 | 308;
      readonly location: string;
    };

export interface RecordedRequest {
  readonly route: Route;
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

type Script =
  | Behaviour
  | readonly Behaviour[]
  | ((request: RecordedRequest, n: number) => Behaviour);

export interface LoopbackVendor {
  readonly port: number;
  readonly requests: readonly RecordedRequest[];
  /** Requests that reached the server for one route, in arrival order. */
  of(route: Route): readonly RecordedRequest[];
  /** How many times the pharmacy network received this prescription id (a send whose behaviour `delivers`, or a default echo). */
  deliveries(prescriptionId: string): number;
  /**
   * Script one route. A list is consumed in order and its last entry repeats; a function sees the request and its 1-based count.
   * Defaults: the token, create and send answers in {@link VENDOR_FIXTURES}, the send echoing the id it was asked for.
   */
  script(route: Route, behaviour: Script): void;
  stop(): Promise<void>;
}

const routeOf = (method: string, path: string): Route => {
  if (method === "POST" && path.endsWith("/connect/token")) return "token";
  if (method === "POST" && path.endsWith("/api/clinicians")) return "clinician";
  if (method === "POST" && path.endsWith("/api/patients")) return "patient";
  if (method === "POST" && path.endsWith("/prescriptions/coded")) return "create";
  if (method === "POST" && path.endsWith("/prescriptions/send")) return "send";
  return "other";
};

const json = (fixture: VendorFixture): Behaviour => ({
  kind: "json",
  status: fixture.status,
  body: fixture.body,
});

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

const idsOfSend = (body: string): string[] => {
  try {
    const ids = (JSON.parse(body) as { prescriptionIds?: unknown }).prescriptionIds;
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
};

export async function startLoopbackVendor(): Promise<LoopbackVendor> {
  const requests: RecordedRequest[] = [];
  const delivered = new Map<string, number>();
  const scripts = new Map<Route, Script>();
  const counts = new Map<Route, number>();
  const sockets = new Set<Socket>();
  let nextPrescriptionId = 9001;

  const defaultBehaviour = (request: RecordedRequest): Behaviour => {
    switch (request.route) {
      case "token":
        return json(VENDOR_FIXTURES.tokenOk);
      case "clinician":
        return json(VENDOR_FIXTURES.clinicianCreated);
      case "patient":
        return json(VENDOR_FIXTURES.patientCreated);
      case "create": {
        const id = nextPrescriptionId;
        nextPrescriptionId += 1;
        return {
          kind: "json",
          status: VENDOR_FIXTURES.prescriptionCreated.status,
          body: { Id: id },
        };
      }
      case "send":
        return {
          kind: "json",
          status: VENDOR_FIXTURES.sendEchoed.status,
          body: idsOfSend(request.body).map((id) => ({ Id: Number(id) })),
          delivers: true,
        };
      default:
        return { kind: "json", status: 404, body: {} };
    }
  };

  const behaviourFor = (request: RecordedRequest, n: number): Behaviour => {
    const script = scripts.get(request.route);
    if (script === undefined) return defaultBehaviour(request);
    if (typeof script === "function") return script(request, n);
    if ("kind" in script) return script;
    return script[Math.min(n, script.length) - 1] as Behaviour;
  };

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const body = await readBody(req);
      const method = req.method ?? "GET";
      const path = (req.url ?? "/").split("?")[0] as string;
      const route = routeOf(method, path);
      const recorded: RecordedRequest = { route, method, path, headers: req.headers, body };
      requests.push(recorded);
      const n = (counts.get(route) ?? 0) + 1;
      counts.set(route, n);
      const behaviour = behaviourFor(recorded, n);
      if (route === "send" && "delivers" in behaviour && behaviour.delivers === true) {
        for (const id of idsOfSend(body)) delivered.set(id, (delivered.get(id) ?? 0) + 1);
      }
      switch (behaviour.kind) {
        case "json":
          res.writeHead(behaviour.status, { "content-type": "application/json" });
          res.end(
            behaviour.text ?? (behaviour.body === undefined ? "" : JSON.stringify(behaviour.body)),
          );
          return;
        case "redirect":
          res.writeHead(behaviour.status, { location: behaviour.location });
          res.end();
          return;
        case "truncate":
          res.writeHead(200, { "content-type": "application/json", "content-length": "400" });
          res.write('{"Items":[{"Id":');
          setTimeout(() => req.socket.destroy(), 10);
          return;
        case "drop":
          req.socket.destroy();
          return;
        case "hang":
          return;
      }
    })().catch(() => req.socket.destroy()); // a client that aborts mid-body must not become an unhandled rejection
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    port,
    requests,
    of: (route) => requests.filter((r) => r.route === route),
    deliveries: (id) => delivered.get(id) ?? 0,
    script: (route, behaviour) => {
      scripts.set(route, behaviour);
      counts.set(route, 0);
    },
    stop: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A send this double models as received by the pharmacy network whose answer was lost or unusable (what DoseSpot does is unverified). */
export const deliveredButUnanswered = {
  dropped: { kind: "drop", delivers: true },
  hung: { kind: "hang", delivers: true },
  truncated: { kind: "truncate", delivers: true },
  http500: { kind: "json", status: 500, body: {}, delivers: true },
  http502: { kind: "json", status: 502, text: "", delivers: true },
  emptyOk: { kind: "json", status: 200, text: "", delivers: true },
  emptyList: { kind: "json", status: 200, body: [], delivers: true },
  otherId: { kind: "json", status: 200, body: [{ Id: 1 }], delivers: true },
} as const satisfies Record<string, Behaviour>;

/** A send this double models as refused before it was taken: it counts nothing as delivered (that DoseSpot behaves so is unverified). */
export const notTaken = {
  http429: { kind: "json", status: 429, body: {} },
  http503: { kind: "json", status: 503, body: {} },
  http422: { kind: "json", status: 422, body: {} },
} as const satisfies Record<string, Behaviour>;

export interface LoopbackFetch {
  readonly fetch: DoseSpotFetch;
  /** Hosts a request named that this fetch was not given a port for (it refused them: nothing left the machine). */
  readonly unrouted: string[];
}

/**
 * A `DoseSpotFetch` that sends every request to `127.0.0.1:<port>` of the vendor registered for its HOST (path, headers, body, signal
 * and redirect mode untouched) over the runtime's REAL `fetch`. A host with no entry is refused, never forwarded.
 */
export function loopbackFetch(ports: Readonly<Record<string, number>>): LoopbackFetch {
  const unrouted: string[] = [];
  const doFetch: DoseSpotFetch = (url, init) => {
    const u = new URL(url);
    const port = ports[u.host];
    if (port === undefined) {
      unrouted.push(u.host);
      return Promise.reject(new Error("loopback fetch: host not registered, nothing was sent"));
    }
    return fetch(
      `http://127.0.0.1:${port}${u.pathname}${u.search}`,
      init as RequestInit,
    ) as unknown as ReturnType<DoseSpotFetch>;
  };
  return { fetch: doFetch, unrouted };
}

/** A port nothing listens on: bind one, then close it. A connection to it is refused by the operating system. */
export async function closedPort(): Promise<number> {
  const probe = await startLoopbackVendor();
  const { port } = probe;
  await probe.stop();
  return port;
}
