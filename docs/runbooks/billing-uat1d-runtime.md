# Billing UAT1D isolated runtime

This launcher recreates the isolated runtime used by the Billing UAT1 browser work. It does not
prepare a patient, admission, claim, clearinghouse account, or submission. The only seeded business
records are the fictional Juniper Valley Hospice UAT organization and its billing-only user.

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
