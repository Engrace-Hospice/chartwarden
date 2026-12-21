# Edge TLS 1.3-only rollout on the production host (CW-TX-01), 2026-12-13

**This is the operator's report, not repo evidence.** The owner reported the facts below on 2026-12-13. The repo holds no capture of
any of it: the raw `testssl.sh` output, the nginx logs and the host files stay with the owner, privately. Host names, addresses and
client addresses are left out on purpose (`<host>`, `<site>`, `<owner-ip>`). The register row is `CW-TX-01` in
`compliance/controls.yaml`; the policy is [`deploy/production/nginx/chartwarden-tls.conf`](../../deploy/production/nginx/chartwarden-tls.conf)
and SECURITY_HARDENING §4.3.

## What was installed

| Item | Reported value |
|---|---|
| File | `deploy/production/nginx/chartwarden-tls.conf` at commit `ff18d65ac`, git blob `dd3120efe98fe4fdc925a0e6d79ffb8b6f1aa6bf`, sha256 `eb1423463a20808c82764e04ac6180df4159f2be4c0cc475c43081fafef19406` (these are the hashes of the repo file; a `sha256sum` of the installed copy is not reported) |
| When live | about 2026-12-13 18:06 UTC (10:06 PT) |
| Where | `/etc/nginx/snippets/` on the production host's nginx; all five live 443 vhosts include it; no certbot options include is left |
| Checks at install | `nginx -t` ok; `systemctl reload nginx` ok |

## Before the change (operator-reported)

- `certbot renew --dry-run` succeeded for all three certificates.
- 33 hours of `tls=` access-log counts: 36 TLS connections, 35 TLSv1.3 and one TLSv1.2. The one TLSv1.2 client was a WordPress/Jetpack
  scanner probing `/xmlrpc.php` (HTTP 405).

## After the change: `testssl.sh` 3.2.5 from the owner's Mac against one site (operator-reported)

- SSLv2, SSLv3, TLS 1, TLS 1.1 and TLS 1.2: not offered. TLS 1.3: offered (final).
- ALPN: `http/1.1` only.
- Certificate: ECDSA P-256, Let's Encrypt (chain YE2).
- HSTS `max-age=63072000; includeSubDomains`; `X-Frame-Options: DENY`; `X-Content-Type-Options: nosniff`; a CSP and a Referrer-Policy present.
- Server banner `nginx/1.24.0 (Ubuntu)`.
- OCSP stapling: not offered (the certificate has no OCSP URI). CAA record: not offered.
- "Session Tickets: yes, hint 86400" although the snippet sets `ssl_session_tickets off`. See the next section.
- During the probes the nginx `error.log` showed `[crit] SSL_do_handshake() failed (SSL: error:... wrong version number / record layer failure)` lines, from the owner's own address only.

## Session tickets: why testssl says "yes" with `ssl_session_tickets off`

This section is **not** the operator's report: it is the repo author's own analysis, with no capture kept in the repo. The 86400 hint equals `ssl_session_timeout 1d`. Each claim is labelled by how it is known.

- **Documented (OpenSSL 3.5 `SSL_CTX_set_options(3)`, `SSL_OP_NO_TICKET`):** OpenSSL uses stateless tickets by default. `SSL_OP_NO_TICKET` stops stateless tickets being issued; in TLS 1.2 and below no ticket is sent at all, in TLS 1.3 *a stateful ticket will be sent* (a ticket wrapping a session id, the session itself cached on the server). Suppressing every ticket in TLS 1.3 is a separate call, `SSL_CTX_set_num_tickets(0)`.
- **Documented (nginx source, release 1.29.3: `ngx_http_ssl_module.c` merge of `ssl_session_tickets` and `ngx_ssl_new_session` in `ngx_event_openssl.c`):** `ssl_session_tickets off` sets `SSL_OP_NO_TICKET` on the context; nginx stores a TLS 1.3 session in its shared cache only when that option is set. The host runs nginx 1.24.0; that this logic is the same there was not checked. nginx's directive documentation says only "Enables or disables session resumption through TLS session tickets".
- **Measured (private `nginx:stable` container on loopback, nginx 1.30.9, OpenSSL 3.5.10, the committed snippet loaded unchanged, probed with `openssl s_client -tls1_3`, 2026-12-13):** the server sent two NewSessionTickets with lifetime hint 86400 s, a second connection presenting the saved session was `Reused, TLSv1.3`, and the saved session was 848 bytes against 1112 bytes with only `ssl_session_tickets on` changed. The key-exchange group negotiated was X25519MLKEM768.
- **Inferred:** the smaller opaque ticket is consistent with a stateful handle instead of an encrypted session, and testssl's "yes, hint 86400" is therefore TLS 1.3 stateful resumption through `ssl_session_cache shared:cw_tls:10m`, not a ticket protected by a long-lived key. The host itself was not probed for this.
- **Consequence (inferred from the above):** no ticket encryption key exists, so no long-lived key can expose the resumption secrets of earlier sessions; resumption state lives in the server's shared-memory cache for up to one day. Forward secrecy of the key exchange is not changed by this setting.

## What this record does not show

A real browser's negotiated group, and the group the host negotiates after the snippet (the earlier hybrid-group check was made before it); the other four names' own scans; HSTS and the redirects on any name but the scanned one; any inbound vendor sender (none is configured, and vendor TLS 1.3
delivery is unsettled for four vendors); the Pangolin/Traefik edge; outbound partners (classical); internal hops; the HSTS standard
and preload stance (an open owner decision); the Mac check loop and a browser login (not reported yet).
