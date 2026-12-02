/**
 * M41 held-acknowledgment REPLAY TOOL (#820, CW-PI-07) - LIVE Postgres as the NOBYPASSRLS `chartwarden_app` role, the REAL catalog-validating
 * outbox publisher, and NO clearinghouse at all (the tool holds none). Proves: a dry run changes nothing, only what applies is replayed (per
 * reason), every other row stays exactly as it was with a blocking code, rows past the 45-day window are never touched (even when the
 * plan is stale), the cap and a partial plan refuse the whole run, tenant isolation, idempotency, one event per replayed row, the row-level
 * write audit lands, a payload the catalog refuses rolls the tenant back, and the real CLI wiring (exit codes, ids-and-codes output).
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:<port>/<fresh db> bun run test:m41:ack-replay:live
 * Private container only (never the shared cluster); start Postgres with `-c max_locks_per_transaction=1024`. This file DROPs and recreates
 * the public schema. Synthetic data only: invented ids, control numbers and codes, no names.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertRlsEnforcedRole, runAckReplay } from "../../../scripts/lib/ack-replay-run";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import { M41_OUTBOX_EVENTS } from "../src/modules/41-billing-commercial/events-by-m41";
import {
  type AckReplayDeps,
  SCAN_LIMIT,
  applyAckReplayForOrg,
  planAckReplayForOrg,
} from "../src/modules/41-billing-commercial/jobs/ack-replay-tool";
import {
  LIVE_APP_ROLE_PASSWORD,
  appRoleUrl,
  dropLiveRoles,
  resetPublicSchema,
} from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const REPO_ROOT = join(__dirname, "../../..");
const MIGRATION_TIMEOUT_MS = 600_000;
const DAY_MS = 86_400_000;
const PAYER_ACCEPTED = {
  stage: "payer",
  disposition: "accepted",
  reasonCodes: ["A1"],
  payerClaimNumber: null,
  occurredAt: null,
};

/** Every key a run summary may carry: ids and codes, never a control number, an event id or an event body. */
const ALLOWED_KEYS = new Set([
  "mode",
  "runId",
  "vendor",
  "maxRows",
  "plannedReplays",
  "blockedRows",
  "truncated",
  "exceedsCap",
  "refused",
  "organizations",
  "applied",
  "organizationId",
  "scanned",
  "counts",
  "replay",
  "blocked",
  "reviewOnlyMalformed",
  "excluded",
  "aged",
  "foreignStream",
  "rowId",
  "reason",
  "verdict",
  "replayed",
  "skipped",
  "claimId",
  "outcome",
  "code",
  "error",
]);
/** A unique, Luhn-valid 10-digit synthetic NPI (the NPI is unique per provider entity; the 80840 prefix is the standard check). */
function syntheticNpi(base: number): string {
  const body = `1${String(base).padStart(8, "0")}`;
  const sum = [...`80840${body}`].reverse().reduce((acc, ch, i) => {
    const d = Number(ch) * (i % 2 === 0 ? 2 : 1);
    return acc + (d > 9 ? d - 9 : d);
  }, 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** All object keys in a value; the `counts.blocked` map (verdict -> n) has dynamic keys and is skipped. */
function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keysOf(v, into);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      into.add(k);
      if (k === "blocked" && !Array.isArray(v)) continue;
      keysOf(v, into);
    }
  }
  return into;
}

describe.skipIf(!DB_URL)(
  "M41 ack replay tool - LIVE Postgres as chartwarden_app",
  { timeout: 120_000 },
  () => {
    let admin: Client;
    let handle: ReturnType<typeof createDbClient>;
    let deps: AckReplayDeps;
    let appUrl = "";
    let seq = 0;

    const n = async <T>(sqlText: string, params: unknown[] = []): Promise<T> =>
      (await admin.query(sqlText, params)).rows[0]?.n as T;

    async function newTenant() {
      const org = randomUUID();
      const i = ++seq;
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,'A','A')",
        [org, `m41-replay-${i}`],
      );
      const entity = async () =>
        (
          await admin.query(
            `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
             VALUES ($1,$2,'Synthetic Hospice',$3,'\\x00','12-31') RETURNING id`,
            [org, String(100000 + ++seq), syntheticNpi(seq)],
          )
        ).rows[0].id as string;
      return { org, pe: await entity(), pe2: await entity() };
    }
    type Tenant = Awaited<ReturnType<typeof newTenant>>;

    /** A submission (and its claim) as the seed: `sent` has a receipt, `in_doubt` does not. */
    async function seedSubmission(
      t: Tenant,
      pe: string,
      control: string,
      o: {
        status?: "sent" | "in_doubt";
        key?: string;
        ageDays?: number;
        /** A real plan row: a claim updated twice in one transaction has its plan foreign key checked again. */
        planId?: string;
      } = {},
    ) {
      const status = o.status ?? "sent";
      const claimId = (
        await admin.query(
          `INSERT INTO commercial_claim (organization_id, provider_entity_id, patient_id, admission_id, plan_id, primary_patient_payer_id,
             claim_filing_indicator, tob, frequency_code, service_from, service_to, admission_date, patient_status_code, claim_control_number,
             total_charge_cents, state, ready_at, created_by_membership_id)
           VALUES ($1,$2,$3,$4,$5,$6,'CI','811','1','2026-03-01','2026-03-31','2026-03-01','30',$7,1000,$8,now(),$9) RETURNING id`,
          [
            t.org,
            pe,
            randomUUID(),
            randomUUID(),
            o.planId ?? randomUUID(),
            randomUUID(),
            `CL${++seq}`, // the claim control number is unique platform-wide
            status === "sent" ? "submitted" : "ready",
            randomUUID(),
          ],
        )
      ).rows[0].id as string;
      const requested = new Date(Date.now() - (o.ageDays ?? 5) * DAY_MS).toISOString();
      const submissionId = (
        await admin.query(
          `INSERT INTO commercial_submission (organization_id, provider_entity_id, claim_id, idempotency_key, control_number, clearinghouse_key,
             clearinghouse_payer_id, status, requested_by_membership_id, requested_at, sent_at, clearinghouse_submission_id)
           VALUES ($1,$2,$3,$4,$5,$6,'SYNTH01',$7,$8,$9,$10,$11) RETURNING id`,
          [
            t.org,
            pe,
            claimId,
            `key-${randomUUID()}`,
            control,
            o.key ?? "stedi",
            status,
            randomUUID(),
            requested,
            status === "sent" ? requested : null,
            `vendor-${control}`,
          ],
        )
      ).rows[0].id as string;
      return { claimId, submissionId };
    }

    async function seedHeld(
      t: Tenant,
      pe: string,
      control: string | null,
      o: {
        reason?: string;
        key?: string;
        ageDays?: number;
        event?: object | null;
        eventId?: string;
      } = {},
    ) {
      const created = new Date(Date.now() - (o.ageDays ?? 3) * DAY_MS).toISOString();
      return (
        await admin.query(
          `INSERT INTO commercial_ack_quarantine (organization_id, provider_entity_id, clearinghouse_key, event_id, control_number, reason, event, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [
            t.org,
            pe,
            o.key ?? "stedi",
            o.eventId ?? `evt-${randomUUID()}`,
            control,
            o.reason ?? "no_receipt",
            o.event === null ? null : JSON.stringify(o.event ?? PAYER_ACCEPTED),
            created,
          ],
        )
      ).rows[0].id as string;
    }

    /** One tenant covering every verdict. Returns the row ids by purpose (10 unresolved rows, 3 of them replayable). */
    async function scenario() {
      const t = await newTenant();
      const ids: Record<string, string> = {};
      // replayable: a no_receipt row whose submission now has its receipt
      await seedSubmission(t, t.pe, "RPL-R1");
      ids.receiptNow = await seedHeld(t, t.pe, "RPL-R1");
      // replayable: a scope_mismatch row, now that this provider entity has its own submission for the control number
      await seedSubmission(t, t.pe2, "RPL-R3");
      await seedSubmission(t, t.pe, "RPL-R3");
      ids.scopeChanged = await seedHeld(t, t.pe, "RPL-R3", { reason: "scope_mismatch" });
      // replayable: a vendor_mismatch row, now that the submission went out through the same vendor
      await seedSubmission(t, t.pe, "RPL-R4");
      ids.vendorChanged = await seedHeld(t, t.pe, "RPL-R4", { reason: "vendor_mismatch" });
      // blocked
      await seedSubmission(t, t.pe, "RPL-B1", { status: "in_doubt" });
      ids.noReceiptYet = await seedHeld(t, t.pe, "RPL-B1");
      await seedSubmission(t, t.pe2, "RPL-B2");
      ids.scopeStill = await seedHeld(t, t.pe, "RPL-B2", { reason: "scope_mismatch" });
      await seedSubmission(t, t.pe, "RPL-B3", { key: "claimmd" });
      ids.vendorStill = await seedHeld(t, t.pe, "RPL-B3", { reason: "vendor_mismatch" });
      await seedSubmission(t, t.pe, "RPL-B4", { ageDays: 51 });
      ids.aged = await seedHeld(t, t.pe, "RPL-B4", { ageDays: 50 });
      await seedSubmission(t, t.pe, "RPL-B5");
      ids.foreign = await seedHeld(t, t.pe, "RPL-B5", { key: "claimmd" });
      ids.noEvent = await seedHeld(t, t.pe, "RPL-B6", { reason: "scope_mismatch", event: null });
      ids.malformed = (
        await admin.query(
          `INSERT INTO commercial_ack_quarantine (organization_id, provider_entity_id, clearinghouse_key, event_id, reason)
           VALUES ($1,$2,'stedi',$3,'malformed') RETURNING id`,
          [t.org, t.pe, `evt-${randomUUID()}`],
        )
      ).rows[0].id as string;
      return { t, ids };
    }

    const REPLAYABLE = ["receiptNow", "scopeChanged", "vendorChanged"] as const;
    const BLOCKED = [
      "noReceiptYet",
      "scopeStill",
      "vendorStill",
      "aged",
      "foreign",
      "noEvent",
      "malformed",
    ] as const;
    const unresolved = (org: string) =>
      n<number>(
        "SELECT count(*)::int AS n FROM commercial_ack_quarantine WHERE organization_id=$1 AND resolved_at IS NULL",
        [org],
      );
    const events = (org: string, name: string) =>
      admin
        .query("SELECT payload FROM outbox_event WHERE organization_id=$1 AND event_type=$2", [
          org,
          name,
        ])
        .then((r) => r.rows.map((x) => x.payload as Record<string, unknown>));
    const acks = (org: string) =>
      n<number>(
        "SELECT count(*)::int AS n FROM commercial_acknowledgment WHERE organization_id=$1",
        [org],
      );
    const outboxCount = (org: string) =>
      n<number>("SELECT count(*)::int AS n FROM outbox_event WHERE organization_id=$1", [org]);
    const quarantineUpdateAudits = (org: string) =>
      n<number>(
        "SELECT count(*)::int AS n FROM audit_event WHERE organization_id=$1 AND event_type='commercial_ack_quarantine.update'",
        [org],
      );
    const claimStates = async (org: string) =>
      (
        await admin.query(
          "SELECT id, state FROM commercial_claim WHERE organization_id=$1 ORDER BY id",
          [org],
        )
      ).rows;
    const rowState = async (id: string) =>
      (
        await admin.query(
          "SELECT created_at, resolved_at, resolution FROM commercial_ack_quarantine WHERE id=$1",
          [id],
        )
      ).rows[0];
    const args = (over: Partial<Parameters<typeof runAckReplay>[2]> = {}) => ({
      apply: false,
      maxRows: 25,
      orgIds: null,
      vendor: "stedi" as const,
      operator: "ops-test",
      reason: "INC-0001",
      ...over,
    });
    const applyOptions = (over: { operator?: string } = {}) => ({
      maxRows: 25,
      runId: randomUUID(),
      operator: "ops-test",
      reason: "INC-0001",
      ...over,
    });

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
      await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
      // seed rows directly: the claim/submission foreign keys point at rows this suite does not need (the tool never reads them)
      await admin.query("SET session_replication_role = replica");
      appUrl = appRoleUrl(DB_URL as string);
      handle = createDbClient({ connectionString: appUrl });
      const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M41_OUTBOX_EVENTS]));
      deps = {
        db: handle.db,
        outbox: {
          publish: (tx, e) =>
            publisher.publish(tx as Parameters<typeof publisher.publish>[0], {
              ...e,
              callerModule: "m41",
            }),
        },
      };
    }, MIGRATION_TIMEOUT_MS);

    afterAll(async () => {
      await handle?.close();
      await admin?.end();
    });

    it("the connection enforces RLS: the application role passes, a superuser is refused", async () => {
      await assertRlsEnforcedRole(handle.db);
      const sup = createDbClient({ connectionString: DB_URL as string });
      await expect(assertRlsEnforcedRole(sup.db)).rejects.toThrow(/enforces RLS/);
      await sup.close();
    });

    describe("dry run", () => {
      it("names what would replay and the blocking code of every other row, and changes nothing", async () => {
        const { t, ids } = await scenario();
        const before = {
          unresolved: await unresolved(t.org),
          acks: await acks(t.org),
          outbox: await outboxCount(t.org),
          audits: await quarantineUpdateAudits(t.org),
          claims: await claimStates(t.org),
        };

        const { exitCode, summary } = await runAckReplay(deps, [t.org], args(), randomUUID());

        expect(exitCode).toBe(0);
        expect(summary.mode).toBe("dry-run");
        expect(summary.plannedReplays).toBe(3);
        const [org] = summary.organizations;
        expect(org?.replay.map((r) => r.rowId).sort()).toEqual(
          REPLAYABLE.map((k) => ids[k] as string).sort(),
        );
        const verdictOf = (key: string) => org?.blocked.find((b) => b.rowId === ids[key])?.verdict;
        expect(verdictOf("noReceiptYet")).toBe("receipt_missing");
        expect(verdictOf("scopeStill")).toBe("scope_elsewhere");
        expect(verdictOf("vendorStill")).toBe("submission_vendor_mismatch");
        expect(verdictOf("noEvent")).toBe("no_event");
        // an aged row and a row held from another stream are counted, not scanned (they cannot crowd out replayable rows)
        expect(verdictOf("aged")).toBeUndefined();
        expect(verdictOf("foreign")).toBeUndefined();
        expect(org?.excluded).toEqual({ aged: 1, foreignStream: 1 });
        expect(org?.counts.blocked).toEqual({
          receipt_missing: 1,
          scope_elsewhere: 1,
          submission_vendor_mismatch: 1,
          no_event: 1,
          aged: 1,
          foreign_stream: 1,
        });
        expect(summary.blockedRows).toBe(6);
        expect(org?.reviewOnlyMalformed).toBe(1);
        expect(org?.counts.replay).toBe(3);

        // nothing moved: no row resolved, no acknowledgment, no event, no row-level update audit, no claim state change
        expect(await unresolved(t.org)).toBe(before.unresolved);
        expect(await acks(t.org)).toBe(before.acks);
        expect(await outboxCount(t.org)).toBe(before.outbox);
        expect(await quarantineUpdateAudits(t.org)).toBe(before.audits);
        expect(await claimStates(t.org)).toEqual(before.claims);

        // ids and codes only: no control number, no event id, no event body
        for (const key of keysOf(summary)) expect(ALLOWED_KEYS.has(key)).toBe(true);
        const text = JSON.stringify(summary);
        expect(text).not.toMatch(/RPL-/);
        expect(text).not.toMatch(/evt-/);
      });
    });

    describe("apply", () => {
      it("replays only the planned rows, one event each, and leaves every other row exactly as it was", async () => {
        const { t, ids } = await scenario();
        const agedBefore = await rowState(ids.aged as string);
        const runId = randomUUID();

        const { exitCode, summary } = await runAckReplay(
          deps,
          [t.org],
          args({ apply: true, operator: "ops-jane", reason: "INC-4242" }),
          runId,
        );

        expect(exitCode).toBe(0);
        const done = summary.applied[0];
        expect(done?.replayed.map((r) => r.rowId).sort()).toEqual(
          REPLAYABLE.map((k) => ids[k] as string).sort(),
        );
        expect(done?.replayed.every((r) => r.outcome === "applied")).toBe(true);
        expect(done?.skipped).toEqual([]);

        // the replayed rows are resolved `applied`; the acknowledgments are recorded; the claims moved (payer accepted)
        for (const k of REPLAYABLE) {
          const row = await rowState(ids[k] as string);
          expect(row.resolution).toBe("applied");
          expect(row.resolved_at).not.toBeNull();
        }
        expect(await acks(t.org)).toBe(3);
        expect(
          await n<number>(
            "SELECT count(*)::int AS n FROM commercial_claim WHERE organization_id=$1 AND state='accepted'",
            [t.org],
          ),
        ).toBe(3);

        // exactly one m41.claim.ack_replayed per replayed row, labelled, validated by the real catalog; nothing is abandoned
        const replayed = await events(t.org, "m41.claim.ack_replayed");
        expect(replayed).toHaveLength(3);
        for (const p of replayed) {
          expect(p).toMatchObject({
            runId,
            operatorLabel: "ops-jane",
            replayReason: "INC-4242",
            outcome: "applied",
          });
          expect(Object.keys(p).sort()).toEqual(
            [
              "claimId",
              "controlNumber",
              "eventId",
              "operatorLabel",
              "outcome",
              "reason",
              "replayReason",
              "runId",
            ].sort(),
          );
        }
        expect(await events(t.org, "m41.claim.ack_abandoned")).toHaveLength(0);

        // the row-level write audit of each stamp landed (the trigger, as the app role), and carries the run id as its correlation id
        expect(await quarantineUpdateAudits(t.org)).toBe(3);
        const correlation = await admin.query(
          "SELECT DISTINCT correlation_id FROM audit_event WHERE organization_id=$1 AND event_type='commercial_ack_quarantine.update'",
          [t.org],
        );
        expect(correlation.rows.map((r) => r.correlation_id)).toEqual([runId]);

        // the apply report too is ids and codes only
        for (const key of keysOf(summary)) expect(ALLOWED_KEYS.has(key)).toBe(true);
        expect(JSON.stringify(summary)).not.toMatch(/RPL-|evt-/);

        // every blocked row is untouched, the aged one included (same created_at, still unresolved, nothing abandoned)
        for (const k of BLOCKED) {
          const row = await rowState(ids[k] as string);
          expect([row.resolved_at, row.resolution]).toEqual([null, null]);
        }
        expect(await rowState(ids.aged as string)).toEqual(agedBefore);
        expect(await unresolved(t.org)).toBe(7);
      });

      it("is idempotent: a second run finds nothing, writes nothing and publishes nothing", async () => {
        const { t } = await scenario();
        const first = await runAckReplay(deps, [t.org], args({ apply: true }), randomUUID());
        expect(first.summary.applied[0]?.replayed).toHaveLength(3);
        const state = async () => ({
          unresolved: await unresolved(t.org),
          acks: await acks(t.org),
          outbox: await outboxCount(t.org),
          audit: await n<number>(
            "SELECT count(*)::int AS n FROM audit_event WHERE organization_id=$1",
            [t.org],
          ),
        });
        const before = await state();

        const second = await runAckReplay(deps, [t.org], args({ apply: true }), randomUUID());

        expect(second.exitCode).toBe(0);
        expect(second.summary.plannedReplays).toBe(0);
        expect(second.summary.applied).toEqual([]);
        expect(await state()).toEqual(before);
      });

      it("records a duplicate as already recorded, closes the row, and says so in the event", async () => {
        const t = await newTenant();
        const { claimId, submissionId } = await seedSubmission(t, t.pe, "RPL-D1");
        const eventId = `evt-${randomUUID()}`;
        await admin.query(
          `INSERT INTO commercial_acknowledgment (organization_id, provider_entity_id, claim_id, submission_id, clearinghouse_key, event_id, stage, disposition)
           VALUES ($1,$2,$3,$4,'stedi',$5,'payer','accepted')`,
          [t.org, t.pe, claimId, submissionId, eventId],
        );
        const row = await seedHeld(t, t.pe, "RPL-D1", { eventId });

        const { exitCode } = await runAckReplay(deps, [t.org], args({ apply: true }), randomUUID());

        expect(exitCode).toBe(0);
        expect((await rowState(row)).resolution).toBe("applied");
        expect(await acks(t.org)).toBe(1);
        expect((await events(t.org, "m41.claim.ack_replayed"))[0]).toMatchObject({
          outcome: "duplicate",
        });
      });

      it("judges every row again under its lock: a row resolved elsewhere, or aged since the plan, is skipped untouched", async () => {
        const { t, ids } = await scenario();
        const plan = await planAckReplayForOrg(deps, t.org, "stedi");
        expect(plan.replay).toHaveLength(3);
        // another tick resolves one row after the plan was read ...
        await admin.query(
          "UPDATE commercial_ack_quarantine SET resolved_at=now(), resolution='abandoned_aged' WHERE id=$1",
          [ids.receiptNow],
        );
        // ... and another row crosses the 45-day boundary (its submission is now old too)
        await admin.query(
          "UPDATE commercial_ack_quarantine SET created_at = now() - interval '46 days' WHERE id=$1",
          [ids.scopeChanged],
        );
        await admin.query(
          "UPDATE commercial_submission SET requested_at = now() - interval '47 days' WHERE organization_id=$1 AND control_number='RPL-R3'",
          [t.org],
        );

        const out = await applyAckReplayForOrg(deps, plan, applyOptions());

        expect(out.replayed.map((r) => r.rowId)).toEqual([ids.vendorChanged]);
        expect(Object.fromEntries(out.skipped.map((s) => [s.rowId, s.code]))).toEqual({
          [ids.receiptNow as string]: "already_resolved",
          [ids.scopeChanged as string]: "aged",
        });
        expect((await rowState(ids.scopeChanged as string)).resolved_at).toBeNull();
        expect(await events(t.org, "m41.claim.ack_replayed")).toHaveLength(1);
      });

      it("a payload the real catalog refuses rolls the whole tenant back (nothing applied, nothing resolved, no event)", async () => {
        const { t } = await scenario();
        const plan = await planAckReplayForOrg(deps, t.org, "stedi");
        const tooLong = "x".repeat(41); // the catalog allows 40 characters of operator label

        await expect(
          applyAckReplayForOrg(deps, plan, applyOptions({ operator: tooLong })),
        ).rejects.toThrow();

        expect(await unresolved(t.org)).toBe(10);
        expect(await acks(t.org)).toBe(0);
        expect(await events(t.org, "m41.claim.ack_replayed")).toHaveLength(0);
        expect(
          await n<number>(
            "SELECT count(*)::int AS n FROM commercial_claim WHERE organization_id=$1 AND state='accepted'",
            [t.org],
          ),
        ).toBe(0);
      });
    });

    describe("apply: settling a submission, partial failure, vendor guard", () => {
      it("a clearinghouse-stage replay settles an in_doubt submission; the payer answer behind it replays on the next run", async () => {
        const t = await newTenant();
        const payerId = (
          await admin.query(
            "INSERT INTO payer (kind, name) VALUES ('commercial'::payer_kind, $1) RETURNING id",
            [`Synthetic Commercial Health ${randomUUID().slice(0, 6)}`],
          )
        ).rows[0].id as string;
        const planId = (
          await admin.query(
            `INSERT INTO commercial_payer_plan (organization_id, payer_id, plan_name, claim_filing_indicator, authorization_requirement, effective_from)
             VALUES ($1,$2,'Synthetic PPO','CI','not_required','2026-01-01') RETURNING id`,
            [t.org, payerId],
          )
        ).rows[0].id as string;
        const { claimId, submissionId } = await seedSubmission(t, t.pe, "RPL-C1", {
          status: "in_doubt",
          planId,
        });
        const clearinghouseRow = await seedHeld(t, t.pe, "RPL-C1", {
          reason: "vendor_mismatch",
          event: { ...PAYER_ACCEPTED, stage: "clearinghouse" },
        });
        const payerRow = await seedHeld(t, t.pe, "RPL-C1", { reason: "no_receipt" });

        const first = await runAckReplay(deps, [t.org], args({ apply: true }), randomUUID());

        expect(first.summary.error).toBeUndefined();
        expect(first.exitCode).toBe(0);
        expect(first.summary.organizations[0]?.replay.map((r) => r.rowId)).toEqual([
          clearinghouseRow,
        ]);
        expect(
          (
            await admin.query("SELECT status, resolution FROM commercial_submission WHERE id=$1", [
              submissionId,
            ])
          ).rows[0],
        ).toEqual({ status: "sent", resolution: "acknowledgment" });
        expect(
          await n<string>("SELECT state AS n FROM commercial_claim WHERE id=$1", [claimId]),
        ).toBe("ack_pending");
        expect(await events(t.org, "m41.claim.submitted")).toHaveLength(1);
        expect((await rowState(payerRow)).resolved_at).toBeNull();

        // the payer answer became replayable meanwhile: a later run takes it, and nothing else
        const second = await runAckReplay(deps, [t.org], args({ apply: true }), randomUUID());
        expect(second.summary.applied[0]?.replayed.map((r) => r.rowId)).toEqual([payerRow]);
        expect(
          await n<string>("SELECT state AS n FROM commercial_claim WHERE id=$1", [claimId]),
        ).toBe("accepted");
        const third = await runAckReplay(deps, [t.org], args({ apply: true }), randomUUID());
        expect(third.summary.plannedReplays).toBe(0);
      });

      it("a tenant that fails rolls back alone: the tenant applied before it stays committed (exit 1, code only)", async () => {
        const a = await scenario();
        const b = await scenario();
        const failingDeps: AckReplayDeps = {
          ...deps,
          outbox: {
            publish: (tx, e) => {
              if (e.organizationId === b.t.org)
                throw new Error("injected fault with a value 123-45-6789");
              return deps.outbox.publish(tx, e);
            },
          },
        };

        const { exitCode, summary } = await runAckReplay(
          failingDeps,
          [a.t.org, b.t.org],
          args({ apply: true }),
          randomUUID(),
        );

        expect(exitCode).toBe(1);
        expect(summary.applied.map((x) => x.organizationId)).toEqual([a.t.org]);
        expect(await unresolved(a.t.org)).toBe(7);
        expect(await unresolved(b.t.org)).toBe(10);
        expect(await acks(b.t.org)).toBe(0);
        expect(summary.error).toMatch(/^Error while processing organization /);
        expect(JSON.stringify(summary)).not.toContain("123-45-6789");
      });

      it("bounds each tenant transaction: a lock timeout, a statement timeout and the run id as the correlation id", async () => {
        const { t } = await scenario();
        const seen: { lock: string; statement: string; correlation: string }[] = [];
        const probingDeps: AckReplayDeps = {
          ...deps,
          outbox: {
            publish: async (tx, e) => {
              if (e.eventName !== "m41.claim.ack_replayed") return deps.outbox.publish(tx, e);
              const r = (await tx.execute(
                sql`select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement, current_setting('app.correlation_id') as correlation`,
              )) as unknown as { rows: { lock: string; statement: string; correlation: string }[] };
              seen.push(...r.rows);
              return deps.outbox.publish(tx, e);
            },
          },
        };
        const plan = await planAckReplayForOrg(probingDeps, t.org, "stedi");
        const options = applyOptions();

        await applyAckReplayForOrg(probingDeps, plan, options);

        expect(seen).toHaveLength(3);
        for (const s of seen) {
          expect(s).toEqual({ lock: "10s", statement: "2min", correlation: options.runId });
        }
      });

      it("refuses a stream outside the allow-list at the library boundary too", async () => {
        const t = await newTenant();
        await expect(planAckReplayForOrg(deps, t.org, "claimmd" as never)).rejects.toThrow(
          "REPLAY_VENDOR_UNSUPPORTED",
        );
        const plan = await planAckReplayForOrg(deps, t.org, "stedi");
        await expect(
          applyAckReplayForOrg(deps, { ...plan, vendor: "direct_mac" as never }, applyOptions()),
        ).rejects.toThrow("REPLAY_VENDOR_UNSUPPORTED");
      });
    });

    describe("the cap and a partial plan refuse the whole run", () => {
      it("the 45-day boundary is exact: a row at the cutoff is scanned, one millisecond older is counted as aged", async () => {
        const t = await newTenant();
        const fixed = new Date("2026-12-01T00:00:00.000Z");
        const cutoffMs = fixed.getTime() - 45 * DAY_MS;
        for (const [eventId, createdMs] of [
          ["evt-edge-on", cutoffMs],
          ["evt-edge-old", cutoffMs - 1],
        ] as const) {
          await admin.query(
            `INSERT INTO commercial_ack_quarantine (organization_id, provider_entity_id, clearinghouse_key, event_id, control_number, reason, created_at)
             VALUES ($1,$2,'stedi',$3,'EDGE-1','scope_mismatch',$4)`,
            [t.org, t.pe, eventId, new Date(createdMs).toISOString()],
          );
        }

        const plan = await planAckReplayForOrg({ ...deps, now: () => fixed }, t.org, "stedi");

        expect(plan.scanned).toBe(1);
        expect(plan.blocked.map((b) => b.verdict)).toEqual(["no_event"]);
        expect(plan.excluded).toEqual({ aged: 1, foreignStream: 0 });
      });

      it("aged rows are counted, not scanned: a tenant full of them is not partial and its replayable row still applies", async () => {
        const t = await newTenant();
        await admin.query(
          `INSERT INTO commercial_ack_quarantine (organization_id, provider_entity_id, clearinghouse_key, event_id, control_number, reason, created_at)
           SELECT $1, $2, 'stedi', 'evt-old-' || g, 'OLD-' || g, 'scope_mismatch', now() - interval '60 days' FROM generate_series(1, $3::int) g`,
          [t.org, t.pe, SCAN_LIMIT + 1],
        );
        await seedSubmission(t, t.pe, "RPL-N1");
        const fresh = await seedHeld(t, t.pe, "RPL-N1");

        const dry = await runAckReplay(deps, [t.org], args(), randomUUID());
        expect(dry.summary.truncated).toBe(false);
        expect(dry.summary.plannedReplays).toBe(1);
        expect(dry.summary.organizations[0]?.counts.blocked).toEqual({ aged: SCAN_LIMIT + 1 });

        const applied = await runAckReplay(deps, [t.org], args({ apply: true }), randomUUID());
        expect(applied.exitCode).toBe(0);
        expect(applied.summary.applied[0]?.replayed.map((r) => r.rowId)).toEqual([fresh]);
        expect(await unresolved(t.org)).toBe(SCAN_LIMIT + 1);
      });

      it("--max-rows below the planned replays: refused, nothing written (exit 3); a dry run only reports it", async () => {
        const a = await scenario();
        const b = await scenario();
        const dry = await runAckReplay(
          deps,
          [a.t.org, b.t.org],
          args({ maxRows: 5 }),
          randomUUID(),
        );
        expect(dry.exitCode).toBe(0);
        expect(dry.summary.plannedReplays).toBe(6);
        expect(dry.summary.exceedsCap).toBe(true);
        expect(dry.summary.refused).toBe(false);

        const refused = await runAckReplay(
          deps,
          [a.t.org, b.t.org],
          args({ apply: true, maxRows: 5 }),
          randomUUID(),
        );

        expect(refused.exitCode).toBe(3);
        expect(refused.summary.refused).toBe(true);
        expect(refused.summary.applied).toEqual([]);
        expect(await unresolved(a.t.org)).toBe(10);
        expect(await unresolved(b.t.org)).toBe(10);
        expect(await acks(a.t.org)).toBe(0);
        expect(await events(a.t.org, "m41.claim.ack_replayed")).toHaveLength(0);

        // a cap that fits applies both tenants
        const ok = await runAckReplay(
          deps,
          [a.t.org, b.t.org],
          args({ apply: true, maxRows: 6 }),
          randomUUID(),
        );
        expect(ok.exitCode).toBe(0);
        expect(ok.summary.applied.map((x) => x.replayed.length)).toEqual([3, 3]);
      });

      it("a tenant with more held rows than one plan scans is refused (partial plan), even with a huge cap", async () => {
        const t = await newTenant();
        await admin.query(
          `INSERT INTO commercial_ack_quarantine (organization_id, provider_entity_id, clearinghouse_key, event_id, control_number, reason)
           SELECT $1, $2, 'stedi', 'evt-bulk-' || g, 'BULK-' || g, 'scope_mismatch' FROM generate_series(1, $3::int) g`,
          [t.org, t.pe, SCAN_LIMIT + 1],
        );
        const dry = await runAckReplay(deps, [t.org], args({ maxRows: 500 }), randomUUID());
        expect(dry.summary.truncated).toBe(true);
        expect(dry.summary.exceedsCap).toBe(true);

        const refused = await runAckReplay(
          deps,
          [t.org],
          args({ apply: true, maxRows: 500 }),
          randomUUID(),
        );

        expect(refused.exitCode).toBe(3);
        expect(await unresolved(t.org)).toBe(SCAN_LIMIT + 1);
      });
    });

    describe("tenant isolation (as chartwarden_app)", () => {
      it("a plan sees only its own tenant, and a plan that names another tenant's row cannot touch it", async () => {
        const a = await scenario();
        const b = await scenario();
        const planA = await planAckReplayForOrg(deps, a.t.org, "stedi");
        const planB = await planAckReplayForOrg(deps, b.t.org, "stedi");
        const idsOf = (p: typeof planA) =>
          new Set([...p.replay.map((r) => r.rowId), ...p.blocked.map((r) => r.rowId)]);
        for (const id of idsOf(planB)) expect(idsOf(planA).has(id)).toBe(false);

        // a forged plan for tenant A that lists tenant B's replayable rows
        const forged = { ...planA, replay: planB.replay };
        const out = await applyAckReplayForOrg(deps, forged, applyOptions());

        expect(out.replayed).toEqual([]);
        expect(out.skipped.every((s) => s.code === "already_resolved")).toBe(true);
        expect(await unresolved(b.t.org)).toBe(10);
        expect(await acks(b.t.org)).toBe(0);
        expect(await events(b.t.org, "m41.claim.ack_replayed")).toHaveLength(0);

        // applying A for real leaves B untouched
        await runAckReplay(deps, [a.t.org], args({ apply: true }), randomUUID());
        expect(await unresolved(b.t.org)).toBe(10);
        expect(await unresolved(a.t.org)).toBe(7);
        expect(await events(a.t.org, "m41.claim.ack_replayed")).toHaveLength(3);
      });
    });

    describe("the real command line (private database, application role)", () => {
      const run = (argv: string[], url = appUrl) =>
        spawnSync("bun", ["run", "scripts/m41-replay-held-acks.ts", ...argv], {
          cwd: REPO_ROOT,
          env: { ...process.env, DATABASE_URL: url, DATABASE_ADMIN_URL: "" },
          encoding: "utf8",
          timeout: 120_000,
        });

      it("exit codes: usage 2, dry run 0, over the cap 3, apply 0; the superuser is refused (1); output is ids and codes", async () => {
        const { t } = await scenario();
        const org = ["--org", t.org];

        expect(run(["--apply", ...org]).status).toBe(2); // no --vendor
        expect(run(["--vendor", "stedi", "--apply", ...org]).status).toBe(2); // no operator and reason

        const dry = run(["--vendor", "stedi", ...org]);
        expect(dry.status).toBe(0);
        const summary = JSON.parse(dry.stdout);
        expect(summary.mode).toBe("dry-run");
        expect(summary.plannedReplays).toBe(3);
        expect(dry.stdout).not.toMatch(/RPL-|evt-/);
        expect(await unresolved(t.org)).toBe(10);

        const apply = ["--vendor", "stedi", "--apply", "--operator", "ops-cli", "--reason"];
        const refused = run([...apply, "INC-0007", "--max-rows", "2", ...org]);
        expect(refused.status).toBe(3);
        expect(await unresolved(t.org)).toBe(10);

        const applied = run([...apply, "INC-0007", ...org]);
        expect(applied.status).toBe(0);
        expect(await unresolved(t.org)).toBe(7);
        const published = await events(t.org, "m41.claim.ack_replayed");
        expect(published).toHaveLength(3);
        expect(published[0]).toMatchObject({ operatorLabel: "ops-cli", replayReason: "INC-0007" });

        const superuser = run(["--vendor", "stedi", ...org], DB_URL);
        expect(superuser.status).toBe(1); // a superuser connection
        expect(superuser.stderr).toContain("must connect as a role that enforces RLS");
        // a non-local host without sslmode=verify-full is refused before any connection is made
        const remote = run(["--vendor", "stedi", ...org], "postgres://u:pw@db.example.test:5432/x");
        expect(remote.status).toBe(2);
        expect(remote.stderr).not.toContain("pw@");
      }, 240_000);
    });
  },
);
