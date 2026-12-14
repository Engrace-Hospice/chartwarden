// Responses are not stored by default. Every response carries `Cache-Control: no-store` unless the route
// chose its own cache header, or it is one of the few probe / discovery routes that keep their current
// headers. Synthetic routes only.
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { applyErrorHandler } from "../error-handler";
import { applySecurityBaseline } from "../security";

function buildApp() {
  const app = Fastify();
  applyErrorHandler(app);
  app.addHook("onRequest", async (request) => {
    const testUserId = request.headers["x-test-user-id"];
    (request as { context?: { userId?: string; correlationId?: string } }).context = {
      correlationId: "cid-test",
      ...(typeof testUserId === "string" ? { userId: testUserId } : {}),
    };
  });
  applySecurityBaseline(app, { rateLimitEnabled: false });

  app.get("/api/v1/things", async () => ({ items: [] }));
  app.post("/api/v1/things", async (_request, reply) => reply.code(201).send({ id: "t-1" }));
  app.get("/api/v1/things/:id", async () => ({ id: "t-1" }));
  app.get("/api/v1/failing", async () => {
    throw new Error("boom");
  });
  app.get("/api/v1/own-private-cache", async (_request, reply) =>
    reply.header("Cache-Control", "private, max-age=300").send({ ok: true }),
  );
  app.get("/api/v1/own-lowercase-header", async (_request, reply) =>
    reply.header("cache-control", "private, max-age=10").send({ ok: true }),
  );
  app.get("/api/v1/own-no-store", async (_request, reply) =>
    reply.header("Cache-Control", "no-store, max-age=0").header("Pragma", "no-cache").send({}),
  );
  app.get("/fhir/r4/Patient/:id", async () => ({ resourceType: "Patient" }));
  app.get("/fhir/r4/metadata", async () => ({ resourceType: "CapabilityStatement" }));
  app.get("/fhir/.well-known/smart-configuration", async () => ({
    issuer: "https://example.test",
  }));
  app.get("/health", async () => ({ status: "ok" }));
  app.get("/ready", async () => ({ status: "ready" }));
  app.get("/version", async () => ({ version: "dev" }));
  app.get("/metrics", async (_request, reply) =>
    reply.header("Content-Type", "text/plain").send("x 1\n"),
  );
  return app;
}

const cacheControl = async (
  app: ReturnType<typeof buildApp>,
  url: string,
  method: "GET" | "POST" = "GET",
  headers: Record<string, string> = {},
) => (await app.inject({ method, url, headers })).headers["cache-control"];

describe("default Cache-Control", () => {
  it("is no-store on an authenticated API read", async () => {
    const app = buildApp();
    expect(await cacheControl(app, "/api/v1/things/t-1", "GET", { "x-test-user-id": "u-1" })).toBe(
      "no-store",
    );
  });

  it("is no-store on an API list, a write and an unauthenticated call", async () => {
    const app = buildApp();
    expect(await cacheControl(app, "/api/v1/things")).toBe("no-store");
    expect(await cacheControl(app, "/api/v1/things", "POST")).toBe("no-store");
  });

  it("is no-store on error responses and on a route that does not exist", async () => {
    const app = buildApp();
    expect(await cacheControl(app, "/api/v1/failing")).toBe("no-store");
    expect(await cacheControl(app, "/api/v1/not-a-route")).toBe("no-store");
  });

  it("is no-store on FHIR resource reads", async () => {
    const app = buildApp();
    expect(await cacheControl(app, "/fhir/r4/Patient/p-1")).toBe("no-store");
  });

  it("keeps a header the route set itself, whatever the casing it used", async () => {
    const app = buildApp();
    expect(await cacheControl(app, "/api/v1/own-private-cache")).toBe("private, max-age=300");
    expect(await cacheControl(app, "/api/v1/own-lowercase-header")).toBe("private, max-age=10");
    const own = await app.inject({ method: "GET", url: "/api/v1/own-no-store" });
    expect(own.headers["cache-control"]).toBe("no-store, max-age=0");
    expect(own.headers.pragma).toBe("no-cache");
  });

  it("leaves the probe and scrape routes as they are", async () => {
    const app = buildApp();
    for (const url of ["/health", "/ready", "/version", "/metrics"]) {
      expect(await cacheControl(app, url), url).toBeUndefined();
    }
  });

  it("leaves the public FHIR discovery documents as they are", async () => {
    const app = buildApp();
    expect(await cacheControl(app, "/fhir/r4/metadata")).toBeUndefined();
    expect(await cacheControl(app, "/fhir/.well-known/smart-configuration")).toBeUndefined();
  });

  it("does not add Pragma", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/api/v1/things" });
    expect(res.headers.pragma).toBeUndefined();
  });

  it("keeps the existing security headers", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/api/v1/things" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toContain("max-age=31536000");
  });
});
