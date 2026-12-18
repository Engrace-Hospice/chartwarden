# STEDI-S2R Claim Readiness and Synthetic Fixture Prerequisites

**Date:** 2026-12-18
**Disposition:** `STEDI_S2R_PARTIAL`
**Branch:** `feat/billing-stedi-test-qualification`
**Starting HEAD:** `259530a1478b29ec96fc2678912cad18db097b94`
**External healthcare/vendor requests and claim POSTs:** 0

## Scope and previous blocker

S2 did not start its disposable PostgreSQL/BullMQ campaign. The default M23 billing rules require a current successful validation, accepted NOE evidence when applicable, and physician credentials confirmed across the full service period. The S2 record correctly left the claim unqualified rather than force-setting `READY`, treating a test acknowledgment as a Medicare acceptance, or substituting an unverified physician result.

This lot corrects the Stedi-only new-submission readiness guard. It does not create license evidence, NOE evidence, claim fixtures, migrations, or live worker qualification.

## Part A — Stedi claim readiness enforcement

### Correction

`authorizeSyntheticClaimSimulation` now applies the additional guard only to `stedi_test`:

- The claim row is locked while the authorization and controlled artifact are prepared.
- The claim must be in database state `READY`.
- `latest_validation_run_id` must point to the most recent persisted run for that same organization and claim.
- The run must be complete and have outcome `all_pass` or `ready_for_submission`.
- The persisted failure-row count must match the run summary.
- Every error-severity finding must have a recorded override; missing, stale, unsuccessful, incomplete, or unresolved evidence refuses authorization.

The Stedi worker repeats these checks for a fresh pending submission when reading the authorization and again under a transaction that locks the current claim immediately before reserving dispatch. It requires the authorized claim version to equal the current claim version before a new POST. Ambiguous/sending attempts and reconciliation-only work stay bound to the original authorization, submission, and immutable artifact, but do not require the current claim to remain READY and cannot POST again.

The pre-existing later-report reconciliation path retains its `VALIDATING` / `READY` / `SUBMITTED` allowance and remains separate from a new submission. Replay, reconciliation-only, `sending`, and `in_doubt` states cannot call the outbound Stedi POST. The fake and Claim.MD test authorization paths retain their previous state contract.

Implementation: `services/stedi-claim-readiness.ts`, `services/synthetic-claim-transport.ts`, and `jobs/stedi-test-claim-worker.ts`.

The CW-AC-57 evidence row now references the readiness implementation and focused policy tests. Its existing `partial` status and review date are unchanged; no compliance status was promoted. The run check confirms the claim's latest pointer and matching organization/claim, successful outcome, completion, and complete failure-result set; the validation-run schema does not contain a claim-version column, so version binding is provided separately by the durable grant and artifact.

### Focused tests

Added pure policy tests for READY success, nonblocking findings, overridden findings, `VALIDATING` and other state refusal, missing/stale/wrong-scope validation runs, incomplete or failed run evidence, unresolved blocking findings, stale authorization version, replay, ambiguous send, and reconciliation-only behavior. The M23 clinical-participant adapter regression also asserts that an active M40/NPPES status does not imply an unexpired license.

No PostgreSQL transaction, BullMQ delivery, live transport, or Stedi-specific authorization integration test was run in S2R.

## Part B — M40 physician-license evidence decision

No M40 license-verification implementation was added. The authoritative current contracts do not support the required service-period conclusion:

- Canonical `external_physician.license_states` is NPPES-sourced state membership, not a license validity record.
- Tenant-scoped `mdm_license_record` stores organization, entity kind, canonical ID, licensing state, `expires_on`, `entered_by`, and `updated_at`. It has RLS and a write-audit trigger, but no validity start date, explicit verification status, evidence source/reference, or verified-at fact. Its current `/mdm/license/manual` contract accepts only a state and expiration date.
- The M23 clinical-participant adapter receives physician identity/NPI and active status but no date-bounded license evidence. It therefore continues to return `licenseUnexpiredOnServiceDates: false`.

An expiration date alone cannot prove the license covered the beginning of a historical service period. An NPPES-active value or state abbreviation is not state-board verification. No hardcoded pass, permissive resolver, or fictional verified record was added.

**Required follow-up decision:** M40 ownership must define a tenant-scoped, audited license evidence contract with explicit physician identity, jurisdiction, validity start/end, verification status, source/provenance, and reviewer/verification time. Any state-board adapters remain independently scoped. Synthetic fixture records need a distinct synthetic provenance that cannot be promoted to real verified evidence. Because this changes shared M40 ownership and storage contracts, implement it in a separate, reviewable M40 change before S2Q consumes it.

## Part C — NOE simulation boundary

The current NOE machine reaches `ack_accepted` only through the normal sequence: submitted, clearinghouse-stage 999 accepted, then payer-stage 277CA accepted. `applyNoticeAck` rejects a clearinghouse-stage answer that is not a 999. The DDE acceptance path records explicit `dde_manual` / `dde_provider` date sources and represents operator-recorded payer evidence; it is not a synthetic acknowledgment contract.

There is no dedicated simulated-ack provenance on `noe_record` or `claim_acknowledgment`. Reusing `ACK_ACCEPTED` with a fabricated MAC date or writing a synthetic acknowledgment URI into the genuine acknowledgment path would make simulated evidence indistinguishable from payer evidence to ordinary billing reads. This lot adds no such row and does not change the `noe_timeliness_5d` rule.

**Required follow-up decision:** define an explicit, immutable synthetic-evidence provenance and a test-only validation boundary. Normal production claim validation, NOE worklists, and downstream acceptance projections must reject or exclude simulated evidence. The permitted fixture path must remain confined to a task-owned disposable database and an in-process test composition unavailable to ordinary application bootstrap. The M23 domain owner must approve whether that requires a distinct simulated NOE status or a provenance-qualified validation context; this is not inferred in S2R.

Existing focused NOE tests continue to cover absent, pending, rejected, accepted, and late accepted evidence. They do not qualify simulated acceptance provenance or production-use refusal, because that provenance contract does not exist yet.

## Part D — S2Q synthetic fixture contract

S2Q must build its fixture only from repository-supported workflows, seeders, or an explicitly approved synthetic builder in a unique disposable database. All identities and clinical facts must be fictional and use the repository synthetic-identifier guidance.

| Fixture area | Required facts and boundary |
|---|---|
| Organization and operator | Fictional organization, provider entity, active billing operator/membership, required role/permission, `chartwarden_app` with `NOBYPASSRLS`, org-scoped writes. |
| Patient and admission | Reserved synthetic patient identity; admission and hospice election with service dates covering the entire intended claim; no copied historical fixture. |
| Coverage and routing | Medicare FFS coverage effective for service dates; synthetic Stedi Test account/route binding and payer identifier; no production route or credential fallback. |
| Clinical service | Effective level-of-care period, billable encounters/services, valid required provider and physician identities, service dates and calculated claim lines. Do not forge signatures or attestations. |
| Physician | M40 canonical identity plus a future M40-approved, jurisdiction-specific, date-bounded verification record. Until that contract exists, this fixture is blocked. |
| NOE | A normal NOE lifecycle backed by genuine evidence, or the future approved simulated provenance boundary. Do not fabricate a payer/MAC acknowledgment. |
| Rates and charges | Effective Medicare per-diem and applicable add-on/sequestration inputs; normal M23 calculation must produce the persisted expected amount and lines. |
| Validation and artifact | Run the frozen default M23 validator; persist `READY` only through normal transitions with the latest successful result and zero unresolved blocking findings; render the complete controlled institutional 837I through the existing loader. |
| Authorization and queue | One-use Test authorization bound to tenant/provider/claim/account/route, current claim version and exact artifact digest; canonical outbox producer, actual BullMQ queue, registered application worker, intercepted transport only. |

The separate test-only runtime composition seam and canonical outbox-to-BullMQ test adaptation remain S2Q work. The fixed historical local Stedi runtime identity remains unchanged by S2R.

## Verification

Offline credential/network isolation used Node 24.22.2, an empty explicit environment, `BUN_OPTIONS=--no-env-file`, an isolated network namespace, a task-scoped temporary HOME, and a workspace bind without the private credential directory. No HTTP request was made, no database or Redis service was started, and the test process had no network egress.

| Check | Result |
|---|---|
| Focused Vitest files: readiness policy, synthetic transport boundary, M23 validation-context port, validation service, clinical-participant adapter, NOE late-timeliness rule | **6 files, 64 passed, 0 failed** |
| Affected backend TypeScript project: `node node_modules/typescript/bin/tsc --build apps/backend/tsconfig.json --pretty false` | **Passed** |
| Changed-file Biome | **Passed after formatting** |
| `git diff --check` | **Passed** |
| PHI scan (`bun scripts/harness/phi-scan.ts --staged`) | **Passed; 9 staged files clean** |
| Gitleaks staged scan | **Passed; no findings** |
| Independent staged-diff review | **Two medium findings fixed**: reconciliation no longer inherits the new-send READY/version gate, and CW-AC-57 no longer overstates validation-run version binding. Fresh post-fix review found no material findings. |
| Architecture documentation check | **Passed; 11 docs, 358 paths, 19 companions, 229 ADR citations; 3 existing warn-only missing `verified-against` stamps** |
| Module documentation check | **Passed; 41 specs/index, 894 ADR citations, 209 links** |
| ADR documentation check | **Passed; 117 ADRs/index, 1,601 citations, 28 links** |
| Global build/typecheck/architecture/lint/full suite | **Not run**, as required for this lot |
| PostgreSQL/BullMQ Stedi campaign | **Not run**; reserved for S2Q |
| Vendor/healthcare requests; claim POSTs | **0; 0** |

## S2Q entry conditions

Before launching the PostgreSQL/BullMQ campaign, establish both domain decisions above and provide their focused tests. Then build the synthetic claim by normal domain workflows, observe its successful authoritative validation and `READY` transition, and run S2Q's six required scenarios through the actual queue and registered worker. The S2R unit tests are policy coverage and do not establish PostgreSQL persistence, BullMQ delivery, or Stedi application-worker qualification.

## Preservation and disposition

The branch started at the published PR head. Protected branch contents, the three original stash identities, protected qualification databases, private credential files, and historical evidence were not modified or accessed. Two additional automatic recovery stashes were created when concurrent workspace activity switched the primary checkout to `develop`; both remain preserved, and the newest was applied with `--index` only to recover this staged S2R patch. No original stash was applied, popped, or deleted. No migrations, Claim.MD behavior, production configuration, live Stedi runtime, or NOE validation rule changed. PR #1301 remains open and Draft; issue #727 remains unchanged.

`STEDI_S2R_PARTIAL` is the accurate disposition: Part A is implemented and focused checks pass; the shared M40 evidence contract and simulated NOE provenance remain material prerequisites for S2Q.

## Publication

Implementation and qualification evidence were committed as `bd0954d0adbacaf5512bcf8e903fcb728e41c715` and pushed normally to the existing PR #1301 branch. PR #1301 was verified open and Draft, based on `c40e8c16f34637b8517b9fc8e10935a73e17a74e`; its description was updated with this S2R disposition. The final report publication update is included in a descendant commit on the same branch.
