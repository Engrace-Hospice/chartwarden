# Secondary production deployment

The secondary host is an additional, independent installation. A push to `main` builds and signs one
set of images, then the `deploy` and `deploy-secondary` jobs deploy those same image references to
their own hosts. A failure on one host does not gate the other. The existing production environment
and deploy job remain in place.

The new host starts with an empty PostgreSQL database and an empty object store. It does not copy,
replicate, or share data with the current VPS. Each host has its own `.env.production`, credentials,
Docker volumes, backups, logs, users, and tenant records. Do not point both installations at the same
DNS names while both databases are writable.

## Public DNS

The target DNS records are:

| Hostname | A record | What it serves |
| --- | --- | --- |
| `app.chartwarden.cloud` | `51.81.203.126` | Staff web app |
| `be122026.chartwarden.cloud` | `51.81.203.126` | Backend API and webhooks |
| `billing-platform.chartwarden.cloud` | `51.81.203.126` | Billing sections inside the Platform Ops app |
| `platform122026.chartwarden.cloud` | `51.81.203.126` | Platform Ops console |
| `portal.chartwarden.cloud` | `51.81.203.126` | Patient/family portal |
| `storage.chartwarden.cloud` | `51.81.203.126` | S3-compatible object storage and presigned document uploads |

`portal.chartwarden.cloud` currently has an A record for both `51.81.203.126` and `2.25.109.137`.
Remove the old-server record so DNS cannot send portal visitors to installations with different databases.
The old server keeps its own hostnames (`wardenx.chartwarden.cloud`,
`be082026.wardenx.chartwarden.cloud`, `billing122026.chartwarden.cloud`,
`platform112026.chartwarden.cloud`, and `storage.wardenx.chartwarden.cloud`). Verify its live Nginx
vhosts still serve the old department instead of redirecting its traffic to the new canonical hosts.
The repository's optional legacy redirect config sends `wardenx` to `app.chartwarden.cloud` and
`storage.wardenx` to `storage.chartwarden.cloud`; with these records moved, those redirects would send
old-department users and uploads to the new server. Do not install those redirects while the old
department still needs its own data. Confirm `be082026` also proxies to the old backend rather than a
new canonical API host. Its old `.env.production` must keep the old storage endpoint.

The portal is built into the web image below `/portal/`; its hostname redirects `/` to `/portal/`.
The billing sections are part of `apps/admin`, not a separate SPA. `billing-platform.chartwarden.cloud`
will therefore open the same Platform Ops interface as `platform122026.chartwarden.cloud`, with access
to billing functions controlled by the existing roles. If a fully separate billing UI is needed, it
requires a separate frontend first.

The admin console uses an exact hostname allowlist baked into the shared web image. Set the repository
variable `PLATFORM_CONSOLE_HOSTS` to
`platform112026.chartwarden.cloud,platform122026.chartwarden.cloud,billing122026.chartwarden.cloud,billing-platform.chartwarden.cloud`
before the release that should serve both environments. Set `SECONDARY_STORAGE_ORIGIN` to
`https://storage.wardenx.chartwarden.cloud` so the shared CSP permits uploads from the old installation
as well as the new `storage.chartwarden.cloud` endpoint.

If tenants should have their own hostnames on this installation, that is an additional DNS decision:
the tenant base-domain apex and wildcard (`<base>` and `*.<base>`) must point here, and the deployment
needs the tenant-domain configuration and wildcard TLS certificate from `TENANT_EDGE.md`. Those
records are not required for the six public hostnames above.

## Host preparation

The inspected server is Ubuntu 26.04 with 8 vCPUs, 22 GiB RAM and a 193 GiB root disk. It currently has
no Docker, Nginx or ChartWarden deployment. The `ubuntu` account has passwordless `sudo`. No server
configuration was changed during the inspection.

Before enabling the GitHub job, a person needs to:

1. Install Docker Engine with the Compose v2 plugin and Nginx with OpenSSL 3.5 or newer. Install
   Certbot too if Nginx will terminate TLS directly. Ubuntu 26.04 satisfies the documented Nginx
   OpenSSL prerequisite. Configure the provider firewall for SSH, HTTP and HTTPS; keep database,
   Valkey and object-store container ports private.
2. Create a restricted deploy account with access to Docker Compose and `/opt/chartwarden`. SSH as
   root stays disabled. Generate a dedicated Ed25519 key and keep its private half outside the
   checkout under `~/.local/share/chartwarden/private/`.
3. Copy the deployment files to the host and run the fresh-host bootstrap with the six hostnames:

   ```sh
   sudo FRONTEND_DOMAIN=app.chartwarden.cloud \
     BACKEND_DOMAIN=be122026.chartwarden.cloud \
     BILLING_PLATFORM_DOMAIN=billing-platform.chartwarden.cloud \
     PLATFORM_DOMAIN=platform122026.chartwarden.cloud \
     PORTAL_DOMAIN=portal.chartwarden.cloud \
     STORAGE_DOMAIN=storage.chartwarden.cloud \
     DEPLOY_DIR=/opt/chartwarden \
     ./deploy/production/bootstrap-vps.sh
   ```

   The bootstrap generates independent secrets in a mode-`0600` `.env.production`, installs the six
   HTTP vhosts, and leaves existing `.env.production` files untouched. Give the deploy account
   ownership of `/opt/chartwarden` so it can read the mode-`0600` env file and update release files:

   ```sh
   sudo chown -R <deploy-user>:<deploy-user> /opt/chartwarden
   sudo chmod 0600 /opt/chartwarden/.env.production
   ```

   Complete the provider gateway URLs, integration credentials, and other required production
   settings there. Do not copy the current host's environment file or keys. Bootstrap sets both passkey
   RP IDs to the staff hostname. Before enrolling users, decide whether one passkey should work on the
   staff, Platform Ops, and billing hostnames; if yes, set `PASSKEY_RP_ID` and `WEBAUTHN_RP_ID` to the
   shared parent `chartwarden.cloud`. Changing the RP ID after enrollment requires passkey re-enrollment.
4. Point the six A records to this server, issue TLS certificates for all six names, then apply the
   host TLS policy in `README.md` (“TLS policy”). For browser-based uploads, verify the storage name is
   publicly resolvable and uses HTTPS.
5. In GitHub, create the `production-secondary` Environment with these secrets (same secret names as
   `production`, but new values): `DEPLOY_HOST`, `DEPLOY_PORT`, `DEPLOY_USER`,
   `DEPLOY_SSH_PRIVATE_KEY`, and `DEPLOY_KNOWN_HOSTS`. Set its `DEPLOY_DIR` variable to
   `/opt/chartwarden`. `DEPLOY_KNOWN_HOSTS` must contain the verified SSH host key, not output from an
   unchecked `ssh-keyscan`. Add required reviewers if the account supports environment protection.
6. Set the repository Actions variables `PLATFORM_CONSOLE_HOSTS` and `SECONDARY_STORAGE_ORIGIN` to
   the values listed above. Set `SECONDARY_BRANCH_DEPLOY_ENABLED=true` only after the secondary
   environment, host, DNS and `.env.production` are ready; pushes to
   `ops/secondary-production-deployment` then run typecheck/lint and deploy only this host. A push to
   `main` continues to deploy the current VPS. To also deploy `main` to the secondary host, set both
   `SECONDARY_DEPLOY_ENABLED=true` and `SECONDARY_MAIN_DEPLOY_ENABLED=true`; those two switches stay
   off while the branch lane is active because both sources share one deployment queue.
   `workflow_dispatch` on `deploy.yml` can deploy the current main SHA to the primary host without
   waiting for the debounce.

The first deploy runs migrations and provisions an empty database; it does not populate production
users or organizations. Create the initial tenant and accounts through the approved onboarding flow.
The authenticated smoke tier is currently commented out in `smoke.sh`; if it is restored, provision its
least-privilege, non-2FA monitor account before enabling it on this host.

## Seed the secondary demo tenant

The repository's existing `db:seed:all` chain has a `ci` patient profile by default. A separately
named `secondary` profile keeps the same seven E2E scenario roles (active RHC, GIP/HOPE, transfer-in,
discharged, revoked, deceased, and Medicaid-primary) while using a different set of clearly synthetic
identities, reserved test addresses, ZIP `00000`, and reserved `555-01xx` phone numbers. This leaves
the CI fixtures and the current VPS profile unchanged. `CHARTWARDEN_DEMO_PATIENT_PROFILE` defaults to
`ci`; the secondary reseed workflow sets it to `secondary` for the seed runner.

To populate this host, dispatch `Release and deploy` from
`ops/secondary-production-deployment` with `secondary_seed_mode=inventory` first. Review the output
and proceed only when the secondary database contains no unexpected tenants or identities. Then
dispatch it again with `secondary_seed_mode=reseed` and
`secondary_seed_confirm=reseed-secondary-demo`, plus `secondary_seed_mfa_reason` with a ticket and
purpose (for example `#1234: isolated synthetic demo reseed`). The production seed API is a throwaway
container with no published port; only that container relaxes MFA, records the ticketed reason in the
platform audit log, and is removed when the seed script exits. The live API's MFA policy is unchanged.
The reseed path takes a mode-`0600` PostgreSQL dump on the secondary host, rebuilds the `chartwarden-demo`
tenant with the full `db:seed:all` chain, and writes generated seed credentials to
`/opt/chartwarden/CREDENTIALS.production.md` with mode `0600`; the passwords are redacted from the
Actions log. The reseed job shares the secondary deploy concurrency group, so it cannot run alongside
a deployment. It never targets the primary host.

This is a demo/E2E dataset, not a production patient roster. Do not run Playwright E2E specs against
the VPS: several specs mutate their fixture records. Run E2E against a disposable CI database.

## What runs

The default production stack includes PostgreSQL, Valkey, SeaweedFS, Fluent Bit, ClamAV,
`docling-worker`, the backend API, the background worker, and the web container. The web container
serves the three interfaces in the DNS table. `migrate`, `provision`, and object-store provisioning
run as deploy-time one-shots.

Several services remain opt-in because they need separate configuration or an operator procedure:
the MLLP/HL7 listener, Rust bridge, backup overlay, streaming database replication, and the M25
evaluator. They are not silently enabled by the second deployment. Turn on any that this installation
actually needs by following their production runbooks and service-specific prerequisites.
