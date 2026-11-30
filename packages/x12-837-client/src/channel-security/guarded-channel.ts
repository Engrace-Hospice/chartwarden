// @chartwarden/x12-837-client — the GUARDED SEND port: the only way a vendor-neutral channel may put bytes on the wire
// (CW-TX-04). Built to {@link ./contract}; it knows no vendor's endpoint, header, field name or protocol, so the request
// carries the vendor-specific parts (`serialize`, `buildHeaders`) as functions the vendor wire will supply once documented.
//
// Every send, in this order, and any failed step is a refusal that sent NOTHING:
//   1. the profile, destination and the transport's DECLARED TLS enforcement meet the contract (re-assessed every call);
//   2. the request is well formed: a safe relative path, an idempotency key, payload field NAMES inside the allowlist;
//   3. the credential is unsealed through the injected source (never cached, never logged, never returned);
//   4. an audit row recording the INTENT is written (field names only, never a value); if it cannot be, nothing is sent;
//   5. the call: https only, `redirect: "error"` (a 30x can never downgrade or re-aim it), a timeout, no retry;
//   6. only a 2xx body is read, byte-bounded; a failure body is never read or echoed;
//   7. an audit row records the OUTCOME (best effort: the intent row already exists; a failed write is reported).
// Nothing here retries: `single_attempt` is guaranteed by construction, and a vendor-side idempotency key (when the
// profile declares one) only helps a CALLER's retry. Durable replay state belongs to the caller (the M23 in-doubt marker).
import { readBoundedResponseText } from "../http/read-bounded-response-text";
import { resolveSafeRelativePath } from "../http/url-safety";
import {
  ChannelRefusal,
  type ChannelRefusalCode,
  OPERATION_CODE,
  type TransmissionSecurityProfile,
  type TransportEnforcement,
  assessTransport,
} from "./contract";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9:_.-]{8,128}$/;
// A key is audited and sent to the vendor, so it must not BE a beneficiary identifier (an MBI- or SSN-shaped whole value).
// A shape screen only: a key must never be derived from one, and the guard cannot see how the caller built it.
const PHI_SHAPED_KEY =
  /^(?:[A-Za-z0-9]{4}[-._]?[A-Za-z0-9]{3}[-._]?[A-Za-z0-9]{4}|\d{3}[-._]?\d{2}[-._]?\d{4})$/;
// A tab or newline is stripped by URL parsing and could smuggle a `..` past the traversal check.
function hasControlCharacter(value: string): boolean {
  return [...value].some((char) => {
    const code = char.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });
}

type OutcomeResult =
  | "http_status"
  | "transport_error"
  | "response_unreadable"
  | "response_too_large";
type FailureCode =
  | "CHANNEL_HTTP_STATUS"
  | "CHANNEL_TRANSPORT_ERROR"
  | "CHANNEL_RESPONSE_UNREADABLE"
  | "CHANNEL_RESPONSE_TOO_LARGE";

/** A fetch plus what it promises to enforce. A transport that declares nothing is refused. */
export interface SecureHttpTransport {
  readonly fetch: typeof fetch;
  readonly enforcement: TransportEnforcement | null;
}

/** Unseals the channel's credential for ONE send. The guard never keeps the value. */
export interface CredentialSource {
  unseal(channelId: string, organizationId: string): Promise<string>;
}

interface AuditBase {
  readonly channelId: string;
  readonly organizationId: string;
  readonly operation: string;
  readonly correlationId: string;
  readonly occurredAt: string;
}

export type ChannelAuditEvent =
  | (AuditBase & {
      readonly phase: "intent";
      /** Names only: a value (possibly PHI) is never recorded. */
      readonly fieldNames: readonly string[];
    })
  | (AuditBase & {
      readonly phase: "outcome";
      readonly result: OutcomeResult;
      readonly httpStatus: number | null;
    });

export interface ChannelAuditSink {
  record(event: ChannelAuditEvent): Promise<void>;
}

export interface ChannelSendRequest {
  /** A fixed operation code (`eligibility.check`), never a value from a record. */
  readonly operation: string;
  readonly organizationId: string;
  /**
   * Unique per logical send; recorded in the audit rows and handed to the wire for the vendor's own dedupe. It must NEVER be
   * derived from a beneficiary identifier (it is audited and sent in clear to the vendor).
   */
  readonly idempotencyKey: string;
  readonly method: "GET" | "POST";
  /**
   * Relative to the configured base URL (which must sit on the approved origin); no query, fragment, traversal, control
   * character or absolute form. The path is a FIXED value from the vendor wire: the guard checks its shape, not its content,
   * so a wire must never build it from a record (the allowlist bounds `fields` only).
   */
  readonly path: string;
  /**
   * The payload by field name (POST only: a GET carries none). Every name must be in the profile's allowlist. Values may be PHI
   * and are never logged. `serialize` is trusted to emit exactly these fields and no others.
   */
  readonly fields: Readonly<Record<string, string>>;
  /** The vendor wire's serialization of exactly `fields`. UNKNOWN until the vendor documents it. */
  readonly serialize: (fields: Readonly<Record<string, string>>) => string;
  /** The vendor wire's headers; it places the unsealed credential and the idempotency key. UNKNOWN until documented. */
  readonly buildHeaders: (
    credential: string,
    idempotencyKey: string,
  ) => Readonly<Record<string, string>>;
}

export type GuardedSendResult =
  | {
      /** A 2xx answer arrived and its byte-bounded body was read. Any other status is `ok: false` (CHANNEL_HTTP_STATUS). */
      readonly ok: true;
      readonly status: number;
      readonly bodyText: string;
      readonly outcomeAuditWritten: boolean;
    }
  | {
      readonly ok: false;
      readonly code: ChannelRefusalCode | FailureCode;
      /** False for every refusal before the call: nothing left. True once the call began (it may have reached the vendor). */
      readonly mayHaveBeenSent: boolean;
      readonly refusals: readonly ChannelRefusalCode[];
      /** The HTTP status when an answer arrived (CHANNEL_HTTP_STATUS and the body failures); its body is never read or kept. */
      readonly httpStatus: number | null;
      readonly outcomeAuditWritten: boolean | null;
    };

export interface GuardedChannelDeps {
  readonly profile: TransmissionSecurityProfile;
  /** From configuration; must equal the profile's approved origin. */
  readonly configuredBaseUrl: string;
  readonly transport: SecureHttpTransport;
  /** null = no sealed credential source wired: every send is refused. */
  readonly credentials: CredentialSource | null;
  /** null = no audit sink wired: every send is refused. */
  readonly audit: ChannelAuditSink | null;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

export interface GuardedChannel {
  send(request: ChannelSendRequest): Promise<GuardedSendResult>;
}

function refuse(
  code: ChannelRefusalCode,
  refusals: readonly ChannelRefusalCode[] = [code],
): GuardedSendResult {
  return {
    ok: false,
    code,
    mayHaveBeenSent: false,
    refusals,
    httpStatus: null,
    outcomeAuditWritten: null,
  };
}

/** Builds the channel. Building it sends nothing; the contract is re-assessed on every `send`. */
export function createGuardedChannel(deps: GuardedChannelDeps): GuardedChannel {
  const timeoutMs = Math.min(Math.max(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);
  const now = deps.now ?? (() => new Date());

  function malformed(req: ChannelSendRequest, url: URL | null): boolean {
    return (
      url === null ||
      hasControlCharacter(req.path) ||
      !OPERATION_CODE.test(req.operation) ||
      !IDEMPOTENCY_KEY.test(req.idempotencyKey) ||
      PHI_SHAPED_KEY.test(req.idempotencyKey) ||
      req.organizationId.trim() === "" ||
      (req.method === "GET" && Object.keys(req.fields).length > 0)
    );
  }

  async function send(req: ChannelSendRequest): Promise<GuardedSendResult> {
    const { profile, audit, credentials } = deps;
    const contract = assessTransport(profile, deps.configuredBaseUrl, deps.transport.enforcement);
    const firstRefusal = contract[0];
    if (firstRefusal !== undefined) return refuse(firstRefusal, contract);
    // The contract passed, so the configured base URL is https on exactly the approved origin; the path resolves under it.
    const url = resolveSafeRelativePath(new URL(deps.configuredBaseUrl), req.path);
    if (malformed(req, url) || url === null) return refuse(ChannelRefusal.INVALID_REQUEST);
    if (!profile.allowedOperations.includes(req.operation)) {
      return refuse(ChannelRefusal.OPERATION_NOT_ALLOWED);
    }
    const fieldNames = Object.keys(req.fields);
    const allowed = new Set(profile.payloadFieldAllowlist);
    const noFieldsOk = req.method === "GET"; // a GET carries none (malformed() refused any)
    if ((fieldNames.length === 0 && !noFieldsOk) || fieldNames.some((name) => !allowed.has(name))) {
      return refuse(ChannelRefusal.FIELD_NOT_ALLOWED);
    }
    if (credentials === null) return refuse(ChannelRefusal.CREDENTIAL_UNAVAILABLE);
    if (audit === null) return refuse(ChannelRefusal.AUDIT_UNAVAILABLE);

    let credential: string;
    try {
      credential = await credentials.unseal(profile.channelId, req.organizationId);
    } catch {
      return refuse(ChannelRefusal.CREDENTIAL_UNAVAILABLE);
    }
    // Trust the value, not the type: a JS caller or a loose source can return undefined, which would go out as "Bearer undefined".
    if (typeof credential !== "string" || credential === "") {
      return refuse(ChannelRefusal.CREDENTIAL_UNAVAILABLE);
    }

    const base = {
      channelId: profile.channelId,
      organizationId: req.organizationId,
      operation: req.operation,
      correlationId: req.idempotencyKey,
    };
    try {
      await audit.record({ ...base, phase: "intent", fieldNames, occurredAt: now().toISOString() });
    } catch {
      return refuse(ChannelRefusal.AUDIT_UNAVAILABLE);
    }

    const recordOutcome = async (
      result: OutcomeResult,
      httpStatus: number | null,
    ): Promise<boolean> => {
      try {
        await audit.record({
          ...base,
          phase: "outcome",
          result,
          httpStatus,
          occurredAt: now().toISOString(),
        });
        return true;
      } catch {
        return false;
      }
    };
    const failed = async (
      code: FailureCode,
      result: OutcomeResult,
      httpStatus: number | null,
    ): Promise<GuardedSendResult> => ({
      ok: false,
      code,
      mayHaveBeenSent: true,
      refusals: [],
      httpStatus,
      outcomeAuditWritten: await recordOutcome(result, httpStatus),
    });

    let response: Response;
    try {
      response = await deps.transport.fetch(url, {
        method: req.method,
        headers: req.buildHeaders(credential, req.idempotencyKey),
        ...(req.method === "POST" ? { body: req.serialize(req.fields) } : {}),
        redirect: "error",
        // Bun 1.3.5's fetch (production's runtime) re-sends a POST ITSELF when a REUSED keep-alive connection is closed by the
        // peer before any answer (#1238), which would break "no retry" below the guard. A fresh connection has none to re-send on.
        keepalive: false,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // The error text is dropped: it can carry the URL or a fragment of the request.
      return failed("CHANNEL_TRANSPORT_ERROR", "transport_error", null);
    }
    const { status } = response;
    if (status < 200 || status > 299) {
      await response.body?.cancel().catch(() => undefined);
      return failed("CHANNEL_HTTP_STATUS", "http_status", status);
    }
    const body = await readBoundedResponseText(response, MAX_RESPONSE_BYTES);
    if (!body.ok) {
      return body.reason === "too_large"
        ? failed("CHANNEL_RESPONSE_TOO_LARGE", "response_too_large", status)
        : failed("CHANNEL_RESPONSE_UNREADABLE", "response_unreadable", status);
    }
    return {
      ok: true,
      status,
      bodyText: body.text,
      outcomeAuditWritten: await recordOutcome("http_status", status),
    };
  }

  return { send };
}
