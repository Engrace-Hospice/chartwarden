// The SMART Backend Services JWKS fetch checks `https://` on the registered uri only, so it must also refuse a 30x:
// a followed redirect would let a partner host re-aim the call at plaintext or an internal address (blind SSRF).
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHttpFhirJwksFetcher } from "../routes/token-mint";

const JWKS_URI = "https://partner.example.test/.well-known/jwks.json";
const JWKS_BODY = JSON.stringify({ keys: [{ kty: "RSA", kid: "partner-key-1" }] });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createHttpFhirJwksFetcher", () => {
  it("asks fetch to refuse a redirect", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JWKS_BODY, { status: 200 }));

    const keys = await createHttpFhirJwksFetcher().fetch(JWKS_URI);

    expect(keys).toEqual([{ kty: "RSA", kid: "partner-key-1" }]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
  });

  it("returns null, caches nothing and retries next time when fetch refuses a redirect", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("unexpected redirect"))
      .mockResolvedValueOnce(new Response(JWKS_BODY, { status: 200 }));
    const fetcher = createHttpFhirJwksFetcher();

    expect(await fetcher.fetch(JWKS_URI)).toBeNull();
    expect(await fetcher.fetch(JWKS_URI)).toEqual([{ kty: "RSA", kid: "partner-key-1" }]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("never calls fetch for a plaintext uri", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    expect(
      await createHttpFhirJwksFetcher().fetch("http://partner.example.test/jwks.json"),
    ).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
