# M40-LIC1 — Date-Bounded Physician License Evidence

**Date:** 2026-12-18
**Branch:** `feat/m40-physician-license-evidence`
**Base:** `c40e8c16f34637b8517b9fc8e10935a73e17a74e` (`origin/main`, rechecked before publication)
**PR:** [#1406](https://github.com/Engrace-Hospice/chartwarden/pull/1406) — open, not Draft; required PR-gate checks were in progress when recorded
**Implementation commit:** `d33f6a8e2ebe79a36a554946e64d695386c81ff0`

## Result

M40 now stores tenant-scoped, date-bounded physician license evidence separately from the legacy expiry-only `mdm_license_record`. M23 can report the physician license as confirmed for a claim only when genuine, current evidence covers every service date in each supported service jurisdiction.

This does not establish an automated state-board lookup. A human verifier must inspect the supporting source and record its opaque reference. The system records the reviewer, review time, source type/reference, validity interval, and subsequent revocation or supersession. The reference format is validated, but this lot does not ingest or independently attest the referenced source document.

## Data and authorization

Migration `1637_m40_physician_license_evidence.sql` creates `mdm_physician_license_evidence` with organization and canonical physician identity, state, optional license identifier, inclusive validity dates, verification status, source and provenance, verifier/recorder identity, and revision links. Foreign keys retain user identity. The table is forced through organization RLS. Existing expiry scanning and `mdm_license_record` rows are unchanged and never imply verification.

Evidence rows are immutable except for a single supersession transition. New evidence supersedes the current row in the same organization, physician, and state chain. Revocation creates a new revoked revision. SQL triggers bind actors to the transaction context, prevent application-role creation or mutation of synthetic evidence, and write audit records with the license identifier scrubbed.

The genuine manual workflow is `POST /api/v1/mdm/license/verification`, protected by `mdm.license.manage`, human-actor rejection, and step-up authentication. It accepts only genuine source types and a constrained opaque reference; no synthetic-evidence flag or board lookup endpoint exists. The revocation route appends a revision under the same authorization.

Synthetic fixtures carry `synthetic_test` status, provenance, and source type. The default M40 provider refuses them. An explicit in-process `isolated_test` provider composition may assess them for disposable qualification only. The normal M40 boot uses the production default, and the database application role cannot create or revise synthetic rows.

Synthetic live-test rows use `synthetic_test` provenance, cannot be written by `chartwarden_app`, fail production assessment, and are accepted only by an explicitly composed isolated-test provider. The genuine verification workflow is not used to create synthetic test evidence. The manual workflow records the authenticated human reviewer and timestamp but does not independently validate the external source document or the verifier's conclusion; it is auditable evidence of human review, not automated medical-board verification.

Pure assessment tests use a non-persisted domain projection to exercise the verified-genuine predicate. Route tests stub the persistence result and verify the authorization/serialization contract; they do not store fabricated source evidence. Durable synthetic fixtures remain marked synthetic.

## Stedi claim-readiness audit

The current Stedi branch at `c1d28843ec2ef313c768deb90623a4c50bbabba5` already enforces the requested readiness contract; this M40 branch does not duplicate or modify PR #1301. In `synthetic-claim-transport.ts`, the Stedi authorization path locks the claim and calls `readStediClaimReadiness` before creating the durable authorization. That evaluator requires `READY`, a completed successful validation that is the claim's current run and belongs to the same claim and organization, complete failure-result evidence, no unresolved blocking findings, and a matching authorization version when supplied.

`runSyntheticStediClaimSubmit` repeats the readiness check while locking the authorization and claim immediately before dispatch reservation, and compares the authorized claim version and artifact digest. `reconcileOnly` remains separate: it cannot start an upload and only processes an already submitted/finished attempt. The separate fake/Claim.MD behavior of `authorizeSyntheticClaimSimulation` is not changed by this shared M40 PR. The existing focused `stedi-claim-readiness.test.ts` ran read-only from the Stedi checkout: **13 passed, 0 failed**. This is local test evidence, not a new vendor request or a live worker qualification.

## M23 integration and jurisdiction source

The M23 clinical-participant adapter resolves the canonical physician ID through M40, then checks evidence for each state/date span and requires every assessment to be valid. NPPES `license_states` and legacy expiry rows are not used as verification.

For routine or continuous home-care periods only, M5 returns state-only spans from the patient's primary-address history. The projection includes no street, city, or postal data and fails closed for gaps, overlaps, missing state, non-US addresses, or malformed dates. Inpatient and unsupported service locations remain unconfirmed because patient residence cannot establish the actual site-of-care jurisdiction. M23 retains its existing participant identity selection.

## Focused verification

- M40 evidence and provider tests: **15 passed**.
- M23 clinical-participant tests: **6 passed**.
- M5 jurisdiction-span tests: **8 passed**.
- MDM route tests, including permission, step-up, human verifier, and synthetic-source refusal: **16 passed**.
- Final focused run: **4 files, 45 passed, 0 failed, 0 skipped**.
- Existing Stedi claim-readiness policy test from PR #1301's current checkout: **13 passed, 0 failed** (read-only; no PR #1301 changes).
- Disposable PostgreSQL M40 live suite using `chartwarden_app` with `NOBYPASSRLS`: **6 passed, 0 failed**. It covers legacy expiry behavior, synthetic provenance and isolated-test assessment, tenant isolation, audit recording, invalid intervals, expiry-only refusal, and application-role refusal of synthetic writes.
- TypeScript checks for `packages/types`, `packages/db`, `packages/mdm`, and `apps/backend`: **passed**.
- `arch:tenancy`, migration numbering, migration compatibility, compliance controls, OpenAPI consistency, module docs, route reachability, request-body contract, audit-denylist/exceptions, ABAC predicates, manifest mirror, table ownership, test-typecheck coverage, and dependency boundaries: **passed**.
- Changed-file Biome: **passed with 25 warnings and 1 informational finding**; findings are existing unused imports/variables and a pre-existing `String.raw` style diagnostic, with no formatter or lint errors.
- Staged PHI scan: **36 files clean**. Staged Gitleaks scan: **0 leaks**.
- `git diff --cached --check`: **passed**.
- Generated OpenAPI and `client:check`: **passed** using the already-installed primary-checkout `openapi-typescript` executable; no package installation was attempted.
- Scripts-project TypeScript check was attempted and did not pass: 149 diagnostics arise from referenced package outputs and TSX source being pulled into the isolated scripts project without its JSX configuration. No diagnostics referenced the changed tenancy checker or OpenAPI enrichment. This broad project check is therefore reported as unavailable for this isolated worktree, not as a pass.

The Postgres test used a fresh task-owned container on an internal Docker network and a test runner with only the synthetic database URL. It did not access the protected qualification databases. No genuine credentials were loaded. The originally proposed migration ordinal, 1625, was checked against the full current migration inventory at that time; the centrally coordinated allocation is now 1637 (see the BIL-INT2C follow-up below).

## Remaining limits

- Manual reviewers must inspect and retain the source evidence under the applicable records process. M40 stores only a constrained reference and does not verify the source system or perform a board search.
- M23 only resolves jurisdiction from supported home-care address history. Other care settings remain fail-closed until their actual service-site jurisdiction is available.
- This work does not qualify Stedi or Claim.MD submission, application-worker delivery, or payer acceptance. No external healthcare or vendor request was made.
- Synthetic records for future worker qualification must be provisioned only in isolated disposable test setup; they cannot be written by `chartwarden_app` and cannot qualify production claims.

## Preservation

Implementation is isolated in the task-owned M40 worktree and branch. The primary Stedi checkout remains at `c1d28843ec2ef313c768deb90623a4c50bbabba5`; PR #1301 was not modified. The Billing Access branch (`1986b0cbfb85d849cb0e4d0ac79660f253e5c0ec`), E2E branch (`66fe8992afb86fcb525276bf9e5e4025d51b0475`), `develop` (`d16c37bccc2425b5bbbf5b3f1cea27517a61498b`), and Room & Board branch (`e19f08103a37b3924b5021565bcd48c0f3f87fa6`) remained unchanged. All six pre-existing stashes remained present: `3f46b1f08e7ab4b1fb41cb294b20b3eeef11a176`, `aa5a7b57fda701ad46facb75377c024602cb3624`, `856e06f559d0572d6e56647f33eb20c631b724d9`, `b3dbfd747251c3962b2890401f3c4e680551bdff`, `57288f430de53930a9e27c8f7545ca451b9c601d`, and `8daf55e7660fd04f92fd845c5aae427b3b9e2bd7`. Protected qualification databases and credentials were not accessed. The two task-owned PostgreSQL containers and their empty internal network were removed after testing. External healthcare/vendor requests: **0**.

## Review and publication

An independent read-only code/security review reported no material findings. A compliance review identified that earlier test fixtures represented fabricated source evidence as genuine. The affected unit and disposable-Postgres tests were changed to avoid writing through the genuine verification workflow; route tests stub persistence; the live fixture carries explicit synthetic provenance and is accepted only in isolated-test composition. The compliance re-review confirmed the finding closed. PR #1406 is open and not Draft. Current review and check state is recorded in the BIL-INT2C follow-up below. No Stedi or Claim.MD end-to-end qualification is claimed by this M40 change.

## BIL-INT2C synchronized source and migration allocation (2026-12-31)

The PR branch was synchronized with `origin/main` at `1533af6a764c7ba306975266195f1dd3e5a3696b` by merge commit `4295e4d5826fe3c1b6c861b06a79e42507123ed9`. The deployed test-environment migration ledger was independently validated from the private CSV: 858 applied rows, SHA-256 `067752580b319a6d0d86dfdd9c427812bab4d7f5bc0e53171c504fc62a2778f8`, and highest applied ordinal 1636. It contains no applied migration at 1637, and the existing 1632–1636 filenames/checksums match current main. The two applied historical ordinal-1624 entries were preserved without renumbering.

The M40 migration is now named `1637_m40_physician_license_evidence.sql`, the next slot after the verified applied ceiling and before the coordinated Stedi, Claim.MD, Billing, and reserved Clinical ranges. Its executable SQL is unchanged; the ordinal comment now matches the coordinated filename. The final SHA-256 is recorded with the integration allocation. The migration has not been run against the VPS. The filename reference was updated in this report, the M40 module specification, and the compliance evidence register.

Follow-up focused verification on the synchronized branch:

- `bun run test --maxWorkers=1 --no-file-parallelism packages/mdm/__tests__/physician-license-evidence.test.ts apps/backend/__tests__/mdm-routes.test.ts apps/backend/__tests__/mdm-seam.test.ts`: **3 files, 38 tests passed**.
- `bun run test --maxWorkers=1 --no-file-parallelism apps/backend/src/modules/23-billing-medicare/__tests__/clinical-participants-names.test.ts`: **1 file, 6 tests passed**.
- `bun run arch:migration-numbering`: passed; 858 migration files, including the repository's frozen historical duplicate pairs.
- `bun run arch:migration-compat`: passed.
- `bun run arch:compliance`: passed.
- Changed-path `harness:phi-scan`: **4 files clean**.
- `git diff --check`: passed.
- Biome was attempted on the changed YAML and Markdown paths; Biome processed zero files because those extensions are outside its configured lint set. No TS/JS files changed in this follow-up.

The existing unit and disposable-PostgreSQL qualification above remains the evidence for M40 persistence and RLS behavior. This follow-up did not rerun a live suite or any full-repository qualification. No database, application runtime, genuine credentials, or vendor transport was used.
