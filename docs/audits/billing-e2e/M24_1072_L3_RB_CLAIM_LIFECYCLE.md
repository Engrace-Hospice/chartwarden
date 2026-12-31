# M24 #1072 L3 — Room & Board claim lifecycle

**Date:** 2026-12-10
**Branch:** `feat/m24-1072-rb-claim-lifecycle`
**Main baseline:** `a1768f229f6b4512874ba94b415337f665653d72`
**L1 checkpoint:** `f017777316d544cf1f505db9dce5fcbc40d1c15b`
**L2 checkpoints:** `273a6e5e24231339970520d7adffd22fd80cc69f`, `0c0d4695f144bbbdbd348873970994425e9fe40c`
**L3 checkpoints:** `f654fa6ec8d2174dd4d48518b85f534c721ac555`, `4dc653d3484775feb20a00dd656aacae3388ee0f`, `e93a1507fa764b669569c2e7f8b341693a78d041`
**Draft PR:** [#1308](https://github.com/Engrace-Hospice/chartwarden/pull/1308)
**Disposition:** `BIL_1072_PARTIAL`. The local lifecycle safeguards and affected L1–L3 verification are complete for the implemented paths. The full repository test gate ran but has unrelated baseline and environment failures recorded below. A corrected TOB-817 line reconstruction workflow and an authoritative payer-specific adjustment completion contract remain engineering prerequisites; no external adjustment capability is claimed.

**L4 addendum (2026-12-10):** The L3 disposition above is historical. L4 implements the previously missing local TOB-817 reconstruction and review workflow for one conservative R&B-only, unchanged-day-set scenario; it does not qualify adjustment transmission, completion, settlement, or ownership transfer. See [`M24_1072_L4_REPLACEMENT_RECONSTRUCTION.md`](./M24_1072_L4_REPLACEMENT_RECONSTRUCTION.md) for current scope and checkpoint evidence.

## Lifecycle and ownership model

`rb_day.status='billed'` and `rb_day.medicaid_claim_line_id` identify the current internal financial reservation. A claim line is retained historical evidence. Neither a line pointer nor the claim state alone proves submission, payer acceptance, payment, reversal, or recoupment.

L1 remains authoritative for expected-day completeness across preview, assembly and validation. L2 remains authoritative for atomic abandonment of never-submitted drafts and safe day reclassification. Submitted claims are not eligible for L2 release.

L3 corrects the adjustment preparation boundary:

- TOB 817 preparation returns a typed refusal until an editable, safely reconstructed replacement-line workflow exists. The current editor cannot correct immutable assembled lines; creating an empty or copied 817 would misrepresent readiness.
- TOB 818 may be prepared locally only for a claim in `PAID` with matching M25 consumer history and no recorded recoupment. The void remains a DRAFT linked by `replaces_claim_id`.
- Preparing a void does not set the predecessor's `replaced_by_claim_id`, change its state, release or transfer R&B days, create payment evidence, or transmit a claim.
- The original claim is locked `FOR UPDATE` during preparation. Under that lock, a prior successor link or existing child prevents a second successor. A transaction conflict rolls back the new row and history together.
- `ACK_ACCEPTED` and `ACK_PARTIAL` are technical acknowledgment states. The M24 reducer no longer exposes replacement or void acceptance transitions without an authoritative contract.
- M25 `claim_recouped` events are consumed through the published outbox contract. M24 stores an idempotent same-state history record with remittance advice and line references. The claim stays in its prior state and the claim detail exposes `financialReconciliationRequired`; void preparation remains held. M24 does not read M25-owned tables or infer that a recoupment resolves all financial liability.

## State and ownership matrix

| Claim evidence/state | Supported operation | Current R&B owner | Result and boundary |
|---|---|---|---|
| `DRAFT`, `FAILED_VALIDATION`, `READY`, no submission evidence | L2 abandon | Released only after full L2 footprint verification and current day reclassification | Original lines/history retained; no replacement is auto-created |
| Queued, submitted, polling, timeout, uncertain | No release or adjustment completion | Original claim | Reconciliation required; no automatic retry/release is added here |
| `ACK_REJECTED` or `ACK_PARTIAL` | No L2 release; no L3 completion | Original claim | Technical response is not proof that external financial responsibility is resolved |
| `ACK_ACCEPTED` | No replacement/void completion | Original claim | 277CA-equivalent technical acceptance is not adjudication |
| `PAID`, M25 payment history, no recoupment | Local TOB 818 draft preparation only | Original claim | Draft is pending; external and financial reconciliation remain required |
| `PAID` with M25 recoupment history | No void preparation | Original claim | `financialReconciliationRequired=true`; no automatic state or ownership change |
| Replacement draft | Not currently constructible | Original claim | TOB 817 is refused until corrected line reconstruction/editing and ownership-safe validation exist |
| Authoritatively completed replacement or void | Unsupported | Original claim remains owner | No M24 completion event contract or qualified state-specific acceptance evidence is available |
| `DENIED`, disputed, reversed, or out-of-order remittance | No automatic release or adjustment completion | Original claim | Requires payer/financial reconciliation; no inferred zero balance or reversal |

## Transaction ordering and financial boundaries

The void preparation path first locks the M24 predecessor, then rechecks current version, adjudication history, recoupment history, and existing successor lineage before inserting a child and its initial claim history in the same organization-scoped transaction. It does not touch M6 facts, arrangement rows, `rb_day`, or original lines because preparation does not transfer ownership. L1/L2 retain the established M5 patient/residence → M6 admission/LOC → M24 claim → arrangement → ordered day lock discipline for day assembly and draft release.

The M25 recoupment event is a signal that financial reconciliation is required. It is not an instruction to mark M24 `VOIDED`, refund a payment, release a day, or post a financial adjustment. Duplicate event delivery uses an exact `(claim, remittance advice, remittance line)` history identity and produces no second record.

## Operator workflow

The claim detail identifies adjustment lineage on a successor and labels a TOB 818 as a local draft. It states that the original remains the R&B owner until supported payer and financial evidence exists. The Replace action is visibly disabled with an explanation. A PAID claim may open the step-up-protected local void preparation flow; recoupment evidence displays a reconciliation alert and disables that action. No UI action marks a claim accepted/paid, transmits an unqualified adjustment, or edits a day pointer.

## #1072 acceptance traceability

| Acceptance area | Implementation | Verification | Disposition |
|---|---|---|---|
| Expected eligible day completeness | L1 shared evaluator used by preview, assembly, validation | L1 evidence is recorded in `M24_1072_L1_RB_DAY_COMPLETENESS_20261209.md`; the unfiltered cumulative assembly suite passed 31 tests with 3 pre-existing pricing skips, including an excluded-day validation regression | Implemented and cumulatively verified |
| Never-submitted correction and safe release | L2 transaction-bound abandon and reclassification | L2 route, focused live scenario, rollback and concurrency evidence are recorded in `M24_1072_L2_RB_DRAFT_ABANDONMENT.md`; the unfiltered cumulative M24 assembly suite passed | Implemented and cumulatively verified for supported paths |
| Submitted/rejected/replaced/voided claims retain owner absent proof | Submitted states remain outside L2; L3 does not mutate original state or R&B pointers on void preparation | Full assembly live suite (31 pass, 3 pre-existing skips), remittance live suite (48 pass), void-preparation concurrency case | Implemented fail-closed; no adjustment completion is supported |
| Safe TOB 817 corrected representation | L4 adds a read-only preview and server-authoritative R&B-only reconstruction; predecessor ownership remains unchanged and added/removed day sets refuse | L4 route/service, independent-connection live, pure reconstruction, and UI evidence is recorded in `M24_1072_L4_REPLACEMENT_RECONSTRUCTION.md` | Implemented for the documented local preparation shape; payer completion remains unqualified |
| Safe TOB 818 local preparation | Requires `PAID` plus M25 payment history, no recoupment, current version, and no prior successor | Focused service test and live concurrent successor test | Implemented as preparation only |
| Authoritative adjustment completion and atomic day transfer | No qualified M24 adjustment completion event or payer contract is bound | State reducer has no adjustment acceptance edge; gateway remains unavailable | Not implemented; payer contract and engineering work required |
| Recoupment and financial reconciliation | M24 records M25 recoupments idempotently and exposes a hold | M25→M24 live event test; claim detail/void gate test | Implemented as unresolved evidence; no financial posting |
| Duplicate/overlapping/concurrent attempts and rollback | L1/L2 use conditional writes and transaction boundaries; L3 predecessor lock prevents child forks | L2 independent-connection assembly/submission/abandonment races and rollback assertions; L3 concurrent void preparation creates one successor | Verified for supported local operations |
| External payer qualification and production operation | No production gateway or adjustment contract activated | No vendor traffic used | Not qualified or authorized |

## Remaining L3 work and qualification limits

The implementation still needs a corrected-claim line editor/rebuilder that preserves immutable source evidence and validates any R&B day-set change without taking duplicate ownership. It also needs a payer-specific adjustment contract and owner-published completion evidence that distinguishes technical acceptance from adjudication and resolves original payment, recoupment, and successor lineage. Only then can an atomic ownership transfer or release be designed and verified.

No external claim, payer inquiry, financial posting, production migration, or vendor enrollment was performed. The synthetic M25 events used in tests are local application fixtures, not external qualification. Issue #1073, Oregon/EOCCO qualification, and payer-specific Medicaid adjustment rules remain separate.

## Original #1072 acceptance traceability

| Issue acceptance criterion | Implementation and evidence | Result |
|---|---|---|
| Pre-submission correction/abandonment and safe day release or transfer | L2 implements reasoned, versioned, transaction-bound abandonment and current-evidence day reclassification. The existing assembly service creates a separate corrected claim after release; the old claim and its financial snapshot remain historical. | Implemented and live-verified for never-submitted claims; no automatic successor is created. |
| Submitted/rejected, replaced and voided claim behavior | L2 refuses release after any submission evidence. L3 keeps the original owner through technical acknowledgments and local TOB-818 preparation. L4 prepares a local TOB-817 representation only from verified paid evidence and current facts; neither adjustment can complete without authoritative evidence. | Fail-closed protections and supported local TOB-817 preparation implemented; completed adjustment lifecycle remains incomplete. |
| Multiple/overlapping attempts, duplicate day ownership, concurrency and rollback | L1/L2 live assembly suite uses independent PostgreSQL connections for assembly, submission, abandonment, revalidation and competing abandonment; it checks one owner, stale-version refusal, repeated abandonment, sweep interaction and a forced mid-release rollback. L3 serializes competing void preparation on the original claim. | Verified for supported paths by the live PostgreSQL suites listed below. |
| Explicit operator-visible reconciliation when release cannot be proven safe | Claim details expose adjustment lineage conflicts and `financialReconciliationRequired` for M25 recoupments. The UI distinguishes a local void draft and keeps Replace disabled with an explanation. | Implemented for persisted recoupment and adjustment-preparation boundaries. No force-release or manual acceptance action exists. |
| Complete materialization of expected eligible `rb_day` rows before assembly | L1 shared evaluator feeds preview, assembly and validation; absent materialization is distinguished from ineligible or explicitly excluded dates. | Implemented in L1; cumulative assembly and focused evaluator coverage passed. |
| Live PostgreSQL proof of ownership invariants and no loss/double billing | Complete M24 assembly, R&B sweep, M24 RLS, override integrity, M25 remittance and submission-render worker suites ran against the isolated disposable PostgreSQL container using the live-suite app role. | Verified for implemented behavior; no vendor traffic or external acceptance fixture was used. |

## Cumulative L1–L3 verification

The required repository-pinned toolchain was used: `uv 0.9.10` was installed into `/tmp/chartwarden-uv-0.9.10`; the repository pin and `uv.lock` were unchanged.

| Command | Result |
|---|---|
| `bun run typecheck` | Pass: source build and all 9 test TypeScript shards plus the DOM test shard. |
| `PATH=/tmp/chartwarden-uv-0.9.10:$PATH bun run arch:fitness` | Pass: all 55 gates. The first run found a stale M24 version in `docs/modules/README.md` and stale generated injection-coverage evidence; both were corrected, then the full gate stack passed. |
| `CHARTWARDEN_TEST_DATABASE_URL=<private disposable PostgreSQL URL> bunx vitest run apps/backend/__tests__/m24-claim-line-assembly.live.test.ts` | Pass: 31 passed, 3 existing `requires qualified pricing` skips; no name filter. Runs the registered M24 claim route and real service composition with the NOBYPASSRLS app role. Includes a regression proving validation accepts a complete claim when its date range also contains a legitimate excluded day row. |
| `bun run test:m24:rb-day-sweep:live` | Pass: 12/12. |
| `bun run test:rls:live:m24` | Pass: 108/108 using the live app role. |
| `bun run test:m24:remittance-feedback:live` | Pass: 48/48, including idempotent recoupment history, original-owner retention, concurrent void preparation and mismatched successor identity quarantine. |
| `bun run test:m24:override-integrity:live` | Pass: 14/14. |
| `bun run test:f144:render-requests:live` | Pass: 11/11; the unqualified Medicaid route refuses before adapter dispatch or acknowledgment rendering. |
| `bunx vitest run apps/backend/__tests__/m24-rb-assembly-integrity.test.ts apps/backend/__tests__/m24-payer-readiness-write-service.test.ts packages/medicaid-adapters/__tests__/machines.test.ts apps/web/src/modules/24-billing-medicaid/claim-editor-surveyor-link.dom.test.tsx` | Pass: 72 tests across payer-readiness writes, assembly-integrity rules, claim machine and claim-editor DOM tests. |
| `bunx vitest run apps/backend/__tests__/rb-day-lifecycle.test.ts` | Pass: 3/3. |
| `bunx vitest run apps/web/src/modules/24-billing-medicaid/claim-workbench-abandon.dom.test.tsx apps/web/src/modules/24-billing-medicaid/claim-editor-surveyor-link.dom.test.tsx` | Pass: 16/16. Covers lost abandonment response, refreshed list and unknown outcome state; both admission-end blocker messages; state-accurate successor links; and the fresh step-up return restoring selection/reason for confirmation without automatic submission. |
| `bun run check:boot:platform` | Pass: backend booted with `DATABASE_PLATFORM_URL`; `/health` returned 200 and the outbox relay polled. |
| `bun run openapi:check`; `bun run client:check` | Pass: OpenAPI current at 2169 routes; generated TypeScript client matches. |
| `bun run arch:migration-numbering`; `bun run arch:migration-compat` | Pass: 841 migrations have unique claimed ordinals apart from frozen historical pairs; all 231 post-1288 migrations declare valid compatibility. No migration was added. |
| Changed-file `bunx biome check` | Pass: no errors; six existing advisory warnings remain in `write-service-drizzle.ts`; changed React files format and lint clean. |
| `bun run harness:phi-scan <six changed implementation/test paths>` | Pass: 6 files clean. |
| `bun run test` | Fail after 7,984.19 seconds: 3,176 test files passed, 7 failed, 574 skipped; 65,093 tests passed, 8 failed, 10,437 skipped, 16 TODO. The failures are listed below. |
| `bunx vitest run` on the seven failed files from the full run | 5 files failed, 2 passed; 6 tests failed, 110 passed, 13 skipped. The two UI failures from the long run passed in isolation; the remaining failures reproduced. |

The final code review found and corrected two High defects: validation compared all date-range `rb_day` rows with only this claim's billed-day count, incorrectly rejecting legitimate extra day rows; it now verifies that every line's own day ID resolves while the shared evaluator still checks the full range. The workbench's new abandonment step-up gate lacked a recovery flow; it now redirects through the shared step-up ceremony and restores the visible selection and reason for a fresh operator confirmation. A React review also found stale adjustment-lineage wording for submitted successors; the page now describes draft and non-draft states accurately. Focused live and DOM regressions cover these changes. Earlier React findings about unknown network outcomes and admission-end guidance remain fixed as described above.

The security and compliance reviews found one remaining Medium data-minimization issue: the M24 recoupment consumer receives the full M25 `claim_recouped` event, including patient-linked and amount fields, although it uses only claim/advice/line IDs. The extra fields are neither persisted nor logged by M24. A future M25-specific minimized event projection should narrow that consumer boundary; this is documented as a residual limitation and does not change claim state or ownership behavior. The compliance review found no Critical or High issue and no new PHI path. No control row changed; the implementation strengthens the existing CW-AC-01 and CW-AC-02 boundaries.

All live PostgreSQL commands used the disposable `cw-m24-1072-l3-pg` container on port 55457 with the suite's `NOBYPASSRLS chartwarden_app` role. The tests were run sequentially against that database. `bilch1t`, `bilch2r1`, production databases, vendor credentials and external payer endpoints were not accessed. No environment variable or migration was added.

### Full repository test failures

The full `bun run test` command executed to completion. Its eight failed tests were in seven files, none of which are changed by this branch:

- `apps/web/src/modules/36-messaging/clinical-link-composer.dom.test.tsx`: the composer clinical-link selection test timed out under the full run. It passed in the isolated rerun.
- `apps/web/src/modules/09-assessments/wounds/visit-wounds-panel-recorded.dom.test.tsx`: the recorded-status assertion returned `false` under the full run. It passed in the isolated rerun.
- `scripts/__tests__/harness-tool-options-live-wave11.test.ts`: the `pnpm` and `pnpm dlx` probes failed because Corepack tried to download pnpm 12.28.0 through `http://127.0.0.1:1`; one probe timed out and the other reported the unreachable registry. This is a local toolchain/network prerequisite, not an L3 code failure.
- `scripts/__tests__/check-live-suite-coverage.test.ts`: its expected deferred list contains only `test:e2e:intake-operational`, while the actual list also contains the registered `test:m23:bilch1t-qualification:live` deferral. This branch does not modify the package scripts or live-suite coverage gate.
- `apps/backend/__tests__/m02-rust-bridge-wiring.test.ts`: its source-text regex expects the Rust bridge to be the final argument to `mountAuthorizationRoutes`; the current call also passes synthetic billing preparation and LOC guard dependencies. The branch does not modify this route composition or test.
- `apps/backend/__tests__/onboarding-wiring.test.ts`: its source-text regex expects a bare `createOrganizationStageReader(readOrganizationStatus!)` call, while the current reader also receives synthetic-test boundary options. The reader is still passed into the authenticate hook and identity routes. The branch does not modify this composition or test.
- `apps/backend/__tests__/note-closure-gate-routes.test.ts`: its patient-safety family allowlist leaves `GET`, `POST`, and `POST .../corrections` routes under `/api/v1/encounters/:encounterId/in-home-respite` unclassified. This is an unrelated existing route-classification gap and is not changed in this PR.

The isolated rerun command covered those seven files and reported five failed files, two passed files, six failed tests, 110 passed, and 13 skipped. The two non-reproducing UI failures therefore remain recorded as full-run-only failures rather than being counted as confirmed regressions. The three route/composition assertions and the live-suite deferral assertion reproduce on the current branch; no files they inspect are changed here. The M24 affected tests, typecheck, all architecture fitness gates, and compliance checks passed. The full repository test gate is not green, so this PR remains Draft.

## L4 cumulative checkpoint

L4 supersedes only the TOB-817 local reconstruction blocker. Its supported shape, refusal matrix, ownership model, UI workflow, and current verification are recorded in [`M24_1072_L4_REPLACEMENT_RECONSTRUCTION.md`](./M24_1072_L4_REPLACEMENT_RECONSTRUCTION.md). The L4 typecheck, all 55 architecture gates, and affected live/API/UI suites pass. No payer-specific replacement completion, financial settlement, or final R&B ownership transfer is implemented. The #1308 PR remains Draft while the full repository test campaign remains red (the reproducible main-baseline tests are tracked in [#1312](https://github.com/Engrace-Hospice/chartwarden/issues/1312)) and payer-specific completion evidence remains outstanding.
