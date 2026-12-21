// apps/backend/src/modules/34-saas-tenant-platform — M34 SaaS Tenant Platform module root.
//
// The platform control plane: tenant lifecycle + onboarding state machine, per-tenant DEK lifecycle /
// cryptographic shred, DSAR & tenant-export fulfilment, platform-ops support sessions (tenant-consented
// break-glass), and the platform-tenant BAA register + feature-flag admin UI (§1.1). The pure domain
// (seams / repositories / services / state machines + M34's own `TenantExportShard`) lives in
// `@chartwarden/saas-tenant-platform`; this backend module is the Fastify-side wiring root — it re-exports
// the §4.5 permission keys M34 contributes to M3, the §4.6 ABAC predicates M34 owns, the §4.9 outbox
// event catalog, and the seam boot wiring (`bootstrapModule34` / `validateSeams`). Mirrors the M22
// barrel: this file exports the registration surfaces; the composition root invokes them in the boot
// gate (`wireModuleSeams` / the permission mirror-row merge / `registerTenantPlatformAbacPredicates`).
//
// Phase boundary (§0): Phase 1 (schema + migrations) + Phase 2A/2B (seams/repos/lifecycle + perms/ABAC/
// events/alert-rules) are DONE. Phase 2C (this phase) mounts the §4.1–4.2 platform/tenant/public route
// inventory behind `withPlatformContext`/`withOrgContext` on the §4.5 keys + the §4.6 ABAC chain
// (`mountTenantPlatformRoutes` at the foot of this file). The LIVE BullMQ worker construction + binding
// every worker port to its real M1/M2/M4/M22/M36 adapter (the command routes only ENQUEUE today) is the
// SEPARATE Phase-2D follow-up — see the typed TODOs in routes/*/service.ts + seam-bootstrap.ts.

// §2.5 r2 / §7.1 step 3 — the forward `TenantOrgCreationProvider` seam (M2 implements it later; deny-stub
// today). Re-exported so the M2 registration site + the provision-worker consumer have one import.
export type {
  TenantOrgCreationIntent,
  TenantOrgCreationProvider,
  TenantOrgCreationResult,
} from "@chartwarden/saas-tenant-platform";
// §4.6 — the seam boot wiring. M34's seams are PACKAGE-OWNED (the D5 `TenantKeyProvider` interface is
// imported by M1's envelope helper FROM `@chartwarden/saas-tenant-platform`, so the live-impl registry
// lives there, not in the M1 registry). The composition root calls
// `bootstrapModule34({ tenantKeyProvider, … })` inside the boot gate, then `validateSeams()` (which
// THROWS if the mandatory `TenantKeyProvider` is missing, D5) — both re-exported here so the M34 wiring
// site is one import.
// §3.8 — M34's own `TenantExportShard` (the inverse-fan-out self-shard) + its store port. The export
// worker (Phase 2D) registers this via `registerTenantExportShard` alongside every other module's shard.
export {
  type BootstrapModule34Deps,
  type M34ExportShardStore,
  type M34ExportTableRows,
  M34SeamError,
  M34_EXPORT_TABLES,
  M34_MODULE_KEY,
  TenantKeyProviderUnregistered,
  bootstrapModule34,
  createInMemoryM34ExportShardStore,
  createTenantExportShardForM34,
  denyStubTenantOrgCreationProvider,
  getTenantExportShard,
  getTenantKeyProvider,
  getTenantLifecycleProvider,
  getTenantOnboardingProvider,
  getTenantOrgCreationProvider,
  getTenantSubscriptionEntitlementReader,
  getTenantSupportSessionProvider,
  listTenantExportShards,
  registerTenantExportShard,
  setTenantKeyProvider,
  setTenantLifecycleProvider,
  setTenantOnboardingProvider,
  setTenantOrgCreationProvider,
  setTenantSubscriptionEntitlementReader,
  setTenantSupportSessionProvider,
  validateSeams as validateModule34Seams,
} from "@chartwarden/saas-tenant-platform";
// §4.6 — the eight ABAC predicate resolvers M34 owns + registers into M3's named-predicate registry.
// `registerTenantPlatformAbacPredicates` is invoked at boot (after the M5 `CaseloadProvider` seam is
// registered) by the composition root, idempotently (single-owner registry; the M22 precedent).
export {
  type FeatureFlagFacts,
  M34_ABAC_PREDICATES,
  type OnboardingTaskFacts,
  type SupportConsentGrantFacts,
  type TenantPlatformAbacDeps,
  type TenantPlatformAbacResolver,
  buildTenantPlatformAbacPredicates,
  registerTenantPlatformAbacPredicates,
} from "./abac-predicates";
export { buildDrizzleTenantPlatformAbacResolver } from "./abac-resolver-drizzle";
// §8.4 / D6 — the `saas_tenant_platform_class` data eraser (tenant-offboarding control-plane cleanup).
// The composition root registers `registerSaasTenantPlatformErasers` over the Phase-0 deny-stub (the same
// `registerModuleErasers` hook M5/M6/M22/M36/M40 use). The pure eraseFn lives in the package; this backend
// wrapper adapts it to the M1 `DataEraser` contract.
export {
  type DrizzleSaasTenantPlatformEraseDeps,
  type SaasTenantPlatformEraserDeps,
  createDrizzleSaasTenantPlatformEraseStore,
  createSaasTenantPlatformEraser,
  registerSaasTenantPlatformErasers,
} from "./erasers/saas-tenant-platform-eraser";
// §4.9 — M34's outbox event catalog (the eighteen typed `m34.*` alert payloads). Merged into the
// platform outbox-event catalog by the composition root; the dispatcher validates each publish against
// the declared `payloadSchema` + `declaredConsumers`.
export { M34_OUTBOX_EVENTS } from "./events-by-m34";
export { buildFeatureFlagKillSwitchPorts } from "./feature-flag-kill-switch-ports";
// GAP-163 — the nightly bundle-expiry reaper (worker + its own schedule).
export {
  registerM34BundleExpiryWorker,
  scheduleM34BundleExpiryJob,
} from "./jobs/bundle-expiry-worker";
// GAP-163 - the BAA radar, the support-session close sweep and the onboarding advance worker.
export {
  createOnboardingAdvancer,
  describeM34SweepSchedules,
  registerM34BaaExpiryWorker,
  registerM34OnboardingAdvanceWorker,
  registerM34SupportSessionCloseWorker,
  scheduleM34PlatformSweepJobs,
} from "./jobs/platform-sweeps-worker";
// Phase 2D — the LIVE BullMQ worker construction + the four cron-schedule producers (the §4.3 jobs). The
// composition root calls these from a worker-runner section (the M4-T11 `registerAuditWorkers` precedent),
// guarded by a Valkey connection.
export {
  type M34WorkerDeps,
  M34WorkerPortUnbound,
  buildM34WorkerPorts,
  registerM34DekRotateWorker,
  registerM34DsarExportWorker,
  registerM34ProvisionWorker,
  registerM34ShredWorker,
  registerM34TenantExportWorker,
  scheduleM34Jobs,
} from "./jobs/saas-jobs";
// Slice 7 (7S) - the support-session ports bound once at the composition root and shared by the platform service, the tenant service
// and the close sweep; the support-grant operations bundle piece 7B is handed; the ledger hook for an operator's writes on a tenant.
export {
  type SupportPortAlerts,
  type SupportPortOutbox,
  type SupportSessionPortDeps,
  type SupportSessionPorts,
  createSupportGrantOperationsOver,
  createSupportSessionPorts,
  patientBelongsToOrganizationOver,
} from "./jobs/support-session-ports";
// `tenant.provision` without the external gateway (opt-in; single-VPS): in-process invitation delivery + the gate.
export {
  type LocalProvisioningDecision,
  type LocalProvisioningPrerequisites,
  M34LocalProvisioningError,
  createLocalInvitationDelivery,
  m34ProvisionJobCapabilities,
  resolveLocalProvisioning,
} from "./local-provisioning";
export {
  type TenantAccountIdentityFacts,
  readTenantAccountIdentityFactsOnTx,
} from "./onboarding/tenant-account-identity-reader";
export {
  buildM34ProvisionQueue,
  buildM34ProvisionStartedConsumer,
} from "./outbox-consumers/provision-started";
// §4.5 — the forty-one permission keys M34 contributes to M3's catalog (the auth-package mirror-row
// projector consumes `M34_CONTRIBUTED_PERMISSIONS`; the route layer gates on these keys, Phase 2C).
export {
  type M34ContributedPermissionKey,
  M34_CONTRIBUTED_PERMISSIONS,
  M34_PERMISSION_KEYS,
} from "./permission-keys";
export {
  type M34ProvisionGateway,
  createM34ProvisionGateway,
  m34ProvisionGatewayConfigFromEnv,
} from "./provision-gateway";
// §4.1 — the platform-ops tenant-lifecycle route surface (tenants / tenant-invitations / key-ring /
// onboarding-templates), behind `requirePermission` on the §4.5 keys + `requireAbac` on
// `tenant_lifecycle_platform_ops` + §6/D10 `requireStepUp` on the command routes. The READ/LIST routes
// (which the Phase-3 platform-ops screens consume) are fully live over the injected route service; the
// lifecycle-command routes ENQUEUE the §4.3 worker job (the live BullMQ worker construction is Phase 2D —
// see routes/platform/service.ts). The composition root calls `mountTenantPlatformRoutes` when a DB
// client is present (the M36 `mountMessagingRoutes` precedent).
export {
  type EnqueuePort,
  type TenantPlatformRouteSeed,
  type TenantPlatformRouteService,
  createInMemoryTenantPlatformBackend,
  registerBaaRegisterRoutes,
  registerFeatureFlagAdminRoutes,
  registerOnboardingTemplateRoutes,
  registerSignupIntentRoutes,
  registerSupportSessionRoutes,
  registerTenantExportApprovalRoutes,
  registerTenantInvitationRoutes,
  registerTenantKeyRingRoutes,
  registerTenantPlatformRoutes,
} from "./routes/platform/index";
export { createDrizzleSupportLedgerRecorder } from "./routes/platform/support-ledger-drizzle";
export type {
  SupportLedgerRecorder,
  SupportLedgerWrite,
} from "./routes/platform/support-ledger-hook";
// §4.1 — the PUBLIC (session-less, pre-organization) self-serve signup surface, gated 503 SIGNUP_DISABLED
// behind the `m34.self_serve_signup` feature flag (default OFF for the platform; the M22 doclens 503 precedent).
export {
  type PublicSignupRouteDeps,
  type SignupIntentRouteService,
  registerPublicSignupRoutes,
} from "./routes/public/signup-intents";
// §4.1 — the TENANT-scoped route surface (support-consent-grants / dsar-export-jobs / tenant-export-jobs /
// onboarding-tasks / baa), behind `requirePermission` on the §4.5 keys + the §4.6 ABAC chain + `withOrgContext`
// (the tenant's own org, M2 `staff` session class). READ/LIST routes are live over the injected service; the
// command routes enqueue the §4.3 worker job. The Phase-3 admin/onboarding screens consume the READ surface.
export {
  type TenantRouteService,
  type TenantRoutesDeps,
  createInMemoryTenantBackend,
  registerTenantTenantRoutes,
} from "./routes/tenant/index";
// Phase 2D — bind the PACKAGE-OWNED seams (lifecycle / onboarding / support-session + the MANDATORY D5
// `TenantKeyProvider`) to their real Drizzle-backed implementations over the §3 repositories. The
// composition root calls `registerM34SeamProviders(deps)` from `wireModuleSeams()` BEFORE
// `validateModule34Seams()` — replacing the boot `SLICE_MODULE_34_SEAM_DEPS` deny-stubs.
export {
  type KekUnwrapPort,
  type M34SeamRegistrationDeps,
  type RunInOrgContext,
  type RunInPlatformContext,
  TenantKeyDestroyed,
  TenantKeyMissing,
  TenantKeyVersionMissing,
  registerM34SeamProviders,
} from "./seam-registration";
export {
  type WardenLensSupportAccess,
  type WardenLensSupportAccessDeps,
  type WardenLensSupportAccessInput,
  type WardenLensSupportReadInput,
  createWardenLensSupportAccess,
} from "./wardenlens-support-access";
// Phase 2D — the LIVE composition glue: the seam-provider registration over real repos/tenancy runners,
// the Drizzle-backed route services, the §4.3 queue producers (EnqueuePort), and the worker deps. The
// composition root imports these to bind M34's real dependencies (see apps/backend/src/index.ts).
export {
  M34InfraPortUnbound,
  M34_PLATFORM_JOB_ID,
  assertM34JobCapability,
  buildDrizzlePlatformService,
  buildDrizzleTenantService,
  buildM34WorkerDeps,
  buildPlatformEnqueue,
  buildTenantEnqueue,
  enableM34JobCapability,
  registerLiveM34Seams,
  wireM34Tenancy,
} from "./wiring";

import type { DbClient } from "@chartwarden/db";
import { ChartWardenError } from "@chartwarden/types";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  type TenantPlatformRouteService as _TenantPlatformRouteService,
  createInMemoryTenantPlatformBackend as _createInMemoryTenantPlatformBackend,
  registerBaaRegisterRoutes as _registerBaaRegisterRoutes,
  registerFeatureFlagAdminRoutes as _registerFeatureFlagAdminRoutes,
  registerOnboardingTemplateRoutes as _registerOnboardingTemplateRoutes,
  registerSignupIntentRoutes as _registerSignupIntentRoutes,
  registerSupportSessionRoutes as _registerSupportSessionRoutes,
  registerTenantExportApprovalRoutes as _registerTenantExportApprovalRoutes,
  registerTenantInvitationRoutes as _registerTenantInvitationRoutes,
  registerTenantKeyRingRoutes as _registerTenantKeyRingRoutes,
  registerTenantPlatformRoutes as _registerTenantPlatformRoutes,
} from "./routes/platform/index";
import {
  type RateLimiter as _PublicSignupRateLimiter,
  type SignupIntentRouteService as _SignupIntentRouteService,
  registerPublicSignupRoutes as _registerPublicSignupRoutes,
} from "./routes/public/signup-intents";
import {
  type TenantRouteService as _TenantRouteService,
  createInMemoryTenantBackend as _createInMemoryTenantBackend,
  registerTenantTenantRoutes as _registerTenantTenantRoutes,
} from "./routes/tenant/index";

/**
 * Fail-closed `SignupIntentRouteService` for the public self-serve signup routes. Every method throws
 * `503 SIGNUP_DISABLED` — but it is NEVER reached: the public routes' `requireSignupEnabled` preHandler
 * already 503s when the `m34.self_serve_signup` flag is OFF (the Phase-1 platform default), so the
 * deny-default `SelfServeSignupGate` short-circuits before the service runs. This keeps the public surface
 * MOUNTED (so the routes exist + 503 cleanly) without binding the Drizzle/M2-createUser adapter yet.
 * TODO(Phase 2D): replace with the Drizzle adapter over `SignupIntentRepository` (writes under
 * `withPlatformContext`) + the M2 createUser/first-`org_admin` helper, gated by M1's platform-global flag.
 */
const SLICE_M34_SIGNUP_SERVICE: _SignupIntentRouteService = {
  async createIntent() {
    throw new ChartWardenError("SIGNUP_DISABLED", "self-serve signup is not enabled", 503);
  },
  async verifyEmail() {
    throw new ChartWardenError("SIGNUP_DISABLED", "self-serve signup is not enabled", 503);
  },
  async acceptInvitation() {
    throw new ChartWardenError("SIGNUP_DISABLED", "self-serve signup is not enabled", 503);
  },
};

/**
 * Mount EVERY M34 REST route surface (§4.1) on a server — invoked by the composition root when a DB client
 * is present. Three surfaces:
 *   - PLATFORM-OPS (ten plugins: tenants / invitations / key-ring / onboarding-templates / support-sessions
 *     / help-requests / signup-intents / baa-register / feature-flags-admin / tenant-export-approval) behind
 *     `withPlatformContext` (M1 @chartwarden/tenancy — the separately-pooled, RLS-bypass, AUDITED cross-tenant
 *     platform read path, F03/F09);
 *   - TENANT-scoped (seven plugins, support-consent-grants / support-sessions / dsar-export-jobs /
 *     tenant-export-jobs / onboarding-tasks / baa / help-requests) behind `withOrgContext` (the tenant's own org);
 *   - PUBLIC (the session-less self-serve signup surface, gated 503 behind `m34.self_serve_signup`).
 *
 * READ/LIST routes are fully live over the injected route services (the Phase-3 screens consume them); the
 * command routes enqueue the §4.3 worker job through the injected `EnqueuePort`. Phase 2D: the composition
 * root passes the Drizzle-backed `platformService`/`tenantService` (built by `buildDrizzlePlatformService`
 * / `buildDrizzleTenantService` in wiring.ts) so the route plugins run over real RLS-scoped reads; when no
 * services are injected (tests / no-db boot) this falls back to the in-memory slice (the DTOs match the
 * prod shape). The §4.6 ABAC predicates are registered separately at boot via
 * `registerTenantPlatformAbacPredicates`.
 */
import type { StediTestRouteAdministrationPort } from "../../bootstrap/stedi-test-route-administration-port";
import type { HelpRequestService } from "./help/help-request-contract";
import { createUnboundHelpRequestService } from "./help/help-request-factory";
import { type OnboardingWizard, createOnboardingWizard } from "./onboarding/wizard-service";
import {
  createMemoryOrgProfile,
  createMemoryWizardRunner,
  createMemoryWizardState,
} from "./onboarding/wizard-store-memory";
import { registerPlatformHelpRequestRoutes } from "./routes/platform/help-requests";
import { registerOnboardingDataRoutes } from "./routes/platform/onboarding-data-routes";
import type { OnboardingDataService } from "./routes/platform/onboarding-data-service";
import { registerOnboardingDoseSpotRoutes } from "./routes/platform/onboarding-dosespot-routes";
import { registerOnboardingWizardRoutes } from "./routes/platform/onboarding-wizard-routes";
import { registerPlatformOpsRoutes } from "./routes/platform/ops-routes";
import {
  type PlatformOpsService,
  createInMemoryPlatformOpsService,
} from "./routes/platform/ops-service";
import { registerStediTestRouteAdminRoutes } from "./routes/platform/stedi-test-route-admin-routes";
import {
  type SupportLedgerHookDeps,
  registerSupportLedgerHook,
} from "./routes/platform/support-ledger-hook";
import { registerTenantAccountFlagsRoutes } from "./routes/tenant/account-flags-routes";
import {
  type TenantAccountFlagsService,
  createInMemoryTenantAccountFlagsService,
} from "./routes/tenant/account-flags-service";
import type { HelpRequestRateLimit } from "./routes/tenant/help-requests";

export function mountTenantPlatformRoutes(
  app: FastifyInstance,
  db: DbClient,
  services?: {
    platform?: { service: _TenantPlatformRouteService };
    tenant?: { service: _TenantRouteService };
    /** GAP-164 - the cross-tenant DSAR list (absent => in-memory slice). */
    platformOps?: { service: PlatformOpsService };
    /** The onboarding wizard, both surfaces (absent => an empty in-memory slice). */
    onboarding?: { wizard: OnboardingWizard };
    /** `TENANT_BASE_DOMAIN` (null/absent = single-host): the slug availability route answers with the tenant's address. */
    tenantBaseDomain?: string | null;
    /** Per-route cap on the slug availability probe (absent = only the global limiter applies; tests, no-db boot). */
    slugAvailabilityRateLimit?: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** GAP-164 - tenant account + feature-flag read/write (absent => in-memory slice). */
    tenantAccountFlags?: { service: TenantAccountFlagsService };
    /**
     * Slice 7 (7S) - appends one `ops.write` ledger row per successful non-GET operator request on `/platform/tenants/:orgSlug/*`
     * while the operator holds an open consented support session on that tenant. Absent => the hook is not registered (tests, no-db boot).
     */
    supportLedger?: SupportLedgerHookDeps;
    /**
     * Slice 7 - help requests, both surfaces. `service` absent => a fail-closed 501 binding; route tests that need behavior inject the
     * exported in-memory service explicitly. `fileRateLimit` is the per-member and per-organization cap on filing (absent => uncapped).
     */
    help?: { service?: HelpRequestService; fileRateLimit?: HelpRequestRateLimit };
    /** Operator-entered tenant onboarding data (provider entities, locations, MAC credential); absent => not mounted. */
    onboardingData?: {
      service: OnboardingDataService;
      /** Per-user cap on the clearinghouse `verify` (a vendor call per request). */
      clearinghouseVerifyRateLimit?: (request: never, reply: never) => Promise<void>;
      /** Per-user cap on the signed-BAA upload (each one stores an object). */
      baaUploadRateLimit?: (request: never, reply: never) => Promise<void>;
      /** Per-target-tenant cap on the DoseSpot `verify` (a vendor call per request). */
      dosespotVerifyRateLimit?: (request: never, reply: never) => Promise<void>;
      /** Per-target-tenant cap on the clearinghouse `PUT` (its 409 is an account-in-use oracle); fail-closed in production. */
      clearinghousePutRateLimit?: (request: never, reply: never) => Promise<void>;
      /** Per-operator (across tenants) cap on the BAA revoke, a kill switch; fail-open in production (the audit row and alerts still fire). */
      clearinghouseRevokeBaaRateLimit?: (request: never, reply: never) => Promise<void>;
    };
    /** Staging-only, platform_ops-only administration of the server-pinned Stedi Test payer route. */
    stediTestRouteAdministration?: StediTestRouteAdministrationPort;
    public?: {
      service?: _SignupIntentRouteService;
      /** AC-05 — §22.1's 5/IP/hour limiter. Absent ⇒ `createAllowAllRateLimiter()`, i.e. UNLIMITED,
       *  which is what the composition root left it as: the port existed and nothing ever filled it. */
      rateLimiter?: _PublicSignupRateLimiter;
    };
  },
): void {
  void db; // the Drizzle services already hold the platform/org-pooled handles (services.* below).

  // The support-session ledger hook goes first so it is in scope for every platform route mounted below.
  if (services?.supportLedger) registerSupportLedgerHook(app, services.supportLedger);

  // ── platform-ops surface (withPlatformContext; F03/F09 audited cross-tenant reads) ──
  // Drizzle-backed when the composition root injects it; the in-memory slice otherwise (tests / no-db).
  const { service: platformService } = services?.platform ?? _createInMemoryTenantPlatformBackend();
  _registerTenantPlatformRoutes(app, {
    service: platformService,
    tenantBaseDomain: services?.tenantBaseDomain ?? null,
    ...(services?.slugAvailabilityRateLimit
      ? { slugAvailabilityRateLimit: services.slugAvailabilityRateLimit }
      : {}),
  });
  _registerTenantInvitationRoutes(app, { service: platformService });
  _registerTenantKeyRingRoutes(app, { service: platformService });
  _registerOnboardingTemplateRoutes(app, { service: platformService });
  _registerSupportSessionRoutes(app, { service: platformService });
  const helpService = services?.help?.service ?? createUnboundHelpRequestService();
  registerPlatformHelpRequestRoutes(app, { service: helpService });
  _registerSignupIntentRoutes(app, { service: platformService });
  _registerBaaRegisterRoutes(app, { service: platformService });
  _registerFeatureFlagAdminRoutes(app, { service: platformService });
  _registerTenantExportApprovalRoutes(app, { service: platformService });

  // GAP-164 - the cross-tenant DSAR list the first build deferred.
  registerPlatformOpsRoutes(app, {
    service: (services?.platformOps ?? { service: createInMemoryPlatformOpsService().service })
      .service,
  });

  // The onboarding wizard (platform side: read, skip, attest, re-open, org profile, compliance officer, go-live decisions).
  const sliceState = createMemoryWizardState();
  const { wizard } = services?.onboarding ?? {
    wizard: createOnboardingWizard({
      // The in-memory slice has no M2 organization to open: an explicit no-op, never reached with a bound composition root.
      activateOrganization: async () => undefined,
      runner: createMemoryWizardRunner(sliceState),
      orgProfile: createMemoryOrgProfile(sliceState),
    }),
  };
  registerOnboardingWizardRoutes(app, { wizard });

  // Operator-entered tenant onboarding data: it runs on the TENANT pool under the target org's RLS, so there is no
  // in-memory slice to fall back to — the routes mount only when the composition root binds the service.
  if (services?.onboardingData) {
    registerOnboardingDataRoutes(app, {
      service: services.onboardingData.service,
      ...(services.onboardingData.clearinghouseVerifyRateLimit
        ? {
            clearinghouseVerifyRateLimit: services.onboardingData
              .clearinghouseVerifyRateLimit as never,
          }
        : {}),
      ...(services.onboardingData.baaUploadRateLimit
        ? { baaUploadRateLimit: services.onboardingData.baaUploadRateLimit as never }
        : {}),
      ...(services.onboardingData.clearinghousePutRateLimit
        ? { clearinghousePutRateLimit: services.onboardingData.clearinghousePutRateLimit as never }
        : {}),
      ...(services.onboardingData.clearinghouseRevokeBaaRateLimit
        ? {
            clearinghouseRevokeBaaRateLimit: services.onboardingData
              .clearinghouseRevokeBaaRateLimit as never,
          }
        : {}),
    });
    // Tenant onboarding slice 4 (ADR-0111): the same service, the DoseSpot lane.
    registerOnboardingDoseSpotRoutes(app, {
      service: services.onboardingData.service,
      ...(services.onboardingData.dosespotVerifyRateLimit
        ? { verifyRateLimit: services.onboardingData.dosespotVerifyRateLimit as never }
        : {}),
    });
  }
  if (services?.stediTestRouteAdministration) {
    registerStediTestRouteAdminRoutes(app, { service: services.stediTestRouteAdministration });
  }

  // ── tenant-scoped surface (withOrgContext; the tenant's own org) ──
  const { service: tenantService } = services?.tenant ?? _createInMemoryTenantBackend();
  _registerTenantTenantRoutes(app, {
    service: tenantService,
    wizard,
    help: {
      service: helpService,
      ...(services?.help?.fileRateLimit ? { fileRateLimit: services.help.fileRateLimit } : {}),
    },
  });
  // GAP-164 - tenant account + feature flags.
  registerTenantAccountFlagsRoutes(app, {
    service: (
      services?.tenantAccountFlags ?? { service: createInMemoryTenantAccountFlagsService() }
    ).service,
  });

  // ── public, session-less self-serve signup surface (503-gated by default; D14) ──
  // The route has always composed its `requireUnderRateLimit` preHandler; what was missing was a
  // limiter to inject, so the §22.1 budget resolved to `createAllowAllRateLimiter()` (AC-05).
  _registerPublicSignupRoutes(app, {
    service: services?.public?.service ?? SLICE_M34_SIGNUP_SERVICE,
    ...(services?.public?.rateLimiter ? { rateLimiter: services.public.rateLimiter } : {}),
  });
}

// GAP-098 — the boot UPSERT of M34's own platform-default `alert_rule` rows (§4.8). GAP-057: complete —
// M34's two resolvers are registered at boot (./alert-resolver-ports.ts), so every rule is seeded.
export {
  createDrizzleM34AlertResolverPorts,
  m34ResolverExtension,
} from "./alert-resolver-ports";
export {
  type M34AlertRuleSeedResult,
  wireM34AlertRuleSeed,
} from "./alert-rule-seed-persister";
// Slice 7 - help requests: the service contract piece 7B implements, its failure codes and the filing cap's type.
export type {
  HelpRequestService,
  HelpRequestView,
  PlatformHelpRequestView,
  TenantHelpRequestListView,
} from "./help/help-request-contract";
export {
  HELP_REQUEST_ID_DETAIL_FIELD,
  HelpRequestError,
  M34_HELP_REQUEST_ERROR_STATUS,
} from "./help/help-request-errors";
export {
  type DrizzleHelpRequestServiceDeps,
  buildDrizzleHelpRequestService,
  createInMemoryHelpRequestService,
  createUnboundHelpRequestService,
} from "./help/help-request-factory";
export {
  HELP_REQUEST_REQUESTED_EVENT,
  type HelpOutboxPort,
} from "./help/help-request-service";
export {
  createDrizzleHelpRequestRunner,
  createLinkedHelpRequestPort,
} from "./help/help-request-store-drizzle";
export {
  HELP_REQUEST_SWEEP_QUEUE,
  registerM34HelpRequestSweepWorker,
  runHelpRequestSweep,
  scheduleM34HelpRequestSweepJob,
} from "./help/help-request-sweep";
export { createUnboundSupportGrantOperations } from "./help/support-grant-operations-unbound";
export { voidPendingGoLiveForDataChange } from "./onboarding/go-live-void";
export {
  type OnboardingTenantReader,
  createOnboardingTenantReader,
} from "./onboarding/onboarding-tenant-reader";
export type { OrgProfilePort } from "./onboarding/org-profile";
// Onboarding wizard v2 — the service both surfaces share, its Drizzle runner (tenant + platform transactions) and the
// in-memory twin the inject tests run on.
export {
  type OnboardingWizard,
  type OnboardingWizardDeps,
  createOnboardingWizard,
} from "./onboarding/wizard-service";
export {
  type WizardActivation,
  createDrizzleWizardRunner,
} from "./onboarding/wizard-store-drizzle";
export {
  createMemoryOrgProfile,
  createMemoryWizardRunner,
  createMemoryWizardState,
  memoryMember,
  memoryTask,
} from "./onboarding/wizard-store-memory";
export {
  type OnboardingDataRouteDeps,
  registerOnboardingDataRoutes,
  targetTenantScopeOf,
} from "./routes/platform/onboarding-data-routes";
// Operator-entered tenant onboarding data (provider entities, locations, MAC credential) on the tenant's behalf.
export {
  type OnboardingDataDeps,
  type OnboardingDataService,
  type OnboardingOperator,
  type OnboardingTenantResolver,
  buildDrizzleOnboardingDataService,
  buildPlatformTenantResolver,
} from "./routes/platform/onboarding-data-service";
export { registerOnboardingWizardRoutes } from "./routes/platform/onboarding-wizard-routes";
export { registerPlatformOpsRoutes } from "./routes/platform/ops-routes";
// GAP-164 - the six routes added after the first build (ops reads/skip + tenant account/flags).
export {
  type DrizzlePlatformOpsDeps,
  type PlatformOpsService,
  createDrizzlePlatformOpsService,
  createInMemoryPlatformOpsService,
} from "./routes/platform/ops-service";
export {
  ONBOARDING_WRITABLE_STATUSES,
  lockTenantOnboardingShared,
} from "./routes/platform/tenant-onboarding-lock";
export { registerTenantAccountFlagsRoutes } from "./routes/tenant/account-flags-routes";
export {
  type TenantAccountFlagsService,
  type TenantFlagAdminPort,
  createDrizzleTenantAccountFlagsService,
  createInMemoryTenantAccountFlagsService,
} from "./routes/tenant/account-flags-service";
export type { HelpRequestRateLimit } from "./routes/tenant/help-requests";
