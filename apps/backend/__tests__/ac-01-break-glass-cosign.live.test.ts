/**
 * AC-01 — the break-glass co-signature is a TWO-PERSON control, LIVE Postgres.
 *
 * `BreakGlassStore.cosign(eventId, byUserId)` wrote `status='active', cosigned_by=byUserId`
 * matching on the event id ALONE. Nothing — not the route, not the store, not a constraint —
 * compared the co-signer against the event's `actor_user_id`, so a user holding
 * `breakglass.cosign` could approve their own emergency PHI grant. `breakglass.cosign` is held by
 * several people by construction (it IS the control), and a tenant only sets
 * `breakglass_cosign_required` because it wants the second person.
 *
 * The same id-only match had a second consequence: `status='active'` was set regardless of the
 * CURRENT status, so co-signing a REVOKED event silently resurrected it — and since cosign and
 * revoke share one permission, whoever ended a grant early could also un-end it, with the trail
 * recording a co-signature rather than a revival.
 *
 * Why LIVE and not just the in-memory slice: the fix has two halves that only exist against a real
 * database — the guards are conjuncts in the UPDATE's WHERE (so two concurrent co-signers cannot
 * both pass a read-then-write), and `bge_cosigner_distinct` (migration 0210) is what makes the
 * invariant survive a caller that never runs the store at all. A slice test can prove neither.
 *
 * Everything runs as the NOBYPASSRLS `chartwarden_app` role, so a missing GRANT or policy fails it.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m3:break-glass:live
 * For a local PG without pgvector: also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { runWithRequestContext, withOrgContext } from "@chartwarden/tenancy";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BreakGlassPolicyStore, BreakGlassStore } from "../src/modules/03-authorization/index";
import {
  createDbBreakGlassPolicyStore,
  createDbBreakGlassStore,
} from "../src/modules/03-authorization/index";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;

const ORG_A = "11111111-1111-4111-8111-111111ac0101";
const ORG_B = "11111111-1111-4111-8111-111111ac0102";
const USER_INVOKER = "22222222-2222-4222-8222-222222ac0101";
const USER_COSIGNER = "22222222-2222-4222-8222-222222ac0102";
const USER_OTHER_TENANT = "22222222-2222-4222-8222-222222ac0103";
const TARGET_PATIENT = "33333333-3333-4333-8333-333333ac0101";

describe.skipIf(!DB_URL)("AC-01 break-glass two-person co-signature — LIVE Postgres", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  let store: BreakGlassStore;
  let policy: BreakGlassPolicyStore;

  /** The store's by-id methods read the org/user off the request context (RLS `app.org_id`). */
  const asUser = <T>(userId: string, fn: () => T): T =>
    runWithRequestContext({ organizationId: ORG_A, userId } as never, fn);

  /** Open a glass that is AWAITING a co-signature — the state the control governs. */
  const invokePending = () =>
    store.invoke({
      organizationId: ORG_A,
      actorUserId: USER_INVOKER,
      targetPatientId: TARGET_PATIENT,
      reason: "covering nurse, chest pain emergency",
      cosignRequired: true,
      ttlSeconds: 4 * 3600,
      dailyInvokeCap: 100, // not what these cases are about: keep the cap out of the way
    });

  const statusOf = async (eventId: string): Promise<string> =>
    (await admin.query("SELECT status FROM break_glass_event WHERE id=$1", [eventId])).rows[0]
      ?.status;

  async function applyMigrations() {
    const stripVector = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (stripVector)
        sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "vector".*$/m, "-- (vector stripped)");
      await admin.query(sql);
    }
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES) {
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
    }
    await applyMigrations();

    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,'ac01-a','A','A','active')",
      [ORG_A],
    );
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name,status) VALUES ($1,'ac01-b','B','B','active')",
      [ORG_B],
    );
    await admin.query(
      `INSERT INTO "user" (id,email) VALUES ($1,'inv@ac01.test'),($2,'co@ac01.test'),($3,'other@ac01.test')`,
      [USER_INVOKER, USER_COSIGNER, USER_OTHER_TENANT],
    );

    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    handle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
    store = createDbBreakGlassStore(handle.db);
    policy = createDbBreakGlassPolicyStore(handle.db);
  }, 180_000);

  afterAll(async () => {
    await handle?.close();
    await admin?.end();
  });

  beforeEach(async () => {
    await admin.query("DELETE FROM break_glass_event");
    await admin.query("UPDATE organization SET settings = '{}'::jsonb WHERE id IN ($1,$2)", [
      ORG_A,
      ORG_B,
    ]);
  });

  it("refuses the invoker as their own co-signer, and the grant stays shut", async () => {
    const event = await asUser(USER_INVOKER, invokePending);
    expect(event.status).toBe("cosign_pending");

    await expect(
      asUser(USER_INVOKER, () => Promise.resolve(store.cosign(event.eventId, USER_INVOKER))),
    ).rejects.toMatchObject({ kind: "self_cosign" });

    // The security property: still pending, still no co-signer, and NOT an open grant.
    const row = (
      await admin.query("SELECT status, cosigned_by FROM break_glass_event WHERE id=$1", [
        event.eventId,
      ])
    ).rows[0];
    expect(row.status).toBe("cosign_pending");
    expect(row.cosigned_by).toBeNull();
    const grant = await asUser(USER_INVOKER, () =>
      Promise.resolve(store.findActiveGrant(ORG_A, USER_INVOKER, TARGET_PATIENT, Date.now())),
    );
    expect(grant).toBeNull();
  });

  it("a DISTINCT co-signer opens the grant", async () => {
    const event = await asUser(USER_INVOKER, invokePending);
    const cosigned = await asUser(USER_COSIGNER, () =>
      Promise.resolve(store.cosign(event.eventId, USER_COSIGNER)),
    );
    expect(cosigned.status).toBe("active");

    const row = (
      await admin.query("SELECT cosigned_by FROM break_glass_event WHERE id=$1", [event.eventId])
    ).rows[0];
    expect(row.cosigned_by).toBe(USER_COSIGNER);
    // The §2.2 branch now finds the glass — the co-signature is what opened it.
    const grant = await asUser(USER_INVOKER, () =>
      Promise.resolve(store.findActiveGrant(ORG_A, USER_INVOKER, TARGET_PATIENT, Date.now())),
    );
    expect(grant?.eventId).toBe(event.eventId);
  });

  it("a co-signature cannot resurrect a REVOKED grant", async () => {
    const event = await asUser(USER_INVOKER, invokePending);
    await asUser(USER_COSIGNER, () => Promise.resolve(store.revoke(event.eventId)));
    expect(await statusOf(event.eventId)).toBe("revoked");

    await expect(
      asUser(USER_COSIGNER, () => Promise.resolve(store.cosign(event.eventId, USER_COSIGNER))),
    ).rejects.toMatchObject({ kind: "not_pending" });
    expect(await statusOf(event.eventId)).toBe("revoked");
  });

  it("a second co-signature cannot overwrite the first on an ALREADY-ACTIVE grant", async () => {
    const event = await asUser(USER_INVOKER, invokePending);
    await asUser(USER_COSIGNER, () => Promise.resolve(store.cosign(event.eventId, USER_COSIGNER)));

    await expect(
      asUser(USER_INVOKER, () => Promise.resolve(store.cosign(event.eventId, USER_INVOKER))),
    ).rejects.toMatchObject({ kind: "not_pending" });
    const row = (
      await admin.query("SELECT cosigned_by FROM break_glass_event WHERE id=$1", [event.eventId])
    ).rows[0];
    expect(row.cosigned_by).toBe(USER_COSIGNER); // the original co-signer is who is accountable
  });

  // ── the at-rest half: the constraint holds when the store is bypassed entirely ───────────────
  it("bge_cosigner_distinct rejects a self-cosign written by DIRECT SQL", async () => {
    const event = await asUser(USER_INVOKER, invokePending);
    // No store, no route, no app-layer guard — a backfill or ops script doing the obvious thing.
    await expect(
      admin.query("UPDATE break_glass_event SET status='active', cosigned_by=$2 WHERE id=$1", [
        event.eventId,
        USER_INVOKER,
      ]),
    ).rejects.toMatchObject({ constraint: "bge_cosigner_distinct" });
    expect(await statusOf(event.eventId)).toBe("cosign_pending");
  });

  it("bge_cosigner_distinct still admits a distinct co-signer and an un-cosigned row", async () => {
    const event = await asUser(USER_INVOKER, invokePending);
    await admin.query("UPDATE break_glass_event SET cosigned_by=$2 WHERE id=$1", [
      event.eventId,
      USER_COSIGNER,
    ]);
    await admin.query("UPDATE break_glass_event SET cosigned_by=NULL WHERE id=$1", [event.eventId]);
    expect(await statusOf(event.eventId)).toBe("cosign_pending");
  });

  // ── CW-AC-03 follow-up (#1220): the per-user daily cap, counted and enforced in the database ──────────
  const open = (actor: string, cap: number, organizationId = ORG_A) =>
    Promise.resolve(
      store.invoke({
        organizationId,
        actorUserId: actor,
        targetPatientId: TARGET_PATIENT,
        reason: "covering nurse, chest pain emergency",
        cosignRequired: false,
        ttlSeconds: 3600,
        dailyInvokeCap: cap,
      }),
    );
  const glassCount = async (actor: string): Promise<number> =>
    Number(
      (
        await admin.query("SELECT count(*)::int n FROM break_glass_event WHERE actor_user_id=$1", [
          actor,
        ])
      ).rows[0].n,
    );

  it("refuses the invoke at the cap and counts EVERY status: a revoked grant does not hand the quota back", async () => {
    const first = await open(USER_INVOKER, 2);
    await open(USER_INVOKER, 2);
    await asUser(USER_COSIGNER, () => Promise.resolve(store.revoke(first.eventId)));
    await expect(open(USER_INVOKER, 2)).rejects.toMatchObject({
      name: "BreakGlassCapReachedError",
      cap: 2,
      used: 2,
    });
    expect(await glassCount(USER_INVOKER)).toBe(2); // the refused invoke inserted nothing
  });

  it("concurrent invokes cannot all take the last slot (the count and the insert are one serialized step)", async () => {
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () => open(USER_INVOKER, 1)),
    );
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    const refused = attempts.filter((a) => a.status === "rejected") as PromiseRejectedResult[];
    expect(refused).toHaveLength(7);
    for (const r of refused) expect(r.reason).toMatchObject({ name: "BreakGlassCapReachedError" });
    expect(await glassCount(USER_INVOKER)).toBe(1);
  });

  it("counts a rolling 24 hours on the database clock: 23 hours old still counts, 25 hours old does not", async () => {
    const [event] = [await open(USER_INVOKER, 1)];
    await admin.query("UPDATE break_glass_event SET started_at = now() - interval '23 hours'");
    await expect(open(USER_INVOKER, 1)).rejects.toMatchObject({
      name: "BreakGlassCapReachedError",
    });
    await admin.query(
      "UPDATE break_glass_event SET started_at = now() - interval '25 hours' WHERE id=$1",
      [event.eventId],
    );
    await expect(open(USER_INVOKER, 1)).resolves.toMatchObject({ status: "active" });
  });

  it("each user, and each tenant, counts on their own: one spent allowance does not touch another", async () => {
    await open(USER_INVOKER, 1);
    await expect(open(USER_INVOKER, 1)).rejects.toMatchObject({
      name: "BreakGlassCapReachedError",
    });
    await expect(open(USER_COSIGNER, 1)).resolves.toMatchObject({ status: "active" });
    // The SAME user id, spent in org A, still has its whole allowance in org B: the count is per tenant, so a missing
    // organization scope on the count would refuse this invoke.
    await expect(open(USER_INVOKER, 1, ORG_B)).resolves.toMatchObject({ status: "active" });
    await expect(open(USER_INVOKER, 1, ORG_B)).rejects.toMatchObject({
      name: "BreakGlassCapReachedError",
    });
  });

  describe("the tenant policy store, as chartwarden_app", () => {
    const settingsOf = async (org: string): Promise<Record<string, unknown>> =>
      (await admin.query("SELECT settings FROM organization WHERE id=$1", [org])).rows[0].settings;

    it("reads the registered defaults for a tenant that never set a policy", async () => {
      expect(await policy.get(ORG_A)).toEqual({ cosignRequired: false, dailyInvokeCap: 5 });
    });

    it("writes only the named keys, beside another module's key, and reports the old and new policy", async () => {
      await admin.query(
        `UPDATE organization SET settings = '{"org_timezone":"America/Chicago"}'::jsonb WHERE id=$1`,
        [ORG_A],
      );
      const first = await policy.update(ORG_A, USER_INVOKER, { cosignRequired: true });
      expect(first.before).toEqual({ cosignRequired: false, dailyInvokeCap: 5 });
      expect(first.after).toEqual({ cosignRequired: true, dailyInvokeCap: 5 });
      const second = await policy.update(ORG_A, USER_INVOKER, { dailyInvokeCap: 3 });
      expect(second.before).toEqual({ cosignRequired: true, dailyInvokeCap: 5 });
      expect(second.after).toEqual({ cosignRequired: true, dailyInvokeCap: 3 });
      expect(await settingsOf(ORG_A)).toEqual({
        org_timezone: "America/Chicago", // another module's key is never clobbered
        breakglass_cosign_required: true,
        breakglass_daily_invoke_cap: 3,
      });
      expect(await policy.get(ORG_A)).toEqual({ cosignRequired: true, dailyInvokeCap: 3 });
    });

    it("leaves the old and the new row in the organization write-audit trail", async () => {
      await policy.update(ORG_A, USER_INVOKER, { cosignRequired: true, dailyInvokeCap: 2 });
      const rows = (
        await admin.query(
          `SELECT before->'settings' AS b, after->'settings' AS a FROM audit_event
            WHERE organization_id=$1 AND event_type='organization.update'
              AND after->'settings'->>'breakglass_daily_invoke_cap' = '2'`,
          [ORG_A],
        )
      ).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0].b?.breakglass_daily_invoke_cap).toBeUndefined();
      expect(rows[0].a).toMatchObject({
        breakglass_cosign_required: true,
        breakglass_daily_invoke_cap: 2,
      });
    });

    it("never reaches another tenant: a change under org B leaves org A's row alone, and RLS refuses a direct write across", async () => {
      await policy.update(ORG_A, USER_INVOKER, { dailyInvokeCap: 9 });
      await policy.update(ORG_B, USER_OTHER_TENANT, { cosignRequired: true });
      expect(await policy.get(ORG_A)).toEqual({ cosignRequired: false, dailyInvokeCap: 9 });
      expect(await policy.get(ORG_B)).toEqual({ cosignRequired: true, dailyInvokeCap: 5 });

      const crossed = await withOrgContext(
        handle.db,
        { organizationId: ORG_B, userId: USER_OTHER_TENANT },
        async (tx) =>
          tx.execute(
            sql`UPDATE organization SET settings = '{}'::jsonb WHERE id = ${ORG_A} RETURNING id`,
          ),
      );
      expect(crossed.rowCount).toBe(0); // RLS hides the other tenant's row: the UPDATE matched nothing
      expect(await policy.get(ORG_A)).toEqual({ cosignRequired: false, dailyInvokeCap: 9 });
    });

    it("reads a malformed stored value as that key's registered default: a bad cap is 5 (never 'no cap'), a bad co-sign is off", async () => {
      await admin.query(
        `UPDATE organization SET settings = '{"breakglass_daily_invoke_cap":0,"breakglass_cosign_required":"yes"}'::jsonb WHERE id=$1`,
        [ORG_A],
      );
      expect(await policy.get(ORG_A)).toEqual({ cosignRequired: false, dailyInvokeCap: 5 });
    });
  });
});
