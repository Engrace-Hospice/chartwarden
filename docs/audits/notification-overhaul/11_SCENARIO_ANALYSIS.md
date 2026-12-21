# Scenario Analysis

Legend: **Code** = direct source behavior; **Inference** = follows from source composition but not runtime-verified; **Unknown** = needs targeted evidence. Scenarios are synthetic.

| Scenario | Result / evidence level |
|---|---|
| One persistent condition for 48h | **Code:** RN outage yields about 48 alert identities per unit, one per UTC hour; source condition remains one grid fact. |
| One persistent condition for seven days | **Inference:** about 168 hourly alert identities per continuously uncovered unit if all ticks succeed. Retention/query effects not measured. |
| Multiple unrelated critical labs | **Unknown per lab producer:** do not group by text. Payload/resource identifiers and critical-lab workflow need direct trace. |
| Same alert text, different patients | **Unknown by type:** correlation must include resource identity; no global guarantee. Patient-resource authorization remains required. |
| Same text, different units | **Code:** RN key includes unit ID, so distinct identities. |
| Repeated same outbox event | **Code:** alert unique key absorbs same correlation; no new delivery rows. |
| Concurrent watchdog execution | **Code:** transactional per-org sweep/checkpoint and unique alert index; no stress test run. |
| Resolve then reintroduce | **Code for RN:** later hour is new key; same-hour recurrence reuses key. Other event families unknown. |
| Severity rises after read | **Code limitation:** existing duplicate correlation does not rewrite severity or unread state. New correlation can create a new row; producer-specific behavior unknown. |
| Reassignment with reminder pending | **Code in ack/task lifecycles:** explicit transition events and new assignee routing exist. Exact pending delivery cancellation is unverified. |
| User offboarding | **Code:** active audience revalidation on first new alert. Existing rows/history cleanup and delivery cancellation need more inspection. |
| Feature flag disabled with active obligations | **Code varies:** Smart Inbox answers disabled; emergency sweep skips while flag off; domain state may remain. No global obligation migration is implied. |
| Quiet hours during critical event | **Code:** designated ack/emergency/urgent routes use separate policy floors; RN is system-locked but not in designated set, so do not assume same bypass. Actual tenant policy/verified channels matter. |
| Snoozed conversation receives emergency | **Code:** emergency is not a snoozable event; in-app floor remains and designated route ignores snooze. |
| Failed push, successful in-app | **Code:** separate delivery children can settle differently; in-app alert remains. No user saw confirmation. |
| No eligible recipients | **Code:** alert can persist with empty plan; no global guaranteed fallback. |
| Same person in multiple role keys | **Inference:** resolver/fan-out dedupes user IDs; verify at exact adapter for all resolvers. |
| Read mobile, open web | **Unknown:** no mobile app to inspect; server receipt is recipient scoped, cross-device client sync unverified. |
| Acknowledge emergency elsewhere | **Code:** server record is authoritative and sweep query excludes acknowledged recipient; client synchronization unverified. |
| Offline mobile delayed update | **Unknown:** native app absent. |
| Historical events out of order | **Unknown:** no global incident ordering; each consumer must be checked. |
| Pagination dominated by reminders | **Code risk:** separate hourly alerts can occupy alert list; exact server inbox limit/query ordering is not included in this partial audit. |
| Aggregated inbox source read fails | **Code:** task/handoff flag errors can degrade to empty source without `unavailable_sources`; source service failures are separately reported. |
| Source item no longer authorized | **Code:** alert self scoping and deep-link route guards help; resource authorization at destination must be checked independently. |

No proposed future behavior in this table is implemented. Tests were not executed; referenced test files are evidence pointers only.
