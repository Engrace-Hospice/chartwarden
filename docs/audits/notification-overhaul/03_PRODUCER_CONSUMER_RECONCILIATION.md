# Producer / Consumer Reconciliation

## Independent registries

| Registry | Measured | Reconciliation |
|---|---:|---|
| Platform alert-rule seed | 215 unique event types | Runtime-imported from `packages/messaging/src/seed/alert-rules.ts`; 10 data rows are locked. |
| Alert payload schemas | 45 unique `payloadType` literals | 24 exact names overlap alert rules; 21 have no exact rule match. A payload schema does not imply an emitter or visible route. |
| Typed outbox event registries | 886 literal `eventName` fields across 41 files | Includes ordinary domain events and is not an attention-only denominator. |
| Direct rule-matching producer literals | 70 sites, 40 event types | Exact `eventName: "…"` matches in non-M36 production TS. Dynamic constants and helper calls are excluded. |
| M36 consumer-source literal references | 89 rule event types | Presence is not proof that every type is registered/reachable in the backend composition root. |

## Findings

1. **Payload-only identifiers:** the 21 `payloadType` names without a same-name platform rule must be reviewed by event owner. They may be intentionally non-alert domain notifications, schema-only, delivered through a distinct path, or missing a route. Do not classify them dead from string search alone.
2. **Rule-without-producer candidates:** 215 rules exist, but the direct-literal producer scan covers only 40 types. Remaining rule types may use constants, indirect alert adapters, callbacks or external event sources. Runtime reachability was not exhaustively traced.
3. **No matching rule means no routed audience:** the M36 emitter persists an alert with no recipients when no firing rule matches. This can look like successful creation in event history while no person is informed; the outcome roll-up correctly distinguishes empty plans, but does not itself create an operator notice for every ruleless type.
4. **Zero-recipient possibility:** role sets can resolve to no active members; per-user payload paths may be empty, stale or revalidated away. Alerts can persist with zero delivery rows. Quality code has a specific fallback mechanism, but a global no-recipient assurance was not established.
5. **Dynamic routing differs from producer identity:** rules resolve recipients at emission time. The first persisted correlation freezes the delivery rows for that alert; later repeats return the existing row without adding new recipients.
6. **Potential duplicated semantics:** multiple lifecycle event types can represent one changing obligation (due/overdue/escalated; projected/actual; request/reassigned/unreachable). Event prefix similarity is insufficient to safely group them.
7. **Documentation/runtime mismatch:** system-lock comments say three, actual runtime list/data says ten. Older messaging-hub audit claims no Socket.IO; current source includes Socket.IO, but the global alert bell itself polls.

## Required next reconciliation

For each of the 215 rules, trace the producer seam/event constant through `apps/backend/src/index.ts`, the consumer registration, the payload validator, tenant override selection, resolver, delivery dispatcher, and UI. Repeat for the 21 payload-only identifiers, 18 modules without a matching rule, dynamic event builders, and domain-owned counters/worklists. The current catalog carries source-level candidates and explicit gaps; it does not assert that unobserved paths are dead.
