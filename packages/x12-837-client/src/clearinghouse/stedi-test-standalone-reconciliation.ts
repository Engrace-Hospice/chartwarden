import { createHash } from "node:crypto";
import { read277caStatusDates } from "../acks/ack-dates";
import { tokenizeInterchange } from "../eligibility/x12-envelope";

const CORE = "https://core.us.stedi.com/2023-08-01";
const REPORTS = "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/reports/v2";
const STEDI_HOSTS = new Set(["core.us.stedi.com", "healthcare.us.stedi.com"]);
const DOCUMENT_HOST = "stedi-default-core-artifacts.s3.us-east-1.amazonaws.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PAGES_PER_TYPE = 2;
const MAX_GETS = 9;
const MAX_BODY_BYTES = 1_048_576;
const BEFORE_MS = 5 * 60_000;
const AFTER_MS = 2 * 60 * 60_000;

export interface StediStandaloneRequestEvidence {
  readonly kind:
    | "list_837"
    | "input_837"
    | "download_837"
    | "list_277"
    | "input_277"
    | "download_277"
    | "report_277";
  readonly host: string;
  readonly path: string;
  readonly status: number | null;
  readonly elapsedMs: number | null;
  readonly outcome: "response" | "network_error";
}

export interface StediStandaloneStatus {
  readonly levelCode: string | null;
  readonly categoryCode: string;
  readonly statusCode: string;
  readonly entityCode: string | null;
  readonly actionCode: string | null;
}

export interface StediStandaloneAckSummary {
  readonly transactionId: string;
  readonly payerIdentifiers: readonly string[];
  readonly patientAccountNumber: string;
  readonly referencedTransactionTraceNumber: string | null;
  readonly serviceBeginDate: string | null;
  readonly serviceEndDate: string | null;
  readonly totalClaimChargeAmount: string | null;
  readonly providerNpis: readonly string[];
  readonly receiverStatuses: readonly StediStandaloneStatus[];
  readonly claimStatuses: readonly StediStandaloneStatus[];
  readonly rejectionStatuses: readonly StediStandaloneStatus[];
  readonly reportReceiverStatuses: readonly {
    readonly categoryCode: string;
    readonly statusCode: string;
  }[];
  readonly reportClaimStatuses: readonly {
    readonly categoryCode: string;
    readonly statusCode: string;
    readonly entityCode: string | null;
  }[];
  readonly rawX12Sha256: string;
  readonly reportSha256: string;
}

export type StediStandaloneReconciliation =
  | {
      readonly kind: "reconciled";
      readonly disposition: "stedi_test_validation_passed";
      readonly requestCount: number;
      readonly requests: readonly StediStandaloneRequestEvidence[];
      readonly originalTransactionId: string;
      readonly originalFileExecutionId: string;
      readonly acknowledgmentTransactionId: string;
      readonly acknowledgmentFileExecutionId: string;
      readonly originalArtifactSha256: string;
      readonly acknowledgment: StediStandaloneAckSummary;
      readonly raw837: Uint8Array;
      readonly raw277: Uint8Array;
      readonly report277: Uint8Array;
    }
  | {
      readonly kind: "acknowledgment_only";
      readonly disposition: "correlated_test_ack_without_original_input";
      readonly requestCount: number;
      readonly requests: readonly StediStandaloneRequestEvidence[];
      readonly acknowledgmentTransactionId: string;
      readonly acknowledgmentFileExecutionId: string;
      readonly acknowledgment: StediStandaloneAckSummary;
      readonly raw277: Uint8Array;
      readonly report277: Uint8Array;
    }
  | {
      readonly kind: "unresolved";
      readonly reason:
        | "invalid_scope"
        | "malformed"
        | "request_budget_exhausted"
        | "vendor_unavailable"
        | "not_visible"
        | "ambiguous_candidates"
        | "unsafe_document_url"
        | "artifact_mismatch"
        | "acknowledgment_incomplete"
        | "acknowledgment_contradiction";
      readonly requestCount: number;
      readonly requests: readonly StediStandaloneRequestEvidence[];
      readonly originalTransactionId?: string;
      readonly originalFileExecutionId?: string;
      readonly acknowledgmentTransactionId?: string;
      readonly acknowledgmentFileExecutionId?: string;
      readonly originalArtifactSha256?: string;
      readonly acknowledgment?: StediStandaloneAckSummary;
    };

interface TransactionItem {
  direction?: unknown;
  mode?: unknown;
  transactionId?: unknown;
  fileExecutionId?: unknown;
  processedAt?: unknown;
  businessIdentifiers?: unknown;
  x12?: {
    metadata?: {
      interchange?: { controlNumber?: unknown };
      functionalGroup?: { controlNumber?: unknown };
      transaction?: { controlNumber?: unknown; transactionSetIdentifier?: unknown };
    };
  };
}

interface ListPage {
  readonly items: readonly TransactionItem[];
  readonly nextPageToken: string | null;
  readonly malformed: boolean;
}

interface Candidate {
  readonly transactionId: string;
  readonly fileExecutionId: string;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function asBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function boundedDateWindow(attemptedAt: Date): { from: string; to: string } {
  return {
    from: new Date(attemptedAt.getTime() - BEFORE_MS).toISOString(),
    to: new Date(attemptedAt.getTime() + AFTER_MS).toISOString(),
  };
}

function requestEvidence(
  kind: StediStandaloneRequestEvidence["kind"],
  url: URL,
  status: number | null,
  elapsedMs: number | null,
  outcome: StediStandaloneRequestEvidence["outcome"],
): StediStandaloneRequestEvidence {
  return { kind, host: url.hostname, path: url.pathname, status, elapsedMs, outcome };
}

async function boundedBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) return null;
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function isSafeDocumentUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== DOCUMENT_HOST ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      !url.search ||
      !/^\/(?:write|read)\/input\/[A-Za-z0-9/_-]{1,512}$/.test(url.pathname)
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

function parsedIdentity(x12: string): {
  readonly pcn: string;
  readonly isa13: string;
  readonly gs06: string;
  readonly st02: string;
  readonly bht03: string;
  readonly payer: string;
  readonly serviceDates: readonly string[];
  readonly amount: string;
  readonly providerNpi: string | null;
} | null {
  try {
    const { segments } = tokenizeInterchange(x12);
    const one = (id: string) => segments.filter((row) => row[0] === id);
    const isa = one("ISA");
    const gs = one("GS");
    const st = one("ST");
    const bht = one("BHT");
    const clm = one("CLM");
    const payer = one("NM1").find((row) => row[1] === "PR" && row[8] === "PI");
    const serviceDates = one("DTP")
      .filter((row) => row[1] === "472")
      .map((row) => row[3]?.trim() ?? "")
      .filter(Boolean);
    const provider = one("NM1").find((row) => row[1] === "85" && row[8] === "XX");
    if (
      isa.length !== 1 ||
      gs.length !== 1 ||
      st.length !== 1 ||
      bht.length !== 1 ||
      clm.length !== 1 ||
      st[0]?.[1] !== "837" ||
      st[0]?.[3] !== "005010X223A2" ||
      isa[0]?.[15] !== "T" ||
      !clm[0]?.[1] ||
      !isa[0]?.[13] ||
      !gs[0]?.[6] ||
      !st[0]?.[2] ||
      !bht[0]?.[3] ||
      !payer?.[9] ||
      !clm[0]?.[2] ||
      serviceDates.length === 0
    )
      return null;
    return {
      pcn: clm[0][1],
      isa13: isa[0][13],
      gs06: gs[0][6],
      st02: st[0][2],
      bht03: bht[0][3],
      payer: payer[9],
      serviceDates,
      amount: clm[0][2],
      providerNpi: provider?.[9] ?? null,
    };
  } catch {
    return null;
  }
}

function businessIdentifierMatches(
  item: TransactionItem,
  value: string,
  elementId: string,
): boolean {
  if (!Array.isArray(item.businessIdentifiers)) return false;
  return item.businessIdentifiers.some((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const row = entry as { value?: unknown; elementId?: unknown; element?: unknown };
    const acceptedElement = elementId === "127" ? ["BHT-03", "TRN-02"] : [];
    return (
      row.value === value &&
      (row.elementId === elementId || acceptedElement.includes(String(row.element)))
    );
  });
}

function inWindow(item: TransactionItem, from: Date, to: Date): boolean {
  if (typeof item.processedAt !== "string") return false;
  const at = Date.parse(item.processedAt);
  return Number.isFinite(at) && at >= from.getTime() && at <= to.getTime();
}

function listCandidate(
  item: TransactionItem,
  input: {
    readonly direction: "OUTBOUND" | "INBOUND";
    readonly transactionSet: "837" | "277";
    readonly identity: ReturnType<typeof parsedIdentity>;
    readonly from: Date;
    readonly to: Date;
  },
): Candidate | null {
  if (
    item.direction !== input.direction ||
    item.mode !== "test" ||
    item.x12?.metadata?.transaction?.transactionSetIdentifier !== input.transactionSet ||
    !UUID.test(typeof item.transactionId === "string" ? item.transactionId : "") ||
    !UUID.test(typeof item.fileExecutionId === "string" ? item.fileExecutionId : "") ||
    !input.identity ||
    !inWindow(item, input.from, input.to)
  )
    return null;
  const expectedBusinessValue = input.identity.pcn;
  const expectedElement = "127";
  if (!businessIdentifierMatches(item, expectedBusinessValue, expectedElement)) return null;
  if (input.transactionSet === "837") {
    const metadata = item.x12?.metadata;
    const actual = [
      metadata?.interchange?.controlNumber,
      metadata?.functionalGroup?.controlNumber,
      metadata?.transaction?.controlNumber,
    ];
    const expected = [input.identity.isa13, input.identity.gs06, input.identity.st02];
    if (
      actual.some((value, index) => value !== undefined && String(value).trim() !== expected[index])
    )
      return null;
  }
  return {
    transactionId: item.transactionId as string,
    fileExecutionId: item.fileExecutionId as string,
  };
}

function parseListPage(bytes: Uint8Array): ListPage {
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!body || typeof body !== "object" || Array.isArray(body))
      return { items: [], nextPageToken: null, malformed: true };
    const root = body as { items?: unknown; nextPageToken?: unknown };
    if (!Array.isArray(root.items)) return { items: [], nextPageToken: null, malformed: true };
    if (root.nextPageToken !== undefined && typeof root.nextPageToken !== "string")
      return { items: [], nextPageToken: null, malformed: true };
    return {
      items: root.items as TransactionItem[],
      nextPageToken:
        typeof root.nextPageToken === "string" && root.nextPageToken ? root.nextPageToken : null,
      malformed: false,
    };
  } catch {
    return { items: [], nextPageToken: null, malformed: true };
  }
}

function makeListUrl(input: {
  readonly transactionSet: "837" | "277";
  readonly pcn: string;
  readonly from: string;
  readonly to: string;
  readonly pageToken?: string;
}): URL {
  const url = new URL(`${CORE}/transactions`);
  url.searchParams.set("transactionSetId", input.transactionSet);
  url.searchParams.set("direction", input.transactionSet === "837" ? "OUTBOUND" : "INBOUND");
  url.searchParams.set("mode", "test");
  url.searchParams.set("businessIdentifier", input.pcn);
  // BHT03 on the outbound 837I and TRN02 on a 277CA both use X12 element 127.
  url.searchParams.set("elementId", "127");
  url.searchParams.set("from", input.from);
  url.searchParams.set("to", input.to);
  url.searchParams.set("pageSize", "25");
  if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);
  return url;
}

function statusTriplet(
  segment: readonly string[],
  component: string,
): StediStandaloneStatus | null {
  const parts = (segment[1] ?? "").split(component).map((v) => v.trim());
  if (!parts[0] || !parts[1] || !/^[A-Z0-9]{1,3}$/.test(parts[0]) || !/^\d{1,3}$/.test(parts[1]))
    return null;
  return {
    levelCode: null,
    categoryCode: parts[0],
    statusCode: parts[1],
    entityCode: parts[2] || null,
    actionCode: segment[3]?.trim() || null,
  };
}

export function parseStandalone277ca(input: {
  readonly rawX12: string;
  readonly report: Uint8Array;
  readonly transactionId: string;
  readonly claimControlNumber: string;
  readonly expectedPayerId: string;
  readonly expectedServiceDate: string;
  readonly expectedCharge: string;
  readonly expectedProviderNpi: string | null;
}):
  | { readonly kind: "valid"; readonly summary: StediStandaloneAckSummary }
  | {
      readonly kind: "incomplete" | "contradictory";
    } {
  try {
    const { segments, delimiters } = tokenizeInterchange(input.rawX12);
    const isa = segments.find((s) => s[0] === "ISA");
    const sets = segments.filter((s) => s[0] === "ST");
    if (
      isa?.[15] !== "T" ||
      sets.length !== 1 ||
      sets[0]?.[1] !== "277" ||
      sets[0]?.[3] !== "005010X214"
    )
      return { kind: "incomplete" };
    const claimDates = read277caStatusDates(input.rawX12);
    if (claimDates.length !== 1 || claimDates[0]?.claimControlNumber !== input.claimControlNumber)
      return { kind: "incomplete" };
    const rawPayerIds = segments
      .filter((s) => s[0] === "NM1" && s[1] === "PR" && s[8] === "PI")
      .map((s) => s[9]?.trim())
      .filter((v): v is string => Boolean(v));
    const rawProviderNpis = segments
      .filter((s) => s[0] === "NM1" && s[1] === "85" && s[8] === "XX")
      .map((s) => s[9]?.trim())
      .filter((v): v is string => Boolean(v));
    if (
      rawPayerIds.some((id) => id !== input.expectedPayerId) ||
      (input.expectedProviderNpi !== null &&
        rawProviderNpis.length > 0 &&
        rawProviderNpis.some((id) => id !== input.expectedProviderNpi))
    )
      return { kind: "contradictory" };

    let levelCode: string | null = null;
    let claimTrace: string | null = null;
    const receiverStatuses: StediStandaloneStatus[] = [];
    const claimStatuses: StediStandaloneStatus[] = [];
    const rejectionStatuses: StediStandaloneStatus[] = [];
    for (const segment of segments) {
      if (segment[0] === "HL") {
        levelCode = segment[3]?.trim() || null;
        claimTrace = null;
      } else if (segment[0] === "TRN" && segment[1] === "2") {
        claimTrace = segment[2]?.trim() || null;
      } else if (segment[0] === "STC") {
        const status = statusTriplet(segment, delimiters.component);
        if (!status) continue;
        const withLevel = { ...status, levelCode };
        if (["A3", "A4", "A6", "A7", "A8", "A9"].includes(status.categoryCode))
          rejectionStatuses.push(withLevel);
        if (levelCode === "21") receiverStatuses.push(withLevel);
        if (claimTrace === input.claimControlNumber && levelCode === "PT")
          claimStatuses.push(withLevel);
      }
    }

    const rawExpectedReceiver = receiverStatuses.filter(
      (s) => s.categoryCode === "A1" && s.statusCode === "19" && s.entityCode === "AY",
    );
    const rawExpectedClaim = claimStatuses.filter(
      (s) =>
        s.categoryCode === "A1" &&
        s.statusCode === "16" &&
        s.entityCode === "PR" &&
        s.actionCode === "WQ",
    );
    const reportBytes = input.report;
    const reportSha = sha256(reportBytes);
    const report: unknown = JSON.parse(new TextDecoder().decode(reportBytes));
    if (!report || typeof report !== "object" || Array.isArray(report))
      return { kind: "incomplete" };
    const root = report as { meta?: { transactionId?: unknown }; transactions?: unknown };
    if (root.meta?.transactionId !== input.transactionId || !Array.isArray(root.transactions))
      return { kind: "incomplete" };

    const payerIds = new Set<string>();
    const matched: Array<{
      claim: Record<string, unknown>;
      payerId: string | null;
      batch: Record<string, unknown>;
      claimInfos: Record<string, unknown>[];
    }> = [];
    const providerNpis = new Set<string>();
    for (const transaction of root.transactions) {
      if (!transaction || typeof transaction !== "object" || Array.isArray(transaction)) continue;
      const payers = (transaction as { payers?: unknown }).payers;
      if (!Array.isArray(payers)) continue;
      for (const payer of payers) {
        if (!payer || typeof payer !== "object" || Array.isArray(payer)) continue;
        const payerObj = payer as Record<string, unknown>;
        const payerId =
          typeof payerObj.payerIdentification === "string" ? payerObj.payerIdentification : null;
        if (payerId) payerIds.add(payerId);
        const batches = payerObj.claimStatusTransactions;
        if (!Array.isArray(batches)) continue;
        for (const batch of batches) {
          if (!batch || typeof batch !== "object" || Array.isArray(batch)) continue;
          const batchObj = batch as Record<string, unknown>;
          const details = batchObj.claimStatusDetails;
          if (!Array.isArray(details)) continue;
          for (const detail of details) {
            if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
            const detailObj = detail as Record<string, unknown>;
            const serviceProvider = detailObj.serviceProvider;
            if (
              serviceProvider &&
              typeof serviceProvider === "object" &&
              !Array.isArray(serviceProvider)
            ) {
              const npi = (serviceProvider as Record<string, unknown>).npi;
              if (typeof npi === "string" && /^\d{10}$/.test(npi)) providerNpis.add(npi);
            }
            const patients = detailObj.patientClaimStatusDetails;
            if (!Array.isArray(patients)) continue;
            for (const patient of patients) {
              if (!patient || typeof patient !== "object" || Array.isArray(patient)) continue;
              const claims = (patient as Record<string, unknown>).claims;
              if (!Array.isArray(claims)) continue;
              for (const row of claims) {
                if (!row || typeof row !== "object" || Array.isArray(row)) continue;
                const claim = (row as Record<string, unknown>).claimStatus;
                if (!claim || typeof claim !== "object" || Array.isArray(claim)) continue;
                const claimObj = claim as Record<string, unknown>;
                if (claimObj.patientAccountNumber !== input.claimControlNumber) continue;
                const trace = claimObj.referencedTransactionTraceNumber;
                if (trace !== undefined && trace !== input.claimControlNumber)
                  return { kind: "contradictory" };
                const infos = claimObj.informationClaimStatuses;
                matched.push({
                  claim: claimObj,
                  payerId,
                  batch: batchObj,
                  claimInfos: Array.isArray(infos)
                    ? infos.filter((v): v is Record<string, unknown> =>
                        Boolean(v && typeof v === "object" && !Array.isArray(v)),
                      )
                    : [],
                });
              }
            }
          }
        }
      }
    }
    if (matched.length !== 1 || payerIds.size !== 1 || !payerIds.has(input.expectedPayerId))
      return { kind: "incomplete" };
    const selected = matched[0]!;
    const claim = selected.claim;
    const begin =
      typeof claim.claimServiceBeginDate === "string" ? claim.claimServiceBeginDate : null;
    const end = typeof claim.claimServiceEndDate === "string" ? claim.claimServiceEndDate : null;
    const reportInfoStatuses: Array<{ category: string; code: string; entity: string | null }> = [];
    const actionCodes = new Set<string>();
    const reportedCharges = new Set<string>();
    let charge: string | null = null;
    for (const info of selected.claimInfos) {
      const statuses = info.informationStatuses;
      if (Array.isArray(statuses))
        for (const value of statuses) {
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const status = value as Record<string, unknown>;
          if (
            typeof status.healthCareClaimStatusCategoryCode === "string" &&
            typeof status.statusCode === "string"
          )
            reportInfoStatuses.push({
              category: status.healthCareClaimStatusCategoryCode,
              code: status.statusCode,
              entity:
                typeof status.entityIdentifierCode === "string"
                  ? status.entityIdentifierCode
                  : null,
            });
        }
      if (typeof info.statusInformationActionCode === "string")
        actionCodes.add(info.statusInformationActionCode);
      if (typeof info.totalClaimChargeAmount === "string") {
        charge = info.totalClaimChargeAmount;
        reportedCharges.add(info.totalClaimChargeAmount);
      }
    }
    const providerStatuses: Array<{ category: string; code: string }> = [];
    const providerClaimStatuses = selected.batch.providerClaimStatuses;
    if (Array.isArray(providerClaimStatuses))
      for (const group of providerClaimStatuses) {
        if (!group || typeof group !== "object" || Array.isArray(group)) continue;
        const statuses = (group as Record<string, unknown>).providerStatuses;
        if (!Array.isArray(statuses)) continue;
        for (const value of statuses) {
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const row = value as Record<string, unknown>;
          if (
            typeof row.healthCareClaimStatusCategoryCode === "string" &&
            typeof row.statusCode === "string"
          )
            providerStatuses.push({
              category: row.healthCareClaimStatusCategoryCode,
              code: row.statusCode,
            });
        }
      }
    const expectedCompactDate = input.expectedServiceDate.replaceAll("-", "");
    const compactDate = (date: string) => date.replaceAll("-", "");
    const reportRejections = [...providerStatuses, ...reportInfoStatuses].filter((status) =>
      ["A3", "A4", "A6", "A7", "A8", "A9"].includes(status.category),
    );
    if (
      (begin !== null && compactDate(begin) !== expectedCompactDate) ||
      (end !== null && compactDate(end) !== expectedCompactDate) ||
      (charge !== null && Number(charge).toFixed(2) !== Number(input.expectedCharge).toFixed(2)) ||
      rejectionStatuses.length > 0 ||
      reportRejections.length > 0 ||
      rawExpectedReceiver.length !== 1 ||
      rawExpectedClaim.length !== 1 ||
      receiverStatuses.length !== 1 ||
      claimStatuses.length !== 1 ||
      reportInfoStatuses.length !== 1 ||
      reportInfoStatuses[0]?.category !== "A1" ||
      reportInfoStatuses[0]?.code !== "16" ||
      reportInfoStatuses[0]?.entity !== "PR" ||
      providerStatuses.length !== 1 ||
      providerStatuses[0]?.category !== "A1" ||
      providerStatuses[0]?.code !== "19" ||
      actionCodes.size !== 1 ||
      !actionCodes.has("WQ") ||
      (input.expectedProviderNpi !== null &&
        providerNpis.size > 0 &&
        !providerNpis.has(input.expectedProviderNpi)) ||
      (input.expectedProviderNpi !== null &&
        rawProviderNpis.length > 0 &&
        !rawProviderNpis.includes(input.expectedProviderNpi))
    )
      return {
        kind:
          rejectionStatuses.length > 0 || reportRejections.length > 0 || reportedCharges.size > 1
            ? "contradictory"
            : "incomplete",
      };

    const summary: StediStandaloneAckSummary = {
      transactionId: input.transactionId,
      payerIdentifiers: [...payerIds],
      patientAccountNumber: input.claimControlNumber,
      referencedTransactionTraceNumber:
        typeof claim.referencedTransactionTraceNumber === "string"
          ? claim.referencedTransactionTraceNumber
          : null,
      serviceBeginDate: begin,
      serviceEndDate: end,
      totalClaimChargeAmount: charge,
      providerNpis: [...providerNpis],
      receiverStatuses,
      claimStatuses,
      rejectionStatuses,
      reportReceiverStatuses: providerStatuses.map((status) => ({
        categoryCode: status.category,
        statusCode: status.code,
      })),
      reportClaimStatuses: reportInfoStatuses.map((status) => ({
        categoryCode: status.category,
        statusCode: status.code,
        entityCode: status.entity,
      })),
      rawX12Sha256: sha256(asBytes(input.rawX12)),
      reportSha256: reportSha,
    };
    return { kind: "valid", summary };
  } catch {
    return { kind: "incomplete" };
  }
}

/**
 * Bounded read-only reconciliation for the one BIL-CH2-T1-R1 synthetic artifact.
 *
 * The existing higher-level discovery helpers are deliberately not called here: raw-claim discovery
 * scans up to five pages and may download unrelated candidates, while 277 discovery uses the
 * polling endpoint. This authorization permits only two scoped List Transactions pages per type.
 * This path reuses the existing X12 tokenizer and 277 claim-date reader while keeping candidate
 * discovery, document retrieval, and correlation inside that stricter one-off boundary.
 */
export async function reconcileStediTestStandaloneClaim(input: {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly artifactBytes: Uint8Array;
  readonly expectedArtifactSha256: string;
  readonly claimControlNumber: string;
  readonly payerId: string;
  readonly expectedServiceDate: string;
  readonly expectedCharge: string;
  readonly attemptStartedAt: Date;
  readonly acknowledgmentOnly?: boolean;
}): Promise<StediStandaloneReconciliation> {
  const requests: StediStandaloneRequestEvidence[] = [];
  const unresolved = (
    reason: Extract<StediStandaloneReconciliation, { kind: "unresolved" }>["reason"],
    details: Partial<Extract<StediStandaloneReconciliation, { kind: "unresolved" }>> = {},
  ): StediStandaloneReconciliation => ({
    kind: "unresolved",
    reason,
    requestCount: requests.length,
    requests,
    ...details,
  });
  const identity = parsedIdentity(new TextDecoder().decode(input.artifactBytes));
  const artifactSha = sha256(input.artifactBytes);
  if (
    !input.apiKey.trim() ||
    !identity ||
    artifactSha !== input.expectedArtifactSha256 ||
    identity.pcn !== input.claimControlNumber ||
    identity.bht03 !== input.claimControlNumber ||
    identity.payer !== input.payerId ||
    !Number.isFinite(input.attemptStartedAt.getTime()) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.expectedServiceDate) ||
    identity.serviceDates.some((d) => d !== input.expectedServiceDate.replaceAll("-", "")) ||
    Number(identity.amount).toFixed(2) !== Number(input.expectedCharge).toFixed(2)
  )
    return unresolved("invalid_scope");
  const { from, to } = boundedDateWindow(input.attemptStartedAt);
  const fromDate = new Date(from);
  const toDate = new Date(to);

  const get = async (
    url: URL,
    kind: StediStandaloneRequestEvidence["kind"],
    withKey: boolean,
    redirect: NonNullable<RequestInit["redirect"]>,
  ): Promise<{
    readonly response: Response | null;
    readonly bytes: Uint8Array | null;
    readonly unsafe: boolean;
  }> => {
    if (
      requests.length >= MAX_GETS ||
      (!STEDI_HOSTS.has(url.hostname) &&
        !(kind.startsWith("download_") && url.hostname === DOCUMENT_HOST))
    )
      return { response: null, bytes: null, unsafe: true };
    const started = performance.now();
    try {
      const response = await input.fetch(url, {
        method: "GET",
        headers: withKey ? { Authorization: input.apiKey } : undefined,
        redirect,
        signal: AbortSignal.timeout(15_000),
      });
      const bytes =
        response.status === 302 && kind.startsWith("input_")
          ? await boundedBytes(response, 16_384)
          : await boundedBytes(response, MAX_BODY_BYTES);
      requests.push(
        requestEvidence(
          kind,
          url,
          response.status,
          Math.round(performance.now() - started),
          "response",
        ),
      );
      return { response, bytes, unsafe: false };
    } catch {
      requests.push(
        requestEvidence(kind, url, null, Math.round(performance.now() - started), "network_error"),
      );
      return { response: null, bytes: null, unsafe: false };
    }
  };

  const findCandidate = async (
    set: "837" | "277",
  ): Promise<{
    readonly candidate: Candidate | null;
    readonly reason: "ok" | "not_visible" | "ambiguous" | "unavailable" | "malformed" | "budget";
  }> => {
    let token: string | undefined;
    const candidates = new Map<string, Candidate>();
    for (let pageNo = 0; pageNo < MAX_PAGES_PER_TYPE; pageNo += 1) {
      const url = makeListUrl({
        transactionSet: set,
        pcn: input.claimControlNumber,
        from,
        to,
        ...(token ? { pageToken: token } : {}),
      });
      const result = await get(url, set === "837" ? "list_837" : "list_277", true, "error");
      if (!result.response)
        return { candidate: null, reason: requests.length >= MAX_GETS ? "budget" : "unavailable" };
      if (!result.response.ok || !result.bytes) return { candidate: null, reason: "unavailable" };
      const page = parseListPage(result.bytes);
      if (page.malformed) return { candidate: null, reason: "malformed" };
      for (const item of page.items) {
        const candidate = listCandidate(item, {
          direction: set === "837" ? "OUTBOUND" : "INBOUND",
          transactionSet: set,
          identity,
          from: fromDate,
          to: toDate,
        });
        if (candidate)
          candidates.set(`${candidate.transactionId}/${candidate.fileExecutionId}`, candidate);
      }
      if (!page.nextPageToken) break;
      if (pageNo === MAX_PAGES_PER_TYPE - 1) return { candidate: null, reason: "ambiguous" };
      token = page.nextPageToken;
    }
    if (candidates.size === 0) return { candidate: null, reason: "not_visible" };
    if (candidates.size !== 1) return { candidate: null, reason: "ambiguous" };
    return { candidate: [...candidates.values()][0]!, reason: "ok" };
  };

  const retrieveInput = async (
    fileExecutionId: string,
    kind: "837" | "277",
  ): Promise<{
    readonly bytes: Uint8Array | null;
    readonly reason: "ok" | "unavailable" | "unsafe" | "budget";
  }> => {
    const url = new URL(`${CORE}/executions/${fileExecutionId}/input`);
    const inputResult = await get(url, kind === "837" ? "input_837" : "input_277", true, "manual");
    if (!inputResult.response)
      return { bytes: null, reason: requests.length >= MAX_GETS ? "budget" : "unavailable" };
    if (inputResult.response.status === 200 && inputResult.bytes)
      return { bytes: inputResult.bytes, reason: "ok" };
    if (inputResult.response.status !== 302 || !inputResult.bytes)
      return { bytes: null, reason: "unavailable" };
    let location = inputResult.response.headers.get("location");
    if (!location) {
      try {
        const body: unknown = JSON.parse(new TextDecoder().decode(inputResult.bytes));
        if (body && typeof body === "object" && !Array.isArray(body)) {
          const value = (body as { documentDownloadUrl?: unknown }).documentDownloadUrl;
          location = typeof value === "string" ? value : null;
        }
      } catch {
        return { bytes: null, reason: "unavailable" };
      }
    }
    if (!location) return { bytes: null, reason: "unavailable" };
    const documentUrl = isSafeDocumentUrl(location);
    if (!documentUrl) return { bytes: null, reason: "unsafe" };
    const download = await get(
      documentUrl,
      kind === "837" ? "download_837" : "download_277",
      false,
      "error",
    );
    if (!download.response)
      return { bytes: null, reason: requests.length >= MAX_GETS ? "budget" : "unavailable" };
    if (!download.response.ok || !download.bytes) return { bytes: null, reason: "unavailable" };
    return { bytes: download.bytes, reason: "ok" };
  };

  const mapCandidateReason = (
    reason: "not_visible" | "ambiguous" | "unavailable" | "malformed" | "budget",
  ) =>
    reason === "ambiguous"
      ? ("ambiguous_candidates" as const)
      : reason === "budget"
        ? ("request_budget_exhausted" as const)
        : reason === "not_visible"
          ? ("not_visible" as const)
          : reason === "malformed"
            ? ("malformed" as const)
            : ("vendor_unavailable" as const);

  if (input.acknowledgmentOnly === true) {
    const acknowledgment = await findCandidate("277");
    if (acknowledgment.reason !== "ok")
      return unresolved(mapCandidateReason(acknowledgment.reason));
    if (!acknowledgment.candidate) return unresolved("not_visible");
    const raw277Result = await retrieveInput(acknowledgment.candidate.fileExecutionId, "277");
    if (!raw277Result.bytes)
      return unresolved(
        raw277Result.reason === "unsafe"
          ? "unsafe_document_url"
          : raw277Result.reason === "budget"
            ? "request_budget_exhausted"
            : "vendor_unavailable",
        {
          acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
          acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
        },
      );
    const reportUrl = new URL(`${REPORTS}/${acknowledgment.candidate.transactionId}/277`);
    const reportResult = await get(reportUrl, "report_277", true, "error");
    if (!reportResult.response?.ok || !reportResult.bytes)
      return unresolved("vendor_unavailable", {
        acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
        acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
      });
    const parsedAck = parseStandalone277ca({
      rawX12: new TextDecoder().decode(raw277Result.bytes),
      report: reportResult.bytes,
      transactionId: acknowledgment.candidate.transactionId,
      claimControlNumber: input.claimControlNumber,
      expectedPayerId: input.payerId,
      expectedServiceDate: input.expectedServiceDate,
      expectedCharge: input.expectedCharge,
      expectedProviderNpi: identity.providerNpi,
    });
    if (parsedAck.kind !== "valid")
      return unresolved(
        parsedAck.kind === "contradictory"
          ? "acknowledgment_contradiction"
          : "acknowledgment_incomplete",
        {
          acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
          acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
        },
      );
    return {
      kind: "acknowledgment_only",
      disposition: "correlated_test_ack_without_original_input",
      requestCount: requests.length,
      requests,
      acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
      acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
      acknowledgment: parsedAck.summary,
      raw277: raw277Result.bytes,
      report277: reportResult.bytes,
    };
  }

  const original = await findCandidate("837");
  if (original.reason !== "ok") return unresolved(mapCandidateReason(original.reason));
  if (!original.candidate) return unresolved("not_visible");
  const raw837Result = await retrieveInput(original.candidate.fileExecutionId, "837");
  if (!raw837Result.bytes)
    return unresolved(
      raw837Result.reason === "unsafe"
        ? "unsafe_document_url"
        : raw837Result.reason === "budget"
          ? "request_budget_exhausted"
          : "vendor_unavailable",
      {
        originalTransactionId: original.candidate.transactionId,
        originalFileExecutionId: original.candidate.fileExecutionId,
        originalArtifactSha256: artifactSha,
      },
    );
  if (
    sha256(raw837Result.bytes) !== input.expectedArtifactSha256 ||
    !Buffer.from(raw837Result.bytes).equals(Buffer.from(input.artifactBytes))
  )
    return unresolved("artifact_mismatch", {
      originalTransactionId: original.candidate.transactionId,
      originalFileExecutionId: original.candidate.fileExecutionId,
      originalArtifactSha256: sha256(raw837Result.bytes),
    });

  const acknowledgment = await findCandidate("277");
  if (acknowledgment.reason !== "ok")
    return unresolved(mapCandidateReason(acknowledgment.reason), {
      originalTransactionId: original.candidate.transactionId,
      originalFileExecutionId: original.candidate.fileExecutionId,
      originalArtifactSha256: artifactSha,
    });
  if (!acknowledgment.candidate)
    return unresolved("not_visible", {
      originalTransactionId: original.candidate.transactionId,
      originalFileExecutionId: original.candidate.fileExecutionId,
      originalArtifactSha256: artifactSha,
    });
  const raw277Result = await retrieveInput(acknowledgment.candidate.fileExecutionId, "277");
  if (!raw277Result.bytes)
    return unresolved(
      raw277Result.reason === "unsafe"
        ? "unsafe_document_url"
        : raw277Result.reason === "budget"
          ? "request_budget_exhausted"
          : "vendor_unavailable",
      {
        originalTransactionId: original.candidate.transactionId,
        originalFileExecutionId: original.candidate.fileExecutionId,
        originalArtifactSha256: artifactSha,
        acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
        acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
      },
    );
  const reportUrl = new URL(`${REPORTS}/${acknowledgment.candidate.transactionId}/277`);
  const reportResult = await get(reportUrl, "report_277", true, "error");
  if (!reportResult.response?.ok || !reportResult.bytes)
    return unresolved("vendor_unavailable", {
      originalTransactionId: original.candidate.transactionId,
      originalFileExecutionId: original.candidate.fileExecutionId,
      originalArtifactSha256: artifactSha,
      acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
      acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
    });
  const expectedProviderNpi = identity.providerNpi;
  const parsedAck = parseStandalone277ca({
    rawX12: new TextDecoder().decode(raw277Result.bytes),
    report: reportResult.bytes,
    transactionId: acknowledgment.candidate.transactionId,
    claimControlNumber: input.claimControlNumber,
    expectedPayerId: input.payerId,
    expectedServiceDate: input.expectedServiceDate,
    expectedCharge: input.expectedCharge,
    expectedProviderNpi,
  });
  if (parsedAck.kind !== "valid")
    return unresolved(
      parsedAck.kind === "contradictory"
        ? "acknowledgment_contradiction"
        : "acknowledgment_incomplete",
      {
        originalTransactionId: original.candidate.transactionId,
        originalFileExecutionId: original.candidate.fileExecutionId,
        originalArtifactSha256: artifactSha,
        acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
        acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
      },
    );
  return {
    kind: "reconciled",
    disposition: "stedi_test_validation_passed",
    requestCount: requests.length,
    requests,
    originalTransactionId: original.candidate.transactionId,
    originalFileExecutionId: original.candidate.fileExecutionId,
    acknowledgmentTransactionId: acknowledgment.candidate.transactionId,
    acknowledgmentFileExecutionId: acknowledgment.candidate.fileExecutionId,
    originalArtifactSha256: artifactSha,
    acknowledgment: parsedAck.summary,
    raw837: raw837Result.bytes,
    raw277: raw277Result.bytes,
    report277: reportResult.bytes,
  };
}
