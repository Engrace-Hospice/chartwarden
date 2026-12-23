import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { Queue } from "bullmq";
import { BILLING_UAT_ACCOUNT } from "../fixtures/credentials";
import { signInAsWithFirstPasskey, signOut, stepUpWithPasskey } from "../fixtures/helpers";

test.use({ trace: "off", screenshot: "off", video: "off" });

interface DomainIdentity {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly patientMrn: string;
  readonly admissionId: string;
  readonly referenceDate: string;
}

interface ApiResult {
  readonly status: number;
  readonly body: unknown;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function array(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

const domainFile = process.env.CHARTWARDEN_BIL_UAT_DOMAIN_FILE;
if (!domainFile) throw new Error("task-owned Billing UAT domain identity is unavailable");
const domain = JSON.parse(readFileSync(domainFile, "utf8")) as DomainIdentity;
const outputDirectory = process.env.CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR;
if (!outputDirectory) throw new Error("task-private evidence directory is unavailable");

async function apiGet(page: import("@playwright/test").Page, path: string): Promise<ApiResult> {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }, path);
}

async function waitFor<T>(
  operation: () => Promise<T>,
  accept: (value: T) => boolean,
  failure: string,
  timeoutMs = 150_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await operation();
    if (accept(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(failure);
}

async function listForClaim(
  page: import("@playwright/test").Page,
  claimId: string,
  kind: "submissions" | "acknowledgments",
): Promise<Record<string, unknown>[]> {
  const result = await apiGet(page, `/api/v1/billing/claims/${claimId}/${kind}`);
  if (result.status !== 200) throw new Error(`authorized ${kind} history read failed`);
  return array(result.body);
}

async function enqueueRegisteredAckPull(
  queueName: "ack.pull-999" | "ack.pull-277ca",
): Promise<void> {
  const port = Number(process.env.CHARTWARDEN_E2E_REDIS_PORT);
  const password = process.env.CHARTWARDEN_E2E_REDIS_PASSWORD;
  if (!Number.isInteger(port) || port < 1 || !password) {
    throw new Error("task-owned Redis connection is unavailable for registered ack polling");
  }
  const queue = new Queue(queueName, {
    connection: { host: "127.0.0.1", port, password, maxRetriesPerRequest: null },
  });
  const job = await queue.add(
    "scheduled",
    { qualification: "billing-uat1g" },
    { jobId: `billing-uat1g-${randomUUID()}`, removeOnComplete: { age: 3_600 } },
  );
  try {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const state = await job.getState();
      if (state === "completed") return;
      if (state === "failed") throw new Error("registered Claim.MD ack worker failed");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("registered Claim.MD ack worker did not settle");
  } finally {
    await queue.close();
  }
}

async function signIn(page: import("@playwright/test").Page): Promise<void> {
  await signInAsWithFirstPasskey(page, BILLING_UAT_ACCOUNT());
}

test("billing customer assembles and submits one institutional claim offline", async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  await signIn(page);

  await page.getByRole("link", { name: "Billing", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Billing/i })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Billing areas" })
    .getByRole("link", { name: "Claims", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "Claim Workbench" })).toBeVisible();
  await page.getByRole("link", { name: "Assemble claim", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Assemble Claim" })).toBeVisible();

  const existing = await apiGet(
    page,
    `/api/v1/billing/claims?patientId=${encodeURIComponent(domain.patientId)}&providerEntityId=${encodeURIComponent(domain.providerEntityId)}&limit=100`,
  );
  if (existing.status !== 200 || array(record(existing.body).items).length !== 0) {
    throw new Error("customer qualification requires a clean scenario with no prior claim");
  }

  const provider = page.getByRole("combobox", { name: "Provider entity" });
  await provider.fill("Juniper");
  await page
    .getByRole("option")
    .filter({ hasText: /Juniper Valley Hospice/i })
    .first()
    .click();
  const patient = page.getByRole("combobox", { name: "Patient" });
  await patient.fill(domain.patientMrn);
  await page
    .getByRole("option")
    .filter({ hasText: /Example, Avery/i })
    .click();

  const serviceFrom = domain.referenceDate;
  const serviceTo = new Date(Date.parse(`${serviceFrom}T00:00:00.000Z`) + 27 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  await page.getByLabel("Service from").fill(serviceFrom);
  await page.getByLabel("Service to").fill(serviceTo);
  await expect(page.getByText(/Original Medicare is the primary payer/i)).toBeVisible();
  await page.getByRole("button", { name: "Assemble claim", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Claim Editor" })).toBeVisible({
    timeout: 60_000,
  });

  const claimPath = new URL(page.url()).pathname;
  const claimId = claimPath.split("/").at(-1) ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(claimId))
    throw new Error("claim editor route has no claim identity");
  const detailResult = await apiGet(page, `/api/v1/billing/claims/${claimId}`);
  const detail = record(detailResult.body);
  if (
    detailResult.status !== 200 ||
    detail.claimId !== claimId ||
    detail.patientId !== domain.patientId ||
    detail.admissionId !== domain.admissionId ||
    detail.providerEntityId !== domain.providerEntityId ||
    detail.serviceFrom !== serviceFrom ||
    detail.serviceTo !== serviceTo
  ) {
    throw new Error("assembled claim does not match the selected fictional billing scenario");
  }
  if (typeof detail.version !== "number" || !Number.isSafeInteger(detail.version)) {
    throw new Error("assembled claim has no persisted version");
  }
  const linesResult = await apiGet(page, `/api/v1/billing/claims/${claimId}/lines`);
  const lines = array(linesResult.body);
  if (linesResult.status !== 200 || lines.length === 0) {
    throw new Error("ordinary M23 assembly did not produce readable institutional claim lines");
  }
  const routeResult = await apiGet(page, `/api/v1/billing/claims/${claimId}/preparation`);
  const preparation = record(routeResult.body);
  const routeView = record(preparation.route);
  const configured = record(routeView.configuredClearinghouse);
  const billingPreview = record(preparation.billingPreview);
  const renderedLines = array(billingPreview.lines);
  if (
    routeResult.status !== 200 ||
    routeView.status !== "verified" ||
    configured.vendor !== "claimmd" ||
    configured.mode !== "test" ||
    configured.offlineExecution !== "synthetic_uat" ||
    preparation.rendererStatus !== "rendered" ||
    billingPreview.serviceFrom !== serviceFrom ||
    billingPreview.serviceTo !== serviceTo ||
    renderedLines.length !== lines.length
  ) {
    throw new Error("server preparation did not render the isolated Claim.MD Test claim");
  }
  await expect(page.getByText("Offline simulation:", { exact: false })).toBeVisible();
  await expect(
    page.getByText("Configured clearinghouse: Claim.MD", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("Test mode", { exact: true })).toBeVisible();
  const renderedReview = page.getByRole("region", { name: "Rendered claim review" });
  await expect(renderedReview).toBeVisible();
  await expect(renderedReview).toContainText(serviceFrom);
  await expect(renderedReview).toContainText(serviceTo);
  const firstRenderedLine = renderedLines[0]!;
  if (
    typeof firstRenderedLine.revenueCode !== "string" ||
    typeof firstRenderedLine.units !== "number" ||
    typeof firstRenderedLine.chargeCents !== "number"
  ) {
    throw new Error(
      "rendered billing line does not expose the reviewed revenue, units, and charge",
    );
  }
  await expect(renderedReview).toContainText(`revenue ${firstRenderedLine.revenueCode}`);
  await expect(renderedReview).toContainText(`${firstRenderedLine.units} units`);
  await expect(renderedReview).toContainText(
    `$${(firstRenderedLine.chargeCents / 100).toFixed(2)}`,
  );

  await page.getByRole("link", { name: "Validation worklist →", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Validation Worklist" })).toBeVisible();
  await page.getByRole("button", { name: "Re-run validation" }).click();
  const validated = await waitFor(
    () => apiGet(page, `/api/v1/billing/claims/${claimId}`),
    (result) => {
      const current = record(result.body);
      const run = record(current.latestValidation);
      return (
        result.status === 200 &&
        current.state === "ready" &&
        (run.outcome === "all_pass" || run.outcome === "ready_for_submission") &&
        typeof run.validationRunId === "string"
      );
    },
    "ordinary M23 validation did not persist READY",
  );
  const validatedClaim = record(validated.body);
  const validation = record(validatedClaim.latestValidation);
  const validationRunResult = await apiGet(
    page,
    `/api/v1/claims/${claimId}/validation-runs/${String(validation.validationRunId)}`,
  );
  const validationResults = array(record(validationRunResult.body).results);
  if (
    validationRunResult.status !== 200 ||
    validationResults.some((item) => item.outcome === "fail")
  ) {
    throw new Error("persisted M23 validation contains an unresolved blocking finding");
  }
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Claim Editor" })).toBeVisible();
  await expect(page.getByText("Ready for Test submission", { exact: true })).toBeVisible();

  await stepUpWithPasskey(page, claimPath);
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Review offline Claim\.MD Test simulation/i });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Offline simulation only/i)).toBeVisible();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Run offline Test simulation", exact: true }).click();

  const submissionRows = await waitFor(
    () => listForClaim(page, claimId, "submissions"),
    (rows) =>
      rows.length === 1 &&
      rows[0]?.kind === "claim_837i" &&
      rows[0]?.dispatchState === "finished" &&
      rows[0]?.outcome === "submitted",
    "the canonical submission worker did not persist one completed institutional attempt",
  );
  await enqueueRegisteredAckPull("ack.pull-999");
  await enqueueRegisteredAckPull("ack.pull-277ca");
  const acknowledgmentRows = await waitFor(
    () => listForClaim(page, claimId, "acknowledgments"),
    (rows) => rows.length === 2,
    "registered acknowledgment workers did not persist the synthetic 999 and 277CA",
  );
  const acknowledgmentKinds = acknowledgmentRows.map((row) => String(row.kind).toLowerCase());
  if (
    !acknowledgmentKinds.some((kind) => kind === "ack_999") ||
    !acknowledgmentKinds.some((kind) => kind === "ack_277ca") ||
    acknowledgmentRows.some((row) => row.offlineSimulation !== true)
  ) {
    throw new Error("claim acknowledgment history is incomplete or lacks synthetic provenance");
  }
  await expect(page.getByText("Offline simulation", { exact: false })).toBeVisible();
  await expect(page.getByText(/not a Medicare adjudication or payment decision/i)).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Claim Editor" })).toBeVisible();
  await expect(page.getByText("Technically accepted", { exact: true })).toBeVisible();
  await signOut(page);
  const freshContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
  try {
    const freshPage = await freshContext.newPage();
    await signIn(freshPage);
    await freshPage.goto(claimPath);
    await expect(freshPage.getByRole("heading", { name: "Claim Editor" })).toBeVisible();
    await expect(freshPage.getByText("Technically accepted", { exact: true })).toBeVisible();
    const afterFreshSession = await listForClaim(freshPage, claimId, "submissions");
    const acksAfterFreshSession = await listForClaim(freshPage, claimId, "acknowledgments");
    if (
      afterFreshSession.length !== 1 ||
      String(afterFreshSession[0]?.submissionId) !== String(submissionRows[0]?.submissionId) ||
      acksAfterFreshSession.length !== 2
    ) {
      throw new Error("fresh authenticated session did not read the same durable history");
    }
  } finally {
    await freshContext.close();
  }

  writeFileSync(
    join(outputDirectory, "uat1g-evidence.json"),
    `${JSON.stringify(
      {
        claimId,
        claimVersion: validatedClaim.version,
        validationRunId: validation.validationRunId,
        validationOutcome: validation.outcome,
        serviceFrom,
        serviceTo,
        lineCount: lines.length,
        totalChargeCents: validatedClaim.totalChargeCents,
        totalExpectedPaymentCents: validatedClaim.totalExpectedPaymentCents,
        submissionId: submissionRows[0]?.submissionId,
        submissionOutcome: submissionRows[0]?.outcome,
        submissionDispatchState: submissionRows[0]?.dispatchState,
        acknowledgmentKinds: acknowledgmentRows.map((row) => row.kind).sort(),
        acknowledgmentCount: acknowledgmentRows.length,
        allAcknowledgmentsSynthetic: acknowledgmentRows.every(
          (row) => row.offlineSimulation === true,
        ),
        freshAuthenticatedHistoryReadback: true,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
});

test("fresh session reads submission after application restart", async ({ page }) => {
  await signIn(page);
  const evidencePath = join(outputDirectory, "uat1g-evidence.json");
  const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as {
    claimId?: unknown;
    submissionId?: unknown;
    acknowledgmentCount?: unknown;
  };
  if (
    typeof evidence.claimId !== "string" ||
    typeof evidence.submissionId !== "string" ||
    evidence.acknowledgmentCount !== 2
  ) {
    throw new Error("prior customer-journey evidence is not available for post-restart read-back");
  }
  const claimPath = `/billing/claims/${evidence.claimId}`;
  await page.goto(claimPath);
  await expect(page.getByRole("heading", { name: "Claim Editor" })).toBeVisible();
  await expect(page.getByText("Technically accepted", { exact: true })).toBeVisible();
  const submissions = await listForClaim(page, evidence.claimId, "submissions");
  const acknowledgments = await listForClaim(page, evidence.claimId, "acknowledgments");
  if (
    submissions.length !== 1 ||
    submissions[0]?.submissionId !== evidence.submissionId ||
    acknowledgments.length !== 2
  ) {
    throw new Error("application restart changed or lost durable submission history");
  }
});
