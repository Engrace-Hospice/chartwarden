# Runbook: Stedi synthetic contract qualification (issue #727)

**Reviewed:** 2026-12-09. The vendor suite is [`stedi-sandbox-contract.test.ts`](../../../packages/x12-837-client/src/clearinghouse/stedi-sandbox-contract.test.ts). The first-claim probe is `bun run test:stedi:single-institutional`; the broader `bun run test:stedi:contract` includes additional submissions. The ordinary `bun run test` suite and CI do not contact Stedi.

## BIL-CH2-R1 checkpoint (2026-12-09)

The narrowly scoped first vendor probe is `bun run test:stedi:single-institutional`. It reuses
the existing gated runner but permits exactly one Raw X12 institutional POST and records only
`raw_x12_claim` as required vendor evidence. The fetch boundary refuses JSON, notices and a
second request. It requires the same dedicated Test credential and operator/vendor confirmation
gates below. It is **not** application-worker qualification and must not be run before exact
operator approval. The broader `test:stedi:contract` command still includes additional uploads.

**PR #1301 local application evidence:** The isolated `bilch2r1` database on loopback port 55441 and
Valkey on 55442/2 contain a synthetic tenant, provider, clinical records and claims assembled through
the normal Billing API. Migration 1605 adds a separate `stedi_test` authorization and protected
artifact reservation; 1607 protects the original synchronous response; 1608 allows later protected
277CA report evidence beside that synchronous response. Migration 1608 replaces one-per-submission
uniqueness with separate idempotency keys for the original response and each vendor report, so the
deployment migration gate classifies it as `contract` and holds automatic application until the
operator applies it using the held-migration procedure documented in
[`m25-835-deployment.md`](../../runbooks/m25-835-deployment.md). The application worker uses
the dedicated `STEDI_TEST_API_KEY` only, with a network-denying fetch unless a separately approved
runtime explicitly supplies transport. No Stedi request has been made.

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

Public docs explain these product modes; they do not prove that ChartWarden's account is enabled or that its hospice workflows are supported. Q14 written confirmation and a vendor authorization reference are prerequisites.

## Human authorization and environment isolation

Before execution, an authorized account owner must independently open the Stedi account console (or another vendor-controlled credential inventory) and verify that the selected credential is a **Test-mode API key created under an authorized Production Stedi account**. Record the account/reference and confirmation in an approved ticket or vendor correspondence. Do not copy the key into evidence. If key type, account type, authorization or written Q14 confirmation is uncertain, stop.

`STEDI_CONTRACT_KEY_IS_TEST=yes` and `STEDI_CONTRACT_OPERATOR_AUTHORIZED=yes` are human attestations only. The test cannot inspect key mode; there is no cryptographic or API-based credential-mode check in this workflow. The guard does not rely on key format, a key prefix, `ISA15`, or Stedi rejecting an unsafe request. Independent verification is the safety control.

The runner fails closed unless all gates are present:

- `STEDI_TEST_API_KEY`: the account owner's Test-mode API key, supplied only by an approved ephemeral secret mechanism.
- `STEDI_CONTRACT_CONFIRM=synthetic-only`: operator confirms approved synthetic fixtures only.
- `STEDI_CONTRACT_KEY_IS_TEST=yes`: operator attests key mode was verified in the vendor-controlled console.
- `STEDI_CONTRACT_OPERATOR_AUTHORIZED=yes`: operator explicitly authorizes this run.
- `STEDI_CONTRACT_AUTHORIZATION_REF`: a non-sensitive ticket reference such as `OPS-727`.
- `STEDI_CONTRACT_VENDOR_CONFIRMATION_REF`: a non-sensitive vendor confirmation reference such as `VENDOR-727`.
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

The read-only Stedi Test-account preflight did not run: `STEDI_TEST_API_KEY` was absent from the
current process and the inspected private configuration key names. No Stedi request was made. The
current Stedi Payers API requires an API key, so account authentication, account attribution,
transaction provisioning, and an account-scoped payer record remain unverified.

The public Stedi Payer Network currently lists **Medicare Oregon Part A** with primary payer ID
`12M41`, Stedi payer ID `MDCKC`, Medicare program, Oregon coverage, and institutional claim (837I)
submission supported with enrollment required. This is a candidate for the Test payer-specific
edits workflow only. Test claims are not sent to a payer; this directory record is not proof of
ChartWarden's Medicare hospice MAC route, account provisioning, enrollment, or production
qualification. Recheck it with the authenticated Payers API before dispatch because payer records
can change. Sources: [Stedi payer record](https://www.stedi.com/healthcare/network/MDCKC),
[Stedi Payers API](https://www.stedi.com/docs/healthcare/api-reference/get-payers), and
[Test claim workflows](https://www.stedi.com/docs/healthcare/test-claims-workflow).

The separate one-claim contract probe now targets primary payer ID `12M41`; the Stedi Test Payer
`STEDI` remains reserved for a later, separately enrolled ERA scenario. Its controlled synthetic
artifact is stored outside the checkout at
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

The runner is fail-closed until the private Test key is recovered and independently verified in the
Stedi account, account-scoped payer metadata is checked, Stedi's required written confirmation is
recorded, and the operator approves the exact probe artifact. The narrow command is:

```bash
STEDI_CONTRACT_SCOPE=single-institutional-raw \
STEDI_CONTRACT_RUN_ID=609120001 \
STEDI_CONTRACT_ARTIFACT_FILE=/home/jacob/.local/share/chartwarden/private/stedi-single-institutional-probe-20261209.x12 \
STEDI_CONTRACT_RESULTS_FILE=/home/jacob/.local/share/chartwarden/private/stedi-single-institutional-contract-result.json \
STEDI_CONTRACT_CONFIRM=synthetic-only \
STEDI_CONTRACT_KEY_IS_TEST=yes \
STEDI_CONTRACT_OPERATOR_AUTHORIZED=yes \
STEDI_CONTRACT_AUTHORIZATION_REF=replace-with-approved-reference \
STEDI_CONTRACT_VENDOR_CONFIRMATION_REF=replace-with-written-confirmation \
bun run test:stedi:single-institutional
```

Supply `STEDI_TEST_API_KEY` through the private ephemeral environment, never in this command, shell
history, repository, or result artifact. Replace the two reference values with actual approved opaque
references before running; the placeholders deliberately fail the authorization and vendor evidence
gates. This command makes exactly one upload only after its gates are independently satisfied; do not
run it before explicit approval of this artifact.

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
- Display name `Medicare Oregon Part A`; operating state `OR`; program `MEDICARE`; coverage type `medical`.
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

No new written Stedi answers were supplied. The Test-account applicability, Medicare enrollment,
frequency 7/8 adjustment and cancellation, and account/provider ownership answers remain open under
#727; no confirmation reference was invented.

Local credential hygiene remains pending. The isolated `bilch2r1` database identifies the active
synthetic `operator@stedi-test.example.test` org administrator and
`clinician@stedi-test.example.test` account as the affected identities. The normal application
password-reset endpoint requires an authenticated org administrator and fresh step-up. The local
API health endpoint on port 3001 was unavailable, so no reset was performed and no exposed password
was reused. Do not reuse either account until both passwords have been reset through the normal
application flow. No Claim.MD configuration or credential was changed or used.

## Before declaring #727 complete

Attach the sanitized artifact, verify all mandatory vendor scenarios are `PASS`, preserve the Vitest exit code, and file Stedi's written Q14, Q16, Q17/Q28, Q27/Q32 and Q33 answers with references. Keep outstanding payer/MAC, enrollment and legal approvals explicit. A `BLOCKED` or `NOT_RUN` artifact keeps #727 open.
