# STEDI-F2B raw 277CA retrieval — 2026-12-17

**Disposition:** `STEDI_F2B_RETRIEVAL_BLOCKED` before this invocation made any external request.
The pre-existing one-use journal already records a reserved `input_277` GET with no HTTP result.
It was preserved and not resumed, replaced, or bypassed. No raw acknowledgment was qualified in
this continuation.

## Authorization and scope

The operator explicitly authorized up to two read-only GET attempts using the dedicated Stedi Test
credential for the intended Engrace account, limited to file execution
`1613f670-8414-4db3-aec9-e30c2984cba6`, synthetic claim `CW261212001`, and a validated download from
`stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com`. No additional POST,
discovery, report request, production key, enrollment change, financial operation, worker, database,
or persistent qualification environment was authorized or used.

The historical credential designation `chartwarden-stedi-api-key` is operator-confirmed. The
operator's current authorization also identifies the intended Engrace account. No Stedi account UUID
or independent account-identity check is present in the retained evidence, so the account binding
is recorded as operator-confirmed rather than independently established.

## Starting state and preservation

- Repository: `/home/jacob/Desktop/Programmation/WardenX/wardenx`.
- Branch: `feat/billing-stedi-test-qualification`.
- Starting HEAD and source/runner HEAD at the refusal: `c568a8b80e07703eea182a9a285eb69acc774bf3`.
- The four unpublished Stedi commits, published PR #1301 checkpoint ancestry, Billing Access branch
  `1986b0cbfb85d849cb0e4d0ac79660f253e5c0ec`, protected E2E branch
  `66fe8992afb86fcb525276bf9e5e4025d51b0475`, and three pre-existing stashes were preserved.
- PR #1308 and its associated work were not accessed or changed. No remote PR or issue state was
  read or changed. No push, merge, or rebase occurred.

## Offline preflight and credential boundary

The existing `--known-ack-input-only` mode was inspected. It permits only `input_277` and
`download_277`, sets a two-GET maximum, binds the acknowledgment execution ID and credential
designation, uses manual redirect handling for the Core response, and routes a storage GET only
through the account-bound URL validator. The storage request is unauthenticated with empty explicit
headers, omitted credentials/referrer, no redirects, a 15-second timeout, and a one-MiB body cap.
The runner does not request the structured report or perform discovery in this mode.

The runner's existing private credential loader reads the private configuration file referenced by
the checkout's `.env` symlink, rejects a configured `STEDI_API_KEY`, and extracts one
`STEDI_TEST_API_KEY`. It reads that file as text but does not source it into the shell environment or
copy other entries to `process.env`. The preflight stopped before the credential loader, so no
credential value was loaded. It ran with a minimal process environment, `BUN_OPTIONS=--no-env-file`,
Bun `--no-env-file`, and no proxy variables.

The prepared preflight invocation returned:

```text
Stedi read-only reconciliation stopped safely (Error): one-use reconciliation state is incomplete or already consumed.
```

The runner reported that its F2B one-use state already existed and failed validation. The state was
read only to distinguish a prior recorded request from this invocation; no state file was changed.

## Request accounting

The preserved F2B journal records one reserved request:

| Sequence | Operation | Timestamp (UTC) | Result |
|---:|---|---|---|
| 4 | `GET input_277` for the approved execution at `core.us.stedi.com` | `2026-12-17T15:32:25.835Z` | `request_attempt` recorded; HTTP status is null and outcome remains `attempting` |

This record was present before the authorized invocation. It consumes the runner's one-use F2B
state; whether that interrupted request reached Stedi cannot be established from the journal. The
three earlier reconciliation GET records remain historical and unchanged. This invocation made
**zero** external GET attempts; no second invocation was made. New POST count is **zero**; the
historical ambiguous POST marker was not modified.

Because an attempt is already reserved and its result is unknown, the authorized run stopped without
using the remaining nominal GET allowance. The journal and append-only log remain mode `0600`, and
the private F2B evidence directory remains mode `0700` and empty. No raw bytes were downloaded or
overwritten.

## Evidence and correlation status

- Raw download: not performed by this invocation; no raw digest or byte count was produced.
- Envelope completeness and raw X12 parsing: not evaluated.
- Claim-level correlation and raw-versus-structured status consistency: not evaluated.
- Existing structured 277CA report: not fetched or modified. Its previously recorded SHA-256 remains
  `a811a4f8456fe272baaf7933d237a3f390b83e86858afd2b6ac7e13ffcb6ef52`; prior receiver, claim, and
  rejection findings remain in the T1 approval record.
- No inconsistency was assessed because no raw artifact was retrieved.
- Original outbound 837I byte retrieval remains outstanding.

This blocked run establishes no Medicare acceptance or adjudication, payment, ERA receipt, genuine
application-worker dispatch, or production enrollment. It made no database writes and changed no
claim, submission, remittance, ledger, or financial event.

## Recovery boundary

Do not resume or reset the existing one-use journal. A separately bounded continuation, with its
own journal, authorization, and request budget, is documented in
[`STEDI_F2B_R1_RAW_277CA_RECOVERY.md`](./STEDI_F2B_R1_RAW_277CA_RECOVERY.md). Its fresh approval is
recorded there; its one runner invocation stopped before external egress, with no R1 GET. Do not
retry it or open another recovery campaign. STEDI-F2C and application-worker qualification remain
out of scope.
