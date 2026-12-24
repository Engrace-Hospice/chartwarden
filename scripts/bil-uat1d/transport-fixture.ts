import { createHash } from "node:crypto";
import { createDbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { NOT_WIRED_TRANSPORT } from "@chartwarden/x12-837-client";
import { and, eq, sql } from "drizzle-orm";
import { buildFoundationSiteReader } from "../../apps/backend/src/bootstrap/foundation-site-reader";
import { buildClearinghouseAuditPort } from "../../apps/backend/src/m23-clearinghouse-audit";
import { createDrizzleAttemptStore } from "../../apps/backend/src/modules/23-billing-medicare/clearinghouse-attempt-store";
import { buildClearinghouseContextPort } from "../../apps/backend/src/modules/23-billing-medicare/jobs/clearinghouse-context";
import { assertNoticeMayTransmit } from "../../apps/backend/src/modules/23-billing-medicare/jobs/notice-external-filing";
import { offlineClearinghouseExecutionFromEnv } from "../../apps/backend/src/modules/23-billing-medicare/offline-clearinghouse-execution";
import { buildDrizzleEdiProfileService } from "../../apps/backend/src/modules/23-billing-medicare/routes/edi-profile-service";
import { buildDrizzleMedicareProviderRoutingService } from "../../apps/backend/src/modules/23-billing-medicare/routes/medicare-provider-routing-service";
import { buildOfflineClaimMdRouteProvisioner } from "../../apps/backend/src/modules/23-billing-medicare/routes/offline-claimmd-route";
import { createTenantClearinghouseRuntime } from "../../apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/resolver";
import {
  type ClearinghouseSecretCipher,
  buildClearinghouseSecretCipherFromEnv,
} from "../../apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/secret-cipher";
import { createTenantClearinghouseService } from "../../apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/service";
import { buildDrizzleTenantClearinghouseRouteService } from "../../apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/tenant-service";
import { buildActiveMedicarePayerByIdReader } from "../../apps/backend/src/modules/40-mdm/active-medicare-payer-reader";

function fail(message: string): never {
  throw new Error(message);
}
const required = (name: string): string => process.env[name]?.trim() || fail(`${name} is required`);
const command = process.argv[2];
const organizationId = required("CHARTWARDEN_BIL_UAT_ORG_ID");
const databaseName = required("CHARTWARDEN_BIL_UAT_DATABASE_NAME");
const runtimeProject = required("CHARTWARDEN_BIL_UAT_PROJECT");
const accountKey = required("CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY");
if (
  process.env.CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD !== "1" ||
  process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" ||
  process.env.NODE_ENV !== "development" ||
  process.env.PROCESS_ROLE !== "api" ||
  process.env.DATABASE_URL?.includes("bilch1t")
)
  fail("transport fixture refused an unrecognized task runtime");

const dbHandle = createDbClient({ connectionString: required("DATABASE_URL"), max: 3 });
const db = dbHandle.db;
const cipher = buildClearinghouseSecretCipherFromEnv(process.env);
if (!cipher) fail("task-local clearinghouse credential encryption is unavailable");
const verifiedCipher: ClearinghouseSecretCipher = cipher;
function requireOfflineExecution() {
  const execution = offlineClearinghouseExecutionFromEnv({
    db,
    env: process.env,
    cipher: verifiedCipher,
    siteReader: buildFoundationSiteReader(),
  });
  if (
    !execution ||
    execution.runtimeProject !== runtimeProject ||
    execution.databaseName !== databaseName
  ) {
    fail("the server-owned offline execution capability did not match the task runtime");
  }
  return execution;
}

async function fixtureActor() {
  return withOrgContext(db, { organizationId, userId: "" }, async (tx) => {
    const result = await tx.execute(sql`
      SELECT m.user_id::text AS user_id, m.id::text AS membership_id
        FROM membership m
        JOIN "user" u ON u.id = m.user_id
        JOIN membership_role mr ON mr.membership_id = m.id AND mr.organization_id = m.organization_id
        JOIN role r ON r.id = mr.role_id AND r.organization_id = m.organization_id
       WHERE m.organization_id = ${organizationId}::uuid
         AND m.status = 'active' AND u.status = 'active'
         AND u.email = 'billing.uat@chartwarden.local' AND r.key = 'billing_manager'
       LIMIT 2
    `);
    const rows =
      (
        result as unknown as {
          rows?: Array<{ user_id: string; membership_id: string }>;
        }
      ).rows ?? [];
    if (rows.length !== 1) fail("the active billing-only UAT membership is missing or ambiguous");
    return { userId: rows[0]!.user_id, membershipId: rows[0]!.membership_id };
  });
}

async function ensureSyntheticAccountAndRoute() {
  const actorFacts = await fixtureActor();
  const actor = {
    organizationId,
    userId: actorFacts.userId,
    membershipId: actorFacts.membershipId,
    roles: ["billing_manager"],
    stepUpRecent: false,
    actorKind: "user",
    request: { correlationId: `offline-uat:${runtimeProject}` },
  } as const;
  const configService = createTenantClearinghouseService({
    cipher: verifiedCipher,
    probes: {},
    isProduction: false,
  });
  const configRoutes = buildDrizzleTenantClearinghouseRouteService({
    db,
    service: configService,
    audit: buildClearinghouseAuditPort(db),
  });
  const existing = await configRoutes.get(actor);
  if (existing.vendor === null) {
    await configRoutes.put(
      actor,
      { vendor: "claimmd", mode: "test", secret: accountKey },
      undefined,
    );
  } else if (
    existing.vendor === "outside" &&
    existing.status === "active" &&
    !existing.hasSecret &&
    existing.baa === null &&
    existing.version !== null
  ) {
    await configRoutes.put(
      actor,
      { vendor: "claimmd", mode: "test", secret: accountKey },
      existing.version,
    );
  } else if (
    existing.vendor !== "claimmd" ||
    existing.mode !== "test" ||
    existing.status !== "draft" ||
    !existing.hasSecret ||
    existing.baa !== null
  ) {
    fail(
      `a conflicting account state exists (${existing.vendor}/${existing.mode ?? "none"}/${existing.status ?? "none"}; BAA=${existing.baa !== null})`,
    );
  }
  const current = await configRoutes.get(actor);
  if (
    current.vendor !== "claimmd" ||
    current.mode !== "test" ||
    current.status !== "draft" ||
    !current.hasSecret ||
    current.baa !== null
  ) {
    fail("synthetic Claim.MD account did not persist as a draft Test account without BAA evidence");
  }
  const [persistedConfig] = await withOrgContext(
    db,
    { organizationId, userId: actor.userId },
    (tx) =>
      tx
        .select()
        .from(schema.tenantClearinghouseConfig)
        .where(eq(schema.tenantClearinghouseConfig.organizationId, organizationId))
        .limit(1),
  );
  // Provision the draft Test account through the owner service first. Offline capability
  // composition validates persisted account facts, so it is derived only after those facts exist.
  const verifiedExecution = requireOfflineExecution();
  const accountAuthorized = persistedConfig
    ? await verifiedExecution.authorizeConfiguration(organizationId, persistedConfig)
    : false;
  if (!persistedConfig || !accountAuthorized) {
    fail(
      `offline account proof refused: ${JSON.stringify({
        runtimeAuthorized: accountAuthorized,
        vendor: persistedConfig?.vendor === "claimmd",
        mode: persistedConfig?.mode === "test",
        status: persistedConfig?.status === "draft",
        credentialPresent: persistedConfig?.secretCipher !== null,
        credentialIdentity:
          persistedConfig?.credentialFingerprint ===
          verifiedCipher.fingerprint("claimmd", accountKey),
        fingerprintKeyIdentity:
          persistedConfig?.credentialFingerprintKeyId === verifiedCipher.fingerprintKeyId,
        baaAbsent:
          persistedConfig?.baaVendor === null &&
          persistedConfig?.baaEffectiveDate === null &&
          persistedConfig?.baaDocumentRef === null &&
          persistedConfig?.baaVerifiedAt === null &&
          persistedConfig?.baaRevokedAt === null,
      })}`,
    );
  }

  const [provider] = await withOrgContext(db, { organizationId, userId: actor.userId }, (tx) =>
    tx
      .select({
        id: schema.providerEntities.id,
        npi: schema.providerEntities.npi,
        ccn: schema.providerEntities.ccn,
      })
      .from(schema.providerEntities)
      .where(
        and(
          eq(schema.providerEntities.organizationId, organizationId),
          eq(schema.providerEntities.ccn, "SYN001"),
          eq(schema.providerEntities.npi, "1234567893"),
          eq(schema.providerEntities.status, "active"),
        ),
      )
      .limit(1),
  );
  if (!provider) fail("the active synthetic provider is unavailable");
  const [payer] = await withOrgContext(db, { organizationId, userId: actor.userId }, (tx) =>
    tx
      .select({ id: schema.payers.id, x12PayerId: schema.payers.payerId })
      .from(schema.payers)
      .where(
        and(
          eq(schema.payers.payerId, "SYN001"),
          eq(schema.payers.kind, "medicare"),
          eq(schema.payers.status, "active"),
        ),
      )
      .limit(1),
  );
  if (!payer?.x12PayerId) fail("the active fictional Medicare payer reference is unavailable");

  // The UAT1E fixture has a fictional Oregon provider and rates but intentionally no MAC route.
  // Use M23's existing provider-routing owner service to establish the task-local fixture setting;
  // do not infer a route in the production resolver or silently pick a jurisdiction there.
  const providerCcn = {
    async ccnForProviderEntity(tx: unknown, orgId: string, providerEntityId: string) {
      const [row] = await (tx as typeof db)
        .select({ ccn: schema.providerEntities.ccn })
        .from(schema.providerEntities)
        .where(
          and(
            eq(schema.providerEntities.organizationId, orgId),
            eq(schema.providerEntities.id, providerEntityId),
            eq(schema.providerEntities.status, "active"),
          ),
        )
        .limit(1);
      if (!row?.ccn) throw new Error("fictional provider CCN is unavailable");
      return row.ccn;
    },
  };
  const providerRouting = buildDrizzleMedicareProviderRoutingService(db, providerCcn);
  const routeDate =
    process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE ?? new Date().toISOString().slice(0, 10);
  const priorMacRoutes = (await providerRouting.history(actor, provider.id)) as Array<{
    macJurisdiction: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    provenance: string;
    setReason: string;
  }>;
  if (priorMacRoutes.length === 0) {
    await providerRouting.configure(actor, {
      providerEntityId: provider.id,
      macJurisdiction: "noridian_je",
      effectiveFrom: routeDate,
      effectiveTo: null,
      reason: "legacy_review",
    });
  } else if (
    priorMacRoutes.length !== 1 ||
    priorMacRoutes[0]?.macJurisdiction !== "noridian_je" ||
    priorMacRoutes[0]?.effectiveFrom !== routeDate ||
    priorMacRoutes[0]?.effectiveTo !== null ||
    priorMacRoutes[0]?.provenance !== "manual" ||
    priorMacRoutes[0]?.setReason !== "legacy_review"
  ) {
    fail("an existing Medicare provider route conflicts with the synthetic UAT route");
  }

  const edi = buildDrizzleEdiProfileService(db);
  const ediBody = {
    submitterName: "Juniper Valley Hospice UAT",
    submitterId: "SYNTHUAT1",
    submitterContactName: "Billing UAT Contact",
    submitterContactPhone: "0000000000",
    receiverName: "Claim.MD Synthetic Test",
    receiverId: "CLAIMMD",
    receiverApplicationCode: "CLAIMMD",
  };
  const existingEdi = (await edi.listProfiles(actor, provider.id)).find(
    (profile) => profile.routeKey === "claimmd",
  );
  if (existingEdi) {
    if (
      Object.keys(ediBody).some(
        (key) =>
          existingEdi[key as keyof typeof existingEdi] !== ediBody[key as keyof typeof ediBody],
      )
    ) {
      fail("an existing Claim.MD EDI profile conflicts with the synthetic route");
    }
  } else {
    await edi.upsertProfile(
      actor,
      { providerEntityId: provider.id, routeKey: "claimmd" },
      ediBody,
      undefined,
    );
  }
  const routeProvisioner = buildOfflineClaimMdRouteProvisioner({
    db,
    execution: verifiedExecution,
    activePayerById: buildActiveMedicarePayerByIdReader(),
  });
  const identity = await routeProvisioner.provision(actor, {
    providerEntityId: provider.id,
    payerId: payer.id,
    externalPayerId: payer.x12PayerId,
    effectiveFrom: routeDate,
    effectiveTo: null,
  });
  console.log(
    JSON.stringify({
      status: "provisioned",
      account: "claimmd/test/draft/synthetic_uat",
      routeStatus: identity.status,
      routeId: identity.routeId,
      enrollmentId: identity.enrollmentId,
      baaEvidence: false,
      vendorVerification: false,
    }),
  );
}

async function verifyTransport() {
  const verifiedExecution = requireOfflineExecution();
  const [provider] = await withOrgContext(db, { organizationId, userId: "" }, (tx) =>
    tx
      .select({ id: schema.providerEntities.id, npi: schema.providerEntities.npi })
      .from(schema.providerEntities)
      .where(
        and(
          eq(schema.providerEntities.organizationId, organizationId),
          eq(schema.providerEntities.ccn, "SYN001"),
          eq(schema.providerEntities.status, "active"),
        ),
      )
      .limit(1),
  );
  if (!provider) fail("synthetic provider not found");
  const runtime = createTenantClearinghouseRuntime({
    db,
    cipher: verifiedCipher,
    offlineExecution: verifiedExecution,
    attempts: createDrizzleAttemptStore(db),
    platformBinding: { vendor: null, transport: NOT_WIRED_TRANSPORT },
    fallbackOrgIds: new Set(),
    isOrganizationLive: async () => false,
  });
  const binding = await runtime.binding.forOrg!(organizationId);
  if (
    binding.vendor !== "claimmd" ||
    binding.account !== "tenant" ||
    binding.accountReference !== verifiedExecution.credentialReference
  ) {
    fail("tenant account resolver did not return the exact synthetic Claim.MD Test account");
  }
  const contexts = buildClearinghouseContextPort({
    db,
    env: process.env,
    binding: runtime.binding,
    offlineExecution: verifiedExecution,
    usageFor: runtime.usageFor,
    providerNpi: async (_orgId, providerId) => (providerId === provider.id ? provider.npi : null),
    activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
  });
  const serviceDate =
    process.env.CHARTWARDEN_BIL_UAT_REFERENCE_DATE ?? new Date().toISOString().slice(0, 10);
  const context = await contexts.contextFor(organizationId, provider.id, {
    effectiveDate: serviceDate,
  });
  if (
    context.usage !== "test" ||
    context.canonicalPayerId === undefined ||
    !context.claimMdRouteFingerprint
  ) {
    fail("persisted institutional Test route did not resolve for M23 context");
  }
  const [configRow] = await withOrgContext(db, { organizationId, userId: "" }, (tx) =>
    tx
      .select()
      .from(schema.tenantClearinghouseConfig)
      .where(eq(schema.tenantClearinghouseConfig.organizationId, organizationId))
      .limit(1),
  );
  if (!configRow || !(await verifiedExecution.authorizeConfiguration(organizationId, configRow))) {
    fail("persisted account configuration did not retain its exact offline authority");
  }
  const incorrectConfigurations = [
    { ...configRow, vendor: "stedi" as typeof configRow.vendor },
    { ...configRow, mode: "production" as typeof configRow.mode },
    { ...configRow, status: "active" as typeof configRow.status },
    { ...configRow, credentialFingerprint: "incorrect-synthetic-fingerprint" },
    { ...configRow, credentialFingerprintKeyId: "incorrect-synthetic-key-id" },
  ];
  const invalidConfigurationRefused =
    !(await verifiedExecution.authorizeConfiguration(
      "11111111-1111-4111-8111-111111111111",
      configRow,
    )) &&
    (
      await Promise.all(
        incorrectConfigurations.map((candidate) =>
          verifiedExecution.authorizeConfiguration(organizationId, candidate),
        ),
      )
    ).every((allowed) => !allowed);
  const routeAuthorityRefused = [
    {
      organizationId: "11111111-1111-4111-8111-111111111111",
      providerEntityId: provider.id,
      accountReference: verifiedExecution.accountReference,
      usage: "test",
      transactionType: "837i",
      provenance: "offline_uat_contract",
    },
    {
      organizationId,
      providerEntityId: "11111111-1111-4111-8111-111111111111",
      accountReference: verifiedExecution.accountReference,
      usage: "test",
      transactionType: "837i",
      provenance: "offline_uat_contract",
    },
    {
      organizationId,
      providerEntityId: provider.id,
      accountReference: "wrong-synthetic-account-reference",
      usage: "test",
      transactionType: "837i",
      provenance: "offline_uat_contract",
    },
    {
      organizationId,
      providerEntityId: provider.id,
      accountReference: verifiedExecution.accountReference,
      usage: "production",
      transactionType: "837i",
      provenance: "offline_uat_contract",
    },
    {
      organizationId,
      providerEntityId: provider.id,
      accountReference: verifiedExecution.accountReference,
      usage: "test",
      transactionType: "notr",
      provenance: "offline_uat_contract",
    },
    {
      organizationId,
      providerEntityId: provider.id,
      accountReference: verifiedExecution.accountReference,
      usage: "test",
      transactionType: "837i",
      provenance: "manual_configuration",
    },
  ].map((route) => verifiedExecution.authorizeRoute(route));
  if (
    !invalidConfigurationRefused ||
    !(await Promise.all(routeAuthorityRefused)).every((allowed) => !allowed)
  ) {
    fail("offline account or route authority accepted a mismatched scope or provenance");
  }
  const readInterceptorHealth = async () =>
    (await fetch("http://claimmd-interceptor:4017/__health").then((response) =>
      response.json(),
    )) as {
      status?: string;
      transactionCounts?: {
        eligdata: number;
        response: number;
        upload: number;
        uploadlist: number;
        rejected: number;
      };
    };
  const before = await readInterceptorHealth();
  if (before.status !== "ready" || !before.transactionCounts) {
    fail("the internal Claim.MD interceptor is unavailable");
  }
  const transportResult = await binding.transport.checkEligibility(context, {
    mbi: "1EG4TE5MK73",
    serviceDate,
    subscriber: { firstName: "Avery", lastName: "Example" },
    billingProviderTaxId: "000000000",
  });
  if (!transportResult.ok) {
    fail("actual Claim.MD adapter did not parse the local synthetic eligibility response");
  }
  if (transportResult.data.outcome !== "active") {
    fail("actual Claim.MD adapter did not return the expected synthetic eligibility outcome");
  }
  const workerTransport = {
    binding: runtime.binding,
    contexts,
    offlineExecution: verifiedExecution,
    claimMdNoticeUploadsEnabled: true,
  };
  await assertNoticeMayTransmit({ transport: workerTransport }, organizationId, "noe", {
    providerEntityId: provider.id,
    effectiveDate: serviceDate,
  });
  let notrRefused = false;
  try {
    await assertNoticeMayTransmit({ transport: workerTransport }, organizationId, "notr", {
      providerEntityId: provider.id,
      effectiveDate: serviceDate,
    });
  } catch {
    notrRefused = true;
  }
  if (!notrRefused) fail("the offline worker fence unexpectedly authorized NOTR");
  const ordinaryRuntime = createTenantClearinghouseRuntime({
    db,
    cipher: verifiedCipher,
    attempts: createDrizzleAttemptStore(db),
    platformBinding: { vendor: null, transport: NOT_WIRED_TRANSPORT },
    fallbackOrgIds: new Set(),
    isOrganizationLive: async () => false,
  });
  if ((await ordinaryRuntime.binding.forOrg?.(organizationId))?.vendor !== null) {
    fail(
      "ordinary account resolution accepted the synthetic draft account without offline authority",
    );
  }
  let ordinaryNoeRefused = false;
  try {
    await assertNoticeMayTransmit(
      { transport: { ...workerTransport, binding: ordinaryRuntime.binding } },
      organizationId,
      "noe",
      { providerEntityId: provider.id, effectiveDate: serviceDate },
    );
  } catch {
    ordinaryNoeRefused = true;
  }
  if (!ordinaryNoeRefused) fail("ordinary runtime unexpectedly passed the NOE dispatch fence");
  const health = await readInterceptorHealth();
  if (
    health.status !== "ready" ||
    health.transactionCounts?.eligdata !== (before.transactionCounts.eligdata ?? 0) + 1 ||
    health.transactionCounts?.upload !== (before.transactionCounts.upload ?? 0)
  ) {
    fail("the adapter did not produce exactly one eligibility call without an upload");
  }
  let externalRefused = false;
  try {
    await verifiedExecution.fetch("https://example.invalid/services/eligdata/", {
      method: "POST",
      body: "",
    });
  } catch {
    externalRefused = true;
  }
  if (!externalRefused) fail("offline transport accepted an externally selected URL");
  let redirectModeRefused = false;
  try {
    await verifiedExecution.fetch("https://svc.claim.md/services/eligdata/", {
      method: "POST",
      body: "",
      redirect: "manual",
    });
  } catch {
    redirectModeRefused = true;
  }
  if (!redirectModeRefused) fail("offline transport accepted a redirect-capable request mode");
  let productionRefused = false;
  try {
    offlineClearinghouseExecutionFromEnv({
      db,
      env: { ...process.env, NODE_ENV: "production" },
      cipher: verifiedCipher,
    });
  } catch {
    productionRefused = true;
  }
  if (!productionRefused)
    fail("offline execution capability was composed for a production runtime");
  if (
    await verifiedExecution.allowsTransaction({
      organizationId,
      providerEntityId: provider.id,
      accountReference: verifiedExecution.accountReference,
      usage: "test",
      transaction: "notr",
    })
  ) {
    fail("offline execution unexpectedly authorized NOTR");
  }
  console.log(
    JSON.stringify({
      status: "qualified",
      accountResolution: "draft synthetic Claim.MD Test account; no BAA or vendor verification",
      persistedRoute:
        "synthetic offline UAT provenance; pending enrollment, not a vendor enrollment assertion",
      routeFingerprintSha256: createHash("sha256")
        .update(context.claimMdRouteFingerprint)
        .digest("hex"),
      adapter: "actual ClaimMdTransport.checkEligibility",
      outcome: transportResult.data.outcome,
      interceptorCounts: health.transactionCounts,
      requestDelta: { eligdata: 1, upload: 0 },
      externalTargetRefused: true,
      redirectModeRefused: true,
      productionRuntimeRefused: true,
      mismatchedAccountAndRouteRefused: true,
      noeWorkerFence: "allowed only by exact offline NOE capability; upload workflow remains held",
      notrAuthorized: false,
      ordinaryNoeFenceRefused: true,
      operationalNoeRequests: 0,
      institutional837iRequests: 0,
    }),
  );
}

try {
  if (command === "seed-transport") await ensureSyntheticAccountAndRoute();
  else if (command === "verify-transport") await verifyTransport();
  else fail("expected seed-transport or verify-transport");
} finally {
  await dbHandle.close();
}
