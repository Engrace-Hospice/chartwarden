import {
  type StediArtifactAccountBinding,
  inspectStediTemporaryDocumentUrl,
} from "./stedi-test-temporary-document.js";

const GENERIC_ARTIFACT_HOST = "stedi-default-core-artifacts.s3.us-east-1.amazonaws.com";
const ENGRACE_TEST_ARTIFACT_HOST =
  "stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com";
export const STEDI_KNOWN_ACK_RECOVERY_STORAGE_HOST = ENGRACE_TEST_ARTIFACT_HOST;

/** Reserve request attempts before sending so a network error never restores the budget. */
export class StediReadOnlyGetBudget {
  readonly limit: number;
  #attempts = 0;

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("invalid GET request budget");
    this.limit = limit;
  }

  reserve(): number {
    if (this.#attempts >= this.limit) throw new Error("read-only GET request budget exhausted");
    this.#attempts += 1;
    return this.#attempts;
  }

  get attempts(): number {
    return this.#attempts;
  }
}

export type StediReconciliationGetKind =
  | "report_277"
  | "input_277"
  | "download_277"
  | "list_837_clm01"
  | "list_837_any_pcn_element"
  | "input_837"
  | "download_837";

/** F2B is limited to the known acknowledgment input request and its validated storage GET. */
export function isStediKnownAckRecoveryGetAllowed(kind: StediReconciliationGetKind): boolean {
  return kind === "input_277" || kind === "download_277";
}

/** Exact GET boundary for the independently authorized known-ack recovery campaign. */
export function isStediKnownAckRecoveryRequestAllowed(input: {
  readonly method: string;
  readonly kind: StediReconciliationGetKind;
  readonly url: URL;
  readonly artifactAccountBinding?: StediArtifactAccountBinding;
}): boolean {
  if (input.method !== "GET" || !isStediKnownAckRecoveryGetAllowed(input.kind)) return false;
  if (input.kind === "download_277" && input.url.hostname !== STEDI_KNOWN_ACK_RECOVERY_STORAGE_HOST)
    return false;
  return isStediReconciliationGetAllowed({
    kind: input.kind,
    url: input.url,
    pcn: "CW261212001",
    acknowledgmentTransactionId: "ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9",
    acknowledgmentExecutionId: "1613f670-8414-4db3-aec9-e30c2984cba6",
    originalExecutionId: null,
    from: "",
    to: "",
    authorizedPageToken: null,
    ...(input.artifactAccountBinding
      ? { artifactAccountBinding: input.artifactAccountBinding }
      : {}),
  });
}

/** Exact, read-only destination allowlist for the standalone T1-R1 reconciliation. */
export function isStediReconciliationGetAllowed(input: {
  readonly kind: StediReconciliationGetKind;
  readonly url: URL;
  readonly pcn: string;
  readonly acknowledgmentTransactionId: string;
  readonly acknowledgmentExecutionId: string;
  readonly originalExecutionId: string | null;
  readonly from: string;
  readonly to: string;
  readonly authorizedPageToken: string | null;
  readonly artifactAccountBinding?: StediArtifactAccountBinding;
}): boolean {
  const { kind, url } = input;
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash)
    return false;

  const coreOrigin = "https://core.us.stedi.com";
  const corePath = "/2023-08-01";
  const reportOrigin = "https://healthcare.us.stedi.com";
  const reportPath = "/2024-04-01/change/medicalnetwork/reports/v2";
  if (kind === "report_277")
    return (
      url.origin === reportOrigin &&
      url.pathname === `${reportPath}/${input.acknowledgmentTransactionId}/277` &&
      !url.search
    );
  if (kind === "input_277")
    return (
      url.origin === coreOrigin &&
      url.pathname === `${corePath}/executions/${input.acknowledgmentExecutionId}/input` &&
      !url.search
    );
  if (kind === "input_837")
    return (
      input.originalExecutionId !== null &&
      url.origin === coreOrigin &&
      url.pathname === `${corePath}/executions/${input.originalExecutionId}/input` &&
      !url.search
    );
  if (kind === "download_277" || kind === "download_837") {
    const expectedExecutionId =
      kind === "download_277" ? input.acknowledgmentExecutionId : input.originalExecutionId;
    if (expectedExecutionId === null) return false;
    if (url.hostname === ENGRACE_TEST_ARTIFACT_HOST) {
      const binding = input.artifactAccountBinding;
      return (
        binding?.fileExecutionId === expectedExecutionId &&
        inspectStediTemporaryDocumentUrl(url.href, binding).kind === "allowed"
      );
    }
    return (
      url.hostname === GENERIC_ARTIFACT_HOST &&
      inspectStediTemporaryDocumentUrl(url.href).kind === "allowed"
    );
  }

  if (url.origin !== coreOrigin || url.pathname !== `${corePath}/transactions`) return false;
  const allowedQueryKeys = new Set([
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
  const entries = [...url.searchParams.entries()];
  if (
    !entries.every(([key]) => allowedQueryKeys.has(key)) ||
    new Set(entries.map(([key]) => key)).size !== entries.length ||
    url.searchParams.get("transactionSetId") !== "837" ||
    url.searchParams.get("direction") !== "OUTBOUND" ||
    url.searchParams.get("mode") !== "test" ||
    url.searchParams.get("businessIdentifier") !== input.pcn ||
    url.searchParams.get("from") !== input.from ||
    url.searchParams.get("to") !== input.to ||
    url.searchParams.get("pageSize") !== "25"
  )
    return false;

  const elementId = url.searchParams.get("elementId");
  const pageToken = url.searchParams.get("pageToken");
  if (kind === "list_837_any_pcn_element") return elementId === null && pageToken === null;
  return (
    kind === "list_837_clm01" &&
    elementId === "102" &&
    (pageToken === null ||
      (input.authorizedPageToken !== null && pageToken === input.authorizedPageToken))
  );
}
