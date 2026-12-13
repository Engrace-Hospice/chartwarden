import {
  Button,
  CenteredCardLayout,
  EmptyState,
  Glyph,
  InlineAlert,
  LoadingSpinner,
  UnstyledList,
  useApiClient,
} from "@chartwarden/ui";
import type { JSX } from "react";
// apps/admin/src/shell — Organization Select (M1/M34, ADR-0030). Ported from
// apps/web/src/modules/02-identity/organization-select.tsx: a multi-org platform-ops user picks the
// org that binds the session. Backed by the real M2 routes GET /api/v1/auth/memberships +
// POST /api/v1/auth/select-organization via the generated client. Laid out like the console's sign-in and
// step-up cards (brand lockup above the card); each organization is a `wx-drawer-card` row (the list table's min-width does not fit the card).
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { NETWORK_FAILURE_MESSAGE, selectionFailure } from "./auth-messages";
import { BrandLockup } from "./brand-lockup";

type MembershipStatus = "pending" | "active" | "suspended" | "revoked";
interface MembershipView {
  membershipId: string;
  organizationId: string;
  organizationName: string;
  status: MembershipStatus;
  isAdmin: boolean;
  defaultLocationIds: string[];
}

type LoadState =
  | { kind: "loading" }
  | {
      kind: "error";
      message: string;
      reference?: string;
      action?: { href: string; label: string };
    }
  | { kind: "ready"; memberships: MembershipView[] };

export function OrganizationSelect(): JSX.Element {
  const client = useApiClient();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selecting, setSelecting] = useState<string | null>(null);
  // "Try again" re-runs the load below; a page reload from the picker (pre-org session) is not an option.
  const [attempt, setAttempt] = useState(0);

  function retry(): void {
    setSelecting(null);
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the load on "Try again".
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        // `response.ok`, not just `error`: openapi-fetch leaves `error` undefined for a refusal with an empty body.
        const { data, error, response } = await client.GET("/api/v1/auth/memberships");
        if (!active) return;
        if (error || !response.ok) {
          setState({
            kind: "error",
            message: "Could not load your organizations. Please sign in again.",
          });
          return;
        }
        const memberships = ((data?.memberships ?? []) as MembershipView[]).filter(
          (m) => m.status === "active",
        );
        setState({ kind: "ready", memberships });
      } catch {
        // A rejected request (network down, aborted) must not leave the spinner up forever.
        if (active) setState({ kind: "error", message: NETWORK_FAILURE_MESSAGE });
      }
    })();
    return () => {
      active = false;
    };
  }, [client, attempt]);

  async function select(organizationId: string): Promise<void> {
    setSelecting(organizationId);
    let refusal: unknown = null;
    try {
      const { error, response } = await client.POST("/api/v1/auth/select-organization", {
        body: { organizationId },
      });
      // An empty-bodied refusal (a proxy's 401/502) has no `error`; it is still a refusal, never a binding.
      // (openapi-fetch gives `""` for an empty text body, so test truthiness, not nullishness.)
      refusal = error || !response.ok ? error || {} : null;
    } catch {
      // A thrown request (network down, aborted) is a refusal too; without this the row stays busy forever.
      setSelecting(null);
      setState({ kind: "error", message: NETWORK_FAILURE_MESSAGE });
      return;
    }
    if (refusal) {
      setSelecting(null);
      setState({ kind: "error", ...selectionFailure(refusal) });
      return;
    }
    // The session's active org is now bound server-side. Re-bootstrap the app with a full load (not
    // an SPA navigate) so ActorSessionProvider re-fetches /auth/context and the whole shell — nav,
    // the platform_ops guard — sees the bound org. An SPA navigate would keep the stale pre-org
    // session in memory and the guard would bounce straight back here.
    window.location.assign("/");
  }

  return (
    <CenteredCardLayout
      brand={<BrandLockup />}
      footer={<Link to="/login">Sign in as someone else</Link>}
    >
      <div className="wx-form-stack">
        <div className="wx-auth-head">
          <h1>Select organization</h1>
          <p>Choose the organization this session works in.</p>
        </div>
        {state.kind === "loading" ? <LoadingSpinner label="Loading your organizations…" /> : null}
        {state.kind === "error" ? (
          <InlineAlert tone="error">
            <strong>Unavailable</strong> {state.message}
            {state.reference ? <> Reference: {state.reference}.</> : null}
          </InlineAlert>
        ) : null}
        {state.kind === "error" && state.action ? (
          <Link to={state.action.href}>{state.action.label}</Link>
        ) : null}
        {state.kind === "error" && !state.action ? (
          <Button tone="secondary" onClick={retry}>
            Try again
          </Button>
        ) : null}
        {state.kind === "ready" && state.memberships.length === 0 ? (
          <EmptyState
            title="No active organizations"
            description="Your account has no active membership. Contact your administrator."
          />
        ) : null}
        {state.kind === "ready" && state.memberships.length > 0 ? (
          <UnstyledList className="wx-form-stack" aria-label="Your organizations">
            {state.memberships.map((m) => (
              <li key={m.membershipId} className="wx-drawer-card">
                <div className="wx-drawer-card-head">
                  <div className="wx-card-head-main">
                    <span className="wx-row-title">{m.organizationName}</span>
                    {m.isAdmin ? <span className="wx-row-sub">Admin</span> : null}
                  </div>
                  <Button
                    tone="secondary"
                    size="sm"
                    loading={selecting === m.organizationId}
                    disabled={selecting !== null}
                    aria-label={`Select ${m.organizationName}`}
                    onClick={() => void select(m.organizationId)}
                  >
                    Select
                    <Glyph name="chevron-right" size={14} />
                  </Button>
                </div>
              </li>
            ))}
          </UnstyledList>
        ) : null}
      </div>
    </CenteredCardLayout>
  );
}
