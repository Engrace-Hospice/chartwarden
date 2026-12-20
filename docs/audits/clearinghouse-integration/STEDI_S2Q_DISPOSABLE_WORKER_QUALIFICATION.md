# STEDI-S2Q — Disposable PostgreSQL/BullMQ Worker Qualification

**Date:** 2026-12-20
**Disposition:** `STEDI_S2Q_PARTIAL`
**Working branch:** `integration/stedi-s2q-20261219`

The task-owned integration branch started at `fc48f487d97162e84430ee9e65e5499cb5e54333`, after the exact M40 and NOE reviewed heads had been merged. Implementation was committed as `26bfc727d8937398b781ccb57f388bafc6037abb`; the publication/evidence follow-up commits are on the same branch.

## Scope and dependency state

This lot built a synthetic billing fixture and exercised the real M23 validation, transactional outbox, canonical BullMQ queue, registered Stedi worker, intercepted transport, and PostgreSQL response persistence. No genuine Stedi, payer, or other healthcare request was made.

At preflight, Stedi PR #1301 was open and Draft at `c1d28843ec2ef313c768deb90623a4c50bbabba5`; M40 PR #1406 was open and Ready for Review at `f1a56cb9f586fc792ee4a8518f9e136dc7542617`; NOE PR #1407 was open and Ready for Review at `8089b9f0bcc79cff54450e28449c455374080fea`. Both shared PRs still targeted `main` at `c40e8c16f34637b8517b9fc8e10935a73e17a74e`. Their reviewed commits were integrated by normal merge commits on this task-owned branch. The M40 and NOE source histories remain visible and are not represented as merged into `main`.

Implementation commit `26bfc727d8937398b781ccb57f388bafc6037abb` was published to the task-owned integration branch. Draft integration PR [#1408](https://github.com/Engrace-Hospice/chartwarden/pull/1408) was opened against `feat/billing-stedi-test-qualification` at base `c1d28843ec2ef313c768deb90623a4c50bbabba5`, with the implementation commit as its head at creation. No GitHub checks had been reported at the single post-creation snapshot; CI was not polled. PR #1301 remains open and Draft. This evidence report is committed as a follow-up on the same branch.

## Disposable infrastructure and fixture

- PostgreSQL ran in task-owned container `cw-s2q-pgclean-20261219-a91f`, on the internal-only network `cw-s2q-20261219-a91f`, using database `s2q_20261219_a91f`. The test verified PostgreSQL system identifier `7721283394714128421` before fixture writes.
- Redis ran in task-owned container `cw-s2q-redis-20261219-a91f` on that same internal-only network. The suite verified Redis run ID `48bece2091ac049a4351991edf0c1bb522d81dc0` and used isolated DB 9. It rejected the protected historical Redis DB 2.
- The application connected as `chartwarden_app`; the suite verified that role had `NOBYPASSRLS`. A separate task-owned administrator connection performed migration and fixture setup.
- The disposable database received the repository migration history through migration 1626, including M40 migration 1625. The S2Q live-suite role was provisioned only in this disposable database after its identity checks. After the live run, the final 1626 source dropped a redundant `REVOKE` on the new invoker-only boolean helper because the compatibility gate classified it as contracting; the app grant and trigger behavior are unchanged. The exact final migration bytes were not re-applied in a second disposable database.
- The fixture uses generated fictional organization, provider, user, patient, admission, physician, and claim identifiers. No protected historical database, fixture, Redis data, key, or artifact store was used.
- A task-local synthetic key ring encrypted the claim artifact and response. The original rendered 837I digest was checked against the authorized submission artifact digest.

## Readiness evidence

The fixture used M40 PR #1406's date-bounded license contract with explicit `synthetic_test` provenance. The normal M40 provider returned that evidence only through the isolated test reader. The ordinary provider refused the synthetic license as genuine verification.

The isolated NOE provider supplied the deterministic simulated 999 and 277CA acceptance snapshot for the exact fixture organization, provider, admission, election, fixture identity, and test clock. The normal `noe_timeliness_5d` rule remained active and consumed that snapshot. No genuine NOE `ACK_ACCEPTED` row, MAC receipt, payer control number, or genuine payer acceptance was inserted or claimed.

The real M23 claim assembly and validator completed. PostgreSQL read-back showed an `all_pass` validation run with zero blocking findings, the latest validation pointer on that run, and a normal transition to `READY`. No claim state was set directly to `READY` by fixture SQL.

The CTI fixture used the normal M6 domain service to record hospice physician and attending signatures and the service's state transitions; it did not insert signed CTI rows directly. The test did not exercise the route-level RBAC/ABAC checks on the attending-signature endpoint, so signer authorization at the HTTP boundary remains outside this evidence.

## Outbox, BullMQ, worker, and response

The live test created the durable one-use Test authorization and bound the exact claim version, rendered artifact digest, account, route fingerprint, and submission. The authorization service published one `m23.claim.submit_requested` event through the real transaction publisher. The normal outbox dispatcher invoked `buildM23SubmissionRequestConsumer`, which enqueued the canonical `M23_QUEUES.claimSubmit` job using `m23JobId`. `registerM23ClaimSubmissionWorkers` registered the actual worker, and event-based `waitUntilFinished` observed BullMQ delivery.

The worker re-read the claim, authorization, submission, route, and artifact bindings. Exactly one in-process intercepted Stedi Test POST was observed. The interceptor returned a synthetic 200 response, which the worker parsed and persisted. Authorized PostgreSQL read-back showed the submission as `submitted`/`finished`, its reviewed source fingerprint, an accepted clearinghouse-stage acknowledgment, and the protected response body identified as synthetic test evidence.

The same canonical job ID deduplicated. A separately identified replay job completed without another intercepted POST. A job carrying a nonexistent authorization ID failed before transport, and the intercepted POST count remained one. Ordinary worker composition without the explicit isolated runtime binding refused activation.

The live attempt uncovered and corrected a worker defect: `beginDispatch` was receiving a null reviewed-source fingerprint even though the submission had one. The worker now reserves dispatch with the persisted fingerprint and refuses a new outbound attempt when the fingerprint is absent.

## Isolated test-only runtime and migration

Production's historical `bilch2r1` binding remains unchanged. The new in-process composition requires an exact disposable database name, verified task-owned PostgreSQL/Redis identities, fixture-bound claim/provider/route values, and the exact intercepted fetch. No API or queue field can select this authority. Ordinary application bootstrap omits it and remains fail-closed.

Migration `1626_m23_s2q_disposable_stedi_test_role.sql` adds a non-login, non-superuser, non-`BYPASSRLS`, non-inheriting capability role. Migration and production bootstrap do not grant it to `chartwarden_app`; the task-owned live fixture provisions a non-inheriting, non-`SET ROLE` membership only after infrastructure identity verification. The tenancy checker pins the exact migration bytes and permits its worker-only `app.user_id` result guard in that migration only.

## Verification

| Check | Result |
|---|---|
| Disposable end-to-end S2Q live suite | 1 passed, 0 failed, 0 skipped |
| M6 election/CTI live regression suite | 14 passed, 0 failed, 0 skipped |
| Focused Stedi submission/outbox/readiness tests | 55 passed across 4 files |
| Affected backend and billing TypeScript project build (`tsc -b`) | Passed with Node 24 and 5.5 GiB heap; an initial default-heap attempt exited on Node heap exhaustion and was rerun successfully |
| Changed-file Biome | Passed; three existing warnings remain in touched M6/M23 files, with one informational finding in the tenancy checker |
| Migration numbering | Passed: 858 migrations, unique claimed ordinals under the repository's frozen historical-pair rule |
| Migration compatibility | Passed: all 248 declarations from migration 1288 onward valid; migration 1626 is `expand` |
| Tenancy/RLS static check | Passed |
| Queue-name and outbox-binding checks | Passed |
| Live-suite wiring check | Passed; the S2Q live suite is explicitly deferred from shared CI because its task-owned PG/Redis environment is not provided there |
| Compliance-control check | Passed; no compliance-control row changed |
| Scoped PHI scan | Passed: 18 changed files clean |
| `git diff --check` | Passed |

An independent code review found no CRITICAL or HIGH implementation defect. The compliance review found no CRITICAL or HIGH finding and no compliance register drift.

## Remaining qualification gaps

The real database/queue path is demonstrated for one successful authorized dispatch, sequential duplicate/replay suppression, missing-authorization refusal, and ordinary-composition refusal. The live PostgreSQL/BullMQ suite does not yet exercise expired or revoked authorization, tenant/provider/account/route mismatch, stale claim version or artifact digest, concurrent delivery, explicit rejection, ambiguous send followed by redelivery/restart, or reconciliation-only behavior. Some transport ambiguity and authorization behavior has focused unit coverage, but it is not equivalent to those durable worker scenarios.

The fixture invokes the M6 domain service directly for CTI signing and therefore does not prove the route's RBAC/ABAC signer authorization. These are acceptance gaps, not evidence of a demonstrated bypass in production. They prevent claiming the entire required S2Q scenario matrix is qualified.

## Preservation and request count

The M40 and NOE PRs remain independent; Stedi PR #1301 remains open and Draft. This work is isolated on `integration/stedi-s2q-20261219` for a Draft integration PR targeting the Stedi feature branch, with explicit dependencies on #1406 and #1407. The task-owned PostgreSQL and Redis containers, their two private volumes, the internal network, and temporary S2Q logs were removed after verification. No production/deployment branch, protected qualification database, original stash, or unrelated workstream was changed.

External healthcare/vendor request count: **0**. Intercepted Stedi HTTP: **1 POST**, plus replay/refusal attempts with **0 additional POSTs**. Genuine claim POST count: **0**.
