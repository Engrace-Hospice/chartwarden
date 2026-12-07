// @chartwarden/saas-tenant-platform — seam barrel (M34 §4.6).
//
// The seam INTERFACES M34 publishes (lifecycle / key / onboarding / support-session / export-shard)
// plus the one forward seam it CONSUMES from M35 (subscription entitlements, deny-stub today, D15).
// Implementations and the boot-time `setXProvider` / `registerTenantExportShard` registrations land
// in later M34 phases (seam-bootstrap, §4.6); this barrel is the single import site for the contracts.

export type {
  DsarExportShardResult,
  FhirResourceSink,
  NdjsonSink,
  TenantExportShard,
  TenantExportShardResult,
} from "./tenant-export-shard";
export type {
  TenantDek,
  TenantKeyProvider,
  TenantKeyRingState,
} from "./tenant-key-provider";
export type {
  RetentionExpiry,
  TenantAccountStatus,
  TenantLifecycleProvider,
  TenantLifecycleStatus,
} from "./tenant-lifecycle-provider";
export type {
  OnboardingStep,
  OnboardingTaskStatus,
  TenantOnboardingProvider,
} from "./tenant-onboarding-provider";
export type {
  TenantOrgCreationIntent,
  TenantOrgCreationProvider,
  TenantOrgCreationResult,
} from "./tenant-org-creation-provider";
export { denyStubTenantOrgCreationProvider } from "./tenant-org-creation-provider";
export type {
  TenantEntitlementResult,
  TenantEntitlements,
  TenantSubscriptionEntitlementReader,
} from "./tenant-subscription-entitlement-reader";
export { denyStubTenantSubscriptionEntitlementReader } from "./tenant-subscription-entitlement-reader";
export type {
  SupportConsentGrant,
  TenantSupportSessionProvider,
} from "./tenant-support-session-provider";
