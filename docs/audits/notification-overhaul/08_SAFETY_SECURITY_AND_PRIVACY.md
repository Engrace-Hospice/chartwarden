# Safety, Security and Privacy

## Safety controls observed

- M37's admission, transfer, restraint and related gates read the coverage grid and active break-glass override; marking an alert read does not satisfy or lift a clinical restriction.
- M37 current-hour missing coverage is a critical alert and is system-locked in the actual seed. Projected gap is a separate warning.
- Emergency messages keep a server-side minute sweep; OS push is explicitly not treated as the SLA. Each frozen recipient's acknowledgment is independent; 15-minute escalation and one-hour re-alarm stop are in code.
- M36 alert rows are organization-scoped and have field-aware sanitization before out-of-band sends. Push uses generic fixed copy and opaque deep links. Voice is restricted to critical field-safety alerts.
- Final recipients for a new alert are revalidated against active tenant membership/user records. Deep links are constrained to internal SPA paths at the web bell.

## Safety risks for future grouping

Do not let grouping, archive, dismissal, snooze, quiet hours or bulk read: alter the M37 coverage gate; satisfy an emergency/ack obligation; collapse separate critical lab or medication events; halt an escalation worker; make an overdue task complete; hide delivery failure; erase audit evidence; or cause a newly responsible person to miss an active obligation. `systemLocked` and the designated-route set are different controls and both require preservation.

## Privacy and authorization questions

The alert table has no patient column, but payload JSON may contain protected fields; its sanitizer is the boundary for out-of-band delivery. Internal alert history still requires actor/recipient authorization. Group titles, counts, deep links, location labels and last-activity previews need the same authorization as their underlying resources. A global count can itself disclose restricted work if not scoped correctly. Static code indicates self-scoped alert inbox routes; provider/location-scoped visibility is not established for the RN role set.

No secrets, environment values, PHI, production databases, contacts or external services were accessed. No live external delivery occurred. Logs, analytics, OS lock-screen rendering, vendor retention and organization-specific RLS behavior were not runtime-verified.

## Documentation discrepancy

Seed comments and `seed/index.ts` still say three locked floors; `SYSTEM_LOCKED_EVENT_TYPES` and the current seed expose ten. Resolve the prose drift in a separate documentation change after confirming intended owner policy; this audit does not edit it.
