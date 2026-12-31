# CHARTWARDEN_UI_AUTH

Version: 1.0
Status: Screen Specification
Module: Authentication & Session (M02)

---

## Purpose

The Authentication surface covers every pre-application identity flow: sign-in, MFA
challenge, organization selection, password reset, invitation acceptance, the idle
screen-lock, and the step-up challenge. It is the front door for all four session classes
(staff, auditor, external collaborator, funeral home).

---

## Primary Users

- Staff (all clinical and administrative roles)
- Auditor (engagement magic-link)
- External Collaborator (per-patient magic-link)
- Funeral Home (post-death magic-link)

---

## Layout Pattern

Use Auth Flow.

```text
Centered Card
  Brand / Context
  Step Content (single focused action)
  Primary Action
  Secondary / Recovery Links
```

---

## Flows

- **Sign in** (`/login`) — email + password, or passkey. Explain that a passkey may be used from
  another device and that password sign-in may ask for an authenticator code next.
- **MFA challenge** (`/login/2fa`) — current 6-digit authenticator code or one-time recovery code.
  If the phone is unavailable, offer the saved-code path and clear administrator recovery guidance.
- **Organization select** (`/login/organization`) — multi-org users pick an org; the choice
  binds the session (one-time). If the selected role requires an unenrolled factor, route directly
  to the matching first-time setup. If a factor exists but was not proved, explain how to sign in
  with that factor and resume.
- **Authenticator setup** (`/login/security`, settings at `/security/authenticator`) — confirm
  password, scan an in-browser QR or enter its setup key manually, verify the first code, then show
  one-time recovery codes and require an acknowledgement before returning to organization selection.
- **Passkey setup** (`/login/passkey`, settings at `/security/passkeys`) — explain this device,
  security-key and nearby-device choices; after a role-required registration, ask the user to sign
  in with the new passkey before continuing.
- **Password reset** (`/forgot`, `/reset-password`) — request → confirm; token TTL 15 minutes.
- **Accept invitation** (`/invite/:token`) — validate token → set password (live policy
  meter) → verify email → enroll mandatory MFA (TOTP or passkey per role) → land in org.
- **Auditor access link** (`/auditor/redeem?org=…#token=…`) — the emailed single-use link of an audit
  engagement. The token rides the URL fragment (never sent to a server) and is scrubbed from the address
  bar; nothing is redeemed until the auditor presses *Start auditor session*, so a mail scanner that follows
  the link cannot burn it. Success starts an enrolment-stage `auditor` session bound to ONE engagement and
  hands over to *Auditor enrolment*; replay, expiry, revocation and a not-yet-open window are refused with a
  plain explanation.
- **Auditor enrolment** (`/auditor/enrol`) — M2 §7.7. Two steps on one card, in the redesign kit: (1) read the
  versioned BAA / engagement terms in a scrollable read-only field, type your full name, tick the box and
  *Accept terms*; (2) *Set up an authenticator* the first time (manual key + code, then ten recovery codes shown
  ONCE behind a "saved" acknowledgement) or enter the authenticator / a recovery code on later engagements. Five
  wrong codes lock entry for 15 minutes (the card says when). When both are done the session becomes the
  read-only engagement session (10-min idle, ends at the engagement window) and *Continue* opens it. SMS is
  never offered.
- **Screen-lock overlay** — after 5 minutes idle; soft re-auth (password / biometric /
  passkey); session stays alive until absolute timeout.
- **Step-up challenge** (full-page chrome-less route `/step-up` — deliberately outside the app shell, not a modal) — triggered by privileged actions; WebAuthn or TOTP only
  (**never** SMS); a successful login seeds a 5-minute step-up window.

---

## MFA Factors

Every staff role needs a second factor: authenticator app (TOTP) or passkey. `org_admin`,
`platform_ops` and platform-duty roles must use a passkey; TOTP does not replace it. SMS is not
offered by the current staff sign-in flow.

---

## Statuses

- User: `Invited`, `Active`, `Suspended`, `Deactivated`.
- Membership: `Pending`, `Active`, `Suspended`, `Revoked`.
- Invitation: `Pending`, `Accepted`, `Expired`, `Revoked`.

---

## Session & Security Rules

- Session classes carry distinct timeouts (staff: 15-min idle / 8h work / 24h absolute;
  auditor: 10-min idle, no concurrency; external/funeral: bounded magic-link windows).
- Lockout after 3 failed attempts within 60 seconds (tenant may tighten to 2).
- **No in-session org switch** — switching organizations signs out and back in.
- Impersonation is disabled; support access is the audited Support / Impersonation flow.

---

## Accessibility

First-class (the population includes low-vision and assistive-tech users): WCAG 2.2 AA,
full keyboard path, visible focus, screen-reader labels on every field, no time-only
challenges without an accessible fallback.

---

## Error / Edge States

- Invalid or expired token (reset / invite) → re-request path.
- MFA locked out → recovery guidance.
- Membership suspended/revoked at login → contact-admin message (no PHI).

---

## Actions

- Sign in · Sign in with passkey
- Verify authenticator app · Use a one-time recovery code
- Set up authenticator app · Verify first code · Save recovery codes
- Register and verify a passkey
- Select organization
- Request / confirm password reset
- Accept invitation · enroll MFA
- Re-authenticate (screen-lock / step-up)

---

## Pencil Notes

Create versions for:

- Sign in (password vs passkey)
- MFA challenge (TOTP / one-time recovery code)
- Authenticator app setup (QR / manual key / first-code confirmation / recovery codes)
- Passkey setup and nearby-device sign-in
- Organization select (multi-org)
- Accept invitation (multi-step)
- Screen-lock overlay
- Step-up modal
