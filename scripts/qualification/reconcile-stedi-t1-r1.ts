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
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { reconcileStediTestStandaloneClaim } from "@chartwarden/x12-837-client";

const ROOT = "/home/jacob/Desktop/Programmation/WardenX/wardenx";
const BRANCH = "feat/billing-stedi-test-qualification";
const START_COMMIT = "e9b9650f0ba4aec4f853e4cc16dfd8d7e05c8068";
const PRIVATE_ROOT = "/home/jacob/.local/share/chartwarden/private";
const PRIVATE_DIR = join(PRIVATE_ROOT, "stedi-20261209-confirmation");
const ARTIFACT = join(PRIVATE_DIR, "stedi-oregon-hospice-raw-837i-20261212-r1.x12");
const ARTIFACT_SHA = "96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e";
const PCN = "CW261212001";
const PAYER = "06014";
const ENDPOINT =
  "https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission";
const ATTEMPT_MARKER = join(PRIVATE_DIR, `.stedi-dispatch-attempt-${ARTIFACT_SHA}.json`);
const RESULT_FILE = join(PRIVATE_DIR, "stedi-oregon-hospice-raw-837i-20261212-r1-live-result.json");
const RECONCILE_MARKER = join(
  PRIVATE_DIR,
  `.stedi-readonly-reconcile-attempt-${ARTIFACT_SHA}.json`,
);
const RECONCILE_CONTINUATION_LOCK = join(
  PRIVATE_DIR,
  `.stedi-readonly-reconcile-continuation-${ARTIFACT_SHA}.lock`,
);
const DOC_HOST = "stedi-default-core-artifacts.s3.us-east-1.amazonaws.com";
const MAX_REQUESTS = 9;
const MAX_EVIDENCE_BYTES = 1_048_576;

type JournalRequest = {
  readonly sequence: number;
  readonly kind: string;
  readonly method: "GET";
  readonly host: string;
  readonly path: string;
  readonly authorization: "test-credential" | "none";
  readonly redirect: string;
  readonly startedAt: string;
  status: number | null;
  completedAt: string | null;
  outcome: "attempting" | "response" | "network_error";
};

function safeDigest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  const temp = `${path}.tmp-${process.pid}`;
  await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
  await chmod(temp, 0o600);
  await rename(temp, path);
  await chmod(path, 0o600);
}

async function ensurePrivateMode(path: string, expected: number): Promise<void> {
  const actual = (await stat(path)).mode & 0o777;
  if (actual !== expected) throw new Error("private permission check failed");
}

async function readOnlyTestCredential(): Promise<string> {
  if (process.env.STEDI_API_KEY !== undefined || process.env.STEDI_TEST_API_KEY !== undefined)
    throw new Error("credential environment must be unset before private loading");
  const envLink = resolve(ROOT, ".env");
  if (!(await lstat(envLink)).isSymbolicLink())
    throw new Error("workspace private config link is unavailable");
  const target = await realpath(envLink);
  if (!target.startsWith(`${PRIVATE_ROOT}/`))
    throw new Error("workspace config is outside approved private storage");
  await ensurePrivateMode(dirname(target), 0o700);
  await ensurePrivateMode(target, 0o600);
  let key: string | null = null;
  let count = 0;
  const contents = await readFile(target, "utf8");
  for (const line of contents.split(/\r?\n/)) {
    if (/^\s*STEDI_API_KEY\s*=/.test(line))
      throw new Error("production credential entry is forbidden");
    const match = line.match(/^STEDI_TEST_API_KEY=(.*)$/);
    if (!match) continue;
    count += 1;
    let value = match[1]!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    )
      value = value.slice(1, -1);
    if (!value || value.includes("\n") || value.startsWith("$") || /\s/.test(value))
      throw new Error("Test credential encoding is unsupported");
    key = value;
  }
  if (count !== 1 || !key) throw new Error("exactly one private Test credential is required");
  return key;
}

function parseJsonObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("private evidence is malformed");
  return value as Record<string, unknown>;
}

async function captureBounded(response: Response): Promise<Uint8Array | null> {
  const clone = response.clone();
  const length = clone.headers.get("content-length");
  if (length && Number(length) > MAX_EVIDENCE_BYTES) return null;
  if (!clone.body) return new Uint8Array();
  const reader = clone.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    total += item.value.byteLength;
    if (total > MAX_EVIDENCE_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(item.value);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

async function findPriorEvidenceDir(): Promise<string> {
  const matches: string[] = [];
  for (const entry of await readdir(PRIVATE_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("stedi-r1-reconcile-")) continue;
    const directory = join(PRIVATE_DIR, entry.name);
    const evidenceFile = join(directory, "sanitized-reconciliation-evidence.json");
    try {
      await ensurePrivateMode(directory, 0o700);
      await ensurePrivateMode(evidenceFile, 0o600);
      const evidence = parseJsonObject(await readFile(evidenceFile, "utf8"));
      const requests = Array.isArray(evidence.requests) ? evidence.requests : [];
      const first = requests[0] as Record<string, unknown> | undefined;
      const sourceAttempt =
        evidence.sourceAttempt && typeof evidence.sourceAttempt === "object"
          ? (evidence.sourceAttempt as Record<string, unknown>)
          : {};
      if (
        evidence.campaign === "BIL-CH2-T1-R1-RECONCILE" &&
        sourceAttempt.artifactSha256 === ARTIFACT_SHA &&
        sourceAttempt.claimControlNumber === PCN &&
        evidence.outcome === "not_visible" &&
        evidence.requestCount === 1 &&
        first?.kind === "list_837" &&
        first?.host === "core.us.stedi.com"
      )
        matches.push(directory);
    } catch {
      // Ignore unrelated or incomplete directories; only the exact matching record is eligible.
    }
  }
  if (matches.length !== 1) throw new Error("prior reconciliation evidence is not unique");
  return matches[0]!;
}

function currentGitState(): {
  readonly top: string;
  readonly branch: string;
  readonly head: string;
} {
  const git = (args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  return {
    top: git(["rev-parse", "--show-toplevel"]),
    branch: git(["branch", "--show-current"]),
    head: git(["rev-parse", "HEAD"]),
  };
}

function requestKind(url: URL, apiCounts: { input: number; download: number }): string | null {
  if (url.hostname === "core.us.stedi.com" && url.pathname === "/2023-08-01/transactions") {
    const set = url.searchParams.get("transactionSetId");
    return set === "837" ? "list_837" : set === "277" ? "list_277" : null;
  }
  if (
    url.hostname === "core.us.stedi.com" &&
    /^\/2023-08-01\/executions\/[0-9a-f-]{36}\/input$/.test(url.pathname)
  ) {
    apiCounts.input += 1;
    return apiCounts.input === 1 ? "input_837" : apiCounts.input === 2 ? "input_277" : null;
  }
  if (url.hostname === DOC_HOST && /^\/write\/input\/[A-Za-z0-9._~-]{1,256}$/.test(url.pathname)) {
    apiCounts.download += 1;
    return apiCounts.download === 1
      ? "download_837"
      : apiCounts.download === 2
        ? "download_277"
        : null;
  }
  if (
    url.hostname === "healthcare.us.stedi.com" &&
    /^\/2024-04-01\/change\/medicalnetwork\/reports\/v2\/[0-9a-f-]{36}\/277$/.test(url.pathname)
  )
    return "report_277";
  return null;
}

async function main(): Promise<void> {
  const acknowledgmentOnly = process.argv.slice(2).includes("--resume-ack-only");
  if (process.argv.slice(2).some((arg) => arg !== "--resume-ack-only"))
    throw new Error("unsupported reconciliation mode");
  if (process.cwd() !== ROOT) throw new Error("run from the primary checkout root");
  const git = currentGitState();
  if (git.top !== ROOT || git.branch !== BRANCH || git.head !== START_COMMIT)
    throw new Error("repository branch identity check failed");
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ])
    if (process.env[key] !== undefined)
      throw new Error("proxy environment is set; direct destination cannot be proven");

  await ensurePrivateMode(PRIVATE_DIR, 0o700);
  const artifactStat = await stat(ARTIFACT);
  if ((artifactStat.mode & 0o777) !== 0o600 || artifactStat.size !== 922)
    throw new Error("approved artifact file attributes changed");
  const artifactBytes = new Uint8Array(await readFile(ARTIFACT));
  if (safeDigest(artifactBytes) !== ARTIFACT_SHA)
    throw new Error("approved artifact digest mismatch");

  const markerStat = await stat(ATTEMPT_MARKER);
  if ((markerStat.mode & 0o777) !== 0o600)
    throw new Error("submission attempt marker permissions changed");
  const marker = parseJsonObject(await readFile(ATTEMPT_MARKER, "utf8"));
  if (
    marker.artifactSha256 !== ARTIFACT_SHA ||
    marker.patientControlNumber !== PCN ||
    marker.payerId !== PAYER ||
    marker.endpoint !== ENDPOINT ||
    marker.disposition !== "POST_MAY_HAVE_BEEN_SENT" ||
    typeof marker.attemptedAt !== "string" ||
    !Number.isFinite(Date.parse(marker.attemptedAt))
  )
    throw new Error("permanent submission attempt identity is inconsistent");
  const liveResult = parseJsonObject(await readFile(RESULT_FILE, "utf8"));
  const observations = Array.isArray(liveResult.vendorObservations)
    ? liveResult.vendorObservations
    : [];
  const priorAttempt = observations.find(
    (value) =>
      value &&
      typeof value === "object" &&
      (value as Record<string, unknown>).scenario === "raw_x12_claim",
  ) as Record<string, unknown> | undefined;
  if (
    liveResult.preparedArtifactSha256 !== ARTIFACT_SHA ||
    liveResult.patientControlNumber !== PCN ||
    liveResult.payerId !== PAYER ||
    priorAttempt?.requestSent !== true
  )
    throw new Error("prior uncertain vendor attempt evidence is inconsistent");
  const markerExists = await lstat(RECONCILE_MARKER).then(
    () => true,
    () => false,
  );
  let priorLedger: Record<string, unknown> | null = null;
  let evidenceDir: string;
  if (markerExists) {
    if (!acknowledgmentOnly) throw new Error("read-only reconciliation authorization was consumed");
    await ensurePrivateMode(RECONCILE_MARKER, 0o600);
    priorLedger = parseJsonObject(await readFile(RECONCILE_MARKER, "utf8"));
    const requests = Array.isArray(priorLedger.requestAttempts) ? priorLedger.requestAttempts : [];
    const first = requests[0] as Record<string, unknown> | undefined;
    if (
      priorLedger.campaign !== "BIL-CH2-T1-R1-RECONCILE" ||
      priorLedger.artifactSha256 !== ARTIFACT_SHA ||
      priorLedger.claimControlNumber !== PCN ||
      priorLedger.state !== "READS_COMPLETED_UNRESOLVED" ||
      priorLedger.outcome !== "not_visible" ||
      priorLedger.evidenceFile !== "sanitized-reconciliation-evidence.json" ||
      requests.length !== 1 ||
      first?.kind !== "list_837" ||
      first?.method !== "GET" ||
      first?.host !== "core.us.stedi.com" ||
      first?.path !== "/2023-08-01/transactions" ||
      first?.status !== 200 ||
      first?.outcome !== "response" ||
      priorLedger.maxGetAttempts !== MAX_REQUESTS
    )
      throw new Error(
        "prior read-only scope does not authorize an acknowledgment-only continuation",
      );
    evidenceDir = await findPriorEvidenceDir();
  } else {
    if (acknowledgmentOnly) throw new Error("no prior reconciliation campaign can be continued");
    const evidenceName = `stedi-r1-reconcile-${new Date().toISOString().replaceAll(":", "-")}`;
    evidenceDir = join(PRIVATE_DIR, evidenceName);
    await mkdir(evidenceDir, { mode: 0o700 });
    await chmod(evidenceDir, 0o700);
  }

  const apiKey = await readOnlyTestCredential();
  const startedAt = new Date().toISOString();
  const previousRequests =
    priorLedger && Array.isArray(priorLedger.requestAttempts)
      ? (priorLedger.requestAttempts as JournalRequest[])
      : [];
  const ledger: {
    schemaVersion: number;
    campaign: string;
    artifactSha256: string;
    claimControlNumber: string;
    maxGetAttempts: number;
    startedAt: string;
    continuationStartedAt?: string;
    priorEvidenceFile?: string;
    state: string;
    requestAttempts: JournalRequest[];
  } = {
    ...(priorLedger ?? {}),
    schemaVersion: 1,
    campaign: "BIL-CH2-T1-R1-RECONCILE",
    artifactSha256: ARTIFACT_SHA,
    claimControlNumber: PCN,
    maxGetAttempts: MAX_REQUESTS,
    startedAt: (priorLedger?.startedAt as string | undefined) ?? startedAt,
    ...(acknowledgmentOnly
      ? {
          continuationStartedAt: startedAt,
          priorEvidenceFile: String(priorLedger?.evidenceFile ?? ""),
        }
      : {}),
    state: "READS_IN_PROGRESS",
    requestAttempts: [...previousRequests],
  };
  if (!acknowledgmentOnly) {
    const markerHandle = await open(RECONCILE_MARKER, "wx", 0o600);
    await markerHandle.writeFile(JSON.stringify(ledger, null, 2));
    await markerHandle.close();
    await chmod(RECONCILE_MARKER, 0o600);
  } else {
    const lock = await open(RECONCILE_CONTINUATION_LOCK, "wx", 0o600);
    await lock.writeFile(
      JSON.stringify({
        campaign: "BIL-CH2-T1-R1-RECONCILE",
        startedAt,
        artifactSha256: ARTIFACT_SHA,
      }),
    );
    await lock.close();
    await chmod(RECONCILE_CONTINUATION_LOCK, 0o600);
    await writeAtomic(RECONCILE_MARKER, new TextEncoder().encode(JSON.stringify(ledger, null, 2)));
  }

  const persistLedger = async () =>
    writeAtomic(RECONCILE_MARKER, new TextEncoder().encode(JSON.stringify(ledger, null, 2)));
  const apiCounts = { input: acknowledgmentOnly ? 1 : 0, download: acknowledgmentOnly ? 1 : 0 };
  const scopedFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const kind = requestKind(url, apiCounts);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const credentialIsSent = headers.get("authorization") === apiKey;
    const noCredential = headers.get("authorization") === null;
    const secureUrl =
      url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash;
    const isStedi =
      url.hostname === "core.us.stedi.com" || url.hostname === "healthcare.us.stedi.com";
    const listKeys = new Set([
      "transactionSetId",
      "direction",
      "mode",
      "businessIdentifier",
      "elementId",
      "from",
      "to",
      "pageSize",
      "pageToken",
    ]);
    const listSet = url.searchParams.get("transactionSetId");
    const listScopeOk =
      url.pathname !== "/2023-08-01/transactions" ||
      ([...url.searchParams.keys()].every((key) => listKeys.has(key)) &&
        (listSet === "837" || listSet === "277") &&
        url.searchParams.get("direction") === (listSet === "837" ? "OUTBOUND" : "INBOUND") &&
        url.searchParams.get("mode") === "test" &&
        url.searchParams.get("businessIdentifier") === PCN &&
        url.searchParams.get("elementId") === "127" &&
        url.searchParams.get("pageSize") === "25" &&
        url.searchParams.get("from") ===
          new Date(Date.parse(marker.attemptedAt as string) - 5 * 60_000).toISOString() &&
        url.searchParams.get("to") ===
          new Date(Date.parse(marker.attemptedAt as string) + 2 * 60 * 60_000).toISOString() &&
        (!url.searchParams.has("pageToken") ||
          (url.searchParams.get("pageToken") ?? "").length <= 1024));
    const exactPathQuery =
      url.pathname === "/2023-08-01/transactions"
        ? listScopeOk
        : url.hostname === DOC_HOST
          ? Boolean(url.search) && !url.username && !url.password && !url.port && !url.hash
          : !url.search && !url.hash;
    if (
      !kind ||
      !secureUrl ||
      method !== "GET" ||
      init?.body !== undefined ||
      (isStedi ? !credentialIsSent : !noCredential) ||
      !["error", "manual"].includes(init?.redirect ?? "") ||
      !exactPathQuery ||
      (url.hostname === DOC_HOST && url.port !== "")
    )
      throw new Error("read-only destination gate refused request");
    if (ledger.requestAttempts.length >= MAX_REQUESTS)
      throw new Error("read-only GET budget exhausted");
    const request: JournalRequest = {
      sequence: ledger.requestAttempts.length + 1,
      kind,
      method: "GET",
      host: url.hostname,
      path: kind.startsWith("download_") ? "write/input/{redacted}" : url.pathname,
      authorization: credentialIsSent ? "test-credential" : "none",
      redirect: init?.redirect ?? "default",
      startedAt: new Date().toISOString(),
      status: null,
      completedAt: null,
      outcome: "attempting",
    };
    ledger.requestAttempts.push(request);
    await persistLedger();
    try {
      const response = await fetch(url, init);
      request.status = response.status;
      request.completedAt = new Date().toISOString();
      request.outcome = "response";
      await persistLedger();
      if (
        response.ok &&
        (kind.startsWith("download_") ||
          kind === "report_277" ||
          (kind.startsWith("input_") && response.status === 200))
      ) {
        const captured = await captureBounded(response);
        if (captured) {
          const fileName =
            kind === "download_837" || kind === "input_837"
              ? "retrieved-original-837i.x12"
              : kind === "download_277" || kind === "input_277"
                ? "retrieved-277ca.x12"
                : "retrieved-277ca-report.json";
          const outputPath = join(evidenceDir, fileName);
          if (
            !(await lstat(outputPath).then(
              () => true,
              () => false,
            ))
          ) {
            await writeFile(outputPath, captured, { mode: 0o600, flag: "wx" });
            await chmod(outputPath, 0o600);
          }
        }
      }
      return response;
    } catch (error) {
      request.completedAt = new Date().toISOString();
      request.outcome = "network_error";
      await persistLedger();
      throw error;
    }
  };

  const result = await reconcileStediTestStandaloneClaim({
    apiKey,
    fetch: scopedFetch,
    artifactBytes,
    expectedArtifactSha256: ARTIFACT_SHA,
    claimControlNumber: PCN,
    payerId: PAYER,
    expectedServiceDate: "2026-12-10",
    expectedCharge: "213.21",
    attemptStartedAt: new Date(marker.attemptedAt as string),
    ...(acknowledgmentOnly ? { acknowledgmentOnly: true } : {}),
  });
  ledger.state =
    result.kind === "reconciled"
      ? "RECONCILED"
      : result.kind === "acknowledgment_only"
        ? "ACKNOWLEDGMENT_ONLY"
        : "READS_COMPLETED_UNRESOLVED";
  await persistLedger();

  const outcome =
    result.kind === "reconciled"
      ? result.disposition
      : result.kind === "acknowledgment_only"
        ? result.disposition
        : result.reason;
  const sanitizedRequests = ledger.requestAttempts.map((request) => ({
    sequence: request.sequence,
    kind: request.kind,
    method: request.method,
    host: request.host,
    path: request.path,
    authorization: request.authorization,
    redirect: request.redirect,
    startedAt: request.startedAt,
    status: request.status,
    completedAt: request.completedAt,
    outcome: request.outcome,
  }));
  const evidence = {
    schemaVersion: 1,
    campaign: "BIL-CH2-T1-R1-RECONCILE",
    credentialReference: "chartwarden-stedi-api-key",
    credentialMode: "operator-confirmed Test key; no production variable loaded",
    account: "Engrace Hospice",
    scope: "single synthetic 837I and its correlated 277CA only",
    sourceAttempt: {
      artifactSha256: ARTIFACT_SHA,
      claimControlNumber: PCN,
      markerPath: basename(ATTEMPT_MARKER),
      markerState: marker.disposition,
      attemptedAt: marker.attemptedAt,
      responseAtDispatch: "not captured; original outcome remains historically ambiguous",
    },
    operatorPortalObservation: {
      source: "operator-supplied portal evidence, not API retrieved",
      environment: "TEST",
      claimControlNumber: PCN,
      claimType: "837I institutional",
      payerId: PAYER,
      serviceDate: "2026-12-10",
      chargeAmount: "213.21",
      portalClaimStatus: "Submitted",
      acknowledgmentSource: "STEDI INC, Clearinghouse",
      acknowledgmentStatus: "Received",
      displayedLocalTime:
        "2026-12-12 00:41; timezone unverified and not used as the API query clock",
      receiverStatus: "A1:19 / AY",
      portalClaimStatusDetail: "A1:16 / PR / WQ",
    },
    reconciliationStartedAt: startedAt,
    continuationOnly: acknowledgmentOnly,
    priorRequestCount: acknowledgmentOnly ? previousRequests.length : 0,
    requestCount: ledger.requestAttempts.length,
    requestBudget: MAX_REQUESTS,
    requests: sanitizedRequests,
    outcome,
    vendorEvidence:
      result.kind === "reconciled"
        ? {
            originalTransactionId: result.originalTransactionId,
            originalFileExecutionId: result.originalFileExecutionId,
            originalArtifactSha256: result.originalArtifactSha256,
            acknowledgmentTransactionId: result.acknowledgmentTransactionId,
            acknowledgmentFileExecutionId: result.acknowledgmentFileExecutionId,
            raw837EvidenceFile: "retrieved-original-837i.x12",
            raw277EvidenceFile: "retrieved-277ca.x12",
            report277EvidenceFile: "retrieved-277ca-report.json",
            acknowledgment: result.acknowledgment,
          }
        : result.kind === "acknowledgment_only"
          ? {
              originalInputExactMatch: false,
              originalListResult: "no exact candidate in first scoped 837 list page",
              acknowledgmentTransactionId: result.acknowledgmentTransactionId,
              acknowledgmentFileExecutionId: result.acknowledgmentFileExecutionId,
              raw277EvidenceFile: "retrieved-277ca.x12",
              report277EvidenceFile: "retrieved-277ca-report.json",
              acknowledgment: result.acknowledgment,
            }
          : {
              originalTransactionId: result.originalTransactionId ?? null,
              originalFileExecutionId: result.originalFileExecutionId ?? null,
              originalArtifactSha256: result.originalArtifactSha256 ?? null,
              acknowledgmentTransactionId: result.acknowledgmentTransactionId ?? null,
              acknowledgmentFileExecutionId: result.acknowledgmentFileExecutionId ?? null,
              reason: result.reason,
            },
    noSubmissionOrWriteRequests: true,
    completedAt: new Date().toISOString(),
  };
  const evidencePath = join(
    evidenceDir,
    acknowledgmentOnly
      ? "continued-reconciliation-evidence.json"
      : "sanitized-reconciliation-evidence.json",
  );
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2), { mode: 0o600, flag: "wx" });
  await chmod(evidencePath, 0o600);
  await writeAtomic(
    RECONCILE_MARKER,
    new TextEncoder().encode(
      JSON.stringify(
        { ...ledger, evidenceFile: basename(evidencePath), outcome: evidence.outcome },
        null,
        2,
      ),
    ),
  );

  const protectedFiles = [
    "retrieved-original-837i.x12",
    "retrieved-277ca.x12",
    "retrieved-277ca-report.json",
  ];
  const digests: Record<string, string> = {};
  for (const file of protectedFiles) {
    const path = join(evidenceDir, file);
    if (
      await lstat(path).then(
        () => true,
        () => false,
      )
    ) {
      const bytes = new Uint8Array(await readFile(path));
      digests[file] = safeDigest(bytes);
      if (((await stat(path)).mode & 0o777) !== 0o600)
        throw new Error("protected response permission check failed");
    }
  }
  const final = {
    outcome,
    requestCount: ledger.requestAttempts.length,
    requestBudget: MAX_REQUESTS,
    artifactSha256: ARTIFACT_SHA,
    evidenceDir,
    evidencePath,
    digests,
    ...(result.kind === "reconciled" || result.kind === "acknowledgment_only"
      ? { acknowledgment: result.acknowledgment }
      : { reason: result.reason }),
  };
  process.stdout.write(`${JSON.stringify(final, null, 2)}\n`);
  if (result.kind !== "reconciled") process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const name = error instanceof Error ? error.name : "Error";
    process.stderr.write(
      `Stedi reconciliation stopped safely (${name}); see the private attempt record if a GET began.\n`,
    );
    process.exitCode = 1;
  });
}
