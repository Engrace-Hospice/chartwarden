# Stedi written confirmation — 2026-12-09

**Evidence source:** Stedi Support's written response dated 2026-12-09, supplied by the project operator.
No vendor-issued ticket/reference number, email tracking URL, sender contact details, or credentials
were supplied or added to this record. This record is a scoped transcription of the response, not an
observed vendor transaction.

**Local evidence reference:** `STEDI-20261209` (repository reference only; not a vendor ticket number).

## Confirmed statements

- Engrace's production account supports synthetic institutional claims using a Test API key.
- No separate claims-testing setting is required.
- A fictional RHC 837I can receive a test 277CA before Medicare enrollment.
- The correct Oregon hospice payer is `06014`, Stedi ID `GXSZD`, Medicare J6 Home Health and Hospice.
- `12M41` is the general Oregon Part A record, not the confirmed hospice route.
- The first Raw X12 test must use ISA15=`T`, payer `06014` in 2010BB NM109 and a unique CLM01.
- Test submissions are not forwarded to Medicare.
- Synthetic 835 generation requires Stedi Test Payer ERA enrollment, followed by Test-key submission using payer `STEDI` and the enrolled billing identity.
- Stedi Test Payer enrollment does not change existing Medicare ERA delivery.
- Live Medicare ERA enrollment is separate and changes Medicare ERA delivery.
- NOE and NOTR use the institutional 837I endpoint and active institutional enrollment for `06014`.
- 276/277 status inquiries are unavailable for `06014`; 277CA remains available.
- Medicare Return to Provider status requires FISS/DDE.
- Pre-processing rejections use corrected original-frequency resubmission.
- Processed hospice claims use frequency 7 for replacement and frequency 8 for void.
- Shared accounts can represent multiple authorized hospices.
- Integrated Accounts with OAuth are recommended for independent hospice organizations.
- Reconciliation should bind account ID, provider record ID, NPI, tax ID and submission CLM01.
- Contracting legal entity, applicable BAA and provider authorization remain explicit prerequisites.

## Evidence classification and limits

| Assumption or capability | Classification | Limit |
|---|---|---|
| Engrace production account may use a Test key for synthetic institutional claims; no separate setting is required | `VENDOR_WRITTEN_CONFIRMED` | Current key validity, actual account binding and an observed authenticated request remain unverified in this lot. |
| A fictional RHC 837I may receive a Test 277CA before Medicare enrollment; Test submissions are not forwarded to Medicare | `VENDOR_WRITTEN_CONFIRMED` | This December 9 response was written evidence only. A later, separately authorized standalone T1 Test submission and correlated structured 277CA are documented in the dated BIL-CH2-T1 approval record; this does not establish Medicare acceptance or adjudication. |
| Oregon hospice route `06014` / `GXSZD`; `12M41` is general Oregon Part A | `VENDOR_WRITTEN_CONFIRMED` | No authenticated payer lookup for `GXSZD`, provider enrollment or MAC qualification was performed. |
| Raw X12 first-test requirements: ISA15=`T`, 2010BB NM109=`06014`, unique CLM01 | `VENDOR_WRITTEN_CONFIRMED` | The local artifact is structurally prepared only; no vendor edit or transaction result exists. |
| Test Payer ERA enrollment and subsequent Test-key submission using `STEDI` | `VENDOR_WRITTEN_CONFIRMED` | No Test Payer enrollment, Test 835 retrieval or posting was performed. |
| Test Payer enrollment does not alter Medicare ERA delivery; live Medicare ERA enrollment is separate and changes delivery | `VENDOR_WRITTEN_CONFIRMED` | No enrollment was created or changed. The live-delivery consequence requires explicit operational approval. |
| NOE/NOTR use institutional 837I with active 06014 institutional enrollment | `VENDOR_WRITTEN_CONFIRMED` | No notice transport or notice submission is qualified; no enrollment was made. |
| 276/277 unavailable for 06014; 277CA remains available; RTP requires FISS/DDE | `VENDOR_WRITTEN_CONFIRMED` | This does not qualify FISS/DDE access or operation and does not make a 277CA an adjudication result. |
| Rejected-before-processing correction uses original frequency; processed hospice replacement/void use 7/8 | `VENDOR_WRITTEN_CONFIRMED` | No frequency 7/8 transport or external adjustment lifecycle is enabled; payer/MAC-specific qualification and exact claim-control requirements remain. |
| Shared accounts may represent multiple authorized hospices; OAuth Integrated Accounts are recommended for independent hospices | `VENDOR_WRITTEN_CONFIRMED` | Recommendation is not OAuth partner approval, account access, tenant authorization, or a verified provider cardinality contract. |
| Reconciliation identity should bind account ID, provider-record ID, NPI, tax ID and submission CLM01 | `VENDOR_WRITTEN_CONFIRMED` | Actual returned identifiers and event/poll/report correlation have not been observed. |
| Contracting legal entity, applicable BAA and provider authorization are prerequisites | `VENDOR_WRITTEN_CONFIRMED` | No executed BAA, legal determination, provider authorization, or production permission is evidenced here. |
| Existing mapper, transport, fixtures and offline probe tests | `LOCAL_TEST_VERIFIED` | Local checks do not establish Stedi behavior or account provisioning. |
| Any successful Stedi transaction or response at the December 9 written-confirmation checkpoint | `UNRESOLVED` | None had been attempted or observed at that checkpoint. The later standalone T1 Test validation is recorded separately as `VENDOR_TEST_VERIFIED`; it does not alter the provenance of this written response. |

## Reconciled question register

- **Q14:** Written confirmation resolves Test-account applicability for synthetic institutional claims and confirms a test 277CA can precede Medicare enrollment. Key validity, account/key attribution at execution, exact successful receipt correlation, and an observed 277CA remain open.
- **Q15/Q16:** Written confirmation identifies the Oregon hospice route as `06014` / `GXSZD` and distinguishes `12M41` as the general Oregon Part A record. Current authenticated payer metadata, provider enrollment state, and MAC qualification remain open. NOE/NOTR require active institutional enrollment for `06014`.
- **Q17/Q28:** Written confirmation distinguishes original-frequency correction of pre-processing rejections from processed hospice replacement frequency 7 and void frequency 8. Transport support, exact references, account provisioning, applicable MAC process, and completion semantics remain unqualified.
- **Q27/Q32:** Shared accounts may represent multiple authorized hospices; Integrated Accounts with OAuth are recommended for independent organizations. OAuth approval, supported scopes, provider ownership, stable IDs in responses, and disconnect behavior remain open.
- **Q29:** 276/277 status inquiry is unavailable for `06014`; 277CA remains a distinct acknowledgment path. Return-to-Provider status requires FISS/DDE, which is not qualified here.
- **Q33:** Contracting legal entity, applicable BAA and provider authorization remain prerequisites. No agreement is asserted as executed.

## Next authorized read-only preflight

No Stedi request was authorized by this evidence-reconciliation task. At a separately approved execution:

1. Have the authorized account owner confirm in the Stedi console that the selected credential is a Test key in Engrace's intended account. Do not infer mode from a successful API call, key shape, or ISA15.
2. Resolve only `STEDI_TEST_API_KEY` from the private ephemeral environment; refuse if absent, if `STEDI_API_KEY` is present, or if the account/key designation is unclear. Never print or log the value.
3. After explicit read-only authorization, call the documented Retrieve Payer endpoint for Stedi ID `GXSZD`: `GET https://payers.us.stedi.com/2024-04-01/payer/GXSZD`. Send the key only in the required Authorization header, refuse redirects, and report only status plus a sanitized allowlist of payer identity, state/program, institutional-claim support, enrollment requirement and any returned account restriction fields.
4. Treat HTTP success as authentication and payer-directory evidence only. The endpoint does not prove transaction provisioning, provider enrollment, actual Medicare routing or hospice MAC acceptance.
5. Reconcile the sanitized result with the written route confirmation. Stop on mismatch; do not POST a claim.

The offline replacement artifact is listed in [`STEDI_SANDBOX_RUNBOOK_20261025.md`](./STEDI_SANDBOX_RUNBOOK_20261025.md). It has no dispatch authorization. The old `12M41` artifact and its historical digest remain preserved as superseded evidence.
