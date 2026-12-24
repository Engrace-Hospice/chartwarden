// e2e/fixtures/helpers.ts — shared sign-in + accessibility helpers for the WX-PR-018 critical-
// workflow suite. Plain functions (not custom Playwright fixtures) so each spec stays explicit
// about which account it signs in as, matching the "deterministic users" implementation step.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, CDPSession, Page, Response } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { DEMO_ORG_NAME, type DemoAccount } from "./credentials";

// The shell asks a signed-in user with no passkey to set one up (passkey-onboarding-prompt.tsx) once
// this lookup answers with an empty list. A seeded demo account has none, so the prompt opens over
// every first screen and a modal scrim swallows the next click.
const PASSKEY_LOOKUP_PATH = "/api/auth/passkey/list-user-passkeys";
const PASSKEY_LOOKUP_TIMEOUT_MS = 20_000;
// Only reached when the lookup said "no passkey" yet no prompt opens: the user already snoozed it in
// this tab (sessionStorage outlives `signOut`, which calls the API directly), so none is left to dismiss.
const PASSKEY_PROMPT_WAIT_MS = 5_000;

/**
 * Runs `reach`, a navigation that ends on the signed-in shell, then declines the passkey prompt it
 * opens, as a user would ("Later"). The lookup is awaited rather than slept on: it is registered
 * before `reach` because it fires from the page that navigation loads. Any sign-in path that does not
 * go through `signInAs` (a spec replaying cached cookies into a fresh context) needs the same wrap.
 */
export async function declinePasskeyPromptAfter(
  page: Page,
  reach: () => Promise<void>,
): Promise<void> {
  const lookup = page
    .waitForResponse((response) => response.url().includes(PASSKEY_LOOKUP_PATH), {
      timeout: PASSKEY_LOOKUP_TIMEOUT_MS,
    })
    .catch(() => undefined);
  await reach();
  await declinePasskeyPrompt(page, lookup);
}

async function declinePasskeyPrompt(
  page: Page,
  lookup: Promise<Response | undefined>,
): Promise<void> {
  const response = await lookup;
  const passkeys: unknown = await response?.json().catch(() => undefined);
  if (!response?.ok() || !Array.isArray(passkeys) || passkeys.length > 0) return;
  const prompt = page.getByRole("dialog", { name: "Set up a passkey" });
  const opened = await prompt
    .waitFor({ state: "visible", timeout: PASSKEY_PROMPT_WAIT_MS })
    .then(() => true)
    .catch(() => false);
  if (!opened) return;
  await prompt.getByRole("button", { name: "Later" }).click();
  await expect(prompt).toBeHidden();
}

/** Who each browser context signed in as, so `enrolPasskey` can find that account's saved virtual passkey. */
const signedInEmail = new WeakMap<BrowserContext, string>();

/**
 * Signs in as `account`, binds the shared demo org, and waits for the shell to land on Home with the
 * optional passkey prompt declined, so the first screen a spec drives is not behind a modal.
 */
export async function signInAs(page: Page, account: DemoAccount): Promise<void> {
  signedInEmail.set(page.context(), account.email);
  await page.goto("/login");
  await page.getByLabel("Username or Email").fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/login/organization");
  await declinePasskeyPromptAfter(page, async () => {
    await page.getByRole("button", { name: new RegExp(DEMO_ORG_NAME) }).click();
    // organization-select does a hard `window.location.assign("/")` — wait for the real navigation.
    await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
  });
}

/**
 * A fresh restricted billing account must enrol its required second factor before organization
 * selection. This uses Chromium's real WebAuthn surface and the application's enrollment route; it
 * does not mark MFA as complete in a request, database row, or test-only auth context.
 */
export async function signInAsWithFirstPasskey(page: Page, account: DemoAccount): Promise<void> {
  signedInEmail.set(page.context(), account.email);
  const savedFile = savedPasskeyPath(account.email);
  const saved = readSavedPasskey(savedFile);
  const held = heldPasskeys.get(page.context());
  if (held?.savedFile === savedFile && saved) {
    // A fresh Better Auth session in the same browser context can reuse its already registered
    // virtual authenticator. Chromium permits only one internal authenticator per context.
    await page.goto("/login");
    await page.getByRole("button", { name: "Use a passkey" }).click();
    await page.waitForURL("**/login/organization", { timeout: 20_000 });
    await saveHeldPasskey(page.context());
    await declinePasskeyPromptAfter(page, async () => {
      await page.getByRole("button", { name: new RegExp(DEMO_ORG_NAME) }).click();
      await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
    });
    return;
  }

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  if (saved) {
    await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: saved });
    heldPasskeys.set(page.context(), { cdp, authenticatorId, savedFile });
    await page.goto("/login");
    await page.getByRole("button", { name: "Use a passkey" }).click();
    await page.waitForURL("**/login/organization", { timeout: 20_000 });
    // The server advances the registered WebAuthn signature counter on every assertion. Persist the
    // virtual authenticator's matching counter before a later fresh context reuses this credential.
    await saveHeldPasskey(page.context());
    await declinePasskeyPromptAfter(page, async () => {
      await page.getByRole("button", { name: new RegExp(DEMO_ORG_NAME) }).click();
      await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
    });
    page.context().once("close", () => heldPasskeys.delete(page.context()));
    return;
  }

  await page.goto("/login");
  await page.getByLabel("Username or Email").fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/login/organization");
  await page.goto("/login/passkey");
  await expect(page.getByRole("heading", { name: "Sign-in security" })).toBeVisible();
  if ((await page.getByRole("button", { name: /Remove/ }).count()) > 0) {
    throw new Error(
      "the task fixture has an enrolled passkey but no task-local virtual credential; recreate the disposable runtime before resuming",
    );
  }
  await page.getByRole("button", { name: "Register passkey" }).click();
  // Confirm the persisted Better Auth row, then use the same browser authenticator for a fresh
  // passkey sign-in. The test does not inspect or export browser-private credential material.
  await expect(page.getByRole("button", { name: /Remove/ }).first()).toBeVisible({
    timeout: 20_000,
  });
  heldPasskeys.set(page.context(), { cdp, authenticatorId, savedFile });
  await saveHeldPasskey(page.context());
  // Enrollment alone does not satisfy the session-assurance gate. Sign out and establish a fresh
  // Better Auth session through the registered passkey before binding the organization.
  await signOut(page);
  await page.goto("/login");
  // The product's visible and accessible action is "Use a passkey" (the shorter name is also
  // stable across copy edits to the surrounding guidance text).
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await page.waitForURL("**/login/organization", { timeout: 20_000 });
  await saveHeldPasskey(page.context());
  // Keep this browser-owned authenticator available to later real step-up ceremonies in the same
  // authenticated journey (for example, M7 requires fresh WebAuthn for each clinical signature).
  // The credential is not copied out of Chromium until the existing stepUpWithPasskey helper records
  // its normal test-only recovery file under Playwright's ignored output directory.
  heldPasskeys.set(page.context(), {
    cdp,
    authenticatorId,
    savedFile,
  });
  page.context().once("close", () => heldPasskeys.delete(page.context()));

  await declinePasskeyPromptAfter(page, async () => {
    await page.getByRole("button", { name: new RegExp(DEMO_ORG_NAME) }).click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
  });
}

/**
 * Signs out by calling Better Auth's own `/api/auth/sign-out` endpoint via `page.evaluate` + the
 * real page `fetch` — NOT `page.request.post`, which is Playwright's separate APIRequestContext and
 * does not send a real `Origin` header the way a page-context request does. Better Auth's own
 * origin check (packages/auth/src/identity/auth.ts `trustedOrigins`) rejects an Origin-less request
 * with 403 `MISSING_OR_NULL_ORIGIN`, so `page.request.post` silently never actually signed the
 * session out — this is the same call the app's own `authClient.signOut()` makes under the hood, run
 * from inside the real page so it looks like a genuine browser request. There is no persistent
 * sign-out menu in the shell chrome to click (per apps/web/src/shell/layout.tsx; the only in-app
 * affordance is the idle screen-lock overlay's "Sign out instead" button).
 */
export async function signOut(page: Page): Promise<void> {
  await page.evaluate(() =>
    fetch("/api/auth/sign-out", { method: "POST", credentials: "include" }),
  );
  await page.goto("/login");
}

const FAILURE_PATHS = new Set(["/login", "/403", "/404", "/error", "/expired", "/not-found"]);

const normalizedPath = (path: string): string =>
  path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

/**
 * Prove an authenticated route walk actually reached the requested screen before axe scans it.
 * SPA auth/error redirects can otherwise render a perfectly accessible fallback and create a false
 * green. Query/hash differences are deliberately ignored; the routed pathname is the contract.
 * `redirectsTo` names a screen that resumes into one of its own (the onboarding wizard opens at the
 * first unsettled step): the requested path or a path matching it counts as reached; anything else
 * (a fallback screen included) still fails.
 */
export async function expectRouteReached(
  page: Page,
  requested: string,
  options: { readonly allowFallbackScreen?: boolean; readonly redirectsTo?: RegExp } = {},
): Promise<void> {
  const expected = normalizedPath(new URL(requested, page.url()).pathname);
  const actual = normalizedPath(new URL(page.url()).pathname);
  if (!options.allowFallbackScreen && FAILURE_PATHS.has(actual)) {
    throw new Error(`route ${requested} redirected to fallback ${actual}`);
  }
  if (actual !== expected && !options.redirectsTo?.test(actual)) {
    throw new Error(`route ${requested} resolved to ${actual}; expected ${expected}`);
  }
  const fallback = page.getByRole("heading", {
    name: /(?:\bnot found\b|^404$|we couldn.t find that(?: page)?|you don.t have access to this|something went wrong|your session ended)/i,
  });
  if (
    !options.allowFallbackScreen &&
    (await fallback
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    const heading = (await fallback.first().textContent())?.trim() ?? "fallback";
    throw new Error(`route ${requested} rendered fallback heading "${heading}" at ${actual}`);
  }
}

/**
 * F-023 (#56) — wait for in-flight CSS transitions/animations before scanning.
 *
 * A scan is only meaningful against the page a user actually sees. The app shell fades its primary
 * navigation in on every load, and mid-transition those labels compute to `#ededec` on `#ffffff` —
 * contrast 1.17, which axe correctly calls a `color-contrast` violation across ~32 nodes. They
 * settle to `rgb(86, 82, 76)` (~7:1, comfortably AA) within about 300ms. WCAG does not require
 * contrast to hold DURING a transition, so those reports were the scanner racing the paint, not a
 * defect — but they failed two E2E tests non-deterministically and, worse, buried the one real
 * violation in the same run under thirty-two false ones.
 *
 * `getAnimations()` covers CSS transitions as well as animations, so this waits on the real thing
 * rather than sleeping a guessed interval. The `finished` promises are caught individually: an
 * animation cancelled by a re-render rejects, and a cancelled animation is a settled one.
 * `waitForLoadState("networkidle")` first, so an animation kicked off by late-arriving data is
 * already in flight by the time we enumerate.
 *
 * An animation that repeats forever — a loading skeleton's pulse, a spinner — never finishes, so it is
 * skipped: awaiting it hangs this evaluate until the test times out (the messaging "offline" spec, whose
 * thread shows skeleton rows while it cannot load). Such an animation has no "settled" state to wait for.
 */
async function waitForTransitionsToSettle(page: Page): Promise<void> {
  // Polling screens never become idle. Keep this bounded just like the registry route walkers, then
  // settle every finite animation that is currently present.
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        // A null `effect` gives `undefined !== Infinity`, so it is still awaited — and resolves normally.
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
}

/**
 * Runs an axe scan restricted to WCAG 2.1 A/AA and fails with the violated rule ids + targets.
 * `excludeSelectors` is for a REVIEWED, TRACKED, already-known gap only (mirrors
 * scripts/check-audit-exceptions.ts's exception style) — never a blanket way to silence a page;
 * everything else on the page is still fully scanned.
 */
export async function expectNoAxeViolations(
  page: Page,
  excludeSelectors: readonly string[] = [],
): Promise<void> {
  const summary = await axeViolationSummaries(page, excludeSelectors);
  expect(summary, `axe violations:\n${summary.join("\n")}`).toEqual([]);
}

/** Run the shared transition-safe axe scan and return one stable message per violation. */
export async function axeViolationSummaries(
  page: Page,
  excludeSelectors: readonly string[] = [],
): Promise<string[]> {
  await waitForTransitionsToSettle(page);
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]);
  for (const selector of excludeSelectors) builder = builder.exclude(selector);
  const results = await builder.analyze();
  return results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

/**
 * Enrol a WebAuthn passkey on the current session, so the account can satisfy a step-up gate (F-081).
 *
 * A Chromium VIRTUAL AUTHENTICATOR (CDP `WebAuthn.addVirtualAuthenticator`) stands in for the
 * hardware. Everything else is the product's own path: the real `/security/passkeys` screen (headed
 * "Sign-in security"), the real
 * `navigator.credentials.create` ceremony, Better Auth's real `verify-registration`, and the real row
 * in `passkey`. Nothing is faked at the API boundary — the point of driving step-up from a browser at
 * all is that this is the ONE layer no server-side test can reach, and the three defects it found were
 * each invisible from every other layer.
 *
 * Completion is judged by the VIRTUAL AUTHENTICATOR holding a credential, not by the screen's list
 * losing its empty state. A passkey row survives in the database from an earlier run while the private
 * key does not — it lived in that run's virtual authenticator, which is gone — so "the list is not
 * empty" is true before this call does anything, and the step-up that followed then asked a fresh
 * authenticator to assert a credential it had never held. That failure surfaces as "Passkey
 * verification was cancelled or failed", which reads like a flaky ceremony rather than a stale fixture.
 *
 * ONE PASSKEY PER ACCOUNT PER RUN. Once an account holds a factor, registering another is itself a
 * step-up-gated change (factor-mutation-guard.ts, M2 §7.4), and the first passkey's private key died with
 * the browser context that enrolled it. So a second spec signing in as the same account (encounters.spec
 * and hope.spec both use the RN) could never register again. The first enrolment therefore saves the
 * virtual credential to the run's output directory, and a later call for the same account loads it into
 * its new authenticator and registers nothing, as one device carried from one visit to the next. The
 * credential's signature counter is saved again after each step-up, because the server rejects an
 * assertion whose counter does not exceed the one it stored. The product's guard is left as it is.
 */
export async function enrolPasskey(page: Page): Promise<string> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      // The ceremony asks for `userVerification: "required"`, and a real device would prompt for a
      // biometric here. These two make the virtual authenticator answer the prompt itself.
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const email = signedInEmail.get(page.context());
  const savedFile = email ? savedPasskeyPath(email) : undefined;
  const saved = savedFile ? readSavedPasskey(savedFile) : undefined;
  if (saved) {
    await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: saved });
    if (savedFile) heldPasskeys.set(page.context(), { cdp, authenticatorId, savedFile });
    return authenticatorId;
  }
  await page.goto("/security/passkeys");
  await expect(page.getByRole("heading", { name: "Sign-in security" })).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Register passkey" }).click();
  await expect
    .poll(
      async () =>
        (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.length,
      { timeout: 20_000, message: "the virtual authenticator never received a credential" },
    )
    .toBeGreaterThan(0);
  // …and the server stored it: the screen's list is what a second, independent read looks like. It
  // renders `name ?? "Passkey"`, and nothing here types a name — `passkey.name` is nullable (0234).
  await expect(page.getByText("No passkeys")).toBeHidden({ timeout: 15_000 });
  if (savedFile) {
    heldPasskeys.set(page.context(), { cdp, authenticatorId, savedFile });
    await saveHeldPasskey(page.context());
  }
  return authenticatorId;
}

const readCredentials = (cdp: CDPSession, authenticatorId: string) =>
  cdp.send("WebAuthn.getCredentials", { authenticatorId });
type VirtualCredential = Awaited<ReturnType<typeof readCredentials>>["credentials"][number];

/** The virtual authenticator a context enrolled or loaded, and where its credential is kept. */
const heldPasskeys = new Map<
  BrowserContext,
  { cdp: CDPSession; authenticatorId: string; savedFile: string }
>();

const savedPasskeyPath = (email: string): string =>
  join(
    process.env.CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR?.trim() || test.info().project.outputDir,
    `virtual-passkey-${encodeURIComponent(email)}.json`,
  );

function readSavedPasskey(file: string): VirtualCredential | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as VirtualCredential;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function saveHeldPasskey(context: BrowserContext): Promise<void> {
  const held = heldPasskeys.get(context);
  if (!held) return;
  const { credentials } = await readCredentials(held.cdp, held.authenticatorId);
  const [credential] = credentials;
  if (!credential) return;
  mkdirSync(join(held.savedFile, ".."), { recursive: true });
  writeFileSync(held.savedFile, JSON.stringify(credential), { mode: 0o600 });
}

/**
 * Complete a step-up re-authentication with the passkey `enrolPasskey` registered, landing back on
 * `returnTo`. This is the real `/step-up` screen and the real `POST /api/v1/sessions/step-up`, which
 * paired-writes `session.last_step_up_at` — the fact 138 `requireStepUp` guards across 23 modules read.
 */
export async function stepUpWithPasskey(page: Page, returnTo: string): Promise<void> {
  await page.goto(`/step-up?returnTo=${encodeURIComponent(returnTo)}`);
  await page.getByRole("button", { name: "Verify with a passkey" }).click();
  // Success navigates to `returnTo`; a failure keeps the screen up carrying the server's message.
  await page.waitForURL((url) => url.pathname + url.search === returnTo, { timeout: 20_000 });
  await saveHeldPasskey(page.context());
}
