# Runbook: security alerts and the review of the audit trail (CW-MON-01)

Operator and security-officer runbook. The audit trail (M4) records what happened; since CW-MON-01 a scheduled job **reviews** it, raises
an alert for each finding, and writes down that it did. This is how it runs, what to configure, how to read the review log, and what to
do for each alert. Control: `compliance/controls.yaml` CW-MON-01 (HIPAA §164.308(a)(1)(ii)(D) information-system activity review,
§164.308(a)(5)(ii)(C) log-in monitoring; SOC 2 CC7.2, CC7.3). Code: `packages/audit/src/review/`,
`apps/backend/src/modules/04-audit/jobs/security-review-job.ts`.

## 1. What runs

- **Queue `audit.security_review`, every 15 minutes**, in the worker process (the M4 audit workers; an API-only replica does not
  run them). It needs the platform database login (`DATABASE_PLATFORM_URL`); without it the boot log says
  `M4 audit workers disabled` and **nothing is reviewed**. One run per scope at a time (a database advisory lock): a second replica
  or an overlapping tick skips that scope.
- **Two lanes per run.**
  - *Platform lane* (once): the sign-in events written before an organization is known (`m2.auth.login_failed`,
    `m2.auth.account_locked`, `m2.auth.login_succeeded`). They are org-less rows no tenant context can read, so they are read under an
    audited platform context (job id `m4.security_review`; every entry is a `platform.bypass_invoked` audit row).
  - *Org lane* (every active or suspended organization): that organization's own events, under its own tenant context. A closed
    organization is not reviewed, and neither is the tenant-offboarding shred event (written against an organization being closed).
- **Each run** reads what happened since the last clean review, evaluates the rules (`SECURITY_RULES`), raises every **new** finding
  once, and appends the review record. "Once" means: not the exact finding already raised (a fingerprint of rule + subject + trigger
  event), and, for a pattern rather than a single event, not the same rule and subject again within **one hour** of an alert for it.
  A sustained attack therefore alerts about once an hour per subject, not once per run.
- **Bounded, not prevented.** At most 10 individual alerts of one rule and 50 in all per run (so decoys minted for one rule cannot
  crowd out another); any further new findings are rolled into **one** `review.alert_flood` alert (counted in the run's
  `suppressed`), which itself pages at most about once an hour. This throttles rather than drops: a finding still inside the one-hour
  look-back is raised by a later run, and an older one survives only as the `suppressed` count and in the audit log. An attacker who
  can mint findings can still keep the destination busy at the cap; they cannot pin the cursor. Delivery is one alert at a time, most
  severe first, and stops at the first failed delivery or after 30 seconds. A destination that permanently rejects one alert (an HTTP
  4xx) therefore holds the alerts behind it until it is fixed: the job fails loudly each run meanwhile.
- **A run that could not deliver an alert** (a failed delivery, or the stop above) is recorded `delivery_failed`, does not move the
  cursor, and fails the BullMQ job. The next run tries the rest again; what was delivered is not repeated. The job failure raises the
  DLQ notice, **which uses the same webhook**: when the destination itself is down, what remains is the failed-job log and the audit
  record, so watch for failed jobs as well as for alerts. A worker that was down resumes where it stopped, up to one day back; a
  longer gap is recorded as `catchUpCapped` **and** raised as a `review.incomplete_scan` alert, not hidden.
- Delivery happens inside the run's database transaction (the scope's lock has to span it). If anything after a delivery fails, the
  transaction rolls back and the next run sends that alert again: delivery is **at least once**, and `correlationId` is the alert's
  fingerprint so a receiver can drop a repeat.
- **The first run of a scope reviews the previous 24 hours**, so enabling it can raise a burst of alerts for events already in the log.

## 2. Configuration

Nothing here is applied by the code change; an operator sets it.

| Setting | What it does |
|---|---|
| `OPS_ALERT_WEBHOOK_URL` | The destination, **the same variable the DLQ and platform-ops notices use**. It must be **https** (plain http only to the loopback): anything else is a loud *failed* delivery that sends nothing. Each alert is one `POST` of `{ kind: "security_alert", summary, details, correlationId, occurredAt }`. A `2xx` is *delivered*; any other status (a redirect included: redirects are refused), or a 5 s timeout, is *failed* and retried by the next run. |
| *(unset)* | The alert is still logged (`🔒 security alert [...]`) and recorded with `delivery: no_destination`, the run is `ok`, and the boot log warns once. **That is not monitoring**: no human is told, and those alerts are never re-sent once a webhook is set. Production must set the webhook. |
| `DATABASE_PLATFORM_URL` | Required (see above). The platform login holds **no SELECT on `audit_event`** (migration 1566 removed the column grant of 1561; migration 1582 took the audit.archive functions, which return closed months in full and can detach one, off the platform login too: section 7): the org-less lane reads the sign-in events through three SECURITY DEFINER readers, `m4_review_platform_signals`, `m4_review_platform_cursor` and `m4_review_platform_raised_alerts`, and the platform carrier needs EXECUTE on them (the migration grants it where the carrier exists, and `bun run db:provision-roles` grants it on every run). Check: `SELECT has_function_privilege('chartwarden_platform', 'public.m4_review_platform_cursor()', 'EXECUTE');` is true and `SELECT has_any_column_privilege('chartwarden_platform', 'audit_event', 'SELECT');` is false. **What the readers return:** the org-less `m2.auth.login_failed`, `.account_locked` and `.login_succeeded` rows and, since migration 1584, the org-less `m1.audit_archive.partition_read` and `.partition_detached` rows (null for the three sign-in keys), as an id, an instant, the event type, an actor id and three context keys (`userId`, `ipPrefix`, `emailHash`), plus the cursor and five alert keys of the review's own org-less records: never a tenant's row, never free text. **Bounds:** a window of at most 25 hours, no older than 48 hours and at most 20 001 rows (the alert memory: 48 hours, 10 000 rows); a call outside them is refused with SQLSTATE 22023, so the platform lane fails loudly rather than reading less than it thinks. The readers' owner, `chartwarden_audit_reviewer`, is NOLOGIN and row security admits it org-less rows only. **If the platform lane fails with 42501** either the EXECUTE grant is missing (run `bun run db:provision-roles`) or an older release is running against a database that already has migration 1566 (it still selects `audit_event` directly: roll the release forward). **With 22023** one of the bounds above was exceeded: a review constant (`MAX_CATCH_UP_MS`, `MAX_SIGNAL_ROWS`) or a platform rule's window was raised past it (the alert memory reaches back `MAX_CATCH_UP_MS` + the widest rule window + the one-hour alert cooldown, which must stay within 48 hours), a platform rule was added on an event type other than the three sign-in events, or the app host's clock is more than ten minutes ahead of the database's. Raise the bound in a new migration, or fix the clock; the unit test `security-review-reader.test.ts` fails first when the constants and the migration drift. |

`details` is the alert and nothing else: rule id, severity, counts, ISO window, event ids, a subject *reference* (a user id, a /24
network prefix, or the first 12 characters of a credential hash), the organization id, and the runbook anchor. No name, note, patient or
free text. Open the sample event ids in the audit log for the rest. (The 12 characters of a credential hash are the start of an
unsalted SHA-256 of the email address: they let a reader correlate with the trail, but a reader who can guess the address can confirm
it. Treat the destination as workforce-confidential, like the audit log.)

**Open decisions (owner: security officer; not made by the code):**

1. **Which production destination reaches a human** (an on-call paging channel, not a log or an unwatched channel), and a test alert sent
   to it once it exists. **Set and test it before the change that enables this deploys**: alerts raised while it is unset are recorded
   `no_destination` and never re-sent, and the first run reviews the previous 24 hours. Record the receiver in the BAA register
   (CW-BA-01): its vendor and whether a BAA or a "PHI-free metadata only" decision covers it (an alert carries organization and user
   ids, a /24 prefix and a short credential-hash reference, no PHI).
2. **Who reviews, and who covers them.** Name the reviewer(s) and the backup, and the response time per severity (suggested:
   `critical` within the hour, `warn` the same business day).
3. **Whether security alerts get their own channel** apart from ops notices (today they share `OPS_ALERT_WEBHOOK_URL`).
4. **Where a disposition is recorded** (the ticket id of each alert, keyed by `fingerprint`) so the weekly review below has an outcome
   to read.

## 3. Reading the review log

Two audit event types (retained 7 years). An organization's rows are sealed by the audit hash chain when it is enabled for that
organization; the **org-less platform-lane rows are in no seal** (the chain is per organization), so that lane's evidence is the
append-only table and the database's own controls, not a tamper-evident chain:

- `m4.security_review.completed`: one per scope per run. `context`: `status` (`ok` / `delivery_failed`), `lane`, `windowFrom`,
  `windowTo`, `eventsScanned`, `findings`, `newAlerts`, `delivered`, `failed`, `noDestination`, `deferred`, `suppressed`,
  `scanTruncated`, `overlapTruncated`, `bulkTruncated`, `catchUpCapped`, `rulesVersion`. Its `windowTo` is the next run's cursor.
- `m4.security_review.alert_raised`: one per alert. `context`: `ruleId`, `subject`, `count`, `windowFrom`, `windowTo`,
  `sampleEventIds`, `fingerprint`, `delivery` (`delivered` / `failed` / `no_destination`).

In product: the audit log search (`GET /api/v1/audit/events?eventType=m4.security_review.alert_raised`) shows an organization's rows to
its `audit.read` holders. The org-less (platform) rows are visible to platform operators with database access:

```sql
-- the weekly review: did every scope get reviewed, and did every alert go out? Per organization, so one scope going dark is
-- not hidden among the others (organization_id is NULL for the platform lane).
SELECT date_trunc('day', created_at) AS day, organization_id, context->>'lane' AS lane,
       count(*) FILTER (WHERE context->>'status' = 'ok')              AS ok_runs,
       count(*) FILTER (WHERE context->>'status' <> 'ok')             AS failed_runs,
       count(*) FILTER (WHERE (context->>'catchUpCapped')::boolean)   AS catch_up_capped,
       count(*) FILTER (WHERE (context->>'scanTruncated')::boolean
                           OR (context->>'overlapTruncated')::boolean
                           OR (context->>'bulkTruncated')::boolean)   AS read_cap_hit,
       sum((context->>'newAlerts')::int)                              AS alerts,
       sum((context->>'noDestination')::int)                          AS no_destination,
       sum((context->>'suppressed')::int)                             AS suppressed
  FROM audit_event
 WHERE event_type = 'm4.security_review.completed' AND created_at > now() - interval '7 days'
 GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
```

**Weekly review (the HIPAA "regular review" evidence).** Once a week the named reviewer: (a) confirms each lane shows about 96 `ok` runs
a day **per organization** (a scope with none is the signal) and explains any `failed_runs`, `catch_up_capped` or `read_cap_hit`; (b) checks `no_destination` is zero in production (anything
else means alerts went nowhere) and looks at `suppressed`; (c) opens every `alert_raised` of the week and confirms a disposition
exists; (d) records that they did it. Step (d) is a human record: the code does not hold it.

## 4. Responding by rule

Open the `sampleEventIds` in the audit log first. A rule fires on a pattern, so a fire is a question to ask, not proof of an attack.

<a id="auth.brute_force_by_network"></a>
### auth.brute_force_by_network (warn)
15 failed sign-ins or lockouts from one /24 in 10 minutes (the throttle refuses at 30 per address). Check whether the prefix is the
organization's own office or a VPN (a shared network, many users). If not, block the prefix at the edge and look for
`auth.brute_force_by_account` or `auth.distributed_attack_on_account` against the same accounts.

<a id="auth.brute_force_by_account"></a>
### auth.brute_force_by_account (warn)
10 failures plus lockouts against one credential in 10 minutes: the attacker kept going after the account's 5-failure budget was
spent. The subject is the first 12 characters of the credential hash; match it to `emailHash` in the sample events. Contact the user
out of band; reset the password if the account may be exposed.

<a id="auth.distributed_attack_on_account"></a>
### auth.distributed_attack_on_account (critical)
One credential failed from 3 or more networks in 10 minutes: credential stuffing. Treat as an attack on that account: force a password
reset and a second-factor check, review its recent sign-ins (`auth.rapid_origin_change`) and its session activity.

<a id="auth.rapid_origin_change"></a>
### auth.rapid_origin_change (warn)
One user signed in from 3 or more networks within an hour. **This is a proxy for impossible travel, not a distance check**: the trail
holds /24 prefixes, not places, so a phone moving between Wi-Fi and mobile data can fire it. Ask the user; if they cannot account for
it, revoke their sessions and reset the credential.

<a id="archive.closed_month_access_off_schedule"></a>
### archive.closed_month_access_off_schedule (critical)
A closed audit month was read or detached **outside the audit.archive job's monthly slot**: the 2nd of the month, UTC, from 03:30 to the end of that
day (the job's cron is `30 3 2 * *`, on a server in UTC; the queue's retries run minutes later, a long month hours later). The event is
`m1.audit_archive.partition_read` (one page of a closed partition: whole rows of every tenant, `before` and `after` included) or
`m1.audit_archive.partition_detached` (the partition taken out of `audit_event`; the table is kept, never dropped). The archive functions write these rows
themselves (migration 1584), so one exists whoever made the call (the job, the archive login used by hand, a database superuser) **once the caller's transaction commits**:
a caller that rolls back leaves none (section 6), so the absence of an alert is not proof that nothing was read.

Open the `sampleEventIds` in the audit log. `context` holds `caller` (the login that connected), `partition`, `month` (`YYYY-MM`) and `rowCount`; a detach adds
`legalHoldRows` and `manifestVerified` (the caller's own attestation of a verified archive manifest, the one input the legal-hold guard cannot check). Never rows,
never an id of a tenant or a user. Then:

1. **Was it the job, late?** `caller` is `chartwarden_audit_archive_login`, the worker log shows the `audit.archive` run, and the time is just past midnight UTC after a
   long month or a queue delay: record the disposition. If an operator ran the archive by hand, ask them to say so and record it.
2. **Anything else is a security incident (CW-IR-01).** A `caller` that is not the archive login (the migration superuser, an unknown login), a read while no run is
   configured (`AUDIT_ARCHIVE_BUCKET` unset), or a detach nobody asked for means someone holds the archive credential or the migration login and read every tenant's
   closed audit month. Disable the login (`CHARTWARDEN_AUDIT_ARCHIVE_REVOKE=true`, section 7 step 5) and rotate its password; list everything read from the
   `partition_read` rows of that `caller` and `partition`; preserve the database.
3. **A detach off schedule** removed a month from every `audit_event` scan. It is reversible by a DBA (`ALTER TABLE audit_event ATTACH PARTITION <partition> FOR VALUES …`
   with the month's own bounds); the job never does it, and the rows were never deleted.

This rule raises one alert per event, and a whole-month read is one event per page (2,000 rows), so an off-schedule read raises 10 alerts and one `review.alert_flood`
whose `count` is the rest. A listing (`m1.audit_archive.candidates_listed`: caller, hot window, partition count) is recorded but not alerted on.

<a id="access.break_glass_invoked"></a>
### access.break_glass_invoked (critical)
Emergency access was invoked in the organization. Break-glass must be co-signed after the fact: confirm the co-signature happens
(`m3.breakglass.cosigned`) and that the clinical reason fits. The tenant's compliance officer is also paged in-app by the M36 consumer
(GAP-010); this alert is the second line.

<a id="access.break_glass_heavy_use"></a>
### access.break_glass_heavy_use (warn)
One user opened 150 or more gated reads under emergency access in 15 minutes. Every read a glass opens is one critical
`m3.breakglass.access` audit row, whatever the clinical stage (patient, order, admission, discharge, encounter, eMAR, HOPE, the
patient's IDG history): the row's `resource_type` is the guarded action (`admission.read`, `encounter.read`, …), its `resource_id`
is the patient, and its context carries the break-glass event id. One rule therefore covers every stage, and the alert carries only
the user reference, the count and the window, never what was read. A glass covers ONE patient and only reads: it never opens a
write, a second patient, a meeting (which spans patients), a provider-entity scope, or any step-up ceremony. A burst this large is
therefore many reads of one patient's chart. Open the sample events, take the break-glass event id from their context, and compare
the volume and the reason on `m3.breakglass.invoked` with what a covering clinician needs. If it does not fit, revoke the glass
(`POST /api/v1/breakglass/:id/revoke`), review the user's other activity in that window, and treat it as possible snooping. The
threshold is a starting point, tuned from production.

<a id="access.break_glass_cap_reached"></a>
### access.break_glass_cap_reached (critical)
A user tried to open emergency access after spending their per-user daily limit (default 5 grants in any rolling 24 hours, set per
tenant with `PUT /api/v1/breakglass/policy`), and was refused with `429 BREAKGLASS_DAILY_CAP_REACHED`. Every grant counts whatever
became of it (revoked, expired, still waiting for a co-signature), so revoking does not hand the quota back. The row
(`m3.breakglass.cap_reached`) carries the user reference, the cap and the count only, never a patient or the reason typed. Two readings:
a real emergency the cap is blocking, or a walk through charts. Reach the user first: if the need is real, review their earlier grants
in the window (`GET /api/v1/breakglass`: patient, reason, co-signature) and either raise the tenant's cap for the shift or let a second
clinician open the chart; if the earlier grants do not fit a clinical story, treat it as possible snooping. A cap that fires often for
ordinary on-call staff is set too low for the tenant, so raise it deliberately, with the change on record (`m3.breakglass.policy_changed`).

<a id="access.break_glass_policy_changed"></a>
### access.break_glass_policy_changed (warn)
A tenant's break-glass policy was changed through `PUT /api/v1/breakglass/policy`: the co-sign requirement, the per-user daily cap, or
both. One administrator holding `breakglass_policy.manage` and a fresh step-up can turn the two-person control off or raise their own
cap, so every change raises this alert, not only a weakening. The row (`m3.breakglass.policy_changed`) carries the user reference and the
old and new values (a boolean and a count), nothing else, and the organization's own write-audit row (`organization.update`) records the
same change from the database. Confirm with the user that the change was intended and ticketed. A loosening (co-sign off, a higher cap)
with no clear reason is a reason to revert it (`PUT` the previous values) and to review that user's recent grants
(`GET /api/v1/breakglass`).

<a id="access.privilege_escalation_blocked"></a>
### access.privilege_escalation_blocked (critical)
Someone tried to grant a role beyond their own and was refused. Find the actor in the sample event, ask why, and review what else they
touched in that window.

<a id="access.authorization_denial_burst"></a>
### access.authorization_denial_burst (warn)
One user was refused 10 times in 15 minutes. Denials are **sampled**, so the real count is higher. Usually a mis-scoped role or a
broken integration; a person walking the application for access looks the same, so check what they were refused.

<a id="access.bulk_record_access"></a>
### access.bulk_record_access (warn)
One user read or had disclosed 100 or more distinct records in a 15-minute bucket (fixed buckets: a burst split across a bucket edge
counts half in each, so the real number can be higher). A census-style task (an audit, a report) is the benign cause. Otherwise treat
as possible exfiltration: confirm the user's role needs that reach, and review their other activity.

<a id="access.auditor_session_activated"></a>
### access.auditor_session_activated (warn)
An external auditor completed enrolment and holds a read-only session. Confirm an engagement is live and the auditor is expected.

<a id="access.second_factor_disabled"></a>
### access.second_factor_disabled (warn)
A user turned off their authenticator. Confirm with the user; an attacker with a stolen session removes the second factor first.

<a id="export.request_burst"></a>
### export.request_burst (warn)
Three or more audit exports requested by one user within an hour. Only exports that leave an audit event are visible (today the audit
export); a module that audits its own export adds its event type to this rule.

<a id="privileged.role_grant_burst"></a>
### privileged.role_grant_burst (warn)
One user assigned 10 or more roles in 15 minutes. Bulk onboarding is the benign cause; otherwise review who received which role.

<a id="privileged.credential_self_grant_attempt"></a>
### privileged.credential_self_grant_attempt (warn)
A member holding `membership_credential.grant` tried to record a professional licence on **their own** membership
(`m17.credential.self_grant_refused`; CW-AC-46). The route refused it (403 `CREDENTIAL_SELF_GRANT_REFUSED`) and wrote no row, so this is
an attempt, not a grant. One refused attempt fires one alert (no burst threshold): a self-grant is anomalous, because the visit-create
gate and the HOPE signer-licence check (CW-AC-46, #1206) read the licence roster and a second administrator records an administrator's own licence. The sample event's `context` holds the
membership id (the actor and the target are the same) and the closed discipline (`credentialType`), no licence number and no free text.

What to ask:
1. **Is the licence real?** Ask the member for the state-board verification, out of band. The usual benign cause is an administrator
   who is also a nurse recording their own licence through the screen; have another administrator record it (that grant needs a fresh
   step-up and is audited with the grantor's membership id).
2. **Has anything been signed on it?** Open the audit log for the member's `hope.timepoint_signed` and `hope.sfv_completed` events and `membership_credential` row
   changes (`granted_by_membership_id`) since the alert. A grant by another member close in time to this refusal, for the same
   discipline, is the collusion case: **two permission holders can still record each other's licence** (no second-approver workflow
   exists; see the CW-AC-46 register row).
3. **Several in a short time**, or the same member repeating it after being told why: treat as an attempt to forge a signing
   credential; remove `membership_credential.grant` from the member's roles while you investigate.

A self-grant **cannot succeed through the API** (route and service both refuse it). A `membership_credential` row whose
`granted_by_membership_id` equals its `membership_id` was written outside the API (the demo seed scripts do this on purpose; a
direct database write would too): list them with
`SELECT id, organization_id, membership_id, credential_type, created_at FROM membership_credential WHERE granted_by_membership_id = membership_id;`
and expect only seeded demo organizations in production-like databases.

<a id="privileged.mass_deactivation"></a>
### privileged.mass_deactivation (critical)
One user deactivated 5 or more accounts in 15 minutes. Offboarding a team is the benign cause; otherwise treat as sabotage and
reinstate (`m2.membership.reinstated`) while you investigate.

<a id="signature.licence_refusal_burst"></a>
### signature.licence_refusal_burst (warn)
One user was refused a HOPE signature three or more times in an hour because they hold no active licence in the record's discipline
(`m10.signature.licence_refused`, CW-AC-46). An organization running in **shadow** (see the rollout below) is not refusing: its
unlicensed signatures go through and each leaves the same event with `mode: shadow`, which this rule counts the same, so a rollout
still alerts once per signer per hour. The event says why: `no_active_licence` (nothing active on the signing day: never
recorded, expired, suspended or revoked) or `wrong_discipline` (an active licence, but not the one the record is attributed to), and
the licence kinds held. The usual cause is a roster that was never filled in or a renewal not yet entered: have an administrator with
`membership_credential.grant` record the current licence (Scheduling, clinician credentials), after confirming it with the clinician's
own board record, then tell the clinician to sign again with a **new** Idempotency-Key (the refusal is replayed for 24 h on the same
key). If the licence really has lapsed, the clinician may not sign: reassign the record to a licensed clinician. A user who keeps
trying without a licence is a conduct matter for the compliance officer, not a data fix. There is no override: the check reads only the
signer's membership and the record's frozen discipline. (A seam outage is not this alert: it answers 503
`M10_SIGNER_LICENCE_UNVERIFIABLE` and leaves only a log line.) "The signing day" is the organization's own calendar day
(`organization.settings.org_timezone`, `America/New_York` when unset), so a licence that ends today still signs this evening and one
that starts tomorrow does not sign yet; check the organization's timezone before reading a refusal near midnight as a lapse. The
`/sign` route is rate limited (10 a minute per user, 5 a minute per user on one record): a user who keeps trying adds at most 10 refusals a minute (about 600 an hour)
to this trail, and the `429 RATE_LIMITED` answers past it leave no audit row, so a count here is a floor on what was attempted.

**Rolling the licence check out to an organization (operator procedure).** Read this first, because the order matters:

- **The check ENFORCES by default, from the deploy.** An organization with no setting refuses an unlicensed signature at the first
  deploy that carries this change. The shadow switch (the table and the routes) ships in that same release, so it is **not** a soak
  you can start before the deploy: for an organization that is live at the merge, steps 1 and 2 must be done BEFORE the merge (the
  merge is held until they are), and shadow is the valve for the days after it (a clinician nobody listed) and the pre-enforcement
  window for organizations onboarded later.
- **No tenant role holds the switch by default.** `hope.admin.signer_licence_policy` is a `platform` key that lowers a compliance
  control. The tenant materializer and the seed scripts withhold it from org admins and every other tenant role (superadmin in the
  platform organization holds it but cannot act inside a tenant organization), and a tenant administrator cannot grant it to themselves.
  The operator grants it directly (a `role_permission` row, through the operator tooling or a migration) to the one named
  person who will run steps 3 and 4, who needs an active membership in that organization (the grant store reads nothing else), and
  removes the grant afterwards. The call needs a fresh step-up (break-glass does not satisfy it) and refuses an AI principal.
- **Every change is audited** (`m10.signature.licence_policy_changed`: the previous and new mode and the reason) and raises the CW-MON-01
  alert `signature.licence_policy_changed` (below).

1. **Back-fill the licences.** Every clinician who signs HOPE records needs a current licence recorded for the discipline they sign
   as (RN `rn`, NP `np`, MD or DO `md`, LPN or LVN `lpn`): `POST /api/v1/memberships/:membershipId/credentials`, or Scheduling,
   clinician credentials, confirmed against the clinician's own board record.
2. **Run the read-only last-90-day query** at the end of this section, as the operator on the organization's database (never from an
   agent session). It lists the people who signed a HOPE record in the last 90 days and hold no active licence at all today; fix every
   one, then compare each signer's record discipline with their licence kind for the wrong-discipline case.
3. **If the organization must run unlicensed signatures for a while, put it in shadow, with a reason.**
   `PUT /api/v1/hope/admin/signer-licence-policy` with `{"mode":"shadow","reason":"<20-200 characters of plain text>"}`. The reason is
   kept on the row, in the row trigger's snapshot and in the change event, so it is screened for SSN- and MBI-shaped values only (it
   cannot tell a name from a word): **do not name a patient in it**. An unlicensed signature now goes through and leaves an
   `m10.signature.licence_refused` finding with `mode: shadow`. Read the findings until each is explained and fixed (`reason` is
   `no_active_licence` or `wrong_discipline`):

   ```sql
   SELECT context->>'byMembershipId' AS membership, context->>'reason' AS reason,
          context->>'requiredDiscipline' AS discipline, count(*) AS would_be_refusals
     FROM audit_event
    WHERE organization_id = :org AND event_type = 'm10.signature.licence_refused'
      AND context->>'mode' = 'shadow' AND created_at > now() - interval '14 days'
    GROUP BY 1, 2, 3 ORDER BY 4 DESC;
   ```

   **A shadow-signed record is a real, signed, final HOPE record** (read-only, eligible for iQIES submission); nothing marks the record
   itself, and the finding lives only in the trail. Shadow covers a roster that was not filled in, never a wrong signer. For each
   finding, decide with the compliance officer before the record is submitted: record the signer's licence if it was valid on the day
   (the finding is then explained), or have a licensed clinician correct and re-sign the record (`/correct`), or hold the record's
   submission. Name an owner for the list.
4. **Switch to enforce.** `PUT .../signer-licence-policy` with `{"mode":"enforce"}` (no reason; the row's reason is cleared). From the
   next signature an unlicensed one is refused. **Nothing expires a shadow setting**: an organization stays in shadow until this step. The
   only reminders are the change alert (once, when shadow was entered) and the burst rule (only for a signer with three or more
   findings in an hour), so put the end of the shadow window in the operator's calendar.

`GET .../signer-licence-policy` shows the current mode and reason (`enforce` with `configuredAt` null for an organization that never
set one). A seam outage is a 503 in both modes: shadow covers roster data, not an outage. A shadow signature whose finding cannot be
written fails (nothing is signed): shadow records, it does not skip the audit.

The step-2 query:

```sql
WITH org_day AS (  -- the organization's own calendar day, the one the signing check judges (not the session's)
  SELECT (now() AT TIME ZONE coalesce(o.settings->>'org_timezone', 'America/New_York'))::date AS today
    FROM organization o
   WHERE o.id = :org)
SELECT DISTINCT a.signed_by_membership_id
  FROM hope_assessment a, org_day
 WHERE a.organization_id = :org
   AND a.signed_at > now() - interval '90 days'
   AND NOT EXISTS (
         SELECT 1 FROM membership_credential c
          WHERE c.organization_id = a.organization_id
            AND c.membership_id = a.signed_by_membership_id
            AND c.status = 'active' AND c.revoked_at IS NULL
            AND c.effective_at <= org_day.today
            AND (c.expires_at IS NULL OR c.expires_at >= org_day.today));
```

It finds nobody who holds a licence in the WRONG discipline (an RN licence on a record attributed to an NP): compare each signer's
record discipline with their licence kind (RN: `rn`, NP: `np`, MD or DO: `md`, LPN or LVN: `lpn`). A legacy draft with no frozen author
discipline can never be signed on any licence: re-record it with one.

<a id="signature.licence_policy_changed"></a>
### signature.licence_policy_changed (warn)
An organization's HOPE signer-licence check was set to `shadow` (unlicensed signatures now go through, each leaving a finding) or returned
to `enforce` (`m10.signature.licence_policy_changed`, CW-AC-46). The event names the previous and new mode, the reason (for shadow) and the
operator. Confirm it was the planned rollout step, that the person holding the grant is the one named for it, and write down when shadow
must end: nothing expires it, and this alert fires once, at the change. If nobody planned it, treat it as someone lowering a compliance
control: switch the organization back to enforce, remove the grant, and review the shadow findings since.

<a id="destructive.data_destruction_approved"></a>
### destructive.data_destruction_approved (critical)
A destruction certificate was approved. Destruction is irreversible: confirm the retention class and that no legal hold
applies (CW-DS-01) before the executor runs, while there is still time to hold the certificate. (The tenant-offboarding shred is not
reviewed here: it is recorded against an organization that is being closed.)

<a id="integrity.audit_chain_mismatch"></a>
### integrity.audit_chain_mismatch (critical)
The sealed audit hash chain no longer verifies: the log was altered out of band. This is a security incident (CW-IR-01). Preserve the
database and open the integrity run (`audit_integrity_run`) named in the M36 alert.

<a id="closure.policy_changed"></a>
### closure.policy_changed (warn)
A tenant's visit-note closure policy was written (CW-AC-48, ADR-0113 D4): `previousMode`, `mode`, thresholds and `enforceFrom` are in the
`m8.encounter.closure_policy_changed` event the alert points at. The policy is set by the director of nursing or a tenant administrator
with a fresh step-up and no second person, so this alert is the second pair of eyes. Look at the direction: a move to `off`, or to a long
threshold, switches off the check that makes late notes block a clinician, and the event names who did it. Confirm with that person and
the tenant's compliance officer that it was meant (a change ticket, the DON's own decision), not a stolen session. A move toward `block`
is routine and needs only the confirmation. The platform-operator database fallback in `m8-note-closure-policy-reset.md` writes only the
row-trigger event, not this one, so a reset made that way does not alert: its change ticket is the record.

<a id="closure.override_chained"></a>
### closure.override_chained (warn)
A supervisor released a clinician from the closure block for the third time, or more, within seven days (CW-AC-48; the count is of that
clinician's grants of that kind whoever granted them, revoked ones included, so the chain is the clinician's, not the supervisor's). One
override is routine (a long visit, a system outage); a chain keeps a clinician unblocked for as long as anyone keeps granting. Open the
`m8.encounter.closure_override_granted` events for the clinician (`subjectMembershipId` in the alert's sample event): who granted, and the
reason each time (it is on the grant event, not in the alert). Ask the clinician's supervisor why the note is still open; if the notes
are being left open on purpose, the policy (not the override) is the lever, and the grants may be revoked
(`m8.encounter.closure_override_revoked`).

<a id="draft.policy_changed"></a>
### draft.policy_changed (warn)
A tenant's visit-note draft switch was written (CW-AC-49, ADR-0114 VN-D17): `previousEnabled`, `enabled` and `enabledAt` are in the
`m8.encounter.draft_policy_changed` event. The switch is held by the director of nursing and the tenant administrators with a fresh
step-up and no second person. Enabling is refused until the platform phrase corpus release in force has its named clinical review, so an
enable is routine once a release is approved and the tenant's roles hold the source-domain read keys its templates need (a draft is
refused 403 to a clinician without them); a **disable** removes the draft and the sign gate for the tenant, and is always allowed.
Confirm a disable with the person named in the event.

### Alerts about the review itself

<a id="review.alert_flood"></a>
#### review.alert_flood (critical)
More new findings than one run raises (10 of one rule, 50 in all): the first were raised one by one, and this alert stands for the rest
(`count`). Something is producing findings in volume, most likely an attack on the sign-in endpoint (many accounts or networks failing
at once) or a mass change by one administrator. Findings still inside the one-hour look-back are raised by the next runs; any older
one survives only as the run's `suppressed` count and in the audit log. Open the window in the audit log, triage by event type and
subject, and consider blocking at the edge. This alert itself repeats at most about once an hour.

<a id="review.incomplete_scan"></a>
#### review.incomplete_scan (warn)
The review could not read everything it should have. `subject.ref` lists why: `forward_truncated` (the new-events read hit its row cap:
nothing is skipped yet, the next run continues from the last row read, but the review is **falling behind real time**, and a day
behind it starts dropping events, see `catch_up_capped`), `overlap_truncated` (the look-back read hit its row cap, so the oldest
look-back rows were dropped and a burst that began long before the previous run may have been missed), `bulk_truncated` (more
bulk-access buckets crossed the threshold than the aggregate returns), `catch_up_capped` (the worker was down more than a day, and the older part of the gap was not reviewed),
`cursor_stepped` (the read cap was filled by rows stamped in one millisecond, so the cursor stepped past the rest of them). Review the
window in the audit log by hand for what the rule would have caught.

## 5. Adding a detection (how other controls reuse this)

A control that needs "alert when this audit event happens" adds **one entry** to `SECURITY_RULES`
(`packages/audit/src/review/rules.ts`) and one section above; no job, queue, sink or wiring change:

- **`always`**: any event of these types is an alert (a policy changed, a certificate approved). For an event a scheduled job raises on purpose, add
  `expectedSlotUtc` (a day of the month and a UTC minute range): an event inside the slot is expected and is not an alert, one outside it is
  (`archive.closed_month_access_off_schedule`). A rule in the `platform` lane may only name event types the reader `m4_review_platform_signals` accepts (migration 1584 lists them); a test checks it.
- **`burst`**: N events for one subject (actor, network, account) within a window (chained overrides, repeated grants).
- **`distinct`**: N distinct values for one subject within a window.
- Set `lane: "org"` for tenant events. List the register control in `controls`.

Tests enforce the rest: every rule's event types are in the action catalog, each rule gets a positive and a negative fixture generated
from its own definition, and every rule id needs an anchor in this file. The control's row in `compliance/controls.yaml` then drops
"no alert (CW-MON-01 is a gap)" and cites the rule id. Worked examples: `closure.policy_changed` and `closure.override_chained`
(CW-AC-48) and `draft.policy_changed` (CW-AC-49), all `always`, org. A pattern that is NOT about the acting user (the chained override
is about the clinician released, and a burst rule groups by the actor, which is the grantor) is counted where the event is written and
raised as its own event type; a window longer than an hour also widens the look-back of every org-lane rule (`maxRuleWindowMs`), so
add one only on purpose.

## 6. Stated limits

- **The review's own state is audit rows.** Its cursor (`m4.security_review.completed`) and its memory of what it already raised
  (`alert_raised`) are rows in the audit trail, so a writer of the trail (code running in the app pool, or someone with database write
  access) can forge them: a forged `alert_raised` suppresses that alert, and a forged `completed` row stamped "reviewed up to just
  now" skips the gap before it. The cursor is clamped (a row stamped in the future is ignored, and `windowTo` is held to a few minutes
  past the row's own time, so a "reviewed up to next week" row cannot blind the review) but a forgery that looks like a real run
  cannot be told from one. That needs compromise first; the weekly review (per-organization run counts) is how a silent scope shows.
  The advisory lock is likewise takeable by any database role: a held lock makes a scope skip (the job logs each skip but stays green).
- A second-factor removal (`m2.auth.2fa_disabled`) by a session with no bound organization is written org-less, which neither lane
  reads for that event type; only one made inside an organization session alerts.

- Impossible travel is a network-change proxy (section 4), not geolocation; a true check needs a geo source.
- Cross-tenant access attempts return 404 by design and leave no audit event, so there is nothing to alert on.
- Only exports that write an audit event are seen by `export.request_burst`; bulk reads are covered by `access.bulk_record_access`.
- Review runs every 15 minutes: an alert reaches the destination within one run of the event, not instantly.
- The sign-in rules count the network prefix the auth bridge records (a /24 or /48). An address it cannot parse is recorded as
  `unknown` and is ignored by the rules; an IPv4-mapped IPv6 address (`::ffff:a.b.c.d` or `::ffff:cb00:710b`) is recorded as the /24
  of the IPv4 address it wraps, and a compressed or zoned IPv6 address (`2001:db8::1`, `fe80::1%en0`) as its /48 (`2001:db8::/48`,
  `fe80::/48`). Rows written before that fix (#1309) carry the old strings: the shared `::ffff::/48` for mapped clients, and for a
  compressed address a prefix with host bits in it (`2001::1::/48`), so a window that spans the fix may count one network as two.
- Reads are row-capped (20,000 new rows and 5,000 look-back rows per scope per run, and one shared cap across the rule event types),
  so a flood of one event type can crowd out another within a run. The caps are recorded and raised (`review.incomplete_scan`), not silent.
- Suspended organizations are reviewed; closed ones, and the tenant-offboarding shred event, are not.
- Dispositions and the weekly review are human records outside the code (section 2, decision 4).
- **The archive rows (`m1.audit_archive.*`) and what they cannot show.** **The row is part of the caller's own transaction**, so a caller that controls it can read a closed
  month (`BEGIN; SELECT … audit_archive_read_batch(…); ROLLBACK`, or a connection dropped before `COMMIT`) and leave **no row at all**: a holder of the archive credential who
  wants no trace is not stopped by this, only a careless or unaware one leaves one. The job commits, so its calls are recorded. The compensating records are the database's
  statement log and pgaudit, which this review does not read. The slot is a time, not an identity: a committed read by the archive login inside the slot is expected whoever makes
  it, so a leaked archive credential used on the 2nd between 03:30 and midnight UTC raises no alert (the rows still record `caller`, `partition` and `rowCount`, for the weekly
  review). The time is the transaction's **start** (`created_at` defaults to `now()`), and the archive login has no transaction-age bound: a read can run for hours from a
  transaction begun inside the slot, and one held open longer than the review's 60-minute look-back before it commits is stamped too far back to be read. The slot assumes the
  worker's cron runs in UTC. A call that raises (a partition that is not closed, a row-count mismatch, a legal-hold refusal) writes no row, because its transaction rolls back with
  it; the caller's error is the only trace. A refusal before the function runs (EXECUTE refused, 42501) writes none, because nothing ran. The rows are org-less audit rows like the review's own: a writer of the trail can forge or add them, and a
  database superuser who disables the functions' audit call leaves nothing. A `candidates_listed` row is not alerted on.

## 7. Applying the held contract migrations (1566 and 1582)

Two migrations of this control are **contract** migrations, so `deploy.sh` holds them for an operator (exit 75, before any schema change, previous release
untouched). They apply together, in one run, in filename order:

- **1566** removes the platform login's `audit_event` column grant and adds the three bounded readers (the platform lane of the review, section 2).
- **1582** gives the audit.archive functions (`audit_archive_candidates`, `audit_archive_read_batch`, `audit_archive_detach`: a closed audit month read whole,
  and detached) a duty role of their own, `chartwarden_audit_archiver`, and removes EXECUTE on them from every other role (the platform carrier and login, the
  tenant pool, PUBLIC). The monthly job runs on its own login, `chartwarden_audit_archive_login`; the worker builds that login's connection URL from
  `CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD`, which only the `provision` step and the worker receive (step 0).

Nothing needs draining; the order matters:

0. **Only where the archive is on** (`AUDIT_ARCHIVE_BUCKET` is set in `.env.production`): create `<deploy dir>/.audit-archive.env`, mode 0600, owned by the deploy user
   (template `deploy/production/.audit-archive.env.example`), holding one line, `CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD=<secret>` (at least 16 characters, URL-safe: letters, digits and
   `. _ ~ -`, the provisioner refuses anything else; `openssl rand -hex 24` does), before the re-run in step 2. **Not in `.env.production`**: compose loads that file into seven
   services, and this password is for two. `compose.yml` loads `.audit-archive.env` (optional, `required: false`) into `provision`, which creates the login, and into the
   worker, which builds its own connection URL from it and `DATABASE_URL`'s host and database; no other service, and no `environment:` line, names it (`arch:compose-policy`
   fails if one does). Where the archive is off, create no file: nothing is provisioned and the job stays a skip. Set the bucket without it and the
   job **fails** (`AUDIT_ARCHIVE_CREDENTIAL_MISSING`: the queue retries and the DLQ alert fires); it never skips quietly and never borrows the platform pool.
   If the password is already in `.env.production` (it was asked for there before this change), move the line: `preflight.sh` warns while it is still there, and the other
   six services keep it in their environment until it is gone and they are recreated. A hand-set `DATABASE_AUDIT_ARCHIVE_URL` in `.env.production` is the same credential and
   the worker prefers it to the password, so a rotation in `.audit-archive.env` would not reach the worker while it stands: remove it too (`preflight.sh` warns about it as well).
1. Merge and let the deploy run: it stops at the hold and the previous release keeps serving, its platform lane and archive job still working (the grants are still there).
   With the archive on and no usable password it stops earlier, at the preflight (exit 67), and never prints the hold message that carries the apply command: add the password
   (step 0) and run the deploy again. The preflight reads the password from `.audit-archive.env` first (a line for it there decides, even an empty one, as the later `env_file` does in
   compose) and from `.env.production` only as the legacy location, where it is still accepted, with a warning. It refuses when the bucket is set and the password is absent, shorter than
   16 characters, not URL-safe or a `REPLACE_` placeholder in the file that supplies it; a present password is checked even with the bucket unset; a `.audit-archive.env` the deploy user
   cannot read is refused rather than read as absent. It never prints the value.
2. Apply the migrations by hand with the **new** release's image, without `--hold-contract` (the command is in the hold message), and **re-run the deploy straight away**.
   Until the new release is serving: the previous release's platform lane fails each tick (42501), loudly and with nothing recorded (the cursor holds and the next run
   resumes from it; the org lanes are not affected), and its audit.archive job, if it runs (monthly, `30 3 2 * *`, and only with a bucket set), fails with 42501 before it
   reads or detaches anything and is retried. Avoid applying across 03:30 UTC on the 2nd. Every provision run cuts the archive login's open sessions (a deploy, not only a
   rotation), so the same applies to any deploy at that hour: the job's detach is one transaction, so it rolls back and the retry resumes, loudly.
3. The re-run's provision step grants EXECUTE on the 1566 readers and revokes the old column grant again, revokes the archive functions from the platform carrier and
   login again, creates (or rotates) the archive login when `CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD` is set (a rotation cuts that login's open sessions), and **refuses to
   finish** if the platform login can still execute one of the three archive functions (a PUBLIC grant or a membership it does not know of). Check as a superuser:
   `SELECT has_function_privilege('chartwarden_platform_login', 'public.audit_archive_read_batch(text, uuid, integer)', 'EXECUTE');` is false for each of the three
   functions, and `SELECT pg_has_role('chartwarden_platform_login', 'chartwarden_audit_archiver', 'MEMBER');` is false; `chartwarden_audit_archive_login` is the role's only member
   (section 2's two queries cover the 1566 side).
4. Do not roll back to the previous release after the migrations (its platform lane reads `audit_event` directly and its archive job runs on the platform pool; both would
   fail): roll forward. If the re-run fails after the migrations were applied by hand, `deploy.sh` may restore the previous release itself (the schema change it can see is
   empty, so it counts as safe to restore); that release's platform lane and archive job then fail until a re-run succeeds, so re-run until it does.
5. To rotate the archive credential, put the new password in `.audit-archive.env`, re-run the provisioner (`docker compose --env-file .env.production -f compose.yml run --rm --no-deps provision`),
   then recreate the worker (`up -d --no-deps --force-recreate worker`; a deploy does both): the one file feeds both. To disable the login, run the provisioner with
   `CHARTWARDEN_AUDIT_ARCHIVE_REVOKE=true`: removing the file only stops this deploy creating or rotating it, an already provisioned login keeps working with its old password.
   With the archive on, the worker warns at boot when it has no credential, and the job fails at its next run.

**If the archive job fails:** `AUDIT_ARCHIVE_CREDENTIAL_MISSING` means the worker has neither `DATABASE_AUDIT_ARCHIVE_URL` nor `CHARTWARDEN_AUDIT_ARCHIVE_PASSWORD` (step 0: is
`.audit-archive.env` in the deploy dir, readable by the deploy user, with the line uncommented, and was the worker recreated after it was written?). 42501 from the archive login means the login is
not a member of `chartwarden_audit_archiver` (re-run the provisioner with the password) or an older release is running against a migrated database (roll forward).

**Stated limits.** The archive functions are still owned by the account that ran the migrations (the `postgres` superuser in production): detaching a partition needs
ownership of `audit_event`, and reading every tenant's closed month needs BYPASSRLS, so a non-login owner would first have to own the audit trail; that is not done here.
The separation is at the database login and at who receives its password, not at the process or the container. `.env.production` is loaded (`env_file`) into seven services (api,
worker, hl7-listener, migrate, provision, tenant-buckets, seed-runner), so the archive password is kept out of it: it sits in `.audit-archive.env`, which compose loads into
`provision` and the worker alone (`arch:compose-policy` fails if another service, in `compose.yml` or an overlay, gains it, or if the committed `.env.production` example carries
it). The tenant-facing `api` and the other five services never hold it, unlike `CHARTWARDEN_PLATFORM_PASSWORD`. Code that can read the environment of the worker (the process that
runs the job) or of a `provision` run can still build the archive login's URL and call the functions: what is removed is the path through the platform login and the platform pool, and
the path through any other service's environment. Two things nothing refuses: a password an operator leaves in the live `.env.production` puts it back in all seven (`preflight.sh`
warns, offline checks cannot see the live file), and the password is still an environment variable in those two services, not a mounted secret file (a `_FILE` form would
narrow that and is not built). A database superuser, or whoever holds the migration credential, can still call the functions.
The job still detaches only with `AUDIT_ARCHIVE_DETACH=true`. None of the functions writes an audit row of its own (`audit_archive_detach`, `audit_archive_read_batch`,
`audit_archive_candidates`): the job's `platform.bypass_invoked` row (critical, org-less, a job id and a fixed reason, no partition or row count) is the only record of a run,
and a call made straight through the archive login leaves none. "Fails loudly" means the queue retries and the DLQ alert fires; that alert reaches a person only where
`OPS_ALERT_WEBHOOK_URL` is set (section 2), and the first signal of a missing credential is the boot warning, then the run on the 2nd of the month.
