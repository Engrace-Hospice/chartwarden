# ChartWarden — Operations Runbook

> **Legacy infrastructure names (pending rename).** Production still runs the Postgres database `wardenx` (and the `wardenx-*` volumes and nginx sites, `wardenx.chartwarden.cloud` hosts). Where this document says `wardenx` for such a resource it is the live legacy name, not the product name; it is renamed in the infra windows of `deploy/production/INFRA_RENAME_RUNBOOK.md`.

**Document ID:** CHARTWARDEN_OPS_RUNBOOK
**Status:** v0.1
**Owner:** Fabrice V. Adjam (Engineering)
**Companion to:** CHARTWARDEN_ARCHITECTURE v0.12 (file `CHARTWARDEN_ARCHITECTURE_v0_11.md`), CHARTWARDEN_SYSTEM_DESIGN v0.3, CHARTWARDEN_DR_BCP v0.1
**Review cadence:** Quarterly minimum; updated continuously as procedures evolve
**Last reviewed:** 2026-06-08

**Scope distinction:** This document covers **routine operations** and **degraded-but-not-broken** scenarios. Catastrophic scenarios (DB primary loss, ransomware, regional disaster) are in CHARTWARDEN_DR_BCP. The dividing line: if it's a SEV-1 in DR_BCP §2.3, look in DR_BCP first; if it's SEV-2/3/4 or planned work, look here.

---

## 1. Purpose & Scope

### 1.1 What This Document Is

The Ops Runbook is the operator's daily reference. It contains:

- Step-by-step procedures for every routine operational task
- Concrete commands, not abstract guidance
- Decision trees for common degraded scenarios
- Schedules and cadences for recurring work
- Pre/post checklists for changes
- Tuning guidance for monitoring and alerting

It is written so that any qualified engineer can execute the procedures, not only the original author. This is a deliberate hedge against single-point-of-failure operator dependency.

### 1.2 What This Document Is Not

- **Architectural reference** — see CHARTWARDEN_ARCHITECTURE
- **Runtime design** — see CHARTWARDEN_SYSTEM_DESIGN
- **Catastrophic incident response** — see CHARTWARDEN_DR_BCP
- **Security threat model** — see CHARTWARDEN_SECURITY_HARDENING
- **Vendor contract details** — see CHARTWARDEN_INTEGRATIONS
- **Module implementation specs** — see `docs/modules/<NN-name>/SPEC.md`

### 1.3 Conventions

- Commands shown for production unless explicitly marked DEV
- VM names use the convention in CHARTWARDEN_SYSTEM_DESIGN §2.2 (`chartwarden-app-01`, `chartwarden-db-01`, etc.)
- "Operator" refers to the engineer executing the procedure
- "On-call" refers to whoever is currently designated to receive alerts
- All times are operator's local timezone unless explicitly UTC

---

## 2. Operational Governance

### 2.1 On-Call Model

| Phase | Primary | Secondary |
|---|---|---|
| Engrace-only (current) | Fabrice 24/7 | None (acknowledged SPOF; see DR_BCP §2.1) |
| 2-3 tenants | Fabrice 8 AM – 8 PM; contracted relief 8 PM – 8 AM | Cross-coverage with relief |
| 4+ tenants | Formal rotation, 2-engineer minimum | — |

### 2.2 On-Call Responsibilities

When on-call:

- Maintain a working laptop with VPN access reachable within 5 minutes
- Phone on-person, with PagerDuty (or equivalent) ringer-override configured
- Internet access (home + mobile hotspot fallback)
- Annual NDA-signed handoff log for off-week summaries

When going on-call (start of shift):

- Review the on-call dashboard for open incidents
- Read recent post-incident reviews if any in the past two weeks
- Note any scheduled maintenance windows in your shift
- Acknowledge handoff from outgoing on-call

When going off-call (end of shift):

- Update handoff log with: open incidents, watch items, customer commitments made, vendor escalations in progress

### 2.3 Maintenance Windows

| Window | Day/time | Used for |
|---|---|---|
| **Routine maintenance window** | Sunday 02:00 – 04:00 local | Non-disruptive deploys, certificate renewals, vacuum analyzes |
| **Major change window** | Sunday 02:00 – 06:00 local (scheduled in advance) | Schema migrations, infra changes, planned failover drills |
| **Emergency maintenance** | Anytime (rare) | Critical security patches, urgent bug fixes |

Maintenance windows announced to customers ≥ 7 days in advance via status page + email; emergency maintenance announced as soon as practicable.

---

## 3. Operational Cadences

### 3.1 Daily

| Time | Task | Owner |
|---|---|---|
| 08:00 | Review overnight alerts and dismiss noise | On-call |
| 08:30 | Check backup job status (pgBackRest, off-site object mirror, the `object-copy` second copy once enabled, PBS) — all green? | On-call |
| 09:00 | Review SEV-3 and SEV-4 incidents from prior 24 hr | On-call |
| 17:00 | End-of-day check — any open watch items? | On-call |
| Continuous | Respond to alerts | On-call |

### 3.2 Weekly

| Day | Task | Owner |
|---|---|---|
| Monday | Review prior week's incidents; categorize for trends | On-call |
| Monday | Patch review — any CVE patches needed in next deploy? | Engineering |
| Wednesday | Capacity check — VM resource utilization trend | On-call |
| Friday | Pre-weekend checklist — any deploys/changes scheduled? Defer if not necessary | On-call |
| Sunday 02:00 | Routine maintenance window (auto: PG full backup; vacuum; lifecycle policies) | Automated |

### 3.3 Monthly

| Date | Task | Owner |
|---|---|---|
| 1st | Monthly restore drill (DR_BCP §8.2) | On-call |
| 1st | Cost watch — Anthropic spend, Twilio spend, Postmark spend reviewed against budget | Engineering |
| 1st | Partition rotation verification — next 3 months of partitions exist for all partitioned tables | Engineering |
| 5th | Alert fatigue review — which alerts fired most often? Retune. | On-call |
| 10th | Tenant census report to compliance — active orgs, active CCNs, active users | Compliance |
| 15th | Dependency update review — Renovate PRs reviewed and merged | Engineering |
| 20th | Backup restoration verification — random sample of restored object-store objects | On-call |
| 25th | Audit log review — sample of high-risk events (admin actions, PHI exports, RLS denials) | Compliance |
| End of month | Closeout — incident summary; SLO measurement | Engineering |

### 3.4 Quarterly

| Quarter month | Task | Owner |
|---|---|---|
| Q-month 1 | Failover drill (DR_BCP §8.3) | On-call |
| Q-month 1 | Access review — terminated users, role changes, dormant accounts | Compliance |
| Q-month 2 | Vendor BAA status review — renewals approaching, terms current | Compliance |
| Q-month 2 | Cost analysis — actual vs budget, variance review | Engineering |
| Q-month 3 | Pen test (when in place — Phase 2) | External vendor |
| Q-month 3 | Security patch backlog review | Engineering |

### 3.5 Annual

| Month | Task | Owner |
|---|---|---|
| January | HIPAA Security Risk Analysis (mandatory) | Compliance + contracted assessor |
| March | Annual full DR exercise (DR_BCP §8.4) | Engineering + contracted assistance |
| June | Insurance renewal — cyber, E&O, general liability | Operations |
| August | Policy review — every ChartWarden policy reviewed for currency | Compliance |
| October | Encryption key rotation (production data keys) | Engineering |
| December | Year-end audit log retention compliance verification | Compliance |
| Floating | Incident-response tabletop drill (DR_BCP §8.6; kit: `docs/runbooks/incident-response-drill.md`) — not yet run | Security officer |
| Floating | SOC 2 audit (when sought — Phase 3) | External auditor |
| Floating | HITRUST audit (when sought — future) | External auditor |

---

## 4. Deployment Operations

### 4.1 Pre-Deploy Checklist

For every deploy, however small:

- [ ] Code merged to `main` (no direct deploys from branches)
- [ ] All CI checks green — what `ci.yml` **actually** runs: build, `arch:fitness` (read the gate chain from `package.json`, never from prose),
      unit/integration tests, the live-DB jobs (`rls-live`, `lifecycle-live`, the per-module
      matrix), and the `e2e` job (a real Chromium against a migrated + seeded full stack: 18
      critical-workflow specs and the 12 axe-core WCAG 2A/AA assertions that are the repo's only
      automated accessibility coverage outside the lint rules — 12 scans against 290 registered
      screens, so read that as a smoke test, not as coverage). **Lint is BLOCKING** (F-011/#33):
      `ci.yml` runs `bun run lint` as an ordinary step and `scripts/__tests__/lint-gate.test.ts`
      asserts it stays that way, so the check mark can be trusted. This bullet previously said
      `continue-on-error: true`; that was true until #33 and told operators to distrust the repo's
      main automated a11y control.
- [ ] SBOM produced — `deploy.yml`'s `release` job runs `syft` over each published image (SPDX JSON),
      uploads both as workflow artifacts (90-day retention) and attaches them to the images as cosign
      attestations. The attestation is the copy that matters: an SBOM that lives only in an Actions run
      expires with the run and cannot be fetched from the host running the image.
- [ ] Image vulnerability scan green — Trivy scans both images and **HIGH/CRITICAL fail the release**.
      The only way past is an entry in `.trivyignore.yaml`, which must carry a statement and an
      unexpired date within 90 days (`arch:vuln-allowlist`, in `arch:fitness`). There is no severity
      threshold to turn down.
- [ ] Container images signed with cosign — keyless (Fulcio/Rekor), over the **digest**, with the
      release job verifying its own signatures before the deploy job runs. `deploy.sh` verifies again on
      the VPS against a pinned workflow identity and pins `.env.production` to the verified digest.
      (F-040/#100.)
- [ ] Migration files reviewed (if present): forward-only? two-phase pattern if breaking?
- [ ] Feature flags: any new flags? Default values set? Documented in `docs/feature-flags/`? (**directory does not exist** — flags are currently documented only in the M34 admin surface and the seed)
- [ ] Customer-facing change? If so, customer communication drafted
- [ ] Maintenance window if needed (DB schema change, breaking API change)
- [ ] Status page maintenance announcement scheduled if needed
- [ ] Rollback plan documented in PR (every PR has a "How to roll this back" line)
- [ ] On-call awareness — operator briefed if not the same person

### 4.2 Standard Deploy Procedure (Blue-Green)

```bash
# 1. Pre-flight: verify CI artifacts
gh run list --workflow=ci.yml --status=success --limit=1
# Verify the SHA you intend to deploy

# 2. Verify image signature and SBOM (F-040/#100 — real, not aspirational)
#    The identity is the assertion: not "signed by someone with a key" but "built by THIS repo's
#    deploy.yml on this ref, per GitHub's OIDC issuer". A signature from any other workflow, repo,
#    branch or actor fails here — which is what makes this worth running while `main` still has no
#    branch protection (#16).
cosign verify ghcr.io/engrace-hospice/chartwarden:sha-<sha> \
  --certificate-identity \
    "https://github.com/Engrace-Hospice/chartwarden/.github/workflows/deploy.yml@refs/heads/main" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com"

#    The SBOM travels with the image as an attestation:
cosign verify-attestation --type spdxjson ghcr.io/engrace-hospice/chartwarden:sha-<sha> \
  --certificate-identity \
    "https://github.com/Engrace-Hospice/chartwarden/.github/workflows/deploy.yml@refs/heads/main" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  | jq -r '.payload | @base64d | fromjson | .predicate.name'

#    `deploy.sh` does the same verification automatically and then pins `.env.production` to the
#    digest cosign returned, so the pull cannot resolve the tag to anything else. Run the above by
#    hand only when deploying outside the workflow, or when answering "what is actually running?".

# 3. Pull image to all app VMs (parallel; doesn't impact running traffic)
#    NOTE the real image name is ghcr.io/<repository_owner>/chartwarden (deploy.yml's metadata-action),
#    NOT ghcr.io/chartwarden/backend. Tags are `sha-<full-sha>` and `latest` on the default branch.
for vm in chartwarden-app-01 chartwarden-app-02; do
  ssh $vm "docker pull ghcr.io/<owner>/chartwarden:sha-<sha>" &
done
wait

# 4. Start new (green) containers alongside existing (blue) on each app VM
for vm in chartwarden-app-01 chartwarden-app-02; do
  ssh $vm "docker run -d \
    --name chartwarden-backend-green \
    --network chartwarden \
    --env-file /etc/chartwarden/.env \
    -p 3000:3000 \
    ghcr.io/<owner>/chartwarden:sha-<sha>"
done

# 5. Wait for health on green
for vm in chartwarden-app-01 chartwarden-app-02; do
  until curl -sf https://$vm:3000/ready; do
    sleep 5
    echo "Waiting for green health on $vm"
  done
done

# 6. Add green to load balancer at 5% weight
ssh chartwarden-edge-01 "/etc/chartwarden/lb-cli weight green 5"
sleep 60
# Watch for error spike — if any, abort

# 7. Ramp: 5% → 25% → 50% → 100% over 5 minutes
for w in 25 50 100; do
  ssh chartwarden-edge-01 "/etc/chartwarden/lb-cli weight green $w"
  sleep 90
  # Watch for error spike
done

# 8. Cut blue to 0%
ssh chartwarden-edge-01 "/etc/chartwarden/lb-cli weight blue 0"

# 9. Verify no traffic going to blue
ssh chartwarden-edge-01 "/etc/chartwarden/lb-cli show"

# 10. Hold blue containers running for 1 hour (rollback window)
# After 1 hour with no rollback need:
for vm in chartwarden-app-01 chartwarden-app-02; do
  ssh $vm "docker stop chartwarden-backend-blue && docker rm chartwarden-backend-blue"
  ssh $vm "docker rename chartwarden-backend-green chartwarden-backend-blue"
done
# Now what was green is blue, ready for next deploy
```

**During deploy, watch:**

- Error rate on Grafana System Health dashboard
- p95 latency on backend
- Any new Sentry issues
- Customer-impacting alerts

### 4.3 Post-Deploy Verification

Within 15 minutes of deploy completion:

- [ ] `/health` and `/ready` returning 200 on all instances
- [ ] `/version` returns the expected new SHA — `curl -sf https://$vm:3000/version` should answer
      `{"version":"<ref>","gitSha":"<full sha>","buildTime":"…"}`. It reads `APP_VERSION` /
      `GIT_SHA` / `BUILD_TIME`, which `deploy.yml` injects as Docker build args (AD-05). A response
      of `{"version":"dev","gitSha":"unknown"}` means the image was built outside that pipeline —
      treat it as an unidentified build and do not promote it.
- [ ] Sample API endpoint succeeds (typically: list patients for Engrace) — manual curl
- [ ] No new Sentry issues at error rate > pre-deploy baseline
- [ ] Latency p95 within ± 20% of pre-deploy
- [ ] DB connections at normal level (no leak from new code)
- [ ] BullMQ workers connected, processing jobs

Within 1 hour:

- [ ] No customer reports of degradation
- [ ] Synthetic monitoring tests passing
- [ ] Audit log shows expected event volume
- [ ] Tenant-specific smoke (Engrace login + draft an encounter)

### 4.4 Rollback Procedure

Triggers for immediate rollback:

- Error rate > 5% sustained for > 5 minutes
- p99 latency > 2× baseline sustained for > 5 minutes
- New SEV-1 or SEV-2 incident traced to deploy
- Critical regression discovered by customer

> **Today's rollback (single-host stack).** The commands below are the multi-VM target: `chartwarden-edge-01`, `lb-cli` and
> blue/green containers do not exist. Production rolls back by running **Release and deploy** manually from the commit to
> restore, or by running `deploy/production/deploy.sh` with the previous immutable `sha-` image tags (never `:latest`); see
> `deploy/production/README.md`, "Rolling back". Migrations are forward-only: `deploy.sh` restores the previous release
> automatically after a failed deploy only over `-- compat: expand` migrations and otherwise holds (exit 75) for an operator, so
> a rollback after a contract migration is an operator decision (README, "Rollback and migrations"). **That hold covers only the
> migrations the image being deployed still has pending: a manual redeploy of the previous image onto a schema a newer release
> already advanced holds nothing.** Before a manual rollback read the ledger (`_chartwarden_migration`) and the `-- compat:`
> headers of the migrations the bad release applied. During an incident,
> preserve the evidence first (container logs, image digests, the rows or documents involved): a rollback recreates the
> api, worker and web containers. The 5-minute target below is the target topology's and has not been measured here.

```bash
# 1. Re-weight to previous version
ssh chartwarden-edge-01 "/etc/chartwarden/lb-cli weight blue 100; /etc/chartwarden/lb-cli weight green 0"

# 2. Verify traffic shifted
ssh chartwarden-edge-01 "/etc/chartwarden/lb-cli show"

# 3. Status page update if customer-impacting
# "Rolled back recent deploy due to <description>. Investigating."

# 4. Stop green containers
for vm in chartwarden-app-01 chartwarden-app-02; do
  ssh $vm "docker stop chartwarden-backend-green && docker rm chartwarden-backend-green"
done

# 5. File rollback incident report
# Document: what broke, how detected, why CI didn't catch it
```

**Rollback time target: < 5 minutes from decision to fully rolled back.**

### 4.5 Hot-fix Deploy Procedure

For SEV-1 or SEV-2 bugs requiring immediate fix:

1. Branch from current production SHA: `git checkout -b hotfix/sev1-<short>`
2. Apply minimum change
3. Write or update a test that catches the bug
4. Push branch; trigger CI
5. If CI green, fast-track review by another engineer (or self-review with explicit acknowledgment) — production hotfix log entry mandatory
6. Merge to `main`
7. Deploy via standard procedure with **shorter ramp times** (5% → 50% → 100% over 3 minutes for established fixes)
8. Document hot-fix in incident retrospective

**If no second engineer available for review (solo dev case):** document the explicit self-review in the PR description: what the bug was, what test catches it, why this fix is correct, what could go wrong. This is a known weakness of solo-dev model and is reviewed in postmortems.

### 4.6 Database Migration Deploy

Migrations follow the **two-phase pattern** for breaking changes (Architecture v0.9 §25.12). Procedure:

**Compatibility contract (#861).** Every migration from `1288` on declares `-- compat: expand` (the previous
release still runs on the new schema) or `-- compat: contract` in its header. `bun run arch:migration-compat`
(in `arch:fitness`) rejects a missing declaration and an `expand` claim that contains obviously contracting DDL
(DROP, RENAME, ALTER ... TYPE, SET NOT NULL or ADD ... NOT NULL without a default, and similar). The check is a
conservative text heuristic. It cannot see semantic changes, so declare `contract` when in doubt. The production
`deploy.sh` restores the previous release after a failed deploy only when every migration it applied is a checked
`expand`. Otherwise it halts with exit 75 and restarts nothing. The operator procedure for that halt is in
`deploy/production/README.md`, under "When a deploy halts for an operator decision".

#### Phase N — Additive migration

```bash
# 1. Review migration in PR
# Verify it's additive: adds columns/tables, no DROP, no RENAME of existing columns.
# Declare it `-- compat: expand`; the Phase N+2 cleanup migration is `-- compat: contract`.

# 2. Take pre-migration backup
ssh chartwarden-db-01 "sudo -u postgres pgbackrest --stanza=chartwarden --type=incr --tag=pre-migration-<sha> backup"

# 3. Run migration against primary
# scripts/db/migrate.ts is the real production migration path (TASK-040E, OPS-016) — a
# checksum-tracked, idempotent runner over packages/db/migrations/*.sql. The per-deploy step
# uses --strict --schema-only (db:migrate:deploy): apply pending migrations and hard-fail on any
# checksum drift, without touching the chartwarden_app LOGIN/password/BYPASSRLS state (that's a
# one-time/rotation-only step — see the file header). Requires a superuser/owner connection: the
# migration files themselves CREATE EXTENSION / CREATE ROLE / own tables.
DATABASE_ADMIN_URL=postgres://chartwarden_admin:<pass>@chartwarden-db-01/wardenx \
  bun run db:migrate:deploy

# 4. Verify migration applied
psql -h chartwarden-db-01 -U postgres -d wardenx -c "SELECT * FROM _chartwarden_migration ORDER BY applied_at DESC LIMIT 5;"

# 5. Deploy new backend (with code that dual-writes old + new columns if applicable)

# 6. Let dual-write run for ≥ 1 week to surface any issues

# 7. Backfill script if needed
# NOT IMPLEMENTED — there is no `packages/db/scripts/` directory and no backfill harness.
# Write the backfill as a one-off under `scripts/db/` (where `migrate.ts` and `seed.ts` live) and
# run it with `bun run scripts/db/<name>.ts`; delete it once applied.
```

#### Phase N+1 — Switch reads

Deploy new backend that reads from new column/table; old column still written but no longer read.

#### Phase N+2 — Cleanup

```bash
# Migration removes old column/table
# Only run after confirming no code reads the old column
# Verify with grep + canary monitoring
```

### 4.7 Deploy Cadence Targets

| Type | Target cadence |
|---|---|
| Routine backend deploys | 1-3 per week during active development; daily acceptable |
| Frontend-only deploys | Anytime; usually daily |
| Schema migrations | At most weekly; coordinated with backend deploys |
| Infrastructure changes | Maintenance window only |
| Security patches | Within 72 hours of CVE publish for critical; 7 days for high; 30 days for medium |

---

## 5. Database Operations

### 5.1 Routine Maintenance

#### 5.1.1 Autovacuum Configuration

```ini
# postgresql.conf
autovacuum = on
autovacuum_max_workers = 4
autovacuum_naptime = 30s
autovacuum_vacuum_threshold = 50
autovacuum_vacuum_scale_factor = 0.1
autovacuum_analyze_threshold = 50
autovacuum_analyze_scale_factor = 0.05

# Aggressive on hot tables
ALTER TABLE audit_event SET (autovacuum_vacuum_scale_factor = 0.05);
ALTER TABLE encounter SET (autovacuum_vacuum_scale_factor = 0.05);
ALTER TABLE message SET (autovacuum_vacuum_scale_factor = 0.05);
ALTER TABLE outbox_event SET (autovacuum_vacuum_scale_factor = 0.02);
```

#### 5.1.2 Weekly VACUUM Window

Sunday maintenance window:

```bash
# Targets: heavily-updated tables not adequately handled by autovacuum
ssh chartwarden-db-01 "psql -U postgres -d wardenx <<EOF
VACUUM (ANALYZE, VERBOSE) outbox_event;
VACUUM (ANALYZE, VERBOSE) session;
VACUUM (ANALYZE, VERBOSE) idempotency_key;
EOF"
```

#### 5.1.3 Reindex Monthly

```bash
# Reindex bloated indexes during maintenance window
# Detect bloated indexes:
psql -U postgres -d wardenx -c "
SELECT schemaname, tablename, indexname,
       pg_size_pretty(pg_relation_size(indexrelid)) as size
FROM pg_stat_user_indexes
WHERE pg_relation_size(indexrelid) > 100*1024*1024  -- > 100MB
ORDER BY pg_relation_size(indexrelid) DESC;"

# Reindex specific index (concurrent to avoid lock):
psql -U postgres -d wardenx -c "REINDEX INDEX CONCURRENTLY audit_event_org_created_idx;"
```

### 5.2 Partition Management

#### 5.2.1 Partitioned Tables Inventory

> **Do not hand-maintain this list — derive it.** The table below was wrong in 5 of its 9 rows for
> most of this document's life: `encounter`, `message` and `feature_flag_evaluation` are not
> partitioned at all, `encounter_note` does not exist as a table, `claim` is LIST(`provider_entity_id`)
> with **no** RANGE sub-partition, and `hope_assessment` is RANGE **`target_date`**, not `created_at`.
> There are **59** partitioned tables, not 9. Get the live inventory from the catalog:
>
> ```sql
> SELECT c.relname AS table_name,
>        CASE p.partstrat WHEN 'r' THEN 'RANGE' WHEN 'l' THEN 'LIST' WHEN 'h' THEN 'HASH' END AS strategy,
>        (SELECT string_agg(a.attname, ', ' ORDER BY k.ord)
>           FROM unnest(p.partattrs) WITH ORDINALITY AS k(attnum, ord)
>           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum) AS partition_key
> FROM pg_partitioned_table p
> JOIN pg_class c     ON c.oid = p.partrelid
> JOIN pg_namespace n ON n.oid = c.relnamespace
> WHERE n.nspname = 'public'
> ORDER BY 1;
> ```

The operationally significant ones — the high-volume RANGE-by-time tables whose partitions must keep
being created (verified against the catalog 2026-08-14):

| Table | Partition by | Cadence | Retention |
|---|---|---|---|
| `audit_event` | RANGE `created_at` | Monthly | Per retention class (Architecture §24) |
| `evv_event` | RANGE `event_at` | Monthly | Per state retention |
| `administration_record` | RANGE `administered_at` | Monthly | 7 years |
| `medication_order` | RANGE `created_at` | Monthly | 7 years |
| `order_record` | RANGE `created_at` | Monthly | 7 years |
| `clinical_assessment` | RANGE `captured_at` | Monthly | 7 years |
| `hope_assessment` | RANGE `target_date` | Annually | 7 years (ADR-0004; **not** 6) |
| `visit` | RANGE `service_date` | Monthly | Per state retention |
| `document_access_log` | RANGE `accessed_at` | Monthly | Per retention class |
| `consent_eval_audit` | RANGE `evaluated_at` | Monthly | Per retention class |
| `extraction_job` | RANGE `queued_at` | Monthly | 30 days |
| `ai_invocation` | RANGE `invoked_at` | Monthly | Per AI-governance retention |

LIST-partitioned tables (`claim`, `medicaid_claim*`, the `cap_*` lines, `*_state_history`, the M34
`*_job_event` tables) partition by tenant or period key, not by time — their partitions are created
by the write path that first needs them, not by a time-based rotation.

#### 5.2.2 Partition Rotation Job

**Status: implemented** (F-033 / #93). `platform.partition_rotate` runs at 03:10 on the **1st, 8th and
15th** of each month and keeps the current + **3** following months of partitions created for every
time-RANGE-partitioned table. Three ticks rather than one because the work is a no-op once the window is
covered — a single monthly tick is one restart away from being no job at all.

**Correction — this section previously described the wrong failure.** It said a table with no partition
covering `now()` "rejects the INSERT outright … a write-path outage". That is true of a partitioned table
with no DEFAULT partition. **All 43 of these tables have one**, so what actually happens is quieter and
harder to recover from:

1. the write **succeeds**, landing in the DEFAULT partition — no error, no alert, nothing to notice;
2. the table keeps working, unpruned and progressively slower, for as long as nobody looks;
3. and the repair becomes impossible without downtime, because PostgreSQL refuses to create a partition
   overlapping rows already in DEFAULT:
   `updated partition constraint for default partition "…_default" would be violated by some row`.
   Fixing it then means moving rows out of DEFAULT under an `ACCESS EXCLUSIVE` lock on a table that has
   been absorbing writes for however long it took to notice.

That is why the alert to care about is not headroom, it is **DEFAULT occupancy**. Headroom is
self-healing; occupancy is not, and every hour of delay lengthens the eventual lock.

The old prose also said there were **55** creator functions. There are **53** — 40 date-keyed plus 13
uuid-keyed (the LIST-partitioned `cap_*` / `claim` / `medicaid_*` / `validation_*` / `rb_day` tables,
whose partitions the write path creates on demand). Neither number was ever authoritative: the count that
matters is what `pg_catalog` reports, which is what the job reads.

##### What runs

| | |
|---|---|
| Job id | `platform.partition_rotate` (allowlisted for `withPlatformContext`) |
| Queue | `platform.partition-rotate` |
| Cron | `10 3 1,8,15 * *` |
| SQL | `rotate_time_partitions(int)` · `time_partition_coverage()` (migration `0224_partition_rotation.sql`) |
| Code | `apps/backend/src/bootstrap/jobs/partition-rotation.ts` |
| Proof | `bun run test:partition-rotation:live` — runs in the `migration-gate` CI job |

Both SQL functions discover their work from `pg_catalog`; **nothing carries a table list.** A migration
that adds a time-RANGE partitioned table is picked up on the next tick with no code change — and if it
ships without a creator function, the live suite fails in CI (`no_creator`), which is the check
`arch:fitness` cannot make because it runs without a database.

##### Running it by hand

```sql
-- Rotate now (idempotent — every creator is CREATE TABLE IF NOT EXISTS, so re-running costs nothing).
SELECT * FROM rotate_time_partitions(3);
```

`status` is one of:

| `status` | Meaning | Action |
|---|---|---|
| `ok` | window already covered | none |
| `created` | partitions were added | none |
| `blocked` | the creator refused — almost always rows already in DEFAULT | **manual repair, see below** |
| `no_creator` | time-RANGE partitioned, nothing can extend it | needs a migration adding a `create_*_partition(date)` |

```sql
-- Health, worst first. `default_occupied` is the one that should page someone.
SELECT table_name, covered_through, months_headroom, default_occupied, has_creator
FROM time_partition_coverage()
ORDER BY default_occupied DESC, months_headroom ASC;
```

##### Alerts

Scraped from `/metrics` on every replica, read fresh on each scrape (`-1` = not measured):

| Metric | Fires when | Severity |
|---|---|---|
| `chartwarden_partition_default_occupied_tables` | `> 0` | **SEV-2** — not self-healing; repair cost grows with delay |
| `chartwarden_partition_missing_creator_tables` | `> 0` | SEV-3 — needs a migration |
| `chartwarden_partition_min_headroom_months` | `<= 1` for two consecutive ticks | SEV-3 — the rotation job is probably not running |

##### Recovering a `blocked` table

Rotation cannot fix this; it is a data-movement job. Take a maintenance window sized to the DEFAULT
partition, and in one transaction: detach DEFAULT, create the missing partitions, move the rows back from
the detached table into the parent (they route correctly now), then re-attach an empty DEFAULT. The
`ACCESS EXCLUSIVE` lock is held for the whole thing, so do this at the first opportunity rather than the
convenient one — the table is still accepting writes into DEFAULT while you wait.

#### 5.2.3 Archiving Audit Partitions (never by hand)

A partition is never detached, exported or dropped by hand. The built path is the monthly `audit.archive` job
(`apps/backend/src/bootstrap/jobs/audit-archive.ts`, cron `30 3 2 * *`, M01 spec §4.8):

- For each CLOSED `audit_event` partition older than `AUDIT_ARCHIVE_HOT_MONTHS` (default 13; the partition's upper bound is at
  least that many months before the start of the current month) it writes gzip NDJSON parts
  plus a checksummed `manifest.json` to `AUDIT_ARCHIVE_BUCKET` (under `AUDIT_ARCHIVE_PREFIX`, default `audit-archive`),
  verifies every object back from the store (server-enforced SHA-256 plus an inspect), and checks that the archived row
  total equals the partition's row count. A run takes at most `DEFAULT_MAX_PARTITIONS_PER_RUN` = 3 partitions, oldest first,
  and skips empty ones, so a backlog drains over months.
- It detaches a verified partition from the hot table only when `AUDIT_ARCHIVE_DETACH=true` (off by default), through
  `audit_archive_detach`, which re-counts and refuses on any mismatch. A detached range is no longer searched through
  `audit_event`; the detached table is kept, and `ALTER TABLE audit_event ATTACH PARTITION` re-attaches it (migration 0432).
- With `AUDIT_ARCHIVE_BUCKET` unset it reports `skipped: "unconfigured"` and touches nothing, so the hot tier keeps every
  partition. TODAY the repo sets no `AUDIT_ARCHIVE_BUCKET`; whether the production env file sets one is unevidenced. The
  bucket must already exist, and the app key reaches only `tenant-*` and `chartwarden-*` buckets.
- It runs on its own database login, `chartwarden_audit_archive_login` (provisioned with `CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD`, which only the
  `provision` step and the worker receive, through the optional `.audit-archive.env` and never `.env.production`; the worker builds the login's URL
  from it), which holds the `chartwarden_audit_archiver` duty role (migration 1582): the only role that may call
  `audit_archive_candidates`, `audit_archive_read_batch` and `audit_archive_detach`. The platform login cannot read or detach a closed month. With a
  bucket set and no credential the job fails (the queue retries and the DLQ alert fires) rather than skipping. Applying
  and rotating it: `docs/runbooks/security-alert-review.md` section 7.
- It never drops a partition. Destruction is M4's certificate-driven act (an approved destruction certificate, M4 spec
  §2.4.2): never `DROP TABLE` a partition by hand, which bypasses the certificate, the legal-hold overlay and the 42 CFR
  Part 2 refusal.
- The Parquet export to `platform/cold-storage/<table>/<year>/<month>.parquet` (M01 D5) is the original design, not what
  was built: the archive format is gzip NDJSON, and no command loads an archived range back into `audit_event` (re-attach
  the kept table instead).

The job is class-agnostic: it has no retention-class logic and treats every closed partition older than the hot window the
same, whether its rows are `operational`, `compliance` or held. A partition holding actively-held rows may detach once its
manifest is verified (migration 1053; the job always passes the attestation after verifying), because detach is not
destruction. Held rows are never destroyed: M4 destruction skips them (ADR-0051: `audit_event` has no `legal_hold` class
flip, a hold is an overlay), and destruction of any class waits for an approved M4 destruction certificate.

### 5.3 Connection Pool Management

#### 5.3.1 PgBouncer Configuration

```ini
# /etc/pgbouncer/pgbouncer.ini
[databases]
wardenx = host=chartwarden-db-01 dbname=wardenx pool_mode=transaction

[pgbouncer]
listen_port = 6432
listen_addr = 0.0.0.0
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
pool_mode = transaction
max_client_conn = 200
default_pool_size = 50
reserve_pool_size = 5
reserve_pool_timeout = 3
server_idle_timeout = 600
server_lifetime = 3600
ignore_startup_parameters = extra_float_digits
```

#### 5.3.2 Connection Pool Monitoring

```bash
# Check pool status
psql -h chartwarden-app-01 -p 6432 -U pgbouncer pgbouncer -c "SHOW POOLS;"

# Watch for: cl_waiting > 0 means connections queued (pool exhausted)
# If sustained: increase pool size or investigate connection leak

# Check active queries
psql -h chartwarden-db-01 -U postgres -c "
SELECT pid, usename, application_name, state, query_start, query
FROM pg_stat_activity
WHERE state != 'idle'
ORDER BY query_start ASC;
"
```

#### 5.3.3 Connection Leak Investigation

Symptoms: connection count growing over time without traffic increase; PgBouncer pool exhaustion alerts.

```bash
# 1. Identify long-running queries
psql -h chartwarden-db-01 -U postgres -c "
SELECT pid, state, query_start, NOW() - query_start AS duration, application_name, query
FROM pg_stat_activity
WHERE state != 'idle' AND query_start < NOW() - INTERVAL '5 minutes'
ORDER BY duration DESC;
"

# 2. Identify idle-in-transaction (leaked connections)
psql -h chartwarden-db-01 -U postgres -c "
SELECT pid, query_start, NOW() - query_start AS duration, application_name
FROM pg_stat_activity
WHERE state = 'idle in transaction' AND query_start < NOW() - INTERVAL '5 minutes';
"

# 3. If idle-in-transaction connections leaking, find the code path
# Cross-reference application_name with backend logs by correlation ID

# 4. Emergency: kill stuck connections
psql -h chartwarden-db-01 -U postgres -c "SELECT pg_terminate_backend(<pid>);"

# 5. Long-term: fix the code path holding the transaction open
```

### 5.4 Slow Query Investigation

```bash
# Recent slow queries via pg_stat_statements
psql -h chartwarden-db-01 -U postgres -d wardenx -c "
SELECT
  query,
  calls,
  total_exec_time / 1000 AS total_sec,
  mean_exec_time AS mean_ms,
  rows,
  100.0 * shared_blks_hit / NULLIF(shared_blks_hit + shared_blks_read, 0) AS cache_hit_pct
FROM pg_stat_statements
WHERE total_exec_time > 60000  -- > 1 minute cumulative
ORDER BY total_exec_time DESC
LIMIT 20;
"

# Reset stats periodically to get fresh view
# psql -c "SELECT pg_stat_statements_reset();"

# For a specific slow query, get the plan
psql -h chartwarden-db-01 -U postgres -d wardenx -c "EXPLAIN (ANALYZE, BUFFERS) <query>;"
```

Common causes and fixes:

| Symptom | Likely cause | Fix |
|---|---|---|
| Sequential scan on large table | Missing index | Add B-tree index |
| Slow JSONB filter | Missing GIN index | Add GIN index on JSONB column |
| Slow text search | Missing trigram or vector index | Add `gin_trgm_ops` or HNSW |
| Slow window function | Suboptimal sort | Add covering index |
| Many rows joined unexpectedly | Missing WHERE on parent before join | Reorder query or add WHERE |
| Cold buffer cache after restart | Normal — let cache warm | If sustained, increase `shared_buffers` |

### 5.5 Replication Monitoring

```bash
# On primary: check replicas' lag
psql -h chartwarden-db-01 -U postgres -c "
SELECT
  application_name,
  client_addr,
  state,
  pg_wal_lsn_diff(sent_lsn, replay_lsn) AS replay_lag_bytes,
  EXTRACT(EPOCH FROM (NOW() - reply_time))::int AS reply_lag_seconds
FROM pg_stat_replication;
"

# On replica: check own lag
psql -h chartwarden-db-02 -U postgres -c "
SELECT
  pg_is_in_recovery(),
  pg_last_wal_receive_lsn(),
  pg_last_wal_replay_lsn(),
  pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn()) AS apply_lag_bytes,
  EXTRACT(EPOCH FROM (NOW() - pg_last_xact_replay_timestamp())) AS replay_lag_seconds;
"

# If lag growing without trending back to zero, investigate:
# - Heavy write spike on primary
# - Slow replica (disk I/O bound)
# - Network bottleneck
# - Replica running a long query that conflicts with WAL replay
```

### 5.6 DDL Changes

DDL changes (CREATE INDEX, ALTER TABLE, etc.) require special care:

- **CONCURRENTLY for index creation/drop** on populated tables to avoid blocking writes
- **Long-running ALTER TABLE** should be done in maintenance window with monitoring
- **Schema changes through migrations only** — never ad-hoc on production
- **Two-phase pattern for breaking changes** (§4.6)

```bash
# Safe index addition example
ssh chartwarden-db-01 "psql -U postgres -d wardenx -c '
CREATE INDEX CONCURRENTLY IF NOT EXISTS encounter_status_org_idx
ON encounter (status, organization_id)
WHERE status IN (\"draft\", \"in_progress\");
'"

# Check progress on long-running CREATE INDEX
psql -U postgres -d wardenx -c "
SELECT phase, blocks_total, blocks_done, blocks_done::float / blocks_total AS pct
FROM pg_stat_progress_create_index;
"
```

### 5.7 Backups and Restore Drills (single-host stack, #857)

The design, variables and key handling are in DR/BCP §4.8; this is the operating loop. Per the owner the sidecar runs in production and the off-site mirror is enabled; the repo holds no evidence of it. Everything runs from the
deploy directory with the overlay: `docker compose --env-file .env.production -f compose.yml -f compose.backup.yml`
(below: `dc`).

| When | What | Pass |
| --- | --- | --- |
| Continuous | `backup` sidecar: WAL archiving, a coordinated snapshot 15 min after the previous one ends, a base backup daily (full on Sunday) | no `backup.*` ops notice on `OPS_ALERT_WEBHOOK_URL`; heartbeat (`BACKUP_HEARTBEAT_URL`) not overdue |
| Daily (08:30 check) | `dc ps backup` is `healthy`; `dc exec backup cw-backup.sh marker` shows a snapshot under 45 min old; `dc exec -u postgres backup pgbackrest --stanza=chartwarden info` lists today's base backup on repo1 and repo2 | all three |
| Monthly (first Saturday) | isolated restore + verify (DR/BCP §4.8.6): `backup/restore.sh latest`, `backup:verify-restore`, record under `audit/restore-drill/<date>-production-restore.md`, `restore.sh destroy` | verifier exit 0; restore wall time inside the 1 h RTO target |
| Quarterly | the monthly drill restoring from the OFF-SITE copy only, on a host other than production, with the escrowed keys (not the host's `./secrets/` files or its environment file) | as monthly, and the keys open the backup |
| Every change to `deploy/production/backup/` | `bun run backup:coordinated-drill` on a workstation (private containers) | the new `audit/restore-drill/<date>-coordinated-backup-drill.md` reads PASS |
| Monthly (3rd, automated) | `.github/workflows/restore-drill.yml` job `drill`: `bun run backup:replication-drill` (and `backup:coordinated-drill` when the repository variable `RESTORE_DRILL_COORDINATED` is `true`) on private containers | job green; the evidence artifact (md + json) is attached; a failure posts `backup.scheduled_drill_failed` |
| Weekly (Monday, automated) | the same workflow's job `overdue`: `bun run backup:drill-overdue` | green; red or `backup.restore_drill_overdue` means no witnessed production restore is recorded in `audit/restore-drill/` for 35 days (or the newest one failed): do the monthly restore above and commit the record from `TEMPLATE-production-restore.{md,json}`. Red until the first one is committed |

**Alerts** (mandatory https `OPS_ALERT_WEBHOOK_URL`; the sidecar will not start without it).
`backup.wal_archive_failing` / `backup.pg_wal_large` mean WAL is piling up in `pg_wal`: fix the off-site path or the WAL
key before the database disk fills (the database keeps running meanwhile). `backup.snapshot_failed` names the step (`pg-backup-repo2`, `wal-archive-check`, `object-mirror`, ...):
read `dc logs --since 1h backup`. `wal-archive-check` failing means WAL is not reaching a repository; Postgres keeps
the segments in `pg_wal` meanwhile, so watch disk. `backup.stale` with no `snapshot_failed` before it means the loop
hangs or died: `dc restart backup`. The common cause after maintenance is `postgres` recreated WITHOUT the overlay
(archiving off): recreate it with `dc up -d postgres` (with the standby overlay enabled, with all three files: `dcr up -d postgres`,
below, or it comes back without TLS, the published port and the slot bound).

**Database standby alerts** (only once an operator has enabled `compose.replication.yml` and provisioned a standby host:
`deploy/production/README.md`, "Database standby"; DR/BCP §5.1.1; no standby exists today). The `replication-monitor`
service posts to the same `OPS_ALERT_WEBHOOK_URL`; each kind repeats at most every 15 minutes and names a severity (SEV-3 from
60 s, SEV-2 from 5 min, SEV-1 from 30 min). `dcr` = `docker compose --env-file .env.production -f compose.yml -f compose.backup.yml -f compose.replication.yml`.
- `replication.standby_absent`: no WAL sender streams from the slot. On the standby host `docker compose ps` and
  `docker compose logs --since 30m standby`; a rejected connection is in the primary's log (`dcr logs --since 30m postgres`, look for
  `certificate authentication failed` or `pg_hba.conf rejects`), an expired client certificate included. Past 30 minutes treat the
  standby as down (SEV-1): the primary keeps running, but it has no failover copy.
- `replication.lag_high`: the standby streams but replays late (seconds, or bytes behind). A busy bulk write is normal for a
  minute; a lag that grows means the standby's disk or CPU, or a paused replay: `docker compose exec standby psql -U postgres -c "SELECT pg_is_wal_replay_paused()"`.
- `replication.slot_wal_retained`: the slot is holding more WAL than the limit on the primary. It is bounded by
  `max_slot_wal_keep_size` (4 GB) and stays below the `backup.pg_wal_large` alert (8 GiB); fix the standby before the bound is hit.
- `replication.slot_wal_at_risk` / `replication.slot_lost`: the bound was reached (the slot is `unreserved`, then `lost`): the
  standby can no longer catch up from the primary. Rebuild it: stop `standby`, remove its data volume, drop and re-create the
  slot (`SELECT pg_drop_replication_slot('cw_standby')`, then `dcr run --rm replication-provision`), `docker compose up -d`
  on the standby host (DR/BCP §6.1.2).
- `replication.slot_missing`: `replication-provision` has not run (or the slot was dropped): run it. `replication.monitor_blind`:
  the monitor cannot query the primary; check `dcr ps postgres` first.

**Reading the standby is PHI access.** `docker compose exec standby psql -U postgres` on the standby host reads a full copy
of the patient database with no application audit trail. Do it only for a recorded reason (a ticket naming who and why); the
standby logs each connection and disconnection (`log_connections`, `log_disconnections`) and nothing else. The monitor itself
is watched only by its container healthcheck and, if `REPLICATION_HEARTBEAT_URL` is set, an external dead-man's switch: a monitor
that is down sends nothing.

**Restore-drill alarm.** `backup.restore_drill_overdue` and a red `overdue` job (`.github/workflows/restore-drill.yml`) mean
the monthly witnessed production restore is missing from `audit/restore-drill/`, or the newest record failed. It is not a
flake: perform the restore (issue #878, section 4, is the operator checklist), commit
`<date>-production-restore.{md,json}` from the templates, and the next Monday run turns green.

**Keys and lock.** The off-site bucket MUST use Object Lock in COMPLIANCE mode with versioning, and three keys
with the policies in `deploy/production/backup/offsite-policies/` (WAL-only for the `postgres` container, backup for
the sidecar, read-only for restores; DR/BCP §4.8.5). Example, the WAL key (`BACKUP_BUCKET` = the bucket name):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": ["arn:aws:s3:::BACKUP_BUCKET"],
      "Condition": { "StringLike": { "s3:prefix": ["pgbackrest/archive/*"] } } },
    { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": ["arn:aws:s3:::BACKUP_BUCKET/pgbackrest/archive/*"] }
  ]
}
```

The bucket's default retention is COMPLIANCE for >= 100 days (each snapshot checks it); its lifecycle expires
noncurrent versions and delete markers after 120 days (longer than the lock; operator-set, unchecked) and aborts incomplete multipart uploads
after 7 days. The backup key adds bucket-wide get/put/list and `s3:DeleteObject` ONLY under `pgbackrest/backup/*`
and `pgbackrest/archive/*` (pgBackRest expire; never `objects/` or `snapshots/`); it never has
`s3:DeleteObjectVersion`, `s3:BypassGovernanceRetention`, `s3:PutObjectRetention` or any `s3:PutBucket*`. The restore
key is `s3:ListBucket`, `s3:ListBucketVersions`, `s3:GetObject`, `s3:GetObjectVersion`. Secrets live in
`<deploy dir>/secrets/` (0400, uid 999), never in `.env.production`.

**If a key leaks.** WAL key: it can overwrite keys under `pgbackrest/archive/` (DR/BCP §4.8.5 residual risk); rotate it,
run `pgbackrest verify`, restore with `RESTORE_REPO_TARGET_TIME` if a segment was replaced. Backup key: it can only add
delete markers; rotate it, then restore with `RESTORE_REPO_TARGET_TIME=<before the incident>` or, as the bucket owner,
delete the markers by version id (DR/BCP §4.8.5, "Removing delete markers").

**Drill stand-in, today.** `restore.sh` restores the snapshot's objects into a throwaway MinIO container on its own network, not into SeaweedFS; it reads the off-site backup, never the production store. Production's own backup reader is a read-only SeaweedFS key (`reader-policy.json`).

**Never** run `restore.sh` output against the live stack, and never point `backup:verify-restore` at the production
database: the restore runs with `archive_mode=off` on its own network precisely so it cannot write into the
production repository.

---

## 6. Storage Operations (object store)

**Which store.** Production's object store is **SeaweedFS**: compose service `seaweedfs` (pinned image in `deploy/production/compose.yml`), a single-node all-in-one `weed server -s3` with one volume per bucket and no in-store replication (ADR-0050 D6, amendment 2026-11-05). Local development and CI run **RustFS**. The second copy, not enabled in production yet, is RustFS on another host (§6.4). The application reaches every one of them through the vendor-neutral `OBJECT_STORE_*` variables (formerly `MINIO_*`; the backend no longer reads any `MINIO_*` name, so the old lines may be deleted from `.env.production`; a pre-SeaweedFS commit must not be redeployed, see `deploy/production/README.md`, "Retired: the MinIO rollback window").

The `mc` commands this chapter used to carry (`mc admin info`, `mc du`, `mc replicate`, `mc ilm`, `mc retention`, `mc admin policy`) have no SeaweedFS equivalent in the repo, so they were removed, not translated. Each section below gives what the repo does provide; anything else is marked "not available in the repo today". All commands run from the production deploy directory.

### 6.1 Health Monitoring

```bash
# Container health: the healthcheck is GET /healthz on the S3 gateway (200 once it reaches its filer)
docker compose --env-file .env.production -f compose.yml ps seaweedfs fluent-bit

# The same probe from the host (127.0.0.1:9000 is the storage vhost's nginx upstream)
curl -sf http://127.0.0.1:9000/healthz && echo ok
```

- The api's `/ready` includes the object-store check (key `objectStore`, formerly `minio`), so an unreachable store also shows there (tier 2 of `smoke.sh`, `deploy/production/README.md`).
- SeaweedFS writes an audit record per S3 call to `fluent-bit`, which posts it to the api. A down `fluent-bit` loses audit records (signed-URL download confirmations) but never blocks an S3 request, so check it with the store.
- Bucket inventory, per-bucket size and object count, per-tenant usage and a quota read-back: **not available in the repo today.** The one quota operation the repo documents is setting a cap (§6.5).

### 6.2 Lifecycle Policy Verification

TODAY, code applies exactly one lifecycle rule: the 30-day expiry of the `m25-835/` prefix (rule id `cw-expire:m25-835/`, current and noncurrent versions) on each `tenant-*` bucket. The `tenant-buckets` one-shot applies it on every deploy, and M25 applies it when it stages an advice (`ensurePrefixExpiry` in `apps/backend/src/modules/22-documents/seams/s3-object-store.ts`, constants in `apps/backend/src/m25-staged-835-config.ts`). The app key may read and write lifecycle configuration on `tenant-*` buckets and nothing else on policy (`deploy/production/object-store/app-policy.json`).

TARGET: expire incomplete multipart uploads after 7 days and delete `intake` objects after 30 days. No code or provisioning step applies either rule today, so there is nothing to verify for them.

Reading a bucket's lifecycle rules back from an operator shell (the former monthly `mc ilm rule list` check): **not available in the repo today.**

### 6.3 Object Lock Verification (Compliance Buckets)

TARGET: the `claims` and `cost-reports` data under COMPLIANCE-mode Object Lock with a 7-year default retention, so that not even an admin can delete an object until retention passes.

TODAY the primary and the second copy have no Object Lock, so there is no lock to verify on a `tenant-*` bucket. The off-site bucket (enabled in production per the owner; the repo holds no evidence of it) carries a COMPLIANCE lock, default retention >= 100 days, that the operator creates and `cw-backup.sh` verifies on every snapshot: the snapshot fails (`backup.snapshot_failed`, §5.7) when the mode is not COMPLIANCE or the days are below `BACKUP_OFFSITE_MIN_LOCK_DAYS` (default 100). Its 120-day noncurrent-version lifecycle is operator-set and unchecked, and the lock is not a 7-year control. Partition rotation (§5.2) covers database rows, not object bytes: objects persist on the primary until M22's eraser removes them.

### 6.4 Replication Health

The primary has no in-store replication (single node): the cross-site `mc replicate` checks this chapter used to carry do not apply. The only second copy the repo provides is `object-copy`: RustFS on another host, a one-way sync run by `scripts/object-store-copy.ts --every` (default every 3600 s, `OBJECT_COPY_INTERVAL_S`). **It is not enabled in production yet** (`deploy/production/README.md`, "Object store: second copy"). When it is:

```bash
docker compose --env-file .env.production -f compose.yml -f compose.object-copy.yml ps object-copy
docker compose --env-file .env.production -f compose.yml -f compose.object-copy.yml logs -f object-copy   # one JSON summary per run
```

- Expected: a clean JSON summary per run and a `healthy` container. A failed run posts `object_copy.failed` to `OPS_ALERT_WEBHOOK_URL` (counts and bucket/key ids, never content); the container turns unhealthy when no run has been clean for three intervals.
- Exposure: the data-loss window of the copy equals the copy interval (hourly by default). In production the object RPO is the off-site mirror's snapshot interval (default 15 minutes, plus up to two snapshot run times), because the mirror runs inside every sidecar snapshot.
- It is a sync, not an archive: an erasure on the primary reaches the copy on the next run, with three limits: a large erasure is held by the mass-delete guard until an operator names the bucket, a bucket dropped on the primary is never removed from the copy, and `--restore` after an erasure resurrects the destroyed objects (all three unless an operator applies the tombstone list, `docs/runbooks/object-destruction-copies.md`; nothing schedules that export). A D12 shred or DEK destruction does not reach the off-site mirror (enabled in production per the owner): its objects are SSE-C encrypted under one platform backup key, not the tenant's DEK, so destroying a DEK does not make them unreadable; erased objects stay there because nothing deletes them (no `--remove`, the backup key cannot delete under `objects/`, the lifecycle expires only noncurrent versions and delete markers); and the COMPLIANCE lock blocks even the bucket owner until it expires.
- The guard is narrow: it refuses a bucket's deletions only when the source bucket is empty or a run would delete more than max(10, 10% of the target count) (refused and paged; `ALLOW_MASS_DELETE` names a bucket to let one through). A loss under that threshold, such as a primary missing a few percent of its objects, propagates to the copy on the next run.
- Per-bucket lag or pending counts: **not available in the repo today.**

Recovery from the copy has no promote-the-copy procedure in the repo. The documented path is: provision a new SeaweedFS, run `scripts/object-store-copy.ts --restore` (`SOURCE_S3_*` = the replica, `TARGET_S3_*` = the new primary's admin; it never deletes, except, with `--apply-tombstones` and at most 100 per run, the objects named by `--tombstones <file>`, the export of the destruction tombstones from `scripts/storage/object-tombstones.ts`, `docs/runbooks/object-destruction-copies.md`), then run the `tenant-buckets` backfill (the copy carries objects, not bucket versioning or expiry rules). Stop `object-copy` first (`restart: unless-stopped`, it syncs hourly and deletes from the target) and keep it stopped until `--restore` and the per-bucket object-count checks finish; after the restore, re-run the D12 erasures, because a restore resurrects destroyed objects (DR/BCP §6.3). The only archive the repo builds is the off-site Object-Lock mirror (§5.7), enabled in production per the owner; loading it into a new SeaweedFS is not a tested procedure (DR/BCP §4.8.6). The second copy described here is not enabled in production, so today's live recovery source is that mirror.

### 6.5 Capacity Management

The store's capacity is the host disk behind the `seaweedfs-data` volume. Watch the host disk with the §13.1.4 alerts (70% warning, 85% critical).

```bash
# Hard per-tenant cap (optional); sets a SeaweedFS bucket quota on one tenant bucket
docker compose --env-file .env.production -f compose.yml exec seaweedfs \
  sh -c 'echo "s3.bucket.quota -name=tenant-<orgId> -op=set -sizeMB=<n>" | weed shell'
```

Store-level capacity and per-tenant utilization reports: **not available in the repo today.** TARGET thresholds, measurable only once such a report exists: bucket > 100 GB, review for cleanup; single object > 500 MB, investigate. Volume > 80% utilization: plan expansion (§10.4.3).

### 6.6 Tenant Bucket Provisioning

Each tenant has one bucket, `tenant-<orgId>` (`deriveTenantBucket` in `apps/backend/src/modules/22-documents/lifecycle/storage.ts`). The `documents`, `generated`, `intake`, `claims`, `cost-reports` and `exports` areas are key prefixes inside it: nothing is created per prefix. The M34 provision worker creates the bucket at onboarding (a HEAD, then a PUT when the bucket is missing; "already exists" is success).

There is no per-tenant store credential and no per-tenant IAM user: api and worker use the one scoped app key (`SEAWEEDFS_APP_ACCESS_KEY` / `_SECRET_KEY`, handed to the application as `OBJECT_STORE_ACCESS_KEY` / `_SECRET_KEY`). `deploy/production/object-store/app-policy.json` gives it object and bucket operations on `tenant-*` and `chartwarden-*` and lifecycle on `tenant-*`, with no bucket delete and no versioning or policy change. Lifecycle and Object Lock for the new bucket: §6.2 and §6.3 (TARGET beyond the `m25-835/` rule).

**Backfill (current deployment).** Orgs that predate the M34 provisioner lack the bucket: run `bun run ops:backfill-tenant-buckets` (compose: the `tenant-buckets` one-shot, which `deploy.sh` runs every deploy). It is idempotent, applies the `m25-835/` expiry, prints `tenant buckets: <n> created, <n> already present, <n> failed` and exits non-zero on any failure. `bun run storage:reconcile-tenants` does the same bucket creation for every active tenant from the platform database (`DATABASE_PLATFORM_URL`, the `chartwarden_platform_login` credential, and `OBJECT_STORE_*`).

**Attachment scanner (ClamAV).** Message attachments are delivered only after a clamd verdict of clean. The `clamav` sidecar is
internal-network only; its config is `deploy/clamav/clamd.conf` (alerts on encrypted and over-limit files). Alert on attachments
`pending` for more than a few minutes and on repeated `deferred` scans; a down scanner never blocks the EHR, it only withholds
files. `DATABASE_DESTRUCTION_URL` must be set on api and worker (orphan reaper, tenant erase).

---

## 7. Cache Operations (Valkey)

### 7.1 Health Monitoring

```bash
# Quick health
redis-cli -h chartwarden-data-01 PING
# Expected: PONG

# Memory info
redis-cli -h chartwarden-data-01 INFO memory

# Key stats by namespace
redis-cli -h chartwarden-data-01 --bigkeys
# Identify large keys; investigate if unexpected

# Connection count
redis-cli -h chartwarden-data-01 INFO clients
```

### 7.2 Memory Management

```bash
# Maxmemory configuration
redis-cli -h chartwarden-data-01 CONFIG GET maxmemory
# Expected: <80% of VM RAM, leaving room for OS

# Eviction policy
redis-cli -h chartwarden-data-01 CONFIG GET maxmemory-policy
# Expected: allkeys-lru (cache+session DB 0); noeviction (BullMQ DB 1)
```

If memory pressure:

1. Identify large keys: `redis-cli -h chartwarden-data-01 --bigkeys`
2. Check key expiration: `redis-cli -h chartwarden-data-01 INFO keyspace` — look for expires column
3. If too many non-expiring keys, audit code for missing TTLs
4. Scale up VM if legitimate growth

### 7.3 Snapshot Operations

```bash
# Manual snapshot
redis-cli -h chartwarden-data-01 BGSAVE

# Last save time
redis-cli -h chartwarden-data-01 LASTSAVE

# Verify snapshot on backup VM
ssh chartwarden-backup-01 "ls -la /var/backups/valkey/"
# Expect: dump.rdb mirrored within 15 min of BGSAVE
```

### 7.4 BullMQ Queue Monitoring

```bash
# Connect to BullMQ DB
redis-cli -h chartwarden-data-01 -n 1

# Per-queue stats
for queue in claim.submit intake.process notification.deliver; do
  echo "Queue: $queue"
  redis-cli -h chartwarden-data-01 -n 1 ZCARD bull:$queue:wait
  redis-cli -h chartwarden-data-01 -n 1 ZCARD bull:$queue:active
  redis-cli -h chartwarden-data-01 -n 1 ZCARD bull:$queue:failed
done

# Check for backed-up queues
# If wait depth > 1000, investigate worker capacity
```

### 7.5 Stuck Jobs

```bash
# Failed jobs in DLQ
redis-cli -h chartwarden-data-01 -n 1 ZRANGE bull:claim.submit:failed 0 -1

# Retry a failed job
# (Use admin UI or BullMQ CLI; raw redis-cli is brittle)

# Clear DLQ after investigation
# Document why before clearing
```

---

## 8. Secret & Credential Management

### 8.1 Secret Inventory

Maintained in `infra/secrets/inventory.yaml` (encrypted via SOPS):

| Secret | Used by | Rotation cadence | Last rotated | Next due |
|---|---|---|---|---|
| `DATABASE_URL` (chartwarden_app) | Backend, workers | Annual | YYYY-MM-DD | YYYY-MM-DD |
| `DATABASE_URL` (chartwarden_admin) | Migrations only | Annual | | |
| `DATABASE_URL` (wardenx_replicator) | Replication | Annual | | |
| `BETTER_AUTH_SECRET` | Backend | Annual | | |
| `VALKEY_PASSWORD` | All services | Annual | | |
| `SEAWEEDFS_ADMIN_ACCESS_KEY` / `SEAWEEDFS_ADMIN_SECRET_KEY` (object store admin) | Operators and the one-time migration only, never the application | Annual; same alias rule as the next row | | |
| `SEAWEEDFS_APP_ACCESS_KEY` / `SEAWEEDFS_APP_SECRET_KEY` (compose hands them to api and worker as `OBJECT_STORE_ACCESS_KEY` / `OBJECT_STORE_SECRET_KEY`) | api and worker data plane: one key for all tenants, scoped to `tenant-*` and `chartwarden-*` by `deploy/production/object-store/app-policy.json` (there is no per-tenant store credential) | On suspicion or annual. Set `SEAWEEDFS_APP_SECRET_KEY` to the new value, then deploy: `object-store-provision` rewrites `s3.json` and `deploy.sh` recreates `seaweedfs` (a few seconds of storage downtime). The old `MINIO_*` names are no longer read and may be deleted (`deploy/production/README.md`, "Retired: the MinIO rollback window") | | |
| `ANTHROPIC_API_KEY` | Backend, ml-worker | Quarterly or on suspicion | | |
| `DOSESPOT_CLIENT_ID` / `_SECRET` / per-clinic creds | Backend | Per DoseSpot contract | | |
| `TWILIO_ACCOUNT_SID` / `_AUTH_TOKEN` | Backend (notifications) | Annual | | |
| `POSTMARK_SERVER_TOKEN` | Backend (notifications) | Annual | | |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Backend (subscription billing) | Annual | | |
| `XERO_*` (OAuth refresh tokens) | Cost report worker | Per Xero contract | | |
| `INTERNAL_SERVICE_TOKEN` (backend↔workers) | All | Quarterly | | |
| `M34_TENANT_KEK` (platform KEK wrapping every tenant DEK) | Backend, workers | Annual — **rotatable**, see §8.3.3 | | |
| `M34_TENANT_KEK_RETIRED` (prior KEKs, unwrap-only) | Backend, workers | Pruned only after re-wrap, §8.3.3 | | |
| `TWO_FACTOR_ENCRYPTION_KEY` (TOTP secrets + backup codes; `TWO_FACTOR_ENCRYPTION_KEY_RETIRED` holds the prior keys, `TWO_FACTOR_SEAL_SCHEME` the write format) | Backend | Annual — **rotatable once `TWO_FACTOR_SEAL_SCHEME=ring` is live** (until then **not rotatable**), see §8.3.3 | | |
| `M24_CREDENTIAL_ENCRYPTION_KEY` (the legacy format of Medicaid trading-partner secrets, AND M23 MAC-portal client secrets; `M24_CREDENTIAL_SEAL_SCHEME` chooses the Medicaid write format) | Backend | **The key is not rotatable**, §8.3.3: it stays required while any legacy-format row exists, M24 or M23 (`M23_SECRET_SEAL_SCHEME`, §8.3.3, "M23 secrets: operator steps"). The Medicaid trading-partner secrets themselves become **rotatable through the tenant key ring** once `M24_CREDENTIAL_SEAL_SCHEME=ring` is live and the backfill is complete (§8.3.3, "M24 credentials: operator steps"). Required in production (boot refuses without it); unset elsewhere, `POST /api/v1/billing/mac-credentials` and M24 credential writes answer 503 `SEAM_UNBOUND` and store nothing | | |
| `CLEARINGHOUSE_VENDOR` + the vendor's own credential (clearinghouse binding, ADR-0053 D3) | Backend | Per vendor contract. Not a secret itself; unset = unbound (`CH_NOT_WIRED`). A vendor named with no adapter in the build, a missing credential, or no database refuses to boot. `stedi` reads `STEDI_API_KEY` and records every submission in `clearinghouse_submission_attempt` (submit side only today). A `stedi` claim goes on Stedi's JSON route (it carries no ISA13); the ISA13 of every other 837I is a number remembered per submission in `clearinghouse_interchange_number`, so a redelivered job re-sends the same one (ADR-0053 amendment 2026-10-26). The in-process authoritative 837I renderer and common M23 claim submit/retry workers do not require the legacy launch gateway. `direct_mac` does: it wraps the gateway and needs its X12 and MAC endpoints plus the database. The legacy gateway remains required for NOE/NOTR generation, direct-MAC health/upload and legacy raw-file 999/277CA work; Claim.MD/Stedi acknowledgment polling uses their native transport path. Platform Claim.MD sends are held unless response capture, identity resolution, and acknowledgment apply mode are ready, so boot/worker registration is not transmission readiness. Per organization this platform vendor serves ONLY organizations named in `CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS` that have no config of their own; see §8.6. Claim.MD claim routing is durable and tenant/account scoped in `claimmd_medicare_payer_route`; `claimmd_medicare_payer_enrollment` separately records 837I authorization evidence. `CLAIMMD_M23_PAYER_ROUTES` is transitional only and cannot authorize claim dispatch. Both verified enrollment and an explicitly evidenced exemption are required by the current conservative gate in test and production modes. `CLEARINGHOUSE_USAGE` remains optional for non-Claim.MD; Claim.MD usage follows `CLAIMMD_ACCOUNT_USAGE` or the tenant's persisted mode. While a vendor is set, 8xC/8xD transfer notices are not submitted (fail closed, #750), and a `direct_mac` upload that may have landed is `CH_IN_DOUBT`: it is never auto-retried; settle it through the clearinghouse attempt resolution routes | | |
| `EPISODE_ALERT_API_KEY` + `EPISODE_ALERT_BASE_URL` (Episode Alert eligibility transport, #758) and `DDE_PROVIDER` (ADR-0103 D2) | Backend | Proposed 90 days or the vendor contract, whichever is shorter. Not read by `apps/` yet (wiring is #760); no credential issued until the BAA is signed. `DDE_PROVIDER` is not a secret and stays unset (`manual`) until an Episode Alert DDE adapter exists. See `docs/audits/clearinghouse-integration/EPISODE_ALERT_SECRETS_RUNBOOK_20261025.md` | | |
| `MESSAGING_ENCRYPTION_KEY` (message bodies) | Backend, workers | **Not rotatable today**, §8.3.3 | | |
| `SOPS_AGE_KEY` (decryption key for secrets-in-Git) | Each VM at startup | Annual (with operator presence) | | |
| `PGBACKREST_REPO1_CIPHER_PASS` | Backups | Annual | | |
| `PGBACKREST_REPO2_CIPHER_PASS` | Backup VM | Annual | | |
| `PGBACKREST_REPO3_CIPHER_PASS` | Off-site backup | Annual | | |
| `BACKUP_PG_LOCAL_CIPHER_PASS` / `BACKUP_PG_OFFSITE_CIPHER_PASS` (single-host stack, DR/BCP §4.8.5) | `postgres` + `backup` containers | Annual, new stanza; escrow offline, keep old passphrases until their backups expire | | |
| `BACKUP_OBJECT_SSE_C_KEY` (off-site object copies) | `backup` container | Annual; keep old keys until their objects expire | | |
| `BACKUP_OFFSITE_S3_ACCESS_KEY` / `_SECRET_KEY` | `postgres` + `backup` containers | 90 days | | |
| TLS private key (Let's Encrypt) | Edge | Auto-renewed (60 days) | | |
| Private CA root key | Internal mTLS | Every 3 years | | |
| Per-VM mTLS client certs | Inter-service | Annual | | |

### 8.2 Routine Secret Rotation

Schedule annual rotation October each year. Per-secret procedure:

#### 8.2.1 Rotating a Backend Service Secret (Example: `BETTER_AUTH_SECRET`)

```bash
# 1. Generate new secret
NEW_SECRET=$(openssl rand -base64 64)

# 2. Update SOPS-encrypted env file
sops --decrypt infra/secrets/prod.env.sops > /tmp/env-decrypted
sed -i "s/BETTER_AUTH_SECRET=.*/BETTER_AUTH_SECRET=$NEW_SECRET/" /tmp/env-decrypted
sops --encrypt /tmp/env-decrypted > infra/secrets/prod.env.sops
rm /tmp/env-decrypted

# 3. Commit and push (encrypted form)
git add infra/secrets/prod.env.sops
git commit -m "Rotate BETTER_AUTH_SECRET"
git push

# 4. Deploy backend (standard procedure §4.2)
# Backend picks up new secret on startup

# 5. Verify: existing sessions invalidated; users must re-login
# (Better Auth signs sessions with this secret — old sessions fail signature)

# 6. Update inventory
# Edit infra/secrets/inventory.yaml; update last_rotated
```

#### 8.2.2 Rotating a Database Password

```bash
# 1. Create new password
NEW_PASS=$(openssl rand -base64 32)

# 2. Update PG with both passwords valid temporarily
# (Better Auth keeps old session alive; want both passwords valid during deploy)
psql -h chartwarden-db-01 -U postgres -c "ALTER ROLE chartwarden_app PASSWORD '$NEW_PASS';"

# 3. Update PgBouncer userlist
ssh chartwarden-app-01 "sudo bash -c 'echo \"chartwarden_app=$NEW_PASS\" >> /etc/pgbouncer/userlist.txt'"
ssh chartwarden-app-02 "sudo bash -c 'echo \"chartwarden_app=$NEW_PASS\" >> /etc/pgbouncer/userlist.txt'"

# 4. Reload PgBouncer (no connection drop)
ssh chartwarden-app-01 "sudo systemctl reload pgbouncer"
ssh chartwarden-app-02 "sudo systemctl reload pgbouncer"

# 5. Update SOPS env file with new password
# (As per §8.2.1)

# 6. Deploy backend; verify connections work

# 7. Remove old password from userlist
# Update userlist to only have new password; reload PgBouncer
```

#### 8.2.3 Rotating External API Keys (Example: Anthropic)

```bash
# 1. Generate new API key in Anthropic console
# (Keep old key active for now)

# 2. Update SOPS env
# Add ANTHROPIC_API_KEY=<new>

# 3. Deploy backend and ml-worker

# 4. Verify new key works:
#    - Generate a test HearthNote Layer 2 narrative
#    - Watch for 401 errors in logs
#    - Run smoke test that exercises Anthropic call

# 5. After 24 hours of successful operation, revoke old key in Anthropic console

# 6. Update inventory
```

#### 8.2.4 Emergency (Suspected Compromise) Rotation

Triggers:
- Secret accidentally committed to public repo
- Vendor reports key exposure
- Suspicious activity attributable to a specific credential
- A folder or workstation holding secrets (a restore-secrets folder, an operator laptop that can decrypt the environment file)
  was shared or may be compromised; then **every secret it could read** is a trigger, not one
- A key sat where more than the intended people could read it, and you cannot show nobody did

Declare the incident first (DR_BCP §2.3). A secret value is never pasted into a channel, ticket or comparison.

```bash
# 1. Preserve the access history of where it leaked (share log, repo traffic, provider log) BEFORE cleaning up
# 2. Immediately revoke the compromised credential at source
# (For external services: revoke in vendor console)
# (For internal: revoke in DB / SOPS)
# 3. Generate replacement  — only if the secret rotates (see the table below)
# 4. Update the offline escrow with the replacement BEFORE retiring anything it replaces
# 5. Roll out replacement urgently (not via maintenance window)
# 6. Investigate scope of compromise
# 7. HIPAA breach assessment if PHI access possible (DR_BCP §9.3)
# 8. Document in incident retrospective
```

Which procedure, by what leaked (order secrets by what they open: data and other secrets first, vendor keys next):

| Leaked | Follow | Note |
|---|---|---|
| Off-site backup keys (S3 access keys, pgBackRest passphrases, SSE-C key) | DR_BCP §4.8.5, "Leaked-key response" | Rotation is not retroactive: pgBackRest history stays readable to a holder of the leaked key and bucket access for about 7 months, and the object mirror has no expiry (read the bucket's live lock and lifecycle first) |
| `M34_TENANT_KEK` | §8.3.3 | Rotatable: active key, retired list, re-wrap, prune last |
| `TWO_FACTOR_ENCRYPTION_KEY` | §8.3.3 | Rotatable once `TWO_FACTOR_SEAL_SCHEME=ring` is live: stage the new key, swap, re-seal on sign-in, prune last. Rotation re-encrypts the same TOTP seeds and backup codes under the new key and does not change them, and an old key left in the retired list still opens rows. When a key is replaced for cause, rotate AND force re-enrolment of every user (the recovery transaction in §8.3.3) and prune the old key at once. Until the ring scheme is live there is no rotation: treat it as the two keys below |
| `MESSAGING_ENCRYPTION_KEY`, `M24_CREDENTIAL_ENCRYPTION_KEY` | §8.3.3 | **No rotation of either key exists**: step 3 cannot be done. Escalate to the breach assessment and the re-encryption project; record it as a blocking item. For `M24_CREDENTIAL_ENCRYPTION_KEY`, the secrets that have moved onto the tenant key ring (next row) rotate with the tenant DEK; the M23 secrets have no ring path |
| Medicaid trading-partner secrets on the tenant key ring (`M24_CREDENTIAL_SEAL_SCHEME=ring`) | §8.3.3 | Rotatable: rotate the tenant DEK (M34), let the lazy re-seal and the backfill move every secret onto it, drop the old DEK version last. A backup from before the move still opens under the old key (and a legacy-format backup under the master key). When `M24_CREDENTIAL_ENCRYPTION_KEY` is replaced for cause, finish the backfill so no live row depends on it, then have each tenant re-enter its secrets |
| `BETTER_AUTH_SECRET` | §8.2.1 | Every session of every tenant is invalidated; a customer-visible decision for the IC |
| Operator account or workstation | DR_BCP §10.4.2 | Containment before rotation; evidence in the same hour |
| `SOPS_AGE_KEY` | §8.4 | Rotating it re-encrypts every SOPS file; treat everything it opened as exposed |

#### 8.2.x Clearinghouse credential rejected at runtime (Stedi key or MAC submitter credential)

A 401/403 from the vendor surfaces as the terminal `CH_NOT_WIRED` ("... rejected the ... credential") and raises ONE critical alert `m23.clearinghouse.credential_rejected` per org / provider entity / usage (to billing managers, compliance and org admins). Further submits and ack pulls for that scope are then held for 10 minutes without calling the vendor (`CREDENTIAL_HOLD_MS`, `jobs/clearinghouse-credential-guard.ts`); after the hold the next call probes the vendor again. Fix the credential (rotate the key, or correct the tenant's MAC submitter credential); no manual reset is needed.

**Known limit:** the hold is in-memory per process. With N worker processes each sends at most one call per scope per hold window (plus concurrent first calls before the first rejection lands) and may raise its own alert; the alert router de-duplicates by correlation id per day. **Upgrade path if that matters:** store the hold as a shared Valkey key (`SET clearinghouse:cred-hold:<scopeKey> 1 NX PX 600000`) read by `withCredentialGuard`, so one rejection holds all workers and alerts once. Not built: it needs a Valkey handle on the transport deps and a live test.

### 8.3 Key Rotation (Encryption Keys)

Different from credentials. Encryption keys must be rotated with backward-compatibility consideration since old data was encrypted with old keys.

#### 8.3.1 pgBackRest Cipher Rotation

> **Single-host stack (today).** pgBackRest runs inside the `backup` sidecar and the `postgres` container
> (DR_BCP §4.8), not as `sudo -u postgres` on a VM; the passphrases are the `BACKUP_PG_LOCAL_CIPHER_PASS` and
> `BACKUP_PG_OFFSITE_CIPHER_PASS` secret files (DR_BCP §4.8.4). The sidecar reads the stanza from `BACKUP_PG_STANZA`, but the
> postgres container's `archive_command` in `deploy/production/compose.backup.yml` names the stanza literally, so both change
> together; this path has not been rehearsed. Update the offline escrow before retiring anything. After a leak read DR_BCP §4.8.5,
> "Leaked-key response", first.

```bash
# 1. Generate new cipher, and put it in the offline escrow NOW (a lost shell would orphan every backup written under it)
NEW_PASS=$(openssl rand -base64 48)

# 2. pgBackRest does not natively support cipher rotation
# Approach: create new stanza with new cipher; cut over

# 3. Configure new stanza. pgBackRest refuses a secure option (the cipher passphrase) on the command line, which would also
#    expose it in the process list: pass it in the environment (not as `env VAR=value cmd`, which shows it in `ps`) or the config file
export PGBACKREST_REPO1_CIPHER_PASS="$NEW_PASS"
sudo --preserve-env=PGBACKREST_REPO1_CIPHER_PASS -u postgres pgbackrest --stanza=chartwarden-v2 stanza-create

# 4. Take fresh full backup under new stanza
sudo --preserve-env=PGBACKREST_REPO1_CIPHER_PASS -u postgres pgbackrest --stanza=chartwarden-v2 --type=full backup

# 5. Verify backup is good (`verify` takes no --type)
sudo --preserve-env=PGBACKREST_REPO1_CIPHER_PASS -u postgres pgbackrest --stanza=chartwarden-v2 verify

# 6. Update postgresql.conf to use new stanza for archive-push
# 7. Cut over backup scheduling to chartwarden-v2
# 8. Retain old stanza chartwarden for historical backup restoration only
# 9. After 6 months (per retention class), retire old stanza
```

#### 8.3.3 Application Encryption Keys (KEKs)

Four master keys encrypt data at rest in the application layer (ADR-0038 — the mechanism is
AES-256-GCM in the app process, never pgcrypto). They do **not** rotate alike, and the difference is
structural rather than a matter of procedure.

**`M34_TENANT_KEK` — rotatable (ADR-0045).** Each tenant's DEK is 32 random bytes *wrapped* under
this KEK, and `tenant_key_ring.current_dek_kek_id` records which KEK wrapped it. Rotation is
therefore additive: introduce the new key as active, keep the old one readable, re-wrap at leisure.

```bash
# 1. Mint the new KEK. The id must be new; it is what stored rings resolve by.
NEW_KEK="kek-$(date +%Y%m):$(openssl rand -base64 32)"

# 2. Move the CURRENT active key into the retired (unwrap-only) list, then set the new active key.
#    Order matters: a deploy that drops the old key before every ring is re-wrapped makes those
#    tenants' ciphertext unreadable. Retired keys are only ever removed AFTER step 4 reports zero.
#    (in .env.production, via SOPS)
#      M34_TENANT_KEK_RETIRED=<previous M34_TENANT_KEK>[,<older entries…>]
#      M34_TENANT_KEK=$NEW_KEK

# 3. Roll the API + worker containers. New tenants wrap under the new KEK immediately; existing
#    rings keep resolving through the retired entry.

# 4. Re-wrap existing tenants by rotating their DEKs (the `tenant.dek_rotate` job re-mints and
#    re-wraps under whatever KEK is active). Which rings still name an old KEK:
#      SELECT current_dek_kek_id, count(*) FROM tenant_key_ring
#       WHERE destroyed_at IS NULL GROUP BY 1;

# 5. Only once that query returns the new kekId alone, prune M34_TENANT_KEK_RETIRED and roll again.
```

**`TWO_FACTOR_ENCRYPTION_KEY` — rotatable once the ring scheme is on (ADR-0034 §3, ADR-0117).** The key is an
*active* key plus a *retired* list, each with an id, and every sealed value names the key that sealed it:

| Variable | Holds |
|---|---|
| `TWO_FACTOR_ENCRYPTION_KEY` | the active key: `<base64 32 bytes>` (what every host runs today; its id is `legacy`) or `<keyId>:<base64 32 bytes>` |
| `TWO_FACTOR_ENCRYPTION_KEY_RETIRED` | optional; comma-separated `<keyId>:<base64 32 bytes>`, read-only. The old bare key is listed as `legacy:<key>` |
| `TWO_FACTOR_SEAL_SCHEME` | `legacy` (the default: new values in the old format) or `ring` (new values in the ring envelope, and re-seal on sign-in) |

A ring value is stored as `<keyId>:<base64 envelope>`: the shared seal primitive (AES-256-GCM, random nonce) under a per-field
key that HKDF-SHA256 derives from the key (`secret` and `backup_codes` never share one), bound to the user, the field and the
key id, so a **ring** value copied to another user, to the other field or relabelled under another id does not open. The id sits
outside the envelope so the count below needs no decryption and a missing key is refused by name. A **legacy** value (every row
today) is `base64(0x01 ‖ nonce ‖ ciphertext ‖ tag)` under the key itself (the legacy format); it has no id, so it is tried under
the active key and then each retired key. The context therefore applies to ring values only: a legacy value gets one when its
row is re-sealed, so the count below is also the measure of how much of the table is still in the legacy format. Reads always
understand both formats. Boot refuses, in every environment, a malformed or
wrong-length key, a retired entry with no id, a repeated id, an id equal to the active one, one key listed twice and a scheme
that is not `legacy` or `ring`, and no message carries key material.

**Two steps, never one.**

1. **Dual-read release, scheme unchanged.** Deploy the release that reads both formats with none of the new variables set. It
   keeps writing the legacy format, so the previous release still reads everything it writes: this step rolls back freely. Do
   not adopt the `<keyId>:<key>` form or the retired list yet; the previous release cannot parse them.
2. **Switch the flag.** Later, set `TWO_FACTOR_SEAL_SCHEME=ring` and redeploy. New enrolments are sealed in the ring envelope,
   and a user's values are re-sealed under the active key on their next successful verification, in the same request, as one
   compare-and-set write: a staff sign-in (TOTP or backup code) moves the secret and the backup codes together, a step-up TOTP
   code or an auditor's moves the secret only. A failed re-seal never fails the sign-in and the next verification tries again. **Rollback after this step needs the flag back to `legacy` AND a release
   that still reads the ring format.** A release from before step 1 cannot open a ring value: that user fails closed (a staff
   password sign-in errors, a step-up code or an auditor's is refused) until they re-enrol. Rows already re-sealed stay ring
   after the flag goes back to `legacy` (only new writes change) and still open.

**Rotation** (annual, or on suspicion). Rehearse all of it in staging first, with enrolled test users on the old key and a
restored copy of a staging backup: steps 1–5 and the restore drill below.

```bash
# 1. Mint the new key and STAGE it: add it to the retired list, leave the active key as it is, and roll. Nothing is sealed under
#    it yet, so this changes no row; it makes every host able to READ the new id before any host WRITES it, so the roll in
#    step 2 has no window in which one host refuses a row another host just moved. The id must be new: it is stored beside
#    every value sealed under it and cannot be renamed later.
NEW_2FA="k$(date +%Y%m):$(openssl rand -base64 32)"
#      TWO_FACTOR_ENCRYPTION_KEY=<unchanged>
#      TWO_FACTOR_ENCRYPTION_KEY_RETIRED=$NEW_2FA[,<entries already there…>]

# 2. SWAP, in ONE change (.env.production, via SOPS): the new key becomes active, the old one retired, the scheme ring. Roll.
#      TWO_FACTOR_ENCRYPTION_KEY=$NEW_2FA
#      TWO_FACTOR_ENCRYPTION_KEY_RETIRED=legacy:<previous bare TWO_FACTOR_ENCRYPTION_KEY>[,<older entries…>]
#      TWO_FACTOR_SEAL_SCHEME=ring
#    (a previous key that already had an id is listed under it: <thatId>:<previous key>). A deploy that sets the new active
#    key without the old key retired makes every existing row unreadable. From the first re-seal on, the new id must be in
#    the active or retired list of EVERY release that can still run: never revert the environment to before step 1, and roll
#    a release back only to one that holds both keys.

# 3. Watch the roll. Re-seal progress is one log line per attempt, with no user, key or value: a staff sign-in logs
#    `two-factor re-seal <outcome>: fields=<…> to=<id>`, and a step-up code or an auditor `two-factor secret re-seal`
#    (outcome `resealed`, `conflict` or `failed`), and the count in step 4.
```

4. Count the rows by format and key id, and repeat until only the new id (and `ring`) remains. Read-only; it selects no
   ciphertext:

```sql
SELECT field, format, key_id, count(*) AS rows
FROM (
  SELECT field,
         CASE
           WHEN value IS NULL THEN 'not sealed (empty, or an auditor''s hashed codes)'
           WHEN value ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:g[A-Za-z0-9+/]*={0,2}$' THEN 'ring'
           WHEN value ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:' THEN 'ring-shaped, unknown version'
           WHEN value ~ '^A[A-Za-z0-9+/]+={0,2}$' THEN 'legacy'
           ELSE 'other (written before ADR-0034, or unrecognised)'
         END AS format,
         CASE WHEN value ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:' THEN split_part(value, ':', 1) END AS key_id
  FROM (
    SELECT 'secret' AS field, secret_encrypted AS value FROM two_factor
    UNION ALL
    SELECT 'backup_codes',
           CASE WHEN jsonb_typeof(backup_codes_encrypted) = 'string' THEN backup_codes_encrypted #>> '{}' END
    FROM two_factor
  ) AS cells
) AS classified
GROUP BY field, format, key_id
ORDER BY field, format, key_id;
```

Once the scheme is `ring`, every `legacy` row is one that has not been re-sealed yet (under the active key or a retired one: the
format carries no id, so the query cannot say which) and every `ring` row names its key. A user who never signs in again is
never re-sealed, and a `plain` row (`other`) is never re-sealed.

5. Remove the old key from `TWO_FACTOR_ENCRYPTION_KEY_RETIRED`, and roll again, only when step 4 shows no `legacy` row and no
   old id, or when you accept re-enrolment of the remainder. Keep the old key in the secret store (restore drill below).

A row still under a removed key fails closed and is never accepted. The API logs one error line, `two-factor value refused: …`,
that says what to fix and carries no ciphertext, user or key: a ring row names its key id (`names key 'k202612', which this
deployment does not hold`), and a legacy row, which carries no id, says that none of the configured keys opens it. Both name
`TWO_FACTOR_ENCRYPTION_KEY_RETIRED`; adding the missing key there restores the row at once. What the user sees depends on the
path: a step-up TOTP code or an auditor's is refused with the audit reason `totp_key_unavailable` (a **ring** row that fails its
context check reads `totp_secret_unreadable` instead; a legacy row names no key, so a damaged or moved one
also reads `totp_key_unavailable`: alert on both reasons), and a staff **password sign-in** answers a server error, before
the second factor is even asked, because Better Auth reads the user's `two_factor` row while signing in and that read refuses.
That includes administrators. A refused step-up or auditor attempt counts toward the lockout like any failed attempt (as an
undecryptable secret always has), so restore the key before those users retry. If the key cannot be restored, the user is
routed through the existing recovery path, which is re-enrolment of 2FA. There is no 2FA reset endpoint, and deleting only the
`two_factor` row is NOT enough: `"user".two_factor_enabled` stays true, so sign-in still asks for a second factor the user can
no longer give or enrol. Under a change ticket, in one transaction:

```sql
BEGIN;
UPDATE "user" SET two_factor_enabled = false WHERE id = '<user id>';
DELETE FROM two_factor WHERE user_id = '<user id>';
COMMIT;
```

The `two_factor` audit trigger records the delete with the secret columns scrubbed and no operator (the actor is `system`), so
the ticket is the only attribution; rehearse this once in staging. The user then signs in with their password and enrols again,
and if MFA enforcement holds the session the bounded window in `docs/runbooks/mfa-enforcement-rollout.md` ("Relaxing for a
bounded window") applies.

**Restore drill of a pre-rotation backup.** A backup taken before the rotation holds rows under the old key, so it restores
into working 2FA only while the old key is still configured. Keep the old key in the secret store for the backup retention
horizon (DR_BCP retention classes), not only until step 4, or accept that everyone in the restored copy re-enrols. Prove it
once in staging: restore a pre-rotation backup into a scratch database, start the API against it with the current environment
(old key not retired): its rows are refused as above; add the old key as `legacy:<key>` in the retired list: they open and
re-seal on the next verification. Record the result in the drill log. A rotation applies to what is written afterwards, and
what it writes is the same seeds under a new key: a backup from before it opens with the old key, and a restore of it brings
back the rows it held (the envelope carries no row version). When a key is replaced for cause, rotate, force re-enrolment with
the recovery transaction above, and remove the old key from the retired list at once: while it is listed it still opens rows.

**Production steps, in order.**

- *Before the deploy of step 1:* nothing to set. Confirm `TWO_FACTOR_ENCRYPTION_KEY` is set and still a bare 32-byte base64
  value, and keep a copy of it in the secret store.
- *After that deploy:* sign in once with a TOTP-protected test account; run the count query: every row is `legacy`.
- *Step 2 (the flag), a later deploy:* set `TWO_FACTOR_SEAL_SCHEME=ring` only. Enrol a test user (the count shows one `ring` row
  under `legacy`), sign in as an existing test user (that row moves to `ring`), and watch the `two-factor re-seal` lines.
- *Rotation:* the procedure above (stage, swap, watch, count, remove), with the old key kept in the secret store after the
  removal. The two new variables reach the containers through the compose environment allow-list
  (`x-app-env`), beside `TWO_FACTOR_ENCRYPTION_KEY`; a variable that is not on that list never reaches the process, so a
  host without the retired list cannot read rows sealed under those keys.

**Medicaid trading-partner secrets — rotatable through the tenant key ring once `M24_CREDENTIAL_SEAL_SCHEME=ring` is live
(ADR-0117).** The two secrets of `state_medicaid_trading_partner_credential` (`client_secret_cipher`, `sftp_key_cipher`; the third
column, `additional_config_cipher`, has no writer) are sealed under the tenant's M34 DEK instead of a key derived from
`M24_CREDENTIAL_ENCRYPTION_KEY`, so they rotate with the tenant DEK (`tenant.dek_rotate`, above) and are shredded with the ring.
A stored value is `<DEK version>:<base64 envelope>` (for example `v1:g…`): the version names the DEK that sealed it, and the
envelope binds the organization, the row id, the column and that version, so a value copied to another row, column or tenant
does not open. A legacy value is plain base64 with no `:`. Reads understand both formats whatever the flag says.

| Variable | Holds |
|---|---|
| `M24_CREDENTIAL_ENCRYPTION_KEY` | unchanged and still required: legacy rows open with it, the backfill reads them with it, and M23 uses it |
| `M24_CREDENTIAL_SEAL_SCHEME` | `legacy` (the default: new values in the old format) or `ring` (new values in the ring envelope, and a save that leaves a secret alone moves it onto the ring). A typo stops the boot; `ring` also needs `M34_TENANT_KEK`, `DATABASE_PLATFORM_URL` and the legacy key, or the boot refuses |
| `M24_CREDENTIAL_BACKFILL_ESCROW_DRILL_CONFIRMED` | `true`, set in the operator's shell only, never in `.env.production`: records that the `M34_TENANT_KEK` escrow restore drill has passed. A real backfill refuses without it unless the shell's `NODE_ENV` is `development` or `test` (it fails closed: an operator's shell usually has no `NODE_ENV`, so do not rely on it being `production`). It is a self-attestation, not proof that the drill happened |

**M24 credentials: operator steps.** Counts, never values: the command and the query below print numbers per column, format and
DEK version, and the audit rows carry ids and counts only.

1. *Before the deploy.* Confirm the M34 ring exists for every tenant that holds a credential (the dry run in step 4 fails for a
   tenant without one, before it touches a row), that the `M34_TENANT_KEK` escrow restore drill has passed and is on record, and
   that `M24_CREDENTIAL_ENCRYPTION_KEY` is in the secret store. `M24_CREDENTIAL_SEAL_SCHEME` is on the compose environment
   allow-list (`x-app-env`); a variable that is not on that list never reaches the process. Take the baseline count (below): every cell is `legacy`.
2. *The deploy (flag unset, so `legacy`).* This release reads both formats and writes the old one: nothing stored changes. Every
   API and worker host must run it before step 3. Save a credential for a test tenant and open it (a submission, or the
   state-channel health probe).
3. *The flag.* Set `M24_CREDENTIAL_SEAL_SCHEME=ring` and redeploy the API and the workers. Save a credential with a secret for a
   test tenant (the count shows one `ring` cell under `v1`) and save another that leaves its secrets alone (its `legacy` cells
   move to `ring`; the log shows `{"m24CredentialReseal":{"outcome":"resealed","column":…}}`, no org, row or value; it is written
   before the save commits, so it is a hint and the count is the proof). A tenant with no usable ring gets a 503
   `CREDENTIAL_KEY_UNAVAILABLE` on a secret save, never a legacy value. Check that EVERY API and worker process booted with
   the flag: each logs `{"m24CredentialSealScheme":"ring"}` once at start-up. A process that logs `legacy` (the variable was
   dropped by an allow-list) keeps writing legacy cells for tenants already on the ring, and those cells reappear in the count.
4. *The backfill, one tenant at a time* (rows nobody edits). In a shell with the app environment and
   `M24_CREDENTIAL_SEAL_SCHEME=ring`: `bun run m24:credential-backfill -- --org <uuid> --check` (counts only), then `--dry-run`
   (opens, seals and reads back every stale value, writes nothing, `wouldMigrate`), then the real run with
   `M24_CREDENTIAL_BACKFILL_ESCROW_DRILL_CONFIRMED=true` (knobs: `--batch 100`, `--pause-ms 250`, `--max-rows 5000`,
   `--deadline-sec 600`; the first three are the defaults). It is safe to stop and re-run; a save that lands in between is kept (`skippedConcurrent`, the next run
   moves it); a value that cannot be opened is counted (`failedUnreadable`, `failedKeyUnavailable`), left as it is, and makes the
   command exit 1. The report's `complete` is true only when no cell is left outside the active DEK version by its stored
   prefix. The audit rows (`m24.credential_backfill.batch` and `.run`) name the run, not the person who ran it (they are
   written as the system actor): record who ran it, and when, in your change ticket. A batch or run that could not move a cell is
   audited as a `failure` at `warn`.
5. *Verification.* The count query shows only `ring` cells under the active DEK version (and `placeholder` rows, which hold
   nothing), and **no `unrecognised` cell** (`complete` looks only at the stored prefix, so a damaged value that happens to carry
   the active version prefix counts as moved; the count query is what shows it); the `m24.credential_backfill.run` audit row
   says `complete`. Do none of the following until this holds for every tenant: retiring the legacy key, dropping an old DEK
   version. The legacy key is still needed by M23 until its secrets are on the ring too ("M23 secrets: operator steps", below) and by any backup of the old rows. The label verifier (`crypto-labels:smoke`)
   skips ring cells; it judges only the legacy ones.
6. *A DEK rotation* (M34 `tenant.dek_rotate`): old cells keep opening by the version they name, new saves seal under the new
   version, and the backfill moves the rest (its "stale" test is "not under the active version"). Do not drop an old DEK version
   from the ring while the count query still shows a cell under it: that cell then fails closed with a refusal that names only
   the public version (`v1`), and the fix is to restore the version, not to re-run anything.
7. *Rollback.* The flag moves freely: back to `legacy` and redeploy, and new values are legacy again; rows already moved stay
   on the ring and the dual-read release still opens them. **The release does not roll back past the dual-read release once
   any ring cell exists**: an older build cannot read `v1:…` values (the value is refused, so a submission for that tenant fails
   until the secret is re-entered), and nothing converts ring cells back to legacy. Before step 3 any rollback is free (every
   cell is legacy). After it, roll back the flag, not the release; if the release must go, the tenant re-enters its secrets
   under `legacy`.

The baseline and verification query (read-only; run as the application role with the tenant set,
`SELECT set_config('app.org_id', '<org uuid>', false);`, so row-level security limits it to that tenant; the command's `--check`
runs the same text for one tenant). A test holds it equal to `CREDENTIAL_FORMAT_COUNT_SQL`:

```sql
SELECT t.organization_id, c.col AS "column",
  CASE
    WHEN c.v = 'ENC:deferred' THEN 'placeholder'
    WHEN c.v ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:g[A-Za-z0-9+/]*={0,2}$' THEN 'ring'
    WHEN c.v ~ '^A[Q-Za-f][A-Za-z0-9+/]*={0,2}$' THEN 'legacy'
    ELSE 'unrecognised'
  END AS format,
  CASE WHEN c.v <> 'ENC:deferred' AND c.v ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:g[A-Za-z0-9+/]*={0,2}$' THEN split_part(c.v, ':', 1) END AS dek_version,
  count(*) AS cells
FROM state_medicaid_trading_partner_credential t
CROSS JOIN LATERAL (VALUES
  ('client_secret_cipher', t.client_secret_cipher),
  ('sftp_key_cipher', t.sftp_key_cipher),
  ('additional_config_cipher', t.additional_config_cipher)
) AS c(col, v)
WHERE c.v IS NOT NULL AND c.v <> ''
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4
```

An `unrecognised` row is neither format (investigate; the backfill leaves it alone). Scope of the move: the row-level context
applies to ring values only (a legacy value is tied to its tenant by the key derivation, not to its row); it re-encrypts the
same secret (a backup from before still opens under the old key, so when a secret is replaced for cause have the tenant
re-enter it too); and the envelope carries no row version. The legacy reader stays on in every scheme and has no switch to
refuse legacy values, so until a tenant's cells are all on the ring the count query is the place to check their format.
Closing the legacy reader once every tenant is `complete` is a separate change.

**M23 stored secrets — the same ring format behind `M23_SECRET_SEAL_SCHEME` (ADR-0117).** Two M23 secrets are sealed with a key
derived from `M24_CREDENTIAL_ENCRYPTION_KEY`: the MAC-portal client secret (`mac_submitter_credential.client_secret_cipher`) and the
tenant clearinghouse account key (`tenant_clearinghouse_config.secret_cipher`). With `M23_SECRET_SEAL_SCHEME=ring` new values are
sealed under the tenant's M34 DEK as `<DEK version>:<base64 envelope>`, exactly the shape of the M24 values above. The envelope
binds the organization, the row id, the column, the DEK version and the row's own facts (MAC: provider entity and jurisdiction;
clearinghouse: vendor and mode), and the two secret kinds use different purpose labels, so a value copied to another row,
organization, column or kind does not open. Reads understand both formats whatever the setting says; a ring value that does not open
gives the same single refusal as a legacy one. The format number in the row's DEK-version column records the format (MAC: `2`
legacy, `3` ring; clearinghouse: `1` legacy, `2` ring); the DEK version is the stored prefix. No migration is involved.

| Variable | Holds |
|---|---|
| `M24_CREDENTIAL_ENCRYPTION_KEY` | unchanged and still required: legacy values open with it and the backfill reads them with it |
| `M23_SECRET_SEAL_SCHEME` | `legacy` (the default: new values in the old format) or `ring` (new values in the ring envelope; every save of a secret writes the ring format). A typo stops the boot; `ring` also needs `M34_TENANT_KEK`, `DATABASE_PLATFORM_URL` and `M24_CREDENTIAL_ENCRYPTION_KEY`, or the boot refuses |
| `M23_SECRET_BACKFILL_ESCROW_DRILL_CONFIRMED` | `true`, set in the operator's shell only, never in `.env.production`: records that the `M34_TENANT_KEK` escrow restore drill has passed. A real backfill refuses without it unless the shell's `NODE_ENV` is `development` or `test`. It is a self-attestation, not proof that the drill happened |

**M23 secrets: operator steps.** Counts, never values: the command and the query below print numbers per kind, format and DEK
version, and the audit rows carry ids and counts only.

1. *Before the deploy.* Confirm the M34 ring exists for every tenant that holds one of these secrets (the dry run in step 4 fails
   for a tenant without one, before it touches a row), that the escrow restore drill has passed and is on record, and that
   `M24_CREDENTIAL_ENCRYPTION_KEY` is in the secret store. `M23_SECRET_SEAL_SCHEME` is on the compose environment allow-list
   (`x-app-env`); a variable that is not on that list never reaches the process. Take the baseline count (below): every cell is `legacy`.
2. *The deploy (setting unset, so `legacy`).* This release reads both formats and writes the old one: nothing stored changes. Every
   API and worker host must run it before step 3, because an older build cannot read a `ring` value. Save a MAC-portal credential and a
   clearinghouse account key for a test tenant and use each (a connection test).
3. *The setting.* Add `M23_SECRET_SEAL_SCHEME=ring` to `.env.production` and recreate the API and the workers
   (`docker compose --env-file .env.production -f compose.yml up -d --no-deps --pull never --wait api worker`; a restart does not
   re-read the file). Save one secret of each kind for the test tenant: the count shows one `ring` cell per kind under `v1`. A tenant
   with no usable ring gets a refusal on the save, never a legacy value. Check that EVERY API and worker process booted with the
   setting: each logs `{"m23SecretSealScheme":"ring"}` once at start-up. A process that logs `legacy` keeps writing legacy values for
   tenants already on the ring, and those cells reappear in the count.
4. *The backfill, one tenant at a time* (values nobody saves again). In a shell with the app environment and
   `M23_SECRET_SEAL_SCHEME=ring`: `bun run m23:secret-backfill -- --org <uuid> --check` (counts only), then `--dry-run` (opens,
   seals and reads back every stale value, writes nothing, `wouldMigrate`), then the real run with
   `M23_SECRET_BACKFILL_ESCROW_DRILL_CONFIRMED=true` (knobs: `--batch 100`, `--pause-ms 250`, `--max-rows 5000`, `--deadline-sec 600`).
   It is safe to stop and re-run; a save that lands in between is kept (`skippedConcurrent`, the next run moves it); a value that
   cannot be opened is counted (`failedUnreadable`, `failedKeyUnavailable`), left as it is, and makes the command exit 1. The
   report's `complete` is true only when no cell is left outside the active DEK version by its stored prefix. The audit rows
   (`m23.secret_backfill.batch` and `.run`) name the run, not the person who ran it: record who ran it, and when, in your change ticket.
5. *Verification.* The count query shows only `ring` cells under the active DEK version (and `shredded` rows, which hold nothing),
   and **no `unrecognised` cell**; the `m23.secret_backfill.run` audit row says `complete`. `complete` looks only at the stored
   prefix, so a damaged value that happens to carry the active version prefix counts as moved; the count query shows the shape, and
   a connection test per tenant shows that the value opens.
6. *A DEK rotation* (M34 `tenant.dek_rotate`): old values keep opening by the version they name, new saves seal under the new
   version, and the backfill moves the rest. Do not drop an old DEK version from the ring while the count query still shows a cell
   under it: that cell then fails closed, and the fix is to restore the version.
7. *Rollback.* The setting moves freely: back to `legacy` and recreate, and new values are legacy again; values already moved stay
   on the ring and the dual-read release still opens them. **The release does not roll back past the dual-read release once any
   ring cell exists**: an older build cannot read `v1:…` values (the value is refused, so a submission for that tenant fails until the
   secret is re-entered), and nothing converts ring cells back to legacy. Before step 3 any rollback is free. After it, roll back the
   setting, not the release; if the release must go, the tenant re-enters its secrets under `legacy`.
8. *The master key.* `M24_CREDENTIAL_ENCRYPTION_KEY` stays required until EVERY legacy value of both modules is on the ring. To
   prove it, run the M24 count query above and the M23 count query below for every tenant: neither may show a `legacy` or an
   `unrecognised` cell, and both backfill runs must report `complete`. A backup taken before the move still holds legacy values,
   and they open only with the old key. The key is also still the root of the clearinghouse credential fingerprints (see the
   paragraph on `M23_CLEARINGHOUSE_RETIRED_FINGERPRINT_KEYS` below), which this setting does not move, so the key stays required
   for them even after every value is on the ring.

The baseline and verification query (read-only; run as the application role with the tenant set,
`SELECT set_config('app.org_id', '<org uuid>', false);`, so row-level security limits it to that tenant; the command's `--check`
runs the same text for one tenant). A test holds it equal to `SECRET_FORMAT_COUNT_SQL`:

```sql
SELECT s.organization_id, s.kind,
  CASE
    WHEN s.v = '[SHREDDED]' THEN 'shredded'
    WHEN s.v ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:g[A-Za-z0-9+/]*={0,2}$' THEN 'ring'
    WHEN s.v ~ s.legacy_shape THEN 'legacy'
    ELSE 'unrecognised'
  END AS format,
  CASE WHEN s.v <> '[SHREDDED]' AND s.v ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:g[A-Za-z0-9+/]*={0,2}$' THEN split_part(s.v, ':', 1) END AS dek_version,
  count(*) AS cells
FROM (
  SELECT organization_id, 'mac_credential' AS kind, client_secret_cipher AS v, '^A[g-v][A-Za-z0-9+/]*={0,2}$' AS legacy_shape
    FROM mac_submitter_credential
  UNION ALL
  SELECT organization_id, 'clearinghouse', secret_cipher, '^A[Q-Za-f][A-Za-z0-9+/]*={0,2}$'
    FROM tenant_clearinghouse_config
) s
WHERE s.v IS NOT NULL AND s.v <> ''
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4
```

An `unrecognised` row is neither format (investigate; the backfill leaves it alone). The row-level context applies to ring values
only (a legacy value is tied to its tenant by the key derivation, not to its row); the move re-encrypts the same secret (a backup
from before still opens under the old key, so when a secret is replaced for cause have the tenant re-enter it too); and the envelope
carries no row version. The legacy reader stays on in every setting.

**Stored webhook payloads — context-bound format behind `WEBHOOK_PAYLOAD_SEAL_SCHEME` (ADR-0117).** The Claim.MD receipts
(`claimmd_webhook_event.payload_cipher`, key `CLAIMMD_WEBHOOK_PAYLOAD_KEY`) and the Stripe events
(`stripe_webhook_event.payload_ciphertext`, key `M35_WEBHOOK_PAYLOAD_KEY`) are stored in one of two formats, told apart by their
prefix: `v1.<iv>.<tag>.<ciphertext>` (the old format) and `v2.<envelope>` (the shared seal envelope, with the key id,
the event id and the vendor in its context, so a ciphertext copied onto another event's row, another vendor's table or
presented under another key id does not open). The event id is the Stripe event id for Stripe and, for Claim.MD, the row's usage,
account number and event id together. The keys do not change and are still not rotatable (rotate only as the notes at each key say).

| Variable | Holds |
|---|---|
| `WEBHOOK_PAYLOAD_SEAL_SCHEME` | `legacy` (the default: new payloads in `v1`) or `bound` (new payloads in `v2`). One variable for both vendors. A typo stops the boot. Reads understand both formats whatever it says |
| `WEBHOOK_PAYLOAD_ACCEPT_V1` | `true` (the default: a stored `v1.` payload is opened, as before) or `false` (reading a stored `v1.` payload fails with the one opaque open error, and a `webhook.v1_payload_refused` log line gives the vendor and a running count, nothing from the row). One variable for both vendors. Only `true` or `false` is accepted; anything else stops the boot. `false` needs `WEBHOOK_PAYLOAD_SEAL_SCHEME=bound`, otherwise the boot stops (a build that writes `v1` must be able to read it). `v2.` payloads open whatever it says |
| `STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS` | Unset (the default): every stored Stripe payload is kept. A whole number of days from 1 to 3650: the sealed payload of an event that finished processing (`processed_at` set) more than that many days ago is cleared to an empty string, once a minute, by the Stripe webhook handler job. The row, its timestamps and its write-audit rows stay (one `stripe_webhook_event.update` audit row per cleared event, with the payload columns scrubbed). An event that has not finished processing keeps its payload. Anything else stops the boot. Claim.MD receipts have their own fixed 90-day rule |

1. *Before the deploy.* `WEBHOOK_PAYLOAD_SEAL_SCHEME` is on the compose environment allow-list (`x-app-env`); a variable that
   is not on that list never reaches the process.
2. *The deploy (flag unset, so `legacy`).* This release reads both formats and writes the old one: nothing stored changes. EVERY
   API and worker host must run it before step 3: a build that predates `v2` refuses a `v2.` value as an unrecognised format (the
   Claim.MD processing job then records `payload_undecryptable` and, after `CLAIMMD_KEY_FAULT_GRACE_DAYS`, marks the receipt `failed`; the
   Stripe handler job records an error on each pass and gives up on the event after `MAX_PROCESSING_ATTEMPTS` (5) passes, a few minutes, so
   the event stays unprocessed even after a good build is deployed).
3. *The flag.* Set `WEBHOOK_PAYLOAD_SEAL_SCHEME=bound` and redeploy the API and the workers. Check that the newest rows start with
   `v2.` (`SELECT left(payload_cipher, 3), count(*) FROM claimmd_webhook_event WHERE payload_cipher IS NOT NULL GROUP BY 1`, and
   the same over `stripe_webhook_event.payload_ciphertext`; counts only, never a value) and that the processing jobs still publish.
4. *Rows already stored* stay `v1` and keep opening; nothing is rewritten and there is no backfill. Claim.MD `v1` rows age out (a settled
   receipt loses its cipher at 90 days). Stripe `v1` rows stay until `STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS` is set and their event is
   that old, and the `v1` reader stays until `WEBHOOK_PAYLOAD_ACCEPT_V1=false`.
   *Turning `v1` reads off.* The two jobs read only a row that has not finished processing, so what keeps `v1` needed is an
   unprocessed row in `v1`. With `WEBHOOK_PAYLOAD_SEAL_SCHEME=bound` live on every API and worker host (so nothing new is written as `v1`),
   run (counts only, never a value):
   `SELECT 'stripe' AS vendor, count(*) FROM stripe_webhook_event WHERE processed_at IS NULL AND processing_attempt_count < 5 AND payload_ciphertext LIKE 'v1.%' UNION ALL SELECT 'claimmd', count(*) FROM claimmd_webhook_event WHERE processed_at IS NULL AND payload_cipher LIKE 'v1.%'`.
   When both counts are `0` and stay `0`, set `WEBHOOK_PAYLOAD_ACCEPT_V1=false`, add it to `.env.production` and recreate the API and the
   workers (a restart does not re-read the file). A processed `v1` row is never read again, so it stays in the table, unread, until retention
   clears it. If `webhook.v1_payload_refused` appears in the worker log, a row did still need `v1`: set the value back (below). A Stripe event whose read was refused counts as a failed attempt, and the handler
   stops picking an event up after 5; after setting the value back, reset those with
   `UPDATE stripe_webhook_event SET processing_attempt_count = 0 WHERE processed_at IS NULL AND payload_ciphertext LIKE 'v1.%'`.
   A Stripe event already at 5 attempts is never read again, so it does not count above.
   *Turning on Stripe retention.* Set `STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS` to the number of days to keep a processed event's payload and
   recreate the API and the workers; the first run after that clears every processed event already older than that, in one statement. Check
   with `SELECT count(*) FROM stripe_webhook_event WHERE processed_at < now() - interval '<N> days' AND payload_ciphertext <> ''`, which
   falls to `0`. The job runs only where the Stripe webhook handler is scheduled (`M35_WEBHOOK_PAYLOAD_KEY` set, and `DATABASE_PLATFORM_URL`
   and `REDIS_URL` present).
5. *Rollback.* The flag moves freely: back to `legacy` and redeploy, and new payloads are `v1` again. **The release does not roll back
   past the dual-read release once any `v2` row exists**: an older build cannot read it. Roll back the flag, not the release; if the
   release must go, first wait until the `v2` rows are settled (Claim.MD: no receipt with `processed_at IS NULL` and a cipher; Stripe: no
   `stripe_webhook_event` row with `processed_at IS NULL` and a `v2.` payload), or accept that those events are lost to that build.
   To undo either new setting, put the value back and recreate the API and the workers: `WEBHOOK_PAYLOAD_ACCEPT_V1=true` (or remove the
   line) reads `v1` again, at once, because nothing was changed in the table; removing `STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS` stops
   further clearing, and a payload that was already cleared stays cleared (it is not restorable except from a backup).

Scope of the context: it does not rotate the keys, it carries no row version (a restored backup brings back the rows it held), and
`WEBHOOK_PAYLOAD_ACCEPT_V1=false` refuses the `v1` format as a whole, with no per-row exception. Claim.MD also keeps a digest of the stored payload (`payload_sha256`) that is
checked on read; Stripe rows keep none.

**Stored DoseSpot webhook bodies — row-bound format behind `DOSESPOT_WEBHOOK_SEAL_SCHEME` (ADR-0117).** Each signature-verified
DoseSpot webhook is stored in `dosespot_webhook_event.raw_body_cipher`, sealed under the tenant's own key-ring DEK (the DEK version is in
`raw_body_dek`). Two formats, told apart by prefix: `v1.<nonce>.<tag>.<ciphertext>` (the organisation in its context) and
`v2.<envelope>` (the shared seal envelope under a per-column subkey of the tenant DEK, with the organisation id, the receipt row id, the
column and the DEK version in its context, so a value copied onto another row or organisation, or relabelled under another DEK version,
does not open). A `v1.` value keeps its organisation-only context, so the row binding applies to `v2.` values. A value that does not open is
refused with one constant error, a failure of the key ring included. No code path reads a stored body back today (the table keeps the
receipt); the format rules below protect whatever reads it next.

| Variable | Holds |
|---|---|
| `DOSESPOT_WEBHOOK_SEAL_SCHEME` | `legacy` (the default: new bodies in `v1.`) or `bound` (new bodies in `v2.`). It changes what the API process writes; reads open both formats whatever it says. A typo stops the boot. It is on the compose environment allow-list (`x-app-env`) |

1. *Deploy first, flag unset.* This release writes `v1.` and opens both. Every API and worker host must run it before the flag is set: a
   release that predates `v2.` cannot open a `v2.` value.
2. *The flag.* Add `DOSESPOT_WEBHOOK_SEAL_SCHEME=bound` to `.env.production` and recreate the API and the workers (a restart does not re-read
   the file): `docker compose --env-file .env.production -f compose.yml up -d --no-deps --pull never --wait api worker`. Check the formats
   (counts only, never a value, as the database owner role because the table is under row-level security):
   `SELECT left(raw_body_cipher, 3) AS format, count(*) FROM dosespot_webhook_event GROUP BY 1`. A new receipt appears as `v2.`; rows already
   stored stay `v1.`, nothing is rewritten, and there is no backfill.
3. *Where it can be seen.* A webhook is stored only for a tenant that has a secret in `DOSESPOT_WEBHOOK_SECRETS`, and DoseSpot is in use only
   for a tenant whose registration is active. Where there is none, the counts stay empty and the setting changes nothing observable; the
   unit and live suites are the evidence.
4. *Rollback.* Set `DOSESPOT_WEBHOOK_SEAL_SCHEME=legacy` (or remove the line) and recreate the API and the workers; new bodies are `v1.` again.
   `v2.` rows already written stay `v2.`: this release opens them and an older release does not, so after a `v2.` row exists roll the flag
   back, not the release below the one that introduced it.

**WP4 write-format settings — rollout order (ADR-0117).** The settings below choose the format NEW values are written in for the
stores that gained the shared seal format after the ones above, and for message bodies. Each defaults to `legacy`, nothing in the repo
sets one, every read opens both formats whatever the setting says, a typo stops the boot (the value is not echoed), and each is on the
compose environment allow-list (`x-app-env`).

| Setting | Values | Store |
|---|---|---|
| `DOSESPOT_CLINIC_SECRET_SEAL_SCHEME` | `legacy`, `ring` | the DoseSpot clinic key |
| `M26_PSR_SEAL_SCHEME` | `legacy`, `ring` | the M26 PS&R raw-file object |
| `M35_PSEUDONYM_SEAL_SCHEME` | `legacy`, `bound` | the M35 pseudonym key row |
| `M16_BEREAVEMENT_SEAL_SCHEME`, `M22_CANDIDATE_VALUE_SEAL_SCHEME`, `M29_INBOUND_SEAL_SCHEME`, `M29_OUTBOUND_SEAL_SCHEME`, `M30_CAHPS_SEAL_SCHEME`, `M31_PORTAL_SEAL_SCHEME` | `legacy`, `ring` | the six dotted ciphers of those modules (the row-less ring value: bound to organisation, column, purpose and DEK version, not to a row; the one exception is the M29 inbound feed credential secret, which is bound to its row) |
| `M2_TAX_ID_SEAL_SCHEME`, `M5_IDENTIFIER_SEAL_SCHEME`, `M23_CLAIMMD_EVIDENCE_SEAL_SCHEME`, `M23_CLAIMMD_INBOX_SEAL_SCHEME` | `legacy`, `ring` | provider-entity tax id, patient SSN and state id, Claim.MD evidence billing TIN, tenant Claim.MD inbox batches |
| `CLAIMMD_PAYLOAD_SEAL_SCHEME` | `legacy`, `bound` | Claim.MD protected payloads |
| `M36_BODY_SEAL_SCHEME` | `legacy`, `ring` | message bodies; stages, backfill and rollback limits are in [`docs/runbooks/m36-body-key-ring.md`](../runbooks/m36-body-key-ring.md) |

1. *All hosts on the release first.* Deploy with the setting unset. EVERY API, worker and listener host must run the release that
   reads the new format before any host is set to write it: a build that predates it cannot open a new value.
2. *Then flip the flag.* Add the setting to `.env.production` for one store at a time.
3. *Then recreate the API and the workers* (a restart does not re-read the file):
   `docker compose --env-file .env.production -f compose.yml up -d --no-deps --pull never --wait api worker`. The M29 inbound setting
   also reaches the MLLP listener, so where a listener is already running recreate the `hl7-listener` service the same way, with
   `--profile hl7-listener` (`deploy.sh` does not roll it).
4. *Rollback.* Put the setting back to `legacy` (or remove the line) and recreate the API, the workers and, where one runs, the
   listener. This changes what new writes
   use and **does not rewrite stored values**: every value already written in the new format stays in it, opens only on a build that
   has the reader, and the release must not be rolled back past the dual-read release once a setting has been flipped. These settings
   rewrite nothing (message bodies have their own backfill, in [`docs/runbooks/m36-body-key-ring.md`](../runbooks/m36-body-key-ring.md), which production runs only when the operator sets the self-attested `M36_BODY_BACKFILL_ESCROW_DRILL_CONFIRMED` and which does not cover a draft or scheduled send that is saved again); the Claim.MD evidence and inbox batch tables refuse
   UPDATE and DELETE, so their legacy rows and readers are permanent and old DEK versions must be retained.

**`M24_CREDENTIAL_ENCRYPTION_KEY`, `MESSAGING_ENCRYPTION_KEY` — not
rotatable today.** Both HKDF-*derive* their per-scope DEK from the master key, so the master key
is not a wrapper that can be swapped: changing it changes every derived DEK, and every existing
ciphertext becomes unreadable at once. Their at-rest format reserves a version byte for a future
two-key read path (ADR-0034 §3), and nothing implements one. Until it does, treat a compromise of either
as requiring a **re-encryption project**, not a rotation — and note that the affected
data is recoverable by re-entry (an operator re-enters a trading-partner
secret) except for message bodies, which are not. Medicaid trading-partner secrets and the M23 MAC-portal and clearinghouse secrets
are the exception once they sit on the tenant key ring (above); the key itself stays unrotatable, and stays required until every
legacy value of both modules is on the ring and, for the clearinghouse credential fingerprints, for as long as they derive from it.

`M24_CREDENTIAL_ENCRYPTION_KEY` also keys the M23 tenant clearinghouse credentials and their **fingerprints** (migrations
1434–1436: an HMAC under a key derived from it, held unique across organizations so one credential belongs to one tenant). Every
fingerprint row records the public id of the key it was computed under (`credential_fingerprint_key_id`; NULL = before 1436). A
re-encryption project for this key must:

1. Before the new value goes live, derive the old value's **fingerprint subkey** (never put the old KEK itself anywhere):
   `bun scripts/m23-derive-fingerprint-subkey.ts < old-kek-file` reads the KEK from stdin (or paste it and press Ctrl-D), never
   echoes it, and prints `subkey=<base64>` and `keyId=<16 hex>`. Check that `keyId` matches the `keyId` the running API logs as
   `M23_FINGERPRINT_KEY`. Put the subkey in `M23_CLEARINGHOUSE_RETIRED_FINGERPRINT_KEYS` (comma-separated, each padded standard
   base64, 44 chars; the API refuses to boot on a malformed entry or on the current KEK itself) when the new value goes live. From
   then on every credential save reserves the key under the new **and** the retired fingerprint keys, so a reservation recorded
   under the old key still collides. A subkey only computes fingerprints: it cannot derive a DEK, so it opens nothing, and each
   tenant's sealed credential must still be re-entered.
2. Have each tenant re-enter its current credential (that save records it under the new key too). Any write to a tenant's config
   whose credential opens (recording a BAA, verifying, activating) also re-reserves it under every configured key.
3. **Retired credentials** (rotated away, or freed by a switch to `outside`) can only be matched while the old value is still
   configured: their plaintext is gone, so they can never be re-fingerprinted. Before removing the old value, list the unreleased
   reservations not under the new key (the API logs its current key id at boot, `M23_FINGERPRINT_KEY`):
   `SELECT organization_id, vendor, credential_fingerprint_key_id, reserved_at FROM tenant_clearinghouse_credential_reservation
   WHERE released_at IS NULL AND credential_fingerprint_key_id IS DISTINCT FROM '<new key id>'`. Each row is one of three things,
   and the rows cannot tell them apart:
   - a credential the tenant has since re-entered (it then also has a row under the new key): nothing to do;
   - a **current credential not yet re-entered** (the tenant's config still holds it under the old key): do NOT release it (the
     release route keeps it anyway); have the tenant re-enter it before the old value goes, or its protection lapses too;
   - a retired one: have platform ops release it, or accept in writing that its protection lapses.
   Removing the old value ends the protection of every reservation only it computed. The API says so at boot (the check runs when
   the platform DB and the credential KEK are both configured; it is an audited cross-tenant platform read): it logs
   `M23_FINGERPRINT_KEY_UNCONFIGURED` (an error, naming only key ids) for held reservations under a key that is neither current nor
   retired, and `M23_FINGERPRINT_KEY` lists the current and retired key ids it loaded. **While any such key id is held, every
   credential save (tenant and platform onboarding lanes) is refused with 503 `CLEARINGHOUSE_FINGERPRINT_KEYS_INCOMPLETE`**; so are
   saves while the check has not finished or has failed (`M23_PLATFORM_CREDENTIAL_CHECK_FAILED`). The fix is to configure the missing
   subkey and restart, or to release (platform ops) every reservation under the unknown key; a refused save re-runs the check at most
   once a minute, so a release lifts the refusal without a restart.
   Rows with a NULL key id (recorded before migration 1436, or re-reserved when the credential could not be opened) cannot be
   attributed to a key: the check counts them and logs `M23_FINGERPRINT_KEY_UNVERIFIABLE` (an error, with the count only); they do
   not block saves. They were computed under the KEK current when they were written. Before removing a retired value, resolve each
   one like the rows above: the tenant re-enters the credential, or platform ops releases it, or you accept in writing that its
   protection may lapse. `SELECT organization_id, vendor, reserved_at FROM tenant_clearinghouse_credential_reservation WHERE
   released_at IS NULL AND credential_fingerprint_key_id IS NULL` lists them.
   Releases happen only through the platform release route: migration 1437's trigger refuses setting `released_at` unless the
   transaction carries the release path's own setting (`app.clearinghouse_release`), so no other app-role code path frees one.

> **Update (M36 WP 2.13, ADR-0058 P1; code on branch `feat/m36-wp213-body-key-ring`, backfill not yet run anywhere):** message
> bodies are moving off `MESSAGING_ENCRYPTION_KEY` onto the M34 wrapped-DEK ring (`tenant_key_ring`), which rotates (a new DEK
> version; old rows stay readable by their recorded version) and shreds (destroying the ring makes ring-sealed bodies unreadable).
> Until the backfill has finished for every tenant, and the backups that hold legacy ciphertext have aged out, the paragraph above
> still applies to the rows still on the legacy envelope. Operator procedure, escrow-drill checklist and rollback limits:
> [`docs/runbooks/m36-body-key-ring.md`](../runbooks/m36-body-key-ring.md).

**Losing `M34_TENANT_KEK` without a retired copy is unrecoverable by design** — it is the same
property that makes the M34 cryptographic shred real, pointed the wrong way. It belongs in the sealed
off-site envelope alongside `SOPS_AGE_KEY` (§8.4).

#### 8.3.2 TLS Certificate Rotation

**Let's Encrypt (public-facing, auto-renewed):**

```bash
# Certbot/acme.sh handles automatic renewal 30 days before expiration
# Verify state:
ssh chartwarden-edge-01 "certbot certificates"

# Check next renewal time
ssh chartwarden-edge-01 "systemctl list-timers | grep certbot"
```

If auto-renewal fails (e.g., DNS challenge issue):

```bash
ssh chartwarden-edge-01 "sudo certbot renew --dry-run"
# Diagnose and fix DNS config
```

**Private CA (internal mTLS):**

Annual rotation; manual procedure in offline secure environment:

```bash
# 1. Generate new intermediate CA cert/key on offline machine
# 2. Sign with root CA private key (held offline)
# 3. Distribute new intermediate CA to all internal services as trust anchor
# 4. Generate new service certs with new CA chain
# 5. Roll out new service certs (rolling restart)
# 6. Old certs valid for 30-day overlap window
# 7. Revoke old certs after rollout complete
```

### 8.4 SOPS / Age Key Management

The age key that decrypts all SOPS-encrypted secrets is a critical artifact:

- **Primary copy** on each production VM in `/etc/chartwarden/age.key` (mode 0400, owner: systemd service user)
- **Backup copy** in sealed envelope in fire safe at primary location
- **Recovery copy** in second sealed envelope at off-site location (trusted secondary holder — currently Fabrice's designated successor; documented separately)
- **Test annually:** decrypt a known SOPS-encrypted file using the off-site copy

If age key suspected compromised:

```bash
# 1. Generate new age key
age-keygen -o new-age.key

# 2. Decrypt all SOPS files with old key
for file in infra/secrets/*.sops; do
  sops --decrypt $file > $file.decrypted
done

# 3. Re-encrypt with new key
# Update .sops.yaml with new public key

for file in infra/secrets/*.decrypted; do
  sops --encrypt $file > ${file%.decrypted}
  rm $file
done

# 4. Distribute new private key to all VMs (over secure channel)
# 5. Update sealed envelope copies
# 6. Verify all services start successfully
# 7. Securely destroy old key copies
# 8. Document the rotation
```

### 8.5 Break-Glass Credentials

For emergency admin access when normal channels unavailable:

- One break-glass `chartwarden_admin` PostgreSQL credential, password sealed in offline envelope
- The object-store admin credential (the SeaweedFS admin pair, §8.1) is not sealed and not break-glass in the strict sense: it is a standing credential on the host (`deploy.sh` generates it into `.env.production` and `object-store-provision` renders it into `s3.json` on every deploy), used only by operators and `scripts/object-store-copy.ts --restore`
- One break-glass SSH key for `chartwarden-edge-01` (host of last resort), sealed

**Usage triggers:**
- Total directory service failure
- Standard credentials compromised
- DR scenario requiring elevated access

**Procedure:**
1. Open sealed envelope; document time and reason
2. Use credential for specific task
3. Immediately rotate after use
4. Reseal new credential

All break-glass usage:
- Logged in physical security log
- Logged in `audit_event` with severity=critical, event_type=`security.break_glass_used`
- Reviewed by compliance officer within 24 hours

### 8.6 Tenant Clearinghouse: Cutover and Operation (ADR-0053 amendment 2026-11-06)

Each tenant chooses its own clearinghouse (`stedi`, `claimmd`, or `outside` = it bills outside ChartWarden) and holds its own sealed
credential and its own vendor BAA. The platform's env vendor (`CLEARINGHOUSE_VENDOR`) now serves **only** the organizations named in
`CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS`.

**Before deploying (cutover).**

1. List every organization that sends through the platform's env vendor today and has no `tenant_clearinghouse_config` row (the
   organizations with rows in `clearinghouse_submission_attempt` or M41 commercial submissions are the ones to check), and put each in
   `CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS` (comma-separated organization uuids, no blank entries; the API refuses a malformed list).
   **Prerequisite:** the list needs the platform vendor bound. With `CLEARINGHOUSE_VENDOR` unset, naming any organization refuses boot
   in production (`names organizations but CLEARINGHOUSE_VENDOR is not set`); set `CLEARINGHOUSE_VENDOR` (`stedi`, `claimmd` or
   `direct_mac`) and that vendor's own credential as well. The production example environment file ships `CLEARINGHOUSE_VENDOR`
   commented out: uncomment it together with the list. An organization with no row that is **not** listed resolves `not_chosen` the moment this ships: its claims (voids included), NOE, NOTR
   and transfer notices are **held** (not failed, no DLQ), and its acknowledgment and 835 pulls skip, **in shadow mode too**
   (`CLAIMS_BILLING_ENFORCEMENT` only governs the HTTP gate; the worker hold is a transport fact). An incomplete list therefore stops
   every unlisted tenant's claims, and a NOE inside its 5-day window runs out while it is held.
2. The listed organizations send PHI under the **platform's** vendor BAA, not one the tenant holds. The API logs their ids at boot
   (`Tenant clearinghouses: organizations served by the platform env binding`, ids only): check the list against it.
3. Do not enable Claim.MD or Stedi notice transmission based on 837I claim support. Current vendor documentation does not verify
   hospice NOE, NOTR, or transfer-notice transaction handling. Those queue jobs remain delayed with a critical, typed capability hold;
   the transport refuses the notice even if `M23_CLAIMMD_NOTICE_UPLOAD_ENABLED=true`. The flag is retained for compatibility but is
   not capability evidence. Direct-MAC notices still require the legacy X12/MAC gateway. A hold is not a filing and does not stop
   CMS deadline risk; work the critical alert through the existing notice worklist/DDE process. Direct-MAC notice jobs remain delayed under `M23_NOTICE_GATEWAY_ARTIFACT_CONTRACT_UNSUPPORTED`; preflight does not decrypt MBI or render X12 when dispatch is known to be unavailable. The existing `/uploads` client posts inline X12 and does not bind an immutable artifact digest, original account/usage, render identity, and durable attempt to the request, so no notice upload occurs. Claim.MD/Stedi are held before rendering and remain refused by the transport.
   The proposed `m23-direct-mac-notice.v1` client and conformance fixtures do not change this runbook state. There is no gateway server or deployment target in the repository, and the versioned client is not composed at boot. Do not release held jobs from a capability response alone: require the approved conformance record, verified durable idempotency/lookup, the correct provider's HHH MAC EDI enrollment and connectivity, and an explicit rollout authorization. Preserve any `sending`/`in_doubt` attempt and reconcile it; never reset its token or send its artifact again automatically.
4. New Claim.MD claim dispatch requires a durable payer route and separate effective 837I enrollment evidence under migration 1488.
   `CLAIMMD_M23_PAYER_ROUTES` values must be reviewed and manually recreated through the authorized M23 setup API/UI; no migration
   treats environment data as verified enrollment. Tenant routes bind to that tenant's active Claim.MD account/mode. Platform routes
   are available only to allowlisted organizations with no active tenant config. Existing environment routes are not a claim-send
   fallback. Stedi's payer behavior is unchanged; `CLEARINGHOUSE_PAYER_ID` remains for legacy/non-Claim.MD contexts.

**Notice deadline and lifecycle interpretation (CM-4C).** The NOE/NOTR worklists and details consume the server-side `deadline`
projection; do not calculate deadlines in a browser or use a queue/HTTP timestamp as proof of timely filing. Chapter 11 §§20.1.1–20.1.2
use five calendar days and require acceptance by the A/B MAC (HHH). The read model compares the persisted event date and target, and
uses only verified M23 acknowledgment `accepted_at` for acceptance/timeliness. An upload receipt, queued request, dispatch start, or
tenant-entered outside-filing date is not MAC acceptance. Transfer-out is not an ordinary NOTR; 8xC/8xD use transaction-specific
prerequisites, not the generic NOE/NOTR deadline. A discharge NOTR final-claim exception is reflected only when an organization-scoped
TOB 814 for that admission and exact discharge date is recorded in a submitted/acknowledged/paid/denied state. Internal exception review
does not equal external approval. The NOE exception-review record is an auditable local evidence workflow only: it records a request or decision only when a human operator supplies protected M22 evidence, and recording a decision requires recent step-up. It does not send a request, grant an exception, change NOE timeliness, or create MAC acceptance. The unified Medicare Notices workspace now projects NOE, NOTR, 8xC and supported 8xD records with page-scoped counts, readiness dimensions and persisted operational issues. Its readiness is metadata-only and must not be interpreted as a protected source revalidation, artifact decryption, or transport authorization. See [M23 notice lifecycle policy](M23_MEDICARE_NOTICE_RENDERING.md#cm-4c--lifecycle-deadlines-and-user-facing-status) and its CM-4C.2/CM-4C.3 sections.

The Billing NOE/NOTR action is intentionally disabled while all external notice transports are unqualified. A status of ready means
internal readiness only. `outcome_unknown` means reconcile the original attempt; do not resubmit. Existing watchdog alerts remain the
operational deadline signal and are not auto-cleared by a request or transport receipt. Persisted operational issues may be assigned,
acknowledged and reviewed in the unified workspace; acknowledgment, assignment and DDE task completion never establish resolution or
MAC acceptance. If the list says the deadline or MAC acceptance is unknown, investigate the persisted source
and acknowledgment evidence; never manually mark it accepted or move the deadline to make it appear timely.

5. Before creating a Claim.MD route, confirm the M23 provider jurisdiction on the route's effective start date, the M5 claim payer's
   linked active M40 Medicare payer, and the intended account/usage. Record enrollment as verified only with vendor or documented
   policy evidence and an authorized billing administrator's step-up. An exemption must reference the documented transaction policy.
   Unknown/pending/rejected/suspended/expired/missing enrollment is held; test credentials never authorize production use.

**What a hold looks like, and what to do.**

- A held job raises one alert per organization, reason and severity per six-hour window (`m23.clearinghouse.unbound_hold`; M41's
  shared crons use `m41.clearinghouse.unbound_with_work`, per queue). A held **NOE, NOTR or transfer notice** alerts at **CRITICAL** (a
  CMS deadline is at stake); a held claim at `warn`; neither absorbs the other, and each re-alerts when a window turns over. The alert
  is the only signal that the work is held. "Alerted" means M36's emitter persisted an alert that resolved at least one recipient
  (persisted, not delivered: out-of-band delivery follows each recipient's own preferences). If the router throws, or the alert
  resolved nobody (an organization with no administrators: `ALERT_NO_RECIPIENT` is logged), it is retried on the next held job; the
  emitter absorbs a retry inside the same window, so such an alert reaches nobody until the window turns over. A stored credential that cannot be opened (`CLEARINGHOUSE_CREDENTIAL_UNREADABLE`) holds the same way:
  the tenant must enter the credential again.
- A **credential rotation** returns a live config to `draft` at once: its notices wait for a connection test (or attestation) and the
  tenant's own re-activation. Do not rotate while a NOE / NOTR is due.
- **Re-recording a changed BAA** (even a `documentRef` typo fix) takes a live config to `verified`: it is held until a platform
  operator re-verifies the new record (`POST /api/v1/platform/tenants/:orgSlug/clearinghouse/baa/verify`) **and** the tenant
  re-activates it. Re-verify promptly; the notice dates do not move.
- **Vendor and mode lock.** While any production attempt is in flight (reserved) or was sent in the last 90 days, the tenant cannot
  change vendor or mode (409 `CLEARINGHOUSE_VENDOR_LOCKED`); it can again only after 90 days with no production attempt. A tenant that
  sends continuously is locked for as long as it does, and no operator override exists (the platform lane runs the same rule and is
  onboarding-only besides). The one exception is a **revoked BAA** (next item): while the vendor BAA is revoked, the tenant, and only
  the tenant, may change vendor or mode or switch to `outside` although production traffic is recent. The exception is not one-shot:
  once the tenant has **left** the revoked vendor, the lock counts only attempts reserved after the departure, so a tenant that picked
  the wrong next vendor can still move on (A to B to C, or A to B to `outside`) while B's own traffic locks B as ever. Sandbox
  (test-mode), released and voided attempts do not lock. A platform operator releases an old credential
  (`POST …/clearinghouse/credentials/release`) under the same 90-day condition counted from ALL attempts, revoked BAA or not.
- **Revoking a vendor BAA (the vendor ended it).** An operator holding `tenant_clearinghouse.revoke_baa_platform` (platform_ops; fresh
  step-up, a human actor) revokes the tenant's recorded BAA with `POST /api/v1/platform/tenants/:orgSlug/clearinghouse/baa/revoke`
  (`Idempotency-Key`; `If-Match` = the `baa.recordedAt` read from `GET …/clearinghouse`; body
  `{"reasonCode": "vendor_terminated", "ticketRef": "SEC-42"}`). **There is no free-text field**: the reason is one of
  `vendor_terminated`, `account_closed`, `baa_expired`, `other`, and the ticket is the one you act under (the tenant can read the audit
  trail, so a ticket reference is all it carries). Limits: 10 revokes per operator (across tenants) and 20 in all per ten minutes; past
  that it answers 429 (a store outage does not block it). Procedure: (1) read the tenant's config and note `baa.recordedAt`;
  (2) revoke; (3) the system tells the tenant (an alert to its billing manager, compliance officer and org administrators, and a
  platform-ops notice to the ops sink and the optional webhook, on every revoke): confirm they saw it. What it does, in one
  transaction under the tenant's own scope: voids the BAA verification, records who and the closed reason, takes a live config out of
  `active`, writes the audit row `m34.tenant_onboarding.clearinghouse_baa_revoked` and publishes `m23.tenant_clearinghouse.baa_revoked`;
  if the audit row or the announcement cannot be written, nothing is revoked. The credential is not touched (the revoke does not need
  the KEK), except a row sealed before migration 1434, which loses its credential with the BAA.
  **What stays held:** the tenant's claim jobs (voids included), NOE, NOTR and transfer notices are held (the held-work alerts above
  fire, the NOE / NOTR / transfer-notice one at CRITICAL and naming `baa_revoked`: a CMS deadline does not move, so revoke only when
  the BAA has really ended), and the claims gate answers 402 `clearinghouse_baa_revoked`. No new job or tick starts after the commit.
  A job already past its pre-flight finishes: an M41 drain re-checks before each row and stops at the next one; an M23 claim or notice
  job already running is not interrupted (at most one per worker slot per queue).
  **What it does not do:** it is not an expiry (a BAA never ends by itself, and no vendor-side signal reaches ChartWarden: an operator
  revokes when told), it frees no credential (the release stays under its own 90-day condition), it deletes nothing, and the platform's
  single Claim.MD webhook cannot apply anything for a tenant's own account.
  **In-flight responses are not received while revoked, by design:** acknowledgments (999 / 277CA) and 835 remittances are pulled only
  through an active config, so the revoke stops their pull too (as a draft or a re-recorded BAA does); they stay with the vendor, and
  once the tenant has left that vendor ChartWarden never pulls them. Fetch any remittance the vendor still owes by hand from the vendor.
  Both pulls (M23's 999 / 277CA crons and M25's 835 pull) raise `m23.clearinghouse.revoked_responses_pending` once per organization per
  day while any production attempt is in flight or was sent within the 90-day window (the same attempt set the lock uses, a proxy:
  M23 has no per-claim adjudication state), with the counts. The revoke's own alert carries the same counts. M41 commercial
  submissions queued for the tenant stay queued and raise `m41.clearinghouse.unbound_with_work`.
  **Getting out:** while revoked, `baa/verify` and the tenant's activation answer 409 `CLEARINGHOUSE_BAA_REVOKED`. The tenant either
  (a) records a NEW BAA (`POST /api/v1/tenant/clearinghouse/baa`; a new agreement, which clears the revocation and starts at
  unverified; the identical document counts), then an operator verifies it and the tenant activates the config again, or (b) leaves
  the vendor: it may change vendor or switch to `outside` although production traffic is recent (the lock exception above), which
  voids the revoked record and the revocation together with the vendor change; a **same-vendor mode change keeps the revocation**.
  **Verifying a re-recorded document that was revoked before:** the platform view's `baa.previousRevocation` says when, and
  `sameDocument` says whether the record is the revoked document (compared on letters and digits). `baa/verify` then answers 409
  `CLEARINGHOUSE_BAA_PREVIOUSLY_REVOKED` until the request carries `"acknowledgePreviousRevocation": true`; the audit row records
  that the earlier revocation was superseded. The tenant never sees the history or the ticket. The operator's own choice write stays
  onboarding-only: an operator can never move a live tenant to another vendor. Revoking a BAA that is already revoked, or never
  recorded, is a 409 (`CLEARINGHOUSE_BAA_REVOKED`, `CLEARINGHOUSE_BAA_NOT_RECORDED`). A second approver is not required (an owner
  decision, not built): the key is held by the one `platform_ops` role.
- **Closure.** There is no purge path for a closed tenant's sealed credential or its held fingerprints. The M34 certified tenant shred
  runs the M23 `billing_record` eraser, which deletes the submission-attempt and interchange-number rows but has no step for
  `tenant_clearinghouse_config` or `tenant_clearinghouse_credential_reservation` (neither grants DELETE to the application or the
  destruction role, and both reference the organization row with `ON DELETE RESTRICT`); the credential is sealed under the platform
  KEK, not the tenant's DEK, so destroying the tenant's DEK does not make it unreadable either. They stay, and the held fingerprints
  keep reserving those credentials, until a database-level procedure removes them.

### 8.7 Claims-Billing Gate: Enforcement Default, Log-Only and the Production Flip (CW-AC-24, ADR-0110 D6)

The gate refuses a tenant's NEW claims and eligibility work (402 `CLAIMS_BILLING_ADDON_REQUIRED`, the reason as the detail code) and
holds its queued new-work jobs while its clearinghouse is not live or its subscription is suspended, paused or canceled. Reads, voids,
NOE / NOTR / transfer notices and in-flight work are not gated by it. The worker hold of §8.6 is a separate transport fact and applies
in every mode.

- **Mode.** `CLAIMS_BILLING_ENFORCEMENT` unset means `enforce`. `shadow` is log-only (the would-deny is logged and recorded, the work
  goes ahead); `off` evaluates nothing. In production either needs `CLAIMS_BILLING_LOG_ONLY_REASON` (20 to 200 characters: the
  decision, who owns the flip, by when; never patient data), or the API refuses to boot. Every boot of every process writes one
  platform audit row, `m23.claims_billing_gate.mode_bound`, with the mode and the reason, so the trail shows when a deployment ran
  log-only, why, and the boot that flipped it to `enforce`. A production boot below `enforce` also logs a warning, and it is never
  unaudited: if that row cannot be written the process refuses to boot (any other boot logs the failure and goes on).
- **What log-only would have blocked.** While `shadow`, each refusal `enforce` would have made (a would-deny, or a failed entitlement
  read that `enforce` answers with 503 or a hold) is a platform-scoped audit row, `m23.claims_billing_gate.would_block`, once per
  process, organization, route or queue, and reason per hour. A void claim an exemption lets through leaves no row, and neither does
  an organization `enforce` would let through. Read them as a platform role (a tenant session sees none):

  ```sql
  SELECT context->>'organizationId'                    AS organization_id,
         context->>'outcome'                            AS outcome,   -- would_deny | would_fail_closed
         context->>'reason'                             AS reason,
         coalesce(context->>'route', context->>'queue') AS site,
         count(*)                                       AS hourly_rows,
         min(created_at) AS first_seen, max(created_at) AS last_seen
    FROM audit_event
   WHERE event_type = 'm23.claims_billing_gate.would_block'
     AND created_at >= now() - interval '30 days'
   GROUP BY 1, 2, 3, 4
   ORDER BY last_seen DESC;
  ```

**Rollout checklist (the production flip can hold claims. Merging this change is itself the flip for any production environment that
does not pin a mode, so step 0 is done before the merge).**

0. **Before this change merges:** the code default is now `enforce`, and `main` auto-deploys. A production environment file with no
   `CLAIMS_BILLING_ENFORCEMENT` enforces at the next deploy. If production is to stay log-only until the review below, put
   `CLAIMS_BILLING_ENFORCEMENT=shadow` and a `CLAIMS_BILLING_LOG_ONLY_REASON` in `.env.production` first and check the boot log
   (`Claims-billing add-on enforcement: shadow`) and the `mode_bound` row. A file that already sets `shadow` or `off` needs the
   reason too: without it the deploy's environment validation fails before any migration or service is touched, and the previous
   release keeps running.
1. Finish the §8.6 cutover (`CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS`): an unlisted tenant with no clearinghouse of its own is already held
   in every mode, and `enforce` adds the 402 on top.
2. Run log-only for a window the owner chooses (at least one full billing cycle), then run the query above. For each organization:
   expected (it has no live clearinghouse, or it bills `outside`: the tenant must choose and activate one) or a fault (a live tenant
   that sends today and would be refused: fix its configuration, or list it in the fallback list, before the flip).
   An empty result is evidence only if every process ran `shadow` for the whole window and every finding was written: check that the
   `m23.claims_billing_gate.mode_bound` rows in the window all say `shadow` (an `off` boot evaluates nothing and records nothing), and
   search the logs for `claims-billing finding not recorded` (a failed audit write leaves a gap there, not in the table).
3. Any `would_fail_closed` row means the entitlement read failed while the work was allowed. `enforce` answers that with 503 and a
   hold, so find the cause (database health, the M23 and M35 readers) before the flip.
4. Confirm no CMS-deadline work depends on a gated path (NOE, NOTR and transfer notices, voids and in-flight claims are exempt).
   The Claim.MD webhook sweep also asks the gate: under `enforce`, the inbound receipts of a refused organization wait as
   `awaiting_entitlement` (kept and re-checked, not published) until it is entitled again, so a tenant whose Claim.MD configuration
   is `not_active` stops receiving responses too.
5. Flip: remove `CLAIMS_BILLING_ENFORCEMENT` and `CLAIMS_BILLING_LOG_ONLY_REASON` (or set `enforce`) and deploy. Confirm the boot
   log says `enforce` and the new `mode_bound` row has `mode: enforce`.
6. Watch for a day: 402 `CLAIMS_BILLING_ADDON_REQUIRED`, 503 `BILLING_ENTITLEMENT_UNAVAILABLE`, held new-work jobs. To roll back, set
   `shadow` with a reason and deploy; held jobs run on their next 15-minute check.

---

## 9. Monitoring & Alerting Operations

### 9.1 Adding New Alerts

```yaml
# alerts/<area>/<name>.yaml in Git
name: <SnakeCaseName>
severity: SEV-1 | SEV-2 | SEV-3 | SEV-4
metric: prometheus_query_expression
condition: > | < | ==
threshold: <value>
duration: <e.g. "5m">
labels:
  module: <module_name>
  team: ops
annotations:
  summary: "Human readable one-liner"
  runbook: "Link to specific section of this doc"
  description: "What is happening; what to investigate"
```

Promote alert via PR. Reviewer checks:
- Severity is justified
- Threshold is non-flaky (false positive rate <5%)
- Annotations point to actionable runbook section
- Existing alerts not redundant

### 9.2 Alert Tuning

#### 9.2.1 False Positive Reduction

Monthly review (cadence §3.3):

```bash
# Pull last 30 days of alert firings
# Categorize: actionable, false positive, low-value

# For each false positive, adjust threshold OR duration OR condition
# For low-value (fired but didn't need to), demote severity or remove
# For actionable, leave as-is
```

#### 9.2.2 Alert Fatigue Indicators

- Same alert firing > 3 times in a week → tune
- Alert resolved itself without action → tune
- Alert ignored for > 1 hour during active hours → demote or remove
- Operator habit of dismissing without reading → critical issue; signals bad alert design

### 9.3 Dashboard Maintenance

Dashboards committed to Git as JSON in `infra/grafana/dashboards/`. Changes via PR:

- Test in staging Grafana first
- PR includes screenshot of new view
- Reviewer checks panels are PHI-free (no patient-identifiable info)

### 9.4 Synthetic Monitoring

Synthetic tests run from external location to verify external availability:

```yaml
# infra/monitoring/synthetic-tests.yaml
- name: backend_health
  interval: 60s
  request:
    method: GET
    url: https://api.wardenx.app/health
  expect:
    status: 200
    body_contains: '"status":"ok"'

- name: status_page
  interval: 300s
  request:
    method: GET
    url: https://status.wardenx.app/
  expect:
    status: 200

- name: tenant_login_flow
  interval: 600s
  request:
    method: POST
    url: https://engrace.wardenx.app/api/v1/auth/synthetic-check
  auth: synthetic-test-token
  expect:
    status: 200
```

Tests run from at least 2 external locations (avoiding single-point-of-monitoring-failure).

---

## 10. Cost & Capacity Operations

### 10.1 Vendor Spend Tracking

| Vendor | Monthly Watch |
|---|---|
| Anthropic | Token usage per capability; per-tenant attribution; budget alarms at 50% / 75% / 90% of monthly cap |
| Twilio | SMS volume; per-tenant attribution; spike investigation if >2× baseline |
| Postmark | Email volume; bounce rate trends |
| Stripe | Fee analysis; chargebacks; failed payment trends |
| Object storage (if cloud) | Storage growth rate; bandwidth costs |
| Proxmox hosting (if colocated) | Power, bandwidth, hardware service |

Monthly review consolidates into a vendor-spend report stored in `docs/ops/cost-reports/<YYYY-MM>.md` (**`docs/ops/` does not exist** — create on first report).

### 10.2 Anthropic Cost Watch — Concrete Procedure

Anthropic spend is the largest variable cost and most worth governing closely:

```bash
# 1. Pull current month token usage from Anthropic dashboard
# (Anthropic Console → Usage)

# 2. Compare to budget
# Engrace-only baseline: ~$X/month for HearthNote Layer 1 only
# With Layer 2 enabled: ~$Y/month projected

# 3. Per-tenant attribution
# Query wardenx audit_event for ai_capability_used events
psql -h chartwarden-db-02 -U readonly -d wardenx -c "
SELECT organization_id, context->>'capability' AS capability,
       SUM((context->>'input_tokens')::int) AS input_tokens,
       SUM((context->>'output_tokens')::int) AS output_tokens
FROM audit_event
WHERE event_type = 'ai.capability_invoked'
  AND created_at > date_trunc('month', NOW())
GROUP BY organization_id, capability
ORDER BY input_tokens DESC;
"

# 4. Compute cost per tenant from token usage × Anthropic rate

# 5. Compare to subscription revenue per tenant
# If cost > 30% of revenue, investigate and potentially impose per-tenant ceiling

# 6. Alert if budget at 90% before month end
```

### 10.3 VM Capacity Monitoring

```bash
# Per-VM resource utilization
for vm in $(get_all_vms); do
  ssh $vm "uptime; free -h; df -h /var/lib/postgresql 2>/dev/null || df -h /"
done

# Specifically watch:
# - Disk usage approaching 80% on chartwarden-db-01, chartwarden-storage-01, chartwarden-backup-01
# - Memory pressure on chartwarden-app-* (frequent OOM kills indicate insufficient RAM)
# - CPU sustained > 80% (need to scale up worker VMs)

# Prometheus alerts:
# - disk_usage > 70% → SEV-3 warning
# - disk_usage > 85% → SEV-2 critical
# - memory_pressure > 80% for 1 hour → SEV-3 warning
# - cpu_load > vcpus*0.8 for 1 hour → SEV-4 informational
```

### 10.4 Scale-Up Procedures

#### 10.4.1 Add Backend Instance (Horizontal Scale)

When current instances at sustained > 70% utilization:

1. Clone Proxmox VM template `chartwarden-app-template`
2. Name: `chartwarden-app-03`
3. Configure networking (assign VLAN 20 IP)
4. Run Ansible role `chartwarden-backend-host` to provision
5. Add to Pangolin upstream pool at weight 0
6. Verify health endpoint
7. Ramp weight to match peers
8. Update VM inventory

#### 10.4.2 Scale Database Vertical

If chartwarden-db-01 needs more resources:

1. Schedule maintenance window
2. Failover to chartwarden-db-02 (DR_BCP §6.1)
3. Shutdown chartwarden-db-01
4. Increase VM resources via Proxmox UI
5. Restart chartwarden-db-01 as new replica
6. Failback after sync complete (optional)
7. Repeat on chartwarden-db-02 in next maintenance window

#### 10.4.3 Scale Storage

TODAY the object store is a single-node SeaweedFS whose data lives in the `seaweedfs-data` volume of the production host (`deploy/production/compose.yml`), so its capacity is that host's disk. When it approaches capacity (disk alerts, §13.1.4; §6.5):

1. Take a fresh coordinated backup first (§5.7).
2. Grow the host disk through the host or hosting provider.
3. Optionally cap a fast-growing tenant with a bucket quota (§6.5).

Adding volumes or nodes to SeaweedFS, verifying capacity from the store, and per-tenant usage reports: **not available in the repo today.** TARGET: a multi-node layout on the cluster platform (ADR-0050); the repo has no procedure for it, so plan it as a major operational change.

### 10.5 Budget Forecasting

Quarterly forecasting:
- Last 3 months actual spend per category
- Customer growth projection (1 tenant now → 2-3 by Phase 2)
- Per-tenant cost model
- 12-month forward projection
- Investment triggers (e.g., "if at 3 tenants, add second backend VM; if at 5 tenants, transition to managed Postgres")

---

## 11. Tenant Operations

### 11.1 New Tenant Onboarding

Steps after sales/contract complete (full automation lives in Module 34 SaaS Tenant Platform; this is the manual fallback / verification):

> **`packages/db/scripts/` DOES NOT EXIST**, and never has. Every `bun packages/db/scripts/*.ts`
> command previously in this chapter was non-executable. Tenant operations are **HTTP routes on the
> M34 platform-ops surface**, not CLI scripts — that is deliberate (each one is ABAC-gated,
> step-up-gated where destructive, and audited; a script bypassing the API would bypass all three).
> Below, each step is either its real route, or marked **NOT IMPLEMENTED** where no equivalent
> exists. All routes need a platform-ops session; `$API` is `https://chartwarden-app-01:3000`.

```bash
# 1. Create the tenant (organization + tenant_account spine)
curl -sf -X POST $API/api/v1/platform/tenants \
  -H "authorization: Bearer $PLATFORM_OPS_TOKEN" -H "content-type: application/json" \
  -d '{"slug":"<slug>","legalBusinessName":"<Legal Name>","displayName":"<Display>"}'

# 2. Create ProviderEntity (CCN)  →  NOT IMPLEMENTED as an operator route.
#    `provider_entity` has no create route on any surface. Today it is seeded by
#    `scripts/db/seed.ts` or written directly via psql. Treat as a DB operation and record it in
#    the change log; do not expect an API.

# 3. Create initial Locations  →  NOT IMPLEMENTED as an operator route (same as step 2).

# 4. Provision the object-store bucket (§6.6) — per-tenant bucket is `tenant-<organizationId>`.

# 5+6. Invite the first admin. Self-serve signup (M34 §5) mints this as part of the signup-intent
#      flow; for a sales-led tenant, use the tenant-scoped invitation surface:
curl -sf -X POST $API/api/v1/invitations \
  -H "authorization: Bearer $ORG_ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"email":"<admin@tenant.com>","roleKeys":["org_admin"]}'
#      The invitee accepts at POST /api/v1/invitations/accept, which creates the membership.
#      NOTE: `org_admin` and `administrator` are two DISTINCT roles — see §7's role catalog.

# 7. Configure tenant settings. The onboarding wizard's org profile route sets the two settings every tenant needs
#    on day one - the display name and the IANA time zone (`org_timezone`); both are validated (an unknown zone is a
#    422 INVALID_ORG_TIMEZONE). The tenant's own org_admin has the equivalent PATCH /api/v1/tenant/org-profile.
#    Other `organization_setting` rows (e.g. `breakglass_cosign_required`) are still written by the owning module's own
#    admin surface or by psql; there is no generic settings CLI or route.
curl -sf -X PATCH $API/api/v1/platform/tenants/<slug>/org-profile \
  -H "authorization: Bearer $PLATFORM_OPS_TOKEN" -H "content-type: application/json" \
  -d '{"orgTimezone":"America/Chicago","displayName":"<Display>"}'     # fresh step-up required

# 8. Set initial feature flags — the M34 admin surface:
curl -sf -X POST $API/api/v1/platform/feature-flags \
  -H "authorization: Bearer $PLATFORM_OPS_TOKEN" -H "content-type: application/json" \
  -d '{"key":"<flag>","enabled":false,"organizationId":"<orgId>"}'
# (Phase 1 defaults; Layer 2 and DocLens initially off)

# 9. Configure billing (if subscription tenant)
# Stripe customer + subscription

# 10. Verify by signing in as admin user
# 11. Confirm BAA executed and on file (compliance check). BAA register writes need a fresh step-up and the
#     `platform_tenant_baa.write_platform` key (the read key alone no longer allows POST/PATCH /platform/baa-register).
#     Going live is two-party and is NOT a status change: the wizard (GET /platform/tenants/<slug>/onboarding) walks the
#     steps in order; when they are settled the tenant's compliance officer attests readiness
#     (POST /api/v1/tenant/go-live/attest, step-up) and a platform operator approves
#     (POST /api/v1/platform/tenants/<slug>/go-live/approve, step-up, written reason). Approval re-checks every activation
#     guard at that moment and answers 409 ACTIVATION_GUARDS_FAILED listing what failed. The approver must be a different
#     PERSON than the attester (409 GO_LIVE_SAME_PERSON: one user with a tenant membership and a platform one counts once),
#     the attestation must be at most 14 days old (409 GO_LIVE_ATTESTATION_EXPIRED) and its attester still an active
#     compliance officer and the assigned one (409 GO_LIVE_ATTESTATION_STALE); a stale or expired attestation is withdrawn
#     with POST .../go-live/revoke so the officer can attest again. Reassigning the compliance officer voids a pending
#     attestation by itself; a platform assignment (PUT .../compliance-officer) needs a written reason and is audited with
#     the operator. The daily onboarding sweep settles steps from facts and never activates a tenant;
#     POST /platform/tenants/<slug>/status with toStatus=active from onboarding is refused 409 GO_LIVE_TWO_PARTY_REQUIRED.
# 12. Tenant added to monitoring dashboards

# 13. Customer success: kickoff call, training, data migration plan
```

### 11.2 Tenant Suspension

Reasons:
- Customer payment failed and grace period expired
- Customer request (pause)
- Compliance issue (suspected misuse)

Effects of suspension:
- All users cannot sign in
- Read-only API still functions for compliance access
- Billing pauses (subscription on hold or paused at Stripe)
- Customer notified
- 90-day window before potential closure

```bash
# Procedure — the M34 platform-ops status transition (ABAC + step-up gated, audited).
curl -sf -X POST $API/api/v1/platform/tenants/<slug>/status \
  -H "authorization: Bearer $PLATFORM_OPS_TOKEN" -H "content-type: application/json" \
  -d '{"status":"suspended","reason":"<reason>"}'

# This sets tenant_account.status = 'suspended'
# Better Auth refuses sign-in for suspended orgs
# Backend middleware blocks mutations except for admin export
# Audit log entry emitted
# Customer notification sent
```

### 11.3 Tenant Closure

Permanent. Triggers data retention countdown.

```bash
# 1. Confirm customer instruction in writing
# 2. Final data export (offered to customer per BAA termination)
# The tenant-export job (M34 §4.3). It produces a real ustar tar.gz with a manifest sidecar;
# an oversized bundle is HELD and needs the SEC-052 approval route before it releases.
curl -sf -X POST $API/api/v1/tenant/tenant-export-jobs \
  -H "authorization: Bearer $ORG_ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"reason":"BAA termination — final export"}'
# Platform-ops list + oversized approval:
#   GET  $API/api/v1/platform/tenant-export-jobs
#   POST $API/api/v1/platform/tenant-export-jobs/<id>/approve-oversized

# 3. Verify export integrity; transmit to customer via secure channel

# 4. Schedule data destruction per retention rules
# Retention period: per Architecture §24 clinical record retention
# Actual destruction: after retention period elapses

# 5. Set organization.status = 'closed'
# 6. Revoke all memberships
# 7. Final audit log entries
# 8. Stripe subscription canceled
# 9. Compliance officer signs off
```

### 11.4 Data Subject Access Requests (DSAR)

HIPAA Right of Access — patient requests their own records:

```bash
# 1. Verify patient identity (must be via tenant agency since they're the covered entity)
# 2. Determine scope (full record vs. specific date range vs. specific document)
# 3. Tenant agency initiates the export via Module 22 / admin UI
# 4. ChartWarden assists with export generation if needed

# The M34 DSAR export job (tenant-scoped; the tenant IS the covered entity, so this runs on the
# tenant's own surface, not platform-ops).
curl -sf -X POST $API/api/v1/tenant/dsar-export-jobs \
  -H "authorization: Bearer $ORG_ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"patientId":"<uuid>","reason":"HIPAA Right of Access"}'
#   GET  $API/api/v1/tenant/dsar-export-jobs            — status
#   POST $API/api/v1/tenant/dsar-export-jobs/<id>/fulfill
#   POST $API/api/v1/tenant/dsar-export-jobs/<id>/extend — the one 30-day extension

# 5. Tenant delivers to patient per HIPAA timeline (30 days; one 30-day extension allowed)
# 6. Document fulfillment in audit log
```

### 11.5 Data Portability Requests

Patient requesting electronic copy in transferable format (HIPAA right):

```bash
# 1. Same identity verification as DSAR
# 2. Generate FHIR R4 bundle (preferred portable format)
# NOT IMPLEMENTED as a FHIR bundle. The DSAR job above is the only patient-record export path,
# and it does not emit a FHIR R4 bundle: M28's FHIR read surface returns hardcoded 404/empty-Bundle
# with no data path, and bulk `$export` has neither a route nor a worker. Until that lands,
# portability is served by the DSAR export in its native format.

# 3. Deliver via secure channel
```

### 11.6 Compliance-Driven Data Holds

Legal hold (litigation, audit, investigation) per Architecture §24.3:

```bash
# 1. Compliance officer triggers
curl -sf -X POST $API/api/v1/legal-holds \
  -H "authorization: Bearer $COMPLIANCE_TOKEN" -H "content-type: application/json" \
  -d '{"scope":{"patientId":"<uuid>"},"reason":"<docket>"}'
#   GET  $API/api/v1/legal-holds              — active holds
#   POST $API/api/v1/legal-holds/<id>/release — release when the obligation lapses

# 2. All matching records' retention_class flipped to 'legal_hold'
# 3. Retention jobs skip 'legal_hold' records
# 4. Audit event: data.legal_hold_applied
# 5. Documentation: hold notice retained in legal docs folder
```

---

## 12. Compliance Operations

### 12.1 Annual HIPAA Security Risk Analysis

Mandatory annually per HIPAA Security Rule §164.308(a)(1)(ii)(A). Scope:

- All ePHI created, received, maintained, transmitted by ChartWarden
- All systems, applications, devices touching ePHI
- All third-party services receiving ePHI

Process:

1. January: engagement with qualified external assessor (contract in place by then)
2. Document review: policies, procedures, training records, audit logs
3. Technical review: architecture, controls, vulnerabilities
4. Site walkthrough or remote equivalent
5. Findings report
6. Risk mitigation plan with timeline
7. Sign-off by compliance officer and engineering
8. Filed for 6+ years per §164.316(b)(2)

### 12.2 Quarterly Access Review

```bash
# 1. Pull active users by role
psql -h chartwarden-db-02 -U readonly -d wardenx -c "
SELECT u.email, u.name, o.slug, m.status, m.accepted_at, 
       (SELECT MAX(created_at) FROM audit_event WHERE actor_user_id = u.id) AS last_active
FROM \"user\" u
JOIN membership m ON m.user_id = u.id
JOIN organization o ON o.id = m.organization_id
WHERE m.status = 'active'
ORDER BY o.slug, u.email;
"

# 2. For each tenant, the org_admin certifies that each user listed:
#    - Is still employed/contracted
#    - Has access appropriate to current role
#    - Has used the system in past 90 days (dormant accounts flagged)

# 3. Revoke memberships for departed users
# 4. Update roles for changed responsibilities
# 5. Disable dormant accounts (no login in 90 days)
# 6. Document certification with timestamp and signature
```

### 12.3 Audit Log Review

Monthly, compliance officer reviews:

```sql
-- High-risk events from past month
SELECT event_type, actor_user_id, organization_id, severity, context
FROM audit_event
WHERE created_at > date_trunc('month', NOW()) - INTERVAL '1 month'
  AND created_at < date_trunc('month', NOW())
  AND severity IN ('warn', 'critical')
ORDER BY severity DESC, created_at DESC;

-- Admin actions (cross-tenant for platform_ops, sensitive within tenant for org_admin)
SELECT event_type, actor_user_id, organization_id, context
FROM audit_event
WHERE event_type LIKE 'admin.%' OR event_type LIKE 'platform.%'
ORDER BY created_at DESC LIMIT 100;

-- PHI export events
SELECT *
FROM audit_event
WHERE event_type IN ('phi.exported', 'phi.bulk_read', 'patient.exported')
ORDER BY created_at DESC;

-- RLS denials (cross-tenant attempts — should be zero or very low)
SELECT * FROM audit_event WHERE event_type = 'security.rls_denied';
```

Findings documented; anomalies investigated.

### 12.4 BAA Renewal Tracking

Quarterly:

```bash
# Pull BAA inventory
# (Spreadsheet or, when Module 40 MDM matures, vendor table)

# Status per vendor:
# - In force (date range)
# - Expiring within 90 days → renewal in progress
# - Expired → immediate action
# - N/A (vendor doesn't handle PHI)

# Required BAAs in place:
# - Anthropic (in negotiation as of Phase 1 design)
# - DoseSpot (executed)
# - Twilio HIPAA tier (executed)
# - Postmark HIPAA tier (executed)
# - Hosting provider (if Proxmox colocated — varies)
# - Off-site backup provider (per choice)
# - External clinical partners that receive PHI via Module 22
```

### 12.5 Policy Review

Annual review of every policy:

- Information Security Policy
- Data Classification Policy
- Access Control Policy
- Incident Response Policy
- Backup and Recovery Policy
- Acceptable Use Policy
- Vendor Management Policy
- Workforce Training Policy
- Sanction Policy
- Privacy Policy (HIPAA Privacy Rule §164.520)
- Notice of Privacy Practices (for direct-to-patient via portal)
- Breach Notification Policy
- Risk Management Policy

Each policy:
- Reviewed for currency
- Updated for any architectural / regulatory changes
- Re-signed by compliance officer + ChartWarden leadership
- Distributed to workforce (training updates)
- Filed in `docs/policies/<name>-vYYYY-MM.md` (**directory does not exist** — create on first policy)

### 12.6 Workforce Training

Annual training mandatory per §164.308(a)(5):

- HIPAA Privacy and Security Rule basics
- ChartWarden-specific policies
- Phishing awareness
- Incident reporting procedures
- Password/credential hygiene

Trainings tracked; completion required for continued access; refresher annually.

---

## 13. Routine Incident Response

### 13.1 SEV-3 Common Scenarios

#### 13.1.1 Slow Query Alert

```
Alert: db_query_p95_high
```

1. Check Grafana DB dashboard for which query
2. Investigate via §5.4
3. If new query: add appropriate index, deploy
4. If existing query slowed: data growth? Vacuum issue? Recent migration?
5. Mitigation: query timeout limits prevent runaway

#### 13.1.2 Worker Queue Backlog

```
Alert: bullmq_queue_depth_high
```

1. Identify which queue
2. Check worker logs for processing errors
3. If errors transient: workers will catch up
4. If sustained errors: investigate root cause
5. Temporary: add worker concurrency
6. Long-term: investigate why job creation rate exceeds processing

#### 13.1.3 Replication Lag

```
Alert: db_replication_lag_high
```

1. Check primary write rate — heavy spike?
2. Check replica disk I/O — bottleneck?
3. Check network between primary and replica
4. If conflict (replica running long query): kill the conflicting query if safe
5. If structural: increase replica resources

#### 13.1.4 Disk Space Approaching Threshold

```
Alert: disk_usage_high (70% warning, 85% critical)
```

1. Identify which VM and which mount
2. Common: PG data dir, audit_event partitions (rotate older to cold), object-store data (the `seaweedfs-data` volume)
3. Procedure:
   - PG: vacuum, archive old partitions, possibly grow volume
   - Object store: lifecycle rule review (§6.2; only the `m25-835/` expiry is applied today), per-tenant bucket quota (§6.5), disk growth (§10.4.3)
   - Backup VM: extend retention vs. archive to off-site

#### 13.1.5 Certificate Expiration Approaching

```
Alert: tls_cert_expiry_soon (30 days, 7 days)
```

1. Verify auto-renewal status (Let's Encrypt)
2. If auto-renewal blocked, debug DNS or ACME challenge
3. Manual renewal if needed (§8.3.2)

### 13.2 SEV-4 Routine Scenarios

| Scenario | Response |
|---|---|
| Backup verification soft failure | Review log; rerun verification; investigate if pattern |
| Dependency security warning (non-critical CVE) | Add to next patch cycle |
| Single non-prod environment failure | Wait until business hours; fix |
| Outdated dependency PR (Renovate) | Schedule for next patch cycle |

### 13.3 Common Quick Fixes

#### "Backend is slow"

```bash
# 1. Check load balancer health
ssh chartwarden-edge-01 "/etc/chartwarden/lb-cli show"

# 2. Check per-instance latency
curl -w "@curl-timing.txt" -sf https://chartwarden-app-01:3000/health

# 3. Check DB connection pool
ssh chartwarden-app-01 "psql -h localhost -p 6432 -U pgbouncer pgbouncer -c 'SHOW POOLS;'"

# 4. Check for slow queries (§5.4)

# 5. Check Sentry for new errors

# 6. Check external dependency health (Anthropic, DoseSpot)
```

#### "I can't log in"

```bash
# 1. Verify Better Auth service
curl -sf https://api.wardenx.app/api/v1/auth/health

# 2. Check session table state
psql -c "SELECT COUNT(*) FROM session WHERE expires_at > NOW();"

# 3. Check Valkey session storage
redis-cli PING

# 4. User account state
psql -c "SELECT email, status FROM \"user\" WHERE email='<email>';"

# 5. Membership state
psql -c "SELECT * FROM membership WHERE user_id=<id>;"
```

#### "Claim won't validate"

```bash
# 1. Identify which rule failed
# Check claim.validation_result for the claim

# 2. If rule failure expected: user follows remediation hint
# 3. If rule misbehaving: bug; investigate Module 23 §11.A logic
```

---

## 14. On-Call Procedures

### 14.1 Going On-Call

Checklist (at start of shift):

- [ ] PagerDuty schedule check — confirmed primary
- [ ] Phone configured for PD ringer override
- [ ] Laptop with VPN tested working
- [ ] Bastion access tested
- [ ] Status page admin access tested
- [ ] Acknowledged handoff from outgoing on-call

### 14.2 Receiving an Alert

Within 5 minutes (SEV-1) / 15 minutes (SEV-2) / 1 hour business hours (SEV-3) / next-business-day (SEV-4):

- [ ] Acknowledge in PagerDuty
- [ ] Open incident channel (Slack #incident-<id>)
- [ ] Start incident timeline doc
- [ ] Triage: real issue vs. alert false positive?
- [ ] If real: declare severity, follow appropriate runbook
- [ ] If false positive: silence alert temporarily, file ticket to retune

### 14.3 Going Off-Call

Handoff log format:

```markdown
# On-Call Handoff — YYYY-MM-DD

## Open incidents
- INC-<id>: <title> — <severity> — <status>

## Watch items (not incidents, but monitor)
- <observation>

## Customer commitments
- <commitment> due <date>

## Vendor escalations in progress
- <vendor> case <id>

## Notes for next on-call
<free-form>
```

### 14.4 Escalation Paths

| Scenario | Escalation |
|---|---|
| Cannot resolve SEV-1 within 30 min | Engage IC (if not already); consider engaging external consultant |
| Suspected security breach | Compliance officer + counsel within 1 hour |
| Database corruption | Pause; double-check before any restore; consider engaging PG consultant |
| Customer-impact incident running > 2 hours | IC reviews with customer success; consider customer-side compensation |
| Multi-customer impact | All hands on deck; escalate communications |

---

## 15. Routine Maintenance Windows

### 15.1 Pre-Maintenance Checklist

- [ ] Customer notification sent ≥ 7 days in advance
- [ ] Status page maintenance event scheduled
- [ ] Backup completed within last 24 hours
- [ ] Rollback plan documented
- [ ] Smoke tests prepared for post-maintenance
- [ ] On-call available throughout window

### 15.2 During Maintenance

- Status page updated when maintenance starts
- Updates every 30 min if longer than 1 hour
- Internal incident channel even though planned (for documentation)

### 15.3 Post-Maintenance

- Smoke tests pass
- Status page returned to operational
- Customer notification of completion (if customer-impacting)
- Post-maintenance report in next weekly review

---

## 16. Tooling & Access Management

### 16.1 Bastion / SSH Access

- All production SSH via bastion VM (`chartwarden-bastion-01`)
- Bastion has its own MFA-protected admin authentication
- All SSH sessions audited (recorded session logs retained 6 years)
- Per-engineer SSH keys; no shared keys
- Keys rotated annually (§8.2.1 equivalent for keys)

### 16.2 Database Admin Access

```
Connection rules:
- chartwarden_app: from backend VMs only, via PgBouncer, password-authenticated
- wardenx_replicator: from replica VM only, IP-restricted
- chartwarden_readonly: from observability VM and explicit engineer connections, audit-logged
- chartwarden_admin: from migration runner only OR break-glass; password sealed offline
- postgres (superuser): break-glass only
```

Database admin access (chartwarden_admin or postgres role):

- Triggered by maintenance or emergency
- Logged in physical security log
- Audited in audit_event with event_type=admin.db_access_initiated
- Time-bound: session must end within stated window

### 16.3 Production Access Policy

| Role | Read access | Write access | Approval required |
|---|---|---|---|
| Engineer (Fabrice) | Yes (via tools) | Yes (deploys) | Self-approved at solo dev phase; PR review at multi-engineer phase |
| Compliance Officer | Yes (audit log) | No | N/A for read |
| External consultant | Time-bound, audited | No | Compliance officer approval + contract on file |
| Vendor support | No direct access | No | N/A — vendors troubleshoot via support tickets |

### 16.4 Audit of Admin Actions

Every admin (chartwarden_admin role, platform_ops user) action audited:

- Logged in audit_event
- Reviewed monthly by compliance officer
- Anomalies investigated

### 16.5 Platform Role Grants (platform operators, AI Safety Owner)

Platform authority is a role KEY that only confers anything on a **platform-owned** role row
(`organization_id IS NULL`): the `platform_*` keys and `ai_safety_owner` (GAP-003 / GAP-096). A
tenant-owned row carrying one confers nothing, migration 0318 refuses to insert a `platform_*` one, and
the M3 role routes refuse to create or assign any of them (`422 RESERVED_ROLE`). The M34 platform-ops
console therefore cannot bootstrap its own first operator. The one production path is the operator CLI
`scripts/db/platform-role.ts`:

```bash
# Grant (idempotent: a re-run reports "already granted" and writes nothing)
DATABASE_ADMIN_URL=<owner connection> bun run db:platform-role grant \
  --email ops@example.com --org <org slug or id> --role platform_ops --ticket CHG-1234

# Revoke (idempotent: "not granted (nothing to revoke)" when there is no binding)
DATABASE_ADMIN_URL=<owner connection> bun run db:platform-role revoke \
  --email ops@example.com --org <org slug or id> --role platform_ops --ticket CHG-1235
```

- **Allowed keys** are exactly the platform keys a predicate reads (`PLATFORM_GRANTABLE_ROLE_KEYS` in
  `packages/auth/src/roles/platform-reserved.ts`): `platform_owner`, `platform_admin`,
  `platform_billing_admin`, `platform_support_t2`, `platform_sales`, `platform_ops`, the three onboarding duty roles
  `platform_baa_steward`, `platform_go_live_approver` and `platform_pricing_operator` (CW-AC-22, split off `platform_ops`: see
  [the rollout checklist](../runbooks/m34-platform-console-hardening.md)), `platform_security_owner`, `ai_safety_owner`, `superadmin` ([ADR-0112](../adr/ADR-0112-superadmin-platform-role.md):
  one role that reads as `administrator`, `org_admin` and every platform role; grant it to at most two named
  people, only in the ChartWarden platform org, and only while the second-factor matrix is enforced (the code default; not relaxed by `CHARTWARDEN_MFA_ENFORCEMENT=false`); the CLI and a
  `membership_role` trigger (which also fires in a `replica` session) both refuse an organization that has a
  `tenant_account`, and a second trigger refuses giving the platform org one while it holds the binding). Any
  other key is refused before the database is touched.
- **Separation of duties (CW-AC-22).** `platform_go_live_approver` is the second party of the two-party go-live, so the CLI refuses to bind it to
  any account that holds `platform_ops`, `platform_baa_steward` or `platform_pricing_operator` on ANY of its memberships (and refuses those
  roles on an approver's account): `PLATFORM_ROLE_CONFLICTS` in `packages/auth/src/roles/templates.ts`. `superadmin` is outside the rule by
  design, and two accounts held by one person are not detectable, so the go-live guards also compare accounts.
- **A grant needs an ACTIVE membership** in the named org. A platform role is bound to a membership; the CLI
  never creates users or memberships. A **revoke** also reaches a suspended membership, so an offboarded holder's
  binding cannot lie dormant and return on reactivation.
- **`superadmin` needs a non-tenant organization, and nothing creates one.** M34 onboarding always adds a
  `tenant_account`, and the CLI and the migration 1501 triggers refuse that for this role. The ChartWarden
  platform organization and its first membership are therefore created by an operator with SQL (an
  `organization` row with no `tenant_account`, then the user and an active `membership`), and only then granted
  with the CLI. Only the grant is audited under the ticket (the CLI sets its correlation id); run that SQL in a
  transaction that first sets `app.correlation_id` to the same change-ticket reference and paste it on the ticket. The triggers are `SECURITY DEFINER` and need an owner that bypasses RLS (a superuser, as in
  production's compose); do not apply migration 1501 as a non-superuser owner.
- **Connection.** Use the owner connection the migration runner uses (`DATABASE_ADMIN_URL`, else
  `DATABASE_URL`). `chartwarden_app` cannot write platform-owned rows.
- **What it writes.** It upserts the platform-owned role row (one per key, `role_platform_key_idx`), adds
  the key's M35 template permission grants (`PLATFORM_OPS_ROLE_GRANTS`) for keys already in the
  `permission` mirror (it warns about missing ones; run `bun run db:sync:permissions` first), deletes any
  legacy tenant-owned row with the same key in that org, and binds the role to the membership. Revoke
  deletes only the binding; the platform-owned row stays for other holders.
- **Audit.** All writes run in one transaction with the M4 write-audit triggers live. Each `role`,
  `role_permission` and `membership_role` change lands in `audit_event` with
  `correlation_id = ops-cli:platform-role:<grant|revoke>:<ticket>:<uuid>`. The CLI prints that id; record
  it on the change ticket. `actor_user_id` is NULL because the operator acts on a database connection,
  so the ticket is the attribution. Find the rows with
  `SELECT * FROM audit_event WHERE correlation_id LIKE 'ops-cli:platform-role:%:CHG-1234:%'`.
- **Effect.** Role keys are re-read on every request. Cached permission sets expire within 5 minutes, except a
  `superadmin` set, which is never cached, so revoking it bites on the next request even if the holder signs in
  again. Revoking `superadmin` also deletes the holder's sessions (only when a binding was removed).
- **`clinical_safety_lead` is not granted here.** It is a tenant role. It carries the AI Safety Owner
  authority only on a deployment started with `CHARTWARDEN_SINGLE_TENANT_DEPLOYMENT=true` (M32 §4.7).
- Review platform-role holders in the §12.2 quarterly access review:
  `SELECT u.email, r.key FROM membership_role mr JOIN role r ON r.id = mr.role_id JOIN membership m ON m.id = mr.membership_id JOIN "user" u ON u.id = m.user_id WHERE r.organization_id IS NULL AND r.category = 'platform_staff'`.

### 16.6 M18 EVV capture: device-attestation flag

`EVV_DEVICE_ATTESTATION_ENFORCED` (`.env.production`; `true` or `false`, anything else refuses boot) controls whether EVV check-in, check-out and offline-sync require a valid session device attestation and bind to the session's device. **Default (unset) is OFF**, because no attested mobile client exists yet (ADR-0035); turning it on before one does makes every production capture return 403. Off: capture records the clinician's most-recently-approved device (ties broken by smallest device id), and a client-supplied `evvDeviceId` is accepted only when it is an approved device of that same clinician's membership (the event records against it); any other id returns 403. The assigned-clinician and visit-window guards, break-glass non-bypass and whole-batch offline-sync checks apply in both modes. The backend logs which mode EVV runs in at boot (`M18 EVV capture: ...`). Changing it needs a backend restart.

> **WARNING: do NOT set `EVV_DEVICE_ATTESTATION_ENFORCED=true` yet.** The session-device binding compares the
> session's attestation row id with `evv_device.m2_device_attestation_id`, which is written once at device
> self-registration. Every re-attestation revokes the old attestation row and inserts a new id, so after the
> first attestation expiry or re-attest no approved device matches the session and **every capture returns
> 403**. Enabling the flag requires the binding to move to a stable identity (the device key fingerprint)
> first; that is a tracked follow-up. While the flag is off, `capturedAt`, coordinates and accuracy are
> client-asserted (the server checks the visit window and geofence against what the client sends, not against
> a device-attested clock or fix), so treat EVV timestamps and positions as unattested until it is enabled.

### 16.7 M18 EVV geofence: the geocode dependency (GAP-054)

M18 decides each capture's geofence from the distance between the device fix and the patient's **geocoded service address** (`patient_address.geocode_lat` / `geocode_lng` on the current primary address, read through M5's `PatientAddressReader`). **Nothing in the codebase populates those columns today**: M5's `m5.geocode_address` processor exists as pure code but has no geocoder adapter, no queue worker and no consumer of `patient.address_changed` bound at boot, and no route accepts a coordinate. Until the columns are filled, every capture records `gpsQuality = no_geofence_baseline` (`geofenceDecision = fail_no_baseline`) and is accepted as advisory; no `m18.evv.at_patient_address` event fires, so M17's EVV-driven visit advance stays quiet; and no `geofence_breach_recorded` alert is raised for those captures (a breach needs a measurable distance). Supervisors see the state only as the `no_geofence_baseline` badge on the event, not as an alert.

**Rollout order: geocode first, then rely on the geofence.** Do not treat a green deploy as proof the geofence works.

1. Populate `geocode_lat` / `geocode_lng` for every active patient's current primary address (an operator back-fill under the audited admin credential, or the geocoder adapter once one is approved; sending patient addresses to a third-party geocoder is a disclosure decision, see INTEGRATIONS §routing, and a self-hosted engine keeps them in-perimeter).
2. Check coverage: the backend logs `GAP-054: ...` at boot (warn while any active patient lacks a coordinate or coverage cannot be measured) and exposes `chartwarden_patient_ungeocoded_active_total` on `/metrics` (`-1` = not measured, for example no `DATABASE_PLATFORM_URL`). The target is `0`.
3. Spot-check one capture on the Docker stack: it should return `gpsQuality` of `high` / `acceptable` / `outside_geofence`, not `no_geofence_baseline`.

The gauge counts active patients whose current primary address has no coordinate; a visit pinned to a different, non-primary address is approximated by the primary one. New addresses added after the back-fill stay un-geocoded until the job (or an operator) fills them, so keep the gauge on an alert.

### 16.8 M36 acknowledgment queue: overdue and latency gauges (WP 4.9, ADR-0076)

`/metrics` exposes the supervisors' unacknowledged queue as platform-wide numbers (no tenant, user, request or patient label): `chartwarden_m36_ack_overdue_total` (waiting requests past their deadline), `chartwarden_m36_ack_failed_unreachable_total`, `chartwarden_m36_ack_oldest_overdue_seconds`, `chartwarden_m36_ack_escalation_stalled_seconds` (ADR-0079: age of the oldest request the escalation sweep should already have handled, 0 when none or when `messaging.escalation_timers` is off for the tenant; alert on `> 300` and on `== -1`), `chartwarden_m36_ack_latency_samples` and `chartwarden_m36_ack_latency_seconds{stat="mean"|"max"}` (acknowledgment latency over the trailing 24 h). `-1` means not measured (no `DATABASE_PLATFORM_URL`, or an organisation could not be counted); it is never reported as 0. The repo ships no alert rules: scrape them and alert on, for example, `chartwarden_m36_ack_oldest_overdue_seconds > 900` or `chartwarden_m36_ack_latency_seconds{stat="mean"} > 900`. Independently, the per-minute `messaging.ack_escalation_sweep` raises an ops notice (the log line `platform-ops notice [m36.ack.queue_overdue|m36.ack.latency_high]` and the optional `OPS_ALERT_WEBHOOK_URL` webhook) per organisation, once per breach and at most hourly while it lasts (claimed once across the fleet on the platform Valkey since ADR-0079; per process only when Valkey is unreachable), whether or not `messaging.escalation_timers` is on. The notice names the organisation id and counts only. `/metrics` is unauthenticated in the app and the production nginx config returns 404 for it, so scrape it on the internal backend port. Look at the requests themselves in the app at `/messaging/unacknowledged` (needs `messaging.review`).

---

## 17. Document Maintenance

### 17.1 This Document's Lifecycle

Reviewed quarterly minimum.

Update triggers:

- New procedure devised in response to an incident
- Existing procedure proven inadequate
- Infrastructure changes affecting commands or addresses
- Vendor changes
- Personnel changes

### 17.2 Sign-off Trail

| Version | Date | Reviewer | Notes |
|---|---|---|---|
| v0.1 | 2026-06-08 | Fabrice | Initial document; spans Phase 1 routine operations |

---

## 18. Module 34 — SaaS Tenant Platform Operations (Addendum)

This addendum covers the platform-ops procedures introduced by Module 34 (SaaS Tenant Platform). Once M34 is live it is authoritative over the manual fallback in §11.1: provisioning, cryptographic shred, and support sessions are M34-orchestrated, and this section is the operator's checklist for driving and verifying them. Catastrophic shred-worker recovery (crash mid-phase) lives in DR_BCP §14A.2; the security boundaries (DEK lifecycle, `tenant_platform_writer`) live in Security Hardening §22.

### 18.1 Tenant Provisioning Checklist (M34 §7.1)

Phase 1 is platform-ops-driven (Phase 3 self-serve is gated behind `m34.self_serve_signup`, deny-default). For each new tenant:

- [ ] Step-up satisfied (`passkey_recent_5min`) before the call
- [ ] `POST /api/v1/platform/tenants` with: legal business name, billing contact, breach-notification contact, intended first-admin email, plan label
- [ ] Provision worker (single-concurrency, **idempotent on `tenant_account_id`**) completed each step:
  - [ ] `tenant_account(status='provisioning')` inserted
  - [ ] `m34_provision_tenant_key_ring(...)` (SECURITY DEFINER) created the key ring with `current_dek_version='v1'`, KEK-wrapped DEK populated
  - [ ] Per-tenant bucket `tenant-<orgId>` created, with the logical prefix set `documents,generated,intake,claims,cost-reports,exports` inside it (§6.6). Retention and lifecycle rules per prefix are TARGET (§6.2, §6.3): the worker creates the bucket only
  - [ ] M2 `createOrganization(...)` returned `orgId`, patched onto `tenant_account.organization_id`
  - [ ] Eleven canonical `onboarding_task` rows seeded from `onboarding_task_template`
  - [ ] `tenant_invitation` issued (magic link, `expires_at = NOW()+14d`) and dispatched via M36 PHI-sanitized channel
  - [ ] `m34.tenant.provisioned` outbox emitted; state `provisioning → onboarding`
- [ ] **Verification (surveyor query):** `tenant_account_status_event` trail + per-step `audit_event` reconstruct provisioning end-to-end, in order, with actor identity preserved
- [ ] **BAA gate noted:** the `onboarding → active` transition refuses unless an `executed` BAA exists with >90 days to expiry (§18.3 / M34 §7.5)

**Idempotent resume (per M34 §7.7).** If the worker failed mid-way, re-run it — partial rows survive and it resumes from the last completed step. If the DEK was created but the tenant bucket was not, the re-run creates the bucket and proceeds. If the object store is down, the worker fails and backs off; the tenant remains in `provisioning` until manual intervention. Never hand-craft the key ring or the tenant bucket outside the worker.

### 18.2 Cryptographic Shred Approval Workflow (M34 §7.2)

A tenant is shred-eligible only when **all three** conditions hold. Confirm each before approving:

- [ ] **No legal hold** on the tenant or any in-scope record (a `legal_hold` retention class anywhere blocks)
- [ ] **Retention window elapsed** (`tenant_account.retention_ends_at <= NOW()`)
- [ ] **M4 two-approver destruction certificate approved** (the cert requires a second approver per M4 D4)

**Workflow:**

1. The daily `tenant.shred_eligibility_check` cron finds tenants with `retention_ends_at <= NOW()` and no legal hold, emits `m34.tenant.retention_window_reached`, transitions `retained → destruction_pending`, and M36 alert `tenant.shred_pending_approval` routes to the **platform security owner**.
2. Security owner reviews and either **denies** (returns to `retained` with a deferral note) or **approves**.
3. Approval triggers `requestDestruction('saas_tenant_platform_class', {orgId})` against M4 → M4 issues a **pending** destruction certificate → the **second approver** approves it (M4 D4).
4. With the certificate approved, a platform-ops actor invokes `POST /api/v1/platform/tenants/:orgId/shred` with `passkey_recent_2min` step-up **plus the certificate id**.
5. The `tenant.shred` worker runs the four-phase sequence. **Crash recovery and the Phase-3 irreversible boundary are in DR_BCP §14A.2.**

**Operator guardrails:**

- Never approve while a legal hold is present anywhere in scope.
- Never bypass the M4 second approver — a single-approver shred is not permitted.
- A Phase 1 that throws is not a refusal; re-post the shred with the SAME certificate id. The M8 `encounter_record` eraser throws `DegradedError` before any write when `DATABASE_DESTRUCTION_URL` is unset or names a role outside `chartwarden_destruction`; set it and re-post. Its three transactions (shred, tombstone, delete) are each idempotent, and a retry's certificate counts cover only what the retry changed. Destruction does not purge `audit_event` before/after images (they keep clinical values the write-audit denylists do not name) or `failed` outbox dead letters (reason text); see M8 spec §3.6 "What survives".
- If the **eraser-refusal gate** aborts the shred (any eraseFn returned `refused_part_two_retention`), the tenant correctly returns to `retained` with refused-row counts on the certificate. **This is the intended outcome — do not force the DEK destruction.** The DEK is the only key for legally-retained 42 CFR Part 2 ciphertext; `tenant.shred_eligibility_check` re-fires when the Part 2 obligation lapses.

### 18.3 Support-Session Escalation (M34 §7.4)

When a ChartWarden engineer needs access to a tenant's PHI (e.g., a support ticket requiring chart inspection):

1. The **tenant compliance officer** issues a `support_consent_grant` (`POST /api/v1/tenant/support-consent-grants`) with scope, optional `patient_ids`, `grant_reason`, and `expiresAtIsoOffsetHours ≤ 72`; step-up required. The grant is M4-audited and M36-alerted to platform-ops.
2. The engineer (`passkey_recent_5min`) opens a session: `POST /api/v1/platform/support-sessions` with the `grant_id`. The ABAC predicate `support_session_actor_distinct_from_grantor` **refuses if actor == grantor** (D16). Session `expires_at = LEAST(grant.expires_at, started_at + 8h)`.
3. PHI **write** requires per-action elevation: `POST /api/v1/platform/support-sessions/:id/elevate` (`passkey_recent_2min`), M4-audited and M36-alerted to the grantor.
4. The session ends by tenant revocation (cascades), `expires_at`, or manual close; M36 alert `support_session.expired`.

**Escalation triggers — when to pull in the security owner / compliance officer:**

- **Part 2-heightened session** (grant is `patient_scoped` and an in-scope patient carries an M39 Part 2 designation): the session is **read-only**, every access is `severity=critical` with the Part 2 marker, and elevation is **refused**. If the support task genuinely needs a write, escalate — it cannot be done under support session; the tenant must act.
- **Unusual grant pattern** (the same compliance officer issuing many grants, or grants for patients outside an obvious support context): surfaces in M33 dashboards — review with compliance.
- **Break-glass** (no-consent emergency access, D21): `severity=critical`, `actor_kind='break_glass'`; compliance officer reviews within 24 h (cross-ref §8.5 break-glass procedure).

For the forensic reconstruction of who accessed which patient under which grant, use the queries in **DR_BCP §14A.3**.

---

## Appendix A — Cheat Sheets

### A.1 "Something Is Wrong" Quick Triage

```
Where to start?
│
├── Is patient care affected? → Check DR_BCP §2.3 SEV-1
├── Is billing affected? → SEV-3, this doc §13.1
├── Is a single tenant affected? → Investigate tenant config
├── Is everyone affected? → Check infrastructure (DB, backend, edge)
├── Is it intermittent? → External dependency? Network?
└── Just got a Sentry alert? → Read the trace, follow code path
```

### A.2 Common Commands

```bash
# Backend health
curl -sf https://api.wardenx.app/health

# DB health
psql -h chartwarden-db-01 -U postgres -c "SELECT NOW();"

# Replica lag
psql -h chartwarden-db-02 -U postgres -c "SELECT NOW() - pg_last_xact_replay_timestamp();"

# Valkey ping
redis-cli -h chartwarden-data-01 PING

# Object store health (production: SeaweedFS; run from the deploy directory)
docker compose --env-file .env.production -f compose.yml ps seaweedfs
curl -sf http://127.0.0.1:9000/healthz && echo ok

# Backup status (single-host stack, §5.7)
docker compose --env-file .env.production -f compose.yml -f compose.backup.yml exec backup cw-backup.sh marker
# Backup status (multi-VM target)
ssh chartwarden-db-01 "sudo -u postgres pgbackrest --stanza=chartwarden info"

# All VMs status
for vm in $(get_all_vms); do
  echo -n "$vm: "
  ssh $vm "uptime" 2>&1 | head -1
done
```

### A.3 Emergency Contacts

(Stored in `docs/ops/contacts.yaml`, encrypted via SOPS for sensitive entries — **`docs/ops/` does not exist yet**)

- Fabrice direct: ___
- Compliance officer / counsel: ___ (when contracted)
- DoseSpot enterprise support: ___
- Anthropic enterprise support: ___
- Twilio enterprise support: ___
- Postmark enterprise support: ___
- Stripe support: ___
- NGS (MAC J6) EDI hotline: ___
- Oregon Medicaid (OHA) EDI: ___
- iQIES (CMS) help desk: ___
- Hardware vendor support: ___
- Hosting provider (when not Proxmox-self-hosted): ___
- Cyber insurance carrier (Phase 2): ___

---

## Appendix B — Glossary

| Term | Definition |
|---|---|
| **Blue-Green** | Deploy pattern with two identical environments; traffic shifts gradually |
| **Hot-fix** | Urgent code change deployed outside normal release cadence |
| **PITR** | Point-In-Time Recovery |
| **DLQ** | Dead-Letter Queue |
| **DSAR** | Data Subject Access Request |
| **MAC** | Medicare Administrative Contractor |
| **OHA** | Oregon Health Authority |
| **NGS** | National Government Services (Medicare MAC J6) |
| **Renovate** | Automated dependency update bot |
| **SAML/OIDC** | Single sign-on protocols |
| **SOPS** | Secrets management tool (Mozilla) |
| **Age** | Modern file encryption tool used with SOPS |
| **Vacuum** | PostgreSQL maintenance to reclaim dead tuples |
| **WAL** | Write-Ahead Log |
| **HPM** | High-Performance Memcache (terminology no longer used; included for legacy refs) |
| **CIS** | Center for Internet Security (benchmarks) |
| **CVE** | Common Vulnerabilities and Exposures |
| **SBOM** | Software Bill of Materials |

---

## Appendix C — Module 33 (Reporting & Dashboards) Operations

M33 reads **exclusively from the hot-standby replica** via `withReportSession` (`default_transaction_read_only=TRUE`, `application_name='m33_tile'`, tiered `statement_timeout`). It owns no clinical write path; its ops surface is **replica freshness**, **MV refresh health**, and **scheduled-report delivery**.

### C.1 Replica-lag monitoring

A lag-probe singleton queries `pg_stat_replication` every **30 s**. Freshness SLO: steady-state **p50 < 2 s / p95 < 30 s**.

- **Warn at 600 s (10 min)** of lag, with **two-consecutive-probe hysteresis** (one spike does not alarm). On breach the probe emits **`m33.lag.exceeded`** → M36 warn alert to the admin channel → a top-of-page degradation banner appears, and tiles stamp a lag-adjusted `dataFreshnessSeconds` (or fall back to the Valkey `on_demand` cache). Recovery is symmetric: **`m33.lag.recovered`** clears the banner.
- **Align with the platform alert ladder:** replication lag **>60 s SEV-3 / >5 min SEV-2 / >30 min SEV-1**. M33's 10-min warn sits between SEV-3 and SEV-2 — it degrades the reporting surface gracefully well before the SEV-2 page.
- **User-facing lag is rounded to the nearest minute** (no timing-oracle); admin surfaces see precise seconds.
- **Scrape:** `m33_replica_lag_seconds`, `m33_replica_lag_state{fresh|degraded|stale}`.

### C.2 MV-refresh failure handling

Three refresh tiers live in `materialized_view_metadata.refresh_strategy`: `nightly` (02:00 tenant-local cron), `incremental` (outbox-subscriber, 5-second debounce per MV), `on_demand` (Valkey 5-min TTL). All refreshes run `REFRESH MATERIALIZED VIEW CONCURRENTLY` on the **`report.mv_refresh`** BullMQ queue, keyed on `mv_key` (max one in-flight refresh per MV; redelivered events inside the debounce window do not re-refresh).

- **Backoff + retry:** a failed refresh retries with BullMQ backoff and increments `consecutive_failures`. **Alert gate: 3 consecutive non-critical failures OR 1 critical-tier failure** → **`m33.mv.refresh_exhausted`** → M36 **critical** alert to `report_admin` / `org_admin`. Success emits `m33.mv.refresh_succeeded` and resets the counter.
- **SLO:** per-MV refresh **p50 < 60 s / p95 < 300 s / p99 < 900 s** (900 s = alert threshold).
- **Admin manual refresh:** the console `/reports/admin/mvs` shows per-MV status with a **`Refresh now`** trigger (perm `report.admin.mv_refresh`, `platform_admin_scope`), **rate-limited 1/min**.
- **Scrape:** `m33_mv_refresh_total`, `m33_mv_consecutive_failures`.

### C.3 Scheduled-report failure triage

Scheduled runs (`report_schedule_run`: `queued → running → rendered_pending → rendered_complete → delivered → failed`) emit a render request to M22 and deliver via M36. Triage by typed `failed` reason:

| Reason | Meaning | Action |
|---|---|---|
| `STATEMENT_TIMEOUT` | Query exceeded the 300 s scheduled tier | Refine the definition's filters / row_limit; re-run. Sinks to `failed`. |
| `M22_RENDER_FAILED` | M22 render errored | Auto-retries **≤ 3**, then **auto-pauses** the schedule; investigate M22 health, then resume. |
| `RECIPIENT_LOST_ACCESS` | A recipient's access was revoked between schedule and send | **Non-fatal** — that recipient is dropped, the run still delivers to the rest (`recipient_count_after_revoke_check`). |
| `MV_REFRESH_LAG` | The backing MV last refreshed > 24 h ago | The run **proceeds on the last snapshot** with an `mvStale=true` footer; fix the underlying refresh failure (§C.2). |

**At-most-once** per `(schedule_id, scheduled_for)` (unique index) — a `failed` run never blocks the next scheduled run for the same schedule, and a redelivery cannot double-send.

### C.4 Chaos drills (§9.8)

- **Replica down** → fall back to primary with a 30 s timeout + banner; reporting stays read-only.
- **Refresh-worker-pool down** → manual `Refresh now` still works; freshness chips go red.
- **Primary failover** → reconnect < 30 s; in-flight scheduled runs retry on the next cron tick.

---

**End of CHARTWARDEN_OPS_RUNBOOK v0.1.**

<!-- verified-against: 6a6eb454a12a · 2026-08-14 -->
