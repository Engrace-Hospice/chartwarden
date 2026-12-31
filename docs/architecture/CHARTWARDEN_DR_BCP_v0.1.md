# ChartWarden — Disaster Recovery & Business Continuity Plan

> **Legacy infrastructure names (pending rename).** Production still runs the Postgres database `wardenx` (and the `wardenx-*` volumes and nginx sites, `wardenx.chartwarden.cloud` hosts). Where this document says `wardenx` for such a resource it is the live legacy name, not the product name; it is renamed in the infra windows of `deploy/production/INFRA_RENAME_RUNBOOK.md`.

**Document ID:** CHARTWARDEN_DR_BCP
**Status:** v0.1
**Owner:** Fabrice V. Adjam (Engineering + Compliance — currently single accountable owner; roles split as team grows)
**Companion to:** CHARTWARDEN_ARCHITECTURE v0.12 (file `CHARTWARDEN_ARCHITECTURE_v0_11.md`), CHARTWARDEN_SYSTEM_DESIGN v0.3
**Review cadence:** Annual minimum; ad-hoc on architecture changes, vendor changes, or post-incident
**Last reviewed:** 2026-06-08

**Audience:** Engineering on-call, compliance officer, customer-facing leads. Sections marked **[CLINICAL]** are written to inform clinical staff at customer agencies of expected behavior during ChartWarden outages.

---

## 1. Purpose & Scope

### 1.1 Purpose

This document defines how ChartWarden maintains availability, recovers from failure, and protects patient care continuity when normal operations are disrupted. It satisfies HIPAA Security Rule §164.308(a)(7) Contingency Plan and serves as the operational complement to the architectural disaster-resilience patterns documented in System Design §10.

It is also the source-of-truth document for the obligations ChartWarden makes to customer hospice agencies regarding system availability and recovery. Service-level commitments referenced in customer agreements reference this document by version.

### 1.2 Scope — In

- ChartWarden production infrastructure (initial: Proxmox cluster; future: cloud)
- All ChartWarden-operated services: backend, workers, PostgreSQL, Valkey, the object store (SeaweedFS), MLflow, observability
- Backups, replication, restoration procedures
- Vendor outages (Anthropic, DoseSpot, Twilio, Postmark, Stripe, MAC portals, Medicaid portals, Xero, Gusto) where they impact ChartWarden customer operations
- Business continuity guidance to customer hospice agencies during ChartWarden outage
- HIPAA breach notification triggers and procedures

### 1.3 Scope — Out (or owned elsewhere)

- Customer agencies' own internal IT continuity (their network, their workstations, their staff phones) — but ChartWarden coordinates where joint
- Customer agencies' own paper fallback procedures (ChartWarden provides forms and guidance; agency executes)
- ChartWarden corporate office continuity (separate document; not patient-facing)
- Long-term archival strategy beyond compliance retention (covered in Architecture §24 Data Retention Matrix)

### 1.4 Relationship to Other Documents

| Document                                      | Relationship                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------- |
| CHARTWARDEN_ARCHITECTURE v0.12 §24 Data Retention | Defines what must be preserved during recovery; this doc defines how              |
| CHARTWARDEN_SYSTEM_DESIGN v0.3 §10 Failure Modes | High-level failure-mode behaviors; this doc operationalizes                       |
| CHARTWARDEN_OPS_RUNBOOK                           | Step-by-step routine ops (deploys, migrations); shares some content with this doc |
| CHARTWARDEN_SECURITY_HARDENING                    | Defines threat model; this doc handles realized threats                           |
| HIPAA Security Policies                       | Higher-level policy; this doc is implementation                                   |

---

## 2. Governance & Roles

### 2.1 Incident Response Structure

ChartWarden uses ICS (Incident Command System)-style role definitions. **At current solo-developer phase, multiple roles converge to Fabrice; this is an acknowledged single-point-of-failure risk.** Backup contact and contracted relief required before ChartWarden has more than 3 customer tenants.

| Role                                    | Responsibilities                                                                                                                                         | Current Owner                                                          | Required Backup                           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------- |
| **Incident Commander (IC)**       | Declares incident, sets priorities, owns all decisions during incident, communicates with customers                                                      | Fabrice                                                                | TBD (contract on-call relief by tenant#3) |
| **Technical Lead**                | Executes recovery procedures, owns technical decisions, runs runbooks                                                                                    | Fabrice                                                                | TBD                                       |
| **Communications Lead**           | Status page updates, customer notifications, vendor escalations                                                                                          | Fabrice                                                                | TBD                                       |
| **Compliance Officer**            | HIPAA breach notification assessment, regulatory communications, audit trail preservation                                                                | Fabrice (interim); contracted compliance counsel before first customer | Contracted counsel                        |
| **Customer Liaison (per agency)** | Each customer agency designates one staff member as their primary point of contact during incidents; their backup is identified in their tenant settings | Customer-owned                                                         | Customer-owned                            |

### 2.2 On-Call Schedule

| Phase                                   | Coverage                                                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Engrace only (current)                  | Fabrice 24/7, with explicit blackout periods documented in advance (e.g., scheduled time off → automated read-only degraded mode prepared in advance) |
| 2-3 customer tenants                    | Fabrice + contracted on-call relief (8 PM - 8 AM coverage minimum)                                                                                     |
| 4+ tenants or first enterprise contract | Formal on-call rotation with at least 2 engineers                                                                                                      |

### 2.3 Severity Classification

Incidents are classified at declaration and may be reclassified as conditions change. Classification drives response time, communication cadence, and post-incident review requirements.

| Severity        | Definition                                                                     | Examples                                                                              | Response Time                                                        | Comms Cadence                                                     |
| --------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **SEV-1** | Patient care impacted; data loss; PHI exposure; total outage                   | DB primary failed; ransomware detected; PHI exposed in error; all backends down       | IC engaged within 5 min; tech lead within 15 min                     | Initial status within 15 min; updates every 30 min until resolved |
| **SEV-2** | Significant degradation; partial outage; single critical feature unavailable   | DoseSpot outage; one backend instance crashed; intermittent errors >5%                | IC engaged within 15 min                                             | Initial status within 30 min; updates every 1 hr                  |
| **SEV-3** | Minor degradation; workarounds available; single non-critical feature affected | Reporting slow; one Python worker failing; degraded AI features                       | IC engaged within 1 hr (business hours) or 8 AM next day (off-hours) | Updates every 4 hr                                                |
| **SEV-4** | No customer impact; internal observability concern                             | Disk usage approaching threshold; non-prod alerting; backup verification soft failure | Next business day                                                    | Internal only                                                     |

### 2.4 Authority Matrix

| Decision                                | SEV-1                                          | SEV-2                              | SEV-3     | SEV-4     |
| --------------------------------------- | ---------------------------------------------- | ---------------------------------- | --------- | --------- |
| Activate kill switch                    | IC                                             | IC or Tech Lead                    | Tech Lead | Tech Lead |
| Failover to DR site                     | IC                                             | IC                                 | N/A       | N/A       |
| Notify customers                        | Comms Lead under IC direction                  | Comms Lead                         | Tech Lead | None      |
| Notify regulators (HIPAA breach)        | Compliance Officer (after IC + counsel review) | Compliance Officer if PHI exposure | None      | None      |
| Restore from backup                     | IC approval; Tech Lead executes                | Tech Lead                          | Tech Lead | Tech Lead |
| Engage external vendor escalation       | IC or Tech Lead                                | Tech Lead                          | Tech Lead | Tech Lead |
| Engage outside counsel                  | IC                                             | IC                                 | None      | None      |
| Engage forensic firm (suspected breach) | IC + counsel                                   | IC + counsel                       | None      | None      |

**"Kill switch" means the AI capability kill switch** (AI Governance §12.3; it is per capability and not a feature flag), not a
general stop. For any other incident the containment levers that exist today are: deploy rollback (OPS runbook §4.4, which names
the real `deploy/production/README.md` "Rolling back" path); a platform-wide user deactivation
(`POST /api/v1/platform/users/{id}/deactivate`, §10.4.2); a tenant suspension (OPS §11.2); closing a support session
(`POST /api/v1/platform/support-sessions/{id}/close`, OPS §18.3); and rotating a credential (OPS §8.2.4). There is no switch that
stops PHI-bearing writes for one feature; a responder who needs one records the gap. Each lever has the approver of the row
above that fits it (the IC at SEV-1); name the lever and the approver before using it.

---


> ## ⚠️ STATUS: TARGET — NOT BUILT (AD-08, 2026-08-14)
>
> **The infrastructure this document operates on does not exist yet.** There is no Proxmox VM fleet,
> no Pangolin edge, no PgBouncer, no Proxmox Backup Server, no replicated object-store cluster, and no PagerDuty /
> Grafana / Sentry. No streaming replica is running in production: its configuration is built and proven on private containers (CW-CP-01, §5.1.1), and nothing provisions it. Per the owner, the single-host backup of §4.8 (the `backup` sidecar with pgBackRest WAL archiving, and the off-site object mirror) runs in production; the repo holds no evidence of it.
> `ops/pgbackrest/pgbackrest.conf.template` is a placeholder whose own header states it is "NOT
> wired to any real host/credentials".
>
> What IS exercised: `bun run backup:restore-drill` (`scripts/db/backup-restore-drill.ts`), which
> proves the backup/restore mechanics against a disposable local cluster.
>
> **Built for the real single-host topology (#857, 2026-10-27): §4.8.** pgBackRest with WAL archiving (PITR) to a
> local and an off-site encrypted repository, an SSE-C encrypted, object-locked off-site object mirror, a coordinated
> DB/object snapshot marker, an isolated restore script and a restored-schema verifier (RLS smoke included), proven
> end to end by `bun run backup:coordinated-drill`. It is shipped as an opt-in compose overlay and, per the owner,
> is **enabled in production** (the sidecar runs and the off-site mirror is enabled; §4.8.7 are the operator steps, and the
> repo holds no evidence of them). The production RPO is the snapshot interval of §4.8.3 plus up to two snapshot run times, which no witnessed production
> drill has confirmed.
>
> **Drills and their alarm (CW-CP-01).** `.github/workflows/restore-drill.yml` runs the synthetic streaming-replication
> drill monthly (and the coordinated drill once the runner is confirmed to run it, §8.2) and checks weekly that a witnessed
> PRODUCTION restore is recorded under `audit/restore-drill/` within 35 days (`bun run backup:drill-overdue`; the record's
> template is `audit/restore-drill/TEMPLATE-production-restore.{md,json}`). They prove the tooling at synthetic scale and
> raise the alarm; neither is the witnessed production restore of §4.8.7 step 3, which is not recorded.
>
> Every RTO/RPO figure, failover procedure and host name below is therefore a **target**, not a
> commitment, and the `ssh chartwarden-app-01`-style commands name hosts that do not exist. The
> procedures are still worth keeping — they are the plan — but do not read them as operable today.
> The repo uses this idiom already (`ops/pgbackrest/*.template`, `Dockerfile`,
> `docker-compose.yml`, `deploy.yml` all carry "SCAFFOLD, NOT VALIDATED" headers); this document
> simply never carried one.
>
> **Object-store status (reconciliation 2026-11-22, no version bump).** The sections below used to name MinIO as
> the target multi-VM object store; they now say "the object store" and name a product only where it is the
> environment being described. Production's primary is
> **SeaweedFS**: single-node all-in-one `weed server -s3`, one volume per bucket, no in-store replication
> (ADR-0050 D6 amendment, 2026-11-05; `deploy/production/README.md`). Local development, CI and the optional
> second copy are **RustFS**. The restore drill and `restore.sh` stand up a throwaway **MinIO** container as their
> isolated stand-in (drill stand-in, today; §4.8.6). The only object backup built is the off-site, Object-Locked
> mirror of §4.8; the second copy (`compose.object-copy.yml`) is built but not enabled in production. Store-side
> replication, per-prefix Object Lock and per-bucket versioning (§4.2, §5.2, §6.3) are TARGET. Failover (§6.3) is a
> rebuild (from the off-site mirror today, from the second copy only if it is enabled), not a promotion.

## 3. Recovery Objectives

### 3.1 Service Tiers

Services classified by patient-care criticality. Tier determines RTO/RPO targets and resource allocation during incidents.

| Tier                                      | Definition                                                                               | Services                                                                                                                                                    | RTO Target         | RPO Target           |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------- |
| **Tier 1 — Critical patient care** | Loss directly affects active patient care, medication administration, or imminent safety | Backend API (encounter save, eMAR, orders), PostgreSQL primary read+write, Valkey (session), Socket.IO (real-time alerts), Module 18 EVV, Module 19 On-Call | **1 hour**   | **5 minutes**  |
| **Tier 2 — Clinical operations**   | Loss impedes clinical workflow but doesn't immediately threaten patient safety           | HearthNote Layer 1, HOPE Engine, IDG, Care Plan, Documents, FHIR Gateway read                                                                               | **4 hours**  | **15 minutes** |
| **Tier 3 — Revenue & Reporting**   | Loss impedes billing/reporting but not clinical care                                     | Module 23 (Billing-Medicare), Module 24 (Billing-Medicaid), Module 25 (Remittance), Module 33 (Reporting), Module 30 (HQRP)                                 | **24 hours** | **1 hour**     |
| **Tier 4 — Augmenting & Optional** | Nice-to-have; gracefully degrades                                                        | HearthNote Layer 2 (LLM), DocLens, AI predictions, Telehealth, ML training                                                                                  | **72 hours** | **24 hours**   |
| **Tier 5 — Cold archival**         | Historical data accessed rarely                                                          | Archived audit partitions, retired ML models, archived intake artifacts                                                                                     | **1 week**   | **24 hours**   |

### 3.2 Tier Mapping Rationale

**Why eMAR is Tier 1 but Billing is Tier 3:** A delay administering scheduled morphine is a patient safety event. A delay submitting a 837I file by 24 hours is a cash-flow event but the claim still pays. The system prioritizes the former in recovery sequencing.

**Why HOPE is Tier 2 but HIS-submission is Tier 3:** Documenting symptom impact at the visit (HOPE Engine in Module 10) must continue (Tier 2). Submitting the data to CMS in batch (Tier 3) can wait 24 hours without regulatory consequence.

**Why telehealth is Tier 4:** Telehealth visits can be rescheduled or conducted by phone if the platform is down. Loss is inconvenient but not safety-critical.

### 3.3 Recovery Time Tracking

Every incident records actual RTO and RPO achieved. Post-incident review compares actuals to targets. Trend of actuals informs:

- Whether tier targets need adjustment
- Whether infrastructure investment is needed (e.g., adding read replica reduces effective RTO)
- Whether procedures need optimization

### 3.4 Customer SLA vs Internal Target

Internal RTO/RPO targets are typically tighter than what is committed to customers in service agreements. This allows for variance without breaching contract.

| Tier   | Internal Target       | Customer SLA          |
| ------ | --------------------- | --------------------- |
| Tier 1 | 1 hr RTO / 5 min RPO  | 2 hr RTO / 15 min RPO |
| Tier 2 | 4 hr RTO / 15 min RPO | 8 hr RTO / 1 hr RPO   |
| Tier 3 | 24 hr RTO / 1 hr RPO  | 48 hr RTO / 4 hr RPO  |
| Tier 4 | 72 hr RTO / 24 hr RPO | No SLA                |

---

## 4. Backup Architecture

### 4.1 PostgreSQL Backups (pgBackRest)

#### 4.1.1 Stanza Configuration

```ini
# /etc/pgbackrest/pgbackrest.conf on chartwarden-db-01 and chartwarden-db-02
[global]
repo1-path=/var/lib/pgbackrest
repo1-retention-full=14
repo1-retention-diff=7
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=<sealed in SOPS>
repo1-bundle=y
log-level-console=info
log-level-file=detail
process-max=4
compress-type=zstd
compress-level=3
start-fast=y

# Secondary repository on backup VM
repo2-host=chartwarden-backup-01
repo2-host-user=pgbackrest
repo2-path=/var/lib/pgbackrest
repo2-retention-full=30
repo2-retention-diff=14
repo2-cipher-type=aes-256-cbc
repo2-cipher-pass=<different sealed key>

# Off-site repository (encrypted S3-compatible target)
repo3-type=s3
repo3-s3-endpoint=<off-site S3-compatible endpoint>
repo3-s3-bucket=chartwarden-pg-backup
repo3-s3-region=us-west
repo3-path=/chartwarden
repo3-cipher-type=aes-256-cbc
repo3-cipher-pass=<third sealed key>
repo3-retention-full=90
repo3-retention-diff=30

[chartwarden]
pg1-path=/var/lib/postgresql/18/main
pg1-port=5432
pg1-host-user=postgres
recovery-option=recovery_target_action=promote
```

#### 4.1.2 Backup Schedule

| Type                | Frequency                      | Retention                                          | Repository          |
| ------------------- | ------------------------------ | -------------------------------------------------- | ------------------- |
| Full backup         | Sunday 02:00 UTC               | 14 backups (local), 30 (backup VM), 90 (off-site)  | repo1, repo2, repo3 |
| Differential backup | Wednesday 02:00 UTC            | 7 (local), 14 (backup VM), 30 (off-site)           | repo1, repo2, repo3 |
| Incremental backup  | Daily 02:00 UTC except Sun/Wed | 6 (local), 13 (backup VM), 29 (off-site)           | repo1, repo2, repo3 |
| WAL archiving       | Continuous (every WAL segment) | 14 days local, 30 days backup VM, 90 days off-site | repo1, repo2, repo3 |

**Resulting recovery granularity:** Any point in time within the last 14 days at full granularity; daily snapshots up to 90 days off-site.

#### 4.1.3 WAL Archiving Configuration

```ini
# postgresql.conf
archive_mode = on
archive_command = 'pgbackrest --stanza=chartwarden archive-push %p'
archive_timeout = 60s  # Force WAL switch every 60s if low activity (caps RPO at 60s)
```

#### 4.1.4 Backup Verification

Every backup is verified within 1 hour of completion:

- pgBackRest itself runs verify on each backup (checksum validation)
- A cron-driven test job runs `pgbackrest --stanza=chartwarden info` and parses output; any backup not present or marked invalid → SEV-3 alert
- Monthly: full restore-to-sandbox drill (§9.1)

### 4.2 Object Store Backups

> **TARGET, with a TODAY line per subsection.** §4.2.1-§4.2.3 are the multi-VM design. Today the repo ships two
> object-store protections and neither is what the table below describes: (1) the off-site, Object-Locked, SSE-C
> mirror that `cw-backup.sh` writes (§4.8, the archive; enabled in production per the owner, the repo holds no evidence of
> it running, §4.8.7 are the operator steps); (2) an optional one-way sync, hourly by default, to a RustFS
> on another host (`compose.object-copy.yml`, `scripts/object-store-copy.ts --every`), not enabled in production.
> Production's primary is a single-node SeaweedFS with one volume per bucket and no in-store replication.

#### 4.2.1 Per-Bucket Strategy (TARGET)

| Bucket prefix                   | Versioning (TARGET)  | Object Lock (TARGET) | Replication target (TARGET)                           |
| ------------------------------- | -------------------- | ------------------- | ----------------------------------------------------- |
| `tenants/<org>/documents/`    | Enabled              | None                | chartwarden-backup-01 (real-time async) + off-site weekly |
| `tenants/<org>/generated/`    | Enabled              | None                | chartwarden-backup-01 weekly                              |
| `tenants/<org>/intake/`       | Disabled (ephemeral) | None                | None — 30-day lifecycle                              |
| `tenants/<org>/claims/`       | Enabled              | Compliance, 7 years | chartwarden-backup-01 (real-time) + off-site daily        |
| `tenants/<org>/cost-reports/` | Enabled              | Compliance, 7 years | chartwarden-backup-01 (real-time) + off-site daily        |
| `tenants/<org>/exports/`      | Enabled              | None                | chartwarden-backup-01 weekly                              |
| `tenants/<org>/recordings/`   | Enabled              | Per-consent terms   | chartwarden-backup-01 daily                               |
| `platform/form-templates/`    | Enabled              | None                | chartwarden-backup-01 daily + off-site weekly             |
| `platform/ml-models/`         | Enabled              | None                | chartwarden-backup-01 daily + off-site monthly            |

**TODAY.** A tenant's real bucket is `tenant-<orgId>` (created by the `tenant-buckets` backfill and on demand by the
upload path), next to the `chartwarden-*` platform buckets; the `tenants/<org>/...` and `platform/...` prefixes above
are the design's logical layout. TODAY the primary and the second copy have no Object Lock. The off-site
bucket (enabled in production per the owner; the repo holds no evidence of it) carries a COMPLIANCE lock, default
retention at least 100 days, that `cw-backup.sh` verifies on every snapshot: the snapshot fails when the mode is not
COMPLIANCE or the days are below `BACKUP_OFFSITE_MIN_LOCK_DAYS` (default 100). The operator creates the lock, and the
120-day lifecycle for noncurrent versions (§4.8.3) is operator-set and unchecked. That lock is not a 7-year control, so
the "Compliance, 7 years" rows are a requirement, not a control. Partition rotation covers
database rows, not object bytes: objects persist on the primary until M22's eraser removes them. The application credential has no bucket delete and no versioning or policy change
(`object-store/app-policy.json`), and the repo has no production procedure that enables bucket versioning on the primary. The
only lifecycle rule the code applies is M25's `m25-835/` expiry; the 30-day intake expiry and the other expiry rows
are design intent.

#### 4.2.2 Second Copy (TODAY) and Store-Side Replication (TARGET)

**TODAY: the second copy.** A RustFS on another host holds a copy of every `tenant-*` and `chartwarden-*` object,
synced by the `object-copy` service (`scripts/object-store-copy.ts --every`, hourly by default; compose overlay
`deploy/production/compose.object-copy.yml`, replica host kit `deploy/production/replica/`). It is a one-way sync of
current versions, not an archive and not active-active: an erasure on the primary reaches the copy on the next run,
and every object is re-put with its SHA-256 and verified on the target. The mass-delete guard
(`scripts/object-store-copy.ts`) is narrow: it refuses a bucket's deletions (and pages) only when the source bucket is
empty or a run would delete more than max(10, 10% of the target count), so a smaller loss on the primary propagates
on the next run. An erasure reaching the copy has three limits (a large erasure is held by the guard until an operator
names the bucket via `ALLOW_MASS_DELETE`; a bucket dropped on the primary is never removed from the copy; `--restore`
after an erasure brings the destroyed objects back), and one remedy (CW-DS-01): the M22 eraser records an append-only
`object_destruction_tombstone` per object it destroys, `scripts/storage/object-tombstones.ts` exports them, and
`--tombstones <file>` (or `OBJECT_COPY_TOMBSTONES_FILE`, re-read each run) makes the copy tool destroy those objects on the
target outside the guard, in a bucket the source no longer lists, and in a `--restore`, and never copy them (the destruction
is a dry run that only counts until `--apply-tombstones` or `OBJECT_COPY_TOMBSTONES_APPLY=1`, and a run destroys at most
`--max-deletions` objects, default 100, refusing a larger plan whole). The list is
refreshed by whoever runs the export (nothing schedules it), and covers only objects the eraser destroyed after migration
1560 (`docs/runbooks/object-destruction-copies.md`); without the file the three limits stand. The copy target must be `https://`
(the copy carries PHI between hosts; `OBJECT_COPY_ALLOW_PLAINTEXT_TARGET=1` overrides). A failed run posts `object_copy.failed` to `OPS_ALERT_WEBHOOK_URL`, and the
container turns unhealthy when no run has been clean for three intervals. **Not enabled in production**: the replica
host needs a BAA (CW-BA-01), disk encryption on both hosts (CW-AC-05) and a D12 shred that reaches the copy (CW-DS-01)
first (`deploy/production/README.md`, "Object store: second copy"). Know the access-log limits too (CW-AU-01): ingest of
the object-store access log is best-effort, any successful GET on a document's key within 15 minutes of a signed-URL
issue is attributed to that issue (the copy's and the backup sidecar's own reads included, so they can falsely appear as a
signed-URL download; the sidecar's are live in production per the owner), and no live test drives the chain end to end.

**TODAY: the off-site mirror's exposure (§4.8; enabled in production per the owner).** A D12 shred or DEK destruction
does not reach the off-site mirror. Its objects are SSE-C encrypted under one platform backup key, not the tenant's DEK,
so destroying a DEK does not make them unreadable. Erased objects stay there because nothing deletes them: the sidecar
never uses `--remove`, the backup key cannot delete under `objects/`, and the lifecycle expires only noncurrent versions
and delete markers; the COMPLIANCE lock then blocks even the bucket owner until it expires. Nothing in the repo purges an
erased object after the lock lapses; only a manual owner action could, and no procedure exists. Only the mirror is
encrypted by default: the objects on the primary and on the second copy are plaintext until the operator completes the
server-side-encryption cutover (CW-AC-05, `docs/runbooks/object-store-sse-cutover.md`; the code is built and off until
then). After it they are encrypted by the store under one key-encryption key, not the tenant's DEK (§4.6).

**TARGET: store-side replication** (active-active site replication between a primary and a backup store, managed with
`mc replicate`, with a daily replication-status check). Not available in the repo today: SeaweedFS runs as one node,
the repo carries no replication configuration for it, and the repo has no production `mc` alias or equivalent
operator command for the primary.

#### 4.2.3 Off-Site Copy (TODAY: §4.8; the tiered schedule is TARGET)

TARGET: an off-site target (initially TBD per ADR-002) receives a daily incremental copy of `claims/` and
`cost-reports/` (compliance-critical, low volume), a weekly full copy of `documents/` and a monthly full copy of
`platform/`.

TODAY (§4.8.2-§4.8.3; enabled in production per the owner): every coordinated snapshot (default 15 minutes after the previous one ends)
mirrors every bucket to an off-site S3-compatible bucket with Object Lock in COMPLIANCE mode (default retention at least
100 days), SSE-C encrypted, and records a sha256 manifest. There is no per-prefix schedule. The repo names no off-site
vendor and holds no BAA record for it: the bucket holds both streams (this object mirror and the pgBackRest repo2, the
whole database, client-side encrypted), so a BAA must cover the bucket for both; no gate checks that it does.

### 4.3 Valkey Backups

Valkey is **not the system of record** — all critical data is in PostgreSQL. Valkey holds:

- Sessions (loss → re-login required for active users)
- Cache (loss → cold-start performance impact)
- BullMQ queues (loss → jobs may be re-executed; idempotency required)
- Socket.IO adapter pub/sub (ephemeral by design)

Backup strategy:

```ini
# valkey.conf
appendonly yes
appendfsync everysec
dir /var/lib/valkey
save 900 1
save 300 10
save 60 10000
```

- AOF persistence with `everysec` (worst case 1 sec data loss on crash)
- Snapshot every 15 min copied to backup VM
- AOF rewrite daily during low-traffic window

**Recovery from Valkey loss:** Restore from latest snapshot. Active users force re-login. In-flight BullMQ jobs may re-execute (consumers must be idempotent — verified in Module 1 test suite).

### 4.4 Application State

| Asset                    | Storage                                               | Backup                                                                       |
| ------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| Container images         | GHCR (GitHub Container Registry)                      | GHCR retains by tag; we also pull-and-archive monthly snapshots to backup VM |
| Source code              | GitHub (primary) + weekly mirror to chartwarden-backup-01 | Git is itself a distributed backup; mirror provides off-platform redundancy  |
| Build artifacts          | GitHub Actions cache + GHCR                           | Re-buildable from source; not separately backed up                           |
| Secrets (SOPS-encrypted) | In Git (encrypted)                                    | Inherits Git backup; age keys held offline in two locations                  |
| Configurations           | In Git + on each VM                                   | Configs are immutable per deploy; backups via Proxmox VM snapshots           |

### 4.5 Proxmox VM Backups

Weekly full VM backups to chartwarden-backup-01 via Proxmox Backup Server (PBS):

| VM                          | Backup frequency                              | Retention                                      |
| --------------------------- | --------------------------------------------- | ---------------------------------------------- |
| All app/worker VMs          | Weekly                                        | 4 weeks                                        |
| Database VMs (db-01, db-02) | Daily VM snapshot (in addition to pgBackRest) | 7 daily, 4 weekly                              |
| Object-store VM (storage-01) | Weekly                                       | 4 weeks (data is bucket-replicated separately) |
| Backup VM (backup-01)       | Snapshot mirrored to off-site monthly         | 3 months                                       |
| Edge, Obs VMs               | Weekly                                        | 4 weeks                                        |

**VM-level backups exist for fast bare-metal recovery; PostgreSQL pgBackRest and the object store's replication are the authoritative data backups (TARGET; TODAY the only object archive the repo builds is the off-site Object-Locked mirror of §4.8, enabled in production per the owner).**

### 4.6 Backup Encryption

All backups are encrypted at rest:

- pgBackRest: AES-256-CBC with stanza-specific keys
- Object-store replication and second copy: TLS in transit (the copy job refuses a plain `http://` target unless `OBJECT_COPY_ALLOW_PLAINTEXT_TARGET=1`). Objects at rest: SSE-S3 (AES256) with a locally-managed key-encryption key (`SEAWEEDFS_SSE_KEK`; RustFS's local KMS on the copy) is BUILT and OFF until the operator completes `docs/runbooks/object-store-sse-cutover.md`; TARGET a KMS-managed key per tenant. TODAY the objects on the primary and on the RustFS copy are plaintext at rest and rely on host disk encryption, which no gate checks (compliance/controls.yaml CW-AC-05, partial); only the off-site mirror is encrypted (SSE-C under one platform key, §4.8.4), and it is enabled in production per the owner (§4.8.7 are the operator steps). A host that went through the SeaweedFS cutover and has not removed the retired `<prefix>_minio-data` volume also holds a plaintext copy of every document outside the backups, with no recorded removal deadline (the owner decides; `preflight.sh` warns on every deploy; `deploy/production/README.md`, "Object store: removing the retired MinIO data")
- Proxmox PBS: native encryption with site key
- Off-site: TARGET a separate key not held on production hosts. TODAY the keys are held on the host as Docker secret files under `./secrets/`: the pgBackRest passphrases are mounted into the backup sidecar and the postgres (WAL archiving) container, and the SSE-C key into the sidecar only (§4.8.4, §4.8.5)

**Key management:**

- Three keys per encryption boundary (primary, backup, off-site) so compromise of one doesn't compromise all backups
- Keys held in SOPS-encrypted form in Git plus offline in a sealed envelope in fire safe
- Annual key rotation; old keys retained for re-decryption of older backups (per data retention matrix Architecture §24.5)
- Key destruction follows destruction certification workflow (Architecture §24.2)

### 4.7 Backup Restoration Smoke Tests

Each backup type has a verification procedure run on schedule:

| Backup type          | Test frequency               | What's verified                                                           |
| -------------------- | ---------------------------- | ------------------------------------------------------------------------- |
| pgBackRest backup    | Daily (automated)            | Backup integrity, retention policy applied, repo healthy                  |
| pgBackRest restore   | Monthly (manual + automated) | Full restore to sandbox VM; checksum compare; smoke queries run           |
| Object-store second copy | Continuous, once enabled (not enabled in production today) | TARGET: replication lag < 1 min; object count matches. TODAY: the copy is hourly by default; each failed run posts `object_copy.failed`, and the `object-copy` container turns unhealthy after three intervals with no clean run |
| Object restore       | Monthly                      | TARGET: random sample of 100 objects pulled from backup; bit-identical to primary. TODAY: `restore.sh` + `bun run backup:verify-restore` check that every live row's object is present, retrievable through the app's S3 adapter, with sha256 equal to the snapshot and to the row (§4.8.6) |
| Proxmox VM backup    | Monthly                      | Random VM restored to alternate Proxmox node; boots cleanly               |
| Off-site restore     | Quarterly                    | Full PG restore from off-site repo to sandbox; full procedure timed       |
| Secret decryption    | Quarterly                    | Verify off-site age keys still decrypt SOPS-encrypted secrets             |

### 4.8 Implemented Backup for the Single-Host Stack (#857)

§4.1-§4.7 describe the multi-VM target. What the repository actually ships for the Docker Compose host in
`deploy/production/` is below. It reuses this section's choices (pgBackRest, AES-256 repository encryption, an
off-site S3-compatible target) and drops what has no host to run on (repo2 backup VM, PBS, store-side object replication).

#### 4.8.1 Components

| Piece | File | Role |
| --- | --- | --- |
| Backup image | `deploy/production/backup/Dockerfile` | Wolfi base = the published, signed `ghcr.io/engrace-hospice/chartwarden-postgres` digest (`POSTGRES_IMAGE`, the digest compose.yml pins) + pgBackRest 2.60.0 compiled from source (tag `release/2.60.0`, commit asserted) + `mc` compiled from source (minio/mc commit asserted, patched Go dependencies) |
| Overlay | `deploy/production/compose.backup.yml` | `postgres` with `archive_mode=on`; the `backup` sidecar (`cw-backup.sh schedule`); an `object-store-provision` overlay that adds the read-only backup reader to SeaweedFS's identities (reader-policy.json) |
| Job | `deploy/production/backup/cw-backup.sh` | `snapshot`, `schedule`, `healthcheck`, `marker`, `restore-db`, `restore-objects` |
| Restore | `deploy/production/backup/restore.sh` | restores a snapshot into NEW containers on a NEW network, ports on 127.0.0.1, `archive_mode=off` |
| Verifier | `scripts/backup/verify-restore.ts` (`bun run backup:verify-restore`) | the §8.2 checks, including the restored-schema RLS smoke |
| Drill | `scripts/backup/coordinated-drill.ts` (`bun run backup:coordinated-drill`) | backup -> destroy -> restore -> verify on private containers; writes `audit/restore-drill/<date>-coordinated-backup-drill.{md,json}` |

**Why pgBackRest (not WAL-G, not `pg_dump`).** This document already specifies it (§4.1); it gives client-side
AES-256 repository encryption, page checksums verified on backup, full/differential/incremental sets with retention
and WAL expiry handled together, multi-repository archiving (local fast-restore copy + off-site copy from one
`archive_command`), `check` (proves WAL reaches every repository), and native `--type=lsn|time` recovery. A logical
`pg_dump` loop has no PITR, carries no roles, and its restore time grows with every index.

#### 4.8.2 What a snapshot is

`cw-backup.sh snapshot` (`BACKUP_SNAPSHOT_INTERVAL_S` after the previous snapshot ends, default 15 min; plus a daily base backup):

1. optional pgBackRest base backup to repo1 (local volume) and repo2 (off-site S3, path `/pgbackrest`);
2. capture `pg_current_wal_lsn()`, the schema fingerprint (`backup/schema-fingerprint.sql`) and the migrations ledger
   in one read-only transaction;
3. `pgbackrest check`: forces a WAL switch and waits until the segment holding that LSN is in every repository;
4. list every object in the object store (sha256 + content type per object, cached across runs by bucket/key/etag/size);
5. `mc mirror` each bucket to `objects/<bucket>/` off-site (never `--remove`: the off-site copy is the history),
   SSE-C encrypted, then confirm every listed object is there with the same size;
6. upload `snapshots/<id>/manifest.ndjson.gz`, then `snapshots/<id>/marker.json` LAST (the commit point).

**Coordination rule.** The app writes an object before it commits the row that references it, and the listing starts
after the LSN is captured, so every row committed at or before the marker's LSN has its object in that snapshot's
manifest. Restoring the database to exactly that LSN and the store to exactly that manifest gives a consistent pair;
objects newer than the LSN are harmless orphans. Known edge: an object destroyed (D12 shred) in the seconds between the
LSN capture and the listing is absent from the manifest while its row is not yet marked destroyed; the verifier
reports it as `not-in-snapshot`.

#### 4.8.3 Schedule, retention, RPO/RTO targets

| Item | Default | Variable |
| --- | --- | --- |
| WAL archiving | continuous, `archive_timeout=60` | compose.backup.yml |
| Coordinated snapshot | 15 min after the previous one ends | `BACKUP_SNAPSHOT_INTERVAL_S` |
| Base backup | daily from `BACKUP_DB_BACKUP_HOUR_UTC` (2), full on `BACKUP_FULL_BACKUP_WEEKDAY` (7 = Sunday), else differential | |
| Local repo retention | 2 full sets (+ their WAL) | `BACKUP_PG_RETENTION_FULL_LOCAL` |
| Off-site repo retention | 13 full sets, about 90 days | `BACKUP_PG_RETENTION_FULL_OFFSITE` |
| Off-site Object Lock | default retention COMPLIANCE, >= 100 days (covers the 13-week pgBackRest window); every snapshot refuses a shorter or non-COMPLIANCE default and records the mode in its marker | `BACKUP_OFFSITE_MIN_LOCK_DAYS` |
| Off-site lifecycle | noncurrent versions and delete markers expire after 120 days (must be longer than the lock; operator-set, unchecked, and the check has no upper bound: `cw-backup.sh` checks COMPLIANCE mode and a minimum only); incomplete multipart uploads aborted after 7 days | target configuration |
| Stale alert | no successful snapshot for 45 min | `BACKUP_MAX_AGE_S` |
| WAL health alert | `archive_command` failing, or `pg_wal` above 8 GiB, checked every snapshot tick | `BACKUP_PG_WAL_ALERT_BYTES` |

Targets (§3): coordinated RPO = the snapshot interval (15 min by default) plus up to two snapshot run times (the loop sleeps the
interval after each snapshot ends; a snapshot lists its objects at the start and writes its marker at the end), so it
exceeds the 15 min Tier 2 target at the default interval; database-only RPO = last archived WAL
segment (about 60 s, inside the Tier 1 5 min target) via a manual `--type=time` restore; RTO target 1 h (Tier 1).
Measured so far only at synthetic scale (`audit/restore-drill/2026-10-27-coordinated-backup-drill.md`: 7.0 s restore of 6 objects and 50k rows).
Per the owner the sidecar runs in production, so this cadence is live: the object mirror runs inside every snapshot, so
the object RPO is the snapshot interval plus up to two snapshot run times (the hourly interval of the second copy,
`OBJECT_COPY_INTERVAL_S`, does not apply). The repo holds no evidence of it, and production figures still come from the
first witnessed drill.

#### 4.8.4 Configuration: environment (`.env.production`) and secret files (`./secrets/`)

Secrets are Docker secrets: files in `<deploy dir>/secrets/` (mode 0400, owner uid 999 = the image's `postgres`),
mounted at `/run/secrets/` and read through `<NAME>_FILE`; `cw-backup.sh` reads them into shell variables only. Only
key ids and settings are environment variables. (`<NAME>` env values still work, for restores run by hand.)

| Setting | Where | Meaning |
| --- | --- | --- |
| `BACKUP_OFFSITE_S3_ENDPOINT` | env | `https://host[:port]` of the off-site S3-compatible target (`http://` is refused) |
| `BACKUP_OFFSITE_S3_BUCKET`, `BACKUP_OFFSITE_S3_REGION` | env | the bucket: Object Lock in **COMPLIANCE** mode + versioning, set at creation |
| `BACKUP_OFFSITE_WAL_ACCESS_KEY` + `secrets/backup_offsite_wal_secret_key` | env + file | the WAL key, the ONLY off-site key inside the `postgres` container (policy `backup/offsite-policies/wal-archive.json`) |
| `BACKUP_OFFSITE_S3_ACCESS_KEY` + `secrets/backup_offsite_secret_key` | env + file | the backup key, sidecar only (policy `backup/offsite-policies/backup.json`) |
| `BACKUP_OFFSITE_S3_URI_STYLE` | env | `path` (default) or `host` |
| `secrets/backup_pg_local_cipher_pass`, `secrets/backup_pg_offsite_cipher_pass` | file | pgBackRest repo1 / repo2 AES-256 passphrases, >= 32 chars, different |
| `secrets/backup_object_sse_c_key` | file | base64 of 32 random bytes: the SSE-C key for every off-site object, manifest and marker (sidecar only) |
| `BACKUP_SOURCE_OBJECT_STORE_ACCESS_KEY` + `BACKUP_SOURCE_OBJECT_STORE_SECRET_KEY` (a Docker secret file, `./secrets/backup_source_object_store_secret_key`, given as `..._SECRET_KEY_FILE`; `deploy.sh` copies the old file and variable to the new names once) | env + file | the read-only object-store reader `object-store-provision` renders into SeaweedFS's s3.json (with the overlay). Formerly `BACKUP_SOURCE_MINIO_*` and `secrets/backup_source_minio_secret_key`; the restore-side variables were `RESTORE_MINIO_*` and are now `RESTORE_OBJECT_STORE_*` |
| `OPS_ALERT_WEBHOOK_URL` | env | **mandatory, https only** (the sidecar refuses to start without it; curl `--proto =https`): POSTs `backup.snapshot_failed` / `backup.snapshot_timeout` / `backup.stale` / `backup.wal_archive_failing` / `backup.pg_wal_large` |
| `BACKUP_OFFSITE_MIN_LOCK_DAYS`, `BACKUP_PG_WAL_ALERT_BYTES` | env | 100 days / 8 GiB defaults (above) |
| `BACKUP_HEARTBEAT_URL` | env | optional dead-man's switch pinged after each successful snapshot (alerts when the host itself is gone) |

#### 4.8.5 Key management

The three backup secrets (`BACKUP_PG_LOCAL_CIPHER_PASS`, `BACKUP_PG_OFFSITE_CIPHER_PASS`, `BACKUP_OBJECT_SSE_C_KEY`)
are held on the host as Docker secret files under `./secrets/` (the backup must encrypt) and ALSO escrowed offline (password manager plus a
sealed copy, §4.6). Losing them loses every backup. The off-site provider never holds the two pgBackRest passphrases
(client-side encryption); the SSE-C key is sent over TLS with every request, and an S3-compatible provider is specified to discard it (the repo
names no vendor and cannot verify this), but its servers see it and the plaintext transiently. Restores additionally need `MESSAGING_ENCRYPTION_KEY` and `M34_TENANT_KEK` from the same
escrow, or restored message bodies cannot be decrypted. Once the object-store encryption cutover is done (CW-AC-05,
`docs/runbooks/object-store-sse-cutover.md`) a restored SeaweedFS also needs `SEAWEEDFS_SSE_KEK` from that escrow, or the
objects it restores are unreadable; `restore.sh` and the coordinated drill restore into a scratch store that does not use it
today, so a drill proves the object bytes and not the key. Rotation: a new pgBackRest passphrase needs a new stanza (old
backups stay readable with the old passphrase until they expire); a new SSE-C key applies to new copies only, so keep
the old key until its last object expires.

**Three off-site keys, least privilege.** A leaked key must not be able to remove history:

| Key | Holder | Can | Cannot |
| --- | --- | --- | --- |
| WAL (`offsite-policies/wal-archive.json`) | `postgres` container (`archive_command`) | list/get/put under `pgbackrest/archive/`, including OVERWRITING an existing key there (residual risk, below) | delete anything, write outside `pgbackrest/archive/` |
| backup (`offsite-policies/backup.json`) | `backup` sidecar | put, get, list; delete CURRENT versions under `pgbackrest/backup/` and `pgbackrest/archive/` only (pgBackRest expire; on a versioned bucket a delete only adds a marker) | delete under `objects/` or `snapshots/`, delete a version, change retention, bypass the lock, change bucket policy |
| restore (`offsite-policies/restore.json`) | `restore.sh` (operator) | list and read, including old versions | write or delete |

COMPLIANCE-mode Object Lock is what makes this hold: no key, not even the provider account root, can delete a locked
version before its retention ends, so pgBackRest's `expire` and a stolen backup key only ever add delete markers; the
data versions age out through a lifecycle rule after the lock. Restoring from before a delete marker uses
pgBackRest's `--repo-target-time` (versioned S3 repositories). The WAL key still holds the off-site cipher passphrase
(pgBackRest encrypts WAL client-side), so it can read WAL it is allowed to fetch; it cannot read base backups.
`backup:coordinated-drill` proves each "cannot" against the real policy files.

**Retention arithmetic.** The default retention N must be at least the pgBackRest retention window (13 weekly fulls =
91 days, so N = 100), and the lifecycle rule that expires noncurrent versions and delete markers must be LONGER than N
(120 days), or the lifecycle would try to remove versions the lock still protects. Storage cost: every version written
in the last 120 days.

**Residual risk: WAL overwrite.** S3 `PutObject` cannot be limited to new keys unless the client sends conditional
writes (`If-None-Match`), which pgBackRest does not; a bucket-policy deny on writes without it would stop archiving.
So the WAL key can overwrite `archive.info` or an archived segment. Mitigations: the COMPLIANCE lock keeps every prior
version (the drill overwrites a probe key and checks the first version is retained), pgBackRest checksums every
segment (a substituted segment fails `archive-get` / `verify`), and a restore can read the repository as of a time
before the tampering with `RESTORE_REPO_TARGET_TIME` (`--repo-target-time`).

**Removing delete markers (owner/root only).** A compromised backup key can hide current pgBackRest files behind
delete markers; it cannot destroy them. Recovery: (1) restore with `RESTORE_REPO_TARGET_TIME=<before the incident>`
(no change to the bucket needed); or (2) with the bucket OWNER credentials, list markers
(`mc ls --versions --recursive <alias>/<bucket>/pgbackrest/`) and delete each marker by its version id
(`mc rm --version-id <marker-id> <alias>/<bucket>/<key>`); deleting a marker is allowed under COMPLIANCE because the
marker holds no data. Rotate the backup key first. Record the action in the incident log.

**Leaked-key response.** Rehearsed by scenario 2 of `docs/runbooks/incident-response-drill-scenarios.md`. A leaked
*encryption* key (a pgBackRest passphrase or the SSE-C key) opens nothing by itself: it matters only together with the ciphertext
(the off-site bucket, or the `pgbackrest-repo` volume on the host), so the first question is which access went with it. A leaked
*access* key (WAL, backup or restore) gives the ciphertext to whoever also has the passphrase. A folder of escrowed restore files
(§4.8.6) holds both, and the application keys a restore also needs (`MESSAGING_ENCRYPTION_KEY`, `M34_TENANT_KEK`) are escrowed
alongside it, so an escrow folder may hold those too: read what it actually holds before deciding what leaked.

1. **Do not copy the value anywhere**, the incident channel included. Preserve the access history of wherever it leaked
   (share log, repository traffic) before cleaning up; declare the incident (§2.3) and decide the severity in writing.
2. **Cut access first.** Revoke the leaked off-site S3 key at the provider, or if only an encryption key leaked, the restore, WAL
   and backup keys as a precaution (90-day cadence, OPS §8.1), and issue the responders a replacement restore key. The COMPLIANCE
   lock means a stolen key only ever adds delete markers (above); it cannot destroy history. **Revoking the WAL or backup key
   stops archiving and snapshots until the replacement is in place**: a failing `archive_command` keeps WAL in `pg_wal` until the
   disk fills. Stage the new key in the container's secret file and recreate the containers, then revoke the old one; or accept the
   outage and watch `backup.wal_archive_failing`, `backup.pg_wal_large` and `backup.stale` (§4.8.4) until archiving resumes.
3. **Escrow before retiring.** Put the new key material into the offline escrow and confirm it is readable **before** anything
   old is dropped; losing the escrow loses every backup.
4. **Rotate by class.** A new pgBackRest passphrase needs a **new stanza** (OPS §8.3.1); keep the old passphrase and stanza until
   their last backup expires. On the single-host stack the sidecar reads the stanza from `BACKUP_PG_STANZA` (default
   `chartwarden`), but the postgres container's `archive_command` in `deploy/production/compose.backup.yml` names the stanza
   **literally**, so a passphrase rotation changes both and is not a variable change alone; it is not a rehearsed path. A new
   SSE-C key applies to new copies only. `M34_TENANT_KEK` rotates per OPS §8.3.3. `MESSAGING_ENCRYPTION_KEY`,
   `TWO_FACTOR_ENCRYPTION_KEY` and `M24_CREDENTIAL_ENCRYPTION_KEY` do **not** rotate today (OPS §8.3.3): their compromise is a
   re-encryption project.
5. **Rotation is not retroactive, and the window is long.** Backups written before the rotation stay encrypted under the leaked
   keys. Read the live Object Lock and lifecycle configuration at declaration (the 120-day lifecycle is operator-set and
   unchecked, §4.8.3) and then state the window per stream: the **pgBackRest history** (the whole database) lasts about 91 days
   of retention plus up to 120 days as a noncurrent version, **about 7 months** from creation (§14A.1), and the local repository
   keeps 2 full sets on the host; the **object mirror** (`objects/`, `snapshots/`) has **no expiry** (§4.2.2: nothing deletes
   under `objects/`, and the lifecycle expires only noncurrent versions), so every mirrored document stays readable under the
   leaked SSE-C key until someone purges it. The COMPLIANCE lock blocks even the bucket owner and the provider's root account for
   its first 100 days or more; after that only a manual owner action (no procedure exists) removes anything. A re-copy under a new
   SSE-C key writes a new version, and the old one stays. The control that matters for the window is access to the bucket.
6. **Breach question.** Encryption is a safe harbor only while its key is uncompromised (§9.3). If bucket access by an
   unauthorized person cannot be ruled out (provider access logs may be shorter than the exposure), a low probability of
   compromise cannot be shown and the covered-entity notices are drafted per §9.3.
7. **Prove restore with the new keys** (§4.8.6: isolated `restore.sh` plus `bun run backup:verify-restore`, never onto the running
   stack) and record it under `audit/restore-drill/`; confirm archiving and the snapshot job are healthy (`archive_command` not failing, `pg_wal` not growing, `backup.stale` alerts after
   45 minutes without a snapshot) at T+1 hour and T+1 day; update the secret inventory (OPS §8.1) and the incident log.

**Accepted, documented risks.** The SSE-C key is on `mc`'s command line inside the backup container (`mc` has no env
or file form for it); the WAL key's container holds the same off-site cipher passphrase as the sidecar (pgBackRest
needs it to encrypt WAL; it gives no access to base backups without the backup or restore key); the alert webhook URL
is on `curl`'s command line inside the container. All three are visible only to a process already inside that
container, never in logs or `docker inspect`.

#### 4.8.6 Restore procedure (isolated; never onto the running stack)

```bash
cd /opt/chartwarden
docker compose --env-file .env.production -f compose.yml -f compose.backup.yml pull postgres backup # signed CHARTWARDEN_BACKUP_IMAGE digest
# restore.env: endpoint/bucket + the READ-ONLY restore key id + *_FILE paths; restore-secrets/: escrowed key files
BACKUP_ENV_FILE=/root/restore.env BACKUP_SECRETS_DIR=/root/restore-secrets ./backup/restore.sh latest   # reads CHARTWARDEN_BACKUP_IMAGE from .env.production
docker run --rm --network host --env-file ./restore-<id>/restore.env -v "$PWD/restore-<id>:$PWD/restore-<id>:ro" \
  "$CHARTWARDEN_IMAGE" bun run scripts/backup/verify-restore.ts                   # exit 0 = every check passed
./backup/restore.sh destroy <id>
```

The restore uses the image named by `CHARTWARDEN_BACKUP_IMAGE` (or `BACKUP_IMAGE`), the signed, digest-pinned image published
by `.github/workflows/backup-image.yml` (#993): a fresh host can pull it from GHCR without a build from cgr.dev, github.com
or the Go proxies. `deploy.sh` and the operator verify its signature; `restore.sh` does not. The stack's other images (Docker
Hub) and `restore.sh`'s object-store stand-in (cgr.dev) are separate dependencies this does not remove. Until a DR host has
pulled the image once, the owner is to keep a `docker save` tarball of it in the DR kit with its image ID and SHA-256
(procedure and the `BACKUP_IMAGE` override in `deploy/production/README.md`, "Backups and restore"). None exists yet, the
kit's location and holder are not recorded, and loading it on a second host is not rehearsed.

The verifier checks: promotion at the marker LSN with `archive_mode=off`; migrations ledger equals the marker and has
no unknown or drifted file; schema fingerprint equals the marker; as the real NOBYPASSRLS `chartwarden_app` login,
over every tenant table, no tenant context reads nothing and tenant A reads none of tenant B's rows (and the reverse);
every live row that references an object (registry in `scripts/lib/backup/object-refs.ts`, a ratchet over every
column that looks like one) has it, retrievable through the app's own S3 adapter, sha256 equal to the snapshot and to
the row; destruction records (`object_destruction_tombstone`, whose rows name objects already destroyed) require no object,
and the coordinated drill checks that they restore with the same row count and keys as the source
(`restore.sh`'s own verifier has no source to compare against); M4 audit seals link and every sealed month recomputes. `restore.sh` writes the restored objects into a throwaway MinIO container (drill stand-in, today: it reads the snapshot
from the off-site mirror and never touches the production SeaweedFS). For a real recovery (not a drill) the
database side is to point a fresh stack at the restored volume and then re-take a full backup. Loading the
restored objects into a new production SeaweedFS is not a tested procedure: `scripts/object-store-copy.ts --restore`
loads the RustFS second copy (§6.3), and `cw-backup.sh restore-objects <snapshot>` is the candidate loader for the
off-site mirror (it uploads the snapshot's manifest entries, checks each sha256 and keeps it with `--checksum SHA256`,
into whatever `RESTORE_OBJECT_STORE_URL` names), but it has only been run against the MinIO drill stand-in, never a
SeaweedFS primary.
A snapshot taken on the Debian image (before the Wolfi switch, glibc 2.36) carries text indexes in that glibc's order:
after restoring one onto the current image, run `cw-refresh-collation` (deploy/production/README.md, "Postgres image")
before anything reads the restored database.

#### 4.8.7 What is operational, not code (tracked in the #857 follow-up issue)

Per the owner, steps 1-2 are done in production (the sidecar runs and the off-site mirror is enabled); the repo holds no
evidence of them. Step 0 (the CW-AU-01 acceptance), step 3 (the first witnessed restore) and step 4 (the recurring drill
cadence) are not recorded as done. All of them remain the procedure for a new host.

0. Before enabling the backup or the second copy, accept the access-log false-attribution limit (CW-AU-01): the sidecar's
   and the copy's reads of a document key within 15 minutes of a signed-URL issue are recorded as that signed-URL
   download in `document_access_log`, ingest is best-effort, and no live test drives the chain end to end. The sidecar's
   reads add that noise to the audit trail in production today; they do not remove it.
1. Provision the off-site bucket: Object Lock + versioning at creation, default retention COMPLIANCE >= 100 days,
   lifecycle: noncurrent versions and delete markers after 120 days, incomplete multipart uploads after 7 days. Create
   its three scoped keys (§4.8.5); generate and escrow the encryption keys; write `./secrets/`; set the mandatory
   https `OPS_ALERT_WEBHOOK_URL`. Mirror the backup image's build-stage base digest into a registry you control (the Postgres base is already ours on GHCR); a rebuild also fetches the pgBackRest and minio/mc sources from GitHub and mc's Go modules from proxy.golang.org (`backup/mc/go.sum` pins them).
2. Set the §4.8.4 variables, build the image, run `object-store-provision` with the overlay, recreate `seaweedfs`, `up -d postgres backup`.
3. First witnessed restore of production data with `restore.sh` + the verifier; record it under `audit/restore-drill/`.
4. Recurring cadence: monthly isolated restore + verify (§8.2), quarterly full off-site restore timed against the RTO
   target, and `bun run backup:coordinated-drill` on every change to `deploy/production/backup/`. The repository carries the
   alarm for a missed one (CW-CP-01): `bun run backup:drill-overdue` runs weekly (`.github/workflows/restore-drill.yml`) and
   fails, posting `backup.restore_drill_overdue`, when `audit/restore-drill/` has no witnessed production record from the last
   35 days (§8.2). The drills themselves are still run by a person.
5. The database standby (§5.1.1): certificates, the standby host and `.env`, the overlay enabled in a maintenance window,
   and the first failover rehearsal (§8.3). `deploy/production/README.md`, "Database standby", is the order.

---

## 5. Replication Architecture

### 5.1 PostgreSQL Streaming Replication

Primary (chartwarden-db-01) → Replica (chartwarden-db-02):

```conf
# chartwarden-db-01 postgresql.conf
wal_level = replica
max_wal_senders = 5
max_replication_slots = 5
wal_keep_size = 1GB
synchronous_standby_names = ''  # async replication; sync optional with performance trade

# chartwarden-db-01 pg_hba.conf
host replication wardenx_replicator 10.10.30.12/32 scram-sha-256

# chartwarden-db-02 (standby)
primary_conninfo = 'host=chartwarden-db-01 port=5432 user=wardenx_replicator password=<sealed> application_name=db-02'
primary_slot_name = 'standby_db_02'
restore_command = 'pgbackrest --stanza=chartwarden archive-get %f %p'
```

**Asynchronous replication trade-off:** Allows replica to lag slightly (<1 sec typical, <30 sec worst case during heavy write spikes) without slowing the primary. Acceptable for hospice EHR — losing 30 sec of writes in a failover is a known cost.

**Monitoring:**

- Prometheus alerts: replication lag > 60 sec (SEV-3), > 5 min (SEV-2), > 30 min (SEV-1 — replication broken)
- Replication slot age monitored — slots not consumed will fill WAL and crash primary if left unattended

#### 5.1.1 Built for the single-host stack (CW-CP-01): configuration, not a running standby

The block above is the multi-VM target. For the Docker Compose host the repository ships the standby as configuration;
**nothing in it starts a standby on a real host, and none exists**. Provisioning the standby host, the certificates and the
firewall rule is the operator order in `deploy/production/README.md` ("Database standby").

| Piece | File | Role |
| --- | --- | --- |
| Primary overlay | `deploy/production/compose.replication.yml` | stacked after `compose.backup.yml`: TLS 1.3, `max_wal_senders=4`, `max_replication_slots=2`, `wal_keep_size=1GB`, a bounded slot (`max_slot_wal_keep_size=4GB`, below the 8 GiB `pg_wal` alert of §4.8.3), `log_replication_commands=on`, 5432 published on one named address (**which publishes the whole listener: every role's password login, not only replication; see below**). Restates the archiving flags, because an overlay `command` replaces |
| Provisioning | `deploy/production/db-replication/provision-primary.sh` | idempotent: role `cw_replicator` (REPLICATION, no password, no other attribute, connection limit 2, converged on every run), slot `cw_standby`, and a managed block at the TOP of `pg_hba.conf` (`hostssl replication cw_replicator <the standby /32> cert`, then `reject` for plain-text or any-other-address replication and for any normal or logical login by the role); `pg_reload_conf()`, then a check that the new file parses and lists the rule (on failure the previous file is put back; an unbalanced marker is refused). The check proves the file, not that the postmaster finished reloading: the drill proves the behaviour |
| Certificates | `deploy/production/db-replication/make-certs.sh` | CA, primary server certificate, standby client certificate (CN = the role). The CA key stays offline: it is written outside the directory whose files go to the hosts (`<out-dir>.ca/`) |
| Standby | `deploy/production/db-replication/compose.standby.yml`, `standby-bootstrap.sh` | its own compose project: `pgbackrest --type=standby` restore of the latest base backup from the off-site repository (READ-ONLY restore key), then a hot standby on the slot, `archive_mode=off`, no published port, healthy only while its WAL receiver streams |
| Monitor | `deploy/production/db-replication/replication-monitor.sh` | on the primary, every 60 s: `replication.standby_absent`, `replication.lag_high` (replay lag or bytes behind), `replication.slot_missing`, `replication.slot_wal_at_risk`, `replication.slot_lost`, `replication.slot_wal_retained`, `replication.monitor_blind`; severity SEV-3 from 60 s, SEV-2 from 5 min, SEV-1 from 30 min (the ladder above), repeated at most every 15 min per kind; posts to the mandatory https `OPS_ALERT_WEBHOOK_URL` |
| Drill | `scripts/backup/replication-drill.ts` (`bun run backup:replication-drill`) | starts the overlay's and the standby's real commands on private containers (§8.2) |

**The published port is the exposure.** The cert rule guards `cw_replicator` only and is pinned to the standby's address; the
cluster's own `host all all all scram-sha-256` rule still accepts the `postgres` superuser and the application roles from any
source that reaches the port, and before this change there was no host port at all. A host `ufw` does not filter
Docker-published ports (they are forwarded, not input), so the control is the network: a private (VPN) address, or a provider
firewall restricted to the standby, proven by a connection attempt from another host (README, "Database standby", step 2).
There is no certificate revocation list: retiring a client certificate means replacing the CA.

Differences from the target block: no replication password (a client certificate the CA signed for the role, over TLS, from
the standby's address, or no connection); the slot is bounded so a stalled standby cannot fill the primary's disk before it pages; the standby never
archives (after a promotion it would write a new timeline into the production stanza, so §6.1.2 re-enables archiving on
purpose); no PgBouncer, so failover is a decision and a manual cutover (§6.1).

Proven by the drill, on private containers at synthetic scale (`audit/restore-drill/<date>-replication-drill.md`):
replication works only over verified TLS with a client certificate from this CA whose CN is the role (plain text, no
certificate, another CA, a wrong CN and a normal login by the role are each refused) while password logins and the socket
login the sidecar uses are unaffected; provisioning twice changes nothing; the standby restores, streams, receives rows
written before the backup, between backup and standby, and while streaming; the monitor is silent when healthy, pages a
stopped standby and the WAL it makes the primary retain (and does not repeat itself), pages an unreadable primary, and clears
when the standby returns; the standby promotes and takes a write. **Not proven:** the bootstrap from the off-site S3
repository (the drill restores from a local repository; `backup:coordinated-drill` proves the off-site restore with a
different recovery type), the `restore_command` fallback (catching up from the WAL archive is configured and asserted, never
forced), the network path and firewall between two real hosts, certificate renewal, catch-up time and lag at production
size, the production `pg_hba.conf` (the provisioner prepends and assumes nothing, but the operator reads it first), delivery
of the monitor's alerts to a human (the drill asserts its output; the delivery code is a copy of the backup sidecar's, and the
optional `REPLICATION_HEARTBEAT_URL` dead-man's switch is the only thing that notices a dead monitor), and the application
cutover (§6.1).

**The standby host is a new PHI destination.** It holds a full copy of the database, the off-site cipher passphrase and the
read-only off-site key, so before it exists its provider needs a signed BAA and its data volume must be encrypted at rest,
both recorded (the compliance register's CW-BA-01 and CW-AC-05 name the hosts that exist today and do not name it). Reading
it is PHI access by an operator with no application audit trail: the standby logs connections and disconnections
(`log_connections`, `log_disconnections`) and the provisioner writes its changes to the primary's server log, and an operator
read needs a ticket (the runbook, §5.7).

### 5.2 Object Store Replication

**TARGET:** bucket-level active-active replication between the primary object store (chartwarden-storage-01) and a backup store (chartwarden-backup-01) using the store's built-in async replication:

- **RPO from store replication:** typically < 30 sec; worst-case minutes during heavy upload
- **Recovery path:** if the primary is down, applications can be reconfigured to read from the backup (write-through behavior validated in DR drill)

**TODAY: not available in the repo.** Production's primary is a single-node SeaweedFS with no in-store replication, and
nothing in the repo reconfigures the application to read from a second store or validates write-through behaviour in
a drill. What exists is the one-way second copy of §4.2.2 (RustFS on another host, hourly by default, not enabled in
production), so once it is enabled the RPO for a failover from it is the copy interval (hourly by default), not 30 seconds.
In production the object RPO is the off-site mirror's snapshot interval (default 15 minutes, plus the snapshot's run time).
The recovery path is §6.3.

### 5.3 What Is NOT Replicated

Some state intentionally not replicated to keep complexity bounded:

- **Valkey:** session/cache/queue are ephemeral; rebuilt on recovery
- **Prometheus / Loki / Tempo:** observability data; loss is acceptable
- **MLflow run metadata:** can be rebuilt from training jobs if needed (model artifacts are backed up)

---

## 6. Failover Procedures

### 6.1 PostgreSQL Primary → Replica Promotion

> **TODAY (CW-CP-01).** The procedure below names the multi-VM target's hosts. On the single-host stack the standby, once an
> operator has provisioned one (§5.1.1), is the `standby` service of `db-replication/compose.standby.yml`: step 1 is
> `docker compose exec standby psql -U postgres -c "SELECT pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn()"`, step 3 is
> `SELECT pg_promote()` (rehearsed on private containers by `bun run backup:replication-drill`: it promotes, takes a write and
> holds every row). Steps 5 and 6 are NOT built: api/worker reach `postgres` by service name, so a cutover means bringing the
> application stack up against the promoted standby by hand, and nothing scripts or rehearses that. After a promotion the old
> stanza must not be written to by the new primary until archiving is re-enabled on purpose with a new stanza (§6.1.2). A
> promotion is a decision (RPO: whatever `replication.lag_high` last said, up to the primary's last streamed WAL), never an
> automatic failover.

**Trigger conditions** (any of):

- Primary unresponsive for > 5 min with no recovery sign
- Primary disk failure detected
- Primary VM corrupted beyond easy recovery
- Network partition isolating primary

**Procedure** (target time: 15 minutes from decision to running):

```bash
# Step 1: Verify replica state on chartwarden-db-02
psql -h chartwarden-db-02 -U postgres -c "SELECT pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn();"
# If these differ significantly, replica is behind — consider RPO impact

# Step 2: Halt writes to primary (if reachable)
# Disable pg_hba.conf for chartwarden_app role on primary, OR shut down primary entirely

# Step 3: Promote replica
sudo -u postgres pg_ctl promote -D /var/lib/postgresql/18/main

# Step 4: Verify replica is now primary
psql -h chartwarden-db-02 -U postgres -c "SELECT pg_is_in_recovery();"
# Expect: false

# Step 5: Update application configuration
# Update PgBouncer config or DNS or load balancer to point to new primary
# Method depends on infrastructure setup; see §6.1.1

# Step 6: Restart backend instances (rolling)
for vm in chartwarden-app-01 chartwarden-app-02; do
  ssh $vm "sudo systemctl restart chartwarden-backend"
  sleep 30
  curl -sf https://$vm:3000/ready || echo "FAIL on $vm"
done

# Step 7: Verify writes succeed
# Run smoke test endpoint that creates a test audit event

# Step 8: Re-establish a new replica
# This is the longer-running task; new primary is operational without replica during this window
# See §6.1.2
```

#### 6.1.1 Application Reconfiguration Methods

Three approaches, in order of preference:

**Method A — PgBouncer host swap (preferred):**

- PgBouncer config has both hosts defined; on failover, edit `/etc/pgbouncer/pgbouncer.ini` to swap `host=` value, run `RELOAD` command
- Application unaware; connections pick up on next checkout

**Method B — DNS-based:**

- Internal DNS record `db-primary.chartwarden.internal` updates to point to new primary
- TTL 30 sec; takes up to 30 sec to propagate
- Application connection pool drops stale connections, reconnects to new target

**Method C — Application config reload:**

- Application reads DB host from a config file or environment variable
- Update via Ansible or systemd; rolling restart

#### 6.1.2 Establishing New Replica

After promotion, the old primary (if recoverable) becomes the new replica, OR a fresh replica is built. Procedure:

```bash
# On old primary (or fresh VM):
# 1. Stop PostgreSQL
sudo systemctl stop postgresql

# 2. Wipe data directory
sudo rm -rf /var/lib/postgresql/18/main/*

# 3. Restore from new primary using pgBackRest
sudo -u postgres pgbackrest --stanza=chartwarden --type=standby \
  --recovery-option=primary_conninfo='host=chartwarden-db-02 user=wardenx_replicator' restore

# 4. Start in standby mode
sudo systemctl start postgresql

# 5. Verify replication starts
psql -U postgres -c "SELECT pg_is_in_recovery();"  # Expect: true
psql -U postgres -c "SELECT * FROM pg_stat_wal_receiver;"  # Expect: streaming
```

**Total time for fresh replica:** ~2-4 hours for typical database size (depends on data volume and disk speed). System is operational throughout but without failover redundancy until complete.

### 6.2 Valkey Failure Recovery

**Symptoms:** Connection failures from backend; Socket.IO disconnections; BullMQ jobs stalling.

**Procedure** (target time: 10 minutes):

```bash
# Step 1: Check Valkey health
redis-cli -h chartwarden-data-01 PING
# If no response, escalate to recovery

# Step 2: Inspect Valkey logs
ssh chartwarden-data-01 "tail -200 /var/log/valkey/valkey.log"
# Identify cause: OOM, disk full, configuration error, etc.

# Step 3: If salvageable, fix and restart
# Common: clear oversized AOF, fix config, free disk, restart
sudo systemctl restart valkey

# Step 4: If unsalvageable, fail over to standby (if configured) OR rebuild from snapshot
# Currently: single Valkey instance; rebuild from snapshot on backup VM
scp chartwarden-backup-01:/var/backups/valkey/latest.rdb /var/lib/valkey/dump.rdb
sudo systemctl start valkey

# Step 5: Force all backend instances to reconnect
for vm in chartwarden-app-01 chartwarden-app-02; do
  ssh $vm "sudo systemctl restart chartwarden-backend"
done

# Step 6: Active users will need to re-login (session loss accepted)
# Status page updated with notice
```

**Data loss expectation:** Up to 15 min depending on snapshot age + AOF replay.

**Future improvement (post-Phase 1):** Valkey Sentinel or Redis Cluster for HA. Current setup accepts single Valkey instance risk because Valkey state is ephemeral by design.

### 6.3 Object Store Loss and Recovery

This section used to fail over to a live replica. There is none, and the repo has no procedure that promotes the
second copy to serve production traffic, so that procedure is withdrawn. Recovery is a rebuild from a copy: the second copy, which is not enabled in production, or the off-site mirror, which is enabled in production per the owner and is the live path today (below).

**Symptoms:** Object upload/download failures from backend; document UI shows errors; PDF generation queues backing
up; the api `/ready` reports the object store unreachable; `GET /healthz` on `seaweedfs` fails.

**Procedure for a rebuild from the second copy (not enabled in production, so not available there today; `deploy/production/README.md` "Object store: second copy"; the live path is the off-site mirror, below):**

0. Stop `object-copy` (`docker compose ... stop object-copy`) and keep it stopped until step 2's `--restore` and the
   per-bucket object-count checks have finished. The service is `restart: unless-stopped`, syncs hourly and deletes from
   the target; against a new or partly restored primary it would treat each not-yet-restored object as erased and remove
   it from the copy, which is the only source. The mass-delete guard covers only the extremes: it refuses a bucket when
   its source is empty or when a run would delete more than max(10, 10% of the target count). A bucket that is 90% or more
   restored, or one still missing at most 10 objects, is under that threshold, so the run deletes the remainder from the
   copy.
1. Provision a new SeaweedFS from `deploy/production/compose.yml`: `object-store-provision` renders the identities
   (admin, app, readers) and `seaweedfs` starts as a single node on the same service name, so the applications'
   `OBJECT_STORE_ENDPOINT` (`http://seaweedfs:8333`) does not change. If the host itself is lost, this is the stack
   rebuild of §7.4.
1a. Export the destruction tombstones from the database as it stands after its own restore (§4.1), with the operator's
   connection (`DATABASE_ADMIN_URL`; there is no fallback): `bun run scripts/storage/object-tombstones.ts >
   tombstones.ndjson.tmp && mv tombstones.ndjson.tmp tombstones.ndjson` (`docs/runbooks/object-destruction-copies.md`). The
   file ends with a trailer line holding its record count; the copy tool refuses a file without a matching one, so a failed
   or empty export stops the restore instead of letting it resurrect destroyed documents.
2. Load the copy into the new primary with `scripts/object-store-copy.ts --restore`: `SOURCE_S3_*` = the RustFS
   second copy, `TARGET_S3_*` = the new primary with the SeaweedFS admin key, and `--tombstones <file>` = the export from
   step 1a (`--restore` never deletes, except the objects that list names when `--apply-tombstones` is given, and every
   object is re-put with its SHA-256 and verified on the target; a generic `mc mirror` or `rclone` copy would leave
   uploads unverifiable, so it is not a substitute).
3. Run the `tenant-buckets` backfill (`scripts/backfill-tenant-buckets.ts`, which `deploy.sh` also runs each deploy):
   the copy carries objects, not bucket creation, versioning or expiry rules.
4. Verify: api `/ready` is green, one upload plus download succeeds per tenant (§7.5), and each bucket's object count
   on the new primary matches the copy's. Only then start `object-copy` again.
5. Use the step 1a file for any hand load as well (`object-store-copy.ts --tombstones --apply-tombstones` also destroys a
   listed object a load already put back; without `--apply-tombstones` it only counts them, and one run destroys at most
   100 unless `--max-deletions` is raised). It names every object the M22 eraser finished destroying since migration 1560, as far as the restored
   database knows: a database restored to a point before a destruction does not have its tombstones, so that erasure must be
   re-run like the ones the list never covered (the Phase 2 object-scope destruction of §14A.2, and any erasure completed
   before the table existed). Re-run the D12 erasures the list does not cover. A restore resurrects
   destroyed objects: those erased after the copy's last clean run, those whose deletion the guard held, those in a
   bucket dropped on the primary, and, when the source is the off-site mirror (hand-loaded; not a tested procedure, §4.8.6), everything erased after the snapshot being
   loaded (`restore-objects` uploads only that snapshot's manifest entries). The objects are
   plaintext and `--restore` never deletes, so destroying a DEK does not hide them. Replay every erasure completed
   since the restored set was last in sync.

**Live path today: the off-site mirror (§4.8).** Per the owner the mirror is enabled in production, so a rebuild today
starts from it by a load that is not a tested procedure (§4.8.6): `restore.sh` restores a snapshot only into the isolated drill
stand-in, and `scripts/object-store-copy.ts --restore` takes the second copy as its source. The candidate loader is
`cw-backup.sh restore-objects <snapshot>`, untested against SeaweedFS. Steps 1, 3 and 5 apply unchanged; step 0 applies
only if the second copy is running. In step 4 compare each bucket's count with that bucket's lines in the snapshot's `manifest.ndjson.gz` (their sum is
the marker's `objects.count`, a total over all buckets), never with the mirror's `objects/<bucket>/` tree, which also holds objects erased before the snapshot. Any hand load
must follow the snapshot's manifest and keep each object's SHA-256 (generic copy tools drop it), and step 5 covers
everything erased after the snapshot being loaded.

**Data loss expectation (RPO):** from the off-site mirror (live), everything written after the last completed snapshot:
the snapshot interval (`BACKUP_SNAPSHOT_INTERVAL_S`, default 900 s = 15 minutes unless the production environment file overrides it)
plus up to two snapshot run times (the mirror runs inside every snapshot), which exceeds the 15-minute Tier 2 target
of §3 at the default interval (the production value is not recorded); loading it into a new SeaweedFS is not a tested procedure (§4.8.6). From the second copy (not enabled in production), everything written after the last clean copy
run, that is up to the copy interval (hourly by default; `OBJECT_COPY_INTERVAL_S`). **Time:** no target is set for this
path; it scales with the size of the store.

**Not available in the repo today:** promoting the second copy to serve traffic (and the application reconfiguration
that would require); a live replica and replication-lag check; a measured restore time for step 2. In production the
second copy is not enabled, so step 2 has no source there and recovery is a hand load from the off-site mirror (§4.8).

### 6.4 Backend Instance Loss

**Symptoms:** Health check failures; load balancer routes traffic to remaining instances; one VM unreachable.

**Procedure** (mostly automated; manual intervention < 5 min):

1. Load balancer (Pangolin) detects failure via health check, removes from rotation automatically — no manual action needed for client traffic
2. SEV-3 alert fires to Tech Lead
3. Investigate: VM crashed? Process OOM? Disk full? Network?
4. Common fixes: restart VM, restart service, clear disk, restart Proxmox host if VM stuck
5. Once VM recovers, health check passes, load balancer re-adds to rotation
6. If VM unrecoverable, deploy new VM from template (Proxmox; ~10 min from template) + run deployment role

**Data loss expectation:** None (stateless backend).

### 6.5 Edge (Pangolin) Failure

**Symptoms:** Customers cannot reach any ChartWarden endpoint; DNS may resolve but TLS handshake fails or timeout.

**Procedure** (target time: 30 minutes):

This is the highest-impact failure short of total site loss. Backends are healthy but unreachable.

1. Verify edge VM state
2. If recoverable, restart Pangolin process; verify TLS cert valid, upstream config intact
3. If VM unrecoverable, deploy fresh edge VM from template, restore Pangolin config from Git, restore Let's Encrypt certs from sealed backup
4. Update DNS if edge IP changed (TTL 60 sec for edge records)

**Mitigation:** Run two edge VMs in active-passive (current setup is one VM — accepted risk for Engrace-only phase; upgrade before multi-tenant launch).

### 6.6 Network or VLAN Failure

**Symptoms:** Backend instances cannot reach DB or Valkey; clients can reach edge but everything beyond returns 503.

**Procedure** (target time: 15-60 minutes; varies by cause):

1. Determine scope: single VLAN down? Single switch port? Whole Proxmox internal network?
2. If switch/port: physical inspection or remote port reset
3. If VLAN config corrupted: restore from Proxmox network config backup (held in Git)
4. If Proxmox cluster networking broken: emergency procedures per Proxmox documentation; may require physical access
5. While network broken, all clinical operations on paper (see §11 Business Continuity)

### 6.7 Total Site (Datacenter / Proxmox Cluster) Failure

**Trigger conditions:**

- Fire, flood, theft, prolonged power outage at hosting site
- Hardware catastrophe affecting all Proxmox nodes
- Ransomware affecting hypervisor

**Procedure** — this is the regional disaster scenario covered in detail in §10.

---

## 7. Recovery Procedures

### 7.1 Point-in-Time Recovery (PostgreSQL)

Used when: data corruption detected, accidental destructive query, ransomware recovery.

**Decide target time:** Choose a timestamp **just before** the corruption event.

**Procedure** (target time: 1-4 hours depending on backup age and DB size):

```bash
# Step 1: Stop all writes to PG
# Disable chartwarden_app role; halt backend services
for vm in chartwarden-app-01 chartwarden-app-02; do
  ssh $vm "sudo systemctl stop chartwarden-backend"
done

# Step 2: Take final snapshot of current (corrupted) state for forensic preservation
# Even if you're going to restore over it, you want the corruption preserved
sudo -u postgres pgbackrest --stanza=chartwarden --type=full --tag=pre-recovery-forensic backup

# Step 3: Restore to fresh data directory targeting specific time
sudo systemctl stop postgresql
sudo mv /var/lib/postgresql/18/main /var/lib/postgresql/18/main.corrupted
sudo -u postgres pgbackrest --stanza=chartwarden --type=time \
  --target='2026-06-08 14:30:00' \
  --target-action=promote \
  --delta restore

# Step 4: Start PostgreSQL
sudo systemctl start postgresql

# Step 5: Verify state
psql -U postgres -c "SELECT MAX(created_at) FROM audit_event;"
# Should be just before target time

# Step 6: Replication needs rebuild (different timeline)
# See §6.1.2

# Step 7: Restart backend
# Step 8: Notify customers of any data loss between corruption point and recovery point
```

### 7.2 Object Storage Recovery from Backup

Used when: object accidentally deleted, bucket corruption, ransomware encryption.

**TARGET: object versioning** on all PHI buckets as the first line of defense, with a deleted object retrievable by
version id. **TODAY: not available in the repo.** The repo has no production procedure that enables bucket
versioning on the primary, the application credential cannot change it (`object-store/app-policy.json`), and there is
no operator command for a version-level read on the primary (no production `mc` alias).

**A delete on the primary reaches the second copy on its next run** (a sync, not an archive; §4.2.2), so once that run
has happened the copy is not a source for the deleted object (the §4.2.2 limits apply: a guard-held erasure and a
dropped bucket stay on the copy, and `--restore` resurrects destroyed objects, unless an operator applies the tombstone list, `docs/runbooks/object-destruction-copies.md`). The only archive the repo builds is the
off-site mirror (§4.8), enabled in production per the owner (the repo holds no evidence of it): versioned,
COMPLIANCE-locked (at least 100 days; the operator creates the lock and `cw-backup.sh` verifies it on every snapshot;
noncurrent versions expire at 120 days, operator-set and unchecked; not a 7-year control), SSE-C encrypted, an
`objects/<bucket>/` tree plus a manifest per snapshot. It never uses `--remove`, so it keeps documents erased on the
primary (§4.2.2). The repo restores it only
as a whole snapshot: `restore.sh` + `bun run backup:verify-restore` write it into the isolated drill stand-in (§4.8.6).
There is no single-object restore command, and loading a restored snapshot into a production SeaweedFS is not
a tested procedure (§4.8.6).

If the whole primary is lost (disk loss, ransomware encryption of the host): §6.3. The second copy is not enabled in production, so today the live source is the off-site mirror, whose load into SeaweedFS is not a tested procedure (§4.8.6).

If both the primary and the copy are affected (e.g., ransomware encrypted both, which shouldn't happen with proper
segmentation): restore from the off-site mirror as above; the provider-specific part (access to the off-site bucket)
varies by off-site provider.

### 7.3 Full Bare-Metal Recovery (Proxmox VM)

Used when: VM corrupted, lost, or needs to move to new hardware.

```bash
# Step 1: Identify backup
# Proxmox Backup Server UI shows backups for each VM

# Step 2: Provision new VM (if hardware available)
# Or clear corrupted VM if reusing

# Step 3: Restore from PBS
# Via Proxmox UI: Backups → Restore → Choose backup → Choose target node

# Step 4: Verify boot
# Login, check services, run health endpoint

# Step 5: Reconnect to cluster
# Update DNS / load balancer / Pangolin upstream if VM IP changed
```

**Typical restore time:** 15-30 min per VM depending on size.

### 7.4 Application Stack Rebuild

If all VMs lost but data backups intact:

1. Reprovision Proxmox cluster (or alternate hypervisor)
2. Restore VM images from PBS or rebuild from Ansible/Terraform (if used)
3. Restore PostgreSQL from pgBackRest (§7.1 procedure)
4. Restore the object-store buckets into a new SeaweedFS (§6.3: the live source is the off-site mirror, whose load is not a tested procedure, §4.8.6; the second copy is not enabled in production)
5. Pull latest container images from GHCR (or backup mirror if GHCR unreachable)
6. Decrypt secrets from SOPS using off-site age keys
7. Bring services up in dependency order: PG → Valkey → object store → Backend → Workers → Edge
8. Run full smoke test suite
9. Restore customer traffic via DNS

**Total time:** 6-12 hours assuming hardware available.

### 7.5 Post-Recovery Verification Checklist

After any recovery, before resuming customer traffic:

- [ ] All services pass `/ready` health check
- [ ] Database connections succeed from all backend instances
- [ ] RLS isolation test (cross-tenant denial) passes
- [ ] Audit event insert succeeds and reads back correctly
- [ ] Outbox dispatcher running, queue depth normal
- [ ] BullMQ workers connected, no stuck jobs
- [ ] Socket.IO accepts connections, can join rooms
- [ ] Object-store upload + download succeed for a test object per tenant
- [ ] DoseSpot health endpoint reachable
- [ ] Anthropic test call succeeds
- [ ] Twilio test SMS to Fabrice succeeds
- [ ] Sample claim validation runs successfully through Module 23 pipeline
- [ ] Sample encounter save succeeds end-to-end including audit log entry
- [ ] Recent backup completes successfully (don't resume without proving new data is being backed up)
- [ ] Monitoring/alerting reports operational
- [ ] No SEV-1 or SEV-2 alerts open
- [ ] Status page updated to operational

---

## 8. Backup Verification & Restore Drills

### 8.1 Continuous Verification

| Verification                | Frequency    | Method                                 | Failure response                              |
| --------------------------- | ------------ | -------------------------------------- | --------------------------------------------- |
| pgBackRest backup completes | Daily        | pgBackRest exit code +`info` command | SEV-3 alert; investigate same day             |
| WAL archiving keeping up    | Continuous   | Prometheus metric of WAL backlog       | SEV-2 alert if backlog > 5 min                |
| Object-store copy health    | Continuous   | TARGET: replication-lag metrics. TODAY (second copy enabled): `object_copy.failed` alert, `object-copy` container health | TARGET: SEV-3 alert if lag > 5 min, SEV-2 if > 30 min. TODAY: the alert posts to `OPS_ALERT_WEBHOOK_URL` |
| Standby streaming and lag   | Every 60 s   | TODAY: `replication-monitor.sh` on the primary (§5.1.1; only once the overlay is enabled) | `replication.*` notice on `OPS_ALERT_WEBHOOK_URL`: SEV-3 from 60 s, SEV-2 from 5 min, SEV-1 from 30 min |
| Witnessed production restore recorded | Weekly | `bun run backup:drill-overdue` (§8.2), `.github/workflows/restore-drill.yml` | `backup.restore_drill_overdue`; red scheduled run (no record in 35 days, or the newest failed) |
| Valkey snapshot to backup   | Every 15 min | File freshness check on backup VM      | SEV-3 alert if no snapshot in 30 min          |
| PBS VM backup completes     | Weekly       | PBS job status                         | SEV-3 alert                                   |

### 8.2 Monthly Restore Drill

**Objective:** Verify backups can actually be restored, not just that backup jobs report success.

**Procedure** (first Saturday of each month, 2-hour window):

```bash
# 1. Provision sandbox VM (or use dedicated test VM)
# 2. Restore latest pgBackRest backup to sandbox — ops/pgbackrest/pgbackrest.conf.template is the
#    real config this points at (TASK-040G); `bun run backup:restore-drill`
#    (scripts/db/backup-restore-drill.ts) proves the same restore MECHANICS locally/in CI against a
#    throwaway synthetic cluster, repo1 only — it is not this step (real prod backup, real schema)
#    and does not substitute for actually running it monthly.
sudo -u postgres pgbackrest --config=/etc/pgbackrest/pgbackrest.conf --stanza=chartwarden --type=default \
  --pg1-path=/var/lib/postgresql-test/data restore

# 3. Start sandbox PostgreSQL
# 4. Run validation queries:
psql -d chartwarden -c "SELECT COUNT(*) FROM organization;"  # Expect: nonzero
psql -d chartwarden -c "SELECT COUNT(*) FROM audit_event WHERE created_at > NOW() - INTERVAL '1 day';"  # Expect: matches production

# 5. Run the restored-schema checks, RLS smoke included — IMPLEMENTED (#857): on the single-host stack,
#    deploy/production/backup/restore.sh + `bun run backup:verify-restore` (scripts/backup/verify-restore.ts):
#    as the NOBYPASSRLS chartwarden_app login, over EVERY tenant table, no-context reads nothing and tenant A
#    reads none of tenant B's rows; plus ledger, schema fingerprint, object/row and audit-seal checks (§4.8.6).

# 6. Compare data checksums for sample tables
# 7. Document drill results in audit/restore-drill/<date>-<name>.md (the synthetic drill writes its own record there)
# 8. Destroy sandbox; certificate that destruction occurred
```

**Drill output template:**

```markdown
# DR Drill — Monthly Restore — YYYY-MM-DD

**Conducted by:** Fabrice
**Backup tested:** Full backup of <date>
**Sandbox:** chartwarden-sandbox-01 (Proxmox)

## Timing
- Restore start: HH:MM:SS
- Restore complete: HH:MM:SS
- Total: X minutes

## Verification Results
- [ ] Restore completed without error
- [ ] PostgreSQL starts and accepts connections
- [ ] All expected tables present
- [ ] Sample data queries return expected counts
- [ ] RLS smoke test passes
- [ ] Audit log integrity intact

## Findings
<any issues or surprises>

## Actions
<follow-ups>

## Next drill
<scheduled date>
```

#### TODAY: scheduled drills, the evidence record and the overdue alarm (CW-CP-01)

- **Scheduled, synthetic.** `.github/workflows/restore-drill.yml` runs monthly (one job, no matrix) on a runner with
  Docker: `bun run backup:replication-drill` always, and `bun run backup:coordinated-drill` (backup, destroy, restore, run
  the restored-schema verifier) when the repository variable `RESTORE_DRILL_COORDINATED` is `true`. The coordinated drill
  reaches its off-site stand-in as `host.docker.internal`, which only Docker Desktop resolves by itself; on a Linux runner it
  needs `--add-host host.docker.internal:host-gateway` and a reachable published port, so the variable stays off until
  that is confirmed. Evidence (md and json) goes to the job summary and an artifact kept 400 days; a failure posts
  `backup.scheduled_drill_failed` and fails the run. These drills prove the tooling at synthetic scale (RTO/RPO of
  seconds, on a private network): they are not the monthly restore of production data.
- **The production record.** After a witnessed restore (the operator steps are issue #878, section 4), the operator copies
  `audit/restore-drill/TEMPLATE-production-restore.md` and `.json` to `<date>-production-restore.{md,json}` and fills them in:
  who ran it and who WATCHED it (a second person), the snapshot restored, restore wall time against the RTO target, the
  restored snapshot's age against the RPO target, the verifier's exit code, and when the PHI copy was destroyed.
- **The alarm.** `bun run backup:drill-overdue` runs weekly. It counts a record only when it is complete and passing
  (second-person witness, verifier exit 0, PHI copy destroyed on or after the drill date, a real date not in the future) and
  fails, posting `backup.restore_drill_overdue`, when the newest counting record is older than 35 days (the monthly drill
  plus five days), when there is none, or when the newest record is a failure. Until the first witnessed restore is
  committed it is RED by design. Missing the RTO or RPO target is reported as a warning on a record that otherwise passes: it
  is a finding to act on, not a reason to hide the drill.
- **Needs an operator, once:** the repository secret `OPS_ALERT_WEBHOOK_URL` (https) for the two alert kinds above (without it
  the red run is the only alarm), and the first witnessed restore.

### 8.3 Quarterly Failover Drill

> **TODAY (CW-CP-01).** The only failover rehearsal that exists is the promotion step of `bun run backup:replication-drill`
> on private containers (§5.1.1, §6.1). A rehearsal on a real standby host, with the application cutover, is not recorded
> and has no recording template beyond §8.2's; record the first one next to the first witnessed restore.

**Objective:** Practice the actual failover procedure under controlled conditions.

**Procedure** (planned in advance, communicated to all customers as a maintenance window):

1. Pre-drill: notify customers of maintenance window (2-hour window, expect brief read-only mode)
2. Drill steps:
   - Promote chartwarden-db-02 to primary
   - Cut traffic over
   - Verify operations on new primary for 30 min
   - Cut back to chartwarden-db-01 after re-establishing as replica
3. Document timing of each step vs. RTO target
4. Identify procedural gaps or surprises
5. Update this DR document with learnings

### 8.4 Annual Full DR Exercise

**Objective:** Simulate regional disaster — primary site unavailable — restore from off-site.

**Procedure** (planned annually, executed in test environment):

1. Spin up alternate hardware (cloud VM cluster or alternate hosting)
2. Restore from off-site pgBackRest, the off-site object mirror (§4.8), and PBS
3. Bring full stack up
4. Run regression test suite
5. Document total time, identify bottlenecks
6. Calculate what the actual RTO would be under realistic conditions
7. Adjust infrastructure or procedures if targets are not being met

### 8.5 Drill Calendar (2026)

| Date                 | Drill                   | Owner                           |
| -------------------- | ----------------------- | ------------------------------- |
| First Sat each month | Monthly restore drill   | Fabrice                         |
| 2026-03-15           | Q1 failover drill       | Fabrice                         |
| 2026-06-15           | Q2 failover drill       | Fabrice                         |
| 2026-09-15           | Q3 failover drill       | Fabrice                         |
| 2026-12-15           | Q4 failover drill       | Fabrice                         |
| 2026-08-01           | Annual full DR exercise | Fabrice + contracted assistance |
| Not yet scheduled    | Incident-response tabletop (§8.6) | Security officer             |

### 8.6 Incident-Response Tabletop Drills (CW-IR-01)

The restore and failover drills above test the tools. A tabletop tests the people and this document's incident procedures
(§2, §9, §10.4): who declares, who may approve what, what is contained first, what is drafted and to whom. The kit is in
`docs/runbooks/incident-response-drill.md` (ground rules, roles, facilitator script, clock fields, scoring), with three
scenarios (suspected PHI exposure, leaked backup key, compromised operator account) in
`docs/runbooks/incident-response-drill-scenarios.md`, and the record to file is
`audit/incident-drill/TEMPLATE-drill-record.md`.

**Status: the kit is prepared and no drill has been run.** Running it with the real responders and filing a signed record under
`audit/incident-drill/` is the open part of compliance register row CW-IR-01. A tabletop sends nothing outside the room and
touches no production system. Provisional cadence (the owner decides): all three scenarios before the first real patient data,
then each at least annually, plus one within 30 days after any SEV-1.

---

## 9. Communication Plan

### 9.1 Internal Communication During Incident

| Channel                                         | Purpose                    | Used For                            |
| ----------------------------------------------- | -------------------------- | ----------------------------------- |
| Phone (Fabrice's direct line)                   | Wake-up notification       | SEV-1 page from PagerDuty           |
| Slack / Signal                                  | Real-time coordination     | All severity levels during incident |
| Status page (status.wardenx.app)                | Customer-facing public log | SEV-1 and SEV-2                     |
| Email distribution list (incidents@wardenx.app) | Compliance & legal CC      | SEV-1, suspected breach             |
| Incident retrospective doc                      | Permanent record           | All SEV-1 and SEV-2 post-incident   |

**When an operator account or workstation may be compromised (§10.4.2), assume the channels above are observed.** The status
page, the incident mailbox, Slack and the shared timeline are all reachable from that identity. Open a separate coordination
channel the suspected identity is not enrolled in (a new Signal group of the responders' own devices, or a phone bridge) and
keep containment steps, key values and draft notices out of the compromised channels until the account is contained. The page
that wakes the responders still goes out normally; the *discussion* moves. Record in the timeline which channel carried what. Whatever the channel: identifiers only, no PHI or key material, no
disappearing messages, and decisions copied to the timeline so the evidence is kept.

**A drill record holds no contacts.** Pager numbers, personal addresses, and counsel, insurer and forensic-firm contacts stay in
the responders' own tooling and wherever the owner keeps the contact list (OPS Appendix A.3 plans a SOPS-encrypted contacts file and §9.4
plans a vendor escalation list; neither has been created, and this kit needs neither). A drill records roles and whether a page was
reached (`docs/runbooks/incident-response-drill.md` §3).

### 9.2 Customer Communication

Status page (status.wardenx.app) is the authoritative customer-facing communication channel during incidents. Customers can subscribe to alerts via email or RSS.

**Communication templates:**

#### 9.2.1 Initial Acknowledgment (within target time per severity)

```
🟡 Investigating — <Component> degraded

We are investigating reports of <user-visible symptom>.
Affected systems: <list>
Patient care impact: <yes/no/limited>
Workaround: <if available>

Next update: <time>
```

#### 9.2.2 Status Update

```
🟡 Identified — <Component> degraded

Root cause identified as <brief>. We are now <action>.
Affected systems: <list>
Patient care impact: <description>
Workaround: <if any>
Estimated resolution: <time> (subject to change)

Next update: <time>
```

#### 9.2.3 Resolution

```
🟢 Resolved — <Component> incident resolved

The incident affecting <system> has been resolved.

Duration: <start> to <end> (X hours Y minutes)
Affected systems: <list>
Root cause: <brief>
What we did: <brief>
What we'll do to prevent recurrence: <commitments>

A detailed post-incident review will be published within 7 days at <link>.
```

#### 9.2.4 Post-Incident Review Template

```markdown
# Post-Incident Review — <Title> — YYYY-MM-DD

**Severity:** SEV-X
**Duration:** start to end (X hours Y minutes)
**Customer impact:** <description>
**RTO target / actual:** X / Y
**RPO target / actual:** X / Y

## Summary
<2-3 sentence executive summary>

## Timeline
- HH:MM Event
- HH:MM Detection
- HH:MM Response begins
- HH:MM Mitigation applied
- HH:MM Service restored
- HH:MM Verification complete
- HH:MM Customer-facing announcement

## Root Cause
<technical description>

## Resolution
<what we did>

## Customer Impact
<who was affected, how, for how long>

## What Went Well
<honest list>

## What Didn't Go Well
<honest list>

## Action Items
| # | Owner | Action | Due |
|---|---|---|---|
| 1 | Fabrice | <action> | <date> |

## Lessons Learned
<insights>
```

### 9.3 Regulatory Notification — HIPAA Breach Rule

The HIPAA **Breach Notification Rule** (45 CFR §§164.400 to 164.414) requires notification of a breach of **unsecured** PHI: an
acquisition, access, use or disclosure of PHI not permitted by the Privacy Rule that compromises its security or privacy. Such an
event is **presumed** to be a breach unless a risk assessment shows a low probability that the PHI was compromised (§164.402).
This section is engineering's reading for responders. **Counsel has not reviewed it** (a sign-off row is pending in §14.4); the
first drill is the place to have counsel confirm it (`docs/runbooks/incident-response-drill.md` §9).

**Who owes what.** ChartWarden is a Business Associate. Its own duty is the notice to each affected **covered entity** (§164.410).
The covered entity owns notice to individuals (§164.404), HHS (§164.408) and, above the threshold, the media (§164.406), unless
the BAA delegates it. A covered entity's clock can start when its business associate discovers the breach if the associate acts
as its agent, which is why the notice to the covered entity is measured in days.

**Discovery.** A breach is treated as discovered on the **first day it is known** to ChartWarden (to any employee, officer or other agent
other than the person who committed it) **or would have been known with reasonable diligence** (§164.410(a)(2)). The 60-day limit runs
from that day, not from the end of the investigation. Fix and record the discovery time at declaration.

**Breach assessment process** (kicked off by IC + Compliance Officer for any SEV-1 with potential PHI exposure):

1. Determine: was PHI acquired, accessed, used or disclosed outside the minimum-necessary, properly-authorized scope?
2. Check the three exclusions (§164.402): an unintentional good-faith acquisition, access or use by a workforce member or person
   acting under ChartWarden's or the covered entity's authority, within the scope of that authority, with no further
   impermissible use; an inadvertent disclosure between two authorized persons at the same covered entity or business associate
   (or organized health care arrangement), with no further impermissible use; or a good-faith belief that the recipient could
   not reasonably have retained the information.
3. Check whether the PHI was **unsecured**. PHI that was encrypted to HHS-guidance standards and whose key was not compromised is
   not unsecured, so no notice is owed for it. The safe harbor **ends with the key**: a leaked key voids it for every backup or
   record that key opens (§4.8.5, "Leaked-key response").
4. If no exclusion applies and the PHI was unsecured, conduct the 4-factor risk assessment (at least these factors):
   - Nature and extent of PHI involved (including the types of identifiers and the likelihood of re-identification)
   - Unauthorized person who used/received PHI
   - Whether PHI was actually acquired or viewed
   - Extent of risk mitigation
5. Document the assessment in writing, with the name of the role that owns the conclusion
6. If the conclusion is "low probability of compromise": internal documentation only
7. If it is "more than low", or if low probability cannot be shown (for example, the access logs are shorter than the exposure):
   breach notification to the covered entity is required

**Notification timeline:**

- **ChartWarden to each affected covered entity (§164.410):** "without unreasonable delay" and no later than 60 calendar days
  after discovery. The notice identifies each affected individual as far as it can and gives the covered entity what it needs for
  its own notice (§164.404(c)): what happened and when, the types of PHI, what is being done, and a contact. The **BAA may set a
  shorter deadline, and that deadline governs**; the executed BAA is not in this repository, so the Compliance Officer reads it
  at declaration. Actual practice is days, not weeks.
- **Covered entity to affected individuals:** without unreasonable delay, no later than 60 calendar days after its discovery
- **Covered entity to HHS Secretary:** at the same time as individuals if the breach affects **500 or more** individuals; if
  fewer, in a log submitted within 60 days after the end of the calendar year of discovery
- **Covered entity to media:** within 60 days if the breach affects **more than 500 residents of a State or jurisdiction**
- **Law-enforcement delay (§164.412):** a law-enforcement official may ask in writing (or orally, for at most 30 days) for a delay;
  counsel handles it and the request is recorded
- **State law** may add recipients (for example a state attorney general) or shorter times; counsel decides, at declaration
- A **security incident that is not a breach** (no unsecured PHI accessed) is still reported to the covered entity where the BAA
  requires it (45 CFR 164.314(a)(2)(i)(C))

**Documentation requirements:** All breach assessments, decisions, notifications, and supporting evidence retained 6+ years
(§164.414(b) puts the burden of proof on the entity; §164.316(b)(2)(i) fixes 6 years for the Security Rule documentation of a
business associate, and the BAA may add to it).

**Note:** ChartWarden is a HIPAA Business Associate to customer hospice agencies. Customers (Covered Entities) hold primary breach notification responsibility to patients; ChartWarden assists them with required information.

### 9.4 Vendor Escalation Contacts

Maintained as a separate doc (`docs/architecture/vendor-escalation.md` — **NOT YET CREATED**) updated quarterly:

| Vendor                    | Service              | Standard support   | Escalation contact         | BAA status                       |
| ------------------------- | -------------------- | ------------------ | -------------------------- | -------------------------------- |
| DoseSpot                  | E-prescribing        | ticket portal      | Account manager phone      | Yes                              |
| Anthropic                 | AI API               | console            | Enterprise support         | TBD (BAA negotiation)            |
| Twilio                    | SMS/Voice            | console            | Enterprise support         | Yes (HIPAA edition)              |
| Postmark                  | Email                | console            | Account manager            | Yes (HIPAA tier)                 |
| Stripe                    | Subscription billing | console            | Account manager            | N/A (no PHI)                     |
| NGS (MAC J6)              | Medicare claims      | MAC support        | EDI hotline                | Per CMS terms                    |
| Oregon Medicaid (OHA)     | Medicaid claims      | provider services  | OHA EDI contact            | Per state contract               |
| iQIES (CMS)               | HOPE submission      | CMS QIES help desk | regional CMS contact       | Per CMS terms                    |
| Xero                      | Accounting MCP       | console            | account manager            | N/A (no PHI in API surface used) |
| Gusto                     | Payroll              | console            | account manager            | N/A (no PHI)                     |
| Proxmox / hardware vendor | Infrastructure       | vendor support     | next-business-day contract | N/A                              |

---

## 10. Regional Disaster Scenarios

### 10.1 Disaster Categories

| Category | Scope                                 | Examples                                                                      |
| -------- | ------------------------------------- | ----------------------------------------------------------------------------- |
| Local    | Single VM or service                  | VM crash; software bug                                                        |
| Cluster  | Single Proxmox host                   | Host hardware failure; host crash                                             |
| Site     | All Proxmox hosts at primary location | Datacenter fire/flood; extended power outage; ransomware affecting hypervisor |
| Regional | Multiple sites in geographic area     | Earthquake; widespread utility failure                                        |
| Vendor   | External vendor outage                | Anthropic down; AWS down (if cloud-deployed)                                  |

### 10.2 Site Disaster Response Plan

**Trigger conditions:** All production VMs unreachable for > 1 hour with no recovery path; hardware/site catastrophe confirmed.

**Phase 1 — Stabilize (0-2 hours):**

1. Activate IC; declare SEV-1 site disaster
2. Notify customers via status page: "We are responding to a site-level incident; full recovery underway"
3. Activate BCP (§11) — customers transition to paper procedures
4. Verify off-site backups are accessible
5. Provision alternate infrastructure (initial plan: cloud VMs as DR target — see §10.3)

**Phase 2 — Restore (2-12 hours):**

1. Restore PostgreSQL from off-site pgBackRest to alternate site
2. Restore the object store (TARGET: from an off-site replica; TODAY: the off-site mirror of §4.8, whose load into a new SeaweedFS is not a tested procedure, §4.8.6, or the second copy, §6.3)
3. Deploy containers from GHCR
4. Restore secrets from SOPS using off-site age keys (held in fire safe + with trusted secondary holder)
5. Bring services up in dependency order
6. Run full smoke test suite
7. Update DNS to point to alternate site (TTL planned at 60 sec for failover-critical records)

**Phase 3 — Verify & Reopen (12-24 hours):**

1. Customer notification: site recovery proceeding; staged reopen
2. Engrace (founding customer) verifies their workflow first
3. Other tenants enabled in groups
4. Resume normal monitoring

**Phase 4 — Permanent Resolution (days to weeks):**

1. Either: rebuild primary site and migrate back
2. Or: make alternate site the new primary
3. Re-establish full DR posture (backups, replication, off-site)

### 10.3 DR Target Selection (ADR-002 — currently OPEN)

The off-site DR target is flagged in Architecture v0.9 as ADR-002. Options under consideration:

**Option A: Second Proxmox cluster at separate physical site**

- Pro: Full architectural parity; no cloud lock-in; encrypted backup transit
- Con: Capex; requires physical security for second site; geographical proximity may not satisfy regional disaster scope

**Option B: Cloud (AWS / GCP / Hetzner) as cold DR**

- Pro: Geographic diversity; no capex; spinning up takes minutes
- Con: BAA required (AWS HIPAA-eligible, GCP HIPAA-eligible, Hetzner not HIPAA-friendly in US); ongoing cost for cold infrastructure; vendor lock-in if it becomes warm

**Option C: Hybrid — cold offsite encrypted backups + on-demand cloud spinup**

- Pro: Lowest ongoing cost; cloud only when needed
- Con: Cloud spinup adds to RTO; requires automation tested regularly

**Recommended for Phase 1 (Engrace launch):** Option C (Hybrid). Backups encrypted off-site (cheap, simple), with Ansible/Terraform recipes ready to spin up AWS cluster on demand. Tested quarterly via §8.4 annual DR exercise.

**Required for Phase 2 (multi-tenant):** Reassess; likely move to Option A (warm second site) as customer SLAs tighten.

### 10.4 Specific Catastrophic Scenarios

#### 10.4.1 Ransomware

**Detection signals:**

- Mass file encryption alerts (Crowdstrike-equivalent endpoint detection if deployed)
- Unusual database query patterns (large-scale DELETE or UPDATE)
- Backups failing or being deleted
- Ransom note on file shares

**Response:**

1. **Immediate isolation:** disconnect affected hosts from network (don't shut down — preserves forensic state)
2. Declare SEV-1; engage cybersecurity counsel within 1 hour
3. Determine scope: which VMs affected? Backups intact?
4. **Do NOT pay ransom** — company policy, likely sanctions exposure, no guarantee of decryption; counsel confirms before any contact with the actor
5. **Restore from known-clean backup point** (before infection) — likely 24-48 hour data loss depending on detection lag
6. Forensic preservation: backup the encrypted state for investigation
7. Notify customers — likely a breach under HIPAA (assume PHI exposure unless proven otherwise)
8. Engage cyber-insurance carrier (Phase 2 requirement; not yet in place for solo dev)
9. Notify FBI (cybercrime — IC3 reporting)
10. Notify state attorney general (where applicable per state breach law)

**Specific protections in ChartWarden architecture against ransomware:**

- pgBackRest backups encrypted with keys not on primary infrastructure
- Off-site backups not accessible from primary network
- Object Lock on compliance buckets (claims, cost reports) — cannot be overwritten or deleted for 7 years (TARGET). TODAY: Object Lock is not provided on the primary or the second copy. The off-site mirror (enabled in production per the owner; COMPLIANCE, at least 100 days, verified by `cw-backup.sh` on every snapshot; noncurrent versions expire at 120 days, operator-set and unchecked, §4.8.3) can recover an encrypted or deleted primary (loading it is not a tested procedure, §4.8.6), but the primary is not itself immutable and the mirror is not a 7-year control
- RLS prevents one tenant's compromised account from accessing another tenant's data
- Audit log is INSERT-only via chartwarden_app role — UPDATE/DELETE require chartwarden_admin (separate credential)
- Separate backup VM with its own credentials

#### 10.4.2 Insider Threat / Malicious Access

**Detection signals:**

- Unusual access patterns in audit log (off-hours, bulk reads, unfamiliar IPs)
- Failed RLS denials in logs (attempted cross-tenant access)
- Unexpected role changes
- Data exports outside normal pattern

**Response** (rehearsed by scenario 3 of `docs/runbooks/incident-response-drill-scenarios.md`; it covers a compromised operator
account as well as a malicious insider):

1. **Account suspension:** disable the suspected account and invalidate its sessions. For a user in any tenant:
   `POST /api/v1/platform/users/{id}/deactivate` (platform operator role plus a fresh `user.deactivate_platform` step-up; it
   revokes every membership in every tenant, reaps all the user's sessions and audits `m2.user.deactivated`; the org-bounded
   `POST /api/v1/users/{id}/deactivate` serves a tenant admin). **The route needs a platform-role session with a fresh
   passkey step-up; the code has no self-target guard, so the legitimate operator can deactivate their own account from a trusted
   device if their passkey is not also compromised, and that is the first option. It is not available when the only operator
   cannot be trusted or reached (today there is one operator, §2.1), so decide the fallbacks in advance:** remove the platform role
   with the ticketed, audited CLI (`bun run db:platform-role revoke`, OPS §16.5; needs the owner connection), the break-glass
   database credential (OPS §8.5: sealed envelope; log time and reason; rotate after use; compliance review within 24 hours; no
   hand-written SQL on the auth tables), or rotating `BETTER_AUTH_SECRET` and deploying (OPS §8.2.1: it invalidates **every**
   session of every tenant, so it is a customer-visible decision for the IC). **Deactivation deletes the user's session rows**
   (including their address and user agent), so export the account's `session` rows and audit trail first, in one query, then
   contain. Close the account's open support sessions (`POST /api/v1/platform/support-sessions/{id}/close`) and ask
   the tenant's compliance officer to revoke the consent grants they ran under (a revoke cascades and closes the sessions, OPS
   §18.3). Contain promptly; preserve the session and audit evidence in the same hour and **before** the step that deletes it
2. Forensic preservation: snapshot audit logs, session records, application logs. The audit trail is **org-scoped**
   (`GET /api/v1/audit/events` with `actorUserId`, `from`, `to`; `GET /api/v1/audit/patients/{patientId}/access`), so sweep one
   tenant at a time; a cross-tenant read leaves an `audit.elevated_access` meta-event. Add the bypass, support-session and
   break-glass queries of §14A.3. Image a suspected workstation before reimaging it
3. **Persistence hunt:** users, roles and memberships created or changed by the account; support sessions and consent grants;
   API tokens; the alert webhook URL; CI and deploy secrets; SSH keys; SOPS and age access. An unrecognised platform role is
   deactivated through the same route
4. **Treat every secret the account could read as exposed** (the OPS §8.1 inventory, the SOPS age key of OPS §8.4) and rotate by
   priority per OPS §8.2.4: access to data or to other secrets first, vendor keys next; the keys that do not rotate today (OPS
   §8.3.3) are a recorded finding, not a skipped step
5. Engage cybersecurity counsel; this is potentially criminal. A forensic firm goes through the IC with counsel (§2.4)
6. Document scope of unauthorized access **per tenant**
7. HIPAA breach assessment per §9.3, per tenant: PHI accessed by an unauthorized person is a presumptive breach; a tenant with no
   PHI accessed is not a breach but is still a security incident the BAA may require ChartWarden to report
8. Customer notification per breach rules, through each tenant's breach-notification contact recorded at provisioning (OPS §18.1)
9. Internal review: how did the actor obtain access? What controls failed? Coordinate through a channel the suspected identity
   cannot read (§9.1)
10. Restore the operator's access only after the workstation is rebuilt, on a new device and a new passkey; name a second
    platform operator as an action

#### 10.4.3 Anthropic API Extended Outage

**Severity:** SEV-2 (degrades AI features; clinical care continues)

**Procedure:**

1. Activate `external.anthropic_kill` feature flag — disables all Anthropic-dependent features immediately
2. Status banner shows: "AI features temporarily unavailable. Clinical documentation and operations continue normally."
3. Affected features fall back:
   - HearthNote Layer 2 → Layer 1 only (deterministic narrative still works)
   - DocLens → manual chart entry (no extraction)
   - AI copilot → unavailable
   - Predictions → hidden in UI
4. Monitor Anthropic status; deactivate kill switch when service restored
5. Document outage duration in §3.3 actual-RTO tracking (Tier 4 service)

#### 10.4.4 DoseSpot Extended Outage

**Severity:** SEV-2 (degrades prescribing workflow; patient safety implications if not handled)

**Procedure:**

1. Activate `external.dosespot_kill`
2. Status banner: "Electronic prescribing via DoseSpot is currently unavailable. Please use paper prescription pads for new orders and document in eMAR upon administration."
3. Customer agencies fall back to:
   - Paper prescription pads (controlled substances by phone to pharmacy per state DEA emergency rules)
   - Manual entry of administered meds in eMAR
   - When DoseSpot restored, reconciliation workflow: enter paper prescriptions retroactively
4. Escalate to DoseSpot enterprise support immediately

#### 10.4.5 MAC Portal Outage (NGS J6 for Engrace)

**Severity:** SEV-3 (delays billing; not patient-care affecting)

**Procedure:**

1. Generated 837I files queue locally in Module 23
2. Status banner for billing staff: "Claim submission temporarily delayed."
3. Monitor MAC status via NGS portal status page
4. When portal recovers, queue processes automatically
5. If outage exceeds 7 days approaching NOE 5-day-window deadlines for new admissions: escalate, document, NGS typically allows late filing in regional outages with documentation

#### 10.4.6 Database Corruption from Application Bug

**Detection:** Anomalous data observed (impossible state, foreign key violations, missing required fields, audit log gaps); often reported by customers.

**Response:**

1. SEV-1: declare; activate IC
2. Identify the introducing code commit; rollback application immediately
3. Identify scope: which tables? which rows? when did corruption start?
4. Decision: forward-fix (apply corrective SQL) or rollback (PITR before corruption)
5. If small-scope and isolated: forward-fix with careful SQL + audit log of corrections
6. If large-scope or unclear: PITR (§7.1) to point before corruption; reconcile any work done in interim with customers
7. Post-incident: code review process gap; add regression test

---

## 11. Business Continuity for Clinical Operations

This section is written for **clinical staff at customer agencies** so they know what to do when ChartWarden is unavailable.

### 11.1 Degraded-Mode Operations

[CLINICAL] Most ChartWarden outages are short and self-recovering. The status banner in the application will indicate degraded mode. During degraded mode:

- **Available:** patient lookup, encounter draft (saved locally on mobile, syncs on recovery), care plan view, eMAR view, medication list, document download
- **Limited:** real-time alerts may be delayed; AI features (HearthNote enhancement, DocLens) may be disabled
- **Unavailable:** new prescription via DoseSpot (if DoseSpot is the affected service); new claim submission

Continue clinical care normally. The system will catch up when the affected component is restored.

### 11.2 Full Outage Procedures

[CLINICAL] When ChartWarden is completely unavailable, customer agencies fall back to paper procedures. **Patient care must continue.**

ChartWarden provides each customer agency with a "BCP packet" of pre-printed forms covering:

- **Encounter visit note (paper version)** — captures vital information identically to the electronic form
- **Medication administration record (paper MAR)** — for documenting administered meds during outage
- **Order form** — for new orders during outage
- **Patient information card** — quick reference to active patient information (printed weekly for active census; updated more often for higher-acuity)
- **Emergency contact sheet** — for each patient, with caregiver/family contacts
- **Symptom assessment forms** — paper versions of PPS/FAST/PAINAD/ESAS for documentation continuity

### 11.3 Re-Entry Workflow

[CLINICAL] When ChartWarden is restored, paper records must be entered into the system. Module 8 Encounters has a "BCP re-entry mode" that:

- Marks the encounter with a `bcp_paper_origin = true` flag
- Captures the original paper signature date and time
- Audit log shows that this record originated on paper during a system outage
- Late entry does NOT change the visit date (back-dated to actual visit date)

Re-entry should be completed within 72 hours of system restoration. The Field Operations role has a "BCP Re-Entry Worklist" view to track outstanding paper records.

### 11.4 During Outage — Communication

[CLINICAL] During ChartWarden outage:

- Care team coordination falls back to phone, in-person, or agency's own existing channels
- Hospice agency's existing emergency contact tree applies (ChartWarden provides the EHR; agency's clinical operations are not ChartWarden-dependent in this layer)
- ChartWarden provides status updates via status page; agency designates a staff member to monitor and relay to clinical team

### 11.5 Continuous Care Patients (CHC and GIP)

[CLINICAL] Patients on Continuous Home Care (CHC) or General Inpatient (GIP) require continuous nursing presence regardless of EHR state. The on-duty RN documents on paper continuously; re-entry occurs after system restoration. **CHC/GIP eligibility and billing are not affected by EHR outage** — the documentation requirement is satisfied by paper records during outage.

### 11.6 Safety-Critical Functions That Must Be Preserved

[CLINICAL] No matter what is down, these must remain available to the agency:

- Patient name, address, location, primary diagnosis (printed weekly to BCP packet)
- Active medication list (printed weekly)
- Active orders (printed weekly)
- Allergies (printed weekly)
- Code status and advance directive summary (printed weekly)
- Emergency contacts (printed weekly)
- Designated DPOA agent (printed weekly)

The Weekly BCP Print job (scheduled via BullMQ) generates these printables for every active patient. Agencies receive these via email + maintain printed copies in patient binders. **In a total outage, the printed binder is the source of truth.**

---

## 12. HIPAA Contingency Plan Compliance Mapping

This document satisfies the requirements of HIPAA Security Rule §164.308(a)(7) Contingency Plan implementation specifications:

| HIPAA Requirement                                                               | Section of this doc satisfying                                                     |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| §164.308(a)(7)(ii)(A) Data Backup Plan (required)                              | §4 Backup Architecture                                                            |
| §164.308(a)(7)(ii)(B) Disaster Recovery Plan (required)                        | §6 Failover Procedures, §7 Recovery Procedures, §10 Regional Disaster Scenarios |
| §164.308(a)(7)(ii)(C) Emergency Mode Operation Plan (required)                 | §11 Business Continuity for Clinical Operations                                   |
| §164.308(a)(7)(ii)(D) Testing and Revision Procedures (addressable)            | §8 Backup Verification & Restore Drills                                           |
| §164.308(a)(7)(ii)(E) Applications and Data Criticality Analysis (addressable) | §3 Recovery Objectives — service tiers                                           |

Additionally referenced HIPAA controls:

- §164.310(d)(2)(i) Disposal of media — addressed by data retention destruction certification (Architecture §24.2)
- §164.312(b) Audit controls — preserved across DR scenarios; audit log integrity has highest priority in recovery sequencing
- §164.404 / §164.410 Breach notification (covered entity's notice to individuals; business associate's notice to the covered entity) — addressed by §9.3 of this document

---

## 13. CMS Emergency Preparedness Mapping (when applicable)

If ChartWarden customer agencies operate an IPU (Module 37), CMS CoP §418.113 Emergency Preparedness applies to them. ChartWarden's role:

- We are the EHR vendor, not the IPU operator
- We do not own the IPU's emergency preparedness plan
- We assist agencies by:
  - Providing the BCP packets (§11.2) for clinical continuity during EHR outage
  - Reporting ChartWarden availability during the agency's own emergency exercises
  - Maintaining EHR availability to support the agency's emergency operations to the extent feasible

---

## 14. Plan Maintenance

### 14.1 Review Schedule

| Review                              | Frequency                                                 | Owner   |
| ----------------------------------- | --------------------------------------------------------- | ------- |
| Full document review                | Annual                                                    | Fabrice |
| Post-incident review-driven updates | After every SEV-1 and SEV-2                               | Fabrice |
| Architecture-change-driven updates  | When Architecture or System Design changes                | Fabrice |
| Vendor-change-driven updates        | When a vendor in §9.4 changes                            | Fabrice |
| Drill-result-driven updates         | After each quarterly failover drill or annual DR exercise | Fabrice |

### 14.2 Update Triggers

Specific events that trigger immediate document updates:

- New customer tenant onboarded
- New external integration added (e.g., new state Medicaid adapter, new EHR partner)
- New module added that introduces new failure modes
- Backup architecture change
- DR target site change
- Compliance regulation change affecting contingency or breach notification

### 14.3 Version Control

- Document held in `docs/architecture/CHARTWARDEN_DR_BCP_v0.1.md` in Git
- Material changes get version bumps (v0.1 → v0.2)
- Editorial changes do not bump version but are logged in Git history
- Each version has a sign-off date and reviewer

### 14.4 Sign-off Trail

| Version | Date       | Reviewer | Notes                                                    |
| ------- | ---------- | -------- | -------------------------------------------------------- |
| v0.1    | 2026-06-08 | Fabrice  | Initial document; spans Phase 1 operational requirements |
| (pending) | 2026-11-26 | pending owner and counsel sign-off | CW-IR-01 drill kit changes to §2.4, §4.8.5, §8.5/§8.6, §9.1, §9.3, §10.4.1/§10.4.2 and §12: material (a rewritten breach rule and new incident procedures); the version bump and "Last reviewed" date wait for the sign-off |

---

## 14A. Module 34 — SaaS Tenant Platform Addendum

This addendum operationalizes the disaster-recovery and forensic-reconstruction obligations introduced by Module 34 (SaaS Tenant Platform). It is the operator-facing complement to module spec §8.6 (Disaster Recovery) and §7.2 / §7.4 (Cryptographic Shred / Support Session). Where the module spec defines the design, this addendum defines the recovery and reconstruction procedure. The dividing line with §10 catastrophic scenarios holds: a crashed shred worker or a forensic query is recovery work, handled here; a site loss that also takes the key ring is a §10 regional disaster.

### 14A.1 M34 Service-Tier Mapping

Module 34's tables map onto the §3.1 service tiers as below. The governing principle: the per-tenant key ring is the spine — without it, no tenant data decrypts — so it shares Tier-1 status with the tenant account and BAA register. (Module spec §8.6 states the customer-SLA-aligned Tier-1 target as RPO 15 min / RTO 1 hr; the internal Tier-1 target in §3.4 is tighter.)

| M34 asset                                                                                                                                                                                                                          | Tier                           | Rationale                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_account`, `tenant_key_ring`, `platform_tenant_baa_record`                                                                                                                                                            | **Tier 1**               | The platform spine. The DEK ciphertext in`tenant_key_ring` is part of the Tier-1 backup; without it no envelope column decrypts.                             |
| `tenant_account_status_event`, `tenant_invitation`, `onboarding_task`, `support_consent_grant`, `support_session`, `support_session_event`, `tenant_key_destruction_log`, `dsar_export_job`, `tenant_export_job` | **Tier 2**               | Lifecycle, onboarding, support, and export operational state; reconstructable or deferrable for hours without patient-care impact.                             |
| `tenant_signup_intent`, `tenant_signup_token`                                                                                                                                                                                  | **Tier 3**               | Pre-provisioning self-serve state; loss re-requests the signup.                                                                                                |
| `onboarding_task_template`                                                                                                                                                                                                       | **Tier 3 (rebuildable)** | Platform reference data;`compliance`-retained but re-seedable from `onboarding_task_template` seed — restore from backup or re-seed, whichever is faster. |

**Key-ring / KEK split across DR.** The DEK ciphertext rides in the Tier-1 PostgreSQL backup (§4.1); TODAY the wrapping KEK is a platform key the process holds from the environment or the deployment's secret manager (`M34_TENANT_KEK`, retired keys in `M34_TENANT_KEK_RETIRED`; ADR-0045), escrowed offline with the other backup secrets (§4.8.5) and never in the database or the backup; an HSM with a vendor backup procedure is TARGET (Security Hardening §4 / §8.4). A restore reunites ciphertext + KEK. A **destroyed** tenant's DEK is `NULL` in Tier-1 backups taken after Phase 3, once `tenant_key_ring` has been vacuumed (the UPDATE leaves the old tuple on its heap page until then) — no such backup resurrects the envelope-encrypted database columns. A backup taken before Phase 3 still holds the KEK-wrapped DEK, and the platform KEK survives the shred, so a pre-shred snapshot still decrypts until it ages out of retention: the local repo keeps 2 full sets, and the off-site repo (enabled in production per the owner) keeps 13 weekly fulls (about 91 days) plus noncurrent versions for up to 120 days after expiry (operator-set, unchecked), so a pre-shred snapshot can decrypt for up to about 7 months today. This is the cryptographic-shred property holding across DR (module spec §8.6) for post-shred backups and for those columns only: document objects are plaintext, so the DEK shred does not seal them, `--restore` can bring them back, and the off-site mirror's SSE-C key is a platform backup key, not the DEK, so the shred does not seal that copy either (Phase 2 row above, §4.2.2).

### 14A.2 Cryptographic Shred Worker — Recovery & Resumption

The `tenant.shred` worker executes a four-phase sequence (module spec §3.5 / §7.2). Recovery after a crash is governed **entirely** by the per-phase receipts in `tenant_key_destruction_log` — never by guesswork. The worker is idempotent: re-running it resumes from the last completed marker and skips completed phases. The operator's only job is to confirm the last marker and re-invoke.

| Phase             | Marker written to`tenant_key_destruction_log`                                                | Action                                                                                                                        | Recoverable after crash?                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Phase 1** | `module_erasers_complete`: one row written after every eraseFn has fired, carrying each receipt (rows-erased + sha256,**or** `refused_part_two_retention`) | every M4-registered eraseFn called (each deletes or redacts rows)                                                                                            | Re-runnable; rows already erased stay erased                                                                               |
| **Gate**    | `dek_destruction_aborted_part_two_retention` (only if any refusal)                           | abort before Phase 2 (objects kept) and Phase 3; re-defer tenant`destruction_pending → retained`                                                      | Yes — DEK preserved                                                                                       |
| **Phase 2** | `minio_scope_destroyed`                                                                      | per-tenant object-store scope destroyed (M1 helper; the receipt name keeps its historical `minio_` prefix)                    | Objects gone from the primary. They were plaintext, never sealed under the DEK (CW-AC-05). The off-site mirror (enabled in production per the owner) holds them SSE-C encrypted under one platform backup key, not the tenant's DEK, so Phase 3 seals none of them, and nothing deletes them there (§4.2.2); the second copy (not enabled in production) would receive the erasure on its next run |
| **Phase 3** | `deks_zeroized`                                                                              | DEK zeroed via`m34_destroy_tenant_key_ring` (`current_dek_kek_wrapped_ciphertext = NULL`, `prior_dek_versions` cleared) | **NO — irreversible boundary**                                                                      |
| **Phase 4** | `certificate_filed`                                                                      | M4 certificate finalized;`tenant_account.status → destroyed`; `m34.tenant.destroyed` outbox                              | Yes — idempotent certificate filing                                                                       |

**Resume procedure:**

```bash
# 1. Find the last completed phase for the tenant
psql -h chartwarden-db-01 -U postgres -d chartwarden -c "
SELECT destruction_certificate_id, destruction_phase, occurred_at
FROM tenant_key_destruction_log
WHERE organization_id = '<orgId>'
ORDER BY occurred_at DESC;
"

# 2. Re-invoke the worker (idempotent). It reads the markers and skips completed phases.
#    `deks_zeroized` absent   → safe to re-run end-to-end (rows an earlier attempt already erased stay erased).
#    `deks_zeroized` recorded → DATA ALREADY DESTROYED; re-run only files the Phase 4 certificate.
#
#    THERE IS NO CLI. Resume is the SAME platform-ops route that started the shred, re-posted with
#    the SAME destruction-certificate id:
curl -sf -X POST https://chartwarden-app-01:3000/api/v1/platform/tenants/<orgSlug>/shred \
  -H "authorization: Bearer <platform-ops session>" \
  -H "content-type: application/json" \
  -d '{"destructionCertificateId":"<the SAME certificate id as the original run>"}'
```

> **Two things an operator must know before re-posting.**
>
> **(a) There is no `resume-shred.ts`.** Earlier revisions of this runbook cited
> `packages/saas-tenant-platform/scripts/resume-shred.ts`; that file has never existed, and neither
> has the directory. The idempotency lives in the worker and its receipts, not in a separate script,
> so the route IS the resume mechanism.
>
> **(b) The re-post may silently no-op if the old job record is still in Valkey.** The enqueue uses
> a deterministic BullMQ `jobId` of `${tenantAccountId}+${destructionCertificateId}`
> (`shredJobId`, `jobs/index.ts`), which is exactly what makes a duplicate POST safe — and it also
> means BullMQ will refuse to add a second job under a jobId it still holds, including a *failed* or
> *completed* one inside its retention window. If the re-post returns a job id but the worker never
> runs, remove the stale record first and re-post:
>
> ```bash
> # Inspect, then remove, the retained job record for this shred
> redis-cli -h chartwarden-valkey-01 --scan --pattern 'bull:tenant.shred:*<destructionCertificateId>*'
> redis-cli -h chartwarden-valkey-01 DEL 'bull:tenant.shred:<tenantAccountId>+<destructionCertificateId>'
> ```
>
> Confirm the Phase markers again (step 1) before and after — they, not the queue, are the record of
> what has actually happened to the tenant's key material.

**The irreversible boundary is Phase 3.** Before Phase 3 a re-run completes cleanly, but Phase 1 has already deleted or redacted rows and Phase 2, if reached, has deleted the objects; only the DEK-sealed columns are still intact. After Phase 3, the DEK is gone; a Tier-1 backup restore of a post-Phase-3 backup cannot resurrect the envelope-encrypted database columns (a pre-shred snapshot still can until it ages out of retention, and document objects are plaintext on the primary and can come back from a copy, the off-site mirror's SSE-C copy included: Phase 2 row above, §4.2.2), and a Phase-4-only crash leaves you with destroyed data and an unfiled certificate — re-running files it.

**Eraser-refusal gate — do not override.** If any eraseFn returns `refused_part_two_retention` (a 42 CFR Part 2 record under a retention obligation, M4 D8), the worker aborts before Phase 2 (the objects are kept) and Phase 3, records refused-row counts on the destruction certificate, writes the `dek_destruction_aborted_part_two_retention` marker, and re-defers the tenant to `retained`. The DEK is **preserved** — it is the only key for the legally-retained Part 2 ciphertext. The daily `tenant.shred_eligibility_check` re-fires once the Part 2 obligation lapses. **An operator must never manually destroy the DEK to "finish" a shred the gate aborted** — that permanently destroys legally-retained Part 2 records and is a compliance violation, not a recovery action.

### 14A.3 Support-Session Forensic Reconstruction

When a surveyor, auditor, or court asks *"which ChartWarden engineer accessed patient X's chart, when, and under what authority?"*, the answer is reconstructed deterministically from three tables plus the M4 audit projection. No ChartWarden engineer can reach tenant PHI without either a support session or break-glass (module spec §7.4 / D21).

> **Column contract (verified against the live schema 2026-08-14).** `audit_event` has **no
> `patient_id`, no `occurred_at`, no `actor_membership_id` and no `action`** — the real columns are
> `created_at`, `actor_user_id`, `event_type`, `resource_kind`, `resource_id`, `context`. The patient
> is the `resource_id` of a row whose `resource_kind` is the patient-scoped aggregate, not a column
> of its own. `actor_kind` is the four-value enum `('user','system','integration',
> 'external_collaborator')` — `platform_ops_via_support_session` and `break_glass` are **not**
> members of it; the authority under which an access happened is carried by `event_type` and
> `context`, not by `actor_kind`. `support_session_event` is the table that does carry `patient_id`
> and `occurred_at`. Every statement below has been executed against a migrated database.

```sql
-- 1. Every bypass-authority PHI access in the window (the critical audit projection).
--    The AUTHORITY lives in event_type, not actor_kind:
--      m3.breakglass.access    — one resource read under an open emergency grant (§7.4, per access)
--      m3.breakglass.invoked   — the grant being opened
--      platform.bypass_invoked — an M34 platform-ops cross-tenant read (the M4 bypass auditor)
SELECT a.created_at, a.actor_user_id, a.event_type, a.resource_kind, a.resource_id,
       a.severity, a.context
FROM audit_event a
WHERE a.organization_id = '<organizationId>'
  AND a.severity = 'critical'
  AND a.event_type IN ('m3.breakglass.access', 'm3.breakglass.invoked', 'platform.bypass_invoked')
  AND a.created_at BETWEEN '<from>' AND '<to>'
ORDER BY a.created_at;

-- 2. Tie each platform-ops access to its session, and the session to the consent that authorized it.
--    Both joins carry organization_id: these tables are LIST-partitioned by it, so including it lets
--    the planner prune to the tenant's partition instead of scanning every tenant's.
SELECT s.id AS session_id, s.started_at, s.expires_at, s.actor_membership_id,
       e.patient_id, e.occurred_at, e.event_kind, e.resource_kind, e.resource_id,
       g.id AS grant_id, g.grant_reason, g.scope, g.grantor_membership_id
FROM support_session_event e
JOIN support_session s       ON s.id = e.support_session_id
                            AND s.organization_id = e.organization_id
JOIN support_consent_grant g ON g.id = s.support_consent_grant_id
                            AND g.organization_id = s.organization_id
WHERE e.patient_id = '<patientId>'
  AND e.occurred_at BETWEEN '<from>' AND '<to>'
ORDER BY e.occurred_at;

-- 3. The break-glass path has its own register (no support session exists for it). `cosigned_by` is
--    the second person when the tenant set `breakglass_cosign_required`; a CHECK constraint
--    (bge_cosigner_distinct) guarantees it is never the invoker.
SELECT b.id, b.actor_user_id, b.cosigned_by, b.target_patient_id, b.reason,
       b.status, b.started_at, b.expires_at
FROM break_glass_event b
WHERE b.target_patient_id = '<patientId>'
  AND b.started_at BETWEEN '<from>' AND '<to>'
ORDER BY b.started_at;
```

**Reading the result:** the join proves, for every access, that (a) a tenant compliance officer issued a consent grant, (b) the grant was on file at session start, and (c) the actor on the session was distinct from the grantor (D16). The M4 audit row carries the resource body; the `support_session_event` row carries the PHI-free access metadata. A Part 2-heightened session (module spec §7.4 step 4a) shows `severity=critical` with the Part 2 marker and **no** write events — support over Part 2 patients is read-only.

**Post-shred reconstruction.** The forensic metadata survives a tenant shred: `audit_event`, `support_session`, `support_session_event`, and `support_consent_grant` are `compliance`-retained (7 yr) and reference patients by FK only (§14A.1 / §8.4 of the spec). So even after the patient's PHI body is cryptographically inaccessible, the disclosure-accounting story — who touched what, when, under whose consent — remains fully reconstructable for the full retention window. The break-glass path (no-consent emergency, D21) is **not** an `actor_kind` — it appears as `event_type='m3.breakglass.access'` at `severity='critical'` in `audit_event`, with its own row in `break_glass_event` (query 3 above), and is reviewed by the compliance officer within 24 h (Ops Runbook break-glass procedure).

---

## 15. Appendix A — Quick Reference Cards

### 15.1 SEV-1 First 15 Minutes

```
□ Acknowledge alert
□ Open incident channel (Slack #incident-NNN)
□ Verify scope: what's actually down?
□ Open status page: "Investigating <component>"
□ Activate relevant kill switches if external dependency
□ Page on-call backup if needed
□ Tell customers what you know (even if just "we are investigating")
□ Start incident timeline doc
```

### 15.2 PostgreSQL Primary Down — Decision Tree

```
PG primary unreachable for 5 min?
├── Yes → Can replica be promoted? (check lag, integrity)
│        ├── Yes → Execute §6.1 procedure
│        └── No → Go to §7.1 PITR from backup
└── No → Wait + investigate; reclassify if recovers
```

### 15.3 Ransomware Indicators — Don't Touch Anything

```
Ransom note found OR mass encryption alerts
│
└── 1. Isolate affected hosts (disconnect network — DON'T shut down)
    2. Page IC + compliance counsel
    3. Verify off-site backups intact and unaffected
    4. DO NOT pay ransom
    5. Preserve forensic state
    6. Plan restore from known-clean backup point
```

### 15.4 PHI Exposure Suspected — First Actions

```
PHI exposure suspected
│
├── Contain: lock affected accounts, revoke sessions
├── Preserve: snapshot logs, audit, sessions
├── Notify: IC + Compliance Officer + counsel within 1 hour
├── Document: what, when, who, scope
├── Assess: 4-factor risk assessment (§9.3)
└── Decide: breach notification yes/no within 24 hours
```

---

## 16. Appendix B — Glossary

| Term                  | Definition                                                                    |
| --------------------- | ----------------------------------------------------------------------------- |
| **RTO**         | Recovery Time Objective — how quickly service is restored after failure      |
| **RPO**         | Recovery Point Objective — maximum acceptable data loss measured in time     |
| **PITR**        | Point-In-Time Recovery — restoring database to a specific timestamp          |
| **WAL**         | Write-Ahead Log — PostgreSQL's transaction log used for replication and PITR |
| **BCP**         | Business Continuity Plan — keeping operations running through disruption     |
| **DR**          | Disaster Recovery — restoring after major failure                            |
| **SEV-1/2/3/4** | Severity classification — see §2.3                                          |
| **IC**          | Incident Commander — single decision-maker during incident                   |
| **BAA**         | Business Associate Agreement — HIPAA contract with vendor handling PHI       |
| **PHI**         | Protected Health Information per HIPAA                                        |
| **MAC**         | Medicare Administrative Contractor — processes Medicare claims               |
| **IPU**         | Inpatient Unit — hospice inpatient setting under CoP 418.108/110             |
| **NOE**         | Notice of Election — hospice enrollment filing required within 5 days        |
| **CTI**         | Certification of Terminal Illness — required for hospice election            |
| **CoP**         | Conditions of Participation — CMS requirements for hospice agencies          |
| **HQRP**        | Hospice Quality Reporting Program                                             |
| **HOPE**        | Hospice Outcomes & Patient Evaluation — current assessment tool              |

---

## Appendix C — Module 33 (Reporting & Dashboards) DR Addendum

Module 33 is classified **Tier 3 — Revenue & Reporting** (§3.1): **24 hr RTO / 1 hr RPO** internal, **48 hr RTO / 4 hr RPO** customer-committed (§3.4). Loss impedes billing/reporting but **not clinical care** — M33 holds no source-of-truth patient data and reads exclusively from the hot-standby replica.

**No restore-critical PHI.** M33's only first-class state is **tenant config**: report definitions, saved views, schedules, and shares. Everything else is **derived and re-buildable**:

- **Materialized views are NOT backed up as data.** Each MV re-seeds from its migration DDL (`packages/db/migrations`, M33-owned tables) and then re-refreshes via `packages/reporting/src/refresh` from the owner-module outbox streams (operational retention class, ~90 days). After a restore, run the migration to re-create the MV shells, then trigger a full refresh; the MVs converge to current within one refresh cycle.
- **Run history** (`report_run`, `report_schedule_run`) and **tile cache** (`dashboard_tile_cache`) are operational, not authoritative — a lost row simply re-runs on the next cron tick or re-populates on next read. They are excluded from RPO accounting.
- **`report_drilldown_audit`** is the one exception: it is **compliance retention class** (6-year HIPAA §164.530(j) / 7-year survey floor, strictest wins) and rides the standard encrypted-backup path with the rest of the audit estate, **not** the disposable reporting tier.

**Freshness SLO caveat.** Although M33 is care-non-critical, its **freshness SLO** is part of the operational definition of "running normally" because M30 (HQRP) measure exposure and survey-readiness dashboards fan out through M33. A recovered-but-stale M33 (replica lag or un-refreshed MVs) is a degraded state surfaced to admins even when the RTO clock has stopped — see the OPS_RUNBOOK M33 replica-lag / MV-refresh procedures.

**Recovery sequence (Tier 3 window):** (1) restore tenant config from the primary backup, (2) re-run M33 MV migrations to re-create MV shells, (3) trigger a full MV refresh (replays from owner-module outbox), (4) confirm replica lag inside the freshness SLO, (5) re-enable scheduled-report cron (in-flight runs that failed mid-incident retry on their next scheduled tick — at-most-once per `(schedule_id, scheduled_for)` prevents duplicates).

---

**End of CHARTWARDEN_DR_BCP v0.1.**

<!-- verified-against: 6a6eb454a12a · 2026-08-14 -->
