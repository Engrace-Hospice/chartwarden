import type { AuditExecutor } from "@chartwarden/audit";
import {
  isAllowedUsername,
  normalizeUsername,
  requireAbac,
  requirePermission,
  requireStepUp,
} from "@chartwarden/auth";
import type { PreHandler } from "@chartwarden/shared/route-kit";
import { ChartWardenError, ValidationError } from "@chartwarden/types";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  CredentialLifecycleStore,
  ProvisioningRoleResolver,
  UserProvisioningService,
} from "../credential-lifecycle";
import { generateTemporaryPassword } from "../credential-lifecycle";
import type { ActorResolver } from "../identity-ports";
import { assertOrgMatch, auditContextFor, resolveActor } from "./admin-route-kit";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export interface CredentialRouteDeps {
  actors: ActorResolver;
  audit: AuditExecutor;
  service: UserProvisioningService;
  lifecycle: CredentialLifecycleStore;
  /** Configured synthetic billing administrator only; absent means ordinary provisioning semantics. */
  isSyntheticBillingPreparation?: (organizationId: string, userId: string) => Promise<boolean>;
  provisioningRoles?: ProvisioningRoleResolver;
}

const SYNTHETIC_TEST_EMAIL_SUFFIX = "@claimmd-test.example.test";

/** Tight input contract for the local synthetic-clinician lane; production provisioning is unchanged. */
export function assertSyntheticClinicianProvisioning(input: {
  readonly email: string | null;
  readonly generatedTemporaryPassword: boolean;
  readonly roleKeys: readonly string[];
}): void {
  if (!input.email?.endsWith(SYNTHETIC_TEST_EMAIL_SUFFIX)) {
    throw new ValidationError("synthetic clinician email required", [
      {
        field: "email",
        code: "SYNTHETIC_ONLY",
        message: `synthetic test users must use ${SYNTHETIC_TEST_EMAIL_SUFFIX}`,
      },
    ]);
  }
  if (!input.generatedTemporaryPassword) {
    throw new ValidationError("server-generated temporary password required", [
      {
        field: "generateTemporaryPassword",
        code: "REQUIRED",
        message: "synthetic test users require a server-generated temporary password",
      },
    ]);
  }
  if (input.roleKeys.length !== 1 || input.roleKeys[0] !== "medical_director") {
    throw new ValidationError("medical director role required", [
      {
        field: "roleIds",
        code: "SYNTHETIC_ROLE_REQUIRED",
        message: "the synthetic clinical account must receive only the medical_director role",
      },
    ]);
  }
}

function objectBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new ValidationError("invalid request body", [
      { field: "body", code: "INVALID", message: "body must be an object" },
    ]);
  return body as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string, min = 1, max = 320): string {
  const value = body[key];
  if (typeof value !== "string" || value.trim().length < min || value.trim().length > max)
    throw new ValidationError(`invalid ${key}`, [
      { field: key, code: "INVALID", message: `${key} must be ${min}-${max} characters` },
    ]);
  return value.trim();
}

function stringArray(body: Record<string, unknown>, key: string, required = false): string[] {
  const value = body[key];
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0))
    throw new ValidationError(`invalid ${key}`, [
      { field: key, code: "INVALID", message: `${key} must be an array of identifiers` },
    ]);
  if (required && value.length === 0)
    throw new ValidationError(`invalid ${key}`, [
      { field: key, code: "REQUIRED", message: `${key} requires at least one value` },
    ]);
  return [...new Set(value as string[])];
}

function emailField(body: Record<string, unknown>): string | null {
  const value = body.email;
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 320 || !EMAIL_RE.test(value.trim()))
    throw new ValidationError("invalid email", [
      { field: "email", code: "INVALID", message: "email must be null or a valid address" },
    ]);
  return value.trim().toLowerCase();
}

function passwordChoice(body: Record<string, unknown>): { value: string; generated: boolean } {
  if (body.generateTemporaryPassword === true) {
    if (body.temporaryPassword !== undefined)
      throw new ValidationError("choose one temporary-password mode", [
        {
          field: "temporaryPassword",
          code: "CONFLICT",
          message: "temporaryPassword and generateTemporaryPassword are mutually exclusive",
        },
      ]);
    return { value: generateTemporaryPassword(), generated: true };
  }
  return { value: stringField(body, "temporaryPassword", 12, 256), generated: false };
}

function webHeaders(request: FastifyRequest): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (value !== undefined)
      headers.set(key, Array.isArray(value) ? value.join(", ") : String(value));
  }
  return headers;
}

const CREATE = requirePermission("user.create") as PreHandler;
const ROLE_ASSIGN = requirePermission("role.assign") as PreHandler;
const CREATE_STEP_UP = requireStepUp("user.create") as PreHandler;
const RESET = requirePermission("user.password.reset") as PreHandler;
const RESET_STEP_UP = requireStepUp("user.password.reset") as PreHandler;
const PLATFORM_RESET = requireAbac(
  "user.password.reset",
  "user_lifecycle_platform_ops",
) as PreHandler;

export function registerCredentialRoutes(app: FastifyInstance, deps: CredentialRouteDeps): void {
  app.post(
    "/api/v1/orgs/:orgId/users",
    {
      preHandler: [CREATE, ROLE_ASSIGN, CREATE_STEP_UP],
      // A generated temporary password is shown once: keep the double-submit fence, never store or replay the body.
      config: { idempotencyReplayMode: "conflict" },
    },
    async (request, reply) => {
      const organizationId = (request.params as { orgId: string }).orgId;
      assertOrgMatch(request, organizationId);
      const actor = await resolveActor(deps, request);
      const body = objectBody(request.body);
      const email = emailField(body);
      const roleIds = stringArray(body, "roleIds", true);
      const syntheticPreparation =
        (await deps.isSyntheticBillingPreparation?.(organizationId, actor.userId)) ?? false;
      if (syntheticPreparation) {
        const roleKeys = await deps.provisioningRoles?.resolveKeys(organizationId, roleIds);
        if (!roleKeys) {
          throw new ChartWardenError(
            "ROLE_PROPOSAL_UNAVAILABLE",
            "synthetic clinician provisioning cannot verify the requested role",
            503,
          );
        }
        assertSyntheticClinicianProvisioning({
          email,
          generatedTemporaryPassword: body.generateTemporaryPassword === true,
          roleKeys,
        });
      }
      const username = normalizeUsername(stringField(body, "username", 3, 32));
      if (!isAllowedUsername(username))
        throw new ValidationError("invalid username", [
          {
            field: "username",
            code: "INVALID",
            message:
              "username must be 3-32 non-reserved letters, digits, underscores, periods or hyphens",
          },
        ]);
      const temporary = passwordChoice(body);
      const provisionInput = {
        organizationId,
        actorUserId: actor.userId,
        name: stringField(body, "name", 1, 200),
        username,
        email,
        temporaryPassword: temporary.value,
        roleIds,
        defaultLocationIds: stringArray(body, "defaultLocationIds"),
        auditContext: auditContextFor(request, actor),
      };
      const result = syntheticPreparation
        ? await deps.service.provisionSyntheticClinician(provisionInput)
        : await deps.service.provision(provisionInput);
      reply.header("cache-control", "no-store");
      return reply.code(201).send({
        ...result,
        ...(temporary.generated ? { temporaryPassword: temporary.value } : {}),
      });
    },
  );

  app.post(
    "/api/v1/platform/users/:userId/password-reset",
    {
      preHandler: [RESET, PLATFORM_RESET, RESET_STEP_UP],
      config: { idempotencyReplayMode: "conflict" },
    },
    async (request, reply) => {
      const actor = await resolveActor(deps, request);
      const temporary = passwordChoice(objectBody(request.body));
      const result = await deps.service.resetPasswordGlobally({
        actorUserId: actor.userId,
        targetUserId: (request.params as { userId: string }).userId,
        temporaryPassword: temporary.value,
        auditContext: auditContextFor(request, actor),
      });
      reply.header("cache-control", "no-store");
      return reply.code(200).send({
        ...result,
        passwordChangeRequired: true,
        ...(temporary.generated ? { temporaryPassword: temporary.value } : {}),
      });
    },
  );

  app.post(
    "/api/v1/orgs/:orgId/users/:userId/password-reset",
    { preHandler: [RESET, RESET_STEP_UP], config: { idempotencyReplayMode: "conflict" } },
    async (request, reply) => {
      const { orgId: organizationId, userId } = request.params as {
        orgId: string;
        userId: string;
      };
      assertOrgMatch(request, organizationId);
      const actor = await resolveActor(deps, request);
      const temporary = passwordChoice(objectBody(request.body));
      const result = await deps.service.resetPassword({
        organizationId,
        actorUserId: actor.userId,
        targetUserId: userId,
        temporaryPassword: temporary.value,
        auditContext: auditContextFor(request, actor),
      });
      reply.header("cache-control", "no-store");
      return reply.code(200).send({
        ...result,
        passwordChangeRequired: true,
        ...(temporary.generated ? { temporaryPassword: temporary.value } : {}),
      });
    },
  );

  app.get("/api/v1/auth/credential-status", async (request) => {
    const actor = await resolveActor(deps, request);
    const state = await deps.lifecycle.state(actor.userId);
    if (!state) throw new ChartWardenError("UNAUTHORIZED", "session identity not found", 401);
    return {
      passwordChangeRequired: state.state === "password_change_required",
      reason: state.state === "password_change_required" ? state.reason : null,
    };
  });

  app.post("/api/v1/auth/password/complete-required-change", async (request, reply) => {
    const actor = await resolveActor(deps, request);
    const body = objectBody(request.body);
    const result = await deps.service.completeRequiredChange({
      userId: actor.userId,
      currentPassword: stringField(body, "currentPassword", 1, 256),
      newPassword: stringField(body, "newPassword", 12, 256),
      requestHeaders: webHeaders(request),
      auditContext: auditContextFor(request, actor),
    });
    reply.header("cache-control", "no-store");
    // The current session was revoked. The client must discard it and perform a full sign-in/MFA flow.
    return reply.code(200).send(result);
  });
}
