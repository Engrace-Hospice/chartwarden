# Lifecycle and Correlation

## Central M36 alert path

The alert emitter resolves enabled firing rules, dynamically resolves recipients, builds one in-app floor plus eligible out-of-band delivery plans, then persists an alert and delivery rows. Alert identity is unique by `(organization_id, correlation_id)`. Repeats return the existing alert; when `countRepeats` is enabled, the alert occurrence payload increments atomically, but no new deliveries are added. Most callers do not opt into counted repeats. A row's correlation key is supplied by the producer; M36 does not infer a business incident identity.

Alert receipt read state is per `(alert, recipient)`. Delivery state is per alert, recipient and channel. Neither is equivalent to a task, required acknowledgment, or source business condition. The alert row does not have an `open`, `resolved`, or `closed_at` field. Delivery outcome is a separate roll-up and does not prove human receipt.

## Identity layers

| Identity | Current representation | Limitation |
|---|---|---|
| Technical outbox identity | Outbox id / consumer delivery | Retry/replay identity is not generally the business episode. |
| Channel delivery identity | `notification_delivery.id` and vendor id | Provider acceptance is not human delivery/reading. |
| Alert identity | Org + producer-supplied correlation id | Producers choose different scopes and time buckets. |
| Business condition | Domain source row/grid/task | Not normalized into M36 alert state. |
| Incident episode | No global identity | Resolve/recur can be conflated if same producer key is reused. |
| Recipient obligation | Ack request, emergency recipient row, assigned task, etc. | Exists only for workflows with their own domain model. |
| Presentation group | Not present in inspected global alert inbox | Repeated hourly M37 alerts remain distinct rows. |

## M37 example

`rn_uncovered` uses `unitId:hourStartAt`, while `coverage_gap_projected` uses `unitId:gapStartsAt`. The five-minute watchdog can publish the current-hour event twelve times in an hour; alert persistence absorbs same-key repeats. A continuous gap gets a new current-hour alert key at each UTC hour. If coverage resolves and returns inside the same hour, that new episode reuses the same key. This is an alert-identity boundary, not an episode lifecycle.

## Ordering, concurrency and severity

The `(organization_id, correlation_id)` unique index and `ON CONFLICT DO NOTHING` close insert races. Counted repeat increment is atomic. The alert emitter calculates current recipient plans before persistence; on an existing key, those plans are discarded. Severity and payload changes on a duplicate do not rewrite the original row or re-fan-out. Out-of-order event handling depends on each producer/consumer; no global incident ordering contract exists.

## Evidence limits

Code paths establish central persistence semantics. No live database, production replay, concurrency load or vendor callback was run. Row-specific correlation semantics outside M37 require further producer tracing. See [09](./09_RESOLUTION_AND_RECURRENCE_MATRIX.md) and [10](./10_RN_COVERAGE_CASE_STUDY.md).
