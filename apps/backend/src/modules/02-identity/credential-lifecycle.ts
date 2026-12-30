import { randomBytes } from "node:crypto";
import type { AuditContext, AuditExecutor } from "@chartwarden/audit";
import { audit } from "@chartwarden/audit";
import type { IdentityCredentialAdmin } from "@chartwarden/auth";
import type { DbClient } from "@chartwarden/db";
import { schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { ChartWardenError } from "@chartwarden/types";
import { and, eq, ne, sql } from "drizzle-orm";
import type {
  MembershipRepository,
  ProposedRoleAttacher,
  ProposedRoleGuard,
  SessionWriter,
} from "./identity-ports";
import { holdsPortalAccountElsewhere } from "./portal-invitee-user";

export type CredentialState = "active" | "password_change_required";
export type CredentialStateReason = "admin_provisioned" | "admin_reset";

export interface CredentialLifecycleStore {
  organizationName(organizationId: string): Promise<string | null>;
  validateLocations(organizationId: string, locationIds: readonly string[]): Promise<boolean>;
  state(userId: string): Promise<{
    state: CredentialState;
    reason: string | null;
    version: number;
    emailVerified: boolean;
  } | null>;
  requirePasswordChange(userId: string, reason: CredentialStateReason): Promise<number | null>;
  /** Puts back what `requirePasswordChange` replaced, only while `flaggedVersion` is still current. */
  restoreCredentialState(
    userId: string,
    previous: {
      state: CredentialState;
      reason: string | null;
      version: number;
      emailVerified: boolean;
    },
    flaggedVersion: number,
  ): Promise<void>;
  completePasswordChange(userId: string, expectedVersion: number): Promise<boolean>;
  tenantResetEligibility(
    userId: string,
    organizationId: string,
  ): Promise<"eligible" | "not_member" | "shared_identity" | "inactive">;
}

export interface ProvisioningRoleResolver {
  resolveKeys(organizationId: string, roleIds: readonly string[]): Promise<readonly string[]>;
}

export interface UserProvisioningInput {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly name: string;
  readonly username: string;
  readonly email: string | null;
  readonly temporaryPassword: string;
  readonly roleIds: readonly string[];
  readonly defaultLocationIds: readonly string[];
  readonly auditContext: AuditContext;
}

export interface UserProvisioningResult {
  readonly userId: string;
  readonly membershipId: string;
  readonly name: string;
  readonly username: string;
  readonly email: string | null;
  readonly credentialState: "password_change_required";
  readonly roleIds: readonly string[];
  readonly defaultLocationIds: readonly string[];
}

export interface UserProvisioningService {
  provision(input: UserProvisioningInput): Promise<UserProvisioningResult>;
  /** Fixed-role, local-only clinician provisioning for the configured synthetic billing operator. */
  provisionSyntheticClinician(input: UserProvisioningInput): Promise<UserProvisioningResult>;
  resetPassword(input: {
    organizationId: string;
    actorUserId: string;
    targetUserId: string;
    temporaryPassword: string;
    auditContext: AuditContext;
  }): Promise<{ sessionsRevoked: true }>;
  resetPasswordGlobally(input: {
    actorUserId: string;
    targetUserId: string;
    temporaryPassword: string;
    auditContext: AuditContext;
  }): Promise<{ sessionsRevoked: true }>;
  completeRequiredChange(input: {
    userId: string;
    currentPassword: string;
    newPassword: string;
    requestHeaders: Headers;
    auditContext: AuditContext;
  }): Promise<{ signInRequired: true }>;
}

export function generateTemporaryPassword(): string {
  // 192 random bits plus characters from each commonly accepted class; returned exactly once.
  return `${randomBytes(24).toString("base64url")}aA1!`;
}

function credentialErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { code?: unknown; message?: unknown; body?: { code?: unknown } };
  if (typeof candidate.code === "string") return candidate.code;
  if (typeof candidate.body?.code === "string") return candidate.body.code;
  return typeof candidate.message === "string" ? candidate.message : null;
}

function asPasswordPolicyError(error: unknown): ChartWardenError | null {
  const code = credentialErrorCode(error);
  if (!code) return null;
  if (["PASSWORD_TOO_SHORT", "PASSWORD_TOO_LONG", "PASSWORD_COMPROMISED"].includes(code))
    return new ChartWardenError(code, "the password does not satisfy credential policy", 422);
  return null;
}

/**
 * True only for refusals raised before the new hash is stored. Any other failure (a dropped connection,
 * session revocation after the write) may leave the new password in place, so the flag must stay.
 */
function refusedBeforeWrite(error: unknown): boolean {
  if (asPasswordPolicyError(error)) return true;
  if (credentialErrorCode(error) === "CREDENTIAL_ACCOUNT_NOT_FOUND") return true;
  // Better Auth's breach check reports both an error response and an unreachable service this way.
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message.startsWith("Failed to check password");
}

/**
 * `validateLocations` is M1's published site read, injected by the composition root: M2 does not read M1's
 * `location` / `provider_entity` tables (scripts/check-table-ownership.ts).
 */
export function createDbCredentialLifecycleStore(
  db: DbClient,
  validateLocations: CredentialLifecycleStore["validateLocations"],
): CredentialLifecycleStore {
  return {
    async organizationName(organizationId) {
      // `organization` is RLS-scoped: a bare `db` read has no `app.org_id` and sees no row, so every
      // provisioning answered 404 "organization not found" (found hitting the route on the Docker stack).
      const [row] = await withOrgContext(db, { organizationId, userId: "" }, (tx) =>
        tx
          .select({ name: schema.organizations.displayName })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, organizationId))
          .limit(1),
      );
      return row?.name ?? null;
    },
    validateLocations,
    async state(userId) {
      const [row] = await db
        .select({
          state: schema.users.credentialState,
          reason: schema.users.credentialStateReason,
          version: schema.users.credentialVersion,
          emailVerified: schema.users.emailVerified,
        })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      return row ?? null;
    },
    async requirePasswordChange(userId, reason) {
      const rows = await db
        .update(schema.users)
        .set({
          credentialState: "password_change_required",
          credentialStateReason: reason,
          // An admin-set password: the address is to be verified again.
          emailVerified: false,
          credentialVersion: sql`${schema.users.credentialVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.users.id, userId), ne(schema.users.status, "deactivated")))
        .returning({ version: schema.users.credentialVersion });
      return rows[0]?.version ?? null;
    },
    async restoreCredentialState(userId, previous, flaggedVersion) {
      await db
        .update(schema.users)
        .set({
          credentialState: previous.state,
          credentialStateReason: previous.reason,
          credentialVersion: previous.version,
          emailVerified: previous.emailVerified,
          updatedAt: new Date(),
        })
        // Still flagged: a user who completed a change meanwhile must not be flagged again.
        .where(
          and(
            eq(schema.users.id, userId),
            eq(schema.users.credentialState, "password_change_required"),
            eq(schema.users.credentialVersion, flaggedVersion),
          ),
        );
    },
    async completePasswordChange(userId, expectedVersion) {
      const rows = await db
        .update(schema.users)
        .set({
          credentialState: "active",
          credentialStateReason: null,
          passwordChangedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.users.id, userId),
            eq(schema.users.credentialState, "password_change_required"),
            eq(schema.users.credentialVersion, expectedVersion),
          ),
        )
        .returning({ id: schema.users.id });
      return rows.length === 1;
    },
    async tenantResetEligibility(userId, organizationId) {
      const [user] = await db
        .select({ status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      if (!user) return "not_member";
      if (user.status === "deactivated" || user.status === "suspended") return "inactive";
      const result = await db.execute(
        sql`SELECT organization_id, status FROM m2_list_own_memberships(${userId}::uuid)`,
      );
      const live =
        (
          result as unknown as { rows?: { organization_id: string; status: string }[] }
        ).rows?.filter((row) => row.status !== "revoked") ?? [];
      if (!live.some((row) => row.organization_id === organizationId)) return "not_member";
      if (live.some((row) => row.organization_id !== organizationId)) return "shared_identity";
      // Tenant scoping covers every kind of account the user holds.
      if (await holdsPortalAccountElsewhere(db, userId, organizationId)) return "shared_identity";
      return "eligible";
    },
  };
}

export function createUserProvisioningService(deps: {
  credentials: IdentityCredentialAdmin;
  lifecycle: CredentialLifecycleStore;
  memberships: MembershipRepository;
  sessions: SessionWriter;
  roles: ProvisioningRoleResolver;
  roleGuard: ProposedRoleGuard;
  roleAttacher: ProposedRoleAttacher;
  audit: AuditExecutor;
  syntheticBillingPreparationAccess?: (organizationId: string, userId: string) => Promise<boolean>;
}): UserProvisioningService {
  const provision = async (
    input: UserProvisioningInput,
    syntheticClinician = false,
  ): Promise<UserProvisioningResult> => {
    if (input.roleIds.length === 0)
      throw new ChartWardenError("INVALID_ROLE", "at least one role is required", 422);
    const roleKeys = await deps.roles.resolveKeys(input.organizationId, input.roleIds);
    if (syntheticClinician) {
      if (
        !deps.syntheticBillingPreparationAccess ||
        !(await deps.syntheticBillingPreparationAccess(input.organizationId, input.actorUserId))
      ) {
        throw new ChartWardenError("NOT_FOUND", "user not found", 404);
      }
      if (
        input.email?.toLowerCase().endsWith("@claimmd-test.example.test") !== true ||
        roleKeys.length !== 1 ||
        roleKeys[0] !== "medical_director" ||
        !deps.roleAttacher.attachSyntheticClinician
      ) {
        throw new ChartWardenError(
          "SYNTHETIC_CLINICIAN_PROVISIONING_REFUSED",
          "the isolated test lane permits only one reserved synthetic Medical Director account",
          422,
        );
      }
    } else {
      await deps.roleGuard.assertProposable({
        organizationId: input.organizationId,
        inviterUserId: input.actorUserId,
        roleKeys,
        auditContext: input.auditContext,
      });
    }
    if (!(await deps.lifecycle.validateLocations(input.organizationId, input.defaultLocationIds)))
      throw new ChartWardenError("INVALID_LOCATION", "one or more locations are unavailable", 422);
    const organizationName = await deps.lifecycle.organizationName(input.organizationId);
    if (!organizationName) throw new ChartWardenError("NOT_FOUND", "organization not found", 404);

    let userId: string;
    try {
      ({ userId } = await deps.credentials.provision({
        name: input.name,
        username: input.username,
        email: input.email,
        password: input.temporaryPassword,
      }));
    } catch (error) {
      const policy = asPasswordPolicyError(error);
      if (policy) throw policy;
      // Deliberately does not reveal whether a username or email belongs to another tenant.
      throw new ChartWardenError("IDENTITY_CONFLICT", "the requested identity is unavailable", 409);
    }

    let membershipId: string | null = null;
    try {
      const membership = await deps.memberships.create({
        userId,
        organizationId: input.organizationId,
        organizationName,
        defaultLocationIds: [...input.defaultLocationIds],
      });
      membershipId = membership.membershipId;
      const attached = syntheticClinician
        ? await deps.roleAttacher.attachSyntheticClinician!({
            organizationId: input.organizationId,
            membershipId,
            grantedByUserId: input.actorUserId,
          })
        : await deps.roleAttacher.attach({
            organizationId: input.organizationId,
            membershipId,
            roleKeys,
            grantedByUserId: input.actorUserId,
          });
      if (attached.unresolved.length > 0 || attached.attached.length !== roleKeys.length)
        throw new ChartWardenError("ROLE_ASSIGNMENT_FAILED", "roles could not be assigned", 409);
      await audit(deps.audit, input.auditContext, {
        eventType: "m2.user.provisioned",
        resourceKind: "user",
        resourceId: userId,
        outcome: "success",
        retentionClass: "compliance",
        after: {
          organizationId: input.organizationId,
          membershipId,
          roleIds: [...input.roleIds],
          credentialState: "password_change_required",
        },
      });
      return {
        userId,
        membershipId,
        name: input.name,
        username: input.username,
        email: input.email,
        credentialState: "password_change_required",
        roleIds: [...input.roleIds],
        defaultLocationIds: [...input.defaultLocationIds],
      };
    } catch (error) {
      if (membershipId)
        await Promise.resolve(deps.memberships.removeProvisioned(membershipId)).catch(
          () => undefined,
        );
      await deps.credentials.deleteProvisionedIdentity(userId).catch(() => undefined);
      throw error;
    }
  };

  // The flag is set first, so a temporary password is never live without it, and put back when the
  // password was refused.
  const resetCredential = async (userId: string, temporaryPassword: string): Promise<number> => {
    const previous = await deps.lifecycle.state(userId);
    const version = await deps.lifecycle.requirePasswordChange(userId, "admin_reset");
    if (version === null) throw new ChartWardenError("NOT_FOUND", "user not found", 404);
    try {
      await deps.credentials.replacePassword(userId, temporaryPassword);
    } catch (error) {
      // A version gap means another reset landed after the read; its flag is not ours to undo.
      if (previous?.version === version - 1 && refusedBeforeWrite(error)) {
        // If the restore itself fails the flag stays, and the refusal is still what gets reported.
        await deps.lifecycle
          .restoreCredentialState(userId, previous, version)
          .catch(() => undefined);
      }
      throw asPasswordPolicyError(error) ?? error;
    }
    return version;
  };

  return {
    provision: (input) => provision(input),
    provisionSyntheticClinician: (input) => provision(input, true),

    async resetPassword(input) {
      const eligibility = await deps.lifecycle.tenantResetEligibility(
        input.targetUserId,
        input.organizationId,
      );
      if (eligibility === "not_member")
        throw new ChartWardenError("NOT_FOUND", "user not found", 404);
      if (eligibility === "shared_identity")
        throw new ChartWardenError(
          "SHARED_IDENTITY_RESET_RESTRICTED",
          "this account requires a platform-authorized reset",
          403,
        );
      if (eligibility === "inactive")
        throw new ChartWardenError("USER_INACTIVE", "inactive users cannot be reset", 409);
      const version = await resetCredential(input.targetUserId, input.temporaryPassword);
      await audit(deps.audit, input.auditContext, {
        eventType: "m2.user.password_reset",
        resourceKind: "user",
        resourceId: input.targetUserId,
        outcome: "success",
        retentionClass: "compliance",
        after: { organizationId: input.organizationId, credentialVersion: version },
      });
      return { sessionsRevoked: true };
    },

    async resetPasswordGlobally(input) {
      const version = await resetCredential(input.targetUserId, input.temporaryPassword);
      await audit(deps.audit, input.auditContext, {
        eventType: "m2.user.password_reset",
        resourceKind: "user",
        resourceId: input.targetUserId,
        outcome: "success",
        retentionClass: "compliance",
        after: { scope: "platform", credentialVersion: version },
      });
      return { sessionsRevoked: true };
    },

    async completeRequiredChange(input) {
      const current = await deps.lifecycle.state(input.userId);
      if (!current || current.state !== "password_change_required")
        throw new ChartWardenError(
          "CREDENTIAL_ALREADY_ROTATED",
          "password change is not required",
          409,
        );
      // A required password change happens before organization selection, so its session normally
      // carries no organizationId. Passing that null scope to the org-scoped audit executor makes it
      // open an RLS transaction with an empty app.org_id; PostgreSQL then fails the policy's UUID cast
      // after the password and credential state have already changed. Resolve every non-revoked
      // membership first so the global credential rotation is visible to each affected tenant.
      const auditContexts = input.auditContext.organizationId
        ? [input.auditContext]
        : [
            ...new Set(
              (await deps.memberships.listForUser(input.userId))
                .filter((membership) => membership.status !== "revoked")
                .map((membership) => membership.organizationId),
            ),
          ].map((organizationId) => ({ ...input.auditContext, organizationId }));
      if (auditContexts.length === 0)
        throw new ChartWardenError(
          "CREDENTIAL_SCOPE_UNAVAILABLE",
          "no organization is available for the password change audit",
          409,
        );
      try {
        await deps.credentials.changeOwnPassword({
          currentPassword: input.currentPassword,
          newPassword: input.newPassword,
          requestHeaders: input.requestHeaders,
        });
      } catch (error) {
        const policy = asPasswordPolicyError(error);
        if (policy) throw policy;
        throw new ChartWardenError("INVALID_CURRENT_PASSWORD", "password change was refused", 400);
      }
      const completed = await deps.lifecycle.completePasswordChange(input.userId, current.version);
      await deps.sessions.revokeAllForUser(input.userId);
      if (!completed)
        throw new ChartWardenError(
          "CREDENTIAL_STATE_CHANGED",
          "credential state changed concurrently; sign in and retry",
          409,
        );
      for (const auditContext of auditContexts) {
        await audit(deps.audit, auditContext, {
          eventType: "m2.user.password_change_completed",
          resourceKind: "user",
          resourceId: input.userId,
          outcome: "success",
          retentionClass: "compliance",
          after: { credentialVersion: current.version },
        });
      }
      return { signInRequired: true };
    },
  };
}
