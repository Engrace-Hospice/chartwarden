/**
 * CW-AC-21 — what OUR side does with a DoseSpot registration, proven through the REAL transmit worker, the REAL layered resolver and
 * the REAL HTTP client over REAL loopback sockets, on real Postgres as the NOBYPASSRLS `chartwarden_app` role.
 *
 * *** NOT VENDOR-VERIFIED. *** The vendor is `_loopback-dosespot-vendor.ts`, our double: every status and field name it serves is ours
 * or invented. A request reaches it only through `loopbackFetch`, which rewrites the registered hosts to 127.0.0.1 and refuses any
 * other, so nothing here can reach a real DoseSpot host. What this proves is what OUR code sends, to whom, and what it keeps; whether
 * DoseSpot accepts what is sent is the sandbox run (docs/runbooks/m12-dosespot-sandbox-readiness.md).
 *
 * The sealing itself (AES-256-GCM under the tenant key ring, the AAD binding) is proven on the real key ring in
 * m12-tenant-dosespot.live; here the cipher is a stub that hands back a per-org canary key, so the question is what happens to a key
 * OUR code holds in the clear.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m12:fail-closed:live
 */
import {
  createEnvTenantConfigResolver,
  createHttpDoseSpotClient,
  createLayeredTenantConfigResolver,
} from "@chartwarden/dosespot";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type ClinicSecretCipher,
  createDrizzleTenantConfigSource,
} from "../src/modules/12-dosespot/index";
import { type M12CronDeps, runTransmitNewRxForOrg } from "../src/modules/12-dosespot/jobs/index";
import {
  type Behaviour,
  type LoopbackVendor,
  type RecordedRequest,
  VENDOR_FIXTURES,
  loopbackFetch,
  startLoopbackVendor,
} from "./_loopback-dosespot-vendor";
import { type M12Live, ORG_A, ORG_B, setupM12Live } from "./_m12-live-harness";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const T0 = new Date();

const SANDBOX_HOST = "my.staging.dosespot.com"; // the public staging host the platform defaults to (environments.ts); rewritten to loopback
const PRODUCTION_HOST = "my.dosespot.com"; // as the existing tests configure it; rewritten to loopback
const ENV_HOST = "env.dosespot.com"; // the DOSESPOT_TENANT_CONFIGS fallback's host in these tests; rewritten to loopback

const CLINIC_KEY_OF: Record<string, string> = {
  [ORG_A]: "fc-clinic-key-A-CANARY-3b7e",
  [ORG_B]: "fc-clinic-key-B-CANARY-91d4",
};
const CLINIC_ID_OF: Record<string, string> = { [ORG_A]: "clinic-a", [ORG_B]: "clinic-b" };
const SUBSCRIPTION_KEY = "fc-subscription-key-CANARY-52aa";
const ENV_CLINIC_KEY = "fc-env-clinic-key-CANARY-c0de";
const BEARER = "fc-bearer-CANARY-77f0";
const VENDOR_FREE_TEXT = "FC-VENDOR-FREE-TEXT-CANARY-e5a1"; // only a vendor answer carries it; stands for a name or a drug in an error
const basic = (clinicId: string, key: string) =>
  `Basic ${Buffer.from(`${clinicId}:${key}`, "utf8").toString("base64")}`;

const envEntry = {
  baseUrl: `https://${ENV_HOST}/webapi/v2`,
  subscriptionKey: SUBSCRIPTION_KEY,
  clinicId: "clinic-env",
  clinicKey: ENV_CLINIC_KEY,
  serviceClinicianId: "900",
};

describe.skipIf(!DB_URL)(
  "CW-AC-21 DoseSpot registration over real sockets — LIVE Postgres, real worker, real resolver (NOT vendor-verified)",
  () => {
    let h: M12Live;
    let sandbox: LoopbackVendor;
    let production: LoopbackVendor;
    let envBound: LoopbackVendor;
    let warnings: Array<{ fields: Record<string, string | number>; message: string }> = [];
    let cipherOpens: "ok" | "corrupt" = "ok";
    let platformEnv: Record<string, string | undefined> = {};
    let envFallback: Record<string, unknown> | undefined;

    beforeAll(async () => {
      h = await setupM12Live(DB_URL as string);
      await h.seedPrescriber(ORG_A);
      await h.seedPrescriber(ORG_B);
    }, 240_000);
    afterAll(async () => {
      await h?.close();
    });
    beforeEach(async () => {
      sandbox = await startLoopbackVendor();
      production = await startLoopbackVendor();
      envBound = await startLoopbackVendor();
      warnings = [];
      cipherOpens = "ok";
      envFallback = undefined;
      platformEnv = {
        DOSESPOT_SANDBOX_ENABLED: "true",
        DOSESPOT_SUBSCRIPTION_KEY_SANDBOX: SUBSCRIPTION_KEY,
        DOSESPOT_SUBSCRIPTION_KEY_PRODUCTION: SUBSCRIPTION_KEY,
        DOSESPOT_BASE_URL_PRODUCTION: `https://${PRODUCTION_HOST}/webapi/v2`,
      };
      await h.admin.query("DELETE FROM medication_order_transmission");
      await h.admin.query("DELETE FROM dosespot_sync_queue");
      await h.admin.query("DELETE FROM medication_order");
      await h.admin.query("DELETE FROM dosespot_clinic_registration");
    });
    afterEach(async () => {
      await Promise.all([sandbox.stop(), production.stop(), envBound.stop()]);
    });

    const stubCipher: ClinicSecretCipher = {
      encrypt: async () => ({ cipher: "sealed", dekRef: "dek-1" }),
      decrypt: async (organizationId) => {
        if (cipherOpens === "corrupt")
          throw new Error("Unsupported state or unable to authenticate data");
        return { clinicKey: CLINIC_KEY_OF[organizationId] as string };
      },
    };
    const reached = () => [...sandbox.requests, ...production.requests, ...envBound.requests];
    const world = (preflight = true) => {
      const net = loopbackFetch({
        [SANDBOX_HOST]: sandbox.port,
        [PRODUCTION_HOST]: production.port,
        [ENV_HOST]: envBound.port,
      });
      const resolver = createLayeredTenantConfigResolver({
        source: createDrizzleTenantConfigSource({
          db: h.handle.db,
          cipher: stubCipher,
          platformEnv,
        }),
        fallback: createEnvTenantConfigResolver(
          envFallback === undefined ? {} : { DOSESPOT_TENANT_CONFIGS: JSON.stringify(envFallback) },
        ),
      });
      const deps: M12CronDeps = {
        db: h.handle.db,
        outbox: h.outbox,
        client: createHttpDoseSpotClient({
          resolver,
          fetch: net.fetch,
          sleep: async () => undefined,
          requestTimeoutMs: 2_000,
        }),
        ...(preflight ? { config: resolver } : {}),
        warn: (fields, message) => warnings.push({ fields, message }),
        now: () => T0,
      };
      return { net, deps };
    };
    const registration = async (
      org: string,
      status: "draft" | "registered" | "verified" | "active",
      environment: "sandbox" | "production" = "sandbox",
    ) => {
      const registered = status !== "draft";
      await h.admin.query(
        `INSERT INTO dosespot_clinic_registration (organization_id, environment, status, clinic_id, service_clinician_id,
           secret_cipher, secret_dek_ref, registered_at, registered_by_membership_id, verified_at, verified_by_membership_id,
           activated_at, activated_by_membership_id, set_by_membership_id)
         VALUES ($1,$2,$3,$4,'900',$5,$6, CASE WHEN $7 THEN now() END, CASE WHEN $7 THEN $8::uuid END,
           CASE WHEN $3 IN ('verified','active') THEN now() END, CASE WHEN $3 IN ('verified','active') THEN $8::uuid END,
           CASE WHEN $3 = 'active' THEN now() END, CASE WHEN $3 = 'active' THEN $8::uuid END, $8)`,
        [
          org,
          environment,
          status,
          registered ? CLINIC_ID_OF[org] : null,
          registered ? "sealed" : null,
          registered ? "dek-1" : null,
          registered,
          h.memberOf[org],
        ],
      );
    };
    const queued = async (org = ORG_A) => {
      const patientId = await h.seedPatient(org, { synced: "501" });
      return h.seedOrder({
        org,
        patientId,
        status: "queued_for_transmission",
        sendState: "queued",
      });
    };
    const orderRow = async (id: string) =>
      (
        await h.q(
          "SELECT status, dosespot_send_state s, dosespot_prescription_id rx FROM medication_order WHERE id=$1",
          [id],
        )
      )[0];
    const txRow = async (id: string | null) =>
      (await h.q("SELECT * FROM medication_order_transmission WHERE id=$1", [id]))[0];

    /** A Postgres ARE treats a backslash before a non-alphanumeric as that character, so every non-alphanumeric is escaped. */
    const asPattern = (needles: readonly string[]) =>
      needles.map((n) => n.replace(/[^A-Za-z0-9]/g, "\\$&")).join("|");
    /**
     * No secret and no vendor free-text canary is in ANY base table of the schema (read as a superuser, as `to_jsonb(row)` text: a `bytea` column
     * would show as hex and not match), in any outbox payload (a table too), or in a warning line the worker logged. Patient data is not swept
     * for: those tables legitimately hold it.
     */
    const expectNoCanary = async () => {
      const needles = [
        CLINIC_KEY_OF[ORG_A] as string,
        SUBSCRIPTION_KEY,
        BEARER,
        VENDOR_FREE_TEXT,
        Buffer.from(`clinic-a:${CLINIC_KEY_OF[ORG_A]}`, "utf8").toString("base64"),
      ];
      const tables = await h.q(
        `SELECT format('%I.%I', n.nspname, c.relname) AS fq
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')`,
      );
      expect(tables.length).toBeGreaterThan(50); // the sweep really covers the schema
      const pattern = asPattern(needles);
      const hits: string[] = [];
      for (const { fq } of tables) {
        const r = await h.admin.query(
          `SELECT count(*)::int AS n FROM ${fq as string} x WHERE to_jsonb(x)::text ~ $1`,
          [pattern],
        );
        if ((r.rows[0]?.n as number) > 0) hits.push(fq as string);
      }
      expect(hits, `a canary reached these tables: ${hits.join(", ")}`).toEqual([]);
      const logged = JSON.stringify(warnings);
      for (const needle of needles) expect(logged).not.toContain(needle);
      // the instrument works, through the same escaping: it sees a value that IS stored (the clinic id is a column of the registration row)
      const control = await h.admin.query(
        "SELECT count(*)::int AS n FROM dosespot_clinic_registration x WHERE to_jsonb(x)::text ~ $1",
        [asPattern(["clinic-a"])],
      );
      expect(control.rows[0]?.n).toBe(1);
    };

    // ── nothing is sent unless the registration is live, whatever else is configured ────────────────────────────────────────────
    describe("nothing reaches the vendor unless the tenant's registration is live", () => {
      const notLive: ReadonlyArray<readonly [string, () => Promise<void>]> = [
        ["no registration row and no env entry", async () => undefined],
        ["a draft row", () => registration(ORG_A, "draft")],
        ["a registered row (saved, never tested)", () => registration(ORG_A, "registered")],
        [
          "a verified row (tested, never activated, or deactivated)",
          () => registration(ORG_A, "verified"),
        ],
        [
          "an active SANDBOX row while the platform's sandbox flag is off",
          async () => {
            await registration(ORG_A, "active");
            platformEnv.DOSESPOT_SANDBOX_ENABLED = "false";
          },
        ],
        [
          "an active PRODUCTION row while DOSESPOT_PRODUCTION_ENABLED is unset (the platform has a production host)",
          () => registration(ORG_A, "active", "production"),
        ],
        [
          "an active production row with the flag set but NO production host configured",
          async () => {
            await registration(ORG_A, "active", "production");
            platformEnv.DOSESPOT_PRODUCTION_ENABLED = "true";
            platformEnv.DOSESPOT_BASE_URL_PRODUCTION = undefined;
          },
        ],
        [
          "an active row whose sealed key cannot be opened",
          async () => {
            await registration(ORG_A, "active");
            cipherOpens = "corrupt";
          },
        ],
        [
          "a verified row of the tenant whose DOSESPOT_TENANT_CONFIGS entry is complete (a row is served by itself alone)",
          async () => {
            await registration(ORG_A, "verified");
            envFallback = { [ORG_A]: envEntry };
          },
        ],
      ];
      for (const preflight of [true, false])
        it.each(notLive)(
          `%s (${preflight ? "the worker's pre-claim check on" : "no pre-claim check, so the client's own resolution refuses"}): no request on the wire, the order stays queued, no retry is spent`,
          async (_name, arrange) => {
            const { orderId, transmissionId } = await queued();
            await arrange();
            const { net, deps } = world(preflight);
            await runTransmitNewRxForOrg(deps, ORG_A);
            expect(reached()).toEqual([]);
            expect(net.unrouted).toEqual([]);
            expect(await orderRow(orderId)).toMatchObject({
              status: "queued_for_transmission",
              s: "queued",
            });
            const t = await txRow(transmissionId);
            expect(t.retry_count).toBe(0);
            expect(t.transmission_failed_at).toBeNull();
          },
        );

      it("control: an active sandbox row with the flag on sends the order, as the row's own clinic, and nowhere else", async () => {
        const { orderId } = await queued();
        await registration(ORG_A, "active");
        const { net, deps } = world();
        expect(await runTransmitNewRxForOrg(deps, ORG_A)).toMatchObject({
          claimed: 1,
          transmitted: 1,
        });
        expect(await orderRow(orderId)).toMatchObject({ status: "transmitted" });
        expect(sandbox.requests.map((r) => r.route)).toEqual(["token", "create", "send"]);
        expect(production.requests).toEqual([]);
        expect(envBound.requests).toEqual([]);
        expect(net.unrouted).toEqual([]);
        expect(sandbox.of("token")[0]?.headers.authorization).toBe(
          basic("clinic-a", CLINIC_KEY_OF[ORG_A] as string),
        );
      });

      it("control: an active PRODUCTION row sends only once the platform sets the flag AND names the host", async () => {
        await queued();
        await registration(ORG_A, "active", "production");
        platformEnv.DOSESPOT_PRODUCTION_ENABLED = "true";
        const { deps } = world();
        expect(await runTransmitNewRxForOrg(deps, ORG_A)).toMatchObject({ transmitted: 1 });
        expect(production.requests.map((r) => r.route)).toEqual(["token", "create", "send"]);
        expect(sandbox.requests).toEqual([]);
      });
    });

    // ── the env fallback serves a tenant with NO row, and only that tenant ──────────────────────────────────────────────────────
    it("a tenant with no row is served by its DOSESPOT_TENANT_CONFIGS entry (that host, that key), and a tenant with a row never is", async () => {
      envFallback = { [ORG_A]: envEntry, [ORG_B]: envEntry };
      await registration(ORG_B, "draft"); // ORG_B has a row, so its env entry must never serve it
      await queued(ORG_A);
      await queued(ORG_B);
      const { deps } = world();
      expect(await runTransmitNewRxForOrg(deps, ORG_A)).toMatchObject({ transmitted: 1 });
      const afterA = envBound.requests.length;
      expect(envBound.of("token")[0]?.headers.authorization).toBe(
        basic("clinic-env", ENV_CLINIC_KEY),
      );
      await runTransmitNewRxForOrg(deps, ORG_B);
      expect(envBound.requests.length).toBe(afterA);
      expect(sandbox.requests).toEqual([]);
    });

    // ── tenant isolation on the wire ───────────────────────────────────────────────────────────────────────────────────────────
    it("two live tenants: each order goes out under its own tenant's clinic and key, and never carries the other's", async () => {
      await registration(ORG_A, "active");
      await registration(ORG_B, "active");
      await queued(ORG_A);
      await queued(ORG_B);
      const { deps } = world();
      expect(await runTransmitNewRxForOrg(deps, ORG_A)).toMatchObject({
        claimed: 1,
        transmitted: 1,
      });
      const aRequests = [...sandbox.requests];
      expect(await runTransmitNewRxForOrg(deps, ORG_B)).toMatchObject({
        claimed: 1,
        transmitted: 1,
      });
      const bRequests = sandbox.requests.slice(aRequests.length);
      expect(aRequests[0]?.headers.authorization).toBe(
        basic("clinic-a", CLINIC_KEY_OF[ORG_A] as string),
      );
      expect(bRequests[0]?.headers.authorization).toBe(
        basic("clinic-b", CLINIC_KEY_OF[ORG_B] as string),
      );
      expect(JSON.stringify(bRequests)).not.toContain(CLINIC_KEY_OF[ORG_A] as string);
      expect(JSON.stringify(aRequests)).not.toContain(CLINIC_KEY_OF[ORG_B] as string);
    });

    // ── the clinic key leaves the process in one request only ──────────────────────────────────────────────────────────────────
    it("the clinic key goes to the vendor in the token request only: no create or send carries it", async () => {
      await registration(ORG_A, "active");
      await queued();
      const { deps } = world();
      await runTransmitNewRxForOrg(deps, ORG_A);
      const key = CLINIC_KEY_OF[ORG_A] as string;
      expect(sandbox.of("token").length).toBeGreaterThan(0);
      for (const request of sandbox.requests.filter((r) => r.route !== "token"))
        expect(
          JSON.stringify(request),
          `a ${request.route} request carries the clinic key`,
        ).not.toContain(key);
      expect(new URLSearchParams(sandbox.of("token")[0]?.body).get("Password")).toBe(key);
    });

    // ── what the vendor says, and what it was told, is kept nowhere ────────────────────────────────────────────────────────────
    it("a vendor that echoes everything: no key, token, header or vendor free text is in ANY table, any outbox payload or any log line", async () => {
      await registration(ORG_A, "active");
      const echo =
        (status: number, delivers: boolean) =>
        (request: RecordedRequest): Behaviour => ({
          kind: "json",
          status,
          delivers,
          body: {
            Result: {
              ResultCode: "ERROR",
              ResultDescription: `rejected ${String(request.headers.authorization)} / ${String(request.headers["subscription-key"])} / ${VENDOR_FREE_TEXT} / ${BEARER} / ${request.body}`,
            },
          },
        });
      sandbox.script("token", {
        kind: "json",
        status: 200,
        body: { access_token: BEARER, expires_in: VENDOR_FIXTURES.tokenOk.body.expires_in },
      });
      // four orders: one succeeds, one is refused at the create (400), one is held at the send (500), one is refused at the send (422)
      // the Nth create / send of the run, whichever order the worker takes the orders in
      sandbox.script("create", (request, n) =>
        n === 2 ? echo(400, false)(request) : { kind: "json", status: 200, body: { Id: 9100 + n } },
      );
      sandbox.script("send", (request, n) => {
        if (n === 2) return echo(500, true)(request);
        if (n === 3) return echo(422, false)(request);
        const ids = (JSON.parse(request.body) as { prescriptionIds: number[] }).prescriptionIds;
        return { kind: "json", status: 200, body: ids.map((Id) => ({ Id })), delivers: true };
      });
      for (let i = 0; i < 4; i += 1) await queued();
      const { deps } = world();
      expect(await runTransmitNewRxForOrg(deps, ORG_A)).toMatchObject({ claimed: 4 });
      const outcomes = await h.q("SELECT status FROM medication_order WHERE organization_id=$1", [
        ORG_A,
      ]);
      expect(new Set(outcomes.map((o) => o.status as string)).size).toBeGreaterThan(1); // the failures really ran

      expect(sandbox.of("create")).toHaveLength(4);
      expect(sandbox.of("send")).toHaveLength(3);
      await expectNoCanary();
    });

    it("a vendor whose TOKEN endpoint echoes the clinic key and the Basic header: nothing of it is in ANY table, outbox payload or warning line", async () => {
      await registration(ORG_A, "active");
      sandbox.script(
        "token",
        (request): Behaviour => ({
          kind: "json",
          status: 401,
          body: {
            error: "invalid_client",
            error_description: `bad ${String(request.headers.authorization)} / ${String(request.headers["subscription-key"])} / ${VENDOR_FREE_TEXT} / ${request.body}`,
          },
        }),
      );
      await queued();
      await queued();
      const { deps } = world();
      const out = await runTransmitNewRxForOrg(deps, ORG_A);
      expect(out.transmitted).toBe(0);
      expect(sandbox.of("token").length).toBeGreaterThan(0); // the echo really ran
      expect(sandbox.of("create")).toHaveLength(0);
      await expectNoCanary();
    });
  },
);
