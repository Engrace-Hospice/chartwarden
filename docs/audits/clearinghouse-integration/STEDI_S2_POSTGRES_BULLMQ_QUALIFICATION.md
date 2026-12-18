# STEDI-S2 — Portable PostgreSQL/BullMQ Worker Qualification

**Disposition: `STEDI_S2_WORKER_BLOCKED`**

**Review date:** 2026-12-18

## Scope and starting state

S2 began on `feat/billing-stedi-test-qualification` at
`6529ebbb20b5f205fd4b5e47c06b88cd68ab4aaf`, matching the published PR #1301 head. The worktree was
clean. PR #1301 was open and Draft, based on the qualified main checkpoint
`c40e8c16f34637b8517b9fc8e10935a73e17a74e`.

The live PostgreSQL/BullMQ campaign was not started. Current domain rules and runtime guards do not
permit a truthful successful synthetic claim fixture under the S2 constraints. Proceeding by seeding
a `READY` claim, accepting an unverified NOE, skipping a bound physician check, or dispatching a
known-blocked `VALIDATING` claim would misstate the qualification and bypass the required controls.
No production code, test, migration, or runtime configuration was changed in this lot.

## Verified implementation boundaries

### Claim eligibility

The frozen default billing registry includes both `noe_timeliness_5d` and
`physician_credentials_active` (`packages/billing/src/rules/index.ts`). The former blocks a claim
unless the effective NOE is accepted. The latter requires a physician license confirmed unexpired
across service dates. The current M23 clinical-participant adapter always sets
`licenseUnexpiredOnServiceDates` to `false`: M40 records the states held but has no expiry date to
support that determination (`apps/backend/src/modules/23-billing-medicare/services/claim-assembly-seam-adapters.ts`).
Thus a normal validation with the MDM resolver bound cannot approve the requested claim today. The
[S1 audit](./STEDI_S1_CLIENT_TEST_JOURNEY_AUDIT.md) separately records the NOE and physician blockers
in the historical synthetic preparation; that historical record was not reopened or changed here.

The claim validation service moves `VALIDATING` to `READY` only when there are no unresolved blocking
failures. By comparison, `authorizeSyntheticClaimSimulation` and the Stedi worker currently accept a
claim in either `VALIDATING` or `READY`. Using that permissive state to prove a successful dispatch
would send a claim whose eligibility is unresolved, so it was not used as a substitute for the
requested normal validation. The [F4G record](./STEDI_F4G_VERIFICATION_GAP_DISPOSITION.md)
documents the earlier live-suite limitation and did not authorize access to its historical local
fixture.

### Runtime and queue composition

`syntheticStediTestRuntimeAllowed` is bound to the historical local PostgreSQL identity
`127.0.0.1:55441/bilch2r1` and Redis identity `127.0.0.1:55442/2`. Those checks were preserved; no
protected service or database was accessed. A portable fixture needs an in-process test composition
capability bound to the task-owned database, Redis instance, and intercepted transport. It must not be
selectable from environment configuration, API input, or a queue payload, and ordinary application
bootstrap must continue to omit it. This seam has not been implemented.

The current Stedi live suite registers the real `registerM23ClaimSubmissionWorkers` BullMQ consumer
and waits for a BullMQ job. Its test-specific `jobs.enqueue` adapter calls `queue.add` directly. The
normal M23 submission path uses `buildM23SubmissionQueuePort` and
`buildM23SubmissionRequestConsumer` to hand committed outbox events to BullMQ. The current test
therefore does not prove the canonical producer-to-worker path requested by S2.

## Focused offline verification

Four existing test files ran with Node 24.22.2 inside a bubblewrap network namespace. The checkout
was read-only, the process had a temporary empty HOME, and `/home/jacob` was not mounted, so the
workspace `.env` symlink target and private credential directory were unavailable. No environment
credentials were loaded.

| Test file | Result |
| --- | ---: |
| `apps/backend/src/modules/23-billing-medicare/__tests__/claim-validation-context-port.test.ts` | Passed |
| `apps/backend/src/modules/23-billing-medicare/__tests__/validation-service.test.ts` | Passed |
| `apps/backend/src/modules/23-billing-medicare/services/synthetic-claim-transport.test.ts` | Passed |
| `packages/billing/__tests__/notice-late-noe.test.ts` | Passed |
| **Total** | **4 files, 50 passed, 0 failed** |

An initial invocation through Bun selected the system Node 18 runtime and failed during Vitest
startup (`node:crypto` lacked the `hash` export required by the installed Vitest). No test assertion
ran in that attempt. The corrected Node 24 isolated run above passed.

The six Stedi-specific PostgreSQL/BullMQ scenarios were not run. No live test suite was launched,
so there were no suite-generated skips. No PostgreSQL or Redis resource was created, and no
migration, queue, or persisted worker response was exercised in this lot.

## S2 acceptance matrix

| Requirement | Result | Evidence / limitation |
| --- | --- | --- |
| Fully synthetic portable fixture reaches eligibility through normal rules | **Blocked** | Required accepted NOE evidence is unavailable in the disposable fixture; the bound M40 path cannot confirm license expiry. No `READY` state was seeded. |
| Unique disposable PostgreSQL with `chartwarden_app` / `NOBYPASSRLS` | **Not run** | A live worker run without a legitimately eligible claim would not satisfy the acceptance criterion. |
| Isolated Redis/BullMQ and canonical application producer | **Not run** | Existing suite uses direct `queue.add`; the canonical outbox queue producer was not adapted. |
| Registered application M23 worker consumes job | **Existing code only** | Existing suite registers the real worker, but it was not run on a portable task-owned stack. |
| Durable authorization, protected artifact, response persistence/readback | **Not qualified in PostgreSQL** | Prior intercepted/unit coverage remains as documented in F4/F4G; it does not replace this live path. |
| Authorization, ambiguity, replay, rejection, and production refusal matrix | **Not run on PostgreSQL/BullMQ** | No database/queue campaign was executed. |
| Genuine Stedi request / claim POST | **0** | None authorized or attempted. |

## Smallest prerequisites for a credible worker qualification

1. Provide a supported, auditable way for normal M23 validation to establish date-bounded physician
   license validity. The current M40 adapter cannot report it, and tests must not replace it with a
   permissive MDM stub.
2. Define an explicitly synthetic NOE test-data contract that does not represent fabricated payer
   evidence as a genuine filing or acknowledgment. Until such an accepted-state fixture exists,
   `noe_timeliness_5d` correctly blocks billing.
3. Add a test-only in-process runtime composition seam bound to unique PostgreSQL/Redis identities and
   an intercepted transport. Preserve the existing production and historical local guards by
   default; do not add an environment-variable override.
4. Adapt the test to use the canonical M23 outbox-to-BullMQ producer and registered worker, then
   exercise the required authorization, persistence, ambiguity, replay, rejection, and production
   refusal cases against the disposable stack.

Other assembly prerequisites documented in F3/S1 remain applicable, including provider-specific
Medicare routing, tenant rate and sequestration data, billable encounters, and any applicable clinical
evidence. Those inputs must be supplied through repository-supported workflows or truthful synthetic
fixtures; no rules should be skipped to make the claim pass.

## Preservation and request accounting

- No access to `bilch2r1`, `bilch1t`, or `bil_e2e_local`; no protected database, Redis, volume, artifact,
  credential, or migration ledger was read or changed.
- No disposable infrastructure was created, so no cleanup was needed.
- No API credentials were loaded. No Stedi, payer, or healthcare request was made; external request
  count **0**, new POST count **0**.
- Protected refs were unchanged: Billing Access `1986b0cbfb85d849cb0e4d0ac79660f253e5c0ec`, E2E
  `66fe8992afb86fcb525276bf9e5e4025d51b0475`, Room & Board `e19f08103a37b3924b5021565bcd48c0f3f87fa6`,
  and `develop` `e9234055e30bf12790f2acdbec3744be8aab099f`.
- The three original stash identities remained present: `b3dbfd747251c3962b2890401f3c4e680551bdff`,
  `57288f430de53930a9e27c8f7545ca451b9c601d`, and
  `8daf55e7660fd04f92fd845c5aae427b3b9e2bd7`.
- PR #1301 remains Draft. This record does not qualify Stedi application-worker dispatch and does not
  change the F4/F4G merge-readiness disposition.
