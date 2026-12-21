# STEDI-S3P — Durable Synthetic Billing Provenance

**Date:** 2026-12-20
**Disposition:** STEDI_S3P_PARTIAL
**Branch:** integration/stedi-s2q-20261219
**Starting HEAD:** 34d4210a2cd3e6a5456686dbd9c3a2ea51e53f2d
**Published integration PR:** #1408 (open, Draft at preflight)

## Scope and Git state

This lot adds an M23-owned durable provenance contract for the single server-pinned fictional staging claim and its Test account binding. It does not activate outbound dispatch, introduce a customer-facing simulation route, or change the genuine NOE lifecycle.

At preflight, #1408 was open and Draft at 34d4210a2cd3e6a5456686dbd9c3a2ea51e53f2d, based on the Stedi branch at c1d28843ec2ef313c768deb90623a4c50bbabba5. PR #1301 remained open and Draft. PRs #1406 and #1407 remained open against main and unmerged, at f1a56cb9f586fc792ee4a8518f9e136dc7542617 and 8089b9f0bcc79cff54450e28449c455374080fea. The six original/protected stashes remained present. No unrelated branch was switched or modified.

## Persistence and trust boundary

Migration 1627 adds two M23-owned records:

- m23_staging_synthetic_provenance stores the exact staging deployment, organization, provider, patient, admission/election, claim and source claim version; fixture identity; service period; Stedi Test account and route references; credential reference and fingerprint; synthetic M40 license evidence identities; deterministic simulated NOE scenario/event identities and test clock; content fingerprint; operator actor; expiry; and revocation state.
- m23_staging_synthetic_validation_binding links one successful validation run to the provenance, the input claim version, the post-READY claim version, the validation input hash, and the provenance fingerprint.

The content fingerprint is a SHA-256 over a canonical representation of the binding fields. The application recomputes it on reads. Database triggers make provenance append-only except for one operator-attributed revocation; validation bindings are append-only. Both tables have enabled and forced RLS, with organization-scoped policies.

The bootstrap database role is a non-login, non-superuser, non-inheriting role with no role memberships created by the migration. It receives only table-scoped access for its intended staging bootstrap/read/revocation work. chartwarden_app cannot insert or update provenance. It can read organization-scoped provenance and append validation bindings. The database trigger requires the exact cw_stedi_test_<deployment-id> database, operator actor context, current claim scope/version, and absence of operational NOE history. A validation-binding trigger requires a current READY claim, its latest successful synthetic validation run, exact version/hash/fingerprint linkage, and active unexpired provenance.

The new validation_run evidence_provenance column defaults to ordinary and is immutable. A synthetic_test run requires either the existing qualified disposable S2Q context or an active provenance row for the same claim and source version. A submission guard refuses synthetic validation in production mode and requires the active staging binding for a Stedi Test submission. It does not make dispatch available.

## M40 and simulated NOE integration

M23 continues to consume M40 through an assessment interface; it does not read M40 tables directly. The staged evidence record captures exact synthetic license evidence IDs, physician IDs, jurisdictions, and validity dates. The M40 adapter now exposes an opaque evidence row ID for isolated-test assessments. The staging read adapter re-assesses each exact ID for the full claim service period and requires valid synthetic_test provenance. A genuine or legacy expiry-only record cannot satisfy this staging contract.

The deterministic NOE test helper now lives in an M23 service rather than only under the test directory. Durable provenance can reconstruct the simulated accepted 999/277CA snapshot from its fixture ID, election, test clock, validity window, and event IDs. This remains explicitly simulated; no genuine MAC acceptance, payer date, payer control number, raw acknowledgment, or operational ACK_ACCEPTED record is created. Operational NOE history takes precedence and prevents the synthetic fallback.

The normal M23 validator remains in the path. If a server-composed staging evidence reader supplies the durable NOE snapshot, validation also checks that the normal M40 context contains the exact expected license IDs and the NOE fixture identity. After the normal validation result and READY transition, the validation service can append the durable validation binding. A source version may differ from the READY version only through that binding, which records both.

## Readiness and production refusal

The read-only readiness service verifies the staging database and server-pinned target, current READY claim/version, successful synthetic validation run, latest-run identity, validation binding, route/account/credential fingerprint, content fingerprint, expiry/revocation, operational NOE absence, reconstructed NOE validity, and current date-bounded M40 evidence. It returns only safe refusal/readiness codes and opaque correlation identities. Even on a positive result, dispatchEnabled remains false and the readiness reason is campaign_authorization_required.

At the original S3P checkpoint, ordinary boot did not inject the durable validation or readiness readers. S3P-R now wires them only when the server-composed Stedi runtime is staging and the database identity passes the staging composition checks. Non-staging and absent-database boot remain without these readers. The preparation route receives a safe readiness projection; it does not expose the raw provenance record, M40 evidence, fingerprints, credential identity or X12. The M23 submission route remains refused because `dispatchEnabled` is false and a separate campaign authorization is still required. The database bootstrap roles remain non-login, have no automatic application-role membership, and are restricted to their tested database capabilities.

No M40 synthetic evidence is promoted to genuine verification. No simulated NOE evidence is written into the operational NOE table. No test validation is accepted as ordinary production submission authorization. No HTTP egress, Stedi credential loading, or claim transmission was enabled.

## Focused verification

| Check | Result |
|---|---|
| Focused M23, M40, route, resolver and submission tests | 9 files; 107 passed, 1 skipped, 0 failed |
| Affected TypeScript projects | Passed: packages/mdm, packages/billing, packages/db, apps/backend, scripts; Node 24, 5.5 GiB heap |
| Exact committed migration 1627 through the repository migration runner | Passed on task-owned disposable PostgreSQL; migration chain applied through 1627; target live test 1 passed, 29 skipped |
| Migration live assertions | Passed: chartwarden_app is NOBYPASSRLS and cannot write provenance; bootstrap role is non-login/non-privileged and has no membership; both tables force RLS; both SECURITY DEFINER audit functions place pg_temp last; cross-organization read is empty; invalid claim version and premature validation binding are refused; provenance mutation is refused; scoped revocation succeeds |
| Migration numbering and compatibility | Passed: unique ordinals; migration 1627 declares expand compatibility |
| Tenancy and manifest mirror | Passed; both new tables are declared as M23-owned |
| Architecture documentation check | Passed: 11 documents and 358 path citations; 3 pre-existing missing verified-against stamps remain warn-only |
| Changed-file Biome | Passed with 0 errors, 4 warnings, and 1 informational finding in touched existing files |
| Targeted PHI scan | Passed: 36 staged files clean |
| Gitleaks | Passed: staged content, about 117.9 KB scanned, no leaks |
| git diff --check | Passed after the final code and documentation changes |
| External healthcare/vendor requests and genuine claim POSTs | 0 / 0 |

The disposable database was cw_stedi_test_stedi-s3p-20261220 in the task-owned loopback-only stedi-s3p-pg-20261220 container. Migration setup used the repository migration runner. The database test used the migration administrator for schema reset/fixture setup, SET ROLE m23_staging_synthetic_bootstrap for the restricted synthetic provenance write, and SET ROLE chartwarden_app for application-role permission/RLS assertions. It did not qualify the whole M23 application validator or worker flow.

## Review and remaining gap

The focused independent review found two issues and both were corrected before publication: nested M40 license-binding JSON keys are now canonicalized before fingerprinting (with a property-order regression), and both new SECURITY DEFINER audit functions now put pg_temp last (asserted by the live migration test). No further material security defect was found. The source review found no path that turns the provenance record into an enabled network transport. One status label was corrected to keep the parser's accurate synthetic_provenance_unavailable reason until the reader is actually wired; only a positive read-only readiness check reports campaign_authorization_required. The existing S2Q database capability and historical runtime restrictions were not changed.

The original S3P result was partial because it had no live PostgreSQL proof of real validation, READY, durable binding and rehydrated evidence. S3P-R adds that proof. Remaining partial scope is the operator bootstrap itself: the internal helper is not wired to an operator command or other authorized control plane, does not verify active membership/permission/step-up, and expects per-call route-verification and domain-preparation callbacks. The live test supplies a previously assembled fictional claim and a test callback; it therefore proves evidence composition and validation, but not an operator-driven creation of patient/admission/clinical facts or a server-owned lookup of the actual Test account and route. This is an implementation gap, not a customer-route bypass: no customer route invokes the bootstrap helper.

## STEDI-S3C continuation

Before any online Test dispatch can be considered:

1. Finish and expose only an operator-controlled bootstrap mechanism that verifies active operator authorization and performs supported fictional clinical workflows; bind route/account verification to server-owned configuration. Do not expose it as a tenant API or let `chartwarden_app` create synthetic M40 evidence.
2. Preserve the S3P-R evidence composition, M40 assessment and durable NOE reconstruction. Verify them against the eventual staging deployment database and roles; the current M40 synthetic setup role is limited to the `cw_stedi_test_*` namespace.
3. Keep short-lived one-use campaign authorization, operator step-up/audit, request budget, emergency disable and exact claim/account/route binding in the separate S3C scope before changing any dispatch decision.
4. Keep online worker transport disabled until a separately approved staging deployment and explicit external campaign authorization exist.

## S3P-R — Staging composition and durable READY validation

**Starting HEAD:** `3c6afc08af54d620363c324e082cbdad51b64b3c`
**Branch:** `integration/stedi-s2q-20261219`
**Pre-update PR #1408:** open, Draft; head `3c6afc08af54d620363c324e082cbdad51b64b3c`, base PR #1301 at `c1d28843ec2ef313c768deb90623a4c50bbabba5`.
**Shared dependencies at review:** #1406 open/Ready for Review at `f1a56cb9f586fc792ee4a8518f9e136dc7542617`; #1407 open/Ready for Review at `8089b9f0bcc79cff54450e28449c455374080fea`; neither was merged.

### Implemented composition

- `buildStagingSyntheticEvidenceComposition` is now used by ordinary server boot only when the server-owned runtime is staging and the database role/name contract passes. It verifies the application role and durable provenance, composes the isolated M40 assessment reader, and supplies the normal M23 validation-context port with M40 and deterministic NOE evidence readers.
- M23 selects durable synthetic NOE evidence only when no effective or historical operational NOE exists. It rechecks the NOE fixture identity and the exact M40 evidence IDs against durable bindings. Production M40/NOE composition is unchanged.
- `GET /api/v1/billing/claims/:id/preparation` receives a server-side readiness reader in the staging composition. The safe projection can report complete Test-only evidence and `READY`, while submission remains unavailable. No raw X12, credential value, internal fingerprint or unrestricted provenance is projected.
- `dispatchEnabled` remains `false`. The live scenario did not construct an outbound transport and made no Stedi request.
- Migration `1628_m40_staging_synthetic_license_setup.sql` adds the restricted `m40_staging_synthetic_bootstrap` capability. It is `NOLOGIN`, `NOBYPASSRLS`, `NOINHERIT`, has no migration-created membership, and can insert only synthetic evidence in the `cw_stedi_test_*` database namespace. The existing `chartwarden_app` role has a pre-existing general M40 INSERT privilege for genuine verification workflows; a live application-role attempt to insert a synthetic row was rejected by the table trigger and the row remained absent. No privilege was granted to `chartwarden_app` by migration 1628.

### Disposable PostgreSQL result

The current source for migrations 1625–1628 was applied through the repository migration runner to a fresh task-owned PostgreSQL cluster/database. The tested database was `cw_stedi_test_s3pr`, in task-owned container `stedi-s3pr-pg-20261220`; the checked cluster system identifier was `7721376879805444131`. The task-owned Redis identity was `db1e4340807b87c0827f7901576e25377ece39e3` in `stedi-s3pr-redis-20261220`. Both were on internal Docker network `stedi-s3pr-20261220` (`Internal=true`). No protected database, volume, credential or artifact was accessed. The M23 and M40 setup capability checks still require the `cw_stedi_test_*` database namespace; no online staging database or VPS was tested.

Migration 1628 source SHA-256: `4a63d40d98860c8d9455eb36358ea982815492bb3cf120f205e06e1a7cb75a2a`.

The live staging case uses the fictional Oregon Medicare FFS Routine Home Care fixture from the existing S2Q harness. The ordinary application role remains `NOBYPASSRLS`; it is not a member of either M23 or M40 staging bootstrap roles. M40 evidence is written only through the isolated setup role. The live test then ran the normal M23 validation service and frozen billing rules against PostgreSQL. It read back a complete `all_pass` `synthetic_test` validation run, zero failure rows, the normal `READY` state, the `latest_validation_run_id`, and the durable validation binding with matching source version, READY version, run input hash and provenance fingerprint. It then closed the originating app database client and built a fresh evidence composition on a new client. Readiness re-read current M40 and durable NOE evidence successfully, while returning `dispatchEnabled=false` and `campaign_authorization_required`.

This is a fresh service-composition/readback test, not a separate OS-process restart. The live test’s domain preparation callback returns the already assembled fixture claim; it does not demonstrate an operator bootstrap creating a patient, admission, signed clinical facts or claim from scratch.

### Negative coverage and independent review

The PostgreSQL scenario refuses a mismatched bootstrap operator, mismatched Test account route, wrong tenant/provider/account/route/version readiness inputs, expired provenance and revoked provenance. It confirms the ordinary application role cannot join the capability roles and cannot directly insert synthetic M40 evidence. Existing operational NOE precedence and fingerprint/validation-binding checks remain in the normal reader path. The ordinary production composition and disabled dispatch path remain fail-closed.

The focused independent review found no production dispatch bypass. One **medium implementation gap** remains: bootstrap verification and preparation are supplied as per-call callbacks; operator identity is compared to a pinned user ID but active membership, permission and step-up are not checked; the callback can echo the pinned route instead of performing an authoritative route/account lookup; and bootstrap is not connected to an operator control plane. The service is not reachable from a customer API. This is why S3P-R is partial and must not be represented as an online operator-bootstrap qualification.

### Exact focused verification

| Check | Result |
|---|---|
| S3P-R disposable PostgreSQL live case, Node 24, internal Docker network | 1 passed; the prior S2Q worker case was intentionally skipped in S3P mode |
| M23 validation context, validation service, clinical participants, M5 place-of-service and M40 license tests | 81 passed across 5 files |
| Durable provenance and staging runtime tests | 12 passed across 2 files |
| Preparation API readiness projection test | 1 passed, 59 unrelated cases in that file skipped by test-name filter |
| Backend project TypeScript build, Node 24, 5.5 GiB heap | Passed |
| Migration numbering | Passed: 860 migrations; unique ordinals except declared frozen historical pairs |
| Migration compatibility | Passed: 250 post-1288 migrations declare valid compatibility; 610 remain grandfathered |
| Tenancy | Passed after removing a direct `app.user_id` session read from the application helper; database trigger still enforces recording actor |
| Dependency boundaries | Passed: 10,949 modules and 50,816 dependencies cruised; no violations |
| Changed-file Biome | 0 errors; 22 warning diagnostics from touched existing large files (mostly existing unused-import/optional-chain advisories); changed code formatted |
| Staged Gitleaks scan | Passed: 135.74 KB scanned, no leaks |
| Staged PHI scan | Passed: 16 files clean |
| `git diff --check` | Passed |
| Genuine Stedi/healthcare requests and genuine claim POSTs | 0 / 0 |

The targeted Vitest commands used the Node 24 container and repository-local runner. The live command was `node ./node_modules/vitest/vitest.mjs run apps/backend/__tests__/stedi-s2q-disposable.live.test.ts -t 'rehydrates durable staging' --reporter=verbose`. The 81-test command covered `apps/backend/src/modules/23-billing-medicare/__tests__/{claim-validation-context-port,validation-service,clinical-participants-names,place-of-service-resolver}.test.ts` and `packages/mdm/__tests__/physician-license-evidence.test.ts`. The staging command covered `apps/backend/src/modules/23-billing-medicare/services/{staging-synthetic-provenance,stedi-test-staging-runtime}.test.ts`. The API command was `apps/backend/__tests__/billing-medicare-inject.test.ts -t 'projects durable synthetic readiness'`. The backend check was `node --max-old-space-size=5632 ./node_modules/typescript/bin/tsc -b apps/backend/tsconfig.json --pretty false`. The migration and tenancy checks were `bun run arch:migration-numbering`, `bun run arch:migration-compat`, and `bun run arch:tenancy`; `bun run arch:boundaries` and `bun run arch:compliance` also passed.

The first M40 privilege assertion incorrectly expected the existing general INSERT grant to be absent. It was replaced with a live insert attempt proving the database trigger rejects synthetic evidence from `chartwarden_app`. A first unit-suite invocation used stale test paths and found no tests; the corrected paths produced the 81-pass result above. The first tenancy run identified the helper's direct `app.user_id` read; the helper now verifies the capability role/database/organization, while the existing database trigger enforces actor binding.

The full build, repository-wide tests, global architecture fitness, global lint, complete S2Q-R matrix and an external Stedi campaign were not run. No test result above represents genuine vendor acceptance.

### S3P-R disposition and continuation

The durable validation path is now implemented and qualified in disposable PostgreSQL through fresh service-composition readback. The operator bootstrap, active operator authorization, server-owned route/account lookup and staging-database M40 setup contract remain incomplete. Keep outbound dispatch disabled. The exact next work is to complete those server-owned bootstrap/authorization contracts and separately implement S3C campaign authorization before any genuine Test egress can be considered.

## Publication and cleanup

The evidence commit and published branch SHA are reported with this lot's completion response and PR #1408 update. No PR was merged, no issue was closed, no deployment was changed, and no persistent qualification database or protected worktree was accessed. Only the task-owned disposable PostgreSQL container and volume are eligible for cleanup; no broad Docker cleanup is allowed.
