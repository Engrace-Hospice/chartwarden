# M31 — Provider-independent telehealth architecture (TH-102)

- **Status:** design proposal, not built. Extends [Module 31](../CHARTWARDEN_MODULE_31_PORTAL_TELEHEALTH_SPEC_v0_2.md);
  the decision to adopt it is [ADR-0118](../../adr/ADR-0118-provider-independent-telehealth-sessions.md) (**Proposed**).
- **Base:** `main` at `5d3155be001a007a9f115282a506ae2234d6a8d1`, 2026-12-26.
- **Scope:** contracts only. No code, route or migration changes come with this document.
- **Not here:** choosing between providers (a separate comparison), BAA execution, hosting and network sizing.

Each section separates **Verified** (vendor documentation on the date above, never tested against a vendor),
**Assumed**, **Proposed** and **Unresolved** (numbered `U-n`, collected in §19). Architecture and accepted ADRs
win on conflict.

## 1. Starting point

The design extends the Module 31 telehealth port.

## 2. Principles

**Proposed**

1. ChartWarden owns the session state. The provider carries media; its events are evidence to be checked.
2. Every attempt is pinned to one provider for its whole life. Nobody is moved mid-encounter.
3. Fail closed: unknown provider, state, event, role or capability means no media and no state change.
4. Closing is never gated. Anything that was opened can always be ended, removed or stopped.
5. Media facts are operational facts. They never create, complete or bill a clinical record (§17).
6. Provider credentials, room identifiers and provider vocabulary stay server-side (§4).
7. No patient, clinician or organisation identity goes to a provider: opaque per-attempt names only.

## 3. Domain model

**Proposed** (provider-neutral; names are the contract, table layout is decided at build time)

| Model | Meaning |
|---|---|
| `TelehealthSession` | The intent to meet by video for one care event: subject, assigned clinician, `serviceContext`, outcome |
| `SessionAttempt` | One room at one provider: `provider`, sealed room handle (holds the room name; empty until creation succeeds), state, times, `endCause`. At most one `creating` or `open` attempt per session |
| `Participant` | A person (or processor, §18) in one attempt: `role`, admission state, opaque `mediaIdentity` |
| `ProviderEvent` | Inbox row for one verified webhook: `(provider, eventId)`, kind, minimal payload |
| `RecordingAuthorization` | Why this attempt may be recorded, by whom, on which consents |
| `ProviderCapabilities` | What an adapter declares it can do (§15) |

`role` is `clinician`, `patient`, `representative`, `interpreter` or `processor`. Clinical roles and permissions
stay M3's; the role here only selects media permissions.

**Attempt state:** `creating → open → ending → ended`, plus `creating → ending` and `creating → failed` (never
usable). Every transition is conditional on the state it read. `ending` means ChartWarden has refused further
tokens and the provider has not yet confirmed closure; it does not block a new attempt.

**Session state** is separate from attempt state. An attempt ending does not end the session; only an explicit
session end, care-event cancellation or the visit window closing does, and each moves any `creating` or `open`
attempt to `ending`. Session state must allow a further attempt; any visit-level state is a derived summary.

**Vendor models** (room payloads, grants, event shapes, error codes) exist only inside an adapter and are mapped
at its edge. No domain type, database enum outside `provider`, event payload or API response carries one.

**Unresolved:** U-1 attempt as a new table or columns on the visit record (recommended: new table).

## 4. The provider port and the frontend boundary

**Proposed**

```ts
type ProviderId = "daily_co" | "livekit_self_hosted";

interface MediaProvider {
  readonly id: ProviderId;
  capabilities(): ProviderCapabilities;
  createRoom(i: { expiresAt: string; maxParticipants: number }): Promise<RoomHandle>; // name may be provider-assigned
  listRooms(): Promise<ReadonlyArray<{ room: RoomHandle; createdAt: string }>>; // all pages
  issueToken(i: { room: RoomHandle; mediaIdentity: string; permissions: MediaPermissions; ttlSeconds: number }): Promise<ConnectDescriptor>;
  updatePermissions(room: RoomHandle, mediaIdentity: string, permissions: MediaPermissions): Promise<void>;
  removeParticipant(room: RoomHandle, mediaIdentity: string): Promise<void>;
  closeRoom(room: RoomHandle): Promise<void>; // idempotent; already gone is success
  inspectRoom(room: RoomHandle): Promise<RoomSnapshot | "absent">;
  startRecording(room: RoomHandle): Promise<RecordingHandle>;
  stopRecording(room: RoomHandle, recording: RecordingHandle): Promise<void>;
  verifyWebhook(headers: Readonly<Record<string, string>>, rawBody: Uint8Array):
    { kind: "invalid" } | { kind: "ignored" } | { kind: "event"; event: ProviderEvent };
  health(): Promise<ProviderHealth>;
}

interface ConnectDescriptor {
  transport: "embedded_frame" | "client_sdk";
  url: string;
  token: string;
  expiresAt: string;
}
```

- No step depends on ChartWarden choosing or predicting a room name. Where a provider requires the caller to
  supply one, the adapter generates a random one and nothing else relies on it.
- A registry maps `ProviderId` to a bound adapter. Every operation on an attempt resolves the adapter from the
  attempt's stored `provider`, never from configuration. An unbound provider refuses with
  `TELEHEALTH_PROVIDER_UNAVAILABLE`.
- Configuration chooses the provider only when an attempt is created.
- The vendor authorization gate wraps every adapter call that opens or widens media (`createRoom`,
  `issueToken`, a widening `updatePermissions`, `startRecording`), per provider.
- **Frontend:** receives the attempt id, its own participant state and a `ConnectDescriptor`. No provider name,
  room id, API key, webhook secret or vendor error text. The URL and token are necessarily provider-specific;
  they are read by one client module per `transport` and nothing else, and are never persisted or logged.

An `embedded_frame` client must check the frame host before loading it.

**Assumed:** self-hosted LiveKit has no hosted room page, so it needs a client SDK and our own room UI.
**Unresolved:** U-2 the client SDK, room UI ownership, and the content-security and permissions policy changes
it needs.

## 5. Session creation and room initialisation

**Proposed**

- `createSession(careEventRef, serviceContext)`: authorized staff, or the first authorized clinician join.
  Idempotent per care event. No provider call.
- `openAttempt(sessionId, idempotencyKey)`: checks, in order, actor authorization, care event still live, consent,
  vendor gate, platform switch, provider health. Writes `creating` with the chosen provider
  **before** calling `createRoom`. Success stores the returned handle and moves to `open` in one conditional write,
  only if the row is still `creating` and the session has not ended; otherwise the new room is closed. Failure or
  timeout → `failed`.
- A room name never contains or derives from patient, clinician, organisation or care-event data.
- Every room refuses entry without a token and is created with a bounded expiry.
- **Crash between create and store:** the attempt has no handle, so no token can be issued for that room. It
  becomes `failed` after the creation timeout, and the orphan sweep (§10) closes the room.
- A second concurrent `openAttempt` loses on the one-live-attempt constraint and gets the winner.
- Self-hosted LiveKit must run with automatic room creation off, so a token cannot bring back a closed room.

**Verified:** LiveKit creates rooms on first join by default (`room.auto_create`, default true)
([config sample](https://github.com/livekit/livekit/blob/master/config-sample.yaml)). Daily.co's HIPAA mode
assigns random room names and rejects a caller-chosen one
([HIPAA guide](https://docs.daily.co/docs/guides/privacy-and-security/hipaa)). Daily.co documents a paginated
[room list](https://docs.daily.co/reference/rest-api/rooms/list-rooms) with each room's name and creation time.

**Unverified:** that the list is complete and shows a just-created room promptly, its behaviour in HIPAA mode and
for expired rooms, and the equivalent on self-hosted LiveKit. Each must be tested before an adapter is bound.

## 6. Participant token issuance

**Proposed**

- Issued only to an authenticated, **admitted** participant of an `open` attempt, after re-checking authorization,
  portal grant or caseload, consent, gate and switch at that moment.
- Each participant has one random `mediaIdentity` for the whole attempt; a reissued token carries the same one,
  so removal covers every token. No display name is sent.
- Before the token is returned, admission and attempt state are re-checked under a lock shared with removal and
  ending, so a token is never released after either has committed.
- Least privilege: publish audio and video, subscribe; no recording, room administration or hidden presence.
  Every permission is stated explicitly, including the denied ones.
- Short lifetime, `min(configured, capability maximum)`. A token response is never stored or replayed.

**Verified** ([LiveKit tokens and grants](https://docs.livekit.io/frontends/reference/tokens-grants/)): omitted
publish and subscribe grants default to allowed; expiry limits only the first connection; the server sends
connected clients refreshed tokens.

**Unresolved:** U-3 the token lifetime for self-hosted LiveKit (recommended: 10 minutes or less).

## 7. Admission

**Proposed**

- The lobby is ChartWarden state, not a provider feature: `requested → admitted | denied`, `admitted → removed`.
- No media token exists before admission, so a waiting person cannot see or hear the room.
- A clinician assigned to or covering the visit is admitted by authorization. Everyone else is admitted by that
  clinician, who sees who is waiting from ChartWarden's own identity records.
- Denied and removed are final for the attempt. A later request is refused `TELEHEALTH_NOT_ADMITTED`.

**Unresolved:** U-4 whether a consented patient is admitted automatically once the clinician is present
(recommended: no, one explicit action); U-5 interpreter and third-party invitation and identity proof.

## 8. Permission updates, removal, termination

**Proposed**

- `updatePermissions`: clinician or policy action, audited. Narrowing is applied to ChartWarden state first and
  is never gated; if the provider does not confirm it, report `TELEHEALTH_PERMISSION_UNCONFIRMED` and retry.
  A rejoin on an older token is narrowed again. Widening is gated and applied only after the provider confirms.
- `removeParticipant`: mark `removed` first (no more tokens), then call the provider. If the provider call fails,
  report `TELEHEALTH_REMOVAL_UNCONFIRMED` and retry; the UI never claims the person is gone.
- Losing any §6 authorization (portal grant revoked, relationship or assignment ended, consent) removes the
  participant. Reconciliation re-runs those checks for every admitted participant, so a missed trigger is caught.
- A join event for a removed or unknown `mediaIdentity` triggers removal again; a second one ends the attempt.
- `endAttempt`: `ending` first, then stop recording, `closeRoom`, `ended` on confirmation. Unconfirmed closure
  stays `ending` and is retried. Consent revocation, visit cancellation, switch-off and the watchdog all use this
  one path.

**Verified** ([LiveKit](https://docs.livekit.io/frontends/reference/tokens-grants/)): self-hosted deployments do
**not** revoke a token on removal or permission change. Removal is therefore complete only when combined with
short lifetimes, no further issuance and the re-removal rule; a residual rejoin window equal to the token
lifetime remains. Ending the room, with automatic creation off, is the hard stop.
**Assumed:** Daily.co can eject a participant and change permissions live; neither is verified here.

## 9. Webhook verification and handling

**Proposed**

- One route per provider, raw bytes, size-capped. Verify first; a failure is 401 and stores nothing.
- Verification follows the vendor's documented signing scheme, is tested against it and fails closed.
- Reject timestamps outside a short replay window. Deduplicate on `(provider, eventId)`.
- Map to a closed neutral set: `room_closed`, `participant_joined`, `participant_left`, `recording_started`,
  `recording_stopped`, `recording_failed`. Anything else is acknowledged and ignored.
- Correlate by sealed room handle to an attempt **of the same provider**. No match: record a count, change nothing.
- Apply through the state machine only; events never move a terminal attempt, admit anyone, or create a room.
- Delivery is a hint. Correctness comes from reconciliation (§10).

**Verified**

- [LiveKit](https://docs.livekit.io/home/server/webhooks/): an `Authorization` JWT carrying a SHA-256 of the body;
  each event has an `id` and `createdAt`; delivery is not guaranteed.
- [Daily.co](https://docs.daily.co/reference/rest-api/webhooks): webhooks are signed; by default a webhook is
  disabled after repeated delivery failures.

## 10. Room-state reconciliation

**Proposed:** a periodic job over `creating`, `open` and `ending` attempts (and recently `ended` or `failed`
ones), using `inspectRoom` on the attempt's own provider where a handle is stored. An **orphan sweep** also calls
`listRooms` and closes every room that matches no stored handle and is older than the creation timeout. It lists
rooms first, then reads every stored handle (every tenant, every state, and every other record that holds a room),
and closes nothing if any read or unseal fails or is incomplete. It requires a provider account used by one
deployment only, and a `createRoom` deadline shorter than that timeout.

| ChartWarden | Provider | Action |
|---|---|---|
| `creating` past a timeout | unknown (no handle) | `failed` |
| `ending`, no handle, past the timeout | unknown | `ended` |
| no matching handle | room past the timeout | `closeRoom` |
| `open` | absent | `ended`, cause `provider_lost` |
| `open` | participant not admitted, or no longer authorized | remove it |
| `ending` | present | retry `closeRoom` |
| `ending` | absent | confirm `ended` |
| `ended` or `failed` | present | `closeRoom` |
| `open` | permissions wider than recorded | narrow them |
| any | unreachable | change nothing; alert past a threshold |

Reconciliation only removes, narrows or closes. It never creates, admits, widens or moves anyone.
**Assumed:** both providers can report a room and its participants server-side.

## 11. Media connection status

**Proposed**

- Per participant: `connecting | connected | reconnecting | audio_only | disconnected | unknown`, with its source
  (`client` or `provider`) and time. A provider report outranks a client report; stale becomes `unknown`.
- A client can report only its own status. Status is display and support data: it grants nothing, ends nothing
  by itself and is never evidence of a clinical encounter.
- The session records "media connected" only from provider evidence that two roles were present together, and
  labels it as that.

**Unresolved:** U-6 retention period for connection telemetry.

## 12. Network recovery

**Proposed**

- A dropped participant reconnects to the **same attempt and provider**, using the provider's own reconnect while
  the credential holds, otherwise a new token after the §6 checks. Admission persists; removal persists.
- If nobody returns within a grace period, the attempt ends with cause `network`.
- Audio-only is offered after repeated failures and stays in the same attempt. Audio-only
  does not satisfy a two-way audio-video requirement; the clinician is told so.

**Unresolved:** U-7 grace period length (recommended: 2 minutes).

## 13. Recording authorization

**Proposed**

- Off by default. A recording needs a `RecordingAuthorization` for that attempt: tenant policy on, capability
  declared, consent from **every** participant for whom the jurisdiction rule requires it, a named clinician and
  a step-up. Missing or unreadable data denies.
- "Every participant" means everyone admitted or holding an unexpired token. Recording start, admission and token
  issuance take the same attempt lock; a start in flight counts as recording. While it does, nobody who lacks the
  required consent is admitted or given a token until the provider confirms the recording has stopped.
- Consent revocation, removal of the authorizer or switch-off stops it. A stop the provider does not confirm stays
  visibly "recording" and is retried.
- No authorization, no provider-side recording feature enabled on the room. No transcription by any provider.

The jurisdiction rule must be evaluated from the patient's residence and each participant's consent.

**Verified:** self-hosted LiveKit recording is a
[separate Egress service](https://docs.livekit.io/home/self-hosting/egress/) with its own capacity and object
storage.
**Unresolved:** U-8 whether recording ships at all for the first release (recommended: declare the capability off
for self-hosted LiveKit until storage, encryption, retention and destruction are designed).

## 14. Provider health and controlled fallback

**Proposed**

- `ProviderHealth`: `healthy | degraded | unavailable | unknown`, from a cheap authenticated probe plus the
  circuit breaker. Shared across processes before it drives any decision. `unknown` blocks new attempts only.
- **Fallback is a new attempt, never a migration:** a clinician ends the current attempt and explicitly starts
  another, possibly on a different configured provider. Every participant sees that the room changed, rejoins,
  is admitted again and has consent re-checked. Recording does not carry over.
- If the failed provider does not confirm closure, its attempt stays `ending` and is retried; the clinician is
  warned before a new one opens.
- No automatic cross-provider failover. A provider not authorized by the gate is never a fallback.
- Other fallbacks are clinical choices recorded by their owners: telephone, in person (M17), reschedule.

**Unresolved:** U-9 who may choose the other provider, and whether tenants may disable fallback.

## 15. Capability declarations

**Proposed:** static per adapter, plus deployment overrides that can only turn things off. The server checks them;
the UI hides what is absent. An undeclared capability is `false`.

| Capability | Meaning |
|---|---|
| `audio`, `video`, `screenShare` | publishable tracks |
| `livePermissionUpdate`, `participantRemoval`, `tokenRevocation` | §8 |
| `roomInspection`, `webhooks` | §9, §10 |
| `recording` | §13 |
| `processorParticipant` | §18 |
| `maxTokenTtlSeconds`, `maxParticipants`, `transport` | limits and connect style |

A required capability that is missing refuses the operation with `TELEHEALTH_CAPABILITY_UNSUPPORTED`; it is never
emulated silently. For self-hosted LiveKit, `tokenRevocation` is `false`.

## 16. Error contract

**Proposed:** typed `ChartWardenError` codes in the standard envelope. No vendor text.

| Code | HTTP | Retry | Client does |
|---|---|---|---|
| `TELEHEALTH_PROVIDER_UNAVAILABLE` | 503 | yes | offer retry or another channel |
| `TELEHEALTH_VENDOR_NOT_AUTHORIZED` | 503 | no | say video is not enabled |
| `TELEHEALTH_ATTEMPT_NOT_OPEN` | 409 | no | refetch the session |
| `TELEHEALTH_NOT_ADMITTED` | 403 | no | stay in the lobby or leave |
| `TELEHEALTH_CONSENT_REQUIRED` | 403 | no | show the consent step |
| `TELEHEALTH_RECORDING_CONSENT_ABSENT` | 403 | no | keep recording off |
| `TELEHEALTH_REMOVAL_UNCONFIRMED` | 503 | yes | warn that the person may still be connected |
| `TELEHEALTH_PERMISSION_UNCONFIRMED` | 503 | yes | warn that the old permission may still apply |
| `TELEHEALTH_CLOSE_UNCONFIRMED` | 503 | yes | warn that the room may still be open |
| `TELEHEALTH_CAPABILITY_UNSUPPORTED` | 422 | no | hide the action |

Not found and not yours both stay 404. A provider failure never blocks charting.
## 17. Clinical separation and non-hospice use

**Proposed**

- Face-to-face completion must stay an M6 attestation with its own facts (performer, two-way audio-video, patient
  presence, exclusions). G0679 derivation must never read video records.
- A connected room, a duration or a `media connected` flag never shows that a qualifying encounter happened and
  never pre-fills that attestation.
- A face-to-face done on any outside platform stays fully recordable with no `TelehealthSession`.
- The transport layer imports nothing from certification (M6) or billing (M23).
- `serviceContext` is `hospice` or `palliative`. It selects eligibility and consent policy; a palliative session
  needs no election, certification period, face-to-face or G0679 logic, and can never satisfy one.

**Unresolved:** U-10 which care-event record a palliative session points to.

## 18. Reserved: authorized audio processor (future AI Scribe)

Nothing is built or enabled. **Proposed** boundary only:

- A `processor` participant: separate authorization record, consent from every participant, visible to everyone in
  the room, subscribe-only audio, no publish, no data send, no recording grant, removable at any time.
- `processorParticipant` defaults to `false`; turning it on needs its own ADR under the
  [AI governance contract](../../architecture/CHARTWARDEN_AI_GOVERNANCE_v0.2.md) and an agreement covering every
  party that receives audio.
- It takes no action: no chart write, no signature, no admission, no session control. Output is a draft for a
  clinician.
- A late joiner without consent means the processor leaves first.

**Unresolved:** U-11 whether a processor's output counts as a recording for consent purposes.

## 19. Unresolved decisions

| # | Decision | Recommendation |
|---|---|---|
| U-1 | Attempt storage | new table |
| U-2 | Client SDK, room UI, browser policy | decide with the provider comparison |
| U-3 | LiveKit token lifetime | 10 minutes or less |
| U-4 | Automatic patient admission | no |
| U-5 | Interpreter and third-party joining | design separately before allowing |
| U-6 | Telemetry retention | set with the retention owner (M4) |
| U-7 | Reconnect grace period | 2 minutes |
| U-8 | Recording in first release | off for self-hosted LiveKit |
| U-9 | Who chooses fallback provider | assigned clinician; tenant may disable |
| U-10 | Palliative care-event record | an M17 visit carrying that context |
| U-11 | Processor output versus recording consent | legal review |

## 20. Build order (each step ships alone)

1. Adapter registry keyed by stored provider; webhook verification per §9.
2. Attempt model, `ending` state, one close path used by every ender; reconciliation.
3. Participants, admission, removal; consent revocation ends attempts.
4. Self-hosted LiveKit adapter and client module, synthetic data only, behind the vendor authorization gate.
5. Explicit fallback. Recording and processor only after their own decisions.

Each adapter passes one shared conformance suite (provider-assigned room names, crash between create and store, idempotent close, denied permissions, forged and replayed
webhooks, removal, unreachable provider) before it can be bound.
