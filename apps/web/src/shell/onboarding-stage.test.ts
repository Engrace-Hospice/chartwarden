// What the shell knows about an organization that is still being onboarded: one declaration of the home path and of the screens that
// work while confined, read by the shell's watcher, the background pollers and the wizard's gate.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ONBOARDING_HOME,
  ONBOARDING_SCREENS,
  SYNTHETIC_BILLING_PREPARATION_SCREENS,
  SYNTHETIC_CLINICAL_PREPARATION_SCREENS,
  isOnboardingScreen,
  isOnboardingSession,
  isSyntheticBillingPreparationScreen,
  isSyntheticClinicalPreparationScreen,
} from "./onboarding-stage";

describe("isOnboardingScreen", () => {
  it.each([
    "/admin/onboarding",
    "/admin/onboarding/:stepKey",
    "/admin/account",
    "/admin/setup",
    "/security/passkeys",
    "/security/authenticator",
  ])("lets %s through", (path) => {
    expect(isOnboardingScreen(path)).toBe(true);
  });

  it("is a prefix of whole segments, not of letters", () => {
    expect(isOnboardingScreen("/admin/onboarding-extra")).toBe(false);
    expect(isOnboardingScreen("/admin/accounting")).toBe(false);
    expect(isOnboardingScreen("/admin/support-grants")).toBe(false);
    expect(isOnboardingScreen("/")).toBe(false);
  });

  it("includes both sign-in-factor settings screens for an organization still being onboarded", () => {
    expect(ONBOARDING_SCREENS).toContain("/security/passkeys");
    expect(ONBOARDING_SCREENS).toContain("/security/authenticator");
  });
});

describe("isOnboardingSession", () => {
  it("is true only for a session that says onboarding: absent or live is not", () => {
    expect(isOnboardingSession({ organizationStage: "onboarding" })).toBe(true);
    expect(isOnboardingSession({ organizationStage: "live" })).toBe(false);
    expect(isOnboardingSession({})).toBe(false);
    expect(isOnboardingSession(null)).toBe(false);
  });
});

describe("synthetic billing preparation screens", () => {
  it("names only synthetic billing preparation and read screens", () => {
    expect(SYNTHETIC_BILLING_PREPARATION_SCREENS).toEqual([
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
      "/patients/:patientId",
      "/admissions",
      "/admissions/:admissionId",
    ]);
  });

  it("matches exact registered screens and leaves transmission, remittance, and other billing pages unavailable", () => {
    expect(isSyntheticBillingPreparationScreen("/admin/staff")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/admin/staff/member/1")).toBe(false);
    expect(isSyntheticBillingPreparationScreen("/admin/account")).toBe(false);
    expect(isSyntheticBillingPreparationScreen("/billing/claims")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/billing/claims/new")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/billing/claims/:claimId")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/billing/claims/:claimId/validation")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/billing/mac-credentials")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/billing/rate-tables")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/billing/sequestration-policy")).toBe(true);
    expect(
      isSyntheticBillingPreparationScreen("/patients/c2f3a27b-dcd3-41b3-b2b5-85c4771d0189"),
    ).toBe(true);
    expect(
      isSyntheticBillingPreparationScreen(
        "/patients/c2f3a27b-dcd3-41b3-b2b5-85c4771d0189/election-certification",
      ),
    ).toBe(false);
    expect(isSyntheticBillingPreparationScreen("/admissions")).toBe(true);
    expect(
      isSyntheticBillingPreparationScreen("/admissions/c86bd285-a551-4642-b25c-b8d3db1302eb"),
    ).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/admissions/new")).toBe(false);
    expect(isSyntheticBillingPreparationScreen("/billing/claims/:claimId/submissions")).toBe(true);
    expect(isSyntheticBillingPreparationScreen("/billing/claims/:claimId/acknowledgments")).toBe(
      true,
    );
    expect(isSyntheticBillingPreparationScreen("/billing/claims/:claimId/submit")).toBe(false);
    expect(isSyntheticBillingPreparationScreen("/remittance/claimmd-era-review")).toBe(false);
    expect(isSyntheticBillingPreparationScreen("/billing/mac-credentials/real-account-edit")).toBe(
      false,
    );
    expect(isSyntheticBillingPreparationScreen("/billing/sequestration-policy/:id")).toBe(false);
  });
});

describe("synthetic clinical preparation screens", () => {
  it("limits the separately configured clinician to patient and admission charts", () => {
    expect(SYNTHETIC_CLINICAL_PREPARATION_SCREENS).toEqual([
      "/patients",
      "/patients/:patientId",
      "/patients/:patientId/*",
      "/admissions",
      "/admissions/:admissionId",
      "/admissions/:admissionId/level-of-care/new",
    ]);
    expect(isSyntheticClinicalPreparationScreen("/patients")).toBe(true);
    expect(
      isSyntheticClinicalPreparationScreen("/patients/c2f3a27b-dcd3-41b3-b2b5-85c4771d0189"),
    ).toBe(true);
    expect(
      isSyntheticClinicalPreparationScreen(
        "/patients/c2f3a27b-dcd3-41b3-b2b5-85c4771d0189/election-certification",
      ),
    ).toBe(true);
    expect(
      isSyntheticClinicalPreparationScreen("/admissions/c86bd285-a551-4642-b25c-b8d3db1302eb"),
    ).toBe(true);
    expect(
      isSyntheticClinicalPreparationScreen(
        "/admissions/c86bd285-a551-4642-b25c-b8d3db1302eb/level-of-care/new",
      ),
    ).toBe(true);
    expect(
      isSyntheticClinicalPreparationScreen(
        "/admissions/c86bd285-a551-4642-b25c-b8d3db1302eb/discharge",
      ),
    ).toBe(false);
    expect(isSyntheticClinicalPreparationScreen("/billing/claims")).toBe(false);
    expect(isSyntheticClinicalPreparationScreen("/admin/staff")).toBe(false);
  });
});

describe("one declaration of the wizard's home", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : e.name.endsWith(".ts") || e.name.endsWith(".tsx")
          ? [join(dir, e.name)]
          : [],
    );

  it("is declared in onboarding-stage.ts only (the shell and the gate import it)", () => {
    const here = join(__dirname, "..");
    const declaring = files(here).filter(
      (f) => !/\.test\.tsx?$/.test(f) && /const ONBOARDING_HOME\b/.test(readFileSync(f, "utf8")),
    );
    expect(declaring.map((f) => f.slice(here.length + 1))).toEqual(["shell/onboarding-stage.ts"]);
    expect(ONBOARDING_HOME).toBe("/admin/onboarding");
  });
});
