// GAP-051 - the vendor webhook verifies its HMAC over the bytes the vendor sent, not a re-serialisation.
import { createHmac } from "node:crypto";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { PortalRouteDeps } from "../routes/index";
import { registerTelehealthRoutes } from "../routes/telehealth.routes";
import { buildDailyTelehealthAdapter } from "../telehealth/vendor-adapter";

const SECRET = Buffer.from("synthetic-webhook-key").toString("base64");
const TIMESTAMP = "1798300000";
const adapter = buildDailyTelehealthAdapter(
  {
    NODE_ENV: "test",
    TELEHEALTH_SYNTHETIC_ONLY: "true",
    TELEHEALTH_DAILY_API_KEY: "key",
    TELEHEALTH_DAILY_WEBHOOK_SECRET: SECRET,
    TELEHEALTH_ROOM_NAME_SECRET: "roomsec",
  },
  { platformSwitchEnabled: async () => true, log: () => {} },
);

async function makeApp() {
  const app = Fastify();
  registerTelehealthRoutes(app, { store: {}, telehealth: adapter } as unknown as PortalRouteDeps);
  await app.ready();
  return app;
}

// Key order and spacing a JSON.parse -> JSON.stringify round trip would NOT reproduce.
const RAW = '{ "type" : "meeting.ended",  "payload":{"b":1,"a":2} }';
const sign = (raw: string) =>
  createHmac("sha256", Buffer.from(SECRET, "base64"))
    .update(`${TIMESTAMP}.${raw}`, "utf8")
    .digest("base64");

async function deliver(headers: Record<string, string>, payload?: string) {
  const app = await makeApp();
  return app.inject({
    method: "POST",
    url: "/api/v1/telehealth/webhooks/daily-co",
    headers,
    payload,
  });
}

const signed = (raw: string) => ({
  "content-type": "application/json",
  "x-webhook-signature": sign(raw),
  "x-webhook-timestamp": TIMESTAMP,
});

describe("telehealth vendor webhook", () => {
  it("accepts a body whose signature was computed over the exact raw bytes", async () => {
    expect((await deliver(signed(RAW), RAW)).statusCode).toBe(200);
  });

  it("rejects a wrong signature with 401", async () => {
    expect((await deliver(signed("other"), RAW)).statusCode).toBe(401);
  });

  it("rejects a delivery with no body, even one signed over an empty object", async () => {
    const { "content-type": _unused, ...headers } = signed("{}");
    expect((await deliver(headers)).statusCode).toBe(401);
  });
});
