# BIL-UAT1 — Customer Billing Test Journey

**Disposition: `BIL_UAT1_PARTIAL`**

**Date:** 2026-12-21

**External healthcare/vendor requests:** 0

**Genuine claim POSTs:** 0

## Git and publication scope

- Starting baseline: `main` / `6bcf5b7fdd97937b84c396a22536f5d0d9f3d9b0`.
- Work branch: `feat/billing-test-journey-20261221`.
- This change is based on current `main`; it does not modify the Stedi stack or the protected deployment branches.
- Final commit and PR are recorded after publication below.
- No protected database, Redis instance, credential, stash, unrelated branch, or worktree was modified.

## Customer journey and current implementation

| Customer action | Existing ChartWarden path | Result and remaining gap |
| --- | --- | --- |
| Open Billing and find a claim | Billing workbench / `GET /api/v1/billing/claims` | Existing authenticated workbench, filters, and claim detail panel are reused. |
| Assemble an institutional hospice claim | **Assemble new** → Claim Assembly Wizard → `POST /api/v1/billing/claims/assemble` | Existing M23 assembly and payer preflight remain authoritative. The wizard collects provider, patient, dates, and bill type. |
| Review provider, payer, dates, and charges | Claim editor → `GET /api/v1/billing/claims/:id/preparation` | The preparation response now includes only billing-provider and payer display names, vendor/mode, service dates, rendered lines, and amounts. It does not expose credentials, fingerprints, MBI, TIN, or raw X12. |
| Validate and resolve findings | **Validate claim** → `POST /api/v1/billing/claims/:id/validate`; validation worklist | Existing M23 validation and READY state transitions remain in use. Blocking findings link to the validation worklist. |
| Confirm the configured Test route | Claim editor preparation section | The preparation projection now returns the server-resolved vendor and mode independently of successful 837I rendering. A blocked/unidentified route stays explicit and no legacy MAC route is inferred. No route-switch control was added. |
| Review and confirm submission | Workbench **Review & submit** → Claim editor ceremony → `POST /api/v1/billing/claims/:id/submit` | The workbench's old direct POST omitted the short-lived preview confirmation token. It now routes through the existing review ceremony, which retains the explicit confirmation, If-Match version, step-up, and idempotency controls. |
| Track dispatch and response | `GET /api/v1/billing/claims/:id/submissions` and `/acknowledgments` | Existing durable history screens are reused. Labels now distinguish pending, dispatching, delivered, uncertain/reconciliation-required, and processing failure. An accepted 277CA is labeled **Technically accepted** and explained as distinct from Medicare adjudication/payment. |
| Reopen history | Claim editor links to submission and acknowledgment timelines | The existing read APIs and persisted records remain the source of truth. This lot did not demonstrate PostgreSQL persistence in a new customer journey. |

### Exact offline customer clicks

1. Open **Billing → Claims** and choose **Assemble new**.
2. In the Claim Assembly Wizard, select the provider entity and eligible patient, enter the service-date range and bill type, review payer preflight, then choose **Assemble claim**.
3. On the claim editor, inspect provider and payer names, Test route/mode, service dates, rendered service lines, charges, and validation summary.
4. If validation is needed, select **Validate claim** and resolve the listed blocking findings in the validation worklist. READY is produced only by the existing validator/state machine.
5. For a READY Test-routed claim, select **Submit**, review the configured Test account summary, check the explicit confirmation, and select **Submit to Claim.MD Test** (or the server-resolved vendor's Test label).
6. Return to the claim and open **Submissions timeline** and **Acknowledgments timeline** to refresh the durable read projections.

Steps 1–6 are implemented UI paths. A real browser session through a disposable PostgreSQL-backed application and worker was **not** run in this lot.

## API and safety contracts

- `GET /api/v1/billing/claims/:id/preparation` remains a read-only projection. Vendor and mode come from the organization-resolved server route context; customer request fields cannot select a clearinghouse. The projection does not contain credentials, account references, or fingerprints.
- `POST /api/v1/billing/claims/:id/submit` remains the only customer submit path. The reviewed, short-lived preview token, current claim version, user permission, step-up, route binding, and server idempotency checks remain required.
- Submission continues through the existing M23 write service, transactional outbox, canonical BullMQ worker, and protected response stores.
- No UI-facing account identifier, credential, credential fingerprint, raw X12, or raw vendor response was added.
- The existing submission projection/schema does not persist or expose a vendor transaction ID. The UI does not invent one.
- Dispatch/readiness is not newly enabled. No production or Test credential was loaded and no external egress was used.

## Automated verification

| Check | Result |
| --- | --- |
| Billing DOM tests: claim editor, workbench, stale preview, Claim.MD response/status projection, and blocked-route copy | 3 files passed; 15 tests passed. |
| Backend Claim.MD rehearsal + 837I loader tests | 2 files passed; 42 tests passed, 1 existing test skipped. The rehearsal uses fake/in-memory billing repositories and an intercepted adapter; it is not PostgreSQL or BullMQ qualification. |
| Affected TypeScript projects | `NODE_OPTIONS=--max-old-space-size=5632 node_modules/.bin/tsc -b apps/backend apps/web --pretty false` passed; after the final blocked-route copy fix, `tsc -b apps/web --pretty false` passed again. |
| Changed-file Biome | 13 source/test files passed with `--diagnostic-level=error`. |
| Targeted PHI scan | 15 changed source/test/report/index files clean. |
| Targeted Gitleaks | All 15 changed files clean. |
| Documentation and diff | `bun run arch:architecture-docs` passed (three existing warn-only missing `verified-against` stamps in unrelated documents); `git diff --check` passed. |

The existing `synthetic-claimmd-test.live.test.ts` was deliberately not run: it is bound to the protected historical `bilch1t` database/Redis identity and cannot be repurposed as a disposable test. A fresh isolated PostgreSQL + Redis application journey was not provisioned here. Therefore there is no new proof of PostgreSQL read-back, registered BullMQ delivery, one durable dispatch, or response history after a new application session.

## Test tenant and external Test prerequisites

The code journey requires a fictional tenant with an eligible hospice admission, effective provider and payer route, valid billing facts, a tenant-owned Test clearinghouse configuration, and the applicable role/permission. No new tenant or admission was created in this lot.

Before a genuine Claim.MD Test request, the remaining external/operator prerequisites are:

- Confirmed Claim.MD Test account, credential reference, and authorized institutional hospice/RHC route for this tenant/provider/submitter.
- Vendor/customer confirmation of suitable test payer identifiers and expected 837I/999/277CA behavior for the selected synthetic claim.
- Valid tenant-held BAA/enrollment evidence when the account contract requires it; no such evidence was fabricated or activated.
- A dedicated isolated environment with fictional data, restricted credential access, and reviewed vendor-only egress.
- Explicit operator approval for a genuine Test request and a prepared synthetic claim payload.
- Actual vendor response/reconciliation behavior. A Test response is not Medicare adjudication or payment, and ERA behavior depends on the vendor's actual Test service.

## PR and issue disposition

| Item | Current state / main inclusion | Remaining acceptance | Recommendation |
| --- | --- | --- | --- |
| #944 Claim.MD transport | Merged to `main` | None within its transport scope; this does not prove the client journey. | Keep merged. |
| #1050 Claim.MD inbox/submission identity | Merged to `main` | No customer-facing journey proof. | Keep merged. |
| #1298 Claim.MD isolated qualification | Closed without merge; not present as a whole in `main`. Later merged work includes the transport, identity, and fresh-connection POST fix, but not a complete DB-backed client journey. | Residual acceptance must be covered by current scoped work rather than reopening a stale/conflicted branch. | Keep closed; track remaining qualification in a linked follow-up if needed. |
| #1239 outbound POST fresh-connection fix | Merged to `main` | #1238 still covers other sender families beyond the Claim.MD/Stedi senders fixed there. | Keep merged; leave #1238 open for residual senders. |
| #1301 Stedi feature | Open Draft, targets `main`; unmerged. | Stedi-specific implementation and vendor qualification remain. | Keep open Draft. |
| #1406 M40 license evidence | Open, Ready for Review, targets `main`; unmerged. | Review and required checks. | Keep open for review; do not merge automatically. |
| #1407 synthetic NOE evidence | Open, Ready for Review, targets `main`; unmerged. | Review and required checks. | Keep open for review; do not merge automatically. |
| #1408 Stedi integration stack | Open Draft, targets #1301's feature branch; unmerged. | S3/bootstrap/campaign work remains. | Keep open Draft; this Claim.MD UI work is separate. |
| #727 Stedi written answers and sandbox contract | Open | Vendor confirmation and Stedi Test contract evidence. | Keep open; not satisfied by Claim.MD rehearsal. |
| #820 M41 acknowledgment replay/status | Open | M41-specific scope. | Keep open; unrelated to this M23 journey. |
| #1075 EOCCO Medicaid | Open | Oregon Medicaid/M24 route and policy qualification. | Keep open; out of scope. |
| #1143 / #1145 / #1146 | Open compliance/vendor follow-ups | Agreement validity, least-privilege clearinghouse access, and real-traffic webhook evidence. | Keep open; they remain release/vendor blockers where applicable. |
| BIL-UAT1 PR | Created from current `main` in the task branch | Full disposable PostgreSQL-backed browser/API/outbox/worker journey remains unqualified. | Keep Draft until that acceptance is demonstrated. |

No issue or existing PR was closed, merged, rebased, or retargeted. The BIL-UAT1 PR is a Claim.MD-first customer journey; it does not close or claim to resolve Stedi issue #727.

## Remaining release blockers and next smallest step

The key gap is a new fully disposable, authenticated browser/API journey with actual PostgreSQL, canonical outbox, BullMQ worker, intercepted Claim.MD transport, protected response persistence, and subsequent authorized history read-back. The direct rehearsal is useful contract evidence but uses fake repositories and cannot meet that bar.

The claim review still cannot show a vendor transaction ID because no such field exists in the submission read contract. BIL-UAT1B adds a safe server-resolved vendor/mode projection even when 837I rendering is blocked; it does not make the route ready or enable submission.

Next smallest step: provision a task-owned disposable PostgreSQL/Redis application fixture from the supported synthetic domain setup and run a focused browser/API test through the existing Claim.MD outbox/worker, keeping all vendor HTTP intercepted. Only after that passes should the external account/route and operator prerequisites be addressed separately.

## Final publication record

- Implementation branch head at PR creation: `e9054c5530da5073745c3f9beb4e156ea6981836` (published normally; the PR-only evidence update follows this commit).
- PR #1409: [Draft](https://github.com/Engrace-Hospice/chartwarden/pull/1409), targets `main`.
- The PR remains Draft because the disposable PostgreSQL-backed browser/API/outbox/worker journey is unqualified.
- Genuine vendor requests and claim POSTs: **0**.

## BIL-UAT1B — durable customer journey continuation (2026-12-21)

### Starting state and isolated infrastructure

- Starting branch: `feat/billing-test-journey-20261221`; starting HEAD: `8d096841099c13d6a1fc64c1811295de51cf15fa`.
- The local checkout was the primary repository checkout and clean before this lot. The six pre-existing stashes and unrelated branches/worktrees were preserved.
- A fresh task-owned PostgreSQL container/database (`chartwarden-bil-uat1b-pg-20261221` / `chartwarden_biluat1b_20261221`) and Redis container (`chartwarden-bil-uat1b-redis-20261221`) used loopback ports 56841 and 56842 and a task-specific internal Docker network. No volumes were attached. Protected `bilch1t`, other historical databases, and their Redis identities were not accessed.
- The repository migration runner was run against the fresh database through the current main migration inventory (1624). The focused M23 live suite subsequently reset and applied migrations in its normal test setup. Its PostgreSQL application connection used the restricted `chartwarden_app` role; a database query confirmed `rolsuper = false` and `rolbypassrls = false`.
- PostgreSQL/RLS regression evidence: `apps/backend/__tests__/m23-claim-assembly-seams.live.test.ts` passed 69/69 against the disposable database. This suite exercises M23 assembly seams and protected database behavior; it is not an authenticated customer submission journey and does not exercise the outbox relay or registered BullMQ worker.
- A disposable Redis instance was provisioned and identity-checked, but the customer journey did not start a BullMQ worker against it. The API, web server, and protected object storage were not composed into a complete application environment.

### Preparation projection correction

The preparation API now returns a safe `configuredClearinghouse` projection (vendor and optional mode) from the server-resolved organization binding even if route validation or 837I preview rendering is blocked. The Billing editor displays that information without exposing account identifiers, credential references, fingerprints, or X12. Unknown route state remains unknown; the editor no longer describes it as a legacy Medicare MAC route. Submission remains disabled until the existing route, claim, validation, token, permission, and step-up requirements pass.

### Focused results

| Verification | Result |
| --- | --- |
| `bunx vitest run apps/backend/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.test.ts --reporter=dot` | Passed: 7 tests; 1 existing test skipped. This exercises authenticated-style HTTP contracts through the existing rehearsal server and fake/in-memory billing repositories, not PostgreSQL or BullMQ. |
| `bunx vitest run apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.test.ts --reporter=dot` | Passed: 29 tests. |
| `bunx vitest run apps/web/src/modules/23-billing-medicare/__tests__/discharge-attention.dom.test.tsx --reporter=dot` | Passed: 12 tests. |
| `CHARTWARDEN_TEST_DATABASE_URL=<task-local disposable URL> bunx vitest run apps/backend/__tests__/m23-claim-assembly-seams.live.test.ts --reporter=dot` | Passed: 69 tests against disposable PostgreSQL. No authenticated submit, outbox relay, BullMQ delivery, or Claim.MD interception is part of this suite. |
| `CHARTWARDEN_TEST_NO_PGVECTOR=1 bunx vitest run apps/backend/__tests__/m23-clearinghouse-submit.live.test.ts --reporter=dot` | Passed: 18 tests against disposable PostgreSQL, including normal assembly/validation, durable M23 submission/outbox state, and direct processor execution with the in-memory clearinghouse. It does not use BullMQ or HTTP interception at the transport boundary. |
| `NODE_OPTIONS=--max-old-space-size=5632 node_modules/.bin/tsc -b apps/backend apps/web --pretty false` | Passed. |
| `bun run arch:architecture-docs` | Passed with three pre-existing warn-only missing `verified-against` stamps in unrelated documents. |
| `bunx biome check --diagnostic-level=error` with the six changed source/test paths below | Passed on all six files. |
| `bun run harness:phi-scan` with all seven changed source/test/report paths below | Passed: seven files clean. |
| `gitleaks dir --no-banner --redact=100` run individually against all seven paths below | Passed: no leaks in all seven files. |
| `git diff --check` | Passed. |

The exact changed-file commands were:

```sh
bunx biome check --diagnostic-level=error \
  apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.ts \
  apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.test.ts \
  apps/backend/src/modules/23-billing-medicare/routes/claims.routes.ts \
  apps/backend/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.test.ts \
  apps/web/src/modules/23-billing-medicare/claim-editor.tsx \
  apps/web/src/modules/23-billing-medicare/__tests__/discharge-attention.dom.test.tsx

bun run harness:phi-scan \
  apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.ts \
  apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.test.ts \
  apps/backend/src/modules/23-billing-medicare/routes/claims.routes.ts \
  apps/backend/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.test.ts \
  apps/web/src/modules/23-billing-medicare/claim-editor.tsx \
  apps/web/src/modules/23-billing-medicare/__tests__/discharge-attention.dom.test.tsx \
  docs/audits/billing-e2e/BIL_UAT1_CUSTOMER_TEST_JOURNEY.md

gitleaks dir --no-banner --redact=100 apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.ts
gitleaks dir --no-banner --redact=100 apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.test.ts
gitleaks dir --no-banner --redact=100 apps/backend/src/modules/23-billing-medicare/routes/claims.routes.ts
gitleaks dir --no-banner --redact=100 apps/backend/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.test.ts
gitleaks dir --no-banner --redact=100 apps/web/src/modules/23-billing-medicare/claim-editor.tsx
gitleaks dir --no-banner --redact=100 apps/web/src/modules/23-billing-medicare/__tests__/discharge-attention.dom.test.tsx
gitleaks dir --no-banner --redact=100 docs/audits/billing-e2e/BIL_UAT1_CUSTOMER_TEST_JOURNEY.md
```

The first attempt at the clearinghouse live suite used a test URL sourced from the restricted app-role environment; that suite requires its database-administrator URL for disposable schema setup and therefore failed at `chartwarden_app` password authentication before the test body. A separate attempt without the test URL set skipped all 18 cases. Both were on the verified task-owned database. The successful rerun sourced the task-local admin URL, confirmed `postgres@127.0.0.1:56841/chartwarden_biluat1b_20261221`, and then let the suite's fixture establish `chartwarden_app` with NOBYPASSRLS. These setup attempts did not connect to any protected environment.

### Customer journey evidence and remaining gap

The full browser journey did not run. No freshly assembled claim was submitted through the customer endpoint; no transactional outbox event was correlated to a BullMQ job; no registered worker delivery or intercepted Claim.MD HTTP POST occurred; no protected worker response was read back in a fresh authenticated session. The M23 live submission regression does persist submission/outbox state and runs worker processors against an in-memory transport, which is supporting durable evidence only. The count of intercepted Claim.MD HTTP requests in this lot is **0**; genuine vendor requests and genuine claim POSTs are also **0**.

The blocking fixture gap is specific: the available Claim.MD live suite is bound to the protected historical `bilch1t` environment and derives a claim from its existing records, so it cannot be pointed at this disposable database. The portable M23 PostgreSQL suite qualifies assembly seams, while the Claim.MD rehearsal qualifies route/confirmation HTTP behavior over fake repositories. Neither supplies a supported, fresh fictional tenant + authenticated billing membership/session + eligible admission + tenant-owned synthetic Test account fixture composed with the normal API, outbox relay, worker, and protected response store. Reusing either as end-to-end evidence would overstate what ran.

The smallest next implementation step is a task-owned synthetic tenant/session fixture and application composition that creates or prepares the fictional billing scenario through supported services, then runs the existing customer API and canonical Claim.MD outbox/worker with only the vendor HTTP boundary intercepted. It must not reuse or alter `bilch1t` or its Redis identity. A browser journey can then drive the same real API path; until that fixture exists, this PR remains Draft and the BIL-UAT1 acceptance criteria remain incomplete.

### PR and issue disposition refresh

Read-only GitHub checks on 2026-12-21 found: #944, #1050, and #1239 merged; #1298 closed without merge; #1301 open Draft; #1406 open Ready for Review; #1407 open Ready for Review; #1408 open Draft (its head had advanced to `14bc3bd6bec00acc7d2a3839e5c848b2712debb1`); and #1409 open Draft at the starting HEAD. Issues #727, #820, #1075, #1238, #1143, #1145, and #1146 were open on successful reads. Some GitHub requests returned transient TLS handshake timeouts, including one refresh of #1409; a later REST read confirmed #1409 was still open Draft at the starting HEAD before publication. No lifecycle mutation was made.

No PR or issue was merged, closed, retargeted, or marked Ready for Review. #1409 remains Draft because its required authenticated PostgreSQL/outbox/BullMQ journey is not qualified. The broader Stedi, M41, EOCCO, and compliance items remain outside the evidence established here.

### Resource cleanup and publication

The task-owned PostgreSQL container, Redis container, Docker network, and private task-local environment files were removed after verification. No Docker prune or broad cleanup was used. The published implementation SHA and immediately available PR checks are recorded below; the final evidence-report commit is recorded in the task closeout.

### Final publication record

- Implementation commit published normally: `1b6e33b5bb23300366eb72c158a255543cda13fc` on `feat/billing-test-journey-20261221`.
- PR #1409 remains open and Draft against `main`; its description now records the exact added focused evidence and the unqualified journey requirements.
- At the first post-push check read, PR gate jobs **Compliance gates**, **Repo-wide lint**, and **Secret and PHI scan** were pending. No global CI was awaited.
- No issue or unrelated PR was closed, merged, retargeted, or marked Ready for Review. The implementation and this report make no claim of customer-journey qualification.

## BIL-UAT1C — portable Billing sandbox continuation (2026-12-21)

**Disposition: `BIL_UAT1_PARTIAL`**

### GitHub state and scope

- Starting HEAD: `822064872b9b6c95de4167b7976cca270b86c3f5` on `feat/billing-test-journey-20261221`.
- PR #1409 was OPEN/Draft against `main` at that HEAD before this work. The three existing PR-gate checks were successful at that time; no review was recorded.
- This continuation added a task-specific seed mode for a fictional organization and billing-only actor, plus a browser test that uses the actual M2 sign-in and M23 Billing screens.
- It did **not** assemble a claim, validate a claim, create a submission, or exercise a Claim.MD request. It therefore does not meet BIL-UAT1's acceptance criteria.

### Disposable environment and observed isolation

- Created task-owned PostgreSQL `chartwarden_biluat1c_20261221` in container `cw-biluat1c-postgres-20261221`, Redis container `cw-biluat1c-redis-20261221`, and internal Docker network `cw-biluat1c-20261221`.
- Applied the repository's current migration runner through ordinal 1624. The application role was `chartwarden_app`; PostgreSQL read-back confirmed `rolbypassrls = false`.
- The API used the repository's real backend composition and the web app used Vite. API, outbox relay, and worker composition started; the browser used the real API over localhost.
- The database and Redis identities were task-owned. The historical `bilch1t` database and Redis identity were not used.
- No Claim.MD vendor credential, account binding, or outbound transport was configured. Vendor and healthcare request count was **0**.
- The database and Redis containers were on an internal Docker network, but the API and web processes ran on the host. A fully enforced egress-denied application network was not qualified. No vendor request was attempted.
- No reusable full-stack launcher was added. This evidence came from task-owned Docker PostgreSQL/Redis plus host-run repository API/Vite processes and a private local browser config; the repository's standard Compose project uses shared fixed local ports/volumes and was not repurposed. Reproduction remains a prerequisite, not a delivered capability.
- Backend logs recorded M2 session-created outbox events failing into the DLQ because the synthetic environment lacked the platform pseudonym-key dependencies (`DATABASE_PLATFORM_URL` and `M35_PSEUDONYM_KEY_KEK`). No billing submission event was created. This is an application-composition gap for the full durable journey, not evidence of successful outbox-to-worker delivery.
- The matching Playwright Chromium download timed out and DNS resolution failed. The focused test passed using the installed system Chrome 156 with a temporary private Playwright config; this local browser override is not a committed launcher.

### Fictional fixture and authenticated browser result

The new `CHARTWARDEN_BIL_UAT_FIXTURE=1` mode of `scripts/db/seed.ts` creates only the fictional `Juniper Valley Hospice UAT` organization and `billing.uat@chartwarden.local` billing-manager account. The account has billing-category permissions and receives no clinical category. Its password is hashed with the existing Argon2id helper; Better Auth account/session creation, passkey registration, fresh passkey sign-in, and organization selection were performed through the real application routes. The seed refuses unless the current database is a locally connected PostgreSQL administrator session whose name matches the exact `chartwarden_biluat1c_*` namespace supplied in `CHARTWARDEN_BIL_UAT_DATABASE_NAME`.

PostgreSQL read-back for that tenant showed:

| Resource | Count/state |
| --- | ---: |
| Organization | `active` |
| Provider entities | 0 |
| Patients | 0 |
| Admissions | 0 |
| Tenant clearinghouse configurations | 0 |
| Claims | 0 |

The successful final browser run used the billing-only account to sign in, complete its first passkey enrollment and a fresh passkey sign-in, select the fictional organization, open **Billing → Claims**, and follow the actual **Assemble claim** link to `/billing/claims/new`. The page displayed **“Your organization has not chosen a clearinghouse for claims yet.”** and the **Assemble claim** submit button was disabled. The test passed by asserting that exact customer-visible refusal. A repeat against an account with a passkey persisted by an earlier browser context correctly failed because a fresh virtual authenticator cannot use the previous context's private credential; rerunning the isolated fixture seed removed the task user's old auth rows, and the clean run passed. The test setup therefore requires a fresh fixture seed before each independent browser run.

Focused independent review found that the generic demo seed's production acknowledgement could also have authorized UAT seed mode and that the credentials output path accepted any location outside the checkout. The UAT mode now refuses production and both production overrides, and its credentials target must resolve directly under `~/.local/share/chartwarden/private` to a regular, non-symlink file. Both refusal paths were exercised before any database connection.

Observed application requests included Better Auth sign-in/passkey/session requests, `GET /api/v1/auth/context`, `GET /api/v1/billing/status`, and `GET /api/v1/billing/claims`. No `POST /api/v1/billing/claims/assemble`, validate, submit, outbox, or submission-history request occurred. No claim was created. No browser screenshot with sensitive content was added to the repository.

### Exact outcome by acceptance stage

| Stage | Result |
| --- | --- |
| Real authenticated browser session and M2 passkey flow | Passed for the fictional billing-only account. |
| Billing claims workbench and Claim Assembly Wizard | Passed; the actual wizard rendered. |
| Actionable missing-clearinghouse state | Passed; the tenant warning rendered and assembly was disabled. |
| Provider, patient, admission, payer, rate, and clinical fixture | Not created; the fresh tenant has none of these resources. |
| Claim.MD Test account, route, credential, and compliance evidence | Not configured. No vendor or BAA evidence was fabricated. |
| Ordinary M23 assembly, validation, and READY | Not run; there was no eligible admission or route. |
| Submission confirmation and step-up | Not reached. |
| Transactional billing outbox → canonical relay → BullMQ worker | Not qualified. No claim submission job existed; M2 session outbox dependencies were incomplete. |
| Local Claim.MD HTTP interception and exactly-one dispatch | Not run; no Claim.MD adapter route or local interception endpoint was configured. |
| Protected response persistence and fresh-session history read-back | Not run. |
| Genuine Claim.MD/Stedi/healthcare requests and genuine claim POSTs | 0. |

### Remaining blockers and smallest next implementation step

1. `scripts/db/seed.ts` can now create an isolated fictional organization and billing actor, but there is no supported fixture workflow in this lot to create the provider, eligible patient/admission, clinical evidence, elected payer coverage, and tenant billing facts needed by M23. The existing demo/billing scenario scripts are tied to the demo tenant and document direct-database workarounds for facts without a create API; those were not reused for a customer journey.
2. The tenant has no persisted clearinghouse account or payer route. The Claim.MD synthetic transport currently has a historical `bilch1t`/fixed-target containment contract; using or widening that capability for this database would violate the explicit protected-environment boundary. No safe, task-owned Claim.MD adapter-to-local-interceptor composition was present in the running application.
3. The actual validator and provider-license evidence path must remain fail-closed. M40 #1406 is still unmerged, and the current main composition does not provide a positive date-bounded physician-license result for this new fixture. A READY result cannot be claimed by injecting one.
4. The running composition lacked the platform pseudonym-key dependencies required by M2 outbox consumers, and full application egress denial was not established.

The smallest next step is a separately reviewed, disposable-only application composition that provisions the missing synthetic domain facts through owner-supported workflows, binds a non-production Claim.MD Test route without the protected `bilch1t` capability, configures required platform dependencies, and runs with egress blocked except for a local interceptor. Only after that environment produces a real READY claim through M23 can this browser journey continue through confirmation, outbox, BullMQ, response persistence, and fresh-session history.

### Focused verification

| Check | Result |
| --- | --- |
| `CHARTWARDEN_BIL_UAT_FIXTURE=1 CHARTWARDEN_E2E_CREDENTIALS_FILE=/home/jacob/.local/share/chartwarden/private/bil-uat1c-credentials.md CHARTWARDEN_E2E_ORG_NAME='Juniper Valley Hospice UAT' bunx playwright test --config=/home/jacob/.local/share/chartwarden/private/bil-uat1c-playwright.config.ts --project=chromium e2e/specs/billing.spec.ts --grep='portable UAT'` | Passed: 1 browser test after a clean task fixture seed. It proves the real authenticated passkey journey, Billing navigation, and missing-clearinghouse blocking state, not submission. The private config selected installed system Chrome because Playwright's Chromium download failed; the config and private credential/env files were removed after the run, so this exact command is recorded evidence, not a repo-contained launcher. |
| Browser with repository Playwright Chromium | Not available: download failed with CDN timeout/DNS `EAI_AGAIN`; installed system Chrome was used for the passing test. |
| Full BIL-UAT1 browser/API/outbox/BullMQ pipeline | Not run; the screen established the missing route and the database contained no eligible claim fixture. |
| Other historical billing/Stedi suites | Not rerun. |
| `NODE_OPTIONS=--max-old-space-size=5632 node_modules/.bin/tsc -b scripts --pretty false` | Passed after correcting the UAT database-identity narrowing. |
| `env NODE_ENV=production CHARTWARDEN_BIL_UAT_FIXTURE=1 CHARTWARDEN_SEED_ALLOW_PRODUCTION=yes-reseed-demo bun run scripts/db/seed.ts` | Expected refusal before database connection: UAT seeding refuses production and production overrides. |
| `env NODE_ENV=development CHARTWARDEN_BIL_UAT_FIXTURE=1 CHARTWARDEN_BIL_UAT_DATABASE_NAME=chartwarden_biluat1c_dummy CHARTWARDEN_SEED_CREDENTIALS_FILE=/tmp/bil-uat1c-credentials.md DATABASE_ADMIN_URL=postgres://postgres:unused@127.0.0.1:5432/chartwarden_biluat1c_dummy bun run scripts/db/seed.ts` | Expected refusal before database connection: credential output is limited to the approved private directory. |
| `node_modules/.bin/tsc -p e2e/tsconfig.billing-uat1c.tmp.json --noEmit --pretty false` | Passed for the three changed E2E files; the temporary narrowing config was removed. |
| `node_modules/.bin/tsc -p e2e/tsconfig.json --noEmit --pretty false` | Failed on pre-existing unrelated `e2e/specs/wardenlens-unified-review.spec.ts:138`: `"disagreed"` is outside `"verified" | "not_required"`. The changed E2E files passed the narrowed check above. |
| `bunx biome check --diagnostic-level=error` on the changed TS files | Passed; four TS files checked. Markdown is not handled by Biome. |
| `bun run harness:phi-scan` on changed source/test/report files | Passed: 5 files clean. |
| `gitleaks dir --no-banner --redact=100 scripts/db/seed.ts`; `gitleaks dir --no-banner --redact=100 e2e`; `gitleaks dir --no-banner --redact=100 docs/audits/billing-e2e/BIL_UAT1_CUSTOMER_TEST_JOURNEY.md` | Passed: no leaks found in the seed, E2E tree, or report. |
| `bun run arch:architecture-docs` | Passed; the same three pre-existing warn-only `verified-against` stamps remain. |
| `bun run arch:compliance` | Passed; control register references resolve and agent harness is intact. |
| `git diff --check` | Passed. |

An independent focused review found no remaining actionable security or correctness issue after the production-refusal and private-path findings were fixed. The full repository typecheck, global lint, full test suite, and complete customer pipeline were intentionally not run.

### PR and issue disposition refresh

Read-only GitHub status refresh during this continuation found:

| Item | Observed state | Action |
| --- | --- | --- |
| #1409 | Open Draft, targets `main`; remote head still at the starting SHA before publication; required PR-gate checks were green at that read. | Keep Draft because the customer journey remains incomplete. |
| #1301 | Open Draft, targets `main`. | No change; Stedi acceptance remains separate. |
| #1408 | Open Draft, targets #1301's feature branch; head `14bc3bd6bec00acc7d2a3839e5c848b2712debb1`. | No change. |
| #1406 | Open, Ready for Review, targets `main`; unmerged. | No change; no dependency was assumed merged. |
| #1407 | Open, Ready for Review, targets `main`; unmerged. | No change. |
| #1302 | Merged. | No change. |
| #727, #820, #1075, #1238, #1143, #1145, #1146 | Open. | No issue closed; their Stedi, M41, Medicaid, transport, agreement, access, and webhook acceptance remains outstanding or outside this evidence. |

No PR was merged, closed, retargeted, or marked Ready for Review. No issue was closed or changed. #1409 remains Draft.

### Cleanup and final publication

Only task-created containers, the internal network, host proxy, app/web processes, and private UAT config/credential files were removed. No broad Docker cleanup or protected-resource operation was run. The task-owned database and Redis had no production data and were removed after evidence capture. The six existing stashes and unrelated worktrees/branches were preserved.

- Starting SHA: `822064872b9b6c95de4167b7976cca270b86c3f5`.
- Implementation commit: `b570b286f887c5a731842ab176699c37c745fb53` on `feat/billing-test-journey-20261221`; the subsequent evidence-only report commit and final PR head are recorded in the PR description.
- PR #1409 remains open and Draft; no deployment or merge occurred.
- Genuine vendor requests: **0**. Genuine claim POSTs: **0**.

## BIL-UAT1D — reusable isolated Billing runtime (2026-12-21)

**Disposition: `BIL_UAT1D_RUNTIME_PARTIAL`. Overall BIL-UAT1 remains `BIL_UAT1_PARTIAL`.**

This lot qualifies the reusable application runtime, its platform dependencies, protected storage, and the existing authenticated Billing navigation/refusal scenario. It does not create a provider, patient, admission, clearinghouse account, or claim, and does not qualify claim submission.

### Starting refs and PR state

- Starting checkout HEAD: `f58fddbada09a30230c9bc8efa92cd7364ac82bb`; task branch `task/bil-uat1d-runtime-20261221` in `/home/jacob/Desktop/Programmation/WardenX/wardenx-bil-uat1d`.
- The primary checkout was left untouched. Existing PR #1409's remote head was still `f58fddbada09a30230c9bc8efa92cd7364ac82bb` before publication; PR #1409 remained open, Draft, targeted at `main`. Its three observed PR-gate jobs (Compliance gates, Repo-wide lint, Secret and PHI scan) were successful at the pre-change read; there were no recorded reviews.
- #1406 and #1407 remain open, reviewable, and unmerged to `main`. #1301 remains open/Draft. #1408 remains open/Draft against #1301's feature branch. #1302 is merged.
- #1409 stays Draft because BIL-UAT1's customer claim-submission journey remains unfinished. No PR was merged, retargeted, closed, or marked Ready for Review, and no issue was closed.

### Reusable runtime and isolation

Added `bun run billing:uat1d -- <up|seed|status|verify|browser|restart|logs|down [--purge]>`, the UAT Compose override, and the web UAT image/configuration. The launcher creates an owner-only private environment under `~/.local/share/chartwarden/private/`, with random task credentials, keys, unique Compose/database identity, and loopback ports. It checks actual Compose project labels on containers, networks and volumes before use or cleanup. Runtime containers have no directly published host ports. A task-identified local proxy binds only to `127.0.0.1` and forwards fixed ports to containers whose project/service labels and internal IPs it verifies.

The clean recreation used Compose project `chartwarden-bil-uat1d-34c0ee9d` and database `chartwarden_biluat1c_34c0ee9d` (task-only identifiers). The repository migration runner applied through ordinal 1624; database read-back showed 1624 as the latest applied migration. PostgreSQL confirmed `chartwarden_app` is `NOBYPASSRLS` and is not a member of M23 staging/S2Q capability roles. Platform DB access used the separately configured `chartwarden_platform_login` role. Redis answered authenticated PING and the launcher recorded a Redis run identity.

PostgreSQL/Redis, RustFS, the API, worker, web and provision gateway were healthy. The normal worker entrypoint runs the repository worker composition with registered BullMQ workers and the canonical outbox dispatcher. The task network and scanner network were both observed with Docker's `internal=true`; API, worker and web attempts to reach a reserved TEST-NET address failed. These observations establish the runtime's container egress boundary and local browser ingress; they are not a genuine-vendor network test. No clearinghouse endpoint or credential was configured. Genuine vendor/healthcare requests and genuine claim POSTs: **0**.

### Platform events, worker, storage and browser

The private Compose environment provisioned separate random task-only M34 and M35 KEKs. Fresh authenticated browser sessions emitted real `m2.session.created` outbox events. PostgreSQL read-back after the latest browser run showed two such events dispatched, two M35 active-period rows updated, and an active pseudonym key. No M2 event was manually marked complete and no consumer was removed.

M2 session-created is consumed through the canonical outbox-dispatch path, not BullMQ. The registered M22 form-render worker also completed its periodic `documents.form_render` tick; the latest observed scheduled job was `repeat:m22-form-render-every-minute:1797877440000`. The Billing browser scenario does not enqueue a form fill, and this tick found no queued fill, returned no business result, and made no durable business-state change. It proves worker readiness only. The current application has no supported form-fill creation path that can produce a harmless durable M22 outcome for this runtime-only fixture, so BIL-UAT1D §8's separate application-generated BullMQ event plus persisted outcome remains unqualified. No billing submission was fabricated to close this gap.

The task-owned RustFS service was initialized with a task-only root identity and a restricted application identity/policy. The existing ChartWarden M22 S3 adapter performed an encrypted write and metadata read-back in the fictional tenant bucket. Anonymous read and an invalid application identity were refused; the harmless probe object was deleted. No filesystem substitute or simulated Billing response was used.

The launcher reuses M2/Better Auth and the existing passkey browser flow. Each `browser` command now provisions a fresh, fictional billing-only account in the exact disposable database using the existing Argon2id helper and the one `billing_manager` membership role. It writes that account's password to an owner-only file under the private directory. This avoids reusing a persisted server-side passkey with a different ephemeral Playwright authenticator. The account retains billing permission only; it gets no clinical role. A fresh system Chrome executable was explicitly selected because this checkout does not have the matching Playwright Chromium binary installed.

Observed browser journey: passkey enrollment/sign-in and organization selection succeeded; Billing → Claims opened; **Assemble claim** opened the real Claim Assembly Wizard; it stated that the organization had not chosen a clearinghouse; and the **Assemble claim** action remained disabled. This is a successful runtime and negative readiness result, not claim assembly. The browser journey passed five times across the original runtime, an app-process restart, and clean resource recreations; each invocation used a fresh task-local billing-only account.

### Restart, recreation and remaining runtime limitation

The first restart attempt exposed a stale local-proxy target after Docker assigned new container IPs. The launcher now stops the recognized task proxy before restarting API/worker/web and creates a new proxy from freshly inspected task-container identities. The repeated restart, readiness, storage check, browser flow and M2/M35 read-back passed.

Clean seeded recreation was performed using only the launcher: `down` (identity-checked removal of task containers, networks and volumes), `up`, `seed`, `browser`, and post-browser verification. It completed successfully from the retained private task configuration. After correcting the purge-directory error, a second fresh identity (`chartwarden-bil-uat1d-cfd6a068`) completed a clean image build, `up`, migration and health verification, followed by a successful `down --purge`. The task resources, images, proxy, private runtime files and credentials were removed; no broad Docker prune or protected database/resource action was used. The launcher and docs remain available to reproduce it.

Optional document extraction remains disabled in this Billing runtime. An earlier attempt to pull the pinned `ghcr.io/astral-sh/uv:0.9.10` build source was denied by GHCR. The existing Docling Compose profile is optional and no document-extraction operation is part of this lot's accepted runtime scenario; the API remains fail-closed/unbound for that capability. Do not treat this as Docling qualification.

### Commands and checks

| Command / scenario | Result |
| --- | --- |
| `bun run billing:uat1d -- down` followed by `bun run billing:uat1d -- up` | Passed as a clean task-owned recreation. The current repository migration runner completed through ordinal 1624; restricted roles, RustFS KMS/application policy, API, worker, web and task networks initialized. |
| `bun run billing:uat1d -- seed` | Passed; created only the fictional UAT organization and billing-only base actor. Repeated seed refused the existing tenant instead of deleting it. |
| `CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable bun run billing:uat1d -- browser` | Passed 5 times overall, including after the final clean recreation. Each run used a newly provisioned task-only actor. The observer confirmed the registered worker completed its scheduled M22 tick; no queued form fill or durable business outcome was present. |
| Browser command without explicit browser path | Failed because Playwright's matching Chromium binary is not installed at the expected cache path. No browser authenticity setting was weakened; documented system-browser selection works. |
| Initial `bun run billing:uat1d -- restart` before proxy fix | Failed at loopback API readiness due stale container IP. Fixed restart lifecycle and reran successfully. |
| `bun run billing:uat1d -- restart` after fix | Passed; app services restarted, proxy re-resolved verified container IPs, all health/storage/network checks passed. |
| Post-browser and post-restart `bun run billing:uat1d -- verify` | Passed: task database/app-role and platform-role identity; Redis; API/worker/web; task Better Auth/M34/M35 keys and restricted DB/Redis/storage bindings; encrypted M22 storage; egress probes/internal network checks; and M2 outbox dispatch plus M35 consumer read-back (2 events dispatched and 2 active-period rows updated after the final browser session). |
| Clean recreation: `down`, `up`, `seed`, `browser`, `verify` | Passed. Task-owned resources were recreated, seeded, browser-authenticated, and functionally verified. |
| `NODE_OPTIONS=--max-old-space-size=5632 bunx tsc -b scripts/tsconfig.json --pretty false` | Passed. |
| Focused E2E/Vite config TypeScript checks | Passed for `e2e/fixtures/credentials.ts`, `e2e/playwright.config.ts`, `e2e/specs/billing.spec.ts`, and `apps/web/vite.config.ts`. The full E2E project was not rerun; its previously recorded unrelated `wardenlens-unified-review.spec.ts:138` type error remains outside this lot. |
| `bunx biome check` on changed TypeScript files | Passed: 6 files. |
| `bun run arch:compose-policy`, `bun run arch:compliance`, `bun run arch:architecture-docs` | Passed. Architecture docs retained the same three pre-existing warn-only missing `verified-against` stamps in unrelated documents. |
| `bun run harness:phi-scan -- <13 changed source/config/report paths>` | Passed: 13 files clean. |
| `gitleaks detect --no-git --no-banner --source <each changed source/config/report path>` | Passed for each changed path; no leaks found. |
| `git diff --check` | Passed. |
| Clean image build/start and `bun run billing:uat1d -- down --purge` on a second fresh task identity | Passed. This exercised the final purge fix: `rmdir` removes the empty private runtime directory after task resources and credentials have been removed. The prior purge attempt exposed an `rm`/directory error; that was corrected and requalified. |

The runtime meets the launcher, platform dependency, authentication, storage, egress, restart, recreation, and cleanup targets. Its worker process is healthy and a registered BullMQ worker consumes its scheduler tick. It does **not** yet qualify §8's required application-generated BullMQ work with a persisted business outcome. The smallest safe follow-up is an existing supported application operation that creates one harmless fictional queued document/form-fill (or another supported BullMQ work item) and a read-back of its completed domain state. The M22 service currently has no form-fill creation entrypoint in this source tree; adding a general M22 API is outside BIL-UAT1D.

### PR and issue disposition

- #1406 remains an unmerged M40 dependency for a later positive M23 validation journey that requires date-bounded provider-license evidence. BIL-UAT1E must integrate or otherwise build against its reviewed evidence without duplicating it; do not assume its `main` PR has merged.
- #1302 is merged, but it explicitly leaves #820 open. Its description says real Stedi claim-status requires a production key/claim in payer processing and direct MAC support is unavailable; #820 also retains future recovery/status criteria. #820 stays open.
- #727 stays open for Stedi's written sandbox answers and a vendor sandbox contract test. #1075 stays open for Oregon Medicaid/EOCCO qualification. #1238 stays open for sender keep-alive double-send qualification. #1143, #1145 and #1146 stay open for vendor agreement validity, clearinghouse access scope and real webhook evidence. None of these acceptance criteria was completed by a runtime-only offline test.
- #1409 remains Draft. This continuation does not claim the BIL-UAT1 workflow and does not close or retarget any existing PR or issue.

### Final scope boundary

This runtime has no provider, patient, admission, clearinghouse account or eligible claim. It does not qualify claim assembly, normal validation/READY, confirmation, Claim.MD adapter interception, billing outbox delivery, claim submission persistence, acknowledgment ingestion, or fresh-session claim history. Those remain the next BIL-UAT1 implementation scopes. Genuine Claim.MD/Stedi acceptance and production release approval remain separate. Overall BIL-UAT1: `BIL_UAT1_PARTIAL`. Genuine vendor requests: **0**.

- Starting HEAD: `f58fddbada09a30230c9bc8efa92cd7364ac82bb`.
- Runtime implementation commit: `cbfd03784d44926603e27a23fa154ea44570a9ec` on task branch `task/bil-uat1d-runtime-20261221`.
- PR #1409 was open and Draft at the last pre-publication read; publication is to the existing `feat/billing-test-journey-20261221` head without changing its base. The final remote head is recorded in the PR description.

## BIL-UAT1E — portable fictional hospice domain fixture (2026-12-21)

**Disposition: `BIL_UAT1E_DOMAIN_FIXTURE_PARTIAL`. Overall BIL-UAT1 remains `BIL_UAT1_PARTIAL`.**

This continuation adds a task-only `seed-domain` and read-only `verify-domain` path to the UAT1D
launcher. It uses M5 patient intake/address/coverage services and M6 referral conversion to prepare a
fictional Medicare FFS patient and a pending hospice admission. It does not create a claim or claim
that billing validation reaches `READY`.

### Starting refs and dependencies

- Starting HEAD: `31dcc48149807214ec18a020b980a7a584d55cf8` on the PR #1409 published branch. The
  task changes are in the isolated continuation branch `task/bil-uat1e-domain-fixture-20261221`.
- Fixture implementation commit: `c4d8a27610158c63f17a0c4250f29ef5e13696ae`, pushed normally to
  `feat/billing-test-journey-20261221` / PR #1409. The final evidence refresh follows in the same
  PR; its current head is available in GitHub and is reported in the closeout.
- At the read before this work, #1409 was open/Draft against `main`; its `Compliance gates`,
  `Repo-wide lint`, and `Secret and PHI scan` passed. No review was recorded. It remains Draft.
- #1406 is open, not merged, targets `main`, head
  `f1a56cb9f586fc792ee4a8518f9e136dc7542617`, and has the three PR-gate checks passing. It adds
  date-bounded M40 physician-license evidence and a restricted synthetic fixture assessment. A
  review was requested from `fabwebdev`; no submitted approval was observed. This fixture did not
  import or duplicate it.
- #1407 is open, not merged, targets `main`, head
  `8089b9f0bcc79cff54450e28449c455374080fea`, and has the three PR-gate checks passing. Its
  synthetic NOE provider is explicitly in-memory test evidence, not a persistent NOE or MAC
  acknowledgment. This fixture did not import or duplicate it.
- #1301 remains Draft at `c1d28843ec2ef313c768deb90623a4c50bbabba5`; #1408 remains Draft at
  `14bc3bd6bec00acc7d2a3839e5c848b2712debb1`; #1302 is merged. Issue #820 remains open/reopened:
  its non-`no_receipt` quarantine replay and `fetchClaimStatus` criteria are not addressed here.
- No unreviewed dependency was merged or silently added to the main-targeting #1409 branch. No PR
  or issue was merged, retargeted, closed, or marked Ready for Review.

### Fixture prerequisite matrix

| Domain fact | Owner and supported operation | Persisted/observed result | Status |
| --- | --- | --- | --- |
| Fictional organization and billing-only user | Existing UAT1D base seed and M2/M3 fixture | Existing isolated tenant/user; billing actor remains without clinical signer roles | Previously qualified by UAT1D |
| Provider shell and service location | M1 site-admin services and repository using the restricted app connection; M34 task KEK seals the synthetic tax identifier | One active fictional provider and one fictional Oregon location; provider and location use normal lifecycle transitions | Preliminary fixture smoke passed; final clean run blocked before database startup |
| Patient and Medicare identity | M5 `createPatientFromIntake` / `findPatientCandidates` / `confirmPatient` | One fictional M5 patient, using the approved synthetic MBI, invented demographics and fictional address | Preliminary fixture smoke passed; final clean run blocked |
| Primary Medicare FFS coverage | M5 `addPayer` route service | One rank-1 synthetic coverage with reference-date start and open end; benefit-period source is explicitly unverified staff entry | Preliminary fixture smoke passed; final clean run blocked |
| Referral and hospice admission | M6 create/triage/qualify/accept referral services | One converted referral bound to the M5 patient; one M6-generated pending admission and pending first 90-day period | Preliminary fixture smoke passed; final clean run blocked |
| Election statement and signatures | M6 election/CTI domain plus authenticated clinician signing contracts | No signed election or CTI | Missing: no reviewed, authorized fictional physician identity and signing sessions in the base branch |
| License evidence | M40 date-bounded assessment in #1406 | No license evidence was written | Dependency #1406 is unmerged and needs its normal review/integration; no genuine verification was fabricated |
| Timely NOE evidence | M23 isolated NOE test context in #1407 | No operational `ACK_ACCEPTED` or MAC response was written | #1407 is an in-memory test helper, not a durable acceptance record |
| Active RHC, M7 care plan, official rate and provider billing facts | M6/M7/M23 owner workflows and source configuration | Not created | Remains necessary for positive M23 claim assembly/validation |
| Clearinghouse Test account and route | Tenant clearinghouse and Claim.MD route contracts | None | UAT1F dependency; no credential, endpoint or vendor evidence added |
| Claim and submission | M23 assembly and submission | 0 claims; 0 submissions in the preliminary smoke | Not attempted; no READY claim was manufactured |

### Runtime and verification results

The earlier same-task disposable-runtime smoke exercised the initial version of the domain script and
observed one provider, location, patient, primary coverage, converted referral, pending admission,
and first period, with zero claims and zero submissions. That run preceded the final stricter
synthetic identifier, address, coverage-date, benefit-period-source, and read-back assertions; it is
recorded as preliminary service-flow evidence only and does **not** qualify the final fixture source.

The final fixture source now refuses conflicting provider/location identities, uses an approved
synthetic NPI and test address, fixes the first period to `staff_entered_unverified`, and verifies the
exact coverage and admission reference dates. Static validation passed:

| Command | Result |
| --- | --- |
| `bunx biome check --write scripts/bil-uat1d/runtime.ts scripts/bil-uat1d/domain-fixture.ts` | Passed: 2 changed TypeScript files, no fixes required on final run. |
| `NODE_OPTIONS=--max-old-space-size=5632 bunx tsc -b scripts/tsconfig.json --pretty false` | Passed after final fixture assertions. |
| `bun run billing:uat1d -- status` on the prior task-owned runtime | Passed identity and isolation read; the project/database were the UAT1D-owned `b01d4ae3` resources. |
| `bun run billing:uat1d -- verify` before clean teardown | Passed the prior UAT1D runtime, M2/M35 and storage checks. This is not a domain-seed or BullMQ business-outcome result. |
| `bun run billing:uat1d -- down --purge` | Passed identity-checked teardown of that task-owned environment only. |
| `bun run billing:uat1d -- up` for clean recreation under project `chartwarden-bil-uat1d-e131b28f` | Failed during image dependency installation, before any containers or database were initialized. Docker BuildKit reported Bun tarball integrity failures; an independent `curl` probe to `registry.npmjs.org` timed out resolving DNS. No seed command ran on this recreation. |
| Second clean `bun run billing:uat1d -- up` under project `chartwarden-bil-uat1d-18785d45` | The registry root resolved, pinned base images and the web image built, but the API/worker `bun install --frozen-lockfile --production --omit=peer` layer failed after about six minutes with `IntegrityCheckFailed` for multiple locked package tarballs. No migrations, fixture seeds, or application containers started. |
| `bunx vitest run apps/backend/__tests__/gap-115-m2-org-admin.test.ts --reporter=dot` | Passed: 33 tests. |
| `bunx vitest run apps/backend/__tests__/site-admin-unique-conflict.test.ts --reporter=dot` | Passed: 3 tests. |
| `bunx vitest run apps/backend/__tests__/admission-workflow-acceptance.test.ts --reporter=dot` | Passed: 14 tests. These are focused in-memory/service regressions, not substitutes for the blocked disposable PostgreSQL run. |
| `bunx biome check scripts/bil-uat1d/runtime.ts scripts/bil-uat1d/domain-fixture.ts docs/runbooks/billing-uat1d-runtime.md docs/audits/billing-e2e/BIL_UAT1_CUSTOMER_TEST_JOURNEY.md` | Passed; two TypeScript files checked (Markdown is not a Biome-supported input). |
| `NODE_OPTIONS=--max-old-space-size=5632 bunx tsc -b scripts/tsconfig.json --pretty false` | Passed against the final fixture source. |
| `bun run harness:phi-scan -- scripts/bil-uat1d/runtime.ts scripts/bil-uat1d/domain-fixture.ts docs/runbooks/billing-uat1d-runtime.md docs/audits/billing-e2e/BIL_UAT1_CUSTOMER_TEST_JOURNEY.md` | Passed: 4 files clean. |
| `gitleaks dir --no-banner --redact=100 scripts/bil-uat1d/runtime.ts scripts/bil-uat1d/domain-fixture.ts docs/runbooks/billing-uat1d-runtime.md docs/audits/billing-e2e/BIL_UAT1_CUSTOMER_TEST_JOURNEY.md` | Passed; no leaks found. Gitleaks scanned the repository working tree. |
| `bun run arch:compliance`, `bun run arch:tenancy`, `bun run arch:migration-numbering`, `bun run arch:architecture-docs` | Passed on the implementation branch; the architecture-docs check reported the same three pre-existing warn-only missing `verified-against` stamps in unrelated documents. |
| `git diff --check` | Passed. |

After publication of `c4d8a27610158c63f17a0c4250f29ef5e13696ae`, GitHub reported all three PR-gate
checks successful for that commit: `Repo-wide lint`, `Compliance gates`, and `Secret and PHI scan`.
No required GitHub check was pending or failed at that read. #1409 remains open and Draft.

Both task-owned partial Compose projects (`chartwarden-bil-uat1d-e131b28f` and
`chartwarden-bil-uat1d-18785d45`) were removed through the launcher's identity-checked
`bun run billing:uat1d -- down --purge`; the second command also removed its partially built images
and private task configuration. Filtered Docker checks showed no matching task containers, network,
volumes, or image after cleanup. No broad Docker cleanup was run.

Consequently, `seed-domain` and `verify-domain` on the final source, clean final browser authentication,
final clean recreation, and final domain database read-back are **not qualified**. The observed build
failure is at the frozen package-tarball integrity layer; the endpoint root was reachable on the
second attempt, but locked dependency artifacts still failed verification. No vendor/healthcare URL
was contacted. Neither failed build started API or worker containers and both made zero external
vendor requests.

### Security and containment

The launcher checks the owned Compose project and actual disposable database identity before the
fixture command. The script checks the PostgreSQL database name, administrator, application login,
platform login, and `chartwarden_app.rolbypassrls = false`. M1/M5/M6 operations use the app pool and
organization context; M1 creates and activates the provider/location through its existing services.
The setup-only administrator connection creates the task-local fictional payer reference and narrow
intake identity/role. The script does not grant fixture-writing or platform access to
`chartwarden_app`. The billing user remains without clinical signer roles. The verifier checks that the patient is invisible under a different organization
context. The runtime's dispatch configuration remains absent/disabled; no Claim.MD route or credential
is configured. Genuine vendor/healthcare requests and genuine claim POSTs: **0**.

The UAT1D criterion for a supported application-generated BullMQ job with a correlated persisted
business outcome remains open and must carry forward unchanged to UAT1G. M5/M6 outbox publication in
this fixture is not evidence that the canonical BullMQ business outcome was consumed.

### Remaining owner-module actions

1. Complete normal review/integration of #1406 and #1407 before using their source in #1409. They
   must remain separate from a fake active vendor account or genuine-license claim.
2. Establish the smallest supported fictional MDM physician and distinct authenticated clinical
   actor contracts so M6 election/CTI signing can pass through legitimate authorization. The existing
   `bilch1t` synthetic access path is not reusable and was not touched.
3. Add supported M7 care-plan and M6 active RHC/service facts plus the required effective billing
   rate/configuration; verify the normal M23 prerequisite reader without relaxing validation.
4. UAT1F must provision the disposable Claim.MD Test account/route and local HTTP interception. Only
   afterward can the full wizard reach assembly and the normal validator be evaluated against the
   complete scenario.
5. Restore the disposable build dependency network (or an approved reproducible dependency cache),
   then rerun `up`, `seed`, `seed-domain`, `verify-domain`, `browser`, and `verify` from a clean
   task-owned runtime. The current exact-source runtime qualification is blocked at startup.

The current state remains useful for UAT1E as a supported partial fixture, but the acceptance
condition that no clinical/provider/coverage/licensing/service/rate dependency remains unresolved is
not met. The full customer journey remains unqualified and #1409 must stay Draft.

## BIL-UAT1E2 — Final-source hospice fixture and M23 input qualification

### Source and dependency state

- Published starting #1409 head: `3218a4097a1c15d88344dd6e4cde82cf50bf40da`.
- Previous fixture commit: `c4d8a27610158c63f17a0c4250f29ef5e13696ae`.
- This continuation used task branch `task/bil-uat1e2-qualification-20261221` in a task-owned worktree. The prior UAT1E fixture commit `c4d8a27610158c63f17a0c4250f29ef5e13696ae` and the task-owned cache-scope fix `d51e970a67387108a5b9aa61282da92e542706fb` are based directly on the published #1409 head; the exact M40 and NOE dependency integrations follow those commits. Qualification source is committed at `0899dc8d879f248e71f92957a7e88d2a00a845f2`; this report finalization follows it.
- #1406 exact head `f1a56cb9f586fc792ee4a8518f9e136dc7542617`; #1407 exact head `8089b9f0bcc79cff54450e28449c455374080fea`. Both are open, non-Draft, main-targeting PRs with clean mergeability and three successful PR-gate checks, but neither has a review decision or required human approval. They were integrated locally in that order into the isolated continuation (`5b375099d7fd1818db0bb9c2d4e5fd272a37e3df`, then `af765a33f94bd0fa0d572ceb362d6052df8a61cd`). No dependency source was pushed into #1409 and neither PR was merged. The M40 implementation is used for the fixture's isolated assessment; #1407's helper remains a test-only simulation contract and is not represented as operational acceptance.
- At final state inspection, #1409 remained open and Draft at its published head. Its existing Secret and PHI scan, Compliance gates and Repo-wide lint checks passed on that published head. No PR lifecycle state was changed. This qualification branch must not be folded into the main-targeting PR until the dependency review/approval boundary is resolved.

### Disposable runtime and reproduction

The final-source container build succeeded with the pinned Bun 1.3.5, frozen lockfile, package integrity verification enabled, and a task-owned BuildKit dependency cache scoped by lockfile digest, Bun version and Linux/amd64 platform. Earlier attempts had DNS resolution failures and Bun tarball `IntegrityCheckFailed` errors; the failed artifact's underlying cache/content cause was not independently proven. The successful clean-source build did not regenerate the lockfile, disable TLS or integrity checks, use an untrusted mirror, or run global cache cleanup.

The successful qualification runtime was task project `chartwarden-bil-uat1d-23df4d63`, database `chartwarden_biluat1c_23df4d63`, application role `chartwarden_app` (`NOBYPASSRLS`, not a member of staging capability roles). The launcher verified task-owned Compose, database, Redis, RustFS and network identities. Application, worker, web and backing services remained on task-owned internal networks; the launcher reported external egress denied. The project used no genuine Claim.MD or Stedi credential, no vendor endpoint override, and no protected historical `bilch1t` identity.

Recreation and verification entrypoints, with the same explicit fictional reference date, are:

```sh
bun run billing:uat1d -- up --rebuild
bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- seed-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- verify-domain
bun run billing:uat1d -- restart
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- verify-domain
```

`complete-domain` is the real-browser, authenticated M6/M7 clinical sequence; it does not assemble or submit a claim. `verify-domain` checks the resulting facts through owner readers and M23's actual rate, wage-index, sequestration, diagnosis, election-addendum and NOE rule contracts. A fresh runtime was created from the committed launcher and source, the complete authenticated clinical scenario succeeded, and durable domain facts were read again after restart. Re-running `seed-domain` against an existing fixture is refused; clean recreation uses the launcher's identity-checked `down --purge` and the commands above. No historical UAT database or unrelated resource was reset.

### Fictional domain journey

The fixture creates one Juniper Valley Hospice UAT organization, one active fictional provider and service location, one M5-created fictional patient with the registered synthetic MBI and fictional address, one rank-1 Medicare FFS coverage row, one M6 referral converted into one active admission and its initial active 90-day period, one M7 initial care plan, and no claim or submission. The coverage period source remains `staff_entered_unverified`; no HETS or external eligibility result is claimed.

The browser journey used separate first-factor enrollments and fresh passkey-backed sessions for the billing-only actor, intake actor, hospice physician, RN and director of nursing. M6 routes recorded the fictional witnessed NOR and election; the physician authored and signed the versioned CTI through its route; the admission was activated using M6; and M5 assigned the RN. The RN established RHC through M6. M7 created and activated the plan with distinct RN and hospice-physician authenticated signatures and the required step-up. Negative route evidence was observed: the billing-only actor's CTI-signing attempt and election-addendum acknowledgment attempt returned 403. The workflow uses fictional signers and fictional clinical statements; it is not an attestation about a real person. No signer permission was added to the billing-only actor.

The directly changed M6 route/service contract now passes the verified authenticated actor through the LOC transition and records the user who witnessed the fictional NOR. It does not accept a request-selected actor. The verified actor is retained for audit attribution; clinical signer authority remains in the M6/M7 permission routes.

M23's election-addendum compliance reader found the persisted signed version and its actual frozen rule passed for the fixture period. Its focused missing-evidence case returns an error. The script and application read-back found the authorized M7 diagnosis and active plan, active RHC history, admission, coverage and provider facts. One fixture-only issue was resolved: M23 `readAssemblyFacts` also requires an effective sequestration policy. The fixture now provisions that through `buildDrizzleSequestrationPolicyService` under a narrow task-only configuration role, then re-reads it through the M23 reference adapter. Application-role containment is unchanged.

### M40, NOE and reimbursement results

- M40: the isolated assessment binds the fictional hospice physician to Oregon; test evidence covers service dates 2026-12-22 through 2027-01-18, with evidence effective 2026-12-22 through 2027-12-22. The M40 status and provenance are `synthetic_test`. The production assessment rejects the synthetic evidence and an out-of-date assessment refuses. No licensing authority was contacted or represented as having verified this clinician.
- NOE: the actual M23 `m6.election.signed` path created a durable operational NOE in `DRAFT`. The frozen `noe_timeliness_5d` rule is `not_applicable` at admission day 0. There is no `ACK_ACCEPTED`, payer date or payer control number. The 28-day service period exceeds the five-day filing window; the rule contract blocks at admission day 6, but this live database was not clock-advanced to observe that later result. The #1407 synthetic provider cannot override any existing operational row and is intentionally absent from the ordinary runtime composition. Therefore this scenario is not yet claim-validation ready. UAT1F must exercise the M23 Test NOE transport through its local interceptor, with explicitly simulated Test evidence, before it can qualify the long-period claim; no manual status update is allowed.
- M23 reimbursement inputs: the packaged FY2027 CMS national hospice rate table matched the M23 effective table. A task-only synthetic wage factor of `1.0000` was read with the isolated fixture reader; the ordinary M23 reader refused that synthetic factor. M23's actual `calculatePerDiemClass` evaluated 28 RHC service days in the days 1–60 tier at 23,633 cents/day, 661,724 cents gross. The M23 sequestration service applied its 2.00% effective policy from 2022-07-01 through 2033-08-31 and returned a 13,234-cent reduction and 648,490-cent net. These are deterministic fixture calculations, not a claim, payer charge, or reimbursement promise.
- Provider configuration: the active fictional provider and location were established using M1's owner services. Tax identifier material is synthetic and sealed with task-local key material. No clearinghouse account, payer route or transport credential exists; this remains UAT1F.

### Qualification result and remaining boundary

| M23/domain prerequisite | Result | Evidence boundary |
| --- | --- | --- |
| Organization, active provider and service location | Satisfied | M1 service/read-back in the isolated organization. |
| Patient, synthetic MBI, address and primary Medicare FFS coverage | Satisfied for the fictional fixture | M5 creation and owner reads; coverage source is `staff_entered_unverified`, not HETS verification. |
| M6 referral, active admission and initial benefit period | Satisfied | M6 conversion/activation and PostgreSQL read-back. |
| Election, CTI, hospice physician signature, diagnosis and M7 plan/signatures | Satisfied as synthetic test evidence | Separate authenticated fictional actors used M6/M7 routes. No real legal election or clinical attestation is claimed. |
| M40 physician license | Satisfied only in isolated Test assessment | Date-bounded Oregon synthetic evidence; production assessment refuses it. |
| Active Routine Home Care and 28 service days | Satisfied | M6 LOC route and actual `calculatePerDiemClass` output. |
| FY2027 national rate and sequestration policy | Satisfied | M23 rate and policy services plus actual M23 calculator. |
| Synthetic local wage index | Satisfied only in the exact isolated preparation composition | Existing callback binds org and dedicated rate-preparer identity; ordinary M23 resolution refuses the local synthetic value. It cannot be transmitted as a CMS index. |
| Accepted NOE for service after the five-day window | Deferred to UAT1F | M6/M23 created a real `DRAFT` row. Normal M23 validation blocks after day 5. The actual M23 Test notice path needs its task-owned account/route and intercepted response; no acknowledgment was fabricated. |
| Claim assembly, validation and READY | Not run | No clearinghouse account/route and no accepted NOE; zero claim/submission rows. |

`verify-domain` passed its owner-read and calculation checks after clean creation and after restart, but returns `status: partial` because there is no accepted NOE. This is not hidden by the day-zero `not_applicable` result. The selected 28-day billing period legitimately needs NOE acceptance after the filing window; the operational DRAFT cannot be replaced by the #1407 in-memory test helper because the owner contract protects all existing history. The remaining next action is to implement/qualify the UAT1F task-owned Claim.MD Test account, provider/submitter route and local interception, then run the actual M23 NOE submission/acknowledgment flow with its explicitly synthetic intercepted response. Until then, normal M23 validation and READY have not been claimed. No claim or submission row was created.

The runbook's exact UAT1F handoff is: use this existing fictional tenant/provider/patient/admission and 28-day period; provision only a synthetic tenant-owned Claim.MD Test configuration and approved institutional route; bind the provider/submitter and credential identity; process the NOE using the normal M23 workflow against a local intercepted Test endpoint; persist and identify any response as intercepted synthetic evidence; then assemble and validate the 837I through ordinary M23 rules. Do not mark the operational row accepted manually, load a genuine key, or turn on external egress.

### Tests and checks

| Verification | Result |
| --- | --- |
| Clean-source UAT API/worker/web image build using pinned Bun, frozen lock and integrity verification | Passed. The prior DNS/integrity failure was not reproduced after using the task-owned verified dependency cache. |
| `bun run billing:uat1d -- up --rebuild`, `seed`, `seed-domain`, authenticated `complete-domain`, and `verify-domain` | Passed for clean isolated runtime startup and domain flow; `verify-domain` reports the explicit NOE-dependent `partial` status. |
| Controlled launcher restart and `verify-domain` durable read-back | Passed; active admission, RHC, signed M7 plan, M40 test assessment and M23 rate/sequestration calculations survived service restart. |
| Focused browser clinical journey | Passed through actual authenticated M2 passkey sessions and M6/M7 API routes; five fictional actors. It does not qualify a Billing claim journey. |
| Focused Vitest: election addendum, admission intake, care-plan workflow, M23 validation context, sequestration, rate and wage-index services, MDM physician-license and billing per-diem | Passed: 11 files, 194 tests. |
| `NODE_OPTIONS=--max-old-space-size=5632 bunx tsc -b scripts/tsconfig.json --pretty false` | Passed. |
| `bunx tsc --noEmit -p e2e/tsconfig.json --pretty false` | Failed only at the pre-existing unrelated `e2e/specs/wardenlens-unified-review.spec.ts:138` type error (`"disagreed"` is not assignable to `"verified" | "not_required"`). The new Billing UAT spec completed in the browser runtime. |
| `bunx biome check apps/backend/src/modules/06-admission/admission-route-service-db.ts apps/backend/src/modules/06-admission/routes/admission-routes.ts apps/backend/src/modules/06-admission/routes/service.ts scripts/bil-uat1d/runtime.ts scripts/bil-uat1d/domain-fixture.ts e2e/fixtures/credentials.ts e2e/fixtures/helpers.ts e2e/specs/billing-uat1e-domain.spec.ts` | Passed: 8 changed TypeScript files checked; no formatting fixes. |
| `NODE_OPTIONS=--max-old-space-size=5632 bunx tsc -b apps/backend/tsconfig.json --pretty false` | Passed. |
| `bun run arch:tenancy`, `bun run arch:compliance`, `bun run arch:migration-numbering`, `bun run arch:architecture-docs` | Passed. Architecture docs emitted three pre-existing warn-only missing `verified-against` stamps in unrelated docs. |
| `bun run harness:phi-scan --` on changed fixture/runtime/e2e/docs files | Passed: 7 files clean. |
| `gitleaks dir --no-banner --redact=100` | Passed; no leaks in the repository working tree (about 319.9 MB scanned). |
| `git diff --check` | Passed. |
| External vendor or healthcare requests / genuine claim POSTs | Zero / zero / zero. |

The 194-test command was:

```sh
bunx vitest run apps/backend/__tests__/election-addendum.test.ts apps/backend/__tests__/admission-intake.test.ts apps/backend/__tests__/care-plan-workflow-acceptance.test.ts apps/backend/src/modules/23-billing-medicare/__tests__/claim-validation-context-port.test.ts apps/backend/src/modules/23-billing-medicare/__tests__/sequestration-policy-service.test.ts apps/backend/__tests__/m23-rate-table-routes.test.ts apps/backend/__tests__/m23-wage-index-routes.test.ts packages/mdm/__tests__/physician-license-evidence.test.ts packages/billing/__tests__/per-diem-class.test.ts packages/billing/__tests__/rate-table.test.ts packages/billing/__tests__/sequestration-policy-entry.test.ts --reporter=dot
```

The earlier BIL-UAT1D runtime's outstanding application-generated BullMQ job with a correlated persisted business outcome remains assigned to UAT1G. This lot did not introduce an unrelated job or claim.

### Integration and disposition

The exact #1406 and #1407 revisions were combined only in the task-owned integration branch so their owned services and tests could be exercised together. Their PR gate checks are green, but human review is still absent. The source qualification commit is `0899dc8d879f248e71f92957a7e88d2a00a845f2`. The continuation branch was pushed normally as `task/bil-uat1e2-qualification-20261221`; no new PR was opened. #1409 remains unchanged, open and Draft at `3218a4097a1c15d88344dd6e4cde82cf50bf40da`. Its three existing PR-gate checks are green on that old head; GitHub has not created a check run for the task branch. Its description was not edited because the integrated dependency code has no human review yet. #1409 remains Draft because the Billing wizard is still correctly blocked without UAT1F routing, and this lot has not qualified a normal M23 READY claim. The overall result remains `BIL_UAT1_PARTIAL`; this domain fixture lot is `BIL_UAT1E2_DOMAIN_FIXTURE_PARTIAL` until the NOE Test transport prerequisite is met and actual M23 domain preflight can run beyond the route/NOE gates.

#1302 is merged to `main` at `9a4a220246a9d6edef83fdeb2f193ee91c2d60a2`; issue #820 remains open because its stated non-`no_receipt` quarantine replay and `fetchClaimStatus` criteria are still pending. #1301 and #1408 remain open Draft PRs, and this fixture work does not satisfy their remaining Stedi qualification scope. No related issue was closed based on this domain evidence.

The task-owned runtime and all generated credentials remain under the launcher-owned private state directory. Protected branches/worktrees and the six existing stashes were preserved. No vendor or healthcare egress occurred.

## BIL-UAT1F — portable Claim.MD Test transport and operational NOE (2026-12-22)

### Source and dependency state

Work continued in the task-owned worktree and branch `task/bil-uat1f-qualification-20261222`,
starting from `74e6cbc8a5fc053a93ff701781f5379ce9f50a40` (the reported
`task/bil-uat1e2-qualification-20261221` integration head). PR #1409 remains open and Draft at
`3218a4097a1c15d88344dd6e4cde82cf50bf40da`. PR #1406 remains open without an approving review at
`f1a56cb9f586fc792ee4a8518f9e136dc7542617`; PR #1407 remains open without an approving review at
`8089b9f0bcc79cff54450e28449c455374080fea`. Their source is present in the local integration
baseline but was not added to or pushed into #1409. PR #1301 remains Draft; #1408 remains open Draft
against #1301. No related PR was merged and no issue was closed.

The implementation commit is `44ed5d20c4bd81dab3fcd7c6958baec0af2c8345`; the documentation-only
publication follow-up records the reviewable evidence state without changing application source.
Draft integration PR #1415 was opened against `task/bil-uat1e2-qualification-20261221`; at creation
its published head was `abb5f7ff22bc680e9b03b7ce3c2d0875f6582272`. It is not a release or deployment
candidate. PR #1409 remains separate and Draft because the #1406/#1407 source still lacks human
approval.

### Clean runtime and supported domain workflow

The launcher-owned prior runtime was identity-checked and purged. Final source then built and started
a new internal runtime under a fresh task-owned project and database identity:

```sh
bun run billing:uat1d -- up --rebuild
bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- seed-domain
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome \
  CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- verify-domain
bun run billing:uat1d -- restart
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- verify-domain
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- browser
```

The frozen Bun install and all final-source images built. `complete-domain` passed in 5.7 minutes
using the installed system Chrome after Playwright's bundled Chromium binary was found absent. The
workflow used the existing separate authenticated fictional actors and M6/M7 owner routes. Read-back
after restart confirmed one fictional organization/provider/patient, Medicare FFS coverage, converted
referral, active admission and initial benefit period, signed fictional election and CTI, active RHC,
and the active M7 plan. The billing-only actor has no clinical role; its CTI-sign attempt was refused.
The operational NOE remains DRAFT. Claim and submission counts remain zero.

Runtime status after the browser journey confirmed NOBYPASSRLS `chartwarden_app`, no staging
capability-role membership, no external credentials, protected storage read/write and anonymous-read
refusal, and internal-network egress denial. The billing navigation browser flow passed and showed the
correct missing-clearinghouse blocker. It also observed the registered `documents.form_render` BullMQ
scheduled worker, but no persisted business outcome; the UAT1D business-outcome criterion remains
assigned to UAT1G.

### Isolated M40 and wage-index composition change

This continuation adds a server-owned UAT-only evidence reader. The API and worker require the exact
fixture marker, development process role, matching random suffix in task project and database,
expected internal `postgres` database host, `chartwarden_app` user, and live PostgreSQL verification
that the connection is neither superuser nor `BYPASSRLS`. Each access rechecks the fictional
organization, onboarding state, active provider, and (for the wage index) active fictional billing
membership. Existing M23 composition receives its per-tenant synthetic M40 and local wage-index
callbacks only after those checks. Ordinary production composition continues to omit both callbacks.
Focused source tests and the affected backend TypeScript project passed.

The M23 rate calculation is fixture-input evidence only: the 28-day period spans two calendar months,
and no admissible first institutional claim period has yet been assembled. The actual claim assembly
adapter has not consumed the UAT wage-index callback through a claim because there is no tenant route
and no processed NOE. Production's M23 wage reader still refuses the synthetic factor, and synthetic
M40 evidence is not represented as genuine licensing verification.

### Exact transport and NOE disposition

The fresh fixture has no tenant-owned Claim.MD Test account, credential reference, institutional
payer route, or local interceptor. Billing preparation correctly refuses assembly because the route
is missing. No real Claim.MD credential was loaded.

The operational NOE remains `DRAFT`; at the tested admission reference date the actual frozen M23
`noe_timeliness_5d` rule is `not_applicable` on day zero. This is not acceptance and does not qualify
post-window blocking behavior. The #1407 in-memory synthetic provider was not used to replace
operational NOE history.

Source inspection and persisted fixture state identify the transport holds:

- `apps/backend/src/modules/23-billing-medicare/jobs/m23-jobs.ts` holds notice work when the
  clearinghouse is unbound or a non-direct-MAC transaction capability is unverified. The defensive
  `runNoeSubmit` branch then throws `M23_NOTICE_DISPATCH_NOT_AUTHORIZED` before rendering/upload.
- `apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-submission.ts` rejects NOE/NOTR
  uploads on non-`direct_mac` transport because transaction-specific support is unverified. The
  Claim.MD notice evidence path also requires an explicitly enabled notice upload and durable notice
  evidence store, neither of which is configured in this runtime.
- `apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/resolver.ts` treats only an
  active, non-expired-BAA configuration as bound. No synthetic BAA or external account approval was
  created, and the production activation rule was not weakened.

No Claim.MD request reached an interceptor, no NOE response or acknowledgment was persisted, and no
post-window NOE evidence was evaluated. Normal M23 claim assembly, institutional period segmentation,
validation, `READY`, and READY-bound response evidence remain unqualified. No claim or institutional
submission was created. Intercepted NOE requests: 0. Intercepted 837I requests: 0. Genuine
vendor/healthcare requests and genuine claim POSTs: 0.

### Verification and next action

Passed: final-source `bun run billing:uat1d -- up --rebuild`; base/domain seeding; authenticated
multi-actor clinical workflow; domain read-back before and after restart; Billing missing-route
browser journey; runtime status and egress checks; focused Vitest (2 files, 14 tests); affected
backend TypeScript project on Node 24; Biome on the five changed helper/service/test files; changed
source PHI scan; Gitleaks on changed files except the composition-root baseline described below; and
`git diff --check`. Whole-file Gitleaks on `apps/backend/src/index.ts` found 12 existing matches in
both working and unmodified HEAD source, with no new match in changed composition lines. Whole-file
Biome on that large composition root reports existing repository-wide unused imports/import-order
diagnostics; the changed helper and service files pass. The first browser attempt failed because the
Playwright-managed Chromium executable was absent; the documented system-Chrome rerun passed.

The smallest next implementation is an owner-reviewed, exact-runtime Claim.MD Test account/route and
internal no-egress adapter binding, followed by a narrowly gated M23 NOE worker path that uses the
existing finalized notice artifact and dispatch fence, stores explicitly Test-only evidence, and
processes a contract-valid response through normal acknowledgment ingestion. It must not assert BAA
or vendor approval. Then exercise the actual day-six rule, select a completed admissible institutional
billing period, and run normal M23 assembly/validation. Those criteria are not qualified here. #1406
and #1407 still need human reviews before their source can be integrated into #1409.

The runtime was cleaned with the launcher's identity-checked cleanup. No other database, Redis,
storage, branch, worktree, stash, or deployment resource was changed. Overall Billing remains
`BIL_UAT1_PARTIAL`; this lot is `BIL_UAT1F_TRANSPORT_AND_NOE_PARTIAL`. No deployment occurred.

## BIL-UAT1F1 — isolated Claim.MD transport contract (2026-12-22)

### Source and PR state

This continuation started at published branch head `660cc0dde32bec89a49f5a2b239010cb742c091e`
on `task/bil-uat1f-qualification-20261222`. It continues PR #1415, which is stacked on
`task/bil-uat1e2-qualification-20261221`; no changes were added to #1409. Migration 1626's exact
SHA-256 is
`0736cac953a04d2de2c179c537116fa5e00262747643b2de3b676944cbc64c93`.

### Implemented server-owned contracts

`apps/backend/src/modules/23-billing-medicare/offline-clearinghouse-execution.ts` defines the
offline-only capability. The API and worker compose it only for the exact disposable UAT process
identity, random project/database suffix, `postgres` host, `chartwarden_app` login, real
NOBYPASSRLS database connection, and the exact fictional tenant/provider. It rejects the historical
`bilch1t` identity, production, genuine Claim.MD/Stedi key variables, mismatched runtime identity,
and any tenant/provider/account/route mismatch. Its injected fetch accepts only fixed Claim.MD
HTTPS operations and rewrites them to the task-owned internal interceptor with redirects refused;
callers cannot supply an alternate URL.

The ordinary tenant-clearinghouse resolver still requires its normal active-account and BAA
conditions. The offline reader admits only the task's exact `claimmd / test / draft` account, whose
credential fingerprint and fingerprint key ID match task-local material. It does not set BAA or
vendor verification fields. M23's normal context factory resolves the persisted synthetic
organization/provider/payer/EDI route under the same offline capability. The route and enrollment
are marked `offline_uat_contract`; enrollment is pending, with no vendor-confirmed status. The
internal route provisioner is not registered as a customer-facing HTTP endpoint.

The NOE last-line authorization fence accepts only the exact offline `noe` capability and rejects
`notr`; the ordinary runtime still refuses NOE. This is an authorization result only. It does not
claim that the NOE was rendered, uploaded, acknowledged, or accepted. The interceptor deliberately
returns 422 for both upload endpoints, so an unsupported worker path cannot turn the fixture into a
successful fake submission.

### Runtime commands and direct observations

The final-source clean recreation used task-owned project `chartwarden-bil-uat1d-e39d7867` and
disposable database `chartwarden_biluat1c_e39d7867`. The prior task-owned project was removed with
the identity-checked launcher cleanup; no historical database, Redis or storage resource was
selected. `up --rebuild` built the source under qualification, applied the committed migration
chain, and started the API, worker, web application, Redis, PostgreSQL, RustFS, platform database,
and internal Claim.MD interceptor. The repeatable sequence is:

```sh
bun run billing:uat1d -- up --rebuild
bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- seed-domain
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome \
  CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- verify-domain
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome \
  bun run billing:uat1d -- browser
bun run billing:uat1d -- seed-transport
bun run billing:uat1d -- verify-transport
bun run billing:uat1d -- restart
bun run billing:uat1d -- verify-transport
bun run billing:uat1d -- verify
```

`seed-transport` checks task ownership, reads the private domain identity binding, provisions the
synthetic tenant config through the existing M23 clearinghouse service, and writes the route through
the M23 route owner. The persisted config remains `claimmd / test / draft`, with no BAA fields; its
credential identity and fingerprint key ID match only task-local synthetic material. The M23
institutional payer route is `offline_uat_contract`; its enrollment remains `pending`, with the
same explicit synthetic provenance. `verify-transport` constructs the real tenant-clearinghouse
runtime, route context port and Claim.MD adapter in the API container. The adapter's eligibility
request crossed a real HTTP socket to the internal interceptor, which checked the synthetic account
key and returned its deterministic response; the adapter parsed `active`. After clean recreation,
the sanitized interceptor delta was one `eligdata` request and zero `response`, `upload`, and
`uploadlist` requests. External URL, redirect mode, wrong tenant/provider/account/configuration,
fingerprint/route provenance, production composition, and unauthorized transaction probes were
refused. The ordinary account resolver did not bind the synthetic draft config. The actual final
source was restarted; persisted account and route records survived, and post-restart transport and
runtime verification passed. The original browser flow ran before `seed-transport` and continued to
show the missing-route refusal.

The already-qualified `complete-domain` workflow read back the active fictional admission, benefit
period, election/CTI, RHC and signed care-plan facts with separate authenticated actors. There is no
assembled claim or operational notice submission. Therefore the route was resolved through the
actual M23 context service, but no claim-specific preparation HTTP route was called. No notice or
837I upload reached the interceptor.

### Evidence storage boundary

M23's tenant Claim.MD submission/notice evidence ports are composed through the existing encrypted,
organization-scoped Postgres evidence store. The Medicare notice rendered-artifact implementation
is also tenant-ring encrypted Postgres storage. The UAT1D RustFS protected write/read and anonymous
access refusal were reverified by `billing:uat1d -- verify`; that qualifies the general protected
storage dependency but does not turn the M23 notice evidence store into a RustFS-backed store.
This continuation did not write/read an M23 notice artifact or response evidence row because no
operational NOE submission occurred. Doing so without the notice lifecycle would create misleading
dispatch evidence. The exact M23 notice-evidence read/write exercise remains open for UAT1F2.

### Verification and status

The focused Vitest set passed: 8 files and 135 tests, covering the offline capability,
tenant-clearinghouse resolution, M23 route context, Claim.MD routing and submission, and notice
pre-run fences. The scripts project and affected backend project TypeScript checks passed.
Migration-numbering, migration-compatibility, tenancy, and compliance checks passed. Changed-file
Biome was rerun after applying its two formatting/import-order fixes to the new scripts; PHI,
Gitleaks, and `git diff --check` results are recorded with the final publication results below. The
final-source image build, clean environment recreation, domain workflow, missing-route browser
journey, synthetic account/route provisioning, actual adapter-to-interceptor HTTP, restart, and
post-restart verification all completed successfully.

PR #1415 remains Draft while review and applicable checks are obtained; PR #1409 remains Draft
because the customer claim journey is incomplete. #1406 and #1407 remain separate open PRs awaiting
human review; their code was not folded into #1409. No PR was merged, no issue was closed, no
deployment occurred, and no protected database/resource or existing stash was modified. External
vendor requests, healthcare requests and genuine claim POSTs: zero. Intercepted transport-contract
requests: one eligibility read. Intercepted operational NOE requests: zero. Intercepted institutional
837I requests: zero. Persisted operational notices/acknowledgments, claims and submissions: zero.

The disposition is `BIL_UAT1F1_OFFLINE_TRANSPORT_PARTIAL`. UAT1F2 still needs to execute an actual
synthetic operational NOE through the normal artifact/worker/evidence lifecycle, demonstrate
encrypted notice artifact and response read-back, and evaluate the post-filing-window rule. UAT1G
still owns the normal claim assembly/validation and customer-facing 837I journey. No genuine vendor
Test or production readiness is claimed.

## BIL-UAT1F2 — Operational NOE Lifecycle and Claim Readiness

This continuation closes the offline operational NOE lifecycle and the related M23 post-window
claim-readiness qualification. It does not qualify the customer-facing claim submission ceremony,
an institutional 837I dispatch, or genuine Claim.MD behavior.

### Source and isolated runtime

- Starting published PR #1415 head: 144d8056c2a825f1e50aa66c7c0c0013d5d5972a.
- Implementation commit: 0a0dab76db33a7a15a55d61ab2a6ff4c0f71b611.
- The documentation commit is recorded by the final Git head after publication.
- PR #1415 remains open and Draft, based on task/bil-uat1e2-qualification-20261221; PR #1409
  remains Draft. No merge, rebase, retarget, or deployment was performed.
- Task-owned runtime: Compose project chartwarden-bil-uat1d-6c2d2a6b, database
  chartwarden_biluat1c_6c2d2a6b. Runtime identity was checked before rebuilding. The application
  connection used chartwarden_app with NOBYPASSRLS and no staging-capability role membership. API,
  worker, web, PostgreSQL, Redis, and protected storage were healthy after the final-source image
  rebuild.
- Task-local networks remained internal and external egress probes were denied. No genuine
  clearinghouse credential or production credential was loaded. The runtime remains retained for
  UAT1G; no other database, Redis, storage, worktree, branch, or stash was cleaned or reset.

### Operational NOE and evidence lifecycle

The clean task-owned scenario used the fixture clock and real browser/API/application composition:

| Event | Persisted or observed result |
| --- | --- |
| Election/admission effective date | 2026-10-01 |
| Synthetic NOE transport and acknowledgment date | 2026-10-06, day 5 |
| M23 claim validation date | 2026-10-07, day 6 |
| Operational NOE | ack_accepted, explicitly synthetic acknowledgment provenance |
| NOE upload in the clean lifecycle | Exactly one request to the internal interceptor over the actual Claim.MD adapter HTTP boundary |
| Queue replay/restart after completion | No second NOE upload |
| Durable acknowledgment evidence | Two normal acknowledgment records (999 and 277CA processing results) |
| Protected evidence | Rendered notice artifact persisted with its integrity digest; protected receipt evidence persisted with two receipt observations |
| Institutional 837I upload | Zero |
| M23 submission | None |

The upload moved through the normal M23 notice request, transactional outbox, relay, BullMQ,
registered notice worker, real Claim.MD adapter, and task-owned interceptor. The adapter parsed the
synthetic transport response; normal acknowledgment processing persisted the synthetic 999 and
277CA results. Neither the response nor acknowledgment represents CMS/MAC acceptance, vendor
acceptance, payer adjudication, or payment.

Rendered notice X12 remains tenant-ring encrypted in the existing M23 PostgreSQL artifact store and
is read back with its SHA-256 integrity check. Claim.MD notice receipt facts use the existing
organization-scoped protected evidence store, including encrypted billing-identifier material.
Authorized notice reads expose only safe status and evidence-presence/count fields. The RustFS
qualification remains a separate general storage check and was not used as a substitute for M23
notice evidence persistence.

### Normal M23 claim readiness

The browser journey assembled the institutional claim through the normal M23 assembly route after
the NOE acknowledgment workers completed. The ordinary validator produced one READY claim with one
RHC line and no institutional submission:

- Service period: 2026-10-01 through 2026-10-28; 28 service days and 28 units.
- Unit rate: 26,247 cents; independently reconstructed line and claim charge: 734,916 cents.
- Sequestration: 2.00%; independently recomputed expected payment: 720,218 cents.
- Validation outcome: all_pass; noe_timeliness_5d passed on day 6 because the persisted synthetic
  acknowledgment date was day 5. Its configured finding severity remains error; no rule was
  suppressed.
- The M23 preparation projection resolved Claim.MD in Test mode and reported the route verified.
  The account is still a synthetic draft account with pending offline-contract enrollment
  provenance, no BAA evidence, and no vendor verification.

The final-source repeat ran after up --rebuild and API/worker restart. Three distinct fresh
billing-only passkey sessions exercised NOE read-back, post-window claim validation, and a final
authenticated read-back after component restart. The final run observed the same READY claim and
protected NOE evidence; the NOE was already accepted at run start, so it produced zero additional
NOE uploads and zero 837I uploads. Replay did not re-dispatch the completed notice.
dispatchEnabled remains false; the narrow offline NOE contract is not external submission
authority.

### Focused negative and boundary evidence

- Offline authorization is required at the notice pre-run and final transport fences. A focused test
  revokes allowsTransaction between these fences and confirms refusal before evidence reservation
  or transport invocation.
- Ordinary, unverified external contexts, wrong account/route/provider scope, unsupported transaction
  types, and external endpoint selection continue to refuse. NOTR and institutional 837I are not
  enabled by the NOE capability.
- Ordinary account readiness still requires its existing BAA/enrollment evidence; the synthetic
  account does not satisfy that predicate. Production composition remains fail-closed.
- The 5-day deadline policy tests and the actual day-5-ack/day-6-validation M23 run passed. No
  operational acknowledgment was inserted directly into the database.
- Notice response/receipt projection tests refuse unauthorized and cross-tenant reads and do not
  expose raw response or X12 content.
- The focused final transport test proves the capability revocation fence. It does not claim a
  separate live PostgreSQL race that revokes the persisted payer-route row between BullMQ worker
  authorization and the HTTP call.

### Commands and verification

Final-source runtime and browser commands:

~~~bash
bun run billing:uat1d -- status
bun run billing:uat1d -- up --rebuild
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- qualify-noe-claim
bun run billing:uat1d -- verify
~~~

The final-source browser command passed all three browser scenarios: operational NOE processing,
post-window institutional claim validation, and durable NOE/READY claim read-back in a fresh
authenticated session. The initial clean lifecycle had one intercepted operational NOE request;
the post-rebuild qualification had zero additional requests. No genuine vendor request or genuine
claim POST occurred.

Focused verification on the implementation source:

| Command/check | Result |
| --- | --- |
| bunx vitest run apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-submission.test.ts apps/backend/src/modules/23-billing-medicare/jobs/m23-pre-run-hold.test.ts apps/backend/src/modules/23-billing-medicare/services/external-notice-filing-worker.test.ts apps/backend/src/modules/23-billing-medicare/services/notice-deadline-policy.test.ts --reporter=dot | Passed: 4 files, 53 tests |
| Focused offline capability, account/route, notice view, acknowledgment, and M23 validation suites | Passed; the prior focused set was 8 files / 135 tests |
| Affected backend, scripts, and web TypeScript projects | Passed |
| bunx tsc --noEmit -p e2e/tsconfig.json --pretty false | Existing unrelated failure only: e2e/specs/wardenlens-unified-review.spec.ts:138, disagreed not assignable to the existing WardenLens union. The Billing E2E file had no reported type error. |
| bun run arch:migration-numbering, bun run arch:migration-compat, bun run arch:tenancy, bun run arch:compliance | Passed; migration 1635 is the new additive receipt audit trigger migration |
| Changed-file bunx biome check | Exit 0; 27 warning-only diagnostics in existing large composition/context files |
| bun run harness:phi-scan --staged | Passed: 50 files clean before implementation commit; the commit hook repeated the PHI scan and Gitleaks with no findings |
| git diff --cached --check | Passed before implementation commit |
| bun run billing:uat1d -- verify | Passed after final-source rebuild and browser qualification, including app-role, M2/M35, protected storage, worker/API, and egress checks |

PR #1415 currently reports no automatic checks because this stacked PR targets a non-main branch;
the repository PR workflow does not trigger for that base. The manually dispatched workflow run
51050455785 was for an earlier qualification SHA and failed before useful full qualification: its
build job hit the existing WardenLens E2E type error, while multiple disposable live jobs failed
during container initialization. Those results are not counted as passing tests. The required
human code-owner review remains outstanding. No issue was closed and no dependency PR was merged.

### Remaining scope

UAT1F2 qualifies the operational NOE workflow, protected synthetic acknowledgment evidence, normal
post-window claim validation, durable READY read-back, and no-resend behavior in the isolated
runtime. It does not complete BIL-UAT1. UAT1G still needs the customer-facing Claim Assembly Wizard
and submission confirmation journey, durable M23 submission/outbox/BullMQ delivery, one intercepted
institutional 837I request, protected submission-response read-back, and focused duplicate/ambiguous
send behavior through a fresh customer session. Any intercepted result remains synthetic; no
genuine Claim.MD acceptance or production release is claimed.

Request totals for this lot: one intercepted operational NOE upload in the clean lifecycle and zero
additional NOE uploads on final-source replay; zero intercepted institutional 837I uploads; two
persisted explicitly synthetic acknowledgment records; one READY claim; zero M23 submissions; zero
genuine vendor requests; zero genuine healthcare requests; zero genuine claim POSTs.

The full clean lifecycle recorded eight intercepted read-only contract requests, one operational
NOE request, zero institutional 837I requests, one persisted dispatch attempt (zero-based attempt
index 0), two acknowledgments, one protected rendered notice artifact, and two receipt observations.
The replay after rebuilding the final source recorded zero additional read-only, NOE, or 837I
requests. Negative probes that refused before the transport boundary did not count as interceptor
requests.

### Earlier partial criteria and current PR state

The original UAT1D and UAT1F1 partial results above remain as historical records. This later evidence
closes their specific outstanding criteria: the operational NOE outbox/BullMQ job now has a
correlated persisted notice and acknowledgment outcome for UAT1D; UAT1F1's actual M23 notice
execution, protected notice evidence read-back, and claim-specific Claim.MD Test route/readiness
projection are exercised here.

GitHub state was refreshed before publication:

| Item | Current state and action |
| --- | --- |
| PR #1415 | Open Draft; head was 144d8056c2a825f1e50aa66c7c0c0013d5d5972a before this continuation, base is task/bil-uat1e2-qualification-20261221. No automatic checks were attached. Publish this continuation here and request the required code-owner review. |
| PR #1406 | Open, non-Draft, main-targeting at f1a56cb9f586fc792ee4a8518f9e136dc7542617. Secret/PHI, compliance, and repo-wide lint checks passed; reviewDecision is empty and fabwebdev is requested. M40 remains a separate dependency and was not copied or merged here. |
| PR #1407 | Open, non-Draft, main-targeting at 8089b9f0bcc79cff54450e28449c455374080fea. Secret/PHI, compliance, and repo-wide lint checks passed; reviewDecision is empty and no reviewer is requested. Its helper was not used as a substitute for operational NOE evidence. |
| PR #1409 | Open Draft to main at 3218a4097a1c15d88344dd6e4cde82cf50bf40da. Secret/PHI, compliance, and repo-wide lint checks passed at that head; full 837I customer submission remains UAT1G. |
| PR #1301 | Open Draft to main at c1d28843ec2ef313c768deb90623a4c50bbabba5. Its three PR-gate checks passed; genuine Stedi Test and production scope remain separate. |
| PR #1408 | Open Draft, stacked on #1301 at 14bc3bd6bec00acc7d2a3839e5c848b2712debb1; no checks attached. No integration action was taken. |
| PR #1302 | Merged. |
| Issue #820 | Open: claim-status acknowledgment replay beyond no_receipt and fetchClaimStatus remain. This NOE result does not satisfy or close it. |

Manual CI run 51050455785 completed with failure on head 0f4c6020866b4257cb343a906c74581d0c0d0fd6.
Its secret/PHI scan and production migration path passed. build-and-verify failed at the E2E
TypeScript step on the unrelated WardenLens union mismatch at line 138; later full-repository
lifecycle jobs failed during container initialization before their test assertions. This run is
not evidence for this continuation's head. A human code-owner review remains required; no PR was
merged, no issue was closed, and no deployment was performed.

### Earlier UAT1F1 publication record (historical)

The following values describe the preceding UAT1F1 publication. The UAT1F2 source, runtime,
qualification result, and refreshed PR state are recorded above.

- Starting published implementation head: `660cc0dde32bec89a49f5a2b239010cb742c091e`.
- Final implementation commit: `0f4c6020866b4257cb343a906c74581d0c0d0fd6` (`feat(billing): isolate Claim.MD offline UAT transport`).
- Published to the existing `task/bil-uat1f-qualification-20261222` branch and PR #1415, still Draft and still targeting `task/bil-uat1e2-qualification-20261221`. No branch was retargeted, rebased, force-pushed, merged or deployed.
- Migration 1626 was applied by the final-source launcher in a fresh task-owned database. Migration-numbering, migration-compatibility, tenancy and compliance checks passed.
- The complete recreated-runtime sequence in this report passed. Browser qualification used `/usr/bin/google-chrome`; Playwright's bundled browser was unavailable in this host. Runtime identity: project `chartwarden-bil-uat1d-e39d7867`, database `chartwarden_biluat1c_e39d7867`; actual app connection was `chartwarden_app`, verified `NOBYPASSRLS`, and remained outside bootstrap capability roles.
- Focused Vitest: 8 files, 135 tests passed. `bun x tsc --build scripts/tsconfig.json --pretty false` and `bun x tsc --noEmit -p apps/backend/tsconfig.json` passed. Changed-file Biome exited 0 after formatting the two new scripts; it reported 22 warn-only diagnostics in the large existing composition/context files. PHI scan passed for 17 changed source/document files. The pre-commit staged PHI scan passed for 19 files, and staged Gitleaks reported no leaks. `git diff --check` passed.
- The supported manual `ci.yml` workflow was dispatched for commit `0f4c6020866b4257cb343a906c74581d0c0d0fd6`; run 51050455785 was observed `queued`, with no result available at publication time. PR #1415 had no automatic pull-request check because `ci.yml` listens only to `fix/admission` pull requests and `pr-gate.yml` only targets `main`; the manual workflow is the supported qualification route.
- GitHub state was refreshed: #1415 open/Draft; #1409 open/Draft; #1406 and #1407 open and unmerged, with their human reviews still outstanding. No issue closure or dependency integration was performed. No action was taken on #820 or unrelated billing/vendor issues.
- A focused local security review checked runtime identity, account/route bindings, transaction scope, redirect handling, interceptor isolation and production refusal. No human independent review was represented as complete; PR #1415 remains Draft for that review boundary and pending CI.
- The preceding task-owned runtime was removed using its identity-checked launcher cleanup. The newly recreated `e39d7867` runtime and private generated credentials remain task-owned and are retained for the explicitly assigned UAT1F2 continuation; no other database, Redis, storage, branch, worktree, stash or deployment resource was changed.
- Request totals for this qualification: one intercepted eligibility contract request; zero intercepted operational NOE uploads; zero intercepted institutional 837I uploads; zero persisted operational NOE acknowledgments; zero claims; zero submissions; zero genuine vendor/healthcare requests and zero genuine claim POSTs.

## BIL-UAT1G — customer-facing institutional claim journey (2026-12-23)

### Source and environment

- Starting source: `92ed2098e49fbd43e49ede3fd34a24939c629e13` on the existing UAT continuation stack.
- Qualified implementation source: `6f1709bffde410a2edea94f810e483ce69474752` (`feat(billing): qualify offline UAT claim journey`).
- Qualified application-source SHA: `6f1709bffde410a2edea94f810e483ce69474752`; subsequent commits on the published branch only update evidence and review status.
- The source was built and run from a clean task-owned UAT1D runtime using the committed launcher. The task-owned Compose project was `chartwarden-bil-uat1d-6c2d2a6b`, with database `chartwarden_biluat1c_6c2d2a6b`. The application connected as `chartwarden_app`, verified `NOBYPASSRLS` and outside staging capability-role membership. PostgreSQL, Redis, RustFS, application and interceptor used the isolated task runtime and internal network; the application/worker egress probes were denied. No genuine clearinghouse credentials were present.
- Browser qualification used the installed `/usr/bin/google-chrome` through the launcher’s documented browser executable setting. Dates were fixed to the synthetic scenario: 28 RHC days from 2026-10-01 through 2026-10-28, with the isolated operation date 2026-10-29.

### Reproduction

From a clean task-owned environment, the final-source run used:

```sh
bun run billing:uat1d -- down --purge
bun run billing:uat1d -- up --rebuild
bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-transport
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-transport
bun run billing:uat1d -- advance-offline-clock 2026-10-06
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- qualify-noe-claim
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- qualify-customer-journey
bun run billing:uat1d -- verify
```

The launcher performs its existing identity checks before destructive setup and cleanup. The runtime was already seeded with the fictional Juniper Valley Hospice scenario and isolated synthetic Claim.MD Test account/route. `complete-domain` exercises the distinct fictional clinical sessions. `qualify-noe-claim` establishes the operational synthetic NOE evidence and five-day filing-window prerequisite before the customer claim journey.

`qualify-customer-journey` checks that the 28 service days are complete against the server date,
then advances only the task-owned server clock through its supported command path to 2026-10-29.
The host clock and persisted clinical service dates are not rewritten. The 2026-10-06 synthetic
NOE acceptance remains the day-5 result established by UAT1F2.

### Observed customer journey and durable path

The Playwright journey authenticated the billing-only fictional user through the real passkey flow, opened Billing → Claims → Assemble new, selected the fictional provider and eligible admission, entered the 2026-10-01 to 2026-10-28 billing period, and assembled the institutional claim in the Claim Assembly Wizard. The customer reviewed provider, payer, service dates, RHC line/units and charges, then ran ordinary M23 validation. The persisted claim reached READY with a successful validation run; the screen resolved the configured Claim.MD Test route. The user completed the existing passkey step-up and explicit Review & Submit confirmation ceremony.

The application persisted the submission and transactional outbox event. The canonical relay delivered its job to BullMQ and the registered billing worker used the real Claim.MD adapter over HTTP to the task-owned interceptor. The interceptor returned its deterministic synthetic contract response. The ordinary acknowledgment workers consumed the supported synthetic 999/277CA responses, and protected response evidence and status/history were read through authorized APIs. The journey restarted API and worker services, created a fresh authenticated browser session, and reopened the claim to confirm the same durable submission history.

Directly observed result counts from the clean lifecycle:

| Evidence | Nominal final-source clean recreation | Negative qualification | Restart/fresh-session replay delta |
| --- | ---: | ---: | ---: |
| Intercepted read-only requests | 9 | 0 additional dispatch-boundary requests | 0 uploads |
| Intercepted operational NOE uploads | 1 | 0 additional uploads | 0 |
| Intercepted institutional 837I uploads | 1 | 0 additional uploads | 0 |
| Persisted claims / READY claims | 1 / 1 | No additional claim | No additional claim |
| Persisted institutional submissions | 1 | 1 route-race refusal in the separate live PostgreSQL case | Same submission read back |
| Dispatch attempts | 1 nominal completed attempt | 1 refused persisted route-race attempt; 0 HTTP sends | 0 additional attempts |
| Protected outbound 837I artifacts | 1 | 0 | 0 |
| Protected response receipt observations | 2 | 0 | Same 2 read back |
| Synthetic acknowledgment records | 2 (999 and 277CA) | 0 | Same 2 read back |
| Ambiguous-outcome submissions | 0 | 1 synthetic transport outcome persisted in the live DB regression; no retry upload | 0 |
| Duplicate/replay uploads | 0 | 0 | 0 |
| Genuine vendor, healthcare or claim POST requests | 0 | 0 | 0 |

The live route-race row is the focused PostgreSQL test where the persisted route is closed at the
worker's final authorization fence. It records a durable refused attempt and the adapter fetch
spy remains at zero. The ambiguous-outcome case uses a synthetic transport result in the live
database worker suite; the submission stays in doubt and the retry path sends no second upload.
Other account, step-up, route/credential drift, production and arbitrary-endpoint refusals are
covered by focused owner-contract tests and did not create additional intercepted requests. These
negative counts are separate from the one successful browser submission.

The persisted claim was version 2, validation outcome `all_pass`, and had one 28-unit RHC line:
`$7,349.16` total charges and `$7,202.18` expected payment. The protected outbound artifact was
persisted with SHA-256
`30862b199d3256a5648cfc6ad7ec1fe26f25e33ff3acb685e60597e3cf742dcf`. Two protected response
receipt observations and the two explicitly synthetic acknowledgments were read back. Claim,
validation-run, submission and outbox identifiers remain in task-private evidence; they are not
published here.

The synthetic response is local contract-test evidence. It is not genuine Claim.MD acceptance, Medicare adjudication, payment, or ERA evidence. No vendor transaction ID or payment was invented.

### Failure and security qualification

- A real disposable PostgreSQL live submission test passed 19 cases, including a route closed at the final worker fence with durable refusal and no upload.
- Focused service and API regressions passed for non-READY claims, tenant/provider and step-up authorization, stale claim/validation/account/route bindings, credential identity drift, missing Test credentials without Production fallback, and restricted offline transaction scope.
- Ambiguous upload outcomes remain reconciliation-required and are not automatically resent. Repeated authorized confirmation and worker replay do not create another dispatch.
- Production, arbitrary external endpoint, redirect, wrong tenant/provider/account/vendor/mode/submitter, and unapproved transaction contexts fail closed. The staging runtime still has `dispatchEnabled: false`; the local offline capability authorizes only this task-owned synthetic runtime and local interceptor.
- Tests backed by service mocks are recorded as contract regressions, not as additional full-browser/PostgreSQL observations. The successful journey itself used the actual app, database, outbox, queue, registered worker, adapter, interceptor, protected storage and authorized read APIs.
- The final worker's persisted route/configuration authorization check is the dispatch linearization point before the network call. PostgreSQL and remote HTTP cannot be committed atomically: a route revocation after that check cannot cancel an already-starting in-flight request. The live race test proves a revocation completed before the final check prevents a new upload; it does not claim cross-system atomicity.

### Verification and GitHub state

Focused tests passed with these commands/results:

```sh
bunx vitest run apps/backend/__tests__/read-audit-emission.test.ts apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context.test.ts apps/backend/src/modules/23-billing-medicare/jobs/claim-submission-binding.test.ts apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-submission.test.ts apps/backend/src/modules/23-billing-medicare/offline-clearinghouse-execution.test.ts apps/web/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.dom.test.tsx
bunx vitest run apps/backend/src/modules/23-billing-medicare/__tests__/claimmd-synthetic-rehearsal.test.ts
bunx vitest run apps/backend/__tests__/m23-clearinghouse-submit.live.test.ts
```

Results: six focused files / 83 tests passed; the synthetic rehearsal suite passed seven tests with one opt-in protected historical queue smoke skipped; the disposable PostgreSQL M23 submission suite passed 19 tests, including synchronized route-close and ambiguous/no-resend cases. Affected backend, scripts and web TypeScript projects passed. Migration numbering, compatibility, tenancy and compliance checks passed. The staged PHI scan and Gitleaks passed. Changed-file Biome completed without errors; it retained warning-only diagnostics in existing large composition files. `git diff --check` passed before publication. The repository E2E TypeScript project still reports the unrelated WardenLens type error at `e2e/specs/wardenlens-unified-review.spec.ts:138` (`disagreed` is outside the existing union). That file is unchanged by this work; the Billing UAT1G spec has no reported type error.

PR #1415 is open and marked Ready for Review on `task/bil-uat1f-qualification-20261222`, still based on `task/bil-uat1e2-qualification-20261221` at `74e6cbc8a5fc053a93ff701781f5379ce9f50a40`. The requested code-owner review from `fabwebdev` is outstanding. The stacked non-main base has no automatic PR checks under current workflow filters. Manual `ci.yml` run [51305764686](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51305764686) targets implementation/evidence head `a82c286a0b581916a7de6e14d3e054c3205bc841`. During status checks on 2026-12-23, the run advanced from five completed/two in progress/155 queued to seven completed/two in progress/153 queued. Migration and object-store conformance passed; the full-stack Critical-workflow E2E job failed while starting disposable PostgreSQL, before app/browser steps ran. Logs for the failed job were not yet available because the overall workflow was still running. Later branch commits only update qualification/CI documentation; application source remains unchanged since `6f1709bffde410a2edea94f810e483ce69474752`. The full workflow is not green and no broader CI pass is claimed. PR #1409 remains Draft and main-targeting at `3218a4097a1c15d88344dd6e4cde82cf50bf40da`; this continuation was published to #1415, not silently copied or retargeted into #1409. No dependency PR was merged and no issue was closed by this qualification.

The customer-facing, English-only walkthrough is [Billing Test customer walkthrough](../../implementation/billing-test-customer-walkthrough.md); operator setup and cleanup remain in the runtime runbook. The historical UAT1A/B preparation/confirmation, UAT1C authenticated browser access, UAT1D durable BullMQ business outcome, UAT1E domain facts, UAT1F1 offline transport, and UAT1F2 NOE/READY criteria now have later executable evidence in this stack. Their earlier partial reports remain historical records and were not rewritten as if those earlier runs had passed.

### UAT2 handoff and separate readiness levels

- **Offline customer journey:** qualified for the fictional local Claim.MD contract simulation described above.
- **Integration/review readiness:** PR #1415 is Ready for Review. Its requested code-owner review is outstanding; manual CI run 51305764686 is incomplete and has a full-stack E2E job failure during PostgreSQL initialization, before that job reached Billing or browser assertions.
- **Genuine Claim.MD Test:** not qualified. It needs a genuinely provisioned Test account and credential, vendor-confirmed supported institutional payer/submitter route and transaction behavior, actual NOE/999/277CA limitations, required account/enrollment/agreement evidence, and separate explicit authorization for external transmission.
- **Customer sandbox deployment:** not qualified. It needs a separately isolated environment, controlled vendor-only egress, credential provisioning, and vendor-supported reconciliation/readback.
- **Production:** not qualified or authorized. Existing production BAA, enrollment, provider/payer, security, audit and reconciliation controls remain in force.
- **UAT2:** requires a review-approved external Test plan; confirmed synthetic patient/provider identifier acceptance; documented 837I and NOE behavior; actual response retrieval and reconciliation; and vendor-supported ERA behavior if available. No credential request, genuine request, deployment or campaign was started here.

### Disposition

`BIL_UAT1_CUSTOMER_JOURNEY_QUALIFIED` applies to the fictional offline Claim.MD contract journey only. Browser assembly, normal validation/READY, authorized confirmation, durable PostgreSQL/outbox/BullMQ processing, one intercepted institutional HTTP request, protected response persistence, and fresh-session history read-back all passed. Genuine Claim.MD Test acceptance and production release approval were not attempted or established. No deployment or merge to `main` occurred.

## BIL-UAT1R / BIL-UAT2A — integration closeout and genuine Test readiness (2026-12-23)

The historical offline disposition above is preserved for application source
`6f1709bffde410a2edea94f810e483ce69474752`. The complete customer journey remains qualified only
for the fictional local Claim.MD HTTP contract simulation. It is not evidence of current genuine
Claim.MD account readiness, actual vendor acceptance, payer adjudication or payment.

### BIL-UAT1R disposition

Track A remains `BIL_UAT1R_INTEGRATION_PARTIAL`. The latest CI-tested #1415 head is
`e73d04899680b5b0fd2bcb467366158813a690f4`, stacked on UAT1E2
`74e6cbc8a5fc053a93ff701781f5379ce9f50a40`. This closeout's implementation/evidence commits are
`7a47a5b2231f9161647f0a0820a80ba3f58cb1c2` and
`e73d04899680b5b0fd2bcb467366158813a690f4`; this final report refresh is documentation-only. The
offline application source remains unchanged from UAT1G.
The #1406 and #1407 dependency PRs remain open and await human owner approval; #1409 remains a
separate Draft main-based UI branch. No PR was merged, closed, or retargeted. Issue #820 remains
open because its explicit acknowledgment replay and `fetchClaimStatus` residuals are not met.

Manual CI run [51305764686](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51305764686)
showed PostgreSQL and Valkey host-port collisions on parallel self-hosted jobs; the Critical
workflow E2E job failed before app/browser tests. The same run also showed three missing test-double
fields/methods in `billing-medicare-inject.test.ts`, now updated. A narrow CI correction uses
loopback-bound ephemeral ports and run/attempt/job-scoped named containers. The unrelated E2E
WardenLens fixture type error was filed as #1418 instead of being cast or hidden. Corrected follow-up
run [51338297312](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51338297312) was
queued overall at the latest check, 2026-12-23 13:07:27 UTC, with two jobs in progress, 158 queued,
two completed and no failures reported. It had not completed, so no CI pass is claimed.

### BIL-UAT2A disposition

Track B remains `BIL_UAT2A_TEST_READINESS_PARTIAL`. Official Claim.MD documentation accessed
2026-12-23 describes vendor-provisioned Test accounts, multipart `/services/upload/`, 837I format,
response cursor polling, and separate ERA operations. It also documents that API status responses
are JSON/XML, 277 is SFTP-only, and 999 is not returned. The offline journey's synthetic 999/277CA
records must therefore not be presented as genuine API behavior. The public materials do not
document NOE/NOTR support.

An internal report records historical vendor Test observations for one specific account in
November 2026, including institutional upload and 81A/81B behavior to a synthetic vendor payer.
That history is not a current account/key/route check. No credential was read, no private
credential store was scanned, and no external request or campaign was performed during this task.
The exact missing current account, route, vendor-confirmation, agreement, and external-runtime
prerequisites are in
[BIL_UAT2A_CLAIMMD_TEST_READINESS.md](BIL_UAT2A_CLAIMMD_TEST_READINESS.md).

No genuine vendor, healthcare or claim POST requests were made. No production activation or
deployment occurred.

## BIL-UAT1R2 / UAT2A2 / UAT3A refreshed status (2026-12-23)

This section supersedes the earlier same-day snapshot of CI run `51338297312`; that snapshot was
taken while most jobs were still queued. The authorized checkout remained the primary repository,
on `task/bil-uat1f2-continuation-20261222`, starting at
`cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`. PR #1415 still points at that published SHA and
remains open, Ready for Review, based on `task/bil-uat1e2-qualification-20261221` at
`74e6cbc8a5fc053a93ff701781f5379ce9f50a40`. The six pre-existing stashes were unchanged. The
scoped source and evidence changes are committed locally in this continuation; they have not been
published to PR #1415 because the full architecture gate still has the unresolved dependency
advisory described below.

The historical `BIL_UAT1_CUSTOMER_JOURNEY_QUALIFIED` disposition remains valid for the exact
application source `6f1709bffde410a2edea94f810e483ce69474752`. The customer journey was not rerun on
this continuation source because the retained UAT1D fixture had advanced beyond the fixture clock
required for route provisioning. It must not be represented as a fresh full-journey pass for the
newer source.

### Track A — integration and CI

The current branch ancestry confirms that #1409 (`3218a409…`), #1406
(`f1a56cb9…`), and #1407 (`8089b9f0…`) are ancestors of the UAT1E2 base; #1415 descends from that
base. The Billing stack therefore preserves those patches without copying their commits. #1406 and
#1407 remain separate main-targeting PRs and still require their requested owner review. #1409
remains Draft because the qualified #1415 application source is not integrated into an approved
main-targeting candidate. No PR was merged, retargeted, closed, or self-approved.

The migration chains still conflict at ordinal 1626:

- Billing: `1626_m23_offline_uat_claimmd_route_provenance.sql`.
- Stedi: `1626_m23_s2q_disposable_stedi_test_role.sql`.

`main` ends at 1624; the UAT1E2, #1415 and Stedi branches continue independently through 1625,
1636 and 1634 respectively. Published migrations were not rewritten or renumbered. New additive
Billing migrations 1637–1639 are forward-only. Their local SHA-256 values are recorded in the
UAT2A readiness report. There is no evidence here that these branch-only migrations have been
applied or deployed to a protected environment.

Run [51338297312](https://github.com/Engrace-Hospice/chartwarden/actions/runs/51338297312) targets
the older #1415 SHA `e73d04899680b5b0fd2bcb467366158813a690f4`, not the current published head or
this continuation. At the refreshed check, it had failures in `build-and-verify`, Critical-workflow
E2E, SECURITY DEFINER search-path, FK-index coverage, Lifecycle G009 (M11, unrelated), and
Lifecycle G026 (M23 Claim.MD response suites); additional jobs remained queued or in progress. It
is not a completed CI pass. The two RLS failures and G026 response fixture failure have focused
local corrections and disposable PostgreSQL evidence below. This does not convert the old run into
a pass. The full-stack E2E job did not provide a completed customer journey result.

The latest GitHub API refresh still reports the workflow run itself as `queued`: 139 jobs were
completed, 2 were in progress, and 21 were queued. Six completed jobs had failed: `build-and-verify`
at `Architecture fitness gates (arch:fitness)`, `Critical-workflow E2E + accessibility`, SECURITY
DEFINER search-path RLS, FK-index RLS, Lifecycle G009 (M11), and Lifecycle G026 (M23 Claim.MD
response suites). GitHub returned no failed-job logs while the workflow remained in progress, so
the exact runner stderr for the full-stack browser, M11, and remaining failed jobs is unavailable;
no cause is guessed. The local PostgreSQL reproduction isolated the concrete M23 inbox test issue
to its fixture digest and verified the updated test; it does not establish what happened in the
older CI browser workflow.

This continuation adds owner-reader composition for M23's billing patient selector rather than
direct M23 joins to M5/M6 records, plus bounded M6 admission paging and M5 coverage projection.
It corrects the Claim.MD response-inbox test's stale artifact digest and adds forward migrations
for M23/M40 audit-trigger search paths and the missing M40 canonical-physician FK index. The actual
final-source UAT1D image build/start succeeded; `verify-domain` read the existing fictional domain
facts through its supported checks. The account/route verification then refused because the
retained runtime did not contain the exact synthetic account binding. `seed-transport` refused to
re-provision because the runtime's pinned fixture clock was no longer fresh. No runtime data was
reset and no direct database mutation was used to bypass that refusal. A fresh task-owned runtime
or a separately authorized reset is required for full current-source browser requalification.

The local disposable PostgreSQL runs passed: SECURITY DEFINER search-path 4/4; FK index coverage
4/4; M23 clearinghouse attempts 22/22; Claim.MD webhook 89 passed / 1 skipped; Claim.MD response
inbox 5/5 after the digest correction; EDI profile 15/15; and clearinghouse submission 19/19.
Together, G026's directly affected suites passed 150 tests with one existing skip. These are local
focused results, not evidence that CI run 513382 passed.

Issue #1418 remains open. Its exact fixture mismatch is reproduced in its issue text; the
owner-contract correction is separately reviewable in Draft PR #1419 at
`2ea603d2311393f3197cf80f0414ccd0063bc2c1`. That PR annotates the WardenLens fixture with the
generated M22 workspace API response type and uses immutable response replacement for updates. It
is not integrated or approved, so #1418 is not closed and its result is not silently folded into
the Billing branch.

The repository audit still fails its dependency-exception gate: BullMQ 5.81.6 pins vulnerable
`cron-parser` 4.9.0 and calls its v4 `parseExpression` API. The patched `cron-parser` 5.10.7 no
longer exports that API; the current BullMQ 6.9.1 moves to it but its application-facing queue
changes are not a narrow drop-in correction. No override, audit exception, or broad BullMQ upgrade
was committed. The dependency owner must plan and qualify the compatible upgrade before the full
architecture gate can pass.

### Track B — genuine Claim.MD Test account

The account-specific genuine observations dated 2026-11-04/05 remain historical evidence only.
They record 837I, 81A/NOE and 81B/NOTR behavior for that historical test setup; public generic 837I
support does not establish current account ownership, current credentials, provider enrollment, or
current route state. No current vendor key was read, no unrelated personal credential store was
searched, and no Claim.MD request was made. The current process exposed no Claim.MD or Stedi
credential variable names. The retained UAT1D transport resolver's exact-account refusal is local
offline state, not proof about the historical genuine account.

The exact missing customer/vendor inputs and official-contract matrix remain in
[BIL_UAT2A_CLAIMMD_TEST_READINESS.md](BIL_UAT2A_CLAIMMD_TEST_READINESS.md). In brief, the owner
must supply current account ownership/mode, a secure Test-only credential reference, approved
synthetic identifiers, institutional payer/provider/submitter route and enrollment facts, and
current hospice notice/status/ERA behavior. Genuine Test preflight remains unprovisioned and
dispatch-disabled. No external test campaign is ready for authorization.

### Track C — customer sandbox

The local UAT1D Compose runtime remains an engineering-only environment. No customer hostname,
external ingress, invitation, remote access, or hosted sandbox was created or verified. A separate
offline demo does not depend on genuine Claim.MD qualification, but requires release-owner approval
and dedicated infrastructure for TLS/authenticated invitation-only access, isolated PostgreSQL,
Redis and protected storage, independent keys, no application egress, monitoring/audit retention,
backup/restore, support ownership, and scenario reset/additional-fictional-admission workflows.
There was no deployment. PR #1409 remains Draft.

### Latest verification and disposition

- `NODE_OPTIONS=--max-old-space-size=8192 bun run typecheck`: passed. This ran the repository
  build, all TypeScript project batches, all nine test typecheck shards, and the DOM test shard.
- Focused Billing/live PostgreSQL suites: passed 150 cases with one existing skip as detailed above.
- `bunx biome check` on 17 changed TypeScript files: passed with zero errors and 27 warning-only
  diagnostics (mostly existing composition-file import warnings and pre-existing suggestions).
- `bun run arch:migration-numbering` and `bun run arch:migration-compat`: passed.
- Full `bun run arch:fitness`: 55 of 57 gates passed. `arch:docling-lock` initially could not find
  `uv` on PATH; after installing pinned task-local `uv 0.9.10`, the isolated Docling gate passed.
  The only remaining red gate is `arch:audit-exceptions` for GHSA-r9w7-75q6-r884 through
  `bullmq@5.81.6 → cron-parser@4.9.0`. No exception or incompatible override was added.
- `bun run harness:phi-scan`: passed, 14,372 files clean. `bun run harness:phi-scan --staged`
  passed with 32 changed files clean; `gitleaks protect --staged --no-banner --redact` found no
  leaks; `git diff --cached --check` passed.
- The full repository Vitest suite was not run after the pre-PR architecture gate remained red;
  the directly affected Billing and disposable PostgreSQL suites were run instead.

At the time this earlier 2026-12-23 snapshot was written, no current-source full browser journey
or final-head GitHub CI pass was claimed and workflow 51338297312 was still queued. It later
completed with failures on older source `e73d048…`; neither result qualifies the then-current
continuation.

This continuation includes local implementation commit
`435e3cf24407135cb71eb84a85fa3a94c4f7f15a` and documentation refresh commit
`dd8e686e04bc8a1f207fa22a84968d009d33067b`, both based on
`cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`. Neither is published. PR #1415 remains open,
Ready for Review, at published head `cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`, with no check
rollup and no submitted requested review. No remote branch, PR description, issue, review, or merge
state was changed.

Track A remains `BIL_UAT1R_INTEGRATION_PARTIAL`; Track B remains
`BIL_UAT2A_TEST_READINESS_PARTIAL`; Track C remains `BIL_UAT3A_CUSTOMER_SANDBOX_PARTIAL`. The
historical offline journey remains qualified only for its exact recorded source. Genuine vendor
requests: 0. Genuine healthcare requests: 0. Genuine claim POSTs: 0.

## SEC-Q1 / BIL-UAT1R3 current-source requalification (2026-12-23)

This continuation starts from the protected Billing checkout at `ed66494bd5d587d7299e0bae0b03ad80852dba2b` with its four unpublished Billing commits retained. The SEC-Q1 candidate is `a49f2e918e7c37193cef1158df9bcce3521f4b56`, based on main `747ef4075d51893c2d4d96c037be6b397eeaf39f`. The local integration candidate merged that security commit and the preserved Billing corrections onto current main at `14cf50ecaf7f9b31f73b1eb85b1c1e20c9ad8d44`. The post-merge current-source fixes in this continuation make the validated runtime-instance identity available to child proxy processes and pass the existing foundation-site reader to the offline transport fixture capability. They do not alter application submission or production authorization. The final commit SHA is recorded with the published source state when available.

### SEC-Q1 — queue remediation

After approval to migrate the full recurring-job surface, the candidate uses BullMQ `6.9.1` from the existing `6.x` major line, with `cron-parser 5.10.7`; the vulnerable BullMQ `5.81.6 → cron-parser 4.9.0` graph is removed. User-supplied M33 cron input is bounded at 128 characters before parser use. Recurring producers use Job Schedulers; v5 repeat APIs were removed from the shared scheduler and affected M10, M36, and M41 jobs. The v5-to-v6 bridge runbook requires repeatable metadata migration and verification on each Redis before starting v6, because v6 rejects legacy metadata. No protected Redis was used or modified.

The SEC candidate passed the dependency advisory gate, all 57 architecture gates, repository typecheck, 55 focused queue/owner tests, M36 live Valkey scheduling (3 passed, 24 excluded by suite scope), migration checks, tenancy/compliance gates, changed-file Biome, PHI scan, Gitleaks, and diff checks. The repository-wide Vitest run was interrupted after approximately one hour while executing unrelated suites; it is not a pass. Existing v5 persisted-job compatibility and deployment bridge/rollback constraints are documented. The dependency remains a major-version rollout requiring owner review before release. SEC source is not yet published pending the repository compliance-evidence approval and required human review.

### Fresh current-source Billing runtime and customer journey

The prior task-owned runtime `chartwarden-bil-uat1d-43eef7eb` was kept intact after its independent NOE/READY qualification. It began with a claimless fixture, completed the real multi-actor domain preparation, then the standalone `qualify-noe-claim` command created a READY claim. A subsequent attempt to run the full customer qualifier on that already-used fixture was correctly refused by the browser's clean-scenario precondition before submission. The runbook now distinguishes the standalone NOE-plus-claim command from the full customer qualifier: a complete journey must start claimless because `qualify-customer-journey` performs the NOE-only prerequisite internally.

For the complete current-source browser run, a second task-owned runtime was created from scratch with Compose project `chartwarden-bil-uat1d-ee58b792`, database `chartwarden_biluat1c_ee58b792`, unique Redis/storage identities, and private state under the instance-specific directory. The application build used the pinned Bun 1.3.5 image and frozen lockfile successfully. An earlier build attempt in the first fresh instance saw a transient `IntegrityCheckFailed` extracting `js-yaml`; an unchanged retry with the same pinned Bun version and frozen lockfile succeeded. Integrity verification and TLS were not disabled, and the lockfile was not regenerated. Both runtimes retained internal networks, denied the reserved TEST-NET egress probe, used a NOBYPASSRLS `chartwarden_app`, and reported `dispatchEnabled: false`.

The clean second runtime executed the committed launcher sequence: `up --rebuild`, `seed`, `seed-domain` with reference date 2026-10-01, `seed-transport`, `complete-domain`, and then `qualify-customer-journey` directly. The authenticated M6/M7 fixture journey passed with distinct fictional intake, hospice physician, RN, director-of-nursing, and billing sessions; the billing actor had no clinical signing role. The admission was active, the initial 90-day benefit period was active, CTI/election actions used their M6 routes, and the M7 plan had separate authenticated RN and physician signatures. Synthetic M40 evidence was valid only for the fictional fixture dates and refused production/out-of-date contexts. Coverage, diagnosis, 28 RHC service days, rate and sequestration facts were consumed through the real M23 calculation/validation path.

`qualify-customer-journey` passed the actual Billing browser flow and fresh-session read-back after API/worker restart. The sanitized output correlated claim version 2, successful `all_pass` validation, READY, the protected 837I digest, submission identity, dispatched outbox status, and worker correlation. It observed exactly one intercepted institutional upload and one intercepted operational NOE request; two synthetic acknowledgment records and protected receipt observations persisted. The claim was for 2026-10-01 through 2026-10-28 and submitted on isolated operation date 2026-10-29. A separate fresh authenticated browser session reopened the same submission history after restart. Exactly one institutional upload was observed in this run; the browser journey did not itself retry after dispatch, so replay safety is supported by the separately focused submission/idempotency regression coverage, not inferred from this single-send observation. These are local intercepted contract results, not genuine Claim.MD acceptance, payer adjudication, or payment.

Final runtime verification confirmed API, web, worker, Redis, migrations, protected RustFS storage, M2 session-created event dispatch, M35 pseudonym key availability, and task-owned egress containment. `verify-transport` separately passed with the actual Claim.MD adapter: one read-only eligibility call reached the internal interceptor; external URL and redirect selection, production runtime, and mismatched account/route were refused. Offline account and route remain explicitly synthetic with no BAA or vendor verification. The correction to the UAT fixture's runtime capability reader was necessary because the fixture had omitted the production composition's `buildFoundationSiteReader()` port; the actual server composition already supplied that owner port. No production account resolver predicate was weakened.

### Checks, integration, and remaining boundaries

The exact integrated candidate includes four unpublished Billing corrections and the local SEC-Q1 candidate; they remain preserved. Focused SEC gates passed as listed above. Full customer journey passed in the fresh current-source runtime, including the browser workflow, canonical outbox/worker, internal HTTP adapter, protected response persistence, and fresh-session history. The first attempted full journey was not counted as a pass because the previous standalone NOE-plus-claim run had made the fixture non-empty. The repository-wide Vitest run remains interrupted. Workflow `51338297312` has now completed with failure on older source `e73d048…`; it is not an applicable pass for this candidate. No final-head GitHub CI run is claimed.

The source changes have not been pushed or merged. Human owner review remains required for the BullMQ major-version candidate and Billing dependency stack. The compliance review also found that CW-AC-17's control text incorrectly excluded offline 837I; its transaction scope and evidence references are corrected in the local candidate, its status remains partial, and code-owner review of `/compliance/` is still required before integration. No protected branch, issue lifecycle, PR review, or release state was changed. PR #1415 and #1409 are not marked merged by this local consolidation. Stedi, genuine Claim.MD account verification, vendor agreements/enrollment, and customer-hosted sandbox delivery remain separate. No vendor or healthcare request, genuine claim POST, or deployment occurred.

Dispositions remain independent: the historical UAT1 qualification is preserved for its exact original SHA; the new current-source offline Billing journey now has local executable evidence but is not yet an approved/CI-qualified integration; SEC-Q1 has a locally passing supported dependency/security candidate but still needs owner review and publication; genuine Claim.MD Test readiness and customer sandbox availability remain unqualified.

### 2026-12-24 final-source rerun

After the M23 worker settlement-order correction, the complete qualification was repeated on the
current integration working tree in a third fresh task-owned runtime. Its Compose project was
`chartwarden-bil-uat1d-14f214e8`, database `chartwarden_biluat1c_14f214e8`, and task-private state
was under the instance `uat1r3-final-20261223`. The first clinical browser process was interrupted
when the local container service stopped; read-only inspection showed the admission still pending
and no election, CTI, care-plan, or level-of-care rows. The owned runtime was restarted, and the
clinical workflow was rerun to completion. The interrupted attempt is not counted as a pass.

The exact commands used were:

```sh
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 bun run billing:uat1d -- up --rebuild
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-domain
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-transport
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-domain
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-transport
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- qualify-customer-journey
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-final-20261223 CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify
```

`complete-domain` passed its authenticated multi-actor M6/M7 Chromium test (1 passed, 5.1
minutes). The full customer qualifier passed the operational NOE worker test (1 passed), the
institutional claim browser journey (1 passed), and the post-restart fresh-session history test
(1 passed). Its sanitized result correlated claim version 2, validation run, READY, and the
approved outbound digest. The outbox was `dispatched` with worker correlation; exactly one
intercepted NOE upload and exactly one intercepted institutional 837I upload were observed. Two
synthetic acknowledgment records and protected receipt observations were read back. The fresh
authenticated session reopened the same submission history after the API and worker restart.
The final runtime verifier passed: API, web, worker, PostgreSQL, Redis, migrations, protected
RustFS access, M2 session-created outbox handling, M35 pseudonym key, and internal-network egress
containment were all available. `chartwarden_app` remained `NOBYPASSRLS` without staging
capability membership, and dispatch remained disabled.

The M23 `noe` and `notr` workers now settle already-filed or otherwise terminal notice attempts
before checking current transport authorization. A still-queued attempt continues through the
same route and transaction check before rendering or upload. The live M23 suite passed 32 tests
with one existing TODO; the changed Billing payer-preflight DOM suite passed 19 tests. Generic
Chromium E2E discovery lists 125 tests and excludes private Billing UAT fixtures unless the
task-owned launcher supplies its explicit opt-in marker.

Final changed-file Biome passed on six TypeScript files. `bun run harness:phi-scan --all` passed
with 14,381 files clean. The repository Gitleaks tree scan checked about 363 MB and found no
leaks. The earlier full typecheck and all 57 architecture gates passed on this integration
candidate. These local results do not replace the missing final-head GitHub CI run or required
human review. The full `bun run test` command was started but stopped after about nine minutes
without a completion summary; the repository has 3,921 test/spec files, so this broad suite is
recorded as incomplete, not passed. The current-source implementation and test changes are
committed locally as `8e0d4af27`, based on integration candidate `14cf50ecaf7f9b31f73b1eb85b1c1e20c9ad8d44`.
This evidence refresh is a separate documentation commit. Nothing has been pushed. Genuine vendor
requests, healthcare requests, and genuine claim POSTs remain zero.

GitHub state was refreshed on 2026-12-24. PR #1415 is open and Ready for Review at its older
published head `cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`, targets the intermediate UAT1E2 branch,
and has no checks. PR #1409 remains Draft at `3218a4097a1c15d88344dd6e4cde82cf50bf40da`; its
three existing PR-gate checks succeeded on that older head. PR #1406 and #1407 remain open with
their three recorded PR-gate checks successful and no recorded review decision. PR #1419 remains
Draft; its three PR-gate checks passed, while issue #1418 remains open pending integration. PR
#1302 is merged; issue #820 remains open for replay and `fetchClaimStatus` acceptance. PRs #1301
and #1408 remain open Draft Stedi work. No PR, issue, branch, or review state was changed.

The fresh independent review of this current diff found no actionable findings in the BullMQ v6
recurring-job migration, M23 notice-worker ordering, private UAT test opt-in, or offline transport
composition. It confirmed the documented v5 bridge remains required before any v6 Redis rollout.
The compliance reviewer found the CW-AC-17 837I wording mismatch; the local control text now states
that offline institutional 837I requires a persisted READY claim and matching submission evidence,
keeps NOTR refused, and preserves ordinary BAA/enrollment requirements. `arch:compliance` passed
after the correction. CW-AC-17 stays partial and `/compliance/` code-owner review remains pending.
After the control-text correction, the full `bun run arch:fitness` run passed all 57 gates,
including the compliance gate. The independent compliance review confirmed the corrected scope
and reported no remaining material wording issue. CI has not run against this unpublished local
candidate.

## SEC-Q1R / BIL-UAT1R4 closeout (2026-12-24)

### Source and preserved work

The closeout checkout began from integration head `915d72087a8721bd43de823b2d7046e142f7c38e`.
The qualified Billing implementation ancestor is `1cd190859d3715b3462a2cf2e12cf220f95d5f87`,
with application implementation `8e0d4af27cf17d34808407b9a8447cd8b670ba47`; the SEC-Q1 dependency
candidate is `a49f2e918e7c37193cef1158df9bcce3521f4b56`. The final code/test candidate qualified
locally is `606d31e5b74031bb14ff0da747f96ec88a7f6658`. Closeout commits added M23 patient-read
audit attribution and corrected stale test contracts; they did not change production dispatch.

All four previously unpublished Billing commits remain ancestors of the candidate and have a
separate recovery ref: `435e3cf24407135cb71eb84a85fa3a94c4f7f15a`,
`411c199482158fc128f826aa71c12f0623bf69ae`,
`dd8e686e04bc8a1f207fa22a84968d009d33067b`, and
`ed66494bd5d587d7299e0bae0b03ad80852dba2b`. Six stashes remain. No protected branch, unrelated
worktree, retained UAT environment, or deployed resource was reset.

### Closeout changes and local verification

- M23 assembly patient selection now emits persisted `patient.viewed` read audits for each
  disclosed patient, with the patient UUID as `resource_id`. Unit coverage and the PostgreSQL live
  route test verify attribution through the restricted application role.
- Test-only corrections account for the task-overridable loopback PostgreSQL port, avoid loading
  checkout `.env` into a deploy-image contract subprocess, keep the Corepack package-manager probe
  offline, and assert the current M23 notice worker's required submission-attempt and
  transaction-specific refusal contracts. The focused M23 notice suite passed 46/46; the
  Compose-port contract passed 10/10; the object-store contract passed 23/23; the Corepack helper
  passed 28/28; and the deploy environment contract passed 8/8.
- Full `NODE_OPTIONS=--max-old-space-size=8192 bun run typecheck` passed, including all 13 source
  graph batches and all 10 test-typecheck shards. `bun run arch:fitness` passed all 57 gates with
  repository-pinned `uv 0.9.10` available. `bun run audit:deps` found no high-or-above advisory
  against the lockfile. Changed-file Biome, PHI scanning, Gitleaks and diff checks passed.
- Full `bun run test` completed sequentially with `--shard=N/16 --maxWorkers=2`. Across 3,884
  test files, 67,695 tests passed, 10,680 were skipped by existing suite conditions, and 16 were
  TODOs; no test failed. The initial run found stale assertions in the Compose port contract and
  M23 notice pre-run tests. Those test-only defects were corrected, focused tests passed, and the
  affected full shards were rerun successfully. Shard 10's prior `.env` leakage and shard 8's
  Corepack network attempt were also corrected and their reruns passed.

### Fresh current-source runtime replay

To qualify the read-audit application change against the complete customer workflow, the committed
`billing:uat1d` launcher created a new runtime under instance `uat1r4-closeout-20261224`, Compose
project `chartwarden-bil-uat1d-592c3f28`, and disposable database
`chartwarden_biluat1c_592c3f28`. The retained `chartwarden-bil-uat1d-14f214e8` runtime was left
running and untouched. The new runtime built from final source with pinned Bun 1.3.5 and the frozen
lockfile, applied migrations, and passed startup checks. The final verifier confirmed application
role NOBYPASSRLS, no staging capability membership, platform identity separation, task-local
M34/M35 keys, API/web/worker readiness, protected RustFS write/read and anonymous refusal, and
internal network egress denial. No genuine Claim.MD credential was loaded.

The launcher seeded the fictional Juniper Valley tenant and domain facts, provisioned a
`claimmd/test/draft/synthetic_uat` account and synthetic route, completed the authenticated M6/M7
clinical workflow with separate intake, hospice physician and RN users, and ran
`qualify-customer-journey`. Normal M23 validation reached READY; the browser confirmed the
server-resolved Claim.MD Test route, reviewed and confirmed the institutional claim, and the
canonical outbox relay and BullMQ worker completed one intercepted 837I upload. The operational
NOE worker path completed one intercepted NOE upload and the supported synthetic acknowledgment
pipeline persisted two acknowledgment records. Protected receipt/artifact observations and
submission history were read back after API/worker restart in a fresh authenticated session.

The persisted claim had 28 Routine Home Care service days (2026-10-01 through 2026-10-28), with an
isolated operation date of 2026-10-29. The normal M23 calculator read a per diem of 23,633 cents
and gross 661,724 cents; its 2% sequestration policy calculated a 13,234-cent reduction and
648,490-cent net. The outbox status was `dispatched`, with worker correlation present. The approved
outbound artifact digest was
`badb06594c386096eb5fe4dc8b7421b6b59f300a0768ebf8a314ee72ed27f934`. Sanitized evidence showed
one intercepted eligibility check, one operational NOE upload, one institutional 837I upload, two
persisted acknowledgment records and two protected receipt observations. These are local synthetic
contract observations only, not Claim.MD or payer acceptance.

The new runtime's containers, network, volumes and private runtime credentials were removed with
the launcher's identity-checked `down --purge`. A post-cleanup check confirmed that project was
gone while the retained UAT1G project remained running. Genuine vendor requests, healthcare
requests and genuine claim POSTs remain zero; `dispatchEnabled` remained false.

### Migration sequence and CI boundary

Current `origin/main` contains migrations through 1624. The Billing candidate adds the shared M40
migration 1625, Claim.MD offline-route migration 1626, and M23/M40 migrations 1635–1639. The Stedi
integration branch also contains 1625 plus a different migration 1626 and Stedi migrations
1627–1634. Both branches have applied their migrations only in disposable qualification
databases; the new task-owned Billing database was removed after qualification. Their PRs are
unmerged, so none of these changes is in current main. No protected database or deployed migration
history was queried or modified.

The Billing-first integration path preserves its migration history. If Billing lands first, Stedi
must be separately owner-reviewed and its branch-only 1626 and 1627–1634 migrations must be
renumbered after 1639 before the stacks are combined; no applied migration is to be rewritten.
This is a future Stedi integration prerequisite, not a blocker to the independently reviewed
Claim.MD-first candidate.

CI run `51338297312` completed with failures on older source
`e73d04899680b5b0fd2bcb467366158813a690f4`. Newly available logs showed:

- Architecture fitness failed; the current source now passes all 57 local gates, though that does
  not replace current remote CI.
- The older browser job failed with `task-owned Billing UAT domain identity is unavailable`. The
  current CI sets `CHARTWARDEN_E2E_BILLING_UAT=0` so generic CI does not require the private UAT
  fixture. The current manual run still failed earlier at Chromium launch, before exercising that
  correction.
- The SECURITY DEFINER suite asserted that migration 1486's function path did not meet its
  expected safe search-path order. The FK-index suite found one uncovered foreign key; the
  assertion output did not identify the table. Current CI has not completed those live gates.
- G009 failed an assertion expecting one fulfilled operation but observed two.
- G026 failed with `CLAIMMD_EVIDENCE_PAYLOAD_DIGEST_CONFLICT`. Commit `435e3cf` updated the
  response-inbox live fixture to bind the actual outbound artifact bytes to their SHA-256 digest;
  current live CI remains pending.
- G091 expected the older generic `M23_NOTICE_DISPATCH_NOT_AUTHORIZED` error but received a
  transaction-specific clearinghouse refusal. Commit `606d31e` updated these stale test
  expectations and its focused M23 notice suite passed 46/46.

No additional root cause is inferred from those job-level assertions. Current remote CI run
`51581911162` has a separately observed Chromium-launch failure before its application tests and
remains incomplete. See the publication refresh below.

### PR and issue lifecycle

At the prepublication refresh on 2026-12-24, #1409 was Draft at old head
`3218a4097a1c15d88344dd6e4cde82cf50bf40da`; #1415 was Ready for Review at
`cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a`, stacked on UAT1E2, with no check rollup. The candidate
contains the #1415 head as an ancestor, so qualified source can be fast-forwarded into existing
#1409. #1406 and #1407 remain open with PR-gate checks green and requested owner review pending;
their code is not represented as approved. #1419 is independently Ready for Review with its three
existing PR-gate checks green; issue #1418 remains open until its fix is integrated. #1302 is
merged; issue #820 remains open for replay and `fetchClaimStatus`. Stedi #1301/#1408 remain
separate. No issue was closed based only on local code.

Local current-source application qualification is preserved. Repository integration remains
pending published-head CI and owner/code-owner decisions for BullMQ v6, M40, M23/NOE, migrations
and `/compliance/` CW-AC-17. Genuine Claim.MD Test readiness remains partial for missing current
vendor-account/route evidence and explicit campaign authorization. No hosted customer sandbox was
deployed; customer availability and production readiness are not claimed.

### Independent review findings

The focused code review found no issue in the new M23 patient-read audit attribution and confirmed
the BullMQ Job Scheduler migration uses the documented v5-to-v6 metadata bridge. It did identify a
P2 performance concern in `read-service-drizzle.ts`: `listAssemblyPatients` scans every page of
active admissions before returning the alphabetically first, capped result set. This behavior is
Billing-candidate-only (introduced in the earlier UAT1 implementation and subsequently revised by
the preserved Billing continuation); `origin/main` has no such route. M6 currently pages active
admissions by UUID, while M5 accepts only supplied patient-ID batches; neither owner contract
supports a bounded search that preserves the current global alphabetical and substring-search
semantics. A scan cap would hide eligible matches. The narrow follow-up is a composed owner-supported
keyset search over active-admission/coverage-eligible patients with a response cursor, or a
deliberate bounded admission-order UX change. This finding does not invalidate the one-patient
qualification scenario and was not changed in this closeout.

The independent compliance review found no material issue in the M23 audit evidence or CW-AC-17
wording. It confirmed that the control remains explicitly partial and that synthetic route and
acknowledgment observations are not described as genuine vendor evidence.

### Publication refresh

The candidate was pushed normally to existing branch `feat/billing-test-journey-20261221` at
`7318612c1d80c0a3a8dcd62cbdf320f414bb716d`; no force-push or merge occurred. Existing PR #1409
was updated with this evidence and reviewer `fabwebdev` was requested. It remains Draft while
current-head verification is incomplete. Its PR-gate Secret and PHI scan, Compliance gates, and
Repo-wide lint passed on this head (run `51581505026`). The PR image/deploy-path run
`51581505036` completed 5/5 jobs successfully, including deploy dry-run, Docling pytest, and
ClamAV, Postgres, and Docling image scans.

The full manual `ci.yml` run `51581911162` was started on the published code candidate. At the
2026-12-24 12:16 UTC status refresh it had 28 of 162 jobs completed, 4 running, 130 queued, and
one failed job. `Critical-workflow E2E + accessibility` failed at step `Verify Chromium can
launch`. GitHub does not expose that job's logs until the entire workflow completes, so the cause
is not inferred; the fresh local browser journey passed, but that does not explain the runner
failure. This is incomplete and failed CI, not a pass. The run targets application/test source at
`7318612c1d80c0a3a8dcd62cbdf320f414bb716d`; later report changes are documentation-only.

The standalone queue security candidate was pushed as
`task/sec-q1-queue-security-20261223` at `3b35dffad33184b367f5e6496aa8958c52b860c6` and opened as
PR #1433 against `main`. Its Secret and PHI scan, Compliance gates, and Repo-wide lint passed in
run `51581844708`; reviewer `fabwebdev` was requested. The same security commits are shared by
ancestry with #1409; no duplicate implementation patch was created.

PR #1415 was closed as superseded after verifying its head
`cb440b8a3b890b5c6ac3a7b28efed353ca7ed64a` is an ancestor of #1409. Its source remains in the
open main-targeting candidate. #1406 and #1407 remain open for their pending owner reviews; no
approval or merge is claimed. #1419 remains separately open for review, #1418 remains open pending
integration, #820 remains open for acknowledgment replay and `fetchClaimStatus`, and the Stedi PRs
remain separate. Issues #727 (Stedi written answers/test), #1075 (EOCCO billing), #1238 (outbound
keep-alive duplicate-send wire coverage), #1143 (CW-AC-17 agreement validity), #1145 (clearinghouse
least privilege), and #1146 (genuine webhook evidence) remain open; this offline journey does not
satisfy their independent acceptance criteria.

The push also reported one existing open Moderate Dependabot alert (#34) for Pillow in
`services/docling-worker/uv.lock`; it is unchanged by these Billing/queue branches. The local
lockfile audit found no high-or-above advisory, and the current Docling image scan passed.
