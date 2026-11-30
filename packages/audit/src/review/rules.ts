// @chartwarden/audit — the security detection rules that review the audit trail (CW-MON-01; HIPAA §164.308(a)(1)(ii)(D),
// §164.308(a)(5)(ii)(C); SOC 2 CC7.2–CC7.3).
//
// A rule is DATA. The evaluator (./evaluate.ts) and the review job (apps/backend/.../security-review-job.ts) never name
// a rule, so a control that needs "alert when this audit event happens" adds ONE entry below and nothing else:
//
//   { id: "closure.policy_changed", kind: "always", lane: "org", severity: "warn", controls: ["CW-AC-48"],
//     title: "…", eventTypes: ["m8.encounter.closure_policy_changed"] }
//
// The table-driven test (`security-review-rules.test.ts`) builds a positive and a negative fixture from every entry, so
// a new rule is exercised without a new test, and its event types are checked against the action catalog.
//
// TWO LANES, because the trail has two shapes:
//   · `org`      — events with an organization (break-glass, authz denials, exports, reads). Read per organization under
//                  `withOrgContext`, so RLS scopes the read.
//   · `platform` — pre-organization authentication events (login, failed login, lockout). They have no tenant yet, so
//                  they are org-NULL rows (the SECURITY DEFINER platform writer) that no tenant context can read. Read once
//                  per tick under an audited `withPlatformContext`.
//
// NO PHI. A finding carries rule ids, counts, windows, event ids and a subject REFERENCE (a user id, a /24 network prefix,
// a truncated credential hash) — never a name, a note, a patient or a free-text reason.

import { AUDIT_ARCHIVE_ACTIONS } from "../actions/m1";

export const SECURITY_REVIEW_RULES_VERSION = "2026-11-29.3";

export type SecurityReviewLane = "org" | "platform";
export type SecuritySeverity = "info" | "warn" | "critical";

/** What a burst / distinct rule groups events by. */
export type SubjectKind = "actor" | "ip_prefix" | "account_hash";

const MINUTE_MS = 60_000;

interface RuleBase {
  /** Stable id: it is in every alert, in the runbook and in the fingerprint. Never reuse a retired id. */
  readonly id: string;
  readonly title: string;
  readonly lane: SecurityReviewLane;
  readonly severity: SecuritySeverity;
  /** The register controls this rule serves (`compliance/controls.yaml` ids), for traceability. */
  readonly controls: readonly string[];
}

/** A recurring monthly slot in UTC: one day of the month and the minutes of that day, `[fromMinute, toMinute)`. */
export interface MonthlySlotUtc {
  readonly dayOfMonth: number;
  readonly fromMinute: number;
  readonly toMinute: number;
}

/** True when `instantMs` falls inside `slot`. An instant that is not a valid time is outside it (fail closed). */
export function inMonthlySlotUtc(slot: MonthlySlotUtc, instantMs: number): boolean {
  const at = new Date(instantMs);
  const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
  return at.getUTCDate() === slot.dayOfMonth && minute >= slot.fromMinute && minute < slot.toMinute;
}

/** Any matching event is a finding (rare, high-signal events: break-glass, a destruction certificate, …). */
export interface AlwaysRule extends RuleBase {
  readonly kind: "always";
  readonly eventTypes: readonly string[];
  /**
   * For an event a scheduled job raises on purpose: an event inside this slot is the expected path and is not a finding; one
   * outside it is. Absent = every matching event is a finding.
   */
  readonly expectedSlotUtc?: MonthlySlotUtc;
}

/**
 * The audit.archive job's slot: its cron is `30 3 2 * *` (apps/backend AUDIT_ARCHIVE_CRON, a server on UTC), so the 2nd of the month
 * from 03:30 to the end of that UTC day (a long month or the queue's retries run past 03:30). A unit test keeps this equal to the cron.
 */
export const AUDIT_ARCHIVE_SLOT_UTC: MonthlySlotUtc = {
  dayOfMonth: 2,
  fromMinute: 3 * 60 + 30,
  toMinute: 24 * 60,
};

/** At least `threshold` matching events for one subject within `windowMs`. */
export interface BurstRule extends RuleBase {
  readonly kind: "burst";
  readonly eventTypes: readonly string[];
  readonly subject: SubjectKind;
  readonly threshold: number;
  readonly windowMs: number;
}

/** At least `threshold` DISTINCT `distinctOf` values for one subject within `windowMs` (one account, many networks). */
export interface DistinctRule extends RuleBase {
  readonly kind: "distinct";
  readonly eventTypes: readonly string[];
  readonly subject: SubjectKind;
  readonly distinctOf: SubjectKind;
  readonly threshold: number;
  readonly windowMs: number;
}

/**
 * One actor read or disclosed at least `threshold` distinct records within one fixed `windowMs` bucket. Read-audit events
 * are the highest-volume rows in the trail, so this is aggregated IN SQL (the reader) and never streamed to the job.
 * Org lane only. Fixed buckets: a burst split across a bucket edge counts half in each (the stated limit).
 */
export interface BulkAccessRule extends RuleBase {
  readonly kind: "bulk_access";
  readonly lane: "org";
  readonly threshold: number;
  readonly windowMs: number;
}

export type SecurityRule = AlwaysRule | BurstRule | DistinctRule | BulkAccessRule;
export type SignalRule = AlwaysRule | BurstRule | DistinctRule;

/**
 * Credential-throttle budgets (packages/auth `CREDENTIAL_THROTTLE_POLICY`: 5 failures per username, 30 per IP, in a
 * 10-minute window). The thresholds below sit around them: the throttle REFUSES at its budget, these rules ALERT.
 */
const AUTH_WINDOW_MS = 10 * MINUTE_MS;

export const SECURITY_RULES: readonly SecurityRule[] = [
  // ── platform lane: pre-organization authentication events ────────────────────────────────────────────────────────
  {
    id: "auth.brute_force_by_network",
    title: "Many failed sign-ins from one network (credential spraying / brute force)",
    kind: "burst",
    lane: "platform",
    severity: "warn",
    controls: ["CW-MON-01"],
    eventTypes: ["m2.auth.login_failed", "m2.auth.account_locked"],
    subject: "ip_prefix",
    threshold: 15, // under the throttle's 30 per IP, so the alert fires before the refusal does
    windowMs: AUTH_WINDOW_MS,
  },
  {
    id: "auth.brute_force_by_account",
    title: "One account kept failing after its failed-attempt budget was spent",
    kind: "burst",
    lane: "platform",
    severity: "warn",
    controls: ["CW-MON-01"],
    eventTypes: ["m2.auth.login_failed", "m2.auth.account_locked"],
    subject: "account_hash",
    threshold: 10, // twice the throttle's 5 per username: the attacker carried on through the lockout
    windowMs: AUTH_WINDOW_MS,
  },
  {
    id: "auth.distributed_attack_on_account",
    title: "One account failed from several networks at once (credential stuffing)",
    kind: "distinct",
    lane: "platform",
    severity: "critical",
    controls: ["CW-MON-01"],
    eventTypes: ["m2.auth.login_failed", "m2.auth.account_locked"],
    subject: "account_hash",
    distinctOf: "ip_prefix",
    threshold: 3,
    windowMs: AUTH_WINDOW_MS,
  },
  {
    // "Impossible travel" WITHOUT geolocation: the trail carries /24 prefixes, not coordinates, and nothing in the repo
    // resolves an address to a place. One user signing in from three networks inside an hour is the cheap proxy; a true
    // distance-over-time check needs a geo source and is the stated remainder of CW-MON-01.
    id: "auth.rapid_origin_change",
    title: "One user signed in from several networks within an hour (impossible-travel proxy)",
    kind: "distinct",
    lane: "platform",
    severity: "warn",
    controls: ["CW-MON-01"],
    eventTypes: ["m2.auth.login_succeeded"],
    subject: "actor",
    distinctOf: "ip_prefix",
    threshold: 3,
    windowMs: 60 * MINUTE_MS,
  },
  {
    // The audit.archive functions write these rows themselves (migration 1584), so a read or detach of a closed month is seen
    // whoever calls it. The job's legitimate calls land in its monthly slot; anything else is the archive login (or a database
    // superuser) reading every tenant's closed audit month, or taking one out of audit_event, off schedule. One alert per
    // event, so a whole-month read off schedule raises MAX_ALERTS_PER_RULE_PER_RUN alerts and one review.alert_flood notice.
    id: "archive.closed_month_access_off_schedule",
    title: "A closed audit month was read or detached outside the audit.archive job's monthly slot",
    kind: "always",
    lane: "platform",
    severity: "critical",
    controls: ["CW-MON-01", "CW-AU-01"],
    eventTypes: [AUDIT_ARCHIVE_ACTIONS.partitionRead, AUDIT_ARCHIVE_ACTIONS.partitionDetached],
    expectedSlotUtc: AUDIT_ARCHIVE_SLOT_UTC,
  },
  // ── org lane: tenant-scoped events ───────────────────────────────────────────────────────────────────────────────
  {
    id: "access.break_glass_invoked",
    title: "Emergency (break-glass) access was invoked",
    kind: "always",
    lane: "org",
    severity: "critical",
    controls: ["CW-MON-01"],
    eventTypes: ["m3.breakglass.invoked"],
  },
  {
    // USE of a glass, not just its invocation. Every gated read a glass opens, at ANY clinical stage (patient, order,
    // admission, discharge, encounter, eMAR, HOPE, the patient's IDG history), is one critical `m3.breakglass.access`
    // row written by the one shared gate, so a single rule covers every stage: the row names the actor, the patient and
    // the glass, never what was read. A chart open is a few dozen gated reads, so the threshold sits above one patient's
    // chart and below a walk through many; it is the stated starting point, tuned from production (CW-AC-03).
    id: "access.break_glass_heavy_use",
    title: "One user opened a large number of reads under emergency (break-glass) access",
    kind: "burst",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01", "CW-AC-03"],
    eventTypes: ["m3.breakglass.access"],
    subject: "actor",
    threshold: 150,
    windowMs: 15 * MINUTE_MS,
  },
  {
    // The per-user daily cap on break-glass invokes (CW-AC-03) refused someone. Every refusal writes one critical
    // `m3.breakglass.cap_reached` row (user, cap, count in the window: never a patient or a typed reason), so the
    // rule is `always`: a user asking for emergency PHI access past their cap is either a real emergency the cap is
    // blocking or a walk through charts, and Compliance decides which.
    id: "access.break_glass_cap_reached",
    title: "A user was refused emergency (break-glass) access: their daily limit is spent",
    kind: "always",
    lane: "org",
    severity: "critical",
    controls: ["CW-MON-01", "CW-AC-03"],
    eventTypes: ["m3.breakglass.cap_reached"],
  },
  {
    // A tenant changed its break-glass policy (the co-sign requirement or the per-user daily cap, CW-AC-03). One administrator
    // holding `breakglass_policy.manage` and a fresh step-up can switch the two-person control off or raise their own cap, so
    // every change is a finding, not only a weakening: it is rare, and Compliance should hear about it either way. Each change
    // writes one `m3.breakglass.policy_changed` row with the old and the new values (a boolean and a count, nothing else).
    id: "access.break_glass_policy_changed",
    title: "A tenant's break-glass policy (co-sign requirement or per-user daily cap) was changed",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01", "CW-AC-03"],
    eventTypes: ["m3.breakglass.policy_changed"],
  },
  {
    id: "access.privilege_escalation_blocked",
    title: "A privilege-escalation attempt was blocked",
    kind: "always",
    lane: "org",
    severity: "critical",
    controls: ["CW-MON-01"],
    eventTypes: ["m3.authz.escalation_blocked"],
  },
  {
    id: "access.authorization_denial_burst",
    title: "One user was refused authorization repeatedly (probing for access)",
    kind: "burst",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01"],
    // m3.authz.denied is SAMPLED (D5), so the observed count is a floor on the real attempts.
    eventTypes: ["m3.authz.denied"],
    subject: "actor",
    threshold: 10,
    windowMs: 15 * MINUTE_MS,
  },
  {
    id: "access.bulk_record_access",
    title: "One user read or disclosed an unusually large number of distinct records",
    kind: "bulk_access",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01"],
    threshold: 100,
    windowMs: 15 * MINUTE_MS,
  },
  {
    id: "access.auditor_session_activated",
    title: "An external auditor session was activated",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01"],
    eventTypes: ["m2.auditor_enrolment.activated"],
  },
  {
    id: "access.second_factor_disabled",
    title: "A user turned off their second factor",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01"],
    eventTypes: ["m2.auth.2fa_disabled"],
  },
  {
    id: "export.request_burst",
    title: "One user requested several audit exports within an hour",
    kind: "burst",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01"],
    // Only exports that leave an audit event are visible here; a module that audits its own export adds its event type.
    eventTypes: ["m4.audit_export.requested"],
    subject: "actor",
    threshold: 3,
    windowMs: 60 * MINUTE_MS,
  },
  {
    id: "privileged.role_grant_burst",
    title: "One user assigned many roles in a short time",
    kind: "burst",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01"],
    eventTypes: ["m3.role.assigned"],
    subject: "actor",
    threshold: 10,
    windowMs: 15 * MINUTE_MS,
  },
  {
    // An `always` rule, not a burst: a self-grant is anomalous by definition (the UI never offers one and a second administrator
    // records an administrator's own licence), so one refused attempt is worth a look. It serves CW-AC-46: the licence roster is
    // the fact the visit-create gate trusts and the HOPE signer-licence check (#1206) reads. The route refuses the grant, so this is an
    // attempt; no grant by the caller to their own
    // membership can succeed through the API (the register row names the unguarded seed and direct-database paths).
    id: "privileged.credential_self_grant_attempt",
    title: "A member tried to record a professional licence on their own membership",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-MON-01", "CW-AC-46"],
    eventTypes: ["m17.credential.self_grant_refused"],
  },
  {
    id: "privileged.mass_deactivation",
    title: "One user deactivated several accounts in a short time",
    kind: "burst",
    lane: "org",
    severity: "critical",
    controls: ["CW-MON-01"],
    eventTypes: ["m2.user.deactivated"],
    subject: "actor",
    threshold: 5,
    windowMs: 15 * MINUTE_MS,
  },
  {
    // CW-AC-46. One refusal is routine (a licence that lapsed, or one not entered yet); the same signer refused three times
    // inside an hour is someone who keeps trying to sign clinical records without an active licence in the discipline, which
    // compliance must hear about. Burst, not `always`: a rollout that finds many licences unrecorded would otherwise raise an
    // alert per retry, where this raises one per signer per hour (ALERT_COOLDOWN_MS). An organization in SHADOW (the per-organization
    // switch, hope_signer_licence_policy) records the same event with `mode: shadow` for each unlicensed signature it let through,
    // so this counts those too: a shadowed rollout alerts exactly as an enforced one does.
    id: "signature.licence_refusal_burst",
    title:
      "One user was refused (or, in shadow, would have been refused) a HOPE signature repeatedly: no active licence in the record's discipline",
    kind: "burst",
    lane: "org",
    severity: "warn",
    controls: ["CW-AC-46", "CW-MON-01"],
    eventTypes: ["m10.signature.licence_refused"],
    subject: "actor",
    threshold: 3,
    windowMs: 60 * MINUTE_MS,
  },
  {
    // CW-AC-46. Lowering the licence check is rare and deliberate (a platform operator, a reason, a step-up), and nothing expires it:
    // an organization left in shadow signs unlicensed records for as long as nobody notices, and a low-volume unlicensed signer never
    // reaches the burst rule's threshold. So every change of the mode is itself a finding, the one reminder that shadow was entered
    // (and, on the return to enforce, that it ended). `always`: one alert per change.
    id: "signature.licence_policy_changed",
    title: "An organization's HOPE signer-licence check was put in shadow (or returned to enforce)",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-AC-46", "CW-MON-01"],
    eventTypes: ["m10.signature.licence_policy_changed"],
  },
  {
    // The tenant-offboarding shred (`data.destruction_certified`, M34) is NOT here: it is written against an organization that is
    // being closed, which the org lane (active and suspended organizations) does not review.
    id: "destructive.data_destruction_approved",
    title: "A data-destruction certificate was approved",
    kind: "always",
    lane: "org",
    severity: "critical",
    controls: ["CW-MON-01"],
    eventTypes: ["m4.destruction_certificate.approved"],
  },
  {
    id: "integrity.audit_chain_mismatch",
    title: "The audit hash chain no longer verifies (the log was altered)",
    kind: "always",
    lane: "org",
    severity: "critical",
    controls: ["CW-MON-01", "CW-AU-01"],
    eventTypes: ["audit.integrity_mismatch"],
  },
  {
    // The policy that decides whether a blocked clinician is refused is set by a DON or a tenant administrator with step-up and no
    // second person (CW-AC-48): a change to off, or to a long threshold, is only ever seen by someone who reads the trail. One alert
    // per write, whichever way it moved.
    id: "closure.policy_changed",
    title: "The visit-note closure policy was changed (the setting that decides whether late notes block a clinician)",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-AC-48"],
    eventTypes: ["m8.encounter.closure_policy_changed"],
  },
  {
    // Written by the grant itself when it is the third or later for one clinician and kind within seven days (the grant service, not
    // this table, counts: a burst rule groups by the acting user, which is the grantor, not the clinician kept unblocked).
    id: "closure.override_chained",
    title: "One clinician was released from the visit-note closure block again and again (chained overrides)",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-AC-48"],
    eventTypes: ["m8.encounter.closure_override_chained"],
  },
  {
    id: "draft.policy_changed",
    title: "The visit-note draft switch was changed (the per-tenant setting behind the draft and its sign gate)",
    kind: "always",
    lane: "org",
    severity: "warn",
    controls: ["CW-AC-49"],
    eventTypes: ["m8.encounter.draft_policy_changed"],
  },
];

/**
 * After an alert for (rule, subject), a later finding for the same pair that starts within this long of that alert's window is
 * held back: a sustained attack alerts about once an hour per subject, not once per run. (`always` rules are one alert per event
 * and are not subject to it.)
 */
export const ALERT_COOLDOWN_MS = 60 * MINUTE_MS;

/**
 * Findings about the REVIEW ITSELF rather than about an event, so they are not in `SECURITY_RULES` (nothing evaluates them over
 * events): the run raises them when it could not do its job completely. Each has a runbook anchor like any rule.
 */
export const REVIEW_NOTICE_RULES = {
  alertFlood: {
    id: "review.alert_flood",
    title: "More new findings than one run raises: the rest were not raised one by one",
    severity: "critical",
    controls: ["CW-MON-01"],
  },
  incompleteScan: {
    id: "review.incomplete_scan",
    title: "The review could not read everything it should have (a read cap was hit, or it resumed after a long gap)",
    severity: "warn",
    controls: ["CW-MON-01"],
  },
} as const;

/** The rules of one lane. */
export const rulesForLane = <R extends SecurityRule>(
  rules: readonly R[],
  lane: SecurityReviewLane,
): readonly R[] => rules.filter((r) => r.lane === lane);

/** The widest window any rule looks back over: the scan range reaches this far before the cursor so a burst that straddles a run is seen whole. */
export const maxRuleWindowMs = (rules: readonly SecurityRule[]): number =>
  rules.reduce((widest, r) => (r.kind === "always" ? widest : Math.max(widest, r.windowMs)), 0);

/** Every event type the signal rules of `rules` look at (the reader's SQL prefilter). */
export const signalEventTypes = (rules: readonly SecurityRule[]): readonly string[] => [
  ...new Set(rules.flatMap((r) => (r.kind === "bulk_access" ? [] : r.eventTypes))),
];
