/** Opt-in, disposable qualification against bilch1t. All HTTP is intercepted in process. */
import { createHash, randomUUID } from "node:crypto";
import { createDbClient } from "@chartwarden/db";
import * as schema from "@chartwarden/db/schema";
import { Queue, QueueEvents } from "bullmq";
import { and, eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFoundationSiteReader } from "../../../bootstrap/foundation-site-reader";
import { createDrizzleAttemptStore } from "../clearinghouse-attempt-store";
import { buildApplicationM23WorkerDeps } from "../jobs/application-worker-runtime";
import { registerM23ClaimSubmissionWorkers, runSyntheticClaimSubmit } from "../jobs/m23-jobs";
import { M23_QUEUES, m23JobId } from "../jobs/queues";
import type { M23WriteActor } from "../routes/actor";
import {
  buildClaim837iPartiesPortFactory,
  buildDrizzleEdiProfileReader,
} from "./claim-837i-parties";
import type { Claim837iSubmitDeps } from "./claim-837i-submit";
import {
  authorizeSyntheticClaimSimulation,
  syntheticClaimMdTestRuntimeAllowed,
} from "./synthetic-claim-transport";

const TARGET = "a2d011dd-1f3e-4780-91a2-009a77f7988e";
const enabled = process.env.BILCH1T_GENUINE_TEST_LIVE === "1";
const adminUrl = process.env.CHARTWARDEN_TEST_ADMIN_DATABASE_URL;
const appUrl = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const redisUrl = process.env.BILCH1T_REDIS_URL;
const originalFetch = globalThis.fetch;

describe.skipIf(!enabled || !adminUrl || !appUrl || !redisUrl)(
  "BIL-CH1T persisted genuine-test transport",
  () => {
    let admin: Client;
    let app: ReturnType<typeof createDbClient>;
    let queue: Queue;
    let events: QueueEvents;
    let workers: ReturnType<typeof registerM23ClaimSubmissionWorkers> = [];
    let claimId: string;
    let orgId: string;
    let providerId: string;
    let actor: M23WriteActor;
    let fixtureDay: string;
    let patientPayerId: string;
    let targetBefore: unknown;
    let targetSubmissionCountBefore: number;
    let connection: {
      host: string;
      port: number;
      db: number;
      username?: string;
      password?: string;
      maxRetriesPerRequest: null;
    };

    beforeAll(async () => {
      const database = new URL(adminUrl!);
      expect(database.pathname).toBe("/bilch1t");
      expect(["127.0.0.1", "localhost"]).toContain(database.hostname);
      expect(database.port).toBe("55440");
      const appDatabase = new URL(appUrl!);
      expect(appDatabase.pathname).toBe("/bilch1t");
      expect(["127.0.0.1", "localhost"]).toContain(appDatabase.hostname);
      expect(appDatabase.port).toBe("55440");
      admin = new Client({ connectionString: adminUrl });
      await admin.connect();
      const current = await admin.query("SELECT current_database() AS name");
      expect(current.rows[0].name).toBe("bilch1t");
      const target = await admin.query(
        `SELECT c.*, m.id AS membership_id, m.user_id
       FROM claim c JOIN membership m ON m.id=c.created_by_membership_id WHERE c.id=$1`,
        [TARGET],
      );
      expect(target.rows).toHaveLength(1);
      const source = target.rows[0];
      targetBefore = {
        state: source.state,
        version: source.version,
        latestSubmissionId: source.latest_submission_id,
      };
      orgId = source.organization_id;
      providerId = source.provider_entity_id;
      patientPayerId = source.patient_payer_id;
      actor = {
        organizationId: orgId,
        userId: source.user_id,
        membershipId: source.membership_id,
        roles: ["org_admin"],
        actorKind: "user",
        stepUpRecent: true,
      };
      const member = await admin.query(
        `SELECT 1 FROM membership_role mr JOIN role r ON r.id=mr.role_id
       WHERE mr.membership_id=$1 AND r.key='org_admin' AND (mr.expires_at IS NULL OR mr.expires_at>now())`,
        [actor.membershipId],
      );
      expect(member.rows).toHaveLength(1);
      const count = await admin.query(
        "SELECT count(*)::int AS n FROM claim_submission WHERE claim_id=$1",
        [TARGET],
      );
      targetSubmissionCountBefore = count.rows[0].n;
      expect(targetSubmissionCountBefore).toBe(0);

      const date = await admin.query(
        `SELECT to_char(greatest(DATE '2026-12-06', max(service_to) + 1), 'YYYY-MM-DD') AS day
       FROM claim WHERE patient_id=$1`,
        [source.patient_id],
      );
      fixtureDay = date.rows[0].day;
      claimId = randomUUID();
      const columnsResult = await admin.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='claim' ORDER BY ordinal_position",
      );
      const columns = columnsResult.rows.map((r) => r.column_name as string);
      const replacements: Record<string, string> = {
        id: "$1",
        service_from: "$4::date",
        service_to: "$4::date",
        claim_control_number: "$3",
        latest_validation_run_id: "NULL",
        latest_submission_id: "NULL",
        version: "1",
        created_at: "now()",
        updated_at: "now()",
      };
      const insertClaim = `INSERT INTO claim (${columns.map((c) => `"${c}"`).join(",")}) SELECT ${columns.map((c) => replacements[c] ?? `source."${c}"`).join(",")} FROM claim source WHERE source.id=$2 RETURNING id`;
      await admin.query("BEGIN");
      try {
        await admin.query(
          "SELECT set_config('app.org_id',$1,true),set_config('app.user_id',$2,true)",
          [orgId, actor.userId],
        );
        await admin.query(insertClaim, [
          claimId,
          TARGET,
          `SYN-GENUINE-${claimId.slice(0, 8)}`,
          fixtureDay,
        ]);
        const lines = await admin.query(
          `INSERT INTO claim_line (id,organization_id,claim_id,line_number,revenue_code,q_code,level_of_care,hcpcs_code,service_date_from,service_date_to,unit_count,unit_rate_cents,line_charge_cents,level_of_care_period_id,backing_encounter_ids,icd_pointer_positions,modifiers,created_at)
         SELECT gen_random_uuid(),organization_id,$1,line_number,revenue_code,q_code,level_of_care,hcpcs_code,$3::date,$3::date,unit_count,unit_rate_cents,line_charge_cents,level_of_care_period_id,backing_encounter_ids,icd_pointer_positions,modifiers,now()
         FROM claim_line WHERE claim_id=$2 RETURNING id`,
          [claimId, TARGET, fixtureDay],
        );
        expect(lines.rows).toHaveLength(1);
        await admin.query(
          `INSERT INTO billing_edi_profile (organization_id,provider_entity_id,route_key,submitter_name,submitter_id,submitter_contact_name,submitter_contact_phone,receiver_name,receiver_id,receiver_application_code,set_by_membership_id)
         VALUES ($1,$2,'claimmd','Sample Practice','34652','Synthetic Billing Office','5035550100','CLAIMMD','CLAIMMD','CLAIMMD',$3)
         ON CONFLICT (organization_id,provider_entity_id,route_key) DO NOTHING`,
          [orgId, providerId, actor.membershipId],
        );
        const profile = await admin.query(
          `SELECT submitter_id,receiver_id,receiver_application_code FROM billing_edi_profile
         WHERE organization_id=$1 AND provider_entity_id=$2 AND route_key='claimmd'`,
          [orgId, providerId],
        );
        expect(profile.rows).toEqual([
          { submitter_id: "34652", receiver_id: "CLAIMMD", receiver_application_code: "CLAIMMD" },
        ]);
        const payer = await admin.query(
          "SELECT id FROM payer WHERE kind='medicare' AND status='active' ORDER BY id LIMIT 1",
        );
        expect(payer.rows).toHaveLength(1);
        const route = await admin.query(
          `SELECT id FROM claimmd_medicare_payer_route
         WHERE organization_id=$1 AND provider_entity_id=$2 AND account_reference='claimmd-test-main'
           AND usage='test' AND external_payer_id='02001' AND transaction_type='837i'
           AND status='inactive' AND effective_from<=$3::date
           AND (effective_to IS NULL OR effective_to>=$3::date) LIMIT 2`,
          [orgId, providerId, fixtureDay],
        );
        if (route.rows.length === 0) {
          await admin.query(
            `INSERT INTO claimmd_medicare_payer_route
           (organization_id,provider_entity_id,payer_id,mac_jurisdiction,account_reference,usage,external_payer_id,transaction_type,effective_from,status,provenance,created_by_membership_id)
           VALUES ($1,$2,$3,$4,'claimmd-test-main','test','02001','837i',$5::date,'inactive','manual_configuration',$6)`,
            [
              orgId,
              providerId,
              payer.rows[0].id,
              source.mac_jurisdiction,
              fixtureDay,
              actor.membershipId,
            ],
          );
        } else expect(route.rows).toHaveLength(1);
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
      app = createDbClient({ connectionString: appUrl! });
      const role = await app.pool.query(
        "SELECT current_user AS name, rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      expect(role.rows[0]).toMatchObject({ name: "chartwarden_app", rolbypassrls: false });
      const redis = new URL(redisUrl!);
      expect(["127.0.0.1", "localhost"]).toContain(redis.hostname);
      expect(redis.port).toBe("56379");
      connection = {
        host: redis.hostname,
        port: Number(redis.port),
        db: 15,
        maxRetriesPerRequest: null,
        ...(redis.username ? { username: decodeURIComponent(redis.username) } : {}),
        ...(redis.password ? { password: decodeURIComponent(redis.password) } : {}),
      };
      queue = new Queue(M23_QUEUES.claimSubmit, { connection });
      events = new QueueEvents(M23_QUEUES.claimSubmit, { connection });
      await events.waitUntilReady();
    }, 30_000);

    afterAll(async () => {
      await Promise.all(workers.map((w) => w.close()));
      await events?.close();
      await queue?.close();
      await app?.close();
      await admin?.end();
      globalThis.fetch = originalFetch;
    });

    it("persists one genuine-test grant, processes the worker and attributes only the intercepted upload", async () => {
      const fixture = {
        DATABASE_URL: appUrl,
        NODE_ENV: "development",
        PROCESS_ROLE: "api",
        SYNTHETIC_BILCH1T_CLAIMMD_TEST_TRANSPORT: "1",
        SYNTHETIC_BILLING_TEST_ORG_ID: orgId,
        SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
        SYNTHETIC_BILCH1T_CLAIM_ID: claimId,
        SYNTHETIC_BILCH1T_PROVIDER_ID: providerId,
        CLAIMMD_ACCOUNT_USAGE: "test",
        CLAIMMD_ACCOUNT_REFERENCE: "claimmd-test-main",
        SYNTHETIC_BILCH1T_CREDENTIAL_REF: "fixture:claimmd-34652",
        SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF: "fixture:02001-local",
        SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT: createHash("sha256")
          .update("bilch1t:fixture:34652:test:02001")
          .digest("hex"),
      };
      expect(syntheticClaimMdTestRuntimeAllowed(fixture, "api")).toBe(true);
      const parties = buildClaim837iPartiesPortFactory({
        routeKey: "claimmd",
        profile: buildDrizzleEdiProfileReader(),
        provider: async (tx, organizationId, providerEntityId) => {
          const sites = buildFoundationSiteReader();
          const [legalName, identifiers] = await Promise.all([
            sites.providerEntityLegalName(tx, organizationId, providerEntityId),
            sites.providerEntityIdentifiers(tx, organizationId, providerEntityId),
          ]);
          return legalName && identifiers
            ? {
                legalName,
                npi: identifiers.npi,
                taxId: "999999999",
                address: [
                  { line1: "123 Test St", city: "Portland", state: "OR", postalCode: "97201" },
                ],
              }
            : null;
        },
        payerName: async (_tx, payerId) =>
          payerId === "02001" ? "AK/OR/ID/WA Medicare Part A" : null,
      });
      const institutionalRenderer: Claim837iSubmitDeps = {
        admission: { resolveForRange: async () => ({ hospiceAdmissionDate: fixtureDay }) } as never,
        mbiUnlock: () =>
          ({
            unlockForEligibility: async (input: { expectedPatientPayerId?: string }) => ({
              patientPayerId: input.expectedPatientPayerId ?? patientPayerId,
              mbi: "1EG4TE5MK73",
              lastName: "Testpatient",
              firstName: "Jane",
              dateOfBirth: "1940-03-15",
            }),
          }) as never,
        patients: {
          findById: async () => ({ administrativeSex: "F", dateOfBirth: "1940-03-15" }),
        } as never,
        addresses: {
          primaryAddress: async () => ({
            kind: "home",
            facilityId: null,
            line1: "123 Test St",
            line2: null,
            city: "Portland",
            state: "OR",
            postalCode: "97201",
            country: "US",
            county: null,
          }),
        } as never,
        parties: (tx) => parties(tx),
        accountReference: "claimmd-test-main",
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
      await expect(
        authorizeSyntheticClaimSimulation({
          db: app.db,
          jobs,
          actor,
          claimId,
          env: { ...fixture, CLAIMMD_ACCOUNT_KEY: "production-key" },
          institutionalRenderer,
          transportMode: "claimmd_test",
        }),
      ).rejects.toThrow("unavailable");
      const authorized = await authorizeSyntheticClaimSimulation({
        db: app.db,
        jobs,
        actor,
        claimId,
        env: fixture,
        institutionalRenderer,
        transportMode: "claimmd_test",
      });
      const pending = await admin.query(
        "SELECT transport_mode,credential_reference,route_approval_reference,payer_route_id FROM synthetic_claim_transport_authorization WHERE id=$1",
        [authorized.authorizationId],
      );
      expect(pending.rows[0]).toMatchObject({
        transport_mode: "claimmd_test",
        credential_reference: "fixture:claimmd-34652",
        route_approval_reference: "fixture:02001-local",
      });
      expect(pending.rows[0].payer_route_id).toBeTruthy();

      const intercepted: { url: string; file: string; accountKey: string }[] = [];
      globalThis.fetch = async () => {
        throw new Error("outbound network is blocked");
      };
      const workerEnv = {
        ...fixture,
        PROCESS_ROLE: "worker",
        SYNTHETIC_BILCH1T_CLAIMMD_TEST_ACCOUNT_KEY: "synthetic-fixture-key",
      };
      const workerDeps = buildApplicationM23WorkerDeps({
        env: workerEnv,
        attempts: createDrizzleAttemptStore(app.db),
        connection,
        db: app.db,
        syntheticClaim837i: institutionalRenderer,
        interceptedFetch: async (input, init) => {
          const body = init?.body;
          if (!(body instanceof FormData)) throw new Error("unexpected Claim.MD upload body");
          const file = body.get("File");
          if (!(file instanceof Blob)) throw new Error("missing Claim.MD upload file");
          intercepted.push({
            url: String(input),
            file: await file.text(),
            accountKey: String(body.get("AccountKey")),
          });
          return Response.json({
            claim: [
              {
                pcn: await file.text().then((x) => /CLM\*([^*]+)\*/.exec(x)?.[1]),
                bill_npi: "1111111112",
                status: "A",
                fileid: "FQUAL-INTERCEPTED",
              },
            ],
          });
        },
      });
      expect(workerDeps.syntheticClaimMdTestTransport?.credentialReference).toBe(
        "fixture:claimmd-34652",
      );
      const queued = await queue.getJob(authorized.jobId);
      expect(queued).not.toBeNull();
      await expect(
        runSyntheticClaimSubmit(
          workerDeps,
          { ...queued!.data, syntheticAuthorizationId: randomUUID() },
          workerEnv,
        ),
      ).rejects.toThrow("authorization does not match");
      const fakeOnly = await admin.query(
        "SELECT id FROM synthetic_claim_transport_authorization WHERE transport_mode='fake' ORDER BY created_at DESC LIMIT 1",
      );
      expect(fakeOnly.rows).toHaveLength(1);
      await expect(
        runSyntheticClaimSubmit(
          workerDeps,
          { ...queued!.data, syntheticAuthorizationId: fakeOnly.rows[0].id },
          workerEnv,
        ),
      ).rejects.toThrow("authorization does not match");
      await expect(
        runSyntheticClaimSubmit(
          workerDeps,
          { ...queued!.data, organizationId: randomUUID() },
          workerEnv,
        ),
      ).rejects.toThrow("unavailable");
      await expect(
        runSyntheticClaimSubmit(workerDeps, queued!.data, {
          ...workerEnv,
          SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF: "fixture:other-route",
        }),
      ).rejects.toThrow("authorization does not match");
      await expect(
        runSyntheticClaimSubmit(
          { ...workerDeps, now: () => new Date(Date.now() + 2 * 60 * 60 * 1000) },
          queued!.data,
          workerEnv,
        ),
      ).rejects.toThrow("authorization does not match");
      expect(intercepted).toHaveLength(0);
      workers = registerM23ClaimSubmissionWorkers(workerDeps, workerEnv);
      await queued!.waitUntilFinished(events, 20_000);
      expect(intercepted).toHaveLength(1);
      expect(intercepted[0]!.url).toBe("https://svc.claim.md/services/upload/");
      expect(intercepted[0]!.accountKey).toBe("synthetic-fixture-key");
      expect(createHash("sha256").update(intercepted[0]!.file).digest("hex")).toBe(
        authorized.artifactSha256,
      );
      const saved = await admin.query(
        `SELECT a.test_upload_response_id,a.test_upload_recorded_at,a.simulated_outcome,
        s.outcome,s.outcome_reason,s.dispatch_state,s.worker_correlation_id
       FROM synthetic_claim_transport_authorization a JOIN claim_submission s ON s.id=a.submission_id WHERE a.id=$1`,
        [authorized.authorizationId],
      );
      expect(saved.rows[0]).toMatchObject({
        test_upload_response_id: "file:FQUAL-INTERCEPTED",
        simulated_outcome: null,
        outcome: "failed_portal",
        outcome_reason: "SYNTHETIC_CLAIMMD_TEST_UPLOAD_RECORDED",
        dispatch_state: "finished",
        worker_correlation_id: "file:FQUAL-INTERCEPTED",
      });
      expect(saved.rows[0].test_upload_recorded_at).toBeTruthy();
      const replay = await queue.add(M23_QUEUES.claimSubmit, queued!.data, {
        jobId: m23JobId(M23_QUEUES.claimSubmit, `${claimId}:genuine-replay`),
        attempts: 1,
      });
      await replay.waitUntilFinished(events, 20_000);
      expect(intercepted).toHaveLength(1);
      const target = await admin.query(
        "SELECT state,version,latest_submission_id FROM claim WHERE id=$1",
        [TARGET],
      );
      expect(target.rows[0]).toEqual({
        state: (targetBefore as any).state,
        version: (targetBefore as any).version,
        latest_submission_id: (targetBefore as any).latestSubmissionId,
      });
      const targetCount = await admin.query(
        "SELECT count(*)::int AS n FROM claim_submission WHERE claim_id=$1",
        [TARGET],
      );
      expect(targetCount.rows[0].n).toBe(targetSubmissionCountBefore);
    }, 60_000);
  },
);
