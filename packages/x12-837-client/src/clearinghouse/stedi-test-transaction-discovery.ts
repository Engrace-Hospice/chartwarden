import { createHash } from "node:crypto";
import { StediReadOnlyGetBudget } from "./stedi-readonly-get-budget";
import {
  type Stedi837Candidate,
  type Stedi837ControlIdentity,
  parseStediOriginal837ListPage,
} from "./stedi-test-original-837-discovery";
import {
  downloadStediInputDocument,
  readBoundedStediInputBody,
} from "./stedi-test-temporary-document";
import { extractX12SubmissionEvidence } from "./submission-evidence";

/** A read-only, operator-triggered lookup. An empty or uncertain result never authorizes a resend. */
export type StediTestTransactionDiscovery =
  | { readonly kind: "received"; readonly transactionId: string; readonly fileExecutionId: string }
  | {
      readonly kind: "unresolved";
      readonly reason:
        | "not_visible"
        | "vendor_unavailable"
        | "malformed"
        | "multiple_matches"
        | "pagination_incomplete"
        | "request_budget_exhausted"
        | "test_reconciliation_disabled"
        | "non_test_record"
        | "unexpected_direction";
    };

const CORE = "https://core.us.stedi.com/2023-08-01";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PAGES = 3;
const MAX_READ_ONLY_GETS = 5;
const MAX_LIST_RESPONSE_BYTES = 1_048_576;
const MAX_INPUT_BYTES = 1_048_576;
const REPORTS = "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/reports/v2";

type Transaction = {
  businessIdentifiers?: unknown;
  direction?: unknown;
  mode?: unknown;
  transactionId?: unknown;
  fileExecutionId?: unknown;
  x12?: { metadata?: { transaction?: { transactionSetIdentifier?: unknown } } };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Stedi's List Transactions + File Execution Input contracts; compare the original full X12, not a derived receipt. */
export async function discoverStediTestRawClaim(input: {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly x12: string;
  readonly claimControlNumber: string;
  readonly dispatchStartedAt: Date;
  readonly now?: Date;
}): Promise<StediTestTransactionDiscovery> {
  if (
    !input.apiKey.trim() ||
    !input.x12.startsWith("ISA*") ||
    !input.x12.includes(`CLM*${input.claimControlNumber}*`) ||
    !Number.isFinite(input.dispatchStartedAt.getTime())
  )
    return { kind: "unresolved", reason: "malformed" };
  let expected: Stedi837ControlIdentity;
  try {
    const evidence = extractX12SubmissionEvidence(input.x12);
    const claim = evidence.claims.length === 1 ? evidence.claims[0] : undefined;
    if (
      evidence.transactionSet !== "837I" ||
      !claim ||
      claim.pcn !== input.claimControlNumber ||
      !claim.isa13 ||
      !claim.gs06 ||
      !claim.st02
    )
      return { kind: "unresolved", reason: "malformed" };
    expected = {
      claimControlNumber: input.claimControlNumber,
      interchangeControlNumber: claim.isa13,
      groupControlNumber: claim.gs06,
      transactionControlNumber: claim.st02,
    };
  } catch {
    return { kind: "unresolved", reason: "malformed" };
  }
  const digest = createHash("sha256").update(input.x12, "utf8").digest("hex");
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime()) || now < input.dispatchStartedAt)
    return { kind: "unresolved", reason: "malformed" };
  const from = new Date(input.dispatchStartedAt.getTime() - 60 * 60_000).toISOString();
  const to = now.toISOString();
  const budget = new StediReadOnlyGetBudget(MAX_READ_ONLY_GETS);
  let pageToken: string | undefined;
  const matches = new Map<string, Stedi837Candidate>();
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = new URL(`${CORE}/transactions`);
      url.searchParams.set("transactionSetId", "837");
      url.searchParams.set("direction", "OUTBOUND");
      url.searchParams.set("mode", "test");
      url.searchParams.set("from", from);
      url.searchParams.set("to", to);
      url.searchParams.set("pageSize", "100");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      budget.reserve();
      const response = await input.fetch(url, {
        method: "GET",
        headers: { Authorization: input.apiKey },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return { kind: "unresolved", reason: "vendor_unavailable" };
      const listBody = await readBoundedStediInputBody(response, MAX_LIST_RESPONSE_BYTES);
      if (listBody.kind !== "read") return { kind: "unresolved", reason: "malformed" };
      let root: unknown;
      try {
        root = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(listBody.bytes));
      } catch {
        return { kind: "unresolved", reason: "malformed" };
      }
      if (!isRecord(root) || !Array.isArray(root.items))
        return { kind: "unresolved", reason: "malformed" };
      for (const item of root.items) {
        if (!isRecord(item)) return { kind: "unresolved", reason: "malformed" };
        if (item.mode !== "test") return { kind: "unresolved", reason: "non_test_record" };
        if (item.direction !== "OUTBOUND")
          return { kind: "unresolved", reason: "unexpected_direction" };
      }
      const pageResult = parseStediOriginal837ListPage({
        body: listBody.bytes,
        expected,
        from: new Date(from),
        to: now,
      });
      if (pageResult.kind === "malformed") return { kind: "unresolved", reason: "malformed" };
      for (const candidate of pageResult.candidates) {
        matches.set(`${candidate.transactionId}/${candidate.fileExecutionId}`, candidate);
        if (matches.size > 1) return { kind: "unresolved", reason: "multiple_matches" };
      }
      if (pageResult.nextPageToken === null) break;
      if (pageResult.nextPageToken.length > 1024)
        return { kind: "unresolved", reason: "malformed" };
      if (page === MAX_PAGES - 1) return { kind: "unresolved", reason: "pagination_incomplete" };
      pageToken = pageResult.nextPageToken;
    }
    const candidate = matches.values().next().value as Stedi837Candidate | undefined;
    if (!candidate) return { kind: "unresolved", reason: "not_visible" };
    const document = await fetchExecutionInput(
      input.fetch,
      input.apiKey,
      candidate.fileExecutionId,
      budget,
    );
    if (document === null) {
      return {
        kind: "unresolved",
        reason: budget.attempts >= budget.limit ? "request_budget_exhausted" : "vendor_unavailable",
      };
    }
    return createHash("sha256").update(document, "utf8").digest("hex") === digest
      ? {
          kind: "received",
          transactionId: candidate.transactionId,
          fileExecutionId: candidate.fileExecutionId,
        }
      : { kind: "unresolved", reason: "not_visible" };
  } catch {
    return { kind: "unresolved", reason: "vendor_unavailable" };
  }
}

export type StediTest277caDiscovery =
  | {
      readonly kind: "received";
      readonly transactionId: string;
      readonly rawBody: string;
      readonly outcome: "accepted" | "rejected";
      readonly reasonCodes: readonly string[];
      readonly payerIdentifiers: readonly string[];
    }
  | {
      readonly kind: "unresolved";
      readonly reason:
        | "not_visible"
        | "vendor_unavailable"
        | "malformed"
        | "multiple_matches"
        | "pagination_incomplete"
        | "request_budget_exhausted"
        | "test_reconciliation_disabled"
        | "non_test_record"
        | "unexpected_direction";
    };

type ClaimStatus = {
  patientAccountNumber?: unknown;
  referencedTransactionTraceNumber?: unknown;
  informationClaimStatuses?: unknown;
};

function hasClaimControlIdentifier(item: Transaction, claimControlNumber: string): boolean {
  return (
    Array.isArray(item.businessIdentifiers) &&
    item.businessIdentifiers.some((value) => {
      if (!isRecord(value) || value.value !== claimControlNumber) return false;
      return (
        value.elementId === "102" ||
        value.elementId === "127" ||
        value.element === "CLM-01" ||
        value.element === "BHT-03"
      );
    })
  );
}

/** Poll and retrieve a later Test-mode 277CA using Stedi's documented receive-side contracts. */
export async function discoverStediTest277ca(input: {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly claimControlNumber: string;
  readonly dispatchStartedAt: Date;
  readonly now?: Date;
}): Promise<StediTest277caDiscovery> {
  if (!input.apiKey.trim() || !Number.isFinite(input.dispatchStartedAt.getTime()))
    return { kind: "unresolved", reason: "malformed" };
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime()) || now < input.dispatchStartedAt)
    return { kind: "unresolved", reason: "malformed" };
  // The polling API requires startDateTime to be at least one minute old. Overlap by one day.
  const from = new Date(
    Math.min(input.dispatchStartedAt.getTime() - 86_400_000, now.getTime() - 120_000),
  );
  let pageToken: string | undefined;
  const candidates = new Set<string>();
  const budget = new StediReadOnlyGetBudget(MAX_READ_ONLY_GETS);
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = new URL(`${CORE}/polling/transactions`);
      url.searchParams.set("startDateTime", from.toISOString());
      url.searchParams.set("pageSize", "100");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      budget.reserve();
      const response = await input.fetch(url, {
        method: "GET",
        headers: { Authorization: input.apiKey },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return { kind: "unresolved", reason: "vendor_unavailable" };
      const listBody = await readBoundedStediInputBody(response, MAX_LIST_RESPONSE_BYTES);
      if (listBody.kind !== "read") return { kind: "unresolved", reason: "malformed" };
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(listBody.bytes));
      } catch {
        return { kind: "unresolved", reason: "malformed" };
      }
      if (!isRecord(body) || !Array.isArray(body.items))
        return { kind: "unresolved", reason: "malformed" };
      for (const rawItem of body.items) {
        if (!isRecord(rawItem)) return { kind: "unresolved", reason: "malformed" };
        const item = rawItem as Transaction;
        if (item.mode !== "test") return { kind: "unresolved", reason: "non_test_record" };
        if (item.direction !== "INBOUND")
          return { kind: "unresolved", reason: "unexpected_direction" };
        if (
          item.x12?.metadata?.transaction?.transactionSetIdentifier !== "277" ||
          typeof item.transactionId !== "string" ||
          !UUID.test(item.transactionId) ||
          !hasClaimControlIdentifier(item, input.claimControlNumber)
        )
          continue;
        candidates.add(item.transactionId);
        if (candidates.size > 1) return { kind: "unresolved", reason: "multiple_matches" };
      }
      if (typeof body.nextPageToken !== "string" || body.nextPageToken.length === 0) break;
      if (body.nextPageToken.length > 1024) return { kind: "unresolved", reason: "malformed" };
      if (page === MAX_PAGES - 1) return { kind: "unresolved", reason: "pagination_incomplete" };
      pageToken = body.nextPageToken;
    }
    const transactionId = candidates.values().next().value as string | undefined;
    if (!transactionId) return { kind: "unresolved", reason: "not_visible" };
    const report = await fetch277caReport(input.fetch, input.apiKey, transactionId, budget);
    if (report === null) {
      return {
        kind: "unresolved",
        reason: budget.attempts >= budget.limit ? "request_budget_exhausted" : "vendor_unavailable",
      };
    }
    const parsed = correlate277caReport(report, transactionId, input.claimControlNumber);
    return parsed === "malformed"
      ? { kind: "unresolved", reason: "malformed" }
      : (parsed ?? { kind: "unresolved", reason: "not_visible" });
  } catch {
    return { kind: "unresolved", reason: "vendor_unavailable" };
  }
}

async function fetch277caReport(
  fetchImpl: typeof fetch,
  apiKey: string,
  transactionId: string,
  budget: StediReadOnlyGetBudget,
): Promise<string | null> {
  budget.reserve();
  const response = await fetchImpl(`${REPORTS}/${transactionId}/277`, {
    method: "GET",
    headers: { Authorization: apiKey },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const body = await readBoundedStediInputBody(response, MAX_INPUT_BYTES);
  if (body.kind !== "read") return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body.bytes);
  } catch {
    return null;
  }
}

function correlate277caReport(
  rawBody: string,
  transactionId: string,
  claimControlNumber: string,
): Extract<StediTest277caDiscovery, { kind: "received" }> | "malformed" | null {
  let report: unknown;
  try {
    report = JSON.parse(rawBody);
  } catch {
    return "malformed";
  }
  if (!report || typeof report !== "object" || Array.isArray(report)) return "malformed";
  const root = report as { meta?: { transactionId?: unknown }; transactions?: unknown };
  if (root.meta?.transactionId !== transactionId || !Array.isArray(root.transactions))
    return "malformed";
  const claims: ClaimStatus[] = [];
  const payerIdentifiers = new Set<string>();
  for (const transaction of root.transactions) {
    if (!transaction || typeof transaction !== "object" || Array.isArray(transaction)) continue;
    const payers = (transaction as { payers?: unknown }).payers;
    if (!Array.isArray(payers)) continue;
    for (const payer of payers) {
      if (!payer || typeof payer !== "object" || Array.isArray(payer)) continue;
      const payerId = (payer as { payerIdentification?: unknown }).payerIdentification;
      if (typeof payerId === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(payerId))
        payerIdentifiers.add(payerId);
      const batches = (payer as { claimStatusTransactions?: unknown }).claimStatusTransactions;
      if (!Array.isArray(batches)) continue;
      for (const batch of batches) {
        if (!batch || typeof batch !== "object" || Array.isArray(batch)) continue;
        const details = (batch as { claimStatusDetails?: unknown }).claimStatusDetails;
        if (!Array.isArray(details)) continue;
        for (const detail of details) {
          if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
          const patients = (detail as { patientClaimStatusDetails?: unknown })
            .patientClaimStatusDetails;
          if (!Array.isArray(patients)) continue;
          for (const patient of patients) {
            if (!patient || typeof patient !== "object" || Array.isArray(patient)) continue;
            const entries = (patient as { claims?: unknown }).claims;
            if (!Array.isArray(entries)) continue;
            for (const entry of entries) {
              if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
              const claimStatus = (entry as { claimStatus?: unknown }).claimStatus;
              if (!claimStatus || typeof claimStatus !== "object" || Array.isArray(claimStatus))
                continue;
              const status = claimStatus as ClaimStatus;
              if (
                status.patientAccountNumber === claimControlNumber ||
                status.referencedTransactionTraceNumber === claimControlNumber
              )
                claims.push(status);
            }
          }
        }
      }
    }
  }
  if (claims.length === 0) return null;
  if (claims.length !== 1) return "malformed";
  const infos = claims[0]?.informationClaimStatuses;
  if (!Array.isArray(infos)) return "malformed";
  const categories = new Set<string>();
  const reasons = new Set<string>();
  for (const info of infos) {
    if (!info || typeof info !== "object" || Array.isArray(info)) continue;
    const statuses = (info as { informationStatuses?: unknown }).informationStatuses;
    if (!Array.isArray(statuses)) continue;
    for (const status of statuses) {
      if (!status || typeof status !== "object" || Array.isArray(status)) continue;
      const row = status as { healthCareClaimStatusCategoryCode?: unknown; statusCode?: unknown };
      if (typeof row.healthCareClaimStatusCategoryCode === "string")
        categories.add(row.healthCareClaimStatusCategoryCode);
      if (typeof row.statusCode === "string" && /^[A-Za-z0-9_.-]{1,24}$/.test(row.statusCode))
        reasons.add(row.statusCode);
    }
  }
  const outcome = categories.has("A3")
    ? "rejected"
    : categories.has("A1") || categories.has("A2")
      ? "accepted"
      : null;
  if (!outcome) return "malformed";
  return {
    kind: "received",
    transactionId,
    rawBody,
    outcome,
    reasonCodes: [...categories, ...reasons].slice(0, 12),
    payerIdentifiers: [...payerIdentifiers].sort().slice(0, 8),
  };
}

async function fetchExecutionInput(
  fetchImpl: typeof fetch,
  apiKey: string,
  executionId: string,
  budget: StediReadOnlyGetBudget,
): Promise<string | null> {
  budget.reserve();
  const response = await fetchImpl(`${CORE}/executions/${executionId}/input`, {
    method: "GET",
    headers: { Authorization: apiKey },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 200) {
    const read = await readBoundedStediInputBody(response, MAX_INPUT_BYTES);
    if (read.kind !== "read") return null;
    try {
      const body = new TextDecoder("utf-8", { fatal: true }).decode(read.bytes);
      return body.startsWith("ISA*") ? body : null;
    } catch {
      return null;
    }
  }
  if (response.status !== 302) return null;
  const redirectRead = await readBoundedStediInputBody(response, 16_384);
  const redirectBody =
    redirectRead.kind === "read"
      ? redirectRead.bytes
      : redirectRead.kind === "missing_body" && response.headers.has("location")
        ? new Uint8Array()
        : null;
  if (redirectBody === null) return null;
  const downloaded = await downloadStediInputDocument({
    redirectResponse: {
      status: response.status,
      body: redirectBody,
      locationHeader: response.headers.get("location"),
    },
    fetch: async (url, init) => {
      budget.reserve();
      return fetchImpl(url, init);
    },
    maxBytes: MAX_INPUT_BYTES,
    timeoutMs: 10_000,
  });
  if (downloaded.kind !== "downloaded") return null;
  try {
    const body = new TextDecoder("utf-8", { fatal: true }).decode(downloaded.bytes);
    return body.startsWith("ISA*") ? body : null;
  } catch {
    return null;
  }
}
