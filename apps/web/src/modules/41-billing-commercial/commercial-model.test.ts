import { readFileSync } from "node:fs";
import {
  COMMERCIAL_ELIGIBILITY_OUTCOME_VALUES,
  COMMERCIAL_ELIGIBILITY_STALENESS_POLICY_VALUES,
  COMMERCIAL_ENROLLMENT_STATUS_VALUES,
  MAX_ELIGIBILITY_MAX_AGE_DAYS as SHARED_MAX_AGE_DAYS,
} from "@chartwarden/types";
import { describe, expect, it } from "vitest";
import { ASSEMBLE_CLEARINGHOUSE_PATTERN } from "./assemble-claim-model";
import {
  AUTHORIZATION_NUMBER_PATTERN,
  COMMERCIAL_PATHS,
  ELIGIBILITY_OUTCOME_VALUES,
  ELIGIBILITY_POLICY_VALUES,
  ENROLLMENT_EVIDENCE_PATTERN,
  ENROLLMENT_KEY_PATTERN,
  ENROLLMENT_STATUS_VALUES,
  MAX_ELIGIBILITY_MAX_AGE_DAYS,
  asClaimState,
  asPayerKind,
  authorizationPosture,
  authorizationStatusLabel,
  authorizationStatusTone,
  authorizationWindowNote,
  checkedAtLabel,
  claimStateTone,
  claimStatusLabel,
  describeCheckFailure,
  eligibilityOutcomeTone,
  enrollmentPeriod,
  enrollmentStatusFor,
  enrollmentTone,
  filingIndicatorLabel,
  freshnessLabel,
  freshnessTone,
  localToday,
  parseMaxAgeDays,
  payerKindLabel,
  payerStatusLabel,
  payerStatusTone,
  resultLabel,
  resultTone,
} from "./commercial-model";

const PAYER = "55555555-5555-4555-8555-555555555555";

describe("payer-kind filter", () => {
  it("accepts only the kinds the API knows and treats the empty choice as no filter", () => {
    expect(asPayerKind("medicare_secondary")).toBe("medicare_secondary");
    expect(asPayerKind("")).toBeUndefined();
    expect(asPayerKind("cash")).toBeUndefined();
    expect(asClaimState("draft")).toBe("draft");
    expect(asClaimState("paid")).toBeUndefined();
  });

  it("names the secondary program, or says commercial only", () => {
    expect(payerKindLabel(null)).toBe("Commercial only");
    expect(payerKindLabel("medicare")).toBe("Commercial + Medicare secondary");
    expect(payerKindLabel("medicaid")).toBe("Commercial + Medicaid secondary");
  });
});

describe("claim state tone", () => {
  it("is neutral for a void claim and success for a ready one", () => {
    expect(claimStateTone("void")).toBe("neutral");
    expect(claimStateTone("ready")).toBe("success");
    expect(claimStateTone("draft")).toBe("neutral");
  });
});

describe("payer claim-status labels", () => {
  it("keeps finalized outcomes separate from submission acceptance", () => {
    expect(claimStatusLabel("claim_received")).toBe("Payer reports receipt");
    expect(claimStatusLabel("accepted_for_adjudication")).toBe("Accepted for adjudication");
    expect(claimStatusLabel("finalized_paid")).toBe("Finalized: payer reports paid");
    expect(claimStatusLabel("finalized_denied")).toBe("Finalized: denied");
    expect(claimStatusLabel("finalized_revised")).toBe("Finalized: revised");
    expect(claimStatusLabel("finalized_no_payment")).toBe("Finalized: no payment");
    expect(claimStatusLabel("waiting_for_information")).toBe("Waiting for information");
  });
});

describe("authorizationPosture", () => {
  const approved = {
    status: "approved",
    levelOfCare: null,
    effectiveFrom: "2026-03-01",
    effectiveTo: null,
  };
  it("counts an approved authorization as evidence whatever the requirement", () => {
    expect(authorizationPosture("required_at_admission", [approved])).toEqual({
      label: "1 approved on file",
      tone: "success",
    });
  });
  const window = { from: "2026-03-01", to: "2026-03-31", levelsOfCare: ["routine_home_care"] };
  it("is green only when approved authorizations cover every billed day", () => {
    expect(authorizationPosture("required_at_admission", [approved], window).label).toBe(
      "Covers every billed day",
    );
    const early = { ...approved, effectiveTo: "2026-03-15" };
    expect(authorizationPosture("required_at_admission", [early], window)).toEqual({
      label: "Approved, but not every billed day is covered",
      tone: "warning",
    });
    const lateRest = { ...approved, effectiveFrom: "2026-03-16", effectiveTo: "2026-03-31" };
    expect(authorizationPosture("required_at_admission", [early, lateRest], window).tone).toBe(
      "success",
    );
  });
  it("needs every billed level of care covered under a per-level plan", () => {
    const rhc = { ...approved, levelOfCare: "routine_home_care" };
    const both = { ...window, levelsOfCare: ["routine_home_care", "general_inpatient"] };
    expect(authorizationPosture("required_per_level_of_care", [rhc], both).tone).toBe("warning");
    expect(authorizationPosture("required_per_level_of_care", [rhc], window).tone).toBe("success");
  });
  it("flags a requirement with nothing approved, and a denied one does not count", () => {
    const denied = { ...approved, status: "denied" };
    expect(authorizationPosture("required_at_admission", [denied]).tone).toBe("error");
    expect(authorizationPosture("required_per_level_of_care", []).tone).toBe("error");
  });
  it("treats confirm_with_payer as unknown (a warning), and not_required as neutral", () => {
    expect(authorizationPosture("confirm_with_payer", []).tone).toBe("warning");
    expect(authorizationPosture("not_required", []).tone).toBe("neutral");
  });
});

describe("enrollmentStatusFor", () => {
  const row = (status: string, from: string, to: string | null) => ({
    payerId: PAYER,
    status,
    effectiveFrom: from,
    effectiveTo: to,
  });
  it("is not_enrolled when no row is in effect today", () => {
    expect(enrollmentStatusFor(PAYER, [], "2026-10-25")).toMatchObject({
      status: "not_enrolled",
      tone: "error",
    });
    expect(
      enrollmentStatusFor(PAYER, [row("enrolled", "2026-01-01", "2026-06-30")], "2026-10-25")
        .status,
    ).toBe("not_enrolled");
    expect(
      enrollmentStatusFor(PAYER, [row("enrolled", "2027-01-01", null)], "2026-10-25").status,
    ).toBe("not_enrolled");
  });
  it("uses the latest row in effect and ignores other payers", () => {
    const rows = [
      row("pending", "2026-01-01", null),
      row("enrolled", "2026-09-01", null),
      { ...row("suspended", "2026-10-01", null), payerId: "other" },
    ];
    expect(enrollmentStatusFor(PAYER, rows, "2026-10-25")).toMatchObject({
      status: "enrolled",
      tone: "success",
    });
  });
});

describe("labels", () => {
  it("expands a filing indicator and keeps an unknown code readable", () => {
    expect(filingIndicatorLabel("CI")).toBe("CI · Commercial insurance");
    expect(filingIndicatorLabel("QQ")).toBe("QQ");
  });
  it("treats a missing payer as a warning, not as active", () => {
    expect(payerStatusTone("active")).toBe("success");
    expect(payerStatusTone(null)).toBe("warning");
    expect(payerStatusTone("merged")).toBe("error");
    expect(payerStatusLabel(null)).toBe("Payer not found");
  });
});

describe("validation result presentation", () => {
  const base = {
    id: "r1",
    ruleKey: "authorization_on_file",
    severity: "warn",
    outcome: "fail",
    overridable: true,
    overridden: false,
    blocking: true,
    message: "m",
  };
  it("separates a soft block, a hard block, an override and a pass", () => {
    expect(resultLabel(base)).toBe("Soft block");
    expect(resultLabel({ ...base, severity: "error", overridable: false })).toBe("Hard block");
    expect(resultLabel({ ...base, overridden: true, blocking: false })).toBe("Overridden");
    expect(resultLabel({ ...base, outcome: "pass", blocking: false })).toBe("Pass");
    expect(resultTone(base)).toBe("error");
    expect(resultTone({ ...base, outcome: "pass", blocking: false })).toBe("success");
  });
});

describe("authorization screen helpers", () => {
  const auth = (over: Record<string, string | null> = {}) => ({
    status: "approved",
    effectiveFrom: "2026-03-01",
    effectiveTo: "2026-03-31" as string | null,
    ...over,
  });

  it("has a route path", () => {
    expect(COMMERCIAL_PATHS.authorizations).toBe("/commercial/billing/authorizations");
  });

  it("notes an ended period on an approved authorization without changing its status", () => {
    expect(authorizationWindowNote(auth(), "2026-04-01")).toBe("Period ended");
    expect(authorizationWindowNote(auth(), "2026-03-31")).toBeNull();
    expect(authorizationWindowNote(auth({ status: "denied" }), "2026-04-01")).toBeNull();
  });

  it("notes a future start and an open end", () => {
    expect(authorizationWindowNote(auth(), "2026-02-01")).toBe("Starts 2026-03-01");
    expect(authorizationWindowNote(auth({ effectiveTo: null }), "2026-05-01")).toBe("Open-ended");
    expect(authorizationWindowNote(auth({ effectiveTo: null }), "2026-02-01")).toBe(
      "Starts 2026-03-01",
    );
  });

  it("reads today from the local calendar, not UTC", () => {
    // 23:30 on 24 Oct local time is already 25 Oct in UTC for a zone behind UTC; the local date must win.
    expect(localToday(new Date(2026, 9, 24, 23, 30))).toBe("2026-10-24");
    expect(localToday(new Date(2026, 0, 5, 0, 5))).toBe("2026-01-05");
  });

  it("maps the stored status to a label and tone", () => {
    expect(authorizationStatusLabel("approved")).toBe("Approved");
    expect(authorizationStatusTone("approved")).toBe("success");
    expect(authorizationStatusTone("denied")).toBe("error");
    expect(authorizationStatusTone("voided")).toBe("neutral");
  });

  it("validates the number with exactly the server's pattern", () => {
    const backend = readFileSync(
      new URL(
        "../../../../backend/src/modules/41-billing-commercial/routes/commercial-typebox.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const server = /authorizationNumber: Type\.String\(\{ pattern: "([^"]+)" \}\)/.exec(backend);
    expect(server?.[1]).toBe(AUTHORIZATION_NUMBER_PATTERN.source);
    expect(AUTHORIZATION_NUMBER_PATTERN.test("AB-12.3_x")).toBe(true);
    expect(AUTHORIZATION_NUMBER_PATTERN.test("has space")).toBe(false);
    expect(AUTHORIZATION_NUMBER_PATTERN.test("x".repeat(51))).toBe(false);
    expect(AUTHORIZATION_NUMBER_PATTERN.test("")).toBe(false);
  });

  it("validates enrollment keys and evidence with exactly the server's patterns", () => {
    const backend = readFileSync(
      new URL(
        "../../../../backend/src/modules/41-billing-commercial/routes/typebox.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const server = (name: string): string | undefined =>
      new RegExp(`const ${name} = "([^"]+)";`).exec(backend)?.[1];
    expect(server("KEY_PATTERN")).toBe(ENROLLMENT_KEY_PATTERN.source);
    expect(server("EVIDENCE_PATTERN")).toBe(ENROLLMENT_EVIDENCE_PATTERN.source);
    expect(ENROLLMENT_KEY_PATTERN.test("stedi")).toBe(true);
    expect(ENROLLMENT_KEY_PATTERN.test("Stedi")).toBe(false);
    expect(ENROLLMENT_KEY_PATTERN.test("-a")).toBe(false);
    expect(ENROLLMENT_KEY_PATTERN.test("a".repeat(41))).toBe(false);
    expect(ENROLLMENT_EVIDENCE_PATTERN.test("DOC-1/a#2:x._")).toBe(true);
    expect(ENROLLMENT_EVIDENCE_PATTERN.test("has space")).toBe(false);
    expect(ENROLLMENT_EVIDENCE_PATTERN.test("x".repeat(201))).toBe(false);
  });

  it("validates the assemble clearinghouse key with exactly the server's pattern", () => {
    const backend = readFileSync(
      new URL(
        "../../../../backend/src/modules/41-billing-commercial/routes/commercial-typebox.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const server =
      /clearinghouseKey: Type\.Optional\(Type\.String\(\{ pattern: "([^"]+)" \}\)\)/.exec(backend);
    expect(server?.[1]).toBe(ASSEMBLE_CLEARINGHOUSE_PATTERN.source);
    expect(ASSEMBLE_CLEARINGHOUSE_PATTERN.test("stedi")).toBe(true);
    expect(ASSEMBLE_CLEARINGHOUSE_PATTERN.test("Stedi")).toBe(false);
    expect(ASSEMBLE_CLEARINGHOUSE_PATTERN.test("a".repeat(41))).toBe(false);
  });

  it("offers exactly the statuses the shared types define, and describes periods", () => {
    expect([...ENROLLMENT_STATUS_VALUES]).toEqual([...COMMERCIAL_ENROLLMENT_STATUS_VALUES]);
    expect(enrollmentTone("enrolled")).toBe("success");
    expect(enrollmentTone("nonsense")).toBe("neutral");
    expect(enrollmentPeriod("2026-01-01", null)).toBe("2026-01-01 · Open-ended");
    expect(enrollmentPeriod("2026-01-01", "2026-02-01")).toBe("2026-01-01 to 2026-02-01");
  });
});

describe("eligibility", () => {
  const source = readFileSync(
    new URL("../../../../../packages/types/src/commercial-billing.ts", import.meta.url),
    "utf8",
  );
  const listIn = (name: string): string[] => {
    const body = new RegExp(`${name} = \\[([^\\]]+)\\] as const`).exec(source)?.[1] ?? "";
    return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
  };

  it("mirrors the shared types: the 365-day ceiling, the outcome list and the policy list", () => {
    const ceiling = /export const MAX_ELIGIBILITY_MAX_AGE_DAYS = (\d+);/.exec(source)?.[1];
    expect(Number(ceiling)).toBe(MAX_ELIGIBILITY_MAX_AGE_DAYS);
    expect(SHARED_MAX_AGE_DAYS).toBe(MAX_ELIGIBILITY_MAX_AGE_DAYS);
    expect(listIn("COMMERCIAL_ELIGIBILITY_OUTCOME_VALUES")).toEqual([
      ...ELIGIBILITY_OUTCOME_VALUES,
    ]);
    expect(listIn("COMMERCIAL_ELIGIBILITY_STALENESS_POLICY_VALUES")).toEqual([
      ...ELIGIBILITY_POLICY_VALUES,
    ]);
    expect([...ELIGIBILITY_OUTCOME_VALUES]).toEqual([...COMMERCIAL_ELIGIBILITY_OUTCOME_VALUES]);
    expect([...ELIGIBILITY_POLICY_VALUES]).toEqual([
      ...COMMERCIAL_ELIGIBILITY_STALENESS_POLICY_VALUES,
    ]);
  });

  it("parses whole days from 1 to 365 only", () => {
    expect(parseMaxAgeDays("1")).toBe(1);
    expect(parseMaxAgeDays(" 365 ")).toBe(365);
    for (const bad of ["0", "366", "1.5", "-3", "abc", "", "1e2"]) {
      expect(parseMaxAgeDays(bad)).toBeNull();
    }
  });

  it("labels every freshness status and never reads an unknown severity as a pass", () => {
    expect(freshnessLabel("missing")).toBe("No check on record");
    expect(freshnessLabel("stale")).toBe("Stale");
    expect(freshnessTone("pass")).toBe("success");
    expect(freshnessTone("block")).toBe("error");
    expect(freshnessTone("something_new")).toBe("warning");
    expect(eligibilityOutcomeTone("inactive")).toBe("error");
    expect(eligibilityOutcomeTone("unknown")).toBe("warning");
  });

  it("formats a check time in UTC and leaves an unreadable one as given", () => {
    expect(checkedAtLabel("2026-10-24T10:00:00.000Z")).toBe("2026-10-24 10:00 UTC");
    expect(checkedAtLabel("garbage")).toBe("garbage");
  });

  it("says 'Nothing was recorded' only for the unavailable refusal", () => {
    const said = (status: number, code?: string): boolean =>
      describeCheckFailure(status, code).text.includes("Nothing was recorded");
    expect(said(503, "COMMERCIAL_ELIGIBILITY_UNAVAILABLE")).toBe(true);
    for (const [status, code] of [
      [503, "CH_NOT_WIRED"],
      [409, "COMMERCIAL_PROVIDER_NOT_ENROLLED"],
      [409, "COMMERCIAL_PAYER_NOT_ROUTED"],
      [409, "COMMERCIAL_PROVIDER_NPI_MISSING"],
      [422, "COMMERCIAL_COVERAGE_NOT_FOUND"],
    ] as const) {
      expect(said(status, code)).toBe(false);
    }
    expect(describeCheckFailure(409, "COMMERCIAL_PROVIDER_NOT_ENROLLED").enrollmentsLink).toBe(
      true,
    );
  });
});
