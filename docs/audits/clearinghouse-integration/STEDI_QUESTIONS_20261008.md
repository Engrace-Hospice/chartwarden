# Questions for Stedi: hospice DDE/clearinghouse integration

> **Current dossier update (2026-12-17):** Stedi Support's written response dated 2026-12-09 is recorded in
> [the written confirmation record](./STEDI_WRITTEN_CONFIRMATION_20261209.md); the current evidence classifications for affected Q14-Q17 and Q27-Q33 rows below have been reconciled. Do not resend answered questions as open. The abbreviated follow-up below now needs refresh before it is sent. The 2026-11-18 consolidated evidence document remains the architectural context and has been updated with this reconciliation.
> The exact synthetic T1-R1 claim has a retrieved structured 277CA Report response supporting Stedi Test validation; raw 277CA and exact original 837I byte retrieval remain incomplete. Stedi's 2026-12-17 response confirms the original outbound Test 837I exists and that Test and Production results are separated. Exact historical List Transactions URLs were not retained; see the [STEDI-F1 request evidence record](./STEDI_F1_REQUEST_EVIDENCE_20261217.md) for classifications and the support diagnostic status.
>
> **Historical dossier update (2026-11-18):** The abbreviated unresolved follow-up is
> [`STEDI_QUESTIONS_TO_SEND_20261025.md`](./STEDI_QUESTIONS_TO_SEND_20261025.md). It supersedes the original Q32 wording
> below, which assumed a shared platform account was still an undecided default. ADR-0053's 2026-11-06 amendment makes
> clearinghouse selection a per-tenant decision. Current official documentation, maintainer-reported updates and the
> status of every Q1-Q33 are recorded in [the 2026-11-18 evidence matrix below](#evidence-and-answer-matrix-2026-11-18)
> and [the consolidated architecture/evidence document](./STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md). Existing vendor
> replies and dated observations below are preserved as historical evidence.

**Date:** 2026-10-08
**Context:** ChartWarden is a multi-tenant hospice EHR. We want to submit Medicare hospice institutional
claims, Notices of Election (NOE, TOB 8xA) and Notices of Termination/Revocation (NOTR, TOB 8xB)
through Stedi, receive 277CA and 835 responses, and run Medicare eligibility checks.

Please answer in writing. Items marked **blocking** gate our build.

## Payer and transaction support

1. **(blocking)** Does the National Government Services payer record (Stedi ID `MFPWU`, payer ID 13001)
   cover hospice institutional claims (TOB 81x/82x) for the HH+H jurisdictions? Which MAC jurisdictions
   and payer IDs should we use for J6 and for other MACs?
2. **(blocking)** Are NOE (8xA) and NOTR (8xB) accepted through the 837I raw X12 endpoint? Does the 837I
   JSON endpoint accept `A`/`B`/`C`/`D`/`E` in `claimFrequencyCode` (the documented list is 1, 2, 3, 4, 7, 8, 9)?
3. **(blocking)** How are adjustments (TOB 8x7) and cancels (8x8) of already-adjudicated Medicare claims
   submitted? Your resubmission guidance says Original Medicare does not accept frequency codes 7 or 8
   and that the payer claim control number must be omitted. Does that apply only to rejected-claim
   resubmissions, or also to adjustments/cancels of paid claims?
4. Are transfer notices (8xC/8xD) supported?

## Enrollment

5. **(blocking)** What is the enrollment unit for Medicare institutional claims and 835: per NPI, per
   provider entity, or per tenant? Is a PTAN required? Typical lead time?
6. Is a separate enrollment needed for NOE/NOTR vs claims?

## Authentication and tenancy

7. **(blocking)** Your integrated-account docs say new apps must use OAuth. Please confirm the current
   recommended model for a multi-tenant SaaS: one integrated account per tenant, per provider entity, or
   a shared platform account? How do test and production API keys relate to integrated accounts?

## Responses and events

8. For API submissions, after Stedi's initial 277CA, how long until the MAC's 277CA typically arrives?
   Are any 999s delivered for API submissions?
9. What event types do event destinations emit for 277CA and 835 delivery? Are payloads references only?
   How are events signed, and how should we verify them? What are the retry/ordering guarantees?
10. Recommended polling window and endpoint for reconciliation of missed events.

## Eligibility

11. What is the recommended path for Medicare (HETS) eligibility, and can it accept our existing X12
    270 over a CORE-style endpoint with a bearer token? Requirements for `X-Forwarded-For` and for
    production test data.

## Testing and certification

12. What does test mode cover for hospice claims and NOE/NOTR? What certification or pilot steps do you
    and the MAC expect before production?
13. Idempotency keys last 24 hours. Any recommended pattern for longer-term duplicate protection?

## Answers received 2026-10-09 (Customer Operations, by email)

- **Raw X12 837I:** Stedi generates the envelopes. Set `ST03` to `005010X223A2` and put the payer ID in 2010BB `NM109`. (Q1/Q2 in part)
- **Responses:** 999s, Stedi's 277CA, the MAC's 277CA and 835s all arrive as processed transaction events. Payloads are references (`transactionId`, `fileExecutionId`). Each destination has its own rotatable signing secret. Use the poll transactions endpoint to reconcile missed events. (Q9, Q10)
- **Eligibility:** Medicare runs through HETS (payer ID `CMS`) via raw X12 or the CAQH CORE SOAP endpoint. Each NPI needs CMS enrollment and attestation, which Stedi handles. Pass upstream IPs in `X-Forwarded-For`. Requests from outside the U.S. are blocked, and production testing with CMS is coordinated through Stedi. (Q11)
- **Testing:** test claims to any payer ID return test 277CAs, and the Stedi Test Payer returns test 835s. (Q12 in part)
- **Not yet answered:** hospice-specific items and tenant setup, to be covered on a 30-minute technical call. Stedi also asked for expected weekly or monthly volume of checks and claims.

Note: the answer that test claims to any payer ID return test 277CAs does not match what the sandbox
returned on 2026-10-09 (`ACCOUNT_NOT_PROVISIONED` on every 837I that passed edits). See follow-up Q14.

## Follow-up questions (sandbox probe, 2026-10-09)

Payer search with the sandbox key shows Medicare Oregon Part A as Stedi ID `MDCKC`, payer ID `12M41`,
with 837I, 835 and eligibility all `ENROLLMENT_REQUIRED`. NGS `MFPWU` (13001) shows 837I
`NOT_SUPPORTED`.

14. Our sandbox key returns `ACCOUNT_NOT_PROVISIONED` (HTTP 400) on every 837I that passes your edits,
    and on 277/835 report fetches and the polling endpoint. Your reply says test claims to any payer ID
    return test 277CAs. What provisioning does this account need, and can you enable it?
    **Note (2026-10-25, Stedi docs, [test claims workflow](https://www.stedi.com/docs/healthcare/test-claims-workflow)):**
    the page says "Sandbox accounts can't submit test claims", that the test claim workflows are "only available for
    production accounts", that "Stedi infers the mode - test or production - from the API key type" (a test API key is
    required; a production key on a test endpoint returns HTTP 404), and that `usageIndicator`, if present, must be `T`
    (otherwise HTTP 403). So `ACCOUNT_NOT_PROVISIONED` on a sandbox key is probably expected, not a fault. We still ask
    Stedi to confirm this in writing and to say what we need to do (open a production account and create a test key).
15. Is `MDCKC` / `12M41` the right payer for Oregon hospice 837I and for NOE/NOTR (TOB 81A/81B, 82A/82B)?
    Our CCN is 381588 (Pendleton, OR 97801). Do NOE/NOTR use the same payer ID and the same 837I
    transaction?
16. What does enrollment for `12M41` require (CCN, NPI, PTAN, signed forms), and how long does it take?
    Can we test NOE/NOTR before enrollment completes?
17. Your docs say Original Medicare does not accept claim frequency 7 or 8 for resubmissions, yet your
    edit accepts them when `REF*F8` follows `CL1`. Does the MAC accept hospice adjustments (7) and
    cancels (8)? If not, what is the supported path?
18. Does your edit engine apply any hospice-specific rules (NOE timeliness, benefit-period dates,
    revenue-code/HCPCS pairing)? Our tests found none, and we treat our own validation as the gate.
19. Volume estimate (you asked): ADC 30-50; per month about 35-60 837I claims (incl. ~10% adjustments), 10-15 NOE, 10-15 NOTR, 25-45 eligibility checks; about 100-170 transactions in total.

Evidence for the technical call: payloads that pass your edits are in the session scratchpad
(`FINAL_837I_hospice_*`); synthetic data only.

## Follow-up questions (transport build, 2026-10-11)

These come from building the submit side against your sandbox. Each is something the code now depends on
an assumption for; we will not build wire behaviour on an unconfirmed answer. **Blocking** items gate
the receive side.

20. **(blocking)** Is there a documented validate-without-filing mode? We need to check a claim without it
    being filed or consuming the idempotency key. Does `usageIndicator: T` on a provisioned account
    never file? Do edits still run on an account that is not provisioned for the payer?
21. **(blocking)** NOE/NOTR use `BHT06 = RP` in our tests (`CH` with a $0 charge is rejected). Is `RP` the
    value a Medicare MAC expects for notices, or does it mean "not for adjudication" and risk the MAC
    ignoring the notice? Is a notice accepted on `CH` with any other shape?
22. **(blocking)** Webhook signatures: what exact content is signed? Your page words it as `timestamp.body`;
    the Standard Webhooks form is `id.timestamp.body`. How is the secret encoded (is a `whsec_` prefix
    stripped and the rest base64-decoded)? Which header names carry the id, timestamp and signature?
23. Claim routes: is the `Authorization` header the bare key or `Key <key>`? The 837I and 837P pages
    differ, and we have only seen the bare key work, on payer search and event destinations.
24. Idempotency: what does a replay return (same body, a marker header)? What does a reused key with a
    different body return?
25. Is the initial 277CA returned in the 200 body or delivered later (about 30 minutes)? Which STC codes
    mean "accepted by Stedi" versus "forwarded to the payer"?
26. What response shape means "provider not enrolled with this payer"? Payer search shows
    `ENROLLMENT_REQUIRED` for every Part A payer whether or not we are enrolled.
27. **(blocking)** On a shared account, how do we attribute an 835 or a 277CA to a tenant? Can polling
    results be filtered by billing NPI, or does each report carry a per-provider identifier?
28. If frequency 7/8 is refused for Medicare, how is a **paid** hospice claim adjusted or cancelled?
    Does your restriction cover TOB 8x7/8x8 at all?
29. Is claim status inquiry (276/277) available through the API for hospice institutional claims?
30. Is TOB 82A/82B and 8xC/8xD (transfer) accepted? Not yet exercised in the sandbox.
31. Why does NGS `MFPWU` show 837I `NOT_SUPPORTED` while Medicare Oregon Part A (`MDCKC`, `12M41`) does not?
    Which is correct for an Oregon hospice (CCN 381588)?

## Added 2026-10-25 (#727)

32. **(blocking, ADR-0053 D3)** ChartWarden is a software vendor serving many hospices (tenants). ADR-0053 D3 assumes one
    platform Stedi account holds the clearinghouse credential and the provider records (NPI, tax id, enrollments) of
    every tenant, with our own code keeping the tenants apart. Your integrated-account documentation
    ([overview](https://stedi.com/docs/healthcare/integrated-account-overview)) describes one Stedi account per provider
    connected through an OAuth app, as an alternative to "a single Stedi account to manage transactions and enrollments
    across all providers". May a reseller use one platform account with provider records, or must we use an integrated
    account per customer? If a single account is allowed: are there limits (number of providers, enrollments, BAA
    scope), and does an 835 or 277CA carry a per-provider identifier we can attribute to a tenant (see Q27)? If
    integrated accounts are required: who signs the BAA, who owns each provider's enrollments and billing, and how do a
    test key and the production key relate per integrated account? This decides whether D3 stands or needs a new ADR.
33. Is a BAA available for the account type we would use, and does it cover test-mode traffic? (No PHI or
    realistic claim data goes to the vendor without one.)

### Evidence and answer matrix (2026-11-18)

This matrix is a current audit index, not a claim that an email was sent. The follow-up message is still **not sent**.
Evidence status records provenance and can coexist with `AWAITING_VENDOR` or `AWAITING_LEGAL`: maintainer reports and
public documentation do not become written vendor confirmation. `VENDOR_WRITTEN_CONFIRMED` is limited to the retained
2026-10-09 Customer Operations reply and the 2026-12-09 Stedi Support response, each only for its stated scope;
`LOCAL_TEST_VERIFIED` and historical sandbox observations are not vendor qualification; `VENDOR_TEST_VERIFIED` and
`MAC_VERIFIED` require new dated evidence. See the evidence
class definitions in [`STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md`](./STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md).
Official public documentation reviewed 2026-11-18:

- [Test claims workflow](https://www.stedi.com/docs/healthcare/test-claims-workflow)
- [Test mode](https://www.stedi.com/docs/healthcare/test-mode)
- [Integrated Account overview](https://www.stedi.com/docs/healthcare/integrated-account-overview)
- [OAuth apps](https://www.stedi.com/docs/healthcare/oauth-apps) and [OAuth app setup](https://www.stedi.com/docs/healthcare/oauth-apps-setup)
- [Credentialing and enrollment](https://www.stedi.com/docs/healthcare/credentialing-and-enrollment) and [transaction enrollment requests](https://www.stedi.com/docs/healthcare/create-manage-transaction-enrollments)
- [Resubmit or cancel claims](https://www.stedi.com/docs/healthcare/resubmit-cancel-claims)
- [Retrieve 277CAs and 835 ERAs](https://www.stedi.com/docs/healthcare/receive-claim-responses)
- [Billing and pricing](https://www.stedi.com/docs/healthcare/billing)
- [CMS HETS](https://www.cms.gov/data-research/cms-information-technology/hipaa-eligibility-transaction-system) and [HH+H MAC jurisdiction map](https://www.cms.gov/medicare/medicare-contracting/medicare-administrative-contractors/downloads/homehealthhospicemacjurisdictionmap.pdf)
- [CGS HH+H adjustments and cancels](https://www.cgsmedicare.com/hhh/education/materials/Adjustments_Cancels.html)
- [Stedi BAA](https://legal.stedi.com/legal/baa-4a521009?v=1.1)

| ID | Decision affected | Existing public/vendor evidence | Provisional WardenX position | Vendor confirmation needed | Evidence location | Owner | Status |
|---|---|---|---|---|---|---|---|
| Q1 | Medicare payer routing | 2026-10-09 reply says Stedi generates envelopes and payer ID goes in 2010BB; sandbox payer search showed `MFPWU` unsupported for 837I. | No payer/MAC support inferred from envelope guidance. | Confirm hospice 837I payer IDs/MAC coverage. | This dossier; `STEDI_SANDBOX_FINDINGS_20261009.md` | Product + Stedi | VENDOR_WRITTEN_CONFIRMED (partial) + PUBLICLY_DOCUMENTED + AWAITING_VENDOR |
| Q2 | NOE/NOTR submission | Sandbox edits passed synthetic 81A/81B with BHT06 RP; no MAC acceptance evidence. | Edit acceptance is not filing/acceptance. | Confirm 837I API and MAC path for hospice notices. | Findings; send-ready Q16 | Product + Stedi/MAC | LOCAL_TEST_VERIFIED (edit only) + AWAITING_VENDOR |
| Q3 | Paid-claim corrections | Public resubmission docs distinguish Medicare and non-Medicare; sandbox edit accepts 7/8 with REF*F8. | Do not change billing behavior from generic guidance or edit results. | Explain rejected versus adjudicated hospice correction/void path. | Send-ready Q17/Q28 | Product + Stedi/MAC | PUBLICLY_DOCUMENTED + LOCAL_TEST_VERIFIED (edit only) + AWAITING_VENDOR |
| Q4 | Transfer notices | No tested or cited transaction-specific support. | 8xC/8xD remain unverified. | Confirm transaction and MAC routing support. | Findings Q30 | Product + Stedi/MAC | NOT_VERIFIED + AWAITING_VENDOR |
| Q5 | Claim/ERA enrollment scope | Public enrollment docs describe payer + provider + transaction enrollment; payer data had PTAN requirement. | Do not infer Medicare hospice enrollment unit from generic pages. | Confirm MAC/hospice enrollment identifiers, scope, and timing. | Send-ready Q16 | Product + Stedi | PUBLICLY_DOCUMENTED + LOCAL_TEST_VERIFIED (payer metadata only) + AWAITING_VENDOR |
| Q6 | Notice enrollment | No documented hospice-specific answer. | Treat notice enrollment as unknown separately from claim/ERA. | Confirm if NOE/NOTR require distinct enrollment. | Send-ready Q16 | Product + Stedi/MAC | NOT_VERIFIED + AWAITING_VENDOR |
| Q7 | Tenant authentication model | Maintainer reports each hospice may own its Stedi account and OAuth/Integrated Accounts are recommended for new partner apps; public docs describe OAuth/Integrated Account concepts. | ADR-0053 selects per-tenant vendor configuration; OAuth target is documented separately; approval is not assumed. | Confirm ChartWarden eligibility, approval and supported tenant/provider account arrangement. | Q32; architecture/evidence doc | Product + Stedi | MAINTAINER_REPORTED + PUBLICLY_DOCUMENTED + AWAITING_VENDOR |
| Q8 | 277CA/999 handling | 2026-10-09 reply says 999, Stedi 277CA, payer 277CA and 835 arrive as transaction events; public docs describe initial 277CA. | Preserve stage and source distinctions. | Clarify hospice/MAC timing where needed. | Existing answer; `STEDI_TRANSPORT_CONTRACT_20261011.md` | Engineering + Stedi | VENDOR_WRITTEN_CONFIRMED (scoped) + PUBLICLY_DOCUMENTED |
| Q9 | Event signatures/delivery | 2026-10-09 reply provides reference-only payloads, signing secrets, polling reconciliation; public event docs describe delivery. | Use documented event contract; no live delivery observed. | Resolve any remaining signature-format discrepancy before adapter reliance. | Existing answer; transport contract Q22 | Engineering + Stedi | VENDOR_WRITTEN_CONFIRMED (scoped) + PUBLICLY_DOCUMENTED + NOT_VERIFIED (delivery) |
| Q10 | Poll recovery | 2026-10-09 reply recommends poll transactions endpoint for missed events. | Poll reconciliation is part of the design. | Confirm no unresolved endpoint/account-scope details. | Existing answer; transport contract | Engineering + Stedi | VENDOR_WRITTEN_CONFIRMED (scoped) + NOT_VERIFIED (runtime recovery) |
| Q11 | Medicare eligibility | 2026-10-09 reply identifies HETS and CORE options, per-NPI CMS enrollment/attestation handled by Stedi, X-Forwarded-For and U.S. origin constraints. | Apply only to eligibility scope stated in reply. | No additional reply needed for that scope. | Existing answer in this file | Product + Stedi | VENDOR_WRITTEN_CONFIRMED (scoped) |
| Q12 | Synthetic test/certification | Stedi Support's 2026-12-09 response confirms a fictional RHC 837I can receive a test 277CA before Medicare enrollment. On 2026-12-12, the structured report for Test transaction `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9` correlated to `CW261212001` and reported receiver A1:19 / AY and claim A1:16 / PR / WQ. | This establishes Stedi Test validation only; it is not MAC certification, payer adjudication, CMS acceptance or payment. The report does not return payer identity. | Raw 277CA and exact original 837I bytes remain unavailable; keep hospice/MAC and production qualification separate. | STEDI_WRITTEN_CONFIRMATION_20261209.md; BIL-CH2-T1 approval record | Product + Stedi | VENDOR_WRITTEN_CONFIRMED + VENDOR_TRANSACTION_VERIFIED (Test validation only) + UNRESOLVED (raw acknowledgment/original bytes and payer/MAC qualification) |
| Q13 | Duplicate safety | Existing transport contract records documented 24-hour Stedi idempotency and a permanent local attempt guard. | Keep local idempotency authority. | No extra answer unless Stedi changes its published terms. | `STEDI_TRANSPORT_CONTRACT_20261011.md` | Engineering | PUBLICLY_DOCUMENTED + LOCAL_TEST_VERIFIED (internal guard) |
| Q14 | Test claim account and responses | Stedi Support confirms Engrace's account can send synthetic institutional claims with its Test key, and the operator verified `chartwarden-stedi-api-key` as the Test credential loaded only through private `STEDI_TEST_API_KEY`. One authorized Test-mode Raw X12 submission used the exact approved artifact. The correlated structured report API response returned HTTP 200 and matched transaction `ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9`, PCN `CW261212001`, service date, amount and provider NPI; it reported A1:19 / AY and A1:16 / PR / WQ. On 2026-12-17, Support confirmed the original outbound Test 837I and execution are present and Test/Production transaction results are separated. | Test mode is established by the matching inbound Test transaction metadata and operator-confirmed credential provenance; the report itself contains no mode or payer ID. This is successful Stedi Test validation only, not Medicare acceptance, adjudication or financial evidence. The historical List Transactions URL is source-reconstructed because the request journal omitted its query. | The raw 277CA download was refused in the earlier run because the returned account-specific S3 hostname was outside the then-current exact allowlist. The account-bound correction passed offline qualification. The later F2B preflight stopped on a pre-existing one-use journal containing a reserved `input_277` GET with no HTTP status; that run emitted zero new GETs and did not retrieve raw bytes. Three bounded outbound searches did not find the original 837 transaction; exact byte correlation remains unavailable. Stedi's 2026-12-17 response confirms the account-specific host for the current account; long-term stability remains pending. | STEDI_WRITTEN_CONFIRMATION_20261209.md; BIL-CH2-T1 approval record; STEDI_F1_REQUEST_EVIDENCE_20261217.md; STEDI_F2B_RAW_277CA_RETRIEVAL.md | Product + Stedi | VENDOR_WRITTEN_CONFIRMED + PUBLICLY_DOCUMENTED + OPERATOR_CONFIRMED (key provenance) + VENDOR_TRANSACTION_VERIFIED (structured Test validation) + UNRESOLVED (raw/original artifact retrieval) |
| Q15 | Oregon hospice payer ID | Stedi Support confirms Oregon hospice payer `06014` / `GXSZD`; authenticated payer metadata still displays California/CA. The structured 277CA Report does not return a payer identifier; it therefore does not resolve that discrepancy. | Do not globally replace 12M41; it remains valid for general Oregon Part A. A synthetic Test validation does not independently establish Oregon production routing. | Obtain Stedi/operator resolution of the GXSZD California-versus-Oregon catalog discrepancy; provider-specific enrollment/routing and hospice MAC qualification remain. | STEDI_WRITTEN_CONFIRMATION_20261209.md; BIL-CH2-T1 approval record | Product + Stedi/MAC | VENDOR_WRITTEN_CONFIRMED + PUBLICLY_DOCUMENTED + LOCAL_TEST_VERIFIED (payer response and Test transaction; route mismatch unresolved) |
| Q16 | Medicare Part A/Hospice enrollment | Stedi Support confirms NOE/NOTR use the institutional 837I endpoint and active institutional enrollment for 06014; 276/277 status is unavailable for this payer, 277CA remains available, and Medicare RTP status requires FISS/DDE. | Do not conflate 277CA with 276/277 or CMS acceptance; do not infer enrollment from directory metadata. | Provider-specific 06014 enrollment/status, exact notice payload/ack behavior, and a supported/authorized FISS/DDE operational path remain. | STEDI_WRITTEN_CONFIRMATION_20261209.md; architecture/evidence record | Product + Stedi/MAC | VENDOR_WRITTEN_CONFIRMED + UNRESOLVED (provider/MAC execution) |
| Q17 | Frequency 7/8 replacements | Stedi Support distinguishes corrected original-frequency resubmission for pre-processing rejection from processed hospice claim frequency 7 replacement and frequency 8 void. | Keep existing Stedi replacement/void dispatch fail-closed. Do not use edit acceptance as proof of accepted adjustment. | Confirm exact payer/MAC references, transmission support and authoritative completion evidence before enabling. | STEDI_WRITTEN_CONFIRMATION_20261209.md; Q28 | Product + Stedi/MAC | VENDOR_WRITTEN_CONFIRMED + UNRESOLVED (implementation/transaction qualification) |
| Q18 | Hospice edit coverage | Synthetic sandbox probes found no hospice-specific edits; no comprehensive published claim. | WardenX validation remains independently required. | State hospice-specific edit coverage and limitations. | Findings; send-ready Q16 | Engineering + Stedi | LOCAL_TEST_VERIFIED (bounded probes) + AWAITING_VENDOR |
| Q19 | Volume forecast | Existing dossier contains a WardenX estimate supplied in response to Stedi's request. | Retain as an estimate, not observed usage. | None unless Stedi requests an updated estimate. | This file, Q19 | Product | MAINTAINER_REPORTED (volume estimate) |
| Q20 | Validate-without-filing | Test mode is documented as non-payer-routed; no separate validate-only endpoint confirmed for production use. | Never use a production submission as a dry run. | Confirm any non-filing validation mode and account provisioning behavior. | Send-ready Q14; transport contract | Engineering + Stedi | PUBLICLY_DOCUMENTED (Test-mode boundary) + AWAITING_VENDOR (validate-only scope) |
| Q21 | NOE/NOTR BHT06 | Sandbox observation: RP passed edits and CH with zero charge rejected. | Edit pass does not establish MAC filing; preserve hold pending evidence. | Confirm correct hospice notice value and MAC acceptance path. | Findings; send-ready Q16 | Product + Stedi/MAC | LOCAL_TEST_VERIFIED (edit only) + AWAITING_VENDOR |
| Q22 | Event signature bytes | Existing public docs and Standard Webhooks interpretation conflict in signed-content detail; no delivery observed. | Do not treat synthetic local signature as vendor proof. | Confirm exact signed bytes, secret encoding, and headers/sample. | Transport contract Q22 | Engineering + Stedi | PUBLICLY_DOCUMENTED + LOCAL_TEST_VERIFIED (mock only) + AWAITING_VENDOR |
| Q23 | Claim authorization header | One explicitly authorized Test-mode Raw X12 POST reached Stedi using the operator-confirmed Test credential; the portal and correlated structured report establish Test processing of the exact PCN. | This verifies the scoped Test request path only; it does not qualify production transmission or application-worker credential selection. | Preserve the exact Test-only transport gate. Production account authorization, enrollment and worker qualification remain separate. | BIL-CH2-T1 approval record; STEDI_TRANSPORT_CONTRACT_20261011.md | Engineering + Stedi | VENDOR_TRANSACTION_VERIFIED (scoped Test request) + UNRESOLVED (production/worker qualification) |
| Q24 | Idempotency response | Public docs describe key use/lifetime; no successful Stedi 200/replay observed. | Local permanent attempt store remains authoritative. | Confirm replay and conflicting-body response shape. | Transport contract | Engineering + Stedi | PUBLICLY_DOCUMENTED + NOT_VERIFIED (Stedi replay) |
| Q25 | Initial/later 277CA stage | Public docs describe synchronous initial Stedi 277CA and later responses via event/polling. A correlated structured 277CA Report was retrieved for the Test transaction and parsed as receiver A1:19 / AY plus claim A1:16 / PR / WQ. | Do not equate Test validation or technical acknowledgment with payer adjudication or payment. Raw 277CA retrieval and application-worker receive/replay qualification remain unproven. | Qualify raw/event/poll retrieval, parser compatibility, attribution and replay in a separate bounded receive campaign. | BIL-CH2-T1 approval record; receive responses docs; transport contract | Engineering + Stedi | PUBLICLY_DOCUMENTED + VENDOR_TRANSACTION_VERIFIED (structured Test report) + UNRESOLVED (raw/application-worker receive) |
| Q26 | Not-enrolled signal | Payer search `ENROLLMENT_REQUIRED` is not an observed runtime not-enrolled response. | Never infer enrolled state from payer metadata alone. | Provide actual response shape and recovery workflow. | Transport contract | Engineering + Stedi | PUBLICLY_DOCUMENTED (metadata) + NOT_VERIFIED (runtime response) + AWAITING_VENDOR |
| Q27 | Tenant attribution | Stedi Support confirms shared accounts may represent multiple authorized hospices and recommends reconciliation binding by account ID, provider record ID, NPI, tax ID and submission CLM01. | Vendor recommendation does not prove identifiers are returned in every response or that tenant isolation is automatic. | Verify returned identifiers in actual test responses/events/polling; preserve independent ChartWarden attribution and quarantine. | STEDI_WRITTEN_CONFIRMATION_20261209.md; architecture/evidence record | Engineering + Stedi | VENDOR_WRITTEN_CONFIRMED + UNRESOLVED (runtime identity) |
| Q28 | Correction/cancel and FISS/DDE | Written response distinguishes pre-processing corrected original-frequency resubmission from processed hospice frequency 7 replacement and 8 void; RTP requires FISS/DDE. | Keep actions distinct; no transmission or financial completion is enabled. | Exact references, payer/MAC workflow, FISS/DDE operational access and completion evidence remain. | STEDI_WRITTEN_CONFIRMATION_20261209.md | Product + Stedi/MAC | VENDOR_WRITTEN_CONFIRMED + UNRESOLVED (operational qualification) |
| Q29 | 276/277 claim status | Stedi Support says 276/277 inquiries are unavailable for Oregon hospice payer 06014; 277CA is a distinct supported response. | M41's generic Stedi inquiry must not be treated as available for 06014; no inquiry is authorized here. | A supported FISS/DDE operational alternative requires separate qualification. | STEDI_WRITTEN_CONFIRMATION_20261209.md; BIL-820 R1 | Engineering + Stedi | VENDOR_WRITTEN_CONFIRMED (payer limitation) + LOCAL_TEST_VERIFIED (parser only) |
| Q30 | TOB 82A/82B and 8xC/8xD | Synthetic edits passed some forms; payer/MAC routing not tested. | No routing or acceptance claim. | Confirm each transaction separately by MAC. | Send-ready Q16; findings Q30 | Product + Stedi/MAC | LOCAL_TEST_VERIFIED (edit only) + AWAITING_VENDOR |
| Q31 | NGS versus Oregon route | Stedi Support identifies `06014` / `GXSZD` as the Oregon hospice route; 12M41 is general Oregon Part A. Authenticated payer metadata for GXSZD still names California/CA. The structured claim-status report did not include a payer identifier and does not resolve the geography. | Do not infer a corrected route or rewrite the distinct 12M41 record. The Test result does not establish Oregon production routing. | Stedi/operator must reconcile the Oregon hospice statement with the current GXSZD payer record; provider-specific qualification remains. | STEDI_WRITTEN_CONFIRMATION_20261209.md; BIL-CH2-T1 approval record | Product + Stedi/MAC | VENDOR_WRITTEN_CONFIRMED + VENDOR_TRANSACTION_VERIFIED (scoped Test transaction) + UNRESOLVED (route/MAC) |
| Q32 | Per-tenant Stedi accounts/OAuth | Stedi Support confirms shared accounts can represent multiple authorized hospices and recommends OAuth Integrated Accounts for independent organizations. Reconciliation should bind account/provider record IDs, NPI, TIN and CLM01; ADR-0053 still sets tenant-choice policy. | Recommendation is not OAuth app approval, and account sharing does not replace ChartWarden tenant/provider authorization. | OAuth approval/scopes and runtime identity behavior across submissions, events, polling and reports remain. | STEDI_WRITTEN_CONFIRMATION_20261209.md; ADR-0053 amendment | Product + Stedi | VENDOR_WRITTEN_CONFIRMED + ARCHITECTURE_DECIDED + UNRESOLVED (OAuth/runtime) |
| Q33 | BAA and responsibilities | Stedi Support states contracting legal entity, applicable BAA and provider authorization remain prerequisites. | No executed agreement or legal decision is evidenced. No production PHI exchange/customer activation. | Confirm executed BAA/terms, signer/scope, app-provider obligations and provider authorization with legal/compliance owners. | STEDI_WRITTEN_CONFIRMATION_20261209.md; public BAA | Legal/Compliance + Stedi | VENDOR_WRITTEN_CONFIRMED + AWAITING_LEGAL |

The old Q32 text immediately above is retained as historical 2026-10-25 wording only. It is **superseded** by the
tenant-choice framing in the send-ready document and ADR-0053 amendment; it must not be sent as written. B5 commercial
terms and B6 disconnect/switch handling are tracked in the consolidated architecture/evidence document, not Q1–Q33.
