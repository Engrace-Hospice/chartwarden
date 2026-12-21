// apps/backend/src/modules/23-billing-medicare/routes/mount.ts — M23 route mount (§4.1) + plugin barrel.
//
// `mountM23Routes` is the single composition-root entry (the M27 `mountM27Routes` precedent), mounted behind
// the same authenticate/security/error chain as every other module's routes. Each §4.1 route group is a
// self-contained plugin that takes the split `{ readService, writeService, assemblyService }` deps from
// {@link M23RouteServices}; this file composes them and re-exports each so a route test can mount one group
// over a fresh in-memory backend. This file touches no SHARED composition file — the composition root
// imports `mountM23Routes` from here and binds the three Drizzle-backed / seam-backed services.
//
// Every route already gates on its §4.6 `requirePermission` key + the §4.7 ABAC chain; every MUTATING route
// composes the §D13 `rejectAiActor` block + the `Idempotency-Key` presence guard, and the filing actions
// (claim submit / replace / void, NOE/NOTR submit, validation override, MAC-credential admin) add the §D14
// `requireStepUp` assertion. Route groups B–F (validation/override, NOE/NOTR, rule-config, eligibility,
// sequestration/MAC, AR/metrics, the internal seams, platform admin) register alongside claims-core as their
// plugins land — each is appended below with the SAME split-service signature.
import type { FastifyInstance } from "fastify";

import { registerTenantClearinghouseRoutes } from "../tenant-clearinghouse/routes";
import { registerClaimMdMedicareRoutingRoutes } from "./claimmd-medicare-routing.routes";
import { registerClaimsRoutes } from "./claims.routes";
import { registerClearinghouseAttemptRoutes } from "./clearinghouse-attempt.routes";
import { registerDdeProviderStatusRoutes } from "./dde-provider-status.routes";
import { registerDdeQueueRoutes } from "./dde-queue.routes";
import { registerEdiProfileRoutes } from "./edi-profile.routes";
import { registerEligibilityRoutes } from "./eligibility.routes";
import type { M23RouteServices } from "./index";
import { type M23InternalSeamProvider, registerInternalSeamRoutes } from "./internal.routes";
import { registerMacCredentialRoutes } from "./mac-credentials.routes";
import { registerMedicareNoticeIssueRoutes } from "./medicare-notice-issues.routes";
import { registerMedicareNoticeWorklistRoutes } from "./medicare-notice-worklist.routes";
import { registerMedicareProviderRoutingRoutes } from "./medicare-provider-routing.routes";
import { registerMetricsRoutes } from "./metrics.routes";
import { registerNoeRoutes } from "./noe.routes";
import { registerNoeExceptionReviewRoutes } from "./noe-exception-review.routes";
import { registerNotrRoutes } from "./notr.routes";
import { registerNpiVerificationRoutes } from "./npi-verification.routes";
import { registerPlatformAdminRoutes } from "./platform-admin.routes";
import { registerRateTableRoutes } from "./rate-table.routes";
import { registerRuleConfigRoutes } from "./rule-config.routes";
import { registerSequestrationPolicyRoutes } from "./sequestration-policy.routes";
import { registerStagingPreparationRoutes } from "./staging-preparation.routes";
import { registerTransferNoticeRoutes } from "./transfer-notice.routes";
import { registerValidationRoutes } from "./validation.routes";
import { registerVisitChargeRoutes } from "./visit-charge.routes";
import { registerWageIndexRoutes } from "./wage-index.routes";

export { type ClaimsRouteDeps, registerClaimsRoutes } from "./claims.routes";
export {
  type ClearinghouseAttemptRouteDeps,
  registerClearinghouseAttemptRoutes,
} from "./clearinghouse-attempt.routes";
export { type DdeQueueRouteDeps, registerDdeQueueRoutes } from "./dde-queue.routes";
export { type EligibilityRouteDeps, registerEligibilityRoutes } from "./eligibility.routes";
export {
  type InternalSeamRouteDeps,
  type M23InternalSeamProvider,
  denyStubInternalSeamProvider,
  registerInternalSeamRoutes,
} from "./internal.routes";
export { type MacCredentialRouteDeps, registerMacCredentialRoutes } from "./mac-credentials.routes";
export { registerMedicareProviderRoutingRoutes } from "./medicare-provider-routing.routes";
export { type MetricsRouteDeps, registerMetricsRoutes } from "./metrics.routes";
export { type NoeRouteDeps, registerNoeRoutes } from "./noe.routes";
export { type NotrRouteDeps, registerNotrRoutes } from "./notr.routes";
export { type PlatformAdminRouteDeps, registerPlatformAdminRoutes } from "./platform-admin.routes";
export { type RateTableRouteDeps, registerRateTableRoutes } from "./rate-table.routes";
export { type RuleConfigRouteDeps, registerRuleConfigRoutes } from "./rule-config.routes";
export {
  type SequestrationPolicyRouteDeps,
  registerSequestrationPolicyRoutes,
} from "./sequestration-policy.routes";
export {
  type TransferNoticeRouteDeps,
  registerTransferNoticeRoutes,
} from "./transfer-notice.routes";
export { type ValidationRouteDeps, registerValidationRoutes } from "./validation.routes";
export { type VisitChargeRouteDeps, registerVisitChargeRoutes } from "./visit-charge.routes";
export { type WageIndexRouteDeps, registerWageIndexRoutes } from "./wage-index.routes";

/**
 * Mount every M23 §4.1 route plugin over the read / write / assembly services. The composition root calls
 * this when a DB client is present, behind the same authenticate/security/error chain as the other modules
 * (the `mountM27Routes` precedent). No read/write method-name overlap, so each plugin binds the services
 * directly.
 */
export function mountM23Routes(
  app: FastifyInstance,
  services: M23RouteServices & { readonly internalSeam?: M23InternalSeamProvider },
): void {
  const { readService, writeService, assemblyService, internalSeam } = services;

  // Route group A — claims core (§4.1 routes #1–#13): assemble / list / detail / patch-draft / delete /
  // validate / submit / replace / void / lines / state-history / submissions / acknowledgments.
  registerClaimsRoutes(app, {
    readService,
    writeService,
    assemblyService,
    payerRouteStatus: services.payerRouteStatus,
    renderPreview: services.renderClaimPreview,
    ...(services.renderSynthetic837iPreview
      ? { renderSynthetic837iPreview: services.renderSynthetic837iPreview }
      : {}),
    ...(services.isSyntheticBillingPreparation
      ? { isSyntheticBillingPreparation: services.isSyntheticBillingPreparation }
      : {}),
    previewIntegrityKey: services.previewIntegrityKey,
    stediTestStaging: services.stediTestStaging,
    ...(services.readStagingSyntheticReadiness
      ? { readStagingSyntheticReadiness: services.readStagingSyntheticReadiness }
      : {}),
    ...(services.stediTestSubmitRateLimit
      ? { stediTestSubmitRateLimit: services.stediTestSubmitRateLimit }
      : {}),
  });

  if (services.stagingPreparationReservationService) {
    if (services.stediTestStaging?.deployment !== "staging") {
      throw new Error("staging preparation service cannot be mounted outside staging");
    }
    registerStagingPreparationRoutes(app, {
      service: services.stagingPreparationReservationService,
      runtime: services.stediTestStaging,
    });
  }

  // Route group B — validation + override (validation-runs read/detail, validate, result override).
  registerValidationRoutes(app, { readService, writeService });
  // Route group C — rule-config (list/detail/create-custom/patch/delete; D5 regulatory-floor protected).
  registerRuleConfigRoutes(app, { readService, writeService });
  // Route group D — NOE / NOTR (list/detail/submit/cancel).
  registerNoeRoutes(app, { readService, writeService });
  if (services.noeExceptionReviewService)
    registerNoeExceptionReviewRoutes(app, services.noeExceptionReviewService);
  if (services.medicareNoticeWorklistService)
    registerMedicareNoticeWorklistRoutes(app, services.medicareNoticeWorklistService);
  if (services.medicareNoticeOperationalIssueService)
    registerMedicareNoticeIssueRoutes(app, services.medicareNoticeOperationalIssueService);
  registerNotrRoutes(app, { readService, writeService });
  // The Medicare transfer notice (TOB 8xC / corrected 8xC / 8xD; CMS Pub. 100-04 ch. 11 §20.1.3–§20.1.4).
  if (services.transferNoticeService) {
    registerTransferNoticeRoutes(app, { transferNoticeService: services.transferNoticeService });
  }
  // ADR-0052 — the DDE work queue: human work tracking for Medicare Direct Data Entry (absent service => not mounted).
  if (services.ddeQueueService) {
    registerDdeQueueRoutes(app, { ddeQueueService: services.ddeQueueService });
  }
  // ADR-0103 D2 — read-only platform status of the DDE provider binding (absent => not mounted).
  if (services.ddeProviderVendor !== undefined) {
    registerDdeProviderStatusRoutes(app, { ddeProviderVendor: services.ddeProviderVendor });
  }
  // ADR-0053 — settle a clearinghouse attempt past the vendor's window (absent service => not mounted).
  if (services.attemptResolutionService) {
    registerClearinghouseAttemptRoutes(app, {
      resolutionService: services.attemptResolutionService,
    });
  }
  // Route group E — eligibility / sequestration-policy / MAC credentials.
  registerEligibilityRoutes(app, { readService, writeService });
  // F-212 — the tenant-entered sequestration policy (absent service => the /billing/sequestration-policies routes are not mounted).
  if (services.sequestrationService) {
    registerSequestrationPolicyRoutes(app, { sequestrationService: services.sequestrationService });
  }
  registerMacCredentialRoutes(app, {
    readService,
    writeService,
    ...(services.macCredentialTestRateLimit
      ? { testRateLimit: services.macCredentialTestRateLimit as never }
      : {}),
  });
  if (services.medicareProviderRoutingService) {
    registerMedicareProviderRoutingRoutes(app, services.medicareProviderRoutingService);
  }
  if (services.claimMdMedicareRoutingService) {
    registerClaimMdMedicareRoutingRoutes(app, services.claimMdMedicareRoutingService);
  }
  // Migration 1269 — the tenant-entered EDI profile (submitter + receiver parties of the 837I interchange).
  if (services.ediProfileService) {
    registerEdiProfileRoutes(app, { ediProfileService: services.ediProfileService });
  }
  // ADR-0053 amendment 2026-11-06 — the tenant's own clearinghouse choice (absent service => not mounted).
  if (services.tenantClearinghouseService) {
    registerTenantClearinghouseRoutes(app, {
      tenantClearinghouseService: services.tenantClearinghouseService,
      ...(services.tenantClearinghouseVerifyRateLimit
        ? { verifyRateLimit: services.tenantClearinghouseVerifyRateLimit as never }
        : {}),
      ...(services.tenantClearinghousePutRateLimit
        ? { putRateLimit: services.tenantClearinghousePutRateLimit as never }
        : {}),
    });
  }
  // F-210 — the tenant-entered hospice rate table (the per-diem input claim assembly prices from).
  if (services.rateTableService) {
    registerRateTableRoutes(app, { rateTableService: services.rateTableService });
  }
  // Migration 1056 — the tenant-entered hospice visit-charge schedule (the charge each visit line is billed at).
  if (services.visitChargeService) {
    registerVisitChargeRoutes(app, { visitChargeService: services.visitChargeService });
  }
  // F-211 — the tenant-entered CMS wage index (the other pricing input claim assembly needs).
  if (services.wageIndexService) {
    registerWageIndexRoutes(app, {
      wageIndexService: services.wageIndexService,
      ...(services.isSyntheticBillingPreparation
        ? { isSyntheticBillingPreparation: services.isSyntheticBillingPreparation }
        : {}),
    });
  }
  // GAP-144 — platform-only admin (platform-rules #41, wage-index load #42).
  if (services.platformAdminService) {
    registerPlatformAdminRoutes(app, { platformAdminService: services.platformAdminService });
  }
  // ADR-0053 amendment precondition 2 — platform-verified NPI ownership (the Claim.MD sweep routes only on it).
  if (services.npiVerificationService) {
    registerNpiVerificationRoutes(app, { npiVerificationService: services.npiVerificationService });
  }
  // Route group F — AR dashboard + metrics (read-only) + the system-principal internal seams (M25/M26/M27).
  registerMetricsRoutes(app, { readService });
  registerInternalSeamRoutes(app, internalSeam ? { internalSeam } : {});
}
