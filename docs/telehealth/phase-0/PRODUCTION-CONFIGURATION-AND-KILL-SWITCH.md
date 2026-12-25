# Production Configuration and Operational Kill Switch — Requirements

**Status:** DRAFT requirements. This document does not confirm that any requirement is met.
**Prepared:** 2026-12-23.

**Applies to** any environment that may process real patient information, for the existing video vendor path and for the self-hosted media service.

---

## 1. Conditions before any environment processes real PHI

1. The environment is permitted to process real PHI. **Decided 2026-12-23:** only production, and only once all keys are in force; every other environment is explicitly declared synthetic-only; unset or mistyped means deny.
2. Deny by default. An environment is exempt from the vendor gate only when explicitly declared synthetic-only. An unset or mistyped value is not exempt.
3. Both keys are present for each vendor path: a signed, in-force register entry covering PHI, and an explicit deployment switch. Credentials alone never enable a vendor.
4. The code-side authorization gate, which refuses to start a video vendor without that authorization, is delivered, tested and in the deployed release.
5. The kill switch of section 4 exists and has been drilled.
6. The rollback controls of section 5 are written and rehearsed.
7. Every item in section 3 is confirmed.

**LiveKit Cloud is not an authorized vendor** for production or for any patient information. LiveKit is to be self-hosted; no native media is activated at this stage.

**Decided 2026-12-23:** the approved-agreement fact is the bundled read-only register, changed only by reviewed commit; any configuration value may only further restrict, never grant. No automated agent sets an agreement to signed.

---

## 2. Vendor authorization record, per environment

One record per environment and per vendor path. No contract text, price or contact detail belongs in it.

Vendor paths: (a) existing video vendor; (b) hosting of the self-hosted media zone; (c) any TURN or relay provider.

| Field | Entry |
|---|---|
| Environment | |
| Vendor path | |
| Register entry id | |
| Register state (pending / signed) | |
| Coverage includes PHI | |
| Effective date | |
| Expiry date | |
| Deployment switch state | |
| Confirmed by (role) | |
| Confirmed on | |

Missing, pending, expired, not yet effective, revoked or unreadable means not authorized. Losing authorization denies media and processing only; the rest of the application stays available and staff use the approved fallback.

---

## 3. Production configuration facts the owner must confirm

Each item stays open until a named role dates it. Completed records, including the forms in sections 2 and 4.8, are kept outside this repository.

| # | Fact to confirm | Confirmed by | Date |
|---|---|---|---|
| C1 | What production actually runs: release, environment values and deployed configuration | | |
| C2 | Whether an executed agreement exists with the existing video vendor, and whether it covers PHI | | |
| C3 | Production does not carry the video vendor credentials unless its register entry reads signed | | |
| C4 | No environment other than production holds real patient data together with vendor credentials | | |
| C5 | Production and non-production use separate vendor projects and separate credentials | | |
| C6 | Vendor credentials are held only in server-side secret storage, and someone can revoke them at the vendor | | |
| C7 | Whether any video room, call or recording has already run against real patients | | |
| C8 | Whether ChartWarden produces the hospice's claims today | | |
| C9 | Earlier production billing check | Closed | 2026-12-24 |
| C10 | For the self-hosted media zone: hosting and relay agreements, and that no media service is deployed or reachable before activation is approved | | |
| C11 | Who receives an alert for an expired or lapsed agreement | | |

**Decided 2026-12-24:** the privacy officer plus an admin or orgadmin re-confirm this list (C1–C11): before the first gated deploy, after every release and every vendor, hosting or credential change, and at least quarterly.

**Decided 2026-12-24:** production claim checks are a person-only step, made by the privacy officer, an admin or an orgadmin. No agent touches production claims.

---

## 4. Operational kill switch and vendor revocation

### 4.1 Requirements for the switch

- Platform-wide, read at each vendor operation and not only at startup, so it takes effect without a deploy.
- Absent value or read error means **off**. No tenant setting can override it.
- Every change is audited with actor, time and reason.
- It covers both paths: the video vendor and the self-hosted media service. It must cover the latter before that service is activated.

### 4.2 Who may act

**Decided 2026-12-23:** platform-operator role only, never a tenant setting, audited; new joins and recordings are refused at once and visits in progress are ended. Restoring needs the same role.

**Decided 2026-12-24:** the clinical lead approves one short script for a patient whose visit is cut or cannot start: phone the patient or caregiver, move to a phone or in-person visit per the care plan, and chart the call.

### 4.3 What is switched off

| Item | Existing video vendor | Self-hosted media service |
|---|---|---|
| New rooms | Yes | Yes |
| Join credentials | Yes | Yes |
| Recording | Yes | Yes |
| Transcription and AI processing of media | Yes | Yes |
| Media ingress (SFU and TURN) | Not applicable | Yes: no public media port answers |

### 4.4 Procedure

1. Record the reason and the person acting.
2. Switch off.
3. End active rooms and recordings, and remove participants through the vendor console or media control plane. An expired join credential does **not** end a session already in progress.
4. Revoke vendor API keys and webhook secrets (self-hosted: server keys).
5. Remove the vendor values from the environment.
6. Notify the security and privacy leads and the clinical lead; staff move to the approved fallback.
7. Preserve audit records and required evidence; assess incident and breach duties.

**If the switch cannot be used,** the stop is steps 3 to 5 followed by a restart. Whoever is on call must be told this.

### 4.5 Verification

- A join request and a credential request are refused on the running system.
- A recording start is refused.
- The vendor console or media control plane shows no active room, participant or recording.
- Self-hosted: no public media or relay port answers.
- The revoked credential is rejected by the vendor.
- The audit entry exists.

### 4.6 Restoring

Only a platform operator restores, and only after: the cause is resolved; the register entries are re-checked as signed and in force; the deployment switch is re-confirmed; and new credentials are issued (revoked ones are never reused). After restoring, a join is verified on a synthetic session before real use.

### 4.7 What stays enforced while off and after any restore or rollback

- The vendor authorization gate.
- Authentication, access control, tenant isolation and audit.
- Clinical eligibility and attestation rules, and clinical documentation in ChartWarden.
- Claim holds required by the manual runbook, applied by staff.
- Signed records and submitted claim snapshots, which are never deleted or rewritten.
- Vendor failure never removes or reverses a regulatory reporting obligation.

### 4.8 Drill

Before activation and periodically after: switch off on a running isolated stack with synthetic data, verify 4.5, restore per 4.6, record date and result.

| Drill date | Environment | Performed by (role) | Result |
|---|---|---|---|
| | | | |

---

## 5. Rollback controls

- Prefer rolling forward.
- Before rolling back past any release that added a telehealth control (face-to-face attestation, note linkage, claim reporting, vendor gate): remove the vendor values or switch off; stop telehealth face-to-face completion and hold G0679 claims under the manual runbook (exception E8). These are staff instructions, not software controls.
- The deploy process may restore the previous release automatically after a failed additive deployment. Therefore confirm C3 **before the first gated deployment**.
- Additive migrations stay in place. Signed and submitted records are never deleted.
- A rollback blocked by a contracting migration follows the operator runbook; it is not forced.
- Rehearse one release back on an isolated stack and show: vendor unreachable, no new non-compliant completion used, G0679 claims held, newer records readable.

**Decided 2026-12-23:** rely on the operational hold (vendor values removed or switch off; face-to-face completion and G0679 claims held under the manual runbook; roll forward preferred). No contracting migration unless the owner later chooses a guard.

---

## 6. Other decisions

| Subject | Status |
|---|---|
| Claim action when a corrected face-to-face is already on a submitted claim | Decided 2026-12-24 as a working default that may be overridden: hold; no automatic void or resubmission; manual review under the manual runbook |
| Social-work telephone lines (revenue code 0569) | Open decision with the owner. Interim hold (not a decision), 2026-12-24: hold every 0569 line |
