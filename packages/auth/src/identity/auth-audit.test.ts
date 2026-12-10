// packages/auth/src/identity/auth-audit.test.ts — the pure mapping behind the M2 §8.1 authentication audit trail
// (HIPAA 164.312(b)). The bridge-level suite (apps/backend/__tests__/auth-audit-trail.test.ts) proves the wiring;
// this file pins the mapping itself: which request becomes which event, at which severity, with which actor,
// and that no address, token or full IP ever rides in an event.
import { describe, expect, it } from "vitest";
import {
  AUTH_AUDIT_EVENTS,
  type AuthAuditActor,
  type AuthRequestFacts,
  buildAccountLockedEvent,
  buildAuthAuditEvent,
  buildPasswordResetEvent,
  ipPrefixOf,
  needsActor,
  relativeAuthPath,
} from "./auth-audit";
import { credentialKey } from "./credential-throttle";

const ACTOR: AuthAuditActor = { userId: "user-1", sessionId: "sess-1", organizationId: "org-1" };

const facts = (over: Partial<AuthRequestFacts>): AuthRequestFacts => ({
  relativePath: "/sign-in/email",
  method: "POST",
  status: 200,
  requestBody: {},
  responseBody: null,
  ip: "203.0.113.77",
  ...over,
});

describe("relativeAuthPath", () => {
  it("strips the base path and the query string", () => {
    expect(relativeAuthPath("/api/auth/sign-out?x=1", "/api/auth")).toBe("/sign-out");
    expect(relativeAuthPath("/api/auth/two-factor/enable", "/api/auth")).toBe("/two-factor/enable");
  });

  it("is null outside the base path, including a lookalike prefix", () => {
    expect(relativeAuthPath("/api/other/sign-out", "/api/auth")).toBeNull();
    expect(relativeAuthPath("/api/authz/sign-out", "/api/auth")).toBeNull();
    expect(relativeAuthPath("/api/auth", "/api/auth")).toBeNull();
  });
});

describe("needsActor", () => {
  it.each([
    "/sign-out",
    "/two-factor/enable",
    "/two-factor/disable",
    "/passkey/verify-registration",
    "/passkey/delete-passkey",
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
  ])("resolves the session before %s runs", (path) => {
    expect(needsActor(path)).toBe(true);
  });

  it.each(["/sign-in/email", "/get-session", "/two-factor/verify-totp"])(
    "does not need an actor for %s",
    (path) => {
      expect(needsActor(path)).toBe(false);
    },
  );
});

describe("ipPrefixOf", () => {
  it("coarsens IPv4 to its /24", () => {
    expect(ipPrefixOf("203.0.113.77")).toBe("203.0.113.0/24");
  });

  it("coarsens IPv6 to its first three groups as a /48", () => {
    expect(ipPrefixOf("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::/48");
  });

  it("expands `::` before taking the first three groups, so a compressed address gets a real /48", () => {
    expect(ipPrefixOf("2001:db8::1")).toBe("2001:db8::/48");
    expect(ipPrefixOf("2001::1")).toBe("2001::/48");
    expect(ipPrefixOf("::1")).toBe("::/48");
    expect(ipPrefixOf("::")).toBe("::/48");
    expect(ipPrefixOf("0:db8:1::5")).toBe("0:db8:1::/48");
  });

  it("puts two hosts of one /48 under one prefix, however the address is written", () => {
    expect(ipPrefixOf("2001::1")).toBe(ipPrefixOf("2001::2"));
    expect(ipPrefixOf("2001:db8::1")).toBe(ipPrefixOf("2001:0DB8:0:0:0:0:0:99"));
    expect(ipPrefixOf("2001:db8:1::1")).not.toBe(ipPrefixOf("2001:db8:2::1"));
  });

  it("drops a zone id instead of letting it into the prefix", () => {
    expect(ipPrefixOf("fe80::1%en0")).toBe("fe80::/48");
    expect(ipPrefixOf("2001:db8:abcd:12::1%2")).toBe("2001:db8:abcd::/48");
  });

  it("reads an IPv4-mapped IPv6 address (what a dual-stack socket reports) as the IPv4 it wraps", () => {
    expect(ipPrefixOf("::ffff:203.0.113.77")).toBe("203.0.113.0/24");
    expect(ipPrefixOf("::FFFF:198.51.100.9")).toBe("198.51.100.0/24");
  });

  it("reads the hex form of an IPv4-mapped address the same way", () => {
    expect(ipPrefixOf("::ffff:cb00:710b")).toBe("203.0.113.0/24");
    expect(ipPrefixOf("0:0:0:0:0:ffff:cb00:710b")).toBe("203.0.113.0/24");
  });

  it("keeps different mapped clients distinguishable instead of collapsing them to one prefix", () => {
    expect(ipPrefixOf("::ffff:203.0.113.77")).not.toBe(ipPrefixOf("::ffff:198.51.100.9"));
  });

  it("never returns the host part of a fully written address", () => {
    expect(ipPrefixOf("203.0.113.77")).not.toContain("77");
    expect(ipPrefixOf("2001:db8:abcd:12::1")).not.toContain(":12");
  });

  it.each([
    "",
    "not-an-ip",
    "10.0.0",
    "10.0.0.1.5",
    "zz::1",
    "2001:::1",
    "1::2::3",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3",
    "::ffff:300.1.1.1",
  ])("is 'unknown' for %j", (ip) => {
    expect(ipPrefixOf(ip)).toBe("unknown");
  });
});

describe("buildAuthAuditEvent: password sign-in", () => {
  it("records a successful sign-in with the user id from the response", () => {
    const event = buildAuthAuditEvent(
      facts({ responseBody: { user: { id: "user-9" } }, userAgent: "UA/1" }),
    );

    expect(event).toEqual({
      eventType: "m2.auth.login_succeeded",
      outcome: "success",
      severity: "info",
      userId: "user-9",
      ipPrefix: "203.0.113.0/24",
      userAgent: "UA/1",
      context: { factor: "password" },
    });
  });

  it("falls back to session.userId when the response names no user object", () => {
    const event = buildAuthAuditEvent(facts({ responseBody: { session: { userId: "user-5" } } }));

    expect(event?.userId).toBe("user-5");
  });

  it("records a successful sign-in with no user when the response names none", () => {
    const event = buildAuthAuditEvent(facts({ responseBody: null }));

    expect(event?.eventType).toBe("m2.auth.login_succeeded");
    expect(event).not.toHaveProperty("userId");
  });

  it("is not a login while the account is only awaiting its second factor", () => {
    expect(buildAuthAuditEvent(facts({ responseBody: { twoFactorRedirect: true } }))).toBeNull();
  });

  it("records a refused sign-in as login_failed with a hashed username, never the address", () => {
    const event = buildAuthAuditEvent(
      facts({ status: 401, requestBody: { email: "Pat.Test@example.test", password: "hunter2" } }),
    );

    expect(event).toMatchObject({
      eventType: "m2.auth.login_failed",
      outcome: "failure",
      severity: "warn",
      context: {
        reason: "invalid_credentials",
        emailHash: credentialKey("pat.test@example.test"),
      },
    });
    expect(JSON.stringify(event)).not.toMatch(/Pat\.Test|example\.test|hunter2/);
  });

  it("hashes the `username` field of a username sign-in", () => {
    const event = buildAuthAuditEvent(
      facts({ relativePath: "/sign-in/username", status: 403, requestBody: { username: "ptest" } }),
    );

    expect(event?.context).toMatchObject({ emailHash: credentialKey("ptest") });
  });

  it("omits the hash when the request names no username", () => {
    const event = buildAuthAuditEvent(facts({ status: 401, requestBody: {} }));

    expect(event?.context).toEqual({ reason: "invalid_credentials" });
  });

  it.each([400, 422, 429, 500, 503])("is not a credential verdict at status %i", (status) => {
    expect(buildAuthAuditEvent(facts({ status }))).toBeNull();
  });
});

describe("buildAuthAuditEvent: second factors", () => {
  it.each([
    ["/passkey/verify-authentication", "passkey"],
    ["/two-factor/verify-totp", "totp"],
  ])("records a successful %s as a login with that factor", (relativePath, factor) => {
    const event = buildAuthAuditEvent(
      facts({ relativePath, responseBody: { user: { id: "user-2" } } }),
    );

    expect(event).toMatchObject({
      eventType: "m2.auth.login_succeeded",
      severity: "info",
      userId: "user-2",
      context: { factor },
    });
  });

  it("records a successful backup-code sign-in as backup_code_used at warn", () => {
    const event = buildAuthAuditEvent(
      facts({
        relativePath: "/two-factor/verify-backup-code",
        responseBody: { user: { id: "user-2" } },
      }),
    );

    expect(event).toMatchObject({
      eventType: "m2.auth.backup_code_used",
      outcome: "success",
      severity: "warn",
      context: { factor: "backup_code" },
    });
  });

  it.each([400, 401, 403])("records status %i on a second factor as login_failed", (status) => {
    const event = buildAuthAuditEvent(facts({ relativePath: "/two-factor/verify-totp", status }));

    expect(event).toMatchObject({
      eventType: "m2.auth.login_failed",
      outcome: "failure",
      severity: "warn",
      context: { reason: "second_factor_invalid", factor: "totp" },
    });
  });

  it.each([429, 500])("is not a credential verdict at status %i on a second factor", (status) => {
    expect(
      buildAuthAuditEvent(facts({ relativePath: "/passkey/verify-authentication", status })),
    ).toBeNull();
  });
});

describe("buildAuthAuditEvent: authenticated account events", () => {
  it.each([
    ["/sign-out", "m2.auth.logout", "info", {}],
    ["/two-factor/enable", "m2.auth.2fa_enrolled", "info", { method: "totp" }],
    ["/two-factor/disable", "m2.auth.2fa_disabled", "warn", { method: "totp" }],
    ["/passkey/verify-registration", "m2.passkey.registered", "info", {}],
    ["/revoke-session", "m2.session.revoked", "info", { scope: "revoke-session" }],
    ["/revoke-sessions", "m2.session.revoked", "info", { scope: "revoke-sessions" }],
    ["/revoke-other-sessions", "m2.session.revoked", "info", { scope: "revoke-other-sessions" }],
  ])(
    "maps %s to %s at %s with the acting session",
    (relativePath, eventType, severity, context) => {
      const event = buildAuthAuditEvent(facts({ relativePath, actor: ACTOR }));

      expect(event).toEqual({
        eventType,
        outcome: "success",
        severity,
        userId: "user-1",
        sessionId: "sess-1",
        organizationId: "org-1",
        ipPrefix: "203.0.113.0/24",
        context,
      });
    },
  );

  it("leaves out the organization before the session is org-bound", () => {
    const event = buildAuthAuditEvent(
      facts({
        relativePath: "/sign-out",
        actor: { userId: "user-1", sessionId: "sess-1" },
      }),
    );

    expect(event).toMatchObject({ userId: "user-1", sessionId: "sess-1" });
    expect(event).not.toHaveProperty("organizationId");
  });

  it("still records the event, without actor fields, when no session was resolved", () => {
    const event = buildAuthAuditEvent(facts({ relativePath: "/sign-out", actor: null }));

    expect(event?.eventType).toBe("m2.auth.logout");
    expect(event).not.toHaveProperty("userId");
    expect(event).not.toHaveProperty("sessionId");
  });

  it("records a passkey removal at warn with the passkey id", () => {
    const event = buildAuthAuditEvent(
      facts({
        relativePath: "/passkey/delete-passkey",
        actor: ACTOR,
        requestBody: { id: "pk-1" },
      }),
    );

    expect(event).toMatchObject({
      eventType: "m2.passkey.removed",
      severity: "warn",
      userId: "user-1",
      context: { passkeyId: "pk-1" },
    });
  });

  it("records a passkey removal without an id when the body names none", () => {
    const event = buildAuthAuditEvent(
      facts({ relativePath: "/passkey/delete-passkey", actor: ACTOR, requestBody: null }),
    );

    expect(event?.context).toEqual({});
  });

  it("records nothing for a failed authenticated action", () => {
    for (const status of [400, 401, 403, 500]) {
      expect(
        buildAuthAuditEvent(facts({ relativePath: "/two-factor/disable", status, actor: ACTOR })),
      ).toBeNull();
    }
  });
});

describe("buildAuthAuditEvent: not audited", () => {
  it.each(["GET", "get", "PUT", "DELETE"])("ignores a %s request", (method) => {
    expect(
      buildAuthAuditEvent(facts({ method, relativePath: "/sign-out", actor: ACTOR })),
    ).toBeNull();
  });

  it("matches the method case-insensitively", () => {
    expect(
      buildAuthAuditEvent(facts({ method: "post", relativePath: "/sign-out", actor: ACTOR })),
    ).not.toBeNull();
  });

  it.each(["/get-session", "/callback/github", "/unknown"])("ignores %s", (relativePath) => {
    expect(buildAuthAuditEvent(facts({ relativePath, actor: ACTOR }))).toBeNull();
  });

  it("omits the user agent when none was sent", () => {
    const event = buildAuthAuditEvent(facts({ relativePath: "/sign-out", actor: ACTOR }));

    expect(event).not.toHaveProperty("userAgent");
  });
});

describe("buildAccountLockedEvent", () => {
  const NOW = new Date("2026-12-10T12:00:00.000Z");

  it("records a critical lockout with the unlock time and a hashed username", () => {
    const event = buildAccountLockedEvent({
      username: "Pat.Test@example.test",
      ip: "203.0.113.77",
      userAgent: "UA/1",
      retryAfterSeconds: 900,
      now: () => NOW,
    });

    expect(event).toEqual({
      eventType: "m2.auth.account_locked",
      outcome: "failure",
      severity: "critical",
      ipPrefix: "203.0.113.0/24",
      userAgent: "UA/1",
      context: {
        until: "2026-12-10T12:15:00.000Z",
        emailHash: credentialKey("pat.test@example.test"),
      },
    });
    expect(JSON.stringify(event)).not.toMatch(/Pat\.Test|example\.test/);
  });

  it("omits the hash and the user agent when the request had neither", () => {
    const event = buildAccountLockedEvent({
      username: null,
      ip: "2001:db8:abcd:12::1",
      retryAfterSeconds: 0,
      now: () => NOW,
    });

    expect(event.context).toEqual({ until: "2026-12-10T12:00:00.000Z" });
    expect(event.ipPrefix).toBe("2001:db8:abcd::/48");
    expect(event).not.toHaveProperty("userAgent");
  });
});

describe("buildPasswordResetEvent", () => {
  it("records the reset at warn for the named user, with no network facts", () => {
    expect(buildPasswordResetEvent("user-3")).toEqual({
      eventType: "m2.auth.password_reset",
      outcome: "success",
      severity: "warn",
      userId: "user-3",
      ipPrefix: "unknown",
      context: {},
    });
  });
});

describe("AUTH_AUDIT_EVENTS", () => {
  it("names every emitted event under the m2 namespace", () => {
    for (const eventType of Object.values(AUTH_AUDIT_EVENTS)) {
      expect(eventType).toMatch(/^m2\.(auth|passkey|session)\./);
    }
  });
});
