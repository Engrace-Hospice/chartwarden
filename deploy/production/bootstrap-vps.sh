#!/usr/bin/env sh
# Bootstrap a fresh single-VPS production host for ChartWarden.
#
# Run from the repository root after copying the repo or the deploy/production folder to the VPS:
#   sudo DEPLOY_DIR=/opt/chartwarden ./deploy/production/bootstrap-vps.sh
#
# The script is idempotent: it creates missing files, refreshes compose/nginx/object-store config,
# and leaves an existing .env.production and any existing app, API, portal or platform vhost untouched.
set -eu

DEPLOY_DIR=${DEPLOY_DIR:-/opt/chartwarden}
SOURCE_DIR=${SOURCE_DIR:-deploy/production}
TENANT_BASE_DOMAIN=${TENANT_BASE_DOMAIN:-}
if [ -n "$TENANT_BASE_DOMAIN" ]; then
  # Lowercase labels only: the value is substituted into sed scripts that run as root.
  case $TENANT_BASE_DOMAIN in
    *[!a-z0-9.-]* | .* | *. | *..*) echo "TENANT_BASE_DOMAIN must be a bare lowercase domain (e.g. chartwarden.com)" >&2; exit 64 ;;
  esac
  FRONTEND_DOMAIN=${FRONTEND_DOMAIN:-app.$TENANT_BASE_DOMAIN}
  BACKEND_DOMAIN=${BACKEND_DOMAIN:-app.$TENANT_BASE_DOMAIN}
else
  FRONTEND_DOMAIN=${FRONTEND_DOMAIN:-app.chartwarden.cloud}
  BACKEND_DOMAIN=${BACKEND_DOMAIN:-api.chartwarden.cloud}
fi
STORAGE_DOMAIN=${STORAGE_DOMAIN:-storage.chartwarden.cloud}
if [ -n "$TENANT_BASE_DOMAIN" ]; then
  PORTAL_DOMAIN=${PORTAL_DOMAIN:-portal.$TENANT_BASE_DOMAIN}
  PLATFORM_DOMAIN=${PLATFORM_DOMAIN:-platform.$TENANT_BASE_DOMAIN}
  BILLING_PLATFORM_DOMAIN=${BILLING_PLATFORM_DOMAIN:-billing-platform.$TENANT_BASE_DOMAIN}
else
  PORTAL_DOMAIN=${PORTAL_DOMAIN:-portal.chartwarden.cloud}
  PLATFORM_DOMAIN=${PLATFORM_DOMAIN:-platform112026.chartwarden.cloud}
  BILLING_PLATFORM_DOMAIN=${BILLING_PLATFORM_DOMAIN:-billing-platform.chartwarden.cloud}
fi
# ADR-0049: set to the base domain (e.g. chartwarden.com) to build the real per-tenant-subdomain environment. Unset = the
# single-host demo, byte-for-byte as before. See TENANT_EDGE.md.

validate_domain() {
  domain=$1
  if ! printf '%s\n' "$domain" | awk -F. '
    length($0) > 253 || NF < 2 { exit 1 }
    { for (i = 1; i <= NF; i++) if ($i !~ /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/) exit 1 }
  '; then
    echo "expected a bare lowercase DNS hostname with at least two valid labels: $domain" >&2
    exit 64
  fi
}

validate_domain "$FRONTEND_DOMAIN"
validate_domain "$BACKEND_DOMAIN"
validate_domain "$STORAGE_DOMAIN"
validate_domain "$PORTAL_DOMAIN"
validate_domain "$PLATFORM_DOMAIN"
validate_domain "$BILLING_PLATFORM_DOMAIN"

if [ "$(id -u)" -ne 0 ]; then
  echo "run as root, or with sudo" >&2
  exit 77
fi

if [ ! -f "$SOURCE_DIR/compose.yml" ] || [ ! -d "$SOURCE_DIR/nginx" ] || [ ! -f "$SOURCE_DIR/.env.production.example" ]; then
  echo "expected $SOURCE_DIR/compose.yml, $SOURCE_DIR/nginx and $SOURCE_DIR/.env.production.example; run from the repo root or set SOURCE_DIR" >&2
  exit 66
fi

secret_hex() {
  openssl rand -hex 32
}

secret_b64() {
  openssl rand -base64 32
}

install -d -m 0750 "$DEPLOY_DIR"
install -m 0644 "$SOURCE_DIR/compose.yml" "$DEPLOY_DIR/compose.yml"
install -m 0755 "$SOURCE_DIR/deploy.sh" "$DEPLOY_DIR/deploy.sh"
install -m 0755 "$SOURCE_DIR/maintenance.sh" "$DEPLOY_DIR/maintenance.sh"
install -m 0755 "$SOURCE_DIR/preflight.sh" "$DEPLOY_DIR/preflight.sh"
# #866 — the deploy alert webhook is a secret kept OUT of .env.production (compose injects that into containers).
# Created once, commented out, mode 0600; an existing file is never overwritten.
if [ ! -f "$DEPLOY_DIR/.deploy-alert.env" ]; then
  install -m 0600 "$SOURCE_DIR/.deploy-alert.env.example" "$DEPLOY_DIR/.deploy-alert.env"
fi

if [ ! -f "$DEPLOY_DIR/.env.production" ]; then
  umask 077
  tmp_env=$(mktemp "$DEPLOY_DIR/.env.production.XXXXXX")
  chmod 600 "$tmp_env"
  # Every REPLACE_WITH_* token gets its OWN freshly generated secret (a shared value would make e.g. the
  # tenant KEK and the pseudonym KEK identical, which their specs forbid). awk shells out to openssl
  # once per token occurrence.
  awk '
    function gen(kind,   cmd, out) {
      if (kind == "REPLACE_WITH_BASE64_32_BYTES") cmd = "openssl rand -base64 32"
      else cmd = "openssl rand -hex 32"
      cmd | getline out
      close(cmd)
      return out
    }
    {
      while (match($0, /REPLACE_WITH_[A-Z0-9_]+/)) {
        tok = substr($0, RSTART, RLENGTH)
        if (tok != "REPLACE_WITH_64_HEX_CHARACTERS" && tok != "REPLACE_WITH_BASE64_32_BYTES" && tok != "REPLACE_WITH_AT_LEAST_32_CHARACTERS") {
          print "unknown placeholder " tok > "/dev/stderr"; exit 65
        }
        $0 = substr($0, 1, RSTART - 1) gen(tok) substr($0, RSTART + RLENGTH)
      }
      print
    }
  ' "$SOURCE_DIR/.env.production.example" | sed \
    -e "s#https://app.chartwarden.cloud#https://$FRONTEND_DOMAIN#g" \
    -e "s#https://api.chartwarden.cloud#https://$BACKEND_DOMAIN#g" \
    -e "s#https://storage.chartwarden.cloud#https://$STORAGE_DOMAIN#g" \
    -e "s#^TRUSTED_ORIGINS=.*#TRUSTED_ORIGINS=https://$FRONTEND_DOMAIN,https://$PORTAL_DOMAIN,https://$PLATFORM_DOMAIN,https://$BILLING_PLATFORM_DOMAIN#" \
    -e "s#https://platform112026.chartwarden.cloud#https://$PLATFORM_DOMAIN#g" \
    -e "s#^PASSKEY_RP_ID=.*#PASSKEY_RP_ID=$FRONTEND_DOMAIN#" \
    -e "s#^WEBAUTHN_RP_ID=.*#WEBAUTHN_RP_ID=$FRONTEND_DOMAIN#" \
    >"$tmp_env"
  if [ -n "$TENANT_BASE_DOMAIN" ]; then
    # Overlay the tenant settings: replace a key already present, append one that is not.
    sed "s#chartwarden\\.com#$TENANT_BASE_DOMAIN#g" "$SOURCE_DIR/.env.tenant.example" | grep -E '^[A-Z][A-Z0-9_]*=' | while IFS= read -r line; do
      key=${line%%=*}
      if grep -q "^$key=" "$tmp_env"; then
        grep -v "^$key=" "$tmp_env" >"$tmp_env.next" && mv "$tmp_env.next" "$tmp_env"
      fi
      printf '%s\n' "$line" >>"$tmp_env"
    done
    chmod 600 "$tmp_env"
  fi
  mv "$tmp_env" "$DEPLOY_DIR/.env.production"
  echo "created $DEPLOY_DIR/.env.production with generated secrets"
  echo "edit CHARTWARDEN_IMAGE, CHARTWARDEN_WEB_IMAGE, GHCR owner/SHA, and provider gateway URLs before full app deploy"
else
  echo "kept existing $DEPLOY_DIR/.env.production"
fi

if command -v nginx >/dev/null 2>&1; then
  install -d -m 0755 /etc/nginx/sites-available /etc/nginx/sites-enabled
  install -d -m 0755 /etc/nginx/conf.d
  install -m 0644 "$SOURCE_DIR/nginx/chartwarden-log-format.conf" /etc/nginx/conf.d/chartwarden-log-format.conf
  # The Platform Ops vhost's request / connection limit zones (http context): the signed-BAA upload location names them.
  install -m 0644 "$SOURCE_DIR/nginx/chartwarden-platform-limits.conf" /etc/nginx/conf.d/chartwarden-platform-limits.conf
  # Maintenance switch (#865): the app vhosts include this snippet (the 503 page is inline in it).
  install -d -m 0755 /etc/nginx/snippets
  install -m 0644 "$SOURCE_DIR/nginx/chartwarden-maintenance.conf" /etc/nginx/snippets/chartwarden-maintenance.conf
  install -m 0644 "$SOURCE_DIR/nginx/chartwarden-platform-proxy.conf" /etc/nginx/snippets/chartwarden-platform-proxy.conf
  # install_vhost NAME SED_SCRIPT: render nginx/chartwarden-NAME.conf with the host names and enable it, unless a vhost of
  # that name is already on the host (certbot adds its TLS server blocks to these files, so a re-run must not replace them).
  install_vhost() {
    vhost_name=$1
    vhost_sed=$2
    vhost_available=/etc/nginx/sites-available/chartwarden-$vhost_name.conf
    vhost_enabled=/etc/nginx/sites-enabled/chartwarden-$vhost_name.conf
    if [ -e "$vhost_available" ] || [ -L "$vhost_available" ] || [ -e "$vhost_enabled" ] || [ -L "$vhost_enabled" ]; then
      echo "kept existing nginx vhost chartwarden-$vhost_name.conf"
      return 0
    fi
    # Render beside the target and move it into place, so a failed render never leaves an empty vhost that the next run would keep.
    sed -e "$vhost_sed" "$SOURCE_DIR/nginx/chartwarden-$vhost_name.conf" > "$vhost_available.new"
    chmod 0644 "$vhost_available.new"
    mv "$vhost_available.new" "$vhost_available"
    ln -sfn "$vhost_available" "$vhost_enabled"
  }
  install_vhost frontend "s#app.chartwarden.cloud#$FRONTEND_DOMAIN#g"
  install_vhost backend "s#api.chartwarden.cloud#$BACKEND_DOMAIN#g"
  install_vhost portal "s#portal.chartwarden.cloud#$PORTAL_DOMAIN#g"
  install_vhost platform "s#platform112026.chartwarden.cloud#$PLATFORM_DOMAIN $BILLING_PLATFORM_DOMAIN#g"
  sed -e "s#storage.chartwarden.cloud#$STORAGE_DOMAIN#g" \
    "$SOURCE_DIR/nginx/chartwarden-storage.conf" > /etc/nginx/sites-available/chartwarden-storage.conf
  ln -sfn /etc/nginx/sites-available/chartwarden-storage.conf /etc/nginx/sites-enabled/chartwarden-storage.conf
  if [ -n "$TENANT_BASE_DOMAIN" ]; then
    sed "s#chartwarden\\.com#$TENANT_BASE_DOMAIN#g" "$SOURCE_DIR/nginx/chartwarden-tenant.conf" >/etc/nginx/sites-available/chartwarden-tenant.conf
    chmod 0644 /etc/nginx/sites-available/chartwarden-tenant.conf
    ln -sfn /etc/nginx/sites-available/chartwarden-tenant.conf /etc/nginx/sites-enabled/chartwarden-tenant.conf
  fi
  # TLS policy: nothing includes it until the operator wires it into a `listen 443 ssl` server (README, "TLS policy").
  # Installed last, just before the config test, with the snippet it replaces kept: its key-exchange line needs OpenSSL 3.5 or
  # newer, so where a vhost already includes it on an older host the config test fails, and the previous file is put back so
  # that the next reload or restart does not pick up a file this host cannot load.
  tls_snippet_prev=
  if [ -f /etc/nginx/snippets/chartwarden-tls.conf ]; then
    tls_snippet_prev=$(mktemp)
    cp -p /etc/nginx/snippets/chartwarden-tls.conf "$tls_snippet_prev"
  fi
  install -m 0644 "$SOURCE_DIR/nginx/chartwarden-tls.conf" /etc/nginx/snippets/chartwarden-tls.conf
  if ! nginx -t; then
    if [ -n "$tls_snippet_prev" ]; then
      install -m 0644 "$tls_snippet_prev" /etc/nginx/snippets/chartwarden-tls.conf
      rm -f "$tls_snippet_prev"
      echo "nginx config test failed: the previous TLS snippet was put back (a vhost that includes the new one needs OpenSSL 3.5 or newer; README, TLS policy)" >&2
    else
      rm -f /etc/nginx/snippets/chartwarden-tls.conf
      echo "nginx config test failed: the new TLS snippet was removed (there was no previous one; a vhost that includes it needs OpenSSL 3.5 or newer; README, TLS policy)" >&2
    fi
    exit 1
  fi
  if [ -n "$tls_snippet_prev" ]; then rm -f "$tls_snippet_prev"; fi
  systemctl reload nginx || systemctl restart nginx
else
  echo "nginx is not installed; skipped nginx config install"
fi

# The object store (SeaweedFS) starts with the first release, not here: its identities are rendered by the release
# image (object-store-provision), which this host does not have until deploy.sh pulls it.
install -d -m 0755 "$DEPLOY_DIR/object-store"
install -m 0644 "$SOURCE_DIR/object-store/audit.json" "$SOURCE_DIR/object-store/fluent-bit.yaml" "$DEPLOY_DIR/object-store/"

echo "Object store config installed; the first deploy.sh starts SeaweedFS on 127.0.0.1:9000."
echo "Application hosts: https://$FRONTEND_DOMAIN, https://$BACKEND_DOMAIN, https://$PORTAL_DOMAIN, https://$PLATFORM_DOMAIN, https://$BILLING_PLATFORM_DOMAIN"
echo "Public S3 endpoint expected by ChartWarden: https://$STORAGE_DOMAIN"
echo "Next: point these DNS records to this VPS, then issue TLS for all six hosts with certbot or your reverse-proxy TLS automation."
