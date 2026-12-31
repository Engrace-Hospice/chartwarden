/**
 * F-220 (#248) — LIVE Postgres proof of M31's LAZY telehealth room mint (`ensureTelehealthRoomForVisit` over the
 * real Drizzle `PortalStore`), connected as the real NOBYPASSRLS `chartwarden_app` role. Replaces the never-built
 * `m17.visit.published` -> `m31.telehealth-room-mint` push.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m31:lazy-room-mint:live
 */
import { createDecipheriv } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createDbClient } from "@chartwarden/db";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readPlatformGlobalFlag } from "../src/bootstrap/feature-flag-store";
import { buildBootOutboxCatalog, buildTxOutboxPublisher } from "../src/bootstrap/outbox-persister";
import { createM31EventEmitter } from "../src/modules/31-portal/events";
import { M31_OUTBOX_EVENTS } from "../src/modules/31-portal/events-by-m31";
import { createVendorSwitchOffSweep } from "../src/modules/31-portal/jobs/telehealth-switch-off-sweep";
import { createPortalRoomCipher } from "../src/modules/31-portal/portal-crypto";
import { buildDrizzlePortalStore } from "../src/modules/31-portal/routes/store";
import {
  type M17VisitForRoom,
  type RoomMintPorts,
  ensureTelehealthRoomForVisit,
} from "../src/modules/31-portal/telehealth/room-mint";
import {
  TELEHEALTH_VENDOR_PLATFORM_FLAG_KEY,
  buildDailyTelehealthAdapter,
} from "../src/modules/31-portal/telehealth/vendor-adapter";
import { LIVE_APP_ROLE_PASSWORD, LIVE_DROP_ROLES, appRoleUrl } from "./_live-app-role";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const MIGRATIONS_DIR = join(__dirname, "../../../packages/db/migrations");
const ROLES = LIVE_DROP_ROLES;
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const KEY = Buffer.alloc(32, 7);

describe.skipIf(!DB_URL)("F-220 — M31 lazy telehealth room mint — LIVE Postgres", () => {
  let admin: Client;
  let handle: ReturnType<typeof createDbClient>;
  const pe: Record<string, string> = {};
  let mintCalls = 0;

  async function resetSchema() {
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("CREATE SCHEMA public");
    for (const role of ROLES) {
      await admin.query(
        `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${role}') THEN ` +
          `EXECUTE 'DROP OWNED BY ${role} CASCADE'; EXECUTE 'DROP ROLE ${role}'; END IF; END $$;`,
      );
    }
  }
  async function applyMigrations() {
    for (const file of readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      await admin.query(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
  }
  async function seedOrg(orgId: string, slug: string) {
    await admin.query(
      "INSERT INTO organization (id,slug,legal_name,display_name) VALUES ($1,$2,$3,$3)",
      [orgId, `org-${slug}`, slug],
    );
    const row = await admin.query(
      `INSERT INTO provider_entity (organization_id, ccn, legal_name, npi, tax_id_encrypted, fiscal_year_end)
       VALUES ($1,$2,$2,$3,'enc','12-31') RETURNING id`,
      [orgId, `CCN-${slug}`, `NPI-${slug}`],
    );
    pe[orgId] = row.rows[0].id as string;
  }

  const visitFor = (orgId: string, over: Partial<M17VisitForRoom> = {}): M17VisitForRoom => ({
    id: crypto.randomUUID(),
    organizationId: orgId,
    patientId: crypto.randomUUID(),
    providerEntityId: pe[orgId] as string,
    locationId: null,
    assignedMembershipId: crypto.randomUUID(),
    visitSetting: "telephonic",
    scheduledStartedAt: new Date().toISOString(),
    status: "published",
    ...over,
  });

  function ports(visits: Map<string, M17VisitForRoom>, canMint = true): RoomMintPorts {
    return {
      // Deliberately NOT tenant-filtering: the pure eligibility check must itself refuse a foreign visit.
      visits: { visitForOrg: async (_org, id) => visits.get(id) ?? null },
      cipher: createPortalRoomCipher({ dekForOrg: async () => ({ version: "k1", key: KEY }) }),
      adapter: {
        vendor: "daily_co",
        ...(canMint
          ? {
              async mintRoom(input: { telehealthVisitId: string }) {
                mintCalls++;
                return {
                  vendorRoomId: `room-${input.telehealthVisitId}`,
                  vendorRoomUrl: `https://vendor.invalid/room-${input.telehealthVisitId}`,
                };
              },
            }
          : {}),
      },
      store: buildDrizzlePortalStore(handle.db),
    };
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DB_URL });
    await admin.connect();
    await resetSchema();
    await applyMigrations();
    await seedOrg(ORG_A, "a");
    await seedOrg(ORG_B, "b");
    await admin.query(`ALTER ROLE chartwarden_app LOGIN PASSWORD '${LIVE_APP_ROLE_PASSWORD}'`);
    handle = createDbClient({ connectionString: appRoleUrl(DB_URL as string) });
  }, 180_000);

  afterAll(async () => {
    await handle?.close();
    if (admin) await admin.end();
  });

  it("mints one real row for a telephonic visit, sealing both room columns (AAD-bound to column + tenant)", async () => {
    const v = visitFor(ORG_A);
    const p = ports(new Map([[v.id, v]]));
    const digest = await ensureTelehealthRoomForVisit(p, ORG_A, "", v.id);
    expect(digest?.m17VisitId).toBe(v.id);
    expect(digest?.lifecycleState).toBe("room_minted");
    expect(digest?.scheduledVisitSetting).toBe("telephonic");

    const { rows } = await admin.query(
      "SELECT provider_entity_id, patient_id, vendor_room_id_cipher, vendor_room_url_cipher FROM telehealth_visit WHERE m17_visit_id=$1",
      [v.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].provider_entity_id).toBe(pe[ORG_A]);
    expect(rows[0].patient_id).toBe(v.patientId);
    for (const c of [rows[0].vendor_room_id_cipher, rows[0].vendor_room_url_cipher]) {
      expect(c).toMatch(/^v1\.k1\./);
      expect(c).not.toContain("room-");
    }
    // The envelope opens ONLY with the matching AAD (column + tenant): the row-id cipher is not openable as the
    // url column, nor under another org.
    const open = (blob: string, aad: string) => {
      const [, , nonce, tag, ct] = blob.split(".") as [string, string, string, string, string];
      const d = createDecipheriv("aes-256-gcm", KEY, Buffer.from(nonce, "base64url"));
      d.setAAD(Buffer.from(aad, "utf8"));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
    };
    expect(
      open(rows[0].vendor_room_id_cipher, `m31:telehealth_visit:vendor_room_id:${ORG_A}`),
    ).toBe(`room-${digest?.telehealthVisitId}`);
    expect(() =>
      open(rows[0].vendor_room_id_cipher, `m31:telehealth_visit:vendor_room_url:${ORG_A}`),
    ).toThrow();
    expect(() =>
      open(rows[0].vendor_room_id_cipher, `m31:telehealth_visit:vendor_room_id:${ORG_B}`),
    ).toThrow();
  });

  it("is idempotent, including under a concurrent double join (one row wins, both callers get it)", async () => {
    const v = visitFor(ORG_A);
    const p = ports(new Map([[v.id, v]]));
    const [a, b] = await Promise.all([
      ensureTelehealthRoomForVisit(p, ORG_A, "", v.id),
      ensureTelehealthRoomForVisit(p, ORG_A, "", v.id),
    ]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a?.telehealthVisitId).toBe(b?.telehealthVisitId);
    const { rows } = await admin.query(
      "SELECT count(*)::int AS n FROM telehealth_visit WHERE m17_visit_id=$1",
      [v.id],
    );
    expect(rows[0].n).toBe(1);
    // a later call returns the existing row without minting again.
    const before = mintCalls;
    const c = await ensureTelehealthRoomForVisit(p, ORG_A, "", v.id);
    expect(c?.telehealthVisitId).toBe(a?.telehealthVisitId);
    expect(mintCalls).toBe(before);
  });

  it("the store INSERT loses the unique-index race cleanly: a second insert for the same M17 visit returns null", async () => {
    const v = visitFor(ORG_A);
    const store = buildDrizzlePortalStore(handle.db);
    const row = (id: string) => ({
      id,
      providerEntityId: pe[ORG_A] as string,
      locationId: null,
      m17VisitId: v.id,
      patientId: v.patientId,
      assignedMembershipId: v.assignedMembershipId,
      vendor: "daily_co" as const,
      vendorRoomIdCipher: "c1",
      vendorRoomUrlCipher: "c2",
      scheduledVisitSetting: "telephonic" as const,
    });
    expect(
      await store.insertTelehealthVisitIfAbsent(ORG_A, "", row(crypto.randomUUID())),
    ).not.toBeNull();
    expect(
      await store.insertTelehealthVisitIfAbsent(ORG_A, "", row(crypto.randomUUID())),
    ).toBeNull();
  });

  it("writes nothing for non-telephonic, terminal, unknown, or wrong-tenant visits", async () => {
    const home = visitFor(ORG_A, { visitSetting: "patient_home" });
    const done = visitFor(ORG_A, { status: "completed" });
    const foreign = visitFor(ORG_B); // a real org-B visit asked for under org A
    const p = ports(new Map([home, done, foreign].map((v) => [v.id, v])));
    for (const v of [home, done, foreign, visitFor(ORG_A)]) {
      expect(await ensureTelehealthRoomForVisit(p, ORG_A, "", v.id)).toBeNull();
      const { rows } = await admin.query(
        "SELECT count(*)::int AS n FROM telehealth_visit WHERE m17_visit_id=$1",
        [v.id],
      );
      expect(rows[0].n).toBe(0);
    }
  });

  it("fails closed (TELEHEALTH_VENDOR_UNAVAILABLE) with no mintRoom, leaving no row", async () => {
    const v = visitFor(ORG_A);
    await expect(
      ensureTelehealthRoomForVisit(ports(new Map([[v.id, v]]), false), ORG_A, "", v.id),
    ).rejects.toMatchObject({ code: "TELEHEALTH_VENDOR_UNAVAILABLE" });
    const { rows } = await admin.query(
      "SELECT count(*)::int AS n FROM telehealth_visit WHERE m17_visit_id=$1",
      [v.id],
    );
    expect(rows[0].n).toBe(0);
  });

  it("vendor gate: only the platform-global switch row opens media, read as chartwarden_app", async () => {
    const vendorFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ name: "tlh_synthetic", url: "https://vendor.invalid/r", token: "t" }),
    }));
    vi.stubGlobal("fetch", vendorFetch);
    const adapter = buildDailyTelehealthAdapter(
      {
        NODE_ENV: "test",
        TELEHEALTH_SYNTHETIC_ONLY: "true",
        TELEHEALTH_DAILY_API_KEY: "key",
        TELEHEALTH_DAILY_WEBHOOK_SECRET: "whsec",
        TELEHEALTH_ROOM_NAME_SECRET: "roomsec",
      },
      {
        platformSwitchEnabled: async () =>
          (
            await readPlatformGlobalFlag(
              handle.db,
              "00000000-0000-0000-0000-000000000000",
              TELEHEALTH_VENDOR_PLATFORM_FLAG_KEY,
            )
          ).enabled,
        log: () => {},
      },
    );
    if (!adapter) throw new Error("expected a bound adapter");
    const setFlag = async (orgId: string | null) =>
      (
        await admin.query(
          `INSERT INTO feature_flag (organization_id, flag_key, flag_kind, value_type, value)
           VALUES ($1, $2, 'kill_switch', 'bool', 'true') RETURNING id`,
          [orgId, TELEHEALTH_VENDOR_PLATFORM_FLAG_KEY],
        )
      ).rows[0].id as string;
    const v = visitFor(ORG_A);
    const p = { ...ports(new Map([[v.id, v]])), adapter };
    const join = () =>
      adapter.mintParticipantToken({ telehealthVisitId: crypto.randomUUID(), role: "clinician" });
    const unavailable = { code: "TELEHEALTH_VENDOR_UNAVAILABLE" };
    const switchedOff = { reason: "PLATFORM_SWITCH_OFF" };

    try {
      // No row, then a tenant's own row: neither opens anything.
      await expect(ensureTelehealthRoomForVisit(p, ORG_A, "", v.id)).rejects.toMatchObject(
        unavailable,
      );
      await setFlag(ORG_A);
      await expect(ensureTelehealthRoomForVisit(p, ORG_A, "", v.id)).rejects.toMatchObject(
        unavailable,
      );
      await expect(join()).rejects.toMatchObject(switchedOff);
      expect(vendorFetch).not.toHaveBeenCalled();

      const flagId = await setFlag(null);
      expect(await ensureTelehealthRoomForVisit(p, ORG_A, "", v.id)).not.toBeNull();
      await expect(join()).resolves.toMatchObject({ token: "t" });

      await admin.query("UPDATE feature_flag SET kill_switch_active = true WHERE id = $1", [
        flagId,
      ]);
      await expect(join()).rejects.toMatchObject(switchedOff);

      // Turning the platform switch on and killing it both leave an audit row.
      const { rows } = await admin.query(
        "SELECT event_type FROM audit_event WHERE resource_kind = 'feature_flag' AND resource_id = $1",
        [flagId],
      );
      expect(rows.map((r) => r.event_type)).toEqual(
        expect.arrayContaining(["feature_flag.insert", "feature_flag.update"]),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("switch off: ends every open room and recording once, per tenant, with audit and events", async () => {
    await admin.query("DELETE FROM telehealth_visit");
    const dek = async () => ({ version: "k1", key: KEY });
    const cipher = createPortalRoomCipher({ dekForOrg: dek, dekForOrgVersion: dek });
    const store = buildDrizzlePortalStore(handle.db);
    const publisher = buildTxOutboxPublisher(buildBootOutboxCatalog([M31_OUTBOX_EVENTS]));
    const events = createM31EventEmitter({
      db: handle.db,
      publisher: {
        publish: (tx, input) => publisher.publish(tx, { ...input, callerModule: "m31" }),
      },
    });
    const seed = async (org: string, room: string, set = "") => {
      const id = crypto.randomUUID();
      const v = visitFor(org);
      await store.insertTelehealthVisitIfAbsent(org, "", {
        id,
        providerEntityId: pe[org] as string,
        locationId: null,
        m17VisitId: v.id,
        patientId: v.patientId,
        assignedMembershipId: v.assignedMembershipId,
        vendor: "daily_co",
        vendorRoomIdCipher: await cipher.encrypt(org, "vendor_room_id", room),
        vendorRoomUrlCipher: "c2",
        scheduledVisitSetting: "telephonic",
      });
      if (set) await admin.query(`UPDATE telehealth_visit SET ${set} WHERE id = $1`, [id]);
      return id;
    };
    const live = await seed(
      ORG_A,
      "room-live",
      "lifecycle_state='in_progress', visit_started_at=now(), recording_enabled=true, recording_requested=true, vendor_recording_id='rec-1'",
    );
    const waiting = await seed(ORG_B, "room-waiting");
    const ended = await seed(
      ORG_A,
      "room-ended",
      "lifecycle_state='ended_clean', end_reason='clean'",
    );

    // Its recording stop is never confirmed; and a visit minted days ago but ended just now.
    const unconfirmed = await seed(
      ORG_B,
      "room-unconfirmed",
      "lifecycle_state='in_progress', recording_enabled=true, recording_requested=true, vendor_recording_id='rec-bad'",
    );
    const oldEnded = await seed(
      ORG_A,
      "room-old-ended",
      "lifecycle_state='ended_clean', end_reason='clean', room_minted_at=now() - interval '3 days', visit_ended_at=now()",
    );

    const calls: string[] = [];
    let vendorDown = false;
    let switchState: "on" | "off" | "unreadable" = "on";
    const deps = {
      db: handle.db,
      activeOrgs: {
        listActiveOrgs: async () => [{ organizationId: ORG_A }, { organizationId: ORG_B }],
      },
      roomCipher: cipher,
      events,
      consentActive: async () => true,
      platformSwitchEnabled: async () => {
        if (switchState === "unreadable") throw new Error("flag store down");
        return switchState === "on";
      },
      vendor: {
        endRoom: async (room: string) => {
          if (vendorDown) throw new Error("vendor down");
          calls.push(`end ${room}`);
        },
        stopRecording: async (room: string, recording: string) => {
          if (recording === "rec-bad") throw new Error("stop refused");
          calls.push(`stop ${room} ${recording}`);
          return { recordingUrl: "", durationSec: 0 };
        },
      },
    };
    const sweep = createVendorSwitchOffSweep(deps);
    const row = async (id: string) =>
      (await admin.query("SELECT * FROM telehealth_visit WHERE id = $1", [id])).rows[0];

    expect(await sweep()).toEqual({ ended: 0, failed: 0 });
    expect(calls).toEqual([]);

    // No bound vendor, then a vendor outage: nothing is recorded as closed.
    switchState = "off";
    expect(await createVendorSwitchOffSweep({ ...deps, vendor: undefined })()).toEqual({
      ended: 0,
      failed: 3,
    });
    vendorDown = true;
    expect(await sweep()).toEqual({ ended: 0, failed: 5 });
    expect((await row(live)).lifecycle_state).toBe("in_progress");

    vendorDown = false;
    calls.length = 0;
    // The room closes, but the stop that was not confirmed still counts, so the job alerts.
    expect(await sweep()).toEqual({ ended: 3, failed: 1 });
    expect([...calls].sort()).toEqual([
      "end room-ended",
      "end room-live",
      "end room-old-ended",
      "end room-unconfirmed",
      "end room-waiting",
      "stop room-live rec-1",
    ]);
    // An unconfirmed stop is not written down as stopped.
    expect(await row(unconfirmed)).toMatchObject({
      lifecycle_state: "ended_aborted",
      recording_enabled: true,
      vendor_recording_id: "rec-bad",
    });
    expect((await row(oldEnded)).lifecycle_state).toBe("ended_clean");
    expect(calls.indexOf("stop room-live rec-1")).toBeLessThan(calls.indexOf("end room-live"));
    for (const id of [live, waiting]) {
      expect(await row(id)).toMatchObject({
        lifecycle_state: "ended_aborted",
        end_reason: "other",
        recording_enabled: false,
        recording_requested: false,
        vendor_recording_id: null,
      });
    }
    expect((await row(ended)).lifecycle_state).toBe("ended_clean");

    const audit = await admin.query(
      "SELECT resource_id FROM audit_event WHERE event_type = 'telehealth_visit.update' AND correlation_id = 'telehealth-vendor-switch-off'",
    );
    expect(audit.rows.map((r) => r.resource_id).sort()).toEqual(
      [live, waiting, unconfirmed].sort(),
    );
    const emitted = await admin.query(
      "SELECT count(*)::int AS n FROM outbox_event WHERE event_type = 'm31.telehealth.visit_ended'",
    );
    expect(emitted.rows[0].n).toBe(3);

    // A join or recording start still in flight cannot bring an ended visit back.
    for (const patch of [
      { lifecycleState: "in_progress" as const, clinicianLeftAt: null },
      { patientLeftAt: null },
      { recordingEnabled: true, recordingRequested: true },
    ]) {
      expect(await store.updateTelehealthLifecycle(ORG_A, "", live, patch)).toBeNull();
    }
    expect(await row(live)).toMatchObject({
      lifecycle_state: "ended_aborted",
      recording_enabled: false,
    });

    // Closed rooms are not deleted again; a failed flag read counts as off.
    calls.length = 0;
    switchState = "unreadable";
    expect(await sweep()).toEqual({ ended: 0, failed: 0 });
    expect(calls).toEqual([]);
    await seed(ORG_A, "room-late");
    expect(await sweep()).toEqual({ ended: 1, failed: 0 });
    expect(calls).toEqual(["end room-late"]);
  });

  it("cross-tenant: org B cannot see or re-use org A's room (RLS as chartwarden_app)", async () => {
    const v = visitFor(ORG_A);
    const p = ports(new Map([[v.id, v]]));
    const minted = await ensureTelehealthRoomForVisit(p, ORG_A, "", v.id);
    expect(minted).not.toBeNull();
    const store = buildDrizzlePortalStore(handle.db);
    expect(await store.telehealthByM17VisitId(ORG_B, v.id)).toBeNull();
    expect(await store.telehealthById(ORG_B, minted?.telehealthVisitId as string)).toBeNull();
    expect(await store.telehealthByM17VisitId(ORG_A, v.id)).not.toBeNull();
  });
});
