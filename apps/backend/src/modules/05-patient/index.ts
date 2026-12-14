// apps/backend/src/modules/05-patient — Module 5 (Patient & Demographics) backend surface,
// owned per module-manifest.ts codePath `apps/backend/src/modules/05-patient`. M5 has NO package —
// its code lives only here; the cross-module CONTRACTS (identifier strategy, outbox event names,
// PatientReader data shape) live in the leaf @chartwarden/types (M5-T01, re-exported below).
//
// Build order (Wave C plan): T01 enums + layout + identifier strategy (this) → T02/T03/T04 schema
// (packages/db) → T05 RLS/audit/migration → T06 matching pipeline → T07 CaseloadProvider seam
// (closes the M3 boot-gate) → T08 PatientReader + PatientMutator seams → T09 routes + perm keys →
// T10 outbox/jobs/privacy-flag recompute/SUD enforcement → T11 M29 proposal consumer (deny-stub) +
// deceased cascade → T12 screens/audit/eraser/DR-INT/tests.
//
// DR/INT (ADR-0009): M5 is **DR Tier 1** — the patient master record is on the critical path for
// every clinical and billing workflow; a degradation blocks admissions and chart access.
export {
  type ExternalMrn,
  type M5PatientEventName,
  M5_PATIENT_EVENT_NAMES,
  MBI_ALLOWED_LETTERS,
  PATIENT_IDENTIFIER_RULES,
  type PatientIdentifierKind,
  type PatientIdentifierRule,
  type PatientIdentity,
} from "@chartwarden/types";
// GAP-015 — the §4.3 care-team assignment contract + routes (the DB port is wired in `mountPatientRoutes`).
export type {
  AssignClinicianInput,
  AssignmentView,
  EndAssignmentInput,
  PatientAssignmentsPort,
} from "./assignments";
// M5-T11 — the deceased cascade (§7.8) + the M29 proposal-accept consumer (§4.10, forward-seam/deny-stub).
export {
  DECEASED_CASCADE_TARGETS,
  type DeceasedCascadePorts,
  InvalidDeceasedDateError,
  type RecordDeathResult,
  recordDeath,
} from "./deceased";
// GAP-004 — the real DB-backed §7.8 death-cascade port + the LIVE `m6.discharge.death` consumer
// binding the boot outbox dispatcher registers (mountPatientRoutes never covered "record death";
// M6's discharge flow is the actual source of a hospice death — see the consumer file header).
export {
  type DeathCascadeOutcome,
  InvalidDeceasedTransitionError,
  type M5OutboxEmission,
  type M5OutboxPort,
  recordDeathFromDischarge,
} from "./deceased-db";
// M5-T12 — the `clinical_record` destruction eraser (§8/§10, D7/D8). Screens DEFER (no apps/web
// codePath in the M5 manifest — the entity/admit/merge screens are tracked for the ADR-0030 UI
// follow-up). DR Tier 1 (the patient spine is on every clinical/billing critical path) — see
// M5_DR_INT_INVENTORY.md. The m5.patient.mutator_applied audit action ships in @chartwarden/audit.
export {
  type PatientEraseCounts,
  type PatientEraseStore,
  type PatientEraserDeps,
  createDrizzlePatientEraseStore,
  createInMemoryPatientEraseStore,
  createPatientEraser,
  erasePatientClinicalRecord,
  registerPatientErasers,
} from "./erasers/patient-eraser";
// M5-T10 — outbox events (§4.6), jobs (§4.5 geocode), privacy-flag recompute + SUD enforcement (§7.6).
export { M5_OUTBOX_EVENTS } from "./events-by-m5";
// GAP-054 — rollout signal: active patients whose primary address has no geocode coordinate.
export {
  type ActivePatientGeocodeCount,
  countActivePatientsWithoutGeocode,
} from "./geocode-coverage";
// GAP-118 — the daily amendment SLA scan (due-soon / overdue events for pending §164.526 requests).
export {
  ADMITTING_GRANT_MAX_AGE_DAYS,
  M5_ADMITTING_GRANT_EXPIRY_PLATFORM_JOB_ID,
  M5_ADMITTING_GRANT_EXPIRY_QUEUE,
  M5_ADMITTING_GRANT_EXPIRY_SCHEDULE,
  registerAdmittingGrantExpiryWorker,
  runAdmittingGrantExpiry,
  scheduleAdmittingGrantExpiry,
  wireAdmittingGrantExpiryTenancy,
} from "./jobs/admitting-grant-expiry";
export {
  M5_AMENDMENT_SLA_PLATFORM_JOB_ID,
  M5_AMENDMENT_SLA_QUEUE,
  M5_AMENDMENT_SLA_SCHEDULE,
  SLA_WARN_DAYS,
  registerAmendmentSlaWorker,
  runAmendmentSlaScan,
  scheduleAmendmentSla,
  wireAmendmentSlaTenancy,
} from "./jobs/amendment-sla-scan";
export {
  type GeocodeAddressPorts,
  type GeocodeResult,
  type M5QueueName,
  M5_JOB_SCHEDULES,
  M5_QUEUES,
  runGeocodeAddress,
} from "./jobs/index";
// M5 §4.5 `patient.snapshot_rebuild` — the quarterly (+ manual admin route) full privacy-snapshot rebuild.
export {
  SNAPSHOT_REBUILD_PAGE_SIZE,
  type SnapshotRebuildDeps,
  SnapshotRebuildPartialFailure,
  type SnapshotRebuildSummary,
  rebuildPrivacySnapshotsForOrg,
} from "./jobs/snapshot-rebuild";
export {
  M5_SNAPSHOT_REBUILD_PLATFORM_JOB_ID,
  M5_SNAPSHOT_REBUILD_QUEUE,
  M5_SNAPSHOT_REBUILD_SCHEDULE,
  type SnapshotRebuildRunSummary,
  type SnapshotRebuildWorkerDeps,
  registerSnapshotRebuildWorker,
  runSnapshotRebuildFanout,
  scheduleSnapshotRebuild,
} from "./jobs/snapshot-rebuild-worker";
// F-171 (#248) — the real §2.4/§4.3 direct patient-merge write path (`POST /patients/:id/merge`):
// folds a duplicate into a survivor, applies field resolutions to the survivor, and emits the real
// `m5.patient.merged` event this event's catalog entry had zero producers for.
export {
  type FieldResolution,
  type FieldResolutionKeep,
  type FieldResolutions,
  MERGEABLE_PATIENT_FIELDS,
  MERGEABLE_SOURCE_STATUSES,
  type MergeablePatientField,
  type MergedFieldDiffEntry,
  type PatientMergeSubject,
  type PlanMergeInput,
  type PlannedMerge,
  SelfMergeError,
  SourceAlreadyMergedError,
  TargetAlreadyMergedError,
  UnknownMergeFieldError,
  UnmergeableSourceStatusError,
  planMerge,
} from "./merges";
export {
  type MergePatientsInput,
  type MergePatientsResult,
  PatientNotFoundError,
  mergePatients,
} from "./merges-db";
// TASK-006 — the LIVE m5.proposal-applier binding the boot outbox dispatcher registers.
export {
  type M5ProposalApplierBinding,
  buildM29ProposalApplierConsumer,
} from "./outbox-consumers/live-binding";
// F-152 (#248) — the §3.3/ARCH-011 admission-siting denormalization, bound live for the first time.
export {
  type AdmissionSitingDeps,
  M5_ADMISSION_SITING_CONSUMER,
  buildM5AdmissionSitingConsumer,
} from "./outbox-consumers/m6-admission-activated";
// §2.4.1 — the live-discharge `active/on_hold → discharged` edges off `m6.admission.discharged`.
export {
  type AdmissionDischargedDeps,
  type AdmissionDischargedOutcome,
  M5_ADMISSION_DISCHARGED_CONSUMER,
  applyAdmissionDischarged,
  buildM5AdmissionDischargedConsumer,
} from "./outbox-consumers/m6-admission-discharged";
export {
  M5_DEATH_CASCADE_CONSUMER,
  buildM5DeathCascadeConsumer,
} from "./outbox-consumers/m6-discharge-death";
export { buildM5ReferralClosedConsumer } from "./outbox-consumers/m6-referral-closed";
// F-165 (#248) — the M17 shift-assignment caseload cache write path.
export {
  type VisitAssignmentDeps,
  buildM5VisitAssignedConsumer,
  buildM5VisitUnassignedConsumer,
} from "./outbox-consumers/m17-visit-assignment";
// F-238 — the DocLens allergy writeback: `m22.extraction.allergies_requested` → unverified `patient_allergy`
// rows → `m5.patient_allergy.draft_created_from_extraction`; plus the allergy list / verify routes.
export {
  M5_EXTRACTION_ALLERGY_CONSUMER,
  applyAllergyWriteback,
  buildM5ExtractionAllergyConsumer,
} from "./outbox-consumers/m22-extraction-allergies";
// F-235 (#248) — M5's half of the DocLens chart-writeback handshake: `m22.extraction.commit_requested` →
// low-risk contact demographics on the batch's resolved patient → `m5.patient.draft_created_from_extraction`.
export {
  type ExtractionWritebackPlan,
  M5_EXTRACTION_WRITEBACK_CONSUMER,
  applyExtractionWriteback,
  buildM5ExtractionWritebackConsumer,
  normalizePhoneE164,
  parseCommitRequested,
  planExtractionWriteback,
} from "./outbox-consumers/m22-extraction-writeback";
export {
  M5_INTAKE_SUD_PRIVACY_CONSUMER,
  type SudFlagDecision,
  type SudFlagOrigin,
  type SudSnapshotFacts,
  buildM5IntakeSudPrivacyConsumer,
  decideSudFlag,
} from "./outbox-consumers/m22-intake-sud-privacy";
export {
  M29_PROPOSAL_CONSUMER,
  M29_PROPOSAL_CONSUMER_DEFERRED,
  type ProposalAcceptedPayload,
  type ProposalDecision,
  type ProposedPatientCandidate,
  decideProposalApply,
} from "./outbox-consumers/m29-proposal-accepted";
// F-167 (#248) — the §7.6/D10 privacy-flag-snapshot recompute off M39's signed/revoked/supersedes/
// renewed consent lifecycle.
export {
  M5_CONSENT_PRIVACY_CONSUMER,
  buildM5ConsentPrivacyConsumer,
} from "./outbox-consumers/m39-consent-privacy";
export { createDbPatientRouteService } from "./patient-route-service-db";
// GAP-006 — the M5 side of the portal §164.526 amendment submit (bound onto M31's route port at the root).
export {
  type PortalAmendmentIntake,
  type PortalAmendmentRecord,
  type PortalAmendmentSubmission,
  createDbPortalAmendmentIntake,
} from "./portal-amendment-intake";
export {
  type ConsentSignal,
  type M39ConsentChangedPayload,
  type PrivacyFlag,
  type PrivacySnapshotPorts,
  SudConsentRequiredError,
  applyConsentChanged,
  assertSudReadAllowed,
  isSudReadAllowed,
  mergeConsentSignal,
  recomputePrivacyFlags,
} from "./privacy/index";
// The Privacy Officer surface (M5 §4.2 / §5.1 "Privacy flags"): the per-patient view, the §4.2 resync and
// the restricted-patients work queue, over ports M39 (Part 2 consent state), M22 (DocLens SUD batches) and
// M4 (the snapshot's audit trail) implement — bound at the composition root.
export {
  type IntakeSudBatchFact,
  type IntakeSudBatchReader,
  NO_PART2_CONSENT,
  PRIVACY_FLAG_ORIGINS,
  type Part2ConsentState,
  type Part2ConsentStateReader,
  type PrivacyDrift,
  type PrivacyFlagOrigin,
  type PrivacyOfficerPorts,
  type PrivacySnapshotHistoryEvent,
  type PrivacySnapshotHistoryReader,
  batchContributes,
  decideResync,
  detectDrift,
  flagSinceFromHistory,
  snapshotNeedsWrite,
} from "./privacy/officer";
export {
  type PatientPrivacyView,
  type PrivacyOfficerService,
  type PrivacyResyncResult,
  type PrivacySnapshotRederivation,
  createDbPrivacyOfficerService,
  rederivePrivacySnapshot,
} from "./privacy/officer-db";
export {
  type PatientAllergyRouteDeps,
  registerPatientAllergyRoutes,
} from "./routes/allergy-routes";
export {
  type PatientAssignmentRouteDeps,
  registerPatientAssignmentRoutes,
} from "./routes/assignment-routes";
export {
  type PatientCodeStatusRouteDeps,
  registerPatientCodeStatusRoutes,
} from "./routes/code-status-routes";
// M5-T09 — the §4.2 route inventory behind requirePermission on the §4.7 keys + the route service.
export { type PatientRouteDeps, registerPatientRoutes } from "./routes/patient-routes";
export {
  type PatientPrivacyRouteDeps,
  registerPatientPrivacyRoutes,
} from "./routes/privacy-routes";
export {
  type AddAddressInput,
  type AddressView,
  type AdmitInput,
  type AdmitResult,
  type AmendmentView,
  type InMemoryPatientSeed,
  type PatientRouteService,
  type PatientView,
  createInMemoryPatientRouteService,
} from "./routes/service";
export {
  type PatientWristbandRouteDeps,
  registerPatientWristbandRoutes,
} from "./routes/wristband-routes";
// M12 job-queue infra (#248) — the org-explicit, worker-callable demographic read M12's
// `dosespot_sync_queue` drain needs, injected as a port rather than read via a direct cross-module
// schema import (see the file for why `patient_address`/`patient_phone` are not in
// `check-table-ownership.ts`'s exempt set the way bare `patient` is).
export {
  type DosespotSyncDemographics,
  dosespotSyncDemographicsForOrg,
} from "./seams/dosespot-sync-snapshot-for-org";
// GAP-115 follow-up — the minimum decedent facts (legal name + date of death) a redeemed funeral-home session reads.
export { type FuneralCase, funeralCaseForOrg } from "./seams/funeral-case-for-org";
// F-181 (#248) — the minimum-necessary PID facts + fail-closed SUD flag M11's outbound lab-ORM producer reads,
// on the caller's transaction, injected as a port (M11 has no `dependsOn` edge to 5).
export { type Hl7OrmDemographics, hl7OrmDemographicsInTx } from "./seams/hl7-orm-demographics";
// M5-T07/T08 — the three boot-gate seams: CaseloadProvider (§4.1, + caseload_membership predicate),
// PatientReader (§4.8, merge-redirect), PatientMutator (§4.9, D12 strip). registerPatientSeams closes
// all three for validateSeams().
export {
  CASELOAD_MEMBERSHIP_PREDICATE,
  type CareTeamSeamDeps,
  type CareTeamStore,
  type CaseloadSeamDeps,
  type CaseloadStore,
  FORBIDDEN_PATCH_FIELDS,
  MAX_MERGE_HOPS,
  type PatientMutatorStore,
  type PatientReaderStore,
  type PatientSeamDeps,
  type SeedAssignment,
  type SeedCareTeamAssignment,
  caseloadMembershipPredicate,
  createCareTeamProvider,
  createCaseloadProvider,
  createCaseloadStoreWithShiftCache,
  createDrizzleCareTeamStore,
  createDrizzleCaseloadStore,
  createDrizzlePatientMutatorStore,
  createDrizzlePatientReaderStore,
  createInMemoryCareTeamStore,
  createInMemoryCaseloadStore,
  createInMemoryPatientMutatorStore,
  createInMemoryPatientReaderStore,
  createPatientMutator,
  createPatientReader,
  getCareTeamProvider,
  getCaseloadProvider,
  getPatientCoverageReader,
  getPatientHopeAdmissionPrefillReader,
  getPatientMutator,
  getPatientPrivacyFlagReader,
  getPatientReader,
  membershipUserIdForOrg,
  readShiftAssignedPatientIds,
  readShiftIsAssigned,
  registerPatientSeams,
} from "./seams/index";
// GAP-115 — the deceased-status fact M2's funeral-home link needs, injected into M2 as a port.
export { patientIsDeceasedForOrg } from "./seams/patient-deceased-for-org";
// M14 IDG screens — the org-explicit BATCHED minimum-necessary display read ("First L." + MRN last-4), injected
// into M14's route layer as a port at the composition root (M14 imports no M5 code/schema).
export {
  PATIENT_DISPLAY_MAX_IDS,
  type PatientDisplayLabel,
  patientDisplayLabelsForOrg,
  toPatientDisplayLabel,
} from "./seams/patient-display-for-org";
// GAP-084 — the org-explicit keyset patient-id enumeration M28's bulk-export worker needs (injected as a port).
export { PATIENT_IDS_PAGE_MAX, patientIdsPageForOrg } from "./seams/patient-ids-page-for-org";
// ADR-0058 name exclusion — the org-explicit keyset enumeration of patient / caregiver / contact name TEXT (no ids), injected into
// M36's global search as a port at the composition root (M36 imports no M5 code/schema).
export {
  PATIENT_NAME_PAGE_MAX,
  type PatientNameFragmentsPage,
  patientNameFragmentsPageForOrg,
} from "./seams/patient-name-fragments-page-for-org";

import type { DbClient } from "@chartwarden/db";
import type { FastifyInstance } from "fastify";
import { getSeam as _getSeam } from "../../bootstrap/index";
import { createDbAssignmentsPort as _dbAssignmentsPort } from "./assignments-db";
import { createDbCareTeamStaffPort as _dbCareTeamStaffPort } from "./care-team-staff-db";
import { createDbCodeStatusPort as _dbCodeStatusPort } from "./code-status-db";
import type { M5OutboxPort } from "./deceased-db";
import type { PatientIdentifierCipher } from "./identifiers/identifier-cipher";
import { rebuildPrivacySnapshotsForOrg as _rebuildPrivacySnapshotsForOrg } from "./jobs/snapshot-rebuild";
import { mergePatients as _mergePatients } from "./merges-db";
import { createDbPatientLifecyclePort as _dbLifecyclePort } from "./patient-lifecycle-db";
import type { PatientPayerClaimReferencePort } from "./patient-route-service-db";
import { createDbPatientRouteService as _dbPatientService } from "./patient-route-service-db";
import type { PrivacyOfficerPorts } from "./privacy/officer";
import { createDbPrivacyOfficerService as _dbPrivacyOfficerService } from "./privacy/officer-db";
import { registerPatientAllergyRoutes as _registerPatientAllergyRoutes } from "./routes/allergy-routes";
import { registerPatientAssignmentRoutes as _registerPatientAssignmentRoutes } from "./routes/assignment-routes";
import { registerCareTeamStaffRoutes as _registerCareTeamStaffRoutes } from "./routes/care-team-staff-routes";
import { registerPatientCodeStatusRoutes as _registerPatientCodeStatusRoutes } from "./routes/code-status-routes";
import { registerPatientLifecycleRoutes as _registerPatientLifecycleRoutes } from "./routes/lifecycle-routes";
import { registerPatientRoutes as _registerPatientRoutes } from "./routes/patient-routes";
import { registerPatientPrivacyRoutes as _registerPatientPrivacyRoutes } from "./routes/privacy-routes";
import type { AdmissionCensusSummaryPort } from "./routes/service";
import { registerPatientWristbandRoutes as _registerPatientWristbandRoutes } from "./routes/wristband-routes";

/**
 * Mount the M5 patient REST routes (census list, chart-resolve, admit, addresses, amendments, the
 * §4.3 direct merge) on a server (composition root, when a DB client is present). The READS
 * (list / getPatient) and the writes this file mounts all run on the real Drizzle PatientRouteService
 * / `mergePatients` over `patient` under RLS. Backs the Patient List/Census + the Patient Chart banner
 * with real data. `outbox` is the module-scoped `m5` outbox port (F-171, #248) `mergePatients` emits
 * `m5.patient.merged` through — required, not optional, so a caller cannot silently mount a merge
 * route with no way to ever publish the event a survivor needs. `privacy` binds the Privacy Officer
 * routes' cross-module reads (M39 consent state, M22 DocLens batches, M4 snapshot trail) — required for
 * the same reason: a resync that cannot see M39 would re-derive nothing.
 */
export function mountPatientRoutes(
  app: FastifyInstance,
  db: DbClient,
  outbox: M5OutboxPort,
  privacy: PrivacyOfficerPorts,
  census: {
    readonly admissionSummary?: AdmissionCensusSummaryPort;
    /** GAP-010: the per-tenant DEK envelope for ssn / state_id. Absent -> SSN capture answers 503. */
    readonly identifierCipher?: PatientIdentifierCipher;
    /** #874: logical references from M23/M24/M41, resolved without a cross-module schema import. */
    readonly payerClaimReferences?: PatientPayerClaimReferencePort;
  } = {},
): void {
  _registerPatientRoutes(app, {
    service: _dbPatientService(db, outbox, census),
    mergePatients: (input) => _mergePatients(db, outbox, input),
  });
  // GAP-015 — the §4.3 care-team assignment routes: the first production writer of `patient_assignment`.
  _registerPatientAssignmentRoutes(app, { assignments: _dbAssignmentsPort(db, outbox) });
  // Demo finding 2 — the narrow staff lookup the assign dialog reads (patient.assign, allowlisted fields).
  _registerCareTeamStaffRoutes(app, { staff: _dbCareTeamStaffPort(db) });
  // GAP-018/019/012 — status, death, identifiers, caregivers, the match queue, unmerge, amendment inbox.
  _registerPatientLifecycleRoutes(app, {
    lifecycle: _dbLifecyclePort(db, outbox, undefined, census.identifierCipher),
  });
  // F-238 — the allergy list (unverified DocLens rows included, labelled) + verify / entered-in-error.
  _registerPatientAllergyRoutes(app, { db });
  // ADR-0104 — the clinician-set code status history; a source document is checked through the M22 reader seam.
  _registerPatientCodeStatusRoutes(app, {
    codeStatus: _dbCodeStatusPort(db, async (organizationId, patientId, documentId) => {
      const doc = await _getSeam("DocumentReader").documentMetadata({
        documentId,
        organizationId,
      });
      return (
        doc !== null &&
        doc.patientId === patientId &&
        doc.aggregateType === "code_status_directive" &&
        (doc.status === "active" || doc.status === "superseded")
      );
    }),
  });
  // GAP-020 -- print / read / void the patient wristband (the on-file side of the BCMA wrong_patient arm).
  _registerPatientWristbandRoutes(app, { db });
  // M5 §4.2 / §5.1 — the Privacy Officer view, the resync, and the restricted-patients queue; §4.5 — the
  // manual trigger of the quarterly snapshot rebuild (same derivation as the resync, run as the officer).
  _registerPatientPrivacyRoutes(app, {
    service: _dbPrivacyOfficerService(db, outbox, privacy),
    rebuildSnapshots: (organizationId, actorUserId) =>
      _rebuildPrivacySnapshotsForOrg(db, organizationId, {
        outbox,
        ports: privacy,
        actorUserId,
      }),
  });
}

export {
  GEOCODER_VENDORS,
  type GeocoderPort,
  GeocoderUnconfiguredError,
  createDeniedGeocoder,
  resolveGeocoder,
} from "./geocoder";
// GAP-010 — the per-tenant DEK envelope over patient_identifier ssn / state_id (built at the composition root).
export {
  IdentifierCipherIntegrityError,
  IdentifierCipherUnboundError,
  type IdentifierKeyProvider,
  type PatientIdentifierCipher,
  UNBOUND_IDENTIFIER_CIPHER,
  createPatientIdentifierCipher,
  lazyIdentifierKeys,
} from "./identifiers/identifier-cipher";
// GAP-118 — the geocode consumer + the vendor port (fail-closed until a vendor is bound; see geocoder.ts).
export { buildM5GeocodeAddressConsumer } from "./outbox-consumers/m5-geocode-address";
