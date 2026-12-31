// Commercial Billing acknowledgment recovery (#820). The list contains ids, reason codes and processing history only;
// payload evidence remains behind the protected server boundary.
import type { paths } from "@chartwarden/ui";
import {
  Button,
  EmptyState,
  InlineAlert,
  LoadingSpinner,
  Panel,
  useApiClient,
  useAttemptKey,
} from "@chartwarden/ui";
import type { JSX } from "react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BillingTabs } from "../../shell/billing-tabs";
import { useSession } from "../../shell/session";
import { authFailureRedirect } from "../23-billing-medicare/write-workflow";
import { CommercialTabs, EntityGate, EntityPicker } from "./commercial-chrome";
import { useProviderEntity } from "./use-provider-entity";

type AckList =
  paths["/api/v1/billing/commercial/ack-quarantine"]["get"]["responses"][200]["content"]["application/json"];
type AckRow = AckList["items"][number];
type AckReplay =
  paths["/api/v1/billing/commercial/ack-quarantine/replay"]["post"]["responses"][200]["content"]["application/json"];

const REASON_LABELS: Readonly<Record<string, string>> = {
  malformed: "Malformed acknowledgment",
  scope_mismatch: "Provider scope mismatch",
  vendor_mismatch: "Clearinghouse mismatch",
  no_receipt: "No clearinghouse receipt",
};

const RESOLUTION_LABELS: Readonly<Record<string, string>> = {
  applied: "Applied",
  applied_status_inquiry: "Applied from a prior payer status inquiry",
  abandoned_no_submission: "Closed: no matching submission",
  abandoned_scope_mismatch: "Closed: provider scope mismatch",
  abandoned_vendor_mismatch: "Closed: clearinghouse mismatch",
  abandoned_aged: "Closed after aging limit",
  abandoned_invalid: "Closed: invalid acknowledgment",
  abandoned_no_event: "Closed: no preserved event",
  abandoned_foreign_vendor: "Closed: foreign clearinghouse stream",
  abandoned_operator: "Closed by operator",
};

function codeLabel(code: string, labels: Readonly<Record<string, string>>): string {
  return labels[code] ?? code.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());
}

type Load =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly key: string; readonly items: readonly AckRow[] };

export function CommercialAcknowledgments(): JSX.Element {
  const client = useApiClient();
  const attempt = useAttemptKey();
  const navigate = useNavigate();
  const session = useSession();
  const permissions = session?.permissions ?? [];
  const canSubmit = permissions.includes("commercial_billing.submit");
  const hasOrganizationWideScope =
    session?.roles?.some((role) => role === "org_admin" || role === "compliance_officer") ?? false;
  const { state: entities, entityId, setEntityId, retry: retryEntities } = useProviderEntity();
  const [rawLoad, setLoad] = useState<Load>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replayNotice, setReplayNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [resolveReason, setResolveReason] = useState<
    "malformed_event_reviewed" | "reconciled_outside_chartwarden"
  >("malformed_event_reviewed");
  const scopeKey = `${entityId}`;
  const load: Load =
    rawLoad.status === "ready" && rawLoad.key !== scopeKey ? { status: "loading" } : rawLoad;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey is an intentional reload trigger.
  useEffect(() => {
    if (!entityId) return;
    let active = true;
    setLoad({ status: "loading" });
    void client
      .GET("/api/v1/billing/commercial/ack-quarantine", {
        params: { query: { providerEntityId: entityId, includeResolved: true } },
      })
      .then(({ data }) => {
        if (!active) return;
        setLoad(data ? { status: "ready", key: entityId, items: data.items } : { status: "error" });
      })
      .catch(() => {
        if (active) setLoad({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [client, entityId, reloadKey]);

  const runAction = async <T,>(
    actionKey: string,
    send: (idempotencyKey: string) => Promise<{ data?: T; error?: unknown; response: Response }>,
  ): Promise<{ ok: boolean; data?: T }> => {
    setBusy(actionKey);
    setError(null);
    try {
      const { data, error: requestError, response } = await attempt.run(actionKey, send);
      if (requestError) {
        const env = (requestError as { error?: { code?: string } }).error;
        const redirect = authFailureRedirect(response.status, env?.code, window.location.pathname);
        if (redirect) {
          navigate(redirect);
          return { ok: false };
        }
        setError(
          response.status === 403
            ? "This action requires commercial submit permission and a fresh step-up."
            : "The acknowledgment action did not complete. Reload the list before trying again.",
        );
        return { ok: false };
      }
      return { ok: true, data };
    } catch {
      setError(
        "The action outcome is unresolved. Reload the list and review its processing history.",
      );
      return { ok: false };
    } finally {
      setBusy(null);
    }
  };

  const replay = async (): Promise<void> => {
    if (!entityId) return;
    setReplayNotice(null);
    const { ok, data } = await runAction<AckReplay>(`ack-replay|${entityId}`, (idempotencyKey) =>
      client.POST("/api/v1/billing/commercial/ack-quarantine/replay", {
        params: { header: { "Idempotency-Key": idempotencyKey } },
        body: { providerEntityId: entityId, confirmation: "REPLAY_HELD_ACKNOWLEDGMENTS" },
      }),
    );
    setConfirm(null);
    if (ok) {
      setReplayNotice(
        data
          ? `Replay completed: ${data.applied} acknowledgment${data.applied === 1 ? "" : "s"} applied and ${data.abandoned} held record${data.abandoned === 1 ? "" : "s"} closed. Remaining held records are still listed below.`
          : "Replay completed. Reload the list to review the current processing state.",
      );
      setReloadKey((value) => value + 1);
    }
  };

  const resolve = async (row: AckRow): Promise<void> => {
    const reasonCode = row.reason === "malformed" ? "malformed_event_reviewed" : resolveReason;
    const { ok } = await runAction(`ack-resolve|${row.id}|${reasonCode}`, (idempotencyKey) =>
      client.POST("/api/v1/billing/commercial/ack-quarantine/{id}/resolve", {
        params: { path: { id: row.id }, header: { "Idempotency-Key": idempotencyKey } },
        body: {
          providerEntityId: row.providerEntityId,
          reasonCode,
          confirmation: "RESOLVE_HELD_ACKNOWLEDGMENT",
        },
      }),
    );
    setConfirm(null);
    if (ok) setReloadKey((value) => value + 1);
  };

  const abandonForeign = async (): Promise<void> => {
    const { ok } = await runAction("ack-abandon-foreign", (idempotencyKey) =>
      client.POST("/api/v1/billing/commercial/ack-quarantine/abandon-foreign", {
        params: { header: { "Idempotency-Key": idempotencyKey } },
        body: {
          reasonCode: "foreign_stream_not_current_binding",
          confirmation: "ABANDON_FOREIGN_HELD_ACKNOWLEDGMENTS",
        },
      }),
    );
    setConfirm(null);
    if (ok) setReloadKey((value) => value + 1);
  };

  const content = (
    <EntityGate state={entities} hasEntity={Boolean(entityId)} onRetry={retryEntities}>
      <div className="wx-page-head">
        <div>
          <h1>Acknowledgment recovery</h1>
          <p>
            Review held acknowledgment events, replay eligible records and inspect prior
            resolutions.
          </p>
        </div>
        <EntityPicker state={entities} value={entityId} onChange={setEntityId} />
      </div>
      <Panel title="Held acknowledgment history" icon="clock">
        <p className="wx-row-sub">
          Raw acknowledgment payloads are protected and are not displayed here. Replay is
          provider-scoped. Resolving a held event records an audited reason and preserves its
          original evidence.
        </p>
        {load.status === "loading" ? (
          <output aria-live="polite">
            <LoadingSpinner />
          </output>
        ) : null}
        {load.status === "error" ? (
          <div role="alert">
            <p>The acknowledgment list could not be loaded. A failure is not an empty queue.</p>
            <Button tone="secondary" onClick={() => setReloadKey((value) => value + 1)}>
              Try again
            </Button>
          </div>
        ) : null}
        {load.status === "ready" && load.items.length === 0 ? (
          <EmptyState
            title="No held acknowledgment events"
            description="There are no held or resolved events in this provider scope."
          />
        ) : null}
        {load.status === "ready" && load.items.length > 0 ? (
          <div className="wx-list-table-wrap">
            <table className="wx-list-table wx-list-table-static">
              <caption className="wx-sr-only">Held and resolved acknowledgment events</caption>
              <thead>
                <tr>
                  <th scope="col">Held</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Control number</th>
                  <th scope="col">Clearinghouse stream</th>
                  <th scope="col">Event evidence</th>
                  <th scope="col">Disposition</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {load.items.map((row) => {
                  const held = row.resolvedAt === null;
                  const reasonLabel = codeLabel(row.reason, REASON_LABELS);
                  const replayable =
                    held &&
                    row.hasEvent &&
                    ["no_receipt", "scope_mismatch", "vendor_mismatch"].includes(row.reason);
                  const canResolve = held;
                  return (
                    <tr key={row.id}>
                      <td>{new Date(row.createdAt).toLocaleString()}</td>
                      <td>{reasonLabel}</td>
                      <td>{row.controlNumber ?? "Unavailable"}</td>
                      <td>{row.clearinghouseKey}</td>
                      <td>{row.hasEvent ? "Preserved" : "Not available on legacy record"}</td>
                      <td>
                        {held
                          ? "Held"
                          : `${row.resolution ? codeLabel(row.resolution, RESOLUTION_LABELS) : "Resolved"} · ${row.resolvedAt ? new Date(row.resolvedAt).toLocaleString() : ""}`}
                      </td>
                      <td>
                        {replayable ? (
                          <Button
                            size="sm"
                            tone="secondary"
                            disabled={!canSubmit || busy !== null}
                            onClick={() => setConfirm(`replay:${row.id}`)}
                          >
                            Replay eligible scope
                          </Button>
                        ) : null}
                        {canResolve ? (
                          <Button
                            size="sm"
                            tone="tertiary"
                            disabled={!canSubmit || busy !== null}
                            onClick={() => {
                              setResolveReason(
                                row.reason === "malformed"
                                  ? "malformed_event_reviewed"
                                  : "reconciled_outside_chartwarden",
                              );
                              setConfirm(`resolve:${row.id}`);
                            }}
                          >
                            Resolve with reason
                          </Button>
                        ) : null}
                        {confirm === `resolve:${row.id}` ? (
                          <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                            <legend className="wx-sr-only">
                              Confirm resolution for {reasonLabel.toLowerCase()}
                            </legend>
                            {row.reason !== "malformed" ? (
                              <label>
                                Resolution reason{" "}
                                <select
                                  value={resolveReason}
                                  onChange={(event) =>
                                    setResolveReason(event.target.value as typeof resolveReason)
                                  }
                                >
                                  <option value="reconciled_outside_chartwarden">
                                    Reconciled outside ChartWarden
                                  </option>
                                </select>
                              </label>
                            ) : (
                              <p>Confirm that the malformed event was reviewed.</p>
                            )}
                            <Button
                              size="sm"
                              disabled={busy !== null}
                              onClick={() => void resolve(row)}
                            >
                              Confirm resolution
                            </Button>{" "}
                            <Button
                              size="sm"
                              tone="tertiary"
                              disabled={busy !== null}
                              onClick={() => setConfirm(null)}
                            >
                              Cancel
                            </Button>
                          </fieldset>
                        ) : null}
                        {confirm === `replay:${row.id}` ? (
                          <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                            <legend className="wx-sr-only">Confirm acknowledgment replay</legend>
                            <p>
                              Replay eligible held events for this provider entity. Previously
                              applied events remain idempotent.
                            </p>
                            <p>
                              Replay reapplies existing acknowledgment evidence. It does not send a
                              payer status inquiry or resubmit the claim.
                            </p>
                            <Button
                              size="sm"
                              disabled={busy !== null}
                              onClick={() => void replay()}
                            >
                              Confirm replay
                            </Button>{" "}
                            <Button
                              size="sm"
                              tone="tertiary"
                              disabled={busy !== null}
                              onClick={() => setConfirm(null)}
                            >
                              Cancel
                            </Button>
                          </fieldset>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        {replayNotice ? <p role="status">{replayNotice}</p> : null}
        <div style={{ display: "flex", gap: "0.5rem", marginTop: "1rem", flexWrap: "wrap" }}>
          <Button
            tone="secondary"
            disabled={!canSubmit || busy !== null || confirm !== null}
            onClick={() => setConfirm("replay:all")}
          >
            Replay eligible held events
          </Button>
          {confirm === "replay:all" ? (
            <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              <legend className="wx-sr-only">Confirm replay all eligible acknowledgments</legend>
              <p>
                Replay reapplies existing acknowledgment evidence. It does not send a payer status
                inquiry or resubmit the claim.
              </p>
              <Button disabled={busy !== null} onClick={() => void replay()}>
                Confirm replay
              </Button>{" "}
              <Button tone="tertiary" disabled={busy !== null} onClick={() => setConfirm(null)}>
                Cancel
              </Button>
            </fieldset>
          ) : null}
          <Button
            tone="tertiary"
            disabled={!canSubmit || !hasOrganizationWideScope || busy !== null || confirm !== null}
            onClick={() => setConfirm("abandon-foreign")}
          >
            Abandon foreign-stream held events
          </Button>
          {!hasOrganizationWideScope ? (
            <span className="wx-row-sub">
              Organization-wide billing scope is required for foreign-stream abandonment.
            </span>
          ) : null}
          {confirm === "abandon-foreign" ? (
            <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              <legend className="wx-sr-only">Confirm foreign-stream abandonment</legend>
              <p>
                This closes organization-wide held events from a different clearinghouse stream and
                writes an audit record for each event.
              </p>
              <Button disabled={busy !== null} onClick={() => void abandonForeign()}>
                Confirm abandonment
              </Button>{" "}
              <Button tone="tertiary" disabled={busy !== null} onClick={() => setConfirm(null)}>
                Cancel
              </Button>
            </fieldset>
          ) : null}
        </div>
        {!canSubmit ? (
          <p role="status">
            Replay and resolution require commercial submit permission and fresh step-up.
          </p>
        ) : null}
      </Panel>
    </EntityGate>
  );

  return (
    <>
      <BillingTabs />
      <CommercialTabs />
      {content}
    </>
  );
}
