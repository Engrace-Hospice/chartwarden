# M24 #1072 L4 — Corrected replacement reconstruction

**Disposition:** Internal reconstruction is implemented for a deliberately narrow R&B-only shape. External replacement completion, financial settlement, and day ownership transfer remain unsupported. Issue #1072 remains open.

## Supported preparation shape

`POST /api/v1/medicaid-claims/:id/replace` now prepares a complete local replacement draft when all of these conditions hold:

- The original is an R&B-only claim with verified organization, provider, patient, admission, Medicaid payer, program assignment, canonical payer classification, arrangement, historical state-plan snapshot, and L1-complete day evidence.
- The original is `PAID`, has both a matching M25 `remittance_paid` history event and a completed outbound submission record, and has no recoupment evidence.
- Its persisted lines and current `rb_day` owner pointers form one internally consistent footprint. Every retained day is still owned by the predecessor.
- The adapter derives the replacement bill type and M24's current local schema supports it (`817`).
- Current authoritative evidence reconstructs the same service-day set as the original. Changes to line attributes or amounts can be reviewed; added or removed dates, incomplete materialization, unrelated ownership, unresolved evidence, and stale snapshots block preparation.
- No uncancelled replacement or void draft already competes for the original.

Technical acknowledgments alone do not establish adjudication. Rejected, denied, pending, uncertain, recouped, Medicare-linked, non-R&B, unsupported-TOB, and ambiguous-lineage scenarios fail closed with typed reasons. The implementation does not infer a paid amount: M24 retains no sufficient payment amount for this preview, so `originalPaidAmountCents` is `null`.

## Reconstruction and ownership

`GET /api/v1/medicaid-claims/:id/replacement-preview` uses the existing M24 write-service construction, M5 transaction-bound coverage reader, M6 admission/LOC readers, M40 payer and classification readers, and the L1 `evaluateRbDayCompleteness` evaluator. A pure planner maps the current eligible `rb_day` snapshots into replacement lines; it does not write claim lines or reservations. The preview is bounded, provider-scoped, audited as a read, and digest-bound to the claim version, source identities, coverage/program facts, state-plan facts, admission/LOC snapshots, arrangement, original lines, and day owners.

Expected dates with a missing or unusable per-diem snapshot are returned as unresolved and block preparation. They are never omitted from a proposal that is labeled complete. Added or removed dates are displayed, but the first supported preparation shape refuses them because no qualified completion rule can safely transfer or release those days.

Preparation takes the predecessor claim lock, then re-reads transaction-bound M5/M6/M40 facts, locks the arrangement and ordered day rows, rebuilds the same plan, and compares its SHA-256 digest with the reviewed preview. A stale version or source digest refuses before insertion. The successor stores the complete reconstructed line set, current historical service-day snapshots, derived TOB, verified program snapshot, predecessor lineage, and append-only initial history. There are no submission attempts, outbox events, queue jobs, external calls, or ownership writes.

The predecessor remains the active financial and R&B owner. Retained and removed days stay pointed to predecessor lines; changed line amounts exist only in the local successor proposal. Added days are currently blocked rather than reserved. The predecessor's state, line ids, amounts, history, and ownership do not change. The UI labels charge differences as proposals, never as a refund, debt, recoupment, or payer adjustment.

## Validation, transmission, revision, and cancellation

Adjustment drafts are not normal claims. Ordinary validation refuses them; UI submit is unavailable; API preflight refuses their submission; and the durable submission worker terminalizes legacy adjustment jobs before adapter or credential resolution. A successful internal reconstruction is therefore reviewable but is not externally ready.

The current operator can cancel a never-submitted local adjustment through the existing abandonment route with provider scope, version, reason, idempotency, and fresh step-up. Cancellation retains the historical adjustment and marks its append-only history; it does not release or alter predecessor days. The lineage reader treats only an adjustment with explicit pre-submission cancellation history and no submission or acknowledgment evidence as inactive for a later local attempt. Other abandoned or externally visible successors continue to block a new competing chain.

When step-up is required, the UI redirects through the existing application step-up route and keeps the typed reason in the scoped, in-memory step-up draft store. On return, it reloads the authoritative preview and requires a new explicit confirmation; it never automatically replays the write. A lost or ambiguous write response is shown as unresolved and requires history review.

## M25 recoupment event minimization

No event-contract change was made. The existing M25 `claim_recouped` payload is also consumed by other legitimate subscribers; removing its amount or patient-linked fields would require a compatible, owner-published minimized projection and event-versioning decision. M24 continues to use only the claim/advice/line correlation and source provenance it needs, and does not persist or log the unneeded payload fields. Track the cross-module minimization decision separately from this reconstruction lot.

## Verification

The focused UI and pure reconstruction tests pass: `bunx vitest run apps/web/src/modules/24-billing-medicaid/claim-editor-replacement.dom.test.tsx apps/backend/__tests__/m24-replacement-reconstruction.test.ts` (8 passed). The DOM coverage checks blocked previews, charge comparison, unknown payment amount, real step-up return, preview refresh after source change, preserved reason, reset confirmation, no automatic write replay, and clearing old claim state on navigation. The pure planner checks reconstructed day snapshots, added/removed day reporting, missing pricing evidence, and conflicting ownership.

The registered live M24 route/service scenario uses synthetic data, the NOBYPASSRLS `chartwarden_app` role, actual M5/M6/M40 dependencies, and independent PostgreSQL connections for competing preparations. It checks non-mutating preview, tenant/provider/permission/step-up refusal, stale digest refusal, reconstructed persisted lines, predecessor history/amount/day-owner preservation, idempotent replay, refusal to fork a persisted replacement through the API, blocked validation/submission, safe cancellation, and one-successor concurrency. The final unfiltered live result is 32 passed and 3 existing qualified-pricing skips; the skip cases require a payer-qualified pricing route and are unrelated to L4's supported local R&B scenario.

Final cumulative checks: `NODE_OPTIONS=--max-old-space-size=8192 bun run typecheck` passed all 13 project batches, 9 test shards, and the DOM shard. `PATH=/tmp/chartwarden-uv-0.9.10:$PATH bun run arch:fitness` passed all 55 gates. Three generated reports were refreshed before the passing run: status matrix, OpenAPI coverage, and inject coverage. `bun run openapi:check` and `bun run client:check` passed. Changed-file `bunx biome check` passed with no errors and 10 advisory warnings in existing M24/OpenAPI code. `bun run harness:phi-scan --all` scanned 14,105 tracked files clean; the three new untracked files were separately scanned clean. `git diff --check` passed.

The final focused combined command `CHARTWARDEN_TEST_DATABASE_URL=<disposable private PostgreSQL URL> bunx vitest run apps/backend/__tests__/m24-claim-line-assembly.live.test.ts apps/backend/__tests__/m24-replacement-reconstruction.test.ts apps/web/src/modules/24-billing-medicaid/claim-editor-replacement.dom.test.tsx apps/backend/__tests__/m24-payer-readiness-write-service.test.ts --reporter=dot` passed 69 tests and skipped 3 existing payer-qualified pricing cases. The disposable PostgreSQL container used the NOBYPASSRLS `chartwarden_app` role. No full `bun run test` rerun was made.

The focused M25-to-M24 remittance consumer regression `CHARTWARDEN_TEST_DATABASE_URL=<disposable private PostgreSQL URL> bun run test:m24:remittance-feedback:live` passed 48/48 against a separate fresh disposable PostgreSQL container, including idempotent recoupment evidence and unchanged M24 claim state.

No schema migration or environment variable was added. No vendor endpoint, production database, `bilch1t`, `bilch2r1`, or external credential was used.

## Remaining qualification and cumulative gates

This lot does not support non-R&B reconstruction, service-day additions/removals, arbitrary line editing, payer-specific adjustment acceptance, replacement/void completion, final ownership transfer, or settlement. The current global M24 electronic-submission refusal remains; the adjustment-specific validation, route, and worker holds are additional guards. Payer contract evidence and an authoritative completion/ownership-transfer contract remain prerequisites before completing the Medicaid adjustment lifecycle.

The L3 full repository `bun run test` result remains red and was not repeated. The current main baseline is still `a1768f229f6b4512874ba94b415337f665653d72`. Four reproducible non-live failures are tracked by [#1312](https://github.com/Engrace-Hospice/chartwarden/issues/1312); its reproduction command is `bun install --frozen-lockfile` followed by `node_modules/.bin/vitest run apps/backend/__tests__/m02-rust-bridge-wiring.test.ts apps/backend/__tests__/note-closure-gate-routes.test.ts apps/backend/__tests__/onboarding-wiring.test.ts scripts/__tests__/check-live-suite-coverage.test.ts`. The issue comment says a fix is already prepared in a local branch; the three route-classification entries still need an owner decision, so L4 makes no changes to them. The separate pnpm/Corepack probes still require a usable pnpm 12.28.0 download/cache or a test-fixture correction; two UI failures were full-run-only and passed isolated reruns, and the 300 ms recorder timeout is separately recorded in #1312 as a load-sensitive flake. This branch's focused M24/UI suites, full typecheck, all 55 architecture gates, OpenAPI/client checks, compliance gate, and PHI scan pass. The full test campaign remains outstanding for the final cumulative checkpoint. No external claim action is authorized.
