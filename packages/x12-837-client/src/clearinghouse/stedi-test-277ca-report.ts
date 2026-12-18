import { createHash } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REJECTION_CATEGORIES = new Set(["A3", "A4", "A6", "A7", "A8", "A9"]);

export interface Stedi277ReportStatus {
  readonly categoryCode: string;
  readonly statusCode: string;
  readonly entityCode: string | null;
  readonly actionCode: string | null;
}

export interface Stedi277ReportSummary {
  readonly transactionId: string;
  readonly payerIdentifiers: readonly string[];
  readonly patientAccountNumber: string;
  readonly referencedTransactionTraceNumber: string | null;
  readonly serviceBeginDate: string | null;
  readonly serviceEndDate: string | null;
  readonly totalClaimChargeAmount: string | null;
  readonly providerNpis: readonly string[];
  readonly providerStatuses: readonly Stedi277ReportStatus[];
  readonly claimStatuses: readonly Stedi277ReportStatus[];
  readonly rejectionStatuses: readonly Stedi277ReportStatus[];
  readonly reportSha256: string;
  readonly disposition: "stedi_test_validation_passed";
  readonly financialAdjudication: false;
}

export type Stedi277ReportParseResult =
  | { readonly kind: "valid"; readonly summary: Stedi277ReportSummary }
  | { readonly kind: "incomplete" | "contradictory" };

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function rows(value: unknown): JsonObject[] {
  return Array.isArray(value)
    ? value.map(object).filter((row): row is JsonObject => row !== null)
    : [];
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeDate(value: string): string | null {
  const compact = value.replaceAll("-", "");
  if (!/^\d{8}$/.test(compact)) return null;
  const year = Number(compact.slice(0, 4));
  const month = Number(compact.slice(4, 6));
  const day = Number(compact.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return compact;
}

function normalizeAmount(value: string): string | null {
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

function statusFrom(
  value: JsonObject,
  actionCode: string | null = null,
): Stedi277ReportStatus | null {
  const categoryCode = optionalString(value.healthCareClaimStatusCategoryCode);
  const statusCode = optionalString(value.statusCode);
  if (
    !categoryCode ||
    !statusCode ||
    !/^[A-Z0-9]{1,3}$/.test(categoryCode) ||
    !/^\d{1,3}$/.test(statusCode)
  )
    return null;
  return {
    categoryCode,
    statusCode,
    entityCode: optionalString(value.entityIdentifierCode),
    actionCode,
  };
}

/** Parse Stedi's structured report independently of raw 277CA availability. */
export function parseStediTest277caReport(input: {
  readonly reportBytes: Uint8Array;
  readonly transactionId: string;
  readonly claimControlNumber: string;
  readonly expectedPayerId: string;
  readonly expectedServiceDate: string;
  readonly expectedCharge: string;
  readonly expectedProviderNpi: string | null;
}): Stedi277ReportParseResult {
  if (
    !UUID.test(input.transactionId) ||
    !input.claimControlNumber ||
    !input.expectedPayerId ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.expectedServiceDate) ||
    !normalizeAmount(input.expectedCharge)
  )
    return { kind: "incomplete" };

  try {
    const root = object(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.reportBytes)),
    );
    if (!root || object(root.meta)?.transactionId !== input.transactionId)
      return { kind: "incomplete" };
    const transactions = rows(root.transactions);
    if (transactions.length === 0) return { kind: "incomplete" };

    const payerIds = new Set<string>();
    const matched: Array<{
      readonly claim: JsonObject;
      readonly payerId: string | null;
      readonly informationRows: JsonObject[];
    }> = [];
    const providerStatuses: Stedi277ReportStatus[] = [];
    const allStatuses: Stedi277ReportStatus[] = [];
    const providerNpis = new Set<string>();

    for (const transaction of transactions) {
      for (const payer of rows(transaction.payers)) {
        const payerId = optionalString(payer.payerIdentification);
        if (payer.payerIdentification !== undefined && payerId === null)
          return { kind: "incomplete" };
        if (payerId) payerIds.add(payerId);
        for (const batch of rows(payer.claimStatusTransactions)) {
          for (const group of rows(batch.providerClaimStatuses)) {
            for (const rawStatus of rows(group.providerStatuses)) {
              const status = statusFrom(rawStatus);
              if (status) {
                providerStatuses.push(status);
                allStatuses.push(status);
              }
            }
          }
          for (const detail of rows(batch.claimStatusDetails)) {
            const npi = optionalString(object(detail.serviceProvider)?.npi);
            if (npi) {
              if (!/^\d{10}$/.test(npi)) return { kind: "contradictory" };
              providerNpis.add(npi);
            }
            for (const patient of rows(detail.patientClaimStatusDetails)) {
              for (const row of rows(patient.claims)) {
                const claim = object(row.claimStatus);
                if (!claim || claim.patientAccountNumber !== input.claimControlNumber) continue;
                const trace = optionalString(claim.referencedTransactionTraceNumber);
                if (trace && trace !== input.claimControlNumber) return { kind: "contradictory" };
                const informationRows = rows(claim.informationClaimStatuses);
                for (const info of informationRows) {
                  for (const rawStatus of rows(info.informationStatuses)) {
                    const status = statusFrom(
                      rawStatus,
                      optionalString(info.statusInformationActionCode),
                    );
                    if (status) allStatuses.push(status);
                  }
                }
                matched.push({ claim, payerId, informationRows });
              }
            }
          }
        }
      }
    }

    if (matched.length !== 1) return { kind: "incomplete" };
    if (payerIds.size > 1 || [...payerIds].some((payerId) => payerId !== input.expectedPayerId))
      return { kind: "contradictory" };
    const selected = matched[0]!;
    if (selected.payerId !== null && selected.payerId !== input.expectedPayerId)
      return { kind: "contradictory" };
    if (
      input.expectedProviderNpi !== null &&
      providerNpis.size > 0 &&
      (providerNpis.size !== 1 || !providerNpis.has(input.expectedProviderNpi))
    )
      return { kind: "contradictory" };

    const beginRaw = optionalString(selected.claim.claimServiceBeginDate);
    const endRaw = optionalString(selected.claim.claimServiceEndDate);
    const begin = beginRaw === null ? null : normalizeDate(beginRaw);
    const end = endRaw === null ? null : normalizeDate(endRaw);
    if ((beginRaw !== null && begin === null) || (endRaw !== null && end === null))
      return { kind: "contradictory" };
    const expectedDay = input.expectedServiceDate.replaceAll("-", "");
    if ((begin !== null && begin !== expectedDay) || (end !== null && end !== expectedDay))
      return { kind: "contradictory" };

    const claimStatuses: Stedi277ReportStatus[] = [];
    const amounts = new Set<string>();
    for (const info of selected.informationRows) {
      const action = optionalString(info.statusInformationActionCode);
      const amount = optionalString(info.totalClaimChargeAmount);
      if (amount !== null) {
        const normalized = normalizeAmount(amount);
        if (normalized === null) return { kind: "contradictory" };
        amounts.add(normalized);
      }
      for (const rawStatus of rows(info.informationStatuses)) {
        const status = statusFrom(rawStatus, action);
        if (status) claimStatuses.push(status);
      }
    }
    const expectedAmount = normalizeAmount(input.expectedCharge)!;
    if (amounts.size > 1 || (amounts.size === 1 && !amounts.has(expectedAmount)))
      return { kind: "contradictory" };

    const rejectionStatuses = allStatuses.filter((status) =>
      REJECTION_CATEGORIES.has(status.categoryCode),
    );
    if (rejectionStatuses.length > 0) return { kind: "contradictory" };

    const receiverStatus = providerStatuses.filter(
      (status) =>
        status.categoryCode === "A1" && status.statusCode === "19" && status.entityCode === "AY",
    );
    const claimStatus = claimStatuses.filter(
      (status) =>
        status.categoryCode === "A1" &&
        status.statusCode === "16" &&
        status.entityCode === "PR" &&
        status.actionCode === "WQ",
    );
    if (
      providerStatuses.length !== 1 ||
      receiverStatus.length !== 1 ||
      claimStatus.length !== 1 ||
      claimStatuses.length !== 1
    )
      return { kind: "incomplete" };

    return {
      kind: "valid",
      summary: {
        transactionId: input.transactionId,
        payerIdentifiers: [...payerIds],
        patientAccountNumber: input.claimControlNumber,
        referencedTransactionTraceNumber: optionalString(
          selected.claim.referencedTransactionTraceNumber,
        ),
        serviceBeginDate: begin,
        serviceEndDate: end,
        totalClaimChargeAmount: amounts.size === 1 ? [...amounts][0]! : null,
        providerNpis: [...providerNpis],
        providerStatuses,
        claimStatuses,
        rejectionStatuses,
        reportSha256: createHash("sha256").update(input.reportBytes).digest("hex"),
        disposition: "stedi_test_validation_passed",
        financialAdjudication: false,
      },
    };
  } catch {
    return { kind: "incomplete" };
  }
}
