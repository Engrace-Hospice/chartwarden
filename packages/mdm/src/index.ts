// @chartwarden/mdm — Master Data Management (Module 40).
//
// Public surface of the package. M40-T01 ships the §3.2 enum mirror and the §2.3
// canonical-vs-overlay dividing line — the shared kind/enum types every later task builds on
// (the MDM analog of M36's `channel_kind` discriminator). The Drizzle schema (M40-T02) and
// RLS/audit triggers (M40-T03) follow; the resolution & merge-redirect engine (M40-T04), the
// MdmEntityProvider / BaaStatusProvider seams (M40-T05/T06), routes + permission keys
// (M40-T07), the NPPES nightly job (M40-T08), and screens/eraser (M40-T10) land in their tasks.

// The `BaaStatusProvider` seam — the focused §7.7 disclosure gate (M40-T06, §4.6). Registered
// SEPARATELY from MdmEntityProvider; M22/M28/M29 import this for the as-of BAA gate.
export {
  type BaaRecordRow,
  type BaaStore,
  type InMemoryBaaSeed,
  NO_MATCH_RESULT,
  type SeedBaaFacility,
  type SeedBaaRecord,
  type SeedBaaRequired,
  createBaaStatusProvider,
  createInMemoryBaaStore,
  decideBaaStatus,
  defaultBaaRequired,
} from "./baa";
// Cache key grammar + TTLs + invalidation (M40-T10, §4.8) — pure key builders.
export {
  MDM_CACHE_TTL_SECONDS,
  asOfMinuteBucket,
  baaStatusKey,
  canonicalChangedChannel,
  canonicalKeyPrefix,
  overlayChangedChannel,
  resolvedEntityKey,
} from "./cache";
// D7 tenant-offboarding destruction (M40-T10, §7.8) — the pure eraseFn + its store port.
export {
  type MdmEraseCounts,
  type MdmEraseStore,
  createInMemoryMdmEraseStore,
  eraseTenantMdm,
} from "./destruction";
export type {
  BaaEntityKind,
  BaaStatusKind,
  BaaStatusProvider,
  BaaStatusResult,
} from "./interfaces/baa-status-provider";
export type {
  CanonicalBaseFields,
  CanonicalFacilityFields,
  CanonicalFields,
  CanonicalFieldsByKind,
  CanonicalPayerFields,
  CanonicalPhysicianFields,
  IdentifyingFields,
  MdmBaaGateResult,
  MdmEntityProvider,
  MdmResolved,
  MedicaidPayerProgramClassification,
  OverlayFields,
  OverlayFieldsByKind,
  OverlayPhysicianFields,
  SearchSpec,
} from "./interfaces/entity-provider";
export type {
  CanonicalIdentifier,
  FacilityKind,
  FieldClass,
  FieldPlacement,
  FieldPlacementRule,
  MdmBaaStatus,
  MdmEntityKind,
  MdmEntityKindDescriptor,
  MdmEntityStatus,
  MdmMergeProposer,
  MdmMergeStatus,
  MdmNppesSyncMode,
  MdmProvisionalStatus,
  PayerKind,
} from "./interfaces/kinds";
export {
  FIELD_PLACEMENT_RULES,
  MDM_ENTITY_KINDS,
  MDM_ENTITY_KIND_DESCRIPTORS,
  PHASE_1_CANONICAL_KINDS,
} from "./interfaces/kinds";
// Background jobs (M40-T08, §4.3, §7.5) — the §4.3 queue catalog + the NPPES nightly-delta
// processor and the pure §7.5 drift engine.
export {
  BAA_SCAN_LOOKAHEAD_DAYS,
  type BaaExpiryAlertPlan,
  type BaaExpirySeverity,
  type BaaExpiryWindow,
  type BaaScanRecord,
  type LicenseExpiryAlertPlan,
  type LicenseScanRecord,
  M29_FALLBACK_THRESHOLD_HOURS,
  MDM_JOB_SCHEDULES,
  MDM_QUEUES,
  type MdmQueueName,
  type NppesDriftEvent,
  type NppesDriftKind,
  type NppesFreshRecord,
  type NppesKnownPhysician,
  type NppesNightlyPorts,
  type NppesNightlyResult,
  type NppesSyncLogEntry,
  PROVISIONAL_AGING_MAX_IDS,
  PROVISIONAL_AGING_THRESHOLD_DAYS,
  type ProvisionalAgingPlan,
  type ProvisionalRow,
  detectNppesDrift,
  planBaaExpiryAlerts,
  planLicenseExpiryAlerts,
  planProvisionalAging,
  repointQueueName,
  runNppesNightlyDelta,
  runNppesWeeklyFull,
} from "./jobs";
// M29 NPPES-sync consumer logic (M40-T09, §4.7, §7.11–7.12) — pure decisions + port-bound handlers
// M40 runs on M29's events. Forward-seam: deny-stub registration in the backend until M29 (Wave H).
export {
  type M29ProviderDeactivatedPayload,
  type M29ProviderSyncedPayload,
  type NppesCanonicalPhysician,
  type NppesConsumerPorts,
  type NppesProvenance,
  type NppesProviderSnapshot,
  type ProviderDeactivatedOutcome,
  type ProviderSyncedDecision,
  decideProviderDeactivated,
  decideProviderSynced,
  handleProviderDeactivated,
  handleProviderSynced,
} from "./nppes-consumers";
export type {
  PhysicianLicenseAssessment,
  PhysicianLicenseAssessmentContext,
  PhysicianLicenseAssessmentRequest,
  PhysicianLicenseEvidence,
  PhysicianLicenseEvidenceSource,
  PhysicianLicenseProvenance,
  PhysicianLicenseVerificationStatus,
} from "./physician-license/evidence";
// The `MdmEntityProvider` seam — the contract every consumer imports (M40-T05, §4.5). The rich
// interface + the real provider (pure orchestration over the T04 engine) + the `MdmStore` port.
export {
  type InMemoryMdmSeed,
  type MdmStore,
  type SeedBaa,
  type SeedCanonical,
  type SeedOverlay,
  type SeedRelationship,
  createInMemoryMdmStore,
  createMdmEntityProvider,
} from "./provider";
export type {
  CanonicalRedirectRow,
  CanonicalRowLoader,
  MergeRedirect,
  ResolvedEntity,
  ResolvedStatus,
} from "./resolve";
// The resolution & merge-redirect engine (M40-T04, §2.1, §7.1–7.2). Pure core the T05
// `MdmEntityProvider` composes over Drizzle: the transparent redirect chase + overlay join.
export {
  MAX_REDIRECT_DEPTH,
  MergeRedirectError,
  followMerge,
  joinOverlay,
  resolveRedirect,
} from "./resolve";
// The route service + shared in-memory backend — the write/admin surface backing M40's routes
// (M40-T07, §4.1, §7.6). Reads go through MdmEntityProvider; this covers overlay/baa/merge/etc.
export {
  type BaaRegisterEntry,
  type InMemoryMdmBackendSeed,
  type MdmRouteService,
  type MergeRequestRow,
  type NppesSyncRun,
  type PhysicianLicenseVerificationInput,
  createInMemoryMdmBackend,
} from "./routes";
// Platform-owned reference-data seed (M40-T08, §3.8) — Medicare + per-state Medicaid placeholders.
export {
  MDM_PAYER_SEED,
  MEDICARE_SEED,
  type PayerSeedRow,
  type SeededPayerCanonical,
  US_STATES,
  toPayerCanonicalSeed,
} from "./seed";
