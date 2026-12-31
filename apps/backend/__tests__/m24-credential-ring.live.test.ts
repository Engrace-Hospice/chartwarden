/**
 * ADR-0117 — M24 trading-partner credentials on the M34 wrapped-DEK ring, LIVE Postgres as the NOBYPASSRLS `chartwarden_app`.
 *
 * Proves, over a real tenant_key_ring + the real M34 TenantKeyProvider (not a stub):
 *   - the production write path under `ring` seals a submitted secret under the tenant DEK, bound to the row it is saved in, and
 *     the resolver reads it back; under `legacy` (the default) it still writes the legacy format and the ring reader opens it;
 *   - the lazy re-seal on a credential save that leaves the secrets alone, and that it loses a race instead of overwriting;
 *   - the backfill: dry run writes nothing, resumable after a stop, idempotent, tenant-scoped (org A's run never touches org
 *     B, and the app role cannot update B's rows from A's context), a concurrent save is not lost, an unreadable value is
 *     reported and left alone, and the audit trail holds ids and counts only;
 *   - the rotation rehearsal: v1 -> v2, old rows still open, the backfill moves them to v2, and once the old DEK version is
 *     dropped a row still under it fails closed with a refusal that names only the public DEK version;
 *   - the read-only counts SQL the runbook carries;
 *   - nothing this suite captured on the console or in the audit trail contains a secret or a stored value.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m24:credential-ring:live
 * Use a PRIVATE container (the suite DROPs ROLEs); never the shared cluster.
 */
import { Buffer } from "node:buffer";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type DbClient, createDbClient } from "@chartwarden/db";
import { __resetModule34SeamsForTest } from "@chartwarden/saas-tenant-platform";
import { systemOrgContext, withOrgContext } from "@chartwarden/tenancy";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_KEK_ENV,
  createPlatformKekAdapter,
  loadPlatformKekRing,
} from "../src/bootstrap/tenant-kek";
import { m34PlatformBypassAuditor } from "../src/index";
import {
  CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL,
  CredentialBackfillRefusedError,
  type CredentialCipherPort,
  type CredentialColumn,
  CredentialKeyUnavailableError,
  type CredentialResealEvent,
  CredentialUnreadableError,
  backfillCredentialsForOrg,
  buildCredentialCipherPort,
  buildDrizzleM24WriteService,
  buildDrizzleStateChannelCredentialResolver,
  countCredentialFormats,
  lazyCredentialKeys,
} from "../src/modules/24-billing-medicaid/index";
import {
  getTenantKeyProvider,
  registerLiveM34Seams,
  validateModule34Seams,
} from "../src/modules/34-saas-tenant-platform/index";
import { appRoleConnectionString, dropLiveRoles, resetPublicSchema } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const KEK = randomBytes(32);
const PLATFORM_KEK = "kek-1:Y2ktdGVuYW50LWtlay10ZXN0LTAxMjM0NTY3ODlhYmM=";
// NODE_ENV=test is what waives the escrow-drill confirmation (the gate fails closed on anything else); the gate itself is held by
// m24-credential-backfill-gate.test.ts.
const RING_ENV = { M24_CREDENTIAL_SEAL_SCHEME: "ring", NODE_ENV: "test" } as const;
// A (everything), B (isolation: must never change), C (rotation + backfill), D (old DEK dropped before its rows moved).
const ORGS = {
  A: "11111111-1111-4111-8111-1111111124a1",
  B: "22222222-2222-4222-8222-2222222224b2",
  C: "33333333-3333-4333-8333-3333333324c3",
  D: "44444444-4444-4444-8444-4444444424d4",
} as const;
type OrgKey = keyof typeof ORGS;
const TABLE = "state_medicaid_trading_partner_credential";

interface Cells {
  readonly id: string;
  readonly client_secret_cipher: string | null;
  readonly sftp_key_cipher: string | null;
  readonly additional_config_cipher: string | null;
}

describe.skipIf(!DB_URL)("ADR-0117 — M24 credentials on the M34 ring — LIVE Postgres", () => {
  let admin: Client;
  let handle: { db: DbClient; close: () => Promise<void> };
  let platformHandle: { db: DbClient; close: () => Promise<void> };
  let kekAdapter: ReturnType<typeof createPlatformKekAdapter>;
  let legacyCipher: CredentialCipherPort;
  let ringCipher: CredentialCipherPort;
  let legacySvc: ReturnType<typeof buildDrizzleM24WriteService>;
  let ringSvc: ReturnType<typeof buildDrizzleM24WriteService>;
  const accountOf: Record<string, string> = {};
  const providerOf: Record<string, string> = {};
  const userOf: Record<string, string> = {};
  const events: CredentialResealEvent[] = [];
  /** Every synthetic plaintext and every stored value this suite has seen: none may appear in a log or an audit row. */
  const secretsSeen = new Set<string>();
  const consoleLines: string[] = [];

  const org = (key: OrgKey) => ORGS[key];
  const synthetic = (label: string) => {
    const value = `synthetic-${label}-${randomUUID()}`;
    secretsSeen.add(value);
    return value;
  };
  const slot = (organizationId: string, rowId: string, column: CredentialColumn) =>
    ({ organizationId, rowId, column }) as const;
  const actorOf = (key: OrgKey) => ({
    organizationId: org(key),
    userId: userOf[key] as string,
    roles: [] as string[],
  });

  async function applyMigrations() {
    const strip = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      let text = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (strip) {
        text = text.replace(/^.*EXTENSION IF NOT EXISTS "?vector"?.*$/gm, "-- (vector stripped)");
        text = text.replace(/\bvector\(\d+\)/g, "text");
        text = text.replace(/^.*USING hnsw \(.*$/gm, "-- (hnsw stripped)");
      }
      await admin.query(text);
    }
  }

  async function seedOrg(key: OrgKey, npi: string) {
    const id = org(key);
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
      [id, `adr0117-${key.toLowerCase()}`],
    );
    accountOf[key] = (
      await admin.query(
        `INSERT INTO tenant_account (organization_id, legal_business_name, billing_contact_email, breach_notification_email)
         VALUES ($1,$2,'b@adr0117.example','x@adr0117.example') RETURNING id`,
        [id, `adr0117 ${key} LLC`],
      )
    ).rows[0].id as string;
    const wrapped = await kekAdapter.mintAndWrapDek({ organizationId: id });
    await platformHandle.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('app.dek_kek_wrapped_ciphertext_b64', ${wrapped.wrappedCiphertextB64}, true), set_config('app.dek_kek_id', ${wrapped.kekId}, true)`,
      );
      await tx.execute(sql`SELECT m34_provision_tenant_key_ring(${accountOf[key]})`);
    });
    userOf[key] = (
      await admin.query(`INSERT INTO "user" (email, name) VALUES ($1,$1) RETURNING id`, [
        `${key.toLowerCase()}@adr0117.test`,
      ])
    ).rows[0].id as string;
    await admin.query(
      "INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active')",
      [userOf[key], id],
    );
    providerOf[key] = (
      await admin.query(
        `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
         VALUES ($1,$2,'PE',$3,'enc','0930') RETURNING id`,
        [id, npi.slice(-6), npi],
      )
    ).rows[0].id as string;
  }

  /** Insert one credential row as the superuser, its secrets sealed by `cipher` (the legacy cipher gives a pre-ring row). */
  async function seedRow(
    key: OrgKey,
    state: string,
    secrets: { client?: string | null; sftp?: string | null; rawClient?: string },
    cipher: CredentialCipherPort = legacyCipher,
  ): Promise<string> {
    const id = randomUUID();
    const seal = async (column: CredentialColumn, plain: string | null | undefined) =>
      plain == null ? null : await cipher.seal(slot(org(key), id, column), plain);
    const client = secrets.rawClient ?? (await seal("client_secret_cipher", secrets.client));
    const sftp = await seal("sftp_key_cipher", secrets.sftp);
    for (const cell of [client, sftp]) if (cell) secretsSeen.add(cell);
    await admin.query(
      `INSERT INTO ${TABLE}
         (id, organization_id, provider_entity_id, service_state, channel, trading_partner_id, client_id,
          client_secret_cipher, sftp_key_cipher, active_from, created_by_membership_id, updated_by_membership_id)
       VALUES ($1,$2,$3,$4,'direct_mmis','TP-1','client-1',$5,$6, now() - interval '1 day', $7, $7)`,
      [id, org(key), providerOf[key], state, client, sftp, userOf[key]],
    );
    return id;
  }

  async function cellsOf(key: OrgKey): Promise<Cells[]> {
    const rows = (
      await admin.query(
        `SELECT id, client_secret_cipher, sftp_key_cipher, additional_config_cipher FROM ${TABLE} WHERE organization_id=$1 ORDER BY id`,
        [org(key)],
      )
    ).rows as Cells[];
    for (const r of rows) {
      for (const cell of [r.client_secret_cipher, r.sftp_key_cipher, r.additional_config_cipher]) {
        if (cell) secretsSeen.add(cell);
      }
    }
    return rows;
  }
  const cellOf = async (id: string, column: CredentialColumn): Promise<string | null> =>
    (await admin.query(`SELECT ${column} AS v FROM ${TABLE} WHERE id=$1`, [id])).rows[0].v as
      | string
      | null;

  async function rotateRing(key: OrgKey) {
    const old = (
      await admin.query(
        `SELECT encode(current_dek_kek_wrapped_ciphertext,'base64') AS w, current_dek_kek_id AS k,
                current_dek_version AS v, prior_dek_versions AS p
           FROM tenant_key_ring WHERE organization_id=$1`,
        [org(key)],
      )
    ).rows[0] as { w: string; k: string; v: string; p: unknown[] | null };
    const next = await kekAdapter.mintAndWrapDek({ organizationId: org(key) });
    const nextVersion = `v${Number(old.v.slice(1)) + 1}`;
    const prior = [
      ...(old.p ?? []),
      {
        version: old.v,
        kekWrappedCiphertext: old.w,
        kekId: old.k,
        rotatedAt: new Date().toISOString(),
      },
    ];
    await admin.query(
      `UPDATE tenant_key_ring SET current_dek_version=$5, current_dek_kek_wrapped_ciphertext=decode($2,'base64'),
         current_dek_kek_id=$3, prior_dek_versions=$4::jsonb, dek_last_rotated_at=now() WHERE organization_id=$1`,
      [org(key), next.wrappedCiphertextB64, next.kekId, JSON.stringify(prior), nextVersion],
    );
  }
  const dropPriorDeks = (key: OrgKey) =>
    admin.query(
      "UPDATE tenant_key_ring SET prior_dek_versions='[]'::jsonb WHERE organization_id=$1",
      [org(key)],
    );

  const backfill = (key: OrgKey, opts: Parameters<typeof backfillCredentialsForOrg>[2] = {}) =>
    backfillCredentialsForOrg({ db: handle.db, cipher: ringCipher }, org(key), {
      env: RING_ENV,
      pauseMs: 0,
      ...opts,
    });
  const resolverFor = (cipher: CredentialCipherPort, key: OrgKey, state: string) =>
    withOrgContext(handle.db, systemOrgContext(org(key)), (tx) =>
      buildDrizzleStateChannelCredentialResolver(cipher).resolve(tx as never, {
        organizationId: org(key),
        providerEntityId: providerOf[key] as string,
        serviceState: state,
      }),
    );
  const credentialInput = (key: OrgKey, state: string, extra: object = {}) => ({
    providerEntityId: providerOf[key] as string,
    serviceState: state,
    channel: "direct_mmis" as const,
    tradingPartnerId: "TP-1",
    activeFrom: new Date(Date.now() - 86_400_000).toISOString(),
    ...extra,
  });
  const opensTo = async (key: OrgKey, id: string, column: CredentialColumn, plain: string) =>
    expect(
      await ringCipher.open(slot(org(key), id, column), (await cellOf(id, column)) as string),
    ).toBe(plain);
  const formatsOf = async (key: OrgKey) =>
    new Set(
      (await admin.query(CREDENTIAL_FORMAT_COUNT_FOR_ORG_SQL, [org(key)])).rows.map(
        (r) => `${r.format}:${r.dek_version ?? "-"}`,
      ),
    );

  beforeAll(async () => {
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleLines.push(
          args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "),
        );
      });
    }
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetPublicSchema(admin); // drops and recreates `public`
    await dropLiveRoles(admin);
    await applyMigrations();
    handle = createDbClient({
      connectionString: await appRoleConnectionString(admin, DB_URL as string),
    });
    await admin.query("ALTER ROLE chartwarden_admin LOGIN BYPASSRLS PASSWORD 'adr0117_platform'");
    // The platform login's audited entry (migration 0187 grants the writer to chartwarden_app only).
    await admin.query(
      "GRANT EXECUTE ON FUNCTION audit_writer_insert_platform_event(text, text, uuid, text, text, text, jsonb, text) TO chartwarden_admin",
    );
    const platformUrl = new URL(DB_URL as string);
    platformUrl.username = "chartwarden_admin";
    platformUrl.password = "adr0117_platform";
    platformHandle = createDbClient({ connectionString: platformUrl.toString() });

    const ring = loadPlatformKekRing({ [ACTIVE_KEK_ENV]: PLATFORM_KEK } as NodeJS.ProcessEnv);
    if (!ring) throw new Error("expected a KEK ring");
    kekAdapter = createPlatformKekAdapter(ring);
    await seedOrg("A", "1234500001");
    await seedOrg("B", "1234500002");
    await seedOrg("C", "1234500003");
    await seedOrg("D", "1234500004");

    __resetModule34SeamsForTest();
    registerLiveM34Seams({
      db: handle.db,
      auditBypass: m34PlatformBypassAuditor,
      kekUnwrap: kekAdapter,
      keyRingDb: platformHandle.db,
    });
    validateModule34Seams();
    const keys = lazyCredentialKeys(() => getTenantKeyProvider());
    legacyCipher = buildCredentialCipherPort({ kek: KEK, keys, scheme: "legacy" });
    ringCipher = buildCredentialCipherPort({
      kek: KEK,
      keys,
      scheme: "ring",
      report: (event) => events.push(event),
    });
    legacySvc = buildDrizzleM24WriteService(handle.db, undefined, legacyCipher);
    ringSvc = buildDrizzleM24WriteService(handle.db, undefined, ringCipher);
  }, 300_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await handle?.close();
    await platformHandle?.close();
    await admin?.end();
    __resetModule34SeamsForTest();
  });

  it("ring scheme: a credential saved through the production write path is sealed under the tenant DEK, bound to its row, and read back", async () => {
    // Arrange
    const clientSecret = synthetic("client");
    const sftpKey = synthetic("sftp");

    // Act
    const { id } = await ringSvc.upsertCredential(
      actorOf("A"),
      credentialInput("A", "OR", { clientSecret, sftpKey }),
    );

    // Assert
    const row = (await cellsOf("A")).find((r) => r.id === id);
    expect(row?.client_secret_cipher).toMatch(/^v1:g[A-Za-z0-9+/]+=*$/);
    expect(row?.sftp_key_cipher).toMatch(/^v1:g[A-Za-z0-9+/]+=*$/);
    expect(row?.client_secret_cipher).not.toContain(clientSecret);
    const resolved = await resolverFor(ringCipher, "A", "OR");
    expect(resolved?.clientSecret).toBe(clientSecret);
    expect(resolved?.sftpKey).toBe(sftpKey);
    // bound to the row: the same value copied into another row of the same tenant does not open
    const other = await seedRow("A", "WA", { client: synthetic("other") });
    await admin.query(`UPDATE ${TABLE} SET client_secret_cipher=$1 WHERE id=$2`, [
      row?.client_secret_cipher,
      other,
    ]);
    await expect(resolverFor(ringCipher, "A", "WA")).rejects.toBeInstanceOf(
      CredentialUnreadableError,
    );
    await admin.query(`DELETE FROM ${TABLE} WHERE id=$1`, [other]);
  });

  it("legacy scheme (the default) keeps writing the legacy format, and the ring reader opens it", async () => {
    const clientSecret = synthetic("legacy-client");

    const { id } = await legacySvc.upsertCredential(
      actorOf("A"),
      credentialInput("A", "ID", { clientSecret }),
    );

    const stored = (await cellOf(id, "client_secret_cipher")) as string;
    expect(stored).toMatch(/^A[Q-Za-f][A-Za-z0-9+/]*=*$/);
    expect(stored).not.toContain(":");
    await opensTo("A", id, "client_secret_cipher", clientSecret);
  });

  it("lazy re-seal: saving a credential without resubmitting its secrets moves them onto the ring; the legacy scheme never moves them back", async () => {
    const client = synthetic("lazy-client");
    const sftp = synthetic("lazy-sftp");
    const id = await seedRow("A", "NV", { client, sftp });
    events.length = 0;

    await ringSvc.upsertCredential(
      actorOf("A"),
      credentialInput("A", "NV", { portalUrl: "https://example.test/portal" }),
    );

    expect(await cellOf(id, "client_secret_cipher")).toMatch(/^v1:g/);
    expect(await cellOf(id, "sftp_key_cipher")).toMatch(/^v1:g/);
    await opensTo("A", id, "client_secret_cipher", client);
    await opensTo("A", id, "sftp_key_cipher", sftp);
    expect(events).toEqual([
      { outcome: "resealed", column: "client_secret_cipher" },
      { outcome: "resealed", column: "sftp_key_cipher" },
    ]);
    const ringValue = await cellOf(id, "client_secret_cipher");
    await legacySvc.upsertCredential(actorOf("A"), credentialInput("A", "NV"));
    expect(await cellOf(id, "client_secret_cipher")).toBe(ringValue);
  });

  it("lazy re-seal loses a race instead of overwriting: a save that lands between the read and the write keeps its value", async () => {
    const concurrent = synthetic("race-concurrent");
    const id = await seedRow("A", "MT", { client: synthetic("race-original") });
    const concurrentCell = await legacyCipher.seal(
      slot(org("A"), id, "client_secret_cipher"),
      concurrent,
    );
    secretsSeen.add(concurrentCell);
    const racingEvents: CredentialResealEvent[] = [];
    const racing: CredentialCipherPort = {
      ...ringCipher,
      report: (event) => racingEvents.push(event),
      async reseal(s, stored) {
        const moved = await ringCipher.reseal(s, stored);
        await admin.query(`UPDATE ${TABLE} SET client_secret_cipher=$1 WHERE id=$2`, [
          concurrentCell,
          id,
        ]);
        return moved;
      },
    };

    await buildDrizzleM24WriteService(handle.db, undefined, racing).upsertCredential(
      actorOf("A"),
      credentialInput("A", "MT"),
    );

    expect(await cellOf(id, "client_secret_cipher")).toBe(concurrentCell);
    expect(racingEvents).toEqual([{ outcome: "conflict", column: "client_secret_cipher" }]);
    await opensTo("A", id, "client_secret_cipher", concurrent);
  });

  it("ring scheme for a tenant without a usable ring fails closed (503), never falling back to the legacy format", async () => {
    const noRing = buildDrizzleM24WriteService(
      handle.db,
      undefined,
      buildCredentialCipherPort({ kek: KEK, scheme: "ring" }),
    );

    await expect(
      noRing.upsertCredential(
        actorOf("A"),
        credentialInput("A", "UT", { clientSecret: synthetic("no-ring") }),
      ),
    ).rejects.toMatchObject({ code: "CREDENTIAL_KEY_UNAVAILABLE", statusCode: 503 });
    const saved = await admin.query(
      `SELECT 1 FROM ${TABLE} WHERE organization_id=$1 AND service_state='UT'`,
      [org("A")],
    );
    expect(saved.rowCount).toBe(0);
  });

  describe("the backfill", () => {
    const plain = new Map<string, { client?: string; sftp?: string }>();
    let beforeB: Cells[];

    it("a tenant with no credential rows has nothing to move: the run is complete at once, in a dry run and for real", async () => {
      const dry = await backfill("D", { dryRun: true });
      const real = await backfill("D");

      for (const report of [dry, real]) {
        expect(report.counts).toEqual({
          scanned: 0,
          migrated: 0,
          wouldMigrate: 0,
          skippedConcurrent: 0,
          failedKeyUnavailable: 0,
          failedUnreadable: 0,
        });
      }
      expect(dry.complete).toBe(false); // a dry run never claims completion
      expect(real.complete).toBe(true);
      expect(real.activeKeyId).toBe("v1");
    });

    it("refuses a real run while the deployment scheme is not ring, and writes nothing", async () => {
      const before = await cellsOf("A");

      await expect(backfill("A", { env: {} })).rejects.toBeInstanceOf(
        CredentialBackfillRefusedError,
      );
      await expect(
        backfill("A", { env: { M24_CREDENTIAL_SEAL_SCHEME: "legacy" } }),
      ).rejects.toBeInstanceOf(CredentialBackfillRefusedError);

      expect(await cellsOf("A")).toEqual(before);
    });

    it("dry run counts what it would move and writes nothing, to org A or to org B", async () => {
      const specs: Array<[string, { client?: string; sftp?: string }]> = [
        ["CA", { client: synthetic("bf-client-1"), sftp: synthetic("bf-sftp-1") }],
        ["WY", { client: synthetic("bf-client-2") }],
        ["AZ", { sftp: synthetic("bf-sftp-3") }],
        ["NM", {}],
      ];
      for (const [state, secrets] of specs) plain.set(await seedRow("A", state, secrets), secrets);
      await seedRow("B", "OR", { client: synthetic("b-client"), sftp: synthetic("b-sftp") });
      await seedRow("B", "WA", { client: synthetic("b-client-2") });
      beforeB = await cellsOf("B");
      const beforeA = await cellsOf("A");
      const legacyCells = beforeA
        .flatMap((r) => [r.client_secret_cipher, r.sftp_key_cipher])
        .filter((cell) => cell !== null && !cell.includes(":")).length;

      const report = await backfill("A", { dryRun: true, env: {} });

      expect(report.dryRun).toBe(true);
      expect(report.counts.wouldMigrate).toBe(legacyCells);
      expect(report.counts.migrated).toBe(0);
      expect(report.complete).toBe(false);
      expect(await cellsOf("A")).toEqual(beforeA);
      expect(await cellsOf("B")).toEqual(beforeB);
      const audited = await admin.query(
        "SELECT 1 FROM audit_event WHERE event_type LIKE 'm24.credential_backfill.%' AND organization_id=$1",
        [org("A")],
      );
      expect(audited.rowCount).toBe(0);
    });

    it("a stopped run resumes: a row cap ends it part-way, the next run finishes, and org B is never touched", async () => {
      const partial = await backfill("A", { batchSize: 1, maxRows: 2 });
      expect(partial.stoppedBy).toBe("max_rows");
      expect(partial.counts.scanned).toBe(2);
      expect(partial.complete).toBe(false);
      expect(await cellsOf("B")).toEqual(beforeB);

      const rest = await backfill("A", { batchSize: 2 });

      expect(rest.complete).toBe(true);
      expect(rest.stoppedBy).toBe("exhausted");
      expect(rest.remainingStale).toEqual({
        client_secret_cipher: 0,
        sftp_key_cipher: 0,
        additional_config_cipher: 0,
      });
      expect(await cellsOf("B")).toEqual(beforeB);
      for (const [id, secrets] of plain) {
        if (secrets.client) await opensTo("A", id, "client_secret_cipher", secrets.client);
        if (secrets.sftp) await opensTo("A", id, "sftp_key_cipher", secrets.sftp);
      }
    });

    it("is idempotent: a finished tenant has nothing left to examine, and a second run changes no byte", async () => {
      const before = await cellsOf("A");

      const again = await backfill("A");

      expect(again.counts).toMatchObject({ scanned: 0, migrated: 0, skippedConcurrent: 0 });
      expect(again.complete).toBe(true);
      expect(await cellsOf("A")).toEqual(before);
    });

    it("the runbook counts SQL sees only ring cells under the active DEK version once the run is complete, and org B still legacy", async () => {
      expect(await formatsOf("A")).toEqual(new Set(["ring:v1"]));
      expect(await formatsOf("B")).toEqual(new Set(["legacy:-"]));
    });

    it("RLS: from org A's context the app role cannot change one of org B's rows, by id or by organization", async () => {
      const victim = (await cellsOf("B"))[0] as Cells;

      const byId = await withOrgContext(handle.db, systemOrgContext(org("A")), (tx) =>
        tx.execute(
          sql`UPDATE state_medicaid_trading_partner_credential SET client_secret_cipher='tampered' WHERE id=${victim.id} RETURNING id`,
        ),
      );
      const byOrg = await withOrgContext(handle.db, systemOrgContext(org("A")), (tx) =>
        tx.execute(
          sql`UPDATE state_medicaid_trading_partner_credential SET client_secret_cipher='tampered' WHERE organization_id=${org("B")} RETURNING id`,
        ),
      );

      expect((byId as unknown as { rows: unknown[] }).rows).toHaveLength(0);
      expect((byOrg as unknown as { rows: unknown[] }).rows).toHaveLength(0);
      expect(await cellsOf("B")).toEqual(beforeB);
    });

    it("a save that lands between a batch's read and its write is not lost, and the next run moves it", async () => {
      const concurrent = synthetic("bf-race-concurrent");
      const id = await seedRow("A", "CO", { client: synthetic("bf-race-original") });
      const concurrentCell = await legacyCipher.seal(
        slot(org("A"), id, "client_secret_cipher"),
        concurrent,
      );
      secretsSeen.add(concurrentCell);

      const first = await backfill("A", {
        beforeWrite: async () => {
          await admin.query(`UPDATE ${TABLE} SET client_secret_cipher=$1 WHERE id=$2`, [
            concurrentCell,
            id,
          ]);
        },
      });

      expect(first.counts.skippedConcurrent).toBe(1);
      expect(first.complete).toBe(false);
      expect(await cellOf(id, "client_secret_cipher")).toBe(concurrentCell);
      const second = await backfill("A");
      expect(second.complete).toBe(true);
      await opensTo("A", id, "client_secret_cipher", concurrent);
    });

    it("a value that cannot be opened is reported and left exactly as it is, and the rest of the tenant still moves", async () => {
      const corrupt = Buffer.concat([Buffer.from([1]), randomBytes(48)]).toString("base64");
      const brokenId = await seedRow("A", "KS", { rawClient: corrupt });
      const goodSecret = synthetic("bf-good");
      const goodId = await seedRow("A", "KY", { client: goodSecret });

      const report = await backfill("A");

      expect(report.counts.failedUnreadable).toBe(1);
      expect(report.counts.migrated).toBe(1);
      expect(report.complete).toBe(false);
      expect(await cellOf(brokenId, "client_secret_cipher")).toBe(corrupt);
      await opensTo("A", goodId, "client_secret_cipher", goodSecret);
      await admin.query(`DELETE FROM ${TABLE} WHERE id=$1`, [brokenId]);
    });

    it("the audit trail holds ids and counts, never a value", async () => {
      const rows = await admin.query(
        "SELECT event_type, context FROM audit_event WHERE event_type LIKE 'm24.credential_backfill.%' AND organization_id=$1",
        [org("A")],
      );

      expect(new Set(rows.rows.map((r) => r.event_type))).toEqual(
        new Set(["m24.credential_backfill.batch", "m24.credential_backfill.run"]),
      );
      const text = JSON.stringify(rows.rows);
      for (const value of secretsSeen) expect(text).not.toContain(value);
    });

    it("a run that could not move a cell is audited as a failure at warn, a clean run as a success at info", async () => {
      const rows = await admin.query(
        `SELECT event_type, outcome, severity, context FROM audit_event
          WHERE event_type LIKE 'm24.credential_backfill.%' AND organization_id=$1`,
        [org("A")],
      );

      for (const row of rows.rows) {
        const counts = row.context.counts ?? row.context;
        const failed = Number(counts.failedUnreadable) + Number(counts.failedKeyUnavailable) > 0;
        expect(`${row.outcome}/${row.severity}`).toBe(failed ? "failure/warn" : "success/info");
      }
      const outcomes = new Set(rows.rows.map((r) => r.outcome));
      expect(outcomes).toEqual(new Set(["success", "failure"]));
    });

    it("every re-sealed cell leaves a table-trigger audit row with the ciphertext scrubbed on both sides", async () => {
      const rows = await admin.query(
        `SELECT before, after FROM audit_event
          WHERE event_type='state_medicaid_trading_partner_credential.update' AND organization_id=$1`,
        [org("A")],
      );

      expect(rows.rowCount).toBeGreaterThan(0);
      for (const row of rows.rows) {
        for (const side of [row.before, row.after]) {
          for (const column of ["client_secret_cipher", "sftp_key_cipher"]) {
            expect([null, undefined, "<changed>"]).toContain(side?.[column]);
          }
        }
      }
      for (const value of secretsSeen) expect(JSON.stringify(rows.rows)).not.toContain(value);
    });

    it("org A's backfill left no audit row for org B", async () => {
      const orgB = await admin.query(
        "SELECT 1 FROM audit_event WHERE event_type LIKE 'm24.credential_backfill.%' AND organization_id=$1",
        [org("B")],
      );
      expect(orgB.rowCount).toBe(0);
    });
  });

  describe("rotation rehearsal: DEK v1 -> v2 -> backfill -> v1 dropped", () => {
    it("keeps v1 rows readable after the ring rotates, writes new rows under v2, moves the old ones, and the old DEK can then go", async () => {
      const ringSecret = synthetic("rot-ring");
      const legacySecret = synthetic("rot-legacy");
      const ringRow = await seedRow("C", "OR", { client: ringSecret }, ringCipher);
      const legacyRow = await seedRow("C", "WA", { client: legacySecret });
      expect(await cellOf(ringRow, "client_secret_cipher")).toMatch(/^v1:/);

      await rotateRing("C");

      await opensTo("C", ringRow, "client_secret_cipher", ringSecret);
      const freshSecret = synthetic("rot-new");
      const fresh = await ringSvc.upsertCredential(
        actorOf("C"),
        credentialInput("C", "ID", { clientSecret: freshSecret }),
      );
      expect(await cellOf(fresh.id, "client_secret_cipher")).toMatch(/^v2:/);
      expect(await formatsOf("C")).toEqual(new Set(["ring:v1", "legacy:-", "ring:v2"]));

      const report = await backfill("C");

      expect(report.activeKeyId).toBe("v2");
      expect(report.complete).toBe(true);
      expect(await formatsOf("C")).toEqual(new Set(["ring:v2"]));
      // The runbook's `--check` path, through the app role and the tenant's own transaction (not the superuser `formatsOf` uses).
      const counted = await countCredentialFormats(handle.db, org("C"));
      expect(new Set(counted.map((c) => `${c.format}:${c.dekVersion}`))).toEqual(
        new Set(["ring:v2"]),
      );
      expect(counted.reduce((cells, c) => cells + c.cells, 0)).toBeGreaterThanOrEqual(3);
      expect(counted.every((c) => c.organizationId === org("C"))).toBe(true);
      await dropPriorDeks("C");
      await opensTo("C", ringRow, "client_secret_cipher", ringSecret);
      await opensTo("C", legacyRow, "client_secret_cipher", legacySecret);
      await opensTo("C", fresh.id, "client_secret_cipher", freshSecret);
    });

    it("a row still under a dropped DEK version fails closed with a refusal that names only the public version, and the backfill reports it", async () => {
      const secret = synthetic("rot-dropped");
      const id = await seedRow("D", "OR", { client: secret }, ringCipher);
      const stored = (await cellOf(id, "client_secret_cipher")) as string;
      await rotateRing("D");
      await dropPriorDeks("D");

      const refusal = await ringCipher
        .open(slot(org("D"), id, "client_secret_cipher"), stored)
        .catch((e: unknown) => e as Error);

      expect(refusal).toBeInstanceOf(CredentialKeyUnavailableError);
      const message = (refusal as Error).message;
      expect(message).toContain("v1");
      for (const leak of [secret, stored, org("D"), id, KEK.toString("base64")]) {
        expect(message).not.toContain(leak);
      }
      const report = await backfill("D");
      expect(report.counts.failedKeyUnavailable).toBe(1);
      expect(report.complete).toBe(false);
      expect(await cellOf(id, "client_secret_cipher")).toBe(stored);
    });
  });

  it("nothing this suite printed to the console or recorded in the audit trail contains a secret or a stored value", async () => {
    const audit = await admin.query("SELECT context, resource_id, event_type FROM audit_event");
    const captured = JSON.stringify([consoleLines, audit.rows]);

    for (const value of secretsSeen) expect(captured).not.toContain(value);
    expect(secretsSeen.size).toBeGreaterThan(20);
  });
});
