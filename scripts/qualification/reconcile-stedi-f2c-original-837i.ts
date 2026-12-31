import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type StediArtifactAccountBinding,
  StediReadOnlyGetBudget,
  downloadStediInputDocument,
  extractX12SubmissionEvidence,
  inspectStediInputRedirect,
  tokenizeInterchange,
} from "@chartwarden/x12-837-client";
import {
  STEDI_F2C_CAMPAIGN_ID,
  STEDI_F2C_ORIGINAL_SHA256,
  STEDI_F2C_SCOPE,
  STEDI_F2C_STORAGE_HOST,
  type StediF2cCampaignPaths,
  type StediF2cCandidate,
  StediF2cReservationError,
  buildStediF2cInventoryUrl,
  discoverStediF2cCandidate,
  hasExactStediF2cAuthorization,
  inspectStediF2cInventoryPage,
  inspectStediF2cOriginalArtifact,
  reserveStediF2cCampaign,
  stediF2cCampaignStateExists,
} from "./stedi-f2c-original-837i-campaign.js";

const ROOT = "/home/jacob/Desktop/Programmation/WardenX/wardenx";
const REQUIRED_BRANCH = "feat/billing-stedi-test-qualification";
const STARTING_COMMIT = "2a5605775e21b99b75222540542868d0adc8891f";
const PRIVATE_ROOT = "/home/jacob/.local/share/chartwarden/private";
const PRIVATE_DIR = join(PRIVATE_ROOT, "stedi-20261209-confirmation");
const ARTIFACT = join(PRIVATE_DIR, "stedi-oregon-hospice-raw-837i-20261212-r1.x12");
const ATTEMPT_MARKER = join(
  PRIVATE_DIR,
  `.stedi-dispatch-attempt-${STEDI_F2C_ORIGINAL_SHA256}.json`,
);
const LIVE_RESULT = join(PRIVATE_DIR, "stedi-oregon-hospice-raw-837i-20261212-r1-live-result.json");
const JOURNAL_PATH = join(
  PRIVATE_DIR,
  `.stedi-f2c-original-837i-${STEDI_F2C_ORIGINAL_SHA256}.json`,
);
const LOCK_PATH = join(PRIVATE_DIR, `.stedi-f2c-original-837i-${STEDI_F2C_ORIGINAL_SHA256}.lock`);
const APPEND_ONLY_LOG_PATH = join(
  PRIVATE_DIR,
  `.stedi-f2c-original-837i-${STEDI_F2C_ORIGINAL_SHA256}.ndjson`,
);
const EVIDENCE_DIR = join(PRIVATE_DIR, "stedi-f2c-original-837i");
const CAMPAIGN_PATHS: StediF2cCampaignPaths = {
  journalPath: JOURNAL_PATH,
  lockPath: LOCK_PATH,
  appendOnlyLogPath: APPEND_ONLY_LOG_PATH,
  evidenceDirectory: EVIDENCE_DIR,
};
const CORE_ORIGIN = "https://core.us.stedi.com";
const CORE_PREFIX = "/2023-08-01";
const MAX_BYTES = 1_048_576;
const MAX_REDIRECT_BODY = 16_384;
const EXPECTED_BILLING_BRANCH = "1986b0cbfb85d849cb0e4d0ac79660f253e5c0ec";
const EXPECTED_E2E_BRANCH = "66fe8992afb86fcb525276bf9e5e4025d51b0475";
const EXPECTED_STASHES = [
  "b3dbfd747251c3962b2890401f3c4e680551bdff",
  "57288f430de53930a9e27c8f7545ca451b9c601d",
  "8daf55e7660fd04f92fd845c5aae427b3b9e2bd7",
];

type SafeCode =
  | "authorization_missing_or_mismatched"
  | "environment_isolation_failed"
  | "repository_binding_mismatch"
  | "campaign_binding_mismatch"
  | "protected_reference_mismatch"
  | "required_local_evidence_unavailable"
  | "campaign_already_consumed"
  | "historical_artifact_integrity_mismatch"
  | "invalid_transaction_or_execution_identifier"
  | "credential_resolver_unavailable"
  | "output_directory_unavailable"
  | "http_failure"
  | "response_status_unexpected"
  | "response_body_invalid"
  | "non_test_record"
  | "unexpected_transaction_set"
  | "unexpected_direction"
  | "candidate_correlation_mismatch"
  | "candidate_ambiguous"
  | "candidate_not_found"
  | "pagination_incomplete"
  | "destination_refused"
  | "artifact_integrity_unresolved"
  | "unexpected_internal_error";

class SafeStop extends Error {
  readonly code: SafeCode;

  constructor(code: SafeCode) {
    super(code);
    this.name = "SafeStop";
    this.code = code;
  }
}

interface RequestRecord {
  readonly sequence: number;
  readonly kind: "list_837" | "input_837" | "download_837";
  readonly method: "GET";
  readonly host: string;
  readonly pathClass: string;
  readonly credential: "test-key" | "none";
  readonly startedAt: string;
  status: number | null;
  completedAt: string | null;
  outcome: "attempting" | "response" | "network_error";
  byteCount?: number;
  pageNumber?: number;
}

interface PreparedArtifact {
  readonly bytes: Uint8Array;
  readonly identity: ReturnType<typeof identityFromArtifact>;
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function modeIs(path: string, expected: number): Promise<boolean> {
  try {
    const entry = await lstat(path);
    return !entry.isSymbolicLink() && (entry.mode & 0o777) === expected;
  } catch {
    return false;
  }
}

async function atomicPrivateWrite(path: string, bytes: Uint8Array): Promise<void> {
  const temporaryPath = `${path}.tmp-${process.pid}`;
  await writeFile(temporaryPath, bytes, { mode: 0o600, flag: "wx" });
  await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, path);
  await chmod(path, 0o600);
}

function git(args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    throw new SafeStop("repository_binding_mismatch");
  }
}

function isAncestor(ancestor: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, "HEAD"], {
      cwd: ROOT,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function assertEnvironmentIsolation(environment: Record<string, string | undefined>): void {
  const forbidden = [
    "STEDI_API_KEY",
    "STEDI_TEST_API_KEY",
    "CLAIMMD_ACCOUNT_KEY",
    "CLAIMMD_API_KEY",
    "CLAIMMD_WEBHOOK_PAYLOAD_KEY",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ];
  if (forbidden.some((name) => environment[name] !== undefined))
    throw new SafeStop("environment_isolation_failed");
  if (environment.BUN_OPTIONS !== "--no-env-file")
    throw new SafeStop("environment_isolation_failed");
}

function identityFromArtifact(bytes: Uint8Array) {
  let rawX12: string;
  try {
    rawX12 = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new SafeStop("historical_artifact_integrity_mismatch");
  }
  try {
    const x12 = tokenizeInterchange(rawX12);
    const segments = x12.segments;
    const one = (id: string) => {
      const matches = segments.filter((segment) => segment[0] === id);
      if (matches.length !== 1) throw new Error("segment_cardinality");
      return matches[0]!;
    };
    const isa = one("ISA");
    const gs = one("GS");
    const st = one("ST");
    const iea = one("IEA");
    const ge = one("GE");
    const se = one("SE");
    const parsed = extractX12SubmissionEvidence(rawX12, isa[13]);
    const claim = parsed.claims.length === 1 ? parsed.claims[0] : undefined;
    if (
      parsed.transactionSet !== "837I" ||
      !claim ||
      claim.pcn !== STEDI_F2C_SCOPE.patientControlNumber ||
      claim.payerId !== "06014" ||
      claim.billingNpi !== "1234567893" ||
      claim.serviceFrom !== "20261210" ||
      claim.serviceTo !== "20261210" ||
      claim.serviceLines.reduce((sum, line) => sum + (line.chargeCents ?? 0), 0) !== 21_321 ||
      Number(se[1]) <= 0 ||
      Number(ge[1]) !== 1 ||
      Number(iea[1]) !== 1 ||
      iea[2] !== isa[13] ||
      ge[2] !== gs[6] ||
      se[2] !== st[2] ||
      isa[15] !== "T"
    )
      throw new Error("artifact_identity_mismatch");
    return {
      controlIdentity: {
        interchangeControlNumber: isa[13]!,
        groupControlNumber: gs[6]!,
        transactionControlNumber: st[2]!,
        claimControlNumber: claim.pcn,
      },
      pcn: claim.pcn,
      payerId: claim.payerId,
      billingNpi: claim.billingNpi,
      serviceFrom: claim.serviceFrom,
      serviceTo: claim.serviceTo,
      chargeCents: 21_321,
      interchangeUsage: "T",
    } as const;
  } catch {
    throw new SafeStop("historical_artifact_integrity_mismatch");
  }
}

async function inspectCredentialResolver(): Promise<void> {
  try {
    const linkPath = resolve(ROOT, ".env");
    if (!(await lstat(linkPath)).isSymbolicLink()) throw new Error("link");
    const target = await realpath(linkPath);
    if (!target.startsWith(`${PRIVATE_ROOT}/`)) throw new Error("target");
    const fileStat = await lstat(target);
    if (!fileStat.isFile() || fileStat.isSymbolicLink() || (fileStat.mode & 0o777) !== 0o600)
      throw new Error("file_mode");
    if (!(await modeIs(dirname(target), 0o700))) throw new Error("directory_mode");
  } catch {
    throw new SafeStop("credential_resolver_unavailable");
  }
}

async function checkPreparedState(
  environment: Record<string, string | undefined>,
): Promise<PreparedArtifact> {
  if (!hasExactStediF2cAuthorization(environment))
    throw new SafeStop("authorization_missing_or_mismatched");
  assertEnvironmentIsolation(environment);
  if (
    process.cwd() !== ROOT ||
    git(["rev-parse", "--show-toplevel"]) !== ROOT ||
    git(["branch", "--show-current"]) !== REQUIRED_BRANCH ||
    !isAncestor(STARTING_COMMIT) ||
    git(["status", "--porcelain"]).length !== 0
  )
    throw new SafeStop("repository_binding_mismatch");
  if (
    git(["rev-parse", "design/billing-access-policy"]) !== EXPECTED_BILLING_BRANCH ||
    git(["rev-parse", "qualification/bil-e2e-local"]) !== EXPECTED_E2E_BRANCH ||
    JSON.stringify(git(["stash", "list", "--format=%H"]).split("\n").filter(Boolean)) !==
      JSON.stringify(EXPECTED_STASHES)
  )
    throw new SafeStop("protected_reference_mismatch");
  if (!(await modeIs(PRIVATE_DIR, 0o700))) throw new SafeStop("output_directory_unavailable");
  if (await stediF2cCampaignStateExists(CAMPAIGN_PATHS))
    throw new SafeStop("campaign_already_consumed");
  const docs = [
    "docs/audits/clearinghouse-integration/STEDI_F1_REQUEST_EVIDENCE_20261217.md",
    "docs/audits/clearinghouse-integration/STEDI_F2A_SECURE_DOWNLOAD_QUALIFICATION.md",
    "docs/audits/clearinghouse-integration/STEDI_F2B_RAW_277CA_RETRIEVAL.md",
    "docs/audits/clearinghouse-integration/STEDI_F2B_R1_RAW_277CA_RECOVERY.md",
    "docs/audits/clearinghouse-integration/STEDI_SANDBOX_RUNBOOK_20261025.md",
    "docs/audits/clearinghouse-integration/STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md",
  ];
  for (const path of docs) {
    try {
      await stat(join(ROOT, path));
    } catch {
      throw new SafeStop("required_local_evidence_unavailable");
    }
  }
  try {
    const artifactStat = await lstat(ARTIFACT);
    if (
      !artifactStat.isFile() ||
      artifactStat.isSymbolicLink() ||
      (artifactStat.mode & 0o777) !== 0o600 ||
      artifactStat.size !== 922 ||
      !(await modeIs(ATTEMPT_MARKER, 0o600)) ||
      !(await modeIs(LIVE_RESULT, 0o600))
    )
      throw new Error("artifact_attributes");
    const bytes = new Uint8Array(await readFile(ARTIFACT));
    if (digest(bytes) !== STEDI_F2C_ORIGINAL_SHA256)
      throw new SafeStop("historical_artifact_integrity_mismatch");
    const marker = JSON.parse(await readFile(ATTEMPT_MARKER, "utf8")) as Record<string, unknown>;
    const result = JSON.parse(await readFile(LIVE_RESULT, "utf8")) as Record<string, unknown>;
    if (
      marker.artifactSha256 !== STEDI_F2C_ORIGINAL_SHA256 ||
      marker.patientControlNumber !== STEDI_F2C_SCOPE.patientControlNumber ||
      marker.disposition !== "POST_MAY_HAVE_BEEN_SENT" ||
      result.preparedArtifactSha256 !== STEDI_F2C_ORIGINAL_SHA256 ||
      result.patientControlNumber !== STEDI_F2C_SCOPE.patientControlNumber
    )
      throw new SafeStop("historical_artifact_integrity_mismatch");
    const identity = identityFromArtifact(bytes);
    await inspectCredentialResolver();
    return { bytes, identity };
  } catch (error) {
    if (error instanceof SafeStop) throw error;
    throw new SafeStop("required_local_evidence_unavailable");
  }
}

async function loadDedicatedTestCredential(): Promise<string> {
  assertEnvironmentIsolation(process.env);
  const linkPath = resolve(ROOT, ".env");
  try {
    const target = await realpath(linkPath);
    if (!target.startsWith(`${PRIVATE_ROOT}/`)) throw new Error("target");
    const lines = (await readFile(target, "utf8")).split(/\r?\n/);
    let testCount = 0;
    let testValue = "";
    for (const line of lines) {
      if (/^\s*STEDI_API_KEY\s*=/.test(line)) throw new Error("production_configured");
      const found = line.match(/^STEDI_TEST_API_KEY=(.*)$/);
      if (!found) continue;
      testCount += 1;
      testValue = found[1]!.trim().replace(/^(['"])(.*)\1$/, "$2");
    }
    if (testCount !== 1 || !testValue || /\s/.test(testValue) || testValue.startsWith("$"))
      throw new Error("test_key_missing");
    return testValue;
  } catch {
    throw new SafeStop("credential_resolver_unavailable");
  }
}

async function readBounded(response: Response, maxBytes: number, allowEmpty: boolean) {
  const encoding = response.headers.get("content-encoding");
  if (encoding !== null && encoding.trim().toLowerCase() !== "identity") {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.headers.has("content-range")) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const contentLength = response.headers.get("content-length");
  let expectedLength: number | null = null;
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    expectedLength = Number(contentLength);
    if (!Number.isSafeInteger(expectedLength) || expectedLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
  }
  if (!response.body) return allowEmpty ? new Uint8Array() : null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      return null;
    }
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(chunk.value);
  }
  if (total === 0 && !allowEmpty) return null;
  if (expectedLength !== null && expectedLength !== total) return null;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function safePath(kind: RequestRecord["kind"]): string {
  if (kind === "list_837") return `${CORE_PREFIX}/transactions`;
  if (kind === "input_837") return `${CORE_PREFIX}/executions/{authorized}/input`;
  return "/write/input/{redacted}";
}

export function isStediF2cRequestAuthorized(input: {
  readonly kind: RequestRecord["kind"];
  readonly url: URL;
  readonly candidateExecutionId: string | null;
  readonly binding: StediArtifactAccountBinding | null;
  readonly pageToken?: string;
}): boolean {
  const { kind, url } = input;
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash)
    return false;
  if (kind === "list_837") {
    if (url.origin !== CORE_ORIGIN || url.pathname !== `${CORE_PREFIX}/transactions`) return false;
    const expected: [string, string][] = [
      ["mode", "test"],
      ["transactionSetId", "837"],
      ["from", STEDI_F2C_SCOPE.from],
      ["to", STEDI_F2C_SCOPE.to],
      ["pageSize", "100"],
    ];
    if (input.pageToken !== undefined) expected.push(["pageToken", input.pageToken]);
    const entries = [...url.searchParams.entries()];
    return (
      entries.length === expected.length &&
      new Set(entries.map(([key]) => key)).size === entries.length &&
      expected.every(([key, value]) => url.searchParams.get(key) === value) &&
      !url.searchParams.has("businessIdentifier") &&
      !url.searchParams.has("elementId") &&
      !url.searchParams.has("direction")
    );
  }
  if (kind === "input_837")
    return (
      input.candidateExecutionId !== null &&
      url.origin === CORE_ORIGIN &&
      url.pathname === `${CORE_PREFIX}/executions/${input.candidateExecutionId}/input` &&
      !url.search
    );
  if (input.candidateExecutionId === null || !input.binding) return false;
  return (
    url.hostname === STEDI_F2C_STORAGE_HOST &&
    input.binding.fileExecutionId === input.candidateExecutionId &&
    inspectStediInputRedirect(
      {
        status: 302,
        body: new Uint8Array(),
        locationHeader: url.href,
      },
      input.binding,
    ).kind === "allowed"
  );
}

export function stediF2cPageRefusalCode(
  reason:
    | "response_shape_invalid"
    | "non_test_record"
    | "unexpected_transaction_set"
    | "unexpected_direction"
    | "candidate_correlation_mismatch",
): SafeCode {
  return reason === "response_shape_invalid" ? "response_body_invalid" : reason;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const preflightOnly = args.length === 1 && args[0] === "--preflight-only";
  const boundaryOnly = args.length === 1 && args[0] === "--credential-boundary-only";
  const runAuthorized = args.length === 1 && args[0] === "--run-authorized";
  if (!(preflightOnly || boundaryOnly || runAuthorized))
    throw new SafeStop("authorization_missing_or_mismatched");

  let prepared: PreparedArtifact;
  try {
    prepared = await checkPreparedState(process.env);
  } catch (error) {
    const code = error instanceof SafeStop ? error.code : "unexpected_internal_error";
    process.stderr.write(
      `${JSON.stringify({ result: "refused", code, credentialLoaded: false, requestAttempts: 0, campaignReserved: false })}\n`,
    );
    process.exitCode = 1;
    return;
  }

  if (preflightOnly || boundaryOnly) {
    process.stdout.write(
      `${JSON.stringify({
        result: "passed",
        campaign: STEDI_F2C_CAMPAIGN_ID,
        credentialLoaded: false,
        requestAttempts: 0,
        campaignReserved: false,
        credentialResolutionBoundaryReached: boundaryOnly,
        nextBoundary: "credential_resolution",
      })}\n`,
    );
    return;
  }

  const startedAt = new Date().toISOString();
  const requests: RequestRecord[] = [];
  const pagination: Array<Record<string, unknown>> = [];
  const candidates: StediF2cCandidate[] = [];
  const journal: Record<string, unknown> = {
    schemaVersion: 1,
    campaign: STEDI_F2C_CAMPAIGN_ID,
    account: STEDI_F2C_SCOPE.account,
    accountIdentityProvenance: STEDI_F2C_SCOPE.accountIdentityProvenance,
    mode: STEDI_F2C_SCOPE.mode,
    credentialReference: STEDI_F2C_SCOPE.credentialReference,
    purpose: STEDI_F2C_SCOPE.purpose,
    claim: {
      portalClaimId: STEDI_F2C_SCOPE.portalClaimId,
      patientControlNumber: STEDI_F2C_SCOPE.patientControlNumber,
      serviceDate: "2026-12-10",
      billedAmount: "213.21",
      payerId: "06014",
      stediPayerId: "GXSZD",
    },
    originalSubmissionSha256: STEDI_F2C_ORIGINAL_SHA256,
    maxGetAttempts: STEDI_F2C_SCOPE.maxGetAttempts,
    queryScope: {
      mode: "test",
      transactionSetId: "837",
      from: STEDI_F2C_SCOPE.from,
      to: STEDI_F2C_SCOPE.to,
      pageSize: 100,
      direction: null,
      businessIdentifier: null,
      elementId: null,
      maxListGetAttempts: 3,
      maxInputGetAttempts: 1,
      maxStorageGetAttempts: 1,
      maxGetAttempts: 5,
    },
    operatorAuthorization: {
      source: "explicit operator authorization in this session",
      campaignId: STEDI_F2C_SCOPE.campaignId,
      account: STEDI_F2C_SCOPE.account,
      mode: STEDI_F2C_SCOPE.mode,
      credentialReference: STEDI_F2C_SCOPE.credentialReference,
      storageHostname: STEDI_F2C_SCOPE.storageHostname,
      maxGetAttempts: STEDI_F2C_SCOPE.maxGetAttempts,
      purpose: STEDI_F2C_SCOPE.purpose,
      recordedAt: startedAt,
    },
    requests,
    pagination,
    matchedCandidates: candidates,
    state: "IN_PROGRESS",
    startedAt,
  };

  let logHandle: Awaited<ReturnType<typeof reserveStediF2cCampaign>>;
  try {
    logHandle = await reserveStediF2cCampaign(CAMPAIGN_PATHS, journal);
  } catch (error) {
    const code =
      error instanceof StediF2cReservationError && error.code === "scope_invalid"
        ? "campaign_binding_mismatch"
        : error instanceof StediF2cReservationError && error.code === "already_reserved"
          ? "campaign_already_consumed"
          : "output_directory_unavailable";
    process.stderr.write(
      `${JSON.stringify({ result: "refused", code, credentialLoaded: false, requestAttempts: 0, campaignReserved: false })}\n`,
    );
    process.exitCode = 1;
    return;
  }

  let credentialLoaded = false;
  let apiKey = "";
  const requestCounts = { list: 0, input: 0, storage: 0 };
  const persistJournal = async () => {
    await atomicPrivateWrite(
      JOURNAL_PATH,
      new TextEncoder().encode(JSON.stringify(journal, null, 2)),
    );
  };
  const logEvent = async (event: string, data: Record<string, unknown>) => {
    await logHandle.writeFile(`${JSON.stringify({ event, ...data })}\n`);
    await logHandle.sync();
  };

  try {
    try {
      apiKey = await loadDedicatedTestCredential();
      credentialLoaded = true;
    } catch (error) {
      throw error instanceof SafeStop ? error : new SafeStop("credential_resolver_unavailable");
    }

    const budget = new StediReadOnlyGetBudget(STEDI_F2C_SCOPE.maxGetAttempts);
    const sendGet = async (input: {
      readonly kind: RequestRecord["kind"];
      readonly url: URL;
      readonly authenticated: boolean;
      readonly redirect: "manual" | "error";
      readonly pageToken?: string;
      readonly candidateExecutionId: string | null;
      readonly pageNumber?: number;
    }): Promise<Response> => {
      const binding: StediArtifactAccountBinding | null = input.candidateExecutionId
        ? {
            mode: "test",
            credentialReference: "chartwarden-stedi-api-key",
            fileExecutionId: input.candidateExecutionId,
          }
        : null;
      const valid = isStediF2cRequestAuthorized({
        kind: input.kind,
        url: input.url,
        candidateExecutionId: input.candidateExecutionId,
        binding,
        ...(input.pageToken !== undefined ? { pageToken: input.pageToken } : {}),
      });
      const expectedAuth = input.kind !== "download_837";
      const expectedRedirect = input.kind === "input_837" ? "manual" : "error";
      if (!valid || input.authenticated !== expectedAuth || input.redirect !== expectedRedirect)
        throw new SafeStop("destination_refused");
      if (input.kind === "list_837" && requestCounts.list >= STEDI_F2C_SCOPE.maxListGetAttempts)
        throw new SafeStop("pagination_incomplete");
      if (input.kind === "input_837" && requestCounts.input >= 1)
        throw new SafeStop("campaign_already_consumed");
      if (input.kind === "download_837" && requestCounts.storage >= 1)
        throw new SafeStop("campaign_already_consumed");
      const sequence = budget.reserve();
      if (input.kind === "list_837") requestCounts.list += 1;
      else if (input.kind === "input_837") requestCounts.input += 1;
      else requestCounts.storage += 1;
      const request: RequestRecord = {
        sequence,
        kind: input.kind,
        method: "GET",
        host: input.url.hostname,
        pathClass: safePath(input.kind),
        credential: input.authenticated ? "test-key" : "none",
        startedAt: new Date().toISOString(),
        status: null,
        completedAt: null,
        outcome: "attempting",
        ...(input.pageNumber !== undefined ? { pageNumber: input.pageNumber } : {}),
      };
      requests.push(request);
      await logEvent("request_attempt", { ...request });
      await persistJournal();
      try {
        const response = await fetch(input.url, {
          method: "GET",
          headers: input.authenticated ? { Authorization: apiKey } : {},
          credentials: "omit",
          referrerPolicy: "no-referrer",
          redirect: input.redirect,
          signal: AbortSignal.timeout(15_000),
        });
        request.status = response.status;
        request.completedAt = new Date().toISOString();
        request.outcome = "response";
        await logEvent("response_received", { ...request });
        await persistJournal();
        return response;
      } catch {
        request.completedAt = new Date().toISOString();
        request.outcome = "network_error";
        await logEvent("network_error", { ...request });
        await persistJournal();
        throw new SafeStop("http_failure");
      }
    };

    const from = new Date(STEDI_F2C_SCOPE.from);
    const to = new Date(STEDI_F2C_SCOPE.to);
    const discovery = await discoverStediF2cCandidate({
      requestPage: async (pageToken) => {
        const pageNumber = requestCounts.list + 1;
        const url = buildStediF2cInventoryUrl(pageToken);
        const response = await sendGet({
          kind: "list_837",
          url,
          authenticated: true,
          redirect: "error",
          candidateExecutionId: null,
          ...(pageToken !== undefined ? { pageToken } : {}),
          pageNumber,
        });
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => undefined);
          throw new SafeStop("response_status_unexpected");
        }
        const bytes = await readBounded(response, MAX_BYTES, false);
        if (!bytes) throw new SafeStop("response_body_invalid");
        const inspection = inspectStediF2cInventoryPage({
          body: bytes,
          expected: prepared.identity.controlIdentity,
          from,
          to,
        });
        pagination.push({
          pageNumber,
          pageTokenSha256: pageToken ? digest(new TextEncoder().encode(pageToken)) : null,
          httpStatus: response.status,
          itemCount: inspection.kind === "valid" ? inspection.itemCount : null,
          candidateCount: inspection.kind === "valid" ? inspection.candidates.length : null,
          nextPageTokenPresent:
            inspection.kind === "valid" ? inspection.nextPageToken !== null : null,
          outcome: inspection.kind === "valid" ? "parsed" : inspection.reason,
        });
        await persistJournal();
        return inspection;
      },
    });
    journal.discovery = {
      disposition: discovery.kind,
      pages: discovery.pages,
      itemCount: discovery.itemCount,
      candidateCount: discovery.candidateCount,
      ...(discovery.kind === "refused" ? { refusalReason: discovery.reason } : {}),
    };
    await persistJournal();
    if (discovery.kind === "refused") throw new SafeStop(stediF2cPageRefusalCode(discovery.reason));
    if (discovery.kind === "incomplete") throw new SafeStop("pagination_incomplete");
    if (discovery.kind === "ambiguous") throw new SafeStop("candidate_ambiguous");
    if (discovery.kind === "not_found") throw new SafeStop("candidate_not_found");
    if (discovery.kind !== "unique_candidate") throw new SafeStop("response_body_invalid");
    const candidate = discovery.candidate;
    candidates.push(candidate);
    journal.discovery = {
      disposition: discovery.kind,
      pages: discovery.pages,
      itemCount: discovery.itemCount,
      candidateCount: discovery.candidateCount,
      selectedCandidate: {
        transactionId: candidate.transactionId,
        fileExecutionId: candidate.fileExecutionId,
        processedAt: candidate.processedAt,
        direction: candidate.direction,
        mode: candidate.mode,
        transactionSetId: candidate.transactionSetId,
        businessIdentifierElementId: candidate.businessIdentifierElementId,
        interchangeControlNumber: candidate.interchangeControlNumber,
        groupControlNumber: candidate.groupControlNumber,
        transactionControlNumber: candidate.transactionControlNumber,
      },
    };
    await persistJournal();

    const executionId = candidate.fileExecutionId;
    const binding: StediArtifactAccountBinding = {
      mode: "test",
      credentialReference: "chartwarden-stedi-api-key",
      fileExecutionId: executionId,
    };
    const inputUrl = new URL(`${CORE_ORIGIN}${CORE_PREFIX}/executions/${executionId}/input`);
    const inputResponse = await sendGet({
      kind: "input_837",
      url: inputUrl,
      authenticated: true,
      redirect: "manual",
      candidateExecutionId: executionId,
    });
    journal.execution = { fileExecutionId: executionId, inputStatus: inputResponse.status };
    let originalBytes: Uint8Array | null = null;
    if (inputResponse.status === 200) {
      originalBytes = await readBounded(inputResponse, MAX_BYTES, false);
      if (!originalBytes) throw new SafeStop("response_body_invalid");
    } else if (inputResponse.status === 302) {
      const redirectBody = await readBounded(inputResponse, MAX_REDIRECT_BODY, true);
      if (!redirectBody) throw new SafeStop("response_body_invalid");
      const redirectResponse = {
        status: inputResponse.status,
        body: redirectBody,
        locationHeader: inputResponse.headers.get("location"),
      };
      const inspected = inspectStediInputRedirect(redirectResponse, binding);
      if (inspected.kind !== "allowed") {
        journal.destinationRefusal = {
          reason: inspected.reason,
          host: inspected.host,
          pathClass: inspected.pathClass,
        };
        await persistJournal();
        throw new SafeStop("destination_refused");
      }
      const downloaded = await downloadStediInputDocument({
        redirectResponse,
        maxBytes: MAX_BYTES,
        accountBinding: binding,
        fetch: (url: RequestInfo | URL, _init?: RequestInit) =>
          sendGet({
            kind: "download_837",
            url: new URL(String(url)),
            authenticated: false,
            redirect: "error",
            candidateExecutionId: executionId,
          }),
      });
      if (downloaded.kind !== "downloaded") {
        journal.destinationRefusal = {
          reason: downloaded.reason,
          host: downloaded.host,
          pathClass: downloaded.pathClass,
          ...(downloaded.status !== undefined ? { status: downloaded.status } : {}),
        };
        await persistJournal();
        throw new SafeStop("destination_refused");
      }
      originalBytes = downloaded.bytes;
    } else {
      await inputResponse.body?.cancel().catch(() => undefined);
      throw new SafeStop("response_status_unexpected");
    }

    if (!originalBytes) throw new SafeStop("response_body_invalid");
    const inspection = inspectStediF2cOriginalArtifact({
      bytes: originalBytes,
      expectedBytes: prepared.bytes,
      expectedSha256: STEDI_F2C_ORIGINAL_SHA256,
      expected: prepared.identity,
    });
    const artifactPath = join(EVIDENCE_DIR, "retrieved-original-837i.x12");
    await writeFile(artifactPath, originalBytes, { mode: 0o600, flag: "wx" });
    await chmod(artifactPath, 0o600);
    const summary = {
      downloaded: true,
      byteCount: inspection.byteCount,
      sha256: inspection.sha256,
      successfulGenuineDownload: true,
      completeInterchange: inspection.interchangeComplete,
      semanticCorrelation: inspection.semanticCorrelation,
      exactByteMatch: inspection.exactByteMatch,
      isaCount: inspection.isaCount,
      ieaCount: inspection.ieaCount,
      groupCount: inspection.groupCount,
      transactionCount: inspection.transactionCount,
      declaredSegmentCountsMatch: inspection.declaredSegmentCountsMatch,
      controlNumbersMatch: inspection.controlNumbersMatch,
      claimIdentityMatches: inspection.claimIdentityMatches,
      qualification: inspection.kind,
    };
    journal.originalArtifact = summary;
    journal.state = inspection.kind === "valid" ? "ORIGINAL_837I_VERIFIED" : "RETRIEVED_UNRESOLVED";
    journal.completedAt = new Date().toISOString();
    await persistJournal();
  } catch (error) {
    const code = error instanceof SafeStop ? error.code : "unexpected_internal_error";
    journal.state = "STOPPED_SAFELY";
    journal.stopCode = code;
    journal.completedAt = new Date().toISOString();
    await persistJournal().catch(() => undefined);
  } finally {
    await logHandle.close().catch(() => undefined);
  }

  process.stdout.write(
    `${JSON.stringify({
      campaign: STEDI_F2C_CAMPAIGN_ID,
      result: journal.state,
      stopCode: journal.stopCode ?? null,
      credentialLoaded,
      requestAttempts: requests.length,
      requestBudget: STEDI_F2C_SCOPE.maxGetAttempts,
      listGetAttempts: requestCounts.list,
      inputGetAttempts: requestCounts.input,
      storageGetAttempts: requestCounts.storage,
      postAttempts: 0,
      requests: requests.map(({ sequence, kind, method, host, pathClass, status, outcome }) => ({
        sequence,
        kind,
        method,
        host,
        pathClass,
        status,
        outcome,
      })),
      discovery: journal.discovery ?? null,
      originalArtifact: journal.originalArtifact ?? null,
      externalRequestCount: requests.length,
    })}\n`,
  );
  if (journal.state !== "ORIGINAL_837I_VERIFIED") process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const code = error instanceof SafeStop ? error.code : "unexpected_internal_error";
    process.stderr.write(
      `${JSON.stringify({ result: "refused", code, credentialLoaded: false, requestAttempts: 0, campaignReserved: false })}\n`,
    );
    process.exitCode = 1;
  });
}
