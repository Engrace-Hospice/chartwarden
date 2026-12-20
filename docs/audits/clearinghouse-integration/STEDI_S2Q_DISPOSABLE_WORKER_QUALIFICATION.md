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

The focused independent security/correctness review and compliance/evidence review found no material findings. Reviewers confirmed the route/source fingerprint and locked expiry checks, durable `sending` duplicate handling, disposable migration role boundary, and synthetic-vs-genuine evidence wording. The review recorded the low-severity precision limitation above: the restart check creates fresh Worker instances within one Node process and does not kill/restart the OS process. The CTI route has no step-up prehandler; no step-up coverage is claimed.

An independent code review found no CRITICAL or HIGH implementation defect. The compliance review found no CRITICAL or HIGH finding and no compliance register drift.

## Remaining qualification gaps

The real database/queue path is demonstrated for one successful authorized dispatch, sequential duplicate/replay suppression, missing-authorization refusal, and ordinary-composition refusal. The live PostgreSQL/BullMQ suite does not yet exercise expired or revoked authorization, tenant/provider/account/route mismatch, stale claim version or artifact digest, concurrent delivery, explicit rejection, ambiguous send followed by redelivery/restart, or reconciliation-only behavior. Some transport ambiguity and authorization behavior has focused unit coverage, but it is not equivalent to those durable worker scenarios.

The fixture invokes the M6 domain service directly for CTI signing and therefore does not prove the route's RBAC/ABAC signer authorization. These are acceptance gaps, not evidence of a demonstrated bypass in production. They prevent claiming the entire required S2Q scenario matrix is qualified.

## Preservation and request count

The M40 and NOE PRs remain independent; Stedi PR #1301 remains open and Draft. This work is isolated on `integration/stedi-s2q-20261219` for a Draft integration PR targeting the Stedi feature branch, with explicit dependencies on #1406 and #1407. The task-owned PostgreSQL and Redis containers, their two private volumes, the internal network, and temporary S2Q logs were removed after verification. No production/deployment branch, protected qualification database, original stash, or unrelated workstream was changed.

External healthcare/vendor request count: **0**. Intercepted Stedi HTTP: **1 POST**, plus replay/refusal attempts with **0 additional POSTs**. Genuine claim POST count: **0**.

## S2Q-R — Durable worker failure matrix and final migration qualification

**Date:** 2026-12-20
**Starting branch/HEAD:** `integration/stedi-s2q-20261219` / `ef485828edffd411a7db6e7bdf219fc8280e7a7d`
**PR:** [#1408](https://github.com/Engrace-Hospice/chartwarden/pull/1408), open and Draft, targeting `feat/billing-stedi-test-qualification`
**Dependency state at preflight:** #1406 and #1407 were still open against `main`; their reviewed histories remain integrated through the existing normal merge commits on this branch. No PR was merged or rebased in S2Q-R.

**Disposition: `STEDI_S2QR_WORKER_FULLY_QUALIFIED`.** The required disposable PostgreSQL/BullMQ authorization, mismatch, replay, ambiguity, rejection, reconciliation, and production-refusal scenarios passed against the final migration 1626 source. Redelivery was exercised with newly registered BullMQ Worker instances over persisted PostgreSQL/Redis state; the suite did not terminate and relaunch the operating-system process. This is not genuine Stedi acceptance and does not qualify the online staging runtime or client UI.

This section supersedes the earlier S2Q gap list for the scenarios exercised below. The nominal path was retained. The existing disposable live suite was extended with independent claim/authorization identities and one controlled concurrent-delivery barrier. No new billing engine or fixture framework was introduced.

### Final-source migration 1626

The exact committed `packages/db/migrations/1626_m23_s2q_disposable_stedi_test_role.sql` bytes were applied by the repository migration runner to fresh task-owned PostgreSQL databases. SHA-256 was `6331b08213878ffa6a633697e0bc12562c3b6ed0a1e00f6b90ab04d824c93997`. The final fresh run applied all 858 repository migrations, including 1625 and 1626, and the ledger checksum for 1626 matched that hash. Migration ordinals 1625 and 1626 are unique.

The final database inspection confirmed:

- `chartwarden_app` was `NOBYPASSRLS`; the capability role had no login, superuser, database/role creation, replication, `BYPASSRLS`, or inheritance attributes.
- Migration 1626 created no role membership. The live fixture granted the role only after verifying the task-owned database and Redis identities, with `INHERIT FALSE` and `SET FALSE`; the membership was revoked after the test.
- `m23_s2q_disposable_stedi_context()` is `SECURITY INVOKER` with pinned `search_path=pg_catalog, public, pg_temp`.
- The synthetic authorization, Stedi artifact, and Stedi response triggers are invoker-rights. The existing `fake` and `claimmd_test` branches remain present in the final authorization trigger.
- With a temporary task-only capability membership, renaming the disposable database to a production-like name still made the context helper return false. The database name and membership were then restored/revoked.

No SQL migration was changed in S2Q-R.

### Disposable environment

The final live run used task-owned PostgreSQL 18.6 container `cw-s2qr-pg-20261220-faf3`, database `s2q_20261220_faf3`, on internal-only Docker network `cw-s2qr-20261220-faf3`; its verified PostgreSQL system identifier was `7721309842172751906`. Redis ran in `cw-s2qr-redis-20261220-faf3`, verified run ID `472cb524dc56e048b84aadb42d8e580665f0b6ba`, DB 9. No ports were published. The application worker connected as `chartwarden_app`; the administrator connection was limited to migration and synthetic fixture setup. The test container used Node 24.22.2, had the workspace `.env` masked, had no private credential directory mounted, and ran on an internal-only network. The synthetic transport was injected in-process; no vendor credential was loaded.

The final PostgreSQL containers, Redis container, and network were removed after evidence collection. Earlier task-owned disposable runs used during test correction were also removed. No protected qualification database, volume, or Redis state was accessed.

### Live failure matrix

The final clean `stedi-s2q-disposable.live.test.ts` run reported **1 passed, 0 failed, 0 skipped**. Each negative case below asserted no additional intercepted POST. The suite observed **5 intercepted POSTs total**: the authorized success, ambiguous transport exception, explicit rejection, uncertain HTTP status, and concurrent-delivery case. Genuine vendor/healthcare requests and genuine claim POSTs were **0**.

| Scenario | Result | Intercepted POSTs for scenario | Durable evidence/result |
|---|---|---:|---|
| Normal M23 validation, READY transition, authorization, committed outbox, canonical BullMQ job, registered worker | PASS | 1 | `submitted`/`finished`; accepted synthetic acknowledgment and protected response read-back |
| Duplicate delivery of the same outbox event to the canonical M23 consumer | PASS | 0 additional | One waiting job under the deterministic canonical job ID |
| Sequential duplicate and separately identified replay job | PASS | 0 additional | Replay settled without a second submission |
| Missing authorization | PASS | 0 | BullMQ job failed before transport; submission remained submitted |
| Expired authorization at the locked dispatch check | PASS | 0 | Injected clock crossed expiry; submission remained queued/pending |
| Revoked authorization before dispatch | PASS | 0 | Worker refused before transport |
| Attempt to revoke after dispatch | PASS | 0 | Database guard refused revocation; stored `revoked_at` remained null |
| Wrong credential reference or route-approval reference | PASS | 0 | Worker refused durable/environment mismatch |
| Wrong account, payer route, or Test/Production designation | PASS | 0 | Runtime composition refused inconsistent configuration before worker activation |
| Wrong provider binding | PASS | 0 | Worker refused the provider mismatch |
| Queued organization mismatch | PASS | 0 | Worker refused before transport |
| Authorization from another tenant | PASS | 0 | Foreign-tenant-scoped worker could not read the authorization/submission under RLS and refused |
| Authorization/submission ownership mismatch | PASS | 0 | Authorization from another synthetic claim was refused |
| Claim changed after authorization; stale validation pointer; blocking revalidation | PASS | 0 | New dispatch refused; no claim was forced to READY |
| Changed protected artifact digest or wrong artifact identity | PASS | 0 | Digest/authorization binding mismatch refused before reservation |
| Wrong route fingerprint or missing reviewed-source fingerprint | PASS | 0 | New outbound dispatch refused before transport |
| Ambiguous transport exception | PASS | 1 | Submission entered `in_doubt`; authorization and artifact digest remained bound |
| Redelivery after ambiguous state with newly registered BullMQ Worker instances | PASS | 0 additional | Durable `in_doubt` state remained unchanged; no second POST |
| Reconciliation-only attempt after ambiguity | PASS | 0 | Intercepted read-only GET observed; unresolved state retained and no POST issued |
| Explicit synthetic rejection | PASS | 1 | `failed_portal`/`finished`, rejected acknowledgment, protected response read-back |
| Uncertain HTTP status | PASS | 1 | Submission remained queued/`in_doubt` |
| Simultaneous duplicate job while original sender was held in `sending` | PASS | 1 total | Duplicate job caused no second POST; original completed submitted/finished |

The worker restart evidence is a close and re-registration of BullMQ Worker instances in the same Vitest process. It exercises the persisted PostgreSQL/Redis state without reusing worker-instance state; it does not simulate terminating and relaunching the operating-system process. No material authorization or dispatch ambiguity gap remains in the required test matrix; an OS-process termination test is a stronger follow-up robustness check, not a claim made by this qualification.

### CTI route authorization

A focused route test in `apps/backend/__tests__/admission-intake.test.ts` passed as part of the targeted 60-test run. It covers the authorized attending signer, an actor lacking `cti.sign_attending`, wrong-tenant scope, wrong-patient/attending scope, and rejection when required `ifVersion` is missing. The route has no step-up prehandler, so this test does not claim step-up coverage.

### Narrow corrections made

- The locked authorization expiry check and dispatch reservation now use the injected clock consistently, so an authorization that expires between the initial read and row lock is refused.
- A fresh outbound job must match the durable authorization route fingerprint and the submission's reviewed-source fingerprint.
- A duplicate worker that sees a live `sending` reservation now returns without changing that reservation; explicit reconciliation remains the path for a genuinely interrupted attempt.
- The isolated revoke service accepts the same in-process isolated runtime binding used by the disposable S2Q test. Ordinary application routes do not provide that binding.
- The live fixture's follow-up claims use non-overlapping service days. The test-only payer mismatch asserts runtime preflight refusal, matching the actual runtime boundary.

### Focused verification

| Check | Result |
|---|---|
| Final clean disposable S2Q PostgreSQL/BullMQ run | 1 passed, 0 failed, 0 skipped; 5 synthetic intercepted POSTs |
| Focused M23 transport, readiness, outbox consumer, Stedi route, and M6 admission/CTI tests | 5 files, 60 passed, 0 failed, 0 skipped |
| Backend TypeScript project (`tsc -b`, Node 24, 5.5 GiB heap) | Passed |
| Changed-file Biome | Passed, 4 files |
| `arch:migration-numbering` | Passed; 858 migrations and frozen historical-pair rule |
| `arch:migration-compat` | Passed; 248 declarations from 1288 validated |
| `arch:tenancy` | Passed |
| `arch:queue-names` | Passed; 296 names across 43 owners |
| `arch:outbox-bindings` | Passed; 256 live bindings, no declared-but-unbound pairs |
| `arch:live-suites` | Passed; S2Q remains explicitly deferred from shared CI because that CI does not provide its disposable PostgreSQL/Redis fixture |
| Targeted PHI scan | Passed; all 5 changed source, test, and documentation files clean |
| Gitleaks | Passed; no leaks in all 5 changed source, test, and documentation files |
| `git diff --check` | Passed |

No global build, full typecheck, global lint, full architecture campaign, full repository test suite, vendor request, or production database test was run. The full F4 evidence remains historical, not a fresh S2Q-R result.

### Remaining boundaries

This qualifies the synthetic disposable PostgreSQL/BullMQ Stedi Test worker path with intercepted transport. It does not establish that Stedi received or accepted a claim. It does not qualify production account-bound retrieval, the future online staging runtime, client Billing UI, or raw 277CA/original 837I retrieval. The queue redelivery/re-registration check is not an OS-process kill test, as noted above. PR #1408 remains Draft pending normal PR checks and review.

External healthcare/vendor request count: **0**. Genuine claim POST count: **0**.
