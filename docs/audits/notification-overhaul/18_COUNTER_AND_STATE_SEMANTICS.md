# Counter and State Semantics

| Counter/state | What is counted | Source / refresh | Completeness and risk |
|---|---|---|---|
| Global alert unread | Loaded alert rows whose `readAt` is null for current shell session | `/api/v1/alerts/inbox`; initial load, focus/visibility, 60s visible polling; optimistic receipt updates | Client derives from returned array. Server page bound/total semantics were not fully traced, so authoritative total cannot be asserted. |
| Conversation unread | Per-channel unread messages | Channel list/query; realtime hints in staff messaging plus polling fallback | Not the same as alert count; can represent one or many messages. |
| Mention count | Unread structured mentions in conversations | Channel summary / message receipts | The inbox may show one channel row with a count, not one row per mention. |
| Smart Inbox `urgent_ack` | Ranked active ack rows assigned to caller | Ack queue, max page and completeness metadata | Urgent rows are kept above inbox limit; source failure is flagged, but feature-flag failure may look disabled. |
| Smart Inbox `handoff_awaiting` | Incoming active handoffs with `accept` action | Handoff source capped at 100 before rank | Over 100 may be truncated without full-source pagination proof. |
| Smart Inbox `task_assigned` | Active tasks assigned to caller | Task source capped at 100 | Same truncation concern. |
| Smart Inbox `mention` | Care-team channel rows with mention count | Channel list | Distinct band count counts inbox rows after candidate creation, not individual mentions. |
| Smart Inbox `care_team_unread` | Care-team unread channel rows | Channel list | DMs and announcements are intentionally excluded from this clinical-work band. |
| Delivery status counts | Delivery children by channel/status | Admin delivery endpoints/queries | Provider status is not seen/acted/completed. |

There are at least nine central M36 count dimensions here (global alert unread, per-channel unread, mention count and five Smart Inbox band counts). This is a scoped minimum; module dashboards, badges and OS app-icon badges were not fully inventoried. Read-all changes alert receipts only. It does not acknowledge emergencies, complete tasks, accept handoffs or resolve source conditions.
