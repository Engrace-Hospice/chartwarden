#!/usr/bin/env bun
import { createDbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
/**
 * ChartWarden — re-seal ONE tenant's idle M23 stored secrets (the MAC-portal client secret and the clearinghouse account key) under
 * the M34 ring DEK (ADR-0117, ops runbook §8.3.3 "M23 secrets: operator steps").
 *
 * OPERATOR TOOL. Never run in CI, never scheduled. Read the runbook first: a real run is REFUSED unless
 * M23_SECRET_SEAL_SCHEME=ring is set in this shell (the fleet's own setting is checked in the boot log, runbook step 3), and unless
 * M23_SECRET_BACKFILL_ESCROW_DRILL_CONFIRMED=true (waived only when NODE_ENV is development or test: a host shell usually has no
 * NODE_ENV, so it is required there), which you set only after the M34_TENANT_KEK escrow restore drill has passed and is on record.
 * A dry run and a check are always allowed.
 *
 *   bun run m23:secret-backfill -- --org <organization-uuid> [--dry-run | --check] [--batch 100] [--max-rows 5000]
 *                                  [--pause-ms 250] [--deadline-sec 600]
 *
 *   --check     read-only: the number of stored secrets per kind, format (ring / legacy / shredded) and DEK version, for this
 *               tenant. Needs only DATABASE_URL. No value, no ciphertext.
 *   --dry-run   opens every stale value, seals it under the active DEK and reads it back, then counts it (wouldMigrate) and
 *               writes NOTHING. Needs the key ring.
 *   (neither)   the real run.
 *
 * Needs DATABASE_URL (the tenant role), DATABASE_PLATFORM_URL (reads tenant_key_ring), M34_TENANT_KEK (+ _RETIRED) and
 * M24_CREDENTIAL_ENCRYPTION_KEY (the legacy master key that still opens the old values). It is safe to stop and re-run: it resumes.
 * Prints a JSON report of counts (never a secret). Exit 1 if any value failed to move (could not be opened, or the ring could not
 * supply the key); the run is `complete` only when nothing is left outside the active DEK version.
 */
import {
  createPlatformKekAdapter,
  loadPlatformKekRing,
} from "../apps/backend/src/bootstrap/tenant-kek";
import {
  SecretBackfillError,
  SecretBackfillRefusedError,
  assertSecretBackfillAllowed,
  backfillSecretsForOrg,
  countSecretFormats,
} from "../apps/backend/src/modules/23-billing-medicare/jobs/secret-backfill";
import {
  MAC_SECRET_KEK_ENV,
  buildMacSecretCipher,
  loadMacSecretKek,
} from "../apps/backend/src/modules/23-billing-medicare/routes/secret-cipher";
import { buildClearinghouseSecretCipher } from "../apps/backend/src/modules/23-billing-medicare/tenant-clearinghouse/secret-cipher";
import { buildKeyProvider } from "../apps/backend/src/modules/34-saas-tenant-platform/seam-registration";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLATFORM_ACTOR = "m23-secret-backfill";

/** Any run of 32 or more base64/base64url characters (a 32-byte key is 43 or more) is replaced, wherever it sits in a message. */
function maskKeyLikeTokens(message: string): string {
  return message.replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, "<masked>");
}

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function intFlag(name: string): number | undefined {
  const raw = flag(name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a non-negative integer`);
  return n;
}

async function check(org: string, databaseUrl: string): Promise<number> {
  const tenant = createDbClient({ connectionString: databaseUrl });
  try {
    const cells = await countSecretFormats(tenant.db, org);
    console.log(JSON.stringify({ organizationId: org, cells }, null, 2));
    return 0;
  } finally {
    await tenant.close();
  }
}

async function run(org: string, dryRun: boolean, env: NodeJS.ProcessEnv): Promise<number> {
  const { DATABASE_URL, DATABASE_PLATFORM_URL } = env;
  if (!DATABASE_URL || !DATABASE_PLATFORM_URL) {
    console.error("DATABASE_URL and DATABASE_PLATFORM_URL are required");
    return 1;
  }
  const kekRing = loadPlatformKekRing();
  if (!kekRing) {
    console.error("M34_TENANT_KEK is required (the platform KEK that unwraps the tenant ring DEK)");
    return 1;
  }
  const tenant = createDbClient({ connectionString: DATABASE_URL });
  const platform = createDbClient({ connectionString: DATABASE_PLATFORM_URL });
  try {
    const keys = buildKeyProvider({
      kekUnwrap: createPlatformKekAdapter(kekRing),
      runInKeyRingContext: (orgId, fn) =>
        withOrgContext(platform.db, { organizationId: orgId, userId: PLATFORM_ACTOR }, fn),
    });
    // The legacy master key opens the values not yet moved; without it a legacy value is reported unreadable, never skipped.
    const kek = loadMacSecretKek(env[MAC_SECRET_KEK_ENV]);
    // `scheme: "ring"` is what a re-seal targets; the gate is about the DEPLOYMENT's scheme, read from this shell's env.
    const options = { scheme: "ring", keys } as const;
    const deadlineSec = intFlag("deadline-sec");
    const report = await backfillSecretsForOrg(
      {
        db: tenant.db,
        ciphers: {
          mac: buildMacSecretCipher(kek, options),
          clearinghouse: buildClearinghouseSecretCipher(kek, [], options),
        },
      },
      org,
      {
        dryRun,
        env,
        batchSize: intFlag("batch"),
        maxRows: intFlag("max-rows"),
        pauseMs: intFlag("pause-ms"),
        deadlineMs: deadlineSec === undefined ? undefined : deadlineSec * 1000,
        onBatch: (p) =>
          console.error(
            `batch: ${p.kind} scanned ${p.scanned} rows, migrated ${p.migrated} values`,
          ),
      },
    );
    console.log(JSON.stringify(report, null, 2));
    const failed = Object.values(report.counts).some(
      (c) => c.failedKeyUnavailable > 0 || c.failedUnreadable > 0,
    );
    return failed ? 1 : 0;
  } finally {
    await tenant.close();
    await platform.close();
  }
}

async function main(): Promise<number> {
  const org = flag("org");
  if (!org || !UUID.test(org)) {
    console.error("--org <organization-uuid> is required (one tenant per run)");
    return 1;
  }
  if (process.argv.includes("--check")) {
    if (!process.env.DATABASE_URL) {
      console.error("DATABASE_URL is required");
      return 1;
    }
    return check(org, process.env.DATABASE_URL);
  }
  const dryRun = process.argv.includes("--dry-run");
  assertSecretBackfillAllowed(process.env, dryRun);
  return run(org, dryRun, process.env);
}

try {
  process.exit(await main());
} catch (err) {
  // This module's own errors are built to carry no value: a refusal, a SQLSTATE. Anything else (a configuration loader's message, a
  // driver error) is printed with every key-length token masked, because a mistyped M34_TENANT_KEK can be echoed back by its loader.
  console.error(
    err instanceof SecretBackfillRefusedError || err instanceof SecretBackfillError
      ? err.message
      : `backfill failed: ${maskKeyLikeTokens(err instanceof Error ? err.message : String(err))}`,
  );
  process.exit(1);
}
