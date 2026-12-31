import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rowsByTable = new Map<string, unknown[]>();

vi.mock("@chartwarden/tenancy", async () => {
  const actual = await vi.importActual<object>("@chartwarden/tenancy");
  const chain = (rows: unknown[]): unknown =>
    new Proxy(
      {},
      {
        get: (_target, prop) =>
          prop === "then"
            ? (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
                Promise.resolve(rows).then(resolve, reject)
            : () => chain(rows),
      },
    );
  return {
    ...actual,
    withOrgContext: async (
      _db: unknown,
      _context: unknown,
      fn: (tx: unknown) => Promise<unknown>,
    ) =>
      fn({
        select: () => ({
          from: (table: Parameters<typeof getTableName>[0]) =>
            chain(rowsByTable.get(getTableName(table)) ?? []),
        }),
      }),
  };
});

import { CH, type ClaimStatus, type ClearinghouseContext } from "@chartwarden/x12-837-client";
import { buildCommercialClaimStatusInquiryReader } from "./claim-status-inquiry";
import { buildCommercialClaimStatusService } from "./claim-status-service";

const ORG = "00000000-0000-4000-8000-000000000001";
const PROVIDER = "00000000-0000-4000-8000-000000000002";
const CLAIM = "00000000-0000-4000-8000-000000000003";
const SUBMISSION = "00000000-0000-4000-8000-000000000004";
const PAYER = "00000000-0000-4000-8000-000000000005";
const PCN = "CW-CLAIM-001";
const ACCOUNT =
  "stedi:credential-sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const actor = {
  organizationId: ORG,
  userId: "operator-1",
  billingScope: { all: true, providerEntityIds: [] },
};

function makeContext(usage: "test" | "production" = "production"): ClearinghouseContext {
  return {
    organizationId: ORG,
    providerEntityId: PROVIDER,
    payerId: PAYER,
    usage,
    billingNpi: "1234567893",
    correlationId: "status-test",
  };
}

function setup(
  options: {
    readonly accepted?: boolean;
    readonly status?: ClaimStatus["state"];
    readonly usage?: "test" | "production";
    readonly failure?: "credential" | "enrollment";
    readonly accountReference?: string | null;
    readonly sourceAccountReference?: string | null;
    readonly sourceUsage?: "test" | "production" | null;
  } = {},
) {
  rowsByTable.clear();
  rowsByTable.set("commercial_claim", [
    {
      id: CLAIM,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      patientId: "patient-1",
      claimControlNumber: PCN,
    },
  ]);
  rowsByTable.set("commercial_submission", [
    {
      id: SUBMISSION,
      claimId: CLAIM,
      organizationId: ORG,
      providerEntityId: PROVIDER,
      controlNumber: PCN,
      clearinghouseKey: "stedi",
      clearinghousePayerId: PAYER,
      clearinghouseAccountReference:
        options.sourceAccountReference === undefined ? ACCOUNT : options.sourceAccountReference,
      clearinghouseUsage: options.sourceUsage === undefined ? "production" : options.sourceUsage,
      status: "sent",
    },
  ]);
  rowsByTable.set("commercial_acknowledgment", options.accepted === false ? [] : [{ id: "ack-1" }]);
  const sent: { context: ClearinghouseContext; controlNumber: string }[] = [];
  const service = buildCommercialClaimStatusService({} as never, {
    caseload: { isInCaseload: async () => false },
    inquiries: {
      inquiryFor: async () => ({
        patientControlNumber: PCN,
        billingProvider: { organizationName: "Synthetic Hospice", npi: "1234567893" },
        subscriber: {
          memberId: "SYN-MEMBER-1",
          firstName: "Synthetic",
          lastName: "Patient",
          dateOfBirth: "1950-01-01",
        },
        serviceFrom: "2026-01-01",
        serviceTo: "2026-01-31",
      }),
    },
    binding: {
      vendor: "stedi",
      accountReference:
        options.accountReference === undefined ? ACCOUNT : (options.accountReference ?? undefined),
      transport: {
        fetchClaimStatus: async (context, controlNumber) => {
          sent.push({ context, controlNumber });
          if (options.failure === "credential") {
            return {
              ok: false as const,
              degraded: { code: CH.NOT_WIRED, reason: "Stedi rejected the platform credential" },
            };
          }
          if (options.failure === "enrollment") {
            return {
              ok: false as const,
              degraded: {
                code: CH.NOT_ENROLLED,
                reason: "the provider is not enrolled for this Stedi operation",
              },
            };
          }
          return {
            ok: true as const,
            data: {
              controlNumber,
              state: options.status ?? "pending",
              latest: null,
              match: "matched",
              categoryCode: options.status === "finalized_paid" ? "F1" : "P1",
              statusCode: options.status === "finalized_paid" ? "65" : "P1",
              payerClaimNumber: "PCN-PAYER-7",
              transactionControlNumber: "STEDI-TXN-1",
            } satisfies ClaimStatus,
          };
        },
      },
    },
    contexts: { contextFor: async () => makeContext(options.usage) },
    now: () => new Date("2026-12-09T12:00:00.000Z"),
  });
  return { service, sent };
}

describe("M41 claim-status service", () => {
  beforeEach(() => rowsByTable.clear());

  it("requires a payer-accepted sent submission and refuses Test-mode Stedi before transport", async () => {
    const unaccepted = setup({ accepted: false });
    await expect(unaccepted.service.capability(actor, CLAIM)).resolves.toMatchObject({
      available: false,
      reasonCode: "payer_not_accepted",
    });
    expect(unaccepted.sent).toHaveLength(0);

    const testMode = setup({ usage: "test" });
    await expect(testMode.service.request(actor, CLAIM)).resolves.toMatchObject({
      available: false,
      reasonCode: "production_only",
      result: "unsupported",
    });
    expect(testMode.sent).toHaveLength(0);
  });

  it("surfaces credential authorization and provider enrollment failures separately", async () => {
    await expect(
      setup({ failure: "credential" }).service.request(actor, CLAIM),
    ).resolves.toMatchObject({
      result: "unavailable",
      reasonCode: "credential_rejected",
    });
    await expect(
      setup({ failure: "enrollment" }).service.request(actor, CLAIM),
    ).resolves.toMatchObject({
      result: "unavailable",
      reasonCode: "payer_enrollment_required",
    });
  });

  it("requires persisted and current account and mode to match before sending a status inquiry", async () => {
    const noSource = setup({ sourceAccountReference: null });
    await expect(noSource.service.request(actor, CLAIM)).resolves.toMatchObject({
      available: false,
      reasonCode: "submission_source_unavailable",
    });
    expect(noSource.sent).toHaveLength(0);

    const differentAccount = setup({ accountReference: `${ACCOUNT}:rotated` });
    await expect(differentAccount.service.request(actor, CLAIM)).resolves.toMatchObject({
      available: false,
      reasonCode: "submission_account_changed",
    });
    expect(differentAccount.sent).toHaveLength(0);

    const differentMode = setup({ sourceUsage: "test" });
    await expect(differentMode.service.request(actor, CLAIM)).resolves.toMatchObject({
      available: false,
      reasonCode: "submission_mode_changed",
    });
    expect(differentMode.sent).toHaveLength(0);
  });

  it("builds transient inquiry demographics only from the claim's in-force primary coverage and scoped identities", async () => {
    rowsByTable.clear();
    rowsByTable.set("commercial_claim", [
      {
        id: CLAIM,
        organizationId: ORG,
        providerEntityId: PROVIDER,
        patientId: "patient-1",
        planId: "plan-1",
        primaryPatientPayerId: "coverage-1",
        claimControlNumber: PCN,
        payerIcn: "PAYER-ICN-1",
        payerClaimNumber: "PAYER-ICN-1",
        serviceFrom: "2026-01-01",
        serviceTo: "2026-01-31",
        planPayerId: PAYER,
      },
    ]);
    rowsByTable.set("commercial_payer_plan", [
      { id: "plan-1", organizationId: ORG, payerId: PAYER },
    ]);
    let coverageRead = false;
    const reader = buildCommercialClaimStatusInquiryReader({} as never, {
      coverage: {
        coveragesForPatient: async () => {
          coverageRead = true;
          return [
            {
              id: "coverage-1",
              patientId: "patient-1",
              payerId: PAYER,
              rank: 1,
              coverageKind: "commercial",
              subscriberId: "SYN-MEMBER-1",
              groupNumber: null,
              current: true,
              effectiveFrom: "2025-01-01",
              effectiveTo: null,
            },
          ];
        },
      },
      patients: () =>
        ({
          findById: async () => ({
            id: "patient-1",
            firstName: "Synthetic",
            lastName: "Patient",
            dateOfBirth: "1950-01-01",
            administrativeSex: "F",
            providerEntityId: PROVIDER,
          }),
        }) as never,
      providers: {
        providerForEligibility: async () => ({
          organizationName: "Synthetic Hospice",
          npi: "1234567893",
        }),
      },
      canonicalPayerX12Id: async (_organizationId, canonicalPayerId) =>
        canonicalPayerId === PAYER ? "CANONICAL-12M41" : null,
    });

    const inquiry = await reader.inquiryFor(
      { organizationId: ORG, providerEntityId: PROVIDER },
      CLAIM,
    );
    expect(coverageRead).toBe(true);
    expect(inquiry).toEqual({
      patientControlNumber: PCN,
      canonicalPayerId: "CANONICAL-12M41",
      payerClaimNumber: "PAYER-ICN-1",
      billingProvider: { organizationName: "Synthetic Hospice", npi: "1234567893" },
      subscriber: {
        memberId: "SYN-MEMBER-1",
        firstName: "Synthetic",
        lastName: "Patient",
        dateOfBirth: "1950-01-01",
        gender: "F",
      },
      serviceFrom: "2026-01-01",
      serviceTo: "2026-01-31",
    });
  });

  it("sends only persisted correlation facts and returns status without creating an acknowledgment", async () => {
    const { service, sent } = setup();
    await expect(service.request(actor, CLAIM)).resolves.toMatchObject({
      claimId: CLAIM,
      submissionId: SUBMISSION,
      clearinghouseKey: "stedi",
      payerId: PAYER,
      result: "matched",
      state: "pending",
      categoryCode: "P1",
      transactionControlNumber: "STEDI-TXN-1",
    });
    expect(sent).toEqual([{ context: makeContext(), controlNumber: PCN }]);
    expect(rowsByTable.get("commercial_acknowledgment")).toEqual([{ id: "ack-1" }]);
  });

  it("returns payer-reported finalized payment status without writing financial or acknowledgment evidence", async () => {
    const { service, sent } = setup({ status: "finalized_paid" });
    await expect(service.request(actor, CLAIM)).resolves.toMatchObject({
      result: "matched",
      state: "finalized_paid",
      categoryCode: "F1",
      statusCode: "65",
      message:
        "Payer claim status received. This result does not create an acknowledgment, ERA or payment posting.",
    });
    expect(sent).toHaveLength(1);
    expect(rowsByTable.get("commercial_acknowledgment")).toEqual([{ id: "ack-1" }]);
    expect(rowsByTable.get("commercial_claim")).toEqual([
      {
        id: CLAIM,
        organizationId: ORG,
        providerEntityId: PROVIDER,
        patientId: "patient-1",
        claimControlNumber: PCN,
      },
    ]);
  });
});
