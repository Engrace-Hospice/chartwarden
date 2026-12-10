import {
  CeremonyModal,
  ClaimsBillingNotice,
  DetailPageLayout,
  EmptyState,
  Glyph,
  LoadingSpinner,
  PageHeader,
  StatusPill,
  useApiClient,
  useClaimsBilling,
} from "@chartwarden/ui";
import type { JSX } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
// apps/web/src/modules/24-billing-medicaid — M24, the MEDICAID CLAIM EDITOR (R2, §5.1 #3, #7, #10). The
// single-claim surface: the claim_line projection (rev/Q code, LOC, units, rate — with the R&B lines called
// out), the R&B context panel, the COB context panel (populated only when the claim carries an M23 Medicare
// primary), the latest validation summary with a deep-link into the worklist, and the submission/ack
// timeline links. It also hosts the §10 ceremonies: Submit (#7 — control-number + channel + MCO + latest
// validation outcome + step-up) and the Replace/Void builder (#10 — TOB 817/818, reason ≥40 chars + step-up).
// Reads GET /api/v1/medicaid-claims/{id} (+ /lines); writes POST :submit / :replace / :void carrying the
// claim version as If-Match (§2.5 optimistic concurrency). The server is the only authz point (ADR-0030):
// a 409 STALE_VERSION (stale), 422 (validation), 503 (adapter/seam unbound — the Phase-1 ADAPTER_NOT_WIRED deferral) or
// 401/403 (step-up) surfaces INLINE (role="alert"), never a toast. Lantern: DetailPageLayout + No-Line table.
import { MedicaidBillingTabs } from "../../shell/medicaid-billing-tabs";
import {
  stashStepUpDraft,
  stepUpDraftKey,
  stepUpRedirectFor,
  takeStepUpDraft,
} from "../../shell/step-up-redirect";
import { useStepUpOwner, useStepUpReturn } from "../../shell/use-step-up-return";
import {
  CLAIM_STATE_TONE,
  VALIDATION_OUTCOME_TONE,
  humanize,
  kindLabel,
  money,
  shortDate,
  shortId,
  tobLabel,
  toneOf,
} from "./medicaid-status";
import {
  Card,
  Field,
  SummaryGrid,
  alertStyle,
  disabledButtonStyle,
  ghostButtonStyle,
  linkMonoStyle,
  linkStyle,
  mutedStyle,
  primaryButtonStyle,
  rowLine,
  sectionTitleStyle,
  tableStyle,
  td,
  tdMono,
  tdNum,
  textareaStyle,
  th,
  thNum,
} from "./medicaid-ui";

interface ClaimDetail {
  id: string;
  providerEntityId: string;
  patientId: string;
  admissionId: string;
  serviceState: string;
  kind: string;
  tob: string;
  serviceFrom: string;
  serviceTo: string;
  mcoId: string | null;
  medicareClaimId: string | null;
  rbArrangementId: string | null;
  replacesClaimId?: string | null;
  replacedByClaimId?: string | null;
  adjustmentSuccessor?: { id: string; tob: string; state: string } | null;
  adjustmentLineageConflict?: boolean;
  financialReconciliationRequired?: boolean;
  medicaidClaimControlNumber: string;
  state: string;
  version: number;
  validationRunIdLatest: string | null;
  eligibilityOutcomeSnapshot: string | null;
  electronicSubmissionRefusal: string | null;
  routeReadiness: {
    serviceState: string;
    programKind: "managed_care" | "unresolved";
    programAssignmentVerified: false;
    requestedChannel: "cco_clearinghouse" | null;
    localPreparationAvailable: true;
    transportConfigured: boolean;
    providerEnrollmentVerified: false;
    tradingPartnerCertificationVerified: false;
    outboundFormat: "unverified";
    submissionAvailable: false;
    status:
      | "transport_unconfigured"
      | "certification_pending"
      | "unsupported_program_route"
      | "unsupported_state_program";
    reasonCode: string;
    message: string;
  };
  createdAt: string;
  updatedAt: string;
}

interface PatientSummary {
  firstName: string;
  lastName: string;
}

interface ClaimLine {
  id: string;
  lineNumber: number;
  serviceDate: string;
  revenueCode: string;
  qCode: string;
  levelOfCare: string;
  units: number;
  rateAtAssemblyCents: number;
  chargesCents: number;
  cobPaidCents: number | null;
  isRb: boolean;
  rbDayId: string | null;
}

interface ReplacementLinePreview {
  lineNumber: number;
  serviceDate: string;
  revenueCode: string;
  qCode: string;
  levelOfCare: string;
  units: number;
  rateAtAssemblyCents: number;
  chargesCents: number;
  rbDayId: string | null;
}

interface ReplacementPreview {
  status: "reviewable" | "blocked";
  originalClaimId: string;
  originalVersion: number;
  originalState: string;
  replacementTob: string | null;
  previewDigest: string | null;
  externalQualification: "not_qualified";
  originalLines: readonly ReplacementLinePreview[];
  proposedLines: readonly ReplacementLinePreview[];
  originalChargesCents: number | null;
  originalPaidAmountCents: number | null;
  proposedChargesCents: number | null;
  retainedDays: readonly string[];
  removedDays: readonly string[];
  addedDays: readonly string[];
  unresolvedDates: readonly string[];
  changedLines: readonly { rbDayId: string; fields: readonly string[] }[];
  blockers: readonly { code: string; message: string }[];
  persistedSuccessor: { id: string; state: string } | null;
}

type Ceremony = "submit" | "replace" | "void" | "cancel_adjustment" | null;
type StepUpDraft = {
  readonly claimId: string;
  readonly mode: Exclude<Ceremony, null>;
  readonly reason: string;
};

const REASON_MIN = 40;
const ADJUSTMENT_STEP_UP_ACTION = "m24.claim.adjustment";
const ADJUSTMENT_STEP_UP_ACTIONS = [ADJUSTMENT_STEP_UP_ACTION] as const;

async function getReplacementPreview(
  client: unknown,
  id: string,
): Promise<{ data?: unknown; error?: unknown }> {
  const replacementClient = client as {
    GET(
      path: string,
      options: { params: { path: { id: string } } },
    ): Promise<{ data?: unknown; error?: unknown }>;
  };
  return replacementClient.GET("/api/v1/medicaid-claims/{id}/replacement-preview", {
    params: { path: { id } },
  });
}
/** §2.2: submission is only offered from READY (the validated, eligibility-fresh state). */
const SUBMITTABLE = new Set(["READY"]);
const NO_GATEWAY_CODE = "MEDICAID_STATE_NO_ELECTRONIC_GATEWAY";
/** Technical acknowledgments do not establish payer adjudication. */
const VOIDABLE = new Set(["PAID"]);

export function MedicaidClaimEditor(): JSX.Element {
  const client = useApiClient();
  const { claimId } = useParams<{ claimId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const stepUpOwner = useStepUpOwner();
  const returningFromStepUp = useStepUpReturn(stepUpOwner, ADJUSTMENT_STEP_UP_ACTIONS);
  const [claim, setClaim] = useState<ClaimDetail | null>(null);
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [lines, setLines] = useState<ClaimLine[]>([]);
  const [linesDegraded, setLinesDegraded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [ceremony, setCeremony] = useState<Ceremony>(null);
  const [reason, setReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [replacementPreview, setReplacementPreview] = useState<ReplacementPreview | null>(null);
  const [replacementPreviewLoading, setReplacementPreviewLoading] = useState(false);
  const [preparedAdjustment, setPreparedAdjustment] = useState<{
    readonly sourceClaimId: string;
    readonly adjustmentId: string;
    readonly kind: "replacement" | "void";
  } | null>(null);
  const [adjustmentNotice, setAdjustmentNotice] = useState<string | null>(null);
  const writeInFlight = useRef(false);
  const activeClaimId = useRef(claimId);
  activeClaimId.current = claimId;
  const previousClaimId = useRef(claimId);
  const loadGeneration = useRef(0);
  const [busy, setBusy] = useState(false);
  // ADR-0110 — submit / replace are new claims-billing work (void stays open): paused without the add-on. Submitting
  // a void claim (TOB 818) is not paused: the server lets it through.
  const claimsBilling = useClaimsBilling();

  const load = useCallback(async () => {
    if (!claimId) return;
    const generation = ++loadGeneration.current;
    setLoading(true);
    setError(null);
    setLinesDegraded(false);
    const [detailRes, linesRes] = await Promise.all([
      client.GET("/api/v1/medicaid-claims/{id}", { params: { path: { id: claimId } } }),
      client.GET("/api/v1/medicaid-claims/{id}/lines", { params: { path: { id: claimId } } }),
    ]);
    if (generation !== loadGeneration.current) return;
    if (detailRes.error) {
      setError("Claim not found, or you lack scope for this provider entity.");
      setLoading(false);
      return;
    }
    const detail = detailRes.data as unknown as ClaimDetail;
    setClaim(detail);
    if (linesRes.error) setLinesDegraded(true);
    else setLines((linesRes.data as unknown as ClaimLine[]) ?? []);
    setLoading(false);
    // Fetched after (not alongside) the claim, since the patient id only becomes known once the
    // claim loads — resolves the "Patient" field to a name instead of a raw id (§5.1's own
    // convention elsewhere, e.g. the M14 IDG History patient banner).
    const pRes = await client.GET("/api/v1/patients/{id}", {
      params: { path: { id: detail.patientId } },
    });
    if (generation === loadGeneration.current && pRes.data)
      setPatient(pRes.data as unknown as PatientSummary);
  }, [client, claimId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (previousClaimId.current !== claimId) {
      previousClaimId.current = claimId;
      setAdjustmentNotice(null);
      setPreparedAdjustment(null);
      setCeremony(null);
      setReason("");
      setActionError(null);
      setReplacementPreview(null);
      setReplacementPreviewLoading(false);
      setPatient(null);
      setLines([]);
      setBusy(false);
      writeInFlight.current = false;
    }
  }, [claimId]);

  const closeCeremony = useCallback(() => {
    setCeremony(null);
    setReason("");
    setActionError(null);
    setReplacementPreview(null);
  }, []);

  const refreshReplacementPreview = useCallback(async () => {
    if (!claim) return;
    setReplacementPreview(null);
    setActionError(null);
    setReplacementPreviewLoading(true);
    try {
      const result = await getReplacementPreview(client, claim.id);
      if (result.error) {
        const envelope = (result.error as { error?: { code?: string } }).error;
        setActionError(replacementErrorMessage(envelope?.code));
      } else if (result.data) {
        setReplacementPreview(result.data as unknown as ReplacementPreview);
      }
    } catch {
      setActionError(
        "The replacement review could not be refreshed. Reload the claim and try again.",
      );
    } finally {
      setReplacementPreviewLoading(false);
    }
  }, [claim, client]);

  const openReplacement = useCallback(async () => {
    if (!claim) return;
    setCeremony("replace");
    setReason("");
    setActionError(null);
    await refreshReplacementPreview();
  }, [claim, refreshReplacementPreview]);

  useEffect(() => {
    if (!returningFromStepUp || !claim || !claimId) return;
    const draftKey = stepUpDraftKey(stepUpOwner, ADJUSTMENT_STEP_UP_ACTION, claimId);
    if (!draftKey) return;
    const draft = takeStepUpDraft<StepUpDraft>(draftKey);
    if (!draft || draft.claimId !== claim.id) return;
    setReason(draft.reason);
    setActionError(null);
    setCeremony(draft.mode);
    if (draft.mode !== "replace") return;

    // A preview digest may have gone stale while the operator re-authenticated. Always fetch current
    // source facts again, then require a fresh explicit confirmation; never replay the write.
    void refreshReplacementPreview();
  }, [returningFromStepUp, claim, claimId, stepUpOwner, refreshReplacementPreview]);

  const runWrite = useCallback(
    async (mode: Exclude<Ceremony, null>) => {
      if (!claim) return;
      if (writeInFlight.current) return;
      if (mode !== "submit" && reason.trim().length < REASON_MIN) {
        setActionError(`Provide a reason of at least ${REASON_MIN} characters.`);
        return;
      }
      writeInFlight.current = true;
      setBusy(true);
      setActionError(null);
      const init = {
        params: { path: { id: claim.id }, header: { "If-Match": String(claim.version) } },
        body:
          mode === "submit"
            ? {}
            : mode === "replace"
              ? { reason: reason.trim(), previewDigest: replacementPreview?.previewDigest ?? "" }
              : { reason: reason.trim() },
      };
      const path =
        mode === "submit"
          ? "/api/v1/medicaid-claims/{id}/submit"
          : mode === "replace"
            ? "/api/v1/medicaid-claims/{id}/replace"
            : mode === "void"
              ? "/api/v1/medicaid-claims/{id}/void"
              : "/api/v1/medicaid-claims/{id}/abandon";
      let result: {
        data?: unknown;
        error?: unknown;
        response?: Response;
      };
      try {
        result = (await client.POST(path as never, init as never)) as typeof result;
      } catch {
        writeInFlight.current = false;
        if (activeClaimId.current !== claim.id) return;
        setBusy(false);
        setActionError(
          "The request outcome is unknown. Reload the claim and review its history before retrying.",
        );
        return;
      }
      writeInFlight.current = false;
      if (activeClaimId.current !== claim.id) return;
      setBusy(false);
      const { data, error: err, response } = result;
      if (err) {
        const stepUpPath = stepUpRedirectFor(err, `${location.pathname}${location.search}`);
        if (stepUpPath) {
          const draftKey = stepUpDraftKey(stepUpOwner, ADJUSTMENT_STEP_UP_ACTION, claim.id);
          stashStepUpDraft(draftKey, {
            claimId: claim.id,
            mode,
            reason: reason.trim(),
          } satisfies StepUpDraft);
          setCeremony(null);
          setActionError(null);
          navigate(stepUpPath);
          return;
        }
        const env = (err as { error?: { code?: string; message?: string } }).error;
        if (mode === "replace" && env?.code === "MEDICAID_REPLACEMENT_PREVIEW_STALE") {
          // The reviewed digest is no longer safe to confirm. Clear it so the write remains disabled
          // until the operator explicitly refreshes and reviews current authoritative facts.
          setReplacementPreview(null);
        }
        // Preserve the server's stable state/program readiness reason without guessing a manual route.
        setActionError(
          env?.code === NO_GATEWAY_CODE && env.message
            ? env.message
            : writeErrorMessage(response?.status, env?.code, mode),
        );
        return;
      }
      if (mode === "cancel_adjustment") {
        setAdjustmentNotice(
          "The local adjustment draft was cancelled. Its original claim and Room & Board ownership remain unchanged.",
        );
      }
      if (
        (mode === "replace" || mode === "void") &&
        data &&
        typeof data === "object" &&
        "id" in data
      ) {
        const nextId = (data as { id?: unknown }).id;
        if (typeof nextId === "string") {
          setPreparedAdjustment({
            sourceClaimId: claim.id,
            adjustmentId: nextId,
            kind: mode === "replace" ? "replacement" : "void",
          });
        }
      }
      closeCeremony();
      void load();
    },
    [
      claim,
      reason,
      replacementPreview,
      client,
      closeCeremony,
      load,
      location.pathname,
      location.search,
      navigate,
      stepUpOwner,
    ],
  );

  if (!claimId) return <EmptyState title="No claim" description="No claim was specified." />;
  if (loading) return <LoadingSpinner />;
  if (error || !claim) return <EmptyState title="Unavailable" description={error ?? "No claim."} />;

  const canSubmit =
    SUBMITTABLE.has(claim.state) &&
    claim.routeReadiness.submissionAvailable &&
    !claim.electronicSubmissionRefusal &&
    !claim.replacesClaimId &&
    claim.tob !== "817" &&
    claim.tob !== "818";
  const canCancelAdjustment =
    claim.state === "DRAFT" &&
    claim.replacesClaimId != null &&
    (claim.tob === "817" || claim.tob === "818");
  const canVoid =
    VOIDABLE.has(claim.state) &&
    !claim.financialReconciliationRequired &&
    !claim.replacedByClaimId &&
    !claim.adjustmentSuccessor &&
    !claim.adjustmentLineageConflict &&
    !claim.replacesClaimId &&
    claim.tob !== "817" &&
    claim.tob !== "818";
  const canReplace =
    claim.state === "PAID" &&
    claim.kind === "rb_only" &&
    !claim.financialReconciliationRequired &&
    !claim.replacedByClaimId &&
    !claim.adjustmentSuccessor &&
    !claim.adjustmentLineageConflict &&
    !claim.replacesClaimId &&
    claim.tob !== "817" &&
    claim.tob !== "818";
  const submitPaused = claimsBilling.blocked && claim.tob !== "818";
  const totalCharges = lines.reduce((acc, l) => acc + l.chargesCents, 0);
  const rbLines = lines.filter((l) => l.isRb);
  const cobPaidValues = lines.map((line) => line.cobPaidCents);
  const cobPaid =
    cobPaidValues.length > 0 && cobPaidValues.every((value) => value !== null)
      ? cobPaidValues.reduce((sum, value) => sum + (value ?? 0), 0)
      : null;

  return (
    <DetailPageLayout
      header={
        <PageHeader
          title="Medicaid Claim"
          actions={
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
              <StatusPill
                label={humanize(claim.state)}
                tone={toneOf(CLAIM_STATE_TONE, claim.state)}
              />
              <a href={`/admin/medicaid-billing-audit/${claim.id}`} style={linkStyle}>
                Surveyor view
              </a>
              <button
                type="button"
                disabled={!canSubmit || submitPaused}
                onClick={() => setCeremony("submit")}
                style={canSubmit && !submitPaused ? primaryButtonStyle : disabledButtonStyle}
              >
                Submit
              </button>
              <button
                type="button"
                disabled={!canReplace}
                title={
                  canReplace
                    ? "Review a server-reconstructed local replacement draft"
                    : "Local replacement preparation is limited to paid, reconciled, R&B-only claims with no active adjustment"
                }
                onClick={() => void openReplacement()}
                style={canReplace ? ghostButtonStyle : disabledButtonStyle}
              >
                Review replacement
              </button>
              <button
                type="button"
                disabled={!canVoid}
                onClick={() => setCeremony("void")}
                style={canVoid ? ghostButtonStyle : disabledButtonStyle}
              >
                Prepare void
              </button>
              {canCancelAdjustment ? (
                <button
                  type="button"
                  onClick={() => {
                    setCeremony("cancel_adjustment");
                    setReason("");
                    setActionError(null);
                  }}
                  style={ghostButtonStyle}
                >
                  Cancel local adjustment draft
                </button>
              ) : null}
            </div>
          }
        >
          <div style={{ marginTop: "0.75rem" }}>
            <MedicaidBillingTabs />
          </div>
          <div style={{ marginTop: "0.75rem" }}>
            <ClaimsBillingNotice />
          </div>
        </PageHeader>
      }
      aside={
        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <Card title="Submission readiness">
            <div style={{ display: "flex", flexDirection: "column", gap: "0.55rem" }}>
              <StatusPill
                label={
                  claim.routeReadiness.programKind === "managed_care"
                    ? "Managed-care assignment — unverified"
                    : "State program unresolved"
                }
                tone="warning"
              />
              <Field label="State route" value={claim.routeReadiness.serviceState} />
              <Field label="Claim preparation" value="Available in WardenX" />
              <Field
                label="Transport configuration"
                value={
                  claim.routeReadiness.transportConfigured
                    ? "Present; not certified"
                    : "Not configured"
                }
              />
              <Field label="Provider enrollment" value="Not verified for this route" />
              <Field label="Trading-partner certification" value="Not verified" />
              <Field label="Electronic submission" value="Unavailable — not certified" />
              <output style={mutedStyle}>{claim.routeReadiness.message}</output>
            </div>
          </Card>

          {/* R&B context (§5.1) — present only for combined / rb_only claims. */}
          <Card title="Room &amp; Board">
            {claim.rbArrangementId ? (
              <>
                <Field label="Arrangement" value={shortId(claim.rbArrangementId)} mono />
                <Field label="R&amp;B lines" value={String(rbLines.length)} />
                <a
                  href={`/medicaid/billing/rb-arrangements/${claim.rbArrangementId}`}
                  style={linkStyle}
                >
                  Open arrangement →
                </a>
              </>
            ) : (
              <span style={mutedStyle}>
                Hospice-only claim — no NF Room &amp; Board pass-through attached.
              </span>
            )}
          </Card>

          {/* COB context (§2.6) — populated only when a Medicare primary claim is linked (dual-eligible). */}
          <Card title="Coordination of benefits">
            {claim.medicareClaimId ? (
              <>
                <Field label="Linked Medicare claim" value={shortId(claim.medicareClaimId)} mono />
                <Field
                  label="COB paid (lines)"
                  value={cobPaid === null ? "Not recorded" : money(cobPaid)}
                />
                <p style={mutedStyle}>
                  The linked claim reference alone does not establish adjudication, remittance, or
                  payment.
                </p>
                <a href={`/billing/claims/${claim.medicareClaimId}`} style={linkStyle}>
                  Open Medicare claim →
                </a>
              </>
            ) : (
              <span style={mutedStyle}>
                No Medicare claim is linked to this Medicaid claim. The missing link does not
                establish which payer was primary.
              </span>
            )}
          </Card>

          <Card title="Latest validation">
            {claim.validationRunIdLatest ? (
              <Field label="Run" value={shortId(claim.validationRunIdLatest)} mono />
            ) : (
              <span style={mutedStyle}>No validation run on file.</span>
            )}
            <Field
              label="Recorded eligibility result at assembly"
              value={
                claim.eligibilityOutcomeSnapshot ? (
                  <StatusPill
                    label={humanize(claim.eligibilityOutcomeSnapshot)}
                    tone={toneOf(VALIDATION_OUTCOME_TONE, "info")}
                  />
                ) : (
                  "—"
                )
              }
            />
            <p style={mutedStyle}>
              This records an eligibility response available at assembly; it does not establish
              Medicare adjudication or payment.
            </p>
            <a href={`/medicaid/billing/claims/${claim.id}/validation`} style={linkStyle}>
              Open validation worklist →
            </a>
          </Card>

          <nav
            aria-label="Claim timelines"
            style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}
          >
            <a href={`/medicaid/billing/claims/${claim.id}/submissions`} style={linkStyle}>
              Submissions timeline →
            </a>
            <a href={`/medicaid/billing/claims/${claim.id}/acknowledgments`} style={linkStyle}>
              Acknowledgments timeline →
            </a>
          </nav>
        </div>
      }
    >
      <section style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
        <SummaryGrid>
          <Field label="Service state" value={claim.serviceState} />
          <Field label="Claim kind" value={kindLabel(claim.kind)} />
          <Field label="Type of bill" value={tobLabel(claim.tob)} />
          <Field
            label="Service dates"
            value={`${shortDate(claim.serviceFrom)} → ${shortDate(claim.serviceTo)}`}
          />
          <Field
            label="MCO"
            value={
              claim.mcoId ? "Managed-care assignment (unverified)" : "State program not resolved"
            }
          />
          <Field label="Total charges" value={money(totalCharges)} />
          <Field
            label="Patient"
            value={patient ? `${patient.firstName} ${patient.lastName}` : shortId(claim.patientId)}
            mono={!patient}
          />
          <Field label="Version" value={String(claim.version)} />
        </SummaryGrid>

        <p style={mutedStyle}>
          Replacement review is available only for a paid, reconciled Room &amp; Board-only claim.
          The preview rebuilds lines from authoritative day snapshots. A persisted replacement stays
          a local draft, leaves the original claim and day ownership unchanged, and is not qualified
          for payer transmission.
        </p>

        {claim.financialReconciliationRequired ? (
          <p role="alert" style={alertStyle}>
            M25 recorded a recoupment for this claim. Financial status remains unresolved; no void,
            replacement or Room &amp; Board ownership change is available from this screen.
          </p>
        ) : null}

        {preparedAdjustment?.sourceClaimId === claim.id ? (
          <p role="status" aria-live="polite" style={mutedStyle}>
            A local {preparedAdjustment.kind} draft was created. Its creation did not change the
            original claim or its Room &amp; Board ownership. Review the adjustment’s current state
            and evidence before taking another action.{" "}
            <a href={`/medicaid/billing/claims/${preparedAdjustment.adjustmentId}`}>
              Review the {preparedAdjustment.kind} draft
            </a>
            .
          </p>
        ) : null}
        {adjustmentNotice && claim.state === "ABANDONED" ? (
          <p role="status" aria-live="polite" style={mutedStyle}>
            {adjustmentNotice}
          </p>
        ) : null}

        {claim.replacesClaimId ||
        claim.replacedByClaimId ||
        claim.adjustmentSuccessor ||
        claim.adjustmentLineageConflict ||
        claim.tob === "818" ? (
          <Card title="Adjustment lineage">
            {claim.adjustmentSuccessor ? (
              <p style={mutedStyle}>
                {claim.adjustmentSuccessor.state === "DRAFT"
                  ? "Local adjustment draft"
                  : "Adjustment successor"}
                : {claim.adjustmentSuccessor.tob} ({humanize(claim.adjustmentSuccessor.state)}).
                <a
                  href={`/medicaid/billing/claims/${claim.adjustmentSuccessor.id}`}
                  style={linkMonoStyle}
                >
                  Review {claim.adjustmentSuccessor.state === "DRAFT" ? "draft" : "claim"}{" "}
                  {shortId(claim.adjustmentSuccessor.id)}
                </a>
                . This successor does not complete the adjustment or change current Room &amp; Board
                ownership.
              </p>
            ) : null}
            {claim.adjustmentLineageConflict ? (
              <p role="alert" style={alertStyle}>
                Multiple adjustment drafts reference this claim. Do not prepare another adjustment;
                ask an authorized Billing Manager to reconcile the claim history.
              </p>
            ) : null}
            {claim.replacesClaimId ? (
              <p style={mutedStyle}>
                This adjustment references original claim{" "}
                <a href={`/medicaid/billing/claims/${claim.replacesClaimId}`} style={linkMonoStyle}>
                  {shortId(claim.replacesClaimId)}
                </a>
                .{" "}
                {claim.state === "DRAFT"
                  ? "Its draft status does not establish payer acceptance or cancel the original."
                  : claim.state === "ABANDONED"
                    ? "This local adjustment draft was cancelled. The original claim and its Room & Board ownership remain unchanged."
                    : "Its current state does not by itself establish payer adjustment completion or cancel the original."}
              </p>
            ) : null}
            {claim.replacedByClaimId ? (
              <p style={mutedStyle}>
                Successor claim:{" "}
                <a
                  href={`/medicaid/billing/claims/${claim.replacedByClaimId}`}
                  style={linkMonoStyle}
                >
                  {shortId(claim.replacedByClaimId)}
                </a>
                . Review payer and financial evidence before treating the relationship as settled.
              </p>
            ) : null}
            {claim.tob === "818" ? (
              <p style={mutedStyle}>
                {claim.state === "DRAFT"
                  ? "This local void draft is pending. Its creation did not cancel the original claim or change its Room & Board ownership."
                  : `This void claim is ${humanize(claim.state)}. Review its submission and acknowledgment evidence; this state alone does not establish payer adjustment completion or change the original ownership.`}
              </p>
            ) : null}
          </Card>
        ) : null}

        <div>
          <h2 style={sectionTitleStyle}>Service lines</h2>
          {linesDegraded ? (
            <EmptyState
              title="Lines unavailable"
              description="The claim-line read is degraded — reload to retry."
            />
          ) : lines.length === 0 ? (
            <EmptyState title="No lines" description="This claim has no service lines." />
          ) : (
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={th}>#</th>
                  <th style={th}>Service date</th>
                  <th style={th}>Rev</th>
                  <th style={th}>Q</th>
                  <th style={th}>LOC</th>
                  <th style={thNum}>Units</th>
                  <th style={thNum}>Rate</th>
                  <th style={thNum}>Charges</th>
                  <th style={thNum}>COB paid</th>
                  <th style={th}>Source</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id} style={rowLine}>
                    <td style={tdNum}>{l.lineNumber}</td>
                    <td style={{ ...td, fontVariantNumeric: "tabular-nums" }}>
                      {shortDate(l.serviceDate)}
                    </td>
                    <td style={tdMono}>{l.revenueCode}</td>
                    <td style={tdMono}>{l.qCode}</td>
                    <td style={td}>{l.levelOfCare}</td>
                    <td style={tdNum}>{l.units}</td>
                    <td style={tdNum}>{money(l.rateAtAssemblyCents)}</td>
                    <td style={tdNum}>{money(l.chargesCents)}</td>
                    <td style={tdNum}>{l.cobPaidCents == null ? "—" : money(l.cobPaidCents)}</td>
                    <td style={td}>
                      {l.isRb ? (
                        l.rbDayId ? (
                          <a
                            href={`/medicaid/billing/rb-arrangements/${claim.rbArrangementId ?? ""}`}
                            style={linkMonoStyle}
                          >
                            R&amp;B day
                          </a>
                        ) : (
                          "R&B"
                        )
                      ) : (
                        "Hospice"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* §10 Submit ceremony (#7): control number + channel/MCO + validation posture + step-up. */}
      <CeremonyModal
        open={ceremony === "submit"}
        title="Submit claim to the state"
        attestation={
          <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
              <Glyph name="shield" size={16} />
              <strong>Transmit {claim.medicaidClaimControlNumber}</strong>
            </div>
            <Field label="Claim control #" value={claim.medicaidClaimControlNumber} mono />
            <Field label="Service state" value={claim.serviceState} />
            <Field
              label="Routing"
              value={
                claim.mcoId
                  ? `MCO assignment ${shortId(claim.mcoId)} (unverified)`
                  : "State program unresolved"
              }
            />
            <Field label="Total charges" value={money(totalCharges)} />
            {actionError ? (
              <p role="alert" aria-live="assertive" style={alertStyle}>
                {actionError}
              </p>
            ) : null}
          </div>
        }
        legalText="I attest this Medicaid claim is accurate, supported by the record, and ready for transmission to the state."
        signer={{ name: "Billing manager", role: "This session" }}
        commitLabel={busy ? "Working…" : "Submit to state"}
        onCommit={() => void runWrite("submit")}
        onCancel={closeCeremony}
      />

      {/* Local adjustment review/preparation: authoritative reconstruction + reason + fresh-session recovery. */}
      <CeremonyModal
        key={`${claim.id}-${ceremony}-${replacementPreview?.previewDigest ?? "no-preview"}`}
        open={ceremony === "replace" || ceremony === "void" || ceremony === "cancel_adjustment"}
        title={
          ceremony === "void"
            ? "Void claim (TOB 818)"
            : ceremony === "cancel_adjustment"
              ? "Cancel local adjustment draft"
              : "Replace claim (TOB 817)"
        }
        attestation={
          <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
            <span style={mutedStyle}>
              {ceremony === "void"
                ? "Prepares a local TOB-818 draft with no service lines. It does not transmit or cancel the original claim; the original remains the current owner until payer and financial evidence are reconciled."
                : ceremony === "cancel_adjustment"
                  ? "Cancels only this never-submitted local adjustment draft. The original claim and its Room & Board ownership remain unchanged. Submission or acknowledgment evidence blocks cancellation."
                  : "The proposed replacement is rebuilt from original Room & Board day records. The original remains the current owner until a separately qualified completion workflow is available. If re-authentication is needed, review this action again after returning."}
            </span>
            <Field label="Original control #" value={claim.medicaidClaimControlNumber} mono />
            {ceremony === "replace" ? (
              <ReplacementComparison
                preview={replacementPreview}
                loading={replacementPreviewLoading}
                onRefresh={() => void refreshReplacementPreview()}
              />
            ) : null}
            <label
              htmlFor="m24-rv-reason"
              style={{
                fontSize: "0.75rem",
                fontWeight: 600,
                color: "var(--color-on-surface-variant)",
              }}
            >
              Reason (≥ {REASON_MIN} characters)
            </label>
            <textarea
              id="m24-rv-reason"
              aria-label={`Reason for ${ceremony === "void" ? "voiding" : ceremony === "cancel_adjustment" ? "cancelling the local adjustment" : "replacing"} the claim`}
              aria-describedby="m24-rv-reason-count m24-rv-reason-guidance"
              aria-invalid={reason.trim().length < REASON_MIN}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              style={textareaStyle}
            />
            <span id="m24-rv-reason-count" style={mutedStyle}>
              {reason.trim().length}/{REASON_MIN}
            </span>
            <span id="m24-rv-reason-guidance" style={mutedStyle}>
              Use a brief billing reason. Do not include clinical details or patient identifiers.
            </span>
            {actionError ? (
              <p role="alert" aria-live="assertive" style={alertStyle}>
                {actionError}
              </p>
            ) : null}
          </div>
        }
        legalText={
          ceremony === "void"
            ? "I authorize preparation of a local void draft only. I understand that no claim will be transmitted and the original claim remains active until authoritative payer and financial evidence is reconciled."
            : ceremony === "cancel_adjustment"
              ? "I confirm cancellation of this local adjustment draft only. I understand the original claim and its Room & Board ownership remain unchanged, and this action cannot be used when external submission evidence exists."
              : "I confirm this is only a local replacement draft. No claim will be transmitted. The original claim and its Room & Board day ownership remain unchanged, and the payer adjustment has not been qualified."
        }
        signer={{ name: "Billing manager", role: "This session" }}
        epcs={false}
        commitLabel={
          busy
            ? "Working…"
            : ceremony === "void"
              ? "Prepare local void draft"
              : ceremony === "cancel_adjustment"
                ? "Cancel local adjustment draft"
                : "Prepare local replacement draft"
        }
        commitDisabled={
          busy ||
          ((ceremony === "void" || ceremony === "cancel_adjustment") &&
            reason.trim().length < REASON_MIN) ||
          (ceremony === "replace" &&
            (replacementPreviewLoading ||
              replacementPreview?.status !== "reviewable" ||
              !replacementPreview.previewDigest))
        }
        onCommit={() =>
          void runWrite(
            ceremony === "void"
              ? "void"
              : ceremony === "cancel_adjustment"
                ? "cancel_adjustment"
                : "replace",
          )
        }
        onCancel={closeCeremony}
      />
    </DetailPageLayout>
  );
}

function ReplacementComparison({
  preview,
  loading,
  onRefresh,
}: {
  readonly preview: ReplacementPreview | null;
  readonly loading: boolean;
  readonly onRefresh: () => void;
}): JSX.Element {
  if (loading)
    return <p style={mutedStyle}>Rechecking the original claim and Room &amp; Board evidence…</p>;
  if (!preview)
    return (
      <div role="alert" style={alertStyle}>
        <p style={{ margin: 0 }}>
          The reviewed source facts changed. Refresh the preview and review the current
          reconstruction before confirming again.
        </p>
        <button type="button" onClick={onRefresh}>
          Refresh replacement preview
        </button>
      </div>
    );

  const renderLines = (title: string, rows: readonly ReplacementLinePreview[]) => (
    <div>
      <strong>{title}</strong>
      {rows.length === 0 ? (
        <p style={mutedStyle}>No reconstructable service lines.</p>
      ) : (
        <div style={{ overflowX: "auto", marginTop: "0.4rem" }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thNum}>Line</th>
                <th style={th}>Service date</th>
                <th style={th}>Revenue / HCPCS</th>
                <th style={thNum}>Units</th>
                <th style={thNum}>Rate</th>
                <th style={thNum}>Charges</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 50).map((line) => (
                <tr
                  key={`${title}-${line.lineNumber}-${line.rbDayId ?? line.serviceDate}`}
                  style={rowLine}
                >
                  <td style={tdNum}>{line.lineNumber}</td>
                  <td style={td}>{shortDate(line.serviceDate)}</td>
                  <td style={tdMono}>
                    {line.revenueCode} / {line.qCode}
                  </td>
                  <td style={tdNum}>{line.units}</td>
                  <td style={tdNum}>{money(line.rateAtAssemblyCents)}</td>
                  <td style={tdNum}>{money(line.chargesCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 50 ? <p style={mutedStyle}>Showing 50 of {rows.length} lines.</p> : null}
        </div>
      )}
    </div>
  );
  const dates = (label: string, values: readonly string[]) => (
    <p style={mutedStyle}>
      <strong>{label}:</strong>{" "}
      {values.length === 0 ? "none" : values.slice(0, 10).map(shortDate).join(", ")}
      {values.length > 10 ? `, and ${values.length - 10} more` : ""}
    </p>
  );
  const changedFieldCount = preview.changedLines.reduce(
    (count, item) => count + item.fields.length,
    0,
  );

  return (
    <section
      aria-label="Replacement reconstruction review"
      style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}
    >
      <SummaryGrid>
        <Field
          label="Internal review"
          value={preview.status === "reviewable" ? "Complete" : "Blocked"}
        />
        <Field
          label="Adapter-derived replacement TOB"
          value={preview.replacementTob ?? "Unavailable"}
        />
        <Field
          label="Original charges"
          value={
            preview.originalChargesCents == null
              ? "Unavailable"
              : money(preview.originalChargesCents)
          }
        />
        <Field
          label="Recorded payment"
          value={
            preview.originalPaidAmountCents == null
              ? "Unavailable in M24 evidence"
              : money(preview.originalPaidAmountCents)
          }
        />
        <Field
          label="Proposed charges"
          value={
            preview.proposedChargesCents == null
              ? "Unavailable"
              : money(preview.proposedChargesCents)
          }
        />
      </SummaryGrid>
      <p style={mutedStyle}>
        The original claim remains unchanged and retains every active day reservation. This local
        draft has no payer adjustment qualification and cannot be transmitted. Any charge difference
        is proposed only; it does not establish a refund, debt, recoupment, or payer adjustment.
      </p>
      {preview.blockers.map((blocker) => (
        <p key={blocker.code} role="alert" style={alertStyle}>
          {blocker.message}
        </p>
      ))}
      {dates("Retained days", preview.retainedDays)}
      {dates("Removed days", preview.removedDays)}
      {dates("Added eligible days", preview.addedDays)}
      {dates("Unresolved source dates", preview.unresolvedDates)}
      <p style={mutedStyle}>
        <strong>Reconstructed line changes:</strong>{" "}
        {changedFieldCount === 0
          ? "none"
          : `${preview.changedLines.length} lines; ${changedFieldCount} fields`}
      </p>
      {renderLines("Original stored lines", preview.originalLines)}
      {renderLines("Proposed reconstructed lines", preview.proposedLines)}
    </section>
  );
}

function replacementErrorMessage(code: string | undefined): string {
  if (code === "MEDICAID_REPLACEMENT_REMITTANCE_REQUIRED")
    return "A recorded paid remittance is required. A technical acknowledgment does not establish adjudication.";
  if (code === "MEDICAID_REPLACEMENT_FINANCIAL_RECONCILIATION_REQUIRED")
    return "A remittance recoupment remains unresolved. Reconcile the financial evidence first.";
  if (code === "MEDICAID_REPLACEMENT_KIND_UNSUPPORTED")
    return "Internal reconstruction currently supports Room & Board-only claims. This claim remains unchanged.";
  if (code === "MEDICAID_REPLACEMENT_OWNERSHIP_INCONSISTENT")
    return "The original claim and current Room & Board ownership do not match. Reconcile the claim before preparing a replacement.";
  if (code === "MEDICAID_REPLACEMENT_SOURCE_PRICING_UNRESOLVED")
    return "A current Room & Board classification or per-diem snapshot is unavailable. Reconcile the source day evidence before preparing a replacement.";
  if (code === "MEDICAID_REPLACEMENT_PREVIEW_STALE")
    return "Authoritative source facts changed. Reload and review a fresh replacement preview.";
  if (code === "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS")
    return "An active adjustment draft already exists. Review its lineage before continuing.";
  if (code === "MEDICAID_REPLACEMENT_PAYER_IDENTITY_UNRESOLVED")
    return "The original claim does not have a verified payer identity for replacement preparation.";
  if (
    code === "MEDICAID_COVERAGE_READER_UNBOUND" ||
    code === "MEDICAID_ADMISSION_CADENCE_READER_UNBOUND"
  )
    return "Required coverage or admission evidence is unavailable. No replacement was prepared.";
  return "The replacement review could not be completed from current authoritative facts.";
}

/** Map a write status code to a precise, PHI-free inline message (§5.4). */
function writeErrorMessage(
  status: number | undefined,
  code: string | undefined,
  mode: Exclude<Ceremony, null>,
): string {
  if (code === "STALE_VERSION")
    return "This claim changed since you opened it — close and reopen to retry.";
  if (code === "MEDICAID_REPLACEMENT_PREVIEW_STALE")
    return "The claim or source facts changed after review. Refresh the replacement preview and confirm the current reconstruction.";
  if (code === "MEDICAID_ADJUSTMENT_CANCELLATION_STATE_UNSUPPORTED")
    return "Only an unsubmitted local adjustment draft can be cancelled. The original claim and Room & Board ownership remain unchanged.";
  if (code === "MEDICAID_ADJUSTMENT_EXTERNAL_EVIDENCE_PRESENT")
    return "Submission or acknowledgment evidence exists. This adjustment cannot be cancelled as a local draft.";
  if (code === "MEDICAID_ADJUSTMENT_CANCELLATION_REASON_REQUIRED")
    return "Provide a billing reason of at least 40 characters without clinical details or patient identifiers.";
  if (code === "MEDICAID_ADJUSTMENT_TRANSMISSION_UNQUALIFIED")
    return "Medicaid replacement and void adjustments are not qualified for external transmission.";
  if (code === "MEDICAID_VOID_REQUIRES_ADJUDICATED_CLAIM")
    return "A technical acknowledgment does not establish payer adjudication. Resolve the claim's submission status before preparing a void.";
  if (code === "MEDICAID_VOID_REMITTANCE_EVIDENCE_MISSING")
    return "The claim has no matching M25 remittance history. Reconcile its financial evidence before preparing a void.";
  if (code === "MEDICAID_VOID_FINANCIAL_RECONCILIATION_REQUIRED")
    return "M25 recorded a remittance recoupment. Resolve the financial reconciliation before preparing a void.";
  if (code === "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS")
    return "This claim already has an adjustment successor. Review its lineage before starting another adjustment.";
  if (code === "MEDICAID_ADJUSTMENT_CHAIN_UNSUPPORTED")
    return "This adjustment is already linked to an original claim. Reconcile its outcome before creating another adjustment.";
  if (status === 422) return "Validation failed — resolve the claim's open findings first.";
  if (status === 409) return "This action is not available from the claim's current state.";
  if (status === 401 || status === 403)
    return "Step-up authentication is required, or you lack permission for this action.";
  if (status === 503 && mode === "void")
    return "A supported void preparation is unavailable for this state. The original claim and Room & Board ownership remain unchanged.";
  if (status === 503)
    return "The state adapter is not wired for this service state — submission is unavailable.";
  return "The action could not be completed.";
}
