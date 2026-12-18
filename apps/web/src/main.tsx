import { ErrorBoundary, clearIdempotencyKeys, createApiClient, initTheme } from "@chartwarden/ui";
// ChartWarden type trio — SELF-HOSTED (DESIGN.md §3). No third-party CDN: external font requests would
// leak client IPs on a PHI app. Variable faces for the display/UI axes; static weights for the mono
// identifier face (no variable build exists). Family names: "Manrope Variable" / "Inter Variable" /
// "IBM Plex Mono" — index.css `--font-*` vars resolve to these first, falling back to system faces.
import "@fontsource-variable/manrope"; // display — titles, names, KPI labels
import "@fontsource-variable/inter"; // body text + UI + data
import "@fontsource/ibm-plex-mono/400.css"; // identifiers (MRN, MBI, claim/control numbers)
import "@fontsource/ibm-plex-mono/500.css";
import "./index.css"; // Tailwind v4 + the ChartWarden `wx-*` design-system layer (global styles)
// apps/web/src/main.tsx — the web app COMPOSITION ROOT (outside every module codePath, like
// apps/backend/src/index.ts). It is the one place allowed to import feature module web-slices and
// register their screens; the M1 shell stays pure. Every shipped module's screen set is registered below
// (the generated `audit/ui-parity/UI_PARITY.md` is the per-module truth — no count is restated here).
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import {
  CredentialStateGuard,
  appLandingScreens,
  identityScreens,
  isAppLandingHost,
} from "./modules/02-identity";
import { ScreenLockUnavailable } from "./modules/02-identity/screen-lock-unavailable";
import { authorizationScreens } from "./modules/03-authorization";
import { auditScreens } from "./modules/04-audit";
import { patientScreens } from "./modules/05-patient";
import { admissionScreens } from "./modules/06-admission";
import { carePlanScreens } from "./modules/07-care-plan";
import { encounterScreens } from "./modules/08-encounters";
// Deep import: the 09-assessments barrel also re-exports VisitWoundsPanel, which would pull the wound
// forms into the entry chunk (the barrel exists for 08-encounters' composer, a lazy route).
import { assessmentScreens } from "./modules/09-assessments/screens";
import { hopeScreens } from "./modules/10-hope";
import { orderScreens } from "./modules/11-orders";
import { dosespotScreens } from "./modules/12-dosespot";
import { emarScreens } from "./modules/13-emar";
import { idgScreens } from "./modules/14-idg";
import { disciplinePlanScreens } from "./modules/15-discipline-care-plans";
import { bereavementScreens } from "./modules/16-bereavement";
import { schedulingScreens } from "./modules/17-scheduling";
import { evvScreens } from "./modules/18-evv";
import { oncallScreens } from "./modules/19-oncall";
import { fieldSafetyScreens } from "./modules/20-field-safety";
import { supplyScreens } from "./modules/21-supplies";
import { documentScreens } from "./modules/22-documents";
import { billingScreens } from "./modules/23-billing-medicare";
import { medicaidBillingScreens } from "./modules/24-billing-medicaid";
import { remittanceScreens } from "./modules/25-remittance";
import { capScreens } from "./modules/26-cap";
import { costReportScreens } from "./modules/27-cost-report";
import { qualityScreens } from "./modules/30-quality";
import { portalStaffScreens } from "./modules/31-portal";
import { aiPlatformScreens } from "./modules/32-ai-platform";
import { reportingScreens } from "./modules/33-reporting";
import { OnboardingScreenGate, saasScreens } from "./modules/34-saas";
import { subscriptionScreens } from "./modules/35-subscription";
import { messagingScreens } from "./modules/36-messaging";
import { ipuScreens } from "./modules/37-ipu";
import { terminologyScreens } from "./modules/38-terminology";
import { consentScreens } from "./modules/39-consent";
import { mdmScreens } from "./modules/40-mdm";
import { commercialBillingScreens } from "./modules/41-billing-commercial";
import {
  AppShell,
  createScreenRegistry,
  handleObservedResponse,
  onSessionExpired,
  systemScreens,
} from "./shell";

// A tab can outlive a deploy while the server has already replaced its immutable chunks. Reload once
// on Vite's preload error so the browser picks up the new index and its matching chunk filenames.
// The short session guard prevents a bad deploy or persistent network failure from causing a reload loop.
const PRELOAD_RELOAD_KEY = "chartwarden:vite-preload-reload-at";
const PRELOAD_RELOAD_COOLDOWN_MS = 30_000;
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  const now = Date.now();
  try {
    const lastAttempt = Number(window.sessionStorage.getItem(PRELOAD_RELOAD_KEY));
    if (lastAttempt > 0 && now - lastAttempt < PRELOAD_RELOAD_COOLDOWN_MS) return;
    window.sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now));
  } catch {
    // If session storage is unavailable, leave recovery to the route error screen; reloading here
    // without a persistent loop guard could trap the clinician in repeated reloads.
    return;
  }
  window.location.reload();
});

// Apply the resolved Lantern theme (stored choice, else OS preference) before the first paint — no flash.
initTheme();

// The idle screen-lock pulls in the better-auth client; it only matters after 5 min idle, so keep it out of the entry (#849).
const ScreenLock = lazy(() =>
  import("./modules/02-identity/screen-lock").then((m) => ({ default: m.ScreenLock })),
);
const PasskeyOnboardingPrompt = lazy(() =>
  import("./modules/02-identity/passkey-onboarding-prompt").then((m) => ({
    default: m.PasskeyOnboardingPrompt,
  })),
);

const registry = createScreenRegistry();
// TASK-033: every response the client observes is fed through the global signal so the shell can
// react (401 → /expired, 503 → /maintenance) regardless of which screen made the call.
const client = createApiClient({
  onResponseStatus: handleObservedResponse,
});
// The shell decides the session is dead (not every 401 is: a mistyped unlock or step-up code, a session with no organization yet),
// so the held Idempotency-Keys are dropped here and not inside the client: the next sign-in on this tab starts clean.
onSessionExpired(() => clearIdempotencyKeys(client));

// Module web-slices register here as they land (Track A/B).
registry.register(systemScreens); // M1 system/utility pages (403/404/500/offline/… — Track A)
registry.register(identityScreens); // M2 Identity (Track A)
// ADR-0049: `app.<base>` is the "find my organization" landing; it claims `/`, so register it only on that host.
if (isAppLandingHost(window.location.hostname)) registry.register(appLandingScreens);
registry.register(authorizationScreens); // M3 Authorization (Track A)
registry.register(auditScreens); // M4 Audit (Track A)
registry.register(patientScreens); // M5 Patient (Track A)
registry.register(admissionScreens); // M6 Admission/Election/Certification (Track B, M6-T12)
registry.register(carePlanScreens); // M7 Care Plan/IPOC (Track B, M7-T09)
registry.register(encounterScreens); // M8 Encounters & Visit Notes (Track B, M8-T12)
registry.register(assessmentScreens); // M9 Clinical Assessments Suite (Track B, M9-T07)
registry.register(hopeScreens); // M10 HOPE Engine (Track B, M10-T08)
registry.register(orderScreens); // M11 Orders (Track B, M11-T08)
registry.register(dosespotScreens); // M12 DoseSpot Prescribing (Track B, M12-T09)
registry.register(emarScreens); // M13 eMAR Administration (Track B, M13-T10)
registry.register(idgScreens); // M14 Interdisciplinary Group / IDG (Track B, M14-T07)
registry.register(disciplinePlanScreens); // M15 Discipline Care Plans (Track B, M15-T07)
registry.register(bereavementScreens); // M16 Bereavement (Track B, M16-T07)
registry.register(schedulingScreens); // M17 Scheduling & Route Optimization (Track B, M17-T08)
registry.register(evvScreens); // M18 Electronic Visit Verification (Track B, M18-T07)
registry.register(oncallScreens); // M19 On-Call Triage (Track B, M19-T08)
registry.register(fieldSafetyScreens); // M20 Field Safety (Track B, M20-T07)
registry.register(supplyScreens); // M21 Supplies, DME & Comfort Kits (Track B, M21-T06)
registry.register(documentScreens); // M22 Document Management (Track B, M22-T10)
registry.register(billingScreens); // M23 Billing — Medicare (R2, ADR-0030, §10 PR-J)
registry.register(medicaidBillingScreens); // M24 Billing — Medicaid (R2, ADR-0030, §5.1)
registry.register(commercialBillingScreens); // M41 Billing — Commercial (#726)
registry.register(remittanceScreens); // M25 Remittance & Denials (R2, ADR-0030, §5)
registry.register(capScreens); // M26 Cap Management (R2, ADR-0030, §5)
registry.register(costReportScreens); // M27 Cost Report (R2, ADR-0030, §5)
registry.register(qualityScreens); // M30 HQRP & Quality (R2, ADR-0030, §5.1)
registry.register(portalStaffScreens); // M31 staff portal-admin + clinician telehealth panes (GAP-054, ADR-0030)
registry.register(aiPlatformScreens); // M32 AI Platform — tenant §5.2-§5.4 (GAP-049, ADR-0030)
registry.register(reportingScreens); // M33 Reporting & Analytics (R2, ADR-0030)
registry.register(saasScreens); // M34 SaaS Tenant Platform (R2, ADR-0030)
registry.register(subscriptionScreens); // M35 Subscription Billing — tenant §5.1 (R2, ADR-0030)
registry.register(messagingScreens); // M36 Messaging (Track A)
registry.register(ipuScreens); // M37 Inpatient Unit (IPU) Management — tenant §5 (P3, ADR-0030)
registry.register(terminologyScreens); // M38 Terminology (Track A)
registry.register(consentScreens); // M39 Consent & Authorization Management (R2, ADR-0030, §5.1)
registry.register(mdmScreens); // M40 MDM (Track A)

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error('Root element "#root" not found');

createRoot(rootEl).render(
  <StrictMode>
    {/* M2 idle screen-lock overlays the authenticated frame (soft re-auth after 5 min idle). */}
    <AppShell
      registry={registry}
      client={client}
      chromeOverlay={
        <>
          <ErrorBoundary fallback={null}>
            <Suspense fallback={null}>
              <PasskeyOnboardingPrompt />
            </Suspense>
          </ErrorBoundary>
          <ErrorBoundary fallback={<ScreenLockUnavailable />}>
            <Suspense fallback={null}>
              <ScreenLock />
            </Suspense>
          </ErrorBoundary>
        </>
      }
      chromeGuard={CredentialStateGuard}
      screenGuard={OnboardingScreenGate}
    />
  </StrictMode>,
);
