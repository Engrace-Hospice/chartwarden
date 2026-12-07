// apps/backend/src/modules/22-documents/lifecycle/index.ts — M22-T03 (§2.2 document lifecycle).
//
// The pure M22 document-lifecycle domain: versioning (D2), retention classes + disposition + legal-hold
// override (D9 / D23), the legal-hold place/release + destruction-tombstone machine (D12), the access-log
// append, and the patient-merge redirect-on-fetch (§2.4). Every machine is an injectable pure function
// over facts — no DB, no MinIO client (D1 storage is the injected DocumentStorageProvider port). The
// service + worker layers (later M22 tasks) execute the returned §2.4 side-effect descriptors.

export {
  type AccessLogPlan,
  type DocumentAccessLogEntry,
  planAccessLog,
} from "./access-log";
export {
  DOCUMENT_GRAPH,
  type DocumentEvent,
  type DocumentLifecycleTransition,
  type DocumentState,
  assertNotTombstoned,
  planDestructionForDocument,
  transitionDocument,
} from "./document";
export {
  type DocumentSideEffect,
  type DocumentTransitionResult,
  result,
} from "./effects";
export {
  DocumentStateError,
  type M22LifecycleErrorCode,
  M22_LIFECYCLE_ERROR_STATUS,
  require_,
} from "./errors";
export {
  MAX_MERGE_HOPS,
  type MergeFacts,
  type PatientRedirectResult,
  applyPatientMergeCascade,
  resolvePatientRedirect,
} from "./merge-redirect";
export {
  type DispositionVerdict,
  RETENTION_FLOOR_DAYS,
  applyRetentionChange,
  assertPart2NotMutated,
  deriveDispositionDate,
  isDestructionEligible,
  promoteOnWriteback,
  resolveInsertRetentionClass,
} from "./retention";
export {
  SIGNED_URL_TTL_SECONDS,
  deriveObjectFilename,
  deriveObjectKey,
  deriveTenantBucket,
  planSignedUrl,
} from "./storage";
export {
  type AddVersionPlan,
  assertActiveVersionBelongs,
  assertMonotonicVersion,
  assertSha256Immutable,
  planAddVersion,
} from "./version";
