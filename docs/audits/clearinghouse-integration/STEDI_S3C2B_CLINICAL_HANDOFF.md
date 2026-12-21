# STEDI-S3C2B — Authenticated Clinical Handoff

## Disposition

**`STEDI_S3C2B_PARTIAL`**. This change adds an authenticated, staging-only operator reservation and
progress handoff. It does not qualify the requested multi-actor clinical journey through persisted
M23 `READY` and staging readiness. In particular, the handoff does not perform M5/M6/M8 preparation,
create clinical records, or finalize validation. The existing M6 routes remain the only signing path.

## Git and PR

- Starting branch: `integration/stedi-s2q-20261219`.
- Starting HEAD: `0f42a166e422d38e0a26846a4a85b1d66d1d337a`.
- PR #1408 remains the existing Draft integration PR. No merge, rebase, force-push, or deployment is
  part of this qualification.
- Final publication SHA is reported with the PR update and in the completion message.

## Implemented handoff

The staging-only M23 routes are mounted only when the server composes a staging runtime with the
separate M23 bootstrap database connection. They provide:

- `GET /api/v1/billing/stedi-test/staging/preparations/preflight`
- `POST /api/v1/billing/stedi-test/staging/preparations`
- `GET /api/v1/billing/stedi-test/staging/preparations/:id`
- `POST /api/v1/billing/stedi-test/staging/preparations/:id/resume`
- `POST /api/v1/billing/stedi-test/staging/preparations/:id/revoke`

The HTTP actor is derived from the authenticated request context. Request fields cannot set the
operator, tenant, provider, session, route, or dispatch state. Route guards require
`billing.claim.submit` and reject AI actors; the reservation service re-verifies the exact pinned
operator, active staff session and membership, provider scope, permission, and fresh M2 step-up
through `SessionContextResolver`. Authorization decisions are written to the M4 audit trail.

Reservation and binding writes continue through the existing M23 capability service and its
restricted bootstrap database role. The new service composition checks that the application and
bootstrap URLs share the exact isolated staging database identity and rejects the application role
as the bootstrap login. The capability service retains its existing database-role and deployment
checks. Normal M5/M6/M23 APIs still own resource creation; `resume` only recovers/binds identities
already persisted by those services. Repeated resume returns terminal reservation state without
trying to mutate a completed, failed, expired, or revoked reservation.

`readHandoff` reads tenant-scoped M5/M6/M23 facts using the application database role and returns a
safe next action, role, opaque resource ID/version, and a fixed `dispatchEnabled: false`. The phase
projection is a handoff aid; it is not a clinical validation result or submission authorization.
The existing operator service does not gain physician or patient-signing permissions.

## Existing clinical routes and authorization evidence

The established M6 CTI routes remain unchanged:

- `POST /api/v1/election-periods/:id/cti`
- `POST /api/v1/cti/:id/sign-hospice-md`
- `POST /api/v1/cti/:id/sign-attending`

The focused `admission-intake.test.ts` case now asserts that an intake supervisor/operator cannot
sign as hospice physician and that a stale CTI version is refused. The same case exercises the
existing authorized hospice and attending signature routes and wrong-signer refusal. These are
route-level tests using the repository's test authentication adapter; they do not establish a
PostgreSQL-backed, separate production M2 session for each fictional clinician.

## Workflow coverage and remaining requirements

| Requirement | S3C2B result |
| --- | --- |
| Operator preflight, reserve, status, resume, revoke routes | Implemented; focused route tests pass |
| Server-owned operator/session/step-up checks | Existing authorization service composed; not live-qualified through real separate user sessions in this lot |
| Referral/patient/admission identity binding | Existing S3C2A contracts reused; no new end-to-end live journey run |
| Distinct intake, hospice physician, and attending identities | Existing M6 route boundaries retained; full authenticated actor handoff not demonstrated |
| M5/M6/M8 clinical preparation initiated by the operator service | Not implemented |
| CTI and election signing through separate authenticated clinician sessions | Not qualified end to end |
| M23 claim assembly, normal validation, `READY`, M40/NOE binding and fresh readiness | Not run for this lot |
| Stedi Test routing | Existing authoritative route contracts remain in force; this handoff does not re-resolve or approve a route |
| Dispatch | Disabled; no campaign or vendor transport activation |

The operator can see the referral correlation and the next persisted domain action. Intake users must
continue through the normal M6/M5 routes. Physician users must sign using their own authorized M6
routes. A later scoped lot still needs to establish a server-supported fictional identity/session
provisioning and authorization flow, legitimate preparation for the prerequisites those routes
require, and an end-to-end disposable PostgreSQL run from an empty fixture through normal M23
validation and staging readiness. No direct SQL state fabrication is acceptable.

## Verification

Executed with Node `v24.22.2`:

- `node ./node_modules/vitest/vitest.mjs run apps/backend/src/modules/23-billing-medicare/routes/staging-preparation.routes.test.ts apps/backend/__tests__/admission-intake.test.ts --reporter=dot -t 'staging preparation operator routes|CTI attending signature route requires permission, matching patient signer, and signature metadata'` — **5 passed, 10 skipped**, across 2 files.
- `NODE_OPTIONS=--max-old-space-size=5632 ./node_modules/.bin/tsc -b apps/backend/tsconfig.json` — **passed**.
- `bunx biome check` on the changed TypeScript files, including the composition root — **passed**; it reports existing unused-import warnings in `apps/backend/src/index.ts`.
- `git diff --check` — **passed**.
- `bun run scripts/harness/phi-scan.ts --staged` — **passed**, 8 staged files clean.
- `gitleaks git --pre-commit --staged --redact --no-banner --ignore-gitleaks-allow --config .gitleaks.toml` — **passed**, no leaks found.

No disposable PostgreSQL clinical workflow was run because the complete M5/M6/M8 preparation and
multi-actor session orchestration is not implemented here. The targeted tests use in-memory HTTP
authentication and therefore do not qualify the application-role/RLS or real-session boundaries.
No global build, typecheck, lint, architecture campaign, complete S2Q-R matrix, or full test suite was
run.

## Safety and preservation

- No genuine Stedi, Claim.MD, payer, or healthcare requests; no claim POSTs; no deployment.
- No Stedi dispatch, campaign authorization, credential loading, or external egress activation.
- No database or Redis fixture was created by this lot.
- The six existing stashes and unrelated protected branches/worktrees were left untouched.
- No raw X12, credentials, patient records, or sensitive logs are included here.
