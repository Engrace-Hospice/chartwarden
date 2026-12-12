import type { AuditContext } from "@chartwarden/audit";
import {
  ORG_WIDE_SCOPE_ROLES,
  allPermissionMirrorRows,
  isSystemLocked,
  isSystemManagedRoleKey,
  isTenantRoleReserved,
  platformAuthorityStrippedFor,
  platformPermissionKeysIn,
  requirePermission,
  requireSession,
  requireStepUp,
  validateRoleGrant,
} from "@chartwarden/auth";
// apps/backend/src/modules/03-authorization/routes/authz-routes.ts — M3-T08 the Module 3
// route inventory (M3 spec §4.3–4.4; the §6 meta-permission matrix; the §7.4–7.6 workflows).
//
// These are M3's OWN routes — the role catalog + assignment surface, the break-glass console,
// and the auditor-engagement console — each gated by a §6 META-permission through the REAL
// Authorization Contract (`requirePermission` / `requireSession` from @chartwarden/auth, M3-T05),
// not a deny-stub: M3 is where the contract goes live. The §2.2 pipeline runs
// authenticate → requirePermission (RBAC) → handler; the handler mutates M3's org-scoped
// tables (in production, inside `withOrgContext` so RLS is the backstop) and audits the change
// through the mandated audit() helper.
//
// Anti-escalation (§6, Security Hardening §6): an admin may not grant a permission they do not
// themselves hold, nor strip a `system_locked` role below its CoP floor. Both are enforced
// server-side here (the floor in the store via @chartwarden/auth `floorViolations`, the
// privilege-escalation guard against the actor's own effective permission set).
//
// Every body + path param is validated at the boundary against `./authz-typebox` (the M24/M30
// `parse(...)` precedent) BEFORE it reaches a store, so an off-vocabulary `role.category` or a
// non-uuid `target_patient_id` is a 422 here rather than a pgEnum/uuid cast failure at the INSERT.
// Validation is deliberately ordered AFTER the §6 meta-permission preHandler and after each
// route's existing existence lookup, so the §9.3 IDOR semantics are unchanged: an unauthorized
// actor still sees 403 (never 422) and an authorized actor still sees 404 for an absent object.
import type { PreHandler } from "@chartwarden/shared/route-kit";
import {
  ChartWardenError,
  type HttpRequestContext,
  UnauthorizedError,
  ValidationError,
} from "@chartwarden/types";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  auditAuditorEnrolled,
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
} from "../audit/authz-audit";
import {
  type AuthzRouteDeps,
  BreakGlassCapReachedError,
  BreakGlassCosignError,
  BreakGlassRevokeError,
  type BreakGlassView,
  RoleLockedError,
  type RoleView,
} from "../authz-ports";
import { BREAK_GLASS_INVOKE_WINDOW_MS, readBreakGlassPolicy } from "../break-glass-policy";
import {
  AssignRoleBody,
  BreakGlassIdParams,
  CreateEngagementBody,
  CreateRoleBody,
  EngagementIdParams,
  EnrollAuditorBody,
  InvokeBreakGlassBody,
  MembershipIdParams,
  MembershipRoleParams,
  PutBreakGlassPolicyBody,
  RoleIdParams,
  UpdateEngagementBody,
  UpdateRoleBody,
  parse,
} from "./authz-typebox";

const DEFAULT_BREAK_GLASS_TTL_SEC = 4 * 3600; // §3.5 D1 — default +4h time-box.
const MS_PER_HOUR = 3_600_000;
/** Exact clinical authority needed for the isolated RHC level-of-care fixture. */
export const SYNTHETIC_LOC_ROLE_PERMISSIONS = [
  "patient.read",
  "admission.read",
  "loc.read",
  "loc.change",
] as const;

/** Minimal authoring and read-only code-lookup authority for the explicitly configured synthetic clinician. */
export const SYNTHETIC_CARE_PLAN_AUTHOR_LEGACY_PERMISSIONS = [
  "patient.read",
  "care_plan.read",
  "care_plan.read_summary",
  "care_plan.author",
] as const;

export const SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS = [
  "patient.read",
  "care_plan.read",
  "care_plan.read_summary",
  "care_plan.author",
  "terminology.read",
] as const;

function isExactPermissionSet(actual: readonly string[], expected: readonly string[]): boolean {
  return (
    actual.length === expected.length && expected.every((permission) => actual.includes(permission))
  );
}

/** One-time, exact upgrade from the earlier isolated author role to add only ICD dictionary reads. */
export function isSyntheticCarePlanAuthorRoleUpgrade(
  existing: Pick<
    RoleView,
    "key" | "name" | "category" | "scopeLevel" | "systemDefault" | "systemLocked" | "permissionKeys"
  >,
  nextPermissionKeys: readonly string[],
): boolean {
  return (
    existing.key === "synthetic_care_plan_author" &&
    existing.name === "Synthetic Care Plan Author" &&
    existing.category === "clinical_leadership" &&
    existing.scopeLevel === "provider_entity" &&
    existing.systemDefault === false &&
    existing.systemLocked === false &&
    isExactPermissionSet(existing.permissionKeys, SYNTHETIC_CARE_PLAN_AUTHOR_LEGACY_PERMISSIONS) &&
    isExactPermissionSet(nextPermissionKeys, SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS)
  );
}

export function isSyntheticLocRoleRequest(input: {
  key: string;
  name: string;
  category: string;
  scopeLevel?: string;
  clonedFromKey?: string;
  permissionKeys?: readonly string[];
}): boolean {
  return (
    input.key === "clinical_manager" &&
    input.name === "Synthetic Clinical Manager" &&
    input.category === "clinical_leadership" &&
    input.scopeLevel === "provider_entity" &&
    input.clonedFromKey === undefined &&
    input.permissionKeys?.length === SYNTHETIC_LOC_ROLE_PERMISSIONS.length &&
    SYNTHETIC_LOC_ROLE_PERMISSIONS.every((key) => input.permissionKeys?.includes(key))
  );
}

export function isSyntheticCarePlanAuthorRoleRequest(input: {
  key: string;
  name: string;
  category: string;
  scopeLevel?: string;
  clonedFromKey?: string;
  permissionKeys?: readonly string[];
}): boolean {
  return (
    input.key === "synthetic_care_plan_author" &&
    input.name === "Synthetic Care Plan Author" &&
    input.category === "clinical_leadership" &&
    input.scopeLevel === "provider_entity" &&
    input.clonedFromKey === undefined &&
    input.permissionKeys?.length === SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS.length &&
    SYNTHETIC_CARE_PLAN_AUTHOR_ROLE_PERMISSIONS.every((key) => input.permissionKeys?.includes(key))
  );
}

function isSyntheticClinicalRole(input: {
  key: string;
  name: string;
  category: string;
  scopeLevel?: string;
  clonedFromKey?: string;
  permissionKeys?: readonly string[];
}): boolean {
  return isSyntheticLocRoleRequest(input) || isSyntheticCarePlanAuthorRoleRequest(input);
}
/** The step-up operation key the policy PUT demands (free-form key; a tenant may tighten it with an override row). */
const BREAK_GLASS_POLICY_STEP_UP_KEY = "breakglass.policy.configure";

/** Build the audit context for an M3 event from the request + scope. */
function auditContextFor(request: FastifyRequest): AuditContext {
  const ctx = request.context;
  return {
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    actorKind: "user",
    correlationId: ctx.correlationId,
    requestId: String(request.id),
    sourceIp: ctx.ip,
    userAgent: ctx.userAgent,
  };
}

/** The org-scoped actor (org binding is server-side: the context, never the body). */
function actorOf(ctx: HttpRequestContext): { organizationId: string; userId: string } {
  if (!ctx.organizationId || !ctx.userId) throw new UnauthorizedError();
  return { organizationId: ctx.organizationId, userId: ctx.userId };
}

/** Map a store-level RoleLockedError onto the spec's HTTP code (409). */
function roleLockedToHttp(err: RoleLockedError): ChartWardenError {
  return new ChartWardenError("ROLE_LOCKED", err.message, 409);
}

/** Map a refused break-glass co-signature onto 409 (§7.4), preserving which guard fired. */
function cosignRefusedToHttp(err: BreakGlassCosignError): ChartWardenError {
  return new ChartWardenError(
    err.kind === "self_cosign" ? "BREAKGLASS_SELF_COSIGN" : "BREAKGLASS_NOT_PENDING",
    err.message,
    409,
  );
}

/** CW-AC-03 — an invoke over the user's per-day cap: 429 in the standard envelope, counts only in the message. */
function capReachedToHttp(err: BreakGlassCapReachedError): ChartWardenError {
  return new ChartWardenError("BREAKGLASS_DAILY_CAP_REACHED", err.message, 429);
}

/**
 * The tenant's per-user daily cap. With no policy store bound, or a policy read that fails, the REGISTERED DEFAULT
 * applies, never "no cap". That can be looser than the tenant's own stricter setting for that one call (a tenant that set
 * 1 gets 5), so it is a fallback for an outage, not a guarantee: the invoke's own transaction would very likely fail on
 * the same outage. The co-sign read fails the other way on purpose (see `cosignPolicy`: `cosign_pending` grants no access).
 */
async function dailyInvokeCapOf(deps: AuthzRouteDeps, organizationId: string): Promise<number> {
  const fallback = readBreakGlassPolicy(null).dailyInvokeCap;
  if (!deps.policy) return fallback;
  try {
    return (await deps.policy.get(organizationId)).dailyInvokeCap;
  } catch {
    return fallback;
  }
}

/** GAP-117 — a revoke of a break-glass event that is already settled (revoked / expired / denied). */
function revokeRefusedToHttp(err: BreakGlassRevokeError): ChartWardenError {
  return new ChartWardenError("BREAKGLASS_NOT_REVOCABLE", err.message, 409);
}

const notFound = (what: string) => new ChartWardenError("NOT_FOUND", `${what} not found`, 404);
/** GAP-003/GAP-096 — platform authority is neither mintable nor assignable through a tenant's role
 *  surface. Operators grant it out of band (`bun run db:platform-role`, OPS_RUNBOOK §16.5). */
const lastRequiredRole = (roleKey: string) =>
  new ChartWardenError(
    "LAST_REQUIRED_ROLE",
    `cannot remove the last holder of the CoP-required role '${roleKey}'; assign it to another member first`,
    409,
  );
const reservedRole = () =>
  new ChartWardenError(
    "RESERVED_ROLE",
    "platform role keys (platform_*, ai_safety_owner, superadmin) and the platform_staff category are reserved to the platform",
    422,
  );

// ADR-0112: anti-escalation compares permission keys only, so a holder of the platform-category keys (`superadmin`,
// `platform_ops`) could otherwise mint a tenant-owned role carrying them and assign it with no operator CLI, ticket or
// passkey. A tenant-owned role never carries a platform-category key; those live on platform-owned rows only.
// Names the keys (catalog identifiers, never record content) so the admin can see what to remove. An EDIT refuses only
// keys it would ADD: a role seeded with the whole catalog already carries them, and the editor sends the full set back.
const platformPermissionReserved = (keys: readonly string[]) =>
  new ChartWardenError(
    "RESERVED_ROLE",
    `platform permission keys are held only by platform-owned roles and cannot be put on a tenant role: ${keys.join(", ")}`,
    422,
  );

// ADR-0090: org-wide patient scope is keyed on the role KEY, and anti-escalation compares permission keys only, so a
// tenant-created role reusing one of those keys would carry the scope with zero permissions. Seeded roles come from
// the templates, never from this route.
const orgWideKeyReserved = () =>
  new ChartWardenError(
    "RESERVED_ROLE",
    "role keys that grant org-wide patient scope are seeded from the platform templates and cannot be created",
    422,
  );

// Slice 2: `external_auditor` is the role M3's auditor grant creates in a tenant org (system_default), and a real auditor must always
// land on THAT row. A tenant-written role under the same key is never system_default; the grant would find it by key and attach an
// auditor to a tenant-editable role, and the staff meter would not treat it as the auditor exclusion.
const systemManagedKeyReserved = () =>
  new ChartWardenError(
    "RESERVED_ROLE",
    "this role key is created and managed by the system and cannot be created by a tenant",
    422,
  );

export function registerAuthorizationRoutes(app: FastifyInstance, deps: AuthzRouteDeps): void {
  const breakGlassTtlSec = deps.breakGlassTtlSec ?? DEFAULT_BREAK_GLASS_TTL_SEC;

  /** Anti-escalation (§6): refuse + audit if the actor grants a permission they lack. */
  async function assertNoEscalation(
    request: FastifyRequest,
    organizationId: string,
    userId: string,
    proposedKeys: readonly string[],
  ): Promise<void> {
    const held = await deps.effectivePermissions({ organizationId, userId });
    const escalated = proposedKeys.find((k) => !held.has(k));
    if (escalated) {
      await auditEscalationBlocked(deps.audit, auditContextFor(request), {
        attemptedPermission: escalated,
      });
      // Same code as the invite path's ceiling check, so a client can tell an anti-escalation refusal from any
      // other 403 (a missing permission, a step-up, an ABAC deny) by the code alone.
      throw new ChartWardenError(
        "ESCALATION_BLOCKED",
        `cannot grant permission '${escalated}' you do not hold`,
        403,
      );
    }
  }

  /**
   * An actor who HOLDS platform-category keys (`superadmin`, `platform_ops`) asking to put them on a tenant role passes
   * anti-escalation, so it is the one case that would otherwise leave no trace: refuse it (422) and audit it the same
   * way, since it is exactly the attempt to mint platform authority without the operator CLI.
   */
  async function refusePlatformKeys(
    request: FastifyRequest,
    keys: readonly string[],
  ): Promise<never> {
    await auditEscalationBlocked(deps.audit, auditContextFor(request), {
      attemptedPermission: String(keys[0]),
    });
    throw platformPermissionReserved(keys);
  }

  // --- §6 role catalog (read) -------------------------------------------------------------
  app.get(
    "/api/v1/permissions",
    { preHandler: [requirePermission("role.read") as PreHandler] },
    async () => ({ permissions: allPermissionMirrorRows() }),
  );

  app.get(
    "/api/v1/roles",
    { preHandler: [requirePermission("role.read") as PreHandler] },
    async (request) => {
      const { organizationId } = actorOf(request.context);
      return { roles: await deps.roles.listForOrg(organizationId) };
    },
  );

  // --- §7.6 tenant customizes the catalog -------------------------------------------------
  app.post(
    "/api/v1/roles",
    { preHandler: [requirePermission("role.manage") as PreHandler] },
    async (request, reply) => {
      const { organizationId, userId } = actorOf(request.context);
      const body = parse(CreateRoleBody, request.body);
      const boundedSyntheticRole = isSyntheticClinicalRole(body);
      if (
        (await deps.isSyntheticBillingPreparation?.(organizationId, userId)) &&
        !boundedSyntheticRole
      ) {
        throw new ChartWardenError(
          "SYNTHETIC_ROLE_SCOPE_REFUSED",
          "isolated synthetic setup permits only its fixed provider-scoped clinical roles",
          422,
        );
      }
      const permissionKeys = body.permissionKeys ?? [];
      // GAP-003: platform authority (`platform_*` keys, `platform_staff`) lives only on platform-owned
      // rows. Refused before anti-escalation, which a zero-permission spoof passes trivially. The
      // enrichment reader and the migration 0318 CHECK enforce the same rule below this route.
      if (isTenantRoleReserved(body)) throw reservedRole();
      if (ORG_WIDE_SCOPE_ROLES.includes(body.key)) throw orgWideKeyReserved();
      if (isSystemManagedRoleKey(body.key)) throw systemManagedKeyReserved();
      // Anti-escalation first: an actor who does not hold a key gets the audited 403 (a probe for a platform grant is
      // exactly what that audit row is for); only one who does hold it is told the key is reserved.
      // These two exact roles are the explicit synthetic-test exception authorized for this one local
      // tenant and clinician. role.manage remains required, and assignment is separately constrained below
      // to the configured clinician and Sample Practice provider. Every other role uses normal anti-escalation.
      if (
        !(
          (await deps.isSyntheticBillingPreparation?.(organizationId, userId)) &&
          boundedSyntheticRole
        )
      ) {
        await assertNoEscalation(request, organizationId, userId, permissionKeys);
      }
      const platformKeys = platformPermissionKeysIn(permissionKeys);
      if (platformKeys.length > 0) await refusePlatformKeys(request, platformKeys);

      const role = await deps.roles.createCustom({
        organizationId,
        key: body.key,
        name: body.name,
        category: body.category,
        // Absent → the `role.scope_level` column default; never a widened grant.
        scopeLevel: body.scopeLevel ?? "location",
        clonedFromKey: body.clonedFromKey,
        permissionKeys,
      });
      await auditRoleCreated(deps.audit, auditContextFor(request), {
        roleId: role.roleId,
        roleKey: role.key,
        clonedFrom: body.clonedFromKey,
      });
      deps.rbacInvalidation?.invalidateOrg(organizationId); // §2.5 — a new role is grantable now
      return reply.code(201).send(role);
    },
  );

  app.patch(
    "/api/v1/roles/:id",
    { preHandler: [requirePermission("role.manage") as PreHandler] },
    async (request, reply) => {
      const { organizationId, userId } = actorOf(request.context);
      const { id: roleId } = parse(RoleIdParams, request.params);
      const existing = await deps.roles.get(roleId);
      if (!existing) throw notFound("role");
      // A tenant row carrying a reserved key predates migration 0318, whose NOT VALID CHECK refuses any
      // new tuple for it — an UPDATE would surface as a raw 23514. It confers nothing; delete it instead.
      if (existing.organizationId !== null && isTenantRoleReserved(existing)) throw reservedRole();

      const body = parse(UpdateRoleBody, request.body);
      const patch: { name?: string; enabled?: boolean; permissionKeys?: string[] } = {};
      const changedFields: string[] = [];
      if (body.name !== undefined) {
        patch.name = body.name;
        changedFields.push("name");
      }
      if (body.enabled !== undefined) {
        patch.enabled = body.enabled;
        changedFields.push("enabled");
      }
      // Presence, not truthiness: `permissionKeys: []` is a meaningful strip-to-nothing edit (the
      // §3.4.1 floor check in the store is what refuses it for a system_locked role).
      if (body.permissionKeys !== undefined) {
        patch.permissionKeys = body.permissionKeys;
        changedFields.push("permissionKeys");
        // Same order as create: the audited anti-escalation refusal first, then the reserved-key one.
        const syntheticCarePlanAuthorUpgrade =
          body.name === undefined &&
          body.enabled === undefined &&
          existing.organizationId === organizationId &&
          isSyntheticCarePlanAuthorRoleUpgrade(existing, patch.permissionKeys) &&
          (await deps.isSyntheticBillingPreparation?.(organizationId, userId)) === true;
        if (!syntheticCarePlanAuthorUpgrade) {
          await assertNoEscalation(request, organizationId, userId, patch.permissionKeys);
        }
        const alreadyHeld = new Set(existing.permissionKeys);
        const addedPlatformKeys = platformPermissionKeysIn(
          body.permissionKeys.filter((key) => !alreadyHeld.has(key)),
        );
        if (addedPlatformKeys.length > 0) await refusePlatformKeys(request, addedPlatformKeys);
      }

      let updated: Awaited<ReturnType<typeof deps.roles.update>>;
      try {
        updated = await deps.roles.update(roleId, patch);
      } catch (err) {
        if (err instanceof RoleLockedError) throw roleLockedToHttp(err);
        throw err;
      }
      await auditRoleUpdated(deps.audit, auditContextFor(request), {
        roleId: updated.roleId,
        roleKey: updated.key,
        changedFields,
      });
      // §2.5 — an edited permission set must drop every cached actor set in the org immediately.
      deps.rbacInvalidation?.invalidateOrg(organizationId);
      return reply.code(200).send(updated);
    },
  );

  app.delete(
    "/api/v1/roles/:id",
    { preHandler: [requirePermission("role.manage") as PreHandler] },
    async (request, reply) => {
      const { organizationId } = actorOf(request.context);
      const { id: roleId } = parse(RoleIdParams, request.params);
      const existing = await deps.roles.get(roleId);
      if (!existing) throw notFound("role");
      try {
        await deps.roles.delete(roleId);
      } catch (err) {
        if (err instanceof RoleLockedError) throw roleLockedToHttp(err);
        throw err;
      }
      await auditRoleDeleted(deps.audit, auditContextFor(request), {
        roleId: existing.roleId,
        roleKey: existing.key,
      });
      deps.rbacInvalidation?.invalidateOrg(organizationId); // §2.5 — grants on it are void now
      return reply.code(200).send({ deleted: true });
    },
  );

  // --- §6 role assignment -----------------------------------------------------------------
  app.get(
    "/api/v1/memberships/:id/roles",
    { preHandler: [requirePermission("role.read") as PreHandler] },
    async (request) => {
      actorOf(request.context);
      const { id: membershipId } = parse(MembershipIdParams, request.params);
      return { roles: await deps.membershipRoles.listForMembership(membershipId) };
    },
  );

  app.post(
    "/api/v1/memberships/:id/roles",
    { preHandler: [requirePermission("role.assign") as PreHandler] },
    async (request, reply) => {
      const { organizationId, userId } = actorOf(request.context);
      const { id: membershipId } = parse(MembershipIdParams, request.params);
      const body = parse(AssignRoleBody, request.body);

      // A role is granted only on a membership of the caller's own organisation; another organisation's id and an
      // id that does not exist answer alike, before anything else is looked up or decided.
      if (!(await deps.membershipRoles.membershipInOrg(organizationId, membershipId))) {
        throw notFound("membership");
      }

      const role = await deps.roles.get(body.roleId);
      if (!role) throw notFound("role");
      const boundedSyntheticRole =
        role.organizationId === organizationId && isSyntheticClinicalRole(role);
      const syntheticPreparation = await deps.isSyntheticBillingPreparation?.(
        organizationId,
        userId,
      );
      let syntheticGrantAllowed = false;
      if (boundedSyntheticRole && syntheticPreparation) {
        syntheticGrantAllowed = Boolean(
          await deps.isSyntheticLocRoleGrantAllowed?.(
            organizationId,
            userId,
            membershipId,
            body.scope,
          ),
        );
        if (!syntheticGrantAllowed) {
          throw new ChartWardenError(
            "SYNTHETIC_ROLE_SCOPE_REFUSED",
            "the isolated synthetic clinical roles are limited to the configured clinician and provider",
            422,
          );
        }
      }
      // GAP-003/GAP-096: a platform-owned reserved role is visible to every tenant, and anti-escalation
      // only compares permission keys, so it cannot stand in for this check. Platform authority is
      // granted out of band (`bun run db:platform-role`), never through a tenant's assignment surface.
      if (isTenantRoleReserved(role)) throw reservedRole();
      // Anti-escalation: an admin may not confer permissions they do not themselves hold.
      if (!syntheticGrantAllowed) {
        await assertNoEscalation(request, organizationId, userId, role.permissionKeys);
      }

      const expiresAt = body.expiresAt ?? null;
      // GAP-007 (spec §2.4) — scope validity, role.scope_level >= grant scope, and the time-bound expiry rule. The
      // membership's own default reach bounds the scope; a store that cannot report it (the slice double) reports none.
      const membershipReach = (await deps.membershipRoles.reachOf?.(membershipId)) ?? {
        providerEntityIds: [],
        locationIds: [],
      };
      const violations = validateRoleGrant({
        role: { scopeLevel: role.scopeLevel, category: role.category },
        scope: body.scope,
        membership: membershipReach,
        expiresAt: expiresAt === null ? null : new Date(expiresAt),
        now: new Date(),
      });
      if (violations.length > 0) {
        throw new ValidationError(
          "the role grant breaks the scope / expiry rules",
          violations.map((v) => ({
            field:
              v.code === "EXPIRY_REQUIRED" || v.code === "EXPIRY_NOT_FUTURE"
                ? "expiresAt"
                : "scope",
            code: v.code,
            message: v.message,
          })),
        );
      }
      const grant = await deps.membershipRoles.assign({
        organizationId,
        membershipId,
        roleId: body.roleId,
        roleKey: role.key,
        scope: body.scope,
        expiresAt,
        grantedByUserId: userId,
      });
      await auditRoleAssigned(deps.audit, auditContextFor(request), {
        membershipId,
        roleKey: role.key,
        scope: body.scope,
        expiresAt,
      });
      // §2.5 — the grantee's cached set is stale the instant the grant lands. Org-wide drop (the
      // resolver caches by (org,user) and the grantee's USER id is not in this handler's scope).
      deps.rbacInvalidation?.invalidateOrg(organizationId);
      return reply.code(201).send(grant);
    },
  );

  app.delete(
    "/api/v1/memberships/:id/roles/:rid",
    { preHandler: [requirePermission("role.assign") as PreHandler] },
    async (request, reply) => {
      const { organizationId } = actorOf(request.context);
      const { id: membershipId, rid: roleId } = parse(MembershipRoleParams, request.params);
      const role = await deps.roles.get(roleId);
      // GAP-117 (spec §2.4) — the last holder of a CoP-required (system-locked) role cannot be stripped,
      // or the org is left without a Medical Director / DON / Administrator / Compliance Officer.
      if (role && isSystemLocked(role.key)) {
        const held = await deps.membershipRoles.listForMembership(membershipId);
        const holdsIt = held.some((g) => g.roleId === roleId);
        if (holdsIt && (await deps.membershipRoles.countActiveHolders(roleId)) <= 1) {
          throw lastRequiredRole(role.key);
        }
      }
      const revoked = await deps.membershipRoles.revoke(membershipId, roleId);
      if (!revoked) throw notFound("role grant");
      await auditRoleRevoked(deps.audit, auditContextFor(request), {
        membershipId,
        roleKey: role?.key ?? roleId,
      });
      // §2.5 — a revoked grant must stop authorizing NOW, not at cache expiry.
      deps.rbacInvalidation?.invalidateOrg(organizationId);
      return reply.code(200).send({ revoked: true });
    },
  );

  // --- self: effective permissions (drives UI gating, §4.3) -------------------------------
  app.get(
    "/api/v1/me/permissions",
    { preHandler: [requireSession() as PreHandler] },
    async (request, reply) => {
      const { organizationId, userId } = actorOf(request.context);
      const bun = async () => ({
        permissions: [...(await deps.effectivePermissions({ organizationId, userId }))],
      });
      // CW-RUST-M02 P1 — optional Bun→Rust bridge (off unless RUST_ROUTES names this route). It runs here, after
      // authenticate + requireSession, and only ever returns Bun's answer or a validated Rust body.
      // A request whose platform authority was withheld (CW-AC-22) is answered by Bun alone: Rust reads the grants itself, with no strip.
      const bridge = platformAuthorityStrippedFor(request.context)
        ? undefined
        : deps.mePermissionsBridge;
      if (!bridge) return bun();
      const fresh = deps.freshPermissions;
      const attrs = request.context.attributes;
      return bridge.handle({
        actor: {
          userId,
          organizationId,
          sessionId: typeof attrs.sessionId === "string" ? attrs.sessionId : "",
          sessionClass: typeof attrs.sessionClass === "string" ? attrs.sessionClass : "",
          requestId: request.id,
        },
        bun,
        fresh: fresh
          ? async () => ({ permissions: [...(await fresh({ organizationId, userId }))] })
          : bun,
        afterResponse: (cb) => {
          reply.raw.once("finish", cb);
        },
      });
    },
  );

  // --- §7.4 break-glass emergency access --------------------------------------------------
  app.post(
    "/api/v1/breakglass",
    { preHandler: [requirePermission("breakglass.invoke") as PreHandler] },
    async (request, reply) => {
      const { organizationId, userId } = actorOf(request.context);
      // §7.4 D1 — the ≥10-char reason floor is the schema's `minLength` (422 on a keystroke).
      const body = parse(InvokeBreakGlassBody, request.body);
      const reason = body.reason;
      // Non-null by schema now: an absent target used to mint scope-level glass that covered every
      // ABAC target in the org. See InvokeBreakGlassBody for why that was the same defect class as
      // the caller-supplied `cosignRequired` the audit C2 fix removed.
      const targetPatientId = body.targetPatientId;
      // CW-AC-03 (#1220) — the patient must be a live patient of THIS organization (M5's id-only existence read, org-scoped behind
      // RLS). An absent id, another tenant's patient and an erased patient all answer the one 404, so the refusal cannot be used to
      // probe which ids exist elsewhere. It runs before the cap and before any write: a refused invoke opens nothing and costs no
      // quota. A seam failure is a 500, never "exists". The audit row carries the reason only, never the id.
      if (!(await deps.patientExists(organizationId, targetPatientId))) {
        await auditBreakGlassInvokeRefused(deps.audit, auditContextFor(request), {
          reason: "patient_not_found",
        });
        throw notFound("patient");
      }
      // audit C2 — TENANT POLICY decides whether this grant opens `cosign_pending`, never the
      // caller. Reading it from the body let one permission (`breakglass.invoke`) self-issue an
      // un-cosigned, scope-level grant that satisfies every ABAC predicate AND every step-up
      // ceremony in the org. `breakglass_cosign_required` defaults to false (see the registry
      // entry: `cosign_pending` grants no access, so a true default would withhold emergency
      // chart access). Any `cosignRequired` in the body is ignored — the schema no longer accepts it.
      const cosignRequired = await deps.cosignPolicy(organizationId);
      // CW-AC-03 — the per-user cap is tenant policy too, and the store enforces it atomically with the insert.
      const dailyInvokeCap = await dailyInvokeCapOf(deps, organizationId);

      let event: BreakGlassView;
      try {
        event = await deps.breakGlass.invoke({
          organizationId,
          actorUserId: userId,
          targetPatientId,
          reason,
          cosignRequired,
          ttlSeconds: breakGlassTtlSec,
          dailyInvokeCap,
        });
      } catch (err) {
        if (!(err instanceof BreakGlassCapReachedError)) throw err;
        // The refusal is a signal, not just an error: a user asking for emergency PHI access past their cap is what the
        // `access.break_glass_cap_reached` alert (CW-MON-01) reads. Audited BEFORE the throw so the row survives the 429;
        // counts only, never the patient or the reason typed.
        await auditBreakGlassCapReached(deps.audit, auditContextFor(request), {
          cap: err.cap,
          used: err.used,
          windowHours: BREAK_GLASS_INVOKE_WINDOW_MS / MS_PER_HOUR,
        });
        throw capReachedToHttp(err);
      }
      await auditBreakGlassInvoked(deps.audit, auditContextFor(request), {
        eventId: event.eventId,
        targetPatientId,
        reason,
        expiresAt: event.expiresAt,
        cosignRequired,
      });
      // Compliance is notified via the m3.breakglass.invoked OUTBOX path (M36 delivers; SD-017).
      await deps.notifier.notify({
        kind: "breakglass.invoked",
        organizationId,
        resourceId: event.eventId,
        severity: "critical",
      });
      return reply.code(201).send({
        breakGlassId: event.eventId,
        status: event.status,
        expiresAt: event.expiresAt,
      });
    },
  );

  app.post(
    "/api/v1/breakglass/:id/cosign",
    { preHandler: [requirePermission("breakglass.cosign") as PreHandler] },
    async (request, reply) => {
      const { userId } = actorOf(request.context);
      const { id: eventId } = parse(BreakGlassIdParams, request.params);
      if (!(await deps.breakGlass.get(eventId))) throw notFound("break-glass event");
      let event: BreakGlassView;
      try {
        event = await deps.breakGlass.cosign(eventId, userId);
      } catch (err) {
        // A refused co-signature is a signal worth keeping, not just an error to return: a
        // self-cosign attempt is someone trying to approve their own emergency PHI access, and
        // it is exactly what a Compliance reviewer wants to find in the trail. Audited BEFORE
        // the throw so the row survives the 409.
        if (err instanceof BreakGlassCosignError) {
          await auditBreakGlassCosignRefused(deps.audit, auditContextFor(request), {
            eventId,
            reason: err.kind,
          });
          throw cosignRefusedToHttp(err);
        }
        throw err;
      }
      await auditBreakGlassCosigned(deps.audit, auditContextFor(request), { eventId });
      return reply.code(200).send({ breakGlassId: event.eventId, status: event.status });
    },
  );

  app.post(
    "/api/v1/breakglass/:id/revoke",
    { preHandler: [requirePermission("breakglass.cosign") as PreHandler] },
    async (request, reply) => {
      actorOf(request.context);
      const { id: eventId } = parse(BreakGlassIdParams, request.params);
      if (!(await deps.breakGlass.get(eventId))) throw notFound("break-glass event");
      let event: BreakGlassView;
      try {
        event = await deps.breakGlass.revoke(eventId);
      } catch (err) {
        if (err instanceof BreakGlassRevokeError) throw revokeRefusedToHttp(err);
        throw err;
      }
      await auditBreakGlassRevoked(deps.audit, auditContextFor(request), { eventId });
      return reply.code(200).send({ breakGlassId: event.eventId, status: event.status });
    },
  );

  app.get(
    "/api/v1/breakglass",
    { preHandler: [requirePermission("breakglass.read") as PreHandler] },
    async (request) => {
      const { organizationId } = actorOf(request.context);
      return { events: await deps.breakGlass.listForOrg(organizationId) };
    },
  );

  // --- CW-AC-03 the tenant's break-glass policy: co-sign required, per-user daily cap ---------
  // Registered only when a policy store is bound. Reading it is the compliance view (`breakglass.read`); changing it is a
  // security-control change, so it needs its own permission AND a fresh step-up, and it is audited with old and new.
  if (deps.policy) {
    const policy = deps.policy;
    app.get(
      "/api/v1/breakglass/policy",
      {
        preHandler: [requirePermission("breakglass.read") as PreHandler],
        config: {
          auditRead: {
            none: "tenant break-glass policy (a boolean and a count): no patient data",
          },
        },
      },
      async (request) => policy.get(actorOf(request.context).organizationId),
    );

    app.put(
      "/api/v1/breakglass/policy",
      {
        preHandler: [
          requirePermission("breakglass_policy.manage") as PreHandler,
          requireStepUp(BREAK_GLASS_POLICY_STEP_UP_KEY) as PreHandler,
        ],
      },
      async (request, reply) => {
        const { organizationId, userId } = actorOf(request.context);
        const patch = parse(PutBreakGlassPolicyBody, request.body);
        const { before, after } = await policy.update(organizationId, userId, patch);
        await auditBreakGlassPolicyChanged(deps.audit, auditContextFor(request), { before, after });
        return reply.code(200).send(after);
      },
    );
  }

  // --- §7.5 auditor engagement, least privilege + accountability --------------------------
  app.post(
    "/api/v1/engagements",
    { preHandler: [requirePermission("engagement.manage") as PreHandler] },
    async (request, reply) => {
      const { organizationId, userId } = actorOf(request.context);
      const body = parse(CreateEngagementBody, request.body);
      const { engagementType, auditorAgency, startAt, endAt } = body;
      // The cross-field rule TypeBox cannot express — mirrors the `auditor_engagement_window_chk`
      // CHECK constraint (§3.7), refused here so it is a 422 and not a Postgres 23514.
      if (Date.parse(startAt) >= Date.parse(endAt)) {
        throw new ValidationError("invalid window", [
          { field: "endAt", code: "INVALID", message: "endAt must be after startAt" },
        ]);
      }
      const scope = body.scope ?? {};

      const engagement = await deps.engagements.create({
        organizationId,
        engagementType,
        auditorAgency,
        scope,
        startAt,
        endAt,
        createdByUserId: userId,
      });
      await auditEngagementCreated(deps.audit, auditContextFor(request), {
        engagementId: engagement.engagementId,
        engagementType,
        scope,
        startAt,
        endAt,
      });
      await deps.notifier.notify({
        kind: "engagement.created",
        organizationId,
        resourceId: engagement.engagementId,
        severity: "warn",
      });
      return reply.code(201).send(engagement);
    },
  );

  app.patch(
    "/api/v1/engagements/:id",
    { preHandler: [requirePermission("engagement.manage") as PreHandler] },
    async (request, reply) => {
      actorOf(request.context);
      const { id: engagementId } = parse(EngagementIdParams, request.params);
      if (!(await deps.engagements.get(engagementId))) throw notFound("engagement");
      const body = parse(UpdateEngagementBody, request.body);
      const cancel = body.cancel === true;
      const endAt = body.endAt;
      const changedFields = [cancel ? "status" : undefined, endAt ? "endAt" : undefined].filter(
        (f): f is string => f !== undefined,
      );

      const updated = await deps.engagements.update(engagementId, { cancel, endAt });
      await auditEngagementUpdated(deps.audit, auditContextFor(request), {
        engagementId,
        cancelled: cancel,
        changedFields,
      });
      return reply.code(200).send(updated);
    },
  );

  app.post(
    "/api/v1/engagements/:id/auditors",
    { preHandler: [requirePermission("engagement.manage") as PreHandler] },
    async (request, reply) => {
      const { organizationId } = actorOf(request.context);
      const { id: engagementId } = parse(EngagementIdParams, request.params);
      const engagement = await deps.engagements.get(engagementId);
      if (!engagement) throw notFound("engagement");
      const { name, email } = parse(EnrollAuditorBody, request.body);

      // M3 owns the engagement scope; M2 mints the time-boxed magic-link session (D4 / §4.4).
      const { magicLinkToken } = await deps.auditorSessions.mintAuditorSession({
        engagementId,
        organizationId,
        identity: { name, email },
        window: { start: new Date(engagement.startAt), end: new Date(engagement.endAt) },
      });
      // The link reaches the auditor out of band. A delivery failure fails the enrolment: reporting an
      // auditor `pending` who was never sent anything is the defect this closes.
      if (deps.auditorLinkDelivery) {
        try {
          await deps.auditorLinkDelivery.deliver({
            organizationId,
            engagementId,
            auditorName: name,
            auditorEmail: email,
            token: magicLinkToken,
            expiresAt: new Date(engagement.endAt),
          });
        } catch {
          throw new ChartWardenError(
            "AUDITOR_LINK_DELIVERY_FAILED",
            "the auditor link could not be delivered; the enrolment was not recorded",
            503,
          );
        }
      }
      await deps.engagements.recordAuditorEnrolled(engagementId);
      await auditAuditorEnrolled(deps.audit, auditContextFor(request), {
        engagementId,
        auditorEmail: email,
      });
      // The magic-link token is delivered out-of-band (email) — never returned in the body or logged.
      return reply.code(201).send({ engagementId, status: "pending" });
    },
  );

  app.get(
    "/api/v1/engagements/:id/summary",
    { preHandler: [requirePermission("engagement.read") as PreHandler] },
    async (request) => {
      actorOf(request.context);
      const { id: engagementId } = parse(EngagementIdParams, request.params);
      const summary = await deps.engagements.summary(engagementId);
      if (!summary) throw notFound("engagement");
      return summary;
    },
  );
}
