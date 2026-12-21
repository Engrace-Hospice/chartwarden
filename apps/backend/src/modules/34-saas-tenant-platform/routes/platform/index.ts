// apps/backend/src/modules/34-saas-tenant-platform/routes/platform/index.ts — M34 platform-ops route barrel.
//
// The four platform-ops tenant-lifecycle route plugins (§4.1) + their shared route service / TypeBox /
// cursor helpers. The module index re-exports `mountTenantPlatformRoutes` (the composition-root mount,
// the M36 `mountMessagingRoutes` precedent); the route plugins are individually exported so the route
// tests can mount one group over a fresh in-memory backend.

export { type BaaRegisterRouteDeps, registerBaaRegisterRoutes } from "./baa-register";
export {
  type FeatureFlagAdminRouteDeps,
  registerFeatureFlagAdminRoutes,
} from "./feature-flags-admin";
export {
  type PlatformHelpRequestRouteDeps,
  registerPlatformHelpRequestRoutes,
} from "./help-requests";
export { type TenantKeyRingRouteDeps, registerTenantKeyRingRoutes } from "./key-ring";
export {
  type OnboardingTemplateRouteDeps,
  registerOnboardingTemplateRoutes,
} from "./onboarding-templates";
export {
  type BaaRecordView,
  type BaaRegisterListItem,
  type CreateBaaRecordArgs,
  type EnqueuePort,
  type FeatureFlagView,
  type KeyRingMetadataView,
  type M34QueueName,
  type OnboardingTemplateView,
  type PlatformSupportConsentGrantView,
  type ProvisionTenantArgs,
  type SignupIntentView,
  type StatusTransitionArgs,
  type SupportSessionEventView,
  type SupportSessionView,
  type TenantInvitationView,
  type TenantOverview,
  type TenantPlatformBackendInspect,
  type TenantPlatformRouteSeed,
  type TenantPlatformRouteService,
  type TenantSummaryView,
  type UpdateBaaRecordArgs,
  type UpsertFeatureFlagArgs,
  createInMemoryTenantPlatformBackend,
} from "./service";
export { type SignupIntentRouteDeps, registerSignupIntentRoutes } from "./signup-intents";
export { type SupportSessionRouteDeps, registerSupportSessionRoutes } from "./support-sessions";
export {
  type TenantExportApprovalRouteDeps,
  registerTenantExportApprovalRoutes,
} from "./tenant-export-approval";
export {
  type TenantInvitationRouteDeps,
  registerTenantInvitationRoutes,
} from "./tenant-invitations";
export { type TenantPlatformRouteDeps, registerTenantPlatformRoutes } from "./tenants";
