import { randomUUID } from "node:crypto";
// apps/backend/src/modules/34-saas-tenant-platform/routes/platform/service-drizzle.ts — M34 Phase 2D.
//
// The PRODUCTION `TenantPlatformRouteService` (§4.1 platform-ops surface). It implements the SAME
// interface the in-memory slice does (routes/platform/service.ts) so the four platform-ops route plugins
// (tenants / tenant-invitations / key-ring / onboarding-templates) — plus support-sessions / signup-
// intents / baa-register / feature-flags-admin — are UNCHANGED. The slice stays for the route tests; this
// adapter is what `mountTenantPlatformRoutes` injects when a DB client is present.
//
// EXECUTION MODEL (the two rules this file enforces structurally):
//   - Every read/command runs inside ONE `withPlatformContext` transaction (M1 @chartwarden/tenancy — the
//     separately-pooled, RLS-bypass, AUDITED cross-tenant platform path, F03/F09). `withPlatformContext`
//     refuses any caller not on the platform-job allowlist and emits the mandatory `platform.bypass_invoked`
//     audit event before `fn` runs — so every platform-ops cross-tenant read is audited by construction.
//   - READ/LIST methods project the §3 repository rows to the SAME DTO shapes the slice returns.
//   - COMMAND methods (provision / transition / offboard / shred / dek-rotate / qualify-intent / …) run
//     the §2.2 `transitionTenant(...)` lifecycle machine, append the `tenant_account_status_event` ledger
//     row, enqueue the §4.3 worker job through the injected {@link EnqueuePort}, and emit the `m34.*`
//     outbox event — all inside the one platform-context tx.
//
// The pure 2B workers (provision/shred/dek-rotate/export) are NOT rewritten here: a command method only
// ENQUEUES the named queue job (the live BullMQ worker construction binds each worker port to its real
// repo/seam separately). SAFETY: the shred command requires `status='destruction_pending'` and enqueues
// `tenant.shred` (whose worker calls the `m34_destroy_tenant_key_ring` SECURITY DEFINER fn + M4 destruction-
// cert registry — never this request thread); this adapter never nulls DEK ciphertext directly.
import { audit, auditPlatformEvent } from "@chartwarden/audit";
import { type DbClient, schema } from "@chartwarden/db";
import type { AlertEmitter } from "@chartwarden/messaging";
import {
  BaaRegisterRepository,
  FIRST_ADMIN_INVITATION_TTL_DAYS,
  type LifecycleActorKind,
  type LifecycleEvent,
  type LifecycleSideEffect,
  OnboardingRepository,
  SignupIntentRepository,
  SupportRepository,
  type SupportSessionServiceDeps,
  TENANT_EXPORT_OBJECT_TTL_MS,
  TenantAccountRepository,
  TenantExportRepository,
  TenantKeyRingRepository,
  closeSupportSession,
  elevateSupportSession,
  startSupportSession,
  transitionTenant,
} from "@chartwarden/saas-tenant-platform";
import {
  type PlatformBypassAuditor,
  getRequestContext,
  withPlatformContext,
} from "@chartwarden/tenancy";
import { ChartWardenError, NotFoundError } from "@chartwarden/types";
import { and, desc, eq, gt, isNotNull, isNull, lt, lte, not, or, sql } from "drizzle-orm";
import type { OnboardingBaaDocumentPort } from "../../../../bootstrap/onboarding-baa-document-port";
import { isTenantSlugTaken } from "../../../../bootstrap/tenant-slug-registry";
import {
  type InvitationDeliveryPort,
  acceptBaseUrlForOrg,
  canInviteFirstAdmin,
  mintInvitationToken,
} from "../../invitation-token";
import type { ProvisionJobPort } from "../../jobs/provision-job-port";
import type { SupportSessionPorts } from "../../jobs/support-session-ports";
import { voidPendingGoLiveForDataChange } from "../../onboarding/go-live-void";
import type { OnboardingProgress } from "../../onboarding/progress";
import type { WizardActivation } from "../../onboarding/wizard-store-drizzle";
import { assertTenantShredEraserSetReady } from "../../shred-eraser-adapter";
import {
  type CursorPage,
  PLATFORM_CURSOR_SCOPE,
  assertPageCursor,
  decodeKeyset,
  encodeKeyset,
  pageSizeOf,
  paginate,
} from "../keyset-page";
import { evaluateActivationGuards, pickGoverningBaa } from "./activation-guards";
import {
  type BaaDocumentCheck,
  assertBaaDocumentFiled,
  assertExecutedBaaHasDocument,
  baaLinkNeedsJudging,
  governingBaaDocumentFiled,
  governingBaaIds,
  withGoverningFacts,
} from "./baa-guards";
import { partitionEffects } from "./effect-ledger";
import { evaluateDestructionGuards, retentionEndsAtFrom } from "./offboarding-guards";
import { readOnboardingProgress } from "./onboarding-progress-drizzle";
import type {
  BaaRecordView,
  BaaRegisterListItem,
  CloseSupportSessionArgs,
  CreateBaaRecordArgs,
  ElevateSupportSessionArgs,
  EnqueuePort,
  FeatureFlagView,
  KeyRingMetadataView,
  OnboardingTemplateView,
  PlatformSupportConsentGrantView,
  ProvisionTenantArgs,
  SetKillSwitchArgs,
  SignupIntentView,
  StartSupportSessionArgs,
  StatusTransitionArgs,
  SupportSessionEventView,
  SupportSessionView,
  TenantExportJobView,
  TenantOverview,
  TenantPlatformRouteService,
  TenantSummaryView,
  UpdateBaaRecordArgs,
  UpsertFeatureFlagArgs,
} from "./service";
import { ONBOARDING_TEMPLATE_UPSERTED_EVENT, canonicalTemplateConflict } from "./service";
import {
  ONBOARDING_WRITABLE_STATUSES,
  lockTenantOnboardingExclusive,
  lockTenantOnboardingShared,
} from "./tenant-onboarding-lock";

// ── injected ports the composition root binds (Phase-2D wiring; kept off the request thread) ──────────

/** The platform M1 FeatureFlagAdmin seam (§4.7 / D13 — M1 owns the schema; M34 routes delegate to it). */
export interface FeatureFlagAdminPort {
  list(
    organizationId: string | null,
    flagKind: string | undefined,
  ): Promise<readonly FeatureFlagView[]>;
  upsert(actorUserId: string, args: UpsertFeatureFlagArgs): Promise<FeatureFlagView>;
  setKillSwitch(actorUserId: string, args: SetKillSwitchArgs): Promise<FeatureFlagView>;
}

/**
 * Validated-outbox publish port. The composition root binds this to `publishOutboxEvent` (catalog-
 * validated) over the SAME platform tx, so the `m34.*` event commits atomically with the lifecycle row.
 * Returning `void` keeps the per-event payload construction in the wiring layer (the catalog schemas live
 * in events-by-m34.ts); a lifecycle command calls this once per `outbox` side effect whose event name is
 * present in the catalog.
 */
export interface OutboxPublishPort {
  publish(
    tx: PlatformTx,
    input: {
      eventName: string;
      organizationId: string;
      aggregateKind: string;
      aggregateId: string;
      payload: Record<string, unknown>;
    },
  ): Promise<void>;
}

/** M2-owned organization-spine creation. M34 never writes the organization table directly. */
export interface OrganizationProvisionPort {
  ensure(input: {
    readonly organizationId: string;
    readonly tenantAccountId: string;
    readonly legalBusinessName: string;
    readonly slug?: string;
  }): Promise<{ readonly organizationId: string }>;
}

/** The structural platform-context transaction handle the repos + outbox/audit write through. */
export type PlatformTx = DbClient;

/** The dependencies the production platform route service binds (the Integration agent supplies these). */
export interface DrizzleTenantPlatformDeps {
  /** Separately-pooled platform credential (RLS-bypass; NOT the tenant pool). */
  readonly platformDb: DbClient;
  /** The §4.3 worker-trigger port (BullMQ producer in prod; the slice records the call in tests). */
  readonly enqueue: EnqueuePort;
  /** Reads/retries the BullMQ `tenant.provision` job (BullMQ in prod; fail-closed when no queue is configured). */
  readonly provisionJobs: ProvisionJobPort;
  /** Emails a first-admin invitation (the provision gateway in prod; fail-closed when it is not configured). */
  readonly invitationDelivery: InvitationDeliveryPort;
  /** True when no active M4 legal hold references the organization (M4 owns the table; injected, never read here). */
  readonly legalHoldClear: (organizationId: string) => Promise<boolean>;
  /** Emits the mandatory `platform.bypass_invoked` audit event for every platform-context entry (F09). */
  readonly auditBypass: PlatformBypassAuditor<PlatformTx>;
  /** Catalog-validated outbox publish, over the same platform tx. */
  readonly outbox: OutboxPublishPort;
  readonly organizations: OrganizationProvisionPort;
  /** M1's FeatureFlagAdmin seam (§4.7 / D13). */
  readonly featureFlags: FeatureFlagAdminPort;
  /** M36's `AlertEmitter` seam (§2.5 `alert` side effects — suspend/offboard/at-risk transitions). */
  readonly lifecycleAlerts: AlertEmitter;
  /**
   * Support-session ports (audit / outbox / alerts / members / clock), bound once at the composition root and bound again per
   * transaction here (`bind(tx)`), the same binding the sweep and the tenant routes use (jobs/support-session-ports.ts).
   */
  readonly supportSessionPorts: SupportSessionPorts;
  /** The registered platform-job id used as the `withPlatformContext` caller (allowlisted at boot). */
  readonly platformJobId: string;
  /**
   * Runs the onboarding advance pass for one tenant after a write that can make an `auto` step's fact true (a BAA record),
   * so the blocked step settles at once instead of waiting for the next step write or the daily sweep. Runs AFTER the
   * write commits; a failure is logged through `warn`, never thrown. Omitted: the sweep is the only advance.
   */
  readonly advanceOnboarding?: (tenant: {
    tenantAccountId: string;
    organizationId: string;
  }) => Promise<void>;
  readonly warn?: (message: string, context: Record<string, unknown>) => void;
  /**
   * M22's BAA document adapter: a BAA record may link only a signed BAA filed for its own tenant (judged in the write's transaction),
   * and go-live rests on the governing BAA's document. REQUIRED: a backend built without it would judge go-live on the status alone.
   */
  readonly baaDocuments: Pick<OnboardingBaaDocumentPort, "isFiled">;
}

const A = schema.tenantAccount;
const ORG = schema.organizations;
const BAA = schema.platformTenantBaaRecord;
const SS = schema.supportSession;
const SCG = schema.supportConsentGrant;
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const isoReq = (d: Date): string => d.toISOString();

/**
 * Build the exact catalog-conforming payload for the `m34.tenant.*` outbox effects reachable from
 * `applyTransition`'s two production callers (`transitionStatus` → suspend/reactivate/flagAtRisk/
 * resolveAtRisk/suspendFromAtRisk; `offboardTenant` → initiateOffboarding).
 *
 * FIXES A REAL BUG (found while investigating M2's hard half, #205/#103). This used to be a single
 * generic payload (`{tenantAccountId, orgId, legalBusinessName, billingContactEmail}`) gated by a
 * one-item `CATALOG_LIFECYCLE_EVENTS` Set containing only `"m34.tenant.provisioned"` — every OTHER
 * event effect (suspend/reactivate/at_risk/offboard) was silently DROPPED, not published, with no
 * error and no log line. Two independent things made that the only safe-looking choice at the time:
 * the generic payload doesn't conform to those events' real schemas (a non-conformant publish rolls
 * back the whole lifecycle mutation — worse than dropping it), AND the pure kernel emitted
 * `m34.tenant.suspended`, a name no catalog entry has EVER declared (`events-by-m34.ts` names it
 * `suspension_initiated` — fixed alongside this, see lifecycle-effects.ts). So even a correct payload
 * would have been refused outright. Every suspend/offboard tenant-lifecycle transition — including the
 * ones the code comments already claimed happened ("sessions terminated immediately at transition") —
 * has never published anything.
 */
function outboxPayloadFor(
  eventName: string,
  account: schema.TenantAccount,
  event: LifecycleEvent,
  actorMembershipId: string,
  occurredAt: string,
): Record<string, unknown> | null {
  const base = { tenantAccountId: account.id, orgId: account.organizationId };
  switch (eventName) {
    case "m34.tenant.provisioned":
      return {
        ...base,
        legalBusinessName: account.legalBusinessName,
        billingContactEmail: account.billingContactEmail,
      };
    case "m34.tenant.suspension_initiated":
      return {
        ...base,
        reason: event.transitionReason,
        initiatedByMembershipId: actorMembershipId,
        initiatedAt: occurredAt,
      };
    case "m34.tenant.reactivated":
      return {
        ...base,
        reason: event.transitionReason,
        actorMembershipId,
        reactivatedAt: occurredAt,
      };
    case "m34.tenant.at_risk":
      return { ...base, reason: event.transitionReason, actorMembershipId, flaggedAt: occurredAt };
    case "m34.tenant.offboarding_initiated":
      return event.type === "initiateOffboarding"
        ? {
            ...base,
            purpose: event.exportPurpose,
            initiatedByMembershipId: actorMembershipId,
            initiatedAt: occurredAt,
          }
        : null;
    default:
      // `activated` is deliberately not published here: the catalog has no `m34.tenant.activated`, and its mirror
      // `m34.tenant.onboarding_completed` is published by `activateApprovedTenant` with the go-live approval. Also unreached: `final_export_pending`/`retained`/`destruction_pending` — the machine can name
      // these, but no current caller of applyTransition reaches the events that emit them (`activate`
      // fires from the go-live approval (`activateApprovedTenant`) below; `requestFinalExport`/`completeExport`/
      // `scheduleDestruction`/`shred` have no route here at all — see lifecycleEventForStatus below).
      // Scoped out of this fix deliberately (#103/#205 fixed the reachable four: suspend/reactivate/
      // at_risk/offboard); null here means "skip the publish", never "crash the mutation that already
      // committed" — the same posture the dropped-silently bug had, kept for names outside this fix's
      // scope rather than extended to the ones now built.
      return null;
  }
}

export function createDrizzleTenantPlatformBackend(deps: DrizzleTenantPlatformDeps): {
  service: TenantPlatformRouteService;
  /**
   * `onboarding → active` for the two-party go-live, run inside the CALLER's open platform transaction (the wizard's
   * approval): the lifecycle machine, its ledger/effects, and the `m34.tenant.onboarding_completed` event commit or roll
   * back together with the approval. Not a route, and never called by the sweep.
   */
  activateApprovedTenant: WizardActivation;
} {
  /** M22's BAA-document check bound to ONE transaction (the write's own). */
  const boundTo =
    (tx: PlatformTx): BaaDocumentCheck =>
    (ref) =>
      deps.baaDocuments.isFiled(tx as never, ref);

  /**
   * Run `fn` in one audited platform-context tx (the only place cross-tenant rows are read/written). `crossTenant` (default
   * true) is the audit severity: critical when the unit of work reads or writes tenant DATA, warn when it does not.
   */
  const inPlatformCtx = <T>(
    reason: string,
    fn: (tx: PlatformTx) => Promise<T>,
    crossTenant = true,
  ): Promise<T> =>
    withPlatformContext<PlatformTx, T>(
      deps.platformDb,
      { jobId: deps.platformJobId, reason, crossTenant },
      deps.auditBypass,
      fn,
    );

  /** The platform transaction acts for this operator: the row-audit triggers then name the person, not a NULL actor. */
  const actingAs = (tx: PlatformTx, operatorUserId: string) =>
    tx.execute(sql`SELECT set_config('app.user_id', ${operatorUserId}, true)`);

  /** Post-commit, best effort: the same settle the wizard runs after a step write. */
  const settleOnboarding = async (tenant: {
    tenantAccountId: string;
    organizationId: string;
  }): Promise<void> => {
    if (!deps.advanceOnboarding) return;
    try {
      await deps.advanceOnboarding(tenant);
    } catch (error) {
      deps.warn?.("m34.platform BAA register: onboarding advance after write failed", {
        tenantAccountId: tenant.tenantAccountId,
        err: error,
      });
    }
  };

  const toSummary = (
    a: schema.TenantAccount,
    orgSlug: string,
    onboardingProgress: OnboardingProgress | null,
  ): TenantSummaryView => ({
    id: a.id,
    organizationId: a.organizationId,
    orgSlug,
    legalBusinessName: a.legalBusinessName,
    status: a.status,
    planLabel: a.planLabel,
    createdAt: isoReq(a.createdAt),
    updatedAt: isoReq(a.updatedAt),
    onboardingProgress,
  });

  /** Resolve an account by org slug (the platform routes address tenants by slug). */
  async function loadByOrgSlug(
    tx: PlatformTx,
    orgSlug: string,
  ): Promise<{ account: schema.TenantAccount; orgSlug: string }> {
    const [org] = await tx.select().from(ORG).where(eq(ORG.slug, orgSlug)).limit(1);
    if (!org) throw new NotFoundError("tenant"); // non-leaking
    const account = await new TenantAccountRepository(tx).findByOrganizationId(org.id);
    if (!account) throw new NotFoundError("tenant");
    return { account, orgSlug };
  }

  /** retained → destruction_pending: feed the machine the §2.2 guards (retention elapsed, no legal hold). */
  async function destructionEventFor(
    account: schema.TenantAccount,
    reason: string,
  ): Promise<LifecycleEvent> {
    const guards = evaluateDestructionGuards({
      retentionEndsAt: account.retentionEndsAt,
      now: new Date(),
      legalHoldClear: await deps.legalHoldClear(account.organizationId),
    });
    return {
      type: "scheduleDestruction",
      actorKind: "platform_ops",
      transitionReason: reason,
      retentionElapsed: guards.retentionElapsed,
      legalHoldClear: guards.legalHoldClear,
    };
  }

  /** onboarding → active: feed the machine the §2.4.12 / D11 guards read from the tenant's tasks and latest BAA. */
  async function activateEventFor(
    tx: PlatformTx,
    tenantAccountId: string,
    reason: string,
    actorKind: LifecycleActorKind = "platform_ops",
  ): Promise<LifecycleEvent> {
    const onboarding = new OnboardingRepository(tx);
    const [templates, tasks, baaRows] = await Promise.all([
      onboarding.listTemplates(),
      onboarding.listTasksByTenant(tenantAccountId),
      new BaaRegisterRepository(tx).listByTenantAccountId(tenantAccountId),
    ]);
    const governing = pickGoverningBaa(baaRows);
    // The guard rests on the governing BAA's document too: executed with a link that does not verify (another tenant's document, another
    // kind, none) is not an executed BAA.
    const guards = evaluateActivationGuards({
      canonicalTemplateKeys: templates
        .filter((t) => t.isCanonical && !t.isOptional)
        .map((t) => t.key),
      tasks,
      latestBaa: governing
        ? {
            ...governing,
            documentFiled: await governingBaaDocumentFiled(governing, boundTo(tx)),
          }
        : undefined,
      today: new Date(),
    });
    return {
      type: "activate",
      actorKind,
      transitionReason: reason,
      canonicalTasksComplete: guards.canonicalTasksComplete,
      baaExecuted: guards.baaExecuted,
      baaExpiryClearsNinetyDays: guards.baaExpiryClearsNinetyDays,
    };
  }

  /**
   * Run the lifecycle machine + commit the §2.5 in-tx effects (ledger / timestamps / enqueue / outbox /
   * session revocation / M36 alert).
   *
   * `actorMembershipId` — despite `transitionStatus`/`offboardTenant`'s OWN parameter being named
   * `actorUserId` (their §4.1 interface shape, `service.ts`), the route (`tenants.ts` `actorOf()`) has
   * always passed the caller's MEMBERSHIP id there, with a comment explaining exactly this. This
   * function used to `void` the parameter and hardcode `actorMembershipId: null` on the ledger row —
   * fixed alongside the outbox bug below, since both trace back to the same "the plumbing was never
   * finished" cause.
   */
  async function applyTransition(
    tx: PlatformTx,
    account: schema.TenantAccount,
    /** Null for the system actor (the onboarding sweep): the ledger column is nullable. */
    actorMembershipId: string | null,
    actorKind: LifecycleActorKind,
    event: LifecycleEvent,
  ): Promise<schema.TenantAccount> {
    // The caller decided `event` from the status it read, maybe before waiting on a lock. Lock the row and refuse if
    // another transition (e.g. the go-live approval) committed in between, so a stale status never overwrites a fresh one.
    const [current] = await tx
      .select()
      .from(A)
      .where(eq(A.id, account.id))
      .limit(1)
      .for("no key update");
    if (!current || current.status !== account.status) {
      throw new ChartWardenError(
        "TENANT_STATUS_CHANGED",
        "the tenant's status changed while this request was waiting; reload and retry",
        409,
      );
    }
    const repo = new TenantAccountRepository(tx);
    const res = transitionTenant(account.status, event);

    // 1) status patch (status + any set_timestamp / retention effects)
    const patch: Parameters<TenantAccountRepository["updateStatus"]>[1] = {
      status: res.to as schema.TenantAccount["status"],
    };
    for (const eff of res.effects) {
      if (eff.kind === "set_timestamp") patch[eff.field] = new Date();
      // completeExport: the final export is done, so the §2.5 r6 retention window opens now.
      if (eff.kind === "set_retention_window")
        patch.retentionEndsAt = retentionEndsAtFrom(new Date());
    }
    const updated = await repo.updateStatus(account.id, patch);

    // 2) the always-present §2.4.1 status-event ledger row
    await repo.appendStatusEvent({
      tenantAccountId: account.id,
      organizationId: account.organizationId,
      fromStatus: res.from as schema.TenantAccount["status"],
      toStatus: res.to as schema.TenantAccount["status"],
      transitionReason: event.transitionReason,
      actorMembershipId,
      actorKind,
      // `notRun` names machine effects with no runner here (welcome email, M4 requestDestruction, ...), so the
      // ledger never claims an effect happened that was dropped.
      sideEffectsRecorded: partitionEffects(res.effects),
    });

    // 3) enqueue worker jobs + 4) emit catalog outbox + 5) session revocation + 6) M36 alert, same tx
    await runSideEffects(tx, updated, event, actorMembershipId, res.effects);
    return updated;
  }

  async function runSideEffects(
    tx: PlatformTx,
    account: schema.TenantAccount,
    event: LifecycleEvent,
    actorMembershipId: string | null,
    effects: ReadonlyArray<LifecycleSideEffect>,
  ): Promise<void> {
    const occurredAt = new Date().toISOString();
    for (const eff of effects) {
      if (eff.kind === "queue_job") {
        const queue = eff.job === "tenant.provision" ? "tenant.provision" : "tenant.shred";
        if (eff.job === "tenant.provision" || eff.job === "tenant.shred") {
          await deps.enqueue.enqueue(queue, account.id, { tenantAccountId: account.id });
        }
        // tenant.shred_eligibility_check is a scheduled cron job, not a request-thread enqueue.
      } else if (eff.kind === "outbox") {
        // An empty id would fail the catalog's id schema and roll back loudly: no system-actor path reaches an event that needs one.
        const payload = outboxPayloadFor(
          eff.event,
          account,
          event,
          actorMembershipId ?? "",
          occurredAt,
        );
        if (payload) {
          await deps.outbox.publish(tx, {
            eventName: eff.event,
            organizationId: account.organizationId,
            aggregateKind: "tenant_account",
            aggregateId: account.id,
            payload,
          });
        }
      } else if (eff.kind === "session_cascade") {
        // Sessions ALREADY bound to this org, revoked immediately — `session` is NON_ORG_SCOPED
        // (migration 0001), so this needs no RLS context beyond the platform tx it already runs in.
        // Deliberately just this — it does NOT also call M2's organization-lifecycle writer (a SEPARATE
        // platform-ops action, per the M35 spec's own worked example naming M2's admin route, not this
        // one); a platform-ops actor who wants both suspends the tenant here AND the org there.
        await tx
          .delete(schema.sessions)
          .where(eq(schema.sessions.activeOrganizationId, account.organizationId));
      } else if (eff.kind === "alert") {
        await deps.lifecycleAlerts.emit(account.organizationId, {
          eventType: eff.alertKey,
          payload: {
            tenantAccountId: account.id,
            reason: event.transitionReason,
            actorMembershipId,
          },
          severity: eff.audience.includes("platform_security_owner") ? "critical" : "warn",
          correlationId: `m34-lifecycle-${account.id}-${occurredAt}`,
        });
      }
    }
  }

  /** The per-tx `SupportSessionServiceDeps` (tx-bound repo + the shared audit / outbox / alert / member ports). */
  const supportDeps = (tx: PlatformTx): SupportSessionServiceDeps =>
    deps.supportSessionPorts.bind(tx);

  const service: TenantPlatformRouteService = {
    // ── tenants (live cross-tenant reads under withPlatformContext) ──
    async listTenants(filter, cursor, limit): Promise<CursorPage<TenantSummaryView>> {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list tenants", async (tx) => {
        const rows = await tx
          .select({ account: A, slug: ORG.slug })
          .from(A)
          .innerJoin(ORG, eq(A.organizationId, ORG.id))
          .orderBy(desc(A.createdAt), desc(A.id));
        const views = rows
          .map((r) => toSummary(r.account, r.slug, null))
          .filter((v) => (filter.status ? v.status === filter.status : true))
          .filter((v) => (filter.planLabel ? v.planLabel === filter.planLabel : true))
          .filter((v) => (filter.createdAfter ? v.createdAt > filter.createdAfter : true))
          .filter((v) =>
            filter.search
              ? v.legalBusinessName.toLowerCase().includes(filter.search.toLowerCase())
              : true,
          );
        const page = paginate(PLATFORM_CURSOR_SCOPE, views, cursor, limit);
        // Progress is read for the tenants on THIS page only (three queries, never three per tenant), after the filter and the cut.
        const progress = await readOnboardingProgress(
          tx,
          page.items.map((v) => ({ id: v.id, status: v.status })),
        );
        return {
          ...page,
          items: page.items.map((v) => ({ ...v, onboardingProgress: progress.get(v.id) ?? null })),
        };
      });
    },

    // `crossTenant` is FALSE deliberately (the partition-rotation precedent: the flag asks whether the work reads or writes
    // tenant DATA, not whether it runs on the platform login). The probe selects one id from `organization` or
    // `organization_slug_alias` and returns a boolean: no organization row, name or id leaves the function, and the label
    // arrives from a form on every settled keystroke. Critical severity would bury the real support-session and shred
    // bypasses under routine form traffic. The audit row is still written (warn, fail-closed, reason names the check).
    async isTenantSlugTaken(slug): Promise<boolean> {
      return inPlatformCtx(
        "platform-ops tenant slug availability",
        (tx) => isTenantSlugTaken(tx, slug),
        false,
      );
    },

    async getTenantOverview(orgSlug): Promise<TenantOverview> {
      return inPlatformCtx("platform-ops tenant overview", async (tx) => {
        const { account, orgSlug: slug } = await loadByOrgSlug(tx, orgSlug);
        const accRepo = new TenantAccountRepository(tx);
        const krRepo = new TenantKeyRingRepository(tx);

        const [event] = await accRepo.listStatusEvents(account.id, { limit: 1 });
        const keyRing = await krRepo.findByTenantAccountId(account.id);
        const progress =
          (await readOnboardingProgress(tx, [{ id: account.id, status: account.status }])).get(
            account.id,
          ) ?? null;
        const baaRows = await new BaaRegisterRepository(tx).listByTenantAccountId(account.id);
        const latestBaa = baaRows[0] ?? null;
        const sessions = await tx
          .select()
          .from(SS)
          .innerJoin(SCG, eq(SS.supportConsentGrantId, SCG.id))
          .where(and(eq(SCG.tenantAccountId, account.id)));
        const activeSessions = sessions.filter((s) => s.support_session.closedAt === null).length;
        const grants = await new SupportRepository(tx).listActiveConsentGrants(account.id);

        return {
          ...toSummary(account, slug, progress),
          latestStatusEvent: event
            ? {
                id: event.id,
                toStatus: event.toStatus,
                occurredAt: isoReq(event.occurredAt),
                reason: event.transitionReason,
              }
            : null,
          keyRing: keyRing
            ? {
                currentDekVersion: keyRing.currentDekVersion,
                dekLastRotatedAt: iso(keyRing.dekLastRotatedAt),
                destroyedAt: iso(keyRing.destroyedAt),
              }
            : null,
          // Judged over the gating steps in the wizard's order, like the progress above: it used to count every task row
          // (retired history included) and name whichever pending row the database returned first.
          onboarding: {
            totalTasks: progress?.totalCount ?? 0,
            doneTasks: progress?.doneCount ?? 0,
            currentStep: progress?.currentStepKey ?? null,
          },
          baa: latestBaa
            ? { status: latestBaa.baaStatus, expiresOn: dateOnly(latestBaa.expiresOn) }
            : null,
          activeGrants: grants.length,
          activeSessions,
        };
      });
    },

    // ── tenants: command methods (lifecycle machine + ledger + enqueue + outbox, one tx) ──
    async provisionTenant(actorMembershipId, args: ProvisionTenantArgs) {
      return inPlatformCtx("platform-ops provision tenant", async (tx) => {
        const tenantAccountId = args.signupIntentId ?? randomUUID();
        const organizationId = tenantAccountId;
        const accounts = new TenantAccountRepository(tx);
        const existing = await accounts.findById(tenantAccountId);

        try {
          await deps.organizations.ensure({
            organizationId,
            tenantAccountId,
            legalBusinessName: args.legalBusinessName,
            ...(args.slug !== undefined ? { slug: args.slug } : {}),
          });
        } catch (err) {
          // 23505 = the slug is, or once was, another organization's (never reused); 23514 = the DB's own slug rule.
          const code =
            (err as { code?: string; cause?: { code?: string } }).code ??
            (err as { cause?: { code?: string } }).cause?.code;
          if (args.slug !== undefined && (code === "23505" || code === "23514")) {
            throw new ChartWardenError(
              "TENANT_SLUG_UNAVAILABLE",
              "that slug is taken or was used by another organization (an earlier failed provisioning attempt can also hold it)",
              409,
            );
          }
          throw err;
        }

        if (!existing) {
          await accounts.create({
            id: tenantAccountId,
            organizationId,
            status: "provisioning",
            planLabel: args.planLabel,
            legalBusinessName: args.legalBusinessName,
            billingContactEmail: args.billingContactEmail,
            breachNotificationEmail: args.breachNotificationContactEmail,
            createdByMembershipId: actorMembershipId,
          });
          await accounts.appendStatusEvent({
            tenantAccountId,
            organizationId,
            fromStatus: "signup_intent",
            toStatus: "provisioning",
            transitionReason: "platform operator requested tenant provisioning",
            actorMembershipId,
            actorKind: "platform_ops",
            sideEffectsRecorded: {
              queue: "tenant.provision",
              ...(args.slug !== undefined ? { slug: args.slug } : {}),
            },
          });
        } else if (existing.status !== "provisioning") {
          throw new ChartWardenError(
            "ILLEGAL_TENANT_TRANSITION",
            `tenant cannot provision from '${existing.status}'`,
            409,
          );
        }

        if (args.signupIntentId) {
          const intentRepo = new SignupIntentRepository(tx);
          const intent = await intentRepo.findIntentById(args.signupIntentId);
          if (intent) {
            await intentRepo.updateIntent(intent.id, {
              intentStatus: "qualified",
              processedAt: deps.supportSessionPorts.now(),
              tenantAccountId,
            });
          }
        }

        const provisionJob = {
          tenantAccountId,
          organizationId,
          legalBusinessName: args.legalBusinessName,
          billingContactEmail: args.billingContactEmail,
          firstAdminEmail: args.firstAdminEmail,
          firstAdminFullName: args.firstAdminFullName,
          actorMembershipId,
          transitionReason: "platform operator requested tenant provisioning",
        };
        const { jobId } = await deps.enqueue.enqueue(
          "tenant.provision",
          tenantAccountId,
          provisionJob,
        );
        await deps.outbox.publish(tx, {
          eventName: "m34.tenant.provision_started",
          organizationId,
          aggregateKind: "tenant_account",
          aggregateId: tenantAccountId,
          payload: provisionJob,
        });
        return { tenantAccountId, jobId };
      });
    },

    async transitionStatus(orgSlug, actorUserId, args: StatusTransitionArgs) {
      return inPlatformCtx("platform-ops transition tenant status", async (tx) => {
        const { account } = await loadByOrgSlug(tx, orgSlug);
        if (account.status === "onboarding" && args.toStatus === "active") {
          // Going live is two-party: the compliance officer attests, a platform operator approves. One operator
          // activating by hand would bypass the officer's attestation, so this edge has no direct path.
          throw new ChartWardenError(
            "GO_LIVE_TWO_PARTY_REQUIRED",
            "a tenant goes live through the compliance officer's attestation and a platform approval (POST /api/v1/platform/tenants/:orgSlug/go-live/approve), not a status change",
            409,
          );
        }
        // Leaving provisioning/onboarding waits for in-flight operator onboarding-data writes (see tenant-onboarding-lock.ts).
        if (ONBOARDING_WRITABLE_STATUSES.has(account.status)) {
          await lockTenantOnboardingExclusive(tx, account.organizationId);
        }
        const event =
          account.status === "retained" && args.toStatus === "destruction_pending"
            ? await destructionEventFor(account, args.transitionReason)
            : lifecycleEventForStatus(account.status, args.toStatus, args.transitionReason);
        const updated = await applyTransition(tx, account, actorUserId, "platform_ops", event);
        return { tenantAccountId: updated.id, status: updated.status };
      });
    },

    async offboardTenant(orgSlug, actorUserId, args) {
      return inPlatformCtx("platform-ops offboard tenant", async (tx) => {
        const { account } = await loadByOrgSlug(tx, orgSlug);
        const purpose = args.exportPurpose === "baa_termination" ? "baa_termination" : "migration";
        const updated = await applyTransition(tx, account, actorUserId, "platform_ops", {
          type: "initiateOffboarding",
          actorKind: "platform_ops",
          transitionReason: args.transitionReason,
          exportPurpose: purpose,
        });
        return { tenantAccountId: updated.id, status: updated.status };
      });
    },

    async requestShred(orgSlug, actorMembershipId, args) {
      return inPlatformCtx("platform-ops request tenant shred", async (tx) => {
        const { account } = await loadByOrgSlug(tx, orgSlug);
        if (account.status !== "destruction_pending") {
          throw new ChartWardenError(
            "ILLEGAL_TENANT_TRANSITION",
            "shred requires status='destruction_pending'",
            409,
          );
        }
        // Refuse before queueing: a failed job would block this certificate id. The worker asks again.
        try {
          assertTenantShredEraserSetReady();
        } catch (error) {
          // On the base pool, so it commits although this transaction rolls back with the refusal.
          const request = getRequestContext();
          await audit(
            deps.platformDb,
            {
              organizationId: account.organizationId,
              userId: request?.userId || null,
              actorKind: "user",
              actorRole: "platform_ops",
              correlationId: request?.correlationId ?? randomUUID(),
            },
            {
              eventType: "data.destruction_blocked",
              resourceKind: "destruction_certificate",
              resourceId: args.destructionCertificateId,
              outcome: "failure",
              severity: "critical",
              context: { actorMembershipId, reasonCode: "eraser_set_not_ready" },
            },
          );
          throw error;
        }
        // SAFETY: never destroy ciphertext here. Enqueue the tenant.shred worker (which calls the
        // m34_destroy_tenant_key_ring SECURITY DEFINER fn via M4's destruction-cert registry).
        const { jobId } = await deps.enqueue.enqueue(
          "tenant.shred",
          `${account.id}+${args.destructionCertificateId}`,
          {
            tenantAccountId: account.id,
            orgId: account.organizationId,
            destructionCertId: args.destructionCertificateId,
            actorMembershipId,
            transitionReason: args.transitionReason,
          },
        );
        return { tenantAccountId: account.id, jobId };
      });
    },

    async requestDekRotate(orgSlug, actorMembershipId, args) {
      return inPlatformCtx("platform-ops request DEK rotate", async (tx) => {
        const { account } = await loadByOrgSlug(tx, orgSlug);
        const keyRing = await new TenantKeyRingRepository(tx).findByTenantAccountId(account.id);
        if (!keyRing || keyRing.destroyedAt || !keyRing.currentDekKekWrappedCiphertext) {
          throw new ChartWardenError(
            "TENANT_KEY_UNAVAILABLE",
            "tenant key ring is unavailable",
            409,
          );
        }
        const current = /^v(\d+)$/.exec(keyRing.currentDekVersion)?.[1];
        if (!current) throw new Error("malformed tenant DEK version");
        const targetVersion = `v${Number.parseInt(current, 10) + 1}`;
        const { jobId } = await deps.enqueue.enqueue(
          "tenant.dek_rotate",
          `${account.id}+${targetVersion}`,
          { orgId: account.organizationId, actorMembershipId, targetVersion },
        );
        return { tenantAccountId: account.id, jobId };
      });
    },

    async getProvisionStatus(orgSlug) {
      const { account } = await inPlatformCtx("platform-ops read provision status", (tx) =>
        loadByOrgSlug(tx, orgSlug),
      );
      return {
        tenantAccountId: account.id,
        orgSlug,
        tenantStatus: account.status,
        job: await deps.provisionJobs.status(account.id),
      };
    },

    async retryProvision(orgSlug) {
      const { account } = await inPlatformCtx("platform-ops retry tenant provision", (tx) =>
        loadByOrgSlug(tx, orgSlug),
      );
      if (account.status !== "provisioning") {
        throw new ChartWardenError(
          "PROVISION_NOT_RETRYABLE",
          `only a tenant in 'provisioning' can be retried; this one is '${account.status}'`,
          409,
        );
      }
      const result = await deps.provisionJobs.retry(account.id);
      if (result === "missing") {
        throw new ChartWardenError(
          "PROVISION_JOB_MISSING",
          "no provisioning job exists for this tenant; it was never enqueued or has been cleared",
          409,
        );
      }
      if (result === "not_failed") {
        const { state } = await deps.provisionJobs.status(account.id);
        throw new ChartWardenError(
          "PROVISION_JOB_NOT_FAILED",
          `the provisioning job is '${state}', not failed — nothing to retry`,
          409,
        );
      }
      return { tenantAccountId: account.id, state: "queued" };
    },

    // ── tenant-invitations ──
    async listInvitations(filter, cursor, limit) {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list invitations", async (tx) => {
        const rows = await tx
          .select()
          .from(schema.tenantInvitation)
          .where(
            filter.tenantAccountId
              ? eq(schema.tenantInvitation.tenantAccountId, filter.tenantAccountId)
              : undefined,
          )
          .orderBy(desc(schema.tenantInvitation.issuedAt), desc(schema.tenantInvitation.id));
        const views = rows
          .filter((i) => (filter.status ? i.status === filter.status : true))
          .map((i) => ({
            id: i.id,
            tenantAccountId: i.tenantAccountId,
            firstAdminEmail: i.inviteeEmail,
            status: i.status,
            issuedAt: isoReq(i.issuedAt),
            expiresAt: iso(i.expiresAt),
            createdAt: isoReq(i.issuedAt),
          }));
        const p = paginate(PLATFORM_CURSOR_SCOPE, views, cursor, limit);
        return { ...p, items: p.items.map(({ createdAt: _c, ...i }) => i) };
      });
    },

    async issueInvitation(actorMembershipId, args) {
      return inPlatformCtx("platform-ops issue invitation", async (tx) => {
        const { account } = await loadByOrgSlug(tx, args.orgSlug);
        if (!canInviteFirstAdmin(account.status)) {
          throw new ChartWardenError(
            "TENANT_NOT_INVITABLE",
            `a first-admin invitation cannot be issued while the tenant is '${account.status}'`,
            409,
          );
        }
        const repo = new TenantAccountRepository(tx);
        const email = args.firstAdminEmail.trim();
        const existing = await repo.listInvitations(account.id);
        // A resend replaces the earlier pending link for this address: only the newest token may be redeemed.
        for (const invite of existing) {
          if (
            invite.status === "pending" &&
            invite.inviteeEmail.toLowerCase() === email.toLowerCase()
          ) {
            await repo.updateInvitationStatus(invite.id, { status: "revoked" });
          }
        }
        const inviteeFullName =
          existing.find((i) => i.inviteeEmail.toLowerCase() === email.toLowerCase())
            ?.inviteeFullName ?? email;
        const expiresAt = new Date(
          Date.now() + (args.expiresInDays ?? FIRST_ADMIN_INVITATION_TTL_DAYS) * 86_400_000,
        );
        const { tokenHash, invitationUrl } = mintInvitationToken(
          await acceptBaseUrlForOrg(deps.invitationDelivery, account.organizationId),
        );
        // Insert, then send, in one transaction: a failed send rolls the new row back and leaves the old link intact.
        // Known window: a commit failure AFTER a successful send leaves an emailed link with no row (the old link stays
        // valid, so the invitee can ask again); the HTTP call also holds a platform connection while it runs.
        const row = await repo.createInvitation({
          tenantAccountId: account.id,
          organizationId: account.organizationId,
          inviteeEmail: email,
          inviteeFullName,
          inviterMembershipId: actorMembershipId,
          tokenHash,
          status: "pending",
          expiresAt,
        });
        await deps.invitationDelivery.send({
          to: email,
          inviteeFullName,
          invitationUrl,
          expiresAt,
        });
        return {
          id: row.id,
          tenantAccountId: row.tenantAccountId,
          firstAdminEmail: row.inviteeEmail,
          status: row.status,
          issuedAt: isoReq(row.issuedAt),
          expiresAt: iso(row.expiresAt),
        };
      });
    },

    async revokeInvitation(invitationId) {
      return inPlatformCtx("platform-ops revoke invitation", async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.tenantInvitation)
          .where(eq(schema.tenantInvitation.id, invitationId))
          .limit(1);
        if (!existing) throw new NotFoundError("tenant invitation");
        await new TenantAccountRepository(tx).updateInvitationStatus(invitationId, {
          status: "revoked",
        });
        return { id: invitationId, status: "revoked" as const };
      });
    },

    // ── key-ring (§3.5 metadata-only; ciphertext NEVER projected) ──
    async getKeyRingMetadata(orgSlug): Promise<KeyRingMetadataView> {
      return inPlatformCtx("platform-ops key-ring metadata", async (tx) => {
        const { account } = await loadByOrgSlug(tx, orgSlug);
        const kr = await new TenantKeyRingRepository(tx).findByTenantAccountId(account.id);
        if (!kr) throw new NotFoundError("tenant key ring");
        const prior = Array.isArray(kr.priorDekVersions) ? kr.priorDekVersions.length : 0;
        return {
          id: kr.id,
          tenantAccountId: kr.tenantAccountId,
          currentDekVersion: kr.currentDekVersion,
          currentDekKekId: kr.currentDekKekId ?? "",
          priorDekVersionCount: prior,
          dekCreatedAt: isoReq(kr.dekCreatedAt ?? account.createdAt),
          dekLastRotatedAt: iso(kr.dekLastRotatedAt),
          destroyedAt: iso(kr.destroyedAt),
          destructionCertificateId: kr.destructionCertificateId ?? null,
        };
      });
    },

    // ── onboarding-templates (platform-shared catalog) ──
    async listOnboardingTemplates(cursor, limit): Promise<CursorPage<OnboardingTemplateView>> {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list onboarding templates", async (tx) => {
        const rows = await new OnboardingRepository(tx).listTemplates();
        const views = rows.map((t) => ({
          id: t.key,
          key: t.key,
          title: t.displayLabel,
          canonicalOrder: t.canonicalOrder,
          isCanonical: t.isCanonical,
          createdAt: isoReq(t.createdAt),
        }));
        // catalog is small + canonical-ordered; sort DESC by (createdAt,id) for keyset.
        const sorted = [...views].sort((a, b) =>
          a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1,
        );
        return paginate(PLATFORM_CURSOR_SCOPE, sorted, cursor, limit);
      });
    },

    async upsertOnboardingTemplate(actorUserId, args): Promise<OnboardingTemplateView> {
      return inPlatformCtx("platform-ops upsert onboarding template", async (tx) => {
        // Names the operator for any trigger that reads app.user_id. This table's own trigger (the org-less baseline) does not: it records
        // the change as a system row with no actor, so the operator is named by the explicit audit event below, which is the record.
        await actingAs(tx, actorUserId);
        const T = schema.onboardingTaskTemplate;
        // A step becomes canonical (gating go-live for every tenant) only by migration: this upsert never promotes one, so the row below
        // is always written non-canonical and its UPDATE never touches `is_canonical`.
        if (args.isCanonical) throw canonicalTemplateConflict(args.key);
        // Refused before any write (a typed 409, whatever the carrier's grants); `setWhere` below holds the same rule under a race.
        const [existing] = await tx
          .select({ isCanonical: T.isCanonical })
          .from(T)
          .where(eq(T.key, args.key))
          .limit(1);
        if (existing?.isCanonical) throw canonicalTemplateConflict(args.key);
        const [row] = await tx
          .insert(T)
          .values({
            key: args.key,
            displayLabel: args.title,
            description: args.description ?? "",
            canonicalOrder: args.canonicalOrder,
            // The route DTO does not carry requiredRole / defaultDueDays — default on first insert
            // (preserved on update: the onConflictDoUpdate set below intentionally omits them).
            requiredRole: "platform_ops",
            defaultDueDaysAfterProvisioning: 0,
            isCanonical: false,
          })
          .onConflictDoUpdate({
            target: T.key,
            set: {
              displayLabel: args.title,
              description: args.description ?? "",
              canonicalOrder: args.canonicalOrder,
            },
            // A canonical template is migration-owned: the route never overwrites it (nor flips it non-canonical).
            setWhere: eq(T.isCanonical, false),
          })
          .returning();
        if (!row) throw canonicalTemplateConflict(args.key);
        // The audit row that says WHO changed the step every tenant's wizard shows, and why. Platform-wide (no tenant), so it goes through
        // the platform writer; the title and order are the catalog's own words, never a patient's.
        await auditPlatformEvent(tx, {
          eventType: ONBOARDING_TEMPLATE_UPSERTED_EVENT,
          resourceKind: "onboarding_task_template",
          outcome: "success",
          severity: "warn",
          correlationId: `m34-onboarding-template:${args.key}:${randomUUID()}`,
          context: {
            operatorUserId: actorUserId,
            operatorMembershipId: args.operatorMembershipId,
            reason: args.reason,
            templateKey: row.key,
            title: row.displayLabel,
            canonicalOrder: row.canonicalOrder,
          },
        });
        return {
          id: row.key,
          key: row.key,
          title: row.displayLabel,
          canonicalOrder: row.canonicalOrder,
          isCanonical: row.isCanonical,
          createdAt: isoReq(row.createdAt),
        };
      });
    },

    // ── support sessions (§7.4; F01/D8/D16) ──
    async listSessions(filter, cursor, limit): Promise<CursorPage<SupportSessionView>> {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list support sessions", async (tx) => {
        const size = pageSizeOf(limit);
        const anchor = decodeKeyset(PLATFORM_CURSOR_SCOPE, cursor);
        const now = deps.supportSessionPorts.now();
        const statusWhere =
          filter.status === "open"
            ? and(isNull(SS.closedAt), gt(SS.expiresAt, now))
            : filter.status === "expired"
              ? and(isNull(SS.closedAt), lte(SS.expiresAt, now))
              : filter.status === "closed"
                ? isNotNull(SS.closedAt)
                : undefined;
        const cursorWhere = anchor
          ? or(
              lt(SS.startedAt, new Date(anchor.createdAt)),
              and(eq(SS.startedAt, new Date(anchor.createdAt)), lt(SS.id, anchor.id)),
            )
          : undefined;
        const rows = await tx
          .select({ s: SS, grant: SCG })
          .from(SS)
          .innerJoin(SCG, eq(SS.supportConsentGrantId, SCG.id))
          .where(
            and(
              filter.tenantAccountId ? eq(SCG.tenantAccountId, filter.tenantAccountId) : undefined,
              statusWhere,
              cursorWhere,
            ),
          )
          .orderBy(desc(SS.startedAt), desc(SS.id))
          .limit(size + 1);
        const views: SupportSessionView[] = rows
          .slice(0, size)
          .map((r) => sessionView(r.s, r.grant, now));
        const withCursor = views.map((v) => ({ ...v, createdAt: v.startedAt }));
        const last = withCursor.at(-1);
        const hasMore = rows.length > size;
        return {
          items: withCursor.map(({ createdAt: _c, ...v }) => v),
          hasMore,
          nextCursor: hasMore && last ? encodeKeyset(PLATFORM_CURSOR_SCOPE, last) : null,
        };
      });
    },

    async listSessionEvents(
      sessionId,
      cursor,
      limit,
    ): Promise<CursorPage<SupportSessionEventView>> {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list support session events", async (tx) => {
        const session = await new SupportRepository(tx).findSessionById(sessionId);
        if (!session) throw new NotFoundError("support session");
        const size = pageSizeOf(limit);
        const anchor = decodeKeyset(PLATFORM_CURSOR_SCOPE, cursor);
        const rows = await new SupportRepository(tx).listSessionEvents(sessionId, {
          limit: size + 1,
          organizationId: session.organizationId,
          ...(anchor ? { cursor: { occurredAt: new Date(anchor.createdAt), id: anchor.id } } : {}),
        });
        const views = rows.slice(0, size).map((e) => ({
          id: e.id,
          supportSessionId: e.supportSessionId,
          eventKind: e.eventKind,
          resourceKind: e.resourceKind ?? null,
          resourceId: e.resourceId ?? null,
          occurredAt: isoReq(e.occurredAt),
          actorIp: e.actorIp ?? null,
          createdAt: isoReq(e.occurredAt),
        }));
        const last = views.at(-1);
        const hasMore = rows.length > size;
        return {
          items: views.map(({ createdAt: _c, ...v }) => v),
          hasMore,
          nextCursor: hasMore && last ? encodeKeyset(PLATFORM_CURSOR_SCOPE, last) : null,
        };
      });
    },

    // Slice 7: the grants an operator may start a session against (the Start picker; a help request's grant). Filtered in SQL; a
    // tenant holds few grants, so the page is cut in memory like the session list's (ponytail: move the keyset into SQL when one
    // tenant's grants outgrow a page of work for the operators' console).
    async listConsentGrants(
      filter,
      cursor,
      limit,
    ): Promise<CursorPage<PlatformSupportConsentGrantView>> {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list support consent grants", async (tx) => {
        const now = deps.supportSessionPorts.now();
        const active = sql`(${SCG.revokedAt} IS NULL AND ${SCG.expiresAt} > ${now.toISOString()}::timestamptz)`;
        const rows = await tx
          .select()
          .from(SCG)
          .where(
            and(
              filter.tenantAccountId ? eq(SCG.tenantAccountId, filter.tenantAccountId) : undefined,
              filter.active === undefined ? undefined : filter.active ? active : not(active),
            ),
          )
          .orderBy(desc(SCG.issuedAt), desc(SCG.id));
        // Never the grantor and never the patients in scope: an operator needs the window, the scope and the state.
        const views = rows.map((g) => ({
          id: g.id,
          tenantAccountId: g.tenantAccountId,
          scope: g.scope,
          issuedAt: isoReq(g.issuedAt),
          expiresAt: isoReq(g.expiresAt),
          revokedAt: iso(g.revokedAt),
          active: g.revokedAt === null && g.expiresAt.getTime() > now.getTime(),
          createdAt: isoReq(g.issuedAt),
        }));
        const p = paginate(PLATFORM_CURSOR_SCOPE, views, cursor, limit);
        return { ...p, items: p.items.map(({ createdAt: _c, ...v }) => v) };
      });
    },

    async startSession(args: StartSupportSessionArgs) {
      return inPlatformCtx("platform-ops start support session", async (tx) => {
        // The pure §7.4 service enforces the active-grant + D16 distinct-actor invariants and writes the session (in the GRANT's
        // organization: the tenant's, never the operator's) + opening ledger event + critical audit + outbox + grantor alert
        // through the tx-bound ports.
        const res = await startSupportSession(supportDeps(tx), {
          supportConsentGrantId: args.supportConsentGrantId,
          actorMembershipId: args.actorMembershipId,
          actorUserId: args.actorUserId,
          actorIp: args.actorIp,
        });
        return { sessionId: res.sessionId, expiresAt: isoReq(res.expiresAt) };
      });
    },

    async elevateSession(args: ElevateSupportSessionArgs) {
      return inPlatformCtx("platform-ops elevate support session", async (tx) => {
        const res = await elevateSupportSession(supportDeps(tx), {
          supportSessionId: args.supportSessionId,
          actorMembershipId: args.actorMembershipId,
          actorIp: args.actorIp,
        });
        return { elevationExpiresAt: isoReq(res.elevationExpiresAt) };
      });
    },

    async closeSession(args: CloseSupportSessionArgs) {
      return inPlatformCtx("platform-ops close support session", async (tx) => {
        // The real manual close: stamp, `session.close` ledger row, critical audit, outbox and the grantor alert.
        const res = await closeSupportSession(supportDeps(tx), {
          supportSessionId: args.supportSessionId,
          actorMembershipId: args.actorMembershipId,
          actorIp: args.actorIp,
        });
        return { sessionId: res.sessionId, closeReason: res.closeReason };
      });
    },

    // ── signup intents (§4.1; F02 / ADR-0010 — org-less, withPlatformContext) ──
    async listSignupIntents(filter, cursor, limit): Promise<CursorPage<SignupIntentView>> {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list signup intents", async (tx) => {
        const rows = await new SignupIntentRepository(tx).listIntents();
        const views = rows
          .filter((i) => (filter.status ? i.intentStatus === filter.status : true))
          .filter((i) => (filter.source ? i.source === filter.source : true))
          .map((i) => ({
            id: i.id,
            contactEmail: i.contactEmail,
            legalBusinessName: i.legalBusinessName,
            intendedFirstAdminEmail: i.intendedFirstAdminEmail,
            intentStatus: i.intentStatus,
            source: i.source,
            rejectionReason: i.rejectionReason ?? null,
            receivedAt: isoReq(i.receivedAt),
            processedAt: iso(i.processedAt),
            tenantAccountId: i.tenantAccountId ?? null,
            createdAt: isoReq(i.receivedAt),
          }));
        const p = paginate(PLATFORM_CURSOR_SCOPE, views, cursor, limit);
        return { ...p, items: p.items.map(({ createdAt: _c, ...v }) => v) };
      });
    },

    async qualifyIntent(intentId, actorMembershipId, args) {
      return inPlatformCtx("platform-ops qualify signup intent", async (tx) => {
        const repo = new SignupIntentRepository(tx);
        const intent = await repo.findIntentById(intentId);
        if (!intent) throw new NotFoundError("signup intent");
        if (intent.intentStatus !== "new") {
          throw new ChartWardenError(
            "ILLEGAL_INTENT_TRANSITION",
            `intent cannot qualify from '${intent.intentStatus}'`,
            409,
          );
        }
        const tenantAccountId = intentId;
        const organizationId = intentId;
        await deps.organizations.ensure({
          organizationId,
          tenantAccountId,
          legalBusinessName: intent.legalBusinessName,
        });
        await new TenantAccountRepository(tx).create({
          id: tenantAccountId,
          organizationId,
          status: "provisioning",
          planLabel: args.planLabel,
          legalBusinessName: intent.legalBusinessName,
          billingContactEmail: intent.contactEmail,
          breachNotificationEmail: intent.contactEmail,
          createdByMembershipId: actorMembershipId,
        });
        await new TenantAccountRepository(tx).appendStatusEvent({
          tenantAccountId,
          organizationId,
          fromStatus: "signup_intent",
          toStatus: "provisioning",
          transitionReason: "platform operator qualified signup intent",
          actorMembershipId,
          actorKind: "platform_ops",
          sideEffectsRecorded: { queue: "tenant.provision" },
        });
        await repo.updateIntent(intentId, {
          intentStatus: "qualified",
          processedAt: deps.supportSessionPorts.now(),
          tenantAccountId,
        });
        const provisionJob = {
          tenantAccountId,
          organizationId,
          legalBusinessName: intent.legalBusinessName,
          billingContactEmail: intent.contactEmail,
          firstAdminEmail: intent.intendedFirstAdminEmail,
          firstAdminFullName: args.firstAdminFullName,
          actorMembershipId,
          transitionReason: "platform operator qualified signup intent",
        };
        const { jobId } = await deps.enqueue.enqueue("tenant.provision", intentId, provisionJob);
        await deps.outbox.publish(tx, {
          eventName: "m34.tenant.provision_started",
          organizationId,
          aggregateKind: "tenant_account",
          aggregateId: tenantAccountId,
          payload: provisionJob,
        });
        return { intentId, intentStatus: "qualified", jobId };
      });
    },

    async rejectIntent(intentId, actorUserId, args) {
      return inPlatformCtx("platform-ops reject signup intent", async (tx) => {
        const repo = new SignupIntentRepository(tx);
        const intent = await repo.findIntentById(intentId);
        if (!intent) throw new NotFoundError("signup intent");
        if (intent.intentStatus !== "new") {
          throw new ChartWardenError(
            "ILLEGAL_INTENT_TRANSITION",
            `intent cannot reject from '${intent.intentStatus}'`,
            409,
          );
        }
        await repo.updateIntent(intentId, {
          intentStatus: "rejected",
          rejectionReason: args.rejectionReason,
          processedAt: deps.supportSessionPorts.now(),
        });
        void actorUserId;
        return { intentId, intentStatus: "rejected" };
      });
    },

    // ── platform-tenant BAA register (§3.8 / D11) ──
    async listBaaRecords(filter, cursor, limit): Promise<CursorPage<BaaRegisterListItem>> {
      // judged before the platform context is entered: a bad cursor opens no platform transaction and writes no bypass audit row
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list BAA records", async (tx) => {
        const rows = await tx.select().from(BAA).orderBy(desc(BAA.executedOn), desc(BAA.id));
        const tenantRows = rows.filter((b) =>
          filter.tenantAccountId ? b.tenantAccountId === filter.tenantAccountId : true,
        );
        // What go-live picks, over each tenant's whole register in register order (before the status filter); documents judged per page.
        const governingIds = governingBaaIds(tenantRows.map(baaView));
        const withCursor = tenantRows
          .filter((b) => (filter.status ? b.baaStatus === filter.status : true))
          .map(baaView)
          .map((v) => ({ ...v, createdAt: v.executedOn ?? v.effectiveOn ?? "0000-00-00" }));
        const p = paginate(PLATFORM_CURSOR_SCOPE, withCursor, cursor, limit);
        const items = p.items.map(({ createdAt: _c, ...v }) => v);
        return { ...p, items: await withGoverningFacts(items, governingIds, boundTo(tx)) };
      });
    },

    async createBaaRecord(actorUserId, args: CreateBaaRecordArgs): Promise<BaaRecordView> {
      assertExecutedBaaHasDocument(args);
      const view = await inPlatformCtx("platform-ops create BAA record", async (tx) => {
        await actingAs(tx, actorUserId);
        const repo = new BaaRegisterRepository(tx);
        // Resolve the tenant first, then serialize this readiness-changing write with go-live approval.
        const account = await new TenantAccountRepository(tx).findById(args.tenantAccountId);
        if (!account) throw new NotFoundError("tenant account");
        await lockTenantOnboardingShared(tx, account.organizationId);
        const existing = await repo.listByTenantAccountId(args.tenantAccountId);
        if (existing.some((b) => b.addendumVersion === args.addendumVersion)) {
          throw new ChartWardenError(
            "DUPLICATE_BAA_RECORD",
            "a BAA record for this addendum version exists",
            409,
          );
        }
        await assertBaaDocumentFiled(boundTo(tx), {
          organizationId: account.organizationId,
          documentId: args.documentId,
        });
        const row = await repo.create({
          organizationId: account.organizationId,
          tenantAccountId: args.tenantAccountId,
          addendumVersion: args.addendumVersion,
          baaStatus: args.baaStatus as schema.PlatformTenantBaaRecord["baaStatus"],
          executedOn: args.executedOn,
          effectiveOn: args.effectiveOn,
          expiresOn: args.expiresOn,
          breachNotificationContactEmail: args.breachNotificationContactEmail,
          breachNotificationContactPhone: args.breachNotificationContactPhone,
          documentId: args.documentId,
          recordedByUserId: actorUserId,
        });
        // The BAA is part of what the compliance officer attested: a pending attestation is voided in this same transaction.
        await voidPendingGoLiveForDataChange(tx, {
          organizationId: account.organizationId,
          revokedByUserId: actorUserId,
          revokedByMembershipId: null,
        });
        return baaView(row);
      });
      await settleOnboarding(view);
      return view;
    },

    async updateBaaRecord(baaId, actorUserId, args: UpdateBaaRecordArgs): Promise<BaaRecordView> {
      const view = await inPlatformCtx("platform-ops update BAA record", async (tx) => {
        await actingAs(tx, actorUserId);
        const repo = new BaaRegisterRepository(tx);
        const existing = await repo.findById(baaId);
        if (!existing) throw new NotFoundError("platform-tenant BAA record");
        await lockTenantOnboardingShared(tx, existing.organizationId);
        // Judged only when the link changes or the record becomes executed (see baaLinkNeedsJudging), on the row as it will be.
        if (baaLinkNeedsJudging(existing, args)) {
          const documentId = args.documentId ?? existing.documentId;
          assertExecutedBaaHasDocument({
            baaStatus: args.baaStatus ?? existing.baaStatus,
            documentId,
          });
          await assertBaaDocumentFiled(boundTo(tx), {
            organizationId: existing.organizationId,
            documentId,
          });
        }
        const row = await repo.update(baaId, {
          baaStatus: args.baaStatus as schema.PlatformTenantBaaRecord["baaStatus"] | undefined,
          executedOn: args.executedOn,
          effectiveOn: args.effectiveOn,
          expiresOn: args.expiresOn,
          breachNotificationContactEmail: args.breachNotificationContactEmail,
          breachNotificationContactPhone: args.breachNotificationContactPhone,
          documentId: args.documentId,
          updatedByUserId: actorUserId,
        });
        await voidPendingGoLiveForDataChange(tx, {
          organizationId: existing.organizationId,
          revokedByUserId: actorUserId,
          revokedByMembershipId: null,
        });
        return baaView(row);
      });
      await settleOnboarding(view);
      return view;
    },

    // ── tenant export: SEC-052 oversized-hold release (§3.7; GAP-097) ──
    // ── tenant export: the cross-tenant platform-ops list (§4.1; GAP-098) ──
    //
    // Unlike the sibling lists on this surface, this one paginates IN SQL (`listPlatformPage`'s keyset)
    // rather than fetching every row and slicing in memory. `tenant_export_job` grows without bound
    // across every tenant, and the `held` filter's predicate is a correlated EXISTS over the partitioned
    // ledger — running that over the whole table to then throw most of it away is the one place on this
    // surface where the in-memory-paginate shortcut would actually hurt. The cursor CODEC is the shared
    // one, so the wire shape matches every other platform list.
    async listTenantExportJobs(filter, cursor, limit): Promise<CursorPage<TenantExportJobView>> {
      // The cursor goes into SQL as a timestamp and a uuid: checked strictly BEFORE the platform context is entered, so a value that is
      // neither is a clean 422 INVALID_CURSOR that leaves no platform bypass audit row.
      const keyset = decodeKeyset(PLATFORM_CURSOR_SCOPE, cursor);
      return inPlatformCtx("platform-ops list tenant export jobs", async (tx) => {
        const repo = new TenantExportRepository(tx);
        const size = pageSizeOf(limit);
        // limit + 1 so `hasMore` is answered by the read itself, never by a second count query.
        const rows = await repo.listPlatformPage({
          organizationId: filter.organizationId,
          status: filter.status as schema.TenantExportJob["status"] | undefined,
          heldOnly: filter.held === true,
          // Microseconds on both sides of the comparison: the ORDER BY is (requested_at, id) and so is the cursor.
          cursor: keyset ? { requestedAt: keyset.createdAt, id: keyset.id } : undefined,
          limit: size + 1,
        });
        const hasMore = rows.length > size;
        const page = hasMore ? rows.slice(0, size) : rows;
        const holds = await repo.holdStateForJobs(page.map((r) => r.id));

        const items: TenantExportJobView[] = page.map((job) => {
          const event = holds.get(job.id);
          // The FLAG and the `held` FILTER must agree — both halves, same as the repo predicate.
          const held = event !== undefined && job.status === "generating";
          const receipt = (held ? (event?.shardReceipt ?? {}) : {}) as {
            bundleSizeBytes?: number;
            recordCount?: number;
          };
          return {
            id: job.id,
            organizationId: job.organizationId,
            requestedPurpose: job.requestedPurpose,
            status: job.status,
            requestedAt: job.requestedAt.toISOString(),
            fulfilledAt: job.fulfilledAt?.toISOString() ?? null,
            heldForOversizedApproval: held,
            // Stringified, not narrowed to a JS number: an oversized bundle is past 2^31 by definition
            // and the column is bigint-as-text for exactly that reason (GAP-097 / migration 0195).
            heldBundleSizeBytes:
              typeof receipt.bundleSizeBytes === "number" ? String(receipt.bundleSizeBytes) : null,
            heldRecordCount: typeof receipt.recordCount === "number" ? receipt.recordCount : null,
            heldAt: held ? (event?.occurredAt.toISOString() ?? null) : null,
            bundleSizeBytes: job.bundleSizeBytes,
            bundleDownloadedAt: job.bundleDownloadedAt?.toISOString() ?? null,
          };
        });
        const last = page[page.length - 1];
        return {
          items,
          nextCursor:
            hasMore && last
              ? encodeKeyset(PLATFORM_CURSOR_SCOPE, { createdAt: last.cursorTs, id: last.id })
              : null,
          hasMore,
        };
      });
    },

    async approveOversizedExport(jobId, actorMembershipId, args) {
      return inPlatformCtx("platform-ops approve oversized tenant export", async (tx) => {
        const repo = new TenantExportRepository(tx);
        const job = await repo.findById(jobId);
        if (!job) throw new NotFoundError("tenant export job");
        // SEC-052's second-actor property: the approver must be a DIFFERENT platform-ops
        // membership than the one that requested the export (spec §3.7). Holding both
        // `tenant_export.request` and `tenant_export.approve_oversized` must not let one person
        // release a whole-tenant PHI bundle alone — same control as break-glass's
        // `bge_cosigner_distinct`.
        if (job.requestingMembershipId === actorMembershipId) {
          throw new ChartWardenError(
            "TENANT_EXPORT_SELF_APPROVAL",
            "oversized-hold approval requires a platform-ops actor distinct from the export requestor",
            403,
          );
        }
        // The newest ledger event must be GAP-094's `oversized_hold` row — the same check confirms
        // the job hasn't already been approved (approval appends a newer `oversized_approved` event
        // and flips status off `generating`, so a re-approve attempt fails this the same way an
        // unheld job does).
        const [latest] = await repo.listEvents(jobId, { limit: 1 });
        if (job.status !== "generating" || latest?.eventKind !== "oversized_hold") {
          throw new ChartWardenError(
            "TENANT_EXPORT_NOT_HELD",
            "the bundle is not awaiting oversized-hold approval",
            409,
          );
        }
        // `bundleMinioObjectKey` is the persisted JSON key of the hold event's `shard_receipt` (kept; only the column was renamed).
        const receipt = (latest.shardReceipt ?? {}) as {
          bundleMinioObjectKey?: string;
          bundleSha256?: string;
          bundleSizeBytes?: number;
        };
        if (
          !receipt.bundleMinioObjectKey ||
          !receipt.bundleSha256 ||
          typeof receipt.bundleSizeBytes !== "number"
        ) {
          throw new ChartWardenError(
            "TENANT_EXPORT_HOLD_INCOMPLETE",
            "the hold event is missing its bundle artifact handles",
            409,
          );
        }
        const now = deps.supportSessionPorts.now();
        await repo.update(jobId, {
          status: "fulfilled",
          fulfilledAt: now,
          bundleObjectKey: receipt.bundleMinioObjectKey,
          bundleSha256: receipt.bundleSha256,
          bundleSizeBytes: String(receipt.bundleSizeBytes),
          bundlePresignedUrlExpiresAt: new Date(now.getTime() + TENANT_EXPORT_OBJECT_TTL_MS),
        });
        await repo.appendEvent({
          organizationId: job.organizationId,
          tenantExportJobId: jobId,
          eventKind: "oversized_approved",
          shardReceipt: {
            approvalReason: args.approvalReason,
            approvedByMembershipId: actorMembershipId,
          },
          occurredAt: now,
        });
        return { jobId, status: "fulfilled" };
      });
    },

    // ── feature-flag admin (§4.7 / D13 — delegates to M1's FeatureFlagAdmin seam) ──
    async listFeatureFlags(filter, cursor, limit): Promise<CursorPage<FeatureFlagView>> {
      // judged before the platform-pool read: a bad cursor reaches no pool
      assertPageCursor(PLATFORM_CURSOR_SCOPE, cursor);
      const rows = await deps.featureFlags.list(filter.organizationId ?? null, filter.flagKind);
      const withCursor = rows.map((f) => ({ ...f, id: f.id, createdAt: f.updatedAt }));
      const sorted = [...withCursor].sort((a, b) =>
        a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1,
      );
      const p = paginate(PLATFORM_CURSOR_SCOPE, sorted, cursor, limit);
      return { ...p, items: p.items.map(({ createdAt: _c, ...v }) => v) };
    },

    async upsertFeatureFlag(actorUserId, args): Promise<FeatureFlagView> {
      return deps.featureFlags.upsert(actorUserId, args);
    },

    async setKillSwitch(actorUserId, args): Promise<FeatureFlagView> {
      return deps.featureFlags.setKillSwitch(actorUserId, args);
    },
  };

  /**
   * `onboarding → active` for an approved go-live, inside the wizard's open platform transaction. The exclusive onboarding lock
   * is taken FIRST (the wizard already holds it: advisory transaction locks are re-entrant), then the tenant row is locked and
   * re-read so two approvals cannot both apply. UNDER THE LOCK the approved attestation is judged once more against the live
   * tenant: when an officer is assigned, the attester must still be that officer (409 GO_LIVE_ATTESTATION_STALE), so an officer
   * reassigned between the wizard's read and this commit cannot be taken live on the old officer's word. The lifecycle machine
   * re-judges its own guards over the tasks the wizard has just settled, and the `m34.tenant.onboarding_completed` event commits
   * with the transition.
   */
  const activateApprovedTenant: WizardActivation = async (tx, input) => {
    // Waits for in-flight operator onboarding-data writes to commit; later ones see `active` (tenant-onboarding-lock.ts).
    await lockTenantOnboardingExclusive(tx, input.tenant.organizationId);
    const [account] = await tx
      .select()
      .from(A)
      .where(eq(A.id, input.tenant.tenantAccountId))
      .limit(1)
      .for("update");
    if (!account || account.status !== "onboarding") {
      throw new ChartWardenError("TENANT_NOT_ONBOARDING", "the tenant is not in onboarding", 409);
    }
    const [approval] = await tx
      .select({ attestedByMembershipId: schema.tenantGoLiveAttestation.attestedByMembershipId })
      .from(schema.tenantGoLiveAttestation)
      .where(
        and(
          eq(schema.tenantGoLiveAttestation.tenantAccountId, account.id),
          eq(schema.tenantGoLiveAttestation.organizationId, account.organizationId),
          eq(schema.tenantGoLiveAttestation.status, "approved"),
        ),
      )
      .orderBy(desc(schema.tenantGoLiveAttestation.approvedAt))
      .limit(1);
    if (!approval) {
      throw new ChartWardenError(
        "GO_LIVE_NOT_ATTESTED",
        "a tenant goes active only on an approved go-live attestation",
        409,
      );
    }
    if (
      account.complianceOfficerMembershipId !== null &&
      account.complianceOfficerMembershipId !== approval.attestedByMembershipId
    ) {
      throw new ChartWardenError(
        "GO_LIVE_ATTESTATION_STALE",
        "the go-live attestation is stale: the attester is no longer the assigned compliance officer; platform operations must revoke it and the compliance officer attest again",
        409,
        [
          {
            field: "attestation",
            code: "attester_not_assigned_officer",
            message: "the attester is no longer the assigned compliance officer",
          },
        ],
      );
    }
    const event = await activateEventFor(tx, account.id, input.reason, "platform_ops");
    const activated = await applyTransition(
      tx,
      account,
      input.actor.membershipId,
      "platform_ops",
      event,
    );
    await deps.outbox.publish(tx, {
      eventName: "m34.tenant.onboarding_completed",
      organizationId: account.organizationId,
      aggregateKind: "tenant_account",
      aggregateId: account.id,
      payload: {
        tenantAccountId: account.id,
        orgId: account.organizationId,
        activatedAt: (activated.activatedAt ?? new Date()).toISOString(),
        tasksCompleted: input.tasksCompleted,
        tasksSkipped: input.tasksSkipped,
      },
    });
  };

  return { service, activateApprovedTenant };
}

// ── projection + mapping helpers ─────────────────────────────────────────────────────────────────────

function baaView(b: schema.PlatformTenantBaaRecord): BaaRecordView {
  return {
    id: b.id,
    organizationId: b.organizationId,
    tenantAccountId: b.tenantAccountId,
    addendumVersion: b.addendumVersion,
    baaStatus: b.baaStatus,
    executedOn: dateOnly(b.executedOn),
    effectiveOn: dateOnly(b.effectiveOn),
    expiresOn: dateOnly(b.expiresOn),
    documentId: b.documentId ?? null,
    attestedAt: b.attestedAt ? b.attestedAt.toISOString() : null,
  };
}

function sessionView(
  s: schema.SupportSession,
  grant: schema.SupportConsentGrant,
  now: Date,
): SupportSessionView {
  const status: SupportSessionView["status"] =
    s.closedAt !== null ? "closed" : s.expiresAt <= now ? "expired" : "open";
  return {
    id: s.id,
    organizationId: s.organizationId,
    supportConsentGrantId: s.supportConsentGrantId,
    tenantAccountId: grant.tenantAccountId,
    actorMembershipId: s.actorMembershipId,
    startedAt: s.startedAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    closedAt: s.closedAt ? s.closedAt.toISOString() : null,
    closeReason: s.closeReason ?? null,
    status,
  };
}

/** `date`-typed columns round-trip as ISO `YYYY-MM-DD` strings (Drizzle `date` mode). */
function dateOnly(v: string | Date | null): string | null {
  if (v === null) return null;
  return typeof v === "string" ? v : v.toISOString().slice(0, 10);
}

/**
 * Map a target lifecycle status to the §2.2 event that reaches it from the tenant's current status (the platform
 * transition route). Several events share a target, so the source status decides: `active` is reactivate from
 * suspended but resolveAtRisk from at_risk. onboarding → active is built separately (activateEventFor).
 */
export function lifecycleEventForStatus(
  fromStatus: string,
  toStatus: string,
  reason: string,
): LifecycleEvent {
  const k: LifecycleActorKind = "platform_ops";
  const illegal = (): never => {
    throw new ChartWardenError(
      "ILLEGAL_TENANT_TRANSITION",
      `no platform-ops transition reaches status '${toStatus}' from '${fromStatus}'`,
      409,
    );
  };
  switch (toStatus) {
    case "suspended":
      return fromStatus === "at_risk"
        ? { type: "suspendFromAtRisk", actorKind: k, transitionReason: reason }
        : { type: "suspend", actorKind: k, transitionReason: reason };
    case "active":
      return fromStatus === "at_risk"
        ? { type: "resolveAtRisk", actorKind: k, transitionReason: reason }
        : { type: "reactivate", actorKind: k, transitionReason: reason };
    case "at_risk":
      return { type: "flagAtRisk", actorKind: k, transitionReason: reason };
    case "final_export_pending":
      return { type: "requestFinalExport", actorKind: k, transitionReason: reason };
    case "retained":
      return { type: "completeExport", actorKind: k, transitionReason: reason };
    default:
      return illegal();
  }
}
