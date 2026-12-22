// Test support: canned answers for the attention inbox reads (`GET /api/v1/attention*`) that the
// shell's AlertInboxProvider polls. Imported by DOM tests only; never by product code.
import type { AttentionCounter } from "@chartwarden/messaging";
import type { AttentionInboxItem } from "./alert-inbox";

export function attentionItem(
  id: string,
  options: {
    summary?: string;
    eventType?: string;
    category?: AttentionInboxItem["category"];
    severity?: AttentionInboxItem["severity"];
    unread?: boolean;
    deepLink?: string | null;
    rnCoverage?: AttentionInboxItem["rnCoverage"];
  } = {},
): AttentionInboxItem {
  const unread = options.unread ?? true;
  const occurredAt = "2026-10-10T08:00:00.000Z";
  return {
    id,
    kind: "alert",
    presentationKind: "individual",
    eventType: options.eventType ?? "m20.safety.coverage_gap_detected",
    qualification: "conservative_default",
    semantics: null,
    summary: options.summary ?? `Summary ${id}`,
    deepLink: options.deepLink === undefined ? "/safety" : options.deepLink,
    severity: options.severity ?? "info",
    priority: { kind: "unassigned" },
    firstOccurredAt: occurredAt,
    lastOccurredAt: occurredAt,
    occurrenceCount: 1,
    unreadOccurrenceCount: unread ? 1 : 0,
    isUnread: unread,
    lifecycle: { state: "not_applicable", owner: null },
    ...(options.rnCoverage ? { rnCoverage: options.rnCoverage } : {}),
    acknowledgment: "unknown",
    actionOwnership: { kind: "none" },
    safety: { protectedWorkflow: false, groupingAllowed: true },
    technicalEventId: id,
    category: options.category ?? "field_safety",
    deliveryStatus: "delivered",
    createdAt: occurredAt,
  };
}

export const attentionCounters = (
  unread = 0,
  rnCoverageActiveConditions: AttentionCounter = {
    status: "unavailable",
    value: null,
    reason: "source_unavailable",
  },
) => ({
  unreadPresentationItems: { status: "available" as const, value: unread },
  unreadOccurrences: { status: "available" as const, value: unread },
  activePersistentConditions: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
  activeCriticalConditions: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
  rnCoverageActiveConditions,
  outstandingAcknowledgments: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
  actionableWork: {
    status: "unsupported" as const,
    value: null,
    reason: "no_qualified_source" as const,
  },
});

export function attentionGet(
  items: readonly AttentionInboxItem[],
  counters = attentionCounters(items.filter((item) => item.isUnread).length),
) {
  return async (path: string, options?: { params?: { query?: { filter?: string } } }) => {
    if (path === "/api/v1/attention/counters") {
      return { data: counters };
    }
    if (path === "/api/v1/attention") {
      const filter = options?.params?.query?.filter ?? "all";
      const scoped =
        filter === "mentions"
          ? items.filter((item) => item.eventType === "m36.message.mentioned")
          : filter === "unread"
            ? items.filter((item) => item.isUnread)
            : filter === "important"
              ? items.filter((item) => item.severity !== "info")
              : items;
      return { data: { items: scoped, next_cursor: null, has_more: false }, error: undefined };
    }
    if (path === "/api/v1/attention/{id}") {
      const id = (options as { params?: { path?: { id?: string } } } | undefined)?.params?.path?.id;
      const item = items.find((candidate) => candidate.id === id);
      return item ? { data: { item }, error: undefined } : { error: { code: "NOT_FOUND" } };
    }
    if (path === "/api/v1/attention/{id}/history") {
      return { data: { occurrences: [], next_cursor: null, has_more: false }, error: undefined };
    }
    return { data: undefined, error: undefined };
  };
}
