/** Opt-in local qualification against the isolated bilch2r1 database. Vendor HTTP is intercepted. */
import { createHash, randomUUID } from "node:crypto";
import { createDbClient } from "@chartwarden/db";
import { bodyEnvelopeScheme, ringEnvelopeVersion } from "@chartwarden/messaging";
import { withOrgContext } from "@chartwarden/tenancy";
import { Queue, QueueEvents } from "bullmq";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFoundationSiteReader } from "../src/bootstrap/foundation-site-reader";
import { createPlatformKekAdapter, loadPlatformKekRing } from "../src/bootstrap/tenant-kek";
import { createTaxIdCipher } from "../src/modules/02-identity/tax-id-cipher";
import { buildPatientAddressReader } from "../src/modules/05-patient/address-reader";
import { buildMbiUnlockReader } from "../src/modules/05-patient/mbi-unlock-reader";
import { createDrizzlePatientReaderStore } from "../src/modules/05-patient/seams/drizzle-stores";
import { createPatientReader } from "../src/modules/05-patient/seams/patient-reader";
import { claimAssemblyRangeContextForOrg } from "../src/modules/06-admission/seams/drizzle-store";
import { createDrizzleAttemptStore } from "../src/modules/23-billing-medicare/clearinghouse-attempt-store";
import { buildApplicationM23WorkerDeps } from "../src/modules/23-billing-medicare/jobs/application-worker-runtime";
import {
  registerM23ClaimSubmissionWorkers,
  runSyntheticClaimSubmit,
} from "../src/modules/23-billing-medicare/jobs/m23-jobs";
import { M23_QUEUES, m23JobId } from "../src/modules/23-billing-medicare/jobs/queues";
import { reconcileSyntheticStediClaimSubmit } from "../src/modules/23-billing-medicare/jobs/stedi-test-claim-worker";
import type { M23WriteActor } from "../src/modules/23-billing-medicare/routes/actor";
import { buildM23BootAssemblySeams } from "../src/modules/23-billing-medicare/services/boot-assembly";
import {
  buildClaim837iPartiesPortFactory,
  buildClaim837iProviderReader,
  buildDrizzleEdiProfileReader,
} from "../src/modules/23-billing-medicare/services/claim-837i-parties";
import type { Claim837iSubmitDeps } from "../src/modules/23-billing-medicare/services/claim-837i-submit";
import { createStediTestSubmissionArtifactStore } from "../src/modules/23-billing-medicare/services/stedi-test-submission-artifact";
import { createStediTestSubmissionResponseStore } from "../src/modules/23-billing-medicare/services/stedi-test-submission-response";
import {
  STEDI_TEST_RAW_ENDPOINT,
  authorizeSyntheticClaimSimulation,
  syntheticStediTestRuntimeAllowed,
} from "../src/modules/23-billing-medicare/services/synthetic-claim-transport";
import { buildKeyProvider } from "../src/modules/34-saas-tenant-platform/seam-registration";
import { createMessageBodyCipher } from "../src/modules/36-messaging/messaging-write-core";

const DISPOSABLE = "0216f7eb-adb2-4a4e-b8c4-bfe69b50f69b";
const TARGET = "e79ba1eb-8a40-42f7-810f-d9ecbdebed21";
const AMBIGUOUS = "3ca6a10e-7372-4b98-855a-c9c5023875ad";
const REJECTED = "ca4779eb-c3ec-4d93-939b-efe9515ba6ab";
const enabled = process.env.BILCH2R1_STEDI_LOCAL_LIVE === "1";
const prepareTarget = process.env.BILCH2R1_STEDI_PREPARE_TARGET === "1";
const reconcileCaptured = process.env.BILCH2R1_STEDI_RECONCILE_CAPTURED === "1";
const ambiguousTest = process.env.BILCH2R1_STEDI_AMBIGUOUS_TEST === "1";
const rejectedTest = process.env.BILCH2R1_STEDI_REJECTED_TEST === "1";
const reportTest = process.env.BILCH2R1_STEDI_REPORT_TEST === "1";
const adminUrl = process.env.DATABASE_ADMIN_URL;
const appUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;

const ack = (control: string, category = "A1") =>
  [
    "ISA*00*          *00*          *ZZ*STEDITEST      *ZZ*SUBMITTER      *261209*1000*^*00501*000000101*0*T*:~",
    "GS*HN*STEDITEST*SUBMITTER*20261209*1000*1*X*005010X214~",
    "ST*277*0001*005010X214~",
    "BHT*0085*08*ACK1*20261209*1000*TH~",
    "HL*1**20*1~HL*2*1*21*1~HL*3*2*19*1~HL*4*3*PT*0~",
    `TRN*2*${control}~STC*${category}:20*20261209*WQ*0~`,
    "SE*9*0001~GE*1*1~IEA*1*000000101~",
  ].join("");

describe.skipIf(!enabled || !adminUrl || !appUrl || !redisUrl)(
  "BIL-CH2-R1 isolated Stedi application worker",
  () => {
    let admin: Client;
    let app: ReturnType<typeof createDbClient>;
    let platform: ReturnType<typeof createDbClient>;
    let queue: Queue;
    let events: QueueEvents;
    let workers: ReturnType<typeof registerM23ClaimSubmissionWorkers> = [];
    let orgId: string;
    let providerId: string;
    let actor: M23WriteActor;
    let credentialReference: string;
    let renderer: Claim837iSubmitDeps;
    let artifactStore: ReturnType<typeof createStediTestSubmissionArtifactStore>;
    let responseStore: ReturnType<typeof createStediTestSubmissionResponseStore>;
    let connection: { host: string; port: number; db: number; maxRetriesPerRequest: null };

    beforeAll(async () => {
      const dbUrl = new URL(appUrl!);
      const queueUrl = new URL(redisUrl!);
      expect(dbUrl.hostname).toBe("127.0.0.1");
      expect(dbUrl.port).toBe("55441");
      expect(dbUrl.pathname).toBe("/bilch2r1");
      expect(dbUrl.username).toBe("chartwarden_app");
      expect(queueUrl.hostname).toBe("127.0.0.1");
      expect(queueUrl.port).toBe("55442");
      expect(queueUrl.pathname).toBe("/2");
      admin = new Client({ connectionString: adminUrl });
      await admin.connect();
      const result = await admin.query(
        `SELECT c.organization_id,c.provider_entity_id,m.id membership_id,m.user_id
         FROM claim c JOIN membership m ON m.id=c.created_by_membership_id WHERE c.id=$1`,
        [DISPOSABLE],
      );
      expect(result.rows).toHaveLength(1);
      orgId = result.rows[0].organization_id;
      providerId = result.rows[0].provider_entity_id;
      actor = {
        organizationId: orgId,
        userId: result.rows[0].user_id,
        membershipId: result.rows[0].membership_id,
        roles: ["org_admin"],
        actorKind: "user",
        stepUpRecent: true,
      };
      app = createDbClient({ connectionString: appUrl! });
      platform = createDbClient({ connectionString: adminUrl! });
      const role = await app.pool.query(
        "SELECT current_user,rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      expect(role.rows[0]).toMatchObject({ current_user: "chartwarden_app", rolbypassrls: false });
      const ring = loadPlatformKekRing(process.env);
      expect(ring).not.toBeNull();
      const keys = buildKeyProvider({
        kekUnwrap: createPlatformKekAdapter(ring!),
        runInKeyRingContext: (organizationId, fn) =>
          withOrgContext(platform.db, { organizationId, userId: "" }, fn),
      });
      const taxCipher = createTaxIdCipher({
        dekForOrg: (id) => keys.dekForOrg(id),
        dekForOrgVersion: (id, version) => keys.dekForOrgVersion(id, version),
      });
      const billingFacts = await withOrgContext(
        app.db,
        { organizationId: orgId, userId: actor.userId },
        (tx) => buildFoundationSiteReader().providerEntityBillingFacts(tx, orgId, providerId),
      );
      expect(billingFacts).not.toBeNull();
      expect(billingFacts!.taxIdSealed).toMatch(/^v2\./);
      const cipher = createMessageBodyCipher({ sealScheme: "ring", keys });
      const protectedCipher = {
        async sealRing(organizationId: string, plaintext: string, aadContext: string) {
          const sealed = await cipher.sealRing(organizationId, plaintext, aadContext);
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
            throw new Error("Stedi evidence key version mismatch");
          return cipher.open(organizationId, ciphertext, aadContext);
        },
      };
      artifactStore = createStediTestSubmissionArtifactStore(app.db, protectedCipher);
      credentialReference = "fixture:chartwarden-billing-test";
      responseStore = createStediTestSubmissionResponseStore({
        db: app.db,
        cipher: protectedCipher,
        artifacts: artifactStore,
        credentialReference,
      });
      const admission = buildM23BootAssemblySeams(app.db, {
        m6ClaimRange: {
          forRange: (organizationId, patientId, range) =>
            claimAssemblyRangeContextForOrg(app.db, organizationId, patientId, range),
        },
      }).admission;
      const parties = buildClaim837iPartiesPortFactory({
        routeKey: "stedi",
        profile: buildDrizzleEdiProfileReader(),
        provider: buildClaim837iProviderReader({
          sealedFacts: (tx, organizationId, providerEntityId) =>
            buildFoundationSiteReader().providerEntityBillingFacts(
              tx,
              organizationId,
              providerEntityId,
            ),
          decryptTaxId: (input) => taxCipher.decrypt(input),
        }),
        payerName: async (_tx, payerId) => (payerId === "STEDI" ? "STEDI TEST PAYER" : null),
      });
      renderer = {
        admission,
        mbiUnlock: () => buildMbiUnlockReader(app.db),
        patients: createPatientReader(createDrizzlePatientReaderStore(app.db)),
        addresses: buildPatientAddressReader(app.db),
        parties: (tx) => parties(tx),
        accountReference: "engrace-hospice-test",
      };
      connection = { host: "127.0.0.1", port: 55442, db: 2, maxRetriesPerRequest: null };
      queue = new Queue(M23_QUEUES.claimSubmit, { connection });
      events = new QueueEvents(M23_QUEUES.claimSubmit, { connection });
      await events.waitUntilReady();
    }, 30_000);

    afterAll(async () => {
      await Promise.all(workers.map((worker) => worker.close()));
      await events?.close();
      await queue?.close();
      await app?.close();
      await platform?.close();
      await admin?.end();
    });

    it.skipIf(prepareTarget || reconcileCaptured || ambiguousTest || rejectedTest || reportTest)(
      "reserves controlled evidence, applies one intercepted 277CA, and keeps the intended claim untouched",
      async () => {
        const fingerprint = createHash("sha256")
          .update("bilch2r1:fixture:SYNTEST:STEDI")
          .digest("hex");
        const fixture = {
          DATABASE_URL: appUrl,
          REDIS_URL: redisUrl,
          NODE_ENV: "development",
          PROCESS_ROLE: "api",
          SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
          SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
          SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
          SYNTHETIC_BILCH2R1_CLAIM_ID: DISPOSABLE,
          SYNTHETIC_BILCH2R1_PROVIDER_ID: providerId,
          SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: fingerprint,
          STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
          STEDI_TEST_CREDENTIAL_REF: credentialReference,
          STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:local-format-only",
          STEDI_TEST_SUBMITTER_ID: "SYNTEST",
          STEDI_TEST_PAYER_ID: "STEDI",
          STEDI_TEST_KEY_IS_TEST: "yes",
        };
        expect(syntheticStediTestRuntimeAllowed(fixture, "api")).toBe(true);
        const jobs = {
          enqueue: async (name: string, key: string, payload: Record<string, unknown>) => {
            const jobId = m23JobId(name, key);
            await queue.add(name, payload, {
              jobId,
              attempts: 1,
              removeOnComplete: false,
              removeOnFail: false,
            });
            return { jobId };
          },
        };
        await expect(
          authorizeSyntheticClaimSimulation({
            db: app.db,
            jobs,
            actor,
            claimId: DISPOSABLE,
            env: { ...fixture, STEDI_API_KEY: "forbidden" },
            institutionalRenderer: renderer,
            stediArtifactStore: artifactStore,
            transportMode: "stedi_test",
          }),
        ).rejects.toThrow("unavailable");
        const before = await admin.query(
          "SELECT count(*)::int AS count FROM claim_submission WHERE claim_id=$1",
          [TARGET],
        );
        expect(before.rows[0].count).toBe(0);
        const authorized = await authorizeSyntheticClaimSimulation({
          db: app.db,
          jobs,
          actor,
          claimId: DISPOSABLE,
          env: fixture,
          institutionalRenderer: renderer,
          stediArtifactStore: artifactStore,
          transportMode: "stedi_test",
        });
        const reserved = await admin.query(
          `SELECT a.claim_version,a.account_reference,a.credential_reference,a.artifact_sha256,
                e.artifact_sha256 AS stored_sha,e.plaintext_byte_length
         FROM synthetic_claim_transport_authorization a JOIN stedi_test_submission_artifact e ON e.authorization_id=a.id
         WHERE a.id=$1`,
          [authorized.authorizationId],
        );
        expect(reserved.rows[0]).toMatchObject({
          claim_version: 1,
          account_reference: "engrace-hospice-test",
          credential_reference: credentialReference,
          artifact_sha256: authorized.artifactSha256,
          stored_sha: authorized.artifactSha256,
        });
        const calls: Array<{ url: string; x12: string }> = [];
        const workerEnv = {
          ...fixture,
          PROCESS_ROLE: "worker",
          STEDI_TEST_API_KEY: "controlled-synthetic-test-key",
        };
        const deps = buildApplicationM23WorkerDeps({
          env: workerEnv,
          attempts: createDrizzleAttemptStore(app.db),
          connection,
          db: app.db,
          syntheticStediArtifactStore: artifactStore,
          syntheticStediResponseStore: responseStore,
          interceptedFetch: (async (input, init) => {
            const body = JSON.parse(String(init?.body)) as { x12?: string };
            if (!body.x12) throw new Error("missing X12");
            calls.push({ url: String(input), x12: body.x12 });
            const control = /CLM\*([^*]+)/.exec(body.x12)?.[1];
            return Response.json({
              status: "SUCCESS",
              claimReference: { correlationId: `local-${authorized.submissionId}` },
              x12: ack(control ?? "missing"),
            });
          }) as typeof fetch,
        });
        const queued = await queue.getJob(authorized.jobId);
        expect(queued).not.toBeNull();
        await expect(
          runSyntheticClaimSubmit(
            deps,
            { ...queued!.data, organizationId: randomUUID() },
            workerEnv,
          ),
        ).rejects.toThrow("unavailable");
        expect(calls).toHaveLength(0);
        workers = registerM23ClaimSubmissionWorkers(deps, workerEnv);
        await queued!.waitUntilFinished(events, 20_000);
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe(STEDI_TEST_RAW_ENDPOINT);
        expect(createHash("sha256").update(calls[0]!.x12).digest("hex")).toBe(
          authorized.artifactSha256,
        );
        expect(calls[0]?.x12).toMatch(/ISA\*[^~]*\*T\*:/);
        expect(calls[0]?.x12).toContain("ST*837*");
        expect(calls[0]?.x12).toContain("*005010X223A2~");
        const saved = await admin.query(
          `SELECT s.outcome,s.outcome_reason,s.dispatch_state,s.worker_correlation_id,
                r.initial_ack_state,r.vendor_submission_id,r.response_sha256,
                k.stage,k.outcome_status
         FROM claim_submission s JOIN stedi_test_submission_response r ON r.submission_id=s.id
         JOIN claim_acknowledgment k ON k.submission_id=s.id WHERE s.id=$1`,
          [authorized.submissionId],
        );
        expect(saved.rows[0]).toMatchObject({
          outcome: "submitted",
          outcome_reason: null,
          dispatch_state: "finished",
          initial_ack_state: "accepted",
          stage: "clearinghouse",
          outcome_status: "accepted",
        });
        const replay = await queue.add(M23_QUEUES.claimSubmit, queued!.data, {
          jobId: m23JobId(M23_QUEUES.claimSubmit, `${DISPOSABLE}:replay:${randomUUID()}`),
          attempts: 1,
        });
        await replay.waitUntilFinished(events, 20_000);
        expect(calls).toHaveLength(1);
        const after = await admin.query(
          "SELECT count(*)::int AS count FROM claim_submission WHERE claim_id=$1",
          [TARGET],
        );
        expect(after.rows[0].count).toBe(0);
        // The target remains separately assembled and has no simulated vendor acknowledgment.
        const target = await admin.query(
          "SELECT version,total_charge_cents FROM claim WHERE id=$1",
          [TARGET],
        );
        expect(target.rows[0]).toMatchObject({ version: 1, total_charge_cents: "21321" });
      },
      45_000,
    );

    it.skipIf(!prepareTarget)(
      "reserves the intended claim and exact 837I without starting a transport worker",
      async () => {
        const fixture = {
          DATABASE_URL: appUrl,
          REDIS_URL: redisUrl,
          NODE_ENV: "development",
          PROCESS_ROLE: "api",
          SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
          SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
          SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
          SYNTHETIC_BILCH2R1_CLAIM_ID: TARGET,
          SYNTHETIC_BILCH2R1_PROVIDER_ID: providerId,
          SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: createHash("sha256")
            .update("bilch2r1:fixture:SYNTEST:STEDI")
            .digest("hex"),
          STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
          STEDI_TEST_CREDENTIAL_REF: credentialReference,
          STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:local-format-only",
          STEDI_TEST_SUBMITTER_ID: "SYNTEST",
          STEDI_TEST_PAYER_ID: "STEDI",
          STEDI_TEST_KEY_IS_TEST: "yes",
        };
        const jobs = {
          enqueue: async (name: string, key: string, payload: Record<string, unknown>) => {
            const jobId = m23JobId(name, key);
            await queue.add(name, payload, {
              jobId,
              attempts: 1,
              removeOnComplete: false,
              removeOnFail: false,
            });
            return { jobId };
          },
        };
        const authorized = await authorizeSyntheticClaimSimulation({
          db: app.db,
          jobs,
          actor,
          claimId: TARGET,
          env: fixture,
          institutionalRenderer: renderer,
          stediArtifactStore: artifactStore,
          transportMode: "stedi_test",
        });
        const artifact = await artifactStore.read({
          organizationId: orgId,
          providerEntityId: providerId,
          claimId: TARGET,
          claimVersion: 1,
          submissionId: authorized.submissionId,
          authorizationId: authorized.authorizationId,
          accountReference: "engrace-hospice-test",
          credentialReference,
          payerId: "STEDI",
          destinationEndpoint: STEDI_TEST_RAW_ENDPOINT,
          artifactSha256: authorized.artifactSha256,
        });
        expect(artifact.x12).toContain("ST*837*");
        expect(artifact.x12).toContain("*005010X223A2~");
        expect(artifact.x12).toContain("*STEDITEST");
        expect(artifact.x12).toMatch(/ISA\*[^~]*\*T\*:/);
        expect(createHash("sha256").update(artifact.x12).digest("hex")).toBe(
          authorized.artifactSha256,
        );
        const [job, responseCount] = await Promise.all([
          queue.getJob(authorized.jobId),
          admin.query(
            "SELECT count(*)::int AS count FROM stedi_test_submission_response WHERE submission_id=$1",
            [authorized.submissionId],
          ),
        ]);
        expect(job).not.toBeNull();
        expect(await job!.getState()).toBe("waiting");
        expect(responseCount.rows[0].count).toBe(0);
        console.log(
          JSON.stringify({
            localOnly: true,
            claimId: TARGET,
            claimVersion: 1,
            submissionId: authorized.submissionId,
            authorizationId: authorized.authorizationId,
            jobId: authorized.jobId,
            artifactSha256: authorized.artifactSha256,
            endpoint: STEDI_TEST_RAW_ENDPOINT,
          }),
        );
      },
      30_000,
    );

    it.skipIf(!reconcileCaptured)(
      "reconciles a fenced send from protected response evidence without a second upload",
      async () => {
        const priorClaimId = "48ff6760-49c7-4092-8c28-00dc79affa1f";
        const prior = await admin.query(
          `SELECT a.id authorization_id,a.route_fingerprint,s.id submission_id,
                  s.claim_control_number,s.external_patient_control_number,s.attempt_index
           FROM synthetic_claim_transport_authorization a JOIN claim_submission s ON s.id=a.submission_id
           WHERE a.claim_id=$1`,
          [priorClaimId],
        );
        expect(prior.rows).toHaveLength(1);
        const p = prior.rows[0];
        const workerEnv = {
          DATABASE_URL: appUrl,
          REDIS_URL: redisUrl,
          NODE_ENV: "development",
          PROCESS_ROLE: "worker",
          SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
          SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
          SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
          SYNTHETIC_BILCH2R1_CLAIM_ID: priorClaimId,
          SYNTHETIC_BILCH2R1_PROVIDER_ID: providerId,
          SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: p.route_fingerprint,
          STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
          STEDI_TEST_CREDENTIAL_REF: credentialReference,
          STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:local-format-only",
          STEDI_TEST_SUBMITTER_ID: "SYNTEST",
          STEDI_TEST_PAYER_ID: "STEDI",
          STEDI_TEST_KEY_IS_TEST: "yes",
          STEDI_TEST_API_KEY: "controlled-synthetic-test-key",
        };
        const deps = buildApplicationM23WorkerDeps({
          env: workerEnv,
          attempts: createDrizzleAttemptStore(app.db),
          connection,
          db: app.db,
          syntheticStediArtifactStore: artifactStore,
          syntheticStediResponseStore: responseStore,
          interceptedFetch: (async () => {
            throw new Error("reconciliation attempted a second upload");
          }) as typeof fetch,
        });
        await runSyntheticClaimSubmit(
          deps,
          {
            organizationId: orgId,
            claimId: priorClaimId,
            submissionId: p.submission_id,
            claimControlNumber: p.claim_control_number,
            externalPatientControlNumber: p.external_patient_control_number,
            attemptIndex: p.attempt_index,
            expectedRouteFingerprint: p.route_fingerprint,
            syntheticAuthorizationId: p.authorization_id,
          },
          workerEnv,
        );
        const saved = await admin.query(
          `SELECT s.outcome,s.dispatch_state,s.worker_correlation_id,k.stage,k.outcome_status
           FROM claim_submission s JOIN claim_acknowledgment k ON k.submission_id=s.id
           WHERE s.id=$1`,
          [p.submission_id],
        );
        expect(saved.rows[0]).toMatchObject({
          outcome: "submitted",
          dispatch_state: "finished",
          stage: "clearinghouse",
          outcome_status: "accepted",
        });
      },
      30_000,
    );

    it.skipIf(!ambiguousTest)(
      "holds an ambiguous upload, then discovers its exact original transaction without resending",
      async () => {
        const fingerprint = createHash("sha256")
          .update("bilch2r1:fixture:SYNTEST:STEDI")
          .digest("hex");
        const fixture = {
          DATABASE_URL: appUrl,
          REDIS_URL: redisUrl,
          NODE_ENV: "development",
          PROCESS_ROLE: "api",
          SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
          SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
          SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
          SYNTHETIC_BILCH2R1_CLAIM_ID: AMBIGUOUS,
          SYNTHETIC_BILCH2R1_PROVIDER_ID: providerId,
          SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: fingerprint,
          STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
          STEDI_TEST_CREDENTIAL_REF: credentialReference,
          STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:local-format-only",
          STEDI_TEST_SUBMITTER_ID: "SYNTEST",
          STEDI_TEST_PAYER_ID: "STEDI",
          STEDI_TEST_KEY_IS_TEST: "yes",
        };
        const jobs = {
          enqueue: async (name: string, key: string, payload: Record<string, unknown>) => {
            const jobId = m23JobId(name, key);
            await queue.add(name, payload, {
              jobId,
              attempts: 1,
              removeOnComplete: false,
              removeOnFail: false,
            });
            return { jobId };
          },
        };
        const authorized = await authorizeSyntheticClaimSimulation({
          db: app.db,
          jobs,
          actor,
          claimId: AMBIGUOUS,
          env: fixture,
          institutionalRenderer: renderer,
          stediArtifactStore: artifactStore,
          transportMode: "stedi_test",
        });
        const wire = { posts: 0, x12: "" };
        const workerEnv = {
          ...fixture,
          PROCESS_ROLE: "worker",
          STEDI_TEST_API_KEY: "controlled-synthetic-test-key",
        };
        const attempts = createDrizzleAttemptStore(app.db);
        const heldDeps = buildApplicationM23WorkerDeps({
          env: workerEnv,
          attempts,
          connection,
          db: app.db,
          syntheticStediArtifactStore: artifactStore,
          syntheticStediResponseStore: responseStore,
          interceptedFetch: (async (_input, init) => {
            wire.posts += 1;
            wire.x12 = (JSON.parse(String(init?.body)) as { x12: string }).x12;
            throw new Error("local simulated connection loss after upload");
          }) as typeof fetch,
        });
        const queued = await queue.getJob(authorized.jobId);
        expect(queued).not.toBeNull();
        workers = registerM23ClaimSubmissionWorkers(heldDeps, workerEnv);
        await queued!.waitUntilFinished(events, 20_000);
        expect(wire.posts).toBe(1);
        expect(createHash("sha256").update(wire.x12).digest("hex")).toBe(authorized.artifactSha256);
        const held = await admin.query(
          "SELECT outcome,dispatch_state FROM claim_submission WHERE id=$1",
          [authorized.submissionId],
        );
        expect(held.rows[0]).toMatchObject({ outcome: "queued", dispatch_state: "in_doubt" });
        const replay = await queue.add(M23_QUEUES.claimSubmit, queued!.data, {
          jobId: m23JobId(M23_QUEUES.claimSubmit, `${AMBIGUOUS}:replay:${randomUUID()}`),
          attempts: 1,
        });
        await replay.waitUntilFinished(events, 20_000);
        expect(wire.posts).toBe(1);
        const transactionId = "11111111-1111-4111-8111-111111111111";
        const fileExecutionId = "22222222-2222-4222-8222-222222222222";
        const discoveredDeps = buildApplicationM23WorkerDeps({
          env: workerEnv,
          attempts,
          connection,
          db: app.db,
          syntheticStediArtifactStore: artifactStore,
          syntheticStediResponseStore: responseStore,
          interceptedFetch: (async (input) => {
            const url = String(input);
            if (url.includes("/transactions?"))
              return Response.json({
                items: [
                  {
                    direction: "OUTBOUND",
                    mode: "test",
                    transactionId,
                    fileExecutionId,
                    x12: { metadata: { transaction: { transactionSetIdentifier: "837" } } },
                  },
                ],
              });
            if (url.includes(`/executions/${fileExecutionId}/input`)) return new Response(wire.x12);
            throw new Error("reconciliation attempted an upload");
          }) as typeof fetch,
        });
        await reconcileSyntheticStediClaimSubmit(discoveredDeps, queued!.data, workerEnv);
        const received = await admin.query(
          "SELECT outcome,dispatch_state,worker_correlation_id FROM claim_submission WHERE id=$1",
          [authorized.submissionId],
        );
        expect(received.rows[0]).toMatchObject({
          outcome: "submitted",
          dispatch_state: "finished",
          worker_correlation_id: transactionId,
        });
        const ack = await admin.query(
          "SELECT count(*)::int AS count FROM claim_acknowledgment WHERE submission_id=$1",
          [authorized.submissionId],
        );
        expect(ack.rows[0].count).toBe(0);
        expect(wire.posts).toBe(1);
      },
      45_000,
    );

    it.skipIf(!rejectedTest)(
      "persists a claim-correlated Stedi edit rejection as protected clearinghouse evidence",
      async () => {
        const fingerprint = createHash("sha256")
          .update("bilch2r1:fixture:SYNTEST:STEDI")
          .digest("hex");
        const fixture = {
          DATABASE_URL: appUrl,
          REDIS_URL: redisUrl,
          NODE_ENV: "development",
          PROCESS_ROLE: "api",
          SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
          SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
          SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
          SYNTHETIC_BILCH2R1_CLAIM_ID: REJECTED,
          SYNTHETIC_BILCH2R1_PROVIDER_ID: providerId,
          SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: fingerprint,
          STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
          STEDI_TEST_CREDENTIAL_REF: credentialReference,
          STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:local-format-only",
          STEDI_TEST_SUBMITTER_ID: "SYNTEST",
          STEDI_TEST_PAYER_ID: "STEDI",
          STEDI_TEST_KEY_IS_TEST: "yes",
        };
        const jobs = {
          enqueue: async (name: string, key: string, payload: Record<string, unknown>) => {
            const jobId = m23JobId(name, key);
            await queue.add(name, payload, {
              jobId,
              attempts: 1,
              removeOnComplete: false,
              removeOnFail: false,
            });
            return { jobId };
          },
        };
        const authorized = await authorizeSyntheticClaimSimulation({
          db: app.db,
          jobs,
          actor,
          claimId: REJECTED,
          env: fixture,
          institutionalRenderer: renderer,
          stediArtifactStore: artifactStore,
          transportMode: "stedi_test",
        });
        let posts = 0;
        const workerEnv = {
          ...fixture,
          PROCESS_ROLE: "worker",
          STEDI_TEST_API_KEY: "controlled-synthetic-test-key",
        };
        const deps = buildApplicationM23WorkerDeps({
          env: workerEnv,
          attempts: createDrizzleAttemptStore(app.db),
          connection,
          db: app.db,
          syntheticStediArtifactStore: artifactStore,
          syntheticStediResponseStore: responseStore,
          interceptedFetch: (async (_input, init) => {
            posts += 1;
            const x12 = (JSON.parse(String(init?.body)) as { x12: string }).x12;
            const control = /CLM\*([^*]+)/.exec(x12)?.[1];
            return Response.json({
              status: "SUCCESS",
              claimReference: { correlationId: `local-rejected-${authorized.submissionId}` },
              x12: ack(control ?? "missing", "A7"),
            });
          }) as typeof fetch,
        });
        const queued = await queue.getJob(authorized.jobId);
        expect(queued).not.toBeNull();
        workers = registerM23ClaimSubmissionWorkers(deps, workerEnv);
        await queued!.waitUntilFinished(events, 20_000);
        expect(posts).toBe(1);
        const saved = await admin.query(
          `SELECT s.outcome,s.outcome_reason,s.dispatch_state,r.initial_ack_state,
                  k.stage,k.outcome_status
           FROM claim_submission s JOIN stedi_test_submission_response r ON r.submission_id=s.id
           JOIN claim_acknowledgment k ON k.submission_id=s.id WHERE s.id=$1`,
          [authorized.submissionId],
        );
        expect(saved.rows[0]).toMatchObject({
          outcome: "failed_portal",
          outcome_reason: "STEDI_TEST_EDIT_REJECTED",
          dispatch_state: "finished",
          initial_ack_state: "rejected",
          stage: "clearinghouse",
          outcome_status: "rejected",
        });
      },
      45_000,
    );

    it.skipIf(!reportTest)(
      "retrieves and persists a claim-correlated later Test 277CA without an upload",
      async () => {
        const priorClaimId = AMBIGUOUS;
        const prior = await admin.query(
          `SELECT a.id authorization_id,a.route_fingerprint,s.id submission_id,
                  s.claim_control_number,s.external_patient_control_number,s.attempt_index,
                  s.dispatch_started_at,s.worker_correlation_id
           FROM synthetic_claim_transport_authorization a JOIN claim_submission s ON s.id=a.submission_id
           WHERE a.claim_id=$1`,
          [priorClaimId],
        );
        expect(prior.rows).toHaveLength(1);
        const p = prior.rows[0];
        expect(p.worker_correlation_id).toBeTruthy();
        const fixture = {
          DATABASE_URL: appUrl,
          REDIS_URL: redisUrl,
          NODE_ENV: "development",
          PROCESS_ROLE: "worker",
          SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
          SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
          SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
          SYNTHETIC_BILCH2R1_CLAIM_ID: priorClaimId,
          SYNTHETIC_BILCH2R1_PROVIDER_ID: providerId,
          SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: p.route_fingerprint,
          STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
          STEDI_TEST_CREDENTIAL_REF: credentialReference,
          STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:local-format-only",
          STEDI_TEST_SUBMITTER_ID: "SYNTEST",
          STEDI_TEST_PAYER_ID: "STEDI",
          STEDI_TEST_KEY_IS_TEST: "yes",
          STEDI_TEST_API_KEY: "controlled-synthetic-test-key",
        };
        const transactionId = "44444444-4444-4444-8444-444444444444";
        const reportBody = JSON.stringify({
          meta: { transactionId },
          transactions: [
            {
              payers: [
                {
                  payerIdentification: "CANONICAL-TEST-PAYER",
                  claimStatusTransactions: [
                    {
                      claimStatusDetails: [
                        {
                          patientClaimStatusDetails: [
                            {
                              claims: [
                                {
                                  claimStatus: {
                                    patientAccountNumber: p.claim_control_number,
                                    referencedTransactionTraceNumber: p.claim_control_number,
                                    informationClaimStatuses: [
                                      {
                                        informationStatuses: [
                                          {
                                            healthCareClaimStatusCategoryCode: "A3",
                                            statusCode: "16",
                                          },
                                        ],
                                      },
                                    ],
                                  },
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        });
        let uploads = 0;
        let pollCount = 0;
        let reportCount = 0;
        const workerEnv = { ...fixture, PROCESS_ROLE: "worker" };
        const deps = buildApplicationM23WorkerDeps({
          env: workerEnv,
          attempts: createDrizzleAttemptStore(app.db),
          connection,
          db: app.db,
          syntheticStediArtifactStore: artifactStore,
          syntheticStediResponseStore: responseStore,
          interceptedFetch: (async (input, init) => {
            if (init?.method === "POST") uploads += 1;
            const url = String(input);
            if (url.includes("/polling/transactions?")) {
              pollCount += 1;
              return Response.json({
                items: [
                  {
                    direction: "INBOUND",
                    mode: "test",
                    transactionId,
                    x12: { metadata: { transaction: { transactionSetIdentifier: "277" } } },
                  },
                ],
              });
            }
            if (url.endsWith(`/${transactionId}/277`)) {
              reportCount += 1;
              return Response.json(JSON.parse(reportBody));
            }
            throw new Error("unexpected Stedi Test reconciliation request");
          }) as typeof fetch,
        });
        const job = {
          organizationId: orgId,
          claimId: priorClaimId,
          submissionId: p.submission_id,
          claimControlNumber: p.claim_control_number,
          externalPatientControlNumber: p.external_patient_control_number,
          attemptIndex: p.attempt_index,
          expectedRouteFingerprint: p.route_fingerprint,
          syntheticAuthorizationId: p.authorization_id,
        };
        await reconcileSyntheticStediClaimSubmit(deps, job, workerEnv);
        expect({ uploads, pollCount, reportCount }).toEqual({
          uploads: 0,
          pollCount: 1,
          reportCount: 1,
        });
        const saved = await admin.query(
          `SELECT s.outcome,s.dispatch_state,s.worker_correlation_id,r.response_kind,
                  r.vendor_submission_id,r.response_sha256,k.stage,k.outcome_status,k.parsed_payload
           FROM claim_submission s
           JOIN stedi_test_submission_response r ON r.submission_id=s.id AND r.response_kind='report_277ca'
           JOIN claim_acknowledgment k ON k.submission_id=s.id
           WHERE s.id=$1`,
          [p.submission_id],
        );
        expect(saved.rows[0]).toMatchObject({
          outcome: "submitted",
          dispatch_state: "finished",
          worker_correlation_id: p.worker_correlation_id,
          response_kind: "report_277ca",
          vendor_submission_id: transactionId,
          stage: "clearinghouse",
          outcome_status: "rejected",
        });
        expect(saved.rows[0]?.parsed_payload).toMatchObject({
          source: "stedi_test_report",
          syntheticTestMode: true,
          payerIdentifiers: ["CANONICAL-TEST-PAYER"],
          reasonCodes: ["A3", "16"],
        });
        expect(saved.rows[0]?.response_sha256).toBe(
          createHash("sha256").update(reportBody).digest("hex"),
        );
        await reconcileSyntheticStediClaimSubmit(deps, job, workerEnv);
        expect({ uploads, pollCount, reportCount }).toEqual({
          uploads: 0,
          pollCount: 1,
          reportCount: 1,
        });
      },
      45_000,
    );
  },
);
