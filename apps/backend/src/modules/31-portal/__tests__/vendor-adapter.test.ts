// GAP-051 - the Daily.co adapter is bound from config and bridged to the route port against a fake vendor, and it
// stays behind the vendor authorization gate: unbound for a refused endpoint, and re-checked on every call that
// opens media. Ending and stopping stay possible.
import { createHmac } from "node:crypto";
import { DailyCoTelehealthProvider, type FetchLike } from "@chartwarden/telehealth-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TELEHEALTH_PARTICIPANT_TOKEN_TTL_SECONDS,
  type TelehealthGateDeps,
  buildDailyTelehealthAdapter,
  toTelehealthAdapterPort,
} from "../telehealth/vendor-adapter";
import { signedAgreement, syntheticRegister } from "./vendor-register-fixture";

const VISIT = "55555555-5555-4555-8555-555555555555";
const WEBHOOK_SECRET = Buffer.from("synthetic-webhook-key").toString("base64");
/** A correctly signed delivery, so a refusal below is the gate's and not a bad signature's. */
const signedHeaders = (raw: string) => ({
  "x-webhook-timestamp": "1798300000",
  "x-webhook-signature": createHmac("sha256", Buffer.from(WEBHOOK_SECRET, "base64"))
    .update(`1798300000.${raw}`)
    .digest("base64"),
});
const SECRETS = {
  TELEHEALTH_DAILY_API_KEY: "key",
  TELEHEALTH_DAILY_WEBHOOK_SECRET: WEBHOOK_SECRET,
  TELEHEALTH_ROOM_NAME_SECRET: "roomsec",
};
const PRODUCTION_ENV = {
  ...SECRETS,
  NODE_ENV: "production",
  TELEHEALTH_PRODUCTION_PHI_ENABLED: "true",
};

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

function fakeVendor() {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    if (url.includes("/meeting-tokens"))
      return { ok: true, status: 200, json: async () => ({ token: "tok" }) };
    if (init?.method === "POST" && url.endsWith("/rooms")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ name: "n", url: "https://d.example/n" }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const provider = new DailyCoTelehealthProvider({
    endpoint: "https://api.daily.test/v1",
    apiKey: "key",
    roomNameSecret: "roomsec",
    webhookSecret: WEBHOOK_SECRET,
    now: () => "2026-10-08T12:00:00.000Z",
    fetchImpl,
  });
  return { calls, provider };
}

/** Gate ports over a mutable state, so a test can revoke between two calls on the same adapter. */
function gate() {
  const state = {
    switchOn: true,
    switchError: false,
    now: "2026-10-08T12:00:00.000Z",
    agreement: signedAgreement() as object,
  };
  const log = vi.fn();
  const deps: TelehealthGateDeps = {
    platformSwitchEnabled: async () => {
      if (state.switchError) throw new Error("connection to db.internal.example failed");
      return state.switchOn;
    },
    log,
    now: () => state.now,
    readRegister: () => syntheticRegister({ "daily-co": state.agreement }),
  };
  return { state, log, deps };
}

/** Every outbound request the bound adapter makes; all answer as a healthy vendor. */
function stubFetch() {
  const fetch = vi.fn(async (_url: string) => ({
    ok: true,
    status: 200,
    json: async () => ({ token: "tok", name: "n", url: "https://d.example/n", id: "rec" }),
  }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

const roomInput = {
  telehealthVisitId: VISIT,
  scheduledStartedAt: "2026-10-08T13:00:00.000Z",
  recordingEnabled: false,
};

type Adapter = NonNullable<ReturnType<typeof buildDailyTelehealthAdapter>>;
const openingCalls: readonly [string, (adapter: Adapter) => Promise<unknown>][] = [
  ["mintRoom", async (a) => a.mintRoom?.(roomInput)],
  [
    "mintParticipantToken",
    (a) => a.mintParticipantToken({ telehealthVisitId: VISIT, role: "patient" }),
  ],
  ["startRecording", (a) => a.startRecording("tlh_room")],
];

function bind(deps: TelehealthGateDeps): Adapter {
  const adapter = buildDailyTelehealthAdapter(PRODUCTION_ENV, deps);
  if (!adapter) throw new Error("expected a bound adapter");
  return adapter;
}

describe("buildDailyTelehealthAdapter - binding", () => {
  it("stays unbound (undefined) unless every secret is configured", () => {
    const { deps } = gate();
    for (const missing of Object.keys(SECRETS)) {
      expect(buildDailyTelehealthAdapter({ ...PRODUCTION_ENV, [missing]: " " }, deps)).toBe(
        undefined,
      );
    }
  });

  it("binds a daily_co adapter when configured and authorized", () => {
    const adapter = bind(gate().deps);
    expect(adapter.vendor).toBe("daily_co");
    expect(typeof adapter.mintRoom).toBe("function");
  });

  it.each([
    [
      "a LiveKit Cloud endpoint",
      { ...PRODUCTION_ENV, TELEHEALTH_DAILY_ENDPOINT: "https://synthetic.livekit.cloud" },
    ],
    [
      "an endpoint outside the vendor's domain",
      { ...PRODUCTION_ENV, TELEHEALTH_DAILY_ENDPOINT: "https://example.test/v1" },
    ],
    [
      "an outside endpoint and no deployment switch",
      { ...SECRETS, TELEHEALTH_DAILY_ENDPOINT: "https://example.test/v1" },
    ],
  ])("stays unbound with %s, logging a code only", (_name, env) => {
    const { log, deps } = gate();

    expect(buildDailyTelehealthAdapter(env, deps)).toBeUndefined();

    expect(log).toHaveBeenCalledTimes(1);
    expect(Object.keys(log.mock.calls[0]![0] as object).sort()).toEqual(["code", "vendor"]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/example|livekit|whsec|roomsec/);
  });

  // A room or recording opened before a restart must still be closable after it.
  it.each([
    ["a pending agreement", PRODUCTION_ENV, { kind: "baa", status: "pending" }],
    ["no deployment switch", { ...SECRETS, NODE_ENV: "production" }, signedAgreement()],
  ])("booted with %s, opens nothing but still ends and stops", async (_name, env, agreement) => {
    const fetch = stubFetch();
    const { state, log, deps } = gate();
    state.agreement = agreement;
    const adapter = buildDailyTelehealthAdapter(env, deps) as Adapter;

    for (const [, call] of openingCalls) {
      await expect(call(adapter)).rejects.toMatchObject({
        code: "TELEHEALTH_VENDOR_NOT_AUTHORIZED",
      });
    }
    expect(fetch).not.toHaveBeenCalled();
    const raw = '{"type":"meeting.ended"}';
    expect(adapter.verifyWebhookSignature(signedHeaders(raw), raw)).toBe(false);
    await adapter.endRoom("tlh_room");
    await adapter.stopRecording("tlh_room", "rec");

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/example|whsec|roomsec/);
  });

  it("lets a declared synthetic-only run open media against the shipped register, and only that", async () => {
    stubFetch();
    const deps = { platformSwitchEnabled: async () => true, log: vi.fn() };
    const synthetic = { ...SECRETS, NODE_ENV: "test", TELEHEALTH_SYNTHETIC_ONLY: "true" };
    const open = (env: Record<string, string>) =>
      (buildDailyTelehealthAdapter(env, deps) as Adapter).startRecording("tlh_room");

    await expect(open(synthetic)).resolves.toBeDefined();
    await expect(open({ ...SECRETS, NODE_ENV: "test" })).rejects.toMatchObject({
      reason: "DEPLOYMENT_SWITCH_OFF",
    });
  });
});

describe("buildDailyTelehealthAdapter - every call that opens media", () => {
  const refused = (code: string) => ({ code: "TELEHEALTH_VENDOR_NOT_AUTHORIZED", reason: code });

  it.each(openingCalls)("%s reaches the vendor while authorized", async (_name, call) => {
    const fetch = stubFetch();
    await call(bind(gate().deps));
    expect(fetch).toHaveBeenCalled();
  });

  it.each(openingCalls)(
    "%s is refused as soon as the platform switch is off, and nothing is sent",
    async (_name, call) => {
      const fetch = stubFetch();
      const { state, deps } = gate();
      const adapter = bind(deps);
      state.switchOn = false;

      await expect(call(adapter)).rejects.toMatchObject(refused("PLATFORM_SWITCH_OFF"));
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(openingCalls)("%s is refused when the switch cannot be read", async (_name, call) => {
    const fetch = stubFetch();
    const { state, log, deps } = gate();
    const adapter = bind(deps);
    state.switchError = true;

    const failure = await call(adapter).then(
      () => null,
      (error: unknown) => error as Error,
    );

    expect(failure).toMatchObject(refused("PLATFORM_SWITCH_UNREADABLE"));
    expect(failure?.message).not.toContain("db.internal.example");
    expect(JSON.stringify(log.mock.calls)).not.toContain("db.internal.example");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("follows revocation and restore call by call, with no cached answer", async () => {
    const fetch = stubFetch();
    const { state, log, deps } = gate();
    const adapter = bind(deps);
    const join = () => adapter.mintParticipantToken({ telehealthVisitId: VISIT, role: "patient" });

    await join();
    state.agreement = { kind: "baa", status: "pending" };
    await expect(join()).rejects.toMatchObject(refused("AGREEMENT_NOT_IN_FORCE"));
    state.agreement = { ...signedAgreement(), expiresOn: "2026-10-08" };
    await join();
    state.now = "2026-10-09T00:00:00.000Z";
    await expect(join()).rejects.toMatchObject(refused("AGREEMENT_NOT_IN_FORCE"));

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenLastCalledWith(
      { vendor: "daily-co", operation: "mintParticipantToken", code: "AGREEMENT_NOT_IN_FORCE" },
      expect.any(String),
    );
  });

  it("can still end a room and stop a recording after revocation", async () => {
    const fetch = stubFetch();
    const { state, deps } = gate();
    const adapter = bind(deps);
    state.switchOn = false;
    state.agreement = { kind: "baa", status: "pending" };

    await adapter.endRoom("tlh_room");
    await adapter.stopRecording("tlh_room", "rec");

    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("toTelehealthAdapterPort", () => {
  const allow = async () => {};

  it("addresses the participant token to the room the visit minted, role mapped to the owner flag", async () => {
    const { calls, provider } = fakeVendor();
    const port = toTelehealthAdapterPort(provider, allow);

    const minted = await port.mintParticipantToken({ telehealthVisitId: VISIT, role: "clinician" });

    expect(minted.token).toBe("tok");
    const tokenCall = calls.find((c) => c.url.endsWith("/meeting-tokens"));
    const props = (tokenCall!.body as { properties: { room_name: string; is_owner: boolean } })
      .properties;
    expect(props.room_name).toBe(provider.roomNameForVisit(VISIT));
    expect(props.room_name).toMatch(/^tlh_[0-9a-f]{32}$/);
    expect(props.room_name).not.toContain(VISIT);
    expect(props.is_owner).toBe(true);
    expect(TELEHEALTH_PARTICIPANT_TOKEN_TTL_SECONDS).toBeGreaterThanOrEqual(1_800);
  });

  it("verifies the vendor webhook HMAC over the raw body", () => {
    const { provider } = fakeVendor();
    const port = toTelehealthAdapterPort(provider, allow);
    const raw = '{"type":"meeting.ended"}';

    expect(port.verifyWebhookSignature(signedHeaders(raw), raw)).toBe(true);
    expect(port.verifyWebhookSignature(signedHeaders(raw), `${raw} `)).toBe(false);
    expect(port.verifyWebhookSignature({}, raw)).toBe(false);
  });
});
