// apps/backend/src/modules/24-billing-medicaid/routes/claims.routes.ts — M24 (§4.1) the claim lifecycle +
// validation + AR surface (routes 1–17, 35, 36). Reads gate on the §4.7 key; mutations compose the §4.8 ABAC
// predicate over the route's `:id` (mapped onto the claim target), the §D12 step-up on submit/replace/void,
// the §8.6 `actor_kind='ai_*'` reject, and the §F08 Idempotency-Key. Org/actor binding is server-side.

import { rejectAiActor, requireIdempotencyKey } from "@chartwarden/shared/route-kit";
import { DegradedError, NotFoundError } from "@chartwarden/types";
import type { FastifyInstance } from "fastify";
import { m24ActorOf } from "./actor";
import {
  ABAC_BODY_PATIENT,
  ABAC_BODY_PE,
  ABAC_CLAIM,
  ABAC_RESULT,
  P,
  STEP_UP,
  optionalIfMatch,
} from "./guards";
import {
  AbandonClaimBody,
  ApplyOverrideBody,
  AssembleClaimBody,
  AssemblyPreviewBody,
  ClaimListQuery,
  ProviderEntityQuery,
  ReplaceClaimBody,
  ReplacementPreviewResponse,
  SubmitClaimBody,
  UpdateDraftClaimBody,
  ValidationWorklistQuery,
  VoidClaimBody,
  parse,
  parseQuery,
} from "./m24-typebox";
import type { M24ReadService } from "./read-service";
import type { M24WriteService } from "./write-service";

export interface ClaimsRouteDeps {
  readonly readService: M24ReadService;
  readonly writeService: M24WriteService;
}

const AI = rejectAiActor("AI principals cannot create or modify Medicaid billing records (D12)");
const IDEMPOTENT = requireIdempotencyKey();
/** The claim list's page size: 50 by default, clamped to 100 (the schema admits up to 200). */
const CLAIM_PAGE_DEFAULT = 50;
const CLAIM_PAGE_MAX = 100;
const pParam = (request: { params: unknown }, key: string): string =>
  (request.params as Record<string, string>)[key] ?? "";

export function registerClaimsRoutes(app: FastifyInstance, deps: ClaimsRouteDeps): void {
  const { readService, writeService } = deps;

  // Read-only capability snapshot; it never creates a claim, reserves R&B days or emits an outbox event.
  app.post(
    "/api/v1/medicaid-claims/assembly-preview",
    {
      preHandler: [
        P("medicaid.claim.assemble"),
        ABAC_BODY_PE("medicaid.claim.assemble", "provider_entity_medicaid_billing_scope"),
        ABAC_BODY_PATIENT("medicaid.claim.assemble"),
      ],
      config: {
        auditRead: {
          resourceKind: "medicaid_claim_assembly_preview",
          patientIdBodyPath: "patientId",
          fields: [
            "coverage",
            "eligibility",
            "room_and_board",
            "medicare_coordination",
            "payer_authorization_evidence",
            "pricing",
          ],
        },
      },
    },
    async (request, reply) => {
      const preview = writeService.previewClaimAssembly;
      if (!preview) {
        throw new DegradedError(
          "MEDICAID_ASSEMBLY_PREVIEW_UNBOUND",
          "the server-authoritative Medicaid assembly preview is not bound in this environment",
        );
      }
      return reply.send(
        await preview.call(
          writeService,
          m24ActorOf(request),
          parse(AssemblyPreviewBody, request.body),
        ),
      );
    },
  );

  // 1 — assemble
  app.post(
    "/api/v1/medicaid-claims",
    {
      preHandler: [
        P("medicaid.claim.assemble"),
        ABAC_BODY_PE("medicaid.claim.assemble", "provider_entity_medicaid_billing_scope"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      const body = parse(AssembleClaimBody, request.body);
      const claim = await writeService.assembleClaim(m24ActorOf(request), body);
      return reply.code(201).send(claim);
    },
  );

  // 2 — list
  app.get(
    "/api/v1/medicaid-claims",
    {
      preHandler: [P("medicaid.claim.read")],
      config: { auditRead: { resourceKind: "medicaid_claim", list: true } },
    },
    async (request, reply) => {
      const q = parseQuery(ClaimListQuery, request.query);
      return reply.send(
        await readService.listClaims(
          m24ActorOf(request),
          {
            state: q.state,
            kind: q.kind,
            mcoId: q.mcoId,
            serviceState: q.serviceState,
            patientId: q.patientId,
            providerEntityId: q.providerEntityId,
          },
          q.cursor,
          Math.min(q.limit ?? CLAIM_PAGE_DEFAULT, CLAIM_PAGE_MAX),
        ),
      );
    },
  );

  // 3 — read one
  app.get(
    "/api/v1/medicaid-claims/:id",
    {
      preHandler: [
        P("medicaid.claim.read"),
        ABAC_CLAIM("medicaid.claim.read", "medicaid_claim_in_billing_manager_caseload"),
      ],
      config: { auditRead: { resourceKind: "medicaid_claim", resourceIdParam: "id" } },
    },
    async (request, reply) => {
      const claim = await readService.getClaim(m24ActorOf(request), pParam(request, "id"));
      if (!claim) throw new NotFoundError("medicaid claim not found");
      return reply.send(claim);
    },
  );

  // Read-only correction review. It uses the same M24 source facts and L1 day classifier as the
  // transactional preparation path; no claim, reservation, outbox event, or queue job is created.
  app.get(
    "/api/v1/medicaid-claims/:id/replacement-preview",
    {
      preHandler: [
        P("medicaid.claim.replace"),
        ABAC_CLAIM("medicaid.claim.replace", "medicaid_claim_in_billing_manager_caseload"),
      ],
      config: {
        auditRead: {
          resourceKind: "medicaid_claim_replacement_preview",
          resourceIdParam: "id",
        },
      },
      schema: { response: { 200: ReplacementPreviewResponse } },
    },
    async (request, reply) => {
      const preview = writeService.previewReplacementClaim;
      if (!preview) {
        throw new DegradedError(
          "MEDICAID_REPLACEMENT_PREVIEW_UNBOUND",
          "the server-authoritative replacement reconstruction preview is not bound in this environment",
        );
      }
      return reply.send(
        await preview.call(writeService, m24ActorOf(request), pParam(request, "id")),
      );
    },
  );

  // 4 — update draft
  app.patch(
    "/api/v1/medicaid-claims/:id",
    {
      preHandler: [
        P("medicaid.claim.update_draft"),
        ABAC_CLAIM("medicaid.claim.update_draft", "medicaid_claim_in_billing_manager_caseload"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      const body = parse(UpdateDraftClaimBody, request.body);
      return reply.send(
        await writeService.updateDraftClaim(m24ActorOf(request), pParam(request, "id"), {
          expectedVersion: optionalIfMatch(request),
        }),
      );
    },
  );

  // 5 — delete draft
  app.delete(
    "/api/v1/medicaid-claims/:id",
    {
      preHandler: [
        P("medicaid.claim.delete_draft"),
        ABAC_CLAIM("medicaid.claim.delete_draft", "medicaid_claim_in_billing_manager_caseload"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      await writeService.deleteDraftClaim(
        m24ActorOf(request),
        pParam(request, "id"),
        optionalIfMatch(request),
      );
      return reply.code(204).send();
    },
  );

  // 6 — validate
  app.post(
    "/api/v1/medicaid-claims/:id/validate",
    {
      preHandler: [
        P("medicaid.validation.run"),
        ABAC_CLAIM("medicaid.validation.run", "medicaid_claim_in_billing_manager_caseload"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) =>
      reply.send(await writeService.validateClaim(m24ActorOf(request), pParam(request, "id"))),
  );

  // 7 — submit (step-up)
  app.post(
    "/api/v1/medicaid-claims/:id/submit",
    {
      preHandler: [
        P("medicaid.claim.submit"),
        ABAC_CLAIM("medicaid.claim.submit", "medicaid_claim_in_billing_manager_caseload"),
        STEP_UP("medicaid.claim.submit"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      const body = parse(SubmitClaimBody, request.body);
      return reply.send(
        await writeService.submitClaim(m24ActorOf(request), pParam(request, "id"), {
          expectedVersion: optionalIfMatch(request),
          channelHint: body.channelHint,
        }),
      );
    },
  );

  // 8 — replace (TOB 817, step-up)
  app.post(
    "/api/v1/medicaid-claims/:id/replace",
    {
      preHandler: [
        P("medicaid.claim.replace"),
        ABAC_CLAIM("medicaid.claim.replace", "medicaid_claim_in_billing_manager_caseload"),
        STEP_UP("medicaid.claim.replace"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      const body = parse(ReplaceClaimBody, request.body);
      return reply.code(201).send(
        await writeService.replaceClaim(m24ActorOf(request), pParam(request, "id"), {
          expectedVersion: optionalIfMatch(request),
          reason: body.reason,
          previewDigest: body.previewDigest,
        }),
      );
    },
  );

  // 9 — void (TOB 818, step-up)
  app.post(
    "/api/v1/medicaid-claims/:id/void",
    {
      preHandler: [
        P("medicaid.claim.void"),
        ABAC_CLAIM("medicaid.claim.void", "medicaid_claim_in_billing_manager_caseload"),
        STEP_UP("medicaid.claim.void"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      const body = parse(VoidClaimBody, request.body);
      return reply.code(201).send(
        await writeService.voidClaim(m24ActorOf(request), pParam(request, "id"), {
          expectedVersion: optionalIfMatch(request),
          reason: body.reason,
        }),
      );
    },
  );

  // 10 — abandon
  app.post(
    "/api/v1/medicaid-claims/:id/abandon",
    {
      preHandler: [
        P("medicaid.claim.update_draft"),
        ABAC_CLAIM("medicaid.claim.update_draft", "medicaid_claim_in_billing_manager_caseload"),
        STEP_UP("medicaid.claim.update_draft"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      const body = parse(AbandonClaimBody, request.body);
      return reply.send(
        await writeService.abandonClaim(m24ActorOf(request), pParam(request, "id"), {
          expectedVersion: optionalIfMatch(request),
          reason: body.reason,
        }),
      );
    },
  );

  // 11 — lines
  app.get(
    "/api/v1/medicaid-claims/:id/lines",
    {
      preHandler: [
        P("medicaid.claim.read"),
        ABAC_CLAIM("medicaid.claim.read", "medicaid_claim_in_billing_manager_caseload"),
      ],
      config: {
        auditRead: { resourceKind: "medicaid_claim_line", resourceIdParam: "id", list: true },
      },
    },
    async (request, reply) =>
      reply.send(await readService.listClaimLines(m24ActorOf(request), pParam(request, "id"))),
  );

  // 12 — submissions
  app.get(
    "/api/v1/medicaid-claims/:id/submissions",
    {
      preHandler: [
        P("medicaid.claim.read"),
        ABAC_CLAIM("medicaid.claim.read", "medicaid_claim_in_billing_manager_caseload"),
      ],
      config: {
        auditRead: { resourceKind: "medicaid_claim_submission", resourceIdParam: "id", list: true },
      },
    },
    async (request, reply) =>
      reply.send(await readService.listSubmissions(m24ActorOf(request), pParam(request, "id"))),
  );

  // 13 — acknowledgments
  app.get(
    "/api/v1/medicaid-claims/:id/acknowledgments",
    {
      preHandler: [
        P("medicaid.claim.read"),
        ABAC_CLAIM("medicaid.claim.read", "medicaid_claim_in_billing_manager_caseload"),
      ],
      config: {
        auditRead: {
          resourceKind: "medicaid_claim_acknowledgment",
          resourceIdParam: "id",
          list: true,
        },
      },
    },
    async (request, reply) =>
      reply.send(await readService.listAcknowledgments(m24ActorOf(request), pParam(request, "id"))),
  );

  // 14 — validation run (RBAC; the run→claim caseload narrowing binds with the M5 CaseloadProvider seam)
  app.get(
    "/api/v1/medicaid-validation-runs/:id",
    {
      preHandler: [P("medicaid.validation.read_run")],
      config: { auditRead: { resourceKind: "medicaid_validation_run", resourceIdParam: "id" } },
    },
    async (request, reply) => {
      const run = await readService.getValidationRun(m24ActorOf(request), pParam(request, "id"));
      if (!run) throw new NotFoundError("validation run not found");
      return reply.send(run);
    },
  );

  // 15 — validation runs for claim
  app.get(
    "/api/v1/medicaid-claims/:id/validation-runs",
    {
      preHandler: [
        P("medicaid.validation.read_run"),
        ABAC_CLAIM("medicaid.validation.read_run", "medicaid_claim_in_billing_manager_caseload"),
      ],
      config: {
        auditRead: { resourceKind: "medicaid_validation_run", resourceIdParam: "id", list: true },
      },
    },
    async (request, reply) =>
      reply.send(await readService.listValidationRuns(m24ActorOf(request), pParam(request, "id"))),
  );

  // 16 — apply override (step-up)
  app.post(
    "/api/v1/medicaid-validation-results/:id/override",
    {
      preHandler: [
        P("medicaid.validation.override"),
        ABAC_RESULT("medicaid.validation.override", "medicaid_override_role_eligible"),
        STEP_UP("medicaid.validation.override"),
        AI,
        IDEMPOTENT,
      ],
    },
    async (request, reply) => {
      const body = parse(ApplyOverrideBody, request.body);
      return reply
        .code(201)
        .send(await writeService.applyOverride(m24ActorOf(request), pParam(request, "id"), body));
    },
  );

  // 17 — overrides audit
  app.get(
    "/api/v1/medicaid-validation-overrides",
    {
      preHandler: [P("medicaid.validation.read_override")],
      config: {
        auditRead: {
          none: "override AUDIT of rule suppressions — actor + rule key, no patient data",
        },
      },
    },
    async (request, reply) => reply.send(await readService.listOverrides(m24ActorOf(request))),
  );

  // 35 — AR aging dashboard
  app.get(
    "/api/v1/medicaid-ar-dashboard",
    {
      preHandler: [P("medicaid.claim.read_ar_dashboard")],
      config: {
        auditRead: {
          none: "Medicaid AR aging + open-claim counts — aggregate, no patient identity",
        },
      },
    },
    async (request, reply) =>
      reply.send(
        await readService.arDashboard(
          m24ActorOf(request),
          parseQuery(ProviderEntityQuery, request.query).providerEntityId,
        ),
      ),
  );

  // 36 — AR metrics (M33-feeding)
  app.get(
    "/api/v1/medicaid-ar-dashboard/metrics",
    {
      preHandler: [P("medicaid.claim.read_metrics")],
      config: { auditRead: { none: "Medicaid billing metrics — aggregate, no patient identity" } },
    },
    async (request, reply) =>
      reply.send(
        await readService.arMetrics(
          m24ActorOf(request),
          parseQuery(ProviderEntityQuery, request.query).providerEntityId,
        ),
      ),
  );

  // 39 — org-wide validation worklist (§5.1 #5): blocked claims grouped by the rule holding them. One
  // server-side join replaces what the web surface used to approximate by fanning out per claim.
  app.get(
    "/api/v1/medicaid-validation-worklist",
    {
      preHandler: [P("medicaid.validation.read_run")],
      config: { auditRead: { resourceKind: "medicaid_claim", list: true } },
    },
    async (request, reply) => {
      const q = parseQuery(ValidationWorklistQuery, request.query);
      return reply.send(await readService.validationWorklist(m24ActorOf(request), q.limit ?? 500));
    },
  );
}
