# Manual Runbook — Telehealth Recertification Face-to-Face and G0679 Reconciliation

> **In person only for now.** No video platform is approved. Every recertification face-to-face is in person; the telehealth steps apply only after a platform is approved and the runbook is revised and signed again. Chosen platform: self-hosted LiveKit, not yet active.

**Status:** DRAFT for approval by the clinical director and the billing lead. Not in force until both sign section 9.
**Applies to:** recertification face-to-face encounters conducted by video with service dates from January 1, 2027 through December 31, 2027.
**Why this exists:** from January 1, 2027 every telehealth recertification face-to-face must be reported on the hospice claim with HCPCS G0679. ChartWarden's automated path is not approved for production. Until it is, this manual process is the control.
**Prepared:** 2026-12-23. Items in [brackets] must be filled in by the owner before approval. Each **open decision** must be answered before approval.

This runbook uses no new software. It does not authorize video visits through the ChartWarden video room; that stays off until the vendor agreement is confirmed.

**Media platforms.** LiveKit is to be self-hosted. LiveKit Cloud is not authorized for production or for any patient information. No native media is activated at this stage: self-hosted LiveKit is not an available platform under this runbook.

---

## 1. Roles

| Role | Responsibility |
|---|---|
| Performer (hospice physician or hospice nurse practitioner) | Checks eligibility, conducts the encounter, documents and attests it personally |
| Certifying physician | Receives the findings, writes the narrative, certifies. A nurse practitioner never certifies |
| Clinical lead [name] | Keeps the telehealth F2F log current; resolves clinical exceptions |
| Biller [name] | Monthly reconciliation of the log against each claim |
| Billing lead [name] | Holds and releases claims; owns MAC correspondence |
| Compliance / privacy officer [name] | Approves the video platform and the moratorium interpretation; rules on exceptions |

**Corrections (decided 2026-12-24).** The privacy officer makes corrections and replacements of a face-to-face. The second approver is a second doctor, a different person from the first approver; an admin or orgadmin cannot be the second approver. A correction is a new record; the mistaken one is noted in the log. Record both approvers in the log.

---

## 2. Before the encounter: eligibility

A telehealth face-to-face is allowed only if **every** line is satisfied. If any answer is "no" or "not sure", schedule an in-person encounter instead.

| # | Check | How |
|---|---|---|
| 1 | The encounter is solely for hospice recertification | Purpose stated when scheduling |
| 2 | The patient is entering a third or later benefit period, and the encounter date is no more than 30 calendar days before that period starts | Benefit period dates in the chart |
| 3 | The encounter date is on or before December 31, 2027 | Calendar |
| 4 | The patient is not in an area where a hospice enrollment moratorium bars telehealth | Current CMS position (moratorium FAQ, question 15, revised 12/21/2026): the nationwide moratorium does not remove this option for a hospice that is already enrolled. To "Is the patient in a hospice enrollment-moratorium area?" answer **No** for the CMS nationwide moratorium alone; **Yes** if CMS has named a moratorium for the patient's specific area; if unsure, ask Compliance |
| 5 | The hospice is not under CMS enhanced oversight | [Compliance confirms and dates the check; re-check monthly] |
| 6 | The performer is enrolled in Medicare, or is a valid opt-out practitioner | [Clinical lead verifies in PECOS or the opt-out record; write the date verified in the log] |
| 7 | The encounter will be two-way, real-time **audio and video** with the patient | Audio-only does not qualify |
| 8 | The video platform is approved for patient information | None approved. Chosen: self-hosted LiveKit, not yet active. Never LiveKit Cloud. Until approved, schedule in person. |

---

## 3. During the encounter

**If the visit is cut or cannot start (decided 2026-12-24):** use the one short script approved by the clinical lead: phone the patient or caregiver, move to a phone or in-person visit per the care plan, and chart the call. A telephone visit is never the face-to-face.

1. Confirm the patient's identity and where the patient is.
2. Confirm that you can see and hear the patient and the patient can see and hear you, in real time.
3. A caregiver may help, but the patient must be present on video. A caregiver alone does not qualify.
4. **If video fails and cannot be restored:** stop treating it as the face-to-face. Finish any urgent clinical conversation by telephone, document it as a telephone contact, and schedule an in-person face-to-face inside the 30-day window. Record the failed attempt in the log (section 5) as "not completed".
5. A brief interruption that is recovered is acceptable if, in your clinical judgment, you completed an adequate audio-and-video encounter.

---

## 4. Documentation and attestation

### 4.1 What the performer must record

- The date the encounter actually took place.
- That it was conducted by two-way, real-time audio and video, and that the patient was present.
- The platform used.
- The clinical findings, in the performer's own words.
- The performer's signature and the date signed.
- If the performer is a nurse practitioner or is not the certifying physician: a statement that the clinical findings were given to the certifying physician.

### 4.2 Recording it in ChartWarden

Use the face-to-face record on the patient's Election and Certification screen.

**Always:**

- State in the attestation that audio and video were both live and that the patient was present.
- Write in the log who answered the eligibility questions.
- Complete the **Attest** step. Signing a clinical note does not attest the face-to-face.

Only the performer completes and attests a telehealth face-to-face.

1. **Schedule** the face-to-face for the benefit period, naming the performer.
2. **Complete** it: enter the actual encounter date; choose location **Telehealth**; answer the three eligibility questions.
   - For the question "Is the patient in a hospice enrollment-moratorium area?": answer **No** for the CMS nationwide moratorium alone; **Yes** if CMS has named a moratorium for the patient's specific area; if unsure, ask Compliance.
   - Check the location and date before completing. If either is wrong afterwards, tell the clinical lead; the correction is made under section 1, and billing excludes the mistaken record.
3. **Attest** it. The performer must do this personally, signed in as themselves.
   - **Use the written attestation** (at least 100 characters), and include every item in 4.1.
   - **Do not use "link a signed note"** until told otherwise.
4. The certifying physician then completes the certification and narrative as usual, explaining why the face-to-face findings support the prognosis.

Do not record a telephone-only contact as Telehealth.

---

## 5. The telehealth F2F log

The clinical lead keeps one log, [access-controlled location, never this repository], with one row per telehealth face-to-face **attempt**, entered the same day. The log, not the software, is the source for billing reconciliation.

| Column | Notes |
|---|---|
| Log number | Sequential, never reused |
| Patient identifier | Chart number only |
| Benefit period number and start date | |
| Encounter date | The actual date |
| Performer and role | Physician or nurse practitioner |
| Eligibility answered and completed by | Person who completed the ChartWarden record |
| Performer enrollment verified on | Date from check 6 |
| Outcome | Completed by audio and video / Not completed |
| Platform | |
| Attested on | Date of the performer's attestation |
| ChartWarden record | Yes / No / Entered in error |
| Used for recertification? | Yes / No (for example, replaced by a later in-person encounter) |
| Claim month | Month containing the encounter date |
| G0679 reported on claim | Claim identifier and date, or "held" with the reason |
| Reconciled by / date | Biller's initials |

---

## 6. Monthly reconciliation and billing

Do this before releasing each claim whose dates of service include a logged telehealth encounter.

**Every hold in this runbook is applied by hand by the biller and billing lead. Do not rely on the software to apply it, and do not use a role override to release a held claim.**

**Rule:** each telehealth recertification face-to-face completed on or after January 1, 2027 is reported as its own dated line: HCPCS **G0679**, revenue code **0657**, line date equal to the encounter date, on a hospice claim with type of bill **81X** or **82X**. It is an administrative expense and adds no payment.

**The claim month is the month of the encounter date**, even when the benefit period it supports begins the following month.

### Steps

1. List every log row whose encounter date falls in the claim's date range.
2. For each row with outcome "Completed by audio and video" and an attestation date: confirm the claim has one G0679 / 0657 line dated that day. A row entered in error gets no line; a row not used for recertification is held (E3).
3. For each G0679 line on the claim: confirm a matching log row. A line with no log row is removed after the clinical lead confirms.
4. Confirm the type of bill is 81X or 82X and that no G0679 line is dated before January 1, 2027.
5. For each log row completed by audio and video but **not attested**: hold the claim and escalate to the clinical lead. Do not release it with or without the line.
6. Record the result in the log.

### Units and charge: not yet settled

CMS's instruction does not state the units or the charge for a G0679 line. **Hold every claim that needs a G0679 line until the MAC answers in writing.** Do not submit with assumed, default or placeholder values. Record the MAC's written answer here: units [ ], charge [ ], source and date [ ].

**Open decision with the owner. Interim hold (not a decision), 2026-12-24:** escalate a held claim after 14 days. The timely-filing limit and the sequential-billing effect are to be confirmed in writing by the MAC or counsel.

### If claims are built in ChartWarden

Check each of these by hand:

| Situation | What to do |
|---|---|
| Telehealth encounter completed but not yet attested | Hold the claim until attested, or until the clinical lead rules it out |
| Two telehealth encounters for the same benefit period | Compare with the log; hold and raise exception E2 |
| Telehealth encounter entered in error, then a correct record added | Remove the mistaken one per the log; clinical lead confirms |
| Telehealth attempt followed by an in-person encounter | Exception E3 |
| Two telehealth encounters on the same date | Hold and raise exception E2 |

### If claims are built in another billing system

Add the G0679 line manually from the log, following the rule above and the MAC's answer on units and charge.

---

## 7. Exceptions

| # | Situation | Action |
|---|---|---|
| E1 | Video failed; encounter not completed | No G0679. Log as "not completed". In-person encounter inside the window |
| E2 | Two completed telehealth encounters on the same date, or two for one period | Hold the claim. Ask the MAC how to report. Never merge or drop one on your own |
| E3 | A telehealth encounter took place but a later in-person encounter was used for recertification | Hold the claim. This question is open with the MAC |
| E4 | Encounter was telephone-only but recorded as Telehealth | Not a face-to-face. Compliance reviews; in-person encounter required; no G0679 |
| E5 | Encounter outside the 30-day window, performer not eligible, or any check in section 2 failed after the fact | Compliance reviews before certification and before billing |
| E6 | Claim returned by the MAC for the G0679 line | Do not resubmit with changed values on a guess. Record the return reason; billing lead contacts the MAC |
| E7 | Claim already submitted and a G0679 line was missing or wrong | Correct through the MAC's adjustment process; record both claim identifiers in the log |
| E8 | ChartWarden is rolled back to an earlier release, or a video vendor or media service is switched off | Use the approved external platform or an in-person encounter. After a rollback, do not complete telehealth face-to-face records in ChartWarden until engineering confirms; log the encounter here. Hold every claim needing a G0679 line. Review each record entered during the affected period before billing |

---

## 8. Questions sent to the MAC

Record the date sent, the reference and the answer for each. The exact wording and the response fields are in [`MAC-CLARIFICATION-PACKAGE.md`](./MAC-CLARIFICATION-PACKAGE.md); record answers there.

1. (Q1) Units for a G0679 line.
2. (Q2) Charge: zero, nominal or actual.
3. (Q3) Two distinct telehealth encounters on one date: one line or two.
4. (Q4) Whether an encounter on a free or internally hosted platform is reported the same way.
5. (Q7, Q13) Any modifier or rendering-provider requirement on the line; whether the January 2027 platform modifiers apply to hospice institutional claims at all.
6. (Q14) Whether a telehealth encounter that was not the one relied on for recertification is reported.
7. (Q7) Handling on adjustment and replacement claims, and for claims submitted between January 1 and January 4, 2027.

[Confirm our assigned MAC and contact route before sending.]

---

## 9. Approval and review

**Sign-off.** Signing confirms that every open decision and [bracket] above is resolved in writing. Completed and signed copies are kept outside this repository.

| | Name | Signature | Date |
|---|---|---|---|
| Clinical director | | | |
| Billing lead | | | |
| Compliance / privacy officer | | | |

| Field | Entry |
|---|---|
| Runbook version (commit) approved | |
| Effective date | |
| Conditions or exceptions attached | |

Review this runbook when the MAC answers, when CMS revises the transmittal, the provider article or the moratorium FAQ, and when ChartWarden's automated path is approved. Keep the log and MAC correspondence with the hospice's billing records for the applicable retention period. **Open decision with the owner. Interim hold (not a decision), 2026-12-24:** retain the log and the MAC correspondence for 7 years until counsel confirms the period.

**Sources checked 2026-12-23:** 42 CFR 418.22; CMS Transmittal R13944CP (Change Request 14495); MLN Matters MM14495; CMS home health and hospice moratorium FAQ (revised 12/21/2026). This runbook is an operating procedure, not legal advice.
