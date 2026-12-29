# M31 — Telehealth UX specification (Phase 1)

- **Status:** design proposal, not built. Depends on
  [ADR-0118](../../adr/ADR-0118-provider-independent-telehealth-sessions.md) and
  [ADR-0119](../../adr/ADR-0119-telehealth-session-domain.md) (both **Proposed**).
- **Builds on:** the [provider architecture](./CHARTWARDEN_M31_TELEHEALTH_PROVIDER_ARCHITECTURE.md),
  [session domain](./CHARTWARDEN_M31_TELEHEALTH_SESSION_DOMAIN.md),
  [workflow contracts](./CHARTWARDEN_M31_TELEHEALTH_WORKFLOW_CONTRACTS.md),
  [security requirements](./CHARTWARDEN_M31_TELEHEALTH_SECURITY_REQUIREMENTS.md) and
  [AI Scribe readiness](./CHARTWARDEN_M31_TELEHEALTH_SCRIBE_READINESS.md). States, error codes and permissions
  are theirs; this document only shows them.
- **Visual system:** [Lantern](../../design/DESIGN.md) and the
  [layout patterns](../../design/CHARTWARDEN_UI_LAYOUT_PATTERNS.md). The built visit room keeps its own
  [screen spec](../../design/screens/portal/CHARTWARDEN_UI_TELEHEALTH_VISIT_ROOM.md).
- **Scope:** text wireframes for 20 screens. Native video, recording, face-to-face automation, G0679
  submission, patient media and AI Scribe stay off.
- **"Open"** marks a choice owned by a clinical or discipline lead, billing lead, MAC, counsel, privacy officer
  or engineering. Nothing open has a default that permits anything.
- All names, numbers and dates in the wireframes are synthetic.

## 1. Rules for every screen

1. **A connected room proves nothing.** No screen shows a visit, encounter, requirement, attendance or bill as
   met because a session was created, connected, long or closed. No success check mark on a session; closed
   sessions use the neutral pill. No session fact pre-fills a clinical, attendance or contact field.
2. **Documentation is embedded, not rebuilt.** The owner module's existing screen is mounted beside or below the
   video, with its own fields, validation, save and signature. M31 stores no clinical text.
3. **Media never holds charting hostage.** Any media failure or ending leaves the documentation mounted with its
   unsaved text. Resizing, rotating or switching tabs never remounts it.
4. **The server decides.** A hidden or disabled control is convenience only. A refused action shows a guard chip
   (DESIGN §7.1) with the reason and the way out.
5. **Never claim what is unconfirmed.** Removal, permission change, room closure and recording stop show
   "not confirmed" until the provider confirms.
6. **Leave, remove, end and stop are always enabled.**
7. **Telephone is always offered** on any failure. ChartWarden video is never the emergency channel.
8. **Provider names, room identifiers and vendor error text** appear on no clinical or portal screen.

## 2. Shared states

Every screen that touches a session uses these banners and words. "Portal" copy is for patients, family and
caregivers, in plain language; it never states why consent ended or names another person's circumstances.

| Condition (contract) | Staff copy | Portal copy | Offered |
|---|---|---|---|
| No telehealth consent, unmatched patient or consent unreadable (`TELEHEALTH_CONSENT_REQUIRED`) | "No live telehealth consent for this visit. Video cannot open." | "We can't start video yet. Your care team needs your permission first." | Open consent (screen 15); telephone |
| Consent nears its end (`consentValidUntil`) | "Consent ends at 14:30. Video will stop then." with countdown | "Video will end at 2:30 PM." | Staff: record a new consent |
| Consent ended mid-visit (`consent_expired`, `consent_revoked`, `consent_terminated`) | "Video ended: telehealth consent is no longer in effect. Your note is unchanged." | "Video has ended. Please stay by your phone; your care team will call." | Telephone; new consent then new connection |
| Vendor not authorized (`TELEHEALTH_VENDOR_NOT_AUTHORIZED`) | "Video is not enabled." | "Video isn't available. Your care team will call you." | Telephone, in person, reschedule |
| Kill switch or platform switch off (`switch_off`; unreadable counts as off) | "Video has been turned off. Continue by telephone." | "Video isn't available right now. Your care team will call you." | Telephone, in person, reschedule. No retry button |
| Provider down (`TELEHEALTH_PROVIDER_UNAVAILABLE`, `provider_lost`, `provider_error`) | "The video service is not responding." | "We're having trouble with video." | Retry; new connection; telephone |
| Camera or microphone blocked or missing (device check) | "Camera blocked by this browser." with steps | "Your camera is turned off for this page." with steps | Retry check; join with audio; telephone |
| `reconnecting` | "Reconnecting…" | "Reconnecting… please wait." | Telephone |
| `audio_only` | "Audio only. This is not two-way audio and video." | "We can hear you but can't see you." | Retry video; telephone |
| Ended after drop (`network`) | "Connection lost. Nothing has been recorded as a contact." | "The call dropped. Your care team will try again or call you." | New connection; telephone |
| Waiting, denied or removed (`TELEHEALTH_NOT_ADMITTED`) | n/a | "Please wait to be let in." / "You can't join this call." | Leave; call hospice |
| Attempt over (`TELEHEALTH_ATTEMPT_NOT_OPEN`, `ended_by_user`, `replaced_by_fallback`) | "This connection has ended." | "This call has ended." | Refresh; new connection if staff |
| Care event cancelled or window passed | "The visit was cancelled or its time window passed." | "This video visit is no longer scheduled." | Back to owner record |
| `unauthorized_rejoin` | "Connection ended after a removed participant tried to rejoin." | "This call has ended." | New connection |
| `TELEHEALTH_REMOVAL_UNCONFIRMED` | "Removal not confirmed. This person may still be connected." (alert) | n/a | Retry; end connection |
| `TELEHEALTH_PERMISSION_UNCONFIRMED` | "Change not confirmed. The old permission may still apply." | n/a | Retry; remove |
| `TELEHEALTH_CLOSE_UNCONFIRMED` | "Closure not confirmed. The room may still be open." | "You can close this page." | Retry |
| `TELEHEALTH_CAPABILITY_UNSUPPORTED` | action hidden | action hidden | |
| Not found or not yours (404) | "Not found." | "Not found." | Back |

## 3. Accessibility and responsive rules

Apply to every screen; per-screen notes only add to them.

- WCAG 2.2 AA; portal screens aim for AAA text contrast, large type, one column (DESIGN §10.11).
- Full keyboard path; visible focus ring; targets at least 44 px; no drag-only or hover-only action.
- Every state is glyph **and** text, never color alone. `alert` color is for clinical or safety danger only.
- Status changes use a polite live region; endings and unconfirmed removal or closure use an assertive one.
  Countdowns announce at 5 minutes and 1 minute only (assumed thresholds), not every second.
- A banner never steals focus, except a dialog that ends the call, which returns focus to the fallback actions.
- No keyboard shortcut is a single printable key, so typing a note never toggles the microphone.
- Mute and camera are toggle buttons that say their current state ("Microphone off"). Participants' state is
  also listed as text.
- No autoplay sound beyond the call itself; a join request has a visual cue first. Respect reduced motion.
- Live captions and interpreter video: **open** (clinical lead; a caption service is another processor of audio).
  Video layout keeps room for a pinned interpreter tile.
- Reflow to 320 px width and 200% zoom with no loss of controls.
- Widths (assumed, Tailwind defaults): desktop ≥1024 px, tablet 768–1023 px, mobile <768 px. Mobile is the
  responsive web app; behaviour when a mobile browser backgrounds or locks during a call is **open**
  (engineering, to be tested).

Portal screens carry this footer (`[SAFETY]` below): `Urgent help: call your hospice (555) 010-0100, 24 hours.`
Emergency wording is **open** (clinical lead).

## 4. Screens

Notation: `[Button]`, `(o)` radio, `[x]` checkbox, `⚠` `ⓘ` `🔒` glyphs paired with text, `│` column split.

### 1. Telehealth dashboard

Dashboard. Staff with `telehealth.read_list`. Operational counts only; no quality or compliance meaning.

```text
DESKTOP
Telehealth                                             [Start on-demand triage]
[Today 6] [Waiting now 1] [Open connections 2] [Need attention 1]
Today's sessions                               │ Needs attention
Time   Patient        Type        State        │ ⚠ Closure not confirmed · Marlowe
10:00  R. Marlowe     Symptom     ◐ Active     │   [Retry]
11:30  T. Okafor      Social work ○ Scheduled  │ ⓘ 1 person waiting · [Open]
13:00  (IDG, 9 patients) Virtual IDG ○ Sched.  │

TABLET                                MOBILE
Telehealth         [On-demand]        Telehealth
[Today 6][Waiting 1][Open 2][⚠ 1]     ⚠ Closure not confirmed [Retry]
⚠ Closure not confirmed [Retry]       ⓘ Marlowe waiting [Open]
10:00 Marlowe  Symptom  ◐ Active      [Today 6] [Open 2]
11:30 Okafor   SW       ○ Sched.      10:00 R. Marlowe · Symptom · ◐
                                      11:30 T. Okafor · SW · ○
                                      [Start on-demand triage]
```

- States: empty ("No video sessions today"); loading; error with retry; no permission; with the kill switch on,
  a banner replaces the start button.
- A11y: counts are buttons that filter the list, with the count in the label.
- Open: list and summary reads are not in the session-domain API (§5 below).

### 2. Scheduled sessions

Work Queue. Sessions for care events owned by M17, M14, M16 and M19; scheduling itself stays in those modules.

```text
DESKTOP
Scheduled sessions        [Date ▾] [Type ▾] [State ▾] [Mine ▾]
Time  Patient    Type      Owner record     Consent        State     │ R. Marlowe
10:00 Marlowe    Symptom   Visit (M17)      ✓ Live to 9/30 Scheduled │ Symptom · 10:00
11:30 Okafor     Spiritual Visit (M17)      ⚠ None         Scheduled │ Consent ✓ live
14:00 Delgado    F2F       Visit (M17)      ✓ Live         Scheduled │ [Open pre-call]
                                                                     │ [Open visit record]

TABLET                               MOBILE
[Date ▾][Type ▾][Mine ▾]             [Today ▾] [Filter]
10:00 Marlowe Symptom  ✓ Consent ›   10:00 R. Marlowe
11:30 Okafor  Spiritual ⚠ None ›     Symptom · ✓ consent live
(row opens detail drawer)            [Pre-call]
                                     11:30 T. Okafor
                                     Spiritual · ⚠ No consent [Consent]
```

- States: consultation and bereavement rows show 🔒 "Video not available for this type" (no care-event record;
  consent basis undecided); cancelled owner record shows the cancelled copy; empty; zero after filter.
- A11y: real table with headers on desktop and tablet; list with the same field order on mobile.
- Open: "✓ Live" reflects the consent scope counsel decides (per care event or broader).

### 3. On-demand nursing triage

Work Queue + Documentation Workspace. Entered from an open M19 triage call; the telephone call comes first.

```text
DESKTOP
On-call triage · Caller: Ben Marlowe (son) · Patient: R. Marlowe  ☎ Telephone call open
M19 call screen (existing: protocol, disposition,        │ Add video
escalations, linked note)                                │ Patient match ✓
                                                         │ Consent ✓ live
                                                         │ Caller can sign in ✓
                                                         │ [Offer video]
                                                         │ ⓘ Stay on the phone while
                                                         │   video connects.

TABLET                                MOBILE
☎ Call open · R. Marlowe              ☎ Call open · R. Marlowe
[M19 call screen, full width]         [Call] [Note] [Video]
[▸ Add video (drawer) ]               Match ✓ Consent ✓ Sign-in ✓
                                      [Offer video]
                                      Keep the caller on the phone.
```

- Guards (each disables `Offer video` with its reason): no patient match; no live consent; caller cannot
  authenticate or use another consented join method; kill switch; vendor not authorized.
- Failure: one line "Video failed. Continue by telephone." stays in view; no automatic retry; call controls and
  M19 escalation are never covered. No join link is created for an unidentified person.
- A11y: escalation actions come before video actions in focus order.
- Open: which protocols allow video (clinical lead); join method for a caller without a portal account.

### 4. Clinician pre-call

Patient Workspace. Staff with `telehealth.join_clinician` and in the care event's staff list.

```text
DESKTOP
[Patient banner: R. Marlowe · SYN-0001 · DNR · Allergy: penicillin]
Before you start · Symptom assessment · 10:00
┌ Camera preview ────────────┐ │ Checks
│                            │ │ ✓ Telehealth consent · live until 9/30
└────────────────────────────┘ │ ✓ Video enabled
Camera [▾]  Mic [▾] ▮▮▮▯       │ ✓ Camera  ✓ Microphone
Speaker [▾] [Play test tone]   │ Patient: not yet in waiting room
                               │ [Start video]   [Use telephone instead]

TABLET                               MOBILE
[Banner]                             [Banner, collapsed; DNR visible]
[Preview]  │ Checks                  [Preview]
Devices ▾  │ ✓ Consent ✓ Devices     Camera ▾ · Mic ▮▮▯
[Start video] [Telephone]            ✓ Consent · ✓ Video enabled
                                     [Start video]
                                     [Use telephone]
```

- F2F recertification adds a read-only reminder: "Two-way audio and video and patient presence are required.
  Starting video does not record that either happened." M6 owns every check and attestation.
- States: consent, gate, switch, provider and device rows from §2; a second clinician starting at once joins
  the existing connection.
- A11y: mic level also reads as text ("Microphone picking up sound").

### 5. Patient and caregiver device test

Portal List family; portal constraints. Reachable days before the visit; creates no room and no token.

```text
DESKTOP
Check your camera and microphone
        ┌ you see yourself here ┐
        └───────────────────────┘
1 Camera      ✓ Working      [Change]
2 Microphone  ✓ We hear you  [Change]
3 Speaker     [Play sound]   (o) I heard it  ( ) I did not
[I'm ready]   [I need help: (555) 010-0100]
[SAFETY]

TABLET                              MOBILE
Check your camera and mic           Check your camera
[preview]                           [preview]
✓ Camera   ✓ Microphone             ✓ Camera
[Play sound] Heard it? [Yes][No]    ✓ Microphone
[I'm ready] [Get help]              [Play sound] [Yes] [No]
[SAFETY]                            [I'm ready]
                                    [Call for help]
                                    [SAFETY]
```

- States: permission blocked (numbered steps for this browser, [Try again]); no device; unsupported browser;
  video not enabled. Passing the test is a device check only, not consent and not attendance.
- A11y: one step announced at a time; no time limit.
- Open: whether the result is shown to staff (privacy officer).

### 6. Waiting room

Media Room, before entry. Admission is ChartWarden state; no media token exists while waiting.

```text
DESKTOP — patient                          DESKTOP — clinician (panel)
You're in the waiting room                 Waiting (2)
Your care team will let you in.            R. Marlowe · patient · portal ✓  [Admit][Deny]
[own preview]  [Camera off] [Mic off]      B. Marlowe · representative ✓    [Admit][Deny]
Visit: today 10:00                         ⓘ Admit one person at a time.
[Leave]
[SAFETY]

TABLET                                     MOBILE — patient
(patient: same as desktop, one column)     Waiting to be let in
(clinician: waiting list as a drawer       [preview]
 with badge "2 waiting" on the toolbar)    [Mic] [Camera]
                                           [Leave]
                                           [SAFETY]
                                           MOBILE — clinician: sheet
                                           R. Marlowe  [Admit] [Deny]
```

- Identity shown to the clinician comes from ChartWarden records, never from a typed display name.
- States: denied and removed are final ("You can't join this call."); consent ended or switch off while
  waiting; connection ended; long wait shows the phone number (threshold **open**).
- A11y: admit buttons name the person ("Admit R. Marlowe"); arrival is announced politely; no admit-all.
- Open: automatic patient admission (recommended: no).

### 7. Audio and video workspace

Media Room. The room itself, staff and portal variants.

```text
DESKTOP — staff
[Banner: R. Marlowe · SYN-0001 · DNR · ⚠ Penicillin]
ⓘ Consent ends 14:30 (4:58 left)                                    Not recorded
┌ remote video ───────────────────────┐ │ People (2)
│                        ┌ self ┐     │ │ R. Marlowe  ● connected  mic on
│                        └──────┘     │ │ B. Marlowe  ◌ reconnecting
└─────────────────────────────────────┘ │ [Manage]
[Mic on] [Camera on] [Share]† [Open documentation] [Leave] [End for everyone]
† only where the workflow and provider allow it

TABLET                                  MOBILE
[Banner compact]                        R. Marlowe · DNR · ⚠ Allergy
ⓘ Consent ends 14:30 · Not recorded     Not recorded
[remote video, full width]              [remote video, full screen]
[self]          [People 2]              [self]
[Mic][Cam][Docs][Leave][End]            [Mic][Cam][More][Leave]
                                        More: People · Documentation · End

PORTAL (all widths, one column)
Visit with Priya Sample, RN                                         Not recorded
[remote video]  [self]
[Microphone on]  [Camera on]  [Leave]
Call your care team: (555) 010-0100
[SAFETY]
```

- Every §2 state appears as a banner above the video; an ending replaces the video with screen 17.
- "Connected" describes media only. No timer is styled as visit time.
- "Leave" affects only the caller; "End for everyone" confirms first.
- A11y: tiles labelled with name and role; controls stay on screen (no auto-hide); audio-only is text plus icon.
- Open: in-call chat. It is left out until its retention and record status are decided (privacy officer).

### 8. Embedded documentation workspace

Patient Workspace + Documentation Workspace, with the video docked.

```text
DESKTOP
[Patient banner]                                  Video session: open
┌ Owner screen, existing and unchanged ────────┐ │ [remote]  [self]
│ M8 encounter documentation / M9 scales /     │ │ [Mic][Cam][Leave]
│ M6 face-to-face card / M19 note              │ │ ⓘ Consent to 14:30
│ Delivery mode: ( ) In person ( ) Telephone   │ │
│                ( ) Video   ← you choose      │ │
│                              [Save] [Sign]   │ │

TABLET                                  MOBILE
[video strip, collapsible]              [mini video][Mic][Leave]
[owner screen, full width]              [ Note ] [ Video ]  ← tabs
                                        [owner screen]
                                        Audio continues on either tab.
```

- Delivery mode is the note's existing field. The session never sets or changes it; the clinician states and
  confirms what actually happened.
- The note saves, validates and signs exactly as without video, including when no session ever existed, failed
  or closed. Signing does not wait for or depend on the session.
- A video visit is never offered as "telephone" to change its billing effect; if the parties really moved to a
  phone call, the clinician documents that call.
- A11y: landmarks "Documentation" and "Video"; a skip link moves between them; focus stays in the note when the
  connection state changes.
- Open: note type and required vitals for video assessments (clinical lead).

### 9. Family conference

Media Room. Led by MSW, chaplain, RN or physician; M17 visit.

```text
DESKTOP
[Banner: R. Marlowe]   Family conference · lead: Dana Field, MSW
┌ grid: up to 6 tiles ──────────────┐ │ Invitees
│ Patient │ Ben (son) │ Dana (MSW)  │ │ Ben Marlowe  representative  ✓ permitted  [Admit]
│ Nurse   │           │             │ │ Ana Marlowe  family          ⚠ permission not confirmed
└───────────────────────────────────┘ │ [Confirm permission] [Admit]
[Mic][Cam][Documentation][Leave][End]

TABLET                              MOBILE (family member)
[2×2 grid]  [Invitees 1 waiting]    Family conference
[controls]                          [speaker large] [3 small]
                                    [Mic][Camera][Leave]
                                    [SAFETY]
```

- The leading clinician confirms, per invitee, that the patient or representative permits them to receive the
  information, then admits one at a time. Admission is not attendance; attendees go in the leader's note.
- States: invitee without a portal account: 🔒 "Can't join by video yet. They can phone in outside ChartWarden
  or the conference can be rescheduled." Removal shows the unconfirmed state until confirmed.
- A11y: active speaker is also named in text; grid order is stable.
- Open: invitee identity and join path, the participant role for family, representative authority and
  restricted records (counsel, engineering); interpreters (clinical lead); tile limit (6 assumed).

### 10. Virtual IDG

Work Queue + Documentation Workspace, on the existing M14 meeting screen. Workforce only; no patient banner for
the meeting, each patient packet keeps its own.

```text
DESKTOP
IDG · Tue 9/15 · 9 patients          Screen share: Dana Field
┌ M14 meeting screen (existing) ───────────────┐ │ [shared screen / speaker]
│ Patient queue │ packet, notes, decisions,    │ │ [tiles]
│               │ action items, minutes        │ │ In call (5)
│ Attendance (M14, recorded explicitly)        │ │ [Mic][Cam][Share][Leave]

TABLET                               MOBILE
[video strip] [Share view]           [video] [Mic][Leave]
[M14 meeting screen]                 [Meeting] [Video] [People]
                                     Shared screens: pinch to zoom or open
                                     the packet itself.
```

- Joining marks nobody present: "Being in the call does not record attendance or quorum."
- States: non-workforce join refused; kind refused until the consent position for a staff-only meeting is
  decided; video failure: "The meeting continues in person or by telephone."
- A11y: a shared screen has the packet as its text equivalent; presenter changes are announced.
- Open: remote attendance and quorum (clinical lead, counsel); outside physician without membership; restricted
  records on a shared screen (counsel).

### 11. Participant and permission management

Admin Split Layout, as a panel within a session. Staff with `telehealth.join_clinician`.

```text
DESKTOP
People in this connection
Name          Role            Status        Audio  Video  Share   Action
R. Marlowe    Patient         ● connected   [x]    [x]    [ ]     [Remove]
B. Marlowe    Representative  ○ waiting     —      —      —       [Admit][Deny]
L. Example    Clinician       ● connected   [x]    [x]    [x]     [Remove]

TABLET                                 MOBILE
(drawer; same columns,                 R. Marlowe · Patient · ● connected
 permissions behind [Permissions])     [Permissions ▾] [Remove]
                                       B. Marlowe · waiting [Admit][Deny]

UNCONFIRMED (all widths)
⚠ Removal not confirmed: B. Marlowe may still be connected. [Retry] [End connection]
```

- Narrowing and removal apply at once. Widening shows "Pending" until the provider confirms.
- Invite offers only the roles and join paths the contract supports; others are shown with the reason.
- A11y: each checkbox is labelled like "Audio for R. Marlowe"; remove asks for confirmation naming the person.
- Open: interpreter and third-party invitation and identity proof.

### 12. Physician consultation

Media Room with the consult's documentation. **Not openable:** no module owns a consult record yet.

```text
DESKTOP
Physician consultation
🔒 Video consultation is not available. No consult record exists to attach it to.
[Call the physician]   [Back to patient chart]
--- proposed layout once an owner exists ---
[Banner] │ consult documentation (owner, open) │ [video] requester · consultant · patient

TABLET                              MOBILE
🔒 Not available yet                🔒 Video consult not available
[Call the physician] [Chart]        [Call physician]
                                    [Patient chart]
```

- When opened later it reuses screens 4, 6, 7 and 8; no new room UI.
- A11y: the locked reason is text in the reading order, not only a tooltip.
- Open: owning module (engineering, clinical lead); how an outside physician is identified and admitted
  (engineering, counsel); licensure (counsel); physician billing (billing lead).

### 13. Spiritual care and social work

Patient Workspace + Documentation Workspace. Screens 7 and 8 with chaplain or MSW context.

```text
DESKTOP
[Banner]  Spiritual care visit · Sam Quill, Chaplain
┌ M8 chaplain or MSW note ──────────────┐ │ [video]
│ M15 discipline plan (link)            │ │ [Mic][Cam][Leave]
│ Delivery mode: you choose             │ │ ⚠ For crisis or safety concerns,
│                                       │ │   follow escalation [Contact RN case manager]

TABLET                              MOBILE
[video strip]                       [mini video]
[note]  [Contact RN]                [Note][Video]  [Contact RN]
```

- Social work variant states "Billing for video social work is not decided." and offers no billing control.
- States: §2; failure offers telephone, in person, reschedule.
- A11y: the escalation button is reachable from both the note and the video landmark.
- Screen sharing is off.
- Open: video social-work billing (billing lead, MAC); assessments by video and timelines (discipline lead);
  cross-state licensure (counsel).

### 14. Bereavement counseling

Work Queue + Patient/Family Detail, on the M16 outreach. **Refused until a consent basis is decided.**

```text
DESKTOP
Bereavement · Contact: Ana Marlowe · In memory of R. Marlowe
M16 contact log and risk assessment (existing)     │ Video
                                                   │ 🔒 Video is not available for
                                                   │ bereavement contacts yet.
                                                   │ [Call Ana] [Plan outreach]

TABLET                              MOBILE
[M16 contact log]                   Ana Marlowe
🔒 Video not available [Call]       🔒 Video not available
                                    [Call]  [Contact log]
```

- No patient banner for a deceased patient; compassionate copy; no automatic messages to the contact.
- If later opened: the coordinator records the outcome in M16; joining logs nothing.
- A11y: heading names the contact first.
- Open: consent basis, minors, group sessions (counsel); whether video satisfies a planned contact
  (bereavement lead); an M16 video outreach kind.

### 15. Consent and recording authorization

Detail Page. Consent is read from M39 and recorded in its existing
[consent screens](../../design/screens/compliance/CHARTWARDEN_UI_CONSENT_RECORD_MANAGER.md). This screen holds
no consent of its own.

```text
DESKTOP
Telehealth consent · R. Marlowe
Status  ✓ Live · signed 9/01 · ends 9/30 14:30 · covers: [scope — open]
[Open consent record]  [Record new consent]
Recording
🔒 Recording is off. It cannot be turned on for any session.
--- reserved, not enabled ---
Before recording: [ ] policy on [ ] provider supports it [ ] every required person consented
                  [ ] named clinician [ ] step-up

TABLET                              MOBILE — patient
Consent ✓ live to 9/30              Video visits
[Record] [Open]                     ✓ You gave permission (ends Sep 30)
🔒 Recording is off                 This call is not recorded.
                                    To change your permission, call
                                    (555) 010-0100.
                                    [SAFETY]
```

- A tick box, "I agree" on the call or a verbal yes is never shown as consent. The room design includes no
  "accept and join" control.
- States: none, expired, revoked, superseded, unreadable ("Consent can't be checked. Video will not open.").
- A11y: dates in words for screen readers; status pill has glyph and text.
- Open: scope per care event; non-patient participants' consent; portal self-service consent or withdrawal;
  recording consent rules and type (counsel, privacy officer).

### 16. Call completion and documentation summary

Detail Page. What happened to the connection, and separately what the owner record says.

```text
DESKTOP
Video connection ended · R. Marlowe · Symptom assessment
┌ Connection (technical) ───────────┐  ┌ Clinical record (from M17 / M8) ─────┐
│ 2 connections · last ended 10:42  │  │ Visit: not completed                 │
│ Media connected: reported by the  │  │ Note: draft, unsigned                │
│ provider (technical fact only)    │  │ Delivery mode: not yet confirmed     │
└───────────────────────────────────┘  └──────────────────────────────────────┘
ⓘ Closing video does not complete the visit, record attendance or meet any requirement.
[Finish note]  [Start a new connection]  [Close session ▾ Meeting is over / Cancelled]

TABLET                              MOBILE
[Clinical record card]              Video ended
[Connection card]                   Note: draft, unsigned [Finish note]
[Finish note] [Close session]       Visit: not completed
                                    ▸ Connection details
                                    [Close session]

PORTAL
Your video call has ended.  If you have more questions, call (555) 010-0100.  [Done] [SAFETY]
```

- The `completed` close reason is labelled "Meeting is over" so it is not read as a completed visit.
  `window_elapsed` and `abandoned` are set by the system.
- Unconfirmed closure shows the warning until confirmed.
- A11y: the clinical card comes first on narrow screens and in reading order.

### 17. Connection failure and fallback

System state of the Media Room on any failure or ending; also reachable from the dashboard.

```text
DESKTOP
⚠ Video connection ended: the video service stopped responding.
┌ note stays open, unsaved text kept ────┐  │ Continue with this patient
│ (owner screen)                         │  │ Phone  (555) 010-0142  [Show number]
│                                        │  │ [Try again]           same connection
│                                        │  │ [New video connection] people rejoin
│                                        │  │ [Visit in person / reschedule] → owner
│                                        │  │ Record what happened in the visit note.

TABLET                              MOBILE — staff
⚠ Video ended (reason)              ⚠ Video ended
[Call] [Try again] [New] [Other]    [Call patient]
[owner screen]                      [Try again] [New connection]
                                    [Other options]   [Note]

PORTAL
We lost the video connection.  Keep your phone nearby.
[Try again]   Call us: (555) 010-0100
[SAFETY]
```

- Buttons follow §2: consent ended and switch off have no retry; "Try again" applies only while the connection
  is still open. A new connection needs the checks again and everyone is admitted again. No automatic move to
  another provider.
- Choosing a new connection while the old room's closure is unconfirmed warns first.
- For triage, "Call" is primary and first. A failed connection is never offered as "contact made".
- A11y: assertive announcement; focus moves to the first fallback action, except when focus is in the note.
- Open: who may pick a different provider, and whether a tenant may disable that.

### 18. Administrator provider configuration

Admin Settings Layout. Tenant administrator; the platform switch is shown read-only and belongs to a platform
operator.

```text
DESKTOP
Telehealth settings
Sidebar         │ Video service                                 │ Impact
Video service   │ Platform switch    ⚠ Off (platform operator)  │ Changes apply
Workflows       │ Agreement          ○ Pending                  │ to new
Recording       │ New connections    (o) Provider A  ( ) B      │ connections
                │ Health             ● Healthy, checked 10:01   │ only.
                │ Fallback allowed   [ ]                        │
                │ Workflows          each: Off / Refused (why)  │
                │ Recording          🔒 Off              [Save] │

TABLET                              MOBILE
[section ▾]                         Video service
[settings]                          Platform ⚠ Off
▸ Impact                            Agreement ○ Pending
                                    ▸ Provider  ▸ Workflows
                                    Read-only: "Change on a larger screen"
```

- No credential, key, room identifier or endpoint secret is shown or retyped here.
- These settings can only turn things off; none can enable an unauthorized provider or recording. The agreement
  row is never editable.
- Changing the provider never moves a live connection.
- A11y: each disabled control has a visible reason; unsaved-changes guard.
- Open: which settings are tenant and which platform; the configuration routes are not designed (§5). "A" and
  "B" stand for provider names, the one place a name appears.

### 19. Security and audit review

Work Queue + Review Workspace, as a telehealth filter of the existing
[audit log viewer](../../design/screens/admin/CHARTWARDEN_UI_AUDIT_LOG_VIEWER.md). Read-only.

```text
DESKTOP
Audit · Telehealth   [Date ▾][Event ▾][Cause ▾][Session id]                      [Export]
When      Event                Actor      Session  Cause            Confirmed  │ Detail
10:40:41  attempt_ending       system     s-7f2a   consent_expired  —          │ lapse 10:40:00
10:41:09  attempt_ended        system     s-7f2a   consent_expired  ✓          │ lag 69 s
10:12:30  participant_removed  L.Example  s-91c0   —                ⚠ not yet  │ ids and codes only

TABLET                              MOBILE
[filters ▾]                         [filters]
rows: time · event · cause ›        10:41 attempt_ended
(drawer detail)                     consent_expired · ✓ lag 69 s ›
```

- Views: unconfirmed closures, unconfirmed recording stops, lapse-to-closure lag above threshold, denied
  admissions.
- No media, no clinical text, no patient name in event rows; opening the patient record is its own audited read.
- States: empty; no permission; export refused without permission.
- A11y: times carry seconds and zone; lag is text, not a color bar.
- Open: who holds this view; lag threshold; retention of connection metadata (privacy officer).

### 20. Future AI Scribe review

**Future. Off. Not built; no control leads here today.** Patient Workspace + Documentation Workspace: the draft
is reviewed beside the existing M8 note.

```text
DESKTOP (future)
ⓘ AI-assisted draft. Not part of the record until you write and sign your own version.
┌ Draft (read-only) ─────────────┐ │ ┌ Your note (M8, existing) ───────────┐
│ ✨ suggested text, by section  │ │ │                                     │
│ model · version · session      │ │ │                                     │
│ [Insert section] [Discard all] │ │ │                        [Save][Sign] │
In the room, shown to everyone: "Scribe is listening (audio only)"   [Stop scribe]

TABLET (future)                     MOBILE (future)
[Draft] │ [Note]                    [Draft] [Note] tabs
[Insert] [Discard]                  [Insert] [Discard]

TODAY, ALL WIDTHS: no scribe control, indicator or tab is shown.
```

- Nothing is inserted, signed, ordered or released without a clinician action; no "accept all and sign".
- Future states: not every participant consented (scribe does not join; a late joiner waits until it has left);
  opted out; kill switch; removal unconfirmed; scribe failed, visit and charting unaffected.
- A11y: AI text is marked by label and glyph, not tint alone; the listening indicator is announced on change.
- Open: ADR and governance approval, consent type, excluded workflows, transcript retention (see the readiness
  design).

## 5. Contract gaps these screens expose

To settle before building; this document assumes none of them.

| Screens | Needed | Who |
|---|---|---|
| 1, 2, 6 | List and summary reads of sessions and waiting participants | engineering |
| 6, 11 | A way for the clinician's screen to learn of a new request (poll or push) | engineering |
| 9 | Family participant role and a join path without a portal account | engineering, counsel |
| 18 | Tenant configuration and health reads and writes | engineering, owner |
| 19 | A telehealth filter or read over the audit trail | engineering |
| 5 | Whether a device-test result is stored at all | privacy officer |

## 6. Wireframe review

For the owner and leads: the wording in §2, the portal safety footer, the assumed breakpoints and countdown
thresholds, and each screen's **Open** line.
