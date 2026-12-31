# STEDI-F2C original outbound 837I recovery — 2026-12-18

**Disposition:** `STEDI_F2C_RETRIEVAL_DEFERRED`. One authorized List Transactions GET returned
metadata that could not be correlated safely to the preserved original submission. The campaign
stopped before File Execution Input or storage retrieval. No raw original 837I bytes were recovered.

## Scope and preserved artifact

This was the single bounded F2C campaign for the synthetic Engrace Stedi Test claim:

- PCN `CW261212001`; portal claim `clm_01M9KQR42F0TF4C49QWFR2WHJJ`.
- Institutional transaction set `837I`; service date `2026-12-10`; billed amount `$213.21`.
- Payer `06014`; Stedi payer ID `GXSZD`; Test mode.
- Account provenance remains operator-confirmed. No independent Stedi account UUID is recorded.
- Credential designation: `chartwarden-stedi-api-key`. Its value is not recorded here.
- Approved account storage host: `stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com`.

Before credential resolution, the protected R1 submission file was verified as a regular mode-0600
file, 922 bytes, with SHA-256
`96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e`. Offline X12 extraction
matched the PCN, payer, provider NPI `1234567893`, service date, `$213.21` total, Test indicator,
and ISA/GS/ST control numbers. This is the preserved submitted artifact, not a replacement or
acknowledgment.

No authoritative outbound Core transaction ID or outbound File Execution ID was present in the
retained F1/F2B evidence. The portal claim ID and the known inbound 277 transaction/execution IDs
were not used as outbound identifiers.

## Preflight and one-use campaign

The first authorized-runner invocation stopped before reservation because its initial journal
omitted the top-level `maxGetAttempts` field required by the one-use reservation guard. The CLI
reported `output_directory_unavailable`; source inspection established the actual scope-validation
mismatch. No lock, journal, log, or output directory was created, no credential was loaded, and no
request was attempted. The runner was corrected and committed as `4366d4555`; the initial
implementation is at `2b68ece8c`.

After that correction, both offline checks passed on the clean committed branch:

- `--preflight-only`: `passed`, `credentialLoaded:false`, `requestAttempts:0`,
  `campaignReserved:false`.
- `--credential-boundary-only`: `passed`, `credentialResolutionBoundaryReached:true`,
  `credentialLoaded:false`, `requestAttempts:0`, `campaignReserved:false`.

The actual campaign used `STEDI-F2C-ORIGINAL-837I-20261218-01`. It exclusively reserved a fresh
mode-0600 journal, lock, and append-only log with a mode-0700 evidence directory. It then resolved
only the dedicated Test credential through the existing private-file loader. Bun env-file loading
was disabled, the process received an empty environment plus the explicit non-secret campaign
scope, and production Stedi, Claim.MD, proxy, and unrelated credentials were absent from the
process environment. The production `STEDI_API_KEY` fallback is rejected by the loader.

The first reservation failure left no state. The corrected campaign made one List Transactions
request and consumed the one-use campaign. Do not replay or reset its journal.

## Request and response evidence

Endpoint: `GET https://core.us.stedi.com/2023-08-01/transactions`.

The exact query shape below is deterministically reconstructed from the committed request builder;
the append-only log intentionally records only host and path, not the full URL. A focused offline
test asserts the decoded parameter names, values, order, and omitted filters.

| Parameter | Serialized value | Result |
|---|---|---|
| `mode` | `test` | Included |
| `transactionSetId` | `837` | Included |
| `from` | `2026-12-11T23:34:39.759Z` | Included |
| `to` | `2026-12-12T01:39:39.759Z` | Included |
| `pageSize` | `100` | Included |
| `direction` | omitted | Per bounded inventory plan |
| `businessIdentifier` | omitted | Per bounded inventory plan |
| `elementId` | omitted | Per bounded inventory plan |
| `pageToken` | omitted | First page |

The URL serializer percent-encodes timestamp colons. The first-page query was:

```text
mode=test&transactionSetId=837&from=2026-12-11T23%3A34%3A39.759Z&to=2026-12-12T01%3A39%3A39.759Z&pageSize=100
```

The request was recorded at `2026-12-18T06:32:44.758Z` UTC and completed at
`2026-12-18T06:32:53.098Z` UTC with HTTP `200`. The page inspector identified a Test-mode,
outbound `837` record carrying the exact synthetic PCN and a supported business-identifier
element, but refused correlation with `candidate_correlation_mismatch`. Its refusal condition is
either a processing timestamp outside the authorized window or an ISA/GS/ST control number that
differs from the protected submission. The response body was not retained, so this record does not
establish which condition failed or how many total items the page contained.

The journal's `itemCount:0` and `candidateCount:0` mean zero accepted candidates after the refusal;
they are not the response's item count. At execution time its `nextPageTokenPresent:false` field
was the refusal-path default, not reliable evidence that no token was present. The refusal happened
before page-level pagination metadata could be accepted, and no later page was requested. The
current source records this metadata as unknown on a refused page and emits the specific safe
`candidate_correlation_mismatch` stop code. The immutable campaign journal retains the original
runner stop code `response_body_invalid` and the specific refusal reason above.

The bounded query used the documented List Transactions parameter names and values. This result
does not demonstrate a query-construction defect and does not identify why the earlier historical
searches returned no matching candidate.

| Request class | Attempts | Result |
|---|---:|---|
| Test-mode List Transactions | 1 of 3 maximum | HTTP 200; correlation refused |
| File Execution Input | 0 of 1 | Not attempted; no execution selected |
| Validated storage download | 0 of 1 | Not attempted |
| Total GET | **1 of 5 maximum** | Campaign stopped on first page |
| POST | **0** | Not permitted |

No transaction or execution ID was selected or persisted. No raw response body, unrelated
transaction contents, query token, presigned URL, signature, authorization header, or credential
value was retained. The private F2C evidence directory is empty. Its journal, lock, and log are
mode `0600`; its directory is mode `0700`.

## Artifact qualification result

| Outcome | Result |
|---|---|
| Transaction discovery | Incomplete; page refused for correlation mismatch |
| Execution correlation | Not established |
| Genuine original 837I download | Not attempted |
| Complete ISA/IEA, GS/GE, and ST/SE verification | Not evaluated |
| Semantic correlation to PCN, payer, provider, dates, and charge | Not evaluated on a returned artifact |
| Exact byte equality to the protected submission | Not evaluated |
| Raw original artifact preserved by F2C | No |

Stedi's written confirmation that the original outbound transaction and execution exist remains
valid. This campaign did not recover them. The actual reason for the metadata mismatch remains
unknown, and neither the original 837I nor raw 277CA is newly qualified. The previous F2B-R1
preflight failure cause also remains unknown because its runner masked the exception and created no
durable journal; this F2C lot does not infer a cause for that earlier failure.

## Verification

All offline tests used synthetic fixtures and intercepted transport. No test loaded the Stedi key
or made a vendor request.

- Focused Stedi/F2C suites: 6 files, 73 tests passed.
- X12 client plus scripts TypeScript build: passed.
- Changed-file Biome: passed.
- PHI scan: 3 changed source/test files clean.
- Gitleaks: no leaks found.
- `git diff --check`: passed.
- Documentation checks passed; architecture-docs emitted three existing warn-only missing freshness stamps.
- `arch:compliance` remains failed on unrelated overdue review dates: CW-AC-56 (`2026-12-14`),
  CW-CM-01 (`2026-12-15`), and CW-SEC-01 (`2026-12-15`). No control date or status was changed.
- No production clearinghouse code, migration, database, worker, or claim state changed.

The one List Transactions GET described above is the only new Stedi API request in this lot. The
earlier failed reservation had zero requests. No additional request is authorized by this record.

## PR #1301 and issue #727 assessment

The F1 assessment records that issue #727's written-answer and synthetic Test-run criteria are
satisfied by the dated support answers, the original synthetic submission, and the correlated
structured 277CA report. That does not satisfy raw-artifact retrieval, payer adjudication, or
application-worker dispatch. Keep #727 open for owner review; no issue or PR state was changed here.

Preliminarily, the unqualified artifact-recovery paths can remain disabled and fail closed while
the remaining safe PR #1301 scope proceeds toward review, provided the PR does not claim raw 837I
retrieval and its acceptance criteria do not require the raw artifact. Confirm that condition
against the current PR diff during STEDI-F3. The shared application path still lacks a
tenant-bound account-host configuration contract, and long-term hostname stability remains
unconfirmed. PR #1301 remains Draft and not marked ready for review.

## Exact STEDI-F3 continuation

STEDI-F3 is the next planned lot: reconcile this unpublished branch with the authorized mainline
checkpoint and audit migration compatibility before PR #1301 review preparation. Preserve the
unresolved migration 1598 checksum evidence, this consumed F2C journal, the empty F2C output
directory, all three stashes, and the protected Billing Access/E2E branches. Keep raw-artifact
recovery unavailable and do not start F2C-R1, F2B-R2, another discovery campaign, or an application
worker. This record makes no new external authorization.

## Official API references

- [Stedi List Transactions](https://www.stedi.com/docs/healthcare/api-reference/get-list-transactions)
- [Stedi File Execution Input](https://www.stedi.com/docs/healthcare/api-reference/get-execution-input)
