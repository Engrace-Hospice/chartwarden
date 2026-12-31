/**
 * Internal M24 replacement preparation for the currently supported R&B-only shape.
 * This module contains no database access or payer-adjustment policy. The caller supplies the
 * authoritative L1 classification and the predecessor's ownership rows from one transaction.
 */

export interface ReplacementSourceDay {
  readonly id: string;
  readonly serviceDate: string;
  readonly status: "pending" | "billable" | "billed" | "excluded" | "voided";
  readonly locOfDay: string;
  readonly locPeriodIdSnapshot: string;
  readonly perDiemCentsSnapshot: number;
  readonly locationId: string | null;
  readonly medicaidClaimLineId: string | null;
  readonly version: number;
}

export interface ReplacementStoredLine {
  readonly id: string;
  readonly lineNumber: number;
  readonly serviceDate: string;
  readonly revenueCode: string;
  readonly qCode: string;
  readonly levelOfCare: string;
  readonly units: number;
  readonly rateAtAssemblyCents: number;
  readonly chargesCents: number;
  readonly isRb: boolean;
  readonly rbDayId: string | null;
  readonly locPeriodId: string;
  readonly locationId: string | null;
  readonly medicaidClaimId: string;
  readonly providerEntityId: string;
  readonly organizationId: string;
}

export interface ReconstructedReplacementLine {
  readonly lineNumber: number;
  readonly serviceDate: string;
  readonly revenueCode: "0658";
  readonly qCode: "Q5003";
  readonly levelOfCare: "NF_RB";
  readonly units: 1;
  readonly rateAtAssemblyCents: number;
  readonly chargesCents: number;
  readonly isRb: true;
  readonly rbDayId: string;
  readonly locPeriodId: string;
  readonly locationId: string | null;
}

export interface ReplacementLineDifference {
  readonly rbDayId: string;
  readonly fields: readonly string[];
}

export interface ReplacementReconstructionPlan {
  readonly proposedLines: readonly ReconstructedReplacementLine[];
  readonly retainedDays: readonly string[];
  readonly removedDays: readonly string[];
  readonly addedDays: readonly string[];
  readonly unresolvedDates: readonly string[];
  readonly changedLines: readonly ReplacementLineDifference[];
  readonly ownershipConsistent: boolean;
  readonly daySetUnchanged: boolean;
}

/** Rebuild a line from the current authoritative R&B day snapshot without changing day ownership. */
export function planRbReplacementLines(input: {
  readonly predecessorId: string;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly storedLines: readonly ReplacementStoredLine[];
  readonly dayRows: readonly ReplacementSourceDay[];
  readonly expectedEligibleDates: readonly string[];
}): ReplacementReconstructionPlan {
  const linesByDay = new Map<string, ReplacementStoredLine>();
  const lineIds = new Set(input.storedLines.map((line) => line.id));
  let ownershipConsistent = input.storedLines.length > 0;

  for (const line of input.storedLines) {
    if (
      !line.isRb ||
      !line.rbDayId ||
      line.medicaidClaimId !== input.predecessorId ||
      line.organizationId !== input.organizationId ||
      line.providerEntityId !== input.providerEntityId ||
      linesByDay.has(line.rbDayId)
    ) {
      ownershipConsistent = false;
      continue;
    }
    linesByDay.set(line.rbDayId, line);
  }

  const dayById = new Map<string, ReplacementSourceDay>();
  const ownerDayByDate = new Map<string, ReplacementSourceDay>();
  for (const row of input.dayRows) {
    dayById.set(row.id, row);
    if (
      row.medicaidClaimLineId !== null &&
      lineIds.has(row.medicaidClaimLineId) &&
      row.status !== "billed"
    ) {
      ownershipConsistent = false;
    }
    if (
      row.status === "billed" &&
      row.medicaidClaimLineId !== null &&
      lineIds.has(row.medicaidClaimLineId) &&
      !linesByDay.has(row.id)
    ) {
      ownershipConsistent = false;
    }
    if (row.status === "billed" && row.medicaidClaimLineId !== null && linesByDay.has(row.id)) {
      if (ownerDayByDate.has(row.serviceDate)) ownershipConsistent = false;
      ownerDayByDate.set(row.serviceDate, row);
      if (row.medicaidClaimLineId !== linesByDay.get(row.id)?.id) ownershipConsistent = false;
    }
  }

  for (const [dayId, line] of linesByDay) {
    const row = dayById.get(dayId);
    if (row?.status !== "billed" || row.medicaidClaimLineId !== line.id) {
      ownershipConsistent = false;
    }
  }

  const expected = new Set(input.expectedEligibleDates);
  const ownedDates = new Set([...ownerDayByDate.keys()]);
  const retainedDays = [...expected].filter((date) => ownedDates.has(date)).sort();
  const removedDays = [...ownedDates].filter((date) => !expected.has(date)).sort();
  const addedDays = [...expected].filter((date) => !ownedDates.has(date)).sort();
  const proposedLines: ReconstructedReplacementLine[] = [];
  const unresolvedDates: string[] = [];
  const changedLines: ReplacementLineDifference[] = [];

  for (const date of [...expected].sort()) {
    const row = input.dayRows.find((candidate) => candidate.serviceDate === date);
    if (!row) continue;
    if (
      (row.status !== "billable" && row.status !== "billed") ||
      !Number.isSafeInteger(row.perDiemCentsSnapshot) ||
      row.perDiemCentsSnapshot <= 0
    ) {
      unresolvedDates.push(date);
      continue;
    }
    const proposed: ReconstructedReplacementLine = {
      lineNumber: proposedLines.length + 1,
      serviceDate: date,
      revenueCode: "0658",
      qCode: "Q5003",
      levelOfCare: "NF_RB",
      units: 1,
      rateAtAssemblyCents: row.perDiemCentsSnapshot,
      chargesCents: row.perDiemCentsSnapshot,
      isRb: true,
      rbDayId: row.id,
      locPeriodId: row.locPeriodIdSnapshot,
      locationId: row.locationId,
    };
    proposedLines.push(proposed);

    const prior = linesByDay.get(row.id);
    if (!prior) continue;
    const fields: string[] = [];
    if (prior.serviceDate !== proposed.serviceDate) fields.push("serviceDate");
    if (prior.revenueCode !== proposed.revenueCode) fields.push("revenueCode");
    if (prior.qCode !== proposed.qCode) fields.push("qCode");
    if (prior.levelOfCare !== proposed.levelOfCare) fields.push("levelOfCare");
    if (prior.units !== proposed.units) fields.push("units");
    if (prior.rateAtAssemblyCents !== proposed.rateAtAssemblyCents) fields.push("rate");
    if (prior.chargesCents !== proposed.chargesCents) fields.push("charges");
    if (prior.locPeriodId !== proposed.locPeriodId) fields.push("levelOfCarePeriod");
    if (prior.locationId !== proposed.locationId) fields.push("location");
    if (fields.length > 0) changedLines.push({ rbDayId: row.id, fields });
  }

  return {
    proposedLines,
    retainedDays,
    removedDays,
    addedDays,
    unresolvedDates,
    changedLines,
    ownershipConsistent,
    daySetUnchanged: removedDays.length === 0 && addedDays.length === 0,
  };
}
