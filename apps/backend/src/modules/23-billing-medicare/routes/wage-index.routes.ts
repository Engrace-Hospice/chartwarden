import {
  SYNTHETIC_LOCAL_WAGE_INDEX_CCN,
  SYNTHETIC_LOCAL_WAGE_INDEX_ENTRY_REASON,
  SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL,
  SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_PREFIX,
  SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_REFERENCE,
  hospiceFiscalYearStartingOf,
} from "@chartwarden/billing";
// apps/backend/src/modules/23-billing-medicare/routes/wage-index.routes.ts — M23 (F-211).
//
// The TENANT-ENTERED CMS hospice wage index `POST /claims/assemble` prices from, per CCN + federal fiscal year: create, list /
// get / live-lookup, and SUPERSEDE (append-only correction). Reads gate `billing.wage_index.read`; writes gate
// `billing.wage_index.admin` (a financial input — administrators only; the catalog sync + migration 0280 grant it to
// `administrator`/`org_admin`) plus the §D13 AI-block + `Idempotency-Key`. The value is ORG-SCOPED (it never touches the
// platform-shared `wage_index_factor`), so the permission alone (org-scoped by RLS) is the gate. NO PHI. Org/actor/membership
// binding is ALWAYS server-side.
import {
  actorOf,
  parse,
  rejectAiActor,
  requireIdempotencyKey,
} from "@chartwarden/shared/route-kit";
import { ChartWardenError } from "@chartwarden/types";
import type { FastifyInstance } from "fastify";
import { writeActorOf } from "./actor";
import { P } from "./guards";
import type { WageIndexRouteService } from "./wage-index-service";
import {
  CreateWageIndexBodySchema,
  SupersedeWageIndexBodySchema,
  WageIndexEffectiveQuerySchema,
  WageIndexIdParamsSchema,
  WageIndexListQuerySchema,
  assertFactorIsString,
} from "./wage-index-typebox";

export interface WageIndexRouteDeps {
  readonly wageIndexService: WageIndexRouteService;
  /** Server-owned identity check; request bodies cannot opt into synthetic preparation. */
  readonly isSyntheticBillingPreparation?: (
    organizationId: string,
    userId: string,
  ) => Promise<boolean>;
}

const READ = P("billing.wage_index.read");
const ADMIN = P("billing.wage_index.admin");
const NO_AI = rejectAiActor();
const IDEMPOTENT = requireIdempotencyKey();
const AUDIT_READ = {
  auditRead: {
    none: "hospice wage index — public CMS reference data keyed by the tenant, no patient data",
  },
} as const;

export function registerWageIndexRoutes(app: FastifyInstance, deps: WageIndexRouteDeps): void {
  const { wageIndexService } = deps;

  // GET /billing/wage-indexes?ccn=&fiscalYearStarting=&includeSuperseded= — newest fiscal year first.
  app.get(
    "/api/v1/billing/wage-indexes",
    { preHandler: [READ], config: AUDIT_READ },
    async (request) => {
      const actor = actorOf(request);
      const q = parse(WageIndexListQuerySchema, request.query);
      return {
        wageIndexes: await wageIndexService.listWageIndexes(actor, {
          ...(q.ccn !== undefined ? { ccn: q.ccn } : {}),
          ...(q.fiscalYearStarting !== undefined
            ? { fiscalYearStarting: q.fiscalYearStarting }
            : {}),
          includeSuperseded: q.includeSuperseded === true,
        }),
      };
    },
  );

  // GET /billing/wage-indexes/effective?ccn=&fiscalYearStarting= — the live tenant value (or null).
  app.get(
    "/api/v1/billing/wage-indexes/effective",
    { preHandler: [READ], config: AUDIT_READ },
    async (request) => {
      const actor = actorOf(request);
      const q = parse(WageIndexEffectiveQuerySchema, request.query);
      return wageIndexService.liveWageIndex(actor, q.ccn, q.fiscalYearStarting);
    },
  );

  // GET /billing/wage-indexes/:id
  app.get(
    "/api/v1/billing/wage-indexes/:id",
    { preHandler: [READ], config: AUDIT_READ },
    async (request) => {
      const actor = actorOf(request);
      const { id } = parse(WageIndexIdParamsSchema, request.params);
      return wageIndexService.getWageIndex(actor, id);
    },
  );

  // POST /billing/wage-indexes — enter the wage index for a CCN + fiscal year (201).
  app.post(
    "/api/v1/billing/wage-indexes",
    { preHandler: [ADMIN, NO_AI, IDEMPOTENT] },
    async (request, reply) => {
      const actor = writeActorOf(request);
      assertFactorIsString(request.body);
      const body = parse(CreateWageIndexBodySchema, request.body);
      const isSyntheticPreparation =
        (await deps.isSyntheticBillingPreparation?.(actor.organizationId, actor.userId)) ?? false;
      const usesReservedSyntheticMarker = body.sourceReference.startsWith(
        SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_PREFIX,
      );
      if (isSyntheticPreparation || usesReservedSyntheticMarker) {
        const currentFiscalYearStarting = hospiceFiscalYearStartingOf(
          new Date().toISOString().slice(0, 10),
        );
        const isFixedLocalFixture =
          isSyntheticPreparation &&
          body.ccn === SYNTHETIC_LOCAL_WAGE_INDEX_CCN &&
          body.fiscalYearStarting === currentFiscalYearStarting &&
          body.cbsaCode === undefined &&
          body.factorDecimal === SYNTHETIC_LOCAL_WAGE_INDEX_FACTOR_DECIMAL &&
          body.sourceReference === SYNTHETIC_LOCAL_WAGE_INDEX_SOURCE_REFERENCE &&
          body.entryReason === SYNTHETIC_LOCAL_WAGE_INDEX_ENTRY_REASON;
        if (!isFixedLocalFixture) {
          throw new ChartWardenError(
            "SYNTHETIC_WAGE_INDEX_RESTRICTED",
            "only the fixed neutral current-year fixture is available to the configured local synthetic preparation identity",
            403,
          );
        }
      }
      return reply.code(201).send(await wageIndexService.createWageIndex(actor, body));
    },
  );

  // POST /billing/wage-indexes/:id/supersede — replace a live value with a corrected one (201; the old row is kept).
  app.post(
    "/api/v1/billing/wage-indexes/:id/supersede",
    { preHandler: [ADMIN, NO_AI, IDEMPOTENT] },
    async (request, reply) => {
      const actor = writeActorOf(request);
      const { id } = parse(WageIndexIdParamsSchema, request.params);
      assertFactorIsString(request.body);
      const body = parse(SupersedeWageIndexBodySchema, request.body);
      return reply.code(201).send(await wageIndexService.supersedeWageIndex(actor, id, body));
    },
  );
}
