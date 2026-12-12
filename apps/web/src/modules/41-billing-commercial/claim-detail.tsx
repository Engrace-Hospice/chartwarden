import type { paths } from "@chartwarden/ui";
import {
  Button,
  ClaimsBillingNotice,
  EmptyState,
  InlineAlert,
  KpiCard,
  LoadingSpinner,
  Panel,
  StatusPill,
  newIdempotencyKey,
  useApiClient,
  useAttemptKey,
  useClaimsBilling,
} from "@chartwarden/ui";
import type { JSX } from "react";
// apps/web/src/modules/41-billing-commercial — COMMERCIAL CLAIM DETAIL (M41, issue #726; spec section 5). One claim with the four
// things a biller needs before it can go out: the PAYER and PLAN, the AUTHORIZATION on file, the COORDINATION OF BENEFITS, and the
// VALIDATION (with audited overrides of soft blocks). Lines are the priced level-of-care stretches.
//   GET  /api/v1/billing/commercial/claims/{id}            claim, plan, authorizations, lines, latest validation (read-audited)
//   POST .../validate | .../ready | .../void                the lifecycle. The routes declare the Idempotency-Key header, so it is named here:
//                                                           one key per intent from useAttemptKey for the writes (ready, void, the corrected
//                                                           draft, submit), a new one per click for validate, which only recomputes.
// An authorization is shown by status and period, never its number. A blocked "ready" is a 409 whose message tells the user what
// to fix; it is shown inline, never as a toast. Authorization to write is the server's; the buttons follow the session's grants.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { BillingTabs } from "../../shell/billing-tabs";
import { useSession } from "../../shell/session";
import { patientLabel, usePatientNames } from "../23-billing-medicare/use-patient-names";
import { authFailureRedirect } from "../23-billing-medicare/write-workflow";
import {
  COMMERCIAL_PATHS,
  authorizationPosture,
  authorizationRequirementLabel,
  claimStateTone,
  claimStatusLabel,
  dollars,
  filingIndicatorLabel,
  levelOfCareLabel,
  payerKindLabel,
  payerStatusLabel,
  payerStatusTone,
  servicePeriod,
  shortId,
  statusLabel,
} from "./commercial-model";
import { ValidationPanel } from "./validation-panel";

type ClaimView =
  paths["/api/v1/billing/commercial/claims/{id}"]["get"]["responses"][200]["content"]["application/json"];
type SendGate =
  paths["/api/v1/billing/commercial/claims/{id}/send-gate"]["get"]["responses"][200]["content"]["application/json"];
type PaymentReconciliation =
  paths["/api/v1/billing/commercial/claims/{id}/payment-reconciliation"]["get"]["responses"][200]["content"]["application/json"];
type ClaimStatusCapability =
  paths["/api/v1/billing/commercial/claims/{id}/status-capability"]["get"]["responses"][200]["content"]["application/json"];
type ClaimStatusResponse =
  paths["/api/v1/billing/commercial/claims/{id}/status-inquiry"]["post"]["responses"][200]["content"]["application/json"];

type Load =
  | { readonly status: "loading" }
  | { readonly status: "missing" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly view: ClaimView };

type Action = "validate" | "ready" | "void";
type CorrectionReason =
  | "claim_data_corrected"
  | "clearinghouse_edit_corrected"
  | "other_verified_correction";
function parseCorrectionReason(value: string): CorrectionReason {
  switch (value) {
    case "clearinghouse_edit_corrected":
      return value;
    case "other_verified_correction":
      return value;
    default:
      return "claim_data_corrected";
  }
}
const ACTION_PATH = {
  validate: "/api/v1/billing/commercial/claims/{id}/validate",
  ready: "/api/v1/billing/commercial/claims/{id}/ready",
  void: "/api/v1/billing/commercial/claims/{id}/void",
} as const;

/** Keyed by claim id so a navigation between claims starts clean (no stale claim, payer name, notice or action error). */
export function CommercialClaimDetail(): JSX.Element {
  const { claimId = "" } = useParams();
  return <ClaimDetailView key={claimId} claimId={claimId} />;
}

const ACTION_NOTICE: Record<Action, string> = {
  validate: "Validation re-run. The results below are current.",
  ready: "The claim is marked ready.",
  void: "The claim is void.",
};

function ClaimDetailView({ claimId }: { claimId: string }): JSX.Element {
  const client = useApiClient();
  const attempt = useAttemptKey();
  // ADR-0110 — marking ready (and so sending) is new claims-billing work; validate and void stay open.
  const claimsBilling = useClaimsBilling();
  const navigate = useNavigate();
  const permissions = useSession()?.permissions ?? [];
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [payerName, setPayerName] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [correctionReason, setCorrectionReason] =
    useState<CorrectionReason>("claim_data_corrected");
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [sendGate, setSendGate] = useState<SendGate | null>(null);
  const [sendGateBusy, setSendGateBusy] = useState(false);
  const [sendGateError, setSendGateError] = useState<string | null>(null);
  const [paymentReconciliation, setPaymentReconciliation] = useState<
    | { status: "loading" }
    | { status: "ready"; value: PaymentReconciliation }
    | { status: "denied" | "error" }
  >({ status: "loading" });
  const [paymentRetry, setPaymentRetry] = useState(0);
  const paymentRequestKeyRef = useRef("");
  const [claimStatusCapability, setClaimStatusCapability] = useState<
    | { readonly status: "loading" }
    | { readonly status: "denied" | "error" }
    | { readonly status: "ready"; readonly value: ClaimStatusCapability }
  >({ status: "loading" });
  const [claimStatusRetry, setClaimStatusRetry] = useState(0);
  const [claimStatusResult, setClaimStatusResult] = useState<ClaimStatusResponse | null>(null);
  const [claimStatusBusy, setClaimStatusBusy] = useState(false);
  const [claimStatusConfirm, setClaimStatusConfirm] = useState(false);
  const [claimStatusError, setClaimStatusError] = useState<string | null>(null);
  const claimStatusControls = useRef<HTMLDivElement>(null);
  const claimStatusWasOpen = useRef(false);
  const voidControls = useRef<HTMLSpanElement>(null);
  const voidWasOpen = useRef(false);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  // Void swaps one button for Confirm / Keep: move focus into the pair, and back to the first control when it closes.
  useEffect(() => {
    if (confirmVoid || voidWasOpen.current) voidControls.current?.querySelector("button")?.focus();
    voidWasOpen.current = confirmVoid;
  }, [confirmVoid]);

  // Keep keyboard focus inside the payer inquiry flow, then return it to the trigger when canceled or complete.
  useEffect(() => {
    if (claimStatusConfirm || claimStatusWasOpen.current) {
      claimStatusControls.current?.querySelector("button")?.focus();
    }
    claimStatusWasOpen.current = claimStatusConfirm;
  }, [claimStatusConfirm]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey is a retry trigger, not a value the effect reads.
  useEffect(() => {
    let active = true;
    void client
      .GET("/api/v1/billing/commercial/claims/{id}", { params: { path: { id: claimId } } })
      .then(({ data, response }) => {
        if (!active) return;
        if (data) setLoad({ status: "ready", view: data });
        else setLoad({ status: response.status === 404 ? "missing" : "error" });
      })
      .catch(() => {
        if (active) setLoad({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [client, claimId, reloadKey]);

  const canReadClaimStatus = permissions.includes("commercial_billing.read");
  // biome-ignore lint/correctness/useExhaustiveDependencies: claimStatusRetry is a deliberate retry trigger.
  useEffect(() => {
    let active = true;
    setClaimStatusCapability({ status: "loading" });
    setClaimStatusResult(null);
    if (!canReadClaimStatus || !claimId) {
      setClaimStatusCapability({ status: "denied" });
      return () => {
        active = false;
      };
    }
    void client
      .GET("/api/v1/billing/commercial/claims/{id}/status-capability", {
        params: { path: { id: claimId } },
      })
      .then(({ data, response }) => {
        if (!active) return;
        setClaimStatusCapability(
          data
            ? { status: "ready", value: data }
            : { status: response.status === 403 ? "denied" : "error" },
        );
      })
      .catch(() => {
        if (active) setClaimStatusCapability({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [canReadClaimStatus, claimId, claimStatusRetry, client]);

  const canReadRemittance =
    permissions.includes("commercial_billing.read") && permissions.includes("remittance.read");
  // This M41 detail request intersects M41 caseload access with M25 remittance.read. It is read-only.
  useEffect(() => {
    let active = true;
    const requestKey = `${claimId}|${paymentRetry}`;
    paymentRequestKeyRef.current = requestKey;
    setPaymentReconciliation({ status: "loading" });
    if (!canReadRemittance || !claimId) {
      setPaymentReconciliation({ status: "denied" });
      return () => {
        active = false;
      };
    }
    void client
      .GET("/api/v1/billing/commercial/claims/{id}/payment-reconciliation", {
        params: { path: { id: claimId } },
      })
      .then(({ data, response }) => {
        if (!active || paymentRequestKeyRef.current !== requestKey) return;
        if (data) setPaymentReconciliation({ status: "ready", value: data });
        else setPaymentReconciliation({ status: response.status === 403 ? "denied" : "error" });
      })
      .catch(() => {
        if (active && paymentRequestKeyRef.current === requestKey)
          setPaymentReconciliation({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [canReadRemittance, claimId, client, paymentRetry]);

  const view = load.status === "ready" ? load.view : null;
  const payerId = view?.plan.payerId;
  useEffect(() => {
    if (!payerId) return;
    let active = true;
    void client
      .GET("/api/v1/mdm/{kind}/{id}", { params: { path: { kind: "payer", id: payerId } } })
      .then(({ data }) => {
        if (active) setPayerName(data?.canonical?.displayName ?? null);
      })
      .catch(() => undefined); // the short id stands in
    return () => {
      active = false;
    };
  }, [client, payerId]);

  const names = usePatientNames(client, view ? [view.claim.patientId] : []);

  const run = async (action: Action): Promise<void> => {
    setBusy(action);
    setActionError(null);
    setNotice(null);
    try {
      const send = (idempotencyKey: string) =>
        client.POST(ACTION_PATH[action], {
          params: { path: { id: claimId }, header: { "Idempotency-Key": idempotencyKey } },
        });
      // Ready and void change the claim: one key per intent. Validate only recomputes, so every click is a new request.
      const { error, response } =
        action === "validate"
          ? await send(newIdempotencyKey()) // idempotency: fresh per click (re-run): validating reads the claim as it is now
          : await attempt.run(`${action}|${claimId}`, send);
      if (error) {
        const env = (error as { error?: { code?: string; message?: string } }).error;
        const redirect = authFailureRedirect(response.status, env?.code, window.location.pathname);
        if (redirect) {
          navigate(redirect);
          return;
        }
        setActionError(
          response.status === 409 && env?.message
            ? env.message
            : response.status === 403
              ? "You are not allowed to do that on this claim."
              : "That did not go through. Reload the claim and try again.",
        );
      }
      if (!error) setNotice(ACTION_NOTICE[action]);
      setConfirmVoid(false);
      reload();
    } catch {
      setActionError("That did not go through. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  const createRejectedCorrection = async (): Promise<void> => {
    setCorrectionBusy(true);
    setActionError(null);
    try {
      const { data, error, response } = await attempt.run(
        `correction|${claimId}|${correctionReason}`,
        (idempotencyKey) =>
          client.POST(
            "/api/v1/billing/commercial/claims/{id}/corrections/clearinghouse-rejection",
            {
              params: { path: { id: claimId }, header: { "Idempotency-Key": idempotencyKey } },
              body: { reasonCode: correctionReason },
            },
          ),
      );
      if (error || !data) {
        const env = (error as { error?: { code?: string; message?: string } } | undefined)?.error;
        const redirect = authFailureRedirect(response.status, env?.code, window.location.pathname);
        if (redirect) return void navigate(redirect);
        setActionError(
          response.status === 409 && env?.message
            ? env.message
            : "The correction draft could not be created. Refresh the claim and review its latest response.",
        );
        return;
      }
      navigate(COMMERCIAL_PATHS.claim(data.claimId));
    } catch {
      setActionError(
        "The correction draft could not be created. Check your connection before retrying.",
      );
    } finally {
      setCorrectionBusy(false);
    }
  };

  const reviewForSubmission = async (): Promise<void> => {
    setSendGateBusy(true);
    setSendGateError(null);
    setSendGate(null);
    try {
      const { data, error, response } = await client.GET(
        "/api/v1/billing/commercial/claims/{id}/send-gate",
        { params: { path: { id: claimId } } },
      );
      if (error || !data) {
        setSendGateError(
          response.status === 403
            ? "You do not have permission to review this claim for submission."
            : "The current submission checks could not be loaded. Refresh the claim and try again.",
        );
        return;
      }
      setSendGate(data);
    } catch {
      setSendGateError("The current submission checks could not be loaded. Check your connection.");
    } finally {
      setSendGateBusy(false);
    }
  };

  const submitCommercialClaim = async (): Promise<void> => {
    if (!sendGate?.canSubmit) return;
    setSendGateBusy(true);
    setSendGateError(null);
    try {
      const { data, error, response } = await attempt.run(`submit|${claimId}`, (idempotencyKey) =>
        client.POST("/api/v1/billing/commercial/claims/{id}/submit", {
          params: { path: { id: claimId }, header: { "Idempotency-Key": idempotencyKey } },
        }),
      );
      if (error || !data) {
        const env = (error as { error?: { code?: string; message?: string } } | undefined)?.error;
        const redirect = authFailureRedirect(response.status, env?.code, window.location.pathname);
        if (redirect) return void navigate(redirect);
        setSendGateError(
          response.status === 409 && env?.message
            ? env.message
            : response.status === 403
              ? "Submission requires the commercial submit permission and a fresh step-up."
              : "The claim was not queued. Refresh the submission checks before retrying.",
        );
        return;
      }
      setSendGate(null);
      setNotice(
        "Submission queued. This confirms queueing only; clearinghouse receipt is still pending.",
      );
      reload();
    } catch {
      setSendGateError(
        "The submission result is uncertain. Check claim history before trying again.",
      );
    } finally {
      setSendGateBusy(false);
    }
  };

  const requestClaimStatus = async (): Promise<void> => {
    setClaimStatusBusy(true);
    setClaimStatusError(null);
    setClaimStatusResult(null);
    try {
      const { data, error, response } = await attempt.run(
        `claim-status|${claimId}`,
        (idempotencyKey) =>
          client.POST("/api/v1/billing/commercial/claims/{id}/status-inquiry", {
            params: { path: { id: claimId }, header: { "Idempotency-Key": idempotencyKey } },
            body: { confirmation: "CHECK_PAYER_CLAIM_STATUS" },
          }),
      );
      if (error || !data) {
        const env = (error as { error?: { code?: string } } | undefined)?.error;
        const redirect = authFailureRedirect(response.status, env?.code, window.location.pathname);
        if (redirect) return void navigate(redirect);
        setClaimStatusError(
          response.status === 403
            ? "A fresh step-up and commercial submit permission are required for this inquiry."
            : "The payer status could not be retrieved. Review claim history before trying again.",
        );
        return;
      }
      setClaimStatusResult(data);
      setClaimStatusConfirm(false);
    } catch {
      setClaimStatusError(
        "The inquiry outcome is unresolved. Review the claim and clearinghouse records before requesting another status check.",
      );
    } finally {
      setClaimStatusBusy(false);
    }
  };

  if (load.status === "loading") {
    return (
      <output className="wx-list-state" aria-live="polite">
        <LoadingSpinner />
      </output>
    );
  }
  if (load.status !== "ready" || !view) {
    return (
      <div className="wx-list-state" role="alert">
        <h1 className="wx-sr-only">Commercial claim</h1>
        <EmptyState
          title={load.status === "missing" ? "Claim not found" : "Claim unavailable"}
          description={
            load.status === "missing"
              ? "This commercial claim does not exist, or it is outside your scope."
              : "The claim could not be loaded."
          }
        />
        <Link to={COMMERCIAL_PATHS.queue} className="wx-btn-secondary">
          Back to the claim queue
        </Link>
      </div>
    );
  }

  const { claim, plan, authorizations, lines, validation } = view;
  const isDraft = claim.state === "draft";
  const canWrite = permissions.includes("commercial_billing.write");
  const canOverride = permissions.includes("commercial_billing.override_validation");
  const auth = authorizationPosture(plan.authorizationRequirement, authorizations, {
    from: claim.serviceFrom,
    to: claim.serviceTo,
    levelsOfCare: lines.map((l) => l.levelOfCare),
  });
  const payerLabel = payerName ?? `Payer ${shortId(plan.payerId)}`;

  return (
    <div className="wx-with-rail">
      <div className="wx-with-rail-main">
        <header className="wx-page-head">
          <div>
            <p className="wx-row-sub">
              <Link to={COMMERCIAL_PATHS.queue}>Commercial claims</Link> /{" "}
              {claim.claimControlNumber}
            </p>
            <h1>Claim {claim.claimControlNumber}</h1>
            <p>
              {patientLabel(names[claim.patientId], claim.patientId)} ·{" "}
              {servicePeriod(claim.serviceFrom, claim.serviceTo)}
            </p>
          </div>
          <div style={{ display: "flex", gap: "0.625rem", alignItems: "center", flexWrap: "wrap" }}>
            <StatusPill label={statusLabel(claim.state)} tone={claimStateTone(claim.state)} />
            {canWrite && isDraft ? (
              <>
                <Button
                  tone="secondary"
                  disabled={busy !== null}
                  onClick={() => void run("validate")}
                >
                  {busy === "validate" ? "Validating…" : "Re-validate"}
                </Button>
                <Button
                  disabled={busy !== null || claimsBilling.blocked}
                  onClick={() => void run("ready")}
                >
                  {busy === "ready" ? "Checking…" : "Mark ready"}
                </Button>
              </>
            ) : null}
            {canWrite && claim.state !== "void" ? (
              confirmVoid ? (
                <span ref={voidControls} style={{ display: "inline-flex", gap: "0.625rem" }}>
                  <Button
                    tone="secondary"
                    disabled={busy !== null}
                    onClick={() => void run("void")}
                  >
                    {busy === "void" ? "Voiding…" : "Confirm void"}
                  </Button>
                  <Button tone="tertiary" onClick={() => setConfirmVoid(false)}>
                    Keep claim
                  </Button>
                </span>
              ) : (
                <span ref={voidControls}>
                  <Button tone="tertiary" onClick={() => setConfirmVoid(true)}>
                    Void claim
                  </Button>
                </span>
              )
            ) : null}
          </div>
        </header>
        <ClaimsBillingNotice />

        <BillingTabs />

        <Panel title="Payer claim status" icon="search">
          <p className="wx-row-sub">
            This read-only inquiry uses the claim’s current clearinghouse route. It does not create
            an acknowledgment, ERA, payment or claim submission.
          </p>
          {claimStatusCapability.status === "loading" ? (
            <output aria-live="polite">Loading claim-status availability…</output>
          ) : null}
          {claimStatusCapability.status === "denied" ? (
            <p role="status">Claim-status availability is hidden for your current permissions.</p>
          ) : null}
          {claimStatusCapability.status === "error" ? (
            <div role="status">
              <p>Claim-status availability could not be loaded.</p>
              <Button
                tone="secondary"
                size="sm"
                onClick={() => setClaimStatusRetry((key) => key + 1)}
              >
                Retry availability check
              </Button>
            </div>
          ) : null}
          {claimStatusCapability.status === "ready" ? (
            <>
              <dl className="wx-kv">
                <dt>Clearinghouse</dt>
                <dd>{claimStatusCapability.value.clearinghouseKey ?? "Unavailable"}</dd>
                <dt>Payer identifier</dt>
                <dd>{claimStatusCapability.value.payerId ?? "Unavailable"}</dd>
                <dt>Submission</dt>
                <dd>
                  {claimStatusCapability.value.submissionId
                    ? shortId(claimStatusCapability.value.submissionId)
                    : "Unavailable"}
                </dd>
              </dl>
              {!claimStatusCapability.value.available ? (
                <p role="status">{claimStatusCapability.value.message}</p>
              ) : !permissions.includes("commercial_billing.submit") ? (
                <p role="status">
                  A commercial submit permission and fresh step-up are required to request payer
                  status.
                </p>
              ) : (
                <div ref={claimStatusControls}>
                  {claimStatusConfirm ? (
                    <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                      <legend className="wx-sr-only">Confirm payer status inquiry</legend>
                      <p>
                        Confirm one status request to the current payer. Stedi real-time status
                        requires a production credential and a claim already in payer processing.
                      </p>
                      <Button disabled={claimStatusBusy} onClick={() => void requestClaimStatus()}>
                        {claimStatusBusy ? "Requesting status…" : "Confirm status inquiry"}
                      </Button>{" "}
                      <Button
                        tone="tertiary"
                        disabled={claimStatusBusy}
                        onClick={() => setClaimStatusConfirm(false)}
                      >
                        Cancel
                      </Button>
                    </fieldset>
                  ) : (
                    <Button tone="secondary" onClick={() => setClaimStatusConfirm(true)}>
                      Request payer claim status
                    </Button>
                  )}
                </div>
              )}
            </>
          ) : null}
          {claimStatusError ? <InlineAlert tone="error">{claimStatusError}</InlineAlert> : null}
          {claimStatusResult ? (
            <div aria-live="polite">
              <h3>
                {claimStatusResult.result === "matched"
                  ? "Payer result matched"
                  : claimStatusResult.result === "no_match"
                    ? "No matching payer claim"
                    : claimStatusResult.result === "unsupported"
                      ? "Inquiry unavailable"
                      : "Inquiry unresolved"}
              </h3>
              {claimStatusResult.message ? <p>{claimStatusResult.message}</p> : null}
              {claimStatusResult.state === "finalized_paid" ? (
                <p role="note">
                  This 277 status reports that the payer considers the claim or line paid. It is not
                  835 remittance evidence and does not confirm that funds were received or posted.
                  Review the remittance reconciliation below for 835 evidence.
                </p>
              ) : null}
              <dl className="wx-kv">
                <dt>Result state</dt>
                <dd>
                  {claimStatusResult.state
                    ? claimStatusLabel(claimStatusResult.state)
                    : "Unavailable"}
                </dd>
                <dt>Category code</dt>
                <dd>{claimStatusResult.categoryCode ?? "Unavailable"}</dd>
                <dt>Status code</dt>
                <dd>{claimStatusResult.statusCode ?? "Unavailable"}</dd>
                <dt>Payer claim number</dt>
                <dd>{claimStatusResult.payerClaimNumber ?? "Unavailable"}</dd>
                <dt>Transaction control number</dt>
                <dd>{claimStatusResult.transactionControlNumber ?? "Unavailable"}</dd>
                <dt>Requested</dt>
                <dd>{new Date(claimStatusResult.requestedAt).toLocaleString()}</dd>
              </dl>
              {claimStatusResult.result === "no_match" ? (
                <p role="note">
                  No match does not prove that the submitted claim was never received.
                </p>
              ) : null}
            </div>
          ) : null}
        </Panel>

        <Panel title="Remittance payment reconciliation" icon="dollar">
          <p className="wx-row-sub">
            Payer-reported ERA amounts and M25-posted claim-line payments are shown separately. This
            is not bank settlement or an accounts-receivable balance.
          </p>
          {paymentReconciliation.status === "loading" ? (
            <output aria-live="polite">Loading payment reconciliation…</output>
          ) : null}
          {paymentReconciliation.status === "denied" ? (
            <output>Payment reconciliation is unavailable for your current permissions.</output>
          ) : null}
          {paymentReconciliation.status === "error" ? (
            <div role="alert">
              <p>Payment reconciliation could not be loaded. No zero balance is inferred.</p>
              <Button tone="secondary" size="sm" onClick={() => setPaymentRetry((key) => key + 1)}>
                Retry payment read
              </Button>
            </div>
          ) : null}
          {paymentReconciliation.status === "ready" ? (
            <>
              <dl className="wx-kv">
                <dt>Current claim charge</dt>
                <dd>{dollars(paymentReconciliation.value.claim.currentChargeCents)}</dd>
                <dt>Original submitted charge</dt>
                <dd>
                  Unavailable: immutable submitted amount is not present in this source contract.
                </dd>
                <dt>Payer-reported claim payment</dt>
                <dd>
                  {formatCents(paymentReconciliation.value.payments.payerReportedPaymentCents)}
                </dd>
                <dt>M25 posted claim payment</dt>
                <dd>{formatCents(paymentReconciliation.value.payments.m25PostedPaymentCents)}</dd>
                <dt>Authoritative accounts receivable</dt>
                <dd>Unavailable: no canonical receivable ledger.</dd>
              </dl>
              {paymentReconciliation.value.payments.items.length === 0 ? (
                <p className="wx-rail-empty">
                  No matched M25 remittance lines are available for this claim.
                </p>
              ) : (
                <div className="wx-table-scroll">
                  <table>
                    <caption className="wx-sr-only">
                      Remittance payment sources for this commercial claim
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">ERA received</th>
                        <th scope="col">Advice state</th>
                        <th scope="col">Payer reported</th>
                        <th scope="col">M25 posted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paymentReconciliation.value.payments.items.map((item) => (
                        <tr key={item.remittanceLineId}>
                          <td>
                            {new Date(item.receivedAt).toLocaleDateString("en-US", {
                              timeZone: "UTC",
                            })}
                          </td>
                          <td>
                            {item.adviceStatus === "partial_posted"
                              ? "Partially posted advice"
                              : item.adviceStatus === "posted"
                                ? "Posted advice"
                                : "Parsed; not posted"}
                          </td>
                          <td>{formatCents(item.payerReportedPaymentCents)}</td>
                          <td>
                            {item.m25PostedPaymentCents === null
                              ? "Not posted"
                              : formatCents(item.m25PostedPaymentCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {paymentReconciliation.value.payments.detailTruncated ? (
                    <output>
                      Showing the 100 most recent remittance lines; the aggregate covers{" "}
                      {paymentReconciliation.value.payments.historyRecordCount} source records.
                    </output>
                  ) : null}
                </div>
              )}
            </>
          ) : null}
        </Panel>

        {actionError ? <InlineAlert tone="error">{actionError}</InlineAlert> : null}
        {notice ? <InlineAlert tone="success">{notice}</InlineAlert> : null}
        {claim.state === "ready" ? (
          <InlineAlert tone="success">
            This claim is validated and ready. The server will recheck payer routing, enrollment and
            current claim facts before queueing.
          </InlineAlert>
        ) : null}
        {claim.state === "ready" && permissions.includes("commercial_billing.submit") ? (
          <Panel title="Submit claim" icon="send">
            <p>Review the current server-side submission checks before requesting a send.</p>
            {sendGateError ? <InlineAlert tone="error">{sendGateError}</InlineAlert> : null}
            {!sendGate ? (
              <Button disabled={sendGateBusy} onClick={() => void reviewForSubmission()}>
                {sendGateBusy ? "Checking submission…" : "Review submission checks"}
              </Button>
            ) : (
              <>
                <StatusPill
                  label={sendGate.canSubmit ? "Ready to queue" : "Submission blocked"}
                  tone={sendGate.canSubmit ? "success" : "error"}
                />
                {sendGate.canSubmit ? (
                  <div className="wx-form-actions">
                    <Button disabled={sendGateBusy} onClick={() => void submitCommercialClaim()}>
                      {sendGateBusy ? "Queueing…" : "Confirm and queue submission"}
                    </Button>
                    <Button
                      tone="tertiary"
                      disabled={sendGateBusy}
                      onClick={() => void reviewForSubmission()}
                    >
                      Refresh checks
                    </Button>
                  </div>
                ) : (
                  <ul className="wx-checklist" aria-label="Submission blockers">
                    {sendGate.reasons.map((reason) => (
                      <li key={reason.code}>
                        <span className="wx-checklist-text">
                          <strong>{reason.code}</strong> · {reason.message}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {!sendGate.canSubmit && sendGate.reasons.length === 0 ? (
                  <InlineAlert tone="warning">
                    No blocker details were returned. Refresh the checks before continuing.
                  </InlineAlert>
                ) : null}
              </>
            )}
            <p className="wx-row-sub">
              Submission requires the submit permission and a fresh step-up. Queueing does not mean
              the clearinghouse or payer accepted the claim.
            </p>
          </Panel>
        ) : null}

        <Panel title="Correction and claim history" icon="rotate-ccw">
          {view.correction.correctionOfClaimId ? (
            <p>
              This is a new draft correcting{" "}
              <Link to={COMMERCIAL_PATHS.claim(view.correction.correctionOfClaimId)}>
                the original claim
              </Link>{" "}
              after a clearinghouse rejection. The original submission remains in its history.
            </p>
          ) : null}
          {view.correction.rejectedCorrection.eligible && canWrite ? (
            <div className="wx-form-grid">
              <p>
                Correct the source billing records first. This action rebuilds a separate
                original-frequency draft from current authoritative data; it does not modify or
                resend the original attempt.
              </p>
              <label>
                Correction reason
                <select
                  aria-label="Correction reason"
                  value={correctionReason}
                  onChange={(event) =>
                    setCorrectionReason(parseCorrectionReason(event.currentTarget.value))
                  }
                >
                  <option value="claim_data_corrected">Claim data corrected</option>
                  <option value="clearinghouse_edit_corrected">Clearinghouse edit addressed</option>
                  <option value="other_verified_correction">Other verified correction</option>
                </select>
              </label>
              <Button disabled={correctionBusy} onClick={() => void createRejectedCorrection()}>
                {correctionBusy ? "Creating draft…" : "Create corrected draft"}
              </Button>
            </div>
          ) : view.correction.rejectedCorrection.reasonCode === "PAYER_REPLACEMENT_UNVERIFIED" ? (
            <InlineAlert tone="warning">
              A payer-stage correction or void is not configured for this plan. Confirm its
              contract, replacement frequency and original payer control reference with the payer
              before proceeding.
            </InlineAlert>
          ) : view.correction.rejectedCorrection.reasonCode === "PAYER_RESPONSE_EXISTS" ? (
            <InlineAlert tone="warning">
              A payer response is recorded. This workflow cannot classify it as a clearinghouse
              rejection; use the payer’s documented correction, appeal or reconsideration process.
            </InlineAlert>
          ) : view.correction.rejectedCorrection.reasonCode === "CORRECTION_ALREADY_EXISTS" ? (
            <InlineAlert tone="info">
              A correction draft already exists for this claim. Review the linked claim history
              before creating another action.
            </InlineAlert>
          ) : view.correction.rejectedCorrection.reasonCode ===
            "CLEARINGHOUSE_REJECTION_NOT_VERIFIED" ? (
            <InlineAlert tone="warning">
              The clearinghouse rejection is not sufficiently verified for resubmission. Reconcile
              the submission or request manual review.
            </InlineAlert>
          ) : (
            <p className="wx-row-sub">
              Draft claims are corrected in their existing draft workflow. Payer-accepted
              replacements and payer-side voids are unavailable until this plan’s requirements are
              verified.
            </p>
          )}
          {view.correction.relatedClaims.length > 1 ? (
            <ul className="wx-checklist" aria-label="Related claims">
              {view.correction.relatedClaims.map((related) => (
                <li key={related.id}>
                  <Link to={COMMERCIAL_PATHS.claim(related.id)}>
                    {related.relation === "original" ? "Original" : "Corrected draft"} ·{" "}
                    {related.claimControlNumber}
                  </Link>{" "}
                  · {statusLabel(related.state)}
                </li>
              ))}
            </ul>
          ) : null}
        </Panel>

        <section className="wx-stat-grid" aria-label="Claim totals">
          <KpiCard
            icon="receipt"
            label="Charge"
            value={dollars(claim.totalChargeCents)}
            detail={`${lines.length} service lines`}
          />
          <KpiCard
            icon="check-circle"
            label="Expected payment"
            value={claim.expectedPaymentCents === null ? "—" : dollars(claim.expectedPaymentCents)}
            detail="From the plan's contract rates"
          />
          <KpiCard
            icon="file-text"
            label="Type of bill"
            value={claim.tob}
            detail={filingIndicatorLabel(claim.claimFilingIndicator)}
          />
        </section>

        <Panel title="Service lines" icon="clipboard-list" flush>
          <div className="wx-list-table-wrap">
            <table className="wx-list-table wx-list-table-static">
              <caption className="wx-sr-only">Service lines</caption>
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Level of care</th>
                  <th scope="col">Revenue code</th>
                  <th scope="col">Dates</th>
                  <th scope="col" style={{ textAlign: "right" }}>
                    Units
                  </th>
                  <th scope="col" style={{ textAlign: "right" }}>
                    Rate
                  </th>
                  <th scope="col" style={{ textAlign: "right" }}>
                    Charge
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.lineNumber}>
                    <td className="wx-nums">{l.lineNumber}</td>
                    <td>{levelOfCareLabel(l.levelOfCare)}</td>
                    <td className="wx-nums">{l.revenueCode}</td>
                    <td className="wx-nums">{servicePeriod(l.serviceFrom, l.serviceTo)}</td>
                    <td className="wx-nums" style={{ textAlign: "right" }}>
                      {l.units}
                    </td>
                    <td className="wx-nums" style={{ textAlign: "right" }}>
                      {l.unitRateCents === null ? "—" : dollars(l.unitRateCents)}
                    </td>
                    <td className="wx-nums" style={{ textAlign: "right" }}>
                      {dollars(l.lineChargeCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Validation" icon="shield-check">
          <ValidationPanel
            claimId={claim.id}
            validation={validation}
            canOverride={canOverride && isDraft}
            onChanged={() => {
              setNotice(
                "Override recorded in the audit trail. Re-validate to see the claim's status.",
              );
              reload();
            }}
          />
        </Panel>
      </div>

      <aside
        className="wx-with-rail-side"
        aria-label="Payer, authorization and coordination of benefits"
      >
        <Panel title="Payer and plan" icon="building">
          <dl className="wx-kv">
            <dt>Payer</dt>
            <dd>{payerLabel}</dd>
            <dt>Plan</dt>
            <dd>{plan.planName}</dd>
            <dt>Filing indicator</dt>
            <dd>{filingIndicatorLabel(claim.claimFilingIndicator)}</dd>
            <dt>Payer in master data</dt>
            <dd>
              <StatusPill
                label={payerStatusLabel(plan.payerStatus)}
                tone={payerStatusTone(plan.payerStatus)}
              />
            </dd>
          </dl>
          <p className="wx-row-sub" style={{ margin: "0.625rem 0 0" }}>
            <Link to={COMMERCIAL_PATHS.payers}>Supported payers</Link>
          </p>
        </Panel>

        <Panel title="Sending and history" icon="clock">
          <ul className="wx-checklist" aria-label="Sending and history">
            <li>
              <span className="wx-checklist-text">
                <Link to={COMMERCIAL_PATHS.sendGate(claim.id)}>Send gate</Link>
              </span>
            </li>
            <li>
              <span className="wx-checklist-text">
                <Link to={COMMERCIAL_PATHS.timeline(claim.id)}>Claim history</Link>
              </span>
            </li>
          </ul>
        </Panel>

        <Panel title="Authorization" icon="shield-check">
          <p style={{ margin: "0 0 0.5rem" }}>
            <StatusPill label={auth.label} tone={auth.tone} />
          </p>
          <p className="wx-row-sub" style={{ margin: "0 0 0.5rem" }}>
            Plan policy: {authorizationRequirementLabel(plan.authorizationRequirement)}
          </p>
          {authorizations.length === 0 ? (
            <p className="wx-rail-empty" style={{ padding: 0 }}>
              No authorization on file for this claim's dates.
            </p>
          ) : (
            <ul className="wx-checklist" aria-label="Authorizations">
              {authorizations.map((a) => (
                <li key={a.id}>
                  <span className="wx-checklist-text">
                    {levelOfCareLabel(a.levelOfCare)} · {a.effectiveFrom} to{" "}
                    {a.effectiveTo ?? "open"}{" "}
                    <StatusPill
                      label={statusLabel(a.status)}
                      tone={a.status === "approved" ? "success" : "neutral"}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Coordination of benefits" icon="link">
          <dl className="wx-kv">
            <dt>Payer kind</dt>
            <dd>{payerKindLabel(claim.secondaryPayerKind)}</dd>
          </dl>
          <p className="wx-row-sub" style={{ margin: "0.625rem 0 0" }}>
            {claim.secondaryPayerKind
              ? `The ${claim.secondaryPayerKind === "medicare" ? "Medicare" : "Medicaid"} other-payer loop is on the 837I, so the secondary payer can pay after this plan.`
              : "No other payer is on this claim; the commercial plan pays alone."}
          </p>
        </Panel>
      </aside>
    </div>
  );
}

function formatCents(value: string): string {
  try {
    const amount = BigInt(value);
    const abs = amount < 0n ? -amount : amount;
    return `${amount < 0n ? "−" : ""}$${(abs / 100n).toLocaleString("en-US")}.${String(abs % 100n).padStart(2, "0")}`;
  } catch {
    return "Unavailable";
  }
}
