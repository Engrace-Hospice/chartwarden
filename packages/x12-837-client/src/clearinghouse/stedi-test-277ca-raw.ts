import { createHash } from "node:crypto";
import { read277caStatusDates } from "../acks/ack-dates";
import { tokenizeInterchange } from "../eligibility/x12-envelope";

export interface StediRaw277Status {
  readonly levelCode: string;
  readonly categoryCode: string;
  readonly statusCode: string;
  readonly entityCode: string | null;
  readonly actionCode: string | null;
  readonly amount: string | null;
}

export interface StediRaw277Summary {
  readonly patientControlNumber: string;
  readonly payerIdentifiers: readonly string[];
  readonly providerNpis: readonly string[];
  readonly receiverStatuses: readonly StediRaw277Status[];
  readonly claimStatuses: readonly StediRaw277Status[];
  readonly rejectionStatuses: readonly StediRaw277Status[];
  readonly serviceDates: readonly string[];
  readonly acknowledgmentEffectiveDate: string | null;
  readonly rawSha256: string;
  readonly testMode: true;
  readonly financialAdjudication: false;
}

export type StediRaw277ParseResult =
  | { readonly kind: "valid"; readonly summary: StediRaw277Summary }
  | { readonly kind: "incomplete" | "contradictory" };

const REJECTION = new Set(["A3", "A4", "A6", "A7", "A8", "A9"]);

/** Parse a retrieved 277CA X12 document without requiring a JSON report. */
export function parseStediTest277caRaw(input: {
  readonly rawX12: string;
  readonly claimControlNumber: string;
  readonly expectedPayerId: string;
  readonly expectedServiceDate: string;
  readonly expectedCharge: string;
  readonly expectedProviderNpi: string | null;
}): StediRaw277ParseResult {
  try {
    const { segments, delimiters } = tokenizeInterchange(input.rawX12);
    const isaRows = segments.filter((segment) => segment[0] === "ISA");
    const stRows = segments.filter((segment) => segment[0] === "ST");
    if (
      isaRows.length !== 1 ||
      isaRows[0]?.[15] !== "T" ||
      stRows.length !== 1 ||
      stRows[0]?.[1] !== "277" ||
      stRows[0]?.[3] !== "005010X214"
    )
      return { kind: "incomplete" };

    const dates = read277caStatusDates(input.rawX12);
    if (
      dates.length !== 1 ||
      dates[0]?.claimControlNumber !== input.claimControlNumber ||
      dates[0]?.statusCategoryCode !== "A1"
    )
      return { kind: "incomplete" };

    const payerIdentifiers = [
      ...new Set(
        segments
          .filter((segment) => segment[0] === "NM1" && segment[1] === "PR" && segment[8] === "PI")
          .map((segment) => segment[9]?.trim())
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    const providerNpis = [
      ...new Set(
        segments
          .filter((segment) => segment[0] === "NM1" && segment[1] === "85" && segment[8] === "XX")
          .map((segment) => segment[9]?.trim())
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    if (payerIdentifiers.length !== 1 || payerIdentifiers[0] !== input.expectedPayerId)
      return { kind: "contradictory" };
    if (
      providerNpis.some((npi) => !/^\d{10}$/.test(npi)) ||
      (input.expectedProviderNpi !== null &&
        providerNpis.length > 0 &&
        (providerNpis.length !== 1 || providerNpis[0] !== input.expectedProviderNpi))
    )
      return { kind: "contradictory" };

    let levelCode = "";
    let trace: string | null = null;
    const receiverStatuses: StediRaw277Status[] = [];
    const claimStatuses: StediRaw277Status[] = [];
    const rejectionStatuses: StediRaw277Status[] = [];
    for (const segment of segments) {
      if (segment[0] === "HL") {
        levelCode = segment[3]?.trim() ?? "";
        trace = null;
      } else if (segment[0] === "TRN" && segment[1] === "2") {
        trace = segment[2]?.trim() || null;
      } else if (segment[0] === "STC") {
        const triplet = (segment[1] ?? "").split(delimiters.component).map((part) => part.trim());
        const [categoryCode, statusCode, entity] = triplet;
        if (!categoryCode || !statusCode || !/^\d{1,3}$/.test(statusCode)) continue;
        const amountValue = segment[4]?.trim() || null;
        const status: StediRaw277Status = {
          levelCode,
          categoryCode,
          statusCode,
          entityCode: entity || null,
          actionCode: segment[3]?.trim() || null,
          amount: amountValue,
        };
        if (REJECTION.has(categoryCode)) rejectionStatuses.push(status);
        if (levelCode === "21") receiverStatuses.push(status);
        if (levelCode === "PT" && trace === input.claimControlNumber) claimStatuses.push(status);
      }
    }
    const receiverMatch = receiverStatuses.filter(
      (status) =>
        status.categoryCode === "A1" && status.statusCode === "19" && status.entityCode === "AY",
    );
    const claimMatch = claimStatuses.filter(
      (status) =>
        status.categoryCode === "A1" &&
        status.statusCode === "16" &&
        status.entityCode === "PR" &&
        status.actionCode === "WQ",
    );
    const compactDate = input.expectedServiceDate.replaceAll("-", "");
    const serviceDates = segments
      .filter((segment) => segment[0] === "DTP" && segment[1] === "472")
      .flatMap((segment) => (segment[3] ?? "").split("-"))
      .map((date) => date.trim())
      .filter(Boolean);
    const statusAmounts = [...receiverStatuses, ...claimStatuses]
      .map((status) => status.amount)
      .filter((amount): amount is string => amount !== null);
    const badAmounts = statusAmounts.some(
      (amount) =>
        !/^\d{1,12}(?:\.\d{1,2})?$/.test(amount) ||
        Number(amount).toFixed(2) !== Number(input.expectedCharge).toFixed(2),
    );
    if (
      rejectionStatuses.length > 0 ||
      receiverMatch.length !== 1 ||
      claimMatch.length !== 1 ||
      claimStatuses.length !== 1 ||
      (serviceDates.length > 0 && serviceDates.some((date) => date !== compactDate)) ||
      badAmounts
    )
      return {
        kind: rejectionStatuses.length > 0 || badAmounts ? "contradictory" : "incomplete",
      };

    return {
      kind: "valid",
      summary: {
        patientControlNumber: input.claimControlNumber,
        payerIdentifiers,
        providerNpis,
        receiverStatuses,
        claimStatuses,
        rejectionStatuses,
        serviceDates,
        acknowledgmentEffectiveDate: dates[0]?.statusEffectiveDate ?? null,
        rawSha256: createHash("sha256").update(input.rawX12, "utf8").digest("hex"),
        testMode: true,
        financialAdjudication: false,
      },
    };
  } catch {
    return { kind: "incomplete" };
  }
}
