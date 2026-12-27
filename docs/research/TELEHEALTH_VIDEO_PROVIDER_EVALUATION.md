# Telehealth video provider evaluation (Daily.co, LiveKit Cloud, self-hosted LiveKit)

Status: research with a proposed recommendation; direction unchanged. It changes no decision, enables nothing and asserts no agreement.
Base: `main` at `5d3155be001a007a9f115282a506ae2234d6a8d1`. All external sources were accessed **2026-12-26**.

Labels used: **Verified** (read in the cited vendor or government source), **Estimate** (our arithmetic on stated assumptions),
**Assumption**, **Proposal**, **Unverified** (not found or not read; do not rely on it), **Quote** (no public price).
A statement with a source link is Verified unless it says otherwise. Sources were read through a page-summarising fetch or
search tool; re-read the original before quoting a term in a contract. The two HHS pages could not be loaded directly and
were read as search excerpts.

## 1. Owner decisions already in force (reported, not reopened)

- Self-hosted LiveKit is the working direction ([ADR-0041](../adr/ADR-0041-telehealth-vendor-daily-co.md), amendment 2026-12-23).
- LiveKit Cloud is excluded from production and from any patient information. It is scored below for reference only.
- The Daily.co BAA is pending. No adapter may open media without the authorization gate ([runbook](../runbooks/m31-video-vendor-switch.md)).

## 2. Selection weights (confirmed by the owner 2026-12-26)

| # | Criterion | Weight | Reason |
|---|---|---|---|
| 1 | Security, privacy and HIPAA fit | 25 | Without it a provider cannot carry PHI at all. |
| 2 | Reliability on weak networks | 20 | A visit that drops in a rural service area is a failed visit. |
| 3 | BAA and agreement availability | 15 | No agreement in force, no PHI. |
| 4 | Operational burden and resilience | 15 | Self-hosting moves every outage and patch onto the team. |
| 5 | Feature and integration fit | 10 | Sets how much product code we write and maintain. |
| 6 | Total cost of ownership, 5 to 500 sessions | 5 | It matters, but cannot buy back a failure in 1 to 3. |
| 7 | Portability, lock-in and licensing | 5 | Keeps the choice reversible. |
| 8 | AI Scribe and recording path | 5 | Future scope; a tie-breaker. |

## 3. Integration boundary and requirements

[ADR-0041](../adr/ADR-0041-telehealth-vendor-daily-co.md) requires a video vendor to be reached only through the
`TelehealthProvider` port.

**Proposal:** before Daily is treated as usable, room creation, webhook verification (#1460), recording control and
participant removal must follow the vendor's documented behaviour ([D-HIPAA], [D-WH], [D-RSTART], [D-RSTOP], [D-TOKEN],
[D-EJECT]), proven by a synthetic-data vendor test.

## 4. Technical comparison

"LiveKit" means both Cloud and self-hosted unless stated.

| Topic | Daily | LiveKit |
|---|---|---|
| Media | WebRTC SFU; 1:1 and multiparty; screen share; audio-only billed automatically | WebRTC SFU; same; about 3,000 participants per room self-hosted ([LK-CMP]) |
| Room size | 200 by default, more on request ([D-ROOM]) | A room lives on one node when self-hosted ([LK-DIST]); Cloud uses a mesh |
| Simulcast | 3 layers desktop, 2 mobile, send and receive controls ([D-SCALE]) | Simulcast, adaptive stream, dynacast (off by default), VP9/AV1 SVC ([LK-SUB], [LK-ROOMOPT], [LK-REPO]) |
| Waiting room | Built-in knocking lobby, with webhooks ([D-ROOM], [D-WH]) | No built-in lobby found: build it (hold the token or publish permission) |
| Participant control | Eject and ban by REST ([D-EJECT]) | Moderation APIs: remove, mute, permissions ([LK-REPO]) |
| TURN/STUN | Managed; TURN over TLS 443 via third-party relays ([D-NET]) | Embedded TURN; self-hosted needs its own domain and certificate ([LK-CONN], [LK-DEPLOY]) |
| Reconnection | Automatic, `network-connection` events ([D-NETEV]) | ICE restart, then full reconnect with events ([LK-CONN]) |
| Browsers | Chromium 75+, Firefox 91+, Safari 13.1+, iOS 14.3+ ([D-BROWSER]) | Chrome, Firefox, Safari, Edge; polyfill below Safari 14.1 ([LK-JS]) |
| Mobile SDKs | iOS, Android, React Native ([D-LOG]) | Swift, Android, React Native, Flutter ([LK-REPO]) |
| Server APIs | REST | Server SDKs in several languages ([LK-REPO]) |
| Webhooks | HMAC; default retry mode stops after 3 failures, `exponential` does not; duplicates possible ([D-WH]) | Signed JWT with body hash; a few retries, **no delivery guarantee** ([LK-WH]) |
| Recording | Cloud, local, raw tracks; own bucket in HIPAA mode ([D-HIPAA]) | Separate Egress service, at least 4 CPU / 4 GB per instance; one room recording per instance ([LK-EGRESS]) |
| Egress isolation | Vendor-side; own bucket | Ours to do. The browser sandbox is **off by default** in Egress; enable it ([LK-EGRESS]) |
| Live audio for a future AI Scribe | Per-participant audio through daily-python or Pipecat ([D-PIPE]) | Server SDK subscribes to raw audio frames ([LK-RAW]) |
| Accessibility | Prebuilt has ARIA and keyboard work; no conformance report found ([D-A11Y]) | UI components; no conformance report found |

Rural and cellular performance: **unverified for all three**. No vendor figure substitutes for a test. Either way the app needs
an audio-only path, a low default video layer and a telephone fallback. Audio-only over internet or cellular stays under the
HIPAA Security Rule ([HHS-AUDIO]).

## 5. Security and healthcare comparison

HHS treats a cloud provider that handles ePHI as a business associate even when it holds no key; the conduit exception is
narrow ([HHS-CLOUD]).

| Topic | Daily | LiveKit Cloud (excluded) | Self-hosted LiveKit |
|---|---|---|---|
| BAA | Signed at no extra cost, with the paid Healthcare add-on ([D-HIPAA]). Ours: pending | Scale plan or above ([LK-PRICE]); terms require it before PHI ([LK-TOS]) | None with a media vendor; one with every party that hosts or relays the media |
| Vendor duty / ours | Vendor runs media; we own users, consent, authorization, app data | Same | All of it is ours |
| Residency | Room `geo` region choice ([D-ROOM]) | Region pinning on Scale; routing only, not storage ([LK-PIN]) | Where we deploy |
| Encryption | TLS; AES-256 media ([D-SEC]) | WebRTC and TLS transport | Same, our certificates |
| E2EE | Offered; limits **unverified** ([D-SEC]) | Supported; we distribute keys; the server still reads signalling ([LK-E2EE]). Server-side recording or AI would need the key (**Assumption**; test) | Same |
| Metadata | 22 subprocessor companies across products, all US; the WebRTC group includes AI-model vendors, website analytics is listed separately ([D-SUB]); HIPAA mode keeps names and non-UUID ids out of logs | Vendor holds it | Ours; keep names out of identity and metadata |
| Short-lived credentials | Token `exp`; always set `room_name`, else the token opens any room in the domain ([D-TOKEN]) | JWT; server refreshes connected clients ([LK-TOKEN]) | Same |
| Revocation | Eject with ban; no token revocation documented | Revoked on remove for 10 minutes; a longer-lived unexpired token works again after that ([LK-TOKEN]) | **None.** A removed participant's token works until it expires ([LK-TOKEN], [LK-CMP]) |
| Participant authorization | Ours, plus knocking | Ours, via grants; publish and subscribe are allowed unless set false ([LK-TOKEN]) | Same |
| Audit | Dashboard API logs kept 3 days ([D-DASH]); other vendor log windows **unverified**; our audit trail must be primary | Vendor analytics | Ours entirely |
| Retention/deletion | Media stored only if recorded; deletion on written request; no periods published ([D-DPA], [D-SEC]) | **Unverified** | Ours |
| Incident response | Status page; DPA breach notice reads "without undue delay", no fixed period (**Unverified**: search excerpt only), so the BAA must state one ([D-DPA]) | **Unverified** | Ours; under [DR/BCP](../architecture/CHARTWARDEN_DR_BCP_v0.1.md) |
| Advisories | SDK changelog notes security fixes ([D-LOG]) | As self-hosted | No GitHub advisories for the server ([LK-ADV]), yet v1.14.0 is a broad security release and Egress 1.15.0/1.16.0 fix browser bugs, some exploited ([LK-REL], [LK-EGREL]). Watch releases, not only advisories |

**Proposal for self-hosted:** token lifetime of minutes, minted per join after our own authorization (the server's refresh
gives a connected client a token of at least 10 minutes, so lifetime alone is not revocation); never reuse a room name; on a removal that must hold, delete
the room and create a new one; refuse re-mint for removed identities; test that a removed client cannot return.

## 6. Operational comparison (self-hosted LiveKit carries this; Daily and Cloud mostly do not)

| Topic | Verified | Consequence |
|---|---|---|
| Infrastructure | Server, Redis, TURN with trusted certificate, load balancer, UDP ports, host networking; Egress separate ([LK-DEPLOY], [LK-PORTS]) | A new public UDP service beside the application |
| Scaling / HA | Distributed via Redis; node drains on SIGTERM; unexpected node failure not documented ([LK-DIST]) | Drill node loss; assume visits on that node drop and rejoin (**Assumption**) |
| Multi-region | Possible with geo DNS and region-aware selection ([LK-DIST]) | One region first |
| Observability | Prometheus and OpenTelemetry hooks; no dashboard ([LK-CMP], [LK-DEPLOY]) | We build call-quality monitoring |
| Upgrades | v1.14.0 has breaking changes ([LK-REL]) | A named owner and a patch deadline |
| Licence | Apache-2.0 ([LK-REPO]); Daily is a proprietary service | Self-hosted has the least lock-in |
| Support | No published self-hosted support contract found; SLAs are sold with Cloud ([LK-PRICE]). Daily: best-effort free, enterprise **Quote** ([D-PRICE]) | Plan to support ourselves |
| DR | No vendor target self-hosted; 99.99% Cloud target ([LK-CMP]); Daily target not found | Telephone fallback is the DR path for a live visit |

## 7. Cost model

### 7.1 List prices

- **Daily** (verified, [D-PRICE]): $0.004 per participant-minute video, $0.00099 audio-only, 10,000 free per month; Healthcare add-on $500/month; cloud recording $0.01349/min plus $0.003/min storage. Volume discounts: **Quote**.
- **LiveKit Cloud** (verified, [LK-PRICE]), Scale: from $500/month with 1.5M WebRTC minutes then $0.0004, and 3 TB downstream then $0.10/GB.
- **Infrastructure reference** (third-party listings of AWS us-east-1, official page not read): 16 vCPU `c7i.4xlarge` $0.714/h, about $521/month ([AWS-EC2]); internet egress $0.09/GB to 10 TB, $0.085 next 40 TB, $0.07 next 100 TB ([AWS-EGRESS]). A reference price, not a hosting choice.

### 7.2 Assumptions

"Sessions" is peak concurrency; each peak session-slot is busy 100 hours a month. 1:1 is 2 participants at 0.75 Mbps received
each. Multiparty is 4 participants at 1.25 Mbps each. Planning capacity is 500 Mbps out per 16 vCPU node (below the vendor
benchmark of about 744 Mbps at 85% CPU for a 150-person room, [LK-BENCH]), at least 2 nodes, one spare. Redis and load
balancer $200/month. Staff: 0.25 engineer to 25 sessions, 0.5 at 100, 1.0 at 500, at $15,000 per engineer-month (a round,
generic planning assumption; not a quote, a salary figure or any organisation's own number). No recording, AI, volume
discount or separate relay charge.

### 7.3 Monthly load and cost (estimates, USD)

| Sessions | Mode | Peak out | Participant-minutes | Data out | Daily (list) | LiveKit Cloud (excluded) | Self-hosted infra | Self-hosted with staff |
|---|---|---|---|---|---|---|---|---|
| 5 | 1:1 | 7.5 Mbps | 60k | 0.34 TB | 700 | 500 | 1,260 | 5,000 |
| 25 | 1:1 | 38 Mbps | 300k | 1.7 TB | 1,660 | 500 | 1,390 | 5,100 |
| 100 | 1:1 | 150 Mbps | 1.2M | 6.8 TB | 5,260 | 875 | 1,840 | 9,300 |
| 500 | 1:1 | 750 Mbps | 6M | 34 TB | 24,460 | 5,375 | 4,670 | 19,700 |
| 5 | 4-party | 25 Mbps | 120k | 1.1 TB | 940 | 500 | 1,340 | 5,100 |
| 25 | 4-party | 125 Mbps | 600k | 5.6 TB | 2,860 | 765 | 1,740 | 5,500 |
| 100 | 4-party | 500 Mbps | 2.4M | 23 TB | 10,060 | 2,810 | 3,200 | 10,700 |
| 500 | 4-party | 2.5 Gbps | 12M | 113 TB | 48,460 | 15,650 | 12,000 | 27,000 |

Reading: with staff counted, self-hosting costs more than Daily's list price for 1:1 up to about 100 sessions and less at 500;
for 4-party it is about even at 100 and cheaper at 500. Staff time is the least certain input. Recording adds vendor minutes
(Daily) or about one 4 CPU worker per concurrent room recording (self-hosted).

## 8. Weighted matrix (owner-confirmed weights, proposed scores)

Scores 1 (poor) to 5 (strong), our judgement from the evidence above; none rests on a measured call. Total is the sum of
weight × score, divided by 5.

| Criterion (weight) | Daily | LiveKit Cloud | Self-hosted | Why |
|---|---|---|---|---|
| Security/HIPAA (25) | 3 | 3 | 4 | Self-hosted adds no media vendor but lacks revocation. Vendors hold metadata. |
| Weak networks (20) | 4 | 4 | 3 | Managed edge and relays against one region we tune ourselves. Unmeasured. |
| BAA availability (15) | 3 | 3 | 5 | Self-hosted needs no media-vendor BAA (hosting and relay providers still need one). Vendors offer one with a paid add-on or plan; Daily's is pending. |
| Operations (15) | 5 | 5 | 2 | Section 6. |
| Features (10) | 4 | 4 | 3 | Daily has a lobby and hosted UI; self-hosted needs both built and has no revocation. |
| Cost (5) | 3 | 5 | 2 | Section 7.3. |
| Portability (5) | 2 | 4 | 5 | Proprietary; open protocol and server; fully ours. |
| Scribe/recording (5) | 3 | 4 | 4 | Raw audio everywhere; self-hosted keeps it in our boundary but we run Egress. |
| **Total** | **71** | **76** (excluded) | **70** | |

The security scores also weigh each vendor's contract terms, so BAA availability counts partly twice.

**Daily and self-hosted LiveKit are a near tie.** One point is within the error of these judgements. For example, scoring
self-hosted 4 on weak networks after a good test gives 74 to 71, and scoring cost on the 500-session case alone (self-hosted
4, Daily 2) gives 72 to 70.

### 8.1 Sensitivity to the weights

Column order: security, weak networks, operations, features, cost, portability, Scribe, BAA availability. The confirmed
weights apply; the other rows show how the result would move.

| Weighting | Weights | Daily | Self-hosted | LiveKit Cloud (excluded) | Candidate ranking |
|---|---|---|---|---|---|
| Confirmed (section 2) | 25 / 20 / 15 / 10 / 5 / 5 / 5 / 15 | 71 | 70 | 76 | Near tie (Daily by one) |
| Original proposal | 25 / 20 / 15 / 15 / 10 / 10 / 5 / 0 | 71 | 65 | 80 | Daily, then self-hosted |
| Cost | 20 / 15 / 10 / 10 / **30** / 10 / 5 / 0 | 67 | 61 | 84 | Daily, then self-hosted |
| Operations burden | 20 / 15 / **30** / 10 / 10 / 10 / 5 / 0 | 75 | 61 | 84 | Daily, then self-hosted |
| BAA availability | 20 / 15 / 10 / 10 / 10 / 10 / 5 / **20** | 67 | 73 | 76 | Self-hosted, then Daily |

All rows use section 8's scores. In the cost row, scoring cost self-hosted 4, Daily 2 instead (the 500-session case alone)
would read Daily 61, self-hosted 73.

## 9. Proposed recommendation (direction unchanged)

1. LiveKit Cloud scores highest (76) and stays excluded; it is not a candidate.
2. Daily (71) and self-hosted LiveKit (70) are a near tie. The evidence does not show either to be clearly better: Daily leads mainly on operations, self-hosted on BAA availability and portability.
3. Keep self-hosted LiveKit as the working direction. The score does not argue for changing it, but it carries the operating burden in section 6, which needs a named owner.
4. Before building on it for real patients, pass with synthetic data: weak-network comparison against Daily; TURN over TLS 443; removal and re-join test; node-loss drill; Egress sandboxed; a named operator and patch deadline.
5. Keep the provider port. Daily is a fallback only once the section 3 requirements are proven and a BAA is in force.

## 10. Unresolved decisions (owner)

1. Who operates the media service, with what on-call cover and patch deadline?
2. Is self-hosting still the direction, given the near tie and the staff cost?
3. Should Daily be kept as a fallback and, if so, qualified against section 3 now or later?
4. Is recording in scope for the first release? Is E2EE required, given it may conflict with server-side recording and AI?
5. Expected peak concurrency and share of multiparty visits (section 7 assumptions).

## 11. Not verified

Call quality on weak networks; Daily E2EE limits, breach-notice period, service-level target and whether deleting a room ejects
participants; LiveKit Cloud BAA text and retention; node-failure behaviour; accessibility conformance of any UI; current terms
behind any **Quote**. No score in section 8 rests on a measured call, so a one-point difference is not evidence of a better
option.

## Sources (accessed 2026-12-26)

- Daily: [D-HIPAA], [D-PRICE], [D-WH], [D-RSTART], [D-RSTOP], [D-TOKEN], [D-EJECT], [D-ROOM], [D-SCALE], [D-NET], [D-NETEV], [D-BROWSER], [D-LOG], [D-PIPE], [D-A11Y], [D-SEC], [D-SUB], [D-DPA], [D-DASH]
- LiveKit: [LK-PRICE], [LK-TOS], [LK-CMP], [LK-DEPLOY], [LK-PORTS], [LK-DIST], [LK-BENCH], [LK-EGRESS], [LK-CONN], [LK-SUB], [LK-ROOMOPT], [LK-JS], [LK-RAW], [LK-TOKEN], [LK-WH], [LK-E2EE], [LK-PIN], [LK-REPO], [LK-REL], [LK-EGREL], [LK-ADV]
- Government and reference prices: [HHS-CLOUD], [HHS-AUDIO], [AWS-EC2], [AWS-EGRESS]

[D-HIPAA]: https://docs.daily.co/docs/guides/privacy-and-security/hipaa
[D-PRICE]: https://www.daily.co/pricing/video-sdk/
[D-WH]: https://docs.daily.co/reference/rest-api/webhooks
[D-RSTART]: https://docs.daily.co/reference/rest-api/rooms/recordings/start
[D-RSTOP]: https://docs.daily.co/reference/rest-api/rooms/recordings/stop
[D-TOKEN]: https://docs.daily.co/reference/rest-api/meeting-tokens/config
[D-EJECT]: https://docs.daily.co/reference/rest-api/rooms/session/eject
[D-ROOM]: https://docs.daily.co/reference/rest-api/rooms/create-room
[D-SCALE]: https://docs.daily.co/docs/guides/scaling-calls/best-practices-to-scale-large-experiences
[D-NET]: https://docs.daily.co/docs/guides/privacy-and-security/corporate-firewalls-nats-allowed-ip-list
[D-NETEV]: https://docs.daily.co/reference/daily-js/events/network-events
[D-BROWSER]: https://docs.daily.co/reference/react-native/static-methods/supported-browser
[D-LOG]: https://docs.daily.co/changelog
[D-PIPE]: https://docs.pipecat.ai/api-reference/server/services/transport/daily
[D-A11Y]: https://docs.daily.co/changelog/2025
[D-SEC]: https://www.daily.co/products/security-at-daily/
[D-SUB]: https://www.daily.co/legal/sub-processors
[D-DPA]: https://www.daily.co/legal/data-processing-addendum/
[D-DASH]: https://docs.daily.co/docs/guides/architecture-and-monitoring/experiment-in-the-dashboard
[LK-PRICE]: https://livekit.com/pricing.md
[LK-TOS]: https://livekit.com/legal/terms-of-service
[LK-CMP]: https://docs.livekit.io/transport/self-hosting/
[LK-DEPLOY]: https://docs.livekit.io/home/self-hosting/deployment/
[LK-PORTS]: https://docs.livekit.io/transport/self-hosting/ports-firewall/
[LK-DIST]: https://docs.livekit.io/transport/self-hosting/distributed/
[LK-BENCH]: https://docs.livekit.io/transport/self-hosting/benchmark/
[LK-EGRESS]: https://docs.livekit.io/transport/self-hosting/egress/
[LK-CONN]: https://docs.livekit.io/intro/basics/connect/
[LK-SUB]: https://docs.livekit.io/transport/media/subscribe/
[LK-ROOMOPT]: https://docs.livekit.io/reference/client-sdk-js/interfaces/RoomOptions.html
[LK-JS]: https://docs.livekit.io/reference/client-sdk-js/
[LK-RAW]: https://docs.livekit.io/transport/media/raw-tracks/
[LK-TOKEN]: https://docs.livekit.io/frontends/authentication/tokens/
[LK-WH]: https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/
[LK-E2EE]: https://docs.livekit.io/transport/encryption/
[LK-PIN]: https://docs.livekit.io/deploy/admin/regions/region-pinning/
[LK-REPO]: https://github.com/livekit/livekit
[LK-REL]: https://github.com/livekit/livekit/releases/tag/v1.14.0
[LK-EGREL]: https://github.com/livekit/egress/releases
[LK-ADV]: https://github.com/livekit/livekit/security/advisories
[HHS-CLOUD]: https://www.hhs.gov/hipaa/for-professionals/special-topics/health-information-technology/cloud-computing/index.html
[HHS-AUDIO]: https://www.hhs.gov/hipaa/for-professionals/privacy/guidance/hipaa-audio-telehealth/index.html
[AWS-EC2]: https://ec2calc.cloud/instances/c7i.4xlarge
[AWS-EGRESS]: https://www.eon.io/blog/aws-data-transfer-pricing
