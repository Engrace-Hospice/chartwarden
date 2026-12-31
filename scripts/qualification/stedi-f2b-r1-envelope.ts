import { tokenizeInterchange } from "@chartwarden/x12-837-client";

export interface Stedi277EnvelopeInspection {
  readonly kind:
    | "complete_interchange"
    | "incomplete_or_inconsistent"
    | "unparseable"
    | "not_retrieved";
  readonly segmentCounts: {
    readonly ISA: number;
    readonly IEA: number;
    readonly GS: number;
    readonly GE: number;
    readonly ST: number;
    readonly SE: number;
  } | null;
  readonly controlIdentifiersMatch: {
    readonly interchange: boolean;
    readonly functionalGroup: boolean;
    readonly transactionSet: boolean;
  } | null;
  readonly declaredCountsMatch: {
    readonly interchangeGroups: boolean;
    readonly groupTransactions: boolean;
    readonly transactionSegments: boolean;
  } | null;
  readonly transactionSegmentCount: number | null;
}

function declaredCount(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : null;
}

/** Separately checks complete X12 envelope boundaries and declared control/count matches. */
export function inspectStedi277Envelope(rawX12: string): Stedi277EnvelopeInspection {
  try {
    const { segments } = tokenizeInterchange(rawX12);
    const rows = (id: string) =>
      segments.flatMap((segment, index) => (segment[0] === id ? [{ segment, index }] : []));
    const isa = rows("ISA");
    const iea = rows("IEA");
    const gs = rows("GS");
    const ge = rows("GE");
    const st = rows("ST");
    const se = rows("SE");
    const counts = {
      ISA: isa.length,
      IEA: iea.length,
      GS: gs.length,
      GE: ge.length,
      ST: st.length,
      SE: se.length,
    };
    if (
      isa.length !== 1 ||
      iea.length !== 1 ||
      gs.length !== 1 ||
      ge.length !== 1 ||
      st.length !== 1 ||
      se.length !== 1
    )
      return {
        kind: "incomplete_or_inconsistent",
        segmentCounts: counts,
        controlIdentifiersMatch: null,
        declaredCountsMatch: null,
        transactionSegmentCount: null,
      };

    const isaRow = isa[0]!;
    const ieaRow = iea[0]!;
    const gsRow = gs[0]!;
    const geRow = ge[0]!;
    const stRow = st[0]!;
    const seRow = se[0]!;
    const ordered =
      isaRow.index < gsRow.index &&
      gsRow.index < stRow.index &&
      stRow.index < seRow.index &&
      seRow.index < geRow.index &&
      geRow.index < ieaRow.index;
    const controlIdentifiersMatch = {
      interchange: isaRow.segment[13] === ieaRow.segment[2],
      functionalGroup: gsRow.segment[6] === geRow.segment[2],
      transactionSet: stRow.segment[2] === seRow.segment[2],
    };
    const transactionSegmentCount = seRow.index - stRow.index + 1;
    const declaredCountsMatch = {
      interchangeGroups: declaredCount(ieaRow.segment[1]) === gs.length,
      groupTransactions: declaredCount(geRow.segment[1]) === st.length,
      transactionSegments: declaredCount(seRow.segment[1]) === transactionSegmentCount,
    };
    const complete =
      ordered &&
      Object.values(controlIdentifiersMatch).every(Boolean) &&
      Object.values(declaredCountsMatch).every(Boolean);
    return {
      kind: complete ? "complete_interchange" : "incomplete_or_inconsistent",
      segmentCounts: counts,
      controlIdentifiersMatch,
      declaredCountsMatch,
      transactionSegmentCount,
    };
  } catch {
    return {
      kind: "unparseable",
      segmentCounts: null,
      controlIdentifiersMatch: null,
      declaredCountsMatch: null,
      transactionSegmentCount: null,
    };
  }
}
