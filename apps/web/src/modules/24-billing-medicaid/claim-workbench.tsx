import {
  Button,
  ClaimsBillingNotice,
  CursorPagination,
  EmptyState,
  FilterBar,
  LoadingSpinner,
  PageHeader,
  RightDetailPanel,
  StatusPill,
  WorkQueueLayout,
  freshIdempotencyKeyHeaders,
  useApiClient,
} from "@chartwarden/ui";
import type { JSX } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MdmEntityLookupField, PatientLookupField } from "../../shell/entity-lookups";
// apps/web/src/modules/24-billing-medicaid — M24, the MEDICAID CLAIM WORKBENCH (R2, §5.1 #2). The biller's
// filterable claim list (state · kind · service state · MCO · patient) over the cursor-paginated
// GET /api/v1/medicaid-claims. Per §5.1 the only bulk actions are validate-now and abandon; both are
// server-authoritative writes (medicaid.validation.run / medicaid.claim.* + If-Match), so a partial failure
// reports per-claim inline (role="alert") and the queue reloads. Lantern: WorkQueueLayout + No-Line table
// (§6.7) + §6.6 StatusPill via medicaid-status.ts; mono control numbers; CSS-var tokens only.
import { MedicaidBillingTabs } from "../../shell/medicaid-billing-tabs";
import {
  clearStepUpDraft,
  peekStepUpDraft,
  stashStepUpDraft,
  stepUpDraftKey,
  stepUpRedirectFor,
} from "../../shell/step-up-redirect";
import { useStepUpOwner, useStepUpReturn } from "../../shell/use-step-up-return";
import {
  CLAIM_STATE_TONE,
  humanize,
  kindLabel,
  shortDate,
  shortId,
  toneOf,
} from "./medicaid-status";
import {
  Field,
  SummaryGrid,
  alertStyle,
  inputStyle,
  linkMonoStyle,
  mutedStyle,
  rowLine,
  tableStyle,
  td,
  tdMono,
  th,
  visuallyHidden,
} from "./medicaid-ui";

interface ClaimRow {
  id: string;
  patientId: string;
  serviceState: string;
  kind: string;
  tob: string;
  serviceFrom: string;
  serviceTo: string;
  mcoId: string | null;
  medicaidClaimControlNumber: string;
  state: string;
  version: number;
  updatedAt: string;
}

interface ClaimPage {
  items?: ClaimRow[];
  nextCursor?: string | null;
  hasMore?: boolean;
}

const CLAIM_STATES = [
  "DRAFT",
  "VALIDATING",
  "FAILED_VALIDATION",
  "READY",
  "AWAITING_MEDICARE_PRIMARY",
  "FAILED_MEDICARE_PRIMARY",
  "SUBMITTED",
  "POLLING",
  "ACK_PENDING",
  "ACK_TIMEOUT",
  "ACK_ACCEPTED",
  "ACK_REJECTED",
  "ACK_PARTIAL",
  "PAID",
  "DENIED",
  "REPLACED",
  "VOIDED",
  "ABANDONED",
] as const;

const STATE_OPTIONS = [
  { value: "", label: "Any state" },
  ...CLAIM_STATES.map((s) => ({ value: s, label: humanize(s) })),
];
const KIND_OPTIONS = [
  { value: "", label: "Any kind" },
  { value: "combined_hospice_rb", label: kindLabel("combined_hospice_rb") },
  { value: "hospice_only", label: kindLabel("hospice_only") },
  { value: "rb_only", label: kindLabel("rb_only") },
];

/** The pre-submission states a claim may be abandoned from (§2.2) — the bulk action disables elsewhere. */
const ABANDONABLE = new Set(["DRAFT", "FAILED_VALIDATION", "READY"]);
const CLAIM_ABANDON_STEP_UP_ACTION = "medicaid.claim.update_draft";
const CLAIM_ABANDON_STEP_UP_ACTIONS = [CLAIM_ABANDON_STEP_UP_ACTION] as const;
const CLAIM_ABANDON_STEP_UP_RESOURCE = "claim-workbench-bulk";

interface ClaimAbandonStepUpDraft {
  claimIds: string[];
  reason: string;
}

function canAbandonClaimFromWorkbench(claim: ClaimRow): boolean {
  return (
    ABANDONABLE.has(claim.state) ||
    (claim.kind === "hospice_only" && claim.state === "FAILED_MEDICARE_PRIMARY")
  );
}

function isRbClaim(claim: ClaimRow): boolean {
  return claim.kind === "rb_only" || claim.kind === "combined_hospice_rb";
}

function abandonmentBlocker(code: string): string | null {
  switch (code) {
    case "MEDICAID_RB_ABANDONMENT_STATE_UNSUPPORTED":
      return "A Room & Board claim with this state is outside the never-submitted draft correction workflow.";
    case "MEDICAID_RB_SUBMISSION_EVIDENCE_PRESENT":
    case "MEDICAID_CLAIM_SUBMISSION_EXISTS":
      return "Submission or acknowledgment evidence exists; review the claim history and use its established reconciliation path.";
    case "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT":
    case "MEDICAID_RB_SUCCESSOR_RELATIONSHIP_PRESENT":
      return "Claim and day ownership references need operator reconciliation before any reservation can be released.";
    case "MEDICAID_RB_RELEASE_CLASSIFICATION_UNRESOLVED":
    case "MEDICAID_RB_RELEASE_RESIDENCE_UNRESOLVED":
    case "MEDICAID_RB_RELEASE_OVERRIDE_CONFLICT":
    case "MEDICAID_ADMISSION_IDENTITY_MISMATCH":
    case "MEDICAID_RB_ARRANGEMENT_IDENTITY_MISMATCH":
    case "MEDICAID_RB_ARRANGEMENT_CONTRACT_UNVERIFIED":
    case "MEDICAID_RB_ARRANGEMENT_STATE_UNVERIFIED":
    case "MEDICAID_RB_ARRANGEMENT_OUTSIDE_SERVICE_RANGE":
    case "MEDICAID_RB_ARRANGEMENT_DATE_MISMATCH":
    case "MEDICAID_RB_FACILITY_IDENTITY_MISSING":
    case "MEDICAID_RB_RELEASE_RESIDENCE_READER_UNBOUND":
    case "MEDICAID_LOC_PERIOD_TRANSACTION_READER_UNBOUND":
      return "Current clinical, arrangement, or residence evidence does not establish a safe day disposition. Review the admission and Room & Board arrangements.";
    case "MEDICAID_RB_ADMISSION_END_PENDING":
    case "MEDICAID_RB_ADMISSION_END_UNVERIFIED":
      return "The admission discharge or stay end is pending or unverified. Reconcile the admission and stay evidence before releasing any Room & Board days.";
    case "MEDICAID_CLAIM_VERSION_REQUIRED":
    case "STALE_VERSION":
    case "MEDICAID_RB_DAY_CONSUMPTION_CONFLICT":
      return "The claim or a Room & Board day changed. Reload the claim and review its current ownership before retrying.";
    default:
      return null;
  }
}

export function MedicaidClaimWorkbench(): JSX.Element {
  const client = useApiClient();
  const location = useLocation();
  const navigate = useNavigate();
  const stepUpOwner = useStepUpOwner();
  const returningFromStepUp = useStepUpReturn(stepUpOwner, CLAIM_ABANDON_STEP_UP_ACTIONS);
  const abandonStepUpDraftKey = stepUpDraftKey(
    stepUpOwner,
    CLAIM_ABANDON_STEP_UP_ACTION,
    CLAIM_ABANDON_STEP_UP_RESOURCE,
  );
  const [abandonStepUpDraft] = useState<ClaimAbandonStepUpDraft | null>(() => {
    if (!returningFromStepUp) return null;
    const draft = peekStepUpDraft<ClaimAbandonStepUpDraft>(abandonStepUpDraftKey);
    return draft && Array.isArray(draft.claimIds) && typeof draft.reason === "string"
      ? draft
      : null;
  });
  const stepUpRestoreApplied = useRef(false);
  const [rows, setRows] = useState<ClaimRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [state, setState] = useState("");
  const [kind, setKind] = useState("");
  const [serviceState, setServiceState] = useState("");
  const [mcoId, setMcoId] = useState("");
  const [patientId, setPatientId] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedPreviewId, setSelectedPreviewId] = useState<string | null>(null);
  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const [abandonReason, setAbandonReason] = useState("");

  const load = useCallback(
    async (cursor?: string | null, append = false) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      const query: Record<string, string | number> = { limit: 50 };
      if (state) query.state = state;
      if (kind) query.kind = kind;
      if (serviceState) query.serviceState = serviceState.toUpperCase();
      if (mcoId.trim()) query.mcoId = mcoId.trim();
      if (patientId.trim()) query.patientId = patientId.trim();
      if (cursor) query.cursor = cursor;
      const res = await client.GET("/api/v1/medicaid-claims", { params: { query } } as never);
      if (res.error) {
        setError("The Medicaid claim list is unavailable — you may lack billing visibility.");
        setLoading(false);
        setLoadingMore(false);
        return;
      }
      const page = res.data as unknown as ClaimPage | undefined;
      const items = page?.items ?? [];
      setRows((current) => (append ? [...current, ...items] : items));
      setNextCursor(page?.nextCursor ?? null);
      setHasMore(Boolean(page?.hasMore));
      if (!append) {
        setSelected(new Set());
        setSelectedPreviewId(items[0]?.id ?? null);
      }
      setLoading(false);
      setLoadingMore(false);
    },
    [client, state, kind, serviceState, mcoId, patientId],
  );

  useEffect(() => {
    void load(null, false);
  }, [load]);

  useEffect(() => {
    if (
      !returningFromStepUp ||
      !abandonStepUpDraft ||
      stepUpRestoreApplied.current ||
      loading ||
      error
    ) {
      return;
    }
    stepUpRestoreApplied.current = true;
    const visibleClaimIds = new Set(rows.map((row) => row.id));
    const restoredClaimIds = abandonStepUpDraft.claimIds.filter((id) => visibleClaimIds.has(id));
    setSelected(new Set(restoredClaimIds));
    setAbandonReason(abandonStepUpDraft.reason);
    setAbandonConfirmOpen(true);
    clearStepUpDraft(abandonStepUpDraftKey);
    if (restoredClaimIds.length !== abandonStepUpDraft.claimIds.length) {
      setActionError(
        "Some previously selected claims are no longer in the current results. Review the visible selection before confirming.",
      );
    }
  }, [returningFromStepUp, abandonStepUpDraft, loading, error, rows, abandonStepUpDraftKey]);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // §5.1: bulk actions are limited to validate-now and abandon. Each claim is its own request (the server
  // enforces per-claim ABAC + If-Match); one failure does not abort the rest, it is counted and reported.
  const runBulk = useCallback(
    async (mode: "validate" | "abandon", reason?: string) => {
      const targets = rows.filter((r) => selected.has(r.id));
      if (targets.length === 0) return;
      const needsRbReason =
        mode === "abandon" &&
        targets.some((claim) => isRbClaim(claim) && canAbandonClaimFromWorkbench(claim));
      if (needsRbReason && (!reason || reason.trim().length < 40)) {
        setActionError("Enter a reason of at least 40 characters to release Room & Board days.");
        return;
      }
      setBusy(true);
      setActionError(null);
      setActionNotice(null);
      let failed = 0;
      let unknown = 0;
      const abandonmentBlockers = new Set<string>();
      let succeeded = 0;
      let releasedDays = 0;
      let billableDays = 0;
      let excludedDays = 0;
      let voidedDays = 0;
      try {
        for (const claim of targets) {
          if (mode === "abandon" && !canAbandonClaimFromWorkbench(claim)) {
            failed += 1;
            continue;
          }
          const init =
            mode === "abandon"
              ? {
                  params: { path: { id: claim.id }, header: { "If-Match": String(claim.version) } },
                  headers: freshIdempotencyKeyHeaders(),
                }
              : // A validation run checks the claim as it is now: never replay an earlier (lost-reply) answer.
                { params: { path: { id: claim.id } }, headers: freshIdempotencyKeyHeaders() };
          const path =
            mode === "abandon"
              ? "/api/v1/medicaid-claims/{id}/abandon"
              : "/api/v1/medicaid-claims/{id}/validate";
          const request = mode === "abandon" && reason ? { ...init, body: { reason } } : init;
          let response: {
            error?: unknown;
            data?: {
              roomAndBoardRelease?: {
                releasedDayCount: number;
                billableDayCount: number;
                excludedDayCount: number;
                voidedDayCount: number;
              };
            };
          };
          try {
            response = (await client.POST(path as never, request as never)) as typeof response;
          } catch {
            // A lost response does not prove that the server did not commit. Keep it separate from
            // explicit refusals so the operator reviews refreshed state before choosing to retry.
            unknown += 1;
            continue;
          }
          const err = response.error;
          if (err) {
            const stepUp =
              mode === "abandon"
                ? stepUpRedirectFor(err, `${location.pathname}${location.search}`)
                : null;
            if (stepUp) {
              stashStepUpDraft(abandonStepUpDraftKey, {
                claimIds: targets.map((target) => target.id),
                reason: reason ?? "",
              } satisfies ClaimAbandonStepUpDraft);
              navigate(stepUp);
              return;
            }
            failed += 1;
            const envelope =
              typeof err === "object" && err !== null && "error" in err
                ? (err as { error?: { code?: unknown } }).error
                : undefined;
            if (typeof envelope?.code === "string") {
              const blocker = abandonmentBlocker(envelope.code);
              if (blocker) abandonmentBlockers.add(blocker);
            }
          } else {
            succeeded += 1;
            const release = response.data?.roomAndBoardRelease;
            if (release) {
              releasedDays += release.releasedDayCount;
              billableDays += release.billableDayCount;
              excludedDays += release.excludedDayCount;
              voidedDays += release.voidedDayCount;
            }
          }
        }
      } finally {
        setBusy(false);
      }
      setAbandonConfirmOpen(false);
      setAbandonReason("");
      if (mode === "abandon" && succeeded > 0) {
        const claimLabel = `${succeeded} claim${succeeded === 1 ? "" : "s"} reached state ABANDONED`;
        const releaseLabel =
          releasedDays > 0
            ? ` ${releasedDays} Room & Board day${releasedDays === 1 ? " was" : "s were"} re-evaluated: ${billableDays} billable, ${excludedDays} excluded, ${voidedDays} voided.`
            : " Historical claim evidence remains available.";
        setActionNotice(`${claimLabel}.${releaseLabel}`);
      }
      if (failed > 0 || unknown > 0) {
        const blockerText = [...abandonmentBlockers].join(" ");
        const messages: string[] = [];
        if (failed > 0) {
          messages.push(
            `${failed} of ${targets.length} claim${targets.length === 1 ? "" : "s"} could not be ${
              mode === "abandon" ? "abandoned" : "validated"
            } — ${blockerText || "check each claim's state and your permissions."}`,
          );
        }
        if (unknown > 0) {
          messages.push(
            `The outcome is unknown for ${unknown} request${unknown === 1 ? "" : "s"} because no response was received. The workbench will refresh; review each claim's current state and history before retrying.`,
          );
        }
        if (succeeded > 0) {
          messages.push(
            "Other selected claims may already have been processed; review the refreshed list.",
          );
        }
        setActionError(messages.join(" "));
      }
      void load();
    },
    [
      client,
      rows,
      selected,
      load,
      location.pathname,
      location.search,
      navigate,
      abandonStepUpDraftKey,
    ],
  );

  const selectedClaims = useMemo(
    () => rows.filter((row) => selected.has(row.id)),
    [rows, selected],
  );
  const selectionHasRb = selectedClaims.some(isRbClaim);
  const selectionHasUnsupportedRb = selectedClaims.some(
    (claim) => isRbClaim(claim) && !ABANDONABLE.has(claim.state),
  );

  const selectionCount = selected.size;
  const selectedPreview = useMemo(
    () => rows.find((row) => row.id === selectedPreviewId) ?? null,
    [rows, selectedPreviewId],
  );
  const activeFilterCount =
    (state ? 1 : 0) +
    (kind ? 1 : 0) +
    (serviceState.trim() ? 1 : 0) +
    (mcoId.trim() ? 1 : 0) +
    (patientId.trim() ? 1 : 0);
  const clearFilters = (): void => {
    setState("");
    setKind("");
    setServiceState("");
    setMcoId("");
    setPatientId("");
  };

  return (
    <WorkQueueLayout
      header={
        <PageHeader
          title="Medicaid Claims"
          actions={
            <>
              <a href="/medicaid/billing/ar-dashboard" style={linkButtonStyle}>
                AR dashboard
              </a>
              <a href="/medicaid/billing/claims/new" style={primaryLinkButtonStyle}>
                Assemble claim
              </a>
            </>
          }
        >
          <div style={{ color: "var(--color-on-surface-variant)", fontSize: "0.875rem" }}>
            Filter, validate, abandon, and open Medicaid claims in the current organization scope.
          </div>
          <div style={{ marginTop: "0.75rem" }}>
            <MedicaidBillingTabs />
          </div>
          <div style={{ marginTop: "0.75rem" }}>
            <ClaimsBillingNotice />
          </div>
        </PageHeader>
      }
      filters={
        <div style={{ display: "flex", flexDirection: "column" }}>
          <FilterBar
            activeFilterCount={activeFilterCount}
            onClear={activeFilterCount > 0 ? clearFilters : undefined}
            actions={
              <div
                style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}
              >
                <Button
                  size="sm"
                  tone="secondary"
                  disabled={selectionCount === 0 || busy}
                  loading={busy}
                  onClick={() => void runBulk("validate")}
                >
                  Validate now
                </Button>
                <Button
                  size="sm"
                  tone="secondary"
                  disabled={selectionCount === 0 || busy || selectionHasUnsupportedRb}
                  loading={busy}
                  onClick={() => {
                    setActionError(null);
                    setActionNotice(null);
                    setAbandonConfirmOpen(true);
                  }}
                >
                  Abandon
                </Button>
                <span style={mutedStyle}>
                  {selectionCount === 0 ? "No claims selected" : `${selectionCount} selected`}
                </span>
                {selectionHasUnsupportedRb ? (
                  <span role="status" style={mutedStyle}>
                    Remove submitted or unsupported Room &amp; Board claims from the selection to
                    enable abandonment.
                  </span>
                ) : null}
              </div>
            }
          >
            <label className="wx-filter-field">
              <span>State</span>
              <select
                className="wx-select"
                aria-label="Filter by claim state"
                value={state}
                onChange={(e) => setState(e.target.value)}
              >
                {STATE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="wx-filter-field">
              <span>Kind</span>
              <select
                className="wx-select"
                aria-label="Filter by kind"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                {KIND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="wx-filter-field" style={{ flex: "0 0 7rem", minWidth: "7rem" }}>
              <span>Service state</span>
              <input
                aria-label="Service state"
                value={serviceState}
                maxLength={2}
                placeholder="OR"
                onChange={(e) => setServiceState(e.target.value)}
                style={{ minHeight: "2.5rem", width: "100%" }}
              />
            </label>
            <div style={{ minWidth: "12rem" }}>
              <MdmEntityLookupField kind="payer" label="MCO" value={mcoId} onChange={setMcoId} />
            </div>
            <div style={{ minWidth: "12rem" }}>
              <PatientLookupField label="Patient" value={patientId} onChange={setPatientId} />
            </div>
          </FilterBar>
          {abandonConfirmOpen ? (
            <section
              aria-label="Confirm claim abandonment"
              style={{
                margin: "0 1.5rem 0.75rem",
                padding: "1rem",
                border: "1px solid var(--color-outline-variant)",
                borderRadius: "0.5rem",
              }}
            >
              <p style={{ marginTop: 0 }}>
                Confirm abandonment. The original claim and billing history will be retained.
                {selectionHasRb
                  ? " Room & Board ownership release is available only for never-submitted drafts with no submission or acknowledgment evidence. Eligible days will be re-evaluated; released days may not remain billable."
                  : " This action does not delete historical billing evidence."}
              </p>
              {selectionHasRb ? (
                <label style={{ display: "block", marginBottom: "0.75rem" }}>
                  <span>Reason for correcting this Room &amp; Board draft</span>
                  <textarea
                    aria-label="Reason for Room and Board draft abandonment"
                    value={abandonReason}
                    maxLength={500}
                    onChange={(event) => setAbandonReason(event.target.value)}
                    placeholder="Explain the billing correction without including clinical details or patient identifiers."
                    style={{ ...inputStyle, display: "block", minHeight: "5rem", width: "100%" }}
                  />
                  <span style={mutedStyle}>
                    {abandonReason.trim().length}/40 minimum characters
                  </span>
                </label>
              ) : null}
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <Button
                  size="sm"
                  tone="secondary"
                  disabled={busy || (selectionHasRb && abandonReason.trim().length < 40)}
                  loading={busy}
                  onClick={() => void runBulk("abandon", abandonReason)}
                >
                  Confirm abandonment
                </Button>
                <Button
                  size="sm"
                  tone="secondary"
                  disabled={busy}
                  onClick={() => {
                    setAbandonConfirmOpen(false);
                    setAbandonReason("");
                  }}
                >
                  Cancel
                </Button>
              </div>
            </section>
          ) : null}
          {actionNotice ? (
            <p
              role="status"
              aria-live="polite"
              style={{ ...mutedStyle, padding: "0 1.5rem 0.75rem" }}
            >
              {actionNotice} <a href="/medicaid/billing/claims/new">Open claim assembly</a> or{" "}
              <a href="/medicaid/billing/rb-arrangements">review R&amp;B arrangements</a>.
            </p>
          ) : null}
          {actionError ? (
            <p
              role="alert"
              aria-live="assertive"
              style={{ ...alertStyle, padding: "0 1.5rem 0.75rem" }}
            >
              {actionError}
            </p>
          ) : null}
        </div>
      }
      table={
        loading ? (
          <div style={{ padding: "3rem 1.5rem", textAlign: "center" }}>
            <LoadingSpinner />
          </div>
        ) : error ? (
          <div style={{ padding: "2rem 1.5rem" }}>
            <EmptyState title="Unavailable" description={error} />
          </div>
        ) : rows.length === 0 ? (
          <div style={{ padding: "2rem 1.5rem" }}>
            <EmptyState
              title="No claims"
              description="No Medicaid claims match these filters. Assemble a claim to begin."
              action={
                activeFilterCount > 0 ? (
                  <Button size="sm" tone="secondary" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : (
                  <a href="/medicaid/billing/claims/new" style={primaryLinkButtonStyle}>
                    Assemble claim
                  </a>
                )
              }
            />
          </div>
        ) : (
          <div style={{ width: "100%", overflowX: "auto", padding: "0 1.5rem 1.5rem" }}>
            <table style={{ ...tableStyle, fontSize: "0.875rem" }}>
              <thead>
                <tr style={headRowStyle}>
                  <th style={{ ...th, width: "2.5rem" }}>
                    <span style={visuallyHidden}>Select</span>
                  </th>
                  <th style={th}>Control #</th>
                  <th style={th}>Patient</th>
                  <th style={th}>State</th>
                  <th style={th}>Kind</th>
                  <th style={th}>TOB</th>
                  <th style={th}>Service dates</th>
                  <th style={th}>MCO</th>
                  <th style={th}>Status</th>
                  <th style={th}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const active = r.id === selectedPreviewId;
                  return (
                    <tr
                      key={r.id}
                      tabIndex={0}
                      style={{
                        ...enhancedRowLine,
                        background: active ? "var(--color-primary-tint)" : "transparent",
                        cursor: "pointer",
                      }}
                      className="wx-data-row-interactive"
                      onClick={() => setSelectedPreviewId(r.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedPreviewId(r.id);
                        }
                      }}
                    >
                      <td
                        style={td}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(r.id)}
                          onChange={() => toggle(r.id)}
                          aria-label={`Select claim ${r.medicaidClaimControlNumber}`}
                        />
                      </td>
                      <td style={tdMono}>
                        <a href={`/medicaid/billing/claims/${r.id}`} style={linkMonoStyle}>
                          {r.medicaidClaimControlNumber}
                        </a>
                      </td>
                      <td style={tdMono}>{shortId(r.patientId)}</td>
                      <td style={td}>{r.serviceState}</td>
                      <td style={td}>{kindLabel(r.kind)}</td>
                      <td style={tdMono}>{r.tob}</td>
                      <td style={{ ...td, fontVariantNumeric: "tabular-nums" }}>
                        {shortDate(r.serviceFrom)} → {shortDate(r.serviceTo)}
                      </td>
                      <td style={tdMono}>
                        {r.mcoId
                          ? `MCO assignment ${shortId(r.mcoId)} · unverified`
                          : "Program unresolved"}
                      </td>
                      <td style={td}>
                        <StatusPill
                          label={humanize(r.state)}
                          tone={toneOf(CLAIM_STATE_TONE, r.state)}
                        />
                      </td>
                      <td style={{ ...td, fontVariantNumeric: "tabular-nums" }}>
                        {shortDate(r.updatedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <CursorPagination
              loadedCount={rows.length}
              hasNextPage={hasMore}
              onNextPage={() => void load(nextCursor, true)}
              loading={loadingMore}
              noun="claims"
            />
          </div>
        )
      }
      detail={
        selectedPreview ? (
          <RightDetailPanel
            title="Claim Preview"
            onClose={() => setSelectedPreviewId(null)}
            hideScrollbar
          >
            <ClaimPreview claim={selectedPreview} />
          </RightDetailPanel>
        ) : null
      }
      fullPageScroll
    />
  );
}

function ClaimPreview({ claim }: { claim: ClaimRow }): JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <header style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
        <a href={`/medicaid/billing/claims/${claim.id}`} style={linkMonoStyle}>
          {claim.medicaidClaimControlNumber}
        </a>
        <StatusPill label={humanize(claim.state)} tone={toneOf(CLAIM_STATE_TONE, claim.state)} />
      </header>
      <SummaryGrid>
        <Field label="Patient" value={shortId(claim.patientId)} mono />
        <Field label="Service state" value={claim.serviceState} />
        <Field label="Kind" value={kindLabel(claim.kind)} />
        <Field label="TOB" value={claim.tob} mono />
        <Field
          label="Service dates"
          value={`${shortDate(claim.serviceFrom)} to ${shortDate(claim.serviceTo)}`}
        />
        <Field
          label="Program assignment"
          value={claim.mcoId ? `MCO ${shortId(claim.mcoId)} (unverified)` : "Unresolved"}
          mono={Boolean(claim.mcoId)}
        />
        <Field label="Updated" value={shortDate(claim.updatedAt)} />
        <Field label="Version" value={claim.version.toLocaleString()} />
      </SummaryGrid>
      <a href={`/medicaid/billing/claims/${claim.id}`} style={primaryLinkButtonStyle}>
        Open editor
      </a>
    </div>
  );
}

const headRowStyle = {
  borderBottom: "1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)",
  background: "var(--color-surface-low)",
};
const enhancedRowLine = {
  ...rowLine,
  borderTop: "none",
  borderBottom: "1px solid color-mix(in srgb, var(--color-outline-variant) 30%, transparent)",
};
const linkButtonStyle = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: "2rem",
  padding: "0.35rem 0.7rem",
  borderRadius: "9999px",
  background: "var(--color-surface-container)",
  color: "var(--color-on-surface)",
  fontSize: "0.75rem",
  fontWeight: 650,
  textDecoration: "none",
};
const primaryLinkButtonStyle = {
  ...linkButtonStyle,
  background: "var(--color-primary)",
  color: "var(--color-on-primary)",
};
