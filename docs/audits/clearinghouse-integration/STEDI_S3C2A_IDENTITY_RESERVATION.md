# STEDI-S3C2A — Durable Staging Identity Reservation

## Disposition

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
