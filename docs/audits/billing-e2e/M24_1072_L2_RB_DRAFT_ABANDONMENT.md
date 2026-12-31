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
- In the name-filtered L2 test, the production daily sweep returned zero. The cumulative unfiltered
  suite also seeds other synthetic patients in the same tenant; its tenant-wide sweep materialized
  24 unrelated eligible days. The corrected assertion checks that the released claim's 31 day ids,
  classifications, pointers, and versions remain unchanged. Subsequent lifecycle re-evaluation follows current M6 evidence;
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

## Cumulative L2 verification supplement (2026-12-10)

The filtered live command reported above is historical only. L3 reran the entire assembly suite without
a test-name filter on the dedicated disposable PostgreSQL database. That run passed 30 tests; the only
three skips are the suite's existing `requires qualified pricing` TOB-817/adapter scenarios. No tests
were skipped by a name filter. The run used the production M24 service factory and registered
`registerClaimsRoutes` handler, the real M5/M6 transaction-bound readers, separate PostgreSQL sessions,
and the NOBYPASSRLS `chartwarden_app` role. The test injects a real `POST /api/v1/medicaid-claims/:id/abandon`
request with authorization, ABAC, step-up, `If-Match`, and idempotency guards.

| Required L2 scenario | Test and decisive assertion | Result |
|---|---|---|
| Valid never-submitted R&B draft can be abandoned | `m24-claim-line-assembly.live.test.ts`, `rb_only with primary Medicaid writes each billable rb_day and links it back`; registered route returns HTTP 200 | Pass |
| Every owned day receives a safe disposition | Same test; 31 owned dates become 30 currently excluded and one authoritative stay-end date voided | Pass |
| Original claim becomes `ABANDONED` | Same test; response and persisted claim state are checked | Pass |
| Historical claim lines and saved charges remain unchanged | Same test compares persisted line ids, day ids, rates, and charges before/after | Pass |
| Claim history and ownership audit remain | Same test checks actor/reason history and 31 attributed M4 day audit events | Pass |
| Released eligible days can form a corrected claim | Same test assembles a new claim from the current eligible set and checks 30 new lines | Pass |
| No day receives duplicate active ownership | Same test checks day pointers and corrected claim line references after assembly and replay | Pass |
| Clinically nonbillable days do not return as billable | Same test changes M6 LOC while abandonment waits; GIP dates reclassify to system-excluded | Pass |
| Operator exclusions and override provenance survive | Same test checks retained explicit exclusion reason and billable override reason | Pass |
| Arrangement termination / changed stay boundary is respected | Same test commits arrangement termination while abandonment waits; release refuses and versions/pointers remain unchanged. M6 change race separately proves current LOC is reread after lock wait | Pass |
| Stale or incomplete draft with unambiguous ownership can be safely resolved | Same test exercises a current but clinically stale draft; release is derived from current locked facts, not readiness | Pass |
| Missing, duplicate, or contradictory ownership refuses atomically | Same test corrupts the two-way footprint and verifies refusal before release | Pass |
| Prior submission attempt blocks the L2 path | Same test inserts a submission attempt and verifies no ownership mutation | Pass |
| Rejected submitted claim remains protected | Same test changes the attempted claim to `ACK_REJECTED`; abandonment refuses | Pass |
| Stale claim/day versions cannot cause partial release | Same test exercises stale claim and day versions; no subset is updated | Pass |
| Cross-tenant access is refused | Same test calls the service with another organization and verifies unchanged ownership | Pass |
| Provider-scope violation is refused | Same test uses an actor without the claim's provider and verifies refusal | Pass |
| Concurrent abandonment versus assembly | Same test holds the first route transaction; independent assembly waits on day locks and either refuses or becomes the only post-release owner | Pass |
| Concurrent abandonment versus submission-attempt creation | Same test proves an independent submit request is waiting on the claim lock; after abandon, it refuses and no submission row exists | Pass |
| Two simultaneous abandonment requests | Same test checks independent-session blocking; loser receives `STALE_VERSION` after the route commits | Pass |
| Replayed abandonment cannot clear a later owner's days | Same test assembles a later owner, retries abandonment on the old claim, and checks the later pointers remain | Pass |
| Daily sweep and background revalidation cannot corrupt released days | Same test runs the real sweep store and `runMedicaidRevalidate`; the sweep preserves released classifications and the abandoned claim gains no validation run/outbox event. The full sweep live suite also passes | Pass |
| Rollback after intermediate ownership updates | Same test trigger raises on the fourth day update; all day rows, claim history, and audit-event counts equal their pre-transaction values | Pass |
| Historical abandoned claim remains readable | The claim detail read path and Workbench retain the `ABANDONED` identity/history; the DOM and route suites cover the operator read path | Pass |
| Background validation cannot reactivate an abandoned claim | Same test checks zero new run/outbox from the worker and persisted state remains `ABANDONED`; explicit validation also refuses | Pass |
| Non-R&B abandonment remains unchanged | `m24-claim-line-assembly.live.test.ts`, `preserves legacy non-R&B abandonment without claiming Room & Board release`; a live synthetic hospice-only draft archives without an R&B summary | Pass |

Supplemental live results: unfiltered assembly 30 passed / 3 existing qualified-pricing skips; R&B
sweep 12/12; M24 RLS 108/108; Medicare-primary revalidation 10/10; M24/M25 remittance 48/48; M24
override integrity 14/14; and M13/M23/M24/M25 render-worker 11/11. The override-integrity fixtures
that lack required claim lines now assert the L1 structural refusal and absence of a newer validation
run, rather than treating malformed historical claims as valid validation inputs. The render-worker
fixture now explicitly verifies that the existing unqualified route gate emits a failure, invokes no
adapter, and renders no acknowledgment document. This preserves the Medicaid transmission block.

## Remaining L3 scope

L3 must qualify replacement and void acceptance, submitted-claim ownership lifecycle, cumulative
financial lineage, historical and successor relationships, and the full three-lot concurrency and
rollback matrix. This L2 change does not release days from a submitted/rejected claim and does not
enable any previously blocked Medicaid submission path. #1073 secondary Medicaid/COB and payer
format decisions remain separate.
