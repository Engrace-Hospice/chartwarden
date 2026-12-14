// apps/backend/src/modules/23-billing-medicare/__tests__/assembly.test.ts — the §10 task-30 CLAIM ASSEMBLY
// service tests (D10 / D15). The service constructs its repos internally (`new repositories.X(tx)`), so this
// suite PARTIAL-mocks `@chartwarden/billing`: the data ports are swapped for the in-memory `_billing-repo-fakes`
// store, while ALL pure domain (calculatePerDiemClass / calculateSia / sequestration / control-number / TOB / the
// rule registry) stays REAL — so the assembled claim's money + lines are genuinely computed, not stubbed.
// `withOrgContext` is exercised against a fake no-op transaction (`makeFakeDb`). Asserted invariants:
//   • D15 — a non-Medicare-primary window is rejected NON_MEDICARE_PRIMARY_PAYER before any write.
//   • D10 — an `awaiting_cosignature` encounter is EXCLUDED from the assembled line's backing set (no
//     retroactive add); only `billable` encounters back a line.
//   • server-authoritative — the response lines are HIPPS-derived; any client-supplied line data is ignored.
//   • one logical unit — claim + claim_line[] + per_diem_rate_calculation (+ optional sia_calculation) + the initial
//     validation_run + the creation history row + the `m23.claim.draft_created` outbox emit all land together.

import type { Rule } from "@chartwarden/billing";
import * as billing from "@chartwarden/billing";
import { BillingRuleRegistry, type ClaimAssemblySeams, pass } from "@chartwarden/billing";
import { ChartWardenError } from "@chartwarden/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaimAssemblyActor } from "../services/claim-assembly";
import { buildClaimAssemblyService } from "../services/claim-assembly";
import { computeClaimSia } from "../services/claim-assembly-facts";
import type { FakeStore } from "./_billing-repo-fakes";
import { makeFakeDb } from "./_billing-repo-fakes";

vi.mock("@chartwarden/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chartwarden/billing")>();
  const { buildFakeRepositories } = await import("./_billing-repo-fakes");
  const { repos, store } = buildFakeRepositories();
  return {
    ...actual,
    repositories: { ...actual.repositories, ...repos, __store: store },
  };
});

const store = (billing.repositories as unknown as { __store: FakeStore }).__store;

const ORG = "org-1";
const ACTOR: ClaimAssemblyActor = {
  organizationId: ORG,
  userId: "user-1",
  membershipId: "mem-1",
  actorKind: "user",
};

/** F-214 — a diagnosis read with nothing withheld for Part 2 consent. */
const NO_WITHHOLD = <T>(sequence: T) => ({
  sequence,
  withheldForConsentCount: 0,
  terminalWithheldForConsent: false,
});

const RATE_TABLE = {
  // TODO(CMS-fixture): the published FY per-diem amounts replace these representative values.
  rhcDays1to60PerDiemCents: 20_000,
  rhcDays61PlusPerDiemCents: 16_000,
  chcHourlyRateCents: 6_250,
  ircPerDiemCents: 50_000,
  gipPerDiemCents: 100_000,
  // F-211 labor shares (wage index is 1.0000 here, so they do not move any price in this suite).
  rhcLaborShare: "0.6600",
  chcLaborShare: "0.6600",
  ircLaborShare: "0.5400",
  gipLaborShare: "0.6400",
} as const;

/** The tenant-entered visit-charge schedule (per 15-minute unit) every scenario bills visits from unless it overrides. */
const VISIT_CHARGES = {
  effectiveFrom: "2025-01-01",
  effectiveTo: null,
  charges: {
    rn: 2_500,
    lpn: 2_400,
    chha: 1_500,
    msw: 3_000,
    pt: 3_500,
    ot: 3_400,
    slp: 3_300,
  },
} as const;

/** One trivial always-pass rule so the initial validation run executes deterministically (all_pass). */
const trivialPassRule: Rule = {
  key: "test.always_pass",
  version: 1,
  category: "perDiemClass",
  title: "always pass",
  description: "test rule",
  severity: "error",
  regulatoryRequired: false,
  check: () => pass("test.always_pass", "error", "ok"),
};

function buildRegistry(): BillingRuleRegistry {
  const registry = new BillingRuleRegistry();
  registry.registerRule(trivialPassRule);
  registry.freeze();
  return registry;
}

/** Build a full assembly seam bundle with happy-path defaults; `overrides` swaps in scenario-specific ports. */
function buildSeams(overrides: Partial<ClaimAssemblySeams> = {}): ClaimAssemblySeams {
  const seams: ClaimAssemblySeams = {
    patientPayer: {
      medicarePrimaryForRange: async () => ({ patientPayerId: "pp-1", medicarePrimary: true }),
      medicarePrimaryForRangeInTransaction: async () => ({
        patientPayerId: "pp-1",
        medicarePrimary: true,
      }),
    },
    admission: {
      resolveForRange: async () => ({
        admissionId: "adm-1",
        hospiceAdmissionDate: "2025-11-01",
        dischargeDate: null,
        dischargeReason: null,
        deceasedDate: null,
        placeOfDeath: null,
        transferOut: null,
      }),
    },
    electionPeriods: {
      coveringRange: async () => [
        {
          electionPeriodId: "ep-1",
          sequence: 1,
          effectiveFrom: "2025-10-01",
          effectiveTo: null,
          revoked: false,
          revocationDate: null,
        },
      ],
    },
    certifications: { forPatient: async () => [] },
    faceToFace: { forPatient: async () => [] },
    levelOfCare: {
      periodsInRange: async () => [
        {
          levelOfCarePeriodId: "loc-1",
          levelOfCare: "routine_home_care",
          from: "2025-11-01",
          to: "2025-11-07",
          chcDocumentedHours: null,
          gipAdmissionCriteriaDocumented: null,
        },
      ],
    },
    billableEncounters: {
      forRange: async () => [
        { encounterId: "enc-bill", serviceDate: "2025-11-03", billability: "billable" },
        {
          encounterId: "enc-cosign",
          serviceDate: "2025-11-04",
          billability: "awaiting_cosignature",
        },
      ],
    },
    diagnoses: { forRange: async () => NO_WITHHOLD([]) },
    signedEncounters: { inWindow: async () => [] },
    evvCompliance: { bracketsForEncounters: async () => [] },
    mdm: {
      resolveProviderEntity: async () => ({
        ccn: "123456",
        macJurisdiction: "ngs_j6",
        cbsaCode: null,
      }),
      resolveClinicalParticipants: async () => ({
        attending: null,
        hospicePhysician: null,
        placeOfService: "home",
      }),
    },
    terminology: {
      resolveForClaim: async () => ({ valueSetMembership: {}, icd10Billable: {} }),
    },
    capProjection: {
      // Default: M26 unavailable → cap rules warn-skip (preserves the pre-bind assertions). Scenario tests
      // override with an `ok` projection to exercise the live cap rules.
      projectionForOrg: async () => ({
        status: "unavailable",
        aggregateProjectedCents: null,
        aggregateCapCents: null,
        pctOfCap: null,
        ipuWithinCap: null,
      }),
      projectionForPatient: async () => ({
        status: "unavailable",
        projectedCapCents: null,
        capLimitCents: null,
        withinCap: null,
      }),
    },
    referenceData: {
      perDiemRateTable: async () => RATE_TABLE,
      chcHourlyRateCents: async () => 6_000,
      wageIndexForCcn: async () => ({ factorDecimal: "1.0000", cbsaCode: null }),
      activeSequestrationPolicy: async () => ({
        sequestrationPolicyId: "seq-1",
        percentage: "2.00",
        effectiveFrom: "2025-01-01",
        effectiveTo: null,
      }),
      visitChargeVersions: async () => [VISIT_CHARGES],
    },
    ruleRegistry: buildRegistry(),
    outbox: {
      publish: async (_tx, event) => {
        store.emitted.push(event);
      },
    },
    now: () => new Date("2025-11-10T00:00:00.000Z"),
    ...overrides,
  };
  return seams;
}

const REQUEST = {
  providerEntityId: "pe-1",
  patientId: "pat-1",
  serviceFrom: "2025-11-01",
  serviceTo: "2025-11-07",
  tob: "812",
} as const;

beforeEach(() => store.reset());
afterEach(() => vi.clearAllMocks());

describe("D15 — non-Medicare-primary window is rejected before any write", () => {
  it("revalidates the payer through the claim transaction and refuses a changed row (#877)", async () => {
    const seams = buildSeams({
      patientPayer: {
        medicarePrimaryForRange: async () => ({
          patientPayerId: "pp-before",
          medicarePrimary: true,
        }),
        medicarePrimaryForRangeInTransaction: async () => ({
          patientPayerId: "pp-after",
          medicarePrimary: true,
        }),
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);

    await expect(svc.assemble(ACTOR, REQUEST)).rejects.toMatchObject({
      code: "NON_MEDICARE_PRIMARY_PAYER",
      statusCode: 409,
    });
    expect(store.claims.size).toBe(0);
  });

  it("rejects NON_MEDICARE_PRIMARY_PAYER and persists nothing", async () => {
    const seams = buildSeams({
      patientPayer: {
        medicarePrimaryForRange: async () => ({ patientPayerId: "pp-1", medicarePrimary: false }),
        medicarePrimaryForRangeInTransaction: async () => null,
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await expect(svc.assemble(ACTOR, REQUEST)).rejects.toMatchObject({
      code: "NON_MEDICARE_PRIMARY_PAYER",
    });
    expect(store.claims.size).toBe(0);
    expect(store.lines).toHaveLength(0);
    expect(store.emitted).toHaveLength(0);
  });

  it("names the Original Medicare coverage a Medicare Advantage enrollee needs (#772)", async () => {
    const seams = buildSeams({
      patientPayer: {
        medicarePrimaryForRange: async () => ({
          patientPayerId: "pp-ma",
          medicarePrimary: false,
          medicareAdvantageEnrollee: true,
        }),
        medicarePrimaryForRangeInTransaction: async () => null,
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await expect(svc.assemble(ACTOR, REQUEST)).rejects.toMatchObject({
      code: "MEDICARE_ADVANTAGE_NEEDS_ORIGINAL_MEDICARE_COVERAGE",
      statusCode: 409,
    });
    expect(store.claims.size).toBe(0);
  });

  it("points a commercial-primary refusal at Module 41 (ADR-0100)", async () => {
    const seams = buildSeams({
      patientPayer: {
        medicarePrimaryForRange: async () => ({ patientPayerId: "pp-1", medicarePrimary: false }),
        medicarePrimaryForRangeInTransaction: async () => null,
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await expect(svc.assemble(ACTOR, REQUEST)).rejects.toThrow(/Module 41/);
  });

  it("rejects when no payer resolution is returned at all (fail-closed)", async () => {
    const seams = buildSeams({
      patientPayer: {
        medicarePrimaryForRange: async () => null,
        medicarePrimaryForRangeInTransaction: async () => null,
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await expect(svc.assemble(ACTOR, REQUEST)).rejects.toMatchObject({
      code: "NON_MEDICARE_PRIMARY_PAYER",
    });
  });
});

describe("AI-BLOCK (D13) — no AI principal may assemble a claim", () => {
  it("rejects an ai_* actor before reading any seam", async () => {
    const seams = buildSeams();
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await expect(
      svc.assemble({ ...ACTOR, actorKind: "ai_copilot" }, REQUEST),
    ).rejects.toMatchObject({ code: "AI_ACTOR_FORBIDDEN" });
    expect(store.claims.size).toBe(0);
  });
});

describe("server-authoritative assembly — produces claim + lines + perDiemClass in one logical unit", () => {
  it("does not treat a later-dated draft as a prior claim when assembling an earlier service window", async () => {
    // A preserved empty draft for a later date must not change this earlier claim from the first
    // interim bill. Validation already selects only claims whose serviceTo precedes this window.
    store.claims.set("future-empty-draft", {
      id: "future-empty-draft",
      organizationId: ORG,
      providerEntityId: "pe-1",
      patientId: "pat-1",
      admissionId: "adm-1",
      state: "draft",
      tob: "812",
      serviceFrom: "2025-11-05",
      serviceTo: "2025-11-05",
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, buildSeams());

    await svc.assemble(ACTOR, {
      ...REQUEST,
      serviceFrom: "2025-11-01",
      serviceTo: "2025-11-01",
    });

    const assembled = [...store.claims.values()].find((claim) => claim.id !== "future-empty-draft");
    expect(assembled?.tob).toBe("812");
    expect(store.claims.get("future-empty-draft")).toBeDefined();
    expect(store.claims.size).toBe(2);
  });

  it("derives the HIPPS lines + penny-exact money and persists the whole aggregate together", async () => {
    const seams = buildSeams();
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);

    const res = await svc.assemble(ACTOR, REQUEST);

    // Response shape: a DRAFT claim with one all-RHC days-1-7 segment over the 7-day window.
    expect(res.state).toBe("DRAFT");
    expect(res.lineCount).toBe(1);
    expect(res.perDiemClassCode).toBe("R1000");
    // 7 days × $200.00 wage-adjusted (factor 1.0000) = $1,400.00.
    expect(res.totalChargeCents).toBe(140_000);
    expect(res.initialValidationOutcome).toBe("all_pass");

    // The whole aggregate landed in the one unit of work.
    expect(store.claims.size).toBe(1);
    const claim = [...store.claims.values()][0];
    expect(claim.state).toBe("draft");
    expect(claim.totalChargeCents).toBe(140_000);
    // Sequestration 2.00% over the gross: net expected = 140000 − round(140000 × 0.02) = 137200.
    expect(claim.totalExpectedPaymentCents).toBe(137_200);
    expect(claim.sequestrationPolicyId).toBe("seq-1");

    expect(store.lines).toHaveLength(1);
    expect(store.lines[0].revenueCode).toBe("0651"); // RHC
    expect(store.lines[0].unitCount).toBe(7);
    expect(store.lines[0].unitRateCents).toBe(20_000); // wage-adjusted per-diem, server-derived
    expect(store.lines[0].lineChargeCents).toBe(140_000);

    expect(store.perDiemClass).toHaveLength(1);
    expect(store.perDiemClass[0].rhcDays1to60).toBe(7);
    expect(store.perDiemClass[0].rhcDays61Plus).toBe(0);

    // The initial §11.A validation run executed (the trivial pass rule) + recorded the result.
    expect(store.runs.size).toBe(1);
    const run = [...store.runs.values()][0];
    expect(run.trigger).toBe("initial_assembly");
    expect(run.outcome).toBe("all_pass");
    expect(run.rulesExecuted).toBe(1);
    expect(store.results.size).toBe(1);

    // The creation history row (NULL → draft) + the §4.10 outbox emit, same unit of work (D2).
    expect(store.history).toHaveLength(1);
    expect(store.history[0].fromState).toBeNull();
    expect(store.history[0].toState).toBe("draft");
    expect(store.emitted.map((e: { eventName: string }) => e.eventName)).toContain(
      "m23.claim.draft_created",
    );
  });

  it("ignores any client-supplied line data — lines are HIPPS-derived only (server-authoritative)", async () => {
    const seams = buildSeams();
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);

    // A malicious/legacy client tacks lines + an inflated charge onto the request body; all ignored.
    const tampered = {
      ...REQUEST,
      lines: [{ revenueCode: "9999", unitRateCents: 999_999, unitCount: 1 }],
      totalChargeCents: 1,
    } as unknown as typeof REQUEST;

    const res = await svc.assemble(ACTOR, tampered);
    expect(res.lineCount).toBe(1);
    expect(res.totalChargeCents).toBe(140_000);
    expect(store.lines[0].revenueCode).toBe("0651");
    expect(store.lines[0].unitRateCents).toBe(20_000);
  });
});

describe("D10 — cosignature-wait visits are excluded from the assembled line backing set (no retroactive add)", () => {
  it("only billable encounters back a line; awaiting_cosignature is omitted entirely", async () => {
    const seams = buildSeams();
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);

    await svc.assemble(ACTOR, REQUEST);

    expect(store.lines).toHaveLength(1);
    const backing: string[] = store.lines[0].backingEncounterIds;
    expect(backing).toContain("enc-bill");
    expect(backing).not.toContain("enc-cosign"); // D10: the cosignature-wait visit is never auto-added
  });
});

/** A billable, in-person RN visit whose delivery mode the clinician confirmed — eligible for the SIA. */
const rnVisit = (encounterId: string, serviceDate: string, durationMinutes: number) => ({
  encounterId,
  serviceDate,
  billability: "billable" as const,
  discipline: "rn",
  encounterType: "routine_visit",
  durationMinutes,
  modality: "in_person" as const,
  modalityConfirmed: true,
});

/** An admission whose stay ended in a death at home on `deceasedDate` (status 40, occurrence code 55). */
const DEATH_ADMISSION = (deceasedDate: string) => ({
  admissionId: "adm-1",
  hospiceAdmissionDate: "2025-09-01",
  dischargeDate: deceasedDate,
  dischargeReason: "death",
  deceasedDate,
  placeOfDeath: "home",
  transferOut: null,
});
const RHC_PERIODS = [
  {
    levelOfCarePeriodId: "loc-1",
    levelOfCare: "routine_home_care",
    from: "2025-09-01",
    to: "2025-10-31",
    chcDocumentedHours: null,
    gipAdmissionCriteriaDocumented: null,
  },
];
const SIA_CLAIM = {
  orgId: "org-1",
  providerEntityId: "pe-1",
  patientId: "pat-1",
  serviceFrom: "2025-09-25",
  serviceTo: "2025-10-05",
};

describe("SIA add-on across Oct 1 — priced with the fiscal year of the death date", () => {
  /** A claim Sep 25 - Oct 5 (2025) with a death on `deceasedDate`, an RN visit in the SIA window, and per-year inputs. */
  const crossingSeams = (
    deceasedDate: string,
    chcCalls: unknown[],
    opts: {
      locTo?: string;
      /** wageIndexForCcn answer by fiscal-year start; absent key = the default 1.0000 */
      providerIndex?: Record<number, string | null>;
      /** wageIndexForArea answer by fiscal-year start */
      areaIndex?: Record<number, string | null>;
      withVisits?: boolean;
    } = {},
  ) => {
    const base = buildSeams();
    return buildSeams({
      admission: {
        // The claim that ENDS the stay in a death: only it carries status 40/41/42 and can be paid an SIA.
        resolveForRange: async () => ({
          admissionId: "adm-1",
          hospiceAdmissionDate: "2025-09-01",
          dischargeDate: deceasedDate,
          dischargeReason: "death",
          deceasedDate,
          placeOfDeath: "home",
          transferOut: null,
        }),
      },
      electionPeriods: {
        coveringRange: async () => [
          {
            electionPeriodId: "ep-1",
            sequence: 1,
            effectiveFrom: "2025-09-01",
            effectiveTo: null,
            revoked: false,
            revocationDate: null,
          },
        ],
      },
      levelOfCare: {
        periodsInRange: async () => [
          {
            levelOfCarePeriodId: "loc-1",
            levelOfCare: "routine_home_care",
            from: "2025-09-25",
            to: opts.locTo ?? "2025-10-05",
            chcDocumentedHours: null,
            gipAdmissionCriteriaDocumented: null,
          },
        ],
      },
      // M8 hands the SIA the same billable encounters the visit lines come from, now with the confirmed modality.
      billableEncounters: {
        forRange: async () =>
          opts.withVisits === false ? [] : [rnVisit("rn-1", deceasedDate, 120)],
      },
      referenceData: {
        ...base.referenceData,
        perDiemRateTable: async (_mac, fiscalYearStarting) =>
          fiscalYearStarting === 2024
            ? RATE_TABLE
            : { ...RATE_TABLE, rhcDays1to60PerDiemCents: 21_000 },
        wageIndexForCcn: async (_ccn, fiscalYearStarting) => {
          const answer = opts.providerIndex?.[fiscalYearStarting];
          return answer === null ? null : { factorDecimal: answer ?? "1.0000", cbsaCode: null };
        },
        chcHourlyRateCents: async (fiscalYearStarting, wageIndexFactor, scope) => {
          chcCalls.push([fiscalYearStarting, wageIndexFactor, scope.serviceFrom]);
          return fiscalYearStarting === 2024 ? 6_000 : 7_000;
        },
      },
      cbsa: {
        // The same reported code, a different published index per fiscal year.
        wageIndexForArea: async (_code, fiscalYearStarting) =>
          opts.areaIndex && fiscalYearStarting in opts.areaIndex
            ? (opts.areaIndex[fiscalYearStarting] ?? null)
            : fiscalYearStarting === 2024
              ? "0.9000"
              : "1.2000",
        areasFor: async () => ({
          residence: {
            status: "resolved",
            cbsaCode: "99938",
            areaKind: "rural",
            countyFips: "41059",
            via: "zip",
            wageIndex: "0.9000", // the claim-end (or, for a Sep 30 claim, FY2025-start) index
          },
          facility: null,
        }),
      },
    });
  };
  const CROSSING = { ...REQUEST, serviceFrom: "2025-09-25", serviceTo: "2025-10-05" };

  it("a death on Oct 3 prices SIA with the second fiscal year's CHC rate, area index and rate-table date", async () => {
    const chcCalls: unknown[] = [];
    await buildClaimAssemblyService(
      makeFakeDb() as never,
      crossingSeams("2025-10-03", chcCalls),
    ).assemble(ACTOR, CROSSING);
    expect(chcCalls).toEqual([[2025, "1.2000", "2025-10-03"]]);
    // 120 min of RN at the FY2026 hourly rate 7000: 2h x 7000
    expect(store.sia[0].siaAddOnCents).toBe(14_000);
  });

  it("a death in September prices SIA with the first fiscal year", async () => {
    const chcCalls: unknown[] = [];
    await buildClaimAssemblyService(
      makeFakeDb() as never,
      crossingSeams("2025-09-28", chcCalls),
    ).assemble(ACTOR, CROSSING);
    expect(chcCalls).toEqual([[2024, "0.9000", "2025-09-25"]]);
    expect(store.sia[0].siaAddOnCents).toBe(12_000); // 2h x 6000
  });

  const ENDS_SEP_30 = { ...REQUEST, serviceFrom: "2025-09-25", serviceTo: "2025-09-30" };

  it("a claim ending Sep 30 with a death on Oct 1 carries NO SIA: the add-on rides the claim that ends in the death (Medicare adjusts September)", async () => {
    const chcCalls: unknown[] = [];
    await buildClaimAssemblyService(
      makeFakeDb() as never,
      crossingSeams("2025-10-01", chcCalls, { locTo: "2025-09-30" }),
    ).assemble(ACTOR, ENDS_SEP_30);
    expect(chcCalls).toEqual([]); // nothing priced, no rate read
    expect(store.sia).toHaveLength(0);
    expect(store.claims.size).toBe(1);
  });

  it("fails closed with a typed 422 when the death year's provider index is missing", async () => {
    await expect(
      buildClaimAssemblyService(
        makeFakeDb() as never,
        crossingSeams("2025-10-03", [], { providerIndex: { 2025: null } }),
      ).assemble(ACTOR, CROSSING),
    ).rejects.toMatchObject({ code: "WAGE_INDEX_UNAVAILABLE", statusCode: 422 });
    expect(store.claims.size).toBe(0);
  });

  it("fails closed with a typed 422 when the death year's area index is missing", async () => {
    await expect(
      buildClaimAssemblyService(
        makeFakeDb() as never,
        crossingSeams("2025-10-03", [], { areaIndex: { 2025: null } }),
      ).assemble(ACTOR, CROSSING),
    ).rejects.toMatchObject({ code: "WAGE_INDEX_AREA_UNRESOLVED", statusCode: 422 });
    expect(store.claims.size).toBe(0);
  });

  it("a death on Sep 30 stays in the first fiscal year; a death on Oct 1 moves to the second, on a claim spanning both", async () => {
    const sep: unknown[] = [];
    await buildClaimAssemblyService(
      makeFakeDb() as never,
      crossingSeams("2025-09-30", sep),
    ).assemble(ACTOR, CROSSING);
    expect(sep).toEqual([[2024, "0.9000", "2025-09-25"]]);

    store.reset();
    const oct: unknown[] = [];
    await buildClaimAssemblyService(
      makeFakeDb() as never,
      crossingSeams("2025-10-01", oct),
    ).assemble(ACTOR, CROSSING);
    expect(oct).toEqual([[2025, "1.2000", "2025-10-01"]]);
  });

  it("does not resolve any SIA wage index when no SIA is payable (an all-inpatient deceased claim with an unresolved residence assembles)", async () => {
    const chcCalls: unknown[] = [];
    const base = crossingSeams("2025-10-03", chcCalls, { withVisits: false });
    const seams = buildSeams({
      ...base,
      levelOfCare: {
        periodsInRange: async () => [
          {
            levelOfCarePeriodId: "loc-gip",
            levelOfCare: "general_inpatient_care",
            from: "2025-09-25",
            to: "2025-10-05",
            chcDocumentedHours: null,
            gipAdmissionCriteriaDocumented: true,
          },
        ],
      },
      cbsa: {
        wageIndexForArea: async () => "1.0000",
        areasFor: async () => ({
          residence: { status: "unresolved", reason: "zip_unknown" }, // never needed: all care is inpatient
          facility: {
            status: "resolved",
            cbsaCode: "99938",
            areaKind: "rural",
            countyFips: "41059",
            via: "zip",
            wageIndex: "1.0000",
          },
        }),
      },
    });
    await buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, CROSSING);
    expect(store.claims.size).toBe(1);
    expect(chcCalls).toEqual([]); // no SIA payable -> no CHC rate read, no residence index needed
    expect(store.sia).toHaveLength(0);
  });

  it("the revalidation path (the same computeClaimSia) resolves nothing and cannot 422 when no SIA is payable", async () => {
    const untouched = () => {
      throw new Error("no rate or index may be read when no SIA is payable");
    };
    const seams = {
      referenceData: { chcHourlyRateCents: untouched, wageIndexForCcn: untouched },
    } as never;
    const facts = {
      admission: DEATH_ADMISSION("2025-10-03"),
      mdmResolution: { placeOfService: "home" },
      resolvedPeriods: [],
      resolvedLoc: RHC_PERIODS,
      billableEncounters: [],
      fiscalYearPricing: new Map(), // an unresolved residence would have thrown had the factor been resolved
    } as never;
    await expect(computeClaimSia(seams, facts, SIA_CLAIM)).resolves.toBeNull();
  });

  it("explains a missing add-on: a death claim whose only RN visit was a phone call gets a zero-payable snapshot and reads no rate", async () => {
    const untouched = () => {
      throw new Error("no rate or index may be read when nothing is payable");
    };
    const seams = {
      referenceData: { chcHourlyRateCents: untouched, wageIndexForCcn: untouched },
    } as never;
    const phoneCall = { ...rnVisit("rn-phone", "2025-10-03", 60), modality: "telephonic" as const };
    const facts = {
      admission: DEATH_ADMISSION("2025-10-03"),
      mdmResolution: { placeOfService: "home" },
      resolvedPeriods: [],
      resolvedLoc: RHC_PERIODS,
      billableEncounters: [phoneCall],
      fiscalYearPricing: new Map(),
    } as never;
    const sia = await computeClaimSia(seams, facts, SIA_CLAIM);
    expect(sia?.result.present).toBe(false);
    expect(sia?.result.hasCandidateVisits).toBe(true);
    expect(sia?.pricing).toBeNull();
    expect(sia?.result.evaluation.visits[0]?.excluded).toBe("modality_telephonic");
  });

  it("an interim claim (the death is after its service-to date) carries no SIA, however many visits it has", async () => {
    const facts = {
      admission: DEATH_ADMISSION("2025-10-20"),
      mdmResolution: { placeOfService: "home" },
      resolvedPeriods: [],
      resolvedLoc: RHC_PERIODS,
      billableEncounters: [rnVisit("rn-1", "2025-10-03", 60)],
      fiscalYearPricing: new Map(),
    } as never;
    await expect(computeClaimSia({} as never, facts, SIA_CLAIM)).resolves.toBeNull();
  });

  it("a death in the first days of the next month tells billing the prior claim moves, without adding it to this claim", async () => {
    // Claim Oct 1-31; death Oct 3 -> the window [Sep 27, Oct 3] starts on the PRIOR (September) claim.
    const priorVisit = rnVisit("rn-sep", "2025-09-30", 60);
    const seams = {
      billableEncounters: { forRange: async () => [priorVisit] },
      levelOfCare: { periodsInRange: async () => RHC_PERIODS },
      referenceData: {
        chcHourlyRateCents: async () => 6_000,
        wageIndexForCcn: async () => ({ factorDecimal: "1.0000", cbsaCode: null }),
      },
    } as never;
    const facts = {
      admission: DEATH_ADMISSION("2025-10-03"),
      mdmResolution: { placeOfService: "home" },
      resolvedPeriods: [],
      resolvedLoc: RHC_PERIODS,
      billableEncounters: [rnVisit("rn-oct", "2025-10-02", 60)],
      fiscalYearStarting: 2025,
      fiscalYearPricing: new Map([[2025, { wageIndexFactorDecimal: "1.0000" }]]),
      rateScope: { orgId: "org-1", providerEntityId: "pe-1", serviceFrom: "2025-10-01" },
      pe: { ccn: "123456" },
      valueAreas: undefined,
    } as never;
    const sia = await computeClaimSia(seams, facts, {
      ...SIA_CLAIM,
      serviceFrom: "2025-10-01",
      serviceTo: "2025-10-31",
    });
    expect(sia?.result.paidUnits).toBe(4); // the October visit only
    expect(sia?.priorClaimAdvisory).toEqual({
      from: "2025-09-27",
      to: "2025-09-30",
      units: 4,
      cents: 6_000,
    });
  });

  it("an advisory-only claim is never blocked by a missing death-year rate: the advisory is just left unpriced (null, never a fabricated 0)", async () => {
    // Claim Oct 1-31, death Oct 3, and NO payable visit in October: only the September 30 visit earns units (on the
    // prior claim). The death year's CHC rate is unavailable, which would 422 a claim that PAYS the add-on itself.
    const seams = {
      billableEncounters: { forRange: async () => [rnVisit("rn-sep", "2025-09-30", 60)] },
      levelOfCare: { periodsInRange: async () => RHC_PERIODS },
      referenceData: {
        chcHourlyRateCents: async () => {
          throw new ChartWardenError("CHC_RATE_UNAVAILABLE", "no CHC rate for that year", 422);
        },
        wageIndexForCcn: async () => ({ factorDecimal: "1.0000", cbsaCode: null }),
      },
    } as never;
    const facts = {
      admission: DEATH_ADMISSION("2025-10-03"),
      mdmResolution: { placeOfService: "home" },
      resolvedPeriods: [],
      resolvedLoc: RHC_PERIODS,
      billableEncounters: [],
      fiscalYearStarting: 2025,
      fiscalYearPricing: new Map([[2025, { wageIndexFactorDecimal: "1.0000" }]]),
      rateScope: { orgId: "org-1", providerEntityId: "pe-1", serviceFrom: "2025-10-01" },
      pe: { ccn: "123456" },
      valueAreas: undefined,
    } as never;
    const sia = await computeClaimSia(seams, facts, {
      ...SIA_CLAIM,
      serviceFrom: "2025-10-01",
      serviceTo: "2025-10-31",
    });
    expect(sia?.result.present).toBe(false);
    expect(sia?.pricing).toBeNull();
    expect(sia?.priorClaimAdvisory).toEqual({
      from: "2025-09-27",
      to: "2025-09-30",
      units: 4,
      cents: null,
    });
  });

  it("a death claim at a hospice's own inpatient facility (Q5006) forecasts no add-on: its visits are reported weekly, not as lines the MAC could price from", async () => {
    const facts = {
      admission: DEATH_ADMISSION("2025-10-03"),
      resolvedPeriods: [],
      resolvedLoc: RHC_PERIODS,
      mdmResolution: { placeOfService: "ipu" }, // -> Q5006, the hospice's own inpatient facility
      billableEncounters: [rnVisit("rn-1", "2025-10-03", 60)],
      fiscalYearPricing: new Map(),
    } as never;
    await expect(computeClaimSia({} as never, facts, SIA_CLAIM)).resolves.toBeNull();
  });

  it("persists each segment's fiscal year and wage-index factor so the second-year math is reproducible", async () => {
    await buildClaimAssemblyService(
      makeFakeDb() as never,
      crossingSeams("2025-10-03", []),
    ).assemble(ACTOR, CROSSING);
    const segments = store.perDiemClass[0].segments as {
      dateFrom: string;
      wageIndexFiscalYear: number;
      wageIndexFactor: string;
    }[];
    expect(segments.map((s) => [s.dateFrom, s.wageIndexFiscalYear, s.wageIndexFactor])).toEqual([
      ["2025-09-25", 2024, "0.9000"],
      ["2025-10-01", 2025, "1.2000"],
    ]);
  });
});

describe("SIA add-on (D6) — a deceased patient's last-7-days RN/MSW care produces a sia_calculation row", () => {
  it("writes one sia_calculation; the add-on is expected PAYMENT, never a billed charge", async () => {
    const seams = buildSeams({
      admission: {
        resolveForRange: async () => ({
          ...DEATH_ADMISSION("2025-11-07"),
          hospiceAdmissionDate: "2025-11-01",
        }),
      },
      billableEncounters: { forRange: async () => [rnVisit("rn-1", "2025-11-06", 120)] },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);

    const res = await svc.assemble(ACTOR, REQUEST);

    expect(store.sia).toHaveLength(1);
    // 120 min = 8 fifteen-minute units, priced at the CHC hourly rate $60.00: 8 x $60.00 / 4 = $120.00.
    expect(store.sia[0].siaAddOnCents).toBe(12_000);
    expect(store.sia[0]).toMatchObject({
      paidUnits: 8,
      eligibleUnits: 8,
      truncatedUnits: 0,
      chcHourlyRateCents: 6_000,
    });
    // The billed total is the sum of the line charges only: the per-diem lines ($1,400.00) plus the RN visit line
    // (8 units x $25.00 = $200.00, informational). The SIA itself is payment the MAC derives from those visit
    // lines, never a charge (the 837I claim total must balance to its lines).
    expect(res.totalChargeCents).toBe(160_000);
    const claim = [...store.claims.values()][0];
    expect(claim.totalChargeCents).toBe(160_000);
    // Expected payment keeps the add-on: gross $1,520.00 less 2% sequestration ($30.40) = $1,489.60.
    expect(claim.totalExpectedPaymentCents).toBe(148_960);
  });

  it("writes NO sia_calculation for a living patient", async () => {
    const seams = buildSeams();
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    expect(store.sia).toHaveLength(0);
  });
});

describe("F-209 (#251) — the claim carries the real M7 diagnosis sequence", () => {
  const SEQ = [
    { position: 1, code: "C34.90", relationship: "terminal" as const },
    { position: 2, code: "J44.9", relationship: "related" as const },
    { position: 3, code: "I10", relationship: "unrelated" as const },
  ];

  it("threads the sequence into the validation context, the terminology call, and terminal-only line pointers", async () => {
    let seenSequence: unknown = null;
    const registry = new BillingRuleRegistry();
    registry.registerRule({
      ...trivialPassRule,
      key: "test.capture_sequence",
      check: (ctx) => {
        seenSequence = ctx.claim.icd10Sequence;
        return pass("test.capture_sequence", "error", "ok");
      },
    });
    registry.freeze();
    const terminologyCalls: Array<readonly string[] | undefined> = [];
    const forRange = vi.fn(async () => NO_WITHHOLD(SEQ));
    const seams = buildSeams({
      ruleRegistry: registry,
      diagnoses: { forRange },
      terminology: {
        resolveForClaim: async (_org, _asOf, codes) => {
          terminologyCalls.push(codes);
          return { valueSetMembership: {}, icd10Billable: {} };
        },
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);

    expect(forRange).toHaveBeenCalledWith(ORG, "pat-1", {
      from: REQUEST.serviceFrom,
      to: REQUEST.serviceTo,
    });
    expect(terminologyCalls).toEqual([["C34.90", "J44.9", "I10"]]);
    expect(seenSequence).toEqual(SEQ);
    expect(store.lines.length).toBeGreaterThan(0);
    for (const line of store.lines) expect(line.icdPointerPositions).toEqual([1]);
  });

  it("with no diagnoses: empty sequence, empty pointers (the icd10_sequencing rule reports the gap honestly)", async () => {
    const seams = buildSeams();
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    for (const line of store.lines) expect(line.icdPointerPositions).toEqual([]);
  });

  it("F-214: threads the withheld-for-consent summary (count + terminal flag, never codes) into the validation context", async () => {
    let seen: unknown = null;
    const registry = new BillingRuleRegistry();
    registry.registerRule({
      ...trivialPassRule,
      key: "test.capture_withheld",
      check: (ctx) => {
        seen = {
          n: ctx.claim.diagnosesWithheldForConsent,
          t: ctx.claim.terminalDiagnosisWithheldForConsent,
        };
        return pass("test.capture_withheld", "error", "ok");
      },
    });
    registry.freeze();
    const seams = buildSeams({
      ruleRegistry: registry,
      diagnoses: {
        forRange: async () => ({
          sequence: [{ position: 1, code: "J44.9", relationship: "related" as const }],
          withheldForConsentCount: 1,
          terminalWithheldForConsent: true,
        }),
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    expect(seen).toEqual({ n: 1, t: true });
    // The withheld terminal is not replaced: a `related` diagnosis is never promoted, so no line points at it.
    for (const line of store.lines) expect(line.icdPointerPositions).toEqual([]);
  });

  it("propagates an unbound diagnoses seam fail-closed (never reads as 'no diagnoses')", async () => {
    const seams = buildSeams({
      diagnoses: {
        forRange: async () => {
          throw new Error("SEAM_UNBOUND");
        },
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await expect(svc.assemble(ACTOR, REQUEST)).rejects.toThrow("SEAM_UNBOUND");
    expect(store.claims.size).toBe(0);
  });
});

describe("F-212 - no sequestration policy fails CLOSED with an actionable error (never a silent 0% / 2% default)", () => {
  it("names the service date, the provider entity, the route and the permission, and persists nothing", async () => {
    const seams = buildSeams({
      referenceData: {
        perDiemRateTable: async () => RATE_TABLE,
        chcHourlyRateCents: async () => 6_000,
        wageIndexForCcn: async () => ({ factorDecimal: "1.0000", cbsaCode: null }),
        activeSequestrationPolicy: async () => null,
        visitChargeVersions: async () => [],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    const err = await svc.assemble(ACTOR, REQUEST).then(
      () => null,
      (e: unknown) => e as { code: string; statusCode: number; message: string },
    );
    expect(err).toMatchObject({ code: "SEQUESTRATION_POLICY_UNAVAILABLE", statusCode: 422 });
    expect(err?.message).toContain("POST /api/v1/billing/sequestration-policies");
    expect(err?.message).toContain("billing.sequestration_policy.edit");
    expect(store.claims.size).toBe(0);
  });
});

describe("F-213 (#252) — placeOfService is resolved over the whole claim range and drives the line Q-code", () => {
  it.each([
    ["home", "Q5001"],
    ["alf", "Q5002"],
    ["ltc", "Q5003"],
    ["snf", "Q5004"],
    ["hospital", "Q5005"],
    ["ipu", "Q5006"],
    ["ltch", "Q5007"],
    ["psych", "Q5008"],
    [null, "Q5009"],
  ] as const)("resolved placeOfService %s -> every line Q-code %s", async (pos, qCode) => {
    const resolve = vi.fn(async () => ({
      attending: null,
      hospicePhysician: null,
      placeOfService: pos,
    }));
    const seams = buildSeams({
      mdm: { ...buildSeams().mdm, resolveClinicalParticipants: resolve },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    // The resolver gets the WHOLE service range (a range can span a move), not just serviceFrom.
    expect(resolve).toHaveBeenCalledWith(ORG, "pat-1", REQUEST.serviceFrom, {
      from: REQUEST.serviceFrom,
      to: REQUEST.serviceTo,
    });
    expect(store.lines.length).toBeGreaterThan(0);
    for (const line of store.lines) expect(line.qCode).toBe(qCode);
  });
});

describe("two-tier RHC carry-over — our earlier stay + another hospice's days from HETS (ch. 11 §30.2)", () => {
  const readmission = {
    admissionId: "adm-1",
    hospiceAdmissionDate: "2025-11-01",
    rhcPriorHospiceDays: 11,
    // Our stay 09/20–09/30 (11 days, gap 32 to 11/01).
    rhcPriorStays: [{ admissionId: "adm-0", startedOn: "2025-09-20", endedOn: "2025-09-30" }],
    dischargeDate: null,
    dischargeReason: null,
    deceasedDate: null,
    placeOfDeath: null,
    transferOut: null,
  };

  it("prices the claim with the merged count and records the basis + chain on per_diem_rate_calculation", async () => {
    // Arrange: a fresh HETS check shows another hospice 08/01–09/15 (46 days, gap 5 to our stay).
    store.eligibilityChecks.push({
      id: "11111111-1111-4111-8111-111111111111",
      organizationId: ORG,
      patientId: REQUEST.patientId,
      asOfServiceDate: "2025-11-01",
      outcome: "active_part_a",
      checkedAt: new Date("2025-11-05T00:00:00.000Z"),
      staleAt: new Date("2025-12-05T00:00:00.000Z"),
      parsedPayload: {
        hospicePeriods: [
          {
            kind: "benefit_period",
            periodNumber: 1,
            startDate: "2025-08-01",
            endDate: "2025-09-15",
            hospiceNpi: "1649726464",
            revocationOrDischargeDate: "2025-09-15",
            revocationCode: "1",
            daysUsed: 46,
          },
        ],
        hospiceHistoryTruncated: false,
      },
    });
    const svc = buildClaimAssemblyService(
      makeFakeDb() as never,
      buildSeams({ admission: { resolveForRange: async () => readmission } }),
    );

    // Act
    await svc.assemble(ACTOR, REQUEST);

    // Assert: 46 + 11 = 57 prior days → 11/01–11/03 are days 58–60 (high), 11/04–11/07 low.
    expect(store.perDiemClass[0].rhcDays1to60).toBe(3);
    expect(store.perDiemClass[0].rhcDays61Plus).toBe(4);
    expect(store.perDiemClass[0].rhcCarryOver).toMatchObject({
      priorDays: 57,
      basis: "hets_merged",
      startsAtDay: 58,
      hetsCheck: { ageDays: 5, stale: false },
      chain: [
        { source: "hets", hospiceNpi: "1649726464", countedDays: 46 },
        { source: "internal", ref: "adm-0", countedDays: 11 },
      ],
    });
  });

  it("falls back to our own stays (basis internal_only) when no HETS check is on file", async () => {
    const svc = buildClaimAssemblyService(
      makeFakeDb() as never,
      buildSeams({ admission: { resolveForRange: async () => readmission } }),
    );
    await svc.assemble(ACTOR, REQUEST);
    expect(store.perDiemClass[0].rhcCarryOver).toMatchObject({
      priorDays: 11,
      basis: "internal_only",
    });
    expect(store.perDiemClass[0].rhcDays1to60).toBe(7);
  });
});

describe("CMS ch. 11 §30.3 — every visit by hospice staff is its own dated, 15-minute-unit claim line", () => {
  const visit = (over: Record<string, unknown>) => ({
    encounterId: "enc-rn",
    serviceDate: "2025-11-03",
    billability: "billable" as const,
    discipline: "rn",
    encounterType: "routine_visit",
    durationMinutes: 45,
    modality: "in_person" as const,
    modalityConfirmed: true,
    ...over,
  });

  it("emits a 0551/G0299 line (3 units) after the per-diem line, backed by the visit's encounter", async () => {
    const seams = buildSeams({
      billableEncounters: { forRange: async () => [visit({})] },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);

    const res = await svc.assemble(ACTOR, REQUEST);

    expect(store.lines).toHaveLength(2);
    expect(store.lines[0].revenueCode).toBe("0651");
    expect(store.lines[1]).toMatchObject({
      lineNumber: 2,
      revenueCode: "0551",
      hcpcsCode: "G0299",
      serviceDateFrom: "2025-11-03",
      serviceDateTo: "2025-11-03",
      unitCount: 3,
      levelOfCare: "routine_home_care",
      levelOfCarePeriodId: "loc-1",
      backingEncounterIds: ["enc-rn"],
      modifiers: [],
    });
    expect(res.lineCount).toBe(2);
  });

  it("bills a visit line at the tenant's charge per 15-minute unit; the total is the sum of the line charges and expected payment is untouched", async () => {
    const seams = buildSeams({
      billableEncounters: { forRange: async () => [visit({})] }, // 45 minutes = 3 units, RN
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    const res = await svc.assemble(ACTOR, REQUEST);

    expect(store.lines[1]).toMatchObject({
      unitCount: 3,
      unitRateCents: 2_500,
      lineChargeCents: 7_500,
    });
    const sum = store.lines.reduce(
      (s: number, l: { lineChargeCents: number }) => s + l.lineChargeCents,
      0,
    );
    expect(res.totalChargeCents).toBe(140_000 + 7_500);
    expect(res.totalChargeCents).toBe(sum);
    // The informational visit charge never reaches the payment: gross $1,400.00 less 2% sequestration.
    expect([...store.claims.values()][0].totalExpectedPaymentCents).toBe(137_200);
  });

  it("looks the charge up per visit date and discipline from the schedule version covering that date", async () => {
    const seams = buildSeams({
      referenceData: {
        ...buildSeams().referenceData,
        visitChargeVersions: async () => [
          {
            ...VISIT_CHARGES,
            effectiveTo: "2025-11-03",
            charges: { ...VISIT_CHARGES.charges, rn: 2_000 },
          },
          {
            ...VISIT_CHARGES,
            effectiveFrom: "2025-11-04",
            charges: { ...VISIT_CHARGES.charges, rn: 2_200 },
          },
        ],
      },
      billableEncounters: {
        forRange: async () => [
          visit({ encounterId: "a", serviceDate: "2025-11-03", durationMinutes: 15 }),
          visit({ encounterId: "b", serviceDate: "2025-11-05", durationMinutes: 15 }),
        ],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    expect(store.lines.slice(1).map((l: { unitRateCents: number }) => l.unitRateCents)).toEqual([
      2_000, 2_200,
    ]);
  });

  it("fails closed (422 VISIT_CHARGE_MISSING) naming the disciplines, not the encounters, when a billed discipline has no charge", async () => {
    const seams = buildSeams({
      referenceData: {
        ...buildSeams().referenceData,
        visitChargeVersions: async () => [
          { ...VISIT_CHARGES, charges: { ...VISIT_CHARGES.charges, pt: null, msw: null } },
        ],
      },
      billableEncounters: {
        forRange: async () => [
          visit({ encounterId: "e1" }), // rn: has a charge
          visit({ encounterId: "e2", discipline: "pt", encounterType: "pt_visit" }),
          visit({ encounterId: "e3", discipline: "msw", encounterType: "msw_followup" }),
        ],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    const err = await svc.assemble(ACTOR, REQUEST).then(
      () => null,
      (e: unknown) => e as { code: string; statusCode: number; message: string },
    );
    expect(err).toMatchObject({ code: "VISIT_CHARGE_MISSING", statusCode: 422 });
    expect(err?.message).toContain("msw, pt");
    expect(err?.message).toContain("POST /api/v1/billing/visit-charge-schedules");
    expect(err?.message).toContain("billing.visit_charge.admin");
    expect(err?.message).not.toContain("e2");
    expect(store.claims.size).toBe(0);
  });

  it("fails closed when no schedule exists at all, but needs none for a claim with no visit lines", async () => {
    const noSchedule = {
      ...buildSeams().referenceData,
      visitChargeVersions: async () => [],
    };
    const withVisit = buildSeams({
      referenceData: noSchedule,
      billableEncounters: { forRange: async () => [visit({})] },
    });
    await expect(
      buildClaimAssemblyService(makeFakeDb() as never, withVisit).assemble(ACTOR, REQUEST),
    ).rejects.toMatchObject({ code: "VISIT_CHARGE_MISSING" });

    store.reset();
    const noVisit = buildSeams({ referenceData: noSchedule }); // only the cosign-wait encounter: no visit lines
    const res = await buildClaimAssemblyService(makeFakeDb() as never, noVisit).assemble(
      ACTOR,
      REQUEST,
    );
    expect(res.lineCount).toBe(1);
  });

  it("keeps an LPN visit (G0300), an aide visit (0571/G0156) and a social-work call (0569) distinct", async () => {
    const seams = buildSeams({
      billableEncounters: {
        forRange: async () => [
          visit({ encounterId: "e1", discipline: "lpn", encounterType: "lpn_visit" }),
          visit({ encounterId: "e2", discipline: "chha", encounterType: "chha_visit" }),
          visit({
            encounterId: "e3",
            discipline: "msw",
            encounterType: "telephonic",
            durationMinutes: 20,
            modality: "telephonic" as const,
          }),
        ],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);

    const visits = store.lines
      .slice(1)
      .map((l: { revenueCode: string; hcpcsCode: string }) => [l.revenueCode, l.hcpcsCode]);
    expect(visits).toEqual([
      ["0551", "G0300"],
      ["0571", "G0156"],
      ["0569", "G0155"],
    ]);
  });

  it("builds no visit line for an awaiting-cosignature visit, a chaplain visit or a reader without disciplines", async () => {
    const seams = buildSeams({
      billableEncounters: {
        forRange: async () => [
          visit({ encounterId: "a", billability: "awaiting_cosignature" }),
          visit({ encounterId: "b", discipline: "chaplain", encounterType: "chaplain_visit" }),
          { encounterId: "c", serviceDate: "2025-11-03", billability: "billable" as const },
        ],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    expect(store.lines).toHaveLength(1);
  });

  it("assembles WITHOUT the line (never guessing units) when a billable visit has no documented duration, and warns", async () => {
    const registry = new BillingRuleRegistry();
    registry.registerRule(billing.visitLinesReportable);
    registry.freeze();
    const seams = buildSeams({
      ruleRegistry: registry,
      billableEncounters: {
        forRange: async () => [
          visit({ durationMinutes: 0 }),
          visit({ encounterId: "enc-ok", durationMinutes: 30 }),
        ],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);

    const res = await svc.assemble(ACTOR, REQUEST);

    // The claim assembled: the per-diem line plus ONLY the documented visit.
    expect(res.initialValidationOutcome).toBe("all_pass"); // a warning never fails the run
    type StoredLine = { backingEncounterIds: string[]; revenueCode: string };
    const stored = store.lines as StoredLine[];
    expect(stored.map((l) => l.backingEncounterIds)).toContainEqual(["enc-ok"]);
    expect(
      stored.some((l) => l.backingEncounterIds.includes("enc-rn") && l.revenueCode === "0551"),
    ).toBe(false);
    // …and the skipped visit is surfaced as a warning naming the encounter id only.
    const warning = [...store.results.values()].find(
      (r: { ruleKey: string }) => r.ruleKey === "visit_lines_reportable",
    );
    expect(warning).toMatchObject({ outcome: "warn", severity: "warn" });
    expect(warning.remediation.defects).toEqual([
      expect.objectContaining({
        code: "VISIT_DURATION_MISSING",
        refs: { encounterId: "enc-rn" },
      }),
    ]);
  });

  it("does not guess visit lines at an inpatient hospice facility (Q5006 weekly reporting is deferred)", async () => {
    const seams = buildSeams({
      billableEncounters: { forRange: async () => [visit({})] },
      mdm: {
        ...buildSeams().mdm,
        resolveClinicalParticipants: async () => ({
          attending: null,
          hospicePhysician: null,
          placeOfService: "ipu",
        }),
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    expect(store.lines).toHaveLength(1);
    expect(store.lines[0].revenueCode).toBe("0651");
  });
});

describe("CMS ch. 11 §30.3 — continuous home care (0652) is one dated line per day in 15-minute units", () => {
  const chcSeams = () =>
    buildSeams({
      levelOfCare: {
        periodsInRange: async () => [
          {
            levelOfCarePeriodId: "loc-chc",
            levelOfCare: "continuous_home_care",
            from: "2025-11-01",
            to: "2025-11-02",
            chcDocumentedHours: 10,
            gipAdmissionCriteriaDocumented: null,
          },
        ],
      },
    });

  it("bills 10 documented hours as 40 units at a quarter of the hourly rate", async () => {
    const svc = buildClaimAssemblyService(makeFakeDb() as never, chcSeams());
    await svc.assemble(ACTOR, { ...REQUEST, serviceTo: "2025-11-02" });

    expect(store.lines).toHaveLength(2);
    for (const line of store.lines) {
      expect(line.revenueCode).toBe("0652");
      expect(line.unitCount).toBe(40);
      // $62.50/h x labor-share-adjusted at wage index 1.0000 = 6250c/h -> 1562.5 -> 1563c per quarter hour.
      expect(line.unitRateCents).toBe(1_563);
      expect(line.lineChargeCents).toBe(40 * 1_563);
    }
  });

  it("keeps the claim total equal to the line charges while expected payment stays on the exact hourly basis", async () => {
    const svc = buildClaimAssemblyService(makeFakeDb() as never, chcSeams());
    const res = await svc.assemble(ACTOR, { ...REQUEST, serviceTo: "2025-11-02" });

    expect(res.totalChargeCents).toBe(2 * 40 * 1_563);
    const claim = [...store.claims.values()][0];
    // 2 days x 10h x $62.50 = $1,250.00 gross; 2% sequestration -> $1,225.00.
    expect(claim.totalExpectedPaymentCents).toBe(122_500);
  });
});

describe("837I claim header — physician NPIs (UB-04 FL 76 attending / FL 78 certifying)", () => {
  const physician = (npi: string) => ({
    npi,
    status: "active" as const,
    licenseUnexpiredOnServiceDates: true,
  });

  it("persists the attending NPI and a different certifying NPI on the claim", async () => {
    const seams = buildSeams({
      mdm: {
        ...buildSeams().mdm,
        resolveClinicalParticipants: async () => ({
          attending: physician("1234567893"),
          hospicePhysician: physician("1982736455"),
          placeOfService: "home",
        }),
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    await svc.assemble(ACTOR, REQUEST);
    const claim = [...store.claims.values()][0];
    expect(claim.attendingPhysicianNpi).toBe("1234567893");
    expect(claim.certifyingPhysicianNpi).toBe("1982736455");
  });

  it("keeps the end-of-period CBSA for the whole claim and takes each fiscal year's own index for it", async () => {
    const base = buildSeams();
    const areasCalls: unknown[] = [];
    const seams = buildSeams({
      admission: {
        resolveForRange: async (...args) =>
          ({
            ...((await base.admission.resolveForRange(...args)) as object),
            hospiceAdmissionDate: "2025-09-01",
          }) as never,
      },
      electionPeriods: {
        coveringRange: async () => [
          {
            electionPeriodId: "ep-1",
            sequence: 1,
            effectiveFrom: "2025-09-01",
            effectiveTo: null,
            revoked: false,
            revocationDate: null,
          },
        ],
      },
      levelOfCare: {
        periodsInRange: async () => [
          {
            levelOfCarePeriodId: "loc-1",
            levelOfCare: "routine_home_care",
            from: "2025-09-29",
            to: "2025-10-02",
            chcDocumentedHours: null,
            gipAdmissionCriteriaDocumented: null,
          },
        ],
      },
      billableEncounters: { forRange: async () => [] },
      referenceData: {
        ...base.referenceData,
        perDiemRateTable: async (_mac, fiscalYearStarting) =>
          fiscalYearStarting === 2024
            ? RATE_TABLE
            : { ...RATE_TABLE, rhcDays1to60PerDiemCents: 21_000 },
      },
      cbsa: {
        // The same published code, a different index per fiscal year.
        wageIndexForArea: async (_code, fiscalYearStarting) =>
          fiscalYearStarting === 2024 ? "0.9000" : "1.2000",
        areasFor: async (...args) => {
          areasCalls.push(args);
          return {
            residence: {
              status: "resolved",
              cbsaCode: "99938",
              areaKind: "rural",
              countyFips: "41059",
              via: "zip",
              wageIndex: "0.9000", // the claim-end fiscal year's (the period ends 2025-10-02 -> 2025)
            },
            facility: null,
          };
        },
      },
    });
    await buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, {
      ...REQUEST,
      serviceFrom: "2025-09-29",
      serviceTo: "2025-10-02",
    });
    const rhc = store.lines.filter((l: { revenueCode: string }) => l.revenueCode === "0651");
    expect(
      rhc.map((l: { unitCount: number; unitRateCents: number }) => [l.unitCount, l.unitRateCents]),
    ).toEqual([
      [2, 18_680], // 29-30 Sep: 20000 x (0.66 x 0.9 + 0.34) - FY2025's index for the reported code
      [2, 23_772], // 1-2 Oct: 21000 x (0.66 x 1.2 + 0.34) - FY2026's index for the SAME code
    ]);
    expect(areasCalls).toHaveLength(1); // one end-of-period resolution (value codes), none per fiscal-year part
    expect([...store.claims.values()][0].valueCodes).toEqual([{ code: "61", cbsaCode: "99938" }]);
  });

  // #713 (S13) - a claim across the real FY2026 -> FY2027 boundary (2026-10-01), priced with the CMS FY2027 national
  // reference rate and the seeded Oregon rural index of each year (migration 1058: 99938 = 1.0209 FY2026,
  // 1.0285 FY2027). The FY2026 national rates are not on file, so that year's rate is a synthetic round number; the
  // RHC labor share 0.66 is a synthetic tenant entry. Source register: docs/audits/billing-e2e/FY2027_CMS_SOURCE_REGISTER.md.
  it("a claim straddling 2026-10-01 splits its days and prices each side with its own fiscal year's rate and index", async () => {
    const base = buildSeams();
    const fy2027Rhc = billing.CMS_NATIONAL_RATES_FY2027.hqrpCompliant.rhcDays1to60PerDiemCents;
    expect(fy2027Rhc).toBe(23_633); // golden: $236.33
    const seams = buildSeams({
      admission: {
        resolveForRange: async (...args) =>
          ({
            ...((await base.admission.resolveForRange(...args)) as object),
            hospiceAdmissionDate: "2026-09-01",
          }) as never,
      },
      electionPeriods: {
        coveringRange: async () => [
          {
            electionPeriodId: "ep-1",
            sequence: 1,
            effectiveFrom: "2026-09-01",
            effectiveTo: null,
            revoked: false,
            revocationDate: null,
          },
        ],
      },
      levelOfCare: {
        periodsInRange: async () => [
          {
            levelOfCarePeriodId: "loc-1",
            levelOfCare: "routine_home_care",
            from: "2026-09-28",
            to: "2026-10-03",
            chcDocumentedHours: null,
            gipAdmissionCriteriaDocumented: null,
          },
        ],
      },
      billableEncounters: { forRange: async () => [] },
      referenceData: {
        ...base.referenceData,
        perDiemRateTable: async (_mac, fiscalYearStarting) => ({
          ...RATE_TABLE,
          rhcDays1to60PerDiemCents: fiscalYearStarting === 2025 ? 20_000 : fy2027Rhc,
        }),
      },
      cbsa: {
        wageIndexForArea: async (_code, fiscalYearStarting) =>
          fiscalYearStarting === 2025 ? "1.0209" : "1.0285",
        areasFor: async () => ({
          residence: {
            status: "resolved",
            cbsaCode: "99938",
            areaKind: "rural",
            countyFips: "41059",
            via: "zip",
            wageIndex: "1.0285",
          },
          facility: null,
        }),
      },
    });
    await buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, {
      ...REQUEST,
      serviceFrom: "2026-09-28",
      serviceTo: "2026-10-03",
    });
    const rhc = store.lines.filter((l: { revenueCode: string }) => l.revenueCode === "0651");
    expect(
      rhc.map((l: { unitCount: number; unitRateCents: number }) => [l.unitCount, l.unitRateCents]),
    ).toEqual([
      [3, 20_276], // 28-30 Sep, FY2026: 20000 x (0.66 x 1.0209 + 0.34)
      [3, 24_078], // 1-3 Oct, FY2027: 23633 x (0.66 x 1.0285 + 0.34)
    ]);
    const segments = store.perDiemClass[0].segments as {
      dateFrom: string;
      wageIndexFiscalYear: number;
      wageIndexFactor: string;
    }[];
    expect(segments.map((s) => [s.dateFrom, s.wageIndexFiscalYear, s.wageIndexFactor])).toEqual([
      ["2026-09-28", 2025, "1.0209"],
      ["2026-10-01", 2026, "1.0285"],
    ]);
  });

  it("prices a home level of care with the beneficiary's area index, not the provider's", async () => {
    const seams = buildSeams({
      cbsa: {
        wageIndexForArea: async () => "1.0000",
        areasFor: async () => ({
          residence: {
            status: "resolved",
            cbsaCode: "99938",
            areaKind: "rural",
            countyFips: "41059",
            via: "zip",
            wageIndex: "0.8000", // differs from the provider's "1.0000"
          },
          facility: null,
        }),
      },
    });
    await buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, REQUEST);
    expect(store.lines[0].unitRateCents as number).toBeLessThan(20_000); // the provider-index price
    expect([...store.claims.values()][0].valueCodes).toEqual([{ code: "61", cbsaCode: "99938" }]);
  });

  it("refuses to price when the beneficiary's area has no resolved index (never the provider's)", async () => {
    const seams = buildSeams({
      cbsa: {
        wageIndexForArea: async () => "1.0000",
        areasFor: async () => ({
          residence: { status: "unresolved", reason: "zip_unknown" },
          facility: null,
        }),
      },
    });
    await expect(
      buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, REQUEST),
    ).rejects.toMatchObject({ code: "WAGE_INDEX_AREA_UNRESOLVED", statusCode: 422 });
    expect(store.claims.size).toBe(0);
  });

  it("prices a claim crossing Oct 1 with each day's own fiscal year (rate table and wage index)", async () => {
    const base = buildSeams();
    const seams = buildSeams({
      admission: {
        resolveForRange: async (...args) =>
          ({
            ...((await base.admission.resolveForRange(...args)) as object),
            hospiceAdmissionDate: "2025-09-01",
          }) as never,
      },
      electionPeriods: {
        coveringRange: async () => [
          {
            electionPeriodId: "ep-1",
            sequence: 1,
            effectiveFrom: "2025-09-01",
            effectiveTo: null,
            revoked: false,
            revocationDate: null,
          },
        ],
      },
      levelOfCare: {
        periodsInRange: async () => [
          {
            levelOfCarePeriodId: "loc-1",
            levelOfCare: "routine_home_care",
            from: "2025-09-29",
            to: "2025-10-02",
            chcDocumentedHours: null,
            gipAdmissionCriteriaDocumented: null,
          },
        ],
      },
      billableEncounters: { forRange: async () => [] },
      referenceData: {
        ...base.referenceData,
        // FY2025 (starting 2024) before Oct 1; FY2026 (starting 2025) from Oct 1 - a higher rate AND a higher index.
        perDiemRateTable: async (_mac, fiscalYearStarting) =>
          fiscalYearStarting === 2024
            ? RATE_TABLE
            : { ...RATE_TABLE, rhcDays1to60PerDiemCents: 21_000 },
        wageIndexForCcn: async (_ccn, fiscalYearStarting) => ({
          factorDecimal: fiscalYearStarting === 2024 ? "1.0000" : "1.1000",
          cbsaCode: null,
        }),
      },
    });
    await buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, {
      ...REQUEST,
      serviceFrom: "2025-09-29",
      serviceTo: "2025-10-02",
    });
    const rhc = store.lines.filter((l: { revenueCode: string }) => l.revenueCode === "0651");
    expect(
      rhc.map((l: { unitCount: number; unitRateCents: number }) => [l.unitCount, l.unitRateCents]),
    ).toEqual([
      [2, 20_000], // 29-30 Sep: FY2025 table, index 1.0000
      [2, 22_386], // 1-2 Oct: FY2026 table 21000 x (0.66 x 1.1 + 0.34), index 1.1000
    ]);
  });

  it("hands the cbsa reader the claim's inpatient dates, and refuses to price a GIP day with an unresolved facility", async () => {
    const seen: unknown[] = [];
    const seams = buildSeams({
      levelOfCare: {
        periodsInRange: async () => [
          {
            levelOfCarePeriodId: "loc-1",
            levelOfCare: "routine_home_care",
            from: "2025-11-01",
            to: "2025-11-04",
            chcDocumentedHours: null,
            gipAdmissionCriteriaDocumented: null,
          },
          {
            levelOfCarePeriodId: "loc-2",
            levelOfCare: "general_inpatient_care",
            from: "2025-11-05",
            to: "2025-11-07",
            chcDocumentedHours: null,
            gipAdmissionCriteriaDocumented: true,
          },
        ],
      },
      cbsa: {
        wageIndexForArea: async () => "1.0000",
        areasFor: async (_org, _patient, _range, stays) => {
          seen.push(stays);
          return {
            residence: {
              status: "resolved",
              cbsaCode: "99938",
              areaKind: "rural",
              countyFips: "41059",
              via: "zip",
              wageIndex: "1.0000",
            },
            facility: { status: "unresolved", reason: "ambiguous_facility" },
          };
        },
      },
    });
    await expect(
      buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, REQUEST),
    ).rejects.toMatchObject({ code: "WAGE_INDEX_AREA_UNRESOLVED" });
    expect(seen[0]).toEqual([
      { levelOfCarePeriodId: "loc-2", from: "2025-11-05", to: "2025-11-07" },
    ]);
  });

  it("records the admission type and point of origin from the M6 admission on the claim", async () => {
    const base = buildSeams();
    const seams = buildSeams({
      admission: {
        resolveForRange: async (...args) =>
          ({
            ...((await base.admission.resolveForRange(...args)) as object),
            admissionTypeCode: "3",
            admissionSourceCode: "1",
          }) as never,
      },
    });
    await buildClaimAssemblyService(makeFakeDb() as never, seams).assemble(ACTOR, REQUEST);
    const claim = [...store.claims.values()][0];
    expect(claim.admissionTypeCode).toBe("3");
    expect(claim.admissionSourceCode).toBe("1");
  });

  it("leaves the admission codes null when the admission has none (never a default)", async () => {
    await buildClaimAssemblyService(makeFakeDb() as never, buildSeams()).assemble(ACTOR, REQUEST);
    const claim = [...store.claims.values()][0];
    expect(claim.admissionTypeCode).toBeNull();
    expect(claim.admissionSourceCode).toBeNull();
  });

  it("leaves the NPIs null when the physicians are unresolved (never a guess)", async () => {
    const svc = buildClaimAssemblyService(makeFakeDb() as never, buildSeams());
    await svc.assemble(ACTOR, REQUEST);
    const claim = [...store.claims.values()][0];
    expect(claim.attendingPhysicianNpi).toBeNull();
    expect(claim.certifyingPhysicianNpi).toBeNull();
  });
});

describe("the line-reading default rules accept an assembled claim that carries visit lines", () => {
  it("level-of-care, place-of-service, modifier and total-balance rules all pass over a 0551/G0299 visit line", async () => {
    const registry = new BillingRuleRegistry();
    for (const rule of [
      billing.levelOfCareCoherence,
      billing.placeOfServiceConsistency,
      billing.modifierCodesValid,
      billing.claimTotalMatchesLines,
    ]) {
      registry.registerRule(rule);
    }
    registry.freeze();
    const seams = buildSeams({
      ruleRegistry: registry,
      billableEncounters: {
        forRange: async () => [
          {
            encounterId: "enc-rn",
            serviceDate: "2025-11-03",
            billability: "billable" as const,
            discipline: "rn",
            encounterType: "routine_visit",
            durationMinutes: 45,
            modality: "in_person",
            modalityConfirmed: true,
          },
        ],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    const res = await svc.assemble(ACTOR, REQUEST);
    expect(store.lines).toHaveLength(2);
    expect(res.initialValidationOutcome).toBe("all_pass");
  });
});

describe("claim_total_matches_lines — the assembled claim always balances (SIA included)", () => {
  it("passes the real rule for a deceased patient with an SIA add-on", async () => {
    const registry = new BillingRuleRegistry();
    registry.registerRule(billing.claimTotalMatchesLines);
    registry.freeze();
    const seams = buildSeams({
      ruleRegistry: registry,
      admission: {
        resolveForRange: async () => ({
          admissionId: "adm-1",
          hospiceAdmissionDate: "2025-11-01",
          dischargeDate: null,
          dischargeReason: null,
          deceasedDate: "2025-11-07",
          placeOfDeath: null,
          transferOut: null,
        }),
      },
      signedEncounters: {
        inWindow: async () => [
          {
            encounterId: "rn-1",
            serviceDate: "2025-11-06",
            discipline: "RN",
            signed: true,
            cosignRequired: false,
            cosigned: false,
            durationMinutes: 120,
          },
        ],
      },
    });
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seams);
    const res = await svc.assemble(ACTOR, REQUEST);
    expect(res.initialValidationOutcome).toBe("all_pass");
  });
});

describe("claim assembly — physician name + diagnosis snapshot (migration 1068)", () => {
  const physician = (npi: string, firstName: string, lastName: string) => ({
    npi,
    firstName,
    lastName,
    status: "active" as const,
    licenseUnexpiredOnServiceDates: true,
  });
  const dx = (
    position: number,
    code: string,
    relationship: "terminal" | "related" | "unrelated",
  ) => ({
    position,
    code,
    relationship,
  });

  const seamsWith = (
    attending: ReturnType<typeof physician> | null,
    hospicePhysician: ReturnType<typeof physician> | null,
    sequence: ReturnType<typeof dx>[] = [],
  ) =>
    buildSeams({
      diagnoses: { forRange: async () => NO_WITHHOLD(sequence) },
      mdm: {
        ...buildSeams().mdm,
        resolveClinicalParticipants: async () => ({
          attending,
          hospicePhysician,
          placeOfService: "home",
        }),
      },
    });

  it("persists both physicians' names and the ordered diagnosis snapshot on the claim", async () => {
    const svc = buildClaimAssemblyService(
      makeFakeDb() as never,
      seamsWith(
        physician("1234567893", "Ada", "Lovelace"),
        physician("1982736455", "Grace", "Hopper"),
        [dx(2, "J449", "related"), dx(1, "C3490", "terminal")],
      ),
    );
    await svc.assemble(ACTOR, REQUEST);
    const claim = [...store.claims.values()][0];
    expect(claim).toMatchObject({
      attendingPhysicianFirstName: "Ada",
      attendingPhysicianLastName: "Lovelace",
      certifyingPhysicianFirstName: "Grace",
      certifyingPhysicianLastName: "Hopper",
      diagnosisSnapshot: [
        { icd10Code: "C3490", sequence: 1, qualifier: "ABK" },
        { icd10Code: "J449", sequence: 2, qualifier: "ABF" },
      ],
    });
  });

  it("leaves the certifying name null when the certifying physician is the attending", async () => {
    const same = physician("1234567893", "Ada", "Lovelace");
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seamsWith(same, same));
    await svc.assemble(ACTOR, REQUEST);
    const claim = [...store.claims.values()][0];
    expect(claim.attendingPhysicianLastName).toBe("Lovelace");
    expect(claim.certifyingPhysicianNpi).toBeNull();
    expect(claim.certifyingPhysicianFirstName).toBeNull();
    expect(claim.certifyingPhysicianLastName).toBeNull();
  });

  it("writes an empty snapshot and no names when nothing was resolved", async () => {
    const svc = buildClaimAssemblyService(makeFakeDb() as never, seamsWith(null, null));
    await svc.assemble(ACTOR, REQUEST);
    const claim = [...store.claims.values()][0];
    expect(claim.attendingPhysicianFirstName).toBeNull();
    expect(claim.diagnosisSnapshot).toEqual([]);
  });
});
