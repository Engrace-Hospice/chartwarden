# BIL-UAT1R / BIL-UAT2A — Billing Integration Closeout and Claim.MD Test Readiness

Date checked: 2026-12-23

Starting published Billing integration head: `a7809fc15eac6528a33c1b80def02bdcf957fe45`.
Closeout implementation and evidence commit: `7a47a5b2231f9161647f0a0820a80ba3f58cb1c2`.

## Disposition

- **Track A:** `BIL_UAT1R_INTEGRATION_PARTIAL`. The offline application journey remains qualified for its exact source, but the complete source stack is not integrated into an approved target, required human reviews are outstanding, and applicable full CI has not passed.
- **Track B:** `BIL_UAT2A_TEST_READINESS_PARTIAL`. Public Claim.MD contracts and historical account-specific Test observations are documented. A current genuine Test account binding, credential, route approval, and isolated external Test preflight have not been verified.
- **Historical offline disposition:** `BIL_UAT1_CUSTOMER_JOURNEY_QUALIFIED` remains valid for application source `6f1709bffde410a2edea94f810e483ce69474752` and the isolated local contract simulation described in the cumulative report. This task did not perform a genuine vendor request.

Genuine vendor requests: **0**. Genuine healthcare requests: **0**. Genuine claim POSTs: **0**. No production activation or deployment occurred.

## Git integration graph and consolidation decision

The repository was refreshed before changes. `origin/main` was `747ef4075d51893c2d4d96c037be6b397eeaf39f`. Starting published #1415 head was `a7809fc15eac6528a33c1b80def02bdcf957fe45`; the work continued from that source on `task/bil-uat1f2-continuation-20261222`. The working checkout is the primary repository and started clean apart from this task's changes. Six stashes and pre-existing worktrees were preserved.

| PR | Actual source and base | Current purpose / integration state | Review and checks observed 2026-12-23 | Action |
| --- | --- | --- | --- | --- |
| #1406 | `f1a56cb9f586fc792ee4a8518f9e136dc7542617` → `main` | M40 date-bounded provider-license evidence; migration 1625 and owner-module implementation are dependencies used by the UAT domain fixture. Not in `main` at the checked baseline. | Open, non-Draft; `fabwebdev` requested; no review decision. Secret/PHI, compliance, and repo-wide lint checks succeeded. | Keep open pending owner review and authorized integration. Do not duplicate it in Billing. |
| #1407 | `8089b9f0bcc79cff54450e28449c455374080fea` → `main` | M23 synthetic NOE validation helper. It is test-focused and remains useful for focused validation regressions; it is not the operational NOE path used by UAT1F2/G. | Open, non-Draft; `fabwebdev` requested on 2026-12-23; no review decision. Secret/PHI, compliance, and repo-wide lint checks succeeded. | Keep open pending M23 owner review. Do not merge solely to retain the historical test helper. |
| #1409 | `3218a4097a1c15d88344dd6e4cde82cf50bf40da` → `main` | Customer-facing Billing UI/preparation work. It does not contain the UAT1E2/F/G application source. | Open, Draft; no review decision. Three reported PR gate checks succeeded on its head. | Keep Draft. It cannot be called the consolidated candidate while the qualified stack and its dependencies remain unapproved. |
| #1415 | latest CI-tested head `e73d04899680b5b0fd2bcb467366158813a690f4` → `task/bil-uat1e2-qualification-20261221` at `74e6cbc8a5fc053a93ff701781f5379ce9f50a40` | UAT1F/F2/G offline transport, notice and full customer journey; descends from UAT1E2, which merged the M40/NOE dependency branches for qualification. | Open, Ready for Review; `fabwebdev` requested; no review decision and no automatic PR check rollup because the stacked base is not a configured PR-check target. Manual CI run `51338297312` was queued overall at 2026-12-23 13:07:27 UTC, with two jobs in progress, 158 queued, two completed and no failures reported. | Keep as the reviewable qualified stack. Do not retarget or merge without approvals. |
| #1301 | `c1d28843ec2ef313c768deb90623a4c50bbabba5` → `main` | Stedi feature baseline, independent from the Claim.MD offline journey. | Open, Draft; checks shown succeeded. | Leave separate; no Billing acceptance closes its Stedi acceptance. |
| #1408 | `14bc3bd6bec00acc7d2a3839e5c848b2712debb1` → #1301 | Stedi worker qualification stack. | Open, Draft; no check rollup. | Leave separate. |
| #1302 | merged `f4677dcd23b985ccd84bfed3e3636fe92ee941ff` | M41 status inquiry/acknowledgment recovery. | Merged; observed security/compliance checks passed. | No new closeout action. Issue #820 remains open for its explicit residual replay and `fetchClaimStatus` criteria. |

The ancestry is #1409 → UAT1E2 (containing the #1406 and #1407 dependency merge commits) → #1415. #1409's commits are therefore already ancestors of #1415; there is no need to copy the same patch a second time. The source tree for the qualified journey lives on #1415, while #1409 remains a separate main-based UI PR. The current `main` tree ends at migration 1624 and does not contain the M40/NOE dependency commits or the later UAT domain/transport/journey commits. Both dependency branches are 10 commits behind and 2 commits ahead of current `main`; the Billing #1409 branch is 2 commits behind and 11 ahead; the #1415 branch is 2 commits behind and 35 ahead. #1406 and #1407 are not yet reviewed/merged into `main`. The PR stack therefore cannot be consolidated into a main-targeting PR without crossing their review boundary. No branch was rebased, force-pushed, merged, retargeted, or closed.

Migration collision is a concrete consolidation constraint: the billing branch has migration 1626 for offline Claim.MD route provenance; the independent Stedi stack also uses ordinal 1626 and continues through 1634. Billing has additional migrations 1635–1636. Published migration files were not renamed or rewritten. Before any joint integration, owners must approve a migration sequence that preserves deployed/checksummed history; do not combine the two stacks by silently renumbering applied migrations.

No synthetic helper was removed. UAT1F2's durable operational synthetic NOE history is the path used in the customer journey; #1407's isolated helper still covers focused validation tests and does not replace that history.

### Consolidation sequence

1. Complete M40 and M23 owner review of #1406 and #1407; merge or otherwise integrate only through the approved workflow.
2. Review #1415's stacked UAT1E2/F/G source as a unit, with the dependency source and migrations visible to reviewers.
3. Resolve the migration 1626 collision with both owners before proposing a combined Stedi/Billing integration.
4. Choose one final Billing candidate. Prefer #1409 only after a reviewed Git integration of the UAT1E2/F/G source and a tree comparison against qualified UAT1G source `6f1709bffde410a2edea94f810e483ce69474752`.
5. Run applicable checks on that approved candidate and rerun the offline journey only if application source, migration order, or runtime composition changes.
6. Merge only after required human approvals, branch protection, and release authorization. No merge to `main` is authorized by this report.

## CI diagnosis and scoped correction

Run [51305764686](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51305764686) was inspected. The failed Critical-workflow E2E job did not reach application or browser assertions: disposable PostgreSQL startup failed because the self-hosted Docker host port `5432` was already allocated. Other RLS/lifecycle jobs showed the same host-port contention for PostgreSQL and Valkey `6379` while parallel jobs shared the runner. These are resource binding failures, not failed domain assertions.

The same run's test typecheck reported three stale test doubles in `apps/backend/__tests__/billing-medicare-inject.test.ts`: missing `offlineSimulation`, missing `syntheticAcknowledgment`/`protectedTransportEvidence`, and absent assembly patient/payer list methods. Those fixture contracts were updated. A subsequent repository test-typecheck pass exposed one more stale test-only evidence reservation in `apps/backend/__tests__/m23-claimmd-response-inbox.live.test.ts`, which did not supply `outboundX12`; it now supplies an explicitly synthetic fixture marker. The completed `bun run typecheck:tests` rerun passed all test typecheck shards. The focused Billing inject Vitest passed 59/59 cases.

The CI workflow change binds task containers to loopback-only dynamically assigned host ports, discovers each selected port, exports the task-local endpoint to following steps, and scopes named containers by run, attempt, and matrix job. This covers the directly observed PostgreSQL/Valkey collisions in RLS, lifecycle, migration, auth, outbox boot, rate-limit store, and critical E2E; RustFS in E2E now also uses a dynamic loopback port. YAML parsed and changed-file Biome passed. At the latest check, follow-up run [51338297312](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51338297312) was queued overall at 2026-12-23 13:07:27 UTC: two jobs were in progress, 158 queued, two completed, and no failures had been reported. This is not a completed CI result or pass.

The unrelated E2E type error remains: `e2e/specs/wardenlens-unified-review.spec.ts:138` supplies `"disagreed"` where the fixture type only permits `"not_required" | "verified"`, despite the owner-module `WorkspaceCandidate` contract including `"disagreed"`. No cast or union widening was applied. A narrow follow-up was filed as [#1418](https://github.com/Engrace-Hospice/chartwarden/issues/1418), proposing to type the fixture as the owner contract. This is recorded separately from Billing changes.

## Claim.MD official contract review

Official documentation was accessed on 2026-12-23. The current Claim.MD API reference identifies itself as version 1.19. Page dates are listed below; a documented generic capability is not evidence that a particular vendor account is configured for it.

| Area | Official contract / evidence | Classification for this integration |
| --- | --- | --- |
| Test account provisioning | Claim.MD says Test accounts are requested through its contact/process and created/configured by its team; fictional data only; Test claims are not sent to payers. Existing sample identifiers must not be changed without Claim.MD instructions. | Officially documented. Current account and approved test values not freshly verified. |
| API credential / account identity | API `AccountKey` is created/managed in account settings; API key controls which Claim.MD account receives and returns data. Portal access/account administration is required. | Officially documented. A key string alone does not prove Test mode or account ownership. No current key was read. |
| Institutional 837I upload | API `POST https://svc.claim.md/services/upload/` accepts multipart `AccountKey` and `File`, with optional `Filename` under documented conditions; 837I is a supported format. | Officially documented generically. Adapter endpoint/body is implemented; specific Test-account behavior is not freshly verified. |
| X12 envelope | Published 837 companion values include sender qualifier `ZZ`, sender ID equal to Claim.MD account number, receiver qualifier `ZZ`, receiver `CLAIMMD`; GS sender is account number and receiver is `CLAIMMD`. | Officially documented. Must bind to the vendor-provisioned account, not copy an offline synthetic account identifier. |
| Hospice payer and submitter route | Generic 837I support does not establish Medicare hospice, payer ID, billing provider/submitter setup, or enrollment. | Awaiting account-specific vendor/customer confirmation. Historical account-specific evidence exists below but is not a current binding. |
| Upload receipt / rejection | API documents a per-claim acknowledgement/rejection on upload; its sample is a response object/XML, not an X12 999 requirement. | Officially documented. Offline synthetic response is a separate local contract fixture. |
| Delayed claim status | `/services/response/` uses `ResponseID`; first request uses `0`, later requests persist/use `last_responseid`; JSON/XML status is available. | Officially documented. Current Test account response availability/cursor behavior not freshly verified. |
| 999 / 277CA | Claim.MD FAQ states 999 is not returned; API status is JSON/XML, while 277 is SFTP-only. File-level errors can be returned in `.result`. | Officially documented. The offline run's synthetic 999/277CA must not be represented as genuine API response behavior. |
| NOE / NOTR | No NOE/NOTR transaction is identified in the public API or quickstart documentation. | Awaiting written account-specific vendor clarification. Historical actual Test observations exist; do not generalize them to the current account. |
| Eligibility | API documents eligibility operations. Quickstart says its Test system returns a sample eligibility response independent of input values. | Officially documented; Test output is not real payer eligibility. No genuine eligibility request made in this task. |
| Duplicate/update | Default match fields are documented; use of REF*D9 / `remote_claimid` as the exclusive update field requires a support request/account setting. | Officially documented; current account duplicate field setting is not confirmed. Campaign must use durable duplicate protection and no ambiguous resend. |
| ERA | API documents ERA list/cursor and separate ERA detail operations. Test-specific ERA availability is not promised in the reviewed material. | Generic API support documented; Test behavior awaiting confirmation. No ERA retrieval performed. |
| Webhooks | API reference describes enrollment and appeal webhook events and at-least-once delivery; it does not establish claim status/ack/ERA webhooks. | Documented only for those event types. Current account activation/signing not verified. |
| Test rejection/denial | Quickstart describes generated test rejection/denial scenarios based on insured ID/policy values. | Officially documented generally; approved safe values and exact behavior must be confirmed on the actual vendor Test account before use. |

Primary sources: [Test account disclaimer](https://docs.claim.md/docs/test-account-disclaimer-read-this-before-using-a-test-account) (updated 2026-07-16), [API quickstart](https://docs.claim.md/docs/test-account-quickstart-guide) (updated 2026-12-08), [API reference 1.19](https://api.claim.md/), [supported formats](https://docs.claim.md/docs/supported-file-formats) (updated 2025-10-31), [account settings](https://docs.claim.md/docs/account-settings) (updated 2026-05-22), [Claim.MD status/acknowledgment FAQ](https://docs.claim.md/docs/which-x12-claim-status-and-acknowledgment-transactions-are-supported-by-claimmd), and [duplicate/update FAQ](https://docs.claim.md/docs/how-does-claimmd-decide-when-to-update-a-claim-record-or-create-a-new-one) (updated 2024-03-19).

### Historic account evidence versus current readiness

The repository contains the approved historical [Claim.MD transport contract report](../clearinghouse-integration/CLAIMMD_TRANSPORT_CONTRACT_20261104.md). It records vendor portal observations on 2026-11-04 and real Claim.MD Test calls on 2026-11-05 for an account-specific 837I route and 81A/81B NOE/NOTR transactions to the vendor's synthetic FAKE payer. This is distinct from the UAT1 local interceptor and is useful historical evidence for that exact historical account/test configuration.

It does not prove that the account, account key, provider/submitter route, payer setting, account permissions, or enrollment state is currently valid on 2026-12-23. This task did not inspect credential stores, read a credential value, contact Claim.MD, or make a genuine API call. The Claim.MD vendor-agreement register remains pending; portal account observations are not proof of a currently executed tenant/vendor BAA. No synthetic record has been promoted into genuine vendor, BAA, enrollment, or payer acceptance evidence.

### Adapter comparison and changes

The existing single Claim.MD adapter in `packages/x12-837-client/src/clearinghouse/claimmd-transport.ts` and `claimmd-wire.ts` uses the official upload endpoint and multipart fields, fixed vendor endpoint constants, tenant/account-mode credential context, request budget, per-claim upload response handling, protected evidence persistence, response cursors, and ERA list/detail readers. UAT1F/G exercised this adapter through an injected local HTTP transport; that proves the offline composition and HTTP contract only.

No speculative parser or transaction change was made because the current source uses the documented endpoint/encoding and the official docs do not authorize a different hospice-specific response contract. Before genuine use, compare a vendor-provided safe sample against the adapter's accepted upload/status response shapes. In particular, the offline 999/277CA simulation is not evidence that the genuine API emits those files. Existing response parsing is implemented but not externally verified against a current vendor Test account.

## Genuine Test account and route readiness

Current readiness is **not verified**. The historical test account record is not enough to authorize external requests. Missing evidence:

- Current vendor-confirmed Test account ownership, account number and status.
- Securely provisioned current `AccountKey` in the approved secret manager, with a typed Test-only binding; no key should be pasted into source, PR comments, ordinary logs, or this report.
- Confirmation whether the supported operating model is provider-direct accounts or one vendor/software account, plus who administers portal settings.
- Vendor-approved synthetic identifiers and whether the existing test scenario values may be used; existing Claim.MD sample numbers must not be altered without instruction.
- Current institutional UB/837I enablement and payer/submitter/provider route, and any per-provider enrollment needed for claims, eligibility, or ERA.
- Specific current account confirmation for hospice 81A/NOE, 81B/NOTR, test payer behavior, duplicate-update setting, status cadence/response shape, synthetic rejection scenarios, and whether any test ERA is produced.
- Applicable executed agreement and account compliance evidence, confirmed by the responsible human. No evidence was invented or changed here.
- Isolated external Test runtime preflight, with fixed vendor endpoints, credential injection, transaction-specific allowlist, audited operator activation, bounded polling/submission budget, disabled Production fallback and audited revoke path. It remains unprovisioned/unverified and dispatch-disabled.

## UAT2B campaign plan — prepared, not authorized or executed

The later campaign should contain one reviewed positive 837I only after every row below is approved. Additional negative, NOE/NOTR, denial, eligibility, or ERA cases require separate scope and authorization.

1. Bind the exact current vendor Test account and credential reference through server-owned configuration; verify the account/mode and approved route without logging the key.
2. Obtain vendor/customer approval for every synthetic patient, provider, submitter, payer, and service value; inspect existing account sample data first.
3. Complete an internal payload review: normal M23 validation, 837I envelope, payer/provider/submitter binding, date window, no real information, and immutable SHA-256 artifact digest. Approve that exact digest.
4. Use a separate task-owned PostgreSQL, Redis, protected storage, and application composition. Bind only fixed Claim.MD Test URLs, isolate Production credentials, enforce an external destination allowlist, and verify containment before activation.
5. Require a named initiating operator, fresh step-up, scoped tenant/provider authorization, exact transaction set (`institutional_837i` only for the initial positive run), one-send budget, request/poll limits, explicit expiry, audit correlation, and separately revocable authorization.
6. Submit once. Persist the submission, outbox, transport attempt, receipt, artifact and response evidence. Do not automatically resend an ambiguous upload; reconcile using vendor response/status retrieval or an explicit operator process.
7. Poll only documented status endpoints within an approved bounded cadence and preserve the `ResponseID` cursor. Report transport receipt, technical status, payer status, and ERA as separate facts; never label test acceptance as payment.
8. Stop on account/mode mismatch, route mismatch, artifact digest mismatch, unexpected redirect/host, credential issue, unexpected response, budget exhaustion, ambiguity, or any real-data concern. Revoke the campaign capability and account credential if exposure is suspected; clean up only task-owned resources.

This plan does not activate a capability, submit, poll, enroll, retrieve ERA, or contact a vendor.

## Customer sandbox (UAT3A) handoff

The local UAT launcher is an engineering environment, not a customer-accessible sandbox. A separate offline demonstration can be provided without genuine Claim.MD qualification. Before deployment, an owner must approve a dedicated hostname, TLS/edge policy, authenticated invitation-only ingress, passkey enrollment, operational support owner, backup/retention/cleanup, and release window. Infrastructure must provide isolated app/API/worker containers, a dedicated database and restricted roles, Redis, protected object storage, independent encryption keys, no external egress, network policy, monitoring/audit retention, restore validation, and a reset/additional-fixture mechanism that preserves existing submission history. The UI must prominently label offline simulation and contain no vendor/production credential. This report authorizes none of that deployment work.

## PR and issue lifecycle

| Item | Current decision | Reason / outstanding action |
| --- | --- | --- |
| #1406 | Keep open | M40 source and checks are present in the qualification stack; requested human owner approval and main integration are outstanding. |
| #1407 | Keep open | Test-only synthetic validation helper remains useful; requested M23 owner review is outstanding. |
| #1409 | Keep Draft | UI work is not yet consolidated with qualified UAT1E2/F/G source. |
| #1415 | Keep Ready for Review | Exact offline source is reviewable; owner review and appropriate CI on a supported target remain outstanding. |
| #1301 / #1408 | Keep separate | Stedi scope and migration chain are independent; offline Claim.MD does not satisfy them. |
| #1302 | No change | Merged. |
| #820 | Keep open | ACK replay criteria beyond `no_receipt` and `fetchClaimStatus` remain unsatisfied. |
| #727 | Keep open | Stedi vendor answers/sandbox still not qualified. |
| #1075 | Keep open | EOCCO/Medicaid route remains outside this work. |
| #1238 | Keep open | Broad outbound sender keep-alive/wire evidence not resolved by this Billing task. |
| #1143 | Keep open | Executed/valid vendor agreement evidence remains a human compliance boundary. |
| #1145 | Keep open | Broader clearinghouse access least-privilege acceptance remains open. |
| #1146 | Keep open | Genuine webhook traffic has not been demonstrated. |
| #1418 | Open follow-up | Narrow WardenLens E2E fixture type mismatch; not part of Billing changes. |

No merge, PR closure, issue closure, self-approval, or deployment was performed. Existing review requests were preserved. No vendor message was sent.

## Exact next actions

1. The M40/M23 code owners complete their reviews on #1406/#1407; owners decide merge or supersession.
2. Resolve the migration-1626 sequencing with the Stedi and Billing owners before any combined branch.
3. The repository CI owner approves/runs the corrected CI workflow on a supported branch. First address #1418's unrelated WardenLens typecheck failure; then inspect the corrected disposable database/service startup and Billing E2E job results.
4. A Claim.MD/customer administrator supplies current Test-account availability, a secure credential provisioning channel, approved synthetic values, institutional hospice route and provider enrollment requirements, NOE/NOTR support/response semantics, and expected status/ERA behaviors.
5. Security/compliance owners confirm agreement evidence and approve the separate external Test runtime design. Only then prepare a campaign record and request explicit authorization in a later task.
6. The product/release owner approves any customer-facing offline sandbox infrastructure. No genuine vendor Test is required for that separately isolated offline demo.

## Verification and publication record

- Focused `bunx vitest run apps/backend/__tests__/billing-medicare-inject.test.ts`: 59 tests passed.
- `bunx biome check apps/backend/__tests__/billing-medicare-inject.test.ts`: passed.
- `bun run arch:migration-numbering`: passed; no new migration was introduced.
- `bun run arch:architecture-docs`, `bun run arch:module-docs`, and `bun run arch:adr-docs`: passed (architecture docs emitted existing warning-only missing verification stamps).
- Changed workflow shell snippets: `bash -n` passed for all 10 steps that use dynamic port discovery/export; YAML parsing passed.
- `git diff --cached --check`: passed against the final staged set.
- Repository `typecheck:tests`: passed after the stale test fixtures were corrected.
- `bun run harness:phi-scan`: passed, 14,372 files clean. `gitleaks protect --staged --no-banner --redact`: passed against the final staged set.
- Latest CI-tested PR #1415 head: `e73d04899680b5b0fd2bcb467366158813a690f4`. The closeout evidence update is documentation-only. At the latest status check, supported manual `ci.yml` run [51338297312](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51338297312) was queued overall at 2026-12-23 13:07:27 UTC, with two jobs in progress, 158 queued, two completed and no failures reported. No full CI result or pass is claimed.
- The successful UAT1G browser journey was not repeated: no application source, migration, or runtime-composition change was made in this task. Only a test-double type correction and CI disposable-resource isolation change were scoped.
- Offline qualification and genuine-vendor readiness remain distinct. This task's genuine request count is zero.

## BIL-UAT2A2 / UAT1R2 refresh (2026-12-23)

The historical November 4–5 genuine Test observations were re-read from the approved repository
report only. They still establish the behavior of that historical account setup, not a current
account binding. No current account key was read, no unrelated credential store was searched, no
Claim.MD request was made, and no vendor message was sent. The current task process had no
Claim.MD/Stedi credential variable names. The retained UAT1D offline runtime's route check refused
the expected exact synthetic account, while re-provisioning refused because the fixture clock was
not fresh. Neither result says whether the historical genuine vendor account remains available.

The CI evidence is separate from vendor readiness. Run 51338297312 targets an older #1415 SHA and
has failed jobs; it does not qualify a current genuine or offline vendor exchange. The complete
local UAT1G disposition remains valid for its exact historical source only. This continuation has
not rerun the full browser submission workflow.

### Minimal current account recovery handoff

Only these current facts remain necessary from the authorized Claim.MD/customer account owner:

1. Confirm whether the historically observed vendor Test account still exists, its Test mode and
   account owner/admin; no new account request is needed unless the owner says the historical one
   is unavailable.
2. Provision its current AccountKey through the approved secret manager and provide only an opaque
   secret reference plus a server-verified Test-mode/account binding.
3. Confirm the current institutional 837I payer, billing-provider and submitter route, plus any
   per-provider enrollment required for the intended transaction.
4. Confirm, for this account, 81A/NOE and 81B/NOTR Test support and response handling, upload
   receipt/error behavior, status cursor/poll limits, duplicate/update behavior, and ERA
   availability. Historical success does not answer whether these settings remain enabled.
5. Have the responsible human confirm applicable agreement/compliance evidence and approved
   synthetic identifiers. Do not send credentials in source, PR comments, ordinary email, or logs.

Until those facts are recorded in the approved account configuration and verified by the vendor
account owner, genuine Test readiness remains `BIL_UAT2A_TEST_READINESS_PARTIAL`; no campaign is
authorized. The separate offline sandbox may proceed through an approved no-egress customer
deployment without treating its local synthetic account as genuine.

### Refreshed Track A and sandbox state

PR #1415 remains open/Ready for Review at published head
`cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`, on stacked base
`74e6cbc8a5fc053a93ff701781f5379ce9f50a40`; requested `fabwebdev` review has not been submitted.
This continuation includes local implementation commit
`435e3cf24407135cb71eb84a85fa3a94c4f7f15a` and a documentation refresh commit
`dd8e686e04bc8a1f207fa22a84968d009d33067b`, both based on
`cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`. Neither is pushed, so PR #1415 still points at
`cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`. The PR check rollup is empty and the requested
`fabwebdev` review has not been submitted. No PR description or GitHub lifecycle state was changed.

Run [51338297312](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51338297312) is a
manual `workflow_dispatch` run on the older SHA `e73d04899680b5b0fd2bcb467366158813a690f4`. At
the refresh on 2026-12-23, the workflow remained `queued`: 139 jobs were completed, 2 were in
progress, and 21 were queued. Six completed jobs had failed: `build-and-verify` at architecture
fitness; Critical-workflow E2E/accessibility; SECURITY DEFINER search-path RLS; FK-index RLS;
Lifecycle G009 (M11); and Lifecycle G026 (M23 Claim.MD response suites). GitHub did not provide
the failed-job logs while the workflow was still running, so the remaining exact runner errors
are not inferred. Focused local corrections and PostgreSQL runs are recorded above; they do not
turn this older workflow into a pass. The current published PR head has no check rollup.

PR #1406 and #1407 remain open pending requested owner reviews; #1409 remains Draft; #1418
remains open while its separate Draft correction PR #1419 awaits review. Issues #727, #820,
#1075, #1238, #1143, #1145 and #1146 remain open because their distinct Stedi, M41 recovery,
Medicaid, outbound transport, agreement, least-privilege and genuine webhook acceptance criteria
are not met by the offline journey.

Track C remains partial: no dedicated customer hostname or hosted sandbox was provisioned. The
release owner must approve a dedicated offline environment, invitation and ingress model, support
ownership, data retention/reset, backup/restore, and release window. No merge, closure, deployment,
vendor message or genuine request was performed.

### New migration integrity

The forward-only local Billing migrations added during this continuation have these SHA-256 values:

| Migration | SHA-256 |
| --- | --- |
| `1637_m23_claimmd_evidence_audit_search_path.sql` | `67e8c814ac7a1f5a26ae0158c4e9230d0e64a6fdbf9ae072aa060050466cf715` |
| `1638_m40_physician_license_audit_search_path.sql` | `7d0264504935ab0f34fdab79fd91ae1259bea5d0a1d9169edd064334567c01ff` |
| `1639_m40_physician_license_canonical_index.sql` | `4795f6d5474dc00a1a187d4a5905eb6bbc1d25f4ae994268dbbe33bc598cbd6b` |

They were exercised by task-owned disposable PostgreSQL suites. They do not rewrite published
migrations and were not applied to a protected or deployed database.

### Current continuation verification

- Final-source `bun run billing:uat1d -- up --rebuild` built and started the application composition
  with isolated PostgreSQL, Redis, RustFS, API, worker, and web components. `verify-domain` passed
  for the retained fictional fixture. It read one existing claim and zero submissions; this did
  not assemble a new claim or repeat the customer journey.
- `verify-transport` refused with `tenant account resolver did not return the exact synthetic
  Claim.MD Test account`. Re-provisioning refused with `seed-transport requires a fresh fixture
  clock at the pinned election reference date`. The existing database, Redis, storage, and fixture
  history were preserved; no route/account authority was bypassed.
- `NODE_OPTIONS=--max-old-space-size=8192 bun run typecheck` passed. The focused PostgreSQL M23
  suites passed 150 tests with one existing skip. Changed-file Biome passed with 27 warnings and
  no errors. Migration numbering and compatibility passed.
- `bun run arch:fitness` had 55/57 gates pass in the full invocation. The Docling lock gate passed
  when rerun with task-local pinned `uv 0.9.10`. The remaining failure is `arch:audit-exceptions`
  for GHSA-r9w7-75q6-r884 in BullMQ's nested `cron-parser` 4.9.0. No audit exception or broad
  BullMQ major upgrade was introduced.
- `bun run harness:phi-scan` passed for 14,372 files; the staged PHI scan passed on 32 changed
  files, staged Gitleaks found no leaks, and `git diff --cached --check` passed.
- Current-source full browser journey and current-head CI remain unqualified. The GitHub workflow
  run 51338297312 targets older source `e73d048…`, remains queued overall, and has failures in
  architecture fitness, full-stack browser workflows, SECURITY DEFINER/FK-index checks, G009, and
  G026. Local corrections passed the directly affected disposable PostgreSQL cases; this does not
  convert the old workflow run into a pass.

### BIL-UAT1R4 / SEC-Q1R closeout refresh (2026-12-24)

The local Billing candidate was refreshed from integration head `915d72087a8721bd43de823b2d7046e142f7c38e`
through tested code/test head `606d31e5b74031bb14ff0da747f96ec88a7f6658`. The four previously
unpublished Billing commits and six stashes remain preserved. Full local typecheck, all 57
architecture gates, all 16 full-Vitest
shards, and a fresh isolated end-to-end browser replay passed. That replay used a new disposable
UAT runtime, the actual M23 claim pipeline, one synthetic operational NOE upload, one synthetic
institutional 837I upload, persisted synthetic acknowledgments, and a fresh authenticated
post-restart history read-back. It does not count as genuine Claim.MD evidence.

PR #1409 remains the consolidated main-targeting Billing candidate and was still Draft at its older
published head during this refresh. Its final branch needs normal fast-forward publication and
fresh PR-gate/CI results. #1415's current head is an ancestor of the local candidate; it remains open
until #1409 is published and its replacement/approval state is established. PRs #1406 (M40) and
#1407 (synthetic NOE helper) remain open and require their requested owner review. Their code is
present in the qualification candidate, but no human approval or merge is claimed. #1419 remains a
separate ready WardenLens correction; #1418 is open pending integration. #820 remains open for
acknowledgment replay and `fetchClaimStatus` criteria. Stedi PRs #1301 and #1408 remain separate.

Current `origin/main` ends at migration 1624. The Billing candidate uses 1625 for M40, 1626 for its
offline Claim.MD route, and 1635–1639 for later evidence/security changes. The Stedi stack has a
different 1626 plus 1627–1634 and shares M40 1625. Neither branch is merged into main; application
to disposable qualification databases is not a production deployment. If Billing integrates
first, Stedi requires owner-led migration renumbering after 1639 before the stacks can be combined.
Do not rewrite applied migration history.

Genuine Claim.MD Test readiness remains `BIL_UAT2A_TEST_READINESS_PARTIAL`: a current
vendor-provisioned Test account, current credential reference, approved institutional
payer/provider/submitter route, and transaction-specific vendor confirmation are not established
by the offline synthetic route. Historical account observations remain historical only. No vendor
request or genuine claim POST was made. Track C remains partial because no dedicated customer
hostname or sandbox was deployed. The current local candidate and offline UAT qualification do not
constitute deployment, vendor acceptance, customer availability or production approval.

An independent code review found one non-blocking P2 in the Billing candidate's patient selector:
it scans all provider-active admission pages to preserve global alphabetical ordering and search.
No existing M5/M6 owner reader offers the needed composed search cursor; a simple cap could hide
matches. This is a Billing follow-up, not a Claim.MD account or transport blocker. The audit review
found no material compliance issue in patient-read attribution or the CW-AC-17 partial wording.

The candidate is published at `7318612c1d80c0a3a8dcd62cbdf320f414bb716d` on PR #1409, which remains
Draft pending current-source CI. Its three PR-gate checks and all five image/deploy-path checks
are green. Manual full-CI run `51581911162` remains incomplete: 28/162 jobs complete, 4 running,
130 queued, and one failed as of 12:16 UTC. The `Critical-workflow E2E + accessibility` job failed
at `Verify Chromium can launch`; the run is still active and GitHub withholds the job log until it
completes, so no cause is inferred. Queue security is separately reviewable in PR #1433 at
`3b35dffad33184b367f5e6496aa8958c52b860c6` with three PR-gate checks green and owner review
requested. PR #1415 was closed as superseded by #1409 after verifying its source is preserved in
the consolidated candidate. Neither PR has been merged. No vendor, healthcare, or genuine claim
request was made.

Issues #820, #727, #1075, #1238, #1143, #1145, and #1146 remain open because their independent
replay/status, Stedi, EOCCO, duplicate-send, vendor-agreement, access-scope, or genuine-webhook
criteria are not satisfied by this offline Billing qualification. #1418 remains open pending
integration of its separate WardenLens correction.
