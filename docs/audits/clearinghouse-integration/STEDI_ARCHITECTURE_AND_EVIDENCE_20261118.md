# Stedi evidence, target architecture and readiness plan

**Originally reviewed:** 2026-11-18
**Evidence reconciliation:** 2026-12-11
**Original scope:** documentation and planning only; at its 2026-11-18 review checkpoint, this document recorded no Stedi API call, account action, vendor approval or qualification result. Later standalone Test evidence is recorded in the dated BIL-CH2-T1 approval record and the append-only reconciliation section below.

## Evidence classes

Use multiple labels when a statement has more than one provenance. A source label does not itself satisfy a separate qualification gate.

| Class | Meaning |
|---|---|
| `MAINTAINER_REPORTED` | Account or discussion information supplied by the ChartWarden maintainer; not a vendor-written record. |
| `PUBLICLY_DOCUMENTED` | Current official public documentation describes the behavior, but does not prove account-specific enablement or MAC acceptance. |
| `VENDOR_WRITTEN_CONFIRMED` | Written Stedi confirmation retained in the dossier, limited to the sender, date, account context, and scope stated in that record. The October 9 Customer Operations reply and December 9 Stedi Support response qualify only for their respective stated scopes. |
| `ARCHITECTURE_DECIDED` | Internal ChartWarden decision, including ADR-0053. |
| `LOCAL_TEST_VERIFIED` | Local, fixture, mocked or synthetic test evidence. |
| `VENDOR_TEST_VERIFIED` | Observation from a separately authorized Stedi Test-mode run. |
| `VENDOR_TRANSACTION_VERIFIED` | A vendor transaction candidate or response returned by an explicitly authorized lookup, with its identifiers and evidence source recorded. This label alone does not establish exact payload identity, successful validation, payer acceptance, adjudication, or payment. |
| `MAC_VERIFIED` | Applicable MAC-specific qualification evidence. |
| `AWAITING_VENDOR` / `AWAITING_LEGAL` | Written vendor or contractual/legal decision remains outstanding. |

The October 9 reply and sandbox findings remain historical evidence in [`STEDI_QUESTIONS_20261008.md`](./STEDI_QUESTIONS_20261008.md), [`STEDI_WRITTEN_MESSAGE_20261011.md`](./STEDI_WRITTEN_MESSAGE_20261011.md), and [`STEDI_SANDBOX_FINDINGS_20261009.md`](./STEDI_SANDBOX_FINDINGS_20261009.md). The operator-supplied December 9, 2026 Stedi Support response is recorded in [`STEDI_WRITTEN_CONFIRMATION_20261209.md`](./STEDI_WRITTEN_CONFIRMATION_20261209.md). It supersedes affected assumptions only within its stated scope. Do not reinterpret old `O` edit observations as submission or payer acceptance. As of the original 2026-11-18 evidence checkpoint, no Test-mode claim had been submitted or response retrieved; see the later dated BIL-CH2-T1 records below and in the approval record.

## Later qualification evidence (2026-12-12)

The separately authorized standalone synthetic institutional Test claim `CW261212001` was
confirmed through an API-retrieved structured 277CA report for Stedi Test transaction
`ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9` (report SHA-256
`a811a4f8456fe272baaf7933d237a3f390b83e86858afd2b6ac7e13ffcb6ef52`). The report contained
receiver status A1:19 / AY and claim status A1:16 / PR / WQ, with no rejection status. This verifies
Stedi Test validation for that standalone probe only. The report did not contain payer or mode
identity; those remain separate account/transaction evidence. It does not establish Medicare
acceptance, adjudication, payment, or successful ChartWarden application-worker dispatch. Raw 277CA
retrieval and exact original 837I byte retrieval remain open under BIL-STEDI-RAW-EVIDENCE.

## Consolidated answers and boundaries

| Topic | Current record | Evidence class | What remains gated |
|---|---|---|---|
| Q14 account and Test mode | Stedi Support's 2026-12-09 written response confirms Engrace's Production account supports synthetic institutional claims with a Test API key, no separate claims-testing setting, a fictional RHC 837I can receive a test 277CA before Medicare enrollment, and Test submissions are not forwarded to Medicare. During the 2026-12-12 bounded reconciliation, one Test-mode inbound 277 List Transactions candidate matched the synthetic PCN; its File Execution Input returned HTTP 302, but the temporary URL failed the exact local storage allowlist. The original 837 was not visible in the first scoped page; no raw 837, raw 277CA or structured report was retrieved. The operator separately reports the portal showed the claim and expected acknowledgment. | `VENDOR_WRITTEN_CONFIRMED`, `PUBLICLY_DOCUMENTED`, `VENDOR_TRANSACTION_VERIFIED` (inbound candidate and IDs only), `MAINTAINER_REPORTED` (portal observation) | Exact vendor-side input digest and parsed/correlated acknowledgment remain unverified; do not call the portal observation an API response or treat the list candidate as parsed acceptance. The candidate does not establish successful Stedi Test validation. A synthetic 835 separately requires Test Payer ERA enrollment; do not confuse it with Medicare ERA enrollment. |
| Q27/Q32 tenant accounts and OAuth | Stedi Support confirms shared accounts can represent multiple authorized hospices and recommends Integrated Accounts with OAuth for independent hospice organizations. The response recommends correlating account ID, provider-record ID, NPI, TIN and submission CLM01. | `VENDOR_WRITTEN_CONFIRMED`, `ARCHITECTURE_DECIDED` | OAuth app approval/scopes, actual provider/account ID behavior across API responses/events/polling/reports, supported authorization cardinality and disconnect isolation remain unverified. ChartWarden must enforce tenant/provider isolation independently. |
| B5 commercial model | Provisional recommendation: each tenant pays its own clearinghouse directly; no centralized transaction billing in ChartWarden initially. Consolidated partner billing may be revisited. Stedi publicly documents pay-as-you-go and custom plans, with consolidated billing for Integrated Accounts on custom plans; this is not a commercial offer or agreement to ChartWarden. | `MAINTAINER_REPORTED`, `PUBLICLY_DOCUMENTED`, `ARCHITECTURE_DECIDED` (provisional) | Stedi commercial terms and availability. This does not block technical development. |
| B6 switch/disconnect lifecycle | Preserve immutable vendor/configuration provenance. Do not resubmit payer-accepted claims. Reconcile uncertain outcomes before any retry. Correct definitively rejected claims only through an authorized route. Revocation may remove access to pending/history responses; ERA delivery follows payer enrollment and effective transition rules. A future lifecycle should distinguish active, draining/reconciliation-only (if access remains), revoked/disconnected, and outstanding items needing manual reconciliation. No token is assumed usable after revocation and MAC/payer transitions are not assumed uniform. | `MAINTAINER_REPORTED`, `ARCHITECTURE_DECIDED` | Vendor-specific revocation, retrieval retention and ERA cutover behavior; implement as separate lifecycle work. |
| Q16 Medicare hospice routing/enrollment | Stedi Support's 2026-12-09 response identifies Oregon hospice payer `06014`, Stedi ID `GXSZD`, Medicare J6 Home Health and Hospice; `12M41` is the general Oregon Part A record. The authenticated 2026-12-11 Retrieve Payer response matched `GXSZD` / `06014` but named California Home Health and Hospice, listed operating state `CA`, and returned California/Noridian names. It reported institutional claims and claim payment as `ENROLLMENT_REQUIRED`, status as `NOT_SUPPORTED`, `ptanRequired=true`, and multi-step enrollment processes with timeframe `WEEKS`. NOE/NOTR use institutional 837I with active `06014` enrollment per written support; 277CA remains distinct. The 2026-12-12 Test-mode list returned a 277 candidate for the exact synthetic PCN, but its raw input and report were not retrieved. Medicare Return to Provider status requires FISS/DDE. | `VENDOR_WRITTEN_CONFIRMED`, `LOCAL_TEST_VERIFIED` (authenticated payer directory), `VENDOR_TRANSACTION_VERIFIED` (one inbound Test candidate only); acknowledgment remains incomplete. Prior local metadata applies only to `MDCKC` / `12M41`; public CMS jurisdiction evidence is separate. | The written route confirmation is limited to the synthetic Test probe; reconcile the California-versus-Oregon directory metadata before generalizing production routing. Provider-specific transaction enrollment/authorization, hospice MAC qualification and notice acceptance remain outstanding. Directory metadata does not establish account-specific provisioning. No route is generalized to unrelated jurisdictions. |
| Q17/Q28 adjustments and voids | Stedi Support distinguishes corrected original-frequency resubmission for pre-processing rejection from frequency 7 replacement and frequency 8 void for processed hospice claims. | `VENDOR_WRITTEN_CONFIRMED`, `PUBLICLY_DOCUMENTED`, `LOCAL_TEST_VERIFIED` (old edit-only evidence) | Keep Stedi replacement/void transmission fail-closed. Exact adjustment references, payer/MAC completion semantics and the FISS/DDE operational contract remain unqualified. |
| Q33 BAA/contracts | Stedi Support states that the contracting legal entity, applicable BAA and provider authorization remain explicit prerequisites. This does not identify the executed agreement or settle ChartWarden's app-provider contract obligations. | `VENDOR_WRITTEN_CONFIRMED`, `AWAITING_LEGAL` | Confirm the legal entity, executed agreement/BAA scope, provider authorization and legal/compliance approval before production PHI exchange or customer activation. |

The response also states that shared accounts can represent multiple authorized hospices; Integrated Accounts with OAuth are recommended for independent organizations; and reconciliation should bind account ID, provider record ID, NPI, tax ID and submission CLM01. These are `VENDOR_WRITTEN_CONFIRMED`. OAuth approval, actual account/provider IDs, returned-ID availability and response correlation are still `UNRESOLVED`; see Q27/Q32 and the dated confirmation record.

## OAuth / Integrated Account target

ADR-0053's 2026-11-06 amendment is authoritative: each tenant chooses `stedi`, `claimmd`, or `outside`, and owns its clearinghouse relationship and sealed credential. The older accepted D3 paragraph describing one platform credential is superseded for tenant-selected connections; the env binding is now a documented fallback for explicitly configured legacy organizations. See ADR-0053's amendment for the implemented configuration, resolver, BAA record, activation, and switching controls.

Target direction for a future Stedi OAuth application:

```text
tenant selects Stedi
  → tenant administrator authorizes ChartWarden's registered OAuth app
  → protected callback validates one-time state and PKCE verifier
  → returned Stedi account is bound to the tenant and recorded by a stable vendor identity
  → credentials/tokens are encrypted and tenant-scoped
  → transport is constructed for that tenant and authorized account
  → provider/entity and transaction enrollment gates are checked
  → submissions and fetched responses are attributed and checked against tenant, account, provider, and attempt provenance
```

Implementation design constraints:

- Require an authorized tenant administrator, explicit consent, audited actor/tenant/account binding, and replay-resistant callback state. Stedi's public guide describes OAuth 2.1 authorization-code + PKCE, storing the verifier server-side, unique unguessable state, validating state before exchange, and a one-time code with a short exchange window. Use a maintained OAuth client; do not invent endpoint payloads.
- Bind a vendor-returned stable external account identity (the public guide names `stedi_account_id`) to one tenant connection. The exact account/provider relationship and stable response identifiers need written confirmation where docs do not state them.
- Encrypt client/refresh credentials at rest using the established tenant secret boundary. Define token refresh locking/concurrency, least-privilege scopes, key rotation, revocation, uninstall and credential-erasure behavior from the full Stedi integration guide before implementation. Do not assume token validity after uninstall or revocation.
- Keep tenant isolation in ChartWarden even where Stedi supplies account-level isolation: tenant-bound transport, provider-bound submission provenance, account-scoped event/poll readers, strict response correlation, and quarantine on mismatch or ambiguity.
- Treat event destinations as tenant-owned or explicitly account-bound; authenticate signatures and replay before resolving any event reference. Preserve polling as reconciliation, and retain source account/config identity on every attempt and response.
- For multiple providers within one account, keep provider entity, NPI/TIN/Medicare identifiers and transaction enrollment distinct; account membership does not itself authorize every provider or transaction.
- Clearinghouse switching uses ADR-0053's controls. Outstanding/ambiguous attempts are reconciled under their original account where access permits; no automatic resubmit of accepted or uncertain claims. If an account is revoked, stop requests and expose unreconciled work for operator handling.
- OAuth app registration/approval and access to Stedi's complete integration guide are not obtained or presumed in this documentation increment.

Keep the three paths separate:

1. **Existing API-key transport:** implemented and resolved per tenant from tenant-owned configuration; some capabilities still return `CH_NOT_WIRED` or remain vendor-unverified.
2. **Synthetic qualification:** the existing dedicated Test-key contract runner remains the path for an authorized synthetic Test-mode run; it is not replaced by customer OAuth.
3. **Customer onboarding target:** OAuth/Integrated Accounts is a future implementation. An OAuth production account is not equivalent to a Test-mode key, and OAuth is not enabled by this design document.

### Runtime/comment drift noted

- [`stedi-transport.ts`](../../../packages/x12-837-client/src/clearinghouse/stedi-transport.ts#L125) `createStediTransportFromEnv` explicitly reads `STEDI_API_KEY`; this remains the platform-env fallback factory and is not the tenant credential resolver.
- [`clearinghouse-binding.ts`](../../../apps/backend/src/modules/23-billing-medicare/clearinghouse-binding.ts#L1) still opens by describing the platform-bound vendor as the clearinghouse choice under ADR-0053 D3. That header is stale as a general architecture statement: D3 was superseded for ordinary tenant traffic by the 2026-11-06 amendment. The platform binding still exists for specifically listed fallback organizations.
- [`tenant-clearinghouse/resolver.ts`](../../../apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/resolver.ts#L182) resolves each organization row, builds/caches a binding from that row, and keeps the top-level binding deliberately unbound. ADR-0053 and this resolver—not the old header comment—describe current tenant selection behavior.
- [`apps/backend/src/index.ts`](../../../apps/backend/src/index.ts#L11598) records tenant-account references as `tenant:<organizationId>` and the platform Stedi account as `platform:stedi`; this supports internal attempt provenance but does not prove Stedi supplies those same identities in callbacks or response payloads.

These locations are recorded as documentation drift; this lot intentionally makes no production-code cleanup.

## Development and activation matrix

| Capability | Engineering now? | Local test | Stedi Test mode | Evidence/dependency before production activation |
|---|---|---|---|---|
| OAuth foundations | Yes, after a scoped design and without registering an app | Yes: state/PKCE/callback, tenant binding, revocation and concurrency mocks | No until Stedi approves the app/model | Partner approval, exact integration guide, scopes, account identity and legal/compliance gates |
| Integrated Account onboarding | Partial; build behind an unbound/fail-closed adapter | Yes with fake OAuth/account provider | Not proven available for Test-mode OAuth | Account cardinality, tenant authorization, stable account identity, uninstall behavior and vendor approval |
| Tenant credential lifecycle | Existing tenant config/secret sealing, verification, BAA, activation and switching are wired; OAuth token lifecycle is not | Existing local tests plus future OAuth-token tests | API key contract only | Tenant-specific written authorization, token/revocation behavior and legal gate |
| Provider records | May develop internal provider linkage and validation | Yes | Account-specific provider mutations require approved test path | Required identifiers, provider cardinality, authorization and enrollment semantics |
| Payer directory | May develop discovery/cache and manual verification | Yes using fixtures | Directory calls are documented API behavior but account authorization still applies | Validate current payer record for each MAC, transaction type and provider; no payer record alone authorizes routing |
| Enrollment synchronization | May implement typed status/read model, fail closed | Yes with status fixtures | Enrollment API is not available in Test mode per test-mode docs | Correct provider, payer, transaction, forms/attestations, approval and status semantics |
| JSON and raw-X12 837I claims | Implemented; runtime uses Stedi JSON for eligible claim path and raw transport remains available | Mapper/transport/M23 tests | One exact synthetic RHC Test submission has a correlated structured report establishing Stedi Test validation; original 837I byte equality remains pending | This does not qualify production transmission; applicable BAA, provider enrollment, Oregon route reconciliation and MAC qualification remain |
| NOE/NOTR | Builders exist; current Stedi notice path is held/fail-closed | Yes with synthetic X12 and mocks | Stedi Support confirms the institutional 837I endpoint and active institutional enrollment for `06014`; no ChartWarden notice transport or filing is qualified | Bind application notice flows only after separate engineering review; qualify exact payload/BHT06, enrollment and actual notice acknowledgment/acceptance semantics |
| 999/277CA ingestion | Port/workers and parsers are partly implemented; Stedi fetch/receive support is not fully wired/qualified | Yes with local response fixtures | Structured 277CA Report retrieval and Test validation are observed for one synthetic claim; raw X12 277CA and application-worker processing remain unavailable/unqualified | Raw response retrieval host contract, event/poll identifiers, signature contract, account/provider attribution and MAC stage mapping |
| 835 ERA retrieval | M25 `receiveAdvice` accepts raw 835 but emits the event that can lead to posting; Stedi `fetchRemittances` is not implemented in the adapter, and M25 has no evidence-only Stedi capture contract | Yes with local ERA fixtures | Test Payer provider enrollment is required for synthetic ERA. Public Stedi docs expose inbound `transactionId` and `fileExecutionId`; file-execution input returns raw X12 835. | Separately authorized Test Payer enrollment; define account/provider/claim correlation and a non-posting review/capture boundary before retrieving Stedi test 835s. Reuse M25 parsing/posting only under explicit separate authorization with mismatch quarantine and dedup safeguards. Production payer ERA enrollment is a distinct change to live Medicare ERA delivery. |
| Webhook signature verification | Port supports event verification; Stedi adapter is not wired for this capability | Yes with synthetic signatures | Requires authorized event destination and delivery | Written resolution of signed-byte discrepancy, vendor delivery, per-account secret lifecycle and replay behavior |
| Polling/reconciliation | Worker framework and durable cursors exist; Stedi pull methods remain unavailable | Yes with fake transport | Test retrieval account must be provisioned | Account-scoped API behavior, retention window, stable identifiers, missed-event reconciliation |
| Claim status 276/277 | Stedi method exists but endpoint/fields/status mapping are vendor-unverified | Yes with fixtures | Stedi Support says real-time 276/277 is unavailable for `06014`. 277CA is a separate asynchronous acknowledgment. Medicare Return to Provider status uses FISS/DDE. | Keep Stedi status inquiry unavailable for `06014`; determine an authorized operational FISS/DDE workflow separately. Never infer not-found means safe to resubmit. |
| Medicare HETS eligibility | Existing eligibility transport is not proof of Stedi HETS route readiness | Yes with synthetic/mock 271 | Test-mode mock results only | CMS/HETS authorization, provider attestation, U.S. request-origin and Stedi account-specific path |
| Frequency 7/8 paid adjustments/voids | General billing can evolve; Stedi remains held | Yes for domain/reconciliation states | Do not transmit via Stedi | Written Stedi guidance plus applicable MAC-specific acceptance; external FISS/DDE workflow may remain distinct |
| Clearinghouse switching | Base tenant config and safety gates exist; response drain/reconciliation lifecycle needs explicit product/engineering follow-up | Yes for state machine and queued/ambiguous attempts | Vendor-specific drain behavior unverified | Vendor revocation/retention, payer ERA transition dates, BAA and operator reconciliation evidence |

“Can engineer now” is not production permission. Production activation remains per tenant and capability and requires active verified configuration, applicable agreements/BAA, provider/payer enrollment, routing verification, authorization, response reconciliation and required MAC evidence. B5 commercial billing does not block unrelated engineering.

## Remaining issues and proposed roadmap

Repository/GitHub review on 2026-11-18 found no separate open Stedi OAuth, provider/enrollment, 277CA/835, HETS or credential-lifecycle implementation issue. The December 9 written answers narrow the next qualification work but do not verify a transaction or close #727. Existing work is distributed across the transport and tenant-clearinghouse implementation and the following records:

| Existing record | Current scope/status | Remaining action |
|---|---|---|
| [#727](https://github.com/Engrace-Hospice/chartwarden/issues/727) | Open vendor answers + authorized synthetic contract evidence; L2 implementation is published in draft PR #1057 | Keep open. Preserve original acceptance criteria unless maintainer explicitly narrows them. |
| [#705](https://github.com/Engrace-Hospice/chartwarden/issues/705) | Closed architecture decision for one transport per billing lane; ADR-0053 records tenant-choice and lane consequences | Completed decision; Stedi-specific qualification remains separate. |
| [#749](https://github.com/Engrace-Hospice/chartwarden/issues/749) | Durable per-provider acknowledgement cursor work is merged; Stedi-specific response pull/attribution is not thereby qualified | Use its cursor/replay foundation for a separate Stedi receive qualification slice. |
| [#714](https://github.com/Engrace-Hospice/chartwarden/issues/714) | Closed credential-failure safety work: stable refusal, alerting, no retry storm, and secret/payload-safe behavior | Completed foundation; does not establish account lifecycle, credential rotation, or Stedi response qualification. |
| [#820](https://github.com/Engrace-Hospice/chartwarden/issues/820) | M41 recovery/fetchClaimStatus follow-up; not a Stedi account onboarding issue | Keep scoped to M41 quarantined-ack replay and shared status work. |
| [#837](https://github.com/Engrace-Hospice/chartwarden/pull/837) and [#839](https://github.com/Engrace-Hospice/chartwarden/pull/839) | M23 stored ISA13/Stedi JSON routing and tenant-owned clearinghouse resolver integration are merged | Current foundations; no duplicate issue needed for those completed slices. |
| ADR-0053 | Accepted tenant choice, per-tenant credentials/configuration, verification, BAA and activation lifecycle | Add a dedicated Stedi OAuth design/implementation issue when vendor approval and required integration documentation are available; do not expand #727 into OAuth implementation. |

Recommended order, no new issues created here:

1. **Highest-priority engineering follow-up independent of vendor answers:** complete response identity and mismatch-quarantine contract around the existing M23/M25 receive workers, using synthetic fixtures and immutable tenant/account/provider/submission provenance. Vendor-specific response identifiers remain an adapter input; unknown or conflicting attribution must hold, never cross-post. This strengthens safety before adding more Stedi receive paths.
2. Implement payer directory discovery and provider/enrollment status synchronization with typed, fail-closed results and local fixtures; keep authorization and payer/MAC approval explicit.
3. After Stedi supplies OAuth approval/integration guide, build OAuth authorization, token lifecycle and Integrated Account binding behind a non-production/fail-closed provider.
4. Qualify Stedi 999/277CA events and polling, then 835 retrieval/Test Payer enrollment, each as separate capability evidence; validate response attribution and replay before activation.
5. Qualify hospice routes and notice business rules per MAC; evaluate HETS separately; handle adjustments/voids and switching/reconciliation as separate workflows.

Create new follow-up issues only after checking for duplicates and agreeing the owner/acceptance evidence. Broader OAuth, 835/277CA receive path, MAC certification, HETS and financial reconciliation are not #727 closure criteria.

## Abbreviated vendor follow-up questions

The full historical questionnaire remains at [`STEDI_QUESTIONS_20261008.md`](./STEDI_QUESTIONS_20261008.md). A concise follow-up should request written, account-specific answers for:

1. **Q14 / Test reconciliation:** the operator confirmed the exact `chartwarden-stedi-api-key` Test credential and private provenance; the separate `wardenx-stedi-api` key was not used. The authorized POST reached an uncertain client outcome; the operator later reported the portal showed receipt. A bounded API lookup found a matching inbound Test 277 candidate, but the exact original 837 was not visible and the candidate's input redirect failed the exact storage allowlist. Raw 277CA and report evidence remain outstanding. Any further retrieval or transaction must have fresh explicit authorization; never resend the consumed claim.
2. **Q32 / OAuth and attribution:** the response recommends Integrated Accounts for independent hospices and states shared accounts can represent multiple authorized hospices. Still obtain app approval/scopes and exact API/event/poll/report identity behavior, including the recommended account ID, provider record ID, NPI, TIN and CLM01 correlation.
3. **Q16 / Medicare hospice:** written routing identifies Oregon `06014` / `GXSZD`, while authenticated metadata for `GXSZD` identifies California. CMS contractor evidence explains that code `06014` spans Oregon and California, and the written route applies to the exact synthetic Test probe; this does not qualify general production geography matching. The payer directory reports institutional and ERA transaction enrollment required and 276/277 inquiry unsupported. Provider-specific enrollment/status, NOE/NOTR payload/acknowledgment and FISS/DDE operational access remain separately unqualified.
4. **Q17/Q28:** implement no 7/8 dispatch based only on the response. Preserve the confirmed distinction (pre-processing rejection: corrected original frequency; processed hospice: 7 replacement / 8 void) and separately establish the exact payer references, MAC process and completion evidence before enabling any adjustment path.
5. **Q33 / lifecycle and commercial terms:** the response retains the legal entity, applicable BAA and provider authorization as prerequisites. Obtain and review the actual applicable agreements; account billing ownership, consolidated billing, revocation and pending response recovery remain unresolved unless covered by a separate written agreement.

No message has been sent. Do not mark any answer `VENDOR_WRITTEN_CONFIRMED` until its written source and date are retained.

## Official sources reviewed 2026-11-18

| Source | What it establishes | Limitation |
|---|---|---|
| [Stedi Test mode](https://www.stedi.com/docs/healthcare/test-mode) and [Test claim workflows](https://www.stedi.com/docs/healthcare/test-claims-workflow) | Free Sandbox cannot submit test claims; Production accounts can use Test-mode keys; Test mode is not routed to payers; test claims can yield synthetic 277CA; Test Payer ERA flow requires provider enrollment created outside Test mode and subsequent Test-key use. | Public product behavior, not ChartWarden account authorization or observed success. |
| [Stedi OAuth apps](https://www.stedi.com/docs/healthcare/oauth-apps), [OAuth setup](https://www.stedi.com/docs/healthcare/oauth-apps-setup), [Integrated Account overview](https://www.stedi.com/docs/healthcare/integrated-account-overview), [legacy setup](https://www.stedi.com/docs/healthcare/integrated-account-setup-legacy) | OAuth guide describes OAuth 2.1 authorization code + PKCE, state validation, account ID in response, token/refresh behavior and install/uninstall events; Integrated Accounts document account-level connection/isolation. | Full integration guide requires contact with Stedi; public docs do not prove ChartWarden approval or exact provider/response scoping. Do not treat a public guide as OAuth approval. |
| [Stedi payer search](https://www.stedi.com/docs/healthcare/api-reference/get-search-payers), [enrollment](https://www.stedi.com/docs/healthcare/credentialing-and-enrollment), [retrieve enrollment](https://www.stedi.com/docs/healthcare/api-reference/get-enrollment) | Payer directory can be queried by identifier/transaction; enrollment is provider/payer/transaction work and exposes lifecycle statuses. | Directory metadata and a `LIVE` status do not establish hospice/MAC acceptance, a specific effective date, or account-specific authorization. |
| [Retrieve Payer](https://www.stedi.com/docs/healthcare/api-reference/get-payer), [poll transactions](https://www.stedi.com/docs/healthcare/api-reference/get-poll-transactions), [retrieve file execution input](https://www.stedi.com/docs/healthcare/api-reference/get-execution-input), [receive claim responses](https://www.stedi.com/docs/healthcare/receive-claim-responses) | Retrieve Payer requires the Stedi payer ID; transaction polling exposes inbound response IDs, and a file-execution ID can retrieve original raw X12 277CA/835 input. | These documented endpoints still require a separately authorized authenticated request; documentation does not establish this account's current access, Test Payer enrollment, or transaction evidence. |
| [Stedi written confirmation, 2026-12-09](./STEDI_WRITTEN_CONFIRMATION_20261209.md) | Account-specific written scope for synthetic institutional Test claims, Oregon hospice payer routing, notice/status/adjustment boundaries, ERA enrollment separation and account attribution recommendations. | One scoped Test transaction is now verified; see the BIL-CH2-T1 approval record for evidence and remaining Q14/Q15/Q16/Q17/Q27/Q32/Q33 limits. |
| [Stedi institutional claims](https://www.stedi.com/docs/healthcare/api-reference/post-healthcare-institutional-claims), [receive responses](https://www.stedi.com/docs/healthcare/receive-claim-responses) | JSON 837I and reference-based retrieval via events or polling are public API patterns. | One correlated structured report was retrieved; raw 277CA and application-worker response attribution remain unqualified. |
| [Stedi resubmission guidance](https://www.stedi.com/docs/healthcare/resubmit-cancel-claims) and [CGS HH+H Adjustments/Cancels](https://www.cgsmedicare.com/hhh/education/materials/Adjustments_Cancels.html) | Stedi general Medicare resubmission guidance and CGS's MAC-specific FISS/DDE 817/827 and 818/828 correction workflows. | Different workflow contexts; neither proves Stedi API support for every hospice paid-claim action. |
| [Stedi billing/pricing](https://www.stedi.com/docs/healthcare/billing) | Public page describes pay-as-you-go and custom plans; custom includes consolidated billing for Integrated Accounts. | Does not establish tenant-specific contract terms, availability, or the proposed direct-pay arrangement. |
| [CMS HETS](https://www.cms.gov/data-research/cms-information-technology/hipaa-eligibility-transaction-system), [CMS MAC overview](https://www.cms.gov/medicare/coding-billing/medicare-administrative-contractors-macs/who-are-macs), [CMS HH+H jurisdiction map](https://www.cms.gov/medicare/medicare-contracting/medicare-administrative-contractors/downloads/homehealthhospicemacjurisdictionmap.pdf) | HETS is the Medicare FFS eligibility system; CMS distinguishes HH+H jurisdiction assignment; current map places Oregon in NGS jurisdiction D. | These sources do not confirm Stedi payer identifiers, provider enrollment status, or a specific claim's routing. |

The Stedi Medicare-enrollment blog URL requested in the audit could not be inspected during this review and is not relied on here. Public page details can change; revisit before a later qualification or production decision.

## BIL-CH2-T1-R1 reconciliation update (2026-12-12)

The exact synthetic 837I claim `CW261212001` was submitted once in Test mode under its separate
authorization. The operator-supplied portal observation and the retrieved Stedi structured 277CA
Report are distinct evidence. The report for transaction
`ee15eb0a-1ca6-429c-9d4c-fbb0b17744a9` matched the claim PCN/trace, service date, amount and provider
NPI, with receiver status A1:19 / AY and claim status A1:16 / PR / WQ. The focused parser identifies
this as Stedi Test validation and explicitly records no financial adjudication. The report has no
payer ID or Test-mode field; Test mode is tied to the previously discovered inbound Test transaction.

The raw 277CA download and exact original 837I bytes remain pending. The authorized file-input
response returned a temporary S3 host with an account suffix that differs from the exact public
example hostname; it was refused without retaining a signed URL or broadening the allowlist. The
original 837 search found no candidate in the authorized bounded window. The prior POST marker stays
consumed. This evidence does not establish Medicare acceptance, payer adjudication, payment,
production routing, provider enrollment, or application-worker receive qualification. See the
[approval record](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md#bil-ch2-t1-r1-reconcile-r1-2026-12-12).
