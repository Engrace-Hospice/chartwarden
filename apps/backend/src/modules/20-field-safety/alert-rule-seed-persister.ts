import type { DbClient } from "@chartwarden/db";
import { sql } from "drizzle-orm";
import { M20_ALERT_RULES, seedableM20SosAlertRules } from "./alerts";

export interface M20SosAlertRuleSeedResult {
  readonly seeded: number;
  readonly skipped: number;
  readonly skippedResolvers: readonly string[];
}

/** Idempotently seed M20's five source-owned SOS lifecycle rules as platform defaults. */
export async function wireM20SosAlertRuleSeed(db: DbClient): Promise<M20SosAlertRuleSeedResult> {
  const seedable = seedableM20SosAlertRules();
  for (const rule of seedable) {
    await db.execute(sql`
      SELECT alert_rule_platform_upsert(
        ${rule.eventType},
        ${rule.category},
        ${rule.severityFloor},
        ${rule.recipientResolver},
        ${JSON.stringify(rule.resolverArgs)}::jsonb,
        ${rule.channelsOverride ? JSON.stringify(rule.channelsOverride) : null}::jsonb,
        ${rule.systemLocked},
        ${rule.enabled}
      )
    `);
  }
  const skippedRules = M20_ALERT_RULES.filter((rule) => !seedable.includes(rule));
  return {
    seeded: seedable.length,
    skipped: skippedRules.length,
    skippedResolvers: [...new Set(skippedRules.map((rule) => rule.recipientResolver))].sort(),
  };
}
