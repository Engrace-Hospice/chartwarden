// apps/backend/src/modules/24-billing-medicaid — Module 24 (Billing — Medicaid) backend surface.
//
// The public boot surface the composition root (apps/backend/src/index.ts) imports to wire M24 at boot,
// mirroring the M25/M26 NN-module/index.ts precedent. P3 ships the §4.1 route mount + Drizzle READ/WRITE
// services, the §4.7 permission keys, the §4.8 ABAC predicate resolvers, the §4.11 outbox-event catalog, the
// §3.7 eraser, the §4.4 upstream consumers, the §4.9 job surface, and the §4.3 published-seam impls. The live
// per-state adapter wire I/O + the consumed M5/M6/M8/M18/M23/M26/M38/M40 reader binds are deferred follow-ups.

// §4.8 — the six ABAC predicate resolvers M24 owns + registers into M3's named-predicate registry.
export {
  type M24RegisteredAbacPredicate,
  M24_REGISTERED_ABAC_PREDICATES,
  type ReadingM24AbacDeps,
  type ReadingM24AbacResolver,
  buildDrizzleM24AbacResolver,
  buildM24AbacPredicates,
  denyStubM24AbacResolver,
  registerM24AbacPredicates,
} from "./abac-predicates";
// §4.4 — the upstream-event subscription declaration (the live bindings are under ./outbox-consumers/).
export { M24_UPSTREAM_SUBSCRIPTIONS } from "./consumers/subscription-map";
// §8.7 trading-partner secret envelope crypto. The cipher PORT (`credential-cipher.ts`) chooses the format new writes use
// (`M24_CREDENTIAL_SEAL_SCHEME`, legacy by default) and reads both; the composition root binds it into the WRITE service and the
// resolvers. `credential-crypto.ts` is the legacy format (per-tenant HKDF DEK from the master key); `isUsableCipher` backs the read
// surface's presence flags.
export {
  CREDENTIAL_SEAL_SCHEME_ENV,
  type CredentialCipherPort,
  type CredentialKeyProvider,
  type CredentialResealEvent,
  type CredentialSealScheme,
  assertM24CredentialBootEnv,
  buildCredentialCipherPort,
  carryCredential,
  credentialSealSchemeFromEnv,
  lazyCredentialKeys,
} from "./credential-cipher";
export {
  deriveOrgCredentialDek,
  isUsableCipher,
  loadCredentialKek,
  openCredentialSecret,
  sealCredentialSecret,
} from "./credential-crypto";
export {
  type CredentialColumn,
  CredentialKeyUnavailableError,
  type CredentialSlot,
  CredentialUnreadableError,
} from "./credential-ring-seal";
// §3.7 / §8.4 — the M4 destruction-registry `medicaid_billing_record` eraser (registerEraser INJECTED).
export {
  MEDICAID_BILLING_DATA_CLASS,
  type MedicaidEraserDeps,
  type MedicaidRedactStore,
  createDrizzleMedicaidRedactStore,
  createMedicaidEraser,
  registerMedicaidErasers,
} from "./erasers/medicaid-eraser";
// §4.11 — the M24 outbox-event catalog (the dispatcher validates each `m24.*` publish against it).
export { M24_OUTBOX_EVENTS } from "./events-by-m24";
// The operator backfill that moves idle credential rows onto the tenant key ring (scripts/m24-credential-backfill.ts).
export {
  CREDENTIAL_BACKFILL_ESCROW_DRILL_ENV,
  CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL,
  CREDENTIAL_FORMAT_COUNT_SQL,
  CredentialBackfillError,
  type CredentialBackfillOptions,
  CredentialBackfillRefusedError,
  type CredentialBackfillReport,
  type CredentialFormatCount,
  assertCredentialBackfillAllowed,
  backfillCredentialsForOrg,
  countCredentialFormats,
} from "./jobs/credential-backfill";
// §4.9 — the BullMQ queue/cron catalog + the worker/schedule construction (boot wiring deferred — adapter).
export {
  type ActiveOrgListPort as M24ActiveOrgListPort,
  type M24WorkerDeps,
  M24_CRON_QUEUES,
  M24_JOB_SCHEDULES,
  M24_QUEUES,
  M24_QUEUE_PARAMS,
  forEachActiveOrg as forEachM24ActiveOrg,
  registerM24CronWorkers,
  scheduleM24Jobs,
} from "./jobs/index";
// GAP-071 — the real rb_day sweep + eligibility-stale-watchdog stores behind the two §4.9 crons.
export {
  type RbLocPeriodsPort,
  type RbSweepLocPeriod,
  buildDrizzleEligibilityWatchdogStore,
  buildDrizzleRbDaySweepStore,
  deriveRbDays,
} from "./jobs/rb-day-sweep";
export {
  type RevalidateJob,
  type RevalidateWorkerDeps,
  type RevalidateWorkerOutboxPort,
  buildM24RevalidateEnqueuePort,
  registerM24RevalidateWorker,
  runMedicaidRevalidate,
} from "./jobs/revalidate-jobs";
// F-172 (#248, m1 group) — the `state-channel-health` §4.9 cron: genuinely unbuilt before now (declared in
// the queue catalog, no worker/schedule/handler anywhere). Per-org, per-credential Oregon gateway probe —
// see the file header for why this is org-scoped (opposite of M23's platform-singleton mac-portal-health).
export {
  type ActiveTradingPartnerPeStatesPort,
  type StateChannelBreakerState,
  type StateChannelCredentialResolverPort,
  type StateChannelHealthProbePort,
  type StateChannelHealthWorkerDeps,
  type StateChannelOutboxPort,
  buildDrizzleActivePeStatesLister,
  buildDrizzleStateChannelCredentialResolver,
  buildStateChannelHealthProbe,
  registerM24StateChannelHealthWorker,
  runStateChannelHealth,
  scheduleM24StateChannelHealthJob,
} from "./jobs/state-channel-health-jobs";
// §4.9 (WX-PR-011) — the LIVE submit/poll worker wiring over the per-state adapter + trading-partner
// credentials. Boot-gated on `m24LaunchGatewayConfigFromEnv` (the M23 launch-gateway posture).
export {
  type CredentialResolverPort,
  type M24SubmissionWorkerDeps,
  buildDrizzleCredentialResolver,
  buildM24SubmissionQueuePort,
  buildM24SubmissionWorkerDeps,
  registerM24LaunchWorkers,
  runClaimPoll,
  runClaimSubmit,
} from "./jobs/submission-jobs";
export {
  type MedicarePrimaryAckDeps,
  type MedicarePrimaryAckOutboxPort,
  buildM24MedicarePrimaryAckConsumer,
} from "./outbox-consumers/m24-medicare-primary-ack";
// GAP-071 follow-up — rb_day re-evaluation on `m6.loc.changed` + void on discharge / death (outbox push).
export {
  type M24RbDayConsumerDeps,
  type RbAdmissionPatientPort,
  buildM24RbDayConsumers,
} from "./outbox-consumers/m24-rb-day-consumers";
// F-165 (#248, m24 group) — the m24 `handlers-unbound` deferred-consumers group's "trigger-revalidate" +
// "resolve-medicare-primary" halves: a new `medicaid-revalidate` BullMQ queue/worker (reusing the
// exact rule-run + transition logic `validateClaim` already performs for a manual click) and the
// live `m23.claim.acknowledged` → COB-unblock consumer.
export {
  type M24RevalidateTriggerConsumerDeps,
  type M24RevalidateTriggerEventName,
  M24_REVALIDATE_TRIGGER_EVENTS,
  type RevalidateEnqueuePort,
  buildM24RevalidateTriggerConsumerFor,
  buildM24RevalidateTriggerConsumers,
} from "./outbox-consumers/m24-revalidate-triggers";
// F-172 (#248, m24 group) — the `mark-claim-paid` / `mark-claim-denied` live binding, the Medicaid
// sibling of M23's own GAP-037 `m25-remittance.ts` consumer.
export {
  type M24RemittanceConsumerDeps,
  type M24RemittanceOutboxPort,
  type M24RemittanceSkipReason,
  buildM24RemittanceConsumer,
} from "./outbox-consumers/m25-remittance";
export {
  type M24SubmissionQueuePort,
  M24_SUBMISSION_REQUEST_EVENTS,
  buildM24SubmissionRequestConsumer,
} from "./outbox-consumers/submission-requests";
// §4.7 — the twenty-six permission keys M24 contributes to M3's catalog.
export {
  type M24ContributedPermissionKey,
  type M24PermissionKey,
  M24_CONTRIBUTED_PERMISSIONS,
  M24_PERMISSION_KEY_LIST,
} from "./permission-keys";
export { createChcPricingPreparationService } from "./pricing/chc-pricing-preparation";
// §4.1 — the route mount + the Drizzle-backed READ + WRITE service builders.
export {
  type M24ReadService,
  type M24RouteServices,
  type M24WriteService,
  type OutboxEmission,
  type WriteOutboxPort,
  buildDrizzleM24ReadService,
  buildDrizzleM24WriteService,
  buildM24MedicaidCoverageResolver,
  buildMedicaidOnboardingCredentialPort,
} from "./routes/index";
export { mountM24Routes } from "./routes/mount";
// §4.3 — the eight published reader-seam implementations (built, registration deferred — the M26 posture).
export { type M24SeamImpls, buildM24SeamImpls } from "./seam-impls";
export { hasNonVoidMedicaidClaimForPatientPayer } from "./seams/patient-payer-claim-reference";
export { M24_PLATFORM_JOB_ID, registerM24PublishedSeams, wireM24Tenancy } from "./wiring";
