// apps/backend/src/modules/03-authorization/break-glass-policy-store.ts — the durable break-glass policy store (CW-AC-03).
//
// Reads and writes the two M3 keys inside `organization.settings` (M1's table, M3's registered keys), run in
// `withOrgContext` so RLS scopes the row by `app.org_id`. A write merges only the keys the patch names, so it never
// clobbers another module's key, and it takes the row FOR UPDATE so two concurrent changes each report the value they
// actually replaced. The `organization_audit` write-audit trigger records the old and new row; the route adds the
// domain event (`m3.breakglass.policy_changed`) beside it.
import type { DbClient } from "@chartwarden/db";
import { schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { eq, sql } from "drizzle-orm";
import {
  type BreakGlassPolicyStore,
  policyPatchToSettings,
  readBreakGlassPolicy,
} from "./break-glass-policy";

const ORG = schema.organizations;

const settingsOf = (row: { settings: unknown } | undefined): Record<string, unknown> | null =>
  (row?.settings ?? null) as Record<string, unknown> | null;

/** The live policy store over the pooled Drizzle client (org-scoped under RLS). */
export function createDbBreakGlassPolicyStore(db: DbClient): BreakGlassPolicyStore {
  return {
    get: (organizationId) =>
      withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
        const [row] = await tx
          .select({ settings: ORG.settings })
          .from(ORG)
          .where(eq(ORG.id, organizationId))
          .limit(1);
        return readBreakGlassPolicy(settingsOf(row));
      }),

    update: (organizationId, actorUserId, patch) =>
      withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
        const [current] = await tx
          .select({ settings: ORG.settings })
          .from(ORG)
          .where(eq(ORG.id, organizationId))
          .for("update")
          .limit(1);
        if (!current) throw new Error("organization not found for the break-glass policy update");
        const written = JSON.stringify(policyPatchToSettings(patch));
        const [updated] = await tx
          .update(ORG)
          .set({
            settings: sql`coalesce(${ORG.settings}, '{}'::jsonb) || ${written}::jsonb`,
            updatedAt: new Date(),
          })
          .where(eq(ORG.id, organizationId))
          .returning({ settings: ORG.settings });
        return {
          before: readBreakGlassPolicy(settingsOf(current)),
          after: readBreakGlassPolicy(settingsOf(updated)),
        };
      }),
  };
}
