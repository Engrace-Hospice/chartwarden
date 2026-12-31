// apps/backend/__tests__/identity-auth-mount.test.ts — AUTH-T02 (ADR-0033).
// Exercises the Fastify ↔ Better Auth bridge with a STUB handler (no DB / no better-auth), proving the
// request/response plumbing: method+path+body reach the handler; status, headers, body, and multiple
// Set-Cookie headers come back. The real handler is verified end-to-end in the live-PG lane (AUTH-T06).
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { registerIdentityAuth } from "@chartwarden/auth";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";

/** One request with the path sent exactly as written (`inject` and `fetch` both fold dot segments before sending). */
function rawStatus(
  port: number,
  method: string,
  path: string,
  extraHeaders: Record<string, string> = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const withBody = method !== "GET";
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: withBody ? { "content-type": "application/json", ...extraHeaders } : extraHeaders,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end(withBody ? "{}" : undefined);
  });
}

describe("registerIdentityAuth — Fastify ↔ web handler bridge (AUTH-T02)", () => {
  it("bridges request → handler and pipes status/body/Set-Cookie back", async () => {
    const app = Fastify();
    const seen: { url?: string; method?: string; body?: string } = {};
    registerIdentityAuth(app, {
      async handler(request) {
        seen.url = new URL(request.url).pathname;
        seen.method = request.method;
        seen.body = request.method === "POST" ? await request.text() : undefined;
        const headers = new Headers({ "content-type": "application/json" });
        headers.append("set-cookie", "a=1; Path=/");
        headers.append("set-cookie", "b=2; Path=/");
        return new Response(JSON.stringify({ ok: true }), { status: 201, headers });
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email: "x@y.z", password: "pw" },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true });
    expect(seen.method).toBe("POST");
    expect(seen.url).toBe("/api/auth/sign-in/email");
    expect(seen.body).toContain("x@y.z"); // Fastify-parsed body re-serialized into the web Request
    // both Set-Cookie headers preserved (not folded into one)
    const cookies = res.headers["set-cookie"];
    expect(Array.isArray(cookies) ? cookies : [cookies]).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    await app.close();
  });

  it("routes only under the basePath and forwards GET", async () => {
    const app = Fastify();
    registerIdentityAuth(app, {
      async handler() {
        return new Response("session", { status: 200 });
      },
    });
    const ok = await app.inject({ method: "GET", url: "/api/auth/get-session" });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("session");
    const miss = await app.inject({ method: "GET", url: "/api/v1/other" });
    expect(miss.statusCode).toBe(404);
    await app.close();
  });

  it("does not serve Better Auth's native change-password route (the repo's own flow revokes other sessions)", async () => {
    const app = Fastify();
    let reached = 0;
    registerIdentityAuth(app, {
      async handler() {
        reached += 1;
        return new Response("{}", { status: 200 });
      },
    });
    for (const url of [
      "/api/auth/change-password",
      "/api/auth/change-password/",
      "/api/auth/change-password?x=1",
      "/api/auth/Change-Password",
      "/api/auth//change-password",
      "/api/auth/change%2Dpassword",
    ]) {
      const res = await app.inject({
        method: "POST",
        url,
        payload: { currentPassword: "a", newPassword: "b", revokeOtherSessions: false },
      });
      expect(res.statusCode, url).toBe(404);
    }
    expect(reached).toBe(0);
    // The reset flow and every other route are untouched.
    const reset = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      payload: {},
    });
    expect(reset.statusCode).toBe(200);
    expect(reached).toBe(1);
    await app.close();
  });

  // Better Auth routes on the WHATWG-normalised path (dot segments resolved, `\` read as `/`, a fragment dropped) while
  // every decision here is made on the request line as sent, so such a request is refused, not judged and routed apart.
  it("refuses a path that is not already in canonical form before any decision is made on it", async () => {
    const app = Fastify();
    let reached = 0;
    const guarded: string[] = [];
    const audited: string[] = [];
    registerIdentityAuth(
      app,
      {
        async handler() {
          reached += 1;
          return new Response("{}", { status: 200 });
        },
      },
      {
        async guard({ relativePath }) {
          guarded.push(relativePath);
        },
        async auditSink(event) {
          audited.push(event.eventType);
        },
      },
    );
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    for (const path of [
      "/api/auth/./change-password",
      "/api/auth/x/../change-password",
      "/api/auth/%2e/change-password",
      "/api/auth/%2E%2E/auth/change-password",
      "/api/auth/./passkey/delete-passkey",
      "/api/auth/x/../two-factor/disable",
      "/api/auth/passkey\\delete-passkey",
      "/api/auth/passkey/delete-passkey#x",
      "/api/auth/./sign-in/email",
    ]) {
      expect(await rawStatus(port, "POST", path), path).toBe(404);
    }
    expect({ reached, guarded, audited }).toEqual({ reached: 0, guarded: [], audited: [] });
    // The canonical form of the same request is still served, and judged on the path it is routed on.
    expect(await rawStatus(port, "POST", "/api/auth/passkey/delete-passkey")).toBe(200);
    expect(await rawStatus(port, "GET", "/api/auth/get-session?a=1")).toBe(200);
    expect({ reached, guarded }).toEqual({ reached: 2, guarded: ["/passkey/delete-passkey"] });
    await app.close();
  });

  // The URL handed to Better Auth is built from the Host header too, so a Host that carries a path, query or fragment
  // would move the route it reads away from the one decided on here.
  it("refuses a Host header that would change the path Better Auth routes on", async () => {
    const app = Fastify();
    let reached = 0;
    const guarded: string[] = [];
    registerIdentityAuth(
      app,
      {
        async handler() {
          reached += 1;
          return new Response("{}", { status: 200 });
        },
      },
      {
        async guard({ relativePath }) {
          guarded.push(relativePath);
        },
      },
    );
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    for (const host of [
      "h/api/auth/two-factor/disable#",
      "h?x=",
      "h#",
      "h\\api\\auth\\two-factor\\disable#",
      "user@h",
    ]) {
      expect(await rawStatus(port, "POST", "/api/auth/get-session", { host }), host).toBe(404);
    }
    expect({ reached, guarded }).toEqual({ reached: 0, guarded: [] });
    expect(
      await rawStatus(port, "POST", "/api/auth/get-session", { host: "api.example.test" }),
    ).toBe(200);
    expect(await rawStatus(port, "POST", "/api/auth/get-session", { host: "localhost:8080" })).toBe(
      200,
    );
    await app.close();
  });

  it("merges Better Auth cookies with a CSRF cookie already staged by Fastify", async () => {
    const app = Fastify();
    app.addHook("onRequest", async (_request, reply) => {
      reply.header("set-cookie", ["chartwarden_csrf=nonce; Path=/; SameSite=Lax"]);
    });
    registerIdentityAuth(app, {
      async handler() {
        const headers = new Headers();
        headers.append("set-cookie", "better-auth.session_token=session; Path=/; HttpOnly");
        headers.append("set-cookie", "better-auth.two_factor=challenge; Path=/; HttpOnly");
        return new Response(null, { status: 204, headers });
      },
    });

    const res = await app.inject({ method: "POST", url: "/api/auth/sign-in/username" });
    const cookies = Array.isArray(res.headers["set-cookie"])
      ? res.headers["set-cookie"]
      : [res.headers["set-cookie"]];
    expect(cookies).toEqual([
      "chartwarden_csrf=nonce; Path=/; SameSite=Lax",
      "better-auth.session_token=session; Path=/; HttpOnly",
      "better-auth.two_factor=challenge; Path=/; HttpOnly",
    ]);
    await app.close();
  });
});
