const DOCUMENT_HOST = "stedi-default-core-artifacts.s3.us-east-1.amazonaws.com";
const MAX_URL_LENGTH = 8_192;

export type StediDocumentUrlRefusal =
  | "missing_url"
  | "malformed_url"
  | "url_too_long"
  | "host_not_allowed"
  | "https_required"
  | "userinfo_forbidden"
  | "port_forbidden"
  | "fragment_forbidden"
  | "signed_query_required"
  | "path_not_allowed";

export type StediDocumentUrlInspection =
  | { readonly kind: "allowed"; readonly url: URL; readonly pathClass: "write_input" }
  | {
      readonly kind: "refused";
      readonly reason: StediDocumentUrlRefusal;
      readonly host: string | null;
      readonly pathClass: "write_input" | "other" | "unparseable";
    };

function refusal(
  reason: StediDocumentUrlRefusal,
  host: string | null,
  pathClass: StediDocumentUrlInspection["pathClass"],
): StediDocumentUrlInspection {
  return { kind: "refused", reason, host, pathClass };
}

/**
 * Stedi's File Execution Input contract documents a temporary URL on one exact S3 host under
 * `/write/input/`. This intentionally excludes other AWS hosts, buckets, prefixes and redirects.
 * The returned URL is for immediate in-memory use only; callers must never persist or log it.
 */
export function inspectStediTemporaryDocumentUrl(value: unknown): StediDocumentUrlInspection {
  if (typeof value !== "string" || !value) return refusal("missing_url", null, "unparseable");
  if (value.length > MAX_URL_LENGTH) return refusal("url_too_long", null, "unparseable");

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refusal("malformed_url", null, "unparseable");
  }

  const host = url.hostname.toLowerCase();
  const pathClass = /^\/write\/input\/[A-Za-z0-9._~-]{1,256}$/.test(url.pathname)
    ? "write_input"
    : "other";
  if (host !== DOCUMENT_HOST) return refusal("host_not_allowed", host, pathClass);
  if (url.protocol !== "https:") return refusal("https_required", host, pathClass);
  if (url.username || url.password) return refusal("userinfo_forbidden", host, pathClass);
  if (url.port) return refusal("port_forbidden", host, pathClass);
  if (url.hash) return refusal("fragment_forbidden", host, pathClass);
  if (!url.search) return refusal("signed_query_required", host, pathClass);
  if (pathClass !== "write_input" || url.pathname.includes("/../"))
    return refusal("path_not_allowed", host, pathClass);

  return { kind: "allowed", url, pathClass };
}

export type StediInputRedirectInspection =
  | { readonly kind: "allowed"; readonly url: URL; readonly pathClass: "write_input" }
  | {
      readonly kind: "refused";
      readonly reason: StediDocumentUrlRefusal | "not_redirect" | "malformed_redirect_body";
      readonly host: string | null;
      readonly pathClass: "write_input" | "other" | "unparseable";
    };

/** Validate the documented JSON body and, when present, require Location to name the same URL. */
export function inspectStediInputRedirect(input: {
  readonly status: number;
  readonly body: Uint8Array;
  readonly locationHeader: string | null;
}): StediInputRedirectInspection {
  if (input.status !== 302)
    return { kind: "refused", reason: "not_redirect", host: null, pathClass: "unparseable" };
  if (input.body.byteLength > 16_384)
    return {
      kind: "refused",
      reason: "malformed_redirect_body",
      host: null,
      pathClass: "unparseable",
    };

  let property: unknown;
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(input.body));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    property = (body as { documentDownloadUrl?: unknown }).documentDownloadUrl;
  } catch {
    return {
      kind: "refused",
      reason: "malformed_redirect_body",
      host: null,
      pathClass: "unparseable",
    };
  }

  const document = inspectStediTemporaryDocumentUrl(property);
  if (document.kind === "refused") return document;

  if (input.locationHeader !== null) {
    const header = inspectStediTemporaryDocumentUrl(input.locationHeader);
    if (header.kind === "refused") return header;
    if (header.url.href !== document.url.href)
      return {
        kind: "refused",
        reason: "malformed_redirect_body",
        host: header.url.hostname,
        pathClass: header.pathClass,
      };
  }
  return document;
}

export interface StediTemporaryDocumentDownload {
  readonly kind: "downloaded";
  readonly bytes: Uint8Array;
  readonly status: number;
  readonly host: string;
  readonly pathClass: "write_input";
}

export type StediTemporaryDocumentDownloadResult =
  | StediTemporaryDocumentDownload
  | {
      readonly kind: "refused";
      readonly reason:
        | StediDocumentUrlRefusal
        | "not_redirect"
        | "malformed_redirect_body"
        | "download_failed"
        | "download_too_large";
      readonly host: string | null;
      readonly pathClass: "write_input" | "other" | "unparseable";
      readonly status?: number;
    };

async function readBounded(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return null;
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(chunk.value);
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

/** One bounded download. Redirects, ambient credentials, cookies and referrers are not forwarded. */
export async function downloadStediInputDocument(input: {
  readonly redirectResponse: {
    readonly status: number;
    readonly body: Uint8Array;
    readonly locationHeader: string | null;
  };
  readonly fetch: typeof fetch;
  readonly maxBytes: number;
}): Promise<StediTemporaryDocumentDownloadResult> {
  const inspected = inspectStediInputRedirect(input.redirectResponse);
  if (inspected.kind === "refused") return inspected;
  try {
    const response = await input.fetch(inspected.url, {
      method: "GET",
      headers: {},
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status >= 300 && response.status < 400)
      return {
        kind: "refused",
        reason: "download_failed",
        host: inspected.url.hostname,
        pathClass: inspected.pathClass,
        status: response.status,
      };
    if (!response.ok)
      return {
        kind: "refused",
        reason: "download_failed",
        host: inspected.url.hostname,
        pathClass: inspected.pathClass,
        status: response.status,
      };
    const bytes = await readBounded(response, input.maxBytes);
    if (bytes === null)
      return {
        kind: "refused",
        reason: "download_too_large",
        host: inspected.url.hostname,
        pathClass: inspected.pathClass,
        status: response.status,
      };
    return {
      kind: "downloaded",
      bytes,
      status: response.status,
      host: inspected.url.hostname,
      pathClass: inspected.pathClass,
    };
  } catch {
    return {
      kind: "refused",
      reason: "download_failed",
      host: inspected.url.hostname,
      pathClass: inspected.pathClass,
    };
  }
}
