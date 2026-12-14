// apps/backend/src/modules/02-identity/routes/identity-routes.ts — M2-T06 identity route
// inventory (M2 spec §4.1–4.2; proves the §7.1, §7.2, §7.5, §7.6 happy paths).
//
// The ChartWarden-specific `/api/v1/*` identity routes M2 owns as hand-written Fastify routes
// (the auth primitives — sign-in, 2FA enroll/verify §7.4, passkey enroll/login §7.3 — are
// Better-Auth-mounted at `/api/auth/*` by the vendor adapter in packages/auth, M2-T01; the
// step-up routes are M2-T05; the auditor-invite route is M3-owned per D4 — see §4.1):
//
//   GET    /api/v1/auth/memberships           list own memberships (pre-org)          §7.2
//   GET    /api/v1/auth/csrf                  bootstrap native double-submit nonce     ADR-0072
//   POST   /api/v1/auth/select-organization   bind the session to one org (one-time)  §7.2
//   POST   /api/v1/orgs/:id/invitations       invite a user to an org                 §7.1
//   POST   /api/v1/invitations/accept         consume an invite token → membership    §7.1
//   DELETE /api/v1/orgs/:id/invitations/:invId rescind a pending invite
//   GET    /api/v1/orgs/:id/members           list an org's memberships               §7.5
//   PATCH  /api/v1/orgs/:id/members/:mId       suspend / reinstate / re-scope          §7.5
//   DELETE /api/v1/orgs/:id/members/:mId       revoke a membership (reap its sessions) §7.5
//   POST   /api/v1/users/:id/deactivate       full offboard (disable creds everywhere)§7.5
//   POST   /api/v1/collaborators/invite       mint a per-patient magic-link           §7.6
//   POST   /api/v1/collaborators/consume      consume the link → scoped session       §7.6
//
// Every route sits BEHIND the REAL Authorization Contract (as of M3-T10): admin routes gate on
// the §4.7 permission keys via `requirePermission`, and the per-patient collaborator route on
// the `caseload_membership` ABAC predicate via `requireAbac` (both from @chartwarden/auth, a
// foundation-helper package every module may consume). The M1 deny-stub forward-seam is retired.
// Every mutation is audited at `compliance` retention through the mandated audit() helper (the
// field denylist runs there — the invitee email is redacted). Org binding is server-side only:
// an admin route additionally asserts the session's bound org === the path org, so a token
// replay with an altered org cannot act cross-tenant (§7.12).
import type { AuditContext, AuditExecutor } from "@chartwarden/audit";
import {
  CredentialThrottleError,
  hasOrgWideScope,
  ipPrefixOf,
  requireAbac,
  requirePermission,
  requireSession,
  resolveActorPermissions,
} from "@chartwarden/auth";
import { ChartWardenError, ForbiddenError, ValidationError } from "@chartwarden/types";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  type SessionUnlockOutcome,
  auditInvitationRescinded,
  auditMembershipAccepted,
  auditMembershipRevoked,
  auditMembershipStatusChanged,
  auditRolesAttachedOnAccept,
  auditSessionUnlock,
  auditUserDeactivated,
  auditUserInvited,
  unlockAuditEvent,
} from "../audit/identity-audit";
import {
  type Actor,
  type IdentityRouteDeps,
  type InvitationDetail,
  LinkError,
  type MembershipRecord,
  type MembershipStatus,
  type MembershipView,
} from "../identity-ports";
import { mfaEnrolmentRequired } from "../mfa-enrolment-gate";
import { UNLOCK_ATTEMPT_LIMIT } from "../unlock-guard";
import { registerLinkRoutes } from "./link-routes";
import {
  auditContextFor,
  linkErrorToHttp,
  publishM2,
  readString,
  resolveActor,
  unavailable,
} from "./route-helpers";

/** Spec §4.2 / §7.12 domain errors carried in the standard envelope (code + status). */
const noActiveMembership = () =>
  new ChartWardenError("NO_ACTIVE_MEMBERSHIP", "no active membership in the chosen org", 403);
const orgAlreadyBound = () =>
  new ChartWardenError("ORG_ALREADY_BOUND", "session already org-scoped; re-login to switch", 409);
const organizationNotActive = () =>
  new ChartWardenError(
    "ORGANIZATION_NOT_ACTIVE",
    "this organization is not active; sign-in is refused (§11 D19 auth-time enforcement)",
    403,
  );
const pendingInviteExists = () =>
  new ChartWardenError(
    "PENDING_INVITE_EXISTS",
    "a pending invite already exists for this email",
    409,
  );
const invitationEmailMismatch = () =>
  new ChartWardenError(
    "INVITATION_EMAIL_MISMATCH",
    "this invitation was issued to a different email address than the signed-in account",
    403,
  );
const lastAdminLockout = () =>
  new ChartWardenError(
    "LAST_ADMIN",
    "refusing to leave the org with zero active admins (platform_ops override required)",
    409,
  );

const MAX_UNLOCK_PASSWORD_LENGTH = 256;
const MAX_EMAIL_LENGTH = 320;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/** A well-formed invite address, normalized (trim + lowercase) at the boundary so storage and lookups agree. */
function readInviteEmail(body: unknown): string {
  const raw = readString(body, "email");
  const email = normalizeEmail(raw);
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
    throw new ValidationError("invalid email", [
      { field: "email", code: "INVALID", message: "email must be a valid address" },
    ]);
  }
  return email;
}

/** 422 unless every id is a location of `orgId` (M1's site read); fail closed when no reader is bound. */
async function assertLocationsInOrg(
  deps: IdentityRouteDeps,
  orgId: string,
  field: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  if (!deps.validateLocations) {
    throw unavailable(
      "LOCATION_VALIDATION_UNAVAILABLE",
      "this deployment cannot verify locations; omit location ids",
    );
  }
  if (!(await deps.validateLocations(orgId, ids))) {
    throw new ChartWardenError(
      "INVALID_LOCATION",
      `${field}: one or more locations are unavailable`,
      422,
    );
  }
}

/**
 * The org's display name, for the invitation the invitee actually reads (TASK-030).
 *
 * Both invitation routes used to take this from `request.context.attributes.organizationName` and
 * fall back to the literal `"Organization"`. Nothing has ever written that attribute (F-030), so the
 * fallback was not a fallback — it was the only branch. Every ChartWarden invitation row was stored with
 * the name `Organization`, the pre-auth `GET /invitations/:token` preview served that back to the
 * invitee's browser, and the email said "You've been invited to join your organization".
 *
 * Resolved instead from the INVITER's own active membership in the org they are inviting into. They
 * necessarily have one: `member.invite` was granted in this org and `assertOrgMatch` has already
 * bound the route's `:id` to the session's org. That makes the lookup org-scoped by construction —
 * no cross-tenant read, and no new dependency; the same `findActive` the `/auth/context` projection
 * already reads the name through.
 */
async function organizationNameFor(
  deps: IdentityRouteDeps,
  userId: string,
  organizationId: string,
): Promise<string | undefined> {
  const membership = await deps.memberships.findActive(userId, organizationId);
  // Undefined rather than a placeholder: the callers decide what an unresolvable name means, and
  // neither of them may fail a durably-recorded invite over a display string.
  return membership?.organizationName || undefined;
}

const toView = (r: MembershipRecord): MembershipView => ({
  membershipId: r.membershipId,
  userId: r.userId,
  organizationId: r.organizationId,
  organizationName: r.organizationName,
  status: r.status,
  isAdmin: r.isAdmin,
  defaultLocationIds: r.defaultLocationIds,
  displayName: r.displayName ?? null,
  email: r.email ?? null,
  username: r.username ?? null,
  credentialState: r.credentialState ?? "active",
  lastLoginAt: r.lastLoginAt ?? null,
  accountStatus: r.accountStatus ?? null,
});

/** Read an optional string[] field (defaults to []). */
function readStringArray(body: unknown, field: string): string[] {
  const value = (body as Record<string, unknown> | null)?.[field];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new ValidationError(`invalid ${field}`, [
      { field, code: "INVALID", message: `${field} must be an array of strings` },
    ]);
  }
  return value as string[];
}

/** Assert the acting admin's bound org matches the path org (server-side org binding, §7.12). */
function assertOrgMatch(request: FastifyRequest, pathOrgId: string): void {
  if (request.context.organizationId !== pathOrgId) {
    throw new ChartWardenError("FORBIDDEN", "admin actions are scoped to the bound org", 403);
  }
}

/**
 * TASK-030 — best-effort email delivery + the admin-visible link fallback. No vendor sender is wired
 * yet (M36's transport no-ops in production, logs in dev), so a delivery failure must never surface
 * as a 5xx on a request whose invite was already durably recorded; the returned `inviteUrl` — echoed
 * to the inviting admin, who already holds `member.invite` — is the fallback until one is.
 */
async function deliverInvite(
  deps: IdentityRouteDeps,
  organizationId: string,
  organizationName: string | undefined,
  email: string,
  token: string,
): Promise<string | undefined> {
  const origin = (await deps.appOriginFor?.(organizationId)) ?? deps.webAppBaseUrl;
  const inviteUrl = origin ? `${origin.replace(/\/$/, "")}/invite/${token}` : undefined;
  if (deps.emailTransport && inviteUrl) {
    const orgName = organizationName ?? "your organization";
    try {
      await deps.emailTransport.send({
        to: email,
        subject: "You're invited to ChartWarden",
        text: `You've been invited to join ${orgName} on ChartWarden. Accept your invitation using this link (it expires in 72 hours):\n\n${inviteUrl}\n\nIf you weren't expecting this, you can ignore this email.`,
      });
    } catch {
      // Swallow: see the doc comment above.
    }
  }
  return inviteUrl;
}

export function registerIdentityRoutes(app: FastifyInstance, deps: IdentityRouteDeps): void {
  // Authenticated CSRF bootstrap for native cookie transport. The global CSRF onRequest hook has
  // already selected an existing nonce or staged a fresh `chartwarden_csrf` Set-Cookie. Returning that
  // exact value lets a non-browser client construct BOTH halves of the existing double-submit proof;
  // it grants no identity/org/role fact, mutates no state and changes no browser behavior.
  app.get("/api/v1/auth/csrf", async (request, reply) => {
    await resolveActor(deps, request); // real Better Auth session required; pre-org is allowed
    const token = request.__csrfCookieToken;
    if (typeof token !== "string") {
      throw new ChartWardenError(
        "CSRF_BOOTSTRAP_UNAVAILABLE",
        "CSRF protection is unavailable",
        503,
      );
    }
    reply.header("Cache-Control", "no-store, max-age=0");
    reply.header("Pragma", "no-cache");
    reply.header("Vary", "Cookie");
    return { token };
  });

  // --- §7.2 Traveling nurse: list memberships, then bind exactly one org ------------------
  app.get("/api/v1/auth/memberships", async (request) => {
    const actor = await resolveActor(deps, request);
    const rows = await deps.memberships.listForUser(actor.userId);
    return { memberships: rows.map(toView) };
  });

  // --- Actor context: the app shell's role/membership enrichment surface (M2↔M3 seam, FB-T15) ---
  // Read-only projection of the authenticated actor for the web shell: identity + the active
  // membership + the M3-resolved role keys + the effective permission keys (Role-Home / nav
  // gating). The roles come from the actor context the authenticate hook fills via the M2↔M3
  // ActorEnrichment seam; the permissions come through the SAME resolver `requirePermission`
  // gates on, so the shell only ever REFLECTS server-side grants — the server stays the sole
  // enforcer (no new authz). A pre-org session resolves with no org/membership/roles/permissions;
  // unauthenticated fails closed (401), matching `/auth/memberships`.
  app.get("/api/v1/auth/context", async (request) => {
    const actor = await resolveActor(deps, request);
    const orgId = actor.organizationId;
    const membership = orgId ? await deps.memberships.findActive(actor.userId, orgId) : null;
    const permissions = orgId
      ? [...(await resolveActorPermissions({ organizationId: orgId, userId: actor.userId }))]
      : [];
    // The shell's "is this organization still being onboarded?" signal: the authenticate hook's own cached answer. A session
    // with no organization yet is confined by nothing, so it reads `live`.
    const confined = orgId ? ((await deps.organizationStage?.isConfined(orgId)) ?? false) : false;
    const syntheticBillingPreparation = orgId
      ? ((await deps.organizationStage?.isSyntheticBillingPreparation?.(orgId, actor.userId)) ??
        (await deps.organizationStage?.isSyntheticBillingTest?.(orgId, actor.userId)) ??
        false)
      : false;
    const syntheticClinicalPreparation = orgId
      ? ((await deps.organizationStage?.isSyntheticClinicalPreparation?.(orgId, actor.userId)) ??
        false)
      : false;
    return {
      userId: actor.userId,
      organizationId: orgId,
      organizationName: membership?.organizationName ?? null,
      membershipId: membership?.membershipId ?? null,
      displayName: membership?.displayName ?? null,
      roles: [...actor.roles],
      providerEntityIds: [...request.context.providerEntityIds],
      locationIds: [...request.context.locationIds],
      orgWidePatientScope: hasOrgWideScope(actor.roles),
      isAdmin: membership?.isAdmin ?? false,
      permissions,
      organizationStage: confined ? "onboarding" : "live",
      syntheticBillingPreparation,
      syntheticClinicalPreparation,
    };
  });

  app.post("/api/v1/auth/select-organization", async (request, reply) => {
    const actor = await resolveActor(deps, request);
    const organizationId = readString(request.body, "organizationId");
    if (actor.organizationId) throw orgAlreadyBound(); // one-time binding (§4.2)
    // ADR-0049 D4 — on a tenant host the session's org is pinned to that host: the picker becomes navigation between
    // hosts, not an in-session switch. The key is stamped by the tenant-host guard (bootstrap/tenant-host.ts) from the
    // host's own resolution, never from the request body; absent in single-host mode.
    const hostOrganizationId = request.context.attributes?.tenantHostOrgId;
    if (typeof hostOrganizationId === "string" && hostOrganizationId !== organizationId) {
      throw new ChartWardenError(
        "TENANT_HOST_MISMATCH",
        "this address serves a different organization; sign in on that organization's address",
        403,
      );
    }

    const membership = await deps.memberships.findActive(actor.userId, organizationId);
    if (!membership) throw noActiveMembership();

    if (deps.organizations) {
      const status = await deps.organizations.getStatus(organizationId);
      if (status !== null && status !== "active") {
        // A `created` organization whose tenant is still onboarding is admitted so its first admin can finish onboarding;
        // the authenticate hook confines that session to the onboarding routes. Suspended and closed are never reopened.
        const onboardingSignIn =
          status === "created" && (await deps.onboardingTenants?.isOnboarding(organizationId));
        if (!onboardingSignIn) throw organizationNotActive();
      }
    }

    // GAP-005 - the MFA matrix is checked BEFORE the org is bound: a password alone binds nothing. The membership
    // id (not the session) names the roles, because the session is not org-bound yet.
    if (deps.mfaGate) {
      const verdict = await deps.mfaGate.forMembership({
        userId: actor.userId,
        sessionId: actor.sessionId,
        organizationId,
        membershipId: membership.membershipId,
      });
      if (!verdict.satisfied) {
        // CW-AC-45 - the usual first refusal: audited off the request path, never allowed to change the answer.
        const refusal = {
          userId: actor.userId,
          sessionId: actor.sessionId,
          organizationId,
          requirement: verdict.requirement,
          reason: verdict.reason ?? "not_enrolled",
          method: request.method,
          routeTemplate: request.routeOptions?.url ?? "/api/v1/auth/select-organization",
          ipPrefix: ipPrefixOf(request.ip ?? ""),
        };
        void Promise.resolve()
          .then(() => deps.mfaGate?.onRefused?.(refusal))
          .catch(() => undefined);
        throw mfaEnrolmentRequired(verdict.requirement, verdict.reason);
      }
    }

    const binding = await deps.sessions.bindOrganization({
      sessionId: actor.sessionId,
      organizationId,
      organizationName: membership.organizationName,
    });
    await publishM2(deps, {
      eventName: "m2.session.created",
      payload: { sessionId: actor.sessionId, userId: actor.userId, organizationId },
      organizationId,
      aggregateKind: "session",
      aggregateId: actor.sessionId,
    });
    return reply.code(200).send(binding);
  });

  // #589 - screen-lock unlock: re-authenticate the CURRENT session. Verifies the password for the session's own user
  // and mints nothing, so the session id, active org and step-up freshness all survive. Going through Better Auth's
  // sign-in instead created a second, org-less session whose first org-scoped call 401'd (-> /expired, drafts wiped).
  //
  // Brute force: this sits behind an already-stolen cookie in the worst case, so the budget is strict (unlock-guard.ts):
  // each attempt is RESERVED before the hash (parallel guesses cannot overdraw it), a correct password refunds it, the
  // final failed attempt ENDS the session (as step-up does), and a counter-store outage fails closed.
  app.post("/api/v1/auth/unlock", async (request, reply) => {
    const actor = await resolveActor(deps, request);
    const password = readString(request.body, "password");
    // Better Auth caps passwords at 128; anything longer is no real password and must not reach the scrypt hash.
    if (password.length > MAX_UNLOCK_PASSWORD_LENGTH) {
      throw new ValidationError("invalid password", [
        { field: "password", code: "TOO_LONG", message: "password is too long" },
      ]);
    }
    if (!deps.passwordVerifier || !deps.unlockGuard) {
      throw unavailable("UNLOCK_UNAVAILABLE", "screen unlock is not available in this deployment");
    }
    // An org-less session (enrolment-stage auditor, password-change session) has no tenant to audit against, so its
    // row goes to the platform-scoped writer (#602); with no sink bound there is nothing to write to.
    const record = async (result: SessionUnlockOutcome): Promise<void> => {
      if (!actor.organizationId) {
        await deps.platformUnlockAudit?.({
          ...unlockAuditEvent(result),
          sessionId: actor.sessionId,
          userId: actor.userId,
          correlationId: request.context.correlationId,
        });
        return;
      }
      await auditSessionUnlock(
        deps.audit,
        auditContextFor(request, { organizationId: actor.organizationId, userId: actor.userId }),
        { sessionId: actor.sessionId, organizationId: actor.organizationId, result },
      );
    };

    // An SSO-only / link-session account has no password to check: say so, and spend none of the budget on it.
    if (
      deps.passwordVerifier.hasPassword &&
      !(await deps.passwordVerifier.hasPassword(actor.userId))
    ) {
      throw new ChartWardenError(
        "UNLOCK_NO_PASSWORD",
        "this account has no password; sign out and sign in again",
        409,
      );
    }
    // A session already locked out stays refused until it is gone, even if its revoke failed (see unlock-guard.ts).
    const refuseLockedSession = async (): Promise<never> => {
      try {
        await deps.sessions.revokeSession(actor.sessionId);
      } catch (err) {
        request.log.error(
          { err, sessionId: actor.sessionId },
          "unlock lockout revoke retry failed",
        );
      }
      throw new ChartWardenError(
        "UNLOCK_LOCKED_OUT",
        "too many failed unlock attempts; this session has ended - sign in again",
        423,
      );
    };
    if (await deps.unlockGuard.isSessionLocked(actor.sessionId)) return refuseLockedSession();

    const attempt = await deps.unlockGuard.reserve(actor.userId);
    // Re-check AFTER reserving: a lockout that raced this request has already cleared the counter, so the reservation
    // above may be a fresh attempt on a dead session - the marker, written before the clear, is what refuses it.
    if (await deps.unlockGuard.isSessionLocked(actor.sessionId)) return refuseLockedSession();
    if (!attempt.allowed) {
      // One audit row per window, not per request: a held cookie hammering past the limit must not amplify into
      // unbounded compliance rows (the lockout row already records the event that matters).
      if (attempt.attempt === UNLOCK_ATTEMPT_LIMIT + 1) await record("throttled");
      const retryAfter = await deps.unlockGuard.retryAfterSeconds(actor.userId);
      reply.header("Retry-After", String(retryAfter));
      throw new CredentialThrottleError(retryAfter);
    }

    const ok = await deps.passwordVerifier.verify({ userId: actor.userId, password });
    if (!ok) {
      if (attempt.last) {
        // Mark the session locked FIRST, then refund the shared budget (so the user's next session is not told to wait),
        // then kill the session. The marker keeps in-flight requests and a failed revoke from reopening the door
        // (see unlock-guard.ts). The audit rows are still written, but a failure there is logged, not allowed to hide the 423.
        // The revoke never waits on the marker: a counter-store blip here must not leave the session alive.
        let markerError: unknown;
        try {
          await deps.unlockGuard.lockSession(actor.sessionId);
        } catch (err) {
          markerError = err;
        }
        let revokeError: unknown;
        try {
          await deps.sessions.revokeSession(actor.sessionId);
        } catch (err) {
          revokeError = err;
        }
        // Refund the shared budget only once the session is known locked (marker) or dead (revoke). If both failed it
        // is alive and unmarked, so the spent counter is all that still stands between it and a fresh budget.
        if (markerError) {
          request.log.error(
            { err: markerError, sessionId: actor.sessionId },
            "unlock lock marker write failed",
          );
        }
        if (!markerError || !revokeError) {
          try {
            await deps.unlockGuard.release(actor.userId);
          } catch (err) {
            // Fail closed: the counter stays spent. It must not hide the lockout outcome or its audit rows.
            request.log.error({ err, sessionId: actor.sessionId }, "unlock budget refund failed");
          }
        }
        if (revokeError) throw revokeError;
        try {
          await record("failed");
          await record("locked_out");
        } catch (err) {
          request.log.error(
            { err, sessionId: actor.sessionId },
            "unlock lockout audit write failed",
          );
        }
        throw new ChartWardenError(
          "UNLOCK_LOCKED_OUT",
          "too many failed unlock attempts; this session has ended - sign in again",
          423,
        );
      }
      await record("failed");
      throw new ChartWardenError("INVALID_CREDENTIALS", "that password did not match", 401);
    }

    // A lockout may have landed while this (correct) guess was being hashed: that session is dead, not unlocked.
    if (await deps.unlockGuard.isSessionLocked(actor.sessionId)) return refuseLockedSession();
    await deps.unlockGuard.release(actor.userId);
    await record("unlocked");
    if (actor.organizationId) {
      await publishM2(deps, {
        eventName: "m2.session.unlocked",
        payload: {
          sessionId: actor.sessionId,
          userId: actor.userId,
          organizationId: actor.organizationId,
        },
        organizationId: actor.organizationId,
        aggregateKind: "session",
        aggregateId: actor.sessionId,
      });
    }
    return reply
      .code(200)
      .send({ sessionId: actor.sessionId, activeOrganizationId: actor.organizationId });
  });

  // --- §7.1 Invite & onboard a clinician -------------------------------------------------
  // The invitation response carries the link (a bearer credential): the double-submit fence stays, the body is never
  // stored for replay and never cached.
  const NO_REPLAY = { config: { idempotencyReplayMode: "conflict" as const } };
  app.post("/api/v1/orgs/:id/invitations", NO_REPLAY, async (request, reply) => {
    await requirePermission("member.invite")(request);
    const orgId = (request.params as { id: string }).id;
    assertOrgMatch(request, orgId);
    const actor = await resolveActor(deps, request);

    const email = readInviteEmail(request.body);
    const proposedRoleKeys = readStringArray(request.body, "proposedRoleKeys");
    const proposedDefaultLocationIds = readStringArray(request.body, "proposedDefaultLocationIds");
    const providerId = (request.body as Record<string, unknown>).proposedDefaultProviderEntityId;
    await assertLocationsInOrg(
      deps,
      orgId,
      "proposedDefaultLocationIds",
      proposedDefaultLocationIds,
    );

    if (await deps.invitations.pendingExists(orgId, email)) throw pendingInviteExists();

    // GAP-008 — a proposal is a deferred role grant: it needs `role.assign` and may not exceed the
    // inviter's own permissions (anti-escalation §6), checked HERE and again when accept attaches it.
    // No guard bound ⇒ refuse rather than store an unchecked proposal.
    if (proposedRoleKeys.length > 0) {
      if (!deps.proposedRoleGuard) {
        throw unavailable(
          "ROLE_PROPOSAL_UNAVAILABLE",
          "this deployment cannot verify proposed roles; invite without proposedRoleKeys",
        );
      }
      await deps.proposedRoleGuard.assertProposable({
        organizationId: orgId,
        inviterUserId: actor.userId,
        roleKeys: proposedRoleKeys,
        auditContext: auditContextFor(request, { organizationId: orgId, userId: actor.userId }),
      });
    }

    const orgName = await organizationNameFor(deps, actor.userId, orgId);
    const created = await deps.invitations.create({
      organizationId: orgId,
      organizationName: orgName ?? "Organization",
      email,
      proposedRoleKeys,
      defaultLocationIds: proposedDefaultLocationIds,
      inviterId: actor.userId,
      ...(typeof providerId === "string" ? { proposedProviderEntityId: providerId } : {}),
    });

    await auditUserInvited(
      deps.audit,
      auditContextFor(request, { organizationId: orgId, userId: actor.userId }),
      { invitationId: created.invitationId, organizationId: orgId, email },
    );
    // Email is deliberately NOT in the payload: the audit trail redacts it through the field
    // denylist, and an outbox row has no equivalent protection.
    await publishM2(deps, {
      eventName: "m2.user.invited",
      payload: { invitationId: created.invitationId, organizationId: orgId },
      organizationId: orgId,
      aggregateKind: "organization_invitation",
      aggregateId: created.invitationId,
    });
    const inviteUrl = await deliverInvite(deps, orgId, orgName, email, created.token);
    reply.header("cache-control", "no-store");
    return reply.code(201).send({
      invitationId: created.invitationId,
      expiresAt: created.expiresAt,
      ...(inviteUrl ? { inviteUrl } : {}),
    });
  });

  // TASK-030 — the org's invitation roster (Staff Management pending-invite list).
  app.get("/api/v1/orgs/:id/invitations", async (request) => {
    await requirePermission("member.invite")(request);
    const orgId = (request.params as { id: string }).id;
    assertOrgMatch(request, orgId);
    return { invitations: await deps.invitations.list(orgId) };
  });

  // TASK-030 — re-mint a pending invite's token + expiry (invalidates the prior link) and re-deliver it.
  app.post("/api/v1/orgs/:id/invitations/:invId/resend", NO_REPLAY, async (request, reply) => {
    await requirePermission("member.invite")(request);
    const { id: orgId, invId } = request.params as { id: string; invId: string };
    assertOrgMatch(request, orgId);
    const actor = await resolveActor(deps, request);

    const roster = await deps.invitations.list(orgId);
    const target = roster.find((i) => i.invitationId === invId);
    if (!target) throw new ChartWardenError("NOT_FOUND", "invitation not found", 404);

    const reminted = await deps.invitations.resend(invId);
    if (!reminted) {
      throw new ChartWardenError("NOT_FOUND", "invitation is no longer pending", 404);
    }
    await auditUserInvited(
      deps.audit,
      auditContextFor(request, { organizationId: orgId, userId: actor.userId }),
      { invitationId: invId, organizationId: orgId, email: target.email },
    );
    await publishM2(deps, {
      eventName: "m2.user.invited",
      payload: { invitationId: invId, organizationId: orgId },
      organizationId: orgId,
      aggregateKind: "organization_invitation",
      aggregateId: invId,
    });
    const orgName = await organizationNameFor(deps, actor.userId, orgId);
    const inviteUrl = await deliverInvite(deps, orgId, orgName, target.email, reminted.token);
    reply.header("cache-control", "no-store");
    return reply.code(200).send({
      invitationId: reminted.invitationId,
      expiresAt: reminted.expiresAt,
      ...(inviteUrl ? { inviteUrl } : {}),
    });
  });

  // TASK-030 — pre-auth preview of a still-pending token's target, so the invitee's browser can
  // pre-fill a sign-up form BEFORE an account (and therefore a session) exists to call `accept` through.
  app.get("/api/v1/invitations/:token", async (request) => {
    const { token } = request.params as { token: string };
    let detail: InvitationDetail;
    try {
      detail = await deps.invitations.peek(token);
    } catch (err) {
      if (err instanceof LinkError) throw linkErrorToHttp(err);
      throw err;
    }
    return { email: detail.email, organizationName: detail.organizationName };
  });

  app.post("/api/v1/invitations/accept", async (request, reply) => {
    // Auth column `none`: the just-signed-up invitee (Better Auth) presents the token.
    const actor = await resolveActor(deps, request);
    const token = readString(request.body, "token");

    // GAP-009 — the token must be redeemed by the account it was issued to. Compared BEFORE the atomic
    // consume (via the non-consuming peek) so a wrong-account attempt does not burn the one-time token.
    // Fail closed when no identity reader is bound. `email_verified` is not required to ARRIVE here (the
    // invite sign-up creates unverified accounts); a successful accept is what verifies it, below.
    if (!deps.userIdentity) {
      throw unavailable(
        "INVITATION_ACCEPT_UNAVAILABLE",
        "this deployment cannot verify the invitee's email",
      );
    }
    let peeked: InvitationDetail;
    try {
      peeked = await deps.invitations.peek(token);
    } catch (err) {
      if (err instanceof LinkError) throw linkErrorToHttp(err);
      throw err;
    }
    const sessionEmail = await deps.userIdentity.emailOf(actor.userId);
    if (!sessionEmail || normalizeEmail(sessionEmail) !== normalizeEmail(peeked.email)) {
      throw invitationEmailMismatch();
    }

    let detail: Awaited<ReturnType<typeof deps.invitations.consume>>;
    try {
      detail = await deps.invitations.consume(token); // atomic one-time consume (§7.12)
    } catch (err) {
      if (err instanceof LinkError) throw linkErrorToHttp(err);
      throw err;
    }

    // GAP-009 — the email matched and the one-time token (delivered only to that address) was redeemed:
    // the invitee has proven control of the mailbox, so the account is verified from here on.
    await deps.userIdentity.markEmailVerified(actor.userId);

    const membership = await deps.memberships.create({
      userId: actor.userId,
      organizationId: detail.organizationId,
      organizationName: detail.organizationName,
      defaultLocationIds: [...detail.defaultLocationIds],
    });

    await auditMembershipAccepted(
      deps.audit,
      auditContextFor(request, { organizationId: detail.organizationId, userId: actor.userId }),
      {
        membershipId: membership.membershipId,
        organizationId: detail.organizationId,
        userId: actor.userId,
      },
    );
    await publishM2(deps, {
      eventName: "m2.membership.accepted",
      payload: {
        membershipId: membership.membershipId,
        organizationId: detail.organizationId,
        userId: actor.userId,
      },
      organizationId: detail.organizationId,
      aggregateKind: "membership",
      aggregateId: membership.membershipId,
    });

    // F-097 — the §D3 handshake, performed. This line used to be the comment
    // "proposedRoleKeys are carried to M3 on accept (role attach is M3-owned, §7.1)" followed by a
    // return: the keys reached here and went nowhere, so every invitation produced a membership with no
    // grants at all. `m2.membership.accepted` now publishes above (M2's catalog gap, #205), but no
    // consumer is declared on it yet — the role attach below stays the real, synchronous mechanism.
    //
    // AFTER the membership audit, deliberately: the membership exists whether or not the grants land,
    // and an attach failure must not roll back an invitation that has already been atomically consumed
    // (the token is one-time — a thrown accept would leave the invitee with no membership and no way to
    // retry). A failure is audited and reported, not swallowed and not escalated into losing the seat.
    const rolesAttached = deps.roleAttacher
      ? await deps.roleAttacher.attach({
          organizationId: detail.organizationId,
          membershipId: membership.membershipId,
          roleKeys: detail.proposedRoleKeys,
          // GAP-008 — the INVITER, not the invitee: the attach is bounded by their permissions and
          // `membership_role.granted_by` records who conferred the role.
          grantedByUserId: detail.inviterId ?? null,
        })
      : null;

    if (
      rolesAttached &&
      (rolesAttached.attached.length > 0 || rolesAttached.unresolved.length > 0)
    ) {
      await auditRolesAttachedOnAccept(
        deps.audit,
        auditContextFor(request, { organizationId: detail.organizationId, userId: actor.userId }),
        {
          membershipId: membership.membershipId,
          organizationId: detail.organizationId,
          attached: rolesAttached.attached,
          unresolved: rolesAttached.unresolved,
        },
      );
    }

    // #138/F-060/F-116 — the day-one dashboard seed. Same placement rule as the role attach above:
    // AFTER the membership exists, best-effort, never rolling back an already-consumed one-time
    // invitation token over a reporting-side failure. Idempotent (report_definition_system_org_base_uq,
    // migration 0248) — every accept for this org after the first is a cheap no-op.
    if (deps.dashboardSeeder) {
      await deps.dashboardSeeder.ensureSystemDashboards({
        organizationId: detail.organizationId,
        userId: actor.userId,
        ownerMembershipId: membership.membershipId,
      });
    }

    // `rolesAttached` is on the wire so the caller can tell the three states apart: roles granted, roles
    // REQUESTED BUT UNRESOLVABLE (the org has no such role — which is every key in a freshly provisioned
    // tenant, since nothing materializes ROLE_TEMPLATES), and no attacher bound at all. Reporting only
    // the membership id, as before, is what made an invitation that granted nothing indistinguishable
    // from one that worked.
    return reply.code(200).send({
      membershipId: membership.membershipId,
      organizationId: detail.organizationId,
      status: membership.status,
      rolesAttached,
    });
  });

  app.delete("/api/v1/orgs/:id/invitations/:invId", async (request, reply) => {
    await requirePermission("member.invite")(request);
    const { id: orgId, invId } = request.params as { id: string; invId: string };
    assertOrgMatch(request, orgId);
    const actor = await resolveActor(deps, request);

    const removed = await deps.invitations.rescind(invId, orgId);
    if (!removed) throw new ChartWardenError("NOT_FOUND", "invitation not found", 404);

    await auditInvitationRescinded(
      deps.audit,
      auditContextFor(request, { organizationId: orgId, userId: actor.userId }),
      { invitationId: invId, organizationId: orgId },
    );
    await publishM2(deps, {
      eventName: "m2.invitation.rescinded",
      payload: { invitationId: invId, organizationId: orgId },
      organizationId: orgId,
      aggregateKind: "organization_invitation",
      aggregateId: invId,
    });
    return reply.code(200).send({ rescinded: true });
  });

  // --- §7.5 Member lifecycle: list / suspend / revoke / deactivate -----------------------
  app.get("/api/v1/orgs/:id/members", async (request) => {
    await requirePermission("member.manage")(request);
    const orgId = (request.params as { id: string }).id;
    assertOrgMatch(request, orgId);
    // Optional `q` narrows the roster (Global Search staff facet, FB-T11). Server-side so the
    // filter stays under RLS; the permission gate is unchanged (still member.manage).
    const rawQ = (request.query as { q?: unknown } | null)?.q;
    const q = typeof rawQ === "string" && rawQ.trim() ? rawQ.trim() : undefined;
    const rows = await deps.memberships.listForOrg(orgId, q);
    // `pendingInvitations` backs the Staff Management "pending invites" KPI (FB-T12). It reflects
    // the whole org regardless of the `q` roster narrowing, so the KPI stays stable while filtering.
    const pendingInvitations = await deps.invitations.pendingCount(orgId);
    return { members: rows.map(toView), pendingInvitations };
  });

  app.patch("/api/v1/orgs/:id/members/:mId", async (request, reply) => {
    await requirePermission("member.manage")(request);
    const { id: orgId, mId } = request.params as { id: string; mId: string };
    assertOrgMatch(request, orgId);
    const actor = await resolveActor(deps, request);

    const membership = await deps.memberships.get(mId);
    if (!membership || membership.organizationId !== orgId) {
      throw new ChartWardenError("NOT_FOUND", "membership not found", 404);
    }

    const body = (request.body ?? {}) as Record<string, unknown>;
    const nextStatus = body.status as MembershipStatus | undefined;
    if (nextStatus !== undefined && !["active", "suspended"].includes(nextStatus)) {
      throw new ValidationError("invalid status", [
        { field: "status", code: "INVALID", message: "status must be 'active' or 'suspended'" },
      ]);
    }

    let updated = membership;
    if (nextStatus && nextStatus !== membership.status) {
      // §2.2.2: `revoked` is terminal — a returning member is re-invited (a new membership row), never
      // revived in place. GAP-001's atomic deactivate also relies on this: it serializes against new
      // membership INSERTs (FK lock on the user row), not against status UPDATEs out of `revoked`.
      if (membership.status === "revoked") {
        throw new ChartWardenError(
          "MEMBERSHIP_REVOKED",
          "a revoked membership cannot be reinstated; send a new invitation instead",
          409,
        );
      }
      // §2.2.2: `pending` leaves only by the invitation being accepted (→ active, POST
      // /invitations/accept) or by revocation (DELETE). Suspension is for active members, and PATCH is
      // not a second activation path that would skip the accept flow's credential/MFA onboarding.
      // `pending` is a real `membership_status` value the port union omits, hence the string compare.
      if ((membership.status as string) === "pending") {
        throw new ChartWardenError(
          "MEMBERSHIP_PENDING",
          "a pending membership cannot be suspended or activated here; it becomes active when the invitation is accepted, or revoke it instead",
          409,
        );
      }
      // Last-admin lockout guard: suspending the last active admin is refused (§6).
      const from = membership.status;
      updated = await deps.memberships.withAdminLock(orgId, async () => {
        // Re-read under the lock: `membership` was loaded before it, and a concurrent change could have moved isAdmin.
        const fresh = (await deps.memberships.get(mId)) ?? membership;
        if (nextStatus === "suspended" && fresh.isAdmin) {
          const admins = await deps.memberships.activeAdminCount(orgId);
          if (admins <= 1) throw lastAdminLockout();
        }
        return deps.memberships.setStatus(mId, nextStatus);
      });
      await auditMembershipStatusChanged(
        deps.audit,
        auditContextFor(request, { organizationId: orgId, userId: actor.userId }),
        { membershipId: mId, organizationId: orgId, from, to: nextStatus },
      );
      // Mirrors IDENTITY_AUDIT_EVENTS' own from/to → eventName mapping (audit/identity-audit.ts).
      const eventName =
        nextStatus === "suspended"
          ? "m2.membership.suspended"
          : from === "suspended" && nextStatus === "active"
            ? "m2.membership.reinstated"
            : "m2.membership.updated";
      await publishM2(deps, {
        eventName,
        // userId lets consumers (M36 realtime, ADR-0054 A3) act on the person without reading M2 tables.
        payload: {
          membershipId: mId,
          organizationId: orgId,
          userId: membership.userId,
          from,
          to: nextStatus,
        },
        organizationId: orgId,
        aggregateKind: "membership",
        aggregateId: mId,
      });
    }

    if (body.defaultLocationIds !== undefined) {
      const scope = readStringArray(body, "defaultLocationIds");
      await assertLocationsInOrg(deps, orgId, "defaultLocationIds", scope);
      updated = await deps.memberships.setDefaultScope(mId, scope);
    }

    return reply.code(200).send(toView(updated));
  });

  app.delete("/api/v1/orgs/:id/members/:mId", async (request, reply) => {
    await requirePermission("member.manage")(request);
    const { id: orgId, mId } = request.params as { id: string; mId: string };
    assertOrgMatch(request, orgId);
    const actor = await resolveActor(deps, request);

    const membership = await deps.memberships.get(mId);
    if (!membership || membership.organizationId !== orgId) {
      throw new ChartWardenError("NOT_FOUND", "membership not found", 404);
    }
    await deps.memberships.withAdminLock(orgId, async () => {
      const fresh = (await deps.memberships.get(mId)) ?? membership;
      if (fresh.isAdmin) {
        const admins = await deps.memberships.activeAdminCount(orgId);
        if (admins <= 1) throw lastAdminLockout(); // last-admin lockout guard (§6)
      }
      await deps.memberships.setStatus(mId, "revoked");
    });
    // Revoking a membership terminates that user's sessions in this org within seconds (§7.5).
    await deps.sessions.revokeForMembership(mId, orgId);
    await auditMembershipRevoked(
      deps.audit,
      auditContextFor(request, { organizationId: orgId, userId: actor.userId }),
      { membershipId: mId, organizationId: orgId },
    );
    await publishM2(deps, {
      eventName: "m2.membership.revoked",
      payload: { membershipId: mId, organizationId: orgId, userId: membership.userId },
      organizationId: orgId,
      aggregateKind: "membership",
      aggregateId: mId,
    });
    return reply.code(200).send({ revoked: true });
  });

  // --- §3.7 Named approval authority (GAP-043) ------------------------------------------
  // The ENTRANCE for `membership_elevated_approval`. M27's §4.7 `cost_report_approver_for_provider`
  // predicate reads this designation through M2's `ElevatedApprovalReader` seam; without a way to make
  // one, wiring that read would have left the approver gate denying for a new reason instead of the old
  // one. Gated on `member.manage` — the same permission every sibling member-lifecycle route uses, since
  // designating a signatory is a membership-administration act. (Deliberately NOT step-up gated: the
  // sibling routes are not, and adding a ceremony here only would be an inconsistency, not a control.
  // The step-up requirement lives where the spec puts it — on M27's submit/reopen actions themselves.)
  const requireElevatedApprovals = () => {
    const service = deps.elevatedApprovals;
    if (!service) throw new ChartWardenError("NOT_FOUND", "not found", 404);
    return service;
  };

  /** Resolve + validate the target membership belongs to this org (no cross-tenant designation). */
  async function targetMembership(request: FastifyRequest, orgId: string, mId: string) {
    assertOrgMatch(request, orgId);
    const membership = await deps.memberships.get(mId);
    if (!membership || membership.organizationId !== orgId) {
      throw new ChartWardenError("NOT_FOUND", "membership not found", 404);
    }
    return membership;
  }

  app.get("/api/v1/orgs/:id/members/:mId/elevated-approvals", async (request) => {
    await requirePermission("member.manage")(request);
    const service = requireElevatedApprovals();
    const { id: orgId, mId } = request.params as { id: string; mId: string };
    await targetMembership(request, orgId, mId);
    // Live AND revoked, newest first — the point of the register is that a surveyor can see who held
    // the authority when, not just who holds it today.
    return { grants: await service.list(orgId, mId) };
  });

  app.post("/api/v1/orgs/:id/members/:mId/elevated-approvals", async (request, reply) => {
    await requirePermission("member.manage")(request);
    const service = requireElevatedApprovals();
    const { id: orgId, mId } = request.params as { id: string; mId: string };
    await targetMembership(request, orgId, mId);
    const actor = await resolveActor(deps, request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const kind = readString(body, "approvalKind");
    const grantReason = readString(body, "grantReason");
    if (grantReason.trim().length < 10) {
      throw new ValidationError("grantReason too short", [
        {
          field: "grantReason",
          code: "TOO_SHORT",
          message: "grantReason must be at least 10 characters (the CHECK constraint agrees)",
        },
      ]);
    }
    // The granter is a MEMBERSHIP, not a user: the FK targets `membership`, and an authority granted by
    // "some user" would not say which of their org memberships acted.
    if (!actor.membershipId)
      throw new ForbiddenError("A session without an organization membership cannot act");
    const grant = await service.grant({
      organizationId: orgId,
      membershipId: mId,
      kind,
      grantedByMembershipId: actor.membershipId,
      grantReason,
    });
    return reply.code(201).send(grant);
  });

  app.delete("/api/v1/orgs/:id/members/:mId/elevated-approvals/:kind", async (request, reply) => {
    await requirePermission("member.manage")(request);
    const service = requireElevatedApprovals();
    const {
      id: orgId,
      mId,
      kind,
    } = request.params as {
      id: string;
      mId: string;
      kind: string;
    };
    await targetMembership(request, orgId, mId);
    const actor = await resolveActor(deps, request);
    const revokedReason = readString(request.body, "revokedReason");
    if (revokedReason.trim().length < 10) {
      throw new ValidationError("revokedReason too short", [
        {
          field: "revokedReason",
          code: "TOO_SHORT",
          message: "revokedReason must be at least 10 characters (the CHECK constraint agrees)",
        },
      ]);
    }
    if (!actor.membershipId)
      throw new ForbiddenError("A session without an organization membership cannot act");
    const revoked = await service.revoke({
      organizationId: orgId,
      membershipId: mId,
      kind,
      revokedByMembershipId: actor.membershipId,
      revokedReason,
    });
    return reply.code(200).send(revoked);
  });

  app.post("/api/v1/users/:id/deactivate", async (request, reply) => {
    // §4.7: `user.deactivate` is an org_admin key, valid for the OWN org only. `users` and
    // `sessions` carry no RLS, so the org boundary is enforced here (GAP-001): the target must hold
    // a NON-revoked membership in the caller's org (404 otherwise — a former member is not this org's
    // to offboard, and there is no cross-tenant existence oracle), and a global deactivation may not
    // reach a user who is still a live member elsewhere (409 — offboard from this org with
    // DELETE /orgs/:id/members/:mId instead). The check and the write are one atomic directory call
    // (`deactivateFromOrg`), so a membership created elsewhere mid-request cannot slip between them.
    // The spec's `platform_ops (any)` cross-org grant (§4.7) is NOT served here: a platform operator
    // still acts through an org-bound session (the GAP-003 org-NULL role is bound to a membership in
    // some org), and this route scopes to that org exactly as it does for an org_admin. Cross-org
    // deactivation is `POST /api/v1/platform/users/:id/deactivate` (platform-user-routes.ts), which
    // decides on the platform-owned role, not on `user.deactivate` alone.
    await requirePermission("user.deactivate")(request);
    const userId = (request.params as { id: string }).id;
    const actor = await resolveActor(deps, request);
    const reason = readString(request.body, "reason");

    const orgId = request.context.organizationId;
    if (!orgId) throw new ChartWardenError("NOT_FOUND", "user not found", 404);
    // Same last-admin guard as the suspend and revoke routes (§6): offboarding the only active admin would lock the org out.
    const outcome = await deps.memberships.withAdminLock(orgId, async () => {
      const target = await deps.memberships.findActive(userId, orgId);
      if (target?.isAdmin && (await deps.memberships.activeAdminCount(orgId)) <= 1) {
        throw lastAdminLockout();
      }
      return deps.users.deactivateFromOrg({ userId, organizationId: orgId, reason });
    });
    if (outcome === "not_member") throw new ChartWardenError("NOT_FOUND", "user not found", 404);
    if (outcome === "member_elsewhere") {
      throw new ChartWardenError(
        "USER_IN_OTHER_ORGS",
        "the user belongs to other organizations; revoke their membership in this org instead",
        409,
      );
    }

    await deps.sessions.revokeAllForUser(userId); // reap all sessions (§7.5)
    await auditUserDeactivated(
      deps.audit,
      auditContextFor(request, {
        organizationId: request.context.organizationId,
        userId: actor.userId,
      }),
      { userId, reason },
    );
    await publishM2(deps, {
      eventName: "m2.user.deactivated",
      payload: { userId, reason },
      organizationId: request.context.organizationId,
      aggregateKind: "user",
      aggregateId: userId,
    });
    return reply.code(200).send({ deactivated: true });
  });

  // §7.6 / GAP-115 - the per-patient external-collaborator and funeral-home links: invite, redeem, read.
  registerLinkRoutes(app, deps);
}
