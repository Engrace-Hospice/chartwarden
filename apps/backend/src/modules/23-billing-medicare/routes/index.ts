// apps/backend/src/modules/23-billing-medicare/routes/index.ts — M23 route-service barrel.
//
// The split READ + WRITE route services the §4.1 M23 route plugins compose over (the M27 `M27RouteServices`
// precedent) and the service-facing actor shapes (request plumbing is `@chartwarden/shared/route-kit`). This barrel
// publishes the service CONTRACTS + the Drizzle-backed factories so the composition root binds them at boot.
//
// The read + write surfaces share no method name (the M27 combined-service precedent); the assembly service
// is a THIRD dep (route #1 `POST /claims/assemble` resolves its M5/M6/M8/M18/M38/M40 reader seams + the
// HIPPS/SIA/sequestration math through it, NOT the write service's low-level persistence path).
import type { DdeProviderVendor } from "@chartwarden/x12-837-client";
import type { ClaimAssemblyService } from "../services/claim-assembly";
import type { ClearinghouseAttemptResolutionService } from "../services/clearinghouse-attempt-resolution-service";
import type { DdeQueueService } from "../services/dde-queue-service";
import type { MedicareNoticeOperationalIssueService } from "../services/medicare-notice-operational-issues";
import type { TransferNoticeService } from "../services/transfer-notice-service";
import type { TenantClearinghouseRouteService } from "../tenant-clearinghouse/tenant-service";
import type { ClaimMdMedicareRoutingService } from "./claimmd-medicare-routing-service";
import type { ClaimsRouteDeps } from "./claims.routes";
import type { MedicareNoticeWorklistService } from "./medicare-notice-worklist";
import type { MedicareProviderRoutingService } from "./medicare-provider-routing-service";
import type { NoeExceptionReviewService } from "./noe-exception-review-service";
import type { NpiVerificationService } from "./npi-verification-service";
import type { PlatformAdminRouteService } from "./platform-admin-service";
import type { RateTableRouteService } from "./rate-table-service";

export {
  type VisitChargeRouteService,
  buildDrizzleVisitChargeService,
  visitChargeVersionsForOrg,
} from "./visit-charge-service";

import type { StagingPreparationReservationService } from "../services/staging-preparation-reservation";
import type { StediTestStagingRuntime } from "../services/stedi-test-staging-runtime";
import type { EdiProfileRouteService } from "./edi-profile-service";
import type { M23ReadRouteService } from "./read-service";
import type { SequestrationPolicyRouteService } from "./sequestration-policy-service";
import type { VisitChargeRouteService } from "./visit-charge-service";
import type { WageIndexRouteService } from "./wage-index-service";
import type { M23WriteRouteService } from "./write-service";

export type { M23ReadActor, M23WriteActor } from "./actor";

export type { M23ReadRouteService } from "./read-service";
export { type M23ReadServicePorts, buildDrizzleM23ReadService } from "./read-service-drizzle";
export {
  type MacSecretCipher,
  buildMacSecretCipher,
  buildMacSecretCipherFromEnv,
  loadMacSecretKek,
} from "./secret-cipher";
export type {
  AuditEventPort,
  JobEnqueuePort,
  M23WriteRouteService,
  M23WriteServicePorts,
  ProviderCcnPort,
  SecretCipherPort,
  WriteOutboxPort,
} from "./write-service";
export { buildDrizzleM23WriteService } from "./write-service-drizzle";

/** The combined READ + WRITE route service (no method-name overlap — the M27 combined-service precedent). */
export type M23CombinedRouteService = M23ReadRouteService & M23WriteRouteService;

/** The split route-service deps the §4.1 M23 route plugins mount over (read + write + claim assembly). */
export interface M23RouteServices {
  readonly readService: M23ReadRouteService;
  readonly writeService: M23WriteRouteService;
  readonly assemblyService: ClaimAssemblyService;
  readonly payerRouteStatus: (
    organizationId: string,
    providerEntityId: string,
    effectiveDate?: string,
    claimId?: string,
  ) => Promise<
    | { readonly status: "verified"; readonly routeFingerprint: string }
    | { readonly status: "not_configured"; readonly reasonCode?: string }
    | { readonly status: "not_applicable" }
  >;
  readonly renderClaimPreview?: ClaimsRouteDeps["renderPreview"];
  /** Exact local synthetic-claim renderer; only supplied when the isolated test identity is configured. */
  readonly renderSynthetic837iPreview?: ClaimsRouteDeps["renderSynthetic837iPreview"];
  readonly previewIntegrityKey?: string;
  readonly stediTestStaging?: StediTestStagingRuntime | null;
  /** Internal operator-only preparation handoff; absent outside an isolated staging composition. */
  readonly stagingPreparationReservationService?: StagingPreparationReservationService;
  readonly readStagingSyntheticReadiness?: ClaimsRouteDeps["readStagingSyntheticReadiness"];
  readonly stediTestSubmitRateLimit?: ClaimsRouteDeps["stediTestSubmitRateLimit"];
  /** F-210 — the tenant-entered hospice rate-table service (absent ⇒ the /billing/rate-tables routes are not mounted). */
  readonly rateTableService?: RateTableRouteService;
  /** Migration 1056 — the tenant-entered visit-charge schedule service (absent ⇒ /billing/visit-charge-schedules is not mounted). */
  readonly visitChargeService?: VisitChargeRouteService;
  /** F-211 — the tenant-entered wage-index service (absent ⇒ the /billing/wage-indexes routes are not mounted). */
  readonly wageIndexService?: WageIndexRouteService;
  /** Exact server-verified local synthetic-preparation identity, used only to constrain its fixed draft fixture. */
  readonly isSyntheticBillingPreparation?: (
    organizationId: string,
    userId: string,
  ) => Promise<boolean>;
  /** ADR-0103 D2 — the vendor the platform bound for DDE at boot (null = manual); absent => the status route is not mounted. */
  readonly ddeProviderVendor?: DdeProviderVendor | null;
  /** GAP-144 — the platform-admin commands (#41 platform-rules, #42 wage-index load); absent => not mounted. */
  readonly platformAdminService?: PlatformAdminRouteService;
  /** ADR-0053 amendment precondition 2 — platform NPI verification (absent => /admin/billing/npi-verifications not mounted). */
  readonly npiVerificationService?: NpiVerificationService;
  /** F-212 — the tenant-entered sequestration-policy service (absent ⇒ the /billing/sequestration-policies routes are not mounted). */
  readonly sequestrationService?: SequestrationPolicyRouteService;
  /** Migration 1269 — the tenant-entered EDI profile service (absent ⇒ /billing/edi-profiles is not mounted). */
  readonly ediProfileService?: EdiProfileRouteService;
  /** ADR-0053 amendment 2026-11-06 — the tenant's own clearinghouse choice (absent ⇒ /tenant/clearinghouse is not mounted). */
  readonly tenantClearinghouseService?: TenantClearinghouseRouteService;
  /** Per-user cap on the tenant clearinghouse `verify` (a vendor call per request); fail-open. Absent = unlimited. */
  readonly tenantClearinghouseVerifyRateLimit?: (request: never, reply: never) => Promise<void>;
  /** Per-user cap on the tenant clearinghouse `PUT` (its 409 says a credential is held elsewhere); fail-open. Absent = unlimited. */
  readonly tenantClearinghousePutRateLimit?: (request: never, reply: never) => Promise<void>;
  /** Per-user and per-organization cap on `POST /billing/mac-credentials/:providerEntityId/test` (a gateway call per request); fail-closed. Absent = unlimited. */
  readonly macCredentialTestRateLimit?: (request: never, reply: never) => Promise<void>;
  /** The Medicare transfer notice (8xC / 8xD) service (absent ⇒ /billing/transfer-notices is not mounted). */
  readonly transferNoticeService?: TransferNoticeService;
  /** ADR-0052 — the DDE work-queue service (absent ⇒ /billing/dde-items is not mounted). */
  readonly ddeQueueService?: DdeQueueService;
  /** ADR-0053 — settles a clearinghouse attempt past the vendor's window (absent ⇒ /billing/clearinghouse-attempts is not mounted). */
  readonly attemptResolutionService?: ClearinghouseAttemptResolutionService;
  readonly medicareProviderRoutingService?: MedicareProviderRoutingService;
  readonly claimMdMedicareRoutingService?: ClaimMdMedicareRoutingService;
  readonly noeExceptionReviewService?: NoeExceptionReviewService;
  readonly medicareNoticeWorklistService?: MedicareNoticeWorklistService;
  readonly medicareNoticeOperationalIssueService?: MedicareNoticeOperationalIssueService;
}

export {
  type MedicareNoticeOperationalIssueService,
  buildMedicareNoticeOperationalIssueService,
} from "../services/medicare-notice-operational-issues";
export {
  type ClaimMdMedicareRoutingService,
  buildClaimMdMedicareRoutingService,
} from "./claimmd-medicare-routing-service";
export { type EdiProfileRouteService, buildDrizzleEdiProfileService } from "./edi-profile-service";
export {
  type MedicareNoticeWorklistService,
  buildDrizzleArtifactReadinessReader,
  buildMedicareNoticeOperationalIssueEvaluator,
  buildMedicareNoticeWorklistService,
} from "./medicare-notice-worklist";
export {
  type MedicareProviderRoutingService,
  buildDrizzleMedicareProviderRoutingService,
} from "./medicare-provider-routing-service";
export {
  type NoeExceptionEvidenceReader,
  type NoeExceptionReviewService,
  buildNoeExceptionReviewService,
} from "./noe-exception-review-service";
export {
  type NpiVerificationService,
  buildDrizzleNpiVerificationService,
  isNpiVerified,
} from "./npi-verification-service";
export { buildMacOnboardingCredentialPort } from "./onboarding-credential-port";
export {
  type PlatformAdminRouteService,
  buildDrizzlePlatformAdminService,
} from "./platform-admin-service";
export {
  type RateTableRouteService,
  buildDrizzleRateTableService,
  hospiceRateTableEffectiveForOrg,
} from "./rate-table-service";

export {
  type SequestrationPolicyRouteService,
  buildDrizzleSequestrationPolicyService,
} from "./sequestration-policy-service";
export {
  type WageIndexRouteService,
  buildDrizzleWageIndexService,
  resolveWageIndexForOrg,
} from "./wage-index-service";
