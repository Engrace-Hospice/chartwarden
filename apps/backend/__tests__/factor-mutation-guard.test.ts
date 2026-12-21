// apps/backend/__tests__/factor-mutation-guard.test.ts — changing a sign-in factor (passkey or two-factor
// enrolment) needs either the very first enrolment or a fresh step-up, and a passkey add is announced to the
// account holder. Exercises the real Fastify <-> Better Auth bridge with a stub handler (no DB): the guard
// decides before the handler runs.
import { passkeyAddedNotice, registerIdentityAuth } from "@chartwarden/auth";
import { ChartWardenError } from "@chartwarden/types";
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";
import {
  FACTOR_MUTATION_PATHS,
  createFactorMutationGuard,
} from "../src/modules/02-identity/factor-mutation-guard";

const USER = "00000000-0000-4000-8000-000000000001";
const SESSION = "00000000-0000-4000-8000-000000000002";
const ORG = "00000000-0000-4000-8000-000000000003";
const EMAIL = "clinician@example.test";

const MUTATIONS: ReadonlyArray<{ method: "GET" | "POST"; path: string }> = [
  { method: "GET", path: "/passkey/generate-register-options" },
  { method: "POST", path: "/passkey/verify-registration" },
  { method: "POST", path: "/passkey/delete-passkey" },
  { method: "POST", path: "/two-factor/enable" },
  { method: "POST", path: "/two-factor/disable" },
  { method: "POST", path: "/two-factor/generate-backup-codes" },
  // Not a change, but it hands out the enrolled authenticator's secret, which is the factor itself.
  { method: "POST", path: "/two-factor/get-totp-uri" },
];

const renderError = (
  err: unknown,
  reply: { status: (n: number) => { send: (b: unknown) => unknown } },
) =>
  err instanceof ChartWardenError
    ? reply.status(err.statusCode).send({ code: err.code })
    : reply.status(500).send({ code: "INTERNAL" });

interface Harness {
  readonly app: FastifyInstance;
  readonly handler: ReturnType<typeof vi.fn>;
  readonly notices: Array<{ userId: string; email?: string }>;
  readonly noticeErrors: unknown[];
}

function build(opts: {
  hasFactor: boolean;
  stepUpFresh: boolean;
  preOrgPasskeyStepUpFresh?: boolean;
  organizationId?: string | null;
  handlerStatus?: number;
  noticeThrows?: boolean;
  noticeHangs?: boolean;
  anonymous?: boolean;
}): Harness {
  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => renderError(err, reply));
  const handler = vi.fn(
    async () =>
      new Response("{}", {
        status: opts.handlerStatus ?? 200,
        headers: { "content-type": "application/json" },
      }),
  );
  const notices: Harness["notices"] = [];
  const noticeErrors: unknown[] = [];
  registerIdentityAuth(
    app,
    {
      handler,
      api: {
        getSession: async () =>
          opts.anonymous
            ? null
            : {
                user: { id: USER, email: EMAIL },
                session: {
                  id: SESSION,
                  ...("organizationId" in opts
                    ? opts.organizationId
                      ? { activeOrganizationId: opts.organizationId }
                      : {}
                    : { activeOrganizationId: ORG }),
                },
              },
      },
    },
    {
      guard: createFactorMutationGuard({
        hasAnyFactor: async () => opts.hasFactor,
        stepUpFresh: async () => opts.stepUpFresh,
        preOrgPasskeyStepUpFresh: async () => opts.preOrgPasskeyStepUpFresh ?? false,
      }),
      noticeTimeoutMs: 25,
      onPasskeyRegistered: async (input) => {
        if (opts.noticeThrows) throw new Error("mail transport down");
        if (opts.noticeHangs) await new Promise<never>(() => undefined);
        notices.push({ userId: input.userId, email: input.email });
      },
      onNoticeError: (err) => noticeErrors.push(err),
    },
  );
  return { app, handler, notices, noticeErrors };
}

describe("the factor-mutation path list", () => {
  it("names every passkey and two-factor mutation the guard covers", () => {
    expect([...FACTOR_MUTATION_PATHS].sort()).toEqual(MUTATIONS.map((m) => m.path).sort());
  });
});

describe("factor changes need first enrolment or a fresh step-up", () => {
  for (const { method, path } of MUTATIONS) {
    it(`${method} ${path}: refused 403 STEP_UP_REQUIRED when a factor exists and the session has no fresh step-up`, async () => {
      const { app, handler } = build({ hasFactor: true, stepUpFresh: false });
      const res = await app.inject({ method, url: `/api/auth${path}`, payload: {} });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ code: "STEP_UP_REQUIRED" });
      expect(handler).not.toHaveBeenCalled();
      await app.close();
    });

    it(`${method} ${path}: allowed when a factor exists and the step-up is fresh`, async () => {
      const { app, handler } = build({ hasFactor: true, stepUpFresh: true });
      const res = await app.inject({ method, url: `/api/auth${path}`, payload: {} });
      expect(res.statusCode).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);
      await app.close();
    });

    it(`${method} ${path}: allowed as the very first enrolment (no factor yet), with no step-up`, async () => {
      const { app, handler } = build({ hasFactor: false, stepUpFresh: false });
      const res = await app.inject({ method, url: `/api/auth${path}`, payload: {} });
      expect(res.statusCode).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);
      await app.close();
    });
  }

  it("hands the step-up check the session id and organisation (undefined before an org is bound)", async () => {
    const stepUpFresh = vi.fn(async () => false);
    const app = Fastify();
    app.setErrorHandler((err, _req, reply) => renderError(err, reply));
    registerIdentityAuth(
      app,
      {
        handler: async () => new Response("{}", { status: 200 }),
        api: { getSession: async () => ({ user: { id: USER }, session: { id: SESSION } }) },
      },
      { guard: createFactorMutationGuard({ hasAnyFactor: async () => true, stepUpFresh }) },
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/passkey/verify-registration",
      payload: {},
    });
    expect(res.statusCode).toBe(403);
    expect(stepUpFresh).toHaveBeenCalledWith({ organizationId: undefined, sessionId: SESSION });
    await app.close();
  });

  it("allows only pre-org passkey enrollment after a fresh TOTP proof in that session", async () => {
    for (const path of ["/passkey/generate-register-options", "/passkey/verify-registration"]) {
      const { app, handler } = build({
        hasFactor: true,
        stepUpFresh: false,
        preOrgPasskeyStepUpFresh: true,
        organizationId: null,
      });
      const res = await app.inject({
        method: path.includes("generate") ? "GET" : "POST",
        url: `/api/auth${path}`,
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);
      await app.close();
    }

    for (const { method, path } of MUTATIONS.filter(
      ({ path }) =>
        !path.includes("generate-register-options") && !path.includes("verify-registration"),
    )) {
      const { app, handler } = build({
        hasFactor: true,
        stepUpFresh: false,
        preOrgPasskeyStepUpFresh: true,
        organizationId: null,
      });
      const res = await app.inject({ method, url: `/api/auth${path}`, payload: {} });
      expect(res.statusCode).toBe(403);
      expect(handler).not.toHaveBeenCalled();
      await app.close();
    }
  });

  it("an unresolvable session on a factor mutation is refused 401 before the handler", async () => {
    const { app, handler } = build({ hasFactor: true, stepUpFresh: true, anonymous: true });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/passkey/verify-registration",
      payload: {},
    });
    expect(res.statusCode).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    await app.close();
  });

  it("does not consult the factor store for paths that are not factor mutations", async () => {
    const hasAnyFactor = vi.fn(async () => true);
    const app = Fastify();
    registerIdentityAuth(
      app,
      { handler: async () => new Response("{}", { status: 200 }) },
      { guard: createFactorMutationGuard({ hasAnyFactor, stepUpFresh: async () => false }) },
    );
    for (const url of [
      "/api/auth/get-session",
      "/api/auth/passkey/list-user-passkeys",
      "/api/auth/passkey/generate-authenticate-options",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
    }
    expect(hasAnyFactor).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("the passkey-added notice", () => {
  it("is addressed to the account holder and carries no link or credential", () => {
    const message = passkeyAddedNotice(EMAIL);
    expect(message.to).toBe(EMAIL);
    expect(message.subject).toMatch(/passkey/i);
    expect(message.text).not.toMatch(/https?:\/\//i);
  });
});

describe("a passkey add is announced to the account holder", () => {
  it("reports the registration (user id and address) after a successful verify-registration", async () => {
    const { app, notices } = build({ hasFactor: false, stepUpFresh: false });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/passkey/verify-registration",
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(notices).toEqual([{ userId: USER, email: EMAIL }]);
    await app.close();
  });

  it("sends nothing when the registration failed", async () => {
    const { app, notices } = build({ hasFactor: false, stepUpFresh: false, handlerStatus: 400 });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/passkey/verify-registration",
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(notices).toEqual([]);
    await app.close();
  });

  it("sends nothing for other factor changes", async () => {
    const { app, notices } = build({ hasFactor: false, stepUpFresh: false });
    await app.inject({ method: "POST", url: "/api/auth/passkey/delete-passkey", payload: {} });
    await app.inject({ method: "POST", url: "/api/auth/two-factor/enable", payload: {} });
    expect(notices).toEqual([]);
    await app.close();
  });

  it("a failing mail transport never fails the registration and is reported", async () => {
    const { app, noticeErrors } = build({
      hasFactor: false,
      stepUpFresh: false,
      noticeThrows: true,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/passkey/verify-registration",
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(noticeErrors).toHaveLength(1);
    await app.close();
  });

  it("a mail transport that never answers does not hold the registration response, and is reported", async () => {
    const { app, noticeErrors } = build({
      hasFactor: false,
      stepUpFresh: false,
      noticeHangs: true,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/passkey/verify-registration",
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(noticeErrors).toHaveLength(1);
    await app.close();
  });
});
