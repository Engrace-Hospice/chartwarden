import {
  hasOrgWideScope,
  requireAbac,
  requirePermission,
  requireStepUp,
  resolveActorPermissions,
} from "@chartwarden/auth";
// apps/backend/src/modules/08-encounters/routes/encounters-routes.ts — M8-T09 the §4.1 route inventory
// (34 routes) behind the REAL Authorization Contract (`requirePermission`/`requireAbac` from @chartwarden/auth,
// M3) on the §4.5 keys M8 registers into M3's catalog (M8_CONTRIBUTED_PERMISSIONS). Org binding is
// server-side (`request.context`, never the body). Handlers compose over the injected EncounterRouteService
// (in-memory slice; Drizzle in prod under `withOrgContext` so RLS backstops).
//
// §4.6: the cosignature routes (19/20) wire `requireAbac('m8.cosigner_role_match')` — RN ∧ not-self-
// author. GAP-014 (2026-08-09): caseload scoping is now composed too, via the M8-owned `encounter.scope`
// predicate (abac-predicates.ts) on routes 1/2/3/8/18/19/20/22 — the module previously shipped with NO
// route-level caseload enforcement despite the header comment's prior claim it was "composed separately
// upstream" (nothing ever composed it). §7.7: the selections PATCH carries `If-Match` (the row version)
// → 409 STALE_VERSION on skew. Sign routes (14/20/21/25) carry the client's step-up timestamp;
// freshness (≤ 5 min, §2.7 D13) is verified here and injected into the lifecycle machine
// (STEP_UP_AUTH_REQUIRED → 412 when stale).
import {
  type PreHandler,
  ifMatchVersionOf,
  membershipActorOf,
  orgOf,
  requireIfMatch,
} from "@chartwarden/shared/route-kit";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "@chartwarden/types";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { getSeam } from "../../../bootstrap/index";
import { hasSupervisorRole } from "../supervisor-roles";

import { auditContextOf } from "./audit-context";
import { AmendmentDraftParamsSchema } from "./draft-section-typebox";
import {
  AddendumParamsSchema,
  AdministrativeOverrideSchema,
  AttestationSchema,
  BillableQuerySchema,
  CaptureMileageSchema,
  CaptureVitalsSchema,
  CarePlanLinkParamsSchema,
  CarePlanLinkSchema,
  ChartPromotionListParamsSchema,
  ChartPromotionParamsSchema,
  ConfirmVisitModalitySchema,
  CreateAddendumSchema,
  CreateEncounterSchema,
  EncounterListQuerySchema,
  EncounterParamsSchema,
  EvvReconcileSchema,
  FinalizeEncounterSchema,
  HearthnoteEnhanceSchema,
  LateEntryOverrideSchema,
  LinkFaceToFaceSchema,
  ModificationDecisionSchema,
  ModificationParamsSchema,
  RejectChartPromotionSchema,
  SignEncounterSchema,
  SignedSinceQuerySchema,
  SupervisorReleaseSchema,
  UpdateSelectionsSchema,
  VisitReasonsQuerySchema,
  VitalParamsSchema,
  VoidEncounterSchema,
  parse,
} from "./encounters-typebox";
import type { EncounterRouteService, SigningActor } from "./service";
import { reasonSectionFor, visitReasonsFor } from "./visit-reasons";

export interface EncounterRouteDeps {
  service: EncounterRouteService;
  /**
   * The patients on a clinician's caseload (GAP-182) — defaults to M5's published `CaseloadProvider` seam.
   * `userId` is the M2 USER id (what `patient_assignment.clinician_user_id` keys on).
   */
  caseloadPatientIds?: (q: {
    organizationId: string;
    userId: string;
  }) => Promise<readonly string[]>;
}

/**
 * GAP-182 — the caseload narrowing the org-wide encounter list applies. Org-wide scope roles are
 * unrestricted (`null`); everyone else sees their caseload plus the one patient a pinned session names.
 * Fail-CLOSED: a caseload that cannot be resolved narrows to the session patient (or nothing).
 */
async function listScopeOf(
  request: FastifyRequest,
  lookup: NonNullable<EncounterRouteDeps["caseloadPatientIds"]>,
): Promise<readonly string[] | null> {
  const ctx = request.context;
  if (hasOrgWideScope(ctx.roles)) return null;
  const pinned = ctx.attributes?.sessionPatientId;
  const sessionIds = typeof pinned === "string" && pinned.length > 0 ? [pinned] : [];
  if (!ctx.userId) return sessionIds;
  try {
    const caseload = await lookup({ organizationId: ctx.organizationId, userId: ctx.userId });
    return [...new Set([...caseload, ...sessionIds])];
  } catch {
    return sessionIds;
  }
}

/** The session's M2 USER id (a different id space from the membership id): the audit actor of a write's row-trigger images, as the cosign routes pass it. */
function actorUserIdOf(request: FastifyRequest): string | undefined {
  const userId = request.context?.userId;
  return typeof userId === "string" && userId.length > 0 ? userId : undefined;
}

/** The real caller signing an encounter/cosignature/addendum (§3.3/D13) — membership id + M2 session
 *  id, the `encounter_signature` provenance row's actor. `requireStepUp` (composed on the sign routes)
 *  already denied the request if this session's step-up isn't fresh; the service re-resolves the same
 *  seam to capture method/timestamp for real (never trusts a client-supplied claim — see the removed
 *  `stepUpAuthAt` request-body field, git history). Both attributes are stamped by M2's authenticate
 *  hook (`apps/backend/src/bootstrap/plugins/authenticate.ts`) onto every authenticated request. */
function signingActorOf(request: FastifyRequest): SigningActor {
  const ctx = request.context;
  const membershipId = ctx?.attributes.membershipId;
  const sessionId = ctx?.attributes.sessionId;
  if (typeof membershipId !== "string" || typeof sessionId !== "string")
    throw new UnauthorizedError();
  // The M2 USER id rides along for a promoted addendum's `decidedByUserId` (a different id space from the membership id).
  const userId = actorUserIdOf(request);
  return {
    membershipId,
    sessionId,
    roles: ctx.roles ?? [],
    ...(userId !== undefined ? { userId } : {}),
  };
}

/**
 * The caller's permission keys, resolved from the whole request context as `requirePermission` resolves them. The routes that RECOMPUTE a
 * visit-note draft (finalize, sign, an addendum's finalize and sign) pass them on: the draft of a template that reads the admission's facts
 * (M6) asks the same read keys the draft routes do, so a refusal list never tells a caller what the admission holds that they cannot read.
 */
async function permissionsOf(request: FastifyRequest): Promise<ReadonlySet<string>> {
  const context = request.context;
  if (!context) throw new UnauthorizedError();
  return resolveActorPermissions(context);
}

/** The member acting as the visit-note draft and the signed-note view see them (ADR-0114): the session's roles and active membership, never the body. */
function draftViewerOf(request: FastifyRequest): {
  roles: readonly string[];
  membershipId: string | null;
} {
  const ctx = request.context;
  const membershipId = ctx?.attributes.membershipId;
  return {
    roles: ctx?.roles ?? [],
    membershipId: typeof membershipId === "string" && membershipId.length > 0 ? membershipId : null,
  };
}

/** The M2 USER id of the caller (the id space the M36 proposals and the messaging seam use; not the membership id). */
function reviewerUserIdOf(request: FastifyRequest): string {
  const userId = request.context?.userId;
  if (typeof userId !== "string" || userId.length === 0) throw new UnauthorizedError();
  return userId;
}

const encounterIdOf = (request: FastifyRequest): string =>
  parse(EncounterParamsSchema, request.params).encounterId;

/** Today (org-TZ resolved upstream in prod; the slice uses the server clock for the transition stamp). */
const today = (): string => new Date().toISOString().slice(0, 10);

const isRn = (roles: readonly string[]): boolean =>
  roles.includes("rn") || roles.includes("rn_case_manager");
const isSupervisor = hasSupervisorRole;

/**
 * The encounter disciplines the caller's ROLE KEYS entitle them to author as (GAP-029). The create body's
 * `discipline` is a claim, not a fact: it routes the §2.4 LPN/CHHA cosignature and picks the template, so
 * trusting it let an RN file an `lpn` note and then be the "RN" who cosigned it. Role keys are the
 * platform's one derivation (see 07-care-plan/abac-predicates.ts); `rn_case_manager` is an RN.
 */
const AUTHORABLE_DISCIPLINE_ROLES: Readonly<Record<string, string>> = {
  rn: "rn",
  rn_case_manager: "rn",
  lpn: "lpn",
  chha: "chha",
  msw: "msw",
  chaplain: "chaplain",
  volunteer: "volunteer",
  md: "md",
  hospice_physician: "md",
  medical_director: "md",
  np: "np",
  // Therapists (migration 1055): the discipline role-key tokens, like `rn`/`msw`.
  pt: "pt",
  ot: "ot",
  slp: "slp",
};
const authorDisciplinesOf = (roles: readonly string[]): ReadonlySet<string> =>
  new Set(roles.flatMap((r) => AUTHORABLE_DISCIPLINE_ROLES[r] ?? []));

// Static permission guards (§4.5).
const P = (key: string): PreHandler => requirePermission(key) as PreHandler;
const READ = P("encounter.read");
const AUTHOR = P("encounter.author");
const FINALIZE = P("encounter.finalize");
const SIGN = P("encounter.sign");
const COSIGN = P("encounter.cosign");
const COSIGN_RELEASE = P("encounter.cosign_supervisor_release");
const ADDENDUM_AUTHOR = P("encounter.addendum_author");
const ADDENDUM_SIGN = P("encounter.addendum_sign");
const LATE_OVERRIDE = P("encounter.late_entry_override");
const ADMIN_OVERRIDE = P("encounter.administrative_override");
const READ_PERMISSION_INTERNAL = P("encounter.read_internal");
// Second lock (#678): the key alone is not enough — a human session holding it by a custom role would get an
// org-wide encounter read with no caseload check. Same rule as M9/M15/M25 `/internal/...` seams.
const SYSTEM_ONLY: PreHandler = async (request) => {
  const kind = request.context?.attributes?.actorKind;
  if (typeof kind !== "string" || !kind.startsWith("system")) {
    throw new ForbiddenError("this seam route is reachable by system principals only (§4.1)");
  }
};
const VITALS = P("vitals.author");
const MILEAGE = P("mileage.author");

// §4.6 — the m8.cosigner_role_match ABAC guard M8 owns (target = request.params → encounterId).
const ABAC_COSIGN = requireAbac("encounter.cosign", "m8.cosigner_role_match") as PreHandler;

// GAP-014 — the `encounter.scope` caseload guard M8 owns (abac-predicates.ts). `notFoundOnDeny: true`
// matches the platform's §2.2 existence non-leak convention (M6/M7 precedent): a cross-tenant/outside-
// caseload denial must read the same as an absent resource. Every route below already carries
// `encounterId` in `request.params` (the predicate's default target) EXCEPT create (route 1), which
// carries `patientId` in the body instead — the one case `getTarget` lifts a body field, per the same
// "still never trusted for the SUBJECT" convention M7's `discipline_scope` guard uses.
const SCOPE_FOR = (action: string): PreHandler =>
  requireAbac(action, "encounter.scope", { notFoundOnDeny: true }) as PreHandler;

/** WP 3.7: reject a malformed encounter id (422) BEFORE the scope predicate casts it to a uuid (that would be a 500). */
const PROMOTION_PARAMS_UUID = (async (request: FastifyRequest) => {
  parse(ChartPromotionListParamsSchema, request.params);
}) as unknown as PreHandler;
const SCOPE_CREATE = requireAbac("encounter.author", "encounter.scope", {
  notFoundOnDeny: true,
  getTarget: (request) => ({
    patientId: (request.body as { patientId?: unknown } | null)?.patientId,
  }),
}) as PreHandler;

// GAP-028 — author ownership guards (spec §4.1 route table). Each reads `encounterId` (and `addendumId`)
// from `request.params` — the predicates' default target — and resolves the author server-side. Denied
// as 403 (the caller can already see the encounter via SCOPE_*, which runs first and 404s outside the
// caseload, so a 403 here discloses nothing new).
const IS_AUTHOR = (action: string): PreHandler => requireAbac(action, "is_author") as PreHandler;
const IS_AUTHOR_OR_SUPERVISOR = (action: string): PreHandler =>
  requireAbac(action, "is_author_or_supervisor") as PreHandler;
/** A malformed encounter or addendum id is a 422 BEFORE the predicates cast it to a uuid (that cast would be a 500). */
const ADDENDUM_PARAMS_UUID = (async (request: FastifyRequest) => {
  parse(AmendmentDraftParamsSchema, request.params);
}) as unknown as PreHandler;
const IS_ADDENDUM_AUTHOR = (action: string): PreHandler =>
  requireAbac(action, "is_addendum_author") as PreHandler;

// §2.7 D13 / CoP 418.104(c) — `requireStepUp(operationKey)` over the M3 `step_up_recent` predicate
// (real, server-verified freshness; replaces the removed client-timestamp-trusting check).
const STEP_UP = (operationKey: string): PreHandler => requireStepUp(operationKey) as PreHandler;

// §7.7 — the selections PATCH carries the read version in If-Match.
const IF_MATCH = requireIfMatch() as PreHandler;

/**
 * The handlers and options of the four cosignature routes (18-21), written once and built for each subject (ADR-0114 VN-D30). `addendum` is the same
 * workflow for the request an amending addendum opened: it adds the path-parameter check and reads the addendum id from the path.
 */
function cosignatureRoutes(service: EncounterRouteService, todayOf: () => string) {
  const forSubject = (addendumScoped: boolean) => {
    const guard: PreHandler[] = addendumScoped ? [ADDENDUM_PARAMS_UUID] : [];
    /** The encounter (and, for an amendment's request, the addendum) the route names. */
    const subjectOf = (request: FastifyRequest): { encounterId: string; addendumId?: string } =>
      addendumScoped
        ? parse(AmendmentDraftParamsSchema, request.params)
        : { encounterId: encounterIdOf(request) };
    return {
      // 18 — read cosignature-request state.
      read: {
        options: {
          preHandler: [...guard, READ, SCOPE_FOR("encounter.read")],
          config: {
            auditRead: {
              resourceKind: addendumScoped ? "addendum_cosignature" : "encounter_cosignature",
              resourceIdParam: addendumScoped ? "addendumId" : "encounterId",
            },
          },
        },
        handler: async (request: FastifyRequest) => {
          const { organizationId } = membershipActorOf(request);
          const { encounterId, addendumId } = subjectOf(request);
          return service.getCosignature(organizationId, encounterId, addendumId);
        },
      },
      // 19 — cosigner acknowledges (§4.6 m8.cosigner_role_match).
      acknowledge: {
        options: { preHandler: [...guard, COSIGN, ABAC_COSIGN, SCOPE_FOR("encounter.cosign")] },
        handler: async (request: FastifyRequest) => {
          const { organizationId } = membershipActorOf(request);
          const { encounterId, addendumId } = subjectOf(request);
          return service.cosignAcknowledge(
            organizationId,
            encounterId,
            signingActorOf(request),
            todayOf(),
            addendumId,
          );
        },
      },
      // 20 — cosigner signs (§4.6 m8.cosigner_role_match; D13 step-up).
      sign: {
        options: {
          preHandler: [
            ...guard,
            COSIGN,
            ABAC_COSIGN,
            SCOPE_FOR("encounter.cosign"),
            STEP_UP("encounter.cosign"),
          ],
        },
        handler: async (request: FastifyRequest) => {
          const { organizationId, roles } = membershipActorOf(request);
          const { encounterId, addendumId } = subjectOf(request);
          return service.cosignSign(organizationId, encounterId, signingActorOf(request), {
            isQualifiedRn: isRn(roles),
            at: todayOf(),
            ...(addendumId !== undefined ? { addendumId } : {}),
          });
        },
      },
      // 21 — supervisor releases past the 48h hard cap.
      release: {
        options: {
          preHandler: [
            ...guard,
            COSIGN_RELEASE,
            SCOPE_FOR("encounter.cosign_supervisor_release"),
            STEP_UP("encounter.cosign_supervisor_release"),
          ],
        },
        handler: async (request: FastifyRequest, body: { readonly reason: string }) => {
          const { organizationId, userId, roles } = membershipActorOf(request);
          const { encounterId, addendumId } = subjectOf(request);
          const actorUserId = signingActorOf(request).userId;
          return service.supervisorRelease(organizationId, encounterId, {
            isSupervisor: isSupervisor(roles),
            reason: body.reason,
            at: todayOf(),
            actorMembershipId: userId,
            ...(actorUserId !== undefined ? { actorUserId } : {}),
            ...(addendumId !== undefined ? { addendumId } : {}),
          });
        },
      },
    };
  };
  return { note: forSubject(false), addendum: forSubject(true) };
}

export function registerEncounterRoutes(app: FastifyInstance, deps: EncounterRouteDeps): void {
  const { service } = deps;
  const caseloadPatientIds =
    deps.caseloadPatientIds ?? ((q) => getSeam("CaseloadProvider").caseloadPatientIds(q));

  // 1 — create draft encounter.
  app.post("/api/v1/encounters", { preHandler: [AUTHOR, SCOPE_CREATE] }, async (request, reply) => {
    const { organizationId, userId, roles } = membershipActorOf(request);
    const body = parse(CreateEncounterSchema, request.body);
    if (!authorDisciplinesOf(roles).has(body.discipline)) {
      throw new ForbiddenError(
        `your roles do not entitle you to author a '${body.discipline}' note`,
      );
    }
    // A reason chosen at the start of an unscheduled visit: refused BEFORE the draft exists if this pair is not offered it, then
    // saved on the draft IN THE SAME WRITE that creates it (`initialSections`), so the composer opens with it already chosen and a
    // failure can never leave a draft behind without it (a retry would otherwise make a second draft).
    const reasonSection =
      body.reasonCode === undefined
        ? undefined
        : reasonSectionFor(body.encounterType, body.discipline, body.reasonCode);
    const res = await service.createDraft(organizationId, userId, {
      patientId: body.patientId,
      admissionId: body.admissionId,
      visitId: body.visitId,
      encounterType: body.encounterType,
      discipline: body.discipline,
      serviceDate: body.serviceDate,
      faceToFaceEncounterId: body.faceToFaceEncounterId,
      bereavementPlanId: body.bereavementPlanId,
      ...(reasonSection === undefined ? {} : { initialSections: [reasonSection] }),
    });
    return reply.code(201).send(res);
  });

  // 1b — the reasons for visit this (type × discipline) pair offers, read before the encounter exists (the New
  // Encounter form). Static path, registered ahead of the `:encounterId` routes.
  app.get(
    "/api/v1/encounters/visit-reasons",
    {
      preHandler: [AUTHOR],
      config: {
        auditRead: {
          none: "the reasons for visit are shipped vocabulary, identical for every patient — the (type × discipline) pair selects which and no patient content is returned, so there is no disclosure to account for (§164.528)",
        },
      },
    },
    async (request) => {
      const q = parse(VisitReasonsQuerySchema, request.query);
      return {
        encounterType: q.encounterType,
        discipline: q.discipline,
        reasons: visitReasonsFor(q.encounterType, q.discipline),
      };
    },
  );

  // 26 — list encounters (static path BEFORE the :encounterId param routes for clarity).
  // GAP-014: deliberately NOT `encounter.scope`-gated — a list route has no single id for the
  // predicate's target model to scope against (M6/M7 precedent); narrowing rows to caseload is a
  // query-level filtering concern, not a boolean route gate. GAP-182: the narrowing is now applied
  // (`listScopeOf`) — org-wide scope roles see every row, everyone else only their caseload.
  app.get(
    "/api/v1/encounters",
    {
      preHandler: [READ],
      config: { auditRead: { resourceKind: "encounter", list: true } },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const q = parse(EncounterListQuerySchema, request.query);
      const patientIds = await listScopeOf(request, caseloadPatientIds);
      return service.listEncounters(organizationId, {
        ...(patientIds ? { patientIds } : {}),
        patientId: q.patientId,
        admissionId: q.admissionId,
        authorId: q.authorId,
        status: q.status as never,
        lateEntryTier: q.lateEntryTier,
        from: q.from,
        to: q.to,
        limit: q.limit,
      });
    },
  );

  // 27 — RN cosignature work queue.
  app.get(
    "/api/v1/encounters/cosignature-queue",
    {
      preHandler: [COSIGN],
      config: { auditRead: { resourceKind: "encounter", list: true } },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      return service.cosignatureQueue(organizationId);
    },
  );

  // 28 — the author's open notes ("My notes", ADR-0113): draft + finalized, each with its position on the visit-note closure clock.
  app.get(
    "/api/v1/encounters/my-drafts",
    {
      preHandler: [AUTHOR],
      config: { auditRead: { resourceKind: "encounter", list: true } },
    },
    async (request) => {
      const { organizationId, userId } = membershipActorOf(request);
      return service.myDrafts(organizationId, userId);
    },
  );

  // 2 — read one encounter.
  app.get(
    "/api/v1/encounters/:encounterId",
    {
      preHandler: [READ, SCOPE_FOR("encounter.read")],
      config: {
        auditRead: {
          resourceKind: "encounter",
          resourceIdParam: "encounterId",
          patientIdPayloadPath: "patientId",
        },
      },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      return service.getEncounter(organizationId, encounterIdOf(request), draftViewerOf(request));
    },
  );

  // 3 — update selections (§7.7 If-Match). The body used to be published and never read: the clinician's
  // HearthNote arrived, the version bumped, a 200 came back, and nothing was written (#114).
  app.patch(
    "/api/v1/encounters/:encounterId/selections",
    {
      preHandler: [
        AUTHOR,
        SCOPE_FOR("encounter.author"),
        IS_AUTHOR_OR_SUPERVISOR("encounter.author"),
        IF_MATCH,
      ],
    },
    async (request) => {
      const { organizationId, userId: actorMembershipId } = membershipActorOf(request);
      parse(EncounterParamsSchema, request.params);
      const body = parse(UpdateSelectionsSchema, request.body);
      return service.updateSelections(
        organizationId,
        encounterIdOf(request),
        ifMatchVersionOf(request),
        body,
        actorMembershipId,
      );
    },
  );

  // 3b — read the stored selection tree back, assembled. The PATCH had no counterpart read, which is
  // why the discard was invisible from every caller-facing surface (#114).
  app.get(
    "/api/v1/encounters/:encounterId/selections",
    {
      preHandler: [READ, SCOPE_FOR("encounter.read")],
      config: {
        auditRead: {
          resourceKind: "hearthnote_selection",
          resourceIdParam: "encounterId",
          patientIdPayloadPath: "patientId",
          fields: ["selections", "freeText", "layer1Preview"],
        },
      },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      parse(EncounterParamsSchema, request.params);
      return service.getSelections(organizationId, encounterIdOf(request));
    },
  );

  // 3c — the authoring MENU (F-063). `PATCH .../selections` carries `sectionId` and `code` as free
  // strings and the server rejects an unknown one, so a client with no menu could only guess at both —
  // which is why there was no note composer. `resolveTemplate` + `entriesFor` have existed as pure leaf
  // packages since M8-T05; nothing put them on the wire. Derived from the ENCOUNTER's own
  // type/discipline, so the menu offered and the rules `assembleSelections` enforces are the same rules.
  //
  // Not a PHI read — the template skeleton and the shipped vocabulary corpus are the same for every
  // patient — so it carries no `auditRead` config, unlike the selections read beside it.
  app.get(
    "/api/v1/encounters/:encounterId/template",
    {
      preHandler: [READ, SCOPE_FOR("encounter.read")],
      config: {
        auditRead: {
          none: "the template skeleton and the shipped vocabulary corpus are platform data, identical for every patient — the encounter id selects which (type × discipline) menu to resolve and no patient content is returned, so there is no disclosure to account for (§164.528). The selection tree this menu is used to build IS audited, on the read beside it",
        },
      },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      parse(EncounterParamsSchema, request.params);
      return service.getTemplate(organizationId, encounterIdOf(request));
    },
  );

  // 3d — the patient's recorded falls this visit can follow up (WF09). Read from M30's incident register through its published
  // seam; the answer is the id, the org-local date and the severity only. A register that cannot be read is reported as
  // `unavailable` (and logged) rather than as "no falls", and never blocks the note: the reason alone is a complete statement.
  app.get(
    "/api/v1/encounters/:encounterId/fall-incidents",
    {
      preHandler: [
        AUTHOR,
        SCOPE_FOR("encounter.author"),
        IS_AUTHOR_OR_SUPERVISOR("encounter.author"),
      ],
      config: {
        auditRead: {
          resourceKind: "encounter",
          resourceIdParam: "encounterId",
          patientIdPayloadPath: "patientId",
          fields: ["fallIncidents"],
        },
      },
    },
    async (request) => {
      const { organizationId, userId: actorMembershipId } = membershipActorOf(request);
      parse(EncounterParamsSchema, request.params);
      return service.listFallIncidents(
        organizationId,
        encounterIdOf(request),
        actorMembershipId,
        (err) => request.log.warn({ err }, "recorded falls could not be read for a visit"),
      );
    },
  );

  // 4 — capture vitals.
  app.post(
    "/api/v1/encounters/:encounterId/vitals",
    { preHandler: [VITALS, SCOPE_FOR("vitals.author"), IS_AUTHOR_OR_SUPERVISOR("vitals.author")] },
    async (request, reply) => {
      const { organizationId, userId: actorMembershipId } = membershipActorOf(request);
      const body = parse(CaptureVitalsSchema, request.body);
      const res = await service.captureVitals(
        organizationId,
        encounterIdOf(request),
        body,
        actorMembershipId,
        actorUserIdOf(request),
      );
      return reply.code(201).send(res);
    },
  );

  // 5 — edit vitals.
  app.patch(
    "/api/v1/encounters/:encounterId/vitals/:vitalId",
    {
      preHandler: [
        VITALS,
        SCOPE_FOR("vitals.author"),
        IS_AUTHOR_OR_SUPERVISOR("vitals.author"),
        IF_MATCH,
      ],
    },
    async (request) => {
      const { organizationId, userId: actorMembershipId } = membershipActorOf(request);
      const { encounterId, vitalId } = parse(VitalParamsSchema, request.params);
      const body = parse(CaptureVitalsSchema, request.body);
      return service.editVitals(
        organizationId,
        encounterId,
        vitalId,
        body,
        actorMembershipId,
        actorUserIdOf(request),
      );
    },
  );

  // 5b — read back the encounter's vitals (#92).
  //
  // A SIBLING read rather than an expansion of the encounter DTO: `GET /encounters` and the two work
  // queues return `EncounterView[]` through the same projection, so folding vitals into the view would
  // ship every clinician's full measurement set on every list page — a PHI over-fetch to solve a
  // single-chart problem. `encounter.read` + the same `encounter.scope` caseload predicate the
  // encounter read carries, so the vitals of an encounter are exactly as reachable as the encounter.
  app.get(
    "/api/v1/encounters/:encounterId/vitals",
    {
      preHandler: [READ, SCOPE_FOR("encounter.read")],
      config: {
        auditRead: {
          resourceKind: "vitals",
          resourceIdParam: "encounterId",
          patientIdPayloadPath: "patientId",
          fields: [
            "bpSystolic",
            "bpDiastolic",
            "heartRate",
            "respiratoryRate",
            "temperature",
            "spo2",
            "painScore",
            "weight",
            "height",
            "bmi",
            "bloodGlucose",
          ],
        },
      },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      return service.listVitals(organizationId, encounterIdOf(request));
    },
  );

  // 6 — capture mileage.
  app.post(
    "/api/v1/encounters/:encounterId/mileage",
    {
      preHandler: [MILEAGE, SCOPE_FOR("mileage.author"), IS_AUTHOR_OR_SUPERVISOR("mileage.author")],
    },
    async (request, reply) => {
      const { organizationId, userId: actorMembershipId } = membershipActorOf(request);
      const body = parse(CaptureMileageSchema, request.body);
      const res = await service.captureMileage(
        organizationId,
        encounterIdOf(request),
        body,
        actorMembershipId,
      );
      return reply.code(201).send(res);
    },
  );

  // 7 — edit mileage.
  app.patch(
    "/api/v1/encounters/:encounterId/mileage",
    {
      preHandler: [
        MILEAGE,
        SCOPE_FOR("mileage.author"),
        IS_AUTHOR_OR_SUPERVISOR("mileage.author"),
        IF_MATCH,
      ],
    },
    async (request) => {
      const { organizationId, userId: actorMembershipId } = membershipActorOf(request);
      const body = parse(CaptureMileageSchema, request.body);
      return service.editMileage(organizationId, encounterIdOf(request), body, actorMembershipId);
    },
  );

  // 7b — read the mileage row back (F-063). `POST`/`PATCH .../mileage` wrote a real row and nothing
  // returned it — the write-only shape #92 fixed for vitals, on the table beside it. Mileage is
  // encounter-scoped travel rather than clinical content, but it is still on a PHI-bearing row, so it
  // audits as a read of the encounter.
  app.get(
    "/api/v1/encounters/:encounterId/mileage",
    {
      preHandler: [READ, SCOPE_FOR("encounter.read")],
      config: { auditRead: { resourceKind: "mileage", resourceIdParam: "encounterId" } },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      parse(EncounterParamsSchema, request.params);
      return service.getMileage(organizationId, encounterIdOf(request));
    },
  );

  // 8 — link encounter to care-plan elements.
  //
  // F-064 (#159) — the body used to be parsed and DISCARDED: `addCarePlanLink(organizationId,
  // encounterId)` took no third argument, so the M7 refs the link exists to record never reached the
  // service, nothing was persisted, and the 201 carried the ENCOUNTER's own id under the name `linkId`.
  app.post(
    "/api/v1/encounters/:encounterId/care-plan-links",
    { preHandler: [AUTHOR, SCOPE_FOR("encounter.author")] },
    async (request, reply) => {
      const { organizationId, userId, roles } = membershipActorOf(request);
      const body = parse(CarePlanLinkSchema, request.body);
      const res = await service.addCarePlanLink(
        organizationId,
        userId,
        encounterIdOf(request),
        body,
        roles,
      );
      return reply.code(201).send(res);
    },
  );

  // 8b — the links on an encounter (F-064). Without this the table would be write-only even once links
  // persist: nothing projected them, here or on `GET /api/v1/encounters/:id`.
  app.get(
    "/api/v1/encounters/:encounterId/care-plan-links",
    {
      preHandler: [READ, SCOPE_FOR("encounter.read")],
      config: {
        auditRead: {
          none: "Care-plan element refs (problem/goal/intervention ids) for one encounter; no clinical content.",
        },
      },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      return service.listCarePlanLinks(organizationId, encounterIdOf(request));
    },
  );

  // 9 — remove a care-plan link while draft.
  //
  // F-064 — a SOFT invalidate now. This used to load the encounter, check it was mutable, and return
  // 204 having removed nothing: `chartwarden_app` holds DELETE on no M8 table (§3.6 append-only) and there
  // was no column to mark instead. A link that is absent or already removed is a 404, because the old
  // 204 was indistinguishable from a working delete.
  app.delete(
    "/api/v1/encounters/:encounterId/care-plan-links/:linkId",
    {
      preHandler: [
        AUTHOR,
        SCOPE_FOR("encounter.author"),
        IS_AUTHOR_OR_SUPERVISOR("encounter.author"),
      ],
    },
    async (request, reply) => {
      const { organizationId, userId } = membershipActorOf(request);
      const { encounterId, linkId } = parse(CarePlanLinkParamsSchema, request.params);
      await service.removeCarePlanLink(organizationId, userId, encounterId, linkId);
      return reply.code(204).send();
    },
  );

  // 10 — document EVV-missing reason (D9 fallback).
  app.post(
    "/api/v1/encounters/:encounterId/evv-reconcile",
    {
      preHandler: [
        AUTHOR,
        SCOPE_FOR("encounter.author"),
        IS_AUTHOR_OR_SUPERVISOR("encounter.author"),
      ],
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const body = parse(EvvReconcileSchema, request.body);
      return service.documentEvvMissing(
        organizationId,
        encounterIdOf(request),
        body.evvMissingReason,
      );
    },
  );

  // 11 — finalize (Layer-3 gate preview).
  app.post(
    "/api/v1/encounters/:encounterId/finalize",
    { preHandler: [FINALIZE, SCOPE_FOR("encounter.finalize"), IS_AUTHOR("encounter.finalize")] },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const body = parse(FinalizeEncounterSchema, request.body ?? {});
      return service.finalize(organizationId, encounterIdOf(request), today(), {
        lateEntryReason: body.lateEntryReason,
        viewer: { ...draftViewerOf(request), permissions: await permissionsOf(request) },
        actorUserId: actorUserIdOf(request),
      });
    },
  );

  // 12 — invoke HearthNote Layer-2 enhancement. Answers the §2.6 D5 ladder's verdict, not a fabricated
  // modification id (#123). 200 is the spec's own status for this route, and the right one: Layer 2
  // being off is a steady state, not a fault — every call in Phase 1 returns it, and a normal outcome
  // expressed as an HTTP error would pollute error rates and client retry logic for a feature that is
  // simply switched off. The refusal is in the BODY, where a UI can render it.
  app.post(
    "/api/v1/encounters/:encounterId/hearthnote/enhance",
    { preHandler: [FINALIZE, SCOPE_FOR("encounter.finalize"), IS_AUTHOR("encounter.finalize")] },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      parse(HearthnoteEnhanceSchema, request.body);
      return service.enhanceHearthnote(organizationId, encounterIdOf(request));
    },
  );

  // 13 — record per-passage accept/edit/reject.
  app.patch(
    "/api/v1/encounters/:encounterId/hearthnote/modifications/:modId/decisions",
    { preHandler: [FINALIZE, SCOPE_FOR("encounter.finalize"), IS_AUTHOR("encounter.finalize")] },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const { encounterId, modId } = parse(ModificationParamsSchema, request.params);
      parse(ModificationDecisionSchema, request.body);
      return service.recordModificationDecision(organizationId, encounterId, modId);
    },
  );

  // 14 — sign (Layer-3 gate enforced; D13 step-up).
  app.post(
    "/api/v1/encounters/:encounterId/sign",
    {
      preHandler: [
        SIGN,
        SCOPE_FOR("encounter.sign"),
        IS_AUTHOR("encounter.sign"),
        STEP_UP("encounter.sign"),
      ],
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const body = parse(SignEncounterSchema, request.body); // the attestation-confirmed shape
      const signer = { ...signingActorOf(request), permissions: await permissionsOf(request) };
      return service.sign(organizationId, encounterIdOf(request), signer, {
        at: today(),
        lateEntryReason: body.lateEntryReason,
        visitModality: body.visitModality,
        startedAt: body.startedAt,
        endedAt: body.endedAt,
      });
    },
  );

  // 14b — confirm how an ALREADY-SIGNED visit was delivered (rows signed before the modality column).
  // Same gates as the sign route (permission, caseload scope, author-only, fresh step-up): it writes only the
  // three modality columns, a deliberate carve-out of the post-sign immutability rule (§2.7).
  app.post(
    "/api/v1/encounters/:encounterId/visit-modality",
    {
      preHandler: [
        SIGN,
        SCOPE_FOR("encounter.sign"),
        IS_AUTHOR("encounter.sign"),
        STEP_UP("encounter.sign"),
      ],
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const body = parse(ConfirmVisitModalitySchema, request.body);
      return service.confirmVisitModality(
        organizationId,
        encounterIdOf(request),
        signingActorOf(request),
        { visitModality: body.visitModality },
      );
    },
  );

  // 14c — link a DRAFT face-to-face note to the F2F row it documents (a note seeded from a scheduled visit has none).
  app.post(
    "/api/v1/encounters/:encounterId/face-to-face-link",
    {
      preHandler: [
        AUTHOR,
        SCOPE_FOR("encounter.author"),
        IS_AUTHOR_OR_SUPERVISOR("encounter.author"),
      ],
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      parse(EncounterParamsSchema, request.params);
      const body = parse(LinkFaceToFaceSchema, request.body);
      return service.linkFaceToFace(
        organizationId,
        encounterIdOf(request),
        body.faceToFaceEncounterId,
        actorUserIdOf(request),
      );
    },
  );

  // 15 — significant late-entry tier override (supervisor). GAP-014: D13 step-up + caseload scope.
  app.post(
    "/api/v1/encounters/:encounterId/late-entry-override",
    {
      preHandler: [
        LATE_OVERRIDE,
        SCOPE_FOR("encounter.late_entry_override"),
        STEP_UP("encounter.late_entry_override"),
      ],
    },
    async (request) => {
      const { organizationId, userId } = membershipActorOf(request);
      const body = parse(LateEntryOverrideSchema, request.body);
      return service.lateEntryOverride(organizationId, encounterIdOf(request), {
        actorMembershipId: userId,
        reason: body.reason,
      });
    },
  );

  // 16 — administrative >14-day override (director).
  app.post(
    "/api/v1/encounters/:encounterId/administrative-override",
    {
      preHandler: [ADMIN_OVERRIDE, STEP_UP("encounter.administrative_override")],
    },
    async (request) => {
      const { organizationId, userId } = membershipActorOf(request);
      const body = parse(AdministrativeOverrideSchema, request.body);
      return service.administrativeOverride(organizationId, encounterIdOf(request), {
        actorMembershipId: userId,
        reason: body.reason,
      });
    },
  );

  // 17 — void a draft (admin-only; reason ≥ 40 chars).
  app.post(
    "/api/v1/encounters/:encounterId/void",
    { preHandler: [ADMIN_OVERRIDE] },
    async (request) => {
      const { organizationId, userId } = membershipActorOf(request);
      const body = parse(VoidEncounterSchema, request.body);
      return service.voidEncounter(organizationId, encounterIdOf(request), {
        actorMembershipId: userId,
        isAdmin: true,
        reason: body.reason,
        at: today(),
      });
    },
  );

  // 18-21 — the cosignature workflow: read the request's state, the cosigner acknowledges and signs, a supervisor releases past the 48h hard cap. ONE
  // implementation for both subjects (ADR-0114 VN-D30): the note's own request, and the request an amending addendum opened (the same four routes under
  // `/addenda/:addendumId`). The machine, the permissions, the step-up, the ABAC and the error codes are the same; the addendum scope only adds the
  // path-parameter check and that the cosigner is not the addendum's author either (the predicate reads `addendumId` when the route has one). The paths
  // stay literal at each registration: the OpenAPI route scanner reads `app.<method>("<path>")` from source.
  const cosign = cosignatureRoutes(service, today);
  app.get(
    "/api/v1/encounters/:encounterId/cosignature",
    cosign.note.read.options,
    cosign.note.read.handler,
  );
  app.post(
    "/api/v1/encounters/:encounterId/cosignature/acknowledge",
    cosign.note.acknowledge.options,
    cosign.note.acknowledge.handler,
  );
  app.post(
    "/api/v1/encounters/:encounterId/cosignature/sign",
    cosign.note.sign.options,
    async (request) => {
      parse(AttestationSchema, request.body); // validates the attestation-confirmed shape
      return cosign.note.sign.handler(request);
    },
  );
  app.post(
    "/api/v1/encounters/:encounterId/cosignature/supervisor-release",
    cosign.note.release.options,
    async (request) =>
      cosign.note.release.handler(request, parse(SupervisorReleaseSchema, request.body)),
  );
  app.get(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/cosignature",
    cosign.addendum.read.options,
    cosign.addendum.read.handler,
  );
  app.post(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/cosignature/acknowledge",
    cosign.addendum.acknowledge.options,
    cosign.addendum.acknowledge.handler,
  );
  app.post(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/cosignature/sign",
    cosign.addendum.sign.options,
    async (request) => {
      parse(AttestationSchema, request.body); // validates the attestation-confirmed shape
      return cosign.addendum.sign.handler(request);
    },
  );
  app.post(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/cosignature/supervisor-release",
    cosign.addendum.release.options,
    async (request) =>
      cosign.addendum.release.handler(request, parse(SupervisorReleaseSchema, request.body)),
  );

  // 22 — create addendum draft on a signed encounter.
  app.post(
    "/api/v1/encounters/:encounterId/addenda",
    { preHandler: [ADDENDUM_AUTHOR, SCOPE_FOR("encounter.addendum_author")] },
    async (request, reply) => {
      const { organizationId, userId, roles } = membershipActorOf(request);
      const body = parse(CreateAddendumSchema, request.body);
      // GAP-028 — `userId` here is the caller's membership id: the addendum is THEIRS, not the parent's.
      const res = await service.createAddendum(organizationId, encounterIdOf(request), {
        reason: body.reason,
        authorMembershipId: userId,
        authorUserId: actorUserIdOf(request),
        ...(body.amendsSectionIds !== undefined ? { amendsSectionIds: body.amendsSectionIds } : {}),
        roles,
        ...(body.promotionRequestId !== undefined
          ? {
              promotion: {
                requestId: body.promotionRequestId,
                reviewerUserId: reviewerUserIdOf(request),
              },
            }
          : {}),
      });
      return reply.code(201).send(res);
    },
  );

  // 22b - WP 3.7: the secure-message proposals waiting on a reviewer for this encounter's patient. Metadata plus the quoted
  // snapshot (shown, never inserted for the reviewer). Uniform empty answer when the feature is off or the seam is down.
  app.get(
    "/api/v1/encounters/:encounterId/chart-promotions",
    {
      preHandler: [PROMOTION_PARAMS_UUID, ADDENDUM_AUTHOR, SCOPE_FOR("encounter.addendum_author")],
      config: {
        auditRead: {
          resourceKind: "encounter",
          resourceIdParam: "encounterId",
          list: true,
          // Without this the list event carries no resource id; this GET decrypts proposed message text, so the event
          // must name the encounter it was opened on (WP 3.7 review L6).
          listResourceId: true,
        },
      },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      return service.listChartPromotions(
        organizationId,
        encounterIdOf(request),
        reviewerUserIdOf(request),
      );
    },
  );

  // 22c - WP 3.7: decline a proposal. Writes nothing in M8; publishes m8.chart_promotion.decided{rejected}.
  app.post(
    "/api/v1/encounters/:encounterId/chart-promotions/:requestId/reject",
    // Declining is a decision on what enters the chart: the same permission as signing the addendum (WP 3.7 review M4).
    { preHandler: [PROMOTION_PARAMS_UUID, ADDENDUM_SIGN, SCOPE_FOR("encounter.addendum_sign")] },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const { encounterId, requestId } = parse(ChartPromotionParamsSchema, request.params);
      const body = parse(RejectChartPromotionSchema, request.body);
      return service.rejectChartPromotion(organizationId, encounterId, requestId, {
        reviewerUserId: reviewerUserIdOf(request),
        reasonCode: body.reasonCode,
      });
    },
  );

  // 23 — update addendum selections (§7.7 If-Match). Same discard as route 3, same fix (#114).
  app.patch(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/selections",
    {
      preHandler: [
        ADDENDUM_AUTHOR,
        SCOPE_FOR("encounter.addendum_author"),
        IS_ADDENDUM_AUTHOR("encounter.addendum_author"),
        IF_MATCH,
      ],
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const { encounterId, addendumId } = parse(AddendumParamsSchema, request.params);
      const body = parse(UpdateSelectionsSchema, request.body);
      return service.updateAddendumSelections(organizationId, encounterId, addendumId, body);
    },
  );

  // 23b — read an addendum's stored selection tree back, assembled (#114).
  app.get(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/selections",
    {
      preHandler: [READ, SCOPE_FOR("encounter.read")],
      config: {
        auditRead: {
          resourceKind: "hearthnote_selection",
          resourceIdParam: "addendumId",
          patientIdPayloadPath: "patientId",
          fields: ["selections", "freeText", "layer1Preview"],
        },
      },
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const { encounterId, addendumId } = parse(AddendumParamsSchema, request.params);
      return service.getAddendumSelections(organizationId, encounterId, addendumId);
    },
  );

  // 24 — finalize addendum.
  app.post(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/finalize",
    {
      preHandler: [
        ADDENDUM_AUTHOR,
        SCOPE_FOR("encounter.addendum_author"),
        IS_ADDENDUM_AUTHOR("encounter.addendum_author"),
      ],
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const { encounterId, addendumId } = parse(AddendumParamsSchema, request.params);
      return service.finalizeAddendum(organizationId, encounterId, addendumId, {
        ...draftViewerOf(request),
        userId: actorUserIdOf(request),
        permissions: await permissionsOf(request),
      });
    },
  );

  // 25 — sign addendum (D13 step-up).
  app.post(
    "/api/v1/encounters/:encounterId/addenda/:addendumId/sign",
    {
      preHandler: [
        ADDENDUM_SIGN,
        SCOPE_FOR("encounter.addendum_sign"),
        IS_ADDENDUM_AUTHOR("encounter.addendum_sign"),
        STEP_UP("encounter.addendum.sign"),
      ],
    },
    async (request) => {
      const { organizationId } = membershipActorOf(request);
      const { encounterId, addendumId } = parse(AddendumParamsSchema, request.params);
      parse(AttestationSchema, request.body); // validates the attestation-confirmed shape
      return service.signAddendum(
        organizationId,
        encounterId,
        addendumId,
        { ...signingActorOf(request), permissions: await permissionsOf(request) },
        { at: today(), audit: auditContextOf(request) },
      );
    },
  );

  // 29 — internal: BillableEncounterReader seam endpoint (system principal; M23/M24).
  app.get(
    "/api/v1/internal/encounters/billable",
    {
      preHandler: [READ_PERMISSION_INTERNAL, SYSTEM_ONLY],
      config: { auditRead: { resourceKind: "encounter", list: true } },
    },
    async (request) => {
      const organizationId = orgOf(request);
      const q = parse(BillableQuerySchema, request.query);
      return service.billable(organizationId, q.encounterIds);
    },
  );

  // 30 — internal: signed-since seam (system principal; M14 IDG aggregator).
  app.get(
    "/api/v1/internal/encounters/signed-since",
    {
      preHandler: [READ_PERMISSION_INTERNAL, SYSTEM_ONLY],
      config: { auditRead: { resourceKind: "encounter", list: true } },
    },
    async (request) => {
      const organizationId = orgOf(request);
      const q = parse(SignedSinceQuerySchema, request.query);
      return service.signedSince(organizationId, q.since);
    },
  );

  // 31 — internal: M22 PDF-render payload (system principal).
  app.get(
    "/api/v1/internal/encounters/:encounterId/render-payload",
    {
      preHandler: [READ_PERMISSION_INTERNAL, SYSTEM_ONLY],
      config: {
        auditRead: {
          resourceKind: "encounter",
          resourceIdParam: "encounterId",
          patientIdPayloadPath: "patientId",
        },
      },
    },
    async (request) => {
      const organizationId = orgOf(request);
      return service.renderPayload(organizationId, encounterIdOf(request));
    },
  );
}
