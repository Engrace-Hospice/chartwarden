# Web UX Audit

## Surfaces inspected

- Shared shell alert bell: `apps/web/src/shell/notification-bell.tsx` + `alert-inbox.tsx`.
- Full alert history: M36 `/notifications` (`notifications-inbox.tsx`), same shell provider/API data.
- Smart Work Inbox: `/messaging/inbox`, read-only ranked aggregation behind `messaging.smart_inbox`.
- Messaging workspace, conversations, mentions, unacknowledged queue, tasks, handoffs, announcement acknowledgments, preferences, emergency and admin-configurable rule screens are registered in M36 screen registry.

## Data, freshness and state

The shell requests `/api/v1/alerts/inbox`, keeps an in-memory per-org/user list, computes unread count from loaded rows, and polls every 60 seconds when visible. Focus and visibility refresh immediately. Read is optimistic and POSTed per alert; mark-all-read uses `/api/v1/alerts/read-all`. The shell code itself does not subscribe to the messaging Socket.IO hook. A failed load leaves `loadFailed` and retains the current state until refresh; stale age is not shown in the bell source. API response pagination limits were not fully traced, so the unread counter's completeness cannot be asserted.

The alert bell serves notification history and unread indication; it is not the task/ack ownership system. Smart Inbox is a separate operational work surface and writes nothing. Messaging screens mix communication activity with actionable workflows, each owned by its own service.

## UX findings

- Persistent hourly RN events remain distinct rows; no global incident grouping is present.
- A user can mark alerts read without clearing the underlying clinical restriction (correct safety separation), but the alert card's active/resolved presentation does not track M37 source state.
- 60-second polling trades request volume for possible stale indication; socket hints are used inside staff messaging, not visibly wired into the bell provider.
- Smart Inbox ranking keeps urgent ack rows above page limits and reports source completeness, but some feature-flag failures are hidden as disabled/empty.
- Deep links are constrained to internal paths before SPA navigation; destination authorization remains authoritative.
- Exact responsive/dark-theme/accessibility states were not rendered in this audit. Existing DOM tests were not run and are not claimed as results.

## Evidence limits

Static component and route inspection only; no screenshots or synthetic browser session were created. See [18](./18_COUNTER_AND_STATE_SEMANTICS.md), [19](./19_SMART_WORK_INBOX_AUDIT.md), and [25](./25_COVERAGE_AND_VERIFICATION.md).
