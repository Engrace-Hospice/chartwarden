# STEDI-S3 — Online Test Runtime and API Qualification

**Date:** 2026-12-20
**Disposition:** `STEDI_S3_PARTIAL`
**Branch:** `integration/stedi-s3-20261220`
**Starting HEAD:** `5997aed28bc690574f206d2a7324b30d2fff61f7`

## Scope and decision

This change adds a server-composed, staging-only Stedi Test boundary and the minimum M23 API contract for readiness preview, explicitly confirmed submission, and submission-history reads. It reuses the existing M23 submission service, transactional outbox, queue, registered worker, tenant-clearinghouse resolver, and Stedi transport. It adds no second worker or submission engine.

The online runtime remains **default-off and unable to dispatch**. Even when a staging deployment has an explicit campaign approval reference, `stediTestStagingRuntimeFromEnv` returns `dispatchEnabled: false` with `synthetic_provenance_unavailable`. This is deliberate: the current M40 synthetic license evidence reader and M23 simulated NOE provider are test-composition capabilities, not durable staging evidence. No environment variable, request field, queue payload, tenant preference, or S2Q database capability can turn this runtime on. A durable staging provenance and authorization contract remains a prerequisite to any online request.

Accordingly, S3 is not online Test readiness, and no genuine vendor call was made.

## Git and PR state

At publication preflight, PR #1408 was open and Draft at head `5997aed28bc690574f206d2a7324b30d2fff61f7`, targeting `feat/billing-stedi-test-qualification` at `c1d28843ec2ef313c768deb90623a4c50bbabba5`; GitHub reported no check rows or review decision yet. PR #1301 was open and Draft at that Stedi head, targeting main at `c40e8c16f34637b8517b9fc8e10935a73e17a74e`. PRs #1406 and #1407 were open, non-Draft, and unmerged at `f1a56cb9f586fc792ee4a8518f9e136dc7542617` and `8089b9f0bcc79cff54450e28449c455374080fea` respectively.

The work started from the local S2Q integration head above on the task branch `integration/stedi-s3-20261220`. The implementation and evidence are intended to be stacked on integration PR #1408; it must not be pushed directly to #1301 while #1408's shared M40/NOE history remains unmerged. The local tracking branch resolved to the same SHA as #1408 at preflight.

The S3 implementation commit is `a39f5da00ac6b9160228c338ef760300ec04380d`; it was integrated with a normal merge as `02273b9cdff22cf617bd0ca5ceb3039e5d3b028e` and pushed to the existing #1408 head branch. After that push, #1408 remained open and Draft, based on the Stedi feature head above, with no check rows or review decision available at the immediate status query. Its description was updated with the S3 partial disposition and exact verification limits. #1301 remained open and Draft. No CI wait was performed. No shared PR was merged, rebased, force-updated, or retargeted by this lot.

## Runtime and routing boundary

`apps/backend/src/modules/23-billing-medicare/services/stedi-test-staging-runtime.ts` parses only server-owned configuration. It requires:

- Exact deployment identity `staging`, production-mode process role `api` or `worker`, and a dedicated deployment ID.
- Exact disposable PostgreSQL service/database naming and `chartwarden_app` identity, plus the dedicated staging Redis identity. The S2Q database capability role is not read or reused.
- One server-pinned organization, provider, claim, patient, admission, operator, election date, Test credential reference, account reference, and credential fingerprint.
- No global clearinghouse fallback, production Stedi key, Claim.MD credential, or historical S2Q fixture binding.
- A separate operator campaign reference before the runtime can even report the campaign as approved. Approval still cannot enable dispatch while synthetic provenance is unavailable.

The runtime is constructed only in `bootChartWarden`; normal requests and jobs cannot select it. The existing production and local S2Q runtime gates remain intact. The tenant resolver refuses non-target organizations and mismatched Stedi account/mode/fingerprint bindings in the staging composition. The worker also checks its durable submission against the configured organization/provider/claim before it can proceed. The current submission record and one-use dispatch state are reused, but a separate staging campaign authorization with its own durable expiry has not been implemented; this remains part of the disabled-runtime prerequisite.

The staging fetch capability permits only the exact Stedi institutional raw-X12 submission endpoint, HTTPS on its default port, POST, no URL credentials or fragment, redirects refused, and credentials omitted. The global fetch is not changed. Tests inject a delegate; production boot does not receive an enabled capability from the current parser.

## API and durable workflow

The existing M23 routes remain behind their current authenticated membership, billing permission, provider/claim ABAC, step-up, idempotency, and `If-Match` checks.

- `GET /api/v1/billing/claims/:id/preparation` now includes a staging-only `stediTest` projection: Test-only status, runtime-disabled reason, bound account reference, current claim version and validation run, blocking findings, missing prerequisite codes, artifact readiness, exact target match, and required user actions. It does not return a credential, key fingerprint source, raw X12, or response body.
- `POST /api/v1/billing/claims/:id/submit` requires `testOnlyConfirmation: true` when a staging runtime is present, verifies the target identity and reviewed Test route, and binds the reviewed source/route/account/config/credential fingerprint and validation-run identity to the existing submission request. Staging submission requests have a shared fail-closed rate limiter when dispatch is enabled. The current parser never enables that state.
- `GET /api/v1/billing/claims/:id/submissions` remains the authorized status/history contract. It exposes durable request/outcome/dispatch state, reason codes, claim correlation, attempt and timestamps. The existing acknowledgment read route remains the source for normalized acknowledgment rows.

M23's normal `writeService.submitClaim` persists the submission and transactional outbox request; the existing registered worker rechecks claim readiness, route/account binding, reviewed source fingerprint, and the durable one-use dispatch state before transport. Its existing `sending`/`in_doubt` state prevents a replay after a possibly-sent request. The route enforces existing permission and step-up at confirmation, but there is not yet a separate staging campaign authorization record with a short expiry. No new worker, outbox, or retry behavior was introduced.

The current ordinary submission projection does not contain a Stedi transaction ID or raw response document. It does not establish raw 277CA retrieval, response-byte persistence, or original-837I recovery. The S2Q response-store evidence remains specific to the intercepted disposable qualification. The later UI must display only the normalized state the service actually persists unless a separately authorized response contract is added.

## Synthetic clinical and billing provenance

The configured identity narrows a future campaign to one synthetic target, but a server-pinned UUID set does not prove that the patient, admission, clinical evidence, license evidence, or NOE history is synthetic. Existing M40 synthetic license evidence is available only through its isolated test composition; it is not state-board verification. The M23 NOE simulator is an in-process test provider; it is not a MAC acknowledgment and is not durable online staging evidence.

The missing follow-up is a M23/M40-owned durable Test provenance contract which:

1. Binds the fictional organization, provider, patient, admission, claim version, validation run, and Stedi Test account.
2. Records synthetic license and simulated-NOE provenance as distinct from genuine verification/acceptance.
3. Is writable only by an approved isolated staging bootstrap/composition and cannot be selected by ordinary tenants or API payloads.
4. Is checked by claim validation, the submission authorization service, and the worker under the same account/claim binding.
5. Cannot turn an isolated `READY` result into production eligibility or a genuine Medicare acceptance.

This requires a domain and storage decision before dispatch can be activated. No synthetic marker was added to a genuine NOE row, no fake `ACK_ACCEPTED` event was inserted, no M40 evidence was promoted, no clinical signature was fabricated, and no validation rule was bypassed.

## Production and deployment containment

The source-level boundary is default-off, requires an explicit staging deployment identity, and rejects production-mode fallback configuration. Ordinary bootstrap cannot receive an enabled runtime from the environment parser. The special migration 1626 S2Q capability and database-name restriction were not changed.

The tracked `deploy/production/SECONDARY_DEPLOYMENT.md` describes the secondary host as an independent **production** installation: it receives the same main-built image, has its own production environment, credentials, volumes, and tenant data. It does not define a staging-only application/worker identity, a Test-only secret set, an isolated synthetic tenant bootstrap, or restricted Stedi-only egress. Therefore it is not qualified for this workflow and must not be repurposed by enabling development mode or reusing its production environment.

Before a first genuine Test request, a separate operator-owned staging deployment must provide:

- A separately named app and worker deployment, database, Redis, encrypted artifact store, backups, and logs; no production dataset, credentials, or user/tenant access.
- Dedicated `chartwarden-stedi-api-key` Test credential provisioned through the approved secret manager and a verified account reference/fingerprint; no production key fallback.
- A bootstrap process that creates only the approved fictional tenant/provider/user/patient/admission and durable M40/M23 Test provenance above.
- Short-lived operator permission and campaign approval bound to that one tenant/provider/claim/account, with step-up, an auditable activation event, one-use request limits, and an emergency disable path.
- Network policy that denies general Internet and payer egress by default, then allows only the approved Stedi Test raw-837I endpoint for a separately authorized campaign. No production API or arbitrary S3 destination is allowed.
- Reviewed migrations and role grants, disposable rollback/restore evidence, health checks, and a preflight proving process role, database identity, RLS role, Redis identity, key fingerprint, target identity, route, and disabled-by-default state before any egress.

No production deployment file, secret, or VPS was modified. No persistent VPS migration was run. Deployment readiness is not established.

## Focused verification

All test processes used an empty explicit environment, Node 24, and `BUN_OPTIONS=--no-env-file`; the workspace `.env` was not sourced, and no credential-loading code or credential file was used. The tests used synthetic keys only inside fixtures. HTTP tests used Fastify injection and intercepted fetch delegates. These tests ran as local processes, so no OS network-namespace isolation is claimed; none of the test code made an external healthcare or vendor request.

| Check | Result |
|---|---|
| Staging runtime, resolver, M23 clearinghouse submission, preview integrity, and API rehearsal tests | 5 files; 57 passed, 1 skipped; no failures |
| Affected TypeScript projects (`packages/billing`, `packages/x12-837-client`, `apps/backend`) | `tsc -b packages/billing packages/x12-837-client apps/backend --pretty false`, Node 24 with a 5.5 GiB heap; passed |
| Changed-file Biome | 16 source/test files; 0 errors and 26 warning diagnostics (unused imports/parameters and optional-chain suggestions in existing touched files); command exited 0 |
| Architecture documentation check | Passed: 11 docs and 358 path citations; 3 existing missing `verified-against` stamps remained warn-only |
| Targeted PHI scan | Passed; 19 source/test/documentation files clean |
| Gitleaks | Passed on staged content with `gitleaks protect --staged --redact`; approximately 58.3 KB scanned, no leaks |
| `git diff --check` | Passed |
| Disposable PostgreSQL/BullMQ staging API path | Not run; dispatch parser remains disabled and the synthetic provenance prerequisite is absent |
| Genuine Stedi/healthcare request count | 0 |
| Claim POST count | 0 |

The historical S2Q live run remains evidence for the disposable S2Q composition only. No intercepted test here represents a genuine Stedi submission or vendor acceptance.

## Credential-exposure follow-up

The S2Q-R note about exploratory output does not identify a value or a shared destination in the checked-in report. Metadata-only review found no credential-bearing content or private path in the current staged diff, the S3 report, or the local Git outgoing content; no PR artifact or CI run existed for this S3 change at preflight. This cannot establish whether a local terminal recorder retained the earlier transient display. No credential file was opened for this assessment and no rotation was performed. If the operator's terminal/log retention inventory shows that output left the trusted local session, follow the existing secret-management rotation procedure before any future Stedi use.

## S4 and first-request prerequisites

S4 may build the UI against the current normalized readiness and submission-history contracts while keeping submission disabled. It must present Test mode explicitly, show real validation blockers, require the existing permission/step-up and Test confirmation, prevent duplicate actions, and show only persisted submission/acknowledgment states.

Before a first genuine Stedi Test POST, complete and review the durable synthetic-provenance/authorization contract, establish isolated staging infrastructure, verify the dedicated credential/account binding without fallback, qualify the production-mode API/outbox/BullMQ/worker path with intercepted HTTP against that staging-shaped environment, confirm egress policy and emergency stop, and obtain a separate explicit operator authorization for the exact campaign. This report authorizes no such request.

**Conclusion:** backend scaffolding and focused offline API/security behavior are implemented, but online dispatch, durable synthetic evidence, and deployment isolation remain unqualified. Keep PR #1408 Draft until its publication and check state is refreshed; do not mark #1301 ready on the basis of this work.

## STEDI-S3P follow-up

On 2026-12-20, STEDI-S3P added migration 1627, M23-owned staging synthetic provenance and validation-binding tables, an immutable validation-run provenance label, an internal durable NOE reconstruction/readiness contract, and a read-only M40 evidence adapter. The targeted database test confirmed the migration's exact final source, forced RLS, restricted bootstrap-role shape, organization scoping, invalid-binding refusal, and one-time revocation.

The parser remains disabled with synthetic_provenance_unavailable when an egress approval reference exists. The internal evidence reader and bootstrap orchestration are not wired into ordinary staging boot; the normal validator-to-READY-to-durable-binding path was not exercised in PostgreSQL. The runtime still cannot dispatch, and S3 remains partial. See STEDI_S3P_DURABLE_SYNTHETIC_PROVENANCE.md for the implementation and qualification boundary.
