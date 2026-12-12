// apps/backend/__tests__/m24-state-channel-health-skip.test.ts — one credential this process cannot open (a DEK version the ring no
// longer holds, a value that does not authenticate) must not stop the 15-minute health tick for every tenant after it. Infra-free:
// the tenancy transaction is stubbed, the ports are fakes.
import type { TradingPartnerCredentials } from "@chartwarden/medicaid-adapters";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CredentialKeyUnavailableError,
  CredentialUnreadableError,
} from "../src/modules/24-billing-medicaid/credential-ring-seal";
import {
  type StateChannelBreakerState,
  type StateChannelHealthWorkerDeps,
  runStateChannelHealth,
} from "../src/modules/24-billing-medicaid/jobs/state-channel-health-jobs";

vi.mock("@chartwarden/tenancy", () => ({
  withOrgContext: async (_db: unknown, _ctx: unknown, run: (tx: unknown) => unknown) => run({}),
}));

const ORG_BAD = "11111111-1111-4111-8111-111111111111";
const ORG_GOOD = "22222222-2222-4222-8222-222222222222";
const PROVIDER = "33333333-3333-4333-8333-333333333333";

const credentialsOf = (serviceState: string): TradingPartnerCredentials =>
  ({
    providerEntityId: PROVIDER,
    serviceState,
    channel: "direct_mmis",
  }) as unknown as TradingPartnerCredentials;

function depsFor(resolve: StateChannelHealthWorkerDeps["credentials"]["resolve"]) {
  const probe = vi.fn(async () => ({ ok: true }));
  const deps = {
    db: {} as never,
    activeOrgs: {
      listActiveOrgs: async () => [{ organizationId: ORG_BAD }, { organizationId: ORG_GOOD }],
    },
    listPeStates: {
      listActivePeStatesForOrg: async () => [{ providerEntityId: PROVIDER, serviceState: "OR" }],
    },
    credentials: { resolve },
    probe: { probe },
    outbox: { publish: vi.fn(async () => undefined) },
  } as unknown as StateChannelHealthWorkerDeps;
  return { deps, probe };
}

describe("state-channel health tick with an unopenable credential", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["a value that does not authenticate", () => new CredentialUnreadableError(), "unreadable"],
    [
      "a DEK version the ring no longer holds",
      () => new CredentialKeyUnavailableError("open", "v1"),
      "key_unavailable",
    ],
  ])(
    "skips the tenant's credential for %s and still probes the next tenant",
    async (_name, makeError, reason) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const breaker = new Map<string, StateChannelBreakerState>();
      const { deps, probe } = depsFor(async (_tx, input) => {
        if (input.organizationId === ORG_BAD) throw makeError();
        return credentialsOf(input.serviceState);
      });

      await runStateChannelHealth(deps, breaker);

      expect(probe).toHaveBeenCalledTimes(1);
      expect([...breaker.keys()].every((key) => key.startsWith(ORG_GOOD))).toBe(true);
      expect(breaker.size).toBe(1);
      const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
      expect(logged).toContain(ORG_BAD);
      expect(logged).toContain(reason);
      expect(logged).not.toContain(ORG_GOOD);
    },
  );

  it("does not hide any other failure: an unexpected error still ends the tick", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = depsFor(async () => {
      throw new Error("connection reset");
    });

    await expect(runStateChannelHealth(deps, new Map())).rejects.toThrow("connection reset");
  });
});
