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
| Confirm the configured Test route | Claim editor preparation section | Shows the server-resolved vendor and Test/Production mode when the protected 837I preview renders. A Test route is described as clearinghouse Test processing, not Medicare adjudication or payment. No route-switch control was added. |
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

- `GET /api/v1/billing/claims/:id/preparation` remains a read-only projection. Vendor and mode come from the server-rendered route context; customer request fields cannot select a clearinghouse.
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

The claim review still cannot show a vendor transaction ID because no such field exists in the submission read contract. Route vendor/mode is projected when the 837I preview renders; when rendering is blocked the read projection does not currently identify mode, so the UI should continue to show a blocker rather than guess.

Next smallest step: provision a task-owned disposable PostgreSQL/Redis application fixture from the supported synthetic domain setup and run a focused browser/API test through the existing Claim.MD outbox/worker, keeping all vendor HTTP intercepted. Only after that passes should the external account/route and operator prerequisites be addressed separately.

## Final publication record

- Implementation branch head at PR creation: `e9054c5530da5073745c3f9beb4e156ea6981836` (published normally; the PR-only evidence update follows this commit).
- PR #1409: [Draft](https://github.com/Engrace-Hospice/chartwarden/pull/1409), targets `main`.
- The PR remains Draft because the disposable PostgreSQL-backed browser/API/outbox/worker journey is unqualified.
- Genuine vendor requests and claim POSTs: **0**.
