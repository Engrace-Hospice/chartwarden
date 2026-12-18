import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractX12SubmissionEvidence, tokenizeInterchange } from "@chartwarden/x12-837-client";
import { afterEach, describe, expect, it } from "vitest";
import {
  isStediF2cRequestAuthorized,
  stediF2cPageRefusalCode,
} from "../qualification/reconcile-stedi-f2c-original-837i.js";
import {
  STEDI_F2C_AUTH_ENV,
  STEDI_F2C_CAMPAIGN_ID,
  STEDI_F2C_SCOPE,
  StediF2cReservationError,
  buildStediF2cInventoryUrl,
  discoverStediF2cCandidate,
  hasExactStediF2cAuthorization,
  inspectStediF2cInventoryPage,
  inspectStediF2cOriginalArtifact,
  reserveStediF2cCampaign,
} from "../qualification/stedi-f2c-original-837i-campaign.js";

const expectedControls = {
  interchangeControlNumber: "000000101",
  groupControlNumber: "101",
  transactionControlNumber: "0101",
  claimControlNumber: STEDI_F2C_SCOPE.patientControlNumber,
} as const;
const transactionId = "11111111-1111-4111-8111-111111111111";
const executionId = "22222222-2222-4222-8222-222222222222";
const candidateItem = {
  direction: "OUTBOUND",
  mode: "test",
  transactionId,
  fileExecutionId: executionId,
  processedAt: "2026-12-12T00:10:00.000Z",
  businessIdentifiers: [{ value: STEDI_F2C_SCOPE.patientControlNumber, elementId: "102" }],
  x12: {
    metadata: {
      interchange: { controlNumber: expectedControls.interchangeControlNumber },
      functionalGroup: { controlNumber: expectedControls.groupControlNumber },
      transaction: {
        transactionSetIdentifier: "837",
        controlNumber: expectedControls.transactionControlNumber,
      },
    },
  },
};
const from = new Date(STEDI_F2C_SCOPE.from);
const to = new Date(STEDI_F2C_SCOPE.to);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

function page(body: unknown, nextPageToken?: string) {
  return inspectStediF2cInventoryPage({
    body: new TextEncoder().encode(
      JSON.stringify({ items: body, ...(nextPageToken ? { nextPageToken } : {}) }),
    ),
    expected: expectedControls,
    from,
    to,
  });
}

function authorization() {
  const env: Record<string, string> = {};
  for (const [scopeKey, envKey] of Object.entries(STEDI_F2C_AUTH_ENV))
    env[envKey] = String(STEDI_F2C_SCOPE[scopeKey as keyof typeof STEDI_F2C_SCOPE]);
  return env;
}

describe("STEDI-F2C original 837I campaign", () => {
  it("serializes only the documented bounded Test-mode inventory filters", () => {
    const url = buildStediF2cInventoryUrl();
    expect(url.origin).toBe("https://core.us.stedi.com");
    expect(url.pathname).toBe("/2023-08-01/transactions");
    expect([...url.searchParams.entries()]).toEqual([
      ["mode", "test"],
      ["transactionSetId", "837"],
      ["from", "2026-12-11T23:34:39.759Z"],
      ["to", "2026-12-12T01:39:39.759Z"],
      ["pageSize", "100"],
    ]);
    expect(url.searchParams.has("direction")).toBe(false);
    expect(url.searchParams.has("businessIdentifier")).toBe(false);
    expect(url.searchParams.has("elementId")).toBe(false);
    const paginated = buildStediF2cInventoryUrl("opaque+token/with=reserved");
    expect(paginated.searchParams.get("pageToken")).toBe("opaque+token/with=reserved");
  });

  it("requires every explicit authorization scope field and an isolated environment", () => {
    expect(hasExactStediF2cAuthorization(authorization())).toBe(true);
    expect(hasExactStediF2cAuthorization({})).toBe(false);
    expect(hasExactStediF2cAuthorization({ ...authorization(), STEDI_API_KEY: "sentinel" })).toBe(
      false,
    );
    expect(
      hasExactStediF2cAuthorization({ ...authorization(), STEDI_F2C_AUTH_MAX_TOTAL_GETS: "6" }),
    ).toBe(false);
  });

  it("binds input and storage GETs to the selected execution and fixed Engrace Test host", () => {
    const binding = {
      mode: "test" as const,
      credentialReference: "chartwarden-stedi-api-key" as const,
      fileExecutionId: executionId,
    };
    const inputUrl = new URL(
      `https://core.us.stedi.com/2023-08-01/executions/${executionId}/input`,
    );
    expect(
      isStediF2cRequestAuthorized({
        kind: "input_837",
        url: inputUrl,
        candidateExecutionId: executionId,
        binding,
      }),
    ).toBe(true);
    expect(
      isStediF2cRequestAuthorized({
        kind: "input_837",
        url: inputUrl,
        candidateExecutionId: "33333333-3333-4333-8333-333333333333",
        binding,
      }),
    ).toBe(false);
    const signedUrl = new URL(
      `https://${STEDI_F2C_SCOPE.storageHostname}/write/input/object?X-Amz-Signature=synthetic-sentinel`,
    );
    expect(
      isStediF2cRequestAuthorized({
        kind: "download_837",
        url: signedUrl,
        candidateExecutionId: executionId,
        binding,
      }),
    ).toBe(true);
    expect(
      isStediF2cRequestAuthorized({
        kind: "download_837",
        url: signedUrl,
        candidateExecutionId: "33333333-3333-4333-8333-333333333333",
        binding,
      }),
    ).toBe(false);
    expect(
      isStediF2cRequestAuthorized({
        kind: "download_837",
        url: new URL(signedUrl.href.replace(STEDI_F2C_SCOPE.storageHostname, "attacker.example")),
        candidateExecutionId: executionId,
        binding,
      }),
    ).toBe(false);
  });

  it("correlates only Test outbound 837 metadata matching PCN, controls, and time", () => {
    const parsed = page([candidateItem]);
    expect(parsed).toMatchObject({
      kind: "valid",
      itemCount: 1,
      candidates: [
        {
          transactionId,
          fileExecutionId: executionId,
          direction: "OUTBOUND",
          mode: "test",
          transactionSetId: "837",
          businessIdentifierElementId: "102",
        },
      ],
    });
    expect(page([{ ...candidateItem, mode: "production" }])).toEqual({
      kind: "refused",
      reason: "non_test_record",
    });
    const correlationMismatch = page([
      { ...candidateItem, processedAt: "2026-12-12T02:00:00.000Z" },
    ]);
    expect(correlationMismatch).toEqual({
      kind: "refused",
      reason: "candidate_correlation_mismatch",
    });
    expect(stediF2cPageRefusalCode("candidate_correlation_mismatch")).toBe(
      "candidate_correlation_mismatch",
    );
    expect(page([{ ...candidateItem, direction: "outbound" }])).toEqual({
      kind: "refused",
      reason: "unexpected_direction",
    });
    expect(
      page([{ ...candidateItem, businessIdentifiers: [{ value: "OTHER", elementId: "102" }] }]),
    ).toMatchObject({ kind: "valid", candidates: [] });
  });

  it("follows at most three explicit page tokens and refuses ambiguity or incomplete pagination", async () => {
    const tokens: Array<string | undefined> = [];
    const candidate = page([candidateItem]);
    const unique = await discoverStediF2cCandidate({
      requestPage: async (pageToken) => {
        tokens.push(pageToken);
        return pageToken === undefined ? { ...candidate, nextPageToken: "page-two" } : candidate;
      },
    });
    expect(unique).toMatchObject({ kind: "unique_candidate", pages: 2, candidateCount: 1 });
    expect(tokens).toEqual([undefined, "page-two"]);

    let calls = 0;
    const ambiguous = await discoverStediF2cCandidate({
      requestPage: async () => {
        calls += 1;
        const other = {
          ...candidateItem,
          transactionId: "33333333-3333-4333-8333-333333333333",
          fileExecutionId: "44444444-4444-4444-8444-444444444444",
        };
        return page([candidateItem, other]);
      },
    });
    expect(ambiguous).toMatchObject({ kind: "ambiguous", candidateCount: 2 });
    expect(calls).toBe(1);

    calls = 0;
    const exhausted = await discoverStediF2cCandidate({
      requestPage: async () => {
        calls += 1;
        return { ...candidate, nextPageToken: `token-${calls}` };
      },
    });
    expect(exhausted).toMatchObject({ kind: "incomplete", pages: 3 });
    expect(calls).toBe(3);
  });

  it("reserves a fresh campaign once with private modes and refuses reuse", async () => {
    const root = await mkdtemp(join(tmpdir(), "stedi-f2c-campaign-test-"));
    temporaryRoots.push(root);
    const paths = {
      journalPath: join(root, "campaign.json"),
      lockPath: join(root, "campaign.lock"),
      appendOnlyLogPath: join(root, "campaign.ndjson"),
      evidenceDirectory: join(root, "evidence"),
    };
    const handle = await reserveStediF2cCampaign(paths, {
      campaign: STEDI_F2C_CAMPAIGN_ID,
      maxGetAttempts: 5,
      startedAt: "2026-12-18T10:00:00.000Z",
    });
    await handle.close();
    expect((await stat(paths.journalPath)).mode & 0o777).toBe(0o600);
    expect((await stat(paths.lockPath)).mode & 0o777).toBe(0o600);
    expect((await stat(paths.appendOnlyLogPath)).mode & 0o777).toBe(0o600);
    expect((await stat(paths.evidenceDirectory)).mode & 0o777).toBe(0o700);
    await expect(
      reserveStediF2cCampaign(paths, {
        campaign: STEDI_F2C_CAMPAIGN_ID,
        maxGetAttempts: 5,
        startedAt: "2026-12-18T10:01:00.000Z",
      }),
    ).rejects.toThrow("already reserved");
    await expect(
      reserveStediF2cCampaign(
        {
          journalPath: join(root, "another.json"),
          lockPath: join(root, "another.lock"),
          appendOnlyLogPath: join(root, "another.ndjson"),
          evidenceDirectory: join(root, "another-evidence"),
        },
        {
          campaign: STEDI_F2C_CAMPAIGN_ID,
          maxGetAttempts: 4,
          startedAt: "2026-12-18T10:02:00.000Z",
        },
      ),
    ).rejects.toBeInstanceOf(StediF2cReservationError);
  });

  it("separates exact bytes, full interchange integrity, and semantic identity", async () => {
    const fixtureUrl = new URL(
      "../../packages/x12-837-client/src/clearinghouse/__fixtures__/stedi-claim.x12",
      import.meta.url,
    );
    const bytes = new Uint8Array(await readFile(fixtureUrl));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const segments = tokenizeInterchange(text).segments;
    const one = (id: string) => segments.find((segment) => segment[0] === id)!;
    const evidence = extractX12SubmissionEvidence(text, one("ISA")[13]);
    const claim = evidence.claims[0]!;
    if (!claim.serviceFrom || !claim.serviceTo) throw new Error("fixture service date missing");
    const controls = {
      interchangeControlNumber: one("ISA")[13]!,
      groupControlNumber: one("GS")[6]!,
      transactionControlNumber: one("ST")[2]!,
      claimControlNumber: claim.pcn,
    };
    const expected = {
      controlIdentity: controls,
      pcn: claim.pcn,
      payerId: claim.payerId,
      billingNpi: claim.billingNpi,
      serviceFrom: claim.serviceFrom,
      serviceTo: claim.serviceTo,
      chargeCents: claim.serviceLines.reduce((sum, line) => sum + (line.chargeCents ?? 0), 0),
      interchangeUsage: one("ISA")[15]!,
    };
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const exact = inspectStediF2cOriginalArtifact({
      bytes,
      expectedBytes: bytes,
      expectedSha256: sha256,
      expected,
    });
    expect(exact).toMatchObject({
      kind: "valid",
      exactByteMatch: true,
      interchangeComplete: true,
      semanticCorrelation: true,
    });

    const lineEndingChanged = new TextEncoder().encode(`${text}\r\n`);
    const changed = inspectStediF2cOriginalArtifact({
      bytes: lineEndingChanged,
      expectedBytes: bytes,
      expectedSha256: sha256,
      expected,
    });
    expect(changed.exactByteMatch).toBe(false);
  });
});
