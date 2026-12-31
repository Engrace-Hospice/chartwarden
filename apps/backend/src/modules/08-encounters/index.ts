// apps/backend/src/modules/08-encounters — Module 8 (Encounters & Visit Notes).
// M8-T04 lands the pure domain core (the §2.3 encounter + addendum state machines, the §2.7 validation
// catalog, the §2.8 in-transaction side-effect rules). Schema/RLS shipped in T02/T03 (types in
// @chartwarden/types from T01); HearthNote Layer 1 (T05), cosignature workflow (T06), late-entry tiers
// (T07), seams (T08), routes (T09) all compose over this pure core.
import type { DbClient } from "@chartwarden/db";
import type { PreHandler } from "@chartwarden/shared/route-kit";
import type { FastifyInstance } from "fastify";
import { registerEncounterAbacPredicates as _registerM8Abac } from "./abac-predicates";
import { createDbClosureRouteService } from "./closure/closure-route-service";
import type { ClosurePolicyCache } from "./closure/policy-service";
import { createDbRunInOrg } from "./drafting/db-draft-unit";
import { createDraftService } from "./drafting/draft-service";
import { createDbDraftRouteService } from "./drafting/route-service";
import {
  type EncounterWriteOutboxPort,
  createDbEncounterAbacResolver,
  createDbEncounterRouteService,
} from "./encounters-route-service-db";
import { createDrizzleFindingsService, registerFindingsRoutes } from "./findings/index";
import type { HearthnoteCiphers } from "./hearthnote-crypto";
import { createDbInHomeRespiteService } from "./in-home-respite";
import { registerClosureRoutes as _registerM8ClosureRoutes } from "./routes/closure-routes";
import { registerDraftSectionRoutes as _registerM8DraftSectionRoutes } from "./routes/draft-section-routes";
import { registerDraftingRoutes as _registerM8DraftingRoutes } from "./routes/drafting-routes";
import { registerEncounterRoutes as _registerM8Routes } from "./routes/encounters-routes";
import { registerInHomeRespiteRoutes } from "./routes/in-home-respite-routes";

/**
 * M8L-T01/T02 — mount the M8 encounter routes over the PRODUCTION Drizzle route service + ABAC resolver
 * (RLS-scoped under `withOrgContext`). Called from the composition root's db branch. Reads and the full
 * write lifecycle (draft → vitals/mileage → finalize → sign → cosign → addendum) are live over Drizzle;
 * every mutation emits its `m8.*` event on the passed transactional-outbox publisher (the composition
 * root binds M1's catalog-validating publisher pinned to caller-module `m8`). Replaces the in-memory
 * clinical-core scaffold mount for M8.
 *
 * ADR-0113: also mounts the visit-note closure routes (closure-status, overdue-notes, closure-overrides, closure-policy).
 * ADR-0114: also mounts the visit-note draft switch routes (draft-policy, PR C1) and the draft itself (read the draft, confirm or deselect a
 * section, PR C2b1; every one answers 404 for a tenant with the switch off).
 * `closure.policyCache` is the policy cache the request-time closure gate reads; pass the SAME instance to both so a policy PUT
 * invalidates what the gate sees. Absent, the closure routes build their own (the gate would then lag a PUT by up to its TTL).
 */
export function mountEncounterRoutes(
  app: FastifyInstance,
  db: DbClient,
  outbox?: EncounterWriteOutboxPort,
  ciphers?: HearthnoteCiphers,
  closure?: {
    readonly policyCache?: ClosurePolicyCache;
    /** Reports (error class only) a refused grant/revoke whose denial audit event could not be written; see closure-route-service.ts. */
    readonly onDenialAuditFailure?: (error: unknown) => void;
    /** Reports (error class only) a refused IDG follow-up link whose audit event could not be written (ADR-0114 S5b); see draft-service.ts. */
    readonly onRefusalAuditFailure?: (error: unknown) => void;
    /**
     * The per-actor limiter for the override grant and revoke routes (`createRouteRateLimit`, which the composition root builds over
     * its rate-limit store; note-closure-gate-wiring.test.ts pins that it does). Absent, the two routes are unlimited: a mount that
     * is not the composition root (a test) only.
     */
    readonly overrideRateLimit?: PreHandler;
    /**
     * The per-actor limiter for the IDG follow-up link route (ADR-0114 S5b), which bounds the refused-link audit rows one author can add
     * (note-closure-gate-wiring.test.ts pins that the composition root builds it). Absent, the route is unlimited: a mount that is not the composition root only.
     */
    readonly idgLinkRateLimit?: PreHandler;
  },
): void {
  _registerM8Abac({ resolver: createDbEncounterAbacResolver(db) });
  _registerM8Routes(app, { service: createDbEncounterRouteService(db, outbox, ciphers) });
  registerInHomeRespiteRoutes(app, { service: createDbInHomeRespiteService(db) });
  registerFindingsRoutes(app, { service: createDrizzleFindingsService({ db }) });
  _registerM8ClosureRoutes(app, {
    overrideRateLimit: closure?.overrideRateLimit ?? (async () => {}),
    service: createDbClosureRouteService({
      db,
      ...(closure?.policyCache ? { policyCache: closure.policyCache } : {}),
      ...(closure?.onDenialAuditFailure
        ? { onDenialAuditFailure: closure.onDenialAuditFailure }
        : {}),
    }),
  });
  _registerM8DraftingRoutes(app, { service: createDbDraftRouteService({ db }) });
  _registerM8DraftSectionRoutes(app, {
    ...(closure?.idgLinkRateLimit ? { idgLinkRateLimit: closure.idgLinkRateLimit } : {}),
    service: createDraftService({
      runInOrg: createDbRunInOrg(db, ciphers),
      ...(closure?.onRefusalAuditFailure
        ? { onRefusalAuditFailure: closure.onRefusalAuditFailure }
        : {}),
    }),
  });
}

export {
  type EncounterAbacDeps,
  M8_ABAC_PREDICATES,
  buildEncounterAbacPredicates,
  registerEncounterAbacPredicates,
} from "./abac-predicates";
// M8-T10 — the §2.2 vitals/mileage authoring machines + the §7.4 D1 F2F dual-write coordination.
export * from "./authoring/index";
// ADR-0113 — the visit-note closure clock: the pure clock, the tenant policy (+ its cache), the supervisor override, the shared
// evaluator the gate / banner / board call, and the route service.
export * from "./closure/index";
// M8-T11 — the live M17 visit-publication consumer plus its pure `decideVisitSeeding` policy core.
// The consumer reads the foundation event contract, so no direct M8 → M17 dependency edge is needed.
export {
  type VisitPublishedPayload,
  type VisitScheduledPayload,
  type VisitSeedingAction,
  type VisitSeedingFacts,
  type VisitSeedingSkipReason,
  decideVisitSeeding,
} from "./consumers/seed-visit-encounter";
// M8-T06 — the §2.4 D3 cosignature-request state machine + 12h/24h/48h SLA clock.
export * from "./cosignature/index";
// ADR-0114 — the visit-note draft: the per-tenant switch (PR C1), the draft and its section resolution (PR C2b1), and the reader PR C2b2 calls to gate sign.
export * from "./drafting/index";
// WF09 — the visit facts (patient / status / author) M7 change proposals and M9 wounds check before binding a record to a note.
export {
  createDrizzleEncounterDraftReader,
  noteStatesWounds,
  registerEncounterDraftReader,
} from "./encounter-draft-reader";
export {
  type EncounterWriteOutboxPort,
  createDbEncounterAbacResolver,
  createDbEncounterRouteService,
} from "./encounters-route-service-db";
// M8-T12 — the `encounter_record` destruction-cert eraser (§3.6 / D9): shred the HearthNote cipher
// columns, tombstone the `encounter` root (D8), then delete the encounter satellites, children before
// parents. The composition root calls registerEncounterErasers() over the Phase-0 deny-stub.
export {
  type EncounterEraseCounts,
  type EncounterEraseStore,
  type EncounterEraserDeps,
  createDrizzleEncounterEraseStore,
  createEncounterEraser,
  createInMemoryEncounterEraseStore,
  eraseEncounterRecord,
  registerEncounterErasers,
} from "./erasers/encounter-eraser";
// M8-T11 — the §4.4 outbox contract (the full `m8.*` taxonomy; check-fitness-gaps.ts scans events-by-m8.ts
// for naming + ownership + declared consumers). `m8.encounter.signed` is the locked clinical-record trigger.
export { M8_OUTBOX_EVENTS } from "./events-by-m8";
export {
  type FindingsService,
  createDrizzleFindingsService,
  registerFindingsRoutes,
} from "./findings/index";
// #121 — the §2.6 Layer-3 compliance gate + the register of what each of its twelve checks is today.
export * from "./gate/index";
// The tenant-DEK envelopes: §3.6 over `hearthnote_selection.free_text_cipher` (#114) and §2.6 over
// `hearthnote_assembled_output.layer1_cipher` / `final_cipher` (#122).
export {
  type EncounterTenantKeyProvider,
  HEARTHNOTE_SEAL_SCHEME_ENV,
  type HearthnoteCipherOptions,
  type HearthnoteCiphers,
  type HearthnoteEnvelopeCipher,
  type HearthnoteFreeTextCipher,
  createHearthnoteCiphers,
  createHearthnoteFreeTextCipher,
  createHearthnoteNarrativeCipher,
  hearthnoteSealSchemeFromEnv,
} from "./hearthnote-crypto";
export {
  type InHomeRespiteBillingProjection,
  type InHomeRespiteEvidenceView,
  type InHomeRespiteReadScope,
  type InHomeRespiteService,
  createDbInHomeRespiteService,
  readInHomeRespiteForBillingInTransaction,
} from "./in-home-respite";
export {
  buildM8WorkerDeps,
  registerM8CronWorkers,
  runCosignatureSlaCron,
  runEncounterAttentionCron,
  scheduleM8Jobs,
} from "./jobs/cron-workers";
// M8-T07 — the §2.5 D4 late-entry tier clock + significant/administrative override workflows.
export * from "./late-entry/index";
// #123 — the §2.6 D5 Layer-2 eligibility ladder, resolved once for both the route and the pinned row.
export * from "./layer2";
export * from "./lifecycle/index";
export {
  type M8VisitClosedOutboxPort,
  buildM8VisitClosedConsumer,
} from "./outbox-consumers/m17-visit-closed";
export {
  type M8VisitConsumerOutboxPort,
  M8_VISIT_PUBLISHED_CONSUMER,
  M8_VISIT_PUBLISHED_CONSUMER_DEFERRED,
  M8_VISIT_SCHEDULED_CONSUMER,
  M8_VISIT_SCHEDULED_CONSUMER_DEFERRED,
  buildM8VisitPublishedConsumer,
  decideVisitScheduled,
} from "./outbox-consumers/m17-visit-scheduled";
export { buildM8VisitStartedNoteClockConsumer } from "./outbox-consumers/m17-visit-started-note-clock";
export {
  CLOSURE_OVERRIDE_STEP_UP_KEY,
  type ClosureRouteDeps,
  registerClosureRoutes,
} from "./routes/closure-routes";
export {
  type DraftSectionRouteDeps,
  registerDraftSectionRoutes,
} from "./routes/draft-section-routes";
export {
  DRAFT_POLICY_STEP_UP_KEY,
  type DraftingRouteDeps,
  registerDraftingRoutes,
} from "./routes/drafting-routes";
// M8-T09 — the §4.1 route inventory (31 routes) behind the REAL Authorization Contract on the §4.5 keys
// M8 contributes to M3 (M8_CONTRIBUTED_PERMISSIONS in @chartwarden/auth) + the §4.6 `m8.cosigner_role_match`
// ABAC predicate M8 registers into M3. In-memory route service + AbacResolver for boot-without-DB/tests.
export {
  type EncounterRouteDeps,
  registerEncounterRoutes,
} from "./routes/encounters-routes";
export {
  type CreateEncounterArgs,
  type CreatedEncounter,
  type EncounterAbacFacts,
  type EncounterAbacResolver,
  type EncounterBackendInspect,
  type EncounterRouteSeed,
  type EncounterRouteService,
  type EncounterView,
  type MileageResult,
  SLICE_DEFAULT_COSIGNER_MEMBERSHIP_ID,
  type VitalsResult,
  createInMemoryEncounterBackend,
} from "./routes/service";
// M8-T08 — the §4.7 owned seams (Billable/Signed/Mileage/Creator) + the M7 CarePlanReader M8 consumes.
export * from "./seams/index";
