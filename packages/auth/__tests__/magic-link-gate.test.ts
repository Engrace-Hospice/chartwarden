// packages/auth/__tests__/magic-link-gate.test.ts — the stock e-mailed sign-in link is for accounts that sign in with
// nothing stronger (portal invitees): it is refused for any account with an enrolled second factor or a
// staff/platform membership, and every request and verification leaves an audit row, refusals included.
// Exercises the hooks the real `createIdentityAuth` installs, over a fake db and a recording audit sink.
import { describe, expect, it, vi } from "vitest";
import { createIdentityAuth } from "../src/identity/auth";
import type { AuthAuditEvent } from "../src/identity/auth-audit";
import { buildAuthAuditEvent } from "../src/identity/auth-audit";
import { createDbMagicLinkPolicy } from "../src/identity/magic-link-policy";

const USER = "00000000-0000-4000-8000-0000000000a1";
const SESSION = "00000000-0000-4000-8000-0000000000a2";
const EMAIL = "member@example.test";

type Hook = (row: Record<string, unknown>, ctx: { path?: string } | null) => Promise<unknown>;

/** A drizzle-shaped fake: every select resolves the same canned user row (or none). */
function fakeDb(userRow: { id: string; status: string } | null) {
  return {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => (userRow ? [userRow] : []) }) }),
    }),
  } as never;
}

function build(opts: { mayUse: boolean; userRow?: { id: string; status: string } | null }) {
  const events: AuthAuditEvent[] = [];
  const sent: { to: string; text: string }[] = [];
  const mayUseMagicLink = vi.fn(async () => opts.mayUse);
  const auth = createIdentityAuth(
    fakeDb(opts.userRow === undefined ? { id: USER, status: "active" } : opts.userRow),
    {
      requireInviteForSignUp: true,
      magicLinkPolicy: { mayUseMagicLink },
      auditSink: async (event) => {
        events.push(event);
      },
      emailTransport: {
        async send(message) {
          sent.push({ to: message.to, text: message.text });
        },
      },
    },
  );
  const hooks = (
    auth.options.databaseHooks as { session: { create: { before: Hook; after: Hook } } }
  ).session.create;
  const plugin = (auth.options.plugins ?? []).find((p) => p.id === "magic-link") as unknown as {
    options: {
      sendMagicLink: (
        data: { email: string; url: string; token: string },
        ctx?: { request?: Request },
      ) => Promise<void>;
    };
  };
  return { events, sent, mayUseMagicLink, hooks, sendMagicLink: plugin.options.sendMagicLink };
}

const VERIFY = { path: "/magic-link/verify" };

describe("verifying a magic link", () => {
  it("is refused for an account the policy does not allow, and the refusal is audited", async () => {
    const { hooks, events } = build({ mayUse: false });
    await expect(hooks.before({ userId: USER }, VERIFY)).rejects.toMatchObject({
      body: { code: "MAGIC_LINK_NOT_ALLOWED" },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "m2.auth.magic_link_refused",
      outcome: "failure",
      userId: USER,
      context: { stage: "verify", reason: "account_not_eligible" },
    });
  });

  it("proceeds for an allowed account, and the completed sign-in is audited with its session", async () => {
    const { hooks, events } = build({ mayUse: true });
    await expect(hooks.before({ userId: USER }, VERIFY)).resolves.toBeUndefined();
    await hooks.after({ id: SESSION, userId: USER }, VERIFY);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "m2.auth.login_succeeded",
      outcome: "success",
      userId: USER,
      sessionId: SESSION,
      context: { factor: "magic_link" },
    });
  });

  it("does not touch any other session creation (password, passkey, server-side mints)", async () => {
    const { hooks, events, mayUseMagicLink } = build({ mayUse: false });
    for (const ctx of [
      { path: "/sign-in/email" },
      { path: "/passkey/verify-authentication" },
      {},
      null,
    ]) {
      await expect(hooks.before({ userId: USER }, ctx)).resolves.toBeUndefined();
      await hooks.after({ id: SESSION, userId: USER }, ctx);
    }
    expect(mayUseMagicLink).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("an audit-sink failure never lets the refused sign-in through", async () => {
    const onAuditError = vi.fn();
    const auth = createIdentityAuth(fakeDb({ id: USER, status: "active" }), {
      requireInviteForSignUp: true,
      magicLinkPolicy: { mayUseMagicLink: async () => false },
      auditSink: async () => {
        throw new Error("audit store down");
      },
      onAuditError,
    });
    const before = (
      auth.options.databaseHooks as unknown as { session: { create: { before: Hook } } }
    ).session.create.before;
    await expect(before({ userId: USER }, VERIFY)).rejects.toMatchObject({
      body: { code: "MAGIC_LINK_NOT_ALLOWED" },
    });
    expect(onAuditError).toHaveBeenCalledTimes(1);
  });
});

describe("requesting a magic link", () => {
  const request = {
    email: EMAIL,
    url: "https://api.example.test/api/auth/magic-link/verify?token=t",
    token: "t",
  };

  it("sends no link to an account the policy does not allow, and audits the refusal", async () => {
    const { sendMagicLink, sent, events } = build({ mayUse: false });
    await sendMagicLink(request);
    expect(sent).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "m2.auth.magic_link_refused",
      outcome: "failure",
      userId: USER,
      context: { stage: "request", reason: "account_not_eligible" },
    });
    expect(JSON.stringify(events)).not.toContain(EMAIL);
  });

  it("sends the link to an allowed account", async () => {
    const { sendMagicLink, sent, events } = build({ mayUse: true });
    await sendMagicLink(request);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(EMAIL);
    expect(events).toEqual([]);
  });

  it("still answers an address with no account the way it always did (no new oracle)", async () => {
    const { sendMagicLink, sent, mayUseMagicLink } = build({ mayUse: false, userRow: null });
    await sendMagicLink(request);
    expect(sent).toHaveLength(1);
    expect(mayUseMagicLink).not.toHaveBeenCalled();
  });
});

describe("the request is audited at the bridge", () => {
  const facts = {
    relativePath: "/sign-in/magic-link",
    method: "POST",
    requestBody: { email: EMAIL },
    responseBody: { status: true },
    ip: "203.0.113.9",
  };

  it("records a request that was accepted, with a hash of the address, never the address", () => {
    const event = buildAuthAuditEvent({ ...facts, status: 200 });
    expect(event).toMatchObject({
      eventType: "m2.auth.magic_link_requested",
      outcome: "success",
      ipPrefix: "203.0.113.0/24",
    });
    expect(event?.context).toHaveProperty("emailHash");
    expect(JSON.stringify(event)).not.toContain(EMAIL);
  });

  it("records a refused request as a failure, and ignores throttling and server errors", () => {
    expect(buildAuthAuditEvent({ ...facts, status: 403 })).toMatchObject({
      eventType: "m2.auth.magic_link_requested",
      outcome: "failure",
    });
    expect(buildAuthAuditEvent({ ...facts, status: 429 })).toBeNull();
    expect(buildAuthAuditEvent({ ...facts, status: 500 })).toBeNull();
  });
});

describe("a magic link that does not verify (the bridge sees the outcome)", () => {
  const verifyFacts = (over: Record<string, unknown>) => ({
    relativePath: "/magic-link/verify",
    method: "GET",
    status: 302,
    requestBody: undefined,
    responseBody: null,
    ip: "203.0.113.9",
    location: "https://app.example.test/?error=INVALID_TOKEN",
    ...over,
  });

  it("is audited as a refusal at the verify stage, whether it answers a redirect or a 4xx", () => {
    for (const over of [{}, { status: 401, location: null }, { status: 400, location: null }]) {
      expect(buildAuthAuditEvent(verifyFacts(over))).toMatchObject({
        eventType: "m2.auth.magic_link_refused",
        outcome: "failure",
        context: { stage: "verify", reason: "token_rejected" },
      });
    }
  });

  it("is not audited when the verification succeeded, or when another hook already audited it", () => {
    for (const over of [
      { location: "https://app.example.test/portal" },
      { location: null },
      { status: 200, location: null },
      { status: 403, location: null }, // the account policy's own refusal row
      { location: "https://app.example.test/?error=MAGIC_LINK_NOT_ALLOWED" },
      { status: 429, location: null },
      { status: 500, location: null },
    ]) {
      expect(buildAuthAuditEvent(verifyFacts(over))).toBeNull();
    }
  });
});

describe("the default policy (createDbMagicLinkPolicy)", () => {
  /** A fake db that answers by table: `two_factor`/`passkey` selects, and the membership function via `execute`. */
  function policyDb(state: { totp?: boolean; passkey?: boolean; memberships?: string[] }) {
    const tableName = (table: unknown): string => {
      const nameSymbol = Object.getOwnPropertySymbols(table as object).find(
        (s) => s.description === "drizzle:Name",
      );
      return nameSymbol ? String((table as Record<symbol, unknown>)[nameSymbol]) : "";
    };
    return {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () => {
              const name = tableName(table);
              if (name === "two_factor") return state.totp ? [{ id: "tf" }] : [];
              if (name === "passkey") return state.passkey ? [{ id: "pk" }] : [];
              return [];
            },
          }),
        }),
      }),
      execute: async () => ({ rows: (state.memberships ?? []).map((status) => ({ status })) }),
    } as never;
  }
  const policy = (state: Parameters<typeof policyDb>[0]) =>
    createDbMagicLinkPolicy(policyDb(state));

  it("allows an account with no second factor and no membership (a portal invitee)", async () => {
    expect(await policy({}).mayUseMagicLink(USER)).toBe(true);
  });

  it("refuses an account with an enrolled authenticator", async () => {
    expect(await policy({ totp: true }).mayUseMagicLink(USER)).toBe(false);
  });

  it("refuses an account with a registered passkey", async () => {
    expect(await policy({ passkey: true }).mayUseMagicLink(USER)).toBe(false);
  });

  it("refuses an account holding a staff or platform membership (any status but revoked)", async () => {
    for (const status of ["active", "pending", "suspended"])
      expect(await policy({ memberships: [status] }).mayUseMagicLink(USER)).toBe(false);
  });

  it("ignores a revoked membership", async () => {
    expect(await policy({ memberships: ["revoked"] }).mayUseMagicLink(USER)).toBe(true);
  });

  it("does not decide when the membership lookup returns no row list (a failure to decide is a refusal)", async () => {
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
      execute: async () => ({}),
    } as never;
    await expect(createDbMagicLinkPolicy(db).mayUseMagicLink(USER)).rejects.toThrow(
      /membership lookup/,
    );
  });
});
