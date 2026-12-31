/**
 * Request log lines carry a path, never a credential. Routes whose path has a one-time link segment
 * (invitation, password-set links) are logged with a fixed placeholder in that position, whatever the
 * method, query string or percent-encoding of the incoming URL. Synthetic values only.
 */
import Fastify, { type FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import { buildLoggerOptions, maskPathTokens } from "../src/bootstrap/plugins/logger";

const SEGMENT = "SYNTH_LINK_SEGMENT_0001";

describe("maskPathTokens", () => {
  const masked: ReadonlyArray<readonly [string, string]> = [
    [`/invite/${SEGMENT}`, "/invite/:token"],
    [`/tenant-invite/${SEGMENT}`, "/tenant-invite/:token"],
    [`/api/v1/invitations/${SEGMENT}`, "/api/v1/invitations/:token"],
    [
      `/api/v1/public/tenant-invitations/${SEGMENT}/accept`,
      "/api/v1/public/tenant-invitations/:token/accept",
    ],
    [
      `/api/v1/public/signup-intents/${SEGMENT}/verify-email`,
      "/api/v1/public/signup-intents/:token/verify-email",
    ],
    [`/api/auth/reset-password/${SEGMENT}`, "/api/auth/reset-password/:token"],
    [`/reset-password/${SEGMENT}`, "/reset-password/:token"],
    [`/INVITE/${SEGMENT}`, "/INVITE/:token"],
    [`/invite/${SEGMENT}/`, "/invite/:token/"],
  ];

  it.each(masked)("replaces the link segment in %s", (input, expected) => {
    expect(maskPathTokens(input)).toBe(expected);
  });

  it("recognises a percent-encoded form of the same path", () => {
    const encoded = `/api/v1/%69nvitations/${SEGMENT}`;
    expect(maskPathTokens(encoded)).toBe("/api/v1/invitations/:token");
  });

  const untouched = [
    "/api/v1/invitations/accept",
    "/api/v1/invitations/accept/",
    "/api/auth/reset-password",
    "/reset-password",
    "/api/v1/patients/0b1c2d3e-0000-4000-8000-000000000001",
    "/api/v1/orgs/org-1/invitations/inv-1/resend",
    "/invite",
    "/health",
  ];

  it.each(untouched)("leaves %s as it is", (input) => {
    expect(maskPathTokens(input)).toBe(input);
  });

  it("keeps a path with a malformed percent escape and no link segment unchanged", () => {
    expect(maskPathTokens("/api/v1/patients/%E0%A4%A")).toBe("/api/v1/patients/%E0%A4%A");
  });

  // The web server matches on a normalised path (escapes decoded, repeated slashes merged, dot segments
  // resolved); the logger does the same, so every spelling of one route is masked alike.
  const spellings: ReadonlyArray<readonly [string, string]> = [
    [`//invite///${SEGMENT}`, "/invite/:token"],
    [`/invite/./${SEGMENT}`, "/invite/:token"],
    [`/other/../invite/${SEGMENT}`, "/invite/:token"],
    [`/../invite/${SEGMENT}`, "/invite/:token"],
    [`/invite%2F${SEGMENT}`, "/invite/:token"],
    [`/api/v1/%69nvitations/${SEGMENT}%E0`, "/api/v1/invitations/:token"],
    [`/%49NVITE/${SEGMENT}`, "/INVITE/:token"],
  ];

  it.each(spellings)("masks the spelling %s", (input, expected) => {
    expect(maskPathTokens(input)).toBe(expected);
  });
});

describe("request serializer and link paths", () => {
  const serialize = (url: string) => {
    const req = {
      method: "GET",
      url,
      headers: { host: "chartwarden.local" },
      ip: "127.0.0.1",
    } as unknown as FastifyRequest;
    return buildLoggerOptions().serializers.req(req);
  };

  it("logs the placeholder instead of the link segment", () => {
    const out = serialize(`/api/v1/invitations/${SEGMENT}`);
    expect(out.url).toBe("/api/v1/invitations/:token");
    expect(JSON.stringify(out)).not.toContain(SEGMENT);
  });

  it("still drops the query string before masking", () => {
    const out = serialize(`/api/auth/reset-password/${SEGMENT}?callbackURL=%2Freset-password`);
    expect(out.url).toBe("/api/auth/reset-password/:token");
    expect(JSON.stringify(out)).not.toContain(SEGMENT);
    expect(JSON.stringify(out)).not.toContain("callbackURL");
  });

  it("does not change an ordinary request line", () => {
    expect(serialize("/api/v1/patients?q=Jane").url).toBe("/api/v1/patients");
  });
});

describe("log lines written by a running server", () => {
  async function logFor(method: "GET" | "POST", url: string): Promise<string> {
    const lines: string[] = [];
    const app = Fastify({
      logger: {
        ...buildLoggerOptions(),
        level: "trace",
        stream: { write: (chunk: string) => void lines.push(chunk) },
      },
    });
    app.get("/api/v1/invitations/:token", async () => ({ ok: true }));
    await app.inject({ method, url });
    await app.close();
    return lines.join("");
  }

  it("names the route and not the link segment on a served request", async () => {
    const log = await logFor("GET", `/api/v1/invitations/${SEGMENT}?callbackURL=%2Fdone`);
    expect(log).toContain("/api/v1/invitations/:token");
    expect(log).not.toContain(SEGMENT);
    expect(log).not.toContain("callbackURL");
  });

  it("does the same for the route-not-found line", async () => {
    const log = await logFor("GET", `/api/v1/invitations/${SEGMENT}/nope?callbackURL=%2Fdone`);
    expect(log).toContain("Route GET:/api/v1/invitations/:token/nope not found");
    expect(log).not.toContain(SEGMENT);
    expect(log).not.toContain("callbackURL");
  });

  it("leaves the route-not-found line of an ordinary path as it is", async () => {
    const log = await logFor("GET", "/api/v1/nothing-here");
    expect(log).toContain("Route GET:/api/v1/nothing-here not found");
  });
});
