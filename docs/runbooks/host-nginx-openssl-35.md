# Hybrid TLS on the production host's nginx: privately built OpenSSL 3.5

Operator runbook. Nothing here has been run on the production host. It was rehearsed in a throwaway Ubuntu 24.04 container on an
Apple-silicon Mac (arm64, real systemd). Every claim not backed by a file, an official page or a rehearsal is marked
**UNVERIFIED**. The rehearsal logs are not committed; the two scripts they exercised are embedded below.

Why: `deploy/production/nginx/chartwarden-tls.conf` offers `X25519MLKEM768`, which needs nginx built with OpenSSL 3.5 or newer. The
Ubuntu 24.04 nginx is built with OpenSSL 3.0.13 and refuses that line at `nginx -t`.

## 0. The decision in one page

| | Route 1: private OpenSSL, own nginx build (this runbook) | Route 2: move the host to Ubuntu 26.04 LTS |
|---|---|---|
| Gets OpenSSL 3.5+ | OpenSSL 3.5.10 (released 2026-12-01; 3.5 is an LTS line supported until **2030-04-08**, openssl-library.org release policy) | 26.04 ships OpenSSL 3.5.5 with Ubuntu's patches (packages.ubuntu.com, `resolute`) and nginx 1.28.3 |
| Who patches | **You**: rebuild for every OpenSSL 3.5.x and every Ubuntu nginx security update (section 10) | `apt` |
| Change size | One binary under `/opt`, one `dpkg-divert` plus one symlink, rollback in about 2 s (measured) | Whole OS: libc, kernel, systemd, docker, openssh, certbot all change. Ubuntu's upgrade docs describe **no rollback**, only "restore from your backup" |
| Availability | Now | Upgrades from 24.04 were enabled in September 2026 (26.04.1 shipped 2026-08-27; ubuntu-announce, September 2026); third-party repos are disabled during the upgrade |
| Downtime | None expected (0 failed requests in every rehearsed swap) | A reboot plus an interactive `do-release-upgrade`; a rebuilt VPS instead needs a data move and a DNS change (DR/BCP section 4.8.7 is the procedure for a new host, and it records the restore drill as not yet done) |

Recommendation: **Route 1 now.** Route 2 is not clearly better for a single production VPS whose only rollback is a snapshot restore.
Route 2 is the long-term answer and is forced anyway when 24.04 standard support ends (June 2029, Ubuntu release list) or when the
3.5 line ends (2030-04-08): treat this build as a bridge and plan the OS move in a window you choose.

Why the build starts from Ubuntu's source package and not from nginx.org: upstream 1.24.0 is far behind (nginx.org's current stable is
1.30.x and its security advisories list many fixes after 1.24.0). Ubuntu's `1.24.0-2ubuntu7.21` carries 41 security-fix patches on top of
1.24.0 (its `debian/patches/series`, read in the rehearsal) plus `nginx-fix-pidfile.patch` (pid-file handling when nginx daemonises,
which the systemd unit relies on). A vanilla 1.24.0 build would silently drop all of them. The build script therefore takes Ubuntu's own
source package and patch series and the configure flags from your installed binary, and changes only the OpenSSL part, `--sbin-path` and
`--modules-path`. Ubuntu's AppArmor: the nginx packages ship no profile (`dpkg -L nginx nginx-common | grep -i apparmor` was empty in the container; no saved log, so **UNVERIFIED** for the real host: check it).

## 1. What you will end up with

- `/opt/nginx-ossl35/sbin/nginx`: nginx 1.24.0 (Ubuntu patch level) with OpenSSL 3.5.10 **statically linked** (`ldd` shows no libssl or
  libcrypto). The system `libssl3`, `/usr/bin/openssl` and `apt` are not touched.
- `/opt/nginx-ossl35/modules/`: the dynamic modules built from the same source (stream, mail, geoip, image-filter, perl, xslt), which is where a
  relative `load_module modules/x.so;` line may resolve (UNVERIFIED, see section 11). Only these **upstream** modules exist there. Rehearsed: the packaged `libnginx-mod-stream` and
  `libnginx-mod-http-image-filter` also load into this binary by absolute path and serve TLS. A module from another package (headers-more,
  geoip2, echo, lua ...) is not built and would fail `nginx -t` with `dlopen() failed`: the prechecks stop on it (section 12).
- `/usr/sbin/nginx` is **diverted** (dpkg keeps Ubuntu's file at `/usr/sbin/nginx.distrib`) and is a symlink to the private build.
  Why not only a systemd drop-in: (a) nginx's on-the-fly upgrade re-executes the path the running master was started from, so the first
  swap would need a restart; (b) after the policy is live, anything that runs `nginx` by name (certbot's installer, `bootstrap-vps.sh`'s
  `nginx -t`, you) would run Ubuntu's binary and **fail** on the hybrid curve. Rehearsed: with a drop-in only, `nginx -t` and
  `certbot install --nginx` both failed after the policy. The drop-in variant with a `/usr/local/sbin/nginx` symlink works too (section 9,
  "Alternative"), but the diversion makes every path agree. Same pid file (`/run/nginx.pid`: logrotate's and the init script's helpers read it),
  same config (`/etc/nginx`), same log paths, same unit file.

## 2. PRECHECKS on the VPS (read-only; send the output back before building)

Run as a sudo user. Nothing below changes anything.

```bash
uname -m
. /etc/os-release; echo "$PRETTY_NAME"
nginx -V 2>&1
dpkg -l 'nginx*' 'libnginx*'
apt-cache policy nginx
systemctl cat nginx
ls -l /etc/nginx/modules-enabled/
sudo nginx -T 2>/dev/null | grep -nE 'load_module|chartwarden-tls|options-ssl-nginx|ssl_ecdh_curve|listen .*443'
sudo ss -ltnp 'sport = :443'
dpkg-divert --list | grep nginx || echo "no nginx diversion"
df -h /opt /usr /tmp
findmnt -no OPTIONS -T /opt
free -m
nproc
which gpg curl gcc make perl || true
dpkg -l needrestart cron unattended-upgrades 2>&1 | tail -4
command -v certbot; systemctl is-enabled certbot.timer
ls -l /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ /etc/nginx/snippets/
sudo grep -rIl 'PRIVATE KEY\|auth_basic_user_file' /etc/nginx/ || echo "no key material or htpasswd references under /etc/nginx"
```

The names this nginx serves, and whether they point at this machine. The block sets `SITES`, which 6.4 and section 8 use. The root shell of
section 3 is a new shell: before 6.4, paste the printed `SITES="..."` line there (the whole line, quotes included; not only the part after `ALL=`).

One command block that reads the real `server_name` values from the running configuration (nothing is typed in), keeps the real hostnames in `SITES`,
and resolves each:

```bash
ALL=$(sudo nginx -T 2>/dev/null | sed -n 's/^[[:space:]]*server_name[[:space:]]\+\([^;]*\);.*/\1/p' | tr -s ' \t' '\n' | sort -u)
echo "not looked up (catch-all _, wildcards, regular expressions, empty):"; echo "$ALL" | grep -E '^(_|~|"")|\*' || echo "  none"
SITES=$(echo "$ALL" | grep -vE '^(_|~|"")' | grep -v '\*' | sed 's/^\.//' | sort -u | tr '\n' ' '); echo "SITES=\"$SITES\""
for n in $SITES; do ips=$(getent ahosts "$n" | awk '{print $1}' | sort -u | tr '\n' ' '); echo "$n -> ${ips:-DOES NOT RESOLVE}"; done
echo "addresses on this machine:"; ip -4 -o addr show scope global; ip -6 -o addr show scope global
```

What the output means:

- A name whose address is **on this machine** (one of the `ip` lines) points at this nginx directly. A name whose address is a **front end that forwards port 443 to this
  machine** (a load balancer, a provider's proxy) also counts, if you know that is the case.
- `_`, a name with `*`, a `~` regular expression and `""` are catch-all or pattern entries, not hostnames; they are listed, not looked up. A name written with
  a leading dot (`.example.org`) is looked up without the dot (it also covers the subdomains). A wildcard line such as `*.example.org` means the vhost answers
  any subdomain: check one real subdomain by hand if that vhost matters to you.
- The block reads a `server_name ...;` that ends on the same line. A `server_name` continued on the next line is missed: compare the list with
  `sudo nginx -T | grep -A2 server_name` by eye. `localhost` and IP addresses are not public names: take them out of `SITES`. An empty `SITES` (`SITES=" "`) means
  the block found no name: read the names from `nginx -T` by hand.
- **`DOES NOT RESOLVE`** means the name exists only in another DNS view (an internal name, a name that is served by the front end only, or a name that is
  not live). It is not a stop by itself when the listener check above already shows that nginx owns port 443. 6.4 does not need DNS (it connects to
  `127.0.0.1`), but the Mac check of section 8 does: run it only with the names that **do** resolve to this host (take the others out of `SITES` on the
  Mac). If no name resolves to this host at all, stop and send the output: the Mac check would test something else.

Compare with the rehearsal reference (Ubuntu 24.04, arm64, `nginx 1.24.0-2ubuntu7.21`):

- `nginx -V`: `nginx version: nginx/1.24.0 (Ubuntu)` and `built with OpenSSL 3.0.13`. The configure line should contain `--with-compat`,
  `--pid-path=/run/nginx.pid`, `--modules-path=/usr/lib/nginx/modules`, `--conf-path=/etc/nginx/nginx.conf`. A `running with OpenSSL` line
  means the runtime library differs from the build: send it back.
- `systemctl cat nginx`: `Type=forking`, `PIDFile=/run/nginx.pid`, `ExecStart=/usr/sbin/nginx -g 'daemon on; master_process on;'`. A drop-in that only adds
  limits (for example `LimitNOFILE`) is fine; one that changes `Type`, `PIDFile`, `ExecStart` or `ExecReload` means STOP (section 12).
- `ss -ltnp 'sport = :443'`: the listener must be `nginx` itself. If a different process owns 443 (a Traefik/Pangolin front end, a load balancer on the
  host), nginx is not what terminates TLS and this runbook does not apply: STOP. The hostname block above must show at least one name whose address is on
  this machine (or the front end that forwards port 443 to it): otherwise the Mac check of section 8 would test something else.
- `ls /etc/nginx/modules-enabled/` and the `load_module` lines: only Ubuntu's own upstream modules (stream, mail, geoip, image-filter, perl, xslt) are
  rebuilt here. Any other module (headers-more, geoip2, lua ...): STOP.
- `findmnt` must not show `noexec` for `/opt` (the binary would not run).
- `dpkg -l needrestart`: if it is installed, the `NEEDRESTART_MODE=l` in 3.1 keeps it from restarting services during the build packages' install;
  if it is not, a `libc6` upgrade may restart services such as `ssh` and `nginx` (**UNVERIFIED**: the rehearsal upgraded `libc6` with nginx running and nothing restarted):
  apply the pending `apt upgrade` first, in a window you pick, and only then build. `cron` must be installed (`ii`) for the periodic check of
  section 10: if the listing shows `un`, `apt-get install cron`. Unattended upgrades are held off during the swap itself (6.1).
- The last `grep`: key material or `auth_basic_user_file` under `/etc/nginx` means the backup tar of section 5 holds secrets; it is made mode 0700 for that reason, keep it so.
- `uname -m`: the rehearsal was arm64. The VPS is probably `x86_64`; the build script reads the flags from your own binary so it adapts, but
  **an amd64 build was not rehearsed** (an amd64 container on the Mac failed with `exec format error`): **UNVERIFIED**. On an x86_64 host, sections 3 and 4 are themselves the first amd64 proof: they change nothing live, so run them and continue to section 5 only if every expected line appears.
- Disk: the build tree is about 1.9 GB (`/opt/nginx-ossl35-build`), the result 16 MB. Keep 3 GB free on the filesystem holding `/opt`.
- Memory: the rehearsal did not record peak memory (**UNVERIFIED**). The flags include `-flto`. With under 2 GB free RAM, add swap or run the
  build with `JOBS=1`.
- Internet from the VPS to `github.com` (OpenSSL tarball), `openssl-library.org` (signing keys), `archive.ubuntu.com` (nginx source and
  build packages) and `api.github.com` (the periodic check).


The build packages are simulated first, as a required go/no-go at the top of section 3. Send the precheck output above **and** that simulation before building.

## 3. BUILD (the live nginx is not touched)

Stay in one root shell: `sudo -i`.

**3.0 GO / NO-GO (required, before any package is installed): simulate the install, read the result, send the output**

The simulation installs and removes nothing (`apt-get -s`; the `apt-get update` before it only refreshes the package lists). Run it and **send the whole output of this block
and wait for the reply before running 3.1**: the stop rule below is the minimum, not the decision. If you wait long, run this block again right before 3.1 (the package state can move).

```bash
apt-get update
PKGS="build-essential perl libpcre2-dev zlib1g-dev libgd-dev libgeoip-dev libperl-dev libxslt1-dev dpkg-dev gnupg curl ca-certificates"
SIM=$(mktemp); LC_ALL=C apt-get -s install --no-install-recommends $PKGS > $SIM 2>&1 || echo "STOP: apt-get -s failed"; echo "simulation saved in $SIM"
echo "--- apt errors:";               grep -E '^E:' $SIM || echo "none"
echo "--- Remv lines:";               grep -E '^Remv' $SIM || echo "none"
echo "--- protected upgrades:";       grep -E '^Inst (openssh|openssl|docker|containerd|systemd|libsystemd|libssl3|nginx|libnginx)[^ ]* \[' $SIM || echo "none"
echo "--- all upgraded packages:";    grep -E '^Inst [^ ]+ \[' $SIM || echo "none"
echo "--- size:";                     grep -c '^Inst' $SIM; grep -E 'upgraded,|Need to get|additional disk space' $SIM
```

**The stop rule.** GO only if `apt errors`, `Remv lines` and `protected upgrades` all print `none`, the `size` section shows an `Inst` count above 0 and an `upgraded,` line (without
them the simulation did not run). **NO-GO, change nothing and send the output, if there is an `E:` line, any `Remv` line, or any
upgrade of an `openssh`, `openssl`, `docker`/`containerd`, `systemd`/`libsystemd`, `libssl3` (Ubuntu 24.04 names it `libssl3t64`) or `nginx`/`libnginx` package**: an upgrade of
one of those would restart or replace a running service or change the system OpenSSL, which this runbook promises not to do. Other upgrades (see below) are fine.

In the rehearsal, a bare Ubuntu image, the simulation listed 147 `Inst` lines (125 MB to download, 457 MB of disk after install) and upgraded 6 already-installed packages:
`libc6`, `libc-bin`, `libstdc++6`, `libgcc-s1`, `gcc-14-base`, `libzstd1`. They are upgrades `apt upgrade` would make anyway (the C library headers
in `build-essential` need the matching `libc6`); a host kept current has few or none. On a real host, `libc6` or `libzstd1` being replaced makes
Ubuntu's `needrestart` offer to restart services, so the real install sets `NEEDRESTART_MODE=l` (list only; nothing is restarted,
and you restart later in a window you pick).

**3.1 Install and build**, only after a GO that you have been sent back (same shell as 3.0):

```bash
: "${PKGS:?run 3.0 first}"
NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $PKGS
install -d -m 0755 /opt/nginx-ossl35/bin
tee /opt/nginx-ossl35/bin/build.sh >/dev/null <<'SCRIPT_END'
#!/bin/bash
# Build nginx from the Ubuntu source package of the INSTALLED nginx, with a privately built OpenSSL 3.5.x linked statically.
# Touches only /opt/nginx-ossl35-build (scratch) and /opt/nginx-ossl35 (result). Never runs `make install`, never touches
# /usr, /etc, apt's own sources or the running nginx. Run as root. Usage: build.sh [new]   ("new" = remove a previous scratch tree)
set -euo pipefail
umask 022          # /opt/nginx-ossl35 must stay readable for non-root monitoring even if root's umask is 077
export LC_ALL=C    # apt and nginx print translated text under other locales; the parsing below needs the English words

OSSL_VER=3.5.10
OSSL_SHA256=809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03
OSSL_URL=https://github.com/openssl/openssl/releases/download/openssl-$OSSL_VER/openssl-$OSSL_VER.tar.gz
OSSL_KEY_FPR=B146647E45A7B33947AB226B2A2C87D161692D40   # openssl-library.org/source, "canonical trust anchor"
OUT=/opt/nginx-ossl35
B=/opt/nginx-ossl35-build

[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
[ "${1:-}" = new ] && rm -rf "$B"
mkdir -p "$B"/apt/sources.d "$B"/apt/lists/partial "$B"/src "$B"/dl "$OUT"/sbin "$OUT"/modules
cd "$B"

echo "== 1/6 OpenSSL $OSSL_VER: download, sha256, signature"
cd dl
[ -f openssl-$OSSL_VER.tar.gz ] || curl -fsSLO "$OSSL_URL"
curl -fsSLO "$OSSL_URL.asc"
curl -fsSL https://openssl-library.org/source/pubkeys.asc -o pubkeys.asc
echo "$OSSL_SHA256  openssl-$OSSL_VER.tar.gz" | sha256sum -c -
export GNUPGHOME=$B/gnupg; rm -rf "$GNUPGHOME"; mkdir -m 700 "$GNUPGHOME"
gpg --batch --quiet --import pubkeys.asc 2>/dev/null
gpg --batch --list-keys --with-colons | grep -q "^fpr:::::::::$OSSL_KEY_FPR:" || { echo "signing key $OSSL_KEY_FPR not in pubkeys.asc" >&2; exit 1; }
GPG_STATUS=$(gpg --batch --status-fd 1 --verify openssl-$OSSL_VER.tar.gz.asc openssl-$OSSL_VER.tar.gz 2>/dev/null) \
  || { echo "OpenSSL signature did not verify" >&2; exit 1; }
# a release is signed by a subkey; the last VALIDSIG field is the primary key, which must be the pinned fingerprint
printf '%s\n' "$GPG_STATUS" | grep -q "^\[GNUPG:\] GOODSIG " && printf '%s\n' "$GPG_STATUS" | grep -q "^\[GNUPG:\] VALIDSIG .* $OSSL_KEY_FPR\$" \
  || { echo "signature is not a good signature from primary key $OSSL_KEY_FPR" >&2; exit 1; }
echo "signature OK (primary key $OSSL_KEY_FPR)"
gpgconf --kill gpg-agent 2>/dev/null || true
cd "$B"
rm -rf openssl-$OSSL_VER; tar -xzf dl/openssl-$OSSL_VER.tar.gz

echo "== 2/6 nginx: Ubuntu source package of the installed version"
APTO="-o Dir::Etc::SourceList=/dev/null -o Dir::Etc::SourceParts=$B/apt/sources.d -o Dir::State::Lists=$B/apt/lists -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache="
CODENAME=$(. /etc/os-release && echo "$VERSION_CODENAME")
cat > "$B"/apt/sources.d/src.sources <<EOF
Types: deb-src
URIs: http://archive.ubuntu.com/ubuntu
Suites: $CODENAME $CODENAME-updates $CODENAME-security
Components: main
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
apt-get $APTO update -qq
NGX_PKG_VER=$(apt-cache policy nginx | sed -n 's/^  Candidate: //p')
{ [ -n "$NGX_PKG_VER" ] && [ "$NGX_PKG_VER" != "(none)" ]; } || { echo "no candidate version for the nginx package" >&2; exit 1; }
cd src; rm -rf nginx-src ./*.dsc ./*.debian.tar.xz
apt-get $APTO source --download-only -qq "nginx=$NGX_PKG_VER" 2>&1 | grep -v "unsandboxed\|^Download complete" || true
ls nginx_*.dsc >/dev/null 2>&1 || { echo "apt-get source did not fetch nginx $NGX_PKG_VER" >&2; exit 1; }
INST_PKG_VER=$(dpkg-query -W -f='${Version}' nginx 2>/dev/null || true)
[ "$INST_PKG_VER" = "$NGX_PKG_VER" ] || echo "WARNING: installed nginx package is '$INST_PKG_VER' but the newest source is '$NGX_PKG_VER' (the configure flags come from the installed binary, the source from the newest package; compare the two 'configure arguments' lines of the build log)"
# apt verified the downloaded files against the signed Sources index; dpkg-source's own "cannot verify inline signature" warning is expected
# (the uploader's key is not in a keyring on the host) and is not an error. This step also applies the Ubuntu patch series.
dpkg-source -x nginx_*.dsc nginx-src >/dev/null 2>&1 || { echo "dpkg-source failed" >&2; exit 1; }
cd nginx-src

echo "== 3/6 configure (flags = the installed binary's, plus the private OpenSSL)"
BASE_NGINX=/usr/sbin/nginx; [ -x /usr/sbin/nginx.distrib ] && BASE_NGINX=/usr/sbin/nginx.distrib   # after the swap, /usr/sbin/nginx is ours: take the flags from Ubuntu's own binary
ARGS=$("$BASE_NGINX" -V 2>&1 | sed -n 's/^configure arguments: //p')
[ -n "$ARGS" ] || { echo "no configure line from $BASE_NGINX -V" >&2; exit 1; }
case $ARGS in *'`'*|*'$('*|*';'*|*'|'*|*'&'*) echo "unexpected shell characters in the configure line; refusing to eval it" >&2; exit 1;; esac
eval "set -- $ARGS"
./configure "$@" --with-openssl="$B/openssl-$OSSL_VER" --sbin-path="$OUT/sbin/nginx" --modules-path="$OUT/modules" >"$B/configure.log" 2>&1 || { tail -30 "$B/configure.log" >&2; exit 1; }

echo "== 4/6 make (OpenSSL is built inside this step)"
CPUS=$(nproc); make -j"${JOBS:-$(( CPUS > 1 ? CPUS / 2 : 1 ))}" >"$B/make.log" 2>&1 || { tail -30 "$B/make.log" >&2; exit 1; }

echo "== 5/6 install into $OUT only"
install -m 0755 objs/nginx "$OUT/sbin/nginx.new"
mv -f "$OUT/sbin/nginx.new" "$OUT/sbin/nginx"
for m in objs/*.so; do [ -e "$m" ] && install -m 0644 "$m" "$OUT/modules/"; done || true
{
  echo "built:          $(date -u +%FT%TZ)"
  echo "openssl:        $OSSL_VER sha256=$OSSL_SHA256"
  echo "nginx source:   Ubuntu nginx $NGX_PKG_VER (upstream ${NGX_PKG_VER%%-*})"
  echo "binary sha256:  $(sha256sum "$OUT/sbin/nginx" | cut -d' ' -f1)"
  echo "configure:      $ARGS"
} > "$OUT/BUILD-INFO"

echo "== 6/6 result"
"$OUT/sbin/nginx" -V 2>&1 | head -2
echo "BUILD OK: $OUT/sbin/nginx (nothing was swapped; the live nginx is untouched)"
SCRIPT_END
chmod 0755 /opt/nginx-ossl35/bin/build.sh
( time /opt/nginx-ossl35/bin/build.sh new ) 2>&1 | tee /root/ossl35-build.log
```

Expected last lines: `built with OpenSSL 3.5.10 1 Dec 2026` and `BUILD OK`. Notes:

- The tarball is checked against the pinned SHA-256 **and** its detached signature against the OpenSSL release key
  (`B146 647E 45A7 B339 47AB 226B 2A2C 87D1 6169 2D40`, "the canonical trust anchor" on https://openssl-library.org/source/). The SHA-256
  was compared from three places in the research: the release's `.sha256` file, the GitHub release-asset digest and a local `shasum` of the
  downloaded file (all `809c7302...456ca03`). The first two are both on github.com, so the signature is the independent check.
- The nginx source files are checked by apt against Ubuntu's signed `Sources` index. `dpkg-source`'s "cannot verify inline signature" is hidden
  because it is expected. The upstream tarball inside the source package has the same SHA-256 (`77a25416...f2f55d`) as the file nginx.org
  publishes (nginx.org also publishes a `.asc`; not used).
- Rehearsal build time: **34 s wall on 14 cores with all cores, 47 s with the script default of half the cores (`JOBS`), 4.3 CPU-minutes** (arm64, native). Expected scaling: 4.3 CPU-minutes divided by the vCPU
  count, so roughly 4 to 5 minutes on 2 vCPUs (the script then uses one job, `JOBS=2` halves that). On 4 vCPUs the script uses 2 jobs: about 2 to 2.5 minutes of
  compiling, plus the package install and downloads, so roughly 5 to 10 minutes for sections 3 and 4 together. amd64 speed **UNVERIFIED**. The "under an hour" target holds by a wide margin.
- Any failed check stops the script before anything is installed.

Check the result (the live site is untouched):

```bash
/opt/nginx-ossl35/sbin/nginx -V 2>&1 | sed -n 1,3p
ldd /opt/nginx-ossl35/sbin/nginx | grep -Ei 'ssl|crypto' || echo "no libssl or libcrypto dependency (OpenSSL is inside the binary)"
openssl version
cut -c1-140 /opt/nginx-ossl35/BUILD-INFO
```

Expect `built with OpenSSL 3.5.10`, no libssl line, and `openssl version` still **3.0.13**: the system library is unchanged.

## 4. Test the new binary against the live config, before anything is swapped

```bash
/opt/nginx-ossl35/sbin/nginx -t
/usr/sbin/nginx -t
T=$(mktemp -d)
openssl req -x509 -nodes -days 1 -newkey rsa:2048 -subj /CN=t -keyout $T/k -out $T/c 2>/dev/null
cat > $T/t.conf <<EOF
pid $T/t.pid; error_log $T/t.err;
events {}
http { server { listen 127.0.0.1:18443 ssl; ssl_certificate $T/c; ssl_certificate_key $T/k; ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1; } }
EOF
/usr/sbin/nginx -t -c $T/t.conf; echo "old binary, hybrid curve: exit $?"
/opt/nginx-ossl35/sbin/nginx -t -c $T/t.conf; echo "new binary, hybrid curve: exit $?"
```

Expect: both live-config tests `successful`; the old binary fails with `group 'X25519MLKEM768' cannot be set` (exit 1), the new one succeeds
(exit 0). Stop if the first line fails. (Rehearsed.) Run as root, like the unit does: `nginx -t` opens the log files.

## 5. Backups (about a minute)

```bash
BK=/root/ossl35-backup-$(date +%F); install -d -m 0700 $BK
tar -C / -czf $BK/etc-nginx.tgz etc/nginx etc/letsencrypt/options-ssl-nginx.conf etc/logrotate.d/nginx
cp -a /usr/sbin/nginx $BK/nginx.ubuntu
systemctl cat nginx > $BK/nginx.unit.txt
nginx -V > $BK/nginx-V.before.txt 2>&1
dpkg -l 'nginx*' 'libnginx*' > $BK/dpkg.before.txt
ls -l $BK; echo "BK=$BK"
test -s $BK/etc-nginx.tgz && test -s $BK/nginx.ubuntu && test -s $BK/nginx.unit.txt && echo "BACKUP OK"
```

Stop unless `BACKUP OK` is printed. Keep this shell open (the rollback uses `$BK`); if you lose it, set `BK=/root/ossl35-backup-<date>` again.
The directory is mode 0700 and the tar holds your vhosts, snippets and the certbot options file. The key-material check in section 2 tells you
whether anything secret sits under `/etc/nginx` (the certificates themselves live under `/etc/letsencrypt/live`, which is not in the tar).

## 6. The swap (zero-downtime binary upgrade)

Be honest about what this is: **"reload, never a stop" does not describe a binary swap.** A reload re-reads configuration inside the same
binary. A swap starts a new master process from a different executable (nginx's documented on-the-fly upgrade): the new master inherits
the listening sockets, the old master keeps running beside it, and workers hand over. Rehearsal: **0 failed requests of 58,866** on new TLS
connections (6 threads) across the swap. The load was short HTTP/1.1 requests with `Connection: close`; long-lived streams (SSE, websockets,
large uploads) were not tested, and they stay on the old workers until they end. It is still a process replacement: do it in a quiet hour and watch it.

Run the blocks one at a time, in one root shell (they use `$BK`, `$OLD`, `$NEW` and `$SITES`: check `echo "$SITES"` is not empty, else set it again as in section 2). Section 9 holds the way back; **while two masters exist
(`/run/nginx.pid.oldbin` present) the way back is the abort in 6.3, never the rollback of section 9.**

**6.1 Divert Ubuntu's binary name and point it at the new build** (the running nginx is not touched yet)

An unattended `apt` run during this window could upgrade the nginx package and send its own USR2 to the master. The first line keeps the timers off
until 6.5 is done (6.5 turns them back on; so do the undo below, the abort in 6.3 and the rollback of section 9), and the block stops if an upgrade is already running:

```bash
systemctl stop apt-daily.timer apt-daily-upgrade.timer || true
if test -x /opt/nginx-ossl35/sbin/nginx && test -s $BK/nginx.ubuntu && test -s /run/nginx.pid && test ! -e /run/nginx.pid.oldbin \
   && test -z "$(dpkg-divert --list /usr/sbin/nginx)" && ! pgrep -x 'apt|apt-get|dpkg|unattended-upgr' >/dev/null; then
  echo "PRECONDITIONS OK"
  dpkg-divert --add --rename --divert /usr/sbin/nginx.distrib /usr/sbin/nginx && ln -s /opt/nginx-ossl35/sbin/nginx /usr/sbin/nginx && nginx -t && echo "SWAP READY"
else
  echo "STOP: a precondition failed, nothing was changed"
  systemctl start apt-daily.timer apt-daily-upgrade.timer || true
fi
```

Continue only if both `PRECONDITIONS OK` and `SWAP READY` were printed (and `nginx -t` said `successful`). If the divert line stops after
`PRECONDITIONS OK`, undo it (safe: nothing running was touched, and each part acts only if it exists, so it cannot delete Ubuntu's real binary), which also turns the
apt timers stopped above back on, and send the output:

```bash
if [ -L /usr/sbin/nginx ]; then rm /usr/sbin/nginx; fi
if [ -n "$(dpkg-divert --list /usr/sbin/nginx)" ]; then dpkg-divert --remove --rename /usr/sbin/nginx; fi
/usr/sbin/nginx -V 2>&1 | sed -n 2p
systemctl start apt-daily.timer apt-daily-upgrade.timer || true       # the timers stopped at the top of this block
```

`apt` and `dpkg` keep the name `/usr/sbin/nginx` for the divert: a later `apt upgrade` of the nginx package writes the new Ubuntu binary to
`/usr/sbin/nginx.distrib` and leaves your symlink alone (rehearsed: `apt-get install --reinstall nginx` under load).

**6.2 Start the new master beside the old one**

```bash
OLD=$(cat /run/nginx.pid); echo "old master $OLD runs $(readlink /proc/$OLD/exe)"
kill -USR2 $OLD; sleep 3
ls -l /run/nginx.pid /run/nginx.pid.oldbin
NEW=$(cat /run/nginx.pid); echo "new master $NEW runs $(readlink /proc/$NEW/exe)"
```

Expect `/run/nginx.pid.oldbin` to exist, `NEW` to differ from `OLD`, and the new master to run `/opt/nginx-ossl35/sbin/nginx`. If this is not
the case within 10 seconds, run 6.3 and stop.

**6.3 Abort (only if 6.2 or the checks in 6.4 went wrong; the guard keeps it from quitting the only master)**

```bash
OLD=$(cat /run/nginx.pid.oldbin 2>/dev/null); NEW=$(cat /run/nginx.pid)     # re-read from the pid files, so a lost shell does not matter
if [ -n "$OLD" ] && [ "$NEW" != "$OLD" ] && kill -0 $OLD 2>/dev/null; then
  kill -HUP $OLD; sleep 1; kill -QUIT $NEW
  for i in $(seq 30); do [ -e /run/nginx.pid.oldbin ] || break; sleep 1; done
else echo "no second master: nothing to abort (if nginx is down, see section 12)"; fi
M=$(readlink /proc/$(cat /run/nginx.pid)/exe); echo "master runs $M"; ls /run/nginx.pid.oldbin 2>&1 | head -1
case "$M" in
  /opt/nginx-ossl35/*) echo "the master still runs the NEW build: the divert stays and the apt timers stay as they are (off until 6.5 if you have not run it) (if oldbin still exists the new master is draining long connections: wait and run this block again); to go back after that use section 9";;
  *) if [ -L /usr/sbin/nginx ]; then rm /usr/sbin/nginx; fi; if [ -n "$(dpkg-divert --list /usr/sbin/nginx)" ]; then dpkg-divert --remove --rename /usr/sbin/nginx; fi; nginx -V 2>&1 | sed -n 2p
     systemctl start apt-daily.timer apt-daily-upgrade.timer || true;;   # an undone swap: the timers stopped in 6.1 run again
esac
```

After an abort the old master (Ubuntu's binary) serves again, `oldbin` is gone, and the `case` undoes the divert (`built with OpenSSL 3.0.13`); if the
master already runs the new build (you are past 6.5, or the new master has not finished draining) it leaves everything alone. Running it twice is harmless.
New connections go to the old master as soon as the new one is told to quit; only long-lived connections on the new workers delay the end.
Rehearsed, followed by a second swap, with 0 failed of 257,096 requests across divert, undo, abort and two swaps (the guarded blocks of this version).

**6.4 Both masters are serving: check, then drain the old one**

```bash
set -- $SITES; if [ $# -eq 0 ]; then echo "STOP: SITES is empty: set it as in section 2, run nothing else of this block"; fi
for n in $SITES; do echo "$n $(curl -sk -o /dev/null -m 15 -w '%{http_code}' --resolve $n:443:127.0.0.1 https://$n/)"; done
tail -n 20 /var/log/nginx/error.log
kill -WINCH $OLD; sleep 5              # old workers finish their requests and exit; the old master stays as the way back
ps -o pid,ppid,etime,cmd --ppid $OLD,$NEW
```

Each name must answer with the code its site normally returns (a vhost that restricts by network or login may answer `401`, `403` or a redirect: fine; `000`
means no answer: abort with 6.3), and the error log must show no new `emerg`/`crit`. Until 6.5, `kill -HUP $OLD` revives the old
workers and 6.3 still aborts.

**6.5 Point of no return for this swap**

```bash
kill -QUIT $OLD; sleep 2
systemctl is-active nginx; systemctl show -p MainPID --value nginx; cat /run/nginx.pid
readlink /proc/$(cat /run/nginx.pid)/exe       # must be /opt/nginx-ossl35/sbin/nginx
ls /run/nginx.pid.oldbin 2>&1 | head -1        # must be: No such file
systemctl start apt-daily.timer apt-daily-upgrade.timer || true       # the timers stopped in 6.1
```

systemd follows the new master through the pid file: in the rehearsal `MainPID` equalled the pid file within one to three seconds of the old
master quitting. Do not run `systemctl stop` or `restart` while two masters exist.

Fallback, a plain restart in a quiet hour (also rehearsed): after 6.1, `systemctl restart nginx`, then the last line of 6.5 (`systemctl start apt-daily.timer apt-daily-upgrade.timer || true`), because this path skips 6.2 to 6.5. Measured:
new connections refused for **about 30 to 40 ms** (66 to 78 failed of ~36,000 to 40,000 under a 6-thread loop); in-flight requests drain
(`QUIT`). Over a real network and a slower disk it may be longer: **UNVERIFIED**.

## 7. Put the TLS policy live (README "TLS policy", steps 1 and 2)

**Who edits what.** The repo's `deploy/production/nginx/chartwarden-tls.conf` is only the **source of one snippet file**: it is copied to
`/etc/nginx/snippets/` from a checkout of the deployed commit. Where certbot manages the vhosts (the usual case; the section 2 listing of `sites-enabled/` shows it: symlinks into
`sites-available/`) they are live files that are **edited in place on the VPS** by the blocks below, one line each: certbot's `options-ssl-nginx.conf` include becomes the snippet include
(backups first: section 5). The repo's own vhost templates are **not** copied over the live files.

**Order.** The swap (section 6) is a separate step and can be done first: the new binary alone already offers the hybrid group (OpenSSL 3.5's default list contains it),
and until section 7 the vhosts keep certbot's protocol and cipher settings. Section 7 can be a later quiet hour.

**What the snippet changes.** It also fixes the **protocol** to the TLS policy, not only the curve: **TLS 1.3 only** (owner decision; session tickets off, no `ssl_ciphers`,
because the three TLS 1.3 suites are fixed by OpenSSL). After this step a client that speaks nothing newer than TLS 1.2 (Android 9 and older, an old monitoring probe or partner
integration) is **refused at the handshake**: it gets no certificate and no HTTP answer (a failed connection, not an error page; a request to a plain `http://` port still gets its redirect, and the client then fails on the https side). Browsers and
tools from the last several years speak TLS 1.3. The negative TLS 1.2 line of section 8 matters as much as the hybrid one, and the revert to a TLS 1.2 floor is one block (7.3).

**Inbound webhook senders.** Before enabling any inbound webhook sender, verify that it delivers to a TLS 1.3-only endpoint with its own test event (the edge refuses TLS 1.2). Documented to support TLS 1.3 for webhook delivery: Stripe, Twilio. Not settled (no vendor statement found): Postmark, DoseSpot, Claim.MD, Daily.co; ask the vendor and test before enabling, with the revert block (7.3 (a)) ready. This step applies only to the senders enabled at the time: today none is configured (the owner's check of the host found no sender secret and no Claim.MD webhook switch), so the step is a no-op to record.

**Later `certbot --nginx` runs.** Section 11 covers renewals: a plain `certbot renew` renews certificates and reloads (**UNVERIFIED** end to end). A `certbot --nginx` run (a new vhost or certificate install)
can write certbot's options include back; whether it also does so into a vhost you already edited was not tried (**UNVERIFIED**). After any `certbot --nginx` run, repeat the
`nginx -T | grep ...` listing in this section and fix a server that went back to certbot's include.

**7.1 Save the state first (before any edit below; one minute).** Section 5's backup may be days old, and certbot or you may have touched a vhost since. This takes a fresh copy of
`/etc/nginx` (vhosts, snippets, `nginx.conf`) and of the live snippet if one exists, and remembers where it is, so both reverts in 7.3 need no thinking:

```bash
SNAP=/root/tls-policy-before-$(date +%Y%m%d-%H%M%S)
mkdir -p "$SNAP" && tar -C / -czf "$SNAP/etc-nginx.tgz" etc/nginx && { cp -p /etc/nginx/snippets/chartwarden-tls.conf "$SNAP/" 2>/dev/null || true; } \
  && test -s "$SNAP/etc-nginx.tgz" && echo "$SNAP" > /root/tls-policy-snapshot.path && echo "SNAPSHOT $SNAP"
```

Continue only if `SNAPSHOT /root/tls-policy-before-...` was printed.

**7.2 Install and switch the vhosts.** Only after 6.5: the master must be the new binary, otherwise the old one refuses the hybrid curve at reload and the reload fails. From the repo
checkout of the commit you deploy (README step 1; if the checkout is on your Mac, `scp` that one file to the VPS first):

```bash
cd /path/to/the/checkout                       # the directory that holds deploy/production/nginx/ (replace this path)
if [ "$(readlink /proc/$(cat /run/nginx.pid)/exe)" = /opt/nginx-ossl35/sbin/nginx ] && [ -s deploy/production/nginx/chartwarden-tls.conf ]; then
  install -m 0644 deploy/production/nginx/chartwarden-tls.conf /etc/nginx/snippets/ && test -s /etc/nginx/snippets/chartwarden-tls.conf && echo "SNIPPET INSTALLED"
else echo "STOP: the master is not the new build, or the snippet file is not in this directory"; fi
FILES=$(grep -rl 'include /etc/letsencrypt/options-ssl-nginx.conf;' /etc/nginx/); echo "$FILES"
```

`FILES` lists every real file that still includes certbot's options file (certbot appends `# managed by Certbot`; that comment may stay). Each
of those includes, inside a `listen 443 ssl` server, becomes `include /etc/nginx/snippets/chartwarden-tls.conf;`. `grep -r` does not follow the
`sites-enabled` symlinks, so the list holds the real files under `sites-available/` and `conf.d/`. Read the list; if a file is not a TLS vhost,
leave it out of the loop. Continue only if `SNIPPET INSTALLED` was printed and `FILES` is not empty (an empty list is only right if every 443 server already
includes the snippet; the listing below shows it).

```bash
if [ -s /etc/nginx/snippets/chartwarden-tls.conf ] && [ -n "$FILES" ]; then
  for f in $FILES; do sed -i 's#include /etc/letsencrypt/options-ssl-nginx.conf;#include /etc/nginx/snippets/chartwarden-tls.conf;#' "$f"; done
else echo "STOP: no snippet installed, or no file to edit"; fi
grep -rn 'include .*options-ssl-nginx' /etc/nginx/ || echo "no certbot options include left"
nginx -T 2>/dev/null | grep -nE 'server_name|listen .*443|chartwarden-tls|ssl_protocols|ssl_ciphers|ssl_ecdh_curve'
```

Read that last listing: **every server with a `listen ... 443 ssl` line must be followed by the `chartwarden-tls.conf` include**, and no server may
carry its own `ssl_protocols`, `ssl_ciphers` or `ssl_ecdh_curve`. A 443 server without the include keeps serving the old policy: fix it by hand
(the legacy-redirects vhost in the repo already includes the snippet). Then:

```bash
if [ "$(readlink /proc/$(cat /run/nginx.pid)/exe)" = /opt/nginx-ossl35/sbin/nginx ]; then nginx -t && systemctl reload nginx && echo "RELOADED"; else echo "STOP: the master is not the new build"; fi
```

Then run the section 8 check at once. If the reload was refused and a vhost is wrong, the 7.3 full undo (or section 9's tar) restores the vhosts as they were.

**7.3 Two reverts, for a vendor or client that breaks.**

*(a) Back to a TLS 1.2 floor, keeping everything else (recommended first).* TLS 1.3 only is the owner's decision, so this is the owner's call: get the go-ahead first unless the outage is live, and record the change. In the live snippet it restores `ssl_protocols TLSv1.2 TLSv1.3;` and the four-suite `ssl_ciphers`
(the four ECDHE + AEAD suites of the earlier design), tests, and reloads. It keeps a copy first and puts the copy back if the check or the test fails. Run it as one block as root:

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

Expect `TLS 1.2 FLOOR LIVE`. Measured on a throwaway nginx (the repo's snippet and the pinned nginx image) under a 4-worker request loop with a new connection per request: the block ran in
**0.04 s** (including the container exec), **0 failed of 10,598 requests** across it; a TLS 1.2-only client was refused before and served after, and a TLS 1.3 client was served throughout.
`systemctl reload nginx` was `nginx -s reload` there (no systemd in the container): the same signal, **UNVERIFIED** on the real host, where it also reloads the certificates. The refusal path was tried too:
on a snippet whose `ssl_protocols` line did not match, it printed `REVERT REFUSED, snippet put back` and left the file as it was. Running the block twice is harmless. The block does not edit
`ssl_ecdh_curve`, so the hybrid group stays. The repo's committed snippet stays TLS 1.3 only, so a host reverted this way serves TLS 1.2 while the repo says TLS 1.3 only, and the repo's gates cannot see it:
only a scan of the host (section 8) shows which. A copy of the snippet from a later checkout (7.2) puts TLS 1.3 only back. Once the revert is confirmed, delete the `chartwarden-tls.conf.tls13` copy the block leaves in `/etc/nginx/snippets/`.

*(b) Full undo of this step (back to certbot's options on every vhost).* It restores `/etc/nginx` from the 7.1 snapshot, tests, and reloads. The new binary stays; section 9 undoes that.

```bash
SNAP=$(cat /root/tls-policy-snapshot.path) && test -s "$SNAP/etc-nginx.tgz" \
  && tar -C / -xzf "$SNAP/etc-nginx.tgz" && nginx -t && systemctl reload nginx && echo "POLICY UNDONE, vhosts as before 7.1"
```

The extract puts back every file of the snapshot, so a vhost edit made after 7.1 (a certbot certificate install, say) is lost too. The new snippet file is not deleted (nothing includes it any more).
The extract and reload mechanism is the one section 9 rehearsed (0 failures); this exact block was not run on its own (**UNVERIFIED**).

The README's step 2 check uses the same `include` form, because a bare `grep` for the file name also matches the snippet's own comment line, which
names that file. Rehearsed: reload under load, 0 failed of 35,778 (first run) and 33,740 (replay of these blocks). This `reload` is the ordinary
zero-downtime reload. (The new binary alone already offered the hybrid group by default, because OpenSSL 3.5's default list contains it; the
snippet pins the list.)

**7.4 Owner steps after the policy is live: align the http-level `ssl_protocols`, and watch for refused clients.** Both are optional hygiene; (a) changes nothing for a server that includes the snippet, and (b) only reads a log.

*(a) Align the http-level line.* Ubuntu's stock `/etc/nginx/nginx.conf` carries `ssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3;` in its `http {}` block (near line 34, with a trailing `# Dropping SSLv3, ref: POODLE` comment).
It is harmless while every 443 server includes the snippet, because the snippet's own `ssl_protocols TLSv1.3;` overrides it inside each server. Aligning it leaves no line in `nginx.conf` that still names TLS 1.2 or older, and a server added later without the include
cannot serve them. The block acts only if that exact default line is present (the `sed` matches those four tokens and nothing else; any other `ssl_protocols` line is left alone): it backs `nginx.conf` up, replaces the line, tests, reloads, and puts the backup back if any step fails. Run it as root:

```bash
f=/etc/nginx/nginx.conf; bk=/root/nginx.conf.before-ssl-protocols-$(date +%Y%m%d-%H%M%S)
grep -n ssl_protocols "$f"
if grep -qE '^[[:space:]]*ssl_protocols TLSv1 TLSv1\.1 TLSv1\.2 TLSv1\.3;' "$f" && cp -p "$f" "$bk" && test -s "$bk"; then
  echo "BACKUP $bk"
  sed -i 's/^\([[:space:]]*\)ssl_protocols TLSv1 TLSv1\.1 TLSv1\.2 TLSv1\.3;.*$/\1ssl_protocols TLSv1.3;/' "$f" \
    && nginx -t && systemctl reload nginx && echo "HTTP-LEVEL ssl_protocols ALIGNED" \
    || { cp -p "$bk" "$f"; echo "REFUSED, nginx.conf put back"; }
else echo "NOTHING TO DO: no stock http-level ssl_protocols line (or the backup failed); read the line above"; fi
grep -n ssl_protocols "$f"
```

Expected: the first `grep` prints `34:	ssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3; # Dropping SSLv3, ref: POODLE` (the line number may differ), then `BACKUP /root/nginx.conf.before-ssl-protocols-<date>`, the two `nginx -t` lines (`syntax is ok`, `test is successful`), `HTTP-LEVEL ssl_protocols ALIGNED`, and the last `grep` prints `34:	ssl_protocols TLSv1.3;`.
Run a second time, or on a host whose line is not the stock one (edited, or already aligned), the block makes no backup, changes nothing and prints `NOTHING TO DO`: then read the line and edit it by hand if it needs it. If `nginx -t` or the reload fails after the edit, it prints `REFUSED, nginx.conf put back`.
The block, its second run and the refusal path were exercised on a copy of that line in a throwaway container with `nginx` and `systemctl` stubbed, not on the host (**UNVERIFIED** there). The 7.3 (a) revert to a TLS 1.2 floor needs no change here (the snippet's line still overrides this one).

*Undo.* Put the backup back and reload. Only a run that changed the line leaves a backup, so the newest one is the stock file:

```bash
bk=$(ls -t /root/nginx.conf.before-ssl-protocols-* | head -1) && cp -p "$bk" /etc/nginx/nginx.conf && nginx -t && systemctl reload nginx && echo "HTTP-LEVEL ssl_protocols AS BEFORE"
```

The 7.3 (b) full undo also restores `nginx.conf` (to the state of the 7.1 snapshot).

*(b) Count the clients the edge refused.* With TLS 1.3 only, a client that cannot speak it fails the handshake before any request, so it never reaches the access log; only the error log shows it. One line lists them, most frequent first:

```bash
grep SSL_do_handshake /var/log/nginx/error.log | grep -o 'client: [0-9a-fA-F:.]*' | sort | uniq -c | sort -rn
```

It prints one row per client address, `<count> client: <address>` (the current `error.log` only; add the rotated ones with `zgrep SSL_do_handshake /var/log/nginx/error.log.1 /var/log/nginx/error.log.*.gz` if you need the history). It reveals who is being refused and how often, nothing about what they asked for. A few caveats:
**An empty list does not mean nobody was refused.** nginx logs the common "this client cannot speak the protocol" failures (a TLS 1.2-only client gets `unsupported protocol`) at level `info`, and the default `error_log` level (`error`) drops them; only the failures nginx rates `[crit]` reach the file at the default level (the `record layer failure` lines a testssl.sh scan provoked were of that kind).
To see the refused TLS 1.2 clients, raise the level for a bounded window: find where the host sets it (`grep -rn error_log /etc/nginx/`), add `info` after the path in that directive (for example `error_log /var/log/nginx/error.log info;`), `nginx -t && systemctl reload nginx`, let a day or two of traffic pass, run the line above, then take `info` off again and reload. (Measured on a throwaway nginx in a container, not on the host: a TLS 1.2-only client was logged as `[info] ... unsupported protocol ... client: <address>` at level `info` and not logged at the default level.)
`info` makes the file noisier, which is one more reason for the PHI caution below. A failed handshake is not always a legacy client (port scanners and stray non-TLS bytes on 443 also log `SSL_do_handshake() failed`), your own scanner runs show up too, and a client address can be personal data, so keep the list on the host or share counts, not addresses.
**PHI caution:** the rest of `error.log` is not safe to paste or share: other nginx error lines can echo the request line (`request: "GET /path?query ..."`, `upstream: ...`) with whatever the URL carries. Print only the lines this `grep` selects, never `cat`, `tail` or `less` the file into a ticket or a chat.
A client you recognise (a partner integration, a monitoring probe, a vendor sender) is the signal to use 7.3 (a) with the owner's go-ahead; an address you do not recognise is usually noise.

## 8. Verify from your Mac (any OpenSSL 3.5 client)

Run it on the Mac, with every name of `SITES` that resolves to the VPS (section 2). One loop; it prints one line per name and client type:

```bash
SITES="<server_name_1> <server_name_2> <server_name_3>"      # the names of section 2 that resolve to this host
```

```bash
docker run --rm -e SITES="$SITES" alpine:3.23 sh -c 'apk add --no-cache openssl curl >/dev/null 2>&1; openssl version
for n in $SITES; do
  for g in X25519MLKEM768 X25519; do
    echo "$n tls1.3 $g: $(openssl s_client -connect $n:443 -servername $n -tls1_3 -groups $g </dev/null 2>&1 | grep -E "Negotiated TLS1.3 group|Peer Temp Key|Verification|alert|errno" | tr "\n" " ")"
  done
  echo "$n tls1.2 (must be REFUSED): $(openssl s_client -connect $n:443 -servername $n -tls1_2 </dev/null 2>&1 | grep -E "Cipher is|alert|errno" | tr "\n" " ")"
  echo "$n http over tls1.3: $(curl -s -o /dev/null -m 15 -w "%{http_code}" --tlsv1.3 https://$n/)"
done'
```

Expect, per name. The loop text above was extracted from this file and run as written against a private nginx loaded with the repo's snippet (its certificate was self-signed there, so the
rehearsal printed `Verification error: self-signed certificate` and `curl` needed `-k`; with your Let's Encrypt chain expect `Verification: OK`). It is **UNVERIFIED** against the production host:

- `OpenSSL 3.5.x` on the first line.
- `tls1.3 X25519MLKEM768: Negotiated TLS1.3 group: X25519MLKEM768 Verification: OK`: the hybrid group. This is the line that matters.
- `tls1.3 X25519: Peer Temp Key: X25519, 253 bits Verification: OK`: a classical client still works.
- `tls1.2 (must be REFUSED): ...:error:0A00042E:SSL routines:ssl3_read_bytes:tlsv1 alert protocol version:...:SSL alert number 70 New, (NONE), Cipher is (NONE)`: the **negative** test. The TLS 1.2
  handshake **must fail**, and this is what the failure looks like (rehearsed with OpenSSL 3.5.10 against a private nginx loaded with the repo's snippet; the leading hex id and the source line number vary). A line that
  instead shows `New, TLSv1.2, Cipher is ECDHE-...` means TLS 1.2 is still offered: the snippet is not live on that name (7.2 listing, or a server still on certbot's options include). Do **not** read the `Verification:
  OK` that the full `s_client` output prints even on a refused handshake as success: judge by `Cipher is (NONE)` and the alert. The same command alone, for one name:
  `openssl s_client -connect <name>:443 -servername <name> -tls1_2 </dev/null` (no certificate, `no peer certificate available`).
- `http over tls1.3: 200` (or the code the site normally returns): TLS 1.3 and an HTTP answer. A vhost that restricts by network or login may answer `401`, `403` or a redirect: **that is fine, as long as the
  handshake lines above are right**; only `000` (no HTTP answer at all) means the connection failed.
- Any `alert` or `errno` in a **positive** (tls1.3) line, an **empty** text after a colon (no connection or no DNS from the Mac), or no group on the hybrid line, is a failure: section 9 (or the revert 7.3(a) when it is
  a client that needs TLS 1.2). A `Verification` line that reports an error is a certificate-chain problem, not a policy one: send it back, but it does not by itself call for the rollback.

**Vendor test events.** The vendor test-event step of section 7 applies only to the senders enabled at the time. Today none is configured, so record "no sender enabled" and nothing more. Once a sender is enabled, the `tls=` field at the end of each access-log line is the way to see the version it negotiated, provided the host's vhosts log with the `chartwarden_phi_safe` format and the format file with that field is installed (`nginx -T | grep -n chartwarden_phi_safe`; README "Nginx logging"):
`cat /var/log/nginx/chartwarden-*.access.log | grep -o 'tls=[^ ]*$' | sort | uniq -c` counts the negotiated `protocol/cipher` pairs; add a `grep` for the sender's webhook path first to look at one sender. A sender whose test event is never delivered (its dashboard shows a TLS error) or does not show `tls=TLSv1.3/...` cannot use this endpoint: do not enable it, or use 7.3 (a) with the owner's go-ahead.

Browser check: a current Chrome or Firefox should negotiate the hybrid group; Chrome's DevTools Security tab
names the key exchange (**UNVERIFIED**: not run in a browser). Run `testssl.sh --protocols --server-defaults --headers https://<name>` for each name
(README step 3) and keep the output. With TLS 1.3 only, `--protocols` should print (rehearsed with testssl.sh 3.2.5, the `ghcr.io/testssl/testssl.sh:3.2` image, against a private nginx loaded with the repo's snippet; your testssl.sh version may word it differently):

```
 SSLv2      not offered (OK)
 SSLv3      not offered (OK)
 TLS 1      not offered
 TLS 1.1    not offered
 TLS 1.2    not offered
 TLS 1.3    offered (OK): final
```

Any line saying `TLS 1.2    offered` means the snippet is not live on that name. Watch `/var/log/nginx/error.log` for handshake errors for an hour: a hybrid ClientHello is larger (about 1.2 KB)
and an old firewall or proxy could drop it (**UNVERIFIED**; the client then falls back or fails visibly). Run `certbot renew --dry-run` once and keep the output.

## 9. ROLLBACK (copy this block into a second terminal before section 6)

**Two cases.** While `/run/nginx.pid.oldbin` exists (two masters, section 6.2 to 6.4) do not use this section: use the abort in 6.3. After 6.5
(or after any later reboot or restart) use this block. It stops at the first failing line, before it changes the live binary.
One command block, rehearsed under a load loop: **2.0 s, 0 failed requests of 42,747 (and 0 of 40,393 when the guarded block below was replayed).** Set `BK=/root/ossl35-backup-<date>` first if the shell
that made the backup is gone.

```bash
(
set -e
test -n "$BK"
test -s $BK/etc-nginx.tgz
test -x /usr/sbin/nginx.distrib        # if missing: cp -a $BK/nginx.ubuntu /usr/sbin/nginx.distrib, then run this block again
test ! -e /run/nginx.pid.oldbin        # two masters: use 6.3, not this block
test -L /usr/sbin/nginx                # the symlink of 6.1 must be there (otherwise there is nothing to roll back)
tar -C / -xzf $BK/etc-nginx.tgz        # vhosts and certbot options as they were: the old binary cannot parse the hybrid curve
/usr/sbin/nginx.distrib -t             # Ubuntu's binary must accept the restored config; if this fails, stop and read it
rm /usr/sbin/nginx
dpkg-divert --remove --rename /usr/sbin/nginx
invoke-rc.d nginx upgrade              # USR2 + QUIT of the old master, as nginx(8) describes
sleep 1
test "$(readlink /proc/$(cat /run/nginx.pid)/exe)" = /usr/sbin/nginx    # the running master is Ubuntu's binary again
nginx -V 2>&1 | sed -n 2p                  # says OpenSSL 3.0.13
test "$(systemctl is-active nginx)" = active
rm -f /etc/cron.d/nginx-ossl35-check   # the periodic check of section 10 has nothing to check any more
systemctl start apt-daily.timer apt-daily-upgrade.timer || true
echo "ROLLBACK OK"
)
```

Expect `ROLLBACK OK`. If it does not print and the failing line was the `-t`, nothing live changed: send the output. If it stopped after the `rm`
(for example `nginx.distrib` vanished), nginx is still running on the old master, but run `cp -a $BK/nginx.ubuntu /usr/sbin/nginx` at once so that
the name exists, then `invoke-rc.d nginx upgrade`.
The extracted tar also puts back any vhost edit made after the backup (a certbot certificate install on a vhost,
for example): compare with what you expect. The snippet file stays on disk, unused. To roll back only the policy and keep the new binary: use 7.3 (a) to go back to a TLS 1.2 floor (the usual need, a client that cannot speak TLS 1.3) or 7.3 (b) to put every vhost back
as it was before 7.1; or extract the section 5 tar and `nginx -t && systemctl reload nginx`, stop there.

Alternative if you do not want `dpkg-divert` (rehearsed too): leave `/usr/sbin/nginx` alone; use a systemd drop-in and a `PATH` symlink. The first swap then
needs a restart (the old master would re-execute `/usr/sbin/nginx`), and anything calling `/usr/sbin/nginx` by absolute path still gets Ubuntu's binary:

```bash
install -d /etc/systemd/system/nginx.service.d
tee /etc/systemd/system/nginx.service.d/ossl35.conf >/dev/null <<'EOF'
[Service]
ExecStartPre=
ExecStartPre=/opt/nginx-ossl35/sbin/nginx -t -q -g 'daemon on; master_process on;'
ExecStart=
ExecStart=/opt/nginx-ossl35/sbin/nginx -g 'daemon on; master_process on;'
ExecReload=
ExecReload=/opt/nginx-ossl35/sbin/nginx -g 'daemon on; master_process on;' -s reload
EOF
ln -s /opt/nginx-ossl35/sbin/nginx /usr/local/sbin/nginx
systemctl daemon-reload && systemctl restart nginx
```

(Its rollback: delete the drop-in and the symlink, `systemctl daemon-reload`, restore the tar, `systemctl restart nginx`.)

## 10. You now own patching for nginx AND OpenSSL on this binary

`apt` no longer updates what terminates your TLS. Two advisory feeds matter, plus the periodic check below:

- OpenSSL: https://openssl-library.org/news/secadv/ and https://openssl-library.org/news/. The 3.5 line is LTS until 2030-04-08; patch
  releases come out irregularly and a security fix needs your rebuild within days.
- nginx: https://nginx.org/en/security_advisories.html and Ubuntu's notices for the package (https://ubuntu.com/security/notices?package=nginx;
  list: https://lists.ubuntu.com/archives/ubuntu-security-announce/). Ubuntu's fix arrives as a new `1.24.0-2ubuntu7.N` source package; `apt` will
  install the now-unused packaged binary, and your build must follow it.

Periodic check (install once; it runs weekly). It compares the OpenSSL inside the binary with the newest 3.5.x tag on GitHub and the Ubuntu source version the binary was built
from with the package candidate; exit 0 current, 1 rebuild due, 2 could not decide:

```bash
tee /opt/nginx-ossl35/bin/check-patch-level.sh >/dev/null <<'SCRIPT_END'
#!/bin/bash
# Periodic (weekly) patch check for the privately built nginx: is the OpenSSL inside the binary the newest 3.5.x, and has Ubuntu published
# a newer nginx source package than the one this binary was built from?
# One line on stdout. Exit 0 = current, 1 = a rebuild is due, 2 = could not decide (network, parse). Sends nothing but one
# anonymous GET to the public GitHub tags API (no token, no host data).
# Env (for tests): NGINX_BIN (default /opt/nginx-ossl35/sbin/nginx), BUILD_INFO, OSSL_TAGS_FILE (a saved API reply instead of the network).
set -u
export LC_ALL=C
NGINX_BIN=${NGINX_BIN:-/opt/nginx-ossl35/sbin/nginx}
BUILD_INFO=${BUILD_INFO:-/opt/nginx-ossl35/BUILD-INFO}
SERIES=3.5
TAGS_URL="https://api.github.com/repos/openssl/openssl/git/matching-refs/tags/openssl-$SERIES.?per_page=100"

built=$("$NGINX_BIN" -V 2>&1 | sed -n 's/^built with OpenSSL \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')
[ -n "$built" ] || { echo "ERROR cannot read 'built with OpenSSL' from $NGINX_BIN -V"; exit 2; }

if [ -n "${OSSL_TAGS_FILE:-}" ]; then tags=$(cat "$OSSL_TAGS_FILE"); else tags=$(curl -fsS --max-time 20 "$TAGS_URL") || { echo "ERROR cannot reach $TAGS_URL (built=$built)"; exit 2; }; fi
latest=$(printf '%s' "$tags" | grep -o "refs/tags/openssl-$SERIES\.[0-9][0-9]*\"" | sed 's#refs/tags/openssl-##; s#"##' | sort -V | tail -1)
[ -n "$latest" ] || { echo "ERROR no openssl-$SERIES.N tags in the reply (built=$built)"; exit 2; }

src_built=$(sed -n 's/^nginx source: *Ubuntu nginx \([^ ]*\) .*/\1/p' "$BUILD_INFO" 2>/dev/null)
cand=$(apt-cache policy nginx 2>/dev/null | sed -n 's/^  Candidate: //p')
{ [ -n "$src_built" ] && [ -n "$cand" ] && [ "$cand" != "(none)" ]; } || { echo "ERROR cannot read the built source version ($BUILD_INFO) or the apt candidate (built=$built latest=$latest)"; exit 2; }
pid=$(cat /run/nginx.pid 2>/dev/null); exe=$(readlink "/proc/$pid/exe" 2>/dev/null || true)
[ -n "$exe" ] || { echo "ERROR cannot read the running master's binary (nginx not running, or not root) (built=$built latest=$latest)"; exit 2; }
status=0; why=""
if [ "$(printf '%s\n%s\n' "$built" "$latest" | sort -V | tail -1)" != "$built" ]; then status=1; why="$why openssl-behind"; fi
if dpkg --compare-versions "$cand" gt "$src_built"; then status=1; why="$why ubuntu-nginx-newer"; fi
# the RUNNING master must be the installed private binary (not Ubuntu's after a rollback, not a replaced file: "(deleted)" never equals the path)
[ "$exe" = "$(readlink -f "$NGINX_BIN")" ] || { status=1; why="$why running-master-is-not-the-installed-binary"; }

[ $status = 0 ] && tag=OK || tag="STALE:${why# }"
echo "$tag openssl_built=$built openssl_latest=$latest nginx_src_built=$src_built nginx_ubuntu_candidate=$cand running=$exe"
exit $status
SCRIPT_END
chmod 0755 /opt/nginx-ossl35/bin/check-patch-level.sh
/opt/nginx-ossl35/bin/check-patch-level.sh; echo "exit $?"
echo '17 6 * * 1 root apt-get -qq update; /opt/nginx-ossl35/bin/check-patch-level.sh 2>&1 | logger -t nginx-ossl35-check' > /etc/cron.d/nginx-ossl35-check
```

Output is one line, for example `OK openssl_built=3.5.10 openssl_latest=3.5.10 nginx_src_built=1.24.0-2ubuntu7.21 nginx_ubuntu_candidate=1.24.0-2ubuntu7.21`, or
`STALE:openssl-behind ...`. The cron line runs weekly (Mondays 06:17) and only writes the line to the journal (`journalctl -t nginx-ossl35-check -n 5`); nothing alerts you
unless you wire it, so also put a monthly look at that line in your calendar. **Exit 2 (`ERROR ...`) is not "fine": the check could not decide, so treat it like
a rebuild due until you know why.** A new OpenSSL tag can exist a few hours before its tarball is attached; the build then stops at the download or checksum
and changes nothing, so retry later. Rehearsed against the real feed and five fake inputs (older OpenSSL build, older source version, empty reply, a binary with
no OpenSSL line, a rebuilt file not yet swapped in): each gave the expected line and exit code (rehearsed in the final replay).

Rebuild procedure (also after any Ubuntu nginx security update):

1. Read the new release on https://openssl-library.org/source/. Take the SHA-256 from the release's `.sha256` file and compare it with the GitHub
   release-asset digest (`gh api repos/openssl/openssl/releases/tags/openssl-3.5.N --jq '.assets[] | select(.name|endswith(".tar.gz")) | .digest'`).
   If the signing-key fingerprint on that page is no longer `B146 647E ... 2D40`, stop and ask.
2. In `/opt/nginx-ossl35/bin/build.sh` change `OSSL_VER` and `OSSL_SHA256` only; `apt-get update`; `/opt/nginx-ossl35/bin/build.sh new`.
3. `/opt/nginx-ossl35/sbin/nginx -t`, then swap with the steps 6.2 to 6.5 (the build replaced the file atomically, and `/usr/sbin/nginx` already points at it,
   so the USR2 starts the new file) and keep the human go between WINCH and QUIT. `invoke-rc.d nginx upgrade` does USR2 and QUIT in one step: rehearsed
   in the drop-in layout (**1.0 s, 0 failed requests of 36,087**) and, through the diverted symlink, only by the `apt-get install --reinstall nginx`
   postinst (0 of 74,468); that exact command in the diverted layout was not replayed (**UNVERIFIED**, same mechanism). Afterwards
   `readlink /proc/$(cat /run/nginx.pid)/exe` must print `/opt/nginx-ossl35/sbin/nginx` (the check script compares the same thing).
4. `/opt/nginx-ossl35/bin/check-patch-level.sh` must print `OK`. Update the records (section 13). `rm -rf /opt/nginx-ossl35-build` (about 1.9 GB).

A newer OpenSSL series (3.6, 4.x) is not covered: the check, the URLs and the policy text are written for 3.5.

## 11. What apt, certbot and logrotate do afterwards (each tried in the rehearsal)

- **`apt upgrade` / `apt install --reinstall nginx`** (including unattended upgrades): dpkg writes Ubuntu's binary to `/usr/sbin/nginx.distrib`; the
  diversion and symlink stay; the package's postinst runs `invoke-rc.d nginx upgrade`, which re-executes `/usr/sbin/nginx`, i.e. your build again.
  Rehearsed under load: still the private binary afterwards, 0 failed of 74,468. If you later remove the nginx package, take the symlink and diversion out
  (`rm /usr/sbin/nginx; dpkg-divert --remove --rename /usr/sbin/nginx`). `dpkg --verify nginx` only flags a missing man page in the container.
- **certbot**: its nginx installer runs `nginx` by name for `-t` and reload; with the diversion that is your build. Rehearsed: `certbot install --nginx`
  with a throwaway certificate deployed it, ran the test and reload with the private binary, and kept the snippet include. **Not exercised**: a real
  `certbot renew` against Let's Encrypt (needs the ACME service), so the renewal timer and its deploy hook are **UNVERIFIED** end to end; the
  `--dry-run` in section 8 is the check. certbot may write `include /etc/letsencrypt/options-ssl-nginx.conf;` into a **new** vhost: fix it as README step 2 says.
  A `certbot --nginx` run is the case to watch: it can bring certbot's include back, so after one, repeat the `nginx -T` listing of section 7 (whether it touches a vhost
  you already edited was not tried: **UNVERIFIED**). A plain `certbot renew` is expected to leave the vhosts alone (the certificate paths in them do not change), **UNVERIFIED** until `certbot renew --dry-run` and the next real renewal have passed.
- **logrotate**: `/etc/logrotate.d/nginx` calls `invoke-rc.d nginx rotate`, which sends USR1 to the pid in `/run/nginx.pid` by process name `nginx`. Rehearsed
  with `logrotate -f`: workers reopened the new log file. Keep the binary named `nginx` (it is).
- **`bootstrap-vps.sh`** (README: do not re-run it on a live host): its `nginx -t` now tests with your binary, which is what you want. It ends with
  `systemctl reload nginx || systemctl restart nginx`, so a failed reload there becomes a restart (a gap of tens of milliseconds, rehearsed): another reason
  not to run it on the live host.
- **systemd**: unit unchanged; `reload` and `restart` rehearsed with the private binary.
- Dynamic modules: your build made its own upstream modules (stream, mail, geoip, image-filter, perl, xslt) in `/opt/nginx-ossl35/modules/`.
  Which directory a relative `load_module modules/x.so;` line resolves to (the prefix's `modules/` or the `--modules-path` directory) was not tested
  (**UNVERIFIED**); either way an upstream module of the same version loads. Ubuntu's packaged `libnginx-mod-stream` and
  `libnginx-mod-http-image-filter` also loaded by absolute path in the rehearsal; no other package module was tried (**UNVERIFIED**), and a module
  from a package that is not built here (headers-more, geoip2 ...) fails `nginx -t` with `dlopen()`: that is a stop condition in section 12.

## 12. STOP CONDITIONS (stop, change nothing more, send the output)

- `nginx -V` shows a build that is not Ubuntu's (nginx.org repo, a PPA, a source build), or `systemctl cat nginx` shows a drop-in or unit that changes
  `Type`, `PIDFile`, `ExecStart` or `ExecReload`.
- `ss -ltnp 'sport = :443'` shows a listener that is not nginx; or `modules-enabled`/`load_module` names a module that is not one of the upstream
  modules built here; or `/opt` is mounted `noexec`.
- The OS is not Ubuntu 24.04, or `uname -m` is neither `x86_64` nor `aarch64`. (The rehearsal covered arm64 only; on `x86_64` sections 3 and 4 are the first amd64 proof, so do not go past section 4 unless every expected line there appeared.)
- The required go/no-go at the top of section 3 (`apt-get -s install`) shows a `Remv` line, or an upgrade of an `openssh*`, `openssl`, `docker*`/`containerd*`, `systemd*`/`libsystemd*`,
  `libssl3*` or `nginx*`/`libnginx*` package, or an `E:` line, or the simulation was not sent back (and answered) before the install: do not install anything.
- Less than 3 GB free for `/opt`, or the build is killed (out of memory): add swap or `JOBS=1`; do not install a partial result.
- `sha256sum -c` or the signature check fails, or the signing key is not the pinned fingerprint.
- The new binary is not `built with OpenSSL 3.5.10`, or `/opt/nginx-ossl35/sbin/nginx -t` fails on the live config.
- `dpkg-divert --list | grep nginx` already shows a diversion before section 6.
- After `USR2` the pid files or the new master do not appear within 10 seconds, or the error log shows `[emerg]` or `[alert]`: abort (6.3), not rollback.
  If nginx is not running at all, do not improvise: `systemctl start nginx` after `/usr/sbin/nginx -t` passes (with `/usr/sbin/nginx` still the symlink
  to the private build), and if it will not start, run the rollback block of section 9 with its `invoke-rc.d nginx upgrade` line replaced by `systemctl start nginx` (the upgrade
  action needs a running master; **UNVERIFIED** for a stopped nginx, it was only rehearsed with a running one). If 6.1 ran and neither 6.3 nor 6.5 did afterwards, the apt timers
  are still stopped: `systemctl start apt-daily.timer apt-daily-upgrade.timer` once nginx runs again.
- After the swap: any rise in 5xx or TLS handshake errors from a known client, or the Mac check not showing `X25519MLKEM768`: section 9.
- After section 7: the Mac check's TLS 1.2 line showing a real cipher instead of `Cipher is (NONE)` (the snippet is not live on that name: do not call it done, repeat the 7.2 listing), or a known client or vendor that fails the
  handshake because it speaks nothing newer than TLS 1.2: ask the owner, then revert with 7.3 (a) (at once, if the outage is live); do not edit the snippet by hand.
- Any step in this runbook that does not print what it says it will print.

If you stop anywhere after 6.1 without having finished 6.5, the abort of 6.3 or the rollback of section 9, the apt timers are still stopped:
`systemctl start apt-daily.timer apt-daily-upgrade.timer`.

## 13. Records to keep for the register

Date and operator; `uname -m` and OS version; `nginx -V` before (`$BK/nginx-V.before.txt`) and after; `dpkg -l` before and after; the Ubuntu source package
version (`/opt/nginx-ossl35/BUILD-INFO`, `nginx source:`); OpenSSL version, tarball SHA-256 and the signature line (`/root/ossl35-build.log`); `binary sha256:`
from `BUILD-INFO`; the Mac `s_client` output of section 8; the `testssl.sh` output; the `certbot renew --dry-run` output; the first check line; the
`dpkg-divert --list` line. The security-control register row for this encryption control needs an accurate gap line once this is done; that edit needs the owner's approval.

## 14. Evidence and open items

Rehearsal (Ubuntu 24.04 arm64 container `cwtls-host`, real systemd as PID 1 via `--privileged --cgroupns=host`): baseline with Ubuntu's binary: hybrid refused (handshake
failure), classical X25519 and TLS 1.2 work. New binary: `Negotiated TLS1.3 group: X25519MLKEM768`; classical `X25519`; plain curl negotiates the hybrid group. (These rehearsals ran
under the earlier TLS 1.2 floor design, where a TLS 1.2 policy suite was accepted and a dropped suite refused; their load figures below still stand for the swap, not for the policy.)
The TLS 1.3-only policy was rehearsed separately, not on this container: the repo's live test (private nginx loaded with the committed snippet) shows a TLS 1.2, 1.1 or 1.0 handshake refused
(`tlsv1 alert protocol version`, no certificate) where a permissive control accepts it; a throwaway nginx under a 4-worker loop gave the revert of 7.3 (a) in 0.04 s with 0 failed of 10,598 requests, and
testssl.sh 3.2.5 printed the section 8 lines. The policy reload under load with TLS 1.3 only was **not** rehearsed on the real binary of this runbook (**UNVERIFIED**; the earlier figure below is the TLS 1.2 floor policy). Swap by USR2: 0 failures of 58,866. Restart: about 32 to 38 ms of refused connections. In-place
upgrade: 0 of 36,087. Policy reload: 0 of 35,778. `apt --reinstall`: 0 of 74,468. Rollback: 2.0 s, 0 of 42,747.

The command blocks of sections 2 to 10 were also replayed (extracted from this file by script) in a fresh container, with these exceptions: the host name
and docker network in section 8 were swapped for the container's, `BK` was set by hand, the rollback and abort blocks ran in the same shell as the swap,
and certbot and the cron job were not part of the replay. The hostname block of section 2, the go/no-go of 3.0 (its patterns were only tried on sample lines),
the per-name check of 6.4 and the section 8 loop (run once against a public server, not this nginx) were written afterwards and were not replayed
against the rehearsal container (**UNVERIFIED** there). Results: build 49 s, the abort path returned to Ubuntu's binary, a second swap and the policy reload
gave 0 failures of 257,096 and 33,740, the rollback 0 of 40,393 and the hybrid group refused again afterwards (the rehearsal log, kept by the
person who prepared this runbook, not on the VPS). All load figures are for short HTTP/1.1 requests with `Connection: close` from a client on the
same Docker network: long-lived connections and real network latency were not covered (**UNVERIFIED**). Disk and memory: scratch tree 1.9 GB and result
16 MB (measured with `du` in the container; no saved log); the dependency install was 457 MB (125 MB download), 16 to 54 s in the three rehearsal runs.

**UNVERIFIED**: the real host's `nginx -V`, OS, arch, modules and unit; an amd64 build and its time; build peak memory; a real certbot renewal; a browser's
negotiated group; middlebox behaviour with the larger ClientHello; the restart gap over a real network; whether the VPS's `apt-get -s` list matches the rehearsal's;
how the 26.04 upgrade would behave on this specific host.

**To make this exact:** send the person who prepared this runbook the output of every command in section 2 (and the simulation file). Nothing in it is secret;
the key-material `grep` prints file names only.
