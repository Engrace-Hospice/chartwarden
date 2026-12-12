// A verification code is sent to a target the caller names, so the sends are bounded per target (a cooldown plus an hourly cap),
// per user and per organisation. The counters live in the shared store keyed by a hash of the target, never on the endpoint row,
// so deleting an endpoint and registering it again does not reset them.
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  ENDPOINT_VERIFY_LIMITS,
  limitVerificationSends,
  normalizeVerificationTarget,
} from "../endpoint-verification-rate-limit";
import { applyErrorHandler } from "../error-handler";
import { type RateLimitStore, createInMemoryRateLimitStore } from "../rate-limit-store";

const ORG_A = "00000000-0000-0000-0000-00000000000a";
const ORG_B = "00000000-0000-0000-0000-00000000000b";
const USER_1 = "00000000-0000-0000-0000-0000000000a1";
const USER_2 = "00000000-0000-0000-0000-0000000000a2";
const HOUR_MS = 60 * 60_000;

interface SendInput {
  channel: "sms" | "email";
  target: string;
  code: string;
}

function build(store: RateLimitStore) {
  const sent: SendInput[] = [];
  const limited = limitVerificationSends(async (input: SendInput) => {
    sent.push(input);
  }, store);
  const app = Fastify();
  applyErrorHandler(app);
  app.post("/send", async (request) => {
    const body = request.body as {
      org: string;
      user: string;
      channel: "sms" | "email";
      target: string;
    };
    await limited({
      channel: body.channel,
      target: body.target,
      code: "123456",
      organizationId: body.org,
      userId: body.user,
    });
    return { ok: true };
  });
  const send = (
    target: string,
    over: { org?: string; user?: string; channel?: "sms" | "email" } = {},
  ) =>
    app.inject({
      method: "POST",
      url: "/send",
      payload: { org: ORG_A, user: USER_1, channel: "email", target, ...over },
    });
  return { sent, send };
}

/** A store whose clock the test moves. */
function clockedStore() {
  let now = 1_000_000;
  return {
    store: createInMemoryRateLimitStore(() => now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("endpoint verification send limits", () => {
  it("sends the first code and then holds the target in a cooldown with Retry-After", async () => {
    const { store, advance } = clockedStore();
    const b = build(store);

    expect((await b.send("alice@example.test")).statusCode).toBe(200);
    const blocked = await b.send("alice@example.test");

    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe("RATE_LIMITED");
    expect(blocked.headers["retry-after"]).toBe(
      String(ENDPOINT_VERIFY_LIMITS.targetCooldown.windowMs / 1000),
    );
    expect(b.sent).toHaveLength(1);

    advance(ENDPOINT_VERIFY_LIMITS.targetCooldown.windowMs);
    expect((await b.send("alice@example.test")).statusCode).toBe(200);
    expect(b.sent).toHaveLength(2);
  });

  it("caps the sends to one target per window however the cooldown is respected", async () => {
    const { store, advance } = clockedStore();
    const b = build(store);
    for (let i = 0; i < ENDPOINT_VERIFY_LIMITS.perTarget.limit; i++) {
      expect((await b.send("alice@example.test")).statusCode).toBe(200);
      advance(ENDPOINT_VERIFY_LIMITS.targetCooldown.windowMs);
    }

    const blocked = await b.send("alice@example.test");

    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers["retry-after"]).toBe(
      String(ENDPOINT_VERIFY_LIMITS.perTarget.windowMs / 1000),
    );
    expect(b.sent).toHaveLength(ENDPOINT_VERIFY_LIMITS.perTarget.limit);

    advance(HOUR_MS);
    expect((await b.send("alice@example.test")).statusCode).toBe(200);
  });

  it("counts a re-registration of the same target as the same target (nothing is tied to an endpoint row)", async () => {
    const { store } = clockedStore();
    const b = build(store);
    expect((await b.send("alice@example.test")).statusCode).toBe(200);

    // The caller deleted the endpoint and registered it again: the limiter sees only the target.
    const again = await b.send("alice@example.test");

    expect(again.statusCode).toBe(429);
  });

  it("treats spellings of one mailbox or one number as the same target", async () => {
    const { store } = clockedStore();
    const b = build(store);
    expect((await b.send("Alice+one@Example.test")).statusCode).toBe(200);
    expect((await b.send("alice+two@example.test")).statusCode).toBe(429);

    expect((await b.send("(555) 010-0100", { channel: "sms" })).statusCode).toBe(200);
    expect((await b.send("+1 555 010 0100", { channel: "sms" })).statusCode).toBe(429);
    expect((await b.send("5550100100", { channel: "sms" })).statusCode).toBe(429);
  });

  it.each([
    ["email", "Victim <victim@example.test>"],
    ["email", "a@example.test,b@example.test"],
    ["email", "victim@example.test;b@example.test"],
    ["email", "not-an-address"],
    ["email", ""],
    ["sms", "12345"],
    ["sms", "call me"],
    ["sms", "+1 555 010 0100 ext 9"],
  ] as const)(
    "refuses a %s target that is not one plain address or number (%j) with 422 and sends nothing",
    async (channel, target) => {
      const { store } = clockedStore();
      const b = build(store);

      const res = await b.send(target, { channel });

      expect(res.statusCode).toBe(422);
      expect(b.sent).toHaveLength(0);
    },
  );

  it("does not charge a refused malformed target against any budget", async () => {
    const { store } = clockedStore();
    const b = build(store);
    for (let i = 0; i < ENDPOINT_VERIFY_LIMITS.perUser.limit + 2; i++) {
      expect((await b.send(`bad ${i} <x@example.test>`)).statusCode).toBe(422);
    }
    expect((await b.send("alice@example.test")).statusCode).toBe(200);
  });

  it("treats a trailing dot on the domain as the same mailbox", async () => {
    const { store } = clockedStore();
    const b = build(store);
    expect((await b.send("alice@example.test")).statusCode).toBe(200);
    expect((await b.send("alice@example.test.")).statusCode).toBe(429);
  });

  it("does not let a user who is over their own cap use up a target's budget", async () => {
    const { store } = clockedStore();
    const b = build(store);
    for (let i = 0; i < ENDPOINT_VERIFY_LIMITS.perUser.limit; i++) {
      expect((await b.send(`target${i}@example.test`)).statusCode).toBe(200);
    }
    expect((await b.send("victim@example.test")).statusCode).toBe(429);

    expect((await b.send("victim@example.test", { user: USER_2 })).statusCode).toBe(200);
  });

  it("keeps one organisation's sends from limiting another's, and an email from limiting a number", async () => {
    const { store } = clockedStore();
    const b = build(store);
    expect((await b.send("alice@example.test")).statusCode).toBe(200);

    expect((await b.send("alice@example.test", { org: ORG_B })).statusCode).toBe(200);
    expect((await b.send("5550100100", { channel: "sms" })).statusCode).toBe(200);
  });

  it("caps one user across many targets", async () => {
    const { store } = clockedStore();
    const b = build(store);
    for (let i = 0; i < ENDPOINT_VERIFY_LIMITS.perUser.limit; i++) {
      expect((await b.send(`person${i}@example.test`)).statusCode).toBe(200);
    }

    const blocked = await b.send("one-more@example.test");

    expect(blocked.statusCode).toBe(429);
    // The refused send already used the cooldown of its own target, so another user names another target.
    expect((await b.send("someone-else@example.test", { user: USER_2 })).statusCode).toBe(200);
  });

  it("caps one organisation across its users", async () => {
    const { store } = clockedStore();
    const b = build(store);
    for (let i = 0; i < ENDPOINT_VERIFY_LIMITS.perOrg.limit; i++) {
      // A fresh user per send keeps the per-user cap out of the way.
      const user = `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`;
      expect((await b.send(`person${i}@example.test`, { user })).statusCode).toBe(200);
    }

    const blocked = await b.send("one-more@example.test", { user: USER_2 });

    expect(blocked.statusCode).toBe(429);
    expect((await b.send("one-more@example.test", { org: ORG_B, user: USER_2 })).statusCode).toBe(
      200,
    );
  });

  it("refuses with 503 and sends nothing when the counter store is down", async () => {
    const store: RateLimitStore = {
      increment: async () => {
        throw new Error("store down");
      },
    };
    const b = build(store);

    const res = await b.send("alice@example.test");

    expect(res.statusCode).toBe(503);
    expect(b.sent).toHaveLength(0);
  });

  it("keeps the target out of the counter keys", async () => {
    const keys: string[] = [];
    const store: RateLimitStore = {
      increment: async (key) => {
        keys.push(key);
        return 1;
      },
    };
    const b = build(store);

    await b.send("alice@example.test");

    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).not.toContain("alice");
      expect(key).not.toContain("example");
    }
  });
});

describe("normalizeVerificationTarget", () => {
  it("lowercases an email and drops a plus tag", () => {
    expect(normalizeVerificationTarget("email", " Alice+x@Example.TEST ")).toBe(
      "alice@example.test",
    );
    expect(normalizeVerificationTarget("email", "+tag@example.test")).toBe("+tag@example.test");
  });

  it("reduces a phone number to digits with the US country code", () => {
    expect(normalizeVerificationTarget("sms", "(555) 010-0100")).toBe("15550100100");
    expect(normalizeVerificationTarget("sms", "+1 555 010 0100")).toBe("15550100100");
    expect(normalizeVerificationTarget("sms", "+44 20 7946 0000")).toBe("442079460000");
  });
});
