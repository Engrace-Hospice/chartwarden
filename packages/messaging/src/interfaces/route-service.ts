// @chartwarden/messaging — the M36 HTTP route-facing application service (M36-T07, spec §4.1–4.2).
//
// This is the surface the backend's §4.1 route inventory composes over — DISTINCT from the
// cross-module §4.6 `MessagingProvider`/`AlertEmitter` seams (which are the contracts OTHER
// modules import). The route service bundles the tenant-user-facing operations the REST surface
// needs (list my channels, channel detail + member CRUD, edit/delete a message, notification
// preferences + delivery endpoints, the alert inbox, and alert-rule read/override) — operations
// that are M36-internal and never crossed a module boundary. The interface lives HERE in the
// feature package (not the leaf @chartwarden/types) so the in-memory slice impl and the production
// Drizzle/Valkey impl share one typed contract, and the backend route module injects it the way
// M38's routes inject `TerminologyProvider`.
//
// Every operation is org-scoped (the orgId is server-assembled from `request.context`, never the
// body) and the production impl runs each mutation inside `withOrgContext` so RLS on `app.org_id`
// is the backstop; the slice default (createInMemoryMessagingService) keeps it all in memory so
// the route inventory is integration-testable with no live infra.

import type { ClinicalLinkKind, MentionKind, RichBody } from "@chartwarden/types";
import type { MemberAdminActor } from "../member-admin";
import type { QuietHoursConfig, RoutingMap } from "../resolution";
import type { MessageSearchService } from "../search/message-search";
import type {
  AttentionCounters,
  AttentionHistoryPage,
  AttentionInboxFilter,
  AttentionInboxItem,
  AttentionInboxPage,
  AttentionPageAnchor,
} from "./attention";
import type {
  AlertCategory,
  AlertRecipientResolver,
  AlertSeverity,
  ChannelKind,
  ChannelMemberRole,
  ChannelMemberSource,
  DeliveryEndpointChannel,
  DeliveryEndpointProvider,
  DeliveryEndpointVerification,
  MessageBodyKind,
} from "./kinds";
import type { AttachmentInput, MessageReferenceInput, ResolvedMessage } from "./provider";
import type { MessageReactionPinService } from "./reaction-pin";

/** Minimum authorized last-message projection for the conversation inbox. */
export interface ChannelLastMessage {
  readonly messageId: string;
  readonly preview: string;
  readonly createdAt: string;
  readonly authorDisplayName: string | null;
}

/** A channel as listed in the sidebar (§4.2 GET /channels). */
export interface ChannelSummary {
  readonly channelId: string;
  readonly kind: ChannelKind;
  readonly title: string | null;
  readonly subjectId: string | null;
  readonly archivedAt: string | null;
  readonly unreadCount: number;
  /** Unread messages that contain an authoritative staff reference to the actor. */
  readonly mentionCount: number;
  /** Server-derived peer roles for DMs; empty for other channel kinds. */
  readonly participantRoles: readonly string[];
  /** Message activity, falling back to channel activity for an empty conversation. */
  readonly lastActivityAt: string;
  /** Decrypted only after effective channel authorization; null when the channel is empty. */
  readonly lastMessage: ChannelLastMessage | null;
}

/** A channel member as returned on channel detail (§4.2 GET /channels/:id). */
export interface ChannelMemberView {
  readonly userId: string;
  readonly role: ChannelMemberRole;
  readonly source: ChannelMemberSource;
  /** WP 2.9: the member's name, for the member list. */
  readonly displayName?: string | null;
}

/** Channel detail + recent members (§4.2 GET /channels/:id). */
export interface ChannelDetail extends ChannelSummary {
  /** The patient a `care_team` channel is about (server-derived from the channel row; null for every other kind).
   *  Carried so the read-audit emitter can attribute the read to a patient (§164.528, GAP-064). */
  readonly patientId: string | null;
  readonly members: readonly ChannelMemberView[];
}

/** The actor's effective view of one alert_rule (§4.2 GET /alert-rules) — platform default or
 *  the tenant's cloned override. `organizationId === null` ⇒ an inherited platform default. */
export interface AlertRuleView {
  readonly ruleId: string;
  readonly organizationId: string | null;
  readonly eventType: string;
  readonly category: AlertCategory;
  readonly severityFloor: AlertSeverity;
  readonly recipientResolver: AlertRecipientResolver;
  readonly systemLocked: boolean;
  readonly enabled: boolean;
}

/** The patch body for an alert-rule override (§4.2 PATCH /alert-rules/:id). */
export interface AlertRulePatch {
  readonly enabled?: boolean;
  readonly severityFloor?: AlertSeverity;
  readonly recipientResolver?: AlertRecipientResolver;
}

/** WP 3.2: a clinical link the route has already authorised. `patientId` is null only for an IDG meeting. */
export interface ValidatedClinicalLinkInput {
  readonly kind: ClinicalLinkKind;
  readonly sourceId: string;
  readonly patientId: string | null;
}

/** The actor's notification preferences (§4.2 GET/PUT /notifications/preferences). */
export interface NotificationPreferencesView {
  readonly id: string;
  readonly userId: string;
  readonly routingMap: RoutingMap;
  readonly quietHours: QuietHoursConfig;
  readonly vacationForwardToUserId: string | null;
  readonly vacationUntil: string | null;
  readonly updatedAt: string;
}

/** The PUT body for notification preferences (§4.2). */
export interface NotificationPreferencesInput {
  readonly routingMap: RoutingMap;
  readonly quietHours: QuietHoursConfig;
  readonly vacationForwardToUserId?: string | null;
  readonly vacationUntil?: string | null;
}

/** A registered out-of-band delivery endpoint (§4.2 POST /notifications/endpoints). */
export interface DeliveryEndpointView {
  readonly endpointId: string;
  readonly channel: DeliveryEndpointChannel;
  readonly verificationStatus: DeliveryEndpointVerification;
}

/** The register-endpoint body (§4.2): push is browser-verified, sms/email start pending. */
export interface DeliveryEndpointInput {
  readonly channel: DeliveryEndpointChannel;
  /** push: the subscription endpoint URL; sms: an E.164 number; email: an address. */
  readonly target: string;
  /** WP 5.11: push only. Absent = `web` (a browser subscription). `fcm`/`apns` carry a bare native device token in `target`. */
  readonly provider?: DeliveryEndpointProvider;
  /** ADR-0105: native push only. Re-registering the same install with a new token replaces the old token in place. */
  readonly installId?: string;
  readonly environment?: "sandbox" | "production";
  readonly appVersion?: string;
  readonly appBuild?: string;
  /**
   * WP 5.5 (ADR-0083): the session that registers the endpoint, stamped by the route from the authenticated request (never the body).
   * A session revoke expires the endpoints linked to it. Absent = not linked (a revoke never touches it).
   */
  readonly sessionId?: string;
}

/** One of the actor's own endpoints (ADR-0105 GET /notifications/endpoints). Never carries the token or subscription. */
export interface DeliveryEndpointSummary {
  readonly endpointId: string;
  readonly channel: DeliveryEndpointChannel;
  readonly provider: DeliveryEndpointProvider;
  readonly verificationStatus: DeliveryEndpointVerification;
  readonly installId: string | null;
  readonly environment: "sandbox" | "production" | null;
  readonly appVersion: string | null;
  readonly appBuild: string | null;
  readonly lastFailureCode: string | null;
  readonly rotatedAt: string | null;
  readonly createdAt: string;
}

/** One row in the actor's alert inbox (§4.2 GET /alerts/inbox) — sanitizer summary, no PHI. */
export interface AlertInboxItem {
  readonly alertId: string;
  readonly eventType: string;
  readonly category: AlertCategory;
  readonly severity: AlertSeverity;
  readonly summary: string;
  /** Safe ChartWarden-internal destination projected from the private payload, when present. */
  readonly deepLink: string | null;
  readonly createdAt: string;
  readonly deliveryStatus: "delivered" | "partial" | "failed" | "pending";

  /** Null until the current actor explicitly opens/reads the alert. */
  readonly readAt: string | null;
}

/** Minimum-necessary staff projection for starting a direct conversation. */
export interface DmEligibleStaffMember {
  readonly userId: string;
  readonly displayName: string;
  readonly roles: readonly string[];
}

/** The minimum response needed to enter a patient-linked care-team thread. */
export interface CareTeamConversation {
  readonly channelId: string;
  readonly kind: "care_team";
  readonly patientId: string;
  readonly archived: boolean;
}

/** WP 2.3: an active colleague who is NOT in the conversation. Name only: no role, email or thread content. */
export interface MentionNonMember {
  readonly entityId: string;
  readonly displayName: string;
}

export interface MentionCandidate {
  readonly kind: MentionKind;
  readonly entityId: string;
  readonly displayName: string;
  readonly detail: string | null;
}

/**
 * The §4.1–4.2 application service the M36 routes compose over. Mutations are idempotent where
 * the spec calls for it (openDm, markRead). Domain failures throw `ChartWardenError` subclasses the
 * M1 error handler renders (NOT_FOUND 404, CHANNEL_ARCHIVED 410, CHANNEL_NOT_VISIBLE 403,
 * SYSTEM_LOCKED 403, INVALID_RESOLVER 422, INVALID_ROUTING_MAP 422, VACATION_FORWARD_* 409).
 */
export interface MessagingRouteService extends MessageReactionPinService, MessageSearchService {
  // ── channels & messages (§4.2) ──────────────────────────────────────────────────────────
  /** Channels the user is an active member of (§4.2 GET /channels). */
  listChannels(orgId: string, userId: string): Promise<ChannelSummary[]>;
  /** Channel detail + recent members; NOT_FOUND if absent (§4.2 GET /channels/:id). */
  getChannel(orgId: string, userId: string, channelId: string): Promise<ChannelDetail>;
  /** Paginated channel history — bodies decrypted for entitled readers only (§4.2). */
  listMessages(
    orgId: string,
    input: {
      channelId: string;
      userId: string;
      cursor?: string;
      limit?: number;
      /** `forward` preserves the original oldest-first contract; `backward` retrieves the latest
       *  page initially and progressively older pages from the returned cursor. */
      direction?: "forward" | "backward";
      /** Bounded page surrounding a specific authorized message (notification deep links). */
      anchorMessageId?: string;
      /** WP 5.6: the viewer may learn that a message is under legal hold (holds `messaging.retention.manage`). Set by the route, never the client. */
      showLegalHold?: boolean;
    },
  ): Promise<{
    messages: readonly ResolvedMessage[];
    nextCursor?: string;
    /** The care_team channel's patient, for read-audit attribution (GAP-064); null for other kinds. */
    patientId: string | null;
  }>;
  /**
   * WP 2.2: one message and its direct replies, oldest reply first, keyset-paged. Thread permissions are the
   * channel's: callers authorise the channel first; a root absent from that channel is NOT_FOUND.
   */
  listThread(
    orgId: string,
    input: {
      channelId: string;
      messageId: string;
      userId: string;
      cursor?: string;
      limit?: number;
      /** WP 5.6: as on `listMessages`. */
      showLegalHold?: boolean;
    },
  ): Promise<{
    root: ResolvedMessage;
    replies: readonly ResolvedMessage[];
    nextCursor?: string;
    /** The care_team channel's patient, for read-audit attribution (GAP-064); null for other kinds. */
    patientId: string | null;
  }>;
  /** Post a message; CHANNEL_ARCHIVED (410) on an archived channel (§4.2). */
  sendMessage(
    orgId: string,
    input: {
      channelId: string;
      authorUserId: string;
      body: string;
      bodyKind?: MessageBodyKind;
      /**
       * WP 2.1: the structured body, ALREADY sanitised by the route. `body` is then its plain-text projection (the
       * text reference offsets and the blank-message check apply to) and `bodyKind` is forced to `rich`.
       */
      richBody?: RichBody;
      parentMessageId?: string;
      quotedMessageId?: string;
      /** WP 1.2: client-minted, stable across retries; a repeat returns the original message. */
      clientMessageId?: string;
      attachments?: readonly AttachmentInput[];
      correlationId?: string;
      references?: readonly MessageReferenceInput[];
      /**
       * WP 3.2: the body's clinicalLink nodes AFTER the route validated each one (permission + scope + source exists).
       * The write core refuses a `richBody` whose link nodes differ from this list, so a path that skips the route cannot
       * persist an unvalidated link.
       */
      clinicalLinks?: readonly ValidatedClinicalLinkInput[];
      /**
       * WP 3.10: runs inside the send transaction after the message and its links are written, and NOT on an idempotent
       * replay. A throw rolls the message back with it. `tx` is the database transaction (null in the in-memory core).
       */
      inTransaction?: (
        tx: unknown,
        sent: { messageId: string; createdAt: string },
      ) => Promise<void>;
      /**
       * WP 4.1: makes this an urgent clinical message to ONE named recipient. Only the urgent entry sets it; the core
       * re-checks the structural rules (patient care-team channel, SBAR body, active channel member, not the author) and
       * stores `urgency = 'urgent'`. Qualification of the recipient is the caller's job (service eligibility ports).
       */
      urgentRecipientUserId?: string;
    },
  ): Promise<{ messageId: string; channelId: string; createdAt: string }>;
  /** Edit within the edit window; FORBIDDEN unless the actor authored it (§4.2 PATCH). */
  editMessage(
    orgId: string,
    input: {
      userId: string;
      messageId: string;
      body: string;
      /** WP 2.1: as on send. An edit that carries no `richBody` makes the message plain/markdown again. */
      richBody?: RichBody;
      references?: readonly MessageReferenceInput[];
      /** WP 3.2: as on send; the edit reconciles the message's links to exactly this list. */
      clinicalLinks?: readonly ValidatedClinicalLinkInput[];
    },
  ): Promise<{ messageId: string; editedAt: string }>;
  /** Soft-delete (tombstone); FORBIDDEN unless the actor authored it (§4.2 DELETE). */
  deleteMessage(orgId: string, input: { userId: string; messageId: string }): Promise<void>;
  /** Mark message(s) read — single or up-through-id (§4.2 POST /messages/:id/read). */
  markRead(
    orgId: string,
    input: { userId: string; messageId: string; upTo?: boolean },
  ): Promise<void>;
  /** Open or find a 1:1 DM channel with another user — idempotent (§4.2 POST /dm). */
  openDm(
    orgId: string,
    userId: string,
    peerUserId: string,
  ): Promise<{ channelId: string; created: boolean }>;
  createGroup(
    orgId: string,
    userId: string,
    input: { title: string; userIds: readonly string[] },
  ): Promise<{ channelId: string; created: true }>;
  /** Open or provision the caller's authorized patient care-team channel. The implementation
   *  revalidates current clinical access after synchronization and never adds the caller manually. */
  openCareTeamChannel(
    orgId: string,
    userId: string,
    patientId: string,
  ): Promise<CareTeamConversation>;
  /** Active staff in the bound organization who may be selected as a DM peer. */
  searchDmEligibleStaff(
    orgId: string,
    userId: string,
    query: string,
  ): Promise<readonly DmEligibleStaffMember[]>;
  /** Channel-scoped, authorization-filtered autocomplete. */
  searchMentionCandidates(
    orgId: string,
    userId: string,
    channelId: string,
    query: string,
  ): Promise<readonly MentionCandidate[]>;
  /**
   * WP 2.3: active colleagues matching `query` (at least 2 characters, else empty) who are not members of the
   * channel, so the composer can offer "Add <name> to this conversation?". Names only; 404 for a channel the
   * caller cannot see; always empty for a direct message or the announcement channel. Never grants access.
   */
  searchMentionNonMembers(
    orgId: string,
    userId: string,
    channelId: string,
    query: string,
  ): Promise<readonly MentionNonMember[]>;
  /** Add a manual member (admin override on auto channels — audited) (§4.2). The service itself
   *  enforces `mayManageChannelMembers` for `input.actor` (FORBIDDEN otherwise) and records the
   *  actor on the write-audit trail. */
  addMember(
    orgId: string,
    input: {
      channelId: string;
      userId: string;
      role?: ChannelMemberRole;
      actor: MemberAdminActor;
    },
  ): Promise<void>;
  /** Remove a member (§4.2 DELETE /channels/:id/members/:userId); same actor rules as addMember. */
  removeMember(
    orgId: string,
    input: { channelId: string; userId: string; actor: MemberAdminActor },
  ): Promise<void>;
  /** The channel's FULL active member list (GET /channels/:id/members): same actor rules as addMember, a `dm` is
   *  refused (403), and suspended / revoked / foreign-org people are excluded. 404 for an unknown / cross-org channel. */
  listMembers(
    orgId: string,
    actor: MemberAdminActor,
    channelId: string,
  ): Promise<readonly ChannelMemberView[]>;
  /** Archive a channel (POST /channels/:id/archive): org_admin only (403), only discipline / location kinds
   *  (409 CHANNEL_LIFECYCLE_MANAGED; a `dm` is 403). Idempotent: an archived channel stays archived, no second write. */
  archiveChannel(
    orgId: string,
    input: { channelId: string; actor: MemberAdminActor },
  ): Promise<void>;
  /** Unarchive a channel (POST /channels/:id/unarchive): the inverse of archiveChannel, same guards and kind policy.
   *  Idempotent: a live channel stays live, no write. Clears is_archived and archives_at. */
  unarchiveChannel(
    orgId: string,
    input: { channelId: string; actor: MemberAdminActor },
  ): Promise<void>;
  /** The `channel_member_admin` predicate's resolver (§4.5 `location_membership`): fail-closed
   *  `false` for an unknown / cross-org channel. */
  canManageMembers(orgId: string, actor: MemberAdminActor, channelId: string): Promise<boolean>;
  /** Post to the tenant `announcement` channel (org_admin) (§4.2 POST /announce). */
  announce(
    orgId: string,
    input: { authorUserId: string; body: string },
  ): Promise<{ messageId: string; channelId: string; createdAt: string }>;

  /** Whether the actor may see a channel — the `channel_visibility` ABAC predicate's resolver
   *  (§4.5): caseload membership for care_team, bereavement membership for bereavement, a
   *  channel-member check otherwise. NOT_FOUND channels resolve to `false` (no existence oracle). */
  canViewChannel(orgId: string, userId: string, channelId: string): Promise<boolean>;
  /** READ-only visibility (ADR-0087, PROPOSED) - the `channel_visibility_read` predicate's resolver: `canViewChannel`, OR a live break-glass
   *  grant on that channel (flag on, active user, no excluded role category, Part 2 gate satisfied). Asked only by the read routes; a write,
   *  an assignee check or an alert recipient keeps `canViewChannel`. Fail closed: `false` for an unknown / cross-org channel. */
  canReadChannel(orgId: string, userId: string, channelId: string): Promise<boolean>;

  // ── notification preferences & endpoints (§4.2; SELF-only) ────────────────────────────────
  /** The actor's preferences, creating the default row on first read (§4.2 GET). */
  getPreferences(orgId: string, userId: string): Promise<NotificationPreferencesView>;
  /** Replace the actor's preferences; INVALID_ROUTING_MAP (422) / VACATION_FORWARD_* (409). */
  putPreferences(
    orgId: string,
    userId: string,
    input: NotificationPreferencesInput,
  ): Promise<{ id: string; updatedAt: string }>;
  /** Register a push/sms/email endpoint (§4.2 POST /notifications/endpoints). */
  registerEndpoint(
    orgId: string,
    userId: string,
    input: DeliveryEndpointInput,
  ): Promise<DeliveryEndpointView>;
  /** The actor's own endpoints, newest first (ADR-0105 GET /notifications/endpoints). */
  listEndpoints(orgId: string, userId: string): Promise<DeliveryEndpointSummary[]>;
  /** Confirm a verification token (§4.2 POST /notifications/endpoints/:id/verify). */
  verifyEndpoint(
    orgId: string,
    userId: string,
    endpointId: string,
    token: string,
  ): Promise<DeliveryEndpointView>;
  /** Remove an endpoint (§4.2 DELETE /notifications/endpoints/:id). */
  removeEndpoint(orgId: string, userId: string, endpointId: string): Promise<void>;

  // ── alerts (§4.2) ─────────────────────────────────────────────────────────────────────────
  /** The actor's recent alerts with delivery status (§4.2 GET /alerts/inbox). */
  alertInbox(orgId: string, userId: string): Promise<AlertInboxItem[]>;
  /** Additive, bounded attention projection over alerts delivered to this actor. */
  attentionInbox(
    orgId: string,
    userId: string,
    input: {
      readonly after: AttentionPageAnchor | null;
      readonly limit: number;
      readonly filter?: AttentionInboxFilter;
    },
  ): Promise<AttentionInboxPage>;
  /** Authoritative actor-scoped alert counts; unsupported domain sources remain explicitly marked. */
  attentionCounters(orgId: string, userId: string): Promise<AttentionCounters>;
  attentionItem(orgId: string, userId: string, attentionId: string): Promise<AttentionInboxItem>;
  attentionHistory(
    orgId: string,
    userId: string,
    attentionId: string,
    input: { readonly after: AttentionPageAnchor | null; readonly limit: number },
  ): Promise<AttentionHistoryPage>;
  markAttentionRead(orgId: string, userId: string, attentionId: string): Promise<void>;
  /** Mark one alert as read for the current actor. Idempotent. */
  markAlertRead(orgId: string, userId: string, alertId: string): Promise<void>;
  /** Mark every unread alert delivered to the current actor as read. Idempotent. */
  markAllAlertsRead(orgId: string, userId: string): Promise<void>;
  /** Tenant + inherited platform alert rules (§4.2 GET /alert-rules). */
  listAlertRules(orgId: string): Promise<AlertRuleView[]>;
  /** Override a rule: clones a platform default into an org-scoped row on first edit;
   *  SYSTEM_LOCKED (403) when disabling a system_locked rule; INVALID_RESOLVER (422) on an
   *  unknown resolver name; NOT_FOUND (404) on an unknown id (§4.2 PATCH /alert-rules/:id). */
  patchAlertRule(
    orgId: string,
    input: { ruleId: string; patch: AlertRulePatch },
  ): Promise<AlertRuleView>;
}
