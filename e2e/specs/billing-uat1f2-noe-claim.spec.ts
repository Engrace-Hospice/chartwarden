import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applySequestration } from "@chartwarden/billing";
import { expect, test } from "@playwright/test";
import { Queue } from "bullmq";
import { BILLING_UAT_ACCOUNT } from "../fixtures/credentials";
import { signInAsWithFirstPasskey, stepUpWithPasskey } from "../fixtures/helpers";

test.use({ trace: "off", screenshot: "off", video: "off" });

interface DomainIdentity {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly patientId: string;
  readonly admissionId: string;
  readonly referenceDate: string;
}

interface ApiResult {
  readonly status: number;
  readonly body: unknown;
}

const domainFile = process.env.CHARTWARDEN_BIL_UAT_DOMAIN_FILE;
if (!domainFile) throw new Error("task-owned Billing UAT domain identity is unavailable");
const domain = JSON.parse(readFileSync(domainFile, "utf8")) as DomainIdentity;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function rows(value: unknown, key: string): Record<string, unknown>[] {
  const list = record(value)[key];
  return Array.isArray(list) ? list.map(record) : [];
}

async function apiGet(page: import("@playwright/test").Page, path: string): Promise<ApiResult> {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: "same-origin" });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }, path);
}

async function apiPost(
  page: import("@playwright/test").Page,
  path: string,
  body: Record<string, unknown>,
  idempotencyKey: string,
): Promise<ApiResult> {
  return page.evaluate(
    async ({ url, payload, key }) => {
      const csrfCookie = document.cookie
        .split(";")
        .map((part) => part.trim())
        .find(
          (part) =>
            part.startsWith("chartwarden_csrf=") || part.startsWith("__Host-chartwarden_csrf="),
        );
      const csrf = csrfCookie
        ? decodeURIComponent(csrfCookie.slice(csrfCookie.indexOf("=") + 1))
        : "";
      const response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "idempotency-key": key,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify(payload),
      });
      let responseBody: unknown = null;
      try {
        responseBody = await response.json();
      } catch {
        responseBody = null;
      }
      return { status: response.status, body: responseBody };
    },
    { url: path, payload: body, key: idempotencyKey },
  );
}

async function waitFor<T>(
  operation: () => Promise<T>,
  accept: (value: T) => boolean,
  failure: string | (() => string),
  timeoutMs = 120_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await operation();
    if (accept(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(typeof failure === "function" ? failure() : failure);
}

async function enqueueRegisteredAckPull(
  queueName: "ack.pull-999" | "ack.pull-277ca",
): Promise<void> {
  const port = Number(process.env.CHARTWARDEN_E2E_REDIS_PORT);
  const password = process.env.CHARTWARDEN_E2E_REDIS_PASSWORD;
  if (!Number.isInteger(port) || port < 1 || !password) {
    throw new Error("task-owned Redis connection is unavailable for the registered ack queue");
  }
  const queue = new Queue(queueName, {
    connection: { host: "127.0.0.1", port, password, maxRetriesPerRequest: null },
  });
  const job = await queue.add(
    "scheduled",
    { qualification: "billing-uat1f2" },
    { jobId: `billing-uat1f2-${randomUUID()}`, removeOnComplete: { age: 3_600 } },
  );
  try {
    await waitFor(
      () => job.getState(),
      (state) => state === "completed" || state === "failed",
      "registered Claim.MD acknowledgment worker did not settle",
    ).then((state) => {
      if (state !== "completed")
        throw new Error("registered Claim.MD acknowledgment worker failed");
    });
  } finally {
    await queue.close();
  }
}

async function notice(page: import("@playwright/test").Page): Promise<Record<string, unknown>> {
  const result = await apiGet(
    page,
    `/api/v1/noe-records?admissionId=${encodeURIComponent(domain.admissionId)}&providerEntityId=${encodeURIComponent(domain.providerEntityId)}&limit=20`,
  );
  if (result.status !== 200) throw new Error("authorized NOE read failed");
  const match = rows(result.body, "items").find((item) => item.admissionId === domain.admissionId);
  if (!match || match.providerEntityId !== domain.providerEntityId) {
    throw new Error("the fictional admission has no provider-bound operational NOE");
  }
  // The list projection intentionally omits protected transport evidence. Read the authorized
  // detail projection so the qualification checks the same durable, safe booleans exposed by M23.
  const detail = await apiGet(
    page,
    `/api/v1/noe-records/${encodeURIComponent(String(match.noeId))}`,
  );
  if (detail.status !== 200) {
    const error = record(record(detail.body).error);
    const code = String(error.code ?? record(detail.body).code ?? "unknown");
    const message = String(error.message ?? "").replace(/[0-9a-f-]{36}/gi, "[id]");
    throw new Error(
      `authorized operational NOE detail read failed (${detail.status}; ${code}; ${message.slice(0, 100)})`,
    );
  }
  const detailView = record(detail.body);
  if (detailView.noeId !== match.noeId || detailView.providerEntityId !== domain.providerEntityId) {
    throw new Error("operational NOE detail does not match the fictional admission");
  }
  return detailView;
}

async function claimForPatient(
  page: import("@playwright/test").Page,
): Promise<Record<string, unknown> | null> {
  const result = await apiGet(
    page,
    `/api/v1/billing/claims?patientId=${encodeURIComponent(domain.patientId)}&providerEntityId=${encodeURIComponent(domain.providerEntityId)}&limit=100`,
  );
  if (result.status !== 200) throw new Error("authorized claim list read failed");
  const found = rows(result.body, "items").filter(
    (item) =>
      item.patientId === domain.patientId &&
      item.admissionId === domain.admissionId &&
      item.providerEntityId === domain.providerEntityId,
  );
  if (found.length > 1) throw new Error("duplicate claims exist for the fictional admission");
  return found[0] ?? null;
}

async function signIn(page: import("@playwright/test").Page): Promise<void> {
  await signInAsWithFirstPasskey(page, BILLING_UAT_ACCOUNT());
}

test("operational NOE acknowledgment is processed by the registered workers", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  const initialNotice = await notice(page);
  const initialState = initialNotice.state;
  const dispatchRequestedThisPhase = initialState === "draft" || initialState === "ready";
  const operationDate = process.env.CHARTWARDEN_BIL_UAT_OPERATION_DATE;
  const timelyNoeDate = process.env.CHARTWARDEN_BIL_UAT_TIMELY_NOE_DATE;
  if (!operationDate || !timelyNoeDate) {
    throw new Error("the isolated NOE filing and response dates are unavailable");
  }

  if (initialState !== "ack_accepted") {
    if (initialState === "draft" || initialState === "ready") {
      if (operationDate > timelyNoeDate) {
        throw new Error(
          "NOE is still unaccepted after its isolated filing deadline; recreate the task runtime rather than backdating it",
        );
      }
      await stepUpWithPasskey(page, "/billing/claims");
      const detail = await apiGet(
        page,
        `/api/v1/noe-records/${encodeURIComponent(String(initialNotice.noeId))}`,
      );
      if (detail.status !== 200) {
        throw new Error(`operational NOE detail read failed (${detail.status})`);
      }
      const submitted = await apiPost(
        page,
        `/api/v1/noe-records/${String(initialNotice.noeId)}/submit`,
        {},
        `billing-uat1f2-noe-${domain.admissionId}-${randomUUID()}`,
      );
      if (submitted.status !== 202) {
        const envelope = record(record(submitted.body).error);
        const errorCode = String(envelope.code ?? record(submitted.body).code ?? "unknown");
        const safeMessage = String(envelope.message ?? "").replace(/[0-9a-f-]{36}/gi, "[id]");
        throw new Error(
          `authorized NOE submission was refused (${submitted.status}; ${errorCode}; ${safeMessage.slice(0, 120)})`,
        );
      }
    } else if (initialState !== "submitted" && initialState !== "ack_pending") {
      throw new Error("operational NOE is not in a resumable filing state");
    }

    const uploadedNotice = await waitFor(
      () => notice(page),
      (current) =>
        current.state === "submitted" ||
        current.state === "ack_pending" ||
        record(current.latestAttempt).outcome === "failed_worker",
      "NOE outbox and registered upload worker did not settle the submission attempt",
    );
    if (record(uploadedNotice.latestAttempt).outcome === "failed_worker") {
      throw new Error("NOE attempt was safely refused before upload; correct the source and retry");
    }
    await enqueueRegisteredAckPull("ack.pull-999");
    await enqueueRegisteredAckPull("ack.pull-277ca");
  }

  const acceptedNotice = await waitFor(
    () => notice(page),
    (current) => current.state === "ack_accepted",
    "normal NOE acknowledgment ingestion did not reach accepted state",
  );
  if (acceptedNotice.syntheticAcknowledgment !== true) {
    throw new Error("NOE acceptance was not marked as isolated synthetic contract evidence");
  }
  const protectedEvidence = record(acceptedNotice.protectedTransportEvidence);
  if (
    protectedEvidence.artifactPersisted !== true ||
    protectedEvidence.receiptEvidencePersisted !== true ||
    // The upload response durably contributes its file ID and PCN as separate protected observations.
    protectedEvidence.receiptObservationCount !== 2 ||
    protectedEvidence.acknowledgmentCount !== 2
  ) {
    throw new Error(
      `protected NOE evidence projection mismatch: artifact=${String(protectedEvidence.artifactPersisted)} receipt=${String(protectedEvidence.receiptEvidencePersisted)} receiptObservations=${String(protectedEvidence.receiptObservationCount)} acknowledgments=${String(protectedEvidence.acknowledgmentCount)}`,
    );
  }
  const outputDirectory = process.env.CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR;
  if (!outputDirectory) throw new Error("task-private evidence output directory is unavailable");
  writeFileSync(
    join(outputDirectory, "uat1f2-noe-evidence.json"),
    `${JSON.stringify(
      {
        initialState,
        dispatchRequestedThisPhase,
        finalState: acceptedNotice.state,
        syntheticAcknowledgment: acceptedNotice.syntheticAcknowledgment,
        persistedAcknowledgmentCount: protectedEvidence.acknowledgmentCount,
        protectedArtifactPersisted: protectedEvidence.artifactPersisted,
        protectedReceiptPersisted: protectedEvidence.receiptEvidencePersisted,
        protectedReceiptObservationCount: protectedEvidence.receiptObservationCount,
        submissionAttemptIndex: record(acceptedNotice.latestAttempt).attemptIndex,
        simulatedMacAcceptanceDate: timelyNoeDate,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
});

test("post-window institutional claim validation consumes timely synthetic NOE evidence", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await signIn(page);
  const acceptedNotice = await waitFor(
    () => notice(page),
    (current) => current.state === "ack_accepted",
    "the protected operational NOE acceptance is not available to claim assembly",
  );
  const protectedEvidence = record(acceptedNotice.protectedTransportEvidence);
  if (
    acceptedNotice.syntheticAcknowledgment !== true ||
    protectedEvidence.artifactPersisted !== true ||
    protectedEvidence.receiptEvidencePersisted !== true ||
    protectedEvidence.acknowledgmentCount !== 2
  ) {
    throw new Error("claim preparation did not read the protected synthetic NOE evidence");
  }
  const serviceFrom = domain.referenceDate;
  const start = new Date(`${serviceFrom}T00:00:00.000Z`);
  const serviceTo = new Date(start.getTime() + 27 * 86_400_000).toISOString().slice(0, 10);
  let claim = await claimForPatient(page);
  if (claim && (claim.serviceFrom !== serviceFrom || claim.serviceTo !== serviceTo)) {
    throw new Error("an unexpected claim already exists for the fictional admission");
  }
  if (!claim) {
    const assembled = await apiPost(
      page,
      "/api/v1/billing/claims/assemble",
      {
        providerEntityId: domain.providerEntityId,
        patientId: domain.patientId,
        serviceFrom,
        serviceTo,
        tob: "811",
      },
      `billing-uat1f2-claim-${domain.admissionId}-${randomUUID()}`,
    );
    if (assembled.status !== 201) {
      const error = record(record(assembled.body).error);
      const code = String(error.code ?? record(assembled.body).code ?? "unknown");
      const message = String(error.message ?? "").replace(/[0-9a-f-]{36}/gi, "[id]");
      throw new Error(
        `ordinary institutional claim assembly was refused (${assembled.status}; ${code}; ${message.slice(0, 160)})`,
      );
    }
    claim = await waitFor(
      () => claimForPatient(page),
      (current) => current !== null,
      "assembled institutional claim was not readable",
    );
  }
  if (!claim) throw new Error("claim lookup did not produce a claim");

  const claimId = String(claim.claimId);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claimId)) {
    throw new Error("authorized claim list returned an invalid claim identity");
  }
  const initialDetail = await apiGet(page, `/api/v1/billing/claims/${claimId}`);
  const initialDetailBody = record(initialDetail.body);
  if (
    initialDetail.status !== 200 ||
    initialDetailBody.claimId !== claimId ||
    initialDetailBody.patientId !== domain.patientId ||
    initialDetailBody.admissionId !== domain.admissionId ||
    initialDetailBody.providerEntityId !== domain.providerEntityId
  ) {
    throw new Error(
      `authorized claim detail did not match the listed claim (status=${initialDetail.status}; identityMatch=${initialDetailBody.claimId === claimId && initialDetailBody.patientId === domain.patientId && initialDetailBody.admissionId === domain.admissionId && initialDetailBody.providerEntityId === domain.providerEntityId})`,
    );
  }
  // A prior attempt may have committed the validation intent and lost its HTTP response. If the
  // durable run is still executing, observe it. If it completed with blockers, use the ordinary
  // revalidation endpoint to evaluate the corrected domain facts; VALIDATING is intentionally the
  // failed-run state and does not mean that a worker is still running.
  const previousValidation = record(initialDetailBody.latestValidation);
  const previousRunCompleted = typeof previousValidation.completedAt === "string";
  const validationStillRunning = claim.state === "validating" && !previousRunCompleted;
  let expectedValidationRunId =
    validationStillRunning && typeof previousValidation.validationRunId === "string"
      ? previousValidation.validationRunId
      : null;
  if (claim.state !== "ready" && !validationStillRunning) {
    const started = await apiPost(
      page,
      `/api/v1/billing/claims/${claimId}/validate`,
      {},
      `billing-uat1f2-validate-${claimId}-${randomUUID()}`,
    );
    if (started.status !== 202) {
      const error = record(record(started.body).error);
      const code = String(error.code ?? record(started.body).code ?? "unknown");
      const message = String(error.message ?? "").replace(/[0-9a-f-]{36}/gi, "[id]");
      throw new Error(
        `ordinary M23 validation was not accepted (${started.status}; ${code}; ${message.slice(0, 160)})`,
      );
    }
    if (started.status === 202) {
      const accepted = record(started.body);
      if (accepted.claimId !== claimId || typeof accepted.validationRunId !== "string") {
        throw new Error("validation request did not return its persisted claim/run binding");
      }
      expectedValidationRunId = accepted.validationRunId;
    }
  }
  let lastValidationObservation = "no authorized claim detail received";
  const detailResult = await waitFor(
    () => apiGet(page, `/api/v1/billing/claims/${claimId}`),
    (result) => {
      if (result.status !== 200) return false;
      const detail = record(result.body);
      const validation = record(detail.latestValidation);
      const expectedRunMatched =
        expectedValidationRunId === null || validation.validationRunId === expectedValidationRunId;
      lastValidationObservation = JSON.stringify({
        claimState: typeof detail.state === "string" ? detail.state : "unknown",
        expectedRunMatched,
        validationPresent: typeof validation.validationRunId === "string",
        validationCompleted: typeof validation.completedAt === "string",
        outcome: typeof validation.outcome === "string" ? validation.outcome : null,
        blockingFailures:
          typeof validation.blockingFailures === "number" ? validation.blockingFailures : null,
      });
      return (
        expectedRunMatched &&
        (detail.state === "ready" || typeof validation.completedAt === "string")
      );
    },
    () => `ordinary M23 validation did not finish (${lastValidationObservation})`,
  );
  const detail = record(detailResult.body);
  if (
    detail.patientId !== domain.patientId ||
    detail.admissionId !== domain.admissionId ||
    detail.providerEntityId !== domain.providerEntityId ||
    detail.serviceFrom !== serviceFrom ||
    detail.serviceTo !== serviceTo
  ) {
    throw new Error("assembled claim identity or service-period binding is inconsistent");
  }
  if (
    typeof detail.version !== "number" ||
    !Number.isSafeInteger(detail.version) ||
    detail.version < 1
  ) {
    throw new Error("assembled claim has no valid persisted version");
  }
  if (detail.latestSubmissionId !== null && detail.latestSubmissionId !== undefined) {
    throw new Error("NOE qualification unexpectedly created an institutional claim submission");
  }
  const latestValidation = record(detail.latestValidation);
  if (!latestValidation.validationRunId)
    throw new Error("READY claim has no persisted validation run");
  const runResult = await apiGet(
    page,
    `/api/v1/claims/${claimId}/validation-runs/${String(latestValidation.validationRunId)}`,
  );
  if (runResult.status !== 200) throw new Error("persisted validation detail could not be read");
  const validationResults = rows(runResult.body, "results");
  if (detail.state !== "ready") {
    const safeFindings = validationResults
      .filter((item) => item.outcome === "fail" || item.outcome === "warn")
      .map((item) => {
        const remediation = record(item.remediation);
        const observed = record(remediation.observed);
        return {
          ruleKey: item.ruleKey,
          outcome: item.outcome,
          severity: item.severity,
          summary: remediation.summary,
          fixAction: remediation.fixAction,
          observed: {
            defectCount: observed.defectCount,
            firstDefect:
              typeof observed.firstDefect === "string"
                ? observed.firstDefect.replace(/\b\d{10}\b/g, "[synthetic NPI]")
                : undefined,
            admissionDay: observed.admissionDay,
            noeState: observed.noeState,
          },
        };
      });
    throw new Error(
      `ordinary M23 validation completed without READY (claimState=${String(detail.state)}; findings=${JSON.stringify(safeFindings)})`,
    );
  }
  const noeResult = validationResults.find((item) => item.ruleKey === "noe_timeliness_5d");
  if (noeResult?.outcome !== "pass" || noeResult.severity !== "error") {
    throw new Error("post-window NOE rule did not record the expected timely synthetic acceptance");
  }

  const preparationResult = await apiGet(page, `/api/v1/billing/claims/${claimId}/preparation`);
  if (preparationResult.status !== 200) throw new Error("claim preparation read failed");
  const preparation = record(preparationResult.body);
  const route = record(preparation.route);
  const configured = record(route.configuredClearinghouse);
  if (
    configured.vendor !== "claimmd" ||
    configured.mode !== "test" ||
    route.status !== "verified"
  ) {
    throw new Error("claim did not resolve its tenant-owned Claim.MD Test route");
  }

  const lineResult = await apiGet(page, `/api/v1/billing/claims/${claimId}/lines`);
  const lineRows = Array.isArray(lineResult.body) ? lineResult.body.map(record) : [];
  if (lineResult.status !== 200 || lineRows.length === 0) {
    throw new Error("assembled institutional claim lines were not readable");
  }
  const lineChargeCents = lineRows.reduce(
    (sum, line) => sum + (typeof line.lineChargeCents === "number" ? line.lineChargeCents : 0),
    0,
  );
  if (lineChargeCents !== detail.totalChargeCents) {
    throw new Error("persisted claim line charges do not reconcile to the claim total");
  }
  const serviceDayCount =
    Math.round(
      (Date.parse(`${serviceTo}T00:00:00.000Z`) - Date.parse(`${serviceFrom}T00:00:00.000Z`)) /
        86_400_000,
    ) + 1;
  const lineUnitCount = lineRows.reduce(
    (sum, line) => sum + (typeof line.unitCount === "number" ? line.unitCount : 0),
    0,
  );
  const reconstructedChargeCents = lineRows.reduce((sum, line) => {
    if (
      typeof line.unitCount !== "number" ||
      !Number.isFinite(line.unitCount) ||
      typeof line.unitRateCents !== "number" ||
      !Number.isSafeInteger(line.unitRateCents)
    ) {
      throw new Error("claim line is missing its persisted units or rate");
    }
    const amount = Math.round(line.unitCount * line.unitRateCents);
    if (amount !== line.lineChargeCents) {
      throw new Error(
        "claim line charge does not match its independently multiplied units and rate",
      );
    }
    return sum + amount;
  }, 0);
  if (
    lineRows.length !== 1 ||
    lineUnitCount !== serviceDayCount ||
    reconstructedChargeCents !== detail.totalChargeCents ||
    typeof detail.sequestrationAppliedPct !== "string"
  ) {
    throw new Error(
      "the simple 28-day RHC claim does not reconcile to its service window and charge",
    );
  }
  const independentlyRecomputedExpectedPaymentCents = applySequestration(
    reconstructedChargeCents,
    detail.sequestrationAppliedPct,
  ).netCents;
  if (independentlyRecomputedExpectedPaymentCents !== detail.totalExpectedPaymentCents) {
    throw new Error(
      "claim expected payment does not reconcile to the persisted sequestration policy",
    );
  }
  const validationDate = new Date(
    Date.parse(`${process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE}T00:00:00.000Z`) + 6 * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  const outputDirectory = process.env.CHARTWARDEN_E2E_PRIVATE_OUTPUT_DIR;
  if (!outputDirectory) throw new Error("task-private evidence output directory is unavailable");
  writeFileSync(
    join(outputDirectory, "uat1f2-evidence.json"),
    `${JSON.stringify(
      {
        claim: {
          claimVersion: detail.version,
          serviceFrom,
          serviceTo,
          validationDate,
          state: detail.state,
          totalChargeCents: detail.totalChargeCents,
          totalExpectedPaymentCents: detail.totalExpectedPaymentCents,
          lineCount: lineRows.length,
          serviceDayCount,
          lineUnitCount,
          lineUnitRateCents: lineRows[0]?.unitRateCents,
          independentlyReconstructedLineChargeCents: reconstructedChargeCents,
          reconciledLineChargeCents: lineChargeCents,
          sequestrationAppliedPct: detail.sequestrationAppliedPct,
          independentlyRecomputedExpectedPaymentCents,
          validationOutcome: latestValidation.outcome,
          noeRuleOutcome: noeResult.outcome,
          noeRuleSeverity: noeResult.severity,
          preparationRoute: route.status,
          vendor: configured.vendor,
          usage: configured.mode,
          institutionalSubmissionCreated: false,
        },
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  await page.goto(`/billing/claims/${claimId}`);
  await expect(page.getByRole("heading", { name: "Claim Editor" })).toBeVisible();
  await expect(
    page.getByText(/^(?:READY — review submission route|Ready for Test submission)$/),
  ).toBeVisible();
  await expect(page.getByText("Claim.MD", { exact: true })).toBeVisible();
  await expect(page.getByText("Test mode", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "2026-10-01 → 2026-10-28", exact: true }),
  ).toBeVisible();
});

test("fresh authenticated session reads the durable NOE evidence and READY claim", async ({
  page,
}) => {
  await signIn(page);
  const persistedNotice = await notice(page);
  if (
    persistedNotice.state !== "ack_accepted" ||
    persistedNotice.syntheticAcknowledgment !== true ||
    record(persistedNotice.protectedTransportEvidence).artifactPersisted !== true ||
    record(persistedNotice.protectedTransportEvidence).receiptEvidencePersisted !== true ||
    record(persistedNotice.protectedTransportEvidence).receiptObservationCount !== 2 ||
    record(persistedNotice.protectedTransportEvidence).acknowledgmentCount !== 2
  ) {
    throw new Error("fresh API composition did not read back protected synthetic NOE evidence");
  }
  const claim = await claimForPatient(page);
  if (claim?.state !== "ready") throw new Error("fresh session did not read the READY claim");
  await page.goto(`/billing/claims/${String(claim.claimId)}`);
  await expect(page.getByRole("heading", { name: "Claim Editor" })).toBeVisible();
  await expect(
    page.getByText(/^(?:READY — review submission route|Ready for Test submission)$/),
  ).toBeVisible();
  await expect(page.getByText("Claim.MD", { exact: true })).toBeVisible();
  await expect(page.getByText("Test mode", { exact: true })).toBeVisible();
});
