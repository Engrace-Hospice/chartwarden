# STEDI-F1 request evidence and support follow-up — 2026-12-17

**Disposition:** Historical List Transactions requests were recovered from private journals and
reconstructed from the retained request builders. The append-only logs contain endpoint paths and
statuses, but not query strings. The first two searches are therefore `PARTIALLY_RECOVERED`; the
later two are `DETERMINISTICALLY_RECONSTRUCTED`. This record does not claim that any reconstructed
URL was captured from the wire.

## Written Stedi response received 2026-12-17

**Evidence source:** Stedi Support's written response received on 2026-12-17, supplied by the
project operator. This is a scoped evidence record; no vendor ticket number or full message headers
were supplied.

Stedi Support confirmed that:

- The outbound test transaction and its execution are present in Stedi's system beside the 277CA.
- Test-mode and production transaction results are returned separately.
- The account-specific presigned-download hostname for the current Engrace Stedi account is
  `stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com`.
- Stedi is checking whether that hostname will remain stable long term.
- Support asked for the historical List Transactions endpoint, query parameters, and Test or
  production key designation so it can identify the appropriate correction.
- The Stedi portal can show the submission and 277CA together in Test mode under claim
  `clm_01M9KQR42F0TF4C49QWFR2WHJJ`.

The hostname confirmation applies to the current account. Long-term stability remains unconfirmed.
The support response confirms that Stedi can locate the original outbound 837I; it does not prove
that ChartWarden has retrieved the original 837I bytes or the raw 277CA bytes.

## Synthetic transaction identifiers

| Identifier | Value | Meaning |
|---|---|---|
| Claim | Institutional 837I, Test mode | Synthetic submission |
| Portal claim ID | `clm_01M9KQR42F0TF4C49QWFR2WHJJ` | Stedi portal claim identifier |
| PCN / CLM01 | `CW261212001` | Synthetic claim control number |
| Service date | `2026-12-10` | Claim service date |
| Billed amount | `$213.21` | Synthetic billed amount |
| Payer | `06014` / Stedi payer `GXSZD` | Payer fields recorded with the synthetic submission |
| Inbound acknowledgment Core transaction | `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9` | Core transaction ID for the inbound 277 candidate |
| Acknowledgment file execution | `1613f670-8414-4db3-aec9-e30c2984cba6` | File execution ID associated with that candidate |
| Healthcare report transaction | `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9` | Transaction ID used in the Healthcare 277CA Report request and returned in report metadata |

The portal claim ID, Core transaction ID, file execution ID, and Healthcare report transaction ID
are distinct identifier fields. Here the Healthcare report transaction ID has the same string as
the inbound Core transaction ID; the file execution ID and portal claim ID remain different
identifiers. The report's successful retrieval does not establish retrieval of the raw 277CA X12 or
the original outbound 837I.

## Credential designation

The historical dedicated Test key reference was `chartwarden-stedi-api-key`. Its Test designation
is operator-confirmed in the existing approval record; this lot did not load or independently
verify a credential. The private journals record authenticated requests as `test-credential` or
`test-key`. No credential value or authorization header is included here.

## Recovered List Transactions requests

All four requests used `GET` against
`https://core.us.stedi.com/2023-08-01/transactions` and returned HTTP 200. Their query strings
below are source-derived serializations, not captured request URLs. The common time window is
`2026-12-11T23:34:39.759Z` through `2026-12-12T01:39:39.759Z`, derived from the recorded submission
attempt time `2026-12-11T23:39:39.759Z` (five minutes before, two hours after). Timestamp precision
is milliseconds; the source uses ISO 8601 UTC `Z` formatting. Parameter names retain their original
camel-case capitalization.

### Search 1 — initial outbound 837, element 127

- **Journal sequence and timestamp:** initial reconciliation request 1,
  `2026-12-12T01:09:45.617Z`.
- **Observed:** method, endpoint path, Test-credential designation, HTTP 200, and no exact original
  837 candidate on the first page.
- **Classification:** `PARTIALLY_RECOVERED`. The request URL and query were not logged. The first
  retained committed runner implementation is `d97d93b208caf89c477197fbde21d8ed00096b4c`, committed
  after this request; the invocation tree hash is unavailable.
- **Source-derived query string:**

```text
transactionSetId=837&direction=OUTBOUND&mode=test&businessIdentifier=CW261212001&elementId=127&from=2026-12-11T23%3A34%3A39.759Z&to=2026-12-12T01%3A39%3A39.759Z&pageSize=25
```

Decoded parameters: `transactionSetId=837`, `direction=OUTBOUND`, `mode=test`,
`businessIdentifier=CW261212001`, `elementId=127`, `from=2026-12-11T23:34:39.759Z`,
`to=2026-12-12T01:39:39.759Z`, and `pageSize=25`. No `pageToken` is present in this reconstruction.

### Search 2 — inbound 277 comparison, element 127

- **Journal sequence and timestamp:** initial reconciliation request 2,
  `2026-12-12T01:17:02.509Z`.
- **Observed:** method, endpoint path, Test-credential designation, HTTP 200, and one exact
  acknowledgment candidate matching the synthetic PCN. The candidate carried Core transaction ID
  `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9` and file execution ID
  `1613f670-8414-4db3-aec9-e30c2984cba6`.
- **Classification:** `PARTIALLY_RECOVERED`, for the same missing request URL and unpinned
  invocation-tree limitation as Search 1.
- **Source-derived query string:**

```text
transactionSetId=277&direction=INBOUND&mode=test&businessIdentifier=CW261212001&elementId=127&from=2026-12-11T23%3A34%3A39.759Z&to=2026-12-12T01%3A39%3A39.759Z&pageSize=25
```

Decoded parameters match Search 1 except `transactionSetId=277` and `direction=INBOUND`. No
`pageToken` is present in this reconstruction.

### Search 3 — repeated outbound 837, element 102

- **Journal sequence and timestamp:** reconcile-R1 request 6,
  `2026-12-12T04:57:32.528Z`.
- **Observed:** method, endpoint path, Test-key designation, HTTP 200, and no matching original
  candidate.
- **Classification:** `DETERMINISTICALLY_RECONSTRUCTED` from runner revision
  `66513080079e0b85ebfd7a3b4fea720b87ed25ad`, recorded search profile `PCN_element_102`, the
  submission attempt marker, and the URL builder's `URLSearchParams` insertion order. The journal
  still does not contain the literal URL.
- **Reconstructed query string:**

```text
transactionSetId=837&direction=OUTBOUND&mode=test&businessIdentifier=CW261212001&elementId=102&from=2026-12-11T23%3A34%3A39.759Z&to=2026-12-12T01%3A39%3A39.759Z&pageSize=25
```

Decoded parameters: `transactionSetId=837`, `direction=OUTBOUND`, `mode=test`,
`businessIdentifier=CW261212001`, `elementId=102`, `from=2026-12-11T23:34:39.759Z`,
`to=2026-12-12T01:39:39.759Z`, and `pageSize=25`. No `pageToken` is present.

### Search 4 — repeated outbound 837 without an element filter

- **Journal sequence and timestamp:** reconcile-R1 request 7,
  `2026-12-12T04:57:32.826Z`.
- **Observed:** method, endpoint path, Test-key designation, HTTP 200, and no matching original
  candidate.
- **Classification:** `DETERMINISTICALLY_RECONSTRUCTED` from runner revision
  `66513080079e0b85ebfd7a3b4fea720b87ed25ad`, recorded search profile `PCN_any_element`, the
  submission attempt marker, and the URL builder's `URLSearchParams` insertion order. The journal
  still does not contain the literal URL.
- **Reconstructed query string:**

```text
transactionSetId=837&direction=OUTBOUND&mode=test&businessIdentifier=CW261212001&from=2026-12-11T23%3A34%3A39.759Z&to=2026-12-12T01%3A39%3A39.759Z&pageSize=25
```

Decoded parameters: `transactionSetId=837`, `direction=OUTBOUND`, `mode=test`,
`businessIdentifier=CW261212001`, `from=2026-12-11T23:34:39.759Z`,
`to=2026-12-12T01:39:39.759Z`, and `pageSize=25`. Both `elementId` and `pageToken` are omitted.

These decoded parameters match Search 3 except `elementId` is omitted.

The source-derived requests include no payer, amount, provider, or service-date filter beyond the
PCN business identifier and the bounded `from`/`to` window. There are no other query parameters in
the retained builders.

### Pagination and counts

Each search profile made one List Transactions request with `pageSize=25`; the recorded request
sequence contains no follow-up page request and the reconstructed URLs omit `pageToken`. The
original response bodies and their `nextPageToken` fields were not retained, so the evidence does
not establish whether additional pages were available. The candidate counts above are exact
correlation counts, not the total number of `items` in each response.

## Test-mode discrepancy and remaining uncertainty

The retained request builders serialize `mode=test`; the first retained committed implementation
of the initial reconciliation runner also gated List Transactions URLs on that value before issuing
a request. The two later query strings deterministically include it. For the initial outbound 837
and inbound 277 requests, the request records do not contain a literal query string and the
execution tree was not hash-pinned, so the wire value cannot be independently verified from the
journal alone. The recorded key designation is Test, but that fact is separate from the query
parameter.

No demonstrated request-construction defect was found. Direction, transaction-set, business
identifier, element, time window, and first-page limits could affect discovery; no retained response
shows which filter excluded the outbound candidate. The time window includes the recorded
submission-attempt timestamp, but the original Stedi transaction's processing timestamp is not
available here. The actual reason the outbound candidate was not returned remains unknown.

## Artifact retrieval status

The structured 277CA Report response was retrieved and separately correlated to the inbound Core
transaction ID. The vendor response now confirms that the original outbound transaction exists in
Stedi, but no original outbound 837I bytes were retrieved and no raw 277CA bytes were retrieved.
There is no original-artifact digest equality proof. Do not treat the portal view, the transaction
list candidate, or the structured report as raw X12 recovery.

## STEDI-F2 download correction requirements

The vendor-confirmed hostname applies to this account today; long-term stability is still pending.
Any STEDI-F2 implementation must keep the hostname account-bound and exact, use HTTPS, retain the
existing strict path validation, and fail closed on an unexpected hostname or path. It must not use
a wildcard S3 or `amazonaws.com` allowlist, forward Stedi authorization headers to the storage
host, send cookies or unrelated credentials, or follow redirects without restriction. Bound
response sizes and timeouts, never log a presigned URL or signature, never reuse an expired URL, and
preserve the exact response bytes used for digest verification. STEDI-F1 does not change or activate
the production allowlist; STEDI-F2 was not started.

## Issue and PR scope assessment

Issue [#727](https://github.com/Engrace-Hospice/chartwarden/issues/727) asks for written answers to
Q14, Q16, and Q17, followed by a synthetic vendor Test run whose result is recorded while live
sending remains disabled. The written answers are filed in the December 9 record. The December 12
standalone synthetic 837I Test submission and correlated structured 277CA Report are recorded in
the approval record. Those satisfy the issue's stated answer and synthetic-run criteria; they do
not establish raw X12 retrieval, payer adjudication, or application-worker live dispatch. The issue
remains open pending owner review and the related qualification follow-up.

PR [#1301](https://github.com/Engrace-Hospice/chartwarden/pull/1301) remains Draft. Its application
worker implementation and qualification remain PR work. This lot does not dispatch that worker or
change the PR state. Raw original-837 retrieval, raw-277 retrieval, account-specific download-host
handling under STEDI-F2, Test ERA/835, NOE/NOTR, and payer/MAC routing are separate follow-up
qualifications; they are not evidence supplied by this document.

## Private support diagnostic package

The sanitized support diagnostic is outside Git at
`~/.local/share/chartwarden/private/stedi-20261209-confirmation/support/STEDI_LIST_TRANSACTIONS_DIAGNOSTIC_20261217.md`,
with directory mode `0700` and file mode `0600`. Its status is `STEDI_F1_SUPPORT_PACKAGE_PARTIAL`
because the first two request URLs were not captured and the invocation tree was not pinned. The
package includes only the available metadata and clearly labeled source-derived query strings.
It contains no credentials, authorization headers, cookies, session tokens, presigned URLs,
signatures, object paths, raw X12, real patient information, or local absolute filesystem paths.
It has not been uploaded or sent to Stedi.

No Stedi, Claim.MD, payer, or healthcare API request was made during STEDI-F1.

## STEDI-F2A continuation update (2026-12-17)

STEDI-F2A implemented and offline-qualified the account-bound presigned-download correction. The
current Engrace hostname is accepted only in the standalone Test reconciliation with the fixed
hostname mapping, the operator-confirmed `chartwarden-stedi-api-key` designation, and the exact
authorized file execution ID. Shared application discovery remains generic-host-only pending an
account-bound configuration contract. The long-term hostname stability question remains open.

F2A retrieved neither the raw inbound 277CA nor the original outbound 837I. The former structured
277CA report remains distinct from both raw artifacts. The F2B known-ack runner mode is prepared
with a maximum of one File Execution Input GET plus one validated storage GET, but it was not
executed and has no authorization in this record. F2C has direct-identifier and bounded Test
inventory discovery alternatives prepared; no discovery request was made. See the
[STEDI-F2A qualification record](./STEDI_F2A_SECURE_DOWNLOAD_QUALIFICATION.md) for implementation,
offline checks, and the invocation template.

## STEDI-F2C outcome update (2026-12-18)

The separate bounded outbound 837I campaign is recorded in
[`STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md`](./STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md). One authorized
Test-mode List Transactions GET returned a PCN-matching outbound 837 record whose processing time
or envelope controls did not match the protected submission. The runner stopped before selecting
an execution or requesting either File Execution Input or storage. No original 837I bytes were
recovered, and the reason for the correlation mismatch remains unresolved. No F2B request was
repeated; the F2C campaign made one GET and zero POSTs. The unqualified artifact-recovery paths
remain disabled, and PR #1301 remains Draft.
