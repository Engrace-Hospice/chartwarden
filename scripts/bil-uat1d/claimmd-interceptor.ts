import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, readFile, rename, stat, writeFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import {
  extractX12NoticeEvidence,
  extractX12SubmissionEvidence,
} from "@chartwarden/x12-837-client";

const project = process.env.CHARTWARDEN_BIL_UAT_PROJECT ?? "";
const database = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME ?? "";
const accountKey = process.env.CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY ?? "";
const referenceDate = process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE ?? "";
const stateDirectory = process.env.CHARTWARDEN_BIL_UAT_INTERCEPTOR_STATE_DIR ?? "";
if (
  process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
  !/^chartwarden-bil-uat1d-[a-f0-9]{8}$/.test(project) ||
  !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(database) ||
  project.slice(-8) !== database.slice(-8) ||
  stateDirectory !== "/task-state" ||
  !new RegExp(`^biluat1f:${project.slice(-8)}:[a-f0-9]{64}$`).test(accountKey) ||
  !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate) ||
  database === "bilch1t"
) {
  throw new Error("Claim.MD interceptor refused an unrecognized task-owned runtime identity");
}

const paths = new Set([
  "/services/eligdata/",
  "/services/response/",
  "/services/upload/",
  "/services/uploadlist/",
]);
const initialCounts = {
  eligdata: 0,
  response: 0,
  upload: 0,
  uploadlist: 0,
  noeReceipts: 0,
  institutional837iReceipts: 0,
  rejected: 0,
};
type InterceptorCounts = typeof initialCounts;
type SyntheticResponse = {
  responseid: number;
  pcn: string;
  bill_npi: string;
  senderid: string;
  status: "A";
  response_time: string;
};
type InstitutionalReceipt = {
  readonly ordinal: number;
  readonly pcn: string;
  readonly payloadSha256: string;
};
type InterceptorState = {
  readonly format: 1;
  readonly runtime: string;
  readonly database: string;
  readonly counts: InterceptorCounts;
  readonly responses: SyntheticResponse[];
  readonly institutionalReceipts: InstitutionalReceipt[];
};
const statePath = join(stateDirectory, "claimmd-interceptor-state.json");

function validState(value: unknown): value is InterceptorState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<InterceptorState>;
  const counts = candidate.counts;
  if (
    candidate.format !== 1 ||
    candidate.runtime !== project ||
    candidate.database !== database ||
    !counts ||
    typeof counts !== "object" ||
    !Array.isArray(candidate.responses) ||
    !Array.isArray(candidate.institutionalReceipts)
  ) {
    return false;
  }
  if (
    Object.keys(initialCounts).some(
      (key) =>
        !Number.isSafeInteger(counts[key as keyof InterceptorCounts]) ||
        counts[key as keyof InterceptorCounts] < 0,
    )
  ) {
    return false;
  }
  if (
    candidate.responses.some(
      (entry, index) =>
        !entry ||
        !Number.isSafeInteger(entry.responseid) ||
        entry.responseid !== index + 1 ||
        !/^[A-Za-z0-9-]{1,38}$/.test(entry.pcn) ||
        entry.bill_npi !== "1234567893" ||
        !["CLMMD", "OFFLINE-UAT-SYNTHETIC-MAC", "OFFLINE-UAT-SYNTHETIC-PAYER"].includes(
          entry.senderid,
        ) ||
        entry.status !== "A" ||
        !/^\d{4}-\d{2}-\d{2} 12:00:00pm$/.test(entry.response_time),
    )
  ) {
    return false;
  }
  if (
    candidate.institutionalReceipts.some(
      (entry, index) =>
        !entry ||
        entry.ordinal !== index + 1 ||
        !/^[A-Za-z0-9-]{1,38}$/.test(entry.pcn) ||
        !/^[a-f0-9]{64}$/.test(entry.payloadSha256),
    )
  ) {
    return false;
  }
  return (
    counts.upload >= counts.noeReceipts + counts.institutional837iReceipts &&
    candidate.responses.length === 2 * (counts.noeReceipts + counts.institutional837iReceipts) &&
    candidate.institutionalReceipts.length === counts.institutional837iReceipts
  );
}

async function persistState(value: InterceptorState): Promise<void> {
  const temporaryPath = `${statePath}.${randomBytes(8).toString("hex")}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value)}\n`, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  await rename(temporaryPath, statePath);
  await chmod(statePath, 0o600);
}

async function loadState(): Promise<InterceptorState> {
  const directoryInfo = await stat(stateDirectory).catch(() => null);
  const currentUid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (
    !directoryInfo?.isDirectory() ||
    (directoryInfo.mode & 0o077) !== 0 ||
    (currentUid !== undefined && directoryInfo.uid !== currentUid)
  ) {
    throw new Error("Claim.MD interceptor refused unsafe task-owned state storage");
  }
  const existing = await lstat(statePath).catch(() => null);
  if (!existing) {
    const fresh: InterceptorState = {
      format: 1,
      runtime: project,
      database,
      counts: { ...initialCounts },
      responses: [],
      institutionalReceipts: [],
    };
    await persistState(fresh);
    return fresh;
  }
  if (!existing.isFile() || existing.isSymbolicLink() || (existing.mode & 0o077) !== 0) {
    throw new Error("Claim.MD interceptor refused untrusted persisted task state");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(statePath, "utf8"));
  } catch {
    throw new Error("Claim.MD interceptor refused malformed persisted task state");
  }
  if (!validState(parsed)) {
    throw new Error("Claim.MD interceptor refused task state with an identity or schema mismatch");
  }
  return parsed;
}

const interceptorState = await loadState();
const counts = interceptorState.counts;
const responses = interceptorState.responses;
const institutionalReceipts = interceptorState.institutionalReceipts;

const keyMatches = (candidate: string | null): boolean => {
  if (!candidate) return false;
  const expected = Buffer.from(accountKey);
  const observed = Buffer.from(candidate);
  return expected.length === observed.length && timingSafeEqual(expected, observed);
};

const sendJson = (
  response: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void => {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  response.end(JSON.stringify(body));
};

async function sendPersistedJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  try {
    await persistState(interceptorState);
  } catch {
    sendJson(response, 503, { error: [{ code: "OFFLINE_INTERCEPTOR_STATE_UNAVAILABLE" }] });
    return;
  }
  sendJson(response, status, body, extraHeaders);
}

function parseUrlEncoded(body: Buffer): Record<string, string> | null {
  try {
    return Object.fromEntries(new URLSearchParams(body.toString("utf8")));
  } catch {
    return null;
  }
}

function parseMultipart(contentType: string, body: Buffer): Record<string, string> | null {
  const boundary = /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const markerText = boundary?.[1] ?? boundary?.[2];
  if (!markerText || markerText.length > 200) return null;
  const marker = `--${markerText}`;
  const parts = body.toString("latin1").split(marker);
  const result: Record<string, string> = {};
  for (const part of parts) {
    const trimmed = part.replace(/^\r\n/, "").replace(/\r\n$/, "");
    if (!trimmed || trimmed === "--") continue;
    const split = trimmed.indexOf("\r\n\r\n");
    if (split < 0) return null;
    const headers = trimmed.slice(0, split);
    const content = trimmed.slice(split + 4).replace(/\r\n$/, "");
    const name = /content-disposition:\s*form-data;[^\r\n]*\bname="([A-Za-z]+)"/i.exec(
      headers,
    )?.[1];
    const filename = /\bfilename="([^"]+)"/i.exec(headers)?.[1];
    if (!name || result[name] !== undefined) return null;
    if (name === "File") {
      if (!filename || filename.length > 128) return null;
      result.File = content;
      result.FileName = filename;
    } else {
      if (filename || content.length > 256) return null;
      result[name] = content;
    }
  }
  return result;
}

function fieldsFromRequest(request: IncomingMessage, body: Buffer): Record<string, string> | null {
  const contentType = request.headers["content-type"] ?? "";
  if (contentType.startsWith("application/x-www-form-urlencoded")) return parseUrlEncoded(body);
  if (contentType.startsWith("multipart/form-data")) return parseMultipart(contentType, body);
  return null;
}

createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 2 * 1024 * 1024) {
      counts.rejected += 1;
      await sendPersistedJson(response, 413, { error: [{ code: "SYNTHETIC_REQUEST_TOO_LARGE" }] });
      return;
    }
    chunks.push(bytes);
  }
  const body = Buffer.concat(chunks);
  const url = new URL(request.url ?? "/", "http://claimmd-interceptor:4017");
  if (url.pathname === "/__health" && request.method === "GET") {
    sendJson(response, 200, {
      status: "ready",
      runtime: project,
      transactionCounts: counts,
      institutionalReceipts,
    });
    return;
  }
  if (request.method !== "POST" || url.search || url.hash || !paths.has(url.pathname)) {
    counts.rejected += 1;
    await sendPersistedJson(response, 404, { error: [{ code: "OFFLINE_ROUTE_REFUSED" }] });
    return;
  }
  const fields = fieldsFromRequest(request, body);
  if (!fields || !keyMatches(fields.AccountKey ?? null)) {
    counts.rejected += 1;
    await sendPersistedJson(response, 403, { error: [{ code: "SYNTHETIC_ACCOUNT_REQUIRED" }] });
    return;
  }
  const operation = url.pathname.slice("/services/".length, -1);
  if (operation === "eligdata") counts.eligdata += 1;
  else if (operation === "response") counts.response += 1;
  else if (operation === "upload") counts.upload += 1;
  else if (operation === "uploadlist") counts.uploadlist += 1;

  if (operation === "eligdata") {
    await sendPersistedJson(
      response,
      200,
      { elig: [{ benefit: [{ benefit_coverage_code: "1" }] }] },
      { "x-chartwarden-contract": "synthetic-eligibility-v1" },
    );
    return;
  }
  if (operation === "uploadlist") {
    await sendPersistedJson(response, 200, { file: [] });
    return;
  }
  if (operation === "response") {
    const after = Number(fields.ResponseID ?? "0");
    if (!/^\d{1,18}$/.test(fields.ResponseID ?? "0")) {
      counts.rejected += 1;
      await sendPersistedJson(response, 400, { error: [{ code: "INVALID_RESPONSE_CURSOR" }] });
      return;
    }
    const claim = responses
      .filter((entry) => entry.responseid > after)
      .map((entry) => ({
        pcn: entry.pcn,
        bill_npi: entry.bill_npi,
        senderid: entry.senderid,
        status: entry.status,
        response_time: entry.response_time,
        messages: [{ responseid: String(entry.responseid), status: entry.status, mesgid: "ACK" }],
      }));
    if (claim.length === 0) {
      await sendPersistedJson(response, 200, {});
      return;
    }
    await sendPersistedJson(response, 200, {
      last_responseid: String(responses.at(-1)?.responseid ?? after),
      claim,
    });
    return;
  }

  // Only Claim.MD multipart X12 rendered by M23 is accepted. NOTR and transfer notices remain
  // unsupported. The deterministic receipt identifiers below are explicitly synthetic and never
  // represent a vendor-issued identifier.
  if (
    operation !== "upload" ||
    !fields.File ||
    !fields.Filename ||
    fields.Filename !== fields.FileName
  ) {
    counts.rejected += 1;
    await sendPersistedJson(response, 422, { error: [{ code: "OFFLINE_UPLOAD_NOT_QUALIFIED" }] });
    return;
  }
  const file = fields.File;
  const elementDelimiter = file[3];
  const separator = file[105];
  if (!elementDelimiter || !separator || file[0] !== "I" || file.slice(0, 3) !== "ISA") {
    counts.rejected += 1;
    await sendPersistedJson(response, 422, { error: [{ code: "OFFLINE_X12_ENVELOPE_INVALID" }] });
    return;
  }
  const segments = file
    .split(separator)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => segment.split(elementDelimiter));
  const isa = segments[0];
  const gs = segments.find((segment) => segment[0] === "GS");
  const submitterId = isa?.[6]?.trim();
  const receiverId = isa?.[8]?.trim();
  if (
    !submitterId ||
    !receiverId ||
    submitterId !== "SYNTHUAT1" ||
    receiverId !== "CLAIMMD" ||
    gs?.[1]?.trim() !== "HC" ||
    gs?.[2]?.trim() !== "SYNTHUAT1" ||
    gs?.[3]?.trim() !== "CLAIMMD"
  ) {
    counts.rejected += 1;
    await sendPersistedJson(response, 422, {
      error: [{ code: "OFFLINE_INSTITUTIONAL_PARTIES_MISMATCH" }],
    });
    return;
  }
  const clm = file
    .split(separator)
    .map((segment) => segment.trim())
    .find((segment) => segment.startsWith("CLM*"));
  const controlNumber =
    clm && elementDelimiter ? clm.split(elementDelimiter)[1]?.trim() : undefined;
  if (!controlNumber || !/^[A-Za-z0-9-]{1,38}$/.test(controlNumber)) {
    counts.rejected += 1;
    await sendPersistedJson(response, 422, { error: [{ code: "OFFLINE_NOTICE_X12_INVALID" }] });
    return;
  }
  if (!/^cw-[a-f0-9]{40}\.837$/.test(fields.Filename)) {
    counts.rejected += 1;
    await sendPersistedJson(response, 422, {
      error: [{ code: "OFFLINE_UPLOAD_FILENAME_INVALID" }],
    });
    return;
  }
  // The offline simulated technical/business acknowledgment date is the isolated runtime's
  // explicitly pinned operation date. It remains synthetic evidence and is never vendor truth.
  const acceptedDate = process.env.CHARTWARDEN_BIL_UAT_OPERATION_DATE;
  if (!acceptedDate || !/^\d{4}-\d{2}-\d{2}$/.test(acceptedDate)) {
    counts.rejected += 1;
    await sendPersistedJson(response, 503, { error: [{ code: "OFFLINE_CLOCK_UNBOUND" }] });
    return;
  }
  let transaction: "noe" | "837I";
  let pcn: string;
  let billingNpi: string;
  try {
    const notice = extractX12NoticeEvidence(file, "noe", controlNumber, "test");
    if (
      notice.billingNpi !== "1234567893" ||
      notice.interchangeReceiverId !== "CLAIMMD" ||
      notice.functionalReceiverId !== "CLAIMMD"
    )
      throw new Error("route mismatch");
    transaction = "noe";
    pcn = controlNumber;
    billingNpi = notice.billingNpi;
  } catch {
    try {
      const claim = extractX12SubmissionEvidence(file, undefined);
      const outbound = claim.claims.length === 1 ? claim.claims[0] : undefined;
      if (
        claim.transactionSet !== "837I" ||
        !outbound ||
        outbound.pcn !== controlNumber ||
        outbound.billingNpi !== "1234567893" ||
        outbound.payerId !== "SYN001" ||
        outbound.serviceLines.length === 0
      )
        throw new Error("institutional route mismatch");
      transaction = "837I";
      pcn = outbound.pcn;
      billingNpi = outbound.billingNpi;
    } catch {
      counts.rejected += 1;
      await sendPersistedJson(response, 422, {
        error: [{ code: "OFFLINE_X12_TRANSACTION_NOT_SUPPORTED" }],
      });
      return;
    }
  }

  const receiptId =
    transaction === "noe"
      ? `OFFLINE-NOE-${++counts.noeReceipts}`
      : `OFFLINE-837I-${++counts.institutional837iReceipts}`;
  if (transaction === "837I") {
    institutionalReceipts.push({
      ordinal: counts.institutional837iReceipts,
      pcn,
      payloadSha256: createHash("sha256").update(file, "utf8").digest("hex"),
    });
  }
  responses.push(
    {
      responseid: responses.length + 1,
      pcn,
      bill_npi: billingNpi,
      senderid: "CLMMD",
      status: "A",
      response_time: `${acceptedDate} 12:00:00pm`,
    },
    {
      responseid: responses.length + 2,
      pcn,
      bill_npi: billingNpi,
      senderid: transaction === "noe" ? "OFFLINE-UAT-SYNTHETIC-MAC" : "OFFLINE-UAT-SYNTHETIC-PAYER",
      status: "A",
      response_time: `${acceptedDate} 12:00:00pm`,
    },
  );
  await sendPersistedJson(response, 200, {
    claim: [
      {
        pcn,
        bill_npi: billingNpi,
        status: "A",
        senderid: "CLMMD",
        fileid: receiptId,
      },
    ],
    synthetic_provenance: "offline_uat_contract",
  });
}).listen(4017, "0.0.0.0");
