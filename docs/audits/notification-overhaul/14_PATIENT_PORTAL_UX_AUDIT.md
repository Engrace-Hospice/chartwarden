# Patient and Caregiver Portal UX Audit

## Confirmed mechanisms

Portal web application routes include messages and signature requests. M31 signature request rows have a daily reminder sweep: pending requests are reminded after roughly 23 hours, capped at 500 rows per org per run, and reminders stop once signed or voided; the source comment says no expiry. The M36 `m36.portal_signature.pending` alert rule targets eligible payload recipient ids and push only. Its seed comment says generic push copy is used because the portal has no notification inbox.

## Limits and boundaries

This audit did not find a dedicated patient/caregiver notification inbox or native portal app in the inspected `apps/portal` tree. Staff-only alerts must not be assumed visible in the portal. Signature request page access is authenticated through portal routes; staff operational alerts are not reused as portal content in the inspected surface. Messages remain a separate communication surface.

Portal eligibility, caregiver consent, patient relationship, endpoint/device setup, actual push navigation and sensitive lock-screen behavior require specific route/permission and sandbox verification. No external push was sent. A general statement that every portal workflow has an actionable inbox cannot be supported.
