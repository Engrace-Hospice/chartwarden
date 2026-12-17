# NTF-R3 — Web Notification Center and Global Bell

## Scope

The web shell bell and `/notifications` center now use the recipient-scoped attention projection introduced by NTF-R1/R2. The legacy alert inbox remains available to other clients. Existing task, handoff, chart proposal, review, and Mentions entry points remain in the notification page.

## Shared attention state

`apps/web/src/shell/alert-inbox.tsx` owns one cache for the shell and notification center. It reads the cursor-paginated `GET /api/v1/attention` feed and the authoritative `GET /api/v1/attention/counters` response. One 60-second provider poll refreshes the first page, the active center filter, and counters; focus and visibility changes use the same provider. Data is reset when the authenticated user or organization changes, and stale responses cannot hydrate the new scope. Onboarding sessions remain confined and do not issue attention reads.

Read operations call `POST /api/v1/attention/:id/read`; bulk read calls `POST /api/v1/attention/read-all` and then refreshes the feed and counters. The snapshot boundary is owned by the server, so a newer notification remains unread after a bulk read. The UI does not treat reading as acknowledgment, resolution, or task completion. Failed reads are reported and do not fabricate a successful local state.

## Center presentation and filtering

The center uses a priority-aware feed: critical and warning items appear under **Important alerts**, and informational activity appears in a compact **Recent activity** list. Each item shows the server summary, humanized category, severity, occurrence time, and explicit unread/read state. Internal event identifiers and delivery transport status are not presented as clinical-facing copy.

All, Unread, Important, and Mentions are server-side filters applied before pagination. Search and delivery-status filtering were removed because the attention API does not support them across the complete cursor-paginated set. The backend filter parameter is additive and the signed list cursor includes the selected filter. Historical unqualified alerts remain individual; the client does not merge similar summaries.

The page uses `WorkQueueLayout`, shared buttons, status pills, and the existing `Drawer`. Task, handoff, proposal, review, and Mentions workflows remain owned by their existing components. The tab deep links are retained, including conditional Handoffs and Review visibility.

## Grouped notifications and history

Qualified RN coverage episodes arrive as one server-produced `presentationKind: group` item. The center displays the total as **recorded notifications**, plus first and latest occurrence times. It does not call them reminders or infer how many deliveries succeeded. The group details retrieve `GET /api/v1/attention/:id`; occurrence history is fetched only after the user requests it through `GET /api/v1/attention/:id/history`. History pages retain each occurrence identity and read state, and can be expanded/collapsed without leaving the drawer.

Opening details or loading history does not mark the item read. The explicit Mark read control calls the group-aware read endpoint. A safe internal destination remains available as a separate business action; external or malformed destinations are rejected and fall back to the attention detail route.

## Bell semantics

The bell badge uses `unreadPresentationItems`, never the number of loaded rows or unread occurrences. A group with 48 unread occurrences counts as one unread presentation item. The popover shows up to four recent attention items and directs users to the full center. It uses the same cached feed, counter, read mutations, and session scope as the center.

If the unread counter is unavailable, the bell shows an unavailable marker and explanatory text. If a refresh fails after a count was loaded, it labels the count as last known. Empty feed, load failure, and unavailable count remain distinct; the UI does not claim “all clear.”

## Lifecycle and safety limitations

M36 still cannot establish an authoritative current RN coverage lifecycle. Group cards and previews therefore say **Current status unavailable** when that is what the API reports. They do not infer “active” from unread receipts or “resolved” from the absence of recent notifications. Active persistent-condition and active critical-condition counters remain unsupported and are not shown as zero. Emergency, acknowledgment, and clinical restrictions remain within their domain-owned workflows.

## Accessibility and responsive behavior

Notification cards use explicit keyboard-accessible actions rather than nested interactive rows. Tabs support arrow-key focus; filters are native buttons in a labeled fieldset. The detail drawer uses the shared focus, Escape, and focus-return behavior. Unread state is text as well as a visual marker, action targets are at least 44px high, and timestamps retain machine-readable values. Layouts use shared color tokens for light and dark themes and stack actions at narrow widths; reduced-motion preferences are honored.

## Verification performed

- Focused DOM coverage for the shared provider, bell, and notification center.
- Focused live PostgreSQL qualification of the M36 attention projection and new filters on a private disposable container.
- Project TypeScript builds for `apps/web`, `apps/backend`, and `packages/messaging`.
- OpenAPI and generated-client consistency checks, focused Biome checks, and `git diff --check`.
- No full repository, unrelated application, or E2E suite was run. No browser screenshot was captured because a complete authenticated web session was not available in the safe local setup.

## NTF-R4 integration

NTF-R4 can consume the attention feed as a notification entry point while retaining separate owners and counters for assigned work, handoffs, acknowledgments, and active clinical conditions. The new notification cache deliberately does not unify those lifecycles or provide competing completion controls. Further lifecycle integration requires an authoritative source contract before the UI can show active or resolved condition state.
