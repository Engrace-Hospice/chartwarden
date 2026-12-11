# BIL-CH2-T1 single institutional Test claim approval record

**Record status:** `BIL_CH2_PREFLIGHT_BLOCKED`
**Dispatch approval:** **NOT GRANTED**
**Local written-evidence reference:** `STEDI-20261209` (repository reference, not a Stedi ticket)
**Vendor confirmation date:** 2026-12-09

This is a preflight record for review, not authorization to send. The only external operation
permitted by the current task was the read-only payer lookup. It was not attempted: the current
private environment did not expose `STEDI_TEST_API_KEY`, and current Test-mode/account binding could
not be verified through the Stedi-controlled portal. No Stedi HTTP request was made.

## Account and credential

| Item | Current evidence |
|---|---|
| Intended account | Engrace Hospice Production account, per prior operator record; current account binding not reverified. |
| Prior key reference | `wardenx-stedi-api`, recorded in the 2026-12-09 runbook from a prior portal observation; historical, not current verification. |
| Current Test designation | `NOT VERIFIED` in this preflight. A payer API response cannot establish key mode. |
| Current credential availability | `STEDI_TEST_API_KEY` absent from the process environment. No credential file/reference appeared among the inspected `*stedi*` private files. No value was printed or accessed. |
| Production fallback | `STEDI_API_KEY` absent from the process environment. The dedicated runner refuses a non-test fallback variable and a live platform binding. |
| Operator authorization to use this account | `NOT ESTABLISHED` from current portal evidence; the task's authorization is conditional on this identity check. |

Do not use the previously identified synthetic application personas while their password-rotation
requirement remains pending.

## Payer lookup

Authorized endpoint: `GET https://payers.us.stedi.com/2024-04-01/payer/GXSZD`
Request count and destination in this preflight: **0**.
HTTP status and retrieval timestamp: **not available; no request made**.

| Field | Expected from written confirmation | Authenticated response |
|---|---|---|
| Stedi payer ID | `GXSZD` | Not retrieved |
| Primary hospice payer ID | `06014` | Not retrieved |
| Alias and display name | Medicare J6 Home Health and Hospice | Not retrieved |
| Geographic and program metadata | Oregon; Medicare/J6 | Not retrieved |
| Institutional claim support/enrollment requirement | Written support says a fictional RHC Test 837I may precede Medicare enrollment | Not retrieved; account/provider enrollment status remains unknown |
| Claim payment/ERA support | Test Payer ERA is separate from live Medicare ERA enrollment | Not retrieved |
| Real-time claim status | Written support says 276/277 unavailable for `06014` | Not retrieved |
| Account-specific restrictions | Unknown | Not retrieved |

The payer identity above is vendor-written evidence only, not authenticated payer-directory metadata.
Stop if the future response disagrees with `STEDI-20261209` or exposes an unexpected account
restriction. Do not infer active institutional enrollment from the directory response.

## Offline artifact inspection

Candidate file (private, mode `0600`):

`/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261210.x12`

| Check | Result |
|---|---|
| Size | 930 bytes |
| SHA-256 | `39b09089e15feed4d4b0698bada7cdea0f0aabce149e9a799b5713742b411684` |
| Exact output of current checked-in synthetic fixture builder | Yes |
| Institutional X12 version | `005010X223A2` |
| ISA15 | `T` |
| Payer loop | One payer NM1; NM109 is `06014` |
| Claim | One; CLM01 is `CW261211001` |
| Service date | 2026-12-10, elapsed by the 2026-12-11 qualification date |
| RHC service line | One, revenue code `0651`; line charge and claim charge both `$213.21` |
| Synthetic identity indicators | Billing NPI uses the documented synthetic value; the MBI-shaped value is in the repository synthetic-identifier registry. Values were not printed. |

**Structural blocker:** the builder currently writes the run ID into `IEA01`, which is the functional
group count, instead of `1`. It leaves `IEA02` at `000000901`, which does not match `ISA13` / the
interchange control number `261211001`. The checked-in unit test currently asserts the same incorrect
IEA field. Do not use this candidate for a Test POST.

Required correction before a replacement artifact can be reviewed: set `IEA01` to the actual group
count (`1` for this one-group file), set `IEA02` to the matching nine-digit interchange control
number, and update the test to assert both positions. Then regenerate a new private artifact, verify
its complete structural and synthetic-data properties, calculate a new digest, and prepare a fresh
approval record. The repository's `extractX12SubmissionEvidence` rejected this exact candidate with
`CONTROL_MISMATCH` because `IEA02` does not match `ISA13`. Do not alter or overwrite the current
candidate during this preflight.

The previous `12M41` artifact and digest remain preserved and must not be reused.

## Runner review and local correction

The existing runner restricts the single-probe scope to the institutional Raw X12 path and one POST
per invocation, requires Test usage and operator gates, refuses redirects/unexpected destinations,
and stores a sanitized outcome. The contract uses an in-memory attempt store, so that one-POST guard
does not persist across process invocations. It does not implement approval expiry or a revocation
field. A fresh one-run operator approval must be supplied for every invocation; withholding the key
and authorization variables prevents a new invocation. A timeout or connection loss is an uncertain
outcome: do not restart the runner or resend until a separate authorized reconciliation decision.

The previous runner compared a supplied file with the current fixture builder but did not require an
independently approved digest. A local change adds the runner-only
`STEDI_CONTRACT_APPROVED_ARTIFACT_SHA256` requirement and compares the exact bytes against that value
before transport. It does not grant dispatch permission. The actual digest input and final operator
authorization variables remain unset.

The runner's existing `STEDI_CONTRACT_VENDOR_CONFIRMATION_REF` can use `STEDI-20261209` to refer to
the retained written response; this local identifier is not described as a vendor ticket.

Focused verification: the probe, gate, intercepted sandbox-contract and transport suites passed
86 tests across four files; two vendor-gated tests were skipped. The dedicated runner was also
invoked with Test credential and authorization variables absent. It produced a sanitized
`NOT_RUN` artifact (exit 2, `liveSendingEnabled: false`) and made no request. Its missing-gate
reasons included the approved digest, key-mode attestation, operator authorization, and an existing
platform clearinghouse binding. This is a fail-closed runner result, not evidence of vendor access.

## Dispatch approval fields

These fields describe the eventual narrow action. Approval remains **NOT GRANTED** and the record is
not dispatch-ready while account/key verification, authenticated payer metadata, and artifact
correction are outstanding.

| Approval field | Value/status |
|---|---|
| Authorized account and Test credential reference | Current verification pending; prior `wardenx-stedi-api` portal observation is historical only. |
| Verified payer metadata | Pending the authorized `GXSZD` GET. |
| Vendor confirmation date/reference | 2026-12-09 / local reference `STEDI-20261209`. |
| Artifact path/digest and CLM01 | Candidate values above; rejected pending IEA correction and fresh digest. |
| Service date | 2026-12-10; past date, synthetic-only. |
| Endpoint | `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission` |
| Maximum POST requests | One; no automatic retry; unexpected route or redirect refused. |
| Expected response | Sanitized Test-mode claim receipt; a later Test 277CA is clearinghouse-stage evidence only, not adjudication or CMS acceptance. |
| Evidence capture | Protected result file, mode `0600`; record status, sanitized response class and receipt correlation without raw payload or credentials. |
| Expiry/revocation | Runner has no expiry/revocation support. Use one-run approval; withhold key and flags after that run. An uncertain result stays held pending reconciliation. |
| Final dispatch approval | **NOT GRANTED** |

## Next actions

1. Reconcile the IEA trailer builder and regression. Create a new private artifact and recompute its
   digest; do not reuse this candidate's digest for dispatch.
2. Reestablish current Test-key designation and Engrace account binding through the Stedi-controlled
   portal, then resolve the same key through the approved private mechanism. Never place it in Git,
   shell history, command output or result artifacts.
3. Under the task's separate read-only authorization, make exactly one `GET` for `GXSZD` with the
   dedicated Test key, redirects disabled and no retries. Preserve only an allowlisted sanitized
   result and compare it to the written response.
4. Prepare and review a new exact-digest approval record. Request a separate operator authorization
   before any claim POST. No POST is authorized by this record.
