# Clearinghouse integration

Everything about connecting ChartWarden to clearinghouses for the full claim cycle (eligibility → NOE → claim →
acks → 835 → posting → denials → NOTR).

| Document | What it is |
|---|---|
| [`ADAPTER_EXPANSION_PLAN_20261011.md`](./ADAPTER_EXPANSION_PLAN_20261011.md) | Plan: `ClearinghouseTransport` port, conformance suite, Stedi first, further clearinghouses after. |
| [`STEDI_QUESTIONS_20261008.md`](./STEDI_QUESTIONS_20261008.md) | Historical questions/replies plus the current Q1–Q33 evidence matrix; statuses preserve provenance and the 2026-11-06 ADR-0053 tenant-choice decision. |
| [`STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md`](./STEDI_ARCHITECTURE_AND_EVIDENCE_20261118.md) | 2026-11-18 consolidation, reconciled 2026-12-11 with written support evidence, official sources, OAuth target, development/activation matrix, issue roadmap, and outstanding vendor/legal evidence. |
| [`STEDI_WRITTEN_CONFIRMATION_20261209.md`](./STEDI_WRITTEN_CONFIRMATION_20261209.md) | 2026-12-09 Stedi Support response retained with scoped evidence classifications, unresolved account and payer verification, and no transaction claim. |
| [`STEDI_F1_REQUEST_EVIDENCE_20261217.md`](./STEDI_F1_REQUEST_EVIDENCE_20261217.md) | STEDI-F1 record of the 2026-12-17 support response, reconstructed List Transactions evidence, current-account download hostname, and remaining original-X12 retrieval uncertainty. |
| [`STEDI_F2A_SECURE_DOWNLOAD_QUALIFICATION.md`](./STEDI_F2A_SECURE_DOWNLOAD_QUALIFICATION.md) | Offline account-bound presigned-download security qualification and the dated F2B/F2C continuation history. |
| [`STEDI_F2B_RAW_277CA_RETRIEVAL.md`](./STEDI_F2B_RAW_277CA_RETRIEVAL.md) | F2B raw-277CA retrieval disposition; records the pre-existing one-use request journal and zero new GETs in this invocation. |
| [`STEDI_F2B_R1_RAW_277CA_RECOVERY.md`](./STEDI_F2B_R1_RAW_277CA_RECOVERY.md) | Separately authorized recovery attempt after the consumed F2B reservation; runner stopped during preflight before any R1 external request. |
| [`STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md`](./STEDI_F2C_ORIGINAL_837I_RETRIEVAL.md) | Final bounded outbound 837I discovery attempt, correlation refusal, request accounting, and STEDI-F3 continuation. |
| [`STEDI_F3_MAIN_SYNCHRONIZATION.md`](./STEDI_F3_MAIN_SYNCHRONIZATION.md) | Main synchronization, migration reconciliation, conflict decisions, production containment, final PR scope, issue #727 assessment, and cumulative F4 plan. |
| [`STEDI_F4_CUMULATIVE_QUALIFICATION.md`](./STEDI_F4_CUMULATIVE_QUALIFICATION.md) | Cumulative PR #1301 review, build/typecheck/static gates, migration qualification, production containment, and deferred live-suite limitation. |
| [`STEDI_F4G_VERIFICATION_GAP_DISPOSITION.md`](./STEDI_F4G_VERIFICATION_GAP_DISPOSITION.md) | Targeted failure triage, offline reruns, M23 Stedi worker fixture limitation, security-correction regression results, and Draft/merge disposition. |
| [`STEDI_S1_CLIENT_TEST_JOURNEY_AUDIT.md`](./STEDI_S1_CLIENT_TEST_JOURNEY_AUDIT.md) | Published PR #1301 evidence and end-to-end client Test journey audit, with scoped STEDI-S2/S3/S4 implementation contracts. |
| [`STEDI_S2_POSTGRES_BULLMQ_QUALIFICATION.md`](./STEDI_S2_POSTGRES_BULLMQ_QUALIFICATION.md) | S2 worker qualification disposition, normal claim eligibility blockers, portable runtime and queue gaps, and focused offline verification. |
| [`STEDI_S2R_CLAIM_READINESS_PREREQUISITES.md`](./STEDI_S2R_CLAIM_READINESS_PREREQUISITES.md) | Stedi READY/current-validation enforcement and the unresolved M40 physician-license and synthetic NOE evidence contracts required before S2Q. |
| [`STEDI_S3_ONLINE_TEST_RUNTIME.md`](./STEDI_S3_ONLINE_TEST_RUNTIME.md) | Default-off server-owned Stedi Test staging/API boundary, focused offline checks, and remaining synthetic-evidence and deployment prerequisites. |
| [`STEDI_S3P_DURABLE_SYNTHETIC_PROVENANCE.md`](./STEDI_S3P_DURABLE_SYNTHETIC_PROVENANCE.md) | M23 durable staging synthetic provenance, M40/NOE evidence bindings, PostgreSQL/RLS qualification, and the remaining S3C integration gap. |
| [`STEDI_S3C_CAMPAIGN_AUTHORIZATION.md`](./STEDI_S3C_CAMPAIGN_AUTHORIZATION.md) | Operator bootstrap authorization progress, authoritative Stedi route and clinical preparation gaps, and unimplemented durable campaign controls. |
| [`STEDI_S3C2A_IDENTITY_RESERVATION.md`](./STEDI_S3C2A_IDENTITY_RESERVATION.md) | Durable staging preparation reservations and generated patient/admission/claim identity binding, with remaining live qualification gaps. |
| [`STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md`](./STEDI_BIL_CH2_T1_APPROVAL_RECORD_20261211.md) | Single-Test-claim dispatch approval draft; current account/key and payer preflight must be verified first; dispatch remains not granted. |
| [`BIL_INTEGRATION_02A_MIGRATION_COMPATIBILITY.md`](./BIL_INTEGRATION_02A_MIGRATION_COMPATIBILITY.md) | Local reconciliation of the unpublished Stedi branch with current main, checksum-proven migration aliases, persistent ledger findings, and the blocked transition plan. |
| [`STEDI_WRITTEN_MESSAGE_20261011.md`](./STEDI_WRITTEN_MESSAGE_20261011.md) | Send-ready written message to Stedi (blocking items first). Draft, not yet sent. |
| [`STEDI_SANDBOX_FINDINGS_20261009.md`](./STEDI_SANDBOX_FINDINGS_20261009.md) | Sandbox probe results (edit rules, payer records, error shapes), D/O/U-labelled answers. |
| [`STEDI_TRANSPORT_CONTRACT_20261011.md`](./STEDI_TRANSPORT_CONTRACT_20261011.md) | What the `StediTransport` adapter may rely on, by source, and what is still unverified. |
| [`CLAIMMD_TRANSPORT_CONTRACT_20261104.md`](./CLAIMMD_TRANSPORT_CONTRACT_20261104.md) | What the `ClaimMdTransport` adapter relies on (docs, portal observations, open items) and where the sandbox results go. |
| [`M23_DIRECT_MAC_NOTICE_GATEWAY_CONTRACT_V1.md`](./M23_DIRECT_MAC_NOTICE_GATEWAY_CONTRACT_V1.md) | Proposed, unimplemented external gateway v1 contract: durable idempotency, artifact/attempt correlation, lookup, acknowledgment provenance, security, and conformance requirements. |
| [`STEDI_QUESTIONS_TO_SEND_20261025.md`](./STEDI_QUESTIONS_TO_SEND_20261025.md) | Abbreviated, unsent follow-up questions for account authorization, OAuth/attribution, Medicare hospice enrollment, adjustments, agreements and billing. |
| [`EPISODE_ALERT_QUESTIONS_TO_SEND_20261025.md`](./EPISODE_ALERT_QUESTIONS_TO_SEND_20261025.md) | Paste-ready questions to Episode Alert and the MAC (DDE IDs, write endpoints, BAA), with what each blocks. Not sent (#762). |
| [`../../runbooks/episode-alert-transmission-security-assessment.md`](../../runbooks/episode-alert-transmission-security-assessment.md) | Episode Alert transmission-security and interface-security questions (T1 to T18), each mapped to the channel-security contract gate or test it feeds; prepared only, not sent. Send it with the follow-up below. |
| [`EPISODE_ALERT_FOLLOWUP_QUESTIONS_20261118.md`](./EPISODE_ALERT_FOLLOWUP_QUESTIONS_20261118.md) | Current prioritized, ready-to-send Episode Alert and applicable HH+H MAC questions; prepared only, not sent. Supersedes the older Oregon routing wording. |
| [`EPISODE_ALERT_ARCHITECTURE_AND_EVIDENCE_20261118.md`](./EPISODE_ALERT_ARCHITECTURE_AND_EVIDENCE_20261118.md) | Current public-source review, implementation/runtime inventory, account-model options, scoped capability pre-activation contract, issue matrix and capability blockers. |
| [`EPISODE_ALERT_ONBOARDING_RUNBOOK_20261025.md`](./EPISODE_ALERT_ONBOARDING_RUNBOOK_20261025.md) | Human checklist: trial, BAA gate before PHI, owner roles, what to attach, how to record answers (#762). |
| [`EPISODE_ALERT_SECRETS_RUNBOOK_20261025.md`](./EPISODE_ALERT_SECRETS_RUNBOOK_20261025.md) | Env names the Episode Alert adapter and `DDE_PROVIDER` read, where they live, rotation (#762). |
| [`EPISODE_ALERT_TRIAL_CAPTURE_RUNBOOK_20261025.md`](./EPISODE_ALERT_TRIAL_CAPTURE_RUNBOOK_20261025.md) | What a trial account must show before claim status and remits can be implemented (#758). |
| [`STEDI_SANDBOX_RUNBOOK_20261025.md`](./STEDI_SANDBOX_RUNBOOK_20261025.md) | Gated synthetic contract run: distinguishes free Sandbox, Production account + Test key, Production credentials, and OAuth (which cannot use Test mode). |
| [`STEDI_SANDBOX_RESULTS_TEMPLATE_20261025.md`](./STEDI_SANDBOX_RESULTS_TEMPLATE_20261025.md) | Per-run template for account/key mode, commit/date, submission correlation, separate 277CA/835 evidence, retries, and unverified cases. |
| [`STEDI_CALL_AGENDA_20261009.md`](./STEDI_CALL_AGENDA_20261009.md) | 30-minute technical-call agenda. |
| [`DDE_STEDI_INTEGRATION_ASSESSMENT_20261008.md`](./DDE_STEDI_INTEGRATION_ASSESSMENT_20261008.md) | Assessment of the DDE queue + Stedi path against the code. |
| [`DDE_STEDI_PROMPT_ASSESSMENT.md`](./DDE_STEDI_PROMPT_ASSESSMENT.md) | The prompt the assessment answered. |
| [`DDE_STEDI_REVIEW_20261008.md`](./DDE_STEDI_REVIEW_20261008.md) | Review that fed ADR-0052. |

Per-tenant clearinghouse (2026-11-06): each tenant chooses `stedi`, `claimmd` or `outside` with its own sealed credential;
see the amendment of the same date in ADR-0053. The vendor connection test is the Claim.MD `uploadlist` probe (no PHI).
Stedi has no equivalent credential-only connection probe in this workflow; a separately authorized Test-mode synthetic
claim probe is a transaction, not a connection check. This evidence lot prepared an offline artifact only and made no
Stedi request.

Decisions: [ADR-0052](../../adr/ADR-0052-dde-work-queue.md) (DDE work queue); ADR-0053 (clearinghouse
transport port) is the first item of the plan.
