const CORE = "https://core.us.stedi.com/2023-08-01";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Stedi837ControlIdentity {
  readonly interchangeControlNumber: string;
  readonly groupControlNumber: string;
  readonly transactionControlNumber: string;
  readonly claimControlNumber: string;
}

export interface Stedi837Candidate {
  readonly transactionId: string;
  readonly fileExecutionId: string;
  readonly processedAt: string;
}

export function buildStediOriginal837SearchUrl(input: {
  readonly claimControlNumber: string;
  readonly from: string;
  readonly to: string;
  readonly elementId?: "102";
  readonly pageToken?: string;
}): URL {
  const url = new URL(`${CORE}/transactions`);
  url.searchParams.set("transactionSetId", "837");
  url.searchParams.set("direction", "OUTBOUND");
  url.searchParams.set("mode", "test");
  url.searchParams.set("businessIdentifier", input.claimControlNumber);
  if (input.elementId) url.searchParams.set("elementId", input.elementId);
  url.searchParams.set("from", input.from);
  url.searchParams.set("to", input.to);
  url.searchParams.set("pageSize", "25");
  if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);
  return url;
}

/** Parse only candidate metadata matching the bounded, synthetic 837 identity. */
export function parseStediOriginal837ListPage(input: {
  readonly body: Uint8Array;
  readonly expected: Stedi837ControlIdentity;
  readonly from: Date;
  readonly to: Date;
  readonly elementId?: "102";
}):
  | {
      readonly kind: "valid";
      readonly candidates: readonly Stedi837Candidate[];
      readonly nextPageToken: string | null;
    }
  | { readonly kind: "malformed" } {
  try {
    const root: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.body));
    if (!root || typeof root !== "object" || Array.isArray(root)) return { kind: "malformed" };
    const record = root as Record<string, unknown>;
    if (!Array.isArray(record.items)) return { kind: "malformed" };
    if (record.nextPageToken !== undefined && typeof record.nextPageToken !== "string")
      return { kind: "malformed" };
    const candidates = new Map<string, Stedi837Candidate>();
    for (const row of record.items) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const item = row as Record<string, unknown>;
      const transactionId = typeof item.transactionId === "string" ? item.transactionId : "";
      const fileExecutionId = typeof item.fileExecutionId === "string" ? item.fileExecutionId : "";
      const processedAt = typeof item.processedAt === "string" ? Date.parse(item.processedAt) : NaN;
      const x12 =
        item.x12 && typeof item.x12 === "object" ? (item.x12 as Record<string, unknown>) : {};
      const metadata =
        x12.metadata && typeof x12.metadata === "object"
          ? (x12.metadata as Record<string, unknown>)
          : {};
      const interchange =
        metadata.interchange && typeof metadata.interchange === "object"
          ? (metadata.interchange as Record<string, unknown>)
          : {};
      const group =
        metadata.functionalGroup && typeof metadata.functionalGroup === "object"
          ? (metadata.functionalGroup as Record<string, unknown>)
          : {};
      const transaction =
        metadata.transaction && typeof metadata.transaction === "object"
          ? (metadata.transaction as Record<string, unknown>)
          : {};
      const identifiers = Array.isArray(item.businessIdentifiers) ? item.businessIdentifiers : [];
      const hasExpectedIdentifier = identifiers.some((candidate) => {
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
        const identifier = candidate as Record<string, unknown>;
        const element = typeof identifier.element === "string" ? identifier.element : null;
        const returnedElementId =
          typeof identifier.elementId === "string" ? identifier.elementId : null;
        const compatibleElement =
          input.elementId === undefined ||
          returnedElementId === input.elementId ||
          (input.elementId === "102" &&
            (returnedElementId === "127" || element === "BHT-03" || element === "CLM-01"));
        return identifier.value === input.expected.claimControlNumber && compatibleElement;
      });
      if (
        item.direction !== "OUTBOUND" ||
        item.mode !== "test" ||
        transaction.transactionSetIdentifier !== "837" ||
        !UUID.test(transactionId) ||
        !UUID.test(fileExecutionId) ||
        !Number.isFinite(processedAt) ||
        processedAt < input.from.getTime() ||
        processedAt > input.to.getTime() ||
        !hasExpectedIdentifier ||
        String(interchange.controlNumber ?? "").trim() !==
          input.expected.interchangeControlNumber ||
        String(group.controlNumber ?? "").trim() !== input.expected.groupControlNumber ||
        String(transaction.controlNumber ?? "").trim() !== input.expected.transactionControlNumber
      )
        continue;
      const candidate: Stedi837Candidate = {
        transactionId,
        fileExecutionId,
        processedAt: new Date(processedAt).toISOString(),
      };
      candidates.set(`${transactionId}/${fileExecutionId}`, candidate);
    }
    const nextPageToken =
      typeof record.nextPageToken === "string" && record.nextPageToken
        ? record.nextPageToken
        : null;
    return { kind: "valid", candidates: [...candidates.values()], nextPageToken };
  } catch {
    return { kind: "malformed" };
  }
}
