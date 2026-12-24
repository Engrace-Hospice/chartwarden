// e2e/specs/billing.spec.ts — critical workflow 6/6: billing (TEST-001).
//
// #106 (F-046), #862 — the Medicare Claim Workbench (`/billing/claims`) stays scoped to reachability +
// empty-state in the browser. That is a SEEDING/E2E limit, not a production one: `POST /billing/claims/assemble`
// is reachable. The claim-assembly reader seams are bound to real data, and the real assembly service runs
// against Postgres under RLS in `apps/backend/__tests__/m23-claim-assembly-seams.live.test.ts` (each seam, and the
// end-to-end boundary) and `m23-visit-lines-assembly.live.test.ts` (claim-line assembly). What the route needs and
// `db:seed:all` deliberately does not supply is TENANT-ENTERED reference data: until the tenant enters a per-diem
// rate table (`/api/v1/billing/rate-tables`) assemble answers the typed `RATE_TABLE_MISSING` (422), so a browser
// run has no assembled claim to render. `scripts/db/seed-scenario-billing.ts` seeds only the MAC credential and wage
// index. `scripts/__tests__/readiness-claims.test.ts` pins this paragraph to those suites.
//
// The MEDICAID Claim Workbench (`/medicaid/billing/claims`) is intentionally an unconfigured synthetic
// tenant. The seed verifies that assembly is refused with `CLAIMS_BILLING_ADDON_REQUIRED` /
// `clearinghouse_not_chosen`, creates no claim, and continues the remaining demo seeds. This keeps
// the browser workflow honest without fabricating a vendor agreement or activating production
// clearinghouse access. M24's authorized claim-assembly and validation behavior remains covered by its
// focused service and live database suites; the E2E exercises the blocked-state contract here.
import { expect, test } from "@playwright/test";
import { ADMIN_ACCOUNT, BILLING_UAT_ACCOUNT, PLATFORM_OPS_ACCOUNT } from "../fixtures/credentials";
import { expectNoAxeViolations, signInAs, signInAsWithFirstPasskey } from "../fixtures/helpers";

test.describe("Billing — Medicare (M23, reachability only — rate tables are tenant-entered, #862)", () => {
  test("main path: the Claim Workbench renders without crashing on an empty claim set", async ({
    page,
  }) => {
    await signInAs(page, ADMIN_ACCOUNT());
    await page.goto("/billing/claims");
    await expect(page.getByRole("heading", { name: "Claim Workbench" })).toBeVisible();
    // No unhandled promise/render error surfaced as a blank page or an uncaught-exception overlay.
    await expect(page.locator("#root")).not.toBeEmpty();
  });

  test("portable UAT: the billing-only actor reaches assembly and sees the missing-route blocker", async ({
    page,
  }) => {
    test.skip(
      process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1",
      "requires the isolated task-owned Billing UAT fixture",
    );
    await signInAsWithFirstPasskey(page, BILLING_UAT_ACCOUNT());
    await page.goto("/billing/claims");
    await expect(page.getByRole("heading", { name: "Claim Workbench" })).toBeVisible();
    await page.getByRole("link", { name: "Assemble claim", exact: true }).click();
    await expect(page).toHaveURL(/\/billing\/claims\/new$/);
    await expect(page.getByRole("heading", { name: "Assemble Claim" })).toBeVisible();
    await expect(
      page.getByText(/Your organization has not chosen a clearinghouse for claims yet/),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Assemble claim", exact: true })).toBeDisabled();
    await expect(page.locator("#root")).not.toBeEmpty();
  });

  test("main path: the AR dashboard renders its KPI shell", async ({ page }) => {
    await signInAs(page, ADMIN_ACCOUNT());
    await page.goto("/billing");
    // KPI tile row over the claim list; the "Financial reporting" rail beside it holds the (deliberately
    // unavailable) authoritative A/R panel and the claim pipeline.
    await expect(page.getByRole("heading", { name: "Billing / Claims", level: 1 })).toBeVisible();
    const kpis = page.getByLabel("Billing summary");
    for (const kpi of ["Submitted", "Paid claims", "Denied", "Authoritative open A/R"]) {
      await expect(kpis.getByText(kpi, { exact: true })).toBeVisible();
    }
    const rail = page.getByRole("complementary", { name: "Financial reporting" });
    await expect(rail.getByRole("heading", { name: "Authoritative A/R" })).toBeVisible();
    await expect(rail.getByRole("heading", { name: "Claim Pipeline" })).toBeVisible();
    // The pipeline read really answered: once the panels stop loading, a failed claim-count call would render
    // "Claim counts are unavailable."
    await expect(rail.getByRole("status", { name: "Loading" })).toHaveCount(0);
    await expect(rail.getByText("Claim counts are unavailable.")).toHaveCount(0);
  });

  test("accessibility: the Claim Workbench has no WCAG 2A/AA violations", async ({ page }) => {
    await signInAs(page, ADMIN_ACCOUNT());
    await page.goto("/billing/claims");
    await expect(page.getByRole("heading", { name: "Claim Workbench" })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test.describe("Billing — Medicaid (M24, unconfigured synthetic demo tenant)", () => {
  test("main path: claim assembly is refused without an active clearinghouse choice", async ({
    page,
  }) => {
    await signInAs(page, PLATFORM_OPS_ACCOUNT());

    const csrfCookie = (await page.context().cookies()).find((cookie) =>
      ["chartwarden_csrf", "__Host-chartwarden_csrf"].includes(cookie.name),
    );
    expect(csrfCookie, "the authenticated browser has a CSRF cookie").toBeDefined();
    const today = new Date().toISOString().slice(0, 10);
    // Valid synthetic UUIDs let the request reach the claims-billing pre-handler. The expected 402
    // occurs before route parsing or persistence, so these identifiers never name patient records.
    const assembly = await page.request.post("/api/v1/medicaid-claims", {
      data: {
        patientId: "33333333-3333-4333-8333-000000000001",
        admissionId: "33333333-3333-4333-8333-000000000002",
        providerEntityId: "44444444-0000-4000-8000-000000000001",
        serviceFrom: today,
        serviceTo: today,
        kind: "hospice_only",
      },
      headers: {
        "Idempotency-Key": "e2e-clearinghouse-block-synthetic-only",
        "x-csrf-token": decodeURIComponent(csrfCookie?.value ?? ""),
      },
    });
    expect(assembly.status()).toBe(402);
    await expect(assembly.json()).resolves.toMatchObject({
      error: {
        code: "CLAIMS_BILLING_ADDON_REQUIRED",
        details: expect.arrayContaining([
          expect.objectContaining({ code: "clearinghouse_not_chosen" }),
        ]),
      },
    });

    await page.goto("/medicaid/billing/claims");
    await expect(page.getByRole("heading", { name: "Medicaid Claims" })).toBeVisible();
    // The gate runs before claim creation; the workbench must honestly remain empty after its 402.
    await expect(page.getByText("No claims", { exact: true })).toBeVisible();
  });

  test("failure path: an invalid claim filter combination surfaces inline, not a crash", async ({
    page,
  }) => {
    // The claim-state filter is a closed enum on the wire; a caller-supplied value the server
    // rejects (a stale bookmark, a hand-edited URL) must degrade to a visible error, not a blank
    // page — the same class of defect TEST-001 exists to catch, exercised on the failure branch
    // rather than the happy one this file's other cases already cover.
    await signInAs(page, ADMIN_ACCOUNT());
    await page.goto("/medicaid/billing/claims?state=NOT_A_REAL_STATE");
    await expect(page.getByRole("heading", { name: "Medicaid Claims" })).toBeVisible();
    await expect(page.locator("#root")).not.toBeEmpty();
    // Whatever the page does with an unrecognized filter value — ignore it and show the unfiltered
    // list, or show its own inline error — it must not be the uncaught-exception overlay Vite's dev
    // overlay or React's error boundary would otherwise render.
    await expect(page.getByText(/uncaught|unhandled/i)).toHaveCount(0);
  });

  test("accessibility: the Medicaid Claim Workbench has no WCAG 2A/AA violations", async ({
    page,
  }) => {
    await signInAs(page, ADMIN_ACCOUNT());
    await page.goto("/medicaid/billing/claims");
    await expect(page.getByRole("heading", { name: "Medicaid Claims" })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
