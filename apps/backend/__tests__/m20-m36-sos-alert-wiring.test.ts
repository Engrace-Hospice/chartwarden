import {
  type AlertEmitterPorts,
  type EmitAlertRule,
  type PersistedAlert,
  createAlertEmitter,
} from "@chartwarden/messaging";
import { describe, expect, it } from "vitest";
import type { DispatchableOutboxEvent } from "../src/bootstrap/outbox-dispatcher";
import { m20ResolverExtension } from "../src/modules/20-field-safety/alert-resolver-ports";
import type { M20AlertResolverPorts } from "../src/modules/20-field-safety/alert-rules";
import { M20_ALERT_RULES } from "../src/modules/20-field-safety/alerts";
import { buildM36SosAlertConsumer } from "../src/modules/36-messaging/outbox-consumers/sos-alerts";

const ORG = "11111111-1111-4111-8111-111111111111";
const SOS_ID = "22222222-2222-4222-8222-222222222222";
const POSTER = "33333333-3333-4333-8333-333333333333";
const SUPERVISOR = "44444444-4444-4444-8444-444444444444";
const PROVIDER = "55555555-5555-4555-8555-555555555555";
const AT = "2026-12-18T12:00:00.000Z";

function outboxEvent(
  eventType: string,
  sosAlertId: string,
  payload: Record<string, unknown>,
): DispatchableOutboxEvent {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    organizationId: ORG,
    eventType,
    aggregateKind: "safety_sos_alert",
    aggregateId: sosAlertId,
    payload: {
      orgId: "99999999-9999-4999-8999-999999999999",
      sosAlertId,
      providerEntityId: PROVIDER,
      postedByMembershipId: POSTER,
      ...payload,
    },
    attemptCount: 0,
    createdAt: new Date(AT),
  };
}

function harness() {
  const persisted: Array<PersistedAlert & { alertId: string }> = [];
  const idsByCorrelation = new Map<string, string>();
  const gaps: Array<{ organizationId: string; kind: string }> = [];
  const resolverPorts: M20AlertResolverPorts = {
    supervisorsForClinician: async (organizationId, clinicianMembershipId) => {
      expect(organizationId).toBe(ORG);
      expect(clinicianMembershipId).toBe(POSTER);
      return [
        {
          supervisorMembershipId: SUPERVISOR as never,
          isVacationForwarded: false,
          vacationForwardToMembershipId: null,
        },
      ];
    },
    afterHoursParallelSet: async () => ({ kind: "not_after_hours" }),
    userIdsForMemberships: async (_organizationId, membershipIds) =>
      new Map(membershipIds.map((membershipId) => [membershipId, `user:${membershipId}`])),
    postedByMembershipForSos: async () => POSTER as never,
    onCompositionGap: (organizationId, gap) => gaps.push({ organizationId, kind: gap.kind }),
  };
  const emitterPorts = {
    recipients: {
      careTeamMembers: async () => [],
      onCallMembers: async () => [],
      disciplineMembers: async () => [],
      roleSetMembers: async () => [],
      roleSetMembersForProviderEntity: async () => [],
      tenantAdmins: async () => [],
      orgMembers: async () => [],
    },
    rulesFor: async (_organizationId, eventType) =>
      M20_ALERT_RULES.filter((rule) => rule.eventType === eventType).map(
        (rule): EmitAlertRule => ({
          category: rule.category,
          severityFloor: rule.severityFloor,
          recipientResolver: rule.recipientResolver,
          resolverArgs: rule.resolverArgs as EmitAlertRule["resolverArgs"],
          channelsOverride: rule.channelsOverride as EmitAlertRule["channelsOverride"],
        }),
      ),
    preferencesFor: async () => new Map(),
    persist: async (record) => {
      const key = `${record.orgId}:${record.correlationId}`;
      const existing = idsByCorrelation.get(key);
      if (existing) return { alertId: existing };
      const alertId = `alert-${persisted.length + 1}`;
      idsByCorrelation.set(key, alertId);
      persisted.push({ ...record, alertId });
      return { alertId };
    },
    now: () => new Date(AT),
    extendResolvers: m20ResolverExtension(resolverPorts),
  } satisfies AlertEmitterPorts;
  const emitter = createAlertEmitter(emitterPorts);
  return { emitter, persisted, gaps, consumer: buildM36SosAlertConsumer(emitter) };
}

describe("M20 -> transactional outbox -> M36 SOS routing", () => {
  it("resolves M20-authorized supervisors into M36 in-app delivery intent", async () => {
    const { consumer, persisted, gaps } = harness();
    await consumer.handle(outboxEvent("m20.safety.sos_alert_raised", SOS_ID, { postedAt: AT }));

    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      orgId: ORG,
      eventType: "m20.safety.sos_alert_raised",
      severity: "critical",
      correlationId: `outbox:m20.safety.sos_alert_raised:${SOS_ID}`,
      deliveries: [
        {
          recipientUserId: `user:${SUPERVISOR}`,
          channel: "in_app",
          status: "pending",
        },
      ],
    });
    expect(persisted[0]?.payload).not.toHaveProperty("orgId");
    expect(persisted[0]?.payload).not.toHaveProperty("patientId");
    expect(gaps).toEqual([]);
  });

  it("adds the original poster to the existing authorized audience for acknowledgment updates", async () => {
    const { consumer, persisted } = harness();
    await consumer.handle(
      outboxEvent("m20.safety.sos_alert_acknowledged", SOS_ID, { acknowledgedAt: AT }),
    );

    expect(persisted[0]?.deliveries.map((delivery) => delivery.recipientUserId)).toEqual([
      `user:${SUPERVISOR}`,
      `user:${POSTER}`,
    ]);
    expect(persisted[0]?.severity).toBe("warn");
  });

  it("replays idempotently while preserving independent presses from the same poster", async () => {
    const { consumer, persisted } = harness();
    const first = outboxEvent("m20.safety.sos_alert_raised", SOS_ID, { postedAt: AT });
    await consumer.handle(first);
    await consumer.handle(first);
    await consumer.handle(
      outboxEvent("m20.safety.sos_alert_raised", "77777777-7777-4777-8777-777777777777", {
        postedAt: AT,
      }),
    );

    expect(persisted).toHaveLength(2);
    expect(new Set(persisted.map((alert) => alert.correlationId)).size).toBe(2);
  });
});
