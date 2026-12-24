import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, isNull, sql } from "drizzle-orm";

const FIXTURE_ORG_SLUG = "juniper-valley-hospice-uat";
const FIXTURE_ORG_NAME = "Juniper Valley Hospice UAT";
const FIXTURE_PROVIDER_CCN = "SYN001";
const FIXTURE_PROVIDER_NPI = "1234567893";

export interface BillingUat1dSyntheticEvidenceTarget {
  readonly project: string;
  readonly databaseName: string;
  readonly processRole: "api" | "worker";
}

type UatEnv = Readonly<Record<string, string | undefined>>;

function refuse(): never {
  throw new Error("Billing UAT synthetic evidence requires the verified task-owned UAT1D runtime");
}

/** Environment values identify the expected task runtime; the connected database is verified separately below. */
export function billingUat1dSyntheticEvidenceTargetFromEnv(
  env: UatEnv,
): BillingUat1dSyntheticEvidenceTarget | null {
  const fixture = env.CHARTWARDEN_BIL_UAT_FIXTURE?.trim();
  const project = env.CHARTWARDEN_BIL_UAT_PROJECT?.trim();
  const databaseName = env.CHARTWARDEN_BIL_UAT_DATABASE_NAME?.trim();
  if (!fixture && !project && !databaseName) return null;
  if (fixture !== "1" || !project || !databaseName || env.NODE_ENV !== "development")
    return refuse();
  if (env.PROCESS_ROLE !== "api" && env.PROCESS_ROLE !== "worker") return refuse();

  const projectMatch = /^chartwarden-bil-uat1d-([a-f0-9]{8})$/.exec(project);
  const databaseMatch = /^chartwarden_biluat1c_([a-f0-9]{8})$/.exec(databaseName);
  if (!projectMatch || !databaseMatch || projectMatch[1] !== databaseMatch[1]) return refuse();

  try {
    const databaseUrl = new URL(env.DATABASE_URL ?? "");
    if (
      !["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
      databaseUrl.hostname !== "postgres" ||
      databaseUrl.username !== "chartwarden_app" ||
      databaseUrl.pathname.slice(1) !== databaseName
    ) {
      return refuse();
    }
  } catch {
    return refuse();
  }

  return { project, databaseName, processRole: env.PROCESS_ROLE };
}

/** Refuse a lookalike environment even when the process configuration has the UAT marker. */
export async function assertBillingUat1dDatabaseIdentity(
  db: DbClient,
  target: BillingUat1dSyntheticEvidenceTarget,
): Promise<void> {
  const result = await db.execute(
    sql`SELECT current_database()::text AS database_name,
               current_user::text AS role_name,
               r.rolsuper AS is_superuser,
               r.rolbypassrls AS bypasses_rls
          FROM pg_roles r
         WHERE r.rolname = current_user`,
  );
  const row = (result as unknown as { rows?: Array<Record<string, unknown>> }).rows?.[0];
  if (
    row?.database_name !== target.databaseName ||
    row.role_name !== "chartwarden_app" ||
    row.is_superuser !== false ||
    row.bypasses_rls !== false
  ) {
    refuse();
  }
}

export interface BillingUat1dSyntheticEvidenceAccess {
  readonly allowSyntheticLocalWageIndexForOrg: (
    organizationId: string,
    userId: string,
  ) => Promise<boolean>;
  readonly allowSyntheticM40EvidenceForOrg: (organizationId: string) => Promise<boolean>;
}

export interface BillingUat1dTenantAccountFacts {
  readonly status: string;
  readonly activatedAt: Date | string | null;
}

type ReadTenantAccountFactsOnTx = (
  tx: DbClient,
  organizationId: string,
) => Promise<BillingUat1dTenantAccountFacts | null>;

/**
 * Rechecks the fictional org/provider through the app-role RLS path on every use. The wage-index
 * exception is limited to an active billing-finance member whose default provider is this exact
 * fixture provider; M40 test evidence is limited to the exact UAT organization and provider. No
 * record is created or promoted by this reader.
 */
export function createBillingUat1dSyntheticEvidenceAccess(
  db: DbClient,
  target: BillingUat1dSyntheticEvidenceTarget,
  readTenantAccountFactsOnTx: ReadTenantAccountFactsOnTx,
): BillingUat1dSyntheticEvidenceAccess {
  async function fixtureProviderIdForOrg(organizationId: string): Promise<string | null> {
    return withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const identityResult = await tx.execute(
        sql`SELECT current_database()::text AS database_name,
                   current_user::text AS role_name,
                   r.rolsuper AS is_superuser,
                   r.rolbypassrls AS bypasses_rls
              FROM pg_roles r
             WHERE r.rolname = current_user`,
      );
      const identity = (identityResult as unknown as { rows?: Array<Record<string, unknown>> })
        .rows?.[0];
      if (
        identity?.database_name !== target.databaseName ||
        identity.role_name !== "chartwarden_app" ||
        identity.is_superuser !== false ||
        identity.bypasses_rls !== false
      ) {
        return null;
      }
      const [organization] = await tx
        .select({ id: schema.organizations.id })
        .from(schema.organizations)
        .where(
          and(
            eq(schema.organizations.id, organizationId),
            eq(schema.organizations.slug, FIXTURE_ORG_SLUG),
            eq(schema.organizations.displayName, FIXTURE_ORG_NAME),
            eq(schema.organizations.status, "active"),
          ),
        )
        .limit(1);
      const tenant = await readTenantAccountFactsOnTx(tx as DbClient, organizationId);
      const [provider] = await tx
        .select({ id: schema.providerEntities.id })
        .from(schema.providerEntities)
        .where(
          and(
            eq(schema.providerEntities.organizationId, organizationId),
            eq(schema.providerEntities.ccn, FIXTURE_PROVIDER_CCN),
            eq(schema.providerEntities.npi, FIXTURE_PROVIDER_NPI),
            eq(schema.providerEntities.status, "active"),
          ),
        )
        .limit(1);
      return organization && tenant?.status === "active" && tenant.activatedAt && provider
        ? provider.id
        : null;
    });
  }

  return {
    async allowSyntheticLocalWageIndexForOrg(organizationId, userId) {
      const providerEntityId = await fixtureProviderIdForOrg(organizationId);
      if (!providerEntityId) return false;
      // The ordinary worker actor intentionally has no user ID. In this exact task-owned worker
      // composition, the verified runtime and fixture tenant/provider are the authority for the
      // local-only neutral factor; no such allowance exists in production or shared staging.
      if (target.processRole === "worker" && userId === "") return true;
      if (!userId) return false;
      return withOrgContext(db, { organizationId, userId }, async (tx) => {
        const [member] = await tx
          .select({ id: schema.memberships.id })
          .from(schema.memberships)
          .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
          .innerJoin(
            schema.membershipRoles,
            and(
              eq(schema.membershipRoles.membershipId, schema.memberships.id),
              eq(schema.membershipRoles.organizationId, organizationId),
            ),
          )
          .innerJoin(schema.roles, eq(schema.roles.id, schema.membershipRoles.roleId))
          .where(
            and(
              eq(schema.memberships.organizationId, organizationId),
              eq(schema.memberships.defaultProviderEntityId, providerEntityId),
              eq(schema.memberships.userId, userId),
              eq(schema.memberships.status, "active"),
              eq(schema.users.status, "active"),
              eq(schema.roles.organizationId, organizationId),
              eq(schema.roles.key, "billing_manager"),
              eq(schema.roles.category, "billing_finance"),
              eq(schema.roles.enabled, true),
              isNull(schema.membershipRoles.expiresAt),
            ),
          )
          .limit(1);
        return Boolean(member);
      });
    },
    async allowSyntheticM40EvidenceForOrg(organizationId) {
      return Boolean(await fixtureProviderIdForOrg(organizationId));
    },
  };
}

export const billingUat1dSyntheticEvidenceTargetForTests = {
  fixtureOrgSlug: FIXTURE_ORG_SLUG,
  fixtureProviderCcn: FIXTURE_PROVIDER_CCN,
} as const;
