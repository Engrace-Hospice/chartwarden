# Coverage and Verification

Source baseline: `ac1aed2232c86e96fa6eb87689a46bdab17cb811` (2026-12-16). All source citations refer to this immutable commit.

## Measured denominator and current coverage

| Measure | Count | Interpretation |
|---|---:|---|
| Registered modules | 41 | `architecture/module-manifest.ts` denominator. |
| Modules with seeded module-prefix alert rules | 23 | Partial alert inventory only. |
| Modules with zero matching rule prefix | 18 | Incomplete; not counted as attention-free. |
| Unique seeded alert-rule event types | 215 | Runtime-imported platform seed; unique names. |
| Unique alert payload schema identifiers | 45 | Literal `payloadType` scan under `apps/` and `packages/`. |
| Exact-name overlap / union | 24 / 236 | Independent registries; no 1:1 assumption. |
| Canonical catalog records | 256 | Event/schema union plus 20 named mechanism records. |
| Direct literal outbox producer sites / types | 70 / 40 | Lower-bound exact-literal scan; dynamic producers excluded. |
| M36 consumer source types with rule literals | 89 | Static references; backend registration reachability not all proven. |
| Typed outbox registry fields | 886 | Broad event-registry count, not attention-only. |
| Actual system-locked rules | 10 | Runtime constant/data, not stale comment. |
| Notification channel enum values | 5 | in_app, push, email, sms, voice. |
| Repeated attention mechanisms in reminder matrix | 8 | High-confidence subset; ecosystem denominator unknown. |
| Explicit acknowledgment workflow families inspected | 3 | M36 acknowledgment request, emergency recipient acknowledgment, broadcast acknowledgment; not full denominator. |
| Central M36 counter dimensions identified | 9 | Global unread, conversation unread, mentions, five Smart Inbox bands; scoped minimum. |
| Named user-facing/admin surfaces | 14+ | Lower bound, not a complete route census. |
| Runtime-confirmed defects | 0 | No runtime verification was run; code-level limitations are separately registered. |
| Consolidated risk rows | 12 | Includes architectural risks and evidence gaps; see severity scale. |
| UX findings | 9 | Static findings/limitations. |
| Product decisions | 15 | Unresolved; no policy selected. |

## Completion gates

| Gate | Status | Evidence / gap |
|---|---|---|
| Unique catalog IDs | PASS | Checked by validation command below. |
| Related catalog references | PASS | Only known RN, emergency and ack siblings are linked. |
| Producer to catalog mapping | PARTIAL | 70 direct literal sites match 40 rule types; constants/dynamic routes and non-alert paths remain. |
| Alert rules to catalog | PASS | All 215 unique seed rule types represented. |
| Every identified mechanism has implementation status | PASS | All 256 catalog rows carry status. |
| Verified entries have evidence refs | PARTIAL | Rule/schema definition references are present; full runtime path is not. |
| Unknowns explicitly marked | PASS | Every entry includes known gaps and unknowns. |
| Every module has a disposition | PASS WITH LIMITATION | All 41 listed; 18 zero-prefix modules marked incomplete. |
| Persistent condition resolution | PARTIAL | RN source resolution traced; remaining families not complete. |
| Safety-sensitive mechanism constraints | PARTIAL | M37/emergency traced; whole catalog not fully audited. |
| User-facing presentation | PARTIAL | Web, portal signature, admin inspected; no native client source. |
| JSON/CSV parity | VERIFIED BY COMMAND | Generated from same canonical object and rechecked below. |
| Same source baseline | PASS | All audit docs record the same SHA. |

## Verification

| Command / check | Result |
|---|---|
| `python3 -m json.tool docs/audits/notification-overhaul/02_EVENT_CATALOG.json` | PASS — JSON parses. |
| JSON Schema Draft 2020-12 validation with installed `jsonschema 4.10.3` | PASS — schema itself and all 256 catalog rows validate. |
| Inline catalog/CSV parity and internal-ID check | PASS — 256 rows; unique catalog IDs; all related IDs resolve; CSV fields match JSON. |
| Baseline `git cat-file` and line-range validation | PASS — 1,317 source path/line anchors exist at `ac1aed2232c86e96fa6eb87689a46bdab17cb811`. |
| Proposed behavior matrix CSV alignment | PASS — 256 rows in the same catalog-ID order. |
| `bun run arch:architecture-docs` | PASS — 11 docs, 358 path citations; three warn-only verification-stamp warnings for unrelated architecture docs. |
| `bun run arch:fitness` | FAIL — 55/57 gates passed; `arch:docling-lock` could not find `uv`, and `arch:audit-exceptions` rejected unaccepted advisory GHSA-rfgr-cjwv-66j6. No application source or dependency was changed by this audit. |
| `bun run harness:phi-scan -- docs/audits/notification-overhaul/* docs/README.md` and `bun run harness:phi-scan --staged` | PASS — 33 files clean in both scoped and staged scans; scanner output is redacted. |
| `gitleaks dir --no-banner --redact docs/audits/notification-overhaul` | PASS — no leaks. |
| `gitleaks dir --no-banner --redact docs/README.md` | PASS — no leaks. |
| `git diff --check` | PASS. |
| `./node_modules/.bin/biome check` on catalog JSON/schema | NOT APPLICABLE — Biome configuration ignored both paths and processed zero files; no auto-fix was run. |
| `bun run typecheck` | NOT RUN — the script invokes project builds that write generated TypeScript outputs; this docs-only audit preserved ignored local artifacts. |
| `bun run test` | NOT RUN — Vitest includes live database-replay suites; the audit did not run tests that may use shared DB/provider infrastructure. |

No dependencies were installed. No external service, provider, database or live delivery transport was contacted.

## Limits

The `886` count is registry-field count, not unique attention events. The 70/40 producer scan requires a literal `eventName` field in non-M36 production TypeScript and therefore is a lower bound. The 89 consumer-type count is static literal matching and not reachability proof. Module code paths, dynamic factories, source-owned counters and all 113 UI screen specs were not individually inspected for this audit. The correct status is PARTIAL.
