/** Opt-in qualification against the existing private bilch1t database. Never resets the schema. */
import { createHash, randomUUID } from "node:crypto";
import { createDbClient } from "@chartwarden/db";
import { Queue, QueueEvents } from "bullmq";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerM23ClaimSubmissionWorkers, runSyntheticClaimSubmit } from "../jobs/m23-jobs";
import { M23_QUEUES, m23JobId } from "../jobs/queues";
import type { M23WriteActor } from "../routes/actor";
import {
  type SyntheticClaimRenderer,
  authorizeSyntheticClaimSimulation,
} from "./synthetic-claim-transport";

const TARGET = "a2d011dd-1f3e-4780-91a2-009a77f7988e";
const enabled = process.env.BILCH1T_TRANSPORT_LIVE === "1";
const adminUrl = process.env.CHARTWARDEN_TEST_ADMIN_DATABASE_URL;
const appUrl = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const redisUrl = process.env.BILCH1T_REDIS_URL;

describe.skipIf(!enabled || !adminUrl || !appUrl || !redisUrl)(
  "BIL-CH1T durable fake submission on the private database",
  () => {
    let admin: Client;
    let app: ReturnType<typeof createDbClient>;
    let queue: Queue;
    let events: QueueEvents;
    let workers: ReturnType<typeof registerM23ClaimSubmissionWorkers> = [];
    let disposableClaimId: string;
    let actor: M23WriteActor;
    let organizationId: string;
    let providerEntityId: string;
    let targetBefore: unknown;
    let historyBefore: unknown;
    let connection: {
      host: string;
      port: number;
      db: number;
      password?: string;
      username?: string;
      maxRetriesPerRequest: null;
    };

    const render: SyntheticClaimRenderer = {
      async render(request) {
        const date = request.renderedAt.toISOString();
        const diagnosis = Array.isArray(request.diagnosisSnapshot)
          ? (request.diagnosisSnapshot.find((item) => item?.qualifier === "ABK")?.icd10Code ??
            "I50.84")
          : "I50.84";
        const amount = (request.totalChargeCents / 100).toFixed(2);
        return [
          `ISA*00*          *00*          *ZZ*34652          *ZZ*CLAIMMD        *${date.slice(2, 4)}${date.slice(5, 7)}${date.slice(8, 10)}*${date.slice(11, 13)}${date.slice(14, 16)}*^*00501*000000001*0*T*:~`,
          `GS*HC*34652*CLAIMMD*${date.slice(0, 10).replaceAll("-", "")}*${date.slice(11, 16).replace(":", "")}*1*X*005010X223A2~`,
          `ST*837*1*005010X223A2~`,
          `BHT*0019*00*${request.claimControlNumber}*${date.slice(0, 10).replaceAll("-", "")}*${date.slice(11, 16).replace(":", "")}*CH~`,
          `CLM*${request.externalPatientControlNumber}*${amount}***81:A:2*Y*A*Y*Y~`,
          `DTP*434*RD8*${request.serviceFrom.replaceAll("-", "")}-${request.serviceTo.replaceAll("-", "")}~`,
          `HI*ABK:${diagnosis.replaceAll(".", "")}~`,
          `LX*1~SV2*0651*HC:Q5001*${amount}*UN*1~`,
          `SE*8*1~GE*1*1~IEA*1*000000001~`,
        ].join("");
      },
    };

    async function snapshot() {
      const target = await admin.query(
        "SELECT state,version,total_charge_cents,total_expected_payment_cents,latest_submission_id FROM claim WHERE id=$1",
        [TARGET],
      );
      const history = await admin.query(
        `SELECT
        (SELECT count(*)::int FROM claimmd_response_event) AS responses,
        (SELECT count(*)::int FROM claimmd_era_inbox) AS eras,
        (SELECT cursor FROM claimmd_response_stream WHERE account_reference='claimmd-test-main' AND usage='test' AND stream_type='claim_responses') AS response_cursor,
        (SELECT cursor FROM claimmd_era_stream WHERE account_reference='claimmd-test-main' AND usage='test' AND stream_kind='eras') AS era_cursor,
        (SELECT count(*)::int FROM claim_submission WHERE claim_id=$1) AS target_submissions`,
        [TARGET],
      );
      return { target: target.rows[0], history: history.rows[0] };
    }

    beforeAll(async () => {
      admin = new Client({ connectionString: adminUrl });
      await admin.connect();
      const before = await snapshot();
      targetBefore = before.target;
      historyBefore = before.history;
      expect(before.history).toMatchObject({ responses: 18, eras: 6, target_submissions: 0 });
      expect(before.history.response_cursor).toBe("2411534897");
      expect(before.history.era_cursor).toBe("87962025");
      const identity = await admin.query(
        `SELECT c.organization_id, c.provider_entity_id, m.id AS membership_id, m.user_id,
        r.key AS role_key FROM claim c JOIN membership m ON m.id=c.created_by_membership_id
        JOIN membership_role mr ON mr.membership_id=m.id JOIN role r ON r.id=mr.role_id
        WHERE c.id=$1 AND m.status='active' AND r.key='org_admin' AND (mr.expires_at IS NULL OR mr.expires_at>now())`,
        [TARGET],
      );
      expect(identity.rows).toHaveLength(1);
      organizationId = identity.rows[0].organization_id;
      providerEntityId = identity.rows[0].provider_entity_id;
      actor = {
        organizationId,
        userId: identity.rows[0].user_id,
        membershipId: identity.rows[0].membership_id,
        roles: [identity.rows[0].role_key],
        actorKind: "user",
        stepUpRecent: true,
      };
      const reusable = await admin.query(
        `SELECT c.id FROM claim c WHERE c.organization_id=$1
        AND c.claim_control_number LIKE 'SYN-TRANSPORT-%' AND c.state='VALIDATING'
        AND NOT EXISTS (SELECT 1 FROM claim_submission s WHERE s.claim_id=c.id)
        ORDER BY c.created_at DESC LIMIT 1`,
        [organizationId],
      );
      disposableClaimId = reusable.rows[0]?.id ?? randomUUID();
      if (!reusable.rows[0]) {
        const day = await admin.query(
          `SELECT to_char(greatest(DATE '2026-12-06', max(service_to) + 1), 'YYYY-MM-DD') AS value
        FROM claim WHERE patient_id=(SELECT patient_id FROM claim WHERE id=$1)`,
          [TARGET],
        );
        const fixtureDay = day.rows[0].value as string;
        const columnsResult = await admin.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='claim' ORDER BY ordinal_position",
        );
        const columns = columnsResult.rows.map((row) => row.column_name as string);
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
        const query = `INSERT INTO claim (${columns.map((c) => `"${c}"`).join(",")}) SELECT ${columns.map((c) => replacements[c] ?? `source."${c}"`).join(",")} FROM claim source WHERE source.id=$2 RETURNING id`;
        await admin.query("BEGIN");
        try {
          await admin.query(
            "SELECT set_config('app.org_id',$1,true),set_config('app.user_id',$2,true)",
            [organizationId, actor.userId],
          );
          await admin.query(query, [
            disposableClaimId,
            TARGET,
            `SYN-TRANSPORT-${disposableClaimId.slice(0, 8)}`,
            fixtureDay,
          ]);
          const lines = await admin.query(
            `INSERT INTO claim_line (id,organization_id,claim_id,line_number,revenue_code,q_code,level_of_care,hcpcs_code,service_date_from,service_date_to,unit_count,unit_rate_cents,line_charge_cents,level_of_care_period_id,backing_encounter_ids,icd_pointer_positions,modifiers,created_at)
          SELECT gen_random_uuid(),organization_id,$1,line_number,revenue_code,q_code,level_of_care,hcpcs_code,$3::date,$3::date,unit_count,unit_rate_cents,line_charge_cents,level_of_care_period_id,backing_encounter_ids,icd_pointer_positions,modifiers,now()
          FROM claim_line WHERE claim_id=$2 RETURNING id`,
            [disposableClaimId, TARGET, fixtureDay],
          );
          expect(lines.rows).toHaveLength(1);
          await admin.query("COMMIT");
        } catch (error) {
          await admin.query("ROLLBACK");
          throw error;
        }
      }
      app = createDbClient({ connectionString: appUrl as string });
      const role = await app.pool.query(
        "SELECT current_user AS name, rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      expect(role.rows[0]).toMatchObject({ name: "chartwarden_app", rolbypassrls: false });
      const redis = new URL(redisUrl as string);
      connection = {
        host: redis.hostname,
        port: Number(redis.port),
        db: 15,
        maxRetriesPerRequest: null,
        ...(redis.password ? { password: decodeURIComponent(redis.password) } : {}),
        ...(redis.username ? { username: decodeURIComponent(redis.username) } : {}),
      };
      queue = new Queue(M23_QUEUES.claimSubmit, { connection });
      events = new QueueEvents(M23_QUEUES.claimSubmit, { connection });
      await events.waitUntilReady();
    }, 30_000);

    afterAll(async () => {
      await Promise.all(workers.map((worker) => worker.close()));
      await events?.close();
      await queue?.close();
      await app?.close();
      await admin?.end();
    });

    it("persists authorization, processes one fake upload, attributes its response and refuses replay", async () => {
      const fingerprint = createHash("sha256")
        .update("bilch1t:local-fake:34652:test:02001")
        .digest("hex");
      const runtime = {
        DATABASE_URL: appUrl,
        NODE_ENV: "development",
        PROCESS_ROLE: "api",
        SYNTHETIC_BILCH1T_FAKE_TRANSPORT: "1",
        SYNTHETIC_BILLING_TEST_ORG_ID: organizationId,
        SYNTHETIC_BILLING_TEST_USER_ID: actor.userId,
        SYNTHETIC_BILCH1T_CLAIM_ID: disposableClaimId,
        SYNTHETIC_BILCH1T_PROVIDER_ID: providerEntityId,
        CLAIMMD_ACCOUNT_USAGE: "test",
        CLAIMMD_ACCOUNT_REFERENCE: "claimmd-test-main",
        SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT: fingerprint,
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
        renderer: render,
        actor,
        claimId: disposableClaimId,
        env: runtime,
      });
      const pending = await admin.query(
        "SELECT id,claim_id,outcome,dispatch_state FROM claim_submission WHERE id=$1",
        [authorized.submissionId],
      );
      expect(pending.rows[0]).toMatchObject({
        claim_id: disposableClaimId,
        outcome: "queued",
        dispatch_state: "pending",
      });
      const workerEnv = { ...runtime, PROCESS_ROLE: "worker" };
      const pendingJob = await queue.getJob(authorized.jobId);
      expect(pendingJob).not.toBeNull();
      const workerDeps = {
        connection,
        db: app.db,
        syntheticClaimRenderer: render,
        syntheticClaimMdTestTransport: {
          credentialReference: "fixture:must-never-run-for-fake",
          transport: {
            submitClaim: async () => {
              throw new Error("fake grant reached HTTP adapter");
            },
          },
        },
      };
      await expect(
        runSyntheticClaimSubmit(
          workerDeps,
          { ...pendingJob!.data, syntheticAuthorizationId: randomUUID() },
          workerEnv,
        ),
      ).rejects.toThrow("authorization does not match");
      await expect(
        runSyntheticClaimSubmit(
          workerDeps,
          { ...pendingJob!.data, claimId: randomUUID() },
          workerEnv,
        ),
      ).rejects.toThrow("authorization does not match");
      await expect(
        runSyntheticClaimSubmit(
          workerDeps,
          { ...pendingJob!.data, organizationId: randomUUID() },
          workerEnv,
        ),
      ).rejects.toThrow("unavailable");
      const stillPending = await admin.query(
        "SELECT outcome,dispatch_state FROM claim_submission WHERE id=$1",
        [authorized.submissionId],
      );
      expect(stillPending.rows[0]).toMatchObject({ outcome: "queued", dispatch_state: "pending" });
      workers = registerM23ClaimSubmissionWorkers(workerDeps, workerEnv);
      const first = await queue.getJob(authorized.jobId);
      expect(first).not.toBeNull();
      await first!.waitUntilFinished(events, 20_000);
      const persisted = await admin.query(
        `SELECT a.organization_id,a.claim_id,a.submission_id,a.artifact_sha256,a.artifact_reference,
        a.simulated_outcome,a.simulated_response_id,s.outcome,s.outcome_reason,s.dispatch_state,s.worker_correlation_id
        FROM synthetic_claim_transport_authorization a JOIN claim_submission s ON s.id=a.submission_id WHERE a.id=$1`,
        [authorized.authorizationId],
      );
      expect(persisted.rows[0]).toMatchObject({
        organization_id: organizationId,
        claim_id: disposableClaimId,
        submission_id: authorized.submissionId,
        artifact_sha256: authorized.artifactSha256,
        simulated_outcome: "accepted",
        outcome: "failed_portal",
        outcome_reason: "SYNTHETIC_FAKE_TRANSPORT_COMPLETE",
        dispatch_state: "finished",
      });
      expect(persisted.rows[0].artifact_reference).toBe(
        `synthetic-render:${authorized.submissionId}:${authorized.artifactSha256}`,
      );
      expect(persisted.rows[0].simulated_response_id).toBe(persisted.rows[0].worker_correlation_id);
      const replay = await queue.add(M23_QUEUES.claimSubmit, first!.data, {
        jobId: m23JobId(M23_QUEUES.claimSubmit, `${disposableClaimId}:replay`),
        attempts: 1,
      });
      await replay.waitUntilFinished(events, 20_000);
      const afterReplay = await admin.query(
        "SELECT dispatch_state,worker_correlation_id FROM claim_submission WHERE id=$1",
        [authorized.submissionId],
      );
      expect(afterReplay.rows[0]).toMatchObject({
        dispatch_state: "finished",
        worker_correlation_id: persisted.rows[0].simulated_response_id,
      });
      const after = await snapshot();
      expect(after.target).toEqual(targetBefore);
      expect(after.history).toEqual(historyBefore);
      const financial = await admin.query(
        "SELECT count(*)::int AS count FROM claimmd_era_posting_event WHERE organization_id=$1",
        [organizationId],
      );
      expect(financial.rows[0].count).toBe(0);
    }, 40_000);
  },
);
