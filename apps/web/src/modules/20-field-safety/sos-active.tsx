// apps/web/src/modules/20-field-safety — §5.1 "ACTIVE SOS CENTER" (`/safety/sos`, Track B / ADR-0030).
//
// Open SOS alerts, oldest-and-loudest first. An empty board is a successful answer; a failed read is
// UNKNOWN. Acknowledgment remains a ceremony with action-taken text, not a one-click write.
import {
  Button,
  EmptyState,
  Glyph,
  LoadingSpinner,
  OffsetPagination,
  PageHeader,
  WorkQueueLayout,
  useApiClient,
} from "@chartwarden/ui";
import type { JSX } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { FormModal } from "../../shell/form-modal";
import { useSearchParamState } from "../../shell/use-search-param-state";
import {
  type ActiveSosView,
  NO_ANSWER,
  type SafetySosAcknowledgeOutcome,
  type SafetySosAlertView,
  acknowledgeSos,
  errorMessage,
  getSosAlert,
  isStaleVersion,
  listActiveSos,
  staleRefusalMessage,
} from "./safety-api";
import {
  ACKNOWLEDGMENT_OUTCOMES,
  ACK_ACTION_TAKEN_MIN_CHARS,
  DEFAULT_ACK_OUTCOME,
  dateTime,
  durationLabel,
  humanize,
  meetsMinChars,
  minutesSince,
  shortId,
  sosAlreadySettled,
  sosSettledMessage,
} from "./safety-status";
import { Notice, SelectField, SosStatePill, TextAreaField, TextField } from "./safety-ui";

const POLL_MS = 15_000;
const PAGE_SIZES = [5, 10, 15, 20, 30, 50] as const;

type Board = "ready" | "unknown";
export function ActiveSosScreen(): JSX.Element {
  const client = useApiClient();
  const [active, setActive] = useState<ActiveSosView | null>(null);
  const [board, setBoard] = useState<Board>("unknown");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [ackFilter, setAckFilter] = useSearchParamState("ack", "all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [ackFor, setAckFor] = useState<{ id: string; who: string; version: number } | null>(null);
  const [ackOpening, setAckOpening] = useState<string | null>(null);
  // A failed open (the re-read of the alert before its form). Apart from `error`, which is the board's own read.
  const [openError, setOpenError] = useState<string | null>(null);
  const [actionTaken, setActionTaken] = useState("");
  const [outcome, setOutcome] = useState(DEFAULT_ACK_OUTCOME);
  const [phoneMasked, setPhoneMasked] = useState("");
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  // The re-read after a stale refusal showed the alert no longer needs this acknowledgment: nothing is left to submit.
  const [nothingToSubmit, setNothingToSubmit] = useState(false);
  // An attempt in this dialog got no answer, so it may have landed: a later refusal can be THAT attempt's doing.
  const lostReply = useRef(false);

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      const res = await listActiveSos(client, { background });
      if (res.error || !res.active) {
        setBoard("unknown");
        setError(errorMessage(res.error, "The active-SOS board could not be read."));
      } else {
        setActive(res.active);
        setBoard("ready");
        setError(null);
      }
      setLoading(false);
    },
    [client],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const id = setInterval(() => void load(true), POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const openAck = useCallback(
    async (id: string, who: string) => {
      setAckOpening(id);
      setModalError(null);
      setNothingToSubmit(false);
      lostReply.current = false;
      setOpenError(null);
      const res = await getSosAlert(client, id).catch(() => null);
      setAckOpening(null);
      if (!res || res.error || !res.alert) {
        setOpenError(
          res
            ? errorMessage(res.error, "That alert could not be opened.")
            : "That alert could not be opened: no answer came back. Check your connection, then retry.",
        );
        return;
      }
      setActionTaken("");
      setOutcome(DEFAULT_ACK_OUTCOME);
      setPhoneMasked("");
      setAckFor({ id, who, version: res.alert.version });
    },
    [client],
  );

  // Nothing typed or refused in the form outlives it: an account is written fresh each time.
  const closeAck = useCallback(() => {
    setAckFor(null);
    setActionTaken("");
    setOutcome(DEFAULT_ACK_OUTCOME);
    setPhoneMasked("");
    setModalError(null);
    setNothingToSubmit(false);
    lostReply.current = false;
  }, []);

  const submitAck = useCallback(async () => {
    if (!ackFor) return;
    const target = ackFor;
    setSaving(true);
    setModalError(null);
    // The client REJECTS on a network failure; `null` is that, and `saving` is reset either way.
    const res = await acknowledgeSos(client, target.id, target.version, {
      actionTaken,
      outcome: outcome as SafetySosAcknowledgeOutcome,
      ...(phoneMasked.trim() ? { outreachPhoneNumberMasked: phoneMasked.trim() } : {}),
    }).catch(() => null);
    if (!res) lostReply.current = true;
    // The alert moved while the responder typed (the poll and escalation bump its version), or an earlier attempt's
    // lost reply had landed: re-read it now and refresh ONLY the stamp, so what was typed is kept and the next submit
    // carries the current version.
    let fresh: SafetySosAlertView | null = null;
    const stale = res !== null && isStaleVersion(res.error);
    if (stale) {
      const reread = await getSosAlert(client, target.id).catch(() => null);
      fresh = reread?.alert ?? null;
      if (fresh) {
        const { version } = fresh;
        setAckFor((current) => (current?.id === target.id ? { ...current, version } : current));
      }
    }
    setSaving(false);
    if (!res || res.error) {
      // Names the alert: a failure must never read as another alert's.
      const subject = `The acknowledgment for ${target.who}`;
      const settled = fresh !== null && sosAlreadySettled("acknowledge", fresh);
      if (settled) setNothingToSubmit(true);
      setModalError(
        !res
          ? `${subject} was not confirmed. ${NO_ANSWER}`
          : fresh && settled
            ? sosSettledMessage(
                "acknowledge",
                `The alert for ${target.who}`,
                fresh,
                lostReply.current,
              )
            : stale
              ? staleRefusalMessage({
                  subject,
                  staleVersion: target.version,
                  freshVersion: fresh?.version ?? null,
                  lostReply: lostReply.current,
                  ifNotReread: "Cancel and open it again.",
                })
              : `${subject} was not recorded. ${errorMessage(res.error, "")}`.trim(),
      );
      return;
    }
    // Close only the form that was submitted; another alert's form may be open by now.
    setAckFor((current) => (current?.id === target.id ? null : current));
    await load(true);
  }, [ackFor, actionTaken, client, load, outcome, phoneMasked]);

  const orderedAlerts = useMemo(
    () =>
      [...(active?.alerts ?? [])].sort(
        (a, b) =>
          Number(a.acknowledgedAt !== null) - Number(b.acknowledgedAt !== null) ||
          b.minutesOpen - a.minutesOpen,
      ),
    [active],
  );
  const stateOptions = useMemo(
    () => [...new Set(orderedAlerts.map((alert) => alert.lifecycleState))].sort(),
    [orderedAlerts],
  );
  const filteredAlerts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orderedAlerts.filter((alert) => {
      const matchesState = !stateFilter || alert.lifecycleState === stateFilter;
      const matchesAck =
        ackFilter === "all" ||
        (ackFilter === "unacknowledged" && alert.acknowledgedAt === null) ||
        (ackFilter === "acknowledged" && alert.acknowledgedAt !== null);
      const matchesSearch =
        !q ||
        alert.id.toLowerCase().includes(q) ||
        alert.postedByFirstName.toLowerCase().includes(q) ||
        alert.lifecycleState.toLowerCase().includes(q);
      return matchesState && matchesAck && matchesSearch;
    });
  }, [ackFilter, orderedAlerts, searchQuery, stateFilter]);

  const activePage = Math.min(page, Math.max(1, Math.ceil(filteredAlerts.length / pageSize)));
  const pagedAlerts = filteredAlerts.slice((activePage - 1) * pageSize, activePage * pageSize);
  const activeFilters = [searchQuery.trim() !== "", stateFilter !== "", ackFilter !== "all"].filter(
    Boolean,
  ).length;

  const clearFilters = (): void => {
    setSearchQuery("");
    setStateFilter("");
    setAckFilter("all");
    setPage(1);
  };

  if (loading && active === null) {
    return (
      <div style={{ padding: "3rem 1.5rem", textAlign: "center" }}>
        <LoadingSpinner />
      </div>
    );
  }

  if (active === null) {
    return (
      <div style={{ padding: "2rem 1.5rem" }}>
        <EmptyState
          title="Active-SOS board unavailable"
          description={
            error ??
            "The board did not answer. This is not no active alerts; treat it as unknown and check by phone."
          }
        />
      </div>
    );
  }

  return (
    <>
      <WorkQueueLayout
        header={
          <PageHeader
            title="Active SOS"
            actions={
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                <Link to="/safety" style={linkButtonStyle}>
                  Safety board
                </Link>
                <Button
                  type="button"
                  tone="secondary"
                  onClick={() => void load()}
                  loading={loading}
                >
                  Refresh
                </Button>
              </div>
            }
          >
            <div style={{ color: "var(--color-on-surface-variant)", fontSize: "0.875rem" }}>
              Server answer at {dateTime(active.fetchedAt)}. Polls every {POLL_MS / 1000} seconds.
            </div>
          </PageHeader>
        }
        filters={
          <div style={filterShellStyle}>
            {board === "unknown" ? (
              <Notice tone="warning" assertive>
                <strong>This board did not refresh.</strong> {error} What follows is the last answer
                received at {dateTime(active.fetchedAt)}.
              </Notice>
            ) : null}
            {openError ? (
              <Notice tone="error" assertive>
                {openError}
              </Notice>
            ) : null}
            {orderedAlerts.length === 0 ? (
              <Notice tone="success" live>
                <strong>No SOS is open</strong> as of {dateTime(active.fetchedAt)}. The read
                succeeded and returned nothing.
              </Notice>
            ) : (
              <Notice tone="error" assertive>
                <strong>
                  {orderedAlerts.length} SOS{" "}
                  {orderedAlerts.length === 1 ? "alert is" : "alerts are"} open
                </strong>
                . Acknowledging records who answered; resolving still happens on the alert detail.
              </Notice>
            )}
            <div style={toolbarStyle}>
              <div style={toolbarTitleStyle}>
                <span style={toolbarEyebrowStyle}>Open alerts</span>
                <strong>{filteredAlerts.length} matching SOS alerts</strong>
              </div>
              <div style={controlGroupStyle}>
                <label className="wx-search-field">
                  <Glyph name="search" size={16} />
                  <input
                    type="search"
                    placeholder="Search clinician or alert..."
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                    aria-label="Search active SOS alerts"
                  />
                </label>
                <label className="wx-filter-field">
                  <span>State</span>
                  <select
                    className="wx-select"
                    aria-label="SOS state"
                    value={stateFilter}
                    onChange={(e) => {
                      setStateFilter(e.target.value);
                      setPage(1);
                    }}
                    style={selectStyle}
                  >
                    <option value="">All</option>
                    {stateOptions.map((state) => (
                      <option key={state} value={state}>
                        {humanize(state)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="wx-filter-field">
                  <span>Ack</span>
                  <select
                    className="wx-select"
                    aria-label="Acknowledgment status"
                    value={ackFilter}
                    onChange={(e) => {
                      setAckFilter(e.target.value as AckFilter);
                      setPage(1);
                    }}
                    style={selectStyle}
                  >
                    <option value="all">All</option>
                    <option value="unacknowledged">Unacknowledged</option>
                    <option value="acknowledged">Acknowledged</option>
                  </select>
                </label>
                {activeFilters > 0 ? (
                  <Button size="sm" tone="tertiary" onClick={clearFilters}>
                    Clear
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        }
        table={
          filteredAlerts.length === 0 ? (
            <div style={{ padding: "2rem 1.5rem" }}>
              <EmptyState
                title={activeFilters > 0 ? "No matching SOS alerts" : "No active SOS"}
                description={
                  activeFilters > 0
                    ? "Try adjusting the SOS filters."
                    : "The server answered successfully and no SOS alert is currently open."
                }
                action={
                  activeFilters > 0 ? (
                    <Button size="sm" tone="secondary" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div style={tableWrapStyle}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: "20%" }}>Clinician</th>
                    <th style={{ width: "18%" }}>Alert</th>
                    <th style={{ width: "18%" }}>State</th>
                    <th style={{ width: "16%" }}>Raised</th>
                    <th style={{ width: "12%" }}>Open for</th>
                    <th style={{ width: "10%" }}>Ack</th>
                    <th style={{ width: "6%", textAlign: "right" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedAlerts.map((alert) => (
                    <tr key={alert.id}>
                      <td>{alert.postedByFirstName}</td>
                      <td>
                        <Link to={`/safety/sos/${alert.id}`} style={linkStyle}>
                          {shortId(alert.id)}
                        </Link>
                      </td>
                      <td>
                        <SosStatePill state={alert.lifecycleState} />
                      </td>
                      <td style={{ fontVariantNumeric: "tabular-nums" }}>
                        {dateTime(alert.postedAt)}
                      </td>
                      <td style={{ fontVariantNumeric: "tabular-nums" }}>
                        {durationLabel(alert.minutesOpen ?? minutesSince(alert.postedAt))}
                      </td>
                      <td>
                        {alert.acknowledgedAt ? (
                          <span style={secondaryTextStyle}>{dateTime(alert.acknowledgedAt)}</span>
                        ) : (
                          <span style={{ color: "var(--color-error)", fontWeight: 600 }}>
                            Nobody yet
                          </span>
                        )}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <Button
                          size="sm"
                          tone="secondary"
                          disabled={ackOpening !== null}
                          onClick={() => void openAck(alert.id, alert.postedByFirstName)}
                        >
                          {ackOpening === alert.id ? "Opening..." : "Acknowledge"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <OffsetPagination
                page={activePage}
                pageSize={pageSize}
                totalItems={filteredAlerts.length}
                onPageChange={setPage}
                onPageSizeChange={(nextPageSize) => {
                  setPageSize(nextPageSize);
                  setPage(1);
                }}
                pageSizeOptions={PAGE_SIZES}
                noun="alerts"
              />
            </div>
          )
        }
        fullPageScroll
      />
      {ackFor ? (
        <FormModal
          key={ackFor.id}
          title={`Acknowledge ${ackFor.who}'s SOS`}
          busy={saving}
          error={modalError}
          onClose={closeAck}
          save={
            <Button
              tone="primary"
              size="lg"
              type="button"
              onClick={() => void submitAck()}
              disabled={
                saving || nothingToSubmit || !meetsMinChars(actionTaken, ACK_ACTION_TAKEN_MIN_CHARS)
              }
            >
              {saving ? "Recording..." : "Record acknowledgment"}
            </Button>
          }
        >
          <Notice tone="warning">
            This records that <strong>you</strong> answered, at this moment, and what you did. It
            does not close the alert.
          </Notice>
          <TextAreaField
            label="What did you do?"
            value={actionTaken}
            onChange={setActionTaken}
            rows={4}
            minChars={ACK_ACTION_TAKEN_MIN_CHARS}
            hint="Who you reached, on what number, and what you asked them to do."
          />
          <SelectField
            label="Outcome of your action"
            value={outcome}
            options={ACKNOWLEDGMENT_OUTCOMES.map((v) => ({ value: v, label: humanize(v) }))}
            onChange={setOutcome}
          />
          <TextField
            label="Number you called (masked)"
            value={phoneMasked}
            onChange={setPhoneMasked}
            placeholder="***-***-4417"
            hint="Masked on purpose. Leave blank if you did not call."
          />
          <span style={secondaryTextStyle}>
            This acknowledgment is stamped against version {ackFor.version} of the alert. If the
            alert changes while you type and the server refuses it, the version is re-read for you
            and what you typed is kept.
          </span>
        </FormModal>
      ) : null}
    </>
  );
}

const linkButtonStyle = {
  minHeight: "2.25rem",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "0 0.75rem",
  borderRadius: "var(--radius-md)",
  background: "var(--color-surface-container)",
  color: "var(--color-on-surface)",
  fontSize: "0.85rem",
  fontWeight: 600,
  textDecoration: "none",
};
const linkStyle = {
  color: "var(--color-primary)",
  textDecoration: "none",
  fontFamily: "var(--font-mono)",
};
const filterShellStyle = {
  display: "flex",
  flexDirection: "column" as const,
  gap: "0.75rem",
  padding: "0 1.5rem 0.75rem",
};
const toolbarStyle = {
  display: "flex",
  flexWrap: "wrap" as const,
  alignItems: "center",
  justifyContent: "space-between",
  gap: "1rem",
};
const toolbarTitleStyle = {
  display: "flex",
  flexDirection: "column" as const,
  gap: "0.125rem",
  color: "var(--color-on-surface)",
  fontSize: "0.875rem",
};
const toolbarEyebrowStyle = {
  color: "var(--color-on-surface-variant)",
  fontSize: "0.75rem",
};
const controlGroupStyle = {
  display: "flex",
  alignItems: "center",
  gap: "0.5rem",
  flexWrap: "wrap" as const,
};
const searchInputStyle = { minWidth: "16rem", height: "2.25rem", fontSize: "0.85rem" };
const selectStyle = { height: "2.25rem", fontSize: "0.85rem", cursor: "pointer" };
const tableWrapStyle = {
  width: "100%",
  overflowX: "auto" as const,
  padding: "0 1.5rem 1.5rem 1.5rem",
};
const secondaryTextStyle = {
  color: "var(--color-on-surface-variant)",
  fontSize: "0.75rem",
};
