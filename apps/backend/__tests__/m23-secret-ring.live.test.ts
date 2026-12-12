/**
 * ADR-0117 — the two stored M23 secrets (the MAC-portal client secret, the clearinghouse account key) on the M34 wrapped-DEK ring,
 * LIVE Postgres as the NOBYPASSRLS `chartwarden_app`.
 *
 * Proves, over a real tenant_key_ring + the real M34 TenantKeyProvider (not a stub):
 *   - the production write paths (the MAC write service, the clearinghouse service over its Drizzle store) seal under the tenant DEK
 *     under `ring`, bound to the row they are saved in, and keep writing the legacy format under `legacy` (the default);
 *   - a saved secret follows the setting, and a value copied to another row or tenant does not open;
 *   - the backfill: dry run writes nothing, resumable after a stop, idempotent, tenant-scoped (org A's run never touches org B and the
 *     app role cannot update B's rows from A's context), a concurrent save is not lost, an unreadable value is reported and left alone,
 *     the format columns follow the move, and the audit trail holds ids and counts only;
 *   - the rotation rehearsal: v1 -> v2, old values still open, the backfill moves them to v2, and once the old DEK version is dropped a
 *     value still under it fails closed and is reported;
 *   - the read-only counts SQL the runbook carries;
 *   - nothing this suite captured on the console or in the audit trail contains a secret or a stored value.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m23:secret-ring:live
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
  BACKFILL_ESCROW_DRILL_ENV,
  SECRET_FORMAT_COUNT_FOR_ORG_SQL,
  type SecretBackfillOptions,
  SecretBackfillRefusedError,
  backfillSecretsForOrg,
  countSecretFormats,
} from "../src/modules/23-billing-medicare/jobs/secret-backfill";
import {
  type MacSecretRingCipher,
  buildMacSecretCipher,
} from "../src/modules/23-billing-medicare/routes/secret-cipher";
import { buildDrizzleM23WriteService } from "../src/modules/23-billing-medicare/routes/write-service-drizzle";
import { M23SecretRingError, lazySecretKeys } from "../src/modules/23-billing-medicare/secret-ring";
import { createDrizzleConfigStore } from "../src/modules/23-billing-medicare/tenant-clearinghouse/config-store";
import {
  type ClearinghouseSecretRingCipher,
  buildClearinghouseSecretCipher,
} from "../src/modules/23-billing-medicare/tenant-clearinghouse/secret-cipher";
import { createTenantClearinghouseService } from "../src/modules/23-billing-medicare/tenant-clearinghouse/service";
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
// m23-secret-backfill-gate.test.ts.
const RING_ENV = { M23_SECRET_SEAL_SCHEME: "ring", NODE_ENV: "test" } as const;
// A (everything), B (isolation: must never change), C (rotation + backfill), D (old DEK dropped before its values moved).
const ORGS = {
  A: "11111111-1111-4111-8111-1111111123a1",
  B: "22222222-2222-4222-8222-2222222223b2",
  C: "33333333-3333-4333-8333-3333333323c3",
  D: "44444444-4444-4444-8444-4444444423d4",
} as const;
type OrgKey = keyof typeof ORGS;
const MAC_JURISDICTION = "cgs_j15";

interface MacCell {
  readonly id: string;
  readonly provider_entity_id: string;
  readonly client_secret_cipher: string;
  readonly client_secret_dek_version: number;
  readonly version: number;
}
interface ChCell {
  readonly id: string;
  readonly vendor: string;
  readonly mode: string;
  readonly secret_cipher: string | null;
  readonly secret_dek_version: number | null;
  readonly version: number;
}

describe.skipIf(!DB_URL)("ADR-0117 — M23 secrets on the M34 ring — LIVE Postgres", () => {
  let admin: Client;
  let handle: { db: DbClient; close: () => Promise<void> };
  let platformHandle: { db: DbClient; close: () => Promise<void> };
  let kekAdapter: ReturnType<typeof createPlatformKekAdapter>;
  let legacyMac: MacSecretRingCipher;
  let ringMac: MacSecretRingCipher;
  let legacyCh: ClearinghouseSecretRingCipher;
  let ringCh: ClearinghouseSecretRingCipher;
  const accountOf: Record<string, string> = {};
  const userOf: Record<string, string> = {};
  const membershipOf: Record<string, string> = {};
  /** Every synthetic plaintext and every stored value this suite has seen: none may appear in a log or an audit row. */
  const secretsSeen = new Set<string>();
  const consoleLines: string[] = [];

  const org = (key: OrgKey) => ORGS[key];
  const synthetic = (label: string) => {
    const value = `synthetic-${label}-${randomUUID()}`;
    secretsSeen.add(value);
    return value;
  };
  const q = async (text: string, params: unknown[] = []) =>
    (await admin.query(text, params)).rows as Record<string, unknown>[];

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

  async function seedOrg(key: OrgKey) {
    const id = org(key);
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
      [id, `adr0117m23-${key.toLowerCase()}`],
    );
    accountOf[key] = (
      await q(
        `INSERT INTO tenant_account (organization_id, legal_business_name, billing_contact_email, breach_notification_email)
         VALUES ($1,$2,'b@adr0117.example','x@adr0117.example') RETURNING id`,
        [id, `adr0117 m23 ${key} LLC`],
      )
    )[0]?.id as string;
    const wrapped = await kekAdapter.mintAndWrapDek({ organizationId: id });
    await platformHandle.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('app.dek_kek_wrapped_ciphertext_b64', ${wrapped.wrappedCiphertextB64}, true), set_config('app.dek_kek_id', ${wrapped.kekId}, true)`,
      );
      await tx.execute(sql`SELECT m34_provision_tenant_key_ring(${accountOf[key]})`);
    });
    userOf[key] = (
      await q(`INSERT INTO "user" (email, name) VALUES ($1,$1) RETURNING id`, [
        `${key.toLowerCase()}@adr0117m23.test`,
      ])
    )[0]?.id as string;
    membershipOf[key] = (
      await q(
        "INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id",
        [userOf[key], id],
      )
    )[0]?.id as string;
  }

  const macActor = (key: OrgKey) => ({
    organizationId: org(key),
    userId: userOf[key] as string,
    roles: [] as string[],
    membershipId: membershipOf[key] as string,
    stepUpRecent: true,
    actorKind: "user",
  });
  const chActor = (key: OrgKey) => ({
    organizationId: org(key),
    userId: userOf[key] as string,
    membershipId: membershipOf[key] as string,
    lane: "tenant" as const,
  });
  const macService = (cipher: MacSecretRingCipher) =>
    buildDrizzleM23WriteService(handle.db, {
      outbox: { publish: async () => undefined },
      secretCipher: cipher,
    });
  const chService = (cipher: ClearinghouseSecretRingCipher) =>
    createTenantClearinghouseService({ cipher, probes: {} });

  /** One MAC credential saved through the production write service. Returns the provider entity id. */
  async function saveMac(
    key: OrgKey,
    cipher: MacSecretRingCipher,
    clientSecret: string,
    existing?: { providerEntityId: string; expectedVersion: number },
  ): Promise<string> {
    const providerEntityId = existing?.providerEntityId ?? randomUUID();
    await macService(cipher).upsertMacCredential(macActor(key), {
      providerEntityId,
      macJurisdiction: MAC_JURISDICTION,
      submitterId: "SUB-1",
      tradingPartnerId: "TP-1",
      clientId: "client-1",
      clientSecret,
      ...(existing ? { expectedVersion: existing.expectedVersion } : {}),
    });
    return providerEntityId;
  }

  /** The tenant's one clearinghouse config saved through the production service and its Drizzle store. */
  const saveCh = (
    key: OrgKey,
    cipher: ClearinghouseSecretRingCipher,
    input: { vendor: "stedi" | "claimmd"; mode: "test" | "production"; secret?: string },
    expectedVersion?: number,
  ) =>
    withOrgContext(handle.db, { organizationId: org(key), userId: userOf[key] as string }, (tx) =>
      chService(cipher).put(
        createDrizzleConfigStore(tx as never),
        chActor(key),
        input,
        expectedVersion,
      ),
    );

  async function macCells(key: OrgKey): Promise<MacCell[]> {
    const rows = (await q(
      `SELECT id, provider_entity_id, client_secret_cipher, client_secret_dek_version, version
         FROM mac_submitter_credential WHERE organization_id=$1 ORDER BY id`,
      [org(key)],
    )) as unknown as MacCell[];
    for (const r of rows) secretsSeen.add(r.client_secret_cipher);
    return rows;
  }
  async function chCell(key: OrgKey): Promise<ChCell> {
    const row = (
      (await q(
        `SELECT id, vendor, mode, secret_cipher, secret_dek_version, version
           FROM tenant_clearinghouse_config WHERE organization_id=$1`,
        [org(key)],
      )) as unknown as ChCell[]
    )[0] as ChCell;
    if (row.secret_cipher) secretsSeen.add(row.secret_cipher);
    return row;
  }
  const snapshot = async (key: OrgKey) => ({ mac: await macCells(key), ch: await chCell(key) });
  const macCtx = (cell: MacCell) => ({
    providerEntityId: cell.provider_entity_id,
    macJurisdiction: MAC_JURISDICTION,
    rowId: cell.id,
  });
  const chCtx = (cell: ChCell) => ({
    vendor: cell.vendor as "stedi" | "claimmd",
    mode: cell.mode as "test" | "production",
    rowId: cell.id,
  });
  const macPlain = (key: OrgKey, cell: MacCell) =>
    ringMac.decrypt(org(key), macCtx(cell), cell.client_secret_cipher);
  const chPlain = (key: OrgKey, cell: ChCell) =>
    ringCh.decrypt(org(key), chCtx(cell), cell.secret_cipher as string);
  const macOf = (cells: readonly MacCell[], provider: string) =>
    cells.find((c) => c.provider_entity_id === provider) as MacCell;

  async function rotateRing(key: OrgKey) {
    const old = (
      await q(
        `SELECT encode(current_dek_kek_wrapped_ciphertext,'base64') AS w, current_dek_kek_id AS k,
                current_dek_version AS v, prior_dek_versions AS p
           FROM tenant_key_ring WHERE organization_id=$1`,
        [org(key)],
      )
    )[0] as { w: string; k: string; v: string; p: unknown[] | null };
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

  const backfill = (key: OrgKey, opts: SecretBackfillOptions = {}) =>
    backfillSecretsForOrg(
      { db: handle.db, ciphers: { mac: ringMac, clearinghouse: ringCh } },
      org(key),
      { env: RING_ENV, pauseMs: 0, ...opts },
    );
  const formatsOf = async (key: OrgKey) =>
    new Set(
      (await admin.query(SECRET_FORMAT_COUNT_FOR_ORG_SQL, [org(key)])).rows.map(
        (r) => `${r.kind}:${r.format}:${r.dek_version ?? "-"}`,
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
    for (const key of ["A", "B", "C", "D"] as const) await seedOrg(key);

    __resetModule34SeamsForTest();
    registerLiveM34Seams({
      db: handle.db,
      auditBypass: m34PlatformBypassAuditor,
      kekUnwrap: kekAdapter,
      keyRingDb: platformHandle.db,
    });
    validateModule34Seams();
    const keys = lazySecretKeys(() => getTenantKeyProvider());
    legacyMac = buildMacSecretCipher(KEK, { scheme: "legacy", keys });
    ringMac = buildMacSecretCipher(KEK, { scheme: "ring", keys });
    legacyCh = buildClearinghouseSecretCipher(KEK, [], { scheme: "legacy", keys });
    ringCh = buildClearinghouseSecretCipher(KEK, [], { scheme: "ring", keys });
  }, 300_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await handle?.close();
    await platformHandle?.close();
    await admin?.end();
    __resetModule34SeamsForTest();
  });

  it("ring scheme: both secrets saved through the production write paths are sealed under the tenant DEK, bound to their row, and read back", async () => {
    // Arrange
    const macSecret = synthetic("mac");
    const chSecret = synthetic("ch");

    // Act
    const provider = await saveMac("A", ringMac, macSecret);
    await saveCh("A", ringCh, { vendor: "stedi", mode: "test", secret: chSecret });

    // Assert
    const mac = macOf(await macCells("A"), provider);
    expect(mac.client_secret_cipher).toMatch(/^v1:g[A-Za-z0-9+/]+=*$/);
    expect(mac.client_secret_dek_version).toBe(3);
    expect(mac.client_secret_cipher).not.toContain(macSecret);
    expect(await macPlain("A", mac)).toBe(macSecret);
    const ch = await chCell("A");
    expect(ch.secret_cipher).toMatch(/^v1:g[A-Za-z0-9+/]+=*$/);
    expect(ch.secret_dek_version).toBe(2);
    expect(await chPlain("A", ch)).toBe(chSecret);
    // bound to the row: the MAC value copied onto another provider entity's row of the same tenant does not open
    const other = await saveMac("A", ringMac, synthetic("mac-other"));
    await admin.query(
      "UPDATE mac_submitter_credential SET client_secret_cipher=$1 WHERE provider_entity_id=$2",
      [mac.client_secret_cipher, other],
    );
    await expect(macPlain("A", macOf(await macCells("A"), other))).rejects.toThrow(
      /failed authentication/,
    );
    await admin.query("DELETE FROM mac_submitter_credential WHERE provider_entity_id=$1", [other]);
  });

  it("legacy scheme (the default) keeps writing the legacy format, and the ring reader opens it", async () => {
    const macSecret = synthetic("legacy-mac");
    const provider = await saveMac("A", legacyMac, macSecret);

    const mac = macOf(await macCells("A"), provider);
    expect(mac.client_secret_cipher).toMatch(/^A[g-v][A-Za-z0-9+/]*=*$/);
    expect(mac.client_secret_cipher).not.toContain(":");
    expect(mac.client_secret_dek_version).toBe(2);
    expect(await macPlain("A", mac)).toBe(macSecret);
  });

  it("a saved secret follows the setting: a legacy credential saved again under ring is on the ring, and the setting can move back", async () => {
    const provider = await saveMac("A", legacyMac, synthetic("save-legacy"));
    const before = macOf(await macCells("A"), provider);
    expect(before.client_secret_cipher).not.toContain(":");

    const ringSecret = synthetic("save-ring");
    await saveMac("A", ringMac, ringSecret, {
      providerEntityId: provider,
      expectedVersion: before.version,
    });
    const onRing = macOf(await macCells("A"), provider);
    expect(onRing.client_secret_cipher).toMatch(/^v1:g/);
    expect(onRing.client_secret_dek_version).toBe(3);
    expect(await macPlain("A", onRing)).toBe(ringSecret);

    const backSecret = synthetic("save-back");
    await saveMac("A", legacyMac, backSecret, {
      providerEntityId: provider,
      expectedVersion: onRing.version,
    });
    const back = macOf(await macCells("A"), provider);
    expect(back.client_secret_cipher).toMatch(/^A[g-v]/);
    expect(await macPlain("A", back)).toBe(backSecret);
  });

  it("a clearinghouse save under legacy then ring: the new account key is sealed in the format the setting names", async () => {
    // Org C's clearinghouse row is left on the ring for the rotation test below.
    const first = synthetic("ch-legacy");
    await saveCh("C", legacyCh, { vendor: "claimmd", mode: "test", secret: first });
    const legacyRow = await chCell("C");
    expect(legacyRow.secret_cipher).toMatch(/^A[Q-Za-f][A-Za-z0-9+/]*=*$/);
    expect(legacyRow.secret_dek_version).toBe(1);
    expect(await chPlain("C", legacyRow)).toBe(first);

    const second = synthetic("ch-ring");
    await saveCh(
      "C",
      ringCh,
      { vendor: "claimmd", mode: "test", secret: second },
      legacyRow.version,
    );
    const ringRow = await chCell("C");
    expect(ringRow.id).toBe(legacyRow.id);
    expect(ringRow.secret_cipher).toMatch(/^v1:g/);
    expect(ringRow.secret_dek_version).toBe(2);
    expect(await chPlain("C", ringRow)).toBe(second);
  });

  it("ring scheme for a tenant without a usable ring fails closed, never falling back to the legacy format", async () => {
    const noRing = buildMacSecretCipher(KEK, { scheme: "ring" });
    const provider = randomUUID();

    await expect(
      macService(noRing).upsertMacCredential(macActor("A"), {
        providerEntityId: provider,
        macJurisdiction: MAC_JURISDICTION,
        submitterId: "SUB-1",
        tradingPartnerId: "TP-1",
        clientId: "client-1",
        clientSecret: synthetic("no-ring"),
      }),
    ).rejects.toBeInstanceOf(M23SecretRingError);
    const saved = await q("SELECT 1 FROM mac_submitter_credential WHERE provider_entity_id=$1", [
      provider,
    ]);
    expect(saved).toHaveLength(0);
  });

  describe("the backfill", () => {
    let beforeB: Awaited<ReturnType<typeof snapshot>>;
    const plain = new Map<string, string>();

    it("seeds legacy values for org A and org B through the legacy write paths", async () => {
      for (const label of ["bf-1", "bf-2", "bf-3"]) {
        const secret = synthetic(label);
        plain.set(await saveMac("A", legacyMac, secret), secret);
      }
      await saveMac("B", legacyMac, synthetic("b-mac-1"));
      await saveMac("B", legacyMac, synthetic("b-mac-2"));
      await saveCh("B", legacyCh, { vendor: "stedi", mode: "test", secret: synthetic("b-ch") });
      beforeB = await snapshot("B");
      expect(await formatsOf("B")).toEqual(
        new Set(["mac_credential:legacy:-", "clearinghouse:legacy:-"]),
      );
    });

    it("refuses a real run while the deployment scheme is not ring, and writes nothing", async () => {
      const before = await snapshot("A");

      await expect(backfill("A", { env: {} })).rejects.toBeInstanceOf(SecretBackfillRefusedError);
      await expect(
        backfill("A", { env: { M23_SECRET_SEAL_SCHEME: "legacy" } }),
      ).rejects.toBeInstanceOf(SecretBackfillRefusedError);
      await expect(
        backfill("A", { env: { M23_SECRET_SEAL_SCHEME: "ring", NODE_ENV: "production" } }),
      ).rejects.toThrow(new RegExp(BACKFILL_ESCROW_DRILL_ENV));

      expect(await snapshot("A")).toEqual(before);
    });

    it("dry run counts what it would move and writes nothing, to org A or to org B", async () => {
      const before = await snapshot("A");
      const legacyMacCells = before.mac.filter((c) => !c.client_secret_cipher.includes(":")).length;

      const report = await backfill("A", { dryRun: true, env: {} });

      expect(report.dryRun).toBe(true);
      expect(report.counts.mac_credential.wouldMigrate).toBe(legacyMacCells);
      expect(report.counts.mac_credential.migrated).toBe(0);
      expect(report.counts.clearinghouse.wouldMigrate).toBe(0); // org A's clearinghouse key is already on the ring
      expect(report.complete).toBe(false);
      expect(await snapshot("A")).toEqual(before);
      expect(await snapshot("B")).toEqual(beforeB);
      const audited = await q(
        "SELECT 1 FROM audit_event WHERE event_type LIKE 'm23.secret_backfill.%' AND organization_id=$1",
        [org("A")],
      );
      expect(audited).toHaveLength(0);
    });

    it("a stopped run resumes: a row cap ends it part-way, the next run finishes, and org B is never touched", async () => {
      const partial = await backfill("A", { batchSize: 1, maxRows: 2 });
      expect(partial.stoppedBy).toBe("max_rows");
      expect(partial.counts.mac_credential.scanned).toBe(2);
      expect(partial.complete).toBe(false);
      expect(await snapshot("B")).toEqual(beforeB);

      const rest = await backfill("A", { batchSize: 2 });

      expect(rest.complete).toBe(true);
      expect(rest.stoppedBy).toBe("exhausted");
      expect(rest.remainingStale).toEqual({ mac_credential: 0, clearinghouse: 0 });
      expect(await snapshot("B")).toEqual(beforeB);
      const after = await macCells("A");
      for (const [provider, secret] of plain) {
        const cell = macOf(after, provider);
        expect(cell.client_secret_cipher).toMatch(/^v1:g/);
        expect(cell.client_secret_dek_version).toBe(3);
        expect(await macPlain("A", cell)).toBe(secret);
      }
    });

    it("moves a legacy clearinghouse key too, and keeps the format column valid", async () => {
      const secret = synthetic("bf-ch-legacy");
      const row = await chCell("A");
      await saveCh("A", legacyCh, { vendor: "stedi", mode: "test", secret }, row.version);
      expect((await chCell("A")).secret_cipher).toMatch(/^A[Q-Za-f]/);

      const report = await backfill("A");

      expect(report.counts.clearinghouse.migrated).toBe(1);
      expect(report.complete).toBe(true);
      const moved = await chCell("A");
      expect(moved.secret_cipher).toMatch(/^v1:g/);
      expect(moved.secret_dek_version).toBe(2);
      expect(await chPlain("A", moved)).toBe(secret);
    });

    it("is idempotent: a finished tenant has nothing left to examine, and a second run changes no byte", async () => {
      const before = await snapshot("A");

      const again = await backfill("A");

      expect(again.counts.mac_credential).toMatchObject({ scanned: 0, migrated: 0 });
      expect(again.counts.clearinghouse).toMatchObject({ scanned: 0, migrated: 0 });
      expect(again.complete).toBe(true);
      expect(await snapshot("A")).toEqual(before);
    });

    it("the runbook counts SQL sees only ring cells under the active DEK version once the run is complete, and org B still legacy", async () => {
      expect(await formatsOf("A")).toEqual(
        new Set(["mac_credential:ring:v1", "clearinghouse:ring:v1"]),
      );
      expect(await formatsOf("B")).toEqual(
        new Set(["mac_credential:legacy:-", "clearinghouse:legacy:-"]),
      );
      // The runbook's `--check` path, through the app role and the tenant's own transaction (not the superuser `formatsOf` uses).
      const counted = await countSecretFormats(handle.db, org("A"));
      expect(new Set(counted.map((c) => `${c.kind}:${c.format}:${c.dekVersion}`))).toEqual(
        new Set(["mac_credential:ring:v1", "clearinghouse:ring:v1"]),
      );
      expect(counted.every((c) => c.organizationId === org("A"))).toBe(true);
    });

    it("RLS: from org A's context the app role cannot change one of org B's rows, by id or by organization", async () => {
      const victim = (await macCells("B"))[0] as MacCell;
      const victimCh = await chCell("B");

      const attempts = await withOrgContext(handle.db, systemOrgContext(org("A")), async (tx) => [
        await tx.execute(
          sql`UPDATE mac_submitter_credential SET client_secret_cipher='altered' WHERE id=${victim.id} RETURNING id`,
        ),
        await tx.execute(
          sql`UPDATE mac_submitter_credential SET client_secret_cipher='altered' WHERE organization_id=${org("B")} RETURNING id`,
        ),
        await tx.execute(
          sql`UPDATE tenant_clearinghouse_config SET secret_cipher='altered' WHERE id=${victimCh.id} RETURNING id`,
        ),
      ]);

      for (const result of attempts) {
        expect((result as unknown as { rows: unknown[] }).rows).toHaveLength(0);
      }
      expect(await snapshot("B")).toEqual(beforeB);
    });

    it("a value copied across tenants does not open: org A's ring values do not open under org B's rows", async () => {
      const aMac = (await macCells("A"))[0] as MacCell;
      const aCh = await chCell("A");
      const bMac = (await macCells("B"))[0] as MacCell;
      const bCh = await chCell("B");
      try {
        await admin.query(
          "UPDATE mac_submitter_credential SET client_secret_cipher=$1 WHERE id=$2",
          [aMac.client_secret_cipher, bMac.id],
        );
        await admin.query(
          "UPDATE tenant_clearinghouse_config SET secret_cipher=$1, secret_dek_version=2 WHERE id=$2",
          [aCh.secret_cipher, bCh.id],
        );
        const movedMac = (await macCells("B")).find((c) => c.id === bMac.id) as MacCell;
        await expect(macPlain("B", movedMac)).rejects.toThrow(/failed authentication/);
        await expect(chPlain("B", await chCell("B"))).rejects.toThrow(/did not open/);
      } finally {
        await admin.query(
          "UPDATE mac_submitter_credential SET client_secret_cipher=$1 WHERE id=$2",
          [bMac.client_secret_cipher, bMac.id],
        );
        await admin.query(
          "UPDATE tenant_clearinghouse_config SET secret_cipher=$1, secret_dek_version=$3 WHERE id=$2",
          [bCh.secret_cipher, bCh.id, bCh.secret_dek_version],
        );
      }
      expect(await snapshot("B")).toEqual(beforeB);
    });

    it("a save that lands between a batch's read and its write is not lost, and the next run moves it", async () => {
      const concurrent = synthetic("bf-race-concurrent");
      const provider = await saveMac("A", legacyMac, synthetic("bf-race-original"));
      const row = macOf(await macCells("A"), provider);
      const concurrentCell = (
        await legacyMac.encrypt(org("A"), concurrent, {
          providerEntityId: provider,
          macJurisdiction: MAC_JURISDICTION,
        })
      ).cipher;
      secretsSeen.add(concurrentCell);

      const first = await backfill("A", {
        beforeWrite: async () => {
          await admin.query(
            "UPDATE mac_submitter_credential SET client_secret_cipher=$1 WHERE id=$2",
            [concurrentCell, row.id],
          );
        },
      });

      expect(first.counts.mac_credential.skippedConcurrent).toBe(1);
      expect(first.complete).toBe(false);
      expect(macOf(await macCells("A"), provider).client_secret_cipher).toBe(concurrentCell);
      const second = await backfill("A");
      expect(second.complete).toBe(true);
      expect(await macPlain("A", macOf(await macCells("A"), provider))).toBe(concurrent);
    });

    it("a value that cannot be opened is reported and left exactly as it is, and the rest of the tenant still moves", async () => {
      const corrupt = Buffer.concat([Buffer.from([2]), randomBytes(48)]).toString("base64");
      const broken = await saveMac("A", legacyMac, synthetic("bf-broken"));
      await admin.query(
        "UPDATE mac_submitter_credential SET client_secret_cipher=$1 WHERE provider_entity_id=$2",
        [corrupt, broken],
      );
      const goodSecret = synthetic("bf-good");
      const good = await saveMac("A", legacyMac, goodSecret);

      const report = await backfill("A");

      expect(report.counts.mac_credential.failedUnreadable).toBe(1);
      expect(report.counts.mac_credential.migrated).toBe(1);
      expect(report.complete).toBe(false);
      const cells = await macCells("A");
      expect(macOf(cells, broken).client_secret_cipher).toBe(corrupt);
      expect(await macPlain("A", macOf(cells, good))).toBe(goodSecret);
      await admin.query("DELETE FROM mac_submitter_credential WHERE provider_entity_id=$1", [
        broken,
      ]);
    });

    it("the audit trail holds ids and counts, never a value; a run that could not move a cell is a failure at warn", async () => {
      const rows = await q(
        `SELECT event_type, outcome, severity, context FROM audit_event
          WHERE event_type LIKE 'm23.secret_backfill.%' AND organization_id=$1`,
        [org("A")],
      );

      expect(new Set(rows.map((r) => r.event_type))).toEqual(
        new Set(["m23.secret_backfill.batch", "m23.secret_backfill.run"]),
      );
      expect(new Set(rows.map((r) => r.outcome))).toEqual(new Set(["success", "failure"]));
      for (const row of rows) {
        const ctx = row.context as Record<string, unknown>;
        const tallies = (ctx.counts ? Object.values(ctx.counts as object) : [ctx]) as Record<
          string,
          number
        >[];
        const failed = tallies.some(
          (t) => Number(t.failedUnreadable) + Number(t.failedKeyUnavailable) > 0,
        );
        expect(`${row.outcome}/${row.severity}`).toBe(failed ? "failure/warn" : "success/info");
      }
      const text = JSON.stringify(rows);
      for (const value of secretsSeen) expect(text).not.toContain(value);
    });

    it("every re-sealed cell leaves a table-trigger audit row that carries no ciphertext", async () => {
      const rows = await q(
        `SELECT before, after FROM audit_event
          WHERE event_type IN ('mac_submitter_credential.update','tenant_clearinghouse_config.update') AND organization_id=$1`,
        [org("A")],
      );

      expect(rows.length).toBeGreaterThan(0);
      for (const value of secretsSeen) expect(JSON.stringify(rows)).not.toContain(value);
    });

    it("org A's backfill left no audit row for org B", async () => {
      const orgB = await q(
        "SELECT 1 FROM audit_event WHERE event_type LIKE 'm23.secret_backfill.%' AND organization_id=$1",
        [org("B")],
      );
      expect(orgB).toHaveLength(0);
    });
  });

  describe("rotation rehearsal: DEK v1 -> v2 -> backfill -> v1 dropped", () => {
    it("keeps v1 values readable after the ring rotates, writes new ones under v2, moves the old ones, and the old DEK can then go", async () => {
      const ringSecret = synthetic("rot-ring");
      const legacySecret = synthetic("rot-legacy");
      const ringProvider = await saveMac("C", ringMac, ringSecret);
      const legacyProvider = await saveMac("C", legacyMac, legacySecret);
      expect((await chCell("C")).secret_cipher).toMatch(/^v1:/); // left on the ring by the earlier walk

      await rotateRing("C");

      const freshSecret = synthetic("rot-new");
      const freshProvider = await saveMac("C", ringMac, freshSecret);
      const afterRotation = await macCells("C");
      expect(macOf(afterRotation, freshProvider).client_secret_cipher).toMatch(/^v2:/);
      expect(await macPlain("C", macOf(afterRotation, ringProvider))).toBe(ringSecret);
      expect(await formatsOf("C")).toEqual(
        new Set([
          "mac_credential:ring:v1",
          "mac_credential:legacy:-",
          "mac_credential:ring:v2",
          "clearinghouse:ring:v1",
        ]),
      );

      const report = await backfill("C");

      expect(report.activeKeyId).toBe("v2");
      expect(report.complete).toBe(true);
      expect(await formatsOf("C")).toEqual(
        new Set(["mac_credential:ring:v2", "clearinghouse:ring:v2"]),
      );
      await dropPriorDeks("C");
      const cells = await macCells("C");
      expect(await macPlain("C", macOf(cells, ringProvider))).toBe(ringSecret);
      expect(await macPlain("C", macOf(cells, legacyProvider))).toBe(legacySecret);
      expect(await macPlain("C", macOf(cells, freshProvider))).toBe(freshSecret);
      expect((await chCell("C")).secret_cipher).toMatch(/^v2:/);
    });

    it("a value still under a dropped DEK version fails closed with one opaque refusal, and the backfill reports it", async () => {
      const secret = synthetic("rot-dropped");
      const provider = await saveMac("D", ringMac, secret);
      const stored = macOf(await macCells("D"), provider);
      await rotateRing("D");
      await dropPriorDeks("D");

      const refusal = await macPlain("D", stored).catch((e: unknown) => e as Error);

      expect(refusal).toBeInstanceOf(Error);
      const message = (refusal as Error).message;
      expect(message).toBe("MAC secret cipher: ciphertext failed authentication");
      for (const leak of [
        secret,
        stored.client_secret_cipher,
        org("D"),
        stored.id,
        KEK.toString("base64"),
      ]) {
        expect(message).not.toContain(leak);
      }
      const report = await backfill("D");
      expect(report.counts.mac_credential.failedKeyUnavailable).toBe(1);
      expect(report.complete).toBe(false);
      expect((await macCells("D"))[0]?.client_secret_cipher).toBe(stored.client_secret_cipher);
    });
  });

  it("nothing this suite printed to the console or recorded in the audit trail contains a secret or a stored value", async () => {
    const audit = await q("SELECT context, resource_id, event_type FROM audit_event");
    const captured = JSON.stringify([consoleLines, audit]);

    for (const value of secretsSeen) expect(captured).not.toContain(value);
    expect(secretsSeen.size).toBeGreaterThan(20);
  });
});
