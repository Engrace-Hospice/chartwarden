# Episode Alert: transmission-security assessment (CW-TX-04, issue #1166)

**Status:** prepared, **not sent**. No contact with Episode Alert, no trial, no account, no credential and no enrollment has
happened. Nothing below is a vendor answer; every Episode Alert fact in this repository is unverified until the vendor
confirms it **in writing, for our account**. A marketing page, a verbal answer or a trial credential is not an answer.

**Who sends it:** a person, together with the #762 onboarding ([onboarding runbook](../audits/clearinghouse-integration/EPISODE_ALERT_ONBOARDING_RUNBOOK_20261025.md)).
Do not put a patient, an MBI, a real claim or a credential in the message or in a reply. File the written replies under
`docs/audits/clearinghouse-integration/` (see "Recording answers" in the onboarding runbook) and cite the file in the profile's
`qualification.evidenceRef`.

**How it fits the other documents.** The [2026-11-18 follow-up](../audits/clearinghouse-integration/EPISODE_ALERT_FOLLOWUP_QUESTIONS_20261118.md)
asks the business, API-capability and Medicare-workflow questions. This one asks only the **transmission-security and
interface-security facts**, and says which gate or test here each answer feeds. The two can go in one message; answer
numbers T1 to T18 are stable so replies can be cited.

## The contract these answers qualify

`packages/x12-837-client/src/channel-security/contract.ts` is the vendor-neutral contract every outbound vendor channel must
meet before it can bind or send; `guarded-channel.ts` is the only send path that enforces it. Episode Alert has two channel
profiles (`episode-alert-channel-profiles.ts`, eligibility and DDE), both **unqualified: every vendor fact is `null`**, and a
`null` is a refusal. The contract and the profile know no endpoint, header, field name or protocol of Episode Alert: the
**payload mapping is unknown** until the vendor documents it, and the contract does not guess it.

| Requirement | Profile field | Refusal code |
|---|---|---|
| Reviewed qualification evidence | `qualification` | `CHANNEL_NOT_QUALIFIED` |
| One exact https DNS origin, equal to the configured destination | `approvedOrigin` | `CHANNEL_ORIGIN_NOT_APPROVED`, `CHANNEL_ORIGIN_MISMATCH` |
| TLS 1.3 floor (1.2 only with a recorded exception); transport declares the floor and certificate verification | `tlsMinVersion`, `tls12Exception` | `CHANNEL_TLS_FLOOR`, `CHANNEL_TLS_NOT_ENFORCED` |
| Certificate-pin stance (SECURITY_HARDENING §4.3) | `certificatePin` | `CHANNEL_CERT_PIN_UNDECIDED`, `CHANNEL_CERT_PIN_NOT_ENFORCED` |
| An authentication method (never none) | `authMethod` | `CHANNEL_AUTH_METHOD` |
| Credential sealed, unsealed per send, never cached or logged | `credentialStorage` | `CHANNEL_CREDENTIAL_STORAGE`, `CHANNEL_CREDENTIAL_UNAVAILABLE` |
| Replay protection mode; an idempotency key on every send | `replayProtection` | `CHANNEL_REPLAY_PROTECTION`, `CHANNEL_INVALID_REQUEST` |
| Minimum-necessary payload: field names allowlisted (bounds the `fields` map only; the path, headers and serialized body are trusted to the vendor wire), a field is PHI unless cleared, operations declared, any PHI tied to a BAA row | `payloadFieldAllowlist`, `nonPhiFields`, `allowedOperations`, `baaRegisterId` | `CHANNEL_PAYLOAD_ALLOWLIST`, `CHANNEL_FIELD_NOT_ALLOWED`, `CHANNEL_OPERATION_NOT_ALLOWED`, `CHANNEL_BAA_REQUIRED` |
| An audit row before the call (no row, no send), outcome after | audit sink | `CHANNEL_AUDIT_UNAVAILABLE` |
| No plaintext fallback: https only, `redirect: "error"`, a fresh connection per send (`keepalive: false`, #1238), bounded 2xx read, no retry, any non-2xx is a failure | (enforced by the guard) | `CHANNEL_ORIGIN_MISMATCH` (an http or other-origin base URL), `CHANNEL_INVALID_REQUEST`, `CHANNEL_HTTP_STATUS` |

## Questions to send (paste-ready; no PHI, no credentials)

Subject: ChartWarden integration: transmission security and interface facts

Hello, before we build or test anything we need the following **in writing, for our account**. Please answer each separately;
"see the website" is not an answer. We will send no real beneficiary data until the agreements and this review are complete.

**A. Transport**
- **T1.** The exact production API origin (scheme, host, port) for each capability, plus every other hostname a client could be
  sent to (redirects, regional or failover hosts, a CDN). Do any API calls answer with a 3xx? Can origins change without notice?
- **T2.** The TLS versions you serve on every API endpoint (minimum and maximum), and the cipher suites. Is TLS 1.3 available
  everywhere? Is there any plaintext listener that answers API paths?
- **T3.** The certificate chain: issuing CA, validity, rotation cadence and how much notice you give before it changes. Is the key
  stable enough to pin (leaf, intermediate or SPKI)? Do you support mutual TLS with a client certificate?
- **T4.** Do you restrict API access by source IP? What source address(es) do you expect from us, and what addresses do your
  responses or any push calls come from?

**B. Authentication and credentials**
- **T5.** The authentication scheme: where the credential goes, its format, scopes and expiry.
- **T6.** The account model for several hospice customers: a shared platform credential, customer-owned accounts, or isolated
  sub-accounts. How is a request attributed to a tenant, a provider entity and an acting operator?
- **T7.** Credential lifecycle: how it is issued and delivered, whether two credentials can be valid at once for rotation without
  downtime, how fast a revocation takes effect, and the contact for a suspected compromise.

**C. Message integrity and replay**
- **T8.** Do you sign responses, or support signed requests (scheme, canonical form, clock tolerance)?
- **T9.** Do you accept a client-supplied idempotency key (name, scope, retention window)? What happens when the same key arrives
  with a different body, or after a lost response? Can we look an operation up by our key?
- **T10.** Are results pushed (webhook, signature scheme, replay window, duplicate and ordering behaviour, source addresses) or
  only polled?

**D. Payload and PHI**
- **T11.** The exact request fields per operation (name, type, required or optional). Is the Medicare beneficiary identifier
  required for each, or is there an alternative? Are there free-text fields?
- **T12.** The exact response fields and which carry PHI. Can any be suppressed? Can an error body echo request fields?
- **T13.** Size limits, rate limits, timeouts, and which status codes mean "rejected before processing" versus "may have been
  processed".

**E. Retention and agreements**
- **T14.** Retention of request and response bodies, whether bodies are logged, whether retention can be zero for our requests,
  storage location and subprocessors.
- **T15.** The BAA: the form, who signs, whether it covers trial and test traffic, breach-notification time and audit access.
- **T16.** Any partner or account term that limits our architecture (a shared credential, usage caps, resale, data return).

**F. Test environment and support**
- **T17.** Is there an isolated test environment (separate origin, credential and data)? Can a test call reach a payer, the MAC,
  CMS or production records? Are synthetic requests allowed without enrollment? Does a trial credential reach live services?
- **T18.** Your security and incident contact, how you announce API or certificate changes, and your versioning and deprecation
  policy.

## What each answer does here (internal; do not send)

| ID | Fills or checks | Gate or test that holds it | If unanswered, or the answer is unacceptable |
|---|---|---|---|
| T1 | `approvedOrigin` (one profile per origin: eligibility and DDE are separate; a test origin is a **new** profile id, so test traffic can never reach the production origin) | `contract.test.ts` origin cases; `guarded-channel.test.ts` (origin mismatch refused; `redirect: "error"` passed) | Origin stays `null`: refused. A vendor that redirects must name the final origin; the guard never follows one. |
| T2 | `tlsMinVersion`, `tls12Exception`; the transport's declared enforcement | `contract.test.ts` TLS cases; `guarded-channel.test.ts` weaker-floor case | TLS 1.2-only needs a recorded owner decision (SECURITY_HARDENING §4.3 says TLS 1.3 for external hops; CW-TX-01 records the open 1.2 question). A plaintext listener is harmless only because we never address it. |
| T3 | `certificatePin`. Mutual TLS is **not representable yet** (the transport cannot declare it presents a client certificate; `mutual_tls` is refused) | `contract.test.ts` pin and mutual-TLS cases; guarded pin-not-enforced case | No stable certificate: `vendor_unsupported` with the written statement filed as `statementRef`. Pinning needs a transport that enforces it. A vendor that requires a client certificate needs a contract extension first. |
| T4 | Not enforceable in code. An egress firewall allowlist is an operator step (SECURITY_HARDENING outbound-to-known-vendors); our egress addresses go to the vendor by the operator | none (CW-TX-04 gap) | Record the operator's firewall change as evidence; no repo gate exists. |
| T5 | `authMethod`; the wire's `buildHeaders` | `contract.test.ts` auth cases (`none` refused) | `authMethod` stays `null`: refused. |
| T6 | The per-organization `CredentialSource.unseal(channelId, organizationId)`; the ADR-0103 D2 account decision | `guarded-channel.test.ts` credential cases | A shared credential needs written vendor and legal authorization plus enforced tenant, entity and operator scope (secrets runbook); otherwise the profile stays unqualified. |
| T7 | `credentialStorage`; rotation cadence in the secrets runbook | `contract.test.ts` storage cases; guarded unseal-failure and empty-credential cases | No two-key overlap means rotation needs a maintenance window; record it. |
| T8 | `authMethod` (`request_signature`) | `contract.test.ts` | TLS-only integrity is accepted only if the vendor confirms nothing more exists; record it in the qualification evidence. |
| T9 | `replayProtection`: `vendor_idempotency_key` only on a written confirmation, otherwise `single_attempt` | `contract.test.ts` replay case; guarded invalid-idempotency-key case | `single_attempt`: the guard never retries, and the caller treats a lost response as in doubt (M23 `DDE_IN_DOUBT`, ADR-0103 amendments). |
| T10 | A push channel is **outside this contract** | none yet | Needs its own ingress gate before any webhook route: signature over the raw body, replay window, dedupe (CW-TX-02, `arch:request-header-auth`). Polling-only needs nothing. |
| T11 | `payloadFieldAllowlist`, `nonPhiFields` (a field is PHI unless cleared), `allowedOperations` | `guarded-channel.test.ts` field-outside-allowlist, empty-payload and operation cases; `contract.test.ts` allowlist and BAA cases | An empty allowlist refuses every send. Fields the vendor cannot clear stay PHI and need the signed BAA row. The path must be a fixed value (never built from a record). The MBI seam (ADR-0103) is separate. |
| T12 | The wire's response parser (not written); PHI never echoed | `episode-alert.test.ts` and `guarded-channel.test.ts` (no value in audit rows, results or errors) | Unknown fields stay unverified; the parser rejects what it cannot read. |
| T13 | Response byte bound, timeout, status mapping into refused-before-send versus in-doubt | `read-bounded-response-text.test.ts`; guarded oversize and unreadable cases | An unlisted status is in doubt, never "not sent". |
| T14 | The vendor row's `covers` and `requires` in `compliance/vendor-agreements.yaml` | `arch:vendor-agreements` (CW-BA-01) | Retention that cannot be zero is a BAA review item; PHI stays out until resolved. |
| T15 | `baaRegisterId` (`episode-alert`); the row reads `signed` only after a person confirms an executed agreement | `contract.test.ts` BAA case; `episode-alert-channel-register.test.ts` | Row stays `pending`: a profile that sends a PHI field cannot be qualified. An agent never sets `signed`. |
| T16 | ADR-0103 D2 (an amendment if the account model changes) | none | An unacceptable term stops the activation; record the decision. |
| T17 | A separate test profile; `usage: "test"` stays refused unless a local fake is injected | adapter tests (`episode-alert.test.ts`, `episode-alert-dde.test.ts`) | A trial that reaches live services is **not** a test environment; no vendor test call is made. |
| T18 | `review_by` dates; change-notification handling in the secrets runbook | `arch:vendor-agreements` review date | No contact: do not activate. |

## After the answers

1. File the written replies; record which questions are still open.
2. A person fills one profile from the replies and sets `qualification` (an agent never does).
3. Move that adapter's send path onto `createGuardedChannel` with a transport that declares, and actually enforces, the TLS floor,
   certificate verification and pin, and prove it with a live handshake suite against a private server (the pattern of
   `test:tls-edge:live`); wire a real audit sink and a sealed `CredentialSource`.
4. A person confirms the executed BAA and flips the `episode-alert` row to `signed`.
5. Update CW-TX-04 in `compliance/controls.yaml` and the tripwire test `episode-alert-channel-profiles.test.ts` in the same change.

Everything else (payload mapping, test environment, activation approval) stays blocked on the vendor's documents and on the
separate qualification decision named in CW-TX-04; none of it is inferred here.
