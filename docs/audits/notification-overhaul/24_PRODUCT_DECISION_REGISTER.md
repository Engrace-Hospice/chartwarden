# Product Decision Register

| ID | Decision question | Current evidence / options | Safety and affected owners |
|---|---|---|---|
| NTF-D-001 | Which persistent conditions need active presentation separate from history? | M37 source condition exists, alert has no resolved state; options include source projection or selected incident episode. | Product + clinical leadership; preserve M37 restrictions. |
| NTF-D-002 | Should hourly reminders make a group unread again? | Current rows are unique hourly alerts; read state per alert. | Clinical leadership decides reminder urgency; do not alter cadence by implication. |
| NTF-D-003 | Which severity transitions require renewed attention? | Current event type/correlation behavior is producer-specific. | Clinical owner and product; critical alerts may need separate identities. |
| NTF-D-004 | Which workflows require explicit acknowledgment? | Emergency and ack request are explicit; alert read is separate. | Clinical ops + safety. |
| NTF-D-005 | Which items may be snoozed, dismissed or archived? | Snooze is event allowlist-based; designated routes bypass it. | Clinical safety and compliance approval. |
| NTF-D-006 | Which active alerts belong in global shell vs My Work? | Shell is alert history; Smart Inbox is caller-owned ack/task/handoff/conversation work. | Product, nursing operations. |
| NTF-D-007 | Should badges count events, groups, conversations or active obligations? | Current counters mix distinct semantics. | Product + accessibility; define separate unread/active counts. |
| NTF-D-008 | How should escalations affect read state and ownership? | Escalation creates new event; underlying request state is separate. | Clinical operations. |
| NTF-D-009 | Who sees shared unresolved incidents and how are newcomers added? | M37 recipient resolution at emit time; duplicate correlations do not add delivery rows. | Nursing leadership + security. |
| NTF-D-010 | How should historical alerts be grouped? | No episode key; same-hour recurrence may be conflated. | Compliance + clinical informatics. |
| NTF-D-011 | Which user preferences are allowed for each class? | Preferences/quiet-hours exist; designated floor is code-defined. | Clinical safety + product. |
| NTF-D-012 | What audience should RN coverage events use? | Current nearest role set lacks charge nurse/admissions/facilities keys and unit scope. | DON/clinical leadership, HR role owners. |
| NTF-D-013 | Should coverage eligibility require current license evidence? | M37 reader intentionally uses active membership/role, not credential registry. | Clinical compliance/legal + data readiness. |
| NTF-D-014 | How should a stale watchdog/grid be represented and fail? | Current gate ignores row age but missing next-hour row fails closed. | Clinical safety + SRE. |
| NTF-D-015 | What should portal users see for persistent signature requests? | Daily push reminders; no general inbox found; no expiry. | Patient experience + compliance. |

Each decision needs a named accountable owner and written approval before product behavior changes. This audit does not choose these policies.
