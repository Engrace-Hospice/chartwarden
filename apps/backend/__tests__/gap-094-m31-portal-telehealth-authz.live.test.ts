/**
 * GAP-094 — M31 portal telehealth join/leave is bound to the SESSION's granted patient, LIVE Postgres.
 *
 * `POST /api/v1/portal/telehealth/visits/:visitId/{join,leave}` used to authorize on the visit id from the
 * URL alone: any portal session in the org could join (and flip the lifecycle of) ANOTHER patient's visit.
 * The route guard and both handlers now compare the visit's own patient with the session's
 * `sessionPatientId` (404 on mismatch — the portal never discloses another patient's visit), and the
 * `telehealth_consent_active` predicate refuses a visit whose patient is not the session's.
 *
 * This suite mounts the REAL `registerTelehealthRoutes` on a real Fastify server (real RBAC + ABAC engine),
 * over the real Drizzle `PortalStore`, the real `portal_access_grant` resolver and the real M39
 * `ConsentEvaluator` over seeded `consent_record` rows — all as the NOBYPASSRLS `chartwarden_app` role; fixtures
 * are seeded as the superuser. Only the video-vendor adapter (an external system) is a fixture. The
 * The lifecycle writes use M31's catalog-validating transactional publisher, and this suite injects the real
 * PostgreSQL idempotency store so concurrent same-key joins prove both one business event and no bearer replay.
 *
 * Why this harness can fail (not vacuous): the first test proves the connection is RLS-enforced, and the
 * cross-patient case asserts the visit row is byte-for-byte unchanged in Postgres afterwards — the pre-fix
 * route answered 200 and advanced `lifecycle_state` to `patient_joined`, so that assertion is red against
 * the unfixed code. The own-patient case proves the same server still lets the legitimate session in.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m31:portal-telehealth-authz:live
 * For a local PG without pgvector: also set CHARTWARDEN_TEST_NO_PGVECTOR=1.
 */
import { randomUUID } from "node:crypto";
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
import { createDbClient } from "@chartwarden/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer, registerSeam } from "../src/bootstrap/index";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import { createDbIdempotencyStore } from "../src/bootstrap/plugins/idempotency-store-db";
import {
  type PortalAbacPorts,
  buildPortalAbacPredicates,
} from "../src/modules/31-portal/abac-predicates";
import { type M31OutboxPublisher, createM31EventEmitter } from "../src/modules/31-portal/events";
import {
  M31_OUTBOX_EVENTS,
  M31_PERMISSION_KEY_LIST,
  type TelehealthAdapterPort,
  buildPortalAbacResolverFromStore,
} from "../src/modules/31-portal/index";
import {
  createVendorSwitchOffSweep,
  endVisitsForRevokedConsent,
} from "../src/modules/31-portal/jobs/telehealth-switch-off-sweep";
import { registerTelehealthRoutes } from "../src/modules/31-portal/routes/mount";
import { buildDrizzlePortalStore } from "../src/modules/31-portal/routes/store";
import type { M17VisitForRoom } from "../src/modules/31-portal/telehealth/room-mint";
import { createDbConsentEvaluator } from "../src/modules/39-consent/consent-store-db";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG_A = "11111111-1111-1111-1111-111111111194";
const ORG_B = "22222222-2222-2222-2222-222222222294";

function headerAuth(request: FastifyRequest): void {
  const user = request.headers["x-test-user"];
  if (typeof user !== "string" || user.length === 0) return;
  request.context.userId = user;
  const org = request.headers["x-test-org"];
  request.context.organizationId = typeof org === "string" ? org : "";
  const roles = request.headers["x-test-roles"];
  request.context.roles = typeof roles === "string" && roles.length > 0 ? roles.split(",") : [];
  const sessionClass = request.headers["x-test-session-class"];
  if (typeof sessionClass === "string" && sessionClass.length > 0) {
    request.context.attributes.sessionClass = sessionClass;
  }
  const account = request.headers["x-test-portal-account"];
  if (typeof account === "string" && account.length > 0) {
    request.context.attributes.portalAccountId = account;
  }
  const patient = request.headers["x-test-portal-patient"];
  if (typeof patient === "string" && patient.length > 0) {
    request.context.attributes.sessionPatientId = patient;
  }
}

const VENDOR: TelehealthAdapterPort = {
  vendor: "daily_co",
  async mintParticipantToken() {
    tokenMintCount += 1;
    await duringTokenMint?.();
    if (tokenMintBarrier) {
      tokenMintEntered?.();
      await tokenMintBarrier;
    }
    return { token: "tok-094", expiresAt: new Date(Date.now() + 60_000).toISOString() };
  },
  async endRoom(roomId) {
    closedRooms.push(roomId);
  },
  async mintRoom({ telehealthVisitId }) {
    await duringRoomMint?.();
    return {
      vendorRoomId: `room-${telehealthVisitId}`,
      vendorRoomUrl: `https://rooms.test/${telehealthVisitId}`,
    };
  },
  async startRecording() {
    return { vendorRecordingId: "rec-094" };
  },
  async stopRecording() {
    return { recordingUrl: "https://vendor.invalid/rec", durationSec: 1 };
  },
  verifyWebhookSignature() {
    return true;
  },
};
let tokenMintCount = 0;
const closedRooms: string[] = [];
/** Test hooks: what happens while a vendor call is in flight. */
let duringTokenMint: (() => Promise<void>) | null = null;
let duringRoomMint: (() => Promise<void>) | null = null;
const m17Visits = new Map<string, M17VisitForRoom>();
let tokenMintBarrier: Promise<void> | null = null;
let tokenMintEntered: (() => void) | null = null;

interface PortalFixture {
  readonly userId: string;
  readonly accountId: string;
  readonly patientId: string;
  readonly visitId: string;
}

interface FixtureOptions {
  readonly org?: string;
  readonly grantRevoked?: boolean;
  readonly portalAccessConsent?: "active" | "revoked";
  readonly telehealthConsent?: "active" | "revoked";
}

// The join route opens the sealed vendor-room columns (GAP-095), so the live suite binds a cipher and seeds
// rows sealed the same way. A transparent stub is enough here: this suite proves AUTHZ over a real database,
// not the AES envelope (portal-crypto has its own tests).
const ROOM_CIPHER = {
  async encrypt(_org: string, column: string, plaintext: string) {
    return `sealed:${column}:${plaintext}`;
  },
  async decrypt(_org: string, column: string, envelope: string) {
    if (roomDecryptFails) throw new Error("synthetic room decrypt failure");
    const prefix = `sealed:${column}:`;
    if (!envelope.startsWith(prefix)) throw new Error("foreign envelope");
    return envelope.slice(prefix.length);
  },
};
let roomDecryptFails = false;

describe.skipIf(!DB_URL)("GAP-094 M31 portal telehealth authz — LIVE Postgres", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  let app: FastifyInstance;
  const pe: Record<string, string> = {};
  let staffUserId: string;
  /** `userId → patient ids` the stand-in M5 `CaseloadProvider` answers (the staff scope reads it). */
  const staffCaseload = new Map<string, Set<string>>();
  let requestSeq = 0;
  let closer: Parameters<typeof endVisitsForRevokedConsent>[0];

  async function resetSchema() {
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const r of ROLES)
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${r} CASCADE'; EXECUTE 'DROP ROLE ${r}'; END IF; END $$;`,
      );
  }
  async function applyMigrations() {
    const strip = !!process.env.CHARTWARDEN_TEST_NO_PGVECTOR;
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      let sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      if (strip) {
        sql = sql.replace(/^.*EXTENSION IF NOT EXISTS "?vector"?.*$/gm, "-- (vector stripped)");
        sql = sql.replace(/\bvector\(\d+\)/g, "text");
        sql = sql.replace(/^.*USING hnsw \(.*$/gm, "-- (hnsw stripped)");
      }
      await admin.query(sql);
    }
  }

  /** The consent_record.type_key FK targets the platform catalog; seed the two types this suite records. */
  async function seedConsentTypeCatalog(): Promise<void> {
    await admin.query(
      `INSERT INTO consent_type_catalog (type_key, display_name_en, scope_discriminator,
         default_expiration_seconds, max_term_seconds, capture_method_floor,
         reminder_cadence_floor, revocation_cascade_kind, is_per_recipient, is_per_named_agent,
         is_post_mortem_eligible, requires_jurisdiction_code, cfr_42_part_2_compliant,
         hipaa_164_508_compliant, body_text_template_key, m22_template_version)
       VALUES
         ('portal_access','Portal Access','categorical',NULL,NULL,
          ARRAY['witnessed_verbal_documented']::text[],ARRAY['1_day']::text[],'portal_access',
          false,false,false,false,false,false,'consent_record','v1'),
         ('telehealth_consent','Telehealth Consent','per_encounter',NULL,NULL,
          ARRAY['witnessed_verbal_documented']::text[],ARRAY['1_day']::text[],'telehealth_consent',
          false,false,false,false,false,false,'consent_record','v1')
       ON CONFLICT (type_key) DO NOTHING`,
    );
  }

  async function seedUser(label: string): Promise<string> {
    return (
      await admin.query(`INSERT INTO "user" (email) VALUES ($1) RETURNING id`, [
        `${label}-${randomUUID()}@gap094.test`,
      ])
    ).rows[0].id as string;
  }

  async function seedConsent(
    org: string,
    patientId: string,
    typeKey: string,
    status: "active" | "revoked",
  ): Promise<string> {
    const actorId = randomUUID();
    return (
      await admin.query(
        `INSERT INTO consent_record
           (organization_id, provider_entity_id, patient_id, type_key, scope_descriptor, grantor_kind,
            effective_at, status, capture_method, capture_evidence_jsonb, created_by_id, signed_at,
            signed_by_id, revoked_at, revoked_via_id)
         VALUES ($1,$2,$3,$4,'{}'::jsonb,'patient_self', now() - interval '1 day', $5,
                 'witnessed_verbal_documented','{}'::jsonb,$6, now() - interval '1 day', $6, $7, $8)
         RETURNING id`,
        [
          org,
          pe[org],
          patientId,
          typeKey,
          status,
          actorId,
          status === "revoked" ? new Date() : null,
          status === "revoked" ? actorId : null,
        ],
      )
    ).rows[0].id as string;
  }

  /** A portal user + account + patient + grant + room-minted visit + the two consents it needs. */
  async function seedPortalPatient(label: string, o: FixtureOptions = {}): Promise<PortalFixture> {
    const org = o.org ?? ORG_A;
    const userId = await seedUser(label);
    const accountId = (
      await admin.query(
        `INSERT INTO portal_account (organization_id, user_id, relationship, status, display_name_cipher, email_cipher, activated_at)
         VALUES ($1,$2,'patient_self','active','c','c', now()) RETURNING id`,
        [org, userId],
      )
    ).rows[0].id as string;
    const patientId = randomUUID();
    const consentId = await seedConsent(
      org,
      patientId,
      "portal_access",
      o.portalAccessConsent ?? "active",
    );
    await seedConsent(org, patientId, "telehealth_consent", o.telehealthConsent ?? "active");
    const revoked = o.grantRevoked === true;
    await admin.query(
      `INSERT INTO portal_access_grant
         (organization_id, provider_entity_id, portal_account_id, patient_id, grant_kind, scope_set_jsonb,
          source_consent_record_id, source_consent_version, granted_by_membership_id, revoked_at, revoke_cascade_source)
       VALUES ($1,$2,$3,$4,'patient_self','{}'::jsonb,$5,'1',$6,$7,$8)`,
      [
        org,
        pe[org],
        accountId,
        patientId,
        consentId,
        randomUUID(),
        revoked ? new Date() : null,
        revoked ? "manual" : null,
      ],
    );
    const visitId = (
      await admin.query(
        `INSERT INTO telehealth_visit
           (organization_id, provider_entity_id, m17_visit_id, patient_id, assigned_membership_id, vendor,
            vendor_room_id_cipher, vendor_room_url_cipher, scheduled_visit_setting)
         VALUES ($1,$2,$3,$4,$5,'daily_co','sealed:vendor_room_id:room-1','sealed:vendor_room_url:https://rooms.test/room-1','patient_home_with_video') RETURNING id`,
        [org, pe[org], randomUUID(), patientId, randomUUID()],
      )
    ).rows[0].id as string;
    return { userId, accountId, patientId, visitId };
  }

  const visitRow = async (id: string) =>
    (await admin.query("SELECT * FROM telehealth_visit WHERE id=$1", [id])).rows[0];
  const startedEventCount = async (id: string) =>
    Number(
      (
        await admin.query(
          `SELECT count(*)::int AS n FROM outbox_event
           WHERE organization_id=$1 AND event_type='m31.telehealth.visit_started' AND aggregate_id=$2`,
          [ORG_A, id],
        )
      ).rows[0].n,
    );

  const portalHeaders = (f: PortalFixture, over: Record<string, string> = {}) => ({
    "x-test-user": f.userId,
    "x-test-org": ORG_A,
    "x-test-roles": "portal_patient",
    "x-test-session-class": "patient_portal",
    "x-test-portal-account": f.accountId,
    "x-test-portal-patient": f.patientId,
    "idempotency-key": `k-094-${++requestSeq}`,
    ...over,
  });

  const post = (url: string, headers: Record<string, string>) =>
    app.inject({ method: "POST", url, headers, payload: {} });
  const portalUrl = (visitId: string, verb: "join" | "leave") =>
    `/api/v1/portal/telehealth/visits/${visitId}/${verb}`;

  // Fixtures, one per scenario so no test depends on another's mutations.
  let own: PortalFixture;
  let sameKeyJoin: PortalFixture;
  let cross: PortalFixture; // a second patient in the SAME org — its visit is the cross-patient target
  let attacker: PortalFixture; // the session that tries to reach `cross`'s visit
  let revokedGrant: PortalFixture;
  let withdrawnTelehealth: PortalFixture;
  let withdrawnPortalAccess: PortalFixture;
  let orgBVisit: PortalFixture;
  let leaver: PortalFixture;

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetSchema();
    await applyMigrations();
    await seedConsentTypeCatalog();
    for (const [org, slug] of [
      [ORG_A, "org-094-a"],
      [ORG_B, "org-094-b"],
    ] as const) {
      await admin.query(
        "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$2,$2)",
        [org, slug],
      );
      pe[org] = (
        await admin.query(
          `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
           VALUES ($1,$2,$2,$3,'enc','12-31') RETURNING id`,
          [org, `CCN-${slug}`, `NPI-${slug}`],
        )
      ).rows[0].id as string;
    }
    staffUserId = await seedUser("staff");

    own = await seedPortalPatient("own");
    sameKeyJoin = await seedPortalPatient("same-key-join");
    cross = await seedPortalPatient("cross");
    attacker = await seedPortalPatient("attacker");
    revokedGrant = await seedPortalPatient("revoked", { grantRevoked: true });
    withdrawnTelehealth = await seedPortalPatient("wd-tele", { telehealthConsent: "revoked" });
    withdrawnPortalAccess = await seedPortalPatient("wd-portal", {
      portalAccessConsent: "revoked",
    });
    orgBVisit = await seedPortalPatient("org-b", { org: ORG_B });
    leaver = await seedPortalPatient("leaver");

    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    handle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
    const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M31_OUTBOX_EVENTS]));
    const events = createM31EventEmitter({
      db: handle.db,
      publisher: {
        publish: (tx, input) => publisher.publish(tx, { ...input, callerModule: "m31" }),
      } satisfies M31OutboxPublisher,
    });
    const store = buildDrizzlePortalStore(handle.db, events);
    const consent = createDbConsentEvaluator(handle.db);

    resetAuthorizationContract();
    resetRbacEngine();
    resetAbacRegistry();
    const portalUsers = [
      own,
      sameKeyJoin,
      cross,
      attacker,
      revokedGrant,
      withdrawnTelehealth,
      withdrawnPortalAccess,
      leaver,
    ];
    registerEffectivePermissionResolver(
      createInMemoryEffectivePermissionStore(
        [...portalUsers.map((f) => f.userId), staffUserId].map((userId) => ({
          orgId: ORG_A,
          userId,
          grants: [
            {
              roleKey: "seed",
              enabled: true,
              expiresAt: null,
              permissionKeys: [...M31_PERMISSION_KEY_LIST],
            },
          ],
        })),
      ).store,
    );

    // REAL predicates over the REAL resolver; the consent port evaluates the real M39 evaluator over the
    // seeded consent_record rows (as chartwarden_app, under RLS). Only the unrelated bereavement / caregiver /
    // address ports are inert — no route under test reaches them.
    const ports: PortalAbacPorts = {
      async consentActive({ organizationId, patientId, consentType, sessionClass }) {
        const verdict = await consent.evaluate({
          organizationId,
          patientId,
          consentType: consentType as Parameters<typeof consent.evaluate>[0]["consentType"],
          sessionContext: { sessionClass },
          callerModule: "m31",
        } as Parameters<typeof consent.evaluate>[0]);
        return verdict.allowed === true;
      },
      async bereavedWindowOpen() {
        return false;
      },
      async primaryCaregiverUserId() {
        return null;
      },
      async patientResidenceState() {
        return null;
      },
      async engagementActive() {
        return false;
      },
    };
    const registry = createPredicateRegistry();
    for (const [name, predicate] of Object.entries(
      buildPortalAbacPredicates({
        resolver: buildPortalAbacResolverFromStore(store),
        ports,
      }),
    )) {
      registry.register(name, predicate);
    }
    registerAbacRegistry(registry);

    registerSeam("CaseloadProvider", {
      async isInCaseload(q: { userId: string; patientId: string }) {
        return staffCaseload.get(q.userId)?.has(q.patientId) === true;
      },
      async caseloadPatientIds(q: { userId: string }) {
        return [...(staffCaseload.get(q.userId) ?? [])];
      },
    });
    app = buildServer({
      authenticate: headerAuth,
      idempotencyStore: createDbIdempotencyStore(handle.db),
      security: { rateLimitEnabled: false },
    });
    const consentActive = (organizationId: string, patientId: string) =>
      ports.consentActive({
        organizationId,
        patientId,
        consentType: "telehealth_consent",
        sessionClass: "staff",
      });
    closer = { db: handle.db, vendor: VENDOR, roomCipher: ROOM_CIPHER, events, consentActive };
    registerTelehealthRoutes(app, {
      store,
      telehealth: VENDOR,
      roomCipher: ROOM_CIPHER,
      visitReader: { visitForOrg: async (_org, id) => m17Visits.get(id) ?? null },
      closeIfConsentLapsed: async (organizationId, patientId) =>
        (await endVisitsForRevokedConsent(closer, organizationId, patientId)) !== null,
    });
    await app.ready();
  }, 180_000);

  afterAll(async () => {
    if (app) await app.close();
    resetAuthorizationContract();
    resetRbacEngine();
    resetAbacRegistry();
    await handle?.close();
    if (admin) await admin.end();
  });

  it("harness bites: the app handle is RLS-enforced (no org context ⇒ zero rows; superuser sees them)", async () => {
    const asApp = await handle.pool.query("SELECT count(*)::int AS n FROM telehealth_visit");
    const asSuper = await admin.query("SELECT count(*)::int AS n FROM telehealth_visit");
    expect(asSuper.rows[0].n).toBeGreaterThanOrEqual(8);
    expect(asApp.rows[0].n).toBe(0);
  });

  it("own patient: join is 200, mints a token, and advances the row to patient_joined", async () => {
    const res = await post(portalUrl(own.visitId, "join"), portalHeaders(own));
    expect(res.statusCode).toBe(200);
    expect(res.json().vendorParticipantToken).toBe("tok-094");
    const row = await visitRow(own.visitId);
    expect(row.lifecycle_state).toBe("patient_joined");
    expect(row.first_participant_joined_at).not.toBeNull();
  });

  it("same-key concurrent patient join is fenced in PostgreSQL without storing or replaying its bearer token", async () => {
    const headers = portalHeaders(sameKeyJoin);
    const idempotencyKey = headers["idempotency-key"] as string;
    // The other participant is already in the room: this join is the transition that emits
    // `m31.telehealth.visit_started`, the business event the duplicate must not repeat.
    await admin.query(
      "UPDATE telehealth_visit SET lifecycle_state='clinician_joined' WHERE id=$1",
      [sameKeyJoin.visitId],
    );
    const before = tokenMintCount;
    const eventsBefore = await startedEventCount(sameKeyJoin.visitId);
    let releaseMint!: () => void;
    let signalMintEntered!: () => void;
    const mintEntered = new Promise<void>((resolve) => {
      signalMintEntered = resolve;
    });
    tokenMintBarrier = new Promise<void>((resolve) => {
      releaseMint = resolve;
    });
    tokenMintEntered = signalMintEntered;
    let firstPromise: ReturnType<typeof post> | null = null;
    try {
      firstPromise = post(portalUrl(sameKeyJoin.visitId, "join"), headers);
      await mintEntered;

      const concurrent = await post(portalUrl(sameKeyJoin.visitId, "join"), headers);
      expect(concurrent.statusCode).toBe(409);
      expect(concurrent.json().error.code).toBe("IDEMPOTENCY_IN_FLIGHT");

      releaseMint();
      const first = await firstPromise;
      expect(first.statusCode).toBe(200);
      expect(first.json().vendorParticipantToken).toBe("tok-094");

      const initialStoredBody = (
        await admin.query(
          "SELECT response_body FROM idempotency_key WHERE organization_id=$1 AND key=$2",
          [ORG_A, idempotencyKey],
        )
      ).rows[0].response_body;
      expect(initialStoredBody).toBeNull();

      // Simulate a response body retained by an older deployment. The current route must refuse
      // it and scrub it, without returning either the token or the room link.
      await admin.query(
        "UPDATE idempotency_key SET response_body=$3::jsonb WHERE organization_id=$1 AND key=$2",
        [
          ORG_A,
          idempotencyKey,
          JSON.stringify({
            vendorParticipantToken: "synthetic-legacy-token",
            vendorJoinUrl: "https://rooms.invalid/synthetic-legacy",
          }),
        ],
      );

      const replay = await post(portalUrl(sameKeyJoin.visitId, "join"), headers);
      expect(replay.statusCode).toBe(409);
      expect(replay.json().error.code).toBe("CONFLICT");
      expect(replay.json()).not.toHaveProperty("vendorParticipantToken");
      expect(tokenMintCount - before).toBe(1);
      expect((await startedEventCount(sameKeyJoin.visitId)) - eventsBefore).toBe(1);

      const storedClaim = (
        await admin.query(
          "SELECT state, response_body FROM idempotency_key WHERE organization_id=$1 AND key=$2",
          [ORG_A, idempotencyKey],
        )
      ).rows[0];
      expect(storedClaim.state).toBe("complete");
      expect(storedClaim.response_body).toBeNull();
    } finally {
      releaseMint();
      tokenMintBarrier = null;
      tokenMintEntered = null;
      if (firstPromise) await firstPromise.catch(() => undefined);
    }
  });

  it("does not repeat a vendor token mint when room opening fails after handler entry", async () => {
    const headers = portalHeaders(own);
    const idempotencyKey = headers["idempotency-key"] as string;
    const beforeRow = await visitRow(own.visitId);
    const beforeMints = tokenMintCount;
    roomDecryptFails = true;
    try {
      const first = await post(portalUrl(own.visitId, "join"), headers);
      expect(first.statusCode).toBe(503);
      expect(tokenMintCount - beforeMints).toBe(1);
      expect((await visitRow(own.visitId)).version).toBe(beforeRow.version);

      // The external token mint has an uncertain outcome even though no DB write committed.
      // The route keeps this key after handler entry, so retrying cannot mint a second token.
      const retry = await post(portalUrl(own.visitId, "join"), headers);
      expect(retry.statusCode).toBe(409);
      expect(retry.json().error.code).toBe("CONFLICT");
      expect(tokenMintCount - beforeMints).toBe(1);
      expect((await visitRow(own.visitId)).version).toBe(beforeRow.version);

      const storedClaim = (
        await admin.query(
          "SELECT state, response_status, response_body FROM idempotency_key WHERE organization_id=$1 AND key=$2",
          [ORG_A, idempotencyKey],
        )
      ).rows[0];
      expect(storedClaim).toEqual({
        state: "complete",
        response_status: "409",
        response_body: null,
      });
    } finally {
      roomDecryptFails = false;
    }
  });

  it("own patient: leave is 200 and leaves the visit lifecycle where it was", async () => {
    const before = await visitRow(leaver.visitId);
    const res = await post(portalUrl(leaver.visitId, "leave"), portalHeaders(leaver));
    expect(res.statusCode).toBe(200);
    expect((await visitRow(leaver.visitId)).lifecycle_state).toBe(before.lifecycle_state);
  });

  it.each(["join", "leave"] as const)(
    "cross-patient %s: a session for patient A naming patient B's visit (same org) is 404 and the row is untouched",
    async (verb) => {
      const before = await visitRow(cross.visitId);
      const res = await post(portalUrl(cross.visitId, verb), portalHeaders(attacker));
      expect(res.statusCode).toBe(404);
      const after = await visitRow(cross.visitId);
      expect(after.lifecycle_state).toBe("room_minted");
      expect(after.first_participant_joined_at).toBeNull();
      expect(after.version).toBe(before.version);
      expect(after.updated_at.getTime()).toBe(before.updated_at.getTime());
    },
  );

  it("cross-tenant: an org-A session naming an org-B visit id is 404 (RLS hides the row) and the row is untouched", async () => {
    const res = await post(portalUrl(orgBVisit.visitId, "join"), portalHeaders(attacker));
    expect(res.statusCode).toBe(404);
    expect((await visitRow(orgBVisit.visitId)).lifecycle_state).toBe("room_minted");
  });

  it("a session with no selected patient cannot join or leave anyone's visit", async () => {
    for (const verb of ["join", "leave"] as const) {
      const headers = portalHeaders(own);
      const { "x-test-portal-patient": _omit, ...withoutPatient } = headers;
      const res = await post(portalUrl(cross.visitId, verb), withoutPatient);
      expect([403, 404]).toContain(res.statusCode);
    }
    expect((await visitRow(cross.visitId)).lifecycle_state).toBe("room_minted");
  });

  it("revoked grant: join is 403 (ABAC_GRANT) and the visit is untouched", async () => {
    const res = await post(portalUrl(revokedGrant.visitId, "join"), portalHeaders(revokedGrant));
    expect(res.statusCode).toBe(403);
    expect((await visitRow(revokedGrant.visitId)).lifecycle_state).toBe("room_minted");
  });

  it("withdrawn grant-backing consent (portal_access revoked): join is 403 and the visit is untouched", async () => {
    const res = await post(
      portalUrl(withdrawnPortalAccess.visitId, "join"),
      portalHeaders(withdrawnPortalAccess),
    );
    expect(res.statusCode).toBe(403);
    expect((await visitRow(withdrawnPortalAccess.visitId)).lifecycle_state).toBe("room_minted");
  });

  it("withdrawn telehealth consent: join and leave are 403 and the visit is untouched", async () => {
    for (const verb of ["join", "leave"] as const) {
      const res = await post(
        portalUrl(withdrawnTelehealth.visitId, verb),
        portalHeaders(withdrawnTelehealth),
      );
      expect(res.statusCode).toBe(403);
    }
    expect((await visitRow(withdrawnTelehealth.visitId)).lifecycle_state).toBe("room_minted");
  });

  it("consent withdrawal takes effect immediately: the same session is refused after the consent is revoked", async () => {
    const f = await seedPortalPatient("flip");
    // (register the new user's permission grants is unnecessary: it reuses an existing portal user's id)
    const ok = await post(
      portalUrl(f.visitId, "leave"),
      portalHeaders(f, { "x-test-user": own.userId }),
    );
    expect(ok.statusCode).toBe(200);
    await admin.query(
      `UPDATE consent_record SET status='revoked', revoked_at=now(), revoked_via_id=gen_random_uuid()
        WHERE patient_id=$1 AND type_key='telehealth_consent'`,
      [f.patientId],
    );
    const refused = await post(
      portalUrl(f.visitId, "leave"),
      portalHeaders(f, { "x-test-user": own.userId }),
    );
    expect(refused.statusCode).toBe(403);
  });

  it("the staff clinician join still works over the real DB and meets the patient in_progress (no regression)", async () => {
    const f = await seedPortalPatient("clinician-flow");
    const staff = {
      "x-test-user": staffUserId,
      "x-test-org": ORG_A,
      "x-test-roles": "org_admin",
      "idempotency-key": `k-094-staff-${++requestSeq}`,
    };
    staffCaseload.set(staffUserId, new Set([f.patientId]));
    const staffJoin = await post(`/api/v1/telehealth/visits/${f.visitId}/join`, staff);
    expect(staffJoin.statusCode).toBe(200);
    expect((await visitRow(f.visitId)).lifecycle_state).toBe("clinician_joined");
    const patientJoin = await post(
      portalUrl(f.visitId, "join"),
      portalHeaders(f, { "x-test-user": own.userId }),
    );
    expect(patientJoin.statusCode).toBe(200);
    expect((await visitRow(f.visitId)).lifecycle_state).toBe("in_progress");
  });

  it("withdrawn telehealth consent: the clinician join is 403 too, and the visit is untouched", async () => {
    const f = await seedPortalPatient("staff-wd", { telehealthConsent: "revoked" });
    staffCaseload.set(staffUserId, new Set([f.patientId]));
    const res = await post(`/api/v1/telehealth/visits/${f.visitId}/join`, {
      "x-test-user": staffUserId,
      "x-test-org": ORG_A,
      "x-test-roles": "org_admin",
      "idempotency-key": `k-094-staff-${++requestSeq}`,
    });
    expect(res.statusCode).toBe(403);
    expect((await visitRow(f.visitId)).lifecycle_state).toBe("room_minted");
  });

  it("staff cross-patient: a clinician whose caseload lacks the visit's patient gets 404 on join and the row is untouched", async () => {
    const f = await seedPortalPatient("staff-cross");
    staffCaseload.set(staffUserId, new Set([randomUUID()]));
    const before = await visitRow(f.visitId);
    const staff = {
      "x-test-user": staffUserId,
      "x-test-org": ORG_A,
      "x-test-roles": "org_admin",
      "idempotency-key": `k-094-staff-x-${++requestSeq}`,
    };
    const res = await post(`/api/v1/telehealth/visits/${f.visitId}/join`, staff);
    expect(res.statusCode).toBe(404);
    const after = await visitRow(f.visitId);
    expect(after.lifecycle_state).toBe("room_minted");
    expect(after.version).toBe(before.version);
  });

  // GAP-093(b): the starter is a real column (0339), so stop-recording is starter-only over the real DB.
  it("stop-recording is starter-only: a different caseload clinician is 403 and the recording stays on; the starter stops it", async () => {
    const f = await seedPortalPatient("stop-recording-starter");
    const otherUserId = await seedUser("stop-recording-other");
    await admin.query(
      "UPDATE telehealth_visit SET recording_enabled = true, recording_requested = true, " +
        "recording_started_by_user_id = $2 WHERE id = $1",
      [f.visitId, staffUserId],
    );
    staffCaseload.set(staffUserId, new Set([f.patientId]));
    staffCaseload.set(otherUserId, new Set([f.patientId]));
    const as = (userId: string) => ({
      "x-test-user": userId,
      "x-test-org": ORG_A,
      "x-test-roles": "org_admin",
      "idempotency-key": `k-093b-stop-${++requestSeq}`,
    });
    const stopUrl = `/api/v1/telehealth/visits/${f.visitId}/stop-recording`;
    const refused = await post(stopUrl, as(otherUserId));
    expect(refused.statusCode).toBe(403);
    expect((await visitRow(f.visitId)).recording_enabled).toBe(true);
    const stopped = await post(stopUrl, as(staffUserId));
    expect(stopped.statusCode).toBe(200);
    const after = await visitRow(f.visitId);
    expect(after.recording_enabled).toBe(false);
    expect(after.recording_started_by_user_id).toBe(staffUserId);
  });

  const expireConsent = (patientId: string) =>
    admin.query(
      `UPDATE consent_record SET expires_at = now() - interval '1 second'
        WHERE patient_id=$1 AND type_key='telehealth_consent'`,
      [patientId],
    );
  const revokeConsent = (patientId: string) =>
    admin.query(
      `UPDATE consent_record SET status='revoked', revoked_at=now(), revoked_via_id=gen_random_uuid()
        WHERE patient_id=$1 AND type_key='telehealth_consent'`,
      [patientId],
    );
  const staffHeaders = () => ({
    "x-test-user": staffUserId,
    "x-test-org": ORG_A,
    "x-test-roles": "org_admin",
    "idempotency-key": `k-1468-${++requestSeq}`,
  });

  it("consent expiring while the patient's token is minted: no credentials, and the visit is ended", async () => {
    const f = await seedPortalPatient("expire-mid-join");
    duringTokenMint = async () => {
      await expireConsent(f.patientId);
    };
    try {
      const res = await post(
        portalUrl(f.visitId, "join"),
        portalHeaders(f, { "x-test-user": own.userId }),
      );
      expect(res.statusCode).toBe(403);
      expect(res.body).not.toContain("tok-094");
    } finally {
      duringTokenMint = null;
    }
    expect((await visitRow(f.visitId)).lifecycle_state).toBe("ended_aborted");
    expect(closedRooms).toContain("room-1");
  });

  it("consent withdrawn while a first join is creating the room: no credentials, and the room is closed", async () => {
    const m17VisitId = randomUUID();
    const patientId = randomUUID();
    await seedConsent(ORG_A, patientId, "telehealth_consent", "active");
    staffCaseload.set(staffUserId, new Set([patientId]));
    m17Visits.set(m17VisitId, {
      id: m17VisitId,
      organizationId: ORG_A,
      patientId,
      providerEntityId: pe[ORG_A] as string,
      locationId: null,
      assignedMembershipId: randomUUID(),
      visitSetting: "telephonic",
      scheduledStartedAt: new Date().toISOString(),
      status: "published",
    });
    duringRoomMint = async () => {
      await revokeConsent(patientId);
      // The revocation is handled now, while no visit row exists yet.
      expect(await endVisitsForRevokedConsent(closer, ORG_A, patientId)).toBe(0);
    };
    try {
      const res = await post(`/api/v1/telehealth/visits/${m17VisitId}/join`, staffHeaders());
      expect(res.statusCode).toBe(403);
      expect(res.body).not.toContain("tok-094");
    } finally {
      duringRoomMint = null;
    }
    const { rows } = await admin.query(
      "SELECT id, lifecycle_state FROM telehealth_visit WHERE m17_visit_id=$1",
      [m17VisitId],
    );
    expect(rows[0].lifecycle_state).toBe("ended_aborted");
    expect(closedRooms).toContain(`room-${rows[0].id}`);
  });

  it("consent expiry with no request and no event: the every-minute pass ends the visit, and only that one", async () => {
    const expired = await seedPortalPatient("sweep-expired");
    const live = await seedPortalPatient("sweep-live");
    const otherOrg = await seedPortalPatient("sweep-org-b", { org: ORG_B });
    await expireConsent(expired.patientId);
    await expireConsent(otherOrg.patientId);
    const deps = {
      ...closer,
      activeOrgs: { listActiveOrgs: async () => [{ organizationId: ORG_A }] },
      platformSwitchEnabled: async () => true,
    };

    // A verdict that cannot be read ends nothing and is reported.
    const unreadable = await createVendorSwitchOffSweep({
      ...deps,
      consentActive: async () => {
        throw new Error("consent store down");
      },
    })();
    expect(unreadable.ended).toBe(0);
    expect(unreadable.failed).toBeGreaterThan(0);
    expect((await visitRow(expired.visitId)).lifecycle_state).toBe("room_minted");

    const result = await createVendorSwitchOffSweep(deps)();
    expect(result.failed).toBe(0);
    expect(result.ended).toBeGreaterThan(0);
    expect((await visitRow(expired.visitId)).lifecycle_state).toBe("ended_aborted");
    expect((await visitRow(live.visitId)).lifecycle_state).toBe("room_minted");
    expect((await visitRow(otherOrg.visitId)).lifecycle_state).toBe("room_minted");
    const audit = await admin.query(
      "SELECT 1 FROM audit_event WHERE resource_id=$1 AND correlation_id='telehealth-consent-lapsed'",
      [expired.visitId],
    );
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(await createVendorSwitchOffSweep(deps)()).toEqual({ ended: 0, failed: 0 });
  });
});
