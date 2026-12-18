import type { AttentionProjectedItem } from "../attention/attention-projection";
import type { AlertCategory } from "./kinds";

export type AttentionInboxItem = AttentionProjectedItem & {
  readonly category: AlertCategory;
  readonly deliveryStatus: "delivered" | "partial" | "failed" | "pending";
  /** Original occurrence timestamp for individual alerts; groups use first/lastOccurredAt. */
  readonly createdAt: string;
  /** M37 source-owned RN lifecycle details for qualified episode groups; absent on historical individuals. */
  readonly rnCoverage?: {
    readonly state: "active" | "resolved" | "unavailable";
    readonly unitLabel: string | null;
    readonly firstObservedAt: string | null;
    readonly lastVerifiedAt: string | null;
    readonly resolvedAt: string | null;
    readonly lastKnownCoverage: "uncovered" | "recovered" | null;
  };
};

/** Server-side inbox filters; each filter is applied before the cursor page boundary. */
export type AttentionInboxFilter = "all" | "unread" | "important" | "mentions";

export interface AttentionPageAnchor {
  readonly createdAt: string;
  readonly id: string;
}

export interface AttentionInboxPage {
  readonly items: readonly AttentionInboxItem[];
  readonly nextAnchor: AttentionPageAnchor | null;
  readonly hasMore: boolean;
}

export interface AttentionHistoryOccurrence {
  readonly alertId: string;
  readonly eventType: string;
  readonly severity: "info" | "warn" | "critical";
  readonly occurredAt: string;
  readonly readAt: string | null;
  readonly summary: string;
  readonly deepLink: string | null;
  /** M36 does not currently distinguish initial notifications from reminder emissions. */
  readonly occurrenceKind: "notification";
}

export interface AttentionHistoryPage {
  readonly occurrences: readonly AttentionHistoryOccurrence[];
  readonly nextAnchor: AttentionPageAnchor | null;
  readonly hasMore: boolean;
}

export type AttentionCounter =
  | { readonly status: "available"; readonly value: number }
  | {
      readonly status: "unsupported" | "unavailable";
      readonly value: null;
      readonly reason: "no_qualified_source" | "source_unavailable";
    };

export interface AttentionCounters {
  readonly unreadPresentationItems: AttentionCounter;
  readonly unreadOccurrences: AttentionCounter;
  readonly activePersistentConditions: AttentionCounter;
  readonly activeCriticalConditions: AttentionCounter;
  /** Recipient-scoped, M37-verified RN coverage episodes; not a global critical-condition count. */
  readonly rnCoverageActiveConditions: AttentionCounter;
  readonly outstandingAcknowledgments: AttentionCounter;
  readonly actionableWork: AttentionCounter;
}
