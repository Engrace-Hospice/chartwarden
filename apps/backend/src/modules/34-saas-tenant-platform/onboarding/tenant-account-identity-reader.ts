import type { DbClient } from "@chartwarden/db";
import { TenantAccountRepository } from "@chartwarden/saas-tenant-platform";

/** Minimal tenant-account facts needed by isolated qualification guards. Caller owns the org-context transaction. */
export interface TenantAccountIdentityFacts {
  readonly status: string;
  readonly legalBusinessName: string;
  readonly activatedAt: Date | null;
}

/** Read M34-owned tenant identity facts from the caller's transaction through M34's repository. */
export async function readTenantAccountIdentityFactsOnTx(
  tx: DbClient,
  organizationId: string,
): Promise<TenantAccountIdentityFacts | null> {
  const account = await new TenantAccountRepository(tx).findByOrganizationId(organizationId);
  return account
    ? {
        status: account.status,
        legalBusinessName: account.legalBusinessName,
        activatedAt: account.activatedAt,
      }
    : null;
}
