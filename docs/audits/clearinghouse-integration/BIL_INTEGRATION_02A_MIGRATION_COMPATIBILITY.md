# BIL-INTEGRATION-02A — Stedi Branch Reconciliation and Migration Compatibility

Date: 2026-12-12
Disposition: **PARTIAL — do not transition either persistent qualification database yet.**

## Scope and preserved state

This audit reconciles the unpublished local Stedi qualification branch with the fetched PR #1301 branch and `origin/main`. No persistent migration, service start, database repair, Stedi request, dispatch, credential load, push, or remote PR edit was performed. The local E2E branch and three existing stashes remain preserved.

The initial Stedi head was `c3e8756649a0ab1206f477c3860e8128a8d86996`. A local recovery branch, `recovery/bil-integration-02a-stedi-20261212`, points to that checkpoint. The local E2E branch remains at `66fe8992afb86fcb525276bf9e5e4025d51b0475`.

Fetched refs at reconciliation time:

| Ref | Commit |
| --- | --- |
| `origin/feat/billing-stedi-test-qualification` | `d0c50e89807c363bb827907379e38120364fb806` |
| `origin/main` | `7dcc7604cf19cac7978a64b47dccea3236ecb6f3` |

The common base of the initial local Stedi branch and remote PR branch was `2e078e0425d32d3d756caac39206be5cf5d2536a`. The initial local branch and main shared `a1768f229f6b4512874ba94b415337f665653d72`; the remote PR branch and main shared `0eb39ea170b7b1f9f6748e3e1589639bb41064da`.

Two ordinary local merges were made without rewriting history:

1. `c466c7f7094d288ecfb93c93e728900c7960ecff` merges remote PR #1301 head `d0c50e8` into the initial local head.
2. `9224ab906467558cb9d5c43291b61790ce43b16d` merges fetched main `7dcc760` into that result.

The final local tree is unpublished. The three stashes remain unchanged. PR #1301 is still OPEN/Draft at remote head `d0c50e8`; PR #1302 and #1303 are MERGED; PR #1308 remains a separate OPEN/Draft PR and was not integrated.

## Conflict resolutions and maintainer changes

There were no generated-source conflicts. The main merge had two source conflicts, resolved by retaining each owning contract:

- `compliance/controls.yaml`: kept main's current CW-AC-16 description and the separate CW-AC-57 Stedi control row from the PR branch. YAML parses and CW-AC-57 is present once.
- `packages/x12-837-client/src/clearinghouse/stedi-transport.ts`: retained main's production claim-status inquiry validation and full correlation requirements, while retaining the remote branch's separate Test-only 277CA capture, reservation, response handling, and hold/reconciliation path. A Test response lacking a real vendor submission identifier cannot be given a derived identifier and treated as a vendor response.

The following remote PR commits are ancestors of the integrated tree: `e8a9faf` (Stedi migration renumbering), `d1c3d0e` (M23 worker boundary/import cycle), `102eac9` (named live-suite deferrals), `bdb39e4` (ordinary worker Test dispatch hold), `5bac3b4` (implementation matrix), `d90fd3e` (production-usage credential test context), `6b116b1` (transport conformance payloads), `3e245d6` (main merge), `1437e08` (ambiguous-outcome conformance), `0ad8206` (Test-only environment excluded from production delivery), `81905ab` (migration 1617 audit-writer hardening and index), `4d86932` and `d0c50e8` (compliance register updates). The focused transport/status tests passed after conflict resolution; see verification below.

The integrated source preserves the ordinary worker's `CH_NOT_WIRED` hold for Stedi Test dispatch, the separate dedicated qualification worker, Test/Production credential separation, exact artifact and claim binding, durable one-shot reservation, ambiguous-outcome hold, exact-digest reconciliation, and conservative acknowledgment semantics. The Stedi signed-download hostname policy was not broadened.

## Migration identities and checksums

The five filename-only rename mappings are narrowly enumerated in `scripts/db/migrate.ts`. Adoption requires the existing full-filename alias contract and an explicitly accepted checksum; there is no ordinal-only or generic checksum guessing. An inconsistent canonical ledger row now fails before the legacy row can be retired.

| Historical filename | Canonical filename | SHA-256 | Finding |
| --- | --- | --- | --- |
| `1605_m41_submission_source_binding.sql` | `1612_m41_submission_source_binding.sql` | `de4624c8136ac3bf0ba84420bb3372ccb951eeb92985357eb7602e4e975b2aa4` | Byte-identical |
| `1605_m23_stedi_test_authorization_artifact.sql` | `1613_m23_stedi_test_authorization_artifact.sql` | `c66a3d9a3f9a0b82be0deb451132f1673ac1313d87236cc39ef071321c81d51f` | Byte-identical |
| `1606_m23_stedi_test_artifact_audit.sql` | `1614_m23_stedi_test_artifact_audit.sql` | `d19a320fea1e3a8a208ca99a5bdd19c5d3f0540f8f5a34d428de95339ccd71e2` | Byte-identical |
| `1607_m23_stedi_test_response_evidence.sql` | `1615_m23_stedi_test_response_evidence.sql` | `e5fc6186225778d55d07bee51643d53128502dc1d88230f90c6f08d4e6a882c1` | Byte-identical |
| `1608_m23_stedi_test_report_evidence.sql` | `1616_m23_stedi_test_report_evidence.sql` | `fb4e54e6943edbb4e2f599783b8c6ec51ad8ebfd17c784b87c323c99f9cc474b` | Byte-identical |

Migration 1617 is a new forward migration, not a rename. It sets both Stedi audit functions' `search_path` to `pg_catalog, public, pg_temp` and adds the response authorization FK index. It is classified `expand` and is pending in `bilch2r1`.

The migration runner's locking boundary was also inspected. `ensureLedger()` takes a transaction-scoped advisory lock while creating/adopting the ledger relation. Each pending migration and its ledger insert run together in a transaction. The historical filename adoption statements run after `ensureLedger()` and are individually autocommitted; the runner does not hold one advisory lock across the full alias-and-migration pass. The disposable rehearsal used one runner at a time. Any later persistent transition must serialize migration execution operationally; concurrent runners were not qualified here.

The migration directory has 850 files. `arch:migration-numbering` found no new duplicate ordinals; it reports the repository's 21 frozen historical duplicate pairs. `arch:migration-compat` and `arch:tenancy` passed. Migrations 1613 and 1616 declare `compat: contract`; ordinary deployment must retain the contract-migration hold. On a database where their exact earlier aliases are already applied, checksum-verified adoption prevents replay. If either canonical migration is genuinely pending on a nonempty database, `--hold-contract` must stop before applying any pending DDL.

### Migration 1598 drift — unresolved safety decision

`1598_m3_admitting_clinician_template_grants.sql` is the only same-filename migration whose SQL changed between the initial local tree and fetched main. The recorded legacy checksum is `03eb8ca3edfe004d1f68d0a9b74bcaf020c9c0782e5ec943de3eb8c713a1da51`; current main's file is `d8b15b8cf6b3ec28e8a24618a971eeedadb690949f3d000c9b7ada9d3324d482`. Main's edit adds `r.system_locked = true` to the grant backfill so it does not re-grant removed permissions or add template permissions to tenant-owned roles.

`bilch2r1` records the old checksum for 1598. Its `role_permission` rows do not carry provenance sufficient to identify which existing grants came from this migration versus a deliberate tenant or earlier application action. The read-only audit found grants on unlocked roles, but cannot attribute them safely. Therefore the current strict checksum check correctly refuses the changed already-applied migration. No ledger row or role grant was changed, no checksum was blessed, and no forward cleanup was fabricated. A maintainer must decide a provenance-safe forward policy before persistent migration can resume; the old applied migration must not be silently recorded as if the new SQL had run.

## Persistent qualification database audit (read-only)

`bilch2r1` was reached only through the private local connection configuration. Before each read, the target database was asserted as `bilch2r1` and the session set read-only. The application connection reported `current_user=chartwarden_app`, `transaction_read_only=on`, and `rolbypassrls=false`; it could see the scoped synthetic claim. The separate administrator connection was also transaction-read-only and was used only for ledger/schema inspection.

The ledger has 845 entries and latest recorded name `1608_m23_stedi_test_report_evidence.sql`. It contains the old Stedi 1605–1608 entries with the exact hashes in the table above, and the old 1598 hash. No orphaned ledger entry was found. After alias adoption, the expected files still pending are:

- `1609_m23_definer_search_path_and_fk_indexes_after_1604.sql`
- `1610_m2_audit_scrub_token_hash_columns.sql`
- `1611_m22_document_provenance_audit_scrub.sql`
- `1612_m41_submission_source_binding.sql`
- `1617_m23_stedi_test_definer_search_path_and_fk_index.sql`

No migration was run against `bilch2r1`. Its Stedi artifact and response tables have RLS enabled and forced. Migration 1617's definer hardening/index is not yet present in this database.

The T2 application claim remains unchanged: `e79ba1eb-8a40-42f7-810f-d9ecbdebed21`, version 1, state `VALIDATING`, with the same 21,321-cent charge, 20,895-cent expected payment, 2026-12-10 service date, and TOB 813. The recorded validation still has two blocking failures (`noe_timeliness_5d`, `physician_credentials_active`) and the `election_addendum_signed` warning. `latest_validation_run_id` points at a run not present in `validation_run`; `latest_submission_id` is null even though the original submission row exists. These pointers were not repaired. The only validation row found is the previously documented failed run `16e3d5fc-1f17-4878-b3fc-5b088eeeeba3` (26 rules; 23 pass, 2 fail, 1 warning).

The existing submission `35d7370d-0c92-4413-a9d6-55fe844402d6` is still `queued` / `pending`, has no dispatch start/token or response, and is bound to the expired old local `STEDI` format fixture authorization. The protected artifact row remains encrypted, version-bound to claim version 1, 956 bytes, key version `v1`, SHA-256 `f3fe3a95820e89f5104fd80c97c783a94f0421ef692284c60e4011c6120914b0`. No replacement claim or artifact was created.

Read-only Valkey DB 2 inspection found the matching `claim.submit` BullMQ job in `failed`, with zero waiting/active/delayed work in that queue. The worker remains stopped. The failed job and queued database submission are not proof of dispatch. No queue job was replayed, deleted, drained, or changed.

The local E2E PostgreSQL, Valkey, and RustFS resources are unavailable/stopped. Its API and worker containers were observed restarting, but neither was restarted or changed. Its migration ledger could not be re-read. The previously reported 842-entry ledger and M41 1605 state remain historical evidence only, not reverified in this lot.

## T2 recovery disposition

T2-PREP remains partial and unchanged. Do not resume the worker. A later controlled continuation must, in order: resolve migration 1598 policy; back up and verify the exact `bilch2r1` database and queue state; apply only approved, checksum-safe alias adoption and pending migrations using the migration runner and contract hold; verify source/image identity and production-credential absence; then resolve the claim through supported workflows. The validation failures, expired authorization for the wrong local fixture route, failed BullMQ job, and inconsistent pointers remain blockers. Do not mutate the claim or queue during 02A.

## Persistent transition plan for later operator review

1. Keep the current APIs/workers stopped and Test credentials out of all ordinary runtime configuration. Record the exact source commit and image digests before any process starts.
2. Produce a consistent encrypted backup for each database separately, verify its digest and restore to a disposable database, and record the source database identity. Do not use a cross-environment volume or restore target.
3. Inspect each target's full migration ledger and SQL checksums in a read-only transaction. Stop on any unexpected filename, checksum drift, orphan, duplicate, or schema mismatch. Resolve migration 1598 first through an owner-reviewed compatibility decision.
4. For exact legacy M41/Stedi alias rows, run the versioned migrator's strict checksum-verified adoption. Do not replay byte-identical SQL. Do not baseline missing migrations.
5. Review pending migrations individually. A nonempty database with pending `compat: contract` files must remain held for a separate operator drain/manual procedure. Apply the ordinary `expand` batch only after confirming the migration report and target identity.
6. Keep queue workers stopped while migrations and runtime source are being reconciled. Inspect job state read-only; do not replay the failed claim submission or alter pending records. Confirm no live vendor credential is injected and no external fallback can be reached.
7. Start only the approved API/worker revision after migration and queue checks pass. Confirm each process' image digest/source commit, database name, application role (`NOBYPASSRLS`), Valkey DB/namespace, and egress boundary.
8. Verify health, schema objects, RLS policies, definer search paths, FK indexes, queue state, and that no dispatch occurred. If any identity, checksum, migration, or source mismatch appears, stop and restore using the verified per-database procedure; do not downgrade an already-applied contract migration by running older code against its schema.

`bil_e2e_local` requires its own separately verified backup, database identity, 842-entry ledger re-read, and M41 alias check. It is not part of the `bilch2r1` migration set and must not be inferred from this audit.

## Verification

Focused and cumulative verification performed on the integrated local tree:

- Migration alias/orphan unit suite: 10 passed, including exact checksum adoption for all five renamed files, refusal when the canonical row is drifted, and strict refusal for changed already-applied migration 1598.
- Focused M23/M41/Stedi transport and status suites: 18 files, 225 tests passed.
- Disposable PostgreSQL migration qualification: a fresh chain applied 850 migrations; a simulated ledger with all five old filenames adopted the canonical aliases without replay (`ran=[]`); a repeat was a no-op; contract migrations 1613 and 1616 held before DDL when genuinely pending; changed 1598 failed closed without ledger changes; pending 1617 ran once and then became a no-op. The resulting 1617 function search paths and FK index were inspected. The persistent qualification databases were not migrated.
- The targeted live migration suite passed its selected fresh-chain test (1 passed; 28 skipped by the test-name filter). This is disposable-database evidence, not qualification against `bilch2r1`.
- TypeScript project check passed: 13 source batches, 9 standard test shards, and 1 DOM test shard.
- `arch:compliance`, OpenAPI check (2,171 routes), generated client check, tenancy, migration compatibility/numbering, and changed-file Biome checks passed. The full architecture-fitness run passed 55 of 56 gates; `arch:docling-lock` could not run because `uv` is not installed (the gate requires uv 0.9.10). No other architecture gate failed.
- PHI scan passed across 14,243 files. The staged pre-commit scan also passed on all 6 changed files; Gitleaks scanned 26.68 KB with no leaks. `git diff --cached --check` passed.
- The full repository test campaign did not complete. `bun run test` remained blocked waiting for an idle Vitest worker beyond the configured 180-second hook timeout and was interrupted; exit status was 130. No aggregate Vitest summary was emitted, so repository-wide pass/fail/skip totals are unavailable. The log reports three failing suites: M10 Hope `hope-sfv-screen-flow.dom.test.tsx` (28 tests, 1 failed), M6 Admission `intake-workspace.dom.test.tsx` (16 tests, 1 failed), and `apps/backend/__tests__/onboarding-wiring.test.ts` (5 tests, 1 failed). Thus, among the 49 tests in those reported files, 46 passed and 3 failed; this is only the observed-file subtotal, not the campaign total. The M10 and M6 files and module directories are unchanged from fetched `origin/main`. The onboarding test is also unchanged from main, and the relevant `buildM23ApplicationNoticeWriteService` composition block matches main; the failing assertion expects the obsolete `buildDrizzleM23WriteService` factory name. Error-boundary console traces in `not-found.dom.test.tsx` and `screen-lock-unavailable.dom.test.tsx` are expected by those fixtures and did not appear as additional failed-suite summaries. No baseline test was modified.

During the read-only environment check, no `bilch2r1` API or worker container was present. The `bil_e2e_local` API and worker containers remain in their pre-existing restart loop; neither was stopped, restarted, or otherwise changed. The fresh-chain rehearsal used the task-created isolated disposable PostgreSQL container and its anonymous Docker volume; both are removed by exact identity after verification. The container had no qualification data. No Stedi API call, claim POST, enrollment change, persistent migration, queue mutation, external financial posting, credential load, or application service restart occurred.
