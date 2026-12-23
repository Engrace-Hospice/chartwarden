import { type DbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { and, eq, sql } from "drizzle-orm";
import { tenantClaimMdAccountReference } from "./claimmd-evidence/store";
import { credentialAccountReference } from "./credential-account-reference";
import type { ConfigRow } from "./tenant-clearinghouse/config-store";
import type { ClearinghouseSecretCipher } from "./tenant-clearinghouse/secret-cipher";

const ORG_SLUG = "juniper-valley-hospice-uat";
const PROVIDER_CCN = "SYN001";
const PROVIDER_NPI = "1234567893";
const INTERCEPTOR_ORIGIN = "http://claimmd-interceptor:4017";
const EXTERNAL_ORIGIN = "https://svc.claim.md";
const ALLOWED_PATHS = new Set([
  "/services/eligdata/",
  "/services/response/",
  "/services/upload/",
  "/services/uploadlist/",
]);

export type OfflineClaimMdTransaction = "eligibility" | "837i" | "noe" | "notr";

/**
 * Server-composed authority for the disposable Billing UAT Claim.MD contract. This does not make a
 * tenant account live and does not authorize external dispatch. Its transport rewrites a small,
 * fixed set of Claim.MD HTTPS paths to the no-egress UAT interceptor.
 */
export interface OfflineClearinghouseExecution {
  readonly organizationId: string;
  readonly providerEntityId: string;
  /** Stable tenant-owned account reference used by route and evidence rows. */
  readonly accountReference: string;
  /** Purpose-specific SHA-256 credential identity; never the vendor credential itself. */
  readonly credentialReference: string;
  readonly runtimeProject: string;
  readonly databaseName: string;
  /** Date-only clock for this exact offline fixture; ordinary compositions use their real clock. */
  readonly now: () => Date;
  /** Post-window M23 evaluation date, separate from the simulated notice upload/response date. */
  readonly validationNow: () => Date;
  readonly transportIdentity: "billing-uat1f-local-interceptor";
  readonly matchesConfiguration: (organizationId: string, row: ConfigRow) => boolean;
  readonly authorizeConfiguration: (organizationId: string, row: ConfigRow) => Promise<boolean>;
  readonly authorizeRoute: (input: {
    organizationId: string;
    providerEntityId: string;
    accountReference: string;
    usage: string;
    transactionType: string;
    provenance: string;
  }) => Promise<boolean>;
  readonly authorizePendingEnrollment: (input: {
    organizationId: string;
    providerEntityId: string;
    accountReference: string;
    usage: string;
    transactionType: string;
    status: string;
    verificationSource: string | null;
    verificationRef: string | null;
    verifiedByMembershipId: string | null;
    verifiedAt: Date | null;
  }) => Promise<boolean>;
  readonly allowsTransaction: (input: {
    organizationId: string;
    providerEntityId: string;
    accountReference: string;
    usage: string;
    transaction: OfflineClaimMdTransaction;
  }) => Promise<boolean>;
  readonly fetch: typeof fetch;
}

type Env = Readonly<Record<string, string | undefined>>;

function refused(): never {
  throw new Error(
    "offline Claim.MD execution requires the verified task-owned Billing UAT runtime",
  );
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  return (result as { rows?: Array<Record<string, unknown>> } | null)?.rows ?? [];
}

function validIsoDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Returns null when this is an ordinary process; a partial or lookalike opt-in refuses boot. */
export function offlineClearinghouseExecutionFromEnv(input: {
  db: DbClient;
  env: Env;
  cipher: ClearinghouseSecretCipher;
}): OfflineClearinghouseExecution | null {
  const { db, env, cipher } = input;
  const requested = env.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD;
  const runtimeProject = env.CHARTWARDEN_BIL_UAT_PROJECT?.trim() ?? "";
  const databaseName = env.CHARTWARDEN_BIL_UAT_DATABASE_NAME?.trim() ?? "";
  const organizationId = env.CHARTWARDEN_BIL_UAT_ORG_ID?.trim() ?? "";
  const accountKey = env.CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY?.trim() ?? "";
  const referenceDate = env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE?.trim();
  const operationDate = env.CHARTWARDEN_BIL_UAT_OPERATION_DATE?.trim();
  if (requested !== "1") {
    if (requested !== undefined && requested !== "0") return refused();
    return null;
  }

  const projectMatch = /^chartwarden-bil-uat1d-([a-f0-9]{8})$/.exec(runtimeProject);
  const databaseMatch = /^chartwarden_biluat1c_([a-f0-9]{8})$/.exec(databaseName);
  if (
    env.NODE_ENV !== "development" ||
    env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
    (env.PROCESS_ROLE !== "api" && env.PROCESS_ROLE !== "worker") ||
    !projectMatch ||
    !databaseMatch ||
    projectMatch[1] !== databaseMatch[1] ||
    !/^[0-9a-f-]{36}$/i.test(organizationId) ||
    !new RegExp(`^biluat1f:${projectMatch[1]}:[a-f0-9]{64}$`).test(accountKey) ||
    !validIsoDate(referenceDate) ||
    !validIsoDate(operationDate) ||
    operationDate < referenceDate ||
    env.CLAIMMD_ACCOUNT_KEY?.trim() ||
    env.STEDI_API_KEY?.trim() ||
    !env.DATABASE_URL
  ) {
    return refused();
  }
  const validationDate = new Date(Date.parse(`${referenceDate}T00:00:00.000Z`) + 6 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const observedDate = new Date().toISOString().slice(0, 10);
  if (operationDate > validationDate || validationDate > observedDate) return refused();
  let databaseUrl: URL;
  try {
    databaseUrl = new URL(env.DATABASE_URL);
  } catch {
    return refused();
  }
  if (
    !["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
    databaseUrl.hostname !== "postgres" ||
    databaseUrl.username !== "chartwarden_app" ||
    databaseUrl.pathname.slice(1) !== databaseName ||
    databaseName === "bilch1t"
  ) {
    return refused();
  }

  const accountReference = tenantClaimMdAccountReference(organizationId);
  const credentialReference = credentialAccountReference("claimmd", accountKey);
  const expectedFingerprint = cipher.fingerprint("claimmd", accountKey);
  const expectedFingerprintKeyId = cipher.fingerprintKeyId;
  let providerEntityId: string | null = null;
  let identityVerified = false;

  async function verifyRuntimeAndFixture(): Promise<boolean> {
    const identity = rowsOf(
      await db.execute(
        // This is evaluated with the application's real connection pool and role.
        sql`SELECT current_database()::text AS database_name,
                current_user::text AS role_name,
                r.rolsuper AS is_superuser,
                r.rolbypassrls AS bypasses_rls
           FROM pg_roles r WHERE r.rolname = current_user`,
      ),
    )[0];
    if (
      identity?.database_name !== databaseName ||
      identity.role_name !== "chartwarden_app" ||
      identity.is_superuser !== false ||
      identity.bypasses_rls !== false
    ) {
      return false;
    }
    return withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
      const [org] = await tx
        .select({
          id: schema.organizations.id,
          slug: schema.organizations.slug,
          status: schema.organizations.status,
        })
        .from(schema.organizations)
        .where(
          and(eq(schema.organizations.id, organizationId), eq(schema.organizations.slug, ORG_SLUG)),
        )
        .limit(1);
      const [account] = await tx
        .select({
          status: schema.tenantAccount.status,
          activatedAt: schema.tenantAccount.activatedAt,
        })
        .from(schema.tenantAccount)
        .where(eq(schema.tenantAccount.organizationId, organizationId))
        .limit(1);
      const [config] = await tx
        .select()
        .from(schema.tenantClearinghouseConfig)
        .where(eq(schema.tenantClearinghouseConfig.organizationId, organizationId))
        .limit(1);
      const [provider] = await tx
        .select({ id: schema.providerEntities.id })
        .from(schema.providerEntities)
        .where(
          and(
            eq(schema.providerEntities.organizationId, organizationId),
            eq(schema.providerEntities.ccn, PROVIDER_CCN),
            eq(schema.providerEntities.npi, PROVIDER_NPI),
            eq(schema.providerEntities.status, "active"),
          ),
        )
        .limit(1);
      if (
        !org ||
        org.slug !== ORG_SLUG ||
        org.status !== "active" ||
        account?.status !== "active" ||
        account.activatedAt === null ||
        !config ||
        config.vendor !== "claimmd" ||
        config.mode !== "test" ||
        config.status !== "draft" ||
        config.secretCipher === null ||
        config.credentialFingerprint !== expectedFingerprint ||
        config.credentialFingerprintKeyId !== expectedFingerprintKeyId ||
        config.baaVendor !== null ||
        config.baaEffectiveDate !== null ||
        config.baaDocumentRef !== null ||
        config.baaVerifiedAt !== null ||
        config.baaRevokedAt !== null ||
        !provider
      ) {
        return false;
      }
      providerEntityId = provider.id;
      identityVerified = true;
      return true;
    });
  }

  async function authorizedScope(org: string, provider?: string): Promise<boolean> {
    if (org !== organizationId || !(await verifyRuntimeAndFixture())) return false;
    return provider === undefined || provider === providerEntityId;
  }

  const offlineFetch: typeof fetch = async (input, init) => {
    const requestUrl = new URL(input instanceof Request ? input.url : String(input));
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (
      requestUrl.origin !== EXTERNAL_ORIGIN ||
      requestUrl.username ||
      requestUrl.password ||
      requestUrl.search ||
      requestUrl.hash ||
      !ALLOWED_PATHS.has(requestUrl.pathname) ||
      method !== "POST" ||
      (init?.redirect !== undefined && init.redirect !== "error")
    ) {
      throw new Error("offline Claim.MD transport refused an unapproved destination or request");
    }
    const safeHeaders = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    safeHeaders.delete("host");
    const body = init?.body ?? (input instanceof Request ? input.body : undefined);
    return fetch(`${INTERCEPTOR_ORIGIN}${requestUrl.pathname}`, {
      ...init,
      method: "POST",
      headers: safeHeaders,
      ...(body === undefined ? {} : { body }),
      redirect: "error",
      keepalive: false,
    });
  };

  const execution: OfflineClearinghouseExecution = {
    organizationId,
    get providerEntityId() {
      if (!identityVerified || !providerEntityId) return "";
      return providerEntityId;
    },
    accountReference,
    credentialReference,
    runtimeProject,
    databaseName,
    now: () => new Date(`${operationDate}T12:00:00.000Z`),
    validationNow: () => new Date(`${validationDate}T12:00:00.000Z`),
    transportIdentity: "billing-uat1f-local-interceptor",
    matchesConfiguration: (org, row) =>
      org === organizationId &&
      row.organizationId === organizationId &&
      row.vendor === "claimmd" &&
      row.mode === "test" &&
      row.status === "draft" &&
      row.secretCipher !== null &&
      row.credentialFingerprint === expectedFingerprint &&
      row.credentialFingerprintKeyId === expectedFingerprintKeyId &&
      row.baaVendor === null &&
      row.baaEffectiveDate === null &&
      row.baaDocumentRef === null &&
      row.baaVerifiedAt === null &&
      row.baaRevokedAt === null,
    authorizeConfiguration: async (org, row) => {
      if (!(await authorizedScope(org))) return false;
      return execution.matchesConfiguration(org, row);
    },
    authorizeRoute: async (route) =>
      (await authorizedScope(route.organizationId, route.providerEntityId)) &&
      route.accountReference === accountReference &&
      route.usage === "test" &&
      route.transactionType === "837i" &&
      route.provenance === "offline_uat_contract",
    authorizePendingEnrollment: async (enrollment) =>
      (await authorizedScope(enrollment.organizationId, enrollment.providerEntityId)) &&
      enrollment.accountReference === accountReference &&
      enrollment.usage === "test" &&
      enrollment.transactionType === "837i" &&
      enrollment.status === "pending" &&
      enrollment.verificationSource === "offline_uat_contract" &&
      enrollment.verificationRef === `offline:${runtimeProject}:837i` &&
      enrollment.verifiedByMembershipId === null &&
      enrollment.verifiedAt === null,
    allowsTransaction: async (transaction) =>
      (await authorizedScope(transaction.organizationId, transaction.providerEntityId)) &&
      transaction.accountReference === accountReference &&
      transaction.usage === "test" &&
      (transaction.transaction === "eligibility" ||
        transaction.transaction === "837i" ||
        transaction.transaction === "noe"),
    fetch: offlineFetch,
  };
  return execution;
}
