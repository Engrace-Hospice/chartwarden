// @chartwarden/billing — the face-to-face hold rules, run on current M6 facts at submit and at send. PURE.
import { f2fCorrectionHold } from "./f2f-correction-hold";
import { type G0679HoldFacts, f2fG0679Hold } from "./f2f-g0679-hold";
import { f2fTelehealthG0679 } from "./f2f-telehealth-g0679";
import type { ValidationContext } from "./types";

export type F2fSendHoldFacts = Omit<G0679HoldFacts, "lines"> & {
  readonly lines: readonly (G0679HoldFacts["lines"][number] &
    Pick<ValidationContext["lines"][number], "revenueCode">)[];
};

export function f2fHoldsSend(facts: F2fSendHoldFacts): boolean {
  // These three rules read only `claim.{tob,serviceFrom,serviceTo}`, `faceToFace` and `lines`.
  const ctx = facts as unknown as ValidationContext;
  return [f2fCorrectionHold, f2fTelehealthG0679, f2fG0679Hold].some(
    (rule) => !rule.check(ctx, {}).passed,
  );
}
