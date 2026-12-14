# ChartWarden's M36 scanner runtime, based on the official Cisco-Talos Alpine ClamAV image.
#
# Wolfi's configured trusted package repository still publishes 1.5.2-r7, which contains the HIGH ClamAV findings
# reported by the release image gate. The official 1.5.5 Alpine image is pinned to its verified digest. Its current
# manifest publishes linux/amd64 only; the production runner is x86_64, while ARM development hosts need emulation.
# ChartWarden's GHCR publish workflow still scans, signs and attests the resulting application image.
#
# The official entrypoint chowns /var/lib/clamav on startup (preserving the existing named-volume contents), fetches
# initial signatures, and runs freshclam plus clamd. The existing config mount keeps the alert-on-unscannable policy,
# TCP-only private-network service, and non-root clamd user. FRESHCLAM_CHECKS matches the previous 12/day default.
FROM clamav/clamav:1.5.5@sha256:cc5dfc094ba3afcec914ce00a860e9263d24ac6625131fc69c943cdd2bae5f56

# Refresh the official Alpine 3.24 base packages from its configured trusted repositories. The pinned upstream image
# predates fixes already published for its BusyBox and OpenSSL runtime libraries; upgrade only those affected packages.
RUN apk upgrade --no-cache busybox libcrypto3 libssl3

ENV FRESHCLAM_CHECKS=12

COPY freshclam.conf /etc/clamav/freshclam.conf

VOLUME /var/lib/clamav
EXPOSE 3310
