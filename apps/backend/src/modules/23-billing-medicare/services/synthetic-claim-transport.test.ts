import { ClaimMdTransport, StediTransport } from "@chartwarden/x12-837-client";
import { describe, expect, it } from "vitest";
import { buildApplicationM23WorkerDeps } from "../jobs/application-worker-runtime";
import {
  type IsolatedStediTestRuntimeBinding,
  invokeSyntheticClaimMdFakeUpload,
  syntheticArtifactDigest,
  syntheticClaimMdTestRuntimeAllowed,
  syntheticFakeTransportRuntimeAllowed,
  syntheticStediTestRuntimeAllowed,
} from "./synthetic-claim-transport";

const ids = {
  org: "8154d7b0-af0e-46fa-9231-3c0f989b4560",
  user: "887a0399-8a63-4690-ab35-af5cb41303c5",
  claim: "d8a1c117-6c3d-4e1d-92df-0076f19bce28",
  provider: "e2723ee8-2cad-4987-a42c-8cb73b860978",
};
const fingerprint = "a".repeat(64);
const interceptedFetch: typeof fetch = async () => Response.json({ status: "SUCCESS" });
const x12 = [
  "ISA*00*          *00*          *ZZ*34652          *ZZ*CLAIMMD       *261207*0100*^*00501*000000001*0*T*:~",
  "GS*HC*34652*CLAIMMD*20261207*010000*1*X*005010X223A2~",
  "ST*837*1*005010X223A2~",
  "BHT*0019*00*SYNTHETIC-1*20261207*0100*CH~",
  "SE*2*1~",
  "GE*1*1~",
  "IEA*1*000000001~",
].join("");

function runtime(role: "api" | "worker" = "api") {
  return {
    DATABASE_URL: "postgres://chartwarden_app:unused@postgres:5432/bilch1t",
    NODE_ENV: "development",
    PROCESS_ROLE: role,
    SYNTHETIC_BILCH1T_FAKE_TRANSPORT: "1",
    SYNTHETIC_BILLING_TEST_ORG_ID: ids.org,
    SYNTHETIC_BILLING_TEST_USER_ID: ids.user,
    SYNTHETIC_BILCH1T_CLAIM_ID: ids.claim,
    SYNTHETIC_BILCH1T_PROVIDER_ID: ids.provider,
    CLAIMMD_ACCOUNT_USAGE: "test",
    CLAIMMD_ACCOUNT_REFERENCE: "claimmd-test-main",
    SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT: fingerprint,
  };
}

describe("M23 durable synthetic transport boundary", () => {
  it("binds Stedi Test to the dedicated private runtime and rejects production fallback", () => {
    const env = {
      DATABASE_URL: "postgres://chartwarden_app:unused@127.0.0.1:55441/bilch2r1",
      REDIS_URL: "redis://127.0.0.1:55442/2",
      NODE_ENV: "development",
      PROCESS_ROLE: "worker",
      SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
      SYNTHETIC_BILLING_TEST_ORG_ID: ids.org,
      SYNTHETIC_BILLING_TEST_USER_ID: ids.user,
      SYNTHETIC_BILCH2R1_CLAIM_ID: ids.claim,
      SYNTHETIC_BILCH2R1_PROVIDER_ID: ids.provider,
      SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: fingerprint,
      STEDI_TEST_KEY_IS_TEST: "yes",
      STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
      STEDI_TEST_CREDENTIAL_REF: "fixture:stedi-test-key",
      STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:local-intercept",
      STEDI_TEST_SUBMITTER_ID: "SYNTHETIC1",
      STEDI_TEST_PAYER_ID: "STEDI",
      STEDI_TEST_API_KEY: "synthetic-intercept-only",
    };
    expect(syntheticStediTestRuntimeAllowed(env, "worker")).toBe(true);
    expect(
      syntheticStediTestRuntimeAllowed({ ...env, STEDI_API_KEY: "production" }, "worker"),
    ).toBe(false);
    expect(
      syntheticStediTestRuntimeAllowed({ ...env, STEDI_TEST_API_KEY: undefined }, "worker"),
    ).toBe(false);
    expect(syntheticStediTestRuntimeAllowed({ ...env, NODE_ENV: "production" }, "worker")).toBe(
      false,
    );
    expect(
      syntheticStediTestRuntimeAllowed({ ...env, DATABASE_URL: runtime().DATABASE_URL }, "worker"),
    ).toBe(false);
    const deps = buildApplicationM23WorkerDeps({
      env,
      attempts: {} as never,
      connection: {} as never,
      db: {} as never,
      interceptedFetch: async () => Response.json({ status: "SUCCESS" }),
      syntheticStediResponseStore: { capture: async () => {} } as never,
    });
    expect(deps.syntheticStediTestTransport?.credentialReference).toBe("fixture:stedi-test-key");
    expect(deps.syntheticStediTestTransport?.transport).toBeInstanceOf(StediTransport);
  });

  it("requires an in-process capability bound to one disposable database, Redis run, and interceptor", () => {
    const binding: IsolatedStediTestRuntimeBinding = {
      database: {
        host: "127.0.0.1",
        port: "55991",
        database: "cw_s2q_fixture_7f3a",
        role: "chartwarden_app",
      },
      redis: { host: "127.0.0.1", port: "55992", database: 7, runId: "a".repeat(40) },
      organizationId: ids.org,
      userId: ids.user,
      providerEntityId: ids.provider,
      claimId: ids.claim,
      routeFingerprint: fingerprint,
      interceptedFetch,
    };
    const env = {
      DATABASE_URL: "postgres://chartwarden_app:fixture@127.0.0.1:55991/cw_s2q_fixture_7f3a",
      REDIS_URL: "redis://127.0.0.1:55992/7",
      NODE_ENV: "test",
      PROCESS_ROLE: "worker",
      SYNTHETIC_BILCH2R1_STEDI_TEST_TRANSPORT: "1",
      SYNTHETIC_BILLING_TEST_ORG_ID: ids.org,
      SYNTHETIC_BILLING_TEST_USER_ID: ids.user,
      SYNTHETIC_BILCH2R1_CLAIM_ID: ids.claim,
      SYNTHETIC_BILCH2R1_PROVIDER_ID: ids.provider,
      SYNTHETIC_BILCH2R1_ROUTE_FINGERPRINT: fingerprint,
      STEDI_TEST_KEY_IS_TEST: "yes",
      STEDI_TEST_ACCOUNT_REFERENCE: "engrace-hospice-test",
      STEDI_TEST_CREDENTIAL_REF: "fixture:s2q-test-key",
      STEDI_TEST_ROUTE_APPROVAL_REF: "fixture:s2q-interceptor",
      STEDI_TEST_SUBMITTER_ID: "SYNTHETIC1",
      STEDI_TEST_PAYER_ID: "STEDI",
      STEDI_TEST_API_KEY: "fixture:never-sent",
    };

    expect(syntheticStediTestRuntimeAllowed(env, "worker", binding)).toBe(true);
    // The historical local path is still the only default path; a portable DB cannot opt in by env alone.
    expect(syntheticStediTestRuntimeAllowed(env, "worker")).toBe(false);
    expect(
      syntheticStediTestRuntimeAllowed(
        { ...env, DATABASE_URL: "postgres://chartwarden_app:x@127.0.0.1:55993/other" },
        "worker",
        binding,
      ),
    ).toBe(false);
    expect(
      syntheticStediTestRuntimeAllowed(
        { ...env, REDIS_URL: "redis://127.0.0.1:55993/7" },
        "worker",
        binding,
      ),
    ).toBe(false);
    expect(
      syntheticStediTestRuntimeAllowed({ ...env, NODE_ENV: "production" }, "worker", binding),
    ).toBe(false);
    expect(
      syntheticStediTestRuntimeAllowed(
        { ...env, STEDI_API_KEY: "present-but-never-printed" },
        "worker",
        binding,
      ),
    ).toBe(false);

    const deps = buildApplicationM23WorkerDeps({
      env,
      attempts: {} as never,
      connection: { host: "127.0.0.1", port: 55992, db: 7, maxRetriesPerRequest: null },
      db: {} as never,
      interceptedFetch,
      isolatedStediTestRuntimeBinding: binding,
      syntheticStediResponseStore: { capture: async () => {} } as never,
    });
    expect(deps.isolatedStediTestRuntimeBinding).toBe(binding);
    expect(deps.syntheticStediTestTransport?.credentialReference).toBe("fixture:s2q-test-key");

    expect(() =>
      buildApplicationM23WorkerDeps({
        env: { ...env, NODE_ENV: "production" },
        attempts: {} as never,
        connection: {} as never,
        db: {} as never,
        interceptedFetch,
        isolatedStediTestRuntimeBinding: binding,
        syntheticStediResponseStore: { capture: async () => {} } as never,
      }),
    ).toThrow("isolated Stedi Test runtime configuration is refused");
  });
  it("application worker composition resolves only the dedicated isolated test credential", () => {
    const env = {
      ...runtime("worker"),
      SYNTHETIC_BILCH1T_CLAIMMD_TEST_TRANSPORT: "1",
      SYNTHETIC_BILCH1T_CREDENTIAL_REF: "fixture:claimmd-34652",
      SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF: "fixture:02001-local",
      SYNTHETIC_BILCH1T_CLAIMMD_TEST_ACCOUNT_KEY: "synthetic-fixture-key",
    };
    const deps = buildApplicationM23WorkerDeps({
      env,
      attempts: {} as never,
      connection: {} as never,
      db: {} as never,
      interceptedFetch: async () => Response.json({ ok: true }),
    });

    expect(deps.syntheticClaimMdTestTransport?.credentialReference).toBe("fixture:claimmd-34652");
    expect(deps.syntheticClaimMdTestTransport?.transport).toBeInstanceOf(ClaimMdTransport);
  });

  it("ordinary and production application compositions cannot obtain the isolated adapter", () => {
    const base = {
      attempts: {} as never,
      connection: {} as never,
      db: {} as never,
    };
    const enabled = {
      ...runtime("worker"),
      SYNTHETIC_BILCH1T_CLAIMMD_TEST_TRANSPORT: "1",
      SYNTHETIC_BILCH1T_CREDENTIAL_REF: "fixture:claimmd-34652",
      SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF: "fixture:02001-local",
      SYNTHETIC_BILCH1T_CLAIMMD_TEST_ACCOUNT_KEY: "synthetic-fixture-key",
    };
    const ordinary = buildApplicationM23WorkerDeps({ env: runtime("worker"), ...base });

    expect(ordinary.syntheticClaimMdTestTransport).toBeUndefined();
    expect(() =>
      buildApplicationM23WorkerDeps({
        env: { ...enabled, NODE_ENV: "production" },
        ...base,
      }),
    ).toThrow("isolated Claim.MD test transport runtime configuration is refused");
    expect(() =>
      buildApplicationM23WorkerDeps({
        env: {
          ...enabled,
          CLAIMMD_ACCOUNT_KEY: "production-key",
          SYNTHETIC_BILCH1T_CLAIMMD_TEST_ACCOUNT_KEY: undefined,
        },
        ...base,
      }),
    ).toThrow("isolated Claim.MD test transport runtime configuration is refused");
  });

  it("requires distinct fixture credential and route approval references for genuine test transport", () => {
    const fixture = {
      ...runtime("worker"),
      SYNTHETIC_BILCH1T_CLAIMMD_TEST_TRANSPORT: "1",
      SYNTHETIC_BILCH1T_CREDENTIAL_REF: "fixture:claimmd-34652",
      SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF: "fixture:02001-local",
    };
    expect(syntheticClaimMdTestRuntimeAllowed(fixture, "worker")).toBe(true);
    expect(
      syntheticClaimMdTestRuntimeAllowed({ ...fixture, CLAIMMD_ACCOUNT_KEY: "prod" }, "worker"),
    ).toBe(false);
    expect(
      syntheticClaimMdTestRuntimeAllowed({ ...fixture, CLAIMMD_API_KEY: "prod" }, "worker"),
    ).toBe(false);
    expect(
      syntheticClaimMdTestRuntimeAllowed(
        { ...fixture, CLAIMMD_ACCOUNT_USAGE: "production" },
        "worker",
      ),
    ).toBe(false);
    expect(
      syntheticClaimMdTestRuntimeAllowed(
        { ...fixture, SYNTHETIC_BILCH1T_ROUTE_APPROVAL_REF: undefined },
        "worker",
      ),
    ).toBe(false);
    expect(
      syntheticClaimMdTestRuntimeAllowed(
        { ...fixture, DATABASE_URL: "postgres://chartwarden_app:x@postgres:5432/chartwarden" },
        "worker",
      ),
    ).toBe(false);
  });
  it("allows only the explicitly configured private API and worker runtimes", () => {
    expect(syntheticFakeTransportRuntimeAllowed(runtime("api"), "api")).toBe(true);
    expect(syntheticFakeTransportRuntimeAllowed(runtime("worker"), "worker")).toBe(true);
  });

  it.each([
    ["disabled switch", { SYNTHETIC_BILCH1T_FAKE_TRANSPORT: undefined }],
    ["production runtime", { NODE_ENV: "production" }],
    ["wrong process role", { PROCESS_ROLE: "api" }],
    [
      "ordinary database",
      { DATABASE_URL: "postgres://chartwarden_app:x@postgres:5432/chartwarden" },
    ],
    [
      "non-private database host",
      { DATABASE_URL: "postgres://chartwarden_app:x@db.example.test/bilch1t" },
    ],
    ["production account usage", { CLAIMMD_ACCOUNT_USAGE: "production" }],
    ["wrong account reference", { CLAIMMD_ACCOUNT_REFERENCE: "tenant:other" }],
    ["unbound route digest", { SYNTHETIC_BILCH1T_ROUTE_FINGERPRINT: "" }],
    ["other claim scope", { SYNTHETIC_BILCH1T_CLAIM_ID: "" }],
    ["other provider scope", { SYNTHETIC_BILCH1T_PROVIDER_ID: "" }],
  ] as const)("refuses %s", (_label, override) => {
    expect(
      syntheticFakeTransportRuntimeAllowed({ ...runtime("worker"), ...override }, "worker"),
    ).toBe(false);
  });

  it("refuses worker environments that contain real vendor credentials", () => {
    expect(
      syntheticFakeTransportRuntimeAllowed(
        { ...runtime("worker"), CLAIMMD_API_KEY: "present-but-never-printed" },
        "worker",
      ),
    ).toBe(false);
    expect(
      syntheticFakeTransportRuntimeAllowed(
        { ...runtime("worker"), CLAIMMD_ACCOUNT_KEY: "present-but-never-printed" },
        "worker",
      ),
    ).toBe(false);
  });

  it("accepts only the bound test account, payer route, digest and institutional envelope", () => {
    const artifactSha256 = syntheticArtifactDigest(x12);
    const input = {
      accountReference: "claimmd-test-main",
      accountNumber: "34652",
      usage: "test",
      payerRoute: "02001",
      submissionId: "d60f2024-c72e-42fc-bc1d-68247ed745cc",
      artifactSha256,
      x12,
    } as const;
    expect(invokeSyntheticClaimMdFakeUpload(input)).toMatchObject({ accepted: true });
    expect(invokeSyntheticClaimMdFakeUpload(input).responseId).toMatch(/^synthetic:/);
    expect(() => invokeSyntheticClaimMdFakeUpload({ ...input, usage: "production" })).toThrow();
    expect(() => invokeSyntheticClaimMdFakeUpload({ ...input, payerRoute: "99999" })).toThrow();
    expect(() => invokeSyntheticClaimMdFakeUpload({ ...input, accountNumber: "00000" })).toThrow();
    expect(() =>
      invokeSyntheticClaimMdFakeUpload({ ...input, artifactSha256: "b".repeat(64) }),
    ).toThrow();
    expect(() =>
      invokeSyntheticClaimMdFakeUpload({ ...input, x12: `${x12}ISA*duplicate~` }),
    ).toThrow();
  });
});
