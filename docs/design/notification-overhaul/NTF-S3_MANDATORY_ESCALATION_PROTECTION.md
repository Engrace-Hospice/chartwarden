# NTF-S3 — Mandatory escalation protection

## Baseline and confirmed gaps

Implementation started at `c60d263f44fc76a4630dd7638fb5c8b05918e647` on
`fix/ntf-s1-rn-coverage-freshness`.

The M19 escalation-SLA outbox event carried a `mandatory` boolean but not the persisted
`triggerKind`. M36 sent ordinary and mandatory SLA breaches through the same unlocked `warn` rule;
the consumer raised the emitted severity to `critical` for mandatory rows. The source-owned trigger
is `triage_escalation.trigger_kind = 'mandatory_protocol'`.

A second, more consequential wiring gap remains: M19 declares
`m19.triage.mandatory_escalation_triggered` as critical and system-locked, but the production M19
write-service composition does not bind its optional `AlertPort`. M36 has no seeded rule or consumer
for this initial trigger. The M19 contract also requires protocol-specific audiences; the existing
M36 rules do not resolve those audiences, and the source escalation row stores only one recipient.

## Implemented protection

- Added a typed M19 trigger-kind catalog and included the persisted trigger kind in new SLA outbox
  payloads. M36 rejects disagreement between `triggerKind` and the compatibility `mandatory` flag;
  it still accepts older pending payloads that only have the boolean.
- M36 now gives mandatory SLA breaches their own critical alert type and platform rule. Ordinary
  breaches keep their existing configurable `warn` rule. The mandatory rule remains unlocked because
  M19's recorded owner decision explicitly leaves locking this follow-up alert unresolved.
- Mandatory SLA alerts require at least one eligible recipient before persistence. The existing
  tenant-admin fallback is attempted; if it also resolves nobody, the consumer throws so the outbox
  retries and eventually dead-letters instead of acknowledging an empty alert. Other alert families
  retain their previous behavior.
- The attention policy presents each mandatory SLA breach as an individual M19-owned action with
  unavailable source lifecycle. Reading it cannot acknowledge or resolve the source escalation. No
  new acknowledgment, obligation or counter model was introduced.

## Policy, routing and compatibility

The M19 D7 protocol floor and existing system-locked M19 rule for the initial mandatory trigger remain
authoritative. Existing M19 escalation tiers, SLA schedule and 30-minute repeat cadence are unchanged.
The new rule adds no channel override: M36's current in-app and user-preference delivery behavior stays
in effect. No severity, channel, acknowledgment deadline or fallback audience was invented.

The distinct M36 event type isolates mandatory breaches from existing organization overrides on the
ordinary event type. No existing tenant override is migrated or reset. Because the new rule is not
locked, an organization can still weaken or disable this follow-up notification; activating a
system-locked floor and required channel policy needs the documented product/clinical owner decision.

The four D7 families remain source-owned by M19: suicidal ideation, code-blue-equivalent acute
deterioration, suspected abuse/neglect, and an emergency drug request that cannot be fulfilled. This
lot protects only their later SLA-breach alert when the persisted trigger kind is
`mandatory_protocol`; it does not qualify the initial page's production routing. D7's destinations
differ by protocol (including the compliance audience and the code-blue 911 prompt), so routing them
through a broad role set would be unsafe. The M19-to-M36 initial-trigger binding and audience contract
remain prerequisites.

M19 continues to own assignment, acknowledgment, escalation, completion and resolution. M36 read
receipts and delivery outcomes do not mutate these states. Lifecycle remains explicitly unavailable
in attention because no authorized M19 projection is wired here. Payload additions contain only
source enums and existing routing identifiers; no PHI or free-text clinical narrative was added.

No migration or OpenAPI/client regeneration was needed. The new platform seed is inherited by
organizations without an existing override for its new event type. No existing configuration was
rewritten.

## Verification

- `bunx vitest run apps/backend/__tests__/m19-triage-crons.test.ts
  apps/backend/src/modules/36-messaging/alert-recipient-fallback.test.ts
  packages/messaging/src/attention/attention-projection.test.ts
  apps/web/src/modules/36-messaging/notifications-inbox.dom.test.tsx` — 4 files, 69 tests passed.
  Covered source classification and legacy payload handling, empty-recipient fallback and failure,
  attention lifecycle semantics, and Notification Center read versus source acknowledgment
  presentation.
- On an ephemeral private `chartwarden-postgres:dev` container, the updated
  `m36-oncall-page-chain.live.test.ts` passed: 1 file, 12 tests. It applied migrations in that
  container and verified real alert persistence, recipient fallback, and refusal to persist when
  the primary and fallback audiences are empty. The container was removed afterward.
- `bunx biome check` on all 16 modified TypeScript files — passed.
- `bun run arch:outbox-bindings` — passed; 257 live bindings, no declared-but-unbound pairs.
- `bun scripts/check-architecture-docs.ts` — passed; three existing verification-stamp warnings.
- `NODE_OPTIONS=--max-old-space-size=4096 bunx tsc -b packages/messaging --pretty false` and the
  equivalent `apps/web` build — passed. Focused TypeScript programs for the five changed backend
  source files, three changed backend tests and the changed web DOM test also passed. The full
  `apps/backend` project build exceeded the available memory limit (the default 4 GB run OOMed; the
  bounded 6 GB retry stopped with exit 143), so the backend result is limited to the focused files.
- `bun run arch:test-typecheck` — passed; all 3,879 Vitest files are covered by a typecheck program.
- The private updated `m19-triage-crons.live.test.ts` suite passed: 1 file, 22 tests. It ran on a
  separate disposable PostgreSQL container, which was removed afterward.
- Shared-emitter regressions: `m36-sos-alerts.test.ts`, `m20-m36-sos-alert-wiring.test.ts`,
  `m37-rn-coverage-watchdog.test.ts`, `m36-rn-coverage-attention.test.ts` and
  `m37-rn-coverage-evaluation.test.ts` — 5 files, 35 tests passed. Existing NTF-S1 RN and NTF-S2
  SOS default behavior remains intact; the new recipient requirement is opt-in.

## Remaining decisions and limits

- The owner must decide whether mandatory SLA-breach notifications are system-locked and whether a
  required delivery channel is approved. Until then the new M36 rule remains configurable and this
  implementation is not production-ready for mandatory delivery assurance.
- M19's initial D7 alert is currently not connected to M36 in production. Its four protocol-specific
  audiences and code-blue prompt need an authoritative, typed source-to-notification contract before
  that wiring can be claimed.
- Source lifecycle projection and pending-obligation counters remain out of scope; unavailable state
  is preserved. Full branch qualification remains deferred to NTF-Q1.
