// @chartwarden/messaging — the in-memory MessagingRouteService slice (M36-T07, spec §4.1–4.2).
//
// The DB-free implementation of the §4.1 route inventory's application service, so the backend
// route module is integration-testable with no live Postgres/Valkey (mirrors M38's
// `createInMemoryTerminologyStore`). Production swaps a Drizzle/Valkey impl that runs each
// mutation inside `withOrgContext` (RLS on `app.org_id`) and encrypts message bodies under the
// tenant DEK; this slice keeps everything in memory and treats bodies as plaintext (the seam
// boundary is plaintext by contract — §3.4). State is per-instance, so a fresh service per test
// gives isolation. The clock is injectable (`now`) and ids are a deterministic counter so route
// tests are reproducible.

import {
  ChartWardenError,
  ConflictError,
  ForbiddenError,
  MAX_PINS_PER_CHANNEL,
  NotFoundError,
  type RichBody,
  isMessageReactionKey,
  sanitizeRichBody,
} from "@chartwarden/types";
import { projectAttentionOccurrences } from "../attention/attention-projection";
import {
  type AnnouncementReader,
  type AnnouncementReceiptPerson,
  type AnnouncementService,
  type DepartmentChannelKind,
  RECEIPT_LIST_LIMIT,
} from "../interfaces/announcement-service";
import type {
  AttentionCounters,
  AttentionHistoryPage,
  AttentionInboxPage,
  AttentionPageAnchor,
} from "../interfaces/attention";
import type {
  AlertCategory,
  AlertRecipientResolver,
  AlertSeverity,
  ChannelKind,
  ChannelMemberRole,
  ChannelMemberSource,
  DeliveryEndpointChannel,
  DeliveryEndpointProvider,
  MessageBodyKind,
  NotificationChannel,
} from "../interfaces/kinds";
import type { MessageReferenceInput, ResolvedMessage } from "../interfaces/provider";
import type {
  AlertInboxItem,
  AlertRuleView,
  ChannelDetail,
  ChannelSummary,
  DeliveryEndpointInput,
  DmEligibleStaffMember,
  MessagingRouteService,
  NotificationPreferencesView,
} from "../interfaces/route-service";
import {
  type MemberAdminActor,
  type PatientLocationResolver,
  assertMayArchiveChannel,
  mayManageChannelMembersResolved,
} from "../member-admin";
import type { QuietHoursConfig, RoutingMap } from "../resolution";
import { type StoredSbarPolicy, effectiveSbarPolicy } from "../sbar/sbar-policy";
import { assertSbarWrite } from "../sbar/sbar-write";
import {
  SEARCH_MAX_SCAN_PER_REQUEST,
  assertSearchHasCriteria,
  bodyMatchesTerms,
  normalizeSearchText,
  searchPageSize,
} from "../search/message-search";
import {
  PLATFORM_DEFAULT_ALERT_RULES,
  SYSTEM_LOCKED_EVENT_TYPES,
  assertLockedRulePatchAllowed,
  isSystemLockedEventType,
} from "../seed";
import { assertUrgencyEditable, assertUrgentSend } from "../urgent/urgent-rules";
import { createReactionPinState } from "./in-memory-reaction-pin";

// ── value-level mirrors of the §3.2 enum unions (for routing-map validation) ────────────────
const ALERT_CATEGORIES: readonly AlertCategory[] = [
  "clinical_urgent",
  "clinical_routine",
  "operational",
  "field_safety",
  "administrative",
  "system",
];
const ALERT_SEVERITIES: readonly AlertSeverity[] = ["info", "warn", "critical"];
const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = [
  "in_app",
  "push",
  "sms",
  "email",
  "voice",
];
const RECIPIENT_RESOLVERS: readonly AlertRecipientResolver[] = [
  "care_team",
  "on_call",
  "discipline",
  "role_set",
  "tenant_admins",
  "user_list",
  "broadcast",
];
const SYSTEM_LOCKED_EVENTS = new Set<string>(SYSTEM_LOCKED_EVENT_TYPES);

interface ChannelRow {
  channelId: string;
  orgId: string;
  kind: ChannelKind;
  title: string | null;
  subjectId: string | null;
  archivedAt: string | null;
  members: Map<string, { role: ChannelMemberRole; source: ChannelMemberSource }>;
}

interface MessageRow {
  messageId: string;
  channelId: string;
  orgId: string;
  authorUserId: string | null;
  body: string;
  bodyKind: MessageBodyKind;
  /** WP 2.1: the sanitised structured body (`body` is then its plain-text projection). */
  richBody?: RichBody;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  parentMessageId: string | null;
  references: readonly MessageReferenceInput[];
  /** WP 4.1: set once at send by the urgent entry; never changed. */
  readonly urgentRecipientUserId?: string;
}

/** The same authority the DB service applies: a structured body is re-sanitised here, never trusted. */
function sanitizedRichBody(raw: RichBody | undefined): RichBody | undefined {
  if (raw === undefined) return undefined;
  const checked = sanitizeRichBody(raw);
  if (!checked.ok) {
    throw new ChartWardenError(
      "INVALID_RICH_BODY",
      "the structured message body is not valid",
      422,
    );
  }
  return checked.value;
}

function validateReferences(
  body: string,
  references: readonly MessageReferenceInput[],
  channel: ChannelRow,
  eligibleStaff: ReadonlyMap<string, { readonly displayName: string }>,
): void {
  if (references.length > 25) {
    throw new ChartWardenError("INVALID_MESSAGE_REFERENCES", "too many message references", 422);
  }
  let previousEnd = -1;
  for (const reference of [...references].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const label =
      reference.kind === "staff"
        ? eligibleStaff.get(`${channel.orgId}:${reference.entityId}`)?.displayName
        : channel.kind === "care_team" && channel.subjectId === reference.entityId
          ? "Patient"
          : undefined;
    if (
      !Number.isInteger(reference.start) ||
      !Number.isInteger(reference.end) ||
      reference.start < 0 ||
      reference.end <= reference.start ||
      reference.end > body.length ||
      reference.start < previousEnd ||
      !label ||
      (reference.kind === "staff" && !channel.members.has(reference.entityId)) ||
      body.slice(reference.start, reference.end) !== `@${label}`
    ) {
      throw new ChartWardenError(
        "INVALID_MESSAGE_REFERENCES",
        "a message reference is invalid for this conversation",
        422,
      );
    }
    previousEnd = reference.end;
  }
}

interface EndpointRow {
  endpointId: string;
  orgId: string;
  userId: string;
  channel: DeliveryEndpointChannel;
  target: string;
  provider: DeliveryEndpointProvider;
  installId: string | null;
  environment: "sandbox" | "production" | null;
  appVersion: string | null;
  appBuild: string | null;
  verificationStatus: "verified" | "pending" | "expired";
  token: string | null;
}

interface PreferencesRow {
  id: string;
  orgId: string;
  userId: string;
  routingMap: RoutingMap;
  quietHours: QuietHoursConfig;
  vacationForwardToUserId: string | null;
  vacationUntil: string | null;
  updatedAt: string;
}

interface AlertRuleOverrideRow {
  ruleId: string;
  orgId: string;
  eventType: string;
  category: AlertCategory;
  severityFloor: AlertSeverity;
  recipientResolver: AlertRecipientResolver;
  systemLocked: boolean;
  enabled: boolean;
}

/** Seed shapes — the integration test injects channels/members/messages/alerts up front. */
export interface InMemoryMessagingSeed {
  readonly eligibleStaff?: readonly (DmEligibleStaffMember & {
    orgId: string;
    status?: "active" | "suspended" | "revoked";
  })[];
  /** Patient ids known to the tenant and the current M5-derived clinical roster. */
  readonly careTeamPatients?: readonly {
    orgId: string;
    patientId: string;
    memberUserIds: readonly string[];
  }[];
  readonly channels?: readonly {
    channelId: string;
    orgId: string;
    kind: ChannelKind;
    title?: string | null;
    subjectId?: string | null;
    archivedAt?: string | null;
    members?: readonly { userId: string; role?: ChannelMemberRole; source?: ChannelMemberSource }[];
  }[];
  /** Pre-existing messages, so a test can start from a channel archived after the message was sent. */
  readonly messages?: readonly {
    messageId: string;
    channelId: string;
    orgId: string;
    authorUserId: string;
    body?: string;
  }[];
  readonly alerts?: readonly { orgId: string; userId: string; item: AlertInboxItem }[];
  /** WP 2.9: the locations / discipline roles a department channel may be created for (the DB checks the tables). */
  readonly departmentSubjects?: readonly {
    orgId: string;
    kind: DepartmentChannelKind;
    subjectId: string;
    name: string;
  }[];
}

export interface InMemoryMessagingServiceOptions {
  /** Injectable clock for deterministic timestamps (default: wall clock). */
  readonly now?: () => Date;
  readonly seed?: InMemoryMessagingSeed;
  /** Patient → sited location ids, for care_team member administration (unset ⇒ clinical_lead denied). */
  readonly resolvePatientLocationIds?: PatientLocationResolver;
  /** WP 3.3: the tenant SBAR policy the twin enforces on send/edit (unset => the platform floor only). */
  readonly sbarPolicy?: StoredSbarPolicy | null;
}

const DEFAULT_QUIET_HOURS: QuietHoursConfig = {
  tz: "UTC",
  ranges: [],
  severityOverride: "critical",
};

/** Build the in-memory MessagingRouteService slice that backs the M36 route inventory. */
export function createInMemoryMessagingService(
  options: InMemoryMessagingServiceOptions = {},
): MessagingRouteService & AnnouncementService {
  const now = options.now ?? (() => new Date());
  let seq = 0;
  const id = (prefix: string): string => `${prefix}_${(++seq).toString(36).padStart(6, "0")}`;
  const iso = (): string => now().toISOString();

  const channels = new Map<string, ChannelRow>();
  const messages = new Map<string, MessageRow>();
  const endpoints = new Map<string, EndpointRow>();
  const preferences = new Map<string, PreferencesRow>(); // key: `${orgId}:${userId}`
  const overrides = new Map<string, AlertRuleOverrideRow>(); // key: `${orgId}:${eventType}`
  const readPointers = new Map<string, string>(); // `${orgId}:${userId}:${channelId}` -> createdAt
  const announcementReads = new Map<string, string>(); // WP 2.9: `${messageId}:${userId}` -> readAt
  const inbox = new Map<string, AlertInboxItem[]>(); // `${orgId}:${userId}` -> items
  const eligibleStaff = new Map(
    (options.seed?.eligibleStaff ?? []).map((staff) => [`${staff.orgId}:${staff.userId}`, staff]),
  );
  const careTeamPatients = new Map(
    (options.seed?.careTeamPatients ?? []).map((patient) => [
      `${patient.orgId}:${patient.patientId}`,
      new Set(patient.memberUserIds),
    ]),
  );

  const assertEligibleStaff = (orgId: string, userId: string): void => {
    const staff = eligibleStaff.get(`${orgId}:${userId}`);
    if (!staff || (staff.status ?? "active") !== "active") {
      throw new NotFoundError("eligible staff member", userId);
    }
  };

  for (const c of options.seed?.channels ?? []) {
    const members = new Map<string, { role: ChannelMemberRole; source: ChannelMemberSource }>();
    for (const m of c.members ?? []) {
      members.set(m.userId, { role: m.role ?? "member", source: m.source ?? "manual" });
    }
    channels.set(c.channelId, {
      channelId: c.channelId,
      orgId: c.orgId,
      kind: c.kind,
      title: c.title ?? null,
      subjectId: c.subjectId ?? null,
      archivedAt: c.archivedAt ?? null,
      members,
    });
  }
  for (const m of options.seed?.messages ?? []) {
    messages.set(m.messageId, {
      messageId: m.messageId,
      channelId: m.channelId,
      orgId: m.orgId,
      authorUserId: m.authorUserId,
      body: m.body ?? "seeded",
      bodyKind: "plain",
      createdAt: iso(),
      editedAt: null,
      deletedAt: null,
      parentMessageId: null,
      references: [],
    });
  }
  for (const a of options.seed?.alerts ?? []) {
    const key = `${a.orgId}:${a.userId}`;
    (inbox.get(key) ?? inbox.set(key, []).get(key)!).push(a.item);
  }

  const reactionPins = createReactionPinState();

  const channelOr404 = (orgId: string, channelId: string): ChannelRow => {
    const ch = channels.get(channelId);
    if (!ch || ch.orgId !== orgId) throw new NotFoundError("channel", channelId);
    return ch;
  };

  const mayManage = (orgId: string, actor: MemberAdminActor, ch: ChannelRow): Promise<boolean> =>
    mayManageChannelMembersResolved(
      actor,
      { kind: ch.kind, subjectId: ch.subjectId },
      options.resolvePatientLocationIds
        ? (patientId) => options.resolvePatientLocationIds!(orgId, patientId)
        : undefined,
    );

  const assertMayManage = async (
    orgId: string,
    actor: MemberAdminActor,
    ch: ChannelRow,
  ): Promise<void> => {
    if (!(await mayManage(orgId, actor, ch))) {
      throw new ForbiddenError("not permitted to manage members of this channel");
    }
  };

  const encodeMessageCursor = (message: MessageRow): string =>
    encodeURIComponent(JSON.stringify([message.createdAt, message.messageId]));
  const decodeMessageCursor = (cursor: string): readonly [string, string] | null => {
    try {
      const value = JSON.parse(decodeURIComponent(cursor)) as unknown;
      return Array.isArray(value) &&
        value.length === 2 &&
        value.every((item) => typeof item === "string")
        ? (value as [string, string])
        : null;
    } catch {
      return null;
    }
  };
  const messageOrder = (a: MessageRow, b: MessageRow): number =>
    a.createdAt.localeCompare(b.createdAt) || a.messageId.localeCompare(b.messageId);

  const toSummary = (orgId: string, userId: string, ch: ChannelRow): ChannelSummary => {
    const pointer = readPointers.get(`${orgId}:${userId}:${ch.channelId}`) ?? "";
    let unread = 0;
    let mentionCount = 0;
    for (const m of messages.values()) {
      if (m.channelId !== ch.channelId || m.deletedAt) continue;
      if (m.authorUserId === userId) continue;
      if (m.createdAt > pointer) unread++;
      if (
        m.createdAt > pointer &&
        m.references.some(
          (reference) => reference.kind === "staff" && reference.entityId === userId,
        )
      ) {
        mentionCount++;
      }
    }
    const latest = [...messages.values()]
      .filter((message) => message.orgId === orgId && message.channelId === ch.channelId)
      .sort(messageOrder)
      .at(-1);
    const peer =
      ch.kind === "dm"
        ? [...ch.members.keys()].find((memberUserId) => memberUserId !== userId)
        : undefined;
    const peerStaff = peer ? eligibleStaff.get(`${orgId}:${peer}`) : undefined;
    return {
      channelId: ch.channelId,
      kind: ch.kind,
      title: ch.kind === "dm" ? (peerStaff?.displayName ?? "Direct message") : ch.title,
      subjectId: ch.subjectId,
      archivedAt: ch.archivedAt,
      unreadCount: unread,
      mentionCount,
      participantRoles: ch.kind === "dm" ? (peerStaff?.roles ?? []) : [],
      lastActivityAt: latest?.createdAt ?? ch.archivedAt ?? "1970-01-01T00:00:00.000Z",
      lastMessage: latest
        ? {
            messageId: latest.messageId,
            preview: latest.deletedAt
              ? "Message deleted"
              : latest.body.replace(/\s+/g, " ").trim().slice(0, 140),
            createdAt: latest.createdAt,
            authorDisplayName: latest.authorUserId
              ? (eligibleStaff.get(`${orgId}:${latest.authorUserId}`)?.displayName ?? null)
              : null,
          }
        : null,
    };
  };

  /**
   * Mirrors the DB service's guard: edit/delete/mark-read need live channel access. No access (or an
   * unknown / cross-org message) is a 404; `writable` also refuses an archived channel with 410.
   */
  const accessibleMessage = async (
    canView: (orgId: string, userId: string, channelId: string) => Promise<boolean>,
    orgId: string,
    userId: string,
    messageId: string,
    writable: boolean,
  ) => {
    const m = messages.get(messageId);
    if (!m || m.orgId !== orgId || !(await canView(orgId, userId, m.channelId))) {
      throw new NotFoundError("message", messageId);
    }
    if (writable && channels.get(m.channelId)?.archivedAt) {
      throw new ChartWardenError("CHANNEL_ARCHIVED", "channel is archived", 410);
    }
    return m;
  };

  /** WP 2.4: the caller may use the channel (else the channel's 404) and it is not archived (410). */
  const channelWriteAccess = async (
    self: Pick<MessagingRouteService, "canViewChannel">,
    orgId: string,
    input: { userId: string; channelId: string },
  ): Promise<void> => {
    const channel = channelOr404(orgId, input.channelId);
    if (!(await self.canViewChannel(orgId, input.userId, input.channelId))) {
      throw new NotFoundError("channel", input.channelId);
    }
    if (channel.archivedAt)
      throw new ChartWardenError("CHANNEL_ARCHIVED", "channel is archived", 410);
  };

  /** WP 2.4: a LIVE message of THIS channel; anything else (unknown, other channel, deleted) is the same 404. */
  const liveChannelMessage = async (
    self: Pick<MessagingRouteService, "canViewChannel">,
    orgId: string,
    input: { userId: string; channelId: string; messageId: string },
  ): Promise<MessageRow> => {
    await channelWriteAccess(self, orgId, input);
    const m = messages.get(input.messageId);
    if (!m || m.orgId !== orgId || m.channelId !== input.channelId || m.deletedAt) {
      throw new NotFoundError("message", input.messageId);
    }
    return m;
  };

  /** One stored row as a reader sees it, including the WP 2.2 reply count (live direct replies only). */
  const resolveStored = (
    orgId: string,
    m: MessageRow,
    channel: { readonly kind: ChannelKind },
    viewerUserId: string,
  ): ResolvedMessage => {
    const replies = [...messages.values()].filter(
      (r) =>
        r.orgId === orgId &&
        r.channelId === m.channelId &&
        r.parentMessageId === m.messageId &&
        !r.deletedAt,
    );
    return {
      messageId: m.messageId,
      channelId: m.channelId,
      authorUserId: m.authorUserId,
      authorDisplayName: m.authorUserId
        ? (eligibleStaff.get(`${orgId}:${m.authorUserId}`)?.displayName ?? null)
        : null,
      body: m.deletedAt ? "" : m.body,
      bodyKind: m.bodyKind,
      ...(m.richBody && !m.deletedAt ? { bodyDoc: m.richBody } : {}),
      createdAt: m.createdAt,
      parentMessageId: m.parentMessageId,
      ...(m.urgentRecipientUserId ? { urgency: "urgent" as const } : {}),
      reactions: m.deletedAt ? [] : reactionPins.summary(m.messageId, viewerUserId),
      pinned: !m.deletedAt && reactionPins.isPinned(m.channelId, m.messageId),
      replyCount: replies.length,
      lastReplyAt:
        replies
          .map((r) => r.createdAt)
          .sort()
          .at(-1) ?? null,
      references: m.references.map((reference) => ({
        ...reference,
        displayLabel:
          reference.kind === "staff"
            ? (eligibleStaff.get(`${orgId}:${reference.entityId}`)?.displayName ?? "Staff member")
            : "Patient",
        navigable: reference.kind === "patient" && channel.kind === "care_team",
      })),
    };
  };

  return {
    async listChannels(orgId, userId) {
      const out: ChannelSummary[] = [];
      for (const ch of channels.values()) {
        const member = ch.members.get(userId);
        if (ch.orgId !== orgId || !member) continue;
        if (
          ch.kind === "care_team" &&
          member.source === "auto" &&
          (!ch.subjectId || !careTeamPatients.get(`${orgId}:${ch.subjectId}`)?.has(userId))
        ) {
          continue;
        }
        out.push(toSummary(orgId, userId, ch));
      }
      return out.sort(
        (a, b) =>
          b.lastActivityAt.localeCompare(a.lastActivityAt) ||
          a.channelId.localeCompare(b.channelId),
      );
    },

    async getChannel(orgId, userId, channelId) {
      const ch = channelOr404(orgId, channelId);
      const detail: ChannelDetail = {
        ...toSummary(orgId, userId, ch),
        patientId: ch.kind === "care_team" ? (ch.subjectId ?? null) : null,
        members: [...ch.members.entries()].map(([uid, m]) => ({
          userId: uid,
          role: m.role,
          source: m.source,
          displayName: eligibleStaff.get(`${orgId}:${uid}`)?.displayName ?? null,
        })),
      };
      return detail;
    },

    async listMessages(orgId, input) {
      const channel = channelOr404(orgId, input.channelId);
      const limit = input.limit ?? 50;
      const backward = input.direction === "backward";
      const cursor = input.cursor ? decodeMessageCursor(input.cursor) : null;
      let rows = [...messages.values()]
        .filter((m) => m.channelId === input.channelId && m.orgId === orgId)
        .sort(messageOrder);
      if (cursor) {
        rows = rows.filter((message) => {
          const comparison =
            message.createdAt.localeCompare(cursor[0]) ||
            message.messageId.localeCompare(cursor[1]);
          return backward ? comparison < 0 : comparison > 0;
        });
      }
      if (backward) rows.reverse();
      const hasMore = rows.length > limit;
      const pageRows = rows.slice(0, limit);
      if (backward) pageRows.reverse();
      const page = pageRows.map((m) => resolveStored(orgId, m, channel, input.userId));
      return {
        messages: page,
        nextCursor:
          hasMore && pageRows.length > 0
            ? encodeMessageCursor(backward ? pageRows[0]! : pageRows.at(-1)!)
            : undefined,
        patientId: channel.kind === "care_team" ? (channel.subjectId ?? null) : null,
      };
    },

    async listThread(orgId, input) {
      const channel = channelOr404(orgId, input.channelId);
      const root = messages.get(input.messageId);
      if (root?.orgId !== orgId || root.channelId !== input.channelId) {
        throw new NotFoundError("message", input.messageId);
      }
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
      const cursor = input.cursor ? decodeMessageCursor(input.cursor) : null;
      const afterCursor = (m: MessageRow): boolean =>
        !cursor ||
        (m.createdAt.localeCompare(cursor[0]) || m.messageId.localeCompare(cursor[1])) > 0;
      const replies = [...messages.values()]
        .filter((m) => m.orgId === orgId && m.parentMessageId === input.messageId)
        .sort(messageOrder)
        .filter(afterCursor);
      const pageRows = replies.slice(0, limit);
      return {
        root: resolveStored(orgId, root, channel, input.userId),
        replies: pageRows.map((m) => resolveStored(orgId, m, channel, input.userId)),
        nextCursor:
          replies.length > limit && pageRows.length > 0
            ? encodeMessageCursor(pageRows.at(-1)!)
            : undefined,
        patientId: channel.kind === "care_team" ? (channel.subjectId ?? null) : null,
      };
    },

    // ── WP 2.4: reactions and pins ──────────────────────────────────────────────────────────────
    async setReaction(orgId, input) {
      if (!isMessageReactionKey(input.emoji)) {
        throw new ChartWardenError("INVALID_REACTION", "unknown reaction", 422);
      }
      const m = await liveChannelMessage(this, orgId, input);
      reactionPins.setReaction(m.messageId, input.emoji, input.userId, input.present);
      return { reactions: reactionPins.summary(m.messageId, input.userId) };
    },

    async pinMessage(orgId, input) {
      const m = await liveChannelMessage(this, orgId, input);
      const result = reactionPins.pin(m.channelId, m.messageId, iso());
      if (result === "capReached") {
        throw new ChartWardenError(
          "PIN_LIMIT_REACHED",
          `a channel can pin at most ${MAX_PINS_PER_CHANNEL} messages`,
          409,
        );
      }
      return result;
    },

    async unpinMessage(orgId, input) {
      await channelWriteAccess(this, orgId, input);
      reactionPins.unpin(input.channelId, input.messageId);
    },

    async listPins(orgId, input) {
      const channel = channelOr404(orgId, input.channelId);
      if (!(await this.canViewChannel(orgId, input.userId, input.channelId))) {
        throw new NotFoundError("channel", input.channelId);
      }
      const pins = reactionPins
        .pinned(input.channelId)
        .map((p) => messages.get(p.messageId))
        .filter((m): m is MessageRow => !!m && m.orgId === orgId && !m.deletedAt)
        .map((m) => resolveStored(orgId, m, channel, input.userId));
      return { pins, patientId: channel.kind === "care_team" ? (channel.subjectId ?? null) : null };
    },

    async searchMessages(orgId, input) {
      const channel = channelOr404(orgId, input.channelId);
      if (!(await this.canViewChannel(orgId, input.userId, input.channelId))) {
        throw new NotFoundError("channel", input.channelId);
      }
      if (channel.archivedAt)
        throw new ChartWardenError("CHANNEL_ARCHIVED", "channel is archived", 410);
      const terms = assertSearchHasCriteria(input);
      const limit = searchPageSize(input.limit);
      const cursor = input.cursor ? decodeMessageCursor(input.cursor) : null;
      const fromMs = input.from ? Date.parse(input.from) : null;
      const toMs = input.to ? Date.parse(input.to) : null;
      const candidates = [...messages.values()]
        .filter((m) => m.orgId === orgId && m.channelId === input.channelId && !m.deletedAt)
        .sort(messageOrder)
        .reverse()
        .filter(
          (m) =>
            !cursor ||
            (m.createdAt.localeCompare(cursor[0]) || m.messageId.localeCompare(cursor[1])) < 0,
        );
      const results: ResolvedMessage[] = [];
      let scanned = 0;
      let last: MessageRow | undefined;
      let more = false;
      for (const m of candidates) {
        if (results.length >= limit || scanned >= SEARCH_MAX_SCAN_PER_REQUEST) {
          more = true;
          break;
        }
        scanned += 1;
        last = m;
        const at = Date.parse(m.createdAt);
        if (input.senderUserId && m.authorUserId !== input.senderUserId) continue;
        if ((fromMs !== null && at < fromMs) || (toMs !== null && at >= toMs)) continue;
        if (terms.length > 0 && !bodyMatchesTerms(normalizeSearchText(m.body), terms)) continue;
        const resolved = resolveStored(orgId, m, channel, input.userId);
        if (input.hasAttachment && (resolved.attachments?.length ?? 0) === 0) continue;
        results.push(resolved);
      }
      return {
        results,
        ...(more && last ? { nextCursor: encodeMessageCursor(last) } : {}),
        scanned,
        scanCapped: more && results.length < limit,
        patientId: channel.kind === "care_team" ? (channel.subjectId ?? null) : null,
      };
    },

    async sendMessage(orgId, input) {
      const ch = channelOr404(orgId, input.channelId);
      if (ch.archivedAt) {
        throw new ChartWardenError("CHANNEL_ARCHIVED", "channel is archived", 410);
      }
      const richBody = sanitizedRichBody(input.richBody);
      assertSbarWrite(richBody, ch.kind, effectiveSbarPolicy(options.sbarPolicy ?? null));
      if (input.urgentRecipientUserId) {
        assertUrgentSend({
          channelKind: ch.kind,
          richBody,
          authorUserId: input.authorUserId,
          recipientUserId: input.urgentRecipientUserId,
          recipientIsActiveMember: ch.members.has(input.urgentRecipientUserId),
        });
      }
      validateReferences(input.body, input.references ?? [], ch, eligibleStaff);
      // Same rule as the DB service (audit F5): a missing, cross-org or other-channel parent is one answer.
      if (input.parentMessageId) {
        const parent = messages.get(input.parentMessageId);
        if (parent?.orgId !== orgId || parent.channelId !== input.channelId) {
          throw new ChartWardenError(
            "PARENT_MESSAGE_NOT_IN_CHANNEL",
            "a reply's parent message must be in the same channel",
            422,
          );
        }
        if (parent.parentMessageId) {
          throw new ChartWardenError(
            "PARENT_MESSAGE_IS_REPLY",
            "a reply must target the thread's root message, not another reply",
            422,
          );
        }
      }
      const messageId = id("msg");
      const createdAt = iso();
      messages.set(messageId, {
        messageId,
        channelId: input.channelId,
        orgId,
        authorUserId: input.authorUserId,
        body: input.body,
        bodyKind: richBody ? "rich" : (input.bodyKind ?? "plain"),
        ...(richBody ? { richBody } : {}),
        createdAt,
        editedAt: null,
        deletedAt: null,
        parentMessageId: input.parentMessageId ?? null,
        references: input.references ?? [],
        ...(input.urgentRecipientUserId
          ? { urgentRecipientUserId: input.urgentRecipientUserId }
          : {}),
      });
      // WP 3.10: the same all-or-nothing contract as the database core - a throwing hook removes the message again.
      try {
        await input.inTransaction?.(null, { messageId, createdAt });
      } catch (err) {
        messages.delete(messageId);
        throw err;
      }
      return { messageId, channelId: input.channelId, createdAt };
    },

    async editMessage(orgId, input) {
      const m = await accessibleMessage(
        (o, u, c) => this.canViewChannel(o, u, c),
        orgId,
        input.userId,
        input.messageId,
        true,
      );
      if (m.deletedAt) throw new NotFoundError("message", input.messageId);
      if (m.authorUserId !== input.userId) {
        throw new ForbiddenError("only the author may edit a message");
      }
      assertUrgencyEditable(m.urgentRecipientUserId ? "urgent" : "routine");
      validateReferences(
        input.body,
        input.references ?? [],
        channelOr404(orgId, m.channelId),
        eligibleStaff,
      );
      const richBody = sanitizedRichBody(input.richBody);
      assertSbarWrite(
        richBody,
        channelOr404(orgId, m.channelId).kind,
        effectiveSbarPolicy(options.sbarPolicy ?? null),
      );
      m.body = input.body;
      m.richBody = richBody;
      if (richBody) m.bodyKind = "rich";
      else if (m.bodyKind === "rich") m.bodyKind = "plain";
      m.references = input.references ?? [];
      m.editedAt = iso();
      return { messageId: m.messageId, editedAt: m.editedAt };
    },

    async deleteMessage(orgId, input) {
      const m = await accessibleMessage(
        (o, u, c) => this.canViewChannel(o, u, c),
        orgId,
        input.userId,
        input.messageId,
        false,
      );
      if (m.deletedAt) throw new NotFoundError("message", input.messageId);
      if (m.authorUserId !== input.userId) {
        throw new ForbiddenError("only the author may delete a message");
      }
      m.deletedAt = iso();
    },

    async markRead(orgId, input) {
      const m = await accessibleMessage(
        (o, u, c) => this.canViewChannel(o, u, c),
        orgId,
        input.userId,
        input.messageId,
        false,
      );
      // Single → pointer to this message; upTo → same (all earlier are already ≤ this createdAt).
      readPointers.set(`${orgId}:${input.userId}:${m.channelId}`, m.createdAt);
      // WP 2.9: an announcement channel has no members, so its receipts are recorded per reader (never the author).
      if (channels.get(m.channelId)?.kind === "announcement") {
        const covered: MessageRow[] = [];
        for (const candidate of messages.values()) {
          if (candidate.channelId !== m.channelId) continue;
          if (candidate.messageId === m.messageId) covered.push(candidate);
          else if (input.upTo && !covered.some((c) => c.messageId === m.messageId))
            covered.push(candidate);
        }
        for (const read of covered) {
          const key = `${read.messageId}:${input.userId}`;
          if (read.authorUserId !== input.userId && !announcementReads.has(key)) {
            announcementReads.set(key, iso());
          }
        }
      }
    },

    async searchDmEligibleStaff(orgId, userId, query) {
      assertEligibleStaff(orgId, userId);
      const needle = query.trim().toLowerCase();
      return [...eligibleStaff.values()]
        .filter(
          (staff) =>
            staff.orgId === orgId &&
            staff.userId !== userId &&
            (staff.status ?? "active") === "active" &&
            (!needle ||
              staff.displayName.toLowerCase().includes(needle) ||
              staff.roles.some((role) => role.toLowerCase().includes(needle))),
        )
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .slice(0, 25)
        .map(({ userId: id, displayName, roles }) => ({ userId: id, displayName, roles }));
    },

    async searchMentionCandidates(orgId, userId, channelId, query) {
      const channel = channelOr404(orgId, channelId);
      if (!(await this.canViewChannel(orgId, userId, channelId))) {
        throw new NotFoundError("channel", channelId);
      }
      const needle = query.trim().toLowerCase();
      const staff = [...channel.members.keys()]
        .map((memberUserId) => eligibleStaff.get(`${orgId}:${memberUserId}`))
        .filter((member): member is NonNullable<typeof member> => !!member)
        .filter(
          (member) =>
            (member.status ?? "active") === "active" &&
            (!needle || member.displayName.toLowerCase().includes(needle)),
        )
        .map((member) => ({
          kind: "staff" as const,
          entityId: member.userId,
          displayName: member.displayName,
          detail: member.roles.join(" · ") || null,
        }));
      const patient =
        channel.kind === "care_team" && channel.subjectId && (!needle || "patient".includes(needle))
          ? [
              {
                kind: "patient" as const,
                entityId: channel.subjectId,
                displayName: "Patient",
                detail: "Care team patient",
              },
            ]
          : [];
      return [...staff, ...patient];
    },

    async searchMentionNonMembers(orgId, userId, channelId, query) {
      const channel = channelOr404(orgId, channelId);
      if (!(await this.canViewChannel(orgId, userId, channelId))) {
        throw new NotFoundError("channel", channelId);
      }
      const needle = query.trim().toLowerCase();
      if (channel.kind === "dm" || channel.kind === "announcement" || needle.length < 2) return [];
      return [...eligibleStaff.values()]
        .filter(
          (member) =>
            member.orgId === orgId &&
            member.userId !== userId &&
            !channel.members.has(member.userId) &&
            (member.status ?? "active") === "active" &&
            member.displayName.toLowerCase().includes(needle),
        )
        .slice(0, 10)
        .map((member) => ({ entityId: member.userId, displayName: member.displayName }));
    },

    async openDm(orgId, userId, peerUserId) {
      if (peerUserId === userId) {
        throw new ConflictError("cannot open a DM with yourself");
      }
      assertEligibleStaff(orgId, userId);
      assertEligibleStaff(orgId, peerUserId);
      for (const ch of channels.values()) {
        if (
          ch.orgId === orgId &&
          ch.kind === "dm" &&
          ch.members.size === 2 &&
          ch.members.has(userId) &&
          ch.members.has(peerUserId)
        ) {
          return { channelId: ch.channelId, created: false };
        }
      }
      const channelId = id("ch");
      const members = new Map<string, { role: ChannelMemberRole; source: ChannelMemberSource }>();
      members.set(userId, { role: "owner", source: "manual" });
      members.set(peerUserId, { role: "member", source: "manual" });
      channels.set(channelId, {
        channelId,
        orgId,
        kind: "dm",
        title: null,
        subjectId: null,
        archivedAt: null,
        members,
      });
      return { channelId, created: true };
    },

    async createGroup(orgId, userId, input) {
      const title = input.title.trim();
      const peers = [...new Set(input.userIds)];
      if (
        !title ||
        title.length > 80 ||
        peers.length < 2 ||
        peers.length > 49 ||
        peers.includes(userId)
      ) {
        throw new ChartWardenError(
          "INVALID_GROUP",
          "a group needs a title and at least two other staff members",
          422,
        );
      }
      assertEligibleStaff(orgId, userId);
      for (const peerId of peers) assertEligibleStaff(orgId, peerId);
      const channelId = id("ch");
      const members = new Map<string, { role: ChannelMemberRole; source: ChannelMemberSource }>();
      members.set(userId, { role: "owner", source: "manual" });
      for (const peerId of peers) members.set(peerId, { role: "member", source: "manual" });
      channels.set(channelId, {
        channelId,
        orgId,
        kind: "group",
        title,
        subjectId: null,
        archivedAt: null,
        members,
      });
      return { channelId, created: true as const };
    },

    async openCareTeamChannel(orgId, userId, patientId) {
      assertEligibleStaff(orgId, userId);
      const roster = careTeamPatients.get(`${orgId}:${patientId}`);
      const existing = [...channels.values()].find(
        (channel) =>
          channel.orgId === orgId &&
          channel.kind === "care_team" &&
          channel.subjectId === patientId,
      );
      const hasManualAccess = existing?.members.get(userId)?.source === "manual";
      if (!roster || (!roster.has(userId) && !hasManualAccess)) {
        throw new NotFoundError("care team conversation", patientId);
      }

      let channel = existing;
      if (!channel) {
        const channelId = id("ch");
        channel = {
          channelId,
          orgId,
          kind: "care_team",
          title: "Care team",
          subjectId: patientId,
          archivedAt: null,
          members: new Map(),
        };
        channels.set(channelId, channel);
      }
      if (!channel.archivedAt) {
        for (const memberUserId of roster) {
          if (!channel.members.has(memberUserId)) {
            channel.members.set(memberUserId, { role: "member", source: "auto" });
          }
        }
      }
      for (const [memberUserId, member] of channel.members) {
        if (member.source === "auto" && !roster.has(memberUserId)) {
          channel.members.delete(memberUserId);
        }
      }
      const effectiveMember = channel.members.get(userId);
      if (!effectiveMember || (effectiveMember.source === "auto" && !roster.has(userId))) {
        throw new NotFoundError("care team conversation", patientId);
      }
      return {
        channelId: channel.channelId,
        kind: "care_team" as const,
        patientId,
        archived: channel.archivedAt !== null,
      };
    },

    async canManageMembers(orgId, actor, channelId) {
      const ch = channels.get(channelId);
      if (!ch || ch.orgId !== orgId) return false;
      return mayManage(orgId, actor, ch);
    },

    async addMember(orgId, input) {
      const ch = channelOr404(orgId, input.channelId);
      await assertMayManage(orgId, input.actor, ch);
      if (ch.kind === "dm") throw new ForbiddenError("direct-message membership cannot be changed");
      assertEligibleStaff(orgId, input.userId);
      ch.members.set(input.userId, { role: input.role ?? "member", source: "manual" });
    },

    async listMembers(orgId, actor, channelId) {
      const ch = channelOr404(orgId, channelId);
      if (ch.kind === "dm")
        throw new ForbiddenError("direct-message membership cannot be listed here");
      await assertMayManage(orgId, actor, ch);
      return [...ch.members.entries()].flatMap(([uid, m]) => {
        const staff = eligibleStaff.get(`${orgId}:${uid}`);
        if (!staff || (staff.status ?? "active") !== "active") return [];
        return [{ userId: uid, role: m.role, source: m.source, displayName: staff.displayName }];
      });
    },

    async archiveChannel(orgId, input) {
      const ch = channelOr404(orgId, input.channelId);
      assertMayArchiveChannel(input.actor, ch.kind);
      ch.archivedAt ??= iso();
    },

    async unarchiveChannel(orgId, input) {
      const ch = channelOr404(orgId, input.channelId);
      assertMayArchiveChannel(input.actor, ch.kind, "unarchive");
      ch.archivedAt = null;
    },

    async removeMember(orgId, input) {
      const ch = channelOr404(orgId, input.channelId);
      await assertMayManage(orgId, input.actor, ch);
      if (!ch.members.delete(input.userId)) {
        throw new NotFoundError("channel member", input.userId);
      }
    },

    async announce(orgId, input) {
      let channel: ChannelRow | undefined;
      for (const ch of channels.values()) {
        if (ch.orgId === orgId && ch.kind === "announcement") {
          channel = ch;
          break;
        }
      }
      if (!channel) {
        const channelId = id("ch");
        channel = {
          channelId,
          orgId,
          kind: "announcement",
          title: "Announcements",
          subjectId: null,
          archivedAt: null,
          members: new Map(),
        };
        channels.set(channelId, channel);
      }
      const messageId = id("msg");
      const createdAt = iso();
      messages.set(messageId, {
        messageId,
        channelId: channel.channelId,
        orgId,
        authorUserId: input.authorUserId,
        body: input.body,
        bodyKind: "plain",
        createdAt,
        editedAt: null,
        deletedAt: null,
        parentMessageId: null,
        references: [],
      });
      return { messageId, channelId: channel.channelId, createdAt };
    },

    async isAnnouncementChannel(orgId, _userId, channelId) {
      const ch = channels.get(channelId);
      return !!ch && ch.orgId === orgId && ch.kind === "announcement";
    },

    async listAnnouncementReceipts(orgId, input) {
      const m = messages.get(input.messageId);
      const ch = m && channels.get(m.channelId);
      if (!m || m.orgId !== orgId || !ch || ch.kind !== "announcement" || m.deletedAt) {
        throw new NotFoundError("announcement", input.messageId);
      }
      const recipients = [...eligibleStaff.values()].filter(
        (staff) =>
          staff.orgId === orgId &&
          (staff.status ?? "active") === "active" &&
          staff.userId !== m.authorUserId,
      );
      const readers: AnnouncementReader[] = [];
      const unread: AnnouncementReceiptPerson[] = [];
      for (const staff of recipients) {
        const readAt = announcementReads.get(`${m.messageId}:${staff.userId}`);
        if (readAt) readers.push({ userId: staff.userId, displayName: staff.displayName, readAt });
        else unread.push({ userId: staff.userId, displayName: staff.displayName });
      }
      return {
        messageId: m.messageId,
        channelId: m.channelId,
        sentAt: m.createdAt,
        recipientCount: recipients.length,
        readCount: readers.length,
        readers: readers.slice(0, RECEIPT_LIST_LIMIT),
        unread: unread.slice(0, RECEIPT_LIST_LIMIT),
        truncated: readers.length > RECEIPT_LIST_LIMIT || unread.length > RECEIPT_LIST_LIMIT,
      };
    },

    async createDepartmentChannel(orgId, input) {
      assertEligibleStaff(orgId, input.creatorUserId);
      const subject = (options.seed?.departmentSubjects ?? []).find(
        (s) => s.orgId === orgId && s.kind === input.kind && s.subjectId === input.subjectId,
      );
      if (!subject) throw new NotFoundError(`${input.kind} subject`, input.subjectId);
      for (const ch of channels.values()) {
        if (ch.orgId === orgId && ch.kind === input.kind && ch.subjectId === input.subjectId) {
          return { channelId: ch.channelId, created: false };
        }
      }
      const channelId = id("ch");
      channels.set(channelId, {
        channelId,
        orgId,
        kind: input.kind,
        title: input.title ?? subject.name,
        subjectId: input.subjectId,
        archivedAt: null,
        members: new Map([[input.creatorUserId, { role: "owner", source: "manual" }]]),
      });
      return { channelId, created: true };
    },

    async canViewChannel(orgId, userId, channelId) {
      const staff = eligibleStaff.get(`${orgId}:${userId}`);
      if (!staff || (staff.status ?? "active") !== "active") return false;
      const ch = channels.get(channelId);
      if (!ch || ch.orgId !== orgId) return false;
      // announcement is org-wide broadcast — every authenticated org member may read it.
      if (ch.kind === "announcement") return true;
      const member = ch.members.get(userId);
      if (!member) return false;
      if (ch.kind === "care_team" && member.source === "auto") {
        return !!ch.subjectId && !!careTeamPatients.get(`${orgId}:${ch.subjectId}`)?.has(userId);
      }
      return true;
    },

    // ADR-0087: the in-memory slice has no break-glass grants, so read visibility is exactly membership.
    async canReadChannel(orgId, userId, channelId) {
      return this.canViewChannel(orgId, userId, channelId);
    },

    async getPreferences(orgId, userId) {
      const key = `${orgId}:${userId}`;
      let row = preferences.get(key);
      if (!row) {
        row = {
          id: id("pref"),
          orgId,
          userId,
          routingMap: {},
          quietHours: DEFAULT_QUIET_HOURS,
          vacationForwardToUserId: null,
          vacationUntil: null,
          updatedAt: iso(),
        };
        preferences.set(key, row);
      }
      return toPreferencesView(row);
    },

    async putPreferences(orgId, userId, input) {
      validateRoutingMap(input.routingMap);
      if (input.vacationForwardToUserId && input.vacationForwardToUserId === userId) {
        throw new ChartWardenError("VACATION_FORWARD_SELF", "cannot forward to yourself", 409);
      }
      if (input.vacationForwardToUserId) {
        assertEligibleStaff(orgId, input.vacationForwardToUserId);
        const target = preferences.get(`${orgId}:${input.vacationForwardToUserId}`);
        if (target?.vacationForwardToUserId === userId) {
          throw new ChartWardenError(
            "VACATION_FORWARD_CYCLE",
            "the forward target also forwards to you",
            409,
          );
        }
        // A forward target pairs with a future expiry (DB-005 — enforced here at write time, the
        // same invariant the Drizzle-backed store enforces; mirrored so this in-memory reference
        // stays behaviorally accurate, not just structurally similar).
        if (!input.vacationUntil || new Date(input.vacationUntil).getTime() <= Date.now()) {
          throw new ChartWardenError(
            "VACATION_UNTIL_NOT_FUTURE",
            "vacationUntil must be set and in the future when vacationForwardToUserId is set",
            422,
          );
        }
      }
      const key = `${orgId}:${userId}`;
      const existing = preferences.get(key);
      const row: PreferencesRow = {
        id: existing?.id ?? id("pref"),
        orgId,
        userId,
        routingMap: input.routingMap,
        quietHours: input.quietHours,
        vacationForwardToUserId: input.vacationForwardToUserId ?? null,
        vacationUntil: input.vacationUntil ?? null,
        updatedAt: iso(),
      };
      preferences.set(key, row);
      return { id: row.id, updatedAt: row.updatedAt };
    },

    async registerEndpoint(orgId, userId, input: DeliveryEndpointInput) {
      // ADR-0105: the same native install re-registering with a rotated token keeps its single endpoint.
      if (input.installId && input.provider && input.provider !== "web") {
        const same = [...endpoints.values()].find(
          (e) =>
            e.userId === userId && e.provider === input.provider && e.installId === input.installId,
        );
        if (same) {
          for (const e of endpoints.values())
            if (e !== same && e.userId === userId && e.target === input.target)
              endpoints.delete(e.endpointId);
          same.target = input.target;
          same.verificationStatus = "verified";
          same.environment = input.environment ?? null;
          same.appVersion = input.appVersion ?? null;
          same.appBuild = input.appBuild ?? null;
          return {
            endpointId: same.endpointId,
            channel: same.channel,
            verificationStatus: same.verificationStatus,
          };
        }
      }
      const endpointId = id("ep");
      // push is browser-issued → immediately verified; sms/email need a verification token.
      const verified = input.channel === "push";
      const row: EndpointRow = {
        endpointId,
        orgId,
        userId,
        channel: input.channel,
        target: input.target,
        provider: input.provider ?? "web",
        installId: input.installId ?? null,
        environment: input.environment ?? null,
        appVersion: input.appVersion ?? null,
        appBuild: input.appBuild ?? null,
        verificationStatus: verified ? "verified" : "pending",
        token: verified ? null : "000000", // deterministic slice token; prod sends a real code
      };
      endpoints.set(endpointId, row);
      return { endpointId, channel: row.channel, verificationStatus: row.verificationStatus };
    },

    async verifyEndpoint(orgId, userId, endpointId, token) {
      const row = endpoints.get(endpointId);
      if (!row || row.orgId !== orgId || row.userId !== userId) {
        throw new NotFoundError("delivery endpoint", endpointId);
      }
      if (row.verificationStatus === "verified") {
        return { endpointId, channel: row.channel, verificationStatus: row.verificationStatus };
      }
      if (token !== row.token) {
        throw new ChartWardenError("INVALID_TOKEN", "verification token does not match", 422);
      }
      row.verificationStatus = "verified";
      row.token = null;
      return { endpointId, channel: row.channel, verificationStatus: row.verificationStatus };
    },

    async listEndpoints(orgId, userId) {
      return [...endpoints.values()]
        .filter((e) => e.orgId === orgId && e.userId === userId)
        .reverse()
        .map((e) => ({
          endpointId: e.endpointId,
          channel: e.channel,
          provider: e.provider,
          verificationStatus: e.verificationStatus,
          installId: e.installId,
          environment: e.environment,
          appVersion: e.appVersion,
          appBuild: e.appBuild,
          lastFailureCode: null,
          rotatedAt: null,
          createdAt: new Date(0).toISOString(),
        }));
    },

    async removeEndpoint(orgId, userId, endpointId) {
      const row = endpoints.get(endpointId);
      if (!row || row.orgId !== orgId || row.userId !== userId) {
        throw new NotFoundError("delivery endpoint", endpointId);
      }
      endpoints.delete(endpointId);
    },

    async alertInbox(orgId, userId) {
      return [...(inbox.get(`${orgId}:${userId}`) ?? [])];
    },

    async attentionInbox(orgId, userId, input): Promise<AttentionInboxPage> {
      const source = inbox.get(`${orgId}:${userId}`) ?? [];
      const projection = projectAttentionOccurrences(
        source.map((item) => ({
          organizationId: orgId,
          recipientUserId: userId,
          technicalEventId: item.alertId,
          eventType: item.eventType,
          severity: item.severity,
          summary: item.summary,
          deepLink: item.deepLink,
          createdAt: item.createdAt,
          readAt: item.readAt,
          businessIdentity: null,
        })),
        { isProtectedWorkflow: isSystemLockedEventType },
      );
      const sourceByAlertId = new Map(source.map((item) => [item.alertId, item]));
      const after = input.after;
      const afterTime = after ? Date.parse(after.createdAt) : null;
      const candidates = projection.items.filter((item) => {
        const filter = input.filter ?? "all";
        if (filter === "unread" && !item.isUnread) return false;
        if (filter === "important" && item.severity !== "critical" && item.severity !== "warn")
          return false;
        if (
          filter === "mentions" &&
          (item.presentationKind !== "individual" ||
            item.technicalEventId === null ||
            sourceByAlertId.get(item.technicalEventId)?.eventType !== "m36.message.mentioned")
        )
          return false;
        if (afterTime === null) return true;
        const createdAt = Date.parse(item.lastOccurredAt);
        return createdAt < afterTime || (createdAt === afterTime && item.id < after!.id);
      });
      const limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
      const rows = candidates.slice(0, limit + 1);
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const items = page.map((projected) => {
        const sourceItem = sourceByAlertId.get(projected.technicalEventId ?? projected.id);
        if (!sourceItem) throw new Error("attention projection lost its individual alert source");
        return {
          ...projected,
          category: sourceItem.category,
          deliveryStatus: sourceItem.deliveryStatus,
          createdAt: sourceItem.createdAt,
        };
      });
      const last = page.at(-1);
      const nextAnchor: AttentionPageAnchor | null =
        hasMore && last ? { createdAt: last.lastOccurredAt, id: last.id } : null;
      return { items, nextAnchor, hasMore };
    },

    async attentionItem(orgId, userId, attentionId) {
      const page = await this.attentionInbox(orgId, userId, { after: null, limit: 200 });
      const item = page.items.find((candidate) => candidate.id === attentionId);
      if (!item) throw new NotFoundError("attention", attentionId);
      return item;
    },

    async attentionHistory(orgId, userId, attentionId, input): Promise<AttentionHistoryPage> {
      const item = await this.attentionItem(orgId, userId, attentionId);
      if (item.presentationKind === "group")
        return { occurrences: [], nextAnchor: null, hasMore: false };
      const source = inbox.get(`${orgId}:${userId}`) ?? [];
      const occurrence = source.find((candidate) => candidate.alertId === item.id);
      if (!occurrence) throw new NotFoundError("attention", attentionId);
      const afterMatches = input.after?.id === occurrence.alertId;
      const occurrences = afterMatches
        ? []
        : [
            {
              alertId: occurrence.alertId,
              eventType: occurrence.eventType,
              severity: occurrence.severity,
              occurredAt: occurrence.createdAt,
              readAt: occurrence.readAt,
              summary: occurrence.summary,
              deepLink: occurrence.deepLink,
              occurrenceKind: "notification" as const,
            },
          ];
      return { occurrences, nextAnchor: null, hasMore: false };
    },

    async markAttentionRead(orgId, userId, attentionId) {
      return this.markAlertRead(orgId, userId, attentionId);
    },

    async attentionCounters(orgId, userId): Promise<AttentionCounters> {
      const source = inbox.get(`${orgId}:${userId}`) ?? [];
      const unread = source.reduce((count, item) => count + (item.readAt === null ? 1 : 0), 0);
      const unsupported = {
        status: "unsupported" as const,
        value: null,
        reason: "no_qualified_source" as const,
      };
      return {
        unreadPresentationItems: { status: "available", value: unread },
        unreadOccurrences: { status: "available", value: unread },
        activePersistentConditions: unsupported,
        activeCriticalConditions: unsupported,
        rnCoverageActiveConditions: unsupported,
        outstandingAcknowledgments: unsupported,
        actionableWork: unsupported,
      };
    },

    async markAlertRead(orgId, userId, alertId) {
      const key = `${orgId}:${userId}`;
      const items = inbox.get(key) ?? [];

      const index = items.findIndex((item) => item.alertId === alertId);

      if (index < 0) {
        throw new NotFoundError("alert", alertId);
      }

      const item = items[index]!;

      items[index] = {
        ...item,
        readAt: new Date().toISOString(),
      };

      inbox.set(key, items);
    },

    async markAllAlertsRead(orgId, userId) {
      const key = `${orgId}:${userId}`;
      const items = inbox.get(key);
      if (!items) return;
      const readAt = new Date().toISOString();
      inbox.set(
        key,
        items.map((item) => (item.readAt ? item : { ...item, readAt })),
      );
    },

    async listAlertRules(orgId) {
      return PLATFORM_DEFAULT_ALERT_RULES.map<AlertRuleView>((seed) => {
        const override = overrides.get(`${orgId}:${seed.eventType}`);
        if (override) {
          return {
            ruleId: override.ruleId,
            organizationId: override.orgId,
            eventType: override.eventType,
            category: override.category,
            severityFloor: override.severityFloor,
            recipientResolver: override.recipientResolver,
            systemLocked: override.systemLocked,
            enabled: override.enabled,
          };
        }
        return {
          ruleId: `platform:${seed.eventType}`,
          organizationId: null,
          eventType: seed.eventType,
          category: seed.category,
          severityFloor: seed.severityFloor,
          recipientResolver: seed.recipientResolver,
          systemLocked: seed.systemLocked,
          enabled: seed.enabled,
        };
      });
    },

    async patchAlertRule(orgId, input) {
      const base = resolveRuleBase(orgId, input.ruleId, overrides);
      if (!base) throw new NotFoundError("alert rule", input.ruleId);

      // §7.4 + GAP-102: a system_locked rule can never be disabled, re-resolved or downgraded (even by
      // alert.rules.manage) — judged against the PLATFORM floor, not the (possibly cloned) base row.
      assertLockedRulePatchAllowed(base.eventType, input.patch);
      if (
        input.patch.recipientResolver !== undefined &&
        !RECIPIENT_RESOLVERS.includes(input.patch.recipientResolver)
      ) {
        throw new ChartWardenError("INVALID_RESOLVER", "unknown recipient resolver", 422);
      }

      const key = `${orgId}:${base.eventType}`;
      const existing = overrides.get(key);
      const row: AlertRuleOverrideRow = {
        ruleId: existing?.ruleId ?? id("rule"), // clone a platform default into an org-scoped row
        orgId,
        eventType: base.eventType,
        category: base.category,
        severityFloor: input.patch.severityFloor ?? base.severityFloor,
        recipientResolver: input.patch.recipientResolver ?? base.recipientResolver,
        systemLocked: base.systemLocked || isSystemLockedEventType(base.eventType),
        enabled: input.patch.enabled ?? base.enabled,
      };
      overrides.set(key, row);
      return {
        ruleId: row.ruleId,
        organizationId: row.orgId,
        eventType: row.eventType,
        category: row.category,
        severityFloor: row.severityFloor,
        recipientResolver: row.recipientResolver,
        systemLocked: row.systemLocked,
        enabled: row.enabled,
      };
    },
  };
}

function toPreferencesView(row: PreferencesRow): NotificationPreferencesView {
  return {
    id: row.id,
    userId: row.userId,
    routingMap: row.routingMap,
    quietHours: row.quietHours,
    vacationForwardToUserId: row.vacationForwardToUserId,
    vacationUntil: row.vacationUntil,
    updatedAt: row.updatedAt,
  };
}

/** §4.2 INVALID_ROUTING_MAP: every category / severity / channel in the map must be known. */
function validateRoutingMap(map: RoutingMap): void {
  for (const [category, bySeverity] of Object.entries(map)) {
    if (!ALERT_CATEGORIES.includes(category as AlertCategory)) {
      throw new ChartWardenError(
        "INVALID_ROUTING_MAP",
        `unknown alert category '${category}'`,
        422,
      );
    }
    for (const [severity, channelsList] of Object.entries(bySeverity ?? {})) {
      if (!ALERT_SEVERITIES.includes(severity as AlertSeverity)) {
        throw new ChartWardenError("INVALID_ROUTING_MAP", `unknown severity '${severity}'`, 422);
      }
      for (const channel of channelsList ?? []) {
        if (!NOTIFICATION_CHANNELS.includes(channel)) {
          throw new ChartWardenError("INVALID_ROUTING_MAP", `unknown channel '${channel}'`, 422);
        }
      }
    }
  }
}

/** Resolve the rule a patch targets — a platform default (`platform:<event>`) or an org override
 *  (by its stored id) — into the base fields the patch is applied over. */
function resolveRuleBase(
  orgId: string,
  ruleId: string,
  overrides: Map<string, AlertRuleOverrideRow>,
): {
  eventType: string;
  category: AlertCategory;
  severityFloor: AlertSeverity;
  recipientResolver: AlertRecipientResolver;
  systemLocked: boolean;
  enabled: boolean;
} | null {
  if (ruleId.startsWith("platform:")) {
    const eventType = ruleId.slice("platform:".length);
    const seed = PLATFORM_DEFAULT_ALERT_RULES.find((r) => r.eventType === eventType);
    return seed
      ? {
          eventType: seed.eventType,
          category: seed.category,
          severityFloor: seed.severityFloor,
          recipientResolver: seed.recipientResolver,
          systemLocked: seed.systemLocked || SYSTEM_LOCKED_EVENTS.has(seed.eventType),
          enabled: seed.enabled,
        }
      : null;
  }
  for (const row of overrides.values()) {
    if (row.orgId === orgId && row.ruleId === ruleId) {
      return {
        eventType: row.eventType,
        category: row.category,
        severityFloor: row.severityFloor,
        recipientResolver: row.recipientResolver,
        systemLocked: row.systemLocked,
        enabled: row.enabled,
      };
    }
  }
  return null;
}
