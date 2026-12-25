// @chartwarden/billing — rule `f2f_correction_hold` (f2f, error, regulatory, no override). A face-to-face record
// this claim would have used was marked entered in error and no attested record replaces it: the claim is held for
// manual review. Nothing is voided or resubmitted here. PURE: reads ctx only.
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
