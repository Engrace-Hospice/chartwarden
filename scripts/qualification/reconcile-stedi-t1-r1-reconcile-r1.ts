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
  StediReadOnlyGetBudget,
  type StediReconciliationGetKind,
  buildStediOriginal837SearchUrl,
  downloadStediInputDocument,
  inspectStediInputRedirect,
  isStediReconciliationGetAllowed,
  parseStandalone277ca,
  parseStediOriginal837ListPage,
  parseStediTest277caRaw,
  parseStediTest277caReport,
  tokenizeInterchange,
} from "@chartwarden/x12-837-client";

const ROOT = "/home/jacob/Desktop/Programmation/WardenX/wardenx";
const REQUIRED_BRANCH = "feat/billing-stedi-test-qualification";
const BASE_COMMIT = "d97d93b208caf89c477197fbde21d8ed00096b4c";
const PRIVATE_ROOT = "/home/jacob/.local/share/chartwarden/private";
const PRIVATE_DIR = join(PRIVATE_ROOT, "stedi-20261209-confirmation");
const ARTIFACT = join(PRIVATE_DIR, "stedi-oregon-hospice-raw-837i-20261212-r1.x12");
const ARTIFACT_SHA = "96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e";
const PCN = "CW261212001";
const PAYER = "06014";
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
const CORE = "https://core.us.stedi.com/2023-08-01";
const REPORTS = "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/reports/v2";
const REPORT_HOST = "healthcare.us.stedi.com";
const CORE_HOST = "core.us.stedi.com";
const MAX_NEW_GETS = 7;
const MAX_BYTES = 1_048_576;
const MAX_REDIRECT_BODY = 16_384;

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

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function modeIs(path: string, expected: number): Promise<boolean> {
  return ((await stat(path)).mode & 0o777) === expected;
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

async function readBounded(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return null;
  if (!response.body) return new Uint8Array();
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
  if (args.length > 0 && !preflightOnly && !resumeBeforeFirstGet)
    throw new Error("unsupported invocation");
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

  if (!(await modeIs(PRIVATE_DIR, 0o700)))
    throw new Error("private evidence directory mode is invalid");
  const artifactStat = await stat(ARTIFACT);
  if ((artifactStat.mode & 0o777) !== 0o600 || artifactStat.size !== 922)
    throw new Error("protected artifact attributes changed");
  const artifactBytes = new Uint8Array(await readFile(ARTIFACT));
  if (digest(artifactBytes) !== ARTIFACT_SHA) throw new Error("protected artifact digest mismatch");
  const identity = getArtifactIdentity(artifactBytes);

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
  const newStatePaths = [NEW_JOURNAL, NEW_LOCK, APPEND_ONLY_LOG];
  const existingNewState = await Promise.all(
    newStatePaths.map((path) =>
      lstat(path).then(
        () => true,
        () => false,
      ),
    ),
  );
  const hasNewState = existingNewState.some(Boolean);
  let resumableJournal: Record<string, unknown> | null = null;
  if (hasNewState) {
    if (!(resumeBeforeFirstGet || preflightOnly) || !existingNewState.every(Boolean))
      throw new Error("one-use reconciliation state is incomplete or already consumed");
    if (
      !(await modeIs(NEW_JOURNAL, 0o600)) ||
      !(await modeIs(NEW_LOCK, 0o600)) ||
      !(await modeIs(APPEND_ONLY_LOG, 0o600)) ||
      !(await modeIs(EVIDENCE_DIR, 0o700))
    )
      throw new Error("pre-request resume evidence permissions changed");
    const resumeCandidate = jsonObject(await readFile(NEW_JOURNAL, "utf8"));
    const lockCandidate = jsonObject(await readFile(NEW_LOCK, "utf8"));
    const lockStartedAt = Date.parse(String(lockCandidate.startedAt ?? ""));
    const journalStartedAt = Date.parse(String(resumeCandidate.startedAt ?? ""));
    const logText = await readFile(APPEND_ONLY_LOG, "utf8");
    const logRows = logText
      .split("\n")
      .filter(Boolean)
      .map((line) => jsonObject(line));
    const recordedPrior = logRows.map((row) => row.request);
    const evidenceNames = await readdir(EVIDENCE_DIR);
    if (
      resumeCandidate.campaign !== "BIL-CH2-T1-R1-RECONCILE-R1" ||
      resumeCandidate.artifactSha256 !== ARTIFACT_SHA ||
      resumeCandidate.claimControlNumber !== PCN ||
      resumeCandidate.previousJournalSha256 !== digest(priorLedgerBytes) ||
      resumeCandidate.state !== "IN_PROGRESS" ||
      !Number.isFinite(journalStartedAt) ||
      lockCandidate.campaign !== "BIL-CH2-T1-R1-RECONCILE-R1" ||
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
      resumeCandidate.maxNewGetAttempts !== MAX_NEW_GETS ||
      evidenceNames.length !== 0
    )
      throw new Error("one-use journal shows an attempted request or inconsistent resume state");
    resumableJournal = resumeCandidate;
  } else if (resumeBeforeFirstGet) {
    throw new Error("no interrupted pre-request state is available to resume");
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
  let safeRefusals: Array<{
    kind: string;
    reason: string;
    host: string | null;
    pathClass: string;
  }>;
  let journal: Record<string, unknown>;
  if (resumableJournal) {
    appendOnlyLog = await open(APPEND_ONLY_LOG, "a");
    requests = resumableJournal.requests as RequestRecord[];
    safeRefusals = resumableJournal.safeRefusals as typeof safeRefusals;
    journal = resumableJournal;
  } else {
    await mkdir(EVIDENCE_DIR, { mode: 0o700 });
    await chmod(EVIDENCE_DIR, 0o700);
    const lock = await open(NEW_LOCK, "wx", 0o600);
    const startedAt = new Date().toISOString();
    await lock.writeFile(JSON.stringify({ campaign: "BIL-CH2-T1-R1-RECONCILE-R1", startedAt }));
    await lock.close();
    await chmod(NEW_LOCK, 0o600);
    appendOnlyLog = await open(APPEND_ONLY_LOG, "wx", 0o600);
    for (let index = 0; index < previousAttempts.length; index += 1) {
      await appendOnlyLog.writeFile(
        `${JSON.stringify({ event: "preserved_prior_request", sequence: index + 1, request: previousAttempts[index] })}\n`,
      );
    }
    await appendOnlyLog.sync();
    await chmod(APPEND_ONLY_LOG, 0o600);
    requests = [];
    safeRefusals = [];
    journal = {
      schemaVersion: 1,
      campaign: "BIL-CH2-T1-R1-RECONCILE-R1",
      artifactSha256: ARTIFACT_SHA,
      claimControlNumber: PCN,
      previousJournalSha256: digest(priorLedgerBytes),
      previousRequestCount: previousAttempts.length,
      previousAttempts,
      maxNewGetAttempts: MAX_NEW_GETS,
      startedAt,
      state: "IN_PROGRESS",
      requests,
      safeRefusals,
    };
  }
  const requestBudget = new StediReadOnlyGetBudget(MAX_NEW_GETS);
  let authorizedPageToken: string | null = null;
  let approvedOriginalFileExecutionId: string | null = null;
  const persistJournal = async () =>
    atomicPrivateWrite(NEW_JOURNAL, new TextEncoder().encode(JSON.stringify(journal, null, 2)));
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
    const allowed = isStediReconciliationGetAllowed({
      kind,
      url,
      pcn: PCN,
      acknowledgmentTransactionId: ACK_TRANSACTION_ID,
      acknowledgmentExecutionId: ACK_EXECUTION_ID,
      originalExecutionId: approvedOriginalFileExecutionId,
      from,
      to,
      authorizedPageToken,
    });
    const redirectValid =
      ((kind === "input_277" || kind === "input_837") && redirect === "manual") ||
      ((kind === "report_277" || kind.startsWith("list_837") || kind.startsWith("download_")) &&
        redirect === "error");
    if (!allowed || authenticated !== isApi || !redirectValid)
      throw new Error("read-only destination or credential boundary refused request");

    requestBudget.reserve();

    const record: RequestRecord = {
      sequence: previousAttempts.length + requestBudget.attempts,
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
      return { response, bytes: captureBody ? await readBounded(response, max) : null };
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
    const path = join(EVIDENCE_DIR, name);
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    await chmod(path, 0o600);
    return digest(bytes);
  };

  let reportBytes: Uint8Array | null = null;
  let reportDigest: string | null = null;
  let reportParse: ReturnType<typeof parseStediTest277caReport> = { kind: "incomplete" };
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

  let raw277Bytes: Uint8Array | null = null;
  let raw277Digest: string | null = null;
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
    const inspected = inspectStediInputRedirect({
      status: input277.response.status,
      body: input277.bytes,
      locationHeader: input277.response.headers.get("location"),
    });
    if (inspected.kind === "allowed") {
      const downloaded = await downloadStediInputDocument({
        redirectResponse: {
          status: input277.response.status,
          body: input277.bytes,
          locationHeader: input277.response.headers.get("location"),
        },
        maxBytes: MAX_BYTES,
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
    (await lstat(join(EVIDENCE_DIR, "retrieved-277ca.x12")).then(
      () => false,
      () => true,
    ))
  )
    raw277Digest = await saveEvidence("retrieved-277ca.x12", raw277Bytes);
  if (raw277Bytes) {
    const rawText = new TextDecoder().decode(raw277Bytes);
    raw277StructuralParse = parseStediTest277caRaw({
      claimControlNumber: PCN,
      expectedPayerId: PAYER,
      expectedServiceDate: EXPECTED_SERVICE_DATE,
      expectedCharge: EXPECTED_CHARGE,
      expectedProviderNpi: EXPECTED_PROVIDER_NPI,
      rawX12: rawText,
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
  }

  const markerAt = new Date(attemptMarker.attemptedAt as string);
  const from = new Date(markerAt.getTime() - 5 * 60_000).toISOString();
  const to = new Date(markerAt.getTime() + 2 * 60 * 60_000).toISOString();
  const discoveryProfiles: string[] = [];
  const foundCandidates = new Map<string, Candidate>();
  let discoveryDisposition: "unique_candidate" | "not_found" | "ambiguous" | "incomplete" =
    "not_found";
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
      expected: identity,
      from: candidateFrom,
      to: candidateTo,
      ...(input.elementId ? { elementId: input.elementId } : {}),
    });
    return parsed.kind === "valid"
      ? { candidates: parsed.candidates, nextPageToken: parsed.nextPageToken, incomplete: false }
      : { candidates: [] as Candidate[], nextPageToken: null, incomplete: true };
  };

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

  let originalInputStatus: number | null = null;
  let originalDownloadRefusal: Record<string, unknown> | null = null;
  let originalDigest: string | null = null;
  let originalExactMatch: boolean | null = null;
  let originalCandidate: Candidate | null = null;
  if (discoveryDisposition === "unique_candidate") {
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
      const inspected = inspectStediInputRedirect({
        status: originalInput.response.status,
        body: originalInput.bytes,
        locationHeader: originalInput.response.headers.get("location"),
      });
      if (inspected.kind === "allowed") {
        const downloaded = await downloadStediInputDocument({
          redirectResponse: {
            status: originalInput.response.status,
            body: originalInput.bytes,
            locationHeader: originalInput.response.headers.get("location"),
          },
          maxBytes: MAX_BYTES,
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
  const finalDisposition = acknowledgmentVerified
    ? originalExactMatch === true
      ? "reconciled_accepted_exact_artifact"
      : "ack_verified_original_pending"
    : contradictoryEvidence
      ? "contradictory_acknowledgment_evidence"
      : "reconciliation_partial";

  const finalEvidence = {
    schemaVersion: 1,
    campaign: "BIL-CH2-T1-R1-RECONCILE-R1",
    account: "Engrace Hospice",
    environment: "Test, established by prior list metadata and operator-confirmed key reference",
    credentialReference: "chartwarden-stedi-api-key",
    credentialVariable: "STEDI_TEST_API_KEY",
    artifactSha256: ARTIFACT_SHA,
    claimControlNumber: PCN,
    payerId: PAYER,
    serviceDate: EXPECTED_SERVICE_DATE,
    amount: EXPECTED_CHARGE,
    originalDispatchDisposition: "POST_MAY_HAVE_BEEN_SENT",
    previousReconciliationJournalSha256: digest(priorLedgerBytes),
    previousGetAttempts: previousAttempts,
    newGetAttempts: requests,
    totalRecordedGetAttempts: previousAttempts.length + requests.length,
    newGetBudget: MAX_NEW_GETS,
    evidenceDigests: {
      structuredReportSha256: reportDigest,
      raw277caSha256: raw277Digest,
      retrievedOriginal837Sha256: originalDigest,
    },
    structuredReport:
      reportParse.kind === "valid" ? reportParse.summary : { kind: reportParse.kind },
    rawAcknowledgment:
      raw277StructuralParse?.kind === "valid"
        ? raw277StructuralParse.summary
        : { kind: raw277StructuralParse?.kind ?? "unavailable" },
    rawAcknowledgmentParser: raw277Parse?.kind ?? "report_or_raw_unavailable",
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
        previousRequestCount: previousAttempts.length,
        totalRecordedGetAttempts: previousAttempts.length + requests.length,
        requests: requests.map(({ sequence, kind, method, host, pathClass, status, outcome }) => ({
          sequence,
          kind,
          method,
          host,
          pathClass,
          status,
          outcome,
        })),
        reportParse: reportParse.kind,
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
        rawStatusHierarchy:
          raw277StructuralParse?.kind === "valid"
            ? {
                receiver: raw277StructuralParse.summary.receiverStatuses,
                claim: raw277StructuralParse.summary.claimStatuses,
                rejection: raw277StructuralParse.summary.rejectionStatuses,
              }
            : null,
        rawAndReportCorrelationParser: raw277Parse?.kind ?? "report_or_raw_unavailable",
        raw277Digest,
        originalDiscovery: discoveryDisposition,
        originalDigest,
        originalExactMatch,
        finalDisposition,
        evidenceDirectory: EVIDENCE_DIR,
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
