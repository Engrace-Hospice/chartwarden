# M31 — Telehealth security and privacy requirements

- **Status:** design requirements for the proposed telehealth design. Builds on the
  [provider architecture](./CHARTWARDEN_M31_TELEHEALTH_PROVIDER_ARCHITECTURE.md),
  [session domain](./CHARTWARDEN_M31_TELEHEALTH_SESSION_DOMAIN.md) and
  [workflow contracts](./CHARTWARDEN_M31_TELEHEALTH_WORKFLOW_CONTRACTS.md), all proposals.
- **Use:** each requirement needs a test against the deployed provider and configuration before activation.
- Native video, recording, patient media and AI Scribe stay off.

## 1. Scope and trust boundaries

Protected information: live audio and video, recordings, consent records, session and participant metadata,
connection metadata, room handles, access tokens and provider credentials.

Boundaries to defend: patient or caregiver browser, staff browser, application, database, media service and its
relay and shared store, and any future audio processor. Threat classes: unauthorized join, access after consent or
relationship ends, forged provider messages, leaked credentials, media exposure in transit or at rest, host or
vendor access, and loss of a component during a live session.

## 2. Consent and admission

| ID | Requirement |
|---|---|
| R-C1 | Every path that creates a room, admits a person, issues or renews a token, widens a permission or starts a recording checks a live consent basis at that instant, for every role, through one shared check |
| R-C2 | The check is bound to the scope counsel decides (per care event or broader). Until decided, a consent given for another care event is not reused |
| R-C3 | Consent ending by expiry, revocation or any other cause ends connected media and recording without any user action, within a stated bound |
| R-C4 | No media token before admission; each admitted person has an individual media identity; removal is final for the attempt |
| R-C5 | Leaving, removing, ending and stopping are never blocked by a consent, authorization or vendor check |
| R-C6 | An acknowledgement shown on a screen is not a consent record |

## 3. Availability failures

| ID | Requirement |
|---|---|
| R-O1 | Media must not continue past a consent deadline because the application is unavailable. Prefer a deadline enforced by the media service or provider itself; otherwise a stop that runs independently of the application, with a stated maximum outage before it acts |
| R-O2 | No provider token or room expiry is counted as ending connected media unless tested to do so |
| R-O3 | Every cause of ending uses one close path, which confirms closure at the provider and retries until confirmed |
| R-O4 | Room handles are not destroyed, including by data destruction, until closure and provider-side deletion are confirmed |
| R-O5 | Every session has a maximum duration enforced without a user action |

## 4. Tokens and revocation

| ID | Requirement |
|---|---|
| R-T1 | Tokens are short-lived, least-privilege, bound to one room and one identity, never stored, logged or replayed |
| R-T2 | Removal and permission narrowing invalidate tokens already issued, including provider-refreshed ones, and survive a media service restart |
| R-T3 | Signing and API credentials are vaulted, rotatable, separate per environment and alerted on unexpected use |
| R-T4 | Room and token properties are stated explicitly, with recording, transcription, administration and hidden presence denied; provider account defaults are never relied on |

## 5. Provider messages

| ID | Requirement |
|---|---|
| R-W1 | Messages are verified by the provider's documented scheme before parsing and fail closed; tested against real deliveries |
| R-W2 | Deduplicated by event identifier and bounded in age where the scheme carries a signed time |
| R-W3 | A message never admits, widens, creates or reopens; reconciliation corrects loss and may only remove, narrow or close |

## 6. Recording

| ID | Requirement |
|---|---|
| R-R1 | Off until consent type, storage, encryption, retention, legal hold, destruction and access audit exist |
| R-R2 | Requires consent from every participant the governing rule names, evaluated by participant location |
| R-R3 | Every participant sees the true recording state at join and on every change |
| R-R4 | A recording that cannot be confirmed stopped stays shown as recording and raises an alert; a recording exists in the application record before or atomically with its start |

## 7. Relay and media network (self-hosted)

| ID | Requirement |
|---|---|
| R-N1 | Relay credentials are short-lived and per participant; the relay reaches only the media service and denies private, loopback and link-local destinations; quotas apply |
| R-N2 | Administration, metrics and shared-store interfaces are not publicly reachable; transport to the store verifies certificates |
| R-N3 | Rooms are never created implicitly by joining |
| R-N4 | The media service can read media: its host, operators and logs are inside the protected-information boundary. End-to-end encryption is not designed; adopting it is a separate decision |

## 8. Agreements and operations

| ID | Requirement |
|---|---|
| R-A1 | A recorded, in-force agreement for every party that carries, hosts, relays, stores or processes media or session data, checked before media opens |
| R-A2 | Kill switch drilled; alerting for unconfirmed closure, unconfirmed recording stop and unreachable media service |
| R-A3 | Join notices carry no clinical content and no reusable join secret |

**Open, privacy officer and counsel:** agreement coverage and execution; consent scope (R-C2); consent of
non-patient participants; recording consent rules (R-R2); bereavement consent basis; retention of connection
metadata; any grace at a mid-session expiry.
