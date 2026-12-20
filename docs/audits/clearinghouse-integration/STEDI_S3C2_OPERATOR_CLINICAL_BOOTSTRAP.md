# STEDI-S3C2 Operator Clinical Bootstrap — Disposition

## Result

`STEDI_S3C2_PARTIAL`

The existing durable M23 validation and readiness foundations remain available, and the M6 HTTP signer authorization regression passed. The complete operator-initiated preparation flow was not implemented or qualified in this lot. No change here claims that a patient, admission, clinician signature, claim, or READY transition was created by an operator bootstrap.

## References

- Starting and final branch: `integration/stedi-s2q-20261219`
- Starting and final HEAD: `49f688bed311254ea3a014132b270df0f5a5e576`
- PR #1408 remains open and Draft; no new commit was published.
- PRs #1301, #1406, and #1407 were not modified.
- No migration was added.

## Verified implementation boundary

`buildStagingSyntheticBootstrapService` in `apps/backend/src/modules/23-billing-medicare/services/staging-synthetic-composition.ts` has a fixed composition interface, but no production domain-preparation implementation or authenticated route is registered. The composition root builds staging evidence/readiness readers only. The S2Q/S3P live fixture supplies a callback for an already assembled claim and is not a new-patient clinical bootstrap.

The current staging target pins patient, admission, and claim UUIDs before preparation. The supported M5 patient admission path, M6 referral conversion, and M23 assembly create those identifiers internally. No server-owned reservation/preallocation contract currently binds those IDs before domain writes. The S2Q fixture avoids this gap with administrator SQL setup; that shortcut is not suitable for this bootstrap.

M6 signing is a distinct actor boundary. The service methods accept an actor ID, while the HTTP routes enforce role-specific permission and identity predicates. The existing admission-intake route test confirms an intake supervisor cannot sign as the attending physician and that the matching physician signer can sign through the route. Calling the M6 service as the bootstrap operator would bypass that control. A safe resumable operator/clinician workflow and its authenticated test sessions are not currently composed.

The S2Q fixture also directly inserts patient coverage/address and care-plan/problem facts, and uses one user for multiple M6 service calls. Those operations do not establish the supported M5/M6/M8 preparation and signer flow required here.

## Verification performed

Ran the existing focused M6 signer route test with Node 24:

```sh
BUN_OPTIONS=--no-env-file node ./node_modules/vitest/vitest.mjs run \
  apps/backend/__tests__/admission-intake.test.ts \
  -t 'CTI attending signature route requires permission, matching patient signer, and signature metadata' \
  --reporter=verbose
```

Result: 1 passed, 10 skipped by the test-name filter, 0 failed. The test uses an in-memory M6 backend and establishes the route authorization distinction; it is not PostgreSQL or bootstrap qualification.

No Stedi or healthcare requests, claim POSTs, deployment, migration, persistent database access, or credential reads occurred.

## Work preservation

The primary checkout remained on the integration branch. The six existing stashes and protected work were left untouched. No disposable resources were created.

## Required continuation

Before this lot can meet its acceptance criteria, the implementation needs a server-owned staged identity reservation, a resumable flow that lets distinct authenticated fictional clinicians sign through the existing M6 routes, and supported M5/M6/M8/M23 preparation wired into an authenticated staging-only operator entrypoint. The complete flow then needs a fresh disposable PostgreSQL qualification through normal validation, READY transition, durable binding, and fresh-composition read-back. Dispatch must remain disabled.
