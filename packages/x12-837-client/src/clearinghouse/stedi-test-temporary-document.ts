const DOCUMENT_HOST = "stedi-default-core-artifacts.s3.us-east-1.amazonaws.com";
const ENGRACE_TEST_DOCUMENT_HOST =
  "stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com";
const MAX_URL_LENGTH = 8_192;
const MAX_DOCUMENT_BYTES = 1_048_576;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Explicit qualification-only account binding. The hostname is selected from the fixed account
 * mapping below; it is never accepted from the redirect or derived from an account label.
 */
export interface StediArtifactAccountBinding {
  readonly mode: "test";
  readonly credentialReference: "chartwarden-stedi-api-key";
  readonly fileExecutionId: string;
}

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
  | "path_not_allowed"
  | "account_binding_required"
  | "account_binding_invalid";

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

function validAccountBinding(value: unknown): value is StediArtifactAccountBinding {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const binding = value as Partial<StediArtifactAccountBinding>;
  return (
    binding.mode === "test" &&
    binding.credentialReference === "chartwarden-stedi-api-key" &&
    typeof binding.fileExecutionId === "string" &&
    UUID.test(binding.fileExecutionId)
  );
}

/**
 * Stedi's File Execution Input contract documents a temporary URL on one exact S3 host under
 * `/write/input/`. The generic documented host remains available to existing authorized callers.
 * The account-specific Engrace host is enabled only with the fixed Test account, credential
 * designation, and execution binding. The returned URL is for immediate in-memory use only.
 */
export function inspectStediTemporaryDocumentUrl(
  value: unknown,
  accountBinding?: StediArtifactAccountBinding,
): StediDocumentUrlInspection {
  if (typeof value !== "string" || !value) return refusal("missing_url", null, "unparseable");
  if (value.length > MAX_URL_LENGTH) return refusal("url_too_long", null, "unparseable");
  if (
    value.trim() !== value ||
    value.includes("\\") ||
    [...value].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code <= 0x20 || code === 0x7f || code > 0x7e;
    })
  )
    return refusal("malformed_url", null, "unparseable");
  if (!/^https?:\/\//i.test(value)) return refusal("malformed_url", null, "unparseable");

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refusal("malformed_url", null, "unparseable");
  }

  const host = url.hostname.toLowerCase();
  const authorityStart = value.indexOf("://") + 3;
  const authorityEnds = ["/", "?", "#"]
    .map((delimiter) => value.indexOf(delimiter, authorityStart))
    .filter((offset) => offset >= 0);
  const authorityEnd = authorityEnds.length > 0 ? Math.min(...authorityEnds) : value.length;
  const rawAuthority = value.slice(authorityStart, authorityEnd);
  const rawPathStart = value.indexOf("/", authorityStart);
  const rawQueryStart = value.indexOf("?", authorityStart);
  const rawPath =
    rawPathStart >= 0 && (rawQueryStart < 0 || rawPathStart < rawQueryStart)
      ? value.slice(rawPathStart, rawQueryStart < 0 ? value.length : rawQueryStart)
      : "";
  const rawSearch = rawQueryStart < 0 ? "" : value.slice(rawQueryStart);
  const pathClass = /^\/write\/input\/[A-Za-z0-9._~-]{1,256}$/.test(url.pathname)
    ? "write_input"
    : "other";
  if (host === ENGRACE_TEST_DOCUMENT_HOST) {
    if (!validAccountBinding(accountBinding))
      return refusal(
        accountBinding === undefined ? "account_binding_required" : "account_binding_invalid",
        host,
        pathClass,
      );
  } else if (host !== DOCUMENT_HOST) return refusal("host_not_allowed", host, pathClass);
  if (url.protocol !== "https:") return refusal("https_required", host, pathClass);
  if (rawAuthority.includes("@") || url.username || url.password)
    return refusal("userinfo_forbidden", host, pathClass);
  if (rawAuthority.includes("%")) return refusal("malformed_url", host, pathClass);
  if (url.port) return refusal("port_forbidden", host, pathClass);
  if (value.includes("#") || url.hash) return refusal("fragment_forbidden", host, pathClass);
  if (!url.search) return refusal("signed_query_required", host, pathClass);
  if (rawPath !== url.pathname || pathClass !== "write_input" || url.pathname.includes("/../"))
    return refusal("path_not_allowed", host, pathClass);
  if (rawSearch !== url.search) return refusal("malformed_url", host, pathClass);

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

/** Validate the documented JSON body and/or Location header; if both exist they must agree. */
export function inspectStediInputRedirect(
  input: {
    readonly status: number;
    readonly body: Uint8Array;
    readonly locationHeader: string | null;
  },
  accountBinding?: StediArtifactAccountBinding,
): StediInputRedirectInspection {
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
  if (input.body.byteLength > 0) {
    try {
      const body: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(input.body),
      );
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
  }

  if (property === undefined && input.locationHeader === null)
    return {
      kind: "refused",
      reason: "missing_url",
      host: null,
      pathClass: "unparseable",
    };
  const document = inspectStediTemporaryDocumentUrl(
    property === undefined ? input.locationHeader : property,
    accountBinding,
  );
  if (document.kind === "refused") return document;

  if (input.locationHeader !== null) {
    const header = inspectStediTemporaryDocumentUrl(input.locationHeader, accountBinding);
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
        | "download_too_large"
        | "missing_body"
        | "incomplete_body"
        | "unsupported_content_encoding"
        | "partial_response_forbidden";
      readonly host: string | null;
      readonly pathClass: "write_input" | "other" | "unparseable";
      readonly status?: number;
    };

type BoundedReadResult =
  | { readonly kind: "read"; readonly bytes: Uint8Array }
  | { readonly kind: "too_large" }
  | { readonly kind: "missing_body" }
  | { readonly kind: "incomplete_body" }
  | { readonly kind: "unsupported_content_encoding" }
  | { readonly kind: "partial_response_forbidden" };

async function refusedBody(
  response: Response,
  kind: Exclude<BoundedReadResult["kind"], "read">,
): Promise<BoundedReadResult> {
  try {
    await response.body?.cancel();
  } catch {
    // Preserve the refusal if the runtime cannot cancel a failed response body.
  }
  return { kind };
}

export async function readBoundedStediInputBody(
  response: Response,
  maxBytes: number,
): Promise<BoundedReadResult> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_DOCUMENT_BYTES)
    return refusedBody(response, "too_large");
  const encoding = response.headers.get("content-encoding");
  if (encoding !== null && encoding.trim().toLowerCase() !== "identity")
    return refusedBody(response, "unsupported_content_encoding");
  if (response.headers.has("content-range"))
    return refusedBody(response, "partial_response_forbidden");
  const length = response.headers.get("content-length");
  let declaredLength: number | null = null;
  if (length !== null) {
    if (!/^\d+$/.test(length)) return refusedBody(response, "too_large");
    declaredLength = Number(length);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > maxBytes)
      return refusedBody(response, "too_large");
  }
  if (!response.body) return { kind: "missing_body" };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { kind: "too_large" };
    }
    chunks.push(chunk.value);
  }
  if (total === 0) return { kind: "missing_body" };
  if (declaredLength !== null && declaredLength !== total) return { kind: "incomplete_body" };
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "read", bytes: output };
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
  readonly accountBinding?: StediArtifactAccountBinding;
  readonly timeoutMs?: number;
}): Promise<StediTemporaryDocumentDownloadResult> {
  const inspected = inspectStediInputRedirect(input.redirectResponse, input.accountBinding);
  if (inspected.kind === "refused") return inspected;
  const timeoutMs = input.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15_000)
    return {
      kind: "refused",
      reason: "download_failed",
      host: inspected.url.hostname,
      pathClass: inspected.pathClass,
    };
  try {
    const response = await input.fetch(inspected.url, {
      method: "GET",
      headers: {},
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      try {
        await response.body?.cancel();
      } catch {
        // Status refusal does not depend on body cancellation support.
      }
      return {
        kind: "refused",
        reason: "download_failed",
        host: inspected.url.hostname,
        pathClass: inspected.pathClass,
        status: response.status,
      };
    }
    const read = await readBoundedStediInputBody(response, input.maxBytes);
    if (read.kind !== "read")
      return {
        kind: "refused",
        reason: read.kind === "too_large" ? "download_too_large" : read.kind,
        host: inspected.url.hostname,
        pathClass: inspected.pathClass,
        status: response.status,
      };
    return {
      kind: "downloaded",
      bytes: read.bytes,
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
