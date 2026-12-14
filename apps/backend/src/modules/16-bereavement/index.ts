// apps/backend/src/modules/16-bereavement — Module 16 (Bereavement).
//
// M16-T03 landed the §2.2–§2.6 lifecycle core (`lifecycle/`) and the seam-consuming layer (`consumers/`,
// `seams/`) that resolves the M6 death fact those machines decide over — the handshake that CLOSES M6's
// `m6.bereavement.eligible` outbox. M16-T04 adds `risk/`: the §4.3.4 evidence extractor over M15's
// `MswRiskFactorReader` + M9's `ScaleSeriesProvider`, the §4.3.3 deterministic D3/D17 scorer that turns it
// into the immutable `bereavement_risk_score` draft, and the `ai.full`-gated M32 Layer-2 narrative adapter.
//
// M16-T05 completes `seams/`: the seven §4.6 / D13 PUBLISHED surfaces (`registerBereavementSeams`) over one
// injected `BereavementSeamStore`, registered into the M1 registry from the composition root ahead of
// `validateSeams()` — six reads plus M32's Layer-2 write-back, which APPENDS to the immutable score ledger.
//
// M16-T06 lands the §4.1 route surface (`routes/`) over the Drizzle READ + WRITE services, the §4.7
// permission keys (`permission-keys.ts`), the §4.8 ABAC predicates (`abac-predicates.ts` + the Drizzle
// subject resolver), the §7.13 42 CFR Part 2 + D10 volunteer disclosure gates (`routes/disclosure.ts`),
// the §4.4 outbox catalog (`events-by-m16.ts` — whose `outreach_artifact_requested` IS the D14 M22
// letter/card render handshake), the §2.6 side-effect executor (`routes/effects-runner.ts`), and the §8.5
// `bereavement_record` eraser.
//
// Still to land: the §5 screens (M16-T07) and the §4.9 BullMQ workers.

// §4.8 — the four ABAC predicates M16 owns + registers into M3's named-predicate registry.
export {
  BEREAVEMENT_CAPABLE_DISCIPLINES,
  BEREAVEMENT_OVERSIGHT_ROLES,
  BEREAVEMENT_VOLUNTEER_DISCIPLINE,
  type BereavedContactAbacFacts,
  type BereavementAbacDeps,
  type BereavementAbacResolver,
  type BereavementPlanAbacFacts,
  DISCIPLINE_FOR_ROLE_KEY,
  type M16RegisteredAbacPredicate,
  M16_ABAC_PREDICATES,
  PRE_DEATH_ASSESSOR_DISCIPLINES,
  type PreDeathAssessorProbe,
  type VolunteerGatesProbe,
  buildBereavementAbacPredicates,
  decideBereavementWindow,
  denyStubBereavementAbacResolver,
  disciplineForRoleKeys,
  hasBereavementOversight,
  registerBereavementAbacPredicates,
} from "./abac-predicates";
export {
  type BereavementAbacResolverDeps,
  type RoleGrantReader,
  buildDrizzleBereavementAbacResolver,
} from "./abac-resolver-drizzle";
// ADR-0109 D7 — the real `AlertPort` over the M36 `AlertEmitter` seam (routed kinds only).
export {
  type M16AlertEmitterLike,
  M16_ALERT_ROUTES,
  createM16AlertPort,
} from "./alert-port";
// GAP-129 — the per-tenant DEK envelope for the four `*_cipher` columns, the contact-channel reader and the roster seed.
export {
  BEREAVEMENT_SEAL_SCHEME_ENV,
  type BereavementCipher,
  type BereavementCipherColumn,
  type BereavementCipherOptions,
  type BereavementKeyProvider,
  bereavementSealSchemeFromEnv,
  createBereavementCipher,
} from "./bereavement-crypto";
export * from "./consumers/index";
export { type BereavedContactChannels, openBereavedContactChannels } from "./contact-channels";
// §8.5 — the M4 destruction-registry `bereavement_record` eraser.
export {
  type BereavementEraseCounts,
  type BereavementEraseOptions,
  type BereavementEraseStore,
  type BereavementEraserDeps,
  createBereavementEraser,
  createDrizzleBereavementEraseStore,
  createInMemoryBereavementEraseStore,
  eraseBereavementRecord,
  registerBereavementErasers,
} from "./erasers/bereavement-eraser";
// §4.4 — the M16 outbox-event catalog (the dispatcher validates each `m16.*` publish against it).
export { M16_OUTBOX_EVENTS } from "./events-by-m16";
export {
  type ActiveOrgListPort as M16ActiveOrgListPort,
  type M16WorkerDeps,
  anniversaryLookaheadRange,
  buildM16WorkerDeps,
  closeCutoffDate,
  registerM16CronWorkers,
  runAnniversaryLookaheadCron,
  runClose13MonthsCron,
  runMissDeadlineCron,
  scheduleM16Jobs,
} from "./jobs/cron-workers";
// GAP-048 — the §4.9 time-driven crons (13-month auto-close, miss-deadline, anniversary lookahead): the live
// BullMQ Worker/Queue construction + the platform-tenancy registration their active-org fan-out needs.
export {
  M16_ANNIVERSARY_LOOKAHEAD_DAYS,
  M16_DLQ,
  M16_JOB_NAMES,
  M16_JOB_SCHEDULES,
  M16_QUEUES,
  M16_QUEUE_PARAMS,
  MAILING_FILE_PURGE_EXECUTE_SUPPORTED,
} from "./jobs/index";
// CW-BR-10 — the retention purge of the rendered mailing batch files: the worker and the pure rule it applies.
export {
  type ActiveLegalHolds as M16ActiveLegalHolds,
  type MailingFilePurgeDeps,
  type MailingFilePurgeOutcome,
  MailingFilePurgeRefusedError,
  purgeMailingFilesForOrg,
  resolvePurgeMode,
  runMailingFilePurgeCron,
} from "./jobs/mailing-file-purge";
export type { MailingFileCertificatePort } from "./jobs/mailing-file-purge-requests";
export {
  type MailingBatchRenderer,
  type MailingWorkerDeps,
  addressLinesOf,
  buildM16MailingEnqueuePort,
  draftDueMailingRuns,
  logMailedRuns,
  registerM16MailingGenerateWorker,
  requeueStaleGeneratingRuns,
  runMailingGenerateJob,
  runMailingSweepCron,
} from "./jobs/mailing-workers";
export * from "./lifecycle/index";
// ADR-0109 D10 — the mailing program: the pure rules (who is written to, when a mailing is due, what wording is complete), the sweep and the render worker.
export {
  type MailingEligibilityDecision,
  type MailingEligibilityFacts,
  decideMailingEligibility,
  preferredMailingChannel,
} from "./mailings/eligibility";
export type { MailingGenerateEnqueuePort, MailingGenerateJob } from "./mailings/enqueue-port";
export {
  DEFAULT_MAILING_FILE_RETENTION,
  MAILING_FILE_RETENTION_FLOOR_DAYS,
  type MailingFilePurgeBasis,
  type MailingFileRetention,
  planMailingFilePurge,
} from "./mailings/file-purge-plan";
export { type MailingOccurrence, nextOccurrences } from "./mailings/occurrence";
export {
  M16_PATIENT_OPT_OUT_CHANGED_CONSUMER,
  type PatientOptOutChangedDeps,
  buildM16PatientOptOutChangedConsumer,
} from "./outbox-consumers/m5-patient-opt-out-changed";
export {
  type DischargeDeathSecondaryDeps,
  M16_DISCHARGE_DEATH_SECONDARY_CONSUMER,
  buildM16DischargeDeathSecondaryConsumer,
} from "./outbox-consumers/m6-admission-discharged-death";
export {
  type BereavementIntakeDeps,
  M16_BEREAVEMENT_ELIGIBLE_CONSUMER,
  buildM16BereavementIntakeConsumer,
} from "./outbox-consumers/m6-bereavement-eligible";
// F-227 (#248) — the D18 external-source gate release (`m6.discharge.cosigned`).
export {
  type DischargeCosignedDeps,
  M16_DISCHARGE_COSIGNED_CONSUMER,
  buildM16DischargeCosignedConsumer,
} from "./outbox-consumers/m6-discharge-cosigned";
// GAP-130 — the §4.5 in-person visit completion (`m8.encounter.signed`, D15/§7.5) and the D14 outreach
// artifact back-ref (`m22.document.rendered`, §7.6).
export {
  type EncounterSignedDeps,
  M16_ENCOUNTER_SIGNED_CONSUMER,
  type OutreachCandidate,
  SCHEDULED_EARLY_WINDOW_MS,
  buildM16EncounterSignedConsumer,
  selectOutreachForSignedEncounter,
} from "./outbox-consumers/m8-encounter-signed";
export {
  M16_IDG_DECISION_CONSUMER,
  buildM16IdgDecisionConsumer,
} from "./outbox-consumers/m14-idg-decision-recorded";
export {
  type DocumentRenderedDeps,
  M16_DOCUMENT_RENDERED_CONSUMER,
  type RenderedBackrefFacts,
  buildM16DocumentRenderedConsumer,
  decideRenderedBackref,
} from "./outbox-consumers/m22-document-rendered";
export {
  type ConsentRevocationDeps,
  M16_CONSENT_REVOKED_CONSUMER,
  buildM16ConsentRevokedConsumer,
} from "./outbox-consumers/m39-consent-revoked";
// F-159 (#248) — the §4.5 post-death-grant handler (`m39.consent.signed`) and the §2.6/D9 patient-level
// opt-out cascade (`m5.patient.bereavement_opt_out_changed`).
export {
  type ConsentSignedDeps,
  M16_CONSENT_SIGNED_CONSUMER,
  buildM16ConsentSignedConsumer,
} from "./outbox-consumers/m39-consent-signed";
// §4.7 — the permission keys M16 contributes to M3's catalog.
export {
  type M16ContributedPermissionKey,
  type M16PermissionKey,
  M16_CONTRIBUTED_PERMISSIONS,
  M16_PERMISSION_KEY_LIST,
  M16_PORTAL_SELF_PERMISSION_KEYS,
} from "./permission-keys";
export * from "./risk/index";
export { planCaregiverSeeds } from "./roster-seed";
// §4.1 — the route mount + the Drizzle-backed READ + WRITE service builders.
export {
  type M16DraftDeps,
  type M16DraftService,
  type M16GroupDeps,
  type M16GroupService,
  type M16LetterDeps,
  type M16LetterService,
  type M16LibraryDeps,
  type M16LibraryService,
  type M16MailingDeps,
  type M16MailingService,
  type M16MemorialDeps,
  type M16MemorialService,
  type M16ReadDeps,
  type M16ReadService,
  type M16RouteServices,
  type M16WriteDeps,
  type M16WriteService,
  type OutboxEmission as M16OutboxEmission,
  type WriteOutboxPort as M16WriteOutboxPort,
  buildDrizzleM16DraftService,
  buildDrizzleM16GroupService,
  buildDrizzleM16LetterService,
  buildDrizzleM16LibraryService,
  buildDrizzleM16MailingService,
  buildDrizzleM16MemorialService,
  buildDrizzleM16ReadService,
  buildDrizzleM16WriteService,
  withdrawLapsedGroupEnrollments,
} from "./routes/index";
export { mountM16Routes } from "./routes/mount";
export * from "./seams/index";
// ADR-0109 D10 (PR 3) — the bereaved family's memorial invitations / RSVP for M31 (`BereavementPortalContentProvider`).
export {
  type BereavementPortalContentDeps,
  createBereavementPortalContentProvider,
} from "./seams/portal-content";
export { M16_PLATFORM_JOB_ID, wireM16Tenancy } from "./wiring";
