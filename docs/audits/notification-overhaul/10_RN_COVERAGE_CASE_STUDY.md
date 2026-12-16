# RN Coverage Case Study

## End-to-end path

1. M37 `ipu.rn-coverage-watchdog` is scheduled `*/5 * * * *` with three attempts and exponential 60-second retry. Each tick sweeps active organizations and units, reads shifts/assignments, builds a rolling 168-hour lookback and 48-hour lookahead coverage grid, persists it and emits alerts in the same org transaction.
2. Current-hour uncovered state emits `m37.shift.rn_uncovered` on each successful tick. The first future gap within a configured horizon emits `m37.shift.coverage_gap_projected`; the horizon resolver clamps against the platform maximum and tenant tightening.
3. M36 IPU consumer maps RN gap to critical, correlation `${unitId}:${hourStartAt}`; projected warning uses `${unitId}:${gapStartsAt}`. Seeded RN rule is critical, `clinical_urgent`, role set `don`/`clinical_lead`/`org_admin`, no channel override, `systemLocked: true`. It is not in the hard-coded designated-route set; system locking only protects rule configuration.
4. Fan-out adds in-app for resolved recipients and applies notification policy/preferences for eligible out-of-band channels. Endpoints and real transports depend on runtime configuration. No unit-specific or on-call recipient filtering is configured in this rule.
5. Web global alert bell and `/notifications` consume the M36 self alert inbox; bell refresh is 60 seconds plus focus/visibility. There is no evidence that the global bell subscribes to alert Socket.IO hints. Native clients are absent from this checkout.
6. M37 restriction checks the current UTC hour's coverage row and active break-glass override. It does not read an alert receipt. Missing rows are uncovered. The read path observed does not reject a covered row based on its `computedAt` age.

## Synthetic scenarios

| Scenario | Code-derived result |
|---|---|
| 48h continuous outage, one unit | About 576 watchdog outbox publications; approximately 48 unique alert rows (one per UTC hour) for `rn_uncovered`. Delivery rows are created only when each hourly correlation is first inserted; count depends on eligible users/channels. |
| Multiple units | Correlation includes unit id, so separate alert identities; role-based audience can include the same org roles for every unit. |
| Restored after 3h | Next successful grid rebuild changes current-hour source state; restriction may lift if covered or break-glass active. No RN recovery event/alert close was found. Prior alert history remains. |
| Lost again later | New UTC hour usually yields new row. If loss/restoration/re-loss occurs in one hour, same unit/hour key can absorb recurrence. |
| Mark all read | Only receipt state changes; admission/transfer/restraint gates continue to read coverage state. |
| New supervisor during outage | If alert for current hour already exists, repeated publishes return existing row and insert no new delivery for newcomer; next hour can route again if they resolve into role set. |
| Recipient leaves org | New alert writes revalidate membership. Existing alert/delivery offboarding and historical access were not fully traced; no claim that pending rows are deleted. |
| Watchdog retry | Transactional outbox and per-org retry checkpoint protect source consistency; duplicate event is absorbed by hourly correlation. If checkpoint recording fails after commit, org may be swept again; unique alert key absorbs same-hour duplicate. |
| Watchdog stops | Existing current-hour row can remain stale because gate read checks `isCovered` but not `computedAt`; next UTC hour without row fails closed. Maximum within-hour stale window and alerting on job failure require operational verification. |

## Coverage eligibility caveat

The assignment reader uses active membership and RN-equivalent role filtering. Its own source comment says active RN credential/licensure is deliberately not applied because credential rows are not sufficiently populated. This is an explicit known policy gap/follow-up, not a discovered change in this audit. Clinical/compliance owners should validate the intended rule before any future change.

## Finding summary

The repeated visible rows come from hourly business bucketing, not from the five-minute tick itself. Technical duplicate suppression works within the hour; it does not model the business episode across hours. Keep source restrictions and the existing cadence intact unless clinical leadership separately approves a policy change.
