# ChartWarden — Development Runbook

How to build, verify, and extend the ChartWarden monorepo. This is the Phase 0 output: a
buildable skeleton with CI-enforced architecture fitness. **No business logic yet** —
Phase 1 builds feature modules against the gates described here.

> Authority: architecture docs win over module/UI specs. The **manifest**
> (`architecture/module-manifest.ts`) is the single source of truth for what each module
> owns. See [ADR-0005](adr/ADR-0005-manifest-single-source-of-truth.md) and
> [ADR-0027](adr/ADR-0027-phase-0-toolchain-and-scaffold.md).

## Prerequisites

- **Bun ≥ 1.3** (`.nvmrc` pins Node 22 for tooling that wants it). All scripts run via `bun`.
- Optional: `dot` (Graphviz) only for `bun run arch:graph` (artifact-only; never in the gate path).

## First run

```bash
bun install            # resolves from the committed bun.lock (hoisted linker, see bunfig.toml)
bun run build          # tsc -b across the project-reference graph
bun run arch:fitness   # scaffold parity + the fitness gates (incl. report freshness checks)
bun run test           # Vitest: boot smoke test + fitness-gate self-test (red/green)
```

All four are green on a clean checkout, and CI (`.github/workflows/ci.yml`) runs them on every PR.

## The commands

| Command | What it does |
|---|---|
| `bun run build` / `typecheck` | `tsc -b` the whole graph; `clean` removes build output. The compiler is TypeScript 7 (native), run by path (`scripts/tsc-bin.ts`): a bare `tsc` or `bunx tsc` can resolve to the TypeScript 6 copy beside it. 7.x has no stable JS API, so scripts and tests that parse code import `@typescript/typescript6`, and `patches/` points `openapi-typescript` and `dependency-cruiser` at the same copy (dependency-cruiser 18.9 supports 7.1+, not 7.0.x, and silently cruises zero modules without it). Delete a patch when its tool supports TypeScript 7.x. |
| `bun run scaffold` | (Re)generate the tree from the manifest (idempotent; never overwrites hand-authored files). |
| `bun run arch:parity` | `scaffold --check` — fails on tree↔manifest drift or orphan packages. |
| `bun run arch:boundaries` | dependency-cruiser: module import boundaries, leaves, vendor-adapter + helper-table rules. Runs under `bun --bun`: dependency-cruiser 18 exits at start-up on a host Node outside `^22 \|\| ^24 \|\| >=26` (Node 25 included), and Bun reports a supported version on every machine (`scripts/__tests__/tooling-runtime.test.ts`). |
| `bun run arch:tables` | table ownership — no cross-module schema access. |
| `bun run arch:tenancy` | three-column rule, canonical `app.org_id`, no dangerous RLS shapes. RLS policy predicates are judged on the migrations' **net effect** (replayed in apply order), and the rule's audit/key-ring exemptions are scoped to a single statement — never a policy body. |
| `bun run arch:ddl` | PostgreSQL DDL legality (partition keys, CHECK subqueries, duplicate enums). |
| `bun run arch:gaps` | event-catalog `mN.` naming, seam-registry completeness, PHI RLS/audit presence. |
| `bun run arch:offset-cursors` | rejects direct `offset`/`nextOffset` stringification (the #999 regression pattern); offset lists use signed, list/filter-bound route-kit cursors. |
| `bun run docs:ui` | UI screen-spec corpus consistency. |
| `bun run arch:ai-governance` | AI capability catalog ↔ per-capability docs parity (AI Governance §4.1/§4.4). |
| `bun run arch:ai-messaging-readonly` | The M36 AI folder (`36-messaging/ai/`) imports no send/order/write path; the two messaging capabilities are high-risk HITL; the live proof exists (ADR-0095 §4). |
| `bun run status:matrix` / `arch:status-matrix` | (re)generate / freshness-check the per-module implementation-status matrix (`audit/implementation-status/`); hard-fails on orphan (unowned) schema/migration tables. |
| `bun run ui:parity` / `arch:ui-parity` | (re)generate / freshness-check the UI implementation-parity report (`audit/ui-parity/`); hard-fails on duplicate screen id/path, unknown `requiredPermission`, or an unregistered `screens.ts`. |
| `bun run arch:fitness` | all of the above (parity + every fitness gate, including the report freshness checks). |
| `bun run test` | Vitest self-tests. |
| `bun run lint` / `lint:fix` | Biome — **blocking** in CI (#33). The repo's only automated a11y enforcement outside the E2E axe scans. |

> **One rule is deliberately off.** `lint/style/noUnusedTemplateLiteral` is disabled in
> `biome.json`. Backticks mark SQL in this codebase — 1676 statements across 216 files — and the
> rule fires only on the ~31 that happen to be single-line with no interpolation. Obeying it would
> make the corpus *less* consistent, and would force backslash-escaping the moment a statement
> contains a literal (SQL quotes values with single quotes). The rationale lives here because
> `biome.json` is strict JSON and cannot carry a comment.

> **Biome 2 (#1272).** `files.includes` pins the file types Biome 1.9.4 checked (JS/TS/JSON/CSS);
> Biome 2 would otherwise take YAML and SVG too and put `.github/workflows/` and the compose files
> under the formatter. `organizeImports` keeps v1's specifier order (`identifierOrder:
> "lexicographic"`); what still moved is `import type` before `import` from one source and merged
> duplicate imports. `noComponentHookFactories` reads any capitalised function bound inside another
> function as a component, so name test and route helpers in camelCase (`actorA`, not `A`) and write
> openapi-fetch mock clients as `GET() {…}`, not `GET: () => …`. A branch cut before the Biome 2
> bump needs one `bun run lint:fix` after rebasing. Biome 2 ignores a `biome-ignore` comment placed
> between a JSX element's attributes: put it above the opening tag.


### Local demo data (`bun run db:reset`)

`bun run db:reset` is `docker compose down -v` → `docker compose up -d postgres redis rustfs` →
`db:wait --expect-empty` → `db:migrate` → `db:seed:all`. **Compose is the only local provisioning
path** (F-016 / #43): there used to be a second one, a standalone `wardenx-postgres` container on
port 5440, and `db:reset` straddled both — it destroyed the 5440 volume and then migrated and seeded
the 5432 compose database, which was never reset. `db:wait --expect-empty` now asserts the database
really is empty before migrations replay, so that class of mismatch fails loudly instead of silently
seeding on top of existing data.

**Existing dev volume after the database/dev-credential rename.** The local database is now named
`chartwarden` (was `wardenx`) and the dev role passwords, object-store credentials and compose volumes carry
the `chartwarden-` prefix (`chartwarden-compose-pgdata|rustfs|clamav`). A stack created before that has a
`wardenx` database with the old role passwords, so it cannot be reused: run `docker compose down -v`
(or `bun run db:reset`), optionally `docker volume rm wardenx-compose-pgdata wardenx-compose-minio
wardenx-compose-clamav` for the orphaned old volumes, re-copy `.env.example` to `.env` (or edit the
`DATABASE_*` URLs and `CHARTWARDEN_APP_PASSWORD` by hand), then `bun run db:migrate && bun run db:seed:all`.

**Local object store: RustFS (was MinIO), and the `chartwarden` Compose project.** The dev stack and CI run
RustFS (`rustfs/rustfs`, S3 on `:9000`, console on `:9001`, root key `chartwarden` /
`chartwarden-object-store-dev-secret`). Production runs SeaweedFS (ADR-0050 D6). The backend uses the
vendor-neutral `OBJECT_STORE_*` contract; the old `MINIO_*` names are no longer read, so a stale `.env` that still
sets them leaves object storage unconfigured (uploads answer 503). If yours still sets
`MINIO_SECRET_KEY=chartwarden-minio-secret`, replace the old names with `OBJECT_STORE_*` and use
`OBJECT_STORE_SECRET_KEY=chartwarden-object-store-dev-secret`.
`docker-compose.yml` also sets `name: chartwarden`, so containers, images and volumes are `chartwarden-*` /
`chartwarden_*` whatever the checkout directory is called. To move an existing stack (previously the
directory-named `wardenx4` project) without losing data:

1. `docker compose -p wardenx4 stop`.
2. Copy each volume, e.g. `docker volume create chartwarden_chartwarden-compose-pgdata && docker run --rm -v
   wardenx4_chartwarden-compose-pgdata:/from:ro -v chartwarden_chartwarden-compose-pgdata:/to alpine cp -a /from/. /to/`
   (same for `-clamav`).
3. `docker compose up -d rustfs`, then copy the old MinIO objects across: run the old MinIO image on another
   port against the old volume and copy with `scripts/object-store-copy.ts`, which keeps each object's SHA-256.
   A plain `rclone` / `mc mirror` copy drops it, and the app's verified reads then refuse those objects.
4. `docker compose up -d`; remove the old `wardenx4-*` containers and, once checked, the old volumes.

`cp .env.example .env` is sufficient; the full onboarding runbook is
[`docs/START_PROJECT.md`](./START_PROJECT.md).

The fourteen seed steps live in `db:seed:all`, their own script, so CI's `e2e` job seeds through
exactly the chain `db:reset` runs rather than a copy of it that can drift. Two prerequisites are not
enforced by the chain itself and each one aborts it partway:

- **The backend must already be running** (`bun run dev:backend`). Only the first few steps talk to
  Postgres directly; the rest drive the real REST API as signed-in demo users, precisely so RLS,
  ABAC and the state machines are exercised rather than bypassed.
- **`REDIS_URL` must be set for that backend.** `db:seed:scenario-billing` reaches M27's
  `refresh-inputs`, which enqueues a trial-balance pull; with no queue connection the port is
  unbound and the step fails.

CI runs all of this: the `e2e` job migrates, boots the backend, runs `db:seed:all` and drives the
18-spec Playwright suite against it, so a break in the demo-data path is now reported rather than
found by the next person who tries to bring the stack up.

Roles matter in the seeds because they matter in the product. `db:seed:staff` creates ten discipline
personas (`CREDENTIALS.local.md`), and the scenario seeds sign in as whichever one is actually
entitled to each action — the physician signs the §418.22(c) certifications, the RN case manager
holds the caseload, the administrator does intake and activation. A seed that signs everything as
the administrator does not work, and should not: `cti.is_hospice_md` is an attribute gate, and no
number of permission keys satisfies it.

The fitness gates are **armed-but-inert**: they pass with no source and begin enforcing
automatically as a module's schema/seams/events land.

### Runtime login roles (deployment precondition)

The migrations define NOLOGIN carrier roles only — deployment (or a local full-stack run) must
provision the LOGIN credentials the backend's optional pools connect as:

```sh
PROVISION_DATABASE_URL=postgres://postgres:...@host/db \
CHARTWARDEN_PLATFORM_PASSWORD=... CHARTWARDEN_DESTRUCTION_PASSWORD=... \
bun run db:provision-roles
```

creates `chartwarden_platform_login` (inherits the enumerated `chartwarden_platform` carrier + the
BYPASSRLS **attribute** — attributes are not inherited, so it sits on the login role) and
`chartwarden_destruction_login` (`IN ROLE chartwarden_destruction`, migration 0157, NOBYPASSRLS). Then set
`DATABASE_PLATFORM_URL` (admin console, platform crons, the outbox relay's org enumeration, the
M34 offboarding eraser, **and every per-tenant PHI cipher**) and `DATABASE_DESTRUCTION_URL`
(right-to-erasure over the append-only clinical/billing tables + `audit_event`). Without them the
affected paths refuse loudly — the boot log says exactly what is off.

**Message attachments (M36 WP 1.5) in the compose stack.** `docker compose up` starts a `clamav` sidecar (clamd on the
compose network only; built from `deploy/clamav/Dockerfile` (official Cisco-Talos ClamAV 1.5.5 Alpine base; upstream tag currently linux/amd64 only); config `deploy/clamav/clamd.conf`; signature DB in the `chartwarden-compose-clamav` volume, downloaded on
first start, a minute or two) and sets `MESSAGING_ATTACHMENT_SCANNER=clamd` on api and worker. api/worker only wait for it to
*start*: until clamd answers, attachments stay `pending` (nothing is delivered). For a quick run without ClamAV set
`MESSAGING_ATTACHMENT_SCANNER=builtin ALLOW_BUILTIN_ATTACHMENT_SCANNER=1` in `.env` (EICAR + type check, not an antivirus).
The compose api/worker also get `DATABASE_DESTRUCTION_URL` (the eraser and the orphan reaper need it), and the `migrate` step
runs `bun run ops:backfill-tenant-buckets`, which creates the `tenant-<orgId>` bucket for every org that lacks it (re-run it
any time; it is idempotent). Upload also creates a missing bucket on demand, and answers a typed 503 naming the bucket if it
cannot. An existing dev volume predating the destruction role needs `docker compose build migrate && docker compose run --rm migrate`
once (it provisions `chartwarden_destruction_login`); do not run host `db:migrate` against that stack.

**The PHI-cipher half is easy to miss, so it is spelled out (F-082).** Migration 0052 §5 REVOKES
`chartwarden_app`'s SELECT on `tenant_key_ring` by design — the request path reads only the
ciphertext-free metadata view — so the platform login is the only credential that can resolve a
wrapped tenant DEK. With `DATABASE_PLATFORM_URL` unset, `dekForOrg` refuses and so does everything
composed over it: M8's HearthNote narrative (an encounter cannot be FINALIZED, and therefore never
reaches signing), M27's raw cost-report payloads, M29's stored HL7 payloads, M31's portal contact
ciphers, M39's consent notes. Each answers a fail-closed 503 naming the DEK, which reads the same
whether the KEK, the credential, or the key ring itself is what is missing. `M34_TENANT_KEK` (the
platform key that WRAPS the DEK, `.env.example`) is required alongside it, and `bun run db:seed`
provisions the demo org's `tenant_account` + `tenant_key_ring` through the same SECURITY DEFINER
function the production provision worker calls — it skips with a printed note when no KEK is set. Re-running the script rotates passwords; a missing grant
surfaces as a 42501 and is fixed by one reviewed line in
`scripts/db/provision-runtime-roles.ts`, never a blanket `ALL`.

### DocLens locally (F-236, [ADR-0048](./adr/ADR-0048-doclens-docling-plus-grounded-extractor.md))

DocLens is Docling (the `docling-worker` compose service, CPU-only) plus an M32 extractor that quotes each
value; M22 grounds the quote against Docling's text. Every model call goes through the governed M32
pipeline, which is only **built** when a backend is configured and only **dispatches** when every gate
passes. To run it end to end against a local model:

1. **Local models.** Run Ollama on the host and pull the models the registry keys name:
   `ollama pull llama3.1:8b-instruct-q8_0` (classify, extract, SUD screen) and `ollama pull qwen2.5vl:7b`
   (stage-5 vision double-check, F-237). Give the `api` and `worker` services (a local, git-excluded
   `docker-compose.override.yml` is the place):
   `OLLAMA_BASE_URL=http://host.docker.internal:11434`,
   `OLLAMA_MODELS=local-llama-3.1-8b-instruct=llama3.1:8b-instruct-q8_0,local-qwen2.5-vl-7b-instruct=qwen2.5vl:7b`,
   `OLLAMA_NUM_CTX=16384`.
   (Claude instead: `ANTHROPIC_API_KEY`, plus `ANTHROPIC_BAA_REFERENCE` and an unexpired
   `ANTHROPIC_ZDR_CONTRACT_REF` / `ANTHROPIC_ZDR_EXPIRES_AT` — without them every call refuses, D19.)
2. **Register** with `DATABASE_ADMIN_URL` set: `bun run db:sync:ai-capabilities`, then
   `bun run db:sync:ai-backends` (same `OLLAMA_*` env as above but reachable from the host, plus
   `OLLAMA_LICENSES="local-llama-3.1-8b-instruct=Llama 3.1 Community License Agreement,local-qwen2.5-vl-7b-instruct=Apache-2.0"`). The worker's
   health sweep marks the backend `healthy` within a minute.
3. **Enable for the demo org only:** `bun run db:seed:scenario-doclens-ai` — flags `ai.full` +
   `documents.doclens`, the hash-pinned prompt templates, PILOT + a pilot-enrolled `local_only` opt-in, and
   a token budget. Undo with `DOCLENS_AI=off`. Nothing here is a production promotion.
4. **A reviewer:** `bun run db:seed:scenario-doclens` (needs `DATABASE_PLATFORM_URL`, `M34_TENANT_KEK`,
   `BETTER_AUTH_URL`). Upload a PDF/fax via `POST /api/v1/document-uploads` → `…/complete`, create the
   batch with `POST /api/v1/intake/uploads {documentId, patientId}`, then
   `POST /api/v1/intake/uploads/:id/extraction/run` (202, queued; the worker runs it).
5. **Review** in the web app at `/intake` (F-237): the queue, then the side-by-side workspace — page image
   with each value's box, per-field accept / edit / reject after a source-view check, the stage-5 vision
   result, and the 42 CFR Part 2 SUD banner (confirm / reject before completing).
6. **ICD-10-CM** (F-238, for diagnosis coding checks): `db:seed:all` already seeds a small ICD-10-CM and LOINC
   starter subset (`scripts/db/lib/terminology-starter-set.ts`) so the pickers work offline; DocLens coding checks
   then run against that subset. `bun run db:load:icd10cm` with `DATABASE_ADMIN_URL` set — downloads the CDC/NCHS
   FY2026 + FY2027 releases (checksum-pinned, cached in `.cache/`) into M38 and replaces the subset in place.
   On a database with no ICD-10-CM version at all the intake job skips the coding checks and says so
   (`coding.status: icd10cm_not_loaded`).
   The docling-worker OCRs with Tesseract and falls back to RapidOCR for a document Tesseract fails on
   (`DOCLING_OCR_ENGINE` / `DOCLING_OCR_BACKUP`: `tesseract`, `rapidocr`, `easyocr`; backup `none` turns it off).
   A synthetic 21-page complex referral packet + answer key lives in
   `apps/backend/__tests__/fixtures/doclens-complex-packet/` (regenerate with
   `services/docling-worker/.venv/bin/python scripts/doclens/make-complex-packet.py <dir>`).

## How to add a module (Phase 1+)

1. **Confirm the manifest.** The module's `codePaths`, `dependsOn`, and `ownedTables` are
   already in `architecture/module-manifest.ts`. If a new table or dependency is needed, that is
   a deliberate architecture change — one consolidated ADR per module (ADR-0005 D5), then edit the
   manifest. Never reshape the manifest to fit code.
2. **Generate any missing dirs:** `bun run scaffold` (creates only what's missing).
3. **Schema** → `packages/db/src/schema/<module>.ts` as `export const x = pgTable("x", …)` for
   each `ownedTable`. Add `organization_id` (+ `provider_entity_id`/`location_id` on PHI tables),
   RLS keyed only on `app.org_id`, and an M4 audit trigger. `arch:tenancy`/`arch:ddl`/`arch:gaps`
   begin enforcing immediately.
4. **Cross-module reads** go through a **seam** (interface in `@chartwarden/types`, registered in
   `apps/backend/src/bootstrap/seams/`, validated by `validateSeams()`) or an **outbox event**
   (`mN.<resource>.<verb>`) — **never** a direct schema import. Neither adds a `dependsOn` edge
   (ADR-0005 D1).
5. **Routes** under `apps/backend/src/modules/NN-slug/`, each behind
   `requirePermission`/`requireAbac`; emit audit events; register the module's eraser with M4.
6. **UI** per `docs/design/screens/*` using the declared layout pattern (`docs:ui` stays green).
7. **Tests** (Vitest) including RLS cross-tenant isolation. Keep the fitness fixtures red.
8. **Regenerate the freshness-checked reports and commit them:** `bun run status:matrix && bun run ui:parity`.
   Adding schema/routes/screens makes `audit/implementation-status/` and `audit/ui-parity/` stale, so
   `arch:status-matrix` / `arch:ui-parity` (inside `arch:fitness`) go red until the committed reports are
   regenerated. (Their failure output also prints the exact command to run.)
9. Run `bun run build && bun run arch:fitness && bun run test` before opening the PR.

See the per-module Definition of Done in
[`IMPLEMENTATION_ROADMAP.md`](./IMPLEMENTATION_ROADMAP.md).

## Idempotency keys in the UI (one rule, one hook)

A write whose reply is lost may or may not have landed, so its retry has to carry the same `Idempotency-Key`. The UI has **one** implementation
of that rule, in `@chartwarden/ui` (`packages/ui/src/core/ops-write/` and `core/api/`); do not write another.

- **Default: do nothing.** The shared API client gives every keyless POST/PUT/PATCH/DELETE one key per write intent (method + URL + `If-Match` +
  JSON body), keeps it across a retry, and renews it on any answer. A screen that just calls `client.POST(...)` is already covered.
- **A screen that must hold the key itself** (a form that retries, a ceremony with several steps) uses `useAttemptKey()`
  (`attempt.keyFor(fingerprint)` / `attempt.run(fingerprint, send)` / `attempt.settle(status, body)`), or `useOpsWrite` / `sendWrite` in the
  platform console. Never a `useRef`/`useState`/`Map` of keys, never `crypto.randomUUID()` kept in a held value, never a new `use...AttemptKey`
  or `use...IdempotencyKey` hook. `scripts/__tests__/attempt-key-guard.test.ts` fails on one (its allowlist is empty).
- **The rule** (`ops-write/idempotency-key.ts`, `keepsKey`): the key is kept across no answer (a thrown request, an abort), a gateway page (a 5xx
  that is not the API error envelope) and the "an earlier request under this key is still running" 409 (`IDEMPOTENCY_IN_FLIGHT`, or the older
  plain `CONFLICT` with that exact message). Any other answer, success or refusal, renews it, because the server caches what it answered. The
  idle window (`IDEMPOTENCY_KEY_TTL_MS`) restarts after an unanswered attempt but not after the in-flight 409; `IDEMPOTENCY_KEY_MAX_AGE_MS` caps
  a key's life from its first attempt.
- **Session end.** Held keys belong to one session. `clearIdempotencyKeys(client)` drops the client's table and every mounted screen's keys; call
  it where the app decides the session is over (web: `onSessionExpired`; portal: the session guard; admin: the actor-session 401) and from any
  sign-out that does not reload the page. A 401 alone is not session death (a wrong unlock or step-up code is a 401).
- **A re-run action** (validate, refresh, probe, regenerate: every click means "do it now, against the current state") sends
  `headers: freshIdempotencyKeyHeaders()` so a lost-reply retry is never handed a stale answer.
- **A click-time clock value in a body** (a signature time) defeats the retry: the server hashes the whole body under the key. Omit the field when
  the server stamps it itself; otherwise send `attempt.attemptFor(fingerprint).stampedAt` (the intent's first-attempt time) and leave the clock
  out of the fingerprint.
- **The one deliberate exception:** the messaging send composer (`36-messaging/messaging-utils.ts` `SendAttempt`) carries a `clientMessageId` that
  the database dedupes on, so it rotates the header key on any 4xx/5xx on purpose (an in-flight 409 recovers through the backstop instead of by
  holding the key).

## Layout

```
apps/        backend (Fastify host + src/bootstrap + src/modules/NN-slug), admin (M34), portal (M31)
packages/    leaves (shared, types, domain, ui); foundation (db, audit, auth, tenancy);
             + one package per spec'd domain area (see manifest codePaths)
architecture/ module-manifest.ts (source of truth) + .dependency-cruiser.cjs (generated rules)
scripts/     fitness gates + the scaffold generator; __fixtures__ (gate red-proofs); __tests__
```

## Proving the gates work

`scripts/__tests__/fitness-gates.test.ts` runs each gate against a one-violation fixture in
`scripts/__fixtures__/` and asserts it goes **red**, then asserts **green** at the repo root. If
you weaken a gate, a fixture test fails — that's the regression net.

## Enforcement model (CW-CM-01, CW-SEC-01)

GitHub branch protection and rulesets need a paid plan on a private repo (the org is on `free`), so today `main` is
protected by layers that are NOT server-enforced, and the server-side one is committed but not applied:

1. **PR gate on every PR into `main`** — `.github/workflows/pr-gate.yml`: `Secret and PHI scan` (gitleaks on the tree
   and on the PR's commits, plus `harness:phi-scan`) and `Compliance gates` (`arch:compliance`,
   `arch:branch-protection`, `arch:merge-artifacts`). Cheap, no matrix, no path filter. `ci.yml` itself still runs on a
   PR only for `fix/admission` (#870, an owner decision); run it on demand with `gh workflow run ci.yml --ref <branch>`.
2. **Local hooks** — `.githooks/pre-commit` scans the staged diff and **refuses the commit** if `bun` or `gitleaks` is
   missing; `.githooks/pre-push` blocks a **direct push to `main`** unless the fitness suite passes. `bun install`
   installs them through `prepare` and fails loudly if it cannot; `bun run arch:hooks-installed` (in `arch:fitness`,
   skipped only on GitHub Actions, not by a bare `CI`) fails when a clone has not. Emergency bypass is a human decision: `--no-verify`,
   `SKIP_FITNESS=1 git push`.
3. **The `main` ruleset** — `.github/rulesets/main.json` (PR required, code-owner review, the two PR-gate checks
   required, no force-push, no deletion). **Not applied**: needs the paid plan and the owner. Procedure, verification
   and rollback: [`runbooks/main-branch-protection.md`](./runbooks/main-branch-protection.md);
   `bun run arch:branch-protection` keeps the committed definition honest and `bun run ops:verify-branch-protection`
   proves GitHub enforces it.

Until step 3 is applied, merge only through a PR whose `PR gate` checks are green; nothing stops a direct push but the
pre-push hook, which a human can skip.
