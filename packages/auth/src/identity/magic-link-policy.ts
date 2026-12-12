// @chartwarden/auth · identity — who may sign in with a stock e-mailed magic link (M2, SECURITY_HARDENING §5.1.6/§5.1.7).
//
// Better Auth's magic-link verification signs in on the inbox alone, so the link is accepted only for accounts whose
// sign-in is the inbox alone: portal invitees. It is not accepted for any account that has
//   - an enrolled second factor (a verified authenticator secret or a registered passkey), or
//   - a staff or platform membership (any status but revoked).
// Those accounts sign in with a password and their second factor. Auditor, collaborator and funeral-home links are a
// different mechanism (they mint their own sessions) and never reach this policy.
//
// The first organisation administrator is not affected: that invitation is accepted through the password-reset e-mail,
// which leaves the second factor in force.
import { type DbClient, schema } from "@chartwarden/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";

export interface MagicLinkPolicy {
  /** May this existing account sign in with a stock magic link? A failure to decide throws, which is a refusal. */
  mayUseMagicLink(userId: string): Promise<boolean>;
}

/**
 * The production policy, over the identity tables. Memberships are RLS-scoped and the user has no organisation yet, so
 * they are read through M2's `m2_list_own_memberships` SECURITY DEFINER function (migration 0231), as the picker is.
 */
export function createDbMagicLinkPolicy(db: DbClient): MagicLinkPolicy {
  return {
    async mayUseMagicLink(userId) {
      const authenticators = await db
        .select({ id: schema.twoFactor.id })
        .from(schema.twoFactor)
        .where(and(eq(schema.twoFactor.userId, userId), eq(schema.twoFactor.verified, true)))
        .limit(1);
      if (authenticators.length > 0) return false;
      const passkeys = await db
        .select({ id: schema.passkey.id })
        .from(schema.passkey)
        .where(and(eq(schema.passkey.userId, userId), isNotNull(schema.passkey.publicKey)))
        .limit(1);
      if (passkeys.length > 0) return false;
      const result = await db.execute(
        sql`SELECT status FROM m2_list_own_memberships(${userId}::uuid)`,
      );
      // No row list is not "no memberships": a driver that answers in another shape must refuse, never allow.
      const rows = Array.isArray(result) ? result : (result as { rows?: unknown }).rows;
      if (!Array.isArray(rows)) throw new Error("membership lookup returned no row list");
      return !rows.some((row: { status?: string }) => row.status !== "revoked");
    },
  };
}
