import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isSealed } from "@chartwarden/auth";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// apps/backend/__tests__/auth.live.test.ts — AUTH-T06 (ADR-0033) live-Postgres auth integration.
// Proves the Better Auth ↔ M1 schema reconciliation (migration 0024): a real email+password sign-up
// writes user/account/session rows against the migrated schema, and sign-in + the DB-backed session
// store resolve. Skipped without CHARTWARDEN_TEST_DATABASE_URL (the CI `auth-live` lane / local pg18).
// Also proves 2FA-at-rest encryption (ADR-0034) and the password-reset flow (token issuance via the
// sendResetPassword seam → resetPassword → credential rotation). Passkey enrollment is out of scope
// (a browser WebAuthn ceremony — not CI-testable without a virtual authenticator).
import { LIVE_DROP_ROLES, appRoleConnectionString } from "./_live-app-role";
import { liveNoteClosureGate } from "./_live-note-closure-gate";
import { liveOrganizationStage } from "./_live-organization-stage";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;

/**
 * Wrap a Drizzle client so every transaction runs as the RLS-enforced tenant role (`chartwarden_app`),
 * not the superuser the live lane connects as — otherwise RLS is BYPASSED and org-scoping is never
 * actually tested. `SET LOCAL ROLE` is transaction-scoped (reset on commit), and withOrgContext's
 * `set_config('app.org_id', …)` runs right after, so the store's queries are genuinely RLS-filtered.
 * Bare (non-transaction) queries still run as the base role — only withOrgContext(FromRequest) paths
 * are hardened (which is exactly where tenant reads must live).
 */
function asTenantRole<T extends { transaction: (...a: any[]) => any }>(
  db: T,
  role = "chartwarden_app",
): T {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return (fn: any) =>
          (target.transaction as (f: unknown) => unknown)(
            async (tx: { execute: (q: unknown) => Promise<unknown> }) => {
              await tx.execute(sql`SET LOCAL ROLE ${sql.raw(role)}`);
              return fn(tx);
            },
          );
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}
const MIGRATIONS_DIR = join(__dirname, "..", "..", "..", "packages", "db", "migrations");
const ROLES = LIVE_DROP_ROLES;

describe.skipIf(!DB_URL)(
  "Better Auth live — email+password over the reconciled schema (AUTH-T06)",
  () => {
    let admin: Client;
    let close: () => Promise<void>;
    let auth: any;

    async function resetAndMigrate() {
      await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
      await admin.query("CREATE SCHEMA public");
      for (const r of ROLES) {
        await admin.query(
          `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
            `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
        );
      }
      const stripVector = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
      for (const f of readdirSync(MIGRATIONS_DIR)
        .filter((x) => x.endsWith(".sql"))
        .sort()) {
        let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
        if (stripVector) {
          sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "vector".*$/m, "-- (vector stripped)");
        }
        await admin.query(sql);
      }
    }

    beforeAll(async () => {
      process.env.BETTER_AUTH_SECRET ??= "test-secret-at-least-32-characters-long-xx";
      process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
      // The same 32-byte base64 TEST key CI sets (ADR-0034); 2FA secret encryption fails closed without one.
      process.env.TWO_FACTOR_ENCRYPTION_KEY ??= "Y2ktMmZhLXRlc3Qta2V5LTAxMjM0NTY3ODlhYmNkZWY=";
      admin = new Client({ connectionString: DB_URL });
      await admin.connect();
      await resetAndMigrate();
      const { createDbClient: mkDb } = await import("@chartwarden/db");
      const { createIdentityAuth } = await import("@chartwarden/auth");
      const handle = mkDb({ connectionString: DB_URL as string });
      close = handle.close;
      auth = createIdentityAuth(handle.db as never);
      // 120s, matching every *-rls-isolation.live.test.ts. This hook REPLAYS ALL 119 MIGRATIONS, and
      // it was the only live suite relying on Vitest's 10s default — so it sat just under the limit
      // and failed as "Hook timed out in 10000ms" (11 tests SKIPPED, which reads like a config problem
      // rather than a slow hook) whenever a runner was cold or the corpus grew. Migrations 0117-0119
      // grew it: 0118 alone walks the catalog and issues ~800 ALTER TABLE statements. A replay-the-
      // world hook must not be governed by the default meant for a unit test.
    }, 120_000);

    afterAll(async () => {
      await close?.();
      await admin?.end();
    });

    // The breached-password range service is stubbed so a runner's network cannot fail this suite. The stub
    // lists one password; every other request passes through to the real fetch.
    const BREACH_RANGE_URL = "https://api.pwnedpasswords.com/range/";
    const BREACHED_PASSWORD = "listed-breached-password-1";
    const breachedHash = createHash("sha1").update(BREACHED_PASSWORD).digest("hex").toUpperCase();
    const realFetch = globalThis.fetch;

    beforeEach(() => {
      vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
        const url = args[0] instanceof Request ? args[0].url : String(args[0]);
        if (!url.startsWith(BREACH_RANGE_URL)) return realFetch(...args);
        const listed = url.slice(BREACH_RANGE_URL.length) === breachedHash.slice(0, 5);
        return new Response(listed ? `${breachedHash.slice(5)}:42` : "");
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    async function expectSignUpRefused(password: string, refusal: Record<string, unknown>) {
      const email = `no${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      await expect(
        auth.api.signUpEmail({ body: { email, password, name: "Refused" } }),
      ).rejects.toMatchObject(refusal);
      const u = await admin.query('SELECT id FROM "user" WHERE email = $1', [email]);
      expect(u.rowCount).toBe(0);
    }

    it("a breached password is rejected and no account is written", async () => {
      await expectSignUpRefused(BREACHED_PASSWORD, {
        statusCode: 400,
        body: { code: "PASSWORD_COMPROMISED" },
      });
    });

    it.each([
      {
        failure: "answers 503",
        answer: async () => new Response("", { status: 503 }),
        message: "Failed to check password. Status: 503",
      },
      {
        failure: "cannot be reached",
        answer: async (): Promise<Response> => {
          throw new TypeError("fetch failed");
        },
        message: "Failed to check password. Please try again later.",
      },
      {
        failure: "times out",
        answer: async (): Promise<Response> => {
          throw new DOMException("The operation timed out.", "TimeoutError");
        },
        message: "Failed to check password. Please try again later.",
      },
    ])("fails closed when the breach service $failure", async ({ answer, message }) => {
      vi.stubGlobal("fetch", answer);
      await expectSignUpRefused(`Wx9$${crypto.randomUUID()}Qz!`, { statusCode: 500, message });
    });

    it("sign-up writes user + account + session rows against the migrated schema", async () => {
      const email = `t${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const password = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`; // random, >12, non-breached
      await auth.api.signUpEmail({ body: { email, password, name: "Test User" } });

      const u = await admin.query('SELECT id FROM "user" WHERE email = $1', [email]);
      expect(u.rowCount).toBe(1);
      const a = await admin.query("SELECT id FROM account WHERE user_id = $1", [u.rows[0].id]);
      expect(a.rowCount).toBeGreaterThanOrEqual(1);
      const s = await admin.query("SELECT id FROM session WHERE user_id = $1", [u.rows[0].id]);
      expect(s.rowCount).toBeGreaterThanOrEqual(1);
    });

    it("a sign-in with an empty password is an ordinary 401 for a known and an unknown account (hash-wasm refuses an empty password; it answered 500)", async () => {
      const email = `empty${Date.now()}@example.test`;
      await auth.api.signUpEmail({
        body: { email, password: "correct-horse-battery-staple-9", name: "Empty Password" },
      });
      for (const who of [email, `nobody${Date.now()}@example.test`]) {
        await expect(
          auth.api.signInEmail({ body: { email: who, password: "" } }),
        ).rejects.toMatchObject({ statusCode: 401 });
      }
    });

    it("provisions and authenticates a username-only identity through the production Better Auth extension", async () => {
      const { createIdentityCredentialAdmin } = await import("@chartwarden/auth");
      const credentials = createIdentityCredentialAdmin(auth);
      const username = `user.${Date.now()}`;
      const temporaryPassword = `Wx9$${crypto.randomUUID()}Qz!`;
      const replacementPassword = `Vr7#${crypto.randomUUID()}Lp!`;
      const provisioned = await credentials.provision({
        name: "Username Only",
        username: username.toUpperCase(),
        email: null,
        password: temporaryPassword,
      });

      const user = await admin.query(
        'SELECT email, username, credential_state FROM "user" WHERE id = $1',
        [provisioned.userId],
      );
      expect(user.rows[0]).toEqual({
        email: null,
        username,
        credential_state: "password_change_required",
      });
      const account = await admin.query(
        "SELECT password_hash FROM account WHERE user_id=$1 AND provider_id='credential'",
        [provisioned.userId],
      );
      expect(account.rows[0].password_hash).toMatch(/^\$argon2id\$/);

      const signIn = (await auth.api.signInUsername({
        body: { username: username.toUpperCase(), password: temporaryPassword },
        asResponse: true,
      })) as Response;
      expect(signIn.status).toBe(200);
      const payload = (await signIn.json()) as { token: string; user: { id: string } };
      expect(payload.user.id).toBe(provisioned.userId);
      expect(
        await admin.query("SELECT id FROM session WHERE token=$1 AND user_id=$2", [
          payload.token,
          provisioned.userId,
        ]),
      ).toMatchObject({ rowCount: 1 });

      await credentials.replacePassword(provisioned.userId, replacementPassword);
      await expect(
        auth.api.signInUsername({ body: { username, password: temporaryPassword } }),
      ).rejects.toThrow();
      expect(
        (
          (await auth.api.signInUsername({
            body: { username, password: replacementPassword },
            asResponse: true,
          })) as Response
        ).status,
      ).toBe(200);

      // A SERVER_ONLY endpoint remains absent from the mounted Better Auth router.
      const hidden = await auth.handler(
        new Request(
          "http://localhost:3000/api/auth/_chartwarden-internal/replace-identity-password",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: provisioned.userId, password: replacementPassword }),
          },
        ),
      );
      expect(hidden.status).toBe(404);
    });

    it("an admin reset refused before the password is stored leaves password, credential state and sessions as they were", async () => {
      const { createDbClient: mkDb } = await import("@chartwarden/db");
      const { createIdentityCredentialAdmin } = await import("@chartwarden/auth");
      const { createDbCredentialLifecycleStore, createUserProvisioningService } = await import(
        "../src/modules/02-identity/credential-lifecycle"
      );
      const handle = mkDb({ connectionString: DB_URL as string });
      const credentials = createIdentityCredentialAdmin(auth);
      const service = createUserProvisioningService({
        credentials,
        lifecycle: {
          ...createDbCredentialLifecycleStore(handle.db, async () => true),
          tenantResetEligibility: async () => "eligible",
        },
        audit: { insert: () => ({ values: async () => undefined }) },
      } as never);
      // The breach service is stubbed: an empty range list means "not breached".
      const breachService = (answer: () => Promise<Response>) => vi.stubGlobal("fetch", answer);
      const down = async (): Promise<Response> => {
        throw new TypeError("fetch failed");
      };
      try {
        breachService(async () => new Response(""));
        const username = `reset.${Date.now()}`;
        const password = `Wx9$${crypto.randomUUID()}Qz!`;
        const { userId } = await credentials.provision({
          name: "Reset Target",
          username,
          email: null,
          password,
        });
        await admin.query(
          `UPDATE "user" SET credential_state='active', credential_state_reason=NULL WHERE id=$1`,
          [userId],
        );
        await auth.api.signInUsername({ body: { username, password } });
        const snapshot = async () =>
          (
            await admin.query(
              `SELECT u.credential_state, u.credential_state_reason, u.credential_version,
                      a.password_hash,
                      (SELECT count(*) FROM session s WHERE s.user_id = u.id)::int AS sessions
                 FROM "user" u JOIN account a ON a.user_id = u.id WHERE u.id = $1`,
              [userId],
            )
          ).rows[0];
        const before = await snapshot();

        for (const path of ["resetPassword", "resetPasswordGlobally"] as const) {
          const reset = (temporaryPassword: string) =>
            service[path]({
              organizationId: crypto.randomUUID(),
              actorUserId: crypto.randomUUID(),
              targetUserId: userId,
              temporaryPassword,
              auditContext: { organizationId: null, userId, correlationId: "reset" },
            });
          breachService(async () => new Response(""));
          await expect(reset("short")).rejects.toMatchObject({ code: "PASSWORD_TOO_SHORT" });
          expect(await snapshot()).toEqual(before);
          breachService(down);
          await expect(reset(`Vr7#${crypto.randomUUID()}Lp!`)).rejects.toThrow(
            "Failed to check password",
          );
          expect(await snapshot()).toEqual(before);
        }

        // A change the user completed while the reset was in flight is not undone by the restore.
        const store = createDbCredentialLifecycleStore(handle.db, async () => true);
        const flagged = (await store.requirePasswordChange(userId, "admin_reset")) as number;
        await store.completePasswordChange(userId, flagged);
        await store.restoreCredentialState(
          userId,
          {
            state: "password_change_required",
            reason: "admin_provisioned",
            version: 1,
            emailVerified: false,
          },
          flagged,
        );
        expect(await store.state(userId)).toMatchObject({ state: "active", version: flagged });
      } finally {
        vi.unstubAllGlobals();
        await handle.close();
      }
    });

    it("password reset issues a token, sets a new password, and rotates the credential (AUTH polish)", async () => {
      // The token-capturing override gives the single-use token directly (Better Auth puts it in the
      // reset-URL path, not a ?token= query — so the callback arg, not URL parsing, is the reliable source).
      let captured: { token: string } | null = null;
      const { createDbClient: mkDb2 } = await import("@chartwarden/db");
      const { createIdentityAuth: mk2 } = await import("@chartwarden/auth");
      const handle2 = mkDb2({ connectionString: DB_URL as string });
      const authR = mk2(handle2.db as never, {
        sendResetPassword: ({ token }) => {
          captured = { token };
        },
      });

      const email = `pr${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const oldPw = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      const newPw = `Zr7#${Math.random().toString(36).slice(2)}${Date.now()}Lp!`;
      await authR.api.signUpEmail({ body: { email, password: oldPw, name: "PR User" } });
      // Two live sessions exist for the account (the sign-up one and a second sign-in) when the reset happens.
      await authR.api.signInEmail({ body: { email, password: oldPw } });
      const sessionsOf = async (): Promise<number> =>
        Number(
          (
            await admin.query(
              'SELECT count(*)::int AS n FROM session s JOIN "user" u ON u.id = s.user_id WHERE u.email = $1',
              [email],
            )
          ).rows[0].n,
        );
      expect(await sessionsOf()).toBeGreaterThanOrEqual(2);

      // Step 1 — request the reset; the override captures the single-use token.
      await authR.api.requestPasswordReset({
        body: { email, redirectTo: "http://localhost:3000/reset-password" },
      });
      expect(captured).not.toBeNull();
      const token = (captured as unknown as { token: string }).token;
      expect(token.length).toBeGreaterThan(0);

      // Step 2 — consume the token to set the new password.
      await authR.api.resetPassword({ body: { newPassword: newPw, token } });

      // A reset ends every live session of the account: whoever held one before must sign in again.
      expect(await sessionsOf()).toBe(0);

      // The credential rotated: the new password signs in; the old one no longer does.
      const ok = await authR.api.signInEmail({
        body: { email, password: newPw },
        asResponse: true,
      });
      expect((ok as Response).status).toBe(200);
      await expect(authR.api.signInEmail({ body: { email, password: oldPw } })).rejects.toThrow();

      // Delivery path: with an email transport (no override), the reset link reaches the transport.
      let deliveredTo: string | null = null;
      const authT = mk2(handle2.db as never, {
        emailTransport: {
          async send(message) {
            deliveredTo = message.to;
          },
        },
      });
      await authT.api.requestPasswordReset({
        body: { email, redirectTo: "http://localhost:3000/reset-password" },
      });
      expect(deliveredTo).toBe(email);

      await handle2.close();
    });

    it("2FA enrollment stores the TOTP secret ENCRYPTED at rest (ADR-0034)", async () => {
      const email = `tf${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const password = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      // sign up (autoSignIn) → grab the session cookie from the response
      const signUp = (await auth.api.signUpEmail({
        body: { email, password, name: "TF User" },
        asResponse: true,
      })) as Response;
      const cookie = (signUp.headers.get("set-cookie") ?? "").split(";")[0];
      // enrol TOTP (the twoFactor plugin writes the secret via the encrypting adapter decorator)
      await auth.api.enableTwoFactor({ body: { password }, headers: { cookie } });

      const u = await admin.query('SELECT id FROM "user" WHERE email = $1', [email]);
      const tf = await admin.query("SELECT secret_encrypted FROM two_factor WHERE user_id = $1", [
        u.rows[0].id,
      ]);
      expect(tf.rowCount).toBeGreaterThanOrEqual(1);
      const stored = String(tf.rows[0].secret_encrypted);
      expect(isSealed(stored)).toBe(true); // our AES-256-GCM token — NOT the plaintext base32 TOTP secret
    });

    it("2FA key rotation (ADR-0034 §3): a legacy row is re-sealed under the new key by a sign-in verification, and a ring enrolment is bound to its user", async () => {
      const { createDbClient: mkDb } = await import("@chartwarden/db");
      const { createIdentityAuth } = await import("@chartwarden/auth");
      const { createOTP } = await import("@better-auth/utils/otp");
      const { base32 } = await import("@better-auth/utils/base32");
      const keyA = process.env.TWO_FACTOR_ENCRYPTION_KEY as string;
      const keyB = Buffer.alloc(32, 0x5b).toString("base64"); // synthetic
      const touched = [
        "TWO_FACTOR_ENCRYPTION_KEY",
        "TWO_FACTOR_ENCRYPTION_KEY_RETIRED",
        "TWO_FACTOR_SEAL_SCHEME",
      ] as const;
      const saved = touched.map((name) => [name, process.env[name]] as const);
      const passwordOf = () => `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      // The URI carries the secret base32-encoded; the OTP helper takes the decoded secret (a UTF-8 string, as the plugin made it).
      const totpOf = (uri: string) =>
        createOTP(
          new TextDecoder().decode(
            base32.decode(new URL(uri).searchParams.get("secret") as string),
          ),
          { digits: 6, period: 30 },
        ).totp();
      const cookieOf = (res: Response) =>
        res.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; ");
      const rowOf = async (userId: string) =>
        (
          await admin.query(
            "SELECT secret_encrypted AS secret, backup_codes_encrypted #>> '{}' AS codes FROM two_factor WHERE user_id = $1",
            [userId],
          )
        ).rows[0] as { secret: string; codes: string };
      const userIdOf = async (email: string) =>
        (await admin.query('SELECT id FROM "user" WHERE email = $1', [email])).rows[0].id as string;

      // Arrange: a user enrols and confirms TOTP under the default scheme and key A, so the row is the LEGACY format.
      const emailU = `rot${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const passwordU = passwordOf();
      const signUp = (await auth.api.signUpEmail({
        body: { email: emailU, password: passwordU, name: "Rotation User" },
        asResponse: true,
      })) as Response;
      const enabled = await auth.api.enableTwoFactor({
        body: { password: passwordU },
        headers: { cookie: cookieOf(signUp) },
      });
      await auth.api.verifyTOTP({
        body: { code: await totpOf(enabled.totpURI) },
        headers: { cookie: cookieOf(signUp) },
      });
      const userU = await userIdOf(emailU);
      const legacy = await rowOf(userU);
      expect(isSealed(legacy.secret)).toBe(true);
      expect(isSealed(legacy.codes)).toBe(true);

      const handle = mkDb({ connectionString: DB_URL as string });
      const logs: string[] = [];
      try {
        // Act: rotate (B active, A retired as `legacy`) with the ring scheme, then sign in with a TOTP code.
        process.env.TWO_FACTOR_ENCRYPTION_KEY = `k2:${keyB}`;
        process.env.TWO_FACTOR_ENCRYPTION_KEY_RETIRED = `legacy:${keyA}`;
        process.env.TWO_FACTOR_SEAL_SCHEME = "ring";
        const rotated = createIdentityAuth(handle.db as never, {
          authLogger: (_level, message) => logs.push(message),
        });
        const signIn = async () => {
          const first = (await rotated.api.signInEmail({
            body: { email: emailU, password: passwordU },
            asResponse: true,
          })) as Response;
          expect(await first.clone().json()).toMatchObject({ twoFactorRedirect: true });
          return (await rotated.api.verifyTOTP({
            body: { code: await totpOf(enabled.totpURI) },
            headers: { cookie: cookieOf(first) },
            asResponse: true,
          })) as Response;
        };
        const verified = await signIn();

        // Assert: the sign-in succeeded, both fields moved to the new key in the ring format, and the event is metadata only.
        expect(verified.status).toBe(200);
        const resealed = await rowOf(userU);
        expect(resealed.secret.startsWith("k2:")).toBe(true);
        expect(resealed.codes.startsWith("k2:")).toBe(true);
        expect(isSealed(resealed.secret)).toBe(false);
        expect(logs.filter((m) => m.startsWith("two-factor re-seal"))).toEqual([
          "two-factor re-seal resealed: fields=secret,backup_codes to=k2",
        ]);
        expect(logs.join("\n")).not.toContain(emailU);
        expect(logs.join("\n")).not.toContain(keyB);

        // Act 2: the next sign-in reads the re-sealed row and changes nothing.
        expect((await signIn()).status).toBe(200);
        expect(await rowOf(userU)).toEqual(resealed);
        expect(logs.filter((m) => m.startsWith("two-factor re-seal"))).toHaveLength(1);

        // Act 3: a ring ENROLMENT (new user, ring scheme) is sealed for that user, and the vendor flow still verifies it.
        const emailW = `ringw${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
        const passwordW = passwordOf();
        const signUpW = (await rotated.api.signUpEmail({
          body: { email: emailW, password: passwordW, name: "Ring Enrol" },
          asResponse: true,
        })) as Response;
        const enabledW = await rotated.api.enableTwoFactor({
          body: { password: passwordW },
          headers: { cookie: cookieOf(signUpW) },
        });
        if (!("totpURI" in enabledW)) throw new Error("expected a TOTP enrolment, not an OTP one");
        await rotated.api.verifyTOTP({
          body: { code: await totpOf(enabledW.totpURI) },
          headers: { cookie: cookieOf(signUpW) },
        });
        const userW = await userIdOf(emailW);
        const ringRow = await rowOf(userW);
        expect(ringRow.secret.startsWith("k2:")).toBe(true);
        expect(ringRow.codes.startsWith("k2:")).toBe(true);

        // Assert 3: user U's sealed secret copied onto user W's row is refused (bound to its user), never accepted: Better
        // Auth's own read of the row fails, so W cannot sign in at all, and the refusal is logged without any value.
        await admin.query("UPDATE two_factor SET secret_encrypted = $1 WHERE user_id = $2", [
          resealed.secret,
          userW,
        ]);
        await expect(
          rotated.api.signInEmail({
            body: { email: emailW, password: passwordW },
            asResponse: true,
          }),
        ).rejects.toThrow();
        expect(logs.some((m) => m.startsWith("two-factor value refused"))).toBe(true);
        expect(logs.join("\n")).not.toContain(resealed.secret);
      } finally {
        for (const [name, value] of saved) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await handle.close();
      }
    }, 60_000);

    it("2FA key rotation (ADR-0034 §3): the step-up TOTP verifier re-seals the secret with a compare-and-set write against the real table", async () => {
      const { createDbClient: mkDb } = await import("@chartwarden/db");
      const { createDbTotpEnrolmentStore, createTotpStepUpVerifier, loadTwoFactorKeySet } =
        await import("@chartwarden/auth");
      const { createOTP } = await import("@better-auth/utils/otp");
      const { base32 } = await import("@better-auth/utils/base32");
      const keyA = process.env.TWO_FACTOR_ENCRYPTION_KEY as string;
      const keyB = Buffer.alloc(32, 0x6c).toString("base64"); // synthetic
      const password = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      const email = `su${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const signUp = (await auth.api.signUpEmail({
        body: { email, password, name: "Step Up User" },
        asResponse: true,
      })) as Response;
      const cookie = signUp.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      const enabled = await auth.api.enableTwoFactor({ body: { password }, headers: { cookie } });
      const codeNow = () =>
        createOTP(
          new TextDecoder().decode(
            base32.decode(new URL(enabled.totpURI).searchParams.get("secret") as string),
          ),
          { digits: 6, period: 30 },
        ).totp();
      await auth.api.verifyTOTP({ body: { code: await codeNow() }, headers: { cookie } });
      const userId = (await admin.query('SELECT id FROM "user" WHERE email = $1', [email])).rows[0]
        .id as string;
      const secretOf = async () =>
        (await admin.query("SELECT secret_encrypted FROM two_factor WHERE user_id = $1", [userId]))
          .rows[0].secret_encrypted as string;
      const legacy = await secretOf();
      expect(isSealed(legacy)).toBe(true);

      const handle = mkDb({ connectionString: DB_URL as string });
      try {
        const store = createDbTotpEnrolmentStore(handle.db as never);
        const events: unknown[] = [];
        const keySet = loadTwoFactorKeySet({
          TWO_FACTOR_ENCRYPTION_KEY: `k2:${keyB}`,
          TWO_FACTOR_ENCRYPTION_KEY_RETIRED: `legacy:${keyA}`,
        });
        const verifier = createTotpStepUpVerifier(store, {
          keySet,
          scheme: "ring",
          onReseal: (event) => events.push(event),
        });

        // Act: a correct step-up code under the rotated key set
        const verdict = await verifier.verify({ userId, totpCode: await codeNow() });

        // Assert: accepted, the secret moved to the new key in the ring format, one metadata-only event
        expect(verdict).toEqual({ ok: true });
        const moved = await secretOf();
        expect(moved.startsWith("k2:")).toBe(true);
        expect(events).toEqual([{ outcome: "resealed", fields: ["secret"], toKeyId: "k2" }]);

        // Act 2: again — a current row is not rewritten
        expect(await verifier.verify({ userId, totpCode: await codeNow() })).toEqual({ ok: true });
        expect(await secretOf()).toBe(moved);
        expect(events).toHaveLength(1);

        // Assert: the write is a compare-and-set — a stale expectation moves nothing and says so
        expect(await store.resealSecret?.(userId, legacy, "k2:stale")).toBe(false);
        expect(await secretOf()).toBe(moved);

        // Act 3: put the legacy value back; a wrong code never re-seals (the verdict gates the write)
        await admin.query("UPDATE two_factor SET secret_encrypted = $1 WHERE user_id = $2", [
          legacy,
          userId,
        ]);
        expect(await verifier.verify({ userId, totpCode: "000000" })).toEqual({
          ok: false,
          reason: "totp_code_invalid",
        });
        expect(await secretOf()).toBe(legacy);
      } finally {
        await handle.close();
      }
    }, 60_000);

    it("M3 RBAC: the live effective-permission store resolves grants from membership ⋈ role ⋈ role_permission", async () => {
      const { createDbClient: mkDb3 } = await import("@chartwarden/db");
      const { createDbEffectivePermissionStore, resolveEffectivePermissions } = await import(
        "@chartwarden/auth"
      );
      const handle3 = mkDb3({ connectionString: DB_URL as string });
      const store = createDbEffectivePermissionStore(handle3.db as never);

      // Seed the full §2.2 grant graph as superuser (RLS bypassed for seeding).
      const email = `rb${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const password = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      await auth.api.signUpEmail({ body: { email, password, name: "RBAC User" } });
      const userId = (await admin.query('SELECT id FROM "user" WHERE email = $1', [email])).rows[0]
        .id as string;

      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'RB','RB') RETURNING id",
          [`rb-${Date.now()}`],
        )
      ).rows[0].id as string;
      const membership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [userId, org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO permission (key,resource,action,category) VALUES ('patient.read','patient','read','clinical') ON CONFLICT (key) DO NOTHING",
      );

      // An ACTIVE role grant (permanent) and a SECOND grant whose window already closed (expired).
      const liveRole = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'rb-nurse','Nurse','clinical_staff',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      const staleRole = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'rb-locum','Locum','clinical_staff',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,'patient.read')",
        [org, liveRole],
      );
      await admin.query(
        "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,'patient.read')",
        [org, staleRole],
      );
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
        [org, membership, liveRole],
      );
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id,expires_at) VALUES ($1,$2,$3, now() - interval '1 day')",
        [org, membership, staleRole],
      );

      const grants = await store.loadGrants(org, userId);
      // The store is a thin reader: it returns BOTH grants (filtering is the engine's job).
      expect(grants.map((g) => g.roleKey).sort()).toEqual(["rb-locum", "rb-nurse"]);
      const live = grants.find((g) => g.roleKey === "rb-nurse");
      expect(live?.permissionKeys).toContain("patient.read");
      expect(live?.expiresAt).toBeNull();
      expect(grants.find((g) => g.roleKey === "rb-locum")?.expiresAt).toBeInstanceOf(Date);

      // The engine drops the expired grant; the permanent grant's permission survives.
      const eff = resolveEffectivePermissions(grants, Date.now());
      expect(eff.permissions.has("patient.read")).toBe(true);

      // No grants leak to a different org scope (defense in depth beneath RLS).
      expect(await store.loadGrants(org, crypto.randomUUID())).toEqual([]);

      await handle3.close();
    });

    it("M2/M3 actor enrichment: the live reader returns membershipId + current role keys", async () => {
      const { createDbClient: mkDb4 } = await import("@chartwarden/db");
      const { createDbActorEnrichmentReader } = await import("@chartwarden/auth");
      const handle4 = mkDb4({ connectionString: DB_URL as string });
      const reader = createDbActorEnrichmentReader(handle4.db as never);

      const email = `en${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const password = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      await auth.api.signUpEmail({ body: { email, password, name: "Enrich User" } });
      const userId = (await admin.query('SELECT id FROM "user" WHERE email = $1', [email])).rows[0]
        .id as string;
      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'EN','EN') RETURNING id",
          [`en-${Date.now()}`],
        )
      ).rows[0].id as string;
      // TASK-013/ARCH-008 — the PE/location scope the live reader must also assemble.
      const pe = crypto.randomUUID();
      const membership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status,default_provider_entity_id,default_location_ids) VALUES ($1,$2,'active',$3,$4) RETURNING id",
          [userId, org, pe, JSON.stringify(["loc-a", "loc-b"])],
        )
      ).rows[0].id as string;
      const liveRole = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'en-rn','RN','clinical_staff',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      const staleRole = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'en-temp','Temp','clinical_staff',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
        [org, membership, liveRole],
      );
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id,expires_at) VALUES ($1,$2,$3, now() - interval '1 hour')",
        [org, membership, staleRole],
      );

      const enrichment = await reader.read({ orgId: org }, userId);
      expect(enrichment?.membershipId).toBe(membership);
      // Only the current (non-expired) role is reported; the closed window is dropped (§7.2).
      expect(enrichment?.roles).toEqual(["en-rn"]);
      // TASK-013/ARCH-008 — the PE/location scope `authenticate.ts` stamps onto request.context.
      expect(enrichment?.providerEntityIds).toEqual([pe]);
      expect(enrichment?.locationIds).toEqual(["loc-a", "loc-b"]);

      // A user with no active membership in the org → null (no actor context).
      expect(await reader.read({ orgId: org }, crypto.randomUUID())).toBeNull();

      // GAP-003 — platform authority comes only from a PLATFORM-OWNED row. The DB refuses a
      // tenant-owned `platform_*` key or `platform_staff` category (migration 0318)...
      for (const [key, category] of [
        ["platform_admin", "admin_executive"],
        ["helpdesk", "platform_staff"],
        ["ai_safety_owner", "clinical_staff"], // 0321
        ["superadmin", "clinical_staff"], // 1501
      ]) {
        await expect(
          admin.query(
            "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,$2,'Spoof',$3,true)",
            [org, key, category],
          ),
        ).rejects.toThrow(/role_platform_authority_platform_owned/);
      }
      // ...and an assigned platform-owned (organization_id NULL) row does reach `roles`.
      const platformRole = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES (NULL,'platform_admin','Platform Admin','platform_staff',true) RETURNING id",
        )
      ).rows[0].id as string;
      // 0320 — one platform-owned row per key (NULLs are distinct in `role_org_key_idx`).
      await expect(
        admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES (NULL,'platform_admin','Dup','platform_staff',true)",
        ),
      ).rejects.toThrow(/role_platform_key_idx/);
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
        [org, membership, platformRole],
      );
      const withPlatform = await reader.read({ orgId: org }, userId);
      expect([...(withPlatform?.roles ?? [])].sort()).toEqual(["en-rn", "platform_admin"]);
      await admin.query("DELETE FROM membership_role WHERE role_id = $1", [platformRole]);
      await admin.query("DELETE FROM role WHERE id = $1", [platformRole]);

      await handle4.close();
    });

    it("GAP-096: every authority read drops a reserved key on a tenant-owned row (chartwarden_app)", async () => {
      const { createDbClient: mkDbR } = await import("@chartwarden/db");
      const { createDbActorEnrichmentReader, createDbEffectivePermissionStore } = await import(
        "@chartwarden/auth"
      );
      const { membershipRoleKeysForOrg } = await import(
        "../src/modules/03-authorization/membership-role-keys-for-org"
      );
      const { createDbProposedRoleAttacher } = await import(
        "../src/modules/03-authorization/proposed-role-attacher"
      );
      const { createDrizzleAiSeamActorResolver } = await import(
        "../src/modules/32-ai-platform/seams/actor-resolver-drizzle"
      );
      const { buildDrizzleAiPlatformAbacResolver } = await import(
        "../src/modules/32-ai-platform/abac-resolver-drizzle"
      );
      const handleR = mkDbR({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      const db = handleR.db as never;

      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'G96','G96') RETURNING id",
          [`g96-${stamp}`],
        )
      ).rows[0].id as string;
      const newUser = async (tag: string) =>
        (
          await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,$2) RETURNING id`, [
            `${tag}-${stamp}@example.test`,
            tag,
          ])
        ).rows[0].id as string;
      const newMembership = async (userId: string) =>
        (
          await admin.query(
            "INSERT INTO membership (user_id,organization_id,status,default_provider_entity_id) VALUES ($1,$2,'active',$3) RETURNING id",
            [userId, org, crypto.randomUUID()],
          )
        ).rows[0].id as string;
      const newRole = async (key: string, category: string) =>
        (
          await admin.query(
            "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,$2,$2,$3,true) RETURNING id",
            [org, key, category],
          )
        ).rows[0].id as string;
      const grant = (membershipId: string, roleId: string) =>
        admin.query(
          "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
          [org, membershipId, roleId],
        );
      for (const key of ["g96.spoof", "g96.legacy", "g96.real", "g96.super"]) {
        await admin.query(
          "INSERT INTO permission (key,resource,action,category) VALUES ($1,'g96','x','clinical') ON CONFLICT (key) DO NOTHING",
          [key],
        );
      }

      // A tenant-owned `ai_safety_owner` row and a tenant `platform_ops` row, both LEGACY: 0318/0321's
      // NOT VALID CHECK refuses them today, so they are planted as history left them (constraint lifted,
      // then restored exactly as it was).
      const checkDef = (
        await admin.query(
          "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='role_platform_authority_platform_owned'",
        )
      ).rows[0].def as string;
      await admin.query("ALTER TABLE role DROP CONSTRAINT role_platform_authority_platform_owned");
      const spoof = await newRole("ai_safety_owner", "clinical_staff");
      const legacy = await newRole("platform_ops", "admin_executive");
      // A tenant-owned `superadmin` (1501): it would otherwise read as administrator + org_admin + every platform
      // role with the whole catalog, so it must confer neither its key, its expansion nor its permissions.
      const superSpoof = await newRole("superadmin", "clinical_staff");
      await admin.query(
        `ALTER TABLE role ADD CONSTRAINT role_platform_authority_platform_owned ${checkDef}`,
      );
      const real = await newRole("registered_nurse", "clinical_staff");
      for (const [roleId, perm] of [
        [spoof, "g96.spoof"],
        [legacy, "g96.legacy"],
        [real, "g96.real"],
        [superSpoof, "g96.super"],
      ] as const) {
        await admin.query(
          "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,$3)",
          [org, roleId, perm],
        );
      }
      const userId = await newUser("g96");
      const membership = await newMembership(userId);
      for (const roleId of [spoof, legacy, real, superSpoof]) await grant(membership, roleId);

      // M3 effective-permission store: neither the reserved KEY nor the spoof row's PERMISSIONS survive.
      const grants = await createDbEffectivePermissionStore(db).loadGrants(org, userId);
      expect(grants.map((g) => g.roleKey)).toEqual(["registered_nurse"]);
      expect(grants.flatMap((g) => g.permissionKeys)).toEqual(["g96.real"]);
      // M2/M3 enrichment (already GAP-003) — now covers the exact reserved key too.
      expect((await createDbActorEnrichmentReader(db).read({ orgId: org }, userId))?.roles).toEqual(
        ["registered_nurse"],
      );
      // M3 batched role-key read (M14 attendance trust) claims parity with `context.roles`.
      expect((await membershipRoleKeysForOrg(db, org, [membership])).get(membership)).toEqual([
        "registered_nurse",
      ]);
      // M32 resolver fallback rides the M3 store.
      const m32 = buildDrizzleAiPlatformAbacResolver({
        db,
        roleGrants: createDbEffectivePermissionStore(db),
      });
      expect(await m32.roleKeysOf(org, membership)).toEqual(["registered_nurse"]);
      // M32 `actor_role`: `ai_safety_owner` sorts first, and is skipped like the reader skips it.
      const actor = await createDrizzleAiSeamActorResolver(db).resolve(org, userId);
      expect(actor?.actorRole).toBe("registered_nurse");
      // ...and a membership whose ONLY role is a reserved tenant row has no actor_role at all.
      const spoofOnlyUser = await newUser("g96-spoof-only");
      await grant(await newMembership(spoofOnlyUser), spoof);
      expect(await createDrizzleAiSeamActorResolver(db).resolve(org, spoofOnlyUser)).toBeNull();

      // M2→M3 invitation accept: a reserved tenant row is never attached; it is reported unresolved.
      const inviteeMembership = await newMembership(await newUser("g96-invitee"));
      // GAP-008: the inviter's ceiling is real — `userId` holds role.assign + the registered_nurse perm.
      const attached = await createDbProposedRoleAttacher(
        db,
        () => new Set(["role.assign", "g96.real"]),
      ).attach({
        organizationId: org,
        membershipId: inviteeMembership,
        roleKeys: ["ai_safety_owner", "platform_ops", "registered_nurse"],
        grantedByUserId: userId,
      });
      expect(attached).toEqual({
        attached: ["registered_nurse"],
        unresolved: ["ai_safety_owner", "platform_ops"],
      });

      await handleR.close();
    });

    it("superadmin (migration 1501): ChartWarden's own org, supersedes administrator and org_admin, reaches no tenant's rows", async () => {
      const { createDbClient: mkDbS } = await import("@chartwarden/db");
      const {
        FULL_CATALOG_EXCLUDED_KEYS,
        PLATFORM_GRANTABLE_ROLE_KEYS,
        allPermissionMirrorRows,
        createDbActorEnrichmentReader,
        createDbEffectivePermissionStore,
      } = await import("@chartwarden/auth");
      const { withOrgContext } = await import("@chartwarden/tenancy");
      const { grantPlatformRole, platformRoleLabel, revokePlatformRole } = await import(
        "../../../scripts/db/lib/platform-role"
      );
      const handleS = mkDbS({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const newOrg = async (slug: string) =>
        (
          await admin.query(
            "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'SA','SA') RETURNING id",
            [slug],
          )
        ).rows[0].id as string;
      // ChartWarden's own org (never a tenant) and a tenant the superadmin does not belong to.
      const platformOrg = await newOrg(`cw-platform-${stamp}`);
      const tenantOrg = await newOrg(`tenant-${stamp}`);
      await admin.query(
        "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'tenant_only','Tenant only','clinical_staff',true)",
        [tenantOrg],
      );
      const userId = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'Super') RETURNING id`, [
          `superadmin-${stamp}@example.test`,
        ])
      ).rows[0].id as string;
      const membership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [userId, platformOrg],
        )
      ).rows[0].id as string;

      await grantPlatformRole(admin, {
        organizationId: platformOrg,
        membershipId: membership,
        key: "superadmin",
        ...platformRoleLabel("superadmin"),
      });

      // It reads as the two admin roles it supersedes and as every platform role.
      const roles =
        (
          await createDbActorEnrichmentReader(handleS.db as never).read(
            { orgId: platformOrg },
            userId,
          )
        )?.roles ?? [];
      for (const key of [
        "superadmin",
        "administrator",
        "org_admin",
        ...PLATFORM_GRANTABLE_ROLE_KEYS,
      ]) {
        expect(roles).toContain(key);
      }

      // Its permissions are the code catalog, not stored rows: with every row deleted it still holds all of it.
      await admin.query(
        "DELETE FROM role_permission WHERE role_id IN (SELECT id FROM role WHERE organization_id IS NULL AND key = 'superadmin')",
      );
      const grants = await createDbEffectivePermissionStore(handleS.db as never).loadGrants(
        platformOrg,
        userId,
      );
      const held = new Set(grants.find((g) => g.roleKey === "superadmin")?.permissionKeys);
      for (const { key } of allPermissionMirrorRows()) {
        // ...less the keys withheld from the admin roles it supersedes: it must not hold both halves of a two-person control.
        expect(held.has(key)).toBe(!FULL_CATALOG_EXCLUDED_KEYS.has(key));
      }

      // The Roles screen reports what the resolver grants, not the stored rows (all deleted above), so its "permission
      // coverage" for superadmin is the real figure: the catalog less the withheld keys.
      const { createDbRoleStore } = await import("../src/modules/03-authorization/role-store");
      const views = await createDbRoleStore(handleS.db as never).listForOrg(platformOrg);
      expect(new Set(views.find((v) => v.key === "superadmin")?.permissionKeys)).toEqual(held);

      // ...and it reaches no tenant's rows: scoped to the platform org as chartwarden_app, the tenant's role is invisible.
      const visible = await withOrgContext(
        handleS.db as never,
        { organizationId: platformOrg, userId },
        async (tx) => {
          const res = (await tx.execute(
            sql`SELECT key FROM role WHERE organization_id = ${tenantOrg}`,
          )) as unknown as { rows: unknown[] };
          return res.rows;
        },
      );
      expect(visible).toEqual([]);

      // It belongs to ChartWarden, never a tenant: an organization with a tenant_account refuses the binding, in the
      // operator CLI's guard and, for ad-hoc SQL and seeds, in the membership_role trigger (1501).
      await admin.query(
        "INSERT INTO tenant_account (organization_id, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,'T','t@example.test','t@example.test')",
        [tenantOrg],
      );
      const tenantUser = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'Tenant') RETURNING id`, [
          `tenant-user-${stamp}@example.test`,
        ])
      ).rows[0].id as string;
      const tenantMembership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [tenantUser, tenantOrg],
        )
      ).rows[0].id as string;
      // RLS, not just the role catalog: scoped to the platform org as chartwarden_app, a superadmin reads none of the
      // tenant's memberships, while the same query scoped to the tenant sees its row (so the empty result is not vacuous).
      const membersSeenFrom = (organizationId: string) =>
        withOrgContext(handleS.db as never, { organizationId, userId }, async (tx) => {
          const res = (await tx.execute(
            sql`SELECT id FROM membership WHERE organization_id = ${tenantOrg}`,
          )) as unknown as { rows: unknown[] };
          return res.rows;
        });
      expect(await membersSeenFrom(platformOrg)).toEqual([]);
      expect(await membersSeenFrom(tenantOrg)).toHaveLength(1);
      await expect(
        grantPlatformRole(admin, {
          organizationId: tenantOrg,
          membershipId: tenantMembership,
          key: "superadmin",
          ...platformRoleLabel("superadmin"),
        }),
      ).rejects.toThrow(/not a tenant/);
      const superadminRoleId = (
        await admin.query(
          "SELECT id FROM role WHERE organization_id IS NULL AND key = 'superadmin'",
        )
      ).rows[0].id as string;
      await expect(
        admin.query(
          "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
          [tenantOrg, tenantMembership, superadminRoleId],
        ),
      ).rejects.toThrow(/belongs to the ChartWarden platform org/);

      // The trigger is not a superuser-INSERT-only check. It also refuses: an UPDATE that swaps a tenant member's
      // ordinary role for superadmin; a row filed under the platform org but pointing at a tenant's membership (no
      // composite FK ties the two); a session that skips ordinary triggers (the seeds run as `replica`); and the
      // same INSERT made as chartwarden_app inside the tenant's own context, where RLS hides other tenants' rows.
      const ordinaryRoleId = (
        await admin.query(
          "SELECT id FROM role WHERE organization_id = $1 AND key = 'tenant_only'",
          [tenantOrg],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
        [tenantOrg, tenantMembership, ordinaryRoleId],
      );
      await expect(
        admin.query(
          "UPDATE membership_role SET role_id = $3 WHERE membership_id = $1 AND organization_id = $2",
          [tenantMembership, tenantOrg, superadminRoleId],
        ),
      ).rejects.toThrow(/belongs to the ChartWarden platform org/);
      await expect(
        admin.query(
          "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
          [platformOrg, tenantMembership, superadminRoleId],
        ),
      ).rejects.toThrow(/belongs to the ChartWarden platform org/);
      await admin.query("SET session_replication_role = replica");
      try {
        await expect(
          admin.query(
            "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
            [tenantOrg, tenantMembership, superadminRoleId],
          ),
        ).rejects.toThrow(/belongs to the ChartWarden platform org/);
      } finally {
        await admin.query("SET session_replication_role = DEFAULT");
      }
      // The driver wraps the database error, so read the cause too: the refusal must be OURS, not a permission error.
      const refusal = async (attempt: Promise<unknown>): Promise<string | null> => {
        try {
          await attempt;
          return null;
        } catch (error) {
          const cause = (error as { cause?: { message?: string } }).cause;
          return `${(error as Error).message} ${cause?.message ?? ""}`;
        }
      };
      expect(
        await refusal(
          withOrgContext(
            handleS.db as never,
            { organizationId: tenantOrg, userId: tenantUser },
            async (tx) => {
              await tx.execute(
                sql`INSERT INTO membership_role (organization_id, membership_id, role_id)
                    VALUES (${tenantOrg}, ${tenantMembership}, ${superadminRoleId})`,
              );
            },
          ),
        ),
      ).toMatch(/belongs to the ChartWarden platform org/);
      // Where DEFINER rights are what refuse it: chartwarden_app in the PLATFORM org's own context files the row under
      // that org but points it at a tenant's membership. Under invoker rights RLS hides that membership, the lookup
      // returns no organization, and the binding would pass.
      expect(
        await refusal(
          withOrgContext(
            handleS.db as never,
            { organizationId: platformOrg, userId },
            async (tx) => {
              await tx.execute(
                sql`INSERT INTO membership_role (organization_id, membership_id, role_id)
                    VALUES (${platformOrg}, ${tenantMembership}, ${superadminRoleId})`,
              );
            },
          ),
        ),
      ).toMatch(/belongs to the ChartWarden platform org/);

      // The reverse order: an organization that already holds a superadmin binding cannot be made a tenant.
      const futureTenant = await newOrg(`future-${stamp}`);
      const futureUser = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'Future') RETURNING id`, [
          `future-${stamp}@example.test`,
        ])
      ).rows[0].id as string;
      const futureMembership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [futureUser, futureTenant],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
        [futureTenant, futureMembership, superadminRoleId],
      );
      await expect(
        admin.query(
          "INSERT INTO tenant_account (organization_id, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,'F','f@example.test','f@example.test')",
          [futureTenant],
        ),
      ).rejects.toThrow(/cannot become a tenant/);
      await admin.query("DELETE FROM membership_role WHERE membership_id = $1", [futureMembership]);

      // The same two checks at the same instant: each passes alone because neither sees the other's uncommitted row.
      // The organization-row locks make the second wait for the first, then re-read it.
      const { Client: PgClient } = await import("pg");
      const raceOrg = await newOrg(`race-${stamp}`);
      const raceUser = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'Race') RETURNING id`, [
          `race-${stamp}@example.test`,
        ])
      ).rows[0].id as string;
      const raceMembership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [raceUser, raceOrg],
        )
      ).rows[0].id as string;
      const other = new PgClient({ connectionString: DB_URL as string });
      await other.connect();
      try {
        await admin.query("BEGIN");
        await admin.query(
          "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
          [raceOrg, raceMembership, superadminRoleId],
        );
        await other.query("BEGIN");
        let settled = false;
        const outcome = other
          .query(
            "INSERT INTO tenant_account (organization_id, legal_business_name, billing_contact_email, breach_notification_email) VALUES ($1,'R','r@example.test','r@example.test')",
            [raceOrg],
          )
          .then(
            () => "inserted",
            (error: Error) => error.message,
          )
          .finally(() => {
            settled = true;
          });
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(settled).toBe(false); // blocked on the binding's lock, not racing past it
        await admin.query("COMMIT");
        expect(await outcome).toMatch(/cannot become a tenant/);
      } finally {
        await admin.query("ROLLBACK"); // a no-op warning once committed; clears the shared connection if an assertion threw
        await other.query("ROLLBACK");
        await other.end();
      }
      await admin.query("DELETE FROM membership_role WHERE membership_id = $1", [raceMembership]);

      // The resolver, over the real store, never caches a superadmin set: it holds the catalog now, and the very next
      // call after the revoke below is denied with no invalidation, though the first call would have cached it.
      const { createEffectivePermissionResolver } = await import("@chartwarden/auth");
      const resolve = createEffectivePermissionResolver(
        createDbEffectivePermissionStore(handleS.db as never),
      ).resolver;
      const requestContext = { organizationId: platformOrg, userId } as never;
      expect((await resolve(requestContext)).size).toBe(held.size);

      // Revoking it ends the holder's sessions, so a session minted while they held it does not outlive it.
      await admin.query(
        "INSERT INTO session (id,user_id,token,expires_at) VALUES ($1,$2,$1,now() + interval '1 day')",
        [`sa-session-${stamp}`, userId],
      );
      await revokePlatformRole(admin, { membershipId: membership, key: "superadmin" });
      const count = async (table: "session" | "membership_role", column: string, id: string) =>
        Number(
          (await admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [id]))
            .rows[0].n,
        );
      expect(await count("session", "user_id", userId)).toBe(0);
      expect(await count("membership_role", "membership_id", membership)).toBe(0);
      expect((await resolve(requestContext)).size).toBe(0);

      // A second revoke removes nothing and must not sign anyone out.
      await admin.query(
        "INSERT INTO session (id,user_id,token,expires_at) VALUES ($1,$2,$1,now() + interval '1 day')",
        [`sa-session-again-${stamp}`, userId],
      );
      expect(await revokePlatformRole(admin, { membershipId: membership, key: "superadmin" })).toBe(
        false,
      );
      expect(await count("session", "user_id", userId)).toBe(1);

      // An offboarded (suspended) holder can still be revoked: the binding must not stay dormant.
      const { resolveActiveMembership } = await import("../../../scripts/db/lib/platform-role");
      await admin.query("UPDATE membership SET status = 'suspended' WHERE id = $1", [membership]);
      const holderEmail = `superadmin-${stamp}@example.test`;
      await expect(
        resolveActiveMembership(admin, holderEmail, `cw-platform-${stamp}`),
      ).rejects.toThrow(/not active/);
      expect(
        (
          await resolveActiveMembership(admin, holderEmail, `cw-platform-${stamp}`, {
            allowInactive: true,
          })
        ).membershipId,
      ).toBe(membership);

      // Through the CLI itself (the unit above is only its helper): a grant needs an active member, a revoke does not.
      const { runPlatformRoleCommand } = await import("../../../scripts/db/lib/platform-role-cli");
      const command = (action: "grant" | "revoke") => ({
        action,
        email: holderEmail,
        org: `cw-platform-${stamp}`,
        role: "superadmin" as const,
        ticket: `CHG-${stamp}`,
      });
      // Every write the operator action makes lands in audit_event under the change ticket (M4 triggers, live).
      const audited = async (eventType: string): Promise<number> =>
        Number(
          (
            await admin.query(
              `SELECT count(*)::int AS n FROM audit_event
                WHERE event_type = $1 AND correlation_id LIKE $2`,
              [eventType, `ops-cli:platform-role:%:CHG-${stamp}:%`],
            )
          ).rows[0].n,
        );
      const said: string[] = [];
      await admin.query("UPDATE membership SET status = 'active' WHERE id = $1", [membership]);
      await runPlatformRoleCommand(admin, command("grant"), (line) => said.push(line));
      expect(said.join("\n")).toMatch(/granted:/);
      expect(await audited("membership_role.insert")).toBeGreaterThanOrEqual(1);
      await admin.query("UPDATE membership SET status = 'suspended' WHERE id = $1", [membership]);
      await expect(
        runPlatformRoleCommand(admin, command("grant"), () => undefined),
      ).rejects.toThrow(/not active/);
      const sessionDeletesAudited = async (): Promise<number> =>
        Number(
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM audit_event WHERE event_type = 'session.delete'",
            )
          ).rows[0].n,
        );
      const sessionDeletesBefore = await sessionDeletesAudited();
      const revoked: string[] = [];
      await runPlatformRoleCommand(admin, command("revoke"), (line) => revoked.push(line));
      expect(revoked.join("\n")).toMatch(/revoked:/);
      expect(revoked.join("\n")).toMatch(/ended every session/);
      expect(await count("membership_role", "membership_id", membership)).toBe(0);
      // The binding delete is on the ticket's trail. The session delete is audited by the session trigger under its own
      // correlation id (not the ticket's), so it is counted, not matched to the ticket.
      expect(await audited("membership_role.delete")).toBeGreaterThanOrEqual(1);
      expect(await sessionDeletesAudited()).toBeGreaterThan(sessionDeletesBefore);

      await handleS.close();
    });

    it("platform-role CLI: idempotent grant, refusals, audit trail and revoke (GAP-003 follow-up)", async () => {
      const { createDbClient: mkDbC } = await import("@chartwarden/db");
      const { createDbActorEnrichmentReader, PLATFORM_OPS_ROLE_GRANTS } = await import(
        "@chartwarden/auth"
      );
      const { runPlatformRoleCommand } = await import("../../../scripts/db/lib/platform-role-cli");
      const { grantPlatformRole } = await import("../../../scripts/db/lib/platform-role");
      const handleC = mkDbC({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      const reader = createDbActorEnrichmentReader(handleC.db as never);

      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const slug = `ops-${stamp}`;
      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'OPS','OPS') RETURNING id",
          [slug],
        )
      ).rows[0].id as string;
      const email = `ops-${stamp}@example.test`;
      const userId = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'Ops') RETURNING id`, [email])
      ).rows[0].id as string;
      const membership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [userId, org],
        )
      ).rows[0].id as string;
      const billingKey = PLATFORM_OPS_ROLE_GRANTS.platform_billing_admin[0] as string;
      await admin.query(
        "INSERT INTO permission (key,resource,action,category) VALUES ($1,'billing_admin','x','billing_admin') ON CONFLICT (key) DO NOTHING",
        [billingKey],
      );

      const lines: string[] = [];
      const run = (action: "grant" | "revoke", role: "platform_ops" | "platform_billing_admin") =>
        runPlatformRoleCommand(
          admin,
          { action, email, org: slug, role, ticket: `CHG-${stamp}` },
          (line) => lines.push(line),
        );
      const bindings = async (key: string) =>
        Number(
          (
            await admin.query(
              `SELECT count(*)::int AS n FROM membership_role mr JOIN role r ON r.id = mr.role_id
                WHERE mr.membership_id = $1 AND r.key = $2 AND r.organization_id IS NULL`,
              [membership, key],
            )
          ).rows[0].n,
        );
      const audits = async (op: string) =>
        Number(
          (
            await admin.query(
              `SELECT count(*)::int AS n FROM audit_event
                WHERE event_type = $1 AND organization_id = $2 AND correlation_id LIKE $3`,
              [`membership_role.${op}`, org, `ops-cli:platform-role:%:CHG-${stamp}:%`],
            )
          ).rows[0].n,
        );

      // Grant is idempotent: one platform-owned row, one binding, one audited insert across two runs.
      await run("grant", "platform_ops");
      await run("grant", "platform_ops");
      expect(lines.filter((l) => l.startsWith("granted:"))).toHaveLength(1);
      expect(lines.filter((l) => l.startsWith("already granted:"))).toHaveLength(1);
      expect(await bindings("platform_ops")).toBe(1);
      expect(
        Number(
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM role WHERE key = 'platform_ops' AND organization_id IS NULL",
            )
          ).rows[0].n,
        ),
      ).toBe(1);
      expect(await audits("insert")).toBe(1);
      // ...and the re-run wrote no audit row at all (no no-op upsert of the platform role).
      expect(
        Number(
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM audit_event WHERE event_type = 'role.update' AND correlation_id LIKE $1",
              [`ops-cli:platform-role:%:CHG-${stamp}:%`],
            )
          ).rows[0].n,
        ),
      ).toBe(0);
      expect([...((await reader.read({ orgId: org }, userId))?.roles ?? [])]).toContain(
        "platform_ops",
      );

      // A template grant is materialized onto the platform-owned row and reaches the effective set.
      await run("grant", "platform_billing_admin");
      const { createDbEffectivePermissionStore } = await import("@chartwarden/auth");
      const grants = await createDbEffectivePermissionStore(handleC.db as never).loadGrants(
        org,
        userId,
      );
      expect(grants.find((g) => g.roleKey === "platform_billing_admin")?.permissionKeys).toContain(
        billingKey,
      );

      // Refusals: a tenant key / unknown key, and a membership that is not ACTIVE. Nothing is written.
      await expect(
        grantPlatformRole(admin, {
          organizationId: org,
          membershipId: membership,
          key: "org_admin" as never,
          name: "x",
          description: "x",
        }),
      ).rejects.toThrow(/not a platform role/);
      expect(
        Number(
          (
            await admin.query(
              "SELECT count(*)::int AS n FROM role WHERE key = 'org_admin' AND organization_id IS NULL AND name = 'x'",
            )
          ).rows[0].n,
        ),
      ).toBe(0);
      const pendingEmail = `pending-${stamp}@example.test`;
      const pendingUser = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'P') RETURNING id`, [
          pendingEmail,
        ])
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'pending')",
        [pendingUser, org],
      );
      await expect(
        runPlatformRoleCommand(
          admin,
          {
            action: "grant",
            email: pendingEmail,
            org: slug,
            role: "platform_ops",
            ticket: "CHG-p",
          },
          () => {},
        ),
      ).rejects.toThrow(/pending, not active/);
      await expect(
        runPlatformRoleCommand(
          admin,
          { action: "grant", email, org: "no-such-org", role: "platform_ops", ticket: "CHG-p" },
          () => {},
        ),
      ).rejects.toThrow(/no organization/);

      // Revoke removes the binding (audited), leaves the platform row, and is idempotent.
      await run("revoke", "platform_ops");
      await run("revoke", "platform_ops");
      expect(lines.filter((l) => l.startsWith("revoked:"))).toHaveLength(1);
      expect(lines.filter((l) => l.startsWith("not granted"))).toHaveLength(1);
      expect(await bindings("platform_ops")).toBe(0);
      expect(await audits("delete")).toBe(1);
      expect([...((await reader.read({ orgId: org }, userId))?.roles ?? [])]).not.toContain(
        "platform_ops",
      );

      await handleC.close();
    });

    it("GAP-002: the live enforcer expires idle/absolute sessions and stamps activity (chartwarden_app)", async () => {
      const { createDbClient: mkDbT } = await import("@chartwarden/db");
      const { createDbSessionTimeoutEnforcer } = await import("@chartwarden/auth");
      const handleT = mkDbT({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      const enforcer = createDbSessionTimeoutEnforcer(handleT.db as never);
      const userId = (
        await admin.query(
          `INSERT INTO "user" (email,name) VALUES ($1,'Timeout User') RETURNING id`,
          [`to${Date.now()}@example.test`],
        )
      ).rows[0].id as string;
      const mint = async (id: string, createdAgo: string, activityAgo: string | null) =>
        admin.query(
          `INSERT INTO session (id,user_id,token,expires_at,created_at,last_activity_at)
           VALUES ($1,$2,$1,now() + interval '3 days',now() - $3::interval,
                   CASE WHEN $4::text IS NULL THEN NULL ELSE now() - $4::interval END)`,
          [id, userId, createdAgo, activityAgo],
        );
      const exists = async (id: string) =>
        (await admin.query("SELECT 1 FROM session WHERE id = $1", [id])).rowCount === 1;

      await mint("gap002-idle", "2 hours", "16 minutes");
      await mint("gap002-absolute", "8 hours 5 minutes", "1 minute");
      await mint("gap002-live", "1 hour", "5 minutes");

      expect(await enforcer.enforce("gap002-idle")).toBe("expired_idle");
      expect(await exists("gap002-idle")).toBe(false); // terminal: the row is gone
      expect(await enforcer.enforce("gap002-absolute")).toBe("expired_absolute");
      expect(await exists("gap002-absolute")).toBe(false);

      expect(await enforcer.enforce("gap002-live")).toBe("active");
      const touched = await admin.query(
        "SELECT now() - last_activity_at < interval '30 seconds' AS fresh FROM session WHERE id = $1",
        ["gap002-live"],
      );
      expect(touched.rows[0].fresh).toBe(true);
      expect(await enforcer.enforce("gap002-gone")).toBe("revoked");

      await admin.query("DELETE FROM session WHERE id = 'gap002-live'");
      await handleT.close();
    });

    it("GAP-009: closed registration — sign-up needs an invite token that names a pending invitation for that email (as chartwarden_app)", async () => {
      const { createDbClient: mkDbS } = await import("@chartwarden/db");
      const { createIdentityAuth, INVITE_TOKEN_HEADER } = await import("@chartwarden/auth");
      const { createHash } = await import("node:crypto");
      const handleS = mkDbS({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      const strict = createIdentityAuth(handleS.db as never, { requireInviteForSignUp: true });
      const open = createIdentityAuth(handleS.db as never, { requireInviteForSignUp: false });

      const stamp = `${Date.now()}`;
      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'SU','SU') RETURNING id",
          [`gap009-${stamp}`],
        )
      ).rows[0].id as string;
      const inviter = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'Inviter') RETURNING id`, [
          `gap009-inviter-${stamp}@example.test`,
        ])
      ).rows[0].id as string;
      const hash = (t: string) => createHash("sha256").update(t).digest("hex");
      const invite = async (email: string, token: string, status: string, expires: string) =>
        admin.query(
          `INSERT INTO organization_invitation (organization_id,email,token_hash,status,inviter_id,expires_at)
           VALUES ($1,$2,$3,$4,$5, now() + $6::interval)`,
          [org, email, hash(token), status, inviter, expires],
        );
      const password = "correct-horse-battery-staple-9";
      const signUp = (a: any, email: string, token?: string) =>
        a.api.signUpEmail({
          body: { email, password, name: "Invitee" },
          headers: new Headers(token ? { [INVITE_TOKEN_HEADER]: token } : {}),
        });
      const exists = async (email: string) =>
        (await admin.query(`SELECT 1 FROM "user" WHERE email=$1`, [email])).rowCount === 1;

      const good = `gap009-good-${stamp}@example.test`;
      await invite(good, `tok-good-${stamp}`, "pending", "1 day");
      await invite(`gap009-used-${stamp}@example.test`, `tok-used-${stamp}`, "accepted", "1 day");
      await invite(`gap009-old-${stamp}@example.test`, `tok-old-${stamp}`, "pending", "-1 hour");

      // Refused, every way, with the SAME error (no oracle) and no user row created.
      const refusals: [string, string, string | undefined][] = [
        ["no token", `gap009-a-${stamp}@example.test`, undefined],
        ["unknown token", `gap009-b-${stamp}@example.test`, "no-such-token"],
        ["token issued to another email", `gap009-c-${stamp}@example.test`, `tok-good-${stamp}`],
        ["accepted invitation", `gap009-used-${stamp}@example.test`, `tok-used-${stamp}`],
        ["expired invitation", `gap009-old-${stamp}@example.test`, `tok-old-${stamp}`],
      ];
      for (const [label, email, token] of refusals) {
        await expect(signUp(strict, email, token), label).rejects.toThrow(/INVITE_REQUIRED/);
        expect(await exists(email), `${label}: no account`).toBe(false);
      }

      // The matching token (email compared case-insensitively) creates the account.
      await signUp(strict, good.toUpperCase(), `tok-good-${stamp}`);
      expect(await exists(good)).toBe(true);
      // Sign-up does not consume the one-time token: accept still can.
      expect(
        (
          await admin.query(`SELECT status FROM organization_invitation WHERE token_hash=$1`, [
            hash(`tok-good-${stamp}`),
          ])
        ).rows[0].status,
      ).toBe("pending");

      // Dev/test mode (flag off): the seeds' header-less sign-up keeps working.
      const devEmail = `gap009-dev-${stamp}@example.test`;
      await signUp(open, devEmail);
      expect(await exists(devEmail)).toBe(true);
      await handleS.close();
    });

    it("GAP-001: a deactivated or suspended user cannot sign in, and a surviving session is revoked on use", async () => {
      const { createDbClient: mkDbD } = await import("@chartwarden/db");
      const { createDbSessionTimeoutEnforcer } = await import("@chartwarden/auth");
      const handleD = mkDbD({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      const enforcer = createDbSessionTimeoutEnforcer(handleD.db as never);
      const email = `inactive${Date.now()}@example.test`;
      const password = "correct-horse-battery-staple-9";
      await auth.api.signUpEmail({ body: { email, password, name: "Inactive User" } });
      const userId = (await admin.query(`SELECT id FROM "user" WHERE email=$1`, [email])).rows[0]
        .id as string;
      const sessionIdOf = async () =>
        (
          await admin.query(
            "SELECT id FROM session WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",
            [userId],
          )
        ).rows[0]?.id as string | undefined;
      const surviving = (await sessionIdOf()) as string;

      for (const status of ["deactivated", "suspended"]) {
        await admin.query(`UPDATE "user" SET status=$2 WHERE id=$1`, [userId, status]);
        const before = Number(
          (await admin.query("SELECT count(*) FROM session WHERE user_id=$1", [userId])).rows[0]
            .count,
        );
        await expect(auth.api.signInEmail({ body: { email, password } })).rejects.toThrow(
          /USER_INACTIVE/,
        );
        const after = Number(
          (await admin.query("SELECT count(*) FROM session WHERE user_id=$1", [userId])).rows[0]
            .count,
        );
        expect(after).toBe(before); // no session row was minted
      }
      // A session minted before the deactivation (here: the sign-up session) is revoked on its next use.
      expect(await enforcer.enforce(surviving)).toBe("revoked");
      expect((await admin.query("SELECT 1 FROM session WHERE id=$1", [surviving])).rowCount).toBe(
        0,
      );

      // Reactivated, the same credentials work again.
      await admin.query(`UPDATE "user" SET status='active' WHERE id=$1`, [userId]);
      await expect(auth.api.signInEmail({ body: { email, password } })).resolves.toBeTruthy();
      expect(await enforcer.enforce((await sessionIdOf()) as string)).toBe("active");
      await handleD.close();
    });

    it("M3 RBAC: the live RoleStore lists the org's catalog (templates + own roles) with permission keys", async () => {
      const { createDbClient: mkDb5 } = await import("@chartwarden/db");
      const { createDbRoleStore } = await import("../src/modules/03-authorization/role-store");
      const handle5 = mkDb5({ connectionString: DB_URL as string });
      // Under the RLS-enforced chartwarden_app role: this exercises the 0025 policy fix (templates org_id
      // NULL must stay readable) AND real org-scoping of the catalog — not the superuser bypass.
      const store = createDbRoleStore(asTenantRole(handle5.db) as never);

      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'RS','RS') RETURNING id",
          [`rs-${Date.now()}`],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO permission (key,resource,action,category) VALUES ('role.read','role','read','admin') ON CONFLICT (key) DO NOTHING",
      );
      // A platform template (org_id NULL, system_default) and this org's own custom role.
      const tmpl = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,system_default,enabled) VALUES (NULL,$1,'Nurse Template','clinical_staff',true,true) RETURNING id",
          [`rs-tmpl-${Date.now()}`],
        )
      ).rows[0].id as string;
      const own = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'rs-custom','Custom RN','clinical_staff',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,'role.read')",
        [org, own],
      );

      const roles = await store.listForOrg(org);
      const byId = new Map(roles.map((r) => [r.roleId, r]));
      // Template (org_id NULL) visible under chartwarden_app thanks to 0025; org row visible + customized.
      expect(byId.has(tmpl)).toBe(true); // would be FALSE under the pre-0025 org-only read policy
      expect(byId.get(tmpl)?.systemDefault).toBe(true);
      expect(byId.get(tmpl)?.customized).toBe(false);
      expect(byId.get(own)?.customized).toBe(true);
      expect(byId.get(own)?.permissionKeys).toContain("role.read");

      // A different org sees the template but NOT this org's custom role (RLS + the org predicate).
      const other = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'RS2','RS2') RETURNING id",
          [`rs2-${Date.now()}`],
        )
      ).rows[0].id as string;
      const otherRoleIds = (await store.listForOrg(other)).map((r) => r.roleId);
      expect(otherRoleIds).toContain(tmpl);
      expect(otherRoleIds).not.toContain(own);

      await handle5.close();
    });

    it("M2 members: the live repository lists the roster with isAdmin from the M3 org_admin reader", async () => {
      const { createDbClient: mkDb6 } = await import("@chartwarden/db");
      const { createDbAdminMembershipReader } = await import("@chartwarden/auth");
      const { createDbMembershipRepository } = await import(
        "../src/modules/02-identity/membership-repository"
      );
      const handle6 = mkDb6({ connectionString: DB_URL as string });
      // Run the store under the RLS-enforced chartwarden_app role — this is the real test (the live lane
      // connects as a superuser, which would bypass RLS and never exercise org-scoping).
      const tdb = asTenantRole(handle6.db) as never;
      const repo = createDbMembershipRepository(tdb, createDbAdminMembershipReader(tdb));

      const adminEmail = `ma${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const rnEmail = `mr${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const pw = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      await auth.api.signUpEmail({ body: { email: adminEmail, password: pw, name: "Admin" } });
      await auth.api.signUpEmail({ body: { email: rnEmail, password: pw, name: "Nurse" } });
      const adminUser = (await admin.query('SELECT id FROM "user" WHERE email=$1', [adminEmail]))
        .rows[0].id as string;
      const rnUser = (await admin.query('SELECT id FROM "user" WHERE email=$1', [rnEmail])).rows[0]
        .id as string;

      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'MM','Maple Org') RETURNING id",
          [`mm-${Date.now()}`],
        )
      ).rows[0].id as string;
      const adminMem = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [adminUser, org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active')",
        [rnUser, org],
      );
      // Grant the org_admin role to the first membership → it must read back as isAdmin.
      const adminRole = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'org_admin','Org Admin','admin_executive',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
        [org, adminMem, adminRole],
      );

      const { runWithRequestContext } = await import("@chartwarden/tenancy");
      const inOrg = <T>(fn: () => T): T =>
        runWithRequestContext({ organizationId: org, userId: adminUser } as never, fn);

      const roster = await repo.listForOrg(org);
      expect(roster).toHaveLength(2);
      expect(roster.every((m) => m.organizationName === "Maple Org")).toBe(true);
      expect(roster.find((m) => m.membershipId === adminMem)?.isAdmin).toBe(true);
      expect(roster.find((m) => m.userId === rnUser)?.isAdmin).toBe(false);
      expect(await repo.activeAdminCount(org)).toBe(1);

      // ★ RLS proof (the point of running as chartwarden_app): the by-id read is org-scoped. Under the
      // member's own org it resolves; under a DIFFERENT org's ambient context RLS denies it → null.
      // With the pre-#47 bare `WHERE id=…` read this would have LEAKED the row across tenants.
      const otherOrg = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'MM2','Other Org') RETURNING id",
          [`mm2-${Date.now()}`],
        )
      ).rows[0].id as string;
      expect((await inOrg(() => repo.get(adminMem)))?.membershipId).toBe(adminMem);
      const crossOrg = <T>(fn: () => T): T =>
        runWithRequestContext({ organizationId: otherOrg, userId: adminUser } as never, fn);
      expect(await crossOrg(() => repo.get(adminMem))).toBeNull();

      // A status change persists and the roster reflects it (get()/setStatus() resolve by id under the
      // ambient request org, so they're wrapped here).
      await inOrg(() => repo.setStatus(adminMem, "suspended"));
      expect((await inOrg(() => repo.get(adminMem)))?.status).toBe("suspended");
      expect(await repo.activeAdminCount(org)).toBe(0); // suspended admin no longer counts

      await handle6.close();
    });

    it("M3 MembershipRoleStore: assign/list/revoke role grants, RLS-scoped (chartwarden_app)", async () => {
      const { createDbClient: mkDb7 } = await import("@chartwarden/db");
      const { createDbMembershipRoleStore } = await import(
        "../src/modules/03-authorization/membership-role-store"
      );
      const { runWithRequestContext } = await import("@chartwarden/tenancy");
      const handle7 = mkDb7({ connectionString: DB_URL as string });
      const store = createDbMembershipRoleStore(asTenantRole(handle7.db) as never);

      const email = `gr${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      await auth.api.signUpEmail({
        body: {
          email,
          password: `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`,
          name: "Grantee",
        },
      });
      const userId = (await admin.query('SELECT id FROM "user" WHERE email=$1', [email])).rows[0]
        .id as string;
      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'GR','GR') RETURNING id",
          [`gr-${Date.now()}`],
        )
      ).rows[0].id as string;
      const otherOrg = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'GR2','GR2') RETURNING id",
          [`gr2-${Date.now()}`],
        )
      ).rows[0].id as string;
      const membership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [userId, org],
        )
      ).rows[0].id as string;
      const role = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'gr-rn','RN','clinical_staff',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;

      const inOrg = <T>(fn: () => T): T =>
        runWithRequestContext({ organizationId: org, userId } as never, fn);
      const inOther = <T>(fn: () => T): T =>
        runWithRequestContext({ organizationId: otherOrg, userId } as never, fn);

      // assign carries the org explicitly; the grant reads back under the org's ambient context.
      const grant = await store.assign({
        organizationId: org,
        membershipId: membership,
        roleId: role,
        roleKey: "gr-rn",
        grantedByUserId: userId,
      });
      expect(grant.roleKey).toBe("gr-rn");
      expect((await inOrg(() => store.listForMembership(membership))).map((g) => g.roleId)).toEqual(
        [role],
      );

      // RLS: the grant is NOT visible under a different org's ambient context.
      expect(await inOther(() => store.listForMembership(membership))).toEqual([]);

      // revoke removes it (and reports whether it existed).
      expect(await inOrg(() => store.revoke(membership, role))).toBe(true);
      expect(await inOrg(() => store.listForMembership(membership))).toEqual([]);
      expect(await inOrg(() => store.revoke(membership, role))).toBe(false); // already gone

      await handle7.close();
    });

    it("M4 Audit: the live AuditQuery searches/filters the org's audit_event log, RLS-scoped (chartwarden_app)", async () => {
      const { createDbClient: mkDb8 } = await import("@chartwarden/db");
      const { createDbAuditQuery } = await import("@chartwarden/audit");
      const handle8 = mkDb8({ connectionString: DB_URL as string });
      const query = createDbAuditQuery(asTenantRole(handle8.db) as never);

      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'AU','AU') RETURNING id",
          [`au-${Date.now()}`],
        )
      ).rows[0].id as string;
      const otherOrg = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'AU2','AU2') RETURNING id",
          [`au2-${Date.now()}`],
        )
      ).rows[0].id as string;
      const patientId = crypto.randomUUID();
      const ins = (
        orgId: string,
        eventType: string,
        resourceKind: string,
        resourceId: string | null,
        context: object,
      ) =>
        admin.query(
          "INSERT INTO audit_event (organization_id,actor_kind,event_type,resource_kind,resource_id,correlation_id,outcome,context) VALUES ($1,'user',$2,$3,$4,$5,'success',$6::jsonb)",
          [
            orgId,
            eventType,
            resourceKind,
            resourceId,
            `c-${Math.random().toString(36).slice(2)}`,
            JSON.stringify(context),
          ],
        );
      await ins(org, "patient.viewed", "patient", patientId, { patientId, fields: ["name"] }); // access + touch
      await ins(org, "role.updated", "role", null, {}); // neither access nor patient-touch
      await ins(org, "patient.viewed", "patient", crypto.randomUUID(), {}); // access, other patient
      await ins(otherOrg, "patient.viewed", "patient", patientId, { patientId }); // different org — must NOT leak

      // searchEvents: the org's events (RLS hides otherOrg's), newest-first. The org-creation audit
      // trigger also writes a row for this org, so assert containment + org-scoping, not an exact count.
      const all = await query.searchEvents(org, {});
      expect(all.items.length).toBeGreaterThanOrEqual(3);
      expect(all.items.every((e) => e.organizationId === org)).toBe(true);
      const types = all.items.map((e) => e.eventType);
      expect(types).toContain("role.updated");
      expect(types.filter((t) => t === "patient.viewed")).toHaveLength(2);

      // patientId filter → only events touching that patient.
      const touching = await query.searchEvents(org, { patientId });
      expect(touching.items.map((e) => e.eventType)).toEqual(["patient.viewed"]);

      // patientAccess → access events touching the patient (the role.updated is excluded).
      const access = await query.patientAccess(org, patientId, {});
      expect(access.items).toHaveLength(1);
      expect(access.items[0]?.fields).toEqual(["name"]);

      // RLS: another org sees none of this org's events.
      expect(
        (await query.searchEvents(otherOrg, {})).items.every((e) => e.organizationId === otherOrg),
      ).toBe(true);
      expect((await query.searchEvents(otherOrg, { patientId })).items).toHaveLength(1); // its own row only

      await handle8.close();
    });

    it("M5 Patient census: the live read service lists/filters/paginates patients, RLS-scoped (chartwarden_app)", async () => {
      const { createDbClient: mkDb9 } = await import("@chartwarden/db");
      const { createDbPatientRouteService } = await import("../src/modules/05-patient/index");
      const handle9 = mkDb9({ connectionString: DB_URL as string });
      const svc = createDbPatientRouteService(asTenantRole(handle9.db) as never, {
        publish: async () => undefined,
      });

      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'PT','PT') RETURNING id",
          [`pt-${Date.now()}`],
        )
      ).rows[0].id as string;
      const otherOrg = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'PT2','PT2') RETURNING id",
          [`pt2-${Date.now()}`],
        )
      ).rows[0].id as string;
      const addP = (orgId: string, mrn: string, first: string, last: string, status: string) =>
        admin.query(
          "INSERT INTO patient (organization_id,mrn,legal_first_name,legal_last_name,dob,sex_assigned_at_birth,status) VALUES ($1,$2,$3,$4,'1990-01-01','M',$5) RETURNING id",
          [orgId, mrn, first, last, status],
        );
      const p3 = (await addP(org, "MRN-S", "Sam", "Smith", "active")).rows[0].id as string;
      await addP(org, "MRN-A", "Al", "Adams", "active");
      await addP(org, "MRN-B", "Bo", "Brown", "prospective");
      await addP(otherOrg, "MRN-O", "Ot", "Other", "active");

      // list: org's patients, ordered by (lastName, firstName, id); RLS hides otherOrg.
      const all = await svc.list(org, {}, null);
      expect(all.items.map((p) => p.lastName)).toEqual(["Adams", "Brown", "Smith"]);
      expect(all.items.every((p) => p.organizationId === org)).toBe(true);

      // q substring (name or MRN); status filter.
      expect((await svc.list(org, { q: "smit" }, null)).items.map((p) => p.mrn)).toEqual(["MRN-S"]);
      expect(
        (await svc.list(org, { status: "active" }, null)).items.map((p) => p.lastName),
      ).toEqual(["Adams", "Smith"]);

      // cursor pagination.
      const page1 = await svc.list(org, { limit: 2 }, null);
      expect(page1.items.map((p) => p.lastName)).toEqual(["Adams", "Brown"]);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await svc.list(org, { limit: 2, cursor: page1.nextCursor as string }, null);
      expect(page2.items.map((p) => p.lastName)).toEqual(["Smith"]);
      expect(page2.nextCursor).toBeNull();

      // getPatient: in-org resolves; a different org's scope returns null (RLS, no leak).
      expect((await svc.getPatient(org, p3))?.mrn).toBe("MRN-S");
      expect(await svc.getPatient(otherOrg, p3)).toBeNull();

      await handle9.close();
    });

    it("TEST-003: a real HTTP sign-in cookie flows through the REAL authenticate hook (not the x-test-user shim) into a mounted route", async () => {
      // Every inject-suite in this repo (orders-routes.test.ts and the whole TASK-050A corpus) proves
      // routing/RBAC/ABAC wiring against a `headerAuth` shim that populates request.context directly
      // from x-test-user/x-test-org headers — a deliberate, explicit stand-in for the real
      // session→context binding (createSessionAuthenticate → getIdentitySession → SessionContextResolver),
      // which until now was NEVER exercised end-to-end over HTTP anywhere in the suite (only via direct,
      // non-HTTP calls to the resolver's dependencies elsewhere in this file). This test wires the exact
      // production composition (mountIdentityRoutes, registerIdentityAuth, createSessionAuthenticate,
      // createSessionContextResolver over createDbSessionContextStore) and drives it with a REAL
      // Better-Auth session cookie obtained via a real HTTP sign-in — no shim, no stub session.
      const { createDbClient: mkDb11 } = await import("@chartwarden/db");
      const {
        getIdentitySession,
        registerIdentityAuth,
        createDbSessionContextStore,
        createDbActorEnrichmentReader,
        createSessionContextResolver,
        createDbAdminMembershipReader,
        registerDbEffectivePermissionResolver,
        resetAuthorizationContract,
        resetRbacEngine,
      } = await import("@chartwarden/auth");
      const { createSessionAuthenticate, buildServer } = await import("../src/bootstrap/index");
      const { mountIdentityRoutes } = await import("../src/modules/02-identity/index");
      const { createDbPatientRouteService, createDrizzleCaseloadStore, registerPatientRoutes } =
        await import("../src/modules/05-patient/index");
      const { registerCaseloadSeam } = await import("../src/modules/05-patient/seams/index");

      resetAuthorizationContract();
      resetRbacEngine();

      // The REAL NOBYPASSRLS `chartwarden_app` — not the suite's superuser DB_URL. Through the superuser every RLS policy
      // is bypassed, which is how `select-organization`'s outbox publish (an `outbox_event` insert under
      // `organization_id = current_setting('app.org_id')::uuid`) could fail in production yet pass here.
      const handle11 = mkDb11({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      registerDbEffectivePermissionResolver(handle11.db as never);

      // Seed a real user, org, membership, role, and the patient.read grant (superuser — RLS bypassed
      // for seeding only, mirrors every other seeding block in this file).
      const email = `sess${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      const password = `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`;
      await auth.api.signUpEmail({ body: { email, password, name: "Real Session User" } });
      const userId = (await admin.query('SELECT id FROM "user" WHERE email = $1', [email])).rows[0]
        .id as string;
      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name,status) VALUES ($1,'SS','SS','active') RETURNING id",
          [`ss-${Date.now()}`],
        )
      ).rows[0].id as string;
      const membership = (
        await admin.query(
          "INSERT INTO membership (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id",
          [userId, org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO permission (key,resource,action,category) VALUES ('patient.read','patient','read','clinical') ON CONFLICT (key) DO NOTHING",
      );
      const role = (
        await admin.query(
          "INSERT INTO role (organization_id,key,name,category,enabled) VALUES ($1,'ss-nurse','Nurse','clinical_staff',true) RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO role_permission (organization_id,role_id,permission_key) VALUES ($1,$2,'patient.read')",
        [org, role],
      );
      await admin.query(
        "INSERT INTO membership_role (organization_id,membership_id,role_id) VALUES ($1,$2,$3)",
        [org, membership, role],
      );
      // One patient so the census route has something to prove org-scoping over, and an OPEN
      // `patient_assignment` putting this nurse on its caseload.
      //
      // F-096 made the assignment load-bearing: the census is now narrowed to the actor's caseload
      // (§7.5's list half), so a `patient.read` holder assigned to nobody correctly sees an EMPTY
      // census. Seeding the assignment keeps this test proving that data reaches the route under a real
      // cookie, and now additionally proves the narrowing resolves through the REAL CaseloadProvider
      // seam rather than through the header shim every other suite uses.
      const patientId = (
        await admin.query(
          "INSERT INTO patient (organization_id,mrn,legal_first_name,legal_last_name,dob,sex_assigned_at_birth,status) VALUES ($1,'MRN-SS','Sess','Ion','1990-01-01','M','active') RETURNING id",
          [org],
        )
      ).rows[0].id as string;
      await admin.query(
        "INSERT INTO patient_assignment (patient_id,organization_id,clinician_user_id,role,assigned_at) VALUES ($1,$2,$3,'primary_rn',CURRENT_DATE)",
        [patientId, org, userId],
      );

      // The exact production wiring (apps/backend/src/index.ts): a live SessionContextResolver over the
      // live SessionContextStore/ActorEnrichmentReader, and the real authenticate hook reading the
      // session snapshot via getIdentitySession (Better Auth), not a header shim.
      const resolver = createSessionContextResolver(
        createDbSessionContextStore(
          handle11.db as never,
          createDbActorEnrichmentReader(handle11.db as never),
        ),
      );
      const authenticate = createSessionAuthenticate({
        organizationStage: liveOrganizationStage,
        noteClosureGate: liveNoteClosureGate,
        getSnapshot: (request) => getIdentitySession(auth, request.raw.headers),
        getResolver: () => resolver,
      });
      const app = buildServer({ db: handle11.db as never, authenticate });
      registerIdentityAuth(app, auth); // mounts /api/auth/* (Better Auth's real HTTP handler)
      // The production composition passes `outbox: m2OutboxPublisher` (`bindCallerModule(txOutboxPublisher, "m2")`),
      // so `select-organization`'s `m2.session.created` publish actually RUNS. Mounting without it made that publish a
      // silent no-op here and hid a 500 that only appeared once the real publisher was bound (see the assertion below).
      const { M2_OUTBOX_EVENTS: _m2Events } = await import("../src/modules/02-identity/index");
      const { buildBootOutboxCatalog: _bootCat, buildTxOutboxPublisher: _txPub } = await import(
        "../src/bootstrap/outbox-persister"
      );
      const _m2Publisher = _txPub(_bootCat([_m2Events]));
      mountIdentityRoutes(
        app,
        handle11.db as never,
        createDbAdminMembershipReader(handle11.db as never),
        {
          outbox: {
            publish: (tx: never, input: never) =>
              _m2Publisher.publish(tx, { ...(input as object), callerModule: "m2" } as never),
          },
        } as never,
      );
      // The census route resolves its §7.5 narrowing set through M5's `CaseloadProvider` seam, exactly
      // as the composition root wires it. Without the registration the seam is the Phase-0 deny-stub,
      // which THROWS, and the route's fail-closed catch would report an empty census — indistinguishable
      // from a caseload that is genuinely empty.
      registerCaseloadSeam({
        store: createDrizzleCaseloadStore(asTenantRole(handle11.db) as never),
      });
      // F-171 (#248) — `registerPatientRoutes` now requires a real `mergePatients` port (the §4.3
      // direct-merge write path has no in-memory counterpart and is not part of `PatientRouteService`);
      // wired here the same way the composition root does (`mountPatientRoutes`), over a real
      // catalog-validating publisher so a malformed emission would fail this test rather than silently
      // pass. Not exercised by this file's own assertions — the merge mechanism itself is proven live
      // in `m5-patient-merge.live.test.ts`; this wiring only keeps this suite's route mount honest.
      const { M5_OUTBOX_EVENTS, mergePatients: _mergePatients } = await import(
        "../src/modules/05-patient/index"
      );
      const { buildBootOutboxCatalog, buildTxOutboxPublisher } = await import(
        "../src/bootstrap/outbox-persister"
      );
      const mergeOutboxPublisher = buildTxOutboxPublisher(
        buildBootOutboxCatalog([M5_OUTBOX_EVENTS]),
      );
      registerPatientRoutes(app, {
        service: createDbPatientRouteService(asTenantRole(handle11.db) as never, {
          publish: async () => undefined,
        }),
        mergePatients: (input) =>
          _mergePatients(
            asTenantRole(handle11.db) as never,
            {
              publish: (tx, i) => mergeOutboxPublisher.publish(tx, { ...i, callerModule: "m5" }),
            },
            input,
          ),
      });

      // 1. Real HTTP sign-in (not auth.api.signInEmail — the actual /api/auth/sign-in/email endpoint,
      //    via registerIdentityAuth's real Better-Auth-handler bridge) → a real Set-Cookie session token.
      const signIn = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        payload: { email, password },
      });
      expect(signIn.statusCode).toBe(200);
      expect(signIn.cookies.length).toBeGreaterThan(0);
      const cookieHeader = signIn.cookies.map((c) => `${c.name}=${c.value}`).join("; ");

      // 2. Before org selection: a pre-org session reaches the authenticate hook (userId populated) but
      //    has no organizationId yet — /auth/context reports it, and the org-scoped patient route 401s:
      //    `requirePermission` throws UnauthorizedError (not Forbidden) when `context.organizationId` is
      //    absent (require-role.ts) — a pre-org session is treated as not-yet-authenticated for
      //    permission purposes, distinct from "authenticated, org-bound, lacks the grant" (403, proven
      //    below). The x-test-user shim used everywhere else in this repo cannot express the pre-org
      //    state at all (it sets userId/organizationId atomically from the same headers).
      const preOrg = await app.inject({
        method: "GET",
        url: "/api/v1/auth/context",
        headers: { cookie: cookieHeader },
      });
      expect(preOrg.statusCode).toBe(200);
      expect(preOrg.json().userId).toBe(userId);
      expect(preOrg.json().organizationId).toBeNull();
      // The pre-org picker is a deliberately narrow RLS path: it may reveal this user's own
      // membership + organization name, but no arbitrary tenant data. This is the exact query a
      // newly signed-in browser (and the demo seed) needs before it can bind an organization.
      const memberships = await app.inject({
        method: "GET",
        url: "/api/v1/auth/memberships",
        headers: { cookie: cookieHeader },
      });
      expect(memberships.statusCode).toBe(200);
      expect(memberships.json().memberships).toEqual(
        expect.arrayContaining([expect.objectContaining({ organizationId: org })]),
      );
      // Browser and native cookie mutations share the double-submit CSRF guard. Exercise the explicit
      // authenticated bootstrap used by native clients: its body token must equal the staged cookie.
      const csrfBootstrap = await app.inject({
        method: "GET",
        url: "/api/v1/auth/csrf",
        headers: { cookie: cookieHeader },
      });
      expect(csrfBootstrap.statusCode).toBe(200);
      const csrfToken = csrfBootstrap.json().token as string;
      expect(
        csrfBootstrap.cookies.find((cookie) => cookie.name === "chartwarden_csrf")?.value ??
          signIn.cookies.find((cookie) => cookie.name === "chartwarden_csrf")?.value ??
          preOrg.cookies.find((cookie) => cookie.name === "chartwarden_csrf")?.value,
      ).toBe(csrfToken);
      expect(csrfToken).toBeTruthy();
      if (!csrfToken) throw new Error("the browser-auth flow did not mint a CSRF cookie");
      const authenticatedCookieHeader = cookieHeader.includes("chartwarden_csrf=")
        ? cookieHeader
        : `${cookieHeader}; chartwarden_csrf=${csrfToken}`;
      const preOrgCensus = await app.inject({
        method: "GET",
        url: "/api/v1/patients",
        headers: { cookie: cookieHeader },
      });
      expect(preOrgCensus.statusCode).toBe(401); // no org bound yet → requirePermission's UnauthorizedError

      // 3. select-organization (the real M2 route, real SessionWriter) binds the Better Auth session row
      //    — the exact write the authenticate hook's getIdentitySession reads back on every subsequent
      //    request via the SAME cookie (no new session, no re-login).
      const select = await app.inject({
        method: "POST",
        url: "/api/v1/auth/select-organization",
        headers: { cookie: authenticatedCookieHeader, "x-csrf-token": csrfToken },
        payload: { organizationId: org },
      });
      expect(select.statusCode).toBe(200);
      expect(select.json().activeOrganizationId).toBe(org);
      // The event lands, keyed on the org the session was JUST bound to (the request context carried no org
      // when the handler started — the publish must open its transaction for the org being bound).
      const sessionCreated = await admin.query(
        "SELECT organization_id, payload FROM outbox_event WHERE event_type = 'm2.session.created' AND organization_id = $1",
        [org],
      );
      expect(sessionCreated.rows).toHaveLength(1);

      // 4. The SAME cookie now resolves the real, DB-backed org+role+permission chain end-to-end over
      //    HTTP: /auth/context reports the real membershipId/roles, and the patient census route — real
      //    RBAC (`requirePermission("patient.read")`) resolved via the LIVE effective-permission store,
      //    real RLS-scoped Drizzle read — returns exactly this org's one seeded patient.
      const postOrg = await app.inject({
        method: "GET",
        url: "/api/v1/auth/context",
        headers: { cookie: cookieHeader },
      });
      expect(postOrg.statusCode).toBe(200);
      expect(postOrg.json().organizationId).toBe(org);
      expect(postOrg.json().membershipId).toBe(membership);
      expect(postOrg.json().roles).toEqual(["ss-nurse"]);

      const census = await app.inject({
        method: "GET",
        url: "/api/v1/patients",
        headers: { cookie: cookieHeader },
      });
      expect(census.statusCode).toBe(200);
      expect(census.json().items).toHaveLength(1);
      expect(census.json().items[0].mrn).toBe("MRN-SS");

      // 5. A request with NO cookie at all stays anonymous — org-scoped routes still 403/401, proving
      //    the real hook does not leak the previous request's resolved context across requests.
      const anon = await app.inject({ method: "GET", url: "/api/v1/patients" });
      expect(anon.statusCode).toBe(401);

      resetAuthorizationContract();
      resetRbacEngine();
      await handle11.close();
    });

    it("M5 admission: admit inserts a patient (appears in census) and §7.1 MBI dedup hard-blocks (chartwarden_app)", async () => {
      const { createDbClient: mkDb10 } = await import("@chartwarden/db");
      const { createDbPatientRouteService } = await import("../src/modules/05-patient/index");
      const handle10 = mkDb10({ connectionString: DB_URL as string });
      const svc = createDbPatientRouteService(asTenantRole(handle10.db) as never, {
        publish: async () => undefined,
      });
      const org = (
        await admin.query(
          "INSERT INTO organization (slug,legal_name,display_name) VALUES ($1,'AD','AD') RETURNING id",
          [`ad-${Date.now()}`],
        )
      ).rows[0].id as string;
      // The patient audit trigger attributes app.user_id (set from the admit actor) — must be a real
      // user uuid (audit_event.actor_user_id FKs users.id), as the authenticated route would pass.
      const actorEmail = `adm${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
      await auth.api.signUpEmail({
        body: {
          email: actorEmail,
          password: `Wx9$${Math.random().toString(36).slice(2)}${Date.now()}Qz!`,
          name: "Admitter",
        },
      });
      const actor = (await admin.query('SELECT id FROM "user" WHERE email=$1', [actorEmail]))
        .rows[0].id as string;

      // admit → created; the new patient shows up in the real census.
      const a = await svc.admit(
        org,
        {
          lastName: "Nguyen",
          firstName: "Mai",
          dob: "1985-03-04",
          administrativeSex: "F",
          mbi: "1EG4TE5MK73",
        },
        actor,
      );
      expect(a.outcome).toBe("created");
      const census = await svc.list(org, {}, null);
      expect(census.items.map((p) => p.lastName)).toContain("Nguyen");

      // §7.1: a second admit with the SAME MBI hard-blocks on the deterministic mbi rule (→ 409).
      const dup = await svc.admit(
        org,
        {
          lastName: "Different",
          firstName: "Name",
          dob: "1990-09-09",
          administrativeSex: "M",
          mbi: "1EG4TE5MK73",
        },
        actor,
      );
      expect(dup.outcome).toBe("hard_block");
      if (dup.outcome === "hard_block") {
        expect(dup.matchedOn).toBe("mbi");
        expect(dup.existingPatientId).toBe((a as { patientId: string }).patientId);
      }

      // bypassMatchReview skips the matcher → always creates.
      const b = await svc.admit(
        org,
        {
          lastName: "Solo",
          firstName: "Han",
          dob: "1977-07-07",
          administrativeSex: "M",
          bypassMatchReview: true,
        },
        actor,
      );
      expect(b.outcome).toBe("created");
      expect((await svc.list(org, {}, null)).items.map((p) => p.lastName).sort()).toEqual([
        "Nguyen",
        "Solo",
      ]);

      // §7.4 address + §7.7 amendment lifecycle (real writes under RLS).
      const patientId = (a as { patientId: string }).patientId;
      const addr = await svc.addAddress(
        org,
        patientId,
        { line1: "1 Elm St", city: "Portland", state: "OR", postalCode: "97201", isPrimary: true },
        actor,
      );
      expect(addr.cascadeEmitted).toBe("m5.patient.address_changed");
      // §3.3 list shows the current row; §7.4/D5 a new primary rotates atomically (the partial unique
      // index `is_primary && effective_to IS NULL` would reject a second open primary if rotation broke).
      const afterFirst = await svc.listAddresses(org, patientId);
      expect(afterFirst).toHaveLength(1);
      expect(afterFirst![0]!.current).toBe(true);
      expect(afterFirst![0]!.isPrimary).toBe(true);
      await svc.addAddress(
        org,
        patientId,
        { line1: "2 Oak Ave", city: "Salem", state: "OR", postalCode: "97301", isPrimary: true },
        actor,
      );
      const afterRotate = await svc.listAddresses(org, patientId);
      expect(afterRotate).toHaveLength(2); // append-only: prior primary kept as history
      expect(afterRotate!.filter((r) => r.current && r.isPrimary)).toHaveLength(1); // exactly one open primary
      expect(afterRotate!.find((r) => r.line1 === "2 Oak Ave")!.current).toBe(true);
      expect(afterRotate!.find((r) => r.line1 === "1 Elm St")!.effectiveTo).not.toBeNull();
      const amd = await svc.submitAmendment(
        org,
        patientId,
        {
          scope: "demographic",
          rationale: "name correction",
          requestedChange: { fieldPath: "legalLastName", requestedValue: "Correctedname" },
        },
        actor,
      );
      expect(amd.status).toBe("pending");
      expect(new Date(amd.slaDueAt).getTime()).toBeGreaterThan(Date.now()); // ~received + 60d
      // a denial requires a reason; an accept transitions to accepted.
      await expect(svc.decideAmendment(org, amd.id, { accept: false }, actor)).rejects.toThrow();
      expect((await svc.decideAmendment(org, amd.id, { accept: true }, actor)).status).toBe(
        "accepted",
      );

      // GAP-006 — the portal submit lands as a real M5 row (60-day clock started), and the requester's
      // own list returns it — portal-origin rows only, never the staff-submitted amendment above.
      const { createDbPortalAmendmentIntake } = await import("../src/modules/05-patient/index");
      const intake = createDbPortalAmendmentIntake(asTenantRole(handle10.db) as never);
      const portalReq = await intake.submit({
        organizationId: org,
        patientId,
        requestedByUserId: actor,
        portalAccountId: crypto.randomUUID(),
        targetKind: "patient_demographic",
        targetRef: "dateOfBirth",
        requestedChange: "Date of birth should be 1960-01-01",
      });
      expect(portalReq.status).toBe("pending");
      expect(new Date(portalReq.slaDueAt).getTime()).toBeGreaterThan(Date.now());
      const mine = await intake.listOwn({
        organizationId: org,
        patientId,
        requestedByUserId: actor,
      });
      expect(mine.map((r) => r.id)).toEqual([portalReq.id]);
      expect(mine[0]).toMatchObject({
        targetKind: "patient_demographic",
        targetRef: "dateOfBirth",
      });
      expect(
        await intake.listOwn({
          organizationId: org,
          patientId,
          requestedByUserId: crypto.randomUUID(),
        }),
      ).toEqual([]);

      // GAP-006 dedupe (0323) — a resubmit under a new key returns the OPEN request, never a second one.
      // Two CONCURRENT submits of the same change (whitespace differs) as chartwarden_app → exactly one row.
      const sameChange = {
        organizationId: org,
        patientId,
        requestedByUserId: actor,
        portalAccountId: crypto.randomUUID(),
        targetKind: "patient_demographic" as const,
        targetRef: "legalName",
        requestedChange: "Legal name is Jane Q. Nguyen",
      };
      const [r1, r2] = await Promise.all([
        intake.submit(sameChange),
        intake.submit({ ...sameChange, requestedChange: "  Legal name is   Jane Q.\nNguyen " }),
      ]);
      expect(r2.id).toBe(r1.id);
      const openDupRows = async () =>
        (
          await admin.query(
            `SELECT id FROM patient_amendment_request
              WHERE patient_id = $1 AND status = 'pending'
                AND requested_changes ->> 'targetRef' = 'legalName'`,
            [patientId],
          )
        ).rows;
      expect(await openDupRows()).toHaveLength(1);
      expect((await intake.submit(sameChange)).id).toBe(r1.id); // sequential resubmit too
      // Different text is a different request.
      const other = await intake.submit({
        ...sameChange,
        requestedChange: "Legal name is Jane R. Nguyen",
      });
      expect(other.id).not.toBe(r1.id);
      // Once decided, the same change may be requested again.
      await svc.decideAmendment(org, r1.id, { accept: true }, actor);
      const reopened = await intake.submit(sameChange);
      expect(reopened.id).not.toBe(r1.id);
      expect(reopened.status).toBe("pending");

      await handle10.close();
    });

    it("GAP-002 LOW: a pre-deploy row (7-day expires_at) and a portal session are bounded by policy, not expires_at", async () => {
      const { createDbClient: mkDbP } = await import("@chartwarden/db");
      const { createDbSessionTimeoutEnforcer } = await import("@chartwarden/auth");
      const handleP = mkDbP({
        connectionString: await appRoleConnectionString(admin, DB_URL as string),
      });
      const enforcer = createDbSessionTimeoutEnforcer(handleP.db as never);
      const userId = (
        await admin.query(`INSERT INTO "user" (email,name) VALUES ($1,'Pre Deploy') RETURNING id`, [
          `predeploy${Date.now()}@example.test`,
        ])
      ).rows[0].id as string;
      // Minted 9 h before deploy under Better Auth's old 7-day rolling expiry; migration 0319 then
      // backfilled last_activity_at = now(). Only created_at can bound it — and must.
      await admin.query(
        `INSERT INTO session (id,user_id,token,expires_at,created_at,last_activity_at)
         VALUES ('gap002-predeploy',$1,'gap002-predeploy',now() + interval '6 days',
                 now() - interval '9 hours',now())`,
        [userId],
      );
      // An M31 portal session idle 31 min (portal floor: 30 min) — before this it had no server idle bound.
      await admin.query(
        `INSERT INTO session (id,user_id,token,expires_at,created_at,last_activity_at,session_class,scope)
         VALUES ('gap002-portal',$1,'gap002-portal',now() + interval '3 days',now() - interval '2 hours',
                 now() - interval '31 minutes','caregiver_portal','{"portalAccountId":"acct-predeploy"}')`,
        [userId],
      );
      const exists = async (id: string) =>
        (await admin.query("SELECT 1 FROM session WHERE id = $1", [id])).rowCount === 1;

      expect(await enforcer.enforce("gap002-predeploy")).toBe("expired_absolute");
      expect(await exists("gap002-predeploy")).toBe(false);
      expect(await enforcer.enforce("gap002-portal")).toBe("expired_idle");
      expect(await exists("gap002-portal")).toBe(false);
      await handleP.close();
    });
  },
);

// ── F-030: `session_scope_chk` against a real database ────────────────────────────────────────────
//
// Two findings, both surfaced by EXECUTING this constraint rather than reading it:
//
//  1. The five classes M16/M19/M31's ABAC predicates gate on were not in the `session_class` enum, so
//     no session could ever carry one and every one of those predicates denied unconditionally.
//     Migration 0219 adds them; 0220 teaches the CHECK what scope each requires.
//
//  2. A PRE-EXISTING hole in the same constraint: `scope ? 'patientId'` on a NULL `scope` is NULL, not
//     false, and **a CHECK constraint passes when its expression is NULL**. So the collaborator/funeral
//     branch never bound on a row with no scope at all — an `external_collaborator` session, a one-time
//     magic link whose entire purpose is to be pinned to ONE patient, could be written unpinned. The
//     app-layer mirror (`isSessionScopeValid`) never had the hole, which is why nothing going through
//     the auth layer ever hit it, and why the DB floor being the LOOSER of the two went unnoticed.
//
// This suite is the constraint's only executable proof: `arch:tenancy` and the schema gates read
// migrations as text, and every unit-level test of session scope goes through the app-layer mirror.
describe.skipIf(!DB_URL)("session_scope_chk (F-030) — live", () => {
  const client = () => new Client({ connectionString: DB_URL });
  const USER = "11111111-1111-4111-8111-0000000f0300";

  /** Try one INSERT; resolve to null on success or the constraint name on refusal. */
  async function insertSession(
    db: InstanceType<typeof Client>,
    id: string,
    sessionClass: string,
    scope: string | null,
  ): Promise<string | null> {
    try {
      await db.query(
        `INSERT INTO session(id,user_id,token,expires_at,session_class,scope)
         VALUES ($1,$2,$3, now() + interval '1 hour', $4::session_class, $5::jsonb)`,
        [id, USER, `tok-${id}`, sessionClass, scope],
      );
      return null;
    } catch (err) {
      return (err as { constraint?: string }).constraint ?? "unknown";
    }
  }

  beforeAll(async () => {
    const db = client();
    await db.connect();
    await db.query(
      `INSERT INTO "user"(id,name,email,email_verified) VALUES ($1,'F030','f030@chartwarden.local',true)
       ON CONFLICT (id) DO NOTHING`,
      [USER],
    );
    await db.query("DELETE FROM session WHERE user_id = $1", [USER]);
    await db.end();
  });

  afterAll(async () => {
    const db = client();
    await db.connect();
    await db.query("DELETE FROM session WHERE user_id = $1", [USER]);
    await db.query('DELETE FROM "user" WHERE id = $1', [USER]);
    await db.end();
  });

  it("the enum carries all nine classes, in the order the migrations added them", async () => {
    const db = client();
    await db.connect();
    const { rows } = await db.query<{ labels: string }>(
      `SELECT string_agg(enumlabel, ',' ORDER BY enumsortorder) AS labels
         FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'session_class'`,
    );
    await db.end();
    expect(rows[0]?.labels).toBe(
      "staff,auditor,external_collaborator,funeral_home," +
        "patient_portal,caregiver_portal,bereaved_portal," +
        "external_triage_vendor,external_triage_operator",
    );
  });

  it("refuses a portal session with no portal account", async () => {
    const db = client();
    await db.connect();
    // The mint-then-select flow means the PATIENT is optional; the ACCOUNT never is.
    expect(await insertSession(db, "f030-a", "caregiver_portal", null)).toBe("session_scope_chk");
    expect(await insertSession(db, "f030-b", "patient_portal", '{"patientId":"pt-1"}')).toBe(
      "session_scope_chk",
    );
    await db.end();
  });

  it("accepts a portal session with an account and NO patient — the state between mint and select", async () => {
    const db = client();
    await db.connect();
    expect(
      await insertSession(db, "f030-c", "caregiver_portal", '{"portalAccountId":"acct-1"}'),
    ).toBeNull();
    await db.end();
  });

  it("merges the patient onto the scope without dropping the account (the binder's write)", async () => {
    const db = client();
    await db.connect();
    // `||` is a right-biased jsonb merge. A REPLACING write would drop `portalAccountId`, and the
    // session would 403 on its very next request — the binder's two operations write different keys.
    await db.query(
      `UPDATE session SET scope = COALESCE(scope,'{}'::jsonb) || '{"patientId":"pt-9"}'::jsonb
        WHERE id = 'f030-c'`,
    );
    const { rows } = await db.query<{ scope: Record<string, string> }>(
      "SELECT scope FROM session WHERE id = 'f030-c'",
    );
    await db.end();
    expect(rows[0]?.scope).toEqual({ portalAccountId: "acct-1", patientId: "pt-9" });
  });

  // This assertion INVERTED at migration 0223, and the inversion is the point.
  //
  // 0220 gave the two vendor classes no scope requirement, like `staff`, reasoning that an M19
  // answering-service session is scoped to the organization rather than to a patient. That is true and
  // the conclusion does not follow: a session that is not PATIENT-scoped is not therefore UNSCOPED, and
  // these are VENDOR-scoped. Nothing carried the vendor, so `external_triage_actor` — which compares the
  // SHIFT's `external_actor_id` against the SESSION's — could never admit one. 0223 makes
  // `externalActorId` a requirement of both classes, so a vendor session with no vendor on it is now
  // refused at the database instead of being minted into a permanent refusal.
  it("requires a vendor on a vendor-class session, and nothing on a staff one", async () => {
    const db = client();
    await db.connect();
    expect(await insertSession(db, "f030-d", "external_triage_vendor", null)).toBe(
      "session_scope_chk",
    );
    expect(await insertSession(db, "f030-e", "external_triage_operator", null)).toBe(
      "session_scope_chk",
    );
    // …and accepted WITH it, so 0223 tightened exactly the unscoped case and nothing else.
    expect(
      await insertSession(
        db,
        "f030-d2",
        "external_triage_vendor",
        '{"externalActorId":"vendor-1"}',
      ),
    ).toBeNull();
    expect(
      await insertSession(
        db,
        "f030-e2",
        "external_triage_operator",
        '{"externalActorId":"vendor-1"}',
      ),
    ).toBeNull();
    expect(await insertSession(db, "f030-f", "staff", null)).toBeNull();
    await db.end();
  });

  it("refuses an UNSCOPED collaborator / funeral session — the pre-existing NULL hole", async () => {
    // This is the case that passed before 0220. `NULL ? 'patientId'` is NULL, the other branches are
    // false, `NULL OR false` is NULL, and a CHECK passes on NULL — so the one-patient pin that is the
    // entire point of these two classes was never enforced at the database.
    const db = client();
    await db.connect();
    expect(await insertSession(db, "f030-g", "external_collaborator", null)).toBe(
      "session_scope_chk",
    );
    expect(await insertSession(db, "f030-h", "funeral_home", null)).toBe("session_scope_chk");
    // Still accepted WITH the pin, so the fix tightened exactly the NULL case and nothing else.
    expect(
      await insertSession(db, "f030-i", "external_collaborator", '{"patientId":"pt-2"}'),
    ).toBeNull();
    await db.end();
  });

  it("still refuses an auditor session with no engagement window (branch untouched)", async () => {
    const db = client();
    await db.connect();
    expect(await insertSession(db, "f030-j", "auditor", null)).toBe("session_scope_chk");
    await db.end();
  });
});
