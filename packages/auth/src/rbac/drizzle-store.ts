// @chartwarden/auth · rbac — the PRODUCTION EffectivePermissionStore (M3 §2.2).
//
// The RBAC engine (resolve.ts) resolves an actor's effective permissions through an injected
// `EffectivePermissionStore` PORT; that file is deliberately db-free. THIS file is the live store the
// engine's TODO pointed at — it runs the §2.2 pipeline query (`membership ⋈ membership_role ⋈ role ⋈
// role_permission` for the actor's active organization) inside `withOrgContext`, so Postgres RLS
// scopes every row by `app.org_id` (defense in depth beneath the explicit org/user predicates). It
// mirrors the M2 db-session-store pattern: a pure seam (resolve.ts) plus a Drizzle store (here) in the
// same leaf. Until this landed, `requirePermission` had no registered resolver and failed closed in
// production; the composition root registers this when a DB client is present, turning real RBAC on.
//
// Expiry/disabled filtering is NOT done here — the store returns raw grants (each with its `expiresAt`)
// and the engine's `resolveEffectivePermissions` drops disabled roles + time-bound grants past their
// window (§7.2), capping the cache TTL by the soonest expiry. Keeping the store a thin reader keeps that
// §7.2 rule in one place.

import type { DbClient } from "@chartwarden/db";
import { schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import type {
  ActorEnrichment,
  ActorEnrichmentReader,
  AdminMembershipReader,
  OrgScope,
} from "@chartwarden/types";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { effectiveReachWithDiagnostics } from "../roles/grant-scope";
import { expandSuperadminRoles, roleConfersKey } from "../roles/platform-reserved";
import { setEffectivePermissionResolver } from "./require-role";
import type { RoleGrant } from "./resolve";
import {
  type EffectivePermissionStore,
  type RbacEngineHandle,
  createEffectivePermissionResolver,
} from "./resolve";
import { withSessionClassPermissions } from "./session-class-permissions";
import { answersFromCatalog, effectivePermissionKeys } from "./superadmin-permissions";

export interface DbEffectivePermissionStoreOptions {
  /**
   * Opt-in. Caps the whole of `loadGrants` at this many ms (a transaction-local `statement_timeout`, re-set to the
   * remaining budget before each statement), so a stuck read is cancelled by PostgreSQL and its pooled connection
   * released even after the caller stopped waiting for it. Used by the
   * UNCACHED instances behind the Rust parity sweep and the shadow recheck (CW-RUST-M02 P2 prerequisite 6); the cached
   * request-path resolver leaves it unset and behaves exactly as before.
   */
  readonly statementTimeoutMs?: number;
}

/**
 * Build the live `EffectivePermissionStore` over the pooled Drizzle client. `loadGrants` is keyed by
 * (orgId, userId) — the request context carries the actor + active org, not a membership id — and only
 * `active` memberships contribute grants (a pending/suspended/revoked membership grants nothing).
 */
export function createDbEffectivePermissionStore(
  db: DbClient,
  opts: DbEffectivePermissionStoreOptions = {},
): EffectivePermissionStore {
  return {
    async loadGrants(orgId: string, userId: string): Promise<RoleGrant[]> {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        // The cap is a budget for the WHOLE read, not per statement: each statement gets what is left of it.
        const deadline =
          opts.statementTimeoutMs === undefined ? 0 : Date.now() + opts.statementTimeoutMs;
        const capRemaining = async (): Promise<void> => {
          if (opts.statementTimeoutMs === undefined) return;
          const left = Math.max(1, deadline - Date.now());
          await tx.execute(sql`SELECT set_config('statement_timeout', ${String(left)}, true)`);
        };
        await capRemaining();
        // One grant row per membership_role: the role (key + enabled + ownership) and the grant's
        // expiry. RLS + the explicit predicates scope this to the actor's active membership in this org.
        const rawGrantRows = await tx
          .select({
            roleId: schema.roles.id,
            roleKey: schema.roles.key,
            roleOrganizationId: schema.roles.organizationId,
            roleCategory: schema.roles.category,
            enabled: schema.roles.enabled,
            expiresAt: schema.membershipRoles.expiresAt,
          })
          .from(schema.memberships)
          .innerJoin(
            schema.membershipRoles,
            eq(schema.membershipRoles.membershipId, schema.memberships.id),
          )
          .innerJoin(schema.roles, eq(schema.roles.id, schema.membershipRoles.roleId))
          .where(
            and(
              eq(schema.memberships.userId, userId),
              eq(schema.memberships.organizationId, orgId),
              eq(schema.memberships.status, "active"),
            ),
          );
        // GAP-003/GAP-096: a tenant-owned row carrying a reserved platform key or category confers
        // NOTHING — neither its key nor its role_permission rows (the same rule as the enrichment reader
        // below; such rows only exist where they predate migration 0318's NOT VALID backstop).
        const grantRows = rawGrantRows.filter((g) =>
          roleConfersKey({
            organizationId: g.roleOrganizationId,
            key: g.roleKey,
            category: g.roleCategory,
          }),
        );
        if (grantRows.length === 0) return [];

        // The permission keys each granted role confers (`role_permission` → `permission.key`). The platform-owned
        // `superadmin` is answered from the code catalog below, so its ~900 stored rows are not read at all.
        const roleIds = [
          ...new Set(
            grantRows
              .filter((g) => !answersFromCatalog(g.roleKey, g.roleOrganizationId))
              .map((g) => g.roleId),
          ),
        ];
        await capRemaining();
        const permRows =
          roleIds.length === 0
            ? []
            : await tx
                .select({
                  roleId: schema.rolePermissions.roleId,
                  permissionKey: schema.rolePermissions.permissionKey,
                })
                .from(schema.rolePermissions)
                .where(inArray(schema.rolePermissions.roleId, roleIds));
        const permsByRole = new Map<string, string[]>();
        for (const p of permRows) {
          const keys = permsByRole.get(p.roleId);
          if (keys) keys.push(p.permissionKey);
          else permsByRole.set(p.roleId, [p.permissionKey]);
        }

        return grantRows.map((g) => ({
          roleKey: g.roleKey,
          enabled: g.enabled,
          expiresAt: g.expiresAt ?? null,
          // `superadmin` is answered from the code catalog, not its stored rows (it supersedes the two full-catalog roles).
          permissionKeys: effectivePermissionKeys(
            g.roleKey,
            permsByRole.get(g.roleId) ?? [],
            g.roleOrganizationId,
          ),
        }));
      });
    },
  };
}

/**
 * Boot helper (M3 §2.2): register the cached effective-permission resolver over the production Drizzle
 * store, flipping the Authorization Contract's `requirePermission` from its fail-closed default to real
 * DB-backed resolution. The composition root calls this when a DB client is present (slice/tests keep
 * the fail-closed default + their own in-memory resolvers). Returns the handle so role grant/revoke/edit
 * can drive the §2.5 cache invalidation.
 */
export function registerDbEffectivePermissionResolver(db: DbClient): RbacEngineHandle {
  const handle = createEffectivePermissionResolver(createDbEffectivePermissionStore(db));
  // Portal and funeral-home sessions hold no membership: their permissions are a property of their (server-bound)
  // session CLASS. Every other session is still answered by the membership resolver, unchanged.
  setEffectivePermissionResolver(withSessionClassPermissions(handle.resolver));
  return handle;
}

/**
 * Build the live `ActorEnrichmentReader` (M2 §4.7 enrichment, M3-owned path). Given an org scope +
 * user, it returns the actor's ACTIVE `membershipId` and current role keys (enabled + non-expired) —
 * the fields M2's session store can't read itself (membership_role/role are M3-owned). Runs under
 * `withOrgContext` so RLS scopes the read by `app.org_id`. Returns null when the user has no active
 * membership in the org. Role-expiry filtering matches the RBAC engine (§7.2): the actor's `roles`
 * reflect only currently-effective grants; the authoritative permission set still flows through the
 * effective-permission resolver.
 */
/** M1's `membership.default_location_ids` is jsonb; normalize whatever is stored into a string list
 *  (the M20/M21 `locationIdsOf` convention — see `apps/backend/src/modules/20-field-safety/seams/store-drizzle.ts`). */
function locationIdsOf(raw: unknown): readonly string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
}

/** Counts only - never the scope body - so a diagnostic cannot leak what a grant covered. */
export interface MalformedGrantScopeReport {
  readonly membershipId: string;
  readonly malformedGrantCount: number;
  readonly liveGrantCount: number;
}

export interface ActorEnrichmentReaderOptions {
  /** GAP-007 - called when a live grant carries a stored scope that does not parse (it then contributes no reach). */
  readonly onMalformedGrantScope?: (report: MalformedGrantScopeReport) => void;
}

export function createDbActorEnrichmentReader(
  db: DbClient,
  options: ActorEnrichmentReaderOptions = {},
): ActorEnrichmentReader {
  return {
    async read(scope: OrgScope, userId: string): Promise<ActorEnrichment | null> {
      return withOrgContext(db, { organizationId: scope.orgId, userId }, async (tx) => {
        const memberships = await tx
          .select({
            id: schema.memberships.id,
            defaultProviderEntityId: schema.memberships.defaultProviderEntityId,
            defaultLocationIds: schema.memberships.defaultLocationIds,
          })
          .from(schema.memberships)
          .where(
            and(
              eq(schema.memberships.userId, userId),
              eq(schema.memberships.organizationId, scope.orgId),
              eq(schema.memberships.status, "active"),
            ),
          )
          .limit(1);
        const membership = memberships[0];
        if (!membership) return null; // no active membership in this org → no actor context

        const roleRows = await tx
          .select({
            roleKey: schema.roles.key,
            roleOrganizationId: schema.roles.organizationId,
            roleCategory: schema.roles.category,
            enabled: schema.roles.enabled,
            expiresAt: schema.membershipRoles.expiresAt,
            scope: schema.membershipRoles.scope,
          })
          .from(schema.membershipRoles)
          .innerJoin(schema.roles, eq(schema.roles.id, schema.membershipRoles.roleId))
          .where(eq(schema.membershipRoles.membershipId, membership.id));

        const now = Date.now();
        const liveGrants = roleRows
          .filter((r) => r.enabled && (r.expiresAt === null || r.expiresAt.getTime() > now))
          // GAP-003/GAP-096: a tenant-owned row never confers platform authority (`platform_*` or
          // `ai_safety_owner` key, `platform_staff` category) — only a platform-owned row does.
          .filter((r) =>
            roleConfersKey({
              organizationId: r.roleOrganizationId,
              key: r.roleKey,
              category: r.roleCategory,
            }),
          );
        // A platform-owned `superadmin` reads as org_admin + every platform role (it already passed roleConfersKey above).
        const roles = expandSuperadminRoles([...new Set(liveGrants.map((r) => r.roleKey))]);
        // GAP-007 — a grant's `scope` NARROWS the member's default reach (see roles/grant-scope.ts): the PE /
        // location ids stamped on the request context, which `provider_entity_scope` / `location_scope` and every
        // module's own scope predicate read, are the union of the live roles' reach, never wider than the defaults.
        // A grant whose stored scope does not parse contributes NOTHING (fail closed); if none is readable the reach
        // is the NO_REACH_ID sentinel, never an empty list (an empty list reads as org-wide in several predicates).
        const { reach, malformedGrantCount } = effectiveReachWithDiagnostics(
          {
            providerEntityIds: membership.defaultProviderEntityId
              ? [membership.defaultProviderEntityId]
              : [],
            locationIds: locationIdsOf(membership.defaultLocationIds),
          },
          liveGrants,
        );
        if (malformedGrantCount > 0) {
          options.onMalformedGrantScope?.({
            membershipId: membership.id,
            malformedGrantCount,
            liveGrantCount: liveGrants.length,
          });
        }
        return {
          membershipId: membership.id,
          roles,
          providerEntityIds: [...reach.providerEntityIds],
          locationIds: [...reach.locationIds],
        };
      });
    },
  };
}

/** The role key that confers org-admin (last-admin lockout guard, M2 §6). */
const ORG_ADMIN_ROLE_KEY = "org_admin";

/**
 * Build the `AdminMembershipReader` (M2 §6, M3-owned path). Returns the org's membership ids that hold
 * an ACTIVE `org_admin` grant (enabled role, non-expired grant), under `withOrgContext` so RLS scopes by
 * `app.org_id`. M2's member roster derives `isAdmin` / `activeAdminCount` from this without reading M3's
 * `membership_role`/`role` tables.
 */
export function createDbAdminMembershipReader(db: DbClient): AdminMembershipReader {
  return {
    async adminMembershipIds(orgId: string): Promise<ReadonlySet<string>> {
      return withOrgContext(db, { organizationId: orgId, userId: "" }, async (tx) => {
        const rows = await tx
          .select({
            membershipId: schema.membershipRoles.membershipId,
            expiresAt: schema.membershipRoles.expiresAt,
          })
          .from(schema.membershipRoles)
          .innerJoin(schema.roles, eq(schema.roles.id, schema.membershipRoles.roleId))
          .where(and(eq(schema.roles.key, ORG_ADMIN_ROLE_KEY), eq(schema.roles.enabled, true)));
        const now = Date.now();
        const ids = new Set<string>();
        for (const r of rows) {
          if (r.expiresAt === null || r.expiresAt.getTime() > now) ids.add(r.membershipId);
        }
        return ids;
      });
    },
  };
}

/**
 * GAP-040 - the user ids of the ACTIVE members holding ANY of `permissionKeys` through a live grant, for audience
 * resolution (M36's `permission_holders` alert resolver). Same predicates as `loadGrants` / the engine's
 * `resolveEffectivePermissions`: membership `active`, grant not expired, role `enabled`, and the role must confer
 * (`roleConfersKey` - a tenant-owned row carrying a reserved platform key or category confers nothing). Exact
 * keys, no wildcards (the engine has none). Runs under `withOrgContext`, so RLS scopes it to `app.org_id` beneath
 * the explicit org predicates. `abacOverride` is deliberately not read: a notification audience is a role-level
 * fact, not a per-record entitlement. Returns distinct user ids; an empty key list reads as nobody.
 */
export function createDbPermissionHolderReader(
  db: DbClient,
): (orgId: string, permissionKeys: readonly string[]) => Promise<readonly string[]> {
  return async (orgId, permissionKeys) => {
    if (permissionKeys.length === 0) return [];
    return withOrgContext(db, { organizationId: orgId, userId: "" }, async (tx) => {
      const rows = await tx
        .selectDistinct({
          userId: schema.memberships.userId,
          organizationId: schema.roles.organizationId,
          key: schema.roles.key,
          category: schema.roles.category,
        })
        .from(schema.membershipRoles)
        .innerJoin(schema.roles, eq(schema.roles.id, schema.membershipRoles.roleId))
        .innerJoin(
          schema.memberships,
          eq(schema.memberships.id, schema.membershipRoles.membershipId),
        )
        .innerJoin(schema.rolePermissions, eq(schema.rolePermissions.roleId, schema.roles.id))
        .where(
          and(
            eq(schema.membershipRoles.organizationId, orgId),
            eq(schema.memberships.organizationId, orgId),
            inArray(schema.rolePermissions.permissionKey, [...permissionKeys]),
            eq(schema.roles.enabled, true),
            eq(schema.memberships.status, "active"),
            or(
              isNull(schema.membershipRoles.expiresAt),
              gt(schema.membershipRoles.expiresAt, new Date()),
            ),
          ),
        );
      return [...new Set(rows.filter(roleConfersKey).map((r) => r.userId))];
    });
  };
}
