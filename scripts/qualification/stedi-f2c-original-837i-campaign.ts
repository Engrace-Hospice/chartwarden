import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { type FileHandle, chmod, lstat, mkdir, open } from "node:fs/promises";
import {
  type Stedi837Candidate,
  type Stedi837ControlIdentity,
  extractX12SubmissionEvidence,
  parseStediOriginal837ListPage,
  tokenizeInterchange,
} from "@chartwarden/x12-837-client";

export const STEDI_F2C_CAMPAIGN_ID = "STEDI-F2C-ORIGINAL-837I-20261218-01";
export const STEDI_F2C_ORIGINAL_SHA256 =
  "96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e";
export const STEDI_F2C_STORAGE_HOST =
  "stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com";

export const STEDI_F2C_SCOPE = Object.freeze({
  campaignId: STEDI_F2C_CAMPAIGN_ID,
  account: "Engrace Stedi Test",
  accountIdentityProvenance: "operator-confirmed; no independently verified Stedi account UUID",
  mode: "test",
  credentialReference: "chartwarden-stedi-api-key",
  patientControlNumber: "CW261212001",
  portalClaimId: "clm_01M9KQR42F0TF4C49QWFR2WHJJ",
  transactionSetId: "837",
  from: "2026-12-11T23:34:39.759Z",
  to: "2026-12-12T01:39:39.759Z",
  pageSize: 100,
  maxListGetAttempts: 3,
  maxInputGetAttempts: 1,
  maxStorageGetAttempts: 1,
  maxGetAttempts: 5,
  storageHostname: STEDI_F2C_STORAGE_HOST,
  purpose: "original-outbound-837i-discovery-and-retrieval-only",
});

export const STEDI_F2C_AUTH_ENV = Object.freeze({
  campaignId: "STEDI_F2C_AUTH_CAMPAIGN_ID",
  account: "STEDI_F2C_AUTH_ACCOUNT",
  mode: "STEDI_F2C_AUTH_MODE",
  credentialReference: "STEDI_F2C_AUTH_CREDENTIAL_REFERENCE",
  patientControlNumber: "STEDI_F2C_AUTH_PCN",
  transactionSetId: "STEDI_F2C_AUTH_TRANSACTION_SET_ID",
  from: "STEDI_F2C_AUTH_FROM",
  to: "STEDI_F2C_AUTH_TO",
  pageSize: "STEDI_F2C_AUTH_PAGE_SIZE",
  maxListGetAttempts: "STEDI_F2C_AUTH_MAX_LIST_GETS",
  maxInputGetAttempts: "STEDI_F2C_AUTH_MAX_INPUT_GETS",
  maxStorageGetAttempts: "STEDI_F2C_AUTH_MAX_STORAGE_GETS",
  maxGetAttempts: "STEDI_F2C_AUTH_MAX_TOTAL_GETS",
  storageHostname: "STEDI_F2C_AUTH_STORAGE_HOSTNAME",
  purpose: "STEDI_F2C_AUTH_PURPOSE",
});

export type StediF2cAuthorizationEnvironment = Record<string, string | undefined>;

export function hasExactStediF2cAuthorization(
  environment: StediF2cAuthorizationEnvironment,
): boolean {
  const scopeMatches = Object.entries(STEDI_F2C_AUTH_ENV).every(([scopeKey, envKey]) => {
    const expected = STEDI_F2C_SCOPE[scopeKey as keyof typeof STEDI_F2C_SCOPE];
    return environment[envKey] === String(expected);
  });
  return (
    scopeMatches &&
    environment.STEDI_API_KEY === undefined &&
    environment.STEDI_TEST_API_KEY === undefined &&
    environment.CLAIMMD_ACCOUNT_KEY === undefined &&
    environment.CLAIMMD_API_KEY === undefined &&
    environment.CLAIMMD_WEBHOOK_PAYLOAD_KEY === undefined &&
    environment.HTTP_PROXY === undefined &&
    environment.HTTPS_PROXY === undefined &&
    environment.ALL_PROXY === undefined &&
    environment.http_proxy === undefined &&
    environment.https_proxy === undefined &&
    environment.all_proxy === undefined
  );
}

export const STEDI_F2C_CORE_ORIGIN = "https://core.us.stedi.com";
export const STEDI_F2C_CORE_PATH = "/2023-08-01";

/** Test-mode 837 inventory request. Direction and business-identifier filters stay omitted. */
export function buildStediF2cInventoryUrl(pageToken?: string): URL {
  const url = new URL(`${STEDI_F2C_CORE_ORIGIN}${STEDI_F2C_CORE_PATH}/transactions`);
  url.searchParams.set("mode", STEDI_F2C_SCOPE.mode);
  url.searchParams.set("transactionSetId", STEDI_F2C_SCOPE.transactionSetId);
  url.searchParams.set("from", STEDI_F2C_SCOPE.from);
  url.searchParams.set("to", STEDI_F2C_SCOPE.to);
  url.searchParams.set("pageSize", String(STEDI_F2C_SCOPE.pageSize));
  if (pageToken !== undefined) url.searchParams.set("pageToken", pageToken);
  return url;
}

export interface StediF2cCandidate extends Stedi837Candidate {
  readonly direction: "OUTBOUND";
  readonly mode: "test";
  readonly transactionSetId: "837";
  readonly businessIdentifierElementId: string;
  readonly interchangeControlNumber: string;
  readonly groupControlNumber: string;
  readonly transactionControlNumber: string;
}

export type StediF2cPageInspection =
  | {
      readonly kind: "valid";
      readonly candidates: readonly StediF2cCandidate[];
      readonly itemCount: number;
      readonly nextPageToken: string | null;
    }
  | {
      readonly kind: "refused";
      readonly reason:
        | "response_shape_invalid"
        | "non_test_record"
        | "unexpected_transaction_set"
        | "unexpected_direction"
        | "candidate_correlation_mismatch";
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_DIRECTIONS = new Set(["INBOUND", "OUTBOUND", "UNKNOWN"]);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function identityElements(value: Record<string, unknown>, pcn: string): string | null {
  const ids = value.businessIdentifiers;
  if (!Array.isArray(ids)) return null;
  for (const raw of ids) {
    const id = record(raw);
    if (!id || typeof id.value !== "string") return null;
    if (id.value !== pcn) continue;
    const elementId = typeof id.elementId === "string" ? id.elementId : "";
    const element = typeof id.element === "string" ? id.element : "";
    if (elementId === "102" || elementId === "127" || element === "CLM-01" || element === "BHT-03")
      return elementId || element;
  }
  return "";
}

/** Validate response mode/shape before the existing exact-PCN, time, and envelope-control parser. */
export function inspectStediF2cInventoryPage(input: {
  readonly body: Uint8Array;
  readonly expected: Stedi837ControlIdentity;
  readonly from: Date;
  readonly to: Date;
}): StediF2cPageInspection {
  let rootValue: unknown;
  try {
    rootValue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.body));
  } catch {
    return { kind: "refused", reason: "response_shape_invalid" };
  }
  const root = record(rootValue);
  if (!root || !Array.isArray(root.items) || root.items.length > STEDI_F2C_SCOPE.pageSize)
    return { kind: "refused", reason: "response_shape_invalid" };
  if (root.nextPageToken !== undefined) {
    if (
      typeof root.nextPageToken !== "string" ||
      root.nextPageToken.length < 1 ||
      root.nextPageToken.length > 1024
    )
      return { kind: "refused", reason: "response_shape_invalid" };
  }

  const pcn = STEDI_F2C_SCOPE.patientControlNumber;
  const normalizedItems: Record<string, unknown>[] = [];
  const identityByCandidate = new Map<string, string>();
  for (const raw of root.items) {
    const item = record(raw);
    if (!item) return { kind: "refused", reason: "response_shape_invalid" };
    if (item.mode !== "test") return { kind: "refused", reason: "non_test_record" };
    if (typeof item.direction !== "string" || !ALLOWED_DIRECTIONS.has(item.direction))
      return { kind: "refused", reason: "unexpected_direction" };
    const x12 = record(item.x12);
    const metadata = record(x12?.metadata);
    const transaction = record(metadata?.transaction);
    if (transaction?.transactionSetIdentifier !== "837")
      return { kind: "refused", reason: "unexpected_transaction_set" };
    if (
      typeof item.transactionId !== "string" ||
      !UUID.test(item.transactionId) ||
      typeof item.fileExecutionId !== "string" ||
      !UUID.test(item.fileExecutionId) ||
      typeof item.processedAt !== "string" ||
      !Number.isFinite(Date.parse(item.processedAt))
    )
      return { kind: "refused", reason: "response_shape_invalid" };
    const matchingElement = identityElements(item, pcn);
    if (matchingElement === null) return { kind: "refused", reason: "response_shape_invalid" };
    const matchingIdentifier = matchingElement !== "";
    normalizedItems.push({
      ...item,
      businessIdentifiers: matchingIdentifier
        ? (item.businessIdentifiers as unknown[]).filter((rawIdentifier) => {
            const id = record(rawIdentifier)!;
            const elementId = typeof id.elementId === "string" ? id.elementId : "";
            const element = typeof id.element === "string" ? id.element : "";
            return (
              id.value === pcn &&
              (elementId === "102" ||
                elementId === "127" ||
                element === "CLM-01" ||
                element === "BHT-03")
            );
          })
        : [],
    });
    if (item.direction === "OUTBOUND" && matchingIdentifier) {
      const interchange = record(metadata?.interchange);
      const group = record(metadata?.functionalGroup);
      const actualControls = [
        interchange?.controlNumber,
        group?.controlNumber,
        transaction.controlNumber,
      ].map((value) => String(value ?? "").trim());
      const expectedControls = [
        input.expected.interchangeControlNumber,
        input.expected.groupControlNumber,
        input.expected.transactionControlNumber,
      ];
      const processedAt = Date.parse(item.processedAt);
      if (
        processedAt < input.from.getTime() ||
        processedAt > input.to.getTime() ||
        actualControls.some((value, index) => value !== expectedControls[index])
      )
        return { kind: "refused", reason: "candidate_correlation_mismatch" };
      identityByCandidate.set(`${item.transactionId}/${item.fileExecutionId}`, matchingElement);
    }
  }

  const parserBody = new TextEncoder().encode(JSON.stringify({ items: normalizedItems }));
  const parsed = parseStediOriginal837ListPage({
    body: parserBody,
    expected: input.expected,
    from: input.from,
    to: input.to,
  });
  if (parsed.kind !== "valid") return { kind: "refused", reason: "response_shape_invalid" };
  const candidates: StediF2cCandidate[] = parsed.candidates.map((candidate) => ({
    ...candidate,
    direction: "OUTBOUND",
    mode: "test",
    transactionSetId: "837",
    businessIdentifierElementId:
      identityByCandidate.get(`${candidate.transactionId}/${candidate.fileExecutionId}`) ?? "",
    interchangeControlNumber: input.expected.interchangeControlNumber,
    groupControlNumber: input.expected.groupControlNumber,
    transactionControlNumber: input.expected.transactionControlNumber,
  }));
  return {
    kind: "valid",
    candidates,
    itemCount: normalizedItems.length,
    nextPageToken: typeof root.nextPageToken === "string" ? root.nextPageToken : null,
  };
}

export interface StediF2cArtifactIdentity {
  readonly controlIdentity: Stedi837ControlIdentity;
  readonly pcn: string;
  readonly payerId: string;
  readonly billingNpi: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
  readonly chargeCents: number;
  readonly interchangeUsage: string;
}

export interface StediF2cArtifactInspection {
  readonly kind: "valid" | "mismatch";
  readonly byteCount: number;
  readonly sha256: string;
  readonly exactByteMatch: boolean;
  readonly interchangeComplete: boolean;
  readonly semanticCorrelation: boolean;
  readonly isaCount: number;
  readonly ieaCount: number;
  readonly groupCount: number;
  readonly transactionCount: number;
  readonly declaredSegmentCountsMatch: boolean;
  readonly controlNumbersMatch: boolean;
  readonly claimIdentityMatches: boolean;
}

export function inspectStediF2cOriginalArtifact(input: {
  readonly bytes: Uint8Array;
  readonly expectedBytes: Uint8Array;
  readonly expectedSha256: string;
  readonly expected: StediF2cArtifactIdentity;
}): StediF2cArtifactInspection {
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const exactByteMatch =
    sha256 === input.expectedSha256 &&
    Buffer.from(input.bytes).equals(Buffer.from(input.expectedBytes));
  const byteCount = input.bytes.byteLength;
  try {
    const rawX12 = new TextDecoder("utf-8", { fatal: true }).decode(input.bytes);
    if (!rawX12.startsWith("ISA")) throw new Error("x12_start_invalid");
    const x12 = tokenizeInterchange(rawX12);
    const segments = x12.segments;
    const all = (id: string) => segments.filter((segment) => segment[0] === id);
    const isaRows = all("ISA");
    const ieaRows = all("IEA");
    const gsRows = all("GS");
    const geRows = all("GE");
    const stRows = all("ST");
    const seRows = all("SE");
    const clmRows = all("CLM");
    const isa = isaRows[0];
    const iea = ieaRows[0];
    const gs = gsRows[0];
    const ge = geRows[0];
    const st = stRows[0];
    const se = seRows[0];
    const clm = clmRows[0];
    const start = st ? segments.indexOf(st) : -1;
    const end = se ? segments.indexOf(se) : -1;
    const parsed = extractX12SubmissionEvidence(
      rawX12,
      input.expected.controlIdentity.interchangeControlNumber,
    );
    const claim = parsed.claims.length === 1 ? parsed.claims[0] : undefined;
    const lineChargeCents = claim?.serviceLines.reduce(
      (sum, line) => sum + (line.chargeCents ?? 0),
      0,
    );
    const controlsMatch = Boolean(
      isa?.[13]?.trim() === input.expected.controlIdentity.interchangeControlNumber &&
        gs?.[6]?.trim() === input.expected.controlIdentity.groupControlNumber &&
        st?.[2]?.trim() === input.expected.controlIdentity.transactionControlNumber &&
        iea?.[2]?.trim() === isa?.[13]?.trim() &&
        ge?.[2]?.trim() === gs?.[6]?.trim() &&
        se?.[2]?.trim() === st?.[2]?.trim(),
    );
    const segmentCountsMatch = Boolean(
      start >= 0 &&
        end >= start &&
        Number(se?.[1]) === end - start + 1 &&
        Number(ge?.[1]) === gsRows.length &&
        Number(iea?.[1]) === gsRows.length,
    );
    const interchangeComplete = Boolean(
      segments[0]?.[0] === "ISA" &&
        segments.at(-1)?.[0] === "IEA" &&
        isaRows.length === 1 &&
        ieaRows.length === 1 &&
        gsRows.length === 1 &&
        geRows.length === 1 &&
        stRows.length === 1 &&
        seRows.length === 1 &&
        clmRows.length === 1 &&
        segmentCountsMatch &&
        controlsMatch,
    );
    const claimIdentityMatches = Boolean(
      parsed.transactionSet === "837I" &&
        claim?.pcn === input.expected.pcn &&
        claim.payerId === input.expected.payerId &&
        claim.billingNpi === input.expected.billingNpi &&
        claim.serviceFrom === input.expected.serviceFrom &&
        claim.serviceTo === input.expected.serviceTo &&
        lineChargeCents === input.expected.chargeCents &&
        clm?.[2] === (input.expected.chargeCents / 100).toFixed(2) &&
        isa?.[15] === input.expected.interchangeUsage,
    );
    const semanticCorrelation = controlsMatch && claimIdentityMatches;
    return {
      kind: exactByteMatch && interchangeComplete && semanticCorrelation ? "valid" : "mismatch",
      byteCount,
      sha256,
      exactByteMatch,
      interchangeComplete,
      semanticCorrelation,
      isaCount: isaRows.length,
      ieaCount: ieaRows.length,
      groupCount: gsRows.length,
      transactionCount: stRows.length,
      declaredSegmentCountsMatch: segmentCountsMatch,
      controlNumbersMatch: controlsMatch,
      claimIdentityMatches,
    };
  } catch {
    return {
      kind: "mismatch",
      byteCount,
      sha256,
      exactByteMatch,
      interchangeComplete: false,
      semanticCorrelation: false,
      isaCount: 0,
      ieaCount: 0,
      groupCount: 0,
      transactionCount: 0,
      declaredSegmentCountsMatch: false,
      controlNumbersMatch: false,
      claimIdentityMatches: false,
    };
  }
}

export type StediF2cDiscoveryResult =
  | {
      readonly kind: "unique_candidate";
      readonly candidate: StediF2cCandidate;
      readonly pages: number;
      readonly itemCount: number;
      readonly candidateCount: number;
    }
  | {
      readonly kind: "not_found" | "ambiguous" | "incomplete";
      readonly pages: number;
      readonly itemCount: number;
      readonly candidateCount: number;
    }
  | {
      readonly kind: "refused";
      readonly pages: number;
      readonly itemCount: number;
      readonly candidateCount: number;
      readonly reason:
        | "response_shape_invalid"
        | "non_test_record"
        | "unexpected_transaction_set"
        | "unexpected_direction"
        | "candidate_correlation_mismatch";
    };

/** Follow only returned pagination tokens and never exceed the approved three List GETs. */
export async function discoverStediF2cCandidate(input: {
  readonly requestPage: (pageToken?: string) => Promise<StediF2cPageInspection>;
  readonly maxPages?: number;
}): Promise<StediF2cDiscoveryResult> {
  const maxPages = input.maxPages ?? STEDI_F2C_SCOPE.maxListGetAttempts;
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 3)
    throw new RangeError("invalid F2C List Transactions budget");
  const candidates = new Map<string, StediF2cCandidate>();
  const tokens = new Set<string>();
  let pageToken: string | undefined;
  let itemCount = 0;
  let pages = 0;
  while (pages < maxPages) {
    pages += 1;
    const page = await input.requestPage(pageToken);
    if (page.kind === "refused")
      return {
        kind: "refused",
        pages,
        itemCount,
        candidateCount: candidates.size,
        reason: page.reason,
      };
    itemCount += page.itemCount;
    for (const candidate of page.candidates) {
      candidates.set(`${candidate.transactionId}/${candidate.fileExecutionId}`, candidate);
    }
    const nextPageToken = page.nextPageToken;
    if (nextPageToken === null) {
      pageToken = undefined;
      break;
    }
    if (tokens.has(nextPageToken))
      return { kind: "incomplete", pages, itemCount, candidateCount: candidates.size };
    tokens.add(nextPageToken);
    pageToken = nextPageToken;
  }
  if (pageToken !== undefined && pages === maxPages)
    return { kind: "incomplete", pages, itemCount, candidateCount: candidates.size };
  if (candidates.size > 1)
    return { kind: "ambiguous", pages, itemCount, candidateCount: candidates.size };
  if (candidates.size === 1)
    return {
      kind: "unique_candidate",
      candidate: [...candidates.values()][0]!,
      pages,
      itemCount,
      candidateCount: 1,
    };
  return { kind: "not_found", pages, itemCount, candidateCount: 0 };
}

export interface StediF2cCampaignPaths {
  readonly journalPath: string;
  readonly lockPath: string;
  readonly appendOnlyLogPath: string;
  readonly evidenceDirectory: string;
}

export class StediF2cReservationError extends Error {
  readonly code: "scope_invalid" | "already_reserved" | "reservation_failed";

  constructor(code: StediF2cReservationError["code"]) {
    super(
      code === "scope_invalid"
        ? "F2C campaign scope is invalid"
        : code === "already_reserved"
          ? "F2C one-use campaign is already reserved"
          : "F2C one-use campaign reservation failed closed",
    );
    this.name = "StediF2cReservationError";
    this.code = code;
  }
}

async function pathStat(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function stediF2cCampaignStateExists(paths: StediF2cCampaignPaths): Promise<boolean> {
  const entries = await Promise.all(
    [paths.journalPath, paths.lockPath, paths.appendOnlyLogPath, paths.evidenceDirectory].map(
      pathStat,
    ),
  );
  return entries.some((entry) => entry !== null);
}

/** Exclusively reserve a fresh F2C campaign before credential resolution; partial state is retained. */
export async function reserveStediF2cCampaign(
  paths: StediF2cCampaignPaths,
  initialJournal: Record<string, unknown>,
): Promise<FileHandle> {
  if (
    initialJournal.campaign !== STEDI_F2C_CAMPAIGN_ID ||
    initialJournal.maxGetAttempts !== STEDI_F2C_SCOPE.maxGetAttempts ||
    typeof initialJournal.startedAt !== "string"
  )
    throw new StediF2cReservationError("scope_invalid");
  if (await stediF2cCampaignStateExists(paths))
    throw new StediF2cReservationError("already_reserved");

  let lockHandle: FileHandle | undefined;
  let journalHandle: FileHandle | undefined;
  let appendOnlyLog: FileHandle | undefined;
  try {
    await mkdir(paths.evidenceDirectory, { mode: 0o700 });
    await chmod(paths.evidenceDirectory, 0o700);
    lockHandle = await open(paths.lockPath, "wx", 0o600);
    await lockHandle.writeFile(
      JSON.stringify({ campaign: STEDI_F2C_CAMPAIGN_ID, startedAt: initialJournal.startedAt }),
    );
    await lockHandle.sync();
    await lockHandle.close();
    lockHandle = undefined;
    await chmod(paths.lockPath, 0o600);

    journalHandle = await open(paths.journalPath, "wx", 0o600);
    await journalHandle.writeFile(JSON.stringify(initialJournal, null, 2));
    await journalHandle.sync();
    await journalHandle.close();
    journalHandle = undefined;
    await chmod(paths.journalPath, 0o600);

    appendOnlyLog = await open(paths.appendOnlyLogPath, "wx", 0o600);
    await chmod(paths.appendOnlyLogPath, 0o600);
    return appendOnlyLog;
  } catch {
    await lockHandle?.close().catch(() => undefined);
    await journalHandle?.close().catch(() => undefined);
    await appendOnlyLog?.close().catch(() => undefined);
    throw new StediF2cReservationError("reservation_failed");
  }
}
