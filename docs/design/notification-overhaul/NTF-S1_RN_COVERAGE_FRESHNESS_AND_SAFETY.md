# NTF-S1 — RN Coverage Freshness and Safety

## Scope and baseline

This implementation continues the NTF-R1 attention foundation, NTF-R2 persistent RN alerts, and NTF-R3 web notification experience. The implementation worktree is `wardenx-ntf-r0`, on `fix/ntf-s1-rn-coverage-freshness`, based at `8b1042418039c71841617fed7dbd45a6664677a4`. That baseline descends from the local NTF-R1, R2, and R3 commits `90eda72e280cdf76226b6a2789c129ff0dd3f9f1`, `42ee9a6fe9ddc6763c894eb8fb2ebea239e0674e`, and `0cdfcac1124b0150fcfb7a5fd1b5cc9a8482a07c`. The R0 audit remains partial and was preserved separately as `50afd497a94523725b24052027c2be3aa90e19eb`.

## Confirmed defect and current-evidence model

The four M37 clinical write gates previously treated a matching `ipu_rn_coverage_window.is_covered` row as current without checking `computed_at` or the watchdog watermark. Since the grid intentionally retains future planning rows, a row computed well before its hour could age into the current hour and still pass the gate.

`rn-coverage-evaluation.ts` now returns `COVERED`, `UNCOVERED`, or `UNAVAILABLE`. A row is usable only when its organization, unit, hour, computation time, successful-observation watermark, server evaluation time, and an explicitly approved freshness policy agree. Missing, stale, superseded, invalid, and unapproved-policy evidence stays `UNAVAILABLE`; it is never translated into “no RN present” or verified coverage. Future planning rows remain stored for planning and cannot authorize another hour.

No authoritative RN freshness threshold was found in the clinical requirements, ADRs, existing configuration, or safety policy. Production therefore wires `RN_COVERAGE_FRESHNESS_POLICY` as `null`. A 10-minute maximum age is documented only as an operational candidate: it spans two existing five-minute watchdog intervals and tolerates one missed interval. The cadence alone does not establish clinical acceptability. A clinical safety owner and operations owner must approve the threshold and policy reference before production activation. No tenant preference can weaken this boundary.

## Watchdog and clinical gates

The existing `ipu_rn_coverage_watchdog_state` remains the successful-observation watermark. The unit row is locked while a watchdog tick checks ordering, writes the newer watermark, updates the grid with the tick's computation time, transitions the episode, and emits its outbox event in one organization transaction. Equal or older ticks are rejected, and row conflict updates require a strictly newer `computed_at`. A failed computation or transaction cannot commit a successful watermark or resolve an episode.

The admission creation, bed request, and unit transfer gates share the typed evaluator and server clock. Confirmed, current uncovered evidence retains the existing `IPU_RN_COVERAGE_UNAVAILABLE` restriction. Missing, stale, superseded, invalid, or policy-unapproved evidence remains `UNAVAILABLE` and is surfaced for monitoring; under ADR-0018 D4 it does not hard-block an IPU action. The medically ordered restraint path also does not use RN coverage as a blocking condition. A valid break-glass record remains independently available for an explicit uncovered result, with its existing justification, permission, and audit requirements. Production still has no approved freshness threshold, so no threshold is activated.

## Episode lifecycle and recurrence

M37 remains the sole owner of RN episodes. Valid uncovered observations continue an open episode; only a current covered observation in the same transaction resolves it with the existing recovery evidence. Watchdog failure and stale evidence do not resolve or reopen episodes. A later valid uncovered condition after recovery receives a new episode UUID, including recurrence in the same UTC hour.

The M36 alert correlation key now includes the source episode UUID as well as unit and hour. Retries and repeat observations for one episode/hour keep their deduplication identity, while a distinct same-hour recurrence cannot be suppressed by the previous episode. Existing correlation records are not rewritten.

## M36 projection, counters, and web

The new typed `IpuRnCoverageAttentionReader` seam reads M37 episode state in batches of at most 500, under organization context. M36 derives references only from alert occurrences already delivered to the requesting recipient; the episode UUID itself grants no access. The source checks organization, unit, episode, and current observation evidence. M36 performs no direct reads of M37 tables and stores no second lifecycle.

Qualified groups expose source-backed `active`, `resolved`, or `unavailable` state with authorized unit and source times. Missing source rows and source errors are represented as unavailable. Read receipts, delivery state, and the business episode lifecycle remain independent. Episode-less historical alerts stay individual and are not backfilled or merged.

`rnCoverageActiveConditions` counts unique active episodes visible through that recipient's delivered alerts, independent of page size and read state. It reports unavailable rather than zero when required source verification is missing or incomplete. It is an RN-specific count, not an organization-wide persistent-condition count; other global active-condition dimensions remain unsupported.

The Notification Center labels active, restored, and unavailable RN conditions and shows the source unit and timestamps when available. The global bell keeps the unread badge separate from its RN indicator (`RN n` or `RN ?`). Neither unread activity nor opening history changes the source episode.

## Persistence, authorization, and migrations

No migration was added. The implementation reuses the existing audited, forced-RLS episode and watchdog-state tables from migration 1622 and the attention indexes from 1623. The M37 source query runs under `withOrgContext`; the M36 request supplies only recipient-authorized references and rejects mismatched or incomplete source results. The existing transactional outbox and delivery behavior remain in place.

## Verification

Focused verification on the implementation branch:

- `bun vitest run apps/backend/__tests__/m37-rn-coverage-evaluation.test.ts apps/backend/__tests__/m36-rn-coverage-attention.test.ts apps/backend/__tests__/m37-lifecycle-plans.test.ts apps/web/src/shell/notification-bell.dom.test.tsx apps/web/src/modules/36-messaging/notifications-inbox.dom.test.tsx apps/web/src/shell/alert-inbox.dom.test.tsx` — 6 files, 100 tests passed.
- Affected production TypeScript projects (`packages/types`, `packages/messaging`, `packages/inpatient`, `apps/backend`, `apps/web`) and focused node/DOM test typecheck programs — passed.
- On a private disposable PostgreSQL 18 container, removed after use: `test:m37:coverage:live` 9 passed; `test:m37:write:live` 18 passed; `test:m37:lifecycle:live` 14 passed; `test:m37:privacy-gates:live` 16 passed; `test:m36:alert-outcome:live` 11 passed. These exercised current gate evidence, watchdog ordering and recovery, recurrence, and recipient-scoped M36 projection.
- `bun run openapi:check` and `bun run client:check` — passed. `git diff --check` — passed.
- Focused Biome check — no errors; the existing composition root `apps/backend/src/index.ts` reports 21 warnings (unused imports and one existing suppression warning).
- `arch:compliance`, `arch:sast`, tenancy, table ownership, boundaries, outbox bindings, route reachability, error envelopes, and API provenance checks passed within `bun run arch:fitness`. The full command remains red on two stale generated advisory reports: `audit/implementation-status/IMPLEMENTATION_STATUS.md` and `audit/e2e-coverage/E2E_COVERAGE.md` / `e2e-coverage.json`. Its initial `docling-lock` failure was only a missing `uv` PATH entry; rerunning that gate with the installed `uv` passed.
- No full repository test suite or E2E suite was run. Browser walkthrough was not available in an authenticated local session.

## Integration and remaining decision

The implementation is local to `fix/ntf-s1-rn-coverage-freshness`; it has not been pushed or merged. Integrate it into `develop` only after the existing worktree is reviewed against concurrent M36/M37 changes. No schema migration is required. Production freshness-policy activation remains a separate clinical and operations approval decision; until then, positive coverage rows are not accepted as verified current evidence by production gates.
