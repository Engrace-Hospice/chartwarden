# Billing UAT1D isolated runtime

This launcher recreates the isolated runtime used by the Billing UAT1 browser work. The base seed
creates the fictional Juniper Valley Hospice UAT organization and billing-only user. The domain seed
adds the fictional provider, M5 patient/coverage, M6 admission, M7 clinical facts, synthetic M40
license evidence, and M23 billing inputs described below. It does not create a claim, clearinghouse
account, or submission.

## Requirements

- Node 24 and Bun 1.3 or newer.
- Docker Engine and Docker Compose v2.
- The repository dependencies installed with `bun install`.
- Either the browser installed by Playwright or a compatible local Chromium/Chrome binary.

The launcher creates owner-only state under `~/.local/share/chartwarden/private/billing-uat1d/`
and a separate owner-only UAT credentials file directly under
`~/.local/share/chartwarden/private/`. Runtime database, object-store, M34, M35 and Better Auth
signing credentials are generated for each clean runtime and are never committed. The launcher
strips inherited clearinghouse, messaging, payment, platform and synthetic-fixture credentials from
Docker Compose's environment before resolving the task-specific environment file.

## Start and use

From the repository root:

```bash
bun run billing:uat1d -- up
bun run billing:uat1d -- seed
bun run billing:uat1d -- status
bun run billing:uat1d -- browser
bun run billing:uat1d -- verify
```

`up` builds and starts the repository's PostgreSQL, Redis, RustFS, API, worker, provision gateway,
ClamAV and web components through the normal Docker Compose composition and the UAT override. It
applies the current repository migrations, provisions the normal restricted database roles, and
provisions a RustFS application identity from the production application policy. The launcher
selects unique loopback ports and a unique Compose project/database identity. The optional Docling
profile is not started; the API's document-extraction capability stays unbound and fail-closed.

`seed` creates only the fictional UAT tenant and billing-only actor. It refuses an existing UAT
tenant rather than purging or reseeding it. A clean runtime recreation is the supported reset.

The default instance uses `~/.local/share/chartwarden/private/billing-uat1d/`. To create an
independent runtime without touching an existing or retained instance, set a lowercase task slug for
every launcher command:

```bash
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-20261223 bun run billing:uat1d -- up
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-20261223 bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-20261223 bun run billing:uat1d -- status
CHARTWARDEN_BIL_UAT_RUNTIME_INSTANCE=uat1r3-20261223 bun run billing:uat1d -- down --purge
```

Each slug has a separate private state directory; Compose project, database, credentials and ports
are still independently generated and checked by the launcher. Slugs are path-safe lowercase task
identifiers (maximum 32 characters), not resource identities or authorization proof. The default
instance remains unchanged, and the slug is only a local launcher selection; it is not accepted by
the application API or customer UI.

### Fictional hospice domain preparation

After `seed`, prepare and verify the fictional domain scenario, then run its distinct authenticated
clinical workflow:

```bash
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-21 bun run billing:uat1d -- seed-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-21 bun run billing:uat1d -- seed-transport
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-21 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-21 bun run billing:uat1d -- verify-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-21 bun run billing:uat1d -- verify-transport
```

The date is an explicit fictional reference date used for coverage and admission. The tested value
was `2026-12-22`; use the same date when resuming that runtime. A conflicting date is refused. If it
is omitted, the fixture uses the current UTC date, so set it explicitly for a reproducible clean
recreation. The packaged FY2027 CMS hospice rate reference is required; the fixture fails closed if
the selected date falls outside an available packaged fiscal year.

Before each command, the launcher checks task-owned Compose and database identities. The domain
script verifies the actual database name, `chartwarden_app` identity and `NOBYPASSRLS` status. M5
generates the fictional patient using the approved synthetic MBI and adds an invented address and
primary Medicare FFS coverage through its owner service. M6 converts a uniquely correlated referral
into the admission and first 90-day period. That period is explicitly
`staff_entered_unverified`; no HETS/ELGA/ELGH result is claimed. `complete-domain` uses separate
fresh passkey-backed billing, intake, hospice-physician, RN, and director-of-nursing sessions. It
records the fictional patient's election through M6, creates and signs the CTI as the authenticated
hospice physician, activates the admission through M6, assigns the RN through M5, sets Routine Home
Care through M6, and creates/signs the initial M7 care plan through its RN and hospice-physician
authorization contracts. The billing-only actor is refused CTI signing and addendum acknowledgment.
The M6 election/addendum evidence is fictional test evidence; it does not represent a real patient's
legal election or authorize an external claim.

The provider entity and service location use M1's existing site-admin services and repository under
the restricted app role; provider status moves through its normal `created → active` transition.
Provider tax-identification material is synthetic, encrypted with the task-local M34 key, and never
printed. Fictional reference identities and narrow fixture memberships are initialized by the
task-only script through a separate disposable administrator connection; the app role is not granted
those setup privileges. Patient, referral, address, payer-coverage, admission, M23 rate, wage-index,
and sequestration transitions use their owner services and the catalog-validating transactional
outbox publisher where the owner service emits an event.

This is a fictional domain-prerequisite scenario, not an M23 claim assembly or `READY` qualification.
#1406 (M40) and #1407 (synthetic NOE) remain separate open PRs on their main-targeting branches; their
exact revisions were reviewed in a task-owned local integration branch, not merged or pushed into
#1409. The #1407 helper remains in-memory test evidence, not an operational MAC acknowledgment.

The API and worker compose the M23 synthetic-evidence access reader only when the launcher supplies
the UAT fixture marker and matching task project/database identity. At startup the service verifies
the connected database, `chartwarden_app` login, superuser flag, and `NOBYPASSRLS` flag. On each
evidence decision it rechecks the exact fictional Juniper Valley organization, its onboarding
tenant state, and its active synthetic provider. The local synthetic wage-index exception is further
limited to the active fictional billing membership. Synthetic M40 assessment is exposed only through
the existing isolated Test evidence context for this fictional organization/provider.

Ordinary production boot does not compose either exception. This composition does not turn
synthetic evidence into genuine verification and does not enable dispatch. The initial UAT1E2
domain-only state had no qualified transport and was not a READY claim. UAT1F2/G later qualified
the exact offline Claim.MD contract path using a server-owned synthetic Test account/route and the
local no-egress interceptor. Synthetic notice response and 999/277CA evidence remain local
simulation evidence; they are not genuine MAC acceptance, Medicare adjudication, or payment. The
exact UAT1G source reached M23 READY and completed the intercepted customer journey, but that does
not qualify the newer continuation source. Dispatch remains disabled outside the explicit offline
composition.

The earlier UAT1E2 note that the operational notice was `DRAFT` describes that domain-only point
in time. In the qualified UAT1F2/G offline scenario, M23 persisted a notice outcome backed by
explicit synthetic interceptor evidence. Do not convert that result to a genuine operational MAC
acknowledgment, and do not use it to authorize vendor traffic or production billing.

For the 2026-12-22 fixture read-back, M23's actual RHC calculator evaluated 28 routine-home-care
days in the days-1–60 tier at 23,633 cents per day (661,724 cents gross). The M23 sequestration
service applied the effective 2% policy for 648,490 cents net. The labor factor is explicitly
synthetic and isolated; ordinary M23 wage-index resolution refuses it. These calculations qualify
the fixture inputs, not an amount submitted to a payer. UAT1F2/G later used the actual M23 Test
notice flow with its local interceptor; the in-memory #1407 helper did not replace persisted notice
history. All resulting notice and claim evidence is synthetic and offline only.

`browser` runs only the portable Billing navigation/missing-clearinghouse scenario. It enrolls a
passkey and establishes a fresh passkey-backed session through the normal application routes. To
select an installed system browser instead of Playwright's installed Chromium, set its executable
explicitly:

```bash
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium bun run billing:uat1d -- browser
```

`verify` checks both the PostgreSQL role catalog and a real `chartwarden_app` connection,
NOBYPASSRLS/staging-role containment, separate platform-role identity, Redis, API/worker/web
readiness, task-local M34/M35 key configuration, protected encrypted RustFS write and metadata
read-back, anonymous object refusal, the M2 session-created event and M35 consumer result, and the
application/worker/web Docker egress boundary. The browser command observes the registered M22
form-render worker complete its periodic BullMQ tick. The Billing navigation flow does not create a
queued form fill, so this is worker-readiness evidence only; it does not qualify an
application-generated BullMQ business event or persisted business outcome. The M2 session-created
event is delivered and read back through the canonical transactional outbox consumer path, not
BullMQ.

## Restart and clean recreation

Restart only the app processes while retaining the task-owned data:

```bash
bun run billing:uat1d -- restart
bun run billing:uat1d -- verify
```

For a clean, reproducible recreation:

```bash
bun run billing:uat1d -- down
bun run billing:uat1d -- up
bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- seed-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- seed-transport
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- verify-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-12-22 bun run billing:uat1d -- verify-transport
bun run billing:uat1d -- browser
bun run billing:uat1d -- verify
```

`down` first checks Compose project labels on every container, network and volume, then removes only
that project and its volumes. It retains the private launcher configuration so `up` reuses the same
ports and resource identity. To remove the private environment and generated login credential too:

```bash
bun run billing:uat1d -- down --purge
```

`--purge` refuses an unrecognized credentials path and deletes only this launcher's known private
files. A later `up` creates a new random project, database, port set and cryptographic material.

## Isolation boundary

The API, worker, web server, database, Redis, storage, provision gateway and scanner are connected
only to project-owned Docker networks marked `internal`; host-mode and unrecognized networks are
refused. Container ports are not published. The launcher checks Compose configuration, live network
flags, container network attachments and a reserved TEST-NET egress probe before reporting
isolation. A task-owned local proxy binds fixed selected ports only to `127.0.0.1` for the browser
and trusted local qualification tools; it has no arbitrary upstream support. The browser test is a
local client of the web/API loopback ports; it does not enable server-side external egress.

The launcher does not configure a clearinghouse endpoint or load a vendor credential. Do not add
external egress or reuse these identities for production data.

## Offline Claim.MD transport qualification (BIL-UAT1F1)

The optional offline transport is provisioned after the M5/M6 identity and admission reservation
exists, then clinical completion runs against the server-pinned fictional clock supplied by that
exact offline composition. M6 activation opens the election period, so the offline clock must be
pinned to the reservation's election date before activation. Provision and verify it with the same
task-owned launcher:

```bash
bun run billing:uat1d -- seed-transport
bun run billing:uat1d -- verify-transport
bun run billing:uat1d -- restart
bun run billing:uat1d -- verify-transport
bun run billing:uat1d -- verify
```

`seed-transport` checks the exact Compose and PostgreSQL identities, reads the launcher-owned
organization binding, and starts the API, worker, and interceptor with the same random task suffix.
It provisions a fictional Claim.MD Test credential identity through M23's tenant-clearinghouse
service and persists the institutional payer route through M23's restricted internal route
provisioner. The config remains `draft`; payer enrollment remains explicitly pending under
`offline_uat_contract`. No BAA, vendor account verification, enrollment confirmation, or payer
acceptance is recorded. The generated account key and encryption/fingerprint keys remain in the
owner-only private runtime file; commands print only safe state labels and opaque route identities.

The backend composes `OfflineClearinghouseExecution` only when the task fixture marker, exact
Compose/database suffix, `postgres` database host, `chartwarden_app` user, actual database identity,
NOBYPASSRLS role, and exact fictional Juniper Valley provider are verified. The capability is
server-owned and is not accepted from a request. It allows only the fixed offline route/account
identity and transaction policy. Its transport accepts the existing Claim.MD HTTPS origin and
approved paths, then rewrites those paths to `http://claimmd-interceptor:4017`; it refuses
caller-selected destinations and redirect modes. The interceptor is on the internal Compose
network only, has no published host port or upstream proxy, and refuses unknown paths, methods, and
account keys. It returns deterministic synthetic data for read-only contract calls. Claim and notice
upload endpoints return a refusal response; this setup does not qualify either outbound upload.

The standard active-account/BAA resolver remains unchanged for ordinary runtime composition. The
offline-only resolver recognizes the exact synthetic draft account only while the exact server
capability is composed. The notice worker's last authorization fence permits the explicitly
scoped offline NOE authorization and refuses NOTR; that decision alone does not start the worker's
notice rendering/upload lifecycle or create NOE evidence. Operational notice and acknowledgment
records must not be fabricated to exercise the interceptor.

`verify-transport` uses M23's actual tenant-clearinghouse runtime, context port, and Claim.MD
transport adapter inside the API container. It makes one real HTTP eligibility request to the
internal interceptor and verifies the parsed synthetic response. It checks that ordinary account
resolution still refuses the draft config; wrong organization/provider, account, vendor, mode,
status, fingerprint/key id, route provenance, and transaction type are refused; production
composition and external URLs fail closed; offline NOE passes the exact transaction fence, while
NOTR and ordinary runtime NOE fail. It does not submit a claim or operational NOE and does not
represent the response as vendor evidence.

The original missing-clearinghouse browser scenario remains available after `seed` and before
`seed-transport`. After transport provisioning, this lot verifies the route through M23's actual
server composition, not through a customer-facing claim screen: the fictional admission has no
assembled claim, so claim-specific preparation and customer submission remain UAT1G work. Remove
only this task-owned runtime using the normal identity-checked commands in “Restart and clean
recreation”; do not reuse its private credentials or account identity in another environment.

## Offline NOE and claim readiness qualification (BIL-UAT1F2)

Use one explicit historical fixture timeline. The provider, admission, election and 28-day RHC
period begin on 2026-10-01. Provision the Test-only account and route before authenticated clinical
activation so M6 uses the reservation's server-pinned election clock:

```bash
bun run billing:uat1d -- up --rebuild
bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-transport
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-transport
bun run billing:uat1d -- advance-offline-clock 2026-10-06
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- qualify-noe-claim
bun run billing:uat1d -- verify
```

`qualify-noe-claim` uses three separate authenticated billing-only browser sessions. The first
submits the operational NOE through its M23 API and waits for the canonical outbox/registered
worker path; the browser does not call the worker processor. The local interceptor accepts only the
rendered NOE multipart contract and the task-generated synthetic account key. It supplies a
deterministic transport receipt and synthetic acknowledgment records dated 2026-10-06. The normal
acknowledgment workers persist the 999 and 277CA processing results. The second session assembles
the 2026-10-01 through 2026-10-28 institutional claim and runs the ordinary M23 validation route.
The command restarts API and worker, then a third fresh billing-only passkey session reads back the
same NOE and READY claim.

The isolated M23 validation date is 2026-10-07 (admission day 6), while the simulated notice
acceptance date remains 2026-10-06 (the fifth calendar day). This preserves the actual five-day
filing rule: a DRAFT NOE at validation day 6 blocks; an acknowledgment accepted on day 5 passes.
The claim uses the normal assembled one-line, 28-unit RHC billing period. Its line charge is
reconstructed from persisted units and rate, reconciled to the persisted charge total, and the
persisted expected payment is independently recomputed using the stored sequestration percentage.

Notice artifacts and Claim.MD notice evidence use the existing organization-scoped M23 Postgres
stores: the rendered X12 is tenant-key-ring encrypted and integrity checked by its SHA-256 digest;
notice receipt facts are stored by the Claim.MD evidence port with the billing TIN sealed under its
evidence cipher. Authorized NOE detail returns safe persistence flags/counts only. The raw X12,
ciphertext, billing identifiers and response internals are not returned by ordinary read APIs. This
is the M23 notice evidence path; the separate UAT1D RustFS probe is not used as a substitute.

Keep the operation offline. `dispatchEnabled` remains false. The account remains `draft`, enrollment
remains `pending` with `offline_uat_contract` provenance, and no BAA or vendor verification is
recorded. The intercept is not genuine Claim.MD behavior. Do not use this workflow for an external
account or endpoint. The only supported intercepted upload here is an NOE; NOTR and institutional
837I uploads remain refused.

### UAT1F2 qualification result

The final-source qualification used the same task-owned runtime after rebuilding the API, worker,
web and migration images. The clean lifecycle dispatched exactly one operational NOE upload to the
internal interceptor; after the component restart, a replay/read-back run dispatched zero additional
NOE uploads and zero 837I uploads. It read back two synthetic acknowledgment records and two
protected receipt observations, plus the tenant-encrypted rendered notice artifact with its digest.

M23 assembled one 28-day RHC claim and ran the ordinary validator on 2026-10-07. A synthetic
acknowledgment dated 2026-10-06 passed the five-day NOE rule; the claim reached READY with the
persisted charge and expected payment reconciled to the fixture's units, rate and sequestration.
Three separate fresh billing-only passkey browser sessions performed the notice, claim-validation,
and post-restart read-back phases. The repeated completed notice was not sent again. No 837I
submission was created. This is offline synthetic qualification only; account enrollment remains
pending, no BAA or vendor verification is recorded, and external dispatch remains disabled.

To replay against the retained UAT1F2 runtime:

~~~bash
bun run billing:uat1d -- up --rebuild
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- qualify-noe-claim
bun run billing:uat1d -- verify
~~~

The runtime command authenticates with task-owned fictional billing identities and waits for M2
passkey rate limits between sessions. If Playwright's bundled Chromium is unavailable, the explicit
executable path above selects the installed system Chrome without changing authentication or the
browser test configuration.

## Offline customer claim journey (BIL-UAT1G)

The following runs the fictional Claim.MD contract path through the actual Billing UI, API,
PostgreSQL submission transaction, outbox relay, BullMQ, registered worker, Claim.MD adapter,
internal HTTP interceptor, protected response persistence, and fresh-session history read-back.
It is offline UAT only. The interceptor has no external forwarding and the launcher keeps egress
blocked. Never add a genuine credential or repoint the adapter at a vendor endpoint.

To recreate the task-owned environment from scratch and qualify the customer workflow:

```bash
bun run billing:uat1d -- down --purge
bun run billing:uat1d -- up --rebuild
bun run billing:uat1d -- seed
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- seed-transport
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- complete-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-domain
CHARTWARDEN_BIL_UAT_REFERENCE_DATE=2026-10-01 bun run billing:uat1d -- verify-transport
CHARTWARDEN_E2E_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome bun run billing:uat1d -- qualify-customer-journey
bun run billing:uat1d -- verify
```

The launcher validates ownership before clearing task resources. `qualify-customer-journey` starts
from a fixture with no claim or submission, establishes the synthetic operational NOE through its
own NOE-only phase, and then assembles a 28-day Routine Home Care claim for 2026-10-01 through
2026-10-28. It advances the task-owned application clock to 2026-10-29 before ordinary M23
validation and READY. Do not run the standalone `qualify-noe-claim` first: that command includes
its own claim phase and leaves the fixture non-empty, while the customer-journey browser test
intentionally requires a claimless starting point. Use `qualify-noe-claim` only as a separate
NOE-plus-claim qualification on its own fresh instance. No host clock or service record is changed.
The browser completes the existing passkey step-up and explicit submit confirmation.
The worker's local synthetic response is not genuine Claim.MD acceptance, Medicare adjudication,
or payment. The synthetic 999/277CA are test acknowledgments and do not represent a payer decision.

The generic Chromium project excludes the private `billing-uat1e-domain`,
`billing-uat1f2-noe-claim`, and `billing-uat1g-customer-journey` specifications. Only this
identity-checked launcher opts in to those specs after it has provisioned task-local runtime state
and passes the corresponding private fixture paths to the browser process.

The successful clean run produced one claim, one READY validation, one persisted submission, one
outbox-to-BullMQ worker dispatch, and exactly one intercepted institutional 837I request. The
journey persisted protected response evidence and two synthetic acknowledgments, restarted API
and worker processes, and read the same history with a fresh authorized browser session. Replays
did not produce a second upload. `dispatchEnabled` remains false. Use the following for runtime
health and containment checks:

```bash
bun run billing:uat1d -- verify
```

To stop or remove only this task-owned
runtime, use `bun run billing:uat1d -- down` or the identity-checked `down --purge` command.

The customer-facing steps are also available in the [Billing Test customer walkthrough](../implementation/billing-test-customer-walkthrough.md). It contains no operator credentials; fixture provisioning and cleanup remain operator-only.

## UAT3A customer sandbox boundary

This launcher is a local, task-owned engineering runtime. It is not a hosted customer sandbox and
does not create a customer hostname, public ingress, invitation, or remote customer account. The
qualified offline workflow can be offered as an offline demonstration without genuine Claim.MD
Test access, but only after a release owner approves a separate environment and its access model.

That environment must have a dedicated hostname with approved TLS and authenticated,
invitation-only ingress; independent PostgreSQL, Redis, protected object storage and encryption
keys; restricted application/platform roles; no application or worker egress; audit and operational
monitoring; backup/restore validation; a named support owner; and a reset/additional-fictional-case
workflow that does not erase existing submission history. Customer accounts must be isolated to the
fictional tenant, use normal passkey and billing authorization, and see a clear **Offline
simulation** label. No production or genuine vendor credential belongs in this environment.

UAT3A remains partial until those infrastructure decisions are approved, the dedicated environment
is deployed under the release process, and invitation-only customer access plus tenant isolation
are verified. This runbook update does not authorize deployment. The current engineering runtime's
egress and resource identities are documented above and must not be reused as customer hosting.
