import { describe, expect, it } from "vitest";
import {
  type Stedi837ControlIdentity,
  buildStediOriginal837SearchUrl,
  parseStediOriginal837ListPage,
} from "./stedi-test-original-837-discovery";

const expected: Stedi837ControlIdentity = {
  interchangeControlNumber: "261212001",
  groupControlNumber: "261212001",
  transactionControlNumber: "261212001",
  claimControlNumber: "CW261212001",
};
const from = new Date("2026-12-11T23:34:39.759Z");
const to = new Date("2026-12-12T01:39:39.759Z");
const matching = {
  direction: "OUTBOUND",
  mode: "test",
  transactionId: "11111111-1111-4111-8111-111111111111",
  fileExecutionId: "22222222-2222-4222-8222-222222222222",
  processedAt: "2026-12-11T23:40:01.000Z",
  businessIdentifiers: [
    { elementId: "102", element: "CLM-01", value: expected.claimControlNumber },
  ],
  x12: {
    metadata: {
      interchange: { controlNumber: 261212001 },
      functionalGroup: { controlNumber: 261212001 },
      transaction: { controlNumber: "261212001", transactionSetIdentifier: "837" },
    },
  },
};

const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe("bounded original 837 transaction discovery", () => {
  it("searches the exact CLM01 element in Test outbound 837 within the POST-derived UTC window", () => {
    const url = buildStediOriginal837SearchUrl({
      claimControlNumber: expected.claimControlNumber,
      elementId: "102",
      from: from.toISOString(),
      to: to.toISOString(),
    });
    expect(url.origin + url.pathname).toBe("https://core.us.stedi.com/2023-08-01/transactions");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      transactionSetId: "837",
      direction: "OUTBOUND",
      mode: "test",
      businessIdentifier: expected.claimControlNumber,
      elementId: "102",
      from: from.toISOString(),
      to: to.toISOString(),
      pageSize: "25",
    });
  });

  it("matches only Test-mode candidates with the PCN, transaction time and all envelope controls", () => {
    const parse = (item: unknown) =>
      parseStediOriginal837ListPage({
        body: body({ items: [item] }),
        expected,
        from,
        to,
        elementId: "102",
      });
    expect(parse(matching)).toMatchObject({
      kind: "valid",
      candidates: [
        {
          transactionId: matching.transactionId,
          fileExecutionId: matching.fileExecutionId,
          processedAt: matching.processedAt,
        },
      ],
    });
    expect(parse({ ...matching, mode: "production" })).toMatchObject({
      kind: "valid",
      candidates: [],
    });
    expect(parse({ ...matching, direction: "INBOUND" })).toMatchObject({
      kind: "valid",
      candidates: [],
    });
    expect(parse({ ...matching, processedAt: "2026-12-12T02:00:00.000Z" })).toMatchObject({
      kind: "valid",
      candidates: [],
    });
    expect(
      parse({ ...matching, x12: { metadata: { interchange: { controlNumber: 1 } } } }),
    ).toMatchObject({ kind: "valid", candidates: [] });
    expect(
      parse({
        ...matching,
        businessIdentifiers: [
          { elementId: "127", element: "BHT-03", value: expected.claimControlNumber },
        ],
      }),
    ).toMatchObject({ kind: "valid", candidates: [{ transactionId: matching.transactionId }] });
    expect(
      parse({
        ...matching,
        businessIdentifiers: [{ elementId: "999", value: expected.claimControlNumber }],
      }),
    ).toMatchObject({ kind: "valid", candidates: [] });
  });

  it("can test the same PCN across all indexed elements when an element-specific search is empty", () => {
    const result = parseStediOriginal837ListPage({
      body: body({ items: [matching], nextPageToken: "opaque-page-token" }),
      expected,
      from,
      to,
    });
    expect(result).toMatchObject({
      kind: "valid",
      candidates: [{ transactionId: matching.transactionId }],
      nextPageToken: "opaque-page-token",
    });
  });

  it("refuses malformed pages and malformed pagination metadata", () => {
    expect(
      parseStediOriginal837ListPage({ body: body({ items: "bad" }), expected, from, to }),
    ).toEqual({ kind: "malformed" });
    expect(
      parseStediOriginal837ListPage({
        body: body({ items: [], nextPageToken: 42 }),
        expected,
        from,
        to,
      }),
    ).toEqual({ kind: "malformed" });
  });
});
