import { describe, expect, it } from "vitest";
import {
  ATTENTION_BEHAVIOR_POLICIES,
  type AttentionBehaviorPolicy,
  type AttentionOccurrence,
  createAttentionPolicyRegistry,
  resolveAttentionPolicy,
} from "./attention-policy";
import {
  type AttentionGroupIdentity,
  applyAttentionReadSnapshot,
  captureAttentionReadSnapshot,
  pageAttentionHistory,
  paginateAttentionProjection,
  projectAttentionOccurrences,
} from "./attention-projection";

const GROUPED_TEST_POLICY: AttentionBehaviorPolicy = {
  eventType: "synthetic.coverage.repeat",
  qualification: "qualified",
  semantics: ["persistent_condition"],
  grouping: {
    kind: "grouped",
    sourceOwner: "synthetic-fixture",
    requiresEpisodeIdentity: true,
    scope: "recipient",
  },
  readState: "group_snapshot",
  lifecycle: { kind: "unavailable" },
  acknowledgment: "unknown",
  priority: { kind: "unassigned" },
  actionOwnership: { kind: "domain", owner: "synthetic-fixture" },
  safety: { protectedWorkflow: false, groupingAllowed: true },
};

const registry = createAttentionPolicyRegistry([GROUPED_TEST_POLICY]);

function occurrence(
  index: number,
  overrides: Partial<AttentionOccurrence> = {},
): AttentionOccurrence {
  const hour = String(Math.floor(index / 60)).padStart(2, "0");
  const minute = String(index % 60).padStart(2, "0");
  return {
    organizationId: "org-synthetic-a",
    recipientUserId: "user-synthetic-a",
    technicalEventId: `event-${String(index).padStart(4, "0")}`,
    eventType: "synthetic.coverage.repeat",
    severity: index % 7 === 0 ? "critical" : "warn",
    summary: "Synthetic coverage reminder",
    deepLink: "/synthetic/coverage",
    createdAt: `2026-01-01T${hour}:${minute}:00.000Z`,
    readAt: index % 3 === 0 ? "2026-01-01T00:00:00.000Z" : null,
    businessIdentity: {
      sourceId: "watchdog-unit-1",
      subjectId: "synthetic-unit-1",
      episodeId: "synthetic-episode-1",
      authorizationScope: "synthetic-location-1",
    },
    ...overrides,
  };
}

function opaqueSyntheticId(identity: AttentionGroupIdentity) {
  const parts = [
    identity.organizationId,
    identity.recipientUserId,
    identity.eventType,
    identity.businessIdentity.sourceId,
    identity.businessIdentity.subjectId,
    identity.businessIdentity.episodeId ?? "no-episode",
    identity.businessIdentity.authorizationScope,
  ];
  return `synthetic-group-${parts.map(encodeURIComponent).join("-")}`;
}

describe("attention behavior registry", () => {
  it("keeps D7 initial pages critical, source-actionable, unavailable, and individual", () => {
    const policy = resolveAttentionPolicy(
      "m19.triage.mandatory_escalation_triggered",
      ATTENTION_BEHAVIOR_POLICIES,
    );
    expect(policy).toMatchObject({
      qualification: "qualified",
      semantics: ["action_required", "emergency"],
      grouping: { kind: "individual" },
      readState: "per_occurrence",
      lifecycle: { kind: "unavailable" },
      acknowledgment: "required",
      priority: { kind: "fixed", value: "critical" },
      actionOwnership: { kind: "domain", owner: "m19" },
      safety: { protectedWorkflow: true, groupingAllowed: false },
    });

    const sourceEvent = occurrence(1, {
      eventType: "m19.triage.mandatory_escalation_triggered",
      severity: "critical",
      summary: "A mandatory triage protocol requires attention.",
    });
    const projection = projectAttentionOccurrences(
      [
        sourceEvent,
        {
          ...sourceEvent,
          technicalEventId: "event-0002",
          createdAt: "2026-01-01T00:02:00.000Z",
        },
      ],
      { policies: ATTENTION_BEHAVIOR_POLICIES, isProtectedWorkflow: () => true },
    );
    expect(projection.items).toHaveLength(2);
    expect(projection.items.every((item) => item.presentationKind === "individual")).toBe(true);
    expect(projection.items.every((item) => item.lifecycle.state === "unavailable")).toBe(true);
  });
  it("keeps mandatory M19 SLA alerts individual and leaves lifecycle and response in M19", () => {
    const policy = resolveAttentionPolicy(
      "m19.triage.mandatory_escalation_sla_breached",
      ATTENTION_BEHAVIOR_POLICIES,
    );
    expect(policy).toMatchObject({
      qualification: "qualified",
      semantics: ["action_required", "acknowledgment_required"],
      grouping: { kind: "individual" },
      readState: "per_occurrence",
      lifecycle: { kind: "unavailable" },
      acknowledgment: "required",
      priority: { kind: "fixed", value: "critical" },
      actionOwnership: { kind: "domain", owner: "m19" },
      safety: { protectedWorkflow: true, groupingAllowed: false },
    });
  });

  it("keeps every M20 SOS occurrence individual and separates read state from source lifecycle", () => {
    for (const eventType of [
      "m20.safety.sos_alert_raised",
      "m20.safety.sos_alert_escalated",
      "m20.safety.sos_terminus_reached",
      "m20.safety.sos_alert_acknowledged",
      "m20.safety.sos_alert_resolved",
    ]) {
      const policy = resolveAttentionPolicy(eventType, ATTENTION_BEHAVIOR_POLICIES, true);
      expect(policy).toMatchObject({
        qualification: "qualified",
        grouping: { kind: "individual" },
        readState: "per_occurrence",
        lifecycle: { kind: "unavailable" },
        acknowledgment: "unknown",
        actionOwnership: { kind: "none" },
        safety: { protectedWorkflow: true, groupingAllowed: false },
      });
    }
    expect(
      resolveAttentionPolicy("m20.safety.sos_alert_raised", ATTENTION_BEHAVIOR_POLICIES),
    ).toMatchObject({ semantics: ["emergency"], priority: { value: "critical" } });
    expect(
      resolveAttentionPolicy("m20.safety.sos_alert_resolved", ATTENTION_BEHAVIOR_POLICIES),
    ).toMatchObject({ semantics: ["informational"], priority: { value: "normal" } });
  });

  it("qualifies only episode-identified RN coverage reminders", () => {
    const rnEvent = (id: string, episodeId: string | null) =>
      occurrence(1, {
        eventType: "m37.shift.rn_uncovered",
        technicalEventId: id,
        severity: "critical",
        businessIdentity: {
          sourceId: "m37",
          subjectId: "unit-1",
          episodeId,
          authorizationScope: "recipient-delivery",
        },
      });
    const grouped = projectAttentionOccurrences(
      [rnEvent("rn-alert-1", "650e8400-e29b-41d4-a716-446655440000")],
      {
        policies: ATTENTION_BEHAVIOR_POLICIES,
        groupPresentationId: (identity) => `rn:${identity.businessIdentity.episodeId}`,
        // The system-locked M36 delivery rule is preserved but does not prohibit read-only grouping.
        isProtectedWorkflow: (eventType) => eventType !== "m37.shift.rn_uncovered",
      },
    );
    const fallback = projectAttentionOccurrences([rnEvent("rn-alert-old", null)], {
      policies: ATTENTION_BEHAVIOR_POLICIES,
      groupPresentationId: (identity) => `rn:${identity.businessIdentity.episodeId}`,
    });

    expect(grouped.items[0]).toMatchObject({
      presentationKind: "group",
      qualification: "qualified",
      severity: "critical",
      lifecycle: { state: "unavailable", owner: "m37" },
    });
    expect(fallback.items[0]?.presentationKind).toBe("individual");
  });

  it("keeps unknown events individual without inferring semantics, lifecycle, priority, or acknowledgment", () => {
    const policy = resolveAttentionPolicy("future.unknown.event", registry);
    expect(policy).toMatchObject({
      qualification: "conservative_default",
      semantics: null,
      grouping: { kind: "individual" },
      readState: "per_occurrence",
      lifecycle: { kind: "unavailable" },
      acknowledgment: "unknown",
      priority: { kind: "unassigned" },
      safety: { groupingAllowed: false },
    });
  });

  it("rejects duplicate policies and unsafe grouped policies", () => {
    expect(() => createAttentionPolicyRegistry([GROUPED_TEST_POLICY, GROUPED_TEST_POLICY])).toThrow(
      /duplicate attention policy/,
    );
    expect(() =>
      createAttentionPolicyRegistry([
        { ...GROUPED_TEST_POLICY, safety: { protectedWorkflow: true, groupingAllowed: true } },
      ]),
    ).toThrow(/protected or non-groupable/);
  });
});

describe("attention projection", () => {
  it.each([48, 168])("groups %i qualified synthetic occurrences before paging", (count) => {
    const events = Array.from({ length: count }, (_, index) => occurrence(index));
    const projection = projectAttentionOccurrences(events, {
      policies: registry,
      groupPresentationId: opaqueSyntheticId,
    });
    const page = paginateAttentionProjection(projection, { limit: 1 });

    expect(projection.items).toHaveLength(1);
    expect(page.items).toHaveLength(1);
    expect(page.hasMore).toBe(false);
    expect(page.items[0]).toMatchObject({
      presentationKind: "group",
      occurrenceCount: count,
      unreadOccurrenceCount: events.filter((event) => event.readAt === null).length,
      isUnread: true,
      technicalEventId: null,
      lifecycle: { state: "unavailable" },
      acknowledgment: "unknown",
    });
  });

  it("keeps events with the same text separate when they are unqualified", () => {
    const events = [
      occurrence(1, { eventType: "lab.result.critical", summary: "Critical result" }),
      occurrence(2, {
        eventType: "lab.result.critical",
        summary: "Critical result",
        technicalEventId: "event-other",
      }),
    ];
    const projection = projectAttentionOccurrences(events, { policies: registry });
    expect(projection.items).toHaveLength(2);
    expect(projection.items.every((item) => item.presentationKind === "individual")).toBe(true);
  });

  it("keeps a repeated family from consuming pages of unrelated attention", () => {
    const repeated = Array.from({ length: 168 }, (_, index) => occurrence(index));
    const unrelated = Array.from({ length: 100 }, (_, index) =>
      occurrence(index + 168, {
        eventType: "unqualified.same-summary",
        technicalEventId: `unrelated-${String(index).padStart(3, "0")}`,
        summary: "Synthetic coverage reminder",
        businessIdentity: null,
      }),
    );
    const projection = projectAttentionOccurrences([...repeated, ...unrelated], {
      policies: registry,
      groupPresentationId: opaqueSyntheticId,
    });
    const pages = [];
    let afterId: string | undefined;
    do {
      const page = paginateAttentionProjection(projection, { limit: 10, afterId });
      pages.push(page);
      afterId = page.nextAfterId ?? undefined;
      if (!page.hasMore) break;
    } while (afterId);

    expect(projection.items).toHaveLength(101);
    expect(pages).toHaveLength(11);
    expect(
      projection.items.find((item) => item.presentationKind === "group")?.occurrenceCount,
    ).toBe(168);
    expect(new Set(pages.flatMap((page) => page.items.map((item) => item.id))).size).toBe(101);
  });

  it("orders microsecond timestamps before the stable technical-ID tie-breaker", () => {
    const events = [
      occurrence(1, {
        eventType: "unqualified.timestamp",
        technicalEventId: "z-earlier",
        businessIdentity: null,
        createdAt: "2026-01-01T00:00:00.000100Z",
      }),
      occurrence(2, {
        eventType: "unqualified.timestamp",
        technicalEventId: "a-later",
        businessIdentity: null,
        createdAt: "2026-01-01T00:00:00.000900Z",
      }),
      occurrence(3, {
        eventType: "unqualified.timestamp",
        technicalEventId: "z-same-time",
        businessIdentity: null,
        createdAt: "2026-01-01T00:00:00.000900Z",
      }),
    ];
    const projection = projectAttentionOccurrences(events, { policies: registry });
    const first = paginateAttentionProjection(projection, { limit: 1 });
    const second = paginateAttentionProjection(projection, {
      limit: 1,
      afterId: first.nextAfterId!,
    });

    expect(first.items[0]?.id).toBe("z-same-time");
    expect(second.items[0]?.id).toBe("a-later");
  });

  it("separates tenants, recipients, authorization scopes, subjects, and episodes", () => {
    const base = occurrence(1);
    const events = [
      base,
      occurrence(2, { businessIdentity: { ...base.businessIdentity!, subjectId: "subject-2" } }),
      occurrence(3, { businessIdentity: { ...base.businessIdentity!, episodeId: "episode-2" } }),
      occurrence(4, {
        businessIdentity: { ...base.businessIdentity!, authorizationScope: "scope-2" },
      }),
      occurrence(5, { organizationId: "org-synthetic-b" }),
      occurrence(6, { recipientUserId: "user-synthetic-b" }),
    ];
    const projection = projectAttentionOccurrences(events, {
      policies: registry,
      groupPresentationId: opaqueSyntheticId,
    });
    expect(projection.items).toHaveLength(6);
    expect(projection.items.every((item) => item.occurrenceCount === 1)).toBe(true);
  });

  it("falls back to individual presentation for missing episode identity or opaque-id failure", () => {
    const missingEpisode = occurrence(1, {
      businessIdentity: { ...occurrence(0).businessIdentity!, episodeId: null },
    });
    const first = projectAttentionOccurrences([missingEpisode], {
      policies: registry,
      groupPresentationId: opaqueSyntheticId,
    });
    const second = projectAttentionOccurrences([occurrence(2)], {
      policies: registry,
      groupPresentationId: () => {
        throw new Error("synthetic opaque-id provider failure");
      },
    });
    expect(first.items[0]?.presentationKind).toBe("individual");
    expect(second.items[0]?.presentationKind).toBe("individual");
    expect(first.groupingFallbackCount).toBe(1);
    expect(second.groupingFallbackCount).toBe(1);
  });

  it("keeps protected events individual even if a policy is grouped", () => {
    const projection = projectAttentionOccurrences([occurrence(1)], {
      policies: registry,
      groupPresentationId: opaqueSyntheticId,
      isProtectedWorkflow: () => true,
    });
    expect(projection.items[0]).toMatchObject({
      presentationKind: "individual",
      safety: { protectedWorkflow: true, groupingAllowed: false },
    });
  });

  it("keeps distinct technical events in bounded group history and read state recipient-specific", () => {
    const events = Array.from({ length: 48 }, (_, index) => occurrence(index));
    const projection = projectAttentionOccurrences(events, {
      policies: registry,
      groupPresentationId: opaqueSyntheticId,
    });
    const id = projection.items[0]!.id;
    const firstPage = pageAttentionHistory(projection, id, { limit: 10 });
    const otherRecipient = pageAttentionHistory(
      projectAttentionOccurrences(
        events.map((event) => ({ ...event, recipientUserId: "other-user" })),
        { policies: registry, groupPresentationId: opaqueSyntheticId },
      ),
      id,
      { limit: 10 },
    );
    expect(firstPage?.occurrences).toHaveLength(10);
    expect(firstPage?.hasMore).toBe(true);
    expect(new Set(firstPage?.occurrences.map((event) => event.technicalEventId)).size).toBe(10);
    expect(otherRecipient).toBeNull();
  });

  it("applies group-read snapshots only to occurrences present when the user opened the group", () => {
    const current = Array.from({ length: 48 }, (_, index) => occurrence(index, { readAt: null }));
    const projection = projectAttentionOccurrences(current, {
      policies: registry,
      groupPresentationId: opaqueSyntheticId,
    });
    const itemId = projection.items[0]!.id;
    const snapshot = captureAttentionReadSnapshot(projection, itemId, "2026-12-16T10:00:00Z")!;
    const later = occurrence(49, { technicalEventId: "later-arrival", readAt: null });
    const anotherRecipient = occurrence(50, {
      technicalEventId: "other-recipient",
      recipientUserId: "user-synthetic-b",
      readAt: null,
    });
    const updated = applyAttentionReadSnapshot(
      [...current, later, anotherRecipient],
      snapshot,
      "2026-12-16T10:01:00Z",
    );

    expect(updated.slice(0, 48).every((event) => event.readAt === "2026-12-16T10:01:00Z")).toBe(
      true,
    );
    expect(updated[48]?.readAt).toBeNull();
    expect(updated[49]?.readAt).toBeNull();
  });

  it("does not infer clinical lifecycle or acknowledgment from critical severity", () => {
    const event = occurrence(1, { eventType: "unqualified.critical", severity: "critical" });
    const projection = projectAttentionOccurrences([event], { isProtectedWorkflow: () => true });
    expect(projection.items[0]).toMatchObject({
      severity: "critical",
      lifecycle: { state: "unavailable" },
      acknowledgment: "unknown",
      priority: { kind: "unassigned" },
    });
  });
});
