# NTF-S2 — SOS routing and delivery

## Baseline and confirmed gap

Implementation started from `9870b02188eb6e38a4af70a117e920b412e295b1` on
`fix/ntf-s1-rn-coverage-freshness`.

M20 already wrote SOS lifecycle events through its transactional outbox in the source transaction.
However, the five SOS events had no live M36 consumer binding, so the relay treated them as
record-only. The M20 lifecycle also declared direct alert effects, while the production composition
did not supply an M20 alert adapter. Existing M20 alert rules named resolver values that were absent
from the persisted M36 resolver enum and were not seeded at boot. The existing source data and
routing policy were sufficient; no new response audience was needed.

## Production integration

- The five lifecycle events (raised, escalated, terminus, acknowledged and resolved) now declare the
  M36 outbox consumer. Event schemas carry the source poster membership where the M36 resolver needs
  it. Source state, audit and event publication remain in M20's existing transaction.
- Production `wireModuleSeams` composes M20's existing resolver extension into the real
  Drizzle-backed M36 `AlertEmitter`. It uses M20 supervisors and the existing M19 after-hours
  parallel set, then maps only eligible organization memberships to user ids. Acknowledgment and
  resolution updates also reach the original poster. Older pending events can resolve the poster
  through a tenant-scoped source lookup.
- The actual outbox worker registers `m36.sos-alerts`. It uses M36 alert persistence and delivery
  planning, with stable correlation identities derived from SOS id and lifecycle transition. The
  M20 source remains authoritative for acknowledgment, escalation and resolution.
- Migration `1624_m36_m20_sos_recipient_resolvers.sql` adds the two M20 resolver enum values. Boot
  awaits the idempotent seed of the five SOS rules and fails if it cannot seed all five.
- SOS notifications no longer request the optional direct M20 alert effect, avoiding a second
  notification path alongside the durable outbox. Other M20 alert families retain their existing
  behavior.

## Delivery, privacy and attention

M36 persists an alert and its planned `notification_delivery` rows. The existing M20 policy remains
in force: raised, escalated and terminus events use the existing system-locked critical rule and its
configured in-app, push, SMS and voice channels; acknowledgment and resolution use the existing
preference-driven warn/info rules. This lot adds no channel, recipient, escalation interval or
response obligation.

An empty authoritative audience fails before M36 persists an alert, so the stable correlation key
cannot make a later retry look successful. The outbox retries with bounded exponential backoff and
dead-letters after its configured attempt limit. M36 persistence means delivery intent is recorded;
it does not prove provider acceptance, delivery to a device or human response. Provider transports
and verified endpoints must be configured and qualified separately.

The M36 payload is rebuilt from an allowlist and uses the outbox envelope for organization scope. It
contains only the SOS and routing membership/provider identifiers, lifecycle time/tier/loop fields,
a static message and an authorized M20 deep link. Patient identifiers, coordinates, narrative,
organization ids copied from payload, and responder identity/action details are excluded. Opening or
reading a notification does not acknowledge or resolve the M20 SOS. The attention projection treats
each SOS occurrence individually and reports source lifecycle as unavailable rather than inferring
it from delivery or read state. No web behavior or unsupported counter was added; the existing
Notification Center and global bell render the M36 alert.

## Verification

- Targeted tests: 7 files, 199 tests passed, covering M20 lifecycle changes, M36 event/catalog
  binding, source audience resolution, tenant-envelope use, safe payloads, replay identities,
  missing-recipient retry behavior, attention semantics and emitter persistence behavior.
- Source TypeScript build: `bun node_modules/typescript/bin/tsc -b packages/types packages/db
  packages/messaging apps/backend --pretty false` passed.
- A focused TypeScript API program checked the seven modified test files; passed.
- `bun run arch:migration-numbering`, `bun run arch:migration-compat`,
  `bun run arch:outbox-bindings`, `bun run arch:tenancy` and `git diff --check` passed.
- `bunx biome check` passed for all modified TypeScript files. It reports 23 unused-import and
  unused-parameter warnings across the composition root and touched M20 files; there are no errors
  or formatting diffs.
- A disposable private PostgreSQL container using `chartwarden-postgres:dev` applied all 852
  migrations. The new seed created the five expected platform SOS rules with the intended resolver,
  severity, enabled and system-lock values; running it again left five distinct rules. The
  container was stopped and removed afterward.

## Remaining limits

No production database, credentials, provider transport, verified recipient endpoint or actual
notification was used. The end-to-end domain-to-M36 routing test uses synthetic source ports and a
mock persistence adapter; the private PostgreSQL check covers migration and rule seeding, not a
live M20 recipient query or an external delivery. Production deployment still requires migration
1624 and separately configured, verified channel endpoints. Full repository qualification remains
deferred to NTF-Q1. NTF-S1 clinical coverage freshness policy is unchanged.
