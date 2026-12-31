# STEDI-F4 cumulative qualification

**Date:** 2026-12-18

**Disposition:** `STEDI_F4_QUALIFICATION_PARTIAL`
**External healthcare or clearinghouse requests in F4:** 0

## References and scope

F4 started at `18b01729fa82e394dcb671ae70a6f7911e95a316` on `feat/billing-stedi-test-qualification`, with a clean worktree. The F3 merge is `f403ac5bcea0d247a97735eaf702e9f6536d2cda`; the qualified main checkpoint and fetched `origin/main` were both `c40e8c16f34637b8517b9fc8e10935a73e17a74e`. No newer main commit was merged.

The published PR #1301 remained open and Draft at head `5500678097d8806ec72a693b7f29ef778e972993`. GitHub's PR metadata reports base SHA `f6d2a1f249cc093dc7b4719640c0303b2e02c79a`, 99 changed files, and `mergeable: false`; direct GitHub and `origin/main` checks show main at `c40e8c16f34637b8517b9fc8e10935a73e17a74e`. The main checkpoint is 77 commits ahead of that recorded PR base, and `c40e8c1` is an ancestor of the local candidate. No newer main commit exists beyond the qualified F3 checkpoint. Revalidate the PR's base/mergeability metadata during publication review; no remote ref was changed. The clean F4 starting diff matched the expected 109 paths. The full architecture run found the two E2E coverage reports stale; regenerating them added those two paths to the local diff. F4 adds this evidence record, bringing the final diff to 112 paths. The measured 111-path inventory after report regeneration and before adding this record was:

| Area | Paths |
| --- | ---: |
| Production application code | 16 |
| Database migrations and schema | 9 |
| Shared clearinghouse code | 11 |
| Qualification tooling | 14 |
| Automated tests and fixtures | 27 |
| Sanitized evidence and documentation | 23 |
| Architecture and configuration | 11 |
| **After report regeneration** | **111** |

F4's code correction edits existing paths in the diff. Index edits change existing documentation paths. The final count, including this record, is 112 paths.

## Review and corrective change

The prescribed `/ecc:code-review` command was unavailable in this environment. An equivalent structured review covered the complete local diff by category and focused on the production application paths, migrations, shared Stedi transport, qualification runners, security boundaries, and evidence accuracy. The remote PR and issue were read only; neither was changed.

The review found a **HIGH** data-minimization defect in shared Test reconciliation: the transaction-discovery path could fetch full File Execution Input before the returned transaction metadata proved a match to the submitted claim. The 277CA path could likewise request a report before confirming its claim identifiers. A second **MEDIUM** containment issue was that ordinary Stedi transports exposed the Test read-discovery methods without an explicit qualification context. Discovery/report response bodies were also not size-bounded at that boundary.

The correction is confined to the existing shared implementation and isolated Test factory:

- A candidate must match the submitted institutional X12 claim and its ISA, GS, and ST controls, claim control number, direction, Test mode, and bounded time window before File Execution Input is requested.
- The 277CA report is requested only after Test mode, inbound direction, transaction-set, and business-identifier correlation.
- Discovery uses at most three pages and five read-only GET attempts. List and report bodies are capped at 1 MiB and decoded as fatal UTF-8.
- Test reconciliation is disabled by default on `StediTransport`; the isolated synthetic Test factory is the only application constructor that explicitly enables it.
- Existing exact-host presigned URL validation, manual redirect handling, storage-header stripping, response limits, timeouts, and no-retry behavior remain in force. The Engrace-specific hostname is not a global application allowlist entry.

Focused intercepted tests cover metadata refusal before execution-input retrieval, accepted correlated retrieval, request limits, body bounds, and default-disabled ordinary transport. No external artifact was retrieved. Both review findings are corrected; no material review finding remains unresolved in the offline code review. The application-worker live qualification remains unperformed as described below.

## Build, typecheck, architecture, and lint

| Check | Result |
| --- | --- |
| `bun run build` after F4 code changes | Pass; all 13 TypeScript batches completed |
| `bun run typecheck` | Pass; 13 production batches, all 9 Node test-typecheck shards, and the DOM shard completed |
| `bun run arch:fitness` | Pass; all 57 gates passed |
| `bun run lint` | Pass; 11,538 files checked with no errors, 1,806 warnings, and 20 informational findings |
| `bun run e2e:coverage` and architecture coverage check | Pass after regenerating the stale report; 212/227 E2E coverage and 211/227 axe coverage |
| `arch:docling-lock` | Pass using the installed local `uv` toolchain; no install was performed |

F3's 28 Biome warnings and one informational finding were reproduced on the PR-diff files with no new finding in the changed Stedi files. They remain warning-only baseline findings; no unrelated formatting sweep was made. Architecture documentation emitted three existing freshness warnings for `M23_MEDICARE_NOTICE_RENDERING.md`, `M23_MEDICARE_PROVIDER_ROUTING.md`, and `identity-frontend-integration.md`. The overdue review dates for CW-AC-56, CW-CM-01, and CW-SEC-01 were not changed; control states were not changed.

The complete non-live test suite used the repository's `vitest run` command with `--shard=N/4 --maxWorkers=1` on Node 24.22.2 and Bun 1.3.14. Each process used an empty explicit environment, `BUN_OPTIONS=--no-env-file`, a masked private credential directory, a writable task-scoped `/tmp`, a masked Docker socket, and a network namespace with no egress:

| Shard | Result |
| --- | --- |
| 1/4 | Pass; 972 files: 830 passed, 142 skipped; 17,981 tests passed, 2,880 skipped, 3 todo; 0 failed |
| 2/4 | Environment failures; 972 files: 836 passed, 134 skipped, 2 failed; 17,948 tests passed, 2,367 skipped, 1 todo, 2 failed |
| 3/4 | 6 files failed, 811 passed, 155 skipped; 73 tests failed, 15,746 passed, 3,067 skipped, 10 todo; 67 unhandled errors |
| 4/4 | 2 files failed, 817 passed, 152 skipped; 4 tests failed, 15,960 passed, 2,386 skipped, 2 todo; 2 unhandled errors |
| **Aggregate** | **10 files failed, 3,294 passed, 583 skipped; 79 tests failed, 67,635 passed, 10,700 skipped, 16 todo; 69 unhandled errors** |

The per-shard printed test totals sum to 78,448, while the pass/fail/skip/todo categories sum to 78,430; Vitest reports an 18-test denominator difference across these summaries. The raw per-shard values above are preserved without reconciliation.

The shard 2 failures and their targeted disposition are:

- `scripts/__tests__/nginx-log-link-masking.test.ts` failed when its real-Nginx Docker fixture published a host-loopback port that was unreachable from the test's isolated network namespace (`ECONNREFUSED`). A targeted rerun reproduced the failure: 24 text tests passed, then the seven real-Nginx cases skipped after setup failed. The pre-existing `nginx:stable` image was used, and the fixture container was removed. This is a harness/namespace mismatch; the request stayed within the local fixture.
- `scripts/__tests__/harness-tool-options-live-wave11.test.ts` had two environment failures because the `pnpm` executable is a Corepack shim without an available local `pnpm`; it tried to resolve the package-manager version and the network namespace blocked `registry.npmjs.org`. A bounded targeted rerun reproduced both failures: even with `COREPACK_ENABLE_NETWORK=0`, the shim attempted the metadata lookup and network isolation blocked DNS with `EAI_AGAIN`. No package was downloaded. No standalone `pnpm` executable is installed, so no install or package resolution was attempted outside the blocked test process.

Shard 3's six failures included the note-closure mirror test (one failure), onboarding-shell tests (two), note-closure shell tests (two), the keyboard-only gate (one), the XSS corpus (66), and M36 acknowledgment wording (one). The note-closure mirror failure names `/login/security` and `/security/authenticator`; the F3 main checkpoint contains both registered routes and the same test, while its note-closure screen list lacks those rows. That baseline defect is demonstrated from the checkpoint's source and test contents. The alert-inbox exception (`result.items.map` where `items` is undefined) caused the keyboard, XSS, onboarding, and promotion UI failures. Those tests and directly implicated source files are unchanged at the checkpoint; the full suite was not separately executed on the checkpoint, so their baseline status is not independently demonstrated. The M36 wording failure likewise comes from unchanged main-source text outside its existing test allowlist. The only nearby web-shell diff adds billing route patterns; neither matches the failing `/admin/setup` route. F4 did not change these surfaces.

Shard 4's first attempt was discarded because the sandbox had made `/tmp` read-only, causing temporary-directory tests to fail with `EROFS`. The final shard 4 run used a writable task-scoped `/tmp`; its only four test failures were one `harness-shell-review4` HOME-fallback assertion and three `promotions-hardening` UI assertions with two alert-inbox exceptions. A single focused rerun using the account home path passed the HOME-fallback case and reproduced the selected UI/static failures (7 files failed, 1 passed; 11 tests failed, 4 passed, 647 skipped; 4 unhandled errors). The account-home test result in the final shard is therefore an isolation-environment failure, not an application regression.

For all final shards Docker daemon access was disabled by a nonexistent task-scoped socket and masked socket path; Corepack networking was disabled after shard 2. Opt-in live tests remain skipped rather than counted as passed; the Stedi worker suite's protected-database restriction is recorded below.

## Disposable migration qualification

Three F4-owned PostgreSQL containers used the local `chartwarden-postgres:dev` image, no host ports, no persistent volumes, and isolated container networking. No persistent qualification database was started, accessed, migrated, or inspected.

### A — Fresh installation

The real migration runner applied all 856 current migration files. The ledger contained 856 records, including Stedi migrations 1613–1617 and main migrations 1618–1623. Catalog inspection confirmed the Stedi evidence tables are RLS-enabled and forced, application grants exclude update/delete on immutable evidence, and audit functions retain their restricted owner and search path. Strict repeat execution ran zero migrations and reported zero pending, drifted, or orphaned entries.

### B — Upgrade from F3 main

A disposable migration directory was created from `git archive` at the exact F3 main checkpoint. Its 851-file history was applied to a fresh database using the real runner. Applying the candidate then ran only Stedi migrations 1613–1617; it did not replay the 851 baseline files or main migrations 1618–1623. Strict repeat execution ran zero migrations with no drift or orphaned rows.

### C — Historical aliases and refusal cases

The synthetic historical state used the registered aliases 1605–1608 with the exact historical checksums. The candidate runner adopted those four ledger identities as canonical 1613–1616, preserved the already-applied forward migration 1617, and executed zero SQL during adoption. Strict repeat execution was a no-op.

Separate disposable clones proved that strict mode refuses a changed historical checksum before migration execution and that strict-orphan mode refuses an unrecognized filename sharing a migration ordinal. The deliberately altered negative-test rows remained only in their disposable clones.

Migration 1598's historic persistent-database discrepancy remains outside scope and untouched.

## Non-live application-worker limitation

The existing M23 Stedi suites were skipped by their live guards: `m23-synthetic-stedi-test.live.test.ts` (6), `m23-claim-submit-worker.live.test.ts` (15), and `m23-secret-ring.live.test.ts` (22). The application-worker suite is tied to the protected `bilch2r1` database, fixed local ports, and a provisioned synthetic claim/key-ring fixture. The repository contains no fixture builder that safely provisions it against a uniquely named disposable database. The suite was therefore not run against the protected database and is not claimed as qualified in F4. It remains a required follow-up before the cumulative application-worker path can be considered fully verified.

This limitation is not a test pass. It is one material reason F4 remains `STEDI_F4_QUALIFICATION_PARTIAL`; the non-live failures described above are additional outstanding verification findings. The protected databases `bilch2r1`, `bilch1t`, and `bil_e2e_local` were not accessed.

## Production containment and credential isolation

The reviewed runtime configuration and passing static gates preserve fail-closed behavior: normal tenants do not select Stedi automatically; Stedi production dispatch, ERA, NOE/NOTR, enrollment, financial posting, and application-wide account-bound artifact retrieval remain unavailable. Test authorization remains tied to the isolated synthetic runtime and durable authorization. The account-specific S3 host is limited to the standalone qualification policy and does not appear as a global application default. The generic application path remains unable to claim account-bound production retrieval.

Build, test, typecheck, migration, and focused HTTP processes ran with an empty explicit environment, `BUN_OPTIONS=--no-env-file`, private credential paths masked, and synthetic credentials only. Test processes ran in a network namespace without egress; migration containers had no network. The workspace `.env` was absent. HTTP tests used intercepted transports only. The architecture audit gate made its advisory metadata lookup and found zero advisories; no packages, images, or tools were downloaded. This did not contact a healthcare or clearinghouse service.

The root Docker build context excludes `.env` and `.env.*` files other than committed examples, `CREDENTIALS.local.md`, `.audit-archive.env`, private audit/docs output, and `*.log`; F4 private artifacts and journals remained outside the repository. `bun run harness:phi-scan --all` passed for 14,384 tracked and staged files. The staged Gitleaks scan was clean; the outgoing history scan before the F4 commit found no leaks in 56 commits. Architecture, module, and ADR documentation checks, implementation-status freshness, and E2E-coverage freshness passed after adding the record and indexes. `git diff --cached --check` passed. Test logs were generated only under task-scoped temporary paths and contained synthetic test diagnostics.

## Preserved external evidence and issue #727

F2B-R1 remains a preflight stop with unknown cause and no request. F2C remains deferred: one historical authorized Test List Transactions GET returned an outbound 837 candidate containing the expected PCN, correlation was refused, no execution was selected, no File Execution Input or storage GET occurred, the original 837I was not downloaded, and exact-byte comparison was not performed. These outcomes are unchanged. No raw 277CA retrieval was attempted in F4.

Issue #727's actual acceptance criteria are written answers to the specified Stedi questions, a recorded synthetic sandbox transport run, and live sending remaining disabled. The written answers are filed in the dated support and question records; the December 11 approval record documents the genuine synthetic Test transport run and structured 277CA; runtime and configuration review confirms live sending remains disabled. The integrated-account response is vendor guidance, while OAuth approval/scopes and internal account policy remain separate decisions. The original issue criteria appear met; proposed disposition is close #727 after maintainer review, without treating raw artifact retrieval, application-worker live dispatch, ERA, or NOE/NOTR as original acceptance criteria. The issue remains open and unchanged.

## Proposed PR description update (draft only)

> PR #1301 adds a fail-closed, isolated Stedi Test qualification path for synthetic institutional claims, including durable authorization and artifact binding, protected response evidence, idempotent ambiguous-submission handling, structured 277CA correlation, and bounded read-only reconciliation. The recorded vendor Test submission and structured acknowledgment are genuine Stedi evidence; application-worker tests and secure-download tests use intercepted transport and synthetic artifacts. Migrations 1613–1617 are checksum-compatible with the qualified main history. Production sending remains disabled and ordinary tenant routing is unchanged. Raw 277CA retrieval and original outbound 837I retrieval/exact-byte equality are deferred; application-wide account-bound artifact retrieval, genuine application-worker dispatch, ERA, NOE/NOTR, enrollment, and production activation remain unqualified. F4's build, typecheck, architecture/static checks, disposable migration scenarios, and non-live test results are documented in the cumulative qualification record. Issue #727's original acceptance criteria appear met, subject to maintainer review; this does not represent production readiness.

This text is not published to PR #1301.

## Disposition and preservation

The final non-live test totals, final commit, final diff path count, staged Gitleaks/PHI results, protected references/stashes, and disposable-resource cleanup are recorded in the completion report. At preflight, local `develop` and `origin/develop` were at `8b1042418039c71841617fed7dbd45a6664677a4`, rather than the requested `f8c4fb6eff2bd82532e02f9862f1c60018fc9208`; the older commit remained reachable through `worktree/develop`. No `develop` switch or mutation was made. The separate live application-worker qualification remains a maintainer/operator follow-up. No PR update, issue update/closure, push, merge, deployment, database operation on a protected environment, F2B/F2C recovery, or healthcare/vendor request was performed.
