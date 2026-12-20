// apps/backend/src/bootstrap/plugins/route-rate-limit.ts — WP 2.14 / ADR-0058 P2: a reusable
// PER-ROUTE rate limit, layered on the same `RateLimitStore` the global SD-055 limiter reads
// through (`security.ts`). The global limiter is one org-wide 600/min bucket that FAILS OPEN; this
// is opt-in per route (`{ preHandler: [createRouteRateLimit(...)] }`), keys the authenticated user
// and the org as two independent buckets, and can FAIL CLOSED for routes where the limiter is a
// probing control rather than only an availability one (the M36 global-search oracle).
//
// Nothing is registered by default: a route that does not name this preHandler is untouched.
//
// Key hygiene: keys are `<prefix>:user:<orgId>:<userId>` and `<prefix>:org:<orgId>` (the org is the caller's own, or the target
// a route names through `scopeOf`) — ids only, never
// PHI or query text. Expiry is the store's job (Valkey PEXPIRE on the first hit of a window, see
// `rate-limit-store.ts`), so cardinality is bounded by active callers per window and no
// application clock participates in the window (clock skew between replicas is irrelevant).
import { DegradedError, RateLimitedError, UnauthorizedError } from "@chartwarden/types";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { RateLimitStore } from "./rate-limit-store";

export interface RouteRateLimit {
  readonly perUser: number;
  readonly perOrg: number;
  readonly windowMs: number;
  /** `closed`: a store outage refuses with 503 (never silently allows). `open`: allow and log. */
  readonly failMode: "closed" | "open";
}

/** ADR-0058 P2 (Decided 2026-10-13): 30/min/user (one query per 2 s), 300/min/org, fail-closed. */
export const GLOBAL_SEARCH_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 30,
  perOrg: 300,
  windowMs: 60_000,
  failMode: "closed",
};

/** M14 `POST /idg/meetings/:id/packets/build`: an availability control (a build is heavy), so fail-open. */
export const M14_PACKET_BUILD_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 10,
  perOrg: 60,
  windowMs: 60_000,
  failMode: "open",
};

/** M36 `GET /messaging/analytics/response` (ADR-0092): a modest cap, 12/min/user and 60/min/org. Fail-open: it is not the privacy control (see D6). */
export const ANALYTICS_RESPONSE_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 12,
  perOrg: 60,
  windowMs: 60_000,
  failMode: "open",
};

/** M25 `GET /medical-review/report` (a live aggregate over six tables): 12/min/user and 60/min/org. Fail-open: an availability control. */
export const MEDICAL_REVIEW_REPORT_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 12,
  perOrg: 60,
  windowMs: 60_000,
  failMode: "open",
};

/** M23 `POST /tenant/clearinghouse/verify` (a vendor call per request): 6/min/user and 30/min/org. Fail-open: an availability control. */
export const CLEARINGHOUSE_VERIFY_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 6,
  perOrg: 30,
  windowMs: 60_000,
  failMode: "open",
};

/** S3 staging permits one user/org submission request per 10 minutes; M23's durable attempt guard caps the campaign claim at one POST. */
export const STEDI_TEST_STAGING_SUBMIT_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 1,
  perOrg: 1,
  windowMs: 600_000,
  failMode: "closed",
};

/**
 * M23 `PUT /tenant/clearinghouse`: 10/min/user and 30/min/org. Its 409 CLEARINGHOUSE_ACCOUNT_IN_USE tells a caller that a key is held
 * elsewhere, so the cap bounds that as an oracle (security review of migration 1434, LOW-2). Fail-CLOSED (security review of cfd943e82,
 * L5): with the limiter's store down the oracle would be unbounded, so the PUT answers a typed 503 (DEGRADED) instead.
 */
export const CLEARINGHOUSE_PUT_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 10,
  perOrg: 30,
  windowMs: 60_000,
  failMode: "closed",
};

/**
 * M34 `POST /tenant/help-requests` (a member asks ChartWarden for help during onboarding): 3 an hour per member and 10 an hour per
 * organization. A request pages operators and one live request per tenant account is already the rule, so the cap only bounds a
 * member (or an account) that keeps retrying. Fail-CLOSED: with the limiter's store down a flood of operator alerts would be
 * unbounded, so the route answers a typed 503 (DEGRADED) instead.
 */
export const HELP_REQUEST_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 3,
  perOrg: 10,
  windowMs: 3_600_000,
  failMode: "closed",
};

/**
 * M23 `POST /tenant/billing/mac-credentials/:providerEntityId/test` (the portal-health probe available to a
 * not-yet-live organization): 6/min/user and 30/min/org. Fail-closed so an unavailable limiter cannot expose an
 * unmetered gateway call.
 */
export const MAC_CREDENTIAL_TEST_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 6,
  perOrg: 30,
  windowMs: 60_000,
  failMode: "closed",
};

/** M12 `POST /tenant/dosespot/verify` and the platform copy (a vendor token mint per request): 6/min/user and 30/min/org. Fail-open: an availability control. */
export const DOSESPOT_VERIFY_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 6,
  perOrg: 30,
  windowMs: 60_000,
  failMode: "open",
};

/**
 * M34 `POST /platform/tenants/:orgSlug/clearinghouse/baa/revoke`: a kill switch that takes one tenant's claims, notices and response pulls
 * out of service. Counted per OPERATOR ACROSS tenants (the route names no `scopeOf`, so the bucket is the operator in the platform org:
 * one session or one compromised operator cannot revoke every tenant) and per platform in total. 10 per operator and 20 in all per ten
 * minutes: enough for a vendor ending many agreements at once, not for a sweep. Fail-OPEN: a stop that cannot fire while the limiter's
 * store is down is the worse failure, and every revoke still writes its audit row and raises the tenant's alert and the ops notice.
 */
export const CLEARINGHOUSE_REVOKE_BAA_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 10,
  perOrg: 20,
  windowMs: 10 * 60_000,
  failMode: "open",
};

/**
 * M10 `POST /admissions/:admissionId/hope/sfv` (a signed RFA-04 completion): 10/min/user and 100/min/org. A refused, unbound
 * completion (a probe for another admission's SFV) writes an immutable `hope.sfv_completion_denied` audit row per request, and
 * fresh Idempotency-Keys defeat the replay cache, so this caps how many such rows one caseload clinician can add: at most 10 a
 * minute, where a clinician signing a clinical form completes a handful an hour (a retry after a validation 422 still counts and
 * is nowhere near 10 a minute). 100/min/org leaves room for every clinician of a large agency finishing visits together.
 * Fail-OPEN: an availability control, a signature must not be refused because the limiter's store is down.
 */
export const HOPE_SFV_COMPLETION_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 10,
  perOrg: 100,
  windowMs: 60_000,
  failMode: "open",
};

/**
 * M10 `POST /hope/assessments/:id/sign`, the per-USER bucket (CW-AC-46 follow-up): 10/min/user across every record and 100/min/org. A refused
 * signature (a licence refusal writes an immutable compliance-retention `m10.signature.licence_refused` row; a refusal of any kind costs a
 * licence read, a row lock and a readiness evaluation) and fresh Idempotency-Keys defeat the replay cache, so a stolen or scripted session could
 * add one per request. This caps it at 10 a minute (600 an hour) per signer wherever they aim it, where a clinician signs a handful of
 * records an hour (a retry after a not-ready 422 or a stale-version 409 still counts and is nowhere near 10 a minute). 100/min/org leaves
 * room for every clinician of a large agency signing together at the end of a shift. The per-RECORD bucket is
 * {@link HOPE_SIGN_RECORD_ROUTE_RATE_LIMIT}. Fail-OPEN, like the SFV completion route: an availability control; a signature must not be refused
 * because the limiter's store is down.
 */
export const HOPE_SIGN_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 10,
  perOrg: 100,
  windowMs: 60_000,
  failMode: "open",
};

/**
 * M10 `POST /hope/assessments/:id/sign`, the per-RECORD buckets (the same route as {@link HOPE_SIGN_ROUTE_RATE_LIMIT}, counted under the
 * record id through `scopeOf`): `perUser` is one signer on one record (5/min: a retry or two after a refusal, not a loop) and `perOrg` is
 * everyone on that record (20/min: a record has one signer; a second clinician or an assistant retrying it is the exception). Together with
 * the per-user bucket this bounds both a session sweeping many records and many sessions on one. Fail-OPEN for the same reason.
 */
export const HOPE_SIGN_RECORD_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 5,
  perOrg: 20,
  windowMs: 60_000,
  failMode: "open",
};

/**
 * M8 `POST /encounters/closure-overrides` and `POST /encounters/closure-overrides/:overrideId/revoke` (ADR-0113 D7), ONE bucket for both:
 * 10/min/user and 100/min/org. A refused grant (the grantor's own block) or refused revoke (outside the revoker's scope) writes an immutable
 * compliance-retention `m8.encounter.closure_override_denied` audit row per request, and fresh Idempotency-Keys defeat the replay cache,
 * so this caps how many such rows one supervisor can add: at most 10 a minute, where a supervisor lifts a handful of blocks an hour (a
 * retry after a validation 422 still counts and is nowhere near 10 a minute). 100/min/org leaves room for every supervisor of a large
 * agency lifting blocks at the start of a shift. Fail-OPEN: an availability control; lifting a block that stops a clinician from seeing
 * patients must not be refused because the limiter's store is down (the grant still needs a fresh step-up and writes its own audit event).
 */
export const CLOSURE_OVERRIDE_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 10,
  perOrg: 100,
  windowMs: 60_000,
  failMode: "open",
};

/**
 * M8 `PUT /encounters/:encounterId/idg-action-item` (ADR-0114 S5b): 10/min/user and 100/min/org. A refused link (an item the viewer is not handed, or the
 * re-link cap) writes an immutable compliance-retention `m8.encounter.idg_follow_up_link_refused` audit row per request, and the route had only the
 * org-wide tier, so one author looping random ids could add about 36,000 permanent rows an hour. This caps it at 10 a minute (600 an hour) per author, where a
 * clinician choosing which action item a visit follows up makes a handful of changes in a visit (a retry after a refusal still counts and is nowhere near
 * 10 a minute). 100/min/org leaves room for every clinician of a large agency documenting follow-ups together. Counted on every request that reaches the
 * handler (a link, a clear, a refused link) after the permission, caseload and author checks, so a caller those refuse never spends it. Fail-OPEN: an
 * availability control; a clear must not be refused because the limiter's store is down.
 */
export const IDG_FOLLOW_UP_LINK_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 10,
  perOrg: 100,
  windowMs: 60_000,
  failMode: "open",
};

/** M36 WP 6.8 (ADR-0097): the acknowledge-required broadcast routes, 20/min/user and 200/min/org. Fail-open: an availability control. */
export const ACK_BROADCAST_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 20,
  perOrg: 200,
  windowMs: 60_000,
  failMode: "open",
};

/** M36 ADR-0106 (PROPOSED): the emergency message routes (the alarm screen polls its own list), 60/min/user and 600/min/org. Fail-open: an availability control; an acknowledgment must never be refused by the limiter itself. */
export const EMERGENCY_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 60,
  perOrg: 600,
  windowMs: 60_000,
  failMode: "open",
};

/** M36 ADR-0082 `GET /messaging/channels/:id/afterhours-triage` (a card polls it): 60/min/user and 600/min/org. Fail-open: an availability control. */
export const AFTERHOURS_TRIAGE_LINES_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 60,
  perOrg: 600,
  windowMs: 60_000,
  failMode: "open",
};

/** M36 WP 6.5 (ADR-0095): the AI summary / draft / outcome routes, 30/min/user and 300/min/org. Fail-open: an availability control; the per-user, per-channel hourly quotas in the service are the cost and disclosure controls and fail CLOSED. */
export const AI_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 30,
  perOrg: 300,
  windowMs: 60_000,
  failMode: "open",
};

/** M36 WP 6.9 (ADR-0098): the death-board routes (a list scans up to 100 boards), 30/min/user and 300/min/org. Fail-open: an availability control. */
export const DEATH_BOARD_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 30,
  perOrg: 300,
  windowMs: 60_000,
  failMode: "open",
};

/**
 * M34 `GET /platform/tenant-slugs/:slug/availability` (the New tenant form's live check): 30/min/user (one probe per 2 s) and
 * 300/min/org. Each probe is an audited platform-context read, so the cap bounds audit rows as well as database reads.
 * Fail-open: an availability control. It reveals only whether a name is taken to a caller who already holds
 * `tenant.read_platform` and can list tenants, so it is not a probing oracle (contrast the M36 search limiter).
 */
export const TENANT_SLUG_AVAILABILITY_ROUTE_RATE_LIMIT: RouteRateLimit = {
  perUser: 30,
  perOrg: 300,
  windowMs: 60_000,
  failMode: "open",
};

export interface RouteRateLimitOptions {
  readonly store: RateLimitStore;
  readonly limit: RouteRateLimit;
  /** Domain-separates this route's buckets from every other limiter's, e.g. `search`. */
  readonly keyPrefix: string;
  /** Called (with the error) when the store throws, in either fail mode. */
  readonly onStoreError?: (err: unknown) => void;
  /**
   * The id the org dimension is counted under; absent, or returning nothing, it is the caller's own organization. A platform
   * operator acts ON a tenant, and every operator belongs to the one platform org, so counting under the caller's org would pool
   * every tenant's budget (and every operator's) into a single bucket: such a route names the TARGET tenant here. Ids only.
   */
  readonly scopeOf?: (request: FastifyRequest) => string | undefined;
}

/** A scope taken from a URL: bounded and lower-cased so a probing caller cannot grow the key space without limit. */
const MAX_SCOPE_LENGTH = 100;

class StoreUnavailable extends Error {}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`route rate limit: ${name} must be a positive integer, got ${value}`);
  }
}

export function createRouteRateLimit(
  opts: RouteRateLimitOptions,
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  const { store, limit, keyPrefix } = opts;
  assertPositiveInteger("perUser", limit.perUser);
  assertPositiveInteger("perOrg", limit.perOrg);
  assertPositiveInteger("windowMs", limit.windowMs);
  if (!keyPrefix) throw new Error("route rate limit: keyPrefix must be non-empty");
  if (limit.failMode !== "open" && limit.failMode !== "closed") {
    throw new Error(`route rate limit: failMode must be "open" or "closed"`);
  }
  const retryAfter = String(Math.ceil(limit.windowMs / 1000));

  async function count(key: string): Promise<number> {
    let n: number;
    try {
      n = await store.increment(key, limit.windowMs);
    } catch (err) {
      throw new StoreUnavailable("store threw", { cause: err });
    }
    if (!Number.isInteger(n) || n < 1)
      throw new StoreUnavailable("store returned a non-numeric count");
    return n;
  }

  return async (request, reply) => {
    const orgId = request.context?.organizationId;
    const userId = request.context?.userId;
    // Out of scope for unauthenticated callers: refuse rather than leave the route unlimited.
    if (!orgId || !userId) throw new UnauthorizedError();
    const scope = opts.scopeOf?.(request)?.toLowerCase().slice(0, MAX_SCOPE_LENGTH) || orgId;

    try {
      // User first: a request refused for the user cap must not drain the shared org budget.
      const userCount = await count(`${keyPrefix}:user:${scope}:${userId}`);
      if (userCount > limit.perUser) return refuse(reply, retryAfter);
      const orgCount = await count(`${keyPrefix}:org:${scope}`);
      if (orgCount > limit.perOrg) return refuse(reply, retryAfter);
    } catch (err) {
      if (!(err instanceof StoreUnavailable)) throw err;
      opts.onStoreError?.(err.cause ?? err);
      request.log.warn(
        { err: err.cause ?? err, keyPrefix, failMode: limit.failMode },
        "route rate-limit store unavailable",
      );
      if (limit.failMode === "open") return;
      throw new DegradedError("rate-limit", "temporarily unavailable");
    }
  };
}

/**
 * Several route limiters as ONE preHandler, run in the order given: the first to refuse ends the chain, so a request one bucket
 * refused never spends a later bucket (the same rule `createRouteRateLimit` applies between its user and org counts). A route that
 * is limited along two axes (per signer, per record) names this once instead of listing each limiter in its `preHandler`.
 */
export function allRouteRateLimits(
  ...limiters: ReadonlyArray<(request: FastifyRequest, reply: FastifyReply) => Promise<void>>
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  return async (request, reply) => {
    for (const limiter of limiters) await limiter(request, reply);
  };
}

function refuse(reply: FastifyReply, retryAfter: string): never {
  // ponytail: fixed window, so up to 2x the cap can land across a window boundary; sliding window if that matters.
  // Fixed-window store exposes no remaining TTL: the full window is an honest upper bound.
  reply.header("Retry-After", retryAfter);
  throw new RateLimitedError();
}
