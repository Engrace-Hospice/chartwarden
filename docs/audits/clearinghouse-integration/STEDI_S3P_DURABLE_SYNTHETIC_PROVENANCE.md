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

The ordinary boot composition does not inject the durable validation reader or readiness reader. The preparation API therefore remains fail-closed and reports provenance_missing when used without a separately composed reader. The internal persistence and reader functions are not exposed as customer API operations. The database bootstrap role has no login or automatic application-role membership, and the runtime continues to require explicit staging identity and the exact disposable database name. The staging runtime parser remains disabled with synthetic_provenance_unavailable when an approval reference is present, because the complete reader/bootstrap composition is not yet wired.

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

This is partial rather than a complete staging evidence qualification. The migration test intentionally uses a minimal synthetic claim row in VALIDATING state to exercise SQL guards; it is not evidence of clinical claim preparation or a successful normal M23 validation. There is no live PostgreSQL test that runs the real validator, reaches READY, writes the successful binding, then reads current M40 and NOE evidence through the complete staging composition. The staging bootstrap orchestration, M40 isolated-test reader registration, and ordinary boot wiring are not implemented. The existing staging API still cannot use these records to authorize dispatch.

## STEDI-S3C continuation

Before any online Test dispatch can be considered:

1. Build an operator-only bootstrap composition that verifies deployment/database/operator identity and invokes normal synthetic clinical workflows; do not expose it as a tenant API and do not let chartwarden_app forge M40 evidence.
2. Register a staging-only M40 isolated-test assessment reader and durable M23 synthetic NOE provider in the verified staging composition, while preserving ordinary production refusal.
3. Run the real M23 validator against a complete fictional claim in disposable PostgreSQL as chartwarden_app; prove READY transition, persisted validation provenance/binding, repeated evidence checks, expiry/revocation, and production-like refusal.
4. Add short-lived one-use staging campaign authorization, operator step-up/audit, request budget, emergency disable, and bind it to the exact claim/account/route before changing any dispatch decision.
5. Keep the online worker transport disabled until a separate approved staging deployment and explicit external campaign authorization exist.

## Publication and cleanup

The evidence commit and published branch SHA are reported with this lot's completion response and PR #1408 update. No PR was merged, no issue was closed, no deployment was changed, and no persistent qualification database or protected worktree was accessed. Only the task-owned disposable PostgreSQL container and volume are eligible for cleanup; no broad Docker cleanup is allowed.
