# M23-NOE-T1 Synthetic NOE Provenance

**Disposition: `M23_NOE_T1_READY_FOR_REVIEW`**

**Branch:** `feat/m23-synthetic-noe-evidence`

**Base:** `origin/main` at `c40e8c16f34637b8517b9fc8e10935a73e17a74e`

**External healthcare/vendor requests and claim POSTs:** 0

## Architecture

The synthetic NOE capability is an optional in-process dependency of the existing M23 validation-context
builder. It is supplied only by the test fixture under the backend `__tests__` tree. The production worker
composition in `jobs/m23-worker-ports.ts` does not provide it, and there is no request, tenant setting, queue
field, environment switch, or production route that selects it.

The existing `noe_timeliness_5d` rule remains active and evaluates the resulting `NoeStatusSnapshot`. The test
provider is consulted only when the tenant-scoped `noe_record` history has no row for the admission. Any
operational row—including rejected or cancelled history—prevents fallback. The provider does not insert an
`ACK_ACCEPTED` row, a payer control number, a raw acknowledgment URI, or any other synthetic data into the
operational NOE or acknowledgment stores. No production schema or migration changed.

The in-memory fixture is bound to an exact organization, provider, admission, election date, fixed test clock,
fixture identity, and evidence validity window. Scope mismatch or expired evidence returns no snapshot. Its
synthetic history uses deterministic event IDs and the existing `noeMachine` reducer for `assemble`, `submit`,
999 acceptance, and 277CA acceptance/rejection. Each event identifies Test intent and simulation time; every
`payerReportedDate` is null. Duplicate and out-of-order acknowledgments are refused. The simulated acceptance
date is carried separately from the payer-date source.

The validation snapshot carries the synthetic fixture identity, event IDs, Test designation, simulation time,
and expiry. The rule's successful and late-result messages say that the date is simulated and is not payer
evidence. A late simulation retains the existing occurrence-span-77 informational result; this change does not
turn it into an acceptance or alter the five-day rule.

## Containment

- Ordinary production validation has no synthetic provider and remains fail-closed when no operational NOE is
  found.
- The M23 production worker composition does not inject the provider. API callers and queue payloads cannot
  select it.
- The DDE/manual acceptance path and its request contract are unchanged; no synthetic marker is accepted as
  manual payer evidence.
- Operational NOE history takes precedence, and synthetic events never overwrite or promote a genuine row.
- Cross-organization, cross-provider, cross-admission, wrong-election-date, wrong-clock, and expired fixtures
  produce no validation snapshot.
- Synthetic NOE events are never persisted. A successful synthetic rule result is therefore useful only in the
  isolated test composition that supplied it; it is not evidence for production dispatch.
- The unit qualification used mocked repository data, an empty explicit environment, `BUN_OPTIONS=--no-env-file`,
  a network namespace with no external egress, and a masked private credential directory. No database, Redis,
  credential, or vendor connection was used.

The provider is test support, not a database isolation check. Before a future S2Q test composes it with a live
claim-validation service, that test must first verify its task-owned disposable database and `chartwarden_app`
`NOBYPASSRLS` identity using the repository's isolated live-test harness. S2Q must perform any claim state
transition through the normal validation service in that disposable database. This lot does not qualify
PostgreSQL persistence, BullMQ delivery, dispatch authorization, or Stedi/Claim.MD behavior.

This lot exercises the actual M23 context builder and `noe_timeliness_5d` rule; it does not persist a validation
run or transition a claim to `READY`. That transition remains for S2Q's disposable database campaign.

## Changed paths

- `apps/backend/src/modules/23-billing-medicare/services/claim-validation-context-port.ts`
- `apps/backend/src/modules/23-billing-medicare/__tests__/synthetic-noe-test-evidence.ts`
- `apps/backend/src/modules/23-billing-medicare/__tests__/claim-validation-context-port.test.ts`
- `packages/billing/src/rules/types.ts`
- `packages/billing/src/rules/noe-timeliness.ts`
- `docs/README.md`
- `docs/audits/billing-e2e/M23_NOE_T1_SYNTHETIC_PROVENANCE.md`

## Verification

| Check | Result |
|---|---|
| `claim-validation-context-port.test.ts` | 15 passed |
| `packages/billing/__tests__/rules.test.ts` | 141 passed |
| `packages/billing/__tests__/machines.test.ts` | 75 passed |
| Total targeted tests | **231 passed, 0 failed** |
| Affected TypeScript projects | `packages/billing` and `apps/backend` passed (`tsc --noEmit`) |
| Focused dependency-boundary check | Passed: 1,670 modules, 6,589 dependencies |
| Changed-file Biome | Passed; 5 TypeScript files checked |
| Architecture documentation check | Passed: 11 docs and citation checks; three existing missing-verification-stamp warnings |
| Staged PHI scan | Passed: 7 staged files clean |
| Staged Gitleaks scan | Passed: no leaks found |
| Focused independent security/domain review | No material findings; PostgreSQL/RLS and READY-transition limits remain explicit for S2Q |
| Network isolation | `bwrap --unshare-net`; no external egress available to the test process |
| Migrations / database / Redis | Not run; synthetic event data is in-memory and no schema changed |
| Global build, typecheck, architecture, lint, or full test suite | Not run, per lot scope |

## S2Q fixture contract

Construct the provider only inside the test composition after the disposable PostgreSQL harness has verified
its database identity and application role. Supply fictional organization, provider, admission, election date,
fixture ID, a fixed test clock, and a short evidence-validity window. Use the `accepted` scenario only to prove
the NOE validation prerequisite; use rejected, missing, duplicate, out-of-order, and late scenarios for negative
rule behavior. Do not represent its events as Medicare/MAC, Stedi, or Claim.MD responses. Keep every other billing
rule active and make the claim `READY` only through normal claim validation in the disposable database.

## Preservation and PR

The work started from the freshly fetched main checkpoint above. PR #1301 remains open and Draft at
`c1d28843ec2ef313c768deb90623a4c50bbabba5`; PR #1406 remains open against `main` at
`f1a56cb9f586fc792ee4a8518f9e136dc7542617` and was not merged or modified. Billing Access, E2E, Room & Board,
develop, all six existing stashes, and protected PostgreSQL/Redis environments were left untouched. No live
qualification database was accessed.

Verified local refs remain: Billing Access `1986b0cbfb85d849cb0e4d0ac79660f253e5c0ec`, E2E
`66fe8992afb86fcb525276bf9e5e4025d51b0475`, Room & Board
`e19f08103a37b3924b5021565bcd48c0f3f87fa6`, and develop `d16c37bccc2425b5bbbf5b3f1cea27517a61498b`.
The six preserved stash identities are `3f46b1f08e7ab4b1fb41cb294b20b3eeef11a176`,
`aa5a7b57fda701ad46facb75377c024602cb3624`, `856e06f559d0572d6e56647f33eb20c631b724d9`,
`b3dbfd747251c3962b2890401f3c4e680551bdff`, `57288f430de53930a9e27c8f7545ca451b9c601d`, and
`8daf55e7660fd04f92fd845c5aae427b3b9e2bd7`.

The independently reviewable [M23-NOE-T1 pull request #1407](https://github.com/Engrace-Hospice/chartwarden/pull/1407)
targets `main`; it is not a prerequisite on unmerged M40 internals. The scoped implementation commit is
`3121150f1f60afe883ca2d10dfd9062d9068c33c`.
