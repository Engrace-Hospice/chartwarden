// @chartwarden/billing · repositories barrel (M23 §3.3).
//
// Drizzle data ports over the 17 M23-owned tables. Each repo is a thin reader/writer that takes the
// Drizzle client (`BillingDb` — the pooled client or a `withOrgContext` transaction handle) in its
// constructor and issues plain Drizzle queries; the read/write SERVICES (P3 apps/backend) wrap each call
// in `withOrgContext` so Postgres RLS scopes every statement to `app.org_id` — keeping tenant-scoping in
// one home. No Fastify, no outbox, no `withOrgContext` here: pure data access. No PHI / MBI (D13); money
// is integer cents (D8).
//
// The KERNEL conventions all repos build on live in `./db`:
//   * enum codecs (claimState/noticeState/levelOfCare/eligibilityOutcome) — the SINGLE home of the
//     domain↔DB enum case/value translation; repos call them at their read/write boundary.
//   * the `(created_at DESC, id DESC)` keyset cursor codec + `keysetBefore` + `buildCursorPage`.
//   * the §2.5 `VersionedUpdateResult` If-Match shape + `versionOk` / `versionConflict` constructors.
//
//   ClaimRepository         — claim (EXEMPLAR org-scoped: read/get/list-with-cursor + reducer-driven
//                             version-checked `transitionToState`; enum case mapping at the boundary)
//   ClaimLineRepository     — claim_line (INTERNAL-WRITE-ONLY: batch insert + read; no external mutator)
//   ValidationRunRepository — validation_run (EXEMPLAR APPEND-ONLY: idempotent insert + read; no
//                             update/delete surface)
//
// The full §3.3 fan-out (all 17 owned tables) is exported below; each repo mirrors one of the three
// exemplars above (org-scoped + versioned `claim`/`noe_record`/`notr_record`; internal-write `claim_line`;
// append-only `validation_run` family + submission/ack/calculation/eligibility ports; the reference-data
// ports `validation_rule_config` / `sequestration_policy` / `wage_index_factor` / `mac_submitter_credential`).

export {
  type ClaimListFilter,
  type ClaimMatchCandidateRow,
  type ClaimRecord,
  ClaimRepository,
  type ClaimTransitionPatch,
  type NewClaimInput,
} from "./claim";
export { ClaimAcknowledgmentRepository } from "./claim-acknowledgment";
export {
  type ClaimLineRecord,
  ClaimLineRepository,
  type NewClaimLineInput,
} from "./claim-line";
export {
  type ClaimStateHistoryRecord,
  ClaimStateHistoryRepository,
  type NewClaimStateHistoryInput,
} from "./claim-state-history";
export {
  ClaimSubmissionRepository,
  ExternalPatientControlNumberCollisionError,
} from "./claim-submission";
export {
  type BilledDaysAggregate,
  type BilledDaysByLevel,
  type ClaimLineRollup,
  CostReportAggregateRepository,
} from "./cost-report-aggregates";
export {
  type BillingDb,
  type CursorKeyset,
  type CursorPage,
  DEFAULT_PAGE_SIZE,
  type EnumCodec,
  MAX_PAGE_SIZE,
  type VersionedUpdateResult,
  buildCursorPage,
  claimStateCodec,
  decodeCursor,
  eligibilityOutcomeCodec,
  encodeCursor,
  keysetBefore,
  levelOfCareCodec,
  makeBiCodec,
  makeCaseCodec,
  makeEnumCodec,
  noticeStateCodec,
  pageSizeOf,
  versionConflict,
  versionOk,
} from "./db";
export {
  type DdeListScope,
  type DdeWorkEventRecord,
  DdeWorkEventRepository,
  type DdeWorkItemListFilter,
  type DdeWorkItemPatch,
  type DdeWorkItemRecord,
  DdeWorkItemRepository,
  type NewDdeWorkEventInput,
  type NewDdeWorkItemInput,
} from "./dde-work-item";
export {
  type EligibilityCheckRecord,
  EligibilityCheckRepository,
  type NewEligibilityCheckInput,
} from "./eligibility-check";
export { HospiceRateTableRepository } from "./hospice-rate-table";
export { HospiceVisitChargeScheduleRepository } from "./hospice-visit-charge-schedule";
export {
  type MacCredentialSecretMaterial,
  type MacCredentialUpdatePatch,
  MacSubmitterCredentialRepository,
  type MacSubmitterCredentialSafeRecord,
} from "./mac-submitter-credential";
export {
  type ExternallyFiledNoeRecord,
  type NewNoeInput,
  type NoeListFilter,
  type NoeRecord,
  NoeRepository,
  type NoeTransitionPatch,
} from "./noe-record";
export {
  type ExternallyFiledNotrRecord,
  type NewNotrInput,
  type NotrListFilter,
  type NotrRecord,
  NotrRepository,
  type NotrTransitionPatch,
  type NotrTriggerKind,
} from "./notr-record";
export { PerDiemRateCalculationRepository } from "./per-diem-rate-calculation";
export { SequestrationPolicyRepository } from "./sequestration-policy";
export { SiaCalculationRepository, type SiaSnapshotInput } from "./sia-calculation";
export { TenantWageIndexRepository } from "./tenant-wage-index";
export {
  type NewTransferNoticeInput,
  type TransferNoticeAction,
  type TransferNoticeListFilter,
  type TransferNoticePatch,
  type TransferNoticeRecord,
  TransferNoticeRepository,
} from "./transfer-notice-record";
export { ValidationOverrideRepository } from "./validation-override";
export { ValidationResultRepository } from "./validation-result";
export {
  type ValidationRuleConfigListFilter,
  ValidationRuleConfigRepository,
  type ValidationRuleConfigUpdatePatch,
} from "./validation-rule-config";
export { ValidationRunRepository } from "./validation-run";
export { WageIndexFactorRepository } from "./wage-index-factor";
