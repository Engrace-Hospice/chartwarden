import { createHash, createHmac, hkdfSync } from "node:crypto";
import { openEnvelope, sealEnvelope } from "@chartwarden/shared";

export const CLAIM_PREVIEW_TOKEN_TTL_MS = 10 * 60 * 1000;
const TOKEN_VERSION = 1 as const;
/** `v2.<base64url of the shared seal envelope>`. The earlier `v1.` dotted token is refused (the caller answers CLAIM_PREVIEW_STALE). */
const TOKEN_PREFIX = "v2.";
const TOKEN_PURPOSE = "m23.claim-preview-token";
const MAX_TOKEN_CHARS = 4096;

export function notApplicableClaimRouteFingerprint(
  organizationId: string,
  providerEntityId: string,
): string {
  return createHash("sha256")
    .update(`m23-route:not-applicable:v1:${organizationId}:${providerEntityId}`)
    .digest("hex");
}

export interface ClaimPreviewScope {
  readonly organizationId: string;
  readonly claimId: string;
  readonly providerEntityId: string;
  readonly actorUserId: string;
  readonly claimVersion: number;
  /** The exact current validation run reviewed by the operator; optional only for legacy non-staging callers. */
  readonly validationRunId?: string | null;
  readonly sourceFingerprint: string;
  readonly routeFingerprint: string;
  readonly accountReference: string;
  readonly usage: "test" | "production";
  /** Tenant routing revision sealed into the preview; absent only for pre-binding legacy tokens. */
  readonly clearinghouseVendor?: "claimmd" | "stedi";
  readonly clearinghouseConfigId?: string | null;
  readonly clearinghouseConfigVersion?: number | null;
  readonly clearinghouseCredentialFingerprint?: string | null;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly version: typeof TOKEN_VERSION;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("preview fingerprint contains a non-finite number");
    return JSON.stringify(value);
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  throw new Error("preview fingerprint contains an unsupported value");
}

function tokenKey(key: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(key, "utf8"),
      Buffer.from("chartwarden-m23-preview-v1"),
      Buffer.from("confirmation-token-aes-256-gcm"),
      32,
    ),
  );
}

/** HMAC the final mapped business input before envelope allocation. Sensitive values never leave this function. */
export function fingerprintClaim837iBusinessInput(
  input: Readonly<Record<string, unknown>>,
  key: string,
  binding: Readonly<Record<string, unknown>>,
): string {
  if (key.length < 32) throw new Error("claim preview integrity key is unavailable");
  const { envelope: _envelope, ...business } = input;
  const claim = business.claim;
  const claimWithoutControl =
    claim && typeof claim === "object"
      ? Object.fromEntries(
          Object.entries(claim as Record<string, unknown>).filter(
            ([name]) => name !== "controlNumber",
          ),
        )
      : claim;
  const payload = canonical({
    schema: "m23-837i-business-v1",
    binding,
    business: { ...business, claim: claimWithoutControl },
  });
  return createHmac("sha256", key)
    .update("chartwarden:m23:claim-preview:fingerprint:v1\0")
    .update(payload)
    .digest("hex");
}

/** The facts the verifier already knows, authenticated with the sealed scope: a token opens only for this claim, provider, actor and tenant. */
function tokenContext(
  expected: Pick<
    ClaimPreviewScope,
    "organizationId" | "claimId" | "providerEntityId" | "actorUserId"
  >,
) {
  return {
    purpose: TOKEN_PURPOSE,
    fields: {
      organizationId: expected.organizationId,
      claimId: expected.claimId,
      providerEntityId: expected.providerEntityId,
      actorUserId: expected.actorUserId,
    },
  } as const;
}

export function issueClaimPreviewToken(
  input: Omit<ClaimPreviewScope, "version">,
  key: string,
): string {
  if (key.length < 32) throw new Error("claim preview integrity key is unavailable");
  const envelope = sealEnvelope(
    tokenKey(key),
    Buffer.from(
      JSON.stringify({ ...input, version: TOKEN_VERSION } satisfies ClaimPreviewScope),
      "utf8",
    ),
    tokenContext(input),
  );
  return `${TOKEN_PREFIX}${envelope.toString("base64url")}`;
}

export function verifyClaimPreviewToken(
  token: string,
  key: string,
  expected: Pick<
    ClaimPreviewScope,
    "organizationId" | "claimId" | "providerEntityId" | "actorUserId"
  >,
  now = Date.now(),
): ClaimPreviewScope | null {
  if (key.length < 32 || token.length > MAX_TOKEN_CHARS || !token.startsWith(TOKEN_PREFIX))
    return null;
  try {
    const opened = openEnvelope(
      tokenKey(key),
      Buffer.from(token.slice(TOKEN_PREFIX.length), "base64url"),
      tokenContext(expected),
    );
    const plaintext = opened.toString("utf8");
    opened.fill(0);
    const value = JSON.parse(plaintext) as ClaimPreviewScope;
    if (
      value.version !== TOKEN_VERSION ||
      value.issuedAt > now ||
      value.expiresAt <= now ||
      value.expiresAt - value.issuedAt > CLAIM_PREVIEW_TOKEN_TTL_MS
    )
      return null;
    if (
      value.organizationId !== expected.organizationId ||
      value.claimId !== expected.claimId ||
      value.providerEntityId !== expected.providerEntityId ||
      value.actorUserId !== expected.actorUserId
    )
      return null;
    if (
      !/^[0-9a-f]{64}$/.test(value.sourceFingerprint) ||
      !/^[0-9a-f]{64}$/.test(value.routeFingerprint) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(value.accountReference) ||
      !Number.isInteger(value.claimVersion) ||
      (value.validationRunId !== undefined &&
        value.validationRunId !== null &&
        !/^[0-9a-f-]{36}$/i.test(value.validationRunId))
    )
      return null;
    if (
      value.clearinghouseVendor !== undefined &&
      ((value.clearinghouseVendor !== "claimmd" && value.clearinghouseVendor !== "stedi") ||
        (value.clearinghouseConfigId === null) !== (value.clearinghouseConfigVersion === null) ||
        (value.clearinghouseConfigId === null) !==
          (value.clearinghouseCredentialFingerprint === null) ||
        (value.clearinghouseConfigId !== null &&
          (!/^[0-9a-f-]{36}$/i.test(value.clearinghouseConfigId ?? "") ||
            !Number.isInteger(value.clearinghouseConfigVersion) ||
            !/^[0-9a-f]{64}$/.test(value.clearinghouseCredentialFingerprint ?? ""))))
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

/** Decide the worker fail-closed case. Claim.MD requires a snapshot even for pre-upgrade queued work. */
export function reviewedClaimSourceIsStale(
  reviewed: string | null,
  current: string | null,
  requireReviewedIdentity: boolean,
): boolean {
  if (reviewed === null) return requireReviewedIdentity;
  return current === null || current !== reviewed;
}
