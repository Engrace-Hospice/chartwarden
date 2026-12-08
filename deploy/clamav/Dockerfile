# ChartWarden's M36 scanner runtime, based on the official Cisco-Talos ClamAV image.
#
# Wolfi's configured trusted package repository still publishes 1.5.2-r7, which contains the HIGH ClamAV findings
# reported by the release image gate. The official 1.5.5 image is pinned to its verified multi-architecture digest;
# ChartWarden's GHCR publish workflow still scans, signs and attests the resulting application image.
#
# The official entrypoint chowns /var/lib/clamav on startup (preserving the existing named-volume contents), fetches
# initial signatures, and runs freshclam plus clamd. The existing config mount keeps the alert-on-unscannable policy,
# TCP-only private-network service, and non-root clamd user. FRESHCLAM_CHECKS matches the previous 12/day default.
FROM clamav/clamav:1.5.5-debian@sha256:486d0e5f2f54efe773304043ea26b74b1e4d64d7d22c54b32e596ad3634c58fd

ENV FRESHCLAM_CHECKS=12

COPY freshclam.conf /etc/clamav/freshclam.conf

VOLUME /var/lib/clamav
EXPOSE 3310
