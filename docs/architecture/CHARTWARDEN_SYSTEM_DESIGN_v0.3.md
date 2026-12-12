# ChartWarden — System Design Document

> **Legacy infrastructure names (pending rename).** Production still runs the Postgres database `wardenx` (and the `wardenx-*` volumes and nginx sites, `wardenx.chartwarden.cloud` hosts). Where this document says `wardenx` for such a resource it is the live legacy name, not the product name; it is renamed in the infra windows of `deploy/production/INFRA_RENAME_RUNBOOK.md`.

**Status:** v0.3
**Owner:** Fabrice V. Adjam
**Companion to:** CHARTWARDEN_ARCHITECTURE v0.12 (file `CHARTWARDEN_ARCHITECTURE_v0_11.md`)
**Purpose:** Define the runtime architecture, deployment topology, and operational contracts of ChartWarden. The architecture document answers *what and why*; this document answers *how it actually runs*.

**Execution stance:** Local-first development (MacBook Pro + Docker Compose), Proxmox VMs for initial production deployment. All design decisions favor cloud-portability — every component is containerized, every storage interface is portable (S3-compatible, standard PostgreSQL, standard Redis protocol). Cloud migration later is a deployment-target change, not an architecture change.

## Changelog
- **2026-11-22 (reconciliation, no version bump)** — Object store: MinIO is no longer named as the store. Production runs SeaweedFS; local development, CI and the separate-host second copy run RustFS (ADR-0050 D6 amendment, 2026-11-05; `deploy/production/README.md`). §2.1 banner and port map follow the real `docker-compose.yml`; §4.4 bucket layout, access control, lifecycle and replication are TARGET with a TODAY line; §10 failure rows and §10.2 backups name the second copy and the off-site Object Lock backup; §8.1 names `/ready`. The v0.3 line below is history and still says MinIO.
- **2026-11-11 (reconciliation, no version bump)** — §1.4 added: Bun/Rust API ownership matrix, checked by `arch:architecture-sync`. §7.3 notes the M41 (Billing — Commercial, [ADR-0100](../adr/ADR-0100-commercial-billing-module-41.md)) queues.
- **v0.3** — §2.2 updated: ml-worker VM hardware specs for local AI model serving (CPU minimum / GPU recommended / production-scale GPU). §4.5 updated: MinIO `platform/ml-models/` layout for local model artifact storage. §4.8 new: Local AI Inference Data Flow.
- **v0.2** — §4.6 added: Platform-shared vs Tenant-scoped data model for Module 40 (Master Data Management). §4.7 added: Feature flag evaluation data flow and cache invalidation.
- **v0.1** — Initial system design

---

## 1. Logical Architecture

### 1.1 Component Diagram

```mermaid
flowchart TB
  subgraph clients["Clients"]
    web["Web (apps/web)<br/>Vite + react-router"]
    mobile["Mobile<br/>Separate React Native/Expo app (ADR-0072)"]
    admin["Admin (apps/admin)<br/>ChartWarden ops console"]
    portal["Portal (apps/portal)<br/>Patient/Caregiver PWA"]
  end

  subgraph edge["Edge"]
    pangolin["Pangolin reverse proxy<br/>TLS termination, WAF, rate limit"]
  end

  subgraph app["Application tier"]
    backend["Backend (apps/backend)<br/>Fastify 5 — REST + Socket.IO<br/>(N instances, stateless)"]
    rust["Rust API (cw-server)<br/>CW-RUST-M02 — merged off, §1.4"]
  end

  subgraph workers["Worker tier (Python sidecars)"]
    docling["docling-worker<br/>PDF parsing + OCR"]
    langextract["langextract-worker<br/>Structured extraction"]
    x12["x12-worker<br/>EDI 837I, 835, 999, 277CA, 270/271"]
    ecr["ecr-worker<br/>Cost report ECR file generation"]
    ml["ml-worker<br/>Predictions, classifier"]
    embeddings["embeddings-worker<br/>pgvector embedding generation"]
  end

  subgraph queues["Async tier"]
    bullmq["BullMQ on Valkey<br/>Background jobs"]
  end

  subgraph data["Data tier"]
    pg[("PostgreSQL 18<br/>+ pgvector + pgcrypto<br/>(primary + read replica)")]
    valkey[("Valkey 8.x<br/>Cache + Socket.IO adapter + BullMQ broker")]
    objstore[("Object store<br/>S3-compatible, per-tenant buckets<br/>SeaweedFS in production; RustFS locally and in CI")]
    mlflow[("MLflow<br/>Model registry")]
  end

  subgraph observability["Observability"]
    otel["OpenTelemetry collector"]
    grafana["Grafana + Loki + Prometheus + Tempo"]
    sentry["Sentry self-hosted"]
  end

  subgraph external["External services (BAA status per INTEGRATIONS §5)"]
    dosespot["DoseSpot"]
    anthropic["Anthropic API"]
    twilio["Twilio (SMS/Voice)"]
    postmark["Postmark (email)"]
    stripe["Stripe (subscription)"]
    mac["MAC/Medicaid portals"]
    xero["Xero"]
    gusto["Gusto"]
  end

  clients --> pangolin --> backend
  backend <--> pg
  backend <--> valkey
  backend <--> objstore
  backend --> bullmq
  backend <--> workers
  bullmq --> workers
  workers <--> pg
  workers <--> objstore
  workers --> mlflow
  backend --> external
  workers --> external
  backend & workers --> otel --> grafana
  backend & workers --> sentry
  backend -.->|"Unix socket + signed actor assertion"| rust
  rust -.-> pg
```

> **Target topology, not a deployment inventory (2026-11-11).** Not every node above is built: the Python
> sidecars in the worker tier other than `docling-worker` are marked TARGET — NOT BUILT in ARCHITECTURE §12
> (`docling-worker` is built: `services/docling-worker`, a compose service). The dashed Rust API is drawn
> because its bridge is merged here, off by default (§1.4); compose pins no Rust image. Deployed services
> are defined by `deploy/production/compose.yml`.

### 1.2 Trust Boundaries

```mermaid
flowchart LR
  subgraph public["Public Zone — Internet"]
    clients2["Clients"]
    external2["External services"]
  end

  subgraph dmz["DMZ Zone"]
    pangolin2["Pangolin reverse proxy"]
  end

  subgraph appzone["Application Zone (private)"]
    backend2["Backend instances"]
    workers2["Worker services"]
  end

  subgraph datazone["Data Zone (private, restricted)"]
    pg2[("PostgreSQL")]
    valkey2[("Valkey")]
    objstore2[("Object store")]
  end

  subgraph adminzone["Admin Zone (highly restricted)"]
    monitoring["Grafana, Sentry, MLflow"]
    backups["pgBackRest, object-store second copy and off-site backup"]
  end

  clients2 -- TLS 1.3 --> pangolin2
  pangolin2 -- mTLS --> backend2
  backend2 -- mTLS --> workers2
  backend2 & workers2 -- TLS to private CA --> pg2
  backend2 & workers2 -- TLS --> valkey2
  backend2 & workers2 -- "TARGET TLS; TODAY plain HTTP on the Compose network" --> objstore2
  pangolin2 & backend2 & workers2 -- mTLS --> monitoring
  external2 -- TLS + signed webhooks --> pangolin2
```

### 1.3 Critical Sequence Diagrams

#### 1.3.1 User Login (Web)

```mermaid
sequenceDiagram
  participant U as User
  participant W as Frontend (TanStack)
  participant P as Pangolin
  participant B as Backend (Fastify)
  participant A as Better Auth
  participant DB as PostgreSQL
  participant V as Valkey
  U->>W: Enter email + password (+ 2FA)
  W->>P: POST /api/v1/auth/sign-in
  P->>B: mTLS forward
  B->>A: signIn(credentials)
  A->>DB: SELECT user, verify hash
  A->>DB: SELECT memberships FOR user
  alt Multiple Organizations
    A-->>B: Return memberships list
    B-->>W: 200 — choose org
    U->>W: Selects Organization
    W->>B: POST /api/v1/auth/select-org
  end
  A->>DB: INSERT session (org_id, user_id, expires)
  A->>V: SET session:<id> with TTL
  B-->>W: Set-Cookie + session payload
  W->>U: Redirect to dashboard
```

#### 1.3.2 Encounter Save with HearthNote

```mermaid
sequenceDiagram
  participant C as Clinician (mobile)
  participant B as Backend
  participant H as HearthNote (in packages/hearthnote)
  participant L as Anthropic API
  participant DB as PostgreSQL
  participant V as Valkey
  participant S as Socket.IO
  C->>B: PATCH /api/v1/encounters/:id/selections (in-progress)
  B->>DB: BEGIN; SET LOCAL app.org_id = :org; UPDATE encounter_draft
  B->>V: SET draft cache (90-day TTL)
  B-->>C: 200 draft saved
  Note over C,B: Clinician completes the note
  C->>B: POST /api/v1/encounters/:id/finalize
  B->>H: assembleLayer1(selections)
  H-->>B: deterministic narrative
  alt LLM enhancement enabled (tenant+clinician)
    B->>L: POST /v1/messages (with system prompt + Layer1 + chart context)
    L-->>B: enhanced narrative
    B->>H: diffAndValidate(layer1, llm_output)
    H-->>B: valid + diff (or hard-block on factual changes)
  end
  B->>H: complianceGate(encounter)
  alt Compliance gate passes
    H-->>B: pass
    B->>DB: COMMIT — encounter, narrative versions, audit
    B->>S: emit('encounter.signed', {orgId, patientId, encounterId})
    B-->>C: 200 signed
  else Compliance gate fails
    H-->>B: fail + remediation
    B-->>C: 422 with remediation hints
  end
```

#### 1.3.3 Claim Submission

```mermaid
sequenceDiagram
  participant U as Biller
  participant B as Backend
  participant V as ValidationFramework
  participant X as x12-worker
  participant Q as BullMQ
  participant M as MAC portal
  participant DB as PostgreSQL
  U->>B: POST /api/v1/claims/:id/submit
  B->>DB: SELECT claim WITH lines, election, certs
  B->>V: runAllRules(claim)
  V->>V: 30+ default rules execute
  V-->>B: results
  alt Any rule fails (no override)
    B-->>U: 422 with rule failures + remediation
  else All pass OR overrides documented
    B->>DB: UPDATE claim status = READY; INSERT validation_result
    B->>Q: enqueue('claim.submit', {claimId})
    B-->>U: 202 queued
    Q->>X: HTTP POST /generate-837i
    X-->>Q: 837I file bytes
    Q->>M: portal upload
    M-->>Q: 999 ACK file
    Q->>X: HTTP POST /parse-999
    X-->>Q: parsed ack
    Q->>DB: UPDATE claim status; INSERT ack record
    Q->>B: emit 'claim.acknowledged'
    B->>S: emit('claim.acknowledged') to billing channel
  end
```

#### 1.3.4 DocLens Intake Extraction

> **Amended by [ADR-0048](../adr/ADR-0048-doclens-docling-plus-grounded-extractor.md) (2026-10-03).** The diagram below predates it: `langextract-worker` and the DocLens use of `ml-worker` are gone. Stage 3–4 are M32 `doclens_classify` / `doclens_extract` invocations (local Ollama or Claude under the BAA, per the tenant's consented routing); `docling-worker` receives a presigned GET URL and authenticates the backend with a worker-specific `DOCLING_WORKER_TOKEN`.

```mermaid
sequenceDiagram
  participant A as Admissions Nurse
  participant B as Backend
  participant MN as Object store
  participant Q as BullMQ
  participant D as docling-worker
  participant ML as ml-worker
  participant LE as langextract-worker
  participant CL as Anthropic API
  A->>B: POST /api/v1/intake/upload (multipart)
  B->>MN: Upload PDF(s) → bucket tenant-<org>, key intake/<batch>/
  B->>DB: INSERT extraction_job
  B->>Q: enqueue('intake.process', {jobId})
  B-->>A: 202 jobId
  Q->>D: HTTP POST /parse (presigned GET URL)
  D->>MN: GET pdf
  D-->>Q: layout-aware markdown + page coords
  Q->>ML: HTTP POST /classify (markdown per page)
  ML-->>Q: per-page document type labels
  Q->>LE: HTTP POST /extract (per doc type)
  LE-->>Q: candidates + page refs + confidence
  Q->>CL: verify high-risk fields (with vision)
  CL-->>Q: confirmations or flags
  Q->>DB: INSERT extracted_candidates
  Q->>B: emit 'intake.ready'
  B->>S: notify admissions channel
  A->>B: GET /api/v1/intake/:jobId/review
  A->>B: Per-field approve/edit/reject
  B->>DB: Commit approved fields to Modules 5/7/9/11/12 with provenance
```

#### 1.3.5 EVV Check-in from Field

```mermaid
sequenceDiagram
  participant C as Clinician (Expo/RN app)
  participant CAP as Native geolocation adapter
  participant B as Backend
  participant DB as PostgreSQL
  participant S as Socket.IO
  participant FS as Field Safety Module
  C->>CAP: Tap "Check in"
  CAP-->>C: GPS coords (high accuracy)
  C->>B: POST /api/v1/evv/check-in {visit_id, lat, lng, accuracy_m}
  B->>DB: SELECT visit + patient address
  B->>B: geofence check (distance from patient address)
  alt Within geofence
    B->>DB: INSERT evv_event(check_in)
    B->>FS: notify supervisor — clinician at patient
    B->>S: emit('evv.check_in', {clinician, location})
    B-->>C: 200 ok
  else Outside geofence
    B-->>C: 422 outside_geofence — require reason
    C->>B: POST with reason text
    B->>DB: INSERT evv_event(check_in, with_reason)
    B->>S: emit('evv.geofence_violation')
  end
```

#### 1.3.6 HOPE SFV Trigger

```mermaid
sequenceDiagram
  participant RN as RN
  participant B as Backend
  participant H as HOPE Engine
  participant DB as PostgreSQL
  participant Q as BullMQ
  participant SC as Scheduling
  participant M as Messaging
  RN->>B: POST /api/v1/hope/huv1/:patientId (J2051 = severe pain)
  B->>DB: INSERT hope_assessment (huv1, items)
  B->>H: evaluateSymptomImpact(items)
  alt J2051 moderate or severe
    H-->>B: trigger_sfv: 2 calendar days
    B->>DB: INSERT symptom_followup_visit (due_date = now + 2 days)
    B->>Q: enqueue('sfv.scheduled')
    Q->>SC: schedule visit task in clinician queue
    Q->>M: alert(category=clinical_urgent, severity=high)
    M->>S: Socket.IO push to assigned RN
    M->>twilio: SMS to RN per preferences
  end
  B-->>RN: 201 with sfv_due_date
```

#### 1.3.7 IDG Pre-meeting Packet Build

```mermaid
sequenceDiagram
  participant CRON as Nightly cron
  participant Q as BullMQ
  participant B as Backend
  participant H as HearthNote IDG aggregator
  participant DB as PostgreSQL
  participant L as Anthropic API
  CRON->>Q: enqueue('idg.build_packets', daily)
  Q->>B: process
  B->>DB: SELECT active patients per Location for upcoming IDG
  loop For each patient
    B->>H: aggregate(patient, since_last_idg)
    H->>DB: SELECT encounters, assessments, orders, meds, alerts since
    H->>H: build per-discipline one-pagers (Layer 1)
    alt LLM enhancement enabled
      H->>L: polish summary, surface discussion items
      L-->>H: enhanced text (diff-validated)
    end
    H-->>B: IdgPatientPacket
    B->>DB: INSERT packet (with provenance to source encounters)
  end
  B->>Q: emit 'idg.packets_ready'
  Q->>M: notify IDG attendees — packets available
```

#### 1.3.8 Alert Delivery via Module 36

```mermaid
sequenceDiagram
  participant Source as Source Module (e.g. Module 6)
  participant AE as Alert Engine
  participant DB as PostgreSQL
  participant V as Valkey
  participant S as Socket.IO
  participant PUSH as web-push
  participant SMS as Twilio
  Source->>AE: emit(eventType, payload, severity)
  AE->>DB: SELECT alert_rule WHERE event_type AND tenant matches
  AE->>DB: resolve recipients (user list with preferences)
  loop For each recipient
    AE->>DB: INSERT alert (recipient, status=pending)
    AE->>V: PUBLISH alert:user:<id>
    par In-app delivery
      S->>S: room('user:<orgId>:<id>').emit('alert.new', payload)
    and Push delivery (if enabled + endpoint registered)
      AE->>PUSH: send to subscription endpoint
    and SMS delivery (urgent + SMS enabled)
      AE->>SMS: send SMS with deep-link
    end
    AE->>DB: UPDATE alert status=delivered, channels=<list>
  end
```

### 1.4 Bun/Rust API ownership matrix (CW-RUST-M02)

The backend is a Bun/TypeScript service (`apps/backend`). A Rust API (`cw-server`) is being introduced beside it. Its source, and the image build and signing, live in the separate `chartwarden-rust` repository; this repository holds only the **bridge** that can forward to it (`apps/backend/src/bootstrap/rust-bridge/`) and the deployment wiring (`deploy/production/compose.yml`, `deploy.sh`). This section is the versioned record of which endpoints each runtime serves. `arch:architecture-sync` checks it against the bridge's `RUST_BRIDGE_ROUTES` and the production compose file: a change to the route set, the production mode or the parity sweep in either place fails the gate until this section is updated. The `tested` status is an attestation (the named suites exist) that the gate does not verify.

**Default owner: Bun.** Every route not in the table below is served by Bun, always. nginx sends all API traffic to Bun (`127.0.0.1:3000`; the web and storage vhosts are separate); Rust publishes no port and sits on the internal `rust-db` network with Postgres only (no default network, no egress, read-only filesystem, non-root user), reached by Bun over a Unix socket.

| Route key | Request | Status | Production mode |
|---|---|---|---|
| `me-permissions` | GET /api/v1/me/permissions | tested | off |

**Status** (one word per route, so a reader cannot mistake "built" for "live"):

- `planned` — named in the Rust spec; no bridge code (the only status that may name a route absent from `RUST_BRIDGE_ROUTES`).
- `implemented` — the route is in `RUST_BRIDGE_ROUTES` and the forwarder handles it.
- `tested` — implemented, with unit tests (`m02-rust-bridge-route.test.ts`, the forwarder and parity-sweep suites), the live DB-cancel suite (`test:rust-bridge-db-cancel:live`) and the test-only bridge-ON live suite (`test:rust-bridge-on:live`, CW-AC-07: real session auth, real routes, the NOBYPASSRLS role, shadow/serve/sweep and fail-closed fault injection against a stand-in Rust end, or a real `cw-server` with `CW_RUST_SERVER_BIN`; it never enables the bridge in any deployment).
- `production-active` — named in `RUST_ROUTES` in the production compose file, in `shadow` or `serve` mode.

**Production mode** is `off` (not in `RUST_ROUTES`, the shipped state: `RUST_ROUTES: ""` and `RUST_PARITY_SWEEP: "off"` on `api`), `shadow` or `serve`. In `shadow`, Bun answers exactly as before and the same request is sent to Rust in the background (bounded in flight, aborted at 300 ms); a difference is re-resolved on Bun without cache and counted as `explained:stale-cache` or `unexplained`. In `serve`, Rust answers only when it returns a valid 200; any other outcome is answered by Bun and counted as a fallback, and a run of consecutive failures opens a circuit so Bun answers meanwhile. A Rust error never reaches a client.

Parity sweep in production: `off`. (The daily sweep calls Rust even with no routes bridged, so it is part of the shipped state, and the gate checks it against `RUST_PARITY_SWEEP`.)

**Trust boundary.** The bridge runs inside the route handler, after authentication, so Rust only sees requests Bun has already authenticated. Bun signs an Ed25519 actor assertion (`X-CW-Actor-Assertion`) per call; Rust verifies it against `CW_ACTOR_PUBLIC_KEYS` (that verification is enforced in `chartwarden-rust`, not provable from this repository). The bridge reads the signing key from `CW_ACTOR_SIGNING_KEY_FILE`, and production refuses the inline `CW_ACTOR_SIGNING_KEY`; provisioning the key as a compose secret on `api` only is a P2 prerequisite that is **not yet in `compose.yml`** (control `CW-AC-07`, open gap). Bun deletes the assertion header from inbound requests and nginx blanks it, so a client can never supply one. The `rust` compose service is behind a profile and defaults to an all-zero image digest that cannot be pulled; `deploy.sh` records it only as a digest verified with cosign against the `chartwarden-rust` image workflow (never under `CHARTWARDEN_DEPLOY_ALLOW_UNVERIFIED`) and never pulls or starts the service.

Adding a bridged route is a reviewed change in four places: `RUST_BRIDGE_ROUTES`, this table, the `RUST_ROUTES` literal in `deploy/production/compose.yml` (when it goes live), and the Rust spec in `chartwarden-rust`.

---

## 2. Physical & Deployment Topology

### 2.1 Local Development (MacBook Pro)

> **STATUS: TARGET — NOT BUILT.** There is no `infra/` directory and no compose file at the path
> below. The repo-root `docker-compose.yml` is the real local stack: Postgres (production's image,
> built from `deploy/production/postgres`), Valkey, **RustFS** (the local and CI object store: S3 on
> `:9000`, console on `:9001`; production runs SeaweedFS, ADR-0050 D6 amendment), clamav, a one-shot
> `migrate`, api, worker and docling-worker. There is no local mailpit or mlflow.
> `docs/DEVELOPMENT.md` is the maintained runbook for it.

Single-host Docker Compose. All services run as containers. Services exposed on localhost ports.

```yaml
# infra/docker/dev.compose.yaml
networks:
  chartwarden: { driver: bridge }
services:
  postgres:
    image: ghcr.io/engrace-hospice/chartwarden-postgres:18-sha-<commit>   # or build deploy/production/postgres
    ports: ["5432:5432"]
    volumes: [./data/pg:/var/lib/postgresql/data]
    networks: [chartwarden]
  valkey:
    image: valkey/valkey:8
    ports: ["6379:6379"]
    volumes: [./data/valkey:/data]
    networks: [chartwarden]
  rustfs:                # the real block is in docker-compose.yml
    image: rustfs/rustfs:1.0.4
    environment:
      RUSTFS_ACCESS_KEY: chartwarden
      RUSTFS_SECRET_KEY: <dev-only secret, see docker-compose.yml>
      RUSTFS_VOLUMES: /data
      RUSTFS_CONSOLE_ENABLE: "true"
    ports: ["9000:9000", "9001:9001"]
    volumes: [./data/rustfs:/data]
    networks: [chartwarden]
  mailpit:
    image: axllent/mailpit
    ports: ["1025:1025", "8025:8025"]
    networks: [chartwarden]
  mlflow:
    image: ghcr.io/mlflow/mlflow:latest
    ports: ["5000:5000"]
    networks: [chartwarden]
  docling-worker:
    build: ./services/docling-worker
    ports: ["8001:8000"]
    networks: [chartwarden]
  langextract-worker:
    build: ./services/langextract-worker
    ports: ["8002:8000"]
    networks: [chartwarden]
  x12-worker:
    build: ./services/x12-worker
    ports: ["8003:8000"]
    networks: [chartwarden]
  ecr-worker:
    build: ./services/ecr-worker
    ports: ["8004:8000"]
    networks: [chartwarden]
  ml-worker:
    build: ./services/ml-worker
    ports: ["8005:8000"]
    networks: [chartwarden]
  embeddings-worker:
    build: ./services/embeddings-worker
    ports: ["8006:8000"]
    networks: [chartwarden]
  # Optional observability stack (profile: observe)
  prometheus:
    profiles: [observe]
    image: prom/prometheus
    ports: ["9090:9090"]
  loki:
    profiles: [observe]
    image: grafana/loki
    ports: ["3100:3100"]
  tempo:
    profiles: [observe]
    image: grafana/tempo
    ports: ["3200:3200"]
  grafana:
    profiles: [observe]
    image: grafana/grafana
    ports: ["3001:3000"]
```

**Local dev port map:**

| Service | Port | Purpose |
|---|---|---|
| web | 5173 | Vite dev server (react-router; `apps/web`) |
| portal | 5174 | Patient portal (`apps/portal`) |
| admin | 5175 | Admin console (`apps/admin`) |
| backend | 3000 | Fastify HTTP (`PORT`); worker role listens on 3001 (`WORKER_PORT`) |
| postgres | 5432 | DB |
| valkey | 6379 | Cache + queue |
| rustfs | 9000 | S3 API (RustFS, local and CI only) |
| rustfs console | 9001 | RustFS web console (dev only; no production equivalent in the repo) |
| mailpit SMTP | 1025 | Capture outbound email |
| mailpit UI | 8025 | View captured email |
| mlflow | 5000 | Model registry |
| drizzle studio | 4983 | Schema explorer |
| workers | 8001-8006 | Python sidecars |
| grafana | 3001 | (optional) observability UI |

**Mac specifics:**
- All images ARM64 (Apple Silicon)
- Docker Desktop with file sharing for `./data` directory
- Postgres tuned for dev (`shared_buffers=256MB`, lower than prod)
- RustFS runs as one node on one data volume (`RUSTFS_VOLUMES=/data`) for dev

### 2.2 Production Target (Proxmox)

Initial production: Proxmox cluster on user's hardware. VM allocation:

| VM | vCPUs | RAM | Disk | Role |
|---|---|---|---|---|
| chartwarden-edge-01 | 4 | 4 GB | 40 GB | Pangolin reverse proxy + WAF |
| chartwarden-app-01 | 8 | 16 GB | 80 GB | Backend instance #1 + admin + portal |
| chartwarden-app-02 | 8 | 16 GB | 80 GB | Backend instance #2 (hot standby; load-balanced) |
| chartwarden-workers-01 | 8 | 16 GB | 100 GB | Python sidecars (docling, langextract, x12, ecr) |
| chartwarden-workers-02 | 16 | 32 GB | 200 GB + optional GPU passthrough | ml-worker, embeddings-worker (Phase 1 default: CPU-only with q4 quantized 8B local models; Phase 2 recommended: NVIDIA RTX 4090 24GB VRAM for higher-quality 8B and lightweight 70B; Production-scale: NVIDIA A100/H100 with vLLM serving) |
| chartwarden-db-01 | 8 | 32 GB | 500 GB | PostgreSQL primary + pgBouncer |
| chartwarden-db-02 | 8 | 32 GB | 500 GB | PostgreSQL streaming replica |
| chartwarden-data-01 | 4 | 8 GB | 200 GB | Valkey + MLflow |
| chartwarden-storage-01 | 4 | 8 GB | 4 TB | Object store (S3-compatible; SeaweedFS in production, ADR-0050 D6 amendment) |
| chartwarden-obs-01 | 4 | 16 GB | 500 GB | Grafana + Loki + Prometheus + Tempo + Sentry |
| chartwarden-backup-01 | 2 | 4 GB | 8 TB | pgBackRest + the object store's second copy (RustFS, `scripts/object-store-copy.ts`) |

**Total:** ~78 vCPUs, ~200 GB RAM, ~14 TB storage across 11 VMs. Fits in a single Proxmox host with 32 cores / 256 GB RAM, or split across 2-3 hosts for HA.

### 2.3 Cloud-Portability Mapping

When ready to move to cloud, each VM maps cleanly to a managed service or container:

| Local | Cloud equivalent |
|---|---|
| Pangolin | AWS ALB / Cloudflare / managed Kubernetes ingress |
| Backend VMs | ECS Fargate / Cloud Run / fly.io / Kubernetes Deployment |
| Worker VMs | Same as backend |
| PostgreSQL | RDS PostgreSQL / Cloud SQL / Neon (if HIPAA BAA) |
| Valkey | ElastiCache for Redis / Memorystore / managed Redis |
| Object store | S3 / GCS / Cloudflare R2 (BAA required for PHI) |
| MLflow | Same container, mounted volume → managed disk |
| Observability | Same containers OR managed (Datadog, New Relic) |
| pgBackRest | Same; backup target → S3 |

No code change required. Only deployment manifests differ.

### 2.4 Why Not Kubernetes Initially

Kubernetes adds operational overhead unjustified for a single-tenant local deployment and a handful of production VMs. The architecture is K8s-compatible (containers with health checks, configurable via environment variables, stateless app tier) so adoption is straightforward when scale demands it. Premature K8s for solo-developer ops is technical debt disguised as best practice.

---

## 3. Network Architecture

### 3.1 Trust Zones (Production)

| Zone | Inhabitants | Inbound | Outbound |
|---|---|---|---|
| **Public** | Internet | N/A | N/A |
| **DMZ** | Pangolin | 443/TCP from Internet | mTLS to Application Zone |
| **Application** | Backend VMs, Worker VMs | mTLS from DMZ; mTLS from peer apps | TLS to Data; TLS to External over BAA |
| **Data** | PostgreSQL, Valkey, the object store | TARGET: TLS from Application Zone only (TODAY the Backend → object store hop is plain HTTP on the Compose network, §3.4) | No outbound to Internet |
| **Admin** | Observability, Backups, MLflow | mTLS from Application Zone | No outbound to Internet |

### 3.2 Local Dev (Single Bridge Network)

Local dev runs on a single Docker bridge network. No zone enforcement — everything talks freely on internal DNS names (`postgres`, `valkey`, `rustfs`, etc.). This is fine for dev; do not replicate in production.

### 3.3 Proxmox VLAN Segmentation

| VLAN | Subnet | Members | Routing |
|---|---|---|---|
| VLAN 10 (DMZ) | 10.10.10.0/24 | edge-01 | NAT to Internet inbound; allowed → VLAN 20 |
| VLAN 20 (App) | 10.10.20.0/24 | app-01, app-02, workers-01, workers-02 | Allowed → VLAN 10 (replies), VLAN 30, VLAN 40 (specific ports), Internet egress |
| VLAN 30 (Data) | 10.10.30.0/24 | db-01, db-02, data-01, storage-01 | Allowed → VLAN 20 (specific ports), No Internet |
| VLAN 40 (Admin) | 10.10.40.0/24 | obs-01, backup-01 | Allowed → VLAN 20 (scrape), VLAN 30 (backup); No Internet |
| VLAN 99 (Mgmt) | 10.10.99.0/24 | All VM mgmt interfaces | SSH/Proxmox admin only |

### 3.4 TLS Strategy

| Hop | Protocol | Certificate authority |
|---|---|---|
| Internet → Pangolin | TLS 1.3 | Let's Encrypt (public) |
| Pangolin → Backend | mTLS | Private CA (per-environment) |
| Backend → Worker | mTLS | Private CA |
| Backend → Postgres | TLS with client cert verification | Private CA |
| Backend → Valkey | TLS (with `requirepass`) | Private CA |
| Backend → object store | TARGET: TLS. TODAY: plain `http://seaweedfs:8333` on the Compose network (TLS ends at the host Nginx storage vhost that fronts presigned URLs; see SECURITY_HARDENING §4.3) | Private CA (TARGET) |
| Backend → External | TLS 1.3 with cert pinning | Public CA |
| Webhook inbound (DoseSpot/Stripe/etc.) | TLS + signed payloads | Public CA + signature verification |

Private CA lives offline (or in a sealed-box pattern). Cert rotation handled by `cert-manager`-style cron jobs (custom for VM deployment; standard cert-manager in K8s).

### 3.5 Secret Management

| Environment | Secret store | Decryption |
|---|---|---|
| Local dev | `.env.local` (gitignored) | Read by Bun process |
| Production | SOPS-encrypted YAML in repo + age key on each VM | systemd unit decrypts at service start |
| Future cloud | AWS Secrets Manager / GCP Secret Manager / HashiCorp Vault | Workload identity |

No secrets in code, no secrets in container images, no secrets in environment dumps. Secrets reach the container as ephemeral mounted files (`/run/secrets/<name>`) or in-memory environment variables set at process start.

---

## 4. Data Architecture

### 4.1 PostgreSQL Physical Design

**Version:** PostgreSQL 18 with pgvector and pgcrypto extensions.

**Connection model:**
- PgBouncer in transaction-pooling mode in front of every backend instance
- Each backend instance: pool size 20 connections to PgBouncer
- PgBouncer → Postgres: pool size 50 (configurable)
- Read replica: backend opts in per-query via `db.read()` helper (most queries default to primary for consistency)

**Partitioning strategy:**

| Table | Partition by | Reason |
|---|---|---|
| `audit_event` | RANGE on `created_at`, monthly | High volume, retention by age |
| `claim` | LIST on `provider_entity_id` then RANGE on `created_at` quarterly | Sharded by ProviderEntity |
| `claim_line` | Same as parent | Co-partitioned |
| `encounter` | LIST on `organization_id` then RANGE on `created_at` quarterly | Tenant-bound + time |
| `encounter_note` | Same as parent | Co-partitioned |
| `hope_assessment` | LIST on `organization_id` then RANGE on `created_at` annually | Annual cadence sufficient |
| `message` (Module 36) | LIST on `organization_id` then RANGE on `created_at` monthly | High volume, 6-yr retention |
| `extraction_job` | RANGE on `created_at` monthly | Operational queue history |

**Index strategy:**

- Every PHI table has composite index `(organization_id, <natural_key>)` for RLS-friendly queries
- B-tree on foreign keys
- GIN on JSONB columns used for filtering (e.g., `audit_event.diff`)
- HNSW (pgvector) on embedding columns
- Partial indexes on common filter sets (e.g., `WHERE status = 'active'`)

**RLS policy template:**

```sql
ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;
CREATE POLICY <table>_org_isolation ON <table>
  USING (organization_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid);
GRANT ALL ON <table> TO chartwarden_app;
-- audit table is INSERT-only for app role; UPDATE/DELETE not granted
```

**Vacuum / analyze:**

- `autovacuum = on`
- Aggressive settings on hot tables (`audit_event`, `encounter`, `message`) — scale factor 0.05
- Weekly `VACUUM FULL` on heavily-updated tables during maintenance window
- pgBackRest snapshot before any DDL migration

**Connection budget:**

For 2 backend instances × 20 pool × 8 workers × 5 pool = 80 connections to PgBouncer. PgBouncer transaction pooling → ~50 actual Postgres connections. PG max_connections set to 200 (headroom for migrations, admin tools, monitoring).

### 4.2 pgvector Usage

| Purpose | Embedding model | Dimension | Index |
|---|---|---|---|
| Encounter note semantic search | `text-embedding-3-small` (or local model) | 1536 | HNSW (m=16, ef_construction=64) |
| Similar-case lookup | Same | 1536 | HNSW |
| HearthNote vocabulary similarity | Smaller local model | 384 | HNSW |
| DocLens reference matching | Smaller local model | 384 | HNSW |

Embeddings generated by `embeddings-worker`. Stored in dedicated `*_embedding` tables linked to the source row by FK. Updated on row change via trigger → enqueue job.

### 4.3 Valkey Usage Patterns

| Pattern | Key format | TTL | Eviction policy |
|---|---|---|---|
| Session storage | `session:<id>` | Match session expiry | volatile-ttl |
| Rate limit counters | `rate:<route>:<user>:<window>` | Window size | volatile-ttl |
| Cache: encounter draft | `draft:encounter:<id>` | 90 days | volatile-ttl |
| Cache: tenant config | `tenantcfg:<org_id>` | 5 minutes | volatile-ttl |
| Cache: feature flags | `flags:<org_id>` | 5 minutes | volatile-ttl |
| Socket.IO adapter | `socket.io#<event>` | Managed by adapter | n/a |
| BullMQ queues | `bull:<queue>:*` | Per-queue config | n/a |
| Distributed locks | `lock:<resource>` | TTL = max operation time | volatile-ttl |

Valkey configured with `maxmemory-policy=allkeys-lru` for cache evictions, but BullMQ and Socket.IO data is on a separate Valkey instance OR a separate database number (db 0 = cache+session, db 1 = BullMQ, db 2 = Socket.IO).

### 4.4 Object-Store Bucket Layout

> **TARGET layout, with a TODAY line (2026-11-22).** TODAY (the code): one bucket per tenant, `tenant-<orgId>` (`deriveTenantBucket`, `apps/backend/src/modules/22-documents/lifecycle/storage.ts`), created at onboarding or by `scripts/backfill-tenant-buckets.ts`. Object keys inside it are opaque ids: `documents/<patientId>/<aggregateType>/<documentId>/<file>` and `intake/<batchId>/<file>` (`deriveObjectKey`), plus the M25 staging prefix `m25-835/`. Platform-wide assets sit in separate `chartwarden-*` buckets (M38's release files use `chartwarden-platform-terminology`). The `tenants/<org_id>/...` tree below is the intended layout; it is not the key layout the code writes.

```
<object store>/
├── tenants/
│   ├── <org_id>/
│   │   ├── documents/        # User-uploaded clinical documents
│   │   ├── generated/         # Generated PDFs (forms, reports)
│   │   ├── intake/            # DocLens working files (per job)
│   │   ├── claims/            # 837I files submitted, 835 received
│   │   ├── cost-reports/      # ECR + PI files
│   │   ├── exports/           # Subject-access NDJSON bundles
│   │   └── recordings/        # Telehealth recordings (if enabled)
└── platform/                  # Cross-tenant ChartWarden assets
    ├── form-templates/        # PDF templates (NOE, election, etc.)
    └── ml-models/             # Model artifacts (sync with MLflow)
```

**Access control.** TARGET: each tenant gets its own access key, scoped by IAM policy to its own bucket. TODAY: no per-tenant key exists. One application credential (the key the api and worker use, rendered by `scripts/storage/seaweedfs-identities.ts`) is bound to `deploy/production/object-store/app-policy.json`: object and bucket operations on `tenant-*` and `chartwarden-*`, lifecycle on `tenant-*`, no bucket delete and no versioning or policy change. Tenant isolation is the adapter deriving the bucket from the organization id. Read-only identities (`reader-policy.json`) serve the backup and the second copy; the admin key is for operators and the one-time migration, not the application. A hard per-tenant size cap is a SeaweedFS bucket quota set with `s3.bucket.quota` through `weed shell` (`deploy/production/README.md`).

**Object lifecycle (TARGET, each with a TODAY line):**

- Versioning: enabled on `documents/`, `generated/`, `claims/`, `cost-reports/`. TODAY: the application credential cannot change bucket versioning, and the adapter's D12 erase lists and deletes every version and delete marker of an object.
- Object lock (compliance mode): on `claims/` and `cost-reports/` for 7-year retention. TODAY nothing is locked on the primary or the second copy. The off-site bucket (enabled in production per the owner; the repo holds no evidence of it, DR/BCP §4.8.7 are the operator steps) carries a COMPLIANCE lock, default retention at least 100 days, that the operator creates and `cw-backup.sh` verifies on every snapshot (the snapshot fails when the mode is not COMPLIANCE or the days are below `BACKUP_OFFSITE_MIN_LOCK_DAYS`, default 100; noncurrent versions expire at 120 days, operator-set, unchecked), and it is not a 7-year control. Partition rotation covers database rows, not object bytes: objects persist on the primary until M22's eraser removes them.
- Lifecycle transition: `intake/` artifacts deleted 30 days after job completion. TODAY: design intent; the only lifecycle rule the code applies is the M25 `m25-835/` staging expiry (`scripts/backfill-tenant-buckets.ts`).
- Replication: `platform/` and `tenants/<org>/claims/` and `cost-reports/` replicated to the backup VM. TODAY: there is no in-store replication (production SeaweedFS is a single node, one volume per bucket). The copy is an hourly one-way sync of every `tenant-*` and `chartwarden-*` bucket to a RustFS on another host (`scripts/object-store-copy.ts --every`, `deploy/production/compose.object-copy.yml`). It is not enabled in production yet, and it is a sync, not an archive: an erasure on the primary reaches the copy on the next run, with three limits (a large erasure is held by the mass-delete guard until an operator names the bucket; a bucket dropped on the primary is never removed from the copy; `--restore` after an erasure brings the destroyed objects back). A D12 shred or DEK destruction does not reach the off-site mirror (see above): its objects are SSE-C encrypted under one platform backup key, not the tenant's DEK, so destroying a DEK does not make them unreadable; erased objects stay there because nothing deletes them (no `--remove`, the backup key cannot delete under `objects/`, the lifecycle expires only noncurrent versions and delete markers); and the COMPLIANCE lock blocks even the bucket owner until it expires.

### 4.5 MLflow Storage

- Backend store: PostgreSQL (separate schema, same DB)
- Artifact store: the object store, `platform/ml-models/` (design intent: no code writes that path today)
- One MLflow tracking server (not per-tenant)
- Model versioning: per (capability × tenant) when tenant-specific calibration exists; otherwise platform-default

### 4.6 Platform-Shared vs Tenant-Scoped Data Model

Most tables in ChartWarden are tenant-scoped via RLS on `organization_id`. **Module 40 (Master Data Management)** introduces a third pattern: **platform-shared canonical records with tenant-scoped overlays**. This is the right pattern when an external entity (Dr. Smith with NPI 1234567890) is referenced by many tenants and we don't want N copies of the same physician with different fields filled in.

**Three data scoping patterns in ChartWarden:**

| Scope | Examples | Storage pattern | RLS pattern |
|---|---|---|---|
| **Tenant-scoped** | Patient, Encounter, Claim, Order, all PHI | `organization_id` column on every row | RLS policy: `USING (organization_id = current_setting('app.org_id')::uuid)` |
| **Platform-shared (read-only to tenants)** | TerminologyConcept (Module 38), Form templates, ML models, Default validation rules | No `organization_id`; visible to all tenants | RLS policy: `USING (true)` for SELECT to `chartwarden_app`; INSERT/UPDATE/DELETE only to `chartwarden_admin` |
| **Platform-shared canonical + tenant-scoped overlay** | ExternalPhysician (Module 40), Facility, Pharmacy, Payer, etc. | Two tables per entity: `external_physician` (canonical) and `external_physician_tenant_overlay` (tenant-specific fields) | Canonical: `USING (true)` for SELECT; overlay: tenant-scoped RLS |

**Pattern for Module 40 entities:**

```sql
-- Canonical: visible to all tenants, mutable only by platform jobs (NPPES sync, admin merge)
CREATE TABLE external_physician (
  id UUID PRIMARY KEY,
  npi TEXT NOT NULL UNIQUE,
  first_name TEXT,
  last_name TEXT,
  credentials TEXT,
  specialty TEXT,
  primary_address JSONB,
  status TEXT, -- 'active' | 'deactivated' | 'merged'
  merged_into_id UUID REFERENCES external_physician(id), -- non-null if merged
  nppes_last_synced_at TIMESTAMPTZ,
  ...
);
ALTER TABLE external_physician ENABLE ROW LEVEL SECURITY;
CREATE POLICY external_physician_read ON external_physician
  FOR SELECT TO chartwarden_app USING (true);
-- No INSERT/UPDATE/DELETE policy for chartwarden_app
GRANT SELECT ON external_physician TO chartwarden_app;
GRANT ALL ON external_physician TO chartwarden_admin;

-- Tenant overlay: per-tenant fields about the canonical physician
CREATE TABLE external_physician_tenant_overlay (
  id UUID PRIMARY KEY,
  external_physician_id UUID NOT NULL REFERENCES external_physician(id),
  organization_id UUID NOT NULL REFERENCES organization(id),
  preferred_contact_phone TEXT,
  preferred_contact_email TEXT,
  relationship_notes TEXT,
  do_not_refer BOOLEAN DEFAULT false,
  is_preferred BOOLEAN DEFAULT false,
  contract_terms JSONB,
  created_by UUID,
  updated_at TIMESTAMPTZ,
  UNIQUE (external_physician_id, organization_id)
);
ALTER TABLE external_physician_tenant_overlay ENABLE ROW LEVEL SECURITY;
CREATE POLICY overlay_org_isolation ON external_physician_tenant_overlay
  FOR ALL TO chartwarden_app
  USING (organization_id = current_setting('app.org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON external_physician_tenant_overlay TO chartwarden_app;
```

**Query pattern:**

Application code queries the joined view via Drizzle:

```typescript
// Returns physician canonical fields + this tenant's overlay
const physician = await db
  .select({
    id: externalPhysician.id,
    npi: externalPhysician.npi,
    firstName: externalPhysician.firstName,
    lastName: externalPhysician.lastName,
    specialty: externalPhysician.specialty,
    primaryAddress: externalPhysician.primaryAddress,
    // overlay fields (may be null if no overlay exists yet)
    preferredContactPhone: physicianOverlay.preferredContactPhone,
    isPreferred: physicianOverlay.isPreferred,
    relationshipNotes: physicianOverlay.relationshipNotes,
  })
  .from(externalPhysician)
  .leftJoin(
    physicianOverlay,
    eq(physicianOverlay.externalPhysicianId, externalPhysician.id),
  )
  .where(eq(externalPhysician.id, physicianId))
```

The `chartwarden_app` connection has RLS active so the overlay join only returns the current tenant's overlay row; canonical fields are visible to all.

**NPPES sync (platform job):**

A nightly platform-role job (using `chartwarden_admin` connection or `withPlatformContext`) fetches NPPES update files and refreshes canonical `external_physician` rows. Audit event `nppes.sync_completed` logged with deactivated/changed counts. Tenants whose preferred physicians changed get an alert via Module 36 in the next morning brief.

**Deduplication workflow:**

When the canonical table has potential duplicates (manually created entries before NPI was known, address-based matches), a `merge_request` table tracks proposed merges. Admin (platform role) reviews; on approval:
1. All references to `duplicate_id` re-pointed to `canonical_id` via foreign-key update jobs (per-table, batched)
2. Duplicate row updated: `status = 'merged'`, `merged_into_id = canonical_id`
3. Duplicate's tenant overlays migrated to canonical (with conflict resolution per overlay field)
4. Audit event `mdm.merge_completed` with full provenance

Applications always follow `merged_into_id` transparently in service-layer queries; foreign keys to merged rows still resolve correctly via the redirect.

### 4.7 Feature Flag Evaluation Data Flow

Feature flags (Module 1 §3.10 enhanced in v0.2) are evaluated per request. The data flow:

```mermaid
sequenceDiagram
  participant C as Client
  participant B as Backend
  participant V as Valkey (cache)
  participant DB as PostgreSQL
  C->>B: Session-authenticated request
  B->>V: GET flagcache:<orgId>
  alt Cache hit
    V-->>B: Cached flag bundle
  else Cache miss
    B->>DB: SELECT flags WHERE org_id IN (NULL, :orgId)
    DB-->>B: Flag rows
    B->>B: Evaluate (kill switches → expiry → targeting → rollout → default)
    B->>V: SET flagcache:<orgId> TTL 5 min
  end
  B->>C: Response with evaluated flag context
```

**Kill switch cache bypass:**

When any flag with `kill_switch_active = true` exists for a tenant, the cache is **not used** — every request re-evaluates from PG. This is intentional: kill switches are activated in incidents and must be effective immediately. Performance cost is acceptable because kill switch activation is rare.

**Cache invalidation:**

- Time-based: 5-minute TTL on the bundle
- Event-based: `feature_flag.updated` and `feature_flag.kill_switch_activated` Socket.IO events trigger backend instances to delete `flagcache:<orgId>` immediately; clients refetch on next request
- Frontend: TanStack Query stale time 5 minutes; Socket.IO `feature_flag.kill_switch_activated` invalidates query cache for immediate refresh

**Evaluation order (high to low precedence):**

1. **Kill switch active** → return disabled, bypass everything else, record evaluation
2. **Migration flag expired** (`expires_at < NOW()`) → return default, log warning
3. **Targeting rule match** (role, userId, locationId, providerEntityId, segment) → return matched value
4. **Rollout percent** → bucket by `hash(flagKey + organizationId + userId) % 100`; if bucket < `rollout_percent` return 'true' equivalent, else default
5. **Default value** → return `value` column

**Evaluation recording:**

- `product` flags: not recorded (too high volume)
- `rollout` flags: recorded for first 14 days of rollout (analysis window)
- `kill_switch` flags: every evaluation while active recorded (incident forensics)
- `migration` flags: every evaluation recorded (validates migration progress)

### 4.8 Local AI Inference Data Flow

Local AI capabilities (Architecture §10.7) run on `chartwarden-workers-02` (ml-worker VM). The data flow differs from cloud AI in that PHI never leaves ChartWarden:

```mermaid
sequenceDiagram
  participant B as Backend
  participant V as Valkey (cache)
  participant Q as BullMQ
  participant ML as ml-worker
  participant O as Ollama (local LLM)
  participant E as embeddings-worker
  participant DB as PostgreSQL
  B->>V: Check capability config + tenant routing preference
  V-->>B: Routing: local backend selected
  alt Synchronous (low latency required)
    B->>ML: HTTP POST /infer with prompt
    ML->>O: HTTP POST /api/chat
    O-->>ML: completion
    ML->>B: response with provenance
  else Asynchronous (batch)
    B->>Q: enqueue('ai.infer', payload)
    Q->>ML: HTTP POST /infer
    ML->>O: ...
    O-->>ML: completion
    ML->>DB: Record audit_event ai.local_inference
    ML->>Q: emit ai.completed
  end
  B->>DB: Record audit_event with backend=local
```

**Key differences from cloud inference:**

- No outbound API call to vendor
- Audit event `event_type=ai.local_inference` instead of `ai.phi_disclosed`
- Latency dependent on local hardware (typically 2-4× cloud for 8B local model on CPU; comparable on GPU)
- No vendor rate limits — only local compute capacity
- No vendor cost — only ChartWarden infrastructure cost

**Local model storage layout in the object store (design intent):**

```
platform/ml-models/
├── ollama/                              # Mirrored Ollama model cache for fast restart
│   ├── llama3.1-8b-instruct-q4_K_M/
│   │   ├── manifest.json
│   │   ├── model.gguf                   # ~4.5 GB
│   │   └── tokenizer.model
│   ├── mistral-7b-instruct-v0.3-q4_K_M/
│   └── phi3.5-mini-q4_K_M/
├── embeddings/
│   ├── bge-small-en-v1.5/
│   │   ├── config.json
│   │   ├── pytorch_model.bin
│   │   └── tokenizer.json
│   └── all-MiniLM-L6-v2/
├── classifiers/
│   └── doclens-doctype-v3/              # Custom ChartWarden-trained model
│       ├── model.safetensors
│       ├── config.json
│       └── eval-results.json            # Calibration metrics at training time
└── manifests/
    └── current.yaml                     # Currently-deployed versions per capability
```

**Model lifecycle in the object store (design intent):**

- New model version uploaded to versioned path
- `manifests/current.yaml` updated when promoted to production
- ml-worker startup: reads manifest; pulls models not already cached locally; verifies checksums
- Old versions retained 30 days for rollback
- Models tagged in MLflow with full provenance (training data version if custom-trained, base model + quantization params, calibration results)

**Capacity planning for local AI:**

| Workload | Concurrent inferences | Hardware tier |
|---|---|---|
| Embeddings only (BGE/MiniLM) | 100+ qps | CPU minimum sufficient |
| Classifier + embeddings | 50+ qps | CPU minimum sufficient |
| 8B LLM on CPU (q4 quantized) | 1-3 qps per worker; serializes per request | CPU minimum acceptable for pilot/light usage |
| 8B LLM on RTX 4090 | 5-20 qps depending on context length | GPU recommended for serious use |
| 70B LLM on A100 | 1-5 qps depending on context | Production-scale GPU |
| Multi-tenant local AI at scale | Higher with vLLM | Dedicated llm-worker VM Phase 2+ |

Capacity planning by tenant: heavy local-AI tenant projected against ml-worker capacity; scaling decisions per CHARTWARDEN_OPS_RUNBOOK §10.4.

---

## 5. Identity & Context Propagation

### 5.1 Authentication Flow Recap

1. User submits credentials (or passkey) to Better Auth
2. Better Auth issues a session record in PostgreSQL with `(user_id, organization_id, expires_at)`
3. Better Auth stores the web session in its HttpOnly cookie; the Expo client persists the same Better Auth cookie material through SecureStore
4. Subsequent native REST requests explicitly carry the Better Auth `Cookie` header; protected mutations also carry ChartWarden's exact `chartwarden_csrf` cookie and `X-CSRF-Token` value
5. Backend middleware resolves session → loads `(user_id, organization_id, membership_roles, location_memberships)` into request context

### 5.2 Identity Context (per request)

Backend constructs a `RequestContext` for every request:

```typescript
interface RequestContext {
  correlationId: string         // UUID, generated at edge or accepted from upstream
  userId: string                // from session
  organizationId: string        // from session (after org select)
  providerEntityIds: string[]   // resolved from memberships
  locationIds: string[]         // resolved from memberships
  roles: Role[]                 // active roles in this org
  attributes: AttributeBag      // for ABAC (caseload, oncall_shift_active, ...)
  ip: string
  userAgent: string
  startTime: number             // for latency tracking
}
```

This context is propagated through:
- Every Fastify route handler (via `request.context`)
- Every domain service call (passed explicitly)
- Every repository call (sets `app.org_id` on the transaction)
- Every BullMQ job (serialized into job payload)
- Every Worker HTTP call (in `X-Correlation-ID`, `X-Org-ID`, `X-User-ID` headers)
- Every log line (Pino context binding)
- Every OpenTelemetry span (attributes)
- Every Sentry breadcrumb

### 5.3 Postgres RLS Context

Before any query runs in a request:

```typescript
async function withOrgContext<T>(ctx: RequestContext, fn: () => Promise<T>): Promise<T> {
  return await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL app.org_id = ${ctx.organizationId}`)
    await tx.execute(sql`SET LOCAL app.user_id = ${ctx.userId}`)
    return await fn()
  })
}
```

`SET LOCAL` scopes to the transaction; RLS policies read `current_setting('app.org_id')`. If a query runs outside a transaction or without context set, RLS denies access (default DENY).

### 5.4 Mobile (React Native/Expo) Auth

The separate mobile application uses the same Better Auth instance and `/api/auth/*` routes as the web clients:

- `@better-auth/expo/client` persists Better Auth cookie material with Expo SecureStore. There is no ChartWarden bearer token or second session store.
- `MOBILE_AUTH_TRUSTED_ORIGINS` contains reviewed, exact native callback schemes. Browser CORS and WebAuthn expected origins remain exact HTTP(S) origins from `TRUSTED_ORIGINS`.
- An authenticated `GET /api/v1/auth/csrf` returns a non-cacheable double-submit nonce and emits `chartwarden_csrf`; native code sends that exact value in both the `Cookie` and `X-CSRF-Token` headers for every protected mutation.
- Organization selection remains one-shot. The client cannot change tenant, role, permissions, or rooms with a local identifier or request header.
- Server session classes, password-change requirements, MFA enrolment, idle/absolute expiry, revocation, and step-up remain authoritative. A biometric app lock is an additional device control to validate in PR C.
- Browser WebAuthn/passkeys remain supported. Native passkey enrolment is not considered available until association files and device testing prove it; TOTP and backup codes are the required fallback.
- Offline PHI, EVV queues, native push, attestation, pinning, screenshot controls, and device integrity are later security work. No offline authentication ticket is issued by this design.

### 5.5 Cross-Module Identity (Worker Calls)

Backend → Worker calls include:

```
POST /extract HTTP/1.1
Host: docling-worker:8000
X-Correlation-ID: <uuid>
X-Org-ID: <uuid>
X-User-ID: <uuid>
Authorization: Bearer <internal-service-token>
Content-Type: application/json

{ "job_id": "...", "minio_path": "..." }
```

The `minio_path` field is the original design and the example is left as written: the built `docling-worker` (`services/docling-worker`) receives a presigned GET URL as `source_url`, not an object path (see the ADR-0048 amendment at §1.3.4).

Worker validates the internal-service-token (mTLS or shared secret rotated regularly) and propagates correlation/org/user IDs into its logs and any downstream calls.

---

## 6. API Conventions

### 6.1 URL Structure

```
https://<tenant-slug>.wardenx.app/api/v<version>/<resource>[/<id>][/<subresource>]
```

Examples:
- `GET /api/v1/patients` — list patients (paginated)
- `POST /api/v1/patients` — create
- `GET /api/v1/patients/:id` — read
- `PATCH /api/v1/patients/:id` — partial update
- `POST /api/v1/patients/:id/admit` — domain action
- `GET /api/v1/patients/:id/encounters` — subresource
- `POST /api/v1/claims/:id/submit` — domain action
- `POST /api/v1/intake/upload` — file upload
- `GET /api/v1/intake/:job_id/review` — read state

**Tenant scoping** — the tenant for a request is the Better Auth session's active organization, never the URL, body or any header. Each tenant is served at `<slug>.<TENANT_BASE_DOMAIN>` ([ADR-0049](../adr/ADR-0049-tenant-subdomains.md)):
- **Edge:** Pangolin preserves `Host` (it injects no tenant header).
- **Host check:** the backend resolves the host's slug to an organization and refuses the request (403 `TENANT_HOST_MISMATCH`) if it disagrees with the session.

The host is a consistency check that can only refuse, never widen access.

**Versioning** — explicit `/api/v1`, `/api/v2` etc. Breaking changes increment version; deprecation overlap minimum 12 months.

### 6.2 Error Envelope

Every error returns:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Human-readable summary",
    "details": [
      { "field": "patient.dob", "code": "INVALID_FORMAT", "message": "..." }
    ],
    "correlationId": "<uuid>",
    "documentationUrl": "https://docs.chartwarden.app/errors/VALIDATION_FAILED"
  }
}
```

Status codes:
- 200/201/202/204 — success
- 400 — validation, malformed request
- 401 — unauthenticated
- 403 — authenticated but not authorized
- 404 — resource not found (or hidden by RLS — same response either way to avoid info leak)
- 409 — conflict (concurrent modification, duplicate)
- 422 — semantic validation failed (e.g., claim pre-submission rule failure)
- 429 — rate limited
- 500 — internal (always with correlation ID; bug to investigate)
- 503 — degraded mode (external dependency down)

### 6.3 Pagination

Cursor-based, never offset-based for PHI lists.

```
GET /api/v1/patients?limit=50&cursor=<opaque>
```

Response:

```json
{
  "data": [...],
  "pagination": {
    "next_cursor": "<opaque>",
    "has_more": true
  }
}
```

Cursor is an opaque base64-encoded value containing `(last_id, last_sort_value)` for stable pagination.

### 6.4 Idempotency

Every mutating endpoint accepts an `Idempotency-Key` header. Backend stores `(org_id, idempotency_key, response_hash, expires_at)` in Valkey for 24 hours. Same key + same body → return cached response. Same key + different body → 409.

### 6.5 Field Filtering and Sparse Responses

```
GET /api/v1/patients/:id?fields=id,name,dob,active_admission
```

Default response is the full canonical representation; `?fields=` lets clients reduce payload size.

### 6.6 Rate Limiting

| Tier | Limit | Window | Strategy |
|---|---|---|---|
| Unauthenticated | 30 req | 1 min | IP-based |
| Authenticated user | 600 req | 1 min | User-based |
| Backend → Worker | 10000 req | 1 min | Service-to-service |
| Webhook receivers | per partner contract | per partner | IP allowlist + signature |
| AI capability calls (Anthropic) | per-tenant configured ceiling | per month | Token budget |

Rate limit responses return `429` with `Retry-After` header.

### 6.7 Request Signing for Webhooks

| Inbound webhook | Signing scheme |
|---|---|
| DoseSpot | HMAC-SHA256 of body with shared secret in `X-DoseSpot-Signature` |
| Stripe | Stripe-Signature header with timestamp + HMAC |
| Twilio | X-Twilio-Signature HMAC-SHA1 over URL + form params |
| Postmark | DNS-based + bearer token |

All webhooks rejected if signature invalid. Replay protection: where the vendor signs a timestamp (Stripe), a timestamp window (5 min) applies to that signed value. Twilio and Postmark sign no timestamp (Postmark carries no signature at all), so acceptance there rests only on the verified signature, or on the IP allowlist plus bearer token, and replay safety is the row-locked, forward-only, idempotent delivery reconcile (M36 §4.9.1). A header the vendor does not sign is never trusted as a freshness check.

---

## 7. Event Conventions

### 7.1 Socket.IO Event Naming

Events follow `<domain>.<action>` pattern:

| Event | Payload | Rooms |
|---|---|---|
| `encounter.draft_updated` | `{ encounterId, by }` | `patient:<id>` |
| `encounter.signed` | `{ encounterId, patientId, by }` | `patient:<id>`, `careteam:<patientId>` |
| `idg.packet_ready` | `{ idgMeetingId, patientCount }` | `idg:<locationId>` |
| `claim.submitted` | `{ claimId, by }` | `billing:<providerEntityId>` |
| `claim.acknowledged` | `{ claimId, status }` | `billing:<providerEntityId>` |
| `evv.check_in` | `{ visitId, clinician, location }` | `supervisor:<locationId>` |
| `evv.geofence_violation` | same | `supervisor:<locationId>`, `safety:<orgId>` |
| `alert.new` | `{ alertId, category, severity, summary }` | `user:<orgId>:<userId>` |
| `presence.user_active` | `{ userId, lastSeen }` | `org:<orgId>` |
| `hope.sfv_triggered` | `{ patientId, dueDate, severity }` | `careteam:<patientId>` |
| `field_safety.sos` | `{ userId, location, timestamp }` | `safety:<orgId>` (urgent) |

### 7.2 Socket.IO Rooms

| Room type | Format | Members |
|---|---|---|
| User-direct | `user:<orgId>:<userId>` | The user's active connections |
| Patient care team | `careteam:<patientId>` | Assigned clinicians + portal caregivers per consent |
| Location | `location:<locationId>` | All staff with location membership |
| Discipline | `discipline:<orgId>:<discipline>` | All staff of a discipline |
| IDG | `idg:<locationId>` | IDG-attending members |
| Billing | `billing:<providerEntityId>` | Billing staff for ProviderEntity |
| Safety / On-call | `safety:<orgId>`, `oncall:<providerEntityId>` | Supervisors, on-call active |
| Org-wide | `org:<orgId>` | All users in org (announcements only) |

Room membership computed at connection time from current memberships + active shifts; updated when shifts change.

### 7.3 BullMQ Queue Topology

| Queue | Priority | Retries | Backoff | Worker concurrency |
|---|---|---|---|---|
| `claim.submit` | high | 5 | exponential | 4 |
| `claim.parse_ack` | high | 5 | exponential | 4 |
| `claim.parse_remit` | high | 5 | exponential | 4 |
| `noe.submit` | urgent (5-day window) | 10 | exponential | 4 |
| `intake.process` | normal | 3 | exponential | 8 |
| `hope.batch_submit_iqies` | normal | 5 | exponential | 2 |
| `idg.build_packets` | low | 2 | exponential | 4 |
| `embedding.generate` | low | 3 | exponential | 16 |
| `ml.train` | low (scheduled) | 1 | n/a | 1 |
| `report.generate` | normal | 3 | exponential | 4 |
| `cost_report.ecr_generate` | low | 3 | exponential | 2 |
| `notification.deliver` | high | 5 | linear | 16 |
| `audit.archive` | low | 3 | exponential | 4 |
| `data_export.subject_access` | low | 2 | exponential | 2 |

Each queue has a dead-letter queue (DLQ). DLQ entries surfaced in admin console for manual triage.

Module 41 (Billing — Commercial) owns three further queues, declared in `apps/backend/src/modules/41-billing-commercial/jobs/queues.ts`: `m41.submission-drain`, `m41.ack-pull` and `m41.quarantine-prune`. It submits only through the shared `ClearinghouseTransport` ([ADR-0053](../adr/ADR-0053-clearinghouse-transport-port.md)), so it adds no vendor connection of its own. `arch:queue-names` keeps every queue name owned by exactly one module.

### 7.4 Job Idempotency

Job IDs include a deterministic key (e.g., `claim.submit:<claimId>:<attempt>`). Workers check job state before executing; idempotent retries are safe.

### 7.5 Backend → Worker HTTP Contract

```
POST /<endpoint>
Content-Type: application/json
X-Correlation-ID: <uuid>
X-Org-ID: <uuid>
X-User-ID: <uuid>
Authorization: Bearer <service-token>

{ "<typed payload>": ... }
```

Worker response shape:

```json
{
  "ok": true,
  "data": { ... },
  "error": null,
  "duration_ms": 1234,
  "model_versions": { "classifier": "v3", "extractor": "v7" }
}
```

Error response:

```json
{
  "ok": false,
  "data": null,
  "error": { "code": "...", "message": "..." },
  "duration_ms": 1234
}
```

Workers must respond within their declared SLO; backend timeouts beyond SLO + 50%.

---

## 8. Concurrency & Scaling

### 8.1 Backend Instance Model

- Backend is **stateless** — no in-memory session, no in-memory locks
- N instances (N ≥ 2 in production for redundancy) behind Pangolin load balancer
- Round-robin or least-connections balancing
- `/health` is liveness. Readiness is `GET /ready`, which returns 200 only when every dependency check passes: database, Valkey, the object store (the `objectStore` check; formerly `minio`) and the outbox backlog; it returns 503 with the same body otherwise
- Graceful shutdown: SIGTERM → stop accepting new requests → finish in-flight → close DB pool → exit

### 8.2 Socket.IO Horizontal Scaling

- Multiple backend instances each running Socket.IO
- `@socket.io/redis-adapter` via Valkey for pub/sub between instances
- Sticky sessions NOT required (adapter handles cross-instance message routing)
- Client reconnects automatically with exponential backoff
- Server-side: `connection`, `disconnect` events trigger presence updates

### 8.3 BullMQ Worker Concurrency

Workers are separate processes from the API backend:

- One BullMQ worker container per queue family (e.g., `billing-worker` handles `claim.*`, `noe.*`, `intake.process`)
- Concurrency per worker process configured per queue (see §7.3 table)
- Multiple worker replicas possible — BullMQ handles distribution
- Job locks ensure single-execution

### 8.4 Python Sidecar Scaling

Each Python worker runs N instances (N = 1 in dev, 2-4 in production per worker type):

- Behind internal load balancer (HAProxy or Pangolin internal upstream)
- Each instance is stateless except for ephemeral file workspace
- Heavy workers (ml-worker, embeddings-worker) get more resources but fewer replicas
- Light workers (docling, langextract) scale horizontally

### 8.5 Database Connection Budget

| Source | Connections per instance | Instances | Total |
|---|---|---|---|
| Backend | 20 (via PgBouncer) | 2 | 40 |
| Worker containers | 10 each | 6 | 60 |
| Admin/portal | 10 each | 2 | 20 |
| Monitoring | 5 | 1 | 5 |
| Migrations (transient) | 5 | 1 | 5 |
| Headroom | — | — | 30 |
| **Total via PgBouncer** | | | **160** |
| **Actual to Postgres (transaction pool)** | | | **~50** |
| **Postgres `max_connections`** | | | **200** |

### 8.6 Workload Profiles

| Workload | Profile |
|---|---|
| Encounter save | CPU light, IO moderate (DB writes), latency-critical |
| HearthNote Layer 2 (LLM call) | CPU light, external IO (Anthropic), 1-5 sec latency |
| Claim submission | CPU moderate (validation), IO heavy (DB + worker + external), latency tolerant |
| DocLens batch (50 pages) | CPU heavy (Docling) + GPU-optional (embeddings), 60-90 sec |
| IDG packet build | CPU moderate, DB heavy reads, batch background |
| ML training | CPU heavy / GPU optional, hours, scheduled off-peak |
| Audit query | Heavy DB read, latency tolerant |
| Real-time alert delivery | Latency-critical, low CPU |

---

## 9. Performance Budgets & SLOs

### 9.1 Latency Budgets per Endpoint Class

| Class | p50 | p95 | p99 |
|---|---|---|---|
| Simple read (GET /api/v1/patients/:id) | 50 ms | 150 ms | 300 ms |
| List query (GET /api/v1/encounters) | 100 ms | 300 ms | 600 ms |
| Mutation (POST/PATCH) | 100 ms | 250 ms | 500 ms |
| HearthNote draft save | 80 ms | 200 ms | 400 ms |
| HearthNote finalize (Layer 1 only) | 150 ms | 350 ms | 700 ms |
| HearthNote finalize (Layer 2 enabled) | 2 sec | 5 sec | 10 sec |
| Claim validation run | 500 ms | 2 sec | 5 sec |
| DocLens upload + queue | 200 ms | 500 ms | 1 sec |
| DocLens full processing (50-page bundle) | 60 sec | 120 sec | 180 sec |
| File download (signed URL gen) | 30 ms | 80 ms | 150 ms |
| Search (semantic) | 200 ms | 500 ms | 1 sec |
| Report generation (typical) | 500 ms | 2 sec | 5 sec |

### 9.2 Page Load Budgets (Web Frontend)

| Page class | First Contentful Paint | Time to Interactive |
|---|---|---|
| Login | 1 sec | 2 sec |
| Dashboard | 1.5 sec | 3 sec |
| Patient chart | 1.5 sec | 3 sec |
| Encounter note (heavy HearthNote UI) | 2 sec | 4 sec |
| Reporting dashboard | 2 sec | 5 sec |

### 9.3 Mobile App (React Native/Expo) Targets

- Cold launch to login screen: 2 sec
- Login to dashboard: 3 sec
- Encounter note open and ready to chart: 2 sec
- EVV check-in tap-to-confirmation: 1 sec
- Offline clinical operation is a future target and requires its own encrypted persistence and reconciliation contract

### 9.4 Socket.IO Delivery Latency

- p95 from emit to recipient: < 500 ms
- p99 from emit to recipient: < 2 sec
- Connection recovery after network blip: < 5 sec

### 9.5 Batch Job Completion Targets

- Nightly IDG packet build (50 patients per location): < 30 min total
- Nightly embedding refresh: < 30 min
- HOPE batch submission: < 5 min per submission window
- ML training: < 4 hours per model
- Audit archive (monthly): < 2 hours

### 9.6 Uptime SLOs

| Service | SLO | Measurement window |
|---|---|---|
| Backend API | 99.9% | Rolling 30 days |
| Socket.IO | 99.5% | Rolling 30 days |
| Workers | 99% | Rolling 30 days |
| Database | 99.95% | Rolling 30 days |
| Object store | 99.9% | Rolling 30 days |

In failure modes, degraded operation continues for many flows (see §10).

---

## 10. Failure Modes & Recovery

### 10.1 Component Failure Behaviors

| Component | Failure mode | Effect | Mitigation / degraded mode |
|---|---|---|---|
| Single backend instance | Crash, restart | Load balancer routes around it; in-flight requests retry on client | Other instance handles load; health check → automatic restart |
| All backend instances | Total outage | All API down; mobile app can still draft notes offline | Recovery: redeploy / fail over; mobile drafts sync on recovery |
| PostgreSQL primary | Disk failure, crash | Writes fail; reads continue from replica if configured | Failover to replica with manual promote; pgBackRest PITR if data lost; RTO < 1 hour, RPO < 5 min |
| PostgreSQL replica | Lag, disconnect | Read replica unavailable; reads route to primary | Primary handles all load; reconfigure or rebuild replica |
| Valkey | Crash | Sessions invalidate, cache cold-start, BullMQ jobs stall | Recover from snapshot (5-min RPO); sessions force re-login; queues resume |
| Object store | Unavailable | Document upload/download fails; new encounters can still draft (texts in DB); PDFs cannot generate | Backend serves "document temporarily unavailable" with retry. Recovery: provision a new SeaweedFS, run `scripts/object-store-copy.ts --restore` from the RustFS second copy (hourly by default, so the loss is up to one interval), then the `tenant-buckets` backfill (`deploy/production/README.md`, second copy; the copy is not enabled in production yet). Promoting the copy to primary is not a procedure the repo has |
| docling-worker | Down | DocLens stalls at parsing step | Retry queue; user sees "processing" until worker recovers |
| langextract-worker | Down | DocLens stalls at extraction | Same |
| x12-worker | Down | Claim submission stalls; NOE submission stalls — risk to 5-day window | High-priority alert; retry queue; if extended, manual file generation fallback |
| ml-worker | Down | Predictions unavailable, classifier unavailable for DocLens | Degraded mode: DocLens runs classifier=Claude Haiku fallback; predictions hidden in UI with "temporarily unavailable" |
| Anthropic API | Outage | HearthNote Layer 2 disabled, copilot disabled, AI verification on DocLens degraded | Layer 1 continues (no UX change for non-Layer-2 tenants); banner notes degraded AI |
| DoseSpot | Outage | Prescribing unavailable | Banner; clinicians paper-prescribe and reconcile when restored |
| MAC portal | Down | Claim submission deferred | Queue holds claims; auto-resume on portal recovery |
| Twilio | Down | SMS alerts not delivered | In-app + email continue; alert log shows undelivered |
| Postmark | Down | Email alerts not delivered | In-app + SMS continue |
| Stripe | Down | Subscription operations defer; tenants not blocked on clinical use | Banner; retry queue |
| Hospital ADT (HL7) | Disconnect | Inbound feeds stop | Manual entry continues; alert ops |
| Object-store second copy or off-site backup target | Down | Copy or backups fail | Alert (the copy job posts `object_copy.failed`); investigate; production data not affected |

### 10.2 Disaster Recovery (Production, Proxmox)

> **Superseded — see `CHARTWARDEN_DR_BCP_v0.1.md` §3.1** (AD-16). RTO/RPO are **per service tier**, not
> one blanket figure. The numbers below are Tier 2's, and this section stated them as if they
> covered everything — including Tier 1 (backend API, PostgreSQL primary, eMAR, orders, EVV,
> on-call), whose targets are **1 hour / 5 minutes**. §10.1's own failure table on the preceding page
> already said "RTO < 1 hour, RPO < 5 min" for the PostgreSQL primary, contradicting this header.
> DR/BCP §3.1 is the single source; do not restate targets here.
>
> **STATUS: TARGET — NOT BUILT for the multi-VM topology.** There is no streaming replica. Per the owner, the
> single-host backup of DR/BCP §4.8 (the `backup` sidecar with pgBackRest WAL archiving, an off-site repo and the
> off-site object mirror) runs in production; the repo holds no evidence of it, and no witnessed production restore is
> recorded. `ops/pgbackrest/pgbackrest.conf.template` is a placeholder config whose own header says it is "NOT wired to
> any real host/credentials". What IS exercised in the repo is `bun run backup:restore-drill` and
> `bun run backup:coordinated-drill`, which prove the backup/restore mechanics against disposable local clusters.
> Treat every number here as a target, not a commitment.

**RTO target (Tier 2):** 4 hours
**RPO target (Tier 2):** 15 minutes for PostgreSQL, 15 minutes for the object store in production (the off-site mirror runs inside every sidecar snapshot, default interval 15 minutes plus up to two snapshot run times, so the target is exceeded at the default interval, DR/BCP §4.8.3; the second copy's hourly sync interval applies only if it is enabled, and it is not)

**Backups:**

- PostgreSQL: pgBackRest with continuous WAL archiving to chartwarden-backup-01 VM; full backup nightly, incremental every 2 hours (TARGET; as built, DR/BCP §4.8.3: local and off-site repositories, a daily base backup, full on Sunday)
- Object store: an hourly one-way sync to a RustFS second copy on another host (`scripts/object-store-copy.ts --every`; not enabled in production yet; a sync, not an archive), plus the off-site backup (DR/BCP §4.8): a versioned bucket the operator creates with Object Lock COMPLIANCE (at least 100 days, noncurrent versions expire at 120 days; `cw-backup.sh` verifies the lock on every snapshot and the snapshot fails on a non-COMPLIANCE or shorter one), enabled in production per the owner (the repo holds no evidence of it; DR/BCP §4.8.7 are the operator steps), and not a 7-year control. There is no in-store replication
- Valkey: AOF persistence; snapshot every 15 min to backup VM (sessions and cache are recoverable; queue jobs are best-effort)
- Application config: SOPS-encrypted in Git
- VM disk images: weekly Proxmox VM backups to backup VM
- Off-site (future per ADR-002): encrypted backup to second site (separate Proxmox cluster or cloud)

**Restore drill:** Monthly. Restore PG snapshot to isolated VM, verify data integrity, run smoke tests, document time.

### 10.3 Degraded Mode Indicators

When any major component is degraded, banner across UI:

> "ChartWarden is operating in degraded mode: [DoseSpot prescribing unavailable / AI features temporarily limited / etc.]. Patient care functions remain available. Updates: [link]"

Banner driven by `system_status` table; updated by ops console.

### 10.4 Circuit Breakers

External service calls wrapped in circuit breakers:

- Default: 5 failures in 30 sec → open for 60 sec → half-open with 1 test → close on success
- Each external service configured independently
- Open circuit returns degraded response immediately, doesn't block

---

## 11. Observability Integration

### 11.1 OpenTelemetry Trace Propagation

- Edge: Pangolin injects `X-Request-ID` if not present, propagates as W3C `traceparent`
- Backend: receives `traceparent`, starts root span, propagates to:
  - Database queries (via Drizzle instrumentation)
  - Cache operations (via Valkey client instrumentation)
  - External HTTP calls (via undici instrumentation)
  - Worker HTTP calls (via custom client)
  - BullMQ job creation (span links from creator to job span)
- Workers: receive `traceparent`, continue span; Python OpenTelemetry SDK

### 11.2 Span Attributes (standardized)

Every span includes:

- `tenant.organization_id`
- `tenant.provider_entity_id` (if applicable)
- `tenant.location_id` (if applicable)
- `user.id` (the actor; if request is system, `system`)
- `user.role` (primary role for the action)
- `chartwarden.module` (which module the span belongs to)
- `correlation.id`

PHI never goes into span attributes or names.

### 11.3 Logs (Pino → Loki)

Every log line includes:

```json
{
  "level": "info",
  "time": "2026-...",
  "msg": "encounter signed",
  "correlationId": "...",
  "organizationId": "...",
  "userId": "...",
  "module": "encounters",
  "trace_id": "...",
  "span_id": "...",
  "patient_id_hash": "..."   // hashed, not raw
}
```

**PHI scrubbing rules (in Pino redact config):**

- Patient names, addresses, phone numbers, MRNs, DOBs → never logged in plain
- If a patient ID must be logged for debugging, log a one-way hash with a per-environment salt
- Drug names, dose values → never logged
- Free-text fields (encounter notes, narratives) → never logged
- Configuration values containing tokens → redacted

### 11.4 Sentry Configuration

- Sentry self-hosted on chartwarden-obs-01
- `beforeSend` hook scrubs PHI before transmit
- User context: only `userId` and `organizationId` — no email, no name
- Performance monitoring sampled at 10% in production, 100% in dev
- Issue severity routing to PagerDuty (or equivalent) for `critical` only

### 11.5 Grafana Dashboard Inventory (initial)

| Dashboard | Purpose | Audience |
|---|---|---|
| System Health | Uptime, error rate, latency p95, DB connections, queue depth | Ops (Fabrice) |
| Tenant Health (per tenant) | Their usage, their errors, their AI cost | Ops + tenant admin |
| Business Metrics | Active tenants, MRR, claim submission volume | Fabrice (founder) |
| Claim Pipeline | Validation pass/fail per rule, denial rate, ACK turnaround | Billing tenant role |
| HOPE Compliance | SFV trigger rate, on-time SFV completion, HQRP submission status | Tenant compliance |
| AI Cost Watch | Tokens per tenant per capability, budget burn-down | Ops + tenant owner |
| Worker Performance | Queue depth, job latency, failure rate per worker | Ops |
| Database Health | Connections, slow queries, vacuum status, replication lag | Ops |

### 11.6 Alert Routing

| Severity | Targets | Examples |
|---|---|---|
| Critical | PagerDuty (24/7 on-call) | DB primary down, all backend instances down, security breach indicator |
| High | Slack + email | Worker queue backlog growing, claim submission failure spike, MAC portal unreachable >30 min |
| Medium | Email only | Replica lag, individual job DLQ entry, budget threshold 80% |
| Low | Dashboard only | Routine warnings, slow query records |

---

## 12. Build & Deployment Pipeline

### 12.1 GitHub Actions Job DAG

```
push to feature branch
  ├── lint (Biome) ────────────┐
  ├── typecheck (tsc --noEmit) ┤
  └── unit-tests (Vitest) ─────┘
           │
           ▼ all pass
       integration-tests
       (Testcontainers PG + Valkey + object store)
           │
           ▼ pass
       RLS isolation tests
       (verify cross-tenant denial)
           │
           ▼ pass
       build artifacts
       (Docker images per service)
           │
           ▼
       e2e-tests (Playwright against built artifacts)
           │
           ▼ pass
       SBOM generation
       (CycloneDX format, stored as artifact)
           │
           ▼
       PR ready to merge

merge to main
  ├── re-run all CI ─────────────┐
  ├── publish images to GHCR ────┤
  └── tag with semver ───────────┘
           │
           ▼
       deploy to staging
       (Proxmox staging VM cluster)
           │
           ▼ smoke tests pass
       MANUAL APPROVAL gate
           │
           ▼
       deploy to production
       (blue-green with health gate)
           │
           ▼
       post-deploy verification
       (synthetic monitoring, key flow tests)
```

### 12.2 Container Image Strategy

- Multi-stage Dockerfile per service
- Base image: `node:22-bookworm-slim` for TS services; Wolfi (`cgr.dev/chainguard/wolfi-base`, glibc, digest-pinned) for Python — the docling worker's torch/opencv wheels need glibc, so not Alpine
- Distroless final image where feasible
- Image tagged with: `<service>:<git-sha>`, `<service>:<branch>`, `<service>:latest` (latest only on main)
- Image signing with cosign; verification in deploy
- SBOM attached as image manifest annotation

### 12.3 Migration Runner Contract

- Drizzle migrations in `packages/db/migrations/`
- Migrations are forward-only, never destructive in same release
- Two-phase pattern for breaking changes:
  - Release N: add new column nullable, dual-write, no remove
  - Release N+1: backfill, switch reads
  - Release N+2: drop old column
- Migration runner runs as init container before backend rollout
- Backout: rollback runner runs `down` migrations (only used for emergencies; preferred to roll forward)

### 12.4 Blue-Green Deploy Mechanics

For production (Proxmox VMs):

1. New version deployed alongside running version on app VMs (containers tagged green/blue)
2. New version registered with Pangolin upstream, weighted 0%
3. Health check on new instances must return 200 for 60 sec
4. Weight ramps: 5% → 25% → 50% → 100% over 5 minutes
5. Old version registered weighted 100% → 0% in parallel
6. After 10 min of new-version-only with no error spike, old containers stopped
7. Rollback: re-weight to old containers (still resident) for 1 hour after cutover

### 12.5 Rollback Procedure

| Trigger | Action |
|---|---|
| Error rate spike >5% within 10 min of cutover | Auto-rollback to previous |
| Manual `chartwarden-deploy rollback` | Re-weight to previous version |
| Database migration cannot be rolled back | Forward-fix only with hotfix release |

### 12.6 Local Development Workflow

```bash
# First time
git clone chartwarden
cd chartwarden
bun install
# STATUS: TARGET — NOT BUILT. `infra/` does not exist and there is no compose file at that path.
# Real local dev: a bare `docker run` of Postgres, then migrate + seed. See docs/DEVELOPMENT.md.
docker build -t chartwarden-postgres:dev deploy/production/postgres
docker run -d --name chartwarden-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=wardenx \
  -p 5440:5432 chartwarden-postgres:dev
bun db:migrate
bun db:seed

# Daily
bun dev
# Spins up:
# - web (5173), portal (5174), admin (5175), backend (3000)
# - All services hot-reload on file save

# Run tests
bun run test              # unit + integration (vitest projects)
bun run test:e2e          # Playwright, against a seeded local stack; CI runs it in the `e2e` job
# NOTE: `bun test:integration` does not exist, and Testcontainers is not installed. Live-DB suites
# are the `test:*:live` scripts, gated on CHARTWARDEN_TEST_DATABASE_URL.
bun test:rls              # RLS isolation tests

# Migrations
bun drizzle:gen           # generate from schema diff
bun drizzle:migrate       # apply
bun drizzle:studio        # open Drizzle Studio on 4983
```

### 12.7 Pre-Commit Hooks (**`.githooks/`, not lefthook**)

> `lefthook` is not installed. Hooks live in `.githooks/` and are activated with
> `git config core.hooksPath .githooks`.

```yaml
pre-commit:
  parallel: true
  commands:
    biome:
      run: bunx biome check --files-affected
    typecheck:
      run: bun tsc --noEmit
    test-staged:
      run: bun test --findRelatedTests
pre-push:
  commands:
    all-tests:
      run: bun test
```

---

## 13. Summary

This system design specifies how ChartWarden runs — concrete topology, networking, data layout, identity propagation, conventions, and operations. It is meant to be read alongside the architecture document; together they describe both *what* ChartWarden is and *how it operates*.

The next layer of detail lives in **per-module specifications** under `docs/modules/`. Module 1 (Foundation) is the next deliverable and instantiates §12.6 (local dev), §4 (data architecture), §5 (identity propagation), §11 (observability scaffolding), and the package skeletons referenced throughout this design.

<!-- verified-against: 6a6eb454a12a · 2026-08-14 -->
