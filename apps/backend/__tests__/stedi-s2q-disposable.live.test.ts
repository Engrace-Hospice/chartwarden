/**
 * STEDI-S2Q: real synthetic M23 validation and outbox → BullMQ → application worker flow.
 *
 * Run only inside a task-owned internal Docker network with a fresh migrated PostgreSQL database and Redis:
 *   STEDI_S2Q_LIVE=1 STEDI_S2Q_ADMIN_DATABASE_URL=... DATABASE_URL=... REDIS_URL=... \
 *     STEDI_S2Q_PG_SYSTEM_IDENTIFIER=... STEDI_S2Q_REDIS_RUN_ID=... node .../vitest.mjs run ...
 * Vendor HTTP is intercepted in-process; this test never reads genuine credentials.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  createInMemorySessionContextStore,
  createSessionContextResolver,
  resetEffectivePermissionResolver,
  setEffectivePermissionResolver,
} from "@chartwarden/auth";
import { CMS_HOSPICE_MODIFIER_VALUE_SET, createDefaultBillingRegistry } from "@chartwarden/billing";
import { createDbClient, schema } from "@chartwarden/db";
import { createMdmEntityProvider } from "@chartwarden/mdm";
import { bodyEnvelopeScheme, ringEnvelopeVersion } from "@chartwarden/messaging";
import { registerPlatformJob, withOrgContext } from "@chartwarden/tenancy";
import { QueueEvents } from "bullmq";
import { and, eq } from "drizzle-orm";
import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildFoundationSiteReader } from "../src/bootstrap/foundation-site-reader";
import { createOutboxDispatcher } from "../src/bootstrap/outbox-dispatcher";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import { registerSeam } from "../src/bootstrap/seams/registry";
import { createPlatformKekAdapter } from "../src/bootstrap/tenant-kek";
import { m34PlatformBypassAuditor } from "../src/index";
import { createTaxIdCipher } from "../src/modules/02-identity/tax-id-cipher";
import { buildPatientAddressReader } from "../src/modules/05-patient/address-reader";
import { buildPatientCoverageReader } from "../src/modules/05-patient/coverage-reader";
import { buildMbiUnlockReader } from "../src/modules/05-patient/mbi-unlock-reader";
import { createDrizzlePatientReaderStore } from "../src/modules/05-patient/seams/drizzle-stores";
import { createDbPatientIntakeResolver } from "../src/modules/05-patient/seams/patient-intake-resolver";
import { createPatientReader } from "../src/modules/05-patient/seams/patient-reader";
import { createDbAdmissionRouteService } from "../src/modules/06-admission/admission-route-service-db";
import { claimAssemblyRangeContextForOrg } from "../src/modules/06-admission/seams/drizzle-store";
import { claimDiagnosesForOrg } from "../src/modules/07-care-plan/index";
import {
  billableEncountersInRangeForOrg,
  encounterVisitIdsForOrg,
  signedEncounterSnapshotsInRangeForOrg,
} from "../src/modules/08-encounters/index";
import { complianceStatesForVisitsForOrg } from "../src/modules/18-evv/index";
import {
  type SyntheticNoeTestFixture,
  simulateSyntheticNoeTestEvidence,
} from "../src/modules/23-billing-medicare/__tests__/synthetic-noe-test-evidence";
import { createDrizzleAttemptStore } from "../src/modules/23-billing-medicare/clearinghouse-attempt-store";
import { credentialAccountReference } from "../src/modules/23-billing-medicare/credential-account-reference";
import { M23_OUTBOX_EVENTS } from "../src/modules/23-billing-medicare/events-by-m23";
import { buildApplicationM23WorkerDeps } from "../src/modules/23-billing-medicare/jobs/application-worker-runtime";
import { buildClearinghouseContextPort } from "../src/modules/23-billing-medicare/jobs/clearinghouse-context";
import {
  buildM23SubmissionQueuePort,
  registerM23ClaimSubmissionWorkers,
} from "../src/modules/23-billing-medicare/jobs/m23-jobs";
import { buildClaimValidationRunner } from "../src/modules/23-billing-medicare/jobs/m23-worker-ports";
import { M23_QUEUES, m23JobId } from "../src/modules/23-billing-medicare/jobs/queues";
import { reconcileSyntheticStediClaimSubmit } from "../src/modules/23-billing-medicare/jobs/stedi-test-claim-worker";
import { buildM23SubmissionRequestConsumer } from "../src/modules/23-billing-medicare/outbox-consumers/submit-requests";
import type { ProviderCcnPort } from "../src/modules/23-billing-medicare/routes/write-service";
import { buildDrizzleM23WriteService } from "../src/modules/23-billing-medicare/routes/write-service-drizzle";
import { buildM23BootAssemblySeams } from "../src/modules/23-billing-medicare/services/boot-assembly";
import {
  buildClaim837iPartiesPortFactory,
  buildClaim837iProviderReader,
  buildDrizzleEdiProfileReader,
} from "../src/modules/23-billing-medicare/services/claim-837i-parties";
import { buildClaimAssemblyService } from "../src/modules/23-billing-medicare/services/claim-assembly";
import { buildM23ClinicalParticipantsAdapter } from "../src/modules/23-billing-medicare/services/claim-assembly-seam-adapters";
import { buildClaimStateService } from "../src/modules/23-billing-medicare/services/claim-state-service";
import { buildClaimValidationContextPort } from "../src/modules/23-billing-medicare/services/claim-validation-context-port";
import { buildClaimValidationService } from "../src/modules/23-billing-medicare/services/claim-validation-service";
import type { StagingBootstrapOperatorActor } from "../src/modules/23-billing-medicare/services/staging-bootstrap-operator-authorization";
import {
  type StagingPreparationReservationService,
  buildStagingPreparationReservationService,
} from "../src/modules/23-billing-medicare/services/staging-preparation-reservation";
import {
  buildStagingSyntheticBootstrapService,
  buildStagingSyntheticEvidenceComposition,
} from "../src/modules/23-billing-medicare/services/staging-synthetic-composition";
import { revokeStagingSyntheticProvenance } from "../src/modules/23-billing-medicare/services/staging-synthetic-provenance";
import {
  buildDrizzleStediTestPayerRouteResolver,
  stediTestPayerRouteFingerprint,
} from "../src/modules/23-billing-medicare/services/stedi-test-payer-route";
import { buildDrizzleStediTestPayerRouteAdministration } from "../src/modules/23-billing-medicare/services/stedi-test-payer-route-administration";
import {
  STEDI_TEST_CREDENTIAL_REFERENCE,
  bindStediTestStagingTarget,
  stediTestStagingRuntimeFromEnv,
} from "../src/modules/23-billing-medicare/services/stedi-test-staging-runtime";
import { createStediTestSubmissionArtifactStore } from "../src/modules/23-billing-medicare/services/stedi-test-submission-artifact";
import { createStediTestSubmissionResponseStore } from "../src/modules/23-billing-medicare/services/stedi-test-submission-response";
import {
  type IsolatedStediTestRuntimeBinding,
  STEDI_TEST_RAW_ENDPOINT,
  authorizeSyntheticClaimSimulation,
  revokeSyntheticClaimSimulation,
  syntheticStediTestRuntimeAllowed,
} from "../src/modules/23-billing-medicare/services/synthetic-claim-transport";
import { buildClearinghouseSecretCipher } from "../src/modules/23-billing-medicare/tenant-clearinghouse/secret-cipher";
import { M34_PLATFORM_JOB_ID } from "../src/modules/34-saas-tenant-platform/index";
import { buildKeyProvider } from "../src/modules/34-saas-tenant-platform/seam-registration";
import { createMessageBodyCipher } from "../src/modules/36-messaging/messaging-write-core";
import {
  createDbTerminologyStore,
  registerTerminologySeams,
} from "../src/modules/38-terminology/index";
import { createDbConsentStore, registerConsentSeams } from "../src/modules/39-consent/index";
import { buildActiveMedicarePayerByIdReader } from "../src/modules/40-mdm/index";
import { createDbMdmStore } from "../src/modules/40-mdm/mdm-store-db";
import { admitViaQualifiedReferral, registerM5IntakeSeams } from "./_m6-admit";

const enabled = process.env.STEDI_S2Q_LIVE === "1";
const s3prLive = process.env.STEDI_S3PR_LIVE === "1";
const t = s3prLive ? it.skip : it;
const S2Q_WORKER_TEST_NAME =
  "validates through M23, commits the outbox request, and delivers one intercepted Test POST through BullMQ";
const adminUrl = process.env.STEDI_S2Q_ADMIN_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const expectedSystemId = process.env.STEDI_S2Q_PG_SYSTEM_IDENTIFIER;
const expectedRedisRunId = process.env.STEDI_S2Q_REDIS_RUN_ID;
const expectedDatabaseName = process.env.STEDI_S2Q_DATABASE_NAME ?? "s2q_20261219_a91f";
const FIXTURE_ID = `s2q-${randomUUID()}`;
const TEST_CLOCK = new Date(Date.now() - 30_000);
const SERVICE_FROM = "2026-09-01";
const SERVICE_TO = "2026-09-07";
const ADMISSION_AT = "2026-08-01T00:00:00.000Z";
const ELECTION_DAY = "2026-08-01";
const SYNTHETIC_MBI = "1EG4TE5MK73";
const SYNTHETIC_EIN = "999999999";
const syntheticNpi = () => {
  const suffix = Number.parseInt(randomUUID().replaceAll("-", "").slice(0, 8), 16) % 100_000_000;
  const firstNine = `1${String(suffix).padStart(8, "0")}`;
  const body = `80840${firstNine}`;
  let sum = 0;
  for (let index = body.length - 1, distance = 0; index >= 0; index -= 1, distance += 1) {
    let digit = Number(body[index]);
    if (distance % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${firstNine}${(10 - (sum % 10)) % 10}`;
};
const CTI_CLINICAL = {
  terminalDiagnosisIcd10: "C34.90",
  prognosisStatement:
    "Life expectancy of 6 months or less if the terminal illness runs its normal course.",
  narrative: "Synthetic hospice qualification fixture with fictional clinical facts.",
  clinicalFindings: { ppsScore: 40, weightLossPercent6mo: 12, dyspneaAtRest: true },
} as const;

const plusDays = (day: string, amount: number) => {
  const value = new Date(`${day}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
};

describe.skipIf(
  !enabled || !adminUrl || !appUrl || !redisUrl || !expectedSystemId || !expectedRedisRunId,
)("STEDI-S2Q disposable synthetic M23 worker path — LIVE PostgreSQL/Redis", () => {
  let admin: Client;
  let app: ReturnType<typeof createDbClient>;
  let platform: ReturnType<typeof createDbClient>;
  let routeAdminPlatformDb: ReturnType<typeof createDbClient> | undefined;
  let wrongRoutePlatformDb: ReturnType<typeof createDbClient> | undefined;
  let wrongRouteDatabaseName: string | undefined;
  let redis: Redis;
  let orgId: string;
  let userId: string;
  let membershipId: string;
  let providerId: string;
  let patientId: string;
  let canonicalPayerId: string;
  let canonicalPayerX12Id: string;
  let patientPayerId: string;
  let admissionId: string;
  let physicianId: string;
  let attendingId: string;
  let claimId = "";
  let reservationService: StagingPreparationReservationService | undefined;
  let reservationId = "";
  let reservationActor: StagingBootstrapOperatorActor | undefined;
  let reservationBootstrapDb: ReturnType<typeof createDbClient> | undefined;
  let reservationBootstrapLogin = "";
  let reservationBootstrapPassword = "";
  let reservationSessionContextResolver:
    | ReturnType<typeof createSessionContextResolver>
    | undefined;
  let stagingRuntimeEnv: Record<string, string> | undefined;
  let routeCipher: ReturnType<typeof buildClearinghouseSecretCipher> | undefined;
  let sealedRouteCredential:
    | Awaited<ReturnType<ReturnType<typeof buildClearinghouseSecretCipher>["encrypt"]>>
    | undefined;
  let routeCredential = "";
  let clearinghouseConfigId = "";
  let credentialFingerprint = "";
  let credentialFingerprintKeyId = "";
  let accountReference = "";
  let connection: { host: string; port: number; db: number; maxRetriesPerRequest: null };
  let queuePort: ReturnType<typeof buildM23SubmissionQueuePort>;
  let queueEvents: QueueEvents;
  let workers: ReturnType<typeof registerM23ClaimSubmissionWorkers> = [];
  let artifactStore: ReturnType<typeof createStediTestSubmissionArtifactStore>;
  let responseStore: ReturnType<typeof createStediTestSubmissionResponseStore>;
  let testProvider: ReturnType<typeof createMdmEntityProvider>;
  let authoringEnv: Record<string, string>;
  let workerEnv: Record<string, string>;
  let binding: IsolatedStediTestRuntimeBinding;
  const interceptedCalls: Array<{ endpoint: string; method: string; body: string }> = [];
  let transportBehavior:
    | "accepted"
    | "rejected"
    | "ambiguous_exception"
    | "ambiguous_status"
    | "held" = "accepted";
  let transportEntered: (() => void) | undefined;
  let transportRelease: Promise<void> | undefined;
  let keys: ReturnType<typeof buildKeyProvider>;
  let taxCipher: ReturnType<typeof createTaxIdCipher>;
  let authorizedSubmissionId = "";

  const actor = () => ({
    organizationId: orgId,
    userId,
    membershipId,
    roles: ["org_admin"],
    actorKind: "user" as const,
    stepUpRecent: true,
  });

  const withAdminScope = async <T>(fn: () => Promise<T>): Promise<T> => {
    await admin.query(
      "SELECT set_config('app.org_id',$1,false), set_config('app.user_id',$2,false), set_config('app.correlation_id',$3,false)",
      [orgId, userId, FIXTURE_ID],
    );
    return fn();
  };

  beforeAll(async () => {
    const db = new URL(appUrl!);
    const adminDb = new URL(adminUrl!);
    const redisTarget = new URL(redisUrl!);
    expect(db.hostname).toBe(s3prLive ? "stedi-test-postgres" : "pgs2q");
    expect(db.pathname).toBe(`/${expectedDatabaseName}`);
    expect(db.username).toBe("chartwarden_app");
    expect(adminDb.hostname).toBe(s3prLive ? "stedi-test-postgres" : "pgs2q");
    expect(adminDb.pathname).toBe(`/${expectedDatabaseName}`);
    expect(adminDb.username).toBe("s2q_task_admin");
    expect(redisTarget.hostname).toBe(s3prLive ? "stedi-test-redis" : "redis");

    admin = new Client({ connectionString: adminUrl! });
    await admin.connect();
    const identity = await admin.query<{
      database_name: string;
      current_user: string;
      system_identifier: string;
    }>(
      `SELECT current_database() AS database_name, current_user,
                (pg_control_system()).system_identifier::text AS system_identifier`,
    );
    expect(identity.rows[0]).toMatchObject({
      database_name: db.pathname.slice(1),
      current_user: "s2q_task_admin",
      system_identifier: expectedSystemId,
    });
    const publicTables = await admin.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema='public'",
    );
    expect(publicTables.rows[0]?.count).toBeGreaterThan(1000);

    const testRole = await admin.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      member: boolean;
      inherit_option: boolean | null;
      set_option: boolean | null;
    }>(
      `SELECT capability.rolcanlogin, capability.rolsuper, capability.rolbypassrls,
                pg_has_role('chartwarden_app', capability.oid, 'member') AS member,
                membership.inherit_option, membership.set_option
           FROM pg_roles capability
           LEFT JOIN pg_auth_members membership
             ON membership.roleid = capability.oid
            AND membership.member = (SELECT oid FROM pg_roles WHERE rolname='chartwarden_app')
          WHERE capability.rolname='m23_s2q_test_dispatch'`,
    );
    expect(testRole.rows[0]).toMatchObject({
      rolcanlogin: false,
      rolsuper: false,
      rolbypassrls: false,
    });
    // Explicit task-owned fixture provisioning only: this non-inheriting membership is never granted by
    // migrations or production bootstrap and cannot be selected by an API request or queue payload.
    if (testRole.rows[0]?.member) {
      expect(testRole.rows[0]).toMatchObject({ inherit_option: false, set_option: false });
    }
    if (!testRole.rows[0]?.member && !s3prLive) {
      await admin.query(
        "GRANT m23_s2q_test_dispatch TO chartwarden_app WITH INHERIT FALSE, SET FALSE",
      );
    }
    const provisionedTestRole = await admin.query<{ member: boolean }>(
      "SELECT pg_has_role('chartwarden_app', 'm23_s2q_test_dispatch', 'member') AS member",
    );
    expect(provisionedTestRole.rows[0]?.member).toBe(!s3prLive);

    await admin.query("ALTER ROLE chartwarden_app LOGIN PASSWORD 'chartwarden_app_live_test'");
    const appDb = new URL(appUrl!);
    appDb.password = "chartwarden_app_live_test";
    expect(appDb.toString()).toBe(appUrl);
    app = createDbClient({ connectionString: appUrl! });
    const appRole = await app.pool.query<{ current_user: string; rolbypassrls: boolean }>(
      "SELECT current_user, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    expect(appRole.rows[0]).toEqual({ current_user: "chartwarden_app", rolbypassrls: false });

    redis = new Redis(redisUrl!, { maxRetriesPerRequest: null, lazyConnect: true });
    await redis.connect();
    const redisInfo = await redis.info("server");
    const redisRunId = /^run_id:([a-f0-9]{40})$/m.exec(redisInfo)?.[1];
    expect(redisRunId).toBe(expectedRedisRunId);
    const redisDbCount = await redis.info("keyspace");
    expect(redisDbCount).not.toContain("db2:");
    connection = {
      host: redisTarget.hostname,
      port: Number(redisTarget.port),
      db: Number(redisTarget.pathname.slice(1)),
      maxRetriesPerRequest: null,
    };
    expect(connection.db).toBe(s3prLive ? 0 : 9);

    orgId = randomUUID();
    userId = randomUUID();
    membershipId = randomUUID();
    providerId = randomUUID();
    patientId = s3prLive ? "" : randomUUID();
    admissionId = randomUUID();
    physicianId = randomUUID();
    attendingId = randomUUID();
    const providerCcn = String(
      1 + (Number.parseInt(randomUUID().replaceAll("-", "").slice(0, 8), 16) % 999_999),
    ).padStart(6, "0");
    const physicianNpi = syntheticNpi();
    const attendingNpi = syntheticNpi();

    const organizationSlug = s3prLive
      ? `stedi-s3pr-${randomUUID().replaceAll("-", "").slice(0, 20)}`
      : "stedi-test-hospice";
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,'S2Q Synthetic Hospice','S2Q Synthetic Hospice')",
      [orgId, organizationSlug],
    );
    const accountId = (
      await admin.query<{ id: string }>(
        `INSERT INTO tenant_account (organization_id,status,legal_business_name,billing_contact_email,breach_notification_email)
         VALUES ($1,'onboarding','S2Q Synthetic Hospice LLC','billing@s2q.example.test','security@s2q.example.test') RETURNING id`,
        [orgId],
      )
    ).rows[0]!.id;
    await admin.query(`INSERT INTO "user" (id,email,name) VALUES ($1,$2,'Jane Testoperator')`, [
      userId,
      `s2q-${userId}@stedi-test.example.test`,
    ]);
    await admin.query(
      `INSERT INTO membership (id,user_id,organization_id,status) VALUES ($1,$2,$3,'active')`,
      [membershipId, userId, orgId],
    );

    const kek = randomBytes(32);
    const kekRing = {
      active: { kekId: "s2q-task-kek", key: kek },
      byId: new Map([["s2q-task-kek", kek]]),
    };
    const kekAdapter = createPlatformKekAdapter(kekRing);
    const wrapped = await kekAdapter.mintAndWrapDek({ organizationId: orgId });
    platform = createDbClient({ connectionString: adminUrl! });
    await platform.db.transaction(async (tx) => {
      const { sql } = await import("drizzle-orm");
      await tx.execute(
        sql`SELECT set_config('app.dek_kek_wrapped_ciphertext_b64', ${wrapped.wrappedCiphertextB64}, true), set_config('app.dek_kek_id', ${wrapped.kekId}, true)`,
      );
      await tx.execute(sql`SELECT m34_provision_tenant_key_ring(${accountId})`);
    });
    keys = buildKeyProvider({
      kekUnwrap: kekAdapter,
      runInKeyRingContext: (organizationId, fn) =>
        withOrgContext(platform.db, { organizationId, userId }, fn),
    });
    taxCipher = createTaxIdCipher(keys, { scheme: "ring" });
    const taxIdEncrypted = await taxCipher.encrypt({
      organizationId: orgId,
      providerEntityId: providerId,
      plaintext: SYNTHETIC_EIN,
    });
    await admin.query(
      `INSERT INTO provider_entity (id,organization_id,ccn,legal_name,npi,tax_id_encrypted,fiscal_year_end,status,addresses)
         VALUES ($1,$2,$3,'S2Q Synthetic Hospice',$4,$5,'0930','active',
           '[{"line1":"123 Test St","city":"Portland","state":"OR","postalCode":"97201"}]'::jsonb)`,
      [providerId, orgId, providerCcn, physicianNpi, taxIdEncrypted],
    );

    await admin.query(
      `INSERT INTO external_physician (id,npi,first_name,last_name,credentials,license_states,status) VALUES
          ($1,$3,'Casey','Testclinician','MD',ARRAY['OR'],'active'),
          ($2,$4,'Taylor','Testclinician','MD',ARRAY['OR'],'active')`,
      [physicianId, attendingId, physicianNpi, attendingNpi],
    );

    if (!s3prLive) {
      await withAdminScope(async () => {
        for (const id of [physicianId, attendingId]) {
          await admin.query(
            `INSERT INTO mdm_physician_license_evidence
                (organization_id,canonical_physician_id,license_state,valid_from,valid_through,
                 verification_status,evidence_source_type,source_reference,provenance,recorded_by)
               VALUES ($1,$2,'OR','2025-01-01','2027-12-31','synthetic_test','synthetic_test_fixture',$3,
                 'synthetic_test',$4)`,
            [orgId, id, `s2q.license.${id}`, userId],
          );
        }
      });
    }

    canonicalPayerId = randomUUID();
    canonicalPayerX12Id = `S3C${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
    patientPayerId = randomUUID();
    await admin.query(
      `INSERT INTO payer (id,kind,payer_id,name,status) VALUES ($1,'medicare',$2,'Synthetic Medicare test payer','active')`,
      [canonicalPayerId, canonicalPayerX12Id],
    );
    const admissionService = createDbAdmissionRouteService(app.db, undefined, undefined, {
      async belongsToOrg(organizationId, providerEntityId) {
        const rows = await admin.query(
          "SELECT 1 FROM provider_entity WHERE id=$1 AND organization_id=$2",
          [providerEntityId, organizationId],
        );
        return rows.rowCount === 1;
      },
    });
    registerM5IntakeSeams(app.db);
    registerSeam("PatientReader", createPatientReader(createDrizzlePatientReaderStore(app.db)));
    testProvider = createMdmEntityProvider(createDbMdmStore(app.db), {
      physicianLicenseAssessmentContext: "isolated_test",
    });
    registerSeam("MdmEntityProvider", testProvider);

    if (s3prLive) {
      // The reservation exists before any patient, admission, or claim identity is created.
      const deploymentId = expectedDatabaseName.slice("cw_stedi_test_".length);
      routeCipher = buildClearinghouseSecretCipher(randomBytes(32));
      routeCredential = `synthetic-only-stedi-test-${randomUUID().replaceAll("-", "")}`;
      clearinghouseConfigId = randomUUID();
      sealedRouteCredential = await routeCipher.encrypt(orgId, routeCredential, {
        vendor: "stedi",
        mode: "test",
        rowId: clearinghouseConfigId,
      });
      credentialFingerprint = routeCipher.fingerprint("stedi", routeCredential);
      credentialFingerprintKeyId = routeCipher.fingerprintKeyId;
      accountReference = credentialAccountReference("stedi", routeCredential);
      await admin.query(
        `INSERT INTO tenant_clearinghouse_config
          (id,organization_id,vendor,mode,status,secret_cipher,secret_dek_version,credential_fingerprint,
           credential_fingerprint_key_id,verification_kind,verification_evidence,verified_at,
           verified_by_membership_id,set_by_membership_id,version)
         VALUES ($1,$2,'stedi','test','verified',$3,$4,$5,$6,'attested',
           'S3C2A-R synthetic-only disposable route fixture; no vendor credential or request',
           $7,$8,$8,1)`,
        [
          clearinghouseConfigId,
          orgId,
          sealedRouteCredential.cipher,
          sealedRouteCredential.dekVersion,
          credentialFingerprint,
          credentialFingerprintKeyId,
          TEST_CLOCK,
          membershipId,
        ],
      );
      stagingRuntimeEnv = {
        CHARTWARDEN_DEPLOYMENT_ENV: "staging",
        STEDI_TEST_STAGING_ENABLED: "true",
        STEDI_TEST_STAGING_DEPLOYMENT_ID: deploymentId,
        STEDI_TEST_STAGING_ORGANIZATION_ID: orgId,
        STEDI_TEST_STAGING_PROVIDER_ENTITY_ID: providerId,
        STEDI_TEST_STAGING_OPERATOR_USER_ID: userId,
        STEDI_TEST_STAGING_ELECTION_DATE: ELECTION_DAY,
        STEDI_TEST_STAGING_SERVICE_FROM: SERVICE_FROM,
        STEDI_TEST_STAGING_SERVICE_TO: SERVICE_TO,
        STEDI_TEST_STAGING_FIXTURE_ID: `s3pr-${FIXTURE_ID}`,
        STEDI_TEST_STAGING_ACCOUNT_REFERENCE: accountReference,
        STEDI_TEST_STAGING_CREDENTIAL_REFERENCE: STEDI_TEST_CREDENTIAL_REFERENCE,
        STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT: credentialFingerprint,
        STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT_KEY_ID: credentialFingerprintKeyId,
        STEDI_TEST_STAGING_ROUTE_FINGERPRINT: "0".repeat(64),
        NODE_ENV: "production",
        PROCESS_ROLE: "api",
        DATABASE_URL: appUrl!,
        REDIS_URL: redisUrl!,
      };
      const reservationRuntime = stediTestStagingRuntimeFromEnv(stagingRuntimeEnv);
      if (!reservationRuntime?.identity) throw new Error("isolated staging identity unavailable");

      reservationBootstrapLogin = `s3car_m23_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      reservationBootstrapPassword = randomBytes(32).toString("base64url");
      await admin.query(
        `CREATE ROLE ${reservationBootstrapLogin} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '${reservationBootstrapPassword}'`,
      );
      await admin.query(
        `GRANT m23_staging_synthetic_bootstrap TO ${reservationBootstrapLogin} WITH INHERIT FALSE, SET TRUE`,
      );
      const reservationBootstrapUrl = new URL(adminUrl!);
      reservationBootstrapUrl.username = reservationBootstrapLogin;
      reservationBootstrapUrl.password = reservationBootstrapPassword;
      reservationBootstrapDb = createDbClient({
        connectionString: reservationBootstrapUrl.toString(),
        pool: { options: "-c role=m23_staging_synthetic_bootstrap" },
        max: 2,
      });
      const bootstrapIdentity = await reservationBootstrapDb.pool.query<{
        current_user: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        `SELECT current_user, role.rolsuper, role.rolbypassrls
           FROM pg_roles role WHERE role.rolname=current_user`,
      );
      expect(bootstrapIdentity.rows[0]).toEqual({
        current_user: "m23_staging_synthetic_bootstrap",
        rolsuper: false,
        rolbypassrls: false,
      });

      const sessionId = `s3c2ar-${FIXTURE_ID}`;
      const sessionStore = createInMemorySessionContextStore([
        {
          sessionId,
          userId,
          membershipId,
          organizationId: orgId,
          roles: ["org_admin"],
          providerEntityIds: [providerId],
          locationIds: [],
          lastStepUpAt: TEST_CLOCK,
          lastStepUpFactor: "webauthn",
          sessionClass: "staff",
          portalAccountId: null,
          sessionPatientId: null,
        },
      ]);
      setEffectivePermissionResolver(() => new Set(["billing.claim.submit"]));
      reservationActor = {
        organizationId: orgId,
        userId,
        membershipId,
        providerEntityId: providerId,
        sessionId,
        actorKind: "user",
        correlationId: `s3c2ar-${FIXTURE_ID}`,
      };
      reservationSessionContextResolver = createSessionContextResolver(sessionStore.store);
      reservationService = buildStagingPreparationReservationService({
        runtime: reservationRuntime,
        applicationDb: app.db,
        bootstrapDb: reservationBootstrapDb.db,
        sessionContextResolver: reservationSessionContextResolver,
        clock: () => TEST_CLOCK,
      });
      const [firstReservation, concurrentReservation] = await Promise.all([
        reservationService.reserve({ actor: reservationActor }),
        reservationService.reserve({ actor: reservationActor }),
      ]);
      expect(concurrentReservation.reservationId).toBe(firstReservation.reservationId);
      expect(concurrentReservation.referralExternalId).toBe(firstReservation.referralExternalId);
      reservationId = firstReservation.reservationId;
      const reservedRow = await admin.query<{
        state: string;
        patient_id: string | null;
        admission_id: string | null;
        claim_id: string | null;
      }>(
        `SELECT state, patient_id, admission_id, claim_id
           FROM m23_staging_preparation_reservation WHERE id=$1`,
        [reservationId],
      );
      expect(reservedRow.rows[0]).toEqual({
        state: "reserved",
        patient_id: null,
        admission_id: null,
        claim_id: null,
      });

      vi.setSystemTime(new Date(ADMISSION_AT));
      const createReferral = () =>
        admissionService.createReferral(
          orgId,
          {
            source: "phone",
            receivedAt: ADMISSION_AT,
            receivingUserId: userId,
            patientNameAtReceipt: "Jane Testpatient",
            patientDobAtReceipt: "1950-01-01",
            medicareNumberAtReceipt: SYNTHETIC_MBI,
            sexAssignedAtBirth: "F",
            referringDxText: "Synthetic hospice intake for identity-binding qualification.",
            referrerName: "Casey Testclinician",
            externalReferralId: firstReservation.referralExternalId,
          },
          userId,
        );
      const referralAttempts = await Promise.allSettled([createReferral(), createReferral()]);
      expect(referralAttempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
      const recoveredReferralId = await reservationService.readGeneratedReferralId({
        actor: reservationActor,
        reservationId,
      });
      expect(recoveredReferralId).toMatch(/^[0-9a-f-]{36}$/i);
      const referralCount = await admin.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM referral WHERE organization_id=$1 AND external_referral_id=$2",
        [orgId, firstReservation.referralExternalId],
      );
      expect(referralCount.rows[0]?.count).toBe(1);

      // Model a lost M5 response: both retries use M5's persisted referral-keyed creation identity.
      const intakeResolver = createDbPatientIntakeResolver(app.db);
      const createPatientFromIntake = () =>
        intakeResolver.createPatientFromIntake({
          organizationId: orgId,
          creationCorrelationKey: `m6-referral:${recoveredReferralId}:patient`,
          patientNameAtReceipt: "Jane Testpatient",
          patientDobAtReceipt: "1950-01-01",
          medicareNumberAtReceipt: SYNTHETIC_MBI,
          administrativeSex: "F",
          createdByUserId: userId,
          providerEntityId: providerId,
          locationId: null,
        });
      const [firstPatientAttempt, concurrentPatientAttempt] = await Promise.all([
        createPatientFromIntake(),
        createPatientFromIntake(),
      ]);
      expect(concurrentPatientAttempt.id).toBe(firstPatientAttempt.id);
      // The caller loses the first response and retries using the durable referral correlation.
      const resumedPatient = await createPatientFromIntake();
      expect(resumedPatient.id).toBe(firstPatientAttempt.id);
      patientId = resumedPatient.id;
      const correlationRows = await admin.query<{ count: number; patient_id: string }>(
        `SELECT count(*)::int AS count, (array_agg(patient_id))[1]::text AS patient_id
           FROM patient_intake_creation_correlation
          WHERE organization_id=$1 AND correlation_key=$2`,
        [orgId, `m6-referral:${recoveredReferralId}:patient`],
      );
      expect(correlationRows.rows[0]).toEqual({ count: 1, patient_id: patientId });
      const [referral] = await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
        tx
          .select({ version: schema.referrals.version, patientId: schema.referrals.patientId })
          .from(schema.referrals)
          .where(eq(schema.referrals.id, recoveredReferralId))
          .limit(1),
      );
      expect(referral).toMatchObject({ patientId: null });
      const linkedPatient = await admissionService.createReferralPatient(
        orgId,
        recoveredReferralId!,
        Number(referral!.version),
        userId,
        { providerEntityId: providerId, locationId: null },
      );
      expect(linkedPatient.patientId).toBe(patientId);
      const patientBindings = await Promise.all([
        reservationService.bindGeneratedPatient({ actor: reservationActor, reservationId }),
        reservationService.bindGeneratedPatient({ actor: reservationActor, reservationId }),
      ]);
      expect(patientBindings.map((binding) => binding.patientId)).toEqual([patientId, patientId]);

      await admin.query(
        `INSERT INTO patient_payer (id,patient_id,organization_id,payer_id,rank,coverage_kind,subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,$4,1,'medicare_ffs',$5,'2000-01-01',NULL)`,
        [patientPayerId, patientId, orgId, canonicalPayerId, SYNTHETIC_MBI],
      );
      await admin.query(
        `INSERT INTO patient_address (patient_id,organization_id,kind,line1,city,state,country,postal_code,is_primary,effective_from,effective_to)
         VALUES ($1,$2,'home','123 Test St','Portland','OR','US','97201',true,'2000-01-01',NULL)`,
        [patientId, orgId],
      );

      const triage = await admissionService.triageReferral(
        orgId,
        recoveredReferralId!,
        "eligible",
        Number(linkedPatient.version),
      );
      const qualified = await admissionService.qualifyReferral(
        orgId,
        recoveredReferralId!,
        triage.version,
        userId,
      );
      // Ignore this successful response to exercise the durable M6 referral→admission recovery path.
      await admissionService.acceptReferral(
        orgId,
        recoveredReferralId!,
        { primaryDiagnosisIcd10: "C34.90", patientId },
        qualified.version,
        userId,
      );
      const convertedReferral = await admin.query<{
        converted_admission_id: string;
        version: number;
      }>(
        "SELECT converted_admission_id, version FROM referral WHERE id=$1 AND organization_id=$2",
        [recoveredReferralId, orgId],
      );
      const generatedAdmissionId = convertedReferral.rows[0]?.converted_admission_id;
      if (!generatedAdmissionId)
        throw new Error("M6 referral conversion did not persist admission identity");
      const replayedAdmission = await admissionService.acceptReferral(
        orgId,
        recoveredReferralId!,
        { primaryDiagnosisIcd10: "C34.90", patientId },
        Number(convertedReferral.rows[0]!.version),
        userId,
      );
      expect(replayedAdmission.admissionId).toBe(generatedAdmissionId);
      const generatedAdmissionVersion = await admin.query<{ version: number }>(
        "SELECT version FROM admission WHERE id=$1 AND organization_id=$2",
        [generatedAdmissionId, orgId],
      );
      await admissionService.updateAdmission(
        orgId,
        generatedAdmissionId,
        {
          admissionAt: ADMISSION_AT,
          providerEntityId: providerId,
          hospicePhysicianId: physicianId,
        },
        Number(generatedAdmissionVersion.rows[0]!.version),
      );
      admissionId = generatedAdmissionId;
      const admissionBindings = await Promise.all([
        reservationService.bindGeneratedAdmission({ actor: reservationActor, reservationId }),
        reservationService.bindGeneratedAdmission({ actor: reservationActor, reservationId }),
      ]);
      expect(admissionBindings.map((binding) => binding.admissionId)).toEqual([
        admissionId,
        admissionId,
      ]);
      const admissionCount = await admin.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM admission WHERE organization_id=$1 AND referral_id=$2",
        [orgId, recoveredReferralId],
      );
      expect(admissionCount.rows[0]?.count).toBe(1);
    } else {
      await admin.query(
        `INSERT INTO patient (id,organization_id,mrn,legal_first_name,legal_last_name,dob,sex_assigned_at_birth,status)
          VALUES ($1,$2,$3,'Jane','Testpatient','1950-01-01','F','active')`,
        [patientId, orgId, `S2Q-${patientId}`],
      );
      await admin.query(
        `INSERT INTO patient_payer (id,patient_id,organization_id,payer_id,rank,coverage_kind,subscriber_id,effective_from,effective_to)
           VALUES ($1,$2,$3,$4,1,'medicare_ffs',$5,'2000-01-01',NULL)`,
        [patientPayerId, patientId, orgId, canonicalPayerId, SYNTHETIC_MBI],
      );
      await admin.query(
        `INSERT INTO patient_address (patient_id,organization_id,kind,line1,city,state,country,postal_code,is_primary,effective_from,effective_to)
           VALUES ($1,$2,'home','123 Test St','Portland','OR','US','97201',true,'2000-01-01',NULL)`,
        [patientId, orgId],
      );
      vi.setSystemTime(new Date(ADMISSION_AT));
      const { admissionId: admittedId } = await admitViaQualifiedReferral(admissionService, admin, {
        organizationId: orgId,
        actorUserId: userId,
        patientId,
        primaryDiagnosisIcd10: "C34.90",
        hospicePhysicianId: physicianId,
        admissionAt: ADMISSION_AT,
        patientNameAtReceipt: "Jane Testpatient",
      });
      admissionId = admittedId;
    }
    const admissionVersion = await admin.query<{ version: number }>(
      "SELECT version FROM admission WHERE id=$1",
      [admissionId],
    );
    await admissionService.updateAdmission(
      orgId,
      admissionId,
      { admissionTypeCode: "3", admissionSourceCode: "2" },
      Number(admissionVersion.rows[0]!.version),
    );
    const periods = await admissionService.listElectionPeriods(orgId, admissionId);
    const periodId = periods?.[0]?.id as string;
    const nor = await admissionService.acknowledgeNor(
      orgId,
      admissionId,
      {
        deliveryMethod: "electronic_witnessed",
        acknowledgedByRole: "patient",
      },
      userId,
    );
    const election = await admissionService.draftElectionStatement(orgId, admissionId, periodId, {
      electedProviderEntityId: providerId,
      electedAttendingPhysicianId: attendingId,
      waiverAcknowledged: true,
    });
    await admissionService.signElection(orgId, election.id, election.version, userId, {
      signingPatientName: "Jane Testpatient",
      signingRole: "patient",
    });
    const cti = await admissionService.draftCti(
      orgId,
      {
        electionPeriodId: periodId,
        hospiceMedicalDirectorId: physicianId,
        attendingPhysicianId: attendingId,
        ...CTI_CLINICAL,
        isRecert: false,
      },
      userId,
    );
    const hospiceSign = await admissionService.signCtiHospiceMd(orgId, cti.id, cti.version, userId);
    await admissionService.signCtiAttending(orgId, cti.id, hospiceSign.version, userId);
    const active = await admissionService.activateAdmission(orgId, admissionId, nor.version);
    expect(active.state).toBe("active");
    vi.setSystemTime(new Date(`${SERVICE_FROM}T00:00:00.000Z`));
    await admissionService.changeLoc(
      orgId,
      admissionId,
      "routine_home_care",
      null,
      `${SERVICE_FROM}T00:00:00.000Z`,
      "S2Q synthetic RHC fixture",
    );

    const careLocation = (
      await admin.query<{ id: string }>(
        `INSERT INTO location (provider_entity_id,name,address_line1,city,state,postal_code,timezone)
         VALUES ($1,'S2Q Synthetic Home','123 Test St','Portland','OR','97201','America/Los_Angeles') RETURNING id`,
        [providerId],
      )
    ).rows[0]!.id;
    const carePlanId = (
      await admin.query<{ id: string }>(
        `INSERT INTO care_plan (organization_id,provider_entity_id,location_id,patient_id,admission_id,
          initial_due_at,admission_activated_at,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,'2026-08-06T06:59:59.999Z','2026-08-01T00:00:00.000Z',
           '2026-08-01T00:00:00.000Z','2026-08-01T00:00:00.000Z') RETURNING id`,
        [orgId, providerId, careLocation, patientId, admissionId],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO problem (organization_id,provider_entity_id,location_id,care_plan_id,icd10_code,description,kind,status,onset_at)
         VALUES ($1,$2,$3,$4,'C34.90','Synthetic terminal diagnosis','terminal','active',$5::timestamptz)`,
      [orgId, providerId, careLocation, carePlanId, `${ADMISSION_AT}`],
    );
    vi.setSystemTime(TEST_CLOCK);

    await admin.query(
      `INSERT INTO medicare_provider_routing (organization_id,provider_entity_id,mac_jurisdiction,effective_from,provenance,set_by_membership_id,set_reason)
         VALUES ($1,$2,'noridian_jf','2000-01-01','manual',$3,'provider_documentation')`,
      [orgId, providerId, membershipId],
    );
    const fiscalYearStarting = 2025;
    await admin.query(
      `INSERT INTO tenant_wage_index (organization_id,ccn,fiscal_year_starting,factor_decimal,source_reference,entered_by_membership_id)
         VALUES ($1,$2,$3,0.95,'s2q.synthetic.fixture',$4)`,
      [orgId, providerCcn, fiscalYearStarting, membershipId],
    );
    await admin.query(
      `INSERT INTO hospice_rate_table (organization_id,provider_entity_id,fiscal_year_starting,effective_from,effective_to,
          rhc_days_1_60_per_diem_cents,rhc_days_61_plus_per_diem_cents,chc_per_diem_cents,irc_per_diem_cents,
          gip_per_diem_cents,chc_hourly_rate_cents,labor_share_rhc,labor_share_chc,labor_share_irc,labor_share_gip,entered_by_membership_id)
         VALUES ($1,$2,$3,'2025-10-01','2026-09-30',21500,17000,105600,49000,118000,4400,0.66,0.68,0.54,0.64,$4)`,
      [orgId, providerId, fiscalYearStarting, membershipId],
    );
    await admin.query(
      `INSERT INTO sequestration_policy (organization_id,provider_entity_id,percentage,effective_from,set_by_membership_id)
         VALUES ($1,$2,'2.00','2020-01-01',$3)`,
      [orgId, providerId, membershipId],
    );

    await admin.query(
      `INSERT INTO code_system (id,name,license_source) VALUES ('icd10cm','ICD-10-CM','CDC') ON CONFLICT (id) DO NOTHING`,
    );
    const concept = await admin.query("SELECT 1 FROM concept_icd10cm WHERE code='C34.90'");
    if (concept.rowCount === 0) {
      const versionId = (
        await admin.query<{ id: string }>(
          `INSERT INTO code_system_version (code_system_id,version,released_on,effective_from,source_file_ref,checksum,status)
           VALUES ('icd10cm',$1,'2020-01-01','2020-01-01','s2q-synthetic','s2q-synthetic','active') RETURNING id`,
          [`S2Q-${randomUUID()}`],
        )
      ).rows[0]!.id;
      await admin.query(
        `INSERT INTO concept_icd10cm (code,display,status,effective_date,version_id,is_billable_leaf)
           VALUES ('C34.90','Synthetic terminal diagnosis','active','2020-01-01',$1,true)`,
        [versionId],
      );
    }
    await admin.query(
      `INSERT INTO consent_type_catalog (type_key,display_name_en,scope_discriminator,default_expiration_seconds,max_term_seconds,capture_method_floor,reminder_cadence_floor,revocation_cascade_kind,is_per_recipient,is_per_named_agent,is_post_mortem_eligible,requires_jurisdiction_code,cfr_42_part_2_compliant,hipaa_164_508_compliant,body_text_template_key,m22_template_version)
         VALUES ('42_cfr_part_2_release','42 CFR Part 2 Release','per_recipient',31536000,31536000,ARRAY['typed_signature_in_app'],ARRAY['30_days'],'part_2_release',true,false,false,false,true,false,'consent_record','v1'),
                ('hipaa_release','HIPAA Release','per_recipient',31536000,31536000,ARRAY['typed_signature_in_app'],ARRAY['30_days'],'hipaa_release',true,false,false,false,false,true,'consent_record','v1')
         ON CONFLICT (type_key) DO NOTHING`,
    );
    await admin.query(
      `INSERT INTO value_set (id,name,description,scope) VALUES ($1,'CMS hospice-specific HCPCS modifiers','GV, GW','platform') ON CONFLICT (id) DO NOTHING`,
      [CMS_HOSPICE_MODIFIER_VALUE_SET],
    );
    await admin.query(
      `INSERT INTO value_set_member (value_set_id,system_id,code,member_effective) VALUES
           ($1,'hcpcs','GV','2020-01-01'),($1,'hcpcs','GW','2020-01-01') ON CONFLICT DO NOTHING`,
      [CMS_HOSPICE_MODIFIER_VALUE_SET],
    );
    await admin.query(
      `INSERT INTO billing_edi_profile (organization_id,provider_entity_id,route_key,submitter_name,submitter_id,submitter_contact_name,submitter_contact_phone,receiver_name,receiver_id,receiver_application_code,set_by_membership_id)
         VALUES ($1,$2,'stedi','S2Q Synthetic Billing','SYNTEST','S2Q Synthetic Operator','5035550100','Stedi Test','STEDITEST','STEDITEST',$3)`,
      [orgId, providerId, membershipId],
    );

    registerSeam("PatientCoverageReader", buildPatientCoverageReader(app.db));
    registerTerminologySeams({ store: createDbTerminologyStore(app.db) });
    registerConsentSeams({ store: createDbConsentStore(app.db) });
    const digestLabel = createHash("sha256").update(`${FIXTURE_ID}:route`).digest("hex");
    authoringEnv = {
      DATABASE_URL: appUrl!,
      REDIS_URL: redisUrl!,
      NODE_ENV: "test",
      PROCESS_ROLE: "api",
      CLEARINGHOUSE_VENDOR: "",
      SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
      SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
      SYNTHETIC_BILLING_TEST_USER_ID: userId,
      SYNTHETIC_BILCH2R1_PROVIDER_ID: providerId,
      SYNTHETIC_BILCH2R1_CLAIM_ID: "00000000-0000-4000-8000-000000000001",
      SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: digestLabel,
      STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
      STEDI_TEST_CREDENTIAL_REF: `fixture:s2q-${FIXTURE_ID.replaceAll("-", "")}`,
      STEDI_TEST_ROUTE_APPROVAL_REF: `fixture:s2q-${FIXTURE_ID.replaceAll("-", "")}`,
      STEDI_TEST_SUBMITTER_ID: "SYNTEST",
      STEDI_TEST_PAYER_ID: "STEDI",
      STEDI_TEST_KEY_IS_TEST: "yes",
      STEDI_TEST_API_KEY: `fixture:${FIXTURE_ID.replaceAll("-", "")}`,
    };
    workerEnv = { ...authoringEnv, PROCESS_ROLE: "worker" };
    queuePort = buildM23SubmissionQueuePort(connection);
    queueEvents = new QueueEvents(M23_QUEUES.claimSubmit, { connection });
    await queueEvents.waitUntilReady();
  }, 180_000);

  afterAll(async () => {
    resetEffectivePermissionResolver();
    await Promise.all(workers.map((worker) => worker.close()));
    await queueEvents?.close();
    await Promise.all(queuePort?.queues.map((queue) => queue.close()) ?? []);
    await redis?.quit();
    await reservationBootstrapDb?.close();
    await app?.close();
    await wrongRoutePlatformDb?.close();
    await routeAdminPlatformDb?.close();
    await platform?.close();
    if (wrongRouteDatabaseName && admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${wrongRouteDatabaseName}"`);
    }
    if (reservationBootstrapLogin && admin) {
      await admin
        .query(`REVOKE m23_staging_synthetic_bootstrap FROM ${reservationBootstrapLogin}`)
        .catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS ${reservationBootstrapLogin}`).catch(() => undefined);
    }
    await admin?.end();
  });

  t(
    S2Q_WORKER_TEST_NAME,
    async () => {
      const range = { from: SERVICE_FROM, to: SERVICE_TO };
      const addressReader = buildPatientAddressReader(app.db);
      const m6Range = {
        forRange: (
          organizationId: string,
          targetPatientId: string,
          dates: { from: string; to: string },
        ) => claimAssemblyRangeContextForOrg(app.db, organizationId, targetPatientId, dates),
      };
      const providerCcn: ProviderCcnPort = {
        async ccnForProviderEntity(tx, organizationId, providerEntityId) {
          const rows = await (tx as typeof app.db)
            .select({ ccn: schema.providerEntities.ccn })
            .from(schema.providerEntities)
            .where(
              and(
                eq(schema.providerEntities.organizationId, organizationId),
                eq(schema.providerEntities.id, providerEntityId),
              ),
            )
            .limit(1);
          if (!rows[0]) throw new Error("synthetic provider CCN unavailable");
          return rows[0].ccn;
        },
      };
      const catalog = buildBootOutboxCatalog([M23_OUTBOX_EVENTS]);
      const publisher = buildTxOutboxPublisher(catalog);
      const outbox = {
        publish: (tx: never, input: never) =>
          publisher.publish(tx, { ...(input as object), callerModule: "m23" } as never),
      };
      const baseSeams = buildM23BootAssemblySeams(app.db, {
        outbox: outbox as never,
        providerCcn,
        m6ClaimRange: m6Range,
        physicianLicenseJurisdiction: {
          forServicePeriod: (organizationId, targetPatientId, dates) =>
            addressReader.serviceJurisdictionsBetween!(
              organizationId,
              targetPatientId,
              dates.from,
              dates.to,
            ),
        },
        m7ClaimDiagnoses: {
          forRange: (organizationId, targetPatientId, dates) =>
            claimDiagnosesForOrg(app.db, organizationId, targetPatientId, dates),
        },
        m8BillableEncounters: {
          inRange: (org, provider, patient, dates) =>
            billableEncountersInRangeForOrg(app.db, org, provider, patient, dates),
        },
        m8SignedEncounters: {
          inRange: (org, patient, dates) =>
            signedEncounterSnapshotsInRangeForOrg(app.db, org, patient, dates),
        },
        m8EncounterVisitIds: {
          forEncounters: (org, ids) => encounterVisitIdsForOrg(app.db, org, ids),
        },
        m18Compliance: {
          forVisits: (org, ids) => complianceStatesForVisitsForOrg(app.db, org, ids),
        },
        placeOfService: {
          residence: {
            residencesBetween: (org, patient, from, to) =>
              addressReader.residencesBetween(org, patient, from, to),
          },
          facilityKinds: { kindsFor: async () => new Map() },
        },
      });
      const isolatedParticipants = buildM23ClinicalParticipantsAdapter(
        m6Range,
        () => testProvider,
        {
          residence: {
            residencesBetween: (org, patient, from, to) =>
              addressReader.residencesBetween(org, patient, from, to),
          },
          facilityKinds: { kindsFor: async () => new Map() },
        },
        {
          forServicePeriod: (org, patient, dates) =>
            addressReader.serviceJurisdictionsBetween!(org, patient, dates.from, dates.to),
        },
        "isolated_test",
      );
      const seams = {
        ...baseSeams,
        mdm: {
          ...baseSeams.mdm,
          resolveClinicalParticipants: isolatedParticipants.resolveClinicalParticipants,
        },
      };
      const noeFixture: SyntheticNoeTestFixture = {
        fixtureId: FIXTURE_ID,
        organizationId: orgId,
        providerEntityId: providerId,
        admissionId,
        electionEffectiveDate: ELECTION_DAY,
        testClock: TEST_CLOCK,
        evidenceValidUntil: new Date(TEST_CLOCK.getTime() + 30 * 60_000),
        scenario: "accepted",
      };
      let noeScenario: SyntheticNoeTestFixture["scenario"] = "accepted";
      const noeSnapshots: unknown[] = [];
      const isolatedNoe = (request: Parameters<typeof simulateSyntheticNoeTestEvidence>[1]) => {
        const simulated = simulateSyntheticNoeTestEvidence(
          { ...noeFixture, scenario: noeScenario },
          request,
        );
        noeSnapshots.push(simulated);
        return simulated.snapshot;
      };
      const validationContext = buildClaimValidationContextPort({
        seams,
        eligibilityBound: false,
        now: () => TEST_CLOCK,
        isolatedSyntheticNoeTestEvidence: isolatedNoe,
      });
      const validationService = buildClaimValidationService(
        app.db as never,
        createDefaultBillingRegistry(),
        buildClaimStateService(app.db as never, { outbox: outbox as never }),
        {
          contextPort: validationContext,
          // Assembly's initial diagnostic run and the final validation are separate persisted runs.
          // Give the successful run a later timestamp so latest-run checks have an unambiguous order.
          now: (() => {
            let validationClock = TEST_CLOCK.getTime() + 60_000;
            return () => {
              validationClock += 1_000;
              return new Date(validationClock);
            };
          })(),
        },
      );
      const validationRunner = buildClaimValidationRunner({ validation: validationService });
      // The boot builder is the production wiring; replace only its MDM clinical participant seam with
      // the explicit isolated-test reader above. Production boot never receives this provider.
      const isolatedAssemblySeams = { ...seams };
      const m23Assembly = buildClaimAssemblyService(
        app.db as never,
        isolatedAssemblySeams as never,
      );

      const assembled = await m23Assembly.assemble(
        { organizationId: orgId, userId, membershipId, actorKind: "user" },
        {
          providerEntityId: providerId,
          patientId,
          serviceFrom: range.from,
          serviceTo: range.to,
          tob: "811",
        },
      );
      expect(assembled.state).toBe("DRAFT");
      claimId = assembled.claimId;

      const write = buildDrizzleM23WriteService(app.db as never, {
        outbox: outbox as never,
        jobs: { enqueue: async (_queue, dedupeKey) => ({ jobId: `s2q-validation:${dedupeKey}` }) },
        providerCcn,
      });
      const { validationRunId } = await write.validateClaim(actor(), claimId);
      await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
        validationRunner.run({
          tx: tx as never,
          organizationId: orgId,
          claimId,
          validationRunId,
          trigger: "initial_assembly",
        }),
      );

      const validated = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [claim] = await tx
            .select()
            .from(schema.claim)
            .where(and(eq(schema.claim.id, claimId), eq(schema.claim.organizationId, orgId)))
            .limit(1);
          const [run] = await tx
            .select()
            .from(schema.validationRun)
            .where(eq(schema.validationRun.id, validationRunId))
            .limit(1);
          const failures = await tx
            .select({ id: schema.validationResult.id })
            .from(schema.validationResult)
            .where(
              and(
                eq(schema.validationResult.validationRunId, validationRunId),
                eq(schema.validationResult.outcome, "fail"),
              ),
            );
          return { claim, run, failures };
        },
      );
      expect(noeSnapshots.at(-1)).toMatchObject({
        outcome: "usable",
        snapshot: { state: "ack_accepted", acceptedDate: plusDays(ELECTION_DAY, 2) },
      });
      expect(validated.claim?.state).toBe("READY");
      expect(validated.claim?.latestValidationRunId).toBe(validationRunId);
      expect(validated.run).toMatchObject({
        organizationId: orgId,
        claimId,
        outcome: "all_pass",
        completedAt: expect.any(Date),
      });
      expect(validated.failures).toHaveLength(validated.run?.rulesFailed ?? -1);
      expect(noeSnapshots.at(-1)).toMatchObject({
        snapshot: { syntheticTestProvenance: { intendedTransport: "test" } },
      });
      expect(
        await admin
          .query("SELECT 1 FROM noe_record WHERE admission_id=$1", [admissionId])
          .then((result) => result.rowCount),
      ).toBe(0);

      const m40Assessment = {
        organizationId: orgId,
        physicianId,
        jurisdiction: "OR",
        serviceFrom: SERVICE_FROM,
        serviceTo: SERVICE_TO,
      };
      const productionProvider = createMdmEntityProvider(createDbMdmStore(app.db));
      await expect(productionProvider.assessPhysicianLicense(m40Assessment)).resolves.toMatchObject(
        {
          valid: false,
          provenance: "synthetic_test",
        },
      );
      await expect(testProvider.assessPhysicianLicense(m40Assessment)).resolves.toMatchObject({
        valid: true,
        provenance: "synthetic_test",
      });

      const profile = buildDrizzleEdiProfileReader();
      const payerName = async (_tx: unknown, payerId: string) =>
        payerId === "STEDI" ? "STEDI Synthetic Test Payer" : null;
      const parties = buildClaim837iPartiesPortFactory({
        routeKey: "stedi",
        profile,
        provider: buildClaim837iProviderReader({
          sealedFacts: (tx, organizationId, entityId) =>
            buildFoundationSiteReader().providerEntityBillingFacts(tx, organizationId, entityId),
          decryptTaxId: (input) => taxCipher.decrypt(input),
        }),
        payerName,
      });
      const artifactsCipher = createMessageBodyCipher({ sealScheme: "ring", keys });
      const evidenceCipher = {
        async sealRing(organizationId: string, plaintext: string, aadContext: string) {
          const sealed = await artifactsCipher.sealRing(organizationId, plaintext, aadContext);
          return { ...sealed, keyVersion: ringEnvelopeVersion(sealed.cipher) };
        },
        async open(
          organizationId: string,
          ciphertext: Buffer,
          aadContext: string,
          expectedKeyVersion: string,
        ) {
          if (
            bodyEnvelopeScheme(ciphertext) !== "ring" ||
            ringEnvelopeVersion(ciphertext) !== expectedKeyVersion
          )
            throw new Error("S2Q test key version mismatch");
          return artifactsCipher.open(organizationId, ciphertext, aadContext);
        },
      };
      artifactStore = createStediTestSubmissionArtifactStore(app.db, evidenceCipher);
      responseStore = createStediTestSubmissionResponseStore({
        db: app.db,
        cipher: evidenceCipher,
        artifacts: artifactStore,
        credentialReference: authoringEnv.STEDI_TEST_CREDENTIAL_REF!,
      });
      const renderer = {
        previewIntegrityKey: randomBytes(32).toString("hex"),
        admission: buildM23BootAssemblySeams(app.db, { providerCcn, m6ClaimRange: m6Range })
          .admission,
        mbiUnlock: () => buildMbiUnlockReader(app.db),
        patients: createPatientReader(createDrizzlePatientReaderStore(app.db)),
        addresses: addressReader,
        parties: (tx: typeof app.db) => parties(tx),
        accountReference: "engrace-hospice-test",
      };
      const claimRow = (
        await admin.query<{ version: number }>("SELECT version FROM claim WHERE id=$1", [claimId])
      ).rows[0]!;
      authoringEnv.SYNTHETIC_BILCH2R1_CLAIM_ID = claimId;
      const fingerprint = createHash("sha256")
        .update(`${FIXTURE_ID}:${orgId}:${providerId}:${claimId}:stedi-test`)
        .digest("hex");
      authoringEnv.SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT = fingerprint;
      workerEnv.SYNTHETIC_BILCH2R1_CLAIM_ID = claimId;
      workerEnv.SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT = fingerprint;
      binding = {
        database: {
          host: "pgs2q",
          port: new URL(appUrl!).port || "5432",
          database: new URL(appUrl!).pathname.slice(1),
          role: "chartwarden_app",
        },
        redis: {
          host: "redis",
          port: String(connection.port),
          database: connection.db,
          runId: expectedRedisRunId!,
        },
        organizationId: orgId,
        userId,
        providerEntityId: providerId,
        claimId,
        routeFingerprint: fingerprint,
        interceptedFetch: (async (input, init) => {
          const body = String(init?.body ?? "");
          const method = init?.method ?? "GET";
          interceptedCalls.push({ endpoint: String(input), method, body });
          if (method === "GET") return Response.json({ transactions: [], nextPageToken: null });
          if (transportBehavior === "ambiguous_exception")
            throw new Error("synthetic transport interruption after intercepted POST");
          if (transportBehavior === "ambiguous_status")
            return Response.json({ status: "PENDING" }, { status: 503 });
          if (transportBehavior === "held") {
            transportEntered?.();
            await transportRelease;
          }
          const payload = JSON.parse(body) as { x12?: string };
          const control = /CLM\*([^*]+)/.exec(payload.x12 ?? "")?.[1] ?? "missing";
          const ack = [
            "ISA*00*          *00*          *ZZ*STEDITEST      *ZZ*SYNTEST        *260930*1000*^*00501*000000101*0*T*:~",
            "GS*HN*STEDITEST*SYNTEST*20260930*1000*1*X*005010X214~",
            "ST*277*0001*005010X214~",
            "BHT*0085*08*S2QACK*20260930*1000*TH~",
            "HL*1**20*1~HL*2*1*21*1~HL*3*2*19*1~HL*4*3*PT*0~",
            `TRN*2*${control}~STC*${transportBehavior === "rejected" ? "A7:21" : "A1:20"}*20260930*WQ*0~`,
            "SE*9*0001~GE*1*1~IEA*1*000000101~",
          ].join("");
          return Response.json({
            status: "SUCCESS",
            claimReference: { correlationId: `local-${authorizedSubmissionId}` },
            x12: ack,
          });
        }) as typeof fetch,
      };
      // The callback reads this only when the queued worker invokes it after authorization.
      workerEnv = {
        ...workerEnv,
        PROCESS_ROLE: "worker",
        STEDI_TEST_API_KEY: `fixture:${FIXTURE_ID.replaceAll("-", "")}`,
      };
      authoringEnv.PROCESS_ROLE = "api";
      expect(syntheticStediTestRuntimeAllowed(authoringEnv, "api", binding)).toBe(true);
      expect(() =>
        buildApplicationM23WorkerDeps({
          env: workerEnv,
          attempts: createDrizzleAttemptStore(app.db),
          connection,
          db: app.db as never,
          syntheticStediArtifactStore: artifactStore,
          syntheticStediResponseStore: responseStore,
        }),
      ).toThrow();

      const authorized = await authorizeSyntheticClaimSimulation({
        db: app.db,
        outbox: outbox as never,
        actor: actor() as never,
        claimId,
        env: authoringEnv,
        now: TEST_CLOCK,
        institutionalRenderer: renderer,
        stediArtifactStore: artifactStore,
        transportMode: "stedi_test",
        isolatedStediTestRuntimeBinding: binding,
      });
      authorizedSubmissionId = authorized.submissionId;
      expect(authorized.artifactSha256).toMatch(/^[a-f0-9]{64}$/);
      const authorizationWindow = await admin.query<{ created_at: Date; valid_until: Date }>(
        "SELECT created_at, valid_until FROM synthetic_claim_transport_authorization WHERE id=$1",
        [authorized.authorizationId],
      );
      expect(authorizationWindow.rows[0]?.created_at.toISOString()).toBe(TEST_CLOCK.toISOString());
      expect(
        authorizationWindow.rows[0]?.valid_until.getTime() -
          authorizationWindow.rows[0]!.created_at.getTime(),
      ).toBe(60 * 60_000);
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM outbox_event WHERE organization_id=$1 AND event_type='m23.claim.submit_requested' AND aggregate_id=$2",
            [orgId, claimId],
          )
        ).rows[0]?.n,
      ).toBe(1);
      const artifact = await artifactStore.read({
        organizationId: orgId,
        providerEntityId: providerId,
        claimId,
        claimVersion: claimRow.version,
        submissionId: authorized.submissionId,
        authorizationId: authorized.authorizationId,
        accountReference: "engrace-hospice-test",
        credentialReference: authoringEnv.STEDI_TEST_CREDENTIAL_REF!,
        payerId: authoringEnv.STEDI_TEST_PAYER_ID!,
        destinationEndpoint: STEDI_TEST_RAW_ENDPOINT,
        artifactSha256: authorized.artifactSha256,
      });
      expect(createHash("sha256").update(artifact.x12).digest("hex")).toBe(
        authorized.artifactSha256,
      );

      const dispatcher = createOutboxDispatcher({
        db: app.db,
        orgs: { listActiveOrgs: async () => [{ organizationId: orgId }] },
        eventCatalog: catalog,
        consumers: [buildM23SubmissionRequestConsumer(queuePort.port)],
        options: {
          batchSize: 100,
          maxAttempts: 1,
          clock: () => TEST_CLOCK.getTime(),
          log: () => undefined,
        },
      });
      const dispatched = await dispatcher.tick();
      expect(dispatched.delivered).toBeGreaterThanOrEqual(1);
      const expectedJobId = m23JobId("claim.submit", authorized.submissionId);
      expect(authorized.jobId).toBe(expectedJobId);
      const submitQueue = queuePort.queues.find((queue) => queue.name === M23_QUEUES.claimSubmit)!;
      const submitted = await queuePort.queues
        .find((q) => q.name === M23_QUEUES.claimSubmit)
        ?.getJob(expectedJobId);
      expect(submitted).not.toBeNull();
      expect(submitted?.data).toMatchObject({
        organizationId: orgId,
        claimId,
        submissionId: authorized.submissionId,
        syntheticAuthorizationId: authorized.authorizationId,
      });

      const submissionRequestEvents = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        (tx) =>
          tx
            .select()
            .from(schema.outboxEvents)
            .where(
              and(
                eq(schema.outboxEvents.organizationId, orgId),
                eq(schema.outboxEvents.eventType, "m23.claim.submit_requested"),
              ),
            ),
      );
      const submissionRequestEvent = submissionRequestEvents.find((event) => {
        const payload = event.payload;
        return (
          typeof payload === "object" &&
          payload !== null &&
          "submissionId" in payload &&
          payload.submissionId === authorized.submissionId
        );
      });
      expect(submissionRequestEvent).toBeDefined();
      const requestConsumer = buildM23SubmissionRequestConsumer(queuePort.port);
      await requestConsumer.handle(submissionRequestEvent! as never);
      await requestConsumer.handle(submissionRequestEvent! as never);
      expect((await submitQueue.getJobCounts("waiting")).waiting).toBe(1);

      const deps = buildApplicationM23WorkerDeps({
        env: workerEnv,
        attempts: createDrizzleAttemptStore(app.db),
        connection,
        db: app.db as never,
        syntheticStediArtifactStore: artifactStore,
        syntheticStediResponseStore: responseStore,
        interceptedFetch: binding.interceptedFetch,
        isolatedStediTestRuntimeBinding: binding,
      });
      workers = registerM23ClaimSubmissionWorkers(deps, workerEnv);
      const job = await queuePort.queues
        .find((q) => q.name === M23_QUEUES.claimSubmit)
        ?.getJob(expectedJobId);
      await job!.waitUntilFinished(queueEvents, 30_000);
      expect(interceptedCalls).toHaveLength(1);
      expect(interceptedCalls[0]).toMatchObject({
        endpoint: STEDI_TEST_RAW_ENDPOINT,
        method: "POST",
      });
      expect(interceptedCalls[0]?.body).toContain("ISA*");
      expect(interceptedCalls[0]?.body).not.toContain("STEDI_API_KEY");

      const persisted = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [submission] = await tx
            .select()
            .from(schema.claimSubmission)
            .where(
              and(
                eq(schema.claimSubmission.id, authorized.submissionId),
                eq(schema.claimSubmission.organizationId, orgId),
              ),
            )
            .limit(1);
          const [ack] = await tx
            .select()
            .from(schema.claimAcknowledgment)
            .where(eq(schema.claimAcknowledgment.submissionId, authorized.submissionId))
            .limit(1);
          return { submission, ack };
        },
      );
      expect(persisted.submission).toMatchObject({
        outcome: "submitted",
        dispatchState: "finished",
        expectedRouteFingerprint: fingerprint,
      });
      expect(persisted.submission?.reviewedSourceFingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(persisted.ack).toMatchObject({ stage: "clearinghouse", outcomeStatus: "accepted" });
      const response = await responseStore.read({
        organizationId: orgId,
        submissionId: authorized.submissionId,
        authorizationId: authorized.authorizationId,
        requestSha256: authorized.artifactSha256,
      });
      expect(response.row.httpStatus).toBe(200);
      expect(response.rawBody).toContain("S2QACK");
      expect(response.rawBody).not.toContain("fixture:");
      expect(interceptedCalls[0]?.endpoint).toBe(STEDI_TEST_RAW_ENDPOINT);

      const deduplicated = await submitQueue.add(job!.name, job!.data, { jobId: expectedJobId });
      expect(deduplicated.id).toBe(expectedJobId);
      await deduplicated.waitUntilFinished(queueEvents, 30_000);
      const replay = await submitQueue.add(job!.name, job!.data, {
        jobId: `${expectedJobId}-replay`,
      });
      await replay.waitUntilFinished(queueEvents, 30_000);
      expect(await replay.getState()).toBe("completed");

      const missingAuthorization = await submitQueue.add(
        job!.name,
        { ...job!.data, syntheticAuthorizationId: randomUUID() },
        { jobId: `${expectedJobId}-missing-authorization` },
      );
      await expect(missingAuthorization.waitUntilFinished(queueEvents, 30_000)).rejects.toThrow();
      expect(await missingAuthorization.getState()).toBe("failed");
      expect(interceptedCalls).toHaveLength(1);
      const persistedAfterRefusals = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [submission] = await tx
            .select()
            .from(schema.claimSubmission)
            .where(
              and(
                eq(schema.claimSubmission.id, authorized.submissionId),
                eq(schema.claimSubmission.organizationId, orgId),
              ),
            )
            .limit(1);
          return submission;
        },
      );
      expect(persistedAfterRefusals).toMatchObject({
        outcome: "submitted",
        dispatchState: "finished",
      });
      await expect(
        revokeSyntheticClaimSimulation({
          db: app.db,
          actor: actor() as never,
          authorizationId: authorized.authorizationId,
          env: authoringEnv,
          isolatedStediTestRuntimeBinding: binding,
          now: TEST_CLOCK,
        }),
      ).rejects.toThrow();
      const dispatchedAuthorization = await admin.query<{ revoked_at: Date | null }>(
        "SELECT revoked_at FROM synthetic_claim_transport_authorization WHERE id=$1",
        [authorized.authorizationId],
      );
      expect(dispatchedAuthorization.rows[0]?.revoked_at).toBeNull();

      const closeWorkers = async () => {
        await Promise.all(workers.map((worker) => worker.close()));
        workers = [];
      };
      let followupDayOffset = 7;
      const prepareFollowup = async (label: string) => {
        const serviceDay = plusDays(SERVICE_FROM, followupDayOffset++);
        const followup = await m23Assembly.assemble(
          { organizationId: orgId, userId, membershipId, actorKind: "user" },
          {
            providerEntityId: providerId,
            patientId,
            serviceFrom: serviceDay,
            serviceTo: serviceDay,
            tob: "811",
          },
        );
        const validation = await write.validateClaim(actor(), followup.claimId);
        await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
          validationRunner.run({
            tx: tx as never,
            organizationId: orgId,
            claimId: followup.claimId,
            validationRunId: validation.validationRunId,
            trigger: "initial_assembly",
          }),
        );
        const ready = await withOrgContext(
          app.db,
          { organizationId: orgId, userId },
          async (tx) => {
            const [claim] = await tx
              .select()
              .from(schema.claim)
              .where(
                and(eq(schema.claim.id, followup.claimId), eq(schema.claim.organizationId, orgId)),
              )
              .limit(1);
            const [run] = await tx
              .select()
              .from(schema.validationRun)
              .where(eq(schema.validationRun.id, validation.validationRunId))
              .limit(1);
            return { claim, run };
          },
        );
        expect(ready.claim?.state).toBe("READY");
        expect(ready.claim?.latestValidationRunId).toBe(validation.validationRunId);
        expect(ready.run?.outcome).toBe("all_pass");

        const fingerprint = createHash("sha256")
          .update(`${FIXTURE_ID}:${label}:${followup.claimId}:stedi-test`)
          .digest("hex");
        const scenarioEnv = {
          ...authoringEnv,
          SYNTHETIC_BILCH2R1_CLAIM_ID: followup.claimId,
          SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: fingerprint,
        };
        const scenarioBinding: IsolatedStediTestRuntimeBinding = {
          ...binding,
          claimId: followup.claimId,
          routeFingerprint: fingerprint,
        };
        const claimVersion = ready.claim!.version;
        const authorization = await authorizeSyntheticClaimSimulation({
          db: app.db,
          outbox: outbox as never,
          actor: actor() as never,
          claimId: followup.claimId,
          env: scenarioEnv,
          now: TEST_CLOCK,
          institutionalRenderer: renderer,
          stediArtifactStore: artifactStore,
          transportMode: "stedi_test",
          isolatedStediTestRuntimeBinding: scenarioBinding,
        });
        await dispatcher.tick();
        const queuedJob = await submitQueue.getJob(authorization.jobId);
        expect(queuedJob).not.toBeNull();
        return {
          claimId: followup.claimId,
          claimVersion,
          env: scenarioEnv,
          binding: scenarioBinding,
          authorization,
          job: queuedJob!,
        };
      };
      const runQueuedJob = async (
        scenario: Awaited<ReturnType<typeof prepareFollowup>>,
        options: {
          env?: Record<string, string | undefined>;
          now?: () => Date;
          binding?: IsolatedStediTestRuntimeBinding;
          artifactStore?: ReturnType<typeof createStediTestSubmissionArtifactStore>;
        } = {},
      ) => {
        await closeWorkers();
        const scenarioWorkerEnv = {
          ...scenario.env,
          PROCESS_ROLE: "worker",
          STEDI_TEST_API_KEY: `fixture:${FIXTURE_ID.replaceAll("-", "")}`,
          ...(options.env ?? {}),
        };
        const scenarioBinding = options.binding ?? scenario.binding;
        const deps = buildApplicationM23WorkerDeps({
          env: scenarioWorkerEnv,
          attempts: createDrizzleAttemptStore(app.db),
          connection,
          db: app.db as never,
          now: options.now,
          syntheticStediArtifactStore: options.artifactStore ?? artifactStore,
          syntheticStediResponseStore: responseStore,
          interceptedFetch: scenarioBinding.interceptedFetch,
          isolatedStediTestRuntimeBinding: scenarioBinding,
        });
        workers = registerM23ClaimSubmissionWorkers(deps, scenarioWorkerEnv);
        const currentJob = await submitQueue.getJob(scenario.job.id!);
        if (!currentJob) throw new Error("S2Q scenario job was not present in the isolated queue");
        let failed = false;
        try {
          await currentJob.waitUntilFinished(queueEvents, 30_000);
        } catch {
          failed = true;
        }
        const state = await currentJob.getState();
        await closeWorkers();
        return { failed, state, workerEnv: scenarioWorkerEnv, deps };
      };

      // A real failed M23 validation must not issue a durable Test authorization or dispatch job.
      const blockedDay = plusDays(SERVICE_FROM, followupDayOffset++);
      const blockedClaim = await m23Assembly.assemble(
        { organizationId: orgId, userId, membershipId, actorKind: "user" },
        {
          providerEntityId: providerId,
          patientId,
          serviceFrom: blockedDay,
          serviceTo: blockedDay,
          tob: "811",
        },
      );
      const blockedValidation = await write.validateClaim(actor(), blockedClaim.claimId);
      noeScenario = "missing_acknowledgment";
      await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
        validationRunner.run({
          tx: tx as never,
          organizationId: orgId,
          claimId: blockedClaim.claimId,
          validationRunId: blockedValidation.validationRunId,
          trigger: "initial_assembly",
        }),
      );
      noeScenario = "accepted";
      const blockedFacts = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [claim] = await tx
            .select({
              state: schema.claim.state,
              latestValidationRunId: schema.claim.latestValidationRunId,
            })
            .from(schema.claim)
            .where(eq(schema.claim.id, blockedClaim.claimId))
            .limit(1);
          const [run] = await tx
            .select({
              outcome: schema.validationRun.outcome,
              rulesFailed: schema.validationRun.rulesFailed,
            })
            .from(schema.validationRun)
            .where(eq(schema.validationRun.id, blockedValidation.validationRunId))
            .limit(1);
          return { claim, run };
        },
      );
      expect(blockedFacts.claim?.state).not.toBe("READY");
      expect(blockedFacts.claim?.latestValidationRunId).toBe(blockedValidation.validationRunId);
      expect(blockedFacts.run?.outcome).not.toBe("all_pass");
      const blockedFingerprint = createHash("sha256")
        .update(`${FIXTURE_ID}:blocked:${blockedClaim.claimId}`)
        .digest("hex");
      const blockedEnv = {
        ...authoringEnv,
        SYNTHETIC_BILCH2R1_CLAIM_ID: blockedClaim.claimId,
        SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: blockedFingerprint,
      };
      await expect(
        authorizeSyntheticClaimSimulation({
          db: app.db,
          outbox: outbox as never,
          actor: actor() as never,
          claimId: blockedClaim.claimId,
          env: blockedEnv,
          now: TEST_CLOCK,
          institutionalRenderer: renderer,
          stediArtifactStore: artifactStore,
          transportMode: "stedi_test",
          isolatedStediTestRuntimeBinding: {
            ...binding,
            claimId: blockedClaim.claimId,
            routeFingerprint: blockedFingerprint,
          },
        }),
      ).rejects.toThrow();

      // The two authorization reads straddle a controlled expiry. The locked check must use the
      // injected clock too, and must refuse before reserving the dispatch or invoking transport.
      transportBehavior = "accepted";
      const expired = await prepareFollowup("expired-authorization");
      const beforeExpiry = new Date(TEST_CLOCK);
      const afterExpiry = new Date(TEST_CLOCK.getTime() + 61 * 60_000);
      let expiryClockRead = 0;
      const expiredStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const expiredResult = await runQueuedJob(expired, {
        now: () => (++expiryClockRead === 1 ? beforeExpiry : afterExpiry),
      });
      expect(expiredResult.failed).toBe(true);
      expect(expiredResult.state).toBe("failed");
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(expiredStart);
      const expiredRow = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [row] = await tx
            .select({
              outcome: schema.claimSubmission.outcome,
              dispatchState: schema.claimSubmission.dispatchState,
            })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, expired.authorization.submissionId))
            .limit(1);
          return row;
        },
      );
      expect(expiredRow).toMatchObject({ outcome: "queued", dispatchState: "pending" });

      const revoked = await prepareFollowup("revoked-authorization");
      expect(
        await revokeSyntheticClaimSimulation({
          db: app.db,
          actor: actor() as never,
          authorizationId: revoked.authorization.authorizationId,
          env: revoked.env,
          isolatedStediTestRuntimeBinding: revoked.binding,
          now: TEST_CLOCK,
        }),
      ).toBe(true);
      const revokedStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const revokedResult = await runQueuedJob(revoked);
      expect(revokedResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(revokedStart);

      const wrongCredential = await prepareFollowup("wrong-credential");
      const wrongCredentialStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const wrongCredentialResult = await runQueuedJob(wrongCredential, {
        env: { STEDI_TEST_CREDENTIAL_REF: "fixture:wrong-synthetic-reference" },
      });
      expect(wrongCredentialResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongCredentialStart,
      );

      const wrongRouteApproval = await prepareFollowup("wrong-route-approval");
      const wrongApprovalStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const wrongApprovalResult = await runQueuedJob(wrongRouteApproval, {
        env: { STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:wrong-route-approval" },
      });
      expect(wrongApprovalResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongApprovalStart,
      );

      const wrongPayer = await prepareFollowup("wrong-payer-route");
      const wrongPayerStart = interceptedCalls.filter((call) => call.method === "POST").length;
      await expect(
        runQueuedJob(wrongPayer, { env: { STEDI_TEST_PAYER_ID: "OTHER_TEST_PAYER" } }),
      ).rejects.toThrow();
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongPayerStart,
      );

      const wrongProvider = await prepareFollowup("wrong-provider");
      const otherProviderId = randomUUID();
      const wrongProviderStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const wrongProviderResult = await runQueuedJob(wrongProvider, {
        env: { SYNTHETIC_BILCH2R1_PROVIDER_ID: otherProviderId },
        binding: { ...wrongProvider.binding, providerEntityId: otherProviderId },
      });
      expect(wrongProviderResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongProviderStart,
      );

      const wrongTenant = await prepareFollowup("wrong-tenant");
      await wrongTenant.job.updateData({ ...wrongTenant.job.data, organizationId: randomUUID() });
      const wrongTenantStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const wrongTenantResult = await runQueuedJob(wrongTenant);
      expect(wrongTenantResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongTenantStart,
      );

      const foreignOrganizationId = randomUUID();
      const foreignUserId = randomUUID();
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,'S2Q Foreign Synthetic Hospice','S2Q Foreign Synthetic Hospice')",
        [foreignOrganizationId, `s2q-foreign-${foreignOrganizationId.slice(0, 8)}`],
      );
      await admin.query(
        "INSERT INTO \"user\" (id,email,name) VALUES ($1,$2,'Synthetic Foreign Operator')",
        [foreignUserId, `s2q-foreign-${foreignUserId}@stedi-test.example.test`],
      );
      await admin.query(
        "INSERT INTO membership (id,user_id,organization_id,status) VALUES ($1,$2,$3,'active')",
        [randomUUID(), foreignUserId, foreignOrganizationId],
      );
      const foreignTenantJob = await prepareFollowup("authorization-from-another-tenant");
      await foreignTenantJob.job.updateData({
        ...foreignTenantJob.job.data,
        organizationId: foreignOrganizationId,
      });
      const foreignTenantStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const foreignTenantResult = await runQueuedJob(foreignTenantJob, {
        env: {
          SYNTHETIC_BILLING_TEST_ORG_ID: foreignOrganizationId,
          SYNTHETIC_BILLING_TEST_USER_ID: foreignUserId,
        },
        binding: {
          ...foreignTenantJob.binding,
          organizationId: foreignOrganizationId,
          userId: foreignUserId,
        },
      });
      expect(foreignTenantResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        foreignTenantStart,
      );

      const noLongerReady = await prepareFollowup("claim-no-longer-ready");
      noeScenario = "missing_acknowledgment";
      const blockingValidation = await write.validateClaim(actor(), noLongerReady.claimId);
      await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
        validationRunner.run({
          tx: tx as never,
          organizationId: orgId,
          claimId: noLongerReady.claimId,
          validationRunId: blockingValidation.validationRunId,
          trigger: "manual_re_run",
        }),
      );
      noeScenario = "accepted";
      const afterBlockingRun = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [claim] = await tx
            .select({
              state: schema.claim.state,
              latestValidationRunId: schema.claim.latestValidationRunId,
            })
            .from(schema.claim)
            .where(eq(schema.claim.id, noLongerReady.claimId))
            .limit(1);
          const [run] = await tx
            .select({
              outcome: schema.validationRun.outcome,
              rulesFailed: schema.validationRun.rulesFailed,
            })
            .from(schema.validationRun)
            .where(eq(schema.validationRun.id, blockingValidation.validationRunId))
            .limit(1);
          return { claim, run };
        },
      );
      expect(afterBlockingRun.claim?.state).not.toBe("READY");
      expect(afterBlockingRun.run?.outcome).not.toBe("all_pass");
      expect(afterBlockingRun.run?.rulesFailed).toBeGreaterThan(0);
      const noLongerReadyStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const noLongerReadyResult = await runQueuedJob(noLongerReady);
      expect(noLongerReadyResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        noLongerReadyStart,
      );

      const changedVersion = await prepareFollowup("changed-claim-version");
      await admin.query("UPDATE claim SET version=version+1 WHERE id=$1", [changedVersion.claimId]);
      const changedVersionStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const changedVersionResult = await runQueuedJob(changedVersion);
      expect(changedVersionResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        changedVersionStart,
      );

      const staleValidation = await prepareFollowup("stale-validation");
      await admin.query("UPDATE claim SET latest_validation_run_id=NULL WHERE id=$1", [
        staleValidation.claimId,
      ]);
      const staleValidationStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const staleValidationResult = await runQueuedJob(staleValidation);
      expect(staleValidationResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        staleValidationStart,
      );

      const wrongAccount = await prepareFollowup("wrong-test-account");
      const wrongAccountStart = interceptedCalls.filter((call) => call.method === "POST").length;
      await expect(
        runQueuedJob(wrongAccount, {
          env: { STEDI_TEST_ACCOUNT_REFERENCE: "another-test-account" },
        }),
      ).rejects.toThrow();
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongAccountStart,
      );

      const productionMode = await prepareFollowup("production-mode-refusal");
      const productionModeStart = interceptedCalls.filter((call) => call.method === "POST").length;
      await expect(
        runQueuedJob(productionMode, { env: { STEDI_TEST_KEY_IS_TEST: "no" } }),
      ).rejects.toThrow();
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        productionModeStart,
      );

      const otherClaimAuth = await prepareFollowup("wrong-artifact-authorization-source");
      const wrongArtifactBinding = await prepareFollowup("wrong-protected-artifact-binding");
      await wrongArtifactBinding.job.updateData({
        ...wrongArtifactBinding.job.data,
        syntheticAuthorizationId: otherClaimAuth.authorization.authorizationId,
      });
      const wrongArtifactStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const wrongArtifactResult = await runQueuedJob(wrongArtifactBinding);
      expect(wrongArtifactResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongArtifactStart,
      );

      const changedArtifactDigest = await prepareFollowup("changed-protected-artifact-digest");
      const originalArtifactRead = artifactStore.read.bind(artifactStore);
      const digestMismatchStore = {
        ...artifactStore,
        async read(identity: Parameters<typeof artifactStore.read>[0]) {
          const original = await originalArtifactRead(identity);
          return {
            ...original,
            artifactSha256: createHash("sha256")
              .update("different controlled artifact")
              .digest("hex"),
          };
        },
      };
      const digestMismatchStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const digestMismatchResult = await runQueuedJob(changedArtifactDigest, {
        artifactStore: digestMismatchStore,
      });
      expect(digestMismatchResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        digestMismatchStart,
      );

      // Route fingerprint mismatch is durable: the job hint and authorization must agree before any POST.
      const wrongRoute = await prepareFollowup("wrong-route");
      await wrongRoute.job.updateData({
        ...wrongRoute.job.data,
        expectedRouteFingerprint: createHash("sha256").update("unapproved-route").digest("hex"),
      });
      const wrongRouteStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const wrongRouteResult = await runQueuedJob(wrongRoute);
      expect(wrongRouteResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        wrongRouteStart,
      );
      const wrongRouteRow = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [row] = await tx
            .select({
              outcome: schema.claimSubmission.outcome,
              dispatchState: schema.claimSubmission.dispatchState,
            })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, wrongRoute.authorization.submissionId))
            .limit(1);
          return row;
        },
      );
      expect(wrongRouteRow).toMatchObject({ outcome: "queued", dispatchState: "pending" });

      const missingReviewedFingerprint = await prepareFollowup("missing-reviewed-fingerprint");
      await missingReviewedFingerprint.job.updateData({
        ...missingReviewedFingerprint.job.data,
        reviewedSourceFingerprint: undefined,
      });
      const missingFingerprintStart = interceptedCalls.filter(
        (call) => call.method === "POST",
      ).length;
      const missingFingerprintResult = await runQueuedJob(missingReviewedFingerprint);
      expect(missingFingerprintResult.failed).toBe(true);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        missingFingerprintStart,
      );

      // A synthetic transport exception represents an ambiguous send. Redelivery after a fresh
      // worker registration must preserve the durable in_doubt state and never POST a second time.
      const ambiguous = await prepareFollowup("ambiguous-exception");
      transportBehavior = "ambiguous_exception";
      const ambiguousStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const firstAmbiguousResult = await runQueuedJob(ambiguous);
      expect(firstAmbiguousResult.failed).toBe(false);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        ambiguousStart + 1,
      );
      const ambiguousRow = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [row] = await tx
            .select({
              outcome: schema.claimSubmission.outcome,
              dispatchState: schema.claimSubmission.dispatchState,
            })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, ambiguous.authorization.submissionId))
            .limit(1);
          return row;
        },
      );
      expect(ambiguousRow).toMatchObject({ outcome: "queued", dispatchState: "in_doubt" });
      transportBehavior = "accepted";
      const redelivery = await submitQueue.add(ambiguous.job.name, ambiguous.job.data, {
        jobId: `${ambiguous.job.id}-after-restart`,
      });
      workers = registerM23ClaimSubmissionWorkers(
        firstAmbiguousResult.deps,
        firstAmbiguousResult.workerEnv,
      );
      await redelivery.waitUntilFinished(queueEvents, 30_000);
      await closeWorkers();
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        ambiguousStart + 1,
      );
      const reconStart = interceptedCalls.filter((call) => call.method === "POST").length;
      await reconcileSyntheticStediClaimSubmit(
        firstAmbiguousResult.deps,
        ambiguous.job.data,
        firstAmbiguousResult.workerEnv,
      );
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(reconStart);
      expect(interceptedCalls.filter((call) => call.method === "GET").length).toBeGreaterThan(0);
      const ambiguousAfterReconciliation = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [submission] = await tx
            .select({
              outcome: schema.claimSubmission.outcome,
              dispatchState: schema.claimSubmission.dispatchState,
            })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, ambiguous.authorization.submissionId))
            .limit(1);
          const [authorization] = await tx
            .select({
              revokedAt: schema.syntheticClaimTransportAuthorization.revokedAt,
              artifactSha256: schema.syntheticClaimTransportAuthorization.artifactSha256,
            })
            .from(schema.syntheticClaimTransportAuthorization)
            .where(
              eq(
                schema.syntheticClaimTransportAuthorization.id,
                ambiguous.authorization.authorizationId,
              ),
            )
            .limit(1);
          const [artifact] = await tx
            .select({ artifactSha256: schema.stediTestSubmissionArtifact.artifactSha256 })
            .from(schema.stediTestSubmissionArtifact)
            .where(
              eq(
                schema.stediTestSubmissionArtifact.submissionId,
                ambiguous.authorization.submissionId,
              ),
            )
            .limit(1);
          return { submission, authorization, artifact };
        },
      );
      expect(ambiguousAfterReconciliation.submission).toMatchObject({
        outcome: "queued",
        dispatchState: "in_doubt",
      });
      expect(ambiguousAfterReconciliation.authorization).toMatchObject({
        revokedAt: null,
        artifactSha256: ambiguous.authorization.artifactSha256,
      });
      expect(ambiguousAfterReconciliation.artifact?.artifactSha256).toBe(
        ambiguous.authorization.artifactSha256,
      );

      // A correlated 277CA with a rejected edit status is a durable rejection, not an acceptance
      // and not an ambiguous send.
      const rejected = await prepareFollowup("explicit-rejection");
      transportBehavior = "rejected";
      const rejectedStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const rejectedResult = await runQueuedJob(rejected);
      expect(rejectedResult.failed).toBe(false);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        rejectedStart + 1,
      );
      const rejectedRow = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [submission] = await tx
            .select({
              outcome: schema.claimSubmission.outcome,
              dispatchState: schema.claimSubmission.dispatchState,
            })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, rejected.authorization.submissionId))
            .limit(1);
          const [ack] = await tx
            .select({ outcomeStatus: schema.claimAcknowledgment.outcomeStatus })
            .from(schema.claimAcknowledgment)
            .where(eq(schema.claimAcknowledgment.submissionId, rejected.authorization.submissionId))
            .limit(1);
          return { submission, ack };
        },
      );
      expect(rejectedRow.submission).toMatchObject({
        outcome: "failed_portal",
        dispatchState: "finished",
      });
      expect(rejectedRow.ack).toMatchObject({ outcomeStatus: "rejected" });
      const rejectedResponse = await responseStore.read({
        organizationId: orgId,
        submissionId: rejected.authorization.submissionId,
        authorizationId: rejected.authorization.authorizationId,
        requestSha256: rejected.authorization.artifactSha256,
      });
      expect(rejectedResponse.row.httpStatus).toBe(200);
      expect(rejectedResponse.rawBody).toContain("A7:21");
      transportBehavior = "accepted";

      const uncertainStatus = await prepareFollowup("ambiguous-http-status");
      transportBehavior = "ambiguous_status";
      const uncertainStatusStart = interceptedCalls.filter((call) => call.method === "POST").length;
      const uncertainStatusResult = await runQueuedJob(uncertainStatus);
      expect(uncertainStatusResult.failed).toBe(false);
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        uncertainStatusStart + 1,
      );
      const uncertainStatusRow = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [row] = await tx
            .select({
              outcome: schema.claimSubmission.outcome,
              dispatchState: schema.claimSubmission.dispatchState,
            })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, uncertainStatus.authorization.submissionId))
            .limit(1);
          return row;
        },
      );
      expect(uncertainStatusRow).toMatchObject({ outcome: "queued", dispatchState: "in_doubt" });
      transportBehavior = "accepted";

      const concurrent = await prepareFollowup("concurrent-delivery");
      transportBehavior = "held";
      const concurrentPostBaseline = interceptedCalls.filter(
        (call) => call.method === "POST",
      ).length;
      let enteredResolve!: () => void;
      let releaseResolve!: () => void;
      const entered = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      });
      transportEntered = () => enteredResolve();
      transportRelease = new Promise<void>((resolve) => {
        releaseResolve = resolve;
      });
      await closeWorkers();
      const concurrentWorkerEnv = {
        ...concurrent.env,
        PROCESS_ROLE: "worker",
        STEDI_TEST_API_KEY: `fixture:${FIXTURE_ID.replaceAll("-", "")}`,
      };
      const concurrentDeps = buildApplicationM23WorkerDeps({
        env: concurrentWorkerEnv,
        attempts: createDrizzleAttemptStore(app.db),
        connection,
        db: app.db as never,
        syntheticStediArtifactStore: artifactStore,
        syntheticStediResponseStore: responseStore,
        interceptedFetch: concurrent.binding.interceptedFetch,
        isolatedStediTestRuntimeBinding: concurrent.binding,
      });
      workers = registerM23ClaimSubmissionWorkers(concurrentDeps, concurrentWorkerEnv);
      const concurrentJob = await submitQueue.getJob(concurrent.job.id!);
      expect(concurrentJob).not.toBeNull();
      const firstCompletion = concurrentJob!.waitUntilFinished(queueEvents, 30_000);
      let barrierTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          entered,
          new Promise<never>((_, reject) => {
            barrierTimeout = setTimeout(
              () => reject(new Error("synthetic transport barrier timed out")),
              30_000,
            );
          }),
        ]);
      } finally {
        if (barrierTimeout) clearTimeout(barrierTimeout);
      }
      const concurrentBeforeDuplicate = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [row] = await tx
            .select({ dispatchState: schema.claimSubmission.dispatchState })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, concurrent.authorization.submissionId))
            .limit(1);
          return row;
        },
      );
      expect(concurrentBeforeDuplicate?.dispatchState).toBe("sending");
      const concurrentStart = interceptedCalls.filter((call) => call.method === "POST").length;
      expect(concurrentStart).toBe(concurrentPostBaseline + 1);
      const parallelDelivery = await submitQueue.add(concurrent.job.name, concurrent.job.data, {
        jobId: `${concurrent.job.id}-parallel-delivery`,
      });
      workers = [
        ...workers,
        ...registerM23ClaimSubmissionWorkers(concurrentDeps, concurrentWorkerEnv),
      ];
      try {
        await parallelDelivery.waitUntilFinished(queueEvents, 30_000);
      } finally {
        releaseResolve();
      }
      await firstCompletion;
      await closeWorkers();
      transportEntered = undefined;
      transportRelease = undefined;
      const concurrentFinal = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [row] = await tx
            .select({
              outcome: schema.claimSubmission.outcome,
              dispatchState: schema.claimSubmission.dispatchState,
            })
            .from(schema.claimSubmission)
            .where(eq(schema.claimSubmission.id, concurrent.authorization.submissionId))
            .limit(1);
          return row;
        },
      );
      expect(interceptedCalls.filter((call) => call.method === "POST")).toHaveLength(
        concurrentPostBaseline + 1,
      );
      expect(concurrentFinal).toMatchObject({ outcome: "submitted", dispatchState: "finished" });
      transportBehavior = "accepted";
    },
    180_000,
  );

  it("rehydrates durable staging M40/NOE evidence after normal M23 validation and READY transition without dispatch", async () => {
    expect(s3prLive).toBe(true);
    expect(expectedDatabaseName).toMatch(/^cw_stedi_test_[a-z0-9][a-z0-9-]{2,39}$/);

    const addressReader = buildPatientAddressReader(app.db);
    const m6Range = {
      forRange: (
        organizationId: string,
        targetPatientId: string,
        dates: { from: string; to: string },
      ) => claimAssemblyRangeContextForOrg(app.db, organizationId, targetPatientId, dates),
    };
    const stagingPlaceOfService = {
      residence: {
        residencesBetween: (org: string, patient: string, from: string, to: string) =>
          addressReader.residencesBetween(org, patient, from, to),
      },
      facilityKinds: { kindsFor: async () => new Map() },
    };
    const providerCcn: ProviderCcnPort = {
      async ccnForProviderEntity(tx, organizationId, providerEntityId) {
        const rows = await (tx as typeof app.db)
          .select({ ccn: schema.providerEntities.ccn })
          .from(schema.providerEntities)
          .where(
            and(
              eq(schema.providerEntities.organizationId, organizationId),
              eq(schema.providerEntities.id, providerEntityId),
            ),
          )
          .limit(1);
        if (!rows[0]) throw new Error("synthetic provider CCN unavailable");
        return rows[0].ccn;
      },
    };
    const catalog = buildBootOutboxCatalog([M23_OUTBOX_EVENTS]);
    const publisher = buildTxOutboxPublisher(catalog);
    const outbox = {
      publish: (tx: never, input: never) =>
        publisher.publish(tx, { ...(input as object), callerModule: "m23" } as never),
    };
    const seams = buildM23BootAssemblySeams(app.db, {
      outbox: outbox as never,
      providerCcn,
      m6ClaimRange: m6Range,
      physicianLicenseJurisdiction: {
        forServicePeriod: (organizationId, targetPatientId, dates) =>
          addressReader.serviceJurisdictionsBetween!(
            organizationId,
            targetPatientId,
            dates.from,
            dates.to,
          ),
      },
      m7ClaimDiagnoses: {
        forRange: (organizationId, targetPatientId, dates) =>
          claimDiagnosesForOrg(app.db, organizationId, targetPatientId, dates),
      },
      m8BillableEncounters: {
        inRange: (org, provider, patient, dates) =>
          billableEncountersInRangeForOrg(app.db, org, provider, patient, dates),
      },
      m8SignedEncounters: {
        inRange: (org, patient, dates) =>
          signedEncounterSnapshotsInRangeForOrg(app.db, org, patient, dates),
      },
      m8EncounterVisitIds: {
        forEncounters: (org, ids) => encounterVisitIdsForOrg(app.db, org, ids),
      },
      m18Compliance: { forVisits: (org, ids) => complianceStatesForVisitsForOrg(app.db, org, ids) },
      placeOfService: stagingPlaceOfService,
    });
    const assembly = buildClaimAssemblyService(app.db as never, seams as never);
    const write = buildDrizzleM23WriteService(app.db as never, {
      outbox: outbox as never,
      jobs: { enqueue: async (_queue, dedupeKey) => ({ jobId: `s3pr-validation:${dedupeKey}` }) },
      providerCcn,
    });
    const assemblyInput = {
      providerEntityId: providerId,
      patientId,
      serviceFrom: SERVICE_FROM,
      serviceTo: SERVICE_TO,
      tob: "811",
    } as const;
    if (s3prLive) {
      if (!reservationService || !reservationActor || !reservationId) {
        throw new Error("staging reservation is unavailable before claim assembly");
      }
      // A same-member, same-admission claim created by an unrelated normal workflow must not
      // satisfy the reservation's correlation-based binding.
      const unrelatedClaim = await assembly.assemble(
        { organizationId: orgId, userId, membershipId, actorKind: "user" },
        assemblyInput,
      );
      await expect(
        reservationService.bindGeneratedClaim({ actor: reservationActor, reservationId }),
      ).rejects.toMatchObject({ reason: "domain_identity_unavailable" });
      await write.deleteDraftClaim(actor(), unrelatedClaim.claimId);
    }
    await assembly.assemble(
      {
        organizationId: orgId,
        userId,
        membershipId,
        actorKind: "user",
        ...(reservationId ? { stagingPreparationReservationId: reservationId } : {}),
      },
      assemblyInput,
    );
    if (!reservationService || !reservationActor || !reservationId) {
      throw new Error("staging reservation is unavailable after claim assembly");
    }
    // Ignore the generated claim ID returned by M23, then recover it solely through the durable
    // reservation correlation, modeling a lost response between assembly and orchestration.
    const [firstClaimBinding, replayClaimBinding] = await Promise.all([
      reservationService.bindGeneratedClaim({ actor: reservationActor, reservationId }),
      reservationService.bindGeneratedClaim({ actor: reservationActor, reservationId }),
    ]);
    const assembled = { claimId: firstClaimBinding.claimId };
    expect(replayClaimBinding.claimId).toBe(assembled.claimId);
    const { validationRunId } = await write.validateClaim(actor(), assembled.claimId);
    const validatingClaim = await withOrgContext(
      app.db,
      { organizationId: orgId, userId },
      async (tx) => {
        const [claim] = await tx
          .select()
          .from(schema.claim)
          .where(
            and(eq(schema.claim.id, assembled.claimId), eq(schema.claim.organizationId, orgId)),
          )
          .limit(1);
        return claim;
      },
    );
    expect(validatingClaim).toMatchObject({ state: "VALIDATING", id: assembled.claimId });

    const deploymentId = expectedDatabaseName.slice("cw_stedi_test_".length);
    if (!routeCipher) {
      throw new Error("staging identity reservation was not initialized before domain creation");
    }
    const claimForRoute = await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
      tx
        .select({
          id: schema.claim.id,
          patientId: schema.claim.patientId,
          patientPayerId: schema.claim.patientPayerId,
          serviceFrom: schema.claim.serviceFrom,
          serviceTo: schema.claim.serviceTo,
        })
        .from(schema.claim)
        .where(eq(schema.claim.id, assembled.claimId))
        .limit(1)
        .then((rows) => rows[0]),
    );
    const [routeProfile] = await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
      tx
        .select({
          id: schema.billingEdiProfile.id,
          version: schema.billingEdiProfile.version,
          submitterName: schema.billingEdiProfile.submitterName,
          submitterId: schema.billingEdiProfile.submitterId,
          submitterContactName: schema.billingEdiProfile.submitterContactName,
          submitterContactPhone: schema.billingEdiProfile.submitterContactPhone,
          receiverName: schema.billingEdiProfile.receiverName,
          receiverId: schema.billingEdiProfile.receiverId,
          receiverApplicationCode: schema.billingEdiProfile.receiverApplicationCode,
        })
        .from(schema.billingEdiProfile)
        .where(
          and(
            eq(schema.billingEdiProfile.organizationId, orgId),
            eq(schema.billingEdiProfile.providerEntityId, providerId),
            eq(schema.billingEdiProfile.routeKey, "stedi"),
          ),
        )
        .limit(1),
    );
    expect(claimForRoute).toBeDefined();
    expect(routeProfile).toBeDefined();
    const operatorOrgId = randomUUID();
    const operatorMembershipId = randomUUID();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,'Synthetic operator org','Synthetic operator org')",
      [operatorOrgId, `s3pr-operator-${operatorOrgId.slice(0, 8)}`],
    );
    await admin.query(
      "INSERT INTO membership (id,user_id,organization_id,status) VALUES ($1,$2,$3,'active')",
      [operatorMembershipId, userId, operatorOrgId],
    );
    let platformOpsRole = await admin.query<{ id: string }>(
      "SELECT id FROM role WHERE organization_id IS NULL AND key='platform_ops' AND enabled=true LIMIT 1",
    );
    if (!platformOpsRole.rows[0]) {
      platformOpsRole = await admin.query<{ id: string }>(
        `INSERT INTO role (organization_id,key,name,category,scope_level,enabled)
         VALUES (NULL,'platform_ops','platform_ops','platform_staff'::role_category,'organization',true)
         RETURNING id`,
      );
    }
    await admin.query(
      `INSERT INTO membership_role (organization_id,membership_id,role_id)
       VALUES ($1,$2,$3)`,
      [operatorOrgId, operatorMembershipId, platformOpsRole.rows[0]!.id],
    );

    const runtimeEnv = stagingRuntimeEnv;
    if (!runtimeEnv) throw new Error("server-pinned staging runtime environment is unavailable");
    const runtimeFrom = (overrides: Readonly<Record<string, string>> = {}) => {
      const configured = stediTestStagingRuntimeFromEnv({ ...runtimeEnv, ...overrides });
      if (!configured) return configured;
      return bindStediTestStagingTarget(configured, {
        claimId: assembled.claimId,
        patientId,
        admissionId,
        routeFingerprint: configured.identity!.routeFingerprint,
      });
    };
    let runtime = runtimeFrom();
    expect(runtime).toMatchObject({
      status: "disabled",
      reasonCode: "egress_not_approved",
      dispatchEnabled: false,
      target: { claimId: assembled.claimId, deploymentId },
    });
    if (!runtime?.target) throw new Error("synthetic staging runtime did not compose");

    // The test authority login is task-owned and non-BYPASSRLS. It inherits only the reviewed platform
    // carrier grants; route inserts/updates remain inside the migration's SECURITY DEFINER functions.
    const routePlatformLogin = `s3c1_route_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const routePlatformPassword = randomBytes(24).toString("base64url");
    await admin.query(
      `CREATE ROLE ${routePlatformLogin} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${routePlatformPassword}'`,
    );
    await admin.query(`GRANT chartwarden_platform TO ${routePlatformLogin}`);
    const routePlatformUrl = new URL(adminUrl!);
    routePlatformUrl.username = routePlatformLogin;
    routePlatformUrl.password = routePlatformPassword;
    routeAdminPlatformDb = createDbClient({ connectionString: routePlatformUrl.toString() });
    const routePlatformIdentity = await routeAdminPlatformDb.pool.query<{
      current_user: string;
      rolbypassrls: boolean;
      can_approve: boolean;
      can_transition: boolean;
    }>(
      `SELECT current_user, role.rolbypassrls,
              has_function_privilege(current_user,
                'm23_approve_stedi_test_payer_route(uuid,uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,text,text,text,integer,date,date,text,uuid,uuid,uuid,timestamptz,text)',
                'EXECUTE') AS can_approve,
              has_function_privilege(current_user,
                'm23_transition_stedi_test_payer_route(uuid,uuid,integer,text,text,text,uuid,uuid,uuid,timestamptz,text)',
                'EXECUTE') AS can_transition
         FROM pg_roles role WHERE role.rolname=current_user`,
    );
    expect(routePlatformIdentity.rows[0]).toMatchObject({
      current_user: routePlatformLogin,
      rolbypassrls: false,
      can_approve: true,
      can_transition: true,
    });
    const routeOperator = {
      userId,
      membershipId: operatorMembershipId,
      organizationId: operatorOrgId,
      roles: ["platform_ops"],
      stepUpRecent: true,
      request: { correlationId: `s3c1-route-${FIXTURE_ID}` },
    } as const;
    registerPlatformJob(M34_PLATFORM_JOB_ID);
    const routeCoverageReader = buildPatientCoverageReader(app.db);
    const routeAdministrationCoveragePayerFacts = async (coverageInput: {
      readonly organizationId: string;
      readonly patientId: string;
      readonly patientPayerId: string;
    }) => {
      const coverages = await routeCoverageReader.coveragesForPatient({
        organizationId: coverageInput.organizationId,
        patientId: coverageInput.patientId,
      });
      const coverage = coverages.find((candidate) => candidate.id === coverageInput.patientPayerId);
      return coverage
        ? {
            payerId: coverage.payerId,
            coverageKind: coverage.coverageKind,
            effectiveFrom: coverage.effectiveFrom,
            effectiveTo: coverage.effectiveTo,
          }
        : null;
    };
    const routeAdministration = buildDrizzleStediTestPayerRouteAdministration({
      db: app.db,
      platformDb: routeAdminPlatformDb.db,
      platformAuditBypass: m34PlatformBypassAuditor,
      platformJobId: M34_PLATFORM_JOB_ID,
      runtime,
      cipher: routeCipher,
      coveragePayerFacts: routeAdministrationCoveragePayerFacts,
      activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
    });
    const unprovisionedRouteResolver = buildDrizzleStediTestPayerRouteResolver({
      db: app.db,
      runtime,
      cipher: routeCipher,
      coveragePayerFacts: routeAdministrationCoveragePayerFacts,
      activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
      clock: () => TEST_CLOCK,
    });
    await expect(
      unprovisionedRouteResolver.resolve({ target: runtime.target! }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_NOT_CONFIGURED" });
    await expect(
      routeAdministration.approve(
        { ...routeOperator, stepUpRecent: false },
        { externalPayerId: "SYNSTEDI", approvalReference: "S3C1-1" },
      ),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_STEP_UP_REQUIRED" });
    await expect(
      routeAdministration.preflight({ ...routeOperator, userId: randomUUID() }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_OPERATOR_MISMATCH" });
    await expect(routeAdministration.preflight(routeOperator)).resolves.toMatchObject({
      route: null,
      routeBinding: "unprovisioned",
      dispatchEnabled: false,
    });
    const clearinghouseConfigSnapshot = await admin.query<{ record: Record<string, unknown> }>(
      "SELECT row_to_json(config) AS record FROM tenant_clearinghouse_config config WHERE id=$1",
      [clearinghouseConfigId],
    );
    const savedClearinghouseConfig = clearinghouseConfigSnapshot.rows[0]?.record;
    if (!savedClearinghouseConfig) throw new Error("synthetic Test account configuration missing");
    await admin.query("DELETE FROM tenant_clearinghouse_config WHERE id=$1", [
      clearinghouseConfigId,
    ]);
    await expect(
      unprovisionedRouteResolver.resolve({ target: runtime.target! }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ACCOUNT_UNAVAILABLE" });
    await expect(routeAdministration.preflight(routeOperator)).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_ADMIN_SOURCE_UNAVAILABLE",
    });
    await admin.query(
      "INSERT INTO tenant_clearinghouse_config SELECT * FROM json_populate_record(NULL::tenant_clearinghouse_config, $1::json)",
      [JSON.stringify(savedClearinghouseConfig)],
    );
    await expect(
      routeAdministration.approve(
        { ...routeOperator, membershipId: randomUUID() },
        { externalPayerId: "SYNSTEDI", approvalReference: "S3C1-1" },
      ),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_OPERATOR_MISMATCH" });
    await admin.query("UPDATE membership SET status='suspended' WHERE id=$1", [
      operatorMembershipId,
    ]);
    await expect(
      routeAdministration.approve(routeOperator, {
        externalPayerId: "SYNSTEDI",
        approvalReference: "S3C1-1",
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_OPERATOR_MISMATCH" });
    await admin.query("UPDATE membership SET status='active' WHERE id=$1", [operatorMembershipId]);
    await admin.query(
      "UPDATE membership_role SET expires_at=now()-interval '1 day' WHERE membership_id=$1",
      [operatorMembershipId],
    );
    await expect(
      routeAdministration.approve(routeOperator, {
        externalPayerId: "SYNSTEDI",
        approvalReference: "S3C1-1",
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_OPERATOR_MISMATCH" });
    await admin.query("UPDATE membership_role SET expires_at=NULL WHERE membership_id=$1", [
      operatorMembershipId,
    ]);
    const approvedRoute = await routeAdministration.approve(routeOperator, {
      externalPayerId: "SYNSTEDI",
      approvalReference: "S3C1-1",
    });
    expect(approvedRoute).toMatchObject({
      route: { status: "approved", version: 1, approvalSource: "operator_reviewed_test_route" },
      routeBinding: "requires_server_config_update",
      dispatchEnabled: false,
      vendorConfirmation: "not_claimed",
    });
    const routeRecordId = approvedRoute.route!.id;
    const repeatedApproval = await routeAdministration.approve(routeOperator, {
      externalPayerId: "SYNSTEDI",
      approvalReference: "S3C1-1",
    });
    expect(repeatedApproval.route?.id).toBe(routeRecordId);
    const concurrentApprovals = await Promise.all([
      routeAdministration.approve(routeOperator, {
        externalPayerId: "SYNSTEDI",
        approvalReference: "S3C1-1",
      }),
      routeAdministration.approve(routeOperator, {
        externalPayerId: "SYNSTEDI",
        approvalReference: "S3C1-1",
      }),
    ]);
    expect(concurrentApprovals.map((result) => result.route?.id)).toEqual([
      routeRecordId,
      routeRecordId,
    ]);
    await expect(
      routeAdministration.approve(routeOperator, {
        externalPayerId: "OTHERTEST",
        approvalReference: "S3C1-1",
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT" });
    const wrongRoleAdministration = buildDrizzleStediTestPayerRouteAdministration({
      db: app.db,
      platformDb: app.db,
      platformAuditBypass: m34PlatformBypassAuditor,
      platformJobId: M34_PLATFORM_JOB_ID,
      runtime,
      cipher: routeCipher,
      coveragePayerFacts: routeAdministrationCoveragePayerFacts,
      activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
      clock: () => TEST_CLOCK,
    });
    await expect(
      wrongRoleAdministration.approve(routeOperator, {
        externalPayerId: "SYNSTEDI",
        approvalReference: "S3C1-1",
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_DATABASE_MISMATCH" });
    wrongRouteDatabaseName = `cw_s3c1_wrong_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`CREATE DATABASE "${wrongRouteDatabaseName}"`);
    const wrongRoutePlatformUrl = new URL(adminUrl!);
    wrongRoutePlatformUrl.pathname = `/${wrongRouteDatabaseName}`;
    wrongRoutePlatformDb = createDbClient({ connectionString: wrongRoutePlatformUrl.toString() });
    const wrongDatabaseAdministration = buildDrizzleStediTestPayerRouteAdministration({
      db: app.db,
      platformDb: wrongRoutePlatformDb.db,
      platformAuditBypass: m34PlatformBypassAuditor,
      platformJobId: M34_PLATFORM_JOB_ID,
      runtime,
      cipher: routeCipher,
      coveragePayerFacts: routeAdministrationCoveragePayerFacts,
      activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
      clock: () => TEST_CLOCK,
    });
    await expect(
      wrongDatabaseAdministration.approve(routeOperator, {
        externalPayerId: "SYNSTEDI",
        approvalReference: "S3C1-1",
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_DATABASE_MISMATCH" });
    const routeFingerprintFacts = await withOrgContext(
      app.db,
      { organizationId: orgId, userId },
      async (tx) => {
        const [route] = await tx
          .select()
          .from(schema.m23StediTestPayerRoute)
          .where(eq(schema.m23StediTestPayerRoute.id, routeRecordId))
          .limit(1);
        const [config] = await tx
          .select()
          .from(schema.tenantClearinghouseConfig)
          .where(eq(schema.tenantClearinghouseConfig.id, clearinghouseConfigId))
          .limit(1);
        const [payer] = await tx
          .select({ updatedAt: schema.payers.updatedAt })
          .from(schema.payers)
          .where(eq(schema.payers.id, canonicalPayerId))
          .limit(1);
        const [profile] = await tx
          .select({
            id: schema.billingEdiProfile.id,
            version: schema.billingEdiProfile.version,
            submitterName: schema.billingEdiProfile.submitterName,
            submitterId: schema.billingEdiProfile.submitterId,
            submitterContactName: schema.billingEdiProfile.submitterContactName,
            submitterContactPhone: schema.billingEdiProfile.submitterContactPhone,
            receiverName: schema.billingEdiProfile.receiverName,
            receiverId: schema.billingEdiProfile.receiverId,
            receiverApplicationCode: schema.billingEdiProfile.receiverApplicationCode,
          })
          .from(schema.billingEdiProfile)
          .where(eq(schema.billingEdiProfile.id, routeProfile!.id))
          .limit(1);
        if (!route || !config || !payer || !profile || !claimForRoute) {
          throw new Error("synthetic route facts unavailable");
        }
        return { route, config, payer, profile };
      },
    );
    const routeFingerprint = stediTestPayerRouteFingerprint({
      route: routeFingerprintFacts.route,
      claim: claimForRoute!,
      payerUpdatedAt: routeFingerprintFacts.payer.updatedAt,
      ediProfile: routeFingerprintFacts.profile,
      config: routeFingerprintFacts.config,
    });
    runtime = runtimeFrom({
      STEDI_TEST_STAGING_ROUTE_FINGERPRINT: routeFingerprint,
    });
    expect(runtime).toMatchObject({
      status: "disabled",
      reasonCode: "egress_not_approved",
      dispatchEnabled: false,
      target: { claimId: assembled.claimId, deploymentId },
    });
    if (!runtime?.target) throw new Error("synthetic staging runtime did not compose");

    // A reservation-specific claim correlation is written by M23 in the same transaction as the
    // generated claim. Ignore the assembly response and recover through the reservation service.
    const finalRuntime = stediTestStagingRuntimeFromEnv({
      ...runtimeEnv,
      STEDI_TEST_STAGING_ROUTE_FINGERPRINT: routeFingerprint,
    });
    if (
      !finalRuntime?.identity ||
      !reservationBootstrapDb ||
      !reservationSessionContextResolver ||
      !reservationActor
    ) {
      throw new Error("staging reservation rehydration dependencies are unavailable");
    }
    reservationService = buildStagingPreparationReservationService({
      runtime: finalRuntime,
      applicationDb: app.db,
      bootstrapDb: reservationBootstrapDb.db,
      sessionContextResolver: reservationSessionContextResolver,
      clock: () => TEST_CLOCK,
    });
    await reservationService.complete({
      actor: reservationActor,
      reservationId,
    });
    // The completion response is discarded; fresh composition below must recover the durable target.
    const completedReservation = await admin.query<{
      state: string;
      patient_id: string;
      admission_id: string;
      claim_id: string;
      route_fingerprint: string;
    }>(
      `SELECT state, patient_id, admission_id, claim_id, route_fingerprint
         FROM m23_staging_preparation_reservation WHERE id=$1`,
      [reservationId],
    );
    expect(completedReservation.rows[0]).toEqual({
      state: "completed",
      patient_id: patientId,
      admission_id: admissionId,
      claim_id: assembled.claimId,
      route_fingerprint: routeFingerprint,
    });
    const boundCorrelation = await admin.query<{
      staging_preparation_reservation_id: string | null;
      state: string;
      patient_id: string;
      admission_id: string;
      claim_id: string;
    }>(
      `SELECT claim.staging_preparation_reservation_id, claim.state, reservation.patient_id,
              reservation.admission_id, reservation.claim_id
         FROM claim JOIN m23_staging_preparation_reservation reservation
           ON reservation.id=claim.staging_preparation_reservation_id
        WHERE claim.id=$1 AND reservation.id=$2`,
      [assembled.claimId, reservationId],
    );
    expect(boundCorrelation.rows[0]).toEqual({
      staging_preparation_reservation_id: reservationId,
      state: "VALIDATING",
      patient_id: patientId,
      admission_id: admissionId,
      claim_id: assembled.claimId,
    });
    const freshApplicationDb = createDbClient({ connectionString: appUrl! });
    try {
      const freshReservationService = buildStagingPreparationReservationService({
        runtime: finalRuntime,
        applicationDb: freshApplicationDb.db,
        bootstrapDb: reservationBootstrapDb.db,
        sessionContextResolver: reservationSessionContextResolver,
        clock: () => TEST_CLOCK,
      });
      await expect(freshReservationService.readBoundTarget()).resolves.toMatchObject({
        deploymentId,
        organizationId: orgId,
        providerEntityId: providerId,
        patientId,
        admissionId,
        claimId: assembled.claimId,
        routeFingerprint,
      });
      const rehydrated = await freshReservationService.readBoundTarget();
      expect(rehydrated).not.toBeNull();
      expect(finalRuntime.dispatchEnabled).toBe(false);
      const crossTenantRows = await withOrgContext(
        freshApplicationDb.db,
        { organizationId: randomUUID(), userId: randomUUID() },
        (tx) =>
          tx
            .select({ id: schema.m23StagingPreparationReservation.id })
            .from(schema.m23StagingPreparationReservation)
            .where(eq(schema.m23StagingPreparationReservation.id, reservationId)),
      );
      expect(crossTenantRows).toEqual([]);
      await expect(
        freshApplicationDb.pool.query("SET ROLE m23_staging_synthetic_bootstrap"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        freshApplicationDb.pool.query(
          "INSERT INTO m23_staging_preparation_reservation (id) VALUES ($1)",
          [randomUUID()],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      const unauthorizedOperatorId = randomUUID();
      await admin.query('INSERT INTO "user" (id,email,name) VALUES ($1,$2,$3)', [
        unauthorizedOperatorId,
        `s3c2ar-unapproved-${unauthorizedOperatorId}@stedi-test.example.test`,
        "Unapproved Testoperator",
      ]);
      await expect(
        freshReservationService.complete({
          actor: { ...reservationActor, userId: unauthorizedOperatorId },
          reservationId,
        }),
      ).rejects.toMatchObject({ reason: "staging_operator_mismatch" });
      await expect(
        freshReservationService.complete({ actor: reservationActor, reservationId }),
      ).rejects.toMatchObject({ reason: "reservation_terminal" });
    } finally {
      await freshApplicationDb.close();
    }
    const buildRouteResolver = (
      db: typeof app.db,
      resolverRuntime: typeof runtime | null = runtime,
      coverageOverride?: () => Promise<{
        payerId: string;
        coverageKind: string;
        effectiveFrom: string;
        effectiveTo: string | null;
      } | null>,
    ) => {
      const coverageReader = buildPatientCoverageReader(db);
      return buildDrizzleStediTestPayerRouteResolver({
        db,
        runtime: resolverRuntime,
        cipher: routeCipher,
        coveragePayerFacts: async (coverageInput) => {
          if (coverageOverride) return coverageOverride();
          const coverages = await coverageReader.coveragesForPatient({
            organizationId: coverageInput.organizationId,
            patientId: coverageInput.patientId,
          });
          const coverage = coverages.find(
            (candidate) => candidate.id === coverageInput.patientPayerId,
          );
          return coverage
            ? {
                payerId: coverage.payerId,
                coverageKind: coverage.coverageKind,
                effectiveFrom: coverage.effectiveFrom,
                effectiveTo: coverage.effectiveTo,
              }
            : null;
        },
        activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
        clock: () => TEST_CLOCK,
      });
    };
    const routeResolver = buildRouteResolver(app.db);
    await expect(
      buildRouteResolver(app.db, null).resolve({ target: runtime.target! }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_STAGING_UNAVAILABLE" });
    await expect(routeResolver.resolve({ target: runtime.target! })).resolves.toMatchObject({
      vendor: "stedi",
      mode: "test",
      accountReference,
      credentialReference: STEDI_TEST_CREDENTIAL_REFERENCE,
      credentialFingerprint,
      routeFingerprint,
      payerId: "SYNSTEDI",
      canonicalPayerId,
      submitterId: "SYNTEST",
      receiverId: "STEDITEST",
      receiverApplicationCode: "STEDITEST",
      routeRecordId,
      clearinghouseConfigId,
    });
    if (!routeProfile) throw new Error("synthetic institutional EDI profile missing");
    await admin.query(
      "UPDATE billing_edi_profile SET provider_entity_id=$2,version=version+1 WHERE id=$1",
      [routeProfile.id, randomUUID()],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_EDI_PROFILE_UNAVAILABLE",
    });
    await admin.query(
      "UPDATE billing_edi_profile SET provider_entity_id=$2,version=$3 WHERE id=$1",
      [routeProfile.id, providerId, routeProfile.version],
    );
    await admin.query(
      "UPDATE billing_edi_profile SET organization_id=$2,version=version+1 WHERE id=$1",
      [routeProfile.id, operatorOrgId],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_EDI_PROFILE_UNAVAILABLE",
    });
    await admin.query("UPDATE billing_edi_profile SET organization_id=$2,version=$3 WHERE id=$1", [
      routeProfile.id,
      orgId,
      routeProfile.version,
    ]);
    const wrongAccountRuntime = runtimeFrom({
      STEDI_TEST_STAGING_ACCOUNT_REFERENCE: `stedi:credential-sha256:${"a".repeat(64)}`,
      STEDI_TEST_STAGING_ROUTE_FINGERPRINT: routeFingerprint,
    });
    if (!wrongAccountRuntime?.target) throw new Error("wrong-account fixture did not compose");
    await expect(
      buildRouteResolver(app.db, wrongAccountRuntime).resolve({
        target: wrongAccountRuntime.target,
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_CREDENTIAL_UNAVAILABLE" });
    expect(() =>
      runtimeFrom({
        STEDI_TEST_STAGING_CREDENTIAL_REFERENCE: "chartwarden-stedi-production-key",
        STEDI_TEST_STAGING_ROUTE_FINGERPRINT: routeFingerprint,
      }),
    ).toThrow("Stedi Test staging configuration is invalid; dispatch remains unavailable");
    const claimServicePeriod = await admin.query<{
      service_from: string;
      service_to: string;
    }>("SELECT service_from::text, service_to::text FROM claim WHERE id=$1", [assembled.claimId]);
    await admin.query(
      "UPDATE claim SET service_from=service_from+30, service_to=service_to+30 WHERE id=$1",
      [assembled.claimId],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_NOT_CONFIGURED",
    });
    await admin.query("UPDATE claim SET service_from=$2::date, service_to=$3::date WHERE id=$1", [
      assembled.claimId,
      claimServicePeriod.rows[0]?.service_from,
      claimServicePeriod.rows[0]?.service_to,
    ]);
    await expect(
      routeResolver.resolve({
        target: { ...runtime.target!, providerEntityId: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_TARGET_MISMATCH" });
    await expect(
      routeResolver.resolve({
        target: { ...runtime.target!, organizationId: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_TARGET_MISMATCH" });
    const wrongFingerprintRuntime = runtimeFrom({
      STEDI_TEST_STAGING_ROUTE_FINGERPRINT: "a".repeat(64),
    });
    if (!wrongFingerprintRuntime?.target) {
      throw new Error("mismatched synthetic runtime did not compose");
    }
    await expect(
      buildRouteResolver(app.db, wrongFingerprintRuntime).resolve({
        target: wrongFingerprintRuntime.target,
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_FINGERPRINT_STALE" });
    await expect(
      buildRouteResolver(app.db, runtime, async () => ({
        payerId: randomUUID(),
        coverageKind: "medicare_ffs",
        effectiveFrom: "2000-01-01",
        effectiveTo: null,
      })).resolve({ target: runtime.target! }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_PAYER_UNAVAILABLE" });
    await expect(
      buildRouteResolver(app.db, runtime, async () => null).resolve({ target: runtime.target! }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_COVERAGE_UNAVAILABLE" });
    await expect(
      buildRouteResolver(app.db, runtime, async () => ({
        payerId: canonicalPayerId,
        coverageKind: "medicare_ffs",
        effectiveFrom: "1900-01-01",
        effectiveTo: "1900-01-02",
      })).resolve({ target: runtime.target! }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_COVERAGE_UNAVAILABLE" });
    await admin.query("UPDATE tenant_clearinghouse_config SET vendor='claimmd' WHERE id=$1", [
      clearinghouseConfigId,
    ]);
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_ACCOUNT_UNAVAILABLE",
    });
    await admin.query("UPDATE tenant_clearinghouse_config SET vendor='stedi' WHERE id=$1", [
      clearinghouseConfigId,
    ]);
    await admin.query("UPDATE tenant_clearinghouse_config SET mode='production' WHERE id=$1", [
      clearinghouseConfigId,
    ]);
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_ACCOUNT_UNAVAILABLE",
    });
    await admin.query("UPDATE tenant_clearinghouse_config SET mode='test' WHERE id=$1", [
      clearinghouseConfigId,
    ]);
    await admin.query(
      `UPDATE tenant_clearinghouse_config
          SET status='draft', verification_kind=NULL, verification_evidence=NULL, verified_at=NULL,
              verified_by_membership_id=NULL, activated_at=NULL, activated_by_membership_id=NULL
        WHERE id=$1`,
      [clearinghouseConfigId],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_ACCOUNT_UNAVAILABLE",
    });
    await admin.query(
      `UPDATE tenant_clearinghouse_config
          SET status='verified', verification_kind='attested',
              verification_evidence='S3C1 synthetic-only disposable route fixture; no vendor credential or request',
              verified_at=$2, verified_by_membership_id=$3
        WHERE id=$1`,
      [clearinghouseConfigId, TEST_CLOCK, membershipId],
    );
    await expect(
      admin.query("UPDATE tenant_clearinghouse_config SET status='active' WHERE id=$1", [
        clearinghouseConfigId,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    const rotatedCredential = `synthetic-only-stedi-test-rotated-${randomUUID().replaceAll("-", "")}`;
    const sealedRotatedCredential = await routeCipher.encrypt(orgId, rotatedCredential, {
      vendor: "stedi",
      mode: "test",
      rowId: clearinghouseConfigId,
    });
    await admin.query(
      `UPDATE tenant_clearinghouse_config
          SET secret_cipher=$2, credential_fingerprint=$3, credential_fingerprint_key_id=$4
        WHERE id=$1`,
      [
        clearinghouseConfigId,
        sealedRotatedCredential.cipher,
        routeCipher.fingerprint("stedi", rotatedCredential),
        routeCipher.fingerprintKeyId,
      ],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_CREDENTIAL_UNAVAILABLE",
    });
    if (!sealedRouteCredential) {
      throw new Error("synthetic Stedi Test credential fixture is unavailable");
    }
    await admin.query(
      `UPDATE tenant_clearinghouse_config
          SET secret_cipher=$2, credential_fingerprint=$3, credential_fingerprint_key_id=$4
        WHERE id=$1`,
      [
        clearinghouseConfigId,
        sealedRouteCredential.cipher,
        credentialFingerprint,
        credentialFingerprintKeyId,
      ],
    );
    await admin.query(
      "UPDATE tenant_clearinghouse_config SET credential_fingerprint=$2 WHERE id=$1",
      [clearinghouseConfigId, "f".repeat(64)],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_CREDENTIAL_UNAVAILABLE",
    });
    await admin.query(
      "UPDATE tenant_clearinghouse_config SET credential_fingerprint=$2 WHERE id=$1",
      [clearinghouseConfigId, credentialFingerprint],
    );
    await admin.query("UPDATE tenant_clearinghouse_config SET version=version+1 WHERE id=$1", [
      clearinghouseConfigId,
    ]);
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_ACCOUNT_MISMATCH",
    });
    await admin.query("UPDATE tenant_clearinghouse_config SET version=1 WHERE id=$1", [
      clearinghouseConfigId,
    ]);
    const stagingRouteContext = await buildClearinghouseContextPort({
      db: app.db,
      env: {},
      binding: { vendor: "stedi" },
      providerNpi: async () => "1999999999",
      usageFor: async () => "test",
      stediTestStaging: runtime,
      stediTestPayerRouteResolver: routeResolver,
    }).contextFor(orgId, providerId, {
      claimId: assembled.claimId,
      effectiveDate: SERVICE_FROM,
    });
    expect(stagingRouteContext).toMatchObject({
      payerId: "SYNSTEDI",
      canonicalPayerId,
      usage: "test",
      stediTestAccountReference: accountReference,
      stediTestRouteFingerprint: routeFingerprint,
    });
    await expect(
      buildClearinghouseContextPort({
        db: app.db,
        env: {},
        binding: { vendor: "stedi" },
        providerNpi: async () => "1999999999",
        usageFor: async () => "test",
        stediTestStaging: runtime,
      }).contextFor(orgId, providerId, {
        claimId: assembled.claimId,
        effectiveDate: SERVICE_FROM,
      }),
    ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_STAGING_UNAVAILABLE" });
    const routeInsertPrivilege = await app.pool.query<{ allowed: boolean }>(
      "SELECT has_table_privilege(current_user, 'm23_stedi_test_payer_route', 'INSERT') AS allowed",
    );
    expect(routeInsertPrivilege.rows[0]?.allowed).toBe(false);
    const routeAuthorityPrivilege = await app.pool.query<{
      can_approve: boolean;
      can_transition: boolean;
      is_platform_member: boolean;
      bypass_rls: boolean;
    }>(
      `SELECT has_function_privilege(current_user,
                'm23_approve_stedi_test_payer_route(uuid,uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,text,text,text,integer,date,date,text,uuid,uuid,uuid,timestamptz,text)',
                'EXECUTE') AS can_approve,
              has_function_privilege(current_user,
                'm23_transition_stedi_test_payer_route(uuid,uuid,integer,text,text,text,uuid,uuid,uuid,timestamptz,text)',
                'EXECUTE') AS can_transition,
              pg_has_role(current_user,'chartwarden_platform','member') AS is_platform_member,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS bypass_rls`,
    );
    expect(routeAuthorityPrivilege.rows[0]).toEqual({
      can_approve: false,
      can_transition: false,
      is_platform_member: false,
      bypass_rls: false,
    });
    await expect(
      app.pool.query("INSERT INTO m23_stedi_test_payer_route DEFAULT VALUES"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withOrgContext(app.db, { organizationId: randomUUID(), userId }, (tx) =>
        tx
          .select({ id: schema.m23StediTestPayerRoute.id })
          .from(schema.m23StediTestPayerRoute)
          .where(eq(schema.m23StediTestPayerRoute.id, routeRecordId)),
      ),
    ).resolves.toEqual([]);
    await expect(
      app.pool.query("UPDATE m23_stedi_test_payer_route SET status='revoked' WHERE id=$1", [
        routeRecordId,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await admin.query(
      "UPDATE billing_edi_profile SET submitter_id='CWTESTBAD',version=version+1 WHERE id=$1",
      [routeProfile!.id],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_EDI_PROFILE_MISMATCH",
    });
    await admin.query("UPDATE billing_edi_profile SET submitter_id=$2,version=$3 WHERE id=$1", [
      routeProfile!.id,
      routeProfile!.submitterId,
      routeProfile!.version,
    ]);
    await admin.query(
      "UPDATE billing_edi_profile SET receiver_application_code='CWTESTBAD',version=version+1 WHERE id=$1",
      [routeProfile!.id],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_EDI_PROFILE_MISMATCH",
    });
    await admin.query(
      "UPDATE billing_edi_profile SET receiver_application_code=$2,version=$3 WHERE id=$1",
      [routeProfile!.id, routeProfile!.receiverApplicationCode, routeProfile!.version],
    );
    await admin.query("UPDATE billing_edi_profile SET route_key='stedi_drift' WHERE id=$1", [
      routeProfile!.id,
    ]);
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_EDI_PROFILE_UNAVAILABLE",
    });
    await admin.query("UPDATE billing_edi_profile SET route_key='stedi' WHERE id=$1", [
      routeProfile!.id,
    ]);
    await admin.query(
      `UPDATE billing_edi_profile SET receiver_id='STEDITEST2',version=version+1 WHERE id=$1`,
      [routeProfile!.id],
    );
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_EDI_PROFILE_MISMATCH",
    });
    await admin.query(`UPDATE billing_edi_profile SET receiver_id=$2,version=$3 WHERE id=$1`, [
      routeProfile!.id,
      routeProfile!.receiverId,
      routeProfile!.version,
    ]);
    const payerBeforeDrift = await admin.query<{ payer_id: string; updated_at: Date }>(
      "SELECT payer_id, updated_at FROM payer WHERE id=$1",
      [canonicalPayerId],
    );
    const originalCanonicalPayerId = payerBeforeDrift.rows[0]?.payer_id;
    const payerUpdatedAt = payerBeforeDrift.rows[0]?.updated_at;
    if (!payerUpdatedAt || !originalCanonicalPayerId)
      throw new Error("synthetic canonical payer unavailable");
    await admin.query("UPDATE payer SET payer_id='SYNSTEDI-DRIFT' WHERE id=$1", [canonicalPayerId]);
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_ACCOUNT_MISMATCH",
    });
    await admin.query("UPDATE payer SET payer_id=$2 WHERE id=$1", [
      canonicalPayerId,
      originalCanonicalPayerId,
    ]);
    await admin.query("UPDATE payer SET updated_at=updated_at+interval '1 second' WHERE id=$1", [
      canonicalPayerId,
    ]);
    await expect(routeResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
      code: "STEDI_TEST_ROUTE_FINGERPRINT_STALE",
    });
    await admin.query("UPDATE payer SET updated_at=$2 WHERE id=$1", [
      canonicalPayerId,
      payerUpdatedAt,
    ]);
    const stagingComposition = await buildStagingSyntheticEvidenceComposition({
      db: app.db,
      runtime,
      bootstrapRouteResolver: routeResolver,
    });
    expect(stagingComposition).not.toBeNull();

    const loginSuffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const m23Login = `s3pr_m23_${loginSuffix}`;
    const m40Login = `s3pr_m40_${loginSuffix}`;
    const m23Password = randomBytes(32).toString("base64url");
    const m40Password = randomBytes(32).toString("base64url");
    const m23RoleUrl = new URL(adminUrl!);
    const m40RoleUrl = new URL(adminUrl!);
    m23RoleUrl.username = m23Login;
    m23RoleUrl.password = m23Password;
    m40RoleUrl.username = m40Login;
    m40RoleUrl.password = m40Password;
    let m23Bootstrap: ReturnType<typeof createDbClient> | undefined;
    let m40Bootstrap: ReturnType<typeof createDbClient> | undefined;
    try {
      await admin.query(
        `CREATE ROLE ${m23Login} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '${m23Password}'`,
      );
      await admin.query(
        `CREATE ROLE ${m40Login} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '${m40Password}'`,
      );
      await admin.query(
        `GRANT m23_staging_synthetic_bootstrap TO ${m23Login} WITH INHERIT FALSE, SET TRUE`,
      );
      await admin.query(
        `GRANT m40_staging_synthetic_bootstrap TO ${m40Login} WITH INHERIT FALSE, SET TRUE`,
      );
      m23Bootstrap = createDbClient({
        connectionString: m23RoleUrl.toString(),
        pool: { options: "-c role=m23_staging_synthetic_bootstrap" },
        max: 2,
      });
      m40Bootstrap = createDbClient({
        connectionString: m40RoleUrl.toString(),
        pool: { options: "-c role=m40_staging_synthetic_bootstrap" },
        max: 2,
      });
      for (const [pool, roleName] of [
        [m23Bootstrap.pool, "m23_staging_synthetic_bootstrap"],
        [m40Bootstrap.pool, "m40_staging_synthetic_bootstrap"],
      ] as const) {
        const identity = await pool.query<{
          database_name: string;
          current_user: string;
          bypass: boolean;
        }>(
          `SELECT current_database() AS database_name, current_user,
                  (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS bypass`,
        );
        expect(identity.rows[0]).toEqual({
          database_name: expectedDatabaseName,
          current_user: roleName,
          bypass: false,
        });
      }
      const appMembership = await admin.query<{ m23: boolean; m40: boolean }>(
        `SELECT pg_has_role('chartwarden_app','m23_staging_synthetic_bootstrap','member') AS m23,
                pg_has_role('chartwarden_app','m40_staging_synthetic_bootstrap','member') AS m40`,
      );
      expect(appMembership.rows[0]).toEqual({ m23: false, m40: false });
      const appSyntheticEvidenceId = randomUUID();
      let appSyntheticInsertError: unknown;
      try {
        await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
          tx.insert(schema.mdmPhysicianLicenseEvidence).values({
            id: appSyntheticEvidenceId,
            organizationId: orgId,
            canonicalPhysicianId: physicianId,
            licenseState: "OR",
            validFrom: "2025-01-01",
            validThrough: "2027-12-31",
            verificationStatus: "synthetic_test",
            evidenceSourceType: "synthetic_test_fixture",
            sourceReference: "s3pr-direct-app-attempt",
            provenance: "synthetic_test",
            recordedBy: userId,
          }),
        );
      } catch (error) {
        appSyntheticInsertError = error;
      }
      expect(appSyntheticInsertError).toBeInstanceOf(Error);
      expect((appSyntheticInsertError as Error & { cause?: Error }).cause?.message).toContain(
        "synthetic physician license evidence may only be provisioned in isolated test setup",
      );
      const rejectedAppSyntheticEvidence = await admin.query<{ present: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM mdm_physician_license_evidence WHERE id = $1) AS present",
        [appSyntheticEvidenceId],
      );
      expect(rejectedAppSyntheticEvidence.rows[0]?.present).toBe(false);

      const m40Reader = createMdmEntityProvider(createDbMdmStore(app.db), {
        physicianLicenseAssessmentContext: "isolated_test",
      });
      const prepared = {
        patientId,
        admissionId,
        claimId: assembled.claimId,
        serviceFrom: SERVICE_FROM,
        serviceTo: SERVICE_TO,
        claimVersion: validatingClaim!.version,
        physicians: [
          {
            physicianId,
            jurisdiction: "OR",
            validFrom: "2025-01-01",
            validThrough: "2027-12-31",
          },
          {
            physicianId: attendingId,
            jurisdiction: "OR",
            validFrom: "2025-01-01",
            validThrough: "2027-12-31",
          },
        ],
      };
      let routeMismatch = false;
      const bootstrapActor = {
        organizationId: orgId,
        userId,
        membershipId,
        providerEntityId: providerId,
        sessionId: `s2q-${FIXTURE_ID}`,
        actorKind: "user",
      };
      const bootstrapSession = createInMemorySessionContextStore([
        {
          sessionId: bootstrapActor.sessionId,
          userId,
          membershipId,
          organizationId: orgId,
          roles: ["org_admin"],
          providerEntityIds: [providerId],
          locationIds: [],
          lastStepUpAt: TEST_CLOCK,
          lastStepUpFactor: "webauthn",
          sessionClass: "staff",
          portalAccountId: null,
          sessionPatientId: null,
        },
      ]);
      setEffectivePermissionResolver(() => new Set(["billing.claim.submit"]));
      const bootstrap = buildStagingSyntheticBootstrapService({
        runtime,
        applicationDb: app.db,
        m23BootstrapDb: m23Bootstrap.db,
        m40BootstrapDb: m40Bootstrap.db,
        m40Reader,
        sessionContextResolver: createSessionContextResolver(bootstrapSession.store),
        routeResolver: {
          resolve: ({ target }) =>
            stagingComposition!.bootstrapRouteResolver!.resolve({
              target: routeMismatch
                ? { ...target, accountReference: `${target.accountReference}.wrong` }
                : target,
            }),
        },
        domainPreparation: { prepare: async () => prepared },
        clock: () => TEST_CLOCK,
      });
      await expect(
        bootstrap.bootstrap({
          actor: { ...bootstrapActor, providerEntityId: randomUUID() },
        }),
      ).rejects.toMatchObject({ reason: "staging_operator_mismatch" });
      routeMismatch = true;
      await expect(
        bootstrap.bootstrap({
          actor: bootstrapActor,
        }),
      ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_TARGET_MISMATCH" });
      routeMismatch = false;
      const persisted = await bootstrap.bootstrap({
        actor: bootstrapActor,
      });

      const [storedProvenance] = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        (tx) =>
          tx
            .select()
            .from(schema.m23StagingSyntheticProvenance)
            .where(eq(schema.m23StagingSyntheticProvenance.id, persisted.provenanceId))
            .limit(1),
      );
      expect(storedProvenance).toBeDefined();
      const stagingM6Range = await m6Range.forRange(orgId, patientId, {
        from: SERVICE_FROM,
        to: SERVICE_TO,
      });
      const stagingResidences = await addressReader.residencesBetween(
        orgId,
        patientId,
        SERVICE_FROM,
        SERVICE_TO,
      );
      expect(stagingM6Range?.levelOfCarePeriods).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            levelOfCare: "routine_home_care",
            from: SERVICE_FROM,
            to: SERVICE_TO,
          }),
        ]),
      );
      expect(stagingResidences).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "home", effectiveFrom: "2000-01-01", effectiveTo: null }),
        ]),
      );
      const resolvedParticipants = await stagingComposition!.resolveClinicalParticipants({
        m6ClaimRange: m6Range,
        placeOfService: stagingPlaceOfService,
        physicianLicenseJurisdiction: {
          forServicePeriod: (organizationId, targetPatientId, dates) =>
            addressReader.serviceJurisdictionsBetween!(
              organizationId,
              targetPatientId,
              dates.from,
              dates.to,
            ),
        },
        organizationId: orgId,
        providerEntityId: providerId,
        patientId,
        admissionId,
        claimId: assembled.claimId,
        serviceFrom: SERVICE_FROM,
        serviceTo: SERVICE_TO,
        validationAt: new Date(TEST_CLOCK.getTime() + 60_000),
        physicianLicenseBindings: storedProvenance!.physicianLicenseBindings,
      });
      expect(resolvedParticipants).not.toBeNull();
      expect(resolvedParticipants?.placeOfService).toBe("home");
      expect(resolvedParticipants?.hospicePhysician?.licenseEvidenceIds ?? []).toEqual(
        storedProvenance!.physicianLicenseBindings
          .filter((item) => item.physicianId === physicianId)
          .map((item) => item.evidenceId)
          .sort(),
      );
      expect(resolvedParticipants?.attending?.licenseEvidenceIds ?? []).toEqual(
        storedProvenance!.physicianLicenseBindings
          .filter((item) => item.physicianId === attendingId)
          .map((item) => item.evidenceId)
          .sort(),
      );

      const contextPort = buildClaimValidationContextPort({
        seams,
        eligibilityBound: false,
        now: () => new Date(TEST_CLOCK.getTime() + 60_000),
        stagingSyntheticEvidence: stagingComposition!.validateEvidence,
        stagingSyntheticClinicalParticipants: (input) =>
          stagingComposition!.resolveClinicalParticipants({
            ...input,
            m6ClaimRange: m6Range,
            placeOfService: stagingPlaceOfService,
            physicianLicenseJurisdiction: {
              forServicePeriod: (organizationId, targetPatientId, dates) =>
                addressReader.serviceJurisdictionsBetween!(
                  organizationId,
                  targetPatientId,
                  dates.from,
                  dates.to,
                ),
            },
          }),
      });
      const validation = buildClaimValidationService(
        app.db as never,
        createDefaultBillingRegistry(),
        buildClaimStateService(app.db as never, { outbox: outbox as never }),
        { contextPort },
      );
      const runner = buildClaimValidationRunner({ validation });
      await withOrgContext(app.db, { organizationId: orgId, userId }, (tx) =>
        runner.run({
          tx: tx as never,
          organizationId: orgId,
          claimId: assembled.claimId,
          validationRunId,
          trigger: "initial_assembly",
        }),
      );

      const validated = await withOrgContext(
        app.db,
        { organizationId: orgId, userId },
        async (tx) => {
          const [claim] = await tx
            .select()
            .from(schema.claim)
            .where(eq(schema.claim.id, assembled.claimId))
            .limit(1);
          const [run] = await tx
            .select()
            .from(schema.validationRun)
            .where(eq(schema.validationRun.id, validationRunId))
            .limit(1);
          const failures = await tx
            .select({ id: schema.validationResult.id })
            .from(schema.validationResult)
            .where(
              and(
                eq(schema.validationResult.validationRunId, validationRunId),
                eq(schema.validationResult.outcome, "fail"),
              ),
            );
          const [binding] = await tx
            .select()
            .from(schema.m23StagingSyntheticValidationBinding)
            .where(eq(schema.m23StagingSyntheticValidationBinding.validationRunId, validationRunId))
            .limit(1);
          return { claim, run, failures, binding };
        },
      );
      expect(validated.claim).toMatchObject({
        id: assembled.claimId,
        state: "READY",
        latestValidationRunId: validationRunId,
      });
      expect(validated.run).toMatchObject({
        organizationId: orgId,
        claimId: assembled.claimId,
        outcome: "all_pass",
        evidenceProvenance: "synthetic_test",
      });
      expect(validated.failures).toHaveLength(0);
      expect(validated.binding).toMatchObject({
        provenanceId: persisted.provenanceId,
        contentFingerprint: persisted.contentFingerprint,
        sourceClaimVersion: validatingClaim!.version,
        readyClaimVersion: validated.claim!.version,
        runInputHash: validated.run!.runInputHash,
      });

      await app.close();
      app = createDbClient({ connectionString: appUrl! });
      const freshRouteResolver = buildRouteResolver(app.db);
      const freshComposition = await buildStagingSyntheticEvidenceComposition({
        db: app.db,
        runtime,
        bootstrapRouteResolver: freshRouteResolver,
      });
      expect(freshComposition).not.toBeNull();
      const readinessInput = {
        organizationId: orgId,
        providerEntityId: providerId,
        patientId,
        admissionId,
        electionEffectiveDate: ELECTION_DAY,
        claimId: assembled.claimId,
        claimVersion: validated.claim!.version,
        accountReference: runtime.target.accountReference,
        routeFingerprint: runtime.target.routeFingerprint,
        now: new Date(TEST_CLOCK.getTime() + 60_000),
        userId,
      };
      const readiness = await freshComposition!.readReadiness(readinessInput);
      expect(readiness).toMatchObject({
        evidenceReady: true,
        dispatchEnabled: false,
        reason: "campaign_authorization_required",
        provenanceId: persisted.provenanceId,
        validationRunId,
        contentFingerprint: persisted.contentFingerprint,
      });
      await expect(
        freshComposition!.readReadiness({ ...readinessInput, userId: randomUUID() }),
      ).resolves.toMatchObject({
        evidenceReady: false,
        dispatchEnabled: false,
        reason: "staging_operator_mismatch",
      });
      await expect(
        freshComposition!.readReadiness({
          ...readinessInput,
          providerEntityId: randomUUID(),
        }),
      ).resolves.toMatchObject({
        evidenceReady: false,
        dispatchEnabled: false,
        reason: "target_scope_mismatch",
      });
      await expect(
        freshComposition!.readReadiness({
          ...readinessInput,
          accountReference: `${runtime.target.accountReference}.unexpected`,
        }),
      ).resolves.toMatchObject({
        evidenceReady: false,
        dispatchEnabled: false,
        reason: "target_scope_mismatch",
      });
      await expect(
        freshComposition!.readReadiness({
          ...readinessInput,
          routeFingerprint: "a".repeat(64),
        }),
      ).resolves.toMatchObject({
        evidenceReady: false,
        dispatchEnabled: false,
        reason: "target_scope_mismatch",
      });
      await expect(
        freshComposition!.readReadiness({
          ...readinessInput,
          claimVersion: validated.claim!.version - 1,
        }),
      ).resolves.toMatchObject({
        evidenceReady: false,
        dispatchEnabled: false,
        reason: "target_scope_mismatch",
      });
      await expect(
        freshComposition!.readReadiness({
          ...readinessInput,
          now: new Date(TEST_CLOCK.getTime() + 5 * 60 * 60_000),
        }),
      ).resolves.toMatchObject({
        evidenceReady: false,
        dispatchEnabled: false,
        reason: "provenance_expired",
      });
      await withOrgContext(m23Bootstrap.db, { organizationId: orgId, userId }, (tx) =>
        revokeStagingSyntheticProvenance(tx as never, {
          runtime,
          operatorUserId: userId,
          provenanceId: persisted.provenanceId,
          reason: "operator_revoked",
          revokedAt: new Date(TEST_CLOCK.getTime() + 2 * 60_000),
        }),
      );
      await expect(freshComposition!.readReadiness(readinessInput)).resolves.toMatchObject({
        evidenceReady: false,
        dispatchEnabled: false,
        reason: "provenance_revoked",
      });
      expect(runtime.dispatchEnabled).toBe(false);
      expect(
        await buildStagingSyntheticEvidenceComposition({ db: app.db, runtime: null }),
      ).toBeNull();
      expect(
        await admin.query("SELECT 1 FROM noe_record WHERE admission_id=$1", [admissionId]),
      ).toMatchObject({ rowCount: 0 });

      const routeAuditRows = await admin.query<{
        actor_user_id: string;
        actor_role: string | null;
        event_type: string;
        outcome: string;
      }>(
        `SELECT actor_user_id, actor_role, event_type, outcome FROM audit_event
          WHERE resource_kind='m23_stedi_test_payer_route' AND resource_id=$1
            AND event_type IN ('m23.stedi_test_payer_route.insert','m23.stedi_test_payer_route.update')
          ORDER BY created_at`,
        [routeRecordId],
      );
      expect(routeAuditRows.rows).toMatchObject([
        {
          actor_user_id: userId,
          actor_role: "platform_ops",
          event_type: "m23.stedi_test_payer_route.insert",
          outcome: "success",
        },
      ]);
      const operatorAuditRows = await admin.query<{
        event_type: string;
        outcome: string;
        context: { actorUserId?: string; actorMembershipId?: string; reasonCode?: string };
      }>(
        `SELECT event_type, outcome, context FROM audit_event
          WHERE resource_kind='m23_stedi_test_payer_route'
            AND event_type IN ('m23.stedi_test_payer_route.approve',
              'm23.stedi_test_payer_route.preflight','m23.stedi_test_payer_route.disable',
              'm23.stedi_test_payer_route.revoke')
            AND correlation_id=$1 ORDER BY created_at`,
        [`stedi-test-route:s3c1-route-${FIXTURE_ID}`],
      );
      expect(
        operatorAuditRows.rows.some(
          (row) =>
            row.event_type === "m23.stedi_test_payer_route.approve" &&
            row.outcome === "success" &&
            row.context.actorUserId === userId &&
            row.context.actorMembershipId === operatorMembershipId,
        ),
      ).toBe(true);
      expect(
        operatorAuditRows.rows.some(
          (row) =>
            row.event_type === "m23.stedi_test_payer_route.approve" &&
            row.outcome === "denied" &&
            row.context.reasonCode === "STEDI_TEST_ROUTE_ADMIN_STEP_UP_REQUIRED",
        ),
      ).toBe(true);

      const freshRouteAdministration = buildDrizzleStediTestPayerRouteAdministration({
        db: app.db,
        platformDb: routeAdminPlatformDb.db,
        platformAuditBypass: m34PlatformBypassAuditor,
        platformJobId: M34_PLATFORM_JOB_ID,
        runtime,
        cipher: routeCipher,
        coveragePayerFacts: async (coverageInput) => {
          const coverages = await buildPatientCoverageReader(app.db).coveragesForPatient({
            organizationId: coverageInput.organizationId,
            patientId: coverageInput.patientId,
          });
          const coverage = coverages.find(
            (candidate) => candidate.id === coverageInput.patientPayerId,
          );
          return coverage
            ? {
                payerId: coverage.payerId,
                coverageKind: coverage.coverageKind,
                effectiveFrom: coverage.effectiveFrom,
                effectiveTo: coverage.effectiveTo,
              }
            : null;
        },
        activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
      });
      let signalCoverageReadStarted!: () => void;
      let continueCoverageRead!: () => void;
      const coverageReadStarted = new Promise<void>((resolve) => {
        signalCoverageReadStarted = resolve;
      });
      const coverageReadMayContinue = new Promise<void>((resolve) => {
        continueCoverageRead = resolve;
      });
      const racingRouteAdministration = buildDrizzleStediTestPayerRouteAdministration({
        db: app.db,
        platformDb: routeAdminPlatformDb.db,
        platformAuditBypass: m34PlatformBypassAuditor,
        platformJobId: M34_PLATFORM_JOB_ID,
        runtime,
        cipher: routeCipher,
        coveragePayerFacts: async (coverageInput) => {
          signalCoverageReadStarted();
          await coverageReadMayContinue;
          const coverages = await buildPatientCoverageReader(app.db).coveragesForPatient({
            organizationId: coverageInput.organizationId,
            patientId: coverageInput.patientId,
          });
          const coverage = coverages.find(
            (candidate) => candidate.id === coverageInput.patientPayerId,
          );
          return coverage
            ? {
                payerId: coverage.payerId,
                coverageKind: coverage.coverageKind,
                effectiveFrom: coverage.effectiveFrom,
                effectiveTo: coverage.effectiveTo,
              }
            : null;
        },
        activeMedicarePayerById: buildActiveMedicarePayerByIdReader(),
      });
      const concurrentRouteReadPromise = racingRouteAdministration.preflight(routeOperator);
      await coverageReadStarted;
      const disabledRoute = await freshRouteAdministration.disable(routeOperator, {
        routeId: routeRecordId,
        expectedVersion: 1,
        ticketRef: "S3C1-2",
      });
      continueCoverageRead();
      const concurrentRouteRead = await concurrentRouteReadPromise;
      expect(concurrentRouteRead.dispatchEnabled).toBe(false);
      expect(concurrentRouteRead.routeBinding).toBe("disabled");
      expect(disabledRoute).toMatchObject({ status: "disabled", version: 2 });
      await expect(
        freshRouteAdministration.disable(routeOperator, {
          routeId: routeRecordId,
          expectedVersion: 1,
          ticketRef: "S3C1-3",
        }),
      ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH" });
      await expect(freshRouteResolver.resolve({ target: runtime.target! })).rejects.toMatchObject({
        code: "STEDI_TEST_ROUTE_DISABLED",
      });
      await expect(
        freshRouteAdministration.approve(routeOperator, {
          externalPayerId: "SYNSTEDI",
          approvalReference: "S3C1-1",
        }),
      ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_ROUTE_CONFLICT" });

      const futureRouteId = randomUUID();
      const futureDate = await admin.query<{ effective_date: string }>(
        "SELECT ($1::date + 1)::text AS effective_date",
        [claimForRoute!.serviceTo],
      );
      const futureEffectiveDate = futureDate.rows[0]!.effective_date;
      const futureRouteArgs = [
        futureRouteId,
        orgId,
        providerId,
        canonicalPayerId,
        clearinghouseConfigId,
        accountReference,
        STEDI_TEST_CREDENTIAL_REFERENCE,
        credentialFingerprint,
        credentialFingerprintKeyId,
        1,
        canonicalPayerX12Id,
        "SYNSTEDIREVOKE",
        routeProfile!.submitterId,
        routeProfile!.receiverId,
        routeProfile!.receiverApplicationCode,
        routeProfile!.version,
        futureEffectiveDate,
        futureEffectiveDate,
        "S3C1-4",
        userId,
        operatorMembershipId,
        operatorOrgId,
        TEST_CLOCK,
        `s3c1-revoke-${FIXTURE_ID}`,
      ] as const;
      // A definer trigger must bypass a caller-created temp table with the same name.
      // This same-session probe reproduces the PostgreSQL temp-schema shadowing risk.
      const auditShadowClient = new Client(adminUrl!);
      await auditShadowClient.connect();
      try {
        await auditShadowClient.query(
          "CREATE TEMP TABLE audit_event (LIKE public.audit_event INCLUDING DEFAULTS)",
        );
        await auditShadowClient.query(
          `SELECT m23_approve_stedi_test_payer_route(
            $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8,$9,$10,
            $11,$12,$13,$14,$15,$16,$17::date,$18::date,$19,$20::uuid,$21::uuid,$22::uuid,
            $23::timestamptz,$24
          )`,
          [...futureRouteArgs],
        );
        const shadowAudit = await auditShadowClient.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM pg_temp.audit_event",
        );
        const durableAudit = await auditShadowClient.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM public.audit_event WHERE resource_id=$1",
          [futureRouteId],
        );
        expect(shadowAudit.rows[0]?.count).toBe("0");
        expect(durableAudit.rows[0]?.count).toBe("1");
      } finally {
        await auditShadowClient.end();
      }
      await expect(
        freshRouteAdministration.revoke(routeOperator, {
          routeId: futureRouteId,
          expectedVersion: 1,
          reasonCode: "operator_request",
          ticketRef: "S3C1-5",
        }),
      ).resolves.toMatchObject({ status: "revoked", version: 2 });
      await expect(
        freshRouteAdministration.revoke(routeOperator, {
          routeId: futureRouteId,
          expectedVersion: 1,
          reasonCode: "operator_request",
          ticketRef: "S3C1-6",
        }),
      ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_ADMIN_VERSION_MISMATCH" });
      await expect(
        admin.query(
          `SELECT m23_approve_stedi_test_payer_route(
            $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8,$9,$10,
            $11,$12,$13,$14,$15,$16,$17::date,$18::date,$19,$20::uuid,$21::uuid,$22::uuid,
            $23::timestamptz,$24
          )`,
          [...futureRouteArgs],
        ),
      ).rejects.toMatchObject({ code: "P0001" });
      const revokedRouteAudit = await admin.query<{
        event_type: string;
        actor_role: string | null;
      }>(
        `SELECT event_type, actor_role FROM audit_event
          WHERE resource_kind='m23_stedi_test_payer_route' AND resource_id=$1
            AND event_type IN ('m23.stedi_test_payer_route.insert','m23.stedi_test_payer_route.update')
          ORDER BY created_at`,
        [futureRouteId],
      );
      expect(revokedRouteAudit.rows.map((row) => row.event_type)).toEqual([
        "m23.stedi_test_payer_route.insert",
        "m23.stedi_test_payer_route.update",
      ]);
      expect(revokedRouteAudit.rows.map((row) => row.actor_role)).toEqual([
        "platform_ops",
        "platform_ops",
      ]);
      await admin.query("UPDATE claim SET service_from=$2::date, service_to=$2::date WHERE id=$1", [
        assembled.claimId,
        futureEffectiveDate,
      ]);
      try {
        const revokedRouteRuntime = runtimeFrom({
          STEDI_TEST_STAGING_ROUTE_FINGERPRINT: routeFingerprint,
        });
        if (!revokedRouteRuntime?.target)
          throw new Error("revoked-route fixture runtime did not compose");
        await expect(
          buildRouteResolver(app.db, revokedRouteRuntime).resolve({
            target: revokedRouteRuntime.target,
          }),
        ).rejects.toMatchObject({ code: "STEDI_TEST_ROUTE_DISABLED" });
        await expect(freshRouteAdministration.preflight(routeOperator)).resolves.toMatchObject({
          routeBinding: "revoked",
          route: { id: futureRouteId, status: "revoked", version: 2 },
          dispatchEnabled: false,
        });
      } finally {
        await admin.query(
          "UPDATE claim SET service_from=$2::date, service_to=$3::date WHERE id=$1",
          [assembled.claimId, claimForRoute!.serviceFrom, claimForRoute!.serviceTo],
        );
      }
    } finally {
      await m23Bootstrap?.close();
      await m40Bootstrap?.close();
      await admin
        .query(`REVOKE m23_staging_synthetic_bootstrap FROM ${m23Login}`)
        .catch(() => undefined);
      await admin
        .query(`REVOKE m40_staging_synthetic_bootstrap FROM ${m40Login}`)
        .catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS ${m23Login}`).catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS ${m40Login}`).catch(() => undefined);
    }
  }, 180_000);
});
