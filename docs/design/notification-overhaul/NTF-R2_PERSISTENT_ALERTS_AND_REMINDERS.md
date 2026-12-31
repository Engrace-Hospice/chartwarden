# NTF-R2 — Persistent alerts and reminder management

## Status

**NTF_R2_IMPLEMENTATION_PARTIAL.** The RN uncovered family now has M37-owned observed episode identity and M36 grouped list/history/read APIs, qualified on an isolated PostgreSQL instance. No additional alert family is enabled. Active-condition counters are explicitly unsupported because there is no approved coverage-data freshness policy, and M36 does not yet project M37 recovery as resolved history state.

## A. Baseline and Git

- Initial branch: `develop`.
- Initial HEAD: `5afcf4eda5c703c2b54c4c25fe45a26af0dbd029` (NTF-R1 present; two local commits ahead of `origin/develop`).
- Working tree was clean before this lot.
- Work remains local on `develop`; no remote publication was performed.

## B. Architecture and persistence

NTF-R1 policy/projection contracts remain the presentation foundation. M37 owns the source episode ledger in `ipu_rn_coverage_episode`; M36 stores no independent resolution state. The ledger records a random episode UUID, organization and unit, first and latest observed timestamps, latest verification timestamp, and coverage-grid resolution evidence. A partial unique index allows only one unresolved observed episode per unit.

The five-minute watchdog updates that episode in the same organization transaction as the rebuilt coverage grid and outbox event. A separate `ipu_rn_coverage_watchdog_state` row stores each unit's latest accepted observation time, including covered observations when no episode exists. This watermark rejects delayed older ticks before they can open or close an episode. A covered current-hour grid closes an open episode; a later uncovered observation opens a new UUID. Both tables are presentation/history metadata only. M37's coverage grid remains the clinical restriction source.

The ledger records transitions observed by successful watchdog runs. It cannot reconstruct a short recovery and recurrence that happened entirely between observations.

## C. Qualified production families

| Event family | Group identity | Lifecycle owner | Resolution | Verification |
|---|---|---|---|---|
| `m37.shift.rn_uncovered` | Organization + unit + M37 episode UUID, scoped to alerts routed to the requesting user | M37 coverage watchdog/grid | A rebuilt current-hour grid positively observes coverage | 14 M37 live PostgreSQL tests and 11 M36 live PostgreSQL tests passed on the isolated test database; 48/168-occurrence scale remains synthetic |

`m37.shift.coverage_gap_projected` remains an individual future-risk notification. Equipment, bed-cleaning, restraint, MAC, DoseSpot, external-feed, and other families remain individual. The bounded source review found concrete blockers to safely pairing their current alerts: M37 equipment due/overdue emissions are day-based and M36 has no source-owned completion projection; bed-cleaning reminders carry a dirty-since cycle but M36 has no verified ready-state projection; and M12 DoseSpot's recovery alert carries `breakerName`/`closedAt` while M36 correlation is keyed by outbox event ID, so recovery cannot be tied to one particular outage episode across recurrence. These need source lifecycle identity and authorization adapters before grouping.

## D. RN coverage behavior

- Each successful uncovered observation reuses the open episode UUID, including across UTC hours.
- A rebuilt covered grid resolves the open episode. A subsequent observed gap gets a new UUID, including when it returns in the same UTC hour.
- M36 technical alert correlation remains `unitId:hourStartAt`. Existing hourly notification cadence and delivery deduplication are unchanged.
- When two observed episodes share one UTC hour, the legacy correlation can retain only the first alert row. The second episode remains distinct in M37, but does not necessarily get a separate M36 occurrence or list item. It is not falsely attached to the old row.
- Existing rows without an episode UUID stay individual; no continuous outage is inferred from adjacent historical hourly rows.
- `occurrenceCount` counts authorized, persisted M36 alert rows for one episode; it does not claim successful out-of-band delivery. Delivery status remains separate.
- M37 records resolved state and evidence. M36 still reports the grouped item's lifecycle as `unavailable`; it does not yet project M37 recovery into resolved attention history. `lastVerifiedAt` is persisted but not treated as fresh merely because the cron is expected to run every five minutes.
- Watchdog failure does not resolve an episode. A successful later observation can update or resolve it. No recovery notification was added.
- Recipient changes are limited to existing alert-routing records. Newly eligible users cannot discover an active condition without a routed alert occurrence yet.

The database-backed suites cover source episode persistence, recovery/recurrence ordering, recipient scoping, grouped SQL, paginated history, group read, and bulk read with a short synthetic history. The 48- and 168-occurrence projection cases remain synthetic. No database test proves a 48-hour history, concurrent transactions, same-hour outbox collision, or query performance with thousands of alerts.

## E. Reminder and delivery preservation

The M37 five-minute observation cadence, M36 per-hour technical correlation, system-locked delivery rule, role-set resolver, severity floor, channel planning, escalation, delivery records, and legacy inbox were left intact. Grouping is actor-scoped presentation over alerts already routed to that actor. Reading a group or all attention items inserts M36 receipts only; it does not update an episode, staffing grid, admission, restraint, task, handoff, or emergency state.

No initial-versus-reminder distinction is available on legacy alert rows, so the API reports occurrence counts and does not invent a reminder count or next reminder time.

## F. API capabilities

The additive staff routes are:

- `GET /api/v1/attention` — recipient-authorized RN occurrences are grouped in SQL before the presentation page limit; unqualified and episode-less history stays individual.
- `GET /api/v1/attention/counters` — unread presentation items collapse RN episodes; unread occurrences continue counting distinct alert rows. Active-condition counters are explicitly `unsupported` with `no_qualified_source`.
- `GET /api/v1/attention/:id` — safe item details for an authorized individual alert or RN group.
- `GET /api/v1/attention/:id/history` — keyset-paginated, recipient-authorized notification occurrence history. Raw payloads and transport logs are not returned.
- `POST /api/v1/attention/:id/read` — marks only the caller's authorized occurrence receipts for the selected group or item.
- `POST /api/v1/attention/read-all` — uses one `INSERT … SELECT` statement snapshot. Later arrivals remain unread.

The existing `/api/v1/alerts/*` routes remain available. Read routes do not acknowledge or resolve domain work.

## G. Persistence and migrations

- `1622_m37_rn_coverage_episodes.sql` adds the RLS/FORCE-RLS and audited M37 episode ledger with active uniqueness, history, and latest-verification indexes, plus the per-unit accepted-observation watermark.
- `1623_m36_attention_episode_index.sql` adds the partial alert expression index used for episode summaries/history and a recipient+alert delivery index for the SQL rollups.
- M37 schema ownership was added to both module-manifest mirrors.
- Existing alert, notification-delivery, and alert-receipt rows are not rewritten or deleted.

The final M37 live suite applied both migrations to a disposable `chartwarden-postgres:dev` container on localhost. The M36 live suite qualified the attention queries and read behavior before the per-unit watermark was added to migration 1622. The shared `os-postgres-1` container was not used.

## H. Historical compatibility

Only new M37 rows with a validated episode UUID group. Existing hourly alerts without an episode ID remain accessible as individual alerts, preserving timestamps, correlation IDs, receipts, and delivery evidence. No historical continuity is inferred.

## I. Safety and security

- Grouping/list/count/history/read queries join on the requesting user's existing notification deliveries under `withOrgContext`; groups are formed after recipient authorization.
- Detail and history reauthorize each request. Responses contain sanitized summaries and deep links, not raw payloads.
- Read snapshots are recipient-specific and insert receipts only; group and bulk reads cannot mutate M37.
- The current M37 RN clinical gate and safety logic were not changed.
- The separate potential stale coverage-grid issue remains unverified and out of scope. No freshness threshold was introduced.

## J. Verification

Executed:

- `bun run arch:migration-numbering` — passed before adding migrations; the next ordinal was checked against the local `main` reference (1621), and this lot uses 1622–1623.
- `bun run status:matrix` — regenerated the implementation status report after the manifest and documentation index changes.
- `bun run typecheck` — passed, including the repository build and all production/test typecheck shards.
- `bunx vitest run packages/messaging/src/attention/attention-projection.test.ts apps/backend/__tests__/m37-lifecycle-plans.test.ts apps/backend/__tests__/m37-rn-coverage-watchdog.test.ts` — 3 files, 55 tests passed.
- `CHARTWARDEN_TEST_DATABASE_URL=<disposable localhost PostgreSQL> bun run test:m37:lifecycle:live` — 14 tests passed on the final schema, including episode idempotency, observed recovery, stale-order rejection after both uncovered and covered observations, and same-hour recurrence.
- `CHARTWARDEN_TEST_DATABASE_URL=<disposable localhost PostgreSQL> bun run test:m36:alert-outcome:live` — 11 tests passed before the final watermark addition to migration 1622, including recipient-authorized grouping, history pagination, group read, bulk read, and isolation checks. The final M37 suite then applied the current 1622 and 1623 migrations.
- `bun run openapi:check`, `bun run client:check`, `bun run openapi:coverage --check` — passed; all 2177 routes are enriched.
- `bunx biome check` on changed TypeScript files — 22 files checked, passed.
- `PATH=/tmp/chartwarden-uv0910/bin:$PATH bun run arch:fitness` — all 57 gates passed, including migration compatibility, RLS, manifest parity, OpenAPI, and release-gate checks.
- `git diff --check` — passed after the final report edits.

Staged PHI scan and gitleaks secret scan run immediately before the local commit. No live suite used the shared Docker cluster; the disposable container was removed after qualification.

## K. Remaining limitations

- Only one production event family is qualified; the requested three additional families remain unintegrated. The inspected DoseSpot degraded/recovered pair lacks a shared source episode ID in the recovery alert; equipment due/overdue and bed cleaning have cycle/reminder metadata but no M36 source-owned completion/ready projection. No unsupported pairing was added.
- The isolated PostgreSQL suites exercised both migrations, sequential episode upserts/recovery/recurrence, grouped SQL/history pagination, recipient denial, and snapshot receipts. Concurrent independent transactions, a true 48-hour history, high-volume query plans, and same-hour M36 correlation collision remain unverified.
- Active persistent/critical condition counters are unsupported until M37 defines and exposes a source freshness contract and M36 consumes it.
- Recovery closes the source-owned M37 episode, but M36 currently keeps its old alert group lifecycle `unavailable`; resolved attention history projection remains unfinished.
- Same-hour recurrence can have no new M36 occurrence due to the intentionally preserved legacy correlation; the active M37 episode is not independently projected for recipients yet.
- Newly eligible recipients do not automatically discover active episodes.
- The result is a backend foundation. No frontend client has switched from the legacy inbox, so no visible web/mobile UX rollout is claimed.

## L. NTF-R3 readiness

The additive contracts support a grouped RN item, safe detail, paginated notification history, group read, bulk read, and separate unread occurrence/presentation counts. NTF-R3 can consume these for a notification list and history expansion. It cannot yet present reliable active-critical counts, confirmed resolved history state, severity transitions, or newly eligible recipients. Those require an M37 freshness/lifecycle projection and further qualified families before the frontend should label those values authoritative.
