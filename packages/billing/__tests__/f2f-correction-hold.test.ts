// @chartwarden/billing — a face-to-face entered in error holds the claim that would have used it. Pure.
import {
  type FaceToFaceSnapshot,
  createDefaultBillingRegistry,
  f2fCorrectionHold,
} from "@chartwarden/billing";
import { describe, expect, it } from "vitest";
import { passingContext } from "./_fixtures";

const run = (faceToFace: readonly FaceToFaceSnapshot[]) =>
  f2fCorrectionHold.check({ ...passingContext(), faceToFace }, {});

const held: FaceToFaceSnapshot = {
  electionPeriodSequence: 3,
  attested: false,
  encounterDate: null,
  modality: null,
  correctionHold: true,
};

describe("f2f_correction_hold", () => {
  it("fails while a corrected record has no attested replacement", () => {
    expect(run([held])).toMatchObject({ passed: false, severity: "error" });
  });

  it("passes when no record is held", () => {
    expect(run([{ ...held, attested: true, correctionHold: false }]).passed).toBe(true);
    expect(run([]).passed).toBe(true);
  });

  it("is registered, regulatory and not overridable", () => {
    expect(createDefaultBillingRegistry().getRule("f2f_correction_hold")).toBeDefined();
    expect(f2fCorrectionHold.regulatoryRequired).toBe(true);
    expect(f2fCorrectionHold.overrideRoleRequired).toBeUndefined();
  });
});
