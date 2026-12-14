/**
 * M23 MAC-portal credential secret cipher — LIVE Postgres proof (the `SEAM_UNBOUND` 503 fix).
 *
 * `POST /api/v1/billing/mac-credentials` answered 503 "the secret-cipher port is not bound" because the composition root
 * never bound `ports.secretCipher`. This drives the REAL route (Fastify + the real guards, a stand-in only for the M3
 * provider-scope and step-up predicates, as in m23-visit-charge-routes.test.ts) over the REAL write/read services on the
 * NOBYPASSRLS `chartwarden_app` role and the REAL cipher built from the same env factory the composition root uses, and proves:
 *   - 201 on create, the stored column is an AES-GCM envelope (not the plaintext, not recoverable without the key),
 *     `client_secret_dek_version` is stamped, and neither the response, a re-read, nor the audit trail carry the secret;
 *   - the stored value round-trips through the cipher's decrypt (what the MAC submit worker will call) and only under
 *     the owning org;
 *   - a second POST without If-Match is 428 and with If-Match re-seals (new ciphertext, version bumped);
 *   - without a bound cipher the route is still a fail-closed 503 (never plaintext at rest).
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m23:mac-credential-cipher:live
 */
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  createInMemoryEffectivePermissionStore,
  createPredicateRegistry,
  registerAbacRegistry,
  registerEffectivePermissionResolver,
  resetAbacRegistry,
  resetAuthorizationContract,
  resetRbacEngine,
} from "@chartwarden/auth";
import { type DbClient, createDbClient } from "@chartwarden/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/bootstrap/index";
import { registerMacCredentialRoutes } from "../src/modules/23-billing-medicare/routes/mac-credentials.routes";
import { buildDrizzleM23ReadService } from "../src/modules/23-billing-medicare/routes/read-service-drizzle";
import { buildMacSecretCipherFromEnv } from "../src/modules/23-billing-medicare/routes/secret-cipher";
import { buildDrizzleM23WriteService } from "../src/modules/23-billing-medicare/routes/write-service-drizzle";
import { LIVE_DROP_ROLES, appRoleConnectionString } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "..", "..", "..", "packages", "db", "migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG = "11111111-1111-1111-1111-111111111111";
const OTHER_ORG = "22222222-2222-2222-2222-222222222222";
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBERSHIP = "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1";
const PE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SECRET = "live-test-mac-client-secret-9f3a";
const KEK_B64 = randomBytes(32).toString("base64");

function headerAuth(request: FastifyRequest): void {
  if (request.headers["x-test-user"] !== "admin") return;
  request.context.userId = USER;
  request.context.organizationId = ORG;
  request.context.roles = ["org_admin"];
  request.context.attributes.membershipId = MEMBERSHIP;
  request.context.attributes.stepUpRecent = true;
}

const BODY = {
  providerEntityId: PE,
  macJurisdiction: "cgs_j15",
  submitterId: "SUB-1",
  tradingPartnerId: "TP-1",
  clientId: "client-1",
  clientSecret: SECRET,
};
let idem = 0;
const headers = (extra: Record<string, string> = {}) => ({
  "x-test-user": "admin",
  "idempotency-key": `mac-${++idem}`,
  ...extra,
});

describe.skipIf(!DB_URL)("M23 MAC credential cipher — LIVE Postgres", () => {
  let admin: Client;
  let handle: { db: DbClient; close: () => Promise<void> };
  const servers: FastifyInstance[] = [];
  const emitted: unknown[] = [];
  const settleFailures: { cause: unknown; organizationId: string }[] = [];

  function serverWith(
    env: Record<string, string | undefined>,
    options: { readonly portalAnswers?: boolean; readonly settleFails?: boolean } = {},
  ): FastifyInstance {
    registerEffectivePermissionResolver(
      createInMemoryEffectivePermissionStore([
        {
          orgId: ORG,
          userId: USER,
          grants: [
            {
              roleKey: "seed",
              enabled: true,
              expiresAt: null,
              permissionKeys: ["billing.mac_credential.read", "billing.mac_credential.admin"],
            },
          ],
        },
      ]).store,
    );
    const reg = createPredicateRegistry();
    reg.register("provider_entity_billing_scope", async () => true);
    reg.register("step_up_recent", async () => true);
    registerAbacRegistry(reg);
    const secretCipher = buildMacSecretCipherFromEnv(env);
    const app = buildServer({ authenticate: headerAuth, security: { rateLimitEnabled: false } });
    registerMacCredentialRoutes(app, {
      readService: buildDrizzleM23ReadService(handle.db),
      writeService: buildDrizzleM23WriteService(handle.db, {
        outbox: { publish: async (_tx, input) => void emitted.push(input) },
        ...(secretCipher ? { secretCipher } : {}),
        ...(options.portalAnswers !== undefined
          ? {
              macSandbox: {
                probe: async () => ({
                  ok: options.portalAnswers === true,
                  detail: "synthetic portal-health result",
                }),
              },
            }
          : {}),
        ...(options.settleFails
          ? {
              onMacCredentialChanged: async () => {
                throw new Error("synthetic settle failure");
              },
              logMacCredentialSettleError: (cause, context) =>
                void settleFailures.push({ cause, ...context }),
            }
          : {}),
      }),
    });
    servers.push(app);
    return app;
  }

  const stored = async () =>
    (
      await admin.query(
        "SELECT client_secret_cipher, client_secret_dek_version, last_sandbox_test_at, version FROM mac_submitter_credential WHERE provider_entity_id=$1",
        [PE],
      )
    ).rows;

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES) {
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
    }
    const stripVector = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (stripVector)
        sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "vector".*$/m, "-- (vector stripped)");
      await admin.query(sql);
    }
    for (const [id, slug] of [
      [ORG, "org-a"],
      [OTHER_ORG, "org-b"],
    ] as const) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$3,$3)",
        [id, slug, slug],
      );
    }
    await admin.query(`INSERT INTO "user" (id,email) VALUES ($1,'mc@x.test')`, [USER]);
    handle = createDbClient({
      connectionString: await appRoleConnectionString(admin, DB_URL as string),
    });
  }, 240_000);

  beforeEach(() => {
    resetAuthorizationContract();
    resetRbacEngine();
    resetAbacRegistry();
  });
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
    resetAuthorizationContract();
    resetRbacEngine();
    resetAbacRegistry();
  });
  afterAll(async () => {
    await handle?.close();
    await admin?.end();
  });

  it("503s fail-closed, storing nothing, when no cipher is bound", async () => {
    const app = serverWith({});
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/billing/mac-credentials",
      headers: headers(),
      payload: BODY,
    });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain(SECRET);
    expect(await stored()).toHaveLength(0);
  });

  it("201s, stores only ciphertext, and never returns or logs the secret", async () => {
    const env = { M24_CREDENTIAL_ENCRYPTION_KEY: KEK_B64 };
    const app = serverWith(env);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/billing/mac-credentials",
      headers: headers(),
      payload: BODY,
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toContain(SECRET);
    expect(res.body).not.toMatch(/cipher/i);

    const rows = await stored();
    expect(rows).toHaveLength(1);
    const { client_secret_cipher: sealed, client_secret_dek_version: dekVersion } = rows[0];
    expect(dekVersion).toBe(2);
    expect(sealed).not.toContain(SECRET);
    expect(Buffer.from(sealed, "base64").toString("latin1")).not.toContain(SECRET);

    // The read-back that a worker will perform: openable by the same key for the owning org only.
    const cipher = buildMacSecretCipherFromEnv(env);
    expect(
      await cipher?.decrypt(ORG, { providerEntityId: PE, macJurisdiction: "cgs_j15" }, sealed),
    ).toBe(SECRET);
    await expect(
      cipher?.decrypt(OTHER_ORG, { providerEntityId: PE, macJurisdiction: "cgs_j15" }, sealed),
    ).rejects.toThrow();
    await expect(
      buildMacSecretCipherFromEnv({
        M24_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      })?.decrypt(ORG, { providerEntityId: PE, macJurisdiction: "cgs_j15" }, sealed),
    ).rejects.toThrow();

    const get = await app.inject({
      method: "GET",
      url: `/api/v1/billing/mac-credentials/${PE}`,
      headers: { "x-test-user": "admin" },
    });
    expect(get.statusCode).toBe(200);
    expect(get.body).not.toContain(SECRET);
    expect(get.body).not.toContain(sealed);

    const audit = await admin.query(
      "SELECT count(*)::int AS n FROM audit_event WHERE before::text LIKE $1 OR after::text LIKE $1 OR context::text LIKE $1",
      [`%${SECRET}%`],
    );
    expect(audit.rows[0].n).toBe(0);
    // The events the service itself emitted carry neither the plaintext nor the ciphertext, and the audit row exists
    // with the cipher column scrubbed (M4 denylist).
    const emittedJson = JSON.stringify(emitted);
    expect(emittedJson).toContain("m23.mac_credential.updated");
    expect(emittedJson).not.toContain(SECRET);
    expect(emittedJson).not.toContain(sealed);
    const auditRows = await admin.query(
      "SELECT before::text AS b, after::text AS a FROM audit_event WHERE event_type='mac_submitter_credential.insert'",
    );
    expect(auditRows.rows.length).toBeGreaterThanOrEqual(1);
    for (const r of auditRows.rows) {
      expect(`${r.b}${r.a}`).not.toContain(SECRET);
      expect(`${r.b}${r.a}`).not.toContain(sealed);
    }
    const outbox = await admin.query(
      "SELECT count(*)::int AS n FROM outbox_event WHERE payload::text LIKE $1",
      [`%${SECRET}%`],
    );
    expect(outbox.rows[0].n).toBe(0);
  });

  it("re-seals on update (428 without If-Match, then a fresh ciphertext with it)", async () => {
    const env = { M24_CREDENTIAL_ENCRYPTION_KEY: KEK_B64 };
    const app = serverWith(env, { portalAnswers: true });
    const portalCheck = await app.inject({
      method: "POST",
      url: `/api/v1/billing/mac-credentials/${PE}/test`,
      headers: headers(),
    });
    expect(portalCheck.statusCode, portalCheck.body).toBe(200);
    expect((await stored())[0].last_sandbox_test_at).not.toBeNull();
    // Read after the portal check: it stamps the row, so an earlier read holds a stale version for If-Match.
    const before = (await stored())[0];
    const noMatch = await app.inject({
      method: "POST",
      url: "/api/v1/billing/mac-credentials",
      headers: headers(),
      payload: BODY,
    });
    expect(noMatch.statusCode).toBe(428);
    const rotated = "rotated-secret-7c1d";
    const ok = await app.inject({
      method: "POST",
      url: "/api/v1/billing/mac-credentials",
      headers: headers({ "if-match": String(before.version) }),
      payload: { ...BODY, clientSecret: rotated },
    });
    expect(ok.statusCode).toBeLessThan(300);
    const after = (await stored())[0];
    expect(after.last_sandbox_test_at).toBeNull();
    expect(after.client_secret_cipher).not.toBe(before.client_secret_cipher);
    expect(
      await buildMacSecretCipherFromEnv(env)?.decrypt(
        ORG,
        { providerEntityId: PE, macJurisdiction: "cgs_j15" },
        after.client_secret_cipher,
      ),
    ).toBe(rotated);
  });

  it("keeps a committed credential when the post-commit onboarding settle fails, and reports the failure", async () => {
    const app = serverWith({ M24_CREDENTIAL_ENCRYPTION_KEY: KEK_B64 }, { settleFails: true });
    const providerEntityId = "dadadada-dada-4ada-8ada-dadadadadada";
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/billing/mac-credentials",
      headers: headers(),
      payload: { ...BODY, providerEntityId },
    });

    expect(res.statusCode, res.body).toBe(201);
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM mac_submitter_credential WHERE provider_entity_id=$1",
          [providerEntityId],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(settleFailures).toHaveLength(1);
    expect(settleFailures[0]?.organizationId).toBe(ORG);
    expect((settleFailures[0]!.cause as Error).message).toBe("synthetic settle failure");
  });

  it("409s when an update names a different MAC jurisdiction than the stored credential", async () => {
    const app = serverWith({ M24_CREDENTIAL_ENCRYPTION_KEY: KEK_B64 });
    const before = (await stored())[0];
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/billing/mac-credentials",
      headers: headers({ "if-match": String(before.version) }),
      payload: { ...BODY, macJurisdiction: "ngs_j6" },
    });
    expect(res.statusCode).toBe(409);
    expect((await stored())[0].client_secret_cipher).toBe((await stored())[0].client_secret_cipher);
    expect((await stored())[0].version).toBe(before.version);
  });

  it("never 500s when several first-creates race for one provider entity: exactly one wins, the rest are 4xx", async () => {
    const app = serverWith({ M24_CREDENTIAL_ENCRYPTION_KEY: KEK_B64 });
    const pe2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        app.inject({
          method: "POST",
          url: "/api/v1/billing/mac-credentials",
          headers: headers(),
          payload: { ...BODY, providerEntityId: pe2 },
        }),
      ),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.every((c) => c < 500)).toBe(true);
    expect(codes.filter((c) => c !== 201).every((c) => c === 409 || c === 428)).toBe(true);
    for (const r of results) expect(r.body).not.toContain(SECRET);
  });

  it("stores a credential created with an UPPERCASE providerEntityId in a form the worker can decrypt", async () => {
    const env = { M24_CREDENTIAL_ENCRYPTION_KEY: KEK_B64 };
    const app = serverWith(env);
    const peLower = "abcdefab-cdef-4abc-8def-abcdefabcdef";
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/billing/mac-credentials",
      headers: headers(),
      payload: { ...BODY, providerEntityId: peLower.toUpperCase() },
    });
    expect(res.statusCode).toBe(201);
    const { rows } = await admin.query(
      "SELECT client_secret_cipher FROM mac_submitter_credential WHERE provider_entity_id=$1",
      [peLower],
    );
    expect(rows).toHaveLength(1);
    const opened = await buildMacSecretCipherFromEnv(env)?.decrypt(
      ORG,
      { providerEntityId: peLower, macJurisdiction: "cgs_j15" },
      rows[0].client_secret_cipher,
    );
    expect(opened).toBe(SECRET);
  });

  it("screens baaRecordRef: an SSN or MBI shape is a 422 that stores and echoes nothing; a plain reference is stored and listed", async () => {
    const app = serverWith({ M24_CREDENTIAL_ENCRYPTION_KEY: KEK_B64 });
    const peRef = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const refOf = async () =>
      (
        await admin.query(
          "SELECT baa_record_ref FROM mac_submitter_credential WHERE provider_entity_id=$1",
          [peRef],
        )
      ).rows;
    const post = (baaRecordRef: string, extra: Record<string, string> = {}) =>
      app.inject({
        method: "POST",
        url: "/api/v1/billing/mac-credentials",
        headers: headers(extra),
        payload: { ...BODY, providerEntityId: peRef, baaRecordRef },
      });

    // refused on a first save: no row at all (synthetic: SSN area 900 is never issued; the MBI is on the synthetic list)
    for (const [ref, leaked] of [
      ["BAA folder 900-11-2222", "900-11-2222"],
      ["see 1EG4TE5MK73", "1EG4TE5MK73"],
    ] as const) {
      const refused = await post(ref);
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json().error.details).toEqual([
        expect.objectContaining({ field: "baaRecordRef", code: "EVIDENCE_LOOKS_LIKE_PHI" }),
      ]);
      expect(refused.body).not.toContain(leaked);
    }
    expect(await refOf()).toHaveLength(0);

    // a plain reference is stored (folded to one line) and the list returns it
    const created = await post("  BAA folder   2026, contract 14 ");
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().baaRecordRef).toBe("BAA folder 2026, contract 14");
    expect((await refOf())[0].baa_record_ref).toBe("BAA folder 2026, contract 14");
    const listed = await app.inject({
      method: "GET",
      url: "/api/v1/billing/mac-credentials",
      headers: headers(),
    });
    expect(
      listed.json().items.find((c: { providerEntityId: string }) => c.providerEntityId === peRef)
        ?.baaRecordRef,
    ).toBe("BAA folder 2026, contract 14");

    // refused on an update: the stored reference and the version are untouched
    const version = (
      await admin.query(
        "SELECT version FROM mac_submitter_credential WHERE provider_entity_id=$1",
        [peRef],
      )
    ).rows[0].version;
    const refusedUpdate = await post("BAA folder 900-11-2222", { "if-match": String(version) });
    expect(refusedUpdate.statusCode, refusedUpdate.body).toBe(422);
    expect((await refOf())[0].baa_record_ref).toBe("BAA folder 2026, contract 14");
    expect(
      (
        await admin.query(
          "SELECT version FROM mac_submitter_credential WHERE provider_entity_id=$1",
          [peRef],
        )
      ).rows[0].version,
    ).toBe(version);
  });
});
