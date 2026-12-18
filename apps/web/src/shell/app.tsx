import type { ScreenRegistry } from "@chartwarden/types";
import type { ApiClient, FeatureFlags, SystemStatusComponent } from "@chartwarden/ui";
import {
  ApiClientProvider,
  Button,
  CorrelationIdProvider,
  DeniedState,
  ErrorBoundary,
  LoadingSpinner,
  SystemStatusProvider,
  ToastProvider,
  t,
} from "@chartwarden/ui";
import type { CSSProperties, ComponentType, JSX, ReactNode } from "react";
// apps/web/src/shell — the app shell (M1, ADR-0030). Composes the cross-cutting providers
// (error boundary, correlation id, API client, session, feature flags, system status) around a
// react-router router built from the screen registry. The shell reads the registry but never
// imports a feature module — modules register their screens at composition (apps/web/src/main.tsx).
import {
  Suspense,
  createElement,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { RouteObject } from "react-router-dom";
import {
  Link,
  Navigate,
  Outlet,
  RouterProvider,
  createBrowserRouter,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { guardChromedRoute, isScreenDenied } from "./actor-session";
import { AlertInboxProvider } from "./alert-inbox";
import { clearAllDrafts } from "./ceremony-drafts";
import {
  getGlobalResponseSignal,
  getLastTenantUnavailableReason,
  setGlobalResponseSignal,
  subscribeGlobalResponseSignal,
} from "./global-response-signal";
import { AppLayout } from "./layout";
import { LiveFeatureFlagProvider } from "./live-feature-flags";
import { NoteClosureProvider } from "./note-closure";
import { noteClosureRedirectFor } from "./note-closure-screens";
import { OfflineBanner } from "./offline-banner";
import { ONBOARDING_HOME, isOnboardingScreen } from "./onboarding-stage";
import { RedirectRememberingLink } from "./redirect-remembering-link";
import type { WebScreen } from "./screen-registry";
import type { Session } from "./session";
import { ActorSessionProvider, useSessionState } from "./session";

export interface AppShellProps {
  registry: ScreenRegistry<WebScreen>;
  client: ApiClient;
  session?: Session | null;
  flags?: FeatureFlags;
  systemStatus?: SystemStatusComponent[];
  correlationId?: string;
  /**
   * An overlay rendered inside the authenticated app frame (the AppLayout) — e.g. M2's idle
   * screen-lock. Injected by the composition root so the shell stays free of feature-module imports
   * (ADR-0030). Only mounts over chromed screens; the chromeless auth flow is never overlaid.
   */
  chromeOverlay?: ReactNode;
  /** Feature-owned access guard injected at composition so the M1 shell remains module-agnostic. */
  chromeGuard?: ComponentType<{ children: ReactNode }>;
  /**
   * Feature-owned guard around each chromed screen (the landing included, as path "/"), inside the app frame: it may show something
   * else in a screen's place or redirect (e.g. the onboarding gate). Injected at composition, so the shell imports no feature module.
   */
  screenGuard?: ComponentType<{ path: string; children: ReactNode }>;
}

function newCorrelationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
    return crypto.randomUUID();
  return "cid-shell";
}

/**
 * Route guard for the chromed app frame (audit #6): no chromed route renders until the session is
 * resolved. While loading we show a spinner (no chrome flash, no premature redirect); an anonymous
 * actor is sent to the chromeless /login flow; an authenticated actor renders the layout (which then
 * applies the pre-org `needsOrgSelection` redirect). An `outage` (TASK-033 / FLOW-004) — the initial
 * context load couldn't reach the backend at all, or got back a non-401 error — sends the actor to
 * the offline page instead of force-logging them out. The server still enforces every route.
 */
function RequireChrome({ children }: { children: ReactNode }): JSX.Element {
  const { status } = useSessionState();
  const { pathname } = useLocation();
  const outcome = guardChromedRoute(status);
  if (outcome === "loading") return <LoadingSpinner label="Loading workspace…" />;
  if (outcome === "redirect") {
    // WP 4.8: a notification link opened signed out finishes after sign-in (only its opaque id is kept).
    return <RedirectRememberingLink to="/login" pathname={pathname} />;
  }
  if (outcome === "outage") {
    const tenantReason = getLastTenantUnavailableReason();
    return (
      <Navigate
        to={tenantReason ? `/tenant-unavailable?reason=${tenantReason}` : "/offline"}
        replace
      />
    );
  }
  return <>{children}</>;
}

/**
 * Route-level counterpart of the nav's `canSeeScreen` (#592 F-025): a typed URL must not open a screen
 * (e.g. a create form) whose `requiredPermission` the actor is known not to hold. Shows a denied state
 * instead of the form; the server still refuses the write either way.
 */
function RequireScreenPermission({
  screen,
  enforce = true,
  children,
}: {
  /** False for a param-path screen: its descriptor key is only a nav key, so nothing is blocked (see the route builder). */
  enforce?: boolean;
  screen: { requiredPermission?: string; requiredAnyPermission?: readonly string[]; title: string };
  children: ReactNode;
}): JSX.Element {
  const { session } = useSessionState();
  if (!enforce || !isScreenDenied(screen, session)) return <>{children}</>;
  return (
    <>
      <h1 className="sr-only">{screen.title}</h1>
      <DeniedState subject="this page" />
    </>
  );
}

/** The role dashboard is ~50 kB of source and only the index route needs it (#849): load it on demand. */
const RoleHome = lazy(() => import("./role-home").then((m) => ({ default: m.RoleHome })));

/** Suspense boundary for a lazily-loaded route screen (TASK-033 route-level code-splitting). */
function withSuspense(element: ReactNode): JSX.Element {
  return <Suspense fallback={<LoadingSpinner label="Loading…" />}>{element}</Suspense>;
}

/** Route-level recovery for stale or unavailable lazy screen chunks; keeps the app shell mounted. */
function RouteLoadError(): JSX.Element {
  const { pathname } = useLocation();
  const patientId = pathname.match(
    /^\/patients\/([^/]+)\/encounters(?:\/[^/]+)?(?:\/compose)?\/?$/,
  )?.[1];
  const patientEncountersPath = patientId
    ? `/patients/${encodeURIComponent(patientId)}/encounters`
    : null;
  const navigationLinkStyle: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "2.5rem",
    padding: "0.5rem 1rem",
    border: `1px solid ${t.cardBorder}`,
    borderRadius: t.radiusMd,
    background: t.surfaceLowest,
    color: t.onSurface,
    fontFamily: t.fontSans,
    fontSize: "0.8125rem",
    fontWeight: 600,
    textDecoration: "none",
  };

  return (
    <main
      role="alert"
      style={{
        display: "grid",
        placeItems: "center",
        minHeight: "min(70vh, 42rem)",
        padding: t.space5,
        color: t.onSurface,
      }}
    >
      <section
        style={{
          width: "min(100%, 36rem)",
          padding: t.space5,
          border: `1px solid ${t.cardBorder}`,
          borderRadius: t.radiusLg,
          background: t.surfaceLowest,
          boxShadow: t.shadowSoft,
        }}
      >
        <h1 style={{ margin: 0, fontFamily: t.fontDisplay, fontSize: "1.35rem", fontWeight: 600 }}>
          This page couldn’t be loaded
        </h1>
        <p
          style={{
            margin: `${t.space3} 0 ${t.space5}`,
            color: t.onSurfaceVariant,
            lineHeight: 1.55,
          }}
        >
          The app may have updated while this page was open, or the connection was interrupted.
          Reload the page to try again. This loading error did not change the patient’s record.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: t.space2 }}>
          <Button onClick={() => window.location.reload()}>Reload page</Button>
          {patientEncountersPath ? (
            <Link to={patientEncountersPath} style={navigationLinkStyle}>
              Return to patient encounters
            </Link>
          ) : (
            <Link to="/" style={navigationLinkStyle}>
              Go to home
            </Link>
          )}
        </div>
      </section>
    </main>
  );
}

/**
 * Watches the API client's global response-status signal (TASK-033) and navigates the WHOLE app —
 * chromed or chromeless — off a 401 (→ /expired) or a 503 (→ /maintenance) observed on any request,
 * not just the initial session bootstrap. Mounted once at the router root (`RootWatcher` below) so
 * it has `useNavigate` access regardless of which route is currently active.
 *
 * A 401 only means "your session ended" the FIRST time it's observed after being authenticated —
 * gated on `status === "authenticated"` plus a one-shot ref. Without the status gate, an expected
 * pre-auth 401 (e.g. /login/organization probing `/auth/memberships` while genuinely signed out)
 * fires the same signal and bounces straight back to /expired. The ref guard covers the case right
 * after that first bounce: `session.tsx`'s status stays stale at "authenticated" (nothing else
 * re-checks it) until a fresh sign-in, so the very next 401 — e.g. clicking /expired's own "Sign
 * in" link — would otherwise re-pass the status check and loop back to /expired again, turning it
 * into a dead end (both caught live-testing TASK-033). A fresh "authenticated" status (a real
 * sign-in) clears the ref so a later, genuine mid-session expiry still redirects.
 * A 503 has no such caveat — the service is down regardless of who's asking.
 * A 403 NOTE_CLOSURE_REQUIRED (ADR-0113) moves a signed-in clinician to My notes unless they are already on a screen the visit-note gate
 * still allows (see note-closure-screens.ts); it never navigates for the gate's 503 NOTE_CLOSURE_UNAVAILABLE (that is no outage).
 */
function GlobalResponseWatcher(): null {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { status, session } = useSessionState();
  const signal = useSyncExternalStore(subscribeGlobalResponseSignal, getGlobalResponseSignal);
  const alreadyExpiredRef = useRef(false);
  useEffect(() => {
    if (status === "authenticated") alreadyExpiredRef.current = false;
    // Signed out: no ceremony draft (it can carry PHI) may survive for the next sign-in on this tab.
    if (status === "anonymous") clearAllDrafts();
  }, [status]);
  useEffect(() => {
    // Heading to sign in again means the next expiry is a new one: `status` stays "authenticated" until a fresh
    // sign-in settles, so without this a second dead session (e.g. an unlock lockout) would be swallowed silently.
    if (pathname.startsWith("/login")) alreadyExpiredRef.current = false;
  }, [pathname]);
  useEffect(() => {
    if (!signal) return;
    if (signal.kind === "session-expired") {
      if (status === "authenticated" && !alreadyExpiredRef.current) {
        alreadyExpiredRef.current = true;
        navigate("/expired");
      }
    } else if (signal.kind === "org-not-selected") {
      // A live session with no bound org (#589): pick one. Drafts stay - nothing here ended the session.
      // Only for a signed-in user: an anonymous visitor on a public page is not "between sign-in and org pick".
      // Not after an expiry: a late org-less 401 from the same dead session must not pull the user off /expired.
      if (
        status === "authenticated" &&
        !alreadyExpiredRef.current &&
        pathname !== "/expired" &&
        !pathname.startsWith("/login")
      ) {
        navigate("/login/organization", { replace: true });
      }
    } else if (signal.kind === "organization-onboarding") {
      // The organization is not live yet and this call is outside onboarding. When the session already says `onboarding`, the screen
      // guard routes (and a refused background call is expected noise). When the stage is unknown the refusal is the server's own
      // word: the wizard is where the work is. Never from a screen that works while onboarding (the wizard, Agency setup, Account,
      // passkeys: one of their own calls, or a late background one, must not bounce them), and not for a signed-out visitor.
      if (
        status === "authenticated" &&
        session?.organizationStage === undefined &&
        !isOnboardingScreen(pathname)
      ) {
        navigate(ONBOARDING_HOME, { replace: true });
      }
    } else if (signal.kind === "note-closure-required") {
      // ADR-0113: the visit-note gate refused a route. The banner (fed by the closure-status poll, refreshed by this same signal) says
      // why; here the person is moved to My notes ONLY when they are not on a screen the gate still allows: leaving one would throw
      // away the form they are filling in, and from My notes itself there is nowhere to go, so a refused background call cannot loop.
      const target = noteClosureRedirectFor(pathname, status === "authenticated");
      if (target) navigate(target, { replace: true });
    } else if (signal.kind === "tenant-unavailable") {
      // Already there (the page's own requests may be refused too): re-navigating would only churn history/state.
      if (pathname !== "/tenant-unavailable") {
        navigate(`/tenant-unavailable?reason=${signal.reason}`, { replace: true });
      }
    } else {
      navigate("/maintenance");
    }
    setGlobalResponseSignal(null); // consume — don't re-fire the same signal on every re-render
  }, [signal, navigate, status, session, pathname]);
  return null;
}

/** Pathless layout route so `GlobalResponseWatcher` wraps every route, chromed or chromeless. */
function RootWatcher(): JSX.Element {
  return (
    <>
      <GlobalResponseWatcher />
      <Outlet />
    </>
  );
}

export function AppShell({
  registry,
  client,
  session = null,
  flags,
  systemStatus = [],
  correlationId = newCorrelationId(),
  chromeOverlay,
  chromeGuard: ChromeGuard,
  screenGuard: ScreenGuard,
}: AppShellProps): JSX.Element {
  const router = useMemo(() => {
    const screens = registry.screens();
    // Chromeless screens (Auth Flow, System Page — ADR-0030) are standalone top-level routes;
    // chromed screens render inside the AppLayout shell and appear in its nav.
    const chromeless = screens.filter((s) => s.chrome === false);
    const chromed = screens.filter((s) => s.chrome !== false);
    // A chromeless screen may own "/" (ADR-0049: the app.<base> landing); the chromed layout's index child (Role Home)
    // would otherwise outrank it, so it is left out in that case.
    const chromelessOwnsRoot = chromeless.some((s) => s.path === "/");
    const guarded = (path: string, element: ReactNode): ReactNode =>
      ScreenGuard ? <ScreenGuard path={path}>{element}</ScreenGuard> : element;
    const routes: RouteObject[] = [
      {
        element: <RootWatcher />,
        errorElement: <RouteLoadError />,
        children: [
          ...chromeless.map((s) => ({
            path: s.path,
            element: withSuspense(createElement(s.screen)),
            errorElement: <RouteLoadError />,
          })),
          {
            path: "/",
            errorElement: <RouteLoadError />,
            element: (
              <RequireChrome>
                {ChromeGuard ? (
                  <ChromeGuard>
                    <AppLayout screens={chromed} overlay={chromeOverlay} />
                  </ChromeGuard>
                ) : (
                  <AppLayout screens={chromed} overlay={chromeOverlay} />
                )}
              </RequireChrome>
            ),
            children: [
              ...(chromelessOwnsRoot
                ? []
                : [
                    {
                      index: true,
                      element: guarded("/", withSuspense(<RoleHome screens={chromed} />)),
                      errorElement: <RouteLoadError />,
                    },
                  ]),
              ...chromed.map((s) => ({
                path: s.path.replace(/^\//, ""),
                errorElement: <RouteLoadError />,
                // Param-path screens (`/x/:id`) are reached by links, and their descriptor key was only ever a
                // nav key — it may differ from what the screen's own API call requires — so hard-blocking them
                // could deny a user the server would serve. The guard covers static paths (the create forms).
                // ONE tree shape for static and param paths (guard > permission > Suspense > screen): a screen registered under
                // both /x and /x/:id (the onboarding wizard) must keep its state when the person moves between them, and two
                // shapes would make React remount it.
                element: guarded(
                  s.path,
                  <RequireScreenPermission screen={s} enforce={!s.path.includes(":")}>
                    {withSuspense(createElement(s.screen))}
                  </RequireScreenPermission>,
                ),
              })),
            ],
          },
        ],
      },
    ];
    return createBrowserRouter(routes);
  }, [registry, chromeOverlay, ChromeGuard, ScreenGuard]);

  return (
    <ErrorBoundary correlationId={correlationId}>
      <OfflineBanner />
      <CorrelationIdProvider value={correlationId}>
        <ApiClientProvider client={client}>
          {/* Self-loads the actor's role/membership context (FB-T15) unless one is injected. */}
          <ActorSessionProvider initial={session}>
            <LiveFeatureFlagProvider flags={flags}>
              <SystemStatusProvider components={systemStatus}>
                <ToastProvider>
                  <AlertInboxProvider>
                    <NoteClosureProvider>
                      <RouterProvider router={router} />
                    </NoteClosureProvider>
                  </AlertInboxProvider>
                </ToastProvider>
              </SystemStatusProvider>
            </LiveFeatureFlagProvider>
          </ActorSessionProvider>
        </ApiClientProvider>
      </CorrelationIdProvider>
    </ErrorBoundary>
  );
}
