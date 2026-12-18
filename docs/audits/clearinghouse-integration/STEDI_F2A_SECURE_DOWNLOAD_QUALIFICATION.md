# STEDI-F2A secure presigned artifact download — 2026-12-17

**Disposition:** Offline secure-download implementation and qualification completed. The account-
specific download path is ready for a separately authorized STEDI-F2B run. This record does not
claim retrieval of the raw 277CA or original outbound 837I bytes.

## Vendor confirmation and scope

Stedi Support confirmed that
`stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com` is the correct presigned
storage hostname for the current Engrace Stedi account. Long-term stability remains unconfirmed.
The generic documentation hostname remains
`stedi-default-core-artifacts.s3.us-east-1.amazonaws.com`.

No Stedi, Claim.MD, payer, or other healthcare request was made in this lot. The Test key was not
loaded. No artifact was downloaded, no claim was submitted, no claim state changed, and no
application worker or production configuration was activated.

## Existing refusal reproduced before implementation

The pre-change module was loaded from the starting branch commit and given a synthetic HTTP 302
body with a fabricated URL on the confirmed account hostname and an existing
`/write/input/{opaque-key}` path shape. The intercepted storage fetch was never called. The observed
result was `refused / host_not_allowed`, `storageGets: 0`, with no signature or query value in the
returned diagnostic. The standalone reconciliation journal stores only the request host and a
redacted path class; it does not store the returned URL or response body.

The red-before command used the local Bun runtime with `--no-env-file`; it imported only the
pre-change source revision and an in-memory synthetic response. No network connection was made.

## Trust policy and affected paths

`inspectStediTemporaryDocumentUrl` still allows the existing exact generic host for callers whose
current authorization contract permits it. The Engrace hostname is mapped to one fixed value and
requires all of the following in the standalone qualification path:

- Mode `test`.
- Operator-confirmed credential reference `chartwarden-stedi-api-key`, which is the available
  account anchor in the retained evidence. No Stedi account UUID was supplied.
- A syntactically valid file execution ID that matches the execution authorized by the runner.

The host is selected from a fixed code mapping, never from the redirect URL, environment hostname,
or account label. `isStediReconciliationGetAllowed` binds a 277 download to the known
acknowledgment execution and an 837 download to the unique execution found by the bounded
transaction search. Missing or inconsistent binding refuses the account-specific bucket. No
wildcard S3 or `amazonaws.com` policy was added, and another account's bucket remains refused.

The standalone runner
[`reconcile-stedi-t1-r1-reconcile-r1.ts`](../../../scripts/qualification/reconcile-stedi-t1-r1-reconcile-r1.ts)
uses that explicit account context. Shared application discovery in
[`stedi-test-transaction-discovery.ts`](../../../packages/x12-837-client/src/clearinghouse/stedi-test-transaction-discovery.ts)
now uses the same strict parser and bounded downloader, but has no account-bound Engrace policy;
it therefore remains unavailable when Stedi returns the account-specific hostname. This path is
used by `stedi-test-claim-worker.ts` for read-only held-attempt reconciliation. Ordinary claim
submission is a separate transport operation. The older standalone reconciliation helper also
remains generic-host-only. A tenant-bound application configuration contract is a separate
dependency and was not introduced here.

The key designation comes from the existing operator confirmation. This lot did not independently
verify the credential or account in Stedi.

## Redirect, header, and transport controls

- The authenticated request targets only the exact Core File Execution Input endpoint and uses
  `redirect: "manual"`. Only HTTP 302 is treated as a presigned-download response.
- A URL in the JSON `documentDownloadUrl` field, a `Location` header, or both is accepted only after
  strict validation. If both are present they must identify the same URL. Missing, malformed,
  conflicting, or unexpected redirect responses stop before storage access.
- The storage destination must use HTTPS, the exact approved hostname, the default HTTPS port, and
  the existing `/write/input/{opaque-key}` path contract. User info, fragments, missing signed
  queries, unexpected path families, traversal, IP literals, lookalike hosts, and other buckets are
  refused. Signed query text is retained as received; the request builder does not sort or rebuild
  it.
- The storage request uses GET with an empty explicit header set, omitted credentials, no referrer,
  and `redirect: "error"`. Stedi authorization, cookies, session tokens, and application headers
  are not forwarded. No second storage redirect or alternate-host retry is followed.
- The storage response must be HTTP 200. The bounded reader rejects missing/empty bodies, non-identity
  content encoding, partial-content responses, malformed or excessive `Content-Length`, truncated
  bodies, and streamed bodies above the one MiB maximum. The storage timeout is 10 seconds in shared
  discovery and 15 seconds in the standalone runner; API request timeouts remain 10 and 15 seconds
  respectively.
  No automatic retries were added. Redirect metadata is limited to 16 KiB and URL text to 8 KiB.
- In the standalone runner, downloaded X12 remains a `Uint8Array`; it is saved and hashed before
  text decoding or parsing. Line endings and delimiters are not normalized. The shared discovery
  path uses fatal UTF-8 decoding before comparing the resulting bytes with its expected source. A
  raw 277CA parse, complete ISA/IEA validation, original-submission digest equality, and transaction
  correlation remain separate outcomes.
- Request journals contain status, approved host, and a redacted path class. Redirect and fetch
  exceptions are converted to safe refusal codes; presigned URLs, query values, signatures, raw
  X12, and authorization headers are not logged.

An unavailable or mismatched artifact leaves reconciliation unresolved. Download success alone does
not establish claim acceptance, adjudication, payment, or a claim-state transition.

## Offline verification

Red-before reproduced the old account-host refusal with no storage GET and no signature leakage.
Green-after focused checks used intercepted responses and synthetic bytes:

- 13 focused test files passed; 213 tests passed, including application reconciliation and
  clearinghouse behavior tests.
- Package TypeScript no-emit check passed.
- Package TypeScript build passed.
- `scripts/tsconfig.json` TypeScript check passed.
- Changed-file Biome check passed.
- `arch:boundaries` passed: 10,869 modules and 50,400 dependencies cruised with no violations.
- Architecture, module, and ADR documentation checks passed. Architecture documentation emitted
  three pre-existing warn-only missing freshness stamps.
- Staged PHI scan passed: 12 changed files clean. Staged Gitleaks scan passed with no leaks found.
- The compliance-control check remains blocked by three unrelated overdue review dates: CW-AC-56
  (`2026-12-14`), CW-CM-01 (`2026-12-15`), and CW-SEC-01 (`2026-12-15`). No control status or date
  was changed in this lot.
- The tests cover generic-host compatibility, account binding, cross-account and wrong-execution
  refusals, destination spoofing, redirect disagreement, storage credential isolation, signed-query
  preservation, one-GET behavior, exact byte/digest preservation, response size and timeout limits,
  failed/partial/encoded responses, production-mode metadata separation, and unresolved
  reconciliation behavior.

These are local intercepted transport tests, not a Stedi download. Bun env-file autoloading was
disabled. `STEDI_API_KEY` and `STEDI_TEST_API_KEY` were absent from the test process; no private
credential directory was mounted and no container or database was used. The final test run used a
temporary preload that denied ambient global `fetch`, `http`, and `https`; the transport tests used
their intercepted fetch functions. The host did not allow creating a separate network namespace.
No Claim.MD or healthcare credentials were loaded. The staged PHI and secret scans passed; the
compliance-control review-date findings remain the unrelated warnings listed above.

## STEDI-F2B continuation — prepared, not executed

The existing runner now accepts the isolated `--known-ack-input-only` mode. It has a separate
private evidence directory and one-use journal, a hard budget of two new GET attempts, and allows
only `input_277` and `download_277`. It does not request the structured report, list transactions,
search for an outbound 837, or retry. A direct HTTP 200 input response consumes one request; a 302
followed by its validated storage GET consumes two.

Recorded scope:

- Core input endpoint:
  `GET https://core.us.stedi.com/2023-08-01/executions/1613f670-8414-4db3-aec9-e30c2984cba6/input`
- Account and mode: current Engrace account, Test mode, bound to the existing operator-confirmed
  credential designation `chartwarden-stedi-api-key`.
- Storage destination: exact account hostname above and the existing `/write/input/{opaque-key}`
  contract; account and execution binding must match before the second GET.
- Maximum: one File Execution Input GET and one validated storage GET, with no retry or discovery.
- Protected output: `stedi-f2b-known-277` under the existing private Stedi evidence directory,
  directory mode `0700`, files mode `0600`.
- Stop on a wrong status, unexpected hostname/path, account/execution mismatch, oversized or
  incomplete body, timeout, invalid bytes, correlation mismatch, or consumed one-use state.
- On complete bytes, hash and preserve the raw X12 first; run the existing raw 277CA parser against
  PCN `CW261212001`, payer `06014`, service date `2026-12-10`, amount `$213.21`, and the recorded
  provider identity. Keep that raw digest and parse result separate from the previously retrieved
  structured report digest `a811a4f8456fe272baaf7933d237a3f390b83e86858afd2b6ac7e13ffcb6ef52`.
  A 277CA remains clearinghouse acknowledgment evidence, not payment or payer adjudication.

After a separate explicit operator authorization, the invocation template from the repository root
is:

```bash
env -u STEDI_API_KEY -u STEDI_TEST_API_KEY \
  -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY \
  -u http_proxy -u https_proxy -u all_proxy \
  BUN_OPTIONS=--no-env-file \
  bun --no-env-file scripts/qualification/reconcile-stedi-t1-r1-reconcile-r1.ts \
  --known-ack-input-only
```

The runner uses the existing private Test-key loading contract only when this separately approved
command is executed. Do not run it as part of F2A or supply a production credential. This document
does not authorize the command.

## STEDI-F2C discovery alternatives — prepared, not executed

**A. Direct identifiers.** Obtain the authoritative outbound Core transaction ID and file execution
ID from the Test-mode portal or Stedi Support. Verify those identifiers against the Engrace Test
account and synthetic PCN before requesting only the exact File Execution Input endpoint. Bind the
validated storage request to that execution as in F2B. Do not infer an execution ID from the portal
claim ID or the inbound acknowledgment IDs.

**B. Bounded Test inventory.** If direct identifiers are unavailable, use Test-mode List Transactions
with a bounded time window and explicit page-size/page-token ceilings. Proposed separate F2C cap:
three profiles, at most two pages of 25 items per profile (six List Transactions GETs total), no
retries, and a stop if a third page is advertised. Start with outbound 837 plus the synthetic PCN
and `elementId=102`; then omit only `elementId`; then omit the business identifier as well. Preserve
Test mode, outbound direction, transaction-set ID, and time bounds throughout. Correlate returned
metadata locally; stop on more than 75 distinct candidates, incomplete pagination, ambiguous
correlation, or account/mode mismatch. Do not request candidate inputs until one execution is
uniquely selected and a separate retrieval budget is approved. This proposed six-request F2C search
cap is not part of F2B and is not authorized by this record. F1 demonstrated no query-builder defect,
so the builder was not changed.

## Scope and remaining qualification

The account-specific hostname remains unconfirmed for long-term stability. The production and
application discovery paths do not receive this account-specific permission until a safe
tenant/account configuration exists. No production default or allowlist was changed.

Issue #727's written-answer and synthetic Test-run criteria remain as assessed in the F1 record.
This download correction and raw-artifact recovery are follow-up work for PR #1301; F2B/F2C retrieval
and application account configuration remain independent qualifications. Issue #727 is not closed
and PR #1301 has not been made ready for review. No migrations, paused Billing branches, protected
E2E branch, PR #1308 work, or migration 1598 evidence were changed.

## STEDI-F2C execution update (2026-12-18)

The prepared F2C alternatives above are superseded by the bounded campaign outcome in
[`STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md`](./STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md). Its single
List Transactions GET stopped on a PCN-matching record whose timestamp or envelope controls did
not correlate to the protected original submission. No outbound execution was selected and no
input or storage GET followed. The original 837I remains unrecovered. The F2C campaign is consumed;
no second discovery or recovery campaign is part of this record. The approved account-specific
hostname was not used by this campaign.
