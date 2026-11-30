// @chartwarden/x12-837-client — the vendor-neutral TRANSMISSION-SECURITY CONTRACT every outbound vendor channel must meet
// before anything is sent to it (CW-TX-04, SECURITY_HARDENING §4.3 "Backend -> External").
//
// SCOPE: channel-level security only. This file knows no vendor's endpoint, field name, header name or protocol, and
// says nothing about what a vendor's payload looks like: the payload mapping stays UNKNOWN until the vendor documents it
// (docs/runbooks/episode-alert-transmission-security-assessment.md lists the facts to ask for). A channel declares its
// security facts in a {@link TransmissionSecurityProfile}; every fact the vendor has not yet confirmed is `null`, and a
// `null` is a refusal, never a default. A profile is QUALIFIED only when it carries reviewed evidence AND every
// requirement below holds; an unqualified profile sends nothing.
//
// What the contract can and cannot prove: it makes an undeclared or weak channel impossible to bind or to send through,
// and it forces the transport to DECLARE the TLS floor and certificate verification it enforces. It cannot prove a
// declaration true (that needs a live handshake suite against the real transport, like test:tls-edge:live for the edge)
// or that a vendor's answers are honest.
import { isIP } from "node:net";

export type TlsVersion = "TLSv1.2" | "TLSv1.3";
// `mutual_tls` is deliberately absent: the guard and TransportEnforcement cannot yet declare or prove that a transport presents
// a client certificate, so a vendor that needs it needs a contract extension first (a declared client-certificate field).
export type ChannelAuthMethod = "request_signature" | "bearer_token" | "api_key_header";
export type CredentialStorage = "sealed_envelope" | "secret_manager";
/** `vendor_idempotency_key`: the vendor dedupes on our key (needs a written vendor answer). `single_attempt`: we never retry. */
export type ReplayProtection = "vendor_idempotency_key" | "single_attempt";
export type CertificatePin =
  | { readonly kind: "sha256_der"; readonly value: string }
  | { readonly kind: "vendor_unsupported"; readonly statementRef: string };

export interface ChannelQualification {
  /** Where the reviewed vendor documentation and the review are filed (a repo path or an opaque record id). */
  readonly evidenceRef: string;
  /** ISO calendar date of the review. */
  readonly reviewedOn: string;
  /** A ROLE, never a person. */
  readonly reviewedBy: string;
}

export interface TransmissionSecurityProfile {
  readonly channelId: string;
  /** The one exact https origin (no path, no port, a DNS name) this channel may reach; null = none approved. */
  readonly approvedOrigin: string | null;
  /** SECURITY_HARDENING §4.3: TLS 1.3 for external hops. */
  readonly tlsMinVersion: TlsVersion | null;
  /** A recorded decision reference; required to accept a TLS 1.2 floor (a vendor that cannot offer 1.3). */
  readonly tls12Exception: string | null;
  /** §4.3: certificate pinning where the vendor supports a stable certificate. null = not decided. */
  readonly certificatePin: CertificatePin | null;
  readonly authMethod: ChannelAuthMethod | null;
  readonly credentialStorage: CredentialStorage | null;
  readonly replayProtection: ReplayProtection | null;
  /**
   * Minimum necessary: the exact payload field NAMES the channel may send. Empty = nothing may be sent. This bounds the `fields`
   * map only: the path, headers and serialized body come from the vendor wire and are trusted to carry no PHI beyond it.
   */
  readonly payloadFieldAllowlist: readonly string[];
  /**
   * The allowlisted fields affirmatively cleared as NOT PHI. Every other allowlisted field is PHI, so a channel with any
   * uncleared field needs a BAA row (`baaRegisterId`) in compliance/vendor-agreements.yaml: PHI is the default, not a claim.
   */
  readonly nonPhiFields: readonly string[];
  /** The fixed operation codes (e.g. `eligibility.check`) the channel may perform; nothing else is accepted or audited. */
  readonly allowedOperations: readonly string[];
  readonly baaRegisterId: string | null;
  readonly qualification: ChannelQualification | null;
}

/** What the transport itself enforces on every connection. Undeclared (null / false) is refused. */
export interface TransportEnforcement {
  readonly tlsMinVersion: TlsVersion | null;
  readonly verifyServerCertificate: boolean;
  readonly certificatePinEnforced: boolean;
}

export const ChannelRefusal = {
  NOT_QUALIFIED: "CHANNEL_NOT_QUALIFIED",
  ORIGIN_NOT_APPROVED: "CHANNEL_ORIGIN_NOT_APPROVED",
  ORIGIN_MISMATCH: "CHANNEL_ORIGIN_MISMATCH",
  TLS_FLOOR: "CHANNEL_TLS_FLOOR",
  TLS_NOT_ENFORCED: "CHANNEL_TLS_NOT_ENFORCED",
  CERT_PIN_UNDECIDED: "CHANNEL_CERT_PIN_UNDECIDED",
  CERT_PIN_NOT_ENFORCED: "CHANNEL_CERT_PIN_NOT_ENFORCED",
  AUTH_METHOD: "CHANNEL_AUTH_METHOD",
  CREDENTIAL_STORAGE: "CHANNEL_CREDENTIAL_STORAGE",
  CREDENTIAL_UNAVAILABLE: "CHANNEL_CREDENTIAL_UNAVAILABLE",
  REPLAY_PROTECTION: "CHANNEL_REPLAY_PROTECTION",
  PAYLOAD_ALLOWLIST: "CHANNEL_PAYLOAD_ALLOWLIST",
  FIELD_NOT_ALLOWED: "CHANNEL_FIELD_NOT_ALLOWED",
  OPERATION_NOT_ALLOWED: "CHANNEL_OPERATION_NOT_ALLOWED",
  BAA_REQUIRED: "CHANNEL_BAA_REQUIRED",
  AUDIT_UNAVAILABLE: "CHANNEL_AUDIT_UNAVAILABLE",
  INVALID_REQUEST: "CHANNEL_INVALID_REQUEST",
} as const;
export type ChannelRefusalCode = (typeof ChannelRefusal)[keyof typeof ChannelRefusal];

const TLS_RANK: Readonly<Record<TlsVersion, number>> = { "TLSv1.2": 12, "TLSv1.3": 13 };
const AUTH_METHODS: ReadonlySet<string> = new Set<ChannelAuthMethod>([
  "request_signature",
  "bearer_token",
  "api_key_header",
]);
const CREDENTIAL_STORAGES: ReadonlySet<string> = new Set<CredentialStorage>([
  "sealed_envelope",
  "secret_manager",
]);
const REPLAY_MODES: ReadonlySet<string> = new Set<ReplayProtection>([
  "vendor_idempotency_key",
  "single_attempt",
]);
const DNS_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const METADATA_HOSTS: ReadonlySet<string> = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "instance-data.ec2.internal",
]);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
/** A fixed operation code: lower-case, never a value from a record. */
export const OPERATION_CODE = /^[a-z][a-z0-9_.-]{0,63}$/;

/** An origin a vendor channel may be approved for: exactly `https://<dns name>`, nothing else. */
export function isApprovableOrigin(origin: string | null): origin is string {
  if (origin === null) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.hostname;
  return (
    url.protocol === "https:" &&
    url.origin === origin &&
    url.port === "" &&
    isIP(host.replace(/^\[|\]$/g, "")) === 0 &&
    DNS_NAME.test(host) &&
    host !== "localhost" &&
    !host.endsWith(".localhost") &&
    !host.endsWith(".internal") &&
    !host.endsWith(".local") &&
    !METADATA_HOSTS.has(host)
  );
}

/** A real calendar date (no 2026-02-31 roll-over) that is not in the future. */
function isPastOrTodayDate(iso: string, now: Date): boolean {
  if (!ISO_DATE.test(iso)) return false;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === iso &&
    iso <= now.toISOString().slice(0, 10)
  );
}

function isQualified(q: ChannelQualification | null): boolean {
  return (
    q !== null &&
    q.evidenceRef.trim() !== "" &&
    q.reviewedBy.trim() !== "" &&
    isPastOrTodayDate(q.reviewedOn, new Date())
  );
}

function tlsRefusal(p: TransmissionSecurityProfile): boolean {
  if (p.tlsMinVersion === "TLSv1.3") return false;
  return !(p.tlsMinVersion === "TLSv1.2" && (p.tls12Exception ?? "").trim() !== "");
}

function pinDecided(pin: CertificatePin | null): boolean {
  if (pin === null) return false;
  return pin.kind === "sha256_der"
    ? SHA256_HEX.test(pin.value)
    : pin.kind === "vendor_unsupported" && pin.statementRef.trim() !== "";
}

function allowlistValid(p: TransmissionSecurityProfile): boolean {
  const names = new Set(p.payloadFieldAllowlist);
  const operations = new Set(p.allowedOperations);
  return (
    names.size > 0 &&
    names.size === p.payloadFieldAllowlist.length &&
    p.payloadFieldAllowlist.every((n) => FIELD_NAME.test(n)) &&
    p.nonPhiFields.every((n) => names.has(n)) &&
    operations.size > 0 &&
    operations.size === p.allowedOperations.length &&
    p.allowedOperations.every((o) => OPERATION_CODE.test(o))
  );
}

/** The allowlisted fields that are PHI: every one not affirmatively cleared in `nonPhiFields`. */
export function phiFieldsOf(p: TransmissionSecurityProfile): readonly string[] {
  const cleared = new Set(p.nonPhiFields);
  return p.payloadFieldAllowlist.filter((n) => !cleared.has(n));
}

/** The static requirements: everything the profile alone must declare. An empty list means qualified on paper. */
export function assessProfile(p: TransmissionSecurityProfile): readonly ChannelRefusalCode[] {
  const out: ChannelRefusalCode[] = [];
  if (!isQualified(p.qualification)) out.push(ChannelRefusal.NOT_QUALIFIED);
  if (!isApprovableOrigin(p.approvedOrigin)) out.push(ChannelRefusal.ORIGIN_NOT_APPROVED);
  if (tlsRefusal(p)) out.push(ChannelRefusal.TLS_FLOOR);
  if (!pinDecided(p.certificatePin)) out.push(ChannelRefusal.CERT_PIN_UNDECIDED);
  if (p.authMethod === null || !AUTH_METHODS.has(p.authMethod))
    out.push(ChannelRefusal.AUTH_METHOD);
  if (p.credentialStorage === null || !CREDENTIAL_STORAGES.has(p.credentialStorage)) {
    out.push(ChannelRefusal.CREDENTIAL_STORAGE);
  }
  if (p.replayProtection === null || !REPLAY_MODES.has(p.replayProtection)) {
    out.push(ChannelRefusal.REPLAY_PROTECTION);
  }
  if (!allowlistValid(p)) out.push(ChannelRefusal.PAYLOAD_ALLOWLIST);
  if (phiFieldsOf(p).length > 0 && (p.baaRegisterId ?? "").trim() === "") {
    out.push(ChannelRefusal.BAA_REQUIRED);
  }
  return out;
}

/** The profile plus the configured destination: what a factory checks before it builds an adapter. */
export function assessBinding(
  p: TransmissionSecurityProfile,
  configuredBaseUrl: string,
): readonly ChannelRefusalCode[] {
  const out = [...assessProfile(p)];
  let origin: string | null = null;
  try {
    const url = new URL(configuredBaseUrl);
    origin = url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    origin = null;
  }
  if (origin === null || origin !== p.approvedOrigin) out.push(ChannelRefusal.ORIGIN_MISMATCH);
  return out;
}

/** The binding plus what the transport declares it enforces: what a send checks, every time. */
export function assessTransport(
  p: TransmissionSecurityProfile,
  configuredBaseUrl: string,
  enforcement: TransportEnforcement | null,
): readonly ChannelRefusalCode[] {
  const out = [...assessBinding(p, configuredBaseUrl)];
  const floor = p.tlsMinVersion === null ? Number.POSITIVE_INFINITY : TLS_RANK[p.tlsMinVersion];
  const declared = enforcement?.tlsMinVersion ?? null;
  // An undeclared, unrecognised (e.g. "TLSv1.1") or too-low version is refused: an unknown value must not compare as "fine".
  if (
    enforcement === null ||
    declared === null ||
    !Object.hasOwn(TLS_RANK, declared) ||
    TLS_RANK[declared] < floor ||
    enforcement.verifyServerCertificate !== true
  ) {
    out.push(ChannelRefusal.TLS_NOT_ENFORCED);
  }
  if (p.certificatePin?.kind === "sha256_der" && enforcement?.certificatePinEnforced !== true) {
    out.push(ChannelRefusal.CERT_PIN_NOT_ENFORCED);
  }
  return out;
}

/** Throws (naming only the refusal codes) unless the profile may be bound to `configuredBaseUrl`. */
export function assertChannelMayBind(
  p: TransmissionSecurityProfile,
  configuredBaseUrl: string,
  prefix: string,
): void {
  const refusals = assessBinding(p, configuredBaseUrl);
  if (refusals.length > 0) {
    throw new Error(`${prefix}; transmission-security contract refused: ${refusals.join(", ")}`);
  }
}
