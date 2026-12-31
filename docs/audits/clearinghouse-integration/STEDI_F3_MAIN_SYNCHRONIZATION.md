# STEDI-F3 main synchronization and merge-scope review — 2026-12-18

> **BIL-INT2C migration allocation update (2026-12-31):** The synchronized PR #1301 source now uses
> `1638_m23_stedi_test_authorization_artifact.sql`,
> `1639_m23_stedi_test_artifact_audit.sql`,
> `1640_m23_stedi_test_response_evidence.sql`,
> `1641_m23_stedi_test_report_evidence.sql`, and
> `1642_m23_stedi_test_definer_search_path_and_fk_index.sql`. These are filename-only moves from
> 1613–1617; all five SQL file SHA-256 digests are unchanged. The read-only deployed ledger has no
> Stedi migration row at either the prior or final ordinal. The four exact checksum-verified legacy
> aliases from 1605–1608 now resolve to 1638–1641 through `scripts/db/migrate.ts`; they are retained
> for the historical isolated qualification ledger and are not applied here. The 1637 slot is reserved
> for M40 PR #1406, so #1301 remains ordered after #1406. Current main also uses compliance IDs 57–60;
> the Stedi evidence row is now CW-AC-61. The original report below records the prior source snapshot.

**Disposition:** `STEDI_F3_INTEGRATION_READY`. The local Stedi branch now contains the fetched
`origin/main` by a normal merge, the migration ordinals remain distinct, focused offline checks
passed, and the reviewed branch diff remains bounded to Stedi synthetic qualification and its
supporting evidence. This is a local merge candidate only: PR #1301 remains Draft and no remote PR
or issue state was changed.

## Repository and reference record

Repository: `/home/jacob/Desktop/Programmation/WardenX/wardenx`.

| Reference | Before merge | After merge |
|---|---|---|
| Branch | `feat/billing-stedi-test-qualification` | same |
| Local HEAD | `5c1c4dd5082c95e150d3759d17affa930e60824e` | `f403ac5bcea0d247a97735eaf702e9f6536d2cda` |
| Published PR #1301 head | `5500678097d8806ec72a693b7f29ef778e972993` | unchanged; not pushed |
| PR base | `main` at `f6d2a1f249cc093dc7b4719640c0303b2e02c79a` when inspected | remote state unchanged |
| Fetched `origin/main` | previous tracking checkpoint `a8b083009213d28ed81014c25a9fb3766c540f3d` | `c40e8c16f34637b8517b9fc8e10935a73e17a74e` |
| Merge base | `f6d2a1f249cc093dc7b4719640c0303b2e02c79a` | two-parent merge |

The merge commit parents are the starting Stedi HEAD and fetched main, in that order. The published
branch was ten commits behind the local branch before synchronization. After merging main, local
HEAD is 88 commits ahead of the unchanged published tracking reference; this includes the ten
unpublished Stedi commits and main history incorporated by the merge. No rebase, reset, squash,
force update, push, cherry-pick, or worktree creation occurred.

At preflight PR #1301 was open and Draft on the expected head/base. PR #1308 remained open and Draft
on `feat/m24-1072-rb-claim-lifecycle`; its local branch was not changed. Issue #727 remains open.
These remote states were read only.

## Incoming main and conflicts

The fetched main checkpoint is commit `c40e8c16f34637b8517b9fc8e10935a73e17a74e`
(`test: fix the nginx portal list and three CI test races (#1402)`). The merge included 77
first-parent main commits since the merge base. Review covered the actual incoming changes to
credential and encryption handling, environment validation, M23 tests and worker wiring, shared
billing and artifact code, deployment and CI policy, architecture/compliance enforcement, and
migrations. Main introduced migrations 1618–1623; none uses a Stedi ordinal.

Three content conflicts were resolved and regression-checked:

| File | Incoming main behavior | Stedi branch behavior | Resolution and regression coverage |
|---|---|---|---|
| `apps/backend/__tests__/onboarding-wiring.test.ts` | Asserted the M23 application notice service wiring, including the dispatch guard | Added assertions around the synthetic Stedi test access wiring | Kept main's stronger parser assertions and verified both `outbox` and `guardGoLiveOnBillingWrite` in the `buildM23ApplicationNoticeWriteService` arguments. Onboarding wiring test: 5 passed. |
| `docs/README.md` | Added/updated main's notification audit references | Added the STEDI-F2C evidence index row | Retained main's current content and retained the F2C row. Documentation index checks passed. |
| `scripts/check-compose-policy.ts` | Validated the production backend environment contract | Annotated the synthetic Stedi Test-only runtime setting | Preserved both the Stedi Test-only annotation and main's `BACKEND_ENTRY`/production environment-contract verification. Compose policy check passed. |

No blanket ours/theirs resolution was used. There are no unresolved index entries or conflict
markers in the final tree. The two changed-file Biome formatting findings discovered during review
were corrected in `apps/backend/__tests__/synthetic-billing-test-access.test.ts` and
`apps/web/src/shell/onboarding-stage.test.ts`.

## Migration reconciliation

The Stedi branch retains its established sequence 1613–1617. Main's incoming 1618–1623 sequence is
independent and was preserved unchanged. The ordinal check reported unique ordinals except for 21
pre-existing frozen migration pairs; the existing 789 missing ordinals are warnings, not newly
introduced collisions. The compatibility check reported 246 new migrations from 1288 with valid
compatibility declarations and 610 grandfathered migrations.

The migration runner's compatibility aliases remain narrow and checksum-verified: the historical
renames associated with Stedi's 1613–1616 files are adopted only after their recorded SQL checksum
matches the canonical file. The runner does not accept an ordinal-only match or a general checksum
bypass. Migration 1617 remains the forward migration. Existing migration compatibility tests
passed. No database was opened or changed, and the old migration 1598 discrepancy remains
untouched.

SHA-256 identities checked for the Stedi files:

| Migration | SHA-256 |
|---|---|
| `1613_m23_stedi_test_authorization_artifact.sql` | `c66a3d9a3f9a0b82be0deb451132f1673ac1313d87236cc39ef071321c81d51f` |
| `1614_m23_stedi_test_artifact_audit.sql` | `d19a320fea1e3a8a208ca99a5bdd19c5d3f0540f8f5a34d428de95339ccd71e2` |
| `1615_m23_stedi_test_response_evidence.sql` | `e5fc6186225778d55d07bee51643d53128502dc1d88230f90c6f08d4e6a882c1` |
| `1616_m23_stedi_test_report_evidence.sql` | `fb4e54e6943edbb4e2f599783b8c6ec51ad8ebfd17c784b87c323c99f9cc474b` |
| `1617_m23_stedi_test_definer_search_path_and_fk_index.sql` | `c77485bf704ce4fcd20af90ba280a9c2660cb73d4f11d820b48e71c58764e8ff` |

SHA-256 identities of main's incoming migrations:

| Migration | SHA-256 |
|---|---|
| `1618_m36_emergency_guards_allow_message_destruction.sql` | `4d798f6f98746fc9e5101e410cbe2eec065fab4c297b4c58291542872845f77d` |
| `1619_m18_evv_reseal_coords_ring_value.sql` | `70506b584d18e3d53ebe55000aedf8aba2dcf62d00a24bb026aec3c1364ab00a` |
| `1620_m1_provider_entity_audit_scrub.sql` | `826c199578d24380d73504a194d8bf4a35886545e7fc2836182be31031a8a72d` |
| `1621_m36_attachment_strip_rewrite.sql` | `88157ed154a87133e4dc7386c2489a718d3f2d5909f3a95fb3917cd912d95c7a` |
| `1622_m37_rn_coverage_episodes.sql` | `1f8d4c4202f3d51d9a9f3588b30252ea9b71b8a68979688ac6baff160bf92618` |
| `1623_m36_attention_episode_index.sql` | `4c8994d2977420b9d4e92b0937b4554fda1706f1bf24fc02d27c9341c611d547` |

The 1618 on fetched main is the M36 emergency-guard migration, not the unfinished Billing Access
branch's migration. No migration 1618 from that branch was imported. Migrations 1613–1618 from the
historical qualification databases were not inspected or replayed; persistent environments
`bilch2r1`, `bilch1t`, and `bil_e2e_local` were not accessed.

## Final PR diff inventory

At the merge commit, the complete branch diff against fetched `origin/main` was 108 paths (16,750
insertions and 272 deletions). This F3 report adds one new path and updates two documentation index
paths already in that diff, bringing the final PR diff to 109 paths. The 108 merge-commit paths are
listed once below; the additional path is this report itself. The scope is Stedi synthetic
qualification, its M23 evidence path, guards, compatibility support, tests, and dated records; no
Claim.MD, Billing Access, PR #1308, Medicaid, or unrelated feature branch was merged.

### 1. Production application code (16)

- `apps/backend/src/bootstrap/onboarding-org-gate.ts`
- `apps/backend/src/bootstrap/synthetic-billing-test-access.ts`
- `apps/backend/src/index.ts`
- `apps/backend/src/modules/23-billing-medicare/jobs/application-worker-runtime.ts`
- `apps/backend/src/modules/23-billing-medicare/jobs/claim-submit-types.ts`
- `apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-submission.ts`
- `apps/backend/src/modules/23-billing-medicare/jobs/m23-jobs.ts`
- `apps/backend/src/modules/23-billing-medicare/jobs/stedi-test-claim-worker.ts`
- `apps/backend/src/modules/23-billing-medicare/routes/read-service-drizzle.ts`
- `apps/backend/src/modules/23-billing-medicare/routes/read-service.ts`
- `apps/backend/src/modules/23-billing-medicare/services/claim-837i-loader.ts`
- `apps/backend/src/modules/23-billing-medicare/services/stedi-test-submission-artifact.ts`
- `apps/backend/src/modules/23-billing-medicare/services/stedi-test-submission-response.ts`
- `apps/backend/src/modules/23-billing-medicare/services/synthetic-claim-transport.ts`
- `apps/web/src/modules/23-billing-medicare/acknowledgments-timeline.tsx`
- `apps/web/src/shell/onboarding-stage.ts`

The synthetic worker and Test transport are present in application source, but are not automatically
activated by merge. They remain subject to the durable authorization and exact synthetic Test
runtime checks described below. Production Stedi selection, credentials, account activation, and
live dispatch are not enabled by this branch.

### 2. Database migrations and compatibility infrastructure (10)

- `packages/db/migrations/1613_m23_stedi_test_authorization_artifact.sql`
- `packages/db/migrations/1614_m23_stedi_test_artifact_audit.sql`
- `packages/db/migrations/1615_m23_stedi_test_response_evidence.sql`
- `packages/db/migrations/1616_m23_stedi_test_report_evidence.sql`
- `packages/db/migrations/1617_m23_stedi_test_definer_search_path_and_fk_index.sql`
- `packages/db/src/schema/billing/index.ts`
- `packages/db/src/schema/billing/stedi-test-submission-artifact.ts`
- `packages/db/src/schema/billing/stedi-test-submission-response.ts`
- `packages/db/src/schema/billing/synthetic-claim-transport-authorization.ts`
- `scripts/db/migrate.ts`

### 3. Shared clearinghouse library code (12)

- `packages/x12-837-client/src/clearinghouse/__fixtures__/stedi-single-institutional-probe.x12`
- `packages/x12-837-client/src/clearinghouse/stedi-contract-qualification.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-readonly-get-budget.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-single-institutional-probe.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-277ca-raw.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-277ca-report.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-original-837-discovery.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-standalone-reconciliation.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-temporary-document.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-transaction-discovery.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-transport.ts`
- `packages/x12-837-client/src/index.ts`

### 4. Standalone qualification tooling (9)

- `scripts/lib/stedi-payer-preflight.ts`
- `scripts/prepare-stedi-single-institutional-probe.ts`
- `scripts/qualification/reconcile-stedi-f2c-original-837i.ts`
- `scripts/qualification/reconcile-stedi-t1-r1-reconcile-r1.ts`
- `scripts/qualification/reconcile-stedi-t1-r1.ts`
- `scripts/qualification/stedi-f2b-r1-campaign.ts`
- `scripts/qualification/stedi-f2b-r1-envelope.ts`
- `scripts/qualification/stedi-f2c-original-837i-campaign.ts`
- `scripts/run-stedi-contract-test.ts`

The F2B-R1 and F2C runner paths are one-use, explicitly scoped qualification tooling. The failed
F2B-R1 invocation and deferred F2C retrieval remain documented below; retaining their offline
security and campaign controls does not qualify either raw artifact path.

### 5. Automated tests (30)

- `apps/backend/__tests__/billing-medicare-inject.test.ts`
- `apps/backend/__tests__/m23-clearinghouse-credential.test.ts`
- `apps/backend/__tests__/m23-clearinghouse-stedi-route.test.ts`
- `apps/backend/__tests__/m23-synthetic-stedi-test.live.test.ts`
- `apps/backend/__tests__/synthetic-billing-test-access.test.ts`
- `apps/backend/src/modules/23-billing-medicare/__tests__/claim-837i-loader.test.ts`
- `apps/backend/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.test.ts`
- `apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-submission.test.ts`
- `apps/backend/src/modules/23-billing-medicare/services/synthetic-claim-transport.test.ts`
- `apps/web/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.dom.test.tsx`
- `apps/web/src/shell/onboarding-stage.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-conformance.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-contract-qualification.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-readonly-get-budget.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-sandbox-contract.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-single-institutional-probe.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-277ca-raw.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-277ca-report.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-original-837-discovery.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-standalone-reconciliation.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-temporary-document.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-test-transaction-discovery.test.ts`
- `packages/x12-837-client/src/clearinghouse/stedi-transport.test.ts`
- `scripts/__tests__/check-live-suite-coverage.test.ts`
- `scripts/__tests__/deploy-env-validation-step.test.ts`
- `scripts/__tests__/migrate-orphans.test.ts`
- `scripts/__tests__/stedi-f2b-r1-campaign.test.ts`
- `scripts/__tests__/stedi-f2b-r1-envelope.test.ts`
- `scripts/__tests__/stedi-f2c-original-837i-campaign.test.ts`
- `scripts/__tests__/stedi-payer-preflight.test.ts`

### 6. Sanitized documentation and evidence (20 at merge commit)

- `audit/implementation-status/IMPLEMENTATION_STATUS.md`
- `audit/implementation-status/implementation-status.json`
- `compliance/controls.yaml`
- `docs/README.md`
- `docs/adr/ADR-0053-clearinghouse-transport-port.md`
- `docs/audits/clearinghouse-integration/BIL_INTEGRATION_02A_MIGRATION_COMPATIBILITY.md`
- `docs/audits/clearinghouse-integration/README.md`
- `docs/audits/clearinghouse-integration/STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md`
- `docs/audits/clearinghouse-integration/STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md`
- `docs/audits/clearinghouse-integration/STEDI_F1_REQUEST_EVIDENCE_20261217.md`
- `docs/audits/clearinghouse-integration/STEDI_F2A_SECURE_DOWNLOAD_QUALIFICATION.md`
- `docs/audits/clearinghouse-integration/STEDI_F2B_R1_RAW_277CA_RECOVERY.md`
- `docs/audits/clearinghouse-integration/STEDI_F2B_RAW_277CA_RETRIEVAL.md`
- `docs/audits/clearinghouse-integration/STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md`
- `docs/audits/clearinghouse-integration/STEDI_F3_MAIN_SYNCHRONIZATION.md` (added after the merge-commit inventory above)
- `docs/audits/clearinghouse-integration/STEDI_QUESTIONS_20261008.md`
- `docs/audits/clearinghouse-integration/STEDI_QUESTIONS_TO_SEND_20261025.md`
- `docs/audits/clearinghouse-integration/STEDI_SANDBOX_FINDINGS_20261009.md`
- `docs/audits/clearinghouse-integration/STEDI_SANDBOX_RUNBOOK_20261025.md`
- `docs/audits/clearinghouse-integration/STEDI_TRANSPORT_CONTRACT_20261011.md`
- `docs/audits/clearinghouse-integration/STEDI_WRITTEN_CONFIRMATION_20261209.md`

### Supporting configuration, generated status, and guard tooling (11)

- `.env.example`
- `architecture/module-manifest.cjs`
- `architecture/module-manifest.ts`
- `package.json`
- `scripts/check-compose-policy.ts`
- `scripts/check-live-suite-coverage.ts`
- `scripts/check-tenancy.ts`
- `scripts/db/lib/api-session.ts`
- `scripts/db/seed-mdm.ts`
- `scripts/db/seed-scenario-admission-outcomes.ts`
- `scripts/db/seed-wage-index.ts`

These support local synthetic qualification, module wiring, and offline enforcement. No private
environment file or credential value is part of the diff. No change from the Billing Access branch
or PR #1308 appears in this inventory.

## Runtime containment and evidence limits

The application synthetic Stedi Test path remains fail-closed. Runtime qualification requires the
exact development worker/API context, fixed local qualification database and Redis binding, the
separate Test runtime flag, Test attestation and fixed Engrace qualification references. The generic
production vendor selector must not select Stedi for an existing tenant; the Test worker path does
not supply production credentials and its transport defaults to a blocking implementation unless
the isolated Test transport is explicitly injected. The production compose/environment contract
does not pass the qualification-only Test runtime flag. The synthetic path does not start merely
because these changes are merged.

The account-specific S3 hostname is limited to the standalone Engrace Test qualification binding
and its exact-host tests. It is not a global production allowlist. Shared application retrieval
still lacks a tenant-bound account-host configuration contract and must remain unavailable for that
account-specific host until such a contract is separately designed and approved. Stedi has not
confirmed long-term hostname stability.

Authorization remains bound to tenant/provider/claim/account/usage, claim version and artifact
digest, operator grant and expiry, revocation, idempotency, and ambiguous-send evidence. Retrieval
does not establish payer acceptance or payment. An uncertain submission is not automatically
resent. Raw artifacts stay behind the protected storage contract; account and Test/Production
separation are retained.

The F2C disposition remains `STEDI_F2C_RETRIEVAL_DEFERRED`: one genuine Test-mode List Transactions
GET returned HTTP 200 and included an outbound 837 record with the expected PCN, but candidate
correlation was refused. The retained evidence cannot distinguish a processing-timestamp mismatch
from an X12 control-number mismatch. No execution was selected, no File Execution Input or storage
GET occurred, no original 837I was downloaded, and exact-byte comparison was not performed. F2C
made zero POST requests. Do not relax correlation or retry F2C.

F2B raw 277CA retrieval remains unqualified. The F2B-R1 runner stopped before creating its journal
or lock; the precise preflight cause remains unknown, and the authorized R1 invocation made zero
GET and zero POST attempts. Earlier F2B request records and the consumed reservation with unknown
wire outcome remain as documented. Do not reopen F2B or infer raw retrieval success from the
previously recovered structured report.

## Issue #727 and proposed PR disposition

Issue #727's actual acceptance criteria are: written answers to the specified Stedi questions, a
recorded synthetic sandbox transport execution, and live sending remaining disabled. The dated
written support response and the retained written-answer matrix satisfy the answer criterion; the
2026-12-11 Test approval record documents the synthetic transport execution and correlated
structured 277CA; the current runtime/configuration review shows live sending remains disabled.
The retrieved structured report is clearinghouse-stage evidence, not payer adjudication or payment.

The integrated-account/reseller response is vendor guidance: Stedi recommends Integrated Accounts
with OAuth when each independent organization needs its own account boundary, while an authorized
reseller arrangement can serve multiple hospice organizations. OAuth approval/scopes, stable
runtime identities, provider attribution, tenant-choice policy, and applicable legal review remain
internal product/security/legal decisions. They do not negate the issue's stated criteria.

**Proposed disposition:** maintainers may close #727 after reviewing these records because its
original narrow acceptance criteria are satisfied. Keep raw 277CA and original 837I API retrieval,
application-worker dispatch, ERA, NOE/NOTR, enrollment, and production activation as separate
follow-up qualifications. No issue state was changed.

The branch can proceed as a local PR #1301 merge candidate with the explicit limitation that raw
artifact recovery is deferred and application-wide account-bound retrieval is not qualified. Do
not describe F2B/F2C as successful retrieval, mark the PR ready, or claim production artifact
retrieval qualification.

### Proposed PR description update (draft only)

> Adds a tightly gated synthetic Stedi Test qualification path with durable authorization, protected
> submission/response evidence, bounded read-only reconciliation tooling, and the account-scoped
> presigned-download security checks. The dated Test run records one synthetic 837I submission and a
> correlated structured 277CA; it does not establish payer adjudication or payment. F2A's download
> controls were verified offline. Raw 277CA retrieval remains deferred after the F2B-R1 preflight
> refusal, and original outbound 837I retrieval remains deferred after F2C's bounded candidate
> correlation refusal. No live production sending, enrollment, ERA polling, NOE/NOTR transmission,
> or production account activation is enabled by this change.

## Focused verification and isolation

Focused tests used synthetic fixtures and intercepted transport. Test processes ran with an empty
explicit environment, `BUN_OPTIONS=--no-env-file`, network namespace disabled with `bwrap
--unshare-net`, the private credential directory masked, and no credential values inspected. The
default route count in the isolated test namespace was zero. This records the test sandbox setup;
it makes no claim about host-wide network isolation. No healthcare/vendor request was made during
F3.

| Check | Result |
|---|---|
| Stedi transport, artifact, reconciliation, campaign and migration/env-focused suites | 21 files; 375 passed, 2 skipped |
| M23/backend focused suite | 10 files; 131 passed |
| Synthetic billing/web focused tests | 4 files; 77 passed; the DOM test was rerun under local Node v24.22.2 after Bun's Vitest worker failed to launch/close it |
| Unique focused test total | 35 files; 584 passed, 2 skipped; no assertion failures |
| `tsc -b packages/x12-837-client scripts --pretty false` | Passed |
| `tsc -b apps/backend --pretty false` | Passed |
| Combined TypeScript build | Exceeded 60 seconds and was terminated without diagnostics; both component builds above passed separately |
| Changed-file Biome | 80 code/config files checked; no errors; 28 warnings and 1 info |
| Migration numbering/compatibility | Passed: unique ordinals except the existing 21 frozen pairs; 246 compatibility-declared new migrations valid, 610 grandfathered |
| Compose policy / production backend env contract | Passed |
| Manifest mirror, queue names, outbox bindings, live-suite coverage, route reachability, architecture sync, compliance controls | Passed |
| Architecture docs/module docs/ADR docs | Passed with three existing warn-only missing freshness stamps: two M23 Medicare notices and identity frontend integration |
| Gitleaks | Passed; no leaks found in approximately 5.37 MB scanned |
| Staged PHI/secret hook | Passed; 442 staged files clean |
| PR-only `git diff --check` | Passed; incoming main's unrelated generated CSV whitespace was not rewritten |
| External healthcare/vendor requests | 0 |

An initial system Node v18 could not load the installed Vitest v5 crypto API; local Bun was used for
the relevant suites, and the affected DOM test passed under installed Node v24.22.2. No package
registry resolution was invoked. No full repository build/test/qualification campaign or persistent
database suite was run. Existing overdue compliance-review dates CW-AC-56, CW-CM-01, and CW-SEC-01,
and the three documentation freshness warnings above, were not altered.

## STEDI-F4 cumulative verification plan

STEDI-F4 is the next planned offline lot after this merge scope is reviewed. It should:

1. Verify the merge and F3 report against the fetched main checkpoint, confirm the branch tree is
   clean, and review the complete PR diff and the three conflict resolutions.
2. Run the cumulative affected-package and backend type checks, repository build/typecheck, full
   architecture fitness checks, and non-live test suite using installed tooling under the same
   credential-isolated environment. Do not trigger package installation or registry resolution.
3. Re-run the Stedi authorization, Test/Production separation, durable submission, ambiguity,
   artifact persistence, structured 277CA correlation, exact-host downloader, byte-integrity,
   bounded request-budget, and F2B-R1/F2C one-use campaign tests with intercepted transport only.
4. Qualify migrations 1613–1623 and checksum-verified aliases only against a fresh disposable
   database/container. Do not use `bilch2r1`, `bilch1t`, or `bil_e2e_local`; preserve migration
   1598 and its discrepancy without touching a persistent ledger.
5. Re-run documentation/index, architecture-boundary, changed-file Biome, Gitleaks, PHI/secret,
   and diff checks. Review but do not change the existing compliance review dates or control
   statuses without the human approval process.
6. Reconfirm production fail-closed behavior, PR #1301 scope and Draft state, and issue #727's
   proposed disposition. Keep F2B/F2C deferred; F4 does not authorize another vendor request or
   retrieval campaign.

No part of F4 is started by this record.

## Preserved local work and final state

The following references were verified before and after synchronization and were not modified:

| Protected work | Preserved reference |
|---|---|
| `design/billing-access-policy` | `1986b0cbfb85d849cb0e4d0ac79660f253e5c0ec` |
| `qualification/bil-e2e-local` | `66fe8992afb86fcb525276bf9e5e4025d51b0475` |
| `develop` | `f8c4fb6eff2bd82532e02f9862f1c60018fc9208` |
| `feat/m24-1072-rb-claim-lifecycle` / PR #1308 local head | `e19f08103a37b3924b5021565bcd48c0f3f87fa6` |
| Original stash 1 | `b3dbfd747251c3962b2890401f3c4e680551bdff` |
| Original stash 2 | `57288f430de53930a9e27c8f7545ca451b9c601d` |
| Original stash 3 | `8daf55e7660fd04f92fd845c5aae427b3b9e2bd7` |

`AGENTS.md` and `CLAUDE.md` remain byte-identical. No protected branch was switched to or altered;
no persistent qualification database or migration ledger was accessed. The merge is committed
locally as `f403ac5bcea0d247a97735eaf702e9f6536d2cda`; this evidence record is a separate
documentation commit. No push, remote PR update, issue edit/closure, deployment, credential load,
claim POST, or external healthcare request occurred.
