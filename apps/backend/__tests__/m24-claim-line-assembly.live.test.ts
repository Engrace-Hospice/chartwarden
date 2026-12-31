import { randomUUID } from "node:crypto";
/**
 * M24 Billing — Medicaid — per-line claim assembly, proven against real Postgres (WX-PR-011 follow-up).
 *
 * Drives the production `buildDrizzleM24WriteService(...).assembleClaim` as the NOBYPASSRLS `chartwarden_app`
 * role, with FAKE `coverage`/`ccnReader`/`locPeriodReader`/`signedEncounters` ports (the last describe block
 * drives the REAL `ccnReader`/`locPeriodReader` production binds — M1's `buildProviderEntityCcnResolver` and
 * M6's `createAdmissionLocPeriodsReader`; the rest of this suite's job is the REAL Drizzle writes inside
 * assembleClaim — the segment-per-LOC-period walk, the rate-schedule resolution, the R&B day walk, and the
 * `medicaid_claim_line`/`medicaid_claim_line_encounter` inserts). Real DB rows: organization, provider_entity
 * (a real FK), state_medicaid_trading_partner_credential (resolves service_state). Oregon's
 * `medicaid_state_plan_code` + `medicaid_state_rate_schedule` platform rows come from the migration seeds
 * (0177 / 0182) — not hand-seeded here, proving the seed data is actually usable end-to-end.
 *
 * Gated on a live DB: CHARTWARDEN_TEST_DATABASE_URL=postgres://… bunx vitest run <this file>
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AbacContext } from "@chartwarden/auth";
import {
  createInMemoryEffectivePermissionStore,
  createPredicateRegistry,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import { createDbClient } from "@chartwarden/db";
import { createMdmEntityProvider } from "@chartwarden/mdm";
import { deriveMedicaidControlNumber } from "@chartwarden/medicaid-adapters";
import { NARRATIVE_VOCAB_RELEASES } from "@chartwarden/narrative-vocab";
import { withOrgContext } from "@chartwarden/tenancy";
import { sql } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFoundationSiteReader } from "../src/bootstrap/foundation-site-reader";
import { buildServer } from "../src/bootstrap/index";
import { buildProviderEntityCcnResolver } from "../src/bootstrap/provider-entity-resolver";
import { buildPatientAddressReader } from "../src/modules/05-patient/address-reader";
import { buildPatientCoverageReader } from "../src/modules/05-patient/coverage-reader";
import {
  createAdmissionLocPeriodsReader,
  createMedicaidElectionHistoryReader,
} from "../src/modules/06-admission";
import {
  levelOfCarePeriodsForPatientForOrg,
  levelOfCarePeriodsForPatientInTransaction,
  lockPatientAdmissionsInTransaction,
} from "../src/modules/06-admission/seams/loc-periods-for-patient";
import {
  createDbInHomeRespiteService,
  readInHomeRespiteForBillingInTransaction,
} from "../src/modules/08-encounters/in-home-respite";
import { createDrizzleEncounterReaderStore } from "../src/modules/08-encounters/seams/drizzle-store";
import {
  buildDrizzleM24AbacResolver,
  buildM24AbacPredicates,
} from "../src/modules/24-billing-medicaid/abac-predicates";
import { m6LocClaimEndDate } from "../src/modules/24-billing-medicaid/claim-hospice-line-snapshot";
import { reevaluateRbDaysFrom } from "../src/modules/24-billing-medicaid/jobs/rb-day-lifecycle";
import {
  type RbLocPeriodsPort,
  buildDrizzleRbDaySweepStore,
} from "../src/modules/24-billing-medicaid/jobs/rb-day-sweep";
import { runMedicaidRevalidate } from "../src/modules/24-billing-medicaid/jobs/revalidate-jobs";
import { runClaimSubmit } from "../src/modules/24-billing-medicaid/jobs/submission-jobs";
import { M24_PERMISSION_KEY_LIST } from "../src/modules/24-billing-medicaid/permission-keys";
import { resolveSignedChcClinicalQuantity } from "../src/modules/24-billing-medicaid/pricing/chc-clinical-quantity";
import { createChcPricingPreparationService } from "../src/modules/24-billing-medicaid/pricing/chc-pricing-preparation";
import {
  canonicalPricingSnapshotJson,
  pricingSnapshotFingerprint,
  readMedicaidHospiceBillingEvidence,
} from "../src/modules/24-billing-medicaid/pricing/rhc-pricing-snapshot";
import { registerClaimsRoutes } from "../src/modules/24-billing-medicaid/routes/claims.routes";
import { buildDrizzleM24ReadService } from "../src/modules/24-billing-medicaid/routes/read-service-drizzle";
import type { WriteOutboxPort } from "../src/modules/24-billing-medicaid/routes/write-service";
import {
  type AdmissionCadenceReaderPort,
  type CanonicalPayerIdentityReader,
  type LevelOfCarePeriodReaderPort,
  type SignedEncounterWindowReaderPort,
  buildM24MedicaidCoverageResolver,
  buildDrizzleM24WriteService as buildProductionM24WriteService,
  readMedicaidRatePolicyLineage,
} from "../src/modules/24-billing-medicaid/routes/write-service-drizzle";
import { gipPricingStayInTransaction } from "../src/modules/37-ipu/seams/gip-pricing-stay";
import { ircPricingEpisodeInTransaction } from "../src/modules/37-ipu/seams/irc-pricing-episode";
import {
  createDbMdmStore,
  facilityKindsForIds,
  facilityKindsForIdsInTransaction,
} from "../src/modules/40-mdm";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG = "11111111-1111-1111-1111-111111111111";
const USER = "33333333-3333-3333-3333-333333333333";
const PATIENT = "44444444-4444-4444-4444-444444444444";
const ADMISSION = "55555555-5555-5555-5555-555555555555";
const RB_PATIENT = "66666666-6666-6666-6666-666666666666";
const RB_ADMISSION = "77777777-7777-7777-7777-777777777777";
const STATUS_READER_PATIENT = "abababab-abab-abab-abab-abababababab";
const PREVIEW_ADMISSION = "abababab-abab-abab-abab-abababababac";
const PREVIEW_OTHER_PE_PAYER = "abababab-abab-abab-abab-abababababad";
const RHC_PATIENT = "abababab-abab-abab-abab-abababababa1";
const RHC_ADMISSION = "abababab-abab-abab-abab-abababababa2";
const RHC_COVERAGE = "abababab-abab-abab-abab-abababababa3";
const RHC_PAYER = "abababab-abab-abab-abab-abababababa4";
const RHC_CLASSIFICATION = "abababab-abab-abab-abab-abababababa5";
const RHC_LOC = "abababab-abab-abab-abab-abababababa6";
const RHC_EVIDENCE = "abababab-abab-abab-abab-abababababa7";
const RHC_RATE_EARLY = "abababab-abab-abab-abab-abababababa8";
const RHC_RATE_LATE = "abababab-abab-abab-abab-abababababa9";
const RHC_ASSIGNMENT = "abababab-abab-abab-abab-abababababaa";
const RHC_ADDRESS = "abababab-abab-abab-abab-abababababac";
const RHC_ENCOUNTER = "abababab-abab-abab-abab-abababababcc";
const RHC_UNRELATED_ENCOUNTER = "abababab-abab-abab-abab-abababababce";
const RHC_SIGNER_MEMBERSHIP = "abababab-abab-abab-abab-abababababcd";
const RHC_RESPITE_CORRECTION_ENCOUNTER = "abababab-abab-abab-abab-abababababd6";
const RHC_BUCKET_PATIENT = "abababab-abab-abab-abab-ababababac31";
const RHC_BUCKET_ADMISSION = "abababab-abab-abab-abab-ababababac32";
const RHC_BUCKET_COVERAGE = "abababab-abab-abab-abab-ababababac33";
const RHC_BUCKET_ASSIGNMENT = "abababab-abab-abab-abab-ababababac34";
const RHC_BUCKET_LOC = "abababab-abab-abab-abab-ababababac35";
const RHC_BUCKET_ADDRESS = "abababab-abab-abab-abab-ababababac36";
const RHC_BUCKET_ELECTION_PERIOD = "abababab-abab-abab-abab-ababababac37";
const RHC_BUCKET_ELECTION_STATEMENT = "abababab-abab-abab-abab-ababababac38";
const RHC_BUCKET_HISTORY_EVIDENCE = "abababab-abab-abab-abab-ababababac39";
const RHC_BUCKET_RATE_1_60 = "abababab-abab-abab-abab-ababababac3a";
const RHC_BUCKET_RATE_61_PLUS = "abababab-abab-abab-abab-ababababac3b";
const RHC_BUCKET_BILLING_EVIDENCE = "abababab-abab-abab-abab-ababababac3c";
const IRC_PATIENT = "abababab-abab-abab-abab-ababababe001";
const IRC_ADMISSION = "abababab-abab-abab-abab-ababababe002";
const IRC_COVERAGE = "abababab-abab-abab-abab-ababababe003";
const IRC_ASSIGNMENT = "abababab-abab-abab-abab-ababababe004";
const IRC_LOC = "abababab-abab-abab-abab-ababababe005";
const IRC_FACILITY = "abababab-abab-abab-abab-ababababe006";
const IRC_IPU_ADMISSION = "abababab-abab-abab-abab-ababababe007";
const IRC_EPISODE = "abababab-abab-abab-abab-ababababe008";
const IRC_REMOTE_STAY = "abababab-abab-abab-abab-ababababe009";
const IRC_RATE = "abababab-abab-abab-abab-ababababe00a";
const IRC_BILLING_EVIDENCE = "abababab-abab-abab-abab-ababababe00b";
const IRC_PAYER = "abababab-abab-abab-abab-ababababe00c";
const IRC_CLASSIFICATION = "abababab-abab-abab-abab-ababababe00d";
const GIP_PATIENT = "abababab-abab-abab-abab-ababababe101";
const GIP_ADMISSION = "abababab-abab-abab-abab-ababababe102";
const GIP_COVERAGE = "abababab-abab-abab-abab-ababababe103";
const GIP_LOC = "abababab-abab-abab-abab-ababababe104";
const GIP_FACILITY = "abababab-abab-abab-abab-ababababe105";
const GIP_UNIT = "abababab-abab-abab-abab-ababababe106";
const GIP_ROOM = "abababab-abab-abab-abab-ababababe107";
const GIP_BED = "abababab-abab-abab-abab-ababababe108";
const GIP_IPU_ADMISSION = "abababab-abab-abab-abab-ababababe109";
const GIP_BED_ASSIGNMENT = "abababab-abab-abab-abab-ababababe10a";
const GIP_CRITERIA = "abababab-abab-abab-abab-ababababe10b";
const GIP_REASSESSMENT_2 = "abababab-abab-abab-abab-ababababe10c";
const GIP_REASSESSMENT_3 = "abababab-abab-abab-abab-ababababe10d";
const GIP_RATE = "abababab-abab-abab-abab-ababababe10e";
const GIP_BILLING_EVIDENCE = "abababab-abab-abab-abab-ababababe10f";
const GIP_PAYER = "abababab-abab-abab-abab-ababababe110";
const GIP_CLASSIFICATION = "abababab-abab-abab-abab-ababababe111";
const ALF_RHC_PATIENT = "abababab-abab-abab-abab-ababababac01";
const ALF_RHC_ADMISSION = "abababab-abab-abab-abab-ababababac02";
const ALF_RHC_COVERAGE = "abababab-abab-abab-abab-ababababac03";
const ALF_RHC_ASSIGNMENT = "abababab-abab-abab-abab-ababababac04";
const ALF_RHC_LOC = "abababab-abab-abab-abab-ababababac05";
const ALF_RHC_FACILITY = "abababab-abab-abab-abab-ababababac06";
const ALF_RHC_ADDRESS = "abababab-abab-abab-abab-ababababac07";
const ALF_RHC_EVIDENCE_EARLY = "abababab-abab-abab-abab-ababababac08";
const ALF_RHC_EVIDENCE_LATE = "abababab-abab-abab-abab-ababababac09";
const ALF_CADENCE_PATIENT = "abababab-abab-abab-abab-ababababac11";
const ALF_CADENCE_COVERAGE = "abababab-abab-abab-abab-ababababac12";
const ALF_CADENCE_ADMISSION = "abababab-abab-abab-abab-ababababac13";
const ALF_CADENCE_LOC = "abababab-abab-abab-abab-ababababac14";
const ALF_CADENCE_ASSIGNMENT = "abababab-abab-abab-abab-ababababac15";
const ALF_CADENCE_ADDRESS = "abababab-abab-abab-abab-ababababac16";
const ALF_CADENCE_EVIDENCE_EARLY = "abababab-abab-abab-abab-ababababac17";
const ALF_CADENCE_EVIDENCE_LATE = "abababab-abab-abab-abab-ababababac18";
const CHC_LOC = "abababab-abab-abab-abab-abababababd3";
const CHC_ENCOUNTER = "abababab-abab-abab-abab-abababababd4";
const CHC_PREP_ENCOUNTER = "abababab-abab-abab-abab-abababababd5";
const CHC_PREP_ASSIGNMENT = "abababab-abab-abab-abab-abababababd6";
const CHC_PREP_EVIDENCE = "abababab-abab-abab-abab-abababababd7";
const CHC_PREP_RATE = "abababab-abab-abab-abab-abababababd8";
const CHC_PREP_CARRY_IN_ENCOUNTER = "abababab-abab-abab-abab-abababababd9";
// Sorts after CHC_PREP_RATE, so the rate correction's predecessor is first in the lineage order.
const CHC_PREP_RATE_V2 = "abababab-abab-abab-abab-abababababdf";
const LOC_1 = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
const LOC_2 = "ffffffff-ffff-ffff-ffff-ffffffffffff";
let TEST_PE_ID = "";

const testCadenceReader: AdmissionCadenceReaderPort = {
  previewSnapshotInTransaction: async (_tx, _org, admissionId) => ({
    patientId: admissionId === RB_ADMISSION ? RB_PATIENT : PATIENT,
    providerEntityId: TEST_PE_ID,
    admissionAt: new Date("2025-01-01T00:00:00.000Z"),
    locationId: null,
    serviceAddressState: "OR",
    dischargedAt: null,
    status: "active",
    stayEndFacts: {
      dischargeDate: null,
      dischargeReason: null,
      deceasedDate: null,
      pendingDischargeDates: [],
      transferOut: null,
      revocationDate: null,
    },
  }),
  cadenceSnapshotInTransaction: async (_tx, _org, admissionId) => ({
    patientId: admissionId === RB_ADMISSION ? RB_PATIENT : PATIENT,
    providerEntityId: TEST_PE_ID,
    admissionAt: new Date("2025-01-01T00:00:00.000Z"),
    locationId: null,
    serviceAddressState: "OR",
    dischargedAt: null,
    status: "active",
    stayEndFacts: {
      dischargeDate: null,
      dischargeReason: null,
      deceasedDate: null,
      pendingDischargeDates: [],
      transferOut: null,
      revocationDate: null,
    },
  }),
};

function buildDrizzleM24WriteServiceWithCadence(
  cadenceReader: AdmissionCadenceReaderPort,
  ...args: Parameters<typeof buildProductionM24WriteService>
): ReturnType<typeof buildProductionM24WriteService> {
  const cadence = args[11] ?? cadenceReader;
  // Only test fakes bridge their fixture LOC list through this method. Production binds M6's
  // transaction-bound implementation and never uses this compatibility adapter.
  const cadenceWithLocSnapshot = cadence.periodsForAdmissionInTransaction
    ? cadence
    : {
        ...cadence,
        periodsForAdmissionInTransaction: async (
          _tx: unknown,
          organizationId: string,
          admissionId: string,
        ) => (args[5] ? args[5].periodsForAdmission(organizationId, admissionId) : []),
      };
  return buildProductionM24WriteService(
    args[0],
    args[1],
    args[2],
    args[3],
    args[4],
    args[5],
    args[6],
    args[7],
    args[8],
    args[9],
    args[10],
    cadenceWithLocSnapshot,
    args[12] ?? {
      adapterForState: () => ({ replacementTob: () => "817", voidTob: () => "818" }),
    },
    args[13],
    args[14],
    args[15],
    args[16],
    args[17],
    args[18],
    args[19] ?? { readInTransaction: readInHomeRespiteForBillingInTransaction },
  );
}

function buildDrizzleM24WriteService(
  ...args: Parameters<typeof buildProductionM24WriteService>
): ReturnType<typeof buildProductionM24WriteService> {
  return buildDrizzleM24WriteServiceWithCadence(testCadenceReader, ...args);
}

/** `previewClaimAssembly` is optional on the service interface; the Drizzle service always implements it. */
function previewClaimAssemblyOf(svc: ReturnType<typeof buildProductionM24WriteService>) {
  const preview = svc.previewClaimAssembly;
  if (!preview)
    throw new Error("the Drizzle M24 write service must implement previewClaimAssembly");
  return preview.bind(svc);
}

describe.skipIf(!DB_URL)(
  "M24 per-line claim assembly — LIVE Postgres (WX-PR-011 follow-up)",
  () => {
    let admin: Client;
    let handle: ReturnType<typeof createDbClient>;
    let primaryAbandonHandle: ReturnType<typeof createDbClient> | undefined;
    let secondHandle: ReturnType<typeof createDbClient> | undefined;
    let revalidationHandle: ReturnType<typeof createDbClient> | undefined;
    let peId: string;

    async function resetSchema() {
      await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
      await admin.query("CREATE SCHEMA public");
      for (const r of ROLES) {
        await admin.query(
          `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
            `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
        );
      }
    }
    async function applyMigrations() {
      for (const f of readdirSync(MIGRATIONS_DIR)
        .filter((x) => x.endsWith(".sql"))
        .sort())
        await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
    }

    type LocPeriodRow = {
      id: string;
      levelOfCare:
        | "routine_home_care"
        | "continuous_home_care"
        | "inpatient_respite_care"
        | "general_inpatient_care";
      effectiveAt: Date;
      endedAt: Date | null;
      facilityId?: string | null;
      ipuBedAssignmentId?: string | null;
    };
    function locPeriodReader(periods: readonly LocPeriodRow[]): LevelOfCarePeriodReaderPort {
      return {
        periodsForAdmission: async () =>
          periods.map((p) => ({
            ...p,
            facilityId: p.facilityId ?? null,
            ipuBedAssignmentId: p.ipuBedAssignmentId ?? null,
          })),
      };
    }
    function noEncounters(): SignedEncounterWindowReaderPort {
      return { encountersInWindow: async () => [] };
    }
    function m8SignedEncounterReader(
      db: ReturnType<typeof createDbClient>["db"],
    ): SignedEncounterWindowReaderPort {
      const reader = createDrizzleEncounterReaderStore(db);
      return {
        async encountersInWindow(organizationId, patientId, from, to) {
          const rows = await reader.signedEncountersForPatientSince(
            organizationId,
            patientId,
            new Date(from).toISOString(),
          );
          return rows
            .filter((row) => row.serviceDate >= from && row.serviceDate <= to)
            .map((row) => ({ ...row, organizationId }));
        },
      };
    }
    const NOOP_OUTBOX = { async publish() {} };
    const OPEN_CIPHER = {
      scheme: "legacy" as const,
      seal: async (_slot: unknown, p: string) => p,
      open: async (_slot: unknown, c: string) => c,
      reseal: async (_slot: unknown, c: string) => ({ stored: c, changed: false }),
      activeKeyId: async () => "v1",
    };
    const PAYER = "dddddddd-dddd-dddd-dddd-dddddddddddd";
    const coverageForRank = (rank: number) => ({
      id: PAYER,
      patientId: PATIENT,
      payerId: PAYER,
      rank,
      coverageKind: "medicaid",
      subscriberId: "synthetic-member-0001",
      groupNumber: null,
      current: true,
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
    });
    const resolution = (coverageRow: ReturnType<typeof coverageForRank>) => ({
      status: "uniform" as const,
      coverage: coverageRow,
    });
    function makeCoverage(preflightRank: number, lockedRank = preflightRank) {
      const preflightMedicaid = coverageForRank(preflightRank);
      const lockedMedicaid = coverageForRank(lockedRank);
      const medicarePrimary = {
        ...preflightMedicaid,
        id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        payerId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        rank: 1,
        coverageKind: "medicare_ffs",
        subscriberId: "synthetic-member-0002",
      };
      return {
        async activeMedicaidCoverage() {
          return { id: PAYER, payerId: PAYER, subscriberId: "synthetic-member-0001", rank: 1 };
        },
        async claimCoverageForRange() {
          return {
            medicaid: resolution(preflightMedicaid),
            primary: resolution(preflightRank === 1 ? preflightMedicaid : medicarePrimary),
          };
        },
        async claimCoverageSnapshotInTransaction() {
          return {
            medicaid: resolution(lockedMedicaid),
            primary: resolution(lockedRank === 1 ? lockedMedicaid : medicarePrimary),
            patientLifecycle: { status: "active" as const, deceasedDate: null },
          };
        },
      };
    }
    const coverage = makeCoverage(1);
    const ccnReader = {
      async ccnForProviderEntity() {
        return "123456";
      },
    };
    function coverageWithRanks(preflightRank: number, lockedRank = preflightRank) {
      return makeCoverage(preflightRank, lockedRank);
    }

    beforeAll(async () => {
      admin = new Client({ connectionString: DB_URL });
      await admin.connect();
      await resetSchema();
      await applyMigrations();
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A')",
        [ORG],
      );
      await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,'m24line@x.test')`, [USER]);
      const pe = await admin.query(
        `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
       VALUES ($1,'123456','PE','1234567890','enc','0930') RETURNING id`,
        [ORG],
      );
      peId = pe.rows[0].id;
      TEST_PE_ID = peId;
      await admin.query(
        `INSERT INTO state_medicaid_trading_partner_credential
         (organization_id, provider_entity_id, service_state, channel, trading_partner_id, active_from,
          created_by_membership_id, updated_by_membership_id)
       VALUES ($1,$2,'OR','direct_mmis','TP1','2026-01-01',$3,$3)`,
        [ORG, peId, USER],
      );
      await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
      handle = createDbClient({
        connectionString: appRoleUrl(DB_URL as string),
      });
    }, 120_000);

    afterAll(async () => {
      await handle?.close();
      await primaryAbandonHandle?.close();
      await secondHandle?.close();
      await revalidationHandle?.close();
      if (admin) await admin.end();
    });

    /** `message` pins the REASON (the refusal code, lower-cased, appears in the message), not just "unresolved". */
    async function expectUnpricedAssembly(operation: () => Promise<unknown>, message?: RegExp) {
      const before = await admin.query(
        "SELECT (SELECT count(*)::int FROM medicaid_claim) AS claims, (SELECT count(*)::int FROM medicaid_claim_line) AS lines",
      );
      await expect(operation()).rejects.toMatchObject({
        code: expect.stringMatching(
          /^MEDICAID_(RATE_POLICY_UNRESOLVED|BILLING_EVIDENCE_UNRESOLVED|GIP_MIXED_SERVICE_UNSUPPORTED)$/,
        ),
        ...(message ? { message: expect.stringMatching(message) } : {}),
      });
      const after = await admin.query(
        "SELECT (SELECT count(*)::int FROM medicaid_claim) AS claims, (SELECT count(*)::int FROM medicaid_claim_line) AS lines",
      );
      expect(after.rows[0]).toEqual(before.rows[0]);
    }

    it("persists an evidence-backed synthetic daily RHC draft across an effective rate boundary", async () => {
      const locationId = randomUUID();
      const verifierId = "33333333-3333-3333-3333-333333333334";
      const verifierUserId = "33333333-3333-3333-3333-333333333335";
      const m5Reader = buildPatientCoverageReader(handle.db);
      const patientAddressReader = buildPatientAddressReader(handle.db);
      const coverageResolver = buildM24MedicaidCoverageResolver(() => m5Reader);
      const m6Reader = createAdmissionLocPeriodsReader(handle.db);
      const electionHistoryReader = createMedicaidElectionHistoryReader();
      const facilityKindReader = {
        kindsFor: (facilityIds: readonly string[]) => facilityKindsForIds(handle.db, facilityIds),
        kindsForInTransaction: (tx: unknown, facilityIds: readonly string[]) =>
          facilityKindsForIdsInTransaction(tx, facilityIds),
      };
      const mdmProvider = createMdmEntityProvider(createDbMdmStore(handle.db));
      const canonicalPayerReader: CanonicalPayerIdentityReader = {
        async resolvePayer(organizationId, canonicalPayerId) {
          const resolved = await mdmProvider.resolvePayer(organizationId, canonicalPayerId);
          return resolved
            ? {
                id: resolved.id,
                displayName: resolved.canonical.displayName,
                kind: resolved.canonical.kind,
                stateCode: resolved.canonical.stateCode,
                status: resolved.status,
              }
            : null;
        },
        medicaidProgramClassifications: (organizationId, payerId, state, from, to) =>
          mdmProvider.medicaidPayerProgramClassifications(organizationId, payerId, state, from, to),
      };

      await admin.query(
        `INSERT INTO "user" (id,email) VALUES ($1,'rhc-bucket-reviewer@synthetic.test')`,
        [verifierUserId],
      );
      await admin.query(
        `INSERT INTO membership (id,user_id,organization_id,status,default_provider_entity_id)
         VALUES ($1,$2,$3,'active',$4)`,
        [verifierId, verifierUserId, ORG, peId],
      );

      await admin.query(
        `INSERT INTO location (id,provider_entity_id,name,address_line1,city,state,postal_code,timezone,status)
         VALUES ($1,$2,'Synthetic RHC location','123 Test St','Testville','OR','00000','America/Los_Angeles','active')`,
        [locationId, peId],
      );
      await admin.query(
        `INSERT INTO payer (id,kind,state_code,payer_id,name,status)
         VALUES ($1,'medicaid','OR',NULL,'Synthetic Medicaid CCO for qualification','active')`,
        [RHC_PAYER],
      );
      await admin.query(
        `INSERT INTO mdm_medicaid_payer_program_classification
           (id,canonical_payer_id,state_code,classification,effective_from,verification_status,
            source_kind,source_reference,verified_at,verified_by)
         VALUES ($1,$2,'OR','medicaid_cco','2026-01-01','verified','state_contract',
                 'contract:synthetic-rhc/classification','2026-01-01T00:00:00Z','synthetic-qualification-reviewer')`,
        [RHC_CLASSIFICATION, RHC_PAYER],
      );
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,location_id,mrn,legal_first_name,legal_last_name,
            dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,$4,'SYN-RHC-0001','Riley','Testpatient','1950-01-01','unknown','active')`,
        [RHC_PATIENT, ORG, peId, locationId],
      );
      await admin.query(
        `INSERT INTO patient_address
           (id,patient_id,organization_id,provider_entity_id,kind,line1,city,state,postal_code,
            country,is_primary,effective_from)
         VALUES ($1,$2,$3,$4,'home','123 Test St','Testville','OR','00000','US',true,'2026-11-01')`,
        [RHC_ADDRESS, RHC_PATIENT, ORG, peId],
      );
      await admin.query(
        `INSERT INTO patient_payer
           (id,patient_id,organization_id,provider_entity_id,location_id,payer_id,rank,coverage_kind,
            subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,$4,$5,$6,1,'medicaid','SYNTHETIC-MEMBER-RHC-01','2026-01-01',NULL)`,
        [RHC_COVERAGE, RHC_PATIENT, ORG, peId, locationId, RHC_PAYER],
      );
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,provider_entity_id,location_id,patient_id,status,admission_at,activated_at,
            admitted_by_physician_id,service_address_line1,service_address_city,service_address_state,
            service_address_postal_code,service_address_country)
         VALUES ($1,$2,$3,$4,$5,'active','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z',$6,
                 '123 Test St','Testville','OR','00000','US')`,
        [RHC_ADMISSION, ORG, peId, locationId, RHC_PATIENT, USER],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,ended_at,
            assigned_by,reason,q_code,version)
         VALUES ($1,$2,$3,'routine_home_care','ended','2026-11-01T00:00:00Z',
                 '2026-11-05T00:00:00Z',$4,'Synthetic qualification fixture','Q5001',0)`,
        [RHC_LOC, ORG, RHC_ADMISSION, USER],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,ended_at,
            assigned_by,reason,q_code,version)
         VALUES ($1,$2,$3,'continuous_home_care','ended','2026-11-05T00:00:00Z',
                 '2026-11-06T08:00:00Z',$4,'symptom_crisis','Q5001',0)`,
        [CHC_LOC, ORG, RHC_ADMISSION, USER],
      );
      const signerMembership = await admin.query(
        `INSERT INTO membership (id,user_id,organization_id,status,default_provider_entity_id)
         VALUES ($1,$2,$3,'active',$4) RETURNING id`,
        [RHC_SIGNER_MEMBERSHIP, USER, ORG, peId],
      );
      await admin.query(
        `INSERT INTO encounter
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            encounter_type,discipline,authored_by_membership_id,service_date,started_at,ended_at,
            time_source,status,signed_at,vocab_version_id)
         VALUES ($1,$2,$3,$4,$5,$6,'routine_visit','rn',$7,'2026-11-02',
                 '2026-11-02T18:00:00Z','2026-11-02T19:30:00Z','clinician','signed',
                 '2026-11-03T01:00:00Z',$8)`,
        [
          RHC_ENCOUNTER,
          ORG,
          peId,
          locationId,
          RHC_PATIENT,
          RHC_ADMISSION,
          signerMembership.rows[0]!.id,
          NARRATIVE_VOCAB_RELEASES[0]!.id,
        ],
      );
      await admin.query(
        `INSERT INTO encounter
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            encounter_type,discipline,authored_by_membership_id,service_date,started_at,ended_at,
            time_source,status,signed_at,vocab_version_id)
         VALUES ($1,$2,$3,$4,$5,$6,'routine_visit','rn',$7,'2026-11-05',
                 '2026-11-05T18:00:00Z','2026-11-05T19:30:00Z','clinician','signed',
                 '2026-11-06T01:00:00Z',$8)`,
        [
          CHC_ENCOUNTER,
          ORG,
          peId,
          locationId,
          RHC_PATIENT,
          RHC_ADMISSION,
          signerMembership.rows[0]!.id,
          NARRATIVE_VOCAB_RELEASES[0]!.id,
        ],
      );
      await admin.query(
        `INSERT INTO encounter
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            encounter_type,discipline,authored_by_membership_id,service_date,started_at,ended_at,
            time_source,status,signed_at,vocab_version_id)
         VALUES ($1,$2,$3,$4,$5,'abababab-abab-abab-abab-abababababcf',
                 'routine_visit','rn',$6,'2026-11-02','2026-11-02T20:00:00Z',
                 '2026-11-02T21:00:00Z','clinician','signed','2026-11-03T01:00:00Z',$7)`,
        [
          RHC_UNRELATED_ENCOUNTER,
          ORG,
          peId,
          locationId,
          RHC_PATIENT,
          signerMembership.rows[0]!.id,
          NARRATIVE_VOCAB_RELEASES[0]!.id,
        ],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,location_id,
            service_state,program_kind,canonical_payer_id,canonical_payer_classification_id,
            payer_snapshot,status,effective_from,effective_to,source_kind,verification_source,
            evidence_reference,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','managed_care',$8,$9,
                 jsonb_build_object('id',$8::uuid::text,'displayName','Synthetic Medicaid CCO','kind','medicaid','stateCode','OR'),
                 'verified','2026-11-01','2026-11-04','payer_confirmation','synthetic_qualification_fixture',
                 'doc:synthetic-rhc/program-assignment','2026-01-01T00:00:00Z',$10,$11,1)`,
        [
          RHC_ASSIGNMENT,
          ORG,
          RHC_PATIENT,
          RHC_COVERAGE,
          RHC_ADMISSION,
          peId,
          locationId,
          RHC_PAYER,
          RHC_CLASSIFICATION,
          verifierId,
          USER,
        ],
      );

      const noEvidenceService = buildProductionM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverageResolver,
        { ccnForProviderEntity: buildProviderEntityCcnResolver(handle.db).ccnFor },
        m6Reader,
        noEncounters(),
        undefined,
        {
          async residenceAt(organizationId, patientId, asOfDate) {
            return patientAddressReader.residenceAt(organizationId, patientId, asOfDate);
          },
          async residencesBetweenInTransaction(transaction, organizationId, patientId, from, to) {
            const read = patientAddressReader.residencesBetweenInTransaction;
            if (!read) throw new Error("transaction-bound M5 residence reader unavailable");
            const rows = await read(transaction, organizationId, patientId, from, to);
            return rows.flatMap((row) =>
              row.addressId ? [{ ...row, addressId: row.addressId }] : [],
            );
          },
        },
        undefined,
        () => false,
        m6Reader,
        undefined,
        undefined,
        canonicalPayerReader,
        undefined,
        undefined,
        undefined,
        undefined,
        { readInTransaction: readInHomeRespiteForBillingInTransaction },
      );
      await expectUnpricedAssembly(() =>
        noEvidenceService.assembleClaim(
          { organizationId: ORG, userId: USER, roles: ["billing_manager"] },
          {
            patientId: RHC_PATIENT,
            admissionId: RHC_ADMISSION,
            providerEntityId: peId,
            serviceFrom: "2026-11-01",
            serviceTo: "2026-11-04",
            kind: "hospice_only",
          },
        ),
      );

      const evidenceValues = [
        RHC_EVIDENCE,
        ORG,
        peId,
        RHC_PATIENT,
        RHC_ADMISSION,
        RHC_PAYER,
        USER,
        verifierId,
      ];
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,0,$6,'managed_care','OR','synthetic-locality-lineage',
                 'evidence:synthetic-rhc/locality',1,'not_required','not_applicable',
                 'evidence:synthetic-rhc/quality-applicability',1,'RHC','active_rhc_loc_calendar_day',
                 'm6_level_of_care_period','daily','0651','Q5001','local_draft_only',
                 'evidence:synthetic-rhc/coding',1,15000,'evidence:synthetic-rhc/charge',1,
                 'verified','2026-11-01','2026-11-04','doc:synthetic-rhc/billing-profile',
                 '2026-01-01T00:00:00Z',$8,$7,1)`,
        evidenceValues,
      );

      const rateInsert = async (
        id: string,
        effectiveFrom: string,
        effectiveTo: string,
        cents: number,
        locality = "synthetic-locality-lineage",
      ) => {
        await admin.query(
          `INSERT INTO medicaid_payer_rate_policy
             (id,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
              locality_code,service_category,unit_basis,rate_cents,pricing_method,
              quantity_conversion_method,minimum_duration_method,methodology_version,rounding_mode,
              rounding_boundary,charge_ceiling_method,charge_ceiling_boundary,
              quality_reporting_applicability,quality_reporting_status,source_kind,verification_status,
              effective_from,effective_to,source_document_ref,verified_at,verified_by_membership_id,
              recorded_by_membership_id,version)
           VALUES ($1,$2,$3,$4,'managed_care','OR',$10,'RHC','per_day',$5,
                   'per_day','daily_units','not_applicable',1,'exact_only','service_day','none',
                   'not_applicable','not_required','not_applicable','cco_contract','verified',$6,$7,
                   'doc:synthetic-rhc/rate','2026-01-01T00:00:00Z',$8,$9,1)`,
          [id, ORG, peId, RHC_PAYER, cents, effectiveFrom, effectiveTo, verifierId, USER, locality],
        );
      };
      await rateInsert(RHC_RATE_EARLY, "2026-11-01", "2026-11-02", 12000);
      await rateInsert(RHC_RATE_LATE, "2026-11-03", "2026-11-04", 13000);

      const ccn = buildProviderEntityCcnResolver(handle.db);
      const m8Encounters = m8SignedEncounterReader(handle.db);
      const currentLoc = await m6Reader.periodsForAdmission(ORG, RHC_ADMISSION);
      const chcPeriods = currentLoc.filter(
        (period) => period.levelOfCare === "continuous_home_care",
      );
      const chcServiceDates = chcPeriods.flatMap((period) => {
        const from = period.effectiveAt.toISOString().slice(0, 10);
        const to = m6LocClaimEndDate(period.endedAt);
        if (!to) return [];
        const dates: string[] = [];
        for (
          let time = Date.parse(`${from}T00:00:00.000Z`);
          time <= Date.parse(`${to}T00:00:00.000Z`);
          time += 86_400_000
        ) {
          dates.push(new Date(time).toISOString().slice(0, 10));
        }
        return dates;
      });
      const chcSourceRows = await m8Encounters.encountersInWindow(
        ORG,
        RHC_PATIENT,
        "2026-11-05",
        "2026-11-05",
      );
      const chcObservation = resolveSignedChcClinicalQuantity({
        organizationId: ORG,
        providerEntityId: peId,
        patientId: RHC_PATIENT,
        admissionId: RHC_ADMISSION,
        serviceFrom: "2026-11-05",
        serviceTo: "2026-11-05",
        serviceTimeZone: "America/Los_Angeles",
        assessedAt: new Date().toISOString(),
        chcServiceDates,
        encounters: chcSourceRows.map((row) => ({
          organizationId: row.organizationId ?? "",
          providerEntityId: row.providerEntityId ?? null,
          patientId: row.patientId ?? "",
          admissionId: row.admissionId ?? "",
          encounterId: row.encounterId,
          serviceDate: row.serviceDate,
          status: row.status ?? "",
          signedAt: row.signedAt ?? "",
          startedAt: row.startedAt ?? null,
          endedAt: row.endedAt ?? null,
          timeSource: row.timeSource ?? null,
          sourceVersion: row.sourceVersion,
        })),
      });
      expect(chcObservation).toMatchObject({
        status: "observed",
        payerEligibility: "unresolved",
        institutionalUnits: "unqualified",
        days: [{ serviceDate: "2026-11-05", actualClinicalMinutes: 90 }],
      });
      const events: string[] = [];
      const outbox: WriteOutboxPort = {
        async publish(_tx, event) {
          events.push(event.eventName);
        },
      };
      const service = buildProductionM24WriteService(
        handle.db,
        outbox,
        OPEN_CIPHER,
        coverageResolver,
        { ccnForProviderEntity: ccn.ccnFor },
        m6Reader,
        m8Encounters,
        facilityKindReader,
        {
          async residenceAt(organizationId, patientId, asOfDate) {
            return patientAddressReader.residenceAt(organizationId, patientId, asOfDate);
          },
          async residencesBetweenInTransaction(transaction, organizationId, patientId, from, to) {
            const read = patientAddressReader.residencesBetweenInTransaction;
            if (!read) throw new Error("transaction-bound M5 residence reader unavailable");
            const rows = await read(transaction, organizationId, patientId, from, to);
            return rows.flatMap((row) =>
              row.addressId ? [{ ...row, addressId: row.addressId }] : [],
            );
          },
        },
        undefined,
        () => false,
        m6Reader,
        undefined,
        undefined,
        canonicalPayerReader,
        undefined,
        electionHistoryReader,
        { readInTransaction: ircPricingEpisodeInTransaction },
        { readInTransaction: gipPricingStayInTransaction },
        { readInTransaction: readInHomeRespiteForBillingInTransaction },
      );
      const actor = { organizationId: ORG, userId: USER, roles: ["billing_manager"] } as const;
      const readEvidenceInScope = (organizationId: string, providerEntityId: string) =>
        withOrgContext(handle.db, { organizationId, userId: USER }, (tx) =>
          readMedicaidHospiceBillingEvidence(tx, {
            organizationId,
            providerEntityId,
            patientId: RHC_PATIENT,
            admissionId: RHC_ADMISSION,
            admissionVersion: 0,
            canonicalPayerId: RHC_PAYER,
            programKind: "managed_care",
            serviceState: "OR",
            serviceFrom: "2026-11-01",
            serviceTo: "2026-11-04",
            assessedAt: new Date().toISOString(),
          }),
        );
      await expect(readEvidenceInScope(ORG, randomUUID())).resolves.toMatchObject({
        status: "unresolved",
        reasonCode: "BILLING_EVIDENCE_MISSING",
      });
      await expect(
        readEvidenceInScope("22222222-2222-2222-2222-222222222222", peId),
      ).resolves.toMatchObject({
        status: "unresolved",
        reasonCode: "BILLING_EVIDENCE_MISSING",
      });
      const assemblyInput = {
        patientId: RHC_PATIENT,
        admissionId: RHC_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-11-01",
        serviceTo: "2026-11-04",
        kind: "hospice_only" as const,
      };
      const assemblyAttempts = await Promise.allSettled([
        service.assembleClaim(actor, assemblyInput),
        service.assembleClaim(actor, assemblyInput),
      ]);
      const assembledAttempts = assemblyAttempts.filter(
        (
          attempt,
        ): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof service.assembleClaim>>> =>
          attempt.status === "fulfilled",
      );
      const refusedAttempts = assemblyAttempts.filter((attempt) => attempt.status === "rejected");
      expect(
        assembledAttempts,
        `assembly refusals: ${refusedAttempts
          .map((attempt) => {
            const error = attempt.status === "rejected" ? attempt.reason : null;
            return `${error?.code ?? "unknown"}:${error?.message ?? ""}`;
          })
          .join(" | ")}`,
      ).toHaveLength(1);
      expect(refusedAttempts).toMatchObject([
        { status: "rejected", reason: { code: "MEDICAID_HOSPICE_SERVICE_RANGE_ALREADY_CLAIMED" } },
      ]);
      const claim = assembledAttempts[0]!.value;
      expect(claim.state).toBe("DRAFT");
      expect(claim.medicaidProgramKind).toBe("managed_care");
      expect(claim.canonicalPayerId).toBe(RHC_PAYER);
      const claimCountsBeforeDuplicate = await admin.query(
        `SELECT (SELECT count(*)::int FROM medicaid_claim WHERE admission_id=$1) AS claims,
                (SELECT count(*)::int FROM medicaid_claim_line WHERE medicaid_claim_id IN
                   (SELECT id FROM medicaid_claim WHERE admission_id=$1)) AS lines`,
        [RHC_ADMISSION],
      );
      await expect(
        service.assembleClaim(
          { organizationId: ORG, userId: USER, roles: ["billing_manager"] },
          {
            patientId: RHC_PATIENT,
            admissionId: RHC_ADMISSION,
            providerEntityId: peId,
            serviceFrom: "2026-11-01",
            serviceTo: "2026-11-04",
            kind: "hospice_only",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICAID_HOSPICE_SERVICE_RANGE_ALREADY_CLAIMED" });
      const claimCountsAfterDuplicate = await admin.query(
        `SELECT (SELECT count(*)::int FROM medicaid_claim WHERE admission_id=$1) AS claims,
                (SELECT count(*)::int FROM medicaid_claim_line WHERE medicaid_claim_id IN
                   (SELECT id FROM medicaid_claim WHERE admission_id=$1)) AS lines`,
        [RHC_ADMISSION],
      );
      expect(claimCountsAfterDuplicate.rows).toEqual(claimCountsBeforeDuplicate.rows);

      const lines = await admin.query(
        `SELECT id,line_number,service_date::date::text AS service_from,
                service_date_to::date::text AS service_to,units,rate_at_assembly_cents,
                state_rate_schedule_id_snapshot,payer_rate_policy_id_snapshot,charges_cents
           FROM medicaid_claim_line WHERE medicaid_claim_id=$1 ORDER BY line_number`,
        [claim.id],
      );
      expect(lines.rows).toEqual([
        expect.objectContaining({
          line_number: 1,
          service_from: "2026-11-01",
          service_to: "2026-11-02",
          units: 2,
          rate_at_assembly_cents: 12000,
          state_rate_schedule_id_snapshot: null,
          payer_rate_policy_id_snapshot: RHC_RATE_EARLY,
          charges_cents: 30000,
        }),
        expect.objectContaining({
          line_number: 2,
          service_from: "2026-11-03",
          service_to: "2026-11-04",
          units: 2,
          rate_at_assembly_cents: 13000,
          state_rate_schedule_id_snapshot: null,
          payer_rate_policy_id_snapshot: RHC_RATE_LATE,
          charges_cents: 30000,
        }),
      ]);
      const snapshots = await admin.query(
        `SELECT s.fingerprint,s.snapshot_schema_version,s.snapshot,s.payer_rate_policy_id,
                s.billing_evidence_id,l.id AS line_id
           FROM medicaid_claim_line_pricing_snapshot s
           JOIN medicaid_claim_line l ON l.id=s.medicaid_claim_line_id
          WHERE s.medicaid_claim_id=$1 ORDER BY l.line_number`,
        [claim.id],
      );
      expect(snapshots.rows).toHaveLength(2);
      expect(snapshots.rows.map((row) => row.snapshot.reimbursementEstimateCents)).toEqual([
        24000, 26000,
      ]);
      expect(snapshots.rows.map((row) => row.snapshot.billedChargeCents)).toEqual([30000, 30000]);
      expect(snapshots.rows.every((row) => row.snapshot.postingAuthorized === false)).toBe(true);
      expect(
        snapshots.rows.every(
          (row) =>
            row.snapshot.serviceLocation?.patientAddressId === RHC_ADDRESS &&
            row.snapshot.serviceLocation?.kind === "home",
        ),
      ).toBe(true);
      expect(snapshots.rows.map((row) => row.payer_rate_policy_id)).toEqual([
        RHC_RATE_EARLY,
        RHC_RATE_LATE,
      ]);
      expect(snapshots.rows.every((row) => row.billing_evidence_id === RHC_EVIDENCE)).toBe(true);
      const encounterLinks = await admin.query(
        `SELECT le.medicaid_claim_line_id,le.encounter_id,l.line_number
           FROM medicaid_claim_line_encounter le
           JOIN medicaid_claim_line l ON l.id=le.medicaid_claim_line_id
          WHERE l.medicaid_claim_id=$1 ORDER BY l.line_number`,
        [claim.id],
      );
      expect(encounterLinks.rows).toEqual([
        {
          medicaid_claim_line_id: lines.rows[0]!.id,
          encounter_id: RHC_ENCOUNTER,
          line_number: 1,
        },
      ]);
      const ownSnapshotRead = await withOrgContext(
        handle.db,
        { organizationId: ORG, userId: USER },
        (tx) =>
          tx.execute(sql`SELECT count(*)::int AS n FROM medicaid_claim_line_pricing_snapshot
            WHERE medicaid_claim_id=${claim.id}`),
      );
      expect(ownSnapshotRead.rows[0]?.n).toBe(2);
      const foreignSnapshotRead = await withOrgContext(
        handle.db,
        { organizationId: "22222222-2222-2222-2222-222222222222", userId: USER },
        (tx) =>
          tx.execute(sql`SELECT count(*)::int AS n FROM medicaid_claim_line_pricing_snapshot
            WHERE medicaid_claim_id=${claim.id}`),
      );
      expect(foreignSnapshotRead.rows[0]?.n).toBe(0);
      expect(events).not.toContain("m24.medicaid_claim.ready_for_submission");
      expect(events).not.toContain("m24.medicaid_claim.submission_requested");
      const submissions = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_submission WHERE medicaid_claim_id=$1",
        [claim.id],
      );
      expect(submissions.rows[0].n).toBe(0);

      const currentLines = await admin.query(
        `SELECT * FROM medicaid_claim_line WHERE medicaid_claim_id=$1 ORDER BY line_number`,
        [claim.id],
      );
      const payer = await admin.query("SELECT id,kind,state_code,status FROM payer WHERE id=$1", [
        RHC_PAYER,
      ]);
      expect(payer.rows[0]).toMatchObject({ id: RHC_PAYER, kind: "medicaid", state_code: "OR" });
      const serviceActor = { organizationId: ORG, userId: USER, roles: ["billing_manager"] };
      const { validationRunId } = await service.validateClaim(serviceActor, claim.id);
      const manualRule = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, validationRunId],
      );
      expect(manualRule.rows).toEqual([{ outcome: "pass" }]);
      const manualFormatRule = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_hospice_institutional_format_qualified'`,
        [ORG, validationRunId],
      );
      expect(manualFormatRule.rows).toEqual([{ outcome: "fail" }]);
      const afterManualValidation = await admin.query(
        "SELECT state FROM medicaid_claim WHERE id=$1",
        [claim.id],
      );
      expect(afterManualValidation.rows).toEqual([{ state: "FAILED_VALIDATION" }]);
      const appSnapshotUpdate = withOrgContext(
        handle.db,
        { organizationId: ORG, userId: USER },
        async (tx) =>
          tx.execute(sql`UPDATE medicaid_claim_line_pricing_snapshot
            SET fingerprint=${"0".repeat(64)} WHERE medicaid_claim_id=${claim.id}`),
      );
      // chartwarden_app holds SELECT and INSERT only on the snapshot table: the refusal is the missing UPDATE
      // privilege (42501), not an RLS or trigger error. drizzle wraps the driver error, so unwrap `cause`.
      const appSnapshotUpdateError = await appSnapshotUpdate.then(
        () => null,
        (error: unknown) => error,
      );
      expect(appSnapshotUpdateError).not.toBeNull();
      expect(
        (appSnapshotUpdateError as { cause?: unknown }).cause ?? appSnapshotUpdateError,
      ).toMatchObject({
        code: "42501",
        message: expect.stringContaining(
          "permission denied for table medicaid_claim_line_pricing_snapshot",
        ),
      });
      await expect(
        admin.query(
          `UPDATE medicaid_claim_line_pricing_snapshot SET fingerprint=$2 WHERE medicaid_claim_line_id=$1`,
          [currentLines.rows[0].id, "0".repeat(64)],
        ),
      ).rejects.toThrow(/append-only/);
      await expect(
        admin.query("UPDATE medicaid_claim_line SET charges_cents=charges_cents+1 WHERE id=$1", [
          currentLines.rows[0].id,
        ]),
      ).rejects.toThrow(/immutable/);

      const backgroundEvents: string[] = [];
      const workerDeps = {
        connection: { host: "127.0.0.1", port: 6379 },
        db: handle.db,
        coverages: m5Reader,
        admissions: m6Reader,
        canonicalPayerReader,
        electionHistoryReader,
        ircEpisodeReader: { readInTransaction: ircPricingEpisodeInTransaction },
        gipPricingStayReader: { readInTransaction: gipPricingStayInTransaction },
        inHomeRespiteEvidenceReader: {
          readInTransaction: readInHomeRespiteForBillingInTransaction,
        },
        patientAddresses: patientAddressReader,
        facilityKindReader,
        outbox: {
          async publish(_tx: unknown, event: { eventName: string }) {
            backgroundEvents.push(event.eventName);
          },
        },
      };
      const eventId = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        runMedicaidRevalidate(tx, workerDeps, {
          organizationId: ORG,
          patientId: RHC_PATIENT,
          eventId,
          eventName: "m24.medicaid_claim.revalidate_requested",
        }),
      );
      const backgroundRun = await admin.query(
        `SELECT r.id,v.outcome,c.state
           FROM medicaid_validation_run r
           JOIN medicaid_validation_result v ON v.organization_id=r.organization_id
             AND v.medicaid_validation_run_id=r.id
           JOIN medicaid_claim c ON c.id=r.medicaid_claim_id
          WHERE r.medicaid_claim_id=$1 AND r.trigger_signal_id=$2
            AND v.rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [claim.id, eventId],
      );
      expect(backgroundRun.rows).toHaveLength(1);
      expect(backgroundRun.rows[0].outcome).toBe("pass");
      expect(backgroundRun.rows[0].state).toBe("FAILED_VALIDATION");
      const backgroundFormatRule = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_hospice_institutional_format_qualified'`,
        [ORG, backgroundRun.rows[0].id],
      );
      expect(backgroundFormatRule.rows).toEqual([{ outcome: "fail" }]);
      expect(backgroundEvents).not.toContain("m24.medicaid_claim.ready_for_submission");

      // Lock order: the job takes the claim's admission row BEFORE any rate/evidence advisory lock. While another
      // transaction holds that row the job must wait at it holding no advisory lock; a rate lock taken first
      // would let a concurrent assembly (admission row, then rate lock) deadlock with it.
      const admissionHolder = new Client({ connectionString: DB_URL });
      await admissionHolder.connect();
      try {
        await admissionHolder.query("BEGIN");
        await admissionHolder.query("SELECT id FROM admission WHERE id=$1 FOR UPDATE", [
          RHC_ADMISSION,
        ]);
        const blockedJob = withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
          runMedicaidRevalidate(tx, workerDeps, {
            organizationId: ORG,
            patientId: RHC_PATIENT,
            eventId: randomUUID(),
            eventName: "m24.medicaid_claim.revalidate_requested",
          }),
        );
        let waiting = false;
        for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
          const probe = await admin.query(
            "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND pid <> pg_backend_pid()",
          );
          waiting = probe.rows[0].n > 0;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiting).toBe(true);
        const heldAdvisory = await admin.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND granted",
        );
        expect(heldAdvisory.rows[0].n).toBe(0);
        await admissionHolder.query("COMMIT");
        await blockedJob;
      } finally {
        await admissionHolder.query("ROLLBACK").catch(() => undefined);
        await admissionHolder.end();
      }

      // A second, fully synthetic M6/M24 scenario starts on Jan 1. Its seven-day claim is
      // Feb 27–Mar 5 (election days 58–64), crossing the qualified 60/61 rate-bucket boundary.
      // The real M6 reader, pricing planner, claim assembler and immutable snapshot writer are used.
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,location_id,mrn,legal_first_name,legal_last_name,
            dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,$4,'SYN-ELECT-0001','Casey','Syntheticpatient','1950-01-01','unknown','active')`,
        [RHC_BUCKET_PATIENT, ORG, peId, locationId],
      );
      await admin.query(
        `INSERT INTO patient_address
           (id,patient_id,organization_id,provider_entity_id,kind,line1,city,state,postal_code,
            country,is_primary,effective_from)
         VALUES ($1,$2,$3,$4,'home','123 Test St','Testville','OR','00000','US',true,'2026-01-01')`,
        [RHC_BUCKET_ADDRESS, RHC_BUCKET_PATIENT, ORG, peId],
      );
      await admin.query(
        `INSERT INTO patient_payer
           (id,patient_id,organization_id,provider_entity_id,location_id,payer_id,rank,coverage_kind,
            subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,$4,$5,$6,1,'medicaid','SYNTHETIC-MEMBER-BUCKET-01','2026-01-01',NULL)`,
        [RHC_BUCKET_COVERAGE, RHC_BUCKET_PATIENT, ORG, peId, locationId, RHC_PAYER],
      );
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,provider_entity_id,location_id,patient_id,status,admission_at,activated_at,
            admitted_by_physician_id,service_address_line1,service_address_city,service_address_state,
            service_address_postal_code,service_address_country)
         VALUES ($1,$2,$3,$4,$5,'active','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z',$6,
                 '123 Test St','Testville','OR','00000','US')`,
        [RHC_BUCKET_ADMISSION, ORG, peId, locationId, RHC_BUCKET_PATIENT, USER],
      );
      await admin.query(
        `INSERT INTO election_period
           (id,organization_id,admission_id,sequence_number,period_kind,effective_at,scheduled_end_at,status)
         VALUES ($1,$2,$3,1,'ninety_day','2026-01-01','2026-03-31','active')`,
        [RHC_BUCKET_ELECTION_PERIOD, ORG, RHC_BUCKET_ADMISSION],
      );
      await admin.query(
        `INSERT INTO election_statement
           (id,organization_id,provider_entity_id,location_id,election_period_id,patient_id,signer_kind,
            patient_name_at_signing,hospice_name_at_signing,curative_care_acknowledgment,
            declared_effective_date,signed_at,signature_method,status)
         VALUES ($1,$2,$3,$4,$5,$6,'patient','Casey Syntheticpatient','Synthetic Hospice',true,
                 '2026-01-01','2026-01-01','electronic_witnessed','signed')`,
        [
          RHC_BUCKET_ELECTION_STATEMENT,
          ORG,
          peId,
          locationId,
          RHC_BUCKET_ELECTION_PERIOD,
          RHC_BUCKET_PATIENT,
        ],
      );
      await admin.query(`UPDATE election_period SET election_statement_id=$2 WHERE id=$1`, [
        RHC_BUCKET_ELECTION_PERIOD,
        RHC_BUCKET_ELECTION_STATEMENT,
      ]);
      await admin.query(
        `INSERT INTO medicaid_election_history_evidence
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,election_period_id,
            coverage_from,coverage_through,completeness_status,prior_hospice_status,transfer_status,
            interruption_status,source_reference,source_version,verification_status,verified_at,
            verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'2026-01-01','2026-03-05','complete','none_confirmed',
                 'none_confirmed','none_confirmed','evidence:synthetic-election-history/complete-v1',
                 1,'verified','2026-01-02T00:00:00Z',$8,$9,1)`,
        [
          RHC_BUCKET_HISTORY_EVIDENCE,
          ORG,
          peId,
          locationId,
          RHC_BUCKET_PATIENT,
          RHC_BUCKET_ADMISSION,
          RHC_BUCKET_ELECTION_PERIOD,
          verifierId,
          RHC_SIGNER_MEMBERSHIP,
        ],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,ended_at,
            assigned_by,reason,q_code,version)
         VALUES ($1,$2,$3,'routine_home_care','ended','2026-01-01T00:00:00Z',
                 '2026-03-06T00:00:00Z',$4,'Synthetic election bucket qualification','Q5001',0)`,
        [RHC_BUCKET_LOC, ORG, RHC_BUCKET_ADMISSION, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,location_id,
            service_state,program_kind,canonical_payer_id,canonical_payer_classification_id,
            payer_snapshot,status,effective_from,effective_to,source_kind,verification_source,
            evidence_reference,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','managed_care',$8,$9,
                 jsonb_build_object('id',$8::uuid::text,'displayName','Synthetic Medicaid CCO',
                   'kind','medicaid','stateCode','OR'),
                 'verified','2026-02-27','2026-03-05','payer_confirmation',
                 'synthetic_qualification_fixture','doc:synthetic-election-history/program',
                 '2026-01-02T00:00:00Z',$10,$11,1)`,
        [
          RHC_BUCKET_ASSIGNMENT,
          ORG,
          RHC_BUCKET_PATIENT,
          RHC_BUCKET_COVERAGE,
          RHC_BUCKET_ADMISSION,
          peId,
          locationId,
          RHC_PAYER,
          RHC_CLASSIFICATION,
          verifierId,
          RHC_SIGNER_MEMBERSHIP,
        ],
      );
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,0,$6,'managed_care','OR','synthetic-locality-lineage',
                 'evidence:synthetic-election-history/locality',1,'not_required','not_applicable',
                 'evidence:synthetic-election-history/quality',1,'RHC','active_rhc_loc_calendar_day',
                 'm6_level_of_care_period','daily','0651','Q5001','local_draft_only',
                 'evidence:synthetic-election-history/coding',1,15000,
                 'evidence:synthetic-election-history/independent-charge',1,'verified',
                 '2026-02-27','2026-03-05','doc:synthetic-election-history/billing',
                 '2026-01-02T00:00:00Z',$7,$8,1)`,
        [
          RHC_BUCKET_BILLING_EVIDENCE,
          ORG,
          peId,
          RHC_BUCKET_PATIENT,
          RHC_BUCKET_ADMISSION,
          RHC_PAYER,
          verifierId,
          RHC_SIGNER_MEMBERSHIP,
        ],
      );
      for (const bucket of [
        { id: RHC_BUCKET_RATE_1_60, from: 1, to: 60, cents: 12000 },
        { id: RHC_BUCKET_RATE_61_PLUS, from: 61, to: null, cents: 14000 },
      ]) {
        await admin.query(
          `INSERT INTO medicaid_payer_rate_policy
             (id,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
              locality_code,service_category,unit_basis,bucket_from,bucket_to,election_day_basis,
              rate_cents,pricing_method,quantity_conversion_method,minimum_duration_method,
              methodology_version,rounding_mode,rounding_boundary,charge_ceiling_method,
              charge_ceiling_boundary,quality_reporting_applicability,quality_reporting_status,
              source_kind,verification_status,effective_from,effective_to,source_document_ref,
              verified_at,verified_by_membership_id,recorded_by_membership_id,version)
           VALUES ($1,$2,$3,$4,'managed_care','OR','synthetic-locality-lineage','RHC','per_day',
                   $5,$6,'current_signed_election_calendar_days_v1',$7,'per_day','daily_units',
                   'not_applicable',1,'exact_only','service_day','none','not_applicable',
                   'not_required','not_applicable','cco_contract','verified','2026-02-27',
                   '2026-03-05',$8,'2026-01-02T00:00:00Z',$9,$10,1)`,
          [
            bucket.id,
            ORG,
            peId,
            RHC_PAYER,
            bucket.from,
            bucket.to,
            bucket.cents,
            `doc:synthetic-election-history/rate-${bucket.from}`,
            verifierId,
            RHC_SIGNER_MEMBERSHIP,
          ],
        );
      }
      await expect(
        admin.query(
          `INSERT INTO medicaid_payer_rate_policy
             (id,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
              locality_code,service_category,unit_basis,bucket_from,bucket_to,election_day_basis,
              rate_cents,pricing_method,quantity_conversion_method,minimum_duration_method,
              methodology_version,rounding_mode,rounding_boundary,charge_ceiling_method,
              charge_ceiling_boundary,quality_reporting_applicability,quality_reporting_status,
              source_kind,verification_status,effective_from,effective_to,source_document_ref,
              verified_at,verified_by_membership_id,recorded_by_membership_id,version)
           SELECT $2,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
                  locality_code,service_category,unit_basis,NULL,60,'unqualified',rate_cents,pricing_method,
                  quantity_conversion_method,minimum_duration_method,methodology_version,rounding_mode,
                  rounding_boundary,charge_ceiling_method,charge_ceiling_boundary,
                  quality_reporting_applicability,quality_reporting_status,source_kind,verification_status,
                  effective_from,effective_to,'doc:synthetic-election-history/unqualified-bucket',
                  verified_at,verified_by_membership_id,recorded_by_membership_id,version
             FROM medicaid_payer_rate_policy WHERE id=$1`,
          [RHC_BUCKET_RATE_1_60, randomUUID()],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      const bucketClaim = await service.assembleClaim(actor, {
        patientId: RHC_BUCKET_PATIENT,
        admissionId: RHC_BUCKET_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-02-27",
        serviceTo: "2026-03-05",
        kind: "hospice_only",
      });
      expect(bucketClaim.state).toBe("DRAFT");
      const bucketLines = await admin.query(
        `SELECT id,line_number,service_date::date::text AS service_from,
                service_date_to::date::text AS service_to,units,rate_at_assembly_cents,charges_cents
           FROM medicaid_claim_line WHERE medicaid_claim_id=$1 ORDER BY line_number`,
        [bucketClaim.id],
      );
      expect(bucketLines.rows).toEqual([
        expect.objectContaining({
          line_number: 1,
          service_from: "2026-02-27",
          service_to: "2026-03-01",
          units: 3,
          rate_at_assembly_cents: 12000,
          charges_cents: 45000,
        }),
        expect.objectContaining({
          line_number: 2,
          service_from: "2026-03-02",
          service_to: "2026-03-05",
          units: 4,
          rate_at_assembly_cents: 14000,
          charges_cents: 60000,
        }),
      ]);
      const bucketSnapshots = await admin.query(
        `SELECT s.snapshot_schema_version,s.snapshot,s.payer_rate_policy_id
           FROM medicaid_claim_line_pricing_snapshot s
           JOIN medicaid_claim_line l ON l.id=s.medicaid_claim_line_id
          WHERE s.medicaid_claim_id=$1 ORDER BY l.line_number`,
        [bucketClaim.id],
      );
      expect(bucketSnapshots.rows).toHaveLength(2);
      expect(bucketSnapshots.rows.map((row) => row.snapshot_schema_version)).toEqual([3, 3]);
      expect(
        bucketSnapshots.rows.map((row) => [
          row.snapshot.electionDay.dayFrom,
          row.snapshot.electionDay.dayTo,
          row.snapshot.electionDay.rateBucketFrom,
          row.snapshot.electionDay.rateBucketTo,
          row.snapshot.reimbursementEstimateCents,
          row.snapshot.billedChargeCents,
          row.snapshot.postingAuthorized,
        ]),
      ).toEqual([
        [58, 60, 1, 60, 36000, 45000, false],
        [61, 64, 61, null, 56000, 60000, false],
      ]);
      expect(bucketSnapshots.rows.map((row) => row.payer_rate_policy_id)).toEqual([
        RHC_BUCKET_RATE_1_60,
        RHC_BUCKET_RATE_61_PLUS,
      ]);
      expect(events).not.toContain("m24.medicaid_claim.ready_for_submission");
      const bucketSubmissions = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_submission WHERE medicaid_claim_id=$1",
        [bucketClaim.id],
      );
      expect(bucketSubmissions.rows[0].n).toBe(0);
      const { validationRunId: bucketValidationRunId } = await service.validateClaim(
        actor,
        bucketClaim.id,
      );
      const bucketPricingValidation = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, bucketValidationRunId],
      );
      expect(bucketPricingValidation.rows).toEqual([{ outcome: "pass" }]);
      const bucketFormatValidation = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_hospice_institutional_format_qualified'`,
        [ORG, bucketValidationRunId],
      );
      expect(bucketFormatValidation.rows).toEqual([{ outcome: "fail" }]);
      const bucketRevalidationId = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        runMedicaidRevalidate(tx, workerDeps, {
          organizationId: ORG,
          patientId: RHC_BUCKET_PATIENT,
          eventId: bucketRevalidationId,
          eventName: "m24.medicaid_claim.revalidate_requested",
        }),
      );
      const bucketBackground = await admin.query(
        `SELECT v.outcome,r.id
           FROM medicaid_validation_run r
           JOIN medicaid_validation_result v ON v.organization_id=r.organization_id
             AND v.medicaid_validation_run_id=r.id
          WHERE r.medicaid_claim_id=$1 AND r.trigger_signal_id=$2
            AND v.rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [bucketClaim.id, bucketRevalidationId],
      );
      expect(bucketBackground.rows).toHaveLength(1);
      expect(bucketBackground.rows[0].outcome).toBe("pass");

      // A newly verified correction supersedes the evidence version. Revalidation must hold the
      // immutable historical snapshot rather than silently rewriting it or retaining stale trust.
      await admin.query(
        `INSERT INTO medicaid_election_history_evidence
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,election_period_id,
            coverage_from,coverage_through,completeness_status,prior_hospice_status,transfer_status,
            interruption_status,source_reference,source_version,verification_status,verified_by_membership_id,
            recorded_by_membership_id,version,supersedes_id)
         VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,'2026-01-01','2026-03-05','partial','unknown',
                 'unknown','unknown','evidence:synthetic-election-history/correction-v2',2,
                 'pending',NULL,$7,2,$8)`,
        [
          ORG,
          peId,
          locationId,
          RHC_BUCKET_PATIENT,
          RHC_BUCKET_ADMISSION,
          RHC_BUCKET_ELECTION_PERIOD,
          RHC_SIGNER_MEMBERSHIP,
          RHC_BUCKET_HISTORY_EVIDENCE,
        ],
      );
      const { validationRunId: staleHistoryRunId } = await service.validateClaim(
        actor,
        bucketClaim.id,
      );
      const staleHistoryPricing = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, staleHistoryRunId],
      );
      expect(staleHistoryPricing.rows).toHaveLength(1);
      expect(staleHistoryPricing.rows[0].outcome).toBe("fail");

      // The CHC vertical slice uses the actual M5/M6/M8/M40 readers and the production M24 preparation
      // service. Its synthetic 9-hour quantity, rate and separately sourced charges never create a claim.
      await admin.query(
        `INSERT INTO encounter
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            encounter_type,discipline,authored_by_membership_id,service_date,started_at,ended_at,
            time_source,status,signed_at,vocab_version_id)
         VALUES ($1,$2,$3,$4,$5,$6,'routine_visit','rn',$7,'2026-11-05',
                 '2026-11-05T20:00:00Z','2026-11-06T02:30:00Z','clinician','signed',
                 '2026-11-06T03:00:00Z',$8)`,
        [
          CHC_PREP_ENCOUNTER,
          ORG,
          peId,
          locationId,
          RHC_PATIENT,
          RHC_ADMISSION,
          RHC_SIGNER_MEMBERSHIP,
          NARRATIVE_VOCAB_RELEASES[0]!.id,
        ],
      );
      // This M8 source starts on the preceding local service date and crosses midnight. The owner
      // reader must select it by interval overlap so the one hour on Nov 5 is not dropped.
      await admin.query(
        `INSERT INTO encounter
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            encounter_type,discipline,authored_by_membership_id,service_date,started_at,ended_at,
            time_source,status,signed_at,vocab_version_id)
         VALUES ($1,$2,$3,$4,$5,$6,'routine_visit','rn',$7,'2026-11-04',
                 '2026-11-05T01:00:00Z','2026-11-05T09:00:00Z','clinician','signed',
                 '2026-11-05T09:30:00Z',$8)`,
        [
          CHC_PREP_CARRY_IN_ENCOUNTER,
          ORG,
          peId,
          locationId,
          RHC_PATIENT,
          RHC_ADMISSION,
          RHC_SIGNER_MEMBERSHIP,
          NARRATIVE_VOCAB_RELEASES[0]!.id,
        ],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,location_id,
            service_state,program_kind,canonical_payer_id,canonical_payer_classification_id,
            payer_snapshot,status,effective_from,effective_to,source_kind,verification_source,
            evidence_reference,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','managed_care',$8,$9,
                 jsonb_build_object('id',$8::uuid::text,'displayName','Synthetic Medicaid CCO',
                   'kind','medicaid','stateCode','OR'),
                 'verified','2026-11-05','2026-11-05','payer_confirmation',
                 'synthetic_qualification_fixture','doc:synthetic-chc/program-assignment',
                 '2026-01-01T00:00:00Z',$10,$11,1)`,
        [
          CHC_PREP_ASSIGNMENT,
          ORG,
          RHC_PATIENT,
          RHC_COVERAGE,
          RHC_ADMISSION,
          peId,
          locationId,
          RHC_PAYER,
          RHC_CLASSIFICATION,
          verifierId,
          USER,
        ],
      );
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,0,$6,'managed_care','OR','synthetic-chc-locality',
                 'evidence:synthetic-chc/locality',1,'not_required','not_applicable',
                 'evidence:synthetic-chc/quality-applicability',1,'CHC',
                 'm6_symptom_crisis_plus_signed_m8_rn_intervals_v1','m6_loc_m8_encounter','hourly',
                 NULL,NULL,'local_draft_only','evidence:synthetic-chc/local-profile',1,7000,
                 'evidence:synthetic-chc/provider-charge',1,'verified','2026-11-05','2026-11-05',
                 'doc:synthetic-chc/billing-method','2026-01-01T00:00:00Z',$7,$8,1)`,
        [CHC_PREP_EVIDENCE, ORG, peId, RHC_PATIENT, RHC_ADMISSION, RHC_PAYER, verifierId, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_payer_rate_policy
           (id,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
            locality_code,service_category,unit_basis,rate_cents,pricing_method,
            quantity_conversion_method,minimum_duration_method,minimum_clinical_minutes,
            maximum_clinical_minutes,methodology_version,rounding_mode,rounding_boundary,
            charge_ceiling_method,charge_ceiling_boundary,quality_reporting_applicability,
            quality_reporting_status,source_kind,verification_status,effective_from,effective_to,
            source_document_ref,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,'managed_care','OR','synthetic-chc-locality','CHC','per_hour',5000,
                 'per_hour','hourly_prorated_minutes','minimum_minutes',480,600,1,'exact_only',
                 'service_day','none','not_applicable','not_required','not_applicable',
                 'cco_contract','verified','2026-11-05','2026-11-05','doc:synthetic-chc/hourly-rate',
                 '2026-01-01T00:00:00Z',$5,$6,1)`,
        [CHC_PREP_RATE, ORG, peId, RHC_PAYER, verifierId, USER],
      );

      const encounterStore = createDrizzleEncounterReaderStore(handle.db, {
        foundationSites: buildFoundationSiteReader(),
      });
      if (!encounterStore.chcClinicalIntervalsInTransaction) {
        throw new Error("M8 transaction-bound CHC interval reader is unavailable");
      }
      const chcPreparationService = createChcPricingPreparationService({
        db: handle.db,
        coverage: coverageResolver,
        admissions: m6Reader,
        encounters: {
          chcClinicalIntervalsInTransaction:
            encounterStore.chcClinicalIntervalsInTransaction.bind(encounterStore),
        },
        residences: patientAddressReader,
        canonicalPayer: canonicalPayerReader,
        // The evidence rows are inserted by this live fixture immediately before preparation. Use the
        // current assessment clock so the point-in-time lineage reader does not see them as future facts.
        now: () => new Date(),
      });
      const chcActor = {
        organizationId: ORG,
        userId: USER,
        membershipId: RHC_SIGNER_MEMBERSHIP,
        providerEntityIds: [peId],
        roles: ["billing_manager"],
      };
      const claimCountBeforeChc = await admin.query(
        "SELECT count(*)::int AS count FROM medicaid_claim WHERE organization_id=$1",
        [ORG],
      );
      const chcInput = {
        patientId: RHC_PATIENT,
        admissionId: RHC_ADMISSION,
        providerEntityId: peId,
        serviceDate: "2026-11-05",
      };
      const [chcPreparation, concurrentChcPreparation] = await Promise.all([
        chcPreparationService.prepare(chcActor, chcInput),
        chcPreparationService.prepare(chcActor, chcInput),
      ]);
      expect(concurrentChcPreparation).toMatchObject({
        id: chcPreparation.id,
        preparationId: chcPreparation.preparationId,
        version: 1,
      });
      expect(chcPreparation).toMatchObject({
        serviceDate: "2026-11-05",
        observedMinutes: 540,
        qualifiedMinutes: 540,
        reimbursementHours: 9,
        rateCentsPerHour: 5000,
        estimatedReimbursementCents: 45000,
        billedChargeCents: 63000,
        institutionalUnits: "unqualified",
        institutionalFormatQualified: false,
        verification: { status: "current", version: 1 },
      });
      const storedChc = await admin.query(
        `SELECT version,fingerprint,snapshot,rate_policy_id,billing_evidence_id
           FROM medicaid_chc_pricing_preparation WHERE id=$1`,
        [chcPreparation.id],
      );
      expect(storedChc.rows).toHaveLength(1);
      expect(storedChc.rows[0]).toMatchObject({
        version: 1,
        rate_policy_id: CHC_PREP_RATE,
        billing_evidence_id: CHC_PREP_EVIDENCE,
        snapshot: {
          profile: "home_chc_hourly_local_v1",
          observedMinutes: 540,
          qualifiedMinutes: 540,
          rateCentsPerHour: 5000,
          baseReimbursementCents: 45000,
          estimatedReimbursementCents: 45000,
          billedChargeCentsPerHour: 7000,
          billedChargeCents: 63000,
          institutionalUnits: "unqualified",
          institutionalFormatQualified: false,
          postingAuthorized: false,
          serviceTimeZone: "America/Los_Angeles",
        },
      });
      const currentChcVerification = await chcPreparationService.verify(
        chcActor,
        chcPreparation.id,
      );
      expect(currentChcVerification).toMatchObject({
        status: "current",
        preparationId: chcPreparation.preparationId,
        version: 1,
      });

      const chcReadPredicate = buildM24AbacPredicates({
        resolver: buildDrizzleM24AbacResolver(handle.db),
        isInCaseload: async (query) => query.patientId === RHC_PATIENT,
      }).medicaid_chc_pricing_preparation_in_scope!;
      const chcReadContext: AbacContext = {
        organizationId: ORG,
        userId: USER,
        roles: ["billing_manager"],
        providerEntityIds: [peId],
        locationIds: [],
        attributes: {},
      };
      await expect(
        chcReadPredicate(chcReadContext, {
          medicaidChcPricingPreparationId: chcPreparation.id,
        }),
      ).resolves.toBe(true);
      await expect(
        chcReadPredicate(
          { ...chcReadContext, providerEntityIds: [] },
          { medicaidChcPricingPreparationId: chcPreparation.id },
        ),
      ).resolves.toBe(false);
      await expect(
        chcReadPredicate(chcReadContext, {
          medicaidChcPricingPreparationId: randomUUID(),
        }),
      ).resolves.toBe(false);

      const repeatedChcPreparation = await chcPreparationService.prepare(chcActor, {
        patientId: RHC_PATIENT,
        admissionId: RHC_ADMISSION,
        providerEntityId: peId,
        serviceDate: "2026-11-05",
      });
      expect(repeatedChcPreparation).toMatchObject({ id: chcPreparation.id, version: 1 });
      // A uuid is valid in either case: an uppercase id is the same preparation, not a refusal.
      expect(
        await chcPreparationService.prepare(chcActor, {
          patientId: RHC_PATIENT.toUpperCase(),
          admissionId: RHC_ADMISSION.toUpperCase(),
          providerEntityId: peId.toUpperCase(),
          serviceDate: "2026-11-05",
        }),
      ).toMatchObject({ id: chcPreparation.id, version: 1 });
      // Refusals carry a stable code and write nothing.
      const refusedPreparation = (
        actor: Omit<typeof chcActor, "membershipId"> & { membershipId?: string | null },
        input: typeof chcInput,
      ) => chcPreparationService.prepare(actor, input);
      await expect(
        refusedPreparation({ ...chcActor, providerEntityIds: [] }, chcInput),
      ).rejects.toMatchObject({ code: "CHC_PROVIDER_SCOPE_DENIED", statusCode: 409 });
      await expect(
        refusedPreparation(chcActor, { ...chcInput, serviceDate: "2026-02-30" }),
      ).rejects.toMatchObject({ code: "CHC_SERVICE_DATE_INVALID", statusCode: 409 });
      await expect(
        refusedPreparation(chcActor, { ...chcInput, admissionId: randomUUID() }),
      ).rejects.toMatchObject({ code: "CHC_ADMISSION_IDENTITY_MISMATCH", statusCode: 409 });
      await expect(
        refusedPreparation({ ...chcActor, membershipId: null }, chcInput),
      ).rejects.toMatchObject({ code: "CHC_ACTOR_MEMBERSHIP_REQUIRED", statusCode: 403 });
      const unchangedChcRowCount = await admin.query(
        "SELECT count(*)::int AS count FROM medicaid_chc_pricing_preparation WHERE preparation_id=$1",
        [chcPreparation.preparationId],
      );
      expect(unchangedChcRowCount.rows[0].count).toBe(1);

      let backgroundChcResults: readonly unknown[] = [];
      const workerWithChcPreparation = {
        ...workerDeps,
        chcPricingPreparations: {
          revalidationScopesInTransaction: chcPreparationService.revalidationScopesInTransaction,
          async revalidatePatientInTransaction(
            transaction: unknown,
            organizationId: string,
            patientId: string,
            recordIds: readonly string[],
          ) {
            const results = await chcPreparationService.revalidatePatientInTransaction(
              transaction,
              organizationId,
              patientId,
              recordIds,
            );
            backgroundChcResults = results;
            return results;
          },
        },
      };
      const chcBackgroundEvent = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        runMedicaidRevalidate(tx, workerWithChcPreparation, {
          organizationId: ORG,
          patientId: RHC_PATIENT,
          eventId: chcBackgroundEvent,
          eventName: "m24.medicaid_claim.revalidate_requested",
        }),
      );
      expect(backgroundChcResults).toContainEqual({
        id: chcPreparation.id,
        verification: expect.objectContaining({ status: "current", version: 1 }),
      });
      expect(backgroundEvents).not.toContain("m24.medicaid_claim.ready_for_submission");

      // Lock order with the CHC pass bound: validateClaim takes the claim row, then the admission row. The job must
      // wait at the claim rows holding neither the admission row nor any advisory lock; if its CHC pass ran first it
      // would hold the admission and the rate and evidence scopes while a validation waits for them (a 40P01 cycle).
      const claimHolder = new Client({ connectionString: DB_URL });
      await claimHolder.connect();
      try {
        await claimHolder.query("BEGIN");
        await claimHolder.query("SELECT id FROM medicaid_claim WHERE id=$1 FOR UPDATE", [claim.id]);
        const blockedChcJob = withOrgContext(
          handle.db,
          { organizationId: ORG, userId: USER },
          (tx) =>
            runMedicaidRevalidate(tx, workerWithChcPreparation, {
              organizationId: ORG,
              patientId: RHC_PATIENT,
              eventId: randomUUID(),
              eventName: "m24.medicaid_claim.revalidate_requested",
            }),
        );
        let claimLockWaiting = false;
        for (let attempt = 0; attempt < 100 && !claimLockWaiting; attempt += 1) {
          const probe = await admin.query(
            "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND pid <> pg_backend_pid()",
          );
          claimLockWaiting = probe.rows[0].n > 0;
          if (!claimLockWaiting) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(claimLockWaiting).toBe(true);
        const advisoryWhileWaiting = await admin.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND granted",
        );
        expect(advisoryWhileWaiting.rows[0].n).toBe(0);
        // NOWAIT: it refuses (55P03) if the job already holds the admission row.
        await admin.query("BEGIN");
        try {
          await admin.query("SELECT id FROM admission WHERE id=$1 FOR UPDATE NOWAIT", [
            RHC_ADMISSION,
          ]);
        } finally {
          await admin.query("ROLLBACK");
        }
        await claimHolder.query("COMMIT");
        await blockedChcJob;
      } finally {
        await claimHolder.query("ROLLBACK").catch(() => undefined);
        await claimHolder.end();
      }

      await expect(
        admin.query("UPDATE medicaid_chc_pricing_preparation SET version=2 WHERE id=$1", [
          chcPreparation.id,
        ]),
      ).rejects.toThrow(/append-only/);
      // Simulate a privileged administrator bypassing ordinary triggers while leaving the old hash
      // untouched. An idempotent prepare must verify the stored bytes before returning their amounts.
      await admin.query("BEGIN");
      try {
        await admin.query(
          "ALTER TABLE medicaid_chc_pricing_preparation DISABLE TRIGGER trg_medicaid_chc_pricing_preparation_append_only",
        );
        await admin.query(
          `UPDATE medicaid_chc_pricing_preparation
              SET snapshot=jsonb_set(snapshot,'{estimatedReimbursementCents}','45001'::jsonb,false)
            WHERE id=$1`,
          [chcPreparation.id],
        );
        await admin.query(
          "ALTER TABLE medicaid_chc_pricing_preparation ENABLE TRIGGER trg_medicaid_chc_pricing_preparation_append_only",
        );
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
      const repairedChcPreparation = await chcPreparationService.prepare(chcActor, {
        patientId: RHC_PATIENT,
        admissionId: RHC_ADMISSION,
        providerEntityId: peId,
        serviceDate: "2026-11-05",
      });
      expect(repairedChcPreparation).toMatchObject({
        id: expect.any(String),
        version: 2,
        estimatedReimbursementCents: 45000,
        verification: { status: "current" },
      });
      const chcVersions = await admin.query(
        `SELECT version,snapshot->>'estimatedReimbursementCents' AS estimate
           FROM medicaid_chc_pricing_preparation WHERE preparation_id=$1 ORDER BY version`,
        [chcPreparation.preparationId],
      );
      expect(chcVersions.rows).toEqual([
        { version: 1, estimate: "45001" },
        { version: 2, estimate: "45000" },
      ]);
      await admin.query("UPDATE encounter SET version=version+1 WHERE id=$1", [CHC_PREP_ENCOUNTER]);
      expect(await chcPreparationService.verify(chcActor, repairedChcPreparation.id)).toMatchObject(
        {
          status: "stale",
          reasonCode: "CHC_PRICING_SNAPSHOT_STALE",
        },
      );
      const refreshedChcPreparation = await chcPreparationService.prepare(chcActor, {
        patientId: RHC_PATIENT,
        admissionId: RHC_ADMISSION,
        providerEntityId: peId,
        serviceDate: "2026-11-05",
      });
      expect(refreshedChcPreparation).toMatchObject({
        version: 3,
        estimatedReimbursementCents: 45000,
        verification: { status: "current" },
      });
      const claimCountAfterChc = await admin.query(
        "SELECT count(*)::int AS count FROM medicaid_claim WHERE organization_id=$1",
        [ORG],
      );
      expect(claimCountAfterChc.rows[0].count).toBe(claimCountBeforeChc.rows[0].count);
      const chcSubmissions = await admin.query(
        "SELECT count(*)::int AS count FROM medicaid_submission WHERE organization_id=$1",
        [ORG],
      );
      expect(chcSubmissions.rows[0].count).toBe(0);

      // A privileged fixture writes a structurally valid, correctly fingerprinted but financially
      // false version. Source-grounded verification—not hash validity—must hold it and redact money.
      // The forgery is the CURRENT version's snapshot with only the amounts changed: the encounter, evidence and
      // rate facts are all still current, and the current version verifies as current first, so the amounts are
      // what it is held for.
      expect(
        await chcPreparationService.verify(chcActor, refreshedChcPreparation.id),
      ).toMatchObject({ status: "current", version: 3 });
      const currentChcRow = await admin.query(
        "SELECT snapshot FROM medicaid_chc_pricing_preparation WHERE id=$1",
        [refreshedChcPreparation.id],
      );
      const forgedPreparationId = randomUUID();
      const forgedChcSnapshot = {
        ...currentChcRow.rows[0].snapshot,
        preparationId: chcPreparation.preparationId,
        preparationVersion: 4,
        estimatedReimbursementCents: 45001,
        baseReimbursementCents: 45001,
      } as Record<string, unknown>;
      const {
        assessedAt: _assessedAt,
        integrityFingerprint: _oldFingerprint,
        ...forgedMaterial
      } = forgedChcSnapshot;
      const forgedFingerprint = pricingSnapshotFingerprint(
        JSON.parse(canonicalPricingSnapshotJson(forgedMaterial)) as unknown,
      );
      const finalForgedSnapshot = {
        ...forgedChcSnapshot,
        integrityFingerprint: forgedFingerprint,
      };
      await admin.query(
        `INSERT INTO medicaid_chc_pricing_preparation
           (id,preparation_id,organization_id,provider_entity_id,patient_id,admission_id,
            service_date,version,rate_policy_id,billing_evidence_id,assessed_at,fingerprint,
            snapshot,created_by_membership_id)
         SELECT $1,preparation_id,organization_id,provider_entity_id,patient_id,admission_id,
                service_date,4,rate_policy_id,billing_evidence_id,assessed_at,$2,$3::jsonb,
                created_by_membership_id
           FROM medicaid_chc_pricing_preparation WHERE id=$4`,
        [
          forgedPreparationId,
          forgedFingerprint,
          JSON.stringify(finalForgedSnapshot),
          refreshedChcPreparation.id,
        ],
      );
      const forgedCheck = await chcPreparationService.verify(chcActor, forgedPreparationId);
      expect(forgedCheck).toMatchObject({
        status: "stale",
        reasonCode: "CHC_PRICING_SNAPSHOT_STALE",
      });
      const forgedRead = await chcPreparationService.read(chcActor, forgedPreparationId);
      expect(forgedRead).toMatchObject({
        verification: { status: "stale" },
        observedMinutes: null,
        qualifiedMinutes: null,
        estimatedReimbursementCents: null,
        billedChargeCents: null,
      });

      expect(
        await chcPreparationService.verify(chcActor, refreshedChcPreparation.id),
      ).toMatchObject({
        status: "current",
      });
      const correctedBillingEvidenceId = randomUUID();
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,supersedes_id,version,created_at)
         SELECT $2,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
                canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
                locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
                quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
                quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
                coding_evidence_reference,coding_evidence_version,7001,
                'evidence:synthetic-chc/provider-charge-v2',2,verification_status,effective_from,
                effective_to,'doc:synthetic-chc/billing-method-v2',now(),$3,
                recorded_by_membership_id,id,version+1,now()
           FROM medicaid_hospice_billing_evidence WHERE id=$1`,
        [CHC_PREP_EVIDENCE, correctedBillingEvidenceId, verifierId],
      );
      expect(
        await chcPreparationService.verify(chcActor, refreshedChcPreparation.id),
      ).toMatchObject({
        status: "stale",
        reasonCode: "CHC_PRICING_SNAPSHOT_STALE",
      });
      expect(await chcPreparationService.read(chcActor, refreshedChcPreparation.id)).toMatchObject({
        verification: { status: "stale" },
        estimatedReimbursementCents: null,
        billedChargeCents: null,
      });

      // A rate correction: the lineage keeps the superseded predecessor, and (equal effective date, lower id) it
      // sorts first. Only the head may be selected, so the next preparation prices at the corrected rate instead of
      // failing on the predecessor's identity.
      await admin.query(
        `INSERT INTO medicaid_payer_rate_policy
           (id,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
            locality_code,service_category,unit_basis,rate_cents,pricing_method,
            quantity_conversion_method,minimum_duration_method,minimum_clinical_minutes,
            maximum_clinical_minutes,methodology_version,rounding_mode,rounding_boundary,
            charge_ceiling_method,charge_ceiling_boundary,quality_reporting_applicability,
            quality_reporting_status,source_kind,verification_status,effective_from,effective_to,
            source_document_ref,verified_at,verified_by_membership_id,recorded_by_membership_id,
            version,supersedes_id)
         SELECT $2,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
                locality_code,service_category,unit_basis,5500,pricing_method,
                quantity_conversion_method,minimum_duration_method,minimum_clinical_minutes,
                maximum_clinical_minutes,methodology_version,rounding_mode,rounding_boundary,
                charge_ceiling_method,charge_ceiling_boundary,quality_reporting_applicability,
                quality_reporting_status,source_kind,verification_status,effective_from,effective_to,
                'doc:synthetic-chc/hourly-rate-v2',now(),$3,recorded_by_membership_id,version+1,id
           FROM medicaid_payer_rate_policy WHERE id=$1`,
        [CHC_PREP_RATE, CHC_PREP_RATE_V2, verifierId],
      );
      const correctedRatePreparation = await chcPreparationService.prepare(chcActor, chcInput);
      expect(correctedRatePreparation).toMatchObject({
        rateCentsPerHour: 5500,
        estimatedReimbursementCents: 49500,
        billedChargeCents: 63009,
        verification: { status: "current" },
      });
      const correctedRateRow = await admin.query(
        "SELECT snapshot->>'ratePolicyId' AS rate, snapshot->>'ratePolicyVersion' AS version FROM medicaid_chc_pricing_preparation WHERE id=$1",
        [correctedRatePreparation.id],
      );
      expect(correctedRateRow.rows[0]).toEqual({ rate: CHC_PREP_RATE_V2, version: "2" });

      // A separate, synthetic admission proves the facility profile through the same M5/M40 owner
      // readers, rate engine, transaction-bound assembly service, line writer, and snapshot guard.
      await admin.query(`INSERT INTO facility (id,kind,name) VALUES ($1,'alf','Synthetic ALF')`, [
        ALF_RHC_FACILITY,
      ]);
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,location_id,mrn,legal_first_name,legal_last_name,
            dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,$4,'SYN-ALF-RHC-01','Morgan','Syntheticpatient',
                 '1952-02-02','unknown','active')`,
        [ALF_RHC_PATIENT, ORG, peId, locationId],
      );
      await admin.query(
        `INSERT INTO patient_address
           (id,patient_id,organization_id,provider_entity_id,kind,line1,city,state,postal_code,
            country,is_primary,effective_from,effective_to,facility_id)
         VALUES ($1,$2,$3,$4,'facility','123 Test St','Testville','OR','00000','US',true,
                 '2026-11-01','2026-11-04',$5)`,
        [ALF_RHC_ADDRESS, ALF_RHC_PATIENT, ORG, peId, ALF_RHC_FACILITY],
      );
      await admin.query(
        `INSERT INTO patient_payer
           (id,patient_id,organization_id,provider_entity_id,location_id,payer_id,rank,coverage_kind,
            subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,$4,$5,$6,1,'medicaid','SYNTHETIC-MEMBER-ALF-01','2026-01-01',NULL)`,
        [ALF_RHC_COVERAGE, ALF_RHC_PATIENT, ORG, peId, locationId, RHC_PAYER],
      );
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,provider_entity_id,location_id,patient_id,status,admission_at,activated_at,
            admitted_by_physician_id,service_address_line1,service_address_city,service_address_state,
            service_address_postal_code,service_address_country)
         VALUES ($1,$2,$3,$4,$5,'active','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z',$6,
                 '123 Test St','Testville','OR','00000','US')`,
        [ALF_RHC_ADMISSION, ORG, peId, locationId, ALF_RHC_PATIENT, USER],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,ended_at,
            assigned_by,reason,q_code,version)
         VALUES ($1,$2,$3,'routine_home_care','ended','2026-11-01T00:00:00Z',
                 '2026-11-05T00:00:00Z',$4,'Synthetic ALF RHC qualification','Q5002',0)`,
        [ALF_RHC_LOC, ORG, ALF_RHC_ADMISSION, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,location_id,
            service_state,program_kind,canonical_payer_id,canonical_payer_classification_id,
            payer_snapshot,status,effective_from,effective_to,source_kind,verification_source,
            evidence_reference,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','managed_care',$8,$9,
                 jsonb_build_object('id',$8::uuid::text,'displayName','Synthetic Medicaid CCO',
                   'kind','medicaid','stateCode','OR'),
                 'verified','2026-11-01','2026-11-04','payer_confirmation',
                 'synthetic_qualification_fixture','doc:synthetic-alf/program-assignment',
                 '2026-01-01T00:00:00Z',$10,$11,1)`,
        [
          ALF_RHC_ASSIGNMENT,
          ORG,
          ALF_RHC_PATIENT,
          ALF_RHC_COVERAGE,
          ALF_RHC_ADMISSION,
          peId,
          locationId,
          RHC_PAYER,
          RHC_CLASSIFICATION,
          verifierId,
          USER,
        ],
      );
      const insertAlfBillingEvidence = async (input: {
        id: string;
        from: string;
        to: string;
        chargeCents: number;
        evidenceSuffix: string;
      }) => {
        await admin.query(
          `INSERT INTO medicaid_hospice_billing_evidence
             (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
              canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
              locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
              quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
              quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
              coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
              charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
              effective_to,source_document_reference,verified_at,verified_by_membership_id,
              recorded_by_membership_id,version)
           VALUES ($1,$2,$3,$4,$5,0,$6,'managed_care','OR','synthetic-locality-lineage',
                   'evidence:synthetic-alf/locality',1,'not_required','not_applicable',
                   'evidence:synthetic-alf/quality',1,'RHC','active_rhc_loc_calendar_day',
                   'm6_level_of_care_period','daily','0651','Q5002','local_draft_only',
                   'evidence:synthetic-alf/coding',1,$7,
                   'evidence:synthetic-alf/charge-${input.evidenceSuffix}',1,'verified',$8,$9,
                   'doc:synthetic-alf/billing-${input.evidenceSuffix}',
                   '2026-01-01T00:00:00Z',$10,$11,1)`,
          [
            input.id,
            ORG,
            peId,
            ALF_RHC_PATIENT,
            ALF_RHC_ADMISSION,
            RHC_PAYER,
            input.chargeCents,
            input.from,
            input.to,
            verifierId,
            USER,
          ],
        );
      };
      await insertAlfBillingEvidence({
        id: ALF_RHC_EVIDENCE_EARLY,
        from: "2026-11-01",
        to: "2026-11-02",
        chargeCents: 16000,
        evidenceSuffix: "early",
      });
      await insertAlfBillingEvidence({
        id: ALF_RHC_EVIDENCE_LATE,
        from: "2026-11-03",
        to: "2026-11-04",
        chargeCents: 17000,
        evidenceSuffix: "late",
      });
      const alfClaimInput = {
        patientId: ALF_RHC_PATIENT,
        admissionId: ALF_RHC_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-11-01",
        serviceTo: "2026-11-04",
        kind: "hospice_only" as const,
      };
      await admin.query("UPDATE facility SET kind='other' WHERE id=$1", [ALF_RHC_FACILITY]);
      await expectUnpricedAssembly(
        () => service.assembleClaim(actor, alfClaimInput),
        /rhc q5002 requires assisted living/,
      );
      await admin.query("UPDATE facility SET kind='alf' WHERE id=$1", [ALF_RHC_FACILITY]);
      await admin.query("UPDATE facility SET status='deactivated' WHERE id=$1", [ALF_RHC_FACILITY]);
      await expectUnpricedAssembly(
        () => service.assembleClaim(actor, alfClaimInput),
        /rhc facility kind unresolved/,
      );
      await admin.query("UPDATE facility SET status='active' WHERE id=$1", [ALF_RHC_FACILITY]);
      // A merged facility: M40's locked reader answers with the SURVIVOR's identity, but M24 prices only
      // the facility the residence names, so the planner and the snapshot trigger both refuse it.
      const alfSurvivor = randomUUID();
      await admin.query(
        `INSERT INTO facility (id,kind,name) VALUES ($1,'alf','Synthetic ALF survivor')`,
        [alfSurvivor],
      );
      await admin.query("UPDATE facility SET status='merged', merged_into_id=$2 WHERE id=$1", [
        ALF_RHC_FACILITY,
        alfSurvivor,
      ]);
      const mergedRead = await admin.query(
        `SELECT requested_facility_id, resolved_facility_id, facility_kind, facility_status
           FROM m40_facility_kind_for_ids_locked(jsonb_build_array($1::text))`,
        [ALF_RHC_FACILITY],
      );
      expect(mergedRead.rows).toEqual([
        {
          requested_facility_id: ALF_RHC_FACILITY,
          resolved_facility_id: alfSurvivor,
          facility_kind: "alf",
          facility_status: "active",
        },
      ]);
      await expectUnpricedAssembly(
        () => service.assembleClaim(actor, alfClaimInput),
        /rhc facility kind unresolved/,
      );
      await admin.query("UPDATE facility SET status='active', merged_into_id=NULL WHERE id=$1", [
        ALF_RHC_FACILITY,
      ]);
      // The locked reader is a lock-only capability: no PUBLIC execute, no write on canonical rows,
      // and a malformed or oversized request is refused with its own message.
      const readerAcl = await admin.query(
        `SELECT has_function_privilege('chartwarden_app', 'm40_facility_kind_for_ids_locked(jsonb)', 'EXECUTE') AS app_execute,
                has_function_privilege('public', 'm40_facility_kind_for_ids_locked(jsonb)', 'EXECUTE') AS public_execute,
                has_table_privilege('chartwarden_app', 'facility', 'UPDATE') AS app_update`,
      );
      expect(readerAcl.rows).toEqual([
        { app_execute: true, public_execute: false, app_update: false },
      ]);
      await expect(
        admin.query(`SELECT * FROM m40_facility_kind_for_ids_locked('{}'::jsonb)`),
      ).rejects.toThrow(/M40_FACILITY_KIND_READ_INPUT_INVALID/);
      await expect(
        admin.query(`SELECT * FROM m40_facility_kind_for_ids_locked('["not-a-uuid"]'::jsonb)`),
      ).rejects.toThrow(/M40_FACILITY_KIND_READ_INPUT_INVALID/);
      await expect(
        admin.query(
          `SELECT * FROM m40_facility_kind_for_ids_locked(
             (SELECT jsonb_agg(gen_random_uuid()::text) FROM generate_series(1, 501)))`,
        ),
      ).rejects.toThrow(/M40_FACILITY_KIND_READ_LIMIT_EXCEEDED/);
      await admin.query("UPDATE patient_address SET effective_to='2026-11-01' WHERE id=$1", [
        ALF_RHC_ADDRESS,
      ]);
      await expectUnpricedAssembly(() =>
        service.assembleClaim(actor, { ...alfClaimInput, serviceFrom: "2026-11-02" }),
      );
      // The residence outlives the claimed days (it is closed at 2026-11-04 only after the draft exists).
      await admin.query("UPDATE patient_address SET effective_to='2026-11-30' WHERE id=$1", [
        ALF_RHC_ADDRESS,
      ]);
      const facilityDraft = await service.assembleClaim(actor, {
        ...alfClaimInput,
      });
      expect(facilityDraft.state).toBe("DRAFT");
      const alfLines = await admin.query(
        `SELECT id,line_number,service_date::date::text AS service_from,
                service_date_to::date::text AS service_to,units,q_code,rate_at_assembly_cents,
                charges_cents
           FROM medicaid_claim_line WHERE medicaid_claim_id=$1 ORDER BY line_number`,
        [facilityDraft.id],
      );
      expect(alfLines.rows).toEqual([
        expect.objectContaining({
          line_number: 1,
          service_from: "2026-11-01",
          service_to: "2026-11-02",
          units: 2,
          q_code: "Q5002",
          rate_at_assembly_cents: 12000,
          charges_cents: 32000,
        }),
        expect.objectContaining({
          line_number: 2,
          service_from: "2026-11-03",
          service_to: "2026-11-04",
          units: 2,
          q_code: "Q5002",
          rate_at_assembly_cents: 13000,
          charges_cents: 34000,
        }),
      ]);
      const alfSnapshots = await admin.query(
        `SELECT snapshot_schema_version,snapshot,billing_evidence_id,payer_rate_policy_id
           FROM medicaid_claim_line_pricing_snapshot
          WHERE medicaid_claim_id=$1 ORDER BY snapshot->>'serviceFrom'`,
        [facilityDraft.id],
      );
      expect(alfSnapshots.rows).toHaveLength(2);
      expect(alfSnapshots.rows.map((row) => row.snapshot_schema_version)).toEqual([2, 2]);
      expect(alfSnapshots.rows.map((row) => row.billing_evidence_id)).toEqual([
        ALF_RHC_EVIDENCE_EARLY,
        ALF_RHC_EVIDENCE_LATE,
      ]);
      expect(alfSnapshots.rows.map((row) => row.snapshot.billingEvidenceVersion)).toEqual([1, 1]);
      expect(alfSnapshots.rows.map((row) => row.payer_rate_policy_id)).toEqual([
        RHC_RATE_EARLY,
        RHC_RATE_LATE,
      ]);
      expect(alfSnapshots.rows.map((row) => row.snapshot.reimbursementEstimateCents)).toEqual([
        24000, 26000,
      ]);
      expect(alfSnapshots.rows.map((row) => row.snapshot.billedChargeCents)).toEqual([
        32000, 34000,
      ]);
      expect(
        alfSnapshots.rows.every(
          (row) =>
            row.snapshot.schemaVersion === 2 &&
            row.snapshot.localBillingProfile === "rhc_assisted_living_q5002_daily_v1" &&
            row.snapshot.serviceLocation.facilityId === ALF_RHC_FACILITY &&
            row.snapshot.serviceLocation.facilityKind === "alf",
        ),
      ).toBe(true);
      const { validationRunId: alfValidationRunId } = await service.validateClaim(
        serviceActor,
        facilityDraft.id,
      );
      const alfManualRules = await admin.query(
        `SELECT rule_key,outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key IN ('medicaid_payer_rate_policy_snapshot_verified',
                             'medicaid_hospice_institutional_format_qualified')
          ORDER BY rule_key`,
        [ORG, alfValidationRunId],
      );
      expect(alfManualRules.rows).toEqual([
        { rule_key: "medicaid_hospice_institutional_format_qualified", outcome: "fail" },
        { rule_key: "medicaid_payer_rate_policy_snapshot_verified", outcome: "pass" },
      ]);
      // A move-out after the claimed days closes the open residence row. No claimed day changed, so the
      // stored snapshot (bound to the claimed days only) must still verify.
      await admin.query("UPDATE patient_address SET effective_to='2026-11-04' WHERE id=$1", [
        ALF_RHC_ADDRESS,
      ]);
      const { validationRunId: movedOutRunId } = await service.validateClaim(
        serviceActor,
        facilityDraft.id,
      );
      const movedOutRule = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, movedOutRunId],
      );
      expect(movedOutRule.rows).toEqual([{ outcome: "pass" }]);
      await admin.query("UPDATE facility SET kind='other' WHERE id=$1", [ALF_RHC_FACILITY]);
      const { validationRunId: staleFacilityRunId } = await service.validateClaim(
        serviceActor,
        facilityDraft.id,
      );
      const staleFacilityPricing = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, staleFacilityRunId],
      );
      expect(staleFacilityPricing.rows).toEqual([{ outcome: "fail" }]);
      await admin.query("UPDATE facility SET kind='alf' WHERE id=$1", [ALF_RHC_FACILITY]);
      const alfBackgroundEvent = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        runMedicaidRevalidate(
          tx,
          { ...workerDeps, facilityKindReader },
          {
            organizationId: ORG,
            patientId: ALF_RHC_PATIENT,
            eventId: alfBackgroundEvent,
            eventName: "m24.medicaid_claim.revalidate_requested",
          },
        ),
      );
      const alfBackgroundRule = await admin.query(
        `SELECT result.outcome FROM medicaid_validation_run run
          JOIN medicaid_validation_result result ON result.organization_id=run.organization_id
            AND result.medicaid_validation_run_id=run.id
          WHERE run.medicaid_claim_id=$1 AND run.trigger_signal_id=$2
            AND result.rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [facilityDraft.id, alfBackgroundEvent],
      );
      expect(alfBackgroundRule.rows).toEqual([{ outcome: "pass" }]);
      expect(events).not.toContain("m24.medicaid_claim.ready_for_submission");

      // Reuse the qualified synthetic daily path for the previously skipped cadence race. Both
      // requests have complete persisted M5/M6/M24/M40 evidence, distinct adjacent service windows,
      // and share the actual locked M6 admission row.
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,location_id,mrn,legal_first_name,legal_last_name,
            dob,sex_assigned_at_birth,status)
         SELECT $1,organization_id,provider_entity_id,location_id,'SYN-ALF-CAD-01','Casey',
                'Cadence Testpatient','1954-03-03','unknown','active'
           FROM patient WHERE id=$2`,
        [ALF_CADENCE_PATIENT, ALF_RHC_PATIENT],
      );
      await admin.query(
        `INSERT INTO patient_address
           (id,patient_id,organization_id,provider_entity_id,kind,line1,city,state,postal_code,
            country,is_primary,effective_from,effective_to,facility_id)
         SELECT $1,$2,organization_id,provider_entity_id,'facility',line1,city,state,postal_code,
                country,true,'2026-11-01','2026-11-04',facility_id
           FROM patient_address WHERE id=$3`,
        [ALF_CADENCE_ADDRESS, ALF_CADENCE_PATIENT, ALF_RHC_ADDRESS],
      );
      await admin.query(
        `INSERT INTO patient_payer
           (id,patient_id,organization_id,provider_entity_id,location_id,payer_id,rank,coverage_kind,
            subscriber_id,effective_from,effective_to)
         SELECT $1,$2,organization_id,provider_entity_id,location_id,payer_id,1,'medicaid',
                'SYNTHETIC-MEMBER-ALF-CAD-01','2026-01-01',NULL
           FROM patient_payer WHERE id=$3`,
        [ALF_CADENCE_COVERAGE, ALF_CADENCE_PATIENT, ALF_RHC_COVERAGE],
      );
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,provider_entity_id,location_id,patient_id,status,admission_at,
            activated_at,admitted_by_physician_id,service_address_line1,service_address_city,
            service_address_state,service_address_postal_code,service_address_country)
         SELECT $1,organization_id,provider_entity_id,location_id,$2,'active','2026-11-01T00:00:00Z',
                '2026-11-01T00:00:00Z',admitted_by_physician_id,service_address_line1,
                service_address_city,service_address_state,service_address_postal_code,
                service_address_country
           FROM admission WHERE id=$3`,
        [ALF_CADENCE_ADMISSION, ALF_CADENCE_PATIENT, ALF_RHC_ADMISSION],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,ended_at,
            assigned_by,reason,q_code,version)
         SELECT $1,organization_id,$2,level_of_care,'ended',effective_at,ended_at,
                assigned_by,'Synthetic cadence qualification',q_code,version
           FROM level_of_care_period WHERE id=$3`,
        [ALF_CADENCE_LOC, ALF_CADENCE_ADMISSION, ALF_RHC_LOC],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,location_id,
            service_state,program_kind,canonical_payer_id,canonical_payer_classification_id,
            payer_snapshot,status,effective_from,effective_to,source_kind,verification_source,
            evidence_reference,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         SELECT $1,organization_id,$2,$3,$4,provider_entity_id,location_id,service_state,program_kind,
                canonical_payer_id,canonical_payer_classification_id,payer_snapshot,status,
                effective_from,effective_to,source_kind,verification_source,
                'doc:synthetic-alf-cadence/program-assignment',verified_at,
                verified_by_membership_id,recorded_by_membership_id,version
           FROM medicaid_program_assignment WHERE id=$5`,
        [
          ALF_CADENCE_ASSIGNMENT,
          ALF_CADENCE_PATIENT,
          ALF_CADENCE_COVERAGE,
          ALF_CADENCE_ADMISSION,
          ALF_RHC_ASSIGNMENT,
        ],
      );
      for (const [sourceId, evidenceId] of [
        [ALF_RHC_EVIDENCE_EARLY, ALF_CADENCE_EVIDENCE_EARLY],
        [ALF_RHC_EVIDENCE_LATE, ALF_CADENCE_EVIDENCE_LATE],
      ] as const) {
        await admin.query(
          `INSERT INTO medicaid_hospice_billing_evidence
             (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
              canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
              locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
              quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
              quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
              coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
              charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
              effective_to,source_document_reference,verified_at,verified_by_membership_id,
              recorded_by_membership_id,version)
           SELECT $1,organization_id,provider_entity_id,$2,$3,admission_version,canonical_payer_id,
                  program_kind,service_state,locality_code,locality_evidence_reference,
                  locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
                  quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
                  quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
                  coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
                  charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
                  effective_to,source_document_reference,verified_at,verified_by_membership_id,
                  recorded_by_membership_id,version
             FROM medicaid_hospice_billing_evidence WHERE id=$4`,
          [evidenceId, ALF_CADENCE_PATIENT, ALF_CADENCE_ADMISSION, sourceId],
        );
      }
      const cadenceClaims = await Promise.all([
        service.assembleClaim(serviceActor, {
          patientId: ALF_CADENCE_PATIENT,
          admissionId: ALF_CADENCE_ADMISSION,
          providerEntityId: peId,
          serviceFrom: "2026-11-01",
          serviceTo: "2026-11-02",
          kind: "hospice_only",
        }),
        service.assembleClaim(serviceActor, {
          patientId: ALF_CADENCE_PATIENT,
          admissionId: ALF_CADENCE_ADMISSION,
          providerEntityId: peId,
          serviceFrom: "2026-11-03",
          serviceTo: "2026-11-04",
          kind: "hospice_only",
        }),
      ]);
      expect(cadenceClaims.map((claim) => claim.tob).sort()).toEqual(["812", "813"]);
      expect(cadenceClaims.every((claim) => claim.state === "DRAFT")).toBe(true);
      const cadenceLines = await admin.query(
        `SELECT count(*)::int AS count FROM medicaid_claim_line
          WHERE medicaid_claim_id = ANY($1::uuid[])`,
        [cadenceClaims.map((claim) => claim.id)],
      );
      expect(cadenceLines.rows).toEqual([{ count: 2 }]);
      expect(events).not.toContain("m24.medicaid_claim.ready_for_submission");

      // A structurally valid, correctly hashed v2 snapshot with a fabricated estimate must fail the
      // source-grounded verifier. This isolated negative fixture clones only synthetic rows; the positive
      // assisted-living claim above was created exclusively through assembleClaim.
      const tamperedClaimId = randomUUID();
      const tamperedControl = `SYN${randomUUID().replaceAll("-", "").slice(0, 24)}`;
      await admin.query(
        `INSERT INTO medicaid_claim
           (id,organization_id,provider_entity_id,location_id,patient_id,patient_payer_id,admission_id,
            service_state,kind,tob,service_from,service_to,state_plan_code_id,state_plan_code_snapshot,
            mco_id,mco_snapshot,medicaid_program_kind,canonical_payer_id,program_assignment_id,
            program_resolution_snapshot,medicare_claim_id,medicare_secondary_context_snapshot,
            rb_arrangement_id,rb_day_count_snapshot,replaces_claim_id,replaced_by_claim_id,
            medicaid_claim_control_number,state,version,eligibility_check_id,eligibility_outcome_snapshot,
            eligibility_checked_at_snapshot,validation_run_id_latest,created_by_membership_id,
            updated_by_membership_id)
         SELECT $1,organization_id,provider_entity_id,location_id,patient_id,patient_payer_id,admission_id,
                service_state,kind,tob,service_from,service_to,state_plan_code_id,state_plan_code_snapshot,
                mco_id,mco_snapshot,medicaid_program_kind,canonical_payer_id,program_assignment_id,
                program_resolution_snapshot,medicare_claim_id,medicare_secondary_context_snapshot,
                rb_arrangement_id,rb_day_count_snapshot,replaces_claim_id,replaced_by_claim_id,
                $2,'DRAFT',1,eligibility_check_id,eligibility_outcome_snapshot,
                eligibility_checked_at_snapshot,NULL,created_by_membership_id,updated_by_membership_id
           FROM medicaid_claim WHERE id=$3`,
        [tamperedClaimId, tamperedControl, facilityDraft.id],
      );
      const tamperedLineIds = alfLines.rows.map(() => randomUUID());
      await admin.query("BEGIN");
      try {
        for (let index = 0; index < alfLines.rows.length; index += 1) {
          const line = alfLines.rows[index]!;
          const newLineId = tamperedLineIds[index]!;
          await admin.query(
            `INSERT INTO medicaid_claim_line
               (id,organization_id,provider_entity_id,location_id,medicaid_claim_id,line_number,
                service_date,service_date_to,revenue_code,q_code,level_of_care,loc_period_id,units,
                rate_at_assembly_cents,state_rate_schedule_id_snapshot,payer_rate_policy_id_snapshot,
                charges_cents,is_rb,rb_day_id)
             SELECT $1,organization_id,provider_entity_id,location_id,$2::uuid,line_number,
                    service_date,service_date_to,revenue_code,q_code,level_of_care,loc_period_id,units,
                    rate_at_assembly_cents,state_rate_schedule_id_snapshot,payer_rate_policy_id_snapshot,
                    charges_cents,is_rb,rb_day_id
               FROM medicaid_claim_line WHERE id=$3`,
            [newLineId, tamperedClaimId, line.id],
          );
          await admin.query(
            `WITH copied AS (
               SELECT jsonb_set(
                        jsonb_set(
                          jsonb_set(snapshot,'{medicaidClaimId}',to_jsonb($2::text),true),
                          '{claimLineId}',to_jsonb($3::text),true),
                        '{reimbursementEstimateCents}','999999'::jsonb,true) AS material,
                      organization_id,provider_entity_id,payer_rate_policy_id,billing_evidence_id,
                      assessed_at,created_by_membership_id
                 FROM medicaid_claim_line_pricing_snapshot WHERE medicaid_claim_line_id=$1
             )
             INSERT INTO medicaid_claim_line_pricing_snapshot
               (organization_id,provider_entity_id,medicaid_claim_id,medicaid_claim_line_id,
                payer_rate_policy_id,billing_evidence_id,snapshot_schema_version,assessed_at,
                fingerprint,snapshot,created_by_membership_id)
             SELECT organization_id,provider_entity_id,$2::uuid,$3::uuid,payer_rate_policy_id,billing_evidence_id,
                    (material->>'schemaVersion')::integer,assessed_at,
                    encode(digest((material-'assessmentTimestamp')::text,'sha256'),'hex'),
                    material,created_by_membership_id FROM copied`,
            [line.id, tamperedClaimId, newLineId],
          );
        }
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
      const tamperedValidation = await service.validateClaim(serviceActor, tamperedClaimId);
      const tamperedPricingRule = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, tamperedValidation.validationRunId],
      );
      expect(tamperedPricingRule.rows).toEqual([{ outcome: "fail" }]);
      const tamperedSnapshots = await admin.query(
        `SELECT count(*)::int AS count,min(snapshot->>'reimbursementEstimateCents') AS estimate
           FROM medicaid_claim_line_pricing_snapshot WHERE medicaid_claim_id=$1`,
        [tamperedClaimId],
      );
      expect(tamperedSnapshots.rows).toEqual([{ count: 2, estimate: "999999" }]);
      expect(events).not.toContain("m24.medicaid_claim.ready_for_submission");

      const correctedEvidenceId = randomUUID();
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,supersedes_id,version)
         SELECT $1,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
                canonical_payer_id,program_kind,service_state,'synthetic-locality-corrected',
                'evidence:synthetic-rhc/locality-correction',locality_evidence_version+1,
                quality_reporting_applicability,quality_reporting_status,quality_evidence_reference,
                quality_evidence_version,service_category,quantity_policy,quantity_evidence_owner,
                billing_unit,revenue_code,hcpcs_code,coding_profile,coding_evidence_reference,
                coding_evidence_version,billed_charge_cents_per_unit,charge_evidence_reference,
                charge_evidence_version,'verified',effective_from,effective_to,
                'doc:synthetic-rhc/billing-profile-correction',now(),$3,$4,id,version+1
           FROM medicaid_hospice_billing_evidence WHERE id=$2`,
        [correctedEvidenceId, RHC_EVIDENCE, verifierId, USER],
      );
      const wrongPatientCorrectionId = randomUUID();
      await expect(
        admin.query(
          `INSERT INTO medicaid_hospice_billing_evidence
             (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
              canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
              locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
              quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
              quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
              coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
              charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
              effective_to,source_document_reference,verified_at,verified_by_membership_id,
              recorded_by_membership_id,supersedes_id,version)
           SELECT $1,organization_id,provider_entity_id,$3,admission_id,admission_version,
                  canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
                  locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
                  quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
                  quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
                  coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
                  charge_evidence_reference,charge_evidence_version,'verified',effective_from,effective_to,
                  source_document_reference,now(),$4,$5,id,version+1
             FROM medicaid_hospice_billing_evidence WHERE id=$2`,
          [wrongPatientCorrectionId, RHC_EVIDENCE, randomUUID(), verifierId, USER],
        ),
      ).rejects.toThrow(/must preserve the complete source identity/);
      const branchCorrectionId = randomUUID();
      await expect(
        admin.query(
          `INSERT INTO medicaid_hospice_billing_evidence
             (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
              canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
              locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
              quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
              quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
              coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
              charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
              effective_to,source_document_reference,verified_at,verified_by_membership_id,
              recorded_by_membership_id,supersedes_id,version)
           SELECT $1,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
                  canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
                  locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
                  quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
                  quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
                  coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
                  charge_evidence_reference,charge_evidence_version,'verified',effective_from,effective_to,
                  source_document_reference,now(),$3,$4,id,version+1
             FROM medicaid_hospice_billing_evidence WHERE id=$2`,
          [branchCorrectionId, RHC_EVIDENCE, verifierId, USER],
        ),
      ).rejects.toThrow(/history cannot branch/);
      const { validationRunId: staleRunId } = await service.validateClaim(serviceActor, claim.id);
      const staleRule = await admin.query(
        `SELECT outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, staleRunId],
      );
      expect(staleRule.rows).toEqual([{ outcome: "fail" }]);
      const unchangedSnapshots = await admin.query(
        `SELECT count(*)::int AS n FROM medicaid_claim_line_pricing_snapshot
          WHERE medicaid_claim_id=$1 AND billing_evidence_id=$2
            AND medicaid_claim_line_id = ANY($3::uuid[])`,
        [claim.id, RHC_EVIDENCE, currentLines.rows.map((row) => row.id)],
      );
      expect(unchangedSnapshots.rows[0].n).toBe(2);

      const staleWorkerEventId = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        runMedicaidRevalidate(tx, workerDeps, {
          organizationId: ORG,
          patientId: RHC_PATIENT,
          eventId: staleWorkerEventId,
          eventName: "m24.medicaid_claim.revalidate_requested",
        }),
      );
      const staleWorkerResult = await admin.query(
        `SELECT result.outcome,claim.state
           FROM medicaid_validation_run run
           JOIN medicaid_validation_result result ON result.organization_id=run.organization_id
             AND result.medicaid_validation_run_id=run.id
           JOIN medicaid_claim claim ON claim.id=run.medicaid_claim_id
          WHERE run.medicaid_claim_id=$1 AND run.trigger_signal_id=$2
            AND result.rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [claim.id, staleWorkerEventId],
      );
      expect(staleWorkerResult.rows).toEqual([{ outcome: "fail", state: "FAILED_VALIDATION" }]);

      // A full-window evidence row must not conceal a separately verified, independently effective
      // partial-overlap row. The reader is exercised against rows persisted in this isolated database.
      const partialOverlapEvidenceId = randomUUID();
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,version)
         SELECT $1,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
                canonical_payer_id,program_kind,service_state,'synthetic-locality-overlap',
                'evidence:synthetic-rhc/overlap-locality',locality_evidence_version+1,
                quality_reporting_applicability,quality_reporting_status,
                'evidence:synthetic-rhc/overlap-quality',quality_evidence_version+1,
                service_category,quantity_policy,quantity_evidence_owner,billing_unit,revenue_code,
                hcpcs_code,coding_profile,'evidence:synthetic-rhc/overlap-coding',
                coding_evidence_version+1,14000,'evidence:synthetic-rhc/overlap-charge',
                charge_evidence_version+1,'verified','2026-11-02','2026-11-03',
                'doc:synthetic-rhc/partial-overlap',now(),$3,$4,1
           FROM medicaid_hospice_billing_evidence WHERE id=$2`,
        [partialOverlapEvidenceId, RHC_EVIDENCE, verifierId, USER],
      );
      await expect(
        withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
          readMedicaidHospiceBillingEvidence(tx, {
            organizationId: ORG,
            providerEntityId: peId,
            patientId: RHC_PATIENT,
            admissionId: RHC_ADMISSION,
            admissionVersion: 0,
            canonicalPayerId: RHC_PAYER,
            programKind: "managed_care",
            serviceState: "OR",
            serviceFrom: "2026-11-01",
            serviceTo: "2026-11-04",
            assessedAt: new Date().toISOString(),
          }),
        ),
      ).resolves.toMatchObject({
        status: "ambiguous",
        reasonCode: "BILLING_EVIDENCE_OVERLAPPING_HEADS",
      });

      // chartwarden_app may edit legacy lines, so the deferred integrity check also covers a pricing
      // source transition from a legacy schedule to a payer-rate policy.
      const legacyLineId = randomUUID();
      const legacyScheduleId = randomUUID();
      await admin.query(
        `INSERT INTO medicaid_claim_line
           (id,organization_id,provider_entity_id,medicaid_claim_id,line_number,service_date,
            service_date_to,revenue_code,q_code,level_of_care,loc_period_id,units,
            rate_at_assembly_cents,state_rate_schedule_id_snapshot,charges_cents,is_rb)
         VALUES ($1,$2,$3,$4,98,'2026-11-01','2026-11-01','0651','Q5001','RHC',$5,1,
                 12000,$6,15000,false)`,
        [legacyLineId, ORG, peId, claim.id, RHC_LOC, legacyScheduleId],
      );
      const appSql = new Client({ connectionString: appRoleUrl(DB_URL as string) });
      await appSql.connect();
      let snapshotConstraintFailure: { code?: string; message?: string } | null = null;
      try {
        await appSql.query("BEGIN");
        await appSql.query("SELECT set_config($1,$2,true),set_config($3,$4,true)", [
          "app.org_id",
          ORG,
          "app.user_id",
          USER,
        ]);
        await appSql.query(
          `UPDATE medicaid_claim_line
              SET state_rate_schedule_id_snapshot=NULL,
                  payer_rate_policy_id_snapshot=$1
            WHERE id=$2`,
          [RHC_RATE_EARLY, legacyLineId],
        );
        try {
          await appSql.query("COMMIT");
        } catch (error) {
          const pgError = error as { code?: string; message?: string };
          snapshotConstraintFailure = { code: pgError.code, message: pgError.message };
          await appSql.query("ROLLBACK");
        }
      } finally {
        await appSql.end();
      }
      expect(snapshotConstraintFailure?.code).toBe("23514");
      expect(snapshotConstraintFailure?.message).toMatch(
        /payer-rate-priced claim line requires an immutable pricing snapshot/,
      );
      const legacyAfterRejectedUpdate = await admin.query(
        `SELECT payer_rate_policy_id_snapshot,state_rate_schedule_id_snapshot
           FROM medicaid_claim_line WHERE id=$1`,
        [legacyLineId],
      );
      expect(legacyAfterRejectedUpdate.rows).toEqual([
        { payer_rate_policy_id_snapshot: null, state_rate_schedule_id_snapshot: legacyScheduleId },
      ]);

      // A hash proves only that JSON was hashed. The app role can persist a syntactically coherent
      // snapshot with an incorrect estimate: the insert guard binds a snapshot to its rate, evidence and line
      // rows, never to its computed amounts (CW-PI-06). This case proves exactly that limit: the database accepts
      // the forged 999999 estimate. It does NOT prove the verifier refuses it, because the forged line shares
      // 2026-11-01 with the priced original and the legacy line, so the line-coverage check refuses the claim
      // first. That the verifier recomputes the price and refuses a stored estimate that differs is covered by
      // the unit test "fails closed when a tampered snapshot no longer matches the current plan"
      // (rhc-pricing-snapshot.test.ts) and live by the `tamperedPricingRule` case above (a copied snapshot with a
      // 999999 estimate on its own claim). The insert guard refuses a snapshot of a superseded evidence row, so the
      // forgery names the corrected head (its locality, version and verification instant) and is assessed after
      // that correction was verified. A rate must share the evidence locality, so the corrected locality gets its
      // own verified rate.
      const correctedRateId = randomUUID();
      await rateInsert(
        correctedRateId,
        "2026-11-01",
        "2026-11-04",
        12000,
        "synthetic-locality-corrected",
      );
      const forgedLineId = randomUUID();
      const forgedSql = new Client({ connectionString: appRoleUrl(DB_URL as string) });
      await forgedSql.connect();
      try {
        await forgedSql.query("BEGIN");
        await forgedSql.query("SELECT set_config($1,$2,true),set_config($3,$4,true)", [
          "app.org_id",
          ORG,
          "app.user_id",
          USER,
        ]);
        await forgedSql.query(
          `INSERT INTO medicaid_claim_line
             (id,organization_id,provider_entity_id,medicaid_claim_id,line_number,service_date,
              service_date_to,revenue_code,q_code,level_of_care,loc_period_id,units,
              rate_at_assembly_cents,state_rate_schedule_id_snapshot,payer_rate_policy_id_snapshot,
              charges_cents,is_rb)
           VALUES ($1,$2,$3,$4,99,'2026-11-01','2026-11-01','0651','Q5001','RHC',$5,1,
                   12000,NULL,$6,15000,false)`,
          [forgedLineId, ORG, peId, claim.id, RHC_LOC, correctedRateId],
        );
        await forgedSql.query(
          `WITH source AS (
             SELECT snapshot FROM medicaid_claim_line_pricing_snapshot
              WHERE medicaid_claim_line_id=$1
           ), line_identity AS (
             SELECT jsonb_set(snapshot,'{claimLineId}',to_jsonb($2::text),true) AS value FROM source
           ), service_span AS (
             SELECT jsonb_set(value,'{serviceTo}',to_jsonb('2026-11-01'::text),true) AS value
               FROM line_identity
           ), quantity AS (
             SELECT jsonb_set(value,'{quantity,units}','1'::jsonb,true) AS value FROM service_span
           ), rate AS (
             SELECT jsonb_set(value,'{rateCents}','12000'::jsonb,true) AS value FROM quantity
           ), reimbursement AS (
             SELECT jsonb_set(value,'{baseReimbursementCents}','12000'::jsonb,true) AS value FROM rate
           ), charge AS (
             SELECT jsonb_set(value,'{billedChargeCents}','15000'::jsonb,true) AS value
               FROM reimbursement
           ), current_evidence AS (
             SELECT jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(value,
                      '{payerRatePolicyId}',to_jsonb($6::text),true),
                      '{billingEvidenceId}',to_jsonb($7::text),true),
                      '{billingEvidenceVersion}','2'::jsonb,true),
                      '{locality,code}',to_jsonb('synthetic-locality-corrected'::text),true),
                      '{locality,evidenceReference}',
                      to_jsonb('evidence:synthetic-rhc/locality-correction'::text),true),
                      '{locality,evidenceVersion}','2'::jsonb,true),
                      '{assessmentTimestamp}',
                      to_jsonb(to_char(clock_timestamp() AT TIME ZONE 'UTC',
                                       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),true) AS value
               FROM charge
           ), forged AS (
             SELECT jsonb_set(value,'{reimbursementEstimateCents}','999999'::jsonb,true) AS material
               FROM current_evidence
           )
           INSERT INTO medicaid_claim_line_pricing_snapshot
             (organization_id,provider_entity_id,medicaid_claim_id,medicaid_claim_line_id,
              payer_rate_policy_id,billing_evidence_id,snapshot_schema_version,assessed_at,
              fingerprint,snapshot,created_by_membership_id)
           SELECT $3,$4,$5,$2::uuid,$6::uuid,$7::uuid,1,(material ->> 'assessmentTimestamp')::timestamptz,
                  encode(digest((material - 'assessmentTimestamp')::text,'sha256'),'hex'),
                  material,$8 FROM forged`,
          [
            snapshots.rows[0]!.line_id,
            forgedLineId,
            ORG,
            peId,
            claim.id,
            correctedRateId,
            correctedEvidenceId,
            USER,
          ],
        );
        await forgedSql.query("COMMIT");
      } catch (error) {
        await forgedSql.query("ROLLBACK");
        throw error;
      } finally {
        await forgedSql.end();
      }
      const forgedSnapshot = await admin.query(
        `SELECT fingerprint,snapshot->>'reimbursementEstimateCents' AS estimate
           FROM medicaid_claim_line_pricing_snapshot WHERE medicaid_claim_line_id=$1`,
        [forgedLineId],
      );
      expect(forgedSnapshot.rows).toEqual([
        { fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), estimate: "999999" },
      ]);
      const forgedValidationResult = await service.validateClaim(serviceActor, claim.id).then(
        () => null,
        (error: unknown) => error,
      );
      // The overlapping forged line is refused by the line-coverage check, never silently validated.
      expect(forgedValidationResult).toMatchObject({
        code: "MEDICAID_CLAIM_LINE_LOC_SNAPSHOT_STALE",
      });

      // Checkpoint B: a complete synthetic M37 remote inpatient-respite episode begins on Oct 30,
      // continues through Nov 3, and the local claim covers Nov 1–3. The production M6/M37/M40 readers,
      // M24 pricing plan, line/snapshot writer, and manual/background verifier all run on private Postgres.
      await admin.query(
        `INSERT INTO facility (id,kind,name) VALUES ($1,'hospital','Synthetic IRC hospital')`,
        [IRC_FACILITY],
      );
      await admin.query(
        `INSERT INTO payer (id,kind,state_code,payer_id,name,status)
         VALUES ($1,'medicaid','OR',NULL,'Synthetic IRC managed-care payer','active')`,
        [IRC_PAYER],
      );
      await admin.query(
        `INSERT INTO mdm_medicaid_payer_program_classification
           (id,canonical_payer_id,state_code,classification,effective_from,verification_status,
            source_kind,source_reference,verified_at,verified_by)
         VALUES ($1,$2,'OR','medicaid_cco','2025-01-01','verified','state_contract',
                 'contract:synthetic-irc/classification','2025-01-01T00:00:00Z',
                 'synthetic-qualification-reviewer')`,
        [IRC_CLASSIFICATION, IRC_PAYER],
      );
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,location_id,mrn,legal_first_name,legal_last_name,
            dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,$4,'SYN-IRC-0001','Jordan','Testpatient','1955-05-05','unknown','active')`,
        [IRC_PATIENT, ORG, peId, locationId],
      );
      await admin.query(
        `INSERT INTO patient_payer
           (id,patient_id,organization_id,provider_entity_id,location_id,payer_id,rank,coverage_kind,
            subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,$4,$5,$6,1,'medicaid','SYNTHETIC-MEMBER-IRC-01','2025-01-01',NULL)`,
        [IRC_COVERAGE, IRC_PATIENT, ORG, peId, locationId, IRC_PAYER],
      );
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,provider_entity_id,location_id,patient_id,status,admission_at,activated_at,
            admitted_by_physician_id,service_address_line1,service_address_city,service_address_state,
            service_address_postal_code,service_address_country)
         VALUES ($1,$2,$3,$4,$5,'active','2026-10-30T04:00:00Z','2026-10-30T04:00:00Z',$6,
                 '123 Test St','Testville','OR','00000','US')`,
        [IRC_ADMISSION, ORG, peId, locationId, IRC_PATIENT, USER],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,ended_at,facility_id,
            assigned_by,reason,q_code,version)
         VALUES ($1,$2,$3,'inpatient_respite_care','ended','2026-10-30T04:00:00Z',
                 '2026-11-04T05:00:00Z',$4,$5,'Synthetic continuous IRC episode','Q5005',2)`,
        [IRC_LOC, ORG, IRC_ADMISSION, IRC_FACILITY, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,location_id,
            service_state,program_kind,canonical_payer_id,canonical_payer_classification_id,
            payer_snapshot,status,effective_from,effective_to,source_kind,verification_source,
            evidence_reference,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','managed_care',$8,$9,
                 jsonb_build_object('id',$8::uuid::text,'displayName','Synthetic IRC CCO',
                   'kind','medicaid','stateCode','OR'),
                 'verified','2026-11-01','2026-11-03','payer_confirmation',
                 'synthetic_qualification_fixture','doc:synthetic-irc/program-assignment',
                 '2026-10-30T00:00:00Z',$10,$11,1)`,
        [
          IRC_ASSIGNMENT,
          ORG,
          IRC_PATIENT,
          IRC_COVERAGE,
          IRC_ADMISSION,
          peId,
          locationId,
          IRC_PAYER,
          IRC_CLASSIFICATION,
          verifierId,
          USER,
        ],
      );
      await admin.query(
        `INSERT INTO ipu_admission
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            level_of_care_period_id,unit_id,remote_facility_id,kind,state,opened_at,activated_at,
            closed_at,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,'arranged','discharged',
                 '2026-10-30T04:00:00Z','2026-10-30T04:00:00Z','2026-11-04T05:00:00Z',$9)`,
        [
          IRC_IPU_ADMISSION,
          ORG,
          peId,
          locationId,
          IRC_PATIENT,
          IRC_ADMISSION,
          IRC_LOC,
          IRC_FACILITY,
          USER,
        ],
      );
      await admin.query(
        `INSERT INTO irc_episode
           (id,organization_id,ipu_admission_id,provider_entity_id,location_id,patient_id,
            started_at,expected_end_at,consecutive_day_count,state,closed_at)
         VALUES ($1,$2,$3,$4,$5,$6,'2026-10-30T04:00:00Z','2026-11-04T05:00:00Z',5,
                 'closed','2026-11-04T05:00:00Z')`,
        [IRC_EPISODE, ORG, IRC_IPU_ADMISSION, peId, locationId, IRC_PATIENT],
      );
      await admin.query(
        `INSERT INTO ipu_remote_inpatient_episode
           (id,organization_id,ipu_admission_id,provider_entity_id,location_id,patient_id,
            level_of_care_period_id,remote_facility_id,kind,started_at,ended_at,
            arrangement_agreement_document_id,arrangement_billing_basis)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'irc','2026-10-30T04:00:00Z','2026-11-04T05:00:00Z',
                 $9,'bundled')`,
        [
          IRC_REMOTE_STAY,
          ORG,
          IRC_IPU_ADMISSION,
          peId,
          locationId,
          IRC_PATIENT,
          IRC_LOC,
          IRC_FACILITY,
          randomUUID(),
        ],
      );
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,0,$6,'managed_care','OR','synthetic-irc-locality',
                 'evidence:synthetic-irc/locality',1,'not_required','not_applicable',
                 'evidence:synthetic-irc/quality-applicability',1,'IRC','m37_irc_episode_daily_v1',
                 'm37_irc_episode_and_remote_stay','daily','0655','Q5005','local_draft_only',
                 'evidence:synthetic-irc/local-coding',1,22000,
                 'evidence:synthetic-irc/independent-charge',1,'verified','2026-11-01','2026-11-03',
                 'doc:synthetic-irc/billing-profile','2026-10-30T00:00:00Z',$7,$8,1)`,
        [IRC_BILLING_EVIDENCE, ORG, peId, IRC_PATIENT, IRC_ADMISSION, IRC_PAYER, verifierId, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_payer_rate_policy
           (id,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
            locality_code,service_category,unit_basis,bucket_from,bucket_to,election_day_basis,
            rate_cents,pricing_method,quantity_conversion_method,minimum_duration_method,
            methodology_version,rounding_mode,rounding_boundary,charge_ceiling_method,
            charge_ceiling_boundary,quality_reporting_applicability,quality_reporting_status,
            source_kind,verification_status,effective_from,effective_to,source_document_ref,
            verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,'managed_care','OR','synthetic-irc-locality','IRC','per_day',NULL,NULL,
                 'unqualified',18000,'per_day','daily_units','not_applicable',1,'exact_only',
                 'not_applicable','none','not_applicable','not_required','not_applicable',
                 'cco_contract','verified','2026-11-01','2026-11-03','doc:synthetic-irc/daily-rate',
                 '2026-10-30T00:00:00Z',$5,$6,1)`,
        [IRC_RATE, ORG, peId, IRC_PAYER, verifierId, USER],
      );

      const ircClaim = await service.assembleClaim(actor, {
        patientId: IRC_PATIENT,
        admissionId: IRC_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-11-01",
        serviceTo: "2026-11-03",
        kind: "hospice_only",
      });
      expect(ircClaim.state).toBe("DRAFT");
      const ircLines = await admin.query(
        `SELECT id,line_number,service_date::date::text AS service_from,
                service_date_to::date::text AS service_to,units,level_of_care,revenue_code,q_code,
                rate_at_assembly_cents,charges_cents
           FROM medicaid_claim_line WHERE medicaid_claim_id=$1 ORDER BY line_number`,
        [ircClaim.id],
      );
      expect(ircLines.rows).toEqual([
        expect.objectContaining({
          line_number: 1,
          service_from: "2026-11-01",
          service_to: "2026-11-03",
          units: 3,
          level_of_care: "IRC",
          revenue_code: "0655",
          q_code: "Q5005",
          rate_at_assembly_cents: 18000,
          charges_cents: 66000,
        }),
      ]);
      const ircSnapshots = await admin.query(
        `SELECT snapshot_schema_version,snapshot,billing_evidence_id,payer_rate_policy_id
           FROM medicaid_claim_line_pricing_snapshot WHERE medicaid_claim_id=$1`,
        [ircClaim.id],
      );
      expect(ircSnapshots.rows).toHaveLength(1);
      expect(ircSnapshots.rows[0]).toMatchObject({
        snapshot_schema_version: 4,
        billing_evidence_id: IRC_BILLING_EVIDENCE,
        payer_rate_policy_id: IRC_RATE,
        snapshot: {
          profile: "irc_hospital_q5005_daily_local_v1",
          postingAuthorized: false,
          institutionalFormatQualified: false,
          episode: {
            episodeId: IRC_EPISODE,
            remoteStayId: IRC_REMOTE_STAY,
            consecutiveDayFrom: 3,
            consecutiveDayTo: 5,
            serviceTimeZone: "America/New_York",
          },
          reimbursementEstimateCents: 54000,
          billedChargeCents: 66000,
        },
      });
      const ircSubmissionCount = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_submission WHERE medicaid_claim_id=$1",
        [ircClaim.id],
      );
      expect(ircSubmissionCount.rows[0].n).toBe(0);
      const { validationRunId: ircManualRunId } = await service.validateClaim(actor, ircClaim.id);
      const ircManualResults = await admin.query(
        `SELECT rule_key,outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key IN ('medicaid_payer_rate_policy_snapshot_verified',
                             'medicaid_hospice_institutional_format_qualified')
          ORDER BY rule_key`,
        [ORG, ircManualRunId],
      );
      expect(ircManualResults.rows).toEqual([
        { rule_key: "medicaid_hospice_institutional_format_qualified", outcome: "fail" },
        { rule_key: "medicaid_payer_rate_policy_snapshot_verified", outcome: "pass" },
      ]);
      const ircWorkerEventId = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        runMedicaidRevalidate(tx, workerDeps, {
          organizationId: ORG,
          patientId: IRC_PATIENT,
          eventId: ircWorkerEventId,
          eventName: "m24.medicaid_claim.revalidate_requested",
        }),
      );
      const ircBackgroundResults = await admin.query(
        `SELECT result.rule_key,result.outcome
           FROM medicaid_validation_run run
           JOIN medicaid_validation_result result ON result.organization_id=run.organization_id
             AND result.medicaid_validation_run_id=run.id
          WHERE run.medicaid_claim_id=$1 AND run.trigger_signal_id=$2
            AND result.rule_key IN ('medicaid_payer_rate_policy_snapshot_verified',
                                    'medicaid_hospice_institutional_format_qualified')
          ORDER BY result.rule_key`,
        [ircClaim.id, ircWorkerEventId],
      );
      expect(ircBackgroundResults.rows).toEqual([
        { rule_key: "medicaid_hospice_institutional_format_qualified", outcome: "fail" },
        { rule_key: "medicaid_payer_rate_policy_snapshot_verified", outcome: "pass" },
      ]);

      // Checkpoint A: real M37 own-unit stay, accepted historical bed coverage and daily criteria
      // support a local-only Q5006 draft across the Oregon DST boundary. All rates and identities are
      // fictional qualification fixtures; the M37/M40/M6 owner readers and actual M24 transaction run.
      await admin.query(
        `INSERT INTO facility (id,kind,name) VALUES ($1,'ipu','Synthetic owned IPU')`,
        [GIP_FACILITY],
      );
      await admin.query(
        `INSERT INTO payer (id,kind,state_code,payer_id,name,status)
         VALUES ($1,'medicaid','OR',NULL,'Synthetic GIP CCO payer','active')`,
        [GIP_PAYER],
      );
      await admin.query(
        `INSERT INTO mdm_medicaid_payer_program_classification
           (id,canonical_payer_id,state_code,classification,effective_from,verification_status,
            source_kind,source_reference,verified_at,verified_by)
         VALUES ($1,$2,'OR','medicaid_cco','2025-01-01','verified','state_contract',
                 'contract:synthetic-gip/classification','2025-01-01T00:00:00Z',
                 'synthetic-qualification-reviewer')`,
        [GIP_CLASSIFICATION, GIP_PAYER],
      );
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,location_id,mrn,legal_first_name,legal_last_name,
            dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,$4,'SYN-GIP-0001','Taylor','Testpatient','1952-02-02','unknown','active')`,
        [GIP_PATIENT, ORG, peId, locationId],
      );
      await admin.query(
        `INSERT INTO patient_payer
           (id,patient_id,organization_id,provider_entity_id,location_id,payer_id,rank,coverage_kind,
            subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,$4,$5,$6,1,'medicaid','SYNTHETIC-MEMBER-GIP-01','2025-01-01',NULL)`,
        [GIP_COVERAGE, GIP_PATIENT, ORG, peId, locationId, GIP_PAYER],
      );
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,provider_entity_id,location_id,patient_id,status,admission_at,activated_at,
            admitted_by_physician_id,service_address_line1,service_address_city,service_address_state,
            service_address_postal_code,service_address_country)
         VALUES ($1,$2,$3,$4,$5,'active','2026-10-31T07:00:00Z','2026-10-31T07:00:00Z',$6,
                 '123 Test St','Testville','OR','00000','US')`,
        [GIP_ADMISSION, ORG, peId, locationId, GIP_PATIENT, USER],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,ended_at,facility_id,
            assigned_by,reason,q_code,version)
         VALUES ($1,$2,$3,'general_inpatient_care','ended','2026-11-01T07:00:00Z',
                 '2026-11-04T08:00:00Z',$4,$5,'Synthetic continuous own-IPU GIP LOC','Q5006',1)`,
        [GIP_LOC, ORG, GIP_ADMISSION, GIP_FACILITY, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,location_id,
            service_state,program_kind,canonical_payer_id,canonical_payer_classification_id,
            payer_snapshot,status,effective_from,effective_to,source_kind,verification_source,
            evidence_reference,verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','managed_care',$8,$9,
                 jsonb_build_object('id',$8::uuid::text,'displayName','Synthetic GIP CCO',
                   'kind','medicaid','stateCode','OR'),
                 'verified','2026-11-01','2026-11-03','payer_confirmation',
                 'synthetic_qualification_fixture','doc:synthetic-gip/program-assignment',
                 '2026-10-30T00:00:00Z',$10,$11,1)`,
        [
          randomUUID(),
          ORG,
          GIP_PATIENT,
          GIP_COVERAGE,
          GIP_ADMISSION,
          peId,
          locationId,
          GIP_PAYER,
          GIP_CLASSIFICATION,
          verifierId,
          USER,
        ],
      );
      await admin.query(
        `INSERT INTO inpatient_unit
           (id,organization_id,facility_id,display_name,bed_count,is_active,version)
         VALUES ($1,$2,$3,'Synthetic own IPU',1,true,1)`,
        [GIP_UNIT, ORG, GIP_FACILITY],
      );
      await admin.query(
        `INSERT INTO ipu_room
           (id,organization_id,unit_id,room_number,kind,bed_count,is_active,version)
         VALUES ($1,$2,$3,'GIP-01','private',1,true,1)`,
        [GIP_ROOM, ORG, GIP_UNIT],
      );
      await admin.query(
        `INSERT INTO ipu_bed
           (id,organization_id,room_id,unit_id,bed_label,cleaning_status,is_active,version)
         VALUES ($1,$2,$3,$4,'GIP-01A','ready',true,1)`,
        [GIP_BED, ORG, GIP_ROOM, GIP_UNIT],
      );
      await admin.query(
        `INSERT INTO ipu_admission
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            level_of_care_period_id,unit_id,remote_facility_id,kind,state,opened_at,activated_at,
            closed_at,created_by,version,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,'gip','discharged',
                 '2026-10-31T07:00:00Z','2026-10-31T07:00:00Z','2026-11-04T09:00:00Z',$9,1,
                 '2026-11-04T09:00:00Z')`,
        [
          GIP_IPU_ADMISSION,
          ORG,
          peId,
          locationId,
          GIP_PATIENT,
          GIP_ADMISSION,
          GIP_LOC,
          GIP_UNIT,
          USER,
        ],
      );
      await admin.query(
        `INSERT INTO ipu_bed_assignment
           (id,organization_id,ipu_admission_id,bed_id,assigned_at,ended_at,assigned_by,version,updated_at)
         VALUES ($1,$2,$3,$4,'2026-10-31T07:00:00Z','2026-11-04T09:00:00Z',$5,1,
                 '2026-11-04T09:00:00Z')`,
        [GIP_BED_ASSIGNMENT, ORG, GIP_IPU_ADMISSION, GIP_BED, USER],
      );
      const syntheticCriteria = {
        criterion_kind: "acute_symptom_management",
        uncontrolled_symptoms: [
          {
            symptom: "Synthetic acute symptom",
            severity_score: 8,
            duration_hours: 3,
            interventions_attempted_in_home: ["Synthetic home intervention attempted"],
          },
        ],
        planned_inpatient_interventions: ["Synthetic inpatient symptom management"],
        rationale:
          "Synthetic qualification evidence only: the fictional scenario records symptoms requiring an inpatient level of monitoring and management.",
      };
      await admin.query(
        `INSERT INTO gip_admission_criteria
           (id,organization_id,ipu_admission_id,criterion_kind,data,attesting_physician_id,
            attesting_membership_id,attested_at,step_up_assertion_id,created_at,updated_at,version)
         VALUES ($1,$2,$3,'acute_symptom_management',$4::jsonb,$5,$6,'2026-11-01T16:00:00Z',
                 $7,'2026-11-01T16:00:00Z','2026-11-01T16:00:00Z',1)`,
        [
          GIP_CRITERIA,
          ORG,
          GIP_IPU_ADMISSION,
          JSON.stringify(syntheticCriteria),
          USER,
          verifierId,
          randomUUID(),
        ],
      );
      await admin.query(
        `INSERT INTO gip_criteria_reassessment
           (id,organization_id,gip_admission_criteria_id,ipu_admission_id,reassessed_by_membership_id,
            criterion_still_met,rationale,assessed_at,created_at,version)
         VALUES ($1,$2,$3,$4,$5,true,
                 'Synthetic qualification reassessment confirms the fictional criterion for this service day.',
                 '2026-11-02T16:00:00Z','2026-11-02T16:00:00Z',1),
                ($6,$2,$3,$4,$5,true,
                 'Synthetic qualification reassessment confirms the fictional criterion for this service day.',
                 '2026-11-03T16:00:00Z','2026-11-03T16:00:00Z',1)`,
        [GIP_REASSESSMENT_2, ORG, GIP_CRITERIA, GIP_IPU_ADMISSION, verifierId, GIP_REASSESSMENT_3],
      );
      await admin.query(
        `INSERT INTO medicaid_hospice_billing_evidence
           (id,organization_id,provider_entity_id,patient_id,admission_id,admission_version,
            canonical_payer_id,program_kind,service_state,locality_code,locality_evidence_reference,
            locality_evidence_version,quality_reporting_applicability,quality_reporting_status,
            quality_evidence_reference,quality_evidence_version,service_category,quantity_policy,
            quantity_evidence_owner,billing_unit,revenue_code,hcpcs_code,coding_profile,
            coding_evidence_reference,coding_evidence_version,billed_charge_cents_per_unit,
            charge_evidence_reference,charge_evidence_version,verification_status,effective_from,
            effective_to,source_document_reference,verified_at,verified_by_membership_id,
            recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,0,$6,'managed_care','OR','synthetic-gip-locality',
                 'evidence:synthetic-gip/locality',1,'not_required','not_applicable',
                 'evidence:synthetic-gip/quality-applicability',1,'GIP','m37_gip_own_unit_daily_v1',
                 'm37_gip_admission_criteria_and_confirmed_bed_history','daily','0656','Q5006',
                 'local_draft_only','evidence:synthetic-gip/local-coding',1,100000,
                 'evidence:synthetic-gip/independent-charge',1,'verified','2026-11-01','2026-11-03',
                 'doc:synthetic-gip/billing-profile','2026-10-30T00:00:00Z',$7,$8,1)`,
        [GIP_BILLING_EVIDENCE, ORG, peId, GIP_PATIENT, GIP_ADMISSION, GIP_PAYER, verifierId, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_payer_rate_policy
           (id,organization_id,provider_entity_id,canonical_payer_id,program_kind,service_state,
            locality_code,service_category,unit_basis,bucket_from,bucket_to,election_day_basis,
            rate_cents,pricing_method,quantity_conversion_method,minimum_duration_method,
            methodology_version,rounding_mode,rounding_boundary,charge_ceiling_method,
            charge_ceiling_boundary,quality_reporting_applicability,quality_reporting_status,
            source_kind,verification_status,effective_from,effective_to,source_document_ref,
            verified_at,verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,'managed_care','OR','synthetic-gip-locality','GIP','per_day',NULL,NULL,
                 'unqualified',85000,'per_day','daily_units','not_applicable',1,'exact_only',
                 'not_applicable','none','not_applicable','not_required','not_applicable',
                 'cco_contract','verified','2026-11-01','2026-11-03','doc:synthetic-gip/daily-rate',
                 '2026-10-30T00:00:00Z',$5,$6,1)`,
        [GIP_RATE, ORG, peId, GIP_PAYER, verifierId, USER],
      );
      const gipClaim = await service.assembleClaim(actor, {
        patientId: GIP_PATIENT,
        admissionId: GIP_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-11-01",
        serviceTo: "2026-11-03",
        kind: "hospice_only",
      });
      expect(gipClaim.state).toBe("DRAFT");
      const gipLines = await admin.query(
        `SELECT service_date::date::text AS service_from,service_date_to::date::text AS service_to,
                units,level_of_care,revenue_code,q_code,rate_at_assembly_cents,charges_cents
           FROM medicaid_claim_line WHERE medicaid_claim_id=$1 ORDER BY line_number`,
        [gipClaim.id],
      );
      expect(gipLines.rows).toEqual([
        {
          service_from: "2026-11-01",
          service_to: "2026-11-03",
          units: 3,
          level_of_care: "GIP",
          revenue_code: "0656",
          q_code: "Q5006",
          rate_at_assembly_cents: 85000,
          charges_cents: 300000,
        },
      ]);
      const gipSnapshots = await admin.query(
        `SELECT snapshot_schema_version,snapshot,billing_evidence_id,payer_rate_policy_id
           FROM medicaid_claim_line_pricing_snapshot WHERE medicaid_claim_id=$1`,
        [gipClaim.id],
      );
      expect(gipSnapshots.rows).toHaveLength(1);
      expect(gipSnapshots.rows[0]).toMatchObject({
        snapshot_schema_version: 5,
        billing_evidence_id: GIP_BILLING_EVIDENCE,
        payer_rate_policy_id: GIP_RATE,
        snapshot: {
          profile: "gip_own_ipu_q5006_daily_local_v1",
          postingAuthorized: false,
          institutionalFormatQualified: false,
          gipStay: {
            ipuAdmissionId: GIP_IPU_ADMISSION,
            unitId: GIP_UNIT,
            bedId: GIP_BED,
            bedAssignmentId: GIP_BED_ASSIGNMENT,
            criteriaId: GIP_CRITERIA,
            facilityId: GIP_FACILITY,
            facilityKind: "ipu",
          },
          reimbursementEstimateCents: 255000,
          billedChargeCents: 300000,
        },
      });
      const gipSubmissions = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_submission WHERE medicaid_claim_id=$1",
        [gipClaim.id],
      );
      expect(gipSubmissions.rows[0].n).toBe(0);
      const { validationRunId: gipManualRunId } = await service.validateClaim(actor, gipClaim.id);
      const gipManualResults = await admin.query(
        `SELECT rule_key,outcome FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key IN ('medicaid_payer_rate_policy_snapshot_verified',
                             'medicaid_hospice_institutional_format_qualified')
          ORDER BY rule_key`,
        [ORG, gipManualRunId],
      );
      expect(gipManualResults.rows).toEqual([
        { rule_key: "medicaid_hospice_institutional_format_qualified", outcome: "fail" },
        { rule_key: "medicaid_payer_rate_policy_snapshot_verified", outcome: "pass" },
      ]);
      const gipWorkerEventId = randomUUID();
      await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        runMedicaidRevalidate(tx, workerDeps, {
          organizationId: ORG,
          patientId: GIP_PATIENT,
          eventId: gipWorkerEventId,
          eventName: "m24.medicaid_claim.revalidate_requested",
        }),
      );
      const gipBackgroundResults = await admin.query(
        `SELECT result.rule_key,result.outcome
           FROM medicaid_validation_run run
           JOIN medicaid_validation_result result ON result.organization_id=run.organization_id
             AND result.medicaid_validation_run_id=run.id
          WHERE run.medicaid_claim_id=$1 AND run.trigger_signal_id=$2
            AND result.rule_key IN ('medicaid_payer_rate_policy_snapshot_verified',
                                    'medicaid_hospice_institutional_format_qualified')
          ORDER BY result.rule_key`,
        [gipClaim.id, gipWorkerEventId],
      );
      expect(gipBackgroundResults.rows).toEqual([
        { rule_key: "medicaid_hospice_institutional_format_qualified", outcome: "fail" },
        { rule_key: "medicaid_payer_rate_policy_snapshot_verified", outcome: "pass" },
      ]);

      // Checkpoint B: M8 captures delivered in-home respite from a signed encounter, preserves a
      // correction as a new version, and M24 blocks a claim overlapping that service because no
      // payer pricing/coding policy is qualified. This is clinical evidence only, not a priced line.
      const respiteService = createDbInHomeRespiteService(handle.db);
      const initialRespite = await respiteService.recordForSignedEncounter(
        ORG,
        USER,
        RHC_SIGNER_MEMBERSHIP,
        CHC_PREP_ENCOUNTER,
      );
      expect(initialRespite).toMatchObject({
        version: 1,
        sourceEncounterId: CHC_PREP_ENCOUNTER,
        serviceDate: "2026-11-05",
        observedDurationSeconds: 6 * 60 * 60 + 30 * 60,
        timeSource: "clinician",
        supersedesId: null,
      });
      const repeatedCapture = await respiteService.recordForSignedEncounter(
        ORG,
        USER,
        RHC_SIGNER_MEMBERSHIP,
        CHC_PREP_ENCOUNTER,
      );
      expect(repeatedCapture.id).toBe(initialRespite.id);

      await admin.query(
        `INSERT INTO encounter
           (id,organization_id,provider_entity_id,location_id,patient_id,admission_id,
            encounter_type,discipline,authored_by_membership_id,service_date,started_at,ended_at,
            time_source,status,signed_at,vocab_version_id)
         VALUES ($1,$2,$3,$4,$5,$6,'routine_visit','rn',$7,'2026-11-05',
                 '2026-11-05T21:00:00Z','2026-11-05T22:00:00Z','clinician','signed',
                 '2026-11-05T22:30:00Z',$8)`,
        [
          RHC_RESPITE_CORRECTION_ENCOUNTER,
          ORG,
          peId,
          locationId,
          RHC_PATIENT,
          RHC_ADMISSION,
          RHC_SIGNER_MEMBERSHIP,
          NARRATIVE_VOCAB_RELEASES[0]!.id,
        ],
      );
      const correctedRespite = await respiteService.correctFromSignedEncounter(
        ORG,
        USER,
        RHC_SIGNER_MEMBERSHIP,
        {
          serviceId: initialRespite.serviceId,
          expectedVersion: 1,
          encounterId: RHC_RESPITE_CORRECTION_ENCOUNTER,
        },
      );
      expect(correctedRespite).toMatchObject({
        serviceId: initialRespite.serviceId,
        version: 2,
        sourceEncounterId: RHC_RESPITE_CORRECTION_ENCOUNTER,
        supersedesId: initialRespite.id,
      });
      await expect(
        respiteService.readForSignedEncounter(ORG, USER, CHC_PREP_ENCOUNTER),
      ).resolves.toMatchObject([
        { serviceId: initialRespite.serviceId, version: 2, id: correctedRespite.id },
        { serviceId: initialRespite.serviceId, version: 1, id: initialRespite.id },
      ]);
      await expect(
        respiteService.readForSignedEncounter(ORG, USER, RHC_RESPITE_CORRECTION_ENCOUNTER),
      ).resolves.toMatchObject([
        { serviceId: initialRespite.serviceId, version: 2, id: correctedRespite.id },
        { serviceId: initialRespite.serviceId, version: 1, id: initialRespite.id },
      ]);
      await expect(
        respiteService.correctFromSignedEncounter(ORG, USER, RHC_SIGNER_MEMBERSHIP, {
          serviceId: initialRespite.serviceId,
          expectedVersion: 1,
          encounterId: CHC_PREP_CARRY_IN_ENCOUNTER,
        }),
      ).rejects.toMatchObject({ code: "M8_IN_HOME_RESPITE_VERSION_STALE" });
      const respiteProjection = await withOrgContext(
        handle.db,
        { organizationId: ORG, userId: USER },
        (tx) =>
          readInHomeRespiteForBillingInTransaction(tx, {
            organizationId: ORG,
            providerEntityId: peId,
            patientId: RHC_PATIENT,
            admissionId: RHC_ADMISSION,
            serviceFrom: "2026-11-05",
            serviceTo: "2026-11-05",
          }),
      );
      expect(respiteProjection).toMatchObject({ status: "current", serviceCount: 1 });
      expect(respiteProjection.evidenceVersions[0]).toMatchObject({
        serviceId: initialRespite.serviceId,
        version: 2,
        sourceEncounterId: RHC_RESPITE_CORRECTION_ENCOUNTER,
      });
      const respitePreview = await previewClaimAssemblyOf(service)(actor, {
        patientId: RHC_PATIENT,
        admissionId: RHC_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-11-05",
        serviceTo: "2026-11-05",
      });
      expect(respitePreview.pricing).toMatchObject({ status: "unresolved" });
      expect(respitePreview.pricing.segments.flatMap((segment) => segment.reasonCodes)).toContain(
        "IN_HOME_RESPITE_POLICY_UNQUALIFIED",
      );
      const claimCountBeforeRespiteHold = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_claim WHERE organization_id=$1",
        [ORG],
      );
      await expect(
        service.assembleClaim(actor, {
          patientId: RHC_PATIENT,
          admissionId: RHC_ADMISSION,
          providerEntityId: peId,
          serviceFrom: "2026-11-05",
          serviceTo: "2026-11-05",
          kind: "hospice_only",
        }),
      ).rejects.toMatchObject({ code: "MEDICAID_IN_HOME_RESPITE_POLICY_UNQUALIFIED" });
      const claimCountAfterRespiteHold = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_claim WHERE organization_id=$1",
        [ORG],
      );
      expect(claimCountAfterRespiteHold.rows).toEqual(claimCountBeforeRespiteHold.rows);
      expect(events).not.toContain("m24.medicaid_claim.ready_for_submission");
    });

    it("migration 1537 treats nullable payer/locality keys as one rate identity", async () => {
      const identity = {
        state: "OR",
        loc: "RHC",
        from: "2099-01-01",
        to: "2099-12-31",
      };
      const insert = (payer: string | null, county: string | null) =>
        admin.query(
          `INSERT INTO medicaid_state_rate_schedule
             (state_code, level_of_care, county_code, canonical_payer_id, rate_source_kind,
              verification_status, rate_cents, effective_from, effective_to, load_source_ref)
           VALUES ($1,$2,$3,$4,'legacy_unqualified','unverified',1000,$5,$6,'synthetic:test-identity')`,
          [identity.state, identity.loc, county, payer, identity.from, identity.to],
        );

      await insert(null, null);
      await expect(insert(null, null)).rejects.toMatchObject({ code: "23505" });
      const payerA = "aaaaaaaa-0000-4000-8000-000000000001";
      const payerB = "bbbbbbbb-0000-4000-8000-000000000002";
      await insert(payerA, null);
      await insert(payerB, null);
      await expect(insert(payerA, null)).rejects.toMatchObject({ code: "23505" });
      await insert(null, "001");
    });

    it("the RLS rate reader retains out-of-window successors and excludes later-recorded evidence", async () => {
      const payer = "8b36eb1c-bb19-4df0-84b0-8934624799a4";
      const assessedAt = "2026-03-01T00:00:00.000Z";
      const predecessorId = randomUUID();
      const narrowedId = randomUUID();
      const futureRecordedId = randomUUID();
      const locality = "synthetic-locality-lineage";
      const insertRate = (input: {
        id: string;
        supersedesId: string | null;
        effectiveTo: string | null;
        createdAt: string;
      }) =>
        admin.query(
          `INSERT INTO medicaid_payer_rate_policy
             (id, organization_id, provider_entity_id, canonical_payer_id, program_kind, service_state,
              locality_code, service_category, unit_basis, rate_cents, pricing_method,
              quantity_conversion_method, minimum_duration_method, methodology_version, rounding_mode,
              rounding_boundary, charge_ceiling_method, charge_ceiling_boundary,
              quality_reporting_applicability, quality_reporting_status, source_kind, verification_status,
              effective_from, effective_to, source_document_ref, verified_at, verified_by_membership_id,
              recorded_by_membership_id, supersedes_id, version, created_at)
           VALUES ($1,$2,$3,$4,'managed_care','OR',$5,'RHC','per_day',12000,'per_day',
                   'daily_units','not_applicable',1,'not_applicable','service_day','none','not_applicable',
                   'not_required','not_applicable','cco_contract','verified','2026-01-01',$6,
                   'doc:synthetic/rate-lineage','2025-12-01T00:00:00Z',$7,$8,$9,$10,$11)`,
          [
            input.id,
            ORG,
            peId,
            payer,
            locality,
            input.effectiveTo,
            randomUUID(),
            USER,
            input.supersedesId,
            input.supersedesId ? 2 : 1,
            input.createdAt,
          ],
        );

      await insertRate({
        id: predecessorId,
        supersedesId: null,
        effectiveTo: null,
        createdAt: "2026-01-01T00:00:00Z",
      });
      await insertRate({
        id: narrowedId,
        supersedesId: predecessorId,
        effectiveTo: "2026-02-28",
        createdAt: "2026-02-01T00:00:00Z",
      });
      await insertRate({
        id: futureRecordedId,
        supersedesId: narrowedId,
        effectiveTo: "2026-02-15",
        createdAt: "2026-04-01T00:00:00Z",
      });

      const rows = await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
        readMedicaidRatePolicyLineage(tx, {
          organizationId: ORG,
          providerEntityId: peId,
          canonicalPayerId: payer,
          programKind: "managed_care",
          serviceState: "OR",
          serviceTo: "2026-03-10",
          assessedAt,
        }),
      );

      expect(rows.map((row) => row.id).sort()).toEqual([predecessorId, narrowedId].sort());
      expect(rows.find((row) => row.id === narrowedId)?.effectiveTo).toBe("2026-02-28");
      expect(rows.some((row) => row.id === futureRecordedId)).toBe(false);
    });

    it("migration 1536 rejects a line whose inclusive through-date exceeds its parent claim", async () => {
      const parent = await admin.query(
        `INSERT INTO medicaid_claim
           (organization_id, provider_entity_id, patient_id, patient_payer_id, admission_id,
            service_state, kind, tob, service_from, service_to, state_plan_code_id,
            state_plan_code_snapshot, medicaid_claim_control_number, created_by_membership_id,
            updated_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,'OR','hospice_only','811','2098-01-01','2098-01-10',
                 gen_random_uuid(),'synthetic-test-plan',$6,$7,$7)
         RETURNING id`,
        [ORG, peId, PATIENT, PAYER, ADMISSION, `T-${randomUUID().slice(0, 24)}`, USER],
      );
      await expect(
        admin.query(
          `INSERT INTO medicaid_claim_line
             (organization_id, provider_entity_id, medicaid_claim_id, line_number,
              service_date, service_date_to, revenue_code, q_code, level_of_care, loc_period_id,
              units, rate_at_assembly_cents, state_rate_schedule_id_snapshot, charges_cents)
           VALUES ($1,$2,$3,1,'2098-01-01','2098-01-11','0651','Q5001','RHC',$4,1,1000,$5,1000)`,
          [ORG, peId, parent.rows[0].id, LOC_1, randomUUID()],
        ),
      ).rejects.toMatchObject({ message: expect.stringContaining("outside claim range") });
    });

    it("keeps Medicaid-primary hospice assembly blocked when no qualified rate policy exists", async () => {
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-01-01"),
            endedAt: new Date("2026-02-01"),
          },
        ]),
        noEncounters(),
      );
      await expectUnpricedAssembly(() =>
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId: ADMISSION,
            providerEntityId: peId,
            serviceFrom: "2026-01-01",
            serviceTo: "2026-01-31",
            kind: "hospice_only",
          },
        ),
      );
    });

    it("records a non-overridable pricing hold instead of validating legacy hospice lines to READY", async () => {
      const seeded = await admin.query(
        `INSERT INTO medicaid_claim
           (organization_id, provider_entity_id, patient_id, patient_payer_id, admission_id,
            service_state, kind, tob, service_from, service_to, state_plan_code_id,
            state_plan_code_snapshot, medicaid_claim_control_number, created_by_membership_id,
            updated_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,'OR','hospice_only','811','2026-01-01','2026-01-01',
                 gen_random_uuid(),'synthetic-test-plan',$6,$7,$7)
         RETURNING id`,
        [ORG, peId, PATIENT, PAYER, ADMISSION, `T-${randomUUID().slice(0, 24)}`, USER],
      );
      const claimId = seeded.rows[0].id as string;
      await admin.query(
        `INSERT INTO medicaid_claim_line
           (organization_id, provider_entity_id, medicaid_claim_id, line_number,
            service_date, service_date_to, revenue_code, q_code, level_of_care, loc_period_id,
            units, rate_at_assembly_cents, state_rate_schedule_id_snapshot, charges_cents)
         VALUES ($1,$2,$3,1,'2026-01-01','2026-01-01','0651','Q5001','RHC',$4,1,12000,$5,12000)`,
        [ORG, peId, claimId, LOC_1, randomUUID()],
      );
      const emittedEvents: string[] = [];
      const captureOutbox: WriteOutboxPort = {
        async publish(_tx, emission) {
          emittedEvents.push(emission.eventName);
        },
      };
      const svc = buildDrizzleM24WriteService(
        handle.db,
        captureOutbox,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-01-01"),
            endedAt: new Date("2026-01-02"),
          },
        ]),
        noEncounters(),
      );

      const actor = { organizationId: ORG, userId: USER, roles: ["billing_manager"] };
      const { validationRunId } = await svc.validateClaim(actor, claimId);
      const after = await admin.query(
        "SELECT state FROM medicaid_claim WHERE organization_id=$1 AND id=$2",
        [ORG, claimId],
      );
      expect(after.rows[0].state).toBe("FAILED_VALIDATION");
      const runs = await admin.query(
        `SELECT r.id, r.rule_registry_version, v.outcome
           FROM medicaid_validation_run r
           JOIN medicaid_validation_result v
             ON v.organization_id = r.organization_id
            AND v.medicaid_validation_run_id = r.id
          WHERE r.organization_id=$1 AND r.medicaid_claim_id=$2
            AND r.id=$3 AND v.rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, claimId, validationRunId],
      );
      expect(runs.rows).toEqual([
        expect.objectContaining({
          id: validationRunId,
          rule_registry_version: "7",
          outcome: "fail",
        }),
      ]);
      expect(emittedEvents).toContain("m24.medicaid_claim.validation_failed");
      expect(emittedEvents).not.toContain("m24.medicaid_claim.ready_for_submission");

      const result = await admin.query(
        `SELECT id FROM medicaid_validation_result
          WHERE organization_id=$1 AND medicaid_validation_run_id=$2
            AND rule_key='medicaid_payer_rate_policy_snapshot_verified'`,
        [ORG, validationRunId],
      );
      await expect(
        svc.applyOverride(actor, result.rows[0].id as string, {
          overrideRoleClaimed: "billing_manager",
          reason: "Synthetic attempt to override the platform pricing snapshot gate.",
        }),
      ).rejects.toMatchObject({ statusCode: 403 });
      const overrides = await admin.query(
        `SELECT count(*)::int AS n FROM medicaid_validation_override
          WHERE organization_id=$1 AND medicaid_validation_result_id=$2`,
        [ORG, result.rows[0].id],
      );
      expect(overrides.rows[0].n).toBe(0);
    });

    it("assembly preview scopes eligibility to provider and selected coverage, marks stale evidence, and writes no billing rows", async () => {
      const otherPe = await admin.query(
        `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
         VALUES ($1,'654322','PE-preview-other','9876543211','enc','0930') RETURNING id`,
        [ORG],
      );
      await admin.query(
        `INSERT INTO medicaid_eligibility_check
         (organization_id, provider_entity_id, patient_id, patient_payer_id, service_state,
          as_of_service_date, outcome, checked_at, stale_at)
         VALUES
         ($1,$2,$3,$4,'OR','2026-08-05','active','2026-08-05','2099-01-01'),
         ($1,$2,$3,$5,'OR','2026-08-15','inactive','2026-08-15','2099-01-01'),
         ($1,$6,$3,$4,'OR','2026-08-20','inactive','2026-08-20','2099-01-01'),
         ($1,$2,$3,$4,'OR','2026-09-05','active','2026-09-05','2026-10-01')`,
        [ORG, peId, PATIENT, PAYER, PREVIEW_OTHER_PE_PAYER, otherPe.rows[0].id],
      );
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([]),
        noEncounters(),
      );
      const actor = { organizationId: ORG, userId: USER, roles: [] } as const;
      const countBusinessRows = async () => {
        const result = await admin.query(
          `SELECT
             (SELECT count(*)::int FROM medicaid_claim) AS claims,
             (SELECT count(*)::int FROM medicaid_claim_line) AS lines,
             (SELECT count(*)::int FROM rb_day) AS rb_days,
             (SELECT count(*)::int FROM outbox_event WHERE organization_id=$1) AS outbox`,
          [ORG],
        );
        return result.rows[0];
      };
      const before = await countBusinessRows();
      const previewClaimAssembly = previewClaimAssemblyOf(svc);
      const current = await previewClaimAssembly(actor, {
        patientId: PATIENT,
        admissionId: PREVIEW_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-08-01",
        serviceTo: "2026-08-31",
      });
      expect(current.recordedEligibility).toMatchObject({
        status: "current",
        outcome: "active",
        asOfServiceDate: "2026-08-05",
      });
      expect(current.medicareEvidence.match).toBe("not_applicable");

      const stale = await previewClaimAssembly(actor, {
        patientId: PATIENT,
        admissionId: PREVIEW_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-09-01",
        serviceTo: "2026-09-30",
      });
      expect(stale.recordedEligibility).toMatchObject({ status: "stale", outcome: "active" });
      expect(await countBusinessRows()).toEqual(before);

      const refreshed = await svc.refreshEligibility(actor, {
        patientId: PATIENT,
        patientPayerId: PAYER,
        providerEntityId: peId,
        asOfServiceDate: "2026-10-15",
      });
      const refreshedEvidence = await admin.query(
        "SELECT provider_entity_id FROM medicaid_eligibility_check WHERE id=$1",
        [refreshed.checkId],
      );
      expect(refreshedEvidence.rows[0]?.provider_entity_id).toBe(peId);

      await expect(
        previewClaimAssembly(actor, {
          patientId: PATIENT,
          admissionId: PREVIEW_ADMISSION,
          providerEntityId: "00000000-0000-4000-8000-000000000000",
          serviceFrom: "2026-08-01",
          serviceTo: "2026-08-31",
        }),
      ).rejects.toMatchObject({ code: "MEDICAID_ADMISSION_IDENTITY_MISMATCH", statusCode: 409 });
    });

    it("refuses hospice_only when Medicare is the rank-1 payer in the range preflight", async () => {
      const before = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverageWithRanks(2),
        ccnReader,
        locPeriodReader([]),
        noEncounters(),
      );

      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId: "10101010-1010-1010-1010-101010101010",
            providerEntityId: peId,
            serviceFrom: "2026-01-01",
            serviceTo: "2026-01-31",
            kind: "hospice_only",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICARE_PRIMARY_HOSPICE_RESPONSIBILITY", statusCode: 409 });
      const after = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it("refuses when the selected Medicaid coverage changes in the locked transaction snapshot", async () => {
      const before = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverageWithRanks(1, 2),
        ccnReader,
        locPeriodReader([]),
        noEncounters(),
      );

      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId: "20202020-2020-2020-2020-202020202020",
            providerEntityId: peId,
            serviceFrom: "2026-01-01",
            serviceTo: "2026-01-31",
            kind: "hospice_only",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICAID_COVERAGE_CHANGED", statusCode: 409 });
      const after = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it("refuses assembly after M5 records death, before writing a claim or outbox event", async () => {
      const before = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      const base = coverageWithRanks(1);
      const deceasedCoverage = {
        ...base,
        async claimCoverageSnapshotInTransaction() {
          return {
            medicaid: resolution(coverageForRank(1)),
            primary: resolution(coverageForRank(1)),
            patientLifecycle: { status: "deceased" as const, deceasedDate: "2026-03-03" },
          };
        },
      };
      const published: string[] = [];
      const svc = buildDrizzleM24WriteServiceWithCadence(
        testCadenceReader,
        handle.db,
        {
          async publish(_tx, event) {
            published.push(event.eventName);
          },
        },
        OPEN_CIPHER,
        deceasedCoverage,
        ccnReader,
        locPeriodReader([]),
        noEncounters(),
      );

      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId: ADMISSION,
            providerEntityId: peId,
            serviceFrom: "2026-03-01",
            serviceTo: "2026-03-05",
            kind: "hospice_only",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICAID_CLAIM_AFTER_PATIENT_DEATH", statusCode: 409 });
      const after = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      expect(after.rows[0].n).toBe(before.rows[0].n);
      expect(published).toHaveLength(0);
    });

    it("refuses when only the actual primary coverage identity changes in the locked snapshot", async () => {
      const before = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      const unchangedMedicaid = coverageForRank(1);
      const changedPrimary = {
        ...unchangedMedicaid,
        id: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
        payerId: "ffffffff-ffff-ffff-ffff-ffffffffffff",
        subscriberId: "synthetic-member-0003",
      };
      const baseCoverage = coverageWithRanks(1);
      const coverageWithPrimaryIdentityChange = {
        ...baseCoverage,
        async claimCoverageSnapshotInTransaction() {
          return {
            medicaid: resolution(unchangedMedicaid),
            primary: resolution(changedPrimary),
            patientLifecycle: { status: "active" as const, deceasedDate: null },
          };
        },
      };
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverageWithPrimaryIdentityChange,
        ccnReader,
        locPeriodReader([]),
        noEncounters(),
      );

      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId: "21212121-2121-2121-2121-212121212121",
            providerEntityId: peId,
            serviceFrom: "2026-01-01",
            serviceTo: "2026-01-31",
            kind: "hospice_only",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICAID_COVERAGE_CHANGED", statusCode: 409 });
      const after = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it("refuses unverified combined secondary-Medicaid format before any claim rows are written", async () => {
      const before = await admin.query(
        "SELECT (SELECT count(*)::int FROM medicaid_claim) AS claims, (SELECT count(*)::int FROM medicaid_claim_line) AS lines",
      );
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverageWithRanks(2),
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-08-01"),
            endedAt: null,
          },
        ]),
        noEncounters(),
      );

      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId: "30303030-3030-3030-3030-303030303030",
            providerEntityId: peId,
            serviceFrom: "2026-08-01",
            serviceTo: "2026-08-05",
            kind: "combined_hospice_rb",
            rbArrangementId: "30303030-3030-3030-3030-303030303031",
          },
        ),
      ).rejects.toMatchObject({
        code: "MEDICAID_SECONDARY_COMBINED_FORMAT_UNVERIFIED",
        statusCode: 409,
      });
      const after = await admin.query(
        "SELECT (SELECT count(*)::int FROM medicaid_claim) AS claims, (SELECT count(*)::int FROM medicaid_claim_line) AS lines",
      );
      expect(after.rows[0]).toEqual(before.rows[0]);
    });

    // The persisted synthetic RHC paths exercise home Q5001 and owner-backed ALF Q5002; concurrent
    // original-claim cadence is exercised with complete evidence in the positive ALF test above.
    it.skip("preserves 812 cadence through an accepted 817 replacement before the next original (requires qualified pricing)", async () => {
      const admissionId = "42424242-4242-4242-4242-424242424242";
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-11-01"),
            endedAt: null,
          },
        ]),
        noEncounters(),
      );
      const first = await svc.assembleClaim(
        { organizationId: ORG, userId: USER, roles: [] },
        {
          patientId: PATIENT,
          admissionId,
          providerEntityId: peId,
          serviceFrom: "2026-11-01",
          serviceTo: "2026-11-30",
          kind: "hospice_only",
        },
      );
      expect(first.tob).toBe("812");
      await admin.query("UPDATE medicaid_claim SET state='ACK_ACCEPTED' WHERE id=$1", [first.id]);
      const replacement = await svc.replaceClaim(
        { organizationId: ORG, userId: USER, roles: [] },
        first.id,
        {
          expectedVersion: first.version,
          reason: "Corrected accepted claim after payer review confirmed the error.",
          previewDigest: "0".repeat(64),
        },
      );
      expect(replacement.tob).toBe("817");
      await admin.query("UPDATE medicaid_claim SET state='REPLACED' WHERE id=$1", [first.id]);
      await admin.query("UPDATE medicaid_claim SET state='ACK_ACCEPTED' WHERE id=$1", [
        replacement.id,
      ]);

      const next = await svc.assembleClaim(
        { organizationId: ORG, userId: USER, roles: [] },
        {
          patientId: PATIENT,
          admissionId,
          providerEntityId: peId,
          serviceFrom: "2026-12-01",
          serviceTo: "2026-12-31",
          kind: "hospice_only",
        },
      );
      expect(next.tob).toBe("813");
    });

    it.skip("inserts no successor when the predecessor control number is malformed (requires qualified pricing)", async () => {
      const admissionId = "43434343-4343-4343-4343-434343434343";
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2027-01-01"),
            endedAt: null,
          },
        ]),
        noEncounters(),
      );
      const original = await svc.assembleClaim(
        { organizationId: ORG, userId: USER, roles: [] },
        {
          patientId: PATIENT,
          admissionId,
          providerEntityId: peId,
          serviceFrom: "2027-01-01",
          serviceTo: "2027-01-31",
          kind: "hospice_only",
        },
      );
      await admin.query(
        "UPDATE medicaid_claim SET state='ACK_ACCEPTED', medicaid_claim_control_number='malformed' WHERE id=$1",
        [original.id],
      );
      const before = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      await expect(
        svc.replaceClaim({ organizationId: ORG, userId: USER, roles: [] }, original.id, {
          expectedVersion: original.version,
          reason: "Correction requested after a confirmed billing entry error.",
          previewDigest: "0".repeat(64),
        }),
      ).rejects.toMatchObject({ code: "MEDICAID_CONTROL_NUMBER_INVALID", statusCode: 409 });
      const after = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it.skip("fails closed without a state Medicaid adapter and inserts no successor (requires qualified pricing)", async () => {
      const admissionId = "44434343-4343-4343-4343-434343434343";
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2027-02-01"),
            endedAt: null,
          },
        ]),
        noEncounters(),
      );
      const original = await svc.assembleClaim(
        { organizationId: ORG, userId: USER, roles: [] },
        {
          patientId: PATIENT,
          admissionId,
          providerEntityId: peId,
          serviceFrom: "2027-02-01",
          serviceTo: "2027-02-28",
          kind: "hospice_only",
        },
      );
      await admin.query("UPDATE medicaid_claim SET state='ACK_ACCEPTED' WHERE id=$1", [
        original.id,
      ]);
      const serviceWithoutAdapter = buildProductionM24WriteService(handle.db);
      const before = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      await expect(
        serviceWithoutAdapter.replaceClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          original.id,
          {
            expectedVersion: original.version,
            reason: "Correction requested after a confirmed billing entry error.",
            previewDigest: "0".repeat(64),
          },
        ),
      ).rejects.toMatchObject({
        code: "MEDICAID_ADJUSTMENT_ADAPTER_UNAVAILABLE",
        statusCode: 503,
      });
      const after = await admin.query("SELECT count(*)::int AS n FROM medicaid_claim");
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it("keeps multiple LOC segments unpriced until every payer-specific rate is qualified", async () => {
      const admissionId = "88888888-8888-8888-8888-888888888888";
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-02-01"),
            endedAt: new Date("2026-02-11"),
          },
          {
            id: LOC_2,
            levelOfCare: "general_inpatient_care",
            effectiveAt: new Date("2026-02-11"),
            endedAt: new Date("2026-02-16"),
          },
        ]),
        noEncounters(),
      );
      await expectUnpricedAssembly(() =>
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId,
            providerEntityId: peId,
            serviceFrom: "2026-02-01",
            serviceTo: "2026-02-15",
            kind: "hospice_only",
          },
        ),
      );
    });

    it("no LOC period overlapping the window → MEDICAID_NO_BILLABLE_LOC_DAYS", async () => {
      const admissionId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2025-01-01"),
            endedAt: new Date("2025-01-31"),
          },
        ]),
        noEncounters(),
      );
      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId,
            providerEntityId: peId,
            serviceFrom: "2026-04-01",
            serviceTo: "2026-04-05",
            kind: "hospice_only",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICAID_NO_BILLABLE_LOC_DAYS" });
    });

    it("the real composition-root LOC-period query excludes status='assigning' rows (confirm-handshake fix)", async () => {
      // apps/backend/src/index.ts's m24LocPeriodReader (the REAL escape valve, not this file's fake) adds
      // `ne(status, 'assigning')` to its WHERE clause — an unconfirmed IRC/GIP bed request must never
      // surface as a billable LOC period. This proves that exact predicate against real Postgres, not just
      // that the fake reader this suite otherwise uses behaves as scripted.
      const adm = await admin.query(
        "INSERT INTO admission (organization_id, patient_id, status) VALUES ($1,$2,'closed') RETURNING id",
        [ORG, STATUS_READER_PATIENT],
      );
      const admissionId = adm.rows[0].id;
      // `lcp_adm_open_idx` permits only one open (ended_at IS NULL) period per admission — end this one so
      // the second insert below doesn't collide; the predicate under test only cares about `status`.
      await admin.query(
        `INSERT INTO level_of_care_period (organization_id, admission_id, level_of_care, status, effective_at, ended_at)
         VALUES ($1,$2,'general_inpatient_care','assigning','2026-08-01','2026-08-02')`,
        [ORG, admissionId],
      );
      const activeRow = await admin.query(
        `INSERT INTO level_of_care_period (organization_id, admission_id, level_of_care, status, effective_at)
         VALUES ($1,$2,'routine_home_care','active','2026-08-05') RETURNING id`,
        [ORG, admissionId],
      );
      // Same predicate shape as m24LocPeriodReader's WHERE clause (organizationId + admissionId +
      // status != 'assigning'), run as a plain query — RLS enforcement on this table is proven
      // separately (m24-rls-isolation.live.test.ts); this test is purely about the status predicate.
      const rows = await admin.query(
        `SELECT id, status FROM level_of_care_period
         WHERE organization_id=$1 AND admission_id=$2 AND status != 'assigning'`,
        [ORG, admissionId],
      );
      expect(rows.rows).toEqual([{ id: activeRow.rows[0].id, status: "active" }]);
    });

    it("refuses to assemble a partial R&B period when one expected billable day is not materialized", async () => {
      const patientId = randomUUID();
      const admissionId = randomUUID();
      const locPeriodId = randomUUID();
      await admin.query(
        `INSERT INTO patient (id, organization_id, provider_entity_id, mrn, legal_first_name, legal_last_name,
         dob, sex_assigned_at_birth, status)
         VALUES ($1,$2,$3,$4,'Jane','Testpatient','1940-01-01','F','active')`,
        [patientId, ORG, peId, `SYNTHETIC-RB-${patientId}`],
      );
      await admin.query(
        `INSERT INTO admission (id, organization_id, patient_id, provider_entity_id, service_address_state, status, admission_at)
         VALUES ($1,$2,$3,$4,'OR','active','2026-05-01')`,
        [admissionId, ORG, patientId, peId],
      );
      await admin.query(
        `INSERT INTO level_of_care_period (id, organization_id, admission_id, level_of_care, status, effective_at)
         VALUES ($1,$2,$3,'routine_home_care','active','2026-05-01')`,
        [locPeriodId, ORG, admissionId],
      );
      const arrangement = await admin.query(
        `INSERT INTO rb_arrangement (organization_id, patient_id, provider_entity_id, nf_facility_mdm_id,
         nf_facility_name_snapshot, effective_from, contract_document_id, contract_started_at,
         nf_per_diem_routine_cents, nf_per_diem_resp_cents, nf_per_diem_gip_cents, pass_through_pct,
         retention_pct, state, created_by_membership_id, updated_by_membership_id)
         VALUES ($1,$2,$3,gen_random_uuid(),'Synthetic NF','2026-05-01',gen_random_uuid(),'2026-05-01',
         20000,25000,80000,95,5,'ACTIVE',$4,$4) RETURNING id`,
        [ORG, patientId, peId, USER],
      );
      const arrangementId = arrangement.rows[0].id as string;
      const location = await admin.query(
        `INSERT INTO location (provider_entity_id, name, address_line1, city, state, postal_code, timezone)
         VALUES ($1,'Synthetic R&B Site','1 Test Way','Test City','OR','97000','America/Los_Angeles') RETURNING id`,
        [peId],
      );
      await admin.query("UPDATE rb_arrangement SET location_id=$2 WHERE id=$1", [
        arrangementId,
        location.rows[0].id,
      ]);
      await admin.query(
        `INSERT INTO rb_day (organization_id, provider_entity_id, location_id, patient_id, rb_arrangement_id,
         service_date, loc_of_day, loc_period_id_snapshot, per_diem_cents_snapshot, status)
         SELECT $1,$2,$3,$4,$5,DATE '2026-05-01' + day_offset,'RHC',$6,20000,'billable'
         FROM generate_series(0,5) AS day_offset`,
        [ORG, peId, location.rows[0].id, patientId, arrangementId, locPeriodId],
      );
      let emittedOutboxEvents = 0;
      const recordingOutbox = {
        async publish() {
          emittedOutboxEvents += 1;
        },
      };
      const service = buildDrizzleM24WriteServiceWithCadence(
        createAdmissionLocPeriodsReader(handle.db),
        handle.db,
        recordingOutbox,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: locPeriodId,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-05-01"),
            endedAt: null,
          },
        ]),
        noEncounters(),
      );

      const actor = { organizationId: ORG, userId: USER, roles: [] };
      const request = {
        patientId,
        admissionId,
        providerEntityId: peId,
        serviceFrom: "2026-05-01",
        serviceTo: "2026-05-07",
        kind: "rb_only" as const,
        rbArrangementId: arrangementId,
      };
      const countsBefore = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM medicaid_claim) AS claims,
           (SELECT count(*)::int FROM medicaid_claim_line) AS lines,
           (SELECT count(*)::int FROM medicaid_claim_state_history) AS history,
           (SELECT count(*)::int FROM rb_day WHERE patient_id=$1 AND status='billed') AS billed_days`,
        [patientId],
      );
      const preview = await previewClaimAssemblyOf(service)(actor, request);
      expect(preview.rbArrangements[0]).toMatchObject({
        status: "blocked",
        reasonCode: "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION",
        billableDayCount: 6,
        rbDayCompleteness: {
          expectedEligibleDayCount: 7,
          availableEligibleDayCount: 6,
          missingExpectedDayCount: 1,
          missingExpectedDays: ["2026-05-07"],
        },
      });
      await expect(service.assembleClaim(actor, request)).rejects.toMatchObject({
        code: "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION",
        statusCode: 409,
      });
      const countsAfter = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM medicaid_claim) AS claims,
           (SELECT count(*)::int FROM medicaid_claim_line) AS lines,
           (SELECT count(*)::int FROM medicaid_claim_state_history) AS history,
           (SELECT count(*)::int FROM rb_day WHERE patient_id=$1 AND status='billed') AS billed_days`,
        [patientId],
      );
      expect(countsAfter.rows[0]).toEqual(countsBefore.rows[0]);
      expect(emittedOutboxEvents).toBe(0);

      const sweep = buildDrizzleRbDaySweepStore({
        db: handle.db,
        locPeriods: {
          periodsForPatient: (organizationId, sweepPatientId, range) =>
            levelOfCarePeriodsForPatientForOrg(handle.db, organizationId, sweepPatientId, range),
          periodsForPatientInTransaction: (transaction, organizationId, sweepPatientId, range) =>
            levelOfCarePeriodsForPatientInTransaction(
              transaction,
              organizationId,
              sweepPatientId,
              range,
            ),
          lockPatientAdmissionsInTransaction: (transaction, organizationId, sweepPatientId) =>
            lockPatientAdmissionsInTransaction(transaction, organizationId, sweepPatientId),
        },
        coverages: buildPatientCoverageReader(handle.db),
      });
      const [swept, racedAssembly] = await Promise.all([
        sweep.sweepPendingDays(ORG, "2026-05-07"),
        service.assembleClaim(actor, request).then(
          (claim) => ({ status: "assembled" as const, claim }),
          (error: unknown) => ({
            status: "refused" as const,
            code:
              typeof error === "object" && error !== null && "code" in error
                ? String((error as { code: unknown }).code)
                : "UNKNOWN",
          }),
        ),
      ]);
      expect(swept).toBe(1);
      if (racedAssembly.status === "refused") {
        expect(racedAssembly.code).toBe("MEDICAID_RB_DAYS_MISSING_MATERIALIZATION");
      }
      const claim =
        racedAssembly.status === "assembled"
          ? racedAssembly.claim
          : await service.assembleClaim(actor, request);
      const lines = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_claim_line WHERE medicaid_claim_id=$1 AND is_rb=true",
        [claim.id],
      );
      expect(lines.rows[0].n).toBe(7);
    });

    it("validates an assembled R&B claim when its range also contains a legitimate voided day", async () => {
      const patientId = randomUUID();
      const admissionId = randomUUID();
      const locPeriodId = randomUUID();
      const facilityId = randomUUID();
      const patientAddressId = randomUUID();
      const patient = await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,mrn,legal_first_name,legal_last_name,dob,
            sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,$4,'Casey','Syntheticpatient','1940-01-01','F','active')
         RETURNING id`,
        [patientId, ORG, peId, `SYNTHETIC-RB-VALIDATE-${patientId}`],
      );
      expect(patient.rows).toHaveLength(1);
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,patient_id,provider_entity_id,service_address_state,status,admission_at)
         VALUES ($1,$2,$3,$4,'OR','active','2026-07-01')`,
        [admissionId, ORG, patientId, peId],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at)
         VALUES ($1,$2,$3,'routine_home_care','active','2026-07-01')`,
        [locPeriodId, ORG, admissionId],
      );
      const arrangement = await admin.query(
        `INSERT INTO rb_arrangement
           (organization_id,patient_id,provider_entity_id,nf_facility_mdm_id,nf_facility_name_snapshot,
            effective_from,contract_document_id,contract_started_at,nf_per_diem_routine_cents,
            nf_per_diem_resp_cents,nf_per_diem_gip_cents,pass_through_pct,retention_pct,state,
            created_by_membership_id,updated_by_membership_id)
         VALUES ($1,$2,$3,$4,'Synthetic R&B Facility','2026-07-01',gen_random_uuid(),
                 '2026-07-01',20000,25000,80000,95,5,'ACTIVE',$5,$5)
         RETURNING id`,
        [ORG, patientId, peId, facilityId, USER],
      );
      const arrangementId = arrangement.rows[0].id as string;
      const location = await admin.query(
        `INSERT INTO location
           (provider_entity_id,name,address_line1,city,state,postal_code,timezone)
         VALUES ($1,'Synthetic R&B Validation Site','1 Test Way','Test City','OR','97000',
                 'America/Los_Angeles') RETURNING id`,
        [peId],
      );
      const locationId = location.rows[0].id as string;
      await admin.query("UPDATE rb_arrangement SET location_id=$2 WHERE id=$1", [
        arrangementId,
        locationId,
      ]);
      await admin.query(
        `INSERT INTO patient_address
           (id,patient_id,organization_id,provider_entity_id,kind,line1,city,state,postal_code,
            country,is_primary,effective_from,facility_id)
         VALUES ($1,$2,$3,$4,'facility','1 Synthetic Way','Test City','OR','97000','US',true,
                 '2026-07-01',$5)`,
        [patientAddressId, patientId, ORG, peId, facilityId],
      );
      await admin.query(
        `INSERT INTO rb_day
           (organization_id,provider_entity_id,location_id,patient_id,rb_arrangement_id,
            service_date,loc_of_day,loc_period_id_snapshot,per_diem_cents_snapshot,status,exclusion_reason)
         SELECT $1,$2,$3,$4,$5,DATE '2026-07-01' + day_offset,'RHC',$6,20000,
                CASE WHEN day_offset=2 THEN 'excluded'::m24_rb_day_status
                     ELSE 'billable'::m24_rb_day_status END,
                CASE WHEN day_offset=2 THEN 'Synthetic operator-reviewed day exclusion' ELSE NULL END
           FROM generate_series(0,2) AS day_offset`,
        [ORG, peId, locationId, patientId, arrangementId, locPeriodId],
      );
      const patientAddressReader = buildPatientAddressReader(handle.db);
      const m6Reader = createAdmissionLocPeriodsReader(handle.db);
      const svc = buildDrizzleM24WriteServiceWithCadence(
        m6Reader,
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: locPeriodId,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-07-01"),
            endedAt: null,
          },
        ]),
        noEncounters(),
        undefined,
        {
          async residenceAt(organizationId, residencePatientId, asOfDate) {
            return patientAddressReader.residenceAt(organizationId, residencePatientId, asOfDate);
          },
          async residencesBetweenInTransaction(
            transaction,
            organizationId,
            residencePatientId,
            from,
            to,
          ) {
            const read = patientAddressReader.residencesBetweenInTransaction;
            if (!read) throw new Error("transaction-bound M5 residence reader unavailable");
            const rows = await read(transaction, organizationId, residencePatientId, from, to);
            return rows.flatMap((row) =>
              row.addressId ? [{ ...row, addressId: row.addressId }] : [],
            );
          },
        },
      );
      const actor = { organizationId: ORG, userId: USER, roles: [], providerEntityIds: [peId] };
      const claim = await svc.assembleClaim(actor, {
        patientId,
        admissionId,
        providerEntityId: peId,
        serviceFrom: "2026-07-01",
        serviceTo: "2026-07-03",
        kind: "rb_only",
        rbArrangementId: arrangementId,
      });
      const ownedLines = await admin.query(
        `SELECT count(*)::int AS count FROM medicaid_claim_line
          WHERE organization_id=$1 AND medicaid_claim_id=$2 AND is_rb=true`,
        [ORG, claim.id],
      );
      expect(ownedLines.rows[0].count).toBe(2);

      await expect(svc.validateClaim(actor, claim.id)).resolves.toMatchObject({
        validationRunId: expect.any(String),
      });
    });

    it("rb_only with primary Medicaid writes each billable rb_day and links it back", async () => {
      const nfFacilityId = randomUUID();
      const patientAddressId = randomUUID();
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,mrn,legal_first_name,legal_last_name,dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,'SYN-RB-ABANDON-01','Riley','Syntheticpatient','1950-01-01','unknown','active')`,
        [RB_PATIENT, ORG, peId],
      );
      await admin.query(
        `INSERT INTO admission (id, organization_id, patient_id, provider_entity_id, service_address_state, status, admission_at)
         VALUES ($1,$2,$3,$4,'OR','active','2026-05-01')`,
        [RB_ADMISSION, ORG, RB_PATIENT, peId],
      );
      await admin.query(
        `INSERT INTO level_of_care_period (id, organization_id, admission_id, level_of_care, status, effective_at)
         VALUES ($1,$2,$3,'routine_home_care','active','2026-05-01')`,
        [LOC_1, ORG, RB_ADMISSION],
      );
      const arrangement = await admin.query(
        `INSERT INTO rb_arrangement (organization_id, patient_id, provider_entity_id, nf_facility_mdm_id,
         nf_facility_name_snapshot, effective_from, contract_document_id, contract_started_at,
         nf_per_diem_routine_cents, nf_per_diem_resp_cents, nf_per_diem_gip_cents, pass_through_pct,
         retention_pct, state, created_by_membership_id, updated_by_membership_id)
       VALUES ($1,$2,$3,$4,'NF','2026-05-01',gen_random_uuid(),'2026-05-01',
         20000,25000,80000,95,5,'ACTIVE',$5,$5) RETURNING id`,
        [ORG, RB_PATIENT, peId, nfFacilityId, USER],
      );
      const arrangementId = arrangement.rows[0].id;
      const location = await admin.query(
        `INSERT INTO location (provider_entity_id, name, address_line1, city, state, postal_code, timezone)
         VALUES ($1,'Synthetic R&B Site','1 Test Way','Test City','OR','97000','America/Los_Angeles')
         RETURNING id`,
        [peId],
      );
      const locationId = location.rows[0].id as string;
      await admin.query("UPDATE rb_arrangement SET location_id=$2 WHERE id=$1", [
        arrangementId,
        locationId,
      ]);
      await admin.query(
        `INSERT INTO patient_address
           (id,patient_id,organization_id,provider_entity_id,kind,line1,city,state,postal_code,
            country,is_primary,effective_from,facility_id)
         VALUES ($1,$2,$3,$4,'facility','1 Synthetic Way','Test City','OR','97000','US',true,'2026-05-01',$5)`,
        [patientAddressId, RB_PATIENT, ORG, peId, nfFacilityId],
      );
      const rbLocPeriodReader = locPeriodReader([
        {
          id: LOC_1,
          levelOfCare: "routine_home_care",
          effectiveAt: new Date("2026-05-01"),
          endedAt: null,
        },
      ]);
      await admin.query(
        `INSERT INTO rb_day (organization_id, provider_entity_id, location_id, patient_id, rb_arrangement_id, service_date,
         loc_of_day, loc_period_id_snapshot, per_diem_cents_snapshot, status)
         SELECT $1,$2,$3,$4,$5,DATE '2026-05-01' + day_offset,'RHC',$6,20000,'billable'
         FROM generate_series(0,30) AS day_offset`,
        [ORG, peId, locationId, RB_PATIENT, arrangementId, LOC_1],
      );
      const rbDay = await admin.query(
        "SELECT id FROM rb_day WHERE organization_id=$1 AND patient_id=$2 AND service_date='2026-05-05'",
        [ORG, RB_PATIENT],
      );
      const rbDayId = rbDay.rows[0].id;
      const m6Reader = createAdmissionLocPeriodsReader(handle.db);
      const patientAddressReader = buildPatientAddressReader(handle.db);

      const svc = buildDrizzleM24WriteServiceWithCadence(
        m6Reader,
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        rbLocPeriodReader,
        noEncounters(),
        undefined,
        {
          async residenceAt(organizationId, patientId, asOfDate) {
            return patientAddressReader.residenceAt(organizationId, patientId, asOfDate);
          },
          async residencesBetweenInTransaction(transaction, organizationId, patientId, from, to) {
            const read = patientAddressReader.residencesBetweenInTransaction;
            if (!read) throw new Error("transaction-bound M5 residence reader unavailable");
            const rows = await read(transaction, organizationId, patientId, from, to);
            return rows.flatMap((row) =>
              row.addressId ? [{ ...row, addressId: row.addressId }] : [],
            );
          },
        },
      );
      const actor = { organizationId: ORG, userId: USER, roles: [], providerEntityIds: [peId] };
      const request = {
        patientId: RB_PATIENT,
        admissionId: RB_ADMISSION,
        providerEntityId: peId,
        serviceFrom: "2026-05-01",
        serviceTo: "2026-05-31",
        kind: "rb_only" as const,
        rbArrangementId: arrangementId,
      };
      const attempts = await Promise.allSettled([
        svc.assembleClaim(actor, request),
        svc.assembleClaim(actor, request),
      ]);
      const assembled = attempts.filter((attempt) => attempt.status === "fulfilled");
      const refused = attempts.filter((attempt) => attempt.status === "rejected");
      expect(assembled).toHaveLength(1);
      expect(refused).toHaveLength(1);
      if (assembled[0]?.status !== "fulfilled" || refused[0]?.status !== "rejected") {
        throw new Error("Concurrent assembly did not produce one winner and one refusal");
      }
      expect(refused[0].reason).toMatchObject({ code: "MEDICAID_RB_DAYS_ALREADY_ASSIGNED" });
      const claim = assembled[0].value;
      const lines = await admin.query(
        "SELECT id, revenue_code, q_code, level_of_care, is_rb, rb_day_id, location_id, rate_at_assembly_cents, state_rate_schedule_id_snapshot FROM medicaid_claim_line WHERE medicaid_claim_id=$1",
        [claim.id],
      );
      expect(lines.rows).toHaveLength(31);
      expect(lines.rows.find((line) => line.rb_day_id === rbDayId)).toMatchObject({
        revenue_code: "0658",
        q_code: "Q5003",
        level_of_care: "NF_RB",
        is_rb: true,
        rb_day_id: rbDayId,
        location_id: locationId,
        rate_at_assembly_cents: 20000,
        state_rate_schedule_id_snapshot: null,
      });
      const rbDayAfter = await admin.query(
        "SELECT status, medicaid_claim_line_id FROM rb_day WHERE id=$1",
        [rbDayId],
      );
      expect(rbDayAfter.rows[0].status).toBe("billed");
      expect(rbDayAfter.rows[0].medicaid_claim_line_id).toBe(
        lines.rows.find((line) => line.rb_day_id === rbDayId)?.id,
      );

      // Model a legacy draft whose saved lines still match its owned day subset, but whose service
      // window now includes another authoritative RHC date. Validation must check the current M6
      // expected set rather than trusting the saved 31-line snapshot.
      await admin.query("UPDATE medicaid_claim SET service_to='2026-06-01' WHERE id=$1", [
        claim.id,
      ]);
      const validationRunsBeforeCompletenessCheck = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_validation_run WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, claim.id],
      );
      await expect(
        svc.validateClaim({ organizationId: ORG, userId: USER, roles: [] }, claim.id),
      ).rejects.toMatchObject({
        code: "MEDICAID_RB_DAYS_MISSING_MATERIALIZATION",
        statusCode: 409,
      });
      const validationRunsAfterCompletenessCheck = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_validation_run WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, claim.id],
      );
      expect(validationRunsAfterCompletenessCheck.rows[0].n).toBe(
        validationRunsBeforeCompletenessCheck.rows[0].n,
      );
      await admin.query("UPDATE medicaid_claim SET service_to='2026-05-31' WHERE id=$1", [
        claim.id,
      ]);

      await admin.query(
        "UPDATE level_of_care_period SET level_of_care='general_inpatient_care' WHERE organization_id=$1 AND id=$2",
        [ORG, LOC_1],
      );
      const validationRunsBefore = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_validation_run WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, claim.id],
      );
      await expect(
        svc.validateClaim({ organizationId: ORG, userId: USER, roles: [] }, claim.id),
      ).rejects.toMatchObject({ code: "MEDICAID_RB_DAY_LOC_SNAPSHOT_STALE", statusCode: 409 });
      const validationRunsAfter = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_validation_run WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, claim.id],
      );
      expect(validationRunsAfter.rows[0].n).toBe(validationRunsBefore.rows[0].n);

      const ownershipBeforeArrangementBoundary = await admin.query(
        `SELECT id, status, medicaid_claim_line_id, version FROM rb_day
          WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'
          ORDER BY service_date, id`,
        [ORG, RB_PATIENT],
      );
      const waitForReleaseLockWaiter = async (): Promise<void> => {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const waiting = await admin.query(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE usename='chartwarden_app' AND wait_event_type='Lock'`,
          );
          if (waiting.rows[0].n >= 1) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error("Timed out waiting for the abandonment transaction's M24 lock");
      };
      await admin.query("BEGIN");
      await admin.query(
        "SELECT id FROM rb_arrangement WHERE organization_id=$1 AND id=$2 FOR UPDATE",
        [ORG, arrangementId],
      );
      const arrangementRace = svc.abandonClaim(actor, claim.id, {
        expectedVersion: claim.version,
        reason: "Review a terminated arrangement boundary before any day ownership is released.",
      });
      void arrangementRace.catch(() => undefined);
      await waitForReleaseLockWaiter();
      await admin.query(
        `UPDATE rb_arrangement SET state='TERMINATED', contract_terminated_at='2026-05-15T00:00:00Z'
          WHERE organization_id=$1 AND id=$2`,
        [ORG, arrangementId],
      );
      await admin.query("COMMIT");
      await expect(arrangementRace).rejects.toMatchObject({
        code: "MEDICAID_RB_ARRANGEMENT_DATE_MISMATCH",
        statusCode: 409,
      });
      await admin.query(
        `UPDATE rb_arrangement SET state='ACTIVE', contract_terminated_at=NULL
          WHERE organization_id=$1 AND id=$2`,
        [ORG, arrangementId],
      );
      const ownershipAfterArrangementBoundary = await admin.query(
        `SELECT id, status, medicaid_claim_line_id, version FROM rb_day
          WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'
          ORDER BY service_date, id`,
        [ORG, RB_PATIENT],
      );
      expect(ownershipAfterArrangementBoundary.rows).toEqual(
        ownershipBeforeArrangementBoundary.rows,
      );

      // A transfer-out is an authoritative, exclusive M6 stay end: the transfer date itself cannot
      // remain billable. The real M6 claim reader below resolves this persisted synthetic event.
      await admin.query(
        "UPDATE level_of_care_period SET level_of_care='routine_home_care' WHERE organization_id=$1 AND id=$2",
        [ORG, LOC_1],
      );
      const transferOut = await admin.query(
        `INSERT INTO transfer_event
           (organization_id, admission_id, direction, effective_at, period_sequence_at_transfer,
            receiving_care_setting)
         VALUES ($1,$2,'out','2026-05-31',1,'facility') RETURNING id`,
        [ORG, RB_ADMISSION],
      );
      await admin.query(
        `UPDATE admission SET status='discharged', discharged_at='2026-05-31T12:00:00Z'
          WHERE organization_id=$1 AND id=$2`,
        [ORG, RB_ADMISSION],
      );

      // Race a locked M6 clinical correction with abandonment. The M24 request waits for M6's
      // admission lock, then classifies from the committed GIP period instead of its earlier RHC read.
      await admin.query("BEGIN");
      await admin.query("SELECT id FROM admission WHERE organization_id=$1 AND id=$2 FOR UPDATE", [
        ORG,
        RB_ADMISSION,
      ]);
      const releasePromise = svc.abandonClaim(actor, claim.id, {
        expectedVersion: claim.version,
        reason:
          "Correct the draft after the admission level-of-care classification changed before submission.",
      });
      void releasePromise.catch(() => undefined);
      await waitForReleaseLockWaiter();
      await admin.query(
        "UPDATE level_of_care_period SET level_of_care='general_inpatient_care' WHERE organization_id=$1 AND id=$2",
        [ORG, LOC_1],
      );
      await admin.query("COMMIT");

      const originalLinesBeforeAbandonment = await admin.query(
        `SELECT id, rb_day_id, charges_cents, rate_at_assembly_cents
           FROM medicaid_claim_line WHERE organization_id=$1 AND medicaid_claim_id=$2 ORDER BY line_number`,
        [ORG, claim.id],
      );
      const release = await releasePromise;
      expect(release).toMatchObject({
        state: "ABANDONED",
        roomAndBoardRelease: {
          releasedDayCount: 31,
          billableDayCount: 0,
          excludedDayCount: 30,
          voidedDayCount: 1,
        },
      });
      const historicalLinesAfterAbandonment = await admin.query(
        `SELECT id, rb_day_id, charges_cents, rate_at_assembly_cents
           FROM medicaid_claim_line WHERE organization_id=$1 AND medicaid_claim_id=$2 ORDER BY line_number`,
        [ORG, claim.id],
      );
      expect(historicalLinesAfterAbandonment.rows).toEqual(originalLinesBeforeAbandonment.rows);
      const releasedDays = await admin.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status='excluded' AND medicaid_claim_line_id IS NULL)::int AS excluded,
                count(*) FILTER (WHERE status='voided' AND medicaid_claim_line_id IS NULL)::int AS voided,
                count(*) FILTER (WHERE exclusion_reason='general inpatient day (IPU is the place of service)')::int AS gip_reason
           FROM rb_day WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'`,
        [ORG, RB_PATIENT],
      );
      expect(releasedDays.rows[0]).toEqual({ total: 31, excluded: 30, voided: 1, gip_reason: 30 });
      const ownershipBeforeReleasedDaySweep = await admin.query(
        `SELECT id, status, medicaid_claim_line_id, version FROM rb_day
          WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'
          ORDER BY service_date, id`,
        [ORG, RB_PATIENT],
      );
      const postReleaseSweep = buildDrizzleRbDaySweepStore({
        db: handle.db,
        locPeriods: {
          periodsForPatient: (organizationId, patientId, range) =>
            levelOfCarePeriodsForPatientForOrg(handle.db, organizationId, patientId, range),
          periodsForPatientInTransaction: (transaction, organizationId, patientId, range) =>
            levelOfCarePeriodsForPatientInTransaction(
              transaction,
              organizationId,
              patientId,
              range,
            ),
          lockPatientAdmissionsInTransaction: (transaction, organizationId, patientId) =>
            lockPatientAdmissionsInTransaction(transaction, organizationId, patientId),
        },
        coverages: buildPatientCoverageReader(handle.db),
      });
      // This tenant-wide sweep may materialize other synthetic patients seeded by earlier tests in
      // this suite. The invariant here is that the released claim's exact rows remain unchanged.
      await postReleaseSweep.sweepPendingDays(ORG, "2026-05-31");
      const ownershipAfterReleasedDaySweep = await admin.query(
        `SELECT id, status, medicaid_claim_line_id, version FROM rb_day
          WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'
          ORDER BY service_date, id`,
        [ORG, RB_PATIENT],
      );
      expect(ownershipAfterReleasedDaySweep.rows).toEqual(ownershipBeforeReleasedDaySweep.rows);
      const originalDayIds = originalLinesBeforeAbandonment.rows.map(
        (line) => line.rb_day_id as string,
      );
      const ownershipAudit = await admin.query(
        `SELECT count(*)::int AS released,
                count(*) FILTER (WHERE before->>'status'='billed'
                                  AND before->>'medicaid_claim_line_id' IS NOT NULL
                                  AND after->>'status' IN ('excluded','voided')
                                  AND after->>'medicaid_claim_line_id' IS NULL
                                  AND actor_user_id=$3)::int AS attributed
           FROM audit_event
          WHERE organization_id=$1 AND resource_kind='rb_day' AND event_type='rb_day.update'
            AND resource_id = ANY($2::uuid[]) AND after->>'status' IN ('excluded','voided')`,
        [ORG, originalDayIds, USER],
      );
      expect(ownershipAudit.rows[0]).toEqual({ released: 31, attributed: 31 });
      const releaseHistory = await admin.query(
        `SELECT from_state, to_state, reason, actor_membership_id
           FROM medicaid_claim_state_history WHERE organization_id=$1 AND medicaid_claim_id=$2
           ORDER BY at DESC LIMIT 1`,
        [ORG, claim.id],
      );
      expect(releaseHistory.rows[0]).toMatchObject({
        from_state: "DRAFT",
        to_state: "ABANDONED",
        reason: expect.stringContaining("Correct the draft after the admission level-of-care"),
        actor_membership_id: USER,
      });
      await expect(svc.validateClaim(actor, claim.id)).rejects.toMatchObject({
        code: "MEDICAID_CLAIM_ABANDONED",
        statusCode: 409,
      });

      await admin.query("DELETE FROM transfer_event WHERE id=$1", [transferOut.rows[0].id]);
      await admin.query(
        `UPDATE admission SET status='active', discharged_at=NULL
          WHERE organization_id=$1 AND id=$2`,
        [ORG, RB_ADMISSION],
      );
      // Reset the synthetic terminal day to a system-derived excluded state for the next fixture
      // phase; ordinary lifecycle processing intentionally leaves a `voided` row terminal after the
      // stay-end evidence is gone. The following RHC re-evaluation must restore it from this snapshot.
      await admin.query(
        `UPDATE rb_day SET status='excluded', exclusion_reason='general inpatient day (IPU is the place of service)', version=version+1
          WHERE organization_id=$1 AND patient_id=$2 AND service_date='2026-05-31'
            AND status='voided' AND medicaid_claim_line_id IS NULL`,
        [ORG, RB_PATIENT],
      );
      await admin.query(
        "UPDATE level_of_care_period SET level_of_care='routine_home_care' WHERE organization_id=$1 AND id=$2",
        [ORG, LOC_1],
      );
      const rbLocPeriods: RbLocPeriodsPort = {
        periodsForPatient: (organizationId, patientId, range) =>
          levelOfCarePeriodsForPatientForOrg(handle.db, organizationId, patientId, range),
        periodsForPatientInTransaction: (tx, organizationId, patientId, range) =>
          levelOfCarePeriodsForPatientInTransaction(tx, organizationId, patientId, range),
        lockPatientAdmissionsInTransaction: (tx, organizationId, patientId) =>
          lockPatientAdmissionsInTransaction(tx, organizationId, patientId),
      };
      expect(
        await reevaluateRbDaysFrom(
          { db: handle.db, locPeriods: rbLocPeriods },
          ORG,
          RB_PATIENT,
          "2026-05-01",
        ),
      ).toBe(31);
      const overrideDays = await admin.query(
        `SELECT id, service_date, version FROM rb_day
          WHERE organization_id=$1 AND patient_id=$2 AND service_date IN ('2026-05-06','2026-05-07')
          ORDER BY service_date`,
        [ORG, RB_PATIENT],
      );
      const explicitlyExcludedDay = overrideDays.rows.find(
        (row) => row.service_date.toISOString().slice(0, 10) === "2026-05-06",
      );
      const annotatedBillableDay = overrideDays.rows.find(
        (row) => row.service_date.toISOString().slice(0, 10) === "2026-05-07",
      );
      if (!explicitlyExcludedDay || !annotatedBillableDay) {
        throw new Error("Synthetic override days were not materialized");
      }
      await svc.overrideRbDay(actor, explicitlyExcludedDay.id, {
        expectedVersion: explicitlyExcludedDay.version,
        status: "excluded",
        exclusionReason: "Synthetic operator-reviewed exclusion for this service date.",
      });
      await svc.overrideRbDay(actor, annotatedBillableDay.id, {
        expectedVersion: annotatedBillableDay.version,
        status: "billable",
        exclusionReason:
          "Synthetic operator authorization retained for the billable classification.",
      });
      const correctedClaim = await svc.assembleClaim(actor, request);
      expect(correctedClaim.id).not.toBe(claim.id);
      const correctedLines = await admin.query(
        `SELECT id, rb_day_id, charges_cents, rate_at_assembly_cents
           FROM medicaid_claim_line WHERE organization_id=$1 AND medicaid_claim_id=$2 ORDER BY line_number`,
        [ORG, correctedClaim.id],
      );
      expect(correctedLines.rows).toHaveLength(30);
      expect(correctedLines.rows.every((line) => line.charges_cents === 20000)).toBe(true);
      expect(
        correctedLines.rows.every(
          (line) => !originalLinesBeforeAbandonment.rows.some((oldLine) => oldLine.id === line.id),
        ),
      ).toBe(true);

      const tenantMismatchActor = {
        organizationId: "88888888-8888-4888-8888-888888888888",
        userId: USER,
        roles: [],
      };
      await expect(
        svc.abandonClaim(tenantMismatchActor, correctedClaim.id, {
          expectedVersion: correctedClaim.version,
          reason: "Check tenant isolation with a synthetic organization mismatch attempt.",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
      await expect(
        svc.abandonClaim(
          { ...actor, providerEntityIds: ["88888888-8888-4888-8888-888888888888"] },
          correctedClaim.id,
          {
            expectedVersion: correctedClaim.version,
            reason: "Check provider authorization with a synthetic provider mismatch attempt.",
          },
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

      // Stale versions, absent reasons, malformed line↔day identity and any prior attempt must leave
      // the complete current ownership footprint untouched.
      const rowsBeforeRefusals = await admin.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status='billed' AND medicaid_claim_line_id IS NOT NULL)::int AS owned
           FROM rb_day WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'`,
        [ORG, RB_PATIENT],
      );
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: correctedClaim.version - 1,
          reason:
            "Correct the draft after an intentionally stale version check in this synthetic test.",
        }),
      ).rejects.toMatchObject({ code: "STALE_VERSION", statusCode: 409 });
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, { expectedVersion: correctedClaim.version }),
      ).rejects.toMatchObject({ code: "MEDICAID_RB_ABANDON_REASON_REQUIRED", statusCode: 409 });
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: correctedClaim.version,
          reason: "too short",
        }),
      ).rejects.toMatchObject({ code: "MEDICAID_RB_ABANDON_REASON_REQUIRED", statusCode: 409 });
      await admin.query(
        `UPDATE medicaid_claim SET rb_day_count_snapshot=rb_day_count_snapshot+1
          WHERE organization_id=$1 AND id=$2`,
        [ORG, correctedClaim.id],
      );
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: correctedClaim.version,
          reason: "Check that a stale day-count snapshot cannot release any reservation.",
        }),
      ).rejects.toMatchObject({
        code: "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT",
        statusCode: 409,
      });
      await admin.query(
        `UPDATE medicaid_claim SET rb_day_count_snapshot=rb_day_count_snapshot-1
          WHERE organization_id=$1 AND id=$2`,
        [ORG, correctedClaim.id],
      );
      const dayLineToCorrupt = correctedLines.rows.find((line) => line.rb_day_id === rbDayId);
      if (!dayLineToCorrupt) throw new Error("Expected corrected claim line was not found");
      const nonexistentDayId = randomUUID();
      await admin.query("UPDATE medicaid_claim_line SET rb_day_id=$2 WHERE id=$1", [
        dayLineToCorrupt.id,
        nonexistentDayId,
      ]);
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: correctedClaim.version,
          reason: "Correct the draft after an ownership identity inconsistency was detected.",
        }),
      ).rejects.toMatchObject({
        code: "MEDICAID_RB_OWNERSHIP_FOOTPRINT_INCONSISTENT",
        statusCode: 409,
      });
      await admin.query("UPDATE medicaid_claim_line SET rb_day_id=$2 WHERE id=$1", [
        dayLineToCorrupt.id,
        rbDayId,
      ]);

      const attempt = await admin.query(
        `INSERT INTO medicaid_submission
           (organization_id, medicaid_claim_id, provider_entity_id, service_state, channel,
            medicaid_claim_control_number, attempt_index, adapter_vendor, adapter_version, result)
         VALUES ($1,$2,$3,'OR','direct_mmis',$4,0,'synthetic-test','1','timeout')
         RETURNING id`,
        [ORG, correctedClaim.id, peId, correctedClaim.medicaidClaimControlNumber],
      );
      await admin.query(
        "UPDATE medicaid_claim SET state='ACK_REJECTED' WHERE organization_id=$1 AND id=$2",
        [ORG, correctedClaim.id],
      );
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: correctedClaim.version,
          reason: "Keep rejected submission evidence under the later claim lifecycle workflow.",
        }),
      ).rejects.toMatchObject({
        code: "MEDICAID_RB_ABANDONMENT_STATE_UNSUPPORTED",
        statusCode: 409,
      });
      await admin.query(
        "UPDATE medicaid_claim SET state='DRAFT' WHERE organization_id=$1 AND id=$2",
        [ORG, correctedClaim.id],
      );
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: correctedClaim.version,
          reason: "Correct the draft after a prior synthetic timeout attempt was recorded.",
        }),
      ).rejects.toMatchObject({ code: "MEDICAID_RB_SUBMISSION_EVIDENCE_PRESENT", statusCode: 409 });
      const rowsAfterRefusals = await admin.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status='billed' AND medicaid_claim_line_id IS NOT NULL)::int AS owned
           FROM rb_day WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'`,
        [ORG, RB_PATIENT],
      );
      expect(rowsAfterRefusals.rows).toEqual(rowsBeforeRefusals.rows);
      await admin.query("DELETE FROM medicaid_submission WHERE id=$1", [attempt.rows[0].id]);
      await admin.query(
        "UPDATE medicaid_claim SET state='FAILED_MEDICARE_PRIMARY' WHERE organization_id=$1 AND id=$2",
        [ORG, correctedClaim.id],
      );
      await expect(
        svc.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: correctedClaim.version,
          reason: "Correct a primary-claim workflow that is outside the L2 draft release scope.",
        }),
      ).rejects.toMatchObject({
        code: "MEDICAID_RB_ABANDONMENT_STATE_UNSUPPORTED",
        statusCode: 409,
      });
      await admin.query(
        "UPDATE medicaid_claim SET state='DRAFT' WHERE organization_id=$1 AND id=$2",
        [ORG, correctedClaim.id],
      );

      const ownedDayIds = correctedLines.rows.map((line) => line.rb_day_id as string);
      const stateHistoryCountBeforeRollback = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_claim_state_history WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, correctedClaim.id],
      );
      const rbReleaseAuditCountBeforeRollback = await admin.query(
        `SELECT count(*)::int AS n FROM audit_event
          WHERE organization_id=$1 AND resource_kind='rb_day' AND event_type='rb_day.update'
            AND resource_id = ANY($2::uuid[]) AND after->>'medicaid_claim_line_id'='null'`,
        [ORG, ownedDayIds],
      );
      const daysBeforeRollback = await admin.query(
        `SELECT id, status, medicaid_claim_line_id, version FROM rb_day
          WHERE organization_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
        [ORG, ownedDayIds],
      );
      await admin.query("CREATE SEQUENCE public.m24_l2_release_rollback_probe_seq START 1");
      await admin.query(`
        CREATE FUNCTION public.m24_l2_release_rollback_probe() RETURNS trigger
        LANGUAGE plpgsql AS $fn$
        DECLARE call_number bigint;
        BEGIN
          IF OLD.status='billed' AND OLD.medicaid_claim_line_id IS NOT NULL
             AND NEW.status<>'billed' AND NEW.medicaid_claim_line_id IS NULL THEN
            call_number := nextval('public.m24_l2_release_rollback_probe_seq');
            IF call_number=4 THEN
              RAISE EXCEPTION 'synthetic rollback probe after three R&B day updates' USING ERRCODE='23514';
            END IF;
          END IF;
          RETURN NEW;
        END $fn$`);
      await admin.query(`
        CREATE TRIGGER m24_l2_release_rollback_probe
        BEFORE UPDATE ON rb_day FOR EACH ROW
        EXECUTE FUNCTION public.m24_l2_release_rollback_probe()`);
      await admin.query(
        "GRANT USAGE ON SEQUENCE public.m24_l2_release_rollback_probe_seq TO chartwarden_app",
      );
      try {
        await expect(
          svc.abandonClaim(actor, correctedClaim.id, {
            expectedVersion: correctedClaim.version,
            reason:
              "Exercise transaction rollback after an intermediate synthetic day release update.",
          }),
        ).rejects.toMatchObject({ cause: { code: "23514" } });
        const rollbackProbeCount = await admin.query(
          "SELECT last_value::int AS n FROM public.m24_l2_release_rollback_probe_seq",
        );
        expect(rollbackProbeCount.rows[0].n).toBe(4);
      } finally {
        await admin.query("DROP TRIGGER IF EXISTS m24_l2_release_rollback_probe ON rb_day");
        await admin.query("DROP FUNCTION IF EXISTS public.m24_l2_release_rollback_probe()");
        await admin.query("DROP SEQUENCE IF EXISTS public.m24_l2_release_rollback_probe_seq");
      }
      const daysAfterRollback = await admin.query(
        `SELECT id, status, medicaid_claim_line_id, version FROM rb_day
          WHERE organization_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
        [ORG, ownedDayIds],
      );
      expect(daysAfterRollback.rows).toEqual(daysBeforeRollback.rows);
      const stateHistoryCountAfterRollback = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_claim_state_history WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, correctedClaim.id],
      );
      expect(stateHistoryCountAfterRollback.rows[0].n).toBe(
        stateHistoryCountBeforeRollback.rows[0].n,
      );
      const rbReleaseAuditCountAfterRollback = await admin.query(
        `SELECT count(*)::int AS n FROM audit_event
          WHERE organization_id=$1 AND resource_kind='rb_day' AND event_type='rb_day.update'
            AND resource_id = ANY($2::uuid[]) AND after->>'medicaid_claim_line_id'='null'`,
        [ORG, ownedDayIds],
      );
      expect(rbReleaseAuditCountAfterRollback.rows[0].n).toBe(
        rbReleaseAuditCountBeforeRollback.rows[0].n,
      );

      const excludedStatusAfterAssembly = await admin.query(
        `SELECT status, exclusion_reason, medicaid_claim_line_id FROM rb_day WHERE id=$1`,
        [explicitlyExcludedDay.id],
      );
      expect(excludedStatusAfterAssembly.rows[0]).toEqual({
        status: "excluded",
        exclusion_reason: "Synthetic operator-reviewed exclusion for this service date.",
        medicaid_claim_line_id: null,
      });
      const savedOverrideLine = correctedLines.rows.find(
        (line) => line.rb_day_id === annotatedBillableDay.id,
      );
      if (!savedOverrideLine) throw new Error("Expected annotated billable day was not assembled");

      // A real claim-row state update provides the submit/abandon race with a reachable READY state.
      // Electronic transmission is still disabled, so neither ordering may create a submission row.
      await admin.query(
        "UPDATE medicaid_claim SET state='READY', version=version+1 WHERE organization_id=$1 AND id=$2",
        [ORG, correctedClaim.id],
      );
      const readyVersion = correctedClaim.version + 1;
      const firstAppName = "m24-l3-rb-abandon-primary";
      const secondAppName = "m24-l3-rb-abandon-secondary";
      const revalidationAppName = "m24-l3-rb-revalidation";
      const waitForNamedLockWaiters = async (minimum: number): Promise<void> => {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const waiting = await admin.query(
            `SELECT count(*)::int AS n
               FROM pg_stat_activity
              WHERE application_name = ANY($1::text[]) AND wait_event_type='Lock'`,
            [[firstAppName, secondAppName, revalidationAppName]],
          );
          if (waiting.rows[0].n >= minimum) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const activeAppQueries = await admin.query(
          `SELECT pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocking_pids,
                  left(query, 140) AS query
             FROM pg_stat_activity WHERE application_name = ANY($1::text[])
             ORDER BY pid`,
          [[firstAppName, secondAppName, revalidationAppName]],
        );
        throw new Error(
          `Timed out waiting for ${minimum} independent application lock waiters; sessions: ${JSON.stringify(activeAppQueries.rows)}; pools: ${JSON.stringify({ primary: primaryAbandonHandle ? { total: primaryAbandonHandle.pool.totalCount, idle: primaryAbandonHandle.pool.idleCount, waiting: primaryAbandonHandle.pool.waitingCount } : null, secondary: secondHandle ? { total: secondHandle.pool.totalCount, idle: secondHandle.pool.idleCount, waiting: secondHandle.pool.waitingCount } : null })}`,
        );
      };
      let resumePrimaryAbandon!: () => void;
      let signalPrimaryAtResidence!: () => void;
      const primaryResidenceGate = new Promise<void>((resolve) => {
        resumePrimaryAbandon = resolve;
      });
      const primaryAtResidence = new Promise<void>((resolve) => {
        signalPrimaryAtResidence = resolve;
      });
      primaryAbandonHandle = createDbClient({
        connectionString: appRoleUrl(DB_URL as string),
        pool: { application_name: firstAppName },
      });
      const primaryAddressReader = buildPatientAddressReader(primaryAbandonHandle.db);
      const primaryService = buildDrizzleM24WriteServiceWithCadence(
        createAdmissionLocPeriodsReader(primaryAbandonHandle.db),
        primaryAbandonHandle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        rbLocPeriodReader,
        noEncounters(),
        undefined,
        {
          async residenceAt(organizationId, patientId, asOfDate) {
            return primaryAddressReader.residenceAt(organizationId, patientId, asOfDate);
          },
          async residencesBetweenInTransaction(transaction, organizationId, patientId, from, to) {
            const read = primaryAddressReader.residencesBetweenInTransaction;
            if (!read) throw new Error("transaction-bound M5 residence reader unavailable");
            const rows = await read(transaction, organizationId, patientId, from, to);
            signalPrimaryAtResidence();
            await primaryResidenceGate;
            return rows.flatMap((row) =>
              row.addressId ? [{ ...row, addressId: row.addressId }] : [],
            );
          },
        },
      );
      secondHandle = createDbClient({
        connectionString: appRoleUrl(DB_URL as string),
        pool: { application_name: secondAppName },
      });
      const revalidationClient = createDbClient({
        connectionString: appRoleUrl(DB_URL as string),
        pool: { application_name: revalidationAppName },
      });
      revalidationHandle = revalidationClient;
      const secondAddressReader = buildPatientAddressReader(secondHandle.db);
      const competingAbandonService = buildDrizzleM24WriteServiceWithCadence(
        m6Reader,
        secondHandle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        rbLocPeriodReader,
        noEncounters(),
        undefined,
        {
          async residenceAt(organizationId, patientId, asOfDate) {
            return secondAddressReader.residenceAt(organizationId, patientId, asOfDate);
          },
          async residencesBetweenInTransaction(transaction, organizationId, patientId, from, to) {
            const read = secondAddressReader.residencesBetweenInTransaction;
            if (!read) throw new Error("transaction-bound M5 residence reader unavailable");
            const rows = await read(transaction, organizationId, patientId, from, to);
            return rows.flatMap((row) =>
              row.addressId ? [{ ...row, addressId: row.addressId }] : [],
            );
          },
        },
      );
      const priorValidationRuns = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_validation_run WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, correctedClaim.id],
      );
      let lifecycleApp: ReturnType<typeof buildServer> | null = null;
      let abandonRoutePromise: PromiseLike<{ statusCode: number; json(): unknown }> | null = null;
      let abandonRouteResult: { statusCode: number; body: Record<string, unknown> } | null = null;
      let concurrentAbandonPromise: ReturnType<typeof svc.abandonClaim> | null = null;
      let assemblyPromise: ReturnType<typeof svc.assembleClaim> | null = null;
      let submitPromise: ReturnType<typeof primaryService.submitClaim> | null = null;
      let revalidationPromise: Promise<void> | null = null;
      let revalidationOutboxEvents = 0;
      try {
        resetAuthorizationContract();
        resetRbacEngine();
        resetAbacRegistry();
        registerEffectivePermissionResolver(
          createInMemoryEffectivePermissionStore([
            {
              orgId: ORG,
              userId: USER,
              grants: [
                {
                  roleKey: "billing_manager",
                  enabled: true,
                  expiresAt: null,
                  permissionKeys: [...M24_PERMISSION_KEY_LIST],
                },
              ],
            },
          ]).store,
        );
        const predicates = createPredicateRegistry();
        for (const [name, predicate] of Object.entries(
          buildM24AbacPredicates({
            resolver: buildDrizzleM24AbacResolver(primaryAbandonHandle.db),
          }),
        )) {
          predicates.register(name, predicate);
        }
        predicates.register("step_up_recent", async () => true);
        registerAbacRegistry(predicates);
        lifecycleApp = buildServer({
          authenticate(request: FastifyRequest) {
            request.context.userId = USER;
            request.context.organizationId = ORG;
            request.context.roles = ["billing_manager"];
            request.context.providerEntityIds = [peId];
            request.context.attributes.stepUpRecent = true;
          },
          security: { rateLimitEnabled: false },
        });
        registerClaimsRoutes(lifecycleApp, {
          readService: buildDrizzleM24ReadService(primaryAbandonHandle.db),
          writeService: primaryService,
        });
        abandonRoutePromise = lifecycleApp.inject({
          method: "POST",
          url: `/api/v1/medicaid-claims/${correctedClaim.id}/abandon`,
          headers: {
            "idempotency-key": `live-rb-abandon-${randomUUID()}`,
            "if-match": String(readyVersion),
          },
          payload: {
            reason: "Correct the draft after the approved synthetic billing review completed.",
          },
        });
        void Promise.resolve(abandonRoutePromise).catch(() => undefined);
        await Promise.race([
          primaryAtResidence,
          new Promise<void>((_, reject) =>
            setTimeout(() => reject(new Error("primary abandonment did not reach M5")), 10_000),
          ),
        ]);
        const primaryTransaction = await admin.query(
          `SELECT pid, state FROM pg_stat_activity WHERE application_name=$1`,
          [firstAppName],
        );
        expect(primaryTransaction.rows).toHaveLength(1);
        expect(primaryTransaction.rows[0].state).toBe("idle in transaction");
        concurrentAbandonPromise = competingAbandonService.abandonClaim(actor, correctedClaim.id, {
          expectedVersion: readyVersion,
          reason:
            "Repeat the same authorized correction request concurrently from another connection.",
        });
        void concurrentAbandonPromise.catch(() => undefined);
        await waitForNamedLockWaiters(1);
        const secondaryBlockers = await admin.query(
          `SELECT pg_blocking_pids(pid) AS blockers
             FROM pg_stat_activity WHERE application_name=$1`,
          [secondAppName],
        );
        expect(secondaryBlockers.rows).toHaveLength(1);
        expect(secondaryBlockers.rows[0].blockers).toContain(primaryTransaction.rows[0].pid);
        const competingOutcomeBeforeRelease = await Promise.race([
          concurrentAbandonPromise.then(
            () => "fulfilled",
            (error: unknown) =>
              `rejected:${
                typeof error === "object" && error !== null && "code" in error
                  ? String(error.code)
                  : "unknown"
              }`,
          ),
          new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 100)),
        ]);
        expect(competingOutcomeBeforeRelease).toBe("pending");
        submitPromise = primaryService.submitClaim(actor, correctedClaim.id, {
          expectedVersion: readyVersion,
        });
        void submitPromise.catch(() => undefined);
        revalidationPromise = withOrgContext(
          revalidationClient.db,
          { organizationId: ORG, userId: USER },
          (tx) =>
            runMedicaidRevalidate(
              tx,
              {
                connection: {} as never,
                db: revalidationClient.db,
                outbox: {
                  async publish() {
                    revalidationOutboxEvents += 1;
                  },
                },
              },
              {
                organizationId: ORG,
                eventId: randomUUID(),
                eventName: "m5.patient.updated",
                patientId: RB_PATIENT,
              },
            ),
        );
        void revalidationPromise.catch(() => undefined);
        await waitForNamedLockWaiters(3);
        const namedLockWaiters = await admin.query(
          `SELECT application_name, count(*)::int AS n
             FROM pg_stat_activity
            WHERE application_name = ANY($1::text[]) AND wait_event_type='Lock'
            GROUP BY application_name`,
          [[firstAppName, secondAppName, revalidationAppName]],
        );
        const lockWaitCount = (applicationName: string): number =>
          namedLockWaiters.rows.find((row) => row.application_name === applicationName)?.n ?? 0;
        expect(lockWaitCount(firstAppName)).toBeGreaterThanOrEqual(1);
        expect(lockWaitCount(secondAppName)).toBeGreaterThanOrEqual(1);
        expect(lockWaitCount(revalidationAppName)).toBeGreaterThanOrEqual(1);
        assemblyPromise = svc.assembleClaim(actor, request);
        void assemblyPromise.catch(() => undefined);
        const assemblyBeforeRelease = await Promise.race([
          assemblyPromise.then(
            () => "fulfilled",
            () => "rejected",
          ),
          new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 10_000)),
        ]);
        expect(assemblyBeforeRelease).toBe("rejected");
      } finally {
        resumePrimaryAbandon();
        await lifecycleApp?.close();
        resetAuthorizationContract();
        resetRbacEngine();
        resetAbacRegistry();
      }
      const [abandonRace, concurrentAbandonRace, submitRace, assemblyRace] =
        await Promise.allSettled([
          abandonRoutePromise!,
          concurrentAbandonPromise!,
          submitPromise!,
          assemblyPromise!,
        ]);
      if (abandonRace.status === "fulfilled") {
        abandonRouteResult = {
          statusCode: abandonRace.value.statusCode,
          body: abandonRace.value.json() as Record<string, unknown>,
        };
      }
      expect(abandonRouteResult).not.toBeNull();
      expect(abandonRouteResult?.statusCode).toBe(200);
      expect(abandonRouteResult?.body).toMatchObject({
        state: "ABANDONED",
        roomAndBoardRelease: { releasedDayCount: 30 },
      });
      await revalidationPromise!;
      expect(revalidationOutboxEvents).toBe(0);
      const validationRunsAfterBackgroundRevalidation = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_validation_run WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, correctedClaim.id],
      );
      expect(validationRunsAfterBackgroundRevalidation.rows[0].n).toBe(
        priorValidationRuns.rows[0].n,
      );
      expect(abandonRace.status).toBe("fulfilled");
      expect(concurrentAbandonRace.status).toBe("rejected");
      if (concurrentAbandonRace.status !== "rejected") {
        throw new Error("The second concurrent abandonment unexpectedly succeeded");
      }
      expect(concurrentAbandonRace.reason).toMatchObject({
        code: "STALE_VERSION",
        statusCode: 409,
      });
      expect(submitRace.status).toBe("rejected");
      if (submitRace.status === "fulfilled") {
        throw new Error("Submission unexpectedly succeeded during the abandonment race");
      }
      expect(submitRace.reason).toMatchObject({ statusCode: expect.any(Number) });
      const concurrentSubmissions = await admin.query(
        "SELECT count(*)::int AS n FROM medicaid_submission WHERE organization_id=$1 AND medicaid_claim_id=$2",
        [ORG, correctedClaim.id],
      );
      expect(concurrentSubmissions.rows[0].n).toBe(0);
      const abandonedCorrectedClaim = await admin.query(
        "SELECT state FROM medicaid_claim WHERE organization_id=$1 AND id=$2",
        [ORG, correctedClaim.id],
      );
      expect(abandonedCorrectedClaim.rows[0].state).toBe("ABANDONED");
      const readableAbandonedClaim = await buildDrizzleM24ReadService(handle.db).getClaim(
        actor,
        correctedClaim.id,
      );
      expect(readableAbandonedClaim).toMatchObject({
        id: correctedClaim.id,
        state: "ABANDONED",
      });
      const overrideEvidenceAfterRelease = await admin.query(
        `SELECT day.status, day.exclusion_reason, day.medicaid_claim_line_id,
                line.medicaid_claim_id AS current_claim_id
           FROM rb_day day
           LEFT JOIN medicaid_claim_line line ON line.id=day.medicaid_claim_line_id
          WHERE day.id=$1`,
        [annotatedBillableDay.id],
      );
      expect(overrideEvidenceAfterRelease.rows[0]).toEqual({
        status: assemblyRace.status === "fulfilled" ? "billed" : "billable",
        exclusion_reason:
          "Synthetic operator authorization retained for the billable classification.",
        medicaid_claim_line_id: assemblyRace.status === "fulfilled" ? expect.any(String) : null,
        current_claim_id: assemblyRace.status === "fulfilled" ? assemblyRace.value.id : null,
      });
      const excludedEvidenceAfterRelease = await admin.query(
        "SELECT status, exclusion_reason, medicaid_claim_line_id FROM rb_day WHERE id=$1",
        [explicitlyExcludedDay.id],
      );
      expect(excludedEvidenceAfterRelease.rows[0]).toEqual({
        status: "excluded",
        exclusion_reason: "Synthetic operator-reviewed exclusion for this service date.",
        medicaid_claim_line_id: null,
      });
      if (assemblyRace.status === "fulfilled") {
        expect(assemblyRace.value.id).not.toBe(claim.id);
        expect(assemblyRace.value.id).not.toBe(correctedClaim.id);
      } else {
        expect(assemblyRace.reason).toMatchObject({ statusCode: 409 });
      }
      const correctedOwnership = await admin.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE day.medicaid_claim_line_id=old_line.id)::int AS original_claim_owners,
                count(*) FILTER (WHERE day.medicaid_claim_line_id=corrected_line.id)::int AS corrected_claim_owners,
                count(*) FILTER (WHERE day.status='billed' AND day.medicaid_claim_line_id IS NOT NULL)::int AS current_owners
           FROM rb_day day
           LEFT JOIN medicaid_claim_line old_line ON old_line.rb_day_id=day.id AND old_line.medicaid_claim_id=$3
           LEFT JOIN medicaid_claim_line corrected_line ON corrected_line.rb_day_id=day.id AND corrected_line.medicaid_claim_id=$4
          WHERE day.organization_id=$1 AND day.patient_id=$2 AND day.service_date BETWEEN '2026-05-01' AND '2026-05-31'`,
        [ORG, RB_PATIENT, claim.id, correctedClaim.id],
      );
      expect(correctedOwnership.rows[0]).toMatchObject({
        total: 31,
        original_claim_owners: 0,
        corrected_claim_owners: 0,
      });
      expect(correctedOwnership.rows[0].current_owners).toBe(
        assemblyRace.status === "fulfilled" ? 30 : 0,
      );
      await expect(
        svc.abandonClaim(actor, claim.id, {
          expectedVersion: release.version,
          reason:
            "Repeat the old draft abandonment after corrected ownership has been established.",
        }),
      ).rejects.toMatchObject({
        code: "MEDICAID_RB_ABANDONMENT_STATE_UNSUPPORTED",
        statusCode: 409,
      });
      const ownershipAfterRepeatedAbandon = await admin.query(
        `SELECT count(*)::int AS n FROM rb_day
          WHERE organization_id=$1 AND patient_id=$2 AND service_date BETWEEN '2026-05-01' AND '2026-05-31'
            AND status='billed' AND medicaid_claim_line_id IS NOT NULL`,
        [ORG, RB_PATIENT],
      );
      expect(ownershipAfterRepeatedAbandon.rows[0].n).toBe(
        assemblyRace.status === "fulfilled" ? 30 : 0,
      );
      const correctedOwnershipAfterRepeat = await admin.query(
        `SELECT count(*)::int AS current_owner_count
           FROM rb_day day
           JOIN medicaid_claim_line line ON line.id=day.medicaid_claim_line_id
          WHERE day.organization_id=$1 AND day.patient_id=$2
            AND day.service_date BETWEEN '2026-05-01' AND '2026-05-31'
            AND day.status='billed' AND line.medicaid_claim_id<>$3`,
        [ORG, RB_PATIENT, claim.id],
      );
      expect(correctedOwnershipAfterRepeat.rows[0].current_owner_count).toBe(
        assemblyRace.status === "fulfilled" ? 30 : 0,
      );
    });

    it("prepares, reviews, cancels, and serializes a corrected local R&B replacement without transferring ownership", async () => {
      const patientId = randomUUID();
      const admissionId = randomUUID();
      const locationId = randomUUID();
      const locPeriodId = randomUUID();
      const arrangementId = randomUUID();
      const payerId = randomUUID();
      const payerCoverageId = randomUUID();
      const classificationId = randomUUID();
      const programAssignmentId = randomUUID();
      const verifierUserId = randomUUID();
      const verifierMembershipId = randomUUID();
      const lineIds = [randomUUID(), randomUUID(), randomUUID()];
      const originalId = randomUUID();
      const foreignOrganizationId = randomUUID();
      const controlNumber = deriveMedicaidControlNumber({
        ccn: "123456",
        serviceState: "OR",
        serviceFrom: "2026-05-01",
        claimId: originalId,
        attemptIndex: 0,
      });

      await admin.query(
        `INSERT INTO organization (id,slug,legal_name,display_name)
         VALUES ($1,$2,'Synthetic other organization','Synthetic other organization')`,
        [foreignOrganizationId, `synthetic-other-${foreignOrganizationId.slice(0, 8)}`],
      );
      await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,$2)`, [
        verifierUserId,
        `replacement-verifier-${verifierUserId}@synthetic.test`,
      ]);
      await admin.query(
        `INSERT INTO membership (id,user_id,organization_id,status,default_provider_entity_id)
         VALUES ($1,$2,$3,'active',$4)`,
        [verifierMembershipId, verifierUserId, ORG, peId],
      );
      await admin.query(
        `INSERT INTO location
           (id,provider_entity_id,name,address_line1,city,state,postal_code,timezone,status)
         VALUES ($1,$2,'Synthetic replacement site','123 Test St','Testville','OR','00000',
                 'America/Los_Angeles','active')`,
        [locationId, peId],
      );
      await admin.query(
        `INSERT INTO payer (id,kind,state_code,payer_id,name,status)
         VALUES ($1,'medicaid','OR',NULL,'Synthetic replacement payer','active')`,
        [payerId],
      );
      await admin.query(
        `INSERT INTO mdm_medicaid_payer_program_classification
           (id,canonical_payer_id,state_code,classification,effective_from,verification_status,
            source_kind,source_reference,verified_at,verified_by)
         VALUES ($1,$2,'OR','medicaid_cco','2026-01-01','verified','state_contract',
                 'contract:synthetic-m24/replacement','2026-01-01T00:00:00Z','synthetic-test-fixture')`,
        [classificationId, payerId],
      );
      await admin.query(
        `INSERT INTO patient
           (id,organization_id,provider_entity_id,location_id,mrn,legal_first_name,
            legal_last_name,dob,sex_assigned_at_birth,status)
         VALUES ($1,$2,$3,$4,$5,'Jamie','Syntheticpatient','1950-01-01','unknown','active')`,
        [patientId, ORG, peId, locationId, `SYN-REPLACE-${patientId}`],
      );
      await admin.query(
        `INSERT INTO patient_payer
           (id,patient_id,organization_id,provider_entity_id,location_id,payer_id,rank,
            coverage_kind,subscriber_id,effective_from,effective_to)
         VALUES ($1,$2,$3,$4,$5,$6,1,'medicaid',$7,'2026-01-01',NULL)`,
        [
          payerCoverageId,
          patientId,
          ORG,
          peId,
          locationId,
          payerId,
          `SYN-${patientId.slice(0, 8)}`,
        ],
      );
      await admin.query(
        `INSERT INTO admission
           (id,organization_id,provider_entity_id,location_id,patient_id,status,admission_at,
            activated_at,admitted_by_physician_id,service_address_line1,service_address_city,
            service_address_state,service_address_postal_code,service_address_country)
         VALUES ($1,$2,$3,$4,$5,'active','2026-05-01T00:00:00Z','2026-05-01T00:00:00Z',$6,
                 '123 Test St','Testville','OR','00000','US')`,
        [admissionId, ORG, peId, locationId, patientId, USER],
      );
      await admin.query(
        `INSERT INTO level_of_care_period
           (id,organization_id,admission_id,level_of_care,status,effective_at,assigned_by,
            reason,q_code,version)
         VALUES ($1,$2,$3,'routine_home_care','active','2026-05-01T00:00:00Z',$4,
                 'Synthetic replacement qualification fixture','Q5003',1)`,
        [locPeriodId, ORG, admissionId, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_program_assignment
           (id,organization_id,patient_id,patient_payer_id,admission_id,provider_entity_id,
            location_id,service_state,program_kind,canonical_payer_id,
            canonical_payer_classification_id,payer_snapshot,status,effective_from,effective_to,
            source_kind,verification_source,evidence_reference,verified_at,
            verified_by_membership_id,recorded_by_membership_id,version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','managed_care',$8,$9,
                 jsonb_build_object('id',$8::uuid::text,'displayName','Synthetic replacement payer',
                                    'kind','medicaid','stateCode','OR'),
                 'verified','2026-05-01','2026-05-03','payer_confirmation',
                 'synthetic_qualification_fixture','doc:synthetic-m24/replacement',
                 '2026-05-01T00:00:00Z',$10,$11,1)`,
        [
          programAssignmentId,
          ORG,
          patientId,
          payerCoverageId,
          admissionId,
          peId,
          locationId,
          payerId,
          classificationId,
          verifierMembershipId,
          USER,
        ],
      );
      await admin.query(
        `INSERT INTO rb_arrangement
           (id,organization_id,patient_id,provider_entity_id,location_id,nf_facility_mdm_id,
            nf_facility_name_snapshot,effective_from,contract_document_id,contract_started_at,
            nf_per_diem_routine_cents,nf_per_diem_resp_cents,nf_per_diem_gip_cents,
            pass_through_pct,retention_pct,state,created_by_membership_id,updated_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,gen_random_uuid(),'Synthetic R&B Facility','2026-05-01',
                 gen_random_uuid(),'2026-05-01',20000,25000,80000,95,5,'ACTIVE',$6,$6)`,
        [arrangementId, ORG, patientId, peId, locationId, USER],
      );
      await admin.query(
        `INSERT INTO rb_day
           (organization_id,provider_entity_id,location_id,patient_id,rb_arrangement_id,
            service_date,loc_of_day,loc_period_id_snapshot,per_diem_cents_snapshot,status)
         SELECT $1,$2,$3,$4,$5,DATE '2026-05-01'+day_offset,'RHC',$6,20000,'billable'
           FROM generate_series(0,2) AS day_offset`,
        [ORG, peId, locationId, patientId, arrangementId, locPeriodId],
      );

      // Seed a bounded synthetic historical PAID claim with a line amount that differs from the
      // current day source. This models a prior adjudicated claim that needs correction while keeping
      // its historical line and financial snapshot immutable throughout this test.
      const statePlan = await admin.query(
        `SELECT id,plan_code FROM medicaid_state_plan_code
          WHERE state_code='OR' AND is_state_default=true AND effective_from <= '2026-05-01'
            AND (effective_to IS NULL OR effective_to >= '2026-05-01')
          ORDER BY effective_from DESC LIMIT 1`,
      );
      expect(statePlan.rows).toHaveLength(1);
      await admin.query(
        `INSERT INTO medicaid_claim
           (id,organization_id,provider_entity_id,location_id,patient_id,patient_payer_id,
            admission_id,service_state,kind,tob,service_from,service_to,state_plan_code_id,
            state_plan_code_snapshot,medicaid_program_kind,canonical_payer_id,
            program_assignment_id,program_resolution_snapshot,mco_id,mco_snapshot,
            rb_arrangement_id,rb_day_count_snapshot,medicaid_claim_control_number,state,version,
            created_by_membership_id,updated_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'OR','rb_only','811','2026-05-01','2026-05-03',$8,$9,
                 'managed_care',$10,$11,
                 jsonb_build_object('status','verified','programKind','managed_care',
                                    'assignmentIds',jsonb_build_array($11::uuid::text),
                                    'serviceFrom','2026-05-01','serviceTo','2026-05-03',
                                    'serviceState','OR',
                                    'payerSnapshot',jsonb_build_object('id',$10::uuid::text,
                                      'displayName','Synthetic replacement payer',
                                      'stateCode','OR','kind','medicaid')),
                 $10,jsonb_build_object('id',$10::uuid::text,'displayName','Synthetic replacement payer',
                                        'stateCode','OR','kind','medicaid'),
                 $12,3,$13,'PAID',1,$14,$14)`,
        [
          originalId,
          ORG,
          peId,
          locationId,
          patientId,
          payerCoverageId,
          admissionId,
          statePlan.rows[0]!.id,
          statePlan.rows[0]!.plan_code,
          payerId,
          programAssignmentId,
          arrangementId,
          controlNumber,
          USER,
        ],
      );
      for (let index = 0; index < lineIds.length; index += 1) {
        const lineId = lineIds[index]!;
        const serviceDate = `2026-05-0${index + 1}`;
        const dayRow = await admin.query(
          `SELECT id FROM rb_day WHERE organization_id=$1 AND patient_id=$2 AND service_date=$3`,
          [ORG, patientId, serviceDate],
        );
        expect(dayRow.rows).toHaveLength(1);
        await admin.query(
          `INSERT INTO medicaid_claim_line
             (id,organization_id,provider_entity_id,location_id,medicaid_claim_id,line_number,
              service_date,service_date_to,revenue_code,q_code,level_of_care,loc_period_id,units,
              rate_at_assembly_cents,charges_cents,is_rb,rb_day_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$7,'0658','Q5003','NF_RB',$8,1,19000,19000,true,$9)`,
          [
            lineId,
            ORG,
            peId,
            locationId,
            originalId,
            index + 1,
            serviceDate,
            locPeriodId,
            dayRow.rows[0]!.id,
          ],
        );
        await admin.query(
          `UPDATE rb_day SET status='billed',medicaid_claim_line_id=$2
            WHERE organization_id=$1 AND id=$3`,
          [ORG, lineId, dayRow.rows[0]!.id],
        );
      }

      const originalSubmissionId = randomUUID();
      await admin.query(
        `INSERT INTO medicaid_submission
           (id,organization_id,medicaid_claim_id,provider_entity_id,service_state,channel,
            medicaid_claim_control_number,attempt_index,adapter_vendor,adapter_version,result,
            submitted_at,created_by_membership_id)
         VALUES ($1,$2,$3,$4,'OR','direct_mmis',$5,0,'synthetic-fixture','0','accepted_sync',
                 '2026-05-04T00:00:00Z',$6)`,
        [originalSubmissionId, ORG, originalId, peId, controlNumber, USER],
      );
      await admin.query(
        `INSERT INTO medicaid_acknowledgment
           (organization_id,medicaid_claim_id,medicaid_submission_id,kind,outcome)
         VALUES ($1,$2,$3,'sync_277ca','accepted')`,
        [ORG, originalId, originalSubmissionId],
      );
      await admin.query(
        `INSERT INTO medicaid_claim_state_history
           (organization_id,medicaid_claim_id,from_state,to_state,reason,trigger_source,actor_membership_id)
         VALUES
           ($1,$2,'DRAFT','SUBMITTED','submit','user',$3),
           ($1,$2,'SUBMITTED','ACK_PENDING','accepted_sync','worker',NULL),
           ($1,$2,'ACK_PENDING','ACK_ACCEPTED','ack_accepted','worker',NULL),
           ($1,$2,'ACK_ACCEPTED','PAID','remittance_paid','consumer',NULL)`,
        [ORG, originalId, USER],
      );

      const patientCoverageReader = buildPatientCoverageReader(handle.db);
      const coverageResolver = buildM24MedicaidCoverageResolver(() => patientCoverageReader);
      const outboxEvents: string[] = [];
      const outbox: WriteOutboxPort = {
        async publish(_tx, event) {
          outboxEvents.push(event.eventName);
        },
      };
      const makeService = (
        db: ReturnType<typeof createDbClient>["db"],
        coverage: ReturnType<typeof buildM24MedicaidCoverageResolver>,
        ccnDb: ReturnType<typeof createDbClient>["db"],
        payerDb: ReturnType<typeof createDbClient>["db"],
        coverageGate?: () => Promise<void>,
      ) => {
        const baseCoverage = coverage;
        const gatedCoverage = coverageGate
          ? {
              ...baseCoverage,
              async claimCoverageSnapshotInTransaction(
                ...args: Parameters<typeof baseCoverage.claimCoverageSnapshotInTransaction>
              ) {
                const snapshot = await baseCoverage.claimCoverageSnapshotInTransaction(...args);
                await coverageGate();
                return snapshot;
              },
            }
          : baseCoverage;
        const payerProvider = createMdmEntityProvider(createDbMdmStore(payerDb));
        const payerReader: CanonicalPayerIdentityReader = {
          async resolvePayer(organizationId, canonicalPayerId) {
            const resolved = await payerProvider.resolvePayer(organizationId, canonicalPayerId);
            return resolved
              ? {
                  id: resolved.id,
                  displayName: resolved.canonical.displayName,
                  kind: resolved.canonical.kind,
                  stateCode: resolved.canonical.stateCode,
                  status: resolved.status,
                }
              : null;
          },
          medicaidProgramClassifications: (organizationId, canonicalPayerId, state, from, to) =>
            payerProvider.medicaidPayerProgramClassifications(
              organizationId,
              canonicalPayerId,
              state,
              from,
              to,
            ),
        };
        return buildDrizzleM24WriteServiceWithCadence(
          createAdmissionLocPeriodsReader(db),
          db,
          outbox,
          OPEN_CIPHER,
          gatedCoverage,
          { ccnForProviderEntity: buildProviderEntityCcnResolver(ccnDb).ccnFor },
          createAdmissionLocPeriodsReader(db),
          noEncounters(),
          undefined,
          undefined,
          undefined,
          () => false,
          createAdmissionLocPeriodsReader(db),
          undefined,
          undefined,
          payerReader,
        );
      };
      const service = makeService(handle.db, coverageResolver, handle.db, handle.db);
      const actor = {
        organizationId: ORG,
        userId: USER,
        roles: ["billing_manager"],
        providerEntityIds: [peId],
      };
      const beforePreview = await admin.query(
        `SELECT (SELECT count(*)::int FROM medicaid_claim WHERE organization_id=$1) AS claims,
                (SELECT count(*)::int FROM medicaid_claim_line WHERE organization_id=$1) AS lines,
                (SELECT count(*)::int FROM outbox_event WHERE organization_id=$1) AS outbox,
                (SELECT count(*)::int FROM rb_day WHERE organization_id=$1 AND patient_id=$2
                   AND status='billed' AND medicaid_claim_line_id IS NOT NULL) AS owned_days`,
        [ORG, patientId],
      );
      const initialPreview = await service.previewReplacementClaim!(actor, originalId);
      expect(initialPreview).toMatchObject({
        status: "reviewable",
        originalClaimId: originalId,
        originalState: "PAID",
        replacementTob: "817",
        externalQualification: "not_qualified",
        originalChargesCents: 57_000,
        originalPaidAmountCents: null,
        proposedChargesCents: 60_000,
        retainedDays: ["2026-05-01", "2026-05-02", "2026-05-03"],
        removedDays: [],
        addedDays: [],
        changedLines: expect.arrayContaining([
          { rbDayId: expect.any(String), fields: expect.arrayContaining(["rate", "charges"]) },
          { rbDayId: expect.any(String), fields: expect.arrayContaining(["rate", "charges"]) },
          { rbDayId: expect.any(String), fields: expect.arrayContaining(["rate", "charges"]) },
        ]),
      });
      expect(initialPreview.previewDigest).toMatch(/^[0-9a-f]{64}$/);
      const afterPreview = await admin.query(
        `SELECT (SELECT count(*)::int FROM medicaid_claim WHERE organization_id=$1) AS claims,
                (SELECT count(*)::int FROM medicaid_claim_line WHERE organization_id=$1) AS lines,
                (SELECT count(*)::int FROM outbox_event WHERE organization_id=$1) AS outbox,
                (SELECT count(*)::int FROM rb_day WHERE organization_id=$1 AND patient_id=$2
                   AND status='billed' AND medicaid_claim_line_id IS NOT NULL) AS owned_days`,
        [ORG, patientId],
      );
      expect(afterPreview.rows[0]).toEqual(beforePreview.rows[0]);
      let stepUpRecent = true;
      let routeUserId = USER;
      let routeOrganizationId = ORG;
      let routeProviderIds: string[] = [peId];
      resetAuthorizationContract();
      resetRbacEngine();
      resetAbacRegistry();
      registerEffectivePermissionResolver(
        createInMemoryEffectivePermissionStore([
          ...[ORG, foreignOrganizationId].map((orgId) => ({
            orgId,
            userId: USER,
            grants: [
              {
                roleKey: "billing_manager",
                enabled: true,
                expiresAt: null,
                permissionKeys: [...M24_PERMISSION_KEY_LIST],
              },
            ],
          })),
        ]).store,
      );
      const predicates = createPredicateRegistry();
      for (const [name, predicate] of Object.entries(
        buildM24AbacPredicates({ resolver: buildDrizzleM24AbacResolver(handle.db) }),
      )) {
        predicates.register(name, predicate);
      }
      predicates.register("step_up_recent", async () => stepUpRecent);
      registerAbacRegistry(predicates);
      const app = buildServer({
        authenticate(request: FastifyRequest) {
          request.context.userId = routeUserId;
          request.context.organizationId = routeOrganizationId;
          request.context.roles = ["billing_manager"];
          request.context.providerEntityIds = routeProviderIds;
          request.context.attributes.stepUpRecent = stepUpRecent;
        },
        security: { rateLimitEnabled: false },
      });
      registerClaimsRoutes(app, {
        readService: buildDrizzleM24ReadService(handle.db),
        writeService: service,
      });
      try {
        routeUserId = randomUUID();
        const noPermission = await app.inject({
          method: "GET",
          url: `/api/v1/medicaid-claims/${originalId}/replacement-preview`,
        });
        expect(noPermission.statusCode).toBe(403);
        routeUserId = USER;
        routeOrganizationId = foreignOrganizationId;
        const crossTenant = await app.inject({
          method: "GET",
          url: `/api/v1/medicaid-claims/${originalId}/replacement-preview`,
        });
        expect(crossTenant.statusCode).not.toBe(200);
        routeOrganizationId = ORG;
        routeProviderIds = [];
        const crossProvider = await app.inject({
          method: "GET",
          url: `/api/v1/medicaid-claims/${originalId}/replacement-preview`,
        });
        expect(crossProvider.statusCode).not.toBe(200);
        routeProviderIds = [peId];

        const firstResponse = await app.inject({
          method: "GET",
          url: `/api/v1/medicaid-claims/${originalId}/replacement-preview`,
        });
        expect(firstResponse.statusCode).toBe(200);
        const firstPreview = firstResponse.json() as typeof initialPreview;
        expect(firstPreview.previewDigest).toBe(initialPreview.previewDigest);
        const replaceKey = `l4-replace-${randomUUID()}`;
        const replaceRequest = {
          method: "POST" as const,
          url: `/api/v1/medicaid-claims/${originalId}/replace`,
          headers: {
            "idempotency-key": replaceKey,
            "if-match": String(firstPreview.originalVersion),
          },
          payload: {
            reason: "Correct the prior synthetic R&B claim using current day-level billing facts.",
            previewDigest: firstPreview.previewDigest,
          },
        };
        stepUpRecent = false;
        const noStepUp = await app.inject(replaceRequest);
        expect(noStepUp.statusCode).toBe(403);
        expect(
          await admin.query(
            "SELECT count(*)::int AS n FROM medicaid_claim WHERE replaces_claim_id=$1",
            [originalId],
          ),
        ).toMatchObject({ rows: [{ n: 0 }] });
        stepUpRecent = true;
        await admin.query(
          `UPDATE rb_day SET version=version+1
            WHERE organization_id=$1 AND patient_id=$2 AND service_date='2026-05-02'`,
          [ORG, patientId],
        );
        const stalePreview = await app.inject(replaceRequest);
        expect(stalePreview.statusCode).toBe(409);
        expect(stalePreview.json()).toMatchObject({
          error: { code: "MEDICAID_REPLACEMENT_PREVIEW_STALE" },
        });
        const noStaleChild = await admin.query(
          "SELECT count(*)::int AS n FROM medicaid_claim WHERE replaces_claim_id=$1",
          [originalId],
        );
        expect(noStaleChild.rows[0].n).toBe(0);
        const refreshedBeforePrepare = await app.inject({
          method: "GET",
          url: `/api/v1/medicaid-claims/${originalId}/replacement-preview`,
        });
        expect(refreshedBeforePrepare.statusCode).toBe(200);
        const currentPreview = refreshedBeforePrepare.json() as typeof initialPreview;
        expect(currentPreview.previewDigest).not.toBe(firstPreview.previewDigest);
        replaceRequest.payload.previewDigest = currentPreview.previewDigest!;
        replaceRequest.headers["idempotency-key"] = `l4-replace-refreshed-${randomUUID()}`;
        const prepared = await app.inject(replaceRequest);
        expect(prepared.statusCode).toBe(201);
        const preparedClaim = prepared.json() as {
          id: string;
          state: string;
          version: number;
          tob: string;
        };
        expect(preparedClaim).toMatchObject({ state: "DRAFT", tob: "817", version: 1 });
        const replay = await app.inject(replaceRequest);
        expect(replay.statusCode).toBe(201);
        expect((replay.json() as { id: string }).id).toBe(preparedClaim.id);
        const forkAttempt = await app.inject({
          method: "POST",
          url: `/api/v1/medicaid-claims/${preparedClaim.id}/replace`,
          headers: {
            "idempotency-key": `l4-replacement-fork-${randomUUID()}`,
            "if-match": String(preparedClaim.version),
          },
          payload: {
            reason: "Attempted synthetic fork of a persisted local replacement draft.",
            previewDigest: currentPreview.previewDigest,
          },
        });
        expect(forkAttempt.statusCode).toBe(409);
        expect(forkAttempt.json()).toMatchObject({
          error: { code: "MEDICAID_ADJUSTMENT_CHAIN_UNSUPPORTED" },
        });
        const oneSuccessorOnly = await admin.query(
          "SELECT count(*)::int AS n FROM medicaid_claim WHERE replaces_claim_id=$1",
          [originalId],
        );
        expect(oneSuccessorOnly.rows[0].n).toBe(1);

        const storedLines = await admin.query(
          `SELECT line_number,service_date::date::text AS service_date,rate_at_assembly_cents,
                  charges_cents,rb_day_id
             FROM medicaid_claim_line WHERE organization_id=$1 AND medicaid_claim_id=$2
            ORDER BY line_number`,
          [ORG, preparedClaim.id],
        );
        expect(storedLines.rows).toHaveLength(3);
        expect(storedLines.rows.map((row) => row.charges_cents)).toEqual([20000, 20000, 20000]);
        const originalPreserved = await admin.query(
          `SELECT state,version,rb_day_count_snapshot,
                  (SELECT array_agg(charges_cents ORDER BY line_number) FROM medicaid_claim_line WHERE medicaid_claim_id=$2) AS charges,
                  (SELECT count(*)::int FROM rb_day WHERE patient_id=$3 AND status='billed'
                    AND medicaid_claim_line_id IN (SELECT id FROM medicaid_claim_line WHERE medicaid_claim_id=$2)) AS owned
             FROM medicaid_claim WHERE organization_id=$1 AND id=$2`,
          [ORG, originalId, patientId],
        );
        expect(originalPreserved.rows[0]).toMatchObject({
          state: "PAID",
          version: 1,
          rb_day_count_snapshot: 3,
          charges: [19000, 19000, 19000],
          owned: 3,
        });
        const preparedHistory = await admin.query(
          `SELECT reason FROM medicaid_claim_state_history
            WHERE organization_id=$1 AND medicaid_claim_id=$2 AND reason LIKE 'replacement_prepared:%'`,
          [ORG, preparedClaim.id],
        );
        expect(preparedHistory.rows[0]?.reason).toContain(currentPreview.previewDigest);
        expect(outboxEvents).toEqual([]);

        await expect(service.validateClaim(actor, preparedClaim.id)).rejects.toMatchObject({
          code: "MEDICAID_ADJUSTMENT_INTERNAL_REVIEW_ONLY",
          statusCode: 409,
        });
        await expect(
          service.submitClaim(actor, preparedClaim.id, { expectedVersion: preparedClaim.version }),
        ).rejects.toMatchObject({
          code: "MEDICAID_ADJUSTMENT_TRANSMISSION_UNQUALIFIED",
          statusCode: 422,
        });
        const noSubmitRows = await admin.query(
          `SELECT count(*)::int AS n FROM medicaid_submission WHERE medicaid_claim_id=$1`,
          [preparedClaim.id],
        );
        expect(noSubmitRows.rows[0].n).toBe(0);

        const cancelled = await app.inject({
          method: "POST",
          url: `/api/v1/medicaid-claims/${preparedClaim.id}/abandon`,
          headers: {
            "idempotency-key": `l4-cancel-${randomUUID()}`,
            "if-match": String(preparedClaim.version),
          },
          payload: {
            reason:
              "Cancel this local draft after review; keep the paid original and its ownership.",
          },
        });
        expect(cancelled.statusCode).toBe(200);
        expect(cancelled.json()).toMatchObject({ state: "ABANDONED", replacesClaimId: originalId });
        const originalAfterCancellation = await app.inject({
          method: "GET",
          url: `/api/v1/medicaid-claims/${originalId}`,
        });
        expect(originalAfterCancellation.json()).toMatchObject({
          state: "PAID",
          adjustmentSuccessor: null,
          adjustmentLineageConflict: false,
        });

        let enterFirstPreparation!: () => void;
        let releaseFirstPreparation!: () => void;
        let firstPreparationEntered = false;
        let pauseFirstPreparation = false;
        const firstEntered = new Promise<void>((resolve) => {
          enterFirstPreparation = () => {
            firstPreparationEntered = true;
            resolve();
          };
        });
        const preparationGate = new Promise<void>((resolve) => {
          releaseFirstPreparation = resolve;
        });
        const gatedCoverage = {
          ...coverageResolver,
          async claimCoverageSnapshotInTransaction(
            ...args: Parameters<typeof coverageResolver.claimCoverageSnapshotInTransaction>
          ) {
            const snapshot = await coverageResolver.claimCoverageSnapshotInTransaction(...args);
            if (pauseFirstPreparation && !firstPreparationEntered) {
              enterFirstPreparation();
              await preparationGate;
            }
            return snapshot;
          },
        };
        const primaryConcurrentService = makeService(
          handle.db,
          gatedCoverage,
          handle.db,
          handle.db,
        );
        const secondHandle = createDbClient({
          connectionString: appRoleUrl(DB_URL as string),
          pool: { application_name: "m24-l4-replacement-second" },
        });
        try {
          const secondaryCoverage = buildM24MedicaidCoverageResolver(() =>
            buildPatientCoverageReader(secondHandle.db),
          );
          const secondaryService = makeService(
            secondHandle.db,
            secondaryCoverage,
            secondHandle.db,
            secondHandle.db,
          );
          const refreshedPreview = await primaryConcurrentService.previewReplacementClaim!(
            actor,
            originalId,
          );
          expect(refreshedPreview.status).toBe("reviewable");
          const concurrentInput = {
            expectedVersion: refreshedPreview.originalVersion,
            reason: "Prepare a corrected internal claim from the same locked source evidence.",
            previewDigest: refreshedPreview.previewDigest!,
          };
          pauseFirstPreparation = true;
          const firstCreate = primaryConcurrentService.replaceClaim(
            actor,
            originalId,
            concurrentInput,
          );
          void firstCreate.catch(() => undefined);
          await Promise.race([
            firstEntered,
            new Promise<void>((_, reject) =>
              setTimeout(
                () => reject(new Error("replacement preparation did not reach its M5 snapshot")),
                10_000,
              ),
            ),
          ]);
          const secondCreate = secondaryService.replaceClaim(actor, originalId, concurrentInput);
          void secondCreate.catch(() => undefined);
          const lockDeadline = Date.now() + 10_000;
          let secondWaitsOnLock = false;
          while (Date.now() < lockDeadline && !secondWaitsOnLock) {
            const waiting = await admin.query(
              `SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' LIMIT 1`,
              ["m24-l4-replacement-second"],
            );
            secondWaitsOnLock = waiting.rowCount === 1;
            if (!secondWaitsOnLock) await new Promise((resolve) => setTimeout(resolve, 25));
          }
          expect(secondWaitsOnLock).toBe(true);
          releaseFirstPreparation();
          const outcomes = await Promise.allSettled([firstCreate, secondCreate]);
          expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
          expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
          const rejected = outcomes.find((outcome) => outcome.status === "rejected");
          expect(rejected).toMatchObject({
            status: "rejected",
            reason: { code: "MEDICAID_ADJUSTMENT_SUCCESSOR_EXISTS", statusCode: 409 },
          });
        } finally {
          releaseFirstPreparation();
          await secondHandle.close();
        }

        const activeChildren = await admin.query(
          `SELECT id,state,tob FROM medicaid_claim WHERE organization_id=$1 AND replaces_claim_id=$2
             AND state<>'ABANDONED' ORDER BY id`,
          [ORG, originalId],
        );
        expect(activeChildren.rows).toHaveLength(1);
        const activeChildId = activeChildren.rows[0]!.id as string;
        const revalidationRunsBefore = await admin.query(
          `SELECT count(*)::int AS n FROM medicaid_validation_run WHERE medicaid_claim_id=$1`,
          [activeChildId],
        );
        await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
          runMedicaidRevalidate(
            tx,
            {
              connection: {} as never,
              db: handle.db,
              outbox: {
                async publish() {
                  outboxEvents.push("revalidate");
                },
              },
            },
            {
              organizationId: ORG,
              patientId,
              eventId: randomUUID(),
              eventName: "m5.patient.updated",
            },
          ),
        );
        const revalidationRunsAfter = await admin.query(
          `SELECT count(*)::int AS n FROM medicaid_validation_run WHERE medicaid_claim_id=$1`,
          [activeChildId],
        );
        expect(revalidationRunsAfter.rows[0].n).toBe(revalidationRunsBefore.rows[0].n);
        const activeChildState = await admin.query(
          `SELECT state FROM medicaid_claim WHERE organization_id=$1 AND id=$2`,
          [ORG, activeChildId],
        );
        expect(activeChildState.rows[0].state).toBe("DRAFT");

        const workerSubmissionId = randomUUID();
        await admin.query(
          `INSERT INTO medicaid_submission
             (id,organization_id,medicaid_claim_id,provider_entity_id,service_state,channel,
              medicaid_claim_control_number,attempt_index,adapter_vendor,adapter_version,result)
           SELECT $1,organization_id,id,provider_entity_id,service_state,'direct_mmis',
                  medicaid_claim_control_number,0,'synthetic-legacy','0','pending'
             FROM medicaid_claim WHERE organization_id=$2 AND id=$3`,
          [workerSubmissionId, ORG, activeChildId],
        );
        let adapterCalls = 0;
        let credentialCalls = 0;
        const workerEvents: string[] = [];
        await withOrgContext(handle.db, { organizationId: ORG, userId: USER }, (tx) =>
          runClaimSubmit(
            tx as never,
            {
              connection: {} as never,
              db: handle.db,
              outbox: {
                async publish(_tx, event) {
                  workerEvents.push(event.eventName);
                },
              },
              adapters: {
                adapterForState() {
                  adapterCalls += 1;
                  return null;
                },
              } as never,
              credentials: {
                async resolve() {
                  credentialCalls += 1;
                  return null;
                },
              },
            },
            { organizationId: ORG, claimId: activeChildId, submissionId: workerSubmissionId },
          ),
        );
        expect(adapterCalls).toBe(0);
        expect(credentialCalls).toBe(0);
        expect(workerEvents).toContain("m24.medicaid_claim.submission_failed");
        const failedLegacyAttempt = await admin.query(
          `SELECT result,error_code FROM medicaid_submission WHERE id=$1`,
          [workerSubmissionId],
        );
        expect(failedLegacyAttempt.rows[0]).toEqual({
          result: "transport_failure",
          error_code: "MEDICAID_ADJUSTMENT_TRANSMISSION_UNQUALIFIED",
        });

        const finalOwnership = await admin.query(
          `SELECT count(*) FILTER (WHERE status='billed' AND medicaid_claim_line_id IN
                    (SELECT id FROM medicaid_claim_line WHERE medicaid_claim_id=$2))::int AS original_owner,
                  count(*) FILTER (WHERE status='billed' AND medicaid_claim_line_id IN
                    (SELECT id FROM medicaid_claim_line WHERE medicaid_claim_id=$3))::int AS successor_owner,
                  count(*)::int AS total
             FROM rb_day WHERE organization_id=$1 AND patient_id=$4`,
          [ORG, originalId, activeChildId, patientId],
        );
        expect(finalOwnership.rows[0]).toEqual({ original_owner: 3, successor_owner: 0, total: 3 });
      } finally {
        await app.close();
        resetAuthorizationContract();
        resetRbacEngine();
        resetAbacRegistry();
      }
    });

    it("preserves legacy non-R&B abandonment without claiming Room & Board release", async () => {
      const svc = buildDrizzleM24WriteService(handle.db, NOOP_OUTBOX);
      const actor = { organizationId: ORG, userId: USER, roles: [] };
      const claimId = randomUUID();
      const controlNumber = `CN-NORB-${claimId.slice(0, 8)}`;
      await admin.query(
        `INSERT INTO medicaid_claim
           (id, organization_id, provider_entity_id, patient_id, patient_payer_id, admission_id,
            service_state, kind, tob, service_from, service_to, state_plan_code_id,
            state_plan_code_snapshot, medicaid_claim_control_number, state, version,
            created_by_membership_id, updated_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,$6,'OR','hospice_only','811','2026-01-01','2026-01-31',$7,
            'SYNTHETIC-PLAN',$8,'FAILED_VALIDATION',1,$9,$9)`,
        [
          claimId,
          ORG,
          peId,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          controlNumber,
          USER,
        ],
      );
      const result = await svc.abandonClaim(actor, claimId, {
        expectedVersion: 1,
        reason: "Archive an ordinary hospice draft under the existing non-R&B workflow.",
      });
      expect(result).toMatchObject({ state: "ABANDONED" });
      expect(result).not.toHaveProperty("roomAndBoardRelease");
      const history = await admin.query(
        `SELECT from_state, to_state, reason FROM medicaid_claim_state_history
          WHERE organization_id=$1 AND medicaid_claim_id=$2`,
        [ORG, claimId],
      );
      expect(history.rows).toEqual([
        expect.objectContaining({
          from_state: "FAILED_VALIDATION",
          to_state: "ABANDONED",
          reason: "abandon_pre_submission",
        }),
      ]);
    });

    it("fails closed for an R&B-only claim with secondary Medicaid", async () => {
      const svc = buildDrizzleM24WriteService(
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverageWithRanks(2),
        ccnReader,
        locPeriodReader([]),
        noEncounters(),
      );
      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: RB_PATIENT,
            admissionId: RB_ADMISSION,
            providerEntityId: peId,
            serviceFrom: "2026-06-01",
            serviceTo: "2026-06-30",
            kind: "rb_only",
            rbArrangementId: "77777777-7777-4777-8777-777777777778",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICAID_SECONDARY_RB_FORMAT_UNVERIFIED", statusCode: 409 });
    });

    it("a state with a plan code but no qualified rate source remains unresolved", async () => {
      // A SEPARATE provider entity whose only credential is WA (the shared `peId` already carries an OR
      // credential — a second credential on the SAME PE would make service-state resolution ambiguous,
      // which is a real property of assembleClaim: it derives the state from "which credential this PE
      // holds", not from caller input). Seed a WA plan-code row (so assembly gets PAST the plan-code check)
      // but deliberately NO WA rate schedule row — proves the rate-schedule gap surfaces as its own
      // distinct, honest error.
      const waPe = await admin.query(
        `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
       VALUES ($1,'654321','PE-WA','9876543210','enc','0930') RETURNING id`,
        [ORG],
      );
      const waPeId = waPe.rows[0].id;
      await admin.query(
        `INSERT INTO medicaid_state_plan_code (state_code, plan_code, plan_name, is_state_default, effective_from, load_source_ref)
       VALUES ('WA','WA-DEFAULT','WA Default', true, '2026-01-01', 'test')`,
      );
      await admin.query(
        `INSERT INTO state_medicaid_trading_partner_credential
         (organization_id, provider_entity_id, service_state, channel, trading_partner_id, active_from,
          created_by_membership_id, updated_by_membership_id)
       VALUES ($1,$2,'WA','direct_mmis','TP2','2026-01-01',$3,$3)`,
        [ORG, waPeId, USER],
      );
      const admissionId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
      const waCadenceReader: AdmissionCadenceReaderPort = {
        cadenceSnapshotInTransaction: async () => ({
          patientId: PATIENT,
          providerEntityId: waPeId,
          admissionAt: new Date("2025-01-01T00:00:00.000Z"),
          locationId: null,
          serviceAddressState: "WA",
          dischargedAt: null,
          status: "active",
          stayEndFacts: {
            dischargeDate: null,
            dischargeReason: null,
            deceasedDate: null,
            pendingDischargeDates: [],
            transferOut: null,
            revocationDate: null,
          },
        }),
      };
      const svc = buildDrizzleM24WriteServiceWithCadence(
        waCadenceReader,
        handle.db,
        NOOP_OUTBOX,
        OPEN_CIPHER,
        coverage,
        ccnReader,
        locPeriodReader([
          {
            id: LOC_1,
            levelOfCare: "routine_home_care",
            effectiveAt: new Date("2026-06-01"),
            endedAt: new Date("2026-06-06"),
          },
        ]),
        noEncounters(),
      );
      await expect(
        svc.assembleClaim(
          { organizationId: ORG, userId: USER, roles: [] },
          {
            patientId: PATIENT,
            admissionId,
            providerEntityId: waPeId,
            serviceFrom: "2026-06-01",
            serviceTo: "2026-06-05",
            kind: "hospice_only",
          },
        ),
      ).rejects.toMatchObject({ code: "MEDICAID_RATE_POLICY_UNRESOLVED" });
    });
    describe("the real ccnReader / locPeriodReader production binds (M1 / M6 readers)", () => {
      const OTHER_ORG = "22222222-2222-2222-2222-222222222222";
      const ESC_PATIENT = "88888888-8888-8888-8888-888888888888";
      const ESC_ADMISSION = "99999999-9999-9999-9999-999999999999";
      const ESC_LOC = "abababab-abab-abab-abab-abababababab";
      const ESC_LOC_ASSIGNING = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcdcdcd";

      beforeAll(async () => {
        // Seed the real synthetic admission so the production cadence reader verifies the same patient and
        // provider identity as the request, and the LOC reader can follow the actual M6 relationship.
        await admin.query(
          `INSERT INTO admission (id, organization_id, provider_entity_id, patient_id, service_address_state, status, admission_at)
           VALUES ($1,$2,$3,$4,'OR','active','2026-03-01')`,
          [ESC_ADMISSION, ORG, peId, ESC_PATIENT],
        );
        await admin.query(
          `INSERT INTO level_of_care_period (id, organization_id, admission_id, level_of_care, effective_at, ended_at, status)
           VALUES ($1,$3,$4,'routine_home_care','2026-03-01','2026-03-31','active'),
                  ($2,$3,$4,'general_inpatient_care','2026-03-15',NULL,'assigning')`,
          [ESC_LOC, ESC_LOC_ASSIGNING, ORG, ESC_ADMISSION],
        );
      });

      it("ccnReader reads provider_entity under the org's RLS context (was a 22P02 500 with no app.org_id)", async () => {
        const reader = { ccnForProviderEntity: buildProviderEntityCcnResolver(handle.db).ccnFor };
        await expect(reader.ccnForProviderEntity(ORG, peId)).resolves.toBe("123456");
        await expect(reader.ccnForProviderEntity(OTHER_ORG, peId)).resolves.toBeNull();
      });

      it("locPeriodReader reads level_of_care_period under RLS, skipping 'assigning' periods", async () => {
        const reader = createAdmissionLocPeriodsReader(handle.db);
        const periods = await reader.periodsForAdmission(ORG, ESC_ADMISSION);
        expect(periods.map((p) => p.id)).toEqual([ESC_LOC]);
        expect(periods[0]).toMatchObject({ levelOfCare: "routine_home_care", facilityId: null });
        await expect(reader.periodsForAdmission(OTHER_ORG, ESC_ADMISSION)).resolves.toEqual([]);
      });

      it("both real readers resolve the M6 facts, then pricing fails closed without a qualified rate", async () => {
        const svc = buildDrizzleM24WriteServiceWithCadence(
          createAdmissionLocPeriodsReader(handle.db),
          handle.db,
          NOOP_OUTBOX,
          OPEN_CIPHER,
          coverage,
          { ccnForProviderEntity: buildProviderEntityCcnResolver(handle.db).ccnFor },
          createAdmissionLocPeriodsReader(handle.db),
          noEncounters(),
        );
        await expectUnpricedAssembly(() =>
          svc.assembleClaim(
            { organizationId: ORG, userId: USER, roles: [] },
            {
              patientId: ESC_PATIENT,
              admissionId: ESC_ADMISSION,
              providerEntityId: peId,
              serviceFrom: "2026-03-01",
              serviceTo: "2026-03-30",
              kind: "hospice_only",
            },
          ),
        );
      });
    });
    describe("S11 (#711): submit refused for states without a Medicaid gateway", () => {
      async function readyClaim(
        state: string,
        claimState: string,
        isGatewayBound?: (s: string) => boolean,
      ) {
        const published: unknown[] = [];
        const svc = buildDrizzleM24WriteService(
          handle.db,
          {
            async publish(_tx: unknown, ev: unknown) {
              published.push(ev);
            },
          } as never,
          OPEN_CIPHER,
          coverage,
          ccnReader,
          locPeriodReader([
            {
              id: LOC_1,
              levelOfCare: "routine_home_care",
              effectiveAt: new Date("2026-06-01"),
              endedAt: new Date("2026-06-11"),
            },
          ]),
          noEncounters(),
          undefined,
          undefined,
          undefined,
          isGatewayBound,
        );
        const actor = { organizationId: ORG, userId: USER, roles: [] };
        // Submission refusal is tested against an already persisted synthetic READY/DRAFT row. New
        // assembly cannot create a financially complete claim until an evidence-backed rate exists.
        const seeded = await admin.query(
          `INSERT INTO medicaid_claim
             (organization_id, provider_entity_id, patient_id, patient_payer_id, admission_id,
              service_state, kind, tob, service_from, service_to, state_plan_code_id,
              state_plan_code_snapshot, medicaid_claim_control_number, state, created_by_membership_id,
              updated_by_membership_id)
           VALUES ($1,$2,$3,$4,$5,$6,'hospice_only','811','2026-06-01','2026-06-10',
                   gen_random_uuid(),'synthetic-test-plan',$7,$8,$9,$9)
           RETURNING id, version`,
          [
            ORG,
            peId,
            PATIENT,
            PAYER,
            "99999999-9999-9999-9999-999999999999",
            state,
            `T-${randomUUID().slice(0, 24)}`,
            claimState,
            USER,
          ],
        );
        const claim = seeded.rows[0] as { id: string; version: number };
        published.length = 0;
        return { svc, actor, claim, published, version: claim.version };
      }

      it("ordering: a non-READY WA claim still gets 409 INVALID_TRANSITION, not the gateway refusal", async () => {
        const { svc, actor, claim, version } = await readyClaim("WA", "DRAFT");
        await expect(
          svc.submitClaim(actor, claim.id, { expectedVersion: version }),
        ).rejects.toMatchObject({ code: "INVALID_TRANSITION", statusCode: 409 });
      });

      it("a READY Oregon claim remains blocked even with a gateway bound until certification is verified", async () => {
        const { svc, actor, claim, published, version } = await readyClaim(
          "OR",
          "READY",
          () => true,
        );
        await expect(
          svc.submitClaim(actor, claim.id, { expectedVersion: version }),
        ).rejects.toMatchObject({
          code: "MEDICAID_STATE_NO_ELECTRONIC_GATEWAY",
          statusCode: 422,
        });
        const after = await admin.query("SELECT state FROM medicaid_claim WHERE id=$1", [claim.id]);
        expect(after.rows[0].state).toBe("READY");
        const subs = await admin.query(
          "SELECT 1 FROM medicaid_submission WHERE medicaid_claim_id=$1",
          [claim.id],
        );
        expect(subs.rowCount).toBe(0);
        expect(published).toHaveLength(0);
      });

      it("a READY Oregon claim is refused with the same code when the gateway is unbound", async () => {
        const { svc, actor, claim, published, version } = await readyClaim(
          "OR",
          "READY",
          (s) => s !== "OR",
        );
        await expect(
          svc.submitClaim(actor, claim.id, { expectedVersion: version }),
        ).rejects.toMatchObject({
          code: "MEDICAID_STATE_NO_ELECTRONIC_GATEWAY",
          statusCode: 422,
        });
        const subs = await admin.query(
          "SELECT 1 FROM medicaid_submission WHERE medicaid_claim_id=$1",
          [claim.id],
        );
        expect(subs.rowCount).toBe(0);
        expect(published).toHaveLength(0);
      });
      it.each(["WA", "ID", "CA", "NV"])(
        "%s: submit is refused with the stable code, no submission row, no outbox event, state unchanged",
        async (state) => {
          const published: unknown[] = [];
          const svc = buildDrizzleM24WriteService(
            handle.db,
            {
              async publish(_tx: unknown, ev: unknown) {
                published.push(ev);
              },
            } as never,
            OPEN_CIPHER,
            coverage,
            ccnReader,
            locPeriodReader([
              {
                id: LOC_1,
                levelOfCare: "routine_home_care",
                effectiveAt: new Date("2026-05-01"),
                endedAt: new Date("2026-05-11"),
              },
            ]),
            noEncounters(),
          );
          const actor = { organizationId: ORG, userId: USER, roles: [] };
          const seeded = await admin.query(
            `INSERT INTO medicaid_claim
               (organization_id, provider_entity_id, patient_id, patient_payer_id, admission_id,
                service_state, kind, tob, service_from, service_to, state_plan_code_id,
                state_plan_code_snapshot, medicaid_claim_control_number, state, created_by_membership_id,
                updated_by_membership_id)
             VALUES ($1,$2,$3,$4,$5,$6,'hospice_only','811','2026-05-01','2026-05-10',
                     gen_random_uuid(),'synthetic-test-plan',$7,'READY',$8,$8)
             RETURNING id, version`,
            [
              ORG,
              peId,
              PATIENT,
              PAYER,
              "99999999-9999-9999-9999-999999999999",
              state,
              `T-${randomUUID().slice(0, 24)}`,
              USER,
            ],
          );
          const claim = seeded.rows[0] as { id: string; version: number };
          published.length = 0;
          await expect(
            svc.submitClaim(actor, claim.id, { expectedVersion: claim.version }),
          ).rejects.toMatchObject({
            code: "MEDICAID_STATE_NO_ELECTRONIC_GATEWAY",
            statusCode: 422,
          });
          const subs = await admin.query(
            "SELECT 1 FROM medicaid_submission WHERE medicaid_claim_id=$1",
            [claim.id],
          );
          expect(subs.rowCount).toBe(0);
          expect(published).toHaveLength(0);
          const after = await admin.query("SELECT state FROM medicaid_claim WHERE id=$1", [
            claim.id,
          ]);
          expect(after.rows[0].state).toBe("READY");
        },
      );
    });
  },
);
