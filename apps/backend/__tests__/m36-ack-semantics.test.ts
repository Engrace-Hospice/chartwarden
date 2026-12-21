// M36 WP 1.6 — receipt-semantics ratchet. A `message_receipt` is `delivered` (fanned out to the recipient's
// inbox server-side, NOT device delivery) or `read` (the recipient explicitly read it in the foreground).
// Nothing about a receipt is an acknowledgement: clinical acknowledgement exists only in the Phase 4
// message_acknowledgment_* tables (ADR-0056 item 1). This scan keeps the word, the status literal and the
// retired `acked_at` column from creeping back onto a read/open/delivery path in the M36 surface.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = join(__dirname, "../../..");
const ROOTS = [
  "apps/backend/src/modules/36-messaging",
  "packages/messaging/src",
  "apps/web/src/modules/36-messaging",
];
const FILES = ["apps/web/src/shell/alert-inbox.tsx", "apps/web/src/shell/notification-bell.tsx"];

/** Files allowed to use the words, each WITH a reason (a ratchet: add only for a real, different meaning). */
const WORDING_ALLOWLIST: Readonly<Record<string, string>> = {
  "apps/backend/src/modules/36-messaging/routes/death-notification-routes.ts":
    "M36 death-notification cascade (ADR-0098) the routes: an explicit per-recipient acknowledgment action; reading the list never acknowledges a notice",
  "apps/backend/src/modules/36-messaging/emergency/emergency-service.ts":
    "ADR-0106 the emergency message service: each frozen recipient's explicit, self-only acknowledgment instant and the author's who-has-not-acknowledged read; opening a message still writes only a read receipt",
  "apps/backend/src/modules/36-messaging/emergency/emergency-sweep.ts":
    "ADR-0106 the re-alarm sweep: it alarms the recipients who have not taken the explicit acknowledgment and stops when they do; it labels no delivery, open or read receipt",
  "apps/backend/src/modules/36-messaging/routes/emergency-routes.ts":
    "ADR-0106 the routes of the emergency message: an explicit per-person acknowledgment action; opening a message never acknowledges an emergency",
  "apps/backend/src/modules/36-messaging/routes/emergency-typebox.ts":
    "ADR-0106 the request and response shapes of the emergency message; they carry the explicit acknowledgment instant, never a receipt state",
  "apps/backend/src/modules/36-messaging/routes/ack-broadcast-routes.ts":
    "WP 6.8 (ADR-0097) the routes of the acknowledge-required broadcast: an explicit per-person acknowledgment action; opening an announcement still writes only a read receipt and never an acknowledgment",
  "apps/backend/src/modules/36-messaging/routes/ack-broadcast-typebox.ts":
    "WP 6.8 (ADR-0097) the request and response shapes of the acknowledge-required broadcast; they carry the explicit acknowledgment instant, never a receipt state",
  "apps/web/src/modules/36-messaging/ack-broadcast.tsx":
    "WP 6.8 (ADR-0097) the broadcasts screen: the Acknowledge button is an explicit action and the supervisor list names who has not taken it; no receipt is labelled acknowledged",
  "apps/web/src/modules/36-messaging/ai-wording.ts":
    "WP 6.5 (ADR-0095) the AI panel wording: one sentence says an AI summary never replaces answering a request that asks the reader to acknowledge it; nothing is labelled acknowledged",
  "apps/web/src/modules/36-messaging/ack-broadcast-wording.ts":
    "WP 6.8 (ADR-0097) the screen wording for the explicit acknowledgment of an announcement; the read receipt keeps its own words",
  "apps/web/src/modules/36-messaging/use-ack-broadcast.ts":
    "WP 6.8 (ADR-0097) the data hook of the broadcasts screen: it posts the explicit acknowledgment and reads the author's non-acknowledger list; it never derives an acknowledgment from a read",
  "apps/web/src/modules/36-messaging/announcement-receipts.tsx":
    "WP 6.8 (ADR-0097) the author's 'Require acknowledgment' button beside the read receipts: it asks recipients for an explicit acknowledgment and labels no receipt as one",
  "apps/backend/src/modules/36-messaging/external-share/external-share-service.ts":
    "WP 6.6 (ADR-0096 D15) the staff `acknowledgedMinimumNecessary` flag: the creator confirms the minimum-necessary statement when sharing a conversation with an outside partner; it labels no delivery, open or read receipt",
  "apps/backend/src/modules/36-messaging/routes/external-share-typebox.ts":
    "WP 6.6 (ADR-0096 D15) the request field `acknowledgedMinimumNecessary` (a creator confirmation on a share); it labels no delivery, open or read receipt",
  "apps/web/src/modules/36-messaging/partners.tsx":
    "WP 6.6 (ADR-0096 D15) the share dialog checkbox that sends `acknowledgedMinimumNecessary` (the creator confirms what the partner will see); it labels no delivery, open or read receipt",
  "apps/web/src/modules/36-messaging/partner-preview.tsx":
    "WP 6.6 (ADR-0096 D22) the staff preview's plain-language list of what a partner never sees: it names 'acknowledgment-requested messages' only as a kind of message that is EXCLUDED from the partner view; it labels no delivery, open or read receipt",
  "apps/backend/src/modules/36-messaging/external-share/external-share-store.ts":
    "WP 6.6 (ADR-0096) partner read query: names the acknowledgment-request table only to EXCLUDE a message that carries a request from what an external partner sees; labels no delivery, open or read receipt",
  "apps/web/src/modules/36-messaging/break-glass-wording.ts":
    "WP 5.8 break-glass review wording: `ack` is the audited resource kind of an acknowledgment request the reviewer read (label 'Read a request'); it labels no delivery, open or read receipt",
  "apps/backend/src/modules/36-messaging/outbox-consumers/oncall-alerts.ts":
    "M19 triage escalation acknowledgement — a clinical triage action, not a message receipt",
  "apps/backend/src/modules/36-messaging/outbox-consumers/m39-consent-revoked.ts":
    "M39 revocation-cascade ACK recorded by the consumer — an outbox protocol step, not a receipt",
  "apps/backend/src/modules/36-messaging/part2-channel-gate.ts":
    "describes the same M39 cascade ACK",
  "packages/messaging/src/seed/alert-rules.ts":
    "alert-rule descriptions for M19/M23 ack crons and unacknowledged escalations (other modules' lifecycles)",
  "packages/messaging/src/seed/alert-rules-billing-cap.ts":
    "names the M23 ack crons the rule fires on",
  "apps/web/src/modules/36-messaging/global-search-settings.tsx":
    "the admin screen for the ADR-0058 F5 tenant notice acknowledgement, not a message receipt",
  "apps/backend/src/modules/36-messaging/global-search/notice.ts":
    "ADR-0058 F5 tenant notice acknowledgement (an org admin accepting the discoverability notice), not a message receipt",
  "apps/backend/src/modules/36-messaging/global-search/settings-service.ts":
    "ADR-0058 F5 tenant notice acknowledgement (an org admin accepting the discoverability notice), not a message receipt",
  "apps/backend/src/modules/36-messaging/global-search/tenant-setting-store.ts":
    "ADR-0058 F5 tenant notice acknowledgement (an org admin accepting the discoverability notice), not a message receipt",
  "apps/backend/src/modules/36-messaging/routes/global-search-settings-routes.ts":
    "ADR-0058 F5 tenant notice acknowledgement (an org admin accepting the discoverability notice), not a message receipt",
  "apps/backend/src/modules/36-messaging/routes/global-search-settings-typebox.ts":
    "ADR-0058 F5 tenant notice acknowledgement (an org admin accepting the discoverability notice), not a message receipt",
  "apps/web/src/modules/36-messaging/message-row.tsx":
    "WP 4.2 mounts the acknowledgment-request card under a message of a patient conversation (one import and one element)",
  "apps/web/src/modules/36-messaging/conversation-thread.tsx":
    "WP 4.2 wraps the timeline in the acknowledgment-request loader for a patient care-team conversation (one import and one element)",
  "apps/web/src/modules/36-messaging/ack-request-card.tsx":
    "WP 4.2 web: the acknowledgment-request card (taking responsibility is an explicit button; opening or reading sends nothing)",
  "apps/web/src/modules/36-messaging/needs-response-control.tsx":
    "G2 web: the Needs a response composer control; it names the ack feature flag and its key, and its wording says opening or reading is not taking responsibility",
  "apps/web/src/modules/36-messaging/ack-reassign-wording.ts":
    "ADR-0078 web: the reassign dialogs' words; they say a supervisor reassign acknowledges nothing and that only the new person takes responsibility",
  "apps/web/src/modules/36-messaging/ack-reassign-dialog.tsx":
    "ADR-0078 web: the reassign dialog of the acknowledgment-request card and the supervisor queue (it acknowledges nothing)",
  "apps/web/src/modules/36-messaging/use-ack-reassign.ts":
    "ADR-0078 web: the candidate read and the reassign call of the acknowledgment-request card and the supervisor queue (acknowledges nothing)",
  "apps/web/src/modules/36-messaging/ack-wording.ts":
    "WP 4.2 web: every word the acknowledgment-request card shows (provisional, pending clinical-lead review)",
  "apps/web/src/modules/36-messaging/use-ack-requests.ts":
    "WP 4.2 web hook for the acknowledgment requests of a channel and the explicit acknowledge / resolve calls",
  "apps/backend/src/modules/36-messaging/routes/ack-routes.ts":
    "WP 4.2 routes of the acknowledgment-request aggregate (acknowledge is an explicit POST by the assignee; no GET or receipt writes)",
  "apps/backend/src/modules/36-messaging/routes/ack-typebox.ts":
    "WP 4.2 request/response schemas of the acknowledgment-request aggregate",
  "apps/backend/src/modules/36-messaging/routes/messaging-routes.ts":
    "WP 4.2 mounts the acknowledgment-request routes (a registrar line and its comment)",
  "apps/backend/src/modules/36-messaging/index.ts":
    "WP 4.2 exports the acknowledgment-request binding (an export line and its comment)",
  "apps/backend/src/modules/36-messaging/events-by-m36.ts":
    "WP 4.2 outbox catalog entries of the acknowledgment-request lifecycle (m36.ack.*)",
  "apps/backend/src/modules/36-messaging/messaging-route-service-db.ts":
    "WP 4.2 delete cancels the message's open acknowledgment request and edit is refused once a request exists (import lines and comments)",
  "apps/backend/src/modules/36-messaging/outbox-consumers/ack-notifications.ts":
    "WP 4.2 the in-app alert for the assignee of an acknowledgment request (never a receipt)",
  "apps/backend/src/modules/36-messaging/outbox-consumers/ack-escalation-notifications.ts":
    "WP 4.4 the in-app alerts of an escalated or unrouted acknowledgment request (never a receipt)",
  "apps/backend/src/modules/36-messaging/outbox-consumers/ack-timer-arming.ts":
    "WP 4.4 arms the escalation timer of an acknowledgment request (never a receipt)",
  "apps/backend/src/modules/36-messaging/outbox-consumers/ack-delivery-failure.ts":
    "WP 4.5 turns a failed out-of-band route to the assignee of an acknowledgment request into an early escalation or failed_unreachable (never a receipt)",
  "apps/backend/src/modules/36-messaging/outbox-consumers/ack-unreachable-notifications.ts":
    "WP 4.5 the in-app alert and ops notice for an acknowledgment request nobody could be reached for (never a receipt)",
  "packages/messaging/src/resolution/notification-policy.ts":
    "WP 4.6 the channel floor of the alerts that tell the assignee of an acknowledgment request (the class names and the m36.ack.* event names); it labels no delivery, open or read",
  "apps/backend/src/modules/36-messaging/notification-policy-ports.ts":
    "WP 4.6 the feature-flag gate of the m36.ack.* alerts (the ack_requests flag key and event names); it labels no delivery, open or read",
  "packages/messaging/src/jobs/queues.ts":
    "WP 4.4 names the two escalation queues of the acknowledgment-request aggregate (ack_escalation_timer / _sweep)",
  "packages/messaging/src/index.ts": "WP 4.2 re-exports the pure acknowledgment-request rules",
  "apps/backend/src/modules/36-messaging/delivery-target/delivery-target-service.ts":
    "WP 4.8 the deep-link landing: it names the open acknowledgment request to focus and states that opening a link never acknowledges (a read, never a receipt)",
  "apps/backend/src/modules/36-messaging/routes/delivery-target-routes.ts":
    "WP 4.8 the deep-link landing: it names the open acknowledgment request to focus and states that opening a link never acknowledges (a read, never a receipt)",
  "apps/backend/src/modules/36-messaging/routes/delivery-target-typebox.ts":
    "WP 4.8 the deep-link landing: it names the open acknowledgment request to focus and states that opening a link never acknowledges (a read, never a receipt)",
  "apps/web/src/modules/36-messaging/notification-landing.tsx":
    "WP 4.8 the deep-link landing: it names the open acknowledgment request to focus and states that opening a link never acknowledges (a read, never a receipt)",
  "apps/backend/src/modules/36-messaging/routes/unacknowledged-routes.ts":
    "WP 4.9 the supervisor's queue of requests still waiting for someone to take responsibility: it lists and counts what is NOT acknowledged and never acknowledges (a read, never a receipt)",
  "apps/backend/src/modules/36-messaging/routes/unacknowledged-typebox.ts":
    "WP 4.9 the supervisor's queue of requests still waiting for someone to take responsibility: it lists and counts what is NOT acknowledged and never acknowledges (a read, never a receipt)",
  "apps/web/src/modules/36-messaging/screens.ts":
    "WP 4.9 the supervisor's queue of requests still waiting for someone to take responsibility: it lists and counts what is NOT acknowledged and never acknowledges (a read, never a receipt)",
  "apps/web/src/modules/36-messaging/unacknowledged-queue.tsx":
    "WP 4.9 the supervisor's queue of requests still waiting for someone to take responsibility: it lists and counts what is NOT acknowledged and never acknowledges (a read, never a receipt)",
  "apps/web/src/modules/36-messaging/unacknowledged-wording.ts":
    "WP 4.9 the supervisor's queue of requests still waiting for someone to take responsibility: it lists and counts what is NOT acknowledged and never acknowledges (a read, never a receipt)",
  "apps/web/src/modules/36-messaging/use-unacknowledged-queue.ts":
    "WP 4.9 the supervisor's queue of requests still waiting for someone to take responsibility: it lists and counts what is NOT acknowledged and never acknowledges (a read, never a receipt)",
  "apps/backend/src/modules/36-messaging/routes/snooze-reminder-routes.ts":
    "WP 4.10 (ADR-0077) snooze and reminders: it names the acknowledgment request ONLY to refuse a snooze or a reminder where one is open (a read of its existence, never a receipt, never a write)",
  "packages/messaging/src/seams/alert-emitter-impl.ts":
    "WP 4.10 (ADR-0077) the snooze lookup port's comment: a snooze never applies where an acknowledgment request is open (a read of its existence, never a receipt)",
  "apps/web/src/modules/36-messaging/snooze-control.tsx":
    "WP 4.10 (ADR-0077) the header snooze control: it explains that a conversation with an acknowledgment request cannot be snoozed (words only, no receipt)",
  "apps/backend/src/modules/36-messaging/routes/offboarding-routes.ts":
    "WP 5.9 (ADR-0084) workforce offboarding: the execute route names the supervisor-reassign keys it calls through (a comment); it acknowledges nothing",
  "apps/web/src/modules/36-messaging/offboarding-wording.ts":
    "WP 5.9 (ADR-0084) the offboarding checklist's words: requests waiting on a departed person; nothing is acknowledged here",
  "apps/web/src/modules/36-messaging/offboarding-workflow.tsx":
    "WP 5.9 (ADR-0084) the offboarding checklist: it links an unmoved request to the supervisors' queue and acknowledges nothing",
  "apps/backend/src/modules/36-messaging/routes/inbox-routes.ts":
    "WP 6.1 (ADR-0091) the read-only smart work inbox route: it lists the caller's waiting acknowledgment requests and acknowledges nothing",
  "apps/backend/src/modules/36-messaging/routes/inbox-typebox.ts":
    "WP 6.1 (ADR-0091) the smart work inbox response schema: names the acknowledgment-request band and target; no receipt is labelled",
  "apps/web/src/modules/36-messaging/smart-inbox.tsx":
    "WP 6.1 (ADR-0091) the work inbox screen: it shows the urgent acknowledgment band and has no acknowledge control",
  "apps/web/src/modules/36-messaging/smart-inbox-wording.ts":
    "WP 6.1 (ADR-0091) the work inbox wording for the urgent acknowledgment band; nothing is acknowledged here",
  "packages/messaging/src/attention/attention-policy.ts":
    "attention foundation: the policy field says whether an acknowledgment request is required (unknown, not_required or required) and the semantic that names it; it is owned by the existing acknowledgment-request workflow and labels no delivery, open or read receipt",
  "packages/messaging/src/attention/attention-projection.ts":
    "attention foundation: the projection copies the policy's acknowledgment-required value onto an item; it labels no delivery, open or read receipt",
  "packages/messaging/src/interfaces/attention.ts":
    "attention foundation: names the outstanding acknowledgment-request counter of the attention projection; it labels no delivery, open or read receipt",
  "packages/messaging/src/store/in-memory-service.ts":
    "attention foundation: the in-memory service reports the outstanding acknowledgment-request counter as unsupported; it labels no delivery, open or read receipt",
  "apps/backend/src/modules/36-messaging/routes/messaging-typebox.ts":
    "attention foundation: the response schema names the acknowledgment-required field and the outstanding acknowledgment-request counter of the attention projection; it labels no delivery, open or read receipt",
  "apps/web/src/modules/36-messaging/notifications-inbox.tsx":
    "attention foundation: the notifications inbox points to an acknowledgment request that is handled in its existing workflow; it has no acknowledge control and labels no delivery, open or read receipt",
  "apps/backend/src/modules/36-messaging/analytics/response-analytics-reader.ts":
    "WP 6.2 (ADR-0092) response analytics: aggregate figures ABOUT acknowledgments (counts, medians, rates); it reads and reports, and acknowledges nothing",
  "apps/web/src/modules/36-messaging/response-analytics-wording.ts":
    "WP 6.2 (ADR-0092) response analytics: aggregate figures ABOUT acknowledgments (counts, medians, rates); it reads and reports, and acknowledges nothing",
  "apps/web/src/modules/36-messaging/response-analytics.tsx":
    "WP 6.2 (ADR-0092) response analytics: aggregate figures ABOUT acknowledgments (counts, medians, rates); it reads and reports, and acknowledges nothing",
  "apps/web/src/modules/36-messaging/redaction-dialogs.tsx":
    "WP 5.6 (ADR-0086) the sole-officer redaction dialog: the 'acknowledgement' is the officer ticking that they accept the provisional-fallback warning, not an acknowledgment request or a receipt",
  "apps/web/src/modules/36-messaging/reaction-palette.ts":
    "WP 2.4 user-facing copy that NEGATES the word: a reaction does not mean a message was read, acknowledged or acted on",
};

/**
 * WP 4.2 (ADR-0069, which retires the old `ack` per ADR-0056 item 4): the acknowledgment-request aggregate LEGITIMATELY lands here.
 * Whole directories that implement it may use the words (each WITH a reason). This relaxes ONLY the wording check: the `"ack"`
 * status literal and the retired `acked_at` column stay banned everywhere, so a receipt, a read or a delivery still cannot be
 * labelled acknowledged by code outside the aggregate.
 */
const WORDING_ALLOWLIST_PREFIXES: Readonly<Record<string, string>> = {
  "apps/backend/src/modules/36-messaging/death-notification/":
    "M36 death-notification cascade (ADR-0098): a per-recipient acknowledgment of a death notice, an explicit authenticated action stamped by the database clock; delivery of the in-app notice and opening it never write it, and no receipt is labelled acknowledged",
  "apps/backend/src/modules/36-messaging/ack-broadcast/":
    "WP 6.8 (ADR-0097) the acknowledge-required broadcast: a separate per-recipient acknowledgment, an explicit action stamped by the database clock; opening or reading never writes it and no receipt is labelled acknowledged",
  "apps/backend/src/modules/36-messaging/ack-requests/":
    "WP 4.2 the acknowledgment-request aggregate itself (service, store, events, binding): an explicit action by the assigned clinician, never a receipt",
  "packages/messaging/src/ack-requests/":
    "WP 4.2 the pure state machine and deadline rules of the acknowledgment-request aggregate (and WP 4.4's timer rules)",
  "apps/backend/src/modules/36-messaging/ack-delivery-failure/":
    "WP 4.5 what happens to an acknowledgment request when every route to its assignee failed: a failed delivery is never an acknowledgment, it is the opposite",
  "apps/backend/src/modules/36-messaging/snooze-reminders/":
    "WP 4.10 (ADR-0077) snooze and reminders: they READ whether an acknowledgment request is open (to refuse a snooze or a reminder) and never write one or label anything acknowledged",
  "apps/backend/src/modules/36-messaging/oncall-directory/":
    "WP 4.12 (ADR-0080) the read-only on-call directory: it imports the escalation router guard from the ack-escalation directory and never writes or labels an acknowledgment",
  "apps/backend/src/modules/36-messaging/ack-escalation/":
    "WP 4.4 the escalation timers of the acknowledgment-request aggregate: what happens when nobody took responsibility in time",
  "apps/backend/src/modules/36-messaging/inbox/":
    "WP 6.1 (ADR-0091) the read-only smart work inbox: it ranks the caller's own waiting acknowledgment requests among other work and writes or labels no acknowledgment",
  "apps/backend/src/modules/36-messaging/offboarding/":
    "WP 5.9 (ADR-0084) workforce offboarding: it moves the waiting acknowledgment requests of a departed person through the supervisor reassign and counts the acknowledged ones; it acknowledges nothing and labels no receipt",
};

/** The schema owns the retired column; the test files below pin that it stays NULL. */
// The death-notification table (migration 1305) has its OWN acked_at / acked_by: an explicit, authenticated acknowledgment of a notice, never a receipt
// column. The retired column this ratchet guards lived on the message receipts.
const ACKED_AT_ALLOWED = [
  "packages/db/src/schema/messaging/message-receipts.ts",
  "apps/backend/src/modules/36-messaging/death-notification/death-notification-service.ts",
  "apps/backend/src/modules/36-messaging/death-notification/death-notification-store.ts",
  "apps/backend/src/modules/36-messaging/death-notification/death-notification-store-memory.ts",
  "apps/backend/src/modules/36-messaging/routes/death-notification-typebox.ts",
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist" || name === "__tests__") return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

const files = [
  ...ROOTS.flatMap((r) => walk(join(REPO, r))),
  ...FILES.map((f) => join(REPO, f)),
].map((abs) => ({ rel: relative(REPO, abs), text: readFileSync(abs, "utf8") }));

const STATUS_LITERAL = /["'`]ack["'`]/;
const ACKED_AT = /\backedAt\b|\backed_at\b/;
const WORDING = /\back(ed|s)?\b|acknowledg/i;
const allowedPrefix = (rel: string): boolean =>
  Object.keys(WORDING_ALLOWLIST_PREFIXES).some((prefix) => rel.startsWith(prefix));

describe("M36 receipt semantics ratchet (no acknowledgement on a receipt)", () => {
  it("scans a non-trivial file set", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('never uses "ack" as a status literal', () => {
    const hits = files.filter((f) => STATUS_LITERAL.test(f.text)).map((f) => f.rel);
    expect(hits).toEqual([]);
  });

  it("never reads or writes the retired acked_at column outside its schema file", () => {
    const hits = files
      .filter((f) => !ACKED_AT_ALLOWED.includes(f.rel) && ACKED_AT.test(f.text))
      .map((f) => f.rel);
    expect(hits).toEqual([]);
  });

  it("does not label a delivery, open or read as an ack/acknowledgement (reasoned allowlist only)", () => {
    const hits = files
      .filter((f) => !(f.rel in WORDING_ALLOWLIST) && !allowedPrefix(f.rel) && WORDING.test(f.text))
      .map((f) => `${f.rel}: ${WORDING.exec(f.text)?.[0]}`);
    expect(hits).toEqual([]);
  });

  it("keeps every allowlist entry live (delete an entry once its file stops needing it)", () => {
    const stale = Object.keys(WORDING_ALLOWLIST).filter((rel) => {
      const f = files.find((x) => x.rel === rel);
      return !f || !WORDING.test(f.text);
    });
    expect(stale).toEqual([]);
  });

  it("keeps every allowlisted directory live (a prefix with no file that needs it is deleted)", () => {
    const stale = Object.keys(WORDING_ALLOWLIST_PREFIXES).filter(
      (prefix) => !files.some((f) => f.rel.startsWith(prefix) && WORDING.test(f.text)),
    );
    expect(stale).toEqual([]);
  });
});
