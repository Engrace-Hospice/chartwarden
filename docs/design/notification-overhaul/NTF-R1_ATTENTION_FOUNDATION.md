# NTF-R1 — Attention management foundation

## Baseline and scope

Implemented on `develop`, starting at `aff1c18aaeec04e1a989e57bfeda2a0b95c90ab1`.

M36 already owns alert persistence, recipient and channel delivery rows, per-user read receipts,
payload sanitization, alert-rule floors, and the legacy inbox/read routes. The `alert` row has a
technical UUID, event type, severity, sanitized-at-read payload, technical correlation ID, outcome,
and creation timestamp. It has no business subject or episode columns. `alert_receipt` is one row per
alert and user; delivery is one row per alert, recipient, and channel.

The IPU RN alert producer supplies `unitId` and `hourStartAt`; M36 correlates by those values, so
the technical alert is per unit and hour. It does not supply an episode ID. A resolve/recur boundary
cannot be inferred safely from its message, severity, or time. Therefore no production event family
is qualified for semantic grouping in R1. The test-only grouping policy uses synthetic identifiers.
The NTF-R0 audit in `docs/audits/notification-overhaul/` remains a partial audit, not a qualification
source for every alert family.

## Identity and policy model

`packages/messaging/src/attention/attention-policy.ts` defines the business semantics, lifecycle,
read, priority, acknowledgment, action ownership, and safety dimensions independently. The registry
rejects duplicate event policies and refuses policies that group protected workflows or lack a
recipient scope and snapshot read rule.

Technical event IDs remain the M36 alert IDs. Delivery identity and channel status remain in M36's
delivery rows. Business subject and episode identities are optional adapter inputs and are never
derived from display text. Individual presentation IDs remain alert IDs. A future grouped policy
must supply a stable, keyed opaque ID function; group IDs do not authorize history access.

The production registry is empty. Every event therefore receives an explicit conservative default:
individual presentation, per-occurrence read state, unavailable lifecycle, unknown acknowledgment,
and unassigned priority. Severity stays separate. Neither `critical` nor `systemLocked` implies an
acknowledgment requirement or a business lifecycle. System-locked event types are individually
presented even if a test or future registry mistakenly proposes grouping.

## Projection, pagination, and history

`packages/messaging/src/attention/attention-projection.ts` accepts a minimal, already authorized
recipient-scoped source set. Qualified groups use event family, organization, recipient, source,
subject, episode, and authorization scope. Missing or malformed identity and opaque-ID failures
fall back to individual events. It computes occurrence and unread-occurrence counts, severity, first
and last occurrence times, and bounded group history before presentation pagination. The history
helper only sees group membership from that authorized projection and must be called after each
history request is independently authorized. `captureAttentionReadSnapshot` freezes the current
recipient's event IDs; applying the snapshot changes only those receipts, so an event arriving
afterward with the same group identity stays unread. The existing M36 read routes remain the
production mutation path while all production items are individual.

The additive `GET /api/v1/attention` endpoint currently keyset-pages authorized alerts before
projection because the production registry has no grouped family. Its query is bounded to the
requested page plus one, ordered by `created_at DESC, id DESC`, and uses the repository's signed
organization-bound cursor. It retains PostgreSQL's timestamp text (including microseconds) in the
cursor rather than rounding through JavaScript `Date`. If a production group policy is added, its
source query must group before this page boundary and use a stable snapshot/watermark; enabling a
policy in the pure registry alone does not activate grouping in this SQL endpoint.

The endpoint preserves the M36 in-app delivery settlement rule. The legacy `/api/v1/alerts/inbox`,
`POST /api/v1/alerts/:id/read`, and `POST /api/v1/alerts/read-all` contracts remain available and
unchanged. Reads only insert the current user's receipt; they do not alter domain state, task state,
acknowledgment, escalation, or restrictions. Group-read mutation and a production group-history route
remain deferred until a real family can be qualified and queried safely.

## Counters and API

`GET /api/v1/attention/counters` counts distinct unread alerts delivered to the authenticated user
inside the current organization, independently of page size. Because every current item is
individual, unread presentation items and unread occurrences have the same authoritative value.
Active persistent conditions, active critical conditions, outstanding acknowledgments, and
actionable work return `{ status: "unsupported", value: null, reason: "no_qualified_source" }`;
they are not reported as zero. Counters are computed from the authorized recipient rows and receipt
state, not from a client page.

Both endpoints require the existing `messaging.read` or `alert.inbox.self` permission, run under M36
organization/user scope, and are audited as alert-list reads. No alert payload is included; summary
and internal deep link use the existing presentation sanitizer. The API and generated client schema
are additive; legacy response shapes and push contracts are unchanged.

## Persistence, safety, and performance

No table, index, or migration was added. Existing alert, delivery, and receipt records suffice for
individual projection and authoritative unread counts. Group identities are not persisted or
backfilled. Historical alerts keep their original IDs, timestamps, severity, and correlation IDs.

The attention list selects at most `limit + 1` distinct authorized alert rows, then reads delivery
status only for those IDs. The counter query uses `COUNT(DISTINCT alert.id)` with recipient and
organization predicates. There is no full-history in-memory scan in the production endpoints.
Synthetic projector tests cover 48 and 168 events, independent groups, equal text, tenant/recipient/
subject/episode/scope separation, malformed identity, protected events, pagination, and bounded
history. These fixtures are not production performance measurements.

No routing, delivery planning, reminder cadence, technical correlation, emergency escalation,
acknowledgment, quiet-hours bypass, or clinical gate was changed. The existing system-lock set is
consulted through `isSystemLockedEventType`. The M37 coverage grid remains the restriction source;
R1 does not change its freshness checks or infer recovery from read state.

## Qualification and extension points

No production policy is explicitly qualified. The synthetic `synthetic.coverage.repeat` policy
demonstrates the contract only. Unknown and all currently unqualified events remain individual.
Persistent-condition counters and source-owned lifecycle values remain unsupported until an
authoritative domain adapter exists. M37 episode identity, recovery/recurrence, reminder renewal,
group read transactions, and snapshot-safe grouped SQL are NTF-R2 work. Smart Work Inbox source
availability remains NTF-R4 work.

## Verification

- `bunx vitest run apps/backend/__tests__/messaging-routes.test.ts packages/messaging/src/attention/attention-projection.test.ts` — passed, 86 tests across both files.
- `bun run typecheck` — passed, including all 13 project build batches, nine test typecheck shards, and the DOM test typecheck.
- `bun run arch:fitness` — 56 of 57 gates passed. The only failure was `arch:docling-lock`: its required `uv` executable is absent from `PATH`. Tenancy, audit exceptions, OpenAPI coverage, injection coverage, release gate, and all other architecture gates passed.
- `bunx biome check <changed TypeScript files>` — passed with no errors; it reports six existing unused-import/variable warnings in the M36 service, in-memory store, and OpenAPI enrichment file.
- `bun run openapi:check`, `bun run client:check`, `git diff --check` — passed. The OpenAPI, implementation-status, and inject-coverage reports were regenerated for the two new M36 routes.
- `bun run harness:phi-scan --staged` — passed; all 21 staged text files scanned clean.
- Full `bun run test` and live suites were not run: the repository Vitest configuration includes live database suites, and this task used no isolated private Postgres container. The focused route tests use the in-memory service.
- No live database, real patient data, or external notification transport was used.
