/**
 * M23 workers over the bound clearinghouse transport (#707) - LIVE Postgres.
 *
 * With `CLEARINGHOUSE_VENDOR` configured the claim submit/retry workers and the 999/277CA ack crons must use the
 * transport and never the legacy MAC portal. This suite drives the real worker functions against the in-memory
 * clearinghouse (the executable specification of the port), with a legacy portal that fails the test if touched, and the
 * real catalog-validating outbox publisher (a payload that drifts from the `m23.*` catalog rolls the worker back).
 *
 * Also: S01 (#708, #754: starts at a real assemble + validate, not a seeded READY claim) the whole Medicare claim cycle (submit -> two-stage ack -> 835 matched by CLP01 -> posted once ->
 * claim state and ledger agree) and S05 (#709) worker kills against the durable attempt store (no blind resend, an
 * operator settles the in-doubt attempt, the audit trail names them).
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://... bun run test:m23:clearinghouse-submit:live
 * Local PG without pgvector: also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  BillingRuleRegistry,
  claimTotalMatchesLines,
  deriveControlNumber,
  generateExternalPatientControlNumber,
  levelOfCareCoherence,
  placeOfServiceConsistency,
  repositories,
  visitLinesReportable,
} from "@chartwarden/billing";
import { type DbClient, createDbClient, schema } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { createX12835Client } from "@chartwarden/x12-835-client";
import {
  type AckEvent,
  CONTRACT_OPERATOR_ID,
  ClaimMdTransport,
  type ClearinghouseContext,
  type ClearinghouseTransport,
  type DirectMacGateway,
  DirectMacTransport,
  type SubmissionAttemptStore,
} from "@chartwarden/x12-837-client";
import { InMemoryClearinghouse } from "@chartwarden/x12-837-client/testing";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { registerSeam } from "../src/bootstrap/index";
import { createOutboxDispatcher } from "../src/bootstrap/outbox-dispatcher";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import { fixedValidationSeams } from "../src/modules/23-billing-medicare/__tests__/_validation-seams-fixture";
import { tenantClaimMdAccountReference } from "../src/modules/23-billing-medicare/claimmd-evidence/store";
import { createDrizzleAttemptStore } from "../src/modules/23-billing-medicare/clearinghouse-attempt-store";
import { buildM23ClaimSubmissionReader } from "../src/modules/23-billing-medicare/cost-report-seams";
import {
  M23_OUTBOX_EVENTS,
  buildClaimStateService,
  buildClaimValidationContextPort,
  buildClaimValidationService,
  buildDrizzleM23WriteService,
  buildM23RemittanceConsumer,
  buildSubmissionControlNumberReader,
} from "../src/modules/23-billing-medicare/index";
import { buildClearinghouseContextPort } from "../src/modules/23-billing-medicare/jobs/clearinghouse-context";
import {
  type ClaimSubmitJob,
  type ClaimSubmitRetryJob,
  type M23WorkerDeps,
  runAckPull277ca,
  runAckPull999,
  runClaimSubmit,
  runClaimSubmitRetry,
} from "../src/modules/23-billing-medicare/jobs/m23-jobs";
import { buildClaimValidationRunner } from "../src/modules/23-billing-medicare/jobs/m23-worker-ports";
import { buildClaimMdMedicareRoutingService } from "../src/modules/23-billing-medicare/routes/claimmd-medicare-routing-service";
import { buildClaimAssemblyService } from "../src/modules/23-billing-medicare/services/claim-assembly";
import { buildClearinghouseAttemptResolutionService } from "../src/modules/23-billing-medicare/services/clearinghouse-attempt-resolution-service";
import {
  M25_OUTBOX_EVENTS,
  buildM23BackedClaimMatchCandidateProvider,
} from "../src/modules/25-remittance/index";
import {
  PAYEE_UNCHECKED,
  buildDrizzleM25IngestService,
} from "../src/modules/25-remittance/ingest/service-drizzle";
import { buildFullEdi, sha256Hex } from "./_edi835-fixture";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "..", "..", "..", "packages", "db", "migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG = "11111111-1111-1111-1111-111111111111";
const PE = "22222222-2222-2222-2222-222222222222";
const CTX: ClearinghouseContext = {
  organizationId: ORG,
  providerEntityId: PE,
  payerId: "ngs_j6",
  correlationId: "corr",
  usage: "test",
  jurisdiction: "ngs_j6",
};
const SCOPE = { organizationId: ORG, providerEntityId: PE, usage: "test" as const };
const REVIEWED_SOURCE_FINGERPRINT = "a".repeat(64);

describe.skipIf(!DB_URL)("M23 workers over the clearinghouse transport - LIVE Postgres", () => {
  let admin: Client;
  let handle: { db: DbClient; close: () => Promise<void> };

  async function applyMigrations() {
    const stripVector = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (stripVector) {
        sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "?vector"?.*$/gm, "-- (vector stripped)");
        sql = sql.replace(/\bvector\(\d+\)/g, "text");
        sql = sql.replace(/^.*USING hnsw \(.*$/gm, "-- (hnsw stripped)");
      }
      await admin.query(sql);
    }
  }

  /** Seed a READY claim + (optionally) a clean validation run, and a queued claim_submission attempt. */
  async function seedReadyClaim(opts: {
    patient: string;
    attemptIndex: number;
    /** When true, the latest validation run carries one un-overridden blocking (error) failure. */
    withBlockingFailure: boolean;
    /** When true, the attempt is a historical one (sent before external patient control numbers): none is stored. */
    historical?: boolean;
    /** Test-only immutable routing identity installed when the attempt is first persisted. */
    prepareSubmissionBinding?: (claimId: string) => Promise<{
      clearinghouseVendor: "claimmd";
      clearinghouseAccountReference: string;
      clearinghouseMode: "test";
      clearinghouseConfigId: string;
      clearinghouseConfigVersion: number;
      clearinghouseCredentialFingerprint: string;
      expectedRouteFingerprint: string;
    }>;
  }): Promise<{
    claimId: string;
    submissionId: string;
    ccn: string;
    externalPatientControlNumber: string;
  }> {
    const placeholderCcn = `pending-${opts.patient}`;
    // `patient_status_code` (migration 0371): a validated claim always carries its derived discharge
    // status, and the 837I claim document refuses to send one without it.
    const claimId = (
      await admin.query(
        `INSERT INTO claim (organization_id, provider_entity_id, patient_id, admission_id,
         election_period_id_from, election_period_id_to, patient_payer_id, tob, service_from, service_to,
         state, claim_control_number, mac_jurisdiction, total_expected_payment_cents,
         sequestration_applied_pct, sequestration_policy_id, created_by_membership_id,
         patient_status_code)
       VALUES ($1,$2,$3,$2,$2,$2,$2,'811','2026-01-01','2026-01-31','READY',$4,'ngs_j6',100000,'2.00',$2,$2,
         '01')
       RETURNING id`,
        [ORG, PE, opts.patient, placeholderCcn],
      )
    ).rows[0].id as string;
    // The real D4 deterministic control number needs the claim's OWN id (its uuid seeds the opaque
    // base36 segment) — so it can only be derived AFTER the insert above, then backfilled.
    const ccn = deriveControlNumber({
      ccn: "ABC123",
      serviceFrom: "2026-01-01",
      claimId: claimId as never,
      attemptIndex: opts.attemptIndex,
    });
    const externalPatientControlNumber = generateExternalPatientControlNumber();
    await admin.query("UPDATE claim SET claim_control_number = $1 WHERE id = $2", [ccn, claimId]);

    const runId = (
      await admin.query(
        `INSERT INTO validation_run (organization_id, claim_id, trigger, outcome, run_input_hash,
         rules_executed, rules_passed, rules_failed, rules_warn, rules_info, started_at, completed_at,
         duration_ms)
       VALUES ($1,$2,'initial_assembly',$3,$4,1,$5,$6,0,0, now(), now(), 0) RETURNING id`,
        [
          ORG,
          claimId,
          opts.withBlockingFailure ? "failures_present" : "all_pass",
          `hash-${opts.patient}`,
          opts.withBlockingFailure ? 0 : 1,
          opts.withBlockingFailure ? 1 : 0,
        ],
      )
    ).rows[0].id as string;

    if (opts.withBlockingFailure) {
      await admin.query(
        `INSERT INTO validation_result (organization_id, validation_run_id, rule_key, rule_version, severity,
         outcome)
       VALUES ($1,$2,'RC-001',1,'error','fail')`,
        [ORG, runId],
      );
    }

    const submissionBinding = await opts.prepareSubmissionBinding?.(claimId as string);
    const submissionId = submissionBinding
      ? ((
          await admin.query(
            `INSERT INTO claim_submission (
               organization_id, provider_entity_id, kind, claim_id, claim_control_number,
               external_patient_control_number, attempt_index, outcome, reviewed_source_fingerprint,
               clearinghouse_vendor, clearinghouse_account_reference, clearinghouse_mode,
               clearinghouse_config_id, clearinghouse_config_version, clearinghouse_credential_fingerprint,
               expected_route_fingerprint)
             VALUES ($1,$2,'claim_837i',$3,$4,$5,$6,'queued',$7,$8,$9,$10,$11,$12,$13,$14)
             RETURNING id`,
            [
              ORG,
              PE,
              claimId,
              ccn,
              opts.historical ? null : externalPatientControlNumber,
              opts.attemptIndex,
              REVIEWED_SOURCE_FINGERPRINT,
              submissionBinding.clearinghouseVendor,
              submissionBinding.clearinghouseAccountReference,
              submissionBinding.clearinghouseMode,
              submissionBinding.clearinghouseConfigId,
              submissionBinding.clearinghouseConfigVersion,
              submissionBinding.clearinghouseCredentialFingerprint,
              submissionBinding.expectedRouteFingerprint,
            ],
          )
        ).rows[0].id as string)
      : ((
          await admin.query(
            `INSERT INTO claim_submission (organization_id, provider_entity_id, kind, claim_id, claim_control_number,
             external_patient_control_number, attempt_index, outcome, reviewed_source_fingerprint)
           VALUES ($1,$2,'claim_837i',$3,$4,$5,$6,'queued',$7) RETURNING id`,
            [
              ORG,
              PE,
              claimId,
              ccn,
              opts.historical ? null : externalPatientControlNumber,
              opts.attemptIndex,
              REVIEWED_SOURCE_FINGERPRINT,
            ],
          )
        ).rows[0].id as string);

    return { claimId, submissionId, ccn, externalPatientControlNumber };
  }

  async function submissionRow(submissionId: string): Promise<{
    outcome: string;
    outcome_reason: string | null;
    generated_file_uri: string | null;
    dispatch_state: string;
    dispatch_reason_code: string | null;
  }> {
    const { rows } = await admin.query(
      "SELECT outcome, outcome_reason::text AS outcome_reason, generated_file_uri, dispatch_state, dispatch_reason_code FROM claim_submission WHERE id = $1",
      [submissionId],
    );
    return rows[0];
  }

  function runInOrg<T>(fn: (tx: repositories.BillingDb) => Promise<T>): Promise<T> {
    return withOrgContext(handle.db, { organizationId: ORG, userId: "" }, (tx) =>
      fn(tx as unknown as repositories.BillingDb),
    );
  }

  const legacyMustNotRun = () => {
    throw new Error("the legacy MAC portal must not be reached when a vendor is bound");
  };

  function depsFor(
    clearinghouse: ClearinghouseTransport,
    vendor: "in_memory" | "direct_mac" = "in_memory",
    x12Text?: string,
    attempts: SubmissionAttemptStore | null = createDrizzleAttemptStore(handle.db),
  ): M23WorkerDeps {
    const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M23_OUTBOX_EVENTS]));
    return {
      connection: {} as never,
      db: handle.db as unknown as repositories.BillingDb,
      outbox: {
        publish: (tx, e) => publisher.publish(tx as never, { ...e, callerModule: "m23" } as never),
      },
      alerts: { dispatch: async () => {} },
      activeOrgs: { listActiveOrgs: async () => [{ organizationId: ORG }] },
      x12: {
        generate837i: async () => ({ x12: x12Text ?? "ISA*00*...~", correlationId: "corr-1" }),
        generateNoe: async () => ({ x12: "", correlationId: "" }),
        generateNotr: async () => ({ x12: "", correlationId: "" }),
        parse999: legacyMustNotRun as never,
        parse277ca: legacyMustNotRun as never,
      },
      macPortal: {
        upload: legacyMustNotRun as never,
        pullPending999: legacyMustNotRun as never,
        pullPending277ca: legacyMustNotRun as never,
        probeHealth: async () => true,
      },
      // These cases exercise the transport, not the rendering (the loader has its own suites and the gap cases below).
      renderClaim: async () => ({
        x12: x12Text ?? "ISA*00*...~",
        sourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
      }),
      transport: {
        binding: { vendor, transport: clearinghouse },
        contexts: { contextFor: async () => CTX, providerEntitiesFor: async () => [PE] },
        ...(attempts ? { attempts } : {}),
      },
    };
  }

  async function claimState(claimId: string): Promise<string> {
    return (await admin.query("SELECT state FROM claim WHERE id = $1", [claimId])).rows[0].state;
  }

  /**
   * S01 (#754): a claim that gets to READY the way production does - the real assembly service (claim + lines +
   * initial validation run), the write service's validate (DRAFT -> VALIDATING), the validation-run executor over the
   * production context port (VALIDATING -> READY) and the write service's submit (the queued attempt). Only the M5/M6/M8
   * reader seams are fakes (the seam bindings are proven in m23-claim-assembly-seams.live) and the rule set is the
   * assembly-line rules, so the fake clinical chain is not asked to satisfy CTI/F2F rules.
   */
  async function assembleReadyClaim(): Promise<{
    claimId: string;
    submissionId: string;
    ccn: string;
    externalPatientControlNumber: string;
  }> {
    const now = new Date("2025-11-10T00:00:00.000Z");
    const registry = new BillingRuleRegistry();
    for (const rule of [
      claimTotalMatchesLines,
      levelOfCareCoherence,
      placeOfServiceConsistency,
      visitLinesReportable,
    ])
      registry.registerRule(rule);
    registry.freeze();
    const fixed = fixedValidationSeams(
      { admissionId: randomUUID(), hospiceAdmissionDate: "2025-11-01" },
      now,
    );
    const patientPayerId = randomUUID();
    // The fixture's ids are labels; the claim columns are uuids.
    const seams = {
      ...fixed,
      patientPayer: {
        medicarePrimaryForRange: async () => ({
          patientPayerId,
          medicarePrimary: true,
        }),
        medicarePrimaryForRangeInTransaction: async () => ({
          patientPayerId,
          medicarePrimary: true,
        }),
      },
      electionPeriods: {
        coveringRange: async (...a: Parameters<typeof fixed.electionPeriods.coveringRange>) =>
          (await fixed.electionPeriods.coveringRange(...a)).map((e) => ({
            ...e,
            electionPeriodId: randomUUID(),
          })),
      },
      levelOfCare: {
        periodsInRange: async (...a: Parameters<typeof fixed.levelOfCare.periodsInRange>) =>
          (await fixed.levelOfCare.periodsInRange(...a)).map((p) => ({
            ...p,
            levelOfCarePeriodId: randomUUID(),
          })),
      },
      referenceData: {
        ...fixed.referenceData,
        activeSequestrationPolicy: async () => ({
          sequestrationPolicyId: randomUUID(),
          percentage: "2.00",
          effectiveFrom: "2025-01-01",
          effectiveTo: null,
        }),
      },
      ruleRegistry: registry,
    };
    const membershipId = (
      await admin.query(`SELECT id FROM membership WHERE user_id = $1 AND organization_id = $2`, [
        CONTRACT_OPERATOR_ID,
        ORG,
      ])
    ).rows[0].id as string;
    const actor = {
      organizationId: ORG,
      userId: CONTRACT_OPERATOR_ID,
      membershipId,
      actorKind: "user" as const,
    };
    const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M23_OUTBOX_EVENTS]));
    const outbox = {
      publish: (tx: never, e: never) =>
        publisher.publish(tx, { ...(e as object), callerModule: "m23" } as never),
    };
    const write = buildDrizzleM23WriteService(handle.db as never, {
      outbox: outbox as never,
      jobs: { enqueue: async () => ({ jobId: randomUUID() }) },
      providerCcn: { ccnForProviderEntity: async () => "123456" },
    });

    const assembled = await buildClaimAssemblyService(handle.db as never, {
      ...seams,
      outbox: outbox as never,
    }).assemble(actor, {
      providerEntityId: PE,
      patientId: randomUUID(),
      serviceFrom: "2025-11-01",
      serviceTo: "2025-11-07",
      tob: "812",
    });
    expect(assembled).toMatchObject({ state: "DRAFT", initialValidationOutcome: "all_pass" });

    const writeActor = { ...actor, roles: ["org_admin"], stepUpRecent: true };
    const { validationRunId } = await write.validateClaim(writeActor, assembled.claimId);
    const validation = buildClaimValidationService(
      handle.db as never,
      registry,
      buildClaimStateService(handle.db as never, { outbox: outbox as never }),
      {
        contextPort: buildClaimValidationContextPort({
          seams,
          eligibilityBound: false,
          now: () => now,
        }),
      },
    );
    await runInOrg((tx) =>
      buildClaimValidationRunner({ validation }).run({
        tx: tx as never,
        organizationId: ORG,
        claimId: assembled.claimId,
        validationRunId,
        trigger: "initial_assembly",
      }),
    );
    expect(await claimState(assembled.claimId)).toBe("READY");

    const currentClaimResult = await admin.query("SELECT version FROM claim WHERE id = $1", [
      assembled.claimId,
    ]);
    const currentClaim = currentClaimResult.rows[0];
    const accepted = await write.submitClaim(writeActor, assembled.claimId, {
      expectedVersion: currentClaim.version,
      reviewedSourceFingerprint: "a".repeat(64),
    });
    return {
      claimId: assembled.claimId,
      submissionId: accepted.submissionId,
      ccn: accepted.claimControlNumber,
      externalPatientControlNumber: accepted.externalPatientControlNumber,
    };
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES) {
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
    }
    await applyMigrations();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A')",
      [ORG],
    );
    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,'op@m23-ch.test')`, [
      CONTRACT_OPERATOR_ID,
    ]);
    await admin.query(
      `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active')`,
      [CONTRACT_OPERATOR_ID, ORG],
    );
    handle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
    // The registration production boot makes, so M25's CLP01 matcher reaches the real `claim` table.
    registerSeam("ClaimSubmissionReader", buildM23ClaimSubmissionReader(handle.db));
  }, 240_000);

  afterAll(async () => {
    if (handle) await handle.close();
    if (admin) await admin.end();
  });

  it("a clean claim goes READY -> SUBMITTED through the clearinghouse, never the legacy portal", async () => {
    const clearinghouse = new InMemoryClearinghouse();
    const { claimId, submissionId, ccn, externalPatientControlNumber } = await seedReadyClaim({
      patient: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    const job: ClaimSubmitJob = {
      organizationId: ORG,
      claimId,
      submissionId,
      claimControlNumber: ccn,
      externalPatientControlNumber,
      attemptIndex: 0,
      reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
    };

    await runInOrg((tx) => runClaimSubmit(tx, depsFor(clearinghouse), job));

    expect(await claimState(claimId)).toBe("SUBMITTED");
    const sub = await submissionRow(submissionId);
    expect(sub.outcome).toBe("submitted");
    expect(sub.generated_file_uri).toMatch(/^clearinghouse:in_memory:/);
    const status = await clearinghouse.fetchClaimStatus(CTX, externalPatientControlNumber);
    expect(status).toMatchObject({ ok: true, data: { state: "received" } });
  });

  it("a persisted route closed at the final worker fence leaves a durable refusal and no upload", async () => {
    const adapterFetch = vi.fn<typeof fetch>(
      async () => new Response("synthetic receipt", { status: 200 }),
    );
    const claimMdAdapter = new ClaimMdTransport({
      keys: { test: "synthetic-test-key" },
      attempts: createDrizzleAttemptStore(handle.db),
      fetch: adapterFetch,
    });
    const membershipId = (
      await admin.query("SELECT id FROM membership WHERE user_id = $1 AND organization_id = $2", [
        CONTRACT_OPERATOR_ID,
        ORG,
      ])
    ).rows[0]?.id as string;
    const configId = randomUUID();
    const payerId = randomUUID();
    const routeId = randomUUID();
    const accountReference = tenantClaimMdAccountReference(ORG);

    // This is a disposable fixture seed: normal RLS-scoped M23 reads and the supported route-close
    // owner operation are exercised below. No vendor or BAA status is asserted by this fixture.
    await withOrgContext(handle.db, { organizationId: ORG, userId: CONTRACT_OPERATOR_ID }, (tx) =>
      tx.insert(schema.tenantClearinghouseConfig).values({
        id: configId,
        organizationId: ORG,
        vendor: "claimmd",
        mode: "test",
        status: "draft",
        secretCipher: "synthetic-test-envelope",
        secretDekVersion: 1,
        credentialFingerprint: "c".repeat(64),
        credentialFingerprintKeyId: "d".repeat(16),
        setByMembershipId: membershipId,
        version: 1,
      }),
    );
    await withOrgContext(
      handle.db,
      { organizationId: ORG, userId: CONTRACT_OPERATOR_ID },
      async (tx) => {
        await tx.insert(schema.medicareProviderRouting).values({
          organizationId: ORG,
          providerEntityId: PE,
          macJurisdiction: "ngs_j6",
          effectiveFrom: "2025-01-01",
          provenance: "manual",
          setByMembershipId: membershipId,
          setReason: "legacy_review",
        });
        await tx.insert(schema.claimmdMedicarePayerRoute).values({
          id: routeId,
          organizationId: ORG,
          providerEntityId: PE,
          payerId,
          macJurisdiction: "ngs_j6",
          accountReference,
          usage: "test",
          externalPayerId: "SYNTEST",
          transactionType: "837i",
          effectiveFrom: "2025-01-01",
          status: "active",
          provenance: "offline_uat_contract",
          createdByMembershipId: membershipId,
        });
        await tx.insert(schema.claimmdMedicarePayerEnrollment).values({
          organizationId: ORG,
          providerEntityId: PE,
          payerId,
          accountReference,
          usage: "test",
          transactionType: "837i",
          status: "pending",
          verificationSource: "offline_uat_contract",
          verificationRef: "offline:route-race:837i",
          effectiveFrom: "2025-01-01",
        });
      },
    );

    const offlineExecution = {
      organizationId: ORG,
      providerEntityId: PE,
      accountReference,
      credentialReference: "credential-reference-synthetic",
      authorizeConfiguration: async (organizationId: string, row: { id: string }) =>
        organizationId === ORG && row.id === configId,
      authorizeRoute: async (input: {
        organizationId: string;
        providerEntityId: string;
        accountReference: string;
        usage: string;
        transactionType: string;
        provenance: string;
      }) =>
        input.organizationId === ORG &&
        input.providerEntityId === PE &&
        input.accountReference === accountReference &&
        input.usage === "test" &&
        input.transactionType === "837i" &&
        input.provenance === "offline_uat_contract",
      authorizePendingEnrollment: async () => true,
      allowsTransaction: async () => true,
    };
    const actualContexts = buildClearinghouseContextPort({
      db: handle.db,
      env: {},
      binding: { vendor: "claimmd", account: "tenant" },
      usageFor: async () => "test",
      offlineExecution: offlineExecution as never,
      providerNpi: async () => "1234567893",
      coveragePayerFacts: async () => ({
        payerId,
        coverageKind: "medicare_ffs",
        effectiveFrom: "2025-01-01",
        effectiveTo: null,
      }),
      activeMedicarePayerById: async (_tx, id) =>
        id === payerId
          ? {
              id: payerId,
              x12PayerId: "SYNTEST",
              name: "Synthetic Medicare Test Payer",
              updatedAt: new Date("2025-01-01T00:00:00.000Z"),
            }
          : null,
    });
    let routeFingerprint: string | undefined;
    const seeded = await seedReadyClaim({
      patient: "f1f1f1f1-f1f1-41f1-81f1-f1f1f1f1f1f1",
      attemptIndex: 0,
      withBlockingFailure: false,
      prepareSubmissionBinding: async (claimId) => {
        const initialContext = await actualContexts.contextFor(ORG, PE, {
          effectiveDate: "2026-01-01",
          claimId,
        });
        const fingerprint = initialContext.claimMdRouteFingerprint;
        if (!fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint)) {
          throw new Error("test fixture did not resolve its route fingerprint");
        }
        routeFingerprint = fingerprint;
        return {
          clearinghouseVendor: "claimmd",
          clearinghouseAccountReference: accountReference,
          clearinghouseMode: "test",
          clearinghouseConfigId: configId,
          clearinghouseConfigVersion: 1,
          clearinghouseCredentialFingerprint: "c".repeat(64),
          expectedRouteFingerprint: fingerprint,
        };
      },
    });
    const expectedRouteFingerprint = routeFingerprint;
    if (!expectedRouteFingerprint) throw new Error("test fixture did not bind its reviewed route");

    let reachedFinalFence!: () => void;
    const finalFence = new Promise<void>((resolve) => {
      reachedFinalFence = resolve;
    });
    let releaseFinalFence!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseFinalFence = resolve;
    });
    let outboundX12 = "";
    const evidence = {
      accountReference,
      usage: "test" as const,
      reserve: async (input: { outboundX12: string }) => {
        outboundX12 = input.outboundX12;
        reachedFinalFence();
        await release;
        return "synthetic-route-race-evidence";
      },
      readOutboundX12: async () => outboundX12,
      observe: async () => {},
    };
    const transport = {
      binding: {
        vendor: "claimmd",
        account: "tenant",
        accountReference: "credential-reference-synthetic",
        transport: claimMdAdapter,
      },
      contexts: actualContexts,
      offlineExecution: offlineExecution as never,
      attempts: createDrizzleAttemptStore(handle.db),
      tenantClaimMdEvidence: {
        submission: () => evidence,
        notice: () => ({}) as never,
      },
    } as never;
    const source = readFileSync(
      join(
        __dirname,
        "..",
        "..",
        "..",
        "packages",
        "x12-837-client",
        "src",
        "clearinghouse",
        "__fixtures__",
        "stedi-claim.x12",
      ),
      "utf8",
    );
    const base = depsFor(claimMdAdapter);
    const deps: M23WorkerDeps = {
      ...base,
      transport,
      renderClaim: async ({ claimControlNumber }) => ({
        x12: source.replaceAll("WXHOSP0001", claimControlNumber),
        sourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
      }),
    };
    const job: ClaimSubmitJob = {
      organizationId: ORG,
      claimId: seeded.claimId,
      submissionId: seeded.submissionId,
      claimControlNumber: seeded.ccn,
      externalPatientControlNumber: seeded.externalPatientControlNumber,
      attemptIndex: 0,
      expectedRouteFingerprint,
      reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
    };

    const runningWorker = runInOrg((tx) => runClaimSubmit(tx, deps, job));
    let timeoutHandle: ReturnType<typeof setTimeout>;
    const routeRaceTimeout = new Promise<"timed-out">((resolve) => {
      timeoutHandle = setTimeout(() => resolve("timed-out"), 10_000);
    });
    const reachedFence = await Promise.race([
      finalFence.then(() => true),
      runningWorker.then(() => false),
      routeRaceTimeout,
    ]);
    clearTimeout(timeoutHandle!);
    if (reachedFence === "timed-out") {
      throw new Error(
        "worker did not reach the protected artifact reservation before the final dispatch fence",
      );
    }
    if (!reachedFence) {
      const early = await submissionRow(seeded.submissionId);
      throw new Error(
        `worker ended before the final route fence (${early.outcome}/${early.outcome_reason ?? "no reason"})`,
      );
    }
    const routeService = buildClaimMdMedicareRoutingService(
      handle.db,
      { ccnForProviderEntity: async () => "SYN001" },
      {},
      async (_tx, id) =>
        id === payerId
          ? {
              id: payerId,
              x12PayerId: "SYNTEST",
              name: "Synthetic Medicare Test Payer",
              updatedAt: new Date("2025-01-01T00:00:00.000Z"),
            }
          : null,
    );
    await routeService.closeRoute(
      {
        organizationId: ORG,
        userId: CONTRACT_OPERATOR_ID,
        membershipId,
        actorKind: "user",
        roles: ["org_admin"],
        stepUpRecent: true,
      } as never,
      { providerEntityId: PE, routeId, effectiveTo: "2025-12-31" },
    );
    releaseFinalFence();
    await runningWorker;

    expect(adapterFetch).not.toHaveBeenCalled();
    expect(await submissionRow(seeded.submissionId)).toMatchObject({
      outcome: "failed_portal",
      outcome_reason: "CLEARINGHOUSE_AUTHORITY_CHANGED",
      dispatch_state: "finished",
      generated_file_uri: null,
    });
    const route = (await routeService.list(
      {
        organizationId: ORG,
        userId: CONTRACT_OPERATOR_ID,
        membershipId,
        actorKind: "user",
        roles: ["org_admin"],
        stepUpRecent: true,
      } as never,
      PE,
    )) as { routes: Array<{ id: string; effectiveTo: string | null }> };
    expect(route.routes.find((row) => row.id === routeId)?.effectiveTo).toBe("2025-12-31");
  });

  /** The REAL loader over a claim row with no lines, no admission and no parties: every gap, no beneficiary read. */
  function gappedLoaderDeps(clearinghouse: ClearinghouseTransport) {
    const unreachable = (what: string) => () => {
      throw new Error(`${what} must not be read for a claim that cannot be sent`);
    };
    // The durable store is bound as in production: the interchange number is allocated before the loader reports its gaps.
    const { renderClaim: _stub, ...deps } = depsFor(
      clearinghouse,
      "in_memory",
      undefined,
      createDrizzleAttemptStore(handle.db),
    );
    return {
      ...deps,
      claim837i: {
        admission: { resolveForRange: async () => null },
        mbiUnlock: unreachable("the MBI"),
        patients: { findById: unreachable("the patient") } as never,
        addresses: { primaryAddress: unreachable("the address") } as never,
        parties: () => ({
          partiesFor: async () => ({
            submitter: null,
            receiver: null,
            billingProvider: null,
            payer: null,
          }),
        }),
      },
    } satisfies M23WorkerDeps;
  }

  it("a loader gap fails the attempt as failed_worker naming the gaps, and nothing is sent", async () => {
    const clearinghouse = new InMemoryClearinghouse();
    const { claimId, submissionId, ccn, externalPatientControlNumber } = await seedReadyClaim({
      patient: "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    const job: ClaimSubmitJob = {
      organizationId: ORG,
      claimId,
      submissionId,
      claimControlNumber: ccn,
      externalPatientControlNumber,
      attemptIndex: 0,
      reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
    };

    await runInOrg((tx) => runClaimSubmit(tx, gappedLoaderDeps(clearinghouse), job));

    expect(await claimState(claimId)).toBe("READY");
    const sub = await submissionRow(submissionId);
    expect(sub.outcome).toBe("failed_worker");
    expect(sub.outcome_reason).toBe("CLAIM_PREPARATION_FAILED");
    expect(
      await clearinghouse.fetchClaimStatus(CTX, externalPatientControlNumber),
    ).not.toMatchObject({
      data: { state: "received" },
    });
  });

  it("a loader gap on the retry worker records a failed_worker attempt and keeps the claim READY", async () => {
    const clearinghouse = new InMemoryClearinghouse();
    const { claimId, submissionId } = await seedReadyClaim({
      patient: "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    const job: ClaimSubmitRetryJob = {
      organizationId: ORG,
      claimId,
      submissionId,
      attemptIndex: 0,
    };

    await runInOrg((tx) => runClaimSubmitRetry(tx, gappedLoaderDeps(clearinghouse), job));

    expect(await claimState(claimId)).toBe("READY");
    const { rows } = await admin.query(
      "SELECT outcome, outcome_reason FROM claim_submission WHERE claim_id = $1 AND attempt_index = 1",
      [claimId],
    );
    expect(rows[0]?.outcome).toBe("failed_worker");
    expect(rows[0]?.outcome_reason).toBe("CLAIM_PREPARATION_FAILED");
  });

  it("the retry worker files through the vendor; an outage leaves the claim READY with a failed_portal attempt", async () => {
    const clearinghouse = new InMemoryClearinghouse();
    const { claimId, submissionId } = await seedReadyClaim({
      patient: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    await clearinghouse.control.setOutage(true);
    const job: ClaimSubmitRetryJob = {
      organizationId: ORG,
      claimId,
      submissionId,
      attemptIndex: 0,
    };
    await runInOrg((tx) => runClaimSubmitRetry(tx, depsFor(clearinghouse), job));
    expect(await claimState(claimId)).toBe("READY");
    const failed = await admin.query(
      "SELECT id, attempt_index, outcome, outcome_reason FROM claim_submission WHERE claim_id = $1 ORDER BY attempt_index DESC LIMIT 1",
      [claimId],
    );
    expect(failed.rows[0].outcome).toBe("failed_portal");
    expect(failed.rows[0].outcome_reason).toBe("CH_UNAVAILABLE");

    await clearinghouse.control.setOutage(false);
    await runInOrg((tx) =>
      runClaimSubmitRetry(tx, depsFor(clearinghouse), {
        ...job,
        submissionId: failed.rows[0].id,
        attemptIndex: failed.rows[0].attempt_index,
      }),
    );
    expect(await claimState(claimId)).toBe("SUBMITTED");
  });

  it("an upload left in doubt is not re-sent by the retry worker under a fresh control number", async () => {
    const inMemory = new InMemoryClearinghouse();
    const inDoubt = Object.create(inMemory) as InMemoryClearinghouse;
    inDoubt.submitClaim = async () => ({
      ok: false,
      degraded: {
        code: "CH_IN_DOUBT",
        reason: "the MAC portal upload may have landed",
        ambiguous: true,
      },
    });
    const deps = depsFor(inMemory);
    const doubtful: M23WorkerDeps = {
      ...deps,
      transport: {
        ...(deps.transport as NonNullable<M23WorkerDeps["transport"]>),
        binding: { vendor: "in_memory", transport: inDoubt },
      },
    };
    const { claimId, submissionId, ccn, externalPatientControlNumber } = await seedReadyClaim({
      patient: "dddddddd-dddd-dddd-dddd-dddddddddddd",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    await runInOrg((tx) =>
      runClaimSubmit(tx, doubtful, {
        organizationId: ORG,
        claimId,
        submissionId,
        claimControlNumber: ccn,
        externalPatientControlNumber,
        attemptIndex: 0,
        reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
      }),
    );
    expect(await claimState(claimId)).toBe("READY");
    expect(await submissionRow(submissionId)).toMatchObject({
      outcome: "queued",
      dispatch_state: "in_doubt",
    });

    // The healthy transport must not be asked to file it again until the attempt is reconciled.
    const retry: ClaimSubmitRetryJob = {
      organizationId: ORG,
      claimId,
      submissionId,
      attemptIndex: 0,
    };
    await runInOrg((tx) => runClaimSubmitRetry(tx, deps, retry));
    expect(await submissionRow(submissionId)).toMatchObject({
      outcome: "queued",
      dispatch_state: "in_doubt",
    });
    expect(await claimState(claimId)).toBe("READY");
  });

  it("a late retry delivery after a terminal successful send adds no attempt or upload", async () => {
    const clearinghouse = new InMemoryClearinghouse();
    const upload = vi.spyOn(clearinghouse, "submitClaim");
    const deps = depsFor(clearinghouse);
    const { claimId, submissionId, ccn, externalPatientControlNumber } = await seedReadyClaim({
      patient: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    await runInOrg((tx) =>
      runClaimSubmit(tx, deps, {
        organizationId: ORG,
        claimId,
        submissionId,
        claimControlNumber: ccn,
        externalPatientControlNumber,
        attemptIndex: 0,
        reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
      }),
    );
    await runInOrg((tx) =>
      runClaimSubmitRetry(tx, deps, {
        organizationId: ORG,
        claimId,
        submissionId,
        attemptIndex: 0,
      }),
    );
    const attempts = await admin.query(
      "SELECT count(*)::int AS count FROM claim_submission WHERE claim_id = $1",
      [claimId],
    );
    expect(attempts.rows[0].count).toBe(1);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(await claimState(claimId)).toBe("SUBMITTED");
  });

  it("an acknowledgment finds its attempt by the transmitted external control number, or by the claim control number when the attempt has none (historical)", async () => {
    const current = await seedReadyClaim({
      patient: "a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    const historical = await seedReadyClaim({
      patient: "a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8",
      attemptIndex: 0,
      withBlockingFailure: false,
      historical: true,
    });
    const find = (controlNumber: string) =>
      runInOrg((tx) =>
        new repositories.ClaimSubmissionRepository(tx).findLatestAttempt(PE, controlNumber),
      );

    expect((await find(current.externalPatientControlNumber))?.id).toBe(current.submissionId);
    // the internal number does not identify an attempt that was transmitted under an external one
    expect(await find(current.ccn)).toBeNull();
    expect((await find(historical.ccn))?.id).toBe(historical.submissionId);
    expect(await find("NO-SUCH-CONTROL-NUMBER")).toBeNull();

    // The direct-MAC gateway routes a 277CA back by the number its reader returns, so that must be the same number.
    const controlNumberOf = buildSubmissionControlNumberReader(handle.db);
    expect(await controlNumberOf(ORG, current.submissionId)).toBe(
      current.externalPatientControlNumber,
    );
    expect(await controlNumberOf(ORG, historical.submissionId)).toBe(historical.ccn);
    expect(await controlNumberOf(ORG, randomUUID())).toBeNull();
  });

  it("the ack crons pull both stages from the vendor: clearinghouse accept -> ACK_PENDING, payer accept -> ACK_ACCEPTED", async () => {
    const clearinghouse = new InMemoryClearinghouse();
    const deps = depsFor(clearinghouse);
    const { claimId, submissionId, ccn, externalPatientControlNumber } = await seedReadyClaim({
      patient: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      attemptIndex: 0,
      withBlockingFailure: false,
    });
    await runInOrg((tx) =>
      runClaimSubmit(tx, deps, {
        organizationId: ORG,
        claimId,
        submissionId,
        claimControlNumber: ccn,
        externalPatientControlNumber,
        attemptIndex: 0,
        reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
      }),
    );

    await clearinghouse.control.clearinghouseAccepts(externalPatientControlNumber, SCOPE);
    await runAckPull999(deps);
    expect(await claimState(claimId)).toBe("ACK_PENDING");

    // The clearinghouse-stage answer alone never reaches ACK_ACCEPTED (ADR-0053 D2).
    await runAckPull277ca(deps);
    expect(await claimState(claimId)).toBe("ACK_PENDING");

    await clearinghouse.control.payerAccepts(externalPatientControlNumber, "ICN-LIVE-1", SCOPE);
    await runAckPull277ca(deps);
    expect(await claimState(claimId)).toBe("ACK_ACCEPTED");
    // Re-pulling from the start is a no-op (the ack row is unique per event).
    await runAckPull999(deps);
    await runAckPull277ca(deps);
    expect(await claimState(claimId)).toBe("ACK_ACCEPTED");
    const rows = await admin.query(
      "SELECT kind::text AS kind, stage::text AS stage FROM claim_acknowledgment WHERE claim_id = $1 ORDER BY kind::text",
      [claimId],
    );
    expect(rows.rows).toEqual([
      { kind: "ack_277ca", stage: "payer" },
      { kind: "ack_999", stage: "clearinghouse" },
    ]);
  });

  it("S01 (#708): submit -> clearinghouse ack -> payer ack -> 835 matched by CLP01 -> posted exactly once; claim state and ledger agree", async () => {
    const clearinghouse = new InMemoryClearinghouse();
    const deps = depsFor(clearinghouse);
    const { claimId, submissionId, ccn, externalPatientControlNumber } = await assembleReadyClaim();
    await runInOrg((tx) =>
      runClaimSubmit(tx, deps, {
        organizationId: ORG,
        claimId,
        submissionId,
        claimControlNumber: ccn,
        externalPatientControlNumber,
        attemptIndex: 0,
        reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
      }),
    );
    await clearinghouse.control.clearinghouseAccepts(externalPatientControlNumber, SCOPE);
    await runAckPull999(deps);
    await clearinghouse.control.payerAccepts(externalPatientControlNumber, "ICN-CYCLE-1", SCOPE);
    await runAckPull277ca(deps);
    expect(await claimState(claimId)).toBe("ACK_ACCEPTED");

    // The payer pays: the clearinghouse delivers an 835 whose CLP01 is our claim control number.
    const raw = buildFullEdi("000000811", "0811", "1000.00", {
      clp01: ccn,
      icn: "ICN-CYCLE-1",
      charge: "1000.50",
      paid: "1000.00",
      patientResponsibility: "0.50",
    });
    await clearinghouse.control.deliverRemittance("rem-cycle-1", raw, SCOPE);
    const delivered = await clearinghouse.fetchRemittances(CTX, null);
    if (!delivered.ok) throw new Error("the in-memory clearinghouse must deliver the 835");
    const file = delivered.data.items.find((r) => r.remittanceId === "rem-cycle-1");
    expect(file?.rawX12).toBe(raw);

    const catalog = buildBootOutboxCatalog([M23_OUTBOX_EVENTS, M25_OUTBOX_EVENTS]);
    const publisher = buildTxOutboxPublisher(catalog);
    const staged = new Map<string, string>();
    const m25 = buildDrizzleM25IngestService(handle.db, {
      payeeNpi: PAYEE_UNCHECKED,
      client: createX12835Client(),
      rawStore: {
        put: async (_org, id, text) => void staged.set(id, text),
        get: async (_org, id) => staged.get(id) ?? null,
        delete: async (_org, id) => void staged.delete(id),
      },
      // CARC 1 (deductible, PR) is informational: it seeds the patient-responsibility ledger, not a denial.
      terminology: {
        lookup: async () => ({
          category: "informational",
          plainLanguage: "patient responsibility",
        }),
      },
      claims: { medicare: buildM23BackedClaimMatchCandidateProvider() },
      outbox: {
        publish: (tx, e) => publisher.publish(tx as never, { ...e, callerModule: "m25" } as never),
      },
    });
    const ingest = {
      providerEntityId: PE,
      payerId: PE,
      payerKind: "medicare" as const,
      objectKey: "minio/cycle.835",
      fileSha256: sha256Hex(raw),
      rawEdi: raw,
    };
    const received = await m25.receiveAdvice({ organizationId: ORG }, ingest);
    expect(received).toEqual({ outcome: "queued", adviceId: expect.any(String) });
    if (received.outcome !== "queued") throw new Error("unreachable");
    expect(await m25.postAdvice({ organizationId: ORG }, received.adviceId)).toMatchObject({
      outcome: "posted",
      postedLineCount: 1,
      unmatchedLineCount: 0,
    });

    const dispatcher = createOutboxDispatcher({
      db: handle.db,
      orgs: { listActiveOrgs: async () => [{ organizationId: ORG }] },
      eventCatalog: catalog,
      consumers: [
        buildM23RemittanceConsumer({
          db: handle.db,
          outbox: {
            publish: (tx, input) =>
              publisher.publish(tx as never, { ...input, callerModule: "m23" } as never),
          },
        }),
      ],
    });
    await dispatcher.tick();
    expect(await claimState(claimId)).toBe("PAID");

    // Redelivery of the file, a second post and a second drain change nothing.
    expect(await m25.receiveAdvice({ organizationId: ORG }, ingest)).toMatchObject({
      outcome: "duplicate",
    });
    expect(await m25.postAdvice({ organizationId: ORG }, received.adviceId)).toMatchObject({
      outcome: "already_posted",
    });
    await dispatcher.tick();

    const lines = await admin.query(
      `SELECT match_state, claim_id, clp04_total_payment_amount::text AS paid
         FROM remittance_line WHERE remittance_advice_id = $1`,
      [received.adviceId],
    );
    expect(lines.rows).toEqual([{ match_state: "posted", claim_id: claimId, paid: "1000.00" }]);
    const ledger = await admin.query(
      `SELECT count(*)::int AS n FROM patient_responsibility_ledger pl
         JOIN remittance_line rl ON pl.remittance_line_id = rl.id WHERE rl.remittance_advice_id = $1`,
      [received.adviceId],
    );
    expect(ledger.rows[0].n).toBe(1);
    // The claim moved to PAID once, from ACK_ACCEPTED, on this very advice (the state service's history row).
    const paidHistory = await admin.query(
      `SELECT from_state::text AS from_state, remittance_advice_id
         FROM claim_state_history WHERE claim_id = $1 AND to_state = 'PAID'`,
      [claimId],
    );
    expect(paidHistory.rows).toEqual([
      { from_state: "ACK_ACCEPTED", remittance_advice_id: received.adviceId },
    ]);
    const paidEvents = await admin.query(
      "SELECT count(*)::int AS n FROM outbox_event WHERE event_type = 'm25.remittance.claim_paid' AND organization_id = $1 AND payload->>'claimId' = $2",
      [ORG, claimId],
    );
    expect(paidEvents.rows[0].n).toBe(1);
  });

  describe("S05 (#709): a killed worker never causes a blind resend", () => {
    const X12_CLAIM = readFileSync(
      join(
        __dirname,
        "..",
        "..",
        "..",
        "packages",
        "x12-837-client",
        "src",
        "clearinghouse",
        "__fixtures__",
        "stedi-claim.x12",
      ),
      "utf8",
    );
    const KILLED = "worker killed";

    function rig(opts?: { dropAfterLanding?: boolean }) {
      const uploads: string[] = [];
      const anomalies: unknown[] = [];
      const acks: AckEvent[] = [];
      const gateway: DirectMacGateway = {
        generate: async () => ({ x12: X12_CLAIM }),
        upload: async ({ controlNumber }) => {
          uploads.push(controlNumber);
          // The file is at the MAC portal, but the answer never reaches the worker.
          if (opts?.dropAfterLanding) throw new Error("connection reset after the upload landed");
          return { accepted: true, fileId: `file-${uploads.length}` };
        },
        pullAcknowledgments: async () => [...acks],
      };
      const store = createDrizzleAttemptStore(handle.db);
      return {
        uploads,
        anomalies,
        acks,
        store,
        deps: (attempts: SubmissionAttemptStore = store) =>
          depsFor(
            new DirectMacTransport({ attempts, gateway, onAnomaly: (a) => anomalies.push(a) }),
            "direct_mac",
            X12_CLAIM,
            store,
          ),
      };
    }

    async function seed(patient: string) {
      const seeded = await seedReadyClaim({ patient, attemptIndex: 0, withBlockingFailure: false });
      const job: ClaimSubmitJob = {
        organizationId: ORG,
        claimId: seeded.claimId,
        submissionId: seeded.submissionId,
        claimControlNumber: seeded.ccn,
        externalPatientControlNumber: seeded.externalPatientControlNumber,
        attemptIndex: 0,
        reviewedSourceFingerprint: REVIEWED_SOURCE_FINGERPRINT,
      };
      const retry: ClaimSubmitRetryJob = {
        organizationId: ORG,
        claimId: seeded.claimId,
        submissionId: seeded.submissionId,
        attemptIndex: 0,
      };
      return { ...seeded, job, retry };
    }

    /** Run the worker and then "kill" it: its database transaction never commits. */
    const runThenKill = (deps: M23WorkerDeps, job: ClaimSubmitJob) =>
      runInOrg(async (tx) => {
        await runClaimSubmit(tx, deps, job);
        throw new Error(KILLED);
      });

    const attemptStatus = async (ccn: string) =>
      (
        await admin.query(
          "SELECT status::text AS status FROM clearinghouse_submission_attempt WHERE idempotency_key = $1",
          [`m23.claim.${ccn}`],
        )
      ).rows.map((r) => r.status);

    const operator = (store: SubmissionAttemptStore) =>
      buildClearinghouseAttemptResolutionService(
        store,
        () => new Date(Date.now() + 48 * 60 * 60_000),
      );

    const resolveInput = (ccn: string) =>
      ({ providerEntityId: PE, usage: "test", idempotencyKey: `m23.claim.${ccn}` }) as const;

    /** After the kill, the redelivered job surfaces the in-doubt attempt and sends nothing. */
    async function expectSurfacedNotResent(
      r: ReturnType<typeof rig>,
      c: Awaited<ReturnType<typeof seed>>,
      sentBefore: number,
    ) {
      expect(await attemptStatus(c.ccn)).toEqual(["reserved"]);
      expect(await claimState(c.claimId)).toBe("READY");
      expect(await submissionRow(c.submissionId)).toMatchObject({
        outcome: "queued",
        dispatch_state: "in_doubt",
      });

      await runInOrg((tx) => runClaimSubmit(tx, r.deps(), c.job));
      const sub = await submissionRow(c.submissionId);
      expect(sub).toMatchObject({ outcome: "queued", dispatch_state: "in_doubt" });
      expect(await claimState(c.claimId)).toBe("READY");
      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(r.uploads).toHaveLength(sentBefore);
      expect(await attemptStatus(c.ccn)).toEqual(["reserved"]);
    }

    it("killed after the reservation, before the send: surfaced, not resent; 'not filed' lets the retry send once under a new number", async () => {
      const r = rig();
      const c = await seed("f1f1f1f1-f1f1-f1f1-f1f1-f1f1f1f1f1f1");
      // The worker dies right after the reservation commits: the store write is the last thing that happened.
      const dyingStore: SubmissionAttemptStore = {
        ...r.store,
        reserve: async (a) => {
          const held = await r.store.reserve(a);
          throw new Error(`${KILLED} after ${held.attempt.status}`);
        },
      };
      await expect(runThenKill(r.deps(dyingStore), c.job)).rejects.toThrow(KILLED);
      expect(r.uploads).toHaveLength(0);
      expect(await submissionRow(c.submissionId)).toMatchObject({
        outcome: "failed_portal",
        dispatch_state: "finished",
      });
      expect(await attemptStatus(c.ccn)).toEqual(["reserved"]);
      expect(await claimState(c.claimId)).toBe("READY");

      const settled = await operator(r.store).resolveStale(
        { organizationId: ORG, userId: CONTRACT_OPERATOR_ID },
        { ...resolveInput(c.ccn), outcome: "not_filed" },
      );
      expect(settled.status).toBe("voided");
      const audit = await admin.query(
        "SELECT actor_user_id FROM audit_event WHERE resource_kind='clearinghouse_submission_attempt' AND event_type='clearinghouse_submission_attempt.update' ORDER BY created_at DESC LIMIT 1",
      );
      expect(audit.rows[0]?.actor_user_id).toBe(CONTRACT_OPERATOR_ID);

      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(await claimState(c.claimId)).toBe("SUBMITTED");
      expect(r.uploads).toHaveLength(1);
      expect(r.uploads[0]).not.toBe(c.externalPatientControlNumber);
    });

    it("killed after the send, before the response: surfaced, not resent; 'filed' completes the claim without a second upload", async () => {
      const r = rig({ dropAfterLanding: true });
      const c = await seed("f2f2f2f2-f2f2-f2f2-f2f2-f2f2f2f2f2f2");
      await expect(runThenKill(r.deps(), c.job)).rejects.toThrow(KILLED);
      expect(r.uploads).toEqual([c.externalPatientControlNumber]);
      expect(r.anomalies).toHaveLength(1);
      await expectSurfacedNotResent(r, c, 1);

      const settled = await operator(r.store).resolveStale(
        { organizationId: ORG, userId: CONTRACT_OPERATOR_ID },
        { ...resolveInput(c.ccn), outcome: "sent", clearinghouseSubmissionId: "portal-file-77" },
      );
      expect(settled).toMatchObject({
        status: "sent",
        clearinghouseSubmissionId: "portal-file-77",
      });

      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(await claimState(c.claimId)).toBe("SUBMITTED");
      expect(r.uploads).toEqual([c.externalPatientControlNumber]);
      const rows = await admin.query(
        "SELECT outcome::text AS outcome, generated_file_uri FROM claim_submission WHERE claim_id = $1 AND outcome = 'submitted'",
        [c.claimId],
      );
      expect(rows.rows).toEqual([
        { outcome: "submitted", generated_file_uri: "clearinghouse:direct_mac:portal-file-77" },
      ]);
    });

    const submissionRows = async (claimId: string) =>
      (
        await admin.query(
          `SELECT id, attempt_index, claim_control_number, outcome::text AS outcome
             FROM claim_submission WHERE claim_id = $1 ORDER BY attempt_index`,
          [claimId],
        )
      ).rows;

    const failedEventCount = async (claimId: string): Promise<number> =>
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM outbox_event WHERE event_type = 'm23.claim.submission_failed' AND payload->>'claimId' = $1",
          [claimId],
        )
      ).rows[0].n;

    it("filed retry reconciles the original attempt: 999/277CA bind to it and redelivery appends nothing (#754)", async () => {
      const r = rig({ dropAfterLanding: true });
      const c = await seed("f4f4f4f4-f4f4-f4f4-f4f4-f4f4f4f4f4f4");
      await expect(runThenKill(r.deps(), c.job)).rejects.toThrow(KILLED);
      // The redelivered job surfaces the in-doubt attempt on the submission row.
      await runInOrg((tx) => runClaimSubmit(tx, r.deps(), c.job));
      await operator(r.store).resolveStale(
        { organizationId: ORG, userId: CONTRACT_OPERATOR_ID },
        { ...resolveInput(c.ccn), outcome: "sent", clearinghouseSubmissionId: "portal-file-88" },
      );
      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(await claimState(c.claimId)).toBe("SUBMITTED");
      const afterRetry = await submissionRows(c.claimId);
      expect(afterRetry).toMatchObject([
        { id: c.submissionId, attempt_index: 0, claim_control_number: c.ccn, outcome: "submitted" },
      ]);
      const reconciledRowId = afterRetry[0].id as string;

      // A redelivery of the retry job before any ack arrives is a no-op: no duplicate row, no second upload.
      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(await submissionRows(c.claimId)).toEqual(afterRetry);

      // The MAC answers under the original control number and bind to the original attempt.
      const at = "2026-02-02T10:00:00Z";
      r.acks.push(
        {
          eventId: "ev-ch-754",
          stage: "clearinghouse",
          disposition: "accepted",
          controlNumber: c.externalPatientControlNumber,
          reasonCodes: [],
          occurredAt: at,
        },
        {
          eventId: "ev-pay-754",
          stage: "payer",
          disposition: "accepted",
          controlNumber: c.externalPatientControlNumber,
          reasonCodes: [],
          occurredAt: at,
          payerClaimNumber: "ICN-754",
        },
      );
      const deps = r.deps();
      await runAckPull999(deps);
      await runAckPull277ca(deps);
      expect(await claimState(c.claimId)).toBe("ACK_ACCEPTED");
      const acked = await admin.query(
        "SELECT submission_id, kind::text AS kind FROM claim_acknowledgment WHERE claim_id = $1",
        [c.claimId],
      );
      expect(acked.rows).toHaveLength(2);
      for (const row of acked.rows) expect(row.submission_id).toBe(reconciledRowId);

      const failedBefore = await failedEventCount(c.claimId);
      // A late redelivery of the retry (the claim has moved on) still appends nothing, never re-uploads, and does
      // not announce a failure for a claim that was filed.
      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(await failedEventCount(c.claimId)).toBe(failedBefore);
      expect(await submissionRows(c.claimId)).toEqual(afterRetry);
      expect(await claimState(c.claimId)).toBe("ACK_ACCEPTED");
      expect(r.uploads).toEqual([c.externalPatientControlNumber]);
    });

    it("retry without the attempt store stays blocked even after the operator settled the attempt (fail closed, #754)", async () => {
      const r = rig({ dropAfterLanding: true });
      const c = await seed("f5f5f5f5-f5f5-f5f5-f5f5-f5f5f5f5f5f5");
      await expect(runThenKill(r.deps(), c.job)).rejects.toThrow(KILLED);
      await runInOrg((tx) => runClaimSubmit(tx, r.deps(), c.job));
      await operator(r.store).resolveStale(
        { organizationId: ORG, userId: CONTRACT_OPERATOR_ID },
        { ...resolveInput(c.ccn), outcome: "sent", clearinghouseSubmissionId: "portal-file-99" },
      );
      const base = r.deps();
      const blind: M23WorkerDeps = {
        ...base,
        transport: {
          ...(base.transport as NonNullable<M23WorkerDeps["transport"]>),
          attempts: undefined,
        },
      };
      await runInOrg((tx) => runClaimSubmitRetry(tx, blind, c.retry));
      expect(await claimState(c.claimId)).toBe("READY");
      expect(r.uploads).toEqual([c.externalPatientControlNumber]);
      // With the store bound the same settlement lets the retry through (the block was the missing store, not the data).
      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(await claimState(c.claimId)).toBe("SUBMITTED");
    });

    it("a released attempt under an in-doubt submission is a deliberate dead end: retry refuses, sends nothing (#754)", async () => {
      const r = rig({ dropAfterLanding: true });
      const c = await seed("f6f6f6f6-f6f6-f6f6-f6f6-f6f6f6f6f6f6");
      await expect(runThenKill(r.deps(), c.job)).rejects.toThrow(KILLED);
      await runInOrg((tx) => runClaimSubmit(tx, r.deps(), c.job));
      expect(await submissionRow(c.submissionId)).toMatchObject({
        outcome: "queued",
        dispatch_state: "in_doubt",
      });
      // Force the contradictory state: the vendor "definitively did not take it" yet the submission still says in doubt.
      const released = await admin.query(
        "UPDATE clearinghouse_submission_attempt SET status = 'released' WHERE idempotency_key = $1",
        [`m23.claim.${c.ccn}`],
      );
      expect(released.rowCount).toBe(1);
      await runInOrg((tx) => runClaimSubmitRetry(tx, r.deps(), c.retry));
      expect(await claimState(c.claimId)).toBe("READY");
      expect(r.uploads).toEqual([c.externalPatientControlNumber]);
      expect(await submissionRows(c.claimId)).toHaveLength(1);
    });

    it("a completed send is durable before worker return; redelivery does not render or upload again", async () => {
      const r = rig();
      const c = await seed("f3f3f3f3-f3f3-f3f3-f3f3-f3f3f3f3f3f3");
      await expect(runThenKill(r.deps(), c.job)).rejects.toThrow(KILLED);
      expect(r.uploads).toEqual([c.externalPatientControlNumber]);
      expect(await attemptStatus(c.ccn)).toEqual(["sent"]);
      expect(await claimState(c.claimId)).toBe("SUBMITTED");
      expect((await submissionRow(c.submissionId)).outcome).toBe("submitted");

      await runInOrg((tx) => runClaimSubmit(tx, r.deps(), c.job));
      expect(await claimState(c.claimId)).toBe("SUBMITTED");
      expect((await submissionRow(c.submissionId)).outcome).toBe("submitted");
      expect(r.uploads).toEqual([c.externalPatientControlNumber]);
    });

    describe("ISA13 (the interchange number) is remembered per submission", () => {
      /** Renders by asking the worker for the interchange number, as the real renderer does, and records it. */
      function numbering(r: ReturnType<typeof rig>) {
        const numbers: number[] = [];
        const deps: M23WorkerDeps = {
          ...r.deps(),
          renderClaim: async (args) => {
            numbers.push((await args.interchangeFor(CTX)).interchangeNumber);
            return { x12: X12_CLAIM, sourceFingerprint: REVIEWED_SOURCE_FINGERPRINT };
          },
        };
        return { numbers, deps };
      }
      const memo = async (ccn: string) =>
        (
          await admin.query(
            "SELECT interchange_number::int AS n, usage FROM clearinghouse_interchange_number WHERE idempotency_key = $1",
            [`m23.claim.${ccn}`],
          )
        ).rows;

      it("a completed job redelivery does not render again; another claim gets a distinct ISA13", async () => {
        const r = rig();
        const { numbers, deps } = numbering(r);
        const c = await seed("a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4");
        await expect(runThenKill(deps, c.job)).rejects.toThrow(KILLED);
        // The worker committed its send reservation and final outcome before returning.
        const [first] = await memo(c.ccn);
        expect(first?.n).toBe(numbers[0]);

        await runInOrg((tx) => runClaimSubmit(tx, deps, c.job));
        expect(numbers).toHaveLength(1);
        expect(await memo(c.ccn)).toHaveLength(1);

        const other = await seed("b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5");
        const second = numbering(r);
        await runInOrg((tx) => runClaimSubmit(tx, second.deps, other.job));
        expect(second.numbers[0]).not.toBe(numbers[0]);
      });

      it("a completed redelivery does not rerender the ISA09/ISA10 clock or transmit again (#836)", async () => {
        const r = rig();
        const renders: { x12: string; at: number }[] = [];
        // Stamps the interchange from the clock the worker hands it, as the real writer does with `createdAt`.
        const stamped = (wallClock: () => Date): M23WorkerDeps => ({
          ...r.deps(),
          renderClaim: async (args) => {
            const { interchangeNumber, renderedAt } = await args.interchangeFor(CTX);
            const wall = wallClock(); // a render that read the wall clock would differ between the two runs
            expect(wall.getTime()).not.toBe(renderedAt.getTime());
            const stamp = renderedAt.toISOString();
            const x12 = `${X12_CLAIM}|ISA13=${interchangeNumber}|ISA09/10=${stamp}`;
            renders.push({ x12, at: renderedAt.getTime() });
            return { x12, sourceFingerprint: REVIEWED_SOURCE_FINGERPRINT };
          },
        });
        const c = await seed("d7d7d7d7-d7d7-d7d7-d7d7-d7d7d7d7d7d7");
        await expect(
          runThenKill(
            stamped(() => new Date("2031-01-01T00:00:00Z")),
            c.job,
          ),
        ).rejects.toThrow(KILLED);
        await runInOrg((tx) =>
          runClaimSubmit(
            tx,
            stamped(() => new Date("2032-06-01T12:34:00Z")),
            c.job,
          ),
        );

        expect(renders).toHaveLength(1);
        expect((await submissionRow(c.submissionId)).outcome).toBe("submitted");
        expect(r.uploads).toEqual([c.externalPatientControlNumber]); // replayed, not re-filed or conflicted
        const [row] = (
          await admin.query(
            "SELECT rendered_at FROM clearinghouse_interchange_number WHERE idempotency_key = $1",
            [`m23.claim.${c.ccn}`],
          )
        ).rows;
        expect(new Date(row.rendered_at).getTime()).toBe(renders[0]?.at);
      });

      it("without a bound attempt store the attempt fails as failed_worker and sends nothing", async () => {
        const r = rig();
        const c = await seed("c6c6c6c6-c6c6-c6c6-c6c6-c6c6c6c6c6c6");
        const full = r.deps();
        const deps: M23WorkerDeps = {
          ...full,
          transport: full.transport && {
            binding: full.transport.binding,
            contexts: full.transport.contexts,
          },
          renderClaim: async (args) => {
            await args.interchangeFor(CTX);
            return { x12: X12_CLAIM, sourceFingerprint: REVIEWED_SOURCE_FINGERPRINT };
          },
        };
        await runInOrg((tx) => runClaimSubmit(tx, deps, c.job));
        const sub = await submissionRow(c.submissionId);
        expect(sub.outcome).toBe("failed_worker");
        expect(sub.outcome_reason).toBe("CLAIM_PREPARATION_FAILED");
        expect(r.uploads).toEqual([]);
      });
    });
  });
});
