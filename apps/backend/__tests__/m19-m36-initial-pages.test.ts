import type { AlertEmitter } from "@chartwarden/messaging";
import { describe, expect, it, vi } from "vitest";
import type { DispatchableOutboxEvent } from "../src/bootstrap/outbox-dispatcher";
import {
  M19_MANDATORY_INITIAL_ALERT_TYPE,
  buildM36OncallAlertConsumer,
} from "../src/modules/36-messaging/outbox-consumers/oncall-alerts";

const ORG = "aaaaaaaa-0009-4000-8000-00000000000a";
const CALL = "bbbbbbbb-0009-4000-8000-00000000000b";
const ESCALATION = "cccccccc-0009-4000-8000-00000000000c";

function escalationEvent(protocolKey: string, tier: string, notifyTiers?: readonly string[]) {
  return {
    id: "dddddddd-0009-4000-8000-00000000000d",
    eventType: "m19.triage_call.escalation_recorded",
    organizationId: ORG,
    aggregateKind: "triage_call",
    aggregateId: CALL,
    createdAt: new Date("2026-12-18T10:00:00.000Z"),
    attemptCount: 1,
    payload: {
      orgId: ORG,
      providerEntityId: "eeeeeeee-0009-4000-8000-00000000000e",
      triageCallId: CALL,
      escalationId: ESCALATION,
      protocolKey,
      tier,
      triggerKind: "mandatory_protocol",
      notifyTiers: notifyTiers ?? ["tier_1_rn_supervisor", tier],
    },
  } satisfies DispatchableOutboxEvent;
}

function emitter(
  emit: unknown = vi.fn(async () => ({ alertId: "alert-1", resolvedRecipientCount: 1 })),
): AlertEmitter {
  return { emit } as unknown as AlertEmitter;
}

describe("M36 M19 D7 initial pages", () => {
  it.each([
    [
      "suicidal_ideation",
      "tier_3_medical_director",
      ["clinical_supervisor"],
      ["medical_director"],
      ["msw"],
    ],
    [
      "unresponsive_patient",
      "tier_3_medical_director",
      ["clinical_supervisor"],
      ["medical_director"],
    ],
    [
      "suspected_abuse_neglect",
      "tier_4_compliance_officer",
      ["clinical_supervisor"],
      ["compliance_officer"],
    ],
    [
      "emergency_drug_request_unfulfillable",
      "tier_3_medical_director",
      ["clinical_supervisor"],
      ["medical_director"],
    ],
  ])("routes %s to each source-required role group", async (protocolKey, tier, ...groups) => {
    const emit = vi.fn(async () => ({ alertId: "alert-1", resolvedRecipientCount: 1 }));
    const consumer = buildM36OncallAlertConsumer(emitter(emit));

    await consumer.handle(escalationEvent(protocolKey, tier) as DispatchableOutboxEvent);

    expect(emit).toHaveBeenCalledTimes(groups.length);
    for (const [index, roleKeys] of groups.entries()) {
      expect(emit).toHaveBeenNthCalledWith(
        index + 1,
        ORG,
        expect.objectContaining({
          eventType: M19_MANDATORY_INITIAL_ALERT_TYPE,
          severity: "critical",
          correlationId: expect.stringContaining(ESCALATION),
          requireRecipients: true,
          payload: expect.objectContaining({
            triageCallId: CALL,
            escalationId: ESCALATION,
            protocolKey,
            recipientRoleKeys: roleKeys,
            deepLink: "/triage/escalations",
          }),
        }),
      );
    }
  });

  it("does not turn manual or red-flag escalation events into D7 initial pages", async () => {
    const emit = vi.fn(async () => ({ alertId: "alert-1", resolvedRecipientCount: 1 }));
    const event = escalationEvent("suicidal_ideation", "tier_3_medical_director");
    await buildM36OncallAlertConsumer(emitter(emit)).handle({
      ...event,
      payload: { ...(event.payload as Record<string, unknown>), triggerKind: "manual" },
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it("fails closed on an unsupported protocol, missing classification, or external tier", async () => {
    const emit = vi.fn(async () => ({ alertId: "alert-1", resolvedRecipientCount: 1 }));
    const consumer = buildM36OncallAlertConsumer(emitter(emit));

    await expect(
      consumer.handle(escalationEvent("tenant_protocol", "tier_3_medical_director")),
    ).rejects.toThrow("unsupported mandatory protocol");
    const missing = escalationEvent("suicidal_ideation", "tier_3_medical_director");
    await expect(
      consumer.handle({
        ...missing,
        payload: { ...(missing.payload as Record<string, unknown>), protocolKey: undefined },
      }),
    ).rejects.toThrow("protocolKey");
    await expect(
      consumer.handle(escalationEvent("suicidal_ideation", "tier_5_external", ["tier_5_external"])),
    ).rejects.toThrow("no approved M36 recipient resolver");
    await expect(
      consumer.handle(
        escalationEvent("suicidal_ideation", "tier_3_medical_director", [
          "tier_1_rn_supervisor",
          "tier_2_clinical_manager",
          "tier_3_medical_director",
        ]),
      ),
    ).rejects.toThrow("invalid mandatory tier routing");
    expect(emit).not.toHaveBeenCalled();
  });

  it("rejects an envelope whose source call or organization does not match the typed payload", async () => {
    const consumer = buildM36OncallAlertConsumer(emitter());
    const event = escalationEvent("suicidal_ideation", "tier_3_medical_director");

    await expect(consumer.handle({ ...event, aggregateId: "different-call" })).rejects.toThrow(
      "call identity does not match its aggregate",
    );
    await expect(
      consumer.handle({ ...event, organizationId: "bbbbbbbb-0009-4000-8000-00000000000b" }),
    ).rejects.toThrow("organization scope does not match its envelope");
  });

  it("keeps successful group correlation stable when a later required group needs retry", async () => {
    let repaired = false;
    const successfulCorrelationIds = new Set<string>();
    const attempts: string[] = [];
    const emit = vi.fn(
      async (_org: string, input: { correlationId: string; payload: Record<string, unknown> }) => {
        attempts.push(input.correlationId);
        const roleKeys = input.payload.recipientRoleKeys as string[];
        if (!repaired && roleKeys.includes("medical_director"))
          throw new Error("recipient unavailable");
        successfulCorrelationIds.add(input.correlationId);
        return { alertId: "alert-1", resolvedRecipientCount: 1 };
      },
    );
    const consumer = buildM36OncallAlertConsumer(emitter(emit));
    const event = escalationEvent("suicidal_ideation", "tier_3_medical_director");

    await expect(consumer.handle(event)).rejects.toThrow("recipient unavailable");
    repaired = true;
    await consumer.handle(event);

    expect(attempts[0]).toBe(attempts[2]);
    expect(successfulCorrelationIds.size).toBe(3);
  });
});
