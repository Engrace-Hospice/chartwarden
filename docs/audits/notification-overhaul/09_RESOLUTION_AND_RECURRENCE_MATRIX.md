# Resolution and Recurrence Matrix

| Attention family | Source of truth / owner | Current terminal or resolution signal | Alert behavior | Audit disposition |
|---|---|---|---|---|
| RN coverage | M37 `ipu_rn_coverage_window` + active break-glass row | Recomputed current-hour grid covered, or active break-glass override passes gate | No M37 recovery alert or alert-row close observed; old rows remain history. Later hour uses new correlation. Same-hour relapse reuses key. | Source-owned resolution is soundly separate from read; alert presentation lacks active lifecycle. |
| Emergency message | M36 emergency + recipient acknowledgment records | Per-recipient acknowledgment; deadline escalation; alarm expiry | New per-minute alert IDs until acknowledged or 60 minutes; message's emergency state remains separate. | Do not equate sender escalation with each recipient's acknowledgment. |
| Ack request | M36 ack request state/event history | Explicit qualifying accept/ack action, reassignment, cancel/close transitions | Timers escalate separately; read receipt does not equal ack. | Owner and class-specific states must be preserved. |
| Communication task | M36 task row and task events | Explicit completion/cancel/reassignment state | Alert notifies assignee; read is not task completion. | Domain-owned work item; history of assignee transitions matters. |
| Clinical handoff | M36 handoff state and item records | Explicit accept/decline or expiry | Incoming active offers appear in work inbox. Expiry is not successful acceptance. | Keep state transitions distinct. |
| Portal signature | M31 signature request status | Signed or voided; no expiry in reminder source comment | Daily reminders while pending; push alert has no portal inbox in current web app. | Existing request is obligation; alert is reminder. |
| M36 alert row | M36 `alert` + receipt/delivery tables | No alert resolution state; read receipt and delivery outcome only | Persists history; no automatic domain resolution. | Alert record is event/presentation history, not authoritative business lifecycle. |
| Other rule event types | Owning module | UNKNOWN pending per-producer trace | Varies; event severity/rule does not define business resolution. | 215-row catalog marks lifecycle unknown except verified paths. |

## Recurrence rule

An alert stopping is not evidence of resolution. Alert read is not acknowledgment; acknowledged is not completed; delivered/provider-accepted is not seen; expired is not completed; suppressed is not resolved. For any future projection, the owning domain must supply open/closed/recurred state and episode identity. The audit did not select a generic incident table or infer resolution from absent notifications.
