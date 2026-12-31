import type { Rule, RuleResult, ValidationContext } from "@chartwarden/billing";
import {
  aggregateCapProjection,
  bereavementDischargeLegitimacy,
  ctiSignedPerPeriod,
  duplicateBillingCheck,
  electionPeriodActive,
  eligibilityCheckFreshness30d,
  evvBracketCoherence,
  f2fAttestedForRecert,
  f2fTelehealthG0679,
  icd10Sequencing,
  ipuCapProjection,
  levelOfCareCoherence,
  modifierCodesValid,
  noeTimeliness5d,
  patientEligibilityPartAActive,
  perDiemClassCodingCorrect,
  physicianCredentialsActive,
  placeOfServiceConsistency,
  siaCalculationCorrect,
  tobAndDatesConsistency,
} from "@chartwarden/billing";
// @chartwarden/billing — M23 §4.5 / §11.A the 20 platform-default validation rules pure-domain unit tests.
// For EACH rule: a passing `ValidationContext` (predicate holds) and a failing one (predicate fails), with
// the rule object's published METADATA asserted (severity + regulatoryRequired + overrideRoleRequired) so
// the §2.3 blocking-failure roll-up and the §4.5 worklist grouping stay grounded. Plus the cross-cutting
// scenarios the task calls out: the D5 regulatory-floor rules, the D9 EVV three-resolution gate, the D8
// cap-rule deny-stub degrade, and the D15 medicare-primary scope.
//
// PURE DOMAIN only — each rule.check(ctx, params) is a synchronous pure predicate; tests inject plain data.
// No DB, no Fastify, no clock; no PHI (D13). Money is integer cents.
import { describe, expect, it } from "vitest";
import { passingContext } from "./_fixtures";

/** Evaluate a rule against `ctx` using its declared default parameters (the engine merge with no overlay). */
function run(rule: Rule, ctx: ValidationContext): RuleResult {
  return rule.check(ctx, rule.defaultParameters ?? {});
}
function isSkip(r: RuleResult): boolean {
  return r.annotations?.skipReason !== undefined;
}

// ── per-rule published metadata (severity / regulatory / override role) ──────────────────────────────────

interface ExpectedMeta {
  readonly key: string;
  readonly severity: "error" | "warn" | "info";
  readonly regulatoryRequired: boolean;
  readonly overrideRoleRequired: string | undefined;
}

const RULE_META: ReadonlyArray<readonly [Rule, ExpectedMeta]> = [
  [
    patientEligibilityPartAActive,
    {
      key: "patient_eligibility_part_a_active",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    eligibilityCheckFreshness30d,
    {
      key: "eligibility_check_freshness_30d",
      severity: "warn",
      regulatoryRequired: false,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    electionPeriodActive,
    {
      key: "election_period_active",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "medical_director",
    },
  ],
  [
    ctiSignedPerPeriod,
    {
      key: "cti_signed_per_period",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "medical_director",
    },
  ],
  [
    f2fAttestedForRecert,
    {
      key: "f2f_attested_for_recert",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "medical_director",
    },
  ],
  [
    levelOfCareCoherence,
    {
      key: "level_of_care_coherence",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    perDiemClassCodingCorrect,
    {
      key: "per_diem_class_coding_correct",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    siaCalculationCorrect,
    {
      key: "sia_calculation_correct",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    icd10Sequencing,
    {
      key: "icd10_sequencing",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "medical_director",
    },
  ],
  [
    physicianCredentialsActive,
    {
      key: "physician_credentials_active",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    noeTimeliness5d,
    {
      key: "noe_timeliness_5d",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "compliance_officer",
    },
  ],
  [
    tobAndDatesConsistency,
    {
      key: "tob_and_dates_consistency",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    duplicateBillingCheck,
    {
      key: "duplicate_billing_check",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    placeOfServiceConsistency,
    {
      key: "place_of_service_consistency",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    aggregateCapProjection,
    {
      key: "aggregate_cap_projection",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "compliance_officer",
    },
  ],
  [
    ipuCapProjection,
    {
      key: "ipu_cap_projection",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "compliance_officer",
    },
  ],
  [
    bereavementDischargeLegitimacy,
    {
      key: "bereavement_discharge_legitimacy",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    modifierCodesValid,
    {
      key: "modifier_codes_valid",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: "billing_manager",
    },
  ],
  [
    f2fTelehealthG0679,
    {
      key: "f2f_telehealth_g0679",
      severity: "error",
      regulatoryRequired: true,
      overrideRoleRequired: undefined, // P0-03: no role can override the G0679 line or its holds.
    },
  ],
  [
    evvBracketCoherence,
    {
      key: "evv_bracket_coherence",
      severity: "error",
      // ADR-0008: Medicare EVV is operational — never a regulatory floor (2026-08-14 compliance fix).
      regulatoryRequired: false,
      overrideRoleRequired: "compliance_officer",
    },
  ],
];

describe("rule metadata (§4.5)", () => {
  for (const [rule, meta] of RULE_META) {
    it(`${meta.key} carries the declared severity / regulatory / override metadata`, () => {
      expect(rule.key).toBe(meta.key);
      expect(rule.severity).toBe(meta.severity);
      expect(rule.regulatoryRequired).toBe(meta.regulatoryRequired);
      expect(rule.overrideRoleRequired).toBe(meta.overrideRoleRequired);
      expect(rule.version).toBeGreaterThanOrEqual(1);
      expect(typeof rule.title).toBe("string");
      expect(rule.title.length).toBeGreaterThan(0);
    });
  }

  it("exactly two default rules are NON-regulatory (eligibility freshness warn + the ADR-0008 operational EVV rule)", () => {
    const nonReg = RULE_META.filter(([, m]) => !m.regulatoryRequired).map(([, m]) => m.key);
    expect(nonReg.sort()).toEqual(["eligibility_check_freshness_30d", "evv_bracket_coherence"]);
  });
});

// ── per-rule pass + fail ─────────────────────────────────────────────────────────────────────────────

describe("patient_eligibility_part_a_active", () => {
  it("passes when eligibility is active_part_a", () => {
    const r = run(patientEligibilityPartAActive, passingContext());
    expect(r.passed).toBe(true);
    expect(isSkip(r)).toBe(false);
  });
  it("BLOCKS (fail, error) when Part A is inactive", () => {
    const ctx = passingContext();
    const r = run(patientEligibilityPartAActive, {
      ...ctx,
      eligibility: { ...ctx.eligibility!, outcome: "inactive_part_a" },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("SKIPs (deny-stub) when the eligibility seam is unbound", () => {
    const ctx = passingContext();
    const r = run(patientEligibilityPartAActive, {
      ...ctx,
      eligibility: null,
      seams: { ...ctx.seams, eligibilityBound: false },
    });
    expect(isSkip(r)).toBe(true);
    expect(r.passed).toBe(true);
    expect(r.annotations?.skipReason).toBe("seam_not_bound");
  });
  it("fails CLOSED (error) on an indeterminate check", () => {
    const ctx = passingContext();
    const r = run(patientEligibilityPartAActive, {
      ...ctx,
      eligibility: { ...ctx.eligibility!, outcome: "indeterminate" },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
});

describe("eligibility_check_freshness_30d (non-regulatory, warn)", () => {
  it("passes when the check is within 30 days", () => {
    expect(run(eligibilityCheckFreshness30d, passingContext()).passed).toBe(true);
  });
  it("warns (fail at warn severity) when the check is stale", () => {
    const ctx = passingContext();
    const r = run(eligibilityCheckFreshness30d, {
      ...ctx,
      eligibility: { ...ctx.eligibility!, ageDays: 45 },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("warn");
  });
});

describe("election_period_active (D5 regulatory)", () => {
  it("passes when an active period covers every service date", () => {
    expect(run(electionPeriodActive, passingContext()).passed).toBe(true);
  });
  it("fails when no election period exists", () => {
    const r = run(electionPeriodActive, { ...passingContext(), electionPeriods: [] });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("fails when a service date falls after the revocation date", () => {
    const ctx = passingContext();
    const r = run(electionPeriodActive, {
      ...ctx,
      electionPeriods: [
        {
          sequence: 1,
          effectiveFrom: "2026-02-01",
          effectiveTo: null,
          revoked: true,
          revocationDate: "2026-03-10",
        },
      ],
    });
    expect(r.passed).toBe(false); // the 2026-03-15 line + 2026-03-31 service_to are past revocation
  });
});

describe("cti_signed_per_period (D5 regulatory)", () => {
  it("passes with a signed CTI for every overlapping period", () => {
    expect(run(ctiSignedPerPeriod, passingContext()).passed).toBe(true);
  });
  it("fails when the CTI is unsigned", () => {
    const ctx = passingContext();
    const r = run(ctiSignedPerPeriod, {
      ...ctx,
      certifications: [{ ...ctx.certifications[0]!, ctiSigned: false }],
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("fails when the attending co-sign is required but missing", () => {
    const ctx = passingContext();
    const r = run(ctiSignedPerPeriod, {
      ...ctx,
      certifications: [
        { ...ctx.certifications[0]!, attendingCosignRequired: true, attendingCosigned: false },
      ],
    });
    expect(r.passed).toBe(false);
  });
});

describe("f2f_attested_for_recert (D5 regulatory)", () => {
  it("passes when no recertification period (seq >= 3) is in range", () => {
    expect(run(f2fAttestedForRecert, passingContext()).passed).toBe(true);
  });
  it("fails when a recert period lacks a face-to-face attestation", () => {
    const ctx = passingContext();
    const r = run(f2fAttestedForRecert, {
      ...ctx,
      electionPeriods: [
        {
          sequence: 3,
          effectiveFrom: "2026-02-01",
          effectiveTo: null,
          revoked: false,
          revocationDate: null,
        },
      ],
      faceToFace: [],
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("passes when the recert period HAS an attested face-to-face", () => {
    const ctx = passingContext();
    const r = run(f2fAttestedForRecert, {
      ...ctx,
      electionPeriods: [
        {
          sequence: 3,
          effectiveFrom: "2026-02-01",
          effectiveTo: null,
          revoked: false,
          revocationDate: null,
        },
      ],
      faceToFace: [
        {
          electionPeriodSequence: 3,
          attested: true,
          encounterDate: "2026-01-20",
          modality: null,
          telehealthSources: [],
        },
      ],
    });
    expect(r.passed).toBe(true);
  });

  describe("death within 2 days of a documented-exception new admission (MBPM ch. 9 §20.1(5)(d))", () => {
    const withDeath = (deathDate: string | null, documented: boolean) => {
      const ctx = passingContext();
      return run(f2fAttestedForRecert, {
        ...ctx,
        claim: { ...ctx.claim, deathDate },
        electionPeriods: [
          {
            sequence: 3,
            effectiveFrom: "2026-02-01",
            effectiveTo: null,
            revoked: false,
            revocationDate: null,
            f2fExceptionDocumented: documented,
          },
        ],
        faceToFace: [],
      });
    };
    it("deems the F2F complete when the patient dies on day 0, +1 or +2", () => {
      for (const d of ["2026-02-01", "2026-02-02", "2026-02-03"]) {
        const r = withDeath(d, true);
        expect(r.passed).toBe(true);
        expect(r.message).toMatch(/deemed complete/);
      }
    });
    it("a death on day +3 is not within the 2 days", () => {
      expect(withDeath("2026-02-04", true).passed).toBe(false);
    });
    it("needs the documented exception — a death alone does not excuse the F2F", () => {
      expect(withDeath("2026-02-02", false).passed).toBe(false);
    });
    it("a documented exception without a death still needs the F2F", () => {
      expect(withDeath(null, true).passed).toBe(false);
    });
  });
});

describe("level_of_care_coherence", () => {
  it("passes when the line LOC/revenue cohere with the LOC period", () => {
    expect(run(levelOfCareCoherence, passingContext()).passed).toBe(true);
  });
  it("fails on a revenue-code mismatch", () => {
    const ctx = passingContext();
    const r = run(levelOfCareCoherence, {
      ...ctx,
      lines: [{ ...ctx.lines[0]!, revenueCode: "9999" }],
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("fails when CHC has fewer than 8 documented hours", () => {
    const ctx = passingContext();
    const r = run(levelOfCareCoherence, {
      ...ctx,
      lines: [{ ...ctx.lines[0]!, levelOfCare: "continuous_home_care", revenueCode: "0652" }],
      levelOfCarePeriods: [
        {
          levelOfCare: "continuous_home_care",
          from: "2026-02-01",
          to: "2026-12-31",
          chcDocumentedHours: 4,
          gipAdmissionCriteriaDocumented: null,
        },
      ],
    });
    expect(r.passed).toBe(false);
  });
  it("does not demand the level-of-care revenue code on a visit line (0551/G0299 rides the covering period)", () => {
    const ctx = passingContext();
    const visit = {
      ...ctx.lines[0]!,
      claimLineId: "line-visit",
      revenueCode: "0551",
      hcpcs: "G0299",
      unitCount: 3,
      unitRateCents: 0,
      lineChargeCents: 0,
    };
    expect(run(levelOfCareCoherence, { ...ctx, lines: [...ctx.lines, visit] }).passed).toBe(true);
  });
  it("still holds a visit line to the level of care of the period covering its date", () => {
    const ctx = passingContext();
    const visit = {
      ...ctx.lines[0]!,
      claimLineId: "line-visit",
      revenueCode: "0551",
      hcpcs: "G0299",
      levelOfCare: "general_inpatient_care" as const,
    };
    expect(run(levelOfCareCoherence, { ...ctx, lines: [visit] }).passed).toBe(false);
  });
});

describe("per_diem_class_coding_correct", () => {
  it("passes on a structurally coherent HIPPS snapshot", () => {
    expect(run(perDiemClassCodingCorrect, passingContext()).passed).toBe(true);
  });
  it("SKIPs (not_applicable) when no HIPPS derivation is present", () => {
    const r = run(perDiemClassCodingCorrect, { ...passingContext(), perDiemClass: null });
    expect(isSkip(r)).toBe(true);
    expect(r.annotations?.skipReason).toBe("not_applicable");
  });
  it("fails when the HIPPS code is the wrong length", () => {
    const ctx = passingContext();
    const r = run(perDiemClassCodingCorrect, {
      ...ctx,
      perDiemClass: { ...ctx.perDiemClass!, perDiemClassCode: "AB" },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("fails when an RHC segment carries no day-bucket", () => {
    const ctx = passingContext();
    const r = run(perDiemClassCodingCorrect, {
      ...ctx,
      perDiemClass: {
        ...ctx.perDiemClass!,
        segments: [{ ...ctx.perDiemClass!.segments[0]!, rhcDayBucket: "n/a" }],
      },
    });
    expect(r.passed).toBe(false);
  });
});

describe("sia_calculation_correct (v2: units, rate, cap, window, status, and what the lines carry)", () => {
  const DEATH = "2026-03-31";
  const HOURLY = 7_192; // FY2027 national CHC hourly, $71.92
  const siaLine = (over: Record<string, unknown> = {}) => ({
    claimLineId: "sia-line-1",
    serviceDate: "2026-03-30",
    revenueCode: "0551",
    qCode: null,
    levelOfCare: "routine_home_care" as const,
    hcpcs: "G0299",
    modifiers: [] as string[],
    unitCount: 4,
    unitRateCents: 0,
    lineChargeCents: 0,
    icdPointerPositions: [1],
    backingEncounterIds: ["e1"],
    ...over,
  });
  /** A death-claim context with one SIA-coded RN line (4 units) and a matching SIA snapshot. */
  function siaContext(
    over: {
      /** `null` = the engine counted nothing, so the claim carries no SIA snapshot at all. */
      sia?: Record<string, unknown> | null;
      lines?: unknown[];
      claim?: Record<string, unknown>;
    } = {},
  ) {
    const ctx = passingContext();
    return {
      ...ctx,
      claim: {
        ...ctx.claim,
        deathDate: DEATH,
        dischargeClaimCodes: {
          patientStatus: "40" as const,
          conditionCodes: [],
          occurrenceCodes: [],
          unresolved: null,
        },
        ...over.claim,
      },
      lines: [...ctx.lines, ...((over.lines ?? [siaLine()]) as typeof ctx.lines)],
      // M8 hands the rule lowercase disciplines; the old rule compared uppercase and failed EVERY real claim.
      signedEncounters: [
        {
          encounterId: "e1",
          serviceDate: "2026-03-30",
          discipline: "rn",
          signed: true,
          cosignRequired: false,
          cosigned: false,
          durationMinutes: 60,
        },
      ],
      sia:
        over.sia === null
          ? null
          : {
              present: true,
              qualifyingVisitCount: 1,
              paidUnits: 4,
              chcHourlyRateCents: HOURLY,
              window: { from: "2026-03-25", to: DEATH },
              days: [{ date: "2026-03-30", paidUnits: 4 }],
              amountCents: 7_192, // 4 units = 1 hour x $71.92
              doubleCounted: false,
              ...over.sia,
            },
    };
  }

  /** The first defect the rule reported — each failing case must fail for ITS reason, not just fail. */
  const defectOf = (r: ReturnType<typeof run>) =>
    String(r.annotations?.observed?.firstDefect ?? "");

  it("SKIPs (not_applicable) when no SIA is present", () => {
    expect(isSkip(run(siaCalculationCorrect, passingContext()))).toBe(true);
  });
  it("passes a real-shaped claim: lowercase M8 disciplines, amount = units x hourly / 4, units backed by the lines", () => {
    const r = run(siaCalculationCorrect, siaContext());
    expect(r.passed).toBe(true);
  });
  it("fails when the amount is not paidUnits x CHC hourly / 4", () => {
    const r = run(siaCalculationCorrect, siaContext({ sia: { amountCents: 7_193 } }));
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
    expect(defectOf(r)).toMatch(/amount/);
  });
  it("fails when a day carries more than 16 payable units", () => {
    const r = run(
      siaCalculationCorrect,
      siaContext({
        sia: { paidUnits: 17, amountCents: 30_566, days: [{ date: "2026-03-30", paidUnits: 17 }] },
        lines: [siaLine({ unitCount: 17 })],
      }),
    );
    expect(r.passed).toBe(false);
    expect(defectOf(r)).toMatch(/more than 16 units/);
  });
  it("fails when the counted units exceed what the claim's visit lines carry (the MAC pays from the lines)", () => {
    const r = run(
      siaCalculationCorrect,
      siaContext({
        sia: { paidUnits: 8, amountCents: 14_384, days: [{ date: "2026-03-30", paidUnits: 8 }] },
      }),
    );
    expect(r.passed).toBe(false);
    expect(defectOf(r)).toMatch(/visit lines carry only 4/);
  });
  it("fails when the discharge status is not a death status (40/41/42)", () => {
    const r = run(
      siaCalculationCorrect,
      siaContext({
        claim: {
          dischargeClaimCodes: {
            patientStatus: "30",
            conditionCodes: [],
            occurrenceCodes: [],
            unresolved: null,
          },
        },
      }),
    );
    expect(r.passed).toBe(false);
    expect(defectOf(r)).toMatch(/death status/);
  });
  it("fails when the date of death is missing or after the claim's service-to date", () => {
    const missing = run(siaCalculationCorrect, siaContext({ claim: { deathDate: null } }));
    const after = run(siaCalculationCorrect, siaContext({ claim: { deathDate: "2026-04-02" } }));
    expect(missing.passed).toBe(false);
    expect(defectOf(missing)).toMatch(/no date of death/);
    expect(after.passed).toBe(false);
    expect(defectOf(after)).toMatch(/after the claim's service-to date/);
  });
  it("fails when counted units sit outside the last-7-days window", () => {
    const r = run(
      siaCalculationCorrect,
      siaContext({ sia: { days: [{ date: "2026-03-20", paidUnits: 4 }] } }),
    );
    expect(r.passed).toBe(false);
    expect(defectOf(r)).toMatch(/outside the last 7 days/);
  });
  it("fails when the SIA is double-counted", () => {
    const r = run(siaCalculationCorrect, siaContext({ sia: { doubleCounted: true } }));
    expect(r.passed).toBe(false);
    expect(defectOf(r)).toMatch(/double-counted/);
  });

  describe("two-way: the MAC pays the add-on from the lines, so lines the engine did not count are a defect too", () => {
    it("fails a death claim with NO SIA snapshot whose in-person RN line the engine did not count (a telephonic / unconfirmed visit billed as in person)", () => {
      const r = run(siaCalculationCorrect, siaContext({ sia: null }));
      expect(r.passed).toBe(false);
      expect(defectOf(r)).toMatch(/carry 4 SIA-eligible unit\(s\).*only 0 qualify/);
    });
    it("fails when the lines carry more SIA units than the engine counted", () => {
      const r = run(siaCalculationCorrect, siaContext({ lines: [siaLine({ unitCount: 8 })] }));
      expect(r.passed).toBe(false);
      expect(defectOf(r)).toMatch(/carry 8 SIA-eligible unit\(s\).*only 4 qualify/);
    });
    it("derives the window from the claim's date of death, not from the snapshot", () => {
      const r = run(
        siaCalculationCorrect,
        siaContext({ sia: { window: { from: "2026-03-18", to: DEATH } } }),
      );
      expect(r.passed).toBe(false);
      expect(defectOf(r)).toMatch(/not the last 7 days of life/);
    });
    it("SKIPs a death claim with no snapshot and no SIA-coded line", () => {
      expect(isSkip(run(siaCalculationCorrect, siaContext({ sia: null, lines: [] })))).toBe(true);
    });
    it("SKIPs a claim that is not a death claim, whatever its lines carry (an interim month)", () => {
      const r = run(siaCalculationCorrect, siaContext({ sia: null, claim: { deathDate: null } }));
      expect(isSkip(r)).toBe(true);
    });
    it("ignores lines Medicare would not price as SIA: an MSW 0569 line, a PM-modified line, a non-RHC day", () => {
      const notSia = [
        siaLine({ revenueCode: "0569", hcpcs: "G0155" }),
        siaLine({ modifiers: ["PM"] }),
        siaLine({ levelOfCare: "general_inpatient" }),
      ];
      expect(isSkip(run(siaCalculationCorrect, siaContext({ sia: null, lines: notSia })))).toBe(
        true,
      );
    });
  });
});

describe("icd10_sequencing", () => {
  it("passes with terminal-first, billable codes", () => {
    expect(run(icd10Sequencing, passingContext()).passed).toBe(true);
  });
  it("SKIPs when terminology (M38) is unbound", () => {
    const ctx = passingContext();
    const r = run(icd10Sequencing, { ...ctx, seams: { ...ctx.seams, terminologyBound: false } });
    expect(isSkip(r)).toBe(true);
    expect(r.annotations?.skipReason).toBe("seam_not_bound");
  });
  it("fails when the principal diagnosis is not terminal", () => {
    const ctx = passingContext();
    const r = run(icd10Sequencing, {
      ...ctx,
      claim: {
        ...ctx.claim,
        icd10Sequence: [{ position: 1, code: "G30.9", relationship: "related" }],
      },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("F-214: HOLDS (error) when a diagnosis was withheld pending Part 2 consent, even if the rest is valid; message carries no code", () => {
    const ctx = passingContext();
    const r = run(icd10Sequencing, {
      ...ctx,
      claim: { ...ctx.claim, diagnosesWithheldForConsent: 2 },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
    expect(r.message).toContain("defect");
    expect(JSON.stringify(r)).not.toContain("G30.9");
    expect(JSON.stringify(r.annotations?.observed)).toContain(
      "withheld pending 42 CFR Part 2 consent",
    );
  });
  it("F-214: a withheld TERMINAL fails with its own reason and never promotes a related diagnosis", () => {
    const ctx = passingContext();
    const r = run(icd10Sequencing, {
      ...ctx,
      claim: {
        ...ctx.claim,
        icd10Sequence: [{ position: 1, code: "G30.9", relationship: "related" }],
        diagnosesWithheldForConsent: 1,
        terminalDiagnosisWithheldForConsent: true,
      },
    });
    expect(r.passed).toBe(false);
    expect(r.annotations?.observed?.firstDefect).toContain(
      "principal (terminal) diagnosis is withheld",
    );
    // exactly the two withholding defects — no extra "principal is not the terminal diagnosis" line
    expect(r.annotations?.observed?.defectCount).toBe(2);
  });
  it("F-214: still fails (never skips) when terminology is unbound and a diagnosis was withheld", () => {
    const ctx = passingContext();
    const r = run(icd10Sequencing, {
      ...ctx,
      seams: { ...ctx.seams, terminologyBound: false },
      claim: { ...ctx.claim, diagnosesWithheldForConsent: 1 },
    });
    expect(isSkip(r)).toBe(false);
    expect(r.passed).toBe(false);
  });
  it("F-214: an empty sequence with everything withheld reports the withholding, not just 'no diagnosis'", () => {
    const ctx = passingContext();
    const r = run(icd10Sequencing, {
      ...ctx,
      claim: {
        ...ctx.claim,
        icd10Sequence: [],
        diagnosesWithheldForConsent: 1,
        terminalDiagnosisWithheldForConsent: true,
      },
    });
    expect(r.passed).toBe(false);
    expect(JSON.stringify(r.annotations?.observed)).toContain(
      "withheld pending 42 CFR Part 2 consent",
    );
  });
  it("fails when a code is not billable per M38", () => {
    const ctx = passingContext();
    const r = run(icd10Sequencing, {
      ...ctx,
      terminology: { ...ctx.terminology, icd10Billable: { "G30.9": false } },
    });
    expect(r.passed).toBe(false);
  });
});

describe("physician_credentials_active", () => {
  it("passes when the hospice physician is active + licensed", () => {
    expect(run(physicianCredentialsActive, passingContext()).passed).toBe(true);
  });
  it("SKIPs when the M40 resolver is unbound", () => {
    const ctx = passingContext();
    const r = run(physicianCredentialsActive, {
      ...ctx,
      seams: { ...ctx.seams, mdmResolverBound: false },
    });
    expect(isSkip(r)).toBe(true);
  });
  it("fails when the hospice physician NPI is inactive in NPPES", () => {
    const ctx = passingContext();
    const r = run(physicianCredentialsActive, {
      ...ctx,
      mdm: {
        ...ctx.mdm,
        hospicePhysician: {
          npi: "1234567893",
          status: "inactive",
          licenseUnexpiredOnServiceDates: true,
        },
      },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("fails, honestly worded, when the license is not confirmed unexpired (F-126, #251)", () => {
    const ctx = passingContext();
    const r = run(physicianCredentialsActive, {
      ...ctx,
      mdm: {
        ...ctx.mdm,
        hospicePhysician: {
          npi: "1234567893",
          status: "active",
          licenseUnexpiredOnServiceDates: false,
        },
      },
    });
    expect(r.passed).toBe(false);
    // Never "is expired" — that would assert a fact (a confirmed expiry) M40 does not track.
    expect(r.message).not.toMatch(/is expired/);
    expect(r.annotations?.observed?.firstDefect).toMatch(/not confirmed unexpired/);
  });
});

describe("noe_timeliness_5d", () => {
  it("passes when the NOE is ack-accepted", () => {
    expect(run(noeTimeliness5d, passingContext()).passed).toBe(true);
  });
  it("fails when no NOE exists", () => {
    const r = run(noeTimeliness5d, { ...passingContext(), noe: null });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("BLOCKS (error) when the 5-day window is breached and the NOE is not accepted", () => {
    const ctx = passingContext();
    const r = run(noeTimeliness5d, {
      ...ctx,
      noe: {
        state: "submitted",
        admissionDay: 7,
        windowBreached: true,
        electionEffectiveDate: "2026-03-01",
        acceptedDate: null,
        acceptedDateSource: null,
      },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("WARNS near the deadline (day 3, within the window)", () => {
    const ctx = passingContext();
    const r = run(noeTimeliness5d, {
      ...ctx,
      noe: {
        state: "submitted",
        admissionDay: 3,
        windowBreached: false,
        electionEffectiveDate: "2026-03-01",
        acceptedDate: null,
        acceptedDateSource: null,
      },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("warn");
  });
});

describe("noe_timeliness_5d — the payer acceptance date and the late-NOE OSC 77 (ch. 11 §20.1.1)", () => {
  const accepted = (acceptedDate: string | null) => ({
    ...passingContext().noe!,
    state: "ack_accepted" as const,
    electionEffectiveDate: "2026-03-01",
    acceptedDate,
    acceptedDateSource: acceptedDate ? ("277ca_stc02" as const) : null,
  });

  it("passes a NOE Medicare accepted within admission + 5 days, naming the payer date", () => {
    const r = run(noeTimeliness5d, { ...passingContext(), noe: accepted("2026-03-06") });
    expect(r.passed).toBe(true);
    expect(r.message).toMatch(/2026-03-06/);
  });

  it("reports a NOE accepted late by 1 with its OSC 77 span (non-blocking info)", () => {
    const r = run(noeTimeliness5d, { ...passingContext(), noe: accepted("2026-03-07") });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("info");
    expect(r.annotations?.observed).toMatchObject({
      daysLate: 1,
      occurrenceSpanCode: "77",
      occurrenceSpanFrom: "2026-03-01",
      occurrenceSpanThrough: "2026-03-06",
    });
  });

  it("passes a late NOE on a claim with no liable days (a later claim period)", () => {
    const ctx = passingContext();
    const r = run(noeTimeliness5d, {
      ...ctx,
      claim: { ...ctx.claim, serviceFrom: "2026-04-01", serviceTo: "2026-04-30" },
      noe: accepted("2026-03-20"),
    });
    expect(r.passed).toBe(true);
  });

  it("warns when an accepted NOE has no acceptance date (OSC 77 cannot be computed)", () => {
    const r = run(noeTimeliness5d, { ...passingContext(), noe: accepted(null) });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("warn");
  });
});

describe("tob_and_dates_consistency (D4 / D14)", () => {
  it("passes for a coherent TOB 812 first interim", () => {
    expect(run(tobAndDatesConsistency, passingContext()).passed).toBe(true);
  });
  it("fails an 811 with no discharge date", () => {
    const ctx = passingContext();
    const r = run(tobAndDatesConsistency, {
      ...ctx,
      claim: { ...ctx.claim, tob: "811", dischargeDate: null },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("fails an 813 continuing interim without a prior 812/813", () => {
    const ctx = passingContext();
    const r = run(tobAndDatesConsistency, {
      ...ctx,
      claim: { ...ctx.claim, tob: "813", priorClaimTob: null },
    });
    expect(r.passed).toBe(false);
  });
  it("fails an 817 replacement with no predecessor reference", () => {
    const ctx = passingContext();
    const r = run(tobAndDatesConsistency, {
      ...ctx,
      claim: { ...ctx.claim, tob: "817", replacesClaimId: null },
    });
    expect(r.passed).toBe(false);
  });
});

describe("duplicate_billing_check", () => {
  it("passes when there is no overlap with the prior claim", () => {
    expect(run(duplicateBillingCheck, passingContext()).passed).toBe(true);
  });
  it("fails when service dates overlap the immediately-prior claim", () => {
    const ctx = passingContext();
    const r = run(duplicateBillingCheck, {
      ...ctx,
      claim: { ...ctx.claim, priorClaimServiceTo: "2026-03-15" }, // serviceFrom 2026-03-01 <= prior through
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("a 817/818 replacement/void legitimately re-covers a prior range (exempt)", () => {
    const ctx = passingContext();
    const r = run(duplicateBillingCheck, {
      ...ctx,
      claim: {
        ...ctx.claim,
        tob: "818",
        replacesClaimId: "claim-0",
        priorClaimServiceTo: "2026-03-15",
      },
    });
    expect(r.passed).toBe(true);
  });
});

describe("place_of_service_consistency", () => {
  it("passes when each Q-code matches the documented place of service", () => {
    expect(run(placeOfServiceConsistency, passingContext()).passed).toBe(true);
  });
  it("SKIPs when the M40 resolver is unbound", () => {
    const ctx = passingContext();
    const r = run(placeOfServiceConsistency, {
      ...ctx,
      seams: { ...ctx.seams, mdmResolverBound: false },
    });
    expect(isSkip(r)).toBe(true);
  });
  it("fails when a line Q-code disagrees with the documented place", () => {
    const ctx = passingContext();
    const r = run(placeOfServiceConsistency, {
      ...ctx,
      lines: [{ ...ctx.lines[0]!, qCode: "Q5004" }], // snf vs documented home
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
});

describe("bereavement_discharge_legitimacy", () => {
  it("passes a non-discharge claim with no bereavement charge", () => {
    expect(run(bereavementDischargeLegitimacy, passingContext()).passed).toBe(true);
  });
  it("fails a discharge TOB (811) missing reason/date", () => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      claim: { ...ctx.claim, tob: "811", dischargeDate: null, dischargeReason: null },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("passes a revocation discharge bill (811) carrying 01 + occurrence 42", () => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      claim: {
        ...ctx.claim,
        tob: "811",
        dischargeDate: "2026-03-20",
        dischargeReason: "revocation",
        dischargeClaimCodes: {
          patientStatus: "01",
          conditionCodes: [],
          occurrenceCodes: [{ code: "42", date: "2026-03-20" }],
          unresolved: null,
        },
      },
    });
    expect(r.passed).toBe(true);
  });
  it.each([
    ["place_of_death_missing", "place of death"],
    ["transfer_setting_missing", "receiving care setting"],
    ["discharge_reason_not_codable", "no CMS claim coding"],
  ] as const)("fails a discharge bill whose codes are unresolved (%s)", (reason, text) => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      claim: {
        ...ctx.claim,
        tob: "811",
        dischargeDate: "2026-03-20",
        dischargeReason: "death",
        dischargeClaimCodes: {
          patientStatus: null,
          conditionCodes: [],
          occurrenceCodes: [],
          unresolved: reason,
        },
      },
    });
    expect(r.passed).toBe(false);
    expect(String(r.annotations?.observed?.firstDefect)).toContain(text);
  });
  it.each([
    ["place_of_death_missing", "PLACE_OF_DEATH_MISSING", "dischargeEventId"],
    ["transfer_setting_missing", "RECEIVING_CARE_SETTING_MISSING", "transferEventId"],
  ] as const)(
    "emits a structured %s defect with the ids and a Fix discharge details link",
    (reason, code, idKey) => {
      const ctx = passingContext();
      const r = run(bereavementDischargeLegitimacy, {
        ...ctx,
        claim: {
          ...ctx.claim,
          tob: "811",
          dischargeDate: "2026-03-20",
          dischargeReason: reason === "place_of_death_missing" ? "death" : "transfer",
          dischargeSourceEventId: "evt-1",
          dischargeClaimCodes: {
            patientStatus: null,
            conditionCodes: [],
            occurrenceCodes: [],
            unresolved: reason,
          },
        },
      });
      expect(r.passed).toBe(false);
      const defect = r.annotations?.defects?.find((d) => d.code === code);
      expect(defect?.refs).toEqual({
        admissionId: ctx.claim.admissionId,
        claimId: ctx.claim.claimId,
        [idKey]: "evt-1",
      });
      expect(r.annotations?.observed?.defectCodes).toBe(code);
      expect(r.annotations?.remediation).toMatchObject({
        blameTarget: "admission",
        blameTargetId: ctx.claim.admissionId,
        fixAction: "fix_discharge_details",
        fixDeepLink: `/admissions/${ctx.claim.admissionId}/discharge-details?claimId=${ctx.claim.claimId}`,
      });
      expect(r.annotations?.remediation?.summary).toContain("CMS requires the patient status");
    },
  );
  it("keeps the claim-level remediation and codes every other defect", () => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      claim: { ...ctx.claim, tob: "811", dischargeDate: null, dischargeReason: null },
    });
    expect(r.annotations?.remediation?.fixAction).toBe("edit_claim");
    expect(r.annotations?.defects?.map((d) => d.code)).toEqual(
      expect.arrayContaining(["DISCHARGE_DATE_MISSING", "DISCHARGE_REASON_MISSING"]),
    );
  });
  it("fails a discharge bill (814) still carrying status 30", () => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      claim: {
        ...ctx.claim,
        tob: "814",
        dischargeDate: "2026-03-20",
        dischargeReason: "no_longer_terminal",
      },
    });
    expect(r.passed).toBe(false);
  });
  it("fails an interim bill (812) carrying a discharge status", () => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      claim: {
        ...ctx.claim,
        dischargeClaimCodes: {
          patientStatus: "01",
          conditionCodes: [],
          occurrenceCodes: [],
          unresolved: null,
        },
      },
    });
    expect(r.passed).toBe(false);
  });
  it("fails a code set hitting a CR 7677 edit (52 with H2)", () => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      claim: {
        ...ctx.claim,
        tob: "811",
        dischargeDate: "2026-03-20",
        dischargeReason: "for_cause",
        dischargeClaimCodes: {
          patientStatus: "01",
          conditionCodes: ["52", "H2"],
          occurrenceCodes: [],
          unresolved: null,
        },
      },
    });
    expect(r.passed).toBe(false);
  });
  it("fails when a bereavement line (0942) carries a billable charge", () => {
    const ctx = passingContext();
    const r = run(bereavementDischargeLegitimacy, {
      ...ctx,
      lines: [{ ...ctx.lines[0]!, revenueCode: "0942", lineChargeCents: 5_000 }],
    });
    expect(r.passed).toBe(false);
  });
});

describe("modifier_codes_valid", () => {
  it("passes when all modifiers are in the CMS value set (or none present)", () => {
    expect(run(modifierCodesValid, passingContext()).passed).toBe(true);
  });
  it("SKIPs when terminology (M38) is unbound", () => {
    const ctx = passingContext();
    const r = run(modifierCodesValid, { ...ctx, seams: { ...ctx.seams, terminologyBound: false } });
    expect(isSkip(r)).toBe(true);
  });
  it("fails on an invalid modifier code", () => {
    const ctx = passingContext();
    const r = run(modifierCodesValid, {
      ...ctx,
      lines: [{ ...ctx.lines[0]!, modifiers: ["ZZ"] }],
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
});

// ── D9 EVV three-resolution gate ─────────────────────────────────────────────────────────────────────

describe("evv_bracket_coherence (D9 / ADR-0008 — only unresolved_missing blocks)", () => {
  function withBracket(state: ValidationContext["evvBrackets"][number]["bracketState"]) {
    const ctx = passingContext();
    return { ...ctx, evvBrackets: [{ encounterId: "enc-1", bracketState: state }] };
  }

  it("compliant → pass", () => {
    expect(run(evvBracketCoherence, withBracket("compliant")).passed).toBe(true);
  });
  it("not_required → pass", () => {
    expect(run(evvBracketCoherence, withBracket("not_required")).passed).toBe(true);
  });
  it("documented_missing → pass (allows submission with the in-encounter evv_missing_reason attestation)", () => {
    // NOTE: the pure rule treats documented_missing as a PASS; the §11.A `evv_missing_reason` attestation
    // itself is an M18/M8 in-encounter fact, NOT surfaced on this pure-domain result. See returned flags.
    const r = run(evvBracketCoherence, withBracket("documented_missing"));
    expect(r.passed).toBe(true);
    expect(isSkip(r)).toBe(false);
  });
  it("unresolved_missing → BLOCKS (fail, error)", () => {
    const r = run(evvBracketCoherence, withBracket("unresolved_missing"));
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
    expect(r.annotations?.observed?.unresolvedCount).toBe(1);
  });
});

// ── D8 cap deny-stub degrade ─────────────────────────────────────────────────────────────────────────

describe("aggregate_cap_projection (D8 deny-stub degrade)", () => {
  it("SKIPs (seam_not_bound, non-blocking) while the M26 cap provider is a deny-stub", () => {
    // IMPLEMENTATION NOTE / FLAG: the spec narrative says this rule "degrades to `warn` with a
    // `cap_projection_unavailable` annotation"; the implementation instead emits a non-blocking SKIP with
    // skipReason `seam_not_bound` (the M27 deny-stub convention). Both are non-blocking; the skip carries
    // no `cap_projection_unavailable` annotation. Asserting ACTUAL behavior.
    const r = run(aggregateCapProjection, passingContext()); // capProjection null + capProjectionBound false
    expect(isSkip(r)).toBe(true);
    expect(r.passed).toBe(true);
    expect(r.annotations?.skipReason).toBe("seam_not_bound");
    expect(r.message).toMatch(/unavailable/i);
  });
  it("tightens to a hard ERROR block once bound + over the patient cap", () => {
    const ctx = passingContext();
    const r = run(aggregateCapProjection, {
      ...ctx,
      seams: { ...ctx.seams, capProjectionBound: true },
      capProjection: { patientWithinCap: false, orgPctOfCap: 80, ipuWithinCap: true },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("warns when the agency-wide projection is within 5% of the cap", () => {
    const ctx = passingContext();
    const r = run(aggregateCapProjection, {
      ...ctx,
      seams: { ...ctx.seams, capProjectionBound: true },
      capProjection: { patientWithinCap: true, orgPctOfCap: 97, ipuWithinCap: true },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("warn");
  });
  it("passes when bound + comfortably within the cap", () => {
    const ctx = passingContext();
    const r = run(aggregateCapProjection, {
      ...ctx,
      seams: { ...ctx.seams, capProjectionBound: true },
      capProjection: { patientWithinCap: true, orgPctOfCap: 50, ipuWithinCap: true },
    });
    expect(r.passed).toBe(true);
  });
});

describe("ipu_cap_projection (D8 deny-stub degrade)", () => {
  it("SKIPs (seam_not_bound) while M26 is a deny-stub", () => {
    const r = run(ipuCapProjection, passingContext());
    expect(isSkip(r)).toBe(true);
    expect(r.annotations?.skipReason).toBe("seam_not_bound");
  });
  it("blocks (error) once bound + over the inpatient cap", () => {
    const ctx = passingContext();
    const r = run(ipuCapProjection, {
      ...ctx,
      seams: { ...ctx.seams, capProjectionBound: true },
      capProjection: { patientWithinCap: true, orgPctOfCap: 50, ipuWithinCap: false },
    });
    expect(r.passed).toBe(false);
    expect(r.severity).toBe("error");
  });
  it("passes once bound + within the inpatient cap", () => {
    const ctx = passingContext();
    const r = run(ipuCapProjection, {
      ...ctx,
      seams: { ...ctx.seams, capProjectionBound: true },
      capProjection: { patientWithinCap: true, orgPctOfCap: 50, ipuWithinCap: true },
    });
    expect(r.passed).toBe(true);
  });
});

// ── D5 regulatory floor + D15 medicare-primary scope ─────────────────────────────────────────────────

describe("D5 regulatory floor — every CFR-mandated rule is regulatoryRequired with an elevated override", () => {
  const regulatory = RULE_META.filter(([, m]) => m.regulatoryRequired);
  it("18 of the 20 default rules are regulatoryRequired (EVV is operational per ADR-0008)", () => {
    expect(regulatory).toHaveLength(18);
  });
  // The G0679 rule is a hold with no approver at all (stricter than the floor).
  for (const [rule, meta] of regulatory.filter(([, m]) => m.key !== "f2f_telehealth_g0679")) {
    it(`${meta.key} requires an elevated override approver (cannot be skip-and-submit'd)`, () => {
      expect(rule.regulatoryRequired).toBe(true);
      expect(rule.overrideRoleRequired).toBeDefined();
      expect(["billing_manager", "compliance_officer", "medical_director", "org_admin"]).toContain(
        rule.overrideRoleRequired,
      );
    });
  }
});

describe("D15 medicare-primary scope", () => {
  // FLAG: there is NO `medicare-primary` validation rule among the 19 platform defaults. Per spec D15 the
  // Medicare-primary-payer-only scope is enforced at CLAIM ASSEMBLY (a structured rejection routing
  // non-Medicare-FFS claims to M24), and the §11.A `Medicaid (when applicable)` row is a M24 hand-off
  // contract, NOT a M23-internal rule. The medicare-primary flag is exposed via the M24 coordination DTO
  // (`MedicareSecondaryContextDto.medicarePrimary`), not via a runnable rule predicate.
  it("no default rule is named/keyed as medicare-primary (D15 is an assembly-time gate, not a rule)", () => {
    const keys = RULE_META.map(([, m]) => m.key);
    expect(keys.some((k) => /medicare.?primary|primary.?payer|medicaid/.test(k))).toBe(false);
  });
});
