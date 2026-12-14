# Runbook: enabling the Bun→Rust bridge (CW-RUST-M02 P2, control CW-AC-07)

**Audience:** the platform owner and operator. **Nothing here was run in production, and nothing in this change enables the
bridge**: `deploy/production/compose.yml` still ships `RUST_ROUTES: ""` and `RUST_PARITY_SWEEP: "off"`, the `rust` service is
behind a profile with an all-zero image digest, and no signing key is provisioned. Turning it on is an owner decision, taken
after the checklist below, in the order below. An agent never performs these steps.

## What the bridge is

- One route is bridged: `GET /api/v1/me/permissions` (`RUST_BRIDGE_ROUTES`, SYSTEM_DESIGN §1.4). Bun authenticates the request
  first, then the route handler asks Rust, over a Unix socket, for the same answer. Rust is `cw-server` from the separate
  `chartwarden-rust` repository.
- **shadow** (`RUST_ROUTE_MODE: shadow`, the default when a route is on): Bun answers exactly as before; the same request goes to
  Rust afterwards, in the background, and the two answers are compared (`match`, `explained:stale-cache`, `unexplained`).
- **serve** (`RUST_ROUTE_MODE: serve`): Rust answers when it returns a valid 200; on any other outcome Bun answers
  (`fallback:<reason>`), and five consecutive failures open a 30 s circuit. A Rust error never reaches a client.
- **parity sweep** (`RUST_PARITY_SWEEP: "on"`): once a day Bun compares itself with Rust for every active membership of every
  active org (assertion class `parity-sweep`, accepted by Rust on that one route only), through the audited platform enumerator.

## What is already proven (so it is not re-proven on production)

`bun run test:rust-bridge-on:live` (CI: job `auth-live`, step "Rust bridge ON (test-only)") turns the bridge on in a test-only
configuration: real Better Auth sessions, the real authenticate hook, the real authorization routes, the NOBYPASSRLS
`chartwarden_app` role, the bridge built as `apps/backend/src/index.ts` builds it, a real Unix socket. The Rust end in CI is a
port of the `cw-actor` verifier and the `cw-server` read (`apps/backend/__tests__/_rust-stand-in.ts`): the Rust source is not in
this repository. Run it against the real binary with `CW_RUST_SERVER_BIN` (below). `m02-rust-bridge-wiring.test.ts` pins that
`index.ts` still wires it. It proves:

| Control | Proven by (suite case) |
|---|---|
| Bun signs only after authentication | no cookie, forged cookie, signed-out session, no active membership: refused as on the Bun path, Rust sees nothing |
| Identity and org are the session's, never the client's | `x-org-id` / `x-user-id` / query parameters change nothing; a two-org user is answered for the session's org |
| A client cannot supply an assertion; no credential reaches Rust | forged `X-CW-Actor-Assertion` on authenticated and anonymous requests; no cookie, authorization, CSRF or origin header forwarded |
| Assertions are strict and single-use | 12 requests, 12 distinct `jti`, none refused; ≤ 30 s; bound to `GET` and the exact path |
| Rust refuses what it must | asked directly with Bun's own signer: no assertion, an altered payload, another key, another path, an expired assertion, the header twice, a replay are all 401; the parity-sweep class is accepted on this route (CI: the port; by hand: the real `cw-server`) |
| Same answer, same trail | served set equals the Bun path's; a revoked grant is not served once Bun's cache is invalidated (Rust has no cache); the bridge adds no audit row (this route writes none) |
| A Rust failure fails closed | 500, rejected assertion, hang, reset, garbage, wrong content type, extra field, duplicate keys, oversized body, missing socket: Bun answers, nothing of Rust's reaches the client, the circuit opens at five; a Bun failure after a Rust failure is the standard error envelope |
| Shadow is a detective control | a stale cache is `explained:stale-cache`; a planted divergence is `unexplained`, ids and counts only |
| The sweep | compares every active membership under the real platform login and the audited bypass (`platform.bypass_invoked`) |
| Superadmin parity | a platform-owned `superadmin` (the code catalog) and a legacy tenant-owned role keyed `superadmin` (nothing) are answered the same by Rust as by Bun, and the sweep finds no difference (by hand only, no artifact kept: a real `cw-server` built from `chartwarden-rust` `94c3943` passes, `e793220` fails; in CI it checks the Bun half) |
| No content in logs | no permission key, assertion, cookie, address, password or key material in any bridge log line (and, against the real binary, in the Rust log) |
| Boot fails closed | the real composition root refuses to start on an unknown route, a missing key, an unreadable key file |
| The production client | under Bun, `createRustClient` over the real socket: 200 with a body, `connect` on a missing socket, `timeout` on a hang |

## Superadmin parity (found by that suite, fixed by `chartwarden-rust` PR #17)

The first run of the suite against the real `cw-server` (`e793220`) found that the Rust port predated the platform-owned `superadmin`
role (ADR-0112): Rust answered no key for a platform-owned `superadmin` (the CLI stores none for it) where Bun answers the code
catalog, and answered the stored keys of a legacy tenant-owned role keyed `superadmin` (a row older than migration 1501) where Bun
answers none (the over-granting direction). `chartwarden-rust` PR #17 (merged as `868b0de`, whose tree is identical to `94c3943`, the
head the hand runs used) compiles in the catalog (`superadmin_catalog.json`) and reserves `superadmin` in code. The suite asserts
parity for both, and the sweep finds no difference. Run by hand (not in CI, no artifact kept) against a real `cw-server` built from
`94c3943` it passes; against one built from `e793220` those two cases fail, so by hand they are a ratchet. A run against a build of
`868b0de` itself has not been done yet: it is part of prerequisite 5 below. In CI neither case can fail on a
stale Rust: the stand-in takes Bun's own catalog and carries its own copy of the fixed rule.

What that does not settle: Rust holds a **snapshot** of Bun's catalog (and of the reserved-role data). A catalog that grows on Bun
leaves Rust under-granting, one that shrinks leaves it over-granting, until the file is regenerated, and nothing in this repo fails
when either happens. The answer drives UI gating (`GET /api/v1/me/permissions`), so under-granting hides what a member may do and
over-granting shows what they may not. So before each enablement step run this suite against the `cw-server` being deployed and
`chartwarden-rust`'s `bun run verify:m02-superadmin` against the upstream commit being deployed, and keep the output (its own header
says it also checks reserved-key drift; `verify:m02-reserved` stays pinned there to the M00 commit `9e0899a`, so it is not expected
to pass against a current checkout). Once the bridge runs, the daily sweep is the detector, up to a day late. Check the database too: `SELECT count(*) FROM role WHERE organization_id IS
NOT NULL AND key = 'superadmin'` should be 0 (migration 1501 warns about such rows when it applies).

## Prerequisites (each one is evidence the owner records)

1. **The Rust image is signed by `chartwarden-rust`'s workflow.** From a trusted machine, with the candidate digest:
   `cosign verify ghcr.io/engrace-hospice/chartwarden-rust@sha256:<digest> --certificate-identity https://github.com/Engrace-Hospice/chartwarden-rust/.github/workflows/rust-image.yml@refs/heads/main --certificate-oidc-issuer https://token.actions.githubusercontent.com`
   and keep the output. `deploy.sh` re-verifies and records only the verified digest (`CHARTWARDEN_RUST_IMAGE`); it never starts
   the service.
2. **A key pair, generated by the owner.** `bun scripts/rust-bridge-keygen.ts <kid>`. The private half goes to a `0600` file that is a
   compose secret on `api` alone (a reviewed `compose.yml` edit: a `secrets:` entry, the mount, `CW_ACTOR_SIGNING_KEY_FILE`
   pointing at it); **never** `.env.production` (the one-shot services read it whole) and never the inline `CW_ACTOR_SIGNING_KEY`
   (`assertProductionEnv` refuses it). The public half is `CW_ACTOR_PUBLIC_KEYS` for the `rust` service only. Record the `kid`,
   date, custodian and where the secret lives, never the key. Rotation: new `kid`, add its public key, switch the signer, drop the old one.
3. **Postgres joins the internal `rust-db` network** (one recreate of `postgres`, in a window; `deploy/production/README.md`, the
   Postgres image migration, step 6: the first recreate since `compose.yml` added that network attaches it; also stop `rust` with
   the other database clients in the maintenance steps).
4. **The compose edit is reviewed and the docs move with it.** `RUST_ROUTES: "me-permissions"` with `RUST_ROUTE_MODE: shadow`
   first; the §1.4 table's *Production mode* column in `docs/architecture/CHARTWARDEN_SYSTEM_DESIGN_v0.3.md`; `bun run arch:compose-policy`
   and `bun run arch:architecture-sync` fail until both agree. `RUST_PARITY_SWEEP: "on"` is a second reviewed edit and needs `DATABASE_PLATFORM_URL`.
5. **The suite, twice, green.** CI's run of `test:rust-bridge-on:live` on the commit being deployed, and the same suite against the
   real binary of the digest being deployed (`CW_RUST_SERVER_BIN=<path to that cw-server> bun run test:rust-bridge-on:live`, on a private
   `chartwarden-postgres` container with `-c max_locks_per_transaction=1024`; the stand-in-only cases are reported as skipped, with
   their reason in the title, never silently). Also `test:rust-bridge-db-cancel:live`, and `chartwarden-rust`'s
   `verification/local-stack/run.sh` (AT-M02-05b, 09, 10, 11).
6. **Superadmin parity holds for the build being deployed**: the real-binary run of the suite, `verify:m02-superadmin`,
   and the `role` count above, recorded against that `cw-server` and upstream commit.

## Rollout order

1. **Shadow, one route.** Deploy the compose edit, create the secret, start the `rust` profile. Watch the bridge's `rust bridge
   stats` line (every 10 minutes: `match`, `staleCache`, `unexplained`, `rustError`, `dropped`, `skipped`, `served`,
   `fallback`). Expected: `unexplained` 0, `rustError` near 0, `dropped` 0. Any `unexplained` is a stop: find the pair by the logged ids.
2. **Sweep.** Turn `RUST_PARITY_SWEEP` on. The first run's `parity sweep` summary line shows `listed`, `counted` and `compared` equal,
   `unexplained` 0, `errors` 0, and it leaves one `platform.bypass_invoked` audit row for job `m02-rust-parity-sweep`.
3. **Serve** only after a clean shadow period the owner names (days, not hours) and a clean sweep. Change `RUST_ROUTE_MODE` to
   `serve` in the same reviewed way.

## Rollback

Set `RUST_ROUTES: ""` and `RUST_PARITY_SWEEP: "off"` and recreate `api` (the same reviewed edit, reversed); `docker compose --profile rust stop rust`.
Bun already answers every request by default, so a Rust outage never needs a rollback to keep serving: a failed call falls back, and after
five in a row the circuit holds Rust out for 30 s. Rust writes nothing (per `chartwarden-rust`, every transaction is `READ ONLY`), so
there is no data to undo.
To revoke the key, remove the secret and the public key; to rotate it, see prerequisite 2.

## Evidence the owner records before turning it on

- The CI run URL of `auth-live` on the deployed commit, with the step "Rust bridge ON (test-only)" green.
- The output of the real-binary run (prerequisite 5), the digest and the `chartwarden-rust` commit it came from.
- The `cosign verify` output (prerequisite 1) and the key custody record (prerequisite 2).
- The reviewed compose/doc change (prerequisites 3 and 4).
- The superadmin parity evidence: the `verify:m02-superadmin` output and the `role` count (prerequisite 6).
- Afterwards: the shadow period's stats lines and the sweep summary, then an update of CW-AC-07 in `compliance/controls.yaml` saying what
  production now proves (the row stays `partial` until then).

## What stays open even after this

The Rust code itself is verified in `chartwarden-rust`, not here. Serve mode trusts a schema-valid 200 from Rust and does no Bun-side
cross-check of the permission set (the suite pins this): shadow soak and the daily sweep are the only detective controls. The nginx
header blanking, the single-instance and internal-network topology and the signed image are checked by configuration gates and by the
steps above, never by a request test.
