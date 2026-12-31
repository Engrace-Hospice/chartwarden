// apps/backend/src/modules/22-documents — M22 Document Management module root.
// M22-T03 adds the pure §2.2 document-lifecycle domain under ./lifecycle (versioning, retention classes,
// legal hold, access-log, patient-merge redirect). Storage stays a port (DocumentStorageProvider).
// M22-T04 adds the two §4.3 published seams under ./seams (the §7.2 W2 render handshake + the object store),
// registered into the M1 registry via `registerDocumentSeams` — closing the M39/M6/M8/M11/M12/M13/M14 stubs.
// M22-T06 adds the §4.11 outbox subscriptions (the eight `*.document_requested` render-request consumers)
// + the §4.12 disclosure gates (M39 `ConsentEvaluator` SUD gate + M40 `BaaStatusProvider` external-presign
// gate) under ./outbox-consumers — a pure decision core + real-seam resolvers; the dispatcher binding is
// forward-declared/deferred (M6-T11 / M7-T08 precedent; no new dependsOn edge — M22 deps stay [1, 5]).
// M22-T07 adds the §4.1–4.2 route inventory (33 routes) over an in-memory DocumentRouteService under
// ./routes — behind the REAL Authorization Contract on the §4.6 keys M22 registers into M3's catalog
// (M22_CONTRIBUTED_PERMISSIONS, @chartwarden/auth) — plus the §4.7 ABAC predicates M22 owns (./abac-predicates)
// and the §4.1/§4.12 signed-URL service (T03 plan + T04 presign port + §4.12 BAA gate). Cursor (keyset)
// pagination on every PHI list; If-Match optimistic concurrency on the overlay PUT. M22 deps stay [1, 5]
// (@chartwarden/auth needs no dep edge; the M5 CaseloadProvider seam is reached opaquely via getSeam).
// M22-T08 adds the §7.1 W1 DocLens extraction pipeline under ./extraction — BUILT-NOT-ACTIVE behind the
// `documents.doclens` feature flag (default OFF → routes return 503 EXTRACTION_DISABLED with Retry-After: 0).
// The pure pipeline (classify → extract → discrepancy → review → decide → provenance) lives in
// @chartwarden/intake-extraction; the M32 classifier/extractor/vision capability is consumed OPAQUELY as a
// deny-stub via getSeam (the M22-T06 consent-gate precedent), so M22 deps stay [1, 5] (no M32 edge).
import type { DbClient } from "@chartwarden/db";
import { imageMetadataStripEnabled } from "@chartwarden/shared/image-metadata";
import { DegradedError } from "@chartwarden/types";
import type { FastifyInstance } from "fastify";
import { getSeam } from "../../bootstrap/index";
import { siteDisplayForOrg } from "../../bootstrap/site-display-for-org";
import { registerDocumentAbacPredicates as _registerM22Abac } from "./abac-predicates";
import {
  objectStoreAuditWebhookTokenFromEnv,
  registerMinioAccessLogRoute,
} from "./access-log/minio-access-log-routes";
import { createDbDocumentBackend } from "./documents-route-service-db";
import { createIdentityTargetPorts } from "./extraction/batch-identity";
import { createHttpDoclingClient, doclingConfigFromEnv } from "./extraction/docling-client";
import {
  type DocumentFeatureFlagReader as _DocumentFeatureFlagReader,
  createDocLensPipelineService as _createDocLensPipelineService,
  registerDocLensExtractionRoutes as _registerDocLensExtractionRoutes,
  resolveDocLensCapability as _resolveDocLensCapability,
} from "./extraction/index";
import type { DocLensIntakeEnqueue } from "./extraction/intake-queue";
import { createPendingAddressService } from "./extraction/pending-address-db";
import { registerDocLensPendingAddressRoutes } from "./extraction/pending-address-routes";
import { createProspectSummaryService } from "./extraction/prospect-summary-db";
import { registerDocLensProspectSummaryRoutes } from "./extraction/prospect-summary-routes";
import { createReviewWorkspaceService } from "./extraction/review-workspace";
import {
  type WardenLensPlatformSupportAccess,
  registerDocLensReviewWorkspaceRoutes,
} from "./extraction/review-workspace-routes";
import type { ExtractionWritebackDeps } from "./extraction/writeback-commit-db";
import { selectOutboundFaxTransport } from "./fax/outbound-fax";
import { createDbRecordsRequestService } from "./records-request/records-request-db";
import { createDbRecordsRequestFaxStore } from "./records-request/records-request-fax-db";
import { registerRecordsRequestRoutes } from "./records-request/records-request-routes";
import {
  documentContentScannerFromEnv,
  documentUploadScanRequired,
} from "./routes/document-content-scanner";
import { registerDocumentRoutes as _registerM22Routes } from "./routes/documents-routes";
import { createServerUploadService } from "./routes/server-upload";
import { createSignedUrlService as _createSignedUrlService } from "./routes/signed-url-service";
import { createVerifiedUploadService } from "./routes/verified-upload";
import { registerVerifiedUploadRoutes } from "./routes/verified-upload-routes";
import { createDocumentScopeGuards } from "./routes/write-scope";
import {
  createDocumentStorageProvider,
  createDrizzleStaffMintAccessLog,
  createS3ObjectStore,
  createS3TenantStorageProvisioner,
  s3ObjectStoreConfigFromEnv,
} from "./seams/index";

/**
 * M22L-T01 — mount the M22 document routes over the PRODUCTION Drizzle read backend + ABAC/object
 * resolvers (RLS-scoped under `withOrgContext`). Called from the composition root's db branch. Reads are
 * live (document library + detail, version ledger, intake batch/classification/job/candidate/review,
 * form-template catalog + overlays + fills); metadata/review writes are live, and upload/version creation
 * (GAP-068) and signed-URL presigning run over the bound MinIO/S3 store, answering a typed `DegradedError`
 * 503 only when OBJECT_STORE_* is unset. Replaces the
 * in-memory clinical-core scaffold mount for M22.
 */
export function mountDocumentRoutes(
  app: FastifyInstance,
  db: DbClient,
  flags?: _DocumentFeatureFlagReader,
  writeback: ExtractionWritebackDeps = {},
  intake?: DocLensIntakeEnqueue,
  platformSupportAccess?: WardenLensPlatformSupportAccess,
): void {
  // F-238 — requesting a prospect's older records (cover sheet + code); the upload route links by hand.
  const recordsRequests = createDbRecordsRequestService(db);
  const objectStoreConfig = s3ObjectStoreConfigFromEnv(process.env);
  const objects = objectStoreConfig ? createS3ObjectStore(objectStoreConfig) : null;
  const doclingObjects = objectStoreConfig
    ? createS3ObjectStore({ ...objectStoreConfig, publicEndpoint: objectStoreConfig.endpoint })
    : null;
  const tenantStorage = objectStoreConfig
    ? createS3TenantStorageProvisioner(objectStoreConfig)
    : null;
  // GAP-068 — `POST /documents` + `/documents/:id/versions` store bytes through the SAME bound object store
  // as the presigned flow. Production requires the M22-owned clamd adapter; an absent scanner fails the
  // upload closed before storage when DOCUMENT_UPLOAD_SCAN_REQUIRED=true.
  const uploads = createServerUploadService({
    db,
    logger: app.log, // the production logger: the upload's "best effort" warnings (an orphan object, an abandoned put) must be heard
    objects,
    scanner: documentContentScannerFromEnv(process.env),
    scanRequired: documentUploadScanRequired(process.env),
    stripImageMetadata: imageMetadataStripEnabled(process.env),
    referralReader: {
      canAccessReferral(input) {
        return getSeam("ReferralReader").canAccessReferral(input);
      },
    },
  });
  const backend = createDbDocumentBackend(db, writeback, uploads);
  _registerM22Abac({ resolver: backend.abacResolver });
  _registerM22Routes(app, {
    service: backend.service,
    signedUrl: _createSignedUrlService({
      storage: objects
        ? createDocumentStorageProvider({ objects })
        : {
            presignDownload: () => {
              throw new DegradedError(
                "document-storage",
                "no object-storage presigner is bound (OBJECT_STORE_* is not configured)",
              );
            },
          },
      resolver: backend.objectResolver,
      accessLog: createDrizzleStaffMintAccessLog(db),
    }),
    referralReader: {
      canAccessReferral(input) {
        return getSeam("ReferralReader").canAccessReferral(input);
      },
      getReferralSubject(input) {
        return getSeam("ReferralReader").getReferralSubject(input);
      },
    },
    recordsRequests,
  });
  // GAP-141 — the object-store audit receiver (download confirmation -> `signed_url_consumed`); fail-closed 503
  // until its bearer (OBJECT_STORE_AUDIT_WEBHOOK_TOKEN) is set.
  registerMinioAccessLogRoute(app, {
    db,
    token: objectStoreAuditWebhookTokenFromEnv(process.env),
  });
  registerRecordsRequestRoutes(app, {
    service: recordsRequests,
    referralReader: {
      canAccessReferral: (input) =>
        getSeam("ReferralReader").canAccessReferral({
          ...input,
          referralId: input.referralId as never,
        }),
      getReferralSubject: (input) =>
        getSeam("ReferralReader").getReferralSubject({
          ...input,
          referralId: input.referralId as never,
        }),
    },
    patientReader: async (organizationId, patientId) => {
      const p = await getSeam("PatientReader").findById({ organizationId, id: patientId });
      return p
        ? { lastName: p.lastName, firstName: p.firstName, dateOfBirth: p.dateOfBirth }
        : null;
    },
    // The cover sheet's "From" line: the org's display name only (M1 minimum-necessary site read).
    organizationName: async (organizationId) =>
      (await siteDisplayForOrg(db, organizationId, [])).organizationName,
    // F-238 outbound fax: `FAX_PROVIDER` selects the adapter (dev default: the logging stub; production
    // without a contracted vendor: unconfigured → 503, nothing leaves). See ./fax/outbound-fax.ts.
    fax: {
      transport: selectOutboundFaxTransport({
        isProduction: process.env.NODE_ENV === "production",
        env: process.env,
      }),
      store: createDbRecordsRequestFaxStore(db),
    },
  });
  const referralReader = {
    canAccessReferral: (input: { organizationId: string; userId: string; referralId: string }) =>
      getSeam("ReferralReader").canAccessReferral(input as never),
  };
  registerVerifiedUploadRoutes(
    app,
    createVerifiedUploadService({
      db,
      objects,
      ensureTenantBucket: tenantStorage
        ? (organizationId) => tenantStorage.ensureTenantPrefixes({ organizationId, prefixes: [] })
        : undefined,
      // ADR-0109 D10 (PR 3) — the grief-library video `ftyp` check reads the upload's first bytes back.
      reader: objects,
      scanner: documentContentScannerFromEnv(process.env),
      scanRequired: documentUploadScanRequired(process.env),
      requireEncrypted: objectStoreConfig?.requireServerSideEncryption === true,
      referralReader,
    }),
    createDocumentScopeGuards({ service: backend.service, referralReader }),
  );

  // §7.1 W1 / depends-on-32 — the DocLens extraction surface (F-090). It was BUILT and MOUNTED BY
  // NOTHING: `registerDocLensExtractionRoutes` was re-exported from `extraction/index.ts` and called
  // from no composition root, so `POST /api/v1/intake/uploads/:id/extraction/run` and
  // `/api/v1/intake/jobs/:id/extraction/commit` — both of which the published contract advertises,
  // because `scan-routes.ts` reads SOURCE — answered 404 rather than the 503 this module spends a
  // paragraph specifying. Those are different statements: 404 tells an integrator the endpoint does
  // not exist, 503 EXTRACTION_DISABLED with `Retry-After: 0` tells them the capability is off for
  // this tenant. The second is the true one, and it is what the routes now return.
  //
  // It also meant the activation switch was wired to nothing. `documents.doclens` is a CAPABILITY
  // flag whose whole job is to turn this surface on when M32 lands; flipping it on an unmounted
  // registrar does nothing at all.
  //
  // F-091 — this is where that line changed. The comment here used to say no flag reader was threaded
  // because nothing at boot read the `feature_flag` table: M1's `createDefaultFeatureFlagReader` answered
  // `{}` for every org, and M34's admin surface — which the note credited with WRITING flags — was in
  // fact bound to a stub that threw on all three methods, so the table had neither a reader nor a writer
  // and `documents.doclens` was unreachable from both ends. The composition root now binds the real M1
  // reader and passes it here; `flags` stays optional because a no-db/slice boot has none to give, and
  // absent still resolves to the documented Phase-1 503.
  //
  // Turning the flag ON does not, on its own, make DocLens work — the pipeline still needs M32 to bind a
  // classifier/extractor/vision-verifier, which `_resolveDocLensCapability()` reports. What changes is
  // that the switch is now connected to something: a tenant that has been granted the capability gets the
  // capability's own answer instead of a blanket "off" that no operator could lift.
  _registerDocLensExtractionRoutes(app, {
    // Both layers take the reader: the route gate answers 503 before any work, and the pipeline
    // service re-checks so a caller reaching it by another path cannot skip the capability gate.
    pipeline: _createDocLensPipelineService({
      capability: _resolveDocLensCapability(),
      ...(flags ? { flags } : {}),
    }),
    ...(flags ? { flags } : {}),
    ...(intake ? { intake } : {}),
  });

  // F-237 — the DocLens review screen's server half: the intake queue, the side-by-side workspace (values
  // DEK-decrypted for the reviewer, read-audited), page images from the docling-worker, and the §7.4 W4
  // SUD confirm / reject (published to M5 in the same transaction).
  const doclingConfig = doclingConfigFromEnv(process.env);
  registerDocLensReviewWorkspaceRoutes(
    app,
    createReviewWorkspaceService({
      db,
      ...(writeback.cipher ? { cipher: writeback.cipher } : {}),
      ...(writeback.outbox ? { outbox: writeback.outbox } : {}),
      ...(doclingConfig ? { docling: createHttpDoclingClient(doclingConfig) } : {}),
      ...(doclingObjects
        ? {
            presignSource: async ({ organizationId, bucket, objectKey }) =>
              (
                await doclingObjects.presign({
                  organizationId,
                  descriptor: {
                    bucket,
                    objectKey,
                    ttlSeconds: 120,
                    accessKind: "content_download",
                  },
                })
              ).url,
          }
        : {}),
      patientName: async (organizationId, patientId) => {
        const p = await getSeam("PatientReader").findById({ organizationId, id: patientId });
        return p ? `${p.lastName}, ${p.firstName}` : null;
      },
      // F-238 — per-document identity check + relink (M5 patient, M6 referral, via their seams).
      identity: {
        ports: createIdentityTargetPorts(),
        canAccessReferral: (organizationId, userId, referralId) =>
          getSeam("ReferralReader").canAccessReferral({
            organizationId,
            userId,
            referralId: referralId as never,
          }),
      },
    }),
    platformSupportAccess,
  );
  // F-238 — the prospect summary of a COMPLETED review (reviewer-approved values only; deterministic).
  registerDocLensProspectSummaryRoutes(
    app,
    createProspectSummaryService({
      db,
      ...(writeback.cipher ? { cipher: writeback.cipher } : {}),
      patientName: async (organizationId, patientId) => {
        const p = await getSeam("PatientReader").findById({ organizationId, id: patientId });
        return p ? `${p.lastName}, ${p.firstName}` : null;
      },
    }),
  );
  // F-238 — the admission screen's "an address is waiting in intake review" hint (counts only, no values).
  registerDocLensPendingAddressRoutes(app, createPendingAddressService({ db }));
}

export {
  type DocumentAbacDeps,
  type DocumentAbacFacts,
  type DocumentAbacResolver,
  M22_ABAC_PREDICATES,
  buildDocumentAbacPredicates,
  registerDocumentAbacPredicates,
} from "./abac-predicates";
export { buildPortalDisclosureReader } from "./access-log/portal-disclosures";
// GAP-141 — M22 D7 AI-boundary boot validator (db-present onReady hook in the composition root).
export {
  DOCUMENTS_PROHIBITED_OUTPUT_ENTITY_PREFIXES,
  DocumentsAIBlockViolation,
  type DocumentsAiPromptRegistryPort,
  validateDocumentsAIBlock,
} from "./ai-block";
export {
  createDbDocumentAbacResolver,
  createDbDocumentBackend,
  createDbDocumentRouteService,
  createDbSignedUrlObjectResolver,
} from "./documents-route-service-db";
// M22-T10 — the `documents` data eraser (§8.6 / D9 / D12): DEK-first crypto-erase → legal-hold/Part-2 skip
// → version-aware MinIO + row deletion. Registered over the Phase-0 `documents` deny-stub by the composition
// root (wireModuleErasers, after wireErasers() and before validateErasers()).
export {
  type DocumentEraseCounts,
  type DocumentEraseSkips,
  type DocumentEraseStore,
  type DocumentEraserDeps,
  type DrizzleDocumentEraseDeps,
  createDocumentEraser,
  createDrizzleDocumentEraseStore,
  createInMemoryDocumentEraseStore,
  eraseDocumentRecord,
  registerDocumentErasers,
} from "./erasers/document-eraser";
export { M22_DOCUMENT_RENDERED_EVENT, M22_OUTBOX_EVENTS } from "./events-by-m22";
export * from "./extraction/index";
export * from "./lifecycle/index";
// Onboarding step 3: the operator's upload of a tenant's signed BAA, through this module's own upload pipeline (bootstrap seam port).
export {
  buildEnvTenantBaaDocumentOnboardingPort,
  buildTenantBaaDocumentOnboardingPort,
  isTenantBaaDocumentFiled,
  tenantBaaDocumentUploader,
} from "./onboarding-baa-document-port";
export * from "./outbox-consumers/index";
export { buildPortalUploadIntakePort } from "./portal-upload-intake";
export * from "./records-request/index";
// M22-T09 — §7.5 Statement-of-Disagreement attachment + §7.12/§7.13/§7.15 EVV/encounter/lab render variants
// + §7.16 SUD-redacted placeholder render + the §7.15 lab back-ref deny-stub (M29, Wave H). Pure planning;
// the live render + dispatcher binding are deferred (T06 precedent); M22 deps stay [1, 5].
export * from "./render-variants/index";
export type { DocumentContentScanner } from "./routes/document-content-scanner";
export { type DocumentRouteDeps, registerDocumentRoutes } from "./routes/documents-routes";
export { type CursorPage, M22_PAGE_SIZE, paginate } from "./routes/pagination";
export {
  type ServerUploadService,
  createServerUploadService,
  decodeBase64Content,
  verifyUploadContent,
} from "./routes/server-upload";
export {
  type DocumentBackendInspect,
  type DocumentRouteSeed,
  type DocumentRouteService,
  type DocumentView,
  createInMemoryDocumentBackend,
} from "./routes/service";
export {
  type MintedSignedUrl,
  type SignedUrlObjectResolver,
  type SignedUrlService,
  createSignedUrlService,
} from "./routes/signed-url-service";
export {
  type InitiateVerifiedUploadInput,
  MAX_DOCUMENT_UPLOAD_BYTES,
  type VerifiedUploadService,
  createVerifiedUploadService,
} from "./routes/verified-upload";
export { registerVerifiedUploadRoutes } from "./routes/verified-upload-routes";
export * from "./seams/index";
export {
  registerAiBlockValidatorWorker,
  scheduleAiBlockValidator,
} from "./workers/ai-block-validator-worker";
// GAP-140/141 — the M22 §4.8 workers: form-render (consumes queued form fills), retention-rotation (promote /
// report intake_artifact disposition+30d), the nightly ai-block-validator re-run.
export {
  M22_FORM_RENDER_PLATFORM_JOB_ID,
  registerFormRenderWorker,
  scheduleFormRender,
} from "./workers/form-render-worker";
export {
  M22_RETENTION_ROTATION_PLATFORM_JOB_ID,
  registerRetentionRotationWorker,
  scheduleRetentionRotation,
} from "./workers/retention-rotation-worker";
