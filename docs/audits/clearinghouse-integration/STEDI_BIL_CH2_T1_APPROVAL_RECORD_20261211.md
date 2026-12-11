# BIL-CH2-T1 single institutional Test claim approval record

**Record status:** `BIL_CH2_PREFLIGHT_BLOCKED`
**Dispatch approval:** **NOT GRANTED**
**Local written-evidence reference:** `STEDI-20261209` (repository reference, not a Stedi ticket)
**Vendor confirmation date:** 2026-12-09

This is a preflight record, not authorization to send. The operator's latest instruction explicitly
prohibited all Stedi GET and POST requests in this execution. No Stedi HTTP request was made.

## Account and credential

| Item | Current evidence |
|---|---|
| Intended account | Engrace Hospice Production account, per the prior operator portal observation; not reverified in this execution. |
| Prior key reference | `wardenx-stedi-api`, recorded from the 2026-12-09 portal observation; historical, not current verification. |
| Current Test designation | `NOT VERIFIED`; no current portal review. |
| Workspace shell | Neither `STEDI_TEST_API_KEY` nor `STEDI_API_KEY` was present in the inherited shell environment. |
| Ignored workspace `.env` | Defines `STEDI_TEST_API_KEY` and `CLEARINGHOUSE_VENDOR`; values were not read or printed. This is not treated as verified account binding or as the documented approved private credential source. |
| No-env runner check | A direct `bun --no-env-file` invocation reported `test_key_missing`; the corrected artifact digest was accepted by the gate, but authorization and Test-mode attestations were absent. It returned `NOT_RUN`, `liveSendingEnabled: false`, exit 2. |
| Production fallback | `STEDI_API_KEY` was absent from the shell and root `.env`; the runner refuses this fallback. |
| Account authorization | Not established from current portal evidence. |

Bun automatically loads `.env` unless `--no-env-file` is used. An initial fail-closed wrapper check
under `bun run` therefore had the `.env` variable available, but lacked authorization and returned
`NOT_RUN`; it made no request. Subsequent verification used `bun --no-env-file`. No credential value
was read or printed by the operator agent, copied, or used for a network operation. Earlier Bun-based
offline tests and local artifact preparation may also have had the `.env` variable in their process
environment; those tests used controlled transport, and the focused suite was rerun with
`--no-env-file` (122 passed, two vendor-gated skips).

The runbook records only a generic “private configuration” mechanism and does not identify its
secret-store locator or retrieval command. To make the existing key available for a future
separately authorized preflight, the account owner must (1) confirm `wardenx-stedi-api` is still a
Test key under the intended Engrace account in Stedi's portal, then (2) use the existing approved
private secret store outside the checkout to inject that same key as `STEDI_TEST_API_KEY` into the
single isolated process environment, without putting it in `.env`, a command argument, shell history,
or output. Keep `STEDI_API_KEY` unset and run Bun with `--no-env-file`. The exact private-store
locator is not in the repository record and must be supplied by the operator; no other credential
location was searched. Do not rotate or generate a key for this purpose.

Do not use the previously identified synthetic application personas while their password-rotation
requirement remains pending.

## Payer lookup

Authorized endpoint in the original conditional scope: `GET https://payers.us.stedi.com/2024-04-01/payer/GXSZD`
Request count in this execution: **0**. HTTP status and retrieval timestamp: **not available**.

| Field | Written confirmation | Authenticated response |
|---|---|---|
| Stedi payer ID | `GXSZD` | Not retrieved |
| Primary hospice payer ID | `06014` | Not retrieved |
| Alias/display name | Medicare J6 Home Health and Hospice | Not retrieved |
| Geography/program | Oregon; Medicare/J6 | Not retrieved |
| Institutional claim support/enrollment | Written support permits a fictional RHC Test 837I before Medicare enrollment | Not retrieved; account/provider enrollment remains unknown |
| Claim payment/ERA | Test Payer ERA enrollment is separate from live Medicare ERA enrollment | Not retrieved |
| Real-time claim status | Written support says 276/277 is unavailable for `06014` | Not retrieved |
| Account-specific restrictions | Unknown | Not retrieved |

The payer identity and capabilities above remain vendor-written evidence only. Do not infer provider
enrollment or account-specific transaction capability from a future payer-directory response.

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
remains **NOT GRANTED** while the account/key portal verification and authenticated `GXSZD` metadata
are outstanding.

| Approval field | Value/status |
|---|---|
| Account/key | Intended Engrace account; existing Test key reference `wardenx-stedi-api`, pending current portal verification and private injection. |
| Payer | `GXSZD` / `06014` per written confirmation; authenticated response pending. |
| Written evidence | 2026-12-09 / local reference `STEDI-20261209` (not a vendor ticket). |
| Exact artifact | Corrected private path above; SHA-256 `6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af`; CLM01 `CW261211002`. |
| Service date | 2026-12-10; synthetic-only. |
| Endpoint | `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission` |
| Maximum POST requests | One; no automatic retry. |
| Expected evidence | A Test receipt and later clearinghouse-stage 277CA only; neither is payer adjudication or CMS acceptance. |
| Capture | Protected result file, mode `0600`; sanitized response class and correlation only. |
| Expiry/revocation | Not machine-supported. Any future action needs a fresh, one-run human authorization. |
| Final dispatch approval | **NOT GRANTED** |

No claim POST was authorized or made. The exact credential locator, current Test-key designation,
account binding and authenticated `GXSZD` metadata remain prerequisites for another separately
authorized preflight. Any claim POST requires a further explicit approval after those checks.
