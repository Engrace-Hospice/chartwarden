// apps/backend/src/modules/06-admission — Module 6 (Admission, Election & Certification).
// M6-T04 lands the pure domain core (state machines + validation + side-effect rules, §2.3–2.5);
// schema/RLS shipped in T02/T03; seams (T05), routes (T06), intake+wizard workflows (T07) build on
// this. T07 (§7.1/§7.2): referral idempotency + triage/accept state guards, the
// `admission.draft_from_referral` bundle, and the R-AC-01 activation gate (intake/). T08 (§7.3–7.5):
// recert CTI sign + F2F window math + window override — the pure org-TZ window math (certification/).
import type { DbClient } from "@chartwarden/db";
import type { FastifyInstance } from "fastify";
import { getSeam } from "../../bootstrap/index";
import { registerAdmissionAbacPredicates as _registerM6Abac } from "./abac-predicates";
import {
  type AdmissionWriteOutboxPort,
  type DpoaConsentCheckPort,
  type F2fClinicianRolePort,
  type F2fSignedNotePort,
  type IpuBedAssignmentReaderPort,
  type ProviderEntityLocationPort,
  type ProviderEntityOrgCheckPort,
  createDbAdmissionAbacResolver,
  createDbAdmissionRouteService,
} from "./admission-route-service-db";
import { createDbDischargeDetailsService } from "./discharge-details-service-db";
import { createDbDischargeWorklistService } from "./discharge-worklist-service-db";
import type { ElectionAddendumService } from "./election-addendum/service";
import { mapMalformedIdTo404 } from "./malformed-id-guard";
import type { NomncService } from "./nomnc/service";
import { createDbPhysicianAuthority } from "./physician-authority-db";
import { createDbReadmissionService } from "./readmission-service-db";
import { registerAdmissionRoutes as _registerM6Routes } from "./routes/admission-routes";
import { registerElectionAddendumRoutes as _registerM6AddendumRoutes } from "./routes/election-addendum-routes";
import { registerNomncRoutes as _registerM6NomncRoutes } from "./routes/nomnc-routes";
import type { PriorElectionClosurePort } from "./routes/readmission-service";
import type { AdmissionRouteService } from "./routes/service";

export * from "./admission-document-validator";
export * from "./admission-evidence-service";
export * from "./admission-uploaded-evidence";
export * from "./certification/f2f-performer";
// FY2027 — the 42 CFR 418.24(c)/(d) election statement addendum (service, clocks, M7 consumer, routes).
export * from "./election-addendum/index";
// Milestone 10a — NOMNC delivery + BFCC-QIO expedited review record-keeping (typed facts, typed deadlines).
export * from "./nomnc/index";
export {
  M6_COVERAGE_ADDENDUM_CONSUMER,
  M6_COVERAGE_ADDENDUM_EVENTS,
  buildM6CoverageAddendumConsumer,
  decideCoverageAddendum,
} from "./outbox-consumers/coverage-determination-addendum";
export {
  M6_CARE_PLAN_ADDENDUM_CONSUMER,
  M6_CARE_PLAN_ADDENDUM_EVENTS,
  buildM6CarePlanAddendumConsumer,
  decideCarePlanAddendum,
} from "./outbox-consumers/m7-care-plan-addendum";
export * from "./physician-authority";
export { registerElectionAddendumRoutes } from "./routes/election-addendum-routes";
export { registerNomncRoutes } from "./routes/nomnc-routes";
export * from "./seams/medicaid-election-history";
export * from "./state-machines";

/**
 * M6L-T01 — mount the M6 admission routes over the PRODUCTION Drizzle route service + ABAC resolver
 * (RLS-scoped under `withOrgContext`). Called from the composition root's db branch. Reads are live
 * (referral inbox, admission census + detail, election periods, compliance windows) and writes (the full
 * M6L-T02+ Drizzle write lifecycle; no route returns 501). Replaces the in-memory clinical-core scaffold
 * mount for M6.
 */
export function mountAdmissionRoutes(
  app: FastifyInstance,
  db: DbClient,
  outbox?: AdmissionWriteOutboxPort,
  ipuBedAssignmentReader?: IpuBedAssignmentReaderPort,
  providerEntityOrgCheck?: ProviderEntityOrgCheckPort,
  providerEntityLocations?: ProviderEntityLocationPort,
  f2fClinicianRoles?: F2fClinicianRolePort,
  f2fSignedNotes?: F2fSignedNotePort,
  /** FY2027 — the election statement addendum service (42 CFR 418.24(c)/(d)); its routes mount when bound. */
  electionAddendum?: ElectionAddendumService,
  /** The prior election's NOTR / final-claim status (an M23 fact) for the readmission plan; absent → `unknown`. */
  priorElectionClosure?: PriorElectionClosurePort,
  /** Milestone 10a — the NOMNC / expedited-review service; its routes mount when bound. */
  nomnc?: NomncService,
): AdmissionRouteService {
  // 42 CFR 418.25(a) / 418.26(b) — ONE physician-authority binding for the route-40 predicate and the service.
  const physicianAuthority = createDbPhysicianAuthority(db);
  _registerM6Abac({
    resolver: mapMalformedIdTo404(createDbAdmissionAbacResolver(db)),
    physicianAuthority,
  });
  if (electionAddendum)
    _registerM6AddendumRoutes(app, { service: mapMalformedIdTo404(electionAddendum) });
  if (nomnc) _registerM6NomncRoutes(app, { service: mapMalformedIdTo404(nomnc) });
  // The one service instance the routes use; returned so the composition root can bind the portal sign seam (ADR-0107) to it.
  const service = mapMalformedIdTo404(
    createDbAdmissionRouteService(
      db,
      outbox,
      ipuBedAssignmentReader,
      providerEntityOrgCheck,
      providerEntityLocations,
      dpoaConsentCheck(),
      f2fClinicianRoles,
      f2fSignedNotes,
      physicianAuthority,
    ),
  );
  _registerM6Routes(app, {
    service,
    // After-the-fact claim details (place of death / receiving care setting) — same outbox, so the
    // `m6.discharge.details_recorded` emit lands in the caller's transaction like every other M6 write.
    dischargeDetails: mapMalformedIdTo404(createDbDischargeDetailsService(db, outbox)),
    dischargeWorklist: createDbDischargeWorklistService(db),
    readmission: mapMalformedIdTo404(createDbReadmissionService(db, priorElectionClosure)),
  });
  return service;
}

/** The narrow slice of M39's `ConsentEvaluator` the R-EL-01 representative-authority guard needs. */
interface ConsentEvaluatorPort {
  evaluate(args: {
    organizationId: string;
    patientId: string;
    consentType: "dpoa_healthcare";
    sessionContext: { sessionClass: string };
    callerModule: string;
  }): Promise<{ allowed: boolean }>;
}

/**
 * R-EL-01's DPOA fact, resolved through M39's registered `ConsentEvaluator` seam rather than a second
 * reading of `consent_record` — the evaluator already applies the status / effective-at / expiry /
 * post-death rules, and re-deriving "is there an active DPOA" in M6 would be a fork of them.
 *
 * `getSeam` opaquely + a locally-declared narrow port is the M22 `consent-gate.ts` / M12
 * `seams/index.ts` convention (no `@chartwarden/consent` import edge from M6). Resolved as a THUNK per call
 * so it binds after `wireModuleSeams()`, and the M1 registry fails closed on an unregistered seam.
 */
export function dpoaConsentCheck(): DpoaConsentCheckPort {
  return {
    async hasActiveDpoaHealthcareConsent(organizationId, patientId) {
      const evaluator = getSeam("ConsentEvaluator") as ConsentEvaluatorPort;
      const verdict = await evaluator.evaluate({
        organizationId,
        patientId,
        consentType: "dpoa_healthcare",
        // The election statement is signed on a STAFF-driven route (the clinician records the
        // representative's wet-ink or witnessed signature); the question is whether the consent EXISTS,
        // not whether a portal session may read it.
        sessionContext: { sessionClass: "staff" },
        callerModule: "m6",
      });
      return verdict.allowed;
    },
  };
}

export {
  type AdmissionAbacDeps,
  M6_ABAC_PREDICATES,
  M6_ROLE_PREDICATE_NAMES,
  buildAdmissionAbacPredicates,
  registerAdmissionAbacPredicates,
} from "./abac-predicates";
export { createDbAdmissionAbacResolver } from "./admission-route-service-db";
// M6-T08 — recert CTI sign (§7.3), F2F window math (§7.4), F2F window override (§7.5). The pure
// org-timezone window math (D4 written-cert deadline + CMS 418.22 F2F window) is the single source of
// truth the slice and the screens key off; the §2.3.3/§2.3.4 machines own the per-event guards.
export {
  ADEQUACY_FLAG_CODES,
  ADEQUACY_REASON_CODES,
  type AdequacyDecisionSummary,
  type AdequacyFlagCode,
  type AdequacyInput,
  type AdequacyReasonCode,
  type AdequacyResult,
  DEFAULT_ORG_TIME_ZONE,
  F2F_PRIOR_WINDOW,
  type F2fWindow,
  type F2fWindowStatus,
  type RecertSignFacts,
  type RecertSignOutcome,
  WRITTEN_CERT_DEADLINE_DAYS,
  addCalendarDays,
  computeF2fWindow,
  computeWrittenCertDeadline,
  decideF2fWindowStatus,
  decideRecertSign,
  endOfOrgDayInstant,
  evaluatePeriodAdequacy,
  f2fRequiredForSequence,
  isF2fScheduledWithinWindow,
  isWrittenCertOverdue,
  pickCertification,
  pickFaceToFace,
  summarizeAdequacy,
} from "./certification";
// M6-T11 — the `AdmissionEventApplier` decision core (§4.8): the M29 `hl7_inbound_proposal.accepted`
// consumer for `ownerModule='m6'`. PURE + tested now; the M29 producer is Wave H so the outbox binding
// is forward-declared/deferred (M6_PROPOSAL_ACCEPTED_CONSUMER{,_DEFERRED}). The applier drives exactly
// one admission-lifecycle transition (external-death discharge under the full D14 preconditions); every
// other external signal becomes an informational `compliance_window` (D15) for human triage.
export {
  type ApplierAction,
  type ApplierFacts,
  type ApplierProcessedOutcome,
  type ExternalSignalWindowDescriptor,
  type ExternalSignalWindowType,
  type ProposalAcceptedPayload,
  type ProposalResourceKind,
  type ProposedEventContext,
  decideAdmissionEvent,
} from "./consumers/admission-event-applier";
// M6-T09 — discharge / revocation / transfer / LOC (§6.3 reason-specific permission mapping + §7.6
// workflows). PURE domain logic the route slice composes over: the §6.3 reason→permission derivation +
// per-reason narrative gates, the M6-owned bereavement-eligibility rule (W-DC-01), the for-cause cosign
// cascade (W-DC-02 / D11), and the transfer-in inherited-period sequencing (W-DC-03 / D9).
export {
  type BereavementEligibility,
  type BereavementFacts,
  DISCHARGE_FALLBACK_PERMISSION,
  DISCHARGE_POLICY,
  DISCHARGE_REASONS,
  type DischargeNarrativeIssue,
  type DischargePolicy,
  type DischargeReason,
  type ForCauseFiling,
  type ForCauseOutcome,
  type ForCauseResolution,
  type TransferInInput,
  type TransferInPeriodPlan,
  type TransferInPlan,
  checkDischargeNarrative,
  checkPlaceOfDeath,
  decideBereavementEligibility,
  deriveDischargePermissionKey,
  dischargeRequiresCosign,
  fileForCauseDischarge,
  isDischargeReason,
  planTransferIn,
  resolveForCauseDischarge,
  resolvePlaceOfDeath,
} from "./discharge";
export {
  DISCHARGE_DETAILS_RECORDED_EVENT,
  createDbDischargeDetailsService,
} from "./discharge-details-service-db";
export { createDbDischargeWorklistService } from "./discharge-worklist-service-db";
// M6-T12 — the `admission_record` destruction eraser (§3.6 module-init; M4 destruction-cert, D7/D8).
// M6 owns its admission-satellite subtree (election/CTI/F2F/LOC/revocation/discharge/transfer/NOR/
// compliance windows + referrals); the eraser deletes them for the subject patient and tombstones the
// `admission` row for FK integrity. Registered over the Phase-0 deny-stub by wireModuleErasers().
// DR/INT: M6 is **DR Tier 1** — admissions/election/certification gate every downstream clinical and
// billing workflow; a degradation blocks new admissions and CMS-compliance windows (see
// M6_DR_INT_INVENTORY.md). Screens ship in apps/web/src/modules/06-admission (Track B, ADR-0030).
export {
  type AdmissionEraseCounts,
  type AdmissionEraseStore,
  type AdmissionEraserDeps,
  createAdmissionEraser,
  createDrizzleAdmissionEraseStore,
  createInMemoryAdmissionEraseStore,
  eraseAdmissionRecord,
  registerAdmissionErasers,
} from "./erasers/admission-eraser";
// M6-T10 — the full §4.4 outbox event contract (the `m6.*` taxonomy other modules subscribe to) +
// the §4.3 BullMQ job catalog with the two pure, idempotent compliance-window scans (recompute +
// window-alert). check-fitness-gaps.ts scans events-by-m6.ts for naming / ownership / consumers.
export { M6_OUTBOX_EVENTS } from "./events-by-m6";
// M6-T07 — referral & intake (§7.1) + admission wizard (§7.2). The R-AC-01 activation gate is the
// pure rule both the route-10 read aggregate and route-14 activate share (single source of truth).
export {
  type ActivationFacts,
  type ActivationGap,
  type ActivationGate,
  computeActivationGate,
} from "./intake";
export * from "./intake/benefit-period";
export type {
  ActiveOrgListPort as M6ActiveOrgListPort,
  AdmissionOutboxPublishPort,
  M6WorkerDeps,
} from "./jobs/cron-workers";
export {
  buildM6WorkerDeps,
  registerM6CronWorkers,
  runCtiSignatureNotifyCron,
  runF2fDueNotifyCron,
  scheduleM6Jobs,
} from "./jobs/cron-workers";
export {
  CLOSING_SOON_LEAD_MS,
  type ComplianceWindowSnapshot,
  type M6QueueName,
  M6_JOB_SCHEDULES,
  M6_PLATFORM_JOB_ID,
  M6_QUEUES,
  type PlannedWindowEvent,
  type WindowScanPlan,
  type WindowTransition,
  jobIdempotencyKey,
  planRecomputeWindows,
  planWindowAlert,
  promoteWindowStatus,
} from "./jobs/index";
// task-11 — the INTERIM dispatcher binding (skip m5-owned / dead-letter m6-owned until the applier).
export {
  type M6AdmissionEventApplierBinding,
  buildM6ProposalAcceptedConsumer,
} from "./outbox-consumers/live-binding";
// A later addendum on the accepted face-to-face note invalidates the acceptance.
export {
  M6_F2F_NOTE_ADDENDUM_CONSUMER,
  buildM6F2fNoteAddendumConsumer,
} from "./outbox-consumers/m8-f2f-note-addendum";
// F-159 (#248) — the §2.3.5 LCP transition M11 D9's signed level-of-care-change order drives.
export {
  M6_LEVEL_OF_CARE_CHANGE_SIGNED_CONSUMER,
  buildM6LevelOfCareChangeSignedConsumer,
} from "./outbox-consumers/m11-level-of-care-change-signed";
// F-223 (#248) — a signed recertification order opens the next PENDING election period (M11 D10).
export {
  M6_RECERTIFICATION_SIGNED_CONSUMER,
  applyRecertificationSigned,
  buildM6RecertificationSignedConsumer,
} from "./outbox-consumers/m11-recertification-signed";
// F-100 — the §4.11 render handshake's downstream half: six `document_id` columns that had no writer.
export {
  M6_BACKREF_AGGREGATE_TYPES,
  M6_DOCUMENT_BACKREF_CONSUMER,
  buildM6DocumentBackrefConsumer,
} from "./outbox-consumers/m22-document-rendered";
export {
  M6_PROPOSAL_ACCEPTED_CONSUMER,
  M6_PROPOSAL_ACCEPTED_CONSUMER_DEFERRED,
  decideProposalAccepted,
} from "./outbox-consumers/m29-proposal-accepted";
// ADR-0107 - the portal sign seam the composition root binds to the M31 signing routes.
export { createPortalAdmissionSigners } from "./portal-document-signers";
export { createPortalSigningTargetCheck } from "./portal-signing-targets";
export { createDbReadmissionService } from "./readmission-service-db";
// M6-T06 — the §4.1 route inventory (46 routes) behind requirePermission on the §4.5 keys M6
// contributes to M3 (M6_CONTRIBUTED_PERMISSIONS) + the §4.6 ABAC predicates M6 registers into M3.
// Routes compose over the injected AdmissionRouteService (in-memory slice here; Drizzle in prod under
// withOrgContext so RLS backstops). The §6.3 reason-derived discharge permission is enforced server-
// side. M5 (Patient/Caseload), M38 (ICD-10/value sets), M40 (physician/facility/referral-source) and
// M39 (election authority / DPOA / Part 2) bindings ride on the seams already registered (M6-T05) and
// cross-module ids validated app-side — no cross-module schema import.
export { type AdmissionRouteDeps, registerAdmissionRoutes } from "./routes/admission-routes";
export type { DischargeDetailsService } from "./routes/discharge-details-service";
export type { DischargeWorklistService } from "./routes/discharge-worklist-service";
export type { PriorElectionClosurePort, ReadmissionService } from "./routes/readmission-service";
export {
  type AcceptReferralInput,
  ActivationPreconditionError,
  type AdmissionAbacResolver,
  type AdmissionBackendSeed,
  type AdmissionDetail,
  type AdmissionRouteService,
  type AdmissionSeedRecord,
  type DischargeResult,
  ExternalReferralAlreadyIngestedError,
  F2fScheduleOutOfWindowError,
  InvalidReferralStateError,
  type MutationResult,
  ReferralNotTriagedError,
  ResourceNotFoundError,
  VersionMismatchError,
  createInMemoryAdmissionBackend,
} from "./routes/service";
export type { AdmissionCensusSummary } from "./seams/admission-census-summary-for-org";
// GAP-119 — the org-explicit census summary M5's KPI strip pulls (counts only; injected into M5 as a port).
export {
  RECERT_DUE_WITHIN_DAYS,
  admissionCensusSummaryForOrg,
} from "./seams/admission-census-summary-for-org";
export {
  type AdmissionLocPeriod,
  type AdmissionLocPeriodsReader,
  createAdmissionLocPeriodsReader,
} from "./seams/admission-loc-periods-reader";
// M6-T05 — the six §4.7 reader seams (ElectionPeriod/Certification/FaceToFace/LevelOfCare/
// AdmissionStatus/AdmissionCensus), registered over their boot deny-stubs by registerAdmissionSeams.
export {
  type ActiveAdmissionDraftContext,
  type ActiveAdmissionSitingContext,
  AdmissionNotFoundError,
  type AdmissionReaderSeed,
  type AdmissionReaderStore,
  type AdmissionSchedulingContext,
  AdmissionSeamDataGapError,
  type AdmissionSeamDeps,
  type ClaimAssemblyRangeContext,
  type ClaimRangeAdmission,
  type ClaimRangeCertification,
  type ClaimRangeElectionPeriod,
  type ClaimRangeFaceToFace,
  type ClaimRangeLevelOfCarePeriod,
  type ElectionPeriodContext,
  type ElectionPeriodRecord,
  IDG_HOSPITAL_EVENTS_MAX_PATIENTS,
  IDG_RECERT_WINDOWS_MAX_PATIENTS,
  type IdgActiveAdmission,
  type IdgHospitalEvent,
  type IdgPacketInclusionCandidate,
  type IdgRecertF2fStatus,
  type IdgRecertWindow,
  type M6MedicareNoticeSource,
  PORTAL_DISCHARGE_GRACE_MAX_PATIENTS,
  type PortalDischargedPastGrace,
  type TransferInNoticeContext,
  activeAdmissionDraftContextForPatient,
  activeAdmissionSitingForPatientForOrg,
  admissionIsActiveForOrg,
  admissionSchedulingContextForOrg,
  buildM6MedicareNoticeSource,
  claimAssemblyRangeContextForOrg,
  claimStayEndFactsForOrg,
  createAdmissionCensusReader,
  createAdmissionOnsetReader,
  createAdmissionStatusReader,
  createCertificationReader,
  createDeathDischargeReader,
  createDischargeReader,
  createDrizzleAdmissionReaderStore,
  createElectionPeriodReader,
  createFaceToFaceReader,
  createInMemoryAdmissionReaderStore,
  createLevelOfCarePeriodReader,
  createLevelOfCareReader,
  electionPeriodContextForOrg,
  getAdmissionCensusReader,
  getAdmissionOnsetReader,
  getAdmissionStatusReader,
  getCertificationReader,
  getDeathDischargeReader,
  getDischargeReader,
  getElectionPeriodReader,
  getFaceToFaceReader,
  getLevelOfCarePeriodReader,
  getLevelOfCareReader,
  idgActiveAdmissionsForOrg,
  idgCurrentLevelOfCareForOrg,
  idgHospitalEventsForOrg,
  idgPacketInclusionForOrg,
  idgRecertWindowsForOrg,
  isPastGraceAndNotReadmitted,
  portalDischargedPastGraceForOrg,
  projectHospitalEvent,
  projectIdgRecertWindow,
  registerAdmissionSeams,
  toActiveElectionPeriod,
  toCensusEntry,
  toElectionPeriodSummary,
  transferInNoticeContextForOrg,
} from "./seams/index";
export {
  type PriorEpisode,
  type RhcPriorStayFact,
  type TransferInSource,
  latestLiveEndedEpisode,
  priorEpisodesForOrg,
  rhcPriorStayFacts,
} from "./seams/prior-episodes";
export { wireM6Tenancy } from "./wiring";
