// apps/backend/src/modules/24-billing-medicaid/routes/read-service-drizzle.ts — the Drizzle-backed M24 READ
// service. Every method opens `withOrgContext(db, {organizationId, userId}, tx => …)` so Postgres RLS scopes
// each statement to the acting org. Claim list paging is keyset over (updated_at DESC, id DESC) — newest CHANGE first, as the Commercial list. The
// rule-config read overlays the per-tenant config rows onto the §4.6 platform-default registry. Secrets and
// the Recipient ID are NEVER returned (presence flags + masked last-4 only; D12 / §3.6).
import { type DbClient, schema } from "@chartwarden/db";
import {
  DEFAULT_MEDICAID_RULES,
  electronicSubmissionRefusal,
  medicaidClaimRouteReadiness,
} from "@chartwarden/medicaid-adapters";
import {
  type KeysetCursor,
  ROUTE_FORMATS,
  decodeCursor,
  encodeCursor,
} from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import { type SQL, and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { isUsableCipher } from "../credential-crypto";
import type {
  AcknowledgmentView,
  ArDashboardView,
  ArMetricsView,
  ClaimFilters,
  ClaimLineView,
  ClaimView,
  CursorPage,
  EligibilityCheckView,
  EligibilityFilters,
  M24ReadService,
  RbArrangementFilters,
  RbArrangementView,
  RbDayFilters,
  RbDayView,
  RuleConfigView,
  SubmissionView,
  TradingPartnerCredentialView,
  ValidationOverrideView,
  ValidationResultView,
  ValidationRunView,
  ValidationWorklistGroupView,
} from "./read-service";

const iso = (d: Date | string | null): string =>
  d === null ? "" : d instanceof Date ? d.toISOString() : new Date(d).toISOString();
const isoN = (d: Date | string | null): string | null => (d === null ? null : iso(d));
const day = (d: Date | string | null): string => iso(d).slice(0, 10);
const dayN = (d: Date | string | null): string | null => (d === null ? null : day(d));

const RULES_BY_KEY = new Map(DEFAULT_MEDICAID_RULES.map((r) => [r.key, r]));

/** Postgres `updated_at::text` (full precision) — the claim list's keyset anchor. */
const CLAIM_CURSOR_TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?(\+|-)\d{2}(:\d{2})?$/;

/** The claim list cursor payload `{ a: updated_at text, id }`; both are bound into the keyset SQL. */
export function isClaimListCursor(value: unknown): value is KeysetCursor {
  const v = value as Partial<KeysetCursor> | null;
  return (
    typeof v?.a === "string" &&
    typeof v.id === "string" &&
    CLAIM_CURSOR_TS.test(v.a) &&
    ROUTE_FORMATS.uuid?.(v.id) === true
  );
}

export function buildDrizzleM24ReadService(
  db: DbClient,
  /** S11: false when the state's gateway is not wired in this deployment (see the write service). */
  isGatewayBound: (state: string) => boolean = () => true,
): M24ReadService {
  const C = schema.medicaidClaim;
  const SH = schema.medicaidClaimStateHistory;
  const CL = schema.medicaidClaimLine;
  const SUB = schema.medicaidSubmission;
  const ACK = schema.medicaidAcknowledgment;
  const VR = schema.medicaidValidationRun;
  const VRES = schema.medicaidValidationResult;
  const VOV = schema.medicaidValidationOverride;
  const RC = schema.medicaidValidationRuleConfig;
  const EC = schema.medicaidEligibilityCheck;
  const A = schema.rbArrangement;
  const RD = schema.rbDay;
  const TP = schema.stateMedicaidTradingPartnerCredential;

  const toClaim = (r: typeof C.$inferSelect): ClaimView => ({
    id: r.id,
    providerEntityId: r.providerEntityId,
    patientId: r.patientId,
    admissionId: r.admissionId,
    serviceState: r.serviceState,
    kind: r.kind,
    tob: r.tob,
    serviceFrom: day(r.serviceFrom),
    serviceTo: day(r.serviceTo),
    mcoId: r.mcoId ?? null,
    medicaidProgramKind: r.medicaidProgramKind ?? null,
    canonicalPayerId: r.canonicalPayerId ?? null,
    programResolutionSnapshot: r.programResolutionSnapshot ?? null,
    medicareClaimId: r.medicareClaimId ?? null,
    rbArrangementId: r.rbArrangementId ?? null,
    replacesClaimId: r.replacesClaimId ?? null,
    replacedByClaimId: r.replacedByClaimId ?? null,
    medicaidClaimControlNumber: r.medicaidClaimControlNumber,
    state: r.state,
    version: r.version,
    validationRunIdLatest: r.validationRunIdLatest ?? null,
    eligibilityOutcomeSnapshot: r.eligibilityOutcomeSnapshot ?? null,
    // `programAssignmentVerified` reads the assembly-time snapshot, not the assignment's live status (see the write
    // service's toClaimView): revoking an assignment does not reach a claim already assembled.
    electronicSubmissionRefusal:
      electronicSubmissionRefusal(
        r.serviceState,
        isGatewayBound(r.serviceState),
        r.mcoId ?? null,
        r.medicaidProgramKind ?? "unresolved",
        (r.programResolutionSnapshot as { status?: unknown } | null)?.status === "verified",
      )?.message ?? null,
    routeReadiness: medicaidClaimRouteReadiness(
      r.serviceState,
      r.mcoId ?? null,
      isGatewayBound(r.serviceState),
      r.medicaidProgramKind ?? "unresolved",
      (r.programResolutionSnapshot as { status?: unknown } | null)?.status === "verified",
    ),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  });

  const toResult = (r: typeof VRES.$inferSelect): ValidationResultView => ({
    id: r.id,
    medicaidValidationRunId: r.medicaidValidationRunId,
    ruleKey: r.ruleKey,
    ruleVersion: r.ruleVersion,
    outcome: r.outcome,
    remediationSummary: r.remediationSummary ?? null,
    remediationFixAction: r.remediationFixAction ?? null,
    at: iso(r.at),
  });

  const toRun = (r: typeof VR.$inferSelect): ValidationRunView => ({
    id: r.id,
    medicaidClaimId: r.medicaidClaimId,
    ruleRegistryVersion: r.ruleRegistryVersion,
    triggeredBy: r.triggeredBy,
    claimStateAtTrigger: r.claimStateAtTrigger,
    at: iso(r.at),
    completedAt: isoN(r.completedAt),
    totalResults: r.totalResults,
    failedResults: r.failedResults,
    warnedResults: r.warnedResults,
  });

  const toArrangement = (r: typeof A.$inferSelect): RbArrangementView => ({
    id: r.id,
    patientId: r.patientId,
    providerEntityId: r.providerEntityId,
    nfFacilityMdmId: r.nfFacilityMdmId,
    nfFacilityNameSnapshot: r.nfFacilityNameSnapshot,
    effectiveFrom: day(r.effectiveFrom),
    effectiveTo: dayN(r.effectiveTo),
    nfPerDiemRoutineCents: r.nfPerDiemRoutineCents,
    nfPerDiemRespCents: r.nfPerDiemRespCents,
    nfPerDiemGipCents: r.nfPerDiemGipCents,
    passThroughPct: r.passThroughPct,
    retentionPct: r.retentionPct,
    state: r.state,
    version: r.version,
    createdAt: iso(r.createdAt),
  });

  const toRbDay = (r: typeof RD.$inferSelect): RbDayView => ({
    id: r.id,
    rbArrangementId: r.rbArrangementId,
    patientId: r.patientId,
    serviceDate: day(r.serviceDate),
    locOfDay: r.locOfDay,
    perDiemCentsSnapshot: r.perDiemCentsSnapshot,
    status: r.status,
    exclusionReason: r.exclusionReason ?? null,
    medicaidClaimLineId: r.medicaidClaimLineId ?? null,
    version: r.version,
  });

  /** GAP-145 — the provider-entity scope condition, derived from the SERVER-assembled actor. A requested
   *  provider entity outside the scope (or an actor with no scope) matches nothing rather than leaking. */
  const peScope = (
    column: Parameters<typeof eq>[0],
    actor: { readonly providerEntityIds?: readonly string[] },
    requested?: string,
  ): SQL => {
    const allowed = actor.providerEntityIds ?? [];
    if (requested) return allowed.includes(requested) ? eq(column, requested) : sql`false`;
    return allowed.length > 0 ? inArray(column, [...allowed]) : sql`false`;
  };

  return {
    async listClaims(actor, filters, cursor, limit) {
      const c = decodeCursor(actor.organizationId, cursor, isClaimListCursor);
      return withOrgContext(db, actor, async (tx) => {
        const conds = [
          filters.state
            ? eq(C.state, filters.state as (typeof C.state.enumValues)[number])
            : undefined,
          filters.kind ? eq(C.kind, filters.kind as (typeof C.kind.enumValues)[number]) : undefined,
          filters.mcoId ? eq(C.mcoId, filters.mcoId) : undefined,
          filters.serviceState ? eq(C.serviceState, filters.serviceState) : undefined,
          filters.patientId ? eq(C.patientId, filters.patientId) : undefined,
          peScope(C.providerEntityId, actor, filters.providerEntityId),
          // Full-precision text anchor: a JS Date truncates to ms and a keyset on it would skip or repeat rows.
          c ? sql`(${C.updatedAt}, ${C.id}) < (${c.a}::timestamptz, ${c.id}::uuid)` : undefined,
        ].filter(Boolean);
        const rows = await tx
          .select({ claim: C, ts: sql<string>`${C.updatedAt}::text` })
          .from(C)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .orderBy(desc(C.updatedAt), desc(C.id))
          .limit(limit + 1);
        const hasMore = rows.length > limit;
        const slice = hasMore ? rows.slice(0, limit) : rows;
        const last = slice[slice.length - 1];
        return {
          items: slice.map((r) => toClaim(r.claim)),
          nextCursor:
            hasMore && last
              ? encodeCursor(actor.organizationId, { a: last.ts, id: last.claim.id })
              : null,
        } satisfies CursorPage<ClaimView>;
      });
    },

    async getClaim(actor, claimId) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx.select().from(C).where(eq(C.id, claimId)).limit(1);
        if (!rows[0]) return null;
        const recoupments = await tx
          .select({ id: SH.id })
          .from(SH)
          .where(
            and(
              eq(SH.organizationId, actor.organizationId),
              eq(SH.medicaidClaimId, claimId),
              sql`${SH.reason} LIKE 'remittance_recouped:%'`,
            ),
          )
          .limit(1);
        const successors = await tx
          .select({
            id: C.id,
            tob: C.tob,
            state: C.state,
            providerEntityId: C.providerEntityId,
            patientId: C.patientId,
            patientPayerId: C.patientPayerId,
            admissionId: C.admissionId,
            serviceState: C.serviceState,
            canonicalPayerId: C.canonicalPayerId,
            medicaidProgramKind: C.medicaidProgramKind,
            mcoId: C.mcoId,
            rbArrangementId: C.rbArrangementId,
          })
          .from(C)
          .where(and(eq(C.organizationId, actor.organizationId), eq(C.replacesClaimId, claimId)))
          .orderBy(C.createdAt, C.id)
          .limit(21);
        const abandonedIds = successors
          .filter((successor) => successor.state === "ABANDONED")
          .map((successor) => successor.id);
        let safelyCancelled = new Set<string>();
        let externallyVisible = new Set<string>();
        if (abandonedIds.length > 0) {
          const [cancelHistory, submissions, acknowledgments] = await Promise.all([
            tx
              .select({ medicaidClaimId: SH.medicaidClaimId })
              .from(SH)
              .where(
                and(
                  eq(SH.organizationId, actor.organizationId),
                  inArray(SH.medicaidClaimId, abandonedIds),
                  sql`${SH.reason} LIKE 'adjustment_cancelled_pre_submission:%'`,
                ),
              ),
            tx
              .select({ medicaidClaimId: SUB.medicaidClaimId })
              .from(SUB)
              .where(
                and(
                  eq(SUB.organizationId, actor.organizationId),
                  inArray(SUB.medicaidClaimId, abandonedIds),
                ),
              ),
            tx
              .select({ medicaidClaimId: ACK.medicaidClaimId })
              .from(ACK)
              .where(
                and(
                  eq(ACK.organizationId, actor.organizationId),
                  inArray(ACK.medicaidClaimId, abandonedIds),
                ),
              ),
          ]);
          safelyCancelled = new Set(cancelHistory.map((row) => row.medicaidClaimId));
          externallyVisible = new Set([
            ...submissions.map((row) => row.medicaidClaimId),
            ...acknowledgments.map((row) => row.medicaidClaimId),
          ]);
        }
        const currentSuccessors = successors.filter(
          (successor) =>
            successor.state !== "ABANDONED" ||
            !safelyCancelled.has(successor.id) ||
            externallyVisible.has(successor.id),
        );
        const successor = currentSuccessors[0];
        const successorIdentityMatches =
          successor !== undefined &&
          successor.providerEntityId === rows[0].providerEntityId &&
          successor.patientId === rows[0].patientId &&
          successor.patientPayerId === rows[0].patientPayerId &&
          successor.admissionId === rows[0].admissionId &&
          successor.serviceState === rows[0].serviceState &&
          successor.canonicalPayerId === rows[0].canonicalPayerId &&
          successor.medicaidProgramKind === rows[0].medicaidProgramKind &&
          successor.mcoId === rows[0].mcoId &&
          successor.rbArrangementId === rows[0].rbArrangementId;
        const successorConflict =
          successors.length > 20 ||
          currentSuccessors.length > 1 ||
          (currentSuccessors.length === 1 && !successorIdentityMatches);
        return {
          ...toClaim(rows[0]),
          adjustmentSuccessor:
            currentSuccessors.length === 1 && successorIdentityMatches
              ? { id: successor!.id, tob: successor!.tob, state: successor!.state }
              : null,
          adjustmentLineageConflict: successorConflict,
          financialReconciliationRequired: recoupments.length > 0,
        };
      });
    },

    async listClaimLines(actor, claimId) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(CL)
          .where(eq(CL.medicaidClaimId, claimId))
          .orderBy(CL.lineNumber);
        return rows.map(
          (r): ClaimLineView => ({
            id: r.id,
            medicaidClaimId: r.medicaidClaimId,
            lineNumber: r.lineNumber,
            serviceDate: day(r.serviceDate),
            serviceDateTo: r.serviceDateTo ? day(r.serviceDateTo) : null,
            revenueCode: r.revenueCode,
            qCode: r.qCode,
            levelOfCare: r.levelOfCare,
            units: r.units,
            rateAtAssemblyCents: r.rateAtAssemblyCents,
            chargesCents: r.chargesCents,
            cobPaidCents: r.cobPaidCents ?? null,
            isRb: r.isRb,
            rbDayId: r.rbDayId ?? null,
          }),
        );
      });
    },

    async listSubmissions(actor, claimId) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(SUB)
          .where(eq(SUB.medicaidClaimId, claimId))
          .orderBy(desc(SUB.createdAt));
        return rows.map(
          (r): SubmissionView => ({
            id: r.id,
            medicaidClaimId: r.medicaidClaimId,
            serviceState: r.serviceState,
            channel: r.channel,
            medicaidClaimControlNumber: r.medicaidClaimControlNumber,
            attemptIndex: r.attemptIndex,
            adapterVendor: r.adapterVendor,
            adapterVersion: r.adapterVersion,
            result: r.result,
            errorCode: r.errorCode ?? null,
            nextPollAt: isoN(r.nextPollAt),
            submittedAt: isoN(r.submittedAt),
            createdAt: iso(r.createdAt),
          }),
        );
      });
    },

    async listAcknowledgments(actor, claimId) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(ACK)
          .where(eq(ACK.medicaidClaimId, claimId))
          .orderBy(desc(ACK.receivedAt));
        return rows.map(
          (r): AcknowledgmentView => ({
            id: r.id,
            medicaidClaimId: r.medicaidClaimId,
            medicaidSubmissionId: r.medicaidSubmissionId,
            kind: r.kind,
            outcome: r.outcome,
            payerClaimControlNumber: r.payerClaimControlNumber ?? null,
            acceptedLineNumbers: r.acceptedLineNumbers ?? null,
            rejectedLineNumbers: r.rejectedLineNumbers ?? null,
            errorCodes: r.errorCodes ?? null,
            receivedAt: iso(r.receivedAt),
          }),
        );
      });
    },

    async getValidationRun(actor, runId) {
      return withOrgContext(db, actor, async (tx) => {
        const runs = await tx.select().from(VR).where(eq(VR.id, runId)).limit(1);
        if (!runs[0]) return null;
        const results = await tx
          .select()
          .from(VRES)
          .where(eq(VRES.medicaidValidationRunId, runId))
          .orderBy(VRES.at);
        return { ...toRun(runs[0]), results: results.map(toResult) };
      });
    },

    async listValidationRuns(actor, claimId) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx
          .select()
          .from(VR)
          .where(eq(VR.medicaidClaimId, claimId))
          .orderBy(desc(VR.at));
        return rows.map(toRun);
      });
    },

    async listOverrides(actor) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx.select().from(VOV).orderBy(desc(VOV.at)).limit(500);
        return rows.map(
          (r): ValidationOverrideView => ({
            id: r.id,
            medicaidValidationResultId: r.medicaidValidationResultId,
            medicaidClaimId: r.medicaidClaimId,
            ruleKey: r.ruleKey,
            overrideRoleApplied: r.overrideRoleApplied,
            reason: r.reason,
            actorMembershipId: r.actorMembershipId,
            at: iso(r.at),
          }),
        );
      });
    },

    // §5.1 #5 — the org-wide worklist. ONE query joins each blocked claim to its LATEST run's failing
    // results (claim.validation_run_id_latest is the anchor, so no window function is needed) and drops
    // results that already carry an override. A second cheap count gives the honest denominator, so the
    // caller can distinguish "nothing blocked" from "blocked but no readable rule". RLS scopes every
    // statement to the acting org via withOrgContext.
    async validationWorklist(actor, limit) {
      return withOrgContext(db, actor, async (tx) => {
        const blocked = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(C)
          .where(sql`${C.state} in ('FAILED_VALIDATION', 'ACK_PARTIAL')`);
        const blockedClaimCount = blocked[0]?.n ?? 0;

        const rows = await tx
          .select({
            ruleKey: VRES.ruleKey,
            remediationSummary: VRES.remediationSummary,
            remediationFixAction: VRES.remediationFixAction,
            at: VRES.at,
            claimId: C.id,
            controlNumber: C.medicaidClaimControlNumber,
            patientId: C.patientId,
            serviceState: C.serviceState,
            state: C.state,
            updatedAt: C.updatedAt,
          })
          .from(VRES)
          .innerJoin(VR, eq(VRES.medicaidValidationRunId, VR.id))
          .innerJoin(C, eq(C.validationRunIdLatest, VR.id))
          .leftJoin(VOV, eq(VOV.medicaidValidationResultId, VRES.id))
          .where(
            and(
              eq(VRES.outcome, "fail"),
              sql`${VOV.id} is null`,
              sql`${C.state} in ('FAILED_VALIDATION', 'ACK_PARTIAL')`,
            ),
          )
          .orderBy(VRES.ruleKey, desc(VRES.at))
          .limit(limit + 1);

        const truncated = rows.length > limit;
        const scanned = truncated ? rows.slice(0, limit) : rows;

        const byRule = new Map<string, ValidationWorklistGroupView>();
        const attributed = new Set<string>();
        for (const r of scanned) {
          attributed.add(r.claimId);
          const group = byRule.get(r.ruleKey);
          const claim = {
            claimId: r.claimId,
            medicaidClaimControlNumber: r.controlNumber,
            patientId: r.patientId,
            serviceState: r.serviceState,
            state: r.state,
            updatedAt: iso(r.updatedAt),
          };
          if (!group) {
            // Rows arrive newest-first within a rule, so the first row carries the freshest remediation.
            byRule.set(r.ruleKey, {
              ruleKey: r.ruleKey,
              remediationSummary: r.remediationSummary,
              remediationFixAction: r.remediationFixAction,
              claims: [claim],
            });
          } else if (!group.claims.some((c) => c.claimId === r.claimId)) {
            group.claims.push(claim);
          }
        }

        return {
          groups: [...byRule.values()].sort((a, b) => b.claims.length - a.claims.length),
          blockedClaimCount,
          unattributedClaimCount: Math.max(0, blockedClaimCount - attributed.size),
          truncated,
        };
      });
    },

    async listRuleConfig(actor) {
      return withOrgContext(db, actor, async (tx) => {
        const overlays = await tx.select().from(RC);
        const byKey = new Map(overlays.map((o) => [o.ruleKey, o]));
        const out: RuleConfigView[] = [];
        // platform-floor rules + their per-tenant overlay (if any)
        for (const rule of DEFAULT_MEDICAID_RULES) {
          const o = byKey.get(rule.key);
          out.push({
            ruleKey: rule.key,
            enabled: o?.enabled ?? true,
            isCustom: false,
            customSeverity: o?.customSeverity ?? null,
            customOverrideRole: o?.customOverrideRole ?? null,
            overrideRoleRequired: rule.overrideRoleRequired ?? null,
            regulatoryRequired: rule.regulatoryRequired,
            platformRequired: rule.platformRequired ?? false,
            parametersOverlay: o?.parametersOverlay ?? null,
            version: o?.version ?? null,
            platformDefault: {
              title: rule.title,
              category: rule.category,
              severity: rule.severity,
              regulatoryRequired: rule.regulatoryRequired,
              platformRequired: rule.platformRequired ?? false,
              applicableStates: rule.applicableStates,
            },
          });
        }
        // tenant custom rules (not in the platform floor)
        for (const o of overlays) {
          if (o.isCustom) {
            out.push({
              ruleKey: o.ruleKey,
              enabled: o.enabled,
              isCustom: true,
              customSeverity: o.customSeverity ?? null,
              customOverrideRole: o.customOverrideRole ?? null,
              overrideRoleRequired: null, // custom rules are not in the registry; the server refuses to override them
              regulatoryRequired: o.regulatoryRequiredSnapshot,
              platformRequired: false,
              parametersOverlay: o.parametersOverlay ?? null,
              version: o.version,
            });
          }
        }
        return out;
      });
    },

    async listEligibilityChecks(actor, filters) {
      return withOrgContext(db, actor, async (tx) => {
        const conds = [filters.patientId ? eq(EC.patientId, filters.patientId) : undefined].filter(
          Boolean,
        );
        const rows = await tx
          .select()
          .from(EC)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .orderBy(desc(EC.checkedAt))
          .limit(200);
        return rows.map(
          (r): EligibilityCheckView => ({
            id: r.id,
            patientId: r.patientId,
            patientPayerId: r.patientPayerId,
            serviceState: r.serviceState,
            asOfServiceDate: day(r.asOfServiceDate),
            outcome: r.outcome,
            mcoId: r.mcoId ?? null,
            recipientIdMaskedAtCheck: r.recipientIdMaskedAtCheck ?? null,
            checkedAt: iso(r.checkedAt),
            staleAt: iso(r.staleAt),
            errorMessage: r.errorMessage ?? null,
          }),
        );
      });
    },

    async listRbArrangements(actor, filters) {
      return withOrgContext(db, actor, async (tx) => {
        const conds = [
          filters.patientId ? eq(A.patientId, filters.patientId) : undefined,
          filters.nfFacilityMdmId ? eq(A.nfFacilityMdmId, filters.nfFacilityMdmId) : undefined,
          filters.state
            ? eq(A.state, filters.state as (typeof A.state.enumValues)[number])
            : undefined,
        ].filter(Boolean);
        const rows = await tx
          .select()
          .from(A)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .orderBy(desc(A.createdAt))
          .limit(200);
        return rows.map(toArrangement);
      });
    },

    async getRbArrangement(actor, arrangementId) {
      return withOrgContext(db, actor, async (tx) => {
        const rows = await tx.select().from(A).where(eq(A.id, arrangementId)).limit(1);
        if (!rows[0]) return null;
        const days = await tx
          .select()
          .from(RD)
          .where(eq(RD.rbArrangementId, arrangementId))
          .orderBy(RD.serviceDate)
          .limit(500);
        return { ...toArrangement(rows[0]), days: days.map(toRbDay) };
      });
    },

    async listRbDays(actor, filters) {
      return withOrgContext(db, actor, async (tx) => {
        const conds = [
          peScope(RD.providerEntityId, actor),
          filters.patientId ? eq(RD.patientId, filters.patientId) : undefined,
          filters.rbArrangementId ? eq(RD.rbArrangementId, filters.rbArrangementId) : undefined,
          filters.status
            ? eq(RD.status, filters.status as (typeof RD.status.enumValues)[number])
            : undefined,
          filters.from ? gte(RD.serviceDate, new Date(filters.from)) : undefined,
          filters.to ? lte(RD.serviceDate, new Date(filters.to)) : undefined,
        ].filter(Boolean);
        const rows = await tx
          .select()
          .from(RD)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .orderBy(desc(RD.serviceDate))
          .limit(500);
        return rows.map(toRbDay);
      });
    },

    async listTradingPartnerCredentials(actor, providerEntityId) {
      return withOrgContext(db, actor, async (tx) => {
        const conds = [
          providerEntityId ? eq(TP.providerEntityId, providerEntityId) : undefined,
        ].filter(Boolean);
        const rows = await tx
          .select()
          .from(TP)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .orderBy(desc(TP.createdAt));
        return rows.map(
          (r): TradingPartnerCredentialView => ({
            id: r.id,
            providerEntityId: r.providerEntityId,
            serviceState: r.serviceState,
            channel: r.channel,
            mcoId: r.mcoId ?? null,
            tradingPartnerId: r.tradingPartnerId,
            clientId: r.clientId ?? null,
            sftpHost: r.sftpHost ?? null,
            portalUrl: r.portalUrl ?? null,
            activeFrom: day(r.activeFrom),
            activeTo: dayN(r.activeTo),
            lastSandboxTestAt: isoN(r.lastSandboxTestAt),
            lastSandboxTestResult: r.lastSandboxTestResult ?? null,
            version: r.version,
            // Presence goes through isUsableCipher, NOT a null check: a legacy "ENC:deferred" row holds
            // no openable secret, and reporting it as configured is what made the admin screen lie.
            hasClientSecret: isUsableCipher(r.clientSecretCipher),
            hasSftpKey: isUsableCipher(r.sftpKeyCipher),
          }),
        );
      });
    },

    async arDashboard(actor, providerEntityId) {
      return withOrgContext(db, actor, async (tx): Promise<ArDashboardView> => {
        const conds = [
          providerEntityId ? eq(C.providerEntityId, providerEntityId) : undefined,
        ].filter(Boolean);
        const byState = await tx
          .select({
            state: C.serviceState,
            count: sql<number>`count(*)::int`,
          })
          .from(C)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .groupBy(C.serviceState);
        const total = byState.reduce((a, b) => a + b.count, 0);
        return {
          totalOpen: total,
          buckets: [],
          byState: byState.map((b) => ({ state: b.state, count: b.count, chargesCents: 0 })),
        };
      });
    },

    async arMetrics(actor, providerEntityId) {
      return withOrgContext(db, actor, async (tx): Promise<ArMetricsView> => {
        const conds = [
          providerEntityId ? eq(C.providerEntityId, providerEntityId) : undefined,
        ].filter(Boolean);
        const counts = await tx
          .select({ state: C.state, n: sql<number>`count(*)::int` })
          .from(C)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .groupBy(C.state);
        const open = counts.reduce((a, b) => a + b.n, 0);
        const denied = counts.find((c) => c.state === "DENIED")?.n ?? 0;
        const byMco = await tx
          .select({ mcoId: C.mcoId, count: sql<number>`count(*)::int` })
          .from(C)
          .where(conds.length ? and(...(conds as [])) : undefined)
          .groupBy(C.mcoId);
        return {
          denialRate: open > 0 ? denied / open : 0,
          openCount: open,
          byMco: byMco.map((m) => ({ mcoId: m.mcoId ?? null, count: m.count })),
          aging: [],
        };
      });
    },
  };
}

// re-export so `import { RULES_BY_KEY }` consumers (none yet) resolve; keeps the registry single-sourced.
export { RULES_BY_KEY };
