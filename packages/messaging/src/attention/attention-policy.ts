/** Shared attention behavior contracts. Policies describe presentation only; M36 delivery and
 * source-module lifecycle state remain owned by their existing services. */

export const ATTENTION_BUSINESS_SEMANTICS = [
  "informational",
  "persistent_condition",
  "action_required",
  "communication_activity",
  "acknowledgment_required",
  "emergency",
  "operational_summary",
  "security_audit_event",
] as const;

export type AttentionBusinessSemantic = (typeof ATTENTION_BUSINESS_SEMANTICS)[number];
export type AttentionSeverity = "info" | "warn" | "critical";
export type AttentionLifecycleState =
  | "not_applicable"
  | "unknown"
  | "active"
  | "resolved"
  | "completed"
  | "cancelled"
  | "expired"
  | "missed"
  | "unavailable";

/** Stable identities supplied by an authorized domain adapter, never inferred from display text. */
export interface AttentionBusinessIdentity {
  readonly sourceId: string;
  readonly subjectId: string;
  readonly episodeId: string | null;
  /** A source-defined authorization scope, such as a care-team or location boundary. */
  readonly authorizationScope: string;
}

/** Minimal sanitized source projection accepted by the attention projector. */
export interface AttentionOccurrence {
  readonly organizationId: string;
  readonly recipientUserId: string;
  readonly technicalEventId: string;
  readonly eventType: string;
  readonly severity: AttentionSeverity;
  readonly summary: string;
  readonly deepLink: string | null;
  readonly createdAt: string;
  readonly readAt: string | null;
  readonly businessIdentity: AttentionBusinessIdentity | null;
  /** Optional current lifecycle projection supplied by its declared source owner. */
  readonly lifecycle?: { readonly owner: string; readonly state: AttentionLifecycleState };
}

export type AttentionGroupingPolicy =
  | { readonly kind: "individual" }
  | {
      readonly kind: "grouped";
      readonly sourceOwner: string;
      readonly requiresEpisodeIdentity: boolean;
      readonly scope: "recipient";
    };

export interface AttentionBehaviorPolicy {
  readonly eventType: string;
  readonly qualification: "qualified";
  readonly semantics: readonly AttentionBusinessSemantic[];
  readonly grouping: AttentionGroupingPolicy;
  readonly readState: "per_occurrence" | "group_snapshot";
  readonly lifecycle:
    | { readonly kind: "not_applicable" }
    | { readonly kind: "unknown" }
    | { readonly kind: "unavailable" }
    | { readonly kind: "source_owned"; readonly owner: string };
  readonly acknowledgment: "unknown" | "not_required" | "required";
  readonly priority:
    | { readonly kind: "unassigned" }
    | { readonly kind: "fixed"; readonly value: "low" | "normal" | "high" | "critical" };
  readonly actionOwnership:
    | { readonly kind: "none" }
    | { readonly kind: "domain"; readonly owner: string };
  readonly safety: {
    readonly protectedWorkflow: boolean;
    readonly groupingAllowed: boolean;
  };
}

export interface ConservativeAttentionPolicy {
  readonly eventType: string;
  readonly qualification: "conservative_default";
  readonly semantics: null;
  readonly grouping: { readonly kind: "individual" };
  readonly readState: "per_occurrence";
  readonly lifecycle: { readonly kind: "unavailable" };
  readonly acknowledgment: "unknown";
  readonly priority: { readonly kind: "unassigned" };
  readonly actionOwnership: { readonly kind: "none" };
  readonly safety: { readonly protectedWorkflow: boolean; readonly groupingAllowed: false };
}

function protectedSosPolicy(
  eventType: string,
  semantics: readonly AttentionBusinessSemantic[],
  priority: "critical" | "normal",
): AttentionBehaviorPolicy {
  return {
    eventType,
    qualification: "qualified",
    semantics,
    grouping: { kind: "individual" },
    readState: "per_occurrence",
    // M20 owns lifecycle state. This projection carries no source-state reader, so it must not
    // infer active, acknowledged or resolved from notification reads or delivery outcomes.
    lifecycle: { kind: "unavailable" },
    acknowledgment: "unknown",
    priority: { kind: "fixed", value: priority },
    actionOwnership: { kind: "none" },
    safety: { protectedWorkflow: true, groupingAllowed: false },
  };
}

export type ResolvedAttentionPolicy = AttentionBehaviorPolicy | ConservativeAttentionPolicy;

/** Validate at construction so duplicate event policies cannot depend on registration order. */
export function createAttentionPolicyRegistry(
  policies: readonly AttentionBehaviorPolicy[],
): ReadonlyMap<string, AttentionBehaviorPolicy> {
  const registry = new Map<string, AttentionBehaviorPolicy>();
  for (const policy of policies) {
    if (!policy.eventType.trim()) throw new Error("attention policy eventType must be non-empty");
    if (registry.has(policy.eventType))
      throw new Error(`duplicate attention policy: ${policy.eventType}`);
    if (policy.grouping.kind === "grouped") {
      if (!policy.safety.groupingAllowed || policy.safety.protectedWorkflow) {
        throw new Error(`protected or non-groupable event cannot be grouped: ${policy.eventType}`);
      }
      if (policy.grouping.scope !== "recipient" || policy.readState !== "group_snapshot") {
        throw new Error(
          `grouped policy must use recipient scope and group snapshot reads: ${policy.eventType}`,
        );
      }
      if (!policy.grouping.sourceOwner.trim()) {
        throw new Error(`grouped policy requires a source owner: ${policy.eventType}`);
      }
    }
    registry.set(policy.eventType, Object.freeze(policy));
  }
  return registry;
}

/**
 * NTF-R2 qualifies only new RN uncovered observations carrying an M37-issued random episode UUID.
 * Historical observations without that identity and all other event types remain individual.
 * The platform's system-locked delivery rule is preserved; grouping is presentation-only and
 * cannot change the clinical coverage grid or its restrictions.
 */
export const ATTENTION_BEHAVIOR_POLICIES = createAttentionPolicyRegistry([
  {
    eventType: "m19.triage.mandatory_escalation_triggered",
    qualification: "qualified",
    semantics: ["action_required", "emergency"],
    grouping: { kind: "individual" },
    readState: "per_occurrence",
    lifecycle: { kind: "unavailable" },
    acknowledgment: "required",
    priority: { kind: "fixed", value: "critical" },
    actionOwnership: { kind: "domain", owner: "m19" },
    safety: { protectedWorkflow: true, groupingAllowed: false },
  },
  {
    eventType: "m19.triage.mandatory_escalation_sla_breached",
    qualification: "qualified",
    semantics: ["action_required", "acknowledgment_required"],
    grouping: { kind: "individual" },
    readState: "per_occurrence",
    // M19 owns whether the source escalation is still open. Until an authorized M19 projection is
    // available, show the current status as unavailable; a notification read never answers it.
    lifecycle: { kind: "unavailable" },
    acknowledgment: "required",
    priority: { kind: "fixed", value: "critical" },
    actionOwnership: { kind: "domain", owner: "m19" },
    safety: { protectedWorkflow: true, groupingAllowed: false },
  },
  {
    eventType: "m37.shift.rn_uncovered",
    qualification: "qualified",
    semantics: ["persistent_condition"],
    grouping: {
      kind: "grouped",
      sourceOwner: "m37",
      requiresEpisodeIdentity: true,
      scope: "recipient",
    },
    readState: "group_snapshot",
    lifecycle: { kind: "source_owned", owner: "m37" },
    acknowledgment: "unknown",
    priority: { kind: "fixed", value: "critical" },
    actionOwnership: { kind: "none" },
    safety: { protectedWorkflow: false, groupingAllowed: true },
  },
  protectedSosPolicy("m20.safety.sos_alert_raised", ["emergency"], "critical"),
  protectedSosPolicy("m20.safety.sos_alert_escalated", ["emergency"], "critical"),
  protectedSosPolicy("m20.safety.sos_terminus_reached", ["emergency"], "critical"),
  protectedSosPolicy("m20.safety.sos_alert_acknowledged", ["informational"], "normal"),
  protectedSosPolicy("m20.safety.sos_alert_resolved", ["informational"], "normal"),
]);

export function resolveAttentionPolicy(
  eventType: string,
  policies: ReadonlyMap<string, AttentionBehaviorPolicy> = ATTENTION_BEHAVIOR_POLICIES,
  protectedWorkflow = false,
): ResolvedAttentionPolicy {
  return (
    policies.get(eventType) ?? {
      eventType,
      qualification: "conservative_default",
      semantics: null,
      grouping: { kind: "individual" },
      readState: "per_occurrence",
      lifecycle: { kind: "unavailable" },
      acknowledgment: "unknown",
      priority: { kind: "unassigned" },
      actionOwnership: { kind: "none" },
      safety: { protectedWorkflow, groupingAllowed: false },
    }
  );
}
