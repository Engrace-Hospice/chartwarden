import { type Static, Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { StediTestRouteAdministrationPort } from "../../../../bootstrap/stedi-test-route-administration-port";
import { CLEARINGHOUSE_READ, CLEARINGHOUSE_WRITE, operatorOf } from "./onboarding-data-routes";
import { parse } from "./platform-typebox";

const PayerRouteApprovalRequest = Type.Object(
  {
    externalPayerId: Type.String({ minLength: 1, maxLength: 40, pattern: "^[A-Za-z0-9._-]+$" }),
    approvalReference: Type.String({ pattern: "^[A-Z][A-Z0-9]{1,9}-[0-9]{1,8}$" }),
  },
  { additionalProperties: false },
);
const PayerRouteTransitionParams = Type.Object({ id: Type.String({ format: "uuid" }) });
const PayerRouteDisableRequest = Type.Object(
  {
    expectedVersion: Type.Integer({ minimum: 1 }),
    ticketRef: Type.String({ pattern: "^[A-Z][A-Z0-9]{1,9}-[0-9]{1,8}$" }),
  },
  { additionalProperties: false },
);
const PayerRouteRevokeRequest = Type.Object(
  {
    expectedVersion: Type.Integer({ minimum: 1 }),
    reasonCode: Type.Union([
      Type.Literal("account_changed"),
      Type.Literal("route_changed"),
      Type.Literal("vendor_guidance_changed"),
      Type.Literal("operator_request"),
    ]),
    ticketRef: Type.String({ pattern: "^[A-Z][A-Z0-9]{1,9}-[0-9]{1,8}$" }),
  },
  { additionalProperties: false },
);

export interface StediTestRouteAdminRouteDeps {
  readonly service: StediTestRouteAdministrationPort;
}

/** Platform-only route administration for the server-pinned staging tenant/provider/claim. */
export function registerStediTestRouteAdminRoutes(
  app: FastifyInstance,
  deps: StediTestRouteAdminRouteDeps,
): void {
  app.get(
    "/api/v1/platform/stedi-test-payer-route",
    { preHandler: [...CLEARINGHOUSE_READ] },
    async (request) => deps.service.preflight(operatorOf(request)),
  );

  app.post(
    "/api/v1/platform/stedi-test-payer-route/approve",
    { preHandler: [...CLEARINGHOUSE_WRITE] },
    async (request) => {
      const body = parse(PayerRouteApprovalRequest, request.body) as Static<
        typeof PayerRouteApprovalRequest
      >;
      return deps.service.approve(operatorOf(request), body);
    },
  );

  app.post(
    "/api/v1/platform/stedi-test-payer-route/:id/disable",
    { preHandler: [...CLEARINGHOUSE_WRITE] },
    async (request) => {
      const { id } = parse(PayerRouteTransitionParams, request.params) as Static<
        typeof PayerRouteTransitionParams
      >;
      const body = parse(PayerRouteDisableRequest, request.body) as Static<
        typeof PayerRouteDisableRequest
      >;
      return deps.service.disable(operatorOf(request), { routeId: id, ...body });
    },
  );

  app.post(
    "/api/v1/platform/stedi-test-payer-route/:id/revoke",
    { preHandler: [...CLEARINGHOUSE_WRITE] },
    async (request) => {
      const { id } = parse(PayerRouteTransitionParams, request.params) as Static<
        typeof PayerRouteTransitionParams
      >;
      const body = parse(PayerRouteRevokeRequest, request.body) as Static<
        typeof PayerRouteRevokeRequest
      >;
      return deps.service.revoke(operatorOf(request), { routeId: id, ...body });
    },
  );
}
