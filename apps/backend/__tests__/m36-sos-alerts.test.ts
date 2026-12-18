import type { AlertEmitter } from "@chartwarden/messaging";
import { describe, expect, it, vi } from "vitest";
import type { DispatchableOutboxEvent } from "../src/bootstrap/outbox-dispatcher";
import { buildOutboxRoutingPlan } from "../src/bootstrap/outbox-dispatcher";
import { buildBootOutboxCatalog } from "../src/bootstrap/outbox-persister";
import { M20_OUTBOX_EVENTS } from "../src/modules/20-field-safety/events-by-m20";
import {
  M36_SOS_ALERT_EVENT_TYPES,
  buildM36SosAlertConsumer,
} from "../src/modules/36-messaging/outbox-consumers/sos-alerts";

const ENVELOPE_ORG = "11111111-1111-4111-8111-111111111111";
const PAYLOAD_ORG = "99999999-9999-4999-8999-999999999999";
const SOS_ID = "22222222-2222-4222-8222-222222222222";
const PROVIDER_ID = "33333333-3333-4333-8333-333333333333";
const POSTER_ID = "44444444-4444-4444-8444-444444444444";
const AT = "2026-12-18T12:00:00.000Z";
type EmitArgs = Parameters<AlertEmitter["emit"]>;

function createEmitMock(resolvedRecipientCount: number) {
  return vi.fn(async (..._args: EmitArgs) => ({
    alertId: "alert-synthetic",
    resolvedRecipientCount,
  }));
}

type EmitMock = ReturnType<typeof createEmitMock>;

function emissionInput(emit: EmitMock, index: number): EmitArgs[1] {
  const call = emit.mock.calls[index];
  if (!call) throw new Error(`expected SOS alert emission ${index + 1}`);
  return call[1];
}

function event(
  eventType: string,
  payload: Record<string, unknown>,
  overrides: Partial<DispatchableOutboxEvent> = {},
): DispatchableOutboxEvent {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    organizationId: ENVELOPE_ORG,
    eventType,
    aggregateKind: "safety_sos_alert",
    aggregateId: SOS_ID,
    payload: { orgId: PAYLOAD_ORG, providerEntityId: PROVIDER_ID, sosAlertId: SOS_ID, ...payload },
    attemptCount: 0,
    createdAt: new Date(AT),
    ...overrides,
  };
}

function harness(resolvedRecipientCount = 1) {
  const emit = createEmitMock(resolvedRecipientCount);
  const consumer = buildM36SosAlertConsumer({ emit } as unknown as AlertEmitter);
  return { emit, consumer };
}

describe("M36 durable M20 SOS consumer (NTF-S2)", () => {
  it("matches all five declared M20 SOS events and is live in the boot outbox catalog", () => {
    const consumer = buildM36SosAlertConsumer({} as AlertEmitter);
    const catalog = buildBootOutboxCatalog([M20_OUTBOX_EVENTS]);
    const plan = buildOutboxRoutingPlan(catalog, [consumer]);

    expect(consumer.consumerName).toBe("m36.sos-alerts");
    expect(consumer.consumerModule).toBe("m36");
    expect(consumer.eventTypes).toEqual(M36_SOS_ALERT_EVENT_TYPES);
    for (const eventType of M36_SOS_ALERT_EVENT_TYPES) {
      expect(catalog.get(eventType)?.declaredConsumers).toEqual(["m36"]);
      expect(plan.live.get(eventType)).toContain(consumer);
      expect(plan.recordOnly.has(eventType)).toBe(false);
    }
  });

  it("routes a raised SOS under the envelope tenant and emits only a minimized, protected link payload", async () => {
    const { emit, consumer } = harness();
    await consumer.handle(
      event("m20.safety.sos_alert_raised", {
        postedByMembershipId: POSTER_ID,
        postedAt: AT,
        patientId: "must-not-cross",
        coordinates: { latitude: 1, longitude: 2 },
        narrative: "must-not-cross",
      }),
    );

    expect(emit).toHaveBeenCalledWith(
      ENVELOPE_ORG,
      expect.objectContaining({
        eventType: "m20.safety.sos_alert_raised",
        severity: "critical",
        correlationId: `outbox:m20.safety.sos_alert_raised:${SOS_ID}`,
        requireRecipients: true,
        payload: expect.objectContaining({
          eventType: "m20.safety.sos_alert_raised",
          sosAlertId: SOS_ID,
          providerEntityId: PROVIDER_ID,
          postedByMembershipId: POSTER_ID,
          postedAt: AT,
          deepLink: `/safety/sos/${SOS_ID}`,
          message: "An SOS alert requires immediate attention.",
        }),
      }),
    );
    expect(emit).not.toHaveBeenCalledWith(PAYLOAD_ORG, expect.anything());
    const payload = emissionInput(emit, 0).payload;
    expect(payload).not.toHaveProperty("orgId");
    expect(payload).not.toHaveProperty("patientId");
    expect(payload).not.toHaveProperty("coordinates");
    expect(payload).not.toHaveProperty("narrative");
  });

  it("uses stable identities for replay, distinct SOS presses, escalation rungs and terminus loops", async () => {
    const { emit, consumer } = harness();
    const raised = event("m20.safety.sos_alert_raised", {
      postedByMembershipId: POSTER_ID,
      postedAt: AT,
    });
    await consumer.handle(raised);
    await consumer.handle(raised);
    await consumer.handle(
      event(
        "m20.safety.sos_alert_raised",
        { postedByMembershipId: POSTER_ID, postedAt: AT },
        {
          aggregateId: "66666666-6666-4666-8666-666666666666",
          payload: {
            orgId: PAYLOAD_ORG,
            providerEntityId: PROVIDER_ID,
            sosAlertId: "66666666-6666-4666-8666-666666666666",
            postedByMembershipId: POSTER_ID,
            postedAt: AT,
          },
        },
      ),
    );
    await consumer.handle(
      event("m20.safety.sos_alert_escalated", {
        postedByMembershipId: POSTER_ID,
        fromTier: "acknowledging",
        toTier: "escalation_tier_1",
        escalatedAt: AT,
      }),
    );
    await consumer.handle(
      event("m20.safety.sos_alert_escalated", {
        postedByMembershipId: POSTER_ID,
        fromTier: "escalation_tier_1",
        toTier: "escalation_tier_2",
        escalatedAt: AT,
      }),
    );
    for (const loopIteration of [0, 1]) {
      await consumer.handle(
        event("m20.safety.sos_terminus_reached", {
          postedByMembershipId: POSTER_ID,
          terminusReachedAt: AT,
          loopIteration,
        }),
      );
    }

    const ids = emit.mock.calls.map((call) => call[1].correlationId);
    expect(ids).toEqual([
      `outbox:m20.safety.sos_alert_raised:${SOS_ID}`,
      `outbox:m20.safety.sos_alert_raised:${SOS_ID}`,
      "outbox:m20.safety.sos_alert_raised:66666666-6666-4666-8666-666666666666",
      `outbox:m20.safety.sos_alert_escalated:${SOS_ID}:acknowledging:escalation_tier_1`,
      `outbox:m20.safety.sos_alert_escalated:${SOS_ID}:escalation_tier_1:escalation_tier_2`,
      `outbox:m20.safety.sos_terminus_reached:${SOS_ID}:0`,
      `outbox:m20.safety.sos_terminus_reached:${SOS_ID}:1`,
    ]);
  });

  it("keeps acknowledgment and resolution informational and distinct from read state", async () => {
    const { emit, consumer } = harness();
    await consumer.handle(
      event("m20.safety.sos_alert_acknowledged", {
        postedByMembershipId: POSTER_ID,
        acknowledgedAt: AT,
      }),
    );
    await consumer.handle(
      event("m20.safety.sos_alert_resolved", {
        postedByMembershipId: POSTER_ID,
        resolvedAt: AT,
      }),
    );

    expect(emissionInput(emit, 0)).toMatchObject({ severity: "warn" });
    expect(emissionInput(emit, 1)).toMatchObject({ severity: "info" });
    for (const [, input] of emit.mock.calls) {
      expect(input).toMatchObject({ requireRecipients: true });
      expect(input.payload).not.toHaveProperty("acknowledgedByMembershipId");
      expect(input.payload).not.toHaveProperty("outcome");
    }
  });

  it("fails before treating an empty recipient set as delivered", async () => {
    const { emit, consumer } = harness(0);
    await expect(
      consumer.handle(
        event("m20.safety.sos_alert_raised", {
          postedByMembershipId: POSTER_ID,
          postedAt: AT,
        }),
      ),
    ).rejects.toThrow(/no eligible recipients/);
    expect(emit).toHaveBeenCalledOnce();
    expect(emissionInput(emit, 0)).toMatchObject({ requireRecipients: true });
  });

  it("rejects malformed SOS identity and terminus iteration without calling M36", async () => {
    const { emit, consumer } = harness();
    await expect(
      consumer.handle(
        event("m20.safety.sos_alert_raised", { postedAt: AT }, { payload: { postedAt: AT } }),
      ),
    ).rejects.toThrow(/sosAlertId/);
    await expect(
      consumer.handle(
        event("m20.safety.sos_terminus_reached", {
          postedByMembershipId: POSTER_ID,
          terminusReachedAt: AT,
          loopIteration: -1,
        }),
      ),
    ).rejects.toThrow(/loopIteration/);
    expect(emit).not.toHaveBeenCalled();
  });
});
