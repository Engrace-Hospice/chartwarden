# BullMQ v5 to v6 migration

This runbook applies to the BullMQ major-version change in SEC-Q1. It describes the required rollout boundary; it does not authorize a production queue upgrade.

## Dependency finding

The repository's v5.81.6 package resolves `cron-parser` 4.9.0 below BullMQ. The [GitHub Advisory Database entry for GHSA-r9w7-75q6-r884 / CVE-2026-137058](https://github.com/advisories/GHSA-r9w7-75q6-r884) lists versions through 5.10.0 as affected and 5.10.1 as patched. The candidate resolves BullMQ 6.9.1 with `cron-parser` 5.10.7 and no nested 4.x parser. The separately declared backend parser is also 5.10.7.

M33 accepts a tenant-authored reporting cron expression. It passes that value only to its separately declared `cron-parser` adapter; M33's BullMQ producer uses a code-defined cadence. Other recurring BullMQ schedules are created from module schedule constants or fixed intervals. The M33 request schema and parser adapter now both cap the expression at 128 characters before parsing.

## Application compatibility status

The dependency candidate is **not yet a complete application release**. The current repository already registers recurring work with Job Schedulers through the shared helper or direct `upsertJobScheduler` calls; a source scan found no production `Queue.add(..., { repeat })` call sites. The shared v5 helper and the M10/M36 registrars also remove legacy same-name repeat metadata as schedules register. The v6 candidate removes the remaining v5-only read/remove APIs from:

- `apps/backend/src/bootstrap/queue-scheduler.ts`
- M10 and M36 schedule registration
- M41 scheduler readiness inspection

Before any v6 deployment, a BullMQ 5.81.6 bridge build using the repository's existing v5 Job Scheduler registration and legacy cleanup path must boot every queue-owning process. The bridge upserts the stable schedulers and removes same-name legacy repeat metadata while it still has v5's removal API. Verify that sequence in every target Redis before v6 starts. No production deployment is authorized by this qualification.

A disposable runtime probe against BullMQ 6.9.1 showed that a direct `Queue.add` call with an untyped removed `repeat` option resolves as a one-off waiting job and reports zero schedulers. The current source does not make that call; the probe guards against reintroducing it and demonstrates why any stale producer would silently stop recurring.

The M23 legacy validation queue migration uses BullMQ 6's `waiting` getter, which includes held jobs when the queue is paused. BullMQ 6 no longer exposes `paused` as a separate `JobType`; this was verified against disposable Valkey.

## Required rollout sequence

1. Keep every producer and worker on the BullMQ v5 bridge release while it registers its recurring work through `upsertJobScheduler` and removes matching legacy repeatable entries.
2. Confirm all queue-owning processes have restarted on that bridge release. Do not run v5 code that still calls `Queue.add(..., { repeat })` after the migration begins.
3. Confirm no legacy repeatable metadata remains in each environment using v5 queue tooling. A Job Scheduler and a legacy repeatable may share the same queue; do not infer the old metadata is gone from a scheduler count alone.
4. Check all M23 legacy `validation-run` jobs, including jobs held while their queue is paused. The v6 `waiting` query includes held jobs; move them with the normal add-then-remove migration before switching workers.
5. Only then deploy BullMQ v6 producers and workers. Do not allow a v6 process to start against a queue that still contains legacy repeatable metadata; the official v5-to-v6 guide says v6 raises an error when it encounters that format.
6. Keep rollback to a v5 release that uses Job Schedulers only. Do not roll back to a build that recreates `Queue.add(..., { repeat })` triggers.

The [official BullMQ v5-to-v6 migration guide](https://docs.bullmq.io/guide/migrations/migrate-from-v5-to-v6) requires legacy repeat metadata to be removed under v5 before v6 starts. A stopped or paused queue is not a reason to skip the migration. No protected Redis or production queue has been used for this qualification.

## Local qualification

The disposable Valkey qualification used BullMQ 5.81.6 and 6.9.1 on a task-owned internal network. It created a v5 legacy repeatable, registered the equivalent Job Scheduler while still on v5, removed the old entry through the v5 API, then verified the v6 scheduler read. It also created a delayed v5 job with a retry policy and verified a v6 worker read and completed it after two attempts. The test removed only its uniquely named test queue.

The candidate's changed queue helper and M10/M36/M41 source no longer call the removed repeatable inspection/removal methods. The current source contains no direct production `Queue.add(..., { repeat })` or `Queue.addBulk(..., { repeat })` calls; recurring registrations use the shared helper or direct Job Scheduler upserts. Focused queue suites and live scheduler/idempotency checks pass, and the M23/M27 live isolation and recovery suite passed against task-owned Valkey. A disposable Valkey check verified that M23 held jobs are returned by v6's `waiting` query while paused, so the existing migration preserves them without a separate `paused` job type.

The v5-to-v6 bridge and persisted-job exercise used a separate v5.81.6 process and v6.9.1 process on the task-owned Valkey: a v5 legacy repeatable was replaced by its Job Scheduler while still on v5; a delayed job persisted by v5 was processed by a v6 worker with its configured retry; the v6 scheduler was then removed. The existing M23/M27 live recovery suite also passed against v6. These results validate representative data paths only, not all queue types or rolling deployment behavior.

## SEC-Q1 candidate verification (2026-12-23)

- `bun run arch:audit-exceptions`: passed; zero advisories.
- `NODE_OPTIONS=--max-old-space-size=8192 bun run typecheck`: passed, including production and test typecheck shards.
- `PATH=/home/jacob/.local/share/chartwarden/toolchains/uv-0.9.10/bin:$PATH bun run arch:fitness`: passed; all 57 gates.
- Focused queue, M10, M16, M36 and M41, M23 paused-queue, and M33 cron-bound Vitest run: 55 tests passed.
- `CHARTWARDEN_TEST_REDIS_URL=redis://127.0.0.1:6386 bunx vitest run apps/backend/__tests__/m36-integrity-jobs.live.test.ts -t 'integrity schedules on real BullMQ|upsertRepeatingJob on real BullMQ'`: 3 passed, 24 skipped, using task-owned Valkey.
- Changed-file Biome: passed (18 files). `git diff --check`: passed.
- PHI scan of changed files: passed (23 files). Full Gitleaks scan: passed, no leaks.
- Cleanup verified task ownership labels, stopped the local proxy, then removed the two `sec-q1-queue-security-20261223` Valkey containers and their internal network. No other container, network, database, Redis, or worktree was removed.
- The broad `bun run test` repository run was stopped after about one hour because it continued through unrelated suites. It exited 130 and is **not counted as passed**; targeted affected tests above completed.
- GitHub Actions run `51338297312` targets older SHA `e73d04899680b5b0fd2bcb467366158813a690f4` and remained in progress at the time of inspection. It showed 150 successful jobs and failures in build-and-verify, Critical-workflow E2E/accessibility, SECURITY DEFINER search-path, FK index coverage, and lifecycle G009, G026, and G091. GitHub withheld failed-job logs until the entire run completes, so no causes are inferred here.
- Independent code review found no material code findings. Its rollout finding is covered by the required v5 bridge sequence above; owner review of the major dependency upgrade remains required.

## Approval boundary

BullMQ 6 is a major dependency upgrade. The requester approved the v6 implementation work, and the focused scheduler and mixed-version tests above passed. Required owner review remains necessary before the dependency is adopted for release. A v5 bridge must still boot in each target environment and clear legacy repeat metadata before any v6 process starts; that production rollout has not been attempted or authorized. No production or protected queue state was read or changed for this task.
