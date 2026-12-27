# ADR-0118 — Provider-independent telehealth sessions, pinned per attempt

- **Status:** **Proposed** — 2026-12-26. Nothing in it is built.
- **Phase:** telehealth Phase 1 design.
- **Extends:** [ADR-0041](ADR-0041-telehealth-vendor-daily-co.md) (the provider port and the vendor gate), Module 31.
- **Related:** [ADR-0005](ADR-0005-manifest-single-source-of-truth.md),
  [ADR-0054](ADR-0054-realtime-transport-socketio-valkey.md) (hints only, the database is the truth).

## Context

ADR-0041 puts video behind a `TelehealthProvider` port and names self-hosted LiveKit as the target, with Daily.co
behind the same port. As built, one adapter is bound per process, a visit has one room, webhooks change no state
and there is no admission or removal. Two providers cannot safely coexist that way.

## Decision (proposed)

1. Module 31 keeps telehealth. No new module.
2. ChartWarden owns session state in provider-neutral models. Each session has attempts; an attempt is pinned to
   one provider, and every operation on it uses that provider. Participants are never moved mid-attempt. Fallback
   is an explicit new attempt.
3. Adapters implement one contract with declared capabilities. Vendor models, credentials, room identifiers and
   error text never leave the server side of an adapter; the browser gets only a short-lived connect descriptor.
4. Admission is ChartWarden state: no media token before admission.
5. Webhooks are verified, deduplicated hints; reconciliation corrects drift and may only remove, narrow or close.
6. Everything that opens media fails closed; closing is never gated.
7. A connected room is never evidence of a clinical encounter. External face-to-face documentation stays
   independent. The transport depends on neither certification nor billing, so non-hospice contexts can use it.
8. A future audio processor is a separately authorized, visible, receive-only participant, off until its own ADR.

Contracts, facts, assumptions and open decisions are in
[the Module 31 telehealth architecture](../modules/module-31-telehealth/CHARTWARDEN_M31_TELEHEALTH_PROVIDER_ARCHITECTURE.md).

## Consequences

- New M31 storage for attempts, participants and provider events, in `expand` migrations.
- The `TelehealthProvider` interface is replaced by a wider one and the Daily.co adapter is reworked behind it.
  Webhook verification follows the vendor's documented scheme and fails closed.
- Self-hosted LiveKit does not revoke tokens on removal: short lifetimes, no automatic room creation and repeat
  removal are required, and a residual window remains.
- Some error codes and the join response change, so staff and portal clients change with them.

## Alternatives considered

- **Keep one provider per deployment:** simpler, but a switch strands open visits.
- **Automatic cross-provider failover:** moves people mid-encounter and can re-open media without fresh consent.
- **A new telehealth module:** no table, boundary or seam needs it.
