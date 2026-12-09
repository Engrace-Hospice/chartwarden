# M41 #820 Claim Status and Acknowledgment Recovery

Date: 2026-12-09

## Scope

This implementation completes the locally supportable M41 commercial-billing work for issue [#820](https://github.com/Engrace-Hospice/chartwarden/issues/820): replay of held acknowledgments, permission-protected operator resolution, an application claim-status action, and the Stedi transport's documented production 276/277 request and response contract.

It does not make a genuine payer request. It does not change claim submission, acknowledgment, remittance, ERA, payment or posting state from a claim-status response.

## Claim-status inquiry

The application builds inquiry data from the persisted M41 claim and plan, the primary patient coverage row, the M5 patient reader, and the M1 provider identity reader. The client cannot choose a tenant, provider, payer, member identifier, dates or clearinghouse account. Missing/inactive coverage, provider identity, subscriber data or service dates makes the capability unavailable.

The route requires `commercial_billing.submit`, provider and caseload reach, a fresh step-up, a non-AI actor, an explicit confirmation and an idempotency key. It rechecks the latest submission, requires a sent submission with a payer-stage accepted acknowledgment, and requires the same current clearinghouse route, opaque account fingerprint and usage mode captured at dispatch. Legacy submissions without source provenance cannot be queried. The status route read-audits the claim id; acknowledgment history reads use a list audit. The response returns status codes and correlation identifiers only. A no-match answer is not proof that the original submission was never received.

Scheduled acknowledgment workers and operator acknowledgment replay cannot issue claim-status requests. Replay applies existing acknowledgment evidence and resolves aged rows with an audited `not_attempted` status inquiry outcome. Only the separate claim-status route can send a 276, under its permission, provider/caseload scope, fresh step-up, non-AI actor, confirmation, idempotency and read-audit controls.

Stedi's current status contract is the JSON 276/277 endpoint at `/2024-04-01/change/medicalnetwork/claimstatus/v2`. Responses are accepted only when payer aliases/canonical IDs and billing NPI match and exactly one claim correlates to the submitted CLM01 or persisted payer claim number. A4/D0 are no-match outcomes; F1/F2/F3/F4 retain separate paid, denied, revised and no-payment states rather than being shown as submission acceptance. Stedi Test usage is refused before HTTP; this method uses only the production Stedi credential path. The intercepted transport tests are local synthetic evidence and do not qualify a payer route.

Stedi documents that real-time status requires a production API key and a claim already in payer processing; Test API keys do not support this endpoint. Therefore, the historical request in #820 for a Stedi sandbox 276/277 check cannot be met with Stedi Test mode. Actual payer qualification requires a valid production account and credential, applicable provider enrollment, an eligible claim in the payer's system, and separate operator authorization. See the [Stedi status guide](https://www.stedi.com/docs/healthcare/check-claim-status), [JSON endpoint reference](https://www.stedi.com/docs/healthcare/api-reference/post-healthcare-claim-status), [Raw X12 endpoint reference](https://www.stedi.com/docs/healthcare/api-reference/post-healthcare-claim-status-raw-x12), and [Test mode guide](https://www.stedi.com/docs/healthcare/test-mode).

## Direct MAC support boundary

`DirectMacTransport.fetchClaimStatus` remains `CH_NOT_WIRED`. Its implemented connector contract provides direct upload and acknowledgment retrieval, but no supported 276/277 status request endpoint or response schema. Implementing that path requires an authoritative MAC/gateway contract, authentication and provider-enrollment requirements. No endpoint or credential is guessed.

## Held acknowledgment recovery

The existing quarantine table, replay service, producing-stream checks, bounded worker sweeps, idempotent resolution and `m41.claim.ack_abandoned` audit/outbox event are reused. The authenticated list is restricted to the actor's server-derived provider scope and returns held/resolved history without raw acknowledgment payloads. Replay and resolution require submit permission, provider scope where applicable, a fresh step-up, a non-AI actor, explicit reason/confirmation and an idempotency key. Foreign-stream abandonment remains organization-wide and requires organization-wide billing scope. Evidence and prior processing records remain intact. Aged held events are closed explicitly and audibly; they are never silently discarded or re-routed.

## Issue disposition

After merge, the independently verifiable engineering requirements can be considered complete. Keep #820 open until a maintainer decides how to handle its historical Stedi sandbox-verification criterion, which the vendor does not support for 276/277. The remaining external qualification is production-only and must be separately approved. Direct MAC status remains explicitly unsupported pending the connector contract described above.

No new environment variable is required. No genuine vendor request was made for this work.
