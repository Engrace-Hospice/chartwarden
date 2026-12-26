// @chartwarden/billing — rule `f2f_correction_hold` (f2f, error, regulatory, no override). A face-to-face record
// this claim would have used was marked entered in error and either no attested record replaces it, or the claim
// still carries the G0679 line that record produced: the claim is held for manual review. Nothing is voided or
// resubmitted here. PURE: reads ctx only.
import { G0679_HCPCS, telehealthF2fDatesRequiringG0679 } from "./f2f-telehealth-g0679";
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
    const held = ctx.faceToFace.filter((f) => f.correctionHold === true);
    const required = new Set(telehealthF2fDatesRequiringG0679(ctx.faceToFace, ctx.claim));
    const corrected = new Set(ctx.faceToFace.flatMap((f) => f.correctedTelehealthDates ?? []));
    const stale = ctx.lines.find(
      (l) =>
        l.hcpcs === G0679_HCPCS && corrected.has(l.serviceDate) && !required.has(l.serviceDate),
    );
    if (held.length === 0 && stale)
      return fail(
        KEY,
        "error",
        "The claim reports a telehealth face-to-face that was entered in error.",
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
      `${held.length} face-to-face record(s) were entered in error and are not yet replaced.`,
      {
        summary:
          "Review the claim by hand; record and attest the replacement face-to-face encounter (M6).",
        blameTarget: "election_period",
        fixAction: "edit_in_m6",
      },
      { heldPeriodCount: held.length, firstHeldPeriod: held[0]?.electionPeriodSequence ?? -1 },
    );
  },
};
