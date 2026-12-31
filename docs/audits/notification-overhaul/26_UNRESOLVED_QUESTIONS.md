# Unresolved Questions

1. Which 21 payload-schema identifiers without an exact seeded rule are intentionally non-alert, routed through another service, or missing a route?
2. Which of the 215 alert rules have reachable producers and registered consumers in the backend composition root, including dynamic builders and external callbacks?
3. What is the exact alert inbox server page/total contract, and can the bell unread count represent all unread alerts?
4. What runtime tenant policy, verified endpoints, role memberships and provider configuration determine actual RN alert delivery?
5. How are existing delivery rows and alert history restricted or purged after user offboarding? Are pending sends canceled?
6. What freshness SLA should `ipu_rn_coverage_window.computed_at` satisfy, and what should the safety gate do during a missed watchdog tick?
7. How are assignment credentials/licenses expected to become complete enough to enforce the M37 intended coverage rule?
8. Does a separate staff mobile repository exist, and what OS-level collapse, badge, offline, acknowledgment and deep-link behavior does it implement?
9. What are the exact maximum page/count semantics for Smart Inbox task and handoff source adapters beyond the first 100 rows?
10. Which clinical, quality, revenue, audit and integration workers produce attention outside the 215-rule catalog?
11. What is the full set of notification-related dashboard counters, feature flags and direct UI banners across all 41 modules?
12. Which alert payload fields are PHI and what exactly does each channel sanitizer emit for each event family?
13. What retention and purge jobs apply to alert, delivery, receipt, ack, task, handoff and emergency history?
14. Which users own, may act, must acknowledge and escalate each alert family? Current role sets often define only who is informed.
15. What product/clinical policies govern unread reset, active counts, grouping, snooze, dismissal and recurrence?

No unresolved item was bypassed with a guessed answer. See coverage report for blocked runtime verification boundaries.
