# STEDI-S3C — Operator Bootstrap and Campaign Authorization Disposition

**Disposition: `STEDI_S3C_PARTIAL`**

This lot hardens the reusable operator authorization and bootstrap composition boundary. It does not qualify the complete staging bootstrap or campaign dispatch workflow. Outbound dispatch remains disabled.

## References and PR state

- Starting and integration branch: `integration/stedi-s2q-20261219`
- Starting HEAD: `19636bd3918ecbc620714d49ba6d43f704d3e9b4`
- Published #1408 head at preflight: `19636bd3918ecbc620714d49ba6d43f704d3e9b4`
- #1408: open, Draft, targeting `feat/billing-stedi-test-qualification` at `c1d28843ec2ef313c768deb90623a4c50bbabba5`
- #1406: open, Ready for Review, head `f1a56cb9f586fc792ee4a8518f9e136dc7542617`; not merged
- #1407: open, Ready for Review, head `8089b9f0bcc79cff54450e28449c455374080fea`; not merged
- #1408 had no status-check rows or review decision at preflight.

The local worktree was clean before this lot. The remote #1408 branch matched the local starting SHA and did not advance during implementation.

## Implemented boundary

`buildStagingSyntheticBootstrapService` no longer accepts route verification or domain preparation callbacks on each bootstrap call. Those dependencies are fixed when the service is composed. Each call supplies only the server-derived actor context and optional time bounds. The service still verifies the exact staging database and role identities, route proof fields, target claim/admission/provider scope, claim version and state, M40 evidence, provenance persistence and read-back.

A new operator authorization service uses the existing M2 `SessionContextResolver`, M3 effective permission resolver, and M2 `stepUpFreshFor` policy. It checks the pinned staging operator, active staff session and membership as resolved by M2, provider scope, `billing.claim.submit`, and current step-up. Authorization decisions are recorded with the M4 audit helper using a correlation ID and without session tokens, credentials, X12 or patient details. Missing resolver data, permission or fresh step-up refuses the operation.

The bootstrap service is not registered as a customer route or worker capability. No operator control-plane command or endpoint currently invokes it. The S2Q/S3P fixture was adapted to the fixed composition shape and runs the authorization code with an in-memory M2 session resolver and test M3 permission resolver. Its route and domain preparation services remain test adapters, and it still starts from an already prepared synthetic claim. This is not production-backed operator or route qualification.

## Account and route lookup

The service contract now requires a server-composed route resolver and checks Stedi vendor, Test mode, account reference, credential reference and fingerprint, route fingerprint, payer identifier and submitter identifier against the server-pinned target.

There is no authoritative Stedi payer-route resolver wired for this bootstrap. The persisted `tenant_clearinghouse_config` contract records vendor, mode, status and credential fingerprint, but not the complete payer/submitter route identity required here. The existing `buildClaimPayerRouteStatus` path is specifically Claim.MD-oriented and returns `not_applicable` for an organization without a Claim.MD account. The S2Q/S3P fixture adapter echoes its synthetic target and is not evidence of an authoritative route lookup. A production-capable route resolver and route-drift test remain unqualified.

**S3C1 follow-up:** the missing read-side authority was subsequently implemented in `STEDI_S3C1_AUTHORITATIVE_TEST_ROUTING.md`. Migration 1629 adds an M23-owned, organization/provider/payer-scoped Stedi Test route record; a server-composed resolver rechecks the route against the current tenant Stedi/Test configuration, synthetic credential identity, effective Medicare FFS coverage, canonical payer and current EDI profile under `chartwarden_app` RLS. S3C1 proves a valid route, EDI drift refusal, cross-tenant invisibility and lack of app-role insert privilege. It does not add a route-management control-plane workflow or qualify every account, payer, expiry, revocation and concurrency refusal case. Dispatch remains disabled.

## Synthetic domain preparation

The domain-preparation dependency is now a fixed in-process service contract, but no staging implementation is bound to it. The existing S2Q fixture proves validation of an already assembled fictional claim; it does not prepare a new fictional patient, admission, election, clinical documents, CTI, legitimate clinician signatures, level of care and claim through supported M5/M6/M23 workflows.

No synthetic physician evidence was promoted to genuine verification. No fake operational NOE acceptance was inserted. No clinical signature or attestation was fabricated. No S2Q fixture shortcut was represented as a supported staging workflow.

## Campaign and dispatch status

No campaign table, migration, approval lifecycle, budget reservation or emergency-disable record was added. The existing claim submission authorization is not a substitute for a distinct campaign grant. The ordinary submission API and worker do not yet recheck durable campaign authority or atomically reserve a campaign POST budget.

`stediTestStagingRuntimeFromEnv` continues to return `dispatchEnabled: false`. No code in this lot enables its HTTP capability. There is no operator activation or campaign control-plane entrypoint, and no intercepted end-to-end campaign was run. The existing status/history APIs were not changed.

## Verification

| Check | Result |
|---|---|
| Targeted Vitest command covering operator authorization, staging provenance/runtime and preparation projection | 4 files passed; 18 tests passed, 59 skipped by the test-name filter, 0 failed |
| New operator authorization unit cases | 5 passed: matching M2 session/provider scope plus M3 permission and fresh step-up; pinned-operator refusal; missing/expired session refusal; missing permission refusal; stale step-up refusal |
| Backend TypeScript project | Passed with Node 24 and a 5.5 GiB heap: `node --max-old-space-size=5632 ./node_modules/typescript/bin/tsc -b apps/backend/tsconfig.json --pretty false` |
| Changed-file Biome | Passed on 5 changed TypeScript files; 0 errors and 0 warnings |
| Focused module-boundary check | Passed: `bun run arch:boundaries`; no violations |
| Compliance-control references | Passed: `bun run arch:compliance` |
| Architecture documentation/path validation | Passed: 11 documents, 358 path citations, 19 companion citations and 229 ADR citations; 3 pre-existing missing `verified-against` stamps remain warn-only |
| `git diff --check` | Passed after implementation and report/index edits |
| Staged PHI scan | Passed: `bun run harness:phi-scan --staged`; 8 files clean |
| Staged secret scan | Passed: `gitleaks protect --staged --redact`; no leaks found in staged content |
| Disposable PostgreSQL, RLS and real M23 validation/READY | Not run in this lot |
| Campaign API/outbox/BullMQ/worker path | Not run; campaign authority is not implemented |
| Genuine Stedi/healthcare requests | 0 |
| Genuine claim POSTs | 0 |

The targeted test command was:

```sh
env -i PATH="$PATH" BUN_OPTIONS=--no-env-file node ./node_modules/vitest/vitest.mjs run \
  apps/backend/src/modules/23-billing-medicare/services/staging-bootstrap-operator-authorization.test.ts \
  apps/backend/src/modules/23-billing-medicare/services/staging-synthetic-provenance.test.ts \
  apps/backend/src/modules/23-billing-medicare/services/stedi-test-staging-runtime.test.ts \
  apps/backend/__tests__/billing-medicare-inject.test.ts \
  -t 'staging bootstrap operator authorization|staging synthetic provenance|Stedi Test staging runtime|projects durable synthetic readiness' \
  --reporter=verbose
```

The Vitest process used an empty explicit environment (`env -i`, local Node runner, `BUN_OPTIONS=--no-env-file`); it did not read the workspace `.env` or load credentials. It emitted the expected missing-`BETTER_AUTH_SECRET` test warning. These were unit/injection tests and do not establish operating-system network isolation or vendor egress qualification.

An independent focused review found one medium service-contract issue before publication: the bootstrap caller could choose the timestamp used for step-up freshness. The per-invocation `now` and expiry inputs were removed; the service now uses a trusted composition-time clock and computes its bounded provenance expiry internally. The affected targeted tests and backend typecheck were rerun after that correction. No critical or high finding was reported. A future operator control-plane composition must still enter through the normal authenticated path that rejects deactivated user accounts; this internal helper has no customer route or control-plane caller today.

## Remaining acceptance gaps

| Requirement | Status |
|---|---|
| Server-verified operator session, active membership, M3 permission, provider scope and M2 step-up logic | Implemented and unit-tested; caller-controlled time removed; no operator control-plane entrypoint or live PostgreSQL/RLS qualification. Active user-account enforcement remains a requirement for that future authenticated entrypoint. |
| Authoritative Stedi Test account and payer route lookup | Missing; current fixture resolver is synthetic only |
| Supported fictional clinical preparation through M5/M6/M23 services | Missing; current fixture starts from an already prepared claim |
| Complete bootstrap against disposable PostgreSQL | Not demonstrated |
| Durable campaign schema and lifecycle | Missing |
| Short-lived one-use campaign approval and request budget | Missing |
| Emergency disable and atomic worker budget reservation | Missing |
| API, outbox, BullMQ and worker campaign rechecks | Missing |
| Intercepted campaign end-to-end qualification | Not demonstrated |
| Genuine online staging deployment or Stedi Test acceptance | Not authorized or performed |

The precise remaining blocker is the absence of the authoritative Stedi route contract and an existing supported internal composition for creating the full synthetic clinical scenario. The campaign authorization work also requires a new M23-owned durable schema and API/worker integration that have not been implemented. Until those contracts exist and receive focused PostgreSQL/BullMQ verification, the requested S3C campaign qualifications cannot be claimed.

## Preservation and external activity

The existing #1408 stack and unmerged shared PR histories were preserved. Protected Billing Access, E2E and develop refs were not switched to or modified. All six existing stashes remained present; no stash was applied, dropped or rewritten. No protected qualification database, Redis state, credential file, persistent VPS or artifact store was accessed. No deployment, remote merge or issue update occurred. No genuine vendor or healthcare request, and no genuine claim POST, was made.
