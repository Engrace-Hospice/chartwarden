import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditPlatformEvent } from "@chartwarden/audit";
import {
  createCredentialThrottle,
  createDbActorEnrichmentReader,
  createDbSessionContextStore,
  createIdentityAuth,
  createInMemoryFailedLoginStore,
  createSessionContextResolver,
  getIdentitySession,
  registerIdentityAuth,
  requirePermission,
  resetAuthorizationContract,
  resetRbacEngine,
  resolveMfaEnforcement,
} from "@chartwarden/auth";
import { createDbClient } from "@chartwarden/db";
import { ChartWardenError } from "@chartwarden/types";
import type { FastifyInstance } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer, createSessionAuthenticate } from "../src/bootstrap/index";
import { createAuthAuditSink } from "../src/modules/02-identity/audit/auth-event-audit";
import {
  createDbActiveMembershipLister,
  createMfaEnrolmentGate,
  createMfaRefusalAuditor,
} from "../src/modules/02-identity/mfa-enrolment-gate";
import { recordMfaRelaxation } from "../src/modules/02-identity/mfa-relaxation";
import {
  createDbMfaEnrollmentReader,
  createDbSessionProofReader,
} from "../src/modules/02-identity/step-up-adapters-db";
import { membershipRoleKeysForOrg } from "../src/modules/03-authorization/membership-role-keys-for-org";
import { LIVE_DROP_ROLES, appRoleConnectionString } from "./_live-app-role";
/**
 * M2 authentication hardening, end to end over HTTP, LIVE Postgres, as the RLS-enforced `chartwarden_app` role
 * (GAP-002 / GAP-004 auth audit trail; GAP-003 / GAP-005 MFA matrix).
 *
 * The production composition, not a shim: REAL Better Auth behind the REAL Fastify bridge; the REAL audit sink
 * (`auditPlatformEvent` through the SECURITY DEFINER writer for pre-org events, `audit()` under `withOrgContext`
 * for org-bound ones); the REAL authenticate hook / DB session resolver; the REAL MFA gate over the REAL
 * `two_factor` / `passkey` readers and M3's `membershipRoleKeysForOrg`.
 *
 * What it proves (assertions on `audit_event` rows and HTTP answers):
 *   - a wrong then right password writes `m2.auth.login_failed` (emailHash, no address) then `m2.auth.login_succeeded`;
 *   - the 6th failure inside the window is refused 429 and writes `m2.auth.account_locked`;
 *   - sign-out from an org-bound session writes an ORG-scoped `m2.auth.logout` row attributed to the user;
 *   - no audit payload contains the password or the email address;
 *   - a password-only clinician's org-bound session is refused 403 MFA_ENROLMENT_REQUIRED on a clinical route while
 *     /api/auth/* stays reachable; a verified TOTP row lifts the hold; an org_admin with a TOTP but no passkey is
 *     still held until a passkey exists; a platform-owned superadmin is held to a passkey too, and a tenant
 *     `administrator` to a second factor (the CW-AC-55 remainder, pinned);
 *   - enforcement is the code DEFAULT (no variable set), and every refusal writes ONE sampled, org-scoped
 *     `m2.auth.mfa_enrolment_refused` row (ids and enums; no address) through the real sink, while an admitted
 *     request writes none (CW-AC-45);
 *   - `two-factor/disable` is refused 403 for a clinician whose only factor is the TOTP.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://... bun run test:m2:auth-hardening:live
 */
import { liveNoteClosureGate } from "./_live-note-closure-gate";
import { liveOrganizationStage } from "./_live-organization-stage";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG = "33333333-3333-4333-8333-333333331001";
const ORIGIN = "http://localhost:3000";

describe.skipIf(!DB_URL)("M2 auth audit trail + MFA matrix, LIVE Postgres", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  let auth: ReturnType<typeof createIdentityAuth>;
  let app: FastifyInstance;

  const auditRows = async (eventType: string) =>
    (
      await admin.query(
        "SELECT organization_id, actor_user_id, outcome, severity, context FROM audit_event WHERE event_type=$1 ORDER BY created_at",
        [eventType],
      )
    ).rows as {
      organization_id: string | null;
      actor_user_id: string | null;
      outcome: string;
      severity: string;
      context: Record<string, unknown>;
    }[];

  async function seedStaff(label: string, roleKey: string) {
    const email = `${label}-${randomUUID().slice(0, 8)}@m2-hardening.test`;
    const password = `Wx9$${randomUUID()}Qz!`;
    await auth.api.signUpEmail({ body: { email, password, name: label } });
    const userId = (await admin.query(`SELECT id FROM "user" WHERE email=$1`, [email])).rows[0]
      .id as string;
    const membershipId = (
      await admin.query(
        "INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id",
        [userId, ORG],
      )
    ).rows[0].id as string;
    const roleId = (
      await admin.query(
        "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,$2,$2,'clinical_staff',true) RETURNING id",
        [ORG, roleKey],
      )
    ).rows[0].id as string;
    await admin.query(
      "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,'mfa.probe')",
      [ORG, roleId],
    );
    await admin.query(
      "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
      [ORG, membershipId, roleId],
    );
    return { email, password, userId };
  }

  const refusalAuditErrors: unknown[] = [];

  /**
   * The `m2.auth.mfa_enrolment_refused` rows for one user. The hook records them off the request path (it never waits
   * for the audit write), so poll briefly for the row to land instead of racing it.
   */
  async function refusalRows(userId: string, expected = 1) {
    let rows: {
      organization_id: string | null;
      severity: string;
      outcome: string;
      context: Record<string, unknown>;
    }[] = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
      rows = (
        await admin.query(
          "SELECT organization_id, severity, outcome, context FROM audit_event WHERE event_type='m2.auth.mfa_enrolment_refused' AND actor_user_id=$1 ORDER BY created_at",
          [userId],
        )
      ).rows;
      if (rows.length >= expected) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return rows;
  }

  /** The rows after the expected ones landed AND a late extra one had a short window to show up (a negative check). */
  async function settledRefusalRows(userId: string, expected: number) {
    await refusalRows(userId, expected);
    await new Promise((resolve) => setTimeout(resolve, 400));
    return refusalRows(userId, 0);
  }

  const signIn = (email: string, password: string) =>
    app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });

  /** Sign in and bind the session to ORG (the effect of select-organization); returns the cookie header. */
  async function boundSession(email: string, password: string, userId: string) {
    const res = await signIn(email, password);
    expect(res.statusCode).toBe(200);
    const sessionId = (
      await admin.query(
        "SELECT id FROM session WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",
        [userId],
      )
    ).rows[0].id as string;
    await admin.query("UPDATE session SET active_organization_id=$1 WHERE id=$2", [ORG, sessionId]);
    const cookie = res.cookies
      .filter((c) => c.name !== "chartwarden_csrf")
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    return { cookie, sessionId };
  }

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET ??= "test-secret-at-least-32-characters-long-xx";
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES) {
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
    }
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
    }
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,'m2h','m2h','m2h','active')",
      [ORG],
    );
    await admin.query(
      "INSERT INTO permission (key,resource,action,category) VALUES ('mfa.probe','x','y','clinical') ON CONFLICT (key) DO NOTHING",
    );
    handle = createDbClient({
      connectionString: await appRoleConnectionString(admin, DB_URL as string),
    });
    auth = createIdentityAuth(handle.db as never);

    resetAuthorizationContract();
    resetRbacEngine();
    const { registerDbEffectivePermissionResolver } = await import("@chartwarden/auth");
    registerDbEffectivePermissionResolver(handle.db as never);

    const resolver = createSessionContextResolver(
      createDbSessionContextStore(
        handle.db as never,
        createDbActorEnrichmentReader(handle.db as never),
      ),
    );
    // Enforcement by the code DEFAULT (CW-AC-45): no variable is set in this lane, in any NODE_ENV.
    const gate = createMfaEnrolmentGate({
      enforced: resolveMfaEnforcement({}),
      factors: createDbMfaEnrollmentReader(handle.db as never),
      sessionProvedFactor: createDbSessionProofReader(handle.db as never),
      roleKeysForMembership: async ({ organizationId, membershipId }) =>
        (await membershipRoleKeysForOrg(handle.db as never, organizationId, [membershipId])).get(
          membershipId,
        ) ?? [],
      activeMembershipsOf: createDbActiveMembershipLister(handle.db as never),
    });
    app = buildServer({
      db: handle.db as never,
      security: { rateLimitEnabled: false },
      authenticate: createSessionAuthenticate({
        organizationStage: liveOrganizationStage,
        noteClosureGate: liveNoteClosureGate,
        getSnapshot: (request) => getIdentitySession(auth, request.raw.headers),
        getResolver: () => resolver,
        mfaEnrolment: {
          check: ({ userId, sessionId, roleKeys }) =>
            gate.forRoles({ userId, sessionId, roleKeys }),
          // The production wiring: the REAL audit sink behind the REAL sampler (apps/backend/src/index.ts).
          onRefused: createMfaRefusalAuditor({
            sink: createAuthAuditSink({ db: handle.db as never }),
            onError: (err) => refusalAuditErrors.push(err),
          }),
        },
      }),
    });
    registerIdentityAuth(app, auth, {
      credentialThrottle: createCredentialThrottle(createInMemoryFailedLoginStore()),
      auditSink: createAuthAuditSink({ db: handle.db as never }),
      onAuditError: (err) => {
        throw err; // a lost audit write must fail this suite loudly
      },
      guard: async ({ relativePath, actor }) => {
        if (relativePath !== "/two-factor/disable" || !actor) return;
        if (!(await gate.forUserWithoutTotp(actor.userId)).satisfied)
          throw new ChartWardenError("MFA_REQUIRED_FOR_ROLE", "second factor required", 403);
      },
    });
    app.get(
      "/__probe/clinical",
      {
        preHandler: [requirePermission("mfa.probe")],
        config: { auditRead: { none: "test probe" } },
      },
      async () => ({ ok: true }),
    );
    await app.ready();
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    resetAuthorizationContract();
    resetRbacEngine();
    await handle?.close();
    await admin?.end();
  });

  it("a wrong then a right password write login_failed then login_succeeded, with no secrets", async () => {
    const u = await seedStaff("audit", "rn_audit");
    const wrong = await signIn(u.email, "definitely-the-wrong-password");
    expect(wrong.statusCode).toBe(401);
    const ok = await signIn(u.email, u.password);
    expect(ok.statusCode).toBe(200);

    const failed = await auditRows("m2.auth.login_failed");
    const succeeded = await auditRows("m2.auth.login_succeeded");
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(failed[failed.length - 1]?.outcome).toBe("failure");
    expect(failed[failed.length - 1]?.context.emailHash).toMatch(/^[0-9a-f]{32}$/);
    const mine = succeeded.find((r) => r.context.userId === u.userId);
    expect(mine?.outcome).toBe("success");
    const everything = JSON.stringify(
      (await admin.query("SELECT context FROM audit_event WHERE event_type LIKE 'm2.auth.%'")).rows,
    );
    expect(everything).not.toContain(u.password);
    expect(everything).not.toContain(u.email);
  });

  it("an empty password is an ordinary 401 written as login_failed and counted by the throttle, for a known and an unknown account (it answered 500 and left no trail)", async () => {
    const u = await seedStaff("emptypw", "rn_emptypw");
    const before = (await auditRows("m2.auth.login_failed")).length;
    expect((await signIn(u.email, "")).statusCode).toBe(401);
    expect((await signIn(`nobody-${Date.now()}@example.test`, "")).statusCode).toBe(401);
    const after = await auditRows("m2.auth.login_failed");
    expect(after.length).toBeGreaterThanOrEqual(before + 2);
    expect(after[after.length - 1]?.outcome).toBe("failure");
    // Four more empty attempts make five failures for the account: the sixth is locked out, as with any wrong password.
    for (let i = 0; i < 4; i += 1) expect((await signIn(u.email, "")).statusCode).toBe(401);
    expect((await signIn(u.email, "")).statusCode).toBe(429);
  });

  it("the 6th failure inside the window is refused and writes account_locked", async () => {
    const u = await seedStaff("lock", "rn_lock");
    for (let i = 0; i < 5; i += 1) await signIn(u.email, "wrong-wrong-wrong-1");
    const sixth = await signIn(u.email, "wrong-wrong-wrong-1");
    expect(sixth.statusCode).toBe(429);
    const locked = await auditRows("m2.auth.account_locked");
    expect(locked.length).toBeGreaterThanOrEqual(1);
    expect(locked[0]?.severity).toBe("critical");
  });

  it("sign-out from an org-bound session writes an ORG-scoped logout attributed to the user", async () => {
    const u = await seedStaff("logout", "rn_logout");
    const { cookie } = await boundSession(u.email, u.password, u.userId);
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { origin: ORIGIN, cookie },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const rows = (
      await admin.query(
        "SELECT organization_id, actor_user_id FROM audit_event WHERE event_type='m2.auth.logout' AND actor_user_id=$1",
        [u.userId],
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].organization_id).toBe(ORG);
  });

  it("redacts account credentials, session bearer tokens, and MFA secrets from generic write-audit images", async () => {
    const u = await seedStaff("audit-redaction", "rn_audit_redaction");
    const account = await admin.query(
      `SELECT after->>'password_hash' = '<changed>' AS password_hash_redacted,
              after->>'access_token_encrypted' = '<changed>' AS access_token_redacted,
              after->>'refresh_token_encrypted' = '<changed>' AS refresh_token_redacted,
              after->>'id_token' = '<changed>' AS id_token_redacted,
              after->>'account_id' = '<changed>' AS account_id_redacted,
              after->>'scope' = '<changed>' AS scope_redacted
         FROM audit_event
        WHERE event_type='account.insert' AND after->>'user_id'=$1
        ORDER BY created_at DESC LIMIT 1`,
      [u.userId],
    );
    expect(account.rows).toHaveLength(1);
    expect(account.rows[0]).toMatchObject({
      password_hash_redacted: true,
      access_token_redacted: true,
      refresh_token_redacted: true,
      id_token_redacted: true,
      account_id_redacted: true,
      scope_redacted: true,
    });

    const session = await admin.query(
      `SELECT after->>'token' = '<changed>' AS token_redacted,
              after->>'ip_address' = '<changed>' AS ip_redacted,
              after->>'user_agent' = '<changed>' AS user_agent_redacted,
              after->>'scope' = '<changed>' AS scope_redacted
         FROM audit_event
        WHERE event_type='session.insert' AND after->>'user_id'=$1
        ORDER BY created_at DESC LIMIT 1`,
      [u.userId],
    );
    expect(session.rows).toHaveLength(1);
    expect(session.rows[0]).toMatchObject({
      token_redacted: true,
      ip_redacted: true,
      user_agent_redacted: true,
      scope_redacted: true,
    });

    await admin.query(
      `INSERT INTO two_factor (user_id, secret_encrypted, backup_codes_encrypted, verified)
       VALUES ($1, 'synthetic-totp-secret-canary', '[{"hash":"synthetic-recovery-canary"}]'::jsonb, true)`,
      [u.userId],
    );
    const factor = await admin.query(
      `SELECT after->>'secret_encrypted' = '<changed>' AS totp_secret_redacted,
              after->>'backup_codes_encrypted' = '<changed>' AS recovery_codes_redacted
         FROM audit_event
        WHERE event_type='two_factor.insert' AND after->>'user_id'=$1
        ORDER BY created_at DESC LIMIT 1`,
      [u.userId],
    );
    expect(factor.rows).toHaveLength(1);
    expect(factor.rows[0]).toMatchObject({
      totp_secret_redacted: true,
      recovery_codes_redacted: true,
    });
  });

  it("a password-only clinician is held at MFA enrolment; a verified TOTP lifts the hold", async () => {
    const u = await seedStaff("mfa", "rn_mfa");
    const { cookie, sessionId } = await boundSession(u.email, u.password, u.userId);
    const held = await app.inject({ method: "GET", url: "/__probe/clinical", headers: { cookie } });
    expect(held.statusCode).toBe(403);
    expect(held.json().error.code).toBe("MFA_ENROLMENT_REQUIRED");
    // The refusal is audited: one ORG-scoped row under the tenant's own RLS scope, ids and enums only, and a second
    // refusal of the same session inside the sampling window writes no second row.
    const refusals = await refusalRows(u.userId);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({
      organization_id: ORG,
      severity: "warn",
      outcome: "failure",
      context: {
        requirement: "second_factor",
        reason: "not_enrolled",
        method: "GET",
        routeTemplate: "/__probe/clinical",
        userId: u.userId,
      },
    });
    expect(JSON.stringify(refusals[0]?.context)).not.toContain(u.email);
    await app.inject({ method: "GET", url: "/__probe/clinical", headers: { cookie } });
    expect(await refusalRows(u.userId, 2)).toHaveLength(1);
    // Better Auth's own surface stays reachable so the user CAN enrol.
    const session = await app.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: { cookie },
    });
    expect(session.statusCode).toBe(200);

    await admin.query(
      "INSERT INTO two_factor (user_id, secret_encrypted, verified) VALUES ($1,'sealed',true)",
      [u.userId],
    );
    // Enrolment alone is not assurance: the password-only session has not PROVED the factor.
    const stillHeld = await app.inject({
      method: "GET",
      url: "/__probe/clinical",
      headers: { cookie },
    });
    expect(stillHeld.statusCode).toBe(403);
    await admin.query(
      "UPDATE session SET last_step_up_at=now(), last_step_up_factor='totp' WHERE id=$1",
      [sessionId],
    );
    const lifted = await app.inject({
      method: "GET",
      url: "/__probe/clinical",
      headers: { cookie },
    });
    expect(lifted.statusCode).toBe(200);
    // Allowed means no refusal: the two rows are the two refusals above (not enrolled, then enrolled but unproven).
    expect((await settledRefusalRows(u.userId, 2)).map((r) => r.context.reason)).toEqual([
      "not_enrolled",
      "not_verified",
    ]);
  });

  it("an org_admin with only a TOTP stays held until a passkey exists", async () => {
    const u = await seedStaff("adm", "org_admin");
    // `org_admin` is a reserved platform key: only an org-NULL template row confers it, so the tenant-owned
    // row seeded above confers nothing. Seed the template once and re-point the grant at it.
    await admin.query(
      `INSERT INTO role (organization_id,key,name,category,enabled,system_default,scope_level)
         SELECT NULL,'org_admin','Organization Administrator','admin_executive',true,true,'organization'
         WHERE NOT EXISTS (SELECT 1 FROM role WHERE key='org_admin' AND organization_id IS NULL)`,
    );
    const templateId = (
      await admin.query("SELECT id FROM role WHERE key='org_admin' AND organization_id IS NULL")
    ).rows[0].id as string;
    await admin.query(
      "UPDATE membership_role SET role_id=$1 WHERE membership_id=(SELECT id FROM membership WHERE user_id=$2)",
      [templateId, u.userId],
    );
    await admin.query(
      "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,'mfa.probe') ON CONFLICT DO NOTHING",
      [ORG, templateId],
    );
    await admin.query(
      "INSERT INTO two_factor (user_id, secret_encrypted, verified) VALUES ($1,'sealed',true)",
      [u.userId],
    );
    const { cookie, sessionId } = await boundSession(u.email, u.password, u.userId);
    const held = await app.inject({ method: "GET", url: "/__probe/clinical", headers: { cookie } });
    expect(held.statusCode).toBe(403);
    await admin.query(
      "INSERT INTO passkey (user_id, credential_id, public_key) VALUES ($1,$2,'pk')",
      [u.userId, randomUUID()],
    );
    // A passkey is enrolled but this session signed in on a password (and proved only a TOTP): still held.
    await admin.query(
      "UPDATE session SET last_step_up_at=now(), last_step_up_factor='totp' WHERE id=$1",
      [sessionId],
    );
    const unproven = await app.inject({
      method: "GET",
      url: "/__probe/clinical",
      headers: { cookie },
    });
    expect(unproven.statusCode).toBe(403);
    await admin.query("UPDATE session SET last_step_up_factor='webauthn' WHERE id=$1", [sessionId]);
    const lifted = await app.inject({
      method: "GET",
      url: "/__probe/clinical",
      headers: { cookie },
    });
    expect(lifted.statusCode).toBe(200);
    // Both refusals are audited with the PASSKEY requirement; the admitted request wrote nothing.
    const refusals = await settledRefusalRows(u.userId, 2);
    expect(refusals.map((r) => [r.context.requirement, r.context.reason])).toEqual([
      ["passkey", "not_enrolled"],
      ["passkey", "not_verified"],
    ]);
    expect(refusals.every((r) => r.organization_id === ORG)).toBe(true);
  });

  it("a tenant `administrator` needs a second factor, not specifically a passkey (the CW-AC-55 remainder)", async () => {
    // `administrator` is not in PASSKEY_REQUIRED_ROLE_KEYS: it is held to the second-factor matrix of every staff role.
    // This pins that, so widening the passkey set to it is a deliberate change that updates this test and the register.
    const u = await seedStaff("tadm", "administrator");
    const { cookie, sessionId } = await boundSession(u.email, u.password, u.userId);
    const held = await app.inject({ method: "GET", url: "/__probe/clinical", headers: { cookie } });
    expect(held.statusCode).toBe(403);
    expect(held.json().error.code).toBe("MFA_ENROLMENT_REQUIRED");
    expect((await refusalRows(u.userId))[0]?.context).toMatchObject({
      requirement: "second_factor",
      reason: "not_enrolled",
    });
    await admin.query(
      "INSERT INTO two_factor (user_id, secret_encrypted, verified) VALUES ($1,'sealed',true)",
      [u.userId],
    );
    await admin.query(
      "UPDATE session SET last_step_up_at=now(), last_step_up_factor='totp' WHERE id=$1",
      [sessionId],
    );
    const admitted = await app.inject({
      method: "GET",
      url: "/__probe/clinical",
      headers: { cookie },
    });
    expect(admitted.statusCode).toBe(200);
  });

  it("a platform-owned superadmin is held to a passkey, as the real chartwarden_app role reads it", async () => {
    // The platform org here has no tenant_account, which is what migration 1501's binding trigger requires.
    const u = await seedStaff("sup", "rn_sup");
    await admin.query(
      `INSERT INTO role (organization_id,key,name,category,enabled,system_default,scope_level)
         SELECT NULL,'superadmin','Superadmin','admin_executive',true,true,'organization'
         WHERE NOT EXISTS (SELECT 1 FROM role WHERE key='superadmin' AND organization_id IS NULL)`,
    );
    const roleId = (
      await admin.query("SELECT id FROM role WHERE key='superadmin' AND organization_id IS NULL")
    ).rows[0].id as string;
    await admin.query(
      "UPDATE membership_role SET role_id=$1 WHERE membership_id=(SELECT id FROM membership WHERE user_id=$2)",
      [roleId, u.userId],
    );
    await admin.query(
      "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,'mfa.probe') ON CONFLICT DO NOTHING",
      [ORG, roleId],
    );
    await admin.query(
      "INSERT INTO two_factor (user_id, secret_encrypted, verified) VALUES ($1,'sealed',true)",
      [u.userId],
    );
    const { cookie, sessionId } = await boundSession(u.email, u.password, u.userId);
    await admin.query(
      "UPDATE session SET last_step_up_at=now(), last_step_up_factor='totp' WHERE id=$1",
      [sessionId],
    );
    const totpOnly = await app.inject({
      method: "GET",
      url: "/__probe/clinical",
      headers: { cookie },
    });
    expect(totpOnly.statusCode).toBe(403);
    expect((await refusalRows(u.userId))[0]?.context).toMatchObject({
      requirement: "passkey",
      reason: "not_enrolled",
    });
    await admin.query(
      "INSERT INTO passkey (user_id, credential_id, public_key) VALUES ($1,$2,'pk')",
      [u.userId, randomUUID()],
    );
    await admin.query("UPDATE session SET last_step_up_factor='webauthn' WHERE id=$1", [sessionId]);
    const afterPasskey = await app.inject({
      method: "GET",
      url: "/__probe/clinical",
      headers: { cookie },
    });
    // superadmin's permissions derive from the catalog (superadmin-permissions.ts), which has no `mfa.probe`, so the probe
    // is a plain permission refusal - but it is no longer the MFA hold, and the passkey proof wrote no second refusal row.
    expect(afterPasskey.statusCode).toBe(403);
    expect(afterPasskey.json().error.code).toBe("FORBIDDEN");
    expect(await settledRefusalRows(u.userId, 1)).toHaveLength(1);
  });

  it("a relaxed boot writes its critical row through the REAL platform audit writer as chartwarden_app", async () => {
    const logged: string[] = [];
    await recordMfaRelaxation({
      enforced: resolveMfaEnforcement({ CHARTWARDEN_MFA_ENFORCEMENT: "false" }),
      env: {
        NODE_ENV: "production",
        CHARTWARDEN_MFA_RELAXATION_REASON: "CHG-0001 synthetic bounded window for the live proof",
      },
      audit: (event) => auditPlatformEvent(handle.db as never, event),
      log: {
        warn: (_context, message) => logged.push(`warn: ${message}`),
        error: (_context, message) => logged.push(`error: ${message}`),
      },
    });
    expect(logged.filter((l) => l.startsWith("error"))).toEqual([]);
    const rows = (
      await admin.query(
        "SELECT organization_id, resource_kind, severity, outcome, context FROM audit_event WHERE event_type='m2.auth.mfa_enforcement_relaxed'",
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      organization_id: null,
      resource_kind: "auth_policy",
      severity: "critical",
      outcome: "success",
      context: {
        reason: "CHG-0001 synthetic bounded window for the live proof",
        nodeEnv: "production",
      },
    });
  });

  it("recorded no refusal-audit failure over the whole lane", () => {
    expect(refusalAuditErrors).toEqual([]);
  });

  it("two-factor/disable is refused 403 for a clinician whose only factor is the TOTP", async () => {
    const u = await seedStaff("dis", "rn_dis");
    await admin.query(
      "INSERT INTO two_factor (user_id, secret_encrypted, verified) VALUES ($1,'sealed',true)",
      [u.userId],
    );
    const { cookie } = await boundSession(u.email, u.password, u.userId);
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/two-factor/disable",
      headers: { origin: ORIGIN, cookie },
      payload: { password: u.password },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("MFA_REQUIRED_FOR_ROLE");
    const stillThere = await admin.query("SELECT 1 FROM two_factor WHERE user_id=$1", [u.userId]);
    expect(stillThere.rowCount).toBe(1);
  });
});
