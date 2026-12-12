import { describe, expect, it } from "vitest";
import { parseStediTest277caReport } from "./stedi-test-277ca-report";

const transactionId = "ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9";
const report = () => ({
  meta: { transactionId },
  transactions: [
    {
      payers: [
        {
          entityIdentifierCode: "AY",
          entityIdentifierCodeValue: "Clearinghouse",
          claimStatusTransactions: [
            {
              providerClaimStatuses: [
                {
                  providerStatuses: [
                    {
                      entityIdentifierCode: "AY",
                      healthCareClaimStatusCategoryCode: "A1",
                      statusCode: "19",
                    },
                  ],
                },
              ],
              claimStatusDetails: [
                {
                  serviceProvider: { npi: "1234567893" },
                  patientClaimStatusDetails: [
                    {
                      claims: [
                        {
                          claimStatus: {
                            patientAccountNumber: "CW261212001",
                            referencedTransactionTraceNumber: "CW261212001",
                            claimServiceBeginDate: "20261210",
                            claimServiceEndDate: "20261210",
                            informationClaimStatuses: [
                              {
                                informationStatuses: [
                                  {
                                    entityIdentifierCode: "PR",
                                    healthCareClaimStatusCategoryCode: "A1",
                                    statusCode: "16",
                                  },
                                ],
                                statusInformationActionCode: "WQ",
                                totalClaimChargeAmount: "213.21",
                              },
                            ],
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
});

const input = (value: unknown = report()) => ({
  reportBytes: new TextEncoder().encode(JSON.stringify(value)),
  transactionId,
  claimControlNumber: "CW261212001",
  expectedPayerId: "06014",
  expectedServiceDate: "2026-12-10",
  expectedCharge: "213.21",
  expectedProviderNpi: "1234567893",
});

function removePath(value: unknown, path: readonly string[]): void {
  let current = value;
  for (const part of path.slice(0, -1)) {
    if (Array.isArray(current)) current = current[Number(part)];
    else current = (current as Record<string, unknown>)[part];
  }
  if (Array.isArray(current)) current.splice(Number(path.at(-1)), 1);
  else delete (current as Record<string, unknown>)[path.at(-1)!];
}

describe("Stedi structured 277CA report parser", () => {
  it("independently correlates the report and recognizes the Test validation statuses", () => {
    const result = parseStediTest277caReport(input());
    expect(result.kind).toBe("valid");
    if (result.kind !== "valid") return;
    expect(result.summary).toMatchObject({
      transactionId,
      payerIdentifiers: [],
      patientAccountNumber: "CW261212001",
      referencedTransactionTraceNumber: "CW261212001",
      serviceBeginDate: "20261210",
      serviceEndDate: "20261210",
      totalClaimChargeAmount: "213.21",
      providerNpis: ["1234567893"],
      providerStatuses: [{ categoryCode: "A1", statusCode: "19" }],
      claimStatuses: [{ categoryCode: "A1", statusCode: "16", entityCode: "PR", actionCode: "WQ" }],
      rejectionStatuses: [],
      disposition: "stedi_test_validation_passed",
      financialAdjudication: false,
    });
    expect(result.summary.reportSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("preserves absent optional dates, amount, trace and provider as unknown", () => {
    const value = report();
    const claimPath = [
      "transactions",
      "0",
      "payers",
      "0",
      "claimStatusTransactions",
      "0",
      "claimStatusDetails",
      "0",
      "patientClaimStatusDetails",
      "0",
      "claims",
      "0",
      "claimStatus",
    ];
    removePath(value, [...claimPath, "claimServiceBeginDate"]);
    removePath(value, [...claimPath, "claimServiceEndDate"]);
    removePath(value, [...claimPath, "referencedTransactionTraceNumber"]);
    removePath(value, [...claimPath, "informationClaimStatuses", "0", "totalClaimChargeAmount"]);
    removePath(value, [
      "transactions",
      "0",
      "payers",
      "0",
      "claimStatusTransactions",
      "0",
      "claimStatusDetails",
      "0",
      "serviceProvider",
    ]);
    const result = parseStediTest277caReport(input(value));
    expect(result.kind).toBe("valid");
    if (result.kind !== "valid") return;
    expect(result.summary).toMatchObject({
      referencedTransactionTraceNumber: null,
      serviceBeginDate: null,
      serviceEndDate: null,
      totalClaimChargeAmount: null,
      providerNpis: [],
    });
  });

  it.each([
    [
      "wrong transaction",
      (v: ReturnType<typeof report>) => {
        v.meta.transactionId = "00000000-0000-4000-8000-000000000000";
      },
    ],
    [
      "wrong payer",
      (v: ReturnType<typeof report>) => {
        Object.assign(v.transactions[0]!.payers[0]!, { payerIdentification: "12M41" });
      },
    ],
    [
      "wrong patient control",
      (v: ReturnType<typeof report>) => {
        v.transactions[0]!.payers[0]!.claimStatusTransactions[0]!.claimStatusDetails[0]!
          .patientClaimStatusDetails[0]!.claims[0]!.claimStatus.patientAccountNumber = "OTHER";
      },
    ],
    [
      "wrong trace",
      (v: ReturnType<typeof report>) => {
        v.transactions[0]!.payers[0]!.claimStatusTransactions[0]!.claimStatusDetails[0]!
          .patientClaimStatusDetails[0]!.claims[0]!.claimStatus.referencedTransactionTraceNumber =
          "OTHER";
      },
    ],
    [
      "wrong service date",
      (v: ReturnType<typeof report>) => {
        v.transactions[0]!.payers[0]!.claimStatusTransactions[0]!.claimStatusDetails[0]!
          .patientClaimStatusDetails[0]!.claims[0]!.claimStatus.claimServiceBeginDate = "20261211";
      },
    ],
    [
      "wrong amount",
      (v: ReturnType<typeof report>) => {
        v.transactions[0]!.payers[0]!.claimStatusTransactions[0]!.claimStatusDetails[0]!
          .patientClaimStatusDetails[0]!.claims[0]!.claimStatus
          .informationClaimStatuses[0]!.totalClaimChargeAmount = "213.22";
      },
    ],
    [
      "rejection",
      (v: ReturnType<typeof report>) => {
        v.transactions[0]!.payers[0]!.claimStatusTransactions[0]!.claimStatusDetails[0]!
          .patientClaimStatusDetails[0]!.claims[0]!.claimStatus.informationClaimStatuses[0]!
          .informationStatuses[0]!.healthCareClaimStatusCategoryCode = "A8";
      },
    ],
    [
      "missing claim status",
      (v: ReturnType<typeof report>) => {
        v.transactions[0]!.payers[0]!.claimStatusTransactions[0]!.claimStatusDetails[0]!
          .patientClaimStatusDetails[0]!.claims[0]!.claimStatus.informationClaimStatuses[0]!
          .informationStatuses[0]!.statusCode = "20";
      },
    ],
  ] as const)("refuses %s evidence conservatively", (_name, mutate) => {
    const value = report();
    mutate(value);
    expect(parseStediTest277caReport(input(value)).kind).not.toBe("valid");
  });

  it("requires the documented report envelope and unique claim match", () => {
    expect(parseStediTest277caReport(input({ meta: { transactionId }, transactions: [] }))).toEqual(
      {
        kind: "incomplete",
      },
    );
    const duplicate = report();
    duplicate.transactions.push(structuredClone(duplicate.transactions[0]!));
    expect(parseStediTest277caReport(input(duplicate))).toEqual({ kind: "incomplete" });
    expect(parseStediTest277caReport({ ...input(), transactionId: "not-a-uuid" })).toEqual({
      kind: "incomplete",
    });
  });
});
