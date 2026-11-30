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
  type TransmissionSecurityProfile,
  type TransportEnforcement,
  assessTransport,
} from "./contract";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const OPERATION = /^[a-z][a-z0-9_.-]{0,63}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9:_.-]{8,128}$/;

type OutcomeResult =
  | "http_status"
  | "transport_error"
  | "response_unreadable"
  | "response_too_large";
type FailureCode =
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
  /** Unique per logical send; recorded in the audit rows and handed to the wire for the vendor's own dedupe. */
  readonly idempotencyKey: string;
  readonly method: "GET" | "POST";
  /** Relative to the configured base URL (which must sit on the approved origin); no query, fragment, traversal or absolute form. */
  readonly path: string;
  /** The payload by field name. Every name must be in the profile's allowlist. Values may be PHI and are never logged. */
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
      /** An HTTP answer arrived. `bodyText` is read only for a 2xx. */
      readonly ok: true;
      readonly status: number;
      readonly bodyText: string | null;
      readonly outcomeAuditWritten: boolean;
    }
  | {
      readonly ok: false;
      readonly code: ChannelRefusalCode | FailureCode;
      /** False for every refusal before the call: nothing left. True once the call began (it may have reached the vendor). */
      readonly mayHaveBeenSent: boolean;
      readonly refusals: readonly ChannelRefusalCode[];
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
  return { ok: false, code, mayHaveBeenSent: false, refusals, outcomeAuditWritten: null };
}

/** Builds the channel. Building it sends nothing; the contract is re-assessed on every `send`. */
export function createGuardedChannel(deps: GuardedChannelDeps): GuardedChannel {
  const timeoutMs = Math.min(Math.max(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);
  const now = deps.now ?? (() => new Date());

  function malformed(req: ChannelSendRequest, url: URL | null): boolean {
    return (
      url === null ||
      !OPERATION.test(req.operation) ||
      !IDEMPOTENCY_KEY.test(req.idempotencyKey) ||
      req.organizationId.trim() === ""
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
    const fieldNames = Object.keys(req.fields);
    const allowed = new Set(profile.payloadFieldAllowlist);
    if (fieldNames.length === 0 || fieldNames.some((name) => !allowed.has(name))) {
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
    if (credential === "") return refuse(ChannelRefusal.CREDENTIAL_UNAVAILABLE);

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
      result: Exclude<OutcomeResult, "http_status">,
      httpStatus: number | null,
    ): Promise<GuardedSendResult> => ({
      ok: false,
      code,
      mayHaveBeenSent: true,
      refusals: [],
      outcomeAuditWritten: await recordOutcome(result, httpStatus),
    });

    let response: Response;
    try {
      response = await deps.transport.fetch(url, {
        method: req.method,
        headers: req.buildHeaders(credential, req.idempotencyKey),
        ...(req.method === "POST" ? { body: req.serialize(req.fields) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // The error text is dropped: it can carry the URL or a fragment of the request.
      return failed("CHANNEL_TRANSPORT_ERROR", "transport_error", null);
    }
    const { status } = response;
    if (status < 200 || status > 299) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: true,
        status,
        bodyText: null,
        outcomeAuditWritten: await recordOutcome("http_status", status),
      };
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
