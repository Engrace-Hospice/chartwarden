import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type StediArtifactAccountBinding,
  StediReadOnlyGetBudget,
  type StediReconciliationGetKind,
  buildStediOriginal837SearchUrl,
  downloadStediInputDocument,
  inspectStediInputRedirect,
  isStediKnownAckRecoveryRequestAllowed,
  isStediReconciliationGetAllowed,
  parseStandalone277ca,
  parseStediOriginal837ListPage,
  parseStediTest277caRaw,
  parseStediTest277caReport,
  tokenizeInterchange,
} from "@chartwarden/x12-837-client";
import {
  STEDI_F2B_CONSUMED_LOCK_SHA256,
  STEDI_F2B_CONSUMED_LOG_SHA256,
  STEDI_F2B_R1_CAMPAIGN_ID,
  STEDI_F2B_R1_SCOPE,
  hasExactStediF2bR1Authorization,
  isExpectedConsumedF2bJournalDigest,
  oneUseCampaignStateExists,
  reserveStediF2bR1Campaign,
} from "./stedi-f2b-r1-campaign.js";
import {
  type Stedi277EnvelopeInspection,
  inspectStedi277Envelope,
} from "./stedi-f2b-r1-envelope.js";

const ROOT = "/home/jacob/Desktop/Programmation/WardenX/wardenx";
const REQUIRED_BRANCH = "feat/billing-stedi-test-qualification";
const BASE_COMMIT = "d97d93b208caf89c477197fbde21d8ed00096b4c";
const PRIVATE_ROOT = "/home/jacob/.local/share/chartwarden/private";
const PRIVATE_DIR = join(PRIVATE_ROOT, "stedi-20261209-confirmation");
const ARTIFACT = join(PRIVATE_DIR, "stedi-oregon-hospice-raw-837i-20261212-r1.x12");
const ARTIFACT_SHA = "96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e";
const PCN = "CW261212001";
const PAYER = "06014";
const HISTORICAL_REPORT_SHA = "a811a4f8456fe272baaf7933d237a3f390b83e86858afd2b6ac7e13ffcb6ef52";
const EXPECTED_CHARGE = "213.21";
const EXPECTED_SERVICE_DATE = "2026-12-10";
const EXPECTED_PROVIDER_NPI = "1234567893";
const ACK_TRANSACTION_ID = "ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9";
const ACK_EXECUTION_ID = "1613f670-8414-4db3-aec9-e30c2984cba6";
const ATTEMPT_MARKER = join(PRIVATE_DIR, `.stedi-dispatch-attempt-${ARTIFACT_SHA}.json`);
const LIVE_RESULT = join(PRIVATE_DIR, "stedi-oregon-hospice-raw-837i-20261212-r1-live-result.json");
const PRIOR_RECONCILE = join(PRIVATE_DIR, `.stedi-readonly-reconcile-attempt-${ARTIFACT_SHA}.json`);
const PRIOR_EVIDENCE_DIR = join(PRIVATE_DIR, "stedi-r1-reconcile-2026-12-12T01-09-45.611Z");
const PRIOR_EVIDENCE = join(PRIOR_EVIDENCE_DIR, "continued-reconciliation-evidence.json");
const NEW_JOURNAL = join(PRIVATE_DIR, `.stedi-r1-reconcile-r1-${ARTIFACT_SHA}.json`);
const NEW_LOCK = join(PRIVATE_DIR, `.stedi-r1-reconcile-r1-${ARTIFACT_SHA}.lock`);
const APPEND_ONLY_LOG = join(PRIVATE_DIR, `.stedi-r1-reconcile-r1-${ARTIFACT_SHA}.ndjson`);
const EVIDENCE_DIR = join(PRIVATE_DIR, "stedi-r1-reconcile-r1");
const F2B_JOURNAL = join(PRIVATE_DIR, `.stedi-f2b-known-277-${ARTIFACT_SHA}.json`);
const F2B_LOCK = join(PRIVATE_DIR, `.stedi-f2b-known-277-${ARTIFACT_SHA}.lock`);
const F2B_APPEND_ONLY_LOG = join(PRIVATE_DIR, `.stedi-f2b-known-277-${ARTIFACT_SHA}.ndjson`);
const F2B_EVIDENCE_DIR = join(PRIVATE_DIR, "stedi-f2b-known-277");
const F2B_R1_JOURNAL = join(PRIVATE_DIR, `.stedi-f2b-r1-raw-277-recovery-${ARTIFACT_SHA}.json`);
const F2B_R1_LOCK = join(PRIVATE_DIR, `.stedi-f2b-r1-raw-277-recovery-${ARTIFACT_SHA}.lock`);
const F2B_R1_APPEND_ONLY_LOG = join(
  PRIVATE_DIR,
  `.stedi-f2b-r1-raw-277-recovery-${ARTIFACT_SHA}.ndjson`,
);
const F2B_R1_EVIDENCE_DIR = join(PRIVATE_DIR, "stedi-f2b-r1-raw-277-recovery");
const EXISTING_STRUCTURED_REPORT = join(EVIDENCE_DIR, "retrieved-277ca-report.json");
const CORE = "https://core.us.stedi.com/2023-08-01";
const REPORTS = "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/reports/v2";
const REPORT_HOST = "healthcare.us.stedi.com";
const CORE_HOST = "core.us.stedi.com";
const MAX_NEW_GETS = 7;
const MAX_F2B_GETS = 2;
const MAX_F2B_R1_GETS = STEDI_F2B_R1_SCOPE.maxGetAttempts;
const MAX_BYTES = 1_048_576;
const MAX_REDIRECT_BODY = 16_384;
const ENGRACE_TEST_CREDENTIAL_CONTEXT = {
  mode: "test",
  credentialReference: "chartwarden-stedi-api-key",
} as const;

type RequestKind = StediReconciliationGetKind;

interface RequestRecord {
  readonly sequence: number;
  readonly kind: RequestKind;
  readonly method: "GET";
  readonly host: string;
  readonly pathClass: string;
  readonly credential: "test-key" | "none";
  readonly startedAt: string;
  status: number | null;
  completedAt: string | null;
  outcome: "attempting" | "response" | "network_error";
}

interface Candidate {
  readonly transactionId: string;
  readonly fileExecutionId: string;
  readonly processedAt: string;
}

interface SafeRefusal {
  readonly kind: string;
  readonly reason: string;
  readonly host: string | null;
  readonly pathClass: string;
}

interface ReservedF2bR1Campaign {
  readonly appendOnlyLog: Awaited<ReturnType<typeof open>>;
  readonly requests: RequestRecord[];
  readonly safeRefusals: SafeRefusal[];
  readonly journal: Record<string, unknown>;
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function modeIs(path: string, expected: number): Promise<boolean> {
  const entry = await lstat(path);
  return !entry.isSymbolicLink() && (entry.mode & 0o777) === expected;
}

async function atomicPrivateWrite(path: string, bytes: Uint8Array): Promise<void> {
  const temp = `${path}.tmp-${process.pid}`;
  await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
  await chmod(temp, 0o600);
  await rename(temp, path);
  await chmod(path, 0o600);
}

function jsonObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("private evidence is malformed");
  return value as Record<string, unknown>;
}

async function loadTestCredential(): Promise<string> {
  if (process.env.STEDI_API_KEY !== undefined || process.env.STEDI_TEST_API_KEY !== undefined)
    throw new Error("credential environment was not cleared before private loading");
  const envPath = resolve(ROOT, ".env");
  if (!(await lstat(envPath)).isSymbolicLink())
    throw new Error("private config link is unavailable");
  const target = await realpath(envPath);
  if (!target.startsWith(`${PRIVATE_ROOT}/`))
    throw new Error("private config path is outside scope");
  if (!(await modeIs(dirname(target), 0o700)) || !(await modeIs(target, 0o600)))
    throw new Error("private config permissions are invalid");
  const lines = (await readFile(target, "utf8")).split(/\r?\n/);
  let count = 0;
  let value = "";
  for (const line of lines) {
    if (/^\s*STEDI_API_KEY\s*=/.test(line)) throw new Error("production API key is configured");
    const found = line.match(/^STEDI_TEST_API_KEY=(.*)$/);
    if (!found) continue;
    count += 1;
    value = found[1]!.trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  if (count !== 1 || !value || /\s/.test(value) || value.startsWith("$"))
    throw new Error("expected one private Test credential");
  return value;
}

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
}

function getArtifactIdentity(bytes: Uint8Array) {
  const x12 = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const { segments } = tokenizeInterchange(x12);
  const one = (id: string) => {
    const matches = segments.filter((segment) => segment[0] === id);
    if (matches.length !== 1) throw new Error(`artifact ${id} cardinality is invalid`);
    return matches[0]!;
  };
  const isa = one("ISA");
  const gs = one("GS");
  const st = one("ST");
  const bht = one("BHT");
  const clm = one("CLM");
  const payer = segments.find((segment) => segment[0] === "NM1" && segment[1] === "PR");
  const dates = segments
    .filter((segment) => segment[0] === "DTP" && segment[1] === "472")
    .map((segment) => segment[3]);
  if (
    isa[15] !== "T" ||
    st[1] !== "837" ||
    bht[3] !== PCN ||
    clm[1] !== PCN ||
    payer?.[9] !== PAYER ||
    clm[2] !== EXPECTED_CHARGE ||
    dates.length !== 1 ||
    dates[0] !== EXPECTED_SERVICE_DATE.replaceAll("-", "")
  )
    throw new Error("protected artifact identity failed local validation");
  return {
    interchangeControlNumber: isa[13]!,
    groupControlNumber: gs[6]!,
    transactionControlNumber: st[2]!,
    claimControlNumber: clm[1]!,
    businessIdentifiers: [
      { value: clm[1]!, elementId: "102", x12Element: "CLM01" },
      { value: bht[3]!, elementId: "127", x12Element: "BHT03" },
    ],
    pcn: clm[1]!,
  };
}

async function readBounded(
  response: Response,
  maxBytes: number,
  allowEmpty = false,
): Promise<Uint8Array | null> {
  const encoding = response.headers.get("content-encoding");
  if (encoding !== null && encoding.trim().toLowerCase() !== "identity") return null;
  if (response.headers.has("content-range")) return null;
  const length = response.headers.get("content-length");
  let declaredLength: number | null = null;
  if (length !== null) {
    if (!/^\d+$/.test(length)) return null;
    declaredLength = Number(length);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > maxBytes) return null;
  }
  if (!response.body) return allowEmpty ? new Uint8Array() : null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    total += item.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(item.value);
  }
  if (total === 0 && !allowEmpty) return null;
  if (declaredLength !== null && declaredLength !== total) return null;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const preflightOnly = args.length === 1 && args[0] === "--preflight-only";
  const resumeBeforeFirstGet = args.length === 1 && args[0] === "--resume-before-first-get";
  const knownAckInputOnly = args.length === 1 && args[0] === "--known-ack-input-only";
  const f2bR1Recovery = args.length === 1 && args[0] === "--f2b-r1-known-ack-recovery";
  const acknowledgmentOnly = knownAckInputOnly || f2bR1Recovery;
  if (
    args.length > 0 &&
    !preflightOnly &&
    !resumeBeforeFirstGet &&
    !knownAckInputOnly &&
    !f2bR1Recovery
  )
    throw new Error("unsupported invocation");
  const campaignName = f2bR1Recovery
    ? STEDI_F2B_R1_CAMPAIGN_ID
    : knownAckInputOnly
      ? "STEDI-F2B-KNOWN-277-RAW-RETRIEVAL"
      : "BIL-CH2-T1-R1-RECONCILE-R1";
  const maxNewGets = f2bR1Recovery
    ? MAX_F2B_R1_GETS
    : knownAckInputOnly
      ? MAX_F2B_GETS
      : MAX_NEW_GETS;
  const journalPath = f2bR1Recovery
    ? F2B_R1_JOURNAL
    : knownAckInputOnly
      ? F2B_JOURNAL
      : NEW_JOURNAL;
  const lockPath = f2bR1Recovery ? F2B_R1_LOCK : knownAckInputOnly ? F2B_LOCK : NEW_LOCK;
  const appendOnlyLogPath = f2bR1Recovery
    ? F2B_R1_APPEND_ONLY_LOG
    : knownAckInputOnly
      ? F2B_APPEND_ONLY_LOG
      : APPEND_ONLY_LOG;
  const evidenceDir = f2bR1Recovery
    ? F2B_R1_EVIDENCE_DIR
    : knownAckInputOnly
      ? F2B_EVIDENCE_DIR
      : EVIDENCE_DIR;
  if (process.cwd() !== ROOT) throw new Error("run from the primary checkout root");
  if (
    git(["rev-parse", "--show-toplevel"]) !== ROOT ||
    git(["branch", "--show-current"]) !== REQUIRED_BRANCH ||
    git(["merge-base", "--is-ancestor", BASE_COMMIT, "HEAD"]) !== "" ||
    git(["status", "--porcelain"]) !== ""
  )
    throw new Error("repository identity or clean committed state check failed");
  for (const name of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ])
    if (process.env[name] !== undefined) throw new Error("proxy environment is set");
  if (f2bR1Recovery && !hasExactStediF2bR1Authorization(process.env))
    throw new Error("fresh F2B-R1 operator authorization is missing or mismatched");

  if (!(await modeIs(PRIVATE_DIR, 0o700)))
    throw new Error("private evidence directory mode is invalid");
  let artifactBytes: Uint8Array | null = null;
  let identity: ReturnType<typeof getArtifactIdentity> | null = null;
  if (!f2bR1Recovery) {
    const artifactStat = await stat(ARTIFACT);
    if ((artifactStat.mode & 0o777) !== 0o600 || artifactStat.size !== 922)
      throw new Error("protected artifact attributes changed");
    artifactBytes = new Uint8Array(await readFile(ARTIFACT));
    if (digest(artifactBytes) !== ARTIFACT_SHA)
      throw new Error("protected artifact digest mismatch");
    identity = getArtifactIdentity(artifactBytes);
  }

  if (!(await modeIs(ATTEMPT_MARKER, 0o600)) || !(await modeIs(LIVE_RESULT, 0o600)))
    throw new Error("permanent dispatch evidence permissions changed");
  const attemptMarker = jsonObject(await readFile(ATTEMPT_MARKER, "utf8"));
  if (
    attemptMarker.artifactSha256 !== ARTIFACT_SHA ||
    attemptMarker.patientControlNumber !== PCN ||
    attemptMarker.disposition !== "POST_MAY_HAVE_BEEN_SENT" ||
    typeof attemptMarker.attemptedAt !== "string" ||
    !Number.isFinite(Date.parse(attemptMarker.attemptedAt))
  )
    throw new Error("permanent consumed POST marker is inconsistent");
  const dispatchEvidence = jsonObject(await readFile(LIVE_RESULT, "utf8"));
  if (
    dispatchEvidence.preparedArtifactSha256 !== ARTIFACT_SHA ||
    dispatchEvidence.patientControlNumber !== PCN
  )
    throw new Error("original dispatch evidence does not match the approved artifact");

  if (
    !(await modeIs(PRIOR_RECONCILE, 0o600)) ||
    !(await modeIs(PRIOR_EVIDENCE_DIR, 0o700)) ||
    !(await modeIs(PRIOR_EVIDENCE, 0o600))
  )
    throw new Error("previous private reconciliation evidence permissions changed");
  const priorLedgerBytes = new Uint8Array(await readFile(PRIOR_RECONCILE));
  const priorLedger = jsonObject(new TextDecoder().decode(priorLedgerBytes));
  const previousAttempts = priorLedger.requestAttempts;
  if (
    priorLedger.campaign !== "BIL-CH2-T1-R1-RECONCILE" ||
    priorLedger.artifactSha256 !== ARTIFACT_SHA ||
    priorLedger.state !== "READS_COMPLETED_UNRESOLVED" ||
    priorLedger.outcome !== "unsafe_document_url" ||
    !Array.isArray(previousAttempts) ||
    previousAttempts.length !== 3
  )
    throw new Error("previous three-request reconciliation journal is not the expected record");
  const previousEvidence = jsonObject(await readFile(PRIOR_EVIDENCE, "utf8"));
  const previousVendor = previousEvidence.vendorEvidence as Record<string, unknown> | undefined;
  if (
    previousVendor?.acknowledgmentTransactionId !== ACK_TRANSACTION_ID ||
    previousVendor.acknowledgmentFileExecutionId !== ACK_EXECUTION_ID ||
    previousEvidence.requestCount !== 3
  )
    throw new Error("known 277 candidate does not match the preserved evidence");
  let consumedF2bJournalSha256: string | null = null;
  let consumedF2bReservationCount = 0;
  let reusedStructuredReportBytes: Uint8Array | null = null;
  let reusedStructuredReportDigest: string | null = null;
  let reusedStructuredReportParse: ReturnType<typeof parseStediTest277caReport> | null = null;
  if (f2bR1Recovery) {
    if (
      !(await modeIs(F2B_JOURNAL, 0o600)) ||
      !(await modeIs(F2B_LOCK, 0o600)) ||
      !(await modeIs(F2B_APPEND_ONLY_LOG, 0o600)) ||
      !(await modeIs(F2B_EVIDENCE_DIR, 0o700))
    )
      throw new Error("consumed F2B evidence permissions changed");
    const consumedJournalBytes = new Uint8Array(await readFile(F2B_JOURNAL));
    consumedF2bJournalSha256 = digest(consumedJournalBytes);
    if (!isExpectedConsumedF2bJournalDigest(consumedF2bJournalSha256))
      throw new Error("consumed F2B journal digest changed");
    const consumedJournal = jsonObject(new TextDecoder().decode(consumedJournalBytes));
    const consumedRequests = consumedJournal.requests;
    if (
      consumedJournal.campaign !== "STEDI-F2B-KNOWN-277-RAW-RETRIEVAL" ||
      consumedJournal.artifactSha256 !== ARTIFACT_SHA ||
      consumedJournal.claimControlNumber !== PCN ||
      consumedJournal.state !== "IN_PROGRESS" ||
      consumedJournal.completedAt !== null ||
      consumedJournal.maxNewGetAttempts !== MAX_F2B_GETS ||
      consumedJournal.previousRequestCount !== 3 ||
      !Array.isArray(consumedRequests) ||
      consumedRequests.length !== 1
    )
      throw new Error("consumed F2B authorization no longer matches its recorded state");
    const reservedRequest = consumedRequests[0] as Record<string, unknown>;
    if (
      reservedRequest.sequence !== 4 ||
      reservedRequest.kind !== "input_277" ||
      reservedRequest.method !== "GET" ||
      reservedRequest.host !== CORE_HOST ||
      reservedRequest.startedAt !== "2026-12-17T15:32:25.835Z" ||
      reservedRequest.status !== null ||
      reservedRequest.completedAt !== null ||
      reservedRequest.outcome !== "attempting"
    )
      throw new Error("consumed F2B request reservation changed");
    consumedF2bReservationCount = 1;

    const consumedLogBytes = new Uint8Array(await readFile(F2B_APPEND_ONLY_LOG));
    const consumedLockBytes = new Uint8Array(await readFile(F2B_LOCK));
    if (
      digest(consumedLogBytes) !== STEDI_F2B_CONSUMED_LOG_SHA256 ||
      digest(consumedLockBytes) !== STEDI_F2B_CONSUMED_LOCK_SHA256
    )
      throw new Error("consumed F2B append-only evidence changed");
    if ((await readdir(F2B_EVIDENCE_DIR)).length !== 0)
      throw new Error("prior F2B evidence exists; do not download over it");

    if (!(await modeIs(EVIDENCE_DIR, 0o700)) || !(await modeIs(EXISTING_STRUCTURED_REPORT, 0o600)))
      throw new Error("preserved structured report permissions changed");
    const reportStat = await lstat(EXISTING_STRUCTURED_REPORT);
    if (!reportStat.isFile() || reportStat.isSymbolicLink() || reportStat.size > MAX_BYTES)
      throw new Error("preserved structured report exceeds the local evidence limit");
    reusedStructuredReportBytes = new Uint8Array(await readFile(EXISTING_STRUCTURED_REPORT));
    reusedStructuredReportDigest = digest(reusedStructuredReportBytes);
    if (reusedStructuredReportDigest !== HISTORICAL_REPORT_SHA)
      throw new Error("preserved structured report digest changed");
    reusedStructuredReportParse = parseStediTest277caReport({
      reportBytes: reusedStructuredReportBytes,
      transactionId: ACK_TRANSACTION_ID,
      claimControlNumber: PCN,
      expectedPayerId: PAYER,
      expectedServiceDate: EXPECTED_SERVICE_DATE,
      expectedCharge: EXPECTED_CHARGE,
      expectedProviderNpi: EXPECTED_PROVIDER_NPI,
    });
    if (reusedStructuredReportParse.kind !== "valid")
      throw new Error("preserved structured report no longer parses as correlated evidence");
  }
  const newStatePaths = [journalPath, lockPath, appendOnlyLogPath];
  const existingNewState = await Promise.all(
    newStatePaths.map((path) =>
      lstat(path).then(
        () => true,
        () => false,
      ),
    ),
  );
  const hasNewState = f2bR1Recovery
    ? await oneUseCampaignStateExists({
        journalPath,
        lockPath,
        appendOnlyLogPath,
        evidenceDirectory: evidenceDir,
      })
    : existingNewState.some(Boolean);
  let resumableJournal: Record<string, unknown> | null = null;
  if (f2bR1Recovery && hasNewState)
    throw new Error("F2B-R1 one-use authorization is already reserved");
  if (hasNewState) {
    if (!(resumeBeforeFirstGet || preflightOnly) || !existingNewState.every(Boolean))
      throw new Error("one-use reconciliation state is incomplete or already consumed");
    if (
      !(await modeIs(journalPath, 0o600)) ||
      !(await modeIs(lockPath, 0o600)) ||
      !(await modeIs(appendOnlyLogPath, 0o600)) ||
      !(await modeIs(evidenceDir, 0o700))
    )
      throw new Error("pre-request resume evidence permissions changed");
    const resumeCandidate = jsonObject(await readFile(journalPath, "utf8"));
    const lockCandidate = jsonObject(await readFile(lockPath, "utf8"));
    const lockStartedAt = Date.parse(String(lockCandidate.startedAt ?? ""));
    const journalStartedAt = Date.parse(String(resumeCandidate.startedAt ?? ""));
    const logText = await readFile(appendOnlyLogPath, "utf8");
    const logRows = logText
      .split("\n")
      .filter(Boolean)
      .map((line) => jsonObject(line));
    const recordedPrior = logRows.map((row) => row.request);
    const evidenceNames = await readdir(evidenceDir);
    if (
      resumeCandidate.campaign !== campaignName ||
      resumeCandidate.artifactSha256 !== ARTIFACT_SHA ||
      resumeCandidate.claimControlNumber !== PCN ||
      resumeCandidate.previousJournalSha256 !== digest(priorLedgerBytes) ||
      resumeCandidate.state !== "IN_PROGRESS" ||
      !Number.isFinite(journalStartedAt) ||
      lockCandidate.campaign !== campaignName ||
      !Number.isFinite(lockStartedAt) ||
      lockStartedAt > journalStartedAt ||
      journalStartedAt - lockStartedAt > 5_000 ||
      !Array.isArray(resumeCandidate.requests) ||
      resumeCandidate.requests.length !== 0 ||
      !Array.isArray(resumeCandidate.safeRefusals) ||
      resumeCandidate.safeRefusals.length !== 0 ||
      logRows.length !== previousAttempts.length ||
      logRows.some(
        (row, index) =>
          row.event !== "preserved_prior_request" ||
          row.sequence !== index + 1 ||
          JSON.stringify(recordedPrior[index]) !== JSON.stringify(previousAttempts[index]),
      ) ||
      JSON.stringify(resumeCandidate.previousAttempts) !== JSON.stringify(previousAttempts) ||
      resumeCandidate.previousRequestCount !== previousAttempts.length ||
      resumeCandidate.maxNewGetAttempts !== maxNewGets ||
      evidenceNames.length !== 0
    )
      throw new Error("one-use journal shows an attempted request or inconsistent resume state");
    resumableJournal = resumeCandidate;
  } else if (resumeBeforeFirstGet) {
    throw new Error("no interrupted pre-request state is available to resume");
  }

  let reservedF2bR1Campaign: ReservedF2bR1Campaign | null = null;
  if (f2bR1Recovery) {
    if (!consumedF2bJournalSha256 || !reusedStructuredReportDigest)
      throw new Error("F2B-R1 predecessor evidence preflight is incomplete");
    const startedAt = new Date().toISOString();
    const requests: RequestRecord[] = [];
    const safeRefusals: SafeRefusal[] = [];
    const journal: Record<string, unknown> = {
      schemaVersion: 1,
      campaign: STEDI_F2B_R1_CAMPAIGN_ID,
      operationScope: STEDI_F2B_R1_SCOPE.purpose,
      account: STEDI_F2B_R1_SCOPE.account,
      accountIdentityProvenance: STEDI_F2B_R1_SCOPE.accountIdentityProvenance,
      mode: STEDI_F2B_R1_SCOPE.mode,
      credentialReference: STEDI_F2B_R1_SCOPE.credentialReference,
      acknowledgmentTransactionId: ACK_TRANSACTION_ID,
      acknowledgmentFileExecutionId: STEDI_F2B_R1_SCOPE.fileExecutionId,
      claimControlNumber: PCN,
      payerId: PAYER,
      serviceDate: EXPECTED_SERVICE_DATE,
      amount: EXPECTED_CHARGE,
      operatorAuthorization: {
        source: "explicit operator approval",
        campaignId: STEDI_F2B_R1_SCOPE.campaignId,
        account: STEDI_F2B_R1_SCOPE.account,
        mode: STEDI_F2B_R1_SCOPE.mode,
        credentialReference: STEDI_F2B_R1_SCOPE.credentialReference,
        fileExecutionId: STEDI_F2B_R1_SCOPE.fileExecutionId,
        storageHostname: STEDI_F2B_R1_SCOPE.storageHostname,
        maxGetAttempts: STEDI_F2B_R1_SCOPE.maxGetAttempts,
        purpose: STEDI_F2B_R1_SCOPE.purpose,
        recordedAt: startedAt,
      },
      predecessorCampaign: "STEDI-F2B-KNOWN-277-RAW-RETRIEVAL",
      predecessorJournalSha256: consumedF2bJournalSha256,
      predecessorReservedGetCount: consumedF2bReservationCount,
      previousReconciliationJournalSha256: digest(priorLedgerBytes),
      previousReconciliationGetCount: previousAttempts.length,
      previousAttempts,
      priorStructuredReportSha256: reusedStructuredReportDigest,
      maxNewGetAttempts: MAX_F2B_R1_GETS,
      startedAt,
      state: "IN_PROGRESS",
      requests,
      safeRefusals,
    };
    const appendOnlyLog = await reserveStediF2bR1Campaign(
      {
        journalPath: F2B_R1_JOURNAL,
        lockPath: F2B_R1_LOCK,
        appendOnlyLogPath: F2B_R1_APPEND_ONLY_LOG,
        evidenceDirectory: F2B_R1_EVIDENCE_DIR,
      },
      journal,
    );
    reservedF2bR1Campaign = { appendOnlyLog, requests, safeRefusals, journal };
  }

  const apiKey = await loadTestCredential();
  if (preflightOnly) {
    process.stdout.write(
      `${JSON.stringify(
        {
          preflight: "passed",
          branch: REQUIRED_BRANCH,
          baseCommit: BASE_COMMIT,
          artifactSha256: ARTIFACT_SHA,
          priorGetAttempts: previousAttempts.length,
          knownAcknowledgmentTransactionId: ACK_TRANSACTION_ID,
          knownAcknowledgmentFileExecutionId: ACK_EXECUTION_ID,
          credentialReference: "chartwarden-stedi-api-key",
          credentialLoaded: Boolean(apiKey),
          productionCredentialLoaded: false,
          requestCount: 0,
          resumeBeforeFirstGetAvailable: resumableJournal !== null,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  let appendOnlyLog: Awaited<ReturnType<typeof open>>;
  let requests: RequestRecord[];
  let safeRefusals: SafeRefusal[];
  let journal: Record<string, unknown>;
  if (reservedF2bR1Campaign) {
    appendOnlyLog = reservedF2bR1Campaign.appendOnlyLog;
    requests = reservedF2bR1Campaign.requests;
    safeRefusals = reservedF2bR1Campaign.safeRefusals;
    journal = reservedF2bR1Campaign.journal;
  } else if (resumableJournal) {
    appendOnlyLog = await open(appendOnlyLogPath, "a");
    requests = resumableJournal.requests as RequestRecord[];
    safeRefusals = resumableJournal.safeRefusals as typeof safeRefusals;
    journal = resumableJournal;
  } else {
    await mkdir(evidenceDir, { mode: 0o700 });
    await chmod(evidenceDir, 0o700);
    const lock = await open(lockPath, "wx", 0o600);
    const startedAt = new Date().toISOString();
    await lock.writeFile(JSON.stringify({ campaign: campaignName, startedAt }));
    await lock.close();
    await chmod(lockPath, 0o600);
    appendOnlyLog = await open(appendOnlyLogPath, "wx", 0o600);
    for (let index = 0; index < previousAttempts.length; index += 1) {
      await appendOnlyLog.writeFile(
        `${JSON.stringify({ event: "preserved_prior_request", sequence: index + 1, request: previousAttempts[index] })}\n`,
      );
    }
    await appendOnlyLog.sync();
    await chmod(appendOnlyLogPath, 0o600);
    requests = [];
    safeRefusals = [];
    journal = {
      schemaVersion: 1,
      campaign: campaignName,
      artifactSha256: ARTIFACT_SHA,
      claimControlNumber: PCN,
      previousJournalSha256: digest(priorLedgerBytes),
      previousRequestCount: previousAttempts.length,
      previousAttempts,
      maxNewGetAttempts: maxNewGets,
      startedAt,
      state: "IN_PROGRESS",
      requests,
      safeRefusals,
    };
  }
  const requestBudget = new StediReadOnlyGetBudget(maxNewGets);
  let authorizedPageToken: string | null = null;
  let approvedOriginalFileExecutionId: string | null = null;
  const persistJournal = async () =>
    atomicPrivateWrite(journalPath, new TextEncoder().encode(JSON.stringify(journal, null, 2)));
  await persistJournal();

  const requestKindPathClass = (kind: RequestKind, url: URL) =>
    kind.startsWith("download_") ? "write/input/{redacted}" : url.pathname;
  const sendGet = async (
    kind: RequestKind,
    url: URL,
    authenticated: boolean,
    redirect: "error" | "manual",
    captureBody = true,
  ): Promise<{ readonly response: Response | null; readonly bytes: Uint8Array | null }> => {
    const isApi = url.hostname === CORE_HOST || url.hostname === REPORT_HOST;
    const attemptAt = Date.parse(attemptMarker.attemptedAt as string);
    const from = new Date(attemptAt - 5 * 60_000).toISOString();
    const to = new Date(attemptAt + 2 * 60 * 60_000).toISOString();
    const artifactExecutionId =
      kind === "download_277"
        ? ACK_EXECUTION_ID
        : kind === "download_837"
          ? approvedOriginalFileExecutionId
          : null;
    const artifactAccountBinding: StediArtifactAccountBinding | undefined = artifactExecutionId
      ? { ...ENGRACE_TEST_CREDENTIAL_CONTEXT, fileExecutionId: artifactExecutionId }
      : undefined;
    const allowed = acknowledgmentOnly
      ? isStediKnownAckRecoveryRequestAllowed({
          method: "GET",
          kind,
          url,
          ...(artifactAccountBinding ? { artifactAccountBinding } : {}),
        })
      : isStediReconciliationGetAllowed({
          kind,
          url,
          pcn: PCN,
          acknowledgmentTransactionId: ACK_TRANSACTION_ID,
          acknowledgmentExecutionId: ACK_EXECUTION_ID,
          originalExecutionId: approvedOriginalFileExecutionId,
          from,
          to,
          authorizedPageToken,
          ...(artifactAccountBinding ? { artifactAccountBinding } : {}),
        });
    const redirectValid =
      ((kind === "input_277" || kind === "input_837") && redirect === "manual") ||
      ((kind === "report_277" || kind.startsWith("list_837") || kind.startsWith("download_")) &&
        redirect === "error");
    if (!allowed || authenticated !== isApi || !redirectValid)
      throw new Error("read-only destination or credential boundary refused request");

    requestBudget.reserve();

    const record: RequestRecord = {
      sequence: f2bR1Recovery
        ? requestBudget.attempts
        : previousAttempts.length + requestBudget.attempts,
      kind,
      method: "GET",
      host: url.hostname,
      pathClass: requestKindPathClass(kind, url),
      credential: authenticated ? "test-key" : "none",
      startedAt: new Date().toISOString(),
      status: null,
      completedAt: null,
      outcome: "attempting",
    };
    requests.push(record);
    await appendOnlyLog.writeFile(`${JSON.stringify({ event: "request_attempt", ...record })}\n`);
    await appendOnlyLog.sync();
    await persistJournal();
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: authenticated ? { Authorization: apiKey } : {},
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect,
        signal: AbortSignal.timeout(15_000),
      });
      record.status = response.status;
      record.completedAt = new Date().toISOString();
      record.outcome = "response";
      await appendOnlyLog.writeFile(
        `${JSON.stringify({ event: "response_received", ...record })}\n`,
      );
      await appendOnlyLog.sync();
      await persistJournal();
      const max =
        kind.startsWith("input_") && response.status === 302 ? MAX_REDIRECT_BODY : MAX_BYTES;
      return {
        response,
        bytes: captureBody
          ? await readBounded(response, max, kind.startsWith("input_") && response.status === 302)
          : null,
      };
    } catch {
      record.completedAt = new Date().toISOString();
      record.outcome = "network_error";
      await appendOnlyLog.writeFile(`${JSON.stringify({ event: "network_error", ...record })}\n`);
      await appendOnlyLog.sync();
      await persistJournal();
      return { response: null, bytes: null };
    }
  };

  const saveEvidence = async (name: string, bytes: Uint8Array): Promise<string> => {
    const path = join(evidenceDir, name);
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    await chmod(path, 0o600);
    return digest(bytes);
  };

  let reportBytes: Uint8Array | null = null;
  let reportDigest: string | null = null;
  let reportParse: ReturnType<typeof parseStediTest277caReport> = { kind: "incomplete" };
  if (f2bR1Recovery) {
    reportBytes = reusedStructuredReportBytes;
    reportDigest = reusedStructuredReportDigest;
    reportParse = reusedStructuredReportParse ?? { kind: "incomplete" };
  } else if (!acknowledgmentOnly) {
    const reportRequest = await sendGet(
      "report_277",
      new URL(`${REPORTS}/${ACK_TRANSACTION_ID}/277`),
      true,
      "error",
    );
    if (reportRequest.response?.ok && reportRequest.bytes) {
      reportBytes = reportRequest.bytes;
      reportDigest = await saveEvidence("retrieved-277ca-report.json", reportBytes);
      reportParse = parseStediTest277caReport({
        reportBytes,
        transactionId: ACK_TRANSACTION_ID,
        claimControlNumber: PCN,
        expectedPayerId: PAYER,
        expectedServiceDate: EXPECTED_SERVICE_DATE,
        expectedCharge: EXPECTED_CHARGE,
        expectedProviderNpi: EXPECTED_PROVIDER_NPI,
      });
    }
  }

  let raw277Bytes: Uint8Array | null = null;
  let raw277Digest: string | null = null;
  let raw277Envelope: Stedi277EnvelopeInspection = {
    kind: "not_retrieved",
    segmentCounts: null,
    controlIdentifiersMatch: null,
    declaredCountsMatch: null,
    transactionSegmentCount: null,
  };
  let raw277Parse: ReturnType<typeof parseStandalone277ca> | null = null;
  let raw277StructuralParse: ReturnType<typeof parseStediTest277caRaw> | null = null;
  const input277 = await sendGet(
    "input_277",
    new URL(`${CORE}/executions/${ACK_EXECUTION_ID}/input`),
    true,
    "manual",
  );
  if (input277.response?.status === 200 && input277.bytes) {
    raw277Bytes = input277.bytes;
  } else if (input277.response?.status === 302 && input277.bytes) {
    const acknowledgmentBinding: StediArtifactAccountBinding = {
      ...ENGRACE_TEST_CREDENTIAL_CONTEXT,
      fileExecutionId: ACK_EXECUTION_ID,
    };
    const inspected = inspectStediInputRedirect(
      {
        status: input277.response.status,
        body: input277.bytes,
        locationHeader: input277.response.headers.get("location"),
      },
      acknowledgmentBinding,
    );
    if (inspected.kind === "allowed") {
      const downloaded = await downloadStediInputDocument({
        redirectResponse: {
          status: input277.response.status,
          body: input277.bytes,
          locationHeader: input277.response.headers.get("location"),
        },
        maxBytes: MAX_BYTES,
        accountBinding: acknowledgmentBinding,
        fetch: (url) =>
          sendGet("download_277", new URL(String(url)), false, "error", false).then((x) => {
            if (!x.response) throw new Error("download transport failed");
            return x.response;
          }),
      });
      if (downloaded.kind === "downloaded") raw277Bytes = downloaded.bytes;
      else
        safeRefusals.push({
          kind: "download_277",
          reason: downloaded.reason,
          host: downloaded.host,
          pathClass: downloaded.pathClass,
        });
      await persistJournal();
    } else {
      safeRefusals.push({
        kind: "input_277_destination",
        reason: inspected.reason,
        host: inspected.host,
        pathClass: inspected.pathClass,
      });
    }
  }
  if (
    raw277Bytes &&
    (await lstat(join(evidenceDir, "retrieved-277ca.x12")).then(
      () => false,
      () => true,
    ))
  )
    raw277Digest = await saveEvidence("retrieved-277ca.x12", raw277Bytes);
  if (raw277Bytes) {
    try {
      const rawText = new TextDecoder("utf-8", { fatal: true }).decode(raw277Bytes);
      raw277Envelope = inspectStedi277Envelope(rawText);
      raw277StructuralParse = parseStediTest277caRaw({
        rawX12: rawText,
        claimControlNumber: PCN,
        expectedPayerId: PAYER,
        expectedServiceDate: EXPECTED_SERVICE_DATE,
        expectedCharge: EXPECTED_CHARGE,
        expectedProviderNpi: EXPECTED_PROVIDER_NPI,
      });
      if (reportBytes)
        raw277Parse = parseStandalone277ca({
          rawX12: rawText,
          report: reportBytes,
          transactionId: ACK_TRANSACTION_ID,
          claimControlNumber: PCN,
          expectedPayerId: PAYER,
          expectedServiceDate: EXPECTED_SERVICE_DATE,
          expectedCharge: EXPECTED_CHARGE,
          expectedProviderNpi: EXPECTED_PROVIDER_NPI,
        });
    } catch {
      raw277Envelope = {
        kind: "unparseable",
        segmentCounts: null,
        controlIdentifiersMatch: null,
        declaredCountsMatch: null,
        transactionSegmentCount: null,
      };
    }
  }

  const markerAt = new Date(attemptMarker.attemptedAt as string);
  const from = new Date(markerAt.getTime() - 5 * 60_000).toISOString();
  const to = new Date(markerAt.getTime() + 2 * 60 * 60_000).toISOString();
  const discoveryProfiles: string[] = [];
  const foundCandidates = new Map<string, Candidate>();
  let discoveryDisposition:
    | "unique_candidate"
    | "not_found"
    | "ambiguous"
    | "incomplete"
    | "not_run" = acknowledgmentOnly ? "not_run" : "not_found";
  let nextPage: string | null = null;

  const discover = async (input: {
    readonly kind: RequestKind;
    readonly elementId?: "102";
    readonly pageToken?: string;
  }) => {
    const url = buildStediOriginal837SearchUrl({
      claimControlNumber: PCN,
      from,
      to,
      ...(input.elementId ? { elementId: input.elementId } : {}),
      ...(input.pageToken ? { pageToken: input.pageToken } : {}),
    });
    discoveryProfiles.push(
      input.elementId
        ? `PCN_element_${input.elementId}`
        : input.pageToken
          ? "page_2_same_query"
          : "PCN_any_element",
    );
    const request = await sendGet(input.kind, url, true, "error");
    if (!request.response?.ok || !request.bytes)
      return { candidates: [] as Candidate[], nextPageToken: null, incomplete: true };
    const candidateFrom = new Date(markerAt.getTime() - 5 * 60_000);
    const candidateTo = new Date(markerAt.getTime() + 2 * 60 * 60_000);
    const parsed = parseStediOriginal837ListPage({
      body: request.bytes,
      expected: identity!,
      from: candidateFrom,
      to: candidateTo,
      ...(input.elementId ? { elementId: input.elementId } : {}),
    });
    return parsed.kind === "valid"
      ? { candidates: parsed.candidates, nextPageToken: parsed.nextPageToken, incomplete: false }
      : { candidates: [] as Candidate[], nextPageToken: null, incomplete: true };
  };

  if (!acknowledgmentOnly) {
    const firstSearch = await discover({ kind: "list_837_clm01", elementId: "102" });
    if (firstSearch.incomplete) discoveryDisposition = "incomplete";
    for (const candidate of firstSearch.candidates)
      foundCandidates.set(`${candidate.transactionId}/${candidate.fileExecutionId}`, candidate);
    nextPage = firstSearch.nextPageToken;
    if (!firstSearch.incomplete && nextPage) {
      authorizedPageToken = nextPage;
      const secondPage = await discover({
        kind: "list_837_clm01",
        elementId: "102",
        pageToken: nextPage,
      });
      if (secondPage.incomplete) discoveryDisposition = "incomplete";
      for (const candidate of secondPage.candidates)
        foundCandidates.set(`${candidate.transactionId}/${candidate.fileExecutionId}`, candidate);
      if (secondPage.nextPageToken) discoveryDisposition = "incomplete";
    } else if (!firstSearch.incomplete && firstSearch.candidates.length === 0) {
      const anyElementSearch = await discover({ kind: "list_837_any_pcn_element" });
      if (anyElementSearch.incomplete) discoveryDisposition = "incomplete";
      for (const candidate of anyElementSearch.candidates)
        foundCandidates.set(`${candidate.transactionId}/${candidate.fileExecutionId}`, candidate);
      if (anyElementSearch.nextPageToken) discoveryDisposition = "incomplete";
    }
    if (discoveryDisposition !== "incomplete") {
      discoveryDisposition =
        foundCandidates.size > 1
          ? "ambiguous"
          : foundCandidates.size === 1
            ? "unique_candidate"
            : "not_found";
    }
  }

  let originalInputStatus: number | null = null;
  let originalDownloadRefusal: Record<string, unknown> | null = null;
  let originalDigest: string | null = null;
  let originalExactMatch: boolean | null = null;
  let originalCandidate: Candidate | null = null;
  if (!acknowledgmentOnly && discoveryDisposition === "unique_candidate") {
    originalCandidate = [...foundCandidates.values()][0]!;
    approvedOriginalFileExecutionId = originalCandidate.fileExecutionId;
    const originalInput = await sendGet(
      "input_837",
      new URL(`${CORE}/executions/${originalCandidate.fileExecutionId}/input`),
      true,
      "manual",
    );
    originalInputStatus = originalInput.response?.status ?? null;
    let originalBytes: Uint8Array | null = null;
    if (originalInput.response?.status === 200 && originalInput.bytes)
      originalBytes = originalInput.bytes;
    else if (originalInput.response?.status === 302 && originalInput.bytes) {
      const inspected = inspectStediInputRedirect(
        {
          status: originalInput.response.status,
          body: originalInput.bytes,
          locationHeader: originalInput.response.headers.get("location"),
        },
        {
          ...ENGRACE_TEST_CREDENTIAL_CONTEXT,
          fileExecutionId: originalCandidate.fileExecutionId,
        },
      );
      if (inspected.kind === "allowed") {
        const downloaded = await downloadStediInputDocument({
          redirectResponse: {
            status: originalInput.response.status,
            body: originalInput.bytes,
            locationHeader: originalInput.response.headers.get("location"),
          },
          maxBytes: MAX_BYTES,
          accountBinding: {
            ...ENGRACE_TEST_CREDENTIAL_CONTEXT,
            fileExecutionId: originalCandidate.fileExecutionId,
          },
          fetch: (url) =>
            sendGet("download_837", new URL(String(url)), false, "error", false).then((x) => {
              if (!x.response) throw new Error("download transport failed");
              return x.response;
            }),
        });
        if (downloaded.kind === "downloaded") originalBytes = downloaded.bytes;
        else
          originalDownloadRefusal = {
            reason: downloaded.reason,
            host: downloaded.host,
            pathClass: downloaded.pathClass,
          };
      } else {
        originalDownloadRefusal = {
          reason: inspected.reason,
          host: inspected.host,
          pathClass: inspected.pathClass,
        };
      }
      await persistJournal();
    }
    if (originalBytes) {
      originalDigest = await saveEvidence("retrieved-original-837i.x12", originalBytes);
      originalExactMatch =
        originalDigest === ARTIFACT_SHA &&
        artifactBytes !== null &&
        Buffer.from(originalBytes).equals(Buffer.from(artifactBytes));
    }
  }

  const reportValid = reportParse.kind === "valid";
  const rawAckValid = raw277StructuralParse?.kind === "valid";
  const contradictoryEvidence =
    reportParse.kind === "contradictory" ||
    raw277StructuralParse?.kind === "contradictory" ||
    raw277Parse?.kind === "contradictory";
  const acknowledgmentVerified = !contradictoryEvidence && (reportValid || rawAckValid);
  const finalDisposition = f2bR1Recovery
    ? raw277Bytes &&
      raw277Envelope.kind === "complete_interchange" &&
      rawAckValid &&
      raw277Parse?.kind === "valid"
      ? "raw_277ca_retrieved_and_correlated"
      : raw277Bytes
        ? contradictoryEvidence
          ? "raw_277ca_mismatched_or_contradictory"
          : "raw_277ca_retrieved_but_unresolved"
        : "raw_277ca_retrieval_blocked"
    : knownAckInputOnly
      ? rawAckValid
        ? "raw_277ca_retrieved_and_correlated"
        : contradictoryEvidence
          ? "raw_277ca_mismatched_or_contradictory"
          : "raw_277ca_retrieval_unresolved"
      : acknowledgmentVerified
        ? originalExactMatch === true
          ? "reconciled_accepted_exact_artifact"
          : "ack_verified_original_pending"
        : contradictoryEvidence
          ? "contradictory_acknowledgment_evidence"
          : "reconciliation_partial";

  const finalEvidence = {
    schemaVersion: 1,
    campaign: campaignName,
    operationScope: f2bR1Recovery
      ? "authorized known inbound 277CA raw retrieval only; reuses local structured report; no other vendor operation"
      : knownAckInputOnly
        ? "known inbound 277CA raw artifact only; no report or outbound discovery"
        : "read-only acknowledgment and original-input reconciliation",
    account: f2bR1Recovery ? STEDI_F2B_R1_SCOPE.account : "Engrace Hospice",
    environment: "Test, established by prior list metadata and operator-confirmed key reference",
    accountIdentityProvenance: f2bR1Recovery
      ? STEDI_F2B_R1_SCOPE.accountIdentityProvenance
      : "prior list metadata and operator-confirmed key reference",
    credentialReference: "chartwarden-stedi-api-key",
    credentialVariable: "STEDI_TEST_API_KEY",
    artifactSha256: f2bR1Recovery ? null : ARTIFACT_SHA,
    claimControlNumber: PCN,
    payerId: PAYER,
    serviceDate: EXPECTED_SERVICE_DATE,
    amount: EXPECTED_CHARGE,
    originalDispatchDisposition: "POST_MAY_HAVE_BEEN_SENT",
    previousReconciliationJournalSha256: digest(priorLedgerBytes),
    previousGetAttempts: previousAttempts,
    newGetAttempts: requests,
    consumedPredecessorCampaign: f2bR1Recovery
      ? {
          campaign: "STEDI-F2B-KNOWN-277-RAW-RETRIEVAL",
          journalSha256: consumedF2bJournalSha256,
          appendOnlyLogSha256: STEDI_F2B_CONSUMED_LOG_SHA256,
          lockSha256: STEDI_F2B_CONSUMED_LOCK_SHA256,
          reservedAttemptCount: consumedF2bReservationCount,
          reservedAttemptOutcome: "unknown; retained as attempting",
        }
      : null,
    externalRequestCounts: {
      priorReconciliationAttempts: previousAttempts.length,
      consumedF2bReservedAttempts: consumedF2bReservationCount,
      newCampaignGetAttempts: requests.length,
      newCampaignPostAttempts: 0,
    },
    totalRecordedGetAttempts:
      previousAttempts.length + consumedF2bReservationCount + requests.length,
    newGetBudget: maxNewGets,
    evidenceDigests: {
      structuredReportSha256: reportDigest,
      priorStructuredReportSha256: HISTORICAL_REPORT_SHA,
      raw277caSha256: raw277Digest,
      retrievedOriginal837Sha256: originalDigest,
    },
    rawArtifact: {
      retrieved: raw277Bytes !== null,
      byteCount: raw277Bytes?.byteLength ?? null,
      sha256: raw277Digest,
      sourceRequestKind: requests.find((request) => request.kind === "download_277")
        ? "validated_presigned_storage_get"
        : requests.find((request) => request.kind === "input_277")
          ? "core_file_execution_input_get"
          : null,
    },
    rawEnvelopeCompleteness: raw277Envelope,
    structuredReport:
      knownAckInputOnly && !f2bR1Recovery
        ? { kind: "not_requested_by_f2b_scope" }
        : reportParse.kind === "valid"
          ? reportParse.summary
          : { kind: reportParse.kind },
    rawAcknowledgment:
      raw277StructuralParse?.kind === "valid"
        ? raw277StructuralParse.summary
        : { kind: raw277StructuralParse?.kind ?? "unavailable" },
    rawAcknowledgmentParser:
      knownAckInputOnly && !f2bR1Recovery
        ? "not_run_without_structured_report_f2b_scope"
        : (raw277Parse?.kind ?? "report_or_raw_unavailable"),
    acknowledgmentTransactionId: ACK_TRANSACTION_ID,
    acknowledgmentFileExecutionId: ACK_EXECUTION_ID,
    originalSearch: {
      previousSearch:
        "outbound 837 Test, exact PCN as elementId 127 (BHT03), one page; no exact candidate",
      newSearchProfiles: discoveryProfiles,
      attemptTimeWindowUtc: { from, to },
      disposition: discoveryDisposition,
      candidate: originalCandidate,
      inputStatus: originalInputStatus,
      downloadRefusal: originalDownloadRefusal,
      exactArtifactMatch: originalExactMatch,
    },
    safeRefusals,
    finalDisposition,
    portalObservation: "operator-supplied only; kept separate from API evidence",
    noSubmissionOrWriteRequests: true,
    noClaimStateChange: true,
    noFinancialEffect: true,
    completedAt: new Date().toISOString(),
  };
  const evidenceBytes = new TextEncoder().encode(JSON.stringify(finalEvidence, null, 2));
  await saveEvidence("reconciliation-summary.json", evidenceBytes);
  journal.state = finalDisposition;
  journal.completedAt = finalEvidence.completedAt;
  journal.evidenceSha256 = digest(evidenceBytes);
  await persistJournal();
  await appendOnlyLog.close();
  process.stdout.write(
    `${JSON.stringify(
      {
        campaign: finalEvidence.campaign,
        requestCount: requests.length,
        requestBudget: maxNewGets,
        previousRequestCount: previousAttempts.length,
        consumedF2bReservedAttempts: consumedF2bReservationCount,
        totalRecordedGetAttempts:
          previousAttempts.length + consumedF2bReservationCount + requests.length,
        postAttemptCount: 0,
        requests: requests.map(({ sequence, kind, method, host, pathClass, status, outcome }) => ({
          sequence,
          kind,
          method,
          host,
          pathClass,
          status,
          outcome,
        })),
        reportParse:
          knownAckInputOnly && !f2bR1Recovery ? "not_requested_by_f2b_scope" : reportParse.kind,
        reportDigest,
        reportStatusHierarchy:
          reportParse.kind === "valid"
            ? {
                provider: reportParse.summary.providerStatuses,
                claim: reportParse.summary.claimStatuses,
                rejection: reportParse.summary.rejectionStatuses,
              }
            : null,
        rawAckParser: raw277StructuralParse?.kind ?? "unavailable",
        rawArtifact: {
          retrieved: raw277Bytes !== null,
          byteCount: raw277Bytes?.byteLength ?? null,
          sha256: raw277Digest,
        },
        rawEnvelopeCompleteness: raw277Envelope,
        rawStatusHierarchy:
          raw277StructuralParse?.kind === "valid"
            ? {
                receiver: raw277StructuralParse.summary.receiverStatuses,
                claim: raw277StructuralParse.summary.claimStatuses,
                rejection: raw277StructuralParse.summary.rejectionStatuses,
              }
            : null,
        rawAndReportCorrelationParser:
          knownAckInputOnly && !f2bR1Recovery
            ? "not_run_without_structured_report_f2b_scope"
            : (raw277Parse?.kind ?? "report_or_raw_unavailable"),
        raw277Digest,
        originalDiscovery: discoveryDisposition,
        originalDigest,
        originalExactMatch,
        finalDisposition,
        evidenceDirectory: evidenceDir,
      },
      null,
      2,
    )}\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const name = error instanceof Error ? error.name : "Error";
    const preflightDetail =
      process.argv.includes("--preflight-only") && error instanceof Error
        ? `: ${error.message}`
        : "; consult its private journal";
    process.stderr.write(
      `Stedi read-only reconciliation stopped safely (${name})${preflightDetail}.\n`,
    );
    process.exitCode = 1;
  });
}
