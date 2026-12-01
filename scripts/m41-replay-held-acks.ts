#!/usr/bin/env bun
/**
 * ChartWarden - CW-PI-07: replay the payer acknowledgments held in `commercial_ack_quarantine` (issue #820). DRY-RUN BY DEFAULT: it
 * reports counts, row ids and codes and changes nothing.
 *
 *   bun run m41:replay-held-acks --vendor stedi [--org <uuid> ...]                          dry run (report only)
 *   bun run m41:replay-held-acks --vendor stedi --apply --operator <label> --reason <code> [--max-rows N] [--org <uuid> ...]
 *
 * What it replays with --apply: only a held row (reasons no_receipt, scope_mismatch, vendor_mismatch) from the named vendor's stream
 * that the normal acknowledgment apply accepts today: the submission is found for the same provider entity, went out through that vendor,
 * and (for a payer-stage answer) now has a recorded receipt. Everything else is reported with a blocking CODE and left exactly as it is.
 * It never contacts a clearinghouse, never deletes or abandons a row, and never touches a row older than the 45-day window (those stay
 * for the audited automatic sweep). One `m41.claim.ack_replayed` event is written per replayed row. A replayed row is never replayed
 * again; a later run finds only rows that became replayable meanwhile.
 *
 * --vendor KEY     required: the clearinghouse stream whose held rows to replay (rows of any other stream are never touched).
 * --max-rows N     (default 25, ceiling 500) the most rows ONE run may replay across all tenants. A bigger plan, or a tenant whose plan
 *                  was partial, is refused whole: nothing is written and the exit code is 3.
 * --org <uuid>     limit to a tenant (repeatable); without it every ACTIVE tenant listed through DATABASE_ADMIN_URL runs.
 * --operator, --reason   the operator's handle (letters, digits, . _ -) and a ticket id such as INC-1234, recorded on every event; both
 *                  required with --apply. A non-local database host needs sslmode=verify-full (exit 2 otherwise).
 *
 * Output is JSON on stdout: ids and codes only. Messages go to stderr.
 * Exit codes: 0 done, 1 a tenant failed (earlier tenants stay committed; re-running is safe), 2 bad usage, 3 plan refused.
 *
 * Env:   DATABASE_URL (the RLS-enforced application role: every read and write runs per tenant inside withOrgContext; a
 *        superuser/BYPASSRLS role is refused)
 *        DATABASE_ADMIN_URL (only to list tenant ids when --org is not given)
 * Procedure and apply checklist: docs/runbooks/m41-ack-quarantine-replay.md
 */
import { randomUUID } from "node:crypto";
import { createDbClient, schema } from "@chartwarden/db";
import { eq } from "drizzle-orm";
import {
  buildBootOutboxCatalog,
  buildTxOutboxPublisher,
} from "../apps/backend/src/bootstrap/outbox-persister";
import { M41_OUTBOX_EVENTS } from "../apps/backend/src/modules/41-billing-commercial/events-by-m41";
import {
  assertRlsEnforcedRole,
  connectionProblem,
  parseRunArgs,
  runAckReplay,
} from "./lib/ack-replay-run";

const RLS_REFUSAL = "DATABASE_URL must connect as a role that enforces RLS";

const USAGE_EXIT = 2;
const FAILURE_EXIT = 1;

async function main(): Promise<number> {
  const parsed = parseRunArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`m41-replay-held-acks: ${parsed.message}`);
    return USAGE_EXIT;
  }
  const { args } = parsed;
  const appUrl = process.env.DATABASE_URL;
  if (!appUrl) {
    console.error("DATABASE_URL must be set (the RLS-enforced application role)");
    return USAGE_EXIT;
  }
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!args.orgIds && !adminUrl) {
    console.error("pass --org <uuid> (repeatable), or set DATABASE_ADMIN_URL to list every tenant");
    return USAGE_EXIT;
  }

  const problem = connectionProblem(process.env);
  if (problem) {
    console.error(`m41-replay-held-acks: ${problem}`);
    return USAGE_EXIT;
  }

  const app = createDbClient({ connectionString: appUrl });
  // the privileged client exists only to list tenant ids when --org is not given
  const admin = !args.orgIds && adminUrl ? createDbClient({ connectionString: adminUrl }) : null;
  try {
    await assertRlsEnforcedRole(app.db);
    const orgIds =
      args.orgIds ??
      (
        await (admin as NonNullable<typeof admin>).db
          .select({ id: schema.organizations.id })
          .from(schema.organizations)
          .where(eq(schema.organizations.status, "active"))
          .orderBy(schema.organizations.id)
      ).map((row) => row.id);
    // the REAL catalog-validating publisher: an event whose payload does not validate throws and rolls its tenant back
    const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M41_OUTBOX_EVENTS]));
    const deps = {
      db: app.db,
      outbox: {
        publish: (
          tx: Parameters<typeof publisher.publish>[0],
          e: Omit<Parameters<typeof publisher.publish>[1], "callerModule">,
        ) => publisher.publish(tx, { ...e, callerModule: "m41" }),
      },
    };
    const { exitCode, summary } = await runAckReplay(
      deps as Parameters<typeof runAckReplay>[0],
      orgIds,
      args,
      randomUUID(),
    );
    console.log(JSON.stringify(summary, null, 2));
    if (summary.refused) {
      console.error(
        `REFUSED: ${summary.truncated ? "a tenant's plan was partial" : `the plan replays ${summary.plannedReplays} row(s), more than --max-rows ${summary.maxRows}`}. Nothing further was written. Review the dry-run report, narrow with --org or raise --max-rows deliberately.`,
      );
    } else if (summary.error) {
      console.error(
        `FAILED: ${summary.error}. Tenants applied before it stay committed; re-running is safe.`,
      );
    } else if (!args.apply && summary.exceedsCap) {
      console.error(
        `NOTE: --apply would be refused under --max-rows ${summary.maxRows} (${summary.plannedReplays} planned${summary.truncated ? ", partial plan" : ""}).`,
      );
    }
    return exitCode;
  } catch (error) {
    // the RLS refusal is our own fixed text; any other failure is named by its class only (a driver message can echo values)
    const refused = error instanceof Error && error.message.startsWith(RLS_REFUSAL);
    console.error(
      `m41-replay-held-acks failed: ${refused ? RLS_REFUSAL : error instanceof Error ? error.name : "error"}`,
    );
    return FAILURE_EXIT;
  } finally {
    await app.close();
    await admin?.close();
  }
}

process.exitCode = await main();
