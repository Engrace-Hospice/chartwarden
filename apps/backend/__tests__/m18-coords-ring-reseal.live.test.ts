/**
 * `evv_reseal_coords` (migration 0494, widened by 1619) carrying the shared ring value (ADR-0117), proven against real Postgres as the
 * NOBYPASSRLS `chartwarden_app` role and, for the role boundary, as the real `evv_coords_rekeyer` role.
 *
 * Covers: a ring value (`<dekVersion>:<base64>`) is accepted as both the expected and the new value; a re-seal keeps its format (a v1
 * row stays v1, a ring row stays ring, a change of format is refused); the two copies (`evv_event.coords_cipher` and
 * `evv_geofence_evaluation.device_coords_cipher`, written with ONE string at capture) are identical after the re-seal; the append-only
 * trigger still refuses every other rewrite (as the app role, and as the rekeyer, which may touch only the two coordinate columns);
 * the definer is org-scoped, a compare-and-swap, and refuses a malformed, mislabelled, non-current or foreign-format value; legacy
 * base64 rows and another tenant's rows are untouched; the M4 write-audit trail records a ring re-seal with the cipher scrubbed.
 *
 * The key ring is the in-memory per-tenant DEK ring (`_m18-coords-test-cipher.ts`) with M34's shape; the envelope, the worker and the
 * SQL are production code.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m18:coords-ring-reseal:live
 * (`evv_event` is RANGE-partitioned → a throwaway superuser DB needs `max_locks_per_transaction` raised.)
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { withOrgContext } from "@chartwarden/tenancy";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EvvCoordsKeyProvider } from "../src/modules/18-evv/coords";
import {
  LEGACY_COORDS_DEK_VERSION,
  buildM18DekRotationConsumer,
  createDrizzleCoordsResealStore,
  createEvvCoordsCipher,
  resealOrgCoords,
  storedCoordsFormat,
} from "../src/modules/18-evv/index";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";
import { createRotatableTestCoordsKeyRing } from "./_m18-coords-test-cipher";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const PATIENT = "44444444-4444-4444-4444-444444444444";
const ATTESTATION = "66666666-6666-6666-6666-666666666666";
const PORTLAND = { lat: 45.523, lng: -122.6789 };
const SALEM = { lat: 44.9429, lng: -123.0351 };
const APPEND_ONLY = /EVV_EVENT_APPEND_ONLY_IMMUTABLE_COLUMN/;

type Seed = { pe: string; location: string; member: string; device: string };
type EventRow = { id: string; coords_cipher: string; coords_dek_version: string };

/** The Postgres error under drizzle's "Failed query" wrapper (the RAISE text lives on `cause`). */
async function pgError(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    const e = error as { message?: string; cause?: { message?: string } };
    return `${e.message ?? ""} ${e.cause?.message ?? ""}`;
  }
  return "no error";
}

describe.skipIf(!DB_URL)("M18 evv_reseal_coords with the ring value — LIVE Postgres", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  const keys = createRotatableTestCoordsKeyRing("v1");
  const ringCipher = createEvvCoordsCipher(keys, { scheme: "ring" });
  const v1Cipher = createEvvCoordsCipher(keys);
  const seeded: Record<string, Seed> = {};
  const ids: Record<string, string> = {};
  /** What ring row A1 held before the re-seal: the audit assertions check it never reaches the audit table. */
  let ringA1Sealed = "";

  /** The same key bytes as `keys`, with the CURRENT version pinned: seals a value as if the ring were at `version`. */
  const keysAt = (version: string): EvvCoordsKeyProvider => ({
    dekForOrg: (organizationId) => keys.dekForOrgVersion(organizationId, version),
    dekForOrgVersion: (organizationId, v) => keys.dekForOrgVersion(organizationId, v),
  });
  const sealRingAt = async (version: string, org: string, coords: typeof PORTLAND) =>
    (await createEvvCoordsCipher(keysAt(version), { scheme: "ring" }).seal(org, coords)).cipher;
  const sealV1At = async (version: string, org: string, coords: typeof PORTLAND) =>
    (await createEvvCoordsCipher(keysAt(version)).seal(org, coords)).cipher;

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
    for (const f of readdirSync(MIGRATIONS_DIR)
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      await admin.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
    }
  }

  /** An `evv_event` + its geofence snapshot written with ONE string, exactly as the capture writes them. */
  async function sealedEvent(
    org: string,
    stored: { cipher: string; dekVersion: string },
  ): Promise<string> {
    const s = seeded[org];
    if (!s) throw new Error("unseeded org");
    const at = new Date(Date.now() - 3_600_000);
    const id = (
      await admin.query(
        `INSERT INTO evv_event (organization_id, provider_entity_id, location_id, visit_id, patient_id, kind,
           service_type_code, posting_membership_id, posting_discipline_at_recording, evv_device_id,
           captured_at, event_at, coords_cipher, coords_dek_version, accuracy_m, gps_quality,
           device_attestation_id_at_record)
         VALUES ($1,$2,$3,$4,$5,'check_in','routine_visit',$6,'rn',$7,$8,$8,$9,$10,9,'acceptable',$11)
         RETURNING id`,
        [
          org,
          s.pe,
          s.location,
          randomUUID(),
          PATIENT,
          s.member,
          s.device,
          at,
          stored.cipher,
          stored.dekVersion,
          ATTESTATION,
        ],
      )
    ).rows[0].id as string;
    await admin.query(
      `INSERT INTO evv_geofence_evaluation (organization_id, evv_event_id, applied_policy_id, applied_policy_scope,
         applied_radius_m, applied_max_accuracy_m, device_coords_cipher, computed_distance_m, decision)
       VALUES ($1,$2,$3,'platform',200,50,$4,12,'inside')`,
      [org, id, randomUUID(), stored.cipher],
    );
    return id;
  }

  async function eventRow(id: string): Promise<EventRow> {
    return (
      await admin.query("SELECT id, coords_cipher, coords_dek_version FROM evv_event WHERE id=$1", [
        id,
      ])
    ).rows[0] as EventRow;
  }
  async function geofenceCipher(eventId: string): Promise<string> {
    return (
      await admin.query(
        "SELECT device_coords_cipher FROM evv_geofence_evaluation WHERE evv_event_id=$1",
        [eventId],
      )
    ).rows[0].device_coords_cipher as string;
  }
  /** Both copies of one event: they must always hold the same bytes. */
  async function copies(id: string): Promise<{ event: string; geofence: string }> {
    return { event: (await eventRow(id)).coords_cipher, geofence: await geofenceCipher(id) };
  }
  async function eventAt(id: string): Promise<string> {
    const row = (await admin.query("SELECT event_at FROM evv_event WHERE id=$1", [id])).rows[0];
    return (row.event_at as Date).toISOString();
  }
  const store = () => createDrizzleCoordsResealStore(handle.db);

  /** Call `evv_reseal_coords` as the app role, in the given tenant, with the event's real `event_at`. */
  async function callReseal(
    org: string,
    eventId: string,
    expected: string | null,
    next: string | null,
    version: string,
  ): Promise<unknown> {
    const at = await eventAt(eventId);
    return withOrgContext(handle.db, { organizationId: org, userId: "" }, (tx) =>
      (tx as typeof handle.db).execute(
        sql`SELECT evv_reseal_coords(${eventId}::uuid, ${at}::timestamptz, ${expected}, ${next}, ${version}) AS moved`,
      ),
    );
  }
  const movedOf = (result: unknown): number =>
    (result as { rows: { moved: number }[] }).rows[0]?.moved ?? -1;

  /** One statement as the real `evv_coords_rekeyer` role (NOLOGIN: reached with SET ROLE from the superuser), rolled back. */
  async function asRekeyer(org: string, statement: string, params: unknown[]): Promise<string> {
    await admin.query("BEGIN");
    try {
      await admin.query("SET LOCAL ROLE evv_coords_rekeyer");
      await admin.query("SELECT set_config('app.org_id', $1, true)", [org]);
      await admin.query(statement, params);
      return "ok";
    } catch (error) {
      return (error as Error).message;
    } finally {
      await admin.query("ROLLBACK");
    }
  }

  /** Rotate the in-memory key ring AND each tenant's `tenant_key_ring.current_dek_version` in step. */
  async function rotateTo(version: string): Promise<void> {
    keys.rotateTo(version);
    for (const org of [ORG_A, ORG_B]) {
      await admin.query(
        `INSERT INTO tenant_key_ring (organization_id, tenant_account_id, current_dek_version,
           current_dek_kek_wrapped_ciphertext, current_dek_kek_id)
         SELECT $1, gen_random_uuid(), $2, '\\x00'::bytea, 'kek-test'
          WHERE NOT EXISTS (SELECT 1 FROM tenant_key_ring WHERE organization_id = $1)`,
        [org, version],
      );
      await admin.query(
        "UPDATE tenant_key_ring SET current_dek_version = $2 WHERE organization_id = $1",
        [org, version],
      );
    }
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetSchema();
    await applyMigrations();
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,'org-a','A','A'),($2,'org-b','B','B')",
      [ORG_A, ORG_B],
    );
    let n = 0;
    for (const org of [ORG_A, ORG_B]) {
      const user = (
        await admin.query(`INSERT INTO "user" (email) VALUES ($1) RETURNING id`, [
          `m18ring-${n++}@x.test`,
        ])
      ).rows[0].id as string;
      const member = (
        await admin.query(
          `INSERT INTO membership (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`,
          [user, org],
        )
      ).rows[0].id as string;
      const pe = (
        await admin.query(
          `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
           VALUES ($1,$2,$3,$4,'enc','12-31') RETURNING id`,
          [
            org,
            `CCN-RNG-${org.slice(0, 4)}`,
            `RNG ${org.slice(0, 4)}`,
            `NPI-RNG-${org.slice(0, 4)}`,
          ],
        )
      ).rows[0].id as string;
      const location = (
        await admin.query(
          `INSERT INTO location (provider_entity_id, name, address_line1, city, state, postal_code, timezone)
           VALUES ($1,'Loc','1 St','Town','OR','97000','America/Los_Angeles') RETURNING id`,
          [pe],
        )
      ).rows[0].id as string;
      const device = (
        await admin.query(
          `INSERT INTO evv_device (organization_id, membership_id, platform, device_key_fingerprint,
             m2_device_attestation_id, status, approved_at)
           VALUES ($1,$2,'ios',$3,$4,'approved', now()) RETURNING id`,
          [org, member, `fp-RNG-${n}`, ATTESTATION],
        )
      ).rows[0].id as string;
      seeded[org] = { pe, location, member, device };
    }

    // Everything below is sealed under DEK v1: two ring rows and one v1 row for org A, one ring row for org B, one legacy row.
    ids.ringA1 = await sealedEvent(ORG_A, await ringCipher.seal(ORG_A, PORTLAND));
    ids.ringA2 = await sealedEvent(ORG_A, await ringCipher.seal(ORG_A, SALEM));
    ids.v1A = await sealedEvent(ORG_A, await v1Cipher.seal(ORG_A, PORTLAND));
    ids.ringB = await sealedEvent(ORG_B, await ringCipher.seal(ORG_B, PORTLAND));
    // A pre-GAP-133 row: base64, stamped legacy by 0491. Never re-sealed.
    ids.legacy = await sealedEvent(ORG_A, {
      cipher: Buffer.from(`${PORTLAND.lat},${PORTLAND.lng}`).toString("base64"),
      dekVersion: LEGACY_COORDS_DEK_VERSION,
    });

    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    handle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
    const who = await handle.db.execute(sql`SELECT current_user AS u`);
    expect((who as unknown as { rows: { u: string }[] }).rows[0]?.u).toBe("chartwarden_app");

    await rotateTo("v2");
  }, 240_000);

  afterAll(async () => {
    await handle?.close();
    if (admin) await admin.end();
  });

  it("the capture shape: an event and its geofence snapshot hold the same bytes, in the format each was sealed in", async () => {
    for (const id of [ids.ringA1, ids.ringA2, ids.ringB]) {
      const both = await copies(id as string);
      expect(both.event).toBe(both.geofence);
      expect(storedCoordsFormat(both.event)).toBe("ring");
      expect(both.event.startsWith("v1:")).toBe(true);
    }
    const dotted = await copies(ids.v1A as string);
    expect(storedCoordsFormat(dotted.event)).toBe("v1");
    expect(dotted.event).toBe(dotted.geofence);
  });

  it("the app role cannot rewrite the coordinate columns of a ring row, nor any other column (append-only trigger)", async () => {
    const before = await copies(ids.ringA1 as string);
    const forged = await sealRingAt("v2", ORG_A, SALEM);
    const asApp = (statement: ReturnType<typeof sql>) =>
      pgError(
        withOrgContext(handle.db, { organizationId: ORG_A, userId: "" }, (tx) =>
          (tx as typeof handle.db).execute(statement),
        ),
      );

    expect(
      await asApp(
        sql`UPDATE evv_event SET coords_cipher = ${forged}, coords_dek_version = 'v2' WHERE id = ${ids.ringA1}::uuid`,
      ),
    ).toMatch(APPEND_ONLY);
    expect(
      await asApp(sql`UPDATE evv_event SET accuracy_m = 1 WHERE id = ${ids.ringA1}::uuid`),
    ).toMatch(/EVV_EVENT_APPEND_ONLY_IMMUTABLE_COLUMN|permission denied/);
    expect(
      await asApp(sql`UPDATE evv_event SET kind = 'check_out' WHERE id = ${ids.ringA1}::uuid`),
    ).toMatch(/EVV_EVENT_APPEND_ONLY_IMMUTABLE_COLUMN|permission denied/);
    expect(await copies(ids.ringA1 as string)).toEqual(before);
  });

  it("the real evv_coords_rekeyer role may write the two coordinate columns and nothing else", async () => {
    const before = await copies(ids.ringA1 as string);
    const other = await sealRingAt("v1", ORG_A, SALEM);

    // The exemption is real: the role can write a coordinate directly (rolled back) ...
    expect(
      await asRekeyer(
        ORG_A,
        "UPDATE evv_event SET coords_cipher = $2, coords_dek_version = 'v1' WHERE id = $1",
        [ids.ringA1, other],
      ),
    ).toBe("ok");
    // ... and no other column: the grant is column-narrow and the trigger refuses the rest.
    for (const assignment of [
      "accuracy_m = 1",
      "kind = 'check_out'",
      "captured_at = now()",
      "gps_quality = 'acceptable'",
    ]) {
      const refusal = await asRekeyer(ORG_A, `UPDATE evv_event SET ${assignment} WHERE id = $1`, [
        ids.ringA1,
      ]);
      expect(refusal).toMatch(/permission denied|EVV_EVENT_APPEND_ONLY_IMMUTABLE_COLUMN/);
    }
    expect(await copies(ids.ringA1 as string)).toEqual(before);
  });

  it("the definer refuses a malformed, mislabelled, foreign-format or non-current value, and nothing changes", async () => {
    const before = await copies(ids.ringA1 as string);
    const dotted = await copies(ids.v1A as string);
    const ringV2 = await sealRingAt("v2", ORG_A, PORTLAND);
    const v1V2 = await sealV1At("v2", ORG_A, PORTLAND);
    const call = (expected: string | null, next: string | null, version: string) =>
      pgError(callReseal(ORG_A, ids.ringA1 as string, expected, next, version));

    // The new value must name the version in its OWN format.
    expect(await call(before.event, "v9:AAAA", "v2")).toMatch(
      /EVV_RESEAL_ENVELOPE_VERSION_MISMATCH/,
    );
    expect(await call(before.event, "v2:not base64!", "v2")).toMatch(
      /EVV_RESEAL_ENVELOPE_VERSION_MISMATCH/,
    );
    expect(await call(before.event, "v1.v2.AAAA.AAAA.AAAA:x", "v2")).toMatch(
      /EVV_RESEAL_ENVELOPE_VERSION_MISMATCH/,
    );
    expect(await call(before.event, null, "v2")).toMatch(/EVV_RESEAL_ENVELOPE_VERSION_MISMATCH/);
    // The version label may carry neither '.' nor ':' and is never the legacy stamp.
    expect(await call(before.event, ringV2, "v2:x")).toMatch(/EVV_RESEAL_INVALID_DEK_VERSION/);
    expect(await call(before.event, ringV2, "v.2")).toMatch(/EVV_RESEAL_INVALID_DEK_VERSION/);
    expect(await call(before.event, ringV2, LEGACY_COORDS_DEK_VERSION)).toMatch(
      /EVV_RESEAL_INVALID_DEK_VERSION/,
    );
    // The expected value must be a real envelope of one of the two formats.
    expect(await call(null, ringV2, "v2")).toMatch(/EVV_RESEAL_SOURCE_NOT_AN_ENVELOPE/);
    expect(await call("NDUuNTIzLC0xMjIuNjc4OQ==", ringV2, "v2")).toMatch(
      /EVV_RESEAL_SOURCE_NOT_AN_ENVELOPE/,
    );
    expect(await call("v1:not base64!", ringV2, "v2")).toMatch(/EVV_RESEAL_SOURCE_NOT_AN_ENVELOPE/);
    // A re-seal never changes the format, in either direction.
    expect(await call(before.event, v1V2, "v2")).toMatch(/EVV_RESEAL_FORMAT_MISMATCH/);
    expect(await pgError(callReseal(ORG_A, ids.v1A as string, dotted.event, ringV2, "v2"))).toMatch(
      /EVV_RESEAL_FORMAT_MISMATCH/,
    );
    // A well-formed ring value under a version that is not the tenant's current one.
    expect(await call(before.event, "v9:AAAA", "v9")).toMatch(/EVV_RESEAL_NOT_CURRENT_DEK_VERSION/);

    expect(await copies(ids.ringA1 as string)).toEqual(before);
    expect(await copies(ids.v1A as string)).toEqual(dotted);
  });

  it("the definer is tenant-scoped: org B cannot re-seal org A's ring event by id", async () => {
    const before = await copies(ids.ringA1 as string);
    const forged = await sealRingAt("v2", ORG_A, SALEM);

    const moved = movedOf(
      await callReseal(ORG_B, ids.ringA1 as string, before.event, forged, "v2"),
    );

    expect(moved).toBe(0);
    expect(await copies(ids.ringA1 as string)).toEqual(before);
  });

  it("re-seals org A under v2 in the format each row has: ring stays ring, v1 stays v1, same coordinate, both copies identical", async () => {
    const legacyBefore = await eventRow(ids.legacy as string);
    const orgBBefore = await copies(ids.ringB as string);
    ringA1Sealed = (await copies(ids.ringA1 as string)).event;

    const result = await resealOrgCoords({ store: store(), keys }, ORG_A);

    expect(result).toMatchObject({ currentVersion: "v2", resealed: 3, raced: 0, complete: true });
    for (const [id, coords] of [
      [ids.ringA1, PORTLAND],
      [ids.ringA2, SALEM],
    ] as const) {
      const row = await eventRow(id as string);
      expect(row.coords_dek_version).toBe("v2");
      expect(row.coords_cipher.startsWith("v2:")).toBe(true);
      expect(await ringCipher.open(ORG_A, row.coords_cipher)).toEqual(coords);
      expect(await geofenceCipher(id as string)).toBe(row.coords_cipher);
    }
    const dotted = await eventRow(ids.v1A as string);
    expect(dotted.coords_dek_version).toBe("v2");
    expect(dotted.coords_cipher.startsWith("v1.v2.")).toBe(true);
    expect(await v1Cipher.open(ORG_A, dotted.coords_cipher)).toEqual(PORTLAND);
    expect(await geofenceCipher(ids.v1A as string)).toBe(dotted.coords_cipher);
    expect(await eventRow(ids.legacy as string)).toEqual(legacyBefore);
    expect(await copies(ids.ringB as string)).toEqual(orgBBefore);
  });

  it("the M4 write-audit trail records the ring re-seal with the coordinate cipher scrubbed", async () => {
    const { rows } = await admin.query(
      `SELECT after FROM audit_event WHERE resource_id=$1 AND event_type='evv_event.update'`,
      [ids.ringA1],
    );
    expect(rows.length).toBeGreaterThan(0);
    const after = JSON.stringify(rows.map((r) => r.after));
    expect(after).not.toContain((await eventRow(ids.ringA1 as string)).coords_cipher);

    // Neither the value that was replaced nor the one that replaced it appears anywhere in the audit table: not in the
    // before-image, not in the after-image, not in the geofence copy's audit row.
    const resealed = (await eventRow(ids.ringA1 as string)).coords_cipher;
    expect(resealed).not.toBe(ringA1Sealed);
    const leaked = await admin.query(
      "SELECT 1 FROM audit_event a WHERE position($1 in to_jsonb(a)::text) > 0 OR position($2 in to_jsonb(a)::text) > 0",
      [ringA1Sealed, resealed],
    );
    expect(leaked.rows).toEqual([]);
  });

  it("a re-run is a no-op, and a stale expected value moves nothing (compare-and-swap)", async () => {
    const before = await copies(ids.ringA1 as string);

    const again = await resealOrgCoords({ store: store(), keys }, ORG_A);

    expect(again).toMatchObject({ scanned: 0, resealed: 0, complete: true });
    const stale = await sealRingAt("v1", ORG_A, SALEM);
    const next = await sealRingAt("v2", ORG_A, SALEM);
    expect(movedOf(await callReseal(ORG_A, ids.ringA1 as string, stale, next, "v2"))).toBe(0);
    expect(await copies(ids.ringA1 as string)).toEqual(before);
  });

  it("the m34.tenant.dek_rotation_completed consumer re-seals org B's ring row as a ring row", async () => {
    await buildM18DekRotationConsumer({ store: store(), keys }).handle({
      organizationId: ORG_B,
      payload: { tenantAccountId: randomUUID(), orgId: ORG_B, fromVersion: "v1", toVersion: "v2" },
    });

    const both = await copies(ids.ringB as string);
    expect(both.event.startsWith("v2:")).toBe(true);
    expect(both.geofence).toBe(both.event);
    expect(await ringCipher.open(ORG_B, both.event)).toEqual(PORTLAND);
  });

  it("a direct call with a ring value moves both copies together and stamps the new version", async () => {
    await rotateTo("v3");
    const before = await copies(ids.ringA2 as string);
    const next = (await ringCipher.seal(ORG_A, SALEM)).cipher;
    expect(next.startsWith("v3:")).toBe(true);

    const moved = movedOf(await callReseal(ORG_A, ids.ringA2 as string, before.event, next, "v3"));

    expect(moved).toBe(1);
    expect(await copies(ids.ringA2 as string)).toEqual({ event: next, geofence: next });
    expect((await eventRow(ids.ringA2 as string)).coords_dek_version).toBe("v3");
    expect(await ringCipher.open(ORG_A, next)).toEqual(SALEM);
  });
});
