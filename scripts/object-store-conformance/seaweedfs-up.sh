#!/usr/bin/env bash
# Start a throwaway SeaweedFS (all-in-one `weed server -s3`) plus a Fluent Bit that forwards SeaweedFS's
# S3 audit log (Fluent forward protocol) to the conformance suite's HTTP sink as JSON. Used by the
# `object-store-conformance-live` CI job and for local runs:
#
#   scripts/object-store-conformance/seaweedfs-up.sh                   # start (recreates)
#   eval "$(scripts/object-store-conformance/seaweedfs-up.sh --env)"   # the suite's env
#   bun run test:object-store:conformance:live
#   scripts/object-store-conformance/seaweedfs-up.sh --down
#
# s3.json is rendered by scripts/storage/seaweedfs-identities.ts, the same code the production
# `object-store-provision` one-shot runs: an admin key (bucket versioning, the out-of-scope bucket) and an app key
# bound to deploy/production/object-store/app-policy.json (no `Admin`). The credentials are test-only literals.
#
# audit.json is fluent-logger-golang's Config: `timeout` / `write_timeout` are Go time.Duration, i.e. NANOSECONDS.
# The SeaweedFS wiki's sample `"timeout": 3000` is 3 microseconds and silently drops every audit record (found
# by this suite). Production config must use the same units.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
# OSC_SUFFIX keeps a private run (own ports, own containers) from recreating another session's store.
SUFFIX="${OSC_SUFFIX:-}"
NET="cw-osc-net${SUFFIX}"
STORE="cw-osc-seaweedfs${SUFFIX}"
FLUENT="cw-osc-fluent-bit${SUFFIX}"
S3_PORT="${OSC_S3_PORT:-18333}"
SINK_PORT="${OSC_AUDIT_SINK_PORT:-18334}"
SEAWEEDFS_IMAGE="${OSC_SEAWEEDFS_IMAGE:-chrislusf/seaweedfs:4.52}"
FLUENT_BIT_IMAGE="${OSC_FLUENT_BIT_IMAGE:-fluent/fluent-bit:5.1.5}"
READY_ATTEMPTS=60

REPO="$(cd "$DIR/../.." && pwd)"
ADMIN_KEY=conformance-admin
ADMIN_SECRET=conformance-admin-test-secret-not-real
APP_KEY=conformance-app
APP_SECRET=conformance-app-test-secret-not-real
CONFIG_DIR="${TMPDIR:-/tmp}/cw-osc-seaweedfs-config${SUFFIX}"
# CW-AC-05 — the store's SSE-S3 key-encryption key, held outside the data directory exactly as production holds it
# (WEED_S3_SSE_KEK, hex 32 bytes). A test-only literal: without it SeaweedFS mints one on the filer, beside the data.
SSE_KEK=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

down() {
  docker rm -fv "$STORE" "$FLUENT" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$CONFIG_DIR"
}

if [ "${1:-}" = "--down" ]; then down; exit 0; fi
if [ "${1:-}" = "--env" ]; then
  cat <<EOF
export OBJECT_STORE_ENDPOINT=http://127.0.0.1:$S3_PORT
export OBJECT_STORE_REGION=us-east-1
export OBJECT_STORE_ADMIN_ACCESS_KEY=$ADMIN_KEY
export OBJECT_STORE_ADMIN_SECRET_KEY=$ADMIN_SECRET
export OBJECT_STORE_APP_ACCESS_KEY=$APP_KEY
export OBJECT_STORE_APP_SECRET_KEY=$APP_SECRET
export OBJECT_STORE_AUDIT_SINK_PORT=$SINK_PORT
export OBJECT_STORE_AUDIT_TOKEN=conformance-audit-token-not-real
export OBJECT_STORE_REQUIRE_SSE=1
export OBJECT_STORE_CONTAINER=$STORE
export OBJECT_STORE_DATA_DIR=/data
export OBJECT_STORE_VACUUM_URL="http://127.0.0.1:9333/vol/vacuum?garbageThreshold=0.0001"
export OBJECT_STORE_KEK_LOG_LINE="Loaded KEK from s3.sse.kek config"
EOF
  exit 0
fi

# Refuse the wiki's millisecond-looking timeouts (see header): anything under 1s in nanoseconds drops every record.
bun -e '
  const c = JSON.parse(await Bun.file(process.argv[1]).text());
  const bad = ["timeout", "write_timeout"].filter((k) => k in c && c[k] < 1e9);
  if (bad.length) { console.error(`audit.json: ${bad.join(", ")} must be Go nanoseconds (>= 1e9 = 1s)`); process.exit(1); }
' "$REPO/deploy/production/object-store/audit.json"

down
docker network create "$NET" >/dev/null
mkdir -p "$CONFIG_DIR"
SEAWEEDFS_ADMIN_ACCESS_KEY=$ADMIN_KEY SEAWEEDFS_ADMIN_SECRET_KEY=$ADMIN_SECRET \
  SEAWEEDFS_APP_ACCESS_KEY=$APP_KEY SEAWEEDFS_APP_SECRET_KEY=$APP_SECRET \
  bun "$REPO/scripts/storage/seaweedfs-identities.ts" "$CONFIG_DIR/s3.json" >/dev/null
# 0600 by design (it holds secrets); the test store runs as root, but a rootless/Linux CI bind mount keeps the mode.
chmod 0644 "$CONFIG_DIR/s3.json"

# Fluent Bit reaches the suite's sink on the host as host.docker.internal. On a Linux engine, `host-gateway` is the
# DEFAULT bridge's gateway (172.17.0.1) while Fluent Bit is on this custom network, and on the CI runner that connection
# timed out (a drop, not a refusal: the host's INPUT rules did not admit it). Name the gateway of the network Fluent Bit
# is attached to instead, the route a container on a user-defined network is meant to take to the host. If the host
# firewall admits only some bridge interfaces, it must also admit this network's bridge on the sink port: no script here
# changes a host firewall. Docker Desktop's VM gateway is not the host, so it keeps host-gateway.
if [ "$(uname -s)" = "Linux" ] && ! docker info --format '{{.OperatingSystem}}' | grep -q "Docker Desktop"; then
  SINK_ADDRESS="$(docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' "$NET")"
else
  SINK_ADDRESS=host-gateway
fi
docker run -d --name "$FLUENT" --network "$NET" --network-alias fluent-bit \
  --add-host="host.docker.internal:$SINK_ADDRESS" \
  -e AUDIT_SINK_HOST=host.docker.internal -e AUDIT_SINK_PORT="$SINK_PORT" -e AUDIT_SINK_PATH=/audit \
  -e AUDIT_SINK_TOKEN=conformance-audit-token-not-real \
  -v "$REPO/deploy/production/object-store/fluent-bit.yaml:/fluent-bit/etc/fluent-bit.yaml:ro" \
  "$FLUENT_BIT_IMAGE" -c /fluent-bit/etc/fluent-bit.yaml >/dev/null

docker run -d --name "$STORE" --network "$NET" -p "127.0.0.1:$S3_PORT:8333" \
  -e WEED_MASTER_VOLUME_GROWTH_COPY_1=1 -e WEED_S3_SSE_KEK="$SSE_KEK" \
  -v "$CONFIG_DIR/s3.json:/etc/seaweedfs/s3.json:ro" -v "$REPO/deploy/production/object-store/audit.json:/etc/seaweedfs/audit.json:ro" \
  "$SEAWEEDFS_IMAGE" server -dir=/data -ip.bind=0.0.0.0 -master.volumeSizeLimitMB=64 \
  -s3 -s3.port=8333 -s3.port.iceberg=0 -s3.port.lance=0 \
  -s3.config=/etc/seaweedfs/s3.json -s3.auditLogConfig=/etc/seaweedfs/audit.json >/dev/null

# Ready = the S3 gateway answers a request (any HTTP status; an anonymous request gets 403).
for _ in $(seq "$READY_ATTEMPTS"); do
  if curl -s -o /dev/null "http://127.0.0.1:$S3_PORT/"; then
    echo "SeaweedFS S3 ready on 127.0.0.1:$S3_PORT; audit -> host:$SINK_PORT"
    exit 0
  fi
  sleep 1
done
echo "SeaweedFS did not become ready" >&2
docker logs "$STORE" >&2 || true
exit 1
