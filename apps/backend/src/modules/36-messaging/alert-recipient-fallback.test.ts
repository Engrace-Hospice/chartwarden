import { type AlertEmitter, NoEligibleAlertRecipientsError } from "@chartwarden/messaging";
import { describe, expect, it, vi } from "vitest";
import { emitWithRecipientFallback } from "./alert-recipient-fallback";

describe("emitWithRecipientFallback when a source requires a recipient", () => {
  it("does not spend the primary key on an empty audience and requires the admin fallback to resolve", async () => {
    const emit = vi
      .fn()
      .mockRejectedValueOnce(
        new NoEligibleAlertRecipientsError("m19.triage.mandatory_escalation_sla_breached"),
      )
      .mockResolvedValueOnce({ alertId: "fallback-alert", resolvedRecipientCount: 1 });
    const result = await emitWithRecipientFallback(
      { emit } as unknown as AlertEmitter,
      "org-1",
      {
        eventType: "m19.triage.mandatory_escalation_sla_breached",
        severity: "critical",
        correlationId: "outbox:mandatory:outbox-1",
        payload: { escalationId: "escalation-1" },
      },
      undefined,
      { requireRecipients: true },
    );

    expect(result).toEqual({ alertId: "fallback-alert", resolvedRecipientCount: 1 });
    expect(emit).toHaveBeenNthCalledWith(
      1,
      "org-1",
      expect.objectContaining({
        eventType: "m19.triage.mandatory_escalation_sla_breached",
        requireRecipients: true,
      }),
    );
    expect(emit).toHaveBeenNthCalledWith(
      2,
      "org-1",
      expect.objectContaining({
        eventType: "m30.alerts.recipient_fallback",
        correlationId: "outbox:mandatory:outbox-1:fb",
        requireRecipients: true,
        payload: expect.objectContaining({
          originalEventType: "m19.triage.mandatory_escalation_sla_breached",
          escalationId: "escalation-1",
        }),
      }),
    );
  });

  it("lets an unresolved fallback fail the outbox consumer instead of returning success", async () => {
    const noRecipients = new NoEligibleAlertRecipientsError("no recipients");
    const emit = vi.fn().mockRejectedValue(noRecipients);
    await expect(
      emitWithRecipientFallback(
        { emit } as unknown as AlertEmitter,
        "org-1",
        {
          eventType: "m19.triage.mandatory_escalation_sla_breached",
          severity: "critical",
          correlationId: "outbox:mandatory:outbox-2",
          payload: {},
        },
        undefined,
        { requireRecipients: true },
      ),
    ).rejects.toBe(noRecipients);
  });
});
