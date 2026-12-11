# BIL-CH2-T1 single institutional Test claim approval record

**Record status:** `BIL_CH2_PREFLIGHT_BLOCKED`
**Dispatch approval:** **NOT GRANTED**
**Local written-evidence reference:** `STEDI-20261209` (repository reference, not a Stedi ticket)
**Vendor confirmation date:** 2026-12-09

This is a preflight record, not authorization to send. One explicitly authorized read-only payer
lookup was made. It returned HTTP 200, but the response sanitizer filtered the top-level `payer`
object before recursion, so no payer values were retained. The raw response was discarded and this
execution's one-request allowance is exhausted. No second request or claim POST was made.

## Account and credential

| Item | Current evidence |
|---|---|
| Intended account | Engrace Hospice Production account, per the operator's current portal confirmation and prior documented portal observation; the agent did not independently view the portal in this execution. |
| Key reference and mode | Operator confirms `wardenx-stedi-api` is the existing Test key for the intended Engrace account. This is operator-provided portal evidence, not independently re-attested by the agent. |
| Private configuration | Workspace `.env` is a symlink to `/home/jacob/.local/share/chartwarden/private/chartwarden.env`; target mode `0600`, private parent mode `0700`. Only relevant key names and nonempty Test-key presence were inspected; no value was printed. |
| Isolated process | The one GET ran with `env -i`, the existing `STEDI_TEST_API_KEY` loaded from that private file, `STEDI_API_KEY` unset, and Bun invoked with `--no-env-file`. The value was not placed in an argument, output, or repository file. |
| Current request | HTTP 200 at `2026-12-11T21:04:16.347Z`. This establishes a successful endpoint response only; it does not independently establish key mode or account identity. |
| Account authorization | Supported by the operator's portal confirmation for this explicitly authorized read-only preflight; no claim dispatch authorization follows from it. |

The workspace `.env` entry was preserved. Its target is the existing private runtime configuration,
not a credential copied into this checkout. The root `.dockerignore` excludes `.env`, `.env.*`, and
`**/.env*`; root Compose does not pass `STEDI_TEST_API_KEY` to the API or worker. The relevant key
consumers were reviewed, and the dedicated process received only the Test key. No key value was
printed, logged, placed in an argument, or added to a committed artifact. The isolated invocation
used `env -i` and `bun --no-env-file`; `STEDI_API_KEY` was absent. No credential was generated,
rotated, or relocated.

The key was available in the existing private configuration target with restrictive permissions. The
operator's portal confirmation associates it with the Test key reference above. No separate private
credential file was needed. The endpoint's HTTP 200 is not used as proof of this association. Do not
use the previously identified synthetic application personas while their password-rotation
requirement remains pending.

## Payer lookup

Authorized endpoint in the original conditional scope: `GET https://payers.us.stedi.com/2024-04-01/payer/GXSZD`
Request count in this execution: **1**, with no retry or redirect. HTTP status: **200**. Retrieval
timestamp: `2026-12-11T21:04:16.347Z`. Sanitized field paths observed in the response were
`payer.enrollment.transactionEnrollmentProcesses.institutionalClaim`, `payer.coverageTypes`,
`payer.operatingStates`, `payer.transactionSupport.professionalClaimSubmission`,
`payer.transactionSupport.dentalClaimSubmission`, and
`payer.transactionSupport.claimPaymentAdviceWithElectronicFundsTransfer`. The sanitizer rejected
the parent `payer` object before recursion, so none of these fields' values were retained. The raw
response was discarded; no second GET is authorized by this execution.

| Field | Written confirmation | Authenticated response |
|---|---|---|
| Stedi payer ID | `GXSZD` | Not captured by the defective sanitizer |
| Primary hospice payer ID | `06014` | Not captured by the defective sanitizer |
| Alias/display name | Medicare J6 Home Health and Hospice | Not captured by the defective sanitizer |
| Geography/program | Oregon; Medicare/J6 | Not captured by the defective sanitizer |
| Institutional claim support/enrollment | Written support permits a fictional RHC Test 837I before Medicare enrollment | Not captured; account/provider enrollment remains unknown |
| Claim payment/ERA | Test Payer ERA enrollment is separate from live Medicare ERA enrollment | Not captured |
| Real-time claim status | Written support says 276/277 is unavailable for `06014` | Not captured |
| Account-specific restrictions | Unknown | Not captured |

The payer identity and capabilities in the written-confirmation column remain vendor-written evidence
only. The authenticated response values were lost to the sanitizer defect; do not infer them from the
request path, HTTP 200, or written confirmation. A new explicitly authorized one-time GET using a
corrected sanitizer is required to capture and reconcile those values. Do not infer provider
enrollment or account-specific transaction capability from a payer-directory response.

## Offline artifacts

The prior general Oregon Part A `12M41` artifact is preserved at
`/home/jacob/.local/share/chartwarden/private/stedi-single-institutional-probe-20261209.x12`:
917 bytes, mode `0600`, SHA-256
`14401b8cd45ae55c7042601c7ae1eaecebfd5c67c58c7e533c97978543013318`. It is historical and must not
be reused for this hospice route.

The first `06014` candidate remains unchanged and is rejected:

| Property | Rejected candidate |
|---|---|
| Path | `/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261210.x12` |
| Size/mode | 930 bytes / `0600` |
| SHA-256 | `39b09089e15feed4d4b0698bada7cdea0f0aabce149e9a799b5713742b411684` |
| Defect | `IEA01` contained the run ID instead of group count `1`; `IEA02=000000901` did not match `ISA13=261211001`. |
| Independent parser | `extractX12SubmissionEvidence` rejected it with `CONTROL_MISMATCH`. |

The standalone probe builder and its regression were corrected offline. A new private artifact was
created without overwriting either earlier artifact:

| Property | Corrected candidate |
|---|---|
| Path | `/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261211.x12` |
| Size/mode | 922 bytes / `0600` |
| SHA-256 | `6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af` |
| Run/control number | `261211002` |
| CLM01 | `CW261211002` |
| Service date | 2026-12-10, elapsed on the qualification date |
| Claim | One institutional `005010X223A2` 837I; `ISA15=T`; payer `06014`; RHC revenue `0651`; claim and line charge `$213.21`. |
| Envelope checks | `GS06=GE02=261211002`; `ST02=SE02=261211002`; `SE01=27`; `GE01=1`; `IEA01=1`; `IEA02=ISA13=261211002`. |
| Independent parser | Accepted as one 837I claim with expected control and PCN. |

The source fixture is synthetic and is in the synthetic-identifier registry; its focused PHI scan was
clean. The two previous artifact files were re-hashed before generation and retain their recorded
digests. The new digest is accepted by `STEDI_CONTRACT_APPROVED_ARTIFACT_SHA256`; no authorization
flags were set and the artifact has no dispatch approval.

## Renderer scope and runner controls

The defect was isolated to `buildStediSingleInstitutionalProbe`. The authoritative X12 writer,
`packages/x12-837-client/src/x12/writer.ts::wrapTransaction`, emits `GE*1*<GS06>` and
`IEA*1*<ISA13>`. The M23 claim builder calls this writer, and its golden 837I plus focused loader
regression passed. No production renderer change was needed.

The narrow runner accepts only the institutional Raw X12 scope and at most one POST per invocation,
requires Test and operator gates, refuses redirects/unexpected destinations, and records sanitized
outcomes. Its attempt store is in-memory, so the limit is not durable across process restarts; it has
no machine-enforced approval expiry or revocation. A timeout or connection loss is uncertain: do not
restart or resend without separate authorized reconciliation.

The runner now requires the exact `STEDI_CONTRACT_APPROVED_ARTIFACT_SHA256` and compares it to the
prepared bytes before transport. The no-env runner invocation accepted the corrected digest but
returned sanitized `NOT_RUN` with `test_key_missing`, missing synthetic-only confirmation, missing
Test-mode attestation, missing operator authorization and missing authorization reference. It
reported `liveSendingEnabled: false`, exit 2. No request occurred.

Focused verification passed 122 tests across five files; two vendor-gated tests were skipped. The
targeted `x12-837-client` typecheck and changed-file Biome check passed. The repository M23 loader
test passed as part of that run. No migration or production configuration change was made.

## Dispatch approval fields

The following is the exact proposed Test transaction shape, not dispatch authorization. Approval
remains **NOT GRANTED**. The operator has confirmed the account/key association for the preflight,
but authenticated `GXSZD` metadata was not captured because of the sanitizer defect.

| Approval field | Value/status |
|---|---|
| Account/key | Operator-confirmed intended Engrace account; Test key reference `wardenx-stedi-api`; loaded from existing private configuration for the authorized GET. |
| Payer | `GXSZD` / `06014` per written confirmation; response HTTP 200, metadata values not captured. |
| Written evidence | 2026-12-09 / local reference `STEDI-20261209` (not a vendor ticket). |
| Exact artifact | Corrected private path above; SHA-256 `6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af`; CLM01 `CW261211002`. |
| Service date | 2026-12-10; synthetic-only. |
| Endpoint | `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission` |
| Maximum POST requests | One; no automatic retry. |
| Expected evidence | A Test receipt and later clearinghouse-stage 277CA only; neither is payer adjudication or CMS acceptance. |
| Capture | Protected result file, mode `0600`; sanitized response class and correlation only. |
| Expiry/revocation | Not machine-supported. Any future action needs a fresh, one-run human authorization. |
| Final dispatch approval | **NOT GRANTED** |

No claim POST was authorized or made. The single authorized GET is complete, but the sanitizer defect
means payer metadata reconciliation is incomplete. A new explicit authorization is required before
another one-time GET with a corrected allowlist can be made. Any claim POST requires a further
explicit approval after payer metadata and all dispatch prerequisites are reviewed.
