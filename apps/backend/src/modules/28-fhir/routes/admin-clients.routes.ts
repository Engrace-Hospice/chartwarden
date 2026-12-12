import { unsupportedScopes } from "@chartwarden/fhir";
import { actorOf, writeActorOf } from "@chartwarden/shared/route-kit";
// apps/backend/src/modules/28-fhir/routes/admin-clients.routes.ts — §4.1 R23-R30: the FHIR client
// registry admin surface.
//
// The D12 dual-approval lifecycle (propose → co-approve → active) and the W-FHIR-12 revocation cascade
// (revoke/suspend → sessions revoked + in-flight exports cancelled) live in the store's §2.2 FSM path; the
// routes bind the §4.6 permission + §4.7 ABAC and shape the request. `rate_limit_rps` is a PLATFORM-FLOOR /
// tenant-tighten-only value (§2.3): the tier's floor is the default and an override may only LOWER it.
import {
  FHIR_TIER_RATE_LIMIT_FLOOR_RPS,
  type FhirClientTier,
  NotFoundError,
  ValidationError,
} from "@chartwarden/types";
import type { FastifyInstance } from "fastify";
import type { FhirBaaStatusView } from "../seams/index";
import { assertBaaInForceForClient, parseIpAllowlist, withBaaStatus } from "./client-baa-ops";
import { ABAC_CLIENT_ORG, ABAC_IN_ORG, P } from "./guards";
import { jwksUriRefusal } from "./jwks-destination";
import {
  ApproveClientBody,
  ClientIdParams,
  ClientListQuery,
  ClientSessionParams,
  CreateClientBody,
  RevokeClientBody,
  SuspendClientBody,
  parse,
  parseQuery,
} from "./m28-typebox";
import type { FhirGatewayStore } from "./store";

export interface AdminClientsRouteDeps {
  readonly store: FhirGatewayStore;
  /** GAP-083 — M40 BAA port. Absent ⇒ create/approve refuse (fail closed) and `baaStatus` is `unknown`. */
  readonly baa?: Pick<FhirBaaStatusView, "isBaaActive">;
  readonly now?: () => string;
}

export function registerAdminClientRoutes(app: FastifyInstance, deps: AdminClientsRouteDeps): void {
  const { store, baa } = deps;
  const now = deps.now ?? (() => new Date().toISOString());

  // R23 — list the org's registered clients.
  app.get(
    "/api/v1/fhir/clients",
    {
      preHandler: [P("fhir.client.read"), ABAC_IN_ORG("fhir.client.read")],
      config: {
        auditRead: {
          none: "FHIR API client registry metadata (name/type/tier/scopes/rate-limit); no patient data.",
        },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      const { status } = parseQuery(ClientListQuery, request.query);
      const clients = await store.listClients(actor.organizationId, { status });
      // Additive, server-derived: operators filter on `baaStatus` to find partners that cannot mint.
      return { clients: await withBaaStatus(baa, actor.organizationId, clients, now()) };
    },
  );

  // R24 — propose a new client (D12: the proposer is stamped as the FIRST of the two distinct approvers).
  app.post(
    "/api/v1/fhir/clients",
    {
      preHandler: [P("fhir.client.admin"), ABAC_IN_ORG("fhir.client.admin")],
      // The response carries the API key once: keep the double-submit fence, never store or replay the body.
      config: { idempotencyReplayMode: "conflict" },
    },
    async (request, reply) => {
      const actor = writeActorOf(request);
      const body = parse(CreateClientBody, request.body);
      const bad = unsupportedScopes(body.allowedScopes);
      if (bad.length > 0) {
        throw new ValidationError("one or more requested scopes are not supported", [
          {
            field: "allowedScopes",
            code: "INVALID_SCOPE",
            message: `unsupported: ${bad.join(", ")}`,
          },
        ]);
      }
      const floor = FHIR_TIER_RATE_LIMIT_FLOOR_RPS[body.tier as FhirClientTier];
      // Tighten-only: an override may only LOWER the platform floor for the tier (§2.3).
      if (body.rateLimitRpsOverride !== undefined && body.rateLimitRpsOverride > floor) {
        throw new ValidationError("rate_limit_rps override may only tighten the tier floor", [
          {
            field: "rateLimitRpsOverride",
            code: "RATE_LIMIT_LOOSENS_FLOOR",
            message: `override ${body.rateLimitRpsOverride} exceeds the tier-${body.tier} floor ${floor}`,
          },
        ]);
      }
      if (body.type === "smart_backend_services" && !body.jwksUri) {
        throw new ValidationError("smart_backend_services clients require a jwksUri", [
          {
            field: "jwksUri",
            code: "REQUIRED",
            message: "jwksUri is required for SMART Backend Services",
          },
        ]);
      }
      // #1254: the API tier fetches this uri, so it must name a PUBLIC host (the fetch re-checks it).
      const jwksRefusal = body.jwksUri ? jwksUriRefusal(body.jwksUri) : null;
      if (jwksRefusal) {
        throw new ValidationError("jwksUri must name a public host", [
          {
            field: "jwksUri",
            code: "JWKS_URI_NOT_PUBLIC",
            message: `the jwks host is not a public address (${jwksRefusal})`,
          },
        ]);
      }
      const ipAllowlist = parseIpAllowlist(body.ipAllowlist);
      // Never register a client that could not mint: the reference must resolve to an in-force M40 contract now.
      await assertBaaInForceForClient(baa, {
        organizationId: actor.organizationId,
        contractReference: body.baaContractReference,
        asOf: now(),
      });
      const result = await store.createClient(actor.organizationId, {
        name: body.name,
        type: body.type,
        jwksUri: body.jwksUri,
        allowedScopes: body.allowedScopes,
        tier: body.tier as FhirClientTier,
        rateLimitRps: body.rateLimitRpsOverride ?? floor,
        ipAllowlist,
        baaContractReference: body.baaContractReference,
        proposedByMembershipId: actor.membershipId,
      });
      reply.header("cache-control", "no-store");
      return reply.code(201).send(result);
    },
  );

  // R25 — the Compliance Officer co-approves (D12; the store refuses self-approval).
  app.post(
    "/api/v1/fhir/clients/:id/approve",
    { preHandler: [P("fhir.client.admin"), ABAC_CLIENT_ORG("fhir.client.admin")] },
    async (request) => {
      const actor = writeActorOf(request);
      const { id } = parse(ClientIdParams, request.params);
      const { rationale } = parse(ApproveClientBody, request.body);
      const existing = await store.getClient(actor.organizationId, id);
      if (existing === null) throw new NotFoundError("fhir_client", id);
      // Re-checked AT approval time: a contract that lapsed since the proposal must stop activation.
      await assertBaaInForceForClient(baa, {
        organizationId: actor.organizationId,
        contractReference: existing.baaContractReference,
        asOf: now(),
      });
      return store.approveClient(actor.organizationId, id, actor.membershipId, rationale);
    },
  );

  // R26 — revoke (terminal; runs the W-FHIR-12 cascade).
  app.post(
    "/api/v1/fhir/clients/:id/revoke",
    { preHandler: [P("fhir.client.admin"), ABAC_CLIENT_ORG("fhir.client.admin")] },
    async (request) => {
      const actor = writeActorOf(request);
      const { id } = parse(ClientIdParams, request.params);
      const { rationale } = parse(RevokeClientBody, request.body);
      return store.revokeClient(actor.organizationId, id, actor.membershipId, rationale);
    },
  );

  // R27 — suspend (reversible; also runs the cascade — a suspended client's live sessions must die).
  app.post(
    "/api/v1/fhir/clients/:id/suspend",
    { preHandler: [P("fhir.client.admin"), ABAC_CLIENT_ORG("fhir.client.admin")] },
    async (request) => {
      const actor = writeActorOf(request);
      const { id } = parse(ClientIdParams, request.params);
      const { reason } = parse(SuspendClientBody, request.body);
      return store.suspendClient(actor.organizationId, id, actor.membershipId, reason);
    },
  );

  // R28 — rotate the API-key credential (plaintext returned ONCE; the prior credential is retired).
  app.post(
    "/api/v1/fhir/clients/:id/credentials/rotate",
    {
      preHandler: [P("fhir.client.admin"), ABAC_CLIENT_ORG("fhir.client.admin")],
      // The response carries the new API key once: keep the double-submit fence, never store or replay the body.
      config: { idempotencyReplayMode: "conflict" },
    },
    async (request, reply) => {
      const actor = writeActorOf(request);
      const { id } = parse(ClientIdParams, request.params);
      reply.header("cache-control", "no-store");
      return store.rotateCredential(actor.organizationId, id, actor.membershipId);
    },
  );

  // R29 — list the client's sessions (the active-bearer ledger).
  app.get(
    "/api/v1/fhir/clients/:id/sessions",
    {
      preHandler: [P("fhir.client.session.read"), ABAC_CLIENT_ORG("fhir.client.session.read")],
      config: {
        auditRead: {
          none: "OAuth session metadata (jti/scopes/issued-expires-revoked); no patient data.",
        },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      const { id } = parse(ClientIdParams, request.params);
      return { sessions: await store.listSessions(actor.organizationId, id) };
    },
  );

  // R30 — manually revoke one session (a leaked bearer token dies now, not at its TTL).
  app.post(
    "/api/v1/fhir/clients/:id/sessions/:jti/revoke",
    { preHandler: [P("fhir.client.admin"), ABAC_CLIENT_ORG("fhir.client.admin")] },
    async (request) => {
      const actor = writeActorOf(request);
      const { id, jti } = parse(ClientSessionParams, request.params);
      await store.revokeSession(actor.organizationId, id, jti);
      return { revoked: true, jti };
    },
  );
}
