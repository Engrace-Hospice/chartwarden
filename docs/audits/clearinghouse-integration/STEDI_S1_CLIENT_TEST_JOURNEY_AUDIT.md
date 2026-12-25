# STEDI-S1 client Test journey audit

**Date:** 2026-12-18
**Branch:** `feat/billing-stedi-test-qualification`
**Starting local / published HEAD:** `e4432f54d8ea523021488105d468be7cace0d46c`
**Qualified main checkpoint:** `c40e8c16f34637b8517b9fc8e10935a73e17a74e`
**PR:** [#1301](https://github.com/Engrace-Hospice/chartwarden/pull/1301), open and Draft
**External healthcare or vendor requests in S1:** 0

## Publication and evidence boundary

The pre-existing local branch was published to the same remote feature branch with a normal
non-force push. The remote head was `e4432f54d8ea523021488105d468be7cace0d46c` after publication;
`origin/main` remained at the qualified checkpoint above. PR #1301 remained open, Draft, and
mergeable in the post-push snapshot. Its description was replaced with a sanitized summary of the
F4/F4G evidence and limitations. This S1 report and its index entries are a subsequent documentation
commit; its final SHA is available from Git history and is reflected in the PR description.

The immediately available PR gate for `e4432f54d8ea523021488105d468be7cace0d46c` completed
successfully. No CI was polled or awaited. The F4 full-suite failures and F4G dispositions remain
disclosed below; this one PR-gate result does not turn them into passes or qualify the Stedi-specific
application worker.

The outgoing pre-S1 range was scanned with the repository PHI scan (113 paths, clean) and Gitleaks
(58 commits, no findings). The only `.x12` path in the branch inventory was the committed synthetic
fixture `packages/x12-837-client/src/clearinghouse/__fixtures__/stedi-single-institutional-probe.x12`;
no private journal, raw recovered vendor artifact, credential, or patient record was in the outgoing
range. The production runtime gate remains development-only and fails in production; the production
Compose configuration does not provide the synthetic runtime flag. No production configuration was
changed.

The branch diff contains the completed Stedi transport and qualification work already recorded in
F3/F4/F4G. Genuine vendor transport, structured 277CA evidence, intercepted tests, and deferred raw
artifact retrieval remain separate evidence categories. F2C selected no execution and downloaded no
original 837I. F2B-R1 made no external request and its preflight failure cause remains unknown. Neither
deferred artifact path is reclassified here.

## Journey status matrix

Statuses describe the current user-facing Stedi Test journey. “Implemented” generic billing behavior
does not establish an online Stedi Test path.

| # | Journey step | Status | Current implementation and evidence |
|---:|---|---|---|
| 1 | Billing user authenticates | `IMPLEMENTED_AND_QUALIFIED` | Existing application session/authentication and permission gates are used by M23 routes. This is generic application evidence, not a staging Stedi runtime qualification. |
| 2 | User selects an authorized provider entity | `IMPLEMENTED_AND_QUALIFIED` | Billing assembly uses the provider-entity lookup; `claims.routes.ts` enforces server-resolved provider scope/ABAC. Stedi account selection is not part of this flow. |
| 3 | User opens a patient and admission | `PARTIALLY_IMPLEMENTED` | `claim-assembly-wizard.tsx` selects a patient and dates; server-side assembly resolves admission, hospice election, coverage, and level-of-care facts. The client does not select or bind an admission explicitly. |
| 4 | User prepares an institutional claim | `PARTIALLY_IMPLEMENTED` | `POST /api/v1/billing/claims/assemble` and `services/claim-assembly.ts` generate claim lines/pricing from server-owned evidence and run initial validation. The journey depends on complete valid clinical and billing records. |
| 5 | Assembly loads required clinical/billing evidence | `IMPLEMENTED_BUT_UNQUALIFIED` | Injected M23 reader seams load coverage, election, admission, level of care, encounters, provider and pricing evidence. There is no qualified online synthetic Stedi dataset/runtime. |
| 6 | Claim validation runs | `IMPLEMENTED_AND_QUALIFIED` | M23 persists validation runs/results; `/claims/:id/validate` and the editor display the outcome. Blocking failures keep a claim from `READY`; a Stedi-ready synthetic scenario was not demonstrated end to end from the client UI. |
| 7 | Application generates or retrieves the controlled 837I | `PARTIALLY_IMPLEMENTED` | The normal preparation/worker render path exists and `/claims/:id/837i/synthetic-preview` is a narrowly gated local preview. The local preview is not a Stedi submission artifact and the client-facing Test workflow is absent. |
| 8 | User reviews claim and validation results | `PARTIALLY_IMPLEMENTED` | `claim-editor.tsx` shows claim facts, lines, pricing, validation, and preparation status. It does not present a complete Test-mode transmission review with a Stedi account/route and exact outbound interchange binding. |
| 9 | User chooses an authorized Stedi Test route | `MISSING` | No client route selector binds a tenant/provider to an account-bound Stedi Test route. The internal simulation service is not registered as an application route. |
| 10 | Application presents Test submission confirmation | `PARTIALLY_IMPLEMENTED` | The generic editor has a submission ceremony; `claim-workbench.tsx` also has a one-click submit action with a busy guard. Neither is a Stedi Test confirmation with an explicit Test/account/claim-version summary. |
| 11 | API verifies permission and durable Test authorization | `IMPLEMENTED_BUT_UNQUALIFIED` | Generic submit uses `billing.claim.submit`, provider scope, step-up, idempotency, and version/preparation checks. `authorizeSyntheticClaimSimulation` has durable binding but is an operator-only internal service and has no client endpoint. |
| 12 | PostgreSQL records authorization, submission identity, and artifact binding | `IMPLEMENTED_BUT_UNQUALIFIED` | The authorization, submission, and protected artifact stores exist. F4G did not qualify the Stedi-specific path with a disposable PostgreSQL fixture. |
| 13 | BullMQ delivers the submission job | `IMPLEMENTED_BUT_UNQUALIFIED` | M23 queues and workers exist. The generic live worker test calls processors directly; the Stedi-specific live suite has a queue setup but depends on a protected local fixture and was not run. |
| 14 | M23 worker revalidates claim and authorization | `IMPLEMENTED_BUT_UNQUALIFIED` | `stedi-test-claim-worker.ts` verifies the synthetic authorization, claim, account, mode, route, execution, artifact digest, and replay state. These checks have focused intercepted coverage, not the required Stedi-specific live PostgreSQL/queue qualification. |
| 15 | Stedi Test transport submits genuine Raw X12 | `IMPLEMENTED_BUT_UNQUALIFIED` | The standalone Test transport has genuine vendor evidence. The application worker transport path is gated to a local development runtime and has not been qualified against a portable disposable fixture. |
| 16 | ChartWarden persists the actual vendor response | `IMPLEMENTED_BUT_UNQUALIFIED` | The protected response store and worker callback exist; application-path PostgreSQL persistence has not been live-qualified for Stedi. |
| 17 | Acknowledgment is received or retrieved | `PARTIALLY_IMPLEMENTED` | Genuine structured 277CA report retrieval exists in standalone evidence. Raw 277CA bytes remain unretrieved, and a client-facing Stedi acknowledgment receive/recovery workflow is not established. |
| 18 | Report is correlated to original claim | `IMPLEMENTED_BUT_UNQUALIFIED` | Correlation contracts and intercepted regressions exist; genuine structured-report correlation is separately recorded. The online application worker/report path is unqualified. |
| 19 | UI displays submission and acknowledgment states | `PARTIALLY_IMPLEMENTED` | Submission and acknowledgment timelines exist. The projection does not show a confirmed Stedi vendor transaction/execution ID or a complete vendor acknowledgment lifecycle. |
| 20 | User reviews errors and audit evidence safely | `PARTIALLY_IMPLEMENTED` | Read routes enforce claim-read permissions and emit read audit; DTOs avoid raw X12 and unnecessary identifiers. Stedi Test-specific rejection explanations and recovery controls are not complete in the UI. |

Source paths include `apps/web/src/modules/23-billing-medicare/claim-assembly-wizard.tsx`,
`claim-editor.tsx`, `claim-workbench.tsx`, `claim-history.tsx`, `submissions-timeline.tsx`, and
`acknowledgments-timeline.tsx`; backend paths include
`apps/backend/src/modules/23-billing-medicare/routes/claims.routes.ts`,
`routes/write-service-drizzle.ts`, `services/claim-assembly.ts`,
`services/synthetic-claim-transport.ts`, `jobs/m23-jobs.ts`,
`jobs/stedi-test-claim-worker.ts`, and `jobs/application-worker-runtime.ts`.

`synthetic-claim-transport.ts` describes the synthetic authorization service as operator-only. Search
of the application composition/routes found no route or normal UI caller for
`authorizeSyntheticClaimSimulation`; its callers are qualification tests. The current runtime policy
requires development mode, a fixed loopback database and Redis identity, exact synthetic fixture
bindings, a dedicated Test-key designation, and a worker key. It is not a staging contract. The
ordinary transport defaults to network refusal where no explicit transport is wired.

## Claim preparation and the `VALIDATING` history

The application can assemble a claim through its normal UI without asking a user to author X12. The
server derives claim lines and pricing from clinical/billing seams, then validates within an
organization-scoped transaction. The preparation projection and editor expose renderer gaps and
blocking validation results. Assembly is not equivalent to a valid claim: hospice election and
coverage must cover the range; admission, level-of-care and service evidence must support the dates;
provider/payer identifiers, physician credentials, NOE timeliness and other institutional rules must
pass. No clinical signature, attestation, enrollment, or validation result may be fabricated to make a
Test submission possible.

The retained Claim.MD handover says the historical target's operator-reported last state was version
11, `VALIDATING`, with no submission. The recorded blocking items were `noe_timeliness_5d` and
`physician_credentials_active`; the record says that claim was not re-read, reassembled, or changed.
This is the documented reason, not a fresh inspection of that claim. Separately, the Stedi local
synthetic preparation record reports the same two blocking validation codes and an
`election_addendum_signed` warning. These records refer to distinct qualification contexts and must
not be conflated. See `BIL_CH1T_QUALIFICATION_HANDOVER.md` and
`STEDI_SANDBOX_RUNBOOK_20261025.md`.

Minimum preparation work before a client-facing run is to provide a supported, fictional patient,
admission, election, coverage, level-of-care, physician, NOE, provider, payer and rate fixture through
normal seed/clinical workflows; assemble with M23; resolve every blocking validation result through
valid workflow evidence; and review the server-rendered 837I preview. Do not weaken validation or
manually upload/author an interchange.

## Stedi worker qualification gap

The existing Stedi live test is
`apps/backend/__tests__/m23-synthetic-stedi-test.live.test.ts`. It assumes a pre-existing local
database/Redis identity plus organization, claim, provider, membership, admission, key-ring, and route
records; it has no repository-supported synthetic fixture builder for a fresh disposable environment.
F4G did not access or copy protected database state. Its six Stedi-specific live tests remain
unqualified.

F4G's generic M23 worker suite passed 15 tests against disposable PostgreSQL but directly invoked
processor functions with fake ports; that is not BullMQ delivery and does not exercise the Stedi
authorization/artifact path. The secret-ring suite passed 22 tests against synthetic disposable
PostgreSQL. F4G's 159 passing Stedi-focused tests used intercepted transport and qualify security and
correlation contracts only. None establishes the complete Stedi PostgreSQL/BullMQ flow.

## Safe online Test execution boundary

Do not use development mode or the current local-database exception on a VPS. A future staging
runtime needs a separately named deployment identity and an explicit, default-off Test activation
contract. At minimum it must enforce:

- A dedicated staging deployment identity and isolated application, PostgreSQL, Redis/BullMQ, key
  ring, logs, and artifact store; no production data or shared tenant access.
- An explicit operator-controlled staging enablement switch that defaults off and is rejected in
  production mode, with no Stedi production credential fallback.
- A dedicated Stedi Test credential reference resolved only by the approved secret provider; no
  credential value in configuration, logs, or client responses.
- Exact tenant, provider entity, clearinghouse account, and Test-mode binding. Do not infer account
  identity from a tenant label or a returned storage URL.
- A test-only tenant/provider allowlist and server-verifiable synthetic-claim provenance. A client
  flag alone is not proof that the claim is synthetic.
- A short-lived, one-use durable authorization bound to user/operator, tenant, provider, account,
  claim ID, claim version, route fingerprint, and exact 837I digest; enforce revocation and step-up.
- A separate Test dispatch action, explicit confirmation, rate and request budgets, concurrency
  control, audited outbound attempt, and permanent no-auto-resend behavior after an ambiguous POST.
- No production payer routing; refuse any request with production mode, credentials, account, or
  routing metadata.
- Exact-host storage policy bound to the authorized Engrace Test account for the current confirmation;
  its long-term hostname stability remains unconfirmed. Application-wide account-bound retrieval is
  still unqualified.
- Operational access controls preventing ordinary customer accounts from dispatching without an
  explicit permission and the server-side operator/tenant/provider allowlist.

The suitability of the actual secondary VPS is **undetermined**. S1 did not inspect it, its data,
tenants, networking, backups, secrets, or deployment wiring. Before considering it, an operator must
document a separate staging inventory proving tenant/data isolation, access boundaries, network
egress controls, dedicated secret scope, storage separation, audit retention, rollback/disable
behavior, and compliance approval. A hostname or “secondary” label is not evidence of staging
isolation. No deployment or VPS change is part of S1.

## Billing UI audit

The existing M23 screens are a foundation, not a complete Stedi Test journey:

| Capability | Current state |
|---|---|
| Claim details and lines | Present in the claim editor; server is authoritative. |
| Validation errors | Present in the editor/worklist, but no Stedi-specific transmission eligibility summary. |
| 837I preview | A narrowly gated local synthetic preview exists; no Test route/account-bound final review. |
| Clearinghouse route selection | Missing for an authorized Stedi Test client journey. |
| Test vs Production identification | Missing from the claim submission workflow; server-side separation remains essential. |
| Submission confirmation | Generic editor ceremony exists; workbench also exposes one-click submit. Neither clearly identifies Test mode/account/claim version/digest. |
| Request-in-progress and duplicate-click prevention | Busy state exists in current controls, but the user journey needs a durable idempotent authorization/attempt outcome, including across navigation/reload. |
| Submission history | Generic attempts and state/reason/time timeline exists. |
| Vendor transaction/execution IDs | Not fully projected as client-visible correlated IDs. |
| Acknowledgment timeline | Generic 999/277CA/835 timeline exists; raw 277CA is not available and Stedi receive/retrieval is not a complete online workflow. |
| Rejection explanations | Generic reason codes exist; map safe vendor outcomes to actionable, non-secret explanations. |
| Retry/recovery restrictions | Backend preserves ambiguity; UI must explain that uncertain POSTs cannot be retried and direct the user to authorized reconciliation. |
| Audit information | Read routes are permission-gated and audited; UI needs to surface actor/time/mode/route and evidence references without secrets or unnecessary PHI. |
| Permissions and states | Generic permissions are present. Add route-specific Test permission, explicit no-production affordance, and empty/loading/error/in-progress/accepted/rejected/ambiguous states. |

Reuse ChartWarden's existing M23 claim editor, claim history, timeline components, status components,
API client, and permission model. Extend these contracts instead of introducing a second billing
interface.

## Shared contracts with Claim.MD

Reuse once across adapters: M23 server claim assembly/validation; provider and tenant scope; durable
one-use authorization bound to claim version and artifact digest; submission/attempt identity and
idempotency; M23 queue/worker contract; protected request/response evidence; safe response DTOs;
submission history and acknowledgment timeline; retry/ambiguous-send semantics; and audit events.

Keep vendor-specific behavior separate. Claim.MD's persistent `ERAID` cursor, its empty-list
semantics, sample practice/payer routing, and dummy-enrollment/webhook behavior are not Stedi
contracts and are outside PR #1301. They belong to the later Claim.MD workstream; no Claim.MD code or
configuration changed in S1.

## Proposed implementation lots

### STEDI-S2 — Disposable PostgreSQL/BullMQ qualification

**Goal:** Replace the protected-local-fixture dependency with a fully synthetic, portable test harness
and qualify the actual PostgreSQL, Redis/BullMQ, M23 worker, and response persistence path using
intercepted transport only.

**Reuse / likely files:** `m23-synthetic-stedi-test.live.test.ts`,
`m23-claim-submit-worker.live.test.ts`, `__tests__/_live-app-role.ts`,
`jobs/application-worker-runtime.ts`, `jobs/m23-jobs.ts`, `jobs/queues.ts`,
`jobs/stedi-test-claim-worker.ts`, `services/synthetic-claim-transport.ts`, and existing protected
artifact/response stores. Add a test-only synthetic seeder/helper only if repository-supported seed
contracts cannot express the fixture.

**Test contract:** unique disposable PostgreSQL and Redis identities; migrations through the real
runner; `chartwarden_app` with `NOBYPASSRLS`; fictional org/provider/user/patient/admission/claim and
key-ring fixtures; actual BullMQ queue delivery and registered worker; intercepted Stedi transport;
synthetic response persistence. Do not use protected DB fixtures or genuine keys.

**Focused cases:** authorized Test dispatch; missing/expired/revoked authorization; stale claim
version or digest; tenant/provider/account mismatch; concurrent submit; captured ambiguous POST with
no replay; response persistence; production runtime refusal; default network-blocking transport.

**Security / exit criteria:** preserve clinical and durable authorization checks, exact claim/account
binding, NOBYPASSRLS, no external egress, and no retry after ambiguous send. The actual BullMQ job
must be observed once and the resulting protected response must be read back under the app role.
Report exact passes/skips. No Stedi request is part of S2.

**Dependency / risk:** the existing 856-migration fresh/upgrade qualification remains prior evidence;
S2 should run only the migrations required by the fresh disposable fixture, not repeat the full
campaign. If seed/harness changes require broader service wiring, stop and scope that separately.

### STEDI-S3 — Safe online Test execution

**Goal:** Add a narrowly activated staging-only runtime and API route for an operator-authorized,
synthetic Stedi Test submission, using the already qualified M23 worker path.

**Reuse / likely files:** `synthetic-claim-transport.ts`,
`application-worker-runtime.ts`, `stedi-test-claim-worker.ts`, M23 claim routes/write service,
credential resolution, clearinghouse account config, durable authorization/artifact stores, runtime
environment validation, and production/staging Compose contracts. Do not change production
deployment values during design or tests; implementation requires a separately reviewed staging
deployment contract.

**API/data contract:** accept claim ID, expected claim version, preview/route token, idempotency key,
and explicit Test confirmation; derive organization, provider, account and digest server-side. Persist
one-use authorization with actor, scope, mode=`test`, account reference, claim/version/digest, route
fingerprint, issue/expiry/revocation, and submission identity. Resolve only the dedicated Test key
reference. Store the attempt and sanitized response evidence; never return secrets or raw payloads.

**Security / focused tests:** exact staging identity and default-off switch; production-mode refusal;
no production key fallback; tenant/provider/account and synthetic provenance allowlists; step-up and
short-lived authorization; version/digest revalidation; replay/concurrency rejection; rate/request
budget; ambiguous POST stays unresolved; audit trail; no automatic resend; outbound transport
intercepted in tests. A real Test transmission is a separate explicitly approved operation, not a
test-suite action.

**Exit criteria:** S2 live queue/database qualification passes; a reviewable staging-only contract is
deployed only after a separate infrastructure/security review; negative tests prove production and
ordinary tenants cannot activate it. The secondary VPS remains excluded until independently
assessed.

**Dependency / risk:** depends on S2 and an operator-established isolated staging environment,
dedicated Test secret, account/provider allowlist, and compliance/security approval. Do not enable
VPS development mode or reuse production tenancy/data.

### STEDI-S4 — Billing UI and response workflow

**Goal:** Extend existing M23 screens so an authorized user can prepare, inspect, explicitly confirm,
track, and safely review a Stedi Test submission and acknowledgment.

**Reuse / likely files:** `claim-assembly-wizard.tsx`, `claim-editor.tsx`,
`claim-workbench.tsx`, `claim-history.tsx`, `submissions-timeline.tsx`,
`acknowledgments-timeline.tsx`, claim preparation/submission/acknowledgment DTOs and read routes,
existing status and design-system components.

**UI/API contract:** show route/account alias and unmistakable Test mode; display validation blockers,
server-rendered 837I preview metadata/digest and claim version; require a confirmation summarizing
provider, claim, account, Test mode, amount, dates and digest; use an idempotency token and disable
duplicate actions. Poll/read durable states and expose safe transaction/execution references, response
and acknowledgment timeline, rejection explanation, and an unresolved/ambiguous state with
reconciliation-only guidance. Show actor/time/audit reference without exposing credentials, signed
URLs, raw X12, or unrelated PHI.

**Security / focused tests:** API remains the authorization authority; every action rechecks route
permission, provider scope, step-up, durable authorization, claim version and artifact digest. DOM
tests cover loading/empty/error/validation/confirmation/in-progress/duplicate/accepted/rejected/
ambiguous states; backend contract tests cover forbidden Test route access and safe projections.

**Exit criteria:** S3's staging route contract exists; no Test route is exposed to an unauthorized
tenant; UI cannot retry an ambiguous submission; real vendor IDs and status appear only after
server-side correlation; existing M23 visual and accessibility conventions are retained.

**Dependency / risk:** depends on S3 API/DTO and permission contracts. Claim assembly must be
independently valid before enabling submission; UI work cannot compensate for missing NOE, provider,
clinical, or enrollment evidence.

## Issue #727 and current blockers

The original issue asks for written Stedi answers to the specified questions (including integrated
account/reseller guidance), one recorded synthetic sandbox transport execution, and live sending to
remain disabled. The F1 support record and December 11 approval/run evidence address those original
criteria. F3/F4 assessed those criteria as met; propose that a maintainer close #727 after reviewing
the evidence. Do not expand the issue to require raw 277CA retrieval, original 837I byte equality,
client UI submission, ERA, NOE/NOTR, or production activation. Issue #727 was not changed in S1.

The exact blockers to a genuine client-facing Test submission are:

1. No client-facing route or UI action invokes the private Stedi synthetic authorization service.
2. No isolated, account-bound online staging runtime or approved Stedi Test credential binding is
   established; the current path is local-development-only.
3. The Stedi-specific PostgreSQL/BullMQ worker path has not passed its live qualification; its test
   fixture is tied to protected local state.
4. The client journey has no explicit Test-route/account confirmation, durable Test attempt UX, or
   complete Stedi transaction/acknowledgment display.
5. A valid synthetic institutional claim must pass ordinary clinical/billing validation. The
   retained historical claims had blocking NOE/physician evidence gaps; no bypass is acceptable.

F2B raw 277CA retrieval and F2C original outbound 837I byte equality remain deferred and are not
reopened by S1. PR #1301 stays Draft while the Stedi-specific worker gap and recorded F4/F4G test
dispositions remain under maintainer review. The known F4 non-live failures remain: 79 failed tests,
10 failed files, 69 unhandled errors, 67,635 passed, 10,700 skipped, and 16 todo; the printed/category
total mismatch of 18 remains unresolved. F4G resolved the local Nginx fixture and HOME setup; pnpm
10.30.3 checks remain skipped because it was unavailable without registry access; AlertInbox fixture
failures and two confirmed-main failures remain disclosed. This report does not claim the complete
non-live suite passed.

## Verification and preservation

S1 ran no product test suite, typecheck, architecture fitness, full lint, migration test, or global
verification. The publication preflight ran the outgoing-range PHI scan and Gitleaks scan noted
above. For the S1 documentation changes, `arch:architecture-docs` passed (with three existing
warn-only missing verification-stamp notices in unrelated architecture documents); a changed-file
Markdown link check passed; the repository PHI scan passed for all three changed documents; Gitleaks
reported no findings in the new audit; and `git diff --check` passed. Biome is not applicable to
these Markdown-only changes.

S1 did not switch to or write any unrelated branch. Billing Access remained at
`1986b0cbfb85d849cb0e4d0ac79660f253e5c0ec`, E2E at
`66fe8992afb86fcb525276bf9e5e4025d51b0475`, and Room & Board at
`e19f08103a37b3924b5021565bcd48c0f3f87fa6`. During S1, `develop` advanced from the value observed
at pre-commit (`bdbeff2c9c6da87ecb89d2ecb6b9e703f337c5a5`) to
`e9234055e30bf12790f2acdbec3744be8aab099f`; `origin/develop` now points to the same commit. Its
reflog records `Improve IPU coverage and encounter note UX` at 2026-12-18 18:11 +0100. This was a
concurrent non-Stedi change; S1 did not create it, switch to `develop`, or include it in PR #1301.
The three original stash identities remain present. No persistent qualification database or
secondary VPS was accessed. No genuine credential was loaded. No healthcare/vendor API request,
claim POST, deployment, merge, issue update, or production activation occurred.
