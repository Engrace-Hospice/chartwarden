# M24 #1072 L1 — Room & Board day completeness

**Date:** 2026-12-09
**Branch:** `feat/m24-1072-rb-claim-lifecycle`
**Baseline:** `a1768f229f6b4512874ba94b415337f665653d72` (`origin/main`)
**Scope:** L1 expected-day completeness only. #1072 remains open; this record does not qualify Medicaid payer routing, electronic submission, or claim replacement/void lifecycle.

## Defect and correction

The prior assembly read and locked the materialized patient `rb_day` rows in the selected date range, validated each row it found, and then assembled the selected subset. It did not independently establish that all owner-derived eligible dates were present. A focused live regression seeded seven M6-authoritative RHC dates and only six valid materialized rows. Before the correction, `assembleClaim` returned a DRAFT claim with six R&B lines instead of refusing the incomplete period.

`evaluateRbDayCompleteness` now applies the existing `deriveRbDays` classifier to the requested interval and compares its result with persisted day rows. Preview, locked assembly, and claim validation call the same evaluator. Assembly returns `MEDICAID_RB_DAYS_MISSING_MATERIALIZATION` before claim, line, history, ownership, or outbox writes when an expected eligible day is absent. Assembly does not materialize or repair rows. The existing daily sweep remains the repair path.

## Evidence and classifications

- M6 owns admission start, transaction-bound LOC periods, and stay-end facts. Assembly uses its admission row lock before its transaction-bound LOC read. LOC end instants remain half-open; the existing confirmed death-date exception remains inclusive.
- M24 owns the effective R&B arrangement, facility identity, rate snapshots, day rows, and claim ownership. `deriveRbDays` remains the day eligibility authority for RHC/CHC and IRC/GIP. The evaluator also applies the existing arrangement and admission end-boundary guards.
- A missing RHC/CHC row is a missing materialization. A date within the arrangement and admission period with no authoritative LOC classification is unresolved, never silently excluded. Dates before admission, outside arrangement dates, and derivation-backed nonbillable LOC days are classified separately.
- A valid operator exclusion requires an `excluded` row with a nonempty non-system reason and current matching identity, LOC-period, and rate snapshots. System exclusions are accepted only when their reason and snapshots match the current derivation.
- Pending rows, duplicate dates, competing claim ownership, inconsistent tenant/patient/provider/arrangement/location identity, stale snapshots, unexplained voids, and contradictions are unresolved or assigned and block assembly/validation. A billed day belongs to the validating claim only when its claim-line reference is in that claim's line set.
- Preview returns full counts and at most 30 dates per classification. It is advisory and performs no reservation, repair, queue, outbox, claim, or clinical writes.

## Locking, races, and recovery

Assembly retains the existing order: transaction-bound M5 patient/coverage snapshot, M6 admission row lock, transaction-bound M6 LOC and stay facts, M24 arrangement row lock, then all patient `rb_day` rows in date/id order. This serializes with M6 admission/LOC writers and the daily sweep's M5 patient and M6 admission locks. The sweep then locks the arrangement before rechecking its version and inserting derived rows; its unique per-patient service-date constraint and conflict handling prevent duplicate materialization. A sweep that wins first is visible to assembly. If assembly wins while a row is absent, assembly refuses and commits no claim work; the sweep can materialize the row after the refusal.

Validation re-resolves the current expected date set in the claim/admission transaction, reads all patient day rows across the claim window, and compares expected claimable dates with the claim's actual R&B line dates and stored day-count snapshot. A historical draft whose window includes an unmaterialized eligible day is held without rewriting its lines, amounts, or evidence. Existing scheduled `rb-day-daily-sweep` processing is the recovery mechanism. No repair button or claim-assembly side effect was added.

## Focused qualification evidence

All live PostgreSQL work used a disposable private ChartWarden PostgreSQL container and the suite's `chartwarden_app` NOBYPASSRLS role. The Claim.MD `bilch1t` and Stedi `bilch2r1` databases were not accessed. The disposable container is removed after verification.

The red regression was first run against the pre-change implementation with:

```sh
CHARTWARDEN_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55443/postgres bunx vitest run apps/backend/__tests__/m24-claim-line-assembly.live.test.ts -t "partial R&B period"
```

It failed because assembly returned a six-line DRAFT for the seven-day expected period. After the correction, focused evidence is:

| Check | Result |
|---|---|
| `bunx vitest run apps/backend/__tests__/m24-rb-day-completeness.test.ts` | 9 passed. Complete, single/multiple missing, nonbillable, explicit exclusion, pending/conflicting/stale, competing/own ownership, half-open/admission/death, and transfer-out cases. |
| `bunx vitest run apps/web/src/modules/24-billing-medicaid/claim-assembly-admission.dom.test.tsx` | 78 passed. Includes actionable expected/available/missing preview display. |
| Full `m24-claim-line-assembly.live.test.ts` on private PostgreSQL | 29 passed, 3 pre-existing qualified-pricing cases skipped. Includes incomplete-period refusal, no-write/outbox assertions, concurrent sweep/assembly repair race, 31-day complete assembly, one-winner overlapping assembly, and own-day ownership. |
| Targeted `rb_only with primary Medicaid` live regression | 1 passed. Also extends a stored draft window by one expected date and verifies validation refuses it with `MEDICAID_RB_DAYS_MISSING_MATERIALIZATION` without adding a validation run. |
| `bun run test:m24:rb-day-sweep:live` on a fresh private database | 12 passed. Includes idempotent materialization, death/discharge boundaries, tenant scoping, and the admission lock held through materialization. |
| `bun run test:rls:live:m24` on a fresh private database | 108 passed as NOBYPASSRLS `chartwarden_app`; tenant policies, provider/location scope, row-level evidence protection, and audit scrubbing. The first launch was blocked before test execution because a previous disposable database still held cluster-global role dependencies; only disposable test databases were dropped, and the suite passed on a fresh database. |
| Backend and web project TypeScript checks | Passed with `NODE_OPTIONS=--max-old-space-size=8192 bunx tsc --noEmit -p apps/backend/tsconfig.json` and the corresponding `apps/web/tsconfig.json` command. |
| Changed backend node-test and web DOM-test TypeScript roots | Passed using the repository's `tsconfig.tests.json` and `tsconfig.tests.dom.json` options with only the three changed test files in temporary ignored configs; temporary configs were removed. |
| Changed-file Biome check | Passed; existing warnings in `write-service-drizzle.ts` are listed in the final task report. |
| `bun run openapi:check`; `bun run client:check`; `bun run arch:tenancy`; `bun run arch:compliance`; `bun run arch:module-docs`; `bun run harness:phi-scan` | Passed. PHI scan reported 14,100 files clean. |

The live assembly regression confirms a failed incomplete assembly leaves claim, line, history, billed-day ownership counts and outbox events unchanged. The focused concurrency cases confirm one assembly winner for overlapping attempts and that a sweep racing assembly either completes first or repairs after assembly's typed refusal. No new migration, credential, or environment variable was added. Full repository typecheck, full architecture fitness, and unrelated suites were intentionally not run for this intermediate lot.

## Operator behavior and limitations

The assembly preview identifies expected/available days, missing dates, nonbillable dates, explicit exclusions, assigned dates, and unresolved dates. If materialization is missing, the Billing Manager is directed to the existing Room & Board arrangements/day workflow and the scheduled daily sweep; assembly itself does not create rows. Existing claim validation now refuses an incomplete historical draft instead of treating its saved subset as complete.

This L1 does not release ownership from abandoned/corrected claims. Existing fail-closed abandonment remains. L2 must define and qualify safe draft correction/abandonment and ownership release. L3 must qualify replacement, void, cumulative lifecycle, and the full cumulative regression matrix. L3 verification requires the repository's pinned `uv 0.9.10` prerequisite; the toolchain was not changed here.

No compliance-control status was changed: the work strengthens an existing M24 financial-integrity boundary but does not establish payer or production qualification. #1073 remains separate for secondary Medicaid R&B/COB and payer-format decisions. No external payer, clearinghouse, or patient data was used.
