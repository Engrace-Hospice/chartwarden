# BIL-CH1T Claim.MD Qualification Handover

## Publication state

- Branch: `qualification/bil-ch1-claimmd-test`
- Published implementation candidate: `b69dacb41d04b3c4b94e079d701b5354db0e4aab`
- Draft PR: [#1298](https://github.com/Engrace-Hospice/chartwarden/pull/1298)
- Disposition: `BIL_CH1T_RUNTIME_READY`; external Claim.MD qualification is waiting for vendor route confirmation and the remaining dispatch approvals.
- No real Claim.MD upload has occurred. The published PR is Draft and has not been merged or deployed.

## Resume the private qualification environment

Keep the existing private PostgreSQL and Redis services, volumes, synthetic users and records intact. Do not recreate the database or restore it from a Git artifact.

Use the primary ChartWarden checkout for all future local work. From its repository root, confirm the worktree is clean and switch normally with `git switch qualification/bil-ch1-claimmd-test`; do not use a sibling checkout or worktree. Return to the prior branch only after preserving any new work.

The qualification containers are currently stopped. Docker still has the PostgreSQL volume `bilch1t-local-20261202_chartwarden-compose-pgdata`, RustFS volume `bilch1t-local-20261202_chartwarden-compose-rustfs`, ClamAV signatures volume `bilch1t-local-20261202_chartwarden-compose-clamav`, and the stopped Redis container. PostgreSQL and Redis use the loopback ports below. The Redis container has no mounted data volume, so reuse that stopped container rather than recreating it unless its writable data has first been preserved. Do not remove containers or volumes, run `docker compose down -v`, or run migrations as part of restoration.

The old Compose labels reference a deleted temporary `/tmp` checkout and generated override files. Do not run Compose against those stale paths. The checked-in qualification branch contains `docker-compose.yml` and `deploy/clamav/clamd.conf`; the old ClamAV container's bind source is missing. Restore from the primary checkout and inspect the current Compose volume mappings before recreating services. Reuse the existing PostgreSQL/RustFS/ClamAV volumes and the existing Redis container; recreate ClamAV only with the checked-in configuration. Keep ERA polling, external dispatch and financial posting disabled.

Private configuration values are stored outside the checkout in `~/.local/share/chartwarden/private/`. The root `.env` path is a symlink to the private environment file for tooling compatibility. The operator credential notes are stored there as `credentials.local.md`; do not recreate or copy them into a worktree.

The private qualification PostgreSQL service is on `localhost:55440`, database `bilch1t`. Set `CHARTWARDEN_TEST_ADMIN_DATABASE_URL` to the local admin connection using role `postgres`, and `CHARTWARDEN_TEST_DATABASE_URL` to the application connection using role `chartwarden_app`. Obtain both passwords only from the private local environment; do not put them in this document, chat, shell history or Git. The test Redis service is `redis://localhost:56379`; set `BILCH1T_REDIS_URL` to that endpoint for qualification commands and the application process. The regular local Redis endpoint may differ.

The target claim is `a2d011dd-1f3e-4780-91a2-009a77f7988e`. Its operator-reported last state is version 11, `VALIDATING`, no submission, 26,088 cents billed and 25,566 cents expected payment. Mandatory NOE timeliness and physician-license validation failures remain. This claim was not re-read, reassembled or changed during publication. Do not attach synthetic submission evidence to it.

## Evidence already completed

- Local synthetic clinical and Billing preparation, including the bounded onboarding preparation controls.
- Claim-specific institutional 837I rendering and serialization qualification (the prior 131-test campaign; not rerun here).
- Fake-only transport qualification (previous evidence; not repeated here).
- Genuine Claim.MD adapter construction and dispatch through controlled HTTP interception, durable PostgreSQL authorization, BullMQ, the M23 worker and the actual application-wired runtime. This proves intercepted request construction and the local persisted response path only; the intercept response was not Claim.MD acceptance.
- Focused publication checks: 171 backend tests, 49 web tests and 13 Billing package tests passed. Compliance control validation, migration ordinal check, changed-file formatting and diff integrity passed. Gitleaks found no leaks in the 31-commit outgoing range; the repository PHI scanner reported 14,060 tracked files clean.

The checks above do not establish a real vendor upload, payer routing, Medicare adjudication, or a denial-to-835 cycle. Full build, global typecheck, full architecture fitness, staging qualification and BILLING-STG-Q2 were not run in this publication task.

## External blockers and credential safety

Claim.MD support says test-account processing validates connection, formatting and processing within Claim.MD; it does not send claims to a payer or establish Medicare adjudication. Support did not confirm payer `02001` as suitable for hospice Routine Home Care and did not identify a guaranteed simulated claim/denial/835 configuration. Obtain specific vendor confirmation of the institutional test scenario and route before dispatch. Do not submit enrollment applications or activate production enrollment.

For a real test-account dispatch, also verify the account identity and the test credential's safety disposition, then obtain explicit operator approval for the exact claim, controlled artifact digest, test account and route. Use the durable `claimmd_test` authorization and normal dispatch-time checks. Do not enable production fallback, use fake transport, or bypass tenant/provider/claim/route/artifact/operator/expiration/revocation binding. External dispatch remains disabled until those prerequisites are documented.

The private `.env` and credential notes live outside the working tree; they must stay out of Git and image build contexts. Gitleaks and PHI scans found no outgoing disclosure, and the committed Docker ignore rules exclude the credentials-note filename. A prior local Docker build was reported to have included `CREDENTIALS.local.md`; broad Docker image/cache and CI artifact forensics were not repeated here. No credential was rotated and no historical encryption material was removed. Complete the appropriate safety disposition before using a reusable vendor secret outside the isolated intercepted test.

## Integration state

The reviewed `origin/main` baseline was `47a74729764abfa9288a864df3bcd675457fd501`. A non-mutating merge preview reported 12 conflicts; see Draft PR #1298 for the full path list. Migration 1600 in this branch conflicts with the distinct migration 1600 in open PR #1293. The branch inherits merged PR #1190 and #1227; main has later work from #1253, #1257, #1268, #1275 and #1281. Reconcile these during CW-PR-CONSOLIDATION-V2, then complete staging and BILLING-STG-Q2 qualification before any release decision.

## Exact continuation for BIL-CH1T-LIVE

1. Obtain Claim.MD's written confirmation of a supported institutional test configuration and the specific approved test payer route. Do not infer hospice routing from a payer-list service flag.
2. Verify account `34652` is the intended test account and resolve the dedicated test credential through the secure runtime resolver. Record the credential safety disposition without exposing the credential.
3. Re-read and verify the target claim's identity, current version, validation state and absence of prior submissions. The last known snapshot above is not a substitute for this preflight. Do not reassemble it.
4. Generate the controlled artifact through the existing pipeline, verify its provider, payer, dates, codes, charges, patient control number and digest, and bind the specific operator approval and durable `claimmd_test` authorization to that digest, account and route.
5. Only after all external prerequisites and specific approval are present, submit exactly once through application service → PostgreSQL → BullMQ → M23 worker → Claim.MD adapter. Do not use an interceptor for the real attempt. If the result is ambiguous, reconcile before any retry.
6. Attribute only the sanitized vendor response actually returned and persisted. Distinguish HTTP receipt, vendor transaction identity, claim processing and any acknowledgment; do not describe test-account processing as payer acceptance. Keep ERA polling and financial posting disabled; preserve the existing historical response/ERA events and cursors.

If a prerequisite is still missing, stop before network dispatch and report `BIL_CH1T_WAITING_AUTHORIZATION`.
