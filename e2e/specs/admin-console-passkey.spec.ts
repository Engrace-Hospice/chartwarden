// e2e/specs/admin-console-passkey.spec.ts — the Platform Ops console signs in with a passkey.
//
// The platform roles (org_admin, platform_ops, …) need a PASSKEY proved on the session before the server binds an
// organization (CW-AC-45: `session.last_step_up_factor = 'webauthn'`, written by Better Auth's
// `/passkey/verify-authentication`). A password-only console session is refused at `select-organization`, and until this
// button existed the console had no way to run that ceremony. A Chromium virtual authenticator stands in for the device.
//
// Run by the `admin-console` project only, and only when `E2E_ADMIN_URL` names a running console. The refusal test needs a
// backend that ENFORCES the matrix (CHARTWARDEN_MFA_ENFORCEMENT unset or `true`) and `E2E_MFA_ENFORCED=true`; the shared CI
// job relaxes enforcement for its password-only specs, so there that test skips and the sign-in test still proves the path.
// One passkey per account per stack: the factor-mutation guard (#1322) refuses a second enrolment, so re-run on a fresh seed.
import type { Browser, CDPSession, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { DEMO_ORG_NAME, PLATFORM_OPS_ACCOUNT } from "../fixtures/credentials";

test.skip(
  !process.env.E2E_ADMIN_URL,
  "E2E_ADMIN_URL is unset: start apps/admin (`cd apps/admin && bun run dev`, :5175) and export E2E_ADMIN_URL=http://localhost:5175",
);

// No retry: the first attempt enrols the account's one allowed passkey (#1322), so a retry could only fail at enrolment and
// hide the real failure behind a misleading one.
test.describe.configure({ retries: 0 });

const ADMIN_URL = process.env.E2E_ADMIN_URL ?? "";
const WEB_URL = process.env.E2E_BASE_URL ?? "http://localhost:5173";
const MFA_ENFORCED = process.env.E2E_MFA_ENFORCED === "true";
// Two real hostnames (`app.localhost` for E2E_BASE_URL, `platform.localhost` for E2E_ADMIN_URL; Chromium resolves *.localhost to
// loopback and treats it as secure) prove the cross-HOST behaviour a same-host, two-port run cannot. With PASSKEY_RP_ID=localhost (a
// suffix of both) the sign-in test passes; with PASSKEY_RP_ID=app.localhost (the staff host's own name) the browser refuses the
// ceremony on the console host, and `E2E_RP_ID_IS_STAFF_HOST=true` selects the negative test that proves that refusal.
const RP_ID_IS_STAFF_HOST = process.env.E2E_RP_ID_IS_STAFF_HOST === "true";

async function readCredentials(cdp: CDPSession, authenticatorId: string) {
  return (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
}
type VirtualCredential = Awaited<ReturnType<typeof readCredentials>>[number];

async function addVirtualAuthenticator(page: Page): Promise<{ cdp: CDPSession; id: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      // The ceremony asks for `userVerification: "required"`; these two make the virtual device answer the prompt.
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, id: authenticatorId };
}

/**
 * The staff web app is where a passkey is registered (the console has no registration screen). With the matrix enforced a
 * password-only session binds no organization, so this uses the chromeless `/login/passkey` screen that exists for exactly
 * that first enrolment, and returns the credential the virtual device holds.
 */
async function registerPasskeyOnStaffApp(browser: Browser): Promise<VirtualCredential> {
  const account = PLATFORM_OPS_ACCOUNT();
  const context = await browser.newContext({ baseURL: WEB_URL });
  try {
    const page = await context.newPage();
    const device = await addVirtualAuthenticator(page);
    await page.goto("/login");
    await page.getByLabel("Username or Email").fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/login/organization");
    await page.goto("/login/passkey");
    await expect(page.getByRole("heading", { name: "Sign-in security" })).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole("button", { name: "Register passkey" }).click();
    await expect
      .poll(async () => (await readCredentials(device.cdp, device.id)).length, {
        timeout: 20_000,
        message: "the virtual authenticator never received a credential",
      })
      .toBeGreaterThan(0);
    // …and the server stored it: the list is a second, independent read. Assert the row itself (its Remove action),
    // not the empty state's absence, which also holds while the list is still loading.
    await expect(page.getByRole("button", { name: /Remove/ }).first()).toBeVisible({
      timeout: 15_000,
    });
    const [credential] = await readCredentials(device.cdp, device.id);
    if (!credential) throw new Error("no credential after registration");
    return credential;
  } finally {
    await context.close();
  }
}

test.describe
  .serial("Admin console — passkey sign-in", () => {
    test("a platform-ops account signs in with a passkey, selects the organization and reaches the console", async ({
      browser,
    }) => {
      test.skip(
        RP_ID_IS_STAFF_HOST,
        "E2E_RP_ID_IS_STAFF_HOST=true: the relying-party id is the staff host's own name, so the console host cannot use the passkey (see the negative test)",
      );
      test.setTimeout(90_000);
      const credential = await registerPasskeyOnStaffApp(browser);

      // A fresh browser on the console host, carrying only the passkey (one device taken to another site).
      const context = await browser.newContext({ baseURL: ADMIN_URL });
      try {
        const page = await context.newPage();
        const device = await addVirtualAuthenticator(page);
        await device.cdp.send("WebAuthn.addCredential", {
          authenticatorId: device.id,
          credential,
        });

        await page.goto("/login");
        await page.getByRole("button", { name: "Sign in with a passkey" }).click();
        await page.waitForURL("**/login/organization", { timeout: 20_000 });
        await page.getByRole("button", { name: `Select ${DEMO_ORG_NAME}` }).click();
        // organization-select re-bootstraps the app with a hard `window.location.assign("/")`.
        await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
        await expect(page.getByRole("navigation", { name: "Platform operations" })).toBeVisible();
      } finally {
        await context.close();
      }
    });

    test("a password-only console session is refused at the picker with the reason", async ({
      browser,
    }) => {
      test.skip(
        !MFA_ENFORCED || RP_ID_IS_STAFF_HOST,
        "needs E2E_MFA_ENFORCED=true (this backend relaxes the second-factor matrix otherwise) and an account that already holds a passkey",
      );
      const account = PLATFORM_OPS_ACCOUNT();
      const context = await browser.newContext({ baseURL: ADMIN_URL });
      try {
        const page = await context.newPage();
        await page.goto("/login");
        await page.getByRole("textbox", { name: "Email", exact: true }).fill(account.email);
        await page.getByRole("textbox", { name: "Password", exact: true }).fill(account.password);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await page.waitForURL("**/login/organization");
        await page.getByRole("button", { name: `Select ${DEMO_ORG_NAME}` }).click();

        await expect(page.getByRole("alert")).toContainText(
          "Sign out and sign in again with a passkey",
        );
        await expect(page.getByRole("link", { name: "Sign in with a passkey" })).toBeVisible();
        expect(new URL(page.url()).pathname).toBe("/login/organization");
      } finally {
        await context.close();
      }
    });

    test("when the relying-party id is the staff host's own name, the console host refuses the passkey with a clear message", async ({
      browser,
    }) => {
      test.skip(
        !RP_ID_IS_STAFF_HOST,
        "needs two hostnames, a backend with PASSKEY_RP_ID set to the staff host, and E2E_RP_ID_IS_STAFF_HOST=true",
      );
      test.setTimeout(90_000);
      const credential = await registerPasskeyOnStaffApp(browser); // the staff host is the RP id, so this works

      const context = await browser.newContext({ baseURL: ADMIN_URL });
      try {
        const page = await context.newPage();
        const device = await addVirtualAuthenticator(page);
        await device.cdp.send("WebAuthn.addCredential", {
          authenticatorId: device.id,
          credential,
        });

        await page.goto("/login");
        await page.getByRole("button", { name: "Sign in with a passkey" }).click();

        // The browser, not the server, refuses: an RP id must be the page's host or a parent of it.
        await expect(page.getByRole("alert")).toContainText("different address than this console");
        expect(new URL(page.url()).pathname).toBe("/login");
      } finally {
        await context.close();
      }
    });
  });
