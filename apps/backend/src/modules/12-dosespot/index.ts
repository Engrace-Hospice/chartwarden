// apps/backend/src/modules/12-dosespot — M12 (DoseSpot Integration) backend module surface.
//
// M12-T07 lands the two §2.10 D17 owned seams (MedicationOrderProvider — the medication-order read path
// M13/M14/M19/M28/M30/M31/M33 consume — + RefillInboxProvider — the refill-inbox read path the prescriber UI
// and M19/M33 consume) registered into the M1 registry via `registerDoseSpotSeams` (driven from the
// composition root's wireModuleSeams()).
import type { DbClient } from "@chartwarden/db";
import type { FastifyInstance } from "fastify";
import { registerDoseSpotAbacPredicates as _registerM12Abac } from "./abac-predicates";
import {
  type DoseSpotSafetyGateDeps,
  type DoseSpotWriteOutboxPort,
  createDbDoseSpotBackend,
} from "./dosespot-route-service-db";
import { registerDoseSpotRoutes as _registerM12Routes } from "./routes/dosespot-routes";

/**
 * M12L — mount the M12 DoseSpot routes over the PRODUCTION Drizzle backend (service + §4.7 ABAC resolver in
 * one object, RLS-scoped under `withOrgContext`). Called from the composition root's db branch. Reads + the
 * full write lifecycle are live over Drizzle+RLS; every mutation emits `m12.*` on the bound transactional
 * `outbox`. EPCS stays OFF (D18) — the controlled-substance branch fail-closes at requestSignature. Replaces
 * the in-memory clinical-core scaffold mount for M12.
 */
export function mountDoseSpotRoutes(
  app: FastifyInstance,
  db: DbClient,
  outbox?: DoseSpotWriteOutboxPort,
  gates: DoseSpotSafetyGateDeps = {},
): void {
  const backend = createDbDoseSpotBackend(db, outbox, gates);
  _registerM12Abac({ resolver: backend });
  _registerM12Routes(app, { service: backend });
}

// M12-T08 — the §4.7 ABAC predicates M12 owns (`prescriber_eligible` / `dea_schedule_authorized` /
// `refill_inbox_scope`). The §4.6 permission keys M12 contributes to M3 live in @chartwarden/auth
// (M12_CONTRIBUTED_PERMISSIONS).
export {
  type DoseSpotAbacDeps,
  M12_ABAC_PREDICATES,
  buildDoseSpotAbacPredicates,
  prescriberDisciplinesOf,
  registerDoseSpotAbacPredicates,
} from "./abac-predicates";
// F-164 (#248) — the §2.8 D17 reconciliation "draft order" handshake (a real `medication_order` draft,
// never the historical hardcoded `{}` payload).
export {
  type DraftOrderAdmissionContext,
  type DraftOrderRequestedPayload,
  type PlannedMedicationOrderDraft,
  planDraftMedicationOrder,
} from "./consumers/draft-order-requested";
export {
  type DraftOrderRequestedConsumerDeps,
  M12_DRAFT_ORDER_REQUESTED_CONSUMER,
  buildM12DraftOrderRequestedConsumer,
} from "./consumers/draft-order-requested-binding";
// M12-T08 — the §4.5 outbox subscriptions: M5 patient-sync triggers + M6 discharge cascade / MedHx fetch + the
// M11 verbal-expiry backref. Pure deciders + the event → consumer binding registry; consumed event names are
// string literals (no dependsOn edge).
// F-164 (#248) — the six §2.6 D4 / §2.8 D10 patient-sync + MedHx-fetch consumers, backed by the durable
// `dosespot_sync_queue` table (`./jobs/`).
export {
  type AdmissionDischargedPayload,
  type AdmissionIdForElectionPeriodPort,
  type AdmissionMedHxPayload,
  M12_DISCHARGE_CASCADE_CONSUMER,
  M12_OUTBOX_SUBSCRIPTIONS,
  M12_VERBAL_EXPIRED_CONSUMER,
  type MedHxFetchAction,
  type MedHxFetchEnqueuePort,
  type MedHxFetchJob,
  type MedicationDischargeCascadeAction,
  type MedicationDischargeCascadeFacts,
  type MedicationDischargeDiscontinueAction,
  type MedicationOrderOnAdmission,
  type PatientChangedPayload,
  type PatientSyncEnqueuePort,
  type PatientSyncJob,
  type PatientSyncTriggerAction,
  type SyncTriggerBindingDeps,
  type VerbalExpiredAction,
  type VerbalExpiredConsumerDeps,
  type VerbalExpiredFacts,
  type VerbalExpiredPayload,
  buildM12AdmissionActivatedMedHxConsumer,
  buildM12DischargeCascadeConsumer,
  buildM12PatientSyncAddressChangedConsumer,
  buildM12PatientSyncCreatedConsumer,
  buildM12PatientSyncPayerChangedConsumer,
  buildM12PatientSyncUpdatedConsumer,
  buildM12RecertificationMedHxConsumer,
  buildM12SyncTriggerConsumers,
  buildM12VerbalExpiredConsumer,
  createDrizzleAdmissionIdForElectionPeriodPort,
  createDrizzleMedHxFetchEnqueuePort,
  createDrizzlePatientSyncEnqueuePort,
  decideMedHxFetch,
  decideMedicationDischargeCascade,
  decidePatientSyncTrigger,
  decideVerbalExpiry,
  unboundAdmissionIdForElectionPeriod,
} from "./consumers/index";
// F-161 (#248) — the §2.8 D17 reconciliation-discontinue handshake.
export {
  M12_RECONCILIATION_DISCONTINUE_CONSUMER,
  type ReconciliationDiscontinueConsumerDeps,
  buildM12ReconciliationDiscontinueConsumer,
} from "./consumers/reconciliation-discontinue-binding";
export { type DoseSpotWriteOutboxPort, createDbDoseSpotBackend } from "./dosespot-route-service-db";
// M12-T09 — the `medication_order_record` destruction-cert eraser (§7.7 / D15). Registered over the Phase-0
// deny-stub via the composition root's wireModuleErasers() (apps/backend/src/index.ts).
export {
  type DrizzleMedicationOrderEraseDeps,
  type InMemoryMedicationOrderEraseSeed,
  type MedicationOrderEraseCounts,
  type MedicationOrderEraseOptions,
  type MedicationOrderEraseStore,
  type MedicationOrderEraserDeps,
  createDrizzleMedicationOrderEraseStore,
  createInMemoryMedicationOrderEraseStore,
  createMedicationOrderEraser,
  eraseMedicationOrderRecord,
  registerDoseSpotErasers,
} from "./erasers/dosespot-eraser";
// M12-T08 — the §4.4 outbox contract (the full `m12.*` taxonomy; check-fitness-gaps.ts scans events-by-m12.ts
// for naming + ownership + declared consumers).
export { M12_OUTBOX_EVENTS } from "./events-by-m12";
// F-230 (#248) — the DoseSpot vendor-boundary tier (OUR side only; credentials do not exist here): the MedHx
// pull ingest (`ingestPullResult`), the `dosespot_patient_sync` mapping, and the `POST /webhooks/dosespot`
// route (HMAC + replay window + dedup + DEK-encrypted receipt + Dispensed/PickedUp -> dispense row + event),
// fail-closed (503) until an operator binds per-tenant webhook secrets.
export {
  type IngestMedHistoryInput,
  type IngestMedHistoryOutcome,
  ingestMedicationHistoryPull,
} from "./history/ingest";
export {
  type ActiveOrgListPort,
  type BreakerEdge,
  type DoseSpotSyncWorkerDeps,
  type DosespotPatientIdResolver,
  DosespotSyncQueueRepository,
  type EnqueueInput,
  type EnqueueResult,
  type M12CronWorkerDeps,
  M12_CRON_QUEUES,
  M12_DEFERRED_QUEUES,
  M12_DOSESPOT_SYNC_QUEUE,
  M12_DOSESPOT_SYNC_SCHEDULE,
  M12_PLATFORM_JOB_ID,
  M12_QUEUE_CATALOG,
  type PatientSyncSnapshotResolver,
  createBreakerEdgeRecorder,
  createDrizzlePatientSyncSnapshotResolver,
  createEpisodeTracker,
  createValkeyEpisodeTracker,
  describeM12AdapterPosture,
  describeM12DeferredQueues,
  describeM12EnvFallbackWarning,
  describeM12PlatformFlagWarnings,
  registerDoseSpotSyncQueueWorker,
  registerM12CronWorkers,
  runDoseSpotSyncQueueDrain,
  scheduleDoseSpotSyncQueueDrain,
  scheduleM12Jobs,
  wireM12Tenancy,
} from "./jobs/index";
export {
  createDrizzleDosespotPatientIdResolver,
  recordPatientSyncFailure,
  recordPatientSyncSuccess,
} from "./jobs/patient-sync-store";
export {
  type M12IdgAdmissionContext,
  type M12IdgConsumerOutboxPort,
  M12_IDG_DECISION_CONSUMER,
  buildM12IdgDecisionConsumer,
} from "./outbox-consumers/m14-idg-decision-recorded";
// M12-T09 — M22 renders medication-order PDFs off the outbox and M28 pulls MedicationRequest via the
// `MedicationOrderProvider` read seam; the former PDF/FHIR deny-stubs were never consumed and were removed (GAP-192).
export {
  M12_DOCUMENT_BACKREF_CONSUMER,
  buildM12DocumentBackrefConsumer,
} from "./outbox-consumers/m22-document-rendered";
// F-238 — the DocLens medication-history writeback: reconciliation-only `medication_history_record` rows
// (source `doclens_intake`); never a medication_order (D10/D12).
export {
  M12_EXTRACTION_MEDICATION_HISTORY_CONSUMER,
  applyMedicationHistoryWriteback,
  buildM12ExtractionMedicationHistoryConsumer,
} from "./outbox-consumers/m22-extraction-medication-history";
export {
  CONTROLLED_PRESCRIBE_DISCIPLINES,
  PRESCRIBE_DISCIPLINES,
  prescriberEligible,
} from "./prescriber-eligibility";
// M12-T08 — the §4.1 route inventory over an in-memory backend + the route service contract (in-mem slice;
// Drizzle in prod under withOrgContext so RLS backstops).
export { type DoseSpotRouteDeps, registerDoseSpotRoutes } from "./routes/dosespot-routes";
export {
  type ApproveRefillArgs,
  type ControlledSubstancePolicyView,
  type CreateMedicationOrderArgs,
  type DenyRefillArgs,
  type DiscontinueArgs,
  type DoseSpotAbacResolver,
  type DoseSpotConsentValidator,
  type DoseSpotMdmValidator,
  type DoseSpotRouteSeed,
  type DoseSpotTerminologyValidator,
  MEDICATION_ORDER_LIST_LIMIT,
  type MedicationOrderRouteService,
  type MedicationOrderView,
  type OrderListScope,
  type PrescriberRosterView,
  type RecordVerbalArgs,
  type RecordedDoseSpotEvent,
  type RefillInboxPolicyView,
  type RefillRequestView,
  type RefillScopeFacts,
  type SignArgs,
  createInMemoryDoseSpotBackend,
} from "./routes/service";
export {
  type ComfortKitTimeline,
  type CostBasisLine,
  type CostBasisRow,
  type DoseSpotSeamDeps,
  DoseSpotSeamGapError,
  type DoseSpotSeamSeed,
  type DoseSpotSeamStore,
  type IdgMedicationHistoryState,
  type MedicationOrderScheduleContext,
  costBasisOfLines,
  createDrizzleDoseSpotSeamStore,
  createInMemoryDoseSpotSeamStore,
  createMedicationOrderProvider,
  createRefillInboxProvider,
  getDoseSpotConsentValidator,
  getDoseSpotMdmValidator,
  getDoseSpotNppesDirectory,
  getDoseSpotPhysicianDirectory,
  getDoseSpotPractitionerDirectory,
  getDoseSpotTerminologyValidator,
  getMedicationOrderProvider,
  getRefillInboxProvider,
  idgMedicationHistoryForOrg,
  medicationOrderPatientAndDrugForOrg,
  medicationOrderScheduleContextForOrg,
  registerDoseSpotSeams,
} from "./seams/index";
export {
  CLINIC_AUDIT_EVENTS,
  type ClinicAuditEntry,
  type ClinicAuditPort,
} from "./tenant-config/audit-port";
export { createDrizzleConfigStore } from "./tenant-config/config-store";
export type { ClinicAlertPort } from "./tenant-config/effects";
export { buildDoseSpotClinicOnboardingPort } from "./tenant-config/onboarding-port";
export {
  type PractitionerLinkService,
  createPractitionerLinkService,
} from "./tenant-config/practitioner-link";
export {
  type NppesDirectoryPort,
  type PractitionerDirectoryPort,
  type PractitionerProfile,
  type PractitionerProfileSource,
  createPractitionerProfileSource,
} from "./tenant-config/practitioner-profile";
export {
  type PrescriberEnrollmentService,
  createPrescriberEnrollmentService,
} from "./tenant-config/prescriber-enrollment";
export { createDrizzleRosterStore } from "./tenant-config/roster-store";
export {
  type TenantDoseSpotRouteDeps,
  registerTenantDoseSpotRoutes,
} from "./tenant-config/routes";
export {
  CLINIC_SECRET_SEAL_SCHEME_ENV,
  type ClinicSecretBundle,
  type ClinicSecretCipher,
  type ClinicSecretSealScheme,
  buildClinicSecretCipher,
  clinicSecretSealSchemeFromEnv,
} from "./tenant-config/secret-cipher";
export {
  type ClinicActor,
  type ClinicConfigView,
  type DoseSpotClinicService,
  createDoseSpotClinicService,
} from "./tenant-config/service";
export { buildDoseSpotSettledReader } from "./tenant-config/settled-reader";
export { createDrizzleTenantConfigSource } from "./tenant-config/source";
export {
  type DoseSpotClinicRouteService,
  buildDrizzleDoseSpotClinicRouteService,
} from "./tenant-config/tenant-service";
export {
  type HeldResolution,
  type TransmissionResolveService,
  createTransmissionResolveService,
} from "./tenant-config/transmission-resolve";
export { enqueueTransmissionIfBound } from "./transmission-enqueue";
// Tenant onboarding slice 4 (ADR-0111): the per-tenant DoseSpot clinic registration, its sealed credential, the layered config
// source, the prescriber's vendor enrolment and the sign-time transmission gate.
export {
  type TransmissionGate,
  createTransmissionGate,
  decideTransmission,
} from "./transmission-gate";
export {
  DOSESPOT_WEBHOOK_SEAL_SCHEME_ENV,
  type DoseSpotWebhookKeyProvider,
  type DoseSpotWebhookSealScheme,
  type WebhookBodyCipher,
  createWebhookBodyCipher,
  doseSpotWebhookSealSchemeFromEnv,
} from "./webhooks/body-crypto";
export {
  type DoseSpotWebhookIngestDeps,
  type DoseSpotWebhookRequest,
  type DoseSpotWebhookVerdict,
  ingestDoseSpotWebhook,
} from "./webhooks/ingest";
export {
  DOSESPOT_WEBHOOK_SECRETS_ENV,
  type DoseSpotWebhookSecretResolver,
  createEnvWebhookSecretResolver,
  createUnboundWebhookSecretResolver,
} from "./webhooks/secrets";
export { DOSESPOT_WEBHOOK_PATH, registerDoseSpotWebhookRoute } from "./webhooks/webhook-route";
