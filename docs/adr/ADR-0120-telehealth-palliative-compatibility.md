# ADR-0120 — Telehealth compatibility with a later palliative service

- **Status:** **Proposed** — 2026-12-28. Nothing in it is built.
- **Phase:** telehealth Phase 1 design.
- **Extends:** [ADR-0119](ADR-0119-telehealth-session-domain.md) and
  [ADR-0118](ADR-0118-provider-independent-telehealth-sessions.md) (both Proposed), Module 31.
- **Related:** [ADR-0010](ADR-0010-tenancy-rls-invariants.md), the
  [session domain](../modules/module-31-telehealth/CHARTWARDEN_M31_TELEHEALTH_SESSION_DOMAIN.md) and the
  [workflow contracts](../modules/module-31-telehealth/CHARTWARDEN_M31_TELEHEALTH_WORKFLOW_CONTRACTS.md).

## Context

The authoritative architecture is hospice-only: palliative-only is a listed non-goal
([architecture](../architecture/CHARTWARDEN_ARCHITECTURE_v0_11.md), "Non-goals"). This ADR does not change that.
It only keeps the telehealth session design from having to be reworked if palliative (non-hospice) telehealth is
approved later. Offering it needs its own product decision and an architecture change first.

## Decision (proposed)

A palliative session is refused until that approval. The session domain and contracts keep these points open:

1. **Service context is data on the session.** `service_context` (`hospice`, `palliative`) is set at creation and
   never changes. A patient who moves to hospice gets a new session under a hospice care event.
2. **The care event decides it.** Before a second value is accepted, the care-event port's `resolve` returns the
   service context. The create request's `serviceContext` must match it or is refused; a caller cannot choose it.
3. **No hospice record is required by the model.** Telehealth tables reference the patient and a logical care
   event only: no election, certification period, benefit period, admission or face-to-face column.
4. **Workflow kind and service context are separate.** Kind names do not encode the service. Policy (roles,
   consent, modalities, artifacts) is bound to the pair; an unbound pair is refused. Only hospice pairs exist.
5. **`f2f_recert` is hospice only,** enforced by a check constraint in the first migration. A palliative session
   never satisfies, pre-fills or feeds a certification, face-to-face record or G0679 line.
6. **New care events plug in at the composition root.** A palliative owner adds a care-event kind and binds the
   existing port. M31 gains no manifest edge and creates no palliative record. Nothing may assume the set of
   care-event kinds is complete.
7. **Tenancy comes from the care event.** `organization_id`, `provider_entity_id` and `location_id` are copied
   from it, so a palliative service under another provider entity needs no schema change.
8. **Consumers filter.** A later consumer of `m31.telehealth.*` events with a hospice meaning acts only on
   `service_context = hospice`, read from `session_created` or the session.

Items 1, 3, 4, 6 and 7 restate or tighten ADR-0119. Items 2 and 5 are additions to its design.

## Deliberately not built

- A palliative program, module, manifest entry, referral, admission, care plan or care-event record.
- Palliative workflow policy, consent type, note type, permission, portal path, screen or route.
- Any palliative billing, coverage, eligibility or face-to-face logic.
- Video, face-to-face automation, G0679 submission, patient media and AI Scribe stay off for every service
  context.

## Open, by who decides

Nothing here has a default that permits anything.

| Who | Open |
|---|---|
| Owner | Whether to offer palliative services at all; accepting this ADR |
| Architecture | Changing the hospice-only scope; which module owns the palliative care event |
| Clinical lead | Which workflow kinds apply; roles, note types, escalation and after-hours cover |
| Billing lead and MAC | Whether and how any palliative video contact is billable, and coverage conditions |
| Counsel | Consent type and scope; licensure; provider enrollment; record retention; whether a hospice portal grant may be used |
| Engineering | Patient identity for a person with no hospice admission; caseload and permission scope |

No billing, coverage or regulatory rule is stated or assumed by this ADR.

## Consequences

- The first migration carries a column value and a constraint with no user. Removing them later is cheap.
- The care-event port gains one field before palliative can be admitted.

## Alternatives considered

- **Separate palliative session tables or module:** duplicates consent, attempt and close rules.
- **Palliative-specific workflow kinds:** multiplies kinds and hides the service inside a name.
- **Leave `service_context` out until needed:** later backfill, and hospice assumptions could settle meanwhile.
