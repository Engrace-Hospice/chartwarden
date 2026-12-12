// apps/backend/src/bootstrap/webhook-retention-env.ts - the retention setting for stored Stripe webhook payloads.
//
// STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS: unset or blank keeps every sealed payload (the default); a whole number of days from 1 to
// MAX_STRIPE_PAYLOAD_RETENTION_DAYS clears the sealed payload of an event that finished processing that many days ago. Anything else
// stops the boot with a message naming the variable, never the value.
export const STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV = "STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS";
export const MAX_STRIPE_PAYLOAD_RETENTION_DAYS = 3650;

const WHOLE_NUMBER = /^[0-9]{1,5}$/;

/** `null` when the value is usable (or unset), else the rule it breaks. */
export function stripePayloadRetentionProblem(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const days = WHOLE_NUMBER.test(value) ? Number(value) : Number.NaN;
  return days >= 1 && days <= MAX_STRIPE_PAYLOAD_RETENTION_DAYS
    ? null
    : `must be a whole number of days from 1 to ${MAX_STRIPE_PAYLOAD_RETENTION_DAYS}, or unset to keep payloads`;
}

/** The retention in days, or `undefined` when unset (keep every payload). Throws on an invalid value, without echoing it. */
export function stripePayloadRetentionDaysFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): number | undefined {
  const raw = env[STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV];
  const problem = stripePayloadRetentionProblem(raw);
  if (problem) throw new Error(`${STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV} ${problem}`);
  const value = raw?.trim();
  return value ? Number(value) : undefined;
}
