// apps/backend/src/modules/28-fhir/routes/jwks-destination.ts — where a SMART Backend Services `jwks_uri` may
// point, enforced at registration and again on every fetch (#1254).
//
// The `jwks_uri` is PARTNER-supplied and the API tier fetches it. Requiring `https://` and refusing redirects
// (#1255) is not enough: a uri naming loopback, a private or link-local address, a cloud-metadata name, or a
// name that RESOLVES to one, makes the API tier probe the internal network (blind SSRF — the body is never
// reflected, but the connect and the status are an oracle). A JWKS host is a PUBLIC partner endpoint, so the
// shared destination policy (`@chartwarden/shared/net`, lifted from M29) runs with private ranges refused.
//
//   · `jwksUriRefusal` — registration: classify the host the admin typed (a literal address, `localhost`, a
//     well-known metadata name). It does NOT resolve the name: DNS can change after registration, so a lookup
//     here is early feedback at best; it would also hand a tenant admin an oracle for which names the API tier
//     resolves to internal addresses, and tie up resolver threads. The fetch below is the control.
//   · `fetchJwksJson` — fetch: resolve the name ONCE, check EVERY answer, then `tls.connect` to a checked address
//     OURSELVES and never re-resolve — no window for a changed answer (DNS rebinding). `servername` keeps SNI
//     and certificate verification on the URL's host, not the address. The HTTP/1.1 GET on top is a few lines
//     because a JWKS is one small JSON document; it never follows a redirect (a 30x is a non-2xx, refused).
//     Every refusal is reported through `onRefused` (a fixed label plus the host, no PHI): the caller sees `null`.
//
// WHY NOT `https.request`. Pinning the dial through it depends on what the RUNTIME does with `lookup` or
// `createConnection`, and production's Bun 1.3.5 (`oven/bun:1.3.5`) does the wrong thing with both: `lookup`
// gets the request rewritten to the resolved IP and the certificate verified against THAT (every real partner
// certificate fails), and `createConnection` is ignored, so the name is dialled through system DNS with no
// check. Node and Bun 1.4 honour both, so a Node-only test would have shipped a fetch that never worked or
// never checked. `node:tls` is what M29's MLLP transport already dials on that runtime, and
// `__tests__/outbound-m28-jwks-wire.test.ts` runs this on production's Bun in CI (`test:outbound-wire:bun`).
import { isIP } from "node:net";
import { connect as tlsConnect } from "node:tls";
import {
  type DestinationPolicy,
  type DestinationRefusal,
  type HostResolver,
  classifyHostname,
  hostOfUrl,
  resolveDestination,
} from "@chartwarden/shared/net";

/** A JWKS host is a public partner endpoint: no loopback, no private ranges, never link-local/metadata. */
export const JWKS_DESTINATION_POLICY: DestinationPolicy = {
  allowLoopback: false,
  allowPrivate: false,
};

const JWKS_TIMEOUT_MS = 5000;
/** A key set is a few KB; the cap (headers included) stops a hostile host streaming the API tier out of memory. */
const JWKS_MAX_BYTES = 256 * 1024;

export interface JwksTransportOptions {
  /** Defaults to {@link JWKS_DESTINATION_POLICY}. Tests loosen it to reach a loopback TLS double. */
  readonly policy?: DestinationPolicy;
  /** DNS seam; defaults to the system resolver. */
  readonly resolver?: HostResolver;
  /** Extra trusted CA (PEM) — a seam for a loopback TLS test double; production uses the system roots. */
  readonly ca?: string;
  /** Called when the destination policy refuses a fetch: the fixed refusal label and the JWKS host. */
  readonly onRefused?: (refusal: DestinationRefusal, host: string) => void;
}

function parseHttpsUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    // `https` only (see token-mint.ts) and no `user:pass@` (we would not send it; fetch refuses it too).
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
    // The request line below is built from these by hand. `URL` already percent-encodes whitespace and drops
    // CR/LF; refuse any that survive rather than depend on every runtime's parser being that strict.
    if (/\s/.test(`${url.pathname}${url.search}${url.host}`)) return null;
    return url;
  } catch {
    return null;
  }
}

/** Registration-time check on the host as typed. null = acceptable; otherwise the refusal label. */
export function jwksUriRefusal(
  jwksUri: string,
  policy: DestinationPolicy = JWKS_DESTINATION_POLICY,
): DestinationRefusal | null {
  try {
    return classifyHostname(hostOfUrl(new URL(jwksUri)), policy);
  } catch {
    return null; // shape is the request schema's job
  }
}

/** Decode a `Transfer-Encoding: chunked` body; null if it is malformed or truncated. */
function dechunk(raw: Buffer): Buffer | null {
  const parts: Buffer[] = [];
  let pos = 0;
  for (;;) {
    const eol = raw.indexOf("\r\n", pos);
    if (eol === -1) return null;
    const size = Number.parseInt(raw.toString("latin1", pos, eol).split(";")[0]?.trim() ?? "", 16);
    if (!Number.isInteger(size) || size < 0) return null;
    if (size === 0) return Buffer.concat(parts);
    pos = eol + 2;
    if (pos + size > raw.length) return null;
    parts.push(raw.subarray(pos, pos + size));
    pos += size + 2; // the chunk and its trailing CRLF
  }
}

/** Parse a complete `Connection: close` HTTP/1.1 response into its JSON body; null unless it is a 2xx JSON
 *  document with an identity encoding. A redirect, an error status, a compressed or malformed body is null. */
function parseJsonResponse(raw: Buffer): unknown {
  const headEnd = raw.indexOf("\r\n\r\n");
  if (headEnd === -1) return null;
  const [statusLine = "", ...headerLines] = raw.toString("latin1", 0, headEnd).split("\r\n");
  const status = /^HTTP\/1\.[01] (\d{3})\b/.exec(statusLine)?.[1];
  if (!status || Number(status) < 200 || Number(status) >= 300) return null;
  const headers = new Map<string, string>();
  for (const line of headerLines) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  const encoding = headers.get("content-encoding");
  if (encoding && encoding.toLowerCase() !== "identity") return null;
  const body = raw.subarray(headEnd + 4);
  const decoded = /\bchunked\b/i.test(headers.get("transfer-encoding") ?? "")
    ? dechunk(body)
    : body;
  if (!decoded) return null;
  try {
    // `fetch().json()` strips a UTF-8 BOM, so a partner whose server emits one must not start failing.
    return JSON.parse(decoded.toString("utf8").replace(/^\uFEFF/, "")) as unknown;
  } catch {
    return null;
  }
}

/** One GET dialled to ONE already-checked address. `done:false` = the connection or TLS handshake failed, so
 *  the caller may try the next checked address; `done:true` carries the parsed body or null. */
type Attempt = { readonly done: false } | { readonly done: true; readonly value: unknown };

function requestVia(
  url: URL,
  address: string,
  signal: AbortSignal,
  ca: string | undefined,
): Promise<Attempt> {
  const host = hostOfUrl(url);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let secure = false;
    let settled = false;
    const socket = tlsConnect({
      host: address,
      port: Number(url.port || 443),
      // SNI and certificate verification on the URL's host, never the address (and never an IP literal).
      ...(isIP(host) === 0 ? { servername: host } : {}),
      ...(ca ? { ca } : {}),
    });
    const settle = (attempt: Attempt): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(attempt);
    };
    const onAbort = (): void => settle({ done: true, value: null });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();

    socket.once("secureConnect", () => {
      secure = true;
      socket.write(
        `GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\nUser-Agent: chartwarden-jwks\r\nAccept: application/json\r\nConnection: close\r\n\r\n`,
      );
    });
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > JWKS_MAX_BYTES) {
        settle({ done: true, value: null });
        return;
      }
      chunks.push(chunk);
    });
    // `Connection: close`: the response ends when the server closes. A reset before the handshake finished is
    // a connect failure (try the next checked address); after it, the answer is whatever was read.
    socket.once("end", () =>
      settle({ done: true, value: parseJsonResponse(Buffer.concat(chunks)) }),
    );
    // `on`, not `once`: a second error after the first would otherwise be an uncaught exception.
    socket.on("error", () => settle(secure ? { done: true, value: null } : { done: false }));
    socket.once("close", () => settle(secure ? { done: true, value: null } : { done: false }));
  });
}

/** GET the JWKS body as parsed JSON. null on ANY refusal, error, non-2xx (a 3xx included), oversize or
 *  unparseable body; the caller decides what a non-key-set body means. */
export async function fetchJwksJson(
  jwksUri: string,
  opts: JwksTransportOptions = {},
): Promise<unknown> {
  const policy = opts.policy ?? JWKS_DESTINATION_POLICY;
  const url = parseHttpsUrl(jwksUri);
  if (!url) return null;
  const host = hostOfUrl(url);
  // One deadline for the whole fetch, DNS included (a partner running a tarpit nameserver must not hold a
  // resolver thread and a token request for the OS resolver's own, much longer, timeout).
  const signal = AbortSignal.timeout(JWKS_TIMEOUT_MS);
  const timedOut = new Promise<null>((resolve) =>
    signal.addEventListener("abort", () => resolve(null), { once: true }),
  );
  // Resolve ONCE and check EVERY answer (a literal or a well-known name is judged without resolving).
  const resolved = await Promise.race([resolveDestination(host, policy, opts.resolver), timedOut]);
  if (resolved === null) return null;
  if ("refused" in resolved) {
    opts.onRefused?.(resolved.refused, host);
    return null;
  }
  if ("error" in resolved) return null;
  // The answers are tried in order, so a dual-stack name whose AAAA record fails FAST (no route, reset) still
  // reaches its A record; an address that is silently dropped uses the whole deadline instead. Every address
  // tried was checked.
  for (const { address } of resolved.addresses) {
    const attempt = await requestVia(url, address, signal, opts.ca);
    if (attempt.done) return attempt.value;
  }
  return null;
}
