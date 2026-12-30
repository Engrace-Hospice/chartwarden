// @chartwarden/billing — rule `f2f_correction_hold` (f2f, error, regulatory, no override). A face-to-face record
// this claim would have used was marked entered in error (or its accepted note changed) and either no attested record stands, or the claim
// still carries the G0679 line that record produced: the claim is held for manual review. Nothing is voided or
// resubmitted here. PURE: reads ctx only.
import { G0679_HCPCS, telehealthSourcesRequiringG0679 } from "./f2f-telehealth-g0679";
import type { Rule } from "./types";
import { fail, pass } from "./types";

const KEY = "f2f_correction_hold";

export const f2fCorrectionHold: Rule = {
  key: KEY,
  version: 1,
  category: "f2f",
  title: "Face-to-face entered in error awaiting replacement",
  description:
    "A face-to-face encounter this claim would have used was entered in error and has no attested replacement. " +
    "The claim is held for manual review.",
  severity: "error",
  regulatoryRequired: true,
  defaultParameters: {},
  check: (ctx) => {
    // A void cancels what was billed; holding it would only delay returning the payment.
    if (ctx.claim.tob === "818") return pass(KEY, "error", "A void claim reports nothing to hold.");
    const held = ctx.faceToFace.filter((f) => f.correctionHold === true);
    const required = new Set(
      telehealthSourcesRequiringG0679(ctx.faceToFace, ctx.claim).map((s) => s.encounterDate),
    );
    const corrected = new Set(ctx.faceToFace.flatMap((f) => f.correctedTelehealthDates ?? []));
    const stale = ctx.lines.find(
      (l) =>
        l.hcpcs === G0679_HCPCS && corrected.has(l.serviceDate) && !required.has(l.serviceDate),
    );
    if (held.length === 0 && stale)
      return fail(
        KEY,
        "error",
        "The claim reports a telehealth face-to-face that was entered in error or needs accepting again.",
        {
          summary: "Re-assemble the claim so the line for the corrected encounter is removed.",
          blameTarget: "claim_line",
          fixAction: "edit_claim",
        },
        { serviceDate: stale.serviceDate },
      );
    if (held.length === 0)
      return pass(KEY, "error", "No face-to-face record on this claim is awaiting correction.");
    return fail(
      KEY,
      "error",
      `${held.length} face-to-face record(s) were entered in error or need accepting again.`,
      {
        summary:
          "Review the claim by hand; attest the replacement face-to-face, or accept the changed note again (M6).",
        blameTarget: "election_period",
        fixAction: "edit_in_m6",
      },
      { heldPeriodCount: held.length, firstHeldPeriod: held[0]?.electionPeriodSequence ?? -1 },
    );
  },
};
