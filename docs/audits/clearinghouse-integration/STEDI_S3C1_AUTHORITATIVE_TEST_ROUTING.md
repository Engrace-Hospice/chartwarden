# STEDI-S3C1 — Authoritative Test Routing

**S3C1 result:** `STEDI_S3C1_PARTIAL` (historical initial route-reader qualification).
**S3C1-R result:** `STEDI_S3C1R_PARTIAL`.

The server-owned Stedi Test route resolver and restricted operator lifecycle are implemented and exercised against disposable PostgreSQL. Most requested route/configuration/EDI negative and drift cases passed. The positive active-account path, which requires a genuinely verified and unexpired tenant-held Stedi BAA, was not qualified; no BAA or vendor verification was fabricated. A few lower-severity negative cases are also listed below as not individually exercised. Staging dispatch remains disabled.

## References

- Branch: `integration/stedi-s2q-20261219`
- Starting HEAD: `dddbfe09993b4450c5806ab09781a54c2de327de`
- S3C1-R starting HEAD: `ef6a56c4328af98ff9375003c25bd14c897943a9`.
- PR #1408 remains the existing Draft integration PR; its base and remote head were unchanged at preflight.
- Related shared PR histories were preserved; no merge, rebase or deployment occurred.

## Authoritative routing contract

The resolver in `apps/backend/src/modules/23-billing-medicare/services/stedi-test-payer-route.ts` receives only the server-pinned staging target. It does not accept account, payer, submitter, receiver, route fingerprint or caller-provided proof as authoritative. Its dependencies are supplied at server composition. It refuses if the runtime is not the pinned staging identity, the target differs, or dispatch is enabled.

Under `withOrgContext` it reads and binds:

- The exact claim, tenant, provider, patient, admission and service period.
- Effective Medicare FFS coverage for the complete service period and the active canonical Medicare payer/X12 payer ID.
- The tenant's persisted Stedi Test clearinghouse configuration, status, attested verification metadata and credential fingerprint identity.
- The approved M23 Stedi Test route for the exact organization, provider and payer, effective over the claim service period and bound to the current clearinghouse configuration version.
- The current provider-scoped `billing_edi_profile` with route key `stedi`, including submitter, receiver and application code.

The resolver returns a proof containing the approved Stedi-specific payer ID, account and credential references/fingerprint, route fingerprint, EDI party identifiers, and opaque route/config record IDs. It never returns the credential.

Migration `1629_m23_stedi_test_payer_route.sql` adds the Test-only M23 route record. It is organization scoped, provider and payer scoped, tied to a tenant clearinghouse config, effective dated, approval attributed, auditable and disable/revoke only after creation. RLS is enabled and forced. `chartwarden_app` receives `SELECT` only; `chartwarden_admin` has `INSERT` and can update only revocation/disable fields. The migration administrator was used only for disposable fixture setup. No general account or payer-routing redesign was added.

The route fingerprint is a versioned SHA-256 digest over canonical route, claim, payer update, config and EDI profile facts. Credential identity keeps the existing contracts separate: `credentialAccountReference()` is compared to the pinned account reference, while the existing keyed HMAC fingerprint and key ID are compared to the persisted tenant config. The resolver does not treat the HMAC fingerprint as a SHA-256 digest or log the decrypted credential.

The resolver is wired into the server-owned staging bootstrap, staging clearinghouse context and 837I party/profile selection. A missing resolver refuses the staging context. Ordinary non-staging routing and Claim.MD behavior are unchanged. No customer-facing route or campaign authority was added.

## PostgreSQL qualification

The exact committed migration source was applied by the repository migration runner to a fresh task-owned database. The registry row for migration 1629 has checksum `4e8c0de33449675cbb1c733bdfd82dcd7f81dec3ec6b1a55baf78f667c3099b3`, matching the committed migration file. The database identity was `cw_stedi_test_s3c1r3a7` on task-owned cluster system identifier `7721423002248036387`.

Live metadata checks confirmed `chartwarden_app` is login-capable and `NOBYPASSRLS`; the new route table has both RLS and FORCE RLS enabled. Its tenant policy constrains `organization_id` to `app.org_id`. The role has `SELECT`, not `INSERT`; the internal admin role is `NOLOGIN` and has `INSERT`, but only the listed status/revocation fields are updatable. The test executed its normal reads as `chartwarden_app` and confirmed a foreign-tenant route row was invisible.

The disposable test used fictional identifiers and a synthetic-only encrypted credential generated in-process. It did not read any private credential file or use a genuine Stedi key. Test services ran in an internal-only task-owned container network. Repository paths were mounted read-only; writable test cache locations were temporary volumes. The database and Redis resources were task-owned and removed after qualification.

## Focused results

| Check | Result |
|---|---|
| Disposable M23 staging integration | 1 passed; 1 existing worker case skipped in S3PR mode; 0 failed. The passing test covers normal assembly/validation/READY and durable evidence rehydration, plus S3C1 route setup and checks. |
| Authoritative route resolution | Passed for exact synthetic Stedi Test config, effective claim coverage, approved payer route and matching EDI profile. |
| Staging context binding | Passed: resolved payer, account reference and route fingerprint feed the staged 837I context. |
| Missing resolver | Passed: staging context refuses instead of echoing target data. |
| RLS and write boundary | Passed: `chartwarden_app` cannot insert and cannot see the foreign-tenant route. |
| EDI drift | Passed: changing the receiver/profile version after route review is refused. |
| 837I loader unit regressions | 66 passed across the directly affected loader and clearinghouse-context tests; the new case proves stage route selection and fingerprint/account binding. |
| Backend TypeScript project | Passed with Node 24 and a 5.5 GiB heap. |
| Migration numbering / compatibility / tenancy / manifest mirror | Passed: ordinals unique; migration compatibility declarations valid; tenancy check passed; manifest mirrors matched. |
| Changed-file Biome | 0 errors; 21 warnings, all in the large backend composition root (`apps/backend/src/index.ts`). The remaining changed source files had no diagnostics. |
| Architecture/module/ADR documentation checks | Passed; three pre-existing missing `verified-against` stamps were warn-only. |
| External healthcare/vendor requests | 0. Genuine claim POSTs | 0. |

The route-focused unit command used the installed Node 24 Vitest runner with `BUN_OPTIONS=--no-env-file`. The live PostgreSQL test used `STEDI_S2Q_LIVE=1` and `STEDI_S3PR_LIVE=1`; no vendor transport was activated. These intercepted/offline checks do not establish a genuine Stedi transaction or vendor acceptance.

## Coverage limits and next boundary

This is a partial qualification. The current evidence does not yet cover every requested negative scenario, including draft/inactive account states, all wrong-account and wrong-payer permutations, route expiry/revocation, credential rotation, route-record concurrency, and stale-cache behavior. No route cache exists in this implementation; each resolution re-reads the bound records. Full route-record lifecycle and approved operator provisioning are not exposed yet. S3C2 must add that control-plane ownership and complete the remaining negative matrix before campaign authorization can consume this as a fully qualified operator-managed route.

The persisted config's Stedi connection verification is still the existing administrator attestation, not proof of a vendor-side connection. The new route record establishes reviewed Test routing only; it does not establish production enrollment or a real payer route. Account-specific storage download qualification and long-term hostname stability remain as previously documented.

`stediTestStagingRuntimeFromEnv` still yields `dispatchEnabled: false`; this change does not activate Stedi HTTP. No campaign table, request budget, emergency activation control or external request was added. A valid route proof is not submission authority.

## Cleanup and preservation

Only task-owned disposable PostgreSQL, Redis, volumes and internal networks were removed after the final checks. The six pre-existing stashes and protected references were not changed. No persistent qualification database, private credential, protected fixture, production/secondary VPS or unrelated worktree was accessed. The local implementation and sanitized evidence are limited to this staging route/read path.

## S3C1-R — Operator route lifecycle and disposable route matrix

**Starting HEAD:** `ef6a56c4328af98ff9375003c25bd14c897943a9` on `integration/stedi-s2q-20261219`.
**PR:** existing Draft #1408; the existing stack and base were preserved.
**Disposition:** `STEDI_S3C1R_PARTIAL`. Operator-owned Test route provisioning, revocation, and the exercised disposable route matrix passed. The active-account/verified-BAA branch and the listed individual edge cases remain unqualified.

### Operator provisioning and route authority

The operator-only platform route surface is served at:

- `GET /api/v1/platform/stedi-test-payer-route` — preflight and current route state.
- `POST /api/v1/platform/stedi-test-payer-route/approve` — create or idempotently repeat approval for the pinned staging target.
- `POST /api/v1/platform/stedi-test-payer-route/:id/disable` — versioned disable.
- `POST /api/v1/platform/stedi-test-payer-route/:id/revoke` — versioned terminal revocation with a constrained reason.

The routes use existing platform clearinghouse permissions, `platform_ops` ABAC, server-derived session actor context, fresh step-up for writes, AI-actor refusal and idempotency-key enforcement. Request data cannot provide operator, membership, tenant/provider target, account, credential identity, route fingerprint or a resolver callback. The target is server-pinned. SQL repeats active-user, active-membership, platform-ops role and membership-expiry checks. The service verifies both the ordinary `chartwarden_app` database identity and the separate privileged platform connection before route writes.

Migrations 1630 and 1631 add narrow route lifecycle functions and scoped platform source reads. `chartwarden_app` has no route insert/update or lifecycle-function execute privileges. Route identity is append-only; only approved-to-disabled or approved-to-revoked transitions are allowed. Version checks, transaction-scoped locking, overlap exclusion, exact-repeat idempotency and conflict refusal are enforced. Audit records include actor, membership, scope, correlation and outcome without credential contents. Approval is identified as `operator_reviewed_test_route`; no vendor verification is claimed.

The service resolves the route from persisted Stedi Test configuration and synthetic credential identity, current claim and Medicare FFS coverage, active canonical payer, provider-scoped EDI profile and exact account/configuration versions. Account-reference and keyed-HMAC fingerprint comparisons retain separate semantics. The payer-facing identifier is operator-reviewed Test routing evidence, not a vendor-confirmed route. Each lookup rereads persistence; there is no route-result cache.

### PostgreSQL, RLS and concurrency

The disposable integration used `chartwarden_app` with `NOBYPASSRLS` for ordinary resolver reads. A separate task-owned platform login held the reviewed platform carrier grants. Both an application-role pool and a platform-role pool pointed at a wrong task-owned database were refused with `STEDI_TEST_ROUTE_ADMIN_DATABASE_MISMATCH` before route mutation. The check ran inside the platform transaction before bypass audit and lifecycle function execution; it checked the expected staging database name, non-superuser status, platform membership and both function grants.

The live suite verified cross-tenant route invisibility, app-role insert/update/function refusal, repeated and concurrent exact approval idempotency, conflicting approval refusal, expired platform-role membership refusal, inactive membership refusal, missing step-up refusal, stale transition version refusal, concurrent preflight/disable behavior, terminal revocation and no reactivation. Durable route creation and transition audit rows were read back. A temporary table named `audit_event` could not shadow the schema-qualified route audit trigger.

### Negative and drift matrix

| Area | Disposable PostgreSQL coverage |
|---|---|
| Account presence/state | Valid verified Test config; absent config row; draft/unverified config; wrong vendor; Production mode; invalid active-state write refused by the database constraint. Active config with verified, current, vendor-specific BAA; expired BAA; and revoked BAA were not qualified. |
| Account/credential binding | Wrong pinned account; Production credential reference refused by runtime parsing; synthetic credential rotation; stale/mismatched keyed HMAC fingerprint; config version drift. Missing fingerprint and fingerprint key ID were not separately exercised. A missing secret on a verified config is blocked by the persisted config constraint, but that constraint case was not independently tested in this route suite. |
| Tenant/provider/payer | Wrong pinned tenant/provider; missing coverage mapping; expired coverage; unrelated payer mapping; wrong canonical payer identity; service period outside approved route dates. |
| Institutional EDI | Matching profile; missing profile; wrong provider-scoped and organization-scoped profiles; submitter, receiver, receiver application code and profile-version drift. |
| Fingerprint/route state | Current canonical fingerprint; incorrect fingerprint; payer/config/EDI drift; no stale cache; disabled/revoked routes refuse; concurrent preflight and disable. |
| Lifecycle | Absent-route preflight; valid approval; exact repeated and concurrent approval; conflicting payer identifier refusal (sequential); disable; revoke; terminal transition/re-activation refusal. Concurrent exact-versus-conflicting approval was not separately exercised. |
| Authorization/privilege | Missing/stale step-up; unknown operator; suspended membership; expired platform role; cross-tenant read denial; wrong platform role/database refusal; app role has no write authority. |
| Test/Production boundary | Stedi/Test-only route; Production mode and Production credential refusal; route views report `dispatchEnabled: false`; no campaign or outbound transport is composed here. |

### Focused verification

- `apps/backend/__tests__/stedi-s2q-disposable.live.test.ts`: **1 passed, 1 skipped, 0 failed**. The passing stateful PostgreSQL case includes route lifecycle, the negative/drift matrix, RLS, platform-pool misbinding and audit checks. The skipped case is the separate historical S2Q worker scenario, intentionally skipped in S3PR-only mode; it is not counted as route evidence.
- `apps/backend/__tests__/m34-stedi-test-route-admin-routes.test.ts` and `apps/backend/__tests__/m23-clearinghouse-stedi-route.test.ts`: **2 files, 6 tests passed**. The HTTP route tests exercise permission, ABAC, step-up, idempotency and strict request-body refusal. They use a test authenticator and do not requalify the production session provider.
- Backend TypeScript project and the targeted TypeScript program for the affected route/live test files: passed with Node 24 and a 5.5 GiB heap.
- Tenancy: passed. Migration numbering: passed (863 migration files, unique claimed ordinals apart from frozen historical pairs). Migration compatibility: passed (253 migrations checked from 1288). Route reachability: passed (310 registrars). `arch:compliance`: passed after the evidence update; CW-AC-57 remains `partial`.
- Changed-file Biome: 0 errors, 22 warnings and 1 informational finding. Warnings are existing unused-import diagnostics in large composition files; the informational finding is the existing `String.raw` notice in `scripts/check-tenancy.ts`. The new route service, route files and route tests had no Biome warnings.
- `git diff --check`: passed.

Migration source hashes: `1630_m23_stedi_test_route_operator_lifecycle.sql` = `028c1d6c5582c7cead195f2c4ee37caf5468ab16e96ce28cc30eb1e8d54b84f3`; `1631_m23_stedi_test_route_operator_source_reads.sql` = `9220bc55bfd7efaeae7c3d6133e85109c7bd136e0c7bc2ac75e1eec1d0c5d6fa`.

Tests ran with fictional account/credential material in a task-owned internal-only Docker network. No genuine key or private credential path was read. External healthcare/vendor requests and genuine claim POSTs were both zero.

### Review and remaining boundary

Independent focused review found no remaining Critical or High issue. A Medium finding identified that the separate privileged platform pool was not database-bound; the service now checks it within the platform transaction before audit bypass and route functions, and wrong-role/wrong-database live cases pass. The compliance review identified stale CW-AC-57 wording/evidence; the control now references the route lifecycle and its migrations/tests while remaining `partial`.

The active-account path is the material remaining routing qualification gap. Existing configuration rules require a verified BAA for a transmitting account to become active. No genuine BAA evidence was available for the fictional account, and this qualification must not manufacture a document reference or operator verification to force that branch. The code rejects BAA revocation and expiry for active configuration, but those active-state cases remain unqualified. The resolver's verified-but-not-active Test account path and its route lifecycle were qualified.

The missing credential-field, missing-secret constraint, and concurrent exact-versus-conflicting approval cases above are lower-severity coverage gaps; no defect was observed in the corresponding fail-closed checks or database constraints. They remain explicitly unqualified rather than being counted as passes.

This lot does not implement full synthetic clinical bootstrap, campaign authorization/budget, emergency dispatch disable, vendor egress, online deployment or clinical preparation. It does not establish vendor-side account/route confirmation, payer acceptance, production enrollment or genuine Stedi acceptance. The staging runtime remains `dispatchEnabled: false`. No external healthcare request or genuine claim POST occurred.

Only task-owned PostgreSQL, Redis, internal network and temporary runner files were used. The disposable PostgreSQL container `cw-s3c1r-pg-auditfix-20261220-c8e1` (container `44e2504153f7d78c4465154f551c6af75779bfa149950ab2fec419313553181e`, system identifier `7721462756919373865`), Redis container `cw-s3c1r-redis-20261220-c8e1` (container `b4e51b38ab3cde926e096d157ff8569edc264b4742823c88806288369aad820f`, run ID `f74c197cefe6e7c56346a7670867ec72fc2e6c93`) and internal network `cw-s3c1r-net-20261220-c8e1` (ID `9b9f8185bf3ebcd1b9c7a595c07dc8df247503af47d8012390fba52072d1ce2d`) were verified and removed after testing. The additional wrong-target database created within the disposable cluster was confirmed absent by the test cleanup. Temporary runner files under `/tmp/cw-s3c1r-c8e1` were removed. No protected database, persistent credential, unrelated branch, worktree or stash was accessed or changed. No PR was merged, deployment made or production functionality activated.
