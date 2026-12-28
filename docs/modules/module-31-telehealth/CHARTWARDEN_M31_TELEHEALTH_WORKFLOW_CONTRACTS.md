# M31 — Telehealth workflow contracts (TH-105)

- **Status:** design proposal, not built. Depends on
  [ADR-0118](../../adr/ADR-0118-provider-independent-telehealth-sessions.md) and
  [ADR-0119](../../adr/ADR-0119-telehealth-session-domain.md) (both **Proposed**).
- **Builds on:** the [provider architecture](./CHARTWARDEN_M31_TELEHEALTH_PROVIDER_ARCHITECTURE.md) and the
  [session domain](./CHARTWARDEN_M31_TELEHEALTH_SESSION_DOMAIN.md). Attempt states, admission, consent
  rechecks, events and routes are defined there and not repeated.
- **Count:** face-to-face recertification plus **seven** support workflows, eight contracts in all.
- **Scope:** contracts only. No code, route or migration. Native video, face-to-face automation, G0679
  submission, patient media and AI Scribe stay off.
- **"Open"** marks a rule that belongs to a clinical or discipline lead, billing lead, MAC or counsel, or an
  engineering decision not yet taken. Nothing marked open has a default that permits anything.

## 1. Summary

| # | Workflow | `workflow_kind` | Care event owner | Documentation (existing) | Billing effect |
|---|---|---|---|---|---|
| 1 | Face-to-face recertification | `f2f_recert` | M17 visit; M6 face-to-face record | M8 `face_to_face` note; M6 attestation | Existing M6 → M23 rule; none from the session |
| 2 | Remote symptom assessment | `symptom_assessment` | M17 visit | M8 note; M9 scales | None |
| 3 | After-hours nursing triage | `after_hours_triage` | M19 triage call | M19 call; linked M8 note | None |
| 4 | Physician consultation | `physician_consult` | **Open** (no consult record exists) | **Open** | None |
| 5 | Family or caregiver conference | `family_conference` | M17 visit (recommended) | M8 note of the leading discipline | None |
| 6 | Virtual IDG | `virtual_idg` | M14 meeting | M14 packet, notes, decisions, minutes | None |
| 7 | Spiritual care and social work | `spiritual_social_work` | M17 visit | M8 chaplain or MSW note; M15 plan | None; video social work **open** |
| 8 | Bereavement contact | `bereavement` | M16 outreach | M16 contact log | None |

## 2. Rules every contract inherits

**Proof.** A created, joined, connected, long or `completed` session is never evidence that a clinical,
regulatory or billing requirement was met. It never creates, completes, pre-fills or signs a clinical record,
marks attendance, satisfies a visit frequency or a response time, or changes a claim.

**Documentation is embedded, not rebuilt.** The video screen hosts the owner module's existing documentation
screen, scoped to the care event. M31 stores no clinical text. The clinician states and confirms the delivery
mode on the M8 note (`in_person`, `telephonic`, `video`) from what actually happened; a session never sets it.
Charting works with no session, a failed session or a closed one.

**Consent.** M39 `telehealth_consent` for the subject patient, live at each open, admission and token
(session domain §4). No subject patient match, no record or unreadable evaluator: no media. A verbal "yes" on
the call is not a consent record. Whether each care event needs its own consent, including care events that are
not encounters, is **open** (counsel). Until decided, no workflow may rely on a consent given for a different
care event.

**Recording, transcription, AI.** Off in every workflow.

**Modalities.** Two-way audio and video. Audio-only inside an attempt is degraded mode and is shown as such.
Screen sharing is off unless a contract turns it on.

**Care-event seam.** One port, declared by M31 and implemented per care-event kind at the composition root, so
M31 gains no manifest edge:

```ts
interface TelehealthCareEventPort {
  resolve(organizationId: string, careEventId: string): Promise<{
    openable: boolean;               // the owner says this event can still be met about
    subjectPatientId: string | null; // null only for an IDG meeting
    providerEntityId: string;
    locationId: string | null;
    staffMembershipIds: readonly string[]; // assigned or covering, per the owner
    windowEndsAt: string;
  } | null>;
}
```

`careEventKind` is `m17_visit`, `m19_triage_call`, `m14_idg_meeting` or `m16_bereavement_outreach`. The port is
asked at session create, attempt open, admission, token issue and in the minute sweep. Not found, not openable
or an unbound kind: refuse, and end a live attempt as `care_event_cancelled`. This pull check means no new
event consumer is needed; the existing M17 cancel and reschedule bindings stay.

**Who may act.** The `telehealth.*` permission, and membership in `staffMembershipIds`. Caseload alone does not
fit on-call, IDG or consult work. Which roles receive each permission is confirmed per workflow.

**Events.** Only the `m31.telehealth.*` events of the session domain §6, record-only. Owner modules consume
none. Their own events (for example `m8.encounter.signed`, `m19.triage_call.documented`,
`m14.meeting.adjourned`) stay driven by their own actions.

**API.** The routes of the session domain §7. Each contract gives only the `careEventKind`. No workflow adds a
route.

**Common failure and fallback.** Retry on the same attempt; then an explicit new attempt; then another channel
chosen by the clinician (telephone, in person, reschedule) and recorded in the owner module. Failures use the
architecture document's error codes. A failed connection is never recorded as a contact that happened.
Emergencies follow the existing clinical and on-call procedure, not the video screen.

**Palliative.** `service_context = palliative` needs no election, certification period or face-to-face record
and can never satisfy one. It is refused; what stays open for it is in
[ADR-0120](../../adr/ADR-0120-telehealth-palliative-compatibility.md) (**Proposed**).

## 3. Contracts

### 3.1 Face-to-face recertification (`f2f_recert`)

- **Trigger:** M6 shows a recertification face-to-face due and an M17 visit is scheduled for it.
- **Actors:** performing hospice physician or hospice nurse practitioner (M6 rule R-F2F-01); patient, who must
  be present; optional caregiver.
- **Preconditions:** telehealth consent; M6 permits a telehealth encounter on that date (rule R-F2F-05,
  including its date limit and the clinician's eligibility attestation). Those checks stay in M6 and run at
  completion, whatever happened in the room.
- **Care event:** `m17_visit`.
- **Documentation and artifacts:** M8 `face_to_face` note linked to the M6 record; M6 completion with its dated
  evidence; M6 attestation (R-F2F-06). `platformSource` is the clinician's declaration and is never derived from a session.
- **Seams:** none between M31 and M6. A face-to-face done on any outside platform is equally recordable with no
  session.
- **Billing:** the session has none. M23 derives the G0679 line from the M6 record
  ([CR 14495](https://www.cms.gov/files/document/r13944cp.pdf), service dates from 2027-01-01). Submission stays
  off.
- **Escalation and failure:** if two-way audio and video cannot be held, this attempt cannot support a
  telehealth face-to-face; the clinician finishes it another permitted way or in person before the window
  closes. Audio-only never counts. M6 window alerts are unchanged.
- **Regulatory limits:** 42 CFR 418.22 as implemented by M6. No automation of completion or attestation.
- **Open:** unused or replaced telehealth encounters (billing lead); activation sign-offs (clinical, billing,
  security).

### 3.2 Remote symptom assessment (`symptom_assessment`)

- **Trigger:** a nurse schedules a video assessment, from the plan of care or a patient or caregiver request.
- **Actors:** RN (other roles **open**); patient; optional caregiver.
- **Preconditions:** telehealth consent; an M17 visit for the patient.
- **Care event:** `m17_visit`.
- **Documentation and artifacts:** M8 note with delivery mode `video`; M9 symptom scales entered by the
  clinician. Orders through M11 as usual; the session authorizes no order.
- **Billing:** none designed. It is not a G0679 encounter, which is a recertification code. A video visit is
  held off claim visit lines and never counts toward the service intensity add-on.
- **Escalation and failure:** worsening or urgent findings follow the existing RN escalation (M19, visit
  dispatch, emergency services). If video fails, telephone or an in-person visit.
- **Regulatory limits:** **open** (clinical lead): whether a video contact may meet any ordered visit frequency
  or supervisory duty (assume it does not); which note type and required vitals apply when vitals cannot be
  taken; which findings require an in-person visit.

### 3.3 After-hours nursing triage (`after_hours_triage`)

- **Trigger:** during an open M19 triage call, the on-call nurse offers video. Telephone stays the intake
  channel; video is added to a call, never required for one.
- **Actors:** on-call RN; caller (patient or authorized caregiver); a physician joins only through §3.4.
- **Preconditions:** the triage call is matched to a patient (no match, no video); telehealth consent; the
  caller can authenticate to the portal or another consented join method. No join link is created for an
  unidentified person.
- **Care event:** `m19_triage_call`. `windowEndsAt` defaults to the on-demand window (session domain O-6).
- **Documentation and artifacts:** the M19 call (protocol, disposition, escalations) and its linked M8 note.
- **Seams:** M19 port. Closing the call makes the port refuse; M19 state, response times and callbacks never
  read the session.
- **Billing:** none.
- **Escalation and failure:** M19 protocol red flags and escalation tiers are unchanged. On any video failure
  the nurse stays on, or calls back by, telephone at once; no automatic retry may delay that. ChartWarden video
  is never the emergency channel.
- **Regulatory limits:** **open** (clinical lead): which protocols allow video; when video does not replace a
  dispatched visit. Pronouncement of death by video is not part of this contract.

### 3.4 Physician consultation (`physician_consult`)

- **Trigger:** a clinician or an IDG `referral` decision asks a physician to see the patient or confer.
- **Actors:** requesting clinician; consulting physician (hospice, attending or external); patient and
  caregiver when they attend.
- **Preconditions:** telehealth consent when the patient is the subject; a consult record to attach to.
- **Care event:** **open.** No module owns a consult request today, so this kind cannot be opened until one
  does. M31 will not create a consult record.
- **Documentation and artifacts:** **open** with the owner. Recommended: an M8 note by the hospice clinician;
  any order through M11.
- **Billing:** none. Physician service billing is not designed here.
- **Escalation and failure:** telephone between clinicians; the request stays open in its owner module.
- **Open:** owning module (engineering with clinical lead); how an external physician is identified, admitted
  and given access, since no join path exists for a non-workforce clinician (engineering, counsel); licensure
  in the patient's state (counsel); physician billing (billing lead).

### 3.5 Family or caregiver conference (`family_conference`)

- **Trigger:** the care team schedules it, including from an IDG `family_meeting_needed` decision and its
  existing task to social work.
- **Actors:** leading clinician (MSW, chaplain, RN or physician); patient when able; legal representative;
  invited family and caregivers.
- **Preconditions:** telehealth consent; the patient or representative permits each invitee to receive the
  information, confirmed by the leading clinician before admission. Every invitee is admitted one by one.
- **Care event:** `m17_visit`.
- **Documentation and artifacts:** M8 note of the leading discipline, with attendees as the clinician records
  them; the admission list is not the attendance record.
- **Billing:** none. **Open** (billing lead) whether any part is reportable.
- **Escalation and failure:** a person can join by telephone outside ChartWarden or the conference is
  rescheduled. Removing a person follows the architecture §8.
- **Open:** proof of identity and invitation for people without a portal grant (engineering, counsel);
  representative authority and disclosure limits, including substance-use records (counsel); interpreter
  requirements (clinical lead).

### 3.6 Virtual IDG (`virtual_idg`)

- **Trigger:** a scheduled M14 meeting with remote members.
- **Actors:** workforce IDG members and coordinator; an attending physician who is a member of the
  organization. Patients, families and other non-workforce people are not admitted: the meeting covers many
  patients.
- **Preconditions:** no subject patient; consent `not_required` for a staff-only meeting only if counsel
  confirms, otherwise the kind stays refused.
- **Care event:** `m14_idg_meeting`. One session per meeting.
- **Modalities:** audio, video, screen sharing on for workforce presenters.
- **Documentation and artifacts:** M14 packet, discipline notes, decisions, action items, minutes.
- **Seams:** joining never checks a member in. M14 attendance stays an explicit record and quorum never reads
  the session. Recording remote participation in attendance, if wanted, is M14's change.
- **Billing:** none.
- **Escalation and failure:** the meeting continues in person or by telephone; M14 works unchanged.
- **Open:** whether remote attendance meets the interdisciplinary group and quorum requirements (clinical lead,
  counsel); an outside physician without membership (counsel); restricted records shown on screen (counsel).

### 3.7 Spiritual care and social work (`spiritual_social_work`)

- **Trigger:** a chaplain or MSW schedules a video visit, from the discipline care plan or a request.
- **Actors:** chaplain or MSW; patient; optional caregiver.
- **Preconditions:** telehealth consent; an M17 visit of that discipline.
- **Care event:** `m17_visit`.
- **Documentation and artifacts:** M8 chaplain or MSW note with delivery mode `video`; M15 discipline plan.
- **Billing:** none designed. The CMS manual has social worker **telephone** calls reported (revenue code 0569,
  G0155; [Pub. 100-04 ch. 11](https://www.cms.gov/regulations-and-guidance/guidance/manuals/downloads/clm104c11.pdf)).
  That is not a video rule. **Video social-work contact has no written billing instruction: open, and nothing is
  designed for it.** Existing claim assembly holds a video visit off claim lines and excludes it from the
  service intensity add-on. A video visit must never be re-labelled telephonic. If the parties actually changed
  to a telephone call, the clinician documents that call as what it was.
- **Escalation and failure:** telephone, in person or reschedule; safety and crisis concerns follow existing
  procedure and escalate to the RN case manager.
- **Open:** video social-work billing (billing lead, MAC); whether initial or comprehensive assessments may be
  done by video and by which discipline, and any effect on required timelines (discipline lead); licensure of
  social workers across state lines (counsel).

### 3.8 Bereavement contact (`bereavement`)

- **Trigger:** an M16 outreach planned as a video contact, for an active bereavement plan.
- **Actors:** bereavement coordinator or counsellor; the bereaved contact.
- **Preconditions:** active M16 plan, contact not opted out, and a consent basis. **The basis is open:** the
  patient's `telehealth_consent` does not survive death, and `bereavement_outreach_consent` is not a telehealth
  consent. Until counsel decides, this kind is refused.
- **Care event:** `m16_bereavement_outreach`. M16 has no video outreach kind today; adding one is M16's change.
- **Documentation and artifacts:** M16 contact log; risk assessment where M16 requires it.
- **Seams:** joining logs nothing. The coordinator records the outcome in M16, and the program obligation is met
  only by M16's own rules.
- **Billing:** none. No bereavement claim is created.
- **Escalation and failure:** telephone or another M16 outreach; risk findings follow M16 and the
  organization's crisis procedure.
- **Open:** consent basis, minors and group sessions (counsel); whether video satisfies a planned contact
  (bereavement lead). Group support sessions are out of this contract.

## 4. Acceptance tests (synthetic data, when built)

For every workflow:

1. No consent, unmatched patient, unreadable evaluator or unbound care-event kind: no room and no token.
2. A connected attempt of any length leaves every owner record, attendance row, contact log, visit state,
   response time and claim unchanged.
3. The owner record can be completed with no session.
4. Owner cancels or closes the care event: tokens are refused at once; the attempt ends within one sweep.
5. A person outside `staffMembershipIds` or the portal grant gets 404.
6. Provider failure returns a typed error and does not block charting.

Per workflow:

| Contract | Test |
|---|---|
| 3.1 | A telehealth face-to-face cannot be completed or attested from session data; audio-only changes nothing in M6 |
| 3.2, 3.7 | A video note produces no claim visit line and no add-on units; for 3.7, never a G0155 line |
| 3.3 | Joining leaves M19 response-time state unchanged |
| 3.4 | Every open request is refused while no care event exists |
| 3.5 | A second invitee needs a separate admission |
| 3.6 | Joining creates no attendance row; a non-workforce join is refused |
| 3.8 | Every open request is refused until a consent basis is decided |

## 5. Changes these contracts need in the session domain

| # | Session domain says | Contracts need |
|---|---|---|
| 1 | Participant roles are `clinician`, `patient`, `representative`, `interpreter`, `processor` (architecture §3) | A role for an invited family member or bereaved contact who is not a representative |
| 2 | Portal routes admit the patient or a grant holder; staff routes admit workforce | No path for an external physician or an invitee without a portal account; refused until designed |
| 3 | Staff routes apply caseload scope | Scope from the care-event port, for on-call and IDG |
| 4 | `care_event_kind` values are not listed | The four kinds in §2; none for consultation yet |

## 6. Open decisions by who decides

| Who | Decisions |
|---|---|
| Clinical lead | Video and visit frequency, note types and vitals (3.2); triage protocols allowing video (3.3); remote IDG attendance (3.6); interpreters (3.5) |
| Discipline leads | Video assessments and timelines (3.7); video as a bereavement contact (3.8) |
| Billing lead | Video social work (3.7); family conference (3.5); physician services (3.4); unused or replaced face-to-face encounters (3.1) |
| MAC | Video social-work reporting (3.7) |
| Counsel | Per-encounter consent scope (all); bereavement consent basis (3.8); IDG consent, attendance and outside physician (3.6); non-patient participants, disclosure and restricted records (3.5, 3.6); licensure (3.4, 3.7) |
| Engineering and owner | Consult record owner (3.4); family and external join paths (§5); role grants per workflow |
