import { requireAbac, requirePermission } from "@chartwarden/auth";
import { type PreHandler, writeActorOf } from "@chartwarden/shared/route-kit";
import { UnauthorizedError } from "@chartwarden/types";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  CompleteVerifiedUploadRequest,
  InitiateVerifiedUploadRequest,
  VerifiedUploadParamsSchema,
  parse,
} from "./documents-typebox";
import type { VerifiedUploadService, VerifiedUploadTarget } from "./verified-upload";
import type { DocumentScopeGuards } from "./write-scope";

const UPLOAD = requirePermission("documents.upload") as PreHandler;

export function registerVerifiedUploadRoutes(
  app: FastifyInstance,
  service: VerifiedUploadService,
  scope: DocumentScopeGuards,
): void {
  /**
   * #1410 — the checks `POST /documents` and `/documents/:id/versions` enforce: a new version is scoped (then
   * legal-hold checked) on the target document, a new document on its patient and admission.
   */
  async function assertTargetAllowed(
    request: FastifyRequest,
    reply: FastifyReply,
    target: VerifiedUploadTarget,
  ): Promise<void> {
    const { targetDocumentId } = target;
    if (!targetDocumentId) return scope.assertUploadTargetAllowed(request, target);
    await scope.assertWriteTarget(request, targetDocumentId, false);
    const legalHold = requireAbac("documents.edit_metadata", "legal_hold_aware", {
      getTarget: () => ({ id: targetDocumentId }),
    }) as PreHandler;
    await legalHold.call(request.server, request, reply);
  }

  app.post("/api/v1/document-uploads", { preHandler: [UPLOAD] }, async (request, reply) => {
    const actor = writeActorOf(request);
    const body = parse(InitiateVerifiedUploadRequest, request.body);
    await assertTargetAllowed(request, reply, {
      targetDocumentId: body.targetDocumentId ?? null,
      patientId: body.patientId ?? null,
      admissionId: body.admissionId ?? null,
    });
    const result = await service.initiate({
      ...actor,
      input: {
        mode: body.mode,
        targetDocumentId: body.targetDocumentId ?? null,
        patientId: body.patientId ?? null,
        admissionId: body.admissionId ?? null,
        retentionClass: body.retentionClass,
        aggregateType: body.aggregateType,
        aggregateId: body.aggregateId ?? null,
        title: body.title,
        patientFacing: body.patientFacing ?? false,
        mimeType: body.mimeType,
        byteSize: body.byteSize,
        sha256Hex: body.sha256Hex,
        sourceMetadata: body.sourceMetadata,
      },
    });
    return reply.code(201).send(result);
  });

  app.post(
    "/api/v1/document-uploads/:id/complete",
    { preHandler: [UPLOAD] },
    async (request, reply) => {
      const actor = writeActorOf(request);
      const { id } = parse(VerifiedUploadParamsSchema, request.params);
      parse(CompleteVerifiedUploadRequest, request.body ?? {});
      return service.complete({
        ...actor,
        uploadId: id,
        authorize: (target) => assertTargetAllowed(request, reply, target),
      });
    },
  );

  app.delete("/api/v1/document-uploads/:id", { preHandler: [UPLOAD] }, async (request, reply) => {
    const actor = writeActorOf(request);
    const { id } = parse(VerifiedUploadParamsSchema, request.params);
    await service.abort({ ...actor, uploadId: id });
    return reply.code(200).send({ aborted: true });
  });
}
