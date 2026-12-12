import { describe, expect, it } from "vitest";
import {
  downloadStediInputDocument,
  inspectStediInputRedirect,
  inspectStediTemporaryDocumentUrl,
} from "./stedi-test-temporary-document";

const goodUrl =
  "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/06bdccdc-4aaa-4aaa-8abc-123456789abc?X-Amz-Signature=fixture";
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
      "unverified account-specific Stedi bucket",
      "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/id?sig=x",
      "host_not_allowed",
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
      "path traversal",
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/..?sig=x",
      "path_not_allowed",
    ],
  ] as const)("refuses %s", (_name, url, reason) => {
    expect(inspectStediTemporaryDocumentUrl(url)).toMatchObject({
      kind: "refused",
      reason,
    });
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
      inspectStediInputRedirect({ status: 302, body: body(undefined), locationHeader: goodUrl }),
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
    expect(new Headers(calls[0]?.init?.headers).has("authorization")).toBe(false);
    expect(new Headers(calls[0]?.init?.headers).has("cookie")).toBe(false);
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
});
