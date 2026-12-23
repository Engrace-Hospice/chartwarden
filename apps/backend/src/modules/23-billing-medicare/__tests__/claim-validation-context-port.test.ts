import { noeTimeliness5d, type repositories } from "@chartwarden/billing";
// apps/backend/src/modules/23-billing-medicare/__tests__/claim-validation-context-port.test.ts — the production
// ValidationContextPort reads the admission's EFFECTIVE NOE. Before the fix it used
// `NoeRepository.findActiveByAdmission`, which excludes `ack_accepted` (that read means "still in flight"), so a
// claim whose NOE Medicare had ACCEPTED validated as "No Notice of Election".
//
// PARTIAL-mocks `@chartwarden/billing`'s data ports (the claim lines, the patient's claims, the NOE rows) with an
// in-memory NOE table that mirrors both repository reads' documented state filters; every pure derivation
// (facts, HIPPS, the rule) stays real. The SQL itself is proven live (`test:m23:noe-draft:live`).
import { describe, expect, it, vi } from "vitest";
import { buildClaimValidationContextPort } from "../services/claim-validation-context-port";
import { fixedValidationSeams } from "./_validation-seams-fixture";
import {
  type SyntheticNoeTestFixture,
  simulateSyntheticNoeTestEvidence,
  syntheticNoeTestEvidenceProvider,
} from "./synthetic-noe-test-evidence";

interface FakeNoe {
  readonly id: string;
  readonly admissionId: string;
  readonly state: string;
  readonly createdAt: Date;
  readonly windowBreachedAt: Date | null;
  readonly electionEffectiveDate: string;
  readonly acceptedAt: Date | null;
  readonly latestSubmissionId?: string | null;
  readonly latestAcknowledgmentId?: string | null;
  readonly payerStatusDate: string | null;
  readonly payerStatusDateSource: string | null;
  readonly correctsNoticeId?: string | null;
}
const NOES: FakeNoe[] = [];
const ACKS: {
  id: string;
  organizationId: string;
  submissionId: string;
  ackReceivedAt: Date;
  parsedPayload: unknown;
}[] = [];

vi.mock("@chartwarden/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chartwarden/billing")>();
  const latest = (rows: FakeNoe[]) =>
    [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
  class NoeRepository {
    async findActiveByAdmission(admissionId: string) {
      return latest(
        NOES.filter(
          (n) =>
            n.admissionId === admissionId &&
            !["ack_accepted", "cancelled", "ack_rejected"].includes(n.state),
        ),
      );
    }
    async findById(id: string) {
      return NOES.find((n) => n.id === id) ?? null;
    }
    async findEffectiveByAdmission(admissionId: string) {
      return latest(
        NOES.filter(
          (n) => n.admissionId === admissionId && !["cancelled", "ack_rejected"].includes(n.state),
        ),
      );
    }
    async listByOrgPage(_organizationId: string, filter: { admissionId?: string }) {
      return {
        items: NOES.filter((n) => !filter.admissionId || n.admissionId === filter.admissionId),
      };
    }
  }
  class ClaimLineRepository {
    async listForClaim() {
      return [];
    }
  }
  class ClaimAcknowledgmentRepository {
    async findById(id: string) {
      return ACKS.find((ack) => ack.id === id) ?? null;
    }
  }
  class ClaimRepository {
    async listByOrgPage() {
      return { items: [], nextCursor: null };
    }
  }
  class EligibilityCheckRepository {
    async findLatestResolvedForPatient() {
      return null;
    }
  }
  return {
    ...actual,
    repositories: {
      ...actual.repositories,
      NoeRepository,
      ClaimLineRepository,
      ClaimAcknowledgmentRepository,
      ClaimRepository,
      EligibilityCheckRepository,
    },
  };
});

const ADMISSION = "adm-1";

const CLAIM = {
  id: "claim-1",
  providerEntityId: "pe-1",
  patientId: "pat-1",
  admissionId: ADMISSION,
  tob: "812",
  serviceFrom: "2025-11-01",
  serviceTo: "2025-11-15",
  replacesClaimId: null,
  totalChargeCents: 0,
} as unknown as repositories.ClaimRecord;

async function noeRuleFor(
  rows: FakeNoe[],
  syntheticNoeEvidenceAuthorized?: (input: {
    organizationId: string;
    providerEntityId: string;
    admissionId: string;
    effectiveDate: string;
    validationAt: Date;
    runtimeProject: string;
    accountReference: string;
    routeFingerprint: string;
  }) => boolean,
  acknowledgments: (typeof ACKS)[number][] = [],
) {
  NOES.splice(0, NOES.length, ...rows);
  ACKS.splice(0, ACKS.length, ...acknowledgments);
  const port = buildClaimValidationContextPort({
    seams: fixedValidationSeams(
      { admissionId: ADMISSION, hospiceAdmissionDate: "2025-11-01" },
      new Date("2025-11-20T00:00:00.000Z"),
    ),
    eligibilityBound: false,
    now: () => new Date("2025-11-20T00:00:00.000Z"),
    ...(syntheticNoeEvidenceAuthorized ? { syntheticNoeEvidenceAuthorized } : {}),
  });
  const { context } = await port.build(
    {} as never,
    { organizationId: "org-1", userId: "u", membershipId: "m", actorKind: "user" } as never,
    CLAIM,
  );
  return {
    context,
    result: noeTimeliness5d.check(context, noeTimeliness5d.defaultParameters ?? {}),
  };
}

const SYNTHETIC_FIXTURE = {
  fixtureId: "m23-noe-fixture-001",
  organizationId: "org-1",
  providerEntityId: "pe-1",
  admissionId: ADMISSION,
  electionEffectiveDate: "2025-11-01",
  testClock: new Date("2025-11-20T00:00:00.000Z"),
  evidenceValidUntil: new Date("2025-11-20T00:15:00.000Z"),
  scenario: "accepted" as const,
};

async function syntheticNoeRuleFor(
  rows: FakeNoe[],
  fixture: SyntheticNoeTestFixture = SYNTHETIC_FIXTURE,
  provider = syntheticNoeTestEvidenceProvider(fixture),
) {
  NOES.splice(0, NOES.length, ...rows);
  const port = buildClaimValidationContextPort({
    seams: fixedValidationSeams(
      { admissionId: ADMISSION, hospiceAdmissionDate: "2025-11-01" },
      fixture.testClock,
    ),
    eligibilityBound: false,
    now: () => fixture.testClock,
    isolatedSyntheticNoeTestEvidence: provider,
  });
  const { context } = await port.build(
    {} as never,
    { organizationId: "org-1", userId: "u", membershipId: "m", actorKind: "user" } as never,
    CLAIM,
  );
  return {
    context,
    result: noeTimeliness5d.check(context, noeTimeliness5d.defaultParameters ?? {}),
  };
}

const noe = (
  state: string,
  createdAt: string,
  id = state,
  ack: Partial<
    Pick<
      FakeNoe,
      | "acceptedAt"
      | "payerStatusDate"
      | "payerStatusDateSource"
      | "correctsNoticeId"
      | "electionEffectiveDate"
    >
  > = {},
): FakeNoe => ({
  id,
  admissionId: ADMISSION,
  state,
  createdAt: new Date(createdAt),
  windowBreachedAt: null,
  electionEffectiveDate: "2025-11-01",
  acceptedAt: state === "ack_accepted" ? new Date("2025-11-03T15:00:00Z") : null,
  latestSubmissionId: state === "ack_accepted" ? "submission-1" : null,
  latestAcknowledgmentId: state === "ack_accepted" ? `${id}-ack` : null,
  payerStatusDate: state === "ack_accepted" ? "2025-11-03" : null,
  payerStatusDateSource: state === "ack_accepted" ? "277ca_stc02" : null,
  ...ack,
});

describe("ValidationContextPort — the admission's effective NOE", () => {
  it("an ACCEPTED NOE is the NOE (it validated as 'No Notice of Election' before)", async () => {
    const { context, result } = await noeRuleFor([noe("ack_accepted", "2025-11-02T00:00:00Z")]);
    expect(context.noe?.state).toBe("ack_accepted");
    expect(result.passed).toBe(true);
  });

  it("accepts an offline acknowledgment only when server authorization matches its exact runtime", async () => {
    const row = noe("ack_accepted", "2025-11-02T00:00:00Z", "offline-noe");
    const ack = {
      id: "offline-noe-ack",
      organizationId: "org-1",
      submissionId: "submission-1",
      ackReceivedAt: new Date("2025-11-09T00:00:00.000Z"),
      parsedPayload: {
        syntheticProvenance: {
          source: "offline_uat_contract",
          runtimeProject: "chartwarden-bil-uat1d-a1b2c3d4",
          accountReference: "synthetic-account-reference",
          routeFingerprint: "route-v1:fixture",
        },
      },
    };
    const acceptsExactRuntime = (input: { runtimeProject: string }) =>
      input.runtimeProject === "chartwarden-bil-uat1d-a1b2c3d4";
    const accepted = await noeRuleFor([row], acceptsExactRuntime, [ack]);
    expect(accepted.context.noe?.syntheticTestProvenance).toMatchObject({
      kind: "offline_uat_contract",
      accountReference: "synthetic-account-reference",
      routeFingerprint: "route-v1:fixture",
    });

    const refused = await noeRuleFor([row], acceptsExactRuntime, [
      {
        ...ack,
        parsedPayload: {
          syntheticProvenance: {
            source: "offline_uat_contract",
            runtimeProject: "chartwarden-bil-uat1d-other",
            accountReference: "synthetic-account-reference",
            routeFingerprint: "route-v1:fixture",
          },
        },
      },
    ]);
    expect(refused.context.noe).toBeNull();
    expect(refused.result.passed).toBe(false);

    const wrongSubmission = await noeRuleFor([row], acceptsExactRuntime, [
      { ...ack, submissionId: "unrelated-submission" },
    ]);
    expect(wrongSubmission.context.noe).toBeNull();
    expect(wrongSubmission.result.passed).toBe(false);
  });

  it("a rejected then re-filed and accepted NOE reads the accepted one", async () => {
    const { context } = await noeRuleFor([
      noe("ack_rejected", "2025-11-02T00:00:00Z"),
      noe("ack_accepted", "2025-11-03T00:00:00Z"),
    ]);
    expect(context.noe?.state).toBe("ack_accepted");
  });

  it("an in-flight NOE is still read (submitted, past the window → block)", async () => {
    const { context, result } = await noeRuleFor([noe("submitted", "2025-11-02T00:00:00Z")]);
    expect(context.noe?.state).toBe("submitted");
    expect(result.passed).toBe(false);
  });

  it("only cancelled / rejected NOEs → no NOE", async () => {
    const { context, result } = await noeRuleFor([
      noe("cancelled", "2025-11-02T00:00:00Z"),
      noe("ack_rejected", "2025-11-03T00:00:00Z"),
    ]);
    expect(context.noe).toBeNull();
    expect(result.passed).toBe(false);
    expect(result.message).toMatch(/No Notice of Election/);
  });

  it("a corrected NOE accepted late is judged on Medicare's date, from the original admission (OSC 77)", async () => {
    const { context, result } = await noeRuleFor([
      noe("ack_rejected", "2025-11-02T00:00:00Z", "rejected"),
      noe("ack_accepted", "2025-11-09T00:00:00Z", "corrected", {
        acceptedAt: new Date("2025-11-10T02:00:00Z"),
        payerStatusDate: "2025-11-09",
        payerStatusDateSource: "277ca_stc02",
        correctsNoticeId: "rejected",
      }),
    ]);
    expect(context.noe).toMatchObject({
      state: "ack_accepted",
      electionEffectiveDate: "2025-11-01",
      acceptedDate: "2025-11-09",
      acceptedDateSource: "277ca_stc02",
    });
    expect(result.passed).toBe(false);
    expect(result.severity).toBe("info");
    expect(result.annotations?.observed).toMatchObject({
      daysLate: 3,
      occurrenceSpanFrom: "2025-11-01",
      occurrenceSpanThrough: "2025-11-08",
    });
  });

  it("falls back to the day we received the acceptance when no payer date is recorded", async () => {
    const { context } = await noeRuleFor([
      noe("ack_accepted", "2025-11-02T00:00:00Z", "legacy", {
        acceptedAt: new Date("2025-11-04T12:00:00Z"),
        payerStatusDate: null,
        payerStatusDateSource: null,
      }),
    ]);
    expect(context.noe).toMatchObject({
      acceptedDate: "2025-11-04",
      acceptedDateSource: "receipt",
    });
  });

  it("a correction cannot move the clock later: an edited admission date still counts from the original", async () => {
    const { context, result } = await noeRuleFor([
      noe("ack_rejected", "2025-11-02T00:00:00Z", "rejected"),
      noe("ack_accepted", "2025-11-09T00:00:00Z", "corrected", {
        electionEffectiveDate: "2025-11-05",
        payerStatusDate: "2025-11-09",
        correctsNoticeId: "rejected",
      }),
    ]);
    expect(context.noe?.electionEffectiveDate).toBe("2025-11-01");
    expect(result.severity).toBe("info"); // still late (due 11-06)
  });

  it("uses scoped synthetic Test evidence only in the injected isolated validation composition", async () => {
    const { context, result } = await syntheticNoeRuleFor([]);
    expect(context.noe).toMatchObject({
      state: "ack_accepted",
      acceptedDate: "2025-11-03",
      acceptedDateSource: null,
      syntheticTestProvenance: {
        kind: "synthetic_test",
        fixtureId: SYNTHETIC_FIXTURE.fixtureId,
        intendedTransport: "test",
      },
    });
    expect(result.passed).toBe(true);
    expect(result.message).toContain("not payer evidence");
    expect(result.message).not.toMatch(/Medicare accepted|MAC accepted/);
  });

  it("leaves synthetic evidence unbound in the ordinary context composition", async () => {
    const { context, result } = await noeRuleFor([]);
    expect(context.noe).toBeNull();
    expect(result.passed).toBe(false);
  });

  it("does not let synthetic evidence replace any operational NOE history", async () => {
    const provider = vi.fn(syntheticNoeTestEvidenceProvider(SYNTHETIC_FIXTURE));
    const realAccepted = await syntheticNoeRuleFor(
      [noe("ack_accepted", "2025-11-02T00:00:00Z")],
      SYNTHETIC_FIXTURE,
      provider,
    );
    expect(realAccepted.context.noe?.syntheticTestProvenance).toBeUndefined();
    expect(provider).not.toHaveBeenCalled();

    const rejectedOnly = await syntheticNoeRuleFor(
      [noe("ack_rejected", "2025-11-02T00:00:00Z")],
      SYNTHETIC_FIXTURE,
      provider,
    );
    expect(rejectedOnly.context.noe).toBeNull();
    expect(rejectedOnly.result.passed).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });

  it("rejects cross-tenant and expired synthetic evidence before the rule can pass", async () => {
    const wrongTenantFixture = { ...SYNTHETIC_FIXTURE, organizationId: "org-other" };
    const crossTenant = await syntheticNoeRuleFor(
      [],
      wrongTenantFixture,
      syntheticNoeTestEvidenceProvider(wrongTenantFixture),
    );
    expect(crossTenant.context.noe).toBeNull();
    expect(crossTenant.result.passed).toBe(false);

    const wrongProviderFixture = { ...SYNTHETIC_FIXTURE, providerEntityId: "pe-other" };
    const wrongProvider = await syntheticNoeRuleFor(
      [],
      wrongProviderFixture,
      syntheticNoeTestEvidenceProvider(wrongProviderFixture),
    );
    expect(wrongProvider.context.noe).toBeNull();
    expect(wrongProvider.result.passed).toBe(false);

    const expiredFixture = {
      ...SYNTHETIC_FIXTURE,
      evidenceValidUntil: new Date("2025-11-19T23:59:59.000Z"),
    };
    const expired = await syntheticNoeRuleFor(
      [],
      expiredFixture,
      syntheticNoeTestEvidenceProvider(expiredFixture),
    );
    expect(expired.context.noe).toBeNull();
    expect(expired.result.passed).toBe(false);
  });

  it("keeps simulated rejection, missing acknowledgment, duplicate, and out-of-order events non-passing", async () => {
    const requests = {
      organizationId: SYNTHETIC_FIXTURE.organizationId,
      providerEntityId: SYNTHETIC_FIXTURE.providerEntityId,
      admissionId: SYNTHETIC_FIXTURE.admissionId,
      electionEffectiveDate: SYNTHETIC_FIXTURE.electionEffectiveDate,
      validationAt: SYNTHETIC_FIXTURE.testClock,
    };
    for (const scenario of [
      "rejected",
      "missing_acknowledgment",
      "duplicate_acknowledgment",
      "out_of_order_acknowledgment",
    ] as const) {
      const fixture = { ...SYNTHETIC_FIXTURE, scenario };
      const simulation = simulateSyntheticNoeTestEvidence(fixture, requests);
      if (scenario === "rejected" || scenario === "missing_acknowledgment") {
        expect(simulation.outcome).toBe("usable");
        expect(simulation.snapshot?.state).not.toBe("ack_accepted");
      } else {
        expect(simulation.outcome).toBe("refused");
        expect(simulation.snapshot).toBeNull();
      }
      const { result } = await syntheticNoeRuleFor(
        [],
        fixture,
        syntheticNoeTestEvidenceProvider(fixture),
      );
      expect(result.passed).toBe(false);
    }
  });

  it("derives a deterministic reducer-backed history with Test provenance and no payer-reported date", () => {
    const request = {
      organizationId: SYNTHETIC_FIXTURE.organizationId,
      providerEntityId: SYNTHETIC_FIXTURE.providerEntityId,
      admissionId: SYNTHETIC_FIXTURE.admissionId,
      electionEffectiveDate: SYNTHETIC_FIXTURE.electionEffectiveDate,
      validationAt: SYNTHETIC_FIXTURE.testClock,
    };
    const first = simulateSyntheticNoeTestEvidence(SYNTHETIC_FIXTURE, request);
    const second = simulateSyntheticNoeTestEvidence(SYNTHETIC_FIXTURE, request);
    expect(first).toEqual(second);
    expect(first.history.map((event) => event.event)).toEqual([
      "created",
      "assemble",
      "submit",
      "ack_999_accepted",
      "ack_277ca_accepted",
    ]);
    expect(first.history.every((event) => event.intendedTransport === "test")).toBe(true);
    expect(first.history.every((event) => event.payerReportedDate === null)).toBe(true);
    expect(first.history.every((event) => event.fixtureId === SYNTHETIC_FIXTURE.fixtureId)).toBe(
      true,
    );
    expect(new Set(first.history.map((event) => event.eventId)).size).toBe(first.history.length);
  });

  it("refuses synthetic history when admission, election date, or fixed test clock differs", () => {
    const request = {
      organizationId: SYNTHETIC_FIXTURE.organizationId,
      providerEntityId: SYNTHETIC_FIXTURE.providerEntityId,
      admissionId: SYNTHETIC_FIXTURE.admissionId,
      electionEffectiveDate: SYNTHETIC_FIXTURE.electionEffectiveDate,
      validationAt: SYNTHETIC_FIXTURE.testClock,
    };
    for (const mismatch of [
      { admissionId: "adm-other" },
      { electionEffectiveDate: "2025-11-02" },
      { validationAt: new Date("2025-11-20T00:00:01.000Z") },
    ]) {
      const result = simulateSyntheticNoeTestEvidence(SYNTHETIC_FIXTURE, {
        ...request,
        ...mismatch,
      });
      expect(result.outcome).toBe("refused");
      expect(result.refusalReason).toBe("scope_mismatch");
      expect(result.snapshot).toBeNull();
    }
  });

  it("uses late-NOE occurrence-span behavior without claiming payer acceptance", async () => {
    const fixture = {
      ...SYNTHETIC_FIXTURE,
      testClock: new Date("2025-11-08T00:00:00.000Z"),
      evidenceValidUntil: new Date("2025-11-08T00:15:00.000Z"),
      scenario: "late_acceptance" as const,
    };
    const { context, result } = await syntheticNoeRuleFor(
      [],
      fixture,
      syntheticNoeTestEvidenceProvider(fixture),
    );
    expect(context.noe?.acceptedDate).toBe("2025-11-07");
    expect(result.passed).toBe(false);
    expect(result.severity).toBe("info");
    expect(result.message).toContain("not payer evidence");
    expect(result.annotations?.observed).toMatchObject({
      occurrenceSpanCode: "77",
      occurrenceSpanFrom: "2025-11-01",
      occurrenceSpanThrough: "2025-11-06",
    });
  });
});
