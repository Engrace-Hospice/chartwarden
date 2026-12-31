# Smart Work Inbox Audit

## Implementation

ADR-0091's `GET /api/v1/messaging/inbox` is read-only and caller-scoped. It aggregates the caller's urgent acknowledgment requests, incoming active handoffs, active assigned tasks, and care-team channel unread/mention counts. It does not acknowledge, accept or complete source rows. The tenant flag `messaging.smart_inbox` is off when absent; web screen is hidden/disabled accordingly.

Ranking is deterministic: fixed band order, then band-specific subrank, due/time and stable key. Urgent acknowledgments cannot be cut by the requested page limit. Responses include `complete`, `urgent_complete`, and `unavailable_sources`. Source task/handoff reads are capped at 100; inbox then ranks rather than pages the complete source lists.

## Degraded-source behavior

The source aggregator records read exceptions as unavailable. However, `buildSmartInboxService` catches task/handoff `isEnabled` errors and substitutes `[]`; its flag reader also maps a thrown/read-missing flag to false. Those paths return a disabled or empty source rather than an unavailable indicator. This is a confirmed observability limitation: an operator/user may see less work without a degraded-source explanation.

## Foundation assessment

Useful foundation for owned, actionable work: it already preserves domain source ownership, stable ranking, urgency, completeness and explicit source types. It should not become the only alert history or a generic incident store. Persistent conditions without an owner/action need source-backed status and visibility; safety alarms and delivery logs have different semantics. No mobile integration was found. No tests were run; source test references exist but do not count as verification.
