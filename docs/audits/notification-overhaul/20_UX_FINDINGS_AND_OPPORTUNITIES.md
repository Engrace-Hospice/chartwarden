# UX Findings and Opportunities

| ID | Finding | Affected users | Impact / evidence |
|---|---|---|---|
| UX-01 | Continuous RN gap creates an hourly alert row after same-hour dedupe. | DON, clinical lead, org admin | Repeated visible history and possible alert fatigue; source condition is persistent. |
| UX-02 | Alert history does not display domain resolution state. | Alert recipients | Old rows can appear active after source recovery; no resolved timestamp in alert model. |
| UX-03 | Shell alert count is locally derived from loaded rows and refreshed by 60s poll. | Staff web users | Delayed updates and completeness uncertainty; no bell socket subscription observed. |
| UX-04 | Smart Inbox can hide task/handoff flag read failures as empty/disabled. | Staff using My Work | Quiet display may not explain source unavailability. |
| UX-05 | The M37 audience is org-role based rather than unit/on-duty ownership. | Supervisors and admins | Broad alerts and unclear action owner; action permissions remain separate. |
| UX-06 | Native push client and OS behavior are absent from this checkout. | Mobile staff | Cannot verify repeated card accumulation, deep links, badges or cross-device state. |
| UX-07 | Portal signature reminders have no expiry and no general portal inbox was found. | Patient/caregiver | Repeated push persists until signed/voided; recipient comprehension and device behavior unverified. |
| UX-08 | M36 alert, work inbox, message and delivery states coexist. | All roles | Risk of confusing read, acknowledgment, delivery and completion; existing domain separation should be made explicit. |
| UX-09 | Seed prose understates the locked-rule count. | Org admins / operators | Rules UI documentation may not describe actual protected set. |

Potential opportunities for product discussion: distinguish active source conditions from alert history; display ownership and actionability; preserve a one-click path to authorized action; show degraded source state; consider history grouping only when incident identity is defensible; keep safety alarms and individual clinical events separately identifiable. No visual redesign was performed.
