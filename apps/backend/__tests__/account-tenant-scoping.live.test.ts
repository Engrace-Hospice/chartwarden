/**
 * Account tenant scoping across recovery and first mailbox proof, LIVE Postgres as the NOBYPASSRLS
 * `chartwarden_app` role, through a real Better Auth instance.
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://... bun run test:m2:account-scoping:live
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { createIdentityAuth, createIdentityCredentialAdmin } from "@chartwarden/auth";
import { createDbClient } from "@chartwarden/db";
import { registerPlatformJob } from "@chartwarden/tenancy";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildFirstAdminAcceptanceService } from "../src/index";
import {
  createDbCredentialLifecycleStore,
  createUserProvisioningService,
} from "../src/modules/02-identity/credential-lifecycle";
import { createDbUserDirectory } from "../src/modules/02-identity/identity-stores-db";
import { createPortalInviteeUserPort } from "../src/modules/02-identity/portal-invitee-user";
import { createPortalPhiCipher } from "../src/modules/31-portal/portal-crypto";
import { createPortalInvitations } from "../src/modules/31-portal/provisioning/invitations";
import { LIVE_DROP_ROLES, appRoleConnectionString } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ORG_A = "11111111-1111-4111-8111-111111a1c001";
const ORG_B = "11111111-1111-4111-8111-111111b1c001";
const password = () => `Wx9$${crypto.randomUUID()}Qz!`;

describe.skipIf(!DB_URL)("account tenant scoping, LIVE Postgres", () => {
  let admin: Client;
  let app: ReturnType<typeof createDbClient>;
  let platform: ReturnType<typeof createDbClient>;
  let tenantAccountId = "";
  const resetTokens: string[] = [];
  let auth: ReturnType<typeof createIdentityAuth>;
  let credentials: ReturnType<typeof createIdentityCredentialAdmin>;
  let patientId = "";
  let providerEntityId = "";
  const delivered: string[] = [];
  let seq = 0;

  const service = () =>
    createUserProvisioningService({
      credentials,
      lifecycle: createDbCredentialLifecycleStore(app.db, async () => true),
      audit: { insert: () => ({ values: async () => undefined }) },
    } as never);

  const reset = (targetUserId: string, temporaryPassword: string) =>
    service().resetPassword({
      organizationId: ORG_A,
      actorUserId: crypto.randomUUID(),
      targetUserId,
      temporaryPassword,
      auditContext: { organizationId: ORG_A, userId: targetUserId, correlationId: "t" } as never,
    });

  /** A staff identity of org A. */
  async function staff() {
    const n = ++seq;
    const email = `person${n}@scoping.test`;
    const known = password();
    const { userId } = await credentials.provision({
      name: "Pat Person",
      username: `person.${n}`,
      email,
      password: known,
    });
    await admin.query(
      "INSERT INTO membership (user_id, organization_id, status, accepted_at) VALUES ($1,$2,'active',now())",
      [userId, ORG_A],
    );
    return { userId, email, known };
  }

  /** Org B invites the address to its portal; returns the call that accepts the emailed token. */
  async function invite(email: string, users = createPortalInviteeUserPort(app.db)) {
    const key = randomBytes(32);
    const invitations = createPortalInvitations({
      db: app.db,
      cipher: createPortalPhiCipher({
        dekForOrg: async () => ({ version: "v1", key }),
        dekForOrgVersion: async (_org: string, version: string) => ({ version, key }),
      }),
      users,
      consent: {
        governingConsent: async () => ({
          consentRecordId: crypto.randomUUID(),
          consentVersion: "1",
        }),
      },
      site: { siteForPatient: async () => ({ providerEntityId, locationId: null }) },
      delivery: {
        deliver: async (input) => {
          delivered.push(input.token);
          return { inviteUrl: null };
        },
      },
    });
    await invitations.issue({
      organizationId: ORG_B,
      actingUserId: "",
      patientId,
      relationship: "family_caregiver",
      inviteeDisplayName: "Pat Person",
      inviteeEmail: email,
      proposedScopeSet: [],
    });
    const token = delivered.at(-1) as string;
    return () => invitations.accept(token);
  }

  /** Resets the password through the emailed token. */
  async function ownerReset(email: string) {
    const chosen = password();
    await auth.api.requestPasswordReset({
      body: { email, redirectTo: "http://localhost:5173/reset-password" },
    });
    await auth.api.resetPassword({
      body: { newPassword: chosen, token: resetTokens.at(-1) as string },
    });
    return chosen;
  }

  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .filter((cookie) => !/Max-Age=0/i.test(cookie))
      .map((cookie) => cookie.split(";")[0])
      .join("; ");

  /** The auth library's sign-in rows for this person. */
  const pending = async (userId: string) =>
    (await admin.query("SELECT count(*)::int AS n FROM verification WHERE value = $1", [userId]))
      .rows[0].n;

  /** A sign-in with an enrolled authenticator, stopped at the code prompt. */
  async function parkedSignIn() {
    const person = await staff();
    const credential = { email: person.email, password: person.known };
    const first = await auth.api.signInEmail({ body: credential, asResponse: true });
    const headers = { cookie: cookieOf(first) };
    const enabled = await auth.api.enableTwoFactor({ body: { password: person.known }, headers });
    const secret = new URL((enabled as { totpURI: string }).totpURI).searchParams.get("secret");
    const code = () =>
      createOTP(new TextDecoder().decode(base32.decode(secret as string)), {
        digits: 6,
        period: 30,
      }).totp();
    await auth.api.verifyTOTP({ body: { code: await code() }, headers });
    const parked = await auth.api.signInEmail({ body: credential, asResponse: true });
    expect(await parked.json()).toMatchObject({ twoFactorRedirect: true });
    const finish = async () =>
      auth.api.verifyTOTP({
        body: { code: await code() },
        headers: { cookie: cookieOf(parked) },
        asResponse: true,
      });
    return { ...person, finish };
  }

  const seedRow = (userId: string) =>
    admin.query(
      "INSERT INTO verification (id, identifier, value, expires_at) VALUES ($1,$2,$3,now()+interval '1 hour')",
      [crypto.randomUUID(), `trust-device-${crypto.randomUUID()}`, userId],
    );

  const deactivate = (userId: string) =>
    createDbUserDirectory(app.db).deactivateFromOrg({
      userId,
      organizationId: ORG_A,
      reason: "offboarded",
    });

  const state = async (userId: string) =>
    (
      await admin.query(
        `SELECT u.email_verified AS verified, u.credential_state AS credential,
                (SELECT count(*)::int FROM account WHERE user_id = u.id) AS passwords,
                (SELECT count(*)::int FROM passkey WHERE user_id = u.id) AS passkeys,
                (SELECT count(*)::int FROM session WHERE user_id = u.id) AS sessions,
                (SELECT count(*)::int FROM two_factor WHERE user_id = u.id) AS factors
           FROM "user" u WHERE u.id = $1`,
        [userId],
      )
    ).rows[0];

  const addFactors = async (userId: string) => {
    await admin.query(
      "INSERT INTO passkey (user_id, credential_id, public_key) VALUES ($1,$2,'pk')",
      [userId, crypto.randomUUID()],
    );
    await admin.query("INSERT INTO two_factor (user_id, secret_encrypted) VALUES ($1,'x')", [
      userId,
    ]);
  };

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET ??= "test-secret-at-least-32-characters-long-xx";
    process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
    process.env.TWO_FACTOR_ENCRYPTION_KEY ??= "Y2ktMmZhLXRlc3Qta2V5LTAxMjM0NTY3ODlhYmNkZWY=";
    // The breach service is stubbed: an empty range list means "not breached".
    vi.stubGlobal("fetch", async () => new Response(""));
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of LIVE_DROP_ROLES) {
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
      "INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,'sc-a','A','A','active'),($2,'sc-b','B','B','active')",
      [ORG_A, ORG_B],
    );
    providerEntityId = (
      await admin.query(
        "INSERT INTO provider_entity (organization_id, legal_name, ccn, npi, tax_id_encrypted, fiscal_year_end, status) VALUES ($1,'PE','123456','1234567893','x','1231','active') RETURNING id",
        [ORG_B],
      )
    ).rows[0].id;
    patientId = (
      await admin.query(
        "INSERT INTO patient (organization_id,mrn,legal_first_name,legal_last_name,dob,sex_assigned_at_birth,status) VALUES ($1,'SC1','A','B','1990-01-01','M','active') RETURNING id",
        [ORG_B],
      )
    ).rows[0].id;
    tenantAccountId = (
      await admin.query(
        "INSERT INTO tenant_account (organization_id,status,legal_business_name,billing_contact_email,breach_notification_email) VALUES ($1,'onboarding','B','b@scoping.test','b@scoping.test') RETURNING id",
        [ORG_B],
      )
    ).rows[0].id;
    platform = createDbClient({ connectionString: DB_URL as string });
    app = createDbClient({
      connectionString: await appRoleConnectionString(admin, DB_URL as string),
    });
    auth = createIdentityAuth(app.db as never, {
      sendResetPassword: ({ token }: { token: string }) => {
        resetTokens.push(token);
      },
    });
    credentials = createIdentityCredentialAdmin(auth);
  }, 300_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.close();
    await platform?.close();
    await admin?.end();
  });

  it("refuses a recovery when the person also has a portal account at another organization", async () => {
    const person = await staff();
    const accept = await invite(person.email);
    await accept();
    await expect(reset(person.userId, password())).rejects.toMatchObject({
      code: "SHARED_IDENTITY_RESET_RESTRICTED",
    });
  });

  it("first verification of the address starts sign-in afresh and keeps the second factor", async () => {
    const person = await staff();
    await auth.api.signInEmail({ body: { email: person.email, password: person.known } });
    await addFactors(person.userId);
    const accept = await invite(person.email);
    expect((await state(person.userId)).passwords).toBe(1); // issuing changes nothing
    await accept();
    expect(await state(person.userId)).toEqual({
      verified: true,
      passwords: 0,
      passkeys: 0,
      sessions: 0,
      factors: 1,
      credential: "active",
    });
    await expect(
      auth.api.signInEmail({ body: { email: person.email, password: person.known } }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("leaves a verified identity as it is", async () => {
    const person = await staff();
    await admin.query('UPDATE "user" SET email_verified = true WHERE id = $1', [person.userId]);
    await auth.api.signInEmail({ body: { email: person.email, password: person.known } });
    await admin.query(
      "INSERT INTO verification (id, identifier, value, expires_at) VALUES ($1,$1,$2,now()+interval '1 hour')",
      [crypto.randomUUID(), person.userId],
    );
    await (await invite(person.email))();
    expect(await state(person.userId)).toMatchObject({ verified: true, passwords: 1, sessions: 1 });
    expect(await pending(person.userId)).toBe(1);
  });

  it("an admin recovery asks for the address to be verified again", async () => {
    const person = await staff();
    await admin.query('UPDATE "user" SET email_verified = true WHERE id = $1', [person.userId]);
    const temporary = password();
    await reset(person.userId, temporary);
    expect((await state(person.userId)).verified).toBe(false);
    await (await invite(person.email))();
    await expect(
      auth.api.signInEmail({ body: { email: person.email, password: temporary } }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("a recovery refused before the password is stored keeps the address verified", async () => {
    const person = await staff();
    await admin.query('UPDATE "user" SET email_verified = true WHERE id = $1', [person.userId]);
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    try {
      await expect(reset(person.userId, password())).rejects.toBeDefined();
    } finally {
      vi.stubGlobal("fetch", async () => new Response(""));
    }
    expect((await state(person.userId)).verified).toBe(true);
  });

  it("accepting a first-administrator invitation verifies the address and starts sign-in afresh", async () => {
    const email = `person${++seq}@scoping.test`;
    const known = password();
    const { userId } = await credentials.provision({
      name: "Pat Person",
      username: `person.${seq}`,
      email,
      password: known,
    });
    const raw = randomBytes(32).toString("hex");
    await admin.query(
      "INSERT INTO tenant_invitation (organization_id,tenant_account_id,invitee_email,invitee_full_name,token_hash,inviter_membership_id,expires_at) VALUES ($1,$2,$3,'Pat',$4,gen_random_uuid(),now()+interval '1 day')",
      [ORG_B, tenantAccountId, email, createHash("sha256").update(raw).digest("hex")],
    );
    registerPlatformJob("m34.platform_ops");
    await buildFirstAdminAcceptanceService({
      db: app.db,
      platformDb: platform.db,
      auditBypass: async () => undefined,
    } as never).acceptInvitation(raw, {} as never);

    const granted = await admin.query(
      "SELECT 1 FROM membership WHERE user_id = $1 AND organization_id = $2 AND status = 'active'",
      [userId, ORG_B],
    );
    expect(granted.rowCount).toBe(1);
    await expect(auth.api.signInEmail({ body: { email, password: known } })).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it("an emailed reset verifies the address, and a later portal account keeps the password", async () => {
    const person = await staff();
    await addFactors(person.userId);
    const chosen = await ownerReset(person.email);
    expect(await state(person.userId)).toMatchObject({ verified: true, passkeys: 0, factors: 1 });
    await (await invite(person.email))();
    expect(await state(person.userId)).toMatchObject({ passwords: 1 });
    await expect(
      auth.api.signInEmail({ body: { email: person.email, password: chosen } }),
    ).resolves.toBeDefined();
  });

  it("an unanswered portal invitation elsewhere blocks neither recovery nor offboarding", async () => {
    const person = await staff();
    await invite(person.email);
    await expect(reset(person.userId, password())).resolves.toEqual({ sessionsRevoked: true });
    await expect(deactivate(person.userId)).resolves.toBe("deactivated");
  });

  it("offboarding does not deactivate a person who has portal access at another organization", async () => {
    const person = await staff();
    await (await invite(person.email))();
    await expect(deactivate(person.userId)).resolves.toBe("member_elsewhere");
    const { rows } = await admin.query('SELECT status FROM "user" WHERE id = $1', [person.userId]);
    expect(rows[0].status).not.toBe("deactivated");
  });

  it("portal verification ends sign-in steps that were in progress", async () => {
    const person = await parkedSignIn();
    await auth.api.requestPasswordReset({
      body: { email: person.email, redirectTo: "http://localhost:5173/reset-password" },
    });
    const earlierToken = resetTokens.at(-1) as string;
    // A trusted-device row for this person, and one for somebody else who must keep it.
    const bystander = await staff();
    await seedRow(person.userId);
    await seedRow(bystander.userId);
    await (await invite(person.email))();
    expect(await pending(person.userId)).toBe(0);
    expect(await pending(bystander.userId)).toBe(1);
    expect((await person.finish()).status).toBe(401);
    expect(await state(person.userId)).toMatchObject({ sessions: 0, factors: 1 });
    await expect(
      auth.api.resetPassword({ body: { newPassword: password(), token: earlierToken } }),
    ).rejects.toBeDefined();
  });

  it("an emailed reset that verifies the address ends sign-in steps in progress", async () => {
    const person = await parkedSignIn();
    // A trusted-device row for this person, and one for somebody else who must keep it.
    const bystander = await staff();
    await seedRow(person.userId);
    await seedRow(bystander.userId);
    await ownerReset(person.email);
    expect(await pending(person.userId)).toBe(0);
    expect(await pending(bystander.userId)).toBe(1);
    expect((await person.finish()).status).toBe(401);
    expect(await state(person.userId)).toMatchObject({ verified: true, sessions: 0, factors: 1 });
  });

  it("an acceptance whose mailbox claim fails is not consumed", async () => {
    const person = await staff();
    const fail = async () => {
      throw new Error("claim failed");
    };
    const users = {
      ...createPortalInviteeUserPort(app.db),
      claimMailboxInTx: fail,
    };
    const accept = await invite(person.email, users);
    await expect(accept()).rejects.toThrow("claim failed");
    const { rows } = await admin.query(
      "SELECT accepted_at FROM portal_invitation ORDER BY created_at DESC LIMIT 1",
    );
    expect(rows[0].accepted_at).toBeNull();
  });
});
