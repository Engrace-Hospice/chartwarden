import { describe, expect, it } from "vitest";
import {
  discoverStediTest277ca,
  discoverStediTestRawClaim,
} from "./stedi-test-transaction-discovery";

const X12 =
  "ISA*00*          *00*          *ZZ*SYNTEST        *ZZ*STEDITEST      *261209*1000*^*00501*000000101*0*T*:~ST*837*0001*005010X223A2~CLM*CONTROL-1*100.00~SE*3*0001~";
const TRANSACTION = "11111111-1111-4111-8111-111111111111";
const EXECUTION = "22222222-2222-4222-8222-222222222222";

const item = {
  direction: "OUTBOUND",
  mode: "test",
  transactionId: TRANSACTION,
  fileExecutionId: EXECUTION,
  x12: { metadata: { transaction: { transactionSetIdentifier: "837" } } },
};
const base = {
  apiKey: "synthetic-key",
  x12: X12,
  claimControlNumber: "CONTROL-1",
  dispatchStartedAt: new Date("2026-12-09T10:00:00Z"),
};

describe("Stedi Test original transaction discovery", () => {
  it("compares Stedi's full original file with the reserved 837I and sends the key only to Stedi", async () => {
    const calls: Array<{
      url: string;
      authorization: string | null;
      credentials: string | undefined;
      redirect: string | undefined;
    }> = [];
    const signedUrl =
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/original?X-Amz-Signature=synthetic";
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      const authorization = new Headers(init?.headers).get("authorization");
      calls.push({ url, authorization, credentials: init?.credentials, redirect: init?.redirect });
      if (url.includes("/transactions?")) return Response.json({ items: [item] });
      if (url.includes(`/executions/${EXECUTION}/input`))
        return new Response(null, {
          status: 302,
          headers: { location: signedUrl },
        });
      if (url === signedUrl) return new Response(X12);
      throw new Error("unexpected URL");
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: fetchImpl })).toEqual({
      kind: "received",
      transactionId: TRANSACTION,
      fileExecutionId: EXECUTION,
    });
    expect(calls).toHaveLength(3);
    expect(calls[0]?.url).toContain("transactionSetId=837");
    expect(calls[0]?.url).toContain("mode=test");
    expect(calls.map((call) => call.authorization)).toEqual([
      "synthetic-key",
      "synthetic-key",
      null,
    ]);
    expect(calls[1]?.redirect).toBe("manual");
    expect(calls[2]?.redirect).toBe("error");
    expect(calls[2]?.credentials).toBe("omit");
    expect(calls[2]?.url).toBe(signedUrl);
  });

  it("keeps no visible transaction and a different artifact unresolved", async () => {
    const empty = (async () => Response.json({ items: [] })) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: empty })).toEqual({
      kind: "unresolved",
      reason: "not_visible",
    });
    const changed = (async (input: Parameters<typeof fetch>[0]) =>
      String(input).includes("/transactions?")
        ? Response.json({ items: [item] })
        : new Response(`${X12}CHANGED`)) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: changed })).toEqual({
      kind: "unresolved",
      reason: "not_visible",
    });
  });

  it("holds duplicate matches and unsafe document redirects", async () => {
    const duplicate = (async (input: Parameters<typeof fetch>[0]) =>
      String(input).includes("/transactions?")
        ? Response.json({
            items: [item, { ...item, transactionId: "33333333-3333-4333-8333-333333333333" }],
          })
        : new Response(X12)) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: duplicate })).toEqual({
      kind: "unresolved",
      reason: "multiple_matches",
    });
    const unsafe = (async (input: Parameters<typeof fetch>[0]) =>
      String(input).includes("/transactions?")
        ? Response.json({ items: [item] })
        : new Response(null, {
            status: 302,
            headers: { location: "https://elsewhere.example/original" },
          })) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: unsafe })).toEqual({
      kind: "unresolved",
      reason: "vendor_unavailable",
    });
  });

  it("keeps the Engrace account bucket unavailable to shared application discovery", async () => {
    const accountUrl =
      "https://stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com/write/input/id?X-Amz-Signature=sentinel";
    const calls: string[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/transactions?")) return Response.json({ items: [item] });
      if (url.includes(`/executions/${EXECUTION}/input`))
        return Response.json({ documentDownloadUrl: accountUrl }, { status: 302 });
      throw new Error("unexpected storage request");
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: fetchImpl })).toEqual({
      kind: "unresolved",
      reason: "vendor_unavailable",
    });
    expect(calls).toHaveLength(2);
    expect(calls.some((url) => url.includes("X-Amz-Signature"))).toBe(false);
  });

  it("polls and retrieves only a Test 277CA whose CLM01 correlation matches", async () => {
    const report = {
      meta: { transactionId: TRANSACTION },
      transactions: [
        {
          payers: [
            {
              payerIdentification: "CANONICAL-TEST-PAYER",
              claimStatusTransactions: [
                {
                  claimStatusDetails: [
                    {
                      patientClaimStatusDetails: [
                        {
                          claims: [
                            {
                              claimStatus: {
                                patientAccountNumber: "CONTROL-1",
                                referencedTransactionTraceNumber: "CONTROL-1",
                                informationClaimStatuses: [
                                  {
                                    informationStatuses: [
                                      { healthCareClaimStatusCategoryCode: "A3", statusCode: "16" },
                                    ],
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
    };
    const calls: string[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/polling/transactions?"))
        return Response.json({
          items: [
            {
              direction: "INBOUND",
              mode: "test",
              transactionId: TRANSACTION,
              x12: { metadata: { transaction: { transactionSetIdentifier: "277" } } },
            },
          ],
        });
      if (url.endsWith(`/${TRANSACTION}/277`)) return Response.json(report);
      throw new Error("unexpected URL");
    }) as typeof fetch;
    const result = await discoverStediTest277ca({
      apiKey: "synthetic-key",
      fetch: fetchImpl,
      claimControlNumber: "CONTROL-1",
      dispatchStartedAt: new Date("2026-12-09T10:00:00Z"),
      now: new Date("2026-12-09T12:00:00Z"),
    });
    expect(result).toMatchObject({
      kind: "received",
      transactionId: TRANSACTION,
      outcome: "rejected",
      reasonCodes: ["A3", "16"],
      payerIdentifiers: ["CANONICAL-TEST-PAYER"],
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("/polling/transactions?");
    expect(calls[1]).toContain("/reports/v2/");
  });
});
