// apps/backend/src/modules/03-authorization — Module 3 (Authorization) backend surface.
// Owned per module-manifest.ts codePath `apps/backend/src/modules/03-authorization`.
//
// M3-T08 lands the Module 3 route inventory (M3 spec §4.3–4.4): the role catalog +
// assignment surface, the break-glass console (§7.4), and the auditor-engagement console
// (§7.5), each behind a §6 meta-permission through the REAL Authorization Contract
// (`requirePermission`/`requireSession`, M3-T05) — this is where the contract goes live for
// M3's own routes. It also registers the §2.2 break-glass BRANCH (the checker + critical
// per-access audit hook) over the contract's fail-closed seams (`contract.ts`).

export {
  M3_IN_ORG_PREDICATE,
  M3_STEP_UP_PREDICATE,
  registerAuthorizationAbacPredicates,
} from "./abac-predicates";
export {
  AUTHZ_AUDIT_EVENTS,
  auditAuditorEnrolled,
  auditAuthzDenied,
  auditBreakGlassAccess,
  auditBreakGlassCapReached,
  auditBreakGlassCosignRefused,
  auditBreakGlassCosigned,
  auditBreakGlassInvokeRefused,
  auditBreakGlassInvoked,
  auditBreakGlassPolicyChanged,
  auditBreakGlassRevoked,
  auditEngagementCreated,
  auditEngagementUpdated,
  auditEscalationBlocked,
  auditRoleAssigned,
  auditRoleCreated,
  auditRoleDeleted,
  auditRoleRevoked,
  auditRoleUpdated,
} from "./audit/authz-audit";
export {
  type AuditorAccessGrantor,
  EXTERNAL_AUDITOR_PERMISSIONS,
  EXTERNAL_AUDITOR_ROLE_KEY,
  createDbAuditorAccessGrantor,
} from "./auditor-access-grant";
export type { M3OutboxPublisher } from "./authz-ports";
export {
  type ActorPermissionResolver,
  type AuditorLinkDeliveryPort,
  type AuditorSessionMinterPort,
  type AuthzRouteDeps,
  BreakGlassCapReachedError,
  BreakGlassCosignError,
  type BreakGlassGrantRef,
  type BreakGlassStatus,
  type BreakGlassStore,
  type BreakGlassView,
  type ComplianceNotifier,
  type EngagementStatus,
  type EngagementStore,
  type EngagementSummary,
  type EngagementView,
  type MembershipRoleStore,
  type MembershipRoleView,
  RoleLockedError,
  type RoleStore,
  type RoleView,
  type ScopeLevelInput,
  createFixedPermissionResolver,
  createInMemoryAuditorSessionMinter,
  createInMemoryBreakGlassStore,
  createInMemoryComplianceNotifier,
  createInMemoryEngagementStore,
  createInMemoryMembershipRoleStore,
  createInMemoryRoleStore,
} from "./authz-ports";
// CW-AC-03 (#1220) — the invoke names a live patient of the organization (M5's id-only existence read).
export {
  type BreakGlassPatientExists,
  breakGlassPatientExistsOver,
} from "./break-glass-patient";
// CW-AC-03 — the per-tenant break-glass policy (co-sign required, per-user daily cap).
export {
  BREAK_GLASS_INVOKE_WINDOW_MS,
  type BreakGlassPolicy,
  type BreakGlassPolicyPatch,
  type BreakGlassPolicyStore,
  createInMemoryBreakGlassPolicyStore,
  readBreakGlassPolicy,
} from "./break-glass-policy";
export { createDbBreakGlassPolicyStore } from "./break-glass-policy-store";
// GAP-117 — the reap_breakglass cron (expires lapsed grants).
export {
  M3_PLATFORM_JOB_ID,
  registerM3CronWorkers,
  scheduleM3Jobs,
  wireM3ReaperTenancy,
} from "./break-glass-reaper";
export { createDbBreakGlassStore } from "./break-glass-store";
export {
  type BreakGlassContractDeps,
  registerBreakGlassContract,
} from "./contract";
export { createDbAuditorEngagementReader } from "./engagement-reader";
// GAP-011 / GAP-093 — the durable engagement store and the published AuditorEngagementReader.
export { createDbEngagementStore } from "./engagement-store";
export { M3_OUTBOX_EVENTS } from "./events-by-m3";
export { createDbMembershipRoleStore } from "./membership-role-store";
// F-097 — the M2 §D3 role attach on accept. Exported for the composition root, which binds it into
// M2's identity routes (M2 is `dependsOn: [1]` and cannot import this module itself).
export {
  type ProposedRoleAttachResult,
  type ProposedRoleAttacher,
  createDbProposedRoleAttacher,
} from "./proposed-role-attacher";
// GAP-008 — the inviter-ceiling guard bound into M2's invite-create route by the composition root.
export {
  type OrgRoleLookup,
  type ProposableRole,
  type ProposedRoleGuard,
  type ProvisioningRoleResolver,
  ROLE_ASSIGN_PERMISSION,
  type RoleCeilingVerdict,
  checkRoleCeiling,
  createDbOrgRoleLookup,
  createDbProvisioningRoleResolver,
  createProposedRoleGuard,
} from "./proposed-role-ceiling";
export { createDbRoleStore } from "./role-store";
export { registerAuthorizationRoutes } from "./routes/authz-routes";
export { registerAuthorizationSeams } from "./seams";
export { SUPERVISORY_ROLE_KEYS, createSupervisorReader } from "./supervisor-reader";

import type { AuditExecutor, NewAuditEvent } from "@chartwarden/audit";
import {
  type RbacEngineHandle,
  createDbEffectivePermissionStore,
  resolveEffectivePermissions,
} from "@chartwarden/auth";
import type { DbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import type { FastifyInstance } from "fastify";
import { getSeam } from "../../bootstrap/index";
import {
  type AuditorLinkDeliveryPort,
  type AuthzRouteDeps,
  type ComplianceNotifier,
  type M3OutboxPublisher,
  createFixedPermissionResolver as _fixedPerms,
  createInMemoryComplianceNotifier as _notifier,
} from "./authz-ports";
import { breakGlassPatientExistsOver } from "./break-glass-patient";
import { createDbBreakGlassPolicyStore } from "./break-glass-policy-store";
import { createDbBreakGlassStore as _dbBreakGlass } from "./break-glass-store";
import { registerBreakGlassContract as _registerBreakGlass } from "./contract";
import { createDbEngagementStore as _dbEngagements } from "./engagement-store";
import { createDbMembershipRoleStore as _dbMembershipRoles } from "./membership-role-store";
import { createDbRoleStore as _dbRoleStore } from "./role-store";
import { registerAuthorizationRoutes as _registerAuthzRoutes } from "./routes/authz-routes";

/** Compliance is notified by the store's same-tx `m3.breakglass.invoked` outbox row; nothing left to do here. */
const DURABLE_VIA_OUTBOX_NOTIFIER: ComplianceNotifier = { notify: () => undefined };

/**
 * Server-side `statement_timeout` for the shadow recheck's uncached resolution (CW-RUST-M02 P2 prerequisite 6). Must stay
 * ABOVE `SHADOW_FRESH_TIMEOUT_MS` (2 000, bootstrap/rust-bridge/forwarder.ts) so the recheck's own deadline fires first
 * and keeps reporting `fresh_timeout`; the gap is how long a STUCK read can still run after that (~1 s). The cap is one
 * budget for the whole `loadGrants` transaction (each statement gets what is left), so the gap is the whole bound. Pinned by
 * `rust-bridge-db-cancel.live.test.ts`.
 */
export const FRESH_RECHECK_STATEMENT_TIMEOUT_MS = 3_000;

/** The uncached store behind the shadow recheck, with its server-side cap. Exported so the live suite runs the real wiring. */
export function createFreshRecheckStore(
  db: DbClient,
): ReturnType<typeof createDbEffectivePermissionStore> {
  return createDbEffectivePermissionStore(db, {
    statementTimeoutMs: FRESH_RECHECK_STATEMENT_TIMEOUT_MS,
  });
}

/**
 * M3 lifecycle audits are emitted after the individual store transaction has completed.  A raw
 * pooled DB client has no `app.org_id`, so its `audit_event` INSERT is refused under production
 * RLS (while the development BYPASSRLS role hides the defect).  Keep the route-facing AuditExecutor
 * shape, but establish tenant context from the immutable audit row before writing it.
 */
export function createTenantAuditExecutor(db: DbClient): AuditExecutor {
  return {
    insert(table) {
      return {
        values(row: NewAuditEvent) {
          const organizationId = row.organizationId;
          if (typeof organizationId !== "string") {
            throw new Error("M3 tenant audit event is missing an organization id");
          }
          return withOrgContext(
            db,
            { organizationId, userId: typeof row.actorUserId === "string" ? row.actorUserId : "" },
            (tx) => tx.insert(table).values(row),
          );
        },
      };
    },
  };
}

/**
 * Mount the M3 authorization REST routes on a server (composition root, via buildServer's
 * registerModuleRoutes hook, when a DB client is present). The role catalog + break-glass run on the
 * REAL Drizzle stores; mounting also registers the §2.2 break-glass BRANCH (`registerBreakGlassContract`)
 * over that durable store + db, so an ABAC-denied access under open glass is allowed AND audited at
 * `critical` (audit #M3 — previously test-only/in-memory). The route audit sink is the DURABLE
 * Drizzle path (`audit: db` — `AuditExecutor` is structurally `insert(table).values(row)`, the M2
 * precedent; migration 0119 gave `chartwarden_app` the INSERT policy that makes it legal under RLS), so
 * every M3 lifecycle event (role grant/revoke, break-glass, engagement) lands in `audit_event`
 * instead of a per-process Map. Engagements are durable too (GAP-011: `createDbEngagementStore`). The
 * remaining route deps (auditor sessions, compliance notifier, anti-escalation resolver) are still in-memory — recorded in the TASK-001 in-memory
 * ledger at the composition root — and land in follow-up M3 wiring (TASK-004).
 * requirePermission is the live RBAC resolver.
 */
export function mountAuthorizationRoutes(
  app: FastifyInstance,
  db: DbClient,
  /**
   * TASK-004 — the boot-registered RBAC engine handle (the SAME resolver + §2.5 cache
   * `requirePermission` runs on; a second instance here would split the invalidation cache).
   * The composition root passes it; absent (slice/tests), the fixed-empty resolver stands and the
   * in-memory ledger records the gap.
   */
  rbac?: RbacEngineHandle,
  /**
   * GAP-010 — the `m3.*` catalog-validating outbox publisher (`bindCallerModule(txOutboxPublisher, "m3")`).
   * With it, break-glass invoke/revoke and role assign/revoke publish their events on the state change's own
   * tx, and the Compliance notification is the DURABLE `m3.breakglass.invoked` row (M36 delivers it). Absent
   * (slice/tests) the in-memory notifier stands and the composition root records the gap.
   */
  outbox?: M3OutboxPublisher,
  /** Delivery of the minted auditor link (email). The composition root binds it; absent in slice/tests. */
  auditorLinkDelivery?: AuditorLinkDeliveryPort,
  /**
   * CW-RUST-M02 P1 — the Bun→Rust bridge for GET /api/v1/me/permissions. The composition root passes it only
   * when `bootstrap/rust-bridge` is configured; absent, the route is unchanged.
   */
  mePermissionsBridge?: AuthzRouteDeps["mePermissionsBridge"],
  isSyntheticBillingPreparation?: AuthzRouteDeps["isSyntheticBillingPreparation"],
  isSyntheticLocRoleGrantAllowed?: AuthzRouteDeps["isSyntheticLocRoleGrantAllowed"],
): void {
  const breakGlass = _dbBreakGlass(db, outbox);
  const policy = createDbBreakGlassPolicyStore(db);
  // §2.2 / §7.4 — wire the break-glass branch over the durable store; the per-access critical row is
  // written under withOrgContext (db) so RLS scopes it. Idempotent (sets the contract's seams).
  _registerBreakGlass({ store: breakGlass, db });
  const deps: AuthzRouteDeps = {
    ...(isSyntheticBillingPreparation ? { isSyntheticBillingPreparation } : {}),
    ...(isSyntheticLocRoleGrantAllowed ? { isSyntheticLocRoleGrantAllowed } : {}),
    roles: _dbRoleStore(db),
    membershipRoles: _dbMembershipRoles(db, outbox),
    breakGlass,
    // GAP-011 — durable: `auditor_engagement` is written (RLS-scoped), so the M31 auditor view has a real engagement to resolve.
    engagements: _dbEngagements(db),
    // GAP-011 — M2's boot-validated `AuditorSessionMinter` seam (durable `auditor_magic_link` issuer on a db
    // boot), resolved at call time so the seam registered by `registerIdentitySeams` is the one used.
    auditorSessions: {
      mintAuditorSession: (input) => getSeam("AuditorSessionMinter").mintAuditorSession(input),
    },
    ...(auditorLinkDelivery ? { auditorLinkDelivery } : {}),
    // With an outbox the break-glass store has already published `m3.breakglass.invoked` in the invoke's tx, so
    // the route-level notify must not notify a second time (the in-memory array nothing read was GAP-010).
    notifier: outbox ? DURABLE_VIA_OUTBOX_NOTIFIER : _notifier().notifier,
    // TASK-004 — GET /me/permissions + the §6 anti-escalation check read the LIVE engine (the
    // resolver only consumes organizationId/userId from its context). Fixed-empty only when no
    // engine handle was passed (slice/tests) — never on the production mount.
    effectivePermissions: rbac
      ? ({ organizationId, userId }) =>
          rbac.resolver({ organizationId, userId } as Parameters<RbacEngineHandle["resolver"]>[0])
      : _fixedPerms([]).resolver,
    ...(rbac
      ? {
          rbacInvalidation: {
            invalidateActor: (orgId: string, userId: string) => rbac.invalidateActor(orgId, userId),
            invalidateOrg: (orgId: string) => rbac.invalidateOrg(orgId),
          },
        }
      : {}),
    audit: createTenantAuditExecutor(db),
    // audit C2 — tenant policy for the break-glass co-sign requirement, read server-side from the
    // M1 organization-settings registry (`breakglass_cosign_required`, M3's key). Fail CLOSED to the
    // registered default (false) if the row is absent or unreadable: `cosign_pending` grants no
    // access, so a read failure must not silently withhold emergency chart access.
    cosignPolicy: async (organizationId) => {
      try {
        return (await policy.get(organizationId)).cosignRequired;
      } catch {
        return false;
      }
    },
    // CW-AC-03 (#1220) — an invoke must name a live patient of the organization: M5's id-only `existenceById` through the seam
    // registry (resolved per call; an unbound deny-stub throws, which is a 500, never "exists").
    patientExists: breakGlassPatientExistsOver(() => getSeam("PatientReader")),
    // CW-AC-03 — the same durable policy store serves the per-user daily cap and GET|PUT /api/v1/breakglass/policy.
    policy,
  };
  if (mePermissionsBridge) {
    // An UNCACHED resolver over the same store and fold, used only to explain a shadow difference (spec v0.3).
    // P2 prerequisite 6: the recheck stops waiting after SHADOW_FRESH_TIMEOUT_MS (2 s, bootstrap/rust-bridge/forwarder.ts)
    // and reports `fresh_timeout`; this server-side cap sits just above it, so the label is unchanged and a stuck
    // statement is cancelled by PostgreSQL ≤ 1 s later, releasing its pool connection.
    const store = createFreshRecheckStore(db);
    deps.mePermissionsBridge = mePermissionsBridge;
    deps.freshPermissions = async ({ organizationId, userId }) =>
      resolveEffectivePermissions(await store.loadGrants(organizationId, userId), Date.now())
        .permissions;
  }
  _registerAuthzRoutes(app, deps);
}
export {
  MEMBERSHIP_ROLE_KEYS_MAX_IDS,
  membershipRoleKeysForOrg,
} from "./membership-role-keys-for-org";
export {
  type MembershipsHoldingPermissionReader,
  type MembershipsHoldingRoleKeyReader,
  createMembershipsHoldingPermissionReader,
  createMembershipsHoldingRoleKeyReader,
} from "./permission-holders";
// Org-explicit BATCHED role-key read (keys only), injected into other modules' route layers as a port at the composition
// root (e.g. M14's attendance trust: validating a discipline against the target member's real roles).
export {
  type MaterializerTx,
  type RoleTemplateMaterialization,
  materializeRoleTemplatesForOrg,
  materializeRoleTemplatesInTx,
} from "./role-template-materializer";
// Org-explicit, location-scoped staff-by-role read (id + display name + role key), injected into M15's Aide POC
// supervisory-visit pickers at the composition root.
export {
  type StaffAtLocationQuery,
  type StaffAtLocationRow,
  staffAtLocationForOrg,
} from "./staff-at-location-for-org";
