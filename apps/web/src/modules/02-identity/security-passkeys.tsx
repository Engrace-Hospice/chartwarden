import type { PasskeyInfo } from "@chartwarden/auth/client";
import {
  Button,
  EmptyState,
  Glyph,
  LoadingSpinner,
  OffsetPagination,
  PageHeader,
  StatusPill,
  WorkQueueLayout,
  safeReturnTo,
} from "@chartwarden/ui";
import type { CSSProperties, JSX } from "react";
// apps/web/src/modules/02-identity — Passkey enrollment & management (M2 Auth, ADR-0034 follow-up).
// Spec: docs/design/screens/core/CHARTWARDEN_UI_AUTH.md "passkey enrollment". An authenticated user registers a
// WebAuthn passkey (authClient.passkey.addPasskey) and lists/removes them. The WebAuthn ceremony is
// browser-only (a real authenticator) — not CI-testable — so this is build-/e2e-verified.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { markPasskeyEnrolledDuringPage } from "../../shell/passkey-prompt-state";
import { useSession } from "../../shell/session";
import { stepUpRedirectFor } from "../../shell/step-up-redirect";
import { authClient } from "./auth-client";
import { PASSKEY_REGISTERED_STATE } from "./auth-continuation";

const PASSKEY_PAGE_SIZES = [5, 10, 15, 20, 30, 50] as const;

export function SecurityPasskeys(): JSX.Element {
  const [passkeys, setPasskeys] = useState<PasskeyInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [deviceFilter, setDeviceFilter] = useState<
    "all" | "platform" | "cross-platform" | "unknown"
  >("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const navigate = useNavigate();
  const location = useLocation();
  const session = useSession();
  // The same-origin path to resume after successful registration, validated like the step-up return target.
  const [params] = useSearchParams();
  const rawReturnTo = params.get("returnTo");
  const returnTo = rawReturnTo === null ? null : safeReturnTo(rawReturnTo);
  const [registered, setRegistered] = useState(false);
  const [awaitingPasskeyProof, setAwaitingPasskeyProof] = useState(false);
  // Set only by organization select when the server refused to bind an org for want of a passkey.
  const sentByRefusal = params.get("enrolment") === "required";
  const enrollmentRequirement =
    params.get("requirement") === "second_factor" ? "second_factor" : "passkey";

  const load = useCallback(async () => {
    try {
      const { data, error: err } = await authClient.passkey.listUserPasskeys();
      if (err) {
        setError("Could not load your passkeys.");
        // `passkeys === null` is the "still loading" state (drives the spinner below) — leaving it
        // null on a load error kept the spinner spinning forever alongside the error message instead
        // of settling into the empty state.
        setPasskeys([]);
        return;
      }
      setPasskeys(data ?? []);
    } catch {
      setError("Could not load your passkeys.");
      setPasskeys([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function register(): Promise<void> {
    setBusy(true);
    setError(null);
    let err: Awaited<ReturnType<typeof authClient.passkey.addPasskey>>["error"];
    try {
      ({ error: err } = await authClient.passkey.addPasskey(
        name.trim() ? { name: name.trim() } : undefined,
      ));
    } catch {
      setBusy(false);
      setError("Passkey setup could not connect. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if (err) {
      // Changing a sign-in factor needs a fresh second-factor check: send the user to prove it, then back here.
      const toStepUp = stepUpRedirectFor(err, `${location.pathname}${location.search}`);
      if (toStepUp !== null) {
        navigate(sentByRefusal && !session?.organizationId ? "/login" : toStepUp);
        return;
      }
      setError("Passkey registration failed or was cancelled.");
      return;
    }
    setName("");
    if (session?.userId) markPasskeyEnrolledDuringPage(session.userId);
    void load();
    if (sentByRefusal) setAwaitingPasskeyProof(true);
    else if (returnTo) navigate(returnTo, { replace: true, state: PASSKEY_REGISTERED_STATE });
    else setRegistered(true);
  }

  async function verifyNewPasskey(): Promise<void> {
    setBusy(true);
    setError(null);
    let err: Awaited<ReturnType<typeof authClient.signIn.passkey>>["error"];
    try {
      ({ error: err } = await authClient.signIn.passkey());
    } catch {
      setBusy(false);
      setError("Passkey sign-in could not connect. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if (err) {
      setError(
        "Your passkey was added. Sign in with it now to finish setup; if it is on another device, choose that device in the browser prompt.",
      );
      return;
    }
    navigate(returnTo ?? "/login/organization", {
      replace: true,
      state: PASSKEY_REGISTERED_STATE,
    });
  }

  async function signOut(): Promise<void> {
    try {
      await authClient.signOut();
    } catch {
      // The session may already be unusable; the sign-in page is where this ends either way.
    }
    navigate("/login", { replace: true });
  }

  async function remove(id: string): Promise<void> {
    let err: Awaited<ReturnType<typeof authClient.passkey.deletePasskey>>["error"];
    try {
      ({ error: err } = await authClient.passkey.deletePasskey({ id }));
    } catch {
      setError("Passkey removal could not connect. Check your connection and try again.");
      return;
    }
    if (err) {
      const toStepUp = stepUpRedirectFor(err, `${location.pathname}${location.search}`);
      if (toStepUp !== null) {
        navigate(toStepUp);
        return;
      }
      setError("Could not remove that passkey.");
      return;
    }
    void load();
  }

  const filteredPasskeys = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (passkeys ?? []).filter((passkey) => {
      const device = normalizeDeviceType(passkey.deviceType);
      const matchesDevice = deviceFilter === "all" || device === deviceFilter;
      const matchesSearch =
        q.length === 0 ||
        (passkey.name ?? "Passkey").toLowerCase().includes(q) ||
        (passkey.deviceType ?? "unknown").toLowerCase().includes(q) ||
        passkey.id.toLowerCase().includes(q);
      return matchesDevice && matchesSearch;
    });
  }, [deviceFilter, passkeys, searchQuery]);

  const hasActiveFilters = searchQuery.trim() !== "" || deviceFilter !== "all";
  const pageCount = Math.max(1, Math.ceil(filteredPasskeys.length / pageSize));
  const activePage = Math.min(page, pageCount);
  const pagedPasskeys = filteredPasskeys.slice((activePage - 1) * pageSize, activePage * pageSize);

  const clearFilters = (): void => {
    setSearchQuery("");
    setDeviceFilter("all");
    setPage(1);
  };

  return (
    <WorkQueueLayout
      header={
        <PageHeader title="Sign-in security">
          <div
            style={{
              color: "var(--color-on-surface-variant)",
              fontSize: "0.875rem",
            }}
          >
            Manage passkeys and your authenticator app. A passkey can be synced to your devices or
            used from another device during sign-in.
          </div>
        </PageHeader>
      }
      filters={
        <div style={filterShellStyle}>
          {sentByRefusal && !registered ? (
            <div role="alert" style={noticeBannerStyle}>
              <Glyph name="alert" size={16} />
              <span>
                {enrollmentRequirement === "passkey"
                  ? "Your role requires a passkey. Add one here, then sign in with it to continue."
                  : "Your role requires a second factor. A passkey can meet this requirement; you can also set up an authenticator app."}
              </span>
            </div>
          ) : null}
          {awaitingPasskeyProof ? (
            <section aria-labelledby="passkey-proof-title" style={proofCardStyle}>
              <h2 id="passkey-proof-title" style={proofTitleStyle}>
                Passkey added
              </h2>
              <p style={proofTextStyle}>
                For security, confirm that it works before we open your organization. The browser
                may offer this device, a security key, or another device such as your phone.
              </p>
              <Button tone="primary" disabled={busy} onClick={() => void verifyNewPasskey()}>
                {busy ? "Waiting for passkey…" : "Continue with this passkey"}
              </Button>
              <button type="button" onClick={() => void signOut()} style={proofLinkStyle}>
                Sign out
              </button>
            </section>
          ) : null}
          {registered ? (
            <output style={inlineClusterStyle}>
              <Glyph name="check" size={16} />
              <span>Passkey registered successfully.</span>
            </output>
          ) : null}
          {error ? (
            <div role="alert" style={errorBannerStyle}>
              <div style={inlineClusterStyle}>
                <Glyph name="alert" size={16} />
                <span>{error}</span>
              </div>
              <Button size="sm" tone="tertiary" onClick={() => setError(null)}>
                Dismiss
              </Button>
            </div>
          ) : null}

          <div style={toolbarStyle}>
            {!awaitingPasskeyProof ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void register();
                }}
                style={registerFormStyle}
              >
                <div style={passkeyNameFieldStyle}>
                  <label htmlFor="passkey-name" style={fieldLabelStyle}>
                    Passkey name <span style={optionalLabelStyle}>(optional)</span>
                  </label>

                  <input
                    id="passkey-name"
                    placeholder="e.g. Work laptop"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    disabled={busy}
                    autoComplete="off"
                    maxLength={100}
                    style={searchInputStyle}
                  />
                </div>
                <Button type="submit" tone="primary" disabled={busy}>
                  {busy ? "Registering..." : "Register passkey"}
                </Button>
              </form>
            ) : null}

            {!awaitingPasskeyProof &&
            (!sentByRefusal || enrollmentRequirement === "second_factor") ? (
              <p style={authenticatorLinkStyle}>
                <Link
                  to={
                    sentByRefusal
                      ? `/login/security?returnTo=${encodeURIComponent(returnTo ?? "/login/organization")}&enrolment=required&requirement=second_factor`
                      : "/security/authenticator"
                  }
                >
                  Set up or manage your authenticator app
                </Link>
              </p>
            ) : null}

            <div style={controlGroupStyle}>
              <div style={searchBoxStyle}>
                <Glyph name="search" size={14} />
                <input
                  type="search"
                  placeholder="Search passkeys..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Search passkeys"
                  style={embeddedSearchInputStyle}
                />
              </div>
              <label className="wx-filter-field">
                <span>Device</span>
                <select
                  className="wx-select"
                  value={deviceFilter}
                  onChange={(e) => {
                    setDeviceFilter(e.target.value as typeof deviceFilter);
                    setPage(1);
                  }}
                  aria-label="Filter by authenticator type"
                >
                  <option value="all">All</option>
                  <option value="platform">This device</option>
                  <option value="cross-platform">Security key</option>
                  <option value="unknown">Unknown</option>
                </select>
              </label>
              {hasActiveFilters ? (
                <Button size="sm" tone="tertiary" onClick={clearFilters}>
                  Clear
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      }
      table={
        passkeys === null ? (
          <div style={{ padding: "3rem 1.5rem", textAlign: "center" }}>
            <LoadingSpinner />
          </div>
        ) : filteredPasskeys.length === 0 ? (
          <div style={{ padding: "2rem 1.5rem" }}>
            <EmptyState
              title={hasActiveFilters ? "No matching passkeys" : "No passkeys"}
              description={
                hasActiveFilters
                  ? "Try a different name or clear the active filters."
                  : "Register a passkey to sign in without a password."
              }
              action={
                hasActiveFilters ? (
                  <Button tone="secondary" size="sm" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div style={tableWrapStyle}>
            <table style={tableStyle}>
              <thead>
                <tr style={headRowStyle}>
                  <th style={{ ...thStyle, width: "38%" }}>Passkey</th>
                  <th style={{ ...thStyle, width: "22%" }}>Device</th>
                  <th style={{ ...thStyle, width: "20%" }}>Created</th>
                  <th style={{ ...thStyle, width: "20%", textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pagedPasskeys.map((passkey) => (
                  <tr key={passkey.id} style={rowStyle}>
                    <td style={tdStyle}>
                      <PasskeyCell passkey={passkey} />
                    </td>
                    <td style={tdStyle}>
                      <StatusPill
                        label={deviceLabel(passkey.deviceType)}
                        tone={
                          normalizeDeviceType(passkey.deviceType) === "unknown"
                            ? "neutral"
                            : "progress"
                        }
                      />
                    </td>
                    <td style={{ ...tdStyle, fontVariantNumeric: "tabular-nums" }}>
                      {formatDate(passkey.createdAt)}
                    </td>
                    <td style={{ ...tdStyle, textAlign: "right" }}>
                      <Button size="sm" tone="danger" onClick={() => void remove(passkey.id)}>
                        Remove
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <OffsetPagination
              page={activePage}
              pageSize={pageSize}
              totalItems={filteredPasskeys.length}
              onPageChange={setPage}
              onPageSizeChange={(nextPageSize) => {
                setPageSize(nextPageSize);
                setPage(1);
              }}
              pageSizeOptions={PASSKEY_PAGE_SIZES}
              noun="passkeys"
            />
          </div>
        )
      }
      fullPageScroll
    />
  );
}

function PasskeyCell({ passkey }: { passkey: PasskeyInfo }): JSX.Element {
  return (
    <div style={passkeyCellStyle}>
      <div style={avatarStyle} aria-hidden>
        <Glyph name="lock" size={16} />
      </div>
      <div style={cellTextStyle}>
        <span style={primaryTextStyle}>{passkey.name ?? "Passkey"}</span>
        <code className="wx-data-md" style={secondaryCodeStyle}>
          {shortId(passkey.id)}
        </code>
      </div>
    </div>
  );
}

function normalizeDeviceType(
  value: string | null | undefined,
): "platform" | "cross-platform" | "unknown" {
  if (value === "platform" || value === "cross-platform") return value;
  return "unknown";
}

function deviceLabel(value: string | null | undefined): string {
  switch (normalizeDeviceType(value)) {
    case "platform":
      return "This device";
    case "cross-platform":
      return "Security key";
    case "unknown":
      return "Unknown";
  }
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function shortId(value: string): string {
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value;
}

const filterShellStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.75rem",
  padding: "0 1.5rem 0.75rem",
};
const toolbarStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "1rem",
};
const registerFormStyle: CSSProperties = {
  display: "flex",
  flex: "1 1 24rem",
  alignItems: "center",
  gap: "0.5rem",
  minWidth: "18rem",
};
const controlGroupStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.5rem",
  flexWrap: "wrap",
};
const inlineClusterStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.5rem",
};
const errorBannerStyle: CSSProperties = {
  padding: "0.625rem 1rem",
  borderRadius: "var(--radius-md)",
  background: "color-mix(in srgb, var(--color-error) 12%, transparent)",
  border: "1px solid color-mix(in srgb, var(--color-error) 30%, transparent)",
  color: "var(--color-error)",
  fontSize: "0.85rem",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "0.75rem",
};
const noticeBannerStyle: CSSProperties = {
  ...inlineClusterStyle,
  padding: "0.625rem 1rem",
  borderRadius: "var(--radius-md)",
  background: "var(--color-primary-tint)",
  color: "var(--color-on-surface)",
  fontSize: "0.85rem",
};
const searchInputStyle: CSSProperties = {
  // flex: 1,
  width: "100%",
  minWidth: "12rem",
  height: "2.25rem",
  padding: "0.45rem 0.65rem",
  fontSize: "0.85rem",
};
const searchBoxStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.45rem",
  minWidth: "15rem",
  height: "2.25rem",
  padding: "0 0.65rem",
  borderRadius: "var(--radius-md)",
  background: "var(--color-surface-container)",
  color: "var(--color-on-surface-variant)",
};
const embeddedSearchInputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  border: "none",
  background: "transparent",
  outline: "none",
  color: "var(--color-on-surface)",
  fontSize: "0.85rem",
};
const tableWrapStyle: CSSProperties = {
  width: "100%",
  overflowX: "auto",
  padding: "0 1.5rem 1.5rem",
};
const tableStyle: CSSProperties = {
  display: "table",
  width: "100%",
  borderCollapse: "collapse",
  fontSize: "0.875rem",
};
const headRowStyle: CSSProperties = {
  textAlign: "left",
  color: "var(--color-on-surface-variant)",
  borderBottom: "1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)",
  background: "var(--color-surface-low)",
};
const rowStyle: CSSProperties = {
  borderBottom: "1px solid color-mix(in srgb, var(--color-outline-variant) 30%, transparent)",
};
const thStyle: CSSProperties = {
  padding: "0.625rem 1rem",
  fontWeight: 600,
  fontSize: "0.75rem",
};
const tdStyle: CSSProperties = {
  padding: "0.75rem 1rem",
  verticalAlign: "middle",
};
const passkeyCellStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "0.75rem",
};
const avatarStyle: CSSProperties = {
  width: "2.25rem",
  height: "2.25rem",
  borderRadius: "9999px",
  background: "var(--color-primary-tint)",
  color: "var(--color-primary)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
};
const cellTextStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.15rem",
};
const primaryTextStyle: CSSProperties = {
  fontWeight: 600,
  color: "var(--color-on-surface)",
};
const secondaryCodeStyle: CSSProperties = {
  fontSize: "0.75rem",
  color: "var(--color-on-surface-variant)",
};
const passkeyNameFieldStyle: CSSProperties = {
  display: "flex",
  flex: 1,
  alignItems: "center",
  minWidth: "12rem",
  flexDirection: "column",
  gap: "0.3rem",
};

const fieldLabelStyle: CSSProperties = {
  fontSize: "0.75rem",
  fontWeight: 600,
  color: "var(--color-on-surface)",
};

const optionalLabelStyle: CSSProperties = {
  fontWeight: 400,
  color: "var(--color-on-surface-variant)",
};
const proofCardStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: "0.65rem",
  padding: "1rem",
  borderRadius: "var(--radius-md)",
  border: "1px solid color-mix(in srgb, var(--color-success) 35%, transparent)",
  background: "color-mix(in srgb, var(--color-success) 8%, transparent)",
};
const proofTitleStyle: CSSProperties = {
  margin: 0,
  color: "var(--color-on-surface)",
  fontSize: "1rem",
};
const proofTextStyle: CSSProperties = {
  margin: 0,
  color: "var(--color-on-surface-variant)",
  fontSize: "0.85rem",
  lineHeight: 1.5,
};
const proofLinkStyle: CSSProperties = {
  alignSelf: "flex-start",
  border: 0,
  background: "none",
  color: "var(--color-primary)",
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: "0.85rem",
  padding: 0,
  textDecoration: "none",
};
const authenticatorLinkStyle: CSSProperties = {
  margin: 0,
  fontSize: "0.85rem",
};
