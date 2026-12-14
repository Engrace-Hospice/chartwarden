/**
 * M35 stored Stripe webhook payload retention, LIVE Postgres on the REAL runtime roles.
 *
 * `stripe_webhook_event` is platform-only: the purge runs on the BYPASSRLS `chartwarden_platform_login` built by
 * `scripts/db/provision-runtime-roles.ts` (executed here) through an audited `withPlatformContext`, so a missing production grant
 * fails here. The tenant role `chartwarden_app` is proved unable to read the table at all.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://... bun run test:m35:webhook-payload-retention:live
 * (SUPERUSER url to a THROWAWAY database on a PRIVATE chartwarden-postgres:dev: this file DROPs the public schema.)
 * Synthetic ids and payloads only.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditPlatformEvent } from "@chartwarden/audit";
import { createDbClient } from "@chartwarden/db";
import { registerPlatformJob, withPlatformContext } from "@chartwarden/tenancy";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { M35JobDeps } from "../src/modules/35-subscription/billing-runtime/jobs";
import { createWebhookPayloadCipher } from "../src/modules/35-subscription/billing-runtime/webhook-payload-crypto";
import {
  CLEARED_PAYLOAD,
  purgeProcessedWebhookPayloads,
} from "../src/modules/35-subscription/billing-runtime/webhook-payload-retention";
import { runWebhookHandlerTick } from "../src/modules/35-subscription/billing-runtime/workers";
import type { PlatformRunner } from "../src/modules/35-subscription/routes/service-drizzle";
import { appRoleConnectionString, dropLiveRoles, resetPublicSchema } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const PLATFORM_PASSWORD = "platform-live-password-stripe-retention";
const JOB_ID = "m35-subscription-admin";
const NOW = new Date("2026-12-01T12:00:00.000Z");
const RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();
const CUTOFF_MS = -RETENTION_DAYS * DAY_MS;

// What the operator runs to learn whether any stored payload still has to be READ as v1: the rows the handler job has not processed yet.
const UNPROCESSED_V1_COUNTS = `
  SELECT 'stripe' AS vendor, count(*)::int AS unprocessed_v1 FROM stripe_webhook_event
    WHERE processed_at IS NULL AND payload_ciphertext LIKE 'v1.%'
  UNION ALL
  SELECT 'claimmd', count(*)::int FROM claimmd_webhook_event
    WHERE processed_at IS NULL AND payload_cipher LIKE 'v1.%'
  ORDER BY 1`;

const liveDescribe = DB_URL ? describe : describe.skip;

liveDescribe("M35 Stripe webhook payload retention - LIVE Postgres on the real roles", () => {
  const legacyCipher = createWebhookPayloadCipher(Buffer.alloc(32, 7), undefined, "legacy");
  const boundCipher = createWebhookPayloadCipher(Buffer.alloc(32, 7), undefined, "bound");
  let admin: Client;
  let platform: ReturnType<typeof createDbClient>;
  let tenant: Client;
  let runner: PlatformRunner;
  let jobs: M35JobDeps;
  const logs: Array<{ message: string; detail: Record<string, unknown> }> = [];

  const urlAs = (role: string, password: string): string => {
    const u = new URL(DB_URL as string);
    u.username = role;
    u.password = password;
    return u.toString();
  };

  async function seed(
    id: string,
    opts: {
      processedAt: string | null;
      receivedAt?: string;
      cipher?: typeof legacyCipher;
      attempts?: number;
      errorText?: string;
    },
  ): Promise<string> {
    const sealed = (opts.cipher ?? legacyCipher).encrypt('{"synthetic":true}', id);
    await admin.query(
      `INSERT INTO stripe_webhook_event
         (id, event_type, payload_ciphertext, payload_dek_ref, received_at, processed_at,
          processing_attempt_count, signature_verified_at, error_text)
       VALUES ($1,'customer.created',$2,$3,$4,$5,$6,$4,$7)`,
      [
        id,
        sealed.ciphertext,
        sealed.dekRef,
        opts.receivedAt ?? at(CUTOFF_MS - 200 * DAY_MS),
        opts.processedAt,
        opts.attempts ?? 0,
        opts.errorText ?? null,
      ],
    );
    return sealed.ciphertext;
  }

  const rowOf = async (id: string) =>
    (await admin.query("SELECT * FROM stripe_webhook_event WHERE id = $1", [id])).rows[0] as
      | Record<string, unknown>
      | undefined;
  const snapshot = async () =>
    JSON.stringify(
      (await admin.query("SELECT * FROM stripe_webhook_event ORDER BY id")).rows as unknown[],
    );
  const updateAudits = async () =>
    (
      await admin.query(
        `SELECT context->>'stripe_event_id' AS id, before::text AS before, after::text AS after
           FROM audit_event WHERE event_type = 'stripe_webhook_event.update' ORDER BY 1`,
      )
    ).rows as Array<{ id: string; before: string; after: string }>;

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetPublicSchema(admin);
    await dropLiveRoles(admin);
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
    }
    const provisioned = spawnSync("bun", ["run", "scripts/db/provision-runtime-roles.ts"], {
      cwd: join(__dirname, "../../.."),
      env: {
        ...process.env,
        PROVISION_DATABASE_URL: DB_URL,
        CHARTWARDEN_PLATFORM_PASSWORD: PLATFORM_PASSWORD,
      },
      encoding: "utf8",
    });
    expect(provisioned.status, provisioned.stderr).toBe(0);
    platform = createDbClient({
      connectionString: urlAs("chartwarden_platform_login", PLATFORM_PASSWORD),
    });
    tenant = new Client({
      connectionString: await appRoleConnectionString(admin, DB_URL as string),
    });
    await tenant.connect();
    registerPlatformJob(JOB_ID);
    runner = (fn) =>
      withPlatformContext(
        platform.db,
        { jobId: JOB_ID, reason: "live suite", crossTenant: true },
        async (tx, event) => {
          await auditPlatformEvent(tx, {
            eventType: "platform.bypass_invoked",
            resourceKind: "tenant",
            outcome: "success",
            severity: event.severity,
            correlationId: `platform-bypass:${event.jobId}`,
            context: { jobId: event.jobId, reason: event.reason },
          });
        },
        fn,
      );
    jobs = {
      db: platform.db,
      platformRunner: runner,
      outbox: {} as never,
      listOrgs: async () => [],
      now: () => NOW,
      log: (message, detail) => logs.push({ message, detail }),
    };
  }, 300_000);

  afterAll(async () => {
    await tenant?.end();
    await platform?.close();
    await admin?.end();
  });

  beforeEach(async () => {
    logs.length = 0;
    await admin.query("DELETE FROM stripe_webhook_event");
    await admin.query("DELETE FROM audit_event WHERE event_type LIKE 'stripe_webhook_event.%'");
  });

  it("clears the payload of processed events past the cutoff and nothing else", async () => {
    await seed("evt_syn_old_v1", { processedAt: at(CUTOFF_MS - 10 * DAY_MS) });
    await seed("evt_syn_old_v2", {
      processedAt: at(CUTOFF_MS - 10 * DAY_MS),
      cipher: boundCipher,
    });
    await seed("evt_syn_just_past", { processedAt: at(CUTOFF_MS - 1000) });
    const exactlyAtCutoff = await seed("evt_syn_at_cutoff", { processedAt: at(CUTOFF_MS) });
    const recent = await seed("evt_syn_recent", { processedAt: at(-5 * DAY_MS) });
    const unprocessedOld = await seed("evt_syn_unprocessed", { processedAt: null });
    const poison = await seed("evt_syn_poison", {
      processedAt: null,
      attempts: 5,
      errorText: "synthetic failure",
    });
    const before = await rowOf("evt_syn_old_v1");

    const cleared = await purgeProcessedWebhookPayloads(jobs, RETENTION_DAYS);

    expect(cleared).toBe(3);
    for (const id of ["evt_syn_old_v1", "evt_syn_old_v2", "evt_syn_just_past"]) {
      expect((await rowOf(id))?.payload_ciphertext).toBe(CLEARED_PAYLOAD);
    }
    expect((await rowOf("evt_syn_at_cutoff"))?.payload_ciphertext).toBe(exactlyAtCutoff);
    expect((await rowOf("evt_syn_recent"))?.payload_ciphertext).toBe(recent);
    expect((await rowOf("evt_syn_unprocessed"))?.payload_ciphertext).toBe(unprocessedOld);
    expect((await rowOf("evt_syn_poison"))?.payload_ciphertext).toBe(poison);

    // the row and everything but the payload survive: ids, timestamps, attempts, the key reference, the error text
    const after = (await rowOf("evt_syn_old_v1")) as Record<string, unknown>;
    expect({ ...after, payload_ciphertext: before?.payload_ciphertext }).toEqual(before);
    expect(
      (await admin.query("SELECT count(*)::int AS n FROM stripe_webhook_event")).rows[0].n,
    ).toBe(7);
    expect(logs).toEqual([
      {
        message: "stripe webhook payload retention cleared payloads",
        detail: { cleared: 3, retentionDays: RETENTION_DAYS },
      },
    ]);
  });

  it("changes nothing on a second run", async () => {
    await seed("evt_syn_old_v1", { processedAt: at(CUTOFF_MS - 10 * DAY_MS) });
    await seed("evt_syn_recent", { processedAt: at(-5 * DAY_MS) });
    expect(await purgeProcessedWebhookPayloads(jobs, RETENTION_DAYS)).toBe(1);
    const afterFirst = await snapshot();
    const auditsAfterFirst = (await updateAudits()).length;
    logs.length = 0;

    expect(await purgeProcessedWebhookPayloads(jobs, RETENTION_DAYS)).toBe(0);

    expect(await snapshot()).toBe(afterFirst);
    expect((await updateAudits()).length).toBe(auditsAfterFirst);
    expect(logs).toEqual([]);
  });

  it("leaves one write-audit row per cleared event, without the payload", async () => {
    const sealed = await seed("evt_syn_old_v1", { processedAt: at(CUTOFF_MS - 10 * DAY_MS) });
    await seed("evt_syn_recent", { processedAt: at(-5 * DAY_MS) });

    await purgeProcessedWebhookPayloads(jobs, RETENTION_DAYS);

    const audits = await updateAudits();
    expect(audits.map((a) => a.id)).toEqual(["evt_syn_old_v1"]);
    expect(audits[0]?.before).not.toContain(sealed);
    expect(audits[0]?.after).not.toContain(sealed);
    // the audit copy names the column as changed and holds no value for it
    expect(audits[0]?.after).toContain('"payload_ciphertext": "<changed>"');
    const bypass = await admin.query(
      "SELECT count(*)::int AS n FROM audit_event WHERE event_type = 'platform.bypass_invoked'",
    );
    expect(bypass.rows[0].n).toBeGreaterThan(0);
  });

  it("uses the days it is given", async () => {
    await seed("evt_syn_20d", { processedAt: at(-20 * DAY_MS) });
    await seed("evt_syn_5d", { processedAt: at(-5 * DAY_MS) });
    expect(await purgeProcessedWebhookPayloads(jobs, 10)).toBe(1);
    expect((await rowOf("evt_syn_20d"))?.payload_ciphertext).toBe(CLEARED_PAYLOAD);
    expect((await rowOf("evt_syn_5d"))?.payload_ciphertext).not.toBe(CLEARED_PAYLOAD);
  });

  it("is refused to the tenant role: the table is platform-only", async () => {
    await seed("evt_syn_old_v1", { processedAt: at(CUTOFF_MS - 10 * DAY_MS) });
    await expect(tenant.query("SELECT id FROM stripe_webhook_event")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      tenant.query("UPDATE stripe_webhook_event SET payload_ciphertext = ''"),
    ).rejects.toThrow(/permission denied/);
  });

  it("runs from the handler tick only when retention is set", async () => {
    await seed("evt_syn_old_v1", { processedAt: at(CUTOFF_MS - 10 * DAY_MS) });

    await runWebhookHandlerTick(jobs, boundCipher, undefined);
    expect((await rowOf("evt_syn_old_v1"))?.payload_ciphertext).not.toBe(CLEARED_PAYLOAD);

    await runWebhookHandlerTick(jobs, boundCipher, RETENTION_DAYS);
    expect((await rowOf("evt_syn_old_v1"))?.payload_ciphertext).toBe(CLEARED_PAYLOAD);
  });

  it("answers the v1 counts query, and an unprocessed v1 row is what it counts", async () => {
    await seed("evt_syn_done_v1", { processedAt: at(-1 * DAY_MS) });
    await seed("evt_syn_open_v2", { processedAt: null, cipher: boundCipher });
    expect((await admin.query(UNPROCESSED_V1_COUNTS)).rows).toEqual([
      { vendor: "claimmd", unprocessed_v1: 0 },
      { vendor: "stripe", unprocessed_v1: 0 },
    ]);
    await seed("evt_syn_open_v1", { processedAt: null });
    expect((await admin.query(UNPROCESSED_V1_COUNTS)).rows).toEqual([
      { vendor: "claimmd", unprocessed_v1: 0 },
      { vendor: "stripe", unprocessed_v1: 1 },
    ]);
  });
});
