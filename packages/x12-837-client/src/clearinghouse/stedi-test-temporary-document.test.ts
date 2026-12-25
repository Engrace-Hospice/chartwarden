import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type StediArtifactAccountBinding,
  downloadStediInputDocument,
  inspectStediInputRedirect,
  inspectStediTemporaryDocumentUrl,
} from "./stedi-test-temporary-document";

const goodUrl =
  "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/06bdccdc-4aaa-4aaa-8abc-123456789abc?X-Amz-Signature=fixture";
const accountUrl =
  "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/06bdccdc-4aaa-4aaa-8abc-123456789abc?X-Amz-Credential=fixture%2Fscope&X-Amz-Signature=synthetic-sentinel";
const accountBinding = {
  mode: "test",
  credentialReference: "chartwarden-stedi-api-key",
  fileExecutionId: "1613f670-8414-4db3-aec9-e30c2984cba6",
} as const;
const body = (url: unknown) =>
  new TextEncoder().encode(JSON.stringify({ documentDownloadUrl: url }));

describe("Stedi temporary file-execution document boundary", () => {
  it("accepts the documented exact host and write/input path", () => {
    expect(inspectStediTemporaryDocumentUrl(goodUrl)).toMatchObject({
      kind: "allowed",
      pathClass: "write_input",
      url: { hostname: "stedi-default-core-artifacts.s3.us-east-1.amazonaws.com" },
    });
  });

  it.each([
    [
      "hostname suffix spoof",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com.attacker.test/write/input/id?sig=x",
      "host_not_allowed",
    ],
    [
      "subdomain spoof",
      "https://x.stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "host_not_allowed",
    ],
    [
      "other bucket",
      "https://other-bucket.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "host_not_allowed",
    ],
    [
      "account-specific Stedi bucket without a binding",
      "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "account_binding_required",
    ],
    [
      "wrong region",
      "https://stedi-default-core-artifacts.s3.us-west-2.amazonaws.com/write/input/id?sig=x",
      "host_not_allowed",
    ],
    [
      "unexpected path",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/other/input/id?sig=x",
      "path_not_allowed",
    ],
    [
      "read path not documented for this boundary",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/read/input/id?sig=x",
      "path_not_allowed",
    ],
    [
      "userinfo",
      "https://user:pass@stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "userinfo_forbidden",
    ],
    [
      "empty userinfo delimiter",
      "https://@stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "userinfo_forbidden",
    ],
    [
      "percent-encoded hostname",
      "https://%73tedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "malformed_url",
    ],
    [
      "plain HTTP",
      "http://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "https_required",
    ],
    [
      "explicit port",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com:444/write/input/id?sig=x",
      "port_forbidden",
    ],
    [
      "missing signed query",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id",
      "signed_query_required",
    ],
    [
      "fragment",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x#fragment",
      "fragment_forbidden",
    ],
    [
      "empty fragment delimiter",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x#",
      "fragment_forbidden",
    ],
    [
      "path traversal",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/..?sig=x",
      "path_not_allowed",
    ],
    [
      "normalized dot-segment traversal",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/safe/../id?sig=x",
      "path_not_allowed",
    ],
    [
      "encoded traversal",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/%2e%2e/id?sig=x",
      "path_not_allowed",
    ],
    [
      "backslash ambiguity",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com\\@attacker.test/write/input/id?sig=x",
      "malformed_url",
    ],
    ["IP-literal destination", "https://127.0.0.1/write/input/id?sig=x", "host_not_allowed"],
  ] as const)("refuses %s", (_name, url, reason) => {
    expect(inspectStediTemporaryDocumentUrl(url)).toMatchObject({
      kind: "refused",
      reason,
    });
  });

  it("accepts the exact Engrace account bucket only with its Test key and execution binding", () => {
    expect(inspectStediTemporaryDocumentUrl(accountUrl, accountBinding)).toMatchObject({
      kind: "allowed",
      pathClass: "write_input",
      url: {
        hostname: "stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com",
        search: "?X-Amz-Credential=fixture%2Fscope&X-Amz-Signature=synthetic-sentinel",
      },
    });
    for (const invalid of [
      { ...accountBinding, mode: "production" },
      { ...accountBinding, credentialReference: "wardenx-stedi-api" },
      { ...accountBinding, fileExecutionId: "not-an-execution-id" },
    ] as unknown[])
      expect(
        inspectStediTemporaryDocumentUrl(accountUrl, invalid as StediArtifactAccountBinding),
      ).toMatchObject({
        kind: "refused",
        reason: "account_binding_invalid",
      });
    for (const deceptiveHost of [
      "stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com.attacker.test",
      "x.stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com",
      "stedi-default-core-artifacts-999999999999.s3.us-east-1.amazonaws.com",
      "stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com.attacker",
    ])
      expect(
        inspectStediTemporaryDocumentUrl(
          `https://${deceptiveHost}/write/input/id?X-Amz-Signature=synthetic`,
          accountBinding,
        ),
      ).toMatchObject({ kind: "refused", reason: "host_not_allowed" });
  });

  it("requires a valid 302 JSON documentDownloadUrl and rejects conflicting redirect metadata", () => {
    expect(
      inspectStediInputRedirect({ status: 302, body: body(goodUrl), locationHeader: null }),
    ).toMatchObject({ kind: "allowed", pathClass: "write_input" });
    expect(
      inspectStediInputRedirect({ status: 302, body: body(goodUrl), locationHeader: goodUrl }),
    ).toMatchObject({ kind: "allowed" });
    expect(
      inspectStediInputRedirect({
        status: 302,
        body: body(goodUrl),
        locationHeader: "https://attacker.test/write/input/id?sig=x",
      }),
    ).toMatchObject({ kind: "refused", reason: "host_not_allowed" });
    expect(
      inspectStediInputRedirect({ status: 302, body: body(undefined), locationHeader: null }),
    ).toMatchObject({ kind: "refused", reason: "missing_url" });
    expect(
      inspectStediInputRedirect({
        status: 302,
        body: new TextEncoder().encode("not-json"),
        locationHeader: null,
      }),
    ).toMatchObject({ kind: "refused", reason: "malformed_redirect_body" });
    expect(
      inspectStediInputRedirect({ status: 200, body: body(goodUrl), locationHeader: null }),
    ).toMatchObject({ kind: "refused", reason: "not_redirect" });
  });

  it("downloads once without auth, cookies, referrer or redirect following", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const result = await downloadStediInputDocument({
      redirectResponse: { status: 302, body: body(goodUrl), locationHeader: null },
      maxBytes: 32,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return new Response("synthetic x12");
      }) as typeof fetch,
    });
    expect(result).toMatchObject({ kind: "downloaded", status: 200, pathClass: "write_input" });
    expect(
      new TextDecoder().decode(result.kind === "downloaded" ? result.bytes : new Uint8Array()),
    ).toBe("synthetic x12");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init).toMatchObject({
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(calls[0]?.init?.headers).has("authorization")).toBe(false);
    expect(new Headers(calls[0]?.init?.headers).has("cookie")).toBe(false);
  });

  it("aborts the storage request at its bounded timeout and sanitizes the transport error", async () => {
    const observed: { signal?: AbortSignal } = {};
    const result = await downloadStediInputDocument({
      redirectResponse: { status: 302, body: body(accountUrl), locationHeader: accountUrl },
      accountBinding,
      maxBytes: 128,
      timeoutMs: 1,
      fetch: ((_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!(signal instanceof AbortSignal)) {
            reject(new Error("missing timeout signal"));
            return;
          }
          observed.signal = signal;
          if (signal.aborted) {
            reject(new Error(accountUrl));
            return;
          }
          signal.addEventListener("abort", () => reject(new Error(accountUrl)), { once: true });
        })) as typeof fetch,
    });
    expect(result).toMatchObject({ kind: "refused", reason: "download_failed" });
    expect(observed.signal?.aborted).toBe(true);
    expect(JSON.stringify(result)).not.toContain("synthetic-sentinel");
  });

  it("refuses the account URL before storage fetch when account or execution binding is missing", async () => {
    let storageCalls = 0;
    const result = await downloadStediInputDocument({
      redirectResponse: { status: 302, body: body(accountUrl), locationHeader: accountUrl },
      maxBytes: 128,
      fetch: (async () => {
        storageCalls += 1;
        return new Response("synthetic x12");
      }) as typeof fetch,
    });
    expect(result).toMatchObject({ kind: "refused", reason: "account_binding_required" });
    expect(storageCalls).toBe(0);
    expect(JSON.stringify(result)).not.toContain("synthetic-sentinel");
    expect(JSON.stringify(result)).not.toContain("X-Amz-Signature");
  });

  it("refuses deceptive destinations before making any storage request", async () => {
    const rejectedUrls = [
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com.attacker.test/write/input/id?sig=x",
      "https://other-bucket.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "https://stedi-default-core-artifacts-999999999999.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "http://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com:444/write/input/id?sig=x",
      "https://user@stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/safe/../id?sig=x",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/%2e%2e/id?sig=x",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/id?sig=x#",
    ];
    let storageCalls = 0;
    for (const signedUrl of rejectedUrls) {
      const result = await downloadStediInputDocument({
        redirectResponse: { status: 302, body: body(signedUrl), locationHeader: null },
        maxBytes: 128,
        fetch: (async () => {
          storageCalls += 1;
          return new Response("synthetic x12");
        }) as typeof fetch,
      });
      expect(result.kind).toBe("refused");
    }
    expect(storageCalls).toBe(0);
  });

  it("downloads account-bound bytes unchanged and preserves the signed query string", async () => {
    const bytes = new TextEncoder().encode("ISA*synthetic*~IEA*1*000000001~\r\n");
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const result = await downloadStediInputDocument({
      redirectResponse: { status: 302, body: body(accountUrl), locationHeader: accountUrl },
      accountBinding,
      maxBytes: 128,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return new Response(bytes);
      }) as typeof fetch,
    });
    expect(result).toMatchObject({ kind: "downloaded", status: 200 });
    if (result.kind !== "downloaded") throw new Error("expected synthetic download");
    expect([...result.bytes]).toEqual([...bytes]);
    expect(createHash("sha256").update(result.bytes).digest("hex")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(accountUrl);
    expect(calls[0]?.init?.headers).toEqual({});
    expect(calls[0]?.init).toMatchObject({ credentials: "omit", redirect: "error" });
  });

  it("refuses chained redirects, expired or failed downloads, and oversized bodies without retry", async () => {
    let calls = 0;
    const run = (fetch: typeof globalThis.fetch) =>
      downloadStediInputDocument({
        redirectResponse: { status: 302, body: body(goodUrl), locationHeader: null },
        maxBytes: 4,
        fetch,
      });
    const redirect = await run((async () => {
      calls += 1;
      return new Response(null, { status: 302 });
    }) as typeof fetch);
    expect(redirect).toMatchObject({ kind: "refused", reason: "download_failed", status: 302 });
    const expired = await run((async () => {
      calls += 1;
      return new Response(null, { status: 403 });
    }) as typeof fetch);
    expect(expired).toMatchObject({ kind: "refused", reason: "download_failed", status: 403 });
    const large = await run((async () => {
      calls += 1;
      return new Response("too-large");
    }) as typeof fetch);
    expect(large).toMatchObject({ kind: "refused", reason: "download_too_large" });
    expect(calls).toBe(3);
  });

  it("refuses missing, incomplete, encoded, oversized-declared, and interrupted bodies", async () => {
    const run = (fetch: typeof globalThis.fetch, maxBytes = 16) =>
      downloadStediInputDocument({
        redirectResponse: { status: 302, body: body(goodUrl), locationHeader: null },
        maxBytes,
        fetch,
      });
    expect(await run((async () => new Response(null)) as typeof fetch)).toMatchObject({
      kind: "refused",
      reason: "missing_body",
    });
    expect(
      await run(
        (async () => new Response("short", { headers: { "content-length": "8" } })) as typeof fetch,
      ),
    ).toMatchObject({ kind: "refused", reason: "incomplete_body" });
    expect(
      await run(
        (async () =>
          new Response("encoded", { headers: { "content-encoding": "gzip" } })) as typeof fetch,
      ),
    ).toMatchObject({ kind: "refused", reason: "unsupported_content_encoding" });
    expect(
      await run(
        (async () =>
          new Response("partial", {
            status: 206,
            headers: { "content-range": "bytes 0-6/20" },
          })) as typeof fetch,
      ),
    ).toMatchObject({ kind: "refused", reason: "download_failed", status: 206 });
    expect(
      await run(
        (async () =>
          new Response("partial", {
            headers: { "content-range": "bytes 0-6/20" },
          })) as typeof fetch,
      ),
    ).toMatchObject({ kind: "refused", reason: "partial_response_forbidden" });
    expect(
      await run(
        (async () =>
          new Response("synthetic", { headers: { "content-length": "100" } })) as typeof fetch,
        8,
      ),
    ).toMatchObject({ kind: "refused", reason: "download_too_large" });
    const interrupted = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial"));
        controller.error(new Error("synthetic interrupted body"));
      },
    });
    const result = await run((async () => new Response(interrupted)) as typeof fetch);
    expect(result).toMatchObject({ kind: "refused", reason: "download_failed" });
  });

  it("sanitizes fetch exceptions that contain the signed URL", async () => {
    const result = await downloadStediInputDocument({
      redirectResponse: { status: 302, body: body(goodUrl), locationHeader: null },
      maxBytes: 16,
      fetch: (async () => {
        throw new Error(goodUrl);
      }) as typeof fetch,
    });
    expect(result).toMatchObject({ kind: "refused", reason: "download_failed" });
    expect(JSON.stringify(result)).not.toContain("X-Amz-Signature");
    expect(JSON.stringify(result)).not.toContain("fixture");
  });

  it("maps a timeout to a safe refusal without retry", async () => {
    let calls = 0;
    const result = await downloadStediInputDocument({
      redirectResponse: { status: 302, body: body(goodUrl), locationHeader: null },
      maxBytes: 16,
      fetch: (async () => {
        calls += 1;
        throw new DOMException("synthetic timeout", "TimeoutError");
      }) as typeof fetch,
    });
    expect(result).toMatchObject({ kind: "refused", reason: "download_failed" });
    expect(calls).toBe(1);
  });
});
