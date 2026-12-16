# Executive Summary

## Outcome

**NTF-R0 is partial.** The audit establishes a verified central M36 alert path and a full static reconciliation of the 215 platform alert rules against the 45 alert payload schema identifiers, plus 20 named attention surfaces. It does not yet prove exhaustive attention coverage across all 41 modules or all cross-platform flows. The exact coverage limits and commands are in [25](./25_COVERAGE_AND_VERIFICATION.md).

## Baseline

- Checkout: `/home/jacob/Desktop/Programmation/WardenX/wardenx`
- Branch: `audit/ntf-r0-global-attention-management`
- Source commit: `ac1aed2232c86e96fa6eb87689a46bdab17cb811` (2026-12-16)
- Historical reference: `eac84f690793c812ba6468ef8675a30f38ef1d64`; the intervening change was limited to two billing qualification/runbook documents.
- Three unrelated tracked UI edits appeared after the branch was created and remain untouched and unstaged. See final integrity status.

## Measured catalog scope

- 41 registered modules; 23 have at least one event in the seeded alert-rule catalog; 18 have no seeded alert event and remain incomplete rather than being called attention-free.
- 215 unique platform alert rules; 10 are actually `systemLocked: true`.
- 45 unique alert payload schema identifiers; 24 overlap the alert rules; 21 payload identifiers have no matching platform alert rule by exact type.
- 256 canonical catalog records: 236 event/schema identifiers plus 20 separately labeled attention mechanisms.
- 70 direct literal outbox `eventName` sites match 40 of the 215 alert-rule identifiers; this is a static lower bound, not the total producer count. M36 consumer source files contain literal references to 89 rule event types, a registration audit remains outstanding.
- Five channel enum values are present: in-app, push, email, SMS, voice. Push has Web Push, FCM and APNs adapters; actual transport binding is runtime-configuration-dependent. Socket.IO and polling are presentation update paths, not delivery channels.
- Eight repeated attention mechanisms are described in the reminder matrix; the ecosystem-wide denominator remains unknown.

## Principal findings

1. **RN gap duplication is confirmed.** M37 runs every five minutes and emits the current-hour uncovered event on every tick. M36 correlates on `unitId:hourStartAt`; repeats within one UTC hour map to one alert row, but a continuous condition crosses to a new correlation every hour. Nominally this is about 576 outbox publications and 48 alert rows per unit across 48 hours. Rows are not grouped into one visible incident. See [10](./10_RN_COVERAGE_CASE_STUDY.md).
2. **Alert records have no business-resolution state.** The alert table has `event_type`, `severity`, `payload`, `correlation_id`, `outcome`, and `created_at`; read receipts are separate. Coverage restrictions derive from M37's current-hour coverage grid and break-glass state, not alert read state.
3. **Same-hour recurrence and recipient change are conflated.** Correlation is by unit and UTC hour, so a resolve/reappear episode within that hour shares an alert identity; a recipient newly eligible after first persistence does not receive a new delivery from absorbed repeats.
4. **A stale coverage grid can remain authoritative within the current hour.** M37 writes `computedAt`, but `coverageActiveFor` accepts `isCovered` without checking freshness. A stopped watchdog therefore merits an explicit staleness invariant; next-hour missing data fails closed, but within-hour stale rows are possible.
5. **Smart Work Inbox can report a quiet source as empty.** Its task/handoff flag reads and feature-flag read failures are converted to disabled/empty results; source unavailability is not surfaced for those paths. That weakens the otherwise useful completeness indicator.
6. **System-lock documentation drift exists.** Runtime seed lists ten locked rules, while adjacent comments still describe three. The actual data and validators, not comments, are the enforcement evidence.
7. **There is no mobile app in this checkout.** FCM/APNs transports exist, but notification reception, OS grouping, badges, tap handling, offline synchronization and mobile UX cannot be verified here. Native sends settle on provider acceptance, not proof that a person saw or acted.

## Reuse candidates

Preserve M36's in-app floor, per-recipient delivery rows, active-membership revalidation on first persist, designated-route floors, endpoint verification, sanitized push copy, idempotent correlation, explicit acknowledgment workflows, emergency server-side re-alarm, and domain-owned task/handoff lifecycles. Preserve M37's business grid as the restriction source of truth.

## Future direction

No option is selected. The evidence favors assessing a hybrid: retain event/delivery history, derive presentation groups for selected persistent conditions, and leave resolution with domain-owned lifecycles. See [22](./22_ARCHITECTURE_OPTIONS.md) and the decision register.
