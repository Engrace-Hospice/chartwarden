# STEDI-F2B-R1 separately authorized raw 277CA recovery — 2026-12-17

**Disposition:** `STEDI_F2B_R1_AWAITING_APPROVAL`. Offline diagnosis and a separately bounded
campaign are prepared. No R1 external request has been made, and the Test credential has not been
loaded. A fresh explicit operator approval naming this campaign is still required before egress.

## Scope and target

This is a one-use, read-only recovery attempt for the existing synthetic institutional claim only:

- PCN `CW261212001`; service date `2026-12-10`; billed amount `$213.21`; payer `06014`.
- Known inbound Core transaction `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9`.
- Exact File Execution Input ID `1613f670-8414-4db3-aec9-e30c2984cba6`.
- Account: intended Engrace Stedi Test account; credential reference
  `chartwarden-stedi-api-key`; Test designation is operator-confirmed.
- Only allowed storage host:
  `stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com`.
- Maximum two GET attempts: the exact Core input followed, only after a valid redirect, by one
  account-bound presigned download.

The historical evidence has no independently verified Stedi account UUID. The R1 campaign records
operator-confirmed account provenance and does not claim independent account identity verification.
It does not permit a claim POST, report fetch, transaction discovery, original outbound 837I fetch,
production key, worker, database, enrollment, or financial operation.

## Previous F2B authorization and bounded offline diagnosis

The consumed F2B journal is preserved without edits. Its journal SHA-256 is
`eae32431af6707adcc8760c5f635a8413e1fc4b77cb8256ea2bc5d73e20d1427`; append-only log SHA-256 is
`6d53a739349a9b6679061a9a92642d5035f6ea420b989646dee9b581b7028f1c`; lock SHA-256 is
`acc2513716e686410e4a79a24bde3bcb981cf108e7172e314834902ac0fdc203`.

The journal retains one reserved `input_277` GET at `2026-12-17T15:32:25.835Z`, sequence 4, with
HTTP status unavailable and outcome `attempting`. The append-only log has the reservation but no
response, network-error, or completion record. The old lock contains the campaign and start time,
but no process identifier. The old F2B protected output directory is empty. A bounded process check
found no active reconciliation runner. No retained runner-exit or transport error evidence was
found. Since the runner durably reserves immediately before calling `fetch`, the available record
cannot establish whether transport invocation occurred; the old attempt remains consumed and its
wire outcome unknown.

The existing structured report is reused locally, not requested again. Its retained file is
`stedi-r1-reconcile-r1/retrieved-277ca-report.json` under the private evidence directory, with mode
`0600`, size 2,220 bytes, and SHA-256
`a811a4f8456fe272baaf7933d237a3f390b83e86858afd2b6ac7e13ffcb6ef52`. It previously parsed as
correlated evidence for this synthetic claim. No credential values were inspected or loaded during
the offline diagnosis.

## Independent R1 campaign

Campaign ID: `STEDI-F2B-R1-RAW-277-RECOVERY-20261217-01`.

The existing reconciliation runner now has the dedicated
`--f2b-r1-known-ack-recovery` mode. It has its own one-use journal, lock, append-only request log,
and protected output directory at `stedi-f2b-r1-raw-277-recovery` under
`~/.local/share/chartwarden/private/stedi-20261209-confirmation/`. The R1 state is distinct from
the consumed F2B state. The initial R1 journal links the predecessor campaign and exact consumed
journal digest. Exclusive creation of the campaign lock and state refuses replay or concurrent
execution; request attempts are durably recorded before transport, and every failed or ambiguous
request consumes the same two-GET budget.

The request allowlist accepts only GET for the exact known Core execution input and the F2A-validated
account-bound download on the host above. The existing downloader retains HTTPS, exact host and
`/write/input/{opaque-key}` validation, signed query preservation, explicit empty storage headers,
omitted credentials/referrer, rejected secondary redirects, 15-second timeout, and one MiB limit.
Discovery, report requests and outbound 837I input are refused in this mode. The structured report
is read from the existing local evidence file and compared offline with the recovered raw bytes.
This path does not read the retained outbound 837I artifact. Envelope completeness is recorded
separately from raw X12 parsing and report correlation, including ISA/IEA, GS/GE, and ST/SE counts,
controls, and declared segment counts.

The runner still requires `BUN_OPTIONS=--no-env-file` and `bun --no-env-file`, cleared Stedi key and
proxy variables, and the existing dedicated private Test-key resolver. It rejects a production
credential in the private configuration and does not source the workspace `.env` into the shell.
No genuine credential is to be loaded before the fresh R1 approval.

## Accounting and remaining qualification

| Record | GET attempts | POST attempts | Outcome |
|---|---:|---:|---|
| Earlier reconciliation journal | 3 | 0 | Historical reads retained |
| Consumed F2B reservation | 1 reserved; wire outcome unknown | 0 | Preserved as `attempting` |
| New F2B-R1 campaign so far | 0 | 0 | Awaiting fresh approval |

No raw X12 bytes were retrieved by R1 at this checkpoint. Raw digest/byte count, interchange
completeness, parser result, claim correlation, status consistency, and any material differences
remain pending. The existing structured status evidence is not evidence of Medicare acceptance,
adjudication, payment, ERA receipt, or application-worker dispatch. The original outbound 837I
retrieval remains outstanding, and the ambiguous POST marker is unchanged.

Starting repository HEAD: `2f2e54a044118d7801f05c679db0442c51edce3a` on
`feat/billing-stedi-test-qualification`. Code/test/documentation commit and focused verification are
recorded with the final offline preparation. No push, merge, PR change, issue closure, database
access, or deployment is part of this lot.

After offline checks, the only remaining human action for R1 is a fresh explicit approval naming the
campaign ID, intended account, dedicated Test credential reference, exact execution ID, exact
storage host, two-GET maximum, and raw acknowledgment retrieval purpose. Approval of the earlier
F2B campaign does not authorize R1. If R1 is later approved, run the existing mode once and stop on
any preflight or request refusal; do not open another recovery campaign automatically.
