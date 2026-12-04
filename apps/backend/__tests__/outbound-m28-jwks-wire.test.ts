// #1254 / #1255 — the SMART Backend Services JWKS fetch on a REAL SOCKET, against a loopback TLS double.
//
// A partner-supplied `jwks_uri` is fetched by the API tier, so it must (a) refuse a 30x (a followed redirect
// re-aims the call at plaintext or an internal address), and (b) refuse a host that is not a PUBLIC address —
// loopback, RFC1918, link-local, a cloud-metadata name, or a name that resolves to one — resolving the name
// ONCE and dialling only an address that was checked.
//
// WHY ON PRODUCTION'S RUNTIME. What a runtime does with a TLS or HTTP client option is a property of the
// RUNTIME, not of our code. This file found exactly that: pinning the dial through `https.request`
// (`lookup`, then `createConnection`) passed on Node and on Bun 1.4 and failed on production's Bun 1.3.5 (the
// request was rewritten to the IP and the certificate verified against it, or the option was ignored and the
// name dialled unchecked). The fetch therefore dials the checked address itself over `node:tls`. So this runs
// under vitest (Node) in `bun run test` AND under `bun test` in production's Bun
// (`bun run test:outbound-wire:bun`, which CI runs on 1.3.5).
//
// Runtime-neutral on purpose: no mocking library, no socket-prototype spies. The observables are what a wire
// peer can see: connections accepted by the double, requests it served, the resolver's calls, and the refusal
// the fetcher reports (`onRefused`).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DestinationPolicy, DestinationRefusal, HostResolver } from "@chartwarden/shared/net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHttpFhirJwksFetcher } from "../src/modules/28-fhir/index";

const PARTNER_HOST = "partner.example.test";
const KEY_SET = { keys: [{ kty: "RSA", kid: "partner-key-1" }] };
/** The policy the live fetcher uses, loosened ONLY so the loopback double is reachable. */
const LOOPBACK_OK: DestinationPolicy = { allowLoopback: true, allowPrivate: false };

// ── Self-signed certificate for PARTNER_HOST (system `openssl` CLI — no new dependency) ──────────────
function makeSelfSignedCert(host: string): { cert: string; key: string } {
  const dir = mkdtempSync(join(tmpdir(), "m28-jwks-tls-"));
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

// ── A loopback HTTPS double that counts what reaches it ──────────────────────────────────────────────
interface Double {
  readonly server: Server;
  port: number;
  /** `Host` header of every request that got as far as the handler. */
  readonly requests: string[];
  /** TCP connections accepted, handshake or not. */
  connections: number;
}

/** `parts`, when given, are written one by one so the server frames the body as `Transfer-Encoding: chunked`. */
type Respond = (
  status: number,
  body: string,
  headers?: Record<string, string>,
  parts?: readonly string[],
) => void;

let tlsMaterial: { cert: string; key: string };
let redirectTarget: Double;
let partner: Double;

async function startDouble(handler: (path: string, respond: Respond) => void): Promise<Double> {
  const requests: string[] = [];
  const server = createServer(tlsMaterial, (req, res) => {
    requests.push(String(req.headers.host));
    handler(req.url ?? "/", (status, body, headers = {}, parts) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      if (!parts) return res.end(body);
      for (const part of parts) res.write(part);
      res.end();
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

beforeAll(async () => {
  tlsMaterial = makeSelfSignedCert(PARTNER_HOST);
  redirectTarget = await startDouble((_path, respond) => respond(200, JSON.stringify(KEY_SET)));
  partner = await startDouble((path, respond) => {
    switch (path) {
      case "/jwks.json":
        return respond(200, JSON.stringify(KEY_SET));
      case "/redirect":
        return respond(302, "", { location: `https://127.0.0.1:${redirectTarget.port}/jwks.json` });
      case "/junk":
        return respond(200, "this is not json");
      case "/no-keys":
        return respond(200, JSON.stringify({ keys: "nope" }));
      case "/big":
        return respond(200, JSON.stringify({ keys: [], pad: "a".repeat(300 * 1024) }));
      case "/chunked": {
        const text = JSON.stringify(KEY_SET);
        return respond(200, "", {}, [text.slice(0, 11), text.slice(11, 23), text.slice(23)]);
      }
      case "/bom":
        return respond(200, `\uFEFF${JSON.stringify(KEY_SET)}`);
      case "/gzip":
        return respond(200, JSON.stringify(KEY_SET), { "content-encoding": "gzip" });
      default:
        return respond(404, JSON.stringify({ error: "not_found" }));
    }
  });
});

afterAll(async () => {
  await Promise.all(
    [partner, redirectTarget].map(
      (d) => new Promise<void>((resolve) => d.server.close(() => resolve())),
    ),
  );
});

// ── Recorders (no mocking library, so the file runs unchanged under `bun test`) ──────────────────────
/** A resolver that answers `answerSets[n]` on its n-th call (the last set repeats) and records every call. */
function recordingResolver(...answerSets: ReadonlyArray<readonly string[]>) {
  const calls: string[] = [];
  const resolver: HostResolver = async (host) => {
    const set = answerSets[Math.min(calls.length, answerSets.length - 1)] ?? [];
    calls.push(host);
    return set.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };
  return { resolver, calls };
}

function recordRefusals() {
  const refusals: Array<[DestinationRefusal, string]> = [];
  return { refusals, onRefused: (r: DestinationRefusal, host: string) => refusals.push([r, host]) };
}

/** A fetcher aimed at the loopback double: the name resolves to 127.0.0.1 (via the injected resolver, never
 *  real DNS) and the self-signed certificate is trusted. */
const toDouble = (resolver: HostResolver = recordingResolver(["127.0.0.1"]).resolver) =>
  createHttpFhirJwksFetcher({ policy: LOOPBACK_OK, resolver, ca: tlsMaterial.cert });

const partnerUri = (path: string, host = PARTNER_HOST) => `https://${host}:${partner.port}${path}`;

describe("the JWKS fetch on a real socket", () => {
  it("fetches the key set from the checked address, verifying TLS against the URL's host", async () => {
    if (process.env.OUTBOUND_WIRE_EXPECT_BUN === "1") expect(process.versions.bun).toBeTruthy();
    const { resolver, calls } = recordingResolver(["127.0.0.1"]);
    const before = partner.requests.length;

    const keys = await toDouble(resolver).fetch(partnerUri("/jwks.json"));

    expect(keys).toEqual(KEY_SET.keys);
    // The name was resolved exactly once and the request reached the double under the URL's host.
    expect(calls).toEqual([PARTNER_HOST]);
    expect(partner.requests.slice(before)).toEqual([`${PARTNER_HOST}:${partner.port}`]);
  });

  it("refuses a certificate that does not match the URL's host even though the address is checked", async () => {
    const before = partner.requests.length;

    expect(await toDouble().fetch(partnerUri("/jwks.json", "other.example.test"))).toBeNull();

    expect(partner.requests.length).toBe(before); // the TLS handshake failed; no request was served
  });

  it("refuses a redirect and never contacts the redirect target (#1255)", async () => {
    expect(await toDouble().fetch(partnerUri("/redirect"))).toBeNull();

    expect(redirectTarget.requests).toHaveLength(0);
    expect(redirectTarget.connections).toBe(0);
  });

  it("never connects for a plaintext uri or one that carries credentials", async () => {
    const { resolver, calls } = recordingResolver(["127.0.0.1"]);
    const before = partner.connections;
    const fetcher = toDouble(resolver);

    expect(await fetcher.fetch(`http://${PARTNER_HOST}:${partner.port}/jwks.json`)).toBeNull();
    expect(
      await fetcher.fetch(`https://user:pw@${PARTNER_HOST}:${partner.port}/jwks.json`),
    ).toBeNull();

    expect(calls).toHaveLength(0);
    expect(partner.connections).toBe(before);
  });

  it.each([
    ["a 404", "/missing"],
    ["a body that is not JSON", "/junk"],
    ["a body without a keys array", "/no-keys"],
    ["a body over the size cap", "/big"],
    ["a compressed body (we ask for none)", "/gzip"],
  ])("returns null for %s", async (_label, path) => {
    expect(await toDouble().fetch(partnerUri(path))).toBeNull();
  });

  it.each([
    ["a chunked body", "/chunked"],
    ["a body that starts with a UTF-8 BOM", "/bom"],
  ])("reads %s", async (_label, path) => {
    expect(await toDouble().fetch(partnerUri(path))).toEqual(KEY_SET.keys);
  });

  it("falls through to the next CHECKED address when the first refuses the connection", async () => {
    // Nothing listens on [::1]:port (the double is bound to 127.0.0.1 only), and a host without IPv6 loopback
    // fails just as fast: either way the first answer fails at once and the next one is tried.
    const { resolver, calls } = recordingResolver(["::1", "127.0.0.1"]);

    expect(await toDouble(resolver).fetch(partnerUri("/jwks.json"))).toEqual(KEY_SET.keys);

    expect(calls).toHaveLength(1); // still one resolution
  });

  it("caches a positive result for the TTL and a failure not at all", async () => {
    const fetcher = toDouble();
    const before = partner.requests.length;

    expect(await fetcher.fetch(partnerUri("/jwks.json"))).toEqual(KEY_SET.keys);
    expect(await fetcher.fetch(partnerUri("/jwks.json"))).toEqual(KEY_SET.keys);
    expect(partner.requests.length - before).toBe(1);

    expect(await fetcher.fetch(partnerUri("/missing"))).toBeNull();
    expect(await fetcher.fetch(partnerUri("/missing"))).toBeNull();
    expect(partner.requests.length - before).toBe(3); // each failure went back to the wire
  });
});

describe("destination policy (#1254): a non-public host is refused before it is dialled", () => {
  // [name, uri, DNS answers for a NAME case (undefined for a literal / well-known name), expected refusal]
  type Case = readonly [string, () => string, readonly string[] | undefined, DestinationRefusal];
  const NAME = () => partnerUri("/jwks.json");
  const LOOP = "destination_loopback";
  const PRIV = "destination_private";
  const LINK = "destination_link_local";
  const META = "destination_metadata_host";
  const cases: readonly Case[] = [
    ["loopback IPv4 literal", () => `https://127.0.0.1:${partner.port}/x`, undefined, LOOP],
    ["loopback IPv6 literal", () => `https://[::1]:${partner.port}/x`, undefined, LOOP],
    ["loopback by name", () => `https://localhost:${partner.port}/x`, undefined, LOOP],
    [
      "loopback as a decimal integer",
      () => `https://2130706433:${partner.port}/x`,
      undefined,
      LOOP,
    ],
    ["IPv4-mapped loopback", () => `https://[::ffff:7f00:1]:${partner.port}/x`, undefined, LOOP],
    ["RFC1918 10/8 literal", () => "https://10.0.0.5/x", undefined, PRIV],
    ["RFC1918 172.16/12 literal", () => "https://172.16.0.9/x", undefined, PRIV],
    ["RFC1918 192.168/16 literal", () => "https://192.168.1.10/x", undefined, PRIV],
    ["link-local metadata literal", () => "https://169.254.169.254/latest", undefined, LINK],
    ["metadata hostname", () => "https://metadata.google.internal/v1/", undefined, META],
    ["a name that resolves to loopback", NAME, ["127.0.0.1"], LOOP],
    ["a name that resolves to RFC1918", NAME, ["10.0.0.5"], PRIV],
    ["a name that resolves to link-local", NAME, ["169.254.169.254"], LINK],
    ["a name that resolves to Azure WireServer", NAME, ["168.63.129.16"], META],
    ["a name that resolves to CGNAT metadata", NAME, ["100.100.100.200"], META],
    // One public answer does not launder a second, internal one.
    ["a name with one public and one private answer", NAME, ["8.8.8.8", "10.0.0.5"], PRIV],
  ];

  it.each(cases)(
    "%s → null, refused as expected, the double sees no connection",
    async (_name, uri, answers, expected) => {
      const { resolver, calls } = recordingResolver(answers ?? ["8.8.8.8"]);
      const { refusals, onRefused } = recordRefusals();
      const connectionsBefore = partner.connections;
      const url = uri();

      // The DEFAULT (production) policy: only the resolver is injected so no case touches real DNS.
      const fetcher = createHttpFhirJwksFetcher({ resolver, ca: tlsMaterial.cert, onRefused });
      expect(await fetcher.fetch(url)).toBeNull();

      expect(refusals).toEqual([[expected, new URL(url).hostname.replace(/^\[|\]$/g, "")]]);
      // A name is resolved exactly once; a literal or a well-known name is refused before any resolution.
      expect(calls).toHaveLength(answers ? 1 : 0);
      // For the loopback cases the double IS listening: a refusal that came after the connect would show here.
      expect(partner.connections).toBe(connectionsBefore);
    },
  );

  it("resolves the name once: a DNS answer that changes after the check cannot re-aim the dial", async () => {
    // First answer: the loopback double (allowed in this test's policy). Every later answer: metadata.
    const { resolver, calls } = recordingResolver(["127.0.0.1"], ["169.254.169.254"]);
    const { refusals, onRefused } = recordRefusals();
    const fetcher = createHttpFhirJwksFetcher({
      policy: LOOPBACK_OK,
      resolver,
      ca: tlsMaterial.cert,
      onRefused,
    });

    // The checked address is the one dialled: the request reaches the double after ONE resolution.
    expect(await fetcher.fetch(partnerUri("/jwks.json"))).toEqual(KEY_SET.keys);
    expect(calls).toHaveLength(1);

    // A later fetch (cache miss) is a fresh decision: it resolves to metadata now and is refused outright.
    const connectionsBefore = partner.connections;
    expect(await fetcher.fetch(partnerUri("/missing"))).toBeNull();
    expect(calls).toHaveLength(2);
    expect(refusals).toEqual([["destination_link_local", PARTNER_HOST]]);
    expect(partner.connections).toBe(connectionsBefore);
  });

  it("still fails closed, without reporting a policy refusal, when the resolver itself fails", async () => {
    const { refusals, onRefused } = recordRefusals();
    const failing: HostResolver = async () => {
      throw Object.assign(new Error("dns down"), { code: "EAI_AGAIN" });
    };
    const connectionsBefore = partner.connections;
    const fetcher = createHttpFhirJwksFetcher({
      resolver: failing,
      ca: tlsMaterial.cert,
      onRefused,
    });

    expect(await fetcher.fetch(partnerUri("/jwks.json"))).toBeNull();

    expect(refusals).toEqual([]);
    expect(partner.connections).toBe(connectionsBefore);
  });
});
