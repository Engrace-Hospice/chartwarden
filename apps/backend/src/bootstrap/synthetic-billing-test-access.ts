import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, like } from "drizzle-orm";

const SYNTHETIC_ORG_SLUG = "claimmd-test-hospice";
const SYNTHETIC_TENANT_NAME = "ChartWarden Synthetic ClaimMD Hospice";
const SYNTHETIC_USER_EMAIL_PATTERN = "%@claimmd-test.example.test";
const LOCAL_DB_NAME = "bilch1t";
const LOCAL_DB_HOST = "postgres";

export interface SyntheticBillingTestTarget {
  readonly organizationId: string;
  /** Absent for the original Claim.MD fixture. */
  readonly transportMode?: "stedi_test";
  /** The billing-preparation user. Only this user receives the assembly entitlement exception. */
  readonly userId: string;
  /** Optional separately authenticated synthetic clinician who may use the M6 test routes. */
  readonly clinicianUserId?: string;
}

export interface SyntheticBillingTestIdentityFacts {
  readonly organizationId: string;
  readonly userId: string;
  readonly organizationSlug: string;
  readonly organizationStatus: string;
  readonly organizationDisplayName: string;
  readonly tenantStatus: string;
  readonly tenantLegalBusinessName: string;
  readonly tenantActivatedAt: Date | string | null;
  readonly membershipStatus: string;
  readonly userStatus: string;
  readonly userEmail: string | null;
}

type SyntheticBillingTestEnv = Readonly<Record<string, string | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type TenantAccountFacts = {
  readonly status: string;
  readonly legalBusinessName: string;
  readonly activatedAt: Date | string | null;
};
type TenantAccountFactsReader = (
  tx: unknown,
  organizationId: string,
) => Promise<TenantAccountFacts | null>;

function failConfiguration(): never {
  throw new Error(
    "synthetic billing test access requires a local API, the isolated bilch1t database, and the verified Claim.MD test account",
  );
}

/**
 * Operator activation is disabled unless BOTH target ids are explicitly configured. If either is set, every local-environment,
 * account, database and fallback check must pass; a production or partial configuration refuses backend startup.
 */
export function syntheticBillingTestTargetFromEnv(
  env: SyntheticBillingTestEnv,
): SyntheticBillingTestTarget | null {
  const organizationId = env.SYNTHETIC_BILLING_TEST_ORG_ID?.trim() ?? "";
  const userId = env.SYNTHETIC_BILLING_TEST_USER_ID?.trim() ?? "";
  const clinicianUserId = env.SYNTHETIC_BILLING_TEST_CLINICIAN_USER_ID?.trim() ?? "";
  if (!organizationId && !userId) return null;
  if (!organizationId || !userId || !UUID.test(organizationId) || !UUID.test(userId)) {
    return failConfiguration();
  }
  if (clinicianUserId && (!UUID.test(clinicianUserId) || clinicianUserId === userId)) {
    return failConfiguration();
  }

  const stedi = env.SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT === "1";
  if (env.NODE_ENV !== "development" || env.PROCESS_ROLE !== "api") {
    return failConfiguration();
  }
  if (stedi) {
    if (
      env.CLEARINGHOUSE_VENDOR === "stedi" ||
      env.STEDI_API_KEY ||
      env.STEDI_TEST_KEY_IS_TEST !== "yes" ||
      env.STEDI_TEST_ACCOUNT_REFERENCE !== "engrace-hospice-test"
    )
      return failConfiguration();
  } else if (
    env.CLEARINGHOUSE_VENDOR !== "claimmd" ||
    env.CLAIMMD_ACCOUNT_USAGE !== "test" ||
    env.CLAIMMD_ACCOUNT_REFERENCE !== "claimmd-test-main"
  )
    return failConfiguration();

  try {
    const databaseUrl = new URL(env.DATABASE_URL ?? "");
    const authUrl = new URL(env.BETTER_AUTH_URL ?? "");
    const databaseName = databaseUrl.pathname.replace(/^\//, "");
    const fallbackOrgIds = (env.CLEARINGHOUSE_ENV_FALLBACK_ORG_IDS ?? "")
      .split(",")
      .map((id) => id.trim().toLowerCase())
      .filter(Boolean);
    if (databaseUrl.protocol !== "postgres:" && databaseUrl.protocol !== "postgresql:") {
      return failConfiguration();
    }
    if (
      databaseUrl.hostname !== (stedi ? "127.0.0.1" : LOCAL_DB_HOST) ||
      databaseUrl.username !== "chartwarden_app" ||
      databaseName !== (stedi ? "bilch2r1" : LOCAL_DB_NAME) ||
      (stedi && databaseUrl.port !== "55441") ||
      authUrl.protocol !== "http:" ||
      authUrl.hostname !== (stedi ? "127.0.0.1" : "localhost") ||
      !(stedi ? authUrl.port === "3001" : ["3000", "53000"].includes(authUrl.port)) ||
      fallbackOrgIds.includes(organizationId.toLowerCase())
    ) {
      return failConfiguration();
    }
  } catch {
    return failConfiguration();
  }

  return {
    organizationId,
    userId,
    ...(stedi ? { transportMode: "stedi_test" as const } : {}),
    ...(clinicianUserId ? { clinicianUserId } : {}),
  };
}

/** Pure DB-facts predicate; all values are server-read, never supplied by a request. */
export function syntheticBillingTestIdentityMatches(
  target: SyntheticBillingTestTarget,
  facts: SyntheticBillingTestIdentityFacts,
): boolean {
  const stedi = target.transportMode === "stedi_test";
  return (
    facts.organizationId === target.organizationId &&
    (facts.userId === target.userId || facts.userId === target.clinicianUserId) &&
    facts.organizationSlug === (stedi ? "stedi-test-hospice" : SYNTHETIC_ORG_SLUG) &&
    facts.organizationStatus === "created" &&
    facts.organizationDisplayName ===
      (stedi ? "ChartWarden Synthetic Stedi Hospice" : SYNTHETIC_TENANT_NAME) &&
    facts.tenantStatus === "onboarding" &&
    facts.tenantLegalBusinessName ===
      (stedi ? "ChartWarden Synthetic Stedi Hospice" : SYNTHETIC_TENANT_NAME) &&
    facts.tenantActivatedAt === null &&
    facts.membershipStatus === "active" &&
    facts.userStatus === "active" &&
    facts.userEmail
      ?.toLowerCase()
      .endsWith(stedi ? "@stedi-test.example.test" : "@claimmd-test.example.test") === true
  );
}

/** Actual application-role/RLS-backed lookup for the one configured user and synthetic tenant. */
export function createSyntheticBillingTestAccessReader(
  db: DbClient,
  target: SyntheticBillingTestTarget,
  readTenantAccountFacts: TenantAccountFactsReader,
): (organizationId: string, userId: string) => Promise<boolean> {
  return async (organizationId, userId) => {
    if (
      organizationId !== target.organizationId ||
      (userId !== target.userId && userId !== target.clinicianUserId)
    )
      return false;
    const facts = await withOrgContext(db, { organizationId, userId }, async (tx) => {
      const tenantAccount = await readTenantAccountFacts(tx, organizationId);
      if (!tenantAccount) return null;
      const rows = await tx
        .select({
          organizationId: schema.organizations.id,
          organizationSlug: schema.organizations.slug,
          organizationStatus: schema.organizations.status,
          organizationDisplayName: schema.organizations.displayName,
          membershipStatus: schema.memberships.status,
          userId: schema.users.id,
          userStatus: schema.users.status,
          userEmail: schema.users.email,
        })
        .from(schema.organizations)
        .innerJoin(
          schema.memberships,
          and(
            eq(schema.memberships.organizationId, schema.organizations.id),
            eq(schema.memberships.userId, userId),
          ),
        )
        .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
        .where(
          and(
            eq(schema.organizations.id, organizationId),
            eq(schema.organizations.status, "created"),
            eq(schema.memberships.status, "active"),
            eq(schema.users.status, "active"),
            like(
              schema.users.email,
              target.transportMode === "stedi_test"
                ? "%@stedi-test.example.test"
                : SYNTHETIC_USER_EMAIL_PATTERN,
            ),
          ),
        )
        .limit(1);
      const identity = rows[0];
      return identity
        ? {
            ...identity,
            tenantStatus: tenantAccount.status,
            tenantLegalBusinessName: tenantAccount.legalBusinessName,
            tenantActivatedAt: tenantAccount.activatedAt,
          }
        : null;
    });
    return facts !== null && syntheticBillingTestIdentityMatches(target, facts);
  };
}

/** Only the billing-preparation account receives the local assembly-only entitlement exception. */
export function createSyntheticBillingPreparationAccessReader(
  db: DbClient,
  target: SyntheticBillingTestTarget,
  readTenantAccountFacts: TenantAccountFactsReader,
): (organizationId: string, userId: string) => Promise<boolean> {
  return createSyntheticBillingTestAccessReader(
    db,
    {
      organizationId: target.organizationId,
      userId: target.userId,
      ...(target.transportMode ? { transportMode: target.transportMode } : {}),
    },
    readTenantAccountFacts,
  );
}

/**
 * The fixed synthetic LOC and care-plan author roles can be granted only to the explicitly
 * configured clinician and only for the active Sample Practice fixture. M3 still applies its
 * normal role.assign permission, scope validation, tenant RLS and audit trail.
 */
export function createSyntheticLocRoleGrantGuard(
  db: DbClient,
  target: SyntheticBillingTestTarget,
): (
  organizationId: string,
  actorUserId: string,
  membershipId: string,
  scope: unknown,
) => Promise<boolean> {
  return async (organizationId, actorUserId, membershipId, scope) => {
    if (
      target.transportMode === "stedi_test" ||
      !target.clinicianUserId ||
      organizationId !== target.organizationId ||
      actorUserId !== target.userId ||
      !isSyntheticLocProviderScope(scope)
    ) {
      return false;
    }
    const facts = await withOrgContext(db, { organizationId, userId: actorUserId }, async (tx) => {
      const [member] = await tx
        .select({ id: schema.memberships.id })
        .from(schema.memberships)
        .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
        .where(
          and(
            eq(schema.memberships.id, membershipId),
            eq(schema.memberships.organizationId, organizationId),
            eq(schema.memberships.userId, target.clinicianUserId!),
            eq(schema.memberships.status, "active"),
            eq(schema.users.status, "active"),
            like(schema.users.email, SYNTHETIC_USER_EMAIL_PATTERN),
          ),
        )
        .limit(1);
      const [provider] = await tx
        .select({ id: schema.providerEntities.id })
        .from(schema.providerEntities)
        .where(
          and(
            eq(schema.providerEntities.organizationId, organizationId),
            eq(schema.providerEntities.npi, "1111111112"),
            eq(schema.providerEntities.status, "active"),
          ),
        )
        .limit(1);
      return member && provider ? { providerEntityId: provider.id } : null;
    });
    return facts !== null && isSyntheticLocProviderScope(scope, facts.providerEntityId);
  };
}

export function isSyntheticLocProviderScope(scope: unknown, providerEntityId?: string): boolean {
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) return false;
  const record = scope as Record<string, unknown>;
  if (
    Object.keys(record).some((key) => key !== "providerEntityIds" && key !== "locationIds") ||
    record.locationIds !== undefined ||
    !Array.isArray(record.providerEntityIds) ||
    record.providerEntityIds.length !== 1 ||
    typeof record.providerEntityIds[0] !== "string"
  ) {
    return false;
  }
  return providerEntityId === undefined || record.providerEntityIds[0] === providerEntityId;
}
