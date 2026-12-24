import type { DbClient } from "@chartwarden/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { offlineClearinghouseExecutionFromEnv } from "./offline-clearinghouse-execution";

const suffix = "a17c4e2b";
const accountKey = `biluat1f:${suffix}:${"a".repeat(64)}`;
const cipher = {
  fingerprint: () => "synthetic-fingerprint",
  fingerprintKeyId: "uat-fingerprint-key",
} as never;
const env = {
  NODE_ENV: "development",
  PROCESS_ROLE: "api",
  CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD: "1",
  CHARTWARDEN_BIL_UAT_PROJECT: `chartwarden-bil-uat1d-${suffix}`,
  CHARTWARDEN_BIL_UAT_DATABASE_NAME: `chartwarden_biluat1c_${suffix}`,
  CHARTWARDEN_BIL_UAT_FIXTURE: "1",
  CHARTWARDEN_BIL_UAT_REFERENCE_DATE: "2026-10-01",
  CHARTWARDEN_BIL_UAT_OPERATION_DATE: "2026-10-01",
  CHARTWARDEN_BIL_UAT_ORG_ID: "11111111-1111-4111-8111-111111111111",
  CHARTWARDEN_BIL_UAT_SYNTHETIC_CLAIMMD_ACCOUNT_KEY: accountKey,
  DATABASE_URL: `postgres://chartwarden_app:private@postgres:5432/chartwarden_biluat1c_${suffix}`,
} as const;

describe("offline Claim.MD execution capability", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not compose for an ordinary process or a malformed lookalike opt-in", () => {
    expect(
      offlineClearinghouseExecutionFromEnv({ db: {} as DbClient, env: {}, cipher }),
    ).toBeNull();
    expect(() =>
      offlineClearinghouseExecutionFromEnv({
        db: {} as DbClient,
        env: { ...env, CHARTWARDEN_BIL_UAT_OFFLINE_CLAIMMD: "true" },
        cipher,
      }),
    ).toThrow(/verified task-owned Billing UAT runtime/);
  });

  it("refuses production, protected database, and mismatched runtime identities", () => {
    for (const changes of [
      { NODE_ENV: "production" },
      { CHARTWARDEN_BIL_UAT_DATABASE_NAME: "bilch1t" },
      { CHARTWARDEN_BIL_UAT_DATABASE_NAME: "chartwarden_biluat1c_deadbeef" },
      { DATABASE_URL: `postgres://chartwarden_app:private@postgres:5432/bilch1t` },
      { CLAIMMD_ACCOUNT_KEY: "genuine-secret-must-not-be-present" },
      { STEDI_API_KEY: "genuine-secret-must-not-be-present" },
      { CHARTWARDEN_BIL_UAT_OPERATION_DATE: "2026-09-30" },
      { CHARTWARDEN_BIL_UAT_OPERATION_DATE: "2026-10-32" },
      { CHARTWARDEN_BIL_UAT_FIXTURE: "0" },
    ]) {
      expect(() =>
        offlineClearinghouseExecutionFromEnv({
          db: {} as DbClient,
          env: { ...env, ...changes },
          cipher,
        }),
      ).toThrow(/verified task-owned Billing UAT runtime/);
    }
  });

  it("keeps the response clock separate from the post-window validation clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-08T12:00:00.000Z"));
    const capability = offlineClearinghouseExecutionFromEnv({
      db: {} as DbClient,
      env: { ...env, CHARTWARDEN_BIL_UAT_OPERATION_DATE: "2026-10-06" },
      cipher,
    });
    if (!capability) throw new Error("capability was not composed");
    expect(capability.now().toISOString()).toBe("2026-10-06T12:00:00.000Z");
    expect(capability.validationNow().toISOString()).toBe("2026-10-07T12:00:00.000Z");
    const completedServiceDate = offlineClearinghouseExecutionFromEnv({
      db: {} as DbClient,
      env: { ...env, CHARTWARDEN_BIL_UAT_OPERATION_DATE: "2026-10-08" },
      cipher,
    });
    if (!completedServiceDate) throw new Error("capability was not composed");
    expect(completedServiceDate.now().toISOString()).toBe("2026-10-08T12:00:00.000Z");
    expect(completedServiceDate.validationNow().toISOString()).toBe("2026-10-07T12:00:00.000Z");
    expect(() =>
      offlineClearinghouseExecutionFromEnv({
        db: {} as DbClient,
        env: { ...env, CHARTWARDEN_BIL_UAT_OPERATION_DATE: undefined },
        cipher,
      }),
    ).toThrow(/verified task-owned Billing UAT runtime/);
  });

  it("rewrites only the fixed Claim.MD paths to the internal HTTP interceptor", async () => {
    const fetchMock = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) =>
        new Response("synthetic", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const capability = offlineClearinghouseExecutionFromEnv({
      db: {} as DbClient,
      env,
      cipher,
    });
    if (!capability) throw new Error("capability was not composed");

    const response = await capability.fetch("https://svc.claim.md/services/eligdata/", {
      method: "POST",
      headers: { "x-test-correlation": "offline-qualification" },
      body: "AccountKey=synthetic",
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://claimmd-interceptor:4017/services/eligdata/");
    expect(init).toMatchObject({ method: "POST", redirect: "error", keepalive: false });
    expect(fetchMock).not.toHaveBeenCalledWith(
      "https://svc.claim.md/services/eligdata/",
      expect.anything(),
    );
  });

  it("rejects external, redirect-capable, non-POST, and unapproved paths before network access", async () => {
    const fetchMock = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) =>
        new Response("synthetic", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const capability = offlineClearinghouseExecutionFromEnv({
      db: {} as DbClient,
      env,
      cipher,
    });
    if (!capability) throw new Error("capability was not composed");
    const requests = [
      ["https://example.invalid/services/eligdata/", { method: "POST" }],
      ["https://svc.claim.md/services/eligdata/", { method: "GET" }],
      ["https://svc.claim.md/services/eligdata/", { method: "POST", redirect: "manual" }],
      ["https://svc.claim.md/services/arbitrary/", { method: "POST" }],
      [
        "https://svc.claim.md/services/eligdata/?forward=https://example.invalid",
        { method: "POST" },
      ],
    ] as const;
    for (const [url, init] of requests)
      await expect(capability.fetch(url, init as RequestInit)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
