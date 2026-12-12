// packages/shared/src/net/pinned-https-fetch.ts — an HTTPS sender for a caller-named URL that holds to the shared
// destination policy (`./destination-policy`) on the wire, for a call site that SENDS a request (a POST) rather than
// reads a small document (M28's `fetchJwksJson` is the GET counterpart).
//
//   · The host is resolved ONCE, EVERY answer is checked against the policy, and the connection is dialled to a
//     checked ADDRESS over `node:tls`, never to the name: no window for a changed DNS answer between check and connect.
//     `servername` keeps SNI and certificate verification on the URL's host.
//   · `https:` only, no `user:pass@`. A redirect is never followed: a 3xx is returned to the caller as a status.
//   · One deadline covers the whole call (resolution, connect, handshake, response head). The caller's own abort
//     signal is honoured too.
//   · Only the response HEAD (status and headers, capped) is read; the body is never read and the socket is closed as
//     soon as the head is complete, so the call's time and memory do not depend on the body. The
//     returned `Response` has an empty body. Use this where the status line is the answer (a push service's 201 or 410).
//
// Why not `fetch` with a `lookup` hook or `https.request`: production's Bun 1.3.5 mishandles both (see
// `destination-policy.ts` and M28's `jwks-destination.ts`); `node:tls` is what M29's MLLP transport already dials there.
// `__tests__/outbound-pinned-https-wire.test.ts` runs this on a real socket under Node and under production's Bun.
import { isIP } from "node:net";
import { connect as tlsConnect } from "node:tls";
import {
  type DestinationPolicy,
  type DestinationRefusal,
  type HostResolver,
  hostOfUrl,
  resolveDestination,
} from "./destination-policy";

const DEFAULT_TIMEOUT_MS = 15_000;
/** A status line and headers are a few hundred bytes; the cap bounds the memory a response head can use (the head only: body bytes after it are never kept). */
const DEFAULT_MAX_HEAD_BYTES = 16 * 1024;
const HEAD_END = "\r\n\r\n";
/** Header names this sender owns: a caller-supplied value would desynchronise the framing it writes itself. */
const OWNED_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding"]);

/** A refusal label: the shared policy's, or an unusable url (not https, credentials, whitespace, unparseable). */
export type PinnedFetchRefusal = DestinationRefusal | "destination_invalid_url";

/** The destination is not allowed: terminal for the caller (retrying it cannot succeed). */
export class DestinationRefusedError extends Error {
  readonly code: PinnedFetchRefusal;
  constructor(code: PinnedFetchRefusal) {
    super(code);
    this.name = "DestinationRefusedError";
    this.code = code;
  }
}

export interface PinnedHttpsFetchOptions {
  /** Which addresses may be dialled. A public partner endpoint: `{ allowLoopback: false, allowPrivate: false }`. */
  readonly policy: DestinationPolicy;
  /** DNS seam; defaults to the system resolver. */
  readonly resolver?: HostResolver;
  /** Extra trusted CA (PEM): a seam for a loopback TLS double. Production uses the system roots. */
  readonly ca?: string;
  /** Called when the policy refuses a destination: the fixed label and the host (no path, no PHI). */
  readonly onRefused?: (refusal: DestinationRefusal, host: string) => void;
  /** Deadline for the whole call. Default 15 s. */
  readonly timeoutMs?: number;
  /** Largest response head accepted, status line through the blank line that ends the headers. Default 16 KiB. */
  readonly maxHeadBytes?: number;
}

type PinnedFetch = (url: string, init?: RequestInit) => Promise<Response>;

function abortError(): Error {
  return Object.assign(new Error("aborted"), { name: "AbortError" });
}

function parseHttpsUrl(raw: string): URL {
  try {
    const url = new URL(raw);
    // The request line is built by hand: refuse anything the URL parser did not normalise away.
    const bad =
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      /\s/.test(`${url.pathname}${url.search}${url.host}`);
    if (!bad) return url;
  } catch {
    // fall through to the refusal
  }
  throw new DestinationRefusedError("destination_invalid_url");
}

function requestBytes(url: URL, init: RequestInit): Buffer {
  const body = init.body;
  const payload =
    body === undefined || body === null
      ? Buffer.alloc(0)
      : typeof body === "string"
        ? Buffer.from(body, "utf8")
        : body instanceof Uint8Array
          ? Buffer.from(body)
          : null;
  if (payload === null) throw new TypeError("pinned fetch: body must be a string or bytes");
  const method = (init.method ?? "GET").toUpperCase();
  const lines = [`${method} ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`];
  for (const [name, value] of new Headers(init.headers)) {
    if (!OWNED_HEADERS.has(name.toLowerCase())) lines.push(`${name}: ${value}`);
  }
  lines.push(`Content-Length: ${payload.length}`, "Connection: close");
  return Buffer.concat([Buffer.from(`${lines.join("\r\n")}${HEAD_END}`, "latin1"), payload]);
}

function parseHead(raw: Buffer): { status: number; headers: Headers } | null {
  const [statusLine = "", ...lines] = raw.toString("latin1").split("\r\n");
  const status = Number(/^HTTP\/1\.[01] (\d{3})\b/.exec(statusLine)?.[1]);
  // `Response` refuses 1xx and anything outside 200-599; an interim or malformed status is a failure here.
  if (!Number.isInteger(status) || status < 200 || status > 599) return null;
  const headers = new Headers();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    try {
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    } catch {
      // an invalid header from the peer is dropped, never fatal
    }
  }
  return { status, headers };
}

type Attempt =
  | { readonly connected: false }
  | { readonly connected: true; readonly head: { status: number; headers: Headers } | null };

/** One request dialled to ONE checked address. `connected:false` = the TCP or TLS handshake failed, so the caller may
 *  try the next checked address; `head:null` = no usable response head (reset, oversize, abort, malformed). */
function requestVia(
  url: URL,
  address: string,
  request: Buffer,
  signal: AbortSignal,
  ca: string | undefined,
  maxHeadBytes: number,
): Promise<Attempt> {
  const host = hostOfUrl(url);
  return new Promise((resolve) => {
    let received = Buffer.alloc(0);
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
    const onAbort = (): void => settle({ connected: true, head: null });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();

    socket.once("secureConnect", () => {
      secure = true;
      socket.write(request);
    });
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      // The cap is on the HEAD (status line, headers and the blank line that ends them): only the first `maxHeadBytes`
      // are searched, so body bytes that share a read with a small head do not count against it. Nothing past the head is
      // kept: the socket is closed as soon as the head is found or the cap is passed.
      const head = received.subarray(0, maxHeadBytes);
      const end = head.indexOf(HEAD_END);
      if (end !== -1) return settle({ connected: true, head: parseHead(head.subarray(0, end)) });
      if (received.length > maxHeadBytes) settle({ connected: true, head: null });
    });
    const closed = (): void =>
      settle(secure ? { connected: true, head: null } : { connected: false });
    // `on`, not `once`: a second error after the first would otherwise be an uncaught exception.
    socket.on("error", closed);
    socket.once("close", closed);
  });
}

/** A `fetch`-shaped sender bound to a destination policy. Rejects with {@link DestinationRefusedError} for a refused
 *  destination (terminal), with an `AbortError` at the deadline, and with a plain `Error` for any other failure. */
export function createPinnedHttpsFetch(opts: PinnedHttpsFetchOptions): PinnedFetch {
  const maxHeadBytes = opts.maxHeadBytes ?? DEFAULT_MAX_HEAD_BYTES;
  return async (rawUrl, init = {}) => {
    const url = parseHttpsUrl(rawUrl);
    const request = requestBytes(url, init);
    const host = hostOfUrl(url);

    const controller = new AbortController();
    const abort = (): void => controller.abort();
    const timer = setTimeout(abort, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    init.signal?.addEventListener("abort", abort, { once: true });
    if (init.signal?.aborted) abort();
    const { signal } = controller;
    try {
      // One deadline for the whole call, DNS included (a slow nameserver does not extend the call past the OS resolver's own timeout).
      const timedOut = new Promise<null>((resolve) =>
        signal.addEventListener("abort", () => resolve(null), { once: true }),
      );
      const resolved = await Promise.race([
        resolveDestination(host, opts.policy, opts.resolver),
        timedOut,
      ]);
      if (resolved === null) throw abortError();
      if ("refused" in resolved) {
        opts.onRefused?.(resolved.refused, host);
        throw new DestinationRefusedError(resolved.refused);
      }
      if ("error" in resolved) throw resolved.error;
      // Answers are tried in order so a dual-stack name whose AAAA fails FAST still reaches its A record; every address tried was checked.
      for (const { address } of resolved.addresses) {
        const attempt = await requestVia(url, address, request, signal, opts.ca, maxHeadBytes);
        if (!attempt.connected) continue;
        if (signal.aborted) throw abortError();
        if (!attempt.head) throw new Error("no usable response from the destination");
        return new Response(null, attempt.head);
      }
      if (signal.aborted) throw abortError();
      throw new Error("destination unreachable");
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener("abort", abort);
    }
  };
}
