import {
  createInMemoryEffectivePermissionStore,
  createPredicateRegistry,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import type { DbClient } from "@chartwarden/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { withClaimsBillingGate } from "../src/bootstrap/claims-billing-gate";
import { buildServer } from "../src/bootstrap/index";
import { wireModuleSeams } from "../src/index";
import { buildM23AbacPredicates } from "../src/modules/23-billing-medicare/abac-predicates";
import { buildDrizzleM23AbacResolver } from "../src/modules/23-billing-medicare/abac-resolver-drizzle";
import { type M23RouteServices, mountM23Routes } from "../src/modules/23-billing-medicare/index";
import { m23RouteClasses } from "../src/modules/23-billing-medicare/routes/route-classes";

export interface M23NoticeRouteActor {
  readonly organizationId: string;
  readonly userId: string;
  readonly membershipId: string;
  readonly providerEntityId: string;
}

export interface M23NoticeRouteAppOptions {
  readonly db: DbClient;
  readonly actors: readonly M23NoticeRouteActor[];
  readonly permissions: readonly string[];
  readonly platformFallback?: {
    readonly organizationIds: string;
    readonly vendor: string;
  };
  readonly mountRoutes: (app: FastifyInstance) => void;
}

export function mountM23NoticeRouteGroup(
  app: FastifyInstance,
  services: Pick<M23RouteServices, "writeService" | "transferNoticeService">,
): void {
  withClaimsBillingGate(app, m23RouteClasses(), () =>
    mountM23Routes(app, {
      ...services,
      readService: {} as never,
      assemblyService: {} as never,
      payerRouteStatus: async () => ({ status: "not_configured" }),
    }),
  );
}

/**
 * Mount an actual M23 notice route over the production seam boot and Drizzle ABAC resolver. Only session authentication
 * and the effective permission rows are synthetic; tenant choice, route service, database writes and provider scope are real.
 */
export function buildM23NoticeRouteTestApp(options: M23NoticeRouteAppOptions): FastifyInstance {
  const previousFallbackOrgs = process.env.CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS;
  const previousVendor = process.env.CLEARINGHOUSE_VENDOR;
  const previousClaimMdUsage = process.env.CLAIMMD_ACCOUNT_USAGE;
  const previousClearinghouseUsage = process.env.CLEARINGHOUSE_USAGE;
  process.env.CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS = options.platformFallback?.organizationIds ?? "";
  process.env.CLEARINGHOUSE_VENDOR = options.platformFallback?.vendor ?? "claimmd";
  process.env.CLAIMMD_ACCOUNT_USAGE = "test";
  process.env.CLEARINGHOUSE_USAGE = "test";

  try {
    return buildServer({
      db: options.db,
      security: { rateLimitEnabled: false },
      authenticate(request: FastifyRequest) {
        const organizationId = request.headers["x-test-org"];
        const actor =
          typeof organizationId === "string"
            ? options.actors.find((candidate) => candidate.organizationId === organizationId)
            : undefined;
        if (!actor) return;
        request.context.userId = actor.userId;
        request.context.organizationId = actor.organizationId;
        request.context.roles = ["billing_manager"];
        request.context.providerEntityIds = [actor.providerEntityId];
        request.context.attributes.membershipId = actor.membershipId;
        request.context.attributes.stepUpRecent = true;
        request.context.attributes.actorKind = "user";
      },
      // Use the same full module seam composition as the application. The test route mounts after it, like production.
      registerModuleSeams: () => wireModuleSeams({ db: options.db }),
      registerModuleRoutes: (app) => {
        registerEffectivePermissionResolver(
          createInMemoryEffectivePermissionStore(
            options.actors.map((actor) => ({
              orgId: actor.organizationId,
              userId: actor.userId,
              grants: [
                {
                  roleKey: "billing_manager",
                  enabled: true,
                  expiresAt: null,
                  permissionKeys: [...options.permissions],
                },
              ],
            })),
          ).store,
        );

        const predicates = createPredicateRegistry();
        for (const [name, predicate] of Object.entries(
          buildM23AbacPredicates({
            resolver: buildDrizzleM23AbacResolver(options.db as never),
            isInCaseload: async () => true,
          }),
        )) {
          predicates.register(name, predicate);
        }
        predicates.register(
          "step_up_recent",
          async (context) => context.attributes.stepUpRecent === true,
        );
        registerAbacRegistry(predicates);
        options.mountRoutes(app);
      },
    });
  } finally {
    if (previousFallbackOrgs === undefined) delete process.env.CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS;
    else process.env.CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS = previousFallbackOrgs;
    if (previousVendor === undefined) delete process.env.CLEARINGHOUSE_VENDOR;
    else process.env.CLEARINGHOUSE_VENDOR = previousVendor;
    if (previousClaimMdUsage === undefined) delete process.env.CLAIMMD_ACCOUNT_USAGE;
    else process.env.CLAIMMD_ACCOUNT_USAGE = previousClaimMdUsage;
    if (previousClearinghouseUsage === undefined) delete process.env.CLEARINGHOUSE_USAGE;
    else process.env.CLEARINGHOUSE_USAGE = previousClearinghouseUsage;
  }
}

export function resetM23NoticeRouteTestAuthorization(): void {
  resetAuthorizationContract();
  resetRbacEngine();
  resetAbacRegistry();
}
