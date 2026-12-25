import { describe, expect, it } from "vitest";
import { reconcileStediTestStandaloneClaim } from "./stedi-test-standalone-reconciliation";

const PCN = "CW261212001";
const PAYER = "06014";
const TX837 = "11111111-1111-4111-8111-111111111111";
const EXEC837 = "22222222-2222-4222-8222-222222222222";
const TX277 = "33333333-3333-4333-8333-333333333333";
const EXEC277 = "44444444-4444-4444-8444-444444444444";
const INPUT_837_URL =
  "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/original?signature=fixture";
const INPUT_277_URL =
  "https://stedi-default-core-artifacts.s3.us-east-1.amazonaws.com/write/input/acknowledgment?signature=fixture";

const x12 = [
  "ISA*00*          *00*          *ZZ*CHARTWARDEN01  *ZZ*STEDITEST      *261211*2303*^*00501*261212001*1*T*:~",
  "GS*HC*CHARTWARDEN01*STEDITEST*20261211*2303*261212001*X*005010X223A2~",
  `ST*837*261212001*005010X223A2~BHT*0019*00*${PCN}*20261211*2303*CH~`,
  "NM1*85*2*EXAMPLE HOSPICE OF OREGON*****XX*1234567893~",
  `NM1*PR*2*MEDICARE J6*****PI*${PAYER}~`,
  `CLM*${PCN}*213.21***81:A:3***A*Y*Y~DTP*472*D8*20261210~SE*5*261212001~GE*1*261212001~IEA*1*261212001~`,
].join("");

const x12Ack = [
  "ISA*00*          *00*          *ZZ*STEDI           *ZZ*CHARTWARDEN01  *261212*0041*^*00501*000000277*1*T*:~",
  "GS*HN*STEDI*CHARTWARDEN01*20261212*0041*277*X*005010X214~",
  "ST*277*0001*005010X214~BHT*0085*08*ACK-PCN*20261212*0041*TH~",
  "HL*1**20*1~HL*2*1*21*1~STC*A1:19:AY*20261212*WQ*213.21~",
  "HL*3*2*19*1~NM1*PR*2*MEDICARE J6*****PI*06014~",
  "HL*4*3*PT*0~TRN*2*CW261212001~STC*A1:16:PR*20261212*WQ*213.21~",
  "SE*8*0001~GE*1*277~IEA*1*000000277~",
].join("");

const tx837 = {
  direction: "OUTBOUND",
  mode: "test",
  transactionId: TX837,
  fileExecutionId: EXEC837,
  processedAt: "2026-12-11T23:40:01.000Z",
  businessIdentifiers: [{ elementId: "127", element: "BHT-03", value: PCN }],
  x12: {
    metadata: {
      interchange: { controlNumber: 261212001 },
      functionalGroup: { controlNumber: 261212001 },
      transaction: { controlNumber: "261212001", transactionSetIdentifier: "837" },
    },
  },
};
const tx277 = {
  direction: "INBOUND",
  mode: "test",
  transactionId: TX277,
  fileExecutionId: EXEC277,
  processedAt: "2026-12-11T23:41:00.000Z",
  businessIdentifiers: [{ elementId: "127", element: "TRN-02", value: PCN }],
  x12: { metadata: { transaction: { transactionSetIdentifier: "277" } } },
};
const report = {
  meta: { transactionId: TX277 },
  transactions: [
    {
      payers: [
        {
          payerIdentification: PAYER,
          claimStatusTransactions: [
            {
              providerClaimStatuses: [
                {
                  providerStatuses: [{ healthCareClaimStatusCategoryCode: "A1", statusCode: "19" }],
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
                            patientAccountNumber: PCN,
                            referencedTransactionTraceNumber: PCN,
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
};

const bytes = (text: string) => new TextEncoder().encode(text);
const sha256 = async (data: Uint8Array) => {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(data).digest("hex");
};
const base = {
  apiKey: "fixture-test-key",
  artifactBytes: bytes(x12),
  claimControlNumber: PCN,
  payerId: PAYER,
  expectedServiceDate: "2026-12-10",
  expectedCharge: "213.21",
  attemptStartedAt: new Date("2026-12-11T23:39:39.759Z"),
};

function successfulFetch(options?: {
  readonly report?: unknown;
  readonly ack?: string;
  readonly pageToken?: boolean;
}) {
  const calls: Array<{ readonly url: URL; readonly init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const request = init ?? {};
    calls.push({ url, init: request });
    if (
      url.pathname.endsWith("/transactions") &&
      url.searchParams.get("transactionSetId") === "837"
    )
      return Response.json({
        items: [tx837],
        ...(options?.pageToken ? { nextPageToken: "more" } : {}),
      });
    if (
      url.pathname.endsWith("/transactions") &&
      url.searchParams.get("transactionSetId") === "277"
    )
      return Response.json({ items: [tx277] });
    if (url.pathname.endsWith(`/executions/${EXEC837}/input`))
      return new Response(JSON.stringify({ documentDownloadUrl: INPUT_837_URL }), { status: 302 });
    if (url.pathname.endsWith(`/executions/${EXEC277}/input`))
      return new Response(JSON.stringify({ documentDownloadUrl: INPUT_277_URL }), { status: 302 });
    if (url.href === INPUT_837_URL) return new Response(x12);
    if (url.href === INPUT_277_URL) return new Response(options?.ack ?? x12Ack);
    if (url.pathname === `/2024-04-01/change/medicalnetwork/reports/v2/${TX277}/277`)
      return Response.json(options?.report ?? report);
    throw new Error("unexpected destination");
  }) as typeof fetch;
  return { calls, fetch: fetchImpl };
}

describe("bounded Stedi standalone Test reconciliation", () => {
  it("continues a journaled campaign with only exact Test-mode 277 discovery", async () => {
    const { calls, fetch } = successfulFetch();
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
      acknowledgmentOnly: true,
    });
    expect(result.kind).toBe("acknowledgment_only");
    if (result.kind !== "acknowledgment_only") return;
    expect(result.disposition).toBe("correlated_test_ack_without_original_input");
    expect(result.acknowledgmentTransactionId).toBe(TX277);
    expect(result.acknowledgment.patientAccountNumber).toBe(PCN);
    expect(result.acknowledgment.reportReceiverStatuses).toEqual([
      { categoryCode: "A1", statusCode: "19" },
    ]);
    expect(result.acknowledgment.reportClaimStatuses).toEqual([
      { categoryCode: "A1", statusCode: "16", entityCode: "PR" },
    ]);
    expect(result.requestCount).toBe(4);
    expect(
      calls.map(({ url }) => url.searchParams.get("transactionSetId")).filter(Boolean),
    ).toEqual(["277"]);
    expect(calls.every(({ init }) => init.method === "GET")).toBe(true);
  });

  it("retrieves only exact scoped 837/277 evidence and confirms Test validation without payer adjudication", async () => {
    const { calls, fetch } = successfulFetch();
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result.kind).toBe("reconciled");
    if (result.kind !== "reconciled") return;
    expect(result.disposition).toBe("stedi_test_validation_passed");
    expect(result.originalTransactionId).toBe(TX837);
    expect(result.originalFileExecutionId).toBe(EXEC837);
    expect(result.acknowledgmentTransactionId).toBe(TX277);
    expect(result.acknowledgmentFileExecutionId).toBe(EXEC277);
    expect(result.originalArtifactSha256).toBe(await sha256(base.artifactBytes));
    expect(result.acknowledgment).toMatchObject({
      payerIdentifiers: [PAYER],
      patientAccountNumber: PCN,
      serviceBeginDate: "20261210",
      serviceEndDate: "20261210",
      totalClaimChargeAmount: "213.21",
      receiverStatuses: [
        { categoryCode: "A1", statusCode: "19", entityCode: "AY", levelCode: "21" },
      ],
      claimStatuses: [
        {
          categoryCode: "A1",
          statusCode: "16",
          entityCode: "PR",
          actionCode: "WQ",
          levelCode: "PT",
        },
      ],
      rejectionStatuses: [],
      reportReceiverStatuses: [{ categoryCode: "A1", statusCode: "19" }],
      reportClaimStatuses: [{ categoryCode: "A1", statusCode: "16", entityCode: "PR" }],
    });
    expect(result.requestCount).toBe(7);
    expect(calls.every(({ init }) => init.method === "GET")).toBe(true);
    expect(
      calls.some(
        ({ url }) => url.pathname.includes("/polling/") || url.pathname.includes("/status"),
      ),
    ).toBe(false);
    expect(calls.map(({ init }) => new Headers(init.headers).get("authorization"))).toEqual([
      "fixture-test-key",
      "fixture-test-key",
      null,
      "fixture-test-key",
      "fixture-test-key",
      null,
      "fixture-test-key",
    ]);
    const list837 = calls[0]!.url;
    expect(list837.searchParams.get("mode")).toBe("test");
    expect(list837.searchParams.get("direction")).toBe("OUTBOUND");
    expect(list837.searchParams.get("businessIdentifier")).toBe(PCN);
    expect(list837.searchParams.get("elementId")).toBe("127");
    const list277 = calls[3]!.url;
    expect(list277.searchParams.get("transactionSetId")).toBe("277");
    expect(list277.searchParams.get("direction")).toBe("INBOUND");
    expect(list277.searchParams.get("elementId")).toBe("127");
    expect(list837.searchParams.get("from")).toBe("2026-12-11T23:34:39.759Z");
    expect(list837.searchParams.get("to")).toBe("2026-12-12T01:39:39.759Z");
  });

  it("stops after two discovery pages when pagination remains incomplete", async () => {
    const { fetch } = successfulFetch({ pageToken: true });
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({
      kind: "unresolved",
      reason: "ambiguous_candidates",
      requestCount: 2,
    });
  });

  it("uses at most two pages per transaction type and stays within nine total GETs", async () => {
    const pages = { "837": 0, "277": 0 };
    const { fetch: baseFetch } = successfulFetch();
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const set = url.searchParams.get("transactionSetId");
      if (url.pathname.endsWith("/transactions") && set === "837") {
        pages["837"] += 1;
        return pages["837"] === 1
          ? Response.json({ items: [], nextPageToken: "second-837-page" })
          : Response.json({ items: [tx837] });
      }
      if (url.pathname.endsWith("/transactions") && set === "277") {
        pages["277"] += 1;
        return pages["277"] === 1
          ? Response.json({ items: [], nextPageToken: "second-277-page" })
          : Response.json({ items: [tx277] });
      }
      return baseFetch(url, init);
    }) as typeof globalThis.fetch;
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result.kind).toBe("reconciled");
    expect(result.requestCount).toBe(9);
    expect(pages).toEqual({ "837": 2, "277": 2 });
  });

  it("refuses multiple exact PCN candidates without downloading any candidate document", async () => {
    const calls: string[] = [];
    const duplicate = {
      ...tx837,
      transactionId: "55555555-5555-4555-8555-555555555555",
      fileExecutionId: "66666666-6666-4666-8666-666666666666",
    };
    const fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      return Response.json({ items: [tx837, duplicate] });
    }) as typeof globalThis.fetch;
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({
      kind: "unresolved",
      reason: "ambiguous_candidates",
      requestCount: 1,
    });
    expect(calls).toEqual(["/2023-08-01/transactions"]);
  });

  it("does not retrieve an input for a production or unrelated transaction", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      calls.push(url.href);
      return Response.json({ items: [{ ...tx837, mode: "production" }] });
    }) as typeof globalThis.fetch;
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({ kind: "unresolved", reason: "not_visible", requestCount: 1 });
    expect(calls).toHaveLength(1);
  });

  it("preserves a mismatched original input as an integrity failure", async () => {
    const { fetch } = successfulFetch();
    const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.href === INPUT_837_URL) return new Response(`${x12}~`);
      return fetch(url, init);
    }) as typeof globalThis.fetch;
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch: wrapped,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({
      kind: "unresolved",
      reason: "artifact_mismatch",
      requestCount: 3,
    });
  });

  it("refuses a signed document URL outside the exact Stedi artifact host", async () => {
    const { fetch } = successfulFetch();
    const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith(`/executions/${EXEC837}/input`))
        return new Response(
          JSON.stringify({
            documentDownloadUrl: "https://attacker.example/write/input/file?sig=x",
          }),
          { status: 302 },
        );
      return fetch(url, init);
    }) as typeof globalThis.fetch;
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch: wrapped,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({
      kind: "unresolved",
      reason: "unsafe_document_url",
      requestCount: 2,
    });
  });

  it("does not classify rejection evidence as successful Test validation", async () => {
    const { fetch } = successfulFetch({ ack: x12Ack.replace("A1:16:PR", "A8:510:PR") });
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({ kind: "unresolved", reason: "acknowledgment_contradiction" });
  });

  it("rejects contradictory rejection statuses in the structured report even when raw X12 has A1", async () => {
    const reportWithRejection = structuredClone(report);
    const claim =
      reportWithRejection.transactions[0]!.payers[0]!.claimStatusTransactions[0]!
        .claimStatusDetails[0]!.patientClaimStatusDetails[0]!.claims[0]!.claimStatus;
    claim.informationClaimStatuses[0]!.informationStatuses[0]!.healthCareClaimStatusCategoryCode =
      "A8";
    const { fetch } = successfulFetch({ report: reportWithRejection });
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({ kind: "unresolved", reason: "acknowledgment_contradiction" });
  });

  it("does not treat an unexpected non-rejection status as a successful validation", async () => {
    const reportWithUnexpectedStatus = structuredClone(report);
    const claim =
      reportWithUnexpectedStatus.transactions[0]!.payers[0]!.claimStatusTransactions[0]!
        .claimStatusDetails[0]!.patientClaimStatusDetails[0]!.claims[0]!.claimStatus;
    claim.informationClaimStatuses[0]!.informationStatuses[0]!.statusCode = "20";
    const { fetch } = successfulFetch({ report: reportWithUnexpectedStatus });
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: await sha256(base.artifactBytes),
    });
    expect(result).toMatchObject({ kind: "unresolved", reason: "acknowledgment_incomplete" });
  });

  it("fails before the first request when the approved artifact digest does not match", async () => {
    let count = 0;
    const fetch = (async () => {
      count += 1;
      return Response.json({ items: [] });
    }) as typeof globalThis.fetch;
    const result = await reconcileStediTestStandaloneClaim({
      ...base,
      fetch,
      expectedArtifactSha256: "0".repeat(64),
    });
    expect(result).toMatchObject({ kind: "unresolved", reason: "invalid_scope", requestCount: 0 });
    expect(count).toBe(0);
  });
});
