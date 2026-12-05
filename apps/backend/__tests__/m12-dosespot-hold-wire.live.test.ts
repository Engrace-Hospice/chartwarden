/**
 * CW-AC-23 — an e-prescription whose DoseSpot outcome is unknown is HELD, and no prescription reaches the vendor twice: proven through the
 * REAL transmit worker, the REAL layered resolver (its sealed key is a stub cipher's, the sealing is proven in m12-tenant-dosespot.live) and the
 * REAL HTTP client over REAL loopback sockets, under vitest (Node), NOT Bun 1.3.5 (the adapter's own Bun proof is `test:m12:wire:bun`), on real Postgres as the NOBYPASSRLS
 * `chartwarden_app` role, with a VENDOR-SIDE LEDGER of how many times each prescription id was delivered.
 *
 * *** NOT VENDOR-VERIFIED. *** The vendor is `_loopback-dosespot-vendor.ts`, our double. Which of its behaviours count as "the pharmacy
 * network received it" (a dropped socket, a hang, a truncated body, a 500, a 502, a 2xx that does not echo our id) is OUR model of
 * DoseSpot, not a fact about it; so is "a 429 or 503 means it was not taken". What this proves is that, GIVEN that model, our side
 * never sends a held prescription again and re-sends a refused one with the same key and the same created id.
 * Whether DoseSpot dedupes a repeated key, and what a real answer looks like, is the sandbox run
 * (docs/runbooks/m12-dosespot-sandbox-readiness.md).
 *
 * Every pass builds a fresh HTTP client, as another process would: nothing it knows survives from the last pass except what the
 * database holds.
 *
 *   CHARTWARDEN_TEST_DATABASE_URL=postgres://… bun run test:m12:hold-wire:live
 */
import {
  createEnvTenantConfigResolver,
  createHttpDoseSpotClient,
  createLayeredTenantConfigResolver,
} from "@chartwarden/dosespot";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildClinicAuditPort } from "../src/m12-dosespot-clinic-audit";
import {
  type ClinicSecretCipher,
  createDrizzleTenantConfigSource,
} from "../src/modules/12-dosespot/index";
import { UNCONFIRMED_OUTCOME_CLASS } from "../src/modules/12-dosespot/jobs/hold";
import {
  type M12CronDeps,
  runRecoveryDrainForOrg,
  runTransmitNewRxForOrg,
} from "../src/modules/12-dosespot/jobs/index";
import { createTransmissionResolveService } from "../src/modules/12-dosespot/tenant-config/transmission-resolve";
import {
  type Behaviour,
  type LoopbackVendor,
  closedPort,
  deliveredButUnanswered,
  loopbackFetch,
  notTaken,
  startLoopbackVendor,
} from "./_loopback-dosespot-vendor";
import { type M12Live, ORG_A, USER, setupM12Live } from "./_m12-live-harness";

const DB_URL = process.env.CHARTWARDEN_TEST_DATABASE_URL;
const T0 = new Date();
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const HOST = "my.staging.dosespot.com"; // the public staging host the platform defaults to; rewritten to loopback, never reached
const SHORT_TIMEOUT_MS = 1_000; // one timeout covers the token mint and the create too, so it must not be tight on a slow runner

describe.skipIf(!DB_URL)(
  "CW-AC-23 held transmissions over real sockets — LIVE Postgres, real worker, vendor-side ledger (NOT vendor-verified)",
  () => {
    let h: M12Live;
    let vendor: LoopbackVendor;
    let ports: Record<string, number>;
    let requestTimeoutMs = 2_000;
    let nets: Array<ReturnType<typeof loopbackFetch>> = [];

    beforeAll(async () => {
      h = await setupM12Live(DB_URL as string);
      await h.seedPrescriber(ORG_A);
    }, 240_000);
    afterAll(async () => {
      await h?.close();
    });
    beforeEach(async () => {
      vendor = await startLoopbackVendor();
      ports = { [HOST]: vendor.port };
      requestTimeoutMs = 2_000;
      nets = [];
      await h.admin.query("DELETE FROM medication_order_transmission");
      await h.admin.query("DELETE FROM dosespot_sync_queue");
      await h.admin.query("DELETE FROM medication_order");
      await h.admin.query("DELETE FROM dosespot_clinic_registration");
      await h.admin.query(
        `INSERT INTO dosespot_clinic_registration (organization_id, environment, status, clinic_id, service_clinician_id,
           secret_cipher, secret_dek_ref, registered_at, registered_by_membership_id, verified_at, verified_by_membership_id,
           activated_at, activated_by_membership_id, set_by_membership_id)
         VALUES ($1,'sandbox','active','clinic-hold','900','sealed','dek-1', now(), $2, now(), $2, now(), $2, $2)`,
        [ORG_A, h.memberOf[ORG_A]],
      );
    });
    afterEach(async () => {
      await vendor.stop();
      expect(
        nets.flatMap((n) => n.unrouted),
        "a request named a host the double was not given",
      ).toEqual([]);
    });

    const stubCipher: ClinicSecretCipher = {
      encrypt: async () => ({ cipher: "sealed", dekRef: "dek-1" }),
      decrypt: async () => ({ clinicKey: "hold-clinic-key-not-a-real-key" }),
    };
    /** One pass's deps: a FRESH client and resolver every time, as another process would have. */
    const deps = (minute: number): M12CronDeps => {
      const resolver = createLayeredTenantConfigResolver({
        source: createDrizzleTenantConfigSource({
          db: h.handle.db,
          cipher: stubCipher,
          platformEnv: {
            DOSESPOT_SANDBOX_ENABLED: "true",
            DOSESPOT_SUBSCRIPTION_KEY_SANDBOX: "hold-subscription-key-not-a-real-key",
          },
        }),
        fallback: createEnvTenantConfigResolver({}),
      });
      const net = loopbackFetch(ports);
      nets.push(net);
      return {
        db: h.handle.db,
        outbox: h.outbox,
        client: createHttpDoseSpotClient({
          resolver,
          fetch: net.fetch,
          sleep: async () => undefined,
          requestTimeoutMs,
        }),
        config: resolver,
        warn: () => undefined,
        now: () => minutes(minute),
      };
    };
    const tick = (minute: number) => runTransmitNewRxForOrg(deps(minute), ORG_A);
    const drain = (minute: number) => runRecoveryDrainForOrg(deps(minute), ORG_A);
    const queued = async () => {
      const patientId = await h.seedPatient(ORG_A, { synced: "501" });
      return h.seedOrder({
        org: ORG_A,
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
    const sentIds = () =>
      vendor
        .of("send")
        .flatMap((r) => (JSON.parse(r.body) as { prescriptionIds: number[] }).prescriptionIds)
        .map(String);
    /** The invariant of the whole file: whatever the pass did, the vendor's pharmacy network got no prescription id twice. */
    const neverTwice = () => {
      for (const id of new Set(sentIds()))
        expect(
          vendor.deliveries(id),
          `prescription ${id} was delivered more than once`,
        ).toBeLessThanOrEqual(1);
    };
    const resolveSent = async (orderId: string, prescriptionId: string) => {
      const membershipId = h.memberOf[ORG_A] as string;
      return createTransmissionResolveService({
        db: h.handle.db,
        outbox: h.outbox,
        audit: buildClinicAuditPort(),
        warn: () => undefined,
      }).resolve(
        { organizationId: ORG_A, userId: USER, membershipId },
        orderId,
        {
          outcome: "sent",
          dosespotPrescriptionId: prescriptionId,
          reason: "Checked the prescriber's DoseSpot account: it shows as sent.",
        },
        { actorIsAdministrator: true },
      );
    };

    // ── an answer that may follow delivery: held, and never sent again by anything ─────────────────────────────────────────────
    it.each<readonly [string, Behaviour, number]>([
      ["a socket dropped after the vendor read the send", deliveredButUnanswered.dropped, 2_000],
      [
        "a send that is never answered (the request timeout)",
        deliveredButUnanswered.hung,
        SHORT_TIMEOUT_MS,
      ],
      ["a status line and half a body, then a reset", deliveredButUnanswered.truncated, 2_000],
      ["a 500", deliveredButUnanswered.http500, 2_000],
      ["a 502 with no body", deliveredButUnanswered.http502, 2_000],
      ["a 200 with an empty body (no echo of our id)", deliveredButUnanswered.emptyOk, 2_000],
      ["a 200 with an empty list", deliveredButUnanswered.emptyList, 2_000],
      [
        "a 200 that echoes another prescription's id, not ours",
        deliveredButUnanswered.otherId,
        2_000,
      ],
    ])(
      "%s: the order is HELD, and no later pass, drain or backoff sends it again",
      async (_name, behaviour, timeoutMs) => {
        requestTimeoutMs = timeoutMs;
        const { orderId, transmissionId } = await queued();
        vendor.script("send", behaviour);
        expect(await tick(0)).toMatchObject({ claimed: 1, held: 1, transmitted: 0, failed: 0 });
        const created = (await txRow(transmissionId)).dosespot_prescription_id as string;
        expect(created).toBeTruthy(); // the created-but-unsent id was persisted before the send
        expect((await txRow(transmissionId)).last_error_class).toBe(UNCONFIRMED_OUTCOME_CLASS);
        // every later pass, far beyond the backoff and the in-flight stale window: the held order is claimed by nobody
        for (const minute of [1, 3, 7, 15, 40, 120]) {
          expect(await tick(minute)).toMatchObject({ claimed: 0 });
          expect((await drain(minute + 30)).released).toBe(0);
        }
        expect(vendor.of("create")).toHaveLength(1);
        expect(vendor.of("send")).toHaveLength(1);
        expect(vendor.deliveries(created)).toBe(1);
        expect((await txRow(transmissionId)).last_error_class).toBe(UNCONFIRMED_OUTCOME_CLASS);
        expect(await orderRow(orderId)).toMatchObject({
          status: "queued_for_transmission",
          s: "in_flight",
        });
        neverTwice();
      },
    );

    it("an administrator resolves a held send as `sent` with the id: the order is transmitted and the vendor still has it once", async () => {
      const { orderId, transmissionId } = await queued();
      vendor.script("send", deliveredButUnanswered.dropped);
      await tick(0);
      const created = (await txRow(transmissionId)).dosespot_prescription_id as string;
      await resolveSent(orderId, created);
      expect(await orderRow(orderId)).toMatchObject({ status: "transmitted", rx: created });
      expect(await tick(1)).toMatchObject({ claimed: 0 });
      expect(vendor.of("send")).toHaveLength(1);
      neverTwice();
    });

    it("a create accepted with an answer nobody can read is held with NO send, and no later pass creates or sends again", async () => {
      const { transmissionId } = await queued();
      vendor.script("create", { kind: "json", status: 200, text: "<html>not json</html>" });
      expect(await tick(0)).toMatchObject({ claimed: 1, held: 1 });
      expect((await txRow(transmissionId)).last_error_class).toBe(UNCONFIRMED_OUTCOME_CLASS);
      for (const minute of [1, 5, 30]) {
        await tick(minute);
        await drain(minute + 30);
      }
      expect(vendor.of("create")).toHaveLength(1);
      expect(vendor.of("send")).toHaveLength(0);
    });

    // ── the breaker bounds a send-only outage: five holds open it and the rest of the batch is not sent ───────────────────────────
    it("five held sends open the breaker, and the sixth order is not sent at all and spends no retry", async () => {
      // the batch holds 25 orders, so it is the breaker's threshold (five holds with no success between) that stops the sixth, not the batch size
      for (let i = 0; i < 6; i += 1) await queued();
      vendor.script("send", deliveredButUnanswered.http500);
      const out = await tick(0);
      expect(out.held).toBe(5);
      expect(vendor.of("send")).toHaveLength(5);
      const waiting = await h.q(
        `SELECT o.status, o.dosespot_send_state AS s, t.retry_count FROM medication_order o
           JOIN medication_order_transmission t ON t.medication_order_id = o.id
          WHERE o.organization_id=$1 AND t.last_error_class IS DISTINCT FROM $2`,
        [ORG_A, UNCONFIRMED_OUTCOME_CLASS],
      );
      expect(waiting).toHaveLength(1);
      expect(waiting[0]).toMatchObject({
        status: "queued_for_transmission",
        s: "queued",
        retry_count: 0,
      });
      neverTwice();
    });

    // ── an answer that says it was not taken: re-sent by the worker, same key, same created id, from another process ───────────────
    it.each<readonly [string, Behaviour]>([
      ["a 429", notTaken.http429],
      ["a 503", notTaken.http503],
    ])(
      "%s twice, then accepted: the same Idempotency-Key and created id every time, one create, and the pharmacy has it once",
      async (_name, refusal) => {
        const { orderId, transmissionId, idempotencyKey } = await queued();
        let n = 0;
        vendor.script("send", (request): Behaviour => {
          n += 1;
          if (n <= 2) return refusal;
          const ids = (JSON.parse(request.body) as { prescriptionIds: number[] }).prescriptionIds;
          return { kind: "json", status: 200, body: ids.map((Id) => ({ Id })), delivers: true };
        });
        expect(await tick(0)).toMatchObject({ claimed: 1, requeued: 1 });
        expect((await txRow(transmissionId)).retry_count).toBe(1);
        expect(await tick(1)).toMatchObject({ claimed: 1, requeued: 1 });
        expect(await tick(3)).toMatchObject({ claimed: 1, transmitted: 1 });
        expect(vendor.of("create")).toHaveLength(1); // the created id was persisted: the later passes only SEND
        expect(vendor.of("send")).toHaveLength(3);
        const created = (await txRow(transmissionId)).dosespot_prescription_id as string;
        expect(new Set(sentIds())).toEqual(new Set([created]));
        for (const request of [...vendor.of("create"), ...vendor.of("send")])
          expect(request.headers["idempotency-key"]).toBe(idempotencyKey);
        expect(await orderRow(orderId)).toMatchObject({ status: "transmitted" });
        expect(vendor.deliveries(created)).toBe(1);
        neverTwice();
      },
    );

    it("a connection never made at the send is retried, not held: the next pass sends only, and the pharmacy has it once", async () => {
      const dead = await closedPort();
      const { orderId, transmissionId } = await queued();
      vendor.script("create", (): Behaviour => {
        ports[HOST] = dead; // the create has answered; the send's connection is then refused by the operating system
        return { kind: "json", status: 200, body: { Id: 9301 } };
      });
      expect(await tick(0)).toMatchObject({ claimed: 1, requeued: 1, held: 0 });
      expect((await txRow(transmissionId)).dosespot_prescription_id).toBe("9301");
      expect((await txRow(transmissionId)).last_error_class).not.toBe(UNCONFIRMED_OUTCOME_CLASS);
      expect(vendor.of("send")).toHaveLength(0);
      ports[HOST] = vendor.port; // the vendor is reachable again
      expect(await tick(1)).toMatchObject({ claimed: 1, transmitted: 1 });
      expect(vendor.of("create")).toHaveLength(1);
      expect(vendor.deliveries("9301")).toBe(1);
      expect(await orderRow(orderId)).toMatchObject({ status: "transmitted" });
      neverTwice();
    });

    it("a 422 on the send fails the order at once: no retry, nothing delivered, and no later pass sends it", async () => {
      const { orderId } = await queued();
      vendor.script("send", notTaken.http422);
      expect(await tick(0)).toMatchObject({ claimed: 1, failed: 1 });
      for (const minute of [1, 3, 7, 15, 40]) await tick(minute);
      expect(vendor.of("send")).toHaveLength(1);
      expect(sentIds().every((id) => vendor.deliveries(id) === 0)).toBe(true);
      expect(await orderRow(orderId)).toMatchObject({ status: "transmission_failed" });
    });
  },
);
