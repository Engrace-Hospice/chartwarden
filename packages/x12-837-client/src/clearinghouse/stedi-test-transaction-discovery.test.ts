import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  discoverStediTest277ca,
  discoverStediTestRawClaim,
} from "./stedi-test-transaction-discovery";

const X12 = readFileSync(
  new URL("./__fixtures__/stedi-single-institutional-probe.x12", import.meta.url),
  "utf8",
);
const CLAIM_CONTROL_NUMBER = "CW000000001";
const TRANSACTION = "11111111-1111-4111-8111-111111111111";
const EXECUTION = "22222222-2222-4222-8222-222222222222";
const OTHER_TRANSACTION = "33333333-3333-4333-8333-333333333333";
const OTHER_EXECUTION = "44444444-4444-4444-8444-444444444444";
const PROCESSED_AT = "2026-12-09T10:30:00.000Z";
const CONTROL_METADATA = {
  interchange: { controlNumber: "000000901" },
  functionalGroup: { controlNumber: "901" },
  transaction: { transactionSetIdentifier: "837", controlNumber: "0901" },
};
const item = {
  direction: "OUTBOUND",
  mode: "test",
  transactionId: TRANSACTION,
  fileExecutionId: EXECUTION,
  processedAt: PROCESSED_AT,
  businessIdentifiers: [{ elementId: "102", value: CLAIM_CONTROL_NUMBER }],
  x12: { metadata: CONTROL_METADATA },
};
const base = {
  apiKey: "synthetic-key",
  x12: X12,
  claimControlNumber: CLAIM_CONTROL_NUMBER,
  dispatchStartedAt: new Date("2026-12-09T10:00:00Z"),
  now: new Date("2026-12-09T11:00:00Z"),
};

function responseFor(input: Parameters<typeof fetch>[0], body: unknown): Response {
  const url = new URL(String(input));
  expect(url.searchParams.get("mode")).toBe("test");
  expect(url.searchParams.get("transactionSetId")).toBe("837");
  expect(url.searchParams.get("direction")).toBe("OUTBOUND");
  expect(url.searchParams.get("from")).toBe("2026-12-09T09:00:00.000Z");
  expect(url.searchParams.get("to")).toBe("2026-12-09T11:00:00.000Z");
  expect(url.searchParams.get("pageSize")).toBe("100");
  return Response.json(body);
}

describe("Stedi Test original transaction discovery", () => {
  it("correlates bounded metadata before fetching one original document and preserves the signed URL", async () => {
    const calls: Array<{ url: string; authorization: string | null; redirect?: string }> = [];
    const signedUrl =
      "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/original?X-Amz-Signature=synthetic";
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
        ...(init?.redirect ? { redirect: init.redirect } : {}),
      });
      if (url.includes("/transactions?")) {
        const page = new URL(url).searchParams.get("pageToken");
        return responseFor(input, {
          items: page === "p2" ? [] : [item],
          ...(page === "p3" ? {} : { nextPageToken: page === null ? "p2" : "p3" }),
        });
      }
      if (url.includes(`/executions/${EXECUTION}/input`))
        return new Response(null, { status: 302, headers: { location: signedUrl } });
      if (url === signedUrl) return new Response(X12);
      throw new Error("unexpected URL");
    }) as typeof fetch;

    expect(await discoverStediTestRawClaim({ ...base, fetch: fetchImpl })).toEqual({
      kind: "received",
      transactionId: TRANSACTION,
      fileExecutionId: EXECUTION,
    });
    expect(calls).toHaveLength(5);
    expect(
      calls.slice(0, 3).map((call) => new URL(call.url).searchParams.get("pageToken")),
    ).toEqual([null, "p2", "p3"]);
    expect(calls.map((call) => call.authorization)).toEqual([
      "synthetic-key",
      "synthetic-key",
      "synthetic-key",
      "synthetic-key",
      null,
    ]);
    expect(calls[3]?.redirect).toBe("manual");
    expect(calls[4]?.redirect).toBe("error");
    expect(calls[4]?.url).toBe(signedUrl);
  });

  it("does not fetch an unrelated transaction input or storage artifact", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return Response.json({
        items: [
          {
            ...item,
            businessIdentifiers: [{ elementId: "102", value: "UNRELATED" }],
          },
        ],
      });
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: fetchImpl })).toEqual({
      kind: "unresolved",
      reason: "not_visible",
    });
    expect(calls).toBe(1);
  });

  it("refuses multiple correlated candidates and incomplete pagination before execution reads", async () => {
    let calls = 0;
    const duplicate = (async () => {
      calls += 1;
      return Response.json({
        items: [
          item,
          { ...item, transactionId: OTHER_TRANSACTION, fileExecutionId: OTHER_EXECUTION },
        ],
      });
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: duplicate })).toEqual({
      kind: "unresolved",
      reason: "multiple_matches",
    });
    expect(calls).toBe(1);

    calls = 0;
    const incomplete = (async () => {
      calls += 1;
      return Response.json({ items: [item], nextPageToken: `p${calls + 1}` });
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: incomplete })).toEqual({
      kind: "unresolved",
      reason: "pagination_incomplete",
    });
    expect(calls).toBe(3);
  });

  it("refuses a candidate whose control metadata does not match the submitted interchange", async () => {
    let calls = 0;
    const wrongControls = (async () => {
      calls += 1;
      return Response.json({
        items: [
          {
            ...item,
            x12: {
              metadata: {
                ...CONTROL_METADATA,
                interchange: { controlNumber: "different" },
              },
            },
          },
        ],
      });
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: wrongControls })).toEqual({
      kind: "unresolved",
      reason: "not_visible",
    });
    expect(calls).toBe(1);
  });

  it("bounds List Transactions response bodies before parsing", async () => {
    let calls = 0;
    const oversized = (async () => {
      calls += 1;
      return new Response(" ".repeat(1_048_577));
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: oversized })).toEqual({
      kind: "unresolved",
      reason: "malformed",
    });
    expect(calls).toBe(1);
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
        return new Response(null, { status: 302, headers: { location: accountUrl } });
      throw new Error("unexpected storage request");
    }) as typeof fetch;
    expect(await discoverStediTestRawClaim({ ...base, fetch: fetchImpl })).toEqual({
      kind: "unresolved",
      reason: "vendor_unavailable",
    });
    expect(calls).toHaveLength(2);
    expect(calls.some((url) => url.includes("X-Amz-Signature"))).toBe(false);
  });

  it("polls a Test 277CA report only after metadata binds it to the claim", async () => {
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
                                patientAccountNumber: CLAIM_CONTROL_NUMBER,
                                referencedTransactionTraceNumber: CLAIM_CONTROL_NUMBER,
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
              businessIdentifiers: [{ elementId: "127", value: CLAIM_CONTROL_NUMBER }],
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
      claimControlNumber: CLAIM_CONTROL_NUMBER,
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

  it("does not download unrelated reports and bounds report response bodies", async () => {
    let calls = 0;
    const unrelated = (async () => {
      calls += 1;
      return Response.json({
        items: [
          {
            direction: "INBOUND",
            mode: "test",
            transactionId: TRANSACTION,
            businessIdentifiers: [{ elementId: "127", value: "UNRELATED" }],
            x12: { metadata: { transaction: { transactionSetIdentifier: "277" } } },
          },
        ],
      });
    }) as typeof fetch;
    expect(
      await discoverStediTest277ca({
        apiKey: "synthetic-key",
        fetch: unrelated,
        claimControlNumber: CLAIM_CONTROL_NUMBER,
        dispatchStartedAt: base.dispatchStartedAt,
        now: base.now,
      }),
    ).toEqual({ kind: "unresolved", reason: "not_visible" });
    expect(calls).toBe(1);

    calls = 0;
    const oversized = (async (input: Parameters<typeof fetch>[0]) => {
      calls += 1;
      if (String(input).includes("/polling/transactions?"))
        return Response.json({
          items: [
            {
              direction: "INBOUND",
              mode: "test",
              transactionId: TRANSACTION,
              businessIdentifiers: [{ elementId: "127", value: CLAIM_CONTROL_NUMBER }],
              x12: { metadata: { transaction: { transactionSetIdentifier: "277" } } },
            },
          ],
        });
      return new Response(" ".repeat(1_048_577));
    }) as typeof fetch;
    expect(
      await discoverStediTest277ca({
        apiKey: "synthetic-key",
        fetch: oversized,
        claimControlNumber: CLAIM_CONTROL_NUMBER,
        dispatchStartedAt: base.dispatchStartedAt,
        now: base.now,
      }),
    ).toEqual({ kind: "unresolved", reason: "vendor_unavailable" });
    expect(calls).toBe(2);
  });
});
