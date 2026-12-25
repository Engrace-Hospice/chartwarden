# BIL-CH2-T1 single institutional Test claim approval record

**Original T1 disposition:** `BIL_CH2_T1_REJECTED`
**Original T1 dispatch approval:** Granted for one exact POST and consumed by that attempt.
**R1 live dispatch disposition:** `BIL_CH2_T1_R1_IN_DOUBT` (preserved historical result)
**Latest reconciliation disposition:** `BIL_CH2_T1_R1_RECONCILIATION_PARTIAL`
**Further dispatch or reconciliation approval:** **NOT GRANTED**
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

## BIL-CH2-T1-R1 offline correction (2026-12-12)

**Disposition:** `BIL_CH2_T1_R1_READY` for a new, separately authorized Test attempt.
**Dispatch approval at this offline-preparation checkpoint:** **NOT GRANTED**; superseded by the
separately authorized execution recorded in the later R1 Live section.
**External requests in this correction:** zero.

### Rejection cause and date scope

The retained T1 artifact has transaction creation date `2026-12-08` in ISA09, GS04 and BHT04,
while its statement period (`DTP*434`) and only service line (`DTP*472`) are both `2026-12-10`.
Stedi's documented edit rejects applicable claim and service dates later than the transaction date;
its example maps the JSON edit code `33` to 277CA `A8:510` ([Stedi future-date edit](https://www.stedi.com/changelog/new-claim-edit-invalid-future-dates)).
The response contains two repeated edit descriptions naming the 2026-12-10 service date. The retained
claim contains two relevant future-date occurrences: the statement-period date in `DTP*434` and the
service-line date in `DTP*472`. The response text does not identify the DTP qualifier for each
description, so this mapping is based on the artifact's two applicable occurrences. JSON error code
`33` remains distinct from X12 status `510`; `A8:510` is the correlated clearinghouse rejection, not
an adjudication or payment result ([X12 category list](https://x12.org/codes/claim-status-category-codes),
[X12 status list](https://x12.org/codes/claim-status-codes)). The A1 receipt indication does not
reverse the A8 rejection.

The source defect was the standalone probe fixture's fixed creation values `2026-12-08 12:00`.
The builder changed service dates but had left ISA, GS and BHT creation fields untouched. X12 BHT04
is the transaction's business-application creation date and BHT05 its time ([Stedi BHT reference](https://www.stedi.com/edi/x12-005010/segment/BHT)).
The builder now takes one real `createdAt` instant, uses UTC consistently, and derives ISA09/ISA10,
GS04/GS05 and BHT04/BHT05 from that instant. Tests inject a fixed date; production/test preparation
does not install a fake clock. It refuses a service date after the created date.

The probe-specific date gate validates Gregorian dates, matching creation stamps, ordered statement
dates, admission not after the transaction or the service-period end, each service date within the
statement period and not after transaction date, and the fixture DOB's calendar validity under its
separate DOB rule. The artifact has no discharge date, treatment date or date-bearing diagnosis
element; `DTP*096` would be a discharge time, not a date. Unknown date-bearing DTP qualifiers fail
closed. The gate is intentionally limited to the supported probe fields and does not establish a
general rule for every possible DTP qualifier. Same-day service and transaction dates are allowed.

### Corrected private artifact

| Property | R1 candidate |
|---|---|
| Private artifact | `/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261212-r1.x12` |
| Size and mode | 922 bytes; `0600` |
| SHA-256 | `96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e` |
| ISA13 / GS06 / ST02 / SE02 / GE02 / IEA02 | `261212001` |
| CLM01 / BHT03 | `CW261212001` |
| ISA15 / payer | `T`; `06014` (Stedi payer `GXSZD`) |
| Service and statement dates | `2026-12-10`; one RHC service line |
| Transaction creation instant | `2026-12-11T23:03:06.085Z` (UTC), encoded as ISA09 `261211`, ISA10 `2303`, GS04/BHT04 `20261211`, GS05/BHT05 `2303` |
| Financial and clinical claim data | Unchanged from the rejected probe, including frequency 3 and `$213.21`; the 2026-12-08 admission date remains historical context. |
| Independent parser | Accepted one `837I` claim, expected PCN/payer/service range and control correlations. |
| Envelope counts | `SE01=27`, `GE01=1`, `IEA01=1`; SE02=ST02, GE02=GS06, IEA02=ISA13. |
| Date semantics | Passed: transaction date `2026-12-11`; statement/service `2026-12-10`; admission `2026-12-08`; no invalid or future applicable dates. |

The structured comparison found only the intended differences from the rejected probe: fresh
interchange/group/transaction controls and CLM01/BHT03, and UTC creation stamps changed from the stale
December 8 fixture value to the actual December 11 UTC generation instant. The already corrected
`06014` payer identity is unchanged, as are service/statement dates, admission, clinical, frequency
and financial facts. No diagnosis, provider identity, claim amount or frequency was edited.
All three earlier private artifacts remain byte-identical: `14401b8c…13318` (12M41),
`39b09089…11684` (malformed IEA candidate), and `6decdb6d…852af` (the consumed T1 artifact).
The T1 attempt marker and response are preserved; the new artifact has no attempt marker because it
has not been dispatched.

### Renderer and runner disposition

No stale-creation-stamp defect was found in the authoritative M23 renderer. `build837iClaim` uses the
supplied envelope creation time for ISA/GS/BHT. M23 passes the durable `renderedAt` from the first
interchange-number allocation into the claim loader and renderer. The audited cases are:

| Case | Existing behavior and disposition |
|---|---|
| Historical service period rendered today | A new worker render stamps the envelope from that attempt's first durable render time; historical claim/service dates remain unchanged. |
| Corrected draft rendered again | A new submission attempt increments its attempt identity/control number, so it allocates a new interchange memo and render time. A redelivery of the same attempt reuses its existing memo. |
| Claim spanning multiple service dates | The renderer serializes the persisted service range/lines and uses one shared creation stamp across ISA, GS and BHT. This audit did not add a general future-service-date rule to M23. |
| Submission job delayed before first render | `renderedAt` is allocated during worker rendering, not when the submit job is queued; queue delay does not preserve an earlier queue timestamp. |
| Already rendered/reserved artifact retried or reconciled | The saved render time and artifact identity remain stable; do not rewrite an existing or uncertain artifact to make dates appear current. |

Thus the M23 transaction-creation stamp is current for a new attempt and stable for its retry. The
probe-specific chronology gate does not replace ordinary M23 claim validation. No M23 production
source change was needed.

The dedicated runner is now bound to the R1 digest, control and PCN. A shared pre-dispatch verifier
checks exact digest and size, approved-digest equality, independent X12 structure and identity,
control relationships, `ISA15=T`, and the probe-specific chronology. The same verifier is called
before the transport submission is constructed and again at its isolated fetch boundary. A stale
date candidate with otherwise structurally accepted X12 is refused before the network call. The old
T1 artifact does not match the R1 digest, and its consumed attempt marker is untouched. No Test or
Production credential was loaded in offline tests or artifact preparation, and no Stedi request was
made.

### Verification and next approval

Focused offline tests passed **117** across five files; **2** vendor-gated cases were skipped. The
package production TypeScript build passed, changed probe tests typechecked, and the preparation
script typechecked in isolation. Changed-file Biome passed. The full `scripts/tsconfig.json` check
remains blocked by the pre-existing unrelated diagnostic
`scripts/openapi/enrichments.ts:1465` (`AckQuarantineScopeBodySchema` is not exported; the suggestion
is `AckQuarantineResolveBodySchema`). That issue did not occur in the directly targeted preparation
script check. No secrets or credentials were loaded. No migration or permanent configuration change
was made.

The exact proposed next transaction is: Engrace Hospice; operator-confirmed Test credential reference
`chartwarden-stedi-api-key`; payer `06014` / `GXSZD`; R1 private artifact and SHA-256 above; CLM01
`CW261212001`; service date `2026-12-10`; ISA15 `T`; the institutional Raw X12 endpoint
`https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission`;
maximum one POST, no retry, no alternate route, and a durable pre-dispatch attempt marker. Expected
evidence is a correlated clearinghouse-stage response only, not Medicare acceptance or financial
evidence. The December 9 written support reference remains `STEDI-20261209`, not a vendor ticket.
At this offline-preparation checkpoint, the new authorization was **NOT GRANTED** and the previous
T1 authorization was consumed. The R1 Live section below records the subsequent exact authorization
and its one-shot outcome.

## BIL-CH2-T1-R1 Live execution (2026-12-12)

**Disposition:** `BIL_CH2_T1_R1_IN_DOUBT`.
**Operator authorization:** Granted for one POST under reference `BIL-CH2-T1-R1-LIVE`.
**Vendor confirmation reference:** `STEDI-20261209`.
**Outbound request attempts:** exactly one POST invocation to the approved institutional Raw X12 endpoint.
**Retries, redirects, GETs and polls:** zero.

### Pre-dispatch and attempt evidence

Immediately before execution, the protected R1 artifact still matched SHA-256
`96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e`, size 922 bytes and mode
`0600`. The independent X12 parser accepted one 837I with CLM01 `CW261212001`, payer `06014`, and
service date `2026-12-10`; the probe-specific chronology gate passed with transaction date
`2026-12-11`. ISA15 was `T`; ISA13, GS06, ST02, SE02, GE02 and IEA02 matched `261212001`; GE01 and
IEA01 were `1`. The new artifact marker and response paths were absent before dispatch. The earlier
T1 rejection marker and response remained present. The existing Test credential was loaded only
into the isolated runner process; `STEDI_API_KEY` remained unset, Bun env-file loading was disabled,
and Vitest used Node `v22.23.5` with retry count zero.

The runner wrote the protected attempt marker before calling fetch:

| Evidence | Value |
|---|---|
| Attempt marker | `/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/.stedi-dispatch-attempt-96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e.json` |
| Marker state | `POST_MAY_HAVE_BEEN_SENT`; mode `0600`; SHA-256 `c5ac3908eedc2dd3f550f7a5f5d6903417f0dc974a9782ada5a8d0d42c93e6a8` |
| Marker timestamp | `2026-12-11T23:39:39.759Z` |
| Sanitized runner result | `/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261212-r1-live-result.json`; mode `0600`; SHA-256 `638468b98d9af656d78ed510c4fcc000c24a39e6b47632023e4c0235743dff98` |

The runner's local assertion recorded exactly one fetch-boundary invocation. Its vendor result was
`BLOCKED / ambiguous_vendor_outcome`, with `requestSent=true`; the wrapper process exited 1. No
HTTP response was returned to the runner. The protected raw-response file was not created, so HTTP
status, vendor error, Stedi transaction identifier, response digest and 277CA correlation are
unavailable. This is an in-doubt attempt: the client handed one POST to the network fetch, but this
evidence cannot establish whether Stedi received or processed it. Do not infer that the prior
`A8:510` date rejection was resolved, and do not classify this outcome as accepted or rejected.

The one-shot marker is permanent. No retry, poll, second POST, alternate endpoint or other external
request was made. The corrected artifact must not be resent. Any reconciliation request requires a
new explicit authorization for that specific operation. No application worker, production transport,
enrollment, claim state, payer adjudication or financial state was changed.

## BIL-CH2-T1-R1 reconciliation (2026-12-12)

**Disposition:** `BIL_CH2_T1_R1_RECONCILIATION_PARTIAL`.
**Authorization:** The operator authorized up to nine read-only GET attempts for this exact synthetic
claim and its 837I/277CA evidence. **No submission or write was authorized or made.**
**Total actual GET attempts:** 3 of 9; no retry.

### Preserved local artifact and original attempt

The protected artifact was rechecked without modification: 922 bytes, mode `0600`, SHA-256
`96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e`. The independent
`extractX12SubmissionEvidence` parser accepted one 837I claim with PCN `CW261212001`, payer `06014`,
service date `2026-12-10`, and one service line totaling 21,321 cents. The exact-artifact dispatch
verifier and probe-specific chronology validator both passed when supplied the X12 date format
`20261210`; ISA15 is `T`, the transaction creation date is `2026-12-11`, and the statement/service date
is `2026-12-10`.

The original POST marker remains `POST_MAY_HAVE_BEEN_SENT` with its prior timestamp and digest. Its
original sanitized result still has `requestSent=true` and no usable synchronous response. This
reconciliation did not alter either record and did not authorize a resend.

### Read-only requests and observed result

The verified Test credential reference `chartwarden-stedi-api-key` was loaded only into the isolated
Bun process. The process used `--no-env-file`; `STEDI_API_KEY` was unset. Each request was a direct
HTTPS GET with redirects refused or manually inspected; no credential was sent to the temporary
document host.

| # | Destination | Result |
|---|---|---|
| 1 | `https://core.us.stedi.com/2023-08-01/transactions` — Test-mode outbound 837, exact PCN/business identifier and element 127, 5-minute-before/2-hour-after window from the durable POST attempt timestamp, page size 25 | HTTP 200; no exact original 837 candidate was returned by the first page. No 837 input was fetched. |
| 2 | Same List Transactions endpoint — Test-mode inbound 277, same exact PCN, element 127 and bounded attempt window | HTTP 200; one matching transaction candidate was identified: transaction ID `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9`, file execution ID `1613f670-8414-4db3-aec9-e30c2984cba6`. This is list metadata, not yet a parsed acknowledgment. |
| 3 | `https://core.us.stedi.com/2023-08-01/executions/1613f670-8414-4db3-aec9-e30c2984cba6/input` | HTTP 302. The returned temporary download URL failed the runner's exact HTTPS host/path allowlist. The URL, signed query, host and path were not retained; no document-download GET followed. |

The bounded runner made no fourth request: without a validated temporary destination it did not
download the acknowledgment. No 837I input was retrieved, no raw 277CA was retrieved, and no
structured 277CA Report request was made. The existing private journal records all three GETs and
their timestamps/statuses; sanitized evidence is stored in the private reconciliation directory.
Six request attempts remained unused, but the exact acknowledgment download destination was not
available in retained evidence and the single input retrieval had already been attempted. Do not
repeat it under this authorization.

The existing higher-level 837 discovery scans up to five pages and can fetch unrelated candidates;
the existing 277 discovery uses the polling endpoint and examines a broader result set. Those paths
exceed this authorization's two-page, List Transactions-only scope. The one-off helper therefore
used exact PCN, transaction-set, direction, Test-mode and bounded-time filters, while reusing the
existing X12 tokenizer and 277 claim-date parser. It did not broaden either shared discovery helper.

### Portal observation and reconciliation boundary

The operator-supplied portal observation remains separately classified: TEST environment, PCN
`CW261212001`, 837I, payer `06014`, $213.21, service date `2026-12-10`, claim shown as Submitted,
acknowledgment shown as Received, receiver `A1:19 / AY`, and claim `A1:16 / PR / WQ`. The portal's
displayed `00:41` timezone is unverified. This observation is not an API response and does not supply
the vendor transaction IDs used above.

The API supplied a matching Test-mode inbound 277 transaction candidate, but its raw content and
structured report were not retrieved. The exact submitted 837I bytes were not retrieved from Stedi,
so vendor-side digest equality remains unproven. The actual 277 hierarchy, claim-level status,
correlation, and parser interpretation remain unverified. The portal evidence and list metadata
support receipt, but they do not satisfy exact artifact and acknowledgment verification. Therefore
the outcome is `BIL_CH2_T1_R1_RECONCILIATION_PARTIAL`, not accepted, not rejected, and not a
financial/adjudication result.

The signed URL refusal is a safe unresolved boundary, not permission to broaden the storage-host
allowlist. Any further file retrieval requires a new explicit authorization and a verified Stedi
storage contract. No report request, poll, POST, retry, enrollment change, application claim state
change, payment, or financial posting occurred.

The original response interruption remains unknown: the retained dispatch result does not establish
an exception type, request duration, timeout, or whether failure occurred during response receipt or
parsing. Do not describe it as a confirmed timeout.

### Focused verification and remaining work

The bounded discovery/reconciliation suites passed **16 tests** across two files using Node
`v24.22.2`; the `x12-837-client` TypeScript build, changed-file Biome, targeted PHI scan, targeted
Gitleaks scans, and `git diff --check` passed. The full scripts-project typecheck remains blocked
only by the existing unrelated `scripts/openapi/enrichments.ts:1465` missing
`AckQuarantineScopeBodySchema` export (suggestion: `AckQuarantineResolveBodySchema`). The exact
artifact was independently rechecked with the existing X12 evidence parser and the probe-specific
semantic date validator.

The permanent POST marker and the read-only reconciliation journal remain in the private
qualification directory. The latter is one-use and now records three actual GET attempts; no
additional call is available under this task. Further reconciliation requires fresh explicit
authorization and a verified temporary-storage destination. No migration, configuration change,
database access, PR update, or push occurred.

## BIL-CH2-T1-R1-RECONCILE-R1 (2026-12-12)

**Disposition:** `BIL_CH2_T1_R1_ACK_VERIFIED_ORIGINAL_PENDING`.
**Authorization:** The operator authorized no more than seven new read-only GET attempts for this
claim. Four were made. The three earlier GET attempts remain preserved; no POST, write, poll, retry,
or additional payer operation was made.

### Read-only request record

The exact artifact remained unchanged at 922 bytes, mode `0600`, SHA-256
`96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e`, CLM01
`CW261212001`, ISA15 `T`, service date `2026-12-10`. The consumed `POST_MAY_HAVE_BEEN_SENT` marker
and original uncertain synchronous result were not modified.

| New sequence | Request | Result |
|---|---|---|
| 4 | `GET https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/reports/v2/ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9/277` | HTTP 200. Saved privately as `retrieved-277ca-report.json`; SHA-256 `a811a4f8456fe272baaf7933d237a3f390b83e86858afd2b6ac7e13ffcb6ef52`. |
| 5 | `GET https://core.us.stedi.com/2023-08-01/executions/1613f670-8414-4db3-aec9-e30c2984cba6/input` | HTTP 302. The JSON `documentDownloadUrl` host was `stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com`; the exact-host allowlist refused it (`host_not_allowed`, path class `other`). No signed URL, query string, object path or sensitive identifier was retained. No download request followed. |
| 6 | `GET https://core.us.stedi.com/2023-08-01/transactions` | HTTP 200. Test-mode outbound 837 search, exact PCN as element 102 (CLM01), bounded to 2026-12-11T23:34:39.759Z through 2026-12-12T01:39:39.759Z; no candidate. |
| 7 | Same List Transactions endpoint | HTTP 200. Same Test/outbound/837/PCN/time scope without an element filter, covering the documented business-identifier search where element metadata can vary; no candidate. |

The cumulative record now contains seven GET attempts across the prior and current reconciliation
lots (three preserved earlier attempts plus four new attempts). No original 837 transaction was
identified, so no original execution input was requested. No document-download GET was made. The
new task journal and append-only log remain private with mode `0600`; the previous journal and its
three request records were not rewritten.

### Structured acknowledgment result

The report's `meta.transactionId` matched `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9`. The unique claim
matched PCN and trace `CW261212001`, service dates `2026-12-10` through `2026-12-10`, charge
`USD 213.21`, and provider NPI `1234567893`. Its status hierarchy was:

- Receiver: `A1:19`, entity `AY`.
- Claim: `A1:16`, entity `PR`, action `WQ`.
- Rejection statuses: none.

The report body did not contain a payer identifier or a mode field. Test mode is established by the
previously discovered inbound 277 transaction metadata and operator-confirmed Test-key provenance;
the report is correlated to that transaction ID. The parser therefore records payer identity as
not returned rather than copying the expected payer into the report evidence. The 06014 route
geography discrepancy remains unresolved.

The first local parse classified the report as incomplete because its adapter incorrectly expected
a payer ID field in the report's `payers` array. That array identifies the clearinghouse receiver
(`AY`), not the payer. The offline parser was corrected to leave absent payer identity unknown and to
validate it only when explicitly returned. The same saved response then parsed as
`stedi_test_validation_passed`; supplemental private reparse evidence has SHA-256
`c610c95b261029fbbfd1f45de284eed3e4e531f56ed57b28531db411fdcc1830`. The earlier summary remains
preserved as the first parser result.

This is successful Stedi Test validation for the correlated synthetic claim. It does not establish
Medicare/MAC acceptance, adjudication, payment, enrollment, live routing or financial evidence. No
raw X12 277CA was retrieved, and its raw acknowledgment parser was not exercised against a vendor
document. The structured report parser was exercised against the actual saved response.

### Original artifact and download boundary

The two bounded searches did not return the original 837 transaction. Thus semantic correlation
exists through the report's PCN, trace, date, amount and provider, but exact byte equality to the
approved 837I remains unproven. The original response interruption also remains unknown; no retained
diagnostic establishes timeout, duration or failure boundary.

Stedi's public File Execution Input example documents the exact host
`stedi-default-core-artifacts.s3.us-east-1.amazonaws.com` and `/write/input/` prefix. The actual
temporary destination used a different account-suffixed host. The runner correctly refused the
unverified hostname and did not widen trust to arbitrary AWS buckets or `amazonaws.com` hosts. The
raw-ack download remains blocked until the temporary-storage hostname pattern is established by an
authoritative contract or separately approved evidence.

The reconciliation route guard had initially compared URL pathnames to full URLs. The first runner
invocation therefore stopped before reserving or sending any request; its durable journal and
append-only log confirm zero new attempts. After correcting that local bug, a resume path was allowed
only because the journal proved that no request-attempt event existed. The subsequent four requests
are the only new external operations under this authorization.

### Verification and boundary

Six focused Vitest files passed **56 tests**; the `x12-837-client` TypeScript build, changed-file
Biome, PHI scan, Gitleaks scan and `git diff --check` passed. Direct typechecking of the qualification
runner reports only the existing `packages/x12-837-client/src/testing/local-fake-http-client.ts:82`
`BodyInit` diagnostic; the new runner has no additional diagnostic. The full scripts-project
typecheck remains subject to the previously recorded unrelated OpenAPI schema-export diagnostic.

The original artifact, raw responses, signed URL, credentials and private journals remain outside
Git. No application database, enrollment, migration, PR, or production setting was changed. Dispatch
authorization remains consumed; no new submission authorization was created. PR #1301 remains Draft
and unpublished from this checkout.
