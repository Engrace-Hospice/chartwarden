# Architecture Options

| Option | Fit and benefits | Risks / cost | Best candidates |
|---|---|---|---|
| A. Presentation-only grouping | Fast, backward-compatible view over current alert rows; preserves existing delivery cadence and audit history. | Group key may be guessed; cannot answer resolved/active or new-recipient questions; pagination/count semantics become group-aware. | Low-risk histories where key already captures same business object and no obligation semantics change. |
| B. Server-side grouped attention projection | Central read model can join alerts with source state, support recipient-aware groups and reliable counters. | Projection freshness, replay/idempotency, authorization joins, backfill and query cost; source modules remain lifecycle owners. | Cross-module presentation after source-state contracts exist. |
| C. Explicit business incident lifecycle | Strong episode identity, resolution, recurrence, ownership and escalation history for selected persistent conditions. | Migration/data ownership, concurrency and audit complexity; generic incident model can weaken domain-specific safety semantics. | A narrow set of truly persistent operational conditions with accountable owners. |
| D. Extend domain-owned lifecycles | Reuses existing tasks, ack requests, handoffs, emergency recipient state, M37 grid, portal signature records. | No uniform cross-domain inbox projection; per-module integration work. | Actionable tasks/acks and clinical/revenue obligations where domain state already exists. |
| E. Hybrid | Keeps immutable events/delivery history, derives groups for safe families, and reuses domain-owned work; introduces durable episode records only where necessary. | Highest coordination and contract discipline; multiple state layers require clear source-of-truth policy. | Likely fit for mixed alert + task + condition ecosystem, subject to product/clinical approval. |

## Cross-cutting requirements

Any approach must preserve delivery cadence, designated safety routes, source-domain resolution, row-level authorization, tenant isolation, idempotent concurrent updates, historical transitions, and pagination/count correctness. Grouping must not coalesce unrelated patient events by display text. Existing RLS and route authorization remain mandatory. No option was selected and no runtime schema or code was changed.
