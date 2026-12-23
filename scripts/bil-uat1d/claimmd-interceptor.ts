import { timingSafeEqual } from "node:crypto";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { extractX12NoticeEvidence } from "@chartwarden/x12-837-client";

const project = process.env.CHARTWARDEN_BIL_UAT_PROJECT ?? "";
const database = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME ?? "";
const accountKey = process.env.CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY ?? "";
const referenceDate = process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE ?? "";
if (
  process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
  !/^chartwarden-bil-uat1d-[a-f0-9]{8}$/.test(project) ||
  !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(database) ||
  project.slice(-8) !== database.slice(-8) ||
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
const counts = {
  eligdata: 0,
  response: 0,
  upload: 0,
  uploadlist: 0,
  noeReceipts: 0,
  rejected: 0,
};
const responses: Array<{
  responseid: number;
  pcn: string;
  bill_npi: string;
  senderid: string;
  status: "A";
  response_time: string;
}> = [];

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
      sendJson(response, 413, { error: [{ code: "SYNTHETIC_REQUEST_TOO_LARGE" }] });
      return;
    }
    chunks.push(bytes);
  }
  const body = Buffer.concat(chunks);
  const url = new URL(request.url ?? "/", "http://claimmd-interceptor:4017");
  if (url.pathname === "/__health" && request.method === "GET") {
    sendJson(response, 200, { status: "ready", runtime: project, transactionCounts: counts });
    return;
  }
  if (request.method !== "POST" || url.search || url.hash || !paths.has(url.pathname)) {
    counts.rejected += 1;
    response.writeHead(404, { "cache-control": "no-store", "content-type": "text/plain" });
    response.end("refused");
    return;
  }
  const fields = fieldsFromRequest(request, body);
  if (!fields || !keyMatches(fields.AccountKey ?? null)) {
    counts.rejected += 1;
    sendJson(response, 403, { error: [{ code: "SYNTHETIC_ACCOUNT_REQUIRED" }] });
    return;
  }
  const operation = url.pathname.slice("/services/".length, -1);
  if (operation === "eligdata") counts.eligdata += 1;
  else if (operation === "response") counts.response += 1;
  else if (operation === "upload") counts.upload += 1;
  else if (operation === "uploadlist") counts.uploadlist += 1;

  if (operation === "eligdata") {
    sendJson(
      response,
      200,
      { elig: [{ benefit: [{ benefit_coverage_code: "1" }] }] },
      { "x-chartwarden-contract": "synthetic-eligibility-v1" },
    );
    return;
  }
  if (operation === "uploadlist") {
    sendJson(response, 200, { file: [] });
    return;
  }
  if (operation === "response") {
    const after = Number(fields.ResponseID ?? "0");
    if (!/^\d{1,18}$/.test(fields.ResponseID ?? "0")) {
      counts.rejected += 1;
      sendJson(response, 400, { error: [{ code: "INVALID_RESPONSE_CURSOR" }] });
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
      sendJson(response, 200, {});
      return;
    }
    sendJson(response, 200, {
      last_responseid: String(responses.at(-1)?.responseid ?? after),
      claim,
    });
    return;
  }

  // The offline slice accepts only a real Claim.MD multipart NOE rendered by M23. NOTR, transfer
  // notices, 837I, JSON, malformed envelopes, and mismatched filenames are refused.
  if (
    operation !== "upload" ||
    !fields.File ||
    !fields.Filename ||
    fields.Filename !== fields.FileName
  ) {
    counts.rejected += 1;
    sendJson(response, 422, { error: [{ code: "OFFLINE_UPLOAD_NOT_QUALIFIED" }] });
    return;
  }
  const file = fields.File;
  const clm = file
    .split(file[105] ?? "~")
    .map((segment) => segment.trim())
    .find((segment) => segment.startsWith("CLM*"));
  const elementDelimiter = file[3];
  const controlNumber =
    clm && elementDelimiter ? clm.split(elementDelimiter)[1]?.trim() : undefined;
  if (!controlNumber || !/^[A-Za-z0-9-]{1,38}$/.test(controlNumber)) {
    counts.rejected += 1;
    sendJson(response, 422, { error: [{ code: "OFFLINE_NOTICE_X12_INVALID" }] });
    return;
  }
  let evidence: ReturnType<typeof extractX12NoticeEvidence>;
  try {
    evidence = extractX12NoticeEvidence(file, "noe", controlNumber, "test");
  } catch {
    counts.rejected += 1;
    sendJson(response, 422, { error: [{ code: "OFFLINE_NOTICE_X12_NOT_SUPPORTED" }] });
    return;
  }
  if (
    evidence.billingNpi !== "1234567893" ||
    evidence.interchangeReceiverId !== "CLAIMMD" ||
    evidence.functionalReceiverId !== "CLAIMMD" ||
    !/^cw-[a-f0-9]{40}\.837$/.test(fields.Filename)
  ) {
    counts.rejected += 1;
    sendJson(response, 422, { error: [{ code: "OFFLINE_NOTICE_ROUTE_MISMATCH" }] });
    return;
  }

  const receiptId = `OFFLINE-NOE-${++counts.noeReceipts}`;
  // The offline simulated technical/business acknowledgment date is the isolated runtime's
  // explicitly pinned operation date. It remains synthetic evidence and is never vendor truth.
  const acceptedDate = process.env.CHARTWARDEN_BIL_UAT_OPERATION_DATE;
  if (!acceptedDate || !/^\d{4}-\d{2}-\d{2}$/.test(acceptedDate)) {
    counts.rejected += 1;
    sendJson(response, 503, { error: [{ code: "OFFLINE_CLOCK_UNBOUND" }] });
    return;
  }
  responses.push(
    {
      responseid: responses.length + 1,
      pcn: controlNumber,
      bill_npi: evidence.billingNpi,
      senderid: "CLMMD",
      status: "A",
      response_time: `${acceptedDate} 12:00:00pm`,
    },
    {
      responseid: responses.length + 2,
      pcn: controlNumber,
      bill_npi: evidence.billingNpi,
      senderid: "OFFLINE-UAT-SYNTHETIC-MAC",
      status: "A",
      response_time: `${acceptedDate} 12:00:00pm`,
    },
  );
  sendJson(response, 200, {
    claim: [
      {
        pcn: controlNumber,
        bill_npi: evidence.billingNpi,
        status: "A",
        senderid: "CLMMD",
        fileid: receiptId,
      },
    ],
    synthetic_provenance: "offline_uat_contract",
  });
}).listen(4017, "0.0.0.0");
