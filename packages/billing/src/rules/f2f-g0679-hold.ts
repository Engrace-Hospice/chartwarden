// @chartwarden/billing — rule `f2f_g0679_hold` (f2f, error, regulatory, no override): every telehealth
// face-to-face source of a claim ends as a G0679 line or as a named hold, and the WHOLE claim is held while any
// hold applies. Nothing is voided or resubmitted. PURE: reads ctx only.
import { G0679_HCPCS, telehealthSourcesInSpan } from "./f2f-telehealth-g0679";
import type { Rule, TelehealthF2fSource, ValidationContext } from "./types";
import { fail, pass } from "./types";

const KEY = "f2f_g0679_hold";

/**
 * The release switch for G0679 submission: while it is off, every claim that needs a G0679 line is held.
 * Turning it on is a separate reviewed code change and an owner step.
 */
export const G0679_BILLING_CONFIRMED: boolean = false;

export type G0679HoldReason =
  | "billing_not_released"
  | "encounter_not_attested"
  | "two_encounters_one_date"
  | "superseded_by_in_person"
  | "line_source_not_attested"
  | "line_without_source"
  | "two_lines_one_source";

export interface G0679HoldFacts {
  readonly claim: Pick<ValidationContext["claim"], "tob" | "serviceFrom" | "serviceTo">;
  readonly faceToFace: ValidationContext["faceToFace"];
  readonly lines: readonly Pick<
    ValidationContext["lines"][number],
    "hcpcs" | "serviceDate" | "sourceFaceToFaceId"
  >[];
}

/** A completed or attested encounter: one that took place. */
const tookPlace = (s: TelehealthF2fSource): boolean =>
  s.status === "completed" || s.status === "attested";

/** `released` is passed only by tests; every production caller takes the switch. */
export function g0679HoldReasons(
  facts: G0679HoldFacts,
  released: boolean = G0679_BILLING_CONFIRMED,
): readonly G0679HoldReason[] {
  // A void cancels what was billed; holding it would only delay returning the payment.
  if (facts.claim.tob === "818") return [];
  const sources = telehealthSourcesInSpan(facts.faceToFace, facts.claim).filter(tookPlace);
  const lines = facts.lines.filter((l) => l.hcpcs === G0679_HCPCS);
  if (sources.length === 0 && lines.length === 0) return [];
  const attested = new Map(
    sources.filter((s) => s.status === "attested").map((s) => [s.faceToFaceId, s.encounterDate]),
  );
  const sourced = lines.flatMap((l) => (l.sourceFaceToFaceId ? [l.sourceFaceToFaceId] : []));
  const holds: readonly (readonly [G0679HoldReason, boolean])[] = [
    ["billing_not_released", !released],
    [
      "encounter_not_attested",
      sources.some((s) => s.status === "completed" && !s.supersededByInPerson),
    ],
    ["two_encounters_one_date", new Set(sources.map((s) => s.encounterDate)).size < sources.length],
    ["superseded_by_in_person", sources.some((s) => s.supersededByInPerson)],
    [
      "line_source_not_attested",
      lines.some(
        (l) => !!l.sourceFaceToFaceId && attested.get(l.sourceFaceToFaceId) !== l.serviceDate,
      ),
    ],
    ["line_without_source", lines.some((l) => !l.sourceFaceToFaceId)],
    ["two_lines_one_source", new Set(sourced).size < sourced.length],
  ];
  return holds.filter(([, applies]) => applies).map(([reason]) => reason);
}

export const f2fG0679Hold: Rule = {
  key: KEY,
  version: 1,
  category: "f2f",
  title: "Telehealth face-to-face claim held",
  description:
    "A claim with a telehealth face-to-face (G0679, CR 14495) is held while G0679 submission is not released, or " +
    "while an encounter or its line needs review.",
  severity: "error",
  regulatoryRequired: true,
  defaultParameters: {},
  check: (ctx) => {
    const reasons = g0679HoldReasons(ctx);
    if (reasons.length === 0)
      return pass(KEY, "error", "No telehealth face-to-face on this claim needs review.");
    return fail(
      KEY,
      "error",
      `The claim is held for telehealth face-to-face review: ${reasons.join(", ")}.`,
      {
        summary:
          "Review the telehealth face-to-face records in M6 and re-assemble the claim. No role can override this hold.",
        blameTarget: "claim_line",
        fixAction: "edit_claim",
      },
      { reasonCount: reasons.length, reasons: reasons.join(",") },
    );
  },
};
