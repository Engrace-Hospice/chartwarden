// apps/backend/src/modules/02-identity — the PRODUCTION MembershipRepository (M2 §3, §6).
//
// The member-roster + lifecycle routes (GET /orgs/:id/members, PATCH/DELETE, accept-invite,
// select-organization) run through an injected MembershipRepository. This is the live Drizzle
// implementation over the M1-owned `membership` table (M2 may read it — dependsOn 1), joined to
// `organization` for the display name, run inside `withOrgContext` so RLS scopes by `app.org_id`.
//
// `isAdmin` (and `activeAdminCount`, for the last-admin lockout guard, §6) is an M3 fact — a membership
// holding an active `org_admin` grant — which M2 must NOT read from M3's tables directly. It comes from
// the injected `AdminMembershipReader` (the M3-owned `createDbAdminMembershipReader`).
import type { DbClient } from "@chartwarden/db";
import { schema } from "@chartwarden/db";
import { escapeLike } from "@chartwarden/shared/like";
import { withOrgContext, withOrgContextFromRequest, withUserContext } from "@chartwarden/tenancy";
import { type AdminMembershipReader, ChartWardenError } from "@chartwarden/types";
import { and, eq, sql } from "drizzle-orm";
import type {
  AccountStatus,
  MembershipRecord,
  MembershipRepository,
  MembershipStatus,
} from "./identity-ports";

// The wrapped user's display name / email / account status come from the M1-owned `user` table, and
// `lastLoginAt` from the most recent M1-owned `session` row — both joined in here (FB-T12). M2 reads
// these (dependsOn 1); they are org-scoped identity, not PHI, and `user`/`session` stay un-RLS'd
// (org context is applied at the app layer), so they read cleanly under chartwarden_app.
const lastLoginExpr = sql<
  Date | string | null
>`(select max(${schema.sessions.createdAt}) from ${schema.sessions} where ${schema.sessions.userId} = ${schema.memberships.userId})`;

const MEMBERSHIP_COLUMNS = {
  membershipId: schema.memberships.id,
  userId: schema.memberships.userId,
  organizationId: schema.memberships.organizationId,
  organizationName: schema.organizations.displayName,
  status: schema.memberships.status,
  defaultLocationIds: schema.memberships.defaultLocationIds,
  displayName: schema.users.name,
  email: schema.users.email,
  username: schema.users.username,
  credentialState: schema.users.credentialState,
  accountStatus: schema.users.status,
  lastLoginAt: lastLoginExpr,
} as const;

interface MembershipDbRow {
  membershipId: string;
  userId: string;
  organizationId: string;
  organizationName: string;
  status: MembershipStatus;
  defaultLocationIds: unknown;
  displayName: string | null;
  email: string | null;
  username: string | null;
  credentialState: "active" | "password_change_required";
  accountStatus: AccountStatus;
  lastLoginAt: Date | string | null;
}

/** Normalize a timestamptz (Date or already-string) to an ISO string, preserving null. */
function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toRecord(row: MembershipDbRow, adminIds: ReadonlySet<string>): MembershipRecord {
  return {
    membershipId: row.membershipId,
    userId: row.userId,
    organizationId: row.organizationId,
    organizationName: row.organizationName,
    status: row.status,
    isAdmin: adminIds.has(row.membershipId),
    defaultLocationIds: Array.isArray(row.defaultLocationIds)
      ? (row.defaultLocationIds as string[])
      : [],
    displayName: row.displayName,
    email: row.email,
    username: row.username,
    credentialState: row.credentialState,
    accountStatus: row.accountStatus,
    lastLoginAt: toIso(row.lastLoginAt),
  };
}

/** Build the live MembershipRepository; `admin` (M3-owned) supplies the `org_admin` membership set. */
const ADMIN_LOCK_MAX_CONCURRENT = 3;

/** Per-org in-process queue tails for `withAdminLock`. */
const adminLockOrgTails = new Map<string, Promise<void>>();

/** Counting semaphore: callers beyond the cap queue (FIFO) instead of each holding a pool connection. */
const adminLockSlots = (() => {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active >= ADMIN_LOCK_MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
      else active++;
      try {
        return await fn();
      } finally {
        const next = waiting.shift();
        if (next) next();
        else active--;
      }
    },
  };
})();

export function createDbMembershipRepository(
  db: DbClient,
  admin: AdminMembershipReader,
): MembershipRepository {
  const ctx = (orgId: string) => ({ organizationId: orgId, userId: "" });

  const selectByOrg = (orgId: string, q?: string) =>
    withOrgContext(db, ctx(orgId), async (tx) => {
      // `q` (Global Search staff facet, FB-T11) narrows by the wrapped user's identity. RLS still
      // scopes the org; the ILIKE is an additional in-org filter (forward-compatible to name/email).
      const needle = q?.trim();
      // `q` matches the wrapped user's identity: name/email (joined), or the user_id (uuid → text,
      // since Postgres has no uuid ILIKE). FB-T11 staff facet, now extended to name/email (FB-T12).
      // `%` and `_` in `q` match themselves (escapeLike), not any text.
      const pattern = needle ? `%${escapeLike(needle)}%` : undefined;
      const where = needle
        ? and(
            eq(schema.memberships.organizationId, orgId),
            sql`(${schema.memberships.userId}::text ILIKE ${pattern}
              OR ${schema.users.name} ILIKE ${pattern}
              OR ${schema.users.email} ILIKE ${pattern}
              OR ${schema.users.username} ILIKE ${pattern})`,
          )
        : eq(schema.memberships.organizationId, orgId);
      const rows = (await tx
        .select(MEMBERSHIP_COLUMNS)
        .from(schema.memberships)
        .innerJoin(
          schema.organizations,
          eq(schema.organizations.id, schema.memberships.organizationId),
        )
        .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
        .where(where)) as MembershipDbRow[];
      const adminIds = await admin.adminMembershipIds(orgId);
      return rows.map((r) => toRecord(r, adminIds));
    });

  // Org-scoped by-id read: runs under the AMBIENT request org (withOrgContextFromRequest), so RLS
  // scopes by app.org_id under the real chartwarden_app role — a bare `WHERE id=…` would return nothing
  // there. The route already requires the membership to be in the caller's org, so scoping to the
  // request org is exactly the intended semantics.
  const oneById = async (membershipId: string): Promise<MembershipRecord | null> =>
    withOrgContextFromRequest(db, async (tx) => {
      const rows = (await tx
        .select(MEMBERSHIP_COLUMNS)
        .from(schema.memberships)
        .innerJoin(
          schema.organizations,
          eq(schema.organizations.id, schema.memberships.organizationId),
        )
        .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
        .where(eq(schema.memberships.id, membershipId))
        .limit(1)) as MembershipDbRow[];
      const row = rows[0];
      if (!row) return null;
      const adminIds = await admin.adminMembershipIds(row.organizationId);
      return toRecord(row, adminIds);
    });

  return {
    listForOrg: (organizationId, q) => selectByOrg(organizationId, q),

    listForUser: async (userId) => {
      // Pre-org-bind (/auth/memberships): the user's memberships ACROSS orgs — there is no single org
      // to scope to, and RLS keys only on app.org_id (ADR-0010 D2). The membership + org rows come
      // from the `m2_list_own_memberships` SECURITY DEFINER function (migration 0231), which returns
      // exactly this user's memberships and their org display names. `user`/`session` are un-RLS'd
      // (see above), so the wrapped identity is read directly. `withUserContext` only stamps audit
      // attribution here; it grants no visibility.
      const rows = await withUserContext(db, { userId }, async (tx) => {
        const result = await tx.execute(
          sql`SELECT membership_id, user_id, organization_id, organization_name, status, default_location_ids
              FROM m2_list_own_memberships(${userId}::uuid)`,
        );
        const own =
          (
            result as unknown as {
              rows?: {
                membership_id: string;
                user_id: string;
                organization_id: string;
                organization_name: string;
                status: MembershipStatus;
                default_location_ids: unknown;
              }[];
            }
          ).rows ?? [];
        if (own.length === 0) return [];
        const [identity] = await tx
          .select({
            displayName: schema.users.name,
            email: schema.users.email,
            username: schema.users.username,
            credentialState: schema.users.credentialState,
            accountStatus: schema.users.status,
            // Explicitly qualified: in this single-table select Drizzle renders bare column names, and
            // an unqualified "id" inside the subquery would bind to session.id, not the user.
            lastLoginAt: sql<
              Date | string | null
            >`(select max(s."created_at") from "session" s where s."user_id" = "user"."id")`,
          })
          .from(schema.users)
          .where(eq(schema.users.id, userId))
          .limit(1);
        if (!identity) return [];
        return own.map(
          (m): MembershipDbRow => ({
            membershipId: m.membership_id,
            userId: m.user_id,
            organizationId: m.organization_id,
            organizationName: m.organization_name,
            status: m.status,
            defaultLocationIds: m.default_location_ids,
            ...identity,
          }),
        );
      });
      // Admin status is per-org; resolve each org's admin set once.
      const orgIds = [...new Set(rows.map((r) => r.organizationId))];
      const adminByOrg = new Map<string, ReadonlySet<string>>();
      for (const orgId of orgIds) adminByOrg.set(orgId, await admin.adminMembershipIds(orgId));
      return rows.map((r) => toRecord(r, adminByOrg.get(r.organizationId) ?? new Set()));
    },

    findActive: async (userId, organizationId) => {
      const all = await selectByOrg(organizationId);
      return all.find((m) => m.userId === userId && m.status === "active") ?? null;
    },

    get: (membershipId) => oneById(membershipId),

    setStatus: async (membershipId, status) => {
      const existing = await oneById(membershipId);
      if (!existing) throw new Error(`membership ${membershipId} not found`);
      await withOrgContext(db, ctx(existing.organizationId), (tx) =>
        tx
          .update(schema.memberships)
          .set({ status })
          .where(eq(schema.memberships.id, membershipId)),
      );
      return { ...existing, status };
    },

    setDefaultScope: async (membershipId, defaultLocationIds) => {
      const existing = await oneById(membershipId);
      if (!existing) throw new Error(`membership ${membershipId} not found`);
      await withOrgContext(db, ctx(existing.organizationId), (tx) =>
        tx
          .update(schema.memberships)
          .set({ defaultLocationIds })
          .where(eq(schema.memberships.id, membershipId)),
      );
      return { ...existing, defaultLocationIds };
    },

    create: async (input) =>
      withOrgContext(db, ctx(input.organizationId), async (tx) => {
        const inserted = (await tx
          .insert(schema.memberships)
          .values({
            userId: input.userId,
            organizationId: input.organizationId,
            status: "active",
            defaultLocationIds: input.defaultLocationIds,
          })
          .returning({ membershipId: schema.memberships.id })) as Array<{ membershipId: string }>;
        return {
          membershipId: inserted[0]!.membershipId,
          userId: input.userId,
          organizationId: input.organizationId,
          organizationName: input.organizationName,
          status: "active" as MembershipStatus,
          isAdmin: false, // a freshly created membership has no role grants yet
          defaultLocationIds: input.defaultLocationIds,
        };
      }),

    // One advisory lock per org, held for the duration of `fn` (count + write). `fn` uses its own
    // connections and commits before the lock releases, so the next waiter counts committed state.
    // ponytail: holds one pool connection while `fn` needs another. At most ADMIN_LOCK_MAX_CONCURRENT run per
    // process (well under the pool size) so holders can always get their second connection, one org holds at most
    // one slot, and the bounded lock_timeout frees a cross-process waiter's connection (55P03 -> retryable 503).
    // Upgrade path: run `fn` on `tx`.
    withAdminLock: (organizationId, fn) => {
      // Same-org callers queue in-process first, so one org holds at most one of the global slots and cannot
      // starve other orgs' admin changes; only distinct orgs compete for ADMIN_LOCK_MAX_CONCURRENT.
      const previous = adminLockOrgTails.get(organizationId) ?? Promise.resolve();
      const run = previous.then(() =>
        adminLockSlots.run(async () => {
          try {
            return await db.transaction(async (tx) => {
              await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
              await tx.execute(
                sql`SELECT pg_advisory_xact_lock(hashtextextended(${`m2:last-admin:${organizationId}`}, 0))`,
              );
              return fn();
            });
          } catch (err) {
            // drizzle wraps the driver error: the SQLSTATE sits on `err` or on `err.cause`.
            const e = err as { code?: string; cause?: { code?: string } } | null;
            if (e?.code === "55P03" || e?.cause?.code === "55P03") {
              throw new ChartWardenError(
                "ADMIN_CHANGE_BUSY",
                "another change to this organization's administrators is in progress; retry shortly",
                503,
              );
            }
            throw err;
          }
        }),
      );
      const tail = run.then(
        () => undefined,
        () => undefined,
      );
      adminLockOrgTails.set(organizationId, tail);
      void tail.then(() => {
        if (adminLockOrgTails.get(organizationId) === tail)
          adminLockOrgTails.delete(organizationId);
      });
      return run;
    },

    activeAdminCount: async (organizationId) => {
      const rows = await selectByOrg(organizationId);
      return rows.filter((m) => m.status === "active" && m.isAdmin).length;
    },

    removeProvisioned: async (membershipId) => {
      const existing = await oneById(membershipId);
      if (!existing) return;
      await withOrgContext(db, ctx(existing.organizationId), (tx) =>
        tx.delete(schema.memberships).where(eq(schema.memberships.id, membershipId)),
      );
    },
  };
}
