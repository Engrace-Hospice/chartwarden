# CW-PR-CONSOLIDATION-V3 release stabilization handover

## Candidate

- Base: `origin/main` at `47a74729764abfa9288a864df3bcd675457fd501`.
- Branch: `integration/release-stabilization`.
- Candidate before this handover: `5514a8418f` (`fix(security): raise docling dependency advisory floors`).
- Candidate is local only. No merge, push, or deployment occurred. Full integrated release verification remains outstanding; this is not a global green disposition.

## Failed release `47825816989`

The latest run remains the failed `main` run at the reported main SHA. Production image publication and deployment were skipped. Failure logs classify the eight failed jobs as follows:

| Failed job | Observed failure | Classification and candidate disposition |
|---|---|---|
| Better Auth / Rust bridge live | Rust hang scenario timed out at 20 seconds while expecting the Bun timeout fallback. | Test-runtime/abort handling. Integrated #1295 (abort signal enforcement) and #1297 (real Node 22 for Node-authored live jobs); their PR-gate runs passed. |
| Critical workflow E2E / Chromium install | CfT download failed with `ERR_TLS_CERT_ALTNAME_INVALID`. | Runner/runtime incompatibility. Integrated #1297; its PR-gate run passed. |
| Production migration path | 1583 failed because `document_version.object_key` did not exist; the historical fixture also expected an empty second run after it skipped 1546. | Historical test-fixture ordering defect. Kept published migration SQL immutable; the fixture applies 1546 before 1583. The disposable candidate migration suite now passes all 29 assertions, including the no-op re-run. |
| Build and verify | `openapi-fetch` 0.17 response types caused generated-client TypeScript incompatibilities. | Dependency/API type incompatibility. Integrated #1292's 0.13 line; the release-candidate `bun run build` passed. |
| TLS edge live | Bun selected TLS 1.3 cipher `TLS_AES_128_GCM_SHA256` when the test required TLS 1.2 cipher `ECDHE-ECDSA-AES256-GCM-SHA384`. | Test client runtime mismatch, not a change to edge policy. Integrated #1297; candidate's full integrated live TLS job remains to be rerun. |
| Object-store conformance / SeaweedFS | Fluent Bit retries timed out to `172.17.0.1:18334` from its user-defined network. | CI network/test-harness reachability. Integrated #1296 to use the Fluent Bit network gateway; its PR-gate run passed. |
| FK index coverage | Live catalog found 17 unindexed supporting foreign keys. | Schema defect. Integrated #1293's additive migration 1600; migration numbering and full migration execution passed locally. Its PR says merge after production cutover. |
| M23 Billing-Medicare RLS | Vitest environment probe failed before the RLS suite started; loopback relay dropped initial bytes on Bun 1.3.5. | Test-runtime/relay defect. Integrated #1294; its PR-gate run passed. |

PR-gate runs for #1292–#1297 passed on their published heads; those are per-PR checks and do not replace the integrated release workflow. Relevant run IDs: #1292 `47465602512`, #1293 `47466108614`, #1294 `47466141277`, #1295 `47466822926`, #1296 `47467302873`, #1297 `47469308723`.

## Candidate contents and order

The local integration order after current main is #1297, #1296, #1295, #1294, #1293, then #1292. The historical migration-fixture correction precedes those merges. The final local dependency correction raises the Docling worker floors to `filelock>=4.3.0` and OpenTelemetry API `>=1.45.2` (locked to filelock 4.3.3 and opentelemetry-api 1.46.1); the remaining #1267 dependency changes were already present on current main, including the `ws` update from #1281.

Focused evidence on this candidate:

- `bun run build` passed after integrating #1292–#1297.
- The migration live suite passed 29/29 on a disposable local PostgreSQL container with `max_locks_per_transaction=1024`; it covered fresh apply, the populated 1546-before-1583 upgrade, strict checksum behavior, and idempotent re-run. The container was removed after the run.
- Docling worker tests: 45 passed; two telemetry deprecation warnings.
- `bun run arch:migration-numbering` passed with #1293 at ordinal 1600.

The integrated eight-job release workflow, production image publication, and production deployment have not run on this candidate.

## PR dispositions relevant to stabilization

- #1292, #1294, #1295, #1296, #1297: locally integrated; published heads are clean and PR-gate runs passed.
- #1293: locally integrated and migration-qualified; retain the stated production-cutover prerequisite before any merge.
- #1291: superseded by the M25 host-test port/key-path correction already on main; only stale comments conflict.
- #1266: superseded by the current release workflow's `release` dependency on full CI; its existence does not explain these eight failures.
- #1267: not a complete fix as published. Its remaining necessary Python floor is carried by this candidate; other updates are already on main. Keep open until a maintainer decides whether to sync it or close it after the focused replacement lands.
- #1256: deferred. It adds Rust/Bun superadmin parity coverage but does not fix the timeout above; the Rust bridge remains production-disabled and the external Rust repository dependency is separate.

The full current open-PR disposition, Billing merge wave, staging assessment, and required follow-up are recorded in [`../billing-e2e/CW_PR_CONSOLIDATION_V3_HANDOVER.md`](../billing-e2e/CW_PR_CONSOLIDATION_V3_HANDOVER.md) on the staging candidate.
