, the adapter alone) |
| a held order is claimed by no later pass or drain and reaches the double once; a 429 or 503 is re-sent by a fresh client with the same key and created id; five holds open the breaker; an administrator's "sent" leaves the ledger at one (against our model of what counts as delivered, under Node) | `m12-dosespot-hold-wire.live.test.ts` (`bun run test:m12:hold-wire:live`) |# M12 DoseSpot — sandbox readiness (CW-AC-21, CW-AC-23)

**Nothing in this repository has ever been run against DoseSpot.** Every wire shape the adapter sends or expects is either read from DoseSpot's
public staging swagger (never executed) or is our guess, and the tests that exercise the adapter use a loopback double we wrote
(`apps/backend/__tests__/_loopback-dosespot-vendor.ts`). This runbook is for the person who gets a sandbox account: what to ask for, what to run,
in what order, what to write down, and which files change when the answers differ from the guesses. It makes no vendor call by itself and no
step here is automated.

Hard limits for the whole run: **sandbox only, synthetic patients only, never production, never a real prescriber's identity or a real pharmacy.**
`DOSESPOT_PRODUCTION_ENABLED` stays unset. EPCS stays off (ADR-0019; the adapter refuses a scheduled drug unless the registration is
EPCS-certified, and no route can set that). Keys go into the tenant registration route on a development stack and nowhere else: not into git,
a ticket, a chat, a `.env` file that is committed, or a screenshot. The one exception is your own terminal in step 4.3, which reads the wire with
`curl` and follows the rules written there (no key typed at the prompt, none on a command line, nothing printed to the scrollback).

## 1. What is already proven without the vendor (do not re-prove it)

| Behaviour of ours | Proven by |
|---|---|
| nothing is sent unless the registration is `active`, in an environment this deployment allows (sandbox needs `DOSESPOT_SANDBOX_ENABLED=true`, production needs `DOSESPOT_PRODUCTION_ENABLED=true` and a host); a tenant with a row is served by the row alone | `m12-dosespot-fail-closed.live.test.ts` (`bun run test:m12:fail-closed:live`: the real worker, resolver and client over loopback sockets, as `chartwarden_app`); `source.test.ts`; `environments.test.ts` |
| the clinic key is sealed per tenant, never returned, and appears in one request only (the token request) | `m12-tenant-dosespot.live.test.ts`; the same fail-closed suite (per-org key on the wire) |
| nothing the vendor says or was told survives in a table, an outbox payload, a log line or an error | the fail-closed suite's schema-wide canary sweep; `m12-dosespot-wire.test.ts` (the adapter's thrown errors) |
| a send is made once; a lost, hung, truncated or 5xx answer is held; a refused connection, 429 or 503 is retried; a redirect is never followed; a request opens its own connection | `m12-dosespot-wire.test.ts` on real sockets, in CI under Bun 1.3.5 (`bun run test:m12:wire:bun`) |
| tenant isolation of the registration and its lifecycle, rotation, clinic move | `m12-tenant-dosespot.live.test.ts`, `m12-crons-transmit.live.test.ts`, `m12-vendor-boundary.live.test.ts` |

## 2. What only DoseSpot can settle

Each row: the question, where our guess lives, what to record, and what changes. `mappers.ts` and `endpoints.ts` are in
`packages/dosespot/src/client/`.

| # | Question | Our guess lives in | Record (redacted) | If it differs |
|---|---|---|---|---|
| 1 | The token endpoint: path, form fields, whether the clinic key must be encrypted, the answer's field names, `expires_in` | `endpoints.ts` `TOKEN_ENDPOINT`, `token-request.ts` | status, response keys and types, token lifetime | `token-request.ts`, `http.ts` `mintToken` |
| 2 | Add and edit patient body and answer | `mappers.ts` `toPatientBody`, `identifierOf` | request keys the sandbox accepted, its refusal for a bad one, answer keys | `mappers.ts` only |
| 3 | Coded-prescription body and answer | `mappers.ts` `toCodedPrescriptionBody` | same | `mappers.ts` only |
| 4 | The send's answer: does it echo our prescription id in a list? A 2xx with anything else is held by us | `http.ts` `transmitNewRx` | status and body shape of a real send | `http.ts` (the echo check) |
| 5 | Does DoseSpot dedupe on `Idempotency-Key`, for the create, the send, the patient upsert? Across clinics? | the `Idempotency-Key` header on all three | what a repeated create and a repeated send did (a second draft? a refusal? the same id?) | the CW-AC-23 gap text; whether a lost-answer hold can ever be retried safely |
| 6 | Is the Subscription-Key per clinic or ours to share? | `tenant-config` (platform env fallback) | which key the sandbox accepted for which clinic | ADR-0111 D5 |
| 7 | Does `POST /api/clinicians` refuse a second clinician with the same NPI? | `prescriber-enrollment.ts` | the refusal or the second id | the orphan-clinician gap text |
| 8 | What does a REJECTED credential look like at runtime (a rotated key): status and body of the token endpoint | `http.ts` `mintToken` (any 4xx is permanent) | status and body shape | the not-built "hold and alert" guard (ADR-0111) |
| 9 | Does the send need the prescriber's PIN? Which clinician must the token be minted for? | `http.ts` (prescriber's own clinician) | what each call needed | `http.ts`, `endpoints.ts` |
| 10 | Pharmacy routing: is there a pharmacy id to send, or does the patient's preferred pharmacy apply? | `mappers.ts` | what a send with and without it did | `mappers.ts` |
| 11 | Status values and the prescriptions list shape the status poll reads | `mappers.ts` `findPrescription`, `phaseOfStatus` | a real list answer and every status you see | `mappers.ts` |
| 12 | Medication history: paging parameters and item field names | `mappers.ts` `toMedHistoryItem` | one real page | `mappers.ts` |
| 13 | Webhooks / notifications: is there a signed outbound webhook at all, and its inner field names | `webhook/payloads.ts` | the delivery, or that none exists | `webhook/payloads.ts` |
| 14 | The edge: does DoseSpot's front end send `Keep-Alive: timeout=`, and does it ever drop a connection after reading a request? (the transport fix in #1240 makes this harmless for us; the answer sizes the residual risk of a proxy replay) | `http.ts` `keepalive: false` | the `Connection` and `Keep-Alive` response headers, and the idle timeout if documented | the CW-AC-23 gap text |
| 15 | No endpoint was found for the RxBenefit lookup, a refill response, a clinician revoke, or EPCS signing | `endpoints.ts` (`verification: "none"`) | whether one exists | `endpoints.ts`; these fail closed today |

Not part of a sandbox run: the production host (item 12 of `docs/history/m12-dosespot-adapter.md`), the BAA, and anything EPCS.

## 3. Before you start (the user's steps; none is done for you)

1. Get a DoseSpot sandbox account through DoseSpot's own onboarding. Ask for: a clinic id and clinic key, a Subscription-Key (and whether it is
   per clinic), a service clinician id, one prescriber clinician id for the sandbox, the sandbox base URL, and the field-level API reference
   behind their login (the public swagger lacks the bodies). Ask whether a test pharmacy exists.
2. Decide who holds the credentials and where they live (your password manager). They enter the system only through step 4.1 below.
3. Use a **local development stack** (`docs/DEVELOPMENT.md`), never the shared Docker cluster and never production. Set
   `DOSESPOT_SANDBOX_ENABLED=true` for that stack only (the platform otherwise refuses to activate a sandbox registration). Do not set
   `DOSESPOT_PRODUCTION_ENABLED`. A tenant administrator can never INTRODUCE a Subscription-Key (the route answers 422
   `DOSESPOT_SUBSCRIPTION_KEY_PLATFORM_ONLY`; it may only rotate one platform support set): put it in the dev stack's
   `DOSESPOT_SUBSCRIPTION_KEY_SANDBOX` (the platform's own, used when a registration carries none), or enter it as platform support through
   `PUT /api/v1/platform/tenants/{slug}/dosespot`. Which of the two DoseSpot means (item 6 of section 2) is part of what you are finding out.
4. Synthetic data only: patient names and identifiers from `compliance/synthetic-identifiers.json`; a prescriber record that is not a real person's.

## 4. Order of operations

Run each step, write the result down as section 5 says, and stop at the first step that surprises you: later steps depend on it.

1. **Register** (a tenant administrator, fresh step-up, an `Idempotency-Key`, `If-Match` on a save):
   `PUT /api/v1/tenant/dosespot` with `{ "environment": "sandbox", "clinicId": "$CLINIC_ID", "serviceClinicianId": "$SERVICE_CLINICIAN_ID",
   "clinicKey": "$CLINIC_KEY" }` (the Subscription-Key is not in the tenant's body, see section 3). `GET` shows `status: registered` and never
   the key. Send the body from a file or the settings screen, not typed into a command line.
2. **Verify**: `POST /api/v1/tenant/dosespot/verify`. It mints one token and sends no PHI. Read the outcome carefully:
   `ok` (a token came back), `credential_rejected` (**any** non-retryable non-2xx, and a 200 with no `access_token`, so a 404 or 422 from a
   wrong token path also reads as rejected credentials: check the path and form before you suspect the key), `unreachable` (5xx, 429, a
   network error, a timeout, an unreadable 200).
3. **Look at the real wire yourself.** Our adapter never logs a body (by design), so the shapes are read with your own tool: `curl` or the
   staging swagger's "Try it out", with the same synthetic data. Rules for the terminal: `$SANDBOX_BASE_URL` is the sandbox host DoseSpot
   gave you and never a production one; set the variables with `read -rs CLINIC_KEY` (no echo, nothing in shell history), never as
   `CLINIC_KEY=...` typed at the prompt; keep a key off the command line (where `ps` shows it) by putting the request in a `0600` curl config
   file that `curl -K file` reads, and delete it after; use `--data-urlencode`, because a key with `+`, `&`, `=` or `%` sent with `-d` is
   mangled and the 4xx then reads as "credential rejected"; send the response to a `0600` file (`-D headers.txt -o body.json`) rather than
   the scrollback, and read it with the secrets in mind. The token request our code sends is, in curl config terms: `POST
   $SANDBOX_BASE_URL/connect/token`, `user = "$CLINIC_ID:$CLINIC_KEY"`, header `Subscription-Key: $SUBSCRIPTION_KEY`, form fields
   `grant_type=password`, `Username=$SERVICE_CLINICIAN_ID`, `Password=$CLINIC_KEY`, `scope=api`. Whatever differs from this is item 1. Then do
   items 2, 3, 4, 10, 11, 12 the same way (add a synthetic patient, a coded prescription, a send, the lists). Keep the `Connection` and
   `Keep-Alive` response headers (item 14).
4. **Then through our code**, on the dev stack: activate (the tenant's own administrator, `POST /api/v1/tenant/dosespot/activate`), enrol the
   prescriber (roster link, the prescriber's own confirmation, then
   `POST /api/v1/admin/dosespot-prescribers/:membershipId/dosespot-enrollment`), sign an order for a synthetic patient, and watch the
   transmit and status poll. What our code did differently from step 3's curl calls is a bug in `mappers.ts` or `http.ts`.
5. **Idempotency probes** (items 5 and 7), sandbox only, with a synthetic prescription: repeat a create with the same `Idempotency-Key`;
   repeat a send with the same key; add a second clinician with the same NPI. Write down exactly what each did. A repeated send in the sandbox is
   the only way to learn whether DoseSpot would send a prescription twice.
6. **Rejected credential** (item 8): change the stored key to a wrong value on purpose (a rotation puts the registration back to `registered`;
   re-verify), and note the token endpoint's status and body.

## 5. What to record

One line per item in `docs/history/m12-dosespot-adapter.md` under a new "Sandbox run (date)" heading: the item number, what DoseSpot did,
and the date. Response bodies are recorded as **keys and types only** (`{ "Id": number }`), never values, and never a real name, number,
key or token. If a value is needed to understand a shape, replace it with an invented one.

## 6. From fixture to sandbox: what changes, and the commands

The loopback tests stay fixtures: they must run without credentials. The sandbox run turns each fixture into a **recorded** one:

1. In `apps/backend/__tests__/_loopback-dosespot-vendor.ts`, change the answer in `VENDOR_FIXTURES` to the recorded (redacted) shape and its
   `provenance` to `"sandbox-recorded"`. If the real request or answer differs, the assertions in `m12-dosespot-wire.test.ts` that pin our
   request shapes ("what it puts on the wire") change in the same commit.
2. Run, one at a time:
   `bun run test:m12:wire:bun` (the real-socket suite under Bun; CI pins 1.3.5),
   `bunx vitest run packages/dosespot apps/backend/__tests__/m12-dosespot-wire.test.ts`,
   then the live suites on a private `chartwarden-postgres:dev` container (its own port, not 5432, `-c max_locks_per_transaction=1024`, a fresh
   container per suite, removed with its volume after): `bun run test:m12:fail-closed:live`, `test:m12:crons-transmit:live`,
   `test:m12:tenant-dosespot:live`, `test:m12:vendor-boundary:live`.
   A failure names the mapping or the assertion that disagrees with the vendor; fix `mappers.ts`, `http.ts` or `endpoints.ts`, not the test.
3. Only when **every** fixture is `sandbox-recorded`, set `WIRE_FIELD_MAPPING_VERIFIED` (`mappers.ts`) and `DOSESPOT_WIRE_MAPPING_VERIFIED`
   (`webhook/payloads.ts`) to `true` for the parts that were run, and update each endpoint's `verification` in `endpoints.ts`. A test in
   `m12-dosespot-wire.test.ts` fails if a flag says verified while any fixture is not recorded.
4. Update, in the same change: the CW-AC-21 and CW-AC-23 rows in `compliance/controls.yaml` (what moved from the gap to evidence; status stays
   `partial` until the whole control is proven), ADR-0111 (its "not verified" paragraph), and `docs/history/m12-dosespot-adapter.md`.
5. Deactivate the sandbox registration (`POST /api/v1/tenant/dosespot/deactivate`) and rotate any key that was pasted anywhere it should not be.

Issues #1164 and #1165 close only when the sandbox section of the register gap is gone and a person has confirmed it: the register stays
`partial` until then.
