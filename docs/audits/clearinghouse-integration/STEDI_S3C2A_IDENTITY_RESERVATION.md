# STEDI-S3C2A — Durable Staging Identity Reservation

## Original S3C2A disposition (superseded by S3C2A-R below)

`STEDI_S3C2A_PARTIAL`

The pre-creation reservation and generated-ID binding contract is implemented. M5 patient creation now has a durable idempotency correlation for M6 referral conversion, and staging runtime boot reads a completed target from PostgreSQL rather than treating environment-pinned patient, admission, and claim IDs as proof. The migrations and role boundaries were qualified in a fresh disposable PostgreSQL database.

The reservation service's full transitions have not yet been executed end-to-end with domain-generated patient, admission, and claim rows. Retry/concurrency and crash-resume behavior therefore remain unqualified. This report does not claim the S3C2 clinical bootstrap or end-to-end identity-binding acceptance criteria are complete.

## References and preservation

- Starting branch: `integration/stedi-s2q-20261219`
- Starting HEAD: `49f688bed311254ea3a014132b270df0f5a5e576`
- Starting `origin/integration/stedi-s2q-20261219`: same SHA; no upstream advancement observed before changes.
- PR #1408 remains the existing Draft integration PR. No merge, deployment, or vendor request occurred.
- The six stash identities remain: `3f46b1f08e7ab4b1fb41cb294b20b3eeef11a176`, `aa5a7b57fda701ad46facb75377c024602cb3624`, `856e06f559d0572d6e56647f33eb20c631b724d9`, `b3dbfd747251c3962b2890401f3c4e680551bdff`, `57288f430de53930a9e27c8f7545ca451b9c601d`, and `8daf55e7660fd04f92fd845c5aae427b3b9e2bd7`.
- Protected Billing Access, E2E, Room & Board, develop, M40, NOE, and Stedi refs were not switched to or modified.

## Implemented contract

Migration `1632_m23_staging_preparation_identity_reservation.sql` adds an M23-owned reservation with an immutable deployment, tenant, provider, fixture, operator/membership, election/service-date, and Test-account identity. Its state is `reserved → patient_bound → admission_bound → claim_bound → completed`, with explicit `failed`, `expired`, and `revoked` terminal or resumable handling. Resource IDs are nullable until domain services create them.

The reservation trigger permits writes only under the `m23_staging_synthetic_bootstrap` role in a database named for the exact staging deployment. It validates each binding against the reserved M6 referral, its linked patient, its converted admission, or the scoped M23 claim. Bound IDs and route identity cannot be changed. The internal service can recover an M6-generated referral ID from the reservation after a lost create response; all target IDs are resolved from owner-created relations rather than accepted from callers. `chartwarden_app` has organization-scoped read access only; it is not a member of the bootstrap capability and has no reservation insert/update grant. The capability role is `NOLOGIN`, `NOBYPASSRLS`, and receives only scoped reservation writes and limited identity columns from referral, patient, admission, and claim.

Migration `1633_m5_patient_intake_creation_correlation.sql` adds an append-only M5 correlation from an opaque M6 referral key to the M5-generated patient ID. M6 now uses a stable referral-ID key (not referral version), so a retry after the M5 transaction committed but the M6 response/link was lost can retrieve the same patient instead of creating a duplicate. The patient remains created by M5; the admission and claim remain owned by M6 and M23.

The staging environment parser now produces a pre-creation `StediTestStagingIdentity`. It rejects environment-pinned patient/admission/claim IDs. A strict `StediTestStagingTarget` can be formed only after a complete binding is read from PostgreSQL. Backend startup uses the app-role `readBoundStediTestStagingTarget` loader; missing, expired, mismatched, or incomplete reservations do not produce a target. The existing strict target checks remain in place. Dispatch is still disabled.

## PostgreSQL qualification

A task-owned internal-only PostgreSQL instance was created with a fresh database, then migrated using the repository migration runner through ordinal 1633. All 865 migrations applied successfully. The exact committed migration hashes were:

- `1632_m23_staging_preparation_identity_reservation.sql`: `f12bee5a821885326002053a6c2f6bc43aee5011a0273c8903e2927515e68596`
- `1633_m5_patient_intake_creation_correlation.sql`: `a4da40379676214c147cc59318bc5b89ca8bcab4c7a81c2c76b134a7d03b23e2`

Direct PostgreSQL inspection confirmed both new tables have enabled and forced RLS; `chartwarden_app` is `NOBYPASSRLS`, can select reservations, and cannot insert or update reservations; the M23 capability is non-login and cannot bypass RLS; and the M5 correlation table has insert-only application privileges with an immutable guard. The staging database identity predicate matched the task deployment. These checks establish schema and privilege shape, not application-level binding behavior.

The repository's ordinary `db:migrate` role-bootstrap command could not quote a hyphenated disposable database name in its generated `GRANT CONNECT` statement. The isolated test database was repaired only by a narrowly scoped manual grant on that task-owned database; no persistent database was involved. This runner behavior remains an infrastructure issue for hyphenated staging deployment IDs.

## Verification

- Focused Node 24 Vitest run: 6 files passed, 60 tests passed, 1 skipped. This covered staging runtime, operator authorization, staging provenance, submission regressions, tenant clearinghouse resolver, and Claim.MD synthetic rehearsal. It did not exercise the new reservation service's PostgreSQL transitions.
- Affected TypeScript build: `NODE_OPTIONS=--max-old-space-size=5632 bunx tsc -b packages/types packages/db apps/backend --pretty false` — passed.
- Changed-file Biome on the new reservation, M5 correlation, runtime, operator authorization, and schema files — passed. Broader checks still report pre-existing unused-import warnings in the large backend composition and M6 service files.
- `bun run arch:migration-numbering` — passed; 865 migration files, with only the repository's recorded historical duplicate ordinals.
- `bun run arch:migration-compat` — passed.
- `bun run arch:tenancy` — passed after registering the new reservation trigger's narrowly scoped `app.user_id` actor-backstop with the checker; row visibility remains based on `app.org_id`.
- `git diff --check` — passed.

Not run: a live reservation-service transition suite, generated patient/admission/claim binding, concurrent or lost-response retry scenarios, service-level RLS assertions, or a fresh-composition binding test. These are material acceptance gaps, not passes.

## Remaining work

S3C2B must use the reservation before any fixture patient, admission, or claim exists; create the referral and patient through M6/M5; bind the actual patient and converted admission; assemble a claim through M23; bind that generated claim; and verify the completed strict target from a fresh composition. It must also qualify conflicting/concurrent binds, failure/resume after lost responses, expiry/revocation, arbitrary-ID refusal, and application-role isolation against disposable PostgreSQL.

No clinical signing workflow, M23 validation, campaign authorization, Stedi dispatch, or online deployment was added here. Genuine vendor/healthcare requests and genuine claim POSTs: **0**.

## S3C2A-R — Generated-ID binding qualification

### Disposition

`STEDI_S3C2AR_IDENTITY_BINDING_QUALIFIED`

The normal reservation → M6 referral → M5 patient → M6 admission → M23 claim → completed reservation path passed against a fresh disposable PostgreSQL cluster. The test used actual IDs returned by the owning domain services, recovered generated IDs through durable correlations after discarding service responses, and rehydrated the strict target using a new application database client and service composition. This qualifies the requested identity-binding path; it does not qualify the larger S3C2 multi-clinician clinical bootstrap or every negative/race case listed for this lot.

### Refs and environment

- Branch: `integration/stedi-s2q-20261219`.
- Starting HEAD and published branch before the change: `7a456fd7518865b21380d70df487a6027a12da44`.
- Qualified implementation commit: `9f0ef6c9debd092f6ba64dac1e4a4c210657218b` (`Qualify staging reservation identity binding`). The evidence update is a following documentation-only commit on the same branch; the PR publication record reports the resulting branch tip.
- PR #1408 remained open and Draft, targeting `feat/billing-stedi-test-qualification`; no rebase, force-push, merge, or deployment occurred.
- Final qualification used task-owned database `cw_stedi_test_s3c2ar-final-20261221` on an internal-only disposable PostgreSQL instance (system identifier `7721530378936737826`) and task-owned isolated Redis (run ID `43fe6c271055a653f0f4ff2f0a37f4bc5746cdd1`). The live runner verified both identities before setup. The application connected as `chartwarden_app`, with `rolbypassrls=false`; the separate bootstrap connection assumed the non-login `m23_staging_synthetic_bootstrap` role, which was also verified `NOSUPERUSER NOBYPASSRLS`.
- The exact migration source hashes applied on the fresh cluster were `1632`: `f12bee5a821885326002053a6c2f6bc43aee5011a0273c8903e2927515e68596`, `1633`: `a4da40379676214c147cc59318bc5b89ca8bcab4c7a81c2c76b134a7d03b23e2`, and `1634`: `b18237c4c0a7906f7b96fc10a0f8b2956ad00458297eeabfe5557b0f3be6b719`.

### Claim ownership correction

PostgreSQL evidence showed that the previous `bindGeneratedClaim` lookup could not prove ownership from matching tenant/provider/patient/admission/service dates/membership and creation time alone. Migration `1634_m23_staging_claim_creation_correlation.sql` adds an optional M23-owned correlation to the reservation. Only the internal M23 assembly actor can request that correlation; ordinary route actor construction does not copy request fields into it. The insert trigger checks the database’s staging identity, app organization/user, reservation state and scope, exact patient/admission/service period/membership/operator, expiry, and DRAFT state. It serializes inserts for one reservation, rejects a second correlated claim, and makes the correlation immutable.

`bindGeneratedClaim` now requires the exact persisted correlation and retains the existing scoped resource checks. A same-tenant/provider/patient/admission/service-period claim assembled by the same membership through an unrelated normal operation was created after reservation time; binding refused it with `domain_identity_unavailable`. The fixture then removed that draft through the normal M23 write service and assembled the reservation-correlated claim through the normal M23 assembly service. The public claims route constructs `ClaimAssemblyActor` from an explicit server-side field allowlist and does not copy the correlation from request data. No claim row was directly inserted or forced into a lifecycle state.

### Live result

Command: `bun run test:m23:stedi-s2q:live`, with `STEDI_S2Q_LIVE=1`, `STEDI_S3PR_LIVE=1`, the expected task-owned database/system identifier and Redis run ID, and the test-only connection URL. Result: **1 passed, 1 skipped**. The passing test exercised S3C2A-R identity reservation and generated-ID binding. The existing S2Q worker scenario was skipped because this run selected the reservation qualification mode; its prior worker qualification was not invalidated by these changes.

The live case demonstrated:

- Two simultaneous identical reservations returned one durable reservation and referral correlation; the initial row had no patient, admission, or claim ID.
- Two concurrent M6 referral attempts with the same reserved external correlation produced one persisted referral; a fresh reservation-service read recovered its generated ID.
- Concurrent M5 intake requests using the referral-keyed creation correlation, followed by a retry modeling a lost response, returned one patient ID and one correlation row. M6 linked that generated patient to the exact referral, then concurrent patient binds returned that same ID.
- M6 converted the exact referral once. The successful response was discarded; a retry returned the existing admission linked to the same referral and patient. Concurrent reservation binds returned the same generated admission.
- M23 assembled an unrelated matching draft first and the reservation rejected it. M23 then assembled a claim with the immutable reservation correlation; concurrent reservation bind requests recovered the same generated claim ID.
- The reservation completed; PostgreSQL read-back showed the exact patient/admission/claim IDs and correlated claim. A new application database client and reservation service read the completed strict target with exact deployment, organization, provider, IDs, and route fingerprint.
- Cross-tenant `chartwarden_app` reads saw no reservation. The application role could not `SET ROLE m23_staging_synthetic_bootstrap` or insert a reservation. An unapproved operator could not mutate the terminal reservation; a post-completion write was refused. Runtime `dispatchEnabled` remained `false`.

These are database-backed concurrent requests through the service pool, not a claim of every cross-process race. Lost responses were modeled by discarding successful service results and recovering from durable state; no OS process was killed. Rehydration used a fresh service composition and database client in the same Vitest process, not a full process restart.

Not run in this focused qualification: wrong patient/admission/claim candidate injection, cross-tenant reservation creation, concurrent conflicting bind versus completion/revocation, expiry versus bind, reservation revoke/expiry races, arbitrary membership/step-up matrix, or OS-process interruption. No result is claimed for those cases. The exact unrelated same-membership claim ownership case was run and refused.

### Hyphenated database identifier fix

The old role bootstrap interpolation was reproduced safely on disposable infrastructure: unquoted `GRANT CONNECT ON DATABASE cw_stedi_test_s3c2ar-final-20261221 ...` fails at the hyphen. `scripts/db/migrate.ts` now quotes the database as a PostgreSQL identifier, doubling embedded quotes and rejecting empty/NUL identifiers. On a separate fresh task-owned cluster, the actual migration runner applied all **866 migrations through 1634** and bootstrapped `chartwarden_app`; `bun run db:provision-roles` then provisioned the disposable test roles. No protected database or role bootstrap was accessed. Focused unit tests cover hyphen quoting, embedded quote escaping, and invalid identifiers.

### Verification and review limits

- `bun run test:m23:stedi-s2q:live` — 1 passed, 1 skipped as described above.
- `bunx vitest run scripts/__tests__/db-migrate-identifiers.test.ts apps/backend/src/modules/23-billing-medicare/__tests__/assembly.test.ts` — 2 files passed, 71 tests passed.
- `NODE_OPTIONS=--max-old-space-size=5632 bunx tsc -b packages/types packages/db apps/backend --pretty false` — passed.
- `bun run arch:tenancy` — passed after registering `guard_m23_staging_claim_creation_correlation` as a function-head-scoped actor backstop, not an RLS predicate. `bunx vitest run scripts/__tests__/fitness-gates.test.ts -t 'ack actor-guard exemption needs the statement HEAD'` — 1 passed, 41 skipped; the fixture now proves the M23 function is exempt while unrelated function/policy uses remain findings. The full fitness-gates test file was stopped because it was executing many unrelated spawned gate checks; no result is claimed for that broader file.
- Changed-file `bunx biome check ...` — no errors; it reported 11 existing warnings in `claim-assembly.ts` (unused imports/locals and optional-chain style), outside this change’s lines, plus an informational `String.raw` suggestion in `check-tenancy.ts`.
- `bun run arch:migration-numbering` — passed; 866 migrations and no newly duplicated ordinal. `bun run arch:migration-compat` — passed; 256 migrations from 1288 declare valid compatibility.
- `git diff --check` — passed.
- Targeted PHI scan — 7 changed source/test/migration files clean. Gitleaks scans of the changed live test and M23 assembly source found no leaks.
- Focused review found no remaining material defect in the new claim correlation or identifier quoting path. The broad concurrent revocation/expiry and process-crash cases above remain unqualified.

### Cleanup and external activity

Only task-owned disposable PostgreSQL containers/databases, internal networks, Redis instance, anonymous volumes, and test roles were used. After rechecking the task label and that the two internal networks contained only these exact task-owned containers, both PostgreSQL containers, the Redis container and their attached anonymous volumes were removed; both task networks were removed. No shared database, Redis volume, protected credential, or persistent deployment was accessed. All six preserved stash identities and protected branch refs remain untouched. Genuine healthcare/vendor requests and genuine claim POSTs: **0**.
