// apps/backend/src/bootstrap/plugins/endpoint-verification-rate-limit.ts - bounds the verification codes (sms / email) M36 sends to a
// target the caller names. Importer: apps/backend/src/index.ts, which wraps the real sender with `limitVerificationSends`.
//
// A target must be ONE plain address or number (anything else is a 422 before any bucket is touched), then four fixed-window
// buckets on the shared RateLimitStore are checked before anything is sent, in this order:
//   - a cap per user per hour, so one account cannot spend the organisation's budget;
//   - a cap per organisation per hour;
//   - a cooldown per (organisation, target): one code per target per minute;
//   - a cap per (organisation, target) per hour.
// The user and organisation caps come first, so a send over the caller's own budget is refused before it counts against the target.
// The counters belong to the target (a hash of it, never the address or number), not to an endpoint row, so deleting an
// endpoint and registering it again does not reset them. Every bucket FAILS CLOSED (a store outage is a 503, never an unlimited
// send), and a refused request still pays: a repeat counts again. PROVISIONAL numbers, pending the clinical lead.
import { createHash } from "node:crypto";
import { DegradedError, RateLimitedError, ValidationError } from "@chartwarden/types";
import { type RateLimitStore, createBudgetedRateLimiter } from "./rate-limit-store";

export const ENDPOINT_VERIFY_KEY_PREFIX = "m36-endpoint-verify";

const HOUR_MS = 60 * 60_000;
export const ENDPOINT_VERIFY_LIMITS = {
  targetCooldown: { limit: 1, windowMs: 60_000 },
  perTarget: { limit: 3, windowMs: HOUR_MS },
  perUser: { limit: 10, windowMs: HOUR_MS },
  perOrg: { limit: 200, windowMs: HOUR_MS },
} as const;

/** The caller a send is made for; the limiter needs it to scope the budgets. */
export interface VerificationSendCaller {
  readonly organizationId: string;
  readonly userId: string;
}

/** Ten digits are a US number (the platform's default region); the country code is added so spellings of one number agree. */
const US_NATIONAL_DIGITS = 10;
/** E.164 allows at most 15 digits; fewer than ten cannot be a dialable number here. */
const MIN_PHONE_DIGITS = 10;
const MAX_PHONE_DIGITS = 15;
const MAX_EMAIL_LENGTH = 254;
/** One address: no whitespace, angle brackets, commas, semicolons, quotes, parentheses, brackets or backslashes, a single `@`. */
const PLAIN_EMAIL = /^[^\s@<>,;"()[\]\\]+@[^\s@<>,;"()[\]\\]+$/;
/** A number as people write it: digits with an optional leading `+` and the usual separators, nothing else. */
const PLAIN_PHONE = /^\+?[\d\s().-]+$/;

/** True when `target` is one plain address (email) or one number (sms) and nothing the sender could read as several. */
export function isPlainVerificationTarget(channel: string, target: string): boolean {
  const trimmed = target.trim();
  if (channel === "email") return trimmed.length <= MAX_EMAIL_LENGTH && PLAIN_EMAIL.test(trimmed);
  if (channel !== "sms") return true;
  const digits = trimmed.replace(/\D/g, "").length;
  return PLAIN_PHONE.test(trimmed) && digits >= MIN_PHONE_DIGITS && digits <= MAX_PHONE_DIGITS;
}

/**
 * The form of a target that two spellings of the same mailbox or number share. An email is lowercased and loses a `+tag` and a
 * trailing dot on the domain; a number is reduced to its digits.
 * ponytail: dots in a Gmail-style local part are not folded; the per-user and per-organisation caps bound that. Add if abused.
 */
export function normalizeVerificationTarget(channel: string, target: string): string {
  const trimmed = target.trim();
  if (channel === "email") {
    const at = trimmed.lastIndexOf("@");
    if (at < 1) return trimmed.toLowerCase();
    const local = trimmed.slice(0, at);
    const base = local.split("+")[0] || local;
    return `${base}${trimmed.slice(at)}`.replace(/\.$/, "").toLowerCase();
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits === "") return trimmed.toLowerCase();
  return digits.length === US_NATIONAL_DIGITS ? `1${digits}` : digits;
}

/**
 * Wrap a verification sender so each send first passes the four buckets. Throws `RateLimitedError` (429, with `Retry-After`) when
 * one is spent, `DegradedError` (503) when the store cannot answer; in both cases nothing is sent.
 */
export function limitVerificationSends<S extends { channel: string; target: string }>(
  send: (input: S) => Promise<void>,
  store: RateLimitStore,
  opts: { readonly onStoreError?: (err: unknown) => void } = {},
): (input: S & VerificationSendCaller) => Promise<void> {
  const bucket = (name: keyof typeof ENDPOINT_VERIFY_LIMITS) =>
    createBudgetedRateLimiter(store, {
      ...ENDPOINT_VERIFY_LIMITS[name],
      keyPrefix: `${ENDPOINT_VERIFY_KEY_PREFIX}:${name}`,
      failClosed: true,
      ...(opts.onStoreError ? { onStoreError: opts.onStoreError } : {}),
    });
  const targetCooldown = bucket("targetCooldown");
  const perTarget = bucket("perTarget");
  const perUser = bucket("perUser");
  const perOrg = bucket("perOrg");

  return async (input) => {
    if (!isPlainVerificationTarget(input.channel, input.target)) {
      const message = "target must be a single email address or phone number";
      throw new ValidationError("request validation failed", [
        { field: "target", code: "INVALID", message },
      ]);
    }
    const targetHash = createHash("sha256")
      .update(`${input.channel}:${normalizeVerificationTarget(input.channel, input.target)}`)
      .digest("hex");
    const targetKey = `${input.organizationId}:${targetHash}`;
    const checks = [
      [perUser, `${input.organizationId}:${input.userId}`],
      [perOrg, input.organizationId],
      [targetCooldown, targetKey],
      [perTarget, targetKey],
    ] as const;
    for (const [limiter, key] of checks) {
      const verdict = await limiter.consume(key);
      if (verdict.storeError) throw new DegradedError("rate-limit", "temporarily unavailable");
      if (!verdict.allowed) {
        throw new RateLimitedError(
          "Too many verification codes requested; try again later",
          verdict.retryAfterSeconds,
        );
      }
    }
    await send(input);
  };
}
