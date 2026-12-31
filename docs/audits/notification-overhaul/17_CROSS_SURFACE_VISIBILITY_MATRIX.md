# Cross-Surface Visibility Matrix

`02_EVENT_CATALOG.json` stores a per-entry presentation disposition. This table summarizes established surfaces; it does not imply every event reaches every surface.

| Mechanism / family | Web bell / alert inbox | Work inbox / workflow | Web push | Native push | Portal | Admin |
|---|---|---|---|---|---|---|
| M36 alert-rule event | If persisted to current actor and returned by self inbox; read state via receipt | Only if source also has an owned task/ack/handoff | Possible by rule/policy, verified endpoint and configured Web Push | Server adapter exists; client UX unverified | Specific allowlisted portal events only | Rule/delivery/admin tools for authorized roles |
| RN coverage gap | M36 alert history and bell poll | No M37 incident item established in Smart Inbox | Policy/preference-dependent | Transport exists; app absent | No | Alert delivery/rule admin; M37 source workflow |
| Ack request | Alert plus explicit ack queue | Smart Inbox urgent band and dedicated unacknowledged queue | Designated floor when verified endpoint/policy permits | Transport only | No | Delivery/rule diagnostics |
| Emergency | Alert per recipient/tick | Emergency conversation/message workflow | Designated critical route | Transport only | No | Emergency/message administration; details not fully traced |
| M36 tasks/handoffs/messages | Event-specific alerts and message UI | Smart Inbox tasks/handoffs/care-team unread; owned workflows | May be configured per event | Transport only | Portal messages separate | M36 settings and logs |
| Portal signature request | Staff-side event/rule handling | Signature page in portal | Push-only seed for portal recipients | Adapter provider possible; client not verified | Signature page; no general inbox established | Staff signature management |
| Domain-owned obligations outside M36 | Varies | Module worklists/banners may exist | Unknown | Unknown | Some portal routes | Varies |

## Consistency risks

Read state is alert-recipient-specific; message receipts and workflow acknowledgments are separate. Bell polling is 60 seconds, while staff messaging has Socket.IO hints. No shared mobile application state was inspected. The same business obligation can appear in a domain worklist, an alert, and a Smart Inbox source; the catalog does not assume these are duplicates or that one can replace another.
