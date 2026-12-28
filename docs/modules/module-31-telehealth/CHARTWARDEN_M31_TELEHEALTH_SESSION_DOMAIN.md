# M31 — Telehealth session domain (TH-104)

- **Status:** design proposal, not built. Adopted only if
  [ADR-0119](../../adr/ADR-0119-telehealth-session-domain.md) (**Proposed**) is accepted.
- **Builds on:** [provider-independent telehealth architecture](./CHARTWARDEN_M31_TELEHEALTH_PROVIDER_ARCHITECTURE.md)
  ([ADR-0118](../../adr/ADR-0118-provider-independent-telehealth-sessions.md), Proposed). Where §10 below says so,
  this document corrects it.
- **Scope:** model, state machines, schema, RLS, events, API. No code, route or migration. Migration numbers are
  **TBD**.
- Native video, face-to-face automation, G0679 submission, patient media and AI Scribe stay off.

## 1. Invariants

1. ChartWarden rows are the truth for session, attempt, admission and consent basis. Provider state is evidence.
2. An attempt is pinned to one provider for life.
3. No media token without an admitted participant, an open attempt and a consent basis that is live **at that
   instant**.
4. Closing is never gated. Unknown state, kind, policy or provider opens nothing.
5. A connected room, a duration or a session outcome never proves a qualifying encounter. No certification or
   billing code reads these tables or events.
6. No name, contact detail or clinical text in any table, event or provider call described here.

## 2. Domain model

| Entity | Meaning | Lifetime |
|---|---|---|
| Session | The intent to meet by video for one care event | until closed |
| Attempt | One room at one provider | one room |
| Participant | One person in one attempt, with an admission state and an opaque media identity | the attempt |
| Consent basis | The consent the attempt currently relies on, and until when | on the attempt (§4) |
| Recording authorization | Why this attempt may be recorded, and until when | the recording |
| Provider event | Inbox row for one verified webhook | retention (M4) |

A session carries:

- `workflow_kind`: `f2f_recert`, `symptom_assessment`, `after_hours_triage`, `physician_consult`,
  `family_conference`, `virtual_idg`, `spiritual_social_work`, `bereavement`. Per-workflow roles, consent policy
  and artifacts are the TH-105 contracts. A kind with no bound policy is refused.
- `service_context`: `hospice` or `palliative`. A palliative session needs no election, certification period or
  face-to-face record and can never satisfy one.
- `care_event_kind` and `care_event_id`: a logical reference to the owner's record (an M17 visit, an IDG meeting,
  a triage contact, a consult request). One open session per care event.
- `subject_patient_id`: required, except for `virtual_idg`, which covers many patients and keeps them in the
  meeting record, not here.

## 3. State machines

Every transition is a conditional update on the state it read, on the database clock.

### 3.1 Session

```
scheduled ──first attempt opens──▶ active ──▶ closed
    └────────────────────────────────────────▶ closed
```

`close_reason`: `completed`, `cancelled`, `window_elapsed`, `abandoned`. `closed` is terminal and moves any
`creating` or `open` attempt to `ending`. An attempt ending, for any cause, does not close the session.
`completed` is a clinician's statement that the meeting is over, nothing more (§1, item 5).

### 3.2 Attempt

```
creating ──▶ open ──▶ ending ──▶ ended
    ├──────────────────▲
    └──▶ failed
```

At most one `creating` or `open` attempt per session. `ending`: no token, no admission, provider closure not yet
confirmed. `ended` only on provider confirmation.

`end_cause` (set once, on entering `ending` or `failed`): `ended_by_user`, `consent_expired`, `consent_revoked`,
`consent_terminated`, `care_event_cancelled`, `window_elapsed`, `switch_off`, `network`, `provider_lost`,
`provider_error`, `replaced_by_fallback`, `unauthorized_rejoin`.

### 3.3 Participant

```
requested ──▶ admitted ──▶ removed
    └──▶ denied
```

`denied` and `removed` are final for the attempt. Entering `ending` denies every `requested` participant.
Connection status (`connecting`, `connected`, `reconnecting`, `audio_only`, `disconnected`, `unknown`) is a
separate display field: it grants nothing.

## 4. Consent basis

### 4.1 State

The attempt holds its basis: `consent_record_id`, `consent_valid_until` (null when the record has no end),
`consent_checked_at`, `consent_lapsed_at`, `consent_lapse_reason`.

```
not_required            (policy says so: see §11)
live ──recheck: still allowed──▶ live      (record and end instant may change)
  ├──end instant reached, nothing else covers──▶ lapsed(expired)
  ├──revoked, nothing else covers─────────────▶ lapsed(revoked)
  └──any other denial (superseded, death)─────▶ lapsed(terminated)
```

`lapsed` is terminal for the attempt. Consent is required whenever the session has a subject patient or any
participant who is not workforce. It is read from M39's `ConsentEvaluator`, which applies the record's end
instant at read time and returns the governing record's `expiresAt`. M31 keeps no consent copy beyond the
reference and that instant.

### 4.2 One function, many triggers

`recheckConsent(attempt)` is the only way the basis changes:

1. Lock the attempt row. Stop if it is `ending`, `ended` or `failed`.
2. Ask the evaluator now.
3. Allowed: store record id, end instant and check time. A renewal signed during the visit moves the deadline.
4. Denied: in one transaction set the lapse fields and move the attempt to `ending` with the matching cause.
   `consent_lapsed_at` is the record's end instant (expiry) or the revocation instant, not the time noticed.
5. Evaluator unreadable: if `consent_valid_until` has passed, end as `consent_expired`; otherwise change nothing,
   retry and alert. Opening and widening are refused while unreadable.

| Trigger | Role |
|---|---|
| Sweep, every minute, over every `open` and `creating` attempt | the time-based transition; needs no event and no user |
| Token issue, admission, widening, recording start, participant status report, session read | checks `now < consent_valid_until` in the database and rechecks when not |
| `m39.consent.revoked`, `m39.consent.expired` | prompt hints |
| Process start | one sweep pass before serving tokens |

Ending on time must not depend on the expiry event: an event is a hint and can be late or lost.
The sweep rechecks every live attempt, not only those past their deadline, so a change with no new end instant
(a death, a narrower record, a lost event) is caught too. It reads the database first and calls a provider only
to close, so a provider outage cannot stop the transition. A delayed job at the exact instant is deliberately not
designed; add one if a one-minute bound is not acceptable.

### 4.3 Deadline on everything issued

- Token lifetime: `min(configured, capability maximum, consent_valid_until - now)`.
- Room expiry at creation: no later than the visit window. It cannot be relied on to end media at the consent
  instant: a provider token or room expiry may limit only new connections.
- The connect response and every status response carry `consentValidUntil`. The client shows the time left and
  disconnects at it. This is convenience, never the control.

### 4.4 What ends the visit and the recording

After the lapse commits, the one close path runs: stop recording; close the room; if closing fails, remove each
participant with a token revocation cutoff (§10); retry until the provider confirms. An unconfirmed recording
stop or closure stays visible as unconfirmed and raises an alert. The session stays open: a new signature
followed by a new attempt is allowed. Charting is never blocked.

### 4.5 What is audited

- The audit trigger writes the attempt and participant changes, under correlation id
  `telehealth-consent-lapsed`, with a system actor.
- `m31.telehealth.attempt_ending` (cause, consent record id, lapse instant) in the same transaction;
  `m31.telehealth.attempt_ended` (confirmation instant) when the provider confirms.
- Recording stop: confirmed or not.
- The lag from lapse to confirmed closure is derived from the two instants and alerted above a threshold.

### 4.6 Scheduler late or down

| Condition | Behaviour |
|---|---|
| Sweep late | Request checks still refuse tokens, admission and widening from the instant. A connected client's status report (every 30 s) triggers the recheck |
| Workers down, API up | Same: status reports and requests end the attempt. A client that reports nothing keeps media until the sweep returns |
| Whole ChartWarden down, media service up | Nothing new can be issued, but connected media continues and the media server may keep refreshing tokens. ChartWarden cannot end it. On recovery the start-up pass closes it and records the true lapse instant and the lag |
| Provider unreachable | Attempt stays `ending`, retried, alerted. No token is issued |

The third row is a residual risk, not a control. Before activation, an alert from outside the application and a
runbook step must stop the media service when ChartWarden is down beyond an agreed time.

### 4.7 Recording consent

A recording authorization has its own `valid_until`: the earliest end among the consents it needs. The same
sweep and request checks apply. Its lapse stops the recording only; the visit continues while the visit's own
basis is live.

### 4.8 Acceptance tests (synthetic data)

1. Expiry during an open attempt, no event and no user action: `ending` within one pass, `ended` only after
   provider confirmation, audit and both events present.
2. A renewal before the instant keeps the attempt open with the later deadline.
3. Token request at or after the instant is refused with the sweep stopped.
4. Status report after the instant ends the attempt with the sweep stopped.
5. Provider close fails: stays `ending`, retried, alerted.
6. Evaluator fails after the deadline: ends. Before it: unchanged.
7. Recording consent expires first: recording stops, visit continues.

## 5. Schema (proposed; migrations TBD, all `expand`)

New tables, all M31-owned. `telehealth_visit` is not reshaped: it requires an M17 visit, a patient, a vendor and
a stored room on one row, which the session model does not. Native video is off, so no backfill is expected
(confirm at build); it stays until the cutover and is retired by a later `contract` migration.

Every table: `id`, `organization_id` (not null), `provider_entity_id` (not null), `location_id`, `created_at`,
`updated_at`.

| Table | Columns beyond the common set | Constraints and indexes |
|---|---|---|
| `telehealth_session` | `workflow_kind`, `service_context`, `care_event_kind`, `care_event_id`, `subject_patient_id`, `assigned_membership_id`, `state`, `close_reason`, `window_ends_at`, `version` | unique `(organization_id, care_event_kind, care_event_id)` where not closed; `closed` requires `close_reason`; patient required unless `virtual_idg` |
| `telehealth_attempt` | `session_id`, `provider`, `room_cipher` (sealed handle, null until created), `room_lookup_hmac`, `state`, `end_cause`, consent fields (§4.1), `opened_at`, `ending_at`, `ended_at`, `version` | one `creating`/`open` per session (partial unique); unique `(provider, room_lookup_hmac)`; `ending`/`ended`/`failed` require `end_cause`; partial index on live states |
| `telehealth_participant` | `attempt_id`, `role`, `person_kind`, `person_ref`, `media_identity` (random), `admission_state`, `decided_by_membership_id`, `decided_at`, `media_status`, `media_status_source`, `media_status_at`, `publish_audio`, `publish_video`, `publish_screen` | unique `(attempt_id, media_identity)` and `(attempt_id, person_kind, person_ref)` |
| `telehealth_provider_event` | `attempt_id`, `provider`, `provider_event_id`, `kind`, `occurred_at`, `applied` | unique `(provider, provider_event_id)`; no raw body |
| `telehealth_recording_authorization` (not in the first migration: recording is off) | `attempt_id`, `authorized_by_membership_id`, `consent_record_ids`, `valid_until`, `started_at`, `stopped_at`, `stop_confirmed`, `recording_cipher` | |

- `provider` is the only vendor value in the schema. State columns use enums mirrored in `packages/db` and
  `packages/types`.
- Child rows reference their parent by `(id, organization_id)`, so a row cannot point across tenants. Every
  foreign key is indexed. Logical references (patient, membership, care event, consent) are app-validated.
- `organization_id`, `provider_entity_id` and `location_id` come from the care event, never from the request.
- `room_cipher` and `recording_cipher` use `sealEnvelope` with the table, column and organization as context.
  `room_lookup_hmac` is a keyed hash for webhook correlation and the orphan sweep.

### 5.1 Tenancy, audit, retention

- Each table: RLS **enabled and FORCEd**, one policy `FOR ALL TO chartwarden_app` with
  `USING` and `WITH CHECK (organization_id = current_setting('app.org_id', true)::uuid)`. Grants: select, insert,
  update; no delete.
- A webhook has no tenant context. One `SECURITY DEFINER` function with a fixed `search_path`, executable only by
  the application role, maps `(provider, room_lookup_hmac)` to `(organization_id, attempt_id)` and returns
  nothing else; the handler then sets `app.org_id`. An unknown room changes nothing.
- PHI audit trigger on every table, with sealed columns and `room_lookup_hmac` denylisted. Read audit on the
  session routes with a `resourceIdParam`.
- The M31 eraser and retention classes cover the new tables, honouring legal holds. Telemetry retention is open
  (architecture U-6).
- Manifest: add the tables to M31 `ownedTables` in both mirrors. No new module edge: M17 and M16 are reached by
  existing seams and events.

## 6. Outbox events

Published through the catalog-validating publisher in the transaction that changes the row. Payloads are ids,
codes and instants only. All are record-only (no declared consumer) until a consumer's spec asks.

| Event | Payload beyond `sessionId` |
|---|---|
| `m31.telehealth.session_created` | `workflowKind`, `serviceContext` |
| `m31.telehealth.session_closed` | `closeReason` |
| `m31.telehealth.attempt_opened` | `attemptId`, `provider` |
| `m31.telehealth.attempt_failed` | `attemptId`, `cause` |
| `m31.telehealth.attempt_ending` | `attemptId`, `cause`, `consentRecordId?`, `consentLapsedAt?` |
| `m31.telehealth.attempt_ended` | `attemptId`, `cause`, `endedAt` |
| `m31.telehealth.participant_admitted` | `attemptId`, `participantId`, `role` |
| `m31.telehealth.participant_removed` | `attemptId`, `participantId`, `cause` |

The existing `visit_started`, `visit_ended`, `room_created` and `recording_*` events keep their names and
payloads while `telehealth_visit` is in use. Connection status is not an event.

Consumed: `m39.consent.revoked`, `m39.consent.expired`, M17 cancel, M17 reschedule and M8 signing. Each must be
declared for M31 in the catalog, bound and wired at the composition root.
Cancelling the care event closes the session; a reschedule moves `window_ends_at` and ends a live attempt.

## 7. API (proposed; nothing mounted)

Standard error envelope. State-changing routes take `Idempotency-Key`; token responses are never stored or
replayed. Not found and not yours are both 404. Staff routes need the listed `telehealth.*` permission (all
existing), the caseload scope and, where media opens, the consent check. Portal routes need the grant, the
session's own patient and the consent check.

| Method and path (`/api/v1`) | Body → result | Permission |
|---|---|---|
| `POST telehealth/sessions` | `{workflowKind, serviceContext, careEventKind, careEventId}` → session (idempotent per care event) | `join_clinician` |
| `GET telehealth/sessions/:sessionId` | → session, current attempt, participants | `read` |
| `POST telehealth/sessions/:sessionId/close` | `{reason}` → session | `end_visit` |
| `POST telehealth/sessions/:sessionId/attempts` | `{provider?}` (fallback only) → attempt | `join_clinician` |
| `POST telehealth/attempts/:attemptId/end` | → 200, or 503 `TELEHEALTH_CLOSE_UNCONFIRMED` (already `ending`) | `end_visit` |
| `POST telehealth/attempts/:attemptId/participants` | `{role, personRef}` → participant | `join_clinician` |
| `POST telehealth/participants/:participantId/admit`, `/deny`, `/remove` | → participant | `join_clinician` |
| `PUT telehealth/participants/:participantId/permissions` | `{audio, video, screen}` → participant | `join_clinician` |
| `POST telehealth/participants/:participantId/token` | → `{transport, url, token, expiresAt, consentValidUntil}` | own participant |
| `PUT telehealth/participants/:participantId/status` | `{mediaStatus}` → `{attemptState, endCause?, consentValidUntil}` | own participant |
| `POST telehealth/attempts/:attemptId/recording`, `DELETE` same | → 422 `TELEHEALTH_CAPABILITY_UNSUPPORTED` while off; step-up | `record_start`, `record_stop` |
| `GET portal/telehealth/sessions/:sessionId` | → the caller's view only | `join_patient_or_caregiver` |
| `POST portal/telehealth/attempts/:attemptId/participants` | → own participant, `requested` | `join_patient_or_caregiver` |
| `POST portal/telehealth/participants/:participantId/token`, `/leave`; `PUT …/status` | as staff, own only | `join_patient_or_caregiver` |
| `POST telehealth/webhooks/<provider>` | raw bytes, one literal route per provider; 401 unverified | signature |

After a lapse, token and admission requests return `TELEHEALTH_CONSENT_REQUIRED` (403) and other attempt actions
`TELEHEALTH_ATTEMPT_NOT_OPEN` (409). Error codes are those of the architecture document §16. The existing
`/telehealth/visits/:visitId/*` routes stay as they are until the cutover.

## 8. Build order

1. Tables, RLS live proof as the NOBYPASSRLS role, state machines.
2. Attempts, one close path, `recheckConsent`, sweep, reconciliation.
3. Participants, admission, tokens, status reports.
4. Cutover of staff and portal clients; retire `telehealth_visit`.

## 9. Not covered

Per-workflow policy (TH-105), palliative compatibility
([ADR-0120](../../adr/ADR-0120-telehealth-palliative-compatibility.md), Proposed), threat model, UX.

## 10. Corrections ADR-0118 and the architecture document need

| Where | Says | Should say |
|---|---|---|
| ADR-0118 Consequences; architecture §8, §15 | Self-hosted LiveKit does not revoke tokens; `tokenRevocation` is `false` | LiveKit server 1.14 added a revocation list, **off by default** (`token_revocation.enabled`). Require it and set `tokenRevocation` true |
| §8 removal and narrowing | Residual rejoin window equals the issued token lifetime | With revocation off, the server's own refreshed token outlives a short issued lifetime, so the window is longer. With it on, send an explicit `revokeTokenTs` (vendor: within 60 s of server time) on removal and narrowing; the default cutoff keeps a one-minute leeway. Keep re-removal as a second layer |
| §6, U-3 | Short lifetime bounds removal | It bounds only the first connection. Set the revocation `ttl` (default 11m10s) above the longest token, including refreshed ones |
| §5, §10 | No statement on the shared store | Require Redis/Valkey even for one node: without it a restart loses rooms, and revocations are forgotten |
| §5 | Bounded room expiry | Do not treat it as ending connected media (§4.3) |
| §8 `closeRoom` | Idempotent | Unchanged; the adapter must map the provider's not-found error to success |
| §14 | Health blocks new attempts | It must also block token issue: a token can be signed locally while the server is down |
| §9, §10 | Webhooks are hints | Unchanged and confirmed: events are lost after a short receiver outage |

Basis: the vendor's
[config sample at v1.14.1](https://github.com/livekit/livekit/blob/v1.14.1/config-sample.yaml) and
[revocation change](https://github.com/livekit/livekit/pull/4344), and a local single-machine test with synthetic
media. The vendor's documentation site was not reachable, and a search excerpt of it still says self-hosted
tokens are not revoked and marks `revokeTokenTs` as cloud only. The adapter conformance suite must prove
revocation against the deployed version and configuration before binding.

## 11. Open decisions

Owner:

- O-1 Accept ADR-0119 (and ADR-0118).
- O-2 New tables rather than reshaping `telehealth_visit` (recommended).
- O-3 A one-minute bound on ending after expiry (recommended), or add a delayed job.
- O-4 Require LiveKit 1.14 or later with revocation on, and Redis/Valkey (recommended).
- O-5 How long ChartWarden may be down before the media service is stopped, and by whom.
- O-6 Default window for an on-demand session (suggested 24 hours).

Counsel or MAC, **open, not assumed here**:

- Whether any grace applies when consent expires mid-visit (the design applies none).
- Consent needed from non-patient participants, and for a staff-only IDG (`not_required` only if confirmed).
- The consent basis for bereavement sessions, where the patient's own consent has ended.
- Per-participant recording consent: needs an M39 consent type before recording is designed.
