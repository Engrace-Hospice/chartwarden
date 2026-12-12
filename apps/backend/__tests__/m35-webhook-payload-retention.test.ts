// Stored webhook payloads: the Stripe retention setting (parsing, the cutoff, the purge call, the worker tick) and the accept-v1
// setting read through both vendors' real config loaders. The database is a recording fake; the SQL is proven in
// m35-webhook-payload-retention.live.test.ts. All values are synthetic.
import {
  SealOpenError,
  WEBHOOK_PAYLOAD_ACCEPT_V1_ENV,
  WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV,
} from "@chartwarden/shared";
import { describe, expect, it } from "vitest";
import {
  MAX_STRIPE_PAYLOAD_RETENTION_DAYS,
  STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV,
  stripePayloadRetentionDaysFromEnv,
  stripePayloadRetentionProblem,
} from "../src/bootstrap/webhook-retention-env";
import { claimMdWebhookConfigFromEnv } from "../src/modules/23-billing-medicare/claimmd-webhook/config";
import type { M35JobDeps } from "../src/modules/35-subscription/billing-runtime/jobs";
import { loadM35StripeConfig } from "../src/modules/35-subscription/billing-runtime/stripe-config";
import { createWebhookPayloadCipher } from "../src/modules/35-subscription/billing-runtime/webhook-payload-crypto";
import {
  CLEARED_PAYLOAD,
  purgeProcessedWebhookPayloads,
  retentionCutoff,
} from "../src/modules/35-subscription/billing-runtime/webhook-payload-retention";
import { runWebhookHandlerTick } from "../src/modules/35-subscription/billing-runtime/workers";
import type { PlatformRunner } from "../src/modules/35-subscription/routes/service-drizzle";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-12-01T12:00:00.000Z");
const KEY = Buffer.alloc(32, 0x41);
const KEY_B64 = KEY.toString("base64");

describe("STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS", () => {
  it("keeps every payload when unset or blank", () => {
    expect(stripePayloadRetentionDaysFromEnv({})).toBeUndefined();
    expect(
      stripePayloadRetentionDaysFromEnv({ [STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV]: "  " }),
    ).toBeUndefined();
  });

  it("reads a whole number of days within bounds", () => {
    for (const [raw, days] of [
      ["1", 1],
      [" 90 ", 90],
      [String(MAX_STRIPE_PAYLOAD_RETENTION_DAYS), MAX_STRIPE_PAYLOAD_RETENTION_DAYS],
    ] as const) {
      expect(
        stripePayloadRetentionDaysFromEnv({ [STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV]: raw }),
      ).toBe(days);
      expect(stripePayloadRetentionProblem(raw)).toBeNull();
    }
  });

  it("refuses anything else, naming the variable and never the value", () => {
    for (const bad of ["0", "-5", "1.5", "ninety", "1e2", "3651", "00000000", "9 0"]) {
      expect(stripePayloadRetentionProblem(bad)).not.toBeNull();
      let message = "";
      try {
        stripePayloadRetentionDaysFromEnv({ [STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV]: bad });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV);
      expect(message).not.toContain(`"${bad}"`);
    }
  });

  it("is carried by the Stripe config, and an invalid value stops it from loading", () => {
    expect(loadM35StripeConfig({} as NodeJS.ProcessEnv).payloadRetentionDays).toBeUndefined();
    expect(
      loadM35StripeConfig({
        [STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV]: "45",
      } as NodeJS.ProcessEnv).payloadRetentionDays,
    ).toBe(45);
    expect(() =>
      loadM35StripeConfig({
        [STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV]: "0",
      } as NodeJS.ProcessEnv),
    ).toThrow(STRIPE_WEBHOOK_PAYLOAD_RETENTION_DAYS_ENV);
  });
});

describe("retention cutoff", () => {
  it("is the clock minus whole days", () => {
    expect(retentionCutoff(NOW, 90).toISOString()).toBe(
      new Date(NOW.getTime() - 90 * DAY_MS).toISOString(),
    );
    expect(retentionCutoff(NOW, 1).toISOString()).toBe("2026-11-30T12:00:00.000Z");
  });
});

interface RecordedCalls {
  selects: number;
  updates: number;
  set: unknown[];
  logs: Array<{ message: string; detail: Record<string, unknown> }>;
}

function fakeJobs(cleared: ReadonlyArray<{ id: string }>): {
  jobs: M35JobDeps;
  calls: RecordedCalls;
} {
  const calls: RecordedCalls = { selects: 0, updates: 0, set: [], logs: [] };
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async () => {
              calls.selects += 1;
              return [];
            },
          }),
        }),
      }),
    }),
    update: () => ({
      set: (values: unknown) => {
        calls.set.push(values);
        return {
          where: () => ({
            returning: async () => {
              calls.updates += 1;
              return cleared;
            },
          }),
        };
      },
    }),
  };
  const platformRunner = (async (fn: (t: unknown) => unknown) =>
    fn(tx)) as unknown as PlatformRunner;
  const jobs = {
    db: {} as never,
    platformRunner,
    outbox: {} as never,
    listOrgs: async () => [],
    now: () => NOW,
    log: (message: string, detail: Record<string, unknown>) => calls.logs.push({ message, detail }),
  } as M35JobDeps;
  return { jobs, calls };
}

describe("purgeProcessedWebhookPayloads", () => {
  it("clears the payload to the empty string and reports the count and the days, nothing else", async () => {
    const { jobs, calls } = fakeJobs([{ id: "evt_1" }, { id: "evt_2" }]);
    expect(await purgeProcessedWebhookPayloads(jobs, 90)).toBe(2);
    expect(calls.set).toEqual([{ payloadCiphertext: CLEARED_PAYLOAD }]);
    expect(CLEARED_PAYLOAD).toBe("");
    expect(calls.logs).toEqual([
      {
        message: "stripe webhook payload retention cleared payloads",
        detail: { cleared: 2, retentionDays: 90 },
      },
    ]);
    expect(JSON.stringify(calls.logs)).not.toContain("evt_");
  });

  it("logs nothing when there is nothing to clear", async () => {
    const { jobs, calls } = fakeJobs([]);
    expect(await purgeProcessedWebhookPayloads(jobs, 90)).toBe(0);
    expect(calls.logs).toEqual([]);
  });
});

describe("the webhook handler tick", () => {
  const cipher = createWebhookPayloadCipher(KEY);

  it("runs only the handler pass when retention is unset (the default)", async () => {
    const { jobs, calls } = fakeJobs([{ id: "evt_1" }]);
    expect(await runWebhookHandlerTick(jobs, cipher, undefined)).toEqual({
      processed: 0,
      ignored: 0,
      failed: 0,
    });
    expect(calls.selects).toBe(1);
    expect(calls.updates).toBe(0);
  });

  it("runs the purge after the handler pass when retention is set", async () => {
    const { jobs, calls } = fakeJobs([{ id: "evt_1" }]);
    await runWebhookHandlerTick(jobs, cipher, 30);
    expect(calls.selects).toBe(1);
    expect(calls.updates).toBe(1);
  });
});

type Refusal = { vendor: string; count: number };

describe("WEBHOOK_PAYLOAD_ACCEPT_V1 through both vendors", () => {
  const claimEnv = {
    CLAIMMD_WEBHOOK_ENABLED: "true",
    CLAIMMD_ACCOUNT_KEY: "synthetic-account-key",
    CLAIMMD_ACCOUNT_USAGE: "test",
    CLAIMMD_WEBHOOK_PAYLOAD_KEY: KEY_B64,
  };
  const runner = (async () => undefined) as never;
  const stripeEnv = { M35_WEBHOOK_PAYLOAD_KEY: KEY_B64 };
  const flags = (accept: string | undefined, scheme: string | undefined) => ({
    ...(accept === undefined ? {} : { [WEBHOOK_PAYLOAD_ACCEPT_V1_ENV]: accept }),
    ...(scheme === undefined ? {} : { [WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV]: scheme }),
  });
  // a stored v1 payload, written the way the legacy scheme writes it (the format does not depend on key id or vendor)
  const storedV1 = createWebhookPayloadCipher(KEY).encrypt("{}", "evt_synthetic").ciphertext;

  const vendors = {
    stripe: (env: Record<string, string>, onRefused?: (r: Refusal) => void) =>
      loadM35StripeConfig({ ...stripeEnv, ...env } as NodeJS.ProcessEnv, onRefused).cipher,
    claimmd: (env: Record<string, string>, onRefused?: (r: Refusal) => void) =>
      claimMdWebhookConfigFromEnv({ ...claimEnv, ...env }, runner, onRefused).bound?.cipher,
  } as const;

  for (const [vendor, build] of Object.entries(vendors)) {
    describe(vendor, () => {
      // a v2 row only opens for its own vendor, so it is sealed by the vendor's own cipher
      const sealV2 = () =>
        build(flags(undefined, "bound"))?.encrypt("{}", "evt_synthetic").ciphertext ?? "";

      it("opens v1 and v2 by default, whatever the scheme", () => {
        for (const scheme of [undefined, "legacy", "bound"]) {
          const cipher = build(flags(undefined, scheme));
          expect(cipher?.decrypt(storedV1, "evt_synthetic")).toBe("{}");
          expect(cipher?.decrypt(sealV2(), "evt_synthetic")).toBe("{}");
        }
      });

      it("opens v1 when the setting is true, under either scheme", () => {
        for (const scheme of ["legacy", "bound"]) {
          expect(build(flags("true", scheme))?.decrypt(storedV1, "evt_synthetic")).toBe("{}");
        }
      });

      it("refuses v1 with the one opaque error, reports vendor and count, and still opens v2, when the setting is false", () => {
        const seen: Refusal[] = [];
        const cipher = build(flags("false", "bound"), (r) => seen.push(r));
        expect(() => cipher?.decrypt(storedV1, "evt_synthetic")).toThrow(SealOpenError);
        expect(() => cipher?.decrypt(storedV1, "evt_synthetic")).toThrow(
          "sealed envelope could not be opened",
        );
        expect(seen).toEqual([
          { vendor, count: 1 },
          { vendor, count: 2 },
        ]);
        expect(cipher?.decrypt(sealV2(), "evt_synthetic")).toBe("{}");
        expect(cipher?.scheme).toBe("bound");
      });

      it("refuses to build when the setting is false and the scheme is not bound", () => {
        for (const scheme of [undefined, "legacy"]) {
          expect(() => build(flags("false", scheme))).toThrow(WEBHOOK_PAYLOAD_SEAL_SCHEME_ENV);
        }
      });

      it("refuses to build on a typo, without echoing it", () => {
        expect(() => build(flags("flase", "bound"))).toThrow(WEBHOOK_PAYLOAD_ACCEPT_V1_ENV);
        expect(() => build(flags("flase", "bound"))).not.toThrow(/flase/);
      });
    });
  }
});
