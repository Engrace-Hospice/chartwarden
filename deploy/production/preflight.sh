#!/usr/bin/env sh
# PREFLIGHT for the chartwarden infra rename (INFRA_RENAME_RUNBOOK.md, "Merge order"). READ-ONLY: it writes nothing,
# starts nothing, and fails closed (exit 67) when it cannot prove the host matches the configured names.
#
# Single source of truth, used two ways:
#   * the deploy/reseed workflows pipe it over SSH BEFORE uploading anything:
#       ssh host "cd $DEPLOY_DIR && sh -s" < deploy/production/preflight.sh
#   * deploy.sh runs it from the deploy dir (manual deploys, rollbacks).
# The working directory must be the deploy dir (it holds .env.production).
set -eu

fail() {
  echo "PREFLIGHT FAILED: $1" >&2
  echo "  nothing was changed. See deploy/production/INFRA_RENAME_RUNBOOK.md (Merge order)." >&2
  exit 67
}

deploy_dir=$(pwd)
[ -f .env.production ] || fail "$deploy_dir/.env.production does not exist; the host was not cut over (Step C)"
# Reads a value like Compose does: last assignment wins, CR / surrounding quotes / inline " #" comment stripped.
env_get() { sed -n "s/^$1=//p" "${2:-.env.production}" | tail -n 1 | tr -d '\r' | sed -e 's/^"\([^"]*\)".*$/\1/' -e "s/^'\([^']*\)'.*\$/\1/" -e 's/[[:space:]]\{1,\}#.*$//' -e 's/[[:space:]]*$//'; }
# An exported variable wins over .env.production, exactly as for compose interpolation.
resolve() { v=$(eval "printf '%s' \"\${$1:-}\""); [ -n "$v" ] || v=$(env_get "$1"); printf '%s' "$v"; }
# True only for a NON-EMPTY value (exported variable or .env.production).
has_key() { [ -n "$(resolve "$1")" ]; }

docker info >/dev/null 2>&1 </dev/null || fail "docker is not reachable (docker info failed); cannot verify the host"

# The backup overlay is enabled by its scoped SeaweedFS reader key. Once enabled, it must consume the
# repository-owned published image by an immutable tag@digest, never a local build or mutable tag (#993).
# The key was renamed from BACKUP_SOURCE_MINIO_ACCESS_KEY: this runs BEFORE deploy.sh copies the old name to the new one
# on a host's first deploy of this release, so either name enables the check (never fail open on the old spelling).
if has_key BACKUP_SOURCE_OBJECT_STORE_ACCESS_KEY || has_key BACKUP_SOURCE_MINIO_ACCESS_KEY; then
  backup_image=$(resolve CHARTWARDEN_BACKUP_IMAGE)
  case "$backup_image" in
    ghcr.io/engrace-hospice/chartwarden-backup:18-tools-sha-*@sha256:*) ;;
    *) fail "backup is enabled but CHARTWARDEN_BACKUP_IMAGE is not the published tag@sha256 digest" ;;
  esac
  backup_digest=${backup_image##*@sha256:}
  case "$backup_digest" in *[!a-f0-9]*|'') fail "CHARTWARDEN_BACKUP_IMAGE has an invalid sha256 digest" ;; esac
  [ "${#backup_digest}" -eq 64 ] || fail "CHARTWARDEN_BACKUP_IMAGE sha256 digest must have 64 hex characters"
fi

# 1. Layout. Supported: the real directory is /opt/chartwarden (optionally with a /opt/wardenx symlink to it).
#    The reverse (real /opt/wardenx, /opt/chartwarden a symlink or fresh) and a live /opt/wardenx elsewhere are refused.
legacy_dir=/opt/wardenx
if [ "$deploy_dir" != "$legacy_dir" ] && [ -d "$legacy_dir" ] && [ ! -L "$legacy_dir" ] && [ -f "$legacy_dir/.env.production" ]; then
  fail "$legacy_dir is a live directory (with .env.production) but the deploy dir is $deploy_dir; finish the move (Step C)"
fi
real_dir=$(cd "$deploy_dir" && pwd -P)
case "$real_dir" in
  /opt/wardenx) fail "the real deploy dir is $real_dir (/opt/chartwarden would be a symlink); the supported layout is the reverse (Step C)" ;;
esac

project=$(resolve CHARTWARDEN_COMPOSE_PROJECT); project=${project:-chartwarden}
volume_prefix=$(resolve CHARTWARDEN_VOLUME_PREFIX); volume_prefix=${volume_prefix:-$project}
pg_volume="${volume_prefix}_postgres-data"
db_name=$(resolve CHARTWARDEN_DB_NAME); db_name=${db_name:-chartwarden}
case "$db_name" in
  '' | [!a-z_]* | *[!a-z0-9_]*) fail "CHARTWARDEN_DB_NAME must match ^[a-z_][a-z0-9_]*\$ (got: $db_name)" ;;
esac

existing_pg_volumes=$(docker volume ls -q --filter 'name=_postgres-data$' </dev/null 2>/dev/null) || fail "docker volume ls failed"
pg_ps=$(docker ps -a --filter 'label=com.docker.compose.service=postgres' --format '{{.Label "com.docker.compose.project"}}' </dev/null 2>/dev/null) || fail "docker ps failed"
pg_projects=$(printf '%s\n' "$pg_ps" | sort -u)
existing_stack=0
if [ -n "$existing_pg_volumes" ] || [ -n "$pg_projects" ]; then existing_stack=1; fi

# 2. Volumes: the configured postgres volume must exist if any does (a fresh host has none).
if [ -n "$existing_pg_volumes" ] && ! printf '%s\n' "$existing_pg_volumes" | grep -qx "$pg_volume"; then
  fail "configured postgres volume '$pg_volume' does not exist but these do: $(echo $existing_pg_volumes). Set CHARTWARDEN_VOLUME_PREFIX in .env.production to the existing prefix, or finish the volume copy (Runbook, Window 2)"
fi
# A half-finished volume copy: postgres moved but the object store did not, so 'up' would create an EMPTY object-store
# volume and every uploaded document would look lost. Same rule as above for the object-store volume (the one volume
# whose loss is invisible to the database): SeaweedFS's.
object_store_volume="${volume_prefix}_seaweedfs-data"
existing=$(docker volume ls -q --filter 'name=_seaweedfs-data$' </dev/null 2>/dev/null) || fail "docker volume ls failed"
if [ -n "$existing" ] && ! printf '%s\n' "$existing" | grep -qx "$object_store_volume"; then
  fail "configured object-store volume '$object_store_volume' does not exist but these do: $(echo $existing). The volume copy is incomplete (Runbook, Window 2); do not deploy"
fi
# The retired MinIO volume. deploy.sh no longer runs the one-time MinIO -> SeaweedFS copy, so a host that has a *_minio-data
# volume and NO *_seaweedfs-data volume never completed that cutover: 'up' would start an EMPTY SeaweedFS and every uploaded
# document would look lost. Refuse. A migrated host that still holds the old volume is only warned: it is a plaintext copy of
# every document that sits outside the backups and is no longer visible to the stack.
minio_volumes=$(docker volume ls -q --filter 'name=_minio-data$' </dev/null 2>/dev/null) || fail "docker volume ls failed"
if [ -n "$minio_volumes" ] && [ -z "$existing" ]; then
  fail "the retired MinIO volume exists ($(echo $minio_volumes)) but no *_seaweedfs-data volume does: this host never completed the SeaweedFS cutover, and 'up' would start an EMPTY object store, so every uploaded document would look lost. Do not deploy: the cutover is no longer automated (deploy/production/README.md, 'Object store: removing the retired MinIO data')"
fi
if [ -n "$minio_volumes" ]; then
  echo "preflight WARNING: the retired MinIO volume still exists ($(echo $minio_volumes)) next to the SeaweedFS one: it is a plaintext copy of every document, outside the backups and no longer visible to the stack. Remove it after a successful SeaweedFS backup snapshot (README, 'Object store: removing the retired MinIO data')" >&2
fi

# CW-AC-05 — server-side encryption of the object store. OBJECT_STORE_REQUIRE_SSE=1 makes every write name SSE-S3 and turns on the
# bucket default; SeaweedFS then needs its key-encryption key from the environment (SEAWEEDFS_SSE_KEK, 64 hex chars). Without it
# SeaweedFS 4.52 with no key answers every encrypted write with a 500, so the flag must not come before the key: refuse, and never print it.
# A key that is present must be well formed whatever the flag says (a mistyped key makes every encrypted object unreadable).
sse_kek=$(resolve SEAWEEDFS_SSE_KEK)
if [ -n "$sse_kek" ]; then
  case "$sse_kek" in
    *[!0-9a-fA-F]*) fail "SEAWEEDFS_SSE_KEK is not hexadecimal: it must be exactly 64 hex characters (openssl rand -hex 32)" ;;
  esac
  [ "${#sse_kek}" -eq 64 ] || fail "SEAWEEDFS_SSE_KEK must be exactly 64 hex characters (32 bytes); it has ${#sse_kek}"
fi
# Same reading as the application (/^(1|true)$/i).
case "$(resolve OBJECT_STORE_REQUIRE_SSE | tr 'A-Z' 'a-z')" in
  1|true)
    sse_kek=$(resolve SEAWEEDFS_SSE_KEK)
    case "$sse_kek" in
      *[!0-9a-fA-F]*|'') fail "OBJECT_STORE_REQUIRE_SSE is set but SEAWEEDFS_SSE_KEK is missing or not hex: without the store's key every upload to an encrypted bucket would fail with a 500. Set SEAWEEDFS_SSE_KEK to 64 hex characters (openssl rand -hex 32), escrow it offline, deploy, then set the flag (docs/runbooks/object-store-sse-cutover.md)" ;;
    esac
    [ "${#sse_kek}" -eq 64 ] || fail "SEAWEEDFS_SSE_KEK must be exactly 64 hex characters (32 bytes); it has ${#sse_kek}"
    ;;
  *)
    echo "preflight WARNING: OBJECT_STORE_REQUIRE_SSE is not set: documents are stored in the clear in the object store (control CW-AC-05). Complete the cutover in docs/runbooks/object-store-sse-cutover.md" >&2
    ;;
esac

# CW-MON-01 — the audit.archive job runs on its own login (DATABASE_AUDIT_ARCHIVE_URL, which compose builds from
# CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD; migration 1582). With the archive on (AUDIT_ARCHIVE_BUCKET set, read like the job reads it: trimmed)
# and no usable password, the worker only warns at boot and the monthly job fails at 03:30 UTC on the 2nd: refuse here instead.
# The password is optional while the bucket is unset, but one that is present must be usable whatever the bucket says: the provision
# step (scripts/db/provision-runtime-roles.ts) refuses a short, URL-unsafe or placeholder one on every deploy. The rule is the
# provisioner's (at least 16 characters; letters, digits and . _ ~ - because compose splices it into a URL unencoded; not REPLACE_*).
# Where the password is read: compose.yml delivers it to `provision` and `worker` from the optional .audit-archive.env (next to
# .env.production in the deploy dir), listed AFTER .env.production, so a line for the variable there wins even when empty. This check reads
# the same way: the key present in .audit-archive.env decides; otherwise the legacy location, an exported variable or .env.production
# (still honoured for `provision` while the bucket is unset, and the advisory in step 7 warns about it; with the bucket set the worker
# would never receive it, so that case is refused below). A file the deploy user cannot read is refused, never read as "absent".
# The message names the variable and the file and never prints the value.
archive_env_file=.audit-archive.env
audit_archive_bucket=$(resolve AUDIT_ARCHIVE_BUCKET | tr -d '[:space:]')
if [ -e "$archive_env_file" ] && [ ! -r "$archive_env_file" ]; then
  fail "$deploy_dir/$archive_env_file exists but the deploy user cannot read it (it holds CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD; mode 0600, owned by the deploy user)"
fi
if [ -f "$archive_env_file" ] && grep -q '^CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=' "$archive_env_file"; then
  audit_archive_source=$archive_env_file
  audit_archive_where="its line in $archive_env_file is empty, and that line overrides .env.production"
  audit_archive_password=$(env_get CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD "$archive_env_file")
else
  audit_archive_source=".env.production (legacy location)"
  audit_archive_where="in $archive_env_file or .env.production"
  audit_archive_password=$(resolve CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD)
fi
if [ -n "$audit_archive_bucket" ] && [ -z "$audit_archive_password" ]; then
  fail "AUDIT_ARCHIVE_BUCKET is set but CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD is not ($audit_archive_where): the audit.archive job has no login and would fail at its next run. Put the password in $deploy_dir/$archive_env_file, mode 0600 (openssl rand -hex 24) before deploying (docs/runbooks/security-alert-review.md, section 7)"
fi
if [ -n "$audit_archive_password" ]; then
  # An explicit character list, not ranges: a range follows the locale's collation order in some shells.
  case "$audit_archive_password" in
    *[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._~-]*) fail "CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD (from $audit_archive_source) is not URL-safe: use only letters, digits and . _ ~ - (openssl rand -hex 24 does)" ;;
    REPLACE_*) fail "CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD (from $audit_archive_source) is still the example placeholder: set a real secret (openssl rand -hex 24)" ;;
  esac
  [ "${#audit_archive_password}" -ge 16 ] || fail "CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD (from $audit_archive_source) must be at least 16 characters; it has ${#audit_archive_password}"
fi
# The worker (which runs the job) no longer loads .env.production: it takes a named allow-list plus .audit-archive.env (compose.yml,
# x-app-env). A password that is only in the legacy location is still provisioned for (provision loads both files) but never reaches the job.
if [ -n "$audit_archive_bucket" ] && [ "$audit_archive_source" != "$archive_env_file" ]; then
  fail "AUDIT_ARCHIVE_BUCKET is set but CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD is only in .env.production (or exported): the worker no longer loads .env.production, so the audit.archive job would have no login. Move the line to $deploy_dir/$archive_env_file, mode 0600, before deploying (docs/runbooks/security-alert-review.md, section 7)"
fi

# In-memory binding assertion: the rule bootstrap/env.ts applies at boot and in deploy.sh's env-validation step, caught here before
# anything is uploaded. The variable is enforce or warn (any other value is refused: it would enforce at runtime), and warn needs a
# written reason of 12 to 200 characters because every warn boot is audited with it (the identifier-shape screen is left to the
# environment check). Case and spaces are read as the application does. The message names the variables and never prints the reason.
inmem_assert=$(resolve CHARTWARDEN_INMEM_ASSERT | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
case "$inmem_assert" in
  ''|enforce) ;;
  warn)
    inmem_reason=$(resolve CHARTWARDEN_INMEM_ASSERT_REASON | sed 's/^[[:space:]]*//')
    [ "${#inmem_reason}" -ge 12 ] || fail "CHARTWARDEN_INMEM_ASSERT=warn needs CHARTWARDEN_INMEM_ASSERT_REASON (the change ticket and why, at least 12 characters; it has ${#inmem_reason}) in $deploy_dir/.env.production: the API refuses to boot without it. Add the line before deploying"
    [ "${#inmem_reason}" -le 200 ] || fail "CHARTWARDEN_INMEM_ASSERT_REASON is longer than 200 characters (it has ${#inmem_reason}): it is recorded in the audit trail, so name the ticket and the decision, not the details"
    ;;
  *) fail "CHARTWARDEN_INMEM_ASSERT is not one of enforce, warn: any other value is refused by the environment check. Set it to warn (with CHARTWARDEN_INMEM_ASSERT_REASON) or remove the line" ;;
esac

# Valkey (the BullMQ queues, the rate-limit counters, the FHIR replay guard) requires a password. compose.yml starts the Valkey service
# with it (VALKEY_PASSWORD) and splices it into every REDIS_URL unencoded, and the backend refuses to boot in production on a REDIS_URL that
# carries none. Without the variable compose refuses to start the stack AFTER the deploy has begun: refuse here, before anything changes.
# Always required (there is no Valkey-less production). It must be well formed: letters and digits only (an unencoded URL), at least 32
# characters. The message names the variable and never prints the value.
valkey_password=$(resolve VALKEY_PASSWORD)
[ -n "$valkey_password" ] || fail "VALKEY_PASSWORD is not set (in $deploy_dir/.env.production or the environment): Valkey now requires a password and the stack will not start without one. Add the line VALKEY_PASSWORD=<value> to $deploy_dir/.env.production before deploying; make the value with: openssl rand -hex 32 (deploy/production/README.md, 'Valkey password')"
case "$valkey_password" in
  REPLACE_*) fail "VALKEY_PASSWORD is still the example placeholder: set a real secret (openssl rand -hex 32)" ;;
  *[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789]*) fail "VALKEY_PASSWORD is not URL-safe: compose puts it in REDIS_URL unencoded, so use letters and digits only (openssl rand -hex 32 does)" ;;
esac
[ "${#valkey_password}" -ge 32 ] || fail "VALKEY_PASSWORD must be at least 32 characters; it has ${#valkey_password}"

# 3. Compose project: a differently named project already holds postgres, so 'up' would start a second stack.
if [ -n "$pg_projects" ] && ! printf '%s\n' "$pg_projects" | grep -qx "$project"; then
  fail "compose project '$project' has no postgres container but these projects do: $(echo $pg_projects). Set CHARTWARDEN_COMPOSE_PROJECT or finish the cutover"
fi

if [ "$existing_stack" -eq 1 ]; then
  # 4. An existing stack must name its database and smoke hosts explicitly: the defaults are only for fresh installs.
  has_key CHARTWARDEN_DB_NAME || fail "an existing stack was found but CHARTWARDEN_DB_NAME is not set in .env.production (the default is 'chartwarden'; the live database may still be 'wardenx'). Add the line with the real name (Runbook, Merge order step 2)"
  has_key CHARTWARDEN_SMOKE_APP_URL && has_key CHARTWARDEN_SMOKE_API_URL \
    || fail "an existing stack was found but CHARTWARDEN_SMOKE_APP_URL / CHARTWARDEN_SMOKE_API_URL are not both set in .env.production (the defaults are the new hosts, which may not serve yet; Runbook, Merge order step 3)"

  # 5. If postgres is running, the configured database must exist. Found by label, so it works with a stopped or
  #    half-configured compose file. Not running: only the explicit key above can be checked.
  pg_ids=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.service=postgres' </dev/null 2>/dev/null) || fail "docker ps failed"
  pg_container=$(printf '%s\n' "$pg_ids" | head -n 1)
  if [ -n "$pg_container" ]; then
    databases=$(docker exec "$pg_container" psql -U postgres -d postgres -tAc 'SELECT datname FROM pg_database' </dev/null 2>/dev/null) \
      || fail "could not list databases in the running postgres container $pg_container"
    printf '%s\n' "$databases" | grep -qx "$db_name" \
      || fail "database '$db_name' does not exist in the running cluster (found: $(echo $databases)). Fix CHARTWARDEN_DB_NAME or run the database rename (Step E)"
  fi
fi

# 6. Advisory only (#856): the compose resource budget (README, "Resource budget") assumes a 16 GiB host. Never fails.
if [ -r /proc/meminfo ]; then
  mem_total_kb=$(sed -n 's/^MemTotal:[[:space:]]*\([0-9]*\) kB.*/\1/p' /proc/meminfo)
  mem_avail_kb=$(sed -n 's/^MemAvailable:[[:space:]]*\([0-9]*\) kB.*/\1/p' /proc/meminfo)
  if [ -n "$mem_total_kb" ] && [ "$mem_total_kb" -lt 15000000 ]; then
    echo "preflight WARNING: host has $((mem_total_kb / 1024)) MiB RAM; the compose mem_limit budget assumes 16 GiB (README, Resource budget)" >&2
  elif [ -n "$mem_avail_kb" ] && [ "$mem_avail_kb" -lt 1500000 ]; then
    echo "preflight WARNING: only $((mem_avail_kb / 1024)) MiB of memory is available; a deploy may trigger OOM kills" >&2
  fi
fi

# 7. Advisory only (CW-MON-01 follow-up 2): the audit-archive password belongs in .audit-archive.env, which only provision and worker
#    load. Left in .env.production it is read by `provision` alone (the worker no longer loads that file), and it is one more copy of a
#    credential in the broadest secrets file. DATABASE_AUDIT_ARCHIVE_URL is the same credential as a URL and is not delivered to the worker
#    from there at all. Never fails here (the bucket-set case is refused above) and never prints a value.
for archive_var in CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD DATABASE_AUDIT_ARCHIVE_URL; do
  if [ -n "$(env_get "$archive_var")" ]; then
    echo "preflight WARNING: $archive_var is set in .env.production, which only the one-shot containers load; remove it and keep CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD in .audit-archive.env (provision and worker only; docs/runbooks/security-alert-review.md section 7)" >&2
  fi
done

echo "preflight ok (dir=$deploy_dir project=$project volume=$pg_volume db=$db_name existing_stack=$existing_stack)"
