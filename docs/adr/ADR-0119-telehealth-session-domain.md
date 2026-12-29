# ADR-0119 — Telehealth session domain and time-based consent lapse

- **Status:** **Proposed** — 2026-12-27. Nothing in it is built.
- **Phase:** telehealth Phase 1 design.
- **Extends:** [ADR-0118](ADR-0118-provider-independent-telehealth-sessions.md) (Proposed),
  [ADR-0041](ADR-0041-telehealth-vendor-daily-co.md), Module 31.
- **Related:** [ADR-0010](ADR-0010-tenancy-rls-invariants.md),
  [ADR-0039](ADR-0039-pure-transition-state-machines.md),
  [ADR-0117](ADR-0117-symmetric-encryption-primitive-and-hybrid-tls.md).

## Context

Telehealth Phase 1 needs sessions that are not tied to an M17 visit, more than two participants, and a second
attempt after a failure. Consent must hold for the whole visit, and it can end during one without any user action.

## Decision (proposed)

1. M31 owns session, attempt, participant and provider-event tables. `telehealth_visit` is not reshaped; it is
   retired after a cutover.
2. Session, attempt and participant have separate state machines. An attempt ending does not close its session.
3. An open attempt carries its consent record and end instant. Expiry is a transition ChartWarden makes on the
   database clock: a one-minute sweep plus a check on every request that opens, widens or reports on media.
   Events are hints. A lapse ends the attempt and stops recording through the one close path.
4. Self-hosted LiveKit is run with token revocation on and a shared Redis/Valkey store.
5. A connected room is never evidence of a clinical encounter.

The model, schema, events, API and the corrections ADR-0118 needs are in
[the Module 31 telehealth session domain](../modules/module-31-telehealth/CHARTWARDEN_M31_TELEHEALTH_SESSION_DOMAIN.md).

## Consequences

- New tables with forced RLS and audit triggers, in `expand` migrations (numbers TBD).
- One narrow `SECURITY DEFINER` lookup so a webhook can find its tenant.
- If ChartWarden itself is down, it cannot end connected media at a consent deadline. An operational stop is
  required before activation.
- New record-only events. M31 consumes `m39.consent.revoked` and `m39.consent.expired` as hints.

## Alternatives considered

- **Reshape `telehealth_visit`:** its required visit, patient, vendor and room columns contradict the model.
- **Rely on `m39.consent.expired`:** an event can be late or lost, so ending must not depend on it.
- **Rely on provider token or room expiry:** it may limit only new connections.
- **A delayed job per attempt:** more exact, but still needs the sweep; add only if one minute is too long.
