// @chartwarden/billing — FY2027 CR 14495: the `f2f_telehealth_g0679` rule, the pure G0679 source derivation claim
// assembly uses, and the `f2f_g0679_hold` rule (docs/research/FY2027_HOSPICE_COP_RESEARCH.md §4). Pure; no DB,
// no clock.
import type {
  ClaimLineSnapshot,
  FaceToFaceSnapshot,
  RuleResult,
  ValidationContext,
} from "@chartwarden/billing";
import {
  G0679_BILLING_CONFIRMED,
  G0679_EFFECTIVE_FROM,
  G0679_HCPCS,
  G0679_REVENUE_CODE,
  G0679_UNITS_PER_ENCOUNTER,
  G0679_UNIT_CHARGE_CENTS,
  createDefaultBillingRegistry,
  f2fG0679Hold,
  f2fHoldsSend,
  f2fTelehealthG0679,
  g0679HoldReasons,
  levelOfCareCoherence,
  telehealthSourcesRequiringG0679,
} from "@chartwarden/billing";
import { describe, expect, it } from "vitest";
import { passingContext } from "./_fixtures";

const SPAN_2027 = { serviceFrom: "2027-01-01", serviceTo: "2027-01-31" } as const;

type Source = FaceToFaceSnapshot["telehealthSources"][number];

function source(overrides: Partial<Source> = {}): Source {
  return {
    faceToFaceId: "f2f-1",
    encounterDate: "2027-01-20",
    status: "attested",
    supersededByInPerson: false,
    ...overrides,
  };
}

function f2f(...telehealthSources: readonly Source[]): FaceToFaceSnapshot {
  return {
    electionPeriodSequence: 3,
    attested: true,
    encounterDate: "2027-01-20",
    modality: "telehealth",
    telehealthSources,
  };
}

function g0679Line(overrides: Partial<ClaimLineSnapshot> = {}): ClaimLineSnapshot {
  return {
    claimLineId: "line-g0679",
    serviceDate: "2027-01-20",
    revenueCode: G0679_REVENUE_CODE,
    qCode: "Q5001",
    levelOfCare: "routine_home_care",
    hcpcs: G0679_HCPCS,
    modifiers: [],
    unitCount: G0679_UNITS_PER_ENCOUNTER,
    unitRateCents: G0679_UNIT_CHARGE_CENTS,
    lineChargeCents: G0679_UNITS_PER_ENCOUNTER * G0679_UNIT_CHARGE_CENTS,
    icdPointerPositions: [1],
    backingEncounterIds: [],
    sourceFaceToFaceId: "f2f-1",
    ...overrides,
  };
}

/** A January-2027 claim with one per-diem line, the given F2F facts and any extra lines. */
function ctx2027(
  faceToFace: readonly FaceToFaceSnapshot[],
  extraLines: readonly ClaimLineSnapshot[] = [],
  tob: ValidationContext["claim"]["tob"] = "813",
): ValidationContext {
  const base = passingContext();
  return {
    ...base,
    claim: { ...base.claim, ...SPAN_2027, tob },
    lines: [{ ...base.lines[0]!, serviceDate: "2027-01-15" }, ...extraLines],
    levelOfCarePeriods: [{ ...base.levelOfCarePeriods[0]!, to: "2027-12-31" }],
    faceToFace,
  };
}

function run(c: ValidationContext): RuleResult {
  return f2fTelehealthG0679.check(c, f2fTelehealthG0679.defaultParameters ?? {});
}

describe("telehealthSourcesRequiringG0679 — which encounters need a G0679 line", () => {
  const ids = (
    sources: readonly Source[],
    span: { serviceFrom: string; serviceTo: string } = SPAN_2027,
  ) => telehealthSourcesRequiringG0679([f2f(...sources)], span).map((s) => s.faceToFaceId);

  it("returns only attested records, one each, in date order", () => {
    expect(
      ids([
        source({ faceToFaceId: "b", encounterDate: "2027-01-31" }),
        source({ faceToFaceId: "a", encounterDate: "2027-01-01" }),
        source({ faceToFaceId: "done", status: "completed" }),
        source({ faceToFaceId: "wrong", status: "entered_in_error" }),
      ]),
    ).toEqual(["a", "b"]);
  });

  it("ignores dates before 2027-01-01 or outside the claim span", () => {
    const span = { serviceFrom: "2026-12-01", serviceTo: "2027-01-31" };
    expect(
      ids(
        [
          source({ faceToFaceId: "early", encounterDate: "2026-12-31" }),
          source({ faceToFaceId: "first", encounterDate: G0679_EFFECTIVE_FROM }),
          source({ faceToFaceId: "late", encounterDate: "2027-02-01" }),
        ],
        span,
      ),
    ).toEqual(["first"]);
  });
});

describe("f2f_telehealth_g0679 rule", () => {
  it("is a regulatory error rule that no role can override", () => {
    const rule = createDefaultBillingRegistry().getRule("f2f_telehealth_g0679");
    expect(rule?.severity).toBe("error");
    expect(rule?.regulatoryRequired).toBe(true);
    expect(rule?.overrideRoleRequired).toBeUndefined();
  });

  it("passes when no telehealth encounter is in the span and no G0679 line is present", () => {
    expect(run(ctx2027([f2f()])).passed).toBe(true);
  });

  it("passes when the telehealth encounter carries its dated G0679/0657 line", () => {
    expect(run(ctx2027([f2f(source())], [g0679Line()])).passed).toBe(true);
  });

  it("fails when an attested telehealth encounter has no G0679 line", () => {
    const r = run(ctx2027([f2f(source())]));
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });

  it("fails when the line is dated differently or names another record", () => {
    const facts = [f2f(source())];
    expect(run(ctx2027(facts, [g0679Line({ serviceDate: "2027-01-21" })])).passed).toBe(false);
    expect(run(ctx2027(facts, [g0679Line({ sourceFaceToFaceId: "other" })])).passed).toBe(false);
  });

  it("fails when G0679 is reported on a revenue code other than 0657 (BR 14495.3)", () => {
    expect(run(ctx2027([], [g0679Line({ revenueCode: "0651" })])).passed).toBe(false);
  });

  it("fails when G0679 is dated before 2027-01-01 (BR 14495.1)", () => {
    const base = passingContext();
    const c: ValidationContext = {
      ...base,
      lines: [...base.lines, g0679Line({ serviceDate: "2026-03-20" })],
    };
    expect(run(c).passed).toBe(false);
  });

  it("fails when G0679 is on a TOB other than 81X/82X (BR 14495.2)", () => {
    const tob = "331" as unknown as ValidationContext["claim"]["tob"];
    expect(run(ctx2027([f2f(source())], [g0679Line()], tob)).passed).toBe(false);
  });
});

describe("f2f_g0679_hold — every source ends as a line or a named hold", () => {
  const reasons = (
    sources: readonly Source[],
    lines: readonly ClaimLineSnapshot[] = [g0679Line()],
  ) => g0679HoldReasons(ctx2027([f2f(...sources)], lines));

  it("bills one unit at one cent", () => {
    expect([G0679_UNITS_PER_ENCOUNTER, G0679_UNIT_CHARGE_CENTS]).toEqual([1, 1]);
  });

  it("holds an attested, sourced encounter while the switch is off and releases it when on", () => {
    const facts = ctx2027([f2f(source())], [g0679Line()]);
    expect(G0679_BILLING_CONFIRMED).toBe(false);
    expect(g0679HoldReasons(facts)).toEqual(["billing_not_released"]);
    expect(f2fG0679Hold.check(facts, {}).passed).toBe(false);
    expect(f2fHoldsSend(facts)).toBe(true);
    expect(g0679HoldReasons(facts, true)).toEqual([]);
  });

  it("does not hold a claim with no telehealth encounter and no G0679 line, or a void", () => {
    expect(reasons([], [])).toEqual([]);
    expect(g0679HoldReasons(ctx2027([f2f(source())], [g0679Line()], "818"))).toEqual([]);
  });

  it("names a completed encounter that is not attested", () => {
    expect(reasons([source({ status: "completed" })], [])).toContain("encounter_not_attested");
  });

  it("names two encounters on one date", () => {
    expect(reasons([source(), source({ faceToFaceId: "f2f-2", status: "completed" })])).toContain(
      "two_encounters_one_date",
    );
  });

  it("names an encounter superseded by an attested in-person one", () => {
    const held = reasons([source({ status: "completed", supersededByInPerson: true })], []);
    expect(held).toContain("superseded_by_in_person");
    expect(held).not.toContain("encounter_not_attested");
  });

  it("names a line whose record was entered in error, even with a same-date replacement", () => {
    expect(
      reasons([source({ status: "entered_in_error" }), source({ faceToFaceId: "replacement" })]),
    ).toContain("line_source_not_attested");
  });

  it("names a G0679 line assembled without a source", () => {
    expect(reasons([source()], [g0679Line({ sourceFaceToFaceId: null })])).toContain(
      "line_without_source",
    );
  });

  it("names two lines that report the same record", () => {
    expect(reasons([source()], [g0679Line(), g0679Line({ claimLineId: "line-2" })])).toContain(
      "two_lines_one_source",
    );
  });

  it("is registered, regulatory and not overridable", () => {
    expect(createDefaultBillingRegistry().getRule("f2f_g0679_hold")).toBeDefined();
    expect(f2fG0679Hold.regulatoryRequired).toBe(true);
    expect(f2fG0679Hold.overrideRoleRequired).toBeUndefined();
  });

  it("holds the send on the same facts, and leaves a claim without telehealth alone", () => {
    expect(f2fHoldsSend(ctx2027([f2f(source())], [g0679Line({ sourceFaceToFaceId: null })]))).toBe(
      true,
    );
    expect(f2fHoldsSend(ctx2027([]))).toBe(false);
  });
});

describe("level_of_care_coherence leaves the G0679 line to f2f_telehealth_g0679", () => {
  it("a G0679 line on revenue code 0657 is not a per-diem revenue-code defect", () => {
    const c = ctx2027([f2f(source())], [g0679Line()]);
    const r = levelOfCareCoherence.check(c, levelOfCareCoherence.defaultParameters ?? {});
    expect(r.passed).toBe(true);
  });
});
