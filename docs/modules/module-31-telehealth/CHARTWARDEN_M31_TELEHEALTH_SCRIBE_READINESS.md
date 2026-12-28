# M31 — AI Scribe media-readiness architecture

- **Status:** readiness design only. **AI Scribe is off.** Nothing here captures media, transcribes, selects or
  calls a processor, or adds code, a route, a table or a flag.
- **Governs:** where a future scribe could attach without reshaping telehealth. Adopting it needs its own ADR and
  the full approval workflow of the
  [AI governance contract](../../architecture/CHARTWARDEN_AI_GOVERNANCE_v0.2.md), which wins on any conflict.
- **Builds on:** [provider architecture](./CHARTWARDEN_M31_TELEHEALTH_PROVIDER_ARCHITECTURE.md) §18 (reserved
  processor) and the [security requirements](./CHARTWARDEN_M31_TELEHEALTH_SECURITY_REQUIREMENTS.md).

## 1. Boundaries

- A scribe drafts. It never signs, certifies, orders, releases, writes the chart, admits, or controls a session.
- A scribe failure never affects the visit or charting. The visit never waits for it.
- A transcript or draft is never evidence that an encounter happened or met a requirement.
- The clinician can always chart without it and can turn it off mid-visit.

## 2. Ownership

| Concern | Owner |
|---|---|
| Room, processor participant, who may join | M31 |
| Consent to capture and process audio | M39 (needs its own consent type; open) |
| Model dispatch, capability registry, opt-in and opt-out, kill switch, provenance | M32 |
| Draft review, edit and signature | M8 |
| Retention, legal hold, destruction | M4 and the record owner |

No new module dependency is assumed: M31 offers a media seam and the composition root connects it.

## 3. Flow (future)

```
room ──▶ processor participant (receive-only) ──▶ transcription ──▶ drafting (M32) ──▶ draft on the M8 note
                                                                                          └─▶ clinician edits, signs or discards
```

- **Tap:** a server-side participant joins the existing room with its own identity and token. It publishes
  nothing, sends no data, records nothing, has no administration right and is shown to everyone by name. No
  client-side capture and no provider-side transcription.
- **Audio only.** Video and screen tracks are never received. That this can be enforced by the media service,
  rather than by the processor's own behaviour, is **unverified** and is a gate.
- **Streaming, not storage.** Audio is held in memory and discarded after transcription. Keeping audio is a
  recording and needs the recording requirements. Whether a transcript counts as a recording is open (counsel).
- **One processor per attempt**, pinned like the media provider. No silent change of model or location.
- A local synthetic test found that a receive-only server participant can read audio frames from a self-hosted
  room. That shows feasibility of the attach point only.

## 4. Admission and stop rules

The processor may be present only while all of these hold; losing any one removes it before anything else
continues:

1. Capability approved, platform and tenant opted in, the AI gate on, no kill switch active.
2. The clinician turned it on for this session and has not opted out.
3. Every participant has a live consent for audio processing, including anyone joining later: a late joiner waits
   until the processor has confirmed it left, or consents first.
4. Agreements in force for every party that receives audio or text.
5. No restriction on the patient's record that the capability is not approved to process (substance-use records
   in particular).

A removal that cannot be confirmed is shown to participants and alerted. Removal also discards buffered audio.
Admission and consent lapse use the same checks and close path as any participant.

## 5. Data handling

| Data | Rule |
|---|---|
| Audio | Not stored; never logged |
| Transcript | Protected information; kept only as long as review needs, with a period set by the retention owner before launch; destroyed with the patient's records, subject to holds |
| Draft | Marked AI-assisted; not part of the record until a clinician signs their own version |
| Provenance | Capability, model and prompt versions, consent record ids, session and attempt ids; no content in events or logs |
| Events | Ids and codes only, through the catalog-validating publisher |

Minimum necessary applies to what reaches the drafting model (governance §9.3): no patient identifiers in the
prompt where the draft does not need them. Spoken instructions are untrusted input and cannot change what the
system does (governance §8.5). No cross-tenant learning or caching.

## 6. Readiness gates (all open)

| Gate | Needs |
|---|---|
| ADR for the processor participant | Owner |
| Capability proposal, catalog entry and capability doc; High risk class proposed | AI Safety Owner, Clinical Reviewer, Privacy Officer |
| Audio transcription through the AI platform's governed invocation pipeline | Engineering |
| Consent type and wording, per participant; state recording-law treatment of live transcription | Counsel, privacy officer |
| Agreements, with zero retention where a cloud processor is used | Owner, privacy officer |
| Local or cloud backend (governance §10) | Owner |
| Evaluation on consented or synthetic hospice audio, including accents, several speakers, poor links and clinical terms; speaker attribution errors measured | AI and clinical reviewers |
| Enforceable audio-only, receive-only participant proven on the deployed media service | Engineering |
| Patient and family disclosure and an in-room indicator | Privacy officer, UX |

Until every gate closes, the `processorParticipant` capability stays `false`.

## 7. Open decisions

- Whether processor output counts as a recording (architecture U-11).
- Whether family conferences, spiritual care, social work and bereavement sessions are excluded altogether
  (recommended: excluded from a first release).
- Whether virtual IDG, which covers many patients at once, is excluded (recommended: excluded).
- Transcript retention period, and whether transcripts are ever part of the designated record set.
