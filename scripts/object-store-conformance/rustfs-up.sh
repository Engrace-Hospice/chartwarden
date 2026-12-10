#!/usr/bin/env bash
# Start a throwaway RustFS for the conformance suite: the local/CI object store (it replaced MinIO in the dev
# stack) and the second copy of the primary store. The app key is provisioned with RustFS's `rc` admin CLI from the SAME policy `deploy/production/compose.yml` gives the app account; a policy
# that is wrong for production is wrong here too. RustFS posts its audit records to an authenticated sink sidecar on the
# same private network, the way seaweedfs-up.sh does, and the suite reads the sidecar's file: a delivery to a host-bound
# port (`host-gateway`, 172.17.0.1) crosses the Linux runner's INPUT firewall and silently times out.
#
#   scripts/object-store-conformance/rustfs-up.sh                   # start (recreates)
#   eval "$(scripts/object-store-conformance/rustfs-up.sh --env)"   # the suite's env
#   bun run test:object-store:conformance:live
#   scripts/object-store-conformance/rustfs-up.sh --down
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$DIR/../.." && pwd)"
# OSC_SUFFIX keeps a private run (own ports, own container) from recreating another session's store.
SUFFIX="${OSC_SUFFIX:-}"
# Its own network and sidecar: seaweedfs-up.sh's `cw-osc-net` / `cw-osc-audit-sink` run beside this store in the same job.
NET="cw-osc-rustfs-net${SUFFIX}"
STORE="cw-osc-rustfs${SUFFIX}"
SINK="cw-osc-rustfs-audit-sink${SUFFIX}"
S3_PORT="${OSC_S3_PORT:-18433}"
SINK_PORT="${OSC_AUDIT_SINK_PORT:-18434}"
RUSTFS_IMAGE="${OSC_RUSTFS_IMAGE:-rustfs/rustfs:1.0.4}"
# The sidecar image is seaweedfs-up.sh's (official Node image, immutable multi-platform manifest): test-only, private network.
AUDIT_SINK_IMAGE="${OSC_AUDIT_SINK_IMAGE:-node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a}"
CONFIG_DIR="${TMPDIR:-/tmp}/cw-osc-rustfs-config${SUFFIX}"
# RustFS's own admin CLI (`rc`, MinIO-mc-compatible admin commands): no MinIO image anywhere.
RC_IMAGE="${OSC_RC_IMAGE:-rustfs/rc:v0.1.37}"
ROOT_USER=conformance-admin
ROOT_PASSWORD=conformance-admin-test-secret-not-real
APP_USER=conformance-app
APP_PASSWORD=conformance-app-test-secret-not-real
READY_ATTEMPTS=60

# CW-AC-05 — SSE-S3 needs a KMS key. RustFS's local backend keeps its key files (sealed under this master key) in a
# directory the server owns; the master key is the secret a real replica takes from its own secret store. Test-only
# literals; the default key id is created below (RustFS will not encrypt until it exists).
KMS_MASTER_KEY=Y29uZm9ybWFuY2Uta21zLW1hc3Rlci1rZXktMDAwMDE=
KMS_KEY_ID=cw-default

down() {
  docker rm -fv "$STORE" "$SINK" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$CONFIG_DIR"
}

if [ "${1:-}" = "--down" ]; then down; exit 0; fi
if [ "${1:-}" = "--env" ]; then
  cat <<EOF
export OBJECT_STORE_ENDPOINT=http://127.0.0.1:$S3_PORT
export OBJECT_STORE_REGION=us-east-1
export OBJECT_STORE_ADMIN_ACCESS_KEY=$ROOT_USER
export OBJECT_STORE_ADMIN_SECRET_KEY=$ROOT_PASSWORD
export OBJECT_STORE_APP_ACCESS_KEY=$APP_USER
export OBJECT_STORE_APP_SECRET_KEY=$APP_PASSWORD
export OBJECT_STORE_AUDIT_SINK_FILE="$CONFIG_DIR/sink/deliveries.jsonl"
export OBJECT_STORE_AUDIT_TOKEN=conformance-audit-token-not-real
export OBJECT_STORE_REQUIRE_SSE=1
export OBJECT_STORE_CONTAINER=$STORE
export OBJECT_STORE_DATA_DIR=/data
EOF
  exit 0
fi
# The same store as the resilience suite's second copy (admin key: the copy job lists and writes every bucket).
if [ "${1:-}" = "--backup-env" ]; then
  cat <<EOF
export BACKUP_STORE_ENDPOINT=http://127.0.0.1:$S3_PORT
export BACKUP_STORE_ACCESS_KEY=$ROOT_USER
export BACKUP_STORE_SECRET_KEY=$ROOT_PASSWORD
export BACKUP_STORE_CONTAINER=$STORE
export BACKUP_STORE_REQUIRE_SSE=1
EOF
  exit 0
fi

# The production app policy, verbatim (deploy/production/object-store/app-policy.json).
POLICY_FILE="$(mktemp)"
trap 'rm -f "$POLICY_FILE"' EXIT
cp "$REPO/deploy/production/object-store/app-policy.json" "$POLICY_FILE"
# RustFS names the lifecycle actions s3:Get/PutBucketLifecycle; AWS and MinIO use s3:Get/PutLifecycleConfiguration,
# and RustFS rejects a policy carrying the AWS names. Translate only those two.
# The bucket-encryption actions are renamed the same way (s3:Get/PutBucketEncryption).
sed -i.orig -e 's/s3:GetLifecycleConfiguration/s3:GetBucketLifecycle/' -e 's/s3:PutLifecycleConfiguration/s3:PutBucketLifecycle/' \
  -e 's/s3:GetEncryptionConfiguration/s3:GetBucketEncryption/' -e 's/s3:PutEncryptionConfiguration/s3:PutBucketEncryption/' \
  "$POLICY_FILE" && rm -f "$POLICY_FILE.orig"
# mktemp is 0600 and the rc image runs as uid 100: on a Linux bind mount it could not read it. Not a secret.
chmod 0644 "$POLICY_FILE"

down
docker network create "$NET" >/dev/null
mkdir -p "$CONFIG_DIR/sink"
chmod 0777 "$CONFIG_DIR/sink"
# The sink is seaweedfs-up.sh's (audit-sink.mjs): it checks the bearer, appends each delivery to a file the suite reads,
# and stays on this private network, so no audit delivery crosses the host's INPUT firewall.
docker run -d --name "$SINK" --network "$NET" --network-alias object-store-audit-sink \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m --cap-drop ALL --security-opt no-new-privileges \
  --user node -e AUDIT_SINK_PORT="$SINK_PORT" -e AUDIT_SINK_TOKEN=conformance-audit-token-not-real \
  -e AUDIT_SINK_FILE=/output/deliveries.jsonl \
  -v "$DIR/audit-sink.mjs:/opt/audit-sink.mjs:ro" -v "$CONFIG_DIR/sink:/output" \
  "$AUDIT_SINK_IMAGE" node /opt/audit-sink.mjs >/dev/null
# shellcheck disable=SC2016  # the `${...}` is JavaScript's, run by node in the sidecar
SINK_HEALTH='fetch(`http://127.0.0.1:${process.env.AUDIT_SINK_PORT}/health`).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'
for _ in $(seq "$READY_ATTEMPTS"); do
  docker exec "$SINK" node -e "$SINK_HEALTH" >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$SINK" node -e "$SINK_HEALTH" >/dev/null ||
  { echo "audit sink did not become ready" >&2; docker logs "$SINK" >&2 || true; exit 1; }

SINK_URL="http://object-store-audit-sink:$SINK_PORT"
docker run -d --name "$STORE" --network "$NET" -p "127.0.0.1:$S3_PORT:9000" \
  -e RUSTFS_ACCESS_KEY="$ROOT_USER" -e RUSTFS_SECRET_KEY="$ROOT_PASSWORD" -e RUSTFS_VOLUMES=/data \
  -e RUSTFS_KMS_ENABLE=true -e RUSTFS_KMS_BACKEND=local -e RUSTFS_KMS_KEY_DIR=/data/.kms \
  -e RUSTFS_KMS_LOCAL_MASTER_KEY="$KMS_MASTER_KEY" -e RUSTFS_KMS_DEFAULT_KEY_ID="$KMS_KEY_ID" \
  -e RUSTFS_CONSOLE_ENABLE=false -e RUSTFS_AUDIT_ENABLE=true \
  -e RUSTFS_AUDIT_WEBHOOK_ENABLE_PRIMARY=on -e RUSTFS_AUDIT_WEBHOOK_ENDPOINT_PRIMARY="$SINK_URL/audit" \
  -e RUSTFS_AUDIT_WEBHOOK_AUTH_TOKEN_PRIMARY=conformance-audit-token-not-real -e RUSTFS_OUTBOUND_ALLOW_ORIGINS="$SINK_URL" \
  "$RUSTFS_IMAGE" >/dev/null

for _ in $(seq "$READY_ATTEMPTS"); do
  curl -sf -o /dev/null "http://127.0.0.1:$S3_PORT/health/ready" && break
  sleep 1
done
curl -sf -o /dev/null "http://127.0.0.1:$S3_PORT/health/ready" ||
  { echo "RustFS did not become ready" >&2; docker logs "$STORE" >&2 || true; exit 1; }

docker run --rm --network host -v "$POLICY_FILE:/tmp/app-policy.json:ro" --entrypoint /bin/sh "$RC_IMAGE" -c "
    set -e
    rc alias set local http://127.0.0.1:$S3_PORT $ROOT_USER $ROOT_PASSWORD >/dev/null
    rc admin kms key create local/ --name $KMS_KEY_ID >/dev/null
    rc admin policy create local/ conformance-app /tmp/app-policy.json >/dev/null
    rc admin user add local/ $APP_USER $APP_PASSWORD >/dev/null
    rc admin policy attach local/ conformance-app --user $APP_USER >/dev/null"
echo "RustFS S3 ready on 127.0.0.1:$S3_PORT (app key from app-policy.json); audit -> $SINK_URL/audit on $NET (file: $CONFIG_DIR/sink/deliveries.jsonl)"
