import {
  EmptyState,
  Glyph,
  LoadingSpinner,
  OffsetPagination,
  StatGrid,
  StatusPill,
  t,
  useApiClient,
} from "@chartwarden/ui";
import type { CSSProperties, JSX } from "react";
// apps/web/src/modules/06-admission — Compliance Dashboard (M6 §5.2.11, Track B / ADR-0030).
// Spec: docs/design/screens/clinical/CHARTWARDEN_UI_ELECTION_CERTIFICATION.md — "Use Dashboard."
// Org-wide compliance windows (F2F / recert / NOR / late-CTI) read from GET /api/v1/compliance-windows
// via the generated typed client; a row deep-links to the owning admission's Compliance tab. The
// server enforces every scope (ADR-0030 — no authz on the frontend). Reconciled to Lantern (R1): §6.6
// status pills (overdue → error tone), mono ids. Lays out as a tab of the Admissions area (shared
// admissions-chrome: sub-tabs, stat cards that filter by state, filter panel, list table).
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { WINDOW_TONE, stateLabel } from "./admission-status";
import { AdmissionsTabs, Filter, Stat } from "./admissions-chrome";
import { ADDENDUM_WINDOW_LABEL } from "./election-addendum-format";

interface WindowRow {
  id: string;
  state: string;
  version: number;
  admissionId?: string;
  dueAt?: string;
  /** The window kind, when the list read carries it (the FY2027 addendum kinds get plain labels). */
  windowKind?: string;
}

/** A window's kind label: the FY2027 addendum windows by name, others humanized, else the generic line. */
export function windowKindLabel(kind?: string): string {
  if (!kind) return "Admission compliance window";
  return ADDENDUM_WINDOW_LABEL[kind] ?? stateLabel(kind);
}

const WINDOW_PAGE_SIZES = [5, 10, 15, 20, 30, 50] as const;
const CERT_WINDOW_KINDS: ReadonlySet<string> = new Set([
  "cti_signature_lookahead_14d",
  "recert_due_14d",
  "recert_due_7d",
  "f2f_recert_30d_prior",
]);

export function ComplianceDashboard(): JSX.Element {
  const client = useApiClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const focusWindowId = searchParams.get("focus");
  const state = searchParams.get("state") ?? "";
  const attention = searchParams.get("attention") ?? "";
  const [searchQuery, setSearchQuery] = useState("");
  const [items, setItems] = useState<WindowRow[]>([]);
  const [summaryItems, setSummaryItems] = useState<WindowRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const serverState = attention === "certifications" ? "closing_soon" : state;
  const load = useCallback(
    async (cursor?: string) => {
      if (cursor) setLoadingMore(true);
      else {
        setLoading(true);
        setError(null);
        setItems([]);
        setNextCursor(null);
        setPage(1);
      }
      const query: { state?: string; limit: number; cursor?: string } = {
        limit: 200,
        ...(serverState ? { state: serverState } : {}),
        ...(cursor ? { cursor } : {}),
      };
      const [queueResult, summaryResult] = await Promise.all([
        client.GET("/api/v1/compliance-windows", { params: { query } }),
        cursor || !serverState
          ? Promise.resolve(null)
          : client.GET("/api/v1/compliance-windows", { params: { query: { limit: 200 } } }),
      ]);
      if (queueResult.error || summaryResult?.error) {
        setError("Could not load compliance windows.");
        if (cursor) setLoadingMore(false);
        else setLoading(false);
        return;
      }
      let queueItems = queueResult.data?.items ?? [];
      let queueCursor = queueResult.data?.nextCursor ?? null;
      while (
        attention === "certifications" &&
        !cursor &&
        queueCursor &&
        !queueItems.some((window) => CERT_WINDOW_KINDS.has(window.windowKind ?? ""))
      ) {
        const nextPage = await client.GET("/api/v1/compliance-windows", {
          params: { query: { state: "closing_soon", limit: 200, cursor: queueCursor } },
        });
        if (nextPage.error) {
          setError("Could not load compliance windows.");
          setLoading(false);
          return;
        }
        queueItems = [...queueItems, ...(nextPage.data?.items ?? [])];
        queueCursor = nextPage.data?.nextCursor ?? null;
      }
      setItems((current) =>
        cursor
          ? [...current, ...queueItems]
          : queueItems,
      );
      setNextCursor(queueCursor);
      if (!cursor) {
        setSummaryItems(summaryResult?.data?.items ?? queueResult.data?.items ?? []);
      }
      if (cursor) setLoadingMore(false);
      else setLoading(false);
    },
    [attention, client, serverState],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const open = summaryItems.filter((w) => w.state === "open").length;
  const overdue = summaryItems.filter((w) => w.state === "overdue").length;
  const closed = summaryItems.filter((w) => w.state === "closed").length;
  const filtered = items
    .filter((w) => {
      const q = searchQuery.trim().toLowerCase();
      if (attention === "certifications") {
        if (w.state !== "closing_soon" || !CERT_WINDOW_KINDS.has(w.windowKind ?? "")) return false;
      } else if (state && w.state !== state) return false;
      return !q || w.id.toLowerCase().includes(q) || w.state.toLowerCase().includes(q);
    })
    .sort((a, b) => Date.parse(a.dueAt ?? "") - Date.parse(b.dueAt ?? ""));
  const hasActiveFilters = searchQuery !== "" || state !== "" || attention !== "";
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const activePage = Math.min(page, pageCount);
  const pagedItems = filtered.slice((activePage - 1) * pageSize, activePage * pageSize);
  const focusIndex = filtered.findIndex((window) => window.id === focusWindowId);

  useEffect(() => {
    if (focusIndex >= 0) setPage(Math.floor(focusIndex / pageSize) + 1);
  }, [focusIndex, pageSize]);

  const loadMore = (): void => {
    if (nextCursor && !loadingMore) void load(nextCursor);
  };

  function clearFilters(): void {
    setSearchQuery("");
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("state");
        next.delete("attention");
        return next;
      },
      { replace: true },
    );
    setPage(1);
  }

  const pick = (next: string) => {
    const selected = state === next ? "" : next;
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.delete("attention");
        if (selected) params.set("state", selected);
        else params.delete("state");
        return params;
      },
      { replace: true },
    );
    setPage(1);
  };

  return (
    <div className="wx-admissions">
      <div className="wx-admissions-main">
        <header className="wx-page-head">
          <div>
            <h1 style={{ fontSize: "1.875rem" }}>Admissions</h1>
            <p>
              Track admission compliance windows, overdue work, and closed readiness checkpoints.
            </p>
          </div>
        </header>

        <AdmissionsTabs current="/compliance/admissions" />

        <StatGrid label="Compliance windows summary">
          <Stat
            icon="clock"
            value={open}
            label="Open"
            hint="Active windows"
            onSelect={() => pick("open")}
            selected={state === "open"}
          />
          <Stat
            icon="alert-circle"
            value={overdue}
            label="Overdue"
            hint="Needs attention"
            color={overdue > 0 ? t.error : "var(--color-viz-amber)"}
            onSelect={() => pick("overdue")}
            selected={state === "overdue"}
          />
          <Stat
            icon="check-circle"
            value={closed}
            label="Closed"
            hint="Completed windows"
            color={t.success}
            onSelect={() => pick("closed")}
            selected={state === "closed"}
          />
          <Stat
            icon="filter"
            value={filtered.length}
            label="In View"
            hint="After filters"
            color="var(--color-viz-violet)"
          />
        </StatGrid>

        <div className="wx-filter-panel">
          <label className="wx-search-field">
            <Glyph name="search" size={16} />
            <input
              type="search"
              placeholder="Search windows by ID or state…"
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setPage(1);
              }}
              aria-label="Search compliance windows"
            />
          </label>
          <Filter
            label="State"
            value={attention === "certifications" ? "" : state}
            onChange={(v) => {
              setSearchParams(
                (current) => {
                  const params = new URLSearchParams(current);
                  params.delete("attention");
                  if (v) params.set("state", v);
                  else params.delete("state");
                  return params;
                },
                { replace: true },
              );
              setPage(1);
            }}
            ariaLabel="Window state"
          >
            <option value="">All</option>
            <option value="open">Open</option>
            <option value="overdue">Overdue</option>
            <option value="closing_soon">Closing soon</option>
            <option value="closed">Closed</option>
          </Filter>
          {attention === "certifications" ? (
            <span className="wx-home-pill" style={{ alignSelf: "center" }}>
              CTI / recertification due soon
            </span>
          ) : null}
          {hasActiveFilters ? (
            <button type="button" className="wx-btn-secondary" onClick={clearFilters}>
              <Glyph name="filter" size={15} /> Clear
            </button>
          ) : null}
        </div>

        {error ? (
          <div className="wx-list-state" role="alert">
            <EmptyState title="Compliance windows unavailable" description={error} />
            <button type="button" className="wx-btn-secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        ) : loading && items.length === 0 ? (
          <LoadingSpinner />
        ) : filtered.length === 0 ? (
          <div className="wx-list-state">
            <EmptyState
              title={
                hasActiveFilters ? "No matching compliance windows found" : "No compliance windows"
              }
              description={
                hasActiveFilters
                  ? "Try adjusting the search or state filter."
                  : "Windows open as admissions reach their compliance checkpoints."
              }
            />
            {hasActiveFilters ? (
              <button type="button" className="wx-btn-secondary" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
            {nextCursor ? (
              <button
                type="button"
                className="wx-btn-secondary"
                onClick={loadMore}
                disabled={loadingMore}
              >
                {loadingMore ? "Loading…" : "Load more windows"}
              </button>
            ) : null}
          </div>
        ) : (
          <section
            className="wx-list-table-wrap"
            aria-label="Compliance windows"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a horizontally scrollable region must be keyboard-focusable (axe scrollable-region-focusable).
            tabIndex={0}
          >
            <WindowTable items={pagedItems} focusWindowId={focusWindowId} />
            <OffsetPagination
              page={activePage}
              pageSize={pageSize}
              totalItems={filtered.length}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              pageSizeOptions={WINDOW_PAGE_SIZES}
              noun="windows"
            />
            {nextCursor ? (
              <div style={{ display: "flex", justifyContent: "center", padding: "0.75rem" }}>
                <button
                  type="button"
                  className="wx-btn-secondary"
                  onClick={loadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? "Loading…" : "Load more windows"}
                </button>
              </div>
            ) : null}
          </section>
        )}
      </div>
    </div>
  );
}

function WindowTable({
  items,
  focusWindowId,
}: {
  items: WindowRow[];
  focusWindowId: string | null;
}): JSX.Element {
  return (
    <table className="wx-list-table">
      <caption className="wx-sr-only">Compliance windows</caption>
      <thead>
        <tr>
          <th scope="col" style={{ width: "58%" }}>
            Window
          </th>
          <th scope="col" style={{ width: "22%" }}>
            State
          </th>
          <th scope="col" style={{ width: "20%" }}>
            Version
          </th>
        </tr>
      </thead>
      <tbody>
        {items.map((w) => (
          <tr
            key={w.id}
            style={{
              cursor: "default",
              background:
                w.id === focusWindowId
                  ? "color-mix(in srgb, var(--color-warning) 14%, transparent)"
                  : undefined,
            }}
          >
            <td>
              <span style={{ display: "flex", alignItems: "center", gap: "0.625rem", minWidth: 0 }}>
                <span style={rowIconStyle(w.state)} aria-hidden>
                  <Glyph name={w.state === "overdue" ? "alert" : "clock"} size={16} />
                </span>
                <span style={{ minWidth: 0 }}>
                  <span className="wx-row-title wx-data-md" style={{ cursor: "default" }}>
                    {w.id}
                  </span>
                  <span className="wx-row-sub">{windowKindLabel(w.windowKind)}</span>
                </span>
              </span>
            </td>
            <td>
              <StatusPill label={stateLabel(w.state)} tone={WINDOW_TONE[w.state] ?? "neutral"} />
            </td>
            <td className="wx-nums">v{w.version}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function rowIconStyle(state: string): CSSProperties {
  const urgent = state === "overdue";
  return {
    width: "2rem",
    height: "2rem",
    borderRadius: "var(--radius-md)",
    background: urgent
      ? "color-mix(in srgb, var(--color-error) 12%, transparent)"
      : "var(--color-primary-tint)",
    color: urgent ? "var(--color-error)" : "var(--color-primary)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  };
}
