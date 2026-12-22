import { hasOrgWideScope, resolveActorPermissions } from "@chartwarden/auth";
// apps/backend/src/modules/36-messaging — PRODUCTION messaging route-service adapter over Drizzle
// (FB-T04 reads; FB-T05 writes). The READ surface the merged-module screens consume (the channel
// sidebar, channel detail + members, the thread history envelope, the alert inbox, the actor's
// notification preferences, and the tenant + inherited platform alert rules) and the WRITE surface
// (send / edit / delete / receipts / DM / member admin / announce / preference + endpoint mutation /
// alert-rule override) both run live over the real M36 tables.
//
// Mirrors the FB-T01 `TerminologyStore` + FB-T03 `ConsentRouteService` live-store pattern: a single
// factory closing over the DbClient, every org-scoped read/write inside `withOrgContext` so RLS on
// `app.org_id` (+ the M4 write-audit trigger) is the backstop, no business logic the in-memory slice
// does not already own. The message send / receipt fan-out / DEK body encryption primitives are the
// shared write core (`messaging-write-core.ts`) the MessagingProvider seam uses too.
//
// RLS shape (M36-T03, §3.7–3.9):
//   • `channel` / `channel_member` / `message` / `message_receipt` / `alert` are ORG-SCOPED PHI-class
//     (app.org_id RLS) — read/written inside `withOrgContext`.
//   • `notification_delivery` / `alert_receipt` carry no organization_id; their RLS is the parent-join
//     into `alert`, so the alert-inbox join/receipt is visible exactly when the parent alert is (still
//     inside `withOrgContext`). `alert_receipt` (migration 0243) shipped without this — see 0247.
//   • `user_notification_preferences` / `delivery_endpoint` are user-scoped (app.user_id RLS) — the
//     SELF-only writes run inside `withOrgContext` (which sets both app.org_id and app.user_id).
//   • `alert_rule` is org-scoped but its platform-default rows (organization_id IS NULL) are read-all
//     to every tenant by the §7.4 `alert_rule_read` policy — so a single read under `withOrgContext`
//     returns BOTH the inherited platform defaults and the tenant's own overrides; an override clones
//     a platform default into an org-scoped row on first edit.
//
// SCOPE (FB-T05): message BODIES are envelope-encrypted under the per-tenant DEK (bytea body_cipher)
// at write time and decrypted for entitled readers on the thread read — the shared `MessageBodyCipher`
// loads the master KEK lazily so a read-only deployment without MESSAGING_ENCRYPTION_KEY still boots.
import { type DbClient, schema } from "@chartwarden/db";
import type {
  AlertCategory,
  AlertInboxItem,
  AlertRecipientResolver,
  AlertRuleView,
  AlertSeverity,
  AttentionCounters,
  AttentionHistoryPage,
  AttentionInboxItem,
  AttentionInboxPage,
  AttentionOccurrence,
  ChannelDetail,
  ChannelKind,
  ChannelMemberRole,
  ChannelMemberSource,
  ChannelSummary,
  DeliveryEndpointChannel,
  DeliveryEndpointInput,
  DeliveryEndpointVerification,
  DeliveryEndpointView,
  MessageBodyKind,
  MessageReferenceInput,
  MessagingProvider,
  MessagingRouteService,
  NotificationChannel,
  NotificationPreferencesView,
  QuietHoursConfig,
  RoutingMap,
} from "@chartwarden/messaging";
import {
  type MemberAdminActor,
  PLATFORM_DEFAULT_ALERT_RULES,
  type PatientLocationResolver,
  assertLockedRulePatchAllowed,
  assertMayArchiveChannel,
  assertUrgencyEditable,
  assertUrgentSend,
  isSystemLockedEventType,
  mayManageChannelMembersResolved,
  projectAttentionOccurrences,
  rollUpAlertOutcome,
} from "@chartwarden/messaging";
import { escapeLike } from "@chartwarden/shared/like";
import { decodeKeysetCursor, encodeCursor } from "@chartwarden/shared/route-kit";
import { withOrgContext } from "@chartwarden/tenancy";
import {
  ChartWardenError,
  ConflictError,
  ForbiddenError,
  type IpuRnCoverageAttentionEpisode,
  NotFoundError,
  formatMrn,
  isGroupTagKind,
  richBodySbar,
} from "@chartwarden/types";
import { type SQL, and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getSeam } from "../../bootstrap/index";
import { cancelOpenRequestForMessage } from "./ack-requests/ack-cancel";
import { assertMessageEditable } from "./ack-requests/ack-edit-lock";
import { ackGuardName } from "./ack-requests/ack-service";
import { projectAlertInboxPresentation } from "./alert-inbox-presentation";
import { attachmentPreviewLabel } from "./attachment-preview-label";
import { bindAttachmentsInTx, loadAttachmentViews } from "./attachments/attachment-service-db";
import {
  type BreakGlassFlagReader,
  type BreakGlassReadRecord,
  createBreakGlassReadAccess,
  recordBreakGlassRead,
} from "./break-glass/break-glass-read-access";
import { assertLinksMatchBody } from "./clinical-link/clinical-link-service";
import { reconcileClinicalLinksInTx } from "./clinical-link/clinical-link-store-db";
import { settleDraftAfterSend } from "./drafts/draft-after-send";
import {
  MAX_VERIFICATION_ATTEMPTS,
  VERIFICATION_CODE_TTL_MS,
  type VerificationOutcome,
  checkVerificationCode,
  generateVerificationCode,
  hashVerificationCode,
} from "./endpoint-verification";
import { MESSAGE_UNDER_LEGAL_HOLD_CODE } from "./governance/under-hold";
import { type GroupTagPorts, groupTagCandidates, resolveGroupTags } from "./group-tags/group-tags";
import { isMessageHeldNow } from "./jobs/retention-hold-sql";
import { assertMemberCategoryAllowed, excludedMemberUserIds } from "./member-category-gate";
import { createDbMentionNonMemberSearch } from "./mention-non-member-service-db";
import { publishMessageHint } from "./message-hint-events";
import { hasRedactionMark, loadApprovedRedactions } from "./message-redaction-mask";
import { createDbMessageSearchService } from "./message-search-service-db";
import { MESSAGE_ROW_COLUMNS, hydrateMessages } from "./messaging-message-hydration";
import {
  type MessageBodyCipher,
  activeMemberIds,
  blankMessageError,
  channelOr404,
  createMessageBodyCipher,
  insertEncryptedMessage,
  markMessagesRead,
  withValidMessageContent,
} from "./messaging-write-core";
import { type Part2ChannelGate, createSeamPart2ChannelGate } from "./part2-channel-gate";
import { createDbReactionPinService } from "./reaction-pin-service-db";
import { decodeStoredBody, sameMentionToken, storedBodyFor } from "./rich-body-codec";
import { countVerifiedRnCoverageEpisodes, projectRnCoverageEpisode } from "./rn-coverage-attention";
import { assertSbarWritable } from "./sbar/sbar-write-check";

const CH = schema.channels;
const CM = schema.channelMembers;
const MSG = schema.messages;
const MR = schema.messageReceipts;
const MER = schema.messageEntityReferences;
const GTR = schema.messageGroupTagRecipients;
const MREV = schema.messageRevisions;
const MPIN = schema.messagePins;

// ADR-0055 item 3: the author may edit for this long after the message was created (server clock). Tenant shortening
// arrives with per-tenant messaging settings; the platform maximum is this value.
const EDIT_WINDOW_MS = 5 * 60 * 1000;
const UNP = schema.userNotificationPreferences;
const DE = schema.deliveryEndpoints;
const AR = schema.alertRules;
const AL = schema.alerts;
const ND = schema.notificationDeliveries;
const ARCP = schema.alertReceipts;
const MEMBERSHIP = schema.memberships;
const USER = schema.users;
const MEMBERSHIP_ROLE = schema.membershipRoles;
const ROLE = schema.roles;

export interface MessagingOutboxPort {
  publish(
    tx: unknown,
    emission: {
      readonly eventName: string;
      readonly payload: Record<string, unknown>;
      readonly organizationId: string;
      readonly aggregateKind: string;
      readonly aggregateId: string;
      /** ADR-0082: the caller may choose the outbox event id so it can store it (the port returns void). */
      readonly eventId?: string;
    },
  ): Promise<void>;
}

function validateReferenceRanges(body: string, references: readonly MessageReferenceInput[]): void {
  if (references.length > 25) {
    throw new ChartWardenError("INVALID_MESSAGE_REFERENCES", "too many message references", 422);
  }
  const ordered = [...references].sort((a, b) => a.start - b.start || a.end - b.end);
  let previousEnd = -1;
  for (const reference of ordered) {
    if (
      !Number.isInteger(reference.start) ||
      !Number.isInteger(reference.end) ||
      reference.start < 0 ||
      reference.end <= reference.start ||
      reference.end > body.length ||
      reference.start < previousEnd
    ) {
      throw new ChartWardenError(
        "INVALID_MESSAGE_REFERENCES",
        "message reference ranges are invalid or overlap",
        422,
      );
    }
    previousEnd = reference.end;
  }
}

/** The consent (M39) or care-team seam could not answer: an outage, not a verdict about the user. */
export class VisibilitySeamUnavailableError extends Error {
  constructor() {
    super("channel visibility seam unavailable");
    this.name = "VisibilitySeamUnavailableError";
  }
}

/**
 * The kinds whose subject is a patient and whose visibility is therefore the CURRENT care-team roster plus the Part 2 gate (never a stale membership
 * row). ADR-0099: a `family` conversation has no member rows at all; its visibility IS this predicate, nothing else.
 */
function isPatientSubjectKind(kind: ChannelKind): boolean {
  return kind === "care_team" || kind === "family";
}

interface EffectiveChannelAccessCandidate {
  readonly kind: ChannelKind;
  readonly subjectId: string | null;
  readonly memberSource: ChannelMemberSource | null;
}

/**
 * Evaluate the part of channel visibility that cannot safely be inferred from persisted M36
 * membership alone. Automatic care-team membership mirrors M5 and can lag its source of truth, so
 * it is revalidated through the opaque CareTeamProvider seam on every effective-access decision.
 * Manual membership is an explicit audited override and remains authoritative by domain rule.
 */
export async function effectivelyVisibleChannels<T extends EffectiveChannelAccessCandidate>(
  orgId: string,
  userId: string,
  candidates: readonly T[],
  part2Gate: Part2ChannelGate,
  warn?: (message: string, context: Record<string, string>) => void,
  /** A consent/clinical seam could not answer (threw): the result is a denial, but not a verdict about the user. */
  onSeamUnavailable?: () => void,
): Promise<T[]> {
  const careTeamPatientIds = [
    ...new Set(
      candidates.flatMap((candidate) =>
        isPatientSubjectKind(candidate.kind) && candidate.subjectId ? [candidate.subjectId] : [],
      ),
    ),
  ];
  const automaticPatientIds = new Set(
    candidates.flatMap((candidate) =>
      isPatientSubjectKind(candidate.kind) &&
      candidate.memberSource === "auto" &&
      candidate.subjectId
        ? [candidate.subjectId]
        : [],
    ),
  );
  const currentCareTeamPatients = new Set<string>();
  const part2AllowedPatients = new Set<string>();

  // A sidebar is bounded by the user's memberships, but do not turn a large caseload into an
  // unbounded burst of seam/database reads. The seam deliberately runs outside M36 transactions.
  let nextPatient = 0;
  const workers = Array.from({ length: Math.min(8, careTeamPatientIds.length) }, async () => {
    while (nextPatient < careTeamPatientIds.length) {
      const patientId = careTeamPatientIds[nextPatient++];
      if (!patientId) continue;
      try {
        const allowed = await part2Gate.allowedUserIds({
          organizationId: orgId,
          patientId,
          userIds: [userId],
          onUnavailable: onSeamUnavailable,
        });
        if (allowed.has(userId)) part2AllowedPatients.add(patientId);
        // A denied user is out whatever the roster says: skip the call, so a roster outage cannot turn a definitive
        // Part 2 denial into a retryable "unavailable".
        if (allowed.has(userId) && automaticPatientIds.has(patientId)) {
          const roster = await getSeam("CareTeamProvider").careTeamMembers({
            organizationId: orgId,
            patientId,
          });
          if (roster.includes(userId)) currentCareTeamPatients.add(patientId);
        }
      } catch (error) {
        onSeamUnavailable?.();
        // An unavailable clinical/consent seam is an authorization denial, never a stale grant.
        // Logged (ids only) so an outage is distinguishable from a genuine "not a member" 404.
        warn?.("messaging visibility seam failed; denying access", {
          organizationId: orgId,
          patientId,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  });
  await Promise.all(workers);

  return candidates.filter((candidate) => {
    if (candidate.kind === "announcement") return true;
    if (!candidate.memberSource) return false;
    if (!isPatientSubjectKind(candidate.kind)) return true;
    if (!candidate.subjectId || !part2AllowedPatients.has(candidate.subjectId)) return false;
    if (candidate.memberSource !== "auto") return true;
    return currentCareTeamPatients.has(candidate.subjectId);
  });
}

/**
 * The visibility decision for one candidate. A denial is `false`. With `throwOnSeamUnavailable` (a retrying caller: the
 * scheduled-send sweep) an outage that left no definitive verdict THROWS instead, so the caller retries; a non-member
 * is denied whatever the seam says, so only a live member's outage is worth a retry. Never loosens fail-closed.
 */
export async function channelVisibilityVerdict(
  orgId: string,
  userId: string,
  candidate: EffectiveChannelAccessCandidate,
  part2Gate: Part2ChannelGate,
  warn: ((message: string, context: Record<string, string>) => void) | undefined,
  mode: { readonly throwOnSeamUnavailable: boolean },
): Promise<boolean> {
  let seamUnavailable = false;
  const visible =
    (
      await effectivelyVisibleChannels(orgId, userId, [candidate], part2Gate, warn, () => {
        seamUnavailable = true;
      })
    ).length === 1;
  if (!visible && seamUnavailable && candidate.memberSource && mode.throwOnSeamUnavailable) {
    throw new VisibilitySeamUnavailableError();
  }
  return visible;
}

async function careTeamTitlesForAuthorizedChannels(
  orgId: string,
  channels: readonly EffectiveChannelAccessCandidate[],
): Promise<ReadonlyMap<string, string>> {
  const patientIds = [
    ...new Set(
      channels.flatMap((channel) =>
        channel.kind === "care_team" && channel.subjectId ? [channel.subjectId] : [],
      ),
    ),
  ];
  const titles = new Map<string, string>();
  let nextPatient = 0;
  const workers = Array.from({ length: Math.min(8, patientIds.length) }, async () => {
    while (nextPatient < patientIds.length) {
      const patientId = patientIds[nextPatient++];
      if (!patientId) continue;
      try {
        const patient = await getSeam("PatientReader").findById({
          organizationId: orgId,
          id: patientId,
        });
        if (!patient || patient.organizationId !== orgId) continue;
        const displayName = `${patient.firstName} ${patient.lastName}`.trim();
        if (displayName) titles.set(patientId, `${displayName} · Care Team`);
      } catch {
        // Patient identity is PHI: an unavailable ownership seam degrades to the generic,
        // already-authorized title instead of exposing stale or guessed metadata.
      }
    }
  });
  await Promise.all(workers);
  return titles;
}

function dmParticipantKey(userId: string, peerUserId: string): string {
  return [userId, peerUserId].sort().join(":");
}

/**
 * Re-check, inside the write transaction, that the actor is still an active user with a live
 * membership (announcement channels are org-wide). `assertMessageChannelAccess` runs before the
 * transaction opens, so this narrows the window for a removal landing in between to the gap between
 * this read and the write (plain READ COMMITTED reads, no row lock), rather than closing it.
 * The Part 2 consent seam cannot run inside a transaction and is only checked up front.
 */
async function assertLiveMembershipInTx(
  tx: Parameters<typeof channelOr404>[0],
  orgId: string,
  userId: string,
  messageId: string,
): Promise<void> {
  const [row] = await tx
    .select({ channelId: MSG.channelId, kind: CH.channelKind })
    .from(MSG)
    .innerJoin(CH, eq(CH.id, MSG.channelId))
    .where(and(eq(MSG.organizationId, orgId), eq(MSG.id, messageId)))
    .limit(1);
  let live = !!row && (await isActiveMessagingUser(tx, orgId, userId));
  if (live && row!.kind !== "announcement") {
    const [member] = await tx
      .select({ userId: CM.userId })
      .from(CM)
      .where(
        and(
          eq(CM.organizationId, orgId),
          eq(CM.channelId, row!.channelId),
          eq(CM.userId, userId),
          isNull(CM.removedAt),
        ),
      )
      .limit(1);
    live = !!member;
  }
  if (!live) throw new NotFoundError("message", messageId);
}

export async function isActiveMessagingUser(
  tx: Parameters<typeof channelOr404>[0],
  orgId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: MEMBERSHIP.id })
    .from(MEMBERSHIP)
    .innerJoin(USER, eq(USER.id, MEMBERSHIP.userId))
    .where(
      and(
        eq(MEMBERSHIP.organizationId, orgId),
        eq(MEMBERSHIP.userId, userId),
        eq(MEMBERSHIP.status, "active"),
        eq(USER.status, "active"),
      ),
    )
    .limit(1);
  return !!rows[0];
}

async function assertActiveMessagingUser(
  tx: Parameters<typeof channelOr404>[0],
  orgId: string,
  userId: string,
): Promise<void> {
  if (!(await isActiveMessagingUser(tx, orgId, userId))) {
    // One indistinguishable response for absent, suspended, revoked, deactivated, and foreign users.
    throw new NotFoundError("eligible staff member", userId);
  }
}

/**
 * DM-open peer check. An excluded-category peer (patient_family / external_auditor / platform_staff) must be
 * indistinguishable from an absent one, or openDm becomes a role-category oracle for any workforce user. Both
 * lookups always run (no short-circuit) and the refusal is the same NotFoundError as `assertActiveMessagingUser`.
 * The distinct 422 stays only on addMember (the caller there is a member manager).
 */
async function assertDmPeerEligible(
  tx: Parameters<typeof channelOr404>[0],
  orgId: string,
  peerUserId: string,
): Promise<void> {
  const active = await isActiveMessagingUser(tx, orgId, peerUserId);
  const excluded = await excludedMemberUserIds(tx, orgId, [peerUserId]);
  if (!active || excluded.size > 0) throw new NotFoundError("eligible staff member", peerUserId);
}

// ── value-level mirrors of the §3.2 enum unions (for routing-map / resolver validation) ──────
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

/** The table default mirror — returned for a SELF preferences read with no persisted row yet. */
const DEFAULT_QUIET_HOURS: QuietHoursConfig = {
  tz: "America/Los_Angeles",
  ranges: [],
  severityOverride: "critical",
};

/**
 * ADR-0105: a native install re-registering. If this (user, provider, install) already has a row, move it to the new token in place
 * (rotation) and drop any other row of the user that already holds that token (a legacy registration made before install ids), so the
 * phone has exactly one endpoint. Returns null when the install is new, so the caller inserts.
 */
async function rotateInstallToken(
  tx: Parameters<typeof channelOr404>[0],
  userId: string,
  input: DeliveryEndpointInput,
): Promise<DeliveryEndpointView | null> {
  // Serialise concurrent registrations of the same install (app double-fire, refresh racing a foreground re-register): without this both
  // see "no row" and both INSERT, and the loser hits delivery_endpoint_install_unique (23505 -> 500 whose logged error embeds the token).
  // Transaction-scoped, so it is released at commit and the loser then finds the winner's row and rotates it.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`delivery_endpoint_install:${userId}:${input.provider}:${input.installId}`}, 0))`,
  );
  const existing = (await tx
    .select({ id: DE.id, endpointValue: DE.endpointValue })
    .from(DE)
    .where(
      and(
        eq(DE.userId, userId),
        eq(DE.provider, input.provider!),
        eq(DE.installId, input.installId!),
      ),
    )
    .limit(1)) as Array<{ id: string; endpointValue: string }>;
  const row = existing[0];
  if (!row) return null;
  const rotated = row.endpointValue !== input.target;
  if (rotated)
    await tx
      .delete(DE)
      .where(
        and(
          eq(DE.userId, userId),
          eq(DE.channel, input.channel),
          eq(DE.endpointValue, input.target),
          sql`${DE.id} <> ${row.id}`,
        ),
      );
  await tx
    .update(DE)
    .set({
      endpointValue: input.target,
      verificationStatus: "verified",
      verifiedAt: new Date(),
      sessionId: input.sessionId ?? null,
      consecutiveFailures: 0,
      lastFailureCode: null,
      environment: input.environment ?? null,
      appVersion: input.appVersion ?? null,
      appBuild: input.appBuild ?? null,
      ...(rotated ? { rotatedAt: new Date() } : {}),
    })
    .where(eq(DE.id, row.id));
  return { endpointId: row.id, channel: input.channel, verificationStatus: "verified" };
}

function iso(d: Date | null | undefined): string | null {
  return d == null ? null : d.toISOString();
}

/** Aggregate per-recipient × channel delivery rows into the inbox item's single status (§4.2). */
function aggregateDeliveryStatus(statuses: readonly string[]): AlertInboxItem["deliveryStatus"] {
  if (statuses.length === 0) return "pending";
  const reached = (s: string): boolean => s === "delivered" || s === "sent" || s === "forwarded";
  const delivered = statuses.filter(reached).length;
  const failed = statuses.filter((s) => s === "failed").length;
  if (delivered === statuses.length) return "delivered";
  if (failed === statuses.length) return "failed";
  if (delivered > 0) return "partial";
  return "pending";
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface RnCoverageGroupRow {
  readonly episodeId: string;
  readonly firstAt: string | Date;
  readonly lastAt: string | Date;
  readonly sortMicros?: string;
  readonly occurrenceCount: number;
  readonly unreadOccurrenceCount: number;
  readonly severity: AlertSeverity;
  readonly latestPayload: Record<string, unknown>;
  readonly category: AlertCategory;
  readonly deliveryStatus: AttentionInboxItem["deliveryStatus"];
}

type RnCoverageEpisodeProjection = IpuRnCoverageAttentionEpisode;

interface RnCoverageEpisodeReference {
  readonly episodeId: string;
  readonly unitId: string;
}

function rnCoverageEpisodeReference(payload: unknown): RnCoverageEpisodeReference | null {
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const episodeId = record?.episodeId;
  const unitId = record?.unitId;
  return typeof episodeId === "string" &&
    UUID_PATTERN.test(episodeId) &&
    typeof unitId === "string" &&
    UUID_PATTERN.test(unitId)
    ? { episodeId, unitId }
    : null;
}

/** Resolve only episode ids that the current recipient already sees through M36 delivery rows. */
async function rnCoverageEpisodesForRecipient(
  organizationId: string,
  refs: readonly RnCoverageEpisodeReference[],
): Promise<{
  readonly available: boolean;
  readonly episodes: ReadonlyMap<string, RnCoverageEpisodeProjection>;
}> {
  const unique = new Map<string, string>();
  for (const ref of refs) {
    const existingUnit = unique.get(ref.episodeId);
    if (existingUnit && existingUnit !== ref.unitId)
      return { available: false, episodes: new Map() };
    unique.set(ref.episodeId, ref.unitId);
  }
  if (unique.size === 0) return { available: true, episodes: new Map() };
  // Bound the work per request. A larger history is reported as unavailable rather than silently
  // returning an incomplete active-condition count.
  if (unique.size > 10_000) return { available: false, episodes: new Map() };
  try {
    const reader = getSeam("IpuRnCoverageAttentionReader");
    const refsList = [...unique].map(([episodeId, unitId]) => ({ episodeId, unitId }));
    const episodes = new Map<string, RnCoverageEpisodeProjection>();
    for (let start = 0; start < refsList.length; start += 500) {
      const rows = await reader.coverageEpisodesForAttention(
        organizationId,
        refsList.slice(start, start + 500),
      );
      for (const row of rows) {
        if (unique.get(row.episodeId) !== row.unitId)
          return { available: false, episodes: new Map() };
        episodes.set(row.episodeId, row);
      }
    }
    if (episodes.size !== unique.size) return { available: false, episodes: new Map() };
    return { available: true, episodes };
  } catch {
    return { available: false, episodes: new Map() };
  }
}

function rnEpisodeIdFromAttentionId(attentionId: string): string | null {
  return UUID_PATTERN.test(attentionId) ? attentionId : null;
}

function rnCoverageGroupItem(
  row: RnCoverageGroupRow,
  source: RnCoverageEpisodeProjection | undefined,
): AttentionInboxItem {
  const firstAt = String(row.firstAt);
  const lastAt = String(row.lastAt);
  const projection = projectRnCoverageEpisode(source);
  const sourceState = projection.state;
  return {
    // The episode UUID is M37-generated, random, PHI-free, and is itself a stable opaque item id.
    // Keeping it a UUID also lets the normal audit-read path record the resource id safely.
    id: row.episodeId,
    kind: "alert",
    presentationKind: "group",
    eventType: "m37.shift.rn_uncovered",
    qualification: "qualified",
    semantics: ["persistent_condition"],
    summary: projection.summary,
    deepLink: projectAlertInboxPresentation(row.latestPayload, row.category).deepLink ?? "/ipu",
    severity: row.severity,
    priority: { kind: "fixed", value: "critical" },
    firstOccurredAt: firstAt,
    lastOccurredAt: lastAt,
    occurrenceCount: Number(row.occurrenceCount),
    unreadOccurrenceCount: Number(row.unreadOccurrenceCount),
    isUnread: Number(row.unreadOccurrenceCount) > 0,
    // The watchdog interval is not an approved current-state freshness threshold.
    lifecycle: { state: sourceState, owner: "m37" },
    rnCoverage: projection.details,
    acknowledgment: "unknown",
    actionOwnership: { kind: "none" },
    safety: { protectedWorkflow: false, groupingAllowed: true },
    technicalEventId: null,
    category: row.category,
    deliveryStatus: row.deliveryStatus,
    createdAt: lastAt,
  };
}

/** Keep inbox previews compact and text-only. The plaintext exists only in the authorized response
 * path and is never written to logs, caches, or denormalized storage. */
function messagePreview(body: string): string {
  const compact = body.replace(/\s+/g, " ").trim();
  return compact.length > 140 ? `${compact.slice(0, 137)}…` : compact;
}

function toRuleView(r: typeof AR.$inferSelect): AlertRuleView {
  return {
    ruleId: r.id,
    organizationId: r.organizationId,
    eventType: r.eventType,
    category: r.category as AlertCategory,
    severityFloor: r.severityFloor as AlertSeverity,
    recipientResolver: r.recipientResolver as AlertRecipientResolver,
    systemLocked: r.systemLocked,
    enabled: r.enabled,
  };
}

/**
 * Build the production {@link MessagingRouteService}. Both the READ and WRITE surfaces are live
 * Drizzle (org-scoped inside `withOrgContext`); message bodies are envelope-encrypted under the
 * per-tenant DEK via the shared {@link MessageBodyCipher}. `opts.kek` is injectable for tests.
 */
/** The audit context for a member write: the real user, or "" only for the explicit system actor. */
function memberAdminContext(orgId: string, actor: MemberAdminActor) {
  return { organizationId: orgId, userId: actor.kind === "user" ? actor.userId : "" };
}

async function memberAdminChannel(
  tx: Parameters<typeof channelOr404>[0],
  orgId: string,
  channelId: string,
): Promise<{ kind: string; subjectId: string | null } | null> {
  const rows = (await tx
    .select({ kind: CH.channelKind, subjectId: CH.subjectId })
    .from(CH)
    .where(and(eq(CH.organizationId, orgId), eq(CH.id, channelId)))
    .limit(1)) as Array<{ kind: string; subjectId: string | null }>;
  return rows[0] ?? null;
}

/** Service-layer enforcement of the §4.5 `location_membership` rule (NOT_FOUND → FORBIDDEN). */
async function assertMayManageMembers(
  tx: Parameters<typeof channelOr404>[0],
  orgId: string,
  channelId: string,
  actor: MemberAdminActor,
  resolveSiting: PatientLocationResolver,
): Promise<void> {
  const ch = await memberAdminChannel(tx, orgId, channelId);
  if (!ch) throw new NotFoundError("channel", channelId);
  if (ch.kind === "dm") {
    throw new ForbiddenError("direct-message membership cannot be changed");
  }
  if (
    !(await mayManageChannelMembersResolved(actor, ch, (patientId) =>
      resolveSiting(orgId, patientId),
    ))
  ) {
    throw new ForbiddenError("not permitted to manage members of this channel");
  }
}

async function ensureDmMember(
  tx: Parameters<typeof channelOr404>[0],
  orgId: string,
  channelId: string,
  userId: string,
  role: "owner" | "member",
): Promise<void> {
  const rows = await tx
    .select({ id: CM.id, removedAt: CM.removedAt })
    .from(CM)
    .where(and(eq(CM.organizationId, orgId), eq(CM.channelId, channelId), eq(CM.userId, userId)))
    .orderBy(desc(CM.joinedAt));
  if (rows.some((row) => row.removedAt === null)) return;
  await assertMemberCategoryAllowed(tx, orgId, userId);
  const reusable = rows[0];
  if (reusable) {
    await tx
      .update(CM)
      .set({ removedAt: null, role, source: "manual", joinedAt: new Date() })
      .where(and(eq(CM.organizationId, orgId), eq(CM.id, reusable.id)));
    return;
  }
  await tx
    .insert(CM)
    .values({ organizationId: orgId, channelId, userId, role, source: "manual" })
    .onConflictDoNothing();
}

/** Default siting resolver: M6's siting seam via `getSeam` (an unbound deny-stub throws ⇒ deny). */
const seamPatientLocationIds: PatientLocationResolver = (organizationId, patientId) =>
  getSeam("PatientSitingReader").getPatientLocationIds({ organizationId, patientId });

/** Map a failed OTP outcome to its HTTP error (the in-memory service uses the same `INVALID_TOKEN`). */
function verificationFailure(outcome: Exclude<VerificationOutcome, "ok">): ChartWardenError {
  switch (outcome) {
    case "locked":
      return new ChartWardenError(
        "VERIFICATION_LOCKED",
        `too many wrong codes (max ${MAX_VERIFICATION_ATTEMPTS}); re-register the endpoint for a new code`,
        429,
      );
    case "expired":
      return new ChartWardenError(
        "VERIFICATION_EXPIRED",
        "verification code expired; re-register the endpoint for a new code",
        422,
      );
    case "not_issued":
      return new ChartWardenError(
        "VERIFICATION_NOT_ISSUED",
        "no verification code was issued for this endpoint; re-register it",
        422,
      );
    case "mismatch":
      return new ChartWardenError("INVALID_TOKEN", "verification token does not match", 422);
  }
}

export function createDbMessagingRouteService(
  db: DbClient,
  opts: {
    kek?: Buffer;
    cipher?: MessageBodyCipher;
    resolvePatientLocationIds?: PatientLocationResolver;
    /** Injectable seam adapters keep the authorization path deterministic in slice tests. */
    resolvePatientId?: (organizationId: string, patientId: string) => Promise<string | null>;
    careTeamMembers?: (organizationId: string, patientId: string) => Promise<readonly string[]>;
    syncCareTeamChannel?: (
      organizationId: string,
      patientId: string,
    ) => Promise<{ channelId: string; membershipChanged: boolean }>;
    /**
     * GAP-166 — delivers the freshly issued sms/email verification code to the endpoint itself. There is no
     * out-of-band dispatcher yet, so by default NOTHING is sent and the endpoint simply stays `pending`
     * (fail closed: an unverified endpoint is never a delivery target). A throw rolls the registration back.
     */
    /** GAP-065 — the M39 Part 2 consent gate on care_team visibility (default: seam-backed, fail-closed). */
    part2Gate?: Part2ChannelGate;
    /**
     * `canViewChannel` THROWS {@link VisibilitySeamUnavailableError} when the consent/clinical seam could not answer,
     * instead of returning false. Only for a retrying caller (the scheduled-send dispatcher); default false.
     */
    throwOnSeamUnavailable?: boolean;
    /** ADR-0087 (PROPOSED): the M1 flag reader for `messaging.break_glass`. Omitted => a break-glass grant is never honoured. */
    breakGlass?: {
      flags?: BreakGlassFlagReader | undefined;
      /** Whether the user still holds messaging.break_glass.invoke (checked at every read under a grant). Absent => grants are not honoured. */
      holdsInvoke?: ((orgId: string, userId: string) => Promise<boolean>) | undefined;
    };
    /** ADR-0108 (PROPOSED): group tags (`@role`, `@care-team`, `@on-call`). Omitted => the group kinds are refused (422) and never offered. */
    groupTags?: GroupTagPorts;
    /** Operational warning sink (ids only); default: silent. */
    warn?: (message: string, context: Record<string, string>) => void;
    outbox?: MessagingOutboxPort;
    sendEndpointVerificationCode?: (input: {
      channel: DeliveryEndpointChannel;
      target: string;
      code: string;
      /** The caller the code is sent for: the composition root scopes the send limits to it. */
      organizationId: string;
      userId: string;
    }) => Promise<void>;
  } = {},
): MessagingRouteService {
  const resolveSiting = opts.resolvePatientLocationIds ?? seamPatientLocationIds;
  const part2Gate = opts.part2Gate ?? createSeamPart2ChannelGate(db);
  // ADR-0087: the READ-only grant check. Asked only by the read routes' predicate; every write keeps `canViewChannelFor` (membership).
  const breakGlassRead = createBreakGlassReadAccess({
    db,
    part2Gate,
    flags: opts.breakGlass?.flags,
    holdsInvoke: opts.breakGlass?.holdsInvoke,
    isActiveUser: (tx, orgId, userId) => isActiveMessagingUser(tx, orgId, userId),
    warn: opts.warn,
  });
  const cipher = opts.cipher ?? createMessageBodyCipher({ kek: opts.kek });
  async function patientMentionLabel(
    orgId: string,
    userId: string,
    patientId: string,
  ): Promise<string | null> {
    try {
      const grants = await resolveActorPermissions({ organizationId: orgId, userId });
      if (!grants.has("patient.read")) return null;
      const roles = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const rows = await tx
          .select({ role: ROLE.key })
          .from(MEMBERSHIP)
          .innerJoin(
            MEMBERSHIP_ROLE,
            and(
              eq(MEMBERSHIP_ROLE.membershipId, MEMBERSHIP.id),
              eq(MEMBERSHIP_ROLE.organizationId, orgId),
            ),
          )
          .innerJoin(ROLE, and(eq(ROLE.id, MEMBERSHIP_ROLE.roleId), eq(ROLE.enabled, true)))
          .where(
            and(
              eq(MEMBERSHIP.organizationId, orgId),
              eq(MEMBERSHIP.userId, userId),
              eq(MEMBERSHIP.status, "active"),
              or(isNull(MEMBERSHIP_ROLE.expiresAt), sql`${MEMBERSHIP_ROLE.expiresAt} > now()`),
            ),
          );
        return rows.map((row) => row.role);
      });
      const inScope =
        hasOrgWideScope(roles) ||
        (await getSeam("CaseloadProvider").isInCaseload({
          organizationId: orgId,
          userId,
          patientId,
        }));
      if (!inScope) return null;
      if (
        !(
          await part2Gate.allowedUserIds({ organizationId: orgId, patientId, userIds: [userId] })
        ).has(userId)
      )
        return null;
      const patient = await getSeam("PatientReader").findById({
        organizationId: orgId,
        id: patientId,
      });
      return patient ? `${patient.firstName} ${patient.lastName}`.trim() || "Patient" : null;
    } catch {
      return null;
    }
  }
  const hydrationContext = (
    orgId: string,
    viewerUserId: string,
    channelKind: string,
    showLegalHold = false,
  ) => ({
    orgId,
    viewerUserId,
    channelKind,
    cipher,
    patientMentionLabel: (patientId: string) => patientMentionLabel(orgId, viewerUserId, patientId),
    warn: opts.warn,
    showLegalHold,
  });
  const resolvePatientId =
    opts.resolvePatientId ??
    (async (organizationId: string, patientId: string) =>
      (await getSeam("PatientReader").findById({ organizationId, id: patientId }))?.id ?? null);
  const careTeamMembers =
    opts.careTeamMembers ??
    ((organizationId: string, patientId: string) =>
      getSeam("CareTeamProvider").careTeamMembers({ organizationId, patientId }));
  const syncCareTeamChannel =
    opts.syncCareTeamChannel ??
    ((organizationId: string, patientId: string) =>
      (getSeam("MessagingProvider") as MessagingProvider).syncCareTeamChannel(
        organizationId,
        patientId,
      ));

  async function mentionCandidates(
    orgId: string,
    userId: string,
    channelId: string,
    query: string,
    withGroups = false,
  ) {
    const channel = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
      await assertActiveMessagingUser(tx, orgId, userId);
      const [row] = await tx
        .select({ kind: CH.channelKind, subjectId: CH.subjectId })
        .from(CH)
        .where(and(eq(CH.organizationId, orgId), eq(CH.id, channelId)))
        .limit(1);
      return row ?? null;
    });
    if (
      !channel ||
      !(await (async () => {
        const candidate = await withOrgContext(
          db,
          { organizationId: orgId, userId },
          async (tx) => {
            const [member] = await tx
              .select({ source: CM.source })
              .from(CM)
              .where(
                and(
                  eq(CM.organizationId, orgId),
                  eq(CM.channelId, channelId),
                  eq(CM.userId, userId),
                  isNull(CM.removedAt),
                ),
              )
              .limit(1);
            return {
              kind: channel.kind as ChannelKind,
              subjectId: channel.subjectId,
              memberSource: (member?.source as ChannelMemberSource | undefined) ?? null,
            };
          },
        );
        return (
          (await effectivelyVisibleChannels(orgId, userId, [candidate], part2Gate, opts.warn))
            .length === 1
        );
      })())
    ) {
      throw new NotFoundError("channel", channelId);
    }

    const needle = query.trim().toLowerCase().slice(0, 100);
    const staffRows = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) =>
      tx
        .select({
          entityId: CM.userId,
          displayName: USER.name,
          source: CM.source,
        })
        .from(CM)
        .innerJoin(USER, and(eq(USER.id, CM.userId), eq(USER.status, "active")))
        .innerJoin(
          MEMBERSHIP,
          and(
            eq(MEMBERSHIP.organizationId, CM.organizationId),
            eq(MEMBERSHIP.userId, CM.userId),
            eq(MEMBERSHIP.status, "active"),
          ),
        )
        .where(and(eq(CM.organizationId, orgId), eq(CM.channelId, channelId), isNull(CM.removedAt)))
        .limit(50),
    );
    const staff = [];
    for (const row of staffRows) {
      const visible = await effectivelyVisibleChannels(
        orgId,
        row.entityId,
        [
          {
            kind: channel.kind as ChannelKind,
            subjectId: channel.subjectId,
            memberSource: row.source as ChannelMemberSource,
          },
        ],
        part2Gate,
        opts.warn,
      );
      const displayName = row.displayName?.trim() ?? "";
      if (
        visible.length === 1 &&
        displayName &&
        (!needle || displayName.toLowerCase().includes(needle))
      ) {
        staff.push({
          kind: "staff" as const,
          entityId: row.entityId,
          displayName,
          detail: "Staff member",
        });
      }
      if (needle && staff.length >= 20) break;
    }

    // ADR-0108: group tags are offered by the picker only (the send path validates them itself).
    const groups = withGroups
      ? await withOrgContext(db, { organizationId: orgId, userId }, (tx) =>
          groupTagCandidates(
            tx,
            opts.groupTags,
            { orgId, channel: { id: channelId, kind: channel.kind, subjectId: channel.subjectId } },
            needle,
          ),
        )
      : [];
    const patients = [];
    if (channel.kind === "care_team" && channel.subjectId) {
      try {
        const authorizedLabel = await patientMentionLabel(orgId, userId, channel.subjectId);
        if (!authorizedLabel) return [...groups, ...staff];
        const patient = await getSeam("PatientReader").findById({
          organizationId: orgId,
          id: channel.subjectId,
        });
        if (patient) {
          const displayName = `${patient.firstName} ${patient.lastName}`.trim();
          if (
            !needle ||
            displayName.toLowerCase().includes(needle) ||
            patient.mrn.toLowerCase().includes(needle)
          ) {
            patients.push({
              kind: "patient" as const,
              entityId: patient.id,
              displayName,
              detail: formatMrn(patient.mrn),
            });
          }
        }
      } catch {
        // M5 identity is an authorization dependency: fail closed for patient candidates.
      }
    }
    return [...groups, ...staff, ...patients];
  }
  async function canViewChannelFor(
    orgId: string,
    userId: string,
    channelId: string,
  ): Promise<boolean> {
    const candidate = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
      if (!(await isActiveMessagingUser(tx, orgId, userId))) return null;
      const c = await tx
        .select({ kind: CH.channelKind, subjectId: CH.subjectId })
        .from(CH)
        .where(and(eq(CH.organizationId, orgId), eq(CH.id, channelId)))
        .limit(1);
      if (!c[0]) return null; // unknown / cross-org → no existence oracle
      // §4.5: announcement is org-wide; the bereavement provider-seam refinement (M16) is a later
      // cross-module integration — until then the channel-member check is the visibility rule.
      if (c[0].kind === "announcement") {
        return {
          kind: c[0].kind as ChannelKind,
          subjectId: c[0].subjectId,
          memberSource: null,
        };
      }
      // ADR-0099: a family conversation has no member rows; the roster + Part 2 check in `effectivelyVisibleChannels` is the whole rule.
      if (c[0].kind === "family") {
        return {
          kind: "family" as ChannelKind,
          subjectId: c[0].subjectId,
          memberSource: "auto" as ChannelMemberSource,
        };
      }
      const m = await tx
        .select({ source: CM.source })
        .from(CM)
        .where(
          and(
            eq(CM.organizationId, orgId),
            eq(CM.channelId, channelId),
            eq(CM.userId, userId),
            isNull(CM.removedAt),
          ),
        )
        .limit(1);
      return {
        kind: c[0].kind as ChannelKind,
        subjectId: c[0].subjectId,
        memberSource: (m[0]?.source as ChannelMemberSource | undefined) ?? null,
      };
    });
    if (!candidate) return false;
    return channelVisibilityVerdict(orgId, userId, candidate, part2Gate, opts.warn, {
      throwOnSeamUnavailable: opts.throwOnSeamUnavailable ?? false,
    });
  }

  /**
   * READ-only visibility (ADR-0087): `canViewChannelFor` (membership, Part 2, roster) OR a live break-glass grant. Behind the
   * `channel_visibility_read` predicate of the read routes only. Never call this for a write, an assignee or a recipient.
   */
  async function canReadChannelFor(
    orgId: string,
    userId: string,
    channelId: string,
  ): Promise<boolean> {
    if (await canViewChannelFor(orgId, userId, channelId)) return true;
    return breakGlassRead.canRead(orgId, userId, channelId);
  }

  /**
   * ADR-0087 D10: leave the trail row for a read under a live grant, in the read's OWN transaction (a row that cannot be written refuses the
   * read). A reader with no live grant who is no longer a live member is a read nobody may do (the grant ended after the route check): refuse.
   */
  async function recordGrantReadInTx(
    tx: Parameters<typeof recordBreakGlassRead>[0],
    ctx: { orgId: string; userId: string; channelId: string; channelKind: string },
    rec: Pick<BreakGlassReadRecord, "kind" | "resourceId" | "itemCount">,
  ): Promise<void> {
    if (ctx.channelKind === "announcement") return; // org-wide readable; a grant is irrelevant
    // ADR-0099: a family conversation has no member rows and no grants; the care-team predicate already admitted this reader at the route.
    if (ctx.channelKind === "family") return;
    const { recorded, liveMember } = await recordBreakGlassRead(tx, {
      orgId: ctx.orgId,
      userId: ctx.userId,
      channelId: ctx.channelId,
      ...rec,
    });
    if (!recorded && !liveMember) {
      throw new ForbiddenError("break-glass access to this conversation has ended");
    }
  }

  /**
   * Edit/delete/mark-read act on an existing message, so the actor must still be allowed into its
   * channel (active user, live membership, Part 2 gate). A miss is a 404, matching canViewChannel's
   * no-existence-oracle rule; `writable` additionally refuses archived channels with 410. Delete is not
   * `writable`: a tombstone is the only way an author can retract a mistaken PHI message after discharge.
   */
  async function assertMessageChannelAccess(
    orgId: string,
    userId: string,
    messageId: string,
    writable: boolean,
  ): Promise<void> {
    const row = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
      const rows = await tx
        .select({ channelId: MSG.channelId, isArchived: CH.isArchived })
        .from(MSG)
        .innerJoin(CH, eq(CH.id, MSG.channelId))
        .where(and(eq(MSG.organizationId, orgId), eq(MSG.id, messageId)))
        .limit(1);
      return rows[0] ?? null;
    });
    if (!row || !(await canViewChannelFor(orgId, userId, row.channelId))) {
      throw new NotFoundError("message", messageId);
    }
    if (writable && row.isArchived) {
      throw new ChartWardenError("CHANNEL_ARCHIVED", "channel is archived", 410);
    }
  }
  return {
    // WP 2.4: reactions + pins live in their own module (reaction-pin-service-db.ts).
    ...createDbReactionPinService({
      db,
      canViewChannel: canViewChannelFor,
      outbox: opts.outbox,
      hydrationContext,
    }),
    // WP 2.3: non-member mention lookup (names only) lives in its own module.
    ...createDbMentionNonMemberSearch({ db, canViewChannel: canViewChannelFor }),
    // WP 2.7a: in-conversation search lives in its own module (message-search-service-db.ts).
    ...createDbMessageSearchService({ db, canViewChannel: canViewChannelFor, hydrationContext }),
    // ── channels & messages (§4.2; reads) ─────────────────────────────────────────────────────
    async listChannels(orgId, userId): Promise<ChannelSummary[]> {
      const candidates = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        if (!(await isActiveMessagingUser(tx, orgId, userId))) return [];
        const rows = await tx
          .select({
            channelId: CH.id,
            kind: CH.channelKind,
            title: CH.title,
            subjectId: CH.subjectId,
            memberSource: CM.source,
            isArchived: CH.isArchived,
            archivesAt: CH.archivesAt,
            updatedAt: CH.updatedAt,
          })
          .from(CM)
          .innerJoin(CH, eq(CH.id, CM.channelId))
          .where(and(eq(CM.organizationId, orgId), eq(CM.userId, userId), isNull(CM.removedAt)));
        return rows.map((row) => ({
          ...row,
          kind: row.kind as ChannelKind,
          memberSource: row.memberSource as ChannelMemberSource,
        }));
      });
      const rows = await effectivelyVisibleChannels(
        orgId,
        userId,
        candidates,
        part2Gate,
        opts.warn,
      );
      if (rows.length === 0) return [];
      // Resolve minimum-necessary patient identity only after stale memberships and clinical access
      // have been rejected. Calls stay outside the M36 transaction because M5 owns this data and its
      // seam may use the same connection pool.
      const careTeamTitles = await careTeamTitlesForAuthorizedChannels(orgId, rows);

      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const channelIds = rows.map((row) => row.channelId);
        // Unread = delivered-but-unread receipts for this user, grouped by channel (the SD-028
        // partial index `(user_id, status) WHERE status='delivered'` is exactly this path). Scope the
        // aggregation to the already-authorized set so stale channels contribute no metadata at all.
        const unreadRows = await tx
          .select({
            channelId: MSG.channelId,
            count: sql<number>`count(*)::int`,
          })
          .from(MR)
          .innerJoin(MSG, eq(MSG.id, MR.messageId))
          .where(
            and(
              eq(MR.organizationId, orgId),
              eq(MR.userId, userId),
              eq(MR.status, "delivered"),
              inArray(MSG.channelId, channelIds),
            ),
          )
          .groupBy(MSG.channelId);
        const unread = new Map(unreadRows.map((r) => [r.channelId, Number(r.count)]));
        const mentionRows = await tx
          .select({ channelId: MSG.channelId, count: sql<number>`count(DISTINCT ${MSG.id})::int` })
          .from(MER)
          .innerJoin(
            MSG,
            and(eq(MSG.id, MER.messageId), eq(MSG.organizationId, MER.organizationId)),
          )
          .innerJoin(
            MR,
            and(
              eq(MR.messageId, MER.messageId),
              eq(MR.organizationId, MER.organizationId),
              eq(MR.userId, userId),
              eq(MR.status, "delivered"),
            ),
          )
          .where(
            and(
              eq(MER.organizationId, orgId),
              eq(MER.referenceKind, "staff"),
              eq(MER.entityId, userId),
              inArray(MSG.channelId, channelIds),
            ),
          )
          .groupBy(MSG.channelId);
        const mentions = new Map(mentionRows.map((row) => [row.channelId, Number(row.count)]));

        // One bounded query yields the latest row for every already-authorized channel. Decryption
        // happens only after effective visibility has removed stale clinical memberships.
        const latestRows = await tx
          .selectDistinctOn([MSG.channelId], {
            channelId: MSG.channelId,
            messageId: MSG.id,
            bodyCipher: MSG.bodyCipher,
            bodyKind: MSG.bodyKind,
            status: MSG.status,
            createdAt: MSG.createdAt,
            authorDisplayName: USER.name,
          })
          .from(MSG)
          .leftJoin(USER, eq(USER.id, MSG.authorUserId))
          .where(and(eq(MSG.organizationId, orgId), inArray(MSG.channelId, channelIds)))
          .orderBy(MSG.channelId, desc(MSG.createdAt), desc(MSG.id));
        const latest = new Map(latestRows.map((row) => [row.channelId, row]));
        // A text-less latest message (attachment-only) previews as its attachments, viewer-scoped.
        const previewTextByMessage = new Map<string, string>();
        // WP 5.6: an approved redaction hides the preview as a tombstone does.
        const redactedLatest = await loadApprovedRedactions(
          tx,
          orgId,
          latestRows.map((row) => row.messageId),
        );
        for (const row of latestRows) {
          if (row.status !== "deleted" && !redactedLatest.has(row.messageId)) {
            previewTextByMessage.set(
              row.messageId,
              // WP 2.1: a rich body previews as its plain-text projection, never as JSON or a link target.
              messagePreview(
                decodeStoredBody(
                  row.bodyKind as MessageBodyKind,
                  await cipher.open(orgId, row.bodyCipher),
                ).body,
              ),
            );
          }
        }
        const previewAttachments = await loadAttachmentViews(tx, {
          orgId,
          viewerUserId: userId,
          messageIds: [...previewTextByMessage].filter(([, text]) => !text).map(([id]) => id),
        });

        // DM labels are server-derived from the other active channel member. This is a single
        // tenant-scoped join for the entire inbox, never a client-supplied title or per-row query.
        const dmChannelIds = rows.filter((row) => row.kind === "dm").map((row) => row.channelId);
        const peerRows =
          dmChannelIds.length === 0
            ? []
            : await tx
                .select({ channelId: CM.channelId, userId: CM.userId, displayName: USER.name })
                .from(CM)
                .innerJoin(USER, eq(USER.id, CM.userId))
                .where(
                  and(
                    eq(CM.organizationId, orgId),
                    inArray(CM.channelId, dmChannelIds),
                    isNull(CM.removedAt),
                    sql`${CM.userId} <> ${userId}::uuid`,
                  ),
                );
        const peerByChannel = new Map(peerRows.map((peer) => [peer.channelId, peer]));
        const peerUserIds = [...new Set(peerRows.map((peer) => peer.userId))];
        const peerMemberships =
          peerUserIds.length === 0
            ? []
            : await tx
                .select({ membershipId: MEMBERSHIP.id, userId: MEMBERSHIP.userId })
                .from(MEMBERSHIP)
                .where(
                  and(
                    eq(MEMBERSHIP.organizationId, orgId),
                    eq(MEMBERSHIP.status, "active"),
                    inArray(MEMBERSHIP.userId, peerUserIds),
                  ),
                );
        const peerRoleRows =
          peerMemberships.length === 0
            ? []
            : await tx
                .select({ membershipId: MEMBERSHIP_ROLE.membershipId, roleName: ROLE.name })
                .from(MEMBERSHIP_ROLE)
                .innerJoin(ROLE, eq(ROLE.id, MEMBERSHIP_ROLE.roleId))
                .where(
                  and(
                    eq(MEMBERSHIP_ROLE.organizationId, orgId),
                    inArray(
                      MEMBERSHIP_ROLE.membershipId,
                      peerMemberships.map((membership) => membership.membershipId),
                    ),
                    eq(ROLE.enabled, true),
                    or(
                      isNull(MEMBERSHIP_ROLE.expiresAt),
                      sql`${MEMBERSHIP_ROLE.expiresAt} > now()`,
                    ),
                  ),
                );
        const peerUserByMembership = new Map(
          peerMemberships.map((membership) => [membership.membershipId, membership.userId]),
        );
        const rolesByUser = new Map<string, string[]>();
        for (const role of peerRoleRows) {
          const peerUserId = peerUserByMembership.get(role.membershipId);
          if (!peerUserId) continue;
          const roles = rolesByUser.get(peerUserId) ?? [];
          roles.push(role.roleName);
          rolesByUser.set(peerUserId, roles);
        }

        return rows
          .map(
            (r): ChannelSummary => ({
              channelId: r.channelId,
              kind: r.kind,
              title:
                r.kind === "dm"
                  ? peerByChannel.get(r.channelId)?.displayName?.trim() || "Direct message"
                  : r.kind === "care_team" && r.subjectId
                    ? (careTeamTitles.get(r.subjectId) ?? r.title ?? "Care Team")
                    : r.title,
              subjectId: r.subjectId,
              archivedAt: r.isArchived ? (iso(r.archivesAt) ?? iso(r.updatedAt)) : null,
              unreadCount: unread.get(r.channelId) ?? 0,
              mentionCount: mentions.get(r.channelId) ?? 0,
              participantRoles:
                r.kind === "dm"
                  ? [
                      ...(rolesByUser.get(peerByChannel.get(r.channelId)?.userId ?? "") ?? []),
                    ].sort()
                  : [],
              lastActivityAt: iso(latest.get(r.channelId)?.createdAt) ?? iso(r.updatedAt)!,
              lastMessage: (() => {
                const message = latest.get(r.channelId);
                if (!message) return null;
                return {
                  messageId: message.messageId,
                  preview:
                    message.status === "deleted"
                      ? "Message deleted"
                      : previewTextByMessage.get(message.messageId) ||
                        attachmentPreviewLabel(previewAttachments.get(message.messageId) ?? []),
                  createdAt: message.createdAt.toISOString(),
                  authorDisplayName: message.authorDisplayName?.trim() || null,
                };
              })(),
            }),
          )
          .sort(
            (a, b) =>
              b.lastActivityAt.localeCompare(a.lastActivityAt) ||
              a.channelId.localeCompare(b.channelId),
          );
      });
    },

    async getChannel(orgId, userId, channelId): Promise<ChannelDetail> {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const c = await tx
          .select({
            channelId: CH.id,
            kind: CH.channelKind,
            title: CH.title,
            subjectId: CH.subjectId,
            isArchived: CH.isArchived,
            archivesAt: CH.archivesAt,
            updatedAt: CH.updatedAt,
          })
          .from(CH)
          .where(and(eq(CH.organizationId, orgId), eq(CH.id, channelId)))
          .limit(1);
        const ch = c[0];
        if (!ch) throw new NotFoundError("channel", channelId);
        await recordGrantReadInTx(
          tx,
          { orgId, userId, channelId, channelKind: String(ch.kind) },
          { kind: "channel" },
        );
        const members = await tx
          .select({ userId: CM.userId, role: CM.role, source: CM.source })
          .from(CM)
          .where(
            and(eq(CM.organizationId, orgId), eq(CM.channelId, channelId), isNull(CM.removedAt)),
          );
        // WP 2.9: names for the member list.
        const memberNames = new Map(
          members.length === 0
            ? []
            : (
                await tx
                  .select({ id: USER.id, name: USER.name })
                  .from(USER)
                  .where(
                    inArray(
                      USER.id,
                      members.map((m) => m.userId),
                    ),
                  )
              ).map((u) => [u.id, u.name?.trim() || null] as const),
        );
        const ur = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(MR)
          .innerJoin(MSG, eq(MSG.id, MR.messageId))
          .where(
            and(
              eq(MR.organizationId, orgId),
              eq(MR.userId, userId),
              eq(MR.status, "delivered"),
              eq(MSG.channelId, channelId),
            ),
          );
        const mention = await tx
          .select({ count: sql<number>`count(DISTINCT ${MER.messageId})::int` })
          .from(MER)
          .innerJoin(
            MR,
            and(
              eq(MR.messageId, MER.messageId),
              eq(MR.organizationId, MER.organizationId),
              eq(MR.userId, userId),
              eq(MR.status, "delivered"),
            ),
          )
          .innerJoin(
            MSG,
            and(eq(MSG.id, MER.messageId), eq(MSG.organizationId, MER.organizationId)),
          )
          .where(
            and(
              eq(MER.organizationId, orgId),
              eq(MER.referenceKind, "staff"),
              eq(MER.entityId, userId),
              eq(MSG.channelId, channelId),
            ),
          );
        return {
          channelId: ch.channelId,
          kind: ch.kind as ChannelKind,
          title: ch.title,
          subjectId: ch.subjectId,
          patientId: isPatientSubjectKind(ch.kind as ChannelKind) ? ch.subjectId : null,
          archivedAt: ch.isArchived ? (iso(ch.archivesAt) ?? iso(ch.updatedAt)) : null,
          unreadCount: Number(ur[0]?.count ?? 0),
          mentionCount: Number(mention[0]?.count ?? 0),
          participantRoles: [],
          lastActivityAt: iso(ch.updatedAt)!,
          lastMessage: null,
          members: members.map((m) => ({
            userId: m.userId,
            role: m.role as ChannelMemberRole,
            source: m.source as ChannelMemberSource,
            displayName: memberNames.get(m.userId) ?? null,
          })),
        };
      });
    },

    async listMessages(orgId, input) {
      // Before any read: a cursor this org minted for another list is 422, never a timestamptz/uuid cast 500.
      const keyset = decodeKeysetCursor(orgId, input.cursor, "instant");
      return withOrgContext(db, { organizationId: orgId, userId: input.userId }, async (tx) => {
        const ch = await tx
          .select({ id: CH.id, kind: CH.channelKind, subjectId: CH.subjectId })
          .from(CH)
          .where(and(eq(CH.organizationId, orgId), eq(CH.id, input.channelId)))
          .limit(1);
        if (!ch[0]) throw new NotFoundError("channel", input.channelId);
        const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
        const where: SQL[] = [eq(MSG.organizationId, orgId), eq(MSG.channelId, input.channelId)];
        let cur = keyset && { createdAt: keyset.a, id: keyset.id };
        const backward = input.anchorMessageId ? true : input.direction === "backward";
        let includeCursor = false;
        if (input.anchorMessageId) {
          const [anchor] = await tx
            .select({ id: MSG.id, createdAtMicros: sql<string>`${MSG.createdAt}::text` })
            .from(MSG)
            .where(
              and(
                eq(MSG.organizationId, orgId),
                eq(MSG.channelId, input.channelId),
                eq(MSG.id, input.anchorMessageId),
              ),
            )
            .limit(1);
          if (!anchor) throw new NotFoundError("message", input.anchorMessageId);
          cur = { id: anchor.id, createdAt: anchor.createdAtMicros };
          includeCursor = true;
        }
        // Stable keyset over (created_at, id). Forward preserves the original contract; backward
        // starts at the newest rows and walks toward older history.
        if (cur) {
          where.push(
            backward
              ? includeCursor
                ? sql`(${MSG.createdAt}, ${MSG.id}) <= (${cur.createdAt}, ${cur.id})`
                : sql`(${MSG.createdAt}, ${MSG.id}) < (${cur.createdAt}, ${cur.id})`
              : sql`(${MSG.createdAt}, ${MSG.id}) > (${cur.createdAt}, ${cur.id})`,
          );
        }
        const rows = await tx
          .select(MESSAGE_ROW_COLUMNS)
          .from(MSG)
          .leftJoin(USER, eq(USER.id, MSG.authorUserId))
          .where(and(...where))
          .orderBy(
            backward ? desc(MSG.createdAt) : asc(MSG.createdAt),
            backward ? desc(MSG.id) : asc(MSG.id),
          )
          .limit(limit + 1);
        const hasMore = rows.length > limit;
        const pageRows = rows.slice(0, limit);
        const chronologicalRows = backward ? [...pageRows].reverse() : pageRows;
        // Entitled-reader gate: the channel_visibility ABAC predicate already authorized this read
        // at the route, so decrypt each body under the tenant DEK; a 'deleted' tombstone is empty.
        const page = await hydrateMessages(
          tx,
          hydrationContext(orgId, input.userId, ch[0].kind, input.showLegalHold === true),
          chronologicalRows,
          input.channelId,
        );
        const cursorRow = backward ? chronologicalRows[0] : chronologicalRows.at(-1);
        const nextCursor =
          hasMore && cursorRow
            ? encodeCursor(orgId, { a: cursorRow.createdAtMicros, id: cursorRow.id })
            : undefined;
        await recordGrantReadInTx(
          tx,
          {
            orgId,
            userId: input.userId,
            channelId: input.channelId,
            channelKind: String(ch[0].kind),
          },
          { kind: "messages", itemCount: page.length },
        );
        return {
          messages: page,
          nextCursor,
          patientId: isPatientSubjectKind(ch[0].kind as ChannelKind) ? ch[0].subjectId : null,
        };
      });
    },

    // WP 2.2: a message and its direct replies. Thread permissions ARE the channel's: the route has already run
    // `channel_visibility` on the channel id, and every query here is scoped to that channel, so a root that is
    // absent, in another channel or in another org is the one NOT_FOUND a random id gets.
    async listThread(orgId, input) {
      return withOrgContext(db, { organizationId: orgId, userId: input.userId }, async (tx) => {
        const ch = await tx
          .select({ id: CH.id, kind: CH.channelKind, subjectId: CH.subjectId })
          .from(CH)
          .where(and(eq(CH.organizationId, orgId), eq(CH.id, input.channelId)))
          .limit(1);
        if (!ch[0]) throw new NotFoundError("channel", input.channelId);
        const [rootRow] = await tx
          .select(MESSAGE_ROW_COLUMNS)
          .from(MSG)
          .leftJoin(USER, eq(USER.id, MSG.authorUserId))
          .where(
            and(
              eq(MSG.organizationId, orgId),
              eq(MSG.channelId, input.channelId),
              eq(MSG.id, input.messageId),
            ),
          )
          .limit(1);
        if (!rootRow) throw new NotFoundError("message", input.messageId);
        const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
        const where: SQL[] = [
          eq(MSG.organizationId, orgId),
          eq(MSG.channelId, input.channelId),
          eq(MSG.parentMessageId, input.messageId),
        ];
        const keyset = decodeKeysetCursor(orgId, input.cursor, "instant");
        const cur = keyset && { createdAt: keyset.a, id: keyset.id };
        if (cur) where.push(sql`(${MSG.createdAt}, ${MSG.id}) > (${cur.createdAt}, ${cur.id})`);
        // Oldest first: a thread reads top to bottom. Same (created_at, id) keyset as the channel list, with the
        // cursor carrying the microsecond text of created_at so rows sharing a millisecond neither repeat nor vanish.
        const replyRows = await tx
          .select(MESSAGE_ROW_COLUMNS)
          .from(MSG)
          .leftJoin(USER, eq(USER.id, MSG.authorUserId))
          .where(and(...where))
          .orderBy(asc(MSG.createdAt), asc(MSG.id))
          .limit(limit + 1);
        const hasMore = replyRows.length > limit;
        const pageRows = replyRows.slice(0, limit);
        const [root, ...replies] = await hydrateMessages(
          tx,
          hydrationContext(orgId, input.userId, ch[0].kind, input.showLegalHold === true),
          [rootRow, ...pageRows],
          input.channelId,
        );
        const last = pageRows.at(-1);
        await recordGrantReadInTx(
          tx,
          {
            orgId,
            userId: input.userId,
            channelId: input.channelId,
            channelKind: String(ch[0].kind),
          },
          { kind: "thread", resourceId: input.messageId, itemCount: replies.length + 1 },
        );
        return {
          root: root!,
          replies,
          nextCursor:
            hasMore && last
              ? encodeCursor(orgId, { a: last.createdAtMicros, id: last.id })
              : undefined,
          patientId: isPatientSubjectKind(ch[0].kind as ChannelKind) ? ch[0].subjectId : null,
        };
      });
    },

    canViewChannel: canViewChannelFor,
    canReadChannel: canReadChannelFor,

    // --- post a message: archive gate (410) → DEK-encrypt + insert + receipt fan-out (§3.4) -----
    async sendMessage(orgId, rawInput) {
      // WP 1.5: a message is valid with text OR an attachment. A blank body is stored as the empty string, sealed
      // like any other body, so edit/revision/idempotency/integrity treat it uniformly.
      const input = withValidMessageContent(rawInput);
      const clinicalLinks = assertLinksMatchBody(input.richBody, input.clinicalLinks);
      const references = input.references ?? [];
      validateReferenceRanges(input.body, references);
      const candidates = references.some((reference) => !isGroupTagKind(reference.kind))
        ? await mentionCandidates(orgId, input.authorUserId, input.channelId, "")
        : [];
      const candidateByKey = new Map(
        candidates.map((candidate) => [`${candidate.kind}:${candidate.entityId}`, candidate]),
      );
      for (const reference of references) {
        if (isGroupTagKind(reference.kind)) continue; // ADR-0108: resolved and validated inside the send transaction
        if (reference.kind === "patient") {
          if (
            input.body.slice(reference.start, reference.end) !== "@Patient" ||
            !(await patientMentionLabel(orgId, input.authorUserId, reference.entityId))
          ) {
            throw new ChartWardenError(
              "INVALID_MESSAGE_REFERENCES",
              "patient reference is not authorized",
              422,
            );
          }
          continue;
        }
        const candidate = candidateByKey.get(`${reference.kind}:${reference.entityId}`);
        if (
          !candidate ||
          !sameMentionToken(input.body.slice(reference.start, reference.end), candidate.displayName)
        ) {
          throw new ChartWardenError(
            "INVALID_MESSAGE_REFERENCES",
            "a referenced entity or display label is not valid for this conversation",
            422,
          );
        }
      }
      return withOrgContext(
        db,
        { organizationId: orgId, userId: input.authorUserId },
        async (tx) => {
          const ch = await channelOr404(tx, orgId, input.channelId);
          if (ch.isArchived)
            throw new ChartWardenError("CHANNEL_ARCHIVED", "channel is archived", 410);
          // WP 3.3: channel kind, tenant policy and section lengths; a refusal rolls the whole send back.
          await assertSbarWritable(tx, orgId, input.richBody, ch.kind);
          const { messageId, createdAt, replayed } = await insertEncryptedMessage(tx, cipher, {
            orgId,
            channelId: input.channelId,
            authorUserId: input.authorUserId,
            body: input.body,
            bodyKind: input.bodyKind,
            richBody: input.richBody,
            parentMessageId: input.parentMessageId,
            quotedMessageId: input.quotedMessageId,
            clientMessageId: input.clientMessageId,
            urgentRecipientUserId: input.urgentRecipientUserId,
          });
          // WP 1.2: a retry of an already-committed send returns the original and emits nothing again.
          if (replayed) return { messageId, channelId: input.channelId, createdAt };
          // WP 4.1: the structural rules of an urgent clinical message, re-checked here whatever the caller did. Checked after the
          // insert and only for a NEW message, so a retry of a committed send replays even if the recipient has since left the
          // channel; a refusal here rolls the insert back with the transaction.
          if (input.urgentRecipientUserId) {
            assertUrgentSend({
              channelKind: ch.kind,
              richBody: input.richBody,
              authorUserId: input.authorUserId,
              recipientUserId: input.urgentRecipientUserId,
              recipientIsActiveMember: (await activeMemberIds(tx, orgId, input.channelId)).includes(
                input.urgentRecipientUserId,
              ),
            });
          }
          // WP 2.5: what was just sent is no longer a draft. The sender's OWN draft for this slot (channel composer, or
          // this thread root's reply composer) goes in the same transaction, so a client that closed its panel mid-send
          // can never save the sent text back. An SBAR send keeps the text draft (drafts/draft-after-send.ts).
          await settleDraftAfterSend(tx, cipher, {
            orgId,
            userId: input.authorUserId,
            channelId: input.channelId,
            parentMessageId: input.parentMessageId,
            sentSbar: input.richBody !== undefined && richBodySbar(input.richBody) !== null,
          });
          // WP 1.5: bind the caller's own completed uploads inside this transaction; any refusal rolls the
          // message back with it (one uniform 422, so no id-existence oracle).
          if (input.attachments?.length) {
            await bindAttachmentsInTx(tx, {
              orgId,
              channelId: input.channelId,
              authorUserId: input.authorUserId,
              messageId,
              attachmentIds: input.attachments.map((attachment) => attachment.attachmentId),
            });
          }
          // WP 3.2: the link rows ride the message transaction; a refusal anywhere rolls both back.
          if (clinicalLinks.length > 0) {
            await reconcileClinicalLinksInTx(tx, {
              orgId,
              messageId,
              authorUserId: input.authorUserId,
              links: clinicalLinks,
            });
          }
          // WP 3.10: a caller-supplied write that must commit or roll back with the message (never run on a replay).
          await input.inTransaction?.(tx, { messageId, createdAt });
          if (references.length > 0) {
            // ADR-0108: group tags become people here, frozen in the same transaction (a refusal rolls the message back).
            const groupTags = await resolveGroupTags(tx, opts.groupTags, {
              orgId,
              authorUserId: input.authorUserId,
              channel: ch,
              body: input.body,
              references,
            });
            await tx.insert(MER).values(
              references.map((reference) => ({
                organizationId: orgId,
                messageId,
                referenceKind: reference.kind,
                entityId: reference.entityId,
                startOffset: reference.start,
                endOffset: reference.end,
              })),
            );
            if (groupTags.length > 0) {
              await tx
                .insert(GTR)
                .values(
                  groupTags.flatMap((tag) =>
                    tag.userIds.map((userId) => ({
                      organizationId: orgId,
                      messageId,
                      tagKind: tag.kind,
                      tagEntityId: tag.reference.entityId.toLowerCase(),
                      userId,
                    })),
                  ),
                )
                .onConflictDoNothing();
            }
            for (const mentionedUserId of new Set([
              ...references
                .filter(
                  (reference) =>
                    reference.kind === "staff" && reference.entityId !== input.authorUserId,
                )
                .map((reference) => reference.entityId),
              ...groupTags.flatMap((tag) => tag.userIds),
            ])) {
              await opts.outbox?.publish(tx, {
                eventName: "m36.message.mentioned",
                organizationId: orgId,
                aggregateKind: "message",
                aggregateId: messageId,
                payload: {
                  organizationId: orgId,
                  channelId: input.channelId,
                  messageId,
                  mentionedUserId,
                  actorUserId: input.authorUserId,
                },
              });
            }
          }
          await publishMessageHint(opts.outbox, tx, "sent", {
            orgId,
            channelId: input.channelId,
            messageId,
            parentMessageId: input.parentMessageId,
            at: createdAt,
          });
          return { messageId, channelId: input.channelId, createdAt };
        },
      );
    },

    // --- edit within the window (author only): re-encrypt + re-hash, status='edited' -----------
    async editMessage(orgId, input) {
      const clinicalLinks = assertLinksMatchBody(input.richBody, input.clinicalLinks);
      await assertMessageChannelAccess(orgId, input.userId, input.messageId, true);
      const references = input.references ?? [];
      validateReferenceRanges(input.body, references);
      if (references.length > 0) {
        const channelId = await withOrgContext(
          db,
          { organizationId: orgId, userId: input.userId },
          async (tx) => {
            const [message] = await tx
              .select({ channelId: MSG.channelId })
              .from(MSG)
              .where(and(eq(MSG.organizationId, orgId), eq(MSG.id, input.messageId)))
              .limit(1);
            return message?.channelId ?? null;
          },
        );
        if (!channelId) throw new NotFoundError("message", input.messageId);
        const candidates = await mentionCandidates(orgId, input.userId, channelId, "");
        const candidateByKey = new Map(
          candidates.map((candidate) => [`${candidate.kind}:${candidate.entityId}`, candidate]),
        );
        // ADR-0108: an edit may keep a group tag the message was sent with (the snapshot is untouched, nobody is alerted again); it cannot add one.
        const keptTags = await withOrgContext(
          db,
          { organizationId: orgId, userId: input.userId },
          async (tx) =>
            new Set(
              (
                await tx
                  .select({ kind: GTR.tagKind, entityId: GTR.tagEntityId })
                  .from(GTR)
                  .where(and(eq(GTR.organizationId, orgId), eq(GTR.messageId, input.messageId)))
              ).map((row) => `${row.kind}:${row.entityId}`),
            ),
        );
        for (const reference of references) {
          if (isGroupTagKind(reference.kind)) {
            if (!keptTags.has(`${reference.kind}:${reference.entityId.toLowerCase()}`)) {
              throw new ChartWardenError(
                "INVALID_MESSAGE_REFERENCES",
                "a group tag cannot be added by an edit",
                422,
              );
            }
            continue;
          }
          if (reference.kind === "patient") {
            if (
              input.body.slice(reference.start, reference.end) !== "@Patient" ||
              !(await patientMentionLabel(orgId, input.userId, reference.entityId))
            ) {
              throw new ChartWardenError(
                "INVALID_MESSAGE_REFERENCES",
                "patient reference is not authorized",
                422,
              );
            }
            continue;
          }
          const candidate = candidateByKey.get(`${reference.kind}:${reference.entityId}`);
          if (
            !candidate ||
            !sameMentionToken(
              input.body.slice(reference.start, reference.end),
              candidate.displayName,
            )
          ) {
            throw new ChartWardenError(
              "INVALID_MESSAGE_REFERENCES",
              "a referenced entity or display label is not valid for this conversation",
              422,
            );
          }
        }
      }
      return withOrgContext(db, { organizationId: orgId, userId: input.userId }, async (tx) => {
        await assertLiveMembershipInTx(tx, orgId, input.userId, input.messageId);
        // Lock the row so two concurrent edits cannot claim the same revision number.
        const [m] = await tx
          .select({
            authorUserId: MSG.authorUserId,
            status: MSG.status,
            channelId: MSG.channelId,
            parentMessageId: MSG.parentMessageId,
            bodyCipher: MSG.bodyCipher,
            bodySha256: MSG.bodySha256,
            bodyKind: MSG.bodyKind,
            urgency: MSG.urgency,
            createdAt: MSG.createdAt,
            editedAt: MSG.editedAt,
            ageMs: sql<number>`extract(epoch from (clock_timestamp() - ${MSG.createdAt})) * 1000`,
          })
          .from(MSG)
          .where(and(eq(MSG.organizationId, orgId), eq(MSG.id, input.messageId)))
          .limit(1)
          .for("update");
        if (!m || m.status === "deleted") throw new NotFoundError("message", input.messageId);
        if (m.authorUserId !== input.userId) {
          throw new ForbiddenError("only the author may edit a message");
        }
        // WP 5.6 (ADR-0055 item 7): a message with a redaction, requested or approved, is no longer editable.
        if (await hasRedactionMark(tx, orgId, input.messageId)) {
          throw new ChartWardenError(
            "MESSAGE_REDACTED",
            "This message has a redaction and cannot be edited.",
            409,
          );
        }
        // ADR-0086: a message an active hold covers cannot be rewritten. The migration 1138 trigger only knows materialised
        // overlay rows; this judges the live criteria so a message posted after the hold (not yet scanned) is refused too.
        if (await isMessageHeldNow(tx as unknown as DbClient, orgId, input.messageId)) {
          throw new ChartWardenError(
            MESSAGE_UNDER_LEGAL_HOLD_CODE,
            "This message is under a legal hold and cannot be edited.",
            409,
          );
        }
        // WP 4.1: an urgent clinical message is final once sent (before the window check: never a window answer).
        assertUrgencyEditable(m.urgency);
        // WP 4.2: a message that asks for a response is final too (ADR-0056 D8); a correction is a new message.
        await assertMessageEditable(tx, orgId, input.messageId);
        // WP 1.5: text may be cleared only while the message still shows an attachment.
        if (!input.body.trim()) {
          const kept = await loadAttachmentViews(tx, {
            orgId,
            viewerUserId: input.userId,
            messageIds: [input.messageId],
          });
          if (!kept.get(input.messageId)?.length) throw blankMessageError();
        }
        if (Number(m.ageMs) > EDIT_WINDOW_MS) {
          throw new ChartWardenError(
            "MESSAGE_EDIT_WINDOW_CLOSED",
            "the edit window has closed; send a new message that quotes this one",
            409,
          );
        }
        // WP 3.3: an edit is held to the same SBAR rules as a send (channel kind, tenant policy, lengths).
        if (input.richBody) {
          const channel = await channelOr404(tx, orgId, m.channelId);
          await assertSbarWritable(tx, orgId, input.richBody, channel.kind);
        }
        // ADR-0055 item 2: keep the body being replaced (and its mention snapshot) before overwriting the head.
        const [{ lastNo }] = (await tx
          .select({ lastNo: sql<number>`coalesce(max(${MREV.revisionNo}), 0)` })
          .from(MREV)
          .where(and(eq(MREV.organizationId, orgId), eq(MREV.messageId, input.messageId)))) as [
          { lastNo: number },
        ];
        const previousReferences = await tx
          .select({
            kind: MER.referenceKind,
            entityId: MER.entityId,
            start: MER.startOffset,
            end: MER.endOffset,
          })
          .from(MER)
          .where(and(eq(MER.organizationId, orgId), eq(MER.messageId, input.messageId)));
        await tx.insert(MREV).values({
          organizationId: orgId,
          messageId: input.messageId,
          revisionNo: Number(lastNo) + 1,
          bodyCipher: m.bodyCipher,
          bodySha256: m.bodySha256,
          bodyKind: m.bodyKind,
          referencesSnapshot: previousReferences,
          bodyWrittenAt: m.editedAt ?? m.createdAt,
          editedBy: input.userId,
        });
        // WP 2.1: the edit carries its own format. A structured edit stores a rich body; a text edit of a rich
        // message makes it plain (its plaintext would otherwise be parsed as a document); a legacy kind is kept.
        const next = storedBodyFor({
          body: input.body.trim() ? input.body : "",
          bodyKind: m.bodyKind === "rich" ? "plain" : (m.bodyKind as MessageBodyKind),
          richBody: input.richBody,
        });
        const { cipher: bodyCipher, sha256 } = await cipher.seal(orgId, next.plaintext);
        const editedAt = new Date();
        await tx
          .update(MSG)
          .set({
            bodyCipher,
            bodySha256: sha256,
            bodyKind: next.bodyKind,
            status: "edited",
            editedAt,
          })
          .where(and(eq(MSG.organizationId, orgId), eq(MSG.id, input.messageId)));
        await tx
          .delete(MER)
          .where(and(eq(MER.organizationId, orgId), eq(MER.messageId, input.messageId)));
        // WP 3.2: links follow the new body exactly (dropped ones deleted, new ones inserted, unchanged ones untouched).
        await reconcileClinicalLinksInTx(tx, {
          orgId,
          messageId: input.messageId,
          authorUserId: input.userId,
          links: clinicalLinks,
        });
        if (references.length > 0) {
          // Edits never emit new mention alerts: this avoids duplicate/ambiguous clinical notices.
          // The same structural range validation still prevents stale tokens.
          await tx.insert(MER).values(
            references.map((reference) => ({
              organizationId: orgId,
              messageId: input.messageId,
              referenceKind: reference.kind,
              entityId: reference.entityId,
              startOffset: reference.start,
              endOffset: reference.end,
            })),
          );
        }
        await publishMessageHint(opts.outbox, tx, "edited", {
          orgId,
          channelId: m.channelId,
          messageId: input.messageId,
          parentMessageId: m.parentMessageId,
          at: editedAt,
        });
        return {
          messageId: input.messageId,
          editedAt: editedAt.toISOString(),
        };
      });
    },

    // --- soft-delete (author only): tombstone — status='deleted', cipher RETAINED (M36-F02) ----
    async deleteMessage(orgId, input) {
      await assertMessageChannelAccess(orgId, input.userId, input.messageId, false);
      return withOrgContext(db, { organizationId: orgId, userId: input.userId }, async (tx) => {
        await assertLiveMembershipInTx(tx, orgId, input.userId, input.messageId);
        const rows = (await tx
          .select({
            authorUserId: MSG.authorUserId,
            status: MSG.status,
            channelId: MSG.channelId,
            parentMessageId: MSG.parentMessageId,
          })
          .from(MSG)
          .where(and(eq(MSG.organizationId, orgId), eq(MSG.id, input.messageId)))
          .limit(1)) as Array<{
          authorUserId: string | null;
          status: string;
          channelId: string;
          parentMessageId: string | null;
        }>;
        const m = rows[0];
        if (!m || m.status === "deleted") throw new NotFoundError("message", input.messageId);
        if (m.authorUserId !== input.userId) {
          throw new ForbiddenError("only the author may delete a message");
        }
        // The body_cipher is retained through the retention window; only status/deleted_at change.
        // edited_at is cleared so the mutually-exclusive `message_status_shape` CHECK holds.
        const deletedAt = new Date();
        // WP 4.2: the message's open response request ends with it, in this transaction (the database refuses the tombstone otherwise).
        await cancelOpenRequestForMessage(tx, {
          orgId,
          messageId: input.messageId,
          actorUserId: input.userId,
          outbox: opts.outbox,
          at: deletedAt,
        });
        try {
          await tx
            .update(MSG)
            .set({ status: "deleted", deletedAt: deletedAt, editedAt: null })
            .where(and(eq(MSG.organizationId, orgId), eq(MSG.id, input.messageId)));
        } catch (err) {
          // A request raised after the cancel above (a race) makes the database refuse the tombstone: a conflict to retry, not a 500.
          if (ackGuardName(err)) {
            throw new ChartWardenError(
              "ACK_MESSAGE_HAS_OPEN_REQUEST",
              "This message has an open response request. Try deleting it again.",
              409,
            );
          }
          throw err;
        }
        // WP 2.4: a deleted message frees its pin (the 20-pin cap counts live pins only). Same per-channel lock a pin
        // takes, so a pin racing this delete either lands first (and is freed here) or waits and then finds the
        // message deleted; it can never leave a pin on a deleted message.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${m.channelId}, 36))`);
        await tx
          .delete(MPIN)
          .where(and(eq(MPIN.organizationId, orgId), eq(MPIN.messageId, input.messageId)));
        await publishMessageHint(opts.outbox, tx, "deleted", {
          orgId,
          channelId: m.channelId,
          messageId: input.messageId,
          parentMessageId: m.parentMessageId,
          at: deletedAt,
        });
      });
    },

    async markRead(orgId, input) {
      await assertMessageChannelAccess(orgId, input.userId, input.messageId, false);
      return withOrgContext(db, { organizationId: orgId, userId: input.userId }, (tx) =>
        markMessagesRead(tx, {
          orgId,
          userId: input.userId,
          messageId: input.messageId,
          upTo: input.upTo,
        }),
      );
    },

    async searchDmEligibleStaff(orgId, userId, query) {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        await assertActiveMessagingUser(tx, orgId, userId);
        const needle = query.trim().slice(0, 100);
        const memberships = await tx
          .select({
            membershipId: MEMBERSHIP.id,
            userId: MEMBERSHIP.userId,
            displayName: USER.name,
          })
          .from(MEMBERSHIP)
          .innerJoin(USER, eq(USER.id, MEMBERSHIP.userId))
          .where(
            and(
              eq(MEMBERSHIP.organizationId, orgId),
              eq(MEMBERSHIP.status, "active"),
              eq(USER.status, "active"),
              sql`${MEMBERSHIP.userId} <> ${userId}::uuid`,
              needle
                ? sql`(${USER.name} ILIKE ${`%${escapeLike(needle)}%`} OR ${USER.email} ILIKE ${`%${escapeLike(needle)}%`})`
                : undefined,
            ),
          )
          .orderBy(asc(USER.name), asc(MEMBERSHIP.userId))
          .limit(25);
        if (memberships.length === 0) return [];
        const roleRows = await tx
          .select({ membershipId: MEMBERSHIP_ROLE.membershipId, roleName: ROLE.name })
          .from(MEMBERSHIP_ROLE)
          .innerJoin(ROLE, eq(ROLE.id, MEMBERSHIP_ROLE.roleId))
          .where(
            and(
              eq(MEMBERSHIP_ROLE.organizationId, orgId),
              inArray(
                MEMBERSHIP_ROLE.membershipId,
                memberships.map((membership) => membership.membershipId),
              ),
              eq(ROLE.enabled, true),
              or(isNull(MEMBERSHIP_ROLE.expiresAt), sql`${MEMBERSHIP_ROLE.expiresAt} > now()`),
            ),
          );
        const roles = new Map<string, string[]>();
        for (const row of roleRows) {
          const values = roles.get(row.membershipId) ?? [];
          values.push(row.roleName);
          roles.set(row.membershipId, values);
        }
        return memberships.map((membership) => ({
          userId: membership.userId,
          displayName: membership.displayName?.trim() || "Staff member",
          roles: roles.get(membership.membershipId)?.sort() ?? [],
        }));
      });
    },

    async searchMentionCandidates(orgId, userId, channelId, query) {
      return mentionCandidates(orgId, userId, channelId, query, true);
    },

    // --- open/find a 1:1 DM channel (membership-validated + concurrency-safe) -------------------
    async openDm(orgId, userId, peerUserId) {
      if (peerUserId === userId) throw new ConflictError("cannot open a DM with yourself");
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        await assertActiveMessagingUser(tx, orgId, userId);
        await assertDmPeerEligible(tx, orgId, peerUserId);
        const participantKey = dmParticipantKey(userId, peerUserId);
        const inserted = (await tx
          .insert(CH)
          .values({
            organizationId: orgId,
            channelKind: "dm",
            subjectId: null,
            dmParticipantKey: participantKey,
            title: "Direct message",
            retentionClass: "care_related",
          })
          .onConflictDoNothing()
          .returning({ id: CH.id })) as Array<{ id: string }>;
        const created = inserted.length > 0;
        const existing = created
          ? inserted
          : ((await tx
              .select({ id: CH.id })
              .from(CH)
              .where(
                and(
                  eq(CH.organizationId, orgId),
                  eq(CH.channelKind, "dm"),
                  eq(CH.dmParticipantKey, participantKey),
                ),
              )
              .limit(1)) as Array<{ id: string }>);
        const channelId = existing[0]?.id;
        if (!channelId)
          throw new ChartWardenError("DM_CREATE_FAILED", "could not open conversation", 503);
        await ensureDmMember(tx, orgId, channelId, userId, "owner");
        await ensureDmMember(tx, orgId, channelId, peerUserId, "member");
        return { channelId, created };
      });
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
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        await assertActiveMessagingUser(tx, orgId, userId);
        for (const peerId of peers) await assertDmPeerEligible(tx, orgId, peerId);
        const [channel] = await tx
          .insert(CH)
          .values({
            organizationId: orgId,
            channelKind: "group",
            subjectId: null,
            dmParticipantKey: null,
            title,
            retentionClass: "care_related",
          })
          .returning({ id: CH.id });
        if (!channel)
          throw new ChartWardenError("GROUP_CREATE_FAILED", "could not create group", 503);
        await ensureDmMember(tx, orgId, channel.id, userId, "owner");
        for (const peerId of peers) await ensureDmMember(tx, orgId, channel.id, peerId, "member");
        return { channelId: channel.id, created: true as const };
      });
    },

    async openCareTeamChannel(orgId, userId, patientId) {
      const conceal = (): NotFoundError => new NotFoundError("care team conversation", patientId);

      const actorActive = await withOrgContext(db, { organizationId: orgId, userId }, (tx) =>
        isActiveMessagingUser(tx, orgId, userId),
      );
      if (!actorActive) throw conceal();

      // PatientReader is M5's opaque tenant-scoped identity seam. Checking it before synchronization
      // prevents an arbitrary/foreign UUID from materializing an empty M36 channel.
      const resolvedPatientId = await resolvePatientId(orgId, patientId);
      if (!resolvedPatientId) throw conceal();
      const roster = new Set(await careTeamMembers(orgId, resolvedPatientId));
      const preflight = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const rows = await tx
          .select({ source: CM.source })
          .from(CH)
          .innerJoin(
            CM,
            and(
              eq(CM.organizationId, CH.organizationId),
              eq(CM.channelId, CH.id),
              eq(CM.userId, userId),
              isNull(CM.removedAt),
            ),
          )
          .where(
            and(
              eq(CH.organizationId, orgId),
              eq(CH.channelKind, "care_team"),
              eq(CH.subjectId, resolvedPatientId),
            ),
          )
          .limit(1);
        return roster.has(userId) || rows[0]?.source === "manual";
      });
      if (!preflight) throw conceal();

      // The provider owns reconciliation and deliberately resolves M5 before its write transaction.
      // Do not wrap this seam call in another pooled transaction.
      const synchronized = await syncCareTeamChannel(orgId, resolvedPatientId);

      // Authorization can change while reconciliation is running. Re-read M5 and the resulting M36
      // membership so a removed clinician cannot use a stale preflight decision to enter the thread.
      const currentRoster = new Set(await careTeamMembers(orgId, resolvedPatientId));
      const result = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        if (!(await isActiveMessagingUser(tx, orgId, userId))) return null;
        const rows = await tx
          .select({
            channelId: CH.id,
            isArchived: CH.isArchived,
            source: CM.source,
          })
          .from(CH)
          .innerJoin(
            CM,
            and(
              eq(CM.organizationId, CH.organizationId),
              eq(CM.channelId, CH.id),
              eq(CM.userId, userId),
              isNull(CM.removedAt),
            ),
          )
          .where(
            and(
              eq(CH.organizationId, orgId),
              eq(CH.id, synchronized.channelId),
              eq(CH.channelKind, "care_team"),
              eq(CH.subjectId, resolvedPatientId),
            ),
          )
          .limit(1);
        const row = rows[0];
        if (!row) return null;
        if (row.source === "auto" && !currentRoster.has(userId)) return null;
        return row;
      });
      if (!result) throw conceal();
      return {
        channelId: result.channelId,
        kind: "care_team" as const,
        patientId: resolvedPatientId,
        archived: result.isArchived,
      };
    },

    async canManageMembers(orgId, actor, channelId): Promise<boolean> {
      try {
        return await withOrgContext(db, memberAdminContext(orgId, actor), async (tx) => {
          const ch = await memberAdminChannel(tx, orgId, channelId);
          return (
            !!ch &&
            (await mayManageChannelMembersResolved(actor, ch, (patientId) =>
              resolveSiting(orgId, patientId),
            ))
          );
        });
      } catch {
        return false; // fail closed: a lookup failure never grants member administration
      }
    },

    // --- add a manual member (admin override; audited) — re-activates a removed row idempotently -
    // The real actor rides withOrgContext so the write-audit trigger records WHO (GAP-103).
    async addMember(orgId, input) {
      return withOrgContext(db, memberAdminContext(orgId, input.actor), async (tx) => {
        await assertMayManageMembers(tx, orgId, input.channelId, input.actor, resolveSiting);
        await assertActiveMessagingUser(tx, orgId, input.userId);
        const active = (await tx
          .select({ id: CM.id })
          .from(CM)
          .where(
            and(
              eq(CM.organizationId, orgId),
              eq(CM.channelId, input.channelId),
              eq(CM.userId, input.userId),
              isNull(CM.removedAt),
            ),
          )
          .limit(1)) as Array<{ id: string }>;
        if (active[0]) return; // already an active member — idempotent
        await assertMemberCategoryAllowed(tx, orgId, input.userId);
        await tx.insert(CM).values({
          organizationId: orgId,
          channelId: input.channelId,
          userId: input.userId,
          role: input.role ?? "member",
          source: "manual",
        });
      });
    },

    // --- the full active member list for the admin screen --------------------------------------
    // Active channel rows only, joined to a still-active same-org membership + user, so a suspended,
    // revoked or foreign person never appears. DMs are refused like the member writes.
    async listMembers(orgId, actor, channelId) {
      return withOrgContext(db, memberAdminContext(orgId, actor), async (tx) => {
        await assertMayManageMembers(tx, orgId, channelId, actor, resolveSiting);
        const rows = await tx
          .select({ userId: CM.userId, role: CM.role, source: CM.source, name: USER.name })
          .from(CM)
          .innerJoin(
            MEMBERSHIP,
            and(
              eq(MEMBERSHIP.organizationId, CM.organizationId),
              eq(MEMBERSHIP.userId, CM.userId),
              eq(MEMBERSHIP.status, "active"),
            ),
          )
          .innerJoin(USER, and(eq(USER.id, CM.userId), eq(USER.status, "active")))
          .where(
            and(eq(CM.organizationId, orgId), eq(CM.channelId, channelId), isNull(CM.removedAt)),
          )
          .orderBy(CM.joinedAt, CM.userId);
        return rows.map((m) => ({
          userId: m.userId,
          role: m.role as ChannelMemberRole,
          source: m.source as ChannelMemberSource,
          displayName: m.name?.trim() || null,
        }));
      });
    },

    // --- archive (admin) — idempotent: the guarded UPDATE writes (and audits) only on the first call -
    async archiveChannel(orgId, input) {
      return withOrgContext(db, memberAdminContext(orgId, input.actor), async (tx) => {
        const [ch] = await tx
          .select({ kind: CH.channelKind, isArchived: CH.isArchived })
          .from(CH)
          .where(and(eq(CH.organizationId, orgId), eq(CH.id, input.channelId)))
          .limit(1);
        if (!ch) throw new NotFoundError("channel", input.channelId);
        assertMayArchiveChannel(input.actor, ch.kind);
        if (ch.isArchived) return;
        await tx
          .update(CH)
          .set({ isArchived: true, archivesAt: new Date() })
          .where(
            and(eq(CH.organizationId, orgId), eq(CH.id, input.channelId), eq(CH.isArchived, false)),
          );
      });
    },

    // --- unarchive (admin) — idempotent: the guarded UPDATE (is_archived = true) writes only when archived -
    async unarchiveChannel(orgId, input) {
      return withOrgContext(db, memberAdminContext(orgId, input.actor), async (tx) => {
        const [ch] = await tx
          .select({ kind: CH.channelKind, isArchived: CH.isArchived })
          .from(CH)
          .where(and(eq(CH.organizationId, orgId), eq(CH.id, input.channelId)))
          .limit(1);
        if (!ch) throw new NotFoundError("channel", input.channelId);
        assertMayArchiveChannel(input.actor, ch.kind, "unarchive");
        if (!ch.isArchived) return;
        await tx
          .update(CH)
          .set({ isArchived: false, archivesAt: null })
          .where(
            and(eq(CH.organizationId, orgId), eq(CH.id, input.channelId), eq(CH.isArchived, true)),
          );
      });
    },

    // --- remove a member (soft-delete: set removed_at) -----------------------------------------
    async removeMember(orgId, input) {
      return withOrgContext(db, memberAdminContext(orgId, input.actor), async (tx) => {
        await assertMayManageMembers(tx, orgId, input.channelId, input.actor, resolveSiting);
        const updated = (await tx
          .update(CM)
          .set({ removedAt: new Date() })
          .where(
            and(
              eq(CM.organizationId, orgId),
              eq(CM.channelId, input.channelId),
              eq(CM.userId, input.userId),
              isNull(CM.removedAt),
            ),
          )
          .returning({ id: CM.id })) as Array<{ id: string }>;
        if (updated.length === 0) throw new NotFoundError("channel member", input.userId);
      });
    },

    // --- post to the tenant announcement channel (find-or-create; org_admin gated at the route) -
    async announce(orgId, input) {
      return withOrgContext(
        db,
        { organizationId: orgId, userId: input.authorUserId },
        async (tx) => {
          const existing = (await tx
            .select({ id: CH.id })
            .from(CH)
            .where(and(eq(CH.organizationId, orgId), eq(CH.channelKind, "announcement")))
            .limit(1)) as Array<{ id: string }>;
          let channelId = existing[0]?.id;
          if (!channelId) {
            const inserted = (await tx
              .insert(CH)
              .values({
                organizationId: orgId,
                channelKind: "announcement",
                subjectId: null,
                title: "Announcements",
                retentionClass: "operational",
              })
              .returning({ id: CH.id })) as Array<{ id: string }>;
            channelId = inserted[0]!.id;
          }
          const { messageId, createdAt } = await insertEncryptedMessage(tx, cipher, {
            orgId,
            channelId,
            authorUserId: input.authorUserId,
            body: input.body,
          });
          await publishMessageHint(opts.outbox, tx, "sent", {
            orgId,
            channelId,
            messageId,
            at: createdAt,
          });
          return { messageId, channelId, createdAt };
        },
      );
    },

    // ── notification preferences & endpoints (§4.2; SELF-only) ──────────────────────────────────
    async getPreferences(orgId, userId): Promise<NotificationPreferencesView> {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const rows = await tx
          .select()
          .from(UNP)
          .where(and(eq(UNP.userId, userId), eq(UNP.organizationId, orgId)))
          .limit(1);
        const r = rows[0];
        if (!r) {
          // Read-only default — a GET never writes; the row is created by the first putPreferences.
          return {
            id: "",
            userId,
            routingMap: {},
            quietHours: DEFAULT_QUIET_HOURS,
            vacationForwardToUserId: null,
            vacationUntil: null,
            updatedAt: new Date(0).toISOString(),
          };
        }
        return {
          id: r.id,
          userId: r.userId,
          routingMap: r.routingMap as RoutingMap,
          quietHours: r.quietHours as QuietHoursConfig,
          vacationForwardToUserId: r.vacationForwardToUserId,
          vacationUntil: iso(r.vacationUntil),
          updatedAt: r.updatedAt.toISOString(),
        };
      });
    },

    // --- self-update preferences (422 INVALID_ROUTING_MAP / 409 VACATION_FORWARD_*) ------------
    async putPreferences(orgId, userId, input) {
      validateRoutingMap(input.routingMap);
      if (input.vacationForwardToUserId && input.vacationForwardToUserId === userId) {
        throw new ChartWardenError("VACATION_FORWARD_SELF", "cannot forward to yourself", 409);
      }
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        if (input.vacationForwardToUserId) {
          await assertActiveMessagingUser(tx, orgId, input.vacationForwardToUserId);
          const target = (await tx
            .select({ fwd: UNP.vacationForwardToUserId })
            .from(UNP)
            .where(
              and(eq(UNP.userId, input.vacationForwardToUserId), eq(UNP.organizationId, orgId)),
            )
            .limit(1)) as Array<{ fwd: string | null }>;
          if (target[0]?.fwd === userId) {
            throw new ChartWardenError(
              "VACATION_FORWARD_CYCLE",
              "the forward target also forwards to you",
              409,
            );
          }
        }
        // A forward target pairs with a future expiry; with no forward target the expiry is null.
        // Enforced HERE, at write time (DB-005) — a `vacationUntil > NOW()` CHECK constraint would
        // re-validate on every future write to the row using the CURRENT time, not the time the
        // value was set, so a legitimately-future date at INSERT time fails every subsequent
        // (even unrelated-column) UPDATE once it naturally elapses, and breaks `pg_restore`'s
        // COPY-time re-validation on any row restored after its vacation window has passed.
        const vacationForwardToUserId = input.vacationForwardToUserId ?? null;
        const vacationUntil = vacationForwardToUserId
          ? input.vacationUntil
            ? new Date(input.vacationUntil)
            : null
          : null;
        if (vacationForwardToUserId && (!vacationUntil || vacationUntil.getTime() <= Date.now())) {
          throw new ChartWardenError(
            "VACATION_UNTIL_NOT_FUTURE",
            "vacationUntil must be set and in the future when vacationForwardToUserId is set",
            422,
          );
        }
        const updatedAt = new Date();
        const rows = (await tx
          .insert(UNP)
          .values({
            userId,
            organizationId: orgId,
            routingMap: input.routingMap,
            quietHours: input.quietHours,
            vacationForwardToUserId,
            vacationUntil,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: [UNP.userId, UNP.organizationId],
            set: {
              routingMap: input.routingMap,
              quietHours: input.quietHours,
              vacationForwardToUserId,
              vacationUntil,
              updatedAt,
            },
          })
          .returning({ id: UNP.id, updatedAt: UNP.updatedAt })) as Array<{
          id: string;
          updatedAt: Date;
        }>;
        return {
          id: rows[0]!.id,
          updatedAt: rows[0]!.updatedAt.toISOString(),
        };
      });
    },

    // --- register a push / sms / email endpoint (push is browser-verified; sms/email start pending) -
    async registerEndpoint(orgId, userId, input) {
      // GAP-063 — with no verification-code sender bound, an sms/email endpoint could never leave `pending`
      // (only a `verified` endpoint is ever a delivery target). Refuse up front with a clear 503 rather than
      // leave an unverifiable row behind; push is browser-verified and needs no sender.
      if (input.channel !== "push" && !opts.sendEndpointVerificationCode) {
        throw new ChartWardenError(
          "ENDPOINT_VERIFICATION_UNAVAILABLE",
          `${input.channel} verification is not available: the ${input.channel} delivery provider is not configured`,
          503,
        );
      }
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const verified = input.channel === "push";
        // ADR-0105: the same native install re-registering with a rotated token replaces its token in place (one endpoint per phone).
        if (verified && input.provider && input.provider !== "web" && input.installId) {
          const rotated = await rotateInstallToken(tx, userId, input);
          if (rotated) return rotated;
        }
        const insert = tx.insert(DE).values({
          userId,
          channel: input.channel,
          endpointValue: input.target,
          verificationStatus: verified ? "verified" : "pending",
          verifiedAt: verified ? new Date() : null,
          sessionId: input.sessionId ?? null,
          provider: input.provider ?? "web",
          installId: input.installId ?? null,
          environment: input.environment ?? null,
          appVersion: input.appVersion ?? null,
          appBuild: input.appBuild ?? null,
        });
        // WP 5.5: a browser re-subscribing with the same push endpoint after its session was revoked (the row is `expired`) must re-register
        // against the NEW session rather than fail on the unique index. Push only (it is browser-verified); sms/email keep the plain insert.
        const guarded = verified
          ? insert.onConflictDoUpdate({
              target: [DE.userId, DE.channel, DE.endpointValue],
              set: {
                verificationStatus: "verified",
                verifiedAt: new Date(),
                provider: sql`excluded.provider`,
                sessionId: sql`excluded.session_id`, // never keep a link to a session that may no longer exist
                consecutiveFailures: 0,
                // an older client re-registering without an install id must not wipe the identity of an install-bound row
                installId: sql`coalesce(excluded.install_id, ${DE.installId})`,
                environment: sql`excluded.environment`,
                appVersion: sql`excluded.app_version`,
                appBuild: sql`excluded.app_build`,
              },
            })
          : insert;
        const rows = (await guarded.returning({
          id: DE.id,
          channel: DE.channel,
          verificationStatus: DE.verificationStatus,
        })) as Array<{
          id: string;
          channel: DeliveryEndpointChannel;
          verificationStatus: DeliveryEndpointVerification;
        }>;
        const r = rows[0]!;
        if (!verified) {
          // GAP-166 — issue the §4.2 OTP: store only its salted hash + expiry, hand the code to the sender.
          const code = generateVerificationCode();
          await tx
            .update(DE)
            .set({
              verificationTokenHash: hashVerificationCode(r.id, code),
              verificationTokenExpiresAt: new Date(Date.now() + VERIFICATION_CODE_TTL_MS),
              verificationAttempts: 0,
            })
            .where(eq(DE.id, r.id));
          await opts.sendEndpointVerificationCode?.({
            channel: r.channel,
            target: input.target,
            code,
            organizationId: orgId,
            userId,
          });
        }
        return {
          endpointId: r.id,
          channel: r.channel,
          verificationStatus: r.verificationStatus,
        };
      });
    },

    // --- the actor's own endpoints (ADR-0105); the token / subscription is never returned ------------
    async listEndpoints(orgId, userId) {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const rows = await tx
          .select()
          .from(DE)
          .where(eq(DE.userId, userId))
          .orderBy(desc(DE.createdAt));
        return rows.map((r) => ({
          endpointId: r.id,
          channel: r.channel,
          provider: r.provider,
          verificationStatus: r.verificationStatus,
          installId: r.installId,
          environment: (r.environment as "sandbox" | "production" | null) ?? null,
          appVersion: r.appVersion,
          appBuild: r.appBuild,
          lastFailureCode: r.lastFailureCode,
          rotatedAt: r.rotatedAt ? r.rotatedAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
        }));
      });
    },

    // --- confirm a verification (push is already verified) -------------------------------------
    async verifyEndpoint(orgId, userId, endpointId, token) {
      // The outcome is decided inside the tx but the error is thrown AFTER it commits: a wrong guess must
      // persist its attempt increment, and a throw inside `withOrgContext` would roll that back.
      const result = await withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const rows = (await tx
          .select({
            channel: DE.channel,
            verificationStatus: DE.verificationStatus,
            tokenHash: DE.verificationTokenHash,
            expiresAt: DE.verificationTokenExpiresAt,
            attempts: DE.verificationAttempts,
          })
          .from(DE)
          .where(and(eq(DE.id, endpointId), eq(DE.userId, userId)))
          .limit(1)) as Array<{
          channel: DeliveryEndpointChannel;
          verificationStatus: DeliveryEndpointVerification;
          tokenHash: string | null;
          expiresAt: Date | null;
          attempts: number;
        }>;
        const r = rows[0];
        if (!r) throw new NotFoundError("delivery endpoint", endpointId);
        const ok = {
          endpointId,
          channel: r.channel,
          verificationStatus: r.verificationStatus,
        };
        if (r.verificationStatus === "verified") return { outcome: "ok" as const, body: ok };
        // GAP-166 — the §4.2 OTP: constant-time compare against the stored hash, with TTL + attempt cap.
        const outcome = checkVerificationCode(
          { endpointId, tokenHash: r.tokenHash, expiresAt: r.expiresAt, attempts: r.attempts },
          token,
          new Date(),
        );
        if (outcome === "ok") {
          await tx
            .update(DE)
            .set({
              verificationStatus: "verified",
              verifiedAt: new Date(),
              verificationTokenHash: null,
              verificationTokenExpiresAt: null,
              verificationAttempts: 0,
            })
            .where(and(eq(DE.id, endpointId), eq(DE.userId, userId)));
          return { outcome, body: { ...ok, verificationStatus: "verified" as const } };
        }
        if (outcome === "mismatch") {
          await tx
            .update(DE)
            .set({ verificationAttempts: sql`${DE.verificationAttempts} + 1` })
            .where(and(eq(DE.id, endpointId), eq(DE.userId, userId)));
        }
        return { outcome, body: ok };
      });
      if (result.outcome !== "ok") throw verificationFailure(result.outcome);
      return result.body;
    },

    async removeEndpoint(orgId, userId, endpointId) {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const removed = (await tx
          .delete(DE)
          .where(and(eq(DE.id, endpointId), eq(DE.userId, userId)))
          .returning({ id: DE.id })) as Array<{ id: string }>;
        if (removed.length === 0) throw new NotFoundError("delivery endpoint", endpointId);
      });
    },

    // ── alerts (§4.2) ───────────────────────────────────────────────────────────────────────────
    async alertInbox(orgId, userId): Promise<AlertInboxItem[]> {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        // ── F-109: THE READ IS THE IN-APP DELIVERY ────────────────────────────────────────────────
        //
        // `notification_delivery.status` had no UPDATE anywhere in the repository, so the §2.4.4 state
        // machine had exactly one reachable state and every row ever written is still `pending` — which
        // is why `aggregateDeliveryStatus` below has returned `"pending"` for every line of every user's
        // Notifications tab, always.
        //
        // §2.4.4 settles an in-app row on a confirmed delivery. Here that is poll time (the ADR-0036 REST
        // refetch/poll model; ADR-0054 realtime is accepted but does not change this).
        // `apps/web/src/modules/36-messaging/notifications-inbox.tsx` is this route's only caller, so the fetch
        // is the moment the alert reaches the client, and there is no second event to wait for. The row
        // goes straight to `delivered`: `sent` is the "dispatcher accepted" step of a dispatcher tier
        // that does not exist, and parking rows in a state nothing advances is the defect being fixed.
        //
        // Scoped three ways and narrowed to `pending`, so it can only ever settle THIS caller's own
        // undelivered in-app rows: the parent-join RLS policy, the explicit `alert.organization_id`
        // predicate beside it, and `recipient_user_id`. Out-of-band rows are deliberately untouched —
        // no dispatcher exists for them, and calling a push nobody sent `delivered` would move the lie
        // rather than remove it.
        const settledAt = new Date();
        const settled = await tx
          .update(ND)
          .set({ status: "delivered", sentAt: settledAt, settledAt })
          .where(
            and(
              eq(ND.recipientUserId, userId),
              eq(ND.channel, "in_app"),
              eq(ND.status, "pending"),
              inArray(
                ND.alertId,
                tx.select({ id: AL.id }).from(AL).where(eq(AL.organizationId, orgId)),
              ),
            ),
          )
          .returning({ alertId: ND.alertId });

        // Re-settle the parent of every row that just moved (§2.4.3). Bounded by what this call
        // changed — an inbox with nothing new to deliver runs neither of these statements.
        const touched = [...new Set(settled.map((r) => r.alertId))];
        if (touched.length > 0) {
          const siblings = await tx
            .select({
              alertId: ND.alertId,
              recipientUserId: ND.recipientUserId,
              channel: ND.channel,
              status: ND.status,
            })
            .from(ND)
            .where(inArray(ND.alertId, touched));
          for (const alertId of touched) {
            const outcome = rollUpAlertOutcome(
              siblings.filter((r) => r.alertId === alertId).map(({ alertId: _drop, ...r }) => r),
            );
            // `outcome <> :new` keeps a no-change write out of the M4 audit trail: the trigger fires on
            // every UPDATE, and an alert that is still `pending` after a partial settlement would
            // otherwise log one row per inbox poll, per recipient, forever.
            await tx
              .update(AL)
              .set({ outcome })
              .where(
                and(
                  eq(AL.organizationId, orgId),
                  eq(AL.id, alertId),
                  sql`${AL.outcome} <> ${outcome}`,
                ),
              );
          }
        }

        // notification_delivery inherits tenancy via its parent alert (RLS parent-join); the join is
        // visible exactly when the parent alert is. category/severity are denormalized on the child.
        // Read AFTER the settlement so the response reflects it rather than the state one poll behind.
        const rows = await tx
          .select({
            alertId: AL.id,
            eventType: AL.eventType,
            severity: AL.severity,
            payload: AL.payload,
            createdAt: AL.createdAt,
            category: ND.alertCategory,
            deliveryStatus: ND.status,
            readAt: ARCP.readAt,
          })
          .from(ND)
          .innerJoin(AL, eq(AL.id, ND.alertId))
          .leftJoin(ARCP, and(eq(ARCP.alertId, AL.id), eq(ARCP.recipientUserId, userId)))
          .where(and(eq(AL.organizationId, orgId), eq(ND.recipientUserId, userId)))
          .orderBy(desc(AL.createdAt));
        const byAlert = new Map<
          string,
          {
            alertId: string;
            eventType: string;
            category: AlertCategory;
            severity: AlertSeverity;
            payload: unknown;
            createdAt: Date;
            statuses: string[];
            readAt: Date | null;
          }
        >();
        for (const r of rows) {
          let e = byAlert.get(r.alertId);
          if (!e) {
            e = {
              alertId: r.alertId,
              eventType: r.eventType,
              category: r.category as AlertCategory,
              severity: r.severity as AlertSeverity,
              payload: r.payload,
              createdAt: r.createdAt,
              statuses: [],
              readAt: r.readAt,
            };
            byAlert.set(r.alertId, e);
          }
          e.statuses.push(r.deliveryStatus);
        }
        return [...byAlert.values()].map((e): AlertInboxItem => {
          const presentation = projectAlertInboxPresentation(e.payload, e.category);
          return {
            alertId: e.alertId,
            eventType: e.eventType,
            category: e.category,
            severity: e.severity,
            summary: presentation.summary,
            deepLink: presentation.deepLink,
            createdAt: e.createdAt.toISOString(),
            deliveryStatus: aggregateDeliveryStatus(e.statuses),
            readAt: iso(e.readAt),
          };
        });
      });
    },

    async attentionInbox(orgId, userId, input): Promise<AttentionInboxPage> {
      const limit = Math.max(1, Math.min(100, Math.floor(input.limit)));
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        // Preserve M36's existing in-app delivery rule: a confirmed actor inbox fetch settles only
        // that actor's pending in-app deliveries. Out-of-band delivery rows are untouched.
        const settledAt = new Date();
        const settled = await tx
          .update(ND)
          .set({ status: "delivered", sentAt: settledAt, settledAt })
          .where(
            and(
              eq(ND.recipientUserId, userId),
              eq(ND.channel, "in_app"),
              eq(ND.status, "pending"),
              inArray(
                ND.alertId,
                tx.select({ id: AL.id }).from(AL).where(eq(AL.organizationId, orgId)),
              ),
            ),
          )
          .returning({ alertId: ND.alertId });
        const touched = [...new Set(settled.map((row) => row.alertId))];
        if (touched.length > 0) {
          const siblings = await tx
            .select({
              alertId: ND.alertId,
              recipientUserId: ND.recipientUserId,
              channel: ND.channel,
              status: ND.status,
            })
            .from(ND)
            .where(inArray(ND.alertId, touched));
          for (const alertId of touched) {
            const outcome = rollUpAlertOutcome(
              siblings
                .filter((row) => row.alertId === alertId)
                .map(({ alertId: _drop, ...row }) => row),
            );
            await tx
              .update(AL)
              .set({ outcome })
              .where(
                and(
                  eq(AL.organizationId, orgId),
                  eq(AL.id, alertId),
                  sql`${AL.outcome} <> ${outcome}`,
                ),
              );
          }
        }

        // Keep Postgres' microsecond timestamp text in the cursor. A JS Date rounds it to
        // milliseconds and could skip rows that share that millisecond boundary.
        const cursorCondition = input.after
          ? sql`(${AL.createdAt} < ${input.after.createdAt}::timestamptz OR (${AL.createdAt} = ${input.after.createdAt}::timestamptz AND ${AL.id}::text < ${input.after.id}))`
          : undefined;
        const filter = input.filter ?? "all";
        const groupCursorCondition = input.after
          ? sql`(max(created_at) < ${input.after.createdAt}::timestamptz
                 OR (max(created_at) = ${input.after.createdAt}::timestamptz
                     AND episode_id < ${input.after.id}))`
          : sql`true`;
        const groupFilterCondition =
          filter === "unread"
            ? sql`count(*) FILTER (WHERE read_at IS NULL) > 0`
            : filter === "important"
              ? sql`bool_or(severity IN ('warn', 'critical'))`
              : filter === "mentions"
                ? sql`false`
                : sql`true`;
        const individualFilterCondition =
          filter === "unread"
            ? sql`${ARCP.readAt} IS NULL`
            : filter === "important"
              ? sql`${AL.severity}::text IN ('warn', 'critical')`
              : filter === "mentions"
                ? sql`${AL.eventType} = 'm36.message.mentioned'`
                : undefined;

        // The database aggregates qualified RN notification occurrences by the source-issued
        // episode UUID before applying the presentation page boundary. Only alert rows delivered
        // to this actor participate. Old rows without an episode UUID deliberately stay individual.
        const groupResult = await tx.execute(sql`
          WITH delivery_rollup AS (
            SELECT nd.alert_id,
                   min(nd.alert_category::text) AS category,
                   CASE
                     WHEN bool_and(nd.status::text IN ('delivered', 'sent', 'forwarded')) THEN 'delivered'
                     WHEN bool_and(nd.status::text = 'failed') THEN 'failed'
                     WHEN bool_or(nd.status::text IN ('delivered', 'sent', 'forwarded')) THEN 'partial'
                     ELSE 'pending'
                   END AS delivery_status
              FROM notification_delivery nd
             WHERE nd.recipient_user_id = ${userId}::uuid
             GROUP BY nd.alert_id
          ), visible AS (
            SELECT a.id, a.event_type, a.severity::text AS severity, a.payload, a.created_at,
                   ar.read_at, dr.category, dr.delivery_status,
                   a.payload->>'episodeId' AS episode_id
              FROM alert a
              JOIN delivery_rollup dr ON dr.alert_id = a.id
              LEFT JOIN alert_receipt ar
                ON ar.alert_id = a.id AND ar.recipient_user_id = ${userId}::uuid
             WHERE a.organization_id = ${orgId}::uuid
               AND a.event_type = 'm37.shift.rn_uncovered'
               AND a.payload->>'episodeId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          )
          SELECT episode_id AS "episodeId",
                 to_char(min(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "firstAt",
                 to_char(max(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastAt",
                 floor(extract(epoch FROM max(created_at)) * 1000000)::text AS "sortMicros",
                 count(*)::int AS "occurrenceCount",
                 count(*) FILTER (WHERE read_at IS NULL)::int AS "unreadOccurrenceCount",
                 CASE max(CASE severity WHEN 'critical' THEN 2 WHEN 'warn' THEN 1 ELSE 0 END)
                   WHEN 2 THEN 'critical' WHEN 1 THEN 'warn' ELSE 'info' END AS severity,
                 (array_agg(payload ORDER BY created_at DESC, id DESC))[1] AS "latestPayload",
                 (array_agg(category ORDER BY created_at DESC, id DESC))[1] AS category,
                 CASE
                   WHEN bool_and(delivery_status = 'delivered') THEN 'delivered'
                   WHEN bool_and(delivery_status = 'failed') THEN 'failed'
                   WHEN bool_or(delivery_status IN ('delivered', 'partial')) THEN 'partial'
                   ELSE 'pending'
                 END AS "deliveryStatus"
            FROM visible
           GROUP BY episode_id
          HAVING ${groupCursorCondition} AND ${groupFilterCondition}
           ORDER BY max(created_at) DESC, episode_id DESC
           LIMIT ${limit + 1}
        `);
        const groupRows = (groupResult as unknown as { rows?: RnCoverageGroupRow[] }).rows ?? [];
        const groupRefs = groupRows.flatMap((row) => {
          const ref = rnCoverageEpisodeReference(row.latestPayload);
          return ref ? [ref] : [];
        });
        const groupSources = await rnCoverageEpisodesForRecipient(orgId, groupRefs);

        const rows = await tx
          .selectDistinct({
            alertId: AL.id,
            eventType: AL.eventType,
            severity: AL.severity,
            payload: AL.payload,
            createdAt: AL.createdAt,
            createdAtCursor: sql<string>`to_char(${AL.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
            sortMicros: sql<string>`floor(extract(epoch FROM ${AL.createdAt}) * 1000000)::text`,
            readAt: ARCP.readAt,
          })
          .from(AL)
          .innerJoin(ND, and(eq(ND.alertId, AL.id), eq(ND.recipientUserId, userId)))
          .leftJoin(ARCP, and(eq(ARCP.alertId, AL.id), eq(ARCP.recipientUserId, userId)))
          .where(
            and(
              eq(AL.organizationId, orgId),
              cursorCondition,
              individualFilterCondition,
              sql`NOT (${AL.eventType} = 'm37.shift.rn_uncovered' AND ${AL.payload}->>'episodeId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')`,
            ),
          )
          .orderBy(desc(AL.createdAt), desc(AL.id))
          .limit(limit + 1);
        const selectedRows = rows.slice(0, limit + 1);
        const ids = selectedRows.map((row) => row.alertId);
        const deliveryRows = ids.length
          ? await tx
              .select({ alertId: ND.alertId, category: ND.alertCategory, status: ND.status })
              .from(ND)
              .where(and(eq(ND.recipientUserId, userId), inArray(ND.alertId, ids)))
          : [];
        const deliveriesByAlert = new Map<
          string,
          { readonly category: AlertCategory; readonly statuses: string[] }
        >();
        for (const delivery of deliveryRows) {
          const prior = deliveriesByAlert.get(delivery.alertId);
          if (prior) prior.statuses.push(delivery.status);
          else
            deliveriesByAlert.set(delivery.alertId, {
              category: delivery.category,
              statuses: [delivery.status],
            });
        }

        const occurrenceById = new Map<string, AttentionOccurrence>();
        const occurrences: AttentionOccurrence[] = [];
        for (const row of selectedRows) {
          const detail = deliveriesByAlert.get(row.alertId);
          if (!detail) continue;
          const presentation = projectAlertInboxPresentation(row.payload, detail.category);
          const occurrence: AttentionOccurrence = {
            organizationId: orgId,
            recipientUserId: userId,
            technicalEventId: row.alertId,
            eventType: row.eventType,
            severity: row.severity,
            summary: presentation.summary,
            deepLink: presentation.deepLink,
            createdAt: row.createdAtCursor,
            readAt: iso(row.readAt),
            businessIdentity: null,
          };
          occurrences.push(occurrence);
          occurrenceById.set(row.alertId, occurrence);
        }
        // Unqualified events and historical RN rows without an M37 episode UUID retain individual
        // presentation. Qualified RN episodes were aggregated in SQL above, before either page slice.
        const projection = projectAttentionOccurrences(occurrences, {
          // `system_locked` here means tenants cannot weaken M36's delivery rule. It is not a
          // prohibition on this read-only attention grouping; M37 still owns all clinical gates.
          isProtectedWorkflow: (eventType) =>
            eventType !== "m37.shift.rn_uncovered" && isSystemLockedEventType(eventType),
        });
        const individualItems = projection.items.map((projected) => {
          const source = occurrenceById.get(projected.technicalEventId ?? projected.id)!;
          const delivery = deliveriesByAlert.get(source.technicalEventId)!;
          return {
            ...projected,
            category: delivery.category,
            deliveryStatus: aggregateDeliveryStatus(delivery.statuses),
            createdAt: new Date(source.createdAt).toISOString(),
            cursorCreatedAt: source.createdAt,
            sortMicros: BigInt(
              selectedRows.find((row) => row.alertId === source.technicalEventId)?.sortMicros ??
                "0",
            ),
          };
        });
        const groupedItems = groupRows.map((row) => ({
          ...rnCoverageGroupItem(
            row,
            groupSources.episodes.get(
              rnCoverageEpisodeReference(row.latestPayload)?.episodeId ?? "",
            ),
          ),
          cursorCreatedAt: String(row.lastAt),
          sortMicros: BigInt(row.sortMicros ?? "0"),
        }));
        const candidates = [...individualItems, ...groupedItems].sort((left, right) => {
          if (left.sortMicros !== right.sortMicros)
            return left.sortMicros > right.sortMicros ? -1 : 1;
          return right.id.localeCompare(left.id);
        });
        const hasMore = candidates.length > limit;
        const items = (hasMore ? candidates.slice(0, limit) : candidates).map(
          ({ sortMicros: _sortMicros, cursorCreatedAt: _cursorCreatedAt, ...item }) => item,
        );
        const last = candidates[limit - 1];
        return {
          items,
          nextAnchor: hasMore && last ? { createdAt: last.cursorCreatedAt, id: last.id } : null,
          hasMore,
        };
      });
    },

    async attentionItem(orgId, userId, attentionId): Promise<AttentionInboxItem> {
      const episodeId = rnEpisodeIdFromAttentionId(attentionId);
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        if (episodeId) {
          const result = await tx.execute(sql`
            WITH delivery_rollup AS (
              SELECT nd.alert_id,
                     min(nd.alert_category::text) AS category,
                     CASE
                       WHEN bool_and(nd.status::text IN ('delivered', 'sent', 'forwarded')) THEN 'delivered'
                       WHEN bool_and(nd.status::text = 'failed') THEN 'failed'
                       WHEN bool_or(nd.status::text IN ('delivered', 'sent', 'forwarded')) THEN 'partial'
                       ELSE 'pending'
                     END AS delivery_status
                FROM notification_delivery nd
               WHERE nd.recipient_user_id = ${userId}::uuid
               GROUP BY nd.alert_id
            )
            SELECT to_char(min(a.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "firstAt",
                   to_char(max(a.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastAt",
                   count(*)::int AS "occurrenceCount",
                   count(*) FILTER (WHERE ar.alert_id IS NULL)::int AS "unreadOccurrenceCount",
                   CASE max(CASE a.severity::text WHEN 'critical' THEN 2 WHEN 'warn' THEN 1 ELSE 0 END)
                     WHEN 2 THEN 'critical' WHEN 1 THEN 'warn' ELSE 'info' END AS severity,
                   (array_agg(a.payload ORDER BY a.created_at DESC, a.id DESC))[1] AS "latestPayload",
                   (array_agg(dr.category ORDER BY a.created_at DESC, a.id DESC))[1] AS category,
                   CASE
                     WHEN bool_and(dr.delivery_status = 'delivered') THEN 'delivered'
                     WHEN bool_and(dr.delivery_status = 'failed') THEN 'failed'
                     WHEN bool_or(dr.delivery_status IN ('delivered', 'partial')) THEN 'partial'
                     ELSE 'pending'
                   END AS "deliveryStatus"
              FROM alert a
              JOIN delivery_rollup dr ON dr.alert_id = a.id
              LEFT JOIN alert_receipt ar
                ON ar.alert_id = a.id AND ar.recipient_user_id = ${userId}::uuid
             WHERE a.organization_id = ${orgId}::uuid
               AND a.event_type = 'm37.shift.rn_uncovered'
               AND a.payload->>'episodeId' = ${episodeId}
          `);
          const rows = (result as unknown as { rows?: RnCoverageGroupRow[] }).rows ?? [];
          const row = rows[0];
          if (row && Number(row.occurrenceCount) > 0) {
            const ref = rnCoverageEpisodeReference(row.latestPayload);
            const source = ref
              ? await rnCoverageEpisodesForRecipient(orgId, [ref])
              : { available: false, episodes: new Map<string, RnCoverageEpisodeProjection>() };
            return rnCoverageGroupItem(row, source.episodes.get(episodeId));
          }
        }

        if (!UUID_PATTERN.test(attentionId)) throw new NotFoundError("attention", attentionId);
        const rows = await tx
          .selectDistinct({
            alertId: AL.id,
            eventType: AL.eventType,
            severity: AL.severity,
            payload: AL.payload,
            createdAt: sql<string>`${AL.createdAt}::text`,
            readAt: ARCP.readAt,
            category: ND.alertCategory,
            deliveryStatus: ND.status,
          })
          .from(AL)
          .innerJoin(ND, and(eq(ND.alertId, AL.id), eq(ND.recipientUserId, userId)))
          .leftJoin(ARCP, and(eq(ARCP.alertId, AL.id), eq(ARCP.recipientUserId, userId)))
          .where(and(eq(AL.organizationId, orgId), eq(AL.id, attentionId)))
          .limit(20);
        if (rows.length === 0) throw new NotFoundError("attention", attentionId);
        const first = rows[0]!;
        const presentation = projectAlertInboxPresentation(first.payload, first.category);
        const projected = projectAttentionOccurrences(
          [
            {
              organizationId: orgId,
              recipientUserId: userId,
              technicalEventId: first.alertId,
              eventType: first.eventType,
              severity: first.severity,
              summary: presentation.summary,
              deepLink: presentation.deepLink,
              createdAt: first.createdAt,
              readAt: iso(first.readAt),
              businessIdentity: null,
            },
          ],
          { isProtectedWorkflow: isSystemLockedEventType },
        ).items[0]!;
        return {
          ...projected,
          category: first.category,
          deliveryStatus: aggregateDeliveryStatus(rows.map((row) => row.deliveryStatus)),
          createdAt: new Date(first.createdAt).toISOString(),
        };
      });
    },

    async attentionHistory(orgId, userId, attentionId, input): Promise<AttentionHistoryPage> {
      const episodeId = rnEpisodeIdFromAttentionId(attentionId);
      if (!episodeId) throw new NotFoundError("attention", attentionId);
      const limit = Math.max(1, Math.min(100, Math.floor(input.limit)));
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const groupVisibility = await tx.execute(sql`
          SELECT 1 FROM alert a
           WHERE a.organization_id = ${orgId}::uuid
             AND a.event_type = 'm37.shift.rn_uncovered'
             AND a.payload->>'episodeId' = ${episodeId}
             AND EXISTS (
               SELECT 1 FROM notification_delivery nd
                WHERE nd.alert_id = a.id AND nd.recipient_user_id = ${userId}::uuid
             )
           LIMIT 1
        `);
        const isGroup =
          ((groupVisibility as unknown as { rows?: unknown[] }).rows ?? []).length > 0;
        if (!isGroup) {
          const [row] = await tx
            .selectDistinct({
              alertId: AL.id,
              eventType: AL.eventType,
              severity: AL.severity,
              payload: AL.payload,
              createdAt: sql<string>`to_char(${AL.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
              readAt: ARCP.readAt,
              category: ND.alertCategory,
            })
            .from(AL)
            .innerJoin(ND, and(eq(ND.alertId, AL.id), eq(ND.recipientUserId, userId)))
            .leftJoin(ARCP, and(eq(ARCP.alertId, AL.id), eq(ARCP.recipientUserId, userId)))
            .where(and(eq(AL.organizationId, orgId), eq(AL.id, episodeId)))
            .limit(1);
          if (!row) throw new NotFoundError("attention", attentionId);
          const presentation = projectAlertInboxPresentation(row.payload, row.category);
          return {
            occurrences: input.after
              ? []
              : [
                  {
                    alertId: row.alertId,
                    eventType: row.eventType,
                    severity: row.severity,
                    occurredAt: row.createdAt,
                    readAt: iso(row.readAt),
                    summary: presentation.summary,
                    deepLink: presentation.deepLink,
                    occurrenceKind: "notification" as const,
                  },
                ],
            nextAnchor: null,
            hasMore: false,
          };
        }
        const cursorCondition = input.after
          ? sql`(a.created_at < ${input.after.createdAt}::timestamptz OR (a.created_at = ${input.after.createdAt}::timestamptz AND a.id::text < ${input.after.id}))`
          : sql`true`;
        const result = await tx.execute(sql`
          WITH delivery_rollup AS (
            SELECT nd.alert_id,
                   min(nd.alert_category::text) AS category,
                   CASE
                     WHEN bool_and(nd.status::text IN ('delivered', 'sent', 'forwarded')) THEN 'delivered'
                     WHEN bool_and(nd.status::text = 'failed') THEN 'failed'
                     WHEN bool_or(nd.status::text IN ('delivered', 'sent', 'forwarded')) THEN 'partial'
                     ELSE 'pending'
                   END AS delivery_status
              FROM notification_delivery nd
             WHERE nd.recipient_user_id = ${userId}::uuid
             GROUP BY nd.alert_id
          )
          SELECT a.id AS "alertId", a.event_type AS "eventType", a.severity::text AS severity,
                 a.payload, to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
                 floor(extract(epoch FROM a.created_at) * 1000000)::text AS "sortMicros",
                 ar.read_at AS "readAt", dr.category, dr.delivery_status AS "deliveryStatus"
            FROM alert a
            JOIN delivery_rollup dr ON dr.alert_id = a.id
            LEFT JOIN alert_receipt ar
              ON ar.alert_id = a.id AND ar.recipient_user_id = ${userId}::uuid
           WHERE a.organization_id = ${orgId}::uuid
             AND a.event_type = 'm37.shift.rn_uncovered'
             AND a.payload->>'episodeId' = ${episodeId}
             AND ${cursorCondition}
           ORDER BY a.created_at DESC, a.id DESC
           LIMIT ${limit + 1}
        `);
        type HistoryDbRow = {
          alertId: string;
          eventType: string;
          severity: AlertSeverity;
          payload: Record<string, unknown>;
          createdAt: string | Date;
          sortMicros: string;
          readAt: Date | null;
        };
        const rows = (result as unknown as { rows?: HistoryDbRow[] }).rows ?? [];
        if (rows.length === 0 && !input.after) throw new NotFoundError("attention", attentionId);
        const hasMore = rows.length > limit;
        const selected = hasMore ? rows.slice(0, limit) : rows;
        const occurrences = selected.map((row) => {
          const delivery = projectAlertInboxPresentation(row.payload, "clinical_urgent");
          return {
            alertId: row.alertId,
            eventType: row.eventType,
            severity: row.severity,
            occurredAt: new Date(row.createdAt).toISOString(),
            readAt: iso(row.readAt),
            summary: delivery.summary,
            deepLink: delivery.deepLink,
            occurrenceKind: "notification" as const,
            sortMicros: BigInt(row.sortMicros),
          };
        });
        const last = selected.at(-1);
        return {
          occurrences: occurrences.map(({ sortMicros: _sortMicros, ...occurrence }) => occurrence),
          nextAnchor:
            hasMore && last ? { createdAt: String(last.createdAt), id: last.alertId } : null,
          hasMore,
        };
      });
    },

    async markAttentionRead(orgId, userId, attentionId): Promise<void> {
      const episodeId = rnEpisodeIdFromAttentionId(attentionId);
      if (!episodeId) throw new NotFoundError("attention", attentionId);
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        const groupVisibility = await tx.execute(sql`
          SELECT 1 FROM alert a
           WHERE a.organization_id = ${orgId}::uuid
             AND a.event_type = 'm37.shift.rn_uncovered'
             AND a.payload->>'episodeId' = ${episodeId}
             AND EXISTS (
               SELECT 1 FROM notification_delivery nd
                WHERE nd.alert_id = a.id AND nd.recipient_user_id = ${userId}::uuid
             )
           LIMIT 1
        `);
        const isGroup =
          ((groupVisibility as unknown as { rows?: unknown[] }).rows ?? []).length > 0;
        const target = isGroup
          ? sql`a.event_type = 'm37.shift.rn_uncovered' AND a.payload->>'episodeId' = ${episodeId}`
          : sql`a.id = ${episodeId}::uuid`;
        // A single INSERT…SELECT is the snapshot boundary. Rows committed after this statement's
        // snapshot remain unread; only this recipient's routed alert occurrences are captured.
        const result = await tx.execute(sql`
          INSERT INTO alert_receipt (id, alert_id, recipient_user_id, read_at, created_at)
          SELECT gen_random_uuid(), a.id, ${userId}::uuid, statement_timestamp(), statement_timestamp()
            FROM alert a
           WHERE a.organization_id = ${orgId}::uuid
             AND ${target}
             AND a.created_at <= statement_timestamp()
             AND EXISTS (
               SELECT 1 FROM notification_delivery nd
                WHERE nd.alert_id = a.id AND nd.recipient_user_id = ${userId}::uuid
             )
          ON CONFLICT (alert_id, recipient_user_id) DO NOTHING
          RETURNING alert_id
        `);
        const rows = (result as unknown as { rows?: { alert_id: string }[] }).rows ?? [];
        if (rows.length === 0) {
          const visible = await tx.execute(sql`
            SELECT 1 FROM alert a
             WHERE a.organization_id = ${orgId}::uuid
               AND ${target}
               AND EXISTS (
                 SELECT 1 FROM notification_delivery nd
                  WHERE nd.alert_id = a.id AND nd.recipient_user_id = ${userId}::uuid
               )
             LIMIT 1
          `);
          if (((visible as unknown as { rows?: unknown[] }).rows ?? []).length === 0)
            throw new NotFoundError("attention", attentionId);
        }
      });
    },

    async attentionCounters(orgId, userId): Promise<AttentionCounters> {
      const { row, rnRefs } = await withOrgContext(
        db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [row] = await tx
            .select({
              unreadPresentationItems: sql<number>`count(distinct CASE
              WHEN ${AL.eventType} = 'm37.shift.rn_uncovered'
               AND ${AL.payload}->>'episodeId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN 'episode:' || (${AL.payload}->>'episodeId')
              ELSE ${AL.id}::text END)::int`,
              unreadOccurrences: sql<number>`count(distinct ${AL.id})::int`,
            })
            .from(AL)
            .innerJoin(ND, and(eq(ND.alertId, AL.id), eq(ND.recipientUserId, userId)))
            .leftJoin(ARCP, and(eq(ARCP.alertId, AL.id), eq(ARCP.recipientUserId, userId)))
            .where(and(eq(AL.organizationId, orgId), isNull(ARCP.alertId)));
          const rnRefsResult = await tx.execute(sql`
          SELECT DISTINCT a.payload->>'episodeId' AS "episodeId",
                          a.payload->>'unitId' AS "unitId"
            FROM alert a
            JOIN notification_delivery nd
              ON nd.alert_id = a.id AND nd.recipient_user_id = ${userId}::uuid
           WHERE a.organization_id = ${orgId}::uuid
             AND a.event_type = 'm37.shift.rn_uncovered'
             AND a.payload->>'episodeId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             AND a.payload->>'unitId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        `);
          const rnRefs =
            (rnRefsResult as unknown as { rows?: RnCoverageEpisodeReference[] }).rows ?? [];
          return { row, rnRefs };
        },
      );
      const rnSource = await rnCoverageEpisodesForRecipient(orgId, rnRefs);
      const unsupported = {
        status: "unsupported" as const,
        value: null,
        reason: "no_qualified_source" as const,
      };
      const rnCoverageActiveConditions = countVerifiedRnCoverageEpisodes(rnSource.available, [
        ...rnSource.episodes.values(),
      ]);
      return {
        unreadPresentationItems: {
          status: "available",
          value: row?.unreadPresentationItems ?? 0,
        },
        unreadOccurrences: { status: "available", value: row?.unreadOccurrences ?? 0 },
        // These dimensions remain unsupported as global totals. RN-only coverage is reported separately.
        activePersistentConditions: unsupported,
        activeCriticalConditions: unsupported,
        rnCoverageActiveConditions,
        outstandingAcknowledgments: unsupported,
        actionableWork: unsupported,
      };
    },

    async markAlertRead(orgId, userId, alertId): Promise<void> {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        // The alert must belong to this organization and must actually have
        // been delivered/routed to this actor. This avoids allowing an actor
        // to create receipts for arbitrary alert ids.
        const eligible = await tx
          .select({ alertId: AL.id })
          .from(ND)
          .innerJoin(AL, eq(AL.id, ND.alertId))
          .where(
            and(eq(AL.id, alertId), eq(AL.organizationId, orgId), eq(ND.recipientUserId, userId)),
          )
          .limit(1);

        if (!eligible[0]) {
          throw new NotFoundError("alert", alertId);
        }

        await tx
          .insert(ARCP)
          .values({
            alertId,
            recipientUserId: userId,
            readAt: new Date(),
          })
          .onConflictDoNothing({
            target: [ARCP.alertId, ARCP.recipientUserId],
          });
      });
    },

    async markAllAlertsRead(orgId, userId): Promise<void> {
      return withOrgContext(db, { organizationId: orgId, userId }, async (tx) => {
        // The INSERT…SELECT is one bounded database snapshot: future arrivals stay unread and no
        // unbounded recipient history is materialized in the application process.
        await tx.execute(sql`
          INSERT INTO alert_receipt (id, alert_id, recipient_user_id, read_at, created_at)
          SELECT gen_random_uuid(), a.id, ${userId}::uuid, statement_timestamp(), statement_timestamp()
            FROM alert a
           WHERE a.organization_id = ${orgId}::uuid
             AND a.created_at <= statement_timestamp()
             AND EXISTS (
               SELECT 1 FROM notification_delivery nd
                WHERE nd.alert_id = a.id AND nd.recipient_user_id = ${userId}::uuid
             )
             AND NOT EXISTS (
               SELECT 1 FROM alert_receipt ar
                WHERE ar.alert_id = a.id AND ar.recipient_user_id = ${userId}::uuid
             )
          ON CONFLICT (alert_id, recipient_user_id) DO NOTHING
        `);
      });
    },

    async listAlertRules(orgId): Promise<AlertRuleView[]> {
      return withOrgContext(db, { organizationId: orgId, userId: "" }, async (tx) => {
        // §7.4 alert_rule_read: platform defaults (org IS NULL) are read-all; own-org rows are the
        // tenant's overrides. Merge by event_type — the org override wins over the platform default.
        const rows = await tx
          .select()
          .from(AR)
          .where(or(isNull(AR.organizationId), eq(AR.organizationId, orgId)));
        const byEvent = new Map<string, AlertRuleView>();
        for (const r of rows)
          if (r.organizationId === null) byEvent.set(r.eventType, toRuleView(r));
        for (const r of rows)
          if (r.organizationId !== null) byEvent.set(r.eventType, toRuleView(r));
        return [...byEvent.values()];
      });
    },

    // --- enable/disable/override: clone a platform default into an org-scoped row on first edit --
    async patchAlertRule(orgId, input) {
      if (
        input.patch.recipientResolver !== undefined &&
        !RECIPIENT_RESOLVERS.includes(input.patch.recipientResolver)
      ) {
        throw new ChartWardenError("INVALID_RESOLVER", "unknown recipient resolver", 422);
      }
      return withOrgContext(db, { organizationId: orgId, userId: "" }, async (tx) => {
        // The patch targets a rule visible to this tenant: a platform default (org IS NULL) or the
        // tenant's own override. §7.4: a system_locked rule can never be disabled.
        const baseRows = (await tx
          .select()
          .from(AR)
          .where(
            and(
              eq(AR.id, input.ruleId),
              or(isNull(AR.organizationId), eq(AR.organizationId, orgId)),
            ),
          )
          .limit(1)) as Array<typeof AR.$inferSelect>;
        const base = baseRows[0];
        if (!base) throw new NotFoundError("alert rule", input.ruleId);
        // GAP-102: a system_locked rule may only be tightened (spec §7.4 / D11) — refused here with a
        // named 4xx before any row is written; migration 0334's trigger is the DB backstop.
        assertLockedRulePatchAllowed(base.eventType, input.patch);

        const severityFloor = input.patch.severityFloor ?? (base.severityFloor as AlertSeverity);
        const recipientResolver =
          input.patch.recipientResolver ?? (base.recipientResolver as AlertRecipientResolver);
        const enabled = input.patch.enabled ?? base.enabled;
        // Migration 0334's trigger rejects an UNLOCKED tenant row for an event whose platform rule is
        // locked, so a legacy clone (written before the event was locked, e.g. m3.breakglass.invoked) is
        // promoted on edit — judged against the platform seed, never the clone's own flag.
        const systemLocked = base.systemLocked || isSystemLockedEventType(base.eventType);

        // One override per (org, event_type): update the existing org row if present, else clone the
        // base into a new org-scoped row. (When `base` is already the org row, this updates it.)
        const ownRows = (await tx
          .select({ id: AR.id, channelsOverride: AR.channelsOverride })
          .from(AR)
          .where(and(eq(AR.organizationId, orgId), eq(AR.eventType, base.eventType)))
          .limit(1)) as Array<{ id: string; channelsOverride: string[] | null }>;
        let row: typeof AR.$inferSelect;
        if (ownRows[0]) {
          // A weak legacy clone (reduced/NULL channels, different resolver_args) is not touched by the
          // patch fields yet still trips migration 0334's trigger on any UPDATE — so a locked event's
          // update also restores resolver_args and a channels superset of the platform floor.
          const lockedFloor = systemLocked
            ? await loadLockedFloor(tx, base.eventType, ownRows[0].channelsOverride)
            : {};
          const updated = (await tx
            .update(AR)
            .set({
              severityFloor,
              recipientResolver,
              enabled,
              systemLocked,
              ...lockedFloor,
              updatedAt: new Date(),
            })
            .where(eq(AR.id, ownRows[0].id))
            .returning()) as Array<typeof AR.$inferSelect>;
          row = updated[0]!;
        } else {
          const inserted = (await tx
            .insert(AR)
            .values({
              organizationId: orgId,
              eventType: base.eventType,
              category: base.category,
              severityFloor,
              recipientResolver,
              resolverArgs: base.resolverArgs,
              channelsOverride: base.channelsOverride,
              systemLocked,
              enabled,
            })
            .returning()) as Array<typeof AR.$inferSelect>;
          row = inserted[0]!;
        }
        return toRuleView(row);
      });
    },
  };
}

/**
 * For a system_locked event type: the `resolverArgs` + `channelsOverride` an org row must carry to satisfy
 * migration 0334 — the platform row's resolver_args and a SUPERSET of its channels (the clone's extra
 * channels are kept; a NULL clone takes the platform list). Reads the platform floor row the way the
 * emitter does, falling back to the seed if the row is absent. Empty object when there is no floor.
 */
async function loadLockedFloor(
  tx: Pick<DbClient, "select">,
  eventType: string,
  cloneChannels: readonly string[] | null,
): Promise<{ resolverArgs?: unknown; channelsOverride?: string[] | null }> {
  const rows = (await tx
    .select()
    .from(AR)
    .where(and(isNull(AR.organizationId), eq(AR.eventType, eventType), eq(AR.systemLocked, true)))
    .limit(1)) as Array<typeof AR.$inferSelect>;
  const seed = PLATFORM_DEFAULT_ALERT_RULES.find((r) => r.eventType === eventType);
  const floor = rows[0] ?? seed;
  if (!floor) return {};
  const platformChannels = (floor.channelsOverride ?? null) as readonly string[] | null;
  if (platformChannels === null) return { resolverArgs: floor.resolverArgs };
  const merged = [...new Set([...(cloneChannels ?? []), ...platformChannels])];
  return { resolverArgs: floor.resolverArgs, channelsOverride: merged };
}
