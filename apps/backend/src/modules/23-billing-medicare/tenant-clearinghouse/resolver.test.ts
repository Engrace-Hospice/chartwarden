import { randomBytes } from "node:crypto";
import type { DbClient } from "@chartwarden/db";
import type { ClearinghouseBinding } from "@chartwarden/x12-837-client";
import {
  CH,
  InMemoryAttemptStore,
  NOT_WIRED_TRANSPORT,
  UNBOUND_BAA_REVOKED,
  UNBOUND_BINDING,
  UNBOUND_NOT_ACTIVE,
  UNBOUND_NOT_CHOSEN,
  UNBOUND_OUTSIDE,
} from "@chartwarden/x12-837-client";
import { createInMemoryHarness } from "@chartwarden/x12-837-client/testing";
import { describe, expect, it, vi } from "vitest";
import { credentialAccountReference } from "../credential-account-reference";
import type { StediTestStagingRuntime } from "../services/stedi-test-staging-runtime";
import type { ConfigRow } from "./config-store";
import { bindTransportToOrg } from "./org-bound-transport";
import { createTenantClearinghouseRuntime, withOrgOnAnomaly } from "./resolver";
import { buildClearinghouseSecretCipher } from "./secret-cipher";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_C = "33333333-3333-4333-8333-333333333333";
const KEY = "fake-key-not-a-secret#1";

async function setup(extra: Partial<Parameters<typeof createTenantClearinghouseRuntime>[0]> = {}) {
  const cipher = buildClearinghouseSecretCipher(randomBytes(32));
  let decrypts = 0;
  const counting = {
    encrypt: cipher.encrypt,
    fingerprint: cipher.fingerprint,
    fingerprintKeyId: cipher.fingerprintKeyId,
    fingerprintKeyIds: cipher.fingerprintKeyIds,
    fingerprints: cipher.fingerprints,
    decrypt: (...args: Parameters<typeof cipher.decrypt>) => {
      decrypts += 1;
      return cipher.decrypt(...args);
    },
  };
  const rows = new Map<string, ConfigRow>();
  const put = async (
    org: string,
    over: Partial<ConfigRow> & { vendor: string; mode: string | null; secret?: string },
  ) => {
    const { secret, ...rest } = over;
    const sealed =
      secret && (over.vendor === "stedi" || over.vendor === "claimmd") && over.mode
        ? await cipher.encrypt(org, secret, { vendor: over.vendor, mode: over.mode as "test" })
        : null;
    rows.set(org, {
      organizationId: org,
      status: "active",
      version: 1,
      secretCipher: sealed?.cipher ?? null,
      ...rest,
    } as ConfigRow);
  };
  const platformBinding: ClearinghouseBinding = {
    vendor: "in_memory",
    transport: createInMemoryHarness().transport,
  };
  const runtime = createTenantClearinghouseRuntime({
    db: {} as DbClient,
    cipher: counting,
    attempts: new InMemoryAttemptStore(),
    platformBinding,
    fallbackOrgIds: new Set([ORG_C]),
    isOrganizationLive: async () => true,
    readRow: async (org) => rows.get(org) ?? null,
    ...extra,
  });
  return { runtime, rows, put, platformBinding, decrypts: () => decrypts };
}

describe("per-organization clearinghouse binding", () => {
  it("is unbound at the top level (a consumer that does not resolve per org fails closed)", async () => {
    const { runtime } = await setup();
    expect(runtime.binding.vendor).toBeNull();
    expect(runtime.binding.transport).toBe(NOT_WIRED_TRANSPORT);
    expect(runtime.binding.forOrg).toBeTypeOf("function");
  });

  it("gives each org the transport of its own vendor", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, { vendor: "stedi", mode: "production", secret: KEY });
    await put(ORG_B, { vendor: "claimmd", mode: "test", secret: KEY });
    const a = await runtime.binding.forOrg?.(ORG_A);
    const b = await runtime.binding.forOrg?.(ORG_B);
    expect(a?.vendor).toBe("stedi");
    expect(a?.transport.vendor).toBe("stedi");
    expect(b?.vendor).toBe("claimmd");
    expect(b?.transport.vendor).toBe("claimmd");
    expect(a?.transport).not.toBe(b?.transport);
    // The one stamp every per-account rule keys on (acks, ERAs, Claim.MD evidence): a tenant's own credential is `tenant`.
    expect(a?.account).toBe("tenant");
    expect(b?.account).toBe("tenant");
  });

  it("restricts a staging deployment to one active Test Stedi credential fingerprint and never falls back", async () => {
    const fingerprint = "a".repeat(64);
    const staging: StediTestStagingRuntime = {
      deployment: "staging",
      status: "ready",
      reasonCode: null,
      dispatchEnabled: true,
      egressApprovalReference: "OPS-TEST-2026-01",
      target: {
        deploymentId: "staging-demo-01",
        organizationId: ORG_A,
        providerEntityId: ORG_B,
        claimId: ORG_C,
        patientId: ORG_A,
        admissionId: ORG_B,
        operatorUserId: ORG_C,
        electionEffectiveDate: "2026-12-01",
        serviceFrom: "2026-12-01",
        serviceTo: "2026-12-05",
        fixtureId: "fixture-01",
        accountReference: credentialAccountReference("stedi", KEY),
        credentialReference: "chartwarden-stedi-api-key",
        credentialFingerprint: fingerprint,
        credentialFingerprintKeyId: "synthetic-key-01",
        routeFingerprint: "c".repeat(64),
        maximumClaimSubmissions: 1,
      },
    };
    const interceptedFetch = vi.fn(async () => new Response("{}", { status: 200 }));
    const { runtime, put, platformBinding, decrypts } = await setup({
      stediTestStaging: staging,
      stediTestFetch: interceptedFetch as typeof fetch,
    });
    await put(ORG_A, {
      vendor: "stedi",
      mode: "test",
      secret: KEY,
      credentialFingerprint: fingerprint,
    } as Partial<ConfigRow> & { vendor: string; mode: string | null; secret: string });
    await put(ORG_B, { vendor: "stedi", mode: "test", secret: KEY });

    const target = await runtime.binding.forOrg?.(ORG_A);
    expect(target?.vendor).toBe("stedi");
    expect(await runtime.binding.forOrg?.(ORG_B)).toMatchObject({ vendor: null });
    const fallback = await runtime.binding.forOrg?.(ORG_C);
    expect(fallback).not.toBe(platformBinding);
    expect(fallback?.vendor).toBeNull();
    expect(decrypts()).toBe(1);
    expect(interceptedFetch).not.toHaveBeenCalled();
  });

  it("refuses a staging credential whose opaque account reference differs from the server policy", async () => {
    const staging: StediTestStagingRuntime = {
      deployment: "staging",
      status: "ready",
      reasonCode: null,
      dispatchEnabled: true,
      egressApprovalReference: "OPS-TEST-2026-01",
      target: {
        deploymentId: "staging-demo-01",
        organizationId: ORG_A,
        providerEntityId: ORG_B,
        claimId: ORG_C,
        patientId: ORG_A,
        admissionId: ORG_B,
        operatorUserId: ORG_C,
        electionEffectiveDate: "2026-12-01",
        serviceFrom: "2026-12-01",
        serviceTo: "2026-12-05",
        fixtureId: "fixture-01",
        accountReference: `stedi:credential-sha256:${"f".repeat(64)}`,
        credentialReference: "chartwarden-stedi-api-key",
        credentialFingerprint: "a".repeat(64),
        credentialFingerprintKeyId: "synthetic-key-01",
        routeFingerprint: "c".repeat(64),
        maximumClaimSubmissions: 1,
      },
    };
    const { runtime, put } = await setup({ stediTestStaging: staging });
    await put(ORG_A, {
      vendor: "stedi",
      mode: "test",
      secret: KEY,
      credentialFingerprint: "a".repeat(64),
    } as Partial<ConfigRow> & { vendor: string; mode: string | null; secret: string });
    await expect(runtime.binding.forOrg?.(ORG_A)).rejects.toMatchObject({
      code: "STEDI_TEST_STAGING_ACCOUNT_MISMATCH",
      statusCode: 503,
    });
  });

  it("keeps every staging account unbound when runtime or campaign egress is disabled", async () => {
    const staging: StediTestStagingRuntime = {
      deployment: "staging",
      status: "ready",
      reasonCode: "egress_not_approved",
      dispatchEnabled: false,
      egressApprovalReference: null,
      target: {
        deploymentId: "staging-demo-01",
        organizationId: ORG_A,
        providerEntityId: ORG_B,
        claimId: ORG_C,
        patientId: ORG_A,
        admissionId: ORG_B,
        operatorUserId: ORG_C,
        electionEffectiveDate: "2026-12-01",
        serviceFrom: "2026-12-01",
        serviceTo: "2026-12-05",
        fixtureId: "fixture-01",
        accountReference: credentialAccountReference("stedi", KEY),
        credentialReference: "chartwarden-stedi-api-key",
        credentialFingerprint: "a".repeat(64),
        credentialFingerprintKeyId: "synthetic-key-01",
        routeFingerprint: "c".repeat(64),
        maximumClaimSubmissions: 1,
      },
    };
    const { runtime, put, platformBinding, decrypts } = await setup({ stediTestStaging: staging });
    await put(ORG_A, { vendor: "stedi", mode: "test", secret: KEY });
    expect(await runtime.binding.forOrg?.(ORG_A)).not.toBe(platformBinding);
    expect(await runtime.binding.forOrg?.(ORG_A)).toMatchObject({ vendor: null });
    expect(decrypts()).toBe(0);
  });

  it("tells the composition root once per config version when an org's own account is bound (F5), and never for a platform or unbound binding", async () => {
    const bound: { organizationId: string; vendor: string; mode: string }[] = [];
    const { runtime, put, rows } = await setup({ onTenantAccountBound: (a) => void bound.push(a) });
    await put(ORG_A, { vendor: "claimmd", mode: "production", secret: KEY });
    await put(ORG_B, { vendor: "outside", mode: null });

    await runtime.binding.forOrg?.(ORG_A);
    await runtime.binding.forOrg?.(ORG_A); // cached: the same version builds nothing
    await runtime.binding.forOrg?.(ORG_B); // outside: unbound
    await runtime.binding.forOrg?.(ORG_C); // platform fallback: not the tenant's own account
    expect(bound).toEqual([{ organizationId: ORG_A, vendor: "claimmd", mode: "production" }]);

    rows.set(ORG_A, { ...(rows.get(ORG_A) as ConfigRow), version: 2 }); // a rotation: a new version is built again
    await runtime.binding.forOrg?.(ORG_A);
    expect(bound).toHaveLength(2);
  });

  it("serves nothing for outside, for a draft or verified config, and for an org with no row", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, { vendor: "outside", mode: null });
    await put(ORG_B, { vendor: "stedi", mode: "test", status: "verified", secret: KEY });
    for (const org of [ORG_A, ORG_B, "99999999-9999-4999-8999-999999999999"]) {
      expect((await runtime.binding.forOrg?.(org))?.vendor).toBeNull();
    }
  });

  it("serves nothing for a config whose BAA a platform operator revoked: it left `active`, so every consumer of the binding (sends, acknowledgment and 835 pulls) skips it", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, {
      vendor: "claimmd",
      mode: "production",
      status: "verified",
      secret: KEY,
      baaRevokedAt: new Date("2026-11-09T12:00:00Z"),
      baaRevokedReasonCode: "vendor_terminated",
    });
    const binding = await runtime.binding.forOrg?.(ORG_A);
    expect(binding).toBe(UNBOUND_BAA_REVOKED); // unbound like `not_active`, but the pulls can tell the two apart
    expect(binding?.unboundReason).toBe("baa_revoked");
    expect(binding?.vendor).toBeNull();
    expect(await runtime.usageFor(ORG_A)).toBeNull();
  });

  it("says WHY an org is unbound: outside, a config that is not live yet, nothing chosen", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, { vendor: "outside", mode: null });
    await put(ORG_B, { vendor: "stedi", mode: "test", status: "verified", secret: KEY });
    expect(await runtime.binding.forOrg?.(ORG_A)).toBe(UNBOUND_OUTSIDE);
    expect(await runtime.binding.forOrg?.(ORG_B)).toBe(UNBOUND_NOT_ACTIVE);
    expect(await runtime.binding.forOrg?.("99999999-9999-4999-8999-999999999999")).toBe(
      UNBOUND_NOT_CHOSEN,
    );
  });

  it("serves the platform env binding only to an org named in the fallback list that has no row", async () => {
    const { runtime, put, platformBinding } = await setup();
    expect(await runtime.binding.forOrg?.(ORG_C)).toBe(platformBinding);
    expect((await runtime.binding.forOrg?.(ORG_C))?.account).toBeUndefined();
    await put(ORG_C, { vendor: "outside", mode: null });
    expect(await runtime.binding.forOrg?.(ORG_C)).toBe(UNBOUND_OUTSIDE);
  });

  it("opens the credential once per version and rebuilds when the config changes", async () => {
    const { runtime, put, decrypts } = await setup();
    await put(ORG_A, { vendor: "stedi", mode: "test", secret: KEY });
    const first = await runtime.binding.forOrg?.(ORG_A);
    const second = await runtime.binding.forOrg?.(ORG_A);
    expect(second).toBe(first);
    expect(decrypts()).toBe(1);
    await put(ORG_A, { vendor: "claimmd", mode: "test", secret: KEY, version: 2 });
    const third = await runtime.binding.forOrg?.(ORG_A);
    expect(third?.vendor).toBe("claimmd");
    expect(decrypts()).toBe(2);
  });

  it("stops serving an org the moment its config leaves `active`", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, { vendor: "stedi", mode: "test", secret: KEY });
    expect((await runtime.binding.forOrg?.(ORG_A))?.vendor).toBe("stedi");
    await put(ORG_A, { vendor: "stedi", mode: "test", secret: KEY, status: "draft", version: 2 });
    expect(await runtime.binding.forOrg?.(ORG_A)).toBe(UNBOUND_NOT_ACTIVE);
  });

  it("throws, rather than going unbound, when a live credential cannot be opened", async () => {
    const { runtime, rows, put } = await setup();
    await put(ORG_A, { vendor: "stedi", mode: "test", secret: KEY });
    const row = rows.get(ORG_A) as ConfigRow;
    rows.set(ORG_A, { ...row, secretCipher: "AAAA" });
    // A typed 503 (never a bare Error, which surfaces as a 500 on a route that resolves the binding).
    const unreadable = { code: "CLEARINGHOUSE_CREDENTIAL_UNREADABLE", statusCode: 503 };
    await expect(runtime.binding.forOrg?.(ORG_A)).rejects.toMatchObject(unreadable);
    rows.set(ORG_A, { ...row, secretCipher: null });
    await expect(runtime.binding.forOrg?.(ORG_A)).rejects.toMatchObject(unreadable);
  });

  it("binds each org's transport to that org: a call naming another org is refused before the vendor", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, { vendor: "stedi", mode: "test", secret: KEY });
    await put(ORG_B, { vendor: "stedi", mode: "test", secret: KEY });
    const a = await runtime.binding.forOrg?.(ORG_A);
    const ctxFor = (organizationId: string) => ({
      organizationId,
      providerEntityId: "44444444-4444-4444-8444-444444444444",
      payerId: "PAYER",
      correlationId: "c-1",
      usage: "test" as const,
    });
    const submission = {
      kind: "claim" as const,
      controlNumber: "CTRL1",
      idempotencyKey: "k1",
      payload: { format: "x12" as const, x12: "ISA*00~" },
    };
    const calls = [
      await a?.transport.submitClaim(ctxFor(ORG_B), submission),
      await a?.transport.submitNotice(ctxFor(ORG_B), { ...submission, kind: "noe" as const }),
      await a?.transport.fetchAcknowledgments(ctxFor(ORG_B), null),
      await a?.transport.fetchRemittances(ctxFor(ORG_B), null),
      await a?.transport.fetchClaimStatus(ctxFor(ORG_B), "CTRL1"),
    ];
    for (const result of calls) {
      expect(result && !result.ok && result.degraded.code).toBe(CH.INVALID_REQUEST);
      expect(result && !result.ok && result.degraded.reason).toMatch(
        /belongs to another organization/,
      );
    }
  });

  it("refuses a call whose usage is not the mode of the very row the binding was built from, retryably and before any request (re-review L2)", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, { vendor: "claimmd", mode: "test", secret: KEY });
    const a = await runtime.binding.forOrg?.(ORG_A);
    const ctx = {
      organizationId: ORG_A,
      providerEntityId: "44444444-4444-4444-8444-444444444444",
      payerId: "PAYER",
      correlationId: "c-1",
      usage: "production" as const, // the context was read when the org was in production; the binding is the TEST account
    };
    const submission = {
      kind: "claim" as const,
      controlNumber: "CTRL1",
      idempotencyKey: "k1",
      payload: { format: "x12" as const, x12: "ISA*00~" },
    };
    const results = [
      await a?.transport.submitClaim(ctx, submission),
      await a?.transport.submitNotice(ctx, { ...submission, kind: "noe" as const }),
      await a?.transport.fetchAcknowledgments(ctx, null),
      await a?.transport.fetchRemittances(ctx, null),
      await a?.transport.fetchClaimStatus(ctx, "CTRL1"),
      await a?.transport.checkEligibility(ctx, {} as never),
    ];
    for (const result of results) {
      expect(result && !result.ok && result.degraded.code).toBe(CH.UNAVAILABLE);
      expect(result && !result.ok && result.degraded.reason).toMatch(/mode changed/);
    }
  });

  it("reports an org's live mode, and nothing for a config that is not live", async () => {
    const { runtime, put } = await setup();
    await put(ORG_A, { vendor: "stedi", mode: "production", secret: KEY });
    await put(ORG_B, { vendor: "claimmd", mode: "test", status: "draft", secret: KEY });
    expect(await runtime.usageFor(ORG_A)).toBe("production");
    expect(await runtime.usageFor(ORG_B)).toBeNull();
    expect(await runtime.usageFor(ORG_C)).toBeNull();
  });
});

describe("transport anomalies name the organization", () => {
  it("hands the anomaly sink the organization whose transport raised it (a per-org account's warning must be attributable)", () => {
    const seen: { anomaly: unknown; context: unknown }[] = [];
    const sink = withOrgOnAnomaly((anomaly, context) => seen.push({ anomaly, context }), ORG_A);
    sink?.({ type: "reconciled_from_upload_list", idempotencyKey: "k1" });
    expect(seen).toEqual([
      {
        anomaly: { type: "reconciled_from_upload_list", idempotencyKey: "k1" },
        context: { organizationId: ORG_A },
      },
    ]);
  });

  it("is absent when no sink is configured", () => {
    expect(withOrgOnAnomaly(undefined, ORG_A)).toBeUndefined();
  });
});

describe("bindTransportToOrg usage guard", () => {
  const ctx = (usage: "test" | "production") => ({
    organizationId: ORG_A,
    providerEntityId: "44444444-4444-4444-8444-444444444444",
    payerId: "PAYER",
    correlationId: "c-1",
    usage,
  });

  it("lets a call through only when its usage is the bound mode", async () => {
    const reached: string[] = [];
    const inner = {
      vendor: "claimmd",
      fetchClaimStatus: async (c: { usage: string }) => {
        reached.push(c.usage);
        return { ok: true, value: null };
      },
    } as never;
    const bound = bindTransportToOrg(
      { ...(inner as object), checkEligibility: async () => ({ ok: true }) } as never,
      ORG_A,
      "test",
    );
    await bound.fetchClaimStatus(ctx("test"), "CTRL1").catch(() => undefined);
    const refused = await bound.fetchClaimStatus(ctx("production"), "CTRL1").catch(() => undefined);
    expect(reached).toEqual(["test"]);
    expect(refused && !refused.ok && refused.degraded.code).toBe(CH.UNAVAILABLE);
  });
});

describe("an organization that is not live gets no transport (7A security review L1)", () => {
  it("an active config on an organization that is not live is UNBOUND_NOT_ACTIVE, and its cached transport is dropped", async () => {
    let live = true;
    const { runtime, put, decrypts } = await setup({ isOrganizationLive: async () => live });
    await put(ORG_A, { vendor: "stedi", mode: "production", secret: KEY });

    expect((await runtime.binding.forOrg?.(ORG_A))?.vendor).toBe("stedi");
    live = false; // e.g. the organization was suspended, or has not gone live yet
    expect(await runtime.binding.forOrg?.(ORG_A)).toBe(UNBOUND_NOT_ACTIVE);
    live = true;
    expect((await runtime.binding.forOrg?.(ORG_A))?.vendor).toBe("stedi");
    expect(decrypts()).toBe(2); // the transport was rebuilt: nothing stayed cached while the organization was not live
  });

  it("the platform env fallback org is held too (nothing is sent for an organization that is not live)", async () => {
    const { runtime } = await setup({ isOrganizationLive: async () => false });
    expect(await runtime.binding.forOrg?.(ORG_C)).toBe(UNBOUND_NOT_ACTIVE);
  });

  it("an organization that is not live has no live usage either (one rule behind both)", async () => {
    const { runtime, put } = await setup({ isOrganizationLive: async () => false });
    await put(ORG_A, { vendor: "claimmd", mode: "production", secret: KEY });
    expect(await runtime.usageFor(ORG_A)).toBeNull();
  });

  it("a live organization is unchanged", async () => {
    const { runtime, put } = await setup({ isOrganizationLive: async () => true });
    await put(ORG_A, { vendor: "claimmd", mode: "production", secret: KEY });
    expect((await runtime.binding.forOrg?.(ORG_A))?.vendor).toBe("claimmd");
    expect(await runtime.usageFor(ORG_A)).toBe("production");
  });

  it("a read that cannot say whether the organization is live fails the call (the job retries, loudly); it never sends", async () => {
    const { runtime, put } = await setup({
      isOrganizationLive: async () => {
        throw new Error("organization status unavailable");
      },
    });
    await put(ORG_A, { vendor: "claimmd", mode: "production", secret: KEY });
    await expect(runtime.binding.forOrg?.(ORG_A)).rejects.toThrow(/status unavailable/);
  });
});
