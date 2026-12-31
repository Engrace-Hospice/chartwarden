# Global Event & Attention Inventory

## Method

The baseline is the recorded commit, not the preliminary GitHub reference. The inventory combines (1) runtime-imported `PLATFORM_DEFAULT_ALERT_RULES`, (2) literal `payloadType` values under `apps/` and `packages/`, (3) all 41 modules from `architecture/module-manifest.ts`, and (4) a targeted source trace of M36, M37, portal signatures, web shell, admin settings, transport adapters and Smart Work Inbox. Text matches are candidates, not proof of producer reachability. Dynamic values, boot wiring and feature flags require separate analysis.

## Catalog shape and counts

`02_EVENT_CATALOG.json` is canonical; its CSV is generated from the same records. The 215 routing rules and 45 payload identifiers are independent registries, overlap on 24 exact names, and union to 236 names. The catalog adds 20 durable mechanism records for work and presentation that do not have one event type. It does not count all 886 typed outbox registry fields as attention events.

## Attention classes discovered

- M36 persisted alerts and per-recipient/per-channel delivery plans.
- Explicit acknowledgment requests and reassignment/escalation notices.
- Emergency messages with recipient-level acknowledgments and timed re-alarm.
- Communication tasks, incoming clinical handoffs, mentions, conversation unread counts, personal reminders, announcement acknowledgments and snoozes.
- Module-produced alert events, including clinical, staffing, field safety, on-call, billing, compliance, platform and integration families.
- M31 portal signature requests and daily reminders.
- M37 inpatient coverage grid and restrictions.
- Admin alert rules, delivery administration, endpoint/preferences settings and integrity views.
- Polling-based global web alert inbox and Socket.IO messaging hints.

Transient validation errors, ordinary success toasts, and form-level feedback were excluded from the durable catalog; no exhaustive inventory of those transient messages was attempted.

## Channels and updates

The notification channel enum contains `in_app`, `push`, `email`, `sms`, `voice`. Push includes web push, FCM and APNs transports; transport binding is based on runtime configuration. Voice is constrained to critical field-safety alerts. Realtime Socket.IO events and 60-second web polling are update mechanisms; they do not create separate channel delivery records. Paging is not established as a separately wired channel in the inspected code.

## Incomplete areas

There is no `apps/mobile` tree. Patient portal attention inspection found messages and signature-request workflows, but did not establish a general portal notification center. Module-level counters, banners, due-date worklists and deadline workers outside the catalog require a dedicated pass. The inventory is therefore broad but not exhaustive; see [coverage](./25_COVERAGE_AND_VERIFICATION.md).
