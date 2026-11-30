import { readFileSync } from "node:fs";
import { join } from "node:path";
// CW-AC-21 / CW-AC-23 — the DoseSpot HTTP adapter on a REAL SOCKET (a loopback server standing in for DoseSpot).
//
// Runs under vitest (Node) in `bun run test`, and under `bun test` in production's runtime (`bun run test:m12:wire:bun`, the CI step
// beside the unit suite: the runtime's own error shapes are what the adapter's "was the connection ever made" test reads).
//
// *** NOT VENDOR-VERIFIED. *** The server is OUR double (`_loopback-dosespot-vendor.ts`): every status and field name it serves is OUR
// contract's or invented (`VENDOR_FIXTURES` carries each one's provenance). What this proves is the adapter's behaviour on the wire
// GIVEN those answers: which requests it makes, that it makes only one send, which transport failures it holds and which it retries,
// that it never follows a redirect, and that nothing the vendor says or was told survives in what it throws. What it cannot prove is
// that DoseSpot accepts our field names or answers as the double does: that is the sandbox run
// (docs/runbooks/m12-dosespot-sandbox-readiness.md). The injected-`fetch` suite in packages/dosespot/__tests__/http-client.test.ts
// keeps the logic cases; this file is the transport.
import {
  DOSESPOT_WIRE_MAPPING_VERIFIED,
  DegradedError,
  type DoseSpotNewRxPayload,
  type DoseSpotTenantConfig,
  type DoseSpotTenantConfigResolver,
  UnconfirmedOutcomeError,
  WIRE_FIELD_MAPPING_VERIFIED,
  createHttpDoseSpotClient,
  createHttpDoseSpotConnectionProbe,
  isUnconfirmedOutcomeError,
  unverifiedEndpoints,
} from "@chartwarden/dosespot";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Behaviour,
  type LoopbackVendor,
  VENDOR_FIXTURES,
  type VendorFixture,
  closedPort,
  deliveredButUnanswered,
  loopbackFetch,
  notTaken,
  startLoopbackVendor,
} from "./_loopback-dosespot-vendor";

const ORG = "11111111-1111-4111-8111-111111111111";
const HOST = "vendor.fixture.invalid";
const CLINIC_KEY = "wire-clinic-key-CANARY-5e1a";
const SUBSCRIPTION_KEY = "wire-subscription-key-CANARY-77c2";
const BEARER = "wire-bearer-CANARY-9d3e";
const VENDOR_ECHOED_NAME = "VENDOR-ECHOED-NAME-CANARY-b41f"; // a string only the vendor's answer carries, standing for a name or a drug in free text
const SHORT_TIMEOUT_MS = 300;

const NEWRX: DoseSpotNewRxPayload = {
  medicationOrderId: "mo-wire-1",
  dosespotPatientId: "501",
  dosespotPrescriberId: "700",
  rxnormRxcui: "197361",
  strength: "5 mg",
  sigStructured: {
    doseQuantity: 1,
    doseUnit: "tablet",
    route: "oral",
    frequencyCode: "BID",
    asNeeded: false,
  },
  quantity: 30,
  daysSupply: 15,
  refillsAuthorized: 0,
};

const config = (): DoseSpotTenantConfig => ({
  baseUrl: `https://${HOST}/webapi/v2`,
  subscriptionKey: SUBSCRIPTION_KEY,
  clinicId: "clinic-wire",
  clinicKey: CLINIC_KEY,
  serviceClinicianId: "900",
  epcsCertified: false,
});
const resolver: DoseSpotTenantConfigResolver = {
  isConfigured: () => true,
  isConfiguredFor: async () => true,
  configFor: async () => config(),
  configuredOrganizationIds: () => [ORG],
};

/** Everything an error carries: name, message, stack, own properties, and its whole `cause` chain. */
function everythingAbout(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (!(current instanceof Error)) {
      parts.push(String(current));
      break;
    }
    parts.push(
      current.name,
      current.message,
      String(current.stack),
      JSON.stringify(current, Object.getOwnPropertyNames(current)),
    );
    current = (current as { cause?: unknown }).cause;
  }
  return parts.join("\n");
}

const basicOf = (clinicId: string, key: string) =>
  `Basic ${Buffer.from(`${clinicId}:${key}`, "utf8").toString("base64")}`;

const settle = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to fail");
};

describe("the DoseSpot adapter on a real socket (OUR behaviour; NOT verified against DoseSpot)", () => {
  const stops: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });
  const vendor = async (): Promise<LoopbackVendor> => {
    const v = await startLoopbackVendor();
    stops.push(() => v.stop());
    return v;
  };
  const clientOn = (ports: Record<string, number>) => {
    const net = loopbackFetch(ports);
    return {
      net,
      client: createHttpDoseSpotClient({
        resolver,
        fetch: net.fetch,
        sleep: async () => undefined,
        requestTimeoutMs: SHORT_TIMEOUT_MS,
      }),
    };
  };

  it("runs under the runtime it is meant to prove (production's Bun in the CI step)", () => {
    if (process.env.M12_WIRE_EXPECT_BUN !== "1") {
      expect(process.versions.node).toBeTruthy();
      return;
    }
    expect(process.versions.bun).toBeTruthy();
    // In CI the step must run production's version (the Dockerfile's), or it can no longer catch what Bun 1.3.5 does: a drifted pin fails here.
    if (process.env.GITHUB_ACTIONS === "true") {
      const dockerfile = readFileSync(join(__dirname, "../../../Dockerfile"), "utf8");
      const productionBun = /^FROM oven\/bun:(\d+\.\d+\.\d+)/m.exec(dockerfile)?.[1];
      expect(productionBun).toBeTruthy();
      expect(process.versions.bun).toBe(productionBun);
    }
  });

  describe("what it puts on the wire (the half a sandbox run replaces; our shape, not DoseSpot's)", () => {
    it("mints with Basic clinicId:clinicKey and the Subscription-Key, then creates and sends with a Bearer token and ONE Idempotency-Key", async () => {
      const v = await vendor();
      const { client, net } = clientOn({ [HOST]: v.port });
      const out = await client.transmitNewRx(ORG, NEWRX, "idem-wire-1");
      expect(out.dosespotPrescriptionId).toBe("9001");
      expect(net.unrouted).toEqual([]);

      const [token] = v.of("token");
      expect(token?.path).toBe("/webapi/v2/connect/token");
      expect(token?.headers.authorization).toBe(basicOf("clinic-wire", CLINIC_KEY));
      expect(token?.headers["subscription-key"]).toBe(SUBSCRIPTION_KEY);
      expect(token?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
      const form = new URLSearchParams(token?.body);
      expect(form.get("grant_type")).toBe("password");
      expect(form.get("Username")).toBe("700"); // the prescriber's own clinician: transmitNewRx authenticates as the prescriber
      expect(form.get("scope")).toBe("api");

      const [create] = v.of("create");
      const [send] = v.of("send");
      expect(create?.path).toBe("/webapi/v2/api/patients/501/prescriptions/coded");
      expect(send?.path).toBe("/webapi/v2/api/patients/501/prescriptions/send");
      for (const call of [create, send]) {
        expect(call?.headers.authorization).toBe(
          `Bearer ${VENDOR_FIXTURES.tokenOk.body.access_token}`,
        );
        expect(call?.headers["subscription-key"]).toBe(SUBSCRIPTION_KEY);
        expect(call?.headers["idempotency-key"]).toBe("idem-wire-1");
      }
      expect(JSON.parse(send?.body ?? "{}")).toEqual({ prescriptionIds: [9001] });
      expect(v.deliveries("9001")).toBe(1);
    });

    // Bun 1.3.5 (production) re-sends a POST ITSELF when a reused keep-alive connection closes before any answer, so the vendor sees one
    // attempt twice. The socket cases below fail under `bun test` on 1.3.5 without this; this case fails under Node too.
    it("asks for a fresh connection on EVERY request, so the runtime has no stale connection to re-send a POST on", async () => {
      const v = await vendor();
      const net = loopbackFetch({ [HOST]: v.port });
      const inits: Array<{ readonly keepalive?: false }> = [];
      const client = createHttpDoseSpotClient({
        resolver,
        fetch: (url, init) => {
          inits.push(init);
          return net.fetch(url, init);
        },
        sleep: async () => undefined,
        requestTimeoutMs: SHORT_TIMEOUT_MS,
      });
      await client.transmitNewRx(ORG, NEWRX, "idem-wire-0");
      expect(inits).toHaveLength(3); // the token, the create, the send
      expect(inits.every((init) => init.keepalive === false)).toBe(true);
    });

    it("another process given the persisted created id sends ONLY: no second create reaches the vendor, and the key is the same", async () => {
      const v = await vendor();
      const first = clientOn({ [HOST]: v.port });
      await first.client
        .transmitNewRx(ORG, NEWRX, "idem-wire-2", {
          onCreated: async () => {
            throw new Error("the id could not be remembered");
          },
        })
        .catch(() => undefined);
      expect(v.of("create")).toHaveLength(1);
      expect(v.of("send")).toHaveLength(0); // a create that could not be remembered stops before the send

      // a fresh client has none of the first one's in-process memory: the persisted id is all it has
      const replica = clientOn({ [HOST]: v.port });
      await replica.client.transmitNewRx(ORG, NEWRX, "idem-wire-2", {
        createdPrescriptionId: "9001",
      });
      expect(v.of("create")).toHaveLength(1);
      expect(v.of("send")).toHaveLength(1);
      expect(v.of("send")[0]?.headers["idempotency-key"]).toBe("idem-wire-2");
      expect(v.deliveries("9001")).toBe(1);
    });
  });

  describe("a transport failure on the SEND: a connection never made is retried, anything that may have left is held and sent once", () => {
    it("a refused connection (a port nothing listens on) is `never made`: retryable, not held, nothing delivered", async () => {
      const v = await vendor();
      const dead = await closedPort();
      const ports: Record<string, number> = { [HOST]: v.port };
      const { client } = clientOn(ports);
      const err = await settle(
        client.transmitNewRx(ORG, NEWRX, "idem-wire-3", {
          // the token and the create have answered; the send's connection is then refused by the operating system
          onCreated: async () => {
            ports[HOST] = dead;
          },
        }),
      );
      expect(err).toBeInstanceOf(DegradedError);
      expect(isUnconfirmedOutcomeError(err)).toBe(false);
      expect((err as DegradedError).retryable).toBe(true);
      expect(v.of("send")).toHaveLength(0);
      expect(v.deliveries("9001")).toBe(0);
    });

    it.each<readonly [string, Behaviour]>([
      ["a socket dropped after the request was read", deliveredButUnanswered.dropped],
      ["an answer that never comes (the request timeout)", deliveredButUnanswered.hung],
      ["a status line and half a body, then a reset", deliveredButUnanswered.truncated],
      ["a 500", deliveredButUnanswered.http500],
      ["a 502 with no body", deliveredButUnanswered.http502],
      ["a 200 with an empty body (no echo of our id)", deliveredButUnanswered.emptyOk],
    ])(
      "%s: the outcome is UNCONFIRMED, the send is attempted once, and the pharmacy has it once",
      async (_name, behaviour) => {
        const v = await vendor();
        v.script("send", behaviour);
        const { client } = clientOn({ [HOST]: v.port });
        const err = await settle(client.transmitNewRx(ORG, NEWRX, "idem-wire-4"));
        expect(err).toBeInstanceOf(UnconfirmedOutcomeError);
        expect((err as UnconfirmedOutcomeError).retryable).toBe(false);
        expect(v.of("send")).toHaveLength(1);
        expect(v.deliveries("9001")).toBe(1);
      },
    );

    it.each<readonly [string, Behaviour, boolean]>([
      ["a 429", notTaken.http429, true],
      ["a 503", notTaken.http503, true],
      ["a 422", notTaken.http422, false],
    ])(
      "%s was refused before it was taken: not held, attempted once, nothing delivered",
      async (_name, behaviour, retryable) => {
        const v = await vendor();
        v.script("send", behaviour);
        const { client } = clientOn({ [HOST]: v.port });
        const err = await settle(client.transmitNewRx(ORG, NEWRX, "idem-wire-5"));
        expect(err).toBeInstanceOf(DegradedError);
        expect(isUnconfirmedOutcomeError(err)).toBe(false);
        expect((err as DegradedError).retryable).toBe(retryable);
        expect(v.of("send")).toHaveLength(1);
        expect(v.deliveries("9001")).toBe(0);
      },
    );

    it("a create accepted with an answer nobody can read is held with NO send (the prescription may exist)", async () => {
      const v = await vendor();
      v.script("create", { kind: "json", status: 200, text: "<html>not json</html>" });
      const { client } = clientOn({ [HOST]: v.port });
      const err = await settle(client.transmitNewRx(ORG, NEWRX, "idem-wire-6"));
      expect(err).toBeInstanceOf(UnconfirmedOutcomeError);
      expect(v.of("send")).toHaveLength(0);
    });
  });

  describe("a redirect is never followed: the clinic key and the Subscription-Key stay where they were sent", () => {
    it("a 307 on the token endpoint leaves the redirect target untouched, and the call fails", async () => {
      const v = await vendor();
      const elsewhere = await vendor();
      v.script("token", {
        kind: "redirect",
        status: 307,
        location: `http://127.0.0.1:${elsewhere.port}/webapi/v2/connect/token`,
      });
      const { client } = clientOn({ [HOST]: v.port });
      const err = await settle(client.transmitNewRx(ORG, NEWRX, "idem-wire-7"));
      expect(err).toBeInstanceOf(DegradedError);
      expect(elsewhere.requests).toHaveLength(0);
      expect(v.of("create")).toHaveLength(0);
    });

    it("a 308 on the send leaves the target untouched and the send is held (it left, its answer is not an answer)", async () => {
      const v = await vendor();
      const elsewhere = await vendor();
      v.script("send", {
        kind: "redirect",
        status: 308,
        location: `http://127.0.0.1:${elsewhere.port}/webapi/v2/api/patients/501/prescriptions/send`,
      });
      const { client } = clientOn({ [HOST]: v.port });
      const err = await settle(client.transmitNewRx(ORG, NEWRX, "idem-wire-8"));
      expect(err).toBeInstanceOf(UnconfirmedOutcomeError);
      expect(elsewhere.requests).toHaveLength(0);
      expect(v.of("send")).toHaveLength(1);
    });
  });

  describe("a vendor that echoes everything it was told: nothing it said survives in what the adapter throws", () => {
    const echo =
      (status: number) =>
      (request: { headers: Record<string, unknown>; body: string }): Behaviour => ({
        kind: "json",
        status,
        body: {
          Result: {
            ResultCode: "ERROR",
            ResultDescription: `rejected ${String(request.headers.authorization)} / ${String(request.headers["subscription-key"])} / ${request.body} / ${VENDOR_ECHOED_NAME} / ${BEARER}`,
          },
        },
      });

    const cases: ReadonlyArray<readonly [string, "token" | "create" | "send", number]> = [
      ["the token endpoint's 401", "token", 401],
      ["the token endpoint's 400", "token", 400],
      ["the create's 400", "create", 400],
      ["the create's 200 carrying Result.ResultCode ERROR", "create", 200],
      ["the send's 422", "send", 422],
      ["the send's 500 (held)", "send", 500],
      ["the send's 200 carrying Result.ResultCode ERROR", "send", 200],
    ];
    it.each(cases)(
      "%s: no key, token, header or vendor free text in the error, its message, its stack or its cause",
      async (_name, route, status) => {
        const v = await vendor();
        v.script(route, echo(status));
        const { client } = clientOn({ [HOST]: v.port });
        const err = await settle(client.transmitNewRx(ORG, NEWRX, "idem-wire-9"));
        const text = everythingAbout(err);
        for (const secret of [
          CLINIC_KEY,
          SUBSCRIPTION_KEY,
          BEARER,
          VENDOR_ECHOED_NAME,
          VENDOR_FIXTURES.tokenOk.body.access_token,
          basicOf("clinic-wire", CLINIC_KEY),
          Buffer.from(`clinic-wire:${CLINIC_KEY}`, "utf8").toString("base64"),
        ])
          expect(text, `the error text carries ${secret.slice(0, 18)}…`).not.toContain(secret);
      },
    );
  });

  describe("the connection test on a real socket: a closed set, never an error, never a secret", () => {
    const probeOn = (port: number) =>
      createHttpDoseSpotConnectionProbe({
        fetch: loopbackFetch({ [HOST]: port }).fetch,
        requestTimeoutMs: SHORT_TIMEOUT_MS,
      });

    it("asks for a fresh connection too", async () => {
      const v = await vendor();
      const net = loopbackFetch({ [HOST]: v.port });
      const inits: Array<{ readonly keepalive?: false }> = [];
      const probe = createHttpDoseSpotConnectionProbe({
        fetch: (url, init) => {
          inits.push(init);
          return net.fetch(url, init);
        },
        requestTimeoutMs: SHORT_TIMEOUT_MS,
      });
      expect(await probe.probe(config())).toBe("ok");
      expect(inits.map((init) => init.keepalive)).toEqual([false]);
    });

    it("is ok for an answer with an access token, in one request that touches no clinical endpoint", async () => {
      const v = await vendor();
      expect(await probeOn(v.port).probe(config())).toBe("ok");
      expect(v.requests.map((r) => r.route)).toEqual(["token"]);
    });

    it.each<readonly [string, Behaviour, string]>([
      ["401", { kind: "json", status: 401, text: CLINIC_KEY }, "credential_rejected"],
      ["400", { kind: "json", status: 400, text: VENDOR_ECHOED_NAME }, "credential_rejected"],
      // PINNED, and the sandbox run's trap: a wrong token PATH (a 404) reads as rejected credentials, because every non-retryable
      // non-2xx is `credential_rejected`. A 404 or 422 from the token endpoint means "check the path and the form first".
      ["404", { kind: "json", status: 404, body: {} }, "credential_rejected"],
      ["200 with no access token", { kind: "json", status: 200, body: {} }, "credential_rejected"],
      ["503", { kind: "json", status: 503, body: {} }, "unreachable"],
      ["429", { kind: "json", status: 429, body: {} }, "unreachable"],
      ["200 nobody can read", { kind: "json", status: 200, text: "<html/>" }, "unreachable"],
      ["dropped socket", { kind: "drop" }, "unreachable"],
      ["no answer", { kind: "hang" }, "unreachable"],
    ])("a %s from the token endpoint is %s", async (_name, behaviour, outcome) => {
      const v = await vendor();
      v.script("token", behaviour);
      expect(await probeOn(v.port).probe(config())).toBe(outcome);
    });

    it("a refused connection is unreachable, and a redirect is unreachable with the target untouched", async () => {
      expect(await probeOn(await closedPort()).probe(config())).toBe("unreachable");
      const v = await vendor();
      const elsewhere = await vendor();
      v.script("token", {
        kind: "redirect",
        status: 307,
        location: `http://127.0.0.1:${elsewhere.port}/webapi/v2/connect/token`,
      });
      expect(await probeOn(v.port).probe(config())).toBe("unreachable");
      expect(elsewhere.requests).toHaveLength(0);
    });
  });
});

describe("no invented wire shape is ever presented as verified", () => {
  const fixtures: readonly VendorFixture[] = Object.values(VENDOR_FIXTURES);

  it("every canned vendor answer names where it came from", () => {
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) expect(fixture.provenance).toBeTruthy();
  });

  it("a verification flag may say `verified` only once every canned answer is a recorded sandbox answer", () => {
    const flags: boolean[] = [WIRE_FIELD_MAPPING_VERIFIED, DOSESPOT_WIRE_MAPPING_VERIFIED];
    const anyNotRecorded = fixtures.some((f) => f.provenance !== "sandbox-recorded");
    if (anyNotRecorded) expect(flags.some(Boolean)).toBe(false);
  });

  it("the unverified-endpoint list is not empty while no sandbox run has happened", () => {
    expect(unverifiedEndpoints().length).toBeGreaterThan(0);
  });
});
