// apps/backend/src/modules/02-identity/portal-invitee-user.ts — GAP-092. M2's identity primitive for M31's portal
// invitations: find-or-create the `user` an invited caregiver will sign in as, and mark its email verified once the
// emailed single-use token is presented.
//
// `user` is M2's table (M31's `portal_account.user_id` is a real FK to it), so the write lives here and is injected
// into M31 as a locally-declared PORT at the composition root — M31 takes no M2 edge and never touches `user`.
// Mirrors the M34 first-admin precedent: insert-on-conflict-do-nothing keyed on the unique email, then re-select.
// An EXISTING user (a clinician who is also a family caregiver, or a second invitation to the same person) is reused
// as-is — their name and verification state are never overwritten by an invitation.
import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, sql } from "drizzle-orm";

const USERS = schema.users;

/** An identity write on behalf of an invitation names no acting human (the M4 audit trigger maps "" to NULL). */
const SYSTEM_USER_ID = "";

export interface PortalInviteeUserPort {
  ensureUser(
    organizationId: string,
    input: { readonly email: string; readonly displayName: string },
  ): Promise<{ readonly userId: string }>;
  claimMailboxInTx(tx: DbClient, userId: string): Promise<void>;
}

/** Whether the person has an accepted portal account at another organization; an unanswered invitation is not one. */
export async function holdsPortalAccountElsewhere(
  db: DbClient,
  userId: string,
  organizationId: string,
): Promise<boolean> {
  const result = await db.execute(
    sql`SELECT organization_id, account_status FROM m31_list_own_portal_accounts(${userId}::uuid)`,
  );
  const rows =
    (result as unknown as { rows?: { organization_id: string; account_status: string }[] }).rows ??
    [];
  return rows.some(
    (row) => row.organization_id !== organizationId && row.account_status !== "invited",
  );
}

/**
 * First verification of the address: earlier sign-in state is cleared and second factors stay. A verified identity is
 * left as it is.
 */
export async function claimMailbox(tx: DbClient, userId: string): Promise<void> {
  const claimed = await tx
    .update(USERS)
    .set({
      emailVerified: true,
      credentialState: "active",
      credentialStateReason: null,
      updatedAt: new Date(),
    })
    .where(and(eq(USERS.id, userId), eq(USERS.emailVerified, false)))
    .returning({ id: USERS.id });
  if (claimed.length === 0) return;
  await tx.delete(schema.accounts).where(eq(schema.accounts.userId, userId));
  await tx.delete(schema.passkey).where(eq(schema.passkey.userId, userId));
  await tx.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  await tx.delete(schema.verifications).where(eq(schema.verifications.value, userId));
}

export function createPortalInviteeUserPort(db: DbClient): PortalInviteeUserPort {
  return {
    async ensureUser(organizationId, input) {
      const email = input.email.trim().toLowerCase();
      return withOrgContext(db, { organizationId, userId: SYSTEM_USER_ID }, async (scoped) => {
        const tx = scoped as unknown as DbClient;
        await tx
          .insert(USERS)
          .values({ email, emailVerified: false, name: input.displayName })
          .onConflictDoNothing({ target: USERS.email });
        const [user] = await tx
          .select({ id: USERS.id })
          .from(USERS)
          .where(eq(USERS.email, email))
          .limit(1);
        if (!user) throw new Error("portal invitee user resolution failed");
        return { userId: user.id };
      });
    },

    claimMailboxInTx: claimMailbox,
  };
}
