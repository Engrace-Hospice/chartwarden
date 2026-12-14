// @chartwarden/terminology — Clinical Terminology Service (Module 38).
//
// Public surface of the package. M38-T01 ships the seam contract + the type-level
// code-system identity and per-system concept shapes (§2.3, §3.1, §3.2, §4.5).
// M38-T04 adds the pure as-of resolution engine (§2.1, §7.1–7.2) below. Later tasks
// add the registry wiring + real provider (T05), routes (T06), value-set
// expansion/deprecation (T07), seed (T08), FHIR projection + flag-gated semantic
// search (T09), and jobs/cache/eraser (T10).

// Cache key grammar + TTLs + invalidation + the cache port (M38-T10, §4.6).
export {
  TERMINOLOGY_CACHE_TTL_SECONDS,
  type TerminologyCache,
  createInMemoryTerminologyCache,
  hashQueryOpts,
  lookupKey,
  lookupSystemPrefix,
  searchKey,
  searchSystemPrefix,
  tenantExtensionKey,
  valueSetMembershipKey,
  valueSetPrefix,
  versionLoadInvalidationPrefixes,
} from "./cache/index";
// D8 tenant-offboarding eraseFn (M38-T10, §11 D8) — deletes the org's value-set extensions only;
// platform reference tables are never touched.
export { type TerminologyEraseStore, eraseTenantTerminology } from "./destruction/index";
// Value-set expansion engine (M38-T07, §7.5) — materialized expansion + B-tree membership + freshness.
export {
  type ExpansionRow,
  type SystemVersionLoad,
  type ValueSetMemberRow,
  computeExpansion,
  expansionIncludesAsOf,
  isExpansionStale,
  isMemberAtAsOf,
  memberRowAtAsOf,
  staleIncludedSystems,
  toExpansionMember,
} from "./expansion";
// Tenant value-set extension rules (M38-T07, §7.6) — add-only/never-weaken classification + union.
export {
  type TenantExtensionContext,
  type TenantExtensionOutcome,
  type TenantExtensionRefusal,
  classifyTenantExtension,
  unionTenantExtensions,
} from "./extensions";
export type {
  CodeSystemId,
  ConceptProperties,
  ConceptPropertiesBySystem,
  ConceptStatus,
  DeprecationMappingKind,
  ExpansionMember,
  FhirCodeSystemProjection,
  FhirValueSetProjection,
  GenericConceptProperties,
  HcpcsProperties,
  Icd10cmProperties,
  LoincProperties,
  ResolvedConcept,
  RxnormProperties,
  SnomedProperties,
  TerminologyUpdateAction,
  ValueSetMembershipSource,
  ValueSetScope,
  VersionLoadStatus,
} from "./interfaces/kinds";
export { CODE_SYSTEM_IDS } from "./interfaces/kinds";
export type {
  CodeSystemVersionWindow,
  DeprecationMappingResponse,
  ExpandOptions,
  MembershipOptions,
  MembershipResult,
  SearchOptions,
  TerminologyProvider,
  ValidateResult,
} from "./interfaces/provider";
// Background jobs (M38-T10, §4.3) — queue catalog + schedules + pure processors + in-memory ports.
export {
  type RefreshExpansionsPorts,
  type RefreshExpansionsResult,
  type ScanDeprecation,
  TERMINOLOGY_JOB_SCHEDULES,
  TERMINOLOGY_QUEUES,
  type TenantDeprecationScanPorts,
  type TenantDeprecationScanResult,
  type TerminologyQueueName,
  createInMemoryRefreshExpansionsPorts,
  createInMemoryTenantDeprecationScanPorts,
  runRefreshExpansions,
  runTenantDeprecationScan,
} from "./jobs/index";
// The real TerminologyProvider seam + its injectable data port (M38-T05, §4.5).
export {
  type CodeSystemMeta,
  type InMemoryTerminologySeed,
  type TenantExtensionInput,
  type TerminologyStore,
  createInMemoryTerminologyStore,
  createTerminologyProvider,
} from "./provider";
// Annual deprecation remediation rollup (M38-T07, §7.3).
export {
  type RemediationLine,
  type RemediationOptions,
  type RemediationReport,
  type TenantCodeRecord,
  buildRemediationReport,
} from "./remediation";
// The as-of resolution engine (M38-T04, §2.1, §7.1–7.2).
export {
  type ConceptCandidate,
  includesAsOf,
  isUsableStatus,
  normalizeAsOf,
  resolveAsOf,
  resolveBatchAsOf,
  toIsoDate,
  toValidateResult,
} from "./resolution";
// Platform seed corpus (M38-T08, §3.9) — code-system catalog + value-set definitions + curated
// members. CPT stays absent until D4 (§7.8): the catalog is keyed by CodeSystemId.
export {
  type CodeSystemLicenseSource,
  PLATFORM_CODE_SYSTEMS,
  PLATFORM_VALUE_SETS,
  PLATFORM_VALUE_SET_MEMBERS,
  type PlatformCodeSystemSeed,
  type PlatformValueSetMemberSeed,
  type PlatformValueSetSeed,
  SUD_TEST_LOINC_ENTRIES,
  SUD_TEST_LOINC_VALUE_SET_ID,
  type SudTestLoincEntry,
  platformValueSetUrl,
  toInMemorySeed,
} from "./seed";
