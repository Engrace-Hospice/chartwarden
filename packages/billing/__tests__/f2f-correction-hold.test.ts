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
  telehealthSources: [],
  correctionHold: true,
};

describe("f2f_correction_hold", () => {
  it("fails while a corrected record has no attested replacement", () => {
    expect(run([held])).toMatchObject({ passed: false, severity: "error" });
  });

  it("never holds a void claim", () => {
    const context = passingContext();
    const voided = { ...context, claim: { ...context.claim, tob: "818" as const } };
    expect(f2fCorrectionHold.check({ ...voided, faceToFace: [held] }, {}).passed).toBe(true);
  });

  it("passes when no record is held", () => {
    expect(run([{ ...held, attested: true, correctionHold: false }]).passed).toBe(true);
    expect(run([]).passed).toBe(true);
  });

  it("holds a claim that still carries the corrected telehealth encounter's G0679 line", () => {
    const replaced: FaceToFaceSnapshot = {
      electionPeriodSequence: 3,
      attested: true,
      encounterDate: "2027-02-10",
      modality: "in_person",
      telehealthSources: [],
      correctedTelehealthDates: ["2027-02-03"],
    };
    const context = passingContext();
    const line = { ...context.lines[0]!, hcpcs: "G0679", serviceDate: "2027-02-03" };
    const check = (lines: typeof context.lines) =>
      f2fCorrectionHold.check({ ...context, lines, faceToFace: [replaced] }, {});

    expect(check([line]).passed).toBe(false);
    expect(check(context.lines).passed).toBe(true); // re-assembled without it
  });

  it("is registered, regulatory and not overridable", () => {
    expect(createDefaultBillingRegistry().getRule("f2f_correction_hold")).toBeDefined();
    expect(f2fCorrectionHold.regulatoryRequired).toBe(true);
    expect(f2fCorrectionHold.overrideRoleRequired).toBeUndefined();
  });
});
