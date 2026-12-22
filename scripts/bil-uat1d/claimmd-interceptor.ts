import { timingSafeEqual } from "node:crypto";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";

const project = process.env.CHARTWARDEN_BIL_UAT_PROJECT ?? "";
const database = process.env.CHARTWARDEN_BIL_UAT_DATABASE_NAME ?? "";
const accountKey = process.env.CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY ?? "";
if (
  process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
  !/^chartwarden-bil-uat1d-[a-f0-9]{8}$/.test(project) ||
  !/^chartwarden_biluat1c_[a-f0-9]{8}$/.test(database) ||
  project.slice(-8) !== database.slice(-8) ||
  !new RegExp(`^biluat1f:${project.slice(-8)}:[a-f0-9]{64}$`).test(accountKey)
) {
  throw new Error("Claim.MD interceptor refused an unrecognized task-owned runtime identity");
}

const paths = new Set([
  "/services/eligdata/",
  "/services/response/",
  "/services/upload/",
  "/services/uploadlist/",
]);
const counts: {
  eligdata: number;
  response: number;
  upload: number;
  uploadlist: number;
  rejected: number;
} = {
  eligdata: 0,
  response: 0,
  upload: 0,
  uploadlist: 0,
  rejected: 0,
};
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

function accountKeyFromRequest(request: IncomingMessage, body: Buffer): string | null {
  const contentType = request.headers["content-type"] ?? "";
  if (contentType.startsWith("application/x-www-form-urlencoded")) {
    return new URLSearchParams(body.toString("utf8")).get("AccountKey");
  }
  // Multipart requests are the Claim.MD upload operation, which this slice deliberately refuses.
  return null;
}

createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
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
  const key = accountKeyFromRequest(request, body);
  if (!keyMatches(key)) {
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
  if (operation === "response") {
    sendJson(response, 200, { claim: [] });
    return;
  }
  if (operation === "uploadlist") {
    sendJson(response, 200, { file: [] });
    return;
  }
  // UAT1F1 qualifies a read-only adapter call; claim and notice uploads stay refused here.
  sendJson(response, 422, { error: [{ code: "OFFLINE_UPLOAD_NOT_QUALIFIED" }] });
}).listen(4017, "0.0.0.0");
