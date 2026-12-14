/**
 * The write-audit triggers never copy a credential column into audit_event, proved against a real Postgres trigger.
 *
 * Migrations 1597 (account, session, two_factor) and 1610 (organization_invitation, auditor_magic_link,
 * collaborator_link, tenant_signup_token, delivery_endpoint) replace the value of every credential column with
 * audit_scrub's "<changed>" marker in BOTH images. This suite writes real rows to every one of those tables (insert,
 * update, delete) and reads the resulting audit_event rows back as the superuser: no synthetic canary value may appear in
 * any image, each credential key must hold the marker, and the non-credential columns must survive.
 *
 * Migration 1620 does the same for provider_entity's sealed identifier column; that case writes the rows as the
 * NOBYPASSRLS chartwarden_app role.
 *
 * It also pins the wiring a unit test cannot see: each listed column exists on the real table, the table is bound to the
 * trigger function that scrubs it, and both functions keep their hardened SECURITY DEFINER form.
 *
 * CHARTWARDEN_TEST_DATABASE_URL=postgres://... bun run test:audit:credential-scrub:live
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLiveRoles } from "./_live-roles";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "..");
const MARKER = "<changed>";
const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PROVIDER_ENTITY = "33333333-3333-4333-8333-333333333333";
const PATIENT = "44444444-4444-4444-8444-444444444444";
const MEMBERSHIP = "55555555-5555-4555-8555-555555555555";
const GENERIC = "chartwarden_audit_trigger";
const INVITATION_FN = "audit_phi_write_organization_invitation";
const PROVIDER_ENTITY_FN = "audit_phi_write_provider_entity";
const SEALED_COLUMN = "tax_id_encrypted";
const SEALED_CANARY = "synthetic-sealed-identifier-canary";

interface CredentialCase {
  readonly table: string;
  /** The trigger function that must be bound to the table and scrub `columns`. */
  readonly fn: string;
  /** Every column the trigger replaces with the marker (key present in each image, value never the original). */
  readonly columns: readonly string[];
  /** A column that is not a credential and must survive in the image: [column, expected value]. */
  readonly kept: readonly [string, string];
  /** Insert a row carrying a canary in each credential column; resolves to the row's `id`. */
  readonly insert: (db: Client) => Promise<string>;
  /** Change the credential columns again (a second canary), so the update image has both before and after. */
  readonly update: (db: Client, id: string) => Promise<void>;
}

const CASES: readonly CredentialCase[] = [
  {
    table: "account",
    fn: GENERIC,
    columns: [
      "account_id",
      "password_hash",
      "access_token_encrypted",
      "refresh_token_encrypted",
      "id_token",
      "scope",
    ],
    kept: ["provider_id", "credential"],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO account (user_id, provider_id, account_id, password_hash, access_token_encrypted,
                                refresh_token_encrypted, id_token, scope)
           VALUES ($1,'credential','synthetic-account-canary','synthetic-password-hash-canary',
                   'synthetic-access-canary','synthetic-refresh-canary','synthetic-id-token-canary','synthetic-scope-canary')
           RETURNING id`,
          [USER],
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(
        `UPDATE account SET password_hash='synthetic-password-hash-canary-2', refresh_token_encrypted='synthetic-refresh-canary-2' WHERE id=$1`,
        [id],
      );
    },
  },
  {
    table: "session",
    fn: GENERIC,
    columns: ["token", "ip_address", "user_agent", "scope"],
    kept: ["user_id", USER],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO session (id, user_id, token, expires_at, ip_address, user_agent)
           VALUES ('synthetic-session-id', $1, 'synthetic-session-token-canary', now() + interval '1 day',
                   '192.0.2.7', 'synthetic-agent-canary')
           RETURNING id`,
          [USER],
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(`UPDATE session SET token='synthetic-session-token-canary-2' WHERE id=$1`, [
        id,
      ]);
    },
  },
  {
    table: "two_factor",
    fn: GENERIC,
    columns: ["secret_encrypted", "backup_codes_encrypted"],
    kept: ["user_id", USER],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO two_factor (user_id, secret_encrypted, backup_codes_encrypted)
           VALUES ($1, 'synthetic-totp-secret-canary', '[{"hash":"synthetic-recovery-canary"}]'::jsonb) RETURNING id`,
          [USER],
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(
        `UPDATE two_factor SET secret_encrypted='synthetic-totp-secret-canary-2' WHERE id=$1`,
        [id],
      );
    },
  },
  {
    table: "organization_invitation",
    fn: INVITATION_FN,
    columns: ["token_hash"],
    kept: ["organization_id", ORG],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO organization_invitation (organization_id, email, token_hash, expires_at)
           VALUES ($1, 'invitee@example.test', 'synthetic-invitation-hash-canary', now() + interval '1 day') RETURNING id`,
          [ORG],
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(
        `UPDATE organization_invitation SET token_hash='synthetic-invitation-hash-canary-2' WHERE id=$1`,
        [id],
      );
    },
  },
  {
    table: "auditor_magic_link",
    fn: GENERIC,
    columns: ["token_hash"],
    kept: ["organization_id", ORG],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO auditor_magic_link (organization_id, engagement_id, auditor_email, auditor_name, token_hash,
                                           window_start, expires_at)
           VALUES ($1, gen_random_uuid(), 'auditor@example.test', 'Synthetic Auditor', 'synthetic-magic-link-hash-canary',
                   now(), now() + interval '1 day') RETURNING id`,
          [ORG],
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(
        `UPDATE auditor_magic_link SET token_hash='synthetic-magic-link-hash-canary-2' WHERE id=$1`,
        [id],
      );
    },
  },
  {
    table: "collaborator_link",
    fn: GENERIC,
    columns: ["token_hash"],
    kept: ["kind", "funeral_home"],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO collaborator_link (organization_id, provider_entity_id, patient_id, kind, invited_by_membership_id,
                                          token_hash, expires_at, session_ttl_sec)
           VALUES ($1, $2, $3, 'funeral_home', $4, 'synthetic-collaborator-hash-canary', now() + interval '1 day', 3600)
           RETURNING id`,
          [ORG, PROVIDER_ENTITY, PATIENT, MEMBERSHIP],
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(
        `UPDATE collaborator_link SET token_hash='synthetic-collaborator-hash-canary-2' WHERE id=$1`,
        [id],
      );
    },
  },
  {
    table: "tenant_signup_token",
    fn: GENERIC,
    columns: ["token_hash"],
    kept: ["token_purpose", "signup"],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO tenant_signup_token (tenant_signup_intent_id, token_hash, token_purpose, expires_at)
           VALUES (gen_random_uuid(), 'synthetic-signup-hash-canary', 'signup', now() + interval '1 hour') RETURNING id`,
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(
        `UPDATE tenant_signup_token SET token_hash='synthetic-signup-hash-canary-2' WHERE id=$1`,
        [id],
      );
    },
  },
  {
    table: "delivery_endpoint",
    fn: GENERIC,
    columns: ["verification_token_hash"],
    kept: ["channel", "email"],
    insert: async (db) =>
      (
        await db.query(
          `INSERT INTO delivery_endpoint (user_id, channel, endpoint_value, verification_token_hash)
           VALUES ($1, 'email', 'endpoint@example.test', 'synthetic-verification-hash-canary') RETURNING id`,
          [USER],
        )
      ).rows[0].id,
    update: async (db, id) => {
      await db.query(
        `UPDATE delivery_endpoint SET verification_token_hash='synthetic-verification-hash-canary-2' WHERE id=$1`,
        [id],
      );
    },
  },
];

describe.skipIf(!DB_URL)(
  "Credential columns never enter write-audit images — LIVE Postgres",
  () => {
    let admin: Client;

    async function resetSchema(): Promise<void> {
      await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
      await admin.query("CREATE SCHEMA public");
      await dropLiveRoles(admin);
    }

    async function applyMigrations(): Promise<void> {
      for (const file of readdirSync(MIGRATIONS_DIR)
        .filter((name) => name.endsWith(".sql"))
        .sort())
        await admin.query(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }

    async function auditImages(table: string, id: string) {
      const { rows } = await admin.query(
        `SELECT event_type, before, after FROM audit_event
        WHERE resource_kind = $1 AND COALESCE(after->>'id', before->>'id') = $2
        ORDER BY created_at, id`,
        [table, id],
      );
      return rows as {
        event_type: string;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }[];
    }

    beforeAll(async () => {
      admin = new Client({ connectionString: DB_URL });
      await admin.connect();
      await resetSchema();
      await applyMigrations();
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A')",
        [ORG],
      );
      await admin.query(
        `INSERT INTO "user" (id, email, name) VALUES ($1,'synthetic-user@example.test','Synthetic User')`,
        [USER],
      );
      await admin.query(
        `INSERT INTO provider_entity (id, organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
       VALUES ($1,$2,'123456','Provider A','1234567890','cipher:x','06-30')`,
        [PROVIDER_ENTITY, ORG],
      );
    }, 180_000);

    afterAll(async () => {
      await admin?.end();
    });

    it.each(CASES)(
      "$table: every credential column exists and the table is bound to the trigger that scrubs it",
      async (c) => {
        const columns = await admin.query(
          `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`,
          [c.table],
        );
        const present = new Set(columns.rows.map((r) => r.column_name as string));
        for (const column of c.columns)
          expect(present.has(column), `${c.table}.${column}`).toBe(true);

        const bound = await admin.query(
          `SELECT p.proname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE t.tgrelid = to_regclass(format('public.%I', $1::text)) AND NOT t.tgisinternal AND p.proname ~ 'audit'`,
          [c.table],
        );
        expect(bound.rows.map((r) => r.proname)).toContain(c.fn);
      },
    );

    it.each(CASES)(
      "$table: insert, update and delete images hold the marker, never the credential",
      async (c) => {
        const id = await c.insert(admin);
        await c.update(admin, id);
        await admin.query(`DELETE FROM ${c.table} WHERE id = $1`, [id]);

        const events = await auditImages(c.table, id);

        expect(events.map((e) => e.event_type)).toEqual([
          `${c.table}.insert`,
          `${c.table}.update`,
          `${c.table}.delete`,
        ]);
        const [insert, update, remove] = events as [
          (typeof events)[number],
          (typeof events)[number],
          (typeof events)[number],
        ];
        expect(insert.before).toBeNull();
        expect(update.before).not.toBeNull();
        expect(update.after).not.toBeNull();
        expect(remove.after).toBeNull();
        for (const event of events) {
          expect(JSON.stringify([event.before, event.after])).not.toContain("canary");
          for (const image of [event.before, event.after]) {
            if (image === null) continue;
            for (const column of c.columns)
              expect(image[column], `${event.event_type} ${column}`).toBe(MARKER);
            expect(image[c.kept[0]]).toBe(c.kept[1]);
          }
        }
      },
    );

    it("provider_entity: images written as chartwarden_app hold the marker, never the sealed value", async () => {
      const appDb = new Client({ connectionString: DB_URL });
      await appDb.connect();
      try {
        // The production role: NOBYPASSRLS, so the tenant policy and the audit trigger run exactly as they do in service.
        await appDb.query("SET ROLE chartwarden_app");
        await appDb.query("SELECT set_config('app.org_id', $1, false)", [ORG]);
        await appDb.query("SELECT set_config('app.user_id', $1, false)", [USER]);
        const role = await appDb.query(
          "SELECT r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user",
        );
        expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });

        const inserted = await appDb.query(
          `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, ${SEALED_COLUMN}, fiscal_year_end)
           VALUES ($1,'654321','Provider B','1234567891',$2,'06-30') RETURNING id`,
          [ORG, SEALED_CANARY],
        );
        const id = inserted.rows[0].id as string;
        await appDb.query(
          `UPDATE provider_entity SET ${SEALED_COLUMN} = $2, legal_name = 'Provider B2' WHERE id = $1`,
          [id, `${SEALED_CANARY}-2`],
        );
        await appDb.query("DELETE FROM provider_entity WHERE id = $1", [id]);

        const events = await auditImages("provider_entity", id);

        expect(events.map((e) => e.event_type)).toEqual([
          "provider_entity.insert",
          "provider_entity.update",
          "provider_entity.delete",
        ]);
        const [insert, update, remove] = events as [
          (typeof events)[number],
          (typeof events)[number],
          (typeof events)[number],
        ];
        expect(insert.before).toBeNull();
        expect(update.before).not.toBeNull();
        expect(update.after).not.toBeNull();
        expect(remove.after).toBeNull();
        for (const event of events) {
          expect(JSON.stringify([event.before, event.after])).not.toContain("canary");
          for (const image of [event.before, event.after]) {
            if (image === null) continue;
            expect(image[SEALED_COLUMN], `${event.event_type} ${SEALED_COLUMN}`).toBe(MARKER);
            expect(image.ccn).toBe("654321");
            expect(image.npi).toBe("1234567891");
            expect(image.organization_id).toBe(ORG);
          }
        }
        expect(insert.after?.legal_name).toBe("Provider B");
        expect(update.before?.legal_name).toBe("Provider B");
        expect(update.after?.legal_name).toBe("Provider B2");
      } finally {
        await appDb.end();
      }
    });

    it("keeps the audit functions SECURITY DEFINER, pg_temp last, the per-table ones audit-writer owned", async () => {
      const { rows } = await admin.query(
        `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
        WHERE p.proname = ANY ($1)`,
        [[GENERIC, INVITATION_FN, PROVIDER_ENTITY_FN]],
      );
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row.prosecdef).toBe(true);
        expect(row.proconfig).toEqual(["search_path=pg_catalog, public, pg_temp"]);
      }
      for (const fn of [INVITATION_FN, PROVIDER_ENTITY_FN])
        expect(rows.find((r) => r.proname === fn)?.owner).toBe("chartwarden_audit_writer");
    });

    it("provider_entity is bound to the trigger function that scrubs its sealed column", async () => {
      const bound = await admin.query(
        `SELECT p.proname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE t.tgrelid = to_regclass('public.provider_entity') AND NOT t.tgisinternal AND p.proname ~ 'audit'`,
      );
      expect(bound.rows.map((r) => r.proname)).toEqual([PROVIDER_ENTITY_FN]);
    });
  },
);
