// apps/backend/src/modules/35-subscription/billing-runtime/webhook-payload-retention.ts
//
// Retention for the sealed Stripe webhook payload (`stripe_webhook_event.payload_ciphertext`). Off unless
// STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS is set (see bootstrap/webhook-retention-env.ts). When it is, an event that finished
// processing (`processed_at` set) more than that many days ago has its payload cleared to the empty string; the row itself, its
// timestamps, its attempt count and its write-audit trail stay. An event that has not finished processing keeps its payload however
// old it is: the handler (or an operator's re-run of it) still needs it.
//
// The table is platform-only (no tenant grant, RLS forced), so this runs on the platform runner, an audited platform transaction,
// exactly like the handler job next to it. The M4 write-audit trigger on the table records every cleared row (the payload columns are
// scrubbed from the audit copy). Idempotent: a cleared row no longer matches, so a second run changes nothing.
import { schema } from "@chartwarden/db";
import { and, isNotNull, lt, ne } from "drizzle-orm";
import type { M35JobDeps } from "./jobs";

const DAY_MS = 86_400_000;

/** What a cleared payload holds. The column is NOT NULL, and an empty string is never a valid stored payload. */
export const CLEARED_PAYLOAD = "";

/** Events that finished processing before this instant are past retention. */
export function retentionCutoff(now: Date, retentionDays: number): Date {
  return new Date(now.getTime() - retentionDays * DAY_MS);
}

/** Clears the payload of every processed event past retention. Returns how many rows it cleared. */
export async function purgeProcessedWebhookPayloads(
  deps: Pick<M35JobDeps, "platformRunner" | "now" | "log">,
  retentionDays: number,
): Promise<number> {
  const WH = schema.stripeWebhookEvent;
  const cutoff = retentionCutoff((deps.now ?? (() => new Date()))(), retentionDays);
  // ponytail: one statement over every eligible row (the table holds one row per Stripe event, so a backlog is small); batch it if it ever is not
  const cleared = await deps.platformRunner((tx) =>
    tx
      .update(WH)
      .set({ payloadCiphertext: CLEARED_PAYLOAD })
      .where(
        and(
          isNotNull(WH.processedAt),
          lt(WH.processedAt, cutoff),
          ne(WH.payloadCiphertext, CLEARED_PAYLOAD),
        ),
      )
      .returning({ id: WH.id }),
  );
  if (cleared.length > 0) {
    deps.log?.("stripe webhook payload retention cleared payloads", {
      cleared: cleared.length,
      retentionDays,
    });
  }
  return cleared.length;
}
