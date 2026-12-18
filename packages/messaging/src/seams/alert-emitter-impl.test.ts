import { describe, expect, it, vi } from "vitest";
import { type AlertEmitterPorts, createAlertEmitter } from "./alert-emitter-impl";

describe("createAlertEmitter required-recipient mode", () => {
  it("does not persist an empty alert, so a later outbox retry can route after repair", async () => {
    let recipients: readonly string[] = [];
    const persist = vi.fn(async () => ({ alertId: "alert-synthetic-1" }));
    const emitter = createAlertEmitter({
      recipients: {
        careTeamMembers: async () => [],
        onCallMembers: async () => [],
        disciplineMembers: async () => [],
        roleSetMembers: async () => [],
        roleSetMembersForProviderEntity: async () => [],
        tenantAdmins: async () => [],
        orgMembers: async () => [],
      },
      rulesFor: async () => [
        {
          category: "field_safety",
          severityFloor: "critical",
          recipientResolver: "synthetic_required_audience",
          resolverArgs: {},
          channelsOverride: ["in_app"],
        },
      ],
      preferencesFor: async () => new Map(),
      persist,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      extendResolvers: (registry) => {
        registry.set("synthetic_required_audience", async () => recipients);
      },
    } satisfies AlertEmitterPorts);
    const request = {
      eventType: "synthetic.required_alert",
      payload: {},
      severity: "critical" as const,
      correlationId: "outbox:synthetic.required_alert:sos-1",
      requireRecipients: true,
    };

    await expect(emitter.emit("org-synthetic", request)).rejects.toThrow(/no eligible recipients/);
    expect(persist).not.toHaveBeenCalled();

    recipients = ["user-synthetic-responder"];
    await expect(emitter.emit("org-synthetic", request)).resolves.toMatchObject({
      resolvedRecipientCount: 1,
    });
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("keeps the existing empty-alert persistence behavior unless required mode is requested", async () => {
    const persist = vi.fn(async () => ({ alertId: "alert-synthetic-2" }));
    const emitter = createAlertEmitter({
      recipients: {
        careTeamMembers: async () => [],
        onCallMembers: async () => [],
        disciplineMembers: async () => [],
        roleSetMembers: async () => [],
        roleSetMembersForProviderEntity: async () => [],
        tenantAdmins: async () => [],
        orgMembers: async () => [],
      },
      rulesFor: async () => [],
      preferencesFor: async () => new Map(),
      persist,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });

    await expect(
      emitter.emit("org-synthetic", {
        eventType: "synthetic.ordinary_alert",
        payload: {},
        severity: "info",
        correlationId: "ordinary-1",
      }),
    ).resolves.toMatchObject({ resolvedRecipientCount: 0 });
    expect(persist).toHaveBeenCalledTimes(1);
  });
});
