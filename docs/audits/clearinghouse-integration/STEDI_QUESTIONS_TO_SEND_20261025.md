# Stedi follow-up questions (unsent)

**Updated:** 2026-12-11. This is still an unsent follow-up draft. Stedi Support's 2026-12-09 answers are in [`STEDI_WRITTEN_CONFIRMATION_20261209.md`](./STEDI_WRITTEN_CONFIRMATION_20261209.md); do not resend answered portions below. Any additional response must be retained with date and account/context reference and classified by evidence type. No answer is inferred from this unsent document.

ADR-0053 selects tenant-owned clearinghouse relationships. Stedi Support confirmed Test-key synthetic institutional testing for Engrace's Production account, no extra claims-testing setting, and a test 277CA before Medicare enrollment. Please answer only the remaining account-specific questions below and identify unsupported cases explicitly.

## Q14 — Test-mode authorization and response retrieval

1. For this account, what stable receipt and response identifiers are returned for a successful raw-X12 Test claim, and which documented retrieval resource yields the later 277CA? Please identify any account-specific response-retention limit.
2. Does the same written Test-key applicability cover the institutional JSON submission route, or is the confirmation limited to Raw X12?
3. What exact Test Payer provider/billing-identity enrollment and transaction scope is required for a synthetic 835, and how can it be verified without changing any live Medicare ERA enrollment or destination?

## Q27/Q32 — OAuth, Integrated Accounts, tenant/provider scope

1. Please provide the current OAuth/Integrated Account partner approval and technical guide, including scopes and a test-safe qualification path. Your recommendation is recorded; app approval is not assumed.
2. For the shared-account model you confirmed, which stable account ID and provider-record ID appear in each submission receipt, event, polling result, report and claim response? Can each be bound to NPI, TIN and submitted CLM01 as recommended?
3. What happens to token access, pending submissions, events, polling history and prior responses after uninstall, OAuth revocation, account closure or tenant clearinghouse switch? Which items can still be reconciled, and for how long?
4. Can Test API keys be used with an Integrated Account or OAuth app, or must Test qualification remain on a direct API-key account?

## Q16 — Medicare hospice routing and enrollment

1. We recorded your confirmation that Oregon hospice uses payer `06014` / Stedi ID `GXSZD`, while `12M41` is general Oregon Part A. What provider identifiers, forms, attestations, transaction enrollment, provider actions and status checks are required to activate the specific hospice's institutional enrollment? Please distinguish NPI, TIN, PTAN and CCN.
2. You confirmed NOE/NOTR use the institutional 837I endpoint and active enrollment for `06014`. Please identify the supported Raw X12 notice payload values/segments, including BHT06 and applicable TOB forms, and whether the JSON endpoint supports either notice.
3. You confirmed 276/277 is unavailable for `06014` and RTP requires FISS/DDE. Please identify any supported operational FISS/DDE access path and authorization prerequisite, if Stedi supplies one.
4. How should Medicare ERA delivery transition when a provider changes clearinghouses, including effective dates and pending ERAs at the former vendor? Please distinguish this from Test Payer ERA enrollment, which you said does not change Medicare ERA delivery.

## Q17/Q28 — rejected claim versus adjustment, cancellation and FISS/DDE

Your response is recorded as follows: pre-processing rejections use corrected original-frequency resubmission; processed hospice claims use frequency 7 replacement and 8 void; RTP requires FISS/DDE. Please confirm the exact payer claim-control/reference requirements and whether the frequency 7/8 API process applies to the Oregon `06014` route. We will keep transport disabled until the exact workflow and authoritative completion evidence are qualified.

## Q33 / B5 — agreements, responsibility and billing

1. You stated that the contracting legal entity, applicable BAA and provider authorization remain prerequisites. Which entity signs the Stedi agreement/BAA for a hospice-owned account, and does ChartWarden need a direct app-provider agreement or BAA? Please identify scope and applicable security/PHI terms.
2. Which party owns provider identity, enrollment, API credentials, revocation and support authorization? Which obligations remain with the hospice versus ChartWarden?
3. Is billing per tenant account the supported initial arrangement? Is consolidated billing across tenant-owned Integrated Accounts available to ChartWarden, and under which commercial plan/contract?

Please reply inline, mark account- or MAC-dependent behavior explicitly, and provide current technical, payer/MAC, enrollment, and contractual references. We will record answers in the evidence matrix. Legal review, engineering readiness, Test-mode qualification, and production/MAC approval remain separate decisions.

## Internal gating summary

| Work | Current evidence | Gate that remains |
|---|---|---|
| Local code and synthetic fixtures | Continue with local/mocked tests | No vendor credentials or PHI required |
| Contract submission | Written Test-mode account applicability and no-Medicare-routing boundary; standalone Test claim later validated, but no successful ChartWarden application-worker run | Independently verify current Test key/account in console, read-only GXSZD metadata, exact artifact authorization, sanitized result artifact |
| Synthetic 835 | Public Test Payer flow | Separate Test Payer registration/enrollment and authorized receipt retrieval |
| Tenant OAuth onboarding | Internal target architecture; Stedi partner approval not established | OAuth app approval, complete integration guide, account/provider and response-attribution contract |
| Medicare hospice and NOE/NOTR | Jurisdiction/enrollment sources are general; no ChartWarden MAC qualification | Written payer-specific enrollment and workflow evidence plus MAC-specific qualification |
| Paid corrections/cancels | Stedi general guidance and CGS FISS/DDE material have different scopes | Written Stedi/API and applicable MAC decision; keep Stedi 7/8 disabled |
| Production PHI exchange | Not authorized by public docs or maintainer report alone | Applicable BAAs/contracts, compliance review, tenant enrollment, routing, response operations and explicit production activation |

See [`STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md`](./STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md) for source provenance, the readiness matrix, and the proposed implementation roadmap.
