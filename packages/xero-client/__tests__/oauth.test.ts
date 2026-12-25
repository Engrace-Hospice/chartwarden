import { describe, expect, it, vi } from "vitest";
import { type XeroRawResponse, type XeroRequest, requestWithRefresh } from "../src/oauth";
import type { TokenStore, XeroTokens } from "../src/token-store";

const tokens = (n: number): XeroTokens => ({
  accessToken: `access-${n}`,
  refreshToken: `refresh-${n}`,
  expiresAt: "2026-01-01T00:00:00Z",
  xeroTenantId: `tenant-${n}`,
});

const build = (accessToken: string, xeroTenantId: string): XeroRequest => ({
  method: "GET",
  path: "/Accounts",
  accessToken,
  xeroTenantId,
});

function setup(...statuses: number[]) {
  const responses: XeroRawResponse[] = statuses.map((status) => ({ status, body: { status } }));
  const http = vi.fn(async (_request: XeroRequest) => responses.shift() as XeroRawResponse);
  const refresh = vi.fn(async () => tokens(2));
  const store: TokenStore = { getTokensForTenant: async () => null, refresh };
  const session = { tokens: tokens(1) };
  const run = () => requestWithRefresh(http, store, "org-1", session, build);
  return { http, refresh, session, run };
}

describe("requestWithRefresh", () => {
  it("refreshes once on a 401 and retries with the rotated token and tenant", async () => {
    const { http, refresh, session, run } = setup(401, 200);

    expect((await run()).status).toBe(200);

    expect(refresh).toHaveBeenCalledExactlyOnceWith("org-1", tokens(1));
    expect(http.mock.calls.map(([request]) => request)).toEqual([
      build("access-1", "tenant-1"),
      build("access-2", "tenant-2"),
    ]);
    expect(session.tokens).toEqual(tokens(2));
  });

  it("returns a second 401 without refreshing again", async () => {
    const { http, refresh, run } = setup(401, 401);

    expect((await run()).status).toBe(401);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it.each([200, 400, 403, 429, 500])(
    "returns a %i as it is, without refreshing",
    async (status) => {
      const { http, refresh, run } = setup(status);

      expect(await run()).toEqual({ status, body: { status } });
      expect(refresh).not.toHaveBeenCalled();
      expect(http).toHaveBeenCalledTimes(1);
    },
  );

  it("propagates a refresh failure without retrying", async () => {
    const { http, refresh, session, run } = setup(401, 200);
    refresh.mockRejectedValueOnce(new Error("refresh refused"));

    await expect(run()).rejects.toThrow("refresh refused");
    expect(http).toHaveBeenCalledTimes(1);
    expect(session.tokens).toEqual(tokens(1));
  });
});
