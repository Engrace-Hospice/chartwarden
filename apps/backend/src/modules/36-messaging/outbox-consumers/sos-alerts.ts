// M36's durable consumer for M20's source-owned SOS lifecycle events.
// M20 remains authoritative for the SOS; M36 persists/routs notifications only.
import type { AlertEmitter, AlertSeverity } from "@chartwarden/messaging";
import type {
  DispatchableOutboxEvent,
  OutboxConsumerBinding,
} from "../../../bootstrap/outbox-dispatcher";

export const M36_SOS_ALERT_EVENT_TYPES = [
  "m20.safety.sos_alert_raised",
  "m20.safety.sos_alert_escalated",
  "m20.safety.sos_terminus_reached",
  "m20.safety.sos_alert_acknowledged",
  "m20.safety.sos_alert_resolved",
] as const;

const CONSUMER_NAME = "m36.sos-alerts";

interface SosAlertPlan {
  readonly severity: AlertSeverity;
  readonly correlationKey: string;
  readonly eventTimeKey: string;
  readonly eventTime: string;
  readonly safe: Record<string, unknown>;
}

function payloadOf(event: DispatchableOutboxEvent): Record<string, unknown> {
  const payload = event.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error(`${CONSUMER_NAME}: ${event.eventType} payload must be an object`);
  }
  return payload as Record<string, unknown>;
}

function requiredString(payload: Record<string, unknown>, key: string, eventType: string): string {
  const value = payload[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${CONSUMER_NAME}: ${eventType} payload has no ${key}`);
  }
  return value;
}

function optionalString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function planFor(event: DispatchableOutboxEvent): SosAlertPlan {
  const payload = payloadOf(event);
  const sosAlertId = requiredString(payload, "sosAlertId", event.eventType);
  const providerEntityId = requiredString(payload, "providerEntityId", event.eventType);
  // Pre-NTF-S2 pending rows may omit this field. M20's resolver retrieves the source owner using
  // the tenant-scoped SOS id, preserving replay compatibility without guessing a recipient.
  const postedByMembershipId = optionalString(payload, "postedByMembershipId");
  const base = {
    sosAlertId,
    providerEntityId,
    ...(postedByMembershipId ? { postedByMembershipId } : {}),
    deepLink: `/safety/sos/${encodeURIComponent(sosAlertId)}`,
  };

  switch (event.eventType) {
    case "m20.safety.sos_alert_raised": {
      const eventTime = requiredString(payload, "postedAt", event.eventType);
      return {
        severity: "critical",
        correlationKey: sosAlertId,
        eventTimeKey: "postedAt",
        eventTime,
        safe: { ...base, message: "An SOS alert requires immediate attention." },
      };
    }
    case "m20.safety.sos_alert_escalated": {
      const fromTier = requiredString(payload, "fromTier", event.eventType);
      const toTier = requiredString(payload, "toTier", event.eventType);
      const eventTime = requiredString(payload, "escalatedAt", event.eventType);
      return {
        severity: "critical",
        correlationKey: `${sosAlertId}:${fromTier}:${toTier}`,
        eventTimeKey: "escalatedAt",
        eventTime,
        safe: {
          ...base,
          fromTier,
          toTier,
          message: "An SOS alert has escalated and needs attention.",
        },
      };
    }
    case "m20.safety.sos_terminus_reached": {
      const loopIteration = payload.loopIteration;
      if (!Number.isInteger(loopIteration) || (loopIteration as number) < 0) {
        throw new Error(`${CONSUMER_NAME}: ${event.eventType} payload has invalid loopIteration`);
      }
      const eventTime = requiredString(payload, "terminusReachedAt", event.eventType);
      return {
        severity: "critical",
        correlationKey: `${sosAlertId}:${loopIteration}`,
        eventTimeKey: "terminusReachedAt",
        eventTime,
        safe: {
          ...base,
          loopIteration,
          message: "An unanswered SOS alert reached the final escalation stage.",
        },
      };
    }
    case "m20.safety.sos_alert_acknowledged": {
      const eventTime = requiredString(payload, "acknowledgedAt", event.eventType);
      return {
        severity: "warn",
        correlationKey: `${sosAlertId}:acknowledged`,
        eventTimeKey: "acknowledgedAt",
        eventTime,
        safe: { ...base, message: "A responder acknowledged an SOS alert." },
      };
    }
    case "m20.safety.sos_alert_resolved": {
      const eventTime = requiredString(payload, "resolvedAt", event.eventType);
      return {
        severity: "info",
        correlationKey: `${sosAlertId}:resolved`,
        eventTimeKey: "resolvedAt",
        eventTime,
        safe: { ...base, message: "An SOS alert was resolved." },
      };
    }
    default:
      throw new Error(`${CONSUMER_NAME}: unexpected event ${event.eventType}`);
  }
}

/** A replay uses the same alert correlation id; distinct SOS ids and terminus loops stay independent. */
export function buildM36SosAlertConsumer(alerts: AlertEmitter): OutboxConsumerBinding {
  return {
    consumerName: CONSUMER_NAME,
    consumerModule: "m36",
    eventTypes: M36_SOS_ALERT_EVENT_TYPES,
    async handle(event) {
      const plan = planFor(event);
      const { resolvedRecipientCount } = await alerts.emit(event.organizationId, {
        eventType: event.eventType,
        severity: plan.severity,
        correlationId: `outbox:${event.eventType}:${plan.correlationKey}`,
        requireRecipients: true,
        payload: {
          eventType: event.eventType,
          [plan.eventTimeKey]: plan.eventTime,
          ...plan.safe,
        },
      });
      // Defensive for AlertEmitter implementations that have not adopted requireRecipients yet.
      if (resolvedRecipientCount === 0) {
        throw new Error(`${CONSUMER_NAME}: ${event.eventType} resolved no eligible recipients`);
      }
    },
  };
}

export { planFor as planSosAlert };
