// apps/web/src/shell — what the shell knows about an organization that is still being onboarded, declared once for everyone who needs
// it (the app shell's watcher, the background pollers, and the onboarding gate in modules/34-saas/wizard).
//
// While `organizationStage` is "onboarding" the server confines the session to exact `METHOD /template` pairs
// (apps/backend/src/bootstrap/onboarding-org-gate.ts) and answers every other route 403 ORGANIZATION_ONBOARDING. Ordinary onboarding
// screens call only PRE_ACTIVATION_ALLOWED_ROUTES. The separate synthetic preparation screens below rely on server-computed identity
// flags and their own narrower server route lists; add a screen only when its rendered path calls stay inside the matching list:
//   /admin/onboarding*      the tenant wizard (GET /tenant/onboarding and the step, org-profile, officer and go-live writes ...)
//   /admin/account          GET /api/v1/tenant/account
//   /admin/setup            provider entities and locations (M2 org-admin routes)
//   /billing/mac-credentials the server-authorized synthetic billing identity sees only its Medicare provider-routing panel;
//                           credential and Claim.MD enrollment panels are not mounted in this mode
//   /billing/rate-tables and /billing/sequestration-policy the same exact synthetic administrator can enter isolated reference
//                           data through the existing M23 permission, provider-scope, audit and idempotency checks
//   /security/passkeys      the vendor auth catch-all `/api/auth/*`: the step-up ceremony sends a person with no enrolled factor here
//                           (StepUpCard `enrolPasskeyPath`), and without it a new compliance officer could never finish a step-up.
// The server is the authority; this only decides what the shell offers.
import type { Session } from "./session-types";

/** The tenant onboarding wizard: where the landing page, and a refused call from a session of unknown stage, send the person. */
export const ONBOARDING_HOME = "/admin/onboarding";

/** The chromed screens that work while the organization is onboarding (see the pairing note above). */
export const ONBOARDING_SCREENS: readonly string[] = [
  ONBOARDING_HOME,
  "/admin/account",
  "/admin/setup",
  "/security/passkeys",
];

/** Exact local synthetic preparation screens exposed only when the server recognizes the configured test identity. */
export const SYNTHETIC_BILLING_PREPARATION_SCREENS: readonly string[] = [
  "/admin/staff",
  "/billing/claims",
  "/billing/claims/new",
  "/billing/claims/:claimId",
  "/billing/claims/:claimId/validation",
  "/billing/claims/:claimId/submissions",
  "/billing/claims/:claimId/acknowledgments",
  "/billing/mac-credentials",
  "/billing/wage-indexes",
  "/billing/rate-tables",
  "/billing/sequestration-policy",
  // The configured local billing tester may open a synthetic patient chart to maintain the
  // residence address used by M23 pricing. The server still limits this identity to its exact
  // synthetic tenant/routes and enforces patient.edit + chart scope on address writes.
  "/patients/:patientId",
  "/admissions",
  "/admissions/:admissionId",
];

/** Patient and admission chart views for the separately configured synthetic clinician only. */
export const SYNTHETIC_CLINICAL_PREPARATION_SCREENS: readonly string[] = [
  "/patients",
  "/patients/:patientId",
  "/patients/:patientId/*",
  "/admissions",
  "/admissions/:admissionId",
  // The configured synthetic clinician records the RHC period through M6's existing, permission-checked workflow.
  // Keep this exact child route; do not expose unrelated admission mutations before go-live.
  "/admissions/:admissionId/level-of-care/new",
];

export const isOnboardingScreen = (path: string): boolean =>
  ONBOARDING_SCREENS.some((screen) => path === screen || path.startsWith(`${screen}/`));

function matchesDeclaredScreen(path: string, pattern: string): boolean {
  if (path === "/admissions/new") return false;
  const pathSegments = path.split("/");
  const patternSegments = pattern.split("/");
  const hasNestedWildcard = patternSegments.at(-1) === "*";
  const fixedSegmentCount = hasNestedWildcard ? patternSegments.length - 1 : patternSegments.length;
  if (
    hasNestedWildcard
      ? pathSegments.length < fixedSegmentCount
      : pathSegments.length !== fixedSegmentCount
  ) {
    return false;
  }
  return patternSegments.slice(0, fixedSegmentCount).every((segment, index) => {
    const value = pathSegments[index];
    return segment.startsWith(":") ? value !== undefined && value.length > 0 : segment === value;
  });
}

export const isSyntheticBillingPreparationScreen = (path: string): boolean =>
  SYNTHETIC_BILLING_PREPARATION_SCREENS.some((pattern) => matchesDeclaredScreen(path, pattern));

export const isSyntheticClinicalPreparationScreen = (path: string): boolean =>
  SYNTHETIC_CLINICAL_PREPARATION_SCREENS.some((pattern) => matchesDeclaredScreen(path, pattern));

/** True when the session says its organization is still onboarding. An absent stage is unknown, never "onboarding". */
export const isOnboardingSession = (session: Pick<Session, "organizationStage"> | null): boolean =>
  session?.organizationStage === "onboarding";
