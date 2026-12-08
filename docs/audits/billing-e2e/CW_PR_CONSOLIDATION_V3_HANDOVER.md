# CW-PR-CONSOLIDATION-V3 handover

## Disposition and preserved baselines

This work prepared two local candidates. It did not merge or push branches, run a deployment, contact Claim.MD, activate ERA polling, or post financial transactions. Neither candidate has passed the integrated release workflow; the status here is scoped qualification, not global release approval.

- Refreshed `origin/main`: `47a74729764abfa9288a864df3bcd675457fd501`.
- Release candidate: `integration/release-stabilization` (local tip `a7c634a36`; see the [release handover](../release-stabilization/CW_PR_CONSOLIDATION_V3_RELEASE_HANDOVER.md)).
- Billing staging candidate: `qualification/billing-staging-consolidated`; code integration tip before this document: `d49c75a05`.
- Original Claim.MD branch remains `qualification/bil-ch1-claimmd-test` at `ea55933c67268c79f2150faa3312da601b090e89`, clean and unchanged. Its private DB, Redis, local configuration, claim records, historical responses, ERA records, and cursors were not accessed or changed. Its local Redis port remains 56379; at closeout, no listener was present on that port, and no action was taken on it.
- The target claim `a2d011dd-1f3e-4780-91a2-009a77f7988e` was not reassembled, queried, or given simulated evidence. Preserve its reported `VALIDATING` state, $260.88 billed / $255.66 expected, and unresolved NOE and physician-license failures.

## Release run findings

The newest `Release and deploy` run is still [47825816989](https://github.com/Engrace-Hospice/chartwarden/actions/runs/47825816989) on the baseline main SHA. It failed and skipped immutable image publication and production deployment. The eight observed failures and their candidate disposition are documented with log details in the release handover. In brief: #1292–#1297 address the dependency, Node/TLS runtime, container networking, abort, and loopback-relay causes; the FK index defect is in #1293; the migration SQL is intact and the historical test fixture now orders 1546 before 1583. The candidate migration suite passes fresh, populated-upgrade, strict-checksum, and idempotent re-run assertions.

The candidate's six inherited correction PRs are not substitutes for rerunning the integrated release workflow after a future authorized main merge. #1293 remains subject to its stated production-cutover ordering.

## Billing merge wave

The staging candidate contains separate merge commits for the independently reviewable wave:

1. #1228 — M23/M28 FHIR ClaimReader contract (`207e7955ed`).
2. #1229 — remittance payee identity revalidation (`f0f56b8e96`).
3. #1230 — Medicare SIA visit modality (`3981a31fcf`).
4. #1231 — vendor agreement validity/expiry (`820563858e`).

#1228 and #1229 merged without conflicts. #1230 was resolved to keep missing duration/LOC as a warning while video/unconfirmed modality stays blocking and cannot be overridden; the current compliance baseline and its billing evidence gap were preserved. #1231 kept the current exports and added its expiry behavior. A duplicate M23 jobs export block produced during conflict resolution was removed; the existing export set remains, with `runBaaExpiryWatch` added once.

The local candidate also merges deployable Claim.MD qualification code from #1298 while leaving that published branch alone. Conflicts were resolved by combining current M23/Wage Index services with qualification routes, retaining the current create-user draft/session behavior and synthetic-only restrictions, combining rather than replacing role grants and billing schema exports, and keeping current-main dependency lock versions. No private environment file or database content was included.

The newly merged #1190 protected-ERA and #1227 idempotency protections were exercised by focused tests: the ERA legacy-stage/access tests and three shared idempotency tests passed (55 tests total). They remain independent of the Claim.MD external hold.

## Migration reconciliation

On this consolidated candidate only:

| Original migration | Consolidated migration | Purpose |
|---|---|---|
| #1293 `1600_fk_supporting_indexes_claimmd_billing.sql` | unchanged at 1600 | Supporting indexes; open proposed migration, not present on main or applied to production by this task. |
| Claim.MD `1600_m23_synthetic_claim_transport_authorization.sql` | 1601 | Durable test authorization. |
| Claim.MD `1601_m23_synthetic_transport_audit_actor_kind.sql` | 1602 | Audit actor kind. |
| Claim.MD `1602_m23_synthetic_transport_guard_tenancy.sql` | 1603 | Tenant guard. |
| Claim.MD `1603_m23_synthetic_claimmd_test_transport.sql` | 1604 | Test transport support. |

Migrations 1596–1599 remain unchanged. The ordinal changes are confined to this unpublished integration candidate; the published #1298 branch and its private migration ledger were not modified. No production migration ledger was available through authorized read-only evidence, and no production migration was run. `arch:migration-numbering` passes: 838 files, unique claimed ordinals except the repository's frozen historical duplicate pairs. The full migration live suite passed 29/29 on a new disposable PostgreSQL container, including the historical 1546→1583 fixture, strict checksum validation, and no-op second execution. That container was stopped and removed.

## Focused qualification evidence

On the Billing staging candidate:

- `tsc -b apps/backend --pretty false` passed after correcting the synthetic preview return type and removing a duplicate export.
- Three focused Vitest runs passed 493 tests across 27 files: 215 Billing/ClaimReader/payee/SIA/vendor-agreement/Docker-context tests; 223 authz/synthetic billing/assembly/UI conflict tests; and 55 protected-ERA/idempotency regression tests.
- `bun run test:db:migrate:live`: 29 passed on a disposable database.
- `bun run arch:migration-numbering`: passed; 838 migrations with unique active ordinals.
- `bun run arch:tenancy`: passed, including the byte-pinned 1604 trigger exception for the worker-only actor check.
- `bun run arch:compliance`: passed.
- `bun run harness:phi-scan --all`: 14,081 files clean. Gitleaks directory scans and complete `origin/main..HEAD` commit-range scans passed on both candidates; no leaks were found.
- Repository PR checks on #1228–#1231 and #1292–#1297 report successful Compliance and Secret/PHI checks. Their separate PR-gate runs for #1292–#1297 succeeded; none is an integrated run of this candidate.

No full repository build was run on the Billing staging tip; the separate release candidate passed its build. No global typecheck or full CI matrix on either integrated tip was run, and there was no staging deployment, image publication, or Q2 campaign.

## Open PR inventory

This is the refreshed inventory of 23 open PRs. No PR was closed or updated remotely.

| PR | Classification | Evidence / next step |
|---:|---|---|
| #1298 | NEEDS_SYNC | Published branch is `DIRTY` against current main and has no current status checks. Its deployable changes are integrated locally; keep that original branch unchanged. External Claim.MD testing remains on hold. |
| #1297 | READY_FOR_MERGE | Clean merge state; PR-gate run `47469308723` passed. Integrated locally. |
| #1296 | READY_FOR_MERGE | Clean merge state; PR-gate run `47467302873` passed. Integrated locally. |
| #1295 | READY_FOR_MERGE | Clean merge state; PR-gate run `47466822926` passed. Integrated locally. |
| #1294 | READY_FOR_MERGE | Clean merge state; PR-gate run `47466141277` passed. Integrated locally. |
| #1293 | EXTERNAL_HOLD | Clean merge state and PR-gate run `47466108614` passed; the proposed migration is locally qualified, but the PR explicitly requires merging after production cutover. |
| #1292 | READY_FOR_MERGE | Clean merge state; PR-gate run `47465602512` passed. Integrated locally. |
| #1291 | SUPERSEDED | Current main already has the M25 review API test port/key-path correction; this DIRTY PR's remaining change is stale comments. |
| #1286 | DEFERRED | BullMQ recurring-job scheduler migration; explicitly excluded. |
| #1285 | DEFERRED | BullMQ recurring-job scheduler migration; explicitly excluded. |
| #1284 | DEFERRED | BullMQ recurring-job scheduler migration; explicitly excluded. |
| #1282 | DEFERRED | BullMQ recurring-job scheduler migration; explicitly excluded. |
| #1280 | DEFERRED | BullMQ recurring-job scheduler migration; explicitly excluded. |
| #1279 | DEFERRED | BullMQ recurring-job scheduler migration; explicitly excluded. |
| #1277 | DEFERRED | BullMQ recurring-job scheduler migration; explicitly excluded. |
| #1267 | NEEDS_FOCUSED_FIX | Published PR is DIRTY and most advisory updates are already on main (including #1281's `ws` fix). The remaining Docling Python floors are fixed in the local candidate; sync that minimal patch or replace the PR before merge. |
| #1266 | SUPERSEDED | Current main's deploy workflow already routes `release` through full CI (`needs: [debounce, verify]`); it does not explain the current failures. |
| #1256 | DEFERRED | Rust/Bun superadmin parity does not fix the Rust timeout; Rust bridge remains production-disabled and the external Rust repository change is separate. |
| #1231 | NEEDS_SYNC | Remote PR is DIRTY; semantically integrated and focused expiry/compliance tests pass locally. Sync its own branch before any PR merge. |
| #1230 | NEEDS_SYNC | Remote PR is DIRTY; semantic SIA conflict resolution is integrated and focused billing tests pass locally. Sync its own branch before any PR merge. |
| #1229 | READY_FOR_MERGE | Clean merge state; checks pass; payee and protected-ERA regressions are covered in the local 55-test run. |
| #1228 | READY_FOR_MERGE | Clean merge state; checks pass; ClaimReader contract tests are covered in the local focused run. |
| #1189 | EXTERNAL_HOLD | EOCCO payer qualification is separate from this stabilization and remains externally dependent. |

All PRs remain Draft. The four Billing PRs form a separate merge wave; do not treat their local integration as a remote PR update.

## Staging and Docker assessment

No dedicated staging deployment target, staging Compose topology, or staging deployment workflow was found. Existing systems are the local development Compose stack and production/replication deployment files. No duplicate deployment system was created. In local Compose, API and worker share `REDIS_URL=redis://redis:6379`; production API and worker services both use `redis://valkey:6379`. These are their respective service addresses, not a staging endpoint. No staging Redis configuration exists to verify; a real staging target still needs isolated PostgreSQL, Redis, object storage, encryption material, environment credentials, and deployment approvals.

Root and `services/docling-worker` Docker ignore rules exclude `.env`, `.env.*`, nested equivalents, `.audit-archive.env`, and `CREDENTIALS.local.md`; the root exception retains `.env.example`. The focused Docker-context test passed. From a detached clean checkout with synthetic sentinel files, the root API image built successfully; runtime inspection confirmed `.env`, `.audit-archive.env`, nested `.env`, and `CREDENTIALS.local.md` were absent, and the image environment metadata contained no sentinel. The temporary API image and worktree were removed. The Docling clean-checkout build did not complete: BuildKit failed at its pinned `COPY --from=ghcr.io/astral-sh/uv@sha256:29bd45092ea8902c0bbb7f0a338f0494a382b1f4b18355df5be270ade679ff1d` with `failed to fetch oauth token: denied: denied`. No Docling image was produced; this is a registry-access blocker, not a compiler or test assertion. Its final-layer/metadata check must be rerun from a runner with access to that pinned image. Existing context-specific `deploy/clamav`, production PostgreSQL, and backup builds use curated directories and explicit copies. The production and local development Compose settings were inspected; no production synthetic-test activation or Claim.MD test fallback was enabled. No image was published and no build cache was exported.

Staging must keep actual Claim.MD transmission, ERA polling, production clearinghouse credentials, financial posting, real-patient ingestion, and development-only onboarding/transport exceptions disabled. The local synthetic configuration is not a staging authorization. Do not populate the staging test transport variables until a separate isolated runtime and safety review exist.

## Claim.MD external hold and continuation

Claim.MD support confirms test-account processing validates Claim.MD connection/formatting only, not payer transmission or Medicare adjudication. It has not confirmed that payer 02001 is suitable for hospice Routine Home Care or provided a complete simulated denial/835 route; support said not to submit enrollment from the test account. The empty ERA `{}` response is not documented as a guaranteed API contract. Therefore no genuine test upload occurred, and BIL-CH1T-LIVE remains externally blocked pending supported scenario and route confirmation, exact operator approval, and credential-safety disposition.

When those prerequisites are met, continue from the unchanged `qualification/bil-ch1-claimmd-test` branch and its preserved private environment. Confirm or restore the existing private Redis listener on port 56379, then recheck the actual target version and failures, prepare the controlled artifact through the existing pipeline, bind approval to its digest/account/provider/route/operator, and dispatch once through the authorized test path. Reconcile the actual vendor receipt/processing response before any retry. Never treat test processing as payer acceptance.

## Next steps

1. Rerun the clean-checkout Docling image build on a runner with access to its pinned GHCR `uv` image, then verify sentinel exclusion from the final filesystem and metadata; no new staging infrastructure is needed to do that check.
2. Run Gitleaks over the complete outgoing range and recheck worktree diffs and migration numbering.
3. Keep the local candidates unpushed. After a future explicit publication/merge authorization, sync to fresh main, run one integrated release workflow, and honor #1293's cutover ordering.
4. Before BILLING-STG-Q2, provision and document a genuinely isolated staging target, verify shared API/worker Redis and environment secrets, establish synthetic-only provisioning, and run the approved Q2 functional/security/image gates without enabling external billing.
