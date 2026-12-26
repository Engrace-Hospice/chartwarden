# Production deployment automation

A push to `main` runs the shared release path and then deploys the same immutable images to the existing
VPS and, when configured, the secondary VPS. The two deploy jobs have separate SSH credentials,
environments, concurrency groups, and host data. The secondary job stays skipped until the repository
variable `SECONDARY_DEPLOY_ENABLED=true` is set after its host is ready. The secondary setup guide is
[`SECONDARY_DEPLOYMENT.md`](./SECONDARY_DEPLOYMENT.md). The server updates its local `.env.production`;
no operator edits `CHARTWARDEN_IMAGE` or `CHARTWARDEN_WEB_IMAGE` for a normal release.

Before enabling the workflow, configure the GitHub `production` Environment with required reviewers
and these secrets:

| Secret | Value |
| --- | --- |
| `DEPLOY_HOST` | VPS hostname or IP address |
| `DEPLOY_PORT` | SSH port (optional; defaults to `22`) |
| `DEPLOY_USER` | Restricted deploy account, normally `deploy` |
| `DEPLOY_SSH_PRIVATE_KEY` | Dedicated Ed25519 private key for that account |
| `DEPLOY_KNOWN_HOSTS` | Exact `known_hosts` line(s) for the VPS SSH host key |

The matching public key belongs in the deploy account's `~/.ssh/authorized_keys`. The account needs
access to the deploy directory (`/opt/chartwarden`; a legacy `/opt/wardenx` symlink may remain until the late cleanup, see `INFRA_RENAME_RUNBOOK.md`) and permission to run the narrowly required Docker Compose commands; do not
use a root SSH account or disable host-key checking.

The server must already have Docker Engine with the Compose plugin and Nginx (OpenSSL 3.5 or newer).
On a fresh host, bootstrap generates a mode-`0600` `.env.production` with independent secrets. It keeps
an existing env file unchanged. To automate the first-time app configuration (six HTTP vhosts, env
file and object-store config before the first release), copy this repository (or just
`deploy/production`) to the VPS and run:

```sh
sudo DEPLOY_DIR=/opt/chartwarden ./deploy/production/bootstrap-vps.sh
```

An install lives in `/opt/chartwarden`, which is the fallback of `deploy.yml` and `reseed-production.yml` (override with the repository variable
`DEPLOY_DIR`). `preflight.sh` (piped by the workflows before any upload, and run by `deploy.sh`) is read-only and refuses (exit 67) when the configured volumes, database or layout do not match the host (it accepts every intermediate state of the infra-rename windows); see
`INFRA_RENAME_RUNBOOK.md`, "Merge order". The env template already carries `CHARTWARDEN_SMOKE_APP_URL` / `_API_URL`, which bootstrap rewrites with the domains.

Set all six public hostnames when bootstrapping a new install:

```sh
sudo FRONTEND_DOMAIN=app2.example.com BACKEND_DOMAIN=api2.example.com STORAGE_DOMAIN=storage2.example.com \
  PORTAL_DOMAIN=portal2.example.com PLATFORM_DOMAIN=platform2.example.com \
  BILLING_PLATFORM_DOMAIN=billing2.example.com \
  DEPLOY_DIR=/opt/chartwarden ./deploy/production/bootstrap-vps.sh
```

The bootstrap keeps an existing `.env.production`, writes the six HTTP vhosts when Nginx is present,
and installs `object-store/` (the first `deploy.sh` starts SeaweedFS on `127.0.0.1:9000`, the storage
vhost's upstream). After DNS points all six hosts to the VPS, issue TLS with Certbot or the server's
normal reverse-proxy automation. Apply the edge TLS policy below after certificate issuance. The
application reaches SeaweedFS over the Compose network (`http://seaweedfs:8333`) and uses
`STORAGE_PUBLIC_ORIGIN` only for browser-facing presigned URLs. The public origin must resolve for
clients, but `/ready` does not depend on a host-network hairpin through Nginx/TLS.

The real, per-tenant-subdomain environment (`*.chartwarden.com`) has its own edge, env overlay and smoke probes:
see [`TENANT_EDGE.md`](./TENANT_EDGE.md).

### Nginx logging (PHI)

The stock `combined` access-log format records the full request URI, so patient search terms
(`?q=Smith`), cursors and S3 presigned signatures (`X-Amz-Signature`, `X-Amz-Credential`) would land in
`/var/log/nginx`. The repo's vhosts therefore name `chartwarden_phi_safe` (defined in
`nginx/chartwarden-log-format.conf`, installed to `/etc/nginx/conf.d/` by `bootstrap-vps.sh`), which logs
the normalised path (no query string), omits the Referer, and logs `:token` in place of the one dynamic
segment of the invitation and password-set link routes (`/invite/`, `/tenant-invite/`,
`/api/v1/invitations/`, `/api/v1/public/tenant-invitations/`, `/api/v1/public/signup-intents/`,
`/reset-password/`, `/api/auth/reset-password/`). The storage vhost has `access_log off`. The `web`
container installs the same file (`Dockerfile.web`) and logs to stdout with it, so `docker logs` for
`web` has the same shape; there a single-page-app route is logged as `/index.html` (the path after
`try_files`), which carries no link value. Each line ends with `tls=<protocol>/<cipher>` (the negotiated
TLS version and cipher, e.g. `tls=TLSv1.3/TLS_AES_256_GCM_SHA384`; connection properties, not request
content), so the log shows which TLS versions clients negotiate; the `web` container listens on plain HTTP
behind the edge and always logs `tls=-/-`. Changing the file on a host needs a re-install and a reload
(the container needs a rebuilt image):
`sudo install -m 0644 deploy/production/nginx/chartwarden-log-format.conf /etc/nginx/conf.d/ && sudo nginx -t && sudo systemctl reload nginx`.

Host requirements — the repo cannot enforce these, so check them once per host:

- `/etc/nginx/nginx.conf` must include `conf.d/*.conf` **before** `sites-enabled/*` (the Debian/Ubuntu
  default), and must not set a server-wide `access_log` with the `combined`/`main` format.
- `error_log` is a separate sink with a fixed format. On an upstream failure it echoes the request line, the
  upstream URL and the Referer (`request: "GET /x?q=..."`), whatever its level, so treat it as PHI-bearing:
  same retention and access controls as the application logs.
- Verify: `nginx -T | grep -n chartwarden_phi_safe`, then `curl -s "https://<host>/api/health?q=Smith" >/dev/null`
  and confirm the new `/var/log/nginx/chartwarden-*.access.log` line shows `/api/health` with no `?q=Smith`;
  for the web container, `docker logs <web>` shows lines of the same shape (`... rt=0.000 tls=-/-`) with no query string.

### TLS policy (CW-TX-01)

The documented edge policy (SECURITY_HARDENING §4.3) is one committed file, `nginx/chartwarden-tls.conf`, which
`bootstrap-vps.sh` installs to `/etc/nginx/snippets/`: **TLS 1.3 only** (TLS 1.2 and earlier are refused, an owner decision: a client that
speaks nothing newer than TLS 1.2, such as Android 9 and older, cannot connect; the three TLS 1.3 suites are fixed by OpenSSL, so the snippet sets no `ssl_ciphers`),
key exchange `X25519MLKEM768:X25519:prime256v1` (hybrid post-quantum plus classical fallback, **needs OpenSSL 3.5 or newer on the host**: see the host
check below), session tickets off. Two checks keep it honest: `bun run arch:tls-policy` (the file equals the documented list, every committed TLS server
includes it, committed redirects are `308` to https, both HSTS emitters carry at least a year plus `includeSubDomains`) and
`bun run test:tls-edge:live` (handshakes against a private nginx loaded with these exact files; CI job "TLS edge live").

What the repo cannot see is the **live** edge. certbot's `--nginx` writes `include /etc/letsencrypt/options-ssl-nginx.conf;`
into each vhost it touches, and that file (not ours) decides what the host negotiates.

**Host check before the snippet reaches an edge host (once per host, first).** The snippet's `ssl_ecdh_curve` line names a group
that only OpenSSL 3.5 or newer knows. Run `nginx -V 2>&1 | grep -i openssl` and read the `built with OpenSSL` version; nginx adds a
`running with OpenSSL` part only when the runtime library differs from the build, and then that one counts. `openssl version` is
informational. On an older nginx the unknown name fails `nginx -t` and nginx will not reload; the running master keeps serving until
its next restart, which then fails. This applies to step 1 below too: installing the new snippet on a host whose vhosts already
include it activates the line at the very next reload, including certbot's deploy hook. Nothing in a deploy does that: `deploy.yml`
and `deploy.sh` never touch the host's nginx, and only an operator running `bootstrap-vps.sh` (which installs the snippet, runs the
config test and puts the previous snippet back if it fails, then reloads) or copying the file by hand moves the snippet. On a host
below 3.5, upgrade nginx first and leave the old snippet in place. Rollback is removing the one `ssl_ecdh_curve` line, then
`nginx -t && systemctl reload nginx`. The list offers only `X25519MLKEM768`, `X25519` and `prime256v1`: a client that
supports only `secp384r1` or `secp521r1` can no longer connect, and neither can a TLS 1.2-only client, so check the clients that matter (monitoring, partner callers, mobile
builds) before the rollout.

**Going back to a TLS 1.2 floor** (if a vendor's client breaks; the TLS 1.3 only floor is an owner decision, so get the owner's go-ahead first unless the outage is live,
and record the change): in the live snippet, restore `ssl_protocols TLSv1.2 TLSv1.3;` and the four-suite `ssl_ciphers`, then test and reload.
Run it as one block as root (`sudo -i`); it keeps a copy first and puts the copy back if the edit, the test or the reload fails:

```bash
f=/etc/nginx/snippets/chartwarden-tls.conf
cp -p "$f" "$f.tls13" \
  && sed -i 's/^ssl_protocols TLSv1\.3;$/ssl_protocols TLSv1.2 TLSv1.3;\nssl_ciphers ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;/' "$f" \
  && grep -q '^ssl_protocols TLSv1\.2 TLSv1\.3;$' "$f" \
  && nginx -t \
  && systemctl reload nginx \
  && echo "TLS 1.2 FLOOR LIVE" \
  || { cp -p "$f.tls13" "$f"; echo "REVERT REFUSED, snippet put back"; }
```

Run on a private nginx (the repo's snippet, `nginx -s reload` in place of `systemctl reload nginx`) under a 4-worker request loop, it took under a tenth of a second with
no failed request, and a TLS 1.2-only client was refused before and served after. The host runbook's section 7.3 has the same block and a second revert that restores the vhosts from a saved copy.

The repo's snippet stays TLS 1.3 only, so a host reverted this way serves TLS 1.2 while the repo says TLS 1.3 only, and `arch:tls-policy` cannot see it: only a scan of the host shows which.
Once the revert is confirmed, delete the `chartwarden-tls.conf.tls13` copy the block leaves in `/etc/nginx/snippets/`. A change of the committed policy goes through SECURITY_HARDENING §4.3 and `arch:tls-policy`.

**Prerequisite: nginx must run with OpenSSL 3.5 or newer.** The Ubuntu 24.04 package is built with OpenSSL 3.0 and fails the check above.
Two ways to meet it: a distribution release that ships OpenSSL 3.5 (Ubuntu 26.04 LTS does), or an nginx built from the distribution's own
source package against a privately built OpenSSL 3.5.x that is linked statically and installed under its own prefix, leaving the system
OpenSSL, `apt` and ssh untouched: [`docs/runbooks/host-nginx-openssl-35.md`](../../docs/runbooks/host-nginx-openssl-35.md) (prechecks, build,
test, swap by nginx's binary upgrade, a rollback of the swap, patching duties). With the second way the operator, not `apt`, patches that OpenSSL
and that nginx. The runbook's rollback undoes the binary swap; the rollback above undoes only the policy line.

Operator steps, once per host:

1. Install the snippet only (do **not** re-run `bootstrap-vps.sh` on a live host, and never copy a repo vhost over the live
   one: certbot edited it in place): `sudo install -m 0644 deploy/production/nginx/chartwarden-tls.conf /etc/nginx/snippets/`.
2. In every live `server` that has `listen 443 ssl`, replace the line `include /etc/letsencrypt/options-ssl-nginx.conf;` with
   `include /etc/nginx/snippets/chartwarden-tls.conf;` (nginx rejects a second `ssl_protocols` in one block, so it is a
   replacement, not an addition). `ssl_dhparam` is no longer needed: no suite uses finite-field DH.
   `sudo nginx -t && sudo systemctl reload nginx`. Afterwards `grep -rn 'include .*options-ssl-nginx' /etc/nginx/` must print nothing (the snippet's own header comment names that file, so a bare grep for the file name always hits it): a
   later `certbot --nginx` run on a new vhost can write that include again, and a vhost made by hand follows certbot's policy until
   it is changed.
3. Scan the hostnames you operate, from your own workstation, and keep the output with the change record: for example
   `testssl.sh --protocols --server-defaults --headers https://app.chartwarden.cloud`. Expect TLS 1.3 offered and TLS 1.2, 1.1, 1.0 and SSLv3 not offered,
   and `Strict-Transport-Security` present. Nothing in CI scans a real host. A TLS 1.2 handshake must be refused:
   `openssl s_client -connect <host>:443 -servername <host> -tls1_2 </dev/null` prints a protocol error (no cipher, no certificate).
   For the hybrid group, from a client with OpenSSL 3.5 or newer, run `openssl s_client -connect <host>:443 -groups X25519MLKEM768
   -tls1_3 </dev/null` and expect `Negotiated TLS1.3 group: X25519MLKEM768`; with `-groups X25519` it must still connect.
4. Behind Pangolin (Traefik) the terminator is not nginx, so the snippet does not apply there. The equivalent Traefik TLS option is
   `minVersion: VersionTLS13` (Go fixes the TLS 1.3 suites, so no `cipherSuites` list applies). That key layout is from Traefik's documentation and is **not verified against the
   Pangolin version in production**: confirm it with the scan in step 3. The hybrid group is not set by this repo there either:
   Traefik terminates TLS with Go's `crypto/tls`, which per Go's release notes offers `X25519MLKEM768` by default from Go 1.24, so it
   depends on the Go version Traefik was built with (also unverified here). Run the `s_client` check above against the public
   hostname and keep the output with the change record.

The plain `listen 80` vhosts in this directory proxy behind a terminator and carry no redirect: the http-to-https redirect for
them is whatever certbot (`--redirect`) or Pangolin adds at the edge, also checked by the scan. The only redirects committed
here are the legacy-host `308`s in `nginx/chartwarden-legacy-redirects.conf`. HSTS comes from the application tier, not from
these vhosts: the SPA's nginx (`web-security-headers.conf`, `max-age=63072000; includeSubDomains`, no `preload` on purpose) and
the API (`security.ts`, `max-age=31536000; includeSubDomains; preload`). The storage vhost (`storage.chartwarden.cloud`, presigned
URLs) emits no HSTS, and `includeSubDomains` on the `app.` host does not cover that sibling name; adding the header there is a hand
edit of the live vhost and an open item in the register row CW-TX-01.

The workflow uploads `deploy.sh`, `smoke.sh` and `compose.yml` for every release, pulls the SHA-pinned
images, renders the object store's scoped identities, runs strict schema-only migrations and runtime-role
provisioning, recreates `api`, `worker` and `web`, then runs `smoke.sh`. If any step fails, it restores
the previous image references and recreates those services. Database migrations are forward-only and
are not rolled back.

The web image contains three static SPAs: the staff app at `/`, the patient/family portal at `/portal/`,
and Platform Ops in a separate document root selected by the exact hostnames in the repository variable
`PLATFORM_CONSOLE_HOSTS` (comma-separated; defaults to the existing `platform112026.chartwarden.cloud`).
The portal may also have its own host; `chartwarden-portal.conf` redirects `/` to `/portal/` and proxies
same-origin API calls. Billing administration (M23 and M35) is a set of Platform Ops screens in the
same SPA, not a separate frontend. A billing hostname is an alias to that console and must also be in
`PLATFORM_CONSOLE_HOSTS`. For the two-server setup, include `platform112026.chartwarden.cloud`,
`platform122026.chartwarden.cloud`, `billing122026.chartwarden.cloud`, and
`billing-platform.chartwarden.cloud` in that variable before a release. The new host's bootstrap writes
the matching Nginx vhost. `SECONDARY_STORAGE_ORIGIN` adds the old server's public object-store origin to
the shared image CSP; leave it unset only when both installs use the same public storage hostname. On an older host
that did not run bootstrap, point `platform112026.chartwarden.cloud` to the VPS, install the
shared proxy snippet the vhost includes (`sudo install -m 0644 deploy/production/nginx/chartwarden-platform-proxy.conf
/etc/nginx/snippets/`) and the limit zones the BAA location names (`sudo install -m 0644
deploy/production/nginx/chartwarden-platform-limits.conf /etc/nginx/conf.d/`); a new host gets both from `bootstrap-vps.sh`.
Then copy `nginx/chartwarden-platform.conf` to
`/etc/nginx/sites-available/`, symlink it into `sites-enabled/`, then run `nginx -t` before reloading. Issue a certificate with `certbot --nginx -d
platform112026.chartwarden.cloud`. Preserve the existing entries in the VPS `.env.production` and add
`https://platform112026.chartwarden.cloud` to `TRUSTED_ORIGINS`; recreate only `api` so CORS and Better
Auth load the added origin. The vhost proxies the same-origin `/api/` and `/webhooks/` routes; both API
locations `include` the shared proxy snippet. Only the signed-BAA upload
(`/api/v1/platform/tenants/<slug>/baa-document`) gets a 16m body cap (plus a 30s body and 90s upstream read
timeout) and, because nginx buffers that body before the API's guards run, a per-address request limit (6 a minute,
burst 3) and connection limit (2), refused with 429; every other route keeps nginx's 1 MiB default. The snippet
also REPLACES `X-Forwarded-Host` with `$host`, as `chartwarden-tenant.conf` does: the API trusts it from this peer.
Not done here: restricting who can reach the platform hostname at all (an IP allowlist or mTLS) is an operator
decision, and a slow sender is bounded in how many connections it holds open, not in total time. If a TLS terminator
fronts the host, restore the real client address (`set_real_ip_from` / `real_ip_header`) or one limit bucket serves everyone.

Updating a live host: **do not re-run `bootstrap-vps.sh` on a live host.** certbot edits the installed vhost
in place (it adds the `listen 443 ssl` block and the certificate paths), so **never copy
`chartwarden-platform.conf` over the live file** either. Instead:

1. Install the snippet and the limit zones first; the vhost's `include` and its `limit_req` / `limit_conn` need
   them to exist before the hand-edit (`nginx -t` fails on an unknown zone):
   `sudo install -m 0644 deploy/production/nginx/chartwarden-platform-proxy.conf /etc/nginx/snippets/`
   `sudo install -m 0644 deploy/production/nginx/chartwarden-platform-limits.conf /etc/nginx/conf.d/`
2. Edit the live vhost by hand: add or update the `location ~ ^/api/v1/platform/tenants/[^/]+/baa-document$`
   block (above the `/api/` block, in every `server` that proxies the API) to match the repo copy, limit
   directives included, make the `/api/` location `include /etc/nginx/snippets/chartwarden-platform-proxy.conf;`, and add
   `proxy_set_header X-Forwarded-Host $host;` to the `/` location.
3. `sudo nginx -t && sudo systemctl reload nginx`

## DocLens worker and the scoped object-store account (GAP-138 / GAP-139)

`compose.yml` runs two more services alongside `api`/`worker`/`web`:

- **`docling-worker`** — DocLens OCR + layout, CPU-only, models baked into the image, reachable only on the compose
  network with the `DOCLING_WORKER_TOKEN` bearer. The release builds, scans (fixable HIGH/CRITICAL fail the release; unfixed ones are ignored), signs and
  attests `ghcr.io/<owner>/chartwarden-docling-worker:sha-<commit>` and passes it to `deploy.sh` as an optional third
  argument; `deploy.sh` verifies it like the other images and writes the digest-pinned `CHARTWARDEN_DOCLING_IMAGE`.
  `api`/`worker` deliberately do not `depends_on` it: a down worker makes DocLens answer 503, nothing else.
- **`seaweedfs`** — the object store (ADR-0050 D6, amendment 2026-11-05): all-in-one `weed server -s3`. Only the S3
  gateway (8333) listens on the compose network; master, volume and filer are bound to the container's loopback, so
  no other container can reach the filer's unauthenticated API. `127.0.0.1:9000` (the storage vhost's upstream) maps
  to it. Health: `GET /healthz`.
- **`object-store-provision`** — a no-network one-shot that renders SeaweedFS's identities (`s3.json`, in the
  `seaweedfs-config` volume) with `scripts/storage/seaweedfs-identities.ts`: the admin (`SEAWEEDFS_ADMIN_ACCESS_KEY` /
  `SEAWEEDFS_ADMIN_SECRET_KEY`, operators and the one-time migration only), the app key the api/worker use (`SEAWEEDFS_APP_ACCESS_KEY`
  / `SEAWEEDFS_APP_SECRET_KEY`, bound to `object-store/app-policy.json`: object and bucket operations on `tenant-*` and
  `chartwarden-*`, lifecycle on `tenant-*`, no bucket delete and no versioning or policy change), and read-only keys
  (`object-store/reader-policy.json`) for the backup and the second copy when they are configured. The admin is not an
  application credential.
- **`fluent-bit`** — forwards SeaweedFS's audit log to the api (see below).

- **`clamav`** (M36 message attachments) — clamd over TCP on the compose network only (no published port), config from
  `deploy/clamav/clamd.conf` (shipped to `<deploy dir>/clamav/` by `deploy.yml`): alerts on encrypted archives/documents
  and over-limit files, `StreamMaxLength` 26M (>= the 25 MB upload cap), signature DB in the `clamav-data` volume,
  refreshed in-container by freshclam. api/worker run `MESSAGING_ATTACHMENT_SCANNER=clamd` against `clamav:3310` and do
  not `depends_on` it: a down scanner leaves attachments `pending` (nothing is delivered). Alert on `pending`
  attachments older than a few minutes or repeated `deferred` scans; check the scanner with `docker compose exec clamav
  sh -c 'echo PING | nc 127.0.0.1 3310'` (expects `PONG`). `deploy.sh` brings it up without recreating it (compose
  recreates it only when its image or service config changes). clamd's protocol is unauthenticated, so the sidecar sits
  on a dedicated `scan` network that only `clamav`, `api` and `worker` join (postgres, seaweedfs, docling and the rest
  cannot reach it), and it is capped (`mem_limit: 4g`, `cpus: 2`) so a scan flood or a bad signature reload cannot
  starve the host. The candidate `deploy/clamav/Dockerfile` uses the official Cisco-Talos ClamAV 1.5.5 Alpine image as
  a digest-pinned base because the trusted Wolfi repository still offers vulnerable 1.5.2 packages. This upstream
  manifest currently supports linux/amd64 only; ARM development hosts require emulation. The ChartWarden
  wrapper remains `ghcr.io/engrace-hospice/chartwarden-clamav`, published by `clamav-image.yml` (manual, `main` only:
  builds, smoke-tests EICAR
  detection, scans, signs and SBOM-attests it). To move to a newer build: run that workflow, verify its digest with
  `cosign verify` / `verify-attestation` as for the Postgres image (identity
  `.../workflows/clamav-image.yml@refs/heads/main`), pin it in `compose.yml`, and deploy. The swap is stateless: the
  signature DB stays in `clamav-data`; the official entrypoint re-chowns it to its `clamav` runtime user. This changes
  the image base supplier from Wolfi to Cisco-Talos's official Alpine image, and limits the current upstream tag to
  linux/amd64. Both changes require maintainer review before the
  production image pin is advanced. The production compose pin below remains the currently published image until the
  manual GHCR publication and digest verification are completed.
  Follow-up: alert on a stale signature database (for example `docker compose exec clamav clamscan --version`
  reporting a database older than 2 days, or freshclam errors in the log).
- **Attachment upload size (defence in depth).** The presigned PUT signs `content-length` for exactly the declared
  `byteSize`, so the store refuses any other length and the quota (which counts `byteSize`) is real; `complete` also compares
  the stored size and destroys a mismatching object at once. The independent backstop is on the storage origin:
  `client_max_body_size` in `nginx/chartwarden-storage.conf` (100m today, sized for the largest M22 upload, so it is a ceiling
  not a per-file limit) and, if you want a hard per-tenant cap, a SeaweedFS bucket quota on `tenant-*` buckets
  (`docker compose exec seaweedfs sh -c 'echo "s3.bucket.quota -name=tenant-<orgId> -op=set -sizeMB=<n>" | weed shell'`).
  Browsers set `Content-Length` themselves and ignore it in the
  returned `headers` map, which is expected.
- **Attachment retention.** `MESSAGING_ATTACHMENT_RETENTION_DAYS` (default 7) is how long the object of a quarantined file, or of
  a file on a deleted message, is kept before the reaper destroys it (the row stays for audit; it stops counting toward the
  quota only once the object is destroyed, not when the message is deleted). It runs on the `DATABASE_DESTRUCTION_URL` credential like the orphan reaper.
- **`tenant-buckets`** — idempotent one-shot (`scripts/backfill-tenant-buckets.ts`) that creates `tenant-<orgId>` for every
  org lacking it; `deploy.sh` runs it each deploy (a failure only warns: the attachment upload path also creates a missing
  bucket on demand, and answers a typed 503 naming the bucket if it cannot).
- `DATABASE_DESTRUCTION_URL` (already set on api/worker) is required by attachments: the tenant eraser and the orphan
  reaper delete `message_attachment` rows, which `chartwarden_app` cannot. Without it the reaper is disabled (logged at boot)
  and a messaging erase refuses loudly. Its password, `CHARTWARDEN_DESTRUCTION_PASSWORD`, is required by `compose.yml`
  (already true before attachments); `deploy.sh` generates one into `.env.production` when the file predates it and never
  overwrites a value an operator set.

SeaweedFS writes an **audit record per S3 call** over the Fluent forward protocol (`object-store/audit.json`; its
timeouts are Go nanoseconds, so `3000000000` is 3 s); `fluent-bit` posts each batch as JSON to the api's
`/api/v1/webhooks/object-store/access-log` with the bearer `OBJECT_STORE_AUDIT_WEBHOOK_TOKEN`
(`object-store/fluent-bit.yaml`, `AUDIT_SINK_PATH` in `compose.yml`). The former `/api/v1/webhooks/minio/access-log` path
is gone (404). The api keeps successful object GETs on `tenant-*` buckets and records them as `signed_url_consumed` in
`document_access_log`, attributed to the principal the signed URL was issued to (best effort; unattributable fetches are
dropped). SeaweedFS logs asynchronously: a down `fluent-bit` loses audit records but never blocks an S3 request. The parser
also reads MinIO's and RustFS's record shapes. Because the new api answers 404 on the old path (and a sender still posting
there drops every record after `retry_limit`), `deploy.sh` no longer treats `fluent-bit` as best-effort: before it applies
any migration it recreates `fluent-bit`, then reads the RUNNING container's `AUDIT_SINK_PATH` and requires the canonical path.
If `fluent-bit` does not start, or is not on that path, the deploy fails there (exit 1) with the previous release untouched.

`deploy.sh` generates `DOCLING_WORKER_TOKEN` and any missing object-store credential (below) into `.env.production`
the first time it runs (existing values are never touched, and this happens before the rollback backup is taken).
To rotate the object store's app secret, set `SEAWEEDFS_APP_SECRET_KEY` to the new value and deploy:
`object-store-provision` rewrites `s3.json` and `deploy.sh` recreates `seaweedfs` (it reads its identities at start only; a
few seconds of storage downtime).

## Valkey password (the queue store)

Valkey holds the BullMQ queues, the rate-limit counters, step-up state, realtime fan-out and the FHIR replay guard, so it
requires a password and only its clients can reach it.

**Before the first deploy that carries this change**, add one line to `<deploy dir>/.env.production`:

``` bash
echo "VALKEY_PASSWORD=$(openssl rand -hex 32)" >> .env.production    # letters and digits only, at least 32 characters
```

(`bootstrap-vps.sh` renders it on a fresh host from `.env.production.example`.) `compose.yml` reads it three ways: the
Valkey service's `--requirepass` and its healthcheck (`REDISCLI_AUTH`), and the `REDIS_URL` it builds for `api`, `worker`,
`hl7-listener` and `seed-runner` (`redis://:<password>@valkey:6379`; the backend parses it for every queue, cache and
pub/sub client). The value goes into a URL unencoded, which is why `preflight.sh` accepts only letters and digits.

- **Missing or malformed**: `preflight.sh` (which `deploy.sh` runs, and the workflows run over SSH before uploading anything)
  exits 67 with `VALKEY_PASSWORD is not set ...`, names the variable and how to make a value, never prints it, and changes
  nothing. In production the backend also refuses to boot on a `REDIS_URL` that carries no password.
- **Network**: Valkey now sits on its own internal `queue` network, joined only by `api`, `worker`, `hl7-listener` and
  `seed-api`. `docling-worker` (it parses untrusted files) and everything else are no longer on a network with it;
  `arch:compose-policy` enforces this.
- **Order**: `deploy.sh` brings Valkey up (`up -d --no-deps --wait valkey`) just before it swaps api/worker, so the first
  deploy recreates it with the password (a few seconds of queue downtime; the AOF volume keeps the data, BullMQ reconnects)
  and later deploys leave it alone. The old release's containers cannot reach it between those two commands. The
  `hl7-listener` profile is off by default and `deploy.sh` never starts it. A listener that is already running is not touched
  either (`deploy.sh` warns): recreate it by hand after the deploy, and only then. Check first with
  `docker ps -q --filter label=com.docker.compose.service=hl7-listener`; when that prints nothing, no listener runs and
  `up` must not be run, because it would start a new service rather than recreate one.
- **Rollback**: `restore_previous_release` and a manual rollback with the current `compose.yml` (above) keep the password and
  work. Do not roll back to an OLD `compose.yml`: its api/worker carry no password, so against a password-protected Valkey
  `/ready` fails (NOAUTH) until Valkey is recreated from that old file, which drops the password.
- **Residual**: the password is visible to anyone who can run `docker inspect` on the host or read the Valkey process
  arguments (the image only drops privileges when the command starts with `valkey-server`, so it cannot be moved to a
  config file without a custom entrypoint). The dev `docker-compose.yml` (`redis`) is unchanged and has no password.

## Object store: the environment contract (SeaweedFS primary)

Production's object store is **SeaweedFS**. Which variable names mean what:

| Names | Meaning | Who reads them |
| --- | --- | --- |
| `OBJECT_STORE_ENDPOINT`, `OBJECT_STORE_PUBLIC_ENDPOINT`, `OBJECT_STORE_ACCESS_KEY`, `OBJECT_STORE_SECRET_KEY`, `OBJECT_STORE_REGION`, `OBJECT_STORE_AUDIT_WEBHOOK_TOKEN` | **The application contract**, vendor-neutral. The backend reads these names and no others. | api, worker, `tenant-buckets` and `hl7-listener` (the public endpoint where presigned URLs are made); the audit token is the api's, and Fluent Bit presents it |
| `SEAWEEDFS_ADMIN_ACCESS_KEY` / `_SECRET_KEY`, `SEAWEEDFS_APP_ACCESS_KEY` / `_SECRET_KEY` | **Production provisioning credentials**: what `object-store-provision` renders into `s3.json`. The app pair is also what compose hands the application as `OBJECT_STORE_ACCESS_KEY` / `_SECRET_KEY`; the admin pair is for operators. | `.env.production`, `object-store-provision` |
| `BACKUP_SOURCE_OBJECT_STORE_ACCESS_KEY` and the secret file `secrets/backup_source_object_store_secret_key` (`BACKUP_SOURCE_OBJECT_STORE_URL`, `_SECRET_KEY_FILE` inside the sidecar) | **The backup's read-only source key** on SeaweedFS (`compose.backup.yml`). Its presence in `.env.production` is what makes `deploy.sh` add the backup overlay. | `compose.backup.yml`, `deploy.sh`, `preflight.sh`, `cw-backup.sh` |
| `RESTORE_OBJECT_STORE_URL`, `_ENDPOINT`, `_ACCESS_KEY`, `_SECRET_KEY`, `_PORT`, `_IMAGE` | **The restore target**: the object store a restore or a drill writes into. Today `backup/restore.sh` and the drills (`m36:restore-drill`, `backup:coordinated-drill`) start a throwaway MinIO container for it (the drill has not moved to SeaweedFS yet; ADR-0050 amendment), so `RESTORE_OBJECT_STORE_IMAGE` defaults to a MinIO image pinned by digest and the drill's own `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` log in to that container. | `backup/restore.sh`, `backup/cw-backup.sh`, `scripts/backup/*` |

**RustFS** is the local and CI object store (`docker-compose.yml`, the CI jobs: both use the `OBJECT_STORE_*` names) and the
separate-host second copy (`compose.object-copy.yml`, `replica/`); it is never production's primary.

### Retired: the MinIO rollback window

The compatibility release that kept a rollback path to a pre-SeaweedFS release is over. There is no `minio` service, no
`legacy-minio` profile, no `minio-data` volume, no `object-store-migrate` one-shot and no `MINIO_*` variable in
`compose.yml`; the backend ignores `MINIO_ENDPOINT`, `MINIO_PUBLIC_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`,
`MINIO_REGION` and `MINIO_ACCESS_LOG_WEBHOOK_TOKEN`; and `deploy.sh` neither reconciles `MINIO_ROOT_USER`,
`MINIO_ROOT_PASSWORD`, `MINIO_APP_ACCESS_KEY`, `MINIO_APP_SECRET_KEY`, `MINIO_ACCESS_LOG_WEBHOOK_TOKEN` with their
canonical counterparts nor refuses a mismatch (the old exit 78 is gone). A host whose `.env.production` still has those
lines keeps deploying: they are simply unused. Do not redeploy a pre-SeaweedFS commit; its `compose.yml` brings back a
MinIO with stale data.

### What `deploy.sh` does with these names (and never rotates a credential)

- **The five canonical names** (`SEAWEEDFS_ADMIN_ACCESS_KEY`, `SEAWEEDFS_ADMIN_SECRET_KEY`, `SEAWEEDFS_APP_ACCESS_KEY`,
  `SEAWEEDFS_APP_SECRET_KEY`, `OBJECT_STORE_AUDIT_WEBHOOK_TOKEN`): any that is missing is generated once (the two access
  keys are the account names `chartwarden-seaweedfs-admin` and `chartwarden-app`; the rest are random) before the rollback
  backup is taken. An existing value is never changed, and no value is ever printed (the log names variables only).
- **The backup overlay's names** were `BACKUP_SOURCE_MINIO_ACCESS_KEY` and `secrets/backup_source_minio_secret_key`. A live
  host still holds those, so one additive step runs before anything is started or backed up: if
  `secrets/backup_source_object_store_secret_key` is missing and the old file exists, it is copied (`cp -p`: same mode and
  owner); if `BACKUP_SOURCE_OBJECT_STORE_ACCESS_KEY` is unset or empty and the old variable has a value, the new variable is
  appended with that exact value. An existing new value or file is never changed, the old ones stay where they are, and a
  host that still has only the old names never fails the deploy merely for having them (a copy that fails, because the
  deploy user cannot read the old file, does stop it, overlay or not). When the backup overlay is configured (`compose.backup.yml`
  present and either variable set) the new secret file must exist once that step ends, otherwise the deploy stops before
  this step changes `.env.production` and says so (steps that ran earlier in the deploy may already have appended the
  object-store and DOCLING names). On the documented layout two things usually hold at once, so expect to do both: the
  deploy user cannot read the old file (mode 0400, owner 999, and `deploy` is not root), so copy it by hand as root, same
  mode and owner; and the deploy user cannot enter `secrets/` (mode 0700, owner 999), where a hand copy alone never
  clears the stop because the file cannot be seen, so give the deploy user search permission (`sudo setfacl -m u:deploy:x
  secrets`, which needs the `acl` package; without it `sudo chmod o+x secrets` does the same but opens search to every
  local user; names become visible, contents stay protected by each file's own mode). Then re-run.
  `preflight.sh`, which the workflows run before `deploy.sh`, treats either name as enabling the backup-image digest check.
- **After the first deploy of this release**, the operator may delete from the host what nothing reads any more: the
  `MINIO_*` lines in `.env.production`, `BACKUP_SOURCE_MINIO_ACCESS_KEY`, `secrets/backup_source_minio_secret_key`, the
  `.object-store-cutover` marker file, and (see below) the `<prefix>_minio-data` volume. None of them is needed, and leaving
  them changes nothing.
- **The backup sidecar's image** is digest-pinned in `CHARTWARDEN_BACKUP_IMAGE` and `deploy.sh` does not recreate `backup`,
  so the pinned image's `cw-backup.sh` may still read the OLD names (`BACKUP_SOURCE_MINIO_*`, `RESTORE_MINIO_*`) for a while.
  For one release the repo therefore bridges both spellings, in blocks marked `TEMPORARY ALIAS: delete when
  CHARTWARDEN_BACKUP_IMAGE is repinned to an image built from this commit`: `compose.backup.yml` also sets
  `BACKUP_SOURCE_MINIO_URL`, `_ACCESS_KEY` and `_SECRET_KEY_FILE` (the same values and the same secret mount), and
  `restore.sh` hands the `restore-objects` container both `RESTORE_OBJECT_STORE_*` and `RESTORE_MINIO_*` (and writes both
  into `restore.env`), and accepts `RESTORE_MINIO_IMAGE` / `RESTORE_MINIO_PORT` as fallbacks for the renamed image and port
  variables (the new names win), so a recreated sidecar and a DR restore work on the old pinned image. **Order:** publish
  the backup image from a commit that contains this change (`backup-image.yml`, manual), repin `CHARTWARDEN_BACKUP_IMAGE` to
  its digest, recreate `backup` / `postgres` and confirm a snapshot, THEN delete the alias blocks from `compose.backup.yml`
  and `restore.sh` in a later change. Deleting them first would make a sidecar on the old image die on
  `BACKUP_SOURCE_MINIO_ACCESS_KEY is not set`, and a restore with it restore the database and then fail in
  `restore-objects`. `restore.sh` keeps refusing a plain backup-source secret in either spelling.

## Object store: encryption at rest (operator, once; CW-AC-05)

Documents are stored in the clear until the operator turns on SSE-S3: `SEAWEEDFS_SSE_KEK` (64 hex characters, from
`openssl rand -hex 32`, escrowed offline; handed to SeaweedFS as `WEED_S3_SSE_KEK`) and then `OBJECT_STORE_REQUIRE_SSE=1`
(the api, worker, hl7-listener and `tenant-buckets`: every write names SSE and fails when the store does not confirm it,
every tenant bucket gets an encryption default). Neither is generated by `deploy.sh`, and `preflight.sh` refuses the flag
without a well-formed key. `OBJECT_COPY_TARGET_REQUIRE_SSE=1` does the same for the second copy, whose host needs
`RUSTFS_KMS_MASTER_KEY` (`replica/compose.yml`). Objects written before are re-encrypted with
`scripts/storage/reencrypt-objects.ts` (dry run by default, resumable, checksum-verified, never deletes). The whole sequence,
the purge of the plaintext versions and the volume vacuum are in
[`docs/runbooks/object-store-sse-cutover.md`](../../docs/runbooks/object-store-sse-cutover.md).

## Object store: removing the retired MinIO data (operator, once)

The one-time MinIO -> SeaweedFS cutover has run and its machinery is gone from `deploy.sh`. A host that went through it
still has the `<prefix>_minio-data` volume: the pre-cutover copy of every object, **in plaintext, outside the backups, and
no longer visible to the stack** (nothing mounts it; `compose.yml` does not declare it). Dispose of it:

1. Confirm a backup snapshot of the SeaweedFS store has succeeded, and that the access-log, upload and download paths work.
2. `docker volume rm <prefix>_minio-data`. **This is irreversible** and ends any way back to a pre-SeaweedFS release.

The deadline for step 2 is the owner's decision; this document sets none. Until it is done, `preflight.sh` prints a WARNING on
every deploy that names the volume. `preflight.sh` also **refuses** (exit 67) a host that has a `*_minio-data` volume and no
`*_seaweedfs-data` volume: the cutover is no longer automated, so a deploy there would start an EMPTY object store and every
document would look lost. Such a host must be migrated by hand (`scripts/object-store-copy.ts`, which keeps each object's
SHA-256) before it is deployed. `volumes-copy.sh` does not copy the retired volume.

Always include `-f compose.backup.yml` when re-running `object-store-provision` by hand on a host with backups configured,
or the backup sidecar's reader is dropped at SeaweedFS's next restart.

## Object store: second copy (`compose.object-copy.yml`, `replica/`)

**Not enabled in production yet** (compliance/controls.yaml): the replica host is covered by a BAA (CW-BA-01; record
its provider there). Before starting `object-copy`, confirm disk encryption on both hosts (CW-AC-05) and make a D12
shred reach the copy (CW-DS-01).

A RustFS on ANOTHER host holds a second copy of every `tenant-*` / `chartwarden-*` object, synced by `object-copy`
(`scripts/object-store-copy.ts --every`, default hourly). It is a SYNC, not an archive: an erasure on the primary
reaches the copy on the next run, so the off-site Object Lock backup stays the archive. Deletions are guarded: a bucket
whose source is empty, or a run deleting more than max(10, 10%) of a bucket, is refused and paged (a primary
re-provisioned empty after a loss cannot wipe the copy); name a bucket in `ALLOW_MASS_DELETE` to let one through.

On the replica host (`deploy/production/replica/`):

```sh
# .env (0600): RUSTFS_ROOT_USER, RUSTFS_ROOT_PASSWORD, COPY_TARGET_ACCESS_KEY, COPY_TARGET_SECRET_KEY
chmod 0644 copy-target-policy.json             # the rc image runs as uid 100
docker compose up -d rustfs && docker compose run --rm rustfs-provision
```

Front RustFS (`127.0.0.1:9000`) with host Nginx + TLS and allow only the primary's address in the firewall: the copy
carries PHI between hosts, and the job refuses a plain `http://` target.

On the primary, set in `.env.production`: `OBJECT_COPY_SOURCE_ACCESS_KEY` / `OBJECT_COPY_SOURCE_SECRET_KEY` (new values: the
read-only SeaweedFS key, created by `object-store-provision` on the next deploy), `OBJECT_COPY_TARGET_ENDPOINT`
(`https://...`), `OBJECT_COPY_TARGET_ACCESS_KEY` / `OBJECT_COPY_TARGET_SECRET_KEY` (the replica's copy key), optionally
`OBJECT_COPY_INTERVAL_S`; `OPS_ALERT_WEBHOOK_URL` must be https. Deploy, then:

```sh
docker compose --env-file .env.production -f compose.yml -f compose.object-copy.yml up -d object-copy
docker compose --env-file .env.production -f compose.yml -f compose.object-copy.yml logs -f object-copy  # one JSON summary per run
```

Each failed run posts `object_copy.failed` to `OPS_ALERT_WEBHOOK_URL` (counts and bucket/key ids, never content); the
container turns unhealthy when no run has been clean for three intervals. Restore from the copy into a primary with
`--restore` (never deletes, except the objects a destruction-tombstone list names and only with `--apply-tombstones`, at most
100 per run: export it first with `scripts/storage/object-tombstones.ts` and pass `--tombstones <file>`,
`docs/runbooks/object-destruction-copies.md`): run
`scripts/object-store-copy.ts --restore` with `SOURCE_S3_*` = the replica and
`TARGET_S3_*` = the primary's admin, then the `tenant-buckets` backfill (the copy carries objects, not bucket
versioning or expiry rules). Stop `object-copy` first and keep it stopped until the restore and the per-bucket object
counts check out (a nearly restored primary can sit under the sync's mass-delete guard, which would then delete the
rest from the copy), and re-run any D12 erasure made since the snapshot (`docs/architecture/CHARTWARDEN_DR_BCP_v0.1.md` §6.3).

## Backups and restore (`compose.backup.yml`, `backup/`, #857)

Coordinated, encrypted, off-site backups of Postgres (pgBackRest, WAL archiving / PITR) and every object-store bucket
(versioned SSE-C mirror to an object-locked bucket), tied together by a per-snapshot marker (DB LSN + object
manifest with sha256). Design, variables, key management and RPO/RTO: `docs/architecture/CHARTWARDEN_DR_BCP_v0.1.md`
§4.8; operating loop and alerts: `CHARTWARDEN_OPS_RUNBOOK_v0.1.md` §5.7. `deploy.yml` ships `compose.backup.yml` and
the source/drill kit in `backup/` with every release. After a successful manual `main` publication by
`.github/workflows/backup-image.yml`, production will pull that scanned, signed image, so a fresh host will not need
GitHub or the Go module proxies to rebuild it. The workflow definition alone is not evidence that publication ran.
Nothing runs until it is enabled once:

```sh
cd /opt/chartwarden    # after setting the BACKUP_* ids in .env.production and the files in ./secrets/ (DR/BCP §4.8.4)
install -d -m 0700 -o 999 -g 999 secrets   # one file per secret, mode 0400, owner 999 (the image's postgres user)
dc() { docker compose --env-file .env.production -f compose.yml -f compose.backup.yml "$@"; }
dc pull postgres backup                # the same digest-pinned chartwarden-backup image serves both roles
dc run --rm object-store-provision     # adds the backup's read-only SeaweedFS key (reader-policy.json)
docker compose --env-file .env.production -f compose.yml up -d --no-deps --force-recreate --wait seaweedfs  # reload identities
dc up -d postgres backup               # recreates postgres once (same volume) with archive_mode=on
dc logs -f backup                      # the first snapshot takes a full base backup
```

Set `CHARTWARDEN_BACKUP_IMAGE` to the exact `tag@sha256:digest` printed by a successful manual
`backup-image.yml` run on `main`. Before changing it, verify both the signature and SBOM attestation against
`https://github.com/Engrace-Hospice/chartwarden/.github/workflows/backup-image.yml@refs/heads/main`, using the
same `cosign verify` / `verify-attestation` form as the Postgres-image runbook below. Keep that output in the
change record. Never replace it with a tag-only reference. The weekly workflow rebuilds and scans the source-pinned
toolchain without publishing or moving the production pin.

**Owner steps, once per new digest** (the repository holds no digest of its own; `.env.production.example` keeps a placeholder):

1. Run `Backup image build, scan and publish` from `main` (Actions → Run workflow, or `gh workflow run backup-image.yml --ref main`).
   Only a manual `main` run publishes; the job fails closed on any HIGH/CRITICAL finding before the push, then signs and
   attests the pushed digest and verifies both.
2. Copy the `CHARTWARDEN_BACKUP_IMAGE=...@sha256:...` line from the run's job summary into the host's `.env.production`
   (replacing the value, never adding a second line), after the `cosign verify` / `verify-attestation` above.
3. `dc pull postgres backup`, then `dc up -d postgres backup` (recreates `postgres` once) and confirm a snapshot, and keep the
   summary line and the cosign output as the change record.

`deploy.sh` re-checks the signature on every deploy while the overlay is configured (a reader key in `.env.production` and
`compose.backup.yml` beside it): `cosign verify` of the pinned reference against the fixed identity above (the OIDC issuer
follows `CHARTWARDEN_COSIGN_ISSUER`, as for the app images), the verified digest must equal the pinned one, nothing is
pulled or rewritten. A missing `cosign`, an unsigned or foreign-signed image or an empty or malformed value stops the
deploy before anything is pulled and restores the previous release. Neither `CHARTWARDEN_COSIGN_IDENTITY` nor
`CHARTWARDEN_DEPLOY_ALLOW_UNVERIFIED` reaches this check. `preflight.sh` checks the shape too
(`ghcr.io/engrace-hospice/chartwarden-backup:18-tools-sha-*@sha256:<64 hex>`).

**Rollout order.** `main` deploys on merge. The host's `.env.production` must already hold the signed, digest-pinned value
(steps 1-3 above) and `cosign` must be installed on the host before the change that adds this check reaches `main`.
Otherwise that deploy stops at signature verification, leaves the running containers alone, and every later deploy stops
the same way until the pin is fixed. The same stop applies while Sigstore or GHCR cannot be reached from the host, and no
opt-out exists for this image.

**DR rebuild on a fresh host.** With the digest recorded, `dc pull postgres backup` needs only `ghcr.io` (the package is
private: `docker login ghcr.io` with a read-only package credential the owner issues; record its holder and rotation in
the secret inventory, OPS runbook §8.1) plus the public Sigstore endpoints
`cosign verify` uses; it no longer needs cgr.dev, github.com or the Go module proxy to build the image. That covers the
backup image only. The rest of the stack still pulls `valkey`, `seaweedfs` and `fluent-bit` from Docker Hub, and
`restore.sh`'s object-store stand-in (`RESTORE_OBJECT_STORE_IMAGE`) from cgr.dev, so a DR host with only GHCR reachable is
not yet proven.

**Interim copy in the DR kit (until a DR host has pulled from GHCR once).** Keep a tarball of the image the host runs, so a
restore does not depend on the registry being up. The image holds code only (no `.env`, no secrets, no data). None exists
yet, the DR kit has no recorded location or holder (the owner names both), and the `docker load` side is not rehearsed on a
second host: the owner proves it once, in a restore drill.

```sh
cd /opt/chartwarden
img=$(sed -n 's/^CHARTWARDEN_BACKUP_IMAGE=//p' .env.production | tail -n 1)
cosign verify "$img" --certificate-identity https://github.com/Engrace-Hospice/chartwarden/.github/workflows/backup-image.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com > chartwarden-backup.cosign.json || exit 1   # nothing is saved from an unverified image
id=$(docker image inspect --format '{{.Id}}' "$img")        # the image ID: what a load must reproduce
docker tag "$img" "chartwarden-backup:dr-${id#sha256:}"      # a tag survives save/load; a tag@digest reference may not
docker save -o chartwarden-backup.tar "chartwarden-backup:dr-${id#sha256:}"
printf '%s\n' "$id" > chartwarden-backup.imageid
sha256sum chartwarden-backup.tar > chartwarden-backup.tar.sha256
# Store the four files with the DR kit, off the production host. Repeat when CHARTWARDEN_BACKUP_IMAGE changes.
```

Also put the image ID and the tar's SHA-256 in the change record for that digest, not only beside the tarball, so they have
a second home. On the DR host, when GHCR is unreachable: `sha256sum -c chartwarden-backup.tar.sha256`, `docker load -i
chartwarden-backup.tar`, check `docker image inspect --format '{{.Id}}' chartwarden-backup:dr-<id>` equals the stored
`.imageid` and the change record, then `BACKUP_IMAGE=chartwarden-backup:dr-<id> ./backup/restore.sh latest`. This is a
stopgap for restore only: a host running the overlay still pins the signed `CHARTWARDEN_BACKUP_IMAGE`. `restore.sh` runs
whichever image `BACKUP_IMAGE` names and checks no signature, and the tarball carries none: where GHCR and Sigstore are
reachable, run `cosign verify` on the pinned reference first; otherwise the stored checksum and image ID are the only
evidence the loaded image is the one that was verified.

The off-site bucket must have Object Lock with a COMPLIANCE default retention of >= 100 days (every snapshot checks
it), a lifecycle longer than the lock, and three keys with the policies in `backup/offsite-policies/` (WAL-only key
in `postgres`, backup key in the sidecar, read-only key for restores). `OPS_ALERT_WEBHOOK_URL` (https) is mandatory.
`deploy.sh` never recreates `postgres`, so releases keep archiving on. Recreating `postgres` with `compose.yml` alone
turns archiving off; the next snapshot then fails and pages. (Once the standby overlay below is enabled, recreate it with
all three compose files: the two-file form would drop TLS, the published port and the slot bound.) Restore into an isolated target with
`BACKUP_ENV_FILE=... ./backup/restore.sh latest`, then run the verifier it prints. Prove changes to `backup/` with
`bun run backup:coordinated-drill` (private containers; writes `audit/restore-drill/<date>-coordinated-backup-drill.md`).

The monthly drills and the "no production restore recorded" alarm are `.github/workflows/restore-drill.yml`
(`bun run backup:replication-drill`, `bun run backup:coordinated-drill`, `bun run backup:drill-overdue`); the record an
operator writes after the first witnessed restore starts from `audit/restore-drill/TEMPLATE-production-restore.{md,json}`.
The operator checklist for the off-site bucket, the keys and that first restore is issue #878 and is not repeated here.

## Database standby (`compose.replication.yml`, `db-replication/`, CW-CP-01)

A hot standby on ANOTHER host, streaming over TLS from the primary and able to catch up from the off-site WAL archive
(DR/BCP §5.1.1 has the design, what the drill proves and what it does not; §6.1 is the failover decision). **Nothing runs
until an operator does the steps below; no standby exists today.** It needs the backup overlay first (it reuses its image,
its pg-socket volume and its archiving flags), so finish "Backups and restore" and issue #878 before this.

1. **Certificates**, on a machine you trust (not either host): `bash db-replication/make-certs.sh ./certs <the name or IP the
   standby will dial>`. It writes the CA, the primary's server certificate and the standby's client certificate (CN
   `cw_replicator`; there is NO replication password). The CA key is written OUTSIDE that directory, to the sibling
   `./certs.ca/replication_ca.key`, so copying `./certs` to a host cannot carry it: escrow it offline and delete it from the
   machine; it never goes to a host. Leaf certificates last 365 days: renew before they lapse (an expired one shows up as
   `replication.standby_absent`).
2. **Primary host**: put `replication_server_cert`, `replication_server_key`, `replication_ca` in `./secrets/` (0400, owner
   999; the key must be owned by uid 999 with mode 0400, or Postgres refuses to start with it); set
   `REPLICATION_PUBLISH_ADDR` and `REPLICATION_STANDBY_CIDR` (the standby host's address as a `/32`) in `.env.production`.
   `OPS_ALERT_WEBHOOK_URL` is already mandatory. **The published port is the whole PostgreSQL listener**, so every role's
   password login is reachable on it, not only replication. Bind `REPLICATION_PUBLISH_ADDR` to a PRIVATE address only the
   standby can reach (a VPN such as WireGuard, or a provider-private network). If it must be a public address, restrict 5432
   to the standby's address at the PROVIDER's firewall. The host `ufw` does NOT filter Docker-published ports (they are
   forwarded, not input); `DOCKER-USER` chain rules do, and whoever writes them must prove them as below. Either way, before
   step 4: from a machine that is not the standby, `nc -zv -w 5 <REPLICATION_PUBLISH_ADDR> 5432` must FAIL. Compose only
   requires the variable to be non-empty, and the provisioner (step 4) refuses the wildcards `0.0.0.0` and `::` before it
   changes anything, but that is after `up -d postgres` published the port: read it yourself first. A public address with
   no provider firewall in front of it is exactly the exposure above, and nothing in the repository can see that.
3. **Before enabling**, (a) compare the cluster's access rules with what the provisioner will add on top of them:
   `dc exec -u postgres postgres psql -c "SELECT line_number, type, database, user_name, address, auth_method FROM pg_hba_file_rules"`;
   the provisioner puts a block at the TOP of `pg_hba.conf` (`hostssl replication cw_replicator <the /32> cert`, then two
   rejects) and touches nothing else, but read the rest once. (b) Prove the TLS files can be read by the postgres user, or the
   recreate below crash-loops the live database: `docker run --rm --user 999:999 -v "$PWD/secrets:/s:ro" --entrypoint sh
   "$CHARTWARDEN_BACKUP_IMAGE" -c 'for f in replication_server_cert replication_server_key replication_ca; do test -r /s/$f || echo "unreadable: $f"; done; test "$(stat -c %u:%a /s/replication_server_key)" = 999:400 || echo "replication_server_key must be 999:0400"'`
   prints nothing.
4. **Enable, in a maintenance window** (it recreates `postgres` once, with TLS on). Every later `up` of postgres must name all
   three files: `dcr() { docker compose --env-file .env.production -f compose.yml -f compose.backup.yml -f compose.replication.yml "$@"; }`,
   then `dcr pull postgres && dcr up -d postgres && dcr run --rm replication-provision`. If `postgres` does not become
   healthy, `dc up -d postgres` (the two-file form) puts the previous flags back; nothing in the data changed. After step 4
   use `dcr` instead of `dc` for postgres (`dc up -d postgres` would recreate it without TLS, the port and the slot bound;
   drop the slot first: `SELECT pg_drop_replication_slot('cw_standby')`).
   `scripts/__tests__/replication-compose.test.ts` fails when the overlay stops carrying the backup overlay's archiving flags.
5. **Standby host** (first, a PRECONDITION, not a step: the standby holds a FULL COPY of the PHI database plus the off-site
   cipher passphrase and the read-only off-site key. Its hosting provider needs a signed BAA, the data volume must be
   encrypted at rest, and both must be on record, in the same places the production host's are tracked (the compliance
   register rows CW-BA-01 and CW-AC-05 name the hosts and today do not name this one). Reading the standby is PHI access by
   an operator: it has no application audit trail, so it is logged only as connections (`log_connections`) and needs a ticket.)
   Copy `db-replication/compose.standby.yml` to `/opt/chartwarden-standby/compose.yml` (renamed: a bare `docker compose`
   finds only `compose.yml`, and every standby command in this README and the runbook is bare) and `standby-bootstrap.sh`
   beside it, then the secrets named in the compose header (including the READ-ONLY restore key's secret) and a `.env`, then `docker compose up -d`.
   The bootstrap restores the latest base backup from the off-site repository, so the primary does no copy work (at
   production size that can take longer than the monitor's 30 minutes, which is why the monitor starts after it); `docker
   compose ps` shows `standby` `healthy` once it streams. It has no published port.
6. **Monitor, verify, rehearse**: only once the standby streams, `dcr up -d replication-monitor` (started earlier it pages
   `replication.standby_absent` through the whole bootstrap). `dcr exec replication-monitor bash
   /usr/local/share/cw-replication/replication-monitor.sh check` exits 0 with no alert; stop the standby for a few minutes and
   confirm `replication.standby_absent` arrives (that is the first time the alert reaches a human: the repository proves the
   monitor's output, not your webhook receiver). Set `REPLICATION_HEARTBEAT_URL` (an https dead-man's switch, pinged after
   every completed pass) so a dead monitor is noticed too. Record the first failover rehearsal (DR/BCP §8.3) next to the first
   witnessed restore under `audit/restore-drill/`. There is no revocation list: to retire a client certificate, replace the
   CA (`make-certs.sh` into a fresh directory), re-issue and redeploy both hosts.

Prove changes to any of these files with `bun run backup:replication-drill` (private containers; it starts the overlay's real
`postgres` command and the standby's real command, and writes `audit/restore-drill/<date>-replication-drill.md`).

## The Oregon Medicaid gateway is opt-in in production (GAP-146)

`M24_LAUNCH_GATEWAY_ENABLED` is **opt-in in every environment, production included**: the gateway is bound only when the
value is `true`. Unset, `false` or any other value leaves it off, and no Medicaid submit or acknowledgement-poll workers are
built or scheduled (a value other than `true`/`false` also refuses to boot). `compose.yml` sets nothing for it: the backend
containers read `.env.production` through `env_file`, so a production deploy turns it on only by a line there. Turning it on:

- With `M24_LAUNCH_GATEWAY_ENABLED=true` and `M24_CREDENTIAL_ENCRYPTION_KEY` set (already required in production), the M24
  Medicaid submission and acknowledgement-poll workers are built and scheduled. They contact an Oregon endpoint only for a
  provider entity that has its own state trading-partner credential configured; with no credential nothing calls out.
- Configuration alone is not state certification: enable it only for a deployment that is cleared to submit. `.env.example`
  documents the switch.

## Post-deploy verification (`smoke.sh`)

Until #98 the deploy verified exactly one thing: that `http://127.0.0.1:3000/ready` eventually returned
200. That is one process answering its own readiness endpoint on loopback — it proved nothing about the
worker (which publishes no port and had no healthcheck, so a worker that booted and died left the deploy
green while every background job stopped), nothing about the web tier, and nothing about nginx or TLS,
because a loopback probe bypasses the reverse proxy entirely.

`smoke.sh` runs four tiers, ordered so a failure names its own cause:

| Tier | Checks | Rules out |
| --- | --- | --- |
| 1 containers | `api`/`worker`/`web` are `running`, and every declared healthcheck is green | crash loops, a service that never started |
| 2 loopback | api `/ready` on `:3000`; worker `/ready` **inside** its container; web on `:8080` | app-level failure, and — via the api's real `/ready` — an unreachable database, Valkey or object store |
| 3 ingress | the public hostnames answer over **TLS**, and `/` serves the SPA document | expired or mis-issued certificates, wrong upstream, empty web root |
| 4 authenticated | sign in, then `/auth/context` resolves a real `organizationId` | a broken auth stack, session cookies not surviving the proxy, org-context resolution failing |

### The synthetic monitor account (required)

Tier 4 needs `CHARTWARDEN_SMOKE_EMAIL` and `CHARTWARDEN_SMOKE_PASSWORD` in `.env.production`. Provision an
account that is:

- **least privilege** — it must resolve an organization membership and nothing more. It does **not**
  need to read PHI, and it should not be able to. A standing deploy-time credential with chart access
  is a worse liability than the check is worth.
- **not 2FA-enrolled** — a deploy cannot type a TOTP code. `smoke.sh` detects `twoFactorRedirect` and
  fails with that explanation rather than a confusing 401 one step later.

If the account is not provisioned yet, the deploy **fails**. That is deliberate: skipping the only
end-to-end check because a variable happened to be unset is the same defect as the old loopback probe —
reporting success for something never measured. To deploy without it, set
`CHARTWARDEN_SMOKE_ALLOW_ANONYMOUS=1` explicitly; the skip is then printed to stderr on every deploy.

### Optional overrides

| Variable | Default |
| --- | --- |
| `CHARTWARDEN_SMOKE_APP_URL` | `.env.production` key of the same name, else `https://app.chartwarden.cloud` |
| `CHARTWARDEN_SMOKE_API_URL` | `.env.production` key of the same name, else `https://api.chartwarden.cloud` |

An exported variable wins, then the `.env.production` key, then the legacy host (what the live host serves until the
infra-rename cutover). The cutover sets both keys in `.env.production`, so the post-deploy smoke follows the new hosts
without a code change. A new install should set both keys to its `nginx/chartwarden-*.conf` hosts.

### Env-var rename and rolling back to an older release

`deploy.sh` and `compose.yml` read only `CHARTWARDEN_*` keys (the temporary `WARDENX_*` bridge is gone). A release from **before the ChartWarden env-var rename** (before #528) reads `WARDENX_*` only, so a deliberate manual rollback to such a commit needs every `CHARTWARDEN_*` key in `.env.production` renamed back to `WARDENX_*`, not just the three image pins. The automatic rollback inside a failed deploy is unaffected: it restores the pre-deploy backup of `.env.production`.

### Rollback and migrations

Migrations are forward-only and commit one file at a time, so a failed deploy can leave the schema ahead of the
previous release, or partway between the two releases. `deploy.sh` never starts the previous release on a schema
it cannot prove that release can run on (#861). It reads the migration ledger (`_chartwarden_migration`) before
migrating (and aborts, changing nothing, if it cannot), then again after, and the difference decides what a later
failure does:

| What this deploy applied | On failure |
| --- | --- |
| nothing | restore `.env.production`, recreate the previous api/worker/web (exit 1). The log says "rollback is clean". |
| only migrations declared `-- compat: expand` that also pass the `arch:migration-compat` check (classified by the new image) | same as above (exit 1). The log says "rollback is expand-safe". |
| anything else: a `contract` or undeclared migration (every migration before 1288 is undeclared), or the ledger or classifier could not be read | **hold** (exit **75**). Nothing is restarted or recreated. |

A failed migrate step is judged the same way: the ledger shows exactly which files committed before the failure.
A first-ever deploy has no previous release, and every pre-1288 file is undeclared, so it always holds on failure.
If `migrate.ts` adopts a historical filename alias (it renames the ledger row), that name shows up as newly
applied and causes a false hold. This is the safe direction.

The compatibility contract (each new migration declares `expand` or `contract`, enforced by
`bun run arch:migration-compat`) is described in `packages/db/migrations/README.md`.

#### A deploy held BEFORE any schema change (exit 75)

`deploy.sh` runs `migrate.ts --hold-contract`, which refuses the whole pending batch, before the first DDL, when any
pending migration from 1288 on is not a verified `-- compat: expand` (a `contract`, an undeclared, or a falsely
claimed `expand`). The log shows `DEPLOY HELD BEFORE ANY SCHEMA CHANGE`; nothing was applied, the previous release
keeps running and `.env.production` is restored. A contract migration can need its old writers drained first (1508:
`docs/runbooks/m25-835-deployment.md`) and nothing in a deploy stops them before the schema changes, so there is no
acknowledge-and-proceed switch: back up, drain what the migration's header names, apply it by hand through the Docker
migrate job with the NEW release's image (the restored `.env.production` names the previous one, which lacks the
migration), without `--hold-contract`, then re-run the held deploy. The log prints the exact command with the digest filled in:

```sh
CHARTWARDEN_IMAGE='<new backend image, repo@sha256:digest>' docker compose --env-file .env.production -f compose.yml \
  run --rm --no-deps migrate bun run scripts/db/migrate.ts --strict --schema-only
```

The compose `migrate` service itself defaults to `--hold-contract`, so a plain `docker compose up` cannot apply a held
migration either. A database with an empty ledger is exempt (no old writers exist); a first deploy that fails part-way
leaves a non-empty ledger, so its retry is held the same way (fails closed). The alert for this exit says "HELD before
any schema change", distinct from the "automatic rollback refused" alert, and only fires when `DEPLOY_ALERT_WEBHOOK_URL`
is configured. While a held migration is pending every push to `main` is held, a security fix included.

#### When a deploy halts for an operator decision

The log shows `DEPLOY HALTED FOR AN OPERATOR DECISION: AUTOMATIC ROLLBACK REFUSED` and lists the migrations it
applied. At that point:

- Whatever was running is still running. If the failure came at or before `provision`, that is the previous
  api/worker/web. If it came at `up` or smoke, it is the new release. Stopping app containers is not the default:
  for an EHR, clinicians reading charts through a partly working app beats a full outage. If the operator does
  decide to stop them (or the running app is unsafe on the new schema), turn the maintenance page on first, below.
- `.env.production` names the **new** release, the only code written for this schema. The previous file is saved
  as `.env.production.previous-release`.

Pick one:

1. **Roll forward (the default).** Fix the cause, then re-run `deploy.sh` with the same or a fixed release.
   `migrate` is idempotent: it applies only what is still pending.
2. **Roll back**, only after reading the applied migrations and confirming the previous code works on this schema:
   ```sh
   cp .env.production.previous-release .env.production
   docker compose --env-file .env.production -f compose.yml up -d --no-deps --force-recreate api worker web
   ```

Either way, delete `.env.production.previous-release` afterwards (it holds secrets, mode 600).

**Maintenance page (#865).** A host-level nginx switch serves a static 503 page (`Retry-After: 600`, no PHI, no
external assets) instead of a raw 502 while app containers are stopped:

```sh
sh /opt/chartwarden/maintenance.sh on       # touches /etc/nginx/chartwarden-maintenance.on; effective on the next request
sh /opt/chartwarden/maintenance.sh status
sh /opt/chartwarden/maintenance.sh off      # removes the flag
```

Equivalent by hand: `touch /etc/nginx/chartwarden-maintenance.on` / `rm /etc/nginx/chartwarden-maintenance.on`. No nginx
reload is needed; the flag is tested per request. Every method (GET, PUT, PATCH, DELETE, OPTIONS, POST) gets the 503
and `Retry-After: 600`; the page is inline in the snippet, so no file has to be served.
Probes: the api answers `/ready` and `/health` at its root, and those two exact paths are exempt (`/ready%0a`,
`/ready/` are not). They reach the api only through the **backend** vhost (everything proxied) and, for `/ready` only,
the **tenant** vhost. On the **frontend** vhost they fall through to the web container, not the api, so that vhost has
no api probe.
Scope: the snippet gates the port-80 vhosts, in front of any certbot HTTP-to-HTTPS redirect, so a client is redirected
first and then sees the 503. Webhook senders (Twilio, Postmark, ...) get the 503 and must retry; nothing queues them.
`bootstrap-vps.sh` installs `nginx/chartwarden-maintenance.conf` to `/etc/nginx/snippets/`; the frontend, backend and
tenant vhosts include it (on a host that predates this, re-copy the vhosts and snippet, then
`nginx -t && systemctl reload nginx`). The storage vhost is not covered.
**Turn maintenance off before re-running `deploy.sh`**: its smoke tier 3 probes the public URLs and would see the 503.
Decision: `deploy.sh` never enables maintenance by itself. A halt is, by design, a state where the running app may
still be serving clinicians, and flipping it on automatically would cause the outage the hold exists to avoid.

**Deploy alert (#866).** Put `DEPLOY_ALERT_WEBHOOK_URL=https://...` (a Slack-compatible incoming webhook, or any
endpoint taking a JSON POST) in `<deploy dir>/.deploy-alert.env`, mode 0600 (template: `.deploy-alert.env.example`;
`bootstrap-vps.sh` creates it commented out). It is **not** read from `.env.production`, because `compose.yml` injects
that whole file into the api, worker, web and migrate containers. An exported `DEPLOY_ALERT_WEBHOOK_URL` wins over the
file. `deploy.sh` then posts on any non-zero exit after the env file check, including a killed deploy (HUP/INT/TERM
become exit 129/130/143): exit 75 is labelled "operator decision required". The payload has only the commit SHA, the
failing step, the exit code and the applied migration filenames. Delivery is best effort (5 s connect / 10 s total
timeout; a failure is logged and never changes the deploy's exit status); the URL is never printed. Unset means no
alert, and the failed `deploy` workflow run is then the only signal.

**Audit-archive password (CW-MON-01 follow-up 2).** Where `AUDIT_ARCHIVE_BUCKET` is set, put
`CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=<openssl rand -hex 24>` in `<deploy dir>/.audit-archive.env`, mode 0600 (template:
`.audit-archive.env.example`; nothing creates it for you), **not** in `.env.production`. `compose.yml` loads that optional file
(`required: false`, so a host with the archive off has none) into the `provision` step, which creates the archive login, and into
the `worker`, which builds the login's URL from it; no other service receives it, and `bun run arch:compose-policy` fails if one
could. `preflight.sh` reads the password from `.audit-archive.env` first and refuses (exit 67, nothing changed, value never printed) when
`AUDIT_ARCHIVE_BUCKET` is set and it is absent, and, bucket or not, when it is under 16 characters, not URL-safe or a `REPLACE_` placeholder in
the file that supplies it, or when `.audit-archive.env` exists but the deploy user cannot read it. The worker no longer loads
`.env.production` (see "What each service receives from `.env.production`" below), so a password that is only in `.env.production`
is refused (exit 67) while `AUDIT_ARCHIVE_BUCKET` is set, and only warned about while it is not. It needs Compose 2.24 or
newer for the optional `env_file` entry, as the `!reset` tags already in `compose.yml` do. Rotation, disabling and failure modes:
`docs/runbooks/security-alert-review.md` section 7.

**What each service receives from `.env.production`.** Only the one-shot services (`migrate`, `provision`, `tenant-buckets`,
`seed-runner`) load the whole file, because they need the Postgres superuser password and the object store's admin account.
`api`, `worker`, `hl7-listener` (and `seed-api`, which extends `api`) take an explicit list of names, `x-app-env` at the top of
`compose.yml`: compose passes each listed name through from the file, and a name with no value there is simply not set. A variable the
application should read is therefore delivered only when it is on that list. `bun run arch:compose-policy` fails when the backend
source reads a name that is neither on the list nor excluded with a reason, when a key this template documents is delivered to
nothing, or when an application service gets `.env.production`, the superuser password, the object store's admin or key-encryption
secrets, or the backup and object-copy keys. After a deploy, the keys of `.env.production` the api does **not** hold should be exactly
the credentials of the one-shot and overlay services plus the values only compose interpolates:

``` bash
comm -23 \
  <(sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' .env.production | sort -u) \
  <(docker compose --env-file .env.production exec -T api bun -e 'console.log(Object.keys(process.env).join("\n"))' | sort -u)
# expect POSTGRES_PASSWORD, SEAWEEDFS_ADMIN_*, SEAWEEDFS_SSE_KEK and the names compose interpolates; no application setting
```

A new application variable is a one-line change: add it to `x-app-env` (and to this template). Rolling back to a release built before
this change leaves `.env.production` untouched, and the older `compose.yml` simply loads it whole again. The queue store is the
exception: an older `compose.yml` gives api and worker no Valkey password, so recreate Valkey with the older file
(`up -d --force-recreate valkey`) as described under "Valkey password".

**In-memory binding assertion (`CHARTWARDEN_INMEM_ASSERT`).** After all wiring and before it listens, a database boot checks a ledger
of bindings that keep their state in the process. In production an unset variable means `enforce`: any binding on the ledger refuses
the boot and names it. `CHARTWARDEN_INMEM_ASSERT=warn` lets the boot continue; it requires `CHARTWARDEN_INMEM_ASSERT_REASON` (12 to 200
characters: the change ticket and why; no secrets, no patient data, and nothing shaped like an SSN or an MBI is accepted), and each such
boot, in each process role, logs the bindings and writes one critical
`platform.in_memory_assertion_relaxed` audit row carrying the reason, the number of bindings, the process role and the run mode. A boot
that cannot write the row refuses to start. The only accepted values are `enforce` and `warn`: any other value fails the
environment check (the deploy's `env-validation` step and the boot itself) naming the variable. The ledger is never empty on a
database boot today, so the production template ships `warn` with its reason line commented out: a host built from it is refused until
you uncomment the line and record your own ticket and decision. A host that
already runs `warn` must add the reason line **before** deploying this release (`preflight.sh` refuses, exit 67, when it is
missing); an older release ignores the new variable, so a rollback needs nothing.

## Postgres image (`postgres/`)

`postgres/Dockerfile` is ChartWarden's Postgres: PostgreSQL 18 + pgvector on Wolfi, with the base digest and every
directly installed package pinned (the glibc locale packages follow the base's glibc) (0 HIGH/CRITICAL at pin time, against 4 CRITICAL / 77 HIGH for `pgvector/pgvector:pg18-bookworm`).
Dev compose, every CI live-DB job and the restore drills build it from this folder. Production runs the copy that
`.github/workflows/postgres-image.yml` (manual, `main` only) builds, scans, signs and publishes as
`ghcr.io/engrace-hospice/chartwarden-postgres`. `compose.yml` pins its digest, and so does the `POSTGRES_IMAGE` default of
`backup/Dockerfile`: production runs `postgres` through the backup overlay, so the image it actually starts is the
digest-pinned `CHARTWARDEN_BACKUP_IMAGE` after its successful `backup-image.yml` publication, built `FROM` that
Postgres digest plus pgBackRest and `mc`. The image opens a volume the Debian image
created as is: postgres is uid/gid 999, PGDATA is `/var/lib/postgresql/18/docker`, and the server also listens on
`/var/run/postgresql`.

**Collation.** glibc orders every text index. The Dockerfile asserts `GLIBC_VERSION`, so a bump that moves glibc fails
the build. When glibc does change (the first start on a Debian-created volume: 2.36 → 2.44), Postgres logs
`collation version mismatch` on every connection until the indexes are rebuilt, and an index that is out of order
returns wrong results and misses unique violations, so the app must not write before the refresh. Stop `api` and
`worker`, then (`dc` is the overlay alias from "Backups and restore"):

```bash
dc exec -T -u postgres postgres cw-refresh-collation   # REINDEX + REFRESH COLLATION VERSION, every database
```

It does not verify the result; the runbook below adds an amcheck pass. Range partitions need nothing more: every
range partition key is a date or timestamp. A backup taken before a glibc move holds indexes in the old order, so
restoring one onto the new image needs the same refresh before anything reads the restored database.

**Migration runbook (Debian → Wolfi, one time).** Run it from `/opt/chartwarden` with `dc` defined as in "Backups and
restore" (`deploy.sh` never recreates `postgres`; the overlay keeps WAL archiving on, see the `compose.backup.yml`
header). Steps 1-2 leave the running containers alone, but step 2 moves the `chartwarden-backup:local` tag to the
Wolfi image: from then until a rollback moves it back, any `dc up` that reaches `postgres` (named, through `backup`'s
`depends_on`, or through the `api`/`worker` chain `provision` → `migrate`) recreates it on Wolfi with no reindex. So
every `up` below and in the rollback is `--no-deps --no-build`, one service at a time in the order written. The downtime
is steps 3-10 and grows with the reindex.

> Historical procedure: this one-time migration predates the published backup image in #993 and intentionally names
> the old local build/tag. Current installs already on Wolfi must use the digest-pinned
> `CHARTWARDEN_BACKUP_IMAGE` procedure above, not `dc build`. An un-migrated legacy host must execute this section
> from the pre-#993 release it is migrating from, then move to the published-image release after step 11 succeeds.

Preconditions: the release that carries the Wolfi `backup/Dockerfile` and the pinned `compose.yml` is deployed; the
rehearsal record `audit/restore-drill/2026-11-08-wolfi-migration-rehearsal.md` exists and names this digest (rehearse
again before using another); merges to `main` are paused from step 1 until step 10 passes, and no `deploy` run is in
flight (`main` auto-deploys, and `deploy.sh` starts a stopped `postgres`, runs `migrate` and force-recreates
`api`/`worker`: writers back mid-REINDEX); `cosign` is installed (Supply chain, below); `docker login ghcr.io` was done
on the host (the package is private) and it can reach cgr.dev, github.com and proxy.golang.org/sum.golang.org (the build compiles pgBackRest and `mc`);
`dc ps backup` is healthy.

1. **Verify the base digest, and keep the evidence.** Refuse to continue unless `signature ok` and `SBOM attestation
   ok` both print and `grep` lists both files. Attach the record file to the change record:

   ```sh
   digest=sha256:b325d5fd8f295ef1aaed77508f808fcbd573787ff0469de6126fdff4ae261636
   ref=ghcr.io/engrace-hospice/chartwarden-postgres@$digest
   id=https://github.com/Engrace-Hospice/chartwarden/.github/workflows/postgres-image.yml@refs/heads/main
   install -d -m 0700 /opt/chartwarden/change-records
   rec=/opt/chartwarden/change-records/$(date -u +%F)-postgres-wolfi.txt
   {
     echo "$(date -u +%FT%TZ) operator=${SUDO_USER:-$(id -un)} digest=$digest"
     grep -l "$digest" compose.yml backup/Dockerfile      # must list both files: the two pins agree
     cosign verify "$ref" --certificate-identity "$id" --certificate-github-workflow-repository Engrace-Hospice/chartwarden \
       --certificate-oidc-issuer https://token.actions.githubusercontent.com >/dev/null && echo signature ok
     cosign verify-attestation "$ref" --type spdxjson --certificate-identity "$id" \
       --certificate-github-workflow-repository Engrace-Hospice/chartwarden \
       --certificate-oidc-issuer https://token.actions.githubusercontent.com >/dev/null && echo SBOM attestation ok
   } 2>&1 | tee -a "$rec"
   ```

2. **Keep the Debian image, then build the new backup image.** Running containers keep their image until recreated,
   but the build moves the `chartwarden-backup:local` tag. The tag is guarded so that a re-run cannot label Wolfi as
   Debian (PGDG may no longer carry pgbackrest 2.60.*: do not rely on rebuilding Debian). Build only if this prints
   `rollback image ok`:

   ```sh
   os() { docker run --rm --pull never --entrypoint sh "$1" -c '. /etc/os-release; echo $ID'; }   # debian | wolfi
   docker image inspect chartwarden-backup:debian-rollback >/dev/null 2>&1 ||
     { [ "$(os chartwarden-backup:local)" = debian ] && docker tag chartwarden-backup:local chartwarden-backup:debian-rollback; }
   [ "$(os chartwarden-backup:debian-rollback)" = debian ] && echo rollback image ok
   ```

   ```sh
   dc build postgres
   docker run --rm --entrypoint sh chartwarden-backup:local -c '/lib/libc.so.6 | head -1; pgbackrest version; psql --version'   # glibc 2.44, pgBackRest 2.60.0, psql 18.6
   ```

3. **Maintenance on, clients off** (maintenance page, above). Nothing may write from here on:

   ```sh
   sh /opt/chartwarden/maintenance.sh on
   dc stop api worker                  # and hl7-listener / rust when those profiles run; they are the only DB clients
   ```

4. **Fresh backup**, DB and objects. Continue only if it succeeds, and note the time and snapshot id: it is the
   restore point if the migration must be undone.

   ```sh
   dc exec -T backup cw-backup.sh snapshot full
   dc exec -T backup cw-backup.sh marker
   dc exec -T -u postgres backup pgbackrest --stanza=chartwarden info     # the new full on repo1 and repo2
   ```

5. **Stop the sidecar, confirm no client is left, shut postgres down cleanly** (the 10 s default can end in SIGKILL):

   ```sh
   dc stop backup
   dc exec -T postgres psql -U postgres -d postgres -Atc "SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()"   # 0
   dc stop -t 120 postgres
   ```

6. **Start postgres on the Wolfi image** (same volume, archiving on; the tag moved, so compose recreates the
   container). From here every connection logs `collation version mismatch`: expected until step 7. The first recreate
   since `compose.yml` added the internal `rust-db` network also attaches it:

   ```sh
   dc up -d --no-deps --no-build --wait postgres
   dc exec -T postgres psql -U postgres -d postgres -Atc "SHOW archive_mode" -c "SHOW server_version"   # on, 18.6
   ```

7. **Rebuild the indexes** (it prints recorded vs OS collation version per database; they must match):

   ```sh
   dc exec -T -u postgres postgres cw-refresh-collation
   ```

8. **Verify the indexes** with amcheck, btree and GIN (the `pg_trgm` search indexes). The extension exists only inside
   a rolled-back transaction, so the database keeps no trace of it. Expect, per database, a `== <name>` line and two
   result rows (`btree_indexes` and `gin_indexes`, each equal to its `verified`); nothing else counts as a pass. An
   `ERROR` or a non-zero exit (it stops at the first failing database), or an empty database list, means: keep
   `api`/`worker` stopped, `REINDEX` the named index and run it again. Then confirm no database still reports a
   collation mismatch:

   ```sh
   dc exec -T -u postgres postgres sh -eu <<'SH'
   dbs=$(psql -X -At -d postgres -c "SELECT datname FROM pg_database WHERE datallowconn ORDER BY datname")
   [ -n "$dbs" ] || { echo "no databases listed" >&2; exit 1; }
   for db in $dbs; do
     echo "== $db"
     psql -X -q -v ON_ERROR_STOP=1 -d "$db" <<'SQL'
   BEGIN;
   CREATE EXTENSION amcheck;
   SELECT count(*) AS btree_indexes, count(bt_index_check(index => c.oid, heapallindexed => true)) AS verified
     FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am a ON a.oid = c.relam
    WHERE a.amname = 'btree' AND c.relkind = 'i' AND c.relpersistence <> 't' AND i.indisvalid;
   SELECT count(*) AS gin_indexes, count(gin_index_check(c.oid)) AS verified
     FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am a ON a.oid = c.relam
    WHERE a.amname = 'gin' AND c.relkind = 'i' AND c.relpersistence <> 't' AND i.indisvalid;
   ROLLBACK;
   SQL
   done
   SH
   dc exec -T postgres psql -U postgres -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datallowconn AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)"   # 0
   ```

9. **Prove WAL archiving** before any client returns: the REINDEX wrote a lot of WAL, and the archiver must have
   kept up. Expect `archived` and `not_failing` both `t` (the switched segment is in the repository and the last
   archiver event is a success); if `archived` is `f`, re-run the block once (a slow off-site repository). Still not
   `t | t`: keep the clients off and roll back.

   ```sh
   dc exec -T postgres psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 <<'SQL'
   SELECT pg_log_standby_snapshot() \gset
   SELECT pg_walfile_name(pg_switch_wal()) AS seg \gset
   SELECT pg_sleep(30) \gset
   SELECT :'seg' AS switched, last_archived_wal, last_archived_wal >= :'seg' AS archived,
          coalesce(last_failed_time < last_archived_time, true) AS not_failing, failed_count, last_failed_time
     FROM pg_stat_archiver;
   SQL
   ```

10. **Start the sidecar and the app, then check.** `smoke.sh` probes the public hostnames, so maintenance goes off
    first; on a failure turn it back on and use the rollback:

    ```sh
    dc up -d --no-deps --no-build backup
    dc up -d --no-deps --no-build --wait api worker          # and hl7-listener / rust when you stopped them
    sh /opt/chartwarden/maintenance.sh off
    ./smoke.sh
    ```

11. **Take a new full backup** (the first of the Wolfi-built cluster; it also checks that WAL reaches both
    repositories): `dc exec -T backup cw-backup.sh snapshot full`. Expect no `backup.*` notice on
    `OPS_ALERT_WEBHOOK_URL`. Within a week run the monthly isolated restore and verifier (Ops runbook §5.7) so a restore
    from this image is proven on production data. Delete `chartwarden-backup:debian-rollback` once that passes.

**Rollback.** Step 2 moved the `chartwarden-backup:local` tag, so a rollback starts by moving it back, after proving
the rollback image really is Debian (it must print `tag restored`; otherwise stop and restore from the step 4 snapshot
instead). It then brings services up one at a time with `--no-deps --no-build`: a plain `dc up -d backup` or
`dc up -d api` would recreate `postgres` on Wolfi, unreindexed.

```sh
[ "$(docker run --rm --pull never --entrypoint sh chartwarden-backup:debian-rollback -c '. /etc/os-release; echo $ID')" = debian ] &&
  docker tag chartwarden-backup:debian-rollback chartwarden-backup:local && echo tag restored
```

Before step 6 (postgres is still the Debian container, stopped or running) the tag is the only fix: nothing is
recreated and no reindex is needed. Start what you stopped, in this order, then `./smoke.sh`:

```sh
dc up -d --no-deps --no-build --wait postgres
dc up -d --no-deps --no-build backup
dc up -d --no-deps --no-build --wait api worker          # and hl7-listener / rust when you stopped them
sh /opt/chartwarden/maintenance.sh off
```

From step 6 on, glibc moves back to 2.36, so the indexes are rebuilt again before anything writes:

1. `sh /opt/chartwarden/maintenance.sh on`, `dc stop api worker backup`, `dc stop -t 120 postgres`.
2. With the tag restored, revert this change's PR (a `git revert` PR: it also drops the `arch:compose-policy` check
   that a Debian `backup/Dockerfile` fails), so `compose.yml` and `backup/Dockerfile` pin
   `pgvector/pgvector:pg18-bookworm@sha256:c29f30688a9ad961691bdf0ec1650717cc132a5814619d80f80463d6e4c42e47` again.
3. `dc up -d --no-deps --no-build --wait postgres` (recreated from the Debian tag), then run the refresh by copy (the
   Debian image has no script; snippet under "Bumping it") and the step 8 checks.
4. `dc up -d --no-deps --no-build backup`, `dc up -d --no-deps --no-build --wait api worker`,
   `sh /opt/chartwarden/maintenance.sh off`, `./smoke.sh`, then a new full backup.

**Bumping it.** Refresh the base digest and the package pins in the Dockerfile (its header says how), open a PR (the
`Postgres image smoke and CVE scan` job in `pr-image-gate.yml` builds, starts and scans it, then builds, smoke-tests
and scans the backup image on it; re-resolve `backup/Dockerfile`'s apk pins in the new base with `apk add -s`, and
when glibc moves re-run `scripts/backup/wolfi-migration-rehearsal.sh` into a new `audit/restore-drill/` record), merge, run
`gh workflow run postgres-image.yml`, and move the tag and digest the run prints everywhere the old one appears:
`compose.yml`; the `POSTGRES_IMAGE` default of `backup/Dockerfile`, which takes the image as its base; `digest=` in
step 1 above; and the `pg_controldata` command in `INFRA_RENAME_RUNBOOK.md` (`grep -rn <old digest> deploy/production`
must find nothing left). `arch:compose-policy` fails when `compose.yml` and `backup/Dockerfile` disagree; it does not
read the two docs. Prove the pair with `bun run backup:coordinated-drill` (the backup image, WAL archiving, snapshot,
restore and verifier on that Postgres) and `bun run m36:restore-drill` (migrate, provision, seed and a dump/restore on
it). Both build `postgres/` from the working tree unless `WX_DRILL_POSTGRES_IMAGE` names an image, so to prove the
published digest itself, set it to `$ref` (after `docker login ghcr.io`); `backup:restore-drill` tests pgBackRest
mechanics on host binaries and proves neither image. Apply it as the runbook above does (verify the digest, tag the
previous `chartwarden-backup:local` before rebuilding, fresh backup, `dc up -d --no-deps --no-build --wait postgres`;
`deploy.sh` never recreates postgres), then `cw-refresh-collation` and the amcheck pass if `GLIBC_VERSION` changed.
Rollback is the previous digest (the tag you kept, put back as in "Rollback"), plus a refresh again when glibc
differs. An image without the script (the Debian one) takes it by copy; the VPS has no `postgres/` folder, so lift the
script out of the published image (`ref` as in step 1):

```bash
docker run --rm --entrypoint cat "$ref" /usr/local/bin/cw-refresh-collation > cw-refresh-collation.sh && chmod 0644 cw-refresh-collation.sh
dc cp cw-refresh-collation.sh postgres:/tmp/cw-refresh-collation.sh
dc exec -T -u postgres postgres sh /tmp/cw-refresh-collation.sh
```

## Infrastructure images: digest pins (#855)

Every third-party image in `compose.yml` is `repo:tag@sha256:<digest>` (the tag is the human label; the digest is
what is pulled). The GHCR application images are digest-pinned through env by `deploy.sh`. `bun run
arch:compose-policy` (part of `arch:fitness`) fails on any literal image without a digest.

| Service | Image | Version at pin time (2026-10-27) |
|---|---|---|
| postgres | `ghcr.io/engrace-hospice/chartwarden-postgres` | PostgreSQL 18.6 + pgvector 0.8.7, Wolfi / glibc 2.44 (pinned 2026-11-08; built by `postgres-image.yml`; same digest as `backup/Dockerfile`'s `POSTGRES_IMAGE` default) |
| valkey | `valkey/valkey:8-alpine` | Valkey 8.x |
| seaweedfs | `chrislusf/seaweedfs:4.52` | SeaweedFS 4.52 (pinned 2026-11-05) |
| fluent-bit | `fluent/fluent-bit:5.1.5` | Fluent Bit 5.1.5 (pinned 2026-11-05) |
| clamav | `ghcr.io/engrace-hospice/chartwarden-clamav` | Current production pin: ClamAV 1.5.2, Wolfi (2026-11-23). Release candidate: official Cisco-Talos ClamAV 1.5.5 Alpine base, digest-pinned and `linux/amd64` in `deploy/clamav/Dockerfile`; supplier and ARM development impact await maintainer review and signed GHCR publication. |

SeaweedFS: `test:object-store:conformance:live` and `test:object-store:resilience:live` (CI job
`object-store-conformance-live`) run against the same image and the same `object-store/` files; re-run them on a bump.

MinIO is no longer in `compose.yml`, but the restore tooling still starts a throwaway MinIO container as the restore
target today (`backup/restore.sh`, `m36:restore-drill`, `backup:coordinated-drill`; the drill has not moved to SeaweedFS
yet, ADR-0050 amendment). `minio/minio` is no longer published to Docker Hub, so that image is Chainguard's build
(`DEFAULT_MINIO_IMAGE` in `backup/restore.sh`, pinned by digest; override with `RESTORE_OBJECT_STORE_IMAGE`).
Chainguard's free tier only tags `latest`; older digests stay pullable for now but are not guaranteed, so mirror the
pinned digest into a registry you control (e.g. GHCR) before relying on it for disaster recovery.

**Updating an image**
1. Resolve the new digest: `docker buildx imagetools inspect <repo:tag>` (the top-level `Digest:` is the index digest).
2. Edit `compose.yml` (tag and digest together) and the version table above. Postgres is the exception: follow
   "Bumping it" under "Postgres image" (the digest also moves in `backup/Dockerfile`, and a glibc change is a
   REINDEX migration, not a digest bump). `deploy.sh` never recreates postgres.
3. Restore-test: run the restore drill (`docs/runbooks/m36-restore-drill.md`; for postgres also restore the
   previous backup onto the new image) and `smoke.sh` against a staging stack.
4. `bun run arch:compose-policy`, then ship through the normal PR/deploy path. Rollback is the previous digest.

## Resource budget (#856)

Every service sets `mem_limit` and `cpus` (plain `docker compose up` honours these, no Swarm needed); long-running
services also set `mem_reservation`, and postgres additionally has a larger `cpu_shares`. Enforced by
`bun run arch:compose-policy`. **These are reasonable defaults for a single 16 GiB / 8 vCPU host, not load-tested
values**; tune them from `docker stats` and OOM events (`docker inspect -f '{{.State.OOMKilled}}' <ctr>`).

| Service | mem_limit | mem_reservation | cpus |
|---|---|---|---|
| postgres | 4g | 2g | 4 (cpu_shares 2048) |
| clamav | 4g | 1g | 2 |
| docling-worker | 2g | 512m | 2 |
| api / worker | 1536m each | 512m each | 2 each |
| valkey | 1g | 128m | 1 |
| seaweedfs | 1g | 256m | 2 |
| fluent-bit | 128m | none | 0.25 |
| web | 128m | 32m | 0.5 |
| hl7-listener (profile, off by default) | 1g | none | 1 |
| one-shots (migrate, provision, object-store-provision, tenant-buckets, seed-runner) | 128m-1g | none | 0.5-2 |

Long-running limits sum to about 15 GiB (memory limits are ceilings, not a simultaneous allocation) and
reservations to about 5 GiB, which leaves headroom for the OS, host Nginx and Docker on 16 GiB. CPU limits are
deliberately oversubscribed (they throttle, they do not reserve). One-shots run transiently during deploys.
To tune: edit the numbers, keep `mem_limit` set on every service, and keep reservations below roughly half of RAM.
A hit memory ceiling shows as an OOM kill and a restart, so a limit set too low trades noisy neighbours for outages.
Known gaps: Postgres `shared_buffers`/`work_mem` and Valkey `maxmemory` are not tuned to these limits.
`preflight.sh` prints a warning (never fails) when the host has under about 15 GB of RAM or under about 1.5 GB available.

## Supply chain (F-040 / #100)

The `release` job scans, describes and signs every image it publishes — all three addressing the
**digest**, never the tag. `sha-<commit>` is immutable by convention and by nothing else; a registry
will move a tag, so signing or attesting one proves nothing a minute later.

| Step | Tool | Failure behaviour |
| --- | --- | --- |
| Vulnerability scan | Trivy | **HIGH/CRITICAL fail the release.** Only `.trivyignore.yaml` gets past it, and every entry needs a statement plus an unexpired date within 90 days (`arch:vuln-allowlist`). |
| SBOM | syft (SPDX JSON) | Attached to the image as a cosign attestation (**authoritative**, verified with `cosign verify-attestation` before deploy) and uploaded as a workflow artifact (**best-effort**: a full artifact-storage quota raises a warning, not a failed release). An empty SBOM fails the build — it would answer "are we affected?" with a confident, wrong "no". |
| Signature | cosign, keyless | Signed after the scan passes. Signing a known-vulnerable image devalues every signature the process has produced. |

Scanning happens **before** signing on purpose: the signature asserts that an artefact went through this
release process, so the process must not stamp findings it would otherwise fail on.

### Verification on the VPS — `cosign` is now a prerequisite

`deploy.sh` verifies both images before pulling and **pins `.env.production` to the digest cosign
returned**, so Compose cannot re-resolve the tag to something else in between. Install it once:

```sh
tmp=$(mktemp)
curl -sSfLo "$tmp" https://github.com/sigstore/cosign/releases/download/v2.5.2/cosign-linux-amd64
echo "bcfeae05557a9f313ee4392d2f335d0ff69ebbfd232019e3736fb04999fe1734  $tmp" | sha256sum -c - && install -m 0755 "$tmp" /usr/local/bin/cosign
rm -f "$tmp"
cosign version
```

The file is installed only if the checksum matches. v2.5.2 is the cosign that `sigstore/cosign-installer@v3` installs
for the release workflows at the time of writing; the checksum is the one in that release's `cosign_checksums.txt`.
Change the version and the checksum together, on purpose.

If `cosign` is missing, or a signature does not verify, **the deploy refuses and restores the previous
release**. To deploy without verification, set `CHARTWARDEN_DEPLOY_ALLOW_UNVERIFIED=1` explicitly — it
prints the fact on every deploy that uses it, because an unverified deploy must never be
indistinguishable from a verified one in the log.

What is actually checked is the **workflow identity**, not a key:

| Variable | Default |
| --- | --- |
| `CHARTWARDEN_COSIGN_IDENTITY` | env or `.env.production` value (space-separated for several), else `https://github.com/Engrace-Hospice/chartwarden/.github/workflows/deploy.yml@refs/heads/main` only. Images signed before the GitHub rename carry the old `Engrace-Hospice/wardenx` identity; a rollback to one needs it listed as a time-boxed opt-in (see `INFRA_RENAME_RUNBOOK.md`); the certificate's repository claim is verified too |
| `CHARTWARDEN_COSIGN_ISSUER` | `https://token.actions.githubusercontent.com` |

A signature produced by any other workflow, repository, branch or actor fails. That property is worth
more than usual here: `main` has no branch protection and the `production` environment has no approval
rules (#16), so this is currently the strongest statement available about where a running image came
from. It is **not** a substitute for #16 — someone able to edit workflows can still change what gets
signed; it means they cannot do it invisibly, because the Rekor entry records which workflow signed
what, and when.

**The Rust image (CW-RUST-M02).** `deploy.sh` accepts it as an optional 4th argument
(`./deploy.sh <backend> <web> '' ghcr.io/<owner>/chartwarden-rust:sha-<sha>`; pass `''` to skip docling-worker). It is
verified against `https://github.com/Engrace-Hospice/chartwarden-rust/.github/workflows/rust-image.yml@refs/heads/main`
and nothing else, and that identity is never accepted for the other images either. The identity is fixed in the script
(no override), `CHARTWARDEN_COSIGN_IDENTITY` does not apply to it, and `CHARTWARDEN_DEPLOY_ALLOW_UNVERIFIED` does not
apply either: a Rust image is never rolled unverified. Only the verified digest is written, to `CHARTWARDEN_RUST_IMAGE` in
`.env.production`. `deploy.sh` never pulls or starts the `rust` compose service.

**The Postgres image.** `deploy.sh` never touches `postgres`, so nothing verifies its image at deploy time. The
operator verifies the signature and the SBOM attestation by hand against
`https://github.com/Engrace-Hospice/chartwarden/.github/workflows/postgres-image.yml@refs/heads/main` before building
or recreating (step 1 of the migration runbook under "Postgres image"), and a digest that fails is not used.

## Rolling back

To roll back application code, run **Release and deploy** manually from the commit to restore (or add a
dedicated rollback workflow that passes the previous immutable image tags); never replace production
image references with `:latest`. Note that `.env.production` holds a digest after a verified deploy,
which is a stronger rollback target than a tag: it names one artefact and cannot drift.

``` bash
# The host, account and port are in the operator vault, not in this repository.
export DEPLOY_HOST="<production host: see the operator vault>"
export DEPLOY_USER="<deploy account: see the operator vault>"
export DEPLOY_PORT="<ssh port: see the operator vault>"
export DEPLOY_DIR="/opt/chartwarden"

SHA="94b4ca9dfb56e3c1d0551d08e18b78532e26728f"
# Image names: releases built before the infra rename were published as `wardenx` / `wardenx-web` (and
# `wardenx-docling-worker`); newer ones as `chartwarden*`. Use the name the target SHA was published under.
BACKEND_IMAGE="ghcr.io/engrace-hospice/wardenx:sha-${SHA}"
WEB_IMAGE="ghcr.io/engrace-hospice/wardenx-web:sha-${SHA}"

scp -P "$DEPLOY_PORT" \
  deploy/production/deploy.sh \
  deploy/production/smoke.sh \
  deploy/production/compose.yml \
  "$DEPLOY_USER@$DEPLOY_HOST:$DEPLOY_DIR/"

ssh -p "$DEPLOY_PORT" "$DEPLOY_USER@$DEPLOY_HOST" \
  "chmod 700 $DEPLOY_DIR/deploy.sh $DEPLOY_DIR/smoke.sh && $DEPLOY_DIR/deploy.sh '$BACKEND_IMAGE' '$WEB_IMAGE'"


  git rev-parse main (to get de SHA)
```

### Rolling back past a telehealth control

Prefer rolling forward: an older release does not have the controls added after it.

`deploy.sh` can restore the previous release by itself after a failed deploy that applied no migration, or only verified
`expand` migrations (see "Rollback and migrations"). It does not check the video vendor settings, and it puts back
`.env.production` as it was when that deploy started. So check the vendor values **before** deploying a release that
adds a telehealth control, and before any manual rollback past one:

- Confirm the `TELEHEALTH_DAILY_*` values are absent from `.env.production`, and from
  `.env.production.previous-release` before you copy it back after a held deploy. Turning off the platform flag
  `telehealth.vendor_media_platform_enabled` (or activating its kill switch) is enough only if the release you are
  going back to already checks that flag; an older release can open video from the values alone.
- If video is in use, switch it off and confirm no room is open and no recording is running **before** removing the
  values ([`m31-video-vendor-switch.md`](../../docs/runbooks/m31-video-vendor-switch.md)). A running release without
  the platform flag has no switch: end its visits and recordings in the application or the vendor's console first.
- Until you have rolled forward again, do not complete telehealth face-to-face encounters in the system and do not
  submit claims carrying G0679; handle both by the manual process.

### Database role rename (migration 1139)

Migration `1139_chartwarden_role_rename.sql` renames the database roles `wardenx_*` -> `chartwarden_*`
(`app`, `admin`, `readonly`, `audit_writer`, `platform` + `_login`, `destruction` + `_login`, `m36_reseal`,
`body_backfill_login`). Grants, RLS policies and SCRAM passwords move with the rename. A privilege-free
`NOLOGIN` role `wardenx_destruction` remained after 1139 because nine already-applied function bodies tested
`pg_has_role(current_user, 'wardenx_destruction', 'MEMBER')`; migration 1142 rewrites those bodies and drops the
alias (migrate every database of a cluster back to back: the role is cluster-global). The database is named `chartwarden` (`CHARTWARDEN_DB_NAME`) after the infra-rename cutover.

- `compose.yml` now connects as `chartwarden_app` / `chartwarden_platform_login` / `chartwarden_destruction_login`.
  `deploy.sh` runs the migration before recreating containers, so the running containers briefly cannot open
  *new* connections until the new image is up; deploy at a quiet time and confirm `/health`.
- Before the first production run: `pg_dump` the database, and confirm `SHOW password_encryption;` is
  `scram-sha-256` and the login roles' verifiers are SCRAM (an MD5 verifier is cleared by a rename).
- Rollback to an older image after this migration keeps working (once it has committed; `deploy.sh` leaves the running containers alone if migrations did not complete) because the new `compose.yml` supplies the new
  role names; there is no down-migration.
