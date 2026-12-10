# Infrastructure rename runbook: wardenx -> chartwarden

> **Superseded for the object store (historical runbook).** Every MinIO step below describes a stack that no longer exists:
> production's object store is SeaweedFS, and `compose.yml` has no `minio` service, `minio-provision`, `minio-data` volume or
> `MINIO_*` variable (`volumes-copy.sh` does not copy a `minio-data` volume, and `preflight.sh` refuses a host that has one but
> no `seaweedfs-data`). Read this for the rename procedure only and do not run its MinIO commands; see `README.md`
> ("Object store: the environment contract"). The audit webhook now posts to `/api/v1/webhooks/object-store/access-log`.

Operator runbook for the infrastructure identifiers that a code merge CANNOT rename safely. The
product/code rename is already merged. Nothing below is automated; each step is manual, ordered, and
reversible until its "commit point". Run it from a maintenance window the operator owns. Never run
any step against production without a fresh `pg_dump` and a MinIO mirror (Step 0).

Ship order matters: Phase 1 is already in code, Phases 2-5 are independent unless a dependency is
stated. Recommended order: 1 (verify) -> 2 (repo rename) -> 3 (MinIO) -> 4 (`/opt` dir) -> 5 (hostnames).

## What was already applied in code (Phase 1, no manual step except verification)

| Identifier | Change |
| --- | --- |
| GHCR images `wardenx`, `wardenx-web`, `wardenx-docling-worker` | CI now builds/signs/scans/deploys `ghcr.io/engrace-hospice/chartwarden`, `-web`, `-docling-worker` |
| `deploy.sh` image allow-list | accepts BOTH name families, so a rollback to a pre-rename release is still accepted |
| `compose.yml` docling default image, `seed-api` container name, `reseed-demo.sh` names | renamed (one-shot / default-only, no data) |
| `.env.production.example`, README image examples, `pr-image-gate.yml` local tag | renamed (cosmetic) |

Why the image rename is safe: the cosign certificate identity is the *workflow* identity
(`https://github.com/<repo>/.github/workflows/deploy.yml@refs/heads/main`), not the image name, so
signatures on `chartwarden*` verify against the unchanged pinned identity. `.env.production` on the VPS
holds the OLD image refs (digest-pinned `wardenx@sha256:...`); `deploy.sh` rewrites
`CHARTWARDEN_IMAGE` / `CHARTWARDEN_WEB_IMAGE` / `CHARTWARDEN_DOCLING_IMAGE` with the new refs after
cosign passes, and `restore_previous_release` restores the backed-up env file (old refs) so the old
images are pulled by digest from the old, untouched GHCR packages. DO NOT delete the old `wardenx*`
GHCR packages until the rollback window for the last pre-rename release has closed.

First-release preconditions (verify BEFORE merging to `main`, which auto-deploys):

1. GHCR creates the three new packages on first push. Confirm the org allows `GITHUB_TOKEN` to create
   packages (Org settings -> Packages) and that the pull credential on the VPS can read new packages:
   `ssh deploy@VPS 'docker pull ghcr.io/engrace-hospice/chartwarden:sha-<any-pushed-sha>'` is only
   possible after the first release job pushes; if the release job succeeds but the VPS pull fails,
   deploy.sh restores the previous env and leaves running containers untouched (nothing is down).
   Fix: grant the package read access to the PAT owner (Package settings -> Manage access) or
   re-run `docker login ghcr.io` with a PAT that has `read:packages`, then re-run the deploy job.
2. Package visibility: set each new package to "Inherit access from repository" (private) and add the
   repo under "Manage Actions access" so later releases can push.
3. Rollback rehearsal (read-only): `sh -n deploy/production/deploy.sh` and check that
   `./deploy.sh ghcr.io/o/wardenx:sha-x ghcr.io/o/wardenx-web:sha-x` is accepted by the case filter
  .

Rollback of Phase 1: re-run the deploy workflow on the previous commit (old workflow builds old names),
or `deploy.sh` with the old names (accepted). No data is involved.

## Step 0 - Safety net (before any phase)

The production host, deploy account and SSH port are in the operator vault, not in this repository; `<production host>` and `<deploy account>` below stand for them.

```sh
ssh <deploy account>@<production host>
cd /opt/wardenx
docker compose --env-file .env.production -f compose.yml exec -T postgres pg_dump -U postgres -d wardenx | gzip > ~/pre-rename-$(date +%F).sql.gz
# pg_dump omits cluster roles and their passwords; without this a restore onto a fresh cluster fails on ownership/grants
docker compose --env-file .env.production -f compose.yml exec -T postgres pg_dumpall -U postgres --globals-only > ~/pre-rename-globals-$(date +%F).sql
# MinIO: mirror every bucket first (mc mirror) - this step is mandatory, not optional
cp .env.production ~/.env.production.pre-rename && chmod 600 ~/.env.production.pre-rename
docker compose --env-file .env.production -f compose.yml config > ~/compose.resolved.pre-rename.yml
```

## Merge order for the final-rename PR (DO NOT MERGE before the cutover)

The PR `chore/infra-final-rename` flips every default to `chartwarden`: `/opt/chartwarden` (`deploy.yml`, `reseed-production.yml`,
`deploy.sh`, `smoke.sh`, docs), compose project `chartwarden`, volume prefix default `chartwarden`, MinIO policy default
`chartwarden-app`, `smoke.sh` hosts `app./api.chartwarden.cloud`. It REMOVES the code that appended `CHARTWARDEN_DB_NAME=wardenx`
to `.env.production`, so after the merge the host env must name its database itself. `main` auto-deploys, so complete these in this order, then merge:

0. PR #568 (`fix/cosign-default-identity`) is merged FIRST. The GitHub repository is already renamed to `Engrace-Hospice/chartwarden`, so every new
   release is signed with the `.../chartwarden/...` identity; until #568 flips the `deploy.sh` default, `deploy.sh` rejects those signatures after the upload
   and restores the previous release (safe, but nothing deploys). This PR is rebased on #568 and does not touch the cosign default.
1. Step C (below) done: `/opt/chartwarden` is the real directory (`/opt/wardenx` may remain as a symlink to it) and holds
   `.env.production` with `CHARTWARDEN_VOLUME_PREFIX=wardenx` and `CHARTWARDEN_COMPOSE_PROJECT=chartwarden`.
2. The database name is explicit in `/opt/chartwarden/.env.production`. If the DB is still `wardenx` (Step E not yet done), add the pin yourself:
   ```sh
   cd /opt/chartwarden
   grep -q '^CHARTWARDEN_DB_NAME=' .env.production || { [ -z "$(tail -c1 .env.production)" ] || echo >> .env.production; echo CHARTWARDEN_DB_NAME=wardenx >> .env.production; }
   ```
   After Step E the line reads `CHARTWARDEN_DB_NAME=chartwarden`. Either way, exactly one line.
3. Step D done, or at least both smoke keys set in `.env.production`: `CHARTWARDEN_SMOKE_APP_URL=...` and `CHARTWARDEN_SMOKE_API_URL=...`
   (the legacy hosts are fine until the hostname flip). The `smoke.sh` fallback is now the new hosts, which may not serve yet.
4. Optional: repository variable `DEPLOY_DIR=/opt/chartwarden` (the workflow fallback is now that value).
5. Run the preflight by hand, from the host: `cd /opt/chartwarden && sh -s < preflight.sh` (or copy `deploy/production/preflight.sh` there first). It must print `preflight ok`.

Not in this PR (unchanged): repo-name strings,
the legacy-redirect nginx file (the Postgres roles are already `chartwarden_*` since migration 1139), the `wardenx-app` MinIO account and the legacy volumes (Step F).

Env file format: the preflight and the deploy scripts read `.env.production` as plain `KEY=value` lines (an optional leading CR, surrounding quotes and a trailing ` # comment` are tolerated). Do not use `export KEY=`, leading whitespace or `KEY = value`, and do not put ` #` inside a quoted value: Compose accepts those but the scripts would read a different value.

### Preflight (`deploy/production/preflight.sh`, one source of truth)

Read-only, exit 67, fails closed. It runs (a) in the `deploy.yml` and `reseed-production.yml` step "Preflight (before any upload)", piped over
SSH BEFORE any scp, mkdir or chmod, so a refused cutover leaves the host exactly as it was, and (b) from `deploy.sh` for manual deploys and rollbacks.
Checks, in order:
- the deploy dir and its `.env.production` exist; `docker info` works (a down daemon is a refusal, not a pass);
- layout: refused if a real (non-symlink) `/opt/wardenx` holding a `.env.production` exists while the deploy dir is a different directory, or if the
  deploy dir itself resolves (`pwd -P`) to `/opt/wardenx`, i.e. `/opt/chartwarden` is only a symlink to it. Supported: real `/opt/chartwarden` with an
  optional `/opt/wardenx` symlink to it (or no `/opt/wardenx` at all);
- if any `*_postgres-data` volume exists, `${CHARTWARDEN_VOLUME_PREFIX:-${CHARTWARDEN_COMPOSE_PROJECT:-chartwarden}}_postgres-data` must exist;
- if postgres containers of another compose project exist and none of the configured project does, refuse (no second stack);
- when ANY existing postgres volume or container is found: `CHARTWARDEN_DB_NAME`, `CHARTWARDEN_SMOKE_APP_URL` and `CHARTWARDEN_SMOKE_API_URL` must be set
  explicitly (env or `.env.production`); defaults are only for fresh installs;
- if the configured project's postgres container is running (found by compose label, so unset `${X:?}` variables cannot hide it), the configured database
  must be listed in `pg_database`; if it is stopped, only the presence of the explicit key is checked (the database itself cannot be queried), so start
  postgres before the merge if you want the database verified.
- Values are read the way Compose reads them: last assignment wins, a trailing CR, surrounding quotes and an inline ` #` comment are stripped; a key with an
  empty value counts as unset.
A fresh host (no volumes, no containers) passes. Each refusal names the fix.

Rollback after a merge that went wrong: revert the PR (or set the repository variable `DEPLOY_DIR` back) and keep the host env keys pointing at the live names.

## Cutover plan (ordered, supersedes the per-phase order below where they differ)

The numbered steps are manual operator actions with their own rollback. They were designed while the repo still defaulted to the
live `wardenx` names behind variables; the final-rename PR above has since flipped those defaults, so the "State" column describes the
code AFTER that PR and the host keeps the old names only through the env keys the steps below set.
Execute only with the user's go-ahead. Facts observed read-only on <production host> on 2026-10-21 are marked (host).

### What is code-safe (a) and what is gated (b)

| Item | Class | State after the final-rename PR | Operator action |
| --- | --- | --- | --- |
| GHCR image names, CI container names, `pr-image-gate` tag | (a) | already `chartwarden*` | none |
| Deploy dir in `deploy.sh`/`smoke.sh`/`reseed-demo.sh` | (a) | default = the directory the script sits in (`/opt/chartwarden`); `preflight.sh` refuses any other real layout | none |
| `deploy.yml` / `reseed-production.yml` upload path | (b) | `vars.DEPLOY_DIR`, falls back to `/opt/chartwarden` | optionally set repo variable `DEPLOY_DIR=/opt/chartwarden` in Step C (same value) |
| Compose project (containers `<p>-<svc>-1`, networks `<p>_default`, `<p>_scan`) | (b) | `CHARTWARDEN_COMPOSE_PROJECT`, default `chartwarden` | set `chartwarden` in `.env.production` in Step C (explicit, so the preflight and a revert both see it) |
| Data volumes | (b) | named explicitly: `${CHARTWARDEN_VOLUME_PREFIX:-<project>}_postgres-data` etc.; defaults to the project name (`chartwarden_*`) | the host MUST keep `CHARTWARDEN_VOLUME_PREFIX=wardenx` in `.env.production` (set BEFORE the project flip; keeps the live volumes, no copy) |
| MinIO IAM policy name | (b) | `CHARTWARDEN_MINIO_POLICY`, default `chartwarden-app` | set `chartwarden-app` in Step C (same value) |
| MinIO app account `MINIO_APP_ACCESS_KEY` | (b) | env value (host: key present) | set `chartwarden-app` in Step C (the secret value is unchanged; `minio-provision` creates the new account) |
| `deploy.sh` `ensure_secret MINIO_APP_ACCESS_KEY` default, `.env.production.example` account names | (a) | `chartwarden-app` / `chartwarden-minio-admin`; only affect hosts where the key is absent | none |
| cosign identity | (b) | default = the CURRENT repository identity (`.../chartwarden/...`, since the repo rename) only; `deploy.sh` also checks the certificate's repository claim (`--certificate-github-workflow-repository`); a second identity is an explicit opt-in via `CHARTWARDEN_COSIGN_IDENTITY` (env or `.env.production`) | only needed to roll back to an image signed before the rename (identity `.../wardenx/...`); remove it afterwards |
| DB name default (compose, `deploy.sh`, `reseed-demo.sh`) | (a) | default is `chartwarden`; the former auto-pin of `wardenx` is REMOVED (host: key was ABSENT and the cluster holds database `wardenx`) | add `CHARTWARDEN_DB_NAME=wardenx` by hand before the merge (Merge order step 2); the DB-rename window then replaces that line. The preflight refuses an existing stack without the key |
| nginx vhosts, log format, bootstrap, env template | (a) | files renamed `chartwarden-*`, hostnames `app./api./storage.chartwarden.cloud`; NOT auto-deployed (only `bootstrap-vps.sh` or the operator installs them) | Step D |
| `smoke.sh` probe URLs | (b) | `.env.production` keys `CHARTWARDEN_SMOKE_APP_URL` / `_API_URL`, default `https://app.`/`api.chartwarden.cloud`; the preflight requires both keys on an existing stack | set both (legacy hosts are fine) before the merge, flip them in Step D |
| MinIO audit-webhook target id (`MINIO_AUDIT_WEBHOOK_*_chartwarden`), `chartwarden-minio-admin` root user | webhook id renamed in the Phase 2 PR; root user is a host env value | internal ids, never user-visible; the webhook change recreates MinIO once | see "Phase 2 operator windows" (Window 0 / Window 2) |
| `wardenx-*` bucket ARNs in the policy, old buckets, `wardenx-app` policy/account | held | additive policy still allows both prefixes | Step F, only after the rollback window |
| Repo-name strings (`CLAUDE.md`/`AGENTS.md`, issue-template link, README clone URLs) | follow-up | unchanged text (the repository is already renamed to `chartwarden`; only docs still say `wardenx`) | Step G (remaining part), a docs-only commit |
| cron / systemd / logrotate / pgbackrest / sudoers | n/a | none exist for `wardenx` on the host (host) and none are in the repo | none |

Host facts (host): containers `wardenx-{postgres,valkey,minio,clamav,api,worker,web,docling-worker}-1`; volumes
`wardenx_{postgres,valkey,minio,clamav}-data`; networks `wardenx_default`, `wardenx_scan`; deploy dir `/opt/wardenx`
(owner `deploy`, with `backups/`, `clamav/`, `CREDENTIALS.*.md`); nginx vhosts `/etc/nginx/sites-enabled/wardenx-{frontend,backend,storage}`
(certbot-managed; ONE certificate lineage `wardenx.chartwarden.cloud`, SANs for the three legacy hosts, expires 2027-01-16);
`.env.production` has no `CHARTWARDEN_DB_NAME`, no `COMPOSE_PROJECT_NAME`, has `MINIO_APP_ACCESS_KEY`; Docker Compose v5.5.0.
Drift worth fixing in Step D: the live vhosts have NO `access_log ... phi_safe` line and `nginx -T` shows no `log_format`,
so request URIs (including query strings) go to the default `/var/log/nginx/access.log`.

### Step 0 - Safety net

Run "Step 0" below (pg_dump, pg_dumpall --globals-only, MinIO mirror, env backup). Also record
`docker compose --env-file .env.production -f compose.yml ps` and `docker volume ls`.

### Step A - Merge (the final-rename PR, LAST among C/D/E)

Despite the letter, this PR merges after Steps C, D and E-or-the-manual-pin, per "Merge order" above. Verify afterwards on the host:
`docker ps` shows the `chartwarden-*` containers, `docker volume ls` the unchanged `wardenx_*` volumes, `grep -c '^CHARTWARDEN_DB_NAME=' .env.production`
prints 1. Downtime: the normal deploy recreate only.

### Step B - GitHub repository rename (DONE: now `Engrace-Hospice/chartwarden`)

The rename has happened. The one coupling is the cosign certificate identity, which embeds `<owner>/<repo>`: releases signed after the rename carry
`.../Engrace-Hospice/chartwarden/...`, releases signed before it carry `.../Engrace-Hospice/wardenx/...`. PR #568 flips the `deploy.sh` default to the
`chartwarden` identity and MUST merge before anything else deploys (otherwise cosign verification fails after the upload and `deploy.sh` restores the
previous release). A rollback to an image signed BEFORE the rename needs a time-boxed opt-in on the host: add to `/opt/chartwarden/.env.production`
`CHARTWARDEN_COSIGN_IDENTITY=https://github.com/Engrace-Hospice/chartwarden/.github/workflows/deploy.yml@refs/heads/main https://github.com/Engrace-Hospice/wardenx/.github/workflows/deploy.yml@refs/heads/main`,
roll back, then REMOVE the line again: an identity that is listed is trusted. Security prerequisite: the org must prevent anyone from recreating a
repository named `wardenx` (or any retired name); keep the GitHub redirect in place by never creating a repo with the old name, and restrict repository
creation to org owners.

### Step C - Host cutover: project, directory, MinIO names (downtime about 2-4 minutes)

PRE-REHEARSAL on the host (Compose v5.5.0; verified only on v5.6.0 locally). Touches nothing of production: unique throwaway
names, own scratch directory, removed afterwards.
```sh
mkdir /tmp/rehearsal && cd /tmp/rehearsal
cat > compose.yml <<'EOF'
name: ${P:-zzrehold}
services:
  a: {image: alpine:3, command: sleep 60, volumes: [d:/d]}
volumes:
  d: {name: "${V:-zzrehold_d}"}
EOF
docker compose up --no-start                      # project zzrehold, creates volume zzrehold_d labelled for it
P=zzrehnew docker compose up --no-start           # flip project, volume name pinned: must succeed and reuse zzrehold_d
docker inspect zzrehnew-a-1 --format '{{range .Mounts}}{{.Name}}{{end}}'    # expect zzrehold_d
P=zzrehnew docker compose down; docker compose down; docker volume rm zzrehold_d; cd / && rm -rf /tmp/rehearsal
```
If the flip errors with a "volume ... was not created by Docker Compose / belongs to project" message, STOP: use `external: true`
volumes or copy the data instead (not covered here). Then dry-run the real file: in a scratch copy of `compose.yml` with the
real env plus the new variables, `docker compose --env-file e -f compose.yml config | grep -E '^name:|    name:'` must show
`name: chartwarden` and volumes `wardenx_*`.

1. Disable `deploy.yml` and `reseed-production.yml` (Actions UI) and make sure none is running.
2. On the host as `deploy`:
   ```sh
   cd /opt/wardenx
   cp .env.production ~/.env.production.pre-infra-cutover && chmod 600 ~/.env.production.pre-infra-cutover
   docker compose --env-file .env.production -f compose.yml down          # NEVER -v: the named volumes hold all data
   docker volume ls | grep wardenx_                                       # all four still listed
   sudo mv /opt/wardenx /opt/chartwarden && sudo ln -s /opt/chartwarden /opt/wardenx
   cd /opt/chartwarden
   [ -z "$(tail -c1 .env.production)" ] || echo >> .env.production   # the file may lack a final newline
   printf '%s\n' 'CHARTWARDEN_VOLUME_PREFIX=wardenx' 'CHARTWARDEN_COMPOSE_PROJECT=chartwarden' \
     'CHARTWARDEN_MINIO_POLICY=chartwarden-app' >> .env.production
   sed -i 's/^MINIO_APP_ACCESS_KEY=.*/MINIO_APP_ACCESS_KEY=chartwarden-app/' .env.production
   docker compose --env-file .env.production -f compose.yml config | grep -E '^name:|    name:'
   #   expect: name: chartwarden, chartwarden_default, chartwarden_scan, volumes wardenx_*-data
   docker compose --env-file .env.production -f compose.yml up -d --no-deps postgres valkey minio clamav
   docker compose --env-file .env.production -f compose.yml run --rm minio-provision   # creates policy chartwarden-app + account
   docker compose --env-file .env.production -f compose.yml up -d --no-deps api worker web docling-worker
   ./smoke.sh
   docker inspect chartwarden-postgres-1 --format '{{range .Mounts}}{{.Name}} {{end}}'   # expect wardenx_postgres-data
   ```
3. In the repo settings set the Actions variable `DEPLOY_DIR=/opt/chartwarden`, then re-enable the workflows and run
   one deploy (or the reseed `inventory` mode) to prove the new path.
4. Keep `/opt/wardenx` (symlink) until one deploy and one reseed have used the new path.

Rollback (any point before step 3): `cd /opt/chartwarden && docker compose --env-file .env.production -f compose.yml down`;
`cp ~/.env.production.pre-infra-cutover .env.production`; `sudo rm /opt/wardenx && sudo mv /opt/chartwarden /opt/wardenx`;
`cd /opt/wardenx && docker compose --env-file .env.production -f compose.yml up -d`; `./smoke.sh`; unset the `DEPLOY_DIR`
variable. The old `wardenx-app` policy and account were never removed, so the restored env authenticates unchanged.

### Step D - Hostnames (no downtime; dual-host, then redirect)

Canonical names proposed (change the three strings and the nginx files if the user prefers others): web
`app.chartwarden.cloud`, api `api.chartwarden.cloud`, storage `storage.chartwarden.cloud`. These sit on the demo
domain (ADR-0088: demo stays `chartwarden.cloud`, single-host, `TENANT_BASE_DOMAIN` unset, until the owner turns its tenant
subdomains on: ADR-0088 Amendment 2026-11-05, `TENANT_EDGE.md`). The `*.chartwarden.com`
wildcard and `admin.`/`app.` hosts of the real environment belong to that separate deployment and its own manifests;
nothing on this host changes for them.

1. DNS (operator): A/AAAA for the three new names to `<production host>`, TTL 300. Keep the old records.
2. nginx on the host (as root), keeping a backup of the old vhosts:
   ```sh
   # from a workstation first: scp -r deploy/production/nginx root@<production host>:/root/nginx-chartwarden
   cp -a /etc/nginx/sites-available /root/nginx-sites-available.pre-infra-cutover
   cd /root/nginx-chartwarden
   install -m 0644 chartwarden-log-format.conf /etc/nginx/conf.d/chartwarden-log-format.conf
   for n in frontend backend storage; do
     install -m 0644 chartwarden-$n.conf /etc/nginx/sites-available/chartwarden-$n.conf
     ln -sfn /etc/nginx/sites-available/chartwarden-$n.conf /etc/nginx/sites-enabled/chartwarden-$n.conf
   done
   nginx -t && systemctl reload nginx
   certbot --nginx -d app.chartwarden.cloud -d api.chartwarden.cloud -d storage.chartwarden.cloud --cert-name chartwarden.cloud
   nginx -t && systemctl reload nginx && certbot renew --dry-run
   ```
   (The legacy vhosts keep serving; the old certificate lineage stays.) This also installs the PHI-safe access-log
   format the live vhosts lack; confirm with `curl -s "https://api.chartwarden.cloud/ready?q=Smith"` and a log line without `?q=`.
3. PRE-FLIP CHECK (before touching `PASSKEY_RP_ID`): every operator/admin account must have a sign-in path that does not need a
   passkey, i.e. a working password plus TOTP, or a platform-admin reset you have verified. Test one real sign-in per operator
   without the passkey first. Rollback for access loss is env-only: set `PASSKEY_RP_ID` / `WEBAUTHN_RP_ID` back to
   `wardenx.chartwarden.cloud` and recreate api/worker/web; the old passkeys work again as long as the old host still serves
   the web app (so do this BEFORE the Step 4 redirect swap, or serve the old host again).
   Env flip in `.env.production`, together, then `docker compose ... up -d --no-deps --force-recreate api worker web`:
   `BETTER_AUTH_URL=https://api.chartwarden.cloud`, `TRUSTED_ORIGINS=https://app.chartwarden.cloud` (add the old origin as a
   second comma-separated entry during the transition if links are still in flight), `STORAGE_PUBLIC_ORIGIN=https://storage.chartwarden.cloud`,
   `M34_INVITATION_ACCEPT_URL=https://app.chartwarden.cloud/tenant-invite`, `FHIR_TOKEN_ENDPOINT_URL=https://api.chartwarden.cloud/fhir/oauth2/token`,
   `PASSKEY_RP_ID` and `WEBAUTHN_RP_ID` = `app.chartwarden.cloud` (ALL existing passkeys stop working, no RP id value
   preserves them; see the Phase 5 warning), and `CHARTWARDEN_SMOKE_APP_URL=https://app.chartwarden.cloud`,
   `CHARTWARDEN_SMOKE_API_URL=https://api.chartwarden.cloud`. List every other occurrence first:
   `grep -n 'wardenx.chartwarden.cloud' .env.production`. Then `./smoke.sh`, log in, upload and download a document.
4. After a successful session, swap the three old vhosts for `nginx/chartwarden-legacy-redirects.conf` (308 to the new hosts,
   uses the old certificate): first install the TLS policy it includes (`sudo install -m 0644 deploy/production/nginx/chartwarden-tls.conf /etc/nginx/snippets/`,
   CW-TX-01: the file includes it instead of certbot's options file, so `nginx -t` fails without it), then remove
   `sites-enabled/wardenx-*`, install that file, `nginx -t && systemctl reload nginx`,
   `curl -sI https://wardenx.chartwarden.cloud/` shows `308` to `app.chartwarden.cloud`. Notify any FHIR/HL7 partner and
   mobile build that holds the old base URL before this step, and tell them the TLS 1.2 suite set is now the four documented
   ECDHE + AEAD suites (a client that offers only AES128-GCM or DHE suites gets a handshake failure instead of the 308). Then `certbot renew --dry-run`: the redirect vhosts keep using the
   legacy lineage `wardenx.chartwarden.cloud` (expires 2027-01-16), whose renewal needs the old names to keep resolving to this
   host and port 80 to answer the ACME challenge (the redirect file's `listen 80` blocks 308 everything, so certbot's
   `--nginx` authenticator injects its challenge location; confirm the dry run passes). If you retire the old DNS names before
   the redirects are retired, the legacy certificate will fail to renew and the redirects will break TLS at expiry.

Rollback: restore `~/.env.production.pre-infra-cutover` values for the keys above, `up -d --force-recreate api worker web`, and
re-link the old vhosts from `/root/nginx-sites-available.pre-infra-cutover`. Old DNS records and certificate are never removed
by this step. Retire the redirects, the old DNS names and the old certificate (`certbot delete --cert-name wardenx.chartwarden.cloud`)
no earlier than 30 days later.

### Step E - Database rename

Separate window, see "Database rename downtime window" at the end. Note: by then `.env.production` holds `CHARTWARDEN_DB_NAME=wardenx` (added by hand per Merge order), so step 5 there means REPLACE that line (a second line would also work
because the last one wins, but keep one).

### Step F - Late cleanup (held until the rollback window closes; one clearly separate change)

- Bucket step 3: drop the `wardenx-*` ARNs from the policy in `compose.yml`, deploy, then on the host
  `mc admin policy detach local wardenx-app --user wardenx-app`, `mc admin user rm local wardenx-app`,
  `mc admin policy rm local wardenx-app`; mirror/remove the legacy buckets per Phase 3.
- Remove the `/opt/wardenx` symlink, the legacy redirects/DNS/certificate (Step D), the `wardenx-*` GHCR packages,
  `_wardenx_migration` view (other owner).

### Step G - Remaining docs follow-up commit (Step B is done) (the host-default flips shipped in the final-rename PR)

Already done by the final-rename PR: compose project/volume-prefix/policy defaults, `smoke.sh` host fallbacks, the `/opt/chartwarden` workflow fallbacks.
Still to do, only once the host and the repository match:

- Repo-name strings: `CLAUDE.md` and `AGENTS.md` (copy verbatim) line "Issue tracker: ... `Engrace-Hospice/wardenx`", `.github/ISSUE_TEMPLATE/config.yml`
  line 4 (the `blob/develop` link), `deploy/production/README.md` rollback image examples, `docs/START_PROJECT.md` clone URLs,
  `docs/architecture/CHARTWARDEN_OPS_RUNBOOK_v0.1.md` cosign identities. Leave `fabwebdev/wardenx` (a different, pre-migration
  repository) and dated history/audit documents alone. The `deploy.sh` default identity is already `.../chartwarden/...` (#568); make sure `CHARTWARDEN_COSIGN_IDENTITY` is NOT set on the host's `.env.production`
  except during a rollback to a pre-rename image (Step B).
- Optionally the MinIO audit-webhook suffix and root user (see table); only together with a planned MinIO recreate.

The numbered Phases below are the detailed reference for each area; where they disagree with the plan above, the plan above wins.

## Phase 2 - GitHub repo rename `Engrace-Hospice/wardenx` -> `Engrace-Hospice/chartwarden`

Downtime: none for the running app. CI is unusable between the rename and the identity change (below),
so do not merge to `main` during the window.

Preconditions: no deploy running; no open release; org-owner rights; `gh auth status` ok.

Status: the rename is DONE (the repository is `Engrace-Hospice/chartwarden`). What follows is the record plus the still-relevant coupling.

Important coupling: the cosign certificate identity embeds `<owner>/<repo>`. Signatures made BEFORE the
rename carry `.../Engrace-Hospice/wardenx/...`; signatures made AFTER carry `.../chartwarden/...`.
`deploy.sh` trusts only the identities in `CHARTWARDEN_COSIGN_IDENTITY` (env or `.env.production`), default (after #568) the
`.../chartwarden/...` one only, and also checks the certificate's repository claim. So:

1. PR #568 (default identity -> `chartwarden`) must be merged before the next deploy. Without it `deploy.sh` rejects the new signatures after the upload
   and restores the previous release.
2. Rename (done; GitHub keeps web + git redirects, but NOT Actions OIDC claims):
   `gh api -X PATCH repos/Engrace-Hospice/wardenx -f name=chartwarden`
3. Update local remotes everywhere: `git remote set-url origin git@github.com:Engrace-Hospice/chartwarden.git`.
4. A rollback to an image signed before the rename needs `CHARTWARDEN_COSIGN_IDENTITY` set to include the old `.../wardenx/...` identity as a
   time-boxed opt-in (Step B), removed afterwards. The release job's own `cosign verify` uses `${GITHUB_REPOSITORY}` and needs no edit. The VPS
   `deploy.sh` is re-uploaded on every deploy, so no VPS edit is needed.
5. Update repo references: `gh` issue-tracker docs (`docs/agents/issue-tracker.md`, another owner),
   `CLAUDE.md`/`AGENTS.md` (verbatim copies), badges, `.archon/workflows`, branch protection / required
   status checks (re-save, check names are unchanged), GitHub Environments `production` (kept on rename),
   Actions secrets (kept), self-hosted runner registration URL (runner keeps working via redirect;
   re-register if it logs "repository not found": `./config.sh remove` then `./config.sh --url
   https://github.com/Engrace-Hospice/chartwarden --token <new>`), Dependabot/other integrations, and
   any external link to `ghcr.io/engrace-hospice/wardenx*`.
6. GHCR package -> repo links: new packages built from the renamed repo link via the
   `org.opencontainers.image.source` label that `deploy.yml` now sets on every build; old `wardenx*` packages stay linked to the renamed repo.

Verification: `gh repo view Engrace-Hospice/chartwarden`; push a no-op commit to a branch and confirm CI
starts; after the first `main` release, `cosign verify ghcr.io/engrace-hospice/chartwarden@<digest>
--certificate-identity <new identity> --certificate-oidc-issuer https://token.actions.githubusercontent.com`.

Rollback of the rename (not planned): `gh api -X PATCH repos/Engrace-Hospice/chartwarden -f name=wardenx`, revert the identity
commit. Caveat: do NOT create a new repo named `wardenx` in the org after renaming; it would break the
old-name redirect.

## Phase 3 - MinIO buckets (data movement; buckets cannot be renamed)

Downtime: only if you want zero risk of lost writes. Platform buckets are written rarely
(terminology releases); `wardenx-readiness` is an ephemeral probe. `tenant-*` buckets are NOT renamed and
NOT touched. Cut over (mirror, then deploy the code switch) in a short write freeze (stop `worker`) or accept re-running the sync.

Bucket inventory (code/config references):

| Bucket | Where it is referenced |
| --- | --- |
| `chartwarden-platform-terminology` (was `wardenx-platform-terminology`; code switched in step 2) | `apps/backend/src/modules/38-terminology/jobs/platform-objects.ts` (`DEFAULT_PLATFORM_BUCKET`, overridable via env `TERMINOLOGY_PLATFORM_BUCKET`); `apps/backend/src/index.ts` (`TERMINOLOGY_PLATFORM_BUCKET`, ~3986); `apps/backend/src/modules/22-documents/access-log/minio-access-log.test.ts` |
| `chartwarden-readiness` (was `wardenx-readiness`; code switched in step 2) | `apps/backend/src/index.ts` (`READINESS_PROBE_BUCKET`) |
| `wardenx-*` IAM scope | REMOVED in step 3 (`compose.yml` minio-provision policy now allows `tenant-*` and `chartwarden-*` only) |
| Policy / account names | `wardenx-app` (policy and `MINIO_APP_ACCESS_KEY` default in `deploy.sh` and `.env.production.example`), `wardenx-minio-admin` (root user) |
| Audit webhook target id | `compose.yml` `MINIO_AUDIT_WEBHOOK_*_wardenx` (suffix is the target name) |
| Docs | `deploy/production/README.md`, `docs/` (other owner) |

Order of the bucket change (production holds only `tenant-*` buckets today; neither `wardenx-platform-terminology` nor
`wardenx-readiness` exists on disk, so no data copy is needed unless a terminology release has been uploaded since):
1. Policy PR (additive, done first): the `wardenx-app` policy in `compose.yml` also allows `chartwarden-*` (done; after step 3 the
   policy holds only `tenant-*` and `chartwarden-*`, confirm with `mc admin policy info local wardenx-app`).
2. DONE (code PR, after step 1 was live): `DEFAULT_PLATFORM_BUCKET` / `READINESS_PROBE_BUCKET` switched to the new names.
   Neither creates a bucket: the readiness probe treats 404 (missing bucket) as healthy; the terminology store fails on a
   missing bucket, so `chartwarden-platform-terminology` is a MANUAL prerequisite: nothing creates it (not minio-provision),
   run `mc mb local/chartwarden-platform-terminology` before the first terminology upload/read.
   A deployment already holding releases in the old bucket MUST mirror them (procedure below); after step 3 the old bucket
   cannot be used as a fallback (see the step 3 note).
3. DONE (cleanup PR): the `wardenx-*` ARNs were dropped from the policy (kept: `tenant-*`, `chartwarden-*`; the readiness
   probe's `s3:ListBucket` on `chartwarden-readiness` is covered by `chartwarden-*`). Verified read-only on production first:
   `/data` held only `tenant-*` buckets, no `wardenx-*` on disk or in `.minio.sys/buckets`, no `TERMINOLOGY_PLATFORM_BUCKET`
   override in `.env.production`, no old-name references in api logs. Rollback: re-add `"arn:aws:s3:::wardenx-*"` /
   `"arn:aws:s3:::wardenx-*/*"` to the two `Resource` arrays in `compose.yml` and redeploy (policy is re-applied each deploy).
   Renaming the policy/account (`wardenx-app`) is left to the infra rename and is not part of this step.

The copy procedure below is only for a deployment that still holds data in `wardenx-platform-terminology` (production does
not); run it with the MinIO root `mc` alias. The app account no longer has access to `wardenx-*`, so
`TERMINOLOGY_PLATFORM_BUCKET=wardenx-platform-terminology` is no longer a working fallback.

Procedure (on the VPS; `mc` alias `local` points at the MinIO root):

```sh
cd /opt/wardenx
# 1. Record old settings to recreate (versioning, lifecycle, policy, notifications, quota, tags, encryption)
for b in wardenx-platform-terminology wardenx-readiness; do
  echo "== $b"; mc version info local/$b; mc ilm rule ls local/$b; mc anonymous get local/$b
  mc event ls local/$b; mc quota info local/$b; mc encrypt info local/$b; mc tag list local/$b
done
# 2. Create new buckets with the same settings
mc mb local/chartwarden-platform-terminology
# re-apply versioning / ilm / quota / encrypt / anonymous policy exactly as recorded above
# (bucket policies and event/webhook notifications are per-bucket and are NOT copied by mirror)
# 3. Copy data (preserves metadata and versions are NOT copied unless --preserve and versioning on)
mc mirror --preserve --overwrite local/wardenx-platform-terminology local/chartwarden-platform-terminology
# 4. Verify
mc diff local/wardenx-platform-terminology local/chartwarden-platform-terminology   # expect no output
mc du local/wardenx-platform-terminology; mc du local/chartwarden-platform-terminology
# 5. Switch: the code already uses the new names (step 2) and the policy already allows them; re-run the mirror once more, then smoke
```

Verification: terminology release job reads/writes the new bucket; `GET /api/ready` (readiness probe)
healthy; MinIO audit webhook still posts to `/api/v1/webhooks/minio/access-log` for the new bucket (historical: that path is
removed, the sender now posts to `/api/v1/webhooks/object-store/access-log`)
(`mc admin config get local audit_webhook`; the webhook target is server-wide, buckets need no per-bucket
hook). Keep the old buckets read-only for at least one release cycle; delete only after the operator
confirms (`mc rb --force local/wardenx-platform-terminology`). Rollback: revert the code change AND re-add the
`wardenx-*` policy ARNs (step 3 rollback above), otherwise the app cannot reach the old buckets; old buckets are untouched. Renaming the policy `wardenx-app` or the webhook target suffix is optional and
restarts/reconfigures MinIO (brief downtime); do it last, or leave as-is (internal names, never user-facing).

## Phase 4 - VPS directory `/opt/wardenx` -> `/opt/chartwarden`

Downtime: about one `docker compose up` cycle (30-120 s) if you move the directory while containers run
with bind mounts (`/opt/wardenx/clamav/clamd.conf`). The ordered procedure is Step C above; this section is the reference.

Repository references to `/opt/wardenx` are already `/opt/chartwarden` in the final-rename PR (workflows, scripts, `bootstrap-vps.sh`, `README.md`). Host-side
references are yours to change after the move: `/etc/sudoers.d` entries and the deploy user's allowed Docker Compose
commands (they name `/opt/wardenx`), any cron/systemd units, log/backup paths (`CREDENTIALS.production.md`).

Procedure (the real directory becomes `/opt/chartwarden`; the `/opt/wardenx` symlink keeps old host-side references working. The reverse layout is refused by the preflight):

```sh
ssh <deploy account>@<production host>
cd /opt/wardenx && docker compose --env-file .env.production -f compose.yml ps   # note healthy state
sudo systemctl stop <runner or cron that deploys> || true        # make sure no deploy runs
sudo mv /opt/wardenx /opt/chartwarden
sudo ln -s /opt/chartwarden /opt/wardenx                          # old path still works
cd /opt/chartwarden
docker compose --env-file .env.production -f compose.yml up -d --force-recreate    # force: a moved bind-mount path (clamav) is not always detected as a change
./smoke.sh   # or: bash smoke.sh
```

Then (and only then) merge the final-rename PR, per "Merge order". Remove the symlink
(`sudo rm /opt/wardenx`) only after one successful deploy and one reseed dry run use the new path.
Compose caveat: the project name (`CHARTWARDEN_COMPOSE_PROJECT`, default `chartwarden`) drives container and network names.
The data volumes are pinned by explicit `name:` (`CHARTWARDEN_VOLUME_PREFIX`), so flipping the project to `chartwarden`
while `CHARTWARDEN_VOLUME_PREFIX=wardenx` keeps the existing `wardenx_*` volumes: no copy. Flipping the project WITHOUT
setting the prefix first would create new, empty `chartwarden_*` volumes and orphan the data, so the prefix goes first (Step C).
Rollback: `sudo rm /opt/wardenx && sudo mv /opt/chartwarden /opt/wardenx`, `up -d`.

## Phase 5 - Hostnames, DNS, TLS, nginx

Current hosts: `wardenx.chartwarden.cloud` (web), `be082026.wardenx.chartwarden.cloud` (api),
`storage.wardenx.chartwarden.cloud` (S3). Target names are the operator's choice (for example
`app.chartwarden.cloud`); the host list below is parameterised.

Downtime: none if the old hosts keep serving until cutover (dual-host). Users are logged out and passkeys
break unless handled, see the warnings.

WARNINGS (not reversible by DNS alone):

- `PASSKEY_RP_ID` / `WEBAUTHN_RP_ID` (`.env.production`): a WebAuthn credential is bound to the exact RP id it was
  registered under (today `wardenx.chartwarden.cloud`). A browser only accepts an RP id that is a registrable suffix of the
  page's domain, and `wardenx.chartwarden.cloud` is not a suffix of `app.chartwarden.cloud`, so NO RP id value carries the
  existing passkeys to the new host (a parent-domain id such as `chartwarden.cloud` is valid for the new host but is a
  different id from the registered one, so those credentials still fail). Every existing passkey must be re-enrolled; the
  only way to keep them is to keep serving the web app on the old host. Run the pre-flip check in Step D.3.
- `BETTER_AUTH_URL`, `TRUSTED_ORIGINS`, `STORAGE_PUBLIC_ORIGIN`, `M34_INVITATION_ACCEPT_URL`,
  `FHIR_TOKEN_ENDPOINT_URL`, `CORS` lists: changing the origin invalidates cookies scoped to the old host
  (sessions) and presigned URLs. Mobile deep link `wardenx://` and wire names are a different owner.

Procedure:

1. DNS: add A/AAAA records for the new hosts to `<production host>` (TTL 300). Keep the old records.
2. TLS: `sudo certbot certonly --nginx -d <new-web> -d <new-api> -d <new-storage>` (or add SANs to the
   existing certificate with `--expand`). Confirm `certbot renew --dry-run`.
3. nginx: `bootstrap-vps.sh` installs `nginx/chartwarden-*.conf` to `/etc/nginx/sites-available/` and the
   `chartwarden_phi_safe` log format (the procedure that actually applies is Step D). Add the new hosts as additional `server_name` values (or run
   `FRONTEND_DOMAIN=... BACKEND_DOMAIN=... STORAGE_DOMAIN=... sudo ./bootstrap-vps.sh`, which sed-rewrites the
   hostnames; it overwrites vhosts certbot edited in place, so never run it on a live host, see `README.md` "TLS policy"), `nginx -t && systemctl reload nginx`. The repo files and format are already renamed; if you rename a live vhost,
   change the file, the `ln -sfn`, the `access_log` path and the format name together, `nginx -T | grep phi_safe`, and keep log rotation (`logrotate`) and any log shipper in sync.
4. Env: update the variables above in `.env.production` (the `smoke.sh` fallbacks and `.env.production.example` already name the new hosts); `docker compose up -d --force-recreate api worker web`.
5. Cut over web clients/links; keep the old hosts as 301 redirects for at least 30 days (staff bookmarks,
   emailed invitation links, FHIR/HL7 partners that hold the old base URL: notify first).

Verification: `curl -sI https://<new-web>`, `/api/health` and `/api/ready` on the new API host, `openssl
s_client -connect <host>:443 -servername <host> | openssl x509 -noout -subject -dates`, login and presigned
upload/download through the new storage host, `./smoke.sh` with `CHARTWARDEN_SMOKE_APP_URL` /
`CHARTWARDEN_SMOKE_API_URL` set to the new hosts. Rollback: point env back to the old hosts, `up -d`; the old
records and certificate were never removed.

## Explicitly NOT renamed (by design)

- Postgres database name `wardenx` (renamed in "Phase 2 operator windows", Window 2; parameterized by `CHARTWARDEN_DB_NAME`; the compose/script default is now `chartwarden`, and the host's `.env.production` carries the explicit value; the former pin code in `deploy.sh`/`reseed-demo.sh` is gone, replaced by the PREFLIGHT in "Merge order"), applied migration SQL, legacy function names
  (renaming a database requires dropping connections and updating every `DATABASE_*_URL`; applied-migration
  checksums forbid editing SQL). The `wardenx_destruction` role alias was dropped by migration 1142.
- The `_wardenx_migration` ledger IS renamed to `_chartwarden_migration` (by `scripts/db/migrate.ts`
  `ensureLedger`). The `_wardenx_migration` compat view is gone: `ensureLedger` drops it if present (only ever a
  view, never a table); the one-time table rename remains for a database that still has the legacy table.
  A rollback to a pre-#545 image must skip its migration step: that runner's `CREATE TABLE IF NOT EXISTS
  _wardenx_migration` would now create an EMPTY legacy table and try to replay the chain. If it ran, stop and
  drop the empty `_wardenx_migration` table it created before running the new runner again (otherwise the new
  runner throws "both are tables"). Migrations 1139/1142/1143 already make app-level rollback of that age
  unsupported.
- The `wardenx_*` data VOLUME names: the project/containers/networks are renamed (Step C); the volumes kept their names via `CHARTWARDEN_VOLUME_PREFIX=wardenx` until the copy in "Phase 2 operator windows", Window 2 (Docker cannot rename volumes).
- Wire names (metrics, cookies, HL7, `wardenx://`, `/_wardenx-internal/*`): other owner.
- The `wardenx-demo` organization slug and `*@wardenx.local` demo accounts: now `chartwarden-demo` / `*@chartwarden.local` in the seed. Done: the production reseed (`reseed-production.yml`) of 2026-10-22 removed the legacy org and its identities.

## Database rename downtime window (`wardenx` -> `chartwarden`)

The database name is read from `CHARTWARDEN_DB_NAME` (default `chartwarden`; the host's explicit `wardenx` pin overrides it until this window) by `compose.yml`
(`POSTGRES_DB`, the `pg_isready` healthcheck, every `DATABASE_*_URL` built in compose),
`reseed-demo.sh` and `deploy.sh`, which both fail fast (exit 64) unless the value matches
`^[a-z_][a-z0-9_]*$`. Compose project `chartwarden` and the `wardenx_*`
volumes (via `CHARTWARDEN_VOLUME_PREFIX=wardenx`) stay as they are. Estimated downtime: 5-10 minutes. Execute only with the user's go-ahead.

Note: `POSTGRES_DB` only matters on first init of an empty data volume; the existing cluster keeps its
database, so the rename below is what actually changes it.

1. Safety net: Step 0 above (`pg_dump` + `pg_dumpall --globals-only`, MinIO mirror, env backup).
2. Disable `deploy.yml` (Actions UI) and make sure no deploy is running; no merges to `main` meanwhile.
3. Stop the app containers so nothing holds a connection:
   `docker compose --env-file .env.production -f compose.yml stop api worker web`
   (also any `seed-api`/`docling-worker` profile containers that are running).
4. Rename (needs zero connections to the target database; connect to `postgres`, not `wardenx`):
   ```sh
   docker compose --env-file .env.production -f compose.yml exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c \
     "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'wardenx' AND pid <> pg_backend_pid();" -c \
     "ALTER DATABASE wardenx RENAME TO chartwarden;"
   ```
5. In `.env.production`, together: add `CHARTWARDEN_DB_NAME=chartwarden` (unquoted, no trailing comment, LF line
   endings: `deploy.sh` reads it with a strict `sed` and exits 64 on anything else) and change the database path of every
   whole-URL value (`.../wardenx` -> `.../chartwarden`) such as `DATABASE_URL`, `DATABASE_ADMIN_URL`,
   `DATABASE_PLATFORM_URL`, `DATABASE_DESTRUCTION_URL`, `PROVISION_DATABASE_URL` if present. Compose-built URLs follow
   the variable on their own; whole URLs in the file do not. Check with
   `docker compose --env-file .env.production -f compose.yml config | grep -E '/(wardenx|chartwarden)$'`.
6. `docker compose --env-file .env.production -f compose.yml up -d`, then `./smoke.sh`. Re-enable `deploy.yml`
   only after smoke is green.
7. Update the remaining hardcoded names in a follow-up: `scripts/m36-restore-drill.ts` reads the same variable;
   `docs/architecture/CHARTWARDEN_OPS_RUNBOOK_v0.1.md` pgbouncer example is illustrative.

Rollback: stop api/worker/web, terminate backends, `ALTER DATABASE chartwarden RENAME TO wardenx;`, restore
`.env.production` from the backup (or remove `CHARTWARDEN_DB_NAME` and revert the URLs), `up -d`, `./smoke.sh`.
If the rename itself failed, nothing changed: just restart the containers. Last resort: restore the Step 0 dump.

<!-- BEGIN DB-RENAME ADDENDUM (owner: refactor/rename-db-name-dev-items; the infra agent need not edit between these markers) -->
## Database rename: ordered procedure and what changes at the same moment

This addendum is the authoritative procedure; where the shorter section above differs, this one wins.

State of the code: every default is `chartwarden` (root `docker-compose.yml`, `.env.example`, `drizzle.config.ts`,
`scripts/db/wait-for-postgres.ts`, `scripts/m36-restore-drill.ts`, CI databases, and, since the final-rename PR, `deploy/production/**`).
`deploy.sh` and `reseed-demo.sh` no longer append a `wardenx` pin. A production host whose database is still `wardenx` is kept on it ONLY by an
explicit `CHARTWARDEN_DB_NAME=wardenx` line in `.env.production` (Merge order step 2); `preflight.sh` refuses an existing stack without the key and
refuses a running cluster that lacks the configured database.

Downtime ~5-10 min. Run only with the user's go-ahead.

1. Step 0 safety net: `pg_dump -d wardenx`, `pg_dumpall --globals-only`, MinIO mirror, copy of `.env.production`.
2. DISABLE `deploy.yml` and `reseed-production.yml` in the Actions UI, and hold merges to `main`. This is mandatory,
   not tidiness: any `deploy.sh` run during the window would start against the old name (`wardenx`) or fail the preflight
   half-way, racing the rename.
3. Stop `api`, `worker`, `web` and any `seed-api` / `docling-worker` / `provision-gateway` containers. Check
   `SELECT pid, usename, application_name FROM pg_stat_activity WHERE datname = 'wardenx';` is empty.
4. Connect to the `postgres` maintenance DB (not `wardenx`), `pg_terminate_backend` leftovers, then
   `ALTER DATABASE wardenx RENAME TO chartwarden;` (fails and changes nothing if a connection remains).
5. In `.env.production`, in the same minute: SET OR REPLACE the single existing `CHARTWARDEN_DB_NAME` line so it
   reads `CHARTWARDEN_DB_NAME=chartwarden` (unquoted, no trailing comment, LF endings). Never add a second line:
   `deploy.sh` reads it with `sed -n ... | tail -n 1` and compose takes one value. If the key is absent, add it (with a newline guard). Also change `/wardenx` to `/chartwarden` in every whole `DATABASE_*_URL` and
   `PROVISION_DATABASE_URL` value. Verify: `grep -c '^CHARTWARDEN_DB_NAME=' .env.production` prints 1 and
   `docker compose --env-file .env.production -f compose.yml config | grep -E '/(wardenx|chartwarden)$'` shows
   only `chartwarden`.
6. `docker compose ... up -d`, then `./smoke.sh`. Re-enable the workflows only after smoke is green.
7. Defaults in `deploy/production/**` are already `chartwarden`; nothing to flip. The explicit value from step 5 is the only DB-name pin.

Facts to carry into the window:

- The `_wardenx_migration` view and the `_chartwarden_migration` ledger live INSIDE the database, so they travel
  with `ALTER DATABASE ... RENAME`. `scripts/db/migrate.ts` is unchanged by this PR (the compat view stays for
  rollback of the previous release's runner; drop it in a later cleanup).
- Roles are cluster-global and already `chartwarden_*` (migration 1139); the rename touches no roles, grants, RLS
  policies or the `app.org_id` GUC. Production role passwords are unchanged (the dev password rename applies to the
  local compose stack only).
- pgBackRest is cluster-level, has no database name in `ops/pgbackrest/pgbackrest.conf.template`, and its stanza is
  already `chartwarden_*`. Take a fresh full backup after the rename anyway. Logical dumps restore into a database of
  any name; the m36 restore drill reads `CHARTWARDEN_DB_NAME` (default now `chartwarden`).
- `ALTER DATABASE ... SET` settings move with the database. External monitors naming the database (postgres_exporter
  DSN, Grafana data source, a pgbouncer `[databases]` section) are not in this repo: update them in the same minute.

Rollback (any point up to step 6): keep the workflows disabled, stop api/worker/web, terminate backends,
`ALTER DATABASE chartwarden RENAME TO wardenx;`, then SET `CHARTWARDEN_DB_NAME=wardenx` in `.env.production`
(restoring the step-0 copy also works). Never remove the key: the default is `chartwarden`, and the preflight refuses an existing stack without it. Then `up -d`, `./smoke.sh`. If the rename itself failed nothing changed: just restart
the containers. Last resort: restore the step-0 dump into a fresh `wardenx` database.

Verification after step 6: `psql -U postgres -d postgres -c '\l'` lists `chartwarden` and not `wardenx`;
`SELECT count(*) FROM _chartwarden_migration;` equals the pre-window count; `/api/health` and `/api/ready` green;
one demo sign-in.
<!-- END DB-RENAME ADDENDUM -->

## Phase 2 operator windows (remaining live `wardenx` names) - DO NOT RUN before the PR `chore/infra-rename-phase-2` is merged

Authoritative for the windows below; where an older section disagrees (Step D/E/F, "Explicitly NOT renamed", the DB-rename addendum), this one
wins. Observed on the host after the `/opt/chartwarden` cutover (2026-10-21): containers, project and network are already `chartwarden`,
`/opt/wardenx` is a symlink, and `.env.production` pins `CHARTWARDEN_VOLUME_PREFIX=wardenx` and `CHARTWARDEN_DB_NAME=wardenx`. Nothing here is
automated; every step names its read-only check and its rollback. Execute only with the user's go-ahead.

### Inventory: what is left, what code does, what only the operator can do

| # | Item (live value -> target) | In the PR | Operator only |
| --- | --- | --- | --- |
| 1 | Volumes `wardenx_{postgres,valkey,minio,clamav}-data` -> `chartwarden_*` | `volumes-copy.sh` (copy + verify, never deletes); preflight accepts every intermediate state and refuses a half-copied set (postgres moved, minio not) | Window 2 |
| 2 | Database `wardenx` -> `chartwarden` | order fixed so the rename runs on the COPIED volume (the old volume keeps `wardenx`: rollback needs no ALTER); preflight already checks `pg_database` | Window 2 |
| 3 | `/opt/wardenx` symlink | preflight accepts "no `/opt/wardenx`" (covered by the layout rule, unchanged) | Window 3 (`sudo rm /opt/wardenx`) |
| 4 | Hostnames `wardenx.` / `be082026.wardenx.` / `storage.wardenx.chartwarden.cloud` -> `app.` / `api.` / `storage.chartwarden.cloud` | nothing new needed: nginx vhosts, `.env.production.example`, `bootstrap-vps.sh`, `smoke.sh` fallbacks and the legacy 308 file ALREADY name these targets (the storage target was already `storage.chartwarden.cloud`) | DNS, TLS certificate, nginx install, env flip, passkey re-enrolment (Window 1) |
| 5 | nginx site names `wardenx-{frontend,backend,storage}` -> `chartwarden-*` | repo files already named `chartwarden-*` | Window 1 (install new, swap old for redirects) and Window 3 (delete old) |
| 6 | MinIO `wardenx-app` account/policy; `wardenx-minio-admin` root user; webhook target id | the new account `chartwarden-app` + policy already exist on the host; the compose webhook target id is now `chartwarden`; the template root user is `chartwarden-minio-admin` | Window 2 (root user, optional) and Window 3 (remove legacy account/policy) |
| 7 | Postgres roles `wardenx_app`, `wardenx_destruction`, ... | NOTHING TO DO: already renamed by migration `1139` (ten roles, SCRAM-safe, idempotent, MD5-guarded); the `wardenx_destruction` alias was dropped by `1142`, the functions renamed by `1143`; `compose.yml` already connects as `chartwarden_app` / `chartwarden_platform_login` / `chartwarden_destruction_login`. No second migration was written (it would be a no-op). | read-only check below |

Read-only check for item 7 on the host (if the first query prints a row, STOP and report; do not rename by hand):
```sh
cd /opt/chartwarden
docker compose --env-file .env.production -f compose.yml exec -T postgres psql -U postgres -d postgres -tAc \
  "SELECT rolname FROM pg_roles WHERE rolname ~ '^wardenx' ORDER BY 1"          # expect: no rows
docker compose --env-file .env.production -f compose.yml exec -T postgres psql -U postgres -d postgres -tAc \
  "SELECT rolname FROM pg_roles WHERE rolname ~ '^chartwarden' ORDER BY 1"      # expect chartwarden_app, chartwarden_*_login, ...
```
`ALTER ROLE ... RENAME` and passwords (PostgreSQL docs, ALTER ROLE): the rename clears an MD5 verifier (the role name is the MD5 salt) and leaves a
SCRAM-SHA-256 verifier intact. 1139 refuses to run if a `wardenx_*` role still has an MD5 verifier. The private-container rehearsal confirms the
migrated `chartwarden_app` and the provisioned `*_login` roles hold SCRAM verifiers and still log in after a database rename.

### Recommended order and downtime

| Window | Content | Downtime | Earliest |
| --- | --- | --- | --- |
| 0 | Merge this PR (CI deploy runs normally). Its only runtime effect is the MinIO audit-webhook target id (`..._wardenx` -> `..._chartwarden`), which makes compose recreate `minio` once | MinIO restarts, about 10-30 s | any quiet hour, before Window 2 |
| 1 | Hostnames: DNS, certificate, new vhosts, env flip, soak, then 308 swap | none for the app; at the env flip ALL users are signed out and ALL passkeys must be re-enrolled (Step D.3) | after Window 0 |
| 2 | Volumes + database (+ MinIO root user, optional) in one stop of the stack | about 10-20 min (backup + copy; copy time scales with `docker system df -v` size of the four volumes, measure first) | after Window 1 has soaked; do not combine with the passkey flip |
| 3 | Cleanup | none | 14 days after Window 2 (volumes, MinIO account, symlink); 30 days after the 308 swap (hostnames, certificate) |

Why this order: hostnames are independent and reversible by DNS/env. The volume copy and the database rename share one downtime window because the copy
needs the stack stopped anyway and the rename needs zero connections. Both run on the COPY, so the old volumes stay pristine as the rollback.

### Window 0 - merge

1. Local gates green (`bun run build`, `typecheck`, `arch:fitness`, non-live tests, `check:boot:platform`).
2. Merge. The auto-deploy runs `preflight.sh` (now with the object-store volume check) and recreates `minio` for the renamed webhook id.
3. Verify (read-only): `docker ps` all healthy, `./smoke.sh`, MinIO logs / `mc admin config get local audit_webhook` show target `chartwarden` and exactly ONE audit_webhook target (a stale `wardenx` target set via `mc admin config set` would double-deliver events).
4. Copy the helper to the host once (the deploy workflow does not upload it): `scp deploy/production/volumes-copy.sh <deploy account>@<production host>:/opt/chartwarden/`, and make sure its helper image is cached (it refuses otherwise): `docker pull alpine:3` on the host.

Rollback: revert the PR; the next deploy restores the old target id (`minio` restarts once more).
Note: `compose.yml` pins `image: minio/minio:latest` for `minio` and `minio-provision`, and `docker pull minio/minio` is denied from at least some networks
today (checked from a workstation, 2026-10-21). The host runs from its cached image: do not `docker image prune -a` / `docker rmi` it, and treat a
move to a pinned, mirrored image as a separate change.

### Window 1 - hostnames (no downtime)

Targets: `app.chartwarden.cloud` (web), `api.chartwarden.cloud` (api), `storage.chartwarden.cloud` (S3).
Verified by grep: no application code hardcodes these hosts (`apps/` and `packages/` carry them only as test fixtures). Runtime hosts come from
`BETTER_AUTH_URL`, `TRUSTED_ORIGINS` (also the CORS allow-list, `resolveWebTrustedOrigins`), `STORAGE_PUBLIC_ORIGIN` (also `MINIO_PUBLIC_ENDPOINT`,
derived in compose), `M34_INVITATION_ACCEPT_URL`, `FHIR_TOKEN_ENDPOINT_URL`, `PASSKEY_RP_ID` / `WEBAUTHN_RP_ID`, and optionally `WEB_APP_URL` (falls back
to `BETTER_AUTH_URL` when unset: check `grep WEB_APP_URL .env.production`). Session cookies are host-only (no cross-subdomain cookies), the SPA CSP's
`connect-src` is `'self' wss: https:` (the storage origin is reached directly by the verified upload), and the demo has `TENANT_BASE_DOMAIN` unset (ADR-0088), so ADR-0049 tenant-subdomain parsing is inactive and `app.`/`api.`/`storage.`
are not read as tenant slugs. If `TENANT_BASE_DOMAIN` is ever set to `chartwarden.cloud`, those three labels would first have to be reserved.

Only the operator can do:
- DNS: `A <production host>` (plus `AAAA` if `dig +short AAAA wardenx.chartwarden.cloud` returns one) for `app.`, `api.`, `storage.chartwarden.cloud`, TTL 300. Keep the legacy records.
- TLS: certbot HTTP-01 needs the names to resolve to this host first; one new lineage with three SANs (below). The legacy lineage stays.
- Notify FHIR/HL7 partners and any mobile build holding the old base URL; plan passkey re-enrolment (Step D.3 pre-flip check is mandatory).

Sequence (as root on the host):
```sh
# workstation first: scp -r deploy/production/nginx root@<production host>:/root/nginx-chartwarden
getent hosts app.chartwarden.cloud api.chartwarden.cloud storage.chartwarden.cloud    # all three must resolve to this host
mkdir -p /root/nginx-legacy-vhosts && cp -a /etc/nginx/sites-available /root/nginx-sites-available.pre-phase2
cd /root/nginx-chartwarden
install -m 0644 chartwarden-log-format.conf /etc/nginx/conf.d/chartwarden-log-format.conf
for n in frontend backend storage; do
  install -m 0644 chartwarden-$n.conf /etc/nginx/sites-available/chartwarden-$n.conf
  ln -sfn /etc/nginx/sites-available/chartwarden-$n.conf /etc/nginx/sites-enabled/chartwarden-$n.conf
done
nginx -t && systemctl reload nginx          # legacy vhosts keep serving; the new ones answer on port 80
certbot --nginx -d app.chartwarden.cloud -d api.chartwarden.cloud -d storage.chartwarden.cloud --cert-name chartwarden.cloud
nginx -t && systemctl reload nginx && certbot renew --dry-run
```
Read-only verification before any env change: `curl -sI https://app.chartwarden.cloud/`, `curl -s https://api.chartwarden.cloud/api/health`,
`curl -sI https://storage.chartwarden.cloud/minio/health/live`,
`openssl s_client -connect app.chartwarden.cloud:443 -servername app.chartwarden.cloud </dev/null | openssl x509 -noout -subject -dates`,
and the PHI-safe log check from Step D.2.

Env flip (one edit session, no duplicate keys): the keys listed above plus `CHARTWARDEN_SMOKE_APP_URL` and `CHARTWARDEN_SMOKE_API_URL`; keep the old
origin as a second `TRUSTED_ORIGINS` entry during the soak. Afterwards `grep -n 'wardenx.chartwarden.cloud' .env.production` must print nothing but that
transition entry, then `docker compose ... up -d --no-deps --force-recreate api worker web` and `./smoke.sh`, one sign-in, one upload + download.

Redirect swap (after a soak of at least a few days; this also retires the live `wardenx-*` vhost names, item 5):
```sh
ls -l /etc/nginx/sites-enabled/ | grep wardenx          # expect wardenx-frontend, wardenx-backend, wardenx-storage
for n in frontend backend storage; do mv /etc/nginx/sites-enabled/wardenx-$n /root/nginx-legacy-vhosts/enabled-wardenx-$n; done   # files and symlinks alike
install -m 0644 /root/nginx-chartwarden/chartwarden-legacy-redirects.conf /etc/nginx/sites-available/chartwarden-legacy-redirects.conf
ln -sfn /etc/nginx/sites-available/chartwarden-legacy-redirects.conf /etc/nginx/sites-enabled/chartwarden-legacy-redirects.conf
nginx -t && systemctl reload nginx                      # if -t fails, do the rollback below BEFORE any reload
curl -sI https://wardenx.chartwarden.cloud/ | head -3   # expect 308 -> https://app.chartwarden.cloud/
certbot renew --dry-run
```
Immediately after the swap: remove the transition old origin from `TRUSTED_ORIGINS` (it is a CORS/CSRF allow-list entry; it must not outlive the old DNS), `up -d --no-deps --force-recreate api worker web`, and confirm `grep -c 'wardenx.chartwarden.cloud' .env.production` prints 0. This is a hard precondition for deleting any legacy DNS record. During the soak the live `wardenx-*` vhosts still log full request URIs (they lack the PHI-safe format): keep the soak short and rotate/scrub their `/var/log/nginx` logs after the swap.
The redirect is a 308 (not 301) on purpose: it keeps the method and body of redirected POST/PUT calls (API clients, FHIR/HL7), which a 301 does not
guarantee; browsers treat both as permanent. Presigned storage URLs minted for the old host cannot follow a redirect (the host is signed) and expire in minutes.

Rollback: before the swap, put the env keys back and `up -d --force-recreate api worker web`. After the swap:
`rm /etc/nginx/sites-enabled/chartwarden-legacy-redirects.conf; for n in frontend backend storage; do mv /root/nginx-legacy-vhosts/enabled-wardenx-$n /etc/nginx/sites-enabled/wardenx-$n; done; nginx -t && systemctl reload nginx`.
Old DNS and the old certificate are never touched here. The legacy lineage `wardenx.chartwarden.cloud` renews only while the old names resolve to this
host and port 80 answers: do not retire the old DNS before the redirects.

### Window 2 - volumes + database (stack stopped, about 10-20 min)

Preconditions: Window 0 merged and the helper on the host; free space on `/var/lib/docker` at least the total of the four volumes (`docker system df -v | grep wardenx_`);
`deploy.yml` and `reseed-production.yml` disabled in the Actions UI; no merges to `main`; the Debian → Wolfi Postgres
migration (README, "Postgres image") is done. `compose.yml` pins the Wolfi image, so step 5's `up -d postgres` on a
volume Debian last ran would move glibc with no `cw-refresh-collation`. When WAL archiving is on, run these commands
with `-f compose.backup.yml` added and `--no-build` on each `up`, or the plain `compose.yml` turns archiving off.
```sh
cd /opt/chartwarden
umask 077   # dumps hold PHI and role verifiers: owner-only; keep them on encrypted storage and delete them after Window 3
# 1. Safety net (run Step 0 in full: pg_dump -d wardenx, pg_dumpall --globals-only, MinIO mirror), then the env backup the rollback needs:
cp .env.production ~/.env.production.pre-phase2-window2 && chmod 600 ~/.env.production.pre-phase2-window2 && test -s ~/.env.production.pre-phase2-window2
docker compose --env-file .env.production -f compose.yml exec -T postgres psql -U postgres -d wardenx -tAc "SELECT count(*) FROM _chartwarden_migration"   # record N
docker compose --env-file .env.production -f compose.yml exec -T postgres psql -U postgres -d postgres -tAc "SELECT rolname FROM pg_roles WHERE rolname ~ '^wardenx'"   # expect no rows
docker compose --env-file .env.production -f compose.yml exec -T postgres psql -U postgres -d postgres -Atc "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate"   # expect exactly: postgres, wardenx (migration 1142 is cluster-global)
# 2. Stop everything (NEVER -v) with a long grace so postgres can checkpoint (the default 10 s can end in SIGKILL). Downtime starts here.
docker compose --env-file .env.production -f compose.yml down -t 120
docker run --rm -u postgres -v wardenx_postgres-data:/var/lib/postgresql:ro --entrypoint pg_controldata ghcr.io/engrace-hospice/chartwarden-postgres@sha256:b325d5fd8f295ef1aaed77508f808fcbd573787ff0469de6126fdff4ae261636 /var/lib/postgresql/18/docker | grep 'Database cluster state'   # must say: shut down (any PG18 image reads it; this is the digest compose.yml pins)
# 3. Copy + verify. Refuses if a container still uses a source volume or a destination already holds data; never writes to the source.
sh volumes-copy.sh copy wardenx chartwarden        # one "identical" digest line per volume; any non-zero exit: STOP (Rollback)
sh volumes-copy.sh verify wardenx chartwarden      # REQUIRED green before step 4 (re-reads both sides; read-only)
# 4. Flip the prefix: delete the line (default = project = chartwarden). Keep CHARTWARDEN_DB_NAME=wardenx for now.
sed -i '/^CHARTWARDEN_VOLUME_PREFIX=/d' .env.production
docker compose --env-file .env.production -f compose.yml config | grep -E '^name:|    name:'   # volumes chartwarden_*-data
sh preflight.sh                                      # "preflight ok ... volume=chartwarden_postgres-data db=wardenx"
# 5. Start ONLY postgres on the copied volume and rename the database there (zero other connections)
docker compose --env-file .env.production -f compose.yml up -d postgres
docker compose --env-file .env.production -f compose.yml exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER DATABASE wardenx ALLOW_CONNECTIONS false" \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'wardenx' AND pid <> pg_backend_pid();" \
  -c "ALTER DATABASE wardenx RENAME TO chartwarden;" \
  -c "ALTER DATABASE chartwarden ALLOW_CONNECTIONS true"
# 6. Env: replace the single CHARTWARDEN_DB_NAME line; change /wardenx -> /chartwarden in any whole DATABASE_*_URL / PROVISION_DATABASE_URL
sed -i 's/^CHARTWARDEN_DB_NAME=.*/CHARTWARDEN_DB_NAME=chartwarden/' .env.production
grep -c '^CHARTWARDEN_DB_NAME=' .env.production      # exactly 1
docker compose --env-file .env.production -f compose.yml config | grep -E '/(wardenx|chartwarden)$'   # only chartwarden
# 7. Optional, same window: MINIO_ROOT_USER=wardenx-minio-admin -> chartwarden-minio-admin in .env.production. Root credentials are read from the
#    environment on every start and the app account (chartwarden-app) is a separate IAM user, but this was NOT rehearsed (see Open items):
#    record `mc admin user list` before and after; if the list or the buckets differ, put the old value back.
# 8. Everything up, re-apply the MinIO policy/account (idempotent), smoke
docker compose --env-file .env.production -f compose.yml up -d     # postgres restarts once more (POSTGRES_DB changed in the config); expected
docker compose --env-file .env.production -f compose.yml run --rm minio-provision
./smoke.sh
```
Verification (read-only): `docker inspect chartwarden-postgres-1 chartwarden-minio-1 --format '{{range .Mounts}}{{.Name}} {{end}}'` shows `chartwarden_*-data`;
`psql -U postgres -d postgres -c '\l'` lists `chartwarden`, not `wardenx`; `SELECT count(*) FROM _chartwarden_migration` equals N; `/api/health` and
`/api/ready` green; one demo sign-in; one document download through `https://storage.chartwarden.cloud` (the object store came across);
`docker volume ls | grep -E 'wardenx_|chartwarden_'` lists BOTH sets (the old set is your rollback, untouched). Re-enable the workflows only after smoke is green.
Then take a fresh pgBackRest full backup and update external monitors that name the database (postgres_exporter DSN, Grafana): not in this repo.
Do not create or migrate any additional database in this cluster afterwards: roles are cluster-global and a second freshly migrated database fails at
migration 1142 by design (its header explains the multi-database caveat).

Rollback (any point; the old volumes were never written): `docker compose ... down`; restore `~/.env.production.pre-phase2-window2` over `.env.production`
(prefix `wardenx`, DB `wardenx`); `up -d`; `./smoke.sh`. The old volume still holds database `wardenx` because the rename ran only on the copy. Data written
after step 8 exists only in the new volumes: after real traffic, a rollback loses it unless you dump and restore it. A failed `copy` deliberately leaves the
partial destination: inspect it, `docker volume rm chartwarden_<name>-data`, rerun.

### Window 3 - cleanup (after the rollback windows close)

Volumes and MinIO, no earlier than 14 days after Window 2 and after a restore drill from a post-window backup. Gates first (run the removal only if all pass):
```sh
grep -E '^(MINIO_APP_ACCESS_KEY|CHARTWARDEN_MINIO_POLICY)=' .env.production      # expect chartwarden-app (policy key absent or chartwarden-app)
docker compose --env-file .env.production -f compose.yml exec minio sh -c 'mc alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null; mc admin user info local chartwarden-app'   # must succeed
docker volume rm wardenx_postgres-data wardenx_valkey-data wardenx_minio-data wardenx_clamav-data      # irreversible; refuses while a container uses one
docker compose --env-file .env.production -f compose.yml exec minio sh -c 'mc alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null; mc admin policy detach local wardenx-app --user wardenx-app; mc admin user rm local wardenx-app; mc admin policy rm local wardenx-app'
docker compose --env-file .env.production -f compose.yml exec minio sh -c 'mc admin user list local; mc admin policy list local'   # read-only: only chartwarden-app remains
./smoke.sh      # plus one upload and one download
```
(`mc` is in the `minio/minio` image per the `minio-provision` comment; if your image has none, run the commands via a one-off `minio-provision`-style container with the root env.)
Rollback: none for removed volumes (restore from backup). Do this last.

Symlink (item 3), after one deploy AND one reseed have run on `/opt/chartwarden` (both done) and nothing on the host still names the old path
(`grep -rl /opt/wardenx /etc/sudoers.d /etc/cron* /etc/systemd/system 2>/dev/null` prints nothing):
```sh
test -L /opt/wardenx && sudo rm /opt/wardenx        # removes the symlink only; never rm -r
sh /opt/chartwarden/preflight.sh                      # still "preflight ok": the layout rule accepts no /opt/wardenx
```
Rollback: `sudo ln -s /opt/chartwarden /opt/wardenx`.

Hostnames and vhosts, no earlier than 30 days after the redirect swap: remove `chartwarden-legacy-redirects.conf` from `sites-enabled`, delete
`/etc/nginx/sites-available/wardenx-*` and `/root/nginx-legacy-vhosts`, `nginx -t && systemctl reload nginx`, delete the legacy DNS records,
`certbot delete --cert-name wardenx.chartwarden.cloud`. Other owners: the `wardenx-*` GHCR packages, then the `wardenx` entries in the `deploy.sh` image allow-list.

### Open items

- MinIO root-user rename (Window 2 step 7) was not rehearsed: the `minio/minio` image cannot be pulled from here. It is optional; skipping it leaves one internal, never user-visible name.
- The PR is DO NOT MERGE before the operator window only in the sense of Window 0 timing: nothing in it changes behaviour on the host except the one MinIO recreate.
