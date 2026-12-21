import { requirePermission } from "@chartwarden/auth";
import {
  parse,
  rejectAiActor,
  requireIdempotencyKey,
  writeActorOf,
} from "@chartwarden/shared/route-kit";
import { ChartWardenError, UnauthorizedError } from "@chartwarden/types";
import { Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { StagingPreparationReservationService } from "../services/staging-preparation-reservation";
import { StagingPreparationReservationRefused } from "../services/staging-preparation-reservation";
import type { StediTestStagingRuntime } from "../services/stedi-test-staging-runtime";

const P = (permission: string) => requirePermission(permission);
const OPERATOR = P("billing.claim.submit");
const RESERVATION_ID = Type.Object({ id: Type.String({ format: "uuid" }) });
const REVOKE_BODY = Type.Object({ reason: Type.String({ minLength: 8, maxLength: 500 }) });

export interface StagingPreparationRouteDeps {
  readonly service: StagingPreparationReservationService;
  /** Server-owned staging runtime; never selected by an HTTP field. */
  readonly runtime: StediTestStagingRuntime;
}

function operatorActor(request: FastifyRequest, runtime: StediTestStagingRuntime) {
  const actor = writeActorOf(request);
  const sessionId = request.context.attributes?.sessionId;
  if (typeof sessionId !== "string" || sessionId.length === 0) throw new UnauthorizedError();
  const identity = runtime.identity;
  if (!identity)
    throw new ChartWardenError(
      "STAGING_PREPARATION_UNAVAILABLE",
      "staging preparation is unavailable",
      503,
    );
  return {
    organizationId: actor.organizationId,
    userId: actor.userId,
    membershipId: actor.membershipId,
    providerEntityId: identity.providerEntityId,
    sessionId,
    actorKind: actor.actorKind,
    ...(request.context.correlationId ? { correlationId: request.context.correlationId } : {}),
    requestId: request.id,
    ...(request.ip ? { sourceIp: request.ip } : {}),
    ...(request.context.userAgent ? { userAgent: request.context.userAgent } : {}),
  };
}

function rethrowReservationRefusal(error: unknown): never {
  if (!(error instanceof StagingPreparationReservationRefused)) throw error;
  const status =
    error.reason === "operator_unauthorized"
      ? 403
      : error.reason === "runtime_unavailable" || error.reason === "database_mismatch"
        ? 503
        : 409;
  throw new ChartWardenError(
    "STAGING_PREPARATION_REFUSED",
    `staging preparation cannot continue (${error.reason})`,
    status,
  );
}

/**
 * Operator handoff endpoints only reserve, observe, rebind already-created identities, and revoke.
 * M5/M6/M8 clinical actions remain on their existing authenticated routes; this surface cannot sign
 * a clinical document or create a patient/admission/claim from request-supplied identities.
 */
export function registerStagingPreparationRoutes(
  app: FastifyInstance,
  deps: StagingPreparationRouteDeps,
): void {
  if (
    deps.runtime.deployment !== "staging" ||
    deps.runtime.dispatchEnabled ||
    !deps.runtime.identity
  ) {
    throw new Error(
      "staging preparation routes require an isolated, dispatch-disabled staging identity",
    );
  }
  const { service, runtime } = deps;
  const operator = [rejectAiActor(), OPERATOR];

  app.get(
    "/api/v1/billing/stedi-test/staging/preparations/preflight",
    { preHandler: operator, config: { auditRead: { none: "staging preparation preflight" } } },
    async (request) => {
      try {
        return await service.preflight({ actor: operatorActor(request, runtime) });
      } catch (error) {
        return rethrowReservationRefusal(error);
      }
    },
  );

  app.post(
    "/api/v1/billing/stedi-test/staging/preparations",
    { preHandler: [...operator, requireIdempotencyKey()] },
    async (request, reply) => {
      try {
        const result = await service.reserve({ actor: operatorActor(request, runtime) });
        return reply.code(201).send({
          reservationId: result.reservationId,
          phase: "awaiting_referral",
          referralCorrelation: result.referralExternalId,
          expiresAt: result.expiresAt,
          dispatchEnabled: false,
        });
      } catch (error) {
        return rethrowReservationRefusal(error);
      }
    },
  );

  app.get(
    "/api/v1/billing/stedi-test/staging/preparations/:id",
    {
      preHandler: operator,
      schema: { params: RESERVATION_ID },
      config: { auditRead: { resourceKind: "staging_test_preparation", resourceIdParam: "id" } },
    },
    async (request) => {
      try {
        const { id } = parse(RESERVATION_ID, request.params);
        return await service.readHandoff({
          actor: operatorActor(request, runtime),
          reservationId: id,
        });
      } catch (error) {
        return rethrowReservationRefusal(error);
      }
    },
  );

  app.post(
    "/api/v1/billing/stedi-test/staging/preparations/:id/resume",
    { preHandler: [...operator, requireIdempotencyKey()], schema: { params: RESERVATION_ID } },
    async (request) => {
      try {
        const { id } = parse(RESERVATION_ID, request.params);
        return await service.resume({ actor: operatorActor(request, runtime), reservationId: id });
      } catch (error) {
        return rethrowReservationRefusal(error);
      }
    },
  );

  app.post(
    "/api/v1/billing/stedi-test/staging/preparations/:id/revoke",
    {
      preHandler: [...operator, requireIdempotencyKey()],
      schema: { params: RESERVATION_ID, body: REVOKE_BODY },
    },
    async (request, reply) => {
      try {
        const { id } = parse(RESERVATION_ID, request.params);
        const body = parse(REVOKE_BODY, request.body);
        await service.revoke({
          actor: operatorActor(request, runtime),
          reservationId: id,
          reason: body.reason,
        });
        return reply.code(204).send();
      } catch (error) {
        return rethrowReservationRefusal(error);
      }
    },
  );
}
