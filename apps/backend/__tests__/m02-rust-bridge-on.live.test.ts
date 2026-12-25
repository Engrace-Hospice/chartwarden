/**
 * CW-AC-07 — the Bun→Rust bridge turned ON, as the controls of the register row, LIVE Postgres as the NOBYPASSRLS
 * `chartwarden_app` role. Test-only: nothing here enables the bridge in any deployment (compose still ships
 * `RUST_ROUTES: ""`, `RUST_PARITY_SWEEP: "off"`).
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:rust-bridge-on:live          (SUPERUSER url, THROWAWAY database)
 *   CW_RUST_SERVER_BIN=/path/to/cw-server  … bun run test:rust-bridge-on:live             (the same suite against a real cw-server)
 *
 * The composition is the production one, not a shim: REAL Better Auth sign-in and session cookie; the REAL authenticate hook
 * and DB session resolver; the REAL RBAC engine over the REAL Drizzle store; the REAL `mountAuthorizationRoutes` (so the real
 * `GET /api/v1/me/permissions` handler); the bridge built exactly as `apps/backend/src/index.ts` builds it
 * (`parseRustBridgeConfig` with the key read from `CW_ACTOR_SIGNING_KEY_FILE`, `createAssertionSigner`, `createRustClient`,
 * `createMePermissionsBridge`) and talking over a real Unix socket. The Rust end is `_rust-stand-in.ts`: a port of the `cw-actor`
 * verifier and the `cw-server` permission read, with its own `chartwarden_app` pool. It proves the Bun half and the wire
 * contract; the Rust half is enforced in `chartwarden-rust`. With CW_RUST_SERVER_BIN the stand-in fronts a real `cw-server`
 * and the HTTP status of each Rust call, which the cases read through `accepted()`, is the real server's (the cases that need
 * a server that misbehaves on demand then do not run, and say so in their title: they are NOT silently skipped).
 *
 * What it proves with the bridge on (assertions on HTTP answers, the recorded Rust-side requests, audit rows and log lines):
 *   - Bun signs only after authentication: no cookie, a forged cookie, a signed-out session and a session with no active
 *     membership are refused exactly as on the Bun path, and Rust sees nothing;
 *   - the assertion's identity comes from the verified session (never from a client header or query), the org follows the
 *     session's active org (two-org user), a forged X-CW-Actor-Assertion never reaches Rust, and no cookie, authorization or
 *     CSRF header is forwarded;
 *   - every assertion passes a strict verifier: fresh `jti`, <= 30 s, bound to GET and the exact path, canonical ids;
 *   - Rust itself refuses, asked directly with Bun's own signer: no assertion, an altered payload, another key, another path,
 *     an expired assertion, the header twice, a replay; and takes the parity-sweep class on this route;
 *   - the served answer equals the Bun path's; a revoked grant is not served once Bun's cache is invalidated (Rust has no
 *     cache); the bridge adds no audit row (this route writes none);
 *   - superadmin parity: a platform-owned `superadmin` (Bun's code catalog) and a legacy tenant-owned role keyed `superadmin`
 *     (nothing) are answered the same by Rust as by Bun, and the sweep finds no difference. Only against a real cw-server
 *     (CW_RUST_SERVER_BIN) do they bite: a chartwarden-rust older than its superadmin-parity change (PR #17) FAILS both, which
 *     is what makes them a ratchet. In stand-in mode they check the Bun half (the bridge serves what Rust answers) and the
 *     stand-in's own copy of the fixed rules, and cannot fail on a stale Rust;
 *   - a failing Rust never reaches a client and never skips a control: 500, a rejected assertion, a hang, a reset, a malformed
 *     or over-broad body, a missing socket all end in Bun's own answer; the circuit opens after five failures; a Bun failure
 *     after a Rust failure is the standard error envelope;
 *   - shadow mode explains a stale cache and reports a planted divergence as `unexplained`, ids and counts only;
 *   - the daily parity sweep (class `parity-sweep`) compares every active membership under the real platform login and the
 *     audited bypass, and writes its `platform.bypass_invoked` row;
 *   - no permission key, assertion, cookie, e-mail address or password appears in any bridge log line;
 *   - the real composition root refuses to boot on a bad bridge configuration.
 *
 * What this does NOT prove (it stays in the register row): the Rust code itself, the compose topology and the signed image,
 * the production secret, and behaviour on the real production stack.
 *
 * The password breach check is incidental here, so its outbound request is answered in-process and the suite does not depend
 * on that service. `test:auth:live` (AUTH-T06) still calls the real one.
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  type RbacEngineHandle,
  createCredentialThrottle,
  createDbActorEnrichmentReader,
  createDbEffectivePermissionStore,
  createDbSessionContextStore,
  createIdentityAuth,
  createInMemoryFailedLoginStore,
  createSessionContextResolver,
  getIdentitySession,
  registerDbEffectivePermissionResolver,
  registerIdentityAuth,
  resetAuthorizationContract,
  resetRbacEngine,
  resolveEffectivePermissions,
} from "@chartwarden/auth";
import { type DbClient, createDbClient } from "@chartwarden/db";
import { registerPlatformJob, resetPlatformJobRegistry } from "@chartwarden/tenancy";
import type { FastifyInstance } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildActiveOrgEnumerator } from "../src/bootstrap/active-org-enumerator";
import { buildServer, createSessionAuthenticate } from "../src/bootstrap/index";
import {
  RUST_PARITY_SWEEP_JOB_ID,
  SWEEP_STATEMENT_TIMEOUT_MS,
  createAssertionSigner,
  createMePermissionsBridge,
  createRustClient,
  createSweepMembershipReader,
  parseRustBridgeConfig,
  runParitySweep,
} from "../src/bootstrap/rust-bridge";
import { m34PlatformBypassAuditor } from "../src/index";
import { mountAuthorizationRoutes } from "../src/modules/03-authorization/index";
import { appRoleConnectionString, dropLiveRoles, resetPublicSchema } from "./_live-app-role";
import { liveNoteClosureGate } from "./_live-note-closure-gate";
import { liveOrganizationStage } from "./_live-organization-stage";
import {
  DIVERGENT_KEY,
  RUST_SECRET_MARKER,
  type RecordedRequest,
  type StandIn,
  type StandInBehaviour,
  accepted,
  generateActorKey,
  nodeUnixFetch,
  startRustStandIn,
} from "./_rust-stand-in";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const REAL_BIN = process.env.CW_RUST_SERVER_BIN;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const REPO_ROOT = join(__dirname, "../../..");
const ORIGIN = "http://localhost:3000";
const PATH = "/api/v1/me/permissions";
const ORG_A = "11111111-1111-4111-8111-1111c0de0a07";
const ORG_B = "22222222-2222-4222-8222-2222c0de0b07";
const PLATFORM_PASSWORD = "platform-live-password-rust-bridge";
const NEEDS_STAND_IN = "stand-in only: a real cw-server cannot be told to misbehave";

const P_A1 = "bridge.live.a1";
const P_A2 = "bridge.live.a2";
const P_A3 = "bridge.live.a3";
const P_B1 = "bridge.live.b1";
const ALL_KEYS = [P_A1, P_A2, P_A3, P_B1];

interface LogLine {
  readonly level: "info" | "warn";
  readonly obj: Record<string, unknown>;
  readonly msg: string;
}
interface Account {
  readonly email: string;
  readonly password: string;
  readonly userId: string;
}
interface Session {
  readonly cookie: string;
  readonly sessionId: string;
}
type Bridge = ReturnType<typeof createMePermissionsBridge>;

const sorted = (xs: readonly string[]): string[] => [...xs].sort();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!DB_URL)(
  `CW-AC-07 Rust bridge ON, LIVE Postgres as chartwarden_app (${REAL_BIN ? "real cw-server" : "Rust stand-in"})`,
  () => {
    let admin: Client;
    let handle: ReturnType<typeof createDbClient>;
    let platform: ReturnType<typeof createDbClient> | undefined;
    let auth: ReturnType<typeof createIdentityAuth>;
    let rbac: RbacEngineHandle;
    let resolver: ReturnType<typeof createSessionContextResolver>;
    let appOff: FastifyInstance;
    let appServe: FastifyInstance;
    let serveBridge: { bridge: Bridge; lines: LogLine[] };
    let standIn: StandIn;
    let realServer: ReturnType<typeof spawn> | undefined;
    const realServerLog: string[] = [];
    let dir: string;
    let keyFile: string;
    let socket: string;
    let appUrl: string;
    let actorKey: ReturnType<typeof generateActorKey>;
    const roleIds: Record<string, string> = {};
    const closers: (() => Promise<void>)[] = [];
    const allLogLines: LogLine[] = [];
    const secretsSeen: string[] = [];
    let breachCheckDown = false;
    let fetchSpy: { mockRestore(): void } | undefined;

    /** Answers the breach-check request ("no match", or a network failure); every other request goes out unchanged. */
    function stubBreachCheck() {
      const realFetch = globalThis.fetch;
      fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname !== "api.pwnedpasswords.com") return realFetch(input, init);
        if (breachCheckDown) throw new TypeError("fetch failed");
        return new Response(`${"0".repeat(35)}:0`);
      });
    }

    // ── composition ──────────────────────────────────────────────────────────────────────────────────────────

    /** The bridge exactly as the composition root builds it (apps/backend/src/index.ts, `rustBridgeConfig` .. `createMePermissionsBridge`). */
    function newBridge(mode: "shadow" | "serve", env: Record<string, string> = {}) {
      const lines: LogLine[] = [];
      const config = parseRustBridgeConfig({
        RUST_ROUTES: "me-permissions",
        RUST_ROUTE_MODE: mode,
        RUST_SOCKET: socket,
        RUST_TIMEOUT_MS: "2000",
        CW_ACTOR_SIGNING_KEY_FILE: keyFile,
        ...env,
      });
      if (!config.signingKey) throw new Error("the bridge is on, so the key must have loaded");
      const bridge = createMePermissionsBridge({
        config,
        signer: createAssertionSigner(config.signingKey),
        client: createRustClient(config.socketPath, config.timeoutMs, nodeUnixFetch),
        logger: {
          info: (obj, msg) => lines.push({ level: "info", obj, msg }),
          warn: (obj, msg) => lines.push({ level: "warn", obj, msg }),
        },
      });
      closers.push(async () => bridge.close());
      return { bridge, lines };
    }

    /** The real authenticate hook + the real authorization routes; `failBun` makes Bun's own resolver throw. */
    function makeApp(bridge?: Bridge, failBun = false) {
      const app = buildServer({
        db: handle.db as never,
        security: { rateLimitEnabled: false },
        authenticate: createSessionAuthenticate({
          organizationStage: liveOrganizationStage,
          noteClosureGate: liveNoteClosureGate,
          getSnapshot: (request) => getIdentitySession(auth, request.raw.headers),
          getResolver: () => resolver,
        }),
      });
      const engine: RbacEngineHandle = failBun
        ? {
            ...rbac,
            resolver: async () => {
              throw new Error("bun resolver down SECRET-SQL-DETAIL");
            },
          }
        : rbac;
      mountAuthorizationRoutes(app, handle.db as DbClient, engine, undefined, undefined, bridge);
      closers.push(() => app.close());
      return app;
    }

    // ── seeding and sessions ─────────────────────────────────────────────────────────────────────────────────

    async function newRole(org: string, key: string, perms: string[]) {
      const id = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,$2,$2,'clinical_staff',true) RETURNING id",
          [org, key],
        )
      ).rows[0].id as string;
      for (const p of perms)
        await admin.query(
          "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,$3)",
          [org, id, p],
        );
      roleIds[`${org}:${key}`] = id;
    }

    async function newAccount(label: string): Promise<Account> {
      const email = `${label}-${randomUUID().slice(0, 8)}@rust-bridge.test`;
      const password = `Wx9$${randomUUID()}Qz!`;
      await auth.api.signUpEmail({ body: { email, password, name: label } });
      const userId = (await admin.query(`SELECT id FROM "user" WHERE email=$1`, [email])).rows[0]
        .id as string;
      secretsSeen.push(email, password);
      return { email, password, userId };
    }

    async function joinOrg(
      user: Account,
      org: string,
      roleKeys: string[],
      status: "active" | "revoked" = "active",
    ) {
      const membershipId = (
        await admin.query(
          "INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,$3) RETURNING id",
          [user.userId, org, status],
        )
      ).rows[0].id as string;
      for (const k of roleKeys)
        await admin.query(
          "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
          [org, membershipId, roleIds[`${org}:${k}`]],
        );
      return membershipId;
    }

    /** Real sign-in over HTTP, then bind the session to `org` (the effect of select-organization). */
    async function sessionFor(user: Account, org: string): Promise<Session> {
      const res = await appOff.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN },
        payload: { email: user.email, password: user.password },
      });
      expect(res.statusCode).toBe(200);
      const sessionId = (
        await admin.query(
          "SELECT id FROM session WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",
          [user.userId],
        )
      ).rows[0].id as string;
      await admin.query("UPDATE session SET active_organization_id=$1 WHERE id=$2", [
        org,
        sessionId,
      ]);
      const cookie = res.cookies
        .filter((c) => c.name !== "chartwarden_csrf")
        .map((c) => `${c.name}=${c.value}`)
        .join("; ");
      secretsSeen.push(...res.cookies.map((c) => c.value));
      return { cookie, sessionId };
    }

    const get = (
      app: FastifyInstance,
      cookie?: string,
      headers: Record<string, string> = {},
      url = PATH,
    ) => app.inject({ method: "GET", url, headers: { ...(cookie ? { cookie } : {}), ...headers } });

    /** The answer, normalised for comparison: status, and either the sorted permission set or the error envelope's code. */
    const shape = (res: { statusCode: number; json: () => unknown }) => {
      const body = res.json() as { permissions?: string[]; error?: { code?: string } };
      return {
        status: res.statusCode,
        permissions: body.permissions ? sorted(body.permissions) : undefined,
        code: body.error?.code,
      };
    };

    const rustSaw = () => standIn.requests.length;
    const lastClaims = () => {
      const v = standIn.requests[standIn.requests.length - 1]?.verdict;
      return v?.ok ? v.claims : undefined;
    };
    async function untilStat(read: () => number, n: number, what: string) {
      for (let i = 0; i < 100; i += 1) {
        if (read() >= n) return;
        await sleep(30);
      }
      throw new Error(`${what}: expected ${n}, saw ${read()}`);
    }

    /** One run of the daily sweep, wired as index.ts wires it, on the real platform login and the real audited bypass. */
    async function runSweep() {
      if (!platform) {
        const provisioned = spawnSync("bun", ["run", "scripts/db/provision-runtime-roles.ts"], {
          cwd: REPO_ROOT,
          env: {
            PATH: process.env.PATH ?? "",
            HOME: process.env.HOME ?? "",
            PROVISION_DATABASE_URL: DB_URL,
            CHARTWARDEN_PLATFORM_PASSWORD: PLATFORM_PASSWORD,
          },
          encoding: "utf8",
        });
        expect(provisioned.status, provisioned.stderr).toBe(0);
        const platformUrl = new URL(DB_URL as string);
        platformUrl.username = "chartwarden_platform_login";
        platformUrl.password = PLATFORM_PASSWORD;
        platform = createDbClient({ connectionString: platformUrl.toString() });
        registerPlatformJob(RUST_PARITY_SWEEP_JOB_ID);
      }
      const planned = Number(
        (
          await admin.query(
            `SELECT count(*)::int AS n FROM (
               SELECT DISTINCT m.user_id, m.organization_id FROM membership m
                 JOIN organization o ON o.id = m.organization_id
                WHERE m.status = 'active' AND o.status = 'active') t`,
          )
        ).rows[0].n,
      );
      const config = parseRustBridgeConfig({
        RUST_PARITY_SWEEP: "on",
        RUST_SOCKET: socket,
        CW_ACTOR_SIGNING_KEY_FILE: keyFile,
      });
      const lines: LogLine[] = [];
      const members = createSweepMembershipReader(handle.db as DbClient);
      const freshStore = createDbEffectivePermissionStore(handle.db as DbClient, {
        statementTimeoutMs: SWEEP_STATEMENT_TIMEOUT_MS,
      });
      const enumerator = buildActiveOrgEnumerator({
        platformDb: platform.db,
        auditBypass: m34PlatformBypassAuditor,
        jobId: RUST_PARITY_SWEEP_JOB_ID,
        reason: "CW-RUST-M02 parity sweep: active-org list",
        statementTimeoutMs: SWEEP_STATEMENT_TIMEOUT_MS,
      });
      const before = rustSaw();
      const summary = await runParitySweep({
        listActiveOrgs: () => enumerator.listActiveOrgs(),
        listActiveMembers: members.listActiveMembers,
        countActiveMembers: members.countActiveMembers,
        freshPermissions: async (org, user) => [
          ...resolveEffectivePermissions(await freshStore.loadGrants(org, user), Date.now())
            .permissions,
        ],
        signer: createAssertionSigner(config.signingKey as NonNullable<typeof config.signingKey>),
        client: createRustClient(config.socketPath, config.timeoutMs, nodeUnixFetch),
        logger: {
          info: (obj, msg) => lines.push({ level: "info", obj, msg }),
          warn: (obj, msg) => lines.push({ level: "warn", obj, msg }),
        },
        runId: `sweep-${randomUUID()}`,
      });
      return { summary, planned, lines, requests: standIn.requests.slice(before) };
    }

    /** The PRODUCTION client and signer under Bun (the runtime that has `fetch({ unix })`), against the same socket. */
    async function bunProbe(env: Record<string, string>): Promise<Record<string, unknown>> {
      const { stdout } = await promisify(execFile)("bun", [join(__dirname, "_bun-unix-probe.ts")], {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          RUST_SOCKET: socket,
          RUST_TIMEOUT_MS: "2000",
          CW_ACTOR_SIGNING_KEY_FILE: keyFile,
          ...env,
        },
        timeout: 60_000,
      });
      return JSON.parse(stdout.trim().split("\n").pop() as string);
    }

    // ── set-up and tear-down ─────────────────────────────────────────────────────────────────────────────────

    async function startRealServer() {
      const sock = join(dir, "real.sock");
      realServer = spawn(REAL_BIN as string, [], {
        env: {
          PATH: process.env.PATH ?? "",
          DATABASE_URL: appUrl,
          CW_ACTOR_PUBLIC_KEYS: actorKey.publicKeyEnv,
          CW_RUST_SOCKET: sock,
          RUST_LOG: "info",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const s of [realServer.stdout, realServer.stderr])
        s?.on("data", (c: Buffer) => realServerLog.push(c.toString()));
      for (let i = 0; i < 100 && !existsSync(sock); i += 1) await sleep(100);
      if (!existsSync(sock)) throw new Error(`cw-server did not listen: ${realServerLog.join("")}`);
      return sock;
    }

    beforeAll(async () => {
      stubBreachCheck();
      process.env.BETTER_AUTH_SECRET ??= "test-secret-at-least-32-characters-long-xx";
      dir = mkdtempSync(join(tmpdir(), "cw-ac07-"));
      socket = join(dir, "s.sock");
      keyFile = join(dir, "actor-key");
      actorKey = generateActorKey();
      writeFileSync(keyFile, `${actorKey.signingKeyEnv}\n`, { mode: 0o600 });
      secretsSeen.push(actorKey.signingKeyEnv.split("=")[1] as string);

      admin = new Client({ connectionString: DB_URL });
      await admin.connect();
      await resetPublicSchema(admin);
      await dropLiveRoles(admin);
      for (const f of readdirSync(MIGRATIONS_DIR)
        .filter((x) => x.endsWith(".sql"))
        .sort()) {
        await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
      }
      for (const [id, slug] of [
        [ORG_A, "rb-a"],
        [ORG_B, "rb-b"],
      ] as const) {
        await admin.query(
          "INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,$2,$2,$2,'active')",
          [id, slug],
        );
      }
      for (const k of ALL_KEYS)
        await admin.query(
          "INSERT INTO permission (key,resource,action,category) VALUES ($1,'x','y','clinical') ON CONFLICT (key) DO NOTHING",
          [k],
        );
      await newRole(ORG_A, "rb_clinician", [P_A1, P_A2]);
      await newRole(ORG_A, "rb_extra", [P_A3]);
      await newRole(ORG_B, "rb_biller", [P_B1]);

      appUrl = await appRoleConnectionString(admin, DB_URL as string);
      handle = createDbClient({ connectionString: appUrl });
      auth = createIdentityAuth(handle.db as never);
      resetAuthorizationContract();
      resetRbacEngine();
      rbac = registerDbEffectivePermissionResolver(handle.db as never);
      resolver = createSessionContextResolver(
        createDbSessionContextStore(
          handle.db as never,
          createDbActorEnrichmentReader(handle.db as never),
        ),
      );

      const upstreamSocket = REAL_BIN ? await startRealServer() : undefined;
      standIn = await startRustStandIn({
        socketPath: socket,
        publicKeys: new Map([[actorKey.kid, actorKey.publicKey]]),
        appDatabaseUrl: appUrl,
        ...(upstreamSocket ? { upstreamSocket } : {}),
      });

      appOff = makeApp();
      registerIdentityAuth(appOff, auth, {
        credentialThrottle: createCredentialThrottle(createInMemoryFailedLoginStore()),
      });
      serveBridge = newBridge("serve");
      appServe = makeApp(serveBridge.bridge);
    }, 300_000);

    afterAll(async () => {
      fetchSpy?.mockRestore();
      for (const close of closers.splice(0)) await close().catch(() => undefined);
      await standIn?.close().catch(() => undefined);
      realServer?.kill("SIGTERM");
      await platform?.close().catch(() => undefined);
      await handle?.close().catch(() => undefined);
      await admin?.end().catch(() => undefined);
      resetPlatformJobRegistry();
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    // ── 1. Bun signs only after authentication ───────────────────────────────────────────────────────────────

    describe("authentication and identity", () => {
      it("a staff session is answered by Rust, and the answer equals the Bun path's", async () => {
        const alice = await newAccount("alice");
        await joinOrg(alice, ORG_A, ["rb_clinician"]);
        const s = await sessionFor(alice, ORG_A);
        const off = shape(await get(appOff, s.cookie));
        const before = rustSaw();
        const servedBefore = serveBridge.bridge.stats().served;

        const on = shape(await get(appServe, s.cookie));

        expect(off).toEqual({ status: 200, permissions: [P_A1, P_A2], code: undefined });
        expect(on).toEqual(off);
        expect(rustSaw()).toBe(before + 1);
        expect(serveBridge.bridge.stats().served).toBe(servedBefore + 1);
        expect(lastClaims()).toMatchObject({
          iss: "cw-bun",
          aud: "cw-rust",
          sub: alice.userId,
          org: ORG_A,
          sid: s.sessionId,
          mth: "GET",
          pth: PATH,
        });
        expect(lastClaims()?.cls).not.toBe("parity-sweep");
        expect(lastClaims()?.rid).toMatch(/\S/);
        expect(standIn.requests[standIn.requests.length - 1]?.status).toBe(200);
      });

      it("a member of two orgs is answered for the org the SESSION is bound to, and the assertion carries that org", async () => {
        const bob = await newAccount("bob");
        await joinOrg(bob, ORG_A, ["rb_clinician"]);
        await joinOrg(bob, ORG_B, ["rb_biller"]);
        const inA = await sessionFor(bob, ORG_A);
        const inB = await sessionFor(bob, ORG_B);

        const a = shape(await get(appServe, inA.cookie));
        expect(lastClaims()).toMatchObject({ org: ORG_A, sub: bob.userId });
        const b = shape(await get(appServe, inB.cookie));
        expect(lastClaims()).toMatchObject({ org: ORG_B, sub: bob.userId });

        expect(a.permissions).toEqual([P_A1, P_A2]);
        expect(b.permissions).toEqual([P_B1]);
        expect(a).toEqual(shape(await get(appOff, inA.cookie)));
        expect(b).toEqual(shape(await get(appOff, inB.cookie)));
      });

      it("a client cannot choose the identity that is signed: headers and query parameters naming another user or org change nothing", async () => {
        const carol = await newAccount("carol");
        await joinOrg(carol, ORG_A, ["rb_extra"]);
        const mallory = await newAccount("mallory");
        await joinOrg(mallory, ORG_B, ["rb_biller"]);
        const s = await sessionFor(carol, ORG_A);

        const res = await get(
          appServe,
          s.cookie,
          {
            "x-organization-id": ORG_B,
            "x-org-id": ORG_B,
            "x-user-id": mallory.userId,
            "x-forwarded-user": mallory.userId,
          },
          `${PATH}?organizationId=${ORG_B}&userId=${mallory.userId}&org=${ORG_B}`,
        );

        expect(shape(res)).toMatchObject({ status: 200, permissions: [P_A3] });
        expect(lastClaims()).toMatchObject({ sub: carol.userId, org: ORG_A });
      });

      it("unauthenticated, forged-cookie and signed-out requests are refused exactly as on the Bun path, and Rust sees nothing", async () => {
        const dora = await newAccount("dora");
        await joinOrg(dora, ORG_A, ["rb_clinician"]);
        const live = await sessionFor(dora, ORG_A);
        const signedOut = await sessionFor(dora, ORG_A);
        await admin.query("DELETE FROM session WHERE id=$1", [signedOut.sessionId]);
        const before = rustSaw();

        for (const cookie of [
          undefined,
          "better-auth.session_token=forged.value",
          signedOut.cookie,
        ]) {
          const off = shape(await get(appOff, cookie));
          const on = shape(await get(appServe, cookie));
          expect(on).toEqual(off);
          expect(on.status).toBe(401);
          expect(on.permissions).toBeUndefined();
        }
        expect(rustSaw()).toBe(before);
        // and the live session still works, so the refusals above were about the credentials
        expect(shape(await get(appServe, live.cookie)).status).toBe(200);
      });

      it("a session whose user has no active membership in its org (never a member, or revoked) is refused as on the Bun path, and Rust sees nothing", async () => {
        const erin = await newAccount("erin");
        await joinOrg(erin, ORG_B, ["rb_biller"]);
        const wrongOrg = await sessionFor(erin, ORG_A); // bound to an org she is not a member of
        const frank = await newAccount("frank");
        await joinOrg(frank, ORG_A, ["rb_clinician"], "revoked");
        const revoked = await sessionFor(frank, ORG_A);
        const before = rustSaw();

        for (const s of [wrongOrg, revoked]) {
          const off = shape(await get(appOff, s.cookie));
          const on = shape(await get(appServe, s.cookie));
          // the authenticate hook refuses it before the handler, so the bridge never runs
          expect(off).toEqual({
            status: 401,
            permissions: undefined,
            code: "ORGANIZATION_NOT_SELECTED",
          });
          expect(on).toEqual(off);
        }
        expect(rustSaw()).toBe(before);
      });

      it("a forged X-CW-Actor-Assertion never reaches Rust: Rust sees exactly one assertion, Bun's own, and no credential header", async () => {
        const gus = await newAccount("gus");
        await joinOrg(gus, ORG_A, ["rb_clinician"]);
        const s = await sessionFor(gus, ORG_A);
        const forged = "eyJhbGciOiJFZERTQSIsImtpZCI6ImsxIn0.eyJzdWIiOiJldmlsIn0.AAAA";

        const before = rustSaw();
        const anon = await get(appServe, undefined, { "x-cw-actor-assertion": forged });
        expect(anon.statusCode).toBe(401);
        expect(rustSaw()).toBe(before);

        const res = await get(appServe, s.cookie, {
          "X-CW-Actor-Assertion": forged,
          origin: ORIGIN,
          authorization: "Bearer should-not-be-forwarded",
          "x-csrf-token": "csrf-should-not-be-forwarded",
        });
        expect(res.statusCode).toBe(200);
        const seen = standIn.requests[standIn.requests.length - 1];
        expect(seen?.assertion).not.toBeNull();
        expect(seen?.assertion).not.toBe(forged);
        expect(seen?.headerNames.filter((n) => n === "x-cw-actor-assertion")).toHaveLength(1);
        expect(seen && accepted(seen)).toBe(true);
        for (const credential of [
          "cookie",
          "authorization",
          "x-csrf-token",
          "origin",
          "x-forwarded-for",
        ])
          expect(seen?.headerNames).not.toContain(credential);
      });

      it("every assertion is fresh, short-lived and bound to the route (12 requests: 12 distinct jti, none replayed, none refused)", async () => {
        const hana = await newAccount("hana");
        await joinOrg(hana, ORG_A, ["rb_clinician"]);
        const s = await sessionFor(hana, ORG_A);
        const from = rustSaw();
        const servedBefore = serveBridge.bridge.stats().served;

        for (let i = 0; i < 12; i += 1)
          expect((await get(appServe, s.cookie)).statusCode).toBe(200);

        const batch = standIn.requests.slice(from);
        expect(batch).toHaveLength(12);
        // Rust took all twelve (not Bun's fallback answering for it)
        expect(serveBridge.bridge.stats().served - servedBefore).toBe(12);
        const jtis = new Set<string>();
        for (const r of batch) {
          expect(accepted(r)).toBe(true);
          if (!r.verdict.ok) continue;
          jtis.add(r.verdict.claims.jti);
          expect(r.verdict.claims.exp - r.verdict.claims.iat).toBeLessThanOrEqual(30);
          expect(r.verdict.claims).toMatchObject({ mth: "GET", pth: PATH, sid: s.sessionId });
        }
        expect(jtis.size).toBe(12);
      });

      it("the production client under Bun (fetch over the Unix socket) is understood by Rust: a signed assertion gets the member's permissions", async () => {
        const pete = await newAccount("pete");
        await joinOrg(pete, ORG_A, ["rb_clinician"]);
        const before = rustSaw();

        const result = await bunProbe({ PROBE_USER: pete.userId, PROBE_ORG: ORG_A });

        expect(result).toMatchObject({ ok: true, status: 200 });
        expect(sorted((result.body as { permissions: string[] }).permissions)).toEqual([
          P_A1,
          P_A2,
        ]);
        expect(String(result.contentType)).toMatch(/^application\/json/);
        expect(standIn.requests.slice(before)).toHaveLength(1);
        expect(accepted(standIn.requests[before] as RecordedRequest)).toBe(true);
      });

      it("the production client under Bun reports a missing socket as connect, never as an answer", async () => {
        const result = await bunProbe({
          PROBE_USER: "33333333-3333-4333-8333-333333333333",
          PROBE_ORG: ORG_A,
          RUST_SOCKET: join(dir, "nobody-listens.sock"),
        });
        expect(result).toEqual({ ok: false, reason: "connect" });
      });

      it.skipIf(!!REAL_BIN).each([
        ["hang", { ok: false, reason: "timeout" }],
        ["reset", { ok: false, reason: "connect" }],
        ["garbage", { ok: false, reason: "bad_json" }],
        ["huge-body", { ok: false, reason: "bad_json" }],
      ] as const)(
        `the production client under Bun, Rust %s: the client reports it as a value, never an answer (${NEEDS_STAND_IN})`,
        async (behaviour, expected) => {
          standIn.behaviour = behaviour;
          try {
            const result = await bunProbe({
              PROBE_USER: "33333333-3333-4333-8333-333333333333",
              PROBE_ORG: ORG_A,
              // a hang needs the short limit; the rest answer at once
              ...(behaviour === "hang" ? { RUST_TIMEOUT_MS: "300" } : {}),
            });
            expect(result).toEqual(expected);
          } finally {
            standIn.behaviour = "normal";
          }
        },
      );

      it("a revoked grant is not served by the bridge once Bun's cache is invalidated (Rust has no cache), and the bridge adds no audit row", async () => {
        const ivan = await newAccount("ivan");
        const membership = await joinOrg(ivan, ORG_A, ["rb_clinician", "rb_extra"]);
        const s = await sessionFor(ivan, ORG_A);
        const auditCount = async () =>
          Number((await admin.query("SELECT count(*)::int AS n FROM audit_event")).rows[0].n);

        const a0 = await auditCount();
        const off = shape(await get(appOff, s.cookie));
        const a1 = await auditCount();
        const on = shape(await get(appServe, s.cookie));
        const a2 = await auditCount();
        expect(on).toEqual(off);
        // this route writes no audit row, so the bridge must add none: both deltas are zero
        expect([a1 - a0, a2 - a1]).toEqual([0, 0]);

        await admin.query("DELETE FROM membership_role WHERE membership_id=$1 AND role_id=$2", [
          membership,
          roleIds[`${ORG_A}:rb_extra`],
        ]);
        rbac.invalidateActor(ORG_A, ivan.userId);
        const after = shape(await get(appServe, s.cookie));
        expect(after.permissions).toEqual([P_A1, P_A2]);
        expect(after).toEqual(shape(await get(appOff, s.cookie)));
      });
    });

    // ── 1c. Rust's side of the wire, asked directly with Bun's own signer ────────────────────────────────────

    describe("Rust refuses what it must (direct requests on the socket, signed by Bun's own signer)", () => {
      const signerWith = (env: Record<string, string>, nowSecs?: () => number) => {
        const config = parseRustBridgeConfig({
          RUST_ROUTES: "me-permissions",
          RUST_SOCKET: socket,
          ...env,
        });
        return createAssertionSigner(
          config.signingKey as NonNullable<typeof config.signingKey>,
          nowSecs ? { nowSecs } : {},
        );
      };
      const bunSigner = (nowSecs?: () => number) =>
        signerWith({ CW_ACTOR_SIGNING_KEY_FILE: keyFile }, nowSecs);
      const subjectFor = (
        userId: string,
        over: Partial<{ path: string; sessionClass: string }> = {},
      ) => ({
        userId,
        organizationId: ORG_A,
        sessionId: "direct-session",
        sessionClass: "staff",
        requestId: "direct-request",
        method: "GET",
        path: PATH,
        ...over,
      });
      /** GET on the socket with the given assertion header values (none, one, or a duplicated pair); resolves with the status. */
      const direct = (assertions: string[]) =>
        new Promise<number>((resolve, reject) => {
          const req = httpRequest(
            {
              socketPath: socket,
              path: PATH,
              method: "GET",
              headers: assertions.length ? { "x-cw-actor-assertion": assertions } : {},
            },
            (res) => {
              res.resume();
              res.on("end", () => resolve(res.statusCode ?? 0));
            },
          );
          req.on("error", reject);
          req.end();
        });
      let member: Account;
      beforeAll(async () => {
        member = await newAccount("direct");
        await joinOrg(member, ORG_A, ["rb_clinician"]);
      });

      it("takes a valid assertion once, and refuses its replay (single-use jti)", async () => {
        const token = bunSigner().sign(subjectFor(member.userId));
        expect(await direct([token])).toBe(200);
        expect(await direct([token])).toBe(401);
      });

      it("accepts the parity-sweep class on this route", async () => {
        const token = bunSigner().sign(subjectFor(member.userId, { sessionClass: "parity-sweep" }));
        expect(await direct([token])).toBe(200);
      });

      it.each([
        ["no assertion", () => []],
        [
          "a payload altered after signing (another org)",
          () => {
            const [h, p, sig] = bunSigner().sign(subjectFor(member.userId)).split(".") as [
              string,
              string,
              string,
            ];
            const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
            const forged = Buffer.from(JSON.stringify({ ...claims, org: ORG_B })).toString(
              "base64url",
            );
            return [`${h}.${forged}.${sig}`];
          },
        ],
        [
          "a signature from another key under the same kid",
          () => [
            signerWith({ CW_ACTOR_SIGNING_KEY: generateActorKey().signingKeyEnv }).sign(
              subjectFor(member.userId),
            ),
          ],
        ],
        [
          "an assertion bound to another path",
          () => [bunSigner().sign(subjectFor(member.userId, { path: "/api/v1/me/other" }))],
        ],
        [
          "an expired assertion",
          () => [
            bunSigner(() => Math.floor(Date.now() / 1000) - 120).sign(subjectFor(member.userId)),
          ],
        ],
        [
          "the header sent twice",
          () => {
            const a = bunSigner().sign(subjectFor(member.userId));
            const b = bunSigner().sign(subjectFor(member.userId));
            return [a, b];
          },
        ],
      ])("refuses %s with 401", async (_what, make) => {
        expect(await direct(make())).toBe(401);
      });
    });

    // ── 2. a failing Rust never reaches a client and never skips a control ───────────────────────────────────

    describe.skipIf(!!REAL_BIN)(`a failing Rust end fails closed (${NEEDS_STAND_IN})`, () => {
      const CASES: ReadonlyArray<readonly [StandInBehaviour | "down", string]> = [
        ["error500", "status"],
        ["reject", "status"],
        ["hang", "timeout"],
        ["reset", "connect"],
        ["garbage", "bad_json"],
        ["wrong-content-type", "content_type"],
        ["extra-field", "schema"],
        ["duplicate-keys", "schema"],
        ["huge-body", "bad_json"],
        ["down", "connect"],
      ];

      it.each(CASES)(
        "Rust %s: the client gets Bun's answer, nothing of Rust's, and the fallback is counted as %s",
        async (behaviour, reason) => {
          const jane = await newAccount(`jane-${behaviour}`);
          await joinOrg(jane, ORG_A, ["rb_clinician"]);
          const s = await sessionFor(jane, ORG_A);
          const { bridge, lines } = newBridge("serve", {
            ...(behaviour === "down" ? { RUST_SOCKET: join(dir, "nobody-listens.sock") } : {}),
            // a hang needs the short limit; every other failure answers at once
            ...(behaviour === "hang" ? { RUST_TIMEOUT_MS: "300" } : {}),
          });
          const app = makeApp(bridge);
          standIn.behaviour = behaviour === "down" ? "normal" : behaviour;
          try {
            const res = await get(app, s.cookie);

            expect(res.statusCode).toBe(200);
            expect(shape(res)).toEqual(shape(await get(appOff, s.cookie)));
            expect(res.body).not.toContain(RUST_SECRET_MARKER);
            expect(JSON.stringify(res.headers)).not.toContain(RUST_SECRET_MARKER);
            expect(bridge.stats().served).toBe(0);
            expect(bridge.stats().fallback).toEqual({ [reason]: 1 });
            // fail closed: the control in front of the bridge still holds while Rust is broken
            expect((await get(app)).statusCode).toBe(401);
          } finally {
            standIn.behaviour = "normal";
            allLogLines.push(...lines);
          }
        },
        20_000,
      );

      it("five consecutive failures open the circuit: while it is open Rust receives nothing and Bun answers", async () => {
        const kim = await newAccount("kim");
        await joinOrg(kim, ORG_A, ["rb_clinician"]);
        const s = await sessionFor(kim, ORG_A);
        const { bridge, lines } = newBridge("serve");
        const app = makeApp(bridge);
        standIn.behaviour = "reject";
        try {
          const before = rustSaw();
          for (let i = 0; i < 5; i += 1) expect((await get(app, s.cookie)).statusCode).toBe(200);
          expect(rustSaw()).toBe(before + 5);
          standIn.behaviour = "normal";

          const res = await get(app, s.cookie);

          expect(shape(res).permissions).toEqual([P_A1, P_A2]);
          expect(rustSaw()).toBe(before + 5);
          expect(bridge.stats().fallback.circuit_open).toBe(1);
        } finally {
          standIn.behaviour = "normal";
          allLogLines.push(...lines);
        }
      });

      it("a Rust failure followed by a Bun failure ends in the standard error envelope, the same as with the bridge off", async () => {
        const lena = await newAccount("lena");
        await joinOrg(lena, ORG_A, ["rb_clinician"]);
        const s = await sessionFor(lena, ORG_A);
        const { bridge, lines } = newBridge("serve");
        const appBunDown = makeApp(undefined, true);
        const appBothDown = makeApp(bridge, true);
        standIn.behaviour = "error500";
        try {
          const off = await get(appBunDown, s.cookie);
          const on = await get(appBothDown, s.cookie);

          expect(off.statusCode).toBe(500);
          expect(on.statusCode).toBe(500);
          expect(shape(on)).toEqual(shape(off));
          // the standard envelope: `{ error: { code } }`, and the code is the handler's, not Rust's or the driver's
          expect(shape(on).code).toBe("INTERNAL_ERROR");
          for (const body of [off.body, on.body]) {
            expect(body).not.toContain("SECRET-SQL-DETAIL");
            expect(body).not.toContain(RUST_SECRET_MARKER);
          }
        } finally {
          standIn.behaviour = "normal";
          allLogLines.push(...lines);
        }
      });

      it("RESIDUAL, pinned: in serve mode a schema-valid 200 from Rust is served as it is (Bun does not cross-check it)", async () => {
        const mo = await newAccount("mo");
        await joinOrg(mo, ORG_A, ["rb_clinician"]);
        const s = await sessionFor(mo, ORG_A);
        const { bridge, lines } = newBridge("serve");
        const app = makeApp(bridge);
        standIn.behaviour = "diverge";
        try {
          const res = await get(app, s.cookie);
          // This is why shadow soak and the daily sweep exist: serve trusts a valid body. If a cross-check is ever added, this flips.
          expect(shape(res).permissions).toContain(DIVERGENT_KEY);
        } finally {
          standIn.behaviour = "normal";
          allLogLines.push(...lines);
        }
      });
    });

    // ── 3. shadow mode ────────────────────────────────────────────────────────────────────────────────────────

    describe("shadow mode", () => {
      it("answers from Bun, counts a match, and explains a stale cache without calling it unexplained", async () => {
        const nia = await newAccount("nia");
        const membership = await joinOrg(nia, ORG_A, ["rb_clinician", "rb_extra"]);
        const s = await sessionFor(nia, ORG_A);
        const { bridge, lines } = newBridge("shadow");
        const app = makeApp(bridge);

        const first = shape(await get(app, s.cookie));
        expect(first.permissions).toEqual([P_A1, P_A2, P_A3]);
        await untilStat(() => bridge.stats().match, 1, "shadow match");

        // a grant leaves in the database, and Bun's cache is NOT invalidated: Bun still answers the old set, Rust the new one
        await admin.query("DELETE FROM membership_role WHERE membership_id=$1 AND role_id=$2", [
          membership,
          roleIds[`${ORG_A}:rb_extra`],
        ]);
        const second = shape(await get(app, s.cookie));
        expect(second.permissions).toEqual([P_A1, P_A2, P_A3]); // Bun's cached answer, as before the bridge
        await untilStat(() => bridge.stats().staleCache, 1, "stale-cache explanation");
        expect(bridge.stats().unexplained).toBe(0);
        allLogLines.push(...lines);
      });

      it.skipIf(!!REAL_BIN)(
        `a planted divergence is reported unexplained with ids and counts only, and the client still gets Bun's answer (${NEEDS_STAND_IN})`,
        async () => {
          const omar = await newAccount("omar");
          await joinOrg(omar, ORG_A, ["rb_clinician"]);
          const s = await sessionFor(omar, ORG_A);
          const { bridge, lines } = newBridge("shadow");
          const app = makeApp(bridge);
          standIn.behaviour = "diverge";
          try {
            const res = await get(app, s.cookie);
            expect(shape(res).permissions).toEqual([P_A1, P_A2]);
            await untilStat(() => bridge.stats().unexplained, 1, "unexplained difference");
          } finally {
            standIn.behaviour = "normal";
          }
          const line = lines.find((l) => l.obj.outcome === "unexplained");
          expect(line?.obj).toMatchObject({
            user_id: omar.userId,
            org_id: ORG_A,
            only_rust: 1,
            only_bun: 0,
          });
          expect(JSON.stringify(line)).not.toContain(DIVERGENT_KEY);
          allLogLines.push(...lines);
        },
      );
    });

    // ── 4. the daily parity sweep ─────────────────────────────────────────────────────────────────────────────

    describe("parity sweep", () => {
      it("compares every active membership of every active org under the real platform login, and audits the bypass", async () => {
        // its own members, so the case holds when run alone: three accounts, four (user, org) pairs
        const s1 = await newAccount("sweep-one");
        await joinOrg(s1, ORG_A, ["rb_clinician"]);
        const s2 = await newAccount("sweep-two");
        await joinOrg(s2, ORG_B, ["rb_biller"]);
        const s3 = await newAccount("sweep-three");
        await joinOrg(s3, ORG_A, ["rb_extra"]);
        await joinOrg(s3, ORG_B, ["rb_biller"]);

        const { summary, planned, requests, lines } = await runSweep();

        expect(planned).toBeGreaterThanOrEqual(4);
        expect(summary.listFailed).toBe(false);
        expect(summary.errors + summary.orgErrors).toBe(0);
        expect(summary.listed).toBe(planned);
        expect(summary.compared).toBe(summary.listed);
        expect(summary.counted).toBe(summary.listed);
        expect(summary.unexplained).toBe(0);
        expect(summary.match + summary.explainedRace).toBe(summary.compared);
        expect(requests).toHaveLength(summary.compared);
        for (const r of requests) {
          expect(r.verdict.ok && r.verdict.claims.cls).toBe("parity-sweep");
          expect(accepted(r)).toBe(true);
        }
        const audit = await admin.query(
          "SELECT context FROM audit_event WHERE event_type = 'platform.bypass_invoked' ORDER BY created_at DESC LIMIT 1",
        );
        expect(audit.rows).toHaveLength(1);
        expect(JSON.stringify(audit.rows[0].context)).toContain(RUST_PARITY_SWEEP_JOB_ID);
        allLogLines.push(...lines);
      }, 120_000);
    });

    // ── 4b. superadmin parity (the two divergences #1243 pinned; chartwarden-rust PR #17 fixed them) ───────

    describe("superadmin parity", () => {
      /** The serve-mode answer, asserted to be RUST's: in serve mode a Rust failure falls back to Bun's own answer, which would equal Bun's by construction. */
      const answeredByRust = async (cookie: string) => {
        const before = rustSaw();
        const servedBefore = serveBridge.bridge.stats().served;
        const answer = shape(await get(appServe, cookie));
        expect(rustSaw()).toBe(before + 1);
        expect(serveBridge.bridge.stats().served).toBe(servedBefore + 1);
        const seen = standIn.requests[before];
        expect(seen && accepted(seen)).toBe(true);
        return answer;
      };

      it(`a platform-owned \`superadmin\` is answered the same set (the code catalog) by Rust as by Bun, and the sweep finds no difference${REAL_BIN ? "" : " (stand-in mode: Bun catalog on both sides, checks the Bun half only)"}`, async () => {
        // The CLI path (scripts/db/lib/platform-role.ts) creates this role and stores no `role_permission` row for it. Bun's
        // store answers it from the code catalog (`answersFromCatalog`); chartwarden-rust now does too (superadmin_catalog.json).
        // In stand-in mode the catalog is Bun's own, so this case then shows the bridge serves what Rust answers; whether Rust's
        // snapshot equals Bun's catalog is shown only by a real cw-server (CW_RUST_SERVER_BIN), a recorded prerequisite.
        await admin.query(
          `INSERT INTO role (organization_id, key, name, category, scope_level, enabled)
           VALUES (NULL, 'superadmin', 'Superadmin', 'platform_staff'::role_category, 'organization', true)
           ON CONFLICT (key) WHERE organization_id IS NULL DO NOTHING`,
        );
        const superRole = (
          await admin.query(
            "SELECT id FROM role WHERE organization_id IS NULL AND key='superadmin'",
          )
        ).rows[0].id as string;
        const root = await newAccount("root");
        const membershipId = await joinOrg(root, ORG_A, []);
        await admin.query(
          "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
          [ORG_A, membershipId, superRole],
        );
        const s = await sessionFor(root, ORG_A);

        try {
          const bun = shape(await get(appOff, s.cookie));
          const bridged = await answeredByRust(s.cookie);

          expect(bun.status).toBe(200);
          expect(bun.permissions?.length ?? 0).toBeGreaterThan(100); // the code catalog, not a handful of stored rows
          expect(bridged.status).toBe(200);
          expect(bridged.permissions).toEqual(bun.permissions);

          // the daily sweep, which reported this member as the one `unexplained` pair before the fix, now finds none
          const { summary, lines, requests } = await runSweep();
          expect(summary.listFailed).toBe(false);
          expect(summary.errors + summary.orgErrors).toBe(0);
          expect(summary.compared).toBe(summary.listed);
          expect(summary.unexplained).toBe(0);
          expect(summary.match + summary.explainedRace).toBe(summary.compared);
          expect(lines.filter((l) => l.obj.outcome === "unexplained")).toEqual([]);
          const rootPair = requests.filter(
            (r) => r.verdict.ok && r.verdict.claims.sub === root.userId,
          );
          expect(rootPair).toHaveLength(1);
          expect(rootPair[0] && accepted(rootPair[0])).toBe(true);
          allLogLines.push(...lines);
        } finally {
          // leave nothing behind for the cases after this one
          await admin.query("DELETE FROM membership_role WHERE role_id=$1", [superRole]);
          await admin.query("DELETE FROM role WHERE id=$1", [superRole]);
        }
      }, 120_000);

      it(`a tenant-owned role keyed \`superadmin\` (a row older than migration 1501) confers nothing on Rust, as on Bun${REAL_BIN ? "" : " (stand-in mode: the stand-in carries the fixed rule, checks the Bun half only)"}`, async () => {
        // Migration 1501's CHECK guards new rows only, so drop it in this throwaway database to seed the legacy row. Bun's reader
        // ignores such a row (RESERVED_PLATFORM_ROLE_KEYS holds `superadmin`). chartwarden-rust's reserved data
        // (reserved_platform_roles.json, generated from upstream 9e0899a) lacks that key, so Rust used to answer the row's stored
        // keys, the over-granting direction; since its superadmin-parity change it reserves `superadmin` in code.
        await admin.query(
          'ALTER TABLE "role" DROP CONSTRAINT IF EXISTS "role_platform_authority_platform_owned"',
        );
        await newRole(ORG_A, "superadmin", [P_A3]);
        const legacy = await newAccount("legacy");
        await joinOrg(legacy, ORG_A, ["superadmin"]);
        const s = await sessionFor(legacy, ORG_A);
        try {
          const bun = shape(await get(appOff, s.cookie));
          const bridged = await answeredByRust(s.cookie);

          expect(bun).toEqual({ status: 200, permissions: [], code: undefined });
          expect(bridged).toEqual(bun); // and not the stored key (P_A3) the row carries
        } finally {
          await admin.query("DELETE FROM membership_role WHERE role_id=$1", [
            roleIds[`${ORG_A}:superadmin`],
          ]);
          await admin.query("DELETE FROM role WHERE id=$1", [roleIds[`${ORG_A}:superadmin`]]);
        }
      }, 120_000);
    });

    // ── the breach check itself ───────────────────────────────────────────────────────────────────────────────

    it("a sign-up is refused, and writes no user, when the breach-check request throws", async () => {
      const email = `breach-${randomUUID().slice(0, 8)}@rust-bridge.test`;
      const password = `Wx9$${randomUUID()}Qz!`;
      breachCheckDown = true;
      try {
        await expect(
          auth.api.signUpEmail({ body: { email, password, name: "breach" } }),
        ).rejects.toThrow("Failed to check password");
      } finally {
        breachCheckDown = false;
      }
      expect((await admin.query(`SELECT 1 FROM "user" WHERE email=$1`, [email])).rows).toEqual([]);
    });

    // ── 5. no content in logs; the real composition root fails closed ────────────────────────────────────────

    describe("logs and boot", () => {
      it("no permission key, assertion, cookie, e-mail address, password or key material is in any bridge log line", async () => {
        allLogLines.push(...serveBridge.lines);
        const text = JSON.stringify(allLogLines);
        expect(allLogLines.length).toBeGreaterThan(0);
        for (const needle of [...ALL_KEYS, DIVERGENT_KEY, RUST_SECRET_MARKER, ...secretsSeen]) {
          expect(text, `log lines contain ${needle.slice(0, 12)}…`).not.toContain(needle);
        }
        for (const r of standIn.requests) if (r.assertion) expect(text).not.toContain(r.assertion);
        for (const line of allLogLines) {
          for (const v of Object.values(line.obj)) {
            expect(["string", "number", "boolean"]).toContain(typeof v);
          }
        }
        if (REAL_BIN) {
          // AT-M02-08: the real server logs ids and counts only, too
          const rustLog = realServerLog.join("");
          expect(rustLog.length).toBeGreaterThan(0);
          for (const needle of [...ALL_KEYS, ...secretsSeen]) expect(rustLog).not.toContain(needle);
          for (const r of standIn.requests)
            if (r.assertion) expect(rustLog).not.toContain(r.assertion);
        }
      });

      it.each([
        [{ RUST_ROUTES: "me-permissions-typo" }, "unknown route"],
        [{ RUST_ROUTES: "me-permissions" }, "CW_ACTOR_SIGNING_KEY is required"],
        [
          { RUST_ROUTES: "me-permissions", CW_ACTOR_SIGNING_KEY_FILE: "/nonexistent/key" },
          "cannot be read",
        ],
      ])(
        "the real composition root refuses to boot on %j (%s)",
        (env, problem) => {
          const run = spawnSync("bun", ["src/index.ts"], {
            cwd: join(REPO_ROOT, "apps/backend"),
            env: {
              PATH: process.env.PATH ?? "",
              HOME: process.env.HOME ?? "",
              NODE_ENV: "development",
              PORT: "0",
              ...env,
            },
            encoding: "utf8",
            timeout: 90_000,
          });
          expect(run.status).not.toBe(0);
          expect(`${run.stderr}${run.stdout}`).toContain(problem);
        },
        120_000,
      );
    });
  },
);
