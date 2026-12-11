# BIL-CH2-T1 single institutional Test claim approval record

**Current disposition:** `BIL_CH2_T1_REJECTED`
**T1 dispatch approval:** Granted for one exact POST and consumed by that attempt.
**Further dispatch approval:** **NOT GRANTED**
**Local written-evidence reference:** `STEDI-20261209` (repository reference, not a Stedi ticket)
**Vendor confirmation date:** 2026-12-09

The exact one-POST authorization produced a correlated clearinghouse-stage rejection. No retry,
poll, or additional Stedi API request was made. The response is not Medicare acceptance, adjudication,
or financial evidence. The historical pre-dispatch snapshot below is retained without rewriting its
then-current findings.

## Historical pre-dispatch snapshot (before the T1 authorization)

**Historical record status:** `BIL_CH2_PREFLIGHT_BLOCKED`
**Historical dispatch approval:** **NOT GRANTED**

At this preflight checkpoint, two separately authorized read-only payer lookups had been made, one
per preflight execution. The first returned HTTP 200 but its sanitizer dropped the nested payer
values. The second returned HTTP 200 and the corrected typed sanitizer captured the allowlisted
metadata below. That metadata conflicted with the written Oregon route confirmation. No claim POST
had yet been authorized or made at that checkpoint.

## Account and credential

| Item | Pre-dispatch evidence |
|---|---|
| Intended account | Engrace Hospice Production account, per the operator's confirmation; the agent did not independently view the portal. |
| Credential actually used | `chartwarden-stedi-api-key`, per the operator's correction. `wardenx-stedi-api` is a separate portal key and was not used for this qualification. The earlier runbook entry conflating the key references is superseded; the historical portal observation that the separate key exists is retained. |
| Test designation and provenance | The operator confirmed the exact `chartwarden-stedi-api-key` is Test-designated for the intended Engrace account and that the private `STEDI_TEST_API_KEY` value maps to it. This human confirmation is independent of the portal TEST toggle and HTTP response; it was not independently re-attested by the agent. |
| Private configuration | Workspace `.env` is a symlink to `/home/jacob/.local/share/chartwarden/private/chartwarden.env`; target mode `0600`, private parent mode `0700`. Only relevant key names and nonempty Test-key presence were inspected; no value was printed. |
| Isolated process | Both lookups used an isolated environment with only the existing `STEDI_TEST_API_KEY`, `STEDI_API_KEY` unset, and Bun invoked with `--no-env-file`. The secret was not placed in an argument, output, or repository file. |
| First lookup | HTTP 200 at `2026-12-11T21:04:16.347Z`; its sanitizer dropped the `payer` object, so the raw response was discarded and no values were retained. |
| Current lookup | Exactly one GET returned HTTP 200 at `2026-12-11T21:42:42.265Z`; corrected sanitizer captured the allowlisted payer metadata below. This response is payer-directory evidence only and does not prove account-specific provisioning. |
| Account authorization | The operator authorized this read-only payer lookup and confirmed the exact key identity; this does not authorize claim dispatch. |

The workspace `.env` entry was preserved. Its target is the existing private runtime configuration,
not a credential copied into this checkout. The root `.dockerignore` excludes `.env`, `.env.*`, and
`**/.env*`; root Compose does not pass `STEDI_TEST_API_KEY` to the API or worker. The relevant key
consumers were reviewed, and the dedicated process received only the Test key. No key value was
printed, logged, placed in an argument, or added to a committed artifact. The isolated invocation
used `env -i` and `bun --no-env-file`; `STEDI_API_KEY` was absent. No credential was generated,
rotated, or relocated.

The key was available in the existing private configuration target with restrictive permissions.
The operator's key-specific confirmation associates it with `chartwarden-stedi-api-key`; the separate
`wardenx-stedi-api` reference in the earlier preflight note was incorrect for the credential used.
No separate private credential file was needed. Neither HTTP 200 response is used as proof of key
mode or provenance. Do not use the previously identified synthetic application personas while their
password-rotation requirement remains pending.

## Payer lookup

Authorized endpoint: `GET https://payers.us.stedi.com/2024-04-01/payer/GXSZD`. This execution made
exactly **one** request with no retry and redirects refused. HTTP status: **200**. Retrieval timestamp:
`2026-12-11T21:42:42.265Z`. The first request at `2026-12-11T21:04:16.347Z` is retained as historical
evidence: it also returned 200, but its sanitizer discarded the nested values. The current result was
captured by the typed allowlist parser, validated against the documented response shape, and stored
below. No raw response or credential was persisted.

| Field | December 9 written confirmation | Authenticated payer-directory response, 2026-12-11T21:42:42.265Z |
|---|---|---|
| Stedi payer ID | `GXSZD` | `GXSZD` (matched) |
| Primary payer ID | `06014` | `06014` (matched) |
| Display name | Medicare J6 Home Health and Hospice | California Home Health And Hospice (Medicare California Part A) (conflict) |
| Aliases and names | Oregon hospice route; `12M41` is the general Oregon Part A record | Aliases `06014`, `1947`; names `HH+H Region D`, `Noridian (NHS) - California` |
| Geography and programs | Oregon; Medicare/J6 | Operating state `CA`; program `MEDICARE` (geographic/name conflict) |
| Coverage types | Not specified | `dental`, `medical` |
| Institutional claim support | Written support permits a fictional RHC Test 837I before Medicare enrollment | `ENROLLMENT_REQUIRED`; `ptanRequired=true`; institutional enrollment process `MULTI_STEP`, `WEEKS`; `requestedEffectiveDate` absent |
| Claim payment / ERA | Test Payer ERA enrollment is separate from live Medicare ERA enrollment | `ENROLLMENT_REQUIRED`; process `MULTI_STEP`, `WEEKS`; aggregation preferences and requested effective date absent |
| Real-time claim status | Written support says 276/277 is unavailable for `06014` | `NOT_SUPPORTED` (matches the written limitation) |
| Account-specific enrollment/provisioning | Not established by written payer capability statement | Not established by this payer-directory response |

The Stedi ID and primary payer ID match, but the returned display name, aliases/names, and operating
state identify California rather than the written Oregon J6 hospice route. Treat this as an unresolved
payer-identity discrepancy; do not silently choose either source or dispatch the artifact. The
directory's `ENROLLMENT_REQUIRED` support statuses and enrollment-process metadata are not account- or
provider-specific. Written Test-mode permission before Medicare enrollment does not itself establish
whether Stedi transaction enrollment is needed for this account's Test workflow. The absent optional
`requestedEffectiveDate` and aggregation preferences remain unknown, not negative support. Stedi's
Retrieve Payer contract describes a payer record with aliases, supported use cases, transaction types,
and enrollment-process details; it is not account-specific provisioning evidence
([official API documentation](https://www.stedi.com/docs/healthcare/api-reference/get-payer)).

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

## Historical pre-T1 dispatch approval fields

The following is the exact proposed Test transaction shape, not dispatch authorization. Approval
remains **NOT GRANTED** because the authenticated payer-directory record conflicts with the written
Oregon route and account/provider transaction enrollment remains unverified.

| Approval field | Value/status |
|---|---|
| Account/key | Operator-confirmed Engrace account and Test key `chartwarden-stedi-api-key`; loaded from existing private configuration. `wardenx-stedi-api` is a separate unused key. |
| Payer | IDs `GXSZD` / `06014` matched; metadata identifies California and conflicts with the written Oregon hospice route. |
| Written evidence | 2026-12-09 / local reference `STEDI-20261209` (not a vendor ticket). |
| Exact artifact | Corrected private path above; SHA-256 `6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af`; CLM01 `CW261211002`. |
| Service date | 2026-12-10; synthetic-only. |
| Endpoint | `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission` |
| Maximum POST requests | One; no automatic retry. |
| Expected evidence | A Test receipt and later clearinghouse-stage 277CA only; neither is payer adjudication or CMS acceptance. |
| Capture | Protected result file, mode `0600`; sanitized response class and correlation only. |
| Expiry/revocation | Not machine-supported. Any future action needs a fresh, one-run human authorization. |
| Final dispatch approval | **NOT GRANTED** |

At the historical pre-dispatch checkpoint, no claim POST was authorized or made. The later T1
authorization and actual result are recorded below.

## BIL-CH2-T1 execution (2026-12-11)

### Scoped payer and enrollment disposition

The authenticated payer record remains unchanged: Stedi ID `GXSZD`, primary payer ID `06014`,
California display name, and `CA` operating-state metadata. The metadata was not corrected by Stedi.
CMS contractor code `06014` identifies HH+H Region D and includes both Oregon and California; CMS
also places both states in J6 HH+H. Stedi's public GXSZD record uses the same IDs and California
display name. The disposition is therefore: contractor code and payer identity corroborated;
geographic catalog metadata remains inconsistent with the broader contractor coverage; the exact
Oregon Test route is confirmed by the December 9 written support response; production provider
routing and enrollment remain unqualified. This resolution is limited to the exact synthetic probe
and does not relax production geography matching ([CMS contractor number](https://bluebutton.cms.gov/fhir/CodeSystem/CLM-CNTRCTR-NUM/),
[CMS J6 HH+H](https://www.cms.gov/Medicare/Medicare-Contracting/Medicare-Administrative-Contractors/Who-are-the-MACs-A-B-MAC-Jurisdiction-6),
[Stedi GXSZD public record](https://www.stedi.com/healthcare/network/GXSZD)).

The payer-directory `ENROLLMENT_REQUIRED` values describe payer-level production transaction
enrollment. Stedi Support's written confirmation specifically permits this fictional RHC Test
submission before Medicare enrollment. No Medicare institutional enrollment, Test Payer ERA
enrollment, or live ERA enrollment was created or verified. The response did not establish any of
those states. The test submission is distinct from the application-generated claim and its existing
clinical validation failures; no application claim was sent.

### Authorization and pre-dispatch controls

The operator authorized exactly one POST for account Engrace Hospice, operator-confirmed Test key
reference `chartwarden-stedi-api-key`, the exact private artifact, and the endpoint below. The key
reference and Test designation remain operator-confirmed; the agent did not independently inspect
the Stedi portal. The private configuration mapping was checked without printing the value. Only
`STEDI_TEST_API_KEY` was injected, `STEDI_API_KEY` was absent, and Bun ran with `--no-env-file`.

The initial runner invocation failed before its live test body because Vitest 5 was launched through
Bun and failed importing `node:crypto`; no attempt marker or raw response existed, so that invocation
made no request. The dedicated runner was corrected to launch Vitest under the CI-supported Node
22.23.5 runtime and fail closed when the installed Node is outside Vitest 5's supported versions.
The fresh-process one-send-marker regression and focused offline suites then passed. This correction
is local to the dedicated qualification runner; it changes no application transport or production
runtime.

Immediately before dispatch, the branch was clean at `0d3dd80085ecd2f8c65d77b87b1bf23f042c3e8c`;
the exact artifact digest, size, mode, both historical artifact digests, private credential file
modes, approved endpoint, POST method, redirect refusal, retry setting, and absence of prior
attempt/response markers were verified. A durable exclusive marker was fsynced before the request
and remains beside the artifact. It records `POST_MAY_HAVE_BEEN_SENT` for this digest and blocks
repeat invocations across process restarts. The exact one-POST authorization has expired; any new
request requires new explicit authorization.

### Actual request and response

| Evidence | Observed value |
|---|---|
| Request count and method | Exactly one outbound `POST`; no GET, retry, poll, or other Stedi API request in this execution. |
| Destination | `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission` |
| Authorization scope | One Test-mode raw institutional claim; no application worker, production key, or alternate route. |
| Artifact | 922 bytes, mode `0600`, SHA-256 `6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af`; `ISA15=T`; payer `06014`; CLM01 `CW261211002`; service date `2026-12-10`. Bytes were unchanged. |
| Attempt timestamp | `2026-12-11T22:33:33.261Z` |
| HTTP/vendor result | HTTP `400 BAD_REQUEST`; vendor status `ERROR`. |
| Correlation | Returned control / transaction / Stedi claim identifier `261211002`; correlation ID `261211002`; trace ID `749676d8-3039-4a03-b8f9-9acc9e5f0f4e`; returned PCN `CW261211002`; payer `06014`. |
| Synchronous 277CA | Present; one claim, correlated to the approved PCN. The claim status is `A8:510`, effective `2026-12-11`; the response also contains an A1 receipt indication. |
| Sanitized edit | Stedi JSON `errors[].code=33` appears twice; its message says service date `2026-12-10` is later than the transaction date `2026-12-08` and says to correct and resubmit. In the claim's 837I, `BHT04` is `2026-12-08`; service date is `2026-12-10`. The 277CA status `510` is X12's “Future date”; category `A8` is “Rejected for relational field in error.” These are the X12 277CA codes; JSON error code `33` is not being represented as X12 status code `33` ([X12 category codes](https://x12.org/codes/claim-status-category-codes), [X12 claim status codes](https://x12.org/codes/claim-status-codes)). |
| Response integrity | SHA-256 `13426fb7cda68ba70f479cb78c35fe59004097b53a7c9e5e35af0caf25172f56`; raw response remains private, mode `0600`, 2,071 bytes. Sanitized result and attempt marker are also private, mode `0600`. |
| Outcome certainty | Synchronous, correlated rejection received; not in doubt. |

The first STC receipt indication does not mean acceptance for adjudication. The correlated claim-level
`A8:510` is a rejection for a future-date relationship. HTTP 400 and the matching one-claim 277CA
show that the Test endpoint processed the request and returned a clearinghouse-stage rejection. The
Stedi claim identifier is response correlation only. The claim did not pass Stedi's edits; no
Medicare acceptance, adjudication, payment, remittance, or financial posting occurred.

The protected result file is
`/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/bil-ch2-t1-20261211-dispatch-results.json`.
The earlier failed-before-dispatch wrapper record remains separately preserved at
`.../bil-ch2-t1-20261211-results.json`. No raw X12 or raw response was added to Git.

### Result and next action

The local checks `raw_x12_claim_local_envelope` and `exactly_one_outbound_request` passed. The
vendor scenario is `FAIL` because Stedi returned the correlated date rejection; the sanitized
runner result is `overallQualification=FAIL`, not a test-claim acceptance. The final disposition is
`BIL_CH2_T1_REJECTED`.

Do not reuse or resend this artifact: its persistent attempt marker records that a POST may have been
sent. The evidence points to the synthetic artifact's `BHT04` transaction date (`2026-12-08`)
preceding its service date (`2026-12-10`). The next offline correction should set the transaction
date consistently to on or after the service date, retain the service dates, generate fresh
interchange/group/set controls and a unique CLM01, then independently parse the new artifact and
record a new digest. Any further POST requires separate explicit authorization for that new artifact.
Do not poll, retry, or make another request under the consumed T1 authorization.
