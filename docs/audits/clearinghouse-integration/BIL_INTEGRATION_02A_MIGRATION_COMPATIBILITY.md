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

## BIL-INTEGRATION-02A-R1 — migration 1598 disposition and release qualification

Date: 2026-12-12. Starting source checkpoint: `1d5b305660eb8d57ea4b534231b8082c0b85ef44` on `feat/billing-stedi-test-qualification`. This continuation did not repeat branch integration, migration alias rehearsal, or T2 preparation. It did not start an API or worker, mutate a persistent database or queue, load credentials, contact Stedi, publish a commit, or alter a remote PR.

### Migration 1598 and current role state

The actual PR #1306 change is one security predicate: current `1598_m3_admitting_clinician_template_grants.sql` adds `r.system_locked = true` to the role-permission backfill. The historical and canonical SHA-256 values remain different (`03eb8ca3…a1da51` and `d8b15b8c…d3324d482`). This is behavior-changing checksum drift, not a filename-only rename or an equivalent migration. PR #1306 is merged; the corrected file is present on the integrated source. No checksum alias or exception was added.

The old migration's literal role keys are `rn`, `lpn`, `rn_case_manager`, `director_of_nursing`, `md`, `physician`, `hospice_physician`, `medical_director`, `attending_clinician`, `np`, `nurse_practitioner`, and `pa`. Under the current template catalog, `medical_director` and `director_of_nursing` are the system-locked templates; the other listed keys are tenant-owned role keys.

The only database connection used was an administrator `psql` session to the verified `bilch2r1` database. Each data query was inside `BEGIN READ ONLY` with explicit database and `transaction_read_only` assertions and ended with `ROLLBACK`. No other qualification or production database was accessed. The recorded 1598 application time is `2026-12-08 23:47:17.526054+00`; the audit-trigger migration 0013 was recorded 20.881 seconds earlier. The current role-permission trigger is enabled in ordinary mode, and the migration runner does not change `session_replication_role`.

The sole organization currently present was created at `2026-12-09 00:53:11.949034+00`. All eight currently present organization-scoped roles with a key in the 1598 list were created after 1598, between `00:54:53` and `00:55:53+00`; none has a creation time at or before the migration. Thus none of the currently present target role rows could have been directly modified by the 1598 execution. Four listed keys (`physician`, `attending_clinician`, `nurse_practitioner`, and `pa`) have no current organization-scoped role row.

The current row-level permission facts are:

| Current role keys | Current lock state | `admission.create` | `admission.read` | `billing.eligibility.read` |
| --- | --- | --- | --- | --- |
| `director_of_nursing` | system locked/default | present | present | present |
| `hospice_physician`, `lpn`, `md`, `medical_director`, `np`, `rn`, `rn_case_manager` | tenant-created/unlocked | present on each | present on each | present on each |

This is 24 current grant rows: three on the locked Director of Nursing role and 21 across the seven unlocked roles. It is an observed state table, not an approved desired-permission manifest and not proof that every grant is legitimate.

The audit ledger and retained events provide partial provenance only. Migration 0013 installed the row audit trigger before 1598; no target tenant-role or target permission insert appears at the migration timestamp or in the surrounding five-minute audit window. The only role-permission event in that window was for the unscoped platform role `platform_alert_audience`, outside 1598's `organization_id IS NOT NULL` predicate. A later audit event records creation of the current system-locked Director of Nursing role and its three default grants. No corresponding per-grant history is available for the seven unlocked roles.

That gap is material: the development seed explicitly assigns `ADMITTING_CLINICIAN_DEFAULT_GRANTS`, but it runs under `session_replication_role = replica`; it also removes the demo tenant's audit history before recreating the organization. Current rows and code are consistent with the seed creating the observed unlocked roles and grants, but no immutable seed-run manifest proves that this exact run produced them. The reviewed qualification records do not contain a trustworthy pre-1598 backup or fixture manifest. A seed reset could have removed earlier role rows and their tenant audit records. Therefore:

- **Current rows demonstrably postdate 1598:** all eight current target roles and the sole current organization.
- **Current grants demonstrably introduced by 1598:** none; no current role existed for that migration to target.
- **Current grants demonstrably from the approved seed execution:** not proven for the seven unlocked roles because the seed suppresses row audit and no run manifest is retained.
- **Historical tenant roles before a possible seed reset:** unknown; the available records cannot prove none existed.

There is also a fixture inconsistency: current `medical_director` has `system_locked=false`, while `ROLE_TEMPLATES` declares that key `system_locked=true`. The staff-persona seed creates roles with raw SQL and omits the lock fields, allowing the table default to produce this mismatch. Its grants are present, but neither this observed state nor a role-template default authorizes an automatic rewrite of customized tenant role grants. No persistent row was changed.

### Migration resolution and environment recommendation

Path A is not complete enough to support a global compatibility exception. The evidence establishes that the current role rows were created later, but it does not establish the full pre-reset history of the database. Accepting the historical checksum in the common runner would also authorize the old migration on other databases whose surviving unlocked roles may have been modified. No role-permission cleanup can be derived safely from the current permission set alone.

Path B is unavailable: the catalog/template code is not an independently reviewed, operator-approved desired-grant manifest for this customized tenant. `ADMITTING_CLINICIAN_DEFAULT_GRANTS` describes seed defaults; it does not authorize replacing tenant-owned grants or establish historical provenance.

**Recommended Path C: preserve `bilch2r1` as a frozen historical evidence environment and prepare a separate synthetic successor after owner approval.** Do not add an alias for 1598, baseline the ledger, alter grants, or transition this database. Keep its database, old key material, encrypted artifacts, genuine vendor evidence, attempt markers, migration ledger, and queue evidence intact. Do not copy its role-permission rows, active sessions, expired dispatch authorization, pending/ambiguous submission rows, encrypted artifacts, or queued/failed worker jobs into a successor.

The successor is a plan only; it was not instantiated. Candidate source is the integrated local tree based on `1d5b305660eb8d57ea4b534231b8082c0b85ef44`; this R1 continuation changes only the stale test assertion and this audit, not runtime source. Use a separately approved isolated PostgreSQL resource and Valkey instance/namespace, with fresh RustFS scope as needed. Start PostgreSQL empty and apply the canonical migration sequence using the normal runner; do not copy or import the old ledger. The integrated tree contains 850 migration files, and the previously rehearsed fresh chain applied all 850, including 1617. Contract migrations may run in the fresh empty sequence under the normal runner; do not relax contract holds for a nonempty database.

Keep `bilch2r1` and its Valkey DB 2 queue stopped and frozen with their existing key custody, encrypted artifacts, genuine response evidence and queue records. Before any later review of that old environment, make a consistent encrypted backup, record its digest and database identity, and restore it to a disposable database to prove recoverability. Never use that restore target as the successor. Its currently expected canonical pending list after the five verified filename aliases is `1609_m23_definer_search_path_and_fk_indexes_after_1604.sql`, `1610_m2_audit_scrub_token_hash_columns.sql`, `1611_m22_document_provenance_audit_scrub.sql`, `1612_m41_submission_source_binding.sql`, and `1617_m23_stedi_test_definer_search_path_and_fk_index.sql`; this is planning evidence only, not permission to apply them. The 1598 drift is a hard stop for every in-place migration plan.

For the new environment, use a separate queue namespace and do not copy jobs, sessions, expired authorization, submission records, or artifacts. Provision the synthetic organization/account, M34 key ring, administrator identity and memberships through supported workflows; materialize current system role templates through `materializeRoleTemplatesForOrg`; then create only explicitly approved synthetic staff roles/personas and provider relationships. Verify `medical_director` and `director_of_nursing` lock flags before assigning users. Do not blindly run the destructive all-seed command: review or correct its role-creation ordering in a separate change first. Recreate only the minimum synthetic patient/admission/coverage/clinical/billing foundation needed for a later T2 qualification through owning services; no clinical history or claim is migrated from `bilch2r1`.

Keep workers stopped until the canonical schema and RLS state, role/template flags, NOBYPASSRLS runtime role, source/image identities, fresh key custody, queue separation, Test/Production credential separation and network egress boundary are verified. A later T2 continuation still needs a legitimate physician credential evidence path and external NOE filing/acceptance evidence if the governing validation rule requires it; neither may be fabricated or copied from the frozen database. The environment owner must approve the successor resource, synthetic role policy, any seed correction and the backup/recovery plan before instantiation. A fresh successor proves clean canonical initialization only; it does not prove migration of the frozen database.

### Toolchain and architecture verification

The provisioned binaries are present and executable: `uv 0.9.10` and `pnpm 10.30.3` under the existing private toolchain directory. A task-scoped PATH made `arch:docling-lock` pass; no dependency or global shell configuration changed. The full `arch:fitness` run completed with **56/56 gates passing**, including migration numbering/compatibility, tenancy, compliance, document lock, OpenAPI, client generation, and architecture checks. Three architecture-document verification stamps were warn-only. No production code changed in this continuation.

### Test failure dispositions and bounded campaign

The previously reported M10 and M6 DOM failures did not reproduce when run individually through Node/Vitest with database and vendor variables unset: the M10 file passed 28/28, and the M6 file passed 16/16. M6 emitted an existing React warning about mixing `border` and `borderColor`; its assertion passed. The earlier full-run log did not preserve the assertion diffs, and these results do not establish a specific root cause. Classify both as **not reproduced / likely run-order or resource-sensitive, cause unproven**, not as fixed product defects. Both test files and module directories match the fetched main baseline.

The onboarding-wiring failure was a stale structural expectation, not a missing go-live guard. Current main and the integrated branch bind `buildM23ApplicationNoticeWriteService`, which wraps the Drizzle M23 write service and passes `guardGoLiveOnBillingWrite`. The old assertion expected the pre-extraction factory call. The assertion now checks the current wrapper and guard; the focused test passes 5/5.

The four Vitest shards completed sequentially in the supported one-worker configuration. Each top-level Vitest process ran with an empty environment and no database URL or vendor credential. In shard 3, one test spawned a nested Bun process that independently loaded the workspace `.env`; details and correction are recorded below. The initially reported failure counts below are the actual shard outcomes; where a failure was traced to test-runner environment contamination, the exact test was rerun after correction. The per-shard printed totals are retained because Vitest's status subtotals do not consistently reconcile with its parenthesized total.

| Shard | File results | Test results | Duration and disposition |
| --- | --- | --- | --- |
| 1/4 | 816 passed, 142 skipped (958) | 17,711 passed, 2,842 skipped, 3 todo; Vitest printed 20,560, a 4-test subtotal discrepancy | 3,373.11 s; exit 0 |
| 2/4 | 825 passed, 1 failed, 132 skipped (958) | 17,640 passed, 2 failed, 2,332 skipped, 1 todo; Vitest printed 19,976, a 1-test subtotal discrepancy | 2,623.54 s; initial run omitted the private pinned pnpm directory, so Corepack's pnpm 12 shim attempted a download through the configured unreachable loopback proxy. The two pnpm assertions passed in a focused rerun with provisioned pnpm 10.30.3 (1 file: 2 passed, 13 skipped). No application defect was found. |
| 3/4 | 801 passed, 1 failed, 156 skipped (958) | 15,574 passed, 1 failed, 3,086 skipped, 10 todo; Vitest printed 18,674, a 3-test subtotal discrepancy | 2,459.85 s; one deployment-env test's nested Bun process loaded the workspace `.env` because the test helper did not disable dotenv loading. The local validator then saw unrelated Claim.MD keys and the fixture failed. The helper now invokes Bun with `--no-env-file`; the focused file passes 8/8. No validator or production code changed. |
| 4/4 | 808 passed, 149 skipped (957) | 15,758 passed, 2,338 skipped, 2 todo; Vitest printed 18,108, a 10-test subtotal discrepancy | 2,877.84 s; exit 0 |

Total elapsed shard time was 11,334.34 seconds (3 h 8 min 54.34 sec). The four summaries account for 3,831 file executions: 3,250 passed, 2 failed in the initial shard invocations, and 579 skipped. The two failing shard outcomes were isolated to the test-runner environment and both exact failure cases passed after the tool-path/test-isolation corrections. Across shards, Vitest reported 10,598 skipped tests and 16 todo; do not treat skipped live/database coverage as successful qualification. The printed test totals differ from the status subtotals by 19 tests across the four summaries, so no synthesized aggregate test count is claimed.

Shard 1 did not reproduce the prior idle-worker stall. Shards 2–4 also completed without an idle-worker stall. The old interrupted unsharded run still has no retained evidence identifying an open handle, teardown hook or causal suite. This campaign completed its four non-live shards, but database-backed suites requiring `CHARTWARDEN_TEST_DATABASE_URL` and other explicit live prerequisites remained skipped; the persistent qualification databases were not used. No broad skip, timeout increase, or functional assertion weakening was added.

The nested dotenv load in shard 3 is disclosed as a test-process isolation mistake: the child ran only the environment validator, emitted no credential values, and made no database, network, or vendor request. The helper now passes `--no-env-file` directly to Bun so future runs do not inherit workspace configuration implicitly.

### Independent readiness dispositions and next action

- **Integrated source:** architecture-fitness is green and all four non-live test shards completed. The M6 and M10 failures did not reproduce; onboarding wiring now asserts the current composition wrapper; the two shard failures were isolated to a missing pinned test-tool PATH entry and nested Bun dotenv loading, and both exact cases pass on focused rerun after correction. Changed test files passed focused Biome and targeted TypeScript checks. The run still skipped 579 test files / 10,598 test cases, including database-backed and other live prerequisites, and Vitest's four printed test totals contain a 19-test status-subtotal discrepancy. These checks qualify the local tree against its integrated main checkpoint `7dcc7604`, not today's remote main. Remote main advanced to `f6d2a1f2` after the checks; ten changed paths overlap this local PR delta, including M23 composition, payer resolution, and pinned HTTPS. Current-main compatibility is unassessed and must be reconciled before publication. PR #1301 remains Draft and unpublished.
- **Persistent `bilch2r1`:** not safe for in-place transition without owner-approved migration/grant policy. Freeze and preserve it; Path C is recommended.
- **T2:** remains blocked and unchanged. The old claim/validation pointer inconsistencies, expired authorization, external NOE and clinician-credential validation failures, and queued/failed submission evidence remain for a later separately authorized task. This continuation did not repair or resume any of them.
- **Next environment work:** owner approval of a separate successor resource and corrected/verified system-role seeding order, then prepare the canonical empty database and recreate the minimum synthetic records through supported workflows. Keep `bilch2r1` frozen and do not infer historical migration success from the successor.

This continuation preserved the three existing stashes, recovery reference, unpublished integration history, local E2E branch at `66fe8992afb86fcb525276bf9e5e4025d51b0475`, persistent databases, queue, key custody, and private artifacts. It made no remote changes.

### Remote state checked after local qualification

After the local R1 commit, read-only GitHub checks showed PR #1301 still **OPEN / Draft**, with remote head `d0c50e89807c363bb827907379e38120364fb806`. `git ls-remote` showed remote `main` at `f6d2a1f249cc093dc7b4719640c0303b2e02c79a`, two commits beyond the integrated main checkpoint `7dcc7604cf19cac7978a64b47dccea3236ecb6f3`: `fab55174c6` (#1335, M23 secret-ring sealing) and `f6d2a1f2` (#1339, MLLP frame-size limits). Their diff changes 43 files and intersects ten paths changed by the local PR delta, including `.env.example`, CI, `apps/backend/src/index.ts`, the M23 tenant-clearinghouse resolver, and `packages/shared/src/net/pinned-https-fetch.ts`.

The current main ref was fetched only to the local remote-tracking ref for inspection. No merge, rebase, reset, cherry-pick, or publication was performed. The newer changes are a concrete remaining source-integration blocker; inspect their owning contracts and run the required compatibility checks in a separate controlled reconciliation. The local R1 source disposition is consequently **PARTIAL** against today's remote state, even though the existing local integration's architecture and four-shard checks are documented above. The historical environment disposition remains Path C: freeze `bilch2r1` and seek owner approval before creating a clean synthetic successor.

## BIL-INTEGRATION-02A-R2 — final main reconciliation (2026-12-12)

### Checkpoints and merge

Starting local HEAD was `bd37992ad239030846ee0539de769ebe7b66fb9e` on
`feat/billing-stedi-test-qualification`. Current remote main was
`f6d2a1f249cc093dc7b4719640c0303b2e02c79a`; remote PR #1301 remained at
`d0c50e89807c363bb827907379e38120364fb806`. The two main commits after the previously integrated
`7dcc7604cf19cac7978a64b47dccea3236ecb6f3` were #1335 (`fab55174`, M23 stored-secret ring sealing)
and #1339 (`f6d2a1f2`, MLLP framing and HTTPS response-head limits). PR #1335 and #1339 are merged;
PR #1301 remains open and Draft.

`git merge-tree` showed no conflicts. The selected main checkpoint was integrated by an ordinary
local `--no-ff` merge, with no file conflicts or manual conflict resolution. Final integration HEAD:
`39b3e77958f138a5a7d91deffa16cd06c421817a`. The remote PR branch did not move during the work.
No push or remote PR edit occurred. The local E2E branch, recovery ref, and all three stashes remain
unchanged.

### M23 stored-secret sealing audit

The merged implementation keeps legacy reads while allowing an explicitly configured `ring` writer;
the default remains legacy and `M23_SECRET_SEAL_SCHEME` was not set. Ring values are distinguished by
the version prefix, and a ring read failure does not fall back to legacy decryption. Ring sealing
binds tenant organization, row ID, vendor, mode, purpose, column, and DEK version. Clearinghouse
insert generates the row ID before sealing; updates retain the existing row ID. Resolver, credential
fingerprint reservation, and connection-probe reads all pass that same persisted row ID, organization,
vendor, and mode. MAC credential writes likewise allocate/use the persisted row ID before sealing and
bind provider entity and MAC jurisdiction. The M23 read projections do not expose ciphertext. The
current M23 source has no non-test MAC-secret decrypt consumer; the cipher port and ring reader remain
available for that contract.

Credential fingerprints are derived from the credential and the dedicated fingerprint key, not the
storage ciphertext or sealing scheme. Unit and disposable live tests verify stable reservation
behavior across formats, legacy/ring interoperability, row/tenant binding, missing-key refusal,
rotation/backfill, and audit redaction. The dedicated Stedi Test credential remains a separate
qualification-only process credential; it is not resolved from ordinary tenant production
credentials. No ring rollout, escrow confirmation, backfill, persistent environment change, or
credential operation occurred.

### #1339 applicability

The shared pinned HTTPS implementation modified by #1339 is used by the web-push transport. The
Stedi production and Test transports, standalone probe, read-only reconciliation, Claim.MD transport,
and signed document downloads do not call that helper. The Stedi paths continue to use their injected
`fetch` contracts and their own endpoint, retry, authorization, and download policies. The MLLP
framing changes are in the M29 interface path, separate from Stedi. Therefore #1339 is preserved but
does not explain the historical ambiguous T1 response; the original interruption cause remains
unknown because its original exception was not retained. No automatic retransmission or broader
download hostname policy was introduced.

### Nested Bun environment incident

The affected test launches the inline `deploy.sh` environment-validation snippet. Before the R1
correction, its nested `bun -e` inherited the repository working directory and implicitly loaded the
workspace `.env` symlink to the private configuration (target mode `0600`, parent mode `0700`). A
metadata-only inspection found 39 variable names in that file, covering auth/session, database,
vendor/external API, encryption/credential, and queue/storage categories; the dedicated Test key
name was present and the production Stedi key name was absent. The nested Bun process could read
those values in its own `process.env`. The validator imported only `assertProductionEnv`, which
reports variable names and validation problems, not values; it did not spawn another process and had
no network or database operation. The test output contained names/problems only, with no credential
values or payload artifacts found. This does not erase the fact that the values were present in the
child process memory.

The test now launches that nested process with `--no-env-file`; the regression passed 8/8. The fix
is narrowly scoped to the test helper. No evidence supports credential disclosure outside that
local validator process or an external request, so automatic credential rotation is not indicated
by this incident. Do not treat absence of printed values alone as the basis for that conclusion.

### Verification on the integrated checkpoint

- `bun run build`: passed (13 TypeScript batches).
- `bun run typecheck`: passed (production graph plus 9 Node test shards and 1 DOM shard).
- `bun run arch:fitness`: all 56 gates passed, including Docling lock, compliance, compose policy,
  migration numbering/compatibility, tenancy, OpenAPI, generated client, and injection coverage.
  Three architecture documents emitted existing warn-only missing verification stamps. Bun also
  printed a non-fatal internal `/dev/null` directory diagnostic after the branch-protection gate
  reported success.
- Focused unit/transport verification: 20 files, 452 passed; focused ordinary-worker/Test-dispatch
  verification: 3 files, 34 passed, 1 skipped.
- Disposable PostgreSQL M23 secret-ring live suite: 22/22 passed. Disposable PostgreSQL M23
  tenant-clearinghouse live suite: 72/72 passed. Both used fresh schema and the real
  `chartwarden_app` NOBYPASSRLS path. The temporary database was removed. The persistent
  `bilch2r1` and `bil_e2e_local` databases were not accessed or migrated.
- The four-shard full non-live test campaign from R1 remains historical and incomplete in aggregate
  due printed subtotal discrepancies and skipped live suites. It was not repeated. The persistent
  Stedi application-worker live suite is pinned to `bilch2r1`, so it was not run against that
  database or misrepresented as disposable evidence.
- PHI scan: 14,255 files clean. Gitleaks found no leaks in the working tree (366.78 MB), staged
  changes (14.44 KB), or the 44-commit `origin/main..HEAD` range (699.95 KB). `git diff --cached
  --check` passed after the documentation update.

### Independent readiness dispositions

**Source publication:** suitable for an updated Draft PR, subject to the exact push checkpoint and
required remote scan/review checks at publication. The integrated source passed the build, full
typecheck, architecture gates, targeted M23/transport tests, and the relevant M23 disposable live
suites. Historical full-repository coverage and the live Stedi application-worker suite remain
limitations, not claims of success.

**Persistent qualification environments:** `bilch2r1` remains frozen under Path C because the old
1598 checksum cannot be safely reconciled with the narrower canonical role grant. No 1598 alias,
ledger repair, permission cleanup, migration, successor, or service restart occurred. The local E2E
API and worker were observed restarting with `unless-stopped`; those two application containers
were stopped to keep the persistent dispatch path inactive. Database, queue, network, storage,
credentials, key custody, claims, attempts, artifacts, and evidence remain intact.

T2-PREP remains partial: synthetic account password rotation, NOE timeliness/acceptance, verified
clinician credentials, and supported resolution of the historic claim pointer state remain open.
There is no application-worker dispatch authorization.

### Updated Draft PR #1301 description (prepared, not applied)

**Implemented and qualified**

- Standalone institutional Stedi Test submission and genuine correlated clearinghouse edit rejection.
- Corrected synthetic Raw X12 transaction-date generation and validation, followed by successful
  Stedi Test validation evidenced by a genuine structured 277CA report correlated to the exact
  synthetic PCN.
- Durable one-shot protection for ambiguous transmission, bounded read-only reconciliation,
  structured acknowledgment interpretation, and protected evidence correlation.
- Intercepted application-worker qualification; the ordinary worker remains held from Test dispatch.
- Maintainer changes for M23 legacy/ring secret compatibility, migration alias integrity, MLLP
  framing, response-head limits, security and compliance.

**Remaining limitations**

- Original standalone 837I byte retrieval and raw 277CA retrieval remain unresolved.
- No genuine application-worker dispatch has occurred.
- Synthetic ERA, NOE/NOTR external qualification, and Medicare/payer adjudication are not qualified.
- Historical `bilch2r1` migration 1598 drift keeps that environment frozen; T2 clinical,
  credential, validation, and claim-history prerequisites remain incomplete.
- The full non-live campaign has skipped suites and inconsistent printed totals; focused integrated
  checks and M23 disposable live suites are documented, not represented as a complete repository
  test pass.

The dedicated Test credential reference is `chartwarden-stedi-api-key`; no secret is included.
Issue #727 remains open and this PR remains Draft.

**Publication command after separate authorization:**

`git push origin feat/billing-stedi-test-qualification`

No push, PR body update, readiness transition, migration, credential rotation, external request, or
worker dispatch occurred in R2.
