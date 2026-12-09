# M24 #1072 L2 — Room & Board draft abandonment

**Date:** 2026-12-09
**Branch:** `feat/m24-1072-rb-claim-lifecycle`
**L1 checkpoint:** `f017777316d544cf1f505db9dce5fcbc40d1c15b`
**Scope:** L2 correction and safe abandonment of never-submitted R&B drafts. L3 replacement, void, and cumulative lifecycle qualification remains deferred. #1072 and #1073 remain open.

## Ownership and supported lifecycle

`rb_day.medicaid_claim_line_id` plus `status='billed'` is the current financial reservation. A
`medicaid_claim_line` is an immutable historical reference and retains its original price after the
reservation is released. Neither the day status nor a line reference proves that a payer received,
accepted, or paid a claim.

R&B release is allowed only for a current-version `DRAFT`, `FAILED_VALIDATION`, or `READY` claim.
The caller must be authorized for its provider entity, pass the route's fresh step-up and non-AI
guards, provide `If-Match`, an idempotency key, and a 40–500 character reason without clinical detail
or patient identifiers. Submission rows, acknowledgment rows, submitted/adjudicated history,
Medicare-primary evidence, replacement/void/successor links, and unresolved lifecycle evidence refuse
the release. This includes `ACK_REJECTED` and `FAILED_MEDICARE_PRIMARY`. Non-R&B abandonment keeps its
existing service behavior.

Before changing a day, the service verifies the full two-way claim-line/day footprint: saved line
count versus `rbDayCountSnapshot`, unique non-null line day ids, current day pointers back to those
lines, and organization, provider, patient, arrangement, location, service date, LOC, rate, charge,
status, and version identity. It also checks for unresolved billed pointers in the requested window.
A missing or inconsistent footprint refuses the entire operation; no subset is released.

## Reclassification and transaction order

The day disposition is planned from current M5 residence evidence, transaction-bound M6 admission
and level-of-care evidence, and the locked M24 arrangement and day records. Existing `deriveRbDays`,
`arrangementIssue`, and `rbDayAdmissionEndIssue` rules remain the classification authorities.

- A currently billable day returns to `billable`.
- A currently nonbillable clinical day becomes system `excluded` with the derived reason.
- An authoritative day at or beyond an exclusive discharge/transfer/revocation boundary becomes
  `voided`; the death-date inclusion rule continues to come from the existing M6/M24 rule.
- An operator reason is retained. A reason that conflicts with current clinical classification
  refuses the complete release for reconciliation.
- Unknown, pending, contradictory, stale, or unbound authoritative evidence refuses the operation.

The operation plans all dispositions before writing. In one transaction it updates the verified day
reservations using organization/provider/patient/day/arrangement/current-pointer/version predicates,
sets the claim to `ABANDONED`, and appends claim history. Existing M4 row triggers retain each day
before/after ownership record with actor attribution. Claim lines and financial snapshots are not
changed. Any conditional update or audit failure rolls back all day changes and the claim transition.

For an existing claim lifecycle operation, the claim row is the serialization lock; validation,
submission, and abandonment acquire it before owner facts. Abandonment then acquires M5 patient/residence
namespace → M6 admission and LOC snapshot → M24 arrangement → all range and claim-owned day rows
ordered by service date and id. Assembly and day reconciliation use the same owner-fact order, then
create a new claim or finish without locking an existing claim row, so neither waits back on a claim
held by abandonment. The M5 transaction-bound residence reader takes `FOR SHARE` on the patient
namespace row. Primary-address writes take `FOR UPDATE` on that same patient row before changing
primary residence spans. Submit and abandonment serialize on the claim row. The live regression holds
M24/M6 rows from independent connections and verifies that abandonment re-reads committed facts after
the lock is released.

## Operator correction flow

The Claim Workbench confirms retention of the original claim and historical evidence, explains that
R&B days are re-evaluated and may cease to be billable, and requires a reason for an eligible R&B
claim. Unsupported R&B states do not expose the release action. On success it identifies the result
as `ABANDONED`, summarizes billable/excluded/voided days, and links to existing claim assembly and
R&B arrangements. Bulk requests use the claim's current `If-Match` and a fresh idempotency key; mixed
successes and failures are reported separately. The UI does not automatically assemble or submit a
replacement. The operator corrects authoritative facts and then starts normal assembly. If that
later assembly fails, the original remains accurately shown as abandoned.

## Focused local verification

All live database work ran against the dedicated disposable private PostgreSQL container on port
55449, using the suite's `chartwarden_app` NOBYPASSRLS role. The running `bilch1t`, `bilch2r1`, and
shared Docker PostgreSQL environments were not accessed. The final live command selected one test;
the other 31 tests in that file were skipped by the name filter.

| Check | Result |
|---|---|
| `bunx vitest run apps/backend/__tests__/billing-medicaid-inject.test.ts` | 48 passed. Abandon route parsing, step-up, idempotency, version, provider-scope, and existing route behavior. |
| `bunx vitest run apps/web/src/modules/24-billing-medicaid/claim-workbench-abandon.dom.test.tsx` | 3 passed. Reason confirmation, `If-Match`, idempotency key, release summary, navigation, actionable ownership-error text, and submitted-state action gating. |
| `bunx vitest run apps/backend/__tests__/m24-rb-day-completeness.test.ts apps/backend/__tests__/gap-071-m24-rb-day-sweep.test.ts apps/backend/__tests__/rb-day-lifecycle.test.ts` | 22 passed. L1 completeness and existing derivation/lifecycle regressions. |
| `CHARTWARDEN_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55449/chartwarden_test bunx vitest run apps/backend/__tests__/m24-claim-line-assembly.live.test.ts -t 'rb_only with primary Medicaid writes each billable rb_day and links it back'` | 1 passed, 31 skipped by the test-name filter. |
| Backend and web source TypeScript checks | Passed with `NODE_OPTIONS=--max-old-space-size=8192 bunx tsc --noEmit -p apps/backend/tsconfig.json` and the corresponding `apps/web/tsconfig.json` command. |
| Changed-file Biome check | Passed with no errors. Biome reported 12 warnings in touched files. |
| `bun run openapi:check`; `bun run client:check` | Passed; the abandon reason, response summary, and generated client contract are current. |
| `bun run arch:tenancy`; `bun run arch:compliance`; `bun run arch:module-docs` | Passed. |

The live R&B case seeded only synthetic patient, provider, admission, residence, LOC, arrangement,
and day records. It used the real M5 residence reader and M6 transaction-bound admission/LOC reader
with the production M24 writer under the app role. It verified:

- Concurrent overlapping assembly has one initial owner; the valid draft releases all 31 owned days
  after the M6 LOC change is committed while abandonment waits on the admission lock. Thirty days
  become system-excluded under GIP and the transfer-out date becomes `voided`.
- A concurrent arrangement termination commits while abandonment waits on the locked arrangement;
  the request refuses on the changed effective boundary and every day remains owned and version-
  unchanged.
- The original claim becomes `ABANDONED`; its 31 historical line ids and charges are unchanged.
  M4 day audit rows retain before/after pointer and status plus the acting user; claim history retains
  the original state, actor, and reason.
- The production daily sweep returns zero after release and leaves all 31 day ids, classifications,
  pointers, and versions unchanged. Subsequent lifecycle re-evaluation follows current M6 evidence;
  explicit operator exclusions and retained reasons remain intact through corrected assembly.
- After synthetic facts are restored for the next fixture phase, ordinary M24 assembly creates a new
  claim with 30 new lines and independent charge snapshots, respecting an explicit excluded day and
  retaining an operator reason on a billable day.
- Stale claim version, absent or too-short reason, stale day-count snapshot, corrupt line/day reference, prior
  synthetic timeout attempt, `ACK_REJECTED`, `FAILED_MEDICARE_PRIMARY`, cross-tenant access, and
  unauthorized provider access refuse release without changing ownership.
- A temporary test-only trigger raises on the fourth conditional day update. Drizzle wraps the
  PostgreSQL error; the test inspects its `23514` cause and proves the first three tentative day
  updates, claim state/history, and M4 audit events all roll back.
- Independent abandonment, submit, and overlapping assembly requests are synchronized behind real
  PostgreSQL locks. No submission row is created; a later assembly may either refuse before release
  or become the sole owner after release. Repeating abandonment on the old claim cannot remove a
  later owner's pointer. Direct/background validation refuses the `ABANDONED` claim.

The prior L1 qualification record remains the evidence for the wider expected-day classifier,
missing-materialization assembly refusal, sweep concurrency, and death-date completeness behavior.
The L2 focused unit tests and live case exercise the changed release path; they do not replace L3's
cumulative lifecycle matrix.

No migration or new environment variable was added. The disposable PostgreSQL container is a local
test fixture only. No payer request, production database, vendor credential, or genuine financial
transaction was used.

## Remaining L3 scope

L3 must qualify replacement and void acceptance, submitted-claim ownership lifecycle, cumulative
financial lineage, historical and successor relationships, and the full three-lot concurrency and
rollback matrix. This L2 change does not release days from a submitted/rejected claim and does not
enable any previously blocked Medicaid submission path. #1073 secondary Medicaid/COB and payer
format decisions remain separate.
