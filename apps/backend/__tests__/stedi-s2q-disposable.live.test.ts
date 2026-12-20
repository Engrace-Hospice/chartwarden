/**
 * STEDI-S2Q: real synthetic M23 validation and outbox → BullMQ → application worker flow.
 *
 * Run only inside a task-owned internal Docker network with a fresh migrated PostgreSQL database and Redis:
 *   STEDI_S2Q_LIVE=1 STEDI_S2Q_ADMIN_DATABASE_URL=... DATABASE_URL=... REDIS_URL=... \
 *     STEDI_S2Q_PG_SYSTEM_IDENTIFIER=... STEDI_S2Q_REDIS_RUN_ID=... node .../vitest.mjs run ...
 * Vendor HTTP is intercepted in-process; this test never reads genuine credentials.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { CMS_HOSPICE_MODIFIER_VALUE_SET, createDefaultBillingRegistry } from "@chartwarden/billing";
import { createDbClient, schema } from "@chartwarden/db";
import { createMdmEntityProvider } from "@chartwarden/mdm";
import { bodyEnvelopeScheme, ringEnvelopeVersion } from "@chartwarden/messaging";
import { withOrgContext } from "@chartwarden/tenancy";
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
import { createTaxIdCipher } from "../src/modules/02-identity/tax-id-cipher";
import { buildPatientAddressReader } from "../src/modules/05-patient/address-reader";
import { buildPatientCoverageReader } from "../src/modules/05-patient/coverage-reader";
import { buildMbiUnlockReader } from "../src/modules/05-patient/mbi-unlock-reader";
import { createDrizzlePatientReaderStore } from "../src/modules/05-patient/seams/drizzle-stores";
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
import { M23_OUTBOX_EVENTS } from "../src/modules/23-billing-medicare/events-by-m23";
import { buildApplicationM23WorkerDeps } from "../src/modules/23-billing-medicare/jobs/application-worker-runtime";
import {
  buildM23SubmissionQueuePort,
  registerM23ClaimSubmissionWorkers,
} from "../src/modules/23-billing-medicare/jobs/m23-jobs";
import { buildClaimValidationRunner } from "../src/modules/23-billing-medicare/jobs/m23-worker-ports";
import { M23_QUEUES, m23JobId } from "../src/modules/23-billing-medicare/jobs/queues";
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
import { createStediTestSubmissionArtifactStore } from "../src/modules/23-billing-medicare/services/stedi-test-submission-artifact";
import { createStediTestSubmissionResponseStore } from "../src/modules/23-billing-medicare/services/stedi-test-submission-response";
import {
  type IsolatedStediTestRuntimeBinding,
  STEDI_TEST_RAW_ENDPOINT,
  authorizeSyntheticClaimSimulation,
  syntheticStediTestRuntimeAllowed,
} from "../src/modules/23-billing-medicare/services/synthetic-claim-transport";
import { buildKeyProvider } from "../src/modules/34-saas-tenant-platform/seam-registration";
import { createMessageBodyCipher } from "../src/modules/36-messaging/messaging-write-core";
import {
  createDbTerminologyStore,
  registerTerminologySeams,
} from "../src/modules/38-terminology/index";
import { createDbConsentStore, registerConsentSeams } from "../src/modules/39-consent/index";
import { createDbMdmStore } from "../src/modules/40-mdm/mdm-store-db";
import { admitViaQualifiedReferral, registerM5IntakeSeams } from "./_m6-admit";

const enabled = process.env.STEDI_S2Q_LIVE === "1";
const adminUrl = process.env.STEDI_S2Q_ADMIN_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const expectedSystemId = process.env.STEDI_S2Q_PG_SYSTEM_IDENTIFIER;
const expectedRedisRunId = process.env.STEDI_S2Q_REDIS_RUN_ID;
const FIXTURE_ID = `s2q-${randomUUID()}`;
const TEST_CLOCK = new Date(Date.now() - 30_000);
const SERVICE_FROM = "2026-09-01";
const SERVICE_TO = "2026-09-07";
const ADMISSION_AT = "2026-08-01T00:00:00.000Z";
const ELECTION_DAY = "2026-08-01";
const SYNTHETIC_MBI = "1EG4TE5MK73";
const SYNTHETIC_EIN = "999999999";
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
  let redis: Redis;
  let orgId: string;
  let userId: string;
  let membershipId: string;
  let providerId: string;
  let patientId: string;
  let admissionId: string;
  let physicianId: string;
  let attendingId: string;
  let claimId = "";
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
    expect(db.hostname).toBe("pgs2q");
    expect(db.pathname).toBe("/s2q_20261219_a91f");
    expect(db.username).toBe("chartwarden_app");
    expect(adminDb.hostname).toBe("pgs2q");
    expect(adminDb.pathname).toBe("/s2q_20261219_a91f");
    expect(adminDb.username).toBe("s2q_task_admin");
    expect(redisTarget.hostname).toBe("redis");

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
    if (!testRole.rows[0]?.member) {
      await admin.query(
        "GRANT m23_s2q_test_dispatch TO chartwarden_app WITH INHERIT FALSE, SET FALSE",
      );
    } else {
      expect(testRole.rows[0]).toMatchObject({ inherit_option: false, set_option: false });
    }
    const provisionedTestRole = await admin.query<{ member: boolean }>(
      "SELECT pg_has_role('chartwarden_app', 'm23_s2q_test_dispatch', 'member') AS member",
    );
    expect(provisionedTestRole.rows[0]?.member).toBe(true);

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
    expect(connection.db).toBe(9);

    orgId = randomUUID();
    userId = randomUUID();
    membershipId = randomUUID();
    providerId = randomUUID();
    patientId = randomUUID();
    admissionId = randomUUID();
    physicianId = randomUUID();
    attendingId = randomUUID();

    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'stedi-test-hospice','S2Q Synthetic Hospice','S2Q Synthetic Hospice')",
      [orgId],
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
         VALUES ($1,$2,'990001','S2Q Synthetic Hospice','1234567893',$3,'0930','active',
           '[{"line1":"123 Test St","city":"Portland","state":"OR","postalCode":"97201"}]'::jsonb)`,
      [providerId, orgId, taxIdEncrypted],
    );

    await admin.query(
      `INSERT INTO external_physician (id,npi,first_name,last_name,credentials,license_states,status) VALUES
          ($1,'1245319599','Casey','Testclinician','MD',ARRAY['OR'],'active'),
          ($2,'1679576722','Taylor','Testclinician','MD',ARRAY['OR'],'active')`,
      [physicianId, attendingId],
    );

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

    await admin.query(
      `INSERT INTO patient (id,organization_id,mrn,legal_first_name,legal_last_name,dob,sex_assigned_at_birth,status)
        VALUES ($1,$2,$3,'Jane','Testpatient','1950-01-01','F','active')`,
      [patientId, orgId, `S2Q-${patientId}`],
    );
    const patientPayerId = randomUUID();
    await admin.query(
      `INSERT INTO patient_payer (patient_id,organization_id,payer_id,rank,coverage_kind,subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,1,'medicare_ffs',$4,'2000-01-01',NULL)`,
      [patientId, orgId, patientPayerId, SYNTHETIC_MBI],
    );

    await admin.query(
      `INSERT INTO patient_address (patient_id,organization_id,kind,line1,city,state,country,postal_code,is_primary,effective_from,effective_to)
         VALUES ($1,$2,'home','123 Test St','Portland','OR','US','97201',true,'2000-01-01',NULL)`,
      [patientId, orgId],
    );

    // M6's production service owns its clock. Hold admission/election writes at the synthetic election date,
    // then advance to the validation date so the resulting active period covers the claim service window.
    vi.setSystemTime(new Date(ADMISSION_AT));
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
         VALUES ($1,'990001',$2,0.95,'s2q.synthetic.fixture',$3)`,
      [orgId, fiscalYearStarting, membershipId],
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
    await Promise.all(workers.map((worker) => worker.close()));
    await queueEvents?.close();
    await Promise.all(queuePort?.queues.map((queue) => queue.close()) ?? []);
    await redis?.quit();
    await app?.close();
    await platform?.close();
    await admin?.end();
  });

  it("validates through M23, commits the outbox request, and delivers one intercepted Test POST through BullMQ", async () => {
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
          addressReader.serviceJurisdictionsBetween(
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
          addressReader.serviceJurisdictionsBetween(org, patient, dates.from, dates.to),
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
    const noeSnapshots: unknown[] = [];
    const isolatedNoe = (request: Parameters<typeof simulateSyntheticNoeTestEvidence>[1]) => {
      const simulated = simulateSyntheticNoeTestEvidence(noeFixture, request);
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
    const m23Assembly = buildClaimAssemblyService(app.db as never, isolatedAssemblySeams as never);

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
    await expect(productionProvider.assessPhysicianLicense(m40Assessment)).resolves.toMatchObject({
      valid: false,
      provenance: "synthetic_test",
    });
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
        interceptedCalls.push({ endpoint: String(input), method: init?.method ?? "GET", body });
        const payload = JSON.parse(body) as { x12?: string };
        const control = /CLM\*([^*]+)/.exec(payload.x12 ?? "")?.[1] ?? "missing";
        const ack = [
          "ISA*00*          *00*          *ZZ*STEDITEST      *ZZ*SYNTEST        *260930*1000*^*00501*000000101*0*T*:~",
          "GS*HN*STEDITEST*SYNTEST*20260930*1000*1*X*005010X214~",
          "ST*277*0001*005010X214~",
          "BHT*0085*08*S2QACK*20260930*1000*TH~",
          "HL*1**20*1~HL*2*1*21*1~HL*3*2*19*1~HL*4*3*PT*0~",
          `TRN*2*${control}~STC*A1:20*20260930*WQ*0~`,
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
    expect(createHash("sha256").update(artifact.x12).digest("hex")).toBe(authorized.artifactSha256);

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

    const submitQueue = queuePort.queues.find((queue) => queue.name === M23_QUEUES.claimSubmit)!;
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
  }, 180_000);
});
