import { createHash } from "node:crypto";
import {
  downloadStediInputDocument,
  readBoundedStediInputBody,
} from "./stedi-test-temporary-document";

/** A read-only, operator-triggered lookup. An empty or uncertain result never authorizes a resend. */
export type StediTestTransactionDiscovery =
  | { readonly kind: "received"; readonly transactionId: string; readonly fileExecutionId: string }
  | {
      readonly kind: "unresolved";
      readonly reason: "not_visible" | "vendor_unavailable" | "malformed" | "multiple_matches";
    };

const CORE = "https://core.us.stedi.com/2023-08-01";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PAGES = 5;
const MAX_CANDIDATES = 25;
const MAX_INPUT_BYTES = 1_048_576;
const REPORTS = "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/reports/v2";

type Transaction = {
  direction?: unknown;
  mode?: unknown;
  transactionId?: unknown;
  fileExecutionId?: unknown;
  x12?: { metadata?: { transaction?: { transactionSetIdentifier?: unknown } } };
};

/** Stedi's List Transactions + File Execution Input contracts; compare the original full X12, not a derived receipt. */
export async function discoverStediTestRawClaim(input: {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly x12: string;
  readonly claimControlNumber: string;
  readonly dispatchStartedAt: Date;
}): Promise<StediTestTransactionDiscovery> {
  if (
    !input.apiKey.trim() ||
    !input.x12.startsWith("ISA*") ||
    !input.x12.includes(`CLM*${input.claimControlNumber}*`) ||
    !Number.isFinite(input.dispatchStartedAt.getTime())
  )
    return { kind: "unresolved", reason: "malformed" };
  const digest = createHash("sha256").update(input.x12, "utf8").digest("hex");
  const from = new Date(input.dispatchStartedAt.getTime() - 60 * 60_000).toISOString();
  let pageToken: string | undefined;
  let candidateCount = 0;
  const matches: Array<{ transactionId: string; fileExecutionId: string }> = [];
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = new URL(`${CORE}/transactions`);
      url.searchParams.set("transactionSetId", "837");
      url.searchParams.set("direction", "OUTBOUND");
      url.searchParams.set("mode", "test");
      url.searchParams.set("from", from);
      url.searchParams.set("pageSize", "100");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await input.fetch(url, {
        method: "GET",
        headers: { Authorization: input.apiKey },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return { kind: "unresolved", reason: "vendor_unavailable" };
      const body = (await response.json()) as { items?: unknown; nextPageToken?: unknown };
      if (!Array.isArray(body.items)) return { kind: "unresolved", reason: "malformed" };
      for (const item of body.items as Transaction[]) {
        if (
          item.direction !== "OUTBOUND" ||
          item.mode !== "test" ||
          item.x12?.metadata?.transaction?.transactionSetIdentifier !== "837" ||
          typeof item.transactionId !== "string" ||
          !UUID.test(item.transactionId) ||
          typeof item.fileExecutionId !== "string" ||
          !UUID.test(item.fileExecutionId)
        )
          continue;
        candidateCount += 1;
        if (candidateCount > MAX_CANDIDATES)
          return { kind: "unresolved", reason: "multiple_matches" };
        const document = await fetchExecutionInput(input.fetch, input.apiKey, item.fileExecutionId);
        if (document === null) return { kind: "unresolved", reason: "vendor_unavailable" };
        if (createHash("sha256").update(document, "utf8").digest("hex") === digest) {
          matches.push({
            transactionId: item.transactionId,
            fileExecutionId: item.fileExecutionId,
          });
          if (matches.length > 1) return { kind: "unresolved", reason: "multiple_matches" };
        }
      }
      if (typeof body.nextPageToken !== "string" || body.nextPageToken.length === 0) {
        return matches[0]
          ? { kind: "received", ...matches[0] }
          : { kind: "unresolved", reason: "not_visible" };
      }
      pageToken = body.nextPageToken;
    }
    // Pagination could hide another matching transaction. Never call a partial search authoritative.
    return { kind: "unresolved", reason: "multiple_matches" };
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
      readonly reason: "not_visible" | "vendor_unavailable" | "malformed" | "multiple_matches";
    };

type ClaimStatus = {
  patientAccountNumber?: unknown;
  referencedTransactionTraceNumber?: unknown;
  informationClaimStatuses?: unknown;
};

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
  // The polling API requires startDateTime to be at least one minute old. Overlap by one day.
  const from = new Date(
    Math.min(input.dispatchStartedAt.getTime() - 86_400_000, now.getTime() - 120_000),
  );
  let pageToken: string | undefined;
  const matches: Extract<StediTest277caDiscovery, { kind: "received" }>[] = [];
  let candidates = 0;
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = new URL(`${CORE}/polling/transactions`);
      url.searchParams.set("startDateTime", from.toISOString());
      url.searchParams.set("pageSize", "100");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await input.fetch(url, {
        method: "GET",
        headers: { Authorization: input.apiKey },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return { kind: "unresolved", reason: "vendor_unavailable" };
      const body = (await response.json()) as { items?: unknown; nextPageToken?: unknown };
      if (!Array.isArray(body.items)) return { kind: "unresolved", reason: "malformed" };
      for (const item of body.items as Transaction[]) {
        if (
          item.direction !== "INBOUND" ||
          item.mode !== "test" ||
          item.x12?.metadata?.transaction?.transactionSetIdentifier !== "277" ||
          typeof item.transactionId !== "string" ||
          !UUID.test(item.transactionId)
        )
          continue;
        candidates += 1;
        if (candidates > MAX_CANDIDATES) return { kind: "unresolved", reason: "multiple_matches" };
        const report = await fetch277caReport(input.fetch, input.apiKey, item.transactionId);
        if (report === null) continue;
        const parsed = correlate277caReport(report, item.transactionId, input.claimControlNumber);
        if (parsed === "malformed") return { kind: "unresolved", reason: "malformed" };
        if (parsed) matches.push(parsed);
        if (matches.length > 1) return { kind: "unresolved", reason: "multiple_matches" };
      }
      if (typeof body.nextPageToken !== "string" || body.nextPageToken.length === 0)
        return matches[0] ?? { kind: "unresolved", reason: "not_visible" };
      pageToken = body.nextPageToken;
    }
    return matches.length === 1
      ? matches[0]!
      : { kind: "unresolved", reason: matches.length ? "multiple_matches" : "not_visible" };
  } catch {
    return { kind: "unresolved", reason: "vendor_unavailable" };
  }
}

async function fetch277caReport(
  fetchImpl: typeof fetch,
  apiKey: string,
  transactionId: string,
): Promise<string | null> {
  const response = await fetchImpl(`${REPORTS}/${transactionId}/277`, {
    method: "GET",
    headers: { Authorization: apiKey },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const body = await response.text();
  return Buffer.byteLength(body, "utf8") <= MAX_INPUT_BYTES ? body : null;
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
): Promise<string | null> {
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
    fetch: fetchImpl,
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
