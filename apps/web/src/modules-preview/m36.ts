// Dev-only Messaging workspace preview. All names, identifiers, and messages below are synthetic.
import type { AckRequestDto } from "@chartwarden/types";
import type {
  ChannelSummary,
  Message,
  PatientHeaderInfo,
} from "../modules/36-messaging/messaging-types";
import { messagingScreens } from "../modules/36-messaging/screens";
import type { Fixtures, MockRequest } from "./mock-client";
import type { ModulePreview } from "./types";

const CHANNEL_ID = "36363636-3636-4363-8363-363636363636";
const PATIENT_ID = "36363636-0000-4000-8000-000000000001";
const MESSAGE_ID = "36363636-0000-4000-8000-000000000101";
const REQUEST_ID = "36363636-0000-4000-8000-000000000201";
const now = Date.now();
const iso = (offsetMinutes: number): string => new Date(now + offsetMinutes * 60_000).toISOString();

const patient: PatientHeaderInfo = {
  id: PATIENT_ID,
  mrn: "TEST-0001",
  firstName: "Jane",
  lastName: "Testpatient",
};

const channels: ChannelSummary[] = [
  {
    channelId: CHANNEL_ID,
    kind: "care_team",
    title: "Jane Testpatient",
    subjectId: PATIENT_ID,
    archivedAt: null,
    unreadCount: 0,
    mentionCount: 0,
    participantRoles: ["RN", "Social worker", "Physician"],
    lastActivityAt: iso(-4),
    lastMessage: {
      messageId: "36363636-0000-4000-8000-000000000103",
      preview:
        "Please review the updated care instructions and confirm who will handle the follow-up.",
      createdAt: iso(-4),
      authorDisplayName: "Jamie Testclinician",
    },
  },
  {
    channelId: "36363636-3636-4363-8363-363636363637",
    kind: "group",
    title: "Weekend Coordination · Preview",
    subjectId: null,
    archivedAt: null,
    unreadCount: 0,
    mentionCount: 0,
    participantRoles: ["RN", "On-call"],
    lastActivityAt: iso(-20),
    lastMessage: null,
  },
  ...[
    [
      "36363636-3636-4363-8363-363636363638",
      "Coverage Desk · Preview",
      -12,
      "Shift handoff is ready.",
    ],
    [
      "36363636-3636-4363-8363-363636363639",
      "Admissions Handoff · Preview",
      -35,
      "Referral review is complete.",
    ],
    ["36363636-3636-4363-8363-363636363640", "RN Team · Preview", -58, "Team update posted."],
    [
      "36363636-3636-4363-8363-363636363641",
      "Social Work Team · Preview",
      -86,
      "Family meeting notes are ready.",
    ],
    [
      "36363636-3636-4363-8363-363636363642",
      "Care Coordination · Preview",
      -110,
      "Follow-up is on the schedule.",
    ],
  ].map(
    ([channelId, title, offset, preview]): ChannelSummary => ({
      channelId: channelId as string,
      kind: "group",
      title: title as string,
      subjectId: null,
      archivedAt: null,
      unreadCount: 0,
      mentionCount: 0,
      participantRoles: ["RN", "Care team"],
      lastActivityAt: iso(Number(offset)),
      lastMessage: {
        messageId: `${channelId}-message`,
        preview: preview as string,
        createdAt: iso(Number(offset)),
        authorDisplayName: "Alex Testnurse",
      },
    }),
  ),
];

const messages: Message[] = [
  {
    messageId: MESSAGE_ID,
    channelId: CHANNEL_ID,
    authorUserId: "36363636-0000-4000-8000-000000000301",
    authorDisplayName: "Alex Testnurse",
    body: "The visit summary is ready for the team to review.\n\nPlease add any follow-up items before the next huddle.",
    bodyKind: "plain",
    createdAt: iso(-8),
    parentMessageId: null,
    references: [],
  },
  {
    messageId: "36363636-0000-4000-8000-000000000102",
    channelId: CHANNEL_ID,
    authorUserId: "36363636-0000-4000-8000-000000000303",
    authorDisplayName: "Alex Testnurse",
    body: "A change needs prompt clinical review. Please use the existing urgent workflow to coordinate follow-up.",
    bodyKind: "plain",
    createdAt: iso(-5),
    parentMessageId: null,
    urgency: "urgent",
    references: [],
  },
  {
    messageId: "36363636-0000-4000-8000-000000000103",
    channelId: CHANNEL_ID,
    authorUserId: "36363636-0000-4000-8000-000000000302",
    authorDisplayName: "Jamie Testclinician",
    body: "Please review the updated care instructions and confirm who will handle the follow-up.",
    bodyKind: "plain",
    createdAt: iso(-4),
    parentMessageId: null,
    references: [],
  },
];

const responseRequest: AckRequestDto = {
  id: REQUEST_ID,
  message_id: messages[2]!.messageId,
  channel_id: CHANNEL_ID,
  patient_id: PATIENT_ID,
  ack_class: "important",
  addressed_role: null,
  status: "pending",
  requester_user_id: "36363636-0000-4000-8000-000000000302",
  assigned_user_id: "36363636-0000-4000-8000-000000000399",
  requested_at: iso(-4),
  window_started_at: iso(-4),
  deadline_at: iso(56),
  current_tier: 0,
  acknowledged_at: null,
  acknowledged_by_user_id: null,
  resolved_at: null,
  cancelled_at: null,
  version: 1,
  viewer_actions: { can_acknowledge: false, can_reassign: false, can_resolve: false },
};

const fixtures: Fixtures = {
  "/api/v1/messaging/channels": { channels },
  "/api/v1/patients/{id}": patient,
  "/api/v1/messaging/channels/{id}/messages": ({ params }: MockRequest) =>
    params?.path?.id === CHANNEL_ID
      ? { messages, nextCursor: null }
      : { messages: [], nextCursor: null },
  "/api/v1/messaging/channels/{id}/pins": { pins: [] },
  "/api/v1/messaging/channels/{id}/snooze": {
    channel_id: CHANNEL_ID,
    snoozable: true,
    snoozed_until: null,
  },
  "/api/v1/messaging/channels/{id}/escalations": { requests: [responseRequest] },
  "/api/v1/messaging/patients/{patientId}/context": {
    tiles: {
      status: {
        state: "ok",
        as_of: iso(-1),
        data: { status: "active" },
        link: `/patients/${PATIENT_ID}`,
      },
      care_team: {
        state: "ok",
        as_of: iso(-1),
        data: { member_count: 4 },
        link: `/patients/${PATIENT_ID}`,
      },
      allergies: {
        state: "ok",
        as_of: iso(-1),
        data: { entries: [] },
        link: `/patients/${PATIENT_ID}`,
      },
    },
  },
  "/api/v1/messaging/channels/{id}/idg-discussions": { discussions: [] },
  "/api/v1/messaging/tasks": { enabled: false, tasks: [] },
  "/api/v1/messaging/review-items": { enabled: false, items: [] },
  "/api/v1/attention/counters": {
    unreadPresentationItems: { status: "available", value: 0 },
    unreadOccurrences: { status: "available", value: 0 },
    activePersistentConditions: { status: "available", value: 0 },
    activeCriticalConditions: { status: "available", value: 0 },
    outstandingAcknowledgments: { status: "available", value: 0 },
    actionableWork: { status: "available", value: 0 },
  },
  "/api/v1/attention": { items: [], next_cursor: null, has_more: false },
  "/api/v1/encounters/closure-status": {
    mode: "warn",
    thresholdHours: 24,
    verdict: "warn",
    stage: "overdue",
    encounterId: "36363636-0000-4000-8000-000000000401",
    patientId: PATIENT_ID,
    encounterStatus: "draft",
    deadlineAt: iso(-25 * 60),
    hoursOverdue: 1,
    overdueCount: 1,
    overrideExpiresAt: null,
  },
};

export const preview36: ModulePreview = {
  screens: messagingScreens,
  fixtures,
  start: `/messaging?channelId=${CHANNEL_ID}`,
  extraPermissions: [],
  permissions: ["messaging.read", "messaging.send", "encounter.author"],
  actorName: "Jordan Testclinician",
  organizationName: "Example Hospice",
  useAppShell: true,
};
