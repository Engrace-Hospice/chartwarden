// apps/backend/src/modules/22-documents/routes/write-scope.ts — the document scope checks (F-023, #611, #655),
// shared by the document routes and the verified-upload routes (#1410).
import { resolveActorPermissions } from "@chartwarden/auth";
import { writeActorOf } from "@chartwarden/shared/route-kit";
import { ChartWardenError, DegradedError, NotFoundError } from "@chartwarden/types";
import type { FastifyRequest } from "fastify";
import { getSeam } from "../../../bootstrap/index";
import { canReadInternalDocument } from "../abac-predicates";
import {
  assertNotInternalOnlyForWrite,
  assertNotOrgLibraryForEdit,
  isInternalOnlyAggregateType,
} from "../internal-documents";
import {
  type DocumentScopePurpose,
  ORG_WIDE_LIST_PERMISSION,
  resolveDocumentListScope,
} from "./list-scope";
import type { DocumentRouteService, DocumentWriteActor } from "./service";

export interface DocumentScopeDeps {
  readonly service: DocumentRouteService;
  readonly referralReader?: {
    canAccessReferral(input: {
      organizationId: string;
      userId: string;
      referralId: string;
    }): Promise<boolean>;
  };
}

/**
 * The acting org + BOTH actor ids. They are different id spaces and both are load-bearing (GAP-039):
 * `userId` (the Better Auth `user.id`) becomes `app.user_id` and lands in `audit_event.actor_user_id`
 * via M4's write triggers; `membershipId` is what the M22 `*_by_membership_id` columns record. This
 * used to return the membership id UNDER the name `userId`, which is why passing "the actor" to a
 * write is now passing a `DocumentWriteActor` and never a bare string.
 */
export function actorOf(request: FastifyRequest): {
  organizationId: string;
  actor: DocumentWriteActor;
  roles: readonly string[];
} {
  const { organizationId, userId, membershipId, roles } = writeActorOf(request);
  return { organizationId, actor: { userId, membershipId }, roles };
}

export function createDocumentScopeGuards(deps: DocumentScopeDeps) {
  const { service } = deps;

  async function assertReferralReadAllowed(
    organizationId: string,
    userId: string,
    aggregateType: string | undefined,
    aggregateId: string | undefined,
  ): Promise<void> {
    if (aggregateType !== "referral") return;
    if (!aggregateId) throw new NotFoundError("referral");
    if (!deps.referralReader) {
      throw new DegradedError(
        "referral-reader",
        "referral document reads require the M6 ReferralReader seam",
      );
    }
    const ok = await deps.referralReader.canAccessReferral({
      organizationId,
      userId,
      referralId: aggregateId,
    });
    if (!ok) throw new NotFoundError("referral");
  }

  /** F-023 — the actor's patient scope for document METADATA reads (`null` = org-wide). */
  function metadataScopeOf(
    request: FastifyRequest,
    purpose: DocumentScopePurpose = "read",
  ): Promise<readonly string[] | null> {
    const { organizationId, actor, roles } = actorOf(request);
    return resolveDocumentListScope({
      organizationId,
      userId: actor.userId,
      roles,
      purpose,
      hasOrgWideKey: async () =>
        (await resolveActorPermissions({ organizationId, userId: actor.userId })).has(
          ORG_WIDE_LIST_PERMISSION,
        ),
      resolveCaseload: (c) => getSeam("CaseloadProvider").caseloadPatientIds(c),
      onLookupError: (stage, err) =>
        request.log.warn({ err, stage }, "document scope lookup failed; failing closed"),
    });
  }

  /**
   * F-023 — by-id metadata reads honour the same scope as the list, so a document id learned from a link or an
   * audit row does not reveal a title, patient id or tag outside the caseload. Out of scope is a non-leaking
   * 404. A referral's documents are authorised against that one referral, exactly as in the list.
   */
  async function assertDocumentInScope(
    request: FastifyRequest,
    doc: { patientId: string | null; aggregateType: string; aggregateId: string | null },
    purpose: DocumentScopePurpose = "read",
  ): Promise<void> {
    // ADR-0109 D10 (PR 3) — the published grief-library file is fixed: no generic write route may change it.
    if (purpose === "write") assertNotOrgLibraryForEdit(doc.aggregateType);
    if (doc.aggregateType === "referral") {
      const { organizationId, actor } = actorOf(request);
      try {
        await assertReferralReadAllowed(
          organizationId,
          actor.userId,
          "referral",
          doc.aggregateId ?? undefined,
        );
      } catch (error) {
        // Same body as a missing document, so an id probe cannot tell "a referral document" from "no such document".
        if (error instanceof NotFoundError) throw new NotFoundError("document");
        throw error;
      }
      return;
    }
    // ADR-0109 — an internal-only document (M16's physician letter / discharge summary) is read by ROLE, never by caseload.
    if (isInternalOnlyAggregateType(doc.aggregateType)) {
      // 404 for a caller who may not read it (an id probe learns nothing); 422 for one who may but tries to WRITE (render-only).
      // (a seam-only type, the mailing batch, is a 404 for EVERY role: its one door is OrgDocumentAccessProvider)
      if (!canReadInternalDocument(doc.aggregateType, actorOf(request).roles)) {
        throw new NotFoundError("document");
      }
      if (purpose === "write") assertNotInternalOnlyForWrite(doc.aggregateType);
      return;
    }
    const scope = await metadataScopeOf(request, purpose);
    if (scope === null) return;
    if (doc.patientId !== null && scope.includes(doc.patientId)) return;
    throw new NotFoundError("document");
  }

  /**
   * #611 — the document WRITE routes keyed by id (`PATCH /:id`, `POST /:id/links`, `POST /:id/versions`,
   * `POST|DELETE /:id/tags`) answer with, or act on, a document the actor names by id, so they honour the same
   * caseload scope as the reads. Runs BEFORE the legal-hold ABAC so an out-of-scope id cannot learn "this
   * document exists and is on hold" from a 403.
   *
   * A document with NO patient (an unlinked intake document) has no caseload to test, so only an org-wide actor
   * may touch it — except through `/links` (`allowUnlinked`), whose whole purpose is to attach it to a patient
   * (and that patient is scoped instead, see `assertLinkTargetInScope`).
   */
  async function assertWriteTarget(
    request: FastifyRequest,
    documentId: string,
    allowUnlinked: boolean,
  ): Promise<{ patientId: string | null }> {
    const { organizationId } = actorOf(request);
    const doc = await service.getDocument(organizationId, documentId);
    // ADR-0109 D10 (PR 3) — FIRST, before the patientless early return below: a grief-library file is fixed for every actor and route.
    assertNotOrgLibraryForEdit(doc.aggregateType);
    if (
      doc.patientId === null &&
      doc.aggregateType !== "referral" &&
      !isInternalOnlyAggregateType(doc.aggregateType)
    ) {
      if (allowUnlinked || (await metadataScopeOf(request, "write")) === null) return doc;
      throw new NotFoundError("document");
    }
    await assertDocumentInScope(request, doc, "write");
    return doc;
  }

  async function assertAdmissionBelongsTo(
    organizationId: string,
    admissionId: string | null | undefined,
    patientId: string | null | undefined,
    stranded = false,
  ): Promise<void> {
    if (!admissionId) return;
    const care = await getSeam("AdmissionStatusReader").getAdmissionPatientCare(
      organizationId,
      admissionId as never,
    );
    if (!care) throw new NotFoundError("admission");
    if (care.patientId !== (patientId ?? null)) {
      throw new ChartWardenError(
        "VALIDATION_FAILED",
        stranded
          ? "the document still has an admission; send admissionId: null with patientId: null to detach both"
          : "the admission does not belong to the document's patient",
        422,
      );
    }
  }

  /**
   * #655 — `POST /documents` names a patient and an admission with no FK behind either, so it holds them to the same
   * rules as `/links`: a caseload-scoped uploader may only file for a patient on their caseload (and not for an
   * admission with no patient), and the admission must be that patient's. The patient existing in the org is checked
   * by the service, in its own transaction.
   */
  async function assertUploadTargetAllowed(
    request: FastifyRequest,
    body: { patientId?: string | null; admissionId?: string | null },
  ): Promise<void> {
    const scope = await metadataScopeOf(request, "write");
    if (scope !== null) {
      if (body.patientId ? !scope.includes(body.patientId) : !!body.admissionId)
        throw new NotFoundError("patient");
    }
    await assertAdmissionBelongsTo(
      actorOf(request).organizationId,
      body.admissionId,
      body.patientId,
    );
  }

  return {
    metadataScopeOf,
    assertReferralReadAllowed,
    assertDocumentInScope,
    assertWriteTarget,
    assertAdmissionBelongsTo,
    assertUploadTargetAllowed,
  };
}

export type DocumentScopeGuards = ReturnType<typeof createDocumentScopeGuards>;
