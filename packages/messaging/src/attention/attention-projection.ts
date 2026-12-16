import {
  ATTENTION_BEHAVIOR_POLICIES,
  type AttentionBehaviorPolicy,
  type AttentionBusinessIdentity,
  type AttentionLifecycleState,
  type AttentionOccurrence,
  type AttentionSeverity,
  type ResolvedAttentionPolicy,
  resolveAttentionPolicy,
} from "./attention-policy";

export interface AttentionProjectedItem {
  /** Stable presentation identity. Individual alerts retain their technical alert UUID. */
  readonly id: string;
  readonly kind: "alert";
  readonly presentationKind: "individual" | "group";
  readonly eventType: string;
  readonly qualification: "qualified" | "conservative_default";
  readonly semantics: AttentionBehaviorPolicy["semantics"] | null;
  readonly summary: string;
  readonly deepLink: string | null;
  readonly severity: AttentionSeverity;
  readonly priority: ResolvedAttentionPolicy["priority"];
  readonly firstOccurredAt: string;
  readonly lastOccurredAt: string;
  readonly occurrenceCount: number;
  readonly unreadOccurrenceCount: number;
  readonly isUnread: boolean;
  readonly lifecycle: { readonly state: AttentionLifecycleState; readonly owner: string | null };
  readonly acknowledgment: "unknown" | "not_required" | "required";
  readonly actionOwnership: AttentionBehaviorPolicy["actionOwnership"];
  readonly safety: {
    readonly protectedWorkflow: boolean;
    readonly groupingAllowed: boolean;
  };
  /** Present only for individual presentation. Group members remain in the separately authorized history map. */
  readonly technicalEventId: string | null;
}

export interface AttentionGroupIdentity {
  readonly organizationId: string;
  readonly recipientUserId: string;
  readonly eventType: string;
  readonly businessIdentity: AttentionBusinessIdentity;
}

export interface AttentionProjection {
  /** All groups are formed before pagination is applied. */
  readonly items: readonly AttentionProjectedItem[];
  /** Internal authorized membership for history projection; never serialize this map directly. */
  readonly occurrencesByPresentationId: ReadonlyMap<string, readonly AttentionOccurrence[]>;
  readonly groupingFallbackCount: number;
}

export interface AttentionProjectionOptions {
  readonly policies?: ReadonlyMap<string, AttentionBehaviorPolicy>;
  /** Production callers must supply an opaque ID factory before enabling grouping. Source-issued random UUIDs are valid opaque IDs. */
  readonly groupPresentationId?: (identity: AttentionGroupIdentity) => string;
  readonly isProtectedWorkflow?: (eventType: string) => boolean;
}

export interface AttentionReadSnapshot {
  readonly presentationId: string;
  readonly organizationId: string;
  readonly recipientUserId: string;
  readonly technicalEventIds: readonly string[];
  readonly capturedAt: string;
}

const SEVERITY_RANK: Record<AttentionSeverity, number> = { info: 0, warn: 1, critical: 2 };

function instantMicros(value: string): bigint {
  const epochMs = Date.parse(value);
  if (!Number.isFinite(epochMs)) return 0n;
  const fraction = /\.(\d+)(?=(?:Z|[+-]\d{2}(?::?\d{2})?)$)/u.exec(value)?.[1] ?? "";
  const additionalMicros = fraction.length > 3 ? Number(fraction.padEnd(6, "0").slice(3, 6)) : 0;
  return BigInt(epochMs) * 1000n + BigInt(additionalMicros);
}

function compareInstants(left: string, right: string): number {
  const leftMicros = instantMicros(left);
  const rightMicros = instantMicros(right);
  return leftMicros < rightMicros ? -1 : leftMicros > rightMicros ? 1 : 0;
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });
}

function validIdentity(
  identity: AttentionBusinessIdentity | null,
): identity is AttentionBusinessIdentity {
  if (!identity) return false;
  return (
    [identity.sourceId, identity.subjectId, identity.authorizationScope].every(
      (part) =>
        typeof part === "string" &&
        part.length > 0 &&
        part.length <= 256 &&
        part === part.trim() &&
        !hasControlCharacter(part),
    ) &&
    (identity.episodeId === null ||
      (identity.episodeId.length > 0 &&
        identity.episodeId.length <= 256 &&
        identity.episodeId === identity.episodeId.trim() &&
        !hasControlCharacter(identity.episodeId)))
  );
}

function compareOccurrences(left: AttentionOccurrence, right: AttentionOccurrence): number {
  const time = compareInstants(left.createdAt, right.createdAt);
  if (time !== 0) return time;
  return left.technicalEventId.localeCompare(right.technicalEventId);
}

function lifecycleFor(
  policy: ResolvedAttentionPolicy,
  occurrences: readonly AttentionOccurrence[],
): AttentionProjectedItem["lifecycle"] {
  switch (policy.lifecycle.kind) {
    case "not_applicable":
      return { state: "not_applicable", owner: null };
    case "unknown":
      return { state: "unknown", owner: null };
    case "source_owned": {
      const owner = policy.lifecycle.owner;
      const states = occurrences.map((event) => {
        const lifecycle = event.lifecycle;
        return lifecycle?.owner === owner ? lifecycle.state : null;
      });
      const first = states[0] ?? null;
      return first !== null && states.every((state) => state === first)
        ? { state: first, owner }
        : { state: "unavailable", owner };
    }
    default:
      return { state: "unavailable", owner: null };
  }
}

function projectItem(
  id: string,
  events: readonly AttentionOccurrence[],
  policy: ResolvedAttentionPolicy,
  grouped: boolean,
  protectedWorkflow: boolean,
): AttentionProjectedItem {
  const ordered = [...events].sort(compareOccurrences);
  const first = ordered[0]!;
  const latest = ordered[ordered.length - 1]!;
  const severity = ordered.reduce(
    (current, event) =>
      SEVERITY_RANK[event.severity] > SEVERITY_RANK[current] ? event.severity : current,
    first.severity,
  );
  const unreadOccurrenceCount = ordered.reduce(
    (count, event) => count + (event.readAt === null ? 1 : 0),
    0,
  );

  return {
    id,
    kind: "alert",
    presentationKind: grouped ? "group" : "individual",
    eventType: latest.eventType,
    qualification: policy.qualification,
    semantics: policy.semantics,
    summary: latest.summary,
    deepLink: latest.deepLink,
    severity,
    priority: policy.priority,
    firstOccurredAt: first.createdAt,
    lastOccurredAt: latest.createdAt,
    occurrenceCount: ordered.length,
    unreadOccurrenceCount,
    isUnread: unreadOccurrenceCount > 0,
    lifecycle: lifecycleFor(policy, ordered),
    acknowledgment: policy.acknowledgment,
    actionOwnership: policy.actionOwnership,
    safety: {
      protectedWorkflow,
      groupingAllowed: !protectedWorkflow && policy.safety.groupingAllowed,
    },
    technicalEventId: grouped ? null : latest.technicalEventId,
  };
}

/**
 * Authoritative pure projection over an already authorized, recipient-scoped source set.
 * Authorization must happen before this function. Missing/malformed identities and protected
 * workflows stay individual. The result is fully grouped before callers paginate `items`.
 */
export function projectAttentionOccurrences(
  occurrences: readonly AttentionOccurrence[],
  options: AttentionProjectionOptions = {},
): AttentionProjection {
  const policies = options.policies ?? ATTENTION_BEHAVIOR_POLICIES;
  const buckets = new Map<
    string,
    {
      events: AttentionOccurrence[];
      policy: ResolvedAttentionPolicy;
      grouped: boolean;
      protected: boolean;
      presentationId: string;
    }
  >();
  const publicGroupIds = new Map<string, string>();
  let groupingFallbackCount = 0;

  for (const occurrence of occurrences) {
    const protectedWorkflow = options.isProtectedWorkflow?.(occurrence.eventType) ?? false;
    const policy = resolveAttentionPolicy(occurrence.eventType, policies, protectedWorkflow);
    const identity = occurrence.businessIdentity;
    let groupKey: string | null = null;
    let presentationId = occurrence.technicalEventId;

    if (policy.grouping.kind === "grouped" && !protectedWorkflow && policy.safety.groupingAllowed) {
      const eligible =
        options.groupPresentationId !== undefined &&
        validIdentity(identity) &&
        (!policy.grouping.requiresEpisodeIdentity || identity.episodeId !== null);
      if (eligible) {
        const scopedIdentity: AttentionGroupIdentity = {
          organizationId: occurrence.organizationId,
          recipientUserId: occurrence.recipientUserId,
          eventType: occurrence.eventType,
          businessIdentity: identity,
        };
        const canonical = JSON.stringify([
          scopedIdentity.organizationId,
          scopedIdentity.recipientUserId,
          scopedIdentity.eventType,
          identity.sourceId,
          identity.subjectId,
          identity.episodeId,
          identity.authorizationScope,
        ]);
        try {
          const candidate = options.groupPresentationId!(scopedIdentity);
          if (candidate && candidate.length <= 256 && !hasControlCharacter(candidate)) {
            const priorCanonical = publicGroupIds.get(candidate);
            if (priorCanonical === undefined || priorCanonical === canonical) {
              publicGroupIds.set(candidate, canonical);
              groupKey = `group:${canonical}`;
              presentationId = candidate;
            }
          }
        } catch {
          // A failed opaque-id provider must degrade to individual presentation.
        }
      }
      if (!groupKey) groupingFallbackCount += 1;
    }

    const bucketKey =
      groupKey ??
      `event:${JSON.stringify([occurrence.organizationId, occurrence.recipientUserId, occurrence.technicalEventId])}`;
    const current = buckets.get(bucketKey);
    if (current) {
      current.events.push(occurrence);
    } else {
      buckets.set(bucketKey, {
        events: [occurrence],
        policy,
        grouped: groupKey !== null,
        protected: protectedWorkflow,
        presentationId,
      });
    }
  }

  const items: AttentionProjectedItem[] = [];
  const occurrencesByPresentationId = new Map<string, readonly AttentionOccurrence[]>();
  for (const bucket of buckets.values()) {
    const item = projectItem(
      bucket.presentationId,
      bucket.events,
      bucket.policy,
      bucket.grouped,
      bucket.protected,
    );
    items.push(item);
    occurrencesByPresentationId.set(item.id, [...bucket.events].sort(compareOccurrences));
  }

  items.sort((left, right) => {
    const time = compareInstants(right.lastOccurredAt, left.lastOccurredAt);
    return time || right.id.localeCompare(left.id);
  });
  return { items, occurrencesByPresentationId, groupingFallbackCount };
}

/** Slice only after projection, so repeated source events cannot consume multiple presentation slots. */
export function paginateAttentionProjection(
  projection: AttentionProjection,
  input: { readonly afterId?: string; readonly limit: number },
): {
  readonly items: readonly AttentionProjectedItem[];
  readonly nextAfterId: string | null;
  readonly hasMore: boolean;
} {
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
  const afterIndex = input.afterId
    ? projection.items.findIndex((item) => item.id === input.afterId)
    : -1;
  if (input.afterId && afterIndex < 0)
    throw new Error("attention cursor does not identify an item");
  const start = input.afterId ? afterIndex + 1 : 0;
  const offset = Math.max(0, start);
  const slice = projection.items.slice(offset, offset + limit + 1);
  const hasMore = slice.length > limit;
  const items = hasMore ? slice.slice(0, limit) : slice;
  return {
    items,
    nextAfterId: hasMore ? (items.at(-1)?.id ?? null) : null,
    hasMore,
  };
}

/** Separately paginates authorized group constituents; callers must reauthorize before invoking. */
export function pageAttentionHistory(
  projection: AttentionProjection,
  presentationId: string,
  input: { readonly afterEventId?: string; readonly limit: number },
): {
  readonly occurrences: readonly AttentionOccurrence[];
  readonly nextAfterEventId: string | null;
  readonly hasMore: boolean;
} | null {
  const events = projection.occurrencesByPresentationId.get(presentationId);
  if (!events) return null;
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
  const afterIndex = input.afterEventId
    ? events.findIndex((event) => event.technicalEventId === input.afterEventId)
    : -1;
  if (input.afterEventId && afterIndex < 0)
    throw new Error("attention history cursor does not identify an event");
  const start = input.afterEventId ? afterIndex + 1 : 0;
  const offset = Math.max(0, start);
  const slice = events.slice(offset, offset + limit + 1);
  const hasMore = slice.length > limit;
  const occurrences = hasMore ? slice.slice(0, limit) : slice;
  return {
    occurrences,
    nextAfterEventId: hasMore ? (occurrences.at(-1)?.technicalEventId ?? null) : null,
    hasMore,
  };
}

/** Freeze exactly the currently authorized occurrences; later arrivals cannot join this read. */
export function captureAttentionReadSnapshot(
  projection: AttentionProjection,
  presentationId: string,
  capturedAt: string,
): AttentionReadSnapshot | null {
  const projected = projection.items.find((item) => item.id === presentationId);
  const occurrences = projection.occurrencesByPresentationId.get(presentationId);
  if (!projected || !occurrences || occurrences.length === 0) return null;
  const first = occurrences[0]!;
  return {
    presentationId,
    organizationId: first.organizationId,
    recipientUserId: first.recipientUserId,
    technicalEventIds: occurrences.map((event) => event.technicalEventId),
    capturedAt,
  };
}

/** Apply a snapshot to receipt state only; unrelated actors and events remain untouched. */
export function applyAttentionReadSnapshot(
  occurrences: readonly AttentionOccurrence[],
  snapshot: AttentionReadSnapshot,
  readAt: string,
): readonly AttentionOccurrence[] {
  const ids = new Set(snapshot.technicalEventIds);
  return occurrences.map((event) =>
    event.organizationId === snapshot.organizationId &&
    event.recipientUserId === snapshot.recipientUserId &&
    ids.has(event.technicalEventId) &&
    event.readAt === null
      ? { ...event, readAt }
      : event,
  );
}
