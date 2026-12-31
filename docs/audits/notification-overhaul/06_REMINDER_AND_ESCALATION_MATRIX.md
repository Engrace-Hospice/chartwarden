# Reminder and Escalation Matrix

Cadences below distinguish a scheduler tick from a user-facing send. UTC is explicit for M36 cron expressions; tenant wall-clock rules are not generalized from these rows.

| Mechanism | Detector/tick | Notification cadence | Stop / escalation | Evidence and limits |
|---|---|---|---|---|
| M37 RN coverage | `ipu.rn-coverage-watchdog`, every 5 minutes, rolling 168h back / 48h forward | Current-hour condition is published each tick; same unit/hour correlation absorbs repeat alert persistence. New UTC hour creates a new alert. | No recovery event or alert resolution write observed. Restriction reads current-hour grid/break-glass state. | `jobs/index.ts`, `cron-workers.ts`, M36 `ipu-alerts.ts`; see [10](./10_RN_COVERAGE_CASE_STUDY.md). |
| Emergency recipient alarm | M36 `emergency_sweep`, every minute | First alert plus one new alert identity per unacknowledged recipient per minute; re-alarm interval 60 seconds. | 15-minute deadline alerts sender/supervisors; re-alarm window ends after 60 minutes or recipient acknowledgment. Tenant flag can pause the sweep; re-enabling resumes. | `messaging-emergency.ts`, `emergency-alert.ts`, `emergency-sweep.ts`; synthetic reasoning only. |
| Ack escalation | M36 `ack_escalation_sweep`, every minute | Request-specific deadline and unroutable retry backoff (1h, 2h … capped 24h/daily probe in store predicate). | Escalation ladder can exhaust; explicit route-unavailable/ladder-exhausted events. Exact tenant policy/tier deadlines depend on request class and escalation data. | `ack-store-db.ts`, `escalation-worker.ts`, `ack-timer-arming.ts`; per-tenant live rows not read. |
| Personal message reminders | M36 `reminder_sweep`, every minute | Reminder alert when a stored reminder becomes due. | Reminder record controls one alert; deleted after alert is raised according to queue docs. | `packages/messaging/src/jobs/queues.ts`, reminder sweep; no global resolution. |
| Handoff expiry | M36 `handoff_expiry`, every minute | Expired offer is closed by the sweep; not a periodic reminder. | Deadline expiry is not acceptance/completion. | `handoff-expiry-worker.ts`; tenant policies not inspected. |
| Portal signature reminder | Daily job; due threshold 23 hours since request/last reminder; max 500/org/run | Push reminder on each eligible pending request each day. | Stops when signed or voided; code comment says no expiry. | `signature-reminder-sweep.ts`; portal user/general inbox not present in checkout. |
| Break-glass review | Hourly at minute 20 | Review alert for an open review three days after grant ended. | Review lifecycle belongs to break-glass review record. | M36 `jobs/queues.ts`; exact rule and recipients require tenant config. |
| Death-board stall | Hourly at minute 50 | Alerts supervisors to open item whose owner is no longer eligible. | Ownership/board state remains authoritative. | M36 `jobs/queues.ts`; no global grouped incident. |

## Additional scheduled alert producers

The repository contains module-specific deadline and watchdog jobs beyond this high-confidence table. The full denominator has not been established. `04_MODULE_COVERAGE_MATRIX.md` marks where rule events exist; catalog entries without cadence evidence remain `UNKNOWN`. Do not infer notification intervals from worker intervals or comments alone.
