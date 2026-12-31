# Runbook: Stedi synthetic contract qualification (issue #727)

**Reviewed:** 2026-12-17. The vendor suite is [`stedi-sandbox-contract.test.ts`](../../../packages/x12-837-client/src/clearinghouse/stedi-sandbox-contract.test.ts). The first-claim probe is `bun run test:stedi:single-institutional`; the broader `bun run test:stedi:contract` includes additional submissions. The ordinary `bun run test` suite and CI do not contact Stedi.

## Latest written support update (2026-12-17)

Stedi Support confirmed the original outbound Test 837I and its execution are present beside the
277CA, and that Test and Production transaction results are separated. Stedi confirmed
`stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com` for downloads from the current
Engrace account while checking long-term stability. The historical query strings were not retained
in the request journals; see the [STEDI-F1 request evidence record](./STEDI_F1_REQUEST_EVIDENCE_20261217.md)
for the recoverable metadata, labeled reconstructions, and remaining uncertainty. No raw original
837I or raw 277CA bytes have been recovered.

## BIL-CH2-R1 checkpoint (2026-12-09)

The narrowly scoped first vendor probe is `bun run test:stedi:single-institutional`. It reuses
the existing gated runner but permits exactly one Raw X12 institutional POST and records only
`raw_x12_claim` as required vendor evidence. The fetch boundary refuses JSON, notices and a
second request. It requires the same dedicated Test credential and operator/vendor confirmation
gates below. It is **not** application-worker qualification and must not be run before exact
operator approval. The broader `test:stedi:contract` command still includes additional uploads.

**PR #1301 local application evidence:** The isolated `bilch2r1` database on loopback port 55441 and
Valkey on 55442/2 contain a synthetic tenant, provider, clinical records and claims assembled through
the normal Billing API. Migration 1613 adds a separate `stedi_test` authorization and protected
artifact reservation; 1615 protects the original synchronous response; 1616 allows later protected
277CA report evidence beside that synchronous response. Migration 1616 replaces one-per-submission
uniqueness with separate idempotency keys for the original response and each vendor report, so the
deployment migration gate classifies it as `contract` and holds automatic application until the
operator applies it using the held-migration procedure documented in
[`m25-835-deployment.md`](../../runbooks/m25-835-deployment.md). The application worker uses
the dedicated `STEDI_TEST_API_KEY` only, with a network-denying fetch unless a separately approved
runtime explicitly supplies transport. At the time this checkpoint was recorded no Stedi request
had been made; see the later dated T1 records below.

The intercepted worker claim `0216f7eb-adb2-4a4e-b8c4-bfe69b50f69b` generated exactly one Raw X12
POST, then persisted its Stedi edit-accepted 277CA as clearinghouse evidence. This is **local
synthetic interception**, not vendor acceptance. The intended first external claim
`e79ba1eb-8a40-42f7-810f-d9ecbdebed21` (version 1, $213.21) has an encrypted 837I reservation
with SHA-256 `f3fe3a95820e89f5104fd80c97c783a94f0421ef692284c60e4011c6120914b0`.
Its submission `35d7370d-0c92-4413-a9d6-55fe844402d6` remains `queued/pending`, with no response.
The payer ID `STEDI` is a local format fixture, not a verified Medicare route. The service date is
2026-12-10 and must be current or past before an actual vendor probe. Clinical validation still has
`noe_timeliness_5d` and `physician_credentials_active` failures plus an
`election_addendum_signed` warning; no accepted NOE or credential has been invented.

Additional intercepted application-worker evidence: rejected claim
`ca4779eb-c3ec-4d93-939b-efe9515ba6ab` received one simulated A7 response and ended `failed_portal`
with protected clearinghouse rejection evidence. Ambiguous claim
`3ca6a10e-7372-4b98-855a-c9c5023875ad` sent one intercepted POST, entered `in_doubt` after a simulated
connection loss, and stayed held on replay. A subsequent intercepted List Transactions + Execution
Input lookup matched the complete original 837I digest and settled the send as received without a
second upload or fabricated 277CA. The worker now also supports Test-only transaction polling and
277CA report retrieval; its response parser and correlation are unit-tested, but no live vendor
report has been observed. An unresolved, missing, duplicate or mismatched report never authorizes a
resend. The ordinary claim history surfaces the saved acknowledgment and submission dispatch state.
The intercepted report case persisted evidence `89211dcb-08c2-467a-a404-ce9ebb65315b` for
submission `446419f9-4f7d-4d01-99c9-0cb12a17f498` and synthetic report transaction
`44444444-4444-4444-8444-444444444444`; response digest
`20c5280677698749660af14335c820e57a6d1c9544a02c63b991e4cd243e635b`. It remained a
clearinghouse-stage Test report and did not move the claim into payer acceptance.

Manual inspection in the local web app: open **Billing → Medicare → Claims**, then open the claim
and select **Submissions** or **Acknowledgments**. Direct routes are
`http://127.0.0.1:5173/billing/claims/e79ba1eb-8a40-42f7-810f-d9ecbdebed21/submissions` and
`http://127.0.0.1:5173/billing/claims/e79ba1eb-8a40-42f7-810f-d9ecbdebed21/acknowledgments`.
Sign in through the local synthetic operator account; never use a real patient's identity.

The operator's portal evidence identifies the Engrace Hospice Production account with Test access
and a Developer-role Test key named `wardenx-stedi-api`. The actual `STEDI_TEST_API_KEY` is absent
from inspected private configuration. Its Test designation, account provisioning, payer metadata,
exact scenario approval and clinical eligibility remain external prerequisites. The original
Claim.MD `bilch1t` database and target claim were not accessed or modified.

## Modes and credential requirements

| Stedi mode/account | Use | Contract test |
|---|---|---|
| Free Sandbox account/key | Mock eligibility and portal exploration; not provisioned to submit test claims | Not sufficient |
| Production Stedi account + Test-mode API key | Synthetic Test-mode claims, not routed to payers, subject to the account's enabled features | Required, after Stedi confirms account eligibility |
| Production-mode API key | Can send real payer transactions | Prohibited |
| OAuth Integrated Account token | Separate future customer-onboarding path; not the API-key Test-mode contract path described by Stedi's test-claim workflow | Prohibited for this contract runner |

Public docs explain these product modes; they do not prove that ChartWarden's account is enabled or that its hospice workflows are supported. Written confirmation and a documented, non-sensitive evidence reference are prerequisites.

## Human authorization and environment isolation

Before execution, an authorized account owner must independently open the Stedi account console (or another vendor-controlled credential inventory) and verify that the selected credential is a **Test-mode API key created under an authorized Production Stedi account**. Record the account/reference and confirmation in an approved ticket or vendor correspondence. Do not copy the key into evidence. If key type, account type, authorization or written Q14 confirmation is uncertain, stop.

`STEDI_CONTRACT_KEY_IS_TEST=yes` and `STEDI_CONTRACT_OPERATOR_AUTHORIZED=yes` are human attestations only. The test cannot inspect key mode; there is no cryptographic or API-based credential-mode check in this workflow. The guard does not rely on key format, a key prefix, `ISA15`, or Stedi rejecting an unsafe request. Independent verification is the safety control.

The runner fails closed unless all gates are present:

- `STEDI_TEST_API_KEY`: the account owner's Test-mode API key, supplied only by an approved ephemeral secret mechanism.
- `STEDI_CONTRACT_CONFIRM=synthetic-only`: operator confirms approved synthetic fixtures only.
- `STEDI_CONTRACT_KEY_IS_TEST=yes`: operator attests key mode was verified in the vendor-controlled console.
- `STEDI_CONTRACT_OPERATOR_AUTHORIZED=yes`: operator explicitly authorizes this run.
- `STEDI_CONTRACT_AUTHORIZATION_REF`: a non-sensitive ticket reference such as `OPS-727`.
- `STEDI_CONTRACT_VENDOR_CONFIRMATION_REF`: a non-sensitive reference to the retained written vendor confirmation (a local evidence reference is acceptable; do not invent a vendor ticket number).
- `STEDI_CONTRACT_RESULTS_FILE`: a protected path for the sanitized JSON artifact.
- `CLEARINGHOUSE_VENDOR` must be unset or `in_memory`; `STEDI_API_KEY` must be unset; `NODE_ENV=production` is refused.

The test creates a standalone `StediTransport`; it does not bind the platform sender, use an OAuth token, or change tenant configuration. Its fetch wrapper allows only Stedi's two documented institutional submission paths, POST requests, redirects disabled, and Test-marked X12/JSON. Never run from a production process or with a real platform binding present. Keep the Test key out of command history, `.env`, files, logs and the results path.

Run only after the gates above are independently satisfied. Inject the key and other values through the approved secret manager or protected ephemeral shell environment; do not paste a literal key into a command:

```bash
bun run test:stedi:contract
```

The runner writes a sanitized artifact. If gates are missing it writes `NOT_RUN`, makes no request and exits nonzero. For a vendor run it records Vitest's actual exit code, the overall qualification state and per-scenario outcomes. A successful process is not qualification unless the artifact's `overallQualification` is `PASS`.

## What is tested

| Scenario | Network? | Evidence meaning |
|---|---:|---|
| Synthetic raw-X12 837I claim (`ISA15=T`, numeric `ISA13`, matching `CLM01`) | Yes | Stedi Test-mode submission response only |
| Synthetic JSON 837I claim | Yes | Uses `CLAIM_INPUT`, `buildStediClaimJson`, `build837iClaim` and the JSON/X12 agreement check used by M23's Stedi route; verifies Test indicator, billing NPI and patient control number locally before submit |
| Synthetic NOE 81A, raw X12 (`BHT06=RP`) | Yes | Stedi Test-mode submission response only; no MAC filing or acceptance claim |
| Identical JSON replay, changed-body same-key conflict and control-number reuse | No second request | ChartWarden's in-memory attempt-store behavior only; not Stedi idempotency behavior |
| Production-marked JSON, provider NPI mismatch and malformed X12 | No | Local refusal before the fetch boundary |
| Replacement/frequency 7 or void/frequency 8 | No | Continues to fail closed while Q17/Q28 are unanswered |
| NOTR 81B | No vendor call in this run | Covered by local transport tests/fixture review only; vendor behavior is not qualified |

Local mapper tests remain separate and run without credentials. The contract test records vendor observations only for operations whose fetch call occurred. A locally passing refusal is labeled `evidence: local` and cannot satisfy a required vendor scenario.

## Outcome states

- **PASS:** each mandatory vendor scenario was sent through the authorized Test-mode key, Stedi returned a successful response with a real extracted vendor receipt identifier, local safety assertions passed, and no required scenario is missing.
- **FAIL:** a safety assertion failed, Stedi contradicted the expected contract, a required operation returned an unexpected refusal, or a successful response lacked a usable receipt identifier.
- **BLOCKED:** Stedi reports the account is not provisioned, rejects credentials, is unavailable, times out, or gives an ambiguous outcome. Blocked is not qualification and must not be converted to PASS.
- **NOT_RUN:** prerequisites were missing, the suite was skipped, or a required vendor scenario was not executed.

Vitest's exit status and vendor qualification are recorded independently. The wrapper exits nonzero for `FAIL`, `BLOCKED` or `NOT_RUN`; use the JSON artifact's `process` and `overallQualification` fields together. No response body, claim payload, API key, or free-form vendor error is written to the artifact. It contains only closed reason codes, booleans, scenario names and non-sensitive authorization references.

## BIL-CH2-LIVE-PREFLIGHT (2026-12-09)

The initial read-only Stedi Test-account preflight did not run because `STEDI_TEST_API_KEY` was
absent from that process and the inspected private configuration key names. A separate later
BIL-CH2-ACCOUNT-VERIFY did make one authenticated read-only request for `MDCKC`, documented below.
That prior request did not establish current key validity, account attribution, transaction
provisioning, or metadata for the hospice payer `GXSZD`.

The earlier read-only lookup verified the distinct **Medicare Oregon Part A** record `MDCKC` / `12M41`.
That remains historical payer-directory evidence for general Part A; it is not the Oregon hospice
route. Stedi Support's 2026-12-09 written response identifies `GXSZD` / `06014` as Medicare J6 Home
Health and Hospice. No authenticated lookup of `GXSZD` was made in this lot. Recheck the current
record through the authenticated Retrieve Payer endpoint before a separately approved dispatch.
Sources: [historical Medicare Oregon Part A record](https://www.stedi.com/healthcare/network/MDCKC),
[Retrieve Payer API](https://www.stedi.com/docs/healthcare/api-reference/get-payer),
[Test claim workflows](https://www.stedi.com/docs/healthcare/test-claims-workflow), and
the [retained written confirmation](./STEDI_WRITTEN_CONFIRMATION_20261209.md).

The original one-claim contract probe targeted primary payer ID `12M41`. Preserve it as historical
evidence only: Stedi Support's 2026-12-09 written response identifies `06014` / `GXSZD` as Oregon
hospice and clarifies `12M41` is the general Oregon Part A record. The Stedi Test Payer `STEDI`
remains reserved for a later, separately enrolled ERA scenario. The superseded controlled synthetic
artifact remains outside the checkout at
`/home/jacob/.local/share/chartwarden/private/stedi-single-institutional-probe-20261209.x12`:

- Run ID: `609120001`; patient control number: `CW609120001`.
- Service date: 2026-12-08; one RHC line, revenue code `0651`, HCPCS `Q5001`, billed charge $213.21.
- ISA15=`T`; institutional version `005010X223A2`.
- Endpoint: `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission`.
- SHA-256: `14401b8cd45ae55c7042601c7ae1eaecebfd5c67c58c7e533c97978543013318`.

`bun run test:stedi:single-institutional` now requires that exact protected artifact and its stable
run ID, then refuses any payload mismatch before its one permitted POST. The preflight invoked the
runner without a Test key or human/vendor confirmations; it wrote a sanitized `NOT_RUN` record to
`/home/jacob/.local/share/chartwarden/private/stedi-single-institutional-preflight-not-run.json`
and exited 2 before Vitest or HTTP. This is local preparation only, not a vendor result.

The application claim `e79ba1eb-8a40-42f7-810f-d9ecbdebed21` remains version 1 with its original
artifact digest and queued/pending submission unchanged. Its service date is still future
(2026-12-10); local validation still blocks on `noe_timeliness_5d` and
`physician_credentials_active`, with an `election_addendum_signed` warning. The existing pending
submission is `35d7370d-0c92-4413-a9d6-55fe844402d6`, and its authorization
`31726928-4e90-4ce9-8080-e03fd30d9a6e` expired at `2026-12-09 02:29:18.780 UTC`. The reserved
application artifact digest remains
`f3fe3a95820e89f5104fd80c97c783a94f0421ef692284c60e4011c6120914b0`. No accepted NOE or clinician
credential was created, and no corrected application submission was authorized. The standalone
probe is the recommended first external transaction after all listed account and operator gates are
met; the application claim is not ready.

The original `12M41` artifact and its authorization are not reusable for the corrected hospice
probe. The replacement offline artifact is:

- Private file: `/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261210.x12`.
- Run ID: `261211001`; PCN/CLM01: `CW261211001`.
- Service date: 2026-12-10; the admission date remains 2026-12-08.
- Route: primary payer ID `06014`; Stedi payer ID `GXSZD`; payer name `Medicare J6 Home Health and Hospice`.
- ISA15=`T`; one institutional 837I claim; same synthetic RHC line and $213.21 test charge.
- Raw-X12 endpoint: `https://healthcare.us.stedi.com/2024-04-01/change/medicalnetwork/institutionalclaims/v1/raw-x12-submission`.
- SHA-256: `39b09089e15feed4d4b0698bada7cdea0f0aabce149e9a799b5713742b411684`.
- File mode `0600`; no dispatch authorization is attached. The old artifact remains unchanged with its original digest.

The replacement was generated locally from the checked-in synthetic fixture and passed the focused
probe-builder tests then in place. The 2026-12-11 preflight found that the builder test asserted an
incorrect `IEA01` value and the saved candidate fails the repository evidence parser with
`CONTROL_MISMATCH`. It is not suitable for dispatch. It is not a vendor edit result or transaction.
Current payer metadata for `GXSZD` has not been authenticated in this lot.

The runner remains fail-closed. Before a separately authorized dispatch, confirm the intended Engrace
account and Test-key mode in the vendor console; resolve only `STEDI_TEST_API_KEY` from private
ephemeral configuration and refuse production-key fallback; perform the separately authorized
read-only payer lookup `GET https://payers.us.stedi.com/2024-04-01/payer/GXSZD`; reconcile the
sanitized payer response; then obtain fresh approval for this exact digest/PCN. Use local evidence
reference `STEDI-20261209` for the written support response, not as a vendor-issued ticket number.
Do not run the contract command until all these gates are satisfied.

The earlier copyable command for the saved `39b090...1684` artifact is withdrawn and must not be
executed. Do not run the single-institutional contract command against that rejected candidate, even
if its authorization flags are supplied. The corrected private artifact now has digest
`6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af` and CLM01 `CW261211002`; its
exact approval record remains **NOT GRANTED** while current Test-key/account verification and the
authenticated payer lookup are outstanding. Do not create or execute a dispatch command until a
separate approval is recorded. The current runner requires the approved artifact digest. Any future
Test key must be supplied through the approved private ephemeral environment, never in a command,
workspace `.env`, shell history, repository, or result artifact.

## What this does not prove

The narrow contract runner does not retrieve an 835, prove vendor-side idempotency, establish payer/MAC routing, Medicare enrollment, hospice-specific edits, NOE timeliness, paid-claim correction rules, tenant account isolation, OAuth approval, or MAC acceptance. Test-mode receipts are not payer certification. Test Payer ERA setup is a separate vendor-authorized workflow; do not include it here unless separately approved and documented.

## BIL-CH2-ACCOUNT-VERIFY (2026-12-09)

The approved private environment contains a non-empty `STEDI_TEST_API_KEY`; `STEDI_API_KEY` is
absent. The key was loaded from private configuration only for one authenticated read-only request;
its value was not printed, logged, or written to an artifact. The request returned HTTP `200` from
Stedi's documented Retrieve Payer endpoint:

`GET https://payers.us.stedi.com/2024-04-01/payer/MDCKC`

The sanitized payer record matched the requested identity:

- Stedi payer ID `MDCKC`; primary payer ID and alias `12M41`.
- `institutionalClaimSubmission`: `ENROLLMENT_REQUIRED`.
- `claimPayment`: `ENROLLMENT_REQUIRED`, with a multi-step enrollment process whose listed timeframe is days.
- The response contained no account-specific restriction or provisioning fields. The Payers endpoint
  response is payer-directory metadata; it does not identify the account that owns the key or prove
  account-specific institutional submission provisioning.

Test-key designation is sourced separately from the API response. The operator's earlier Stedi
console observation recorded the Engrace Hospice Production account, Test-mode access, and the
Developer key named `wardenx-stedi-api` under Test mode; no production API keys were displayed. The
HTTP `200` establishes that the configured key authenticated for this Payers request only and was
not used as evidence of Test designation. Stedi documents payer-specific Test edits for production
accounts using Test keys, accepts any payer for that workflow, and does not forward Test claims to
real payers. That public workflow statement is not evidence that this account is provisioned for an
institutional transaction or that Medicare hospice routing is qualified. Sources:
[Retrieve Payer API](https://www.stedi.com/docs/healthcare/api-reference/get-payer),
[Stedi Test claim workflows](https://www.stedi.com/docs/healthcare/test-claims-workflow), and
[Medicare Oregon Part A payer record](https://www.stedi.com/healthcare/network/MDCKC).

The prepared private probe was rechecked without regeneration or dispatch. It remains mode `0600`,
917 bytes, ISA15=`T`, ST03/GS08=`005010X223A2`, one claim with PCN `CW609120001`, one RHC service
line (0651 / Q5001) for 2026-12-08, billed $213.21, payer `12M41`. SHA-256 remains
`14401b8cd45ae55c7042601c7ae1eaecebfd5c67c58c7e533c97978543013318`. No claim POST, enrollment,
ERA retrieval, or production operation occurred.

This historical 2026-12-09 account-verification section predates the written response received that
day. The new written response resolves the vendor-stated Test-account applicability, Oregon hospice
route, adjustment-frequency distinction, shared-account/OAuth recommendation, and related boundaries
only within its stated scope. It does not supply an authenticated `GXSZD` payer record, current key
validity, provider enrollment, or account/provider identifiers observed in responses. The local
written-evidence reference is `STEDI-20261209`; this is not a vendor ticket. See
[`STEDI_WRITTEN_CONFIRMATION_20261209.md`](./STEDI_WRITTEN_CONFIRMATION_20261209.md).

Local credential hygiene remains pending. The isolated `bilch2r1` database identifies the active
synthetic `operator@stedi-test.example.test` org administrator and
`clinician@stedi-test.example.test` account as the affected identities. The normal application
password-reset endpoint requires an authenticated org administrator and fresh step-up. The local
API health endpoint on port 3001 was unavailable, so no reset was performed and no exposed password
was reused. Do not reuse either account until both passwords have been reset through the normal
application flow. No Claim.MD configuration or credential was changed or used.

## BIL-STEDI-EVIDENCE-01 (2026-12-11)

The operator-supplied Stedi Support response dated 2026-12-09 is retained in
[`STEDI_WRITTEN_CONFIRMATION_20261209.md`](./STEDI_WRITTEN_CONFIRMATION_20261209.md). It is written
vendor evidence, not a transaction. Q14/Q15/Q16/Q17/Q27-Q29/Q32/Q33 and the architecture record
classify its exact scope. The response confirms that Engrace's Production account can use Test-mode
keys for synthetic institutional 837I claims without a separate testing setting, Test submissions
are not forwarded to Medicare, a fictional RHC claim can receive a Test 277CA before enrollment,
Oregon hospice uses payer `06014` / Stedi ID `GXSZD`, and the distinct `12M41` record is general
Oregon Part A. The response also distinguishes Test Payer ERA enrollment from live Medicare ERA,
states that 276/277 status is unavailable for `06014`, and describes notice and adjustment boundaries.
No Stedi request, claim POST, enrollment, ERA retrieval, or production activity occurred in this lot.

The replacement offline artifact was generated from the checked-in synthetic RHC fixture with unique
run/control identifiers, `ISA15=T`, service date 2026-12-10 and payer `06014` in the payer loop. It is
outside Git at
`/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261210.x12`,
mode `0600`, 930 bytes, run ID `261211001`, CLM01 `CW261211001`, and SHA-256
`39b09089e15feed4d4b0698bada7cdea0f0aabce149e9a799b5713742b411684`. The original `12M41` artifact
and digest are unchanged. The previous artifact-specific dispatch authorization was not reused, and
the new artifact has no dispatch authorization.

The current key and account require a separately authorized read-only preflight. An earlier successful
authenticated payer lookup covered only `MDCKC`; it does not establish current key validity or the
`GXSZD` metadata. Before any later claim POST, an authorized account owner must verify the account and
Test-key designation in the vendor console; an operator must authorize the read-only `GET` for
`GXSZD`; the sanitized metadata must be reconciled; and the exact artifact digest/CLM01 must receive
fresh dispatch approval. The documented local response reference is `STEDI-20261209`; the supplied
response has no vendor-issued ticket number. Do not run the single-institutional runner until those
independent gates are met.

### Synthetic 835 path assessment

Stedi documents polling/reference discovery returning transaction and file-execution identifiers,
then raw file-execution input retrieval. That documented path may provide raw X12 to a future M25
adapter; it does not require inventing a JSON-to-835 mapper. The current Stedi `fetchRemittances`
method is not wired, and M25 `ReceiveAdviceInput` has no Stedi account/provider/transaction/file
execution provenance fields. M25's existing `receiveAdvice` is not an evidence-only capture path: it
persists the envelope and emits `m25.edi.835_received`, whose worker can parse and post financial
rows. It must not be connected to Stedi Test responses until a controlled non-posting qualification
boundary, response-to-account/provider/claim correlation, mismatch hold, duplicate protection and
explicit posting authorization are established.

The current M25 raw-advice store writes under the tenant bucket at a server-generated
`m25-835/<adviceId>` key and configures/verifies SSE-S3 only when
`OBJECT_STORE_REQUIRE_SSE` is enabled; this lot did not inspect or change runtime configuration. Its
staged object is subject to a prefix expiry and is deleted after successful posting. The database
persists envelope identity, hashes, payer/provider scope and parsed remittance records, while the raw
object is not an immutable archive. Existing envelope uniqueness and duplicate-payment serialization
are useful safeguards but do not substitute for Stedi account/provider/CLM01 attribution. Reuse the
M25 parser/posting path only after those boundaries are designed; otherwise keep retrieval in a
separate encrypted, append-only qualification evidence store and prevent posting.

### Follow-up qualification sequence

1. Obtain current console confirmation for the intended Engrace Test key/account, without copying the
   key into repository evidence.
2. Under separate read-only authorization, retrieve `GXSZD` metadata and preserve only a sanitized
   allowlist; stop on payer identity mismatch.
3. Obtain fresh approval naming the exact artifact digest, CLM01, Test key/account, endpoint and
   allowed single POST, plus a genuine vendor correspondence/ticket reference. A vendor response
   should be recorded separately from the operator authorization.
4. Execute only the single-institutional Test runner; inspect sanitized status and response
   classification. Do not treat Test 277CA as payer adjudication or CMS acceptance.
5. Qualify synthetic 835 separately: obtain Test Payer ERA enrollment for the intended billing
   identity, identify the Stedi payer `STEDI`, then submit a distinct Test claim and discover/poll its
   transaction and file-execution identifiers. Do not enroll or alter live Medicare ERA delivery.
6. Before any M25 ingestion, add/test explicit account, provider-record, NPI, tax ID and CLM01
   correlation, mismatch quarantine, idempotency and a non-posting review boundary. Only a separately
   authorized financial qualification may proceed to the existing M25 posting service.

### Notices, status and adjustments

- NOE/NOTR transport remains unimplemented/disabled. A later work item must bind notice rendering to
  the institutional 837I transport and enforce active `06014` institutional enrollment; local render
  or 277CA receipt cannot establish notice filing or CMS acceptance.
- Do not use the generic M41 276/277 status inquiry for `06014`. The vendor response says it is
  unavailable; separately qualify an operational FISS/DDE workflow for Medicare Return to Provider
  status.
- Preserve 277CA as a technical acknowledgment stage. It is not a 276/277 adjudication inquiry,
  remittance, payment, or financial-posting evidence.
- Pre-processing rejection corrections use the original frequency; processed hospice adjustments
  use frequency 7 for replacement and frequency 8 for void per the written response. Keep existing
  dispatch/completion gates fail-closed pending payer/MAC-specific transaction and completion
  qualification. Do not infer payment, release ownership or post adjustments from a technical receipt.

## BIL-CH2-PREFLIGHT (2026-12-11)

The operator corrected the credential reference: the key actually used for this qualification is
`chartwarden-stedi-api-key`; `wardenx-stedi-api` is a separate key in the portal and was not used. The
operator confirmed the exact key's Test designation for the intended Engrace account and its mapping
to the private `STEDI_TEST_API_KEY` value. This confirmation is key-specific and is not inferred from
the portal TEST toggle or either HTTP response. The agent did not independently view the portal.
Earlier runbook observations naming `wardenx-stedi-api` are retained as historical observations of
that separate key; the earlier qualification credential reference is corrected here.

The ignored workspace `.env` is a symlink to the existing private
`/home/jacob/.local/share/chartwarden/private/chartwarden.env` (target mode `0600`, parent mode
`0700`). Inspection found one nonempty `STEDI_TEST_API_KEY` entry and no `STEDI_API_KEY` entry; values
were not printed. The process used an empty inherited environment, loaded only `STEDI_TEST_API_KEY`
from that file, kept `STEDI_API_KEY` unset, and invoked Bun with `--no-env-file`. The workspace entry
was preserved. The root `.dockerignore` excludes `.env`, `.env.*`, and `**/.env*`; root Compose does
not pass the Test key to API or worker. No credential was copied, generated, rotated, or relocated.

The first authorized GET returned HTTP 200 at `2026-12-11T21:04:16.347Z`, but the sanitizer dropped
the top-level `payer` object before recursive filtering. That raw response was discarded and no values
were retained; this earlier attempt is recorded as a sanitizer failure. After offline fixture tests
passed with the corrected typed allowlist, the operator authorized exactly one additional request.
The second GET returned HTTP 200 at `2026-12-11T21:42:42.265Z`; there was exactly one request, no
retry, and redirects were refused. The sanitized evidence captured:

| Field | Returned value |
|---|---|
| `payer.stediId` | `GXSZD` |
| `payer.primaryPayerId` | `06014` |
| `payer.displayName` | California Home Health And Hospice (Medicare California Part A) |
| `payer.aliases` | `06014`, `1947` |
| `payer.names` | `HH+H Region D`, `Noridian (NHS) - California` |
| `payer.operatingStates` | `CA` |
| `payer.programs` | `MEDICARE` |
| `payer.coverageTypes` | `dental`, `medical` |
| `payer.transactionSupport.institutionalClaimSubmission` | `ENROLLMENT_REQUIRED` |
| `payer.transactionSupport.claimPayment` | `ENROLLMENT_REQUIRED` |
| `payer.transactionSupport.claimStatus` | `NOT_SUPPORTED` |
| `payer.enrollment.ptanRequired` | `true` |
| `payer.enrollment.transactionEnrollmentProcesses.institutionalClaim` | `MULTI_STEP`, `WEEKS`; `requestedEffectiveDate` absent |
| `payer.enrollment.transactionEnrollmentProcesses.claimPayment` | `MULTI_STEP`, `WEEKS`; `requestedEffectiveDate` and `supportedAggregationPreferences` absent |

The authenticated IDs match the written confirmation, but display name, aliases/names, and operating
state identify California rather than Oregon. The hospice payer identity is therefore unresolved.
The API's institutional and ERA enrollment statuses are payer-directory capabilities, not this
account's enrollment status. Vendor-written Test-mode support before Medicare enrollment does not
establish whether separate Stedi transaction enrollment is required for this account's Test workflow.
The status `NOT_SUPPORTED` agrees with the written 276/277 limitation. Do not infer unreturned
account-specific restrictions or provider enrollment. The API's documented payer record includes
names, aliases, supported use cases, transaction support, and enrollment-process information
([Retrieve Payer API](https://www.stedi.com/docs/healthcare/api-reference/get-payer)); this is not
account-specific provisioning evidence.

The single additional GET authorized for this continuation is complete. A further GET requires fresh
explicit authorization. No claim POST or other Stedi API operation occurred. Dispatch remains
**NOT GRANTED** pending resolution of the Oregon/California payer-directory discrepancy and
account/provider transaction-enrollment questions.

The exact corrected artifact was reverified before the request: 922 bytes, mode `0600`, SHA-256
`6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af`, `ISA15=T`, payer `06014`,
control `261211002`, `CLM01=CW261211002`, service date 2026-12-10. The earlier 12M41 and malformed
06014 artifacts remain unchanged. Dispatch remains **NOT GRANTED**.

The original 06014 candidate (`...20261210.x12`, digest
`39b09089e15feed4d4b0698bada7cdea0f0aabce149e9a799b5713742b411684`) remains preserved but rejected:
its `IEA01` held the run ID and its `IEA02` did not match `ISA13`; the independent X12 evidence
parser returned `CONTROL_MISMATCH`. The standalone probe builder and regression were corrected.
The new private artifact is `...20261211.x12`, 922 bytes, mode `0600`, digest
`6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af`, with `ISA15=T`, payer `06014`,
control `261211002`, and unique `CLM01=CW261211002`. The independent parser accepts the single 837I
claim. Envelope counts and correlations are checked: `GE01=1`, `GE02=GS06`, `SE01=27`, `SE02=ST02`,
`IEA01=1`, and `IEA02=ISA13`. The earlier 12M41 and malformed 06014 artifacts remain unchanged.

The defect was isolated to the standalone probe builder. The production M23 writer
`wrapTransaction` already emits correct `GE` and `IEA` counts/control correlations, and its focused
golden claim-loader regression passed. The runner now requires the exact approved artifact digest.
Its one-POST guard is in-memory and applies per invocation only; it has no machine-enforced expiry or
revocation. A timeout remains uncertain and must not be retried without separately authorized
reconciliation.

Focused suites passed 122 tests across five files; two vendor-gated tests were skipped. The targeted
`x12-837-client` typecheck, changed-file Biome check, synthetic fixture PHI scan and independent
artifact parser passed. Dispatch remains **NOT GRANTED**. See the [BIL-CH2-T1 approval record](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md)
for the exact artifact and current blockers: resolve the Oregon/California payer-directory
discrepancy and establish account/provider transaction-enrollment evidence. Credential identity is
operator-confirmed. No claim POST occurred.

## Before declaring #727 complete

The written Q14/Q15/Q16/Q17/Q27-Q29/Q32/Q33 scope is filed under local evidence reference `STEDI-20261209`; do not represent it as a vendor ticket number. The first T1 result is a correlated Test rejection, so #727 remains open. Preserve the failed result and Vitest exit code; a future attempt needs a corrected offline artifact and separate one-POST authorization. Keep outstanding payer/MAC, enrollment and legal approvals explicit. A `BLOCKED`, `FAIL`, or `NOT_RUN` artifact keeps #727 open.

## BIL-CH2-T1 outcome (2026-12-11)

This section supersedes the earlier pre-dispatch statements in this runbook that no claim POST had
occurred. The operator authorized one exact Test-mode institutional Raw X12 request; that
authorization was consumed by one POST and does not authorize a retry or another vendor request.
See the [T1 approval record](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md) for the full evidence.

The request used the unchanged protected 922-byte artifact with SHA-256
`6decdb6da05c97d179816ae7dd39b7967d3ab2f916100a595068a821c29852af`, CLM01 `CW261211002`,
`ISA15=T`, payer `06014`, and service date `2026-12-10`. Exactly one POST went to the approved
institutional Raw X12 endpoint; no other Stedi API operation, retry, or poll occurred. The private
attempt marker was fsynced before the request and now prevents reuse of this artifact across later
process starts. The raw response, sanitized result, and marker remain outside the repository with
mode `0600`.

The Test endpoint returned HTTP `400 BAD_REQUEST` and a correlated synchronous one-claim 277CA. The
response control/transaction/claim identifier was `261211002`; the trace ID was
`749676d8-3039-4a03-b8f9-9acc9e5f0f4e`; returned PCN `CW261211002` and payer `06014` matched the
approved request. The claim-level status was `A8:510`, effective `2026-12-11`. The API's JSON
`errors[].code=33` was accompanied by the sanitized message that service date `2026-12-10` was later
than transaction date `2026-12-08`. The artifact's 837I has `BHT04=2026-12-08`, earlier than its
service date. X12 defines category A8 as rejection for a relational-field error and status 510 as a
future date ([category list](https://x12.org/codes/claim-status-category-codes),
[status list](https://x12.org/codes/claim-status-codes)). The JSON error code 33 is not being
misidentified as X12 status 33.

Disposition: the Test transport/response contract was exercised and a correlated 277CA rejection was
received; the claim failed Stedi's Test edits. The earlier A1 receipt indication is not adjudication
acceptance. This is not Medicare acceptance, adjudication, payment, remittance, or financial
evidence. No external or application financial state changed.

The payer route remains narrowly reconciled for this exact probe. CMS contractor code `06014` and
J6 HH+H coverage include both Oregon and California; the authenticated Stedi directory's California
display name and `CA` operating-state value remain unchanged and inconsistent with broader coverage.
Stedi's December 9 written confirmation explicitly names GXSZD/06014 as the Oregon hospice Test
route. This does not correct the catalog metadata or qualify production routing. The directory's
`ENROLLMENT_REQUIRED` values remain payer-level production metadata; the written support response
permits this synthetic RHC Test probe before Medicare enrollment. No Medicare institutional or ERA
enrollment was created or verified.

The initial runner invocation failed before its test body because Vitest 5 was started through Bun;
there was no attempt marker or response, and no request occurred. The dedicated runner now launches
Vitest under the repository CI Node 22.23.5 runtime and refuses unsupported Node versions. Offline
focused suites passed 19 tests with two vendor-gated cases skipped. Changed-file Biome, targeted
TypeScript, staged PHI/secret scans, and `git diff --check` passed. The actual live test had two local
assertions pass and the vendor rejection caused the overall qualification status to be `FAIL`.

## BIL-CH2-T1-R1 offline date correction (2026-12-12)

This continuation is preparation only. It made no Stedi request and grants no dispatch approval.
The confirmed source defect was the standalone probe fixture's hardcoded `2026-12-08 12:00` creation
stamp surviving after the service and statement dates were set to `2026-12-10`. Stedi's future-date
edit evaluates applicable claim and service dates against transaction date. In the rejected payload,
the two relevant `2026-12-10` occurrences are `DTP*434` (statement period) and `DTP*472` (the RHC
line); the retained repeated vendor descriptions do not identify the qualifier individually. Stedi's
published BHT definition says BHT04/BHT05 are the business-application creation date/time
([future-date edit](https://www.stedi.com/changelog/new-claim-edit-invalid-future-dates),
[BHT reference](https://www.stedi.com/edi/x12-005010/segment/BHT)).

The probe builder now receives one actual creation instant and writes its UTC date/time consistently
to ISA09/ISA10, GS04/GS05 and BHT04/BHT05. A probe-specific chronology validator checks real calendar
dates, matched creation stamps, statement ordering, service-in-period, admission/service chronology,
and DOB validity separately; unknown date-bearing qualifiers fail closed. It allows same-day service
and creation dates. The date validator runs in the builder and in the exact-digest pre-dispatch gate,
in addition to the independent X12 evidence parser. The prior `A8:510` rejection and JSON error code
33 remain clearly distinguished; no response status is converted into adjudication evidence.

The new protected candidate is
`/home/jacob/.local/share/chartwarden/private/stedi-20261209-confirmation/stedi-oregon-hospice-raw-837i-20261212-r1.x12`:
922 bytes, mode `0600`, SHA-256
`96da06f8c58a7a278472495d4598da3406ae30829731dc738824d41490b58f7e`, CLM01 `CW261212001`,
control `261212001`, `ISA15=T`, payer `06014`, service and statement `2026-12-10`, transaction
creation `2026-12-11T23:03:06.085Z`. The independent parser accepted one 837I claim and its control
relationships; the semantic date gate passed. The only payload changes from the rejected probe were
fresh controls/PCN and coherent actual envelope/BHT creation stamps. Claim frequency, amount, provider,
diagnosis, admission and service facts were preserved. Earlier 12M41, malformed-IEA and consumed T1
artifacts remain unchanged; the T1 attempt marker and response remain preserved.

The production M23 renderer already derives ISA/GS/BHT stamps from the durable first-allocation
`renderedAt`; retries of an existing attempt reuse its saved number and timestamp, while a new attempt
gets a new memo. The M23 render path did not need a source change. This confirms fresh, stable
envelope creation stamps for a new attempt and byte-stable stamps for its retry; it does not add a
general M23 rule for future service dates. The dedicated runner now binds the new digest and calls
the shared exact-digest, independent-structure, identity, Test-mode and date pre-dispatch verifier
before constructing transport and again at its isolated fetch boundary. It remains fail-closed until
fresh exact-artifact authorization is supplied. Existing previous-attempt markers are not reset or
removed.

Focused tests: **117 passed, 2 vendor-gated skipped** across the probe builder, sandbox boundary,
837I writer, claim loader and M23 submit-render tests. The x12 client build, changed probe test type
check, preparation-script typecheck and changed-file Biome passed. A broader scripts-project typecheck
is blocked by the separately existing `scripts/openapi/enrichments.ts:1465` missing
`AckQuarantineScopeBodySchema` export. No credential was loaded; no Stedi GET, POST or polling
occurred. The new artifact's exact single-POST approval remains **NOT GRANTED**. See the
[R1 approval record](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md#bil-ch2-t1-r1-offline-correction-2026-12-12)
for the exact proposed scope and verification evidence.

At the offline-preparation checkpoint, the R1 candidate had not been dispatched and had no attempt
marker. The later live attempt is recorded below. The rejected T1 artifact remains consumed; do not
resend it. Do not automatically regenerate, poll, or submit. The exact original T1 outcome is
`BIL_CH2_T1_REJECTED`; PR #1301 remains unchanged and unpublished.

## BIL-CH2-T1-R1 live attempt (2026-12-12)

The operator authorized exactly one POST of the corrected R1 artifact under authorization reference
`BIL-CH2-T1-R1-LIVE`, using the existing operator-verified Test credential and written confirmation
reference `STEDI-20261209`. The dedicated runner passed its final exact-digest, independent X12,
identity, Test-indicator and semantic-date checks. It wrote the digest-bound one-shot attempt marker
before invoking fetch. One POST invocation reached the approved Raw X12 fetch boundary; no retry,
redirect, GET, poll or other external request occurred.

The runner result is `BLOCKED / ambiguous_vendor_outcome` with `requestSent=true`. The attempt marker
records `POST_MAY_HAVE_BEEN_SENT`. No HTTP response or raw response body was captured, so there is no
HTTP status, Stedi identifier, response digest or correlated 277CA evidence. Whether the vendor
received or processed the request is unknown. The corrected service/transaction date relationship
passed offline but its live acceptance is unverified. This is `BIL_CH2_T1_R1_IN_DOUBT`, not accepted
or rejected.

The corrected artifact and its one-shot marker are consumed for dispatch. Do not retry, poll, or
submit this artifact again. Any reconciliation or subsequent transaction requires a fresh explicit
authorization for that operation. The prior T1 rejection artifact, marker and response remain
preserved. No application worker, production transport, enrollment, Medicare adjudication or
financial state was changed. See the
[R1 approval record](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md#bil-ch2-t1-r1-live-execution-2026-12-12)
for protected evidence paths and digests.

## BIL-CH2-T1-R1 reconciliation (2026-12-12)

The operator authorized a bounded read-only campaign for `CW261212001` (maximum nine GET attempts,
no retry). Three GETs were made with the operator-confirmed Test key reference; `STEDI_API_KEY` was
unset and Bun env-file loading was disabled:

1. Test-mode outbound 837 List Transactions, filtered by exact PCN/business identifier 127 and the
   UTC window derived from the durable POST marker: HTTP 200, no matching original 837 candidate on
   the first page.
2. Test-mode inbound 277 List Transactions with the same PCN, element and time scope: HTTP 200,
   returning transaction `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9` and file execution
   `1613f670-8414-4db3-aec9-e30c2984cba6` as a candidate.
3. File Execution Input for that candidate: HTTP 302. The returned temporary URL did not satisfy
   the runner's exact HTTPS storage host/path allowlist. Its signed URL was not retained or logged,
   and no document-download request was sent.

The campaign stopped safely after request three. It did not retrieve the original 837I, raw 277CA or
structured 277CA Report. No report request, polling, POST, write, or financial operation occurred.
The temporary URL's exact host/path was not captured, so the failed allowlist component is unknown.
Do not broaden the storage allowlist by assumption. A further retrieval requires new authorization
and confirmation of the vendor's temporary-storage contract.

The operator's portal observation (TEST, `CW261212001`, 837I, payer `06014`, $213.21, service date
2026-12-10, Submitted/Received, receiver A1:19 / AY and claim A1:16 / PR / WQ) remains operator
supplied, not API-retrieved; its displayed timezone is unverified. The List Transactions response
adds a correlated Test-mode 277 candidate but is not a parsed acknowledgment. The vendor-side exact
837 digest, raw acknowledgment hierarchy and structured report remain unverified. Disposition:
`BIL_CH2_T1_R1_RECONCILIATION_PARTIAL`. The original `POST_MAY_HAVE_BEEN_SENT` marker and
uncertain synchronous result remain unchanged; do not resubmit. See the
[reconciliation record](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md#bil-ch2-t1-r1-reconciliation-2026-12-12).

Focused offline verification passed 16 discovery/reconciliation tests, the package TypeScript build,
changed-file Biome, PHI and secret scans, and `git diff --check`. The broader scripts typecheck still
reports the unrelated `scripts/openapi/enrichments.ts:1465` missing
`AckQuarantineScopeBodySchema` export.

## BIL-CH2-T1-R1-RECONCILE-R1 structured report (2026-12-12)

The operator authorized at most seven new read-only GETs. Four were made; the three earlier requests
remain preserved. The structured report endpoint returned HTTP 200 for transaction
`ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9`, report digest
`a811a4f8456fe272baaf7933d237a3f390b83e86858afd2b6ac7e13ffcb6ef52`. Offline parsing of the saved
response correlated PCN/trace `CW261212001`, service date `2026-12-10`, amount `$213.21`, provider
NPI `1234567893`, receiver `A1:19 / AY`, and claim `A1:16 / PR / WQ`, with no rejection status. The
report does not return payer ID or Test-mode metadata; Test mode is associated through the matching
previously discovered inbound transaction metadata and operator-confirmed key provenance. This
confirms Stedi Test validation only.

The original 837 search was repeated in two narrow Test-mode outbound 837 queries for the exact PCN
and bounded attempt window: CLM01 element 102, then the same PCN without an element filter. Neither
returned a candidate. Exact original 837 byte equality remains pending.

The single acknowledgment File Execution Input request returned HTTP 302. Its temporary URL host was
`stedi-default-core-artifacts-110880587326.s3.us-east-1.amazonaws.com`, which is not the exact host
in the public example. It was refused; no signed URL, query or object path was retained, and no S3
download was attempted. Do not add a wildcard `amazonaws.com` rule. Raw 277CA retrieval remains
blocked pending authoritative confirmation of the account-suffixed host contract. The structured
report evidence remains valid independently of the raw download.

Current disposition is `BIL_CH2_T1_R1_ACK_VERIFIED_ORIGINAL_PENDING`: successful Stedi Test validation
is established, while original artifact byte correlation and raw X12 acknowledgment retrieval are
not. No resend, retry, application-worker processing, payer adjudication, financial posting,
enrollment change or production action occurred. See the [dated approval record](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md#bil-ch2-t1-r1-reconcile-r1-2026-12-12).

The private reconciliation journal and append-only request log remain under
`~/.local/share/chartwarden/private/stedi-20261209-confirmation/`; raw response data and supplemental
reparse evidence are mode `0600`. Do not commit those private files. Further external retrieval
requires a new explicit authorization and a verified temporary-storage host contract.

## BIL-CH2-T2-PREP local application readiness (2026-12-12)

This preparation was performed on local branch `feat/billing-stedi-test-qualification` at source
revision `12e30a4ee53f6b3c8db56115e85d775a441ef8c1`. No fetch or branch synchronization was
performed. The operator reported that remote PR #1301 had advanced to
`d0c50e89807c363bb827907379e38120364fb806` and that #1302/#1303 had merged to main; those remote
states were not independently verified in this task. No remote migrations were pulled, merged,
renumbered or applied. The local `bilch2r1` ledger remains at 845 applied migrations, latest
`1608_m23_stedi_test_report_evidence.sql`. Reconcile the reported remote migration renumbering and
ledger compatibility in the separately planned controlled branch audit.

The existing PostgreSQL and Valkey containers were reused. PostgreSQL identifies the database as
`bilch2r1` on loopback port 55441; Valkey remains on loopback port 55442, queue namespace DB 2.
The application role was verified as `chartwarden_app` with `BYPASSRLS` disabled. No API or worker
process was running, and none was started. The known submission queue had no waiting, active or
delayed jobs; no worker was available to dispatch queued work. The target submission also had no
submission-requested outbox event. No Stedi credential was loaded into any process and no external
request was made. Keep the worker stopped until a credential-free, source-matched runtime and queue
disposition have been explicitly verified.

The existing application claim remains `e79ba1eb-8a40-42f7-810f-d9ecbdebed21`, version 1,
state `VALIDATING`, service date 2026-12-10, type of bill 813, total charge 21,321 cents and expected
payment 20,895 cents. Its existing submission `35d7370d-0c92-4413-a9d6-55fe844402d6` remains
`queued` / `pending`, with no dispatch start, response or acknowledgment. Its stored clearinghouse
vendor is `stedi`; the old authorization `31726928-4e90-4ce9-8080-e03fd30d9a6e` is expired, bound to
the local `STEDI` format fixture and credential reference `fixture:chartwarden-billing-test`, and
must not be reactivated or reused. It is not the qualified 06014 / GXSZD route.

The original protected artifact row `71f52891-0286-481d-9f52-6e2413933b24` remains encrypted under
key version `v1`, length 956 bytes, SHA-256
`f3fe3a95820e89f5104fd80c97c783a94f0421ef692284c60e4011c6120914b0`. It was not decrypted,
changed or replaced. No new claim, submission, authorization or artifact was created. The claim's
`latest_submission_id` is null despite the existing submission row, and
`latest_validation_run_id` points to `80cf58b9-ed5f-4dec-be54-278996a7084c`, for which no validation
row exists. Do not repair either pointer with direct SQL; resolve through an owning application
workflow or investigate the persistence inconsistency separately.

The persisted validation run `16e3d5fc-1f17-4878-b3fc-5b088eeeeba3` records 26 rules: 23 passed,
2 failed, and 1 warning. Blocking failures are `noe_timeliness_5d` and
`physician_credentials_active`; `election_addendum_signed` is a warning and is nonblocking for the
2026-12-10 service date under the current enforcement-discretion window. Admission and election
remain active, and the signed election and CTI evidence remain present. There is no NOE record with
acknowledged acceptance. Do not fabricate MAC/CMS filing or acceptance evidence. The synthetic
physician records do not have verified M40/NPPES provenance and confirmed Oregon license evidence;
do not invent a real license or mark external verification complete. No reviewed synthetic fixture
was identified that can legitimately satisfy those regulatory checks.

Financial inputs remain the previously configured synthetic FY2027 non-HQRP rate, labor share,
Oregon wage-index fixture and sequestration assumption. The claim's $213.21 charge and $208.95
expected payment match the recorded fixture calculation. These values are test assumptions, not
provider enrollment, authoritative reimbursement or payment evidence. Existing clinical, payer and
pricing facts were not changed.

The two synthetic Stedi identities remain subject to password rotation. Complete password resets
for `operator@stedi-test.example.test` and `clinician@stedi-test.example.test` through Staff
Management using an authorized organization administrator, fresh step-up and the ordinary
Better Auth reset workflow (`POST /api/v1/orgs/:orgId/users/:userId/password-reset`). Do not reuse
their affected credentials or write password hashes directly. The API was unavailable, so no reset
or authenticated browser workflow was performed.

Existing intercepted worker evidence remains historical qualification evidence only. The prior
disposable cases cover controlled success, rejection, ambiguous transport and report reconciliation;
they are not genuine vendor outcomes. The genuine standalone T1 structured report remains separately
correlated to `CW261212001` and establishes Stedi Test validation only. The raw acknowledgment and
exact original 837 byte retrieval remain open under BIL-STEDI-RAW-EVIDENCE. No worker tests were
replayed against their already-used persistent fixtures because preparation can create submission
authorizations, queue jobs and durable evidence. The live worker remains stopped, and no genuine
Stedi credential or endpoint was used.

Focused offline verification completed without loading either Stedi credential: 5 files / 136 tests
passed across M23 synthetic transport, claim rendering/submission and Stedi transport/report suites;
the targeted billing-rule run passed 20 tests with 139 filtered and 1 skipped; 4 additional focused
files passed 48 tests. These checks exercise local contracts and controlled fixtures, not the
blocked application claim. No migration, claim mutation, artifact reservation, external request or
production configuration change occurred.

### T2-PREP disposition

`BIL_CH2_T2_PREP_PARTIAL`. The application-generated claim is not valid or ready for a fresh
reservation: it still fails NOE timeliness and physician credentials, has an expired authorization
for the wrong local payer fixture, and has inconsistent latest-validation/submission pointers. No
new claim-specific artifact was reserved and no exact dispatch approval was prepared. The task's
intercepted worker evidence exists, but this claim has not passed normal validation or the required
application workflow.

Next actions are: rotate both synthetic account passwords through the normal MFA/step-up ceremony;
obtain or supply legitimate NOE acceptance evidence through a separately authorized qualification
path; complete NPPES and Oregon-license verification through the owning M40 process; resolve the two
claim pointer inconsistencies through supported application behavior; then assemble/revalidate and
reserve a new version-bound artifact using the qualified 06014 / GXSZD Test route. Run only
intercepted worker qualification on disposable claims, with no Test credential in the API/worker.
After these prerequisites pass, prepare a fresh exact-digest single-attempt approval record, still
`NOT GRANTED`. Do not dispatch from this checkpoint. Preserve the existing claim, expired
authorization, encrypted artifact, queue evidence, migration ledger and all prior standalone
artifacts/attempt markers. Perform the remote branch/migration reconciliation separately; the local
qualification branch remains unpublished.

## BIL-INTEGRATION-02A reconciliation (2026-12-12)

The local Stedi branch was reconciled with the fetched PR #1301 branch and current main using ordinary
local merges. The final unpublished integration commit is `9224ab906467558cb9d5c43291b61790ce43b16d`.
PR #1301 remains Draft. See the [integration and migration-compatibility audit](./BIL_INTEGRATION_02A_MIGRATION_COMPATIBILITY.md)
for conflict resolutions, verified full-filename checksum mappings, the read-only `bilch2r1` ledger,
the unresolved applied 1598 checksum drift, and the per-database transition procedure. No persistent
qualification migration or service start occurred, and T2-PREP remains partial.

## BIL-INTEGRATION-02A-R2 — final main reconciliation (2026-12-12)

The local branch now includes main through `f6d2a1f249cc093dc7b4719640c0303b2e02c79a` by a
normal local merge. The resulting source checkpoint is recorded in the integration audit.
PR #1301 remains Draft at its separately verified remote head; this local branch has not been
pushed. M23 ring-secret format and #1339 HTTPS/MLLP applicability were audited there. The default
M23 writer remains legacy, the dedicated Stedi Test credential remains separate, and no Test or
production credential was loaded for the checks in this reconciliation.

The earlier statement that no genuine standalone transaction had occurred is superseded by the
dated BIL-CH2-T1 records: the exact synthetic `CW261212001` probe has a genuine correlated Stedi
Test structured 277CA report confirming Test validation. That does not establish Medicare
acceptance or adjudication, financial evidence, raw X12 retrieval, or ChartWarden worker dispatch.
The raw 277CA and exact original 837I byte retrieval limitations remain open. No new Stedi or
Claim.MD request was made in R2.

The workspace `.env` was not sourced by R2 checks. Nested Bun commands were run with
`BUN_OPTIONS=--no-env-file`; the earlier test-helper incident and its corrected regression are
documented in the integration audit. No credentials were printed or included in generated artifacts.

The persistent `bilch2r1` database remains frozen under Path C due the incompatible historical 1598
checksum and incomplete role-grant provenance. `bil_e2e_local` and `bilch2r1` were not accessed or
migrated. The unexpectedly restarting `bil_e2e_local` API and worker containers were stopped; do not
restart them as part of the Stedi branch workflow. The isolated disposable PostgreSQL used for the
M23 ring and tenant-clearinghouse live tests was removed after both suites passed.

Source verification on the integrated checkpoint passed build, full typecheck, all 56 architecture
fitness gates, focused M23/transport regressions, and both M23 disposable live suites. The full
repository test campaign was not repeated; prior shard skips and printed-total inconsistencies
remain limitations. The T2-PREP claim is still invalid for external dispatch because NOE and
physician credential validation, synthetic account password rotation, and historic claim-pointer
recovery remain unresolved. No live worker dispatch is authorized.

## STEDI-F2A secure-download qualification (2026-12-17)

The offline account-bound downloader correction is recorded in
[`STEDI_F2A_SECURE_DOWNLOAD_QUALIFICATION.md`](./STEDI_F2A_SECURE_DOWNLOAD_QUALIFICATION.md). The
vendor-confirmed account-specific hostname is available only to the standalone Engrace Test
reconciliation when bound to the fixed account designation and exact file execution ID. The shared
application discovery path remains generic-host-only until an account-bound application
configuration contract is established. No production allowlist or default changed, and the
long-term stability of the hostname remains open.

At F2A close, the known-inbound-277 raw retrieval mode was prepared but not run. A later authorized
F2B preflight stopped because the one-use journal already contained a reserved `input_277` GET
(sequence 4, `2026-12-17T15:32:25.835Z`, no HTTP status). This invocation made zero external GETs;
the prior attempt's wire outcome is unknown, so the one-use state was preserved and not resumed.
No raw 277CA bytes were qualified. See the [STEDI-F2B retrieval record](./STEDI_F2B_RAW_277CA_RETRIEVAL.md).
The previous F2B attempt remains consumed with an unknown wire outcome. A separate recovery lot is
recorded under [STEDI-F2B-R1](./STEDI_F2B_R1_RAW_277CA_RECOVERY.md). Its one approved runner
invocation stopped before durable request reservation or external egress. Do not retry it or open
another recovery campaign automatically. It reuses the existing structured report locally and allows
only the exact known acknowledgment input plus its validated storage GET.
At F2A close, the F2C direct-identifier and bounded Test inventory discovery alternatives remained
unexecuted.

## STEDI-F2C original outbound 837I retrieval (2026-12-18)

The final bounded outbound recovery campaign is recorded in
[`STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md`](./STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md). The preserved
submission SHA-256 was verified before credential resolution. One Test-mode List Transactions GET
returned an outbound 837 record with the synthetic PCN, but its timestamp or ISA/GS/ST controls
did not correlate to the protected submission. The campaign stopped after that response: no
execution was selected, no File Execution Input or storage GET was made, no raw 837I was retrieved,
and no POST occurred. The campaign journal is consumed and must not be replayed.

The list query used `mode=test`, `transactionSetId=837`, the authorized UTC time window, and
`pageSize=100`, with no direction, business identifier, element, or first-page token filter. The
response refusal prevented reliable item-count and pagination assessment; one request is the full
recorded count. The F2B and F2B-R1 raw 277CA paths remain closed and were not invoked by F2C.

Preliminary PR #1301 assessment: the unqualified artifact-recovery path can remain disabled and
fail closed while the safe worker implementation scope proceeds toward review, if review confirms
that raw original-837 retrieval is not an acceptance criterion. Confirm that against the current
PR diff in STEDI-F3. PR #1301 remains Draft; issue #727 remains open. STEDI-F3 is the next planned
lot for controlled mainline synchronization and migration compatibility review. Preserve the
unresolved migration 1598 evidence and do not start another F2C recovery campaign.
