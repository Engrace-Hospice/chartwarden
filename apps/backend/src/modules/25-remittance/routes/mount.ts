// apps/backend/src/modules/25-remittance/routes/mount.ts — M25 route mount (§4.1) + plugin barrel.
//
// The five §4.1 route plugins (remittance / denials / appeals / taxonomy / internal). `mountM25Routes` is
// the single composition-root entry (the M27 `mountM27Routes` precedent), mounted behind the same
// authenticate/security/error chain as every other module's routes; each plugin is also re-exported so a
// route test can mount one group over a fresh in-memory backend. Every route already gates on its §4.6
// `requirePermission` key; the manual-match / denial-detail compose the §4.7 ABAC chain, the override /
// close-write-off / appeal-submit compose the §D15 step-up, and every mutating route declares
// `Idempotency-Key` (§F05).
import type { FastifyInstance } from "fastify";
import { registerAdrRoutes } from "./adr.routes";
import { registerAdrReadinessRoutes } from "./adr-readiness.routes";
import { registerAppealRoutes } from "./appeals.routes";
import { registerAuditRequestRoutes } from "./audit-request.routes";
import { registerAuditResponseRoutes } from "./audit-response.routes";
import { registerBeneficiaryAppealRoutes } from "./beneficiary-appeal.routes";
import { registerBillingOperationsInvestigationRoutes } from "./billing-operations-investigations";
import { registerCaseViewRoutes } from "./case-view.routes";
import { registerClaimMdEraReviewRoutes } from "./claimmd-era-review.routes";
import { registerDenialRoutes } from "./denials.routes";
import type { M25RouteServices } from "./index";
import { registerInternalRoutes } from "./internal.routes";
import { registerLaterTierRoutes } from "./later-tier.routes";
import { registerMedicaidEraReviewRoutes } from "./medicaid-era-review.routes";
import { registerMedicalReviewReportRoutes } from "./medical-review-report.routes";
import { registerPayerAppealRoutes } from "./payer-appeal.routes";
import { registerPayerAppealPathRoutes } from "./payer-appeal-path.routes";
import { registerPlaybookRoutes } from "./playbook.routes";
import { registerQicRoutes } from "./qic.routes";
import { registerRemittanceRoutes } from "./remittance.routes";
import { registerReopeningRoutes } from "./reopening.routes";
import { registerRepresentativeRoutes } from "./representative.routes";
import { registerSubmissionRoutes } from "./submission.routes";
import { registerTaxonomyRoutes } from "./taxonomy.routes";
import { registerTpeRoutes } from "./tpe.routes";

export { type AdrRouteDeps, registerAdrRoutes } from "./adr.routes";
export { type AdrReadinessRouteDeps, registerAdrReadinessRoutes } from "./adr-readiness.routes";
export { type AppealRouteDeps, registerAppealRoutes } from "./appeals.routes";
export { type AuditRequestRouteDeps, registerAuditRequestRoutes } from "./audit-request.routes";
export { type AuditResponseRouteDeps, registerAuditResponseRoutes } from "./audit-response.routes";
export {
  type BeneficiaryAppealRouteDeps,
  registerBeneficiaryAppealRoutes,
} from "./beneficiary-appeal.routes";
export { type CaseViewRouteDeps, registerCaseViewRoutes } from "./case-view.routes";
export { type DenialRouteDeps, registerDenialRoutes } from "./denials.routes";
export { type InternalRouteDeps, registerInternalRoutes } from "./internal.routes";
export { type LaterTierRouteDeps, registerLaterTierRoutes } from "./later-tier.routes";
export {
  type MedicalReviewReportRouteDeps,
  registerMedicalReviewReportRoutes,
} from "./medical-review-report.routes";
export { type PayerAppealRouteDeps, registerPayerAppealRoutes } from "./payer-appeal.routes";
export {
  type PayerAppealPathRouteDeps,
  registerPayerAppealPathRoutes,
} from "./payer-appeal-path.routes";
export { type PlaybookRouteDeps, registerPlaybookRoutes } from "./playbook.routes";
export { type QicRouteDeps, registerQicRoutes } from "./qic.routes";
export { type RemittanceRouteDeps, registerRemittanceRoutes } from "./remittance.routes";
export { type ReopeningRouteDeps, registerReopeningRoutes } from "./reopening.routes";
export {
  type RepresentativeRouteDeps,
  registerRepresentativeRoutes,
} from "./representative.routes";
export { type SubmissionRouteDeps, registerSubmissionRoutes } from "./submission.routes";
export { type TaxonomyRouteDeps, registerTaxonomyRoutes } from "./taxonomy.routes";
export { type TpeRouteDeps, registerTpeRoutes } from "./tpe.routes";

/** Mount every M25 §4.1 route plugin over the Drizzle-backed (or in-memory slice) read + write services. */
export function mountM25Routes(app: FastifyInstance, services: M25RouteServices): void {
  const { readService, writeService, ingestService, adrService } = services;
  const { reopeningService, denialRouteService, tpeService, qicService } = services;
  registerRemittanceRoutes(app, { readService, writeService });
  if (services.claimMdEraReviewService)
    registerClaimMdEraReviewRoutes(app, services.claimMdEraReviewService);
  if (services.medicaidEraReviewService)
    registerMedicaidEraReviewRoutes(app, services.medicaidEraReviewService);
  if (services.billingOperationsInvestigationService)
    registerBillingOperationsInvestigationRoutes(
      app,
      services.billingOperationsInvestigationService,
    );
  registerDenialRoutes(app, { readService, writeService });
  registerAppealRoutes(app, { readService, writeService });
  registerTaxonomyRoutes(app, { readService, writeService });
  registerInternalRoutes(app, { readService, ingestService });
  if (adrService) registerAdrRoutes(app, { adrService });
  if (reopeningService && denialRouteService) {
    registerReopeningRoutes(app, { reopeningService, denialRouteService });
  }
  if (tpeService) registerTpeRoutes(app, { tpeService });
  if (qicService) registerQicRoutes(app, { qicService });
  if (services.submissionService) {
    registerSubmissionRoutes(app, { submissionService: services.submissionService });
  }
  // Milestone 7a-1: later-tier record-keeping + recorded deadlines, audit request intake, the one case view.
  if (services.laterTierService) {
    registerLaterTierRoutes(app, { laterTierService: services.laterTierService });
    if (services.auditRequestService) {
      registerAuditRequestRoutes(app, {
        auditRequestService: services.auditRequestService,
        laterTierService: services.laterTierService,
      });
      // Milestone 7a-2: the response packet (the audit request service carries the packet operations).
      registerAuditResponseRoutes(app, { auditResponse: services.auditRequestService });
    }
  }
  if (services.caseViewService) {
    registerCaseViewRoutes(app, { caseViewService: services.caseViewService });
  }
  // Milestone 12a-1: the organization's payer appeal paths, and payer appeal cases keyed on the denial.
  if (services.payerAppealPathService) {
    registerPayerAppealPathRoutes(app, { payerAppealPathService: services.payerAppealPathService });
  }
  if (services.payerAppealService) {
    registerPayerAppealRoutes(app, {
      payerAppealService: services.payerAppealService,
      ...(services.laterTierService ? { laterTierService: services.laterTierService } : {}),
    });
  }
  // Milestone 13a: the organization's appointment form versions and appointments of representative, and beneficiary-filed appeals.
  if (services.representativeService) {
    registerRepresentativeRoutes(app, { representativeService: services.representativeService });
  }
  if (services.beneficiaryAppealService) {
    registerBeneficiaryAppealRoutes(app, {
      beneficiaryAppealService: services.beneficiaryAppealService,
      ...(services.laterTierService ? { laterTierService: services.laterTierService } : {}),
    });
  }
  // Milestone 8a-1: advisory documentation readiness (deterministic gaps + a deny-stubbed assistant port).
  if (services.adrReadinessService) {
    registerAdrReadinessRoutes(app, { adrReadinessService: services.adrReadinessService });
  }
  // Milestone 9a-1: the denial-reason playbook library and the per-denial panel (organization-authored; nothing seeded).
  if (services.playbookService) {
    registerPlaybookRoutes(app, { playbookService: services.playbookService });
  }
  // Milestone 9a-2: the leadership medical-review report (figures only, computed live; no table, no target).
  if (services.medicalReviewReportService) {
    registerMedicalReviewReportRoutes(app, {
      medicalReviewReportService: services.medicalReviewReportService,
      ...(services.medicalReviewReportRateLimit
        ? { rateLimit: services.medicalReviewReportRateLimit as never }
        : {}),
    });
  }
}
