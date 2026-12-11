#!/usr/bin/env bun
import { createDbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
/**
 * ChartWarden — re-seal ONE tenant's idle Medicaid trading-partner credential secrets under the M34 ring DEK
 * (M24 §8.7, ADR-0117, ops runbook §8.3.3 "M24 credentials: operator steps").
 *
 * OPERATOR TOOL. Never run in CI, never scheduled. Read the runbook first: a real run is REFUSED unless
 * M24_CREDENTIAL_SEAL_SCHEME=ring is set in this shell (the deployment must already write the ring format), and unless
 * M24_CREDENTIAL_BACKFILL_ESCROW_DRILL_CONFIRMED=true (waived only when NODE_ENV is development or test: a host shell usually has no
 * NODE_ENV, so it is required there), which you set only after the M34_TENANT_KEK escrow restore drill has passed and is on record.
 * A dry run and a check are always allowed.
 *
 *   bun run m24:credential-backfill -- --org <organization-uuid> [--dry-run | --check] [--batch 100] [--max-rows 5000]
 *                                      [--pause-ms 250] [--deadline-sec 600]
 *
 *   --check     read-only: the number of credential cells per column, format (ring / legacy / placeholder) and DEK version, for
 *               this tenant. Needs only DATABASE_URL. No value, no ciphertext.
 *   --dry-run   opens every stale value, seals it under the active DEK and reads it back, then counts it (wouldMigrate) and
 *               writes NOTHING. Needs the key ring.
 *   (neither)   the real run.
 *
 * Needs DATABASE_URL (the tenant role), DATABASE_PLATFORM_URL (reads tenant_key_ring), M34_TENANT_KEK (+ _RETIRED) and
 * M24_CREDENTIAL_ENCRYPTION_KEY (the legacy key that still opens the old rows). It is safe to stop and re-run: it resumes.
 * Prints a JSON report of counts (never a credential). Exit 1 if any value failed to move (could not be opened, or the ring
 * could not supply the key); the run is `complete` only when no cell is left outside the active DEK version.
 */
import {
  createPlatformKekAdapter,
  loadPlatformKekRing,
} from "../apps/backend/src/bootstrap/tenant-kek";
import { buildCredentialCipherPort } from "../apps/backend/src/modules/24-billing-medicaid/credential-cipher";
import {
  CredentialBackfillError,
  CredentialBackfillRefusedError,
  assertCredentialBackfillAllowed,
  backfillCredentialsForOrg,
  countCredentialFormats,
} from "../apps/backend/src/modules/24-billing-medicaid/jobs/credential-backfill";
import { buildKeyProvider } from "../apps/backend/src/modules/34-saas-tenant-platform/seam-registration";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLATFORM_ACTOR = "m24-credential-backfill";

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
    const cells = await countCredentialFormats(tenant.db, org);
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
    const deadlineSec = intFlag("deadline-sec");
    const report = await backfillCredentialsForOrg(
      // `scheme: "ring"` is what a re-seal targets; the gate is about the DEPLOYMENT's scheme, read from this shell's env.
      { db: tenant.db, cipher: buildCredentialCipherPort({ keys, scheme: "ring" }) },
      org,
      {
        dryRun,
        env,
        batchSize: intFlag("batch"),
        maxRows: intFlag("max-rows"),
        pauseMs: intFlag("pause-ms"),
        deadlineMs: deadlineSec === undefined ? undefined : deadlineSec * 1000,
        onBatch: (p) =>
          console.error(`batch: scanned ${p.scanned} rows, migrated ${p.migrated} cells`),
      },
    );
    console.log(JSON.stringify(report, null, 2));
    return report.counts.failedKeyUnavailable > 0 || report.counts.failedUnreadable > 0 ? 1 : 0;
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
  assertCredentialBackfillAllowed(process.env, dryRun);
  return run(org, dryRun, process.env);
}

try {
  process.exit(await main());
} catch (err) {
  // This module's own errors are built to carry no value: a refusal, a SQLSTATE, a public DEK-version label. Anything else (a
  // configuration loader's message, a driver error) is printed with every key-length token masked, because a mistyped
  // M34_TENANT_KEK can be echoed back by its loader.
  console.error(
    err instanceof CredentialBackfillRefusedError || err instanceof CredentialBackfillError
      ? err.message
      : `backfill failed: ${maskKeyLikeTokens(err instanceof Error ? err.message : String(err))}`,
  );
  process.exit(1);
}
