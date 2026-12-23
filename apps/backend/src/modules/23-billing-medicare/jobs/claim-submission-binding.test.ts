import { schema } from "@chartwarden/db";
import { describe, expect, it } from "vitest";
import { claimSubmissionBindingMatches, persistedRetryAttempt } from "./m23-jobs";

const ORG = "10000000-0000-4000-8000-000000000001";
const CONFIG = "20000000-0000-4000-8000-000000000002";
const FINGERPRINT = "a".repeat(64);
const ROUTE = "b".repeat(64);

function txFor(rows: readonly Record<string, unknown>[]) {
  const query = {
    from: () => query,
    where: () => query,
    limit: async () => rows,
  };
  return { select: () => query };
}

function offlineTxFor(configRow: Record<string, unknown>, claimRow: Record<string, unknown>) {
  let selectedTable: unknown;
  const query = {
    from: (table: unknown) => {
      selectedTable = table;
      return query;
    },
    where: () => query,
    limit: async () => (selectedTable === schema.claim ? [claimRow] : [configRow]),
  };
  return { select: () => query };
}

const submission: Parameters<typeof claimSubmissionBindingMatches>[1] = {
  organizationId: ORG,
  clearinghouseVendor: "stedi",
  clearinghouseAccountReference: "tenant-account-1",
  clearinghouseMode: "test",
  clearinghouseConfigId: CONFIG,
  clearinghouseConfigVersion: 4,
  clearinghouseCredentialFingerprint: FINGERPRINT,
  expectedRouteFingerprint: ROUTE,
} as never;
const transport = { binding: { vendor: "stedi" } } as never;
const config = {
  id: CONFIG,
  organizationId: ORG,
  vendor: "stedi",
  mode: "test",
  status: "active",
  version: 4,
  credentialFingerprint: FINGERPRINT,
  baaRevokedAt: null,
};

describe("claim submission routing binding", () => {
  it("accepts only the same active tenant configuration revision and credential fingerprint", async () => {
    await expect(
      claimSubmissionBindingMatches(txFor([config]) as never, submission, transport),
    ).resolves.toBe(true);
    await expect(
      claimSubmissionBindingMatches(
        txFor([{ ...config, version: 5 }]) as never,
        submission,
        transport,
      ),
    ).resolves.toBe(false);
    await expect(
      claimSubmissionBindingMatches(
        txFor([{ ...config, credentialFingerprint: "c".repeat(64) }]) as never,
        submission,
        transport,
      ),
    ).resolves.toBe(false);
    await expect(
      claimSubmissionBindingMatches(
        txFor([{ ...config, status: "inactive" }]) as never,
        submission,
        transport,
      ),
    ).resolves.toBe(false);
    await expect(
      claimSubmissionBindingMatches(
        txFor([{ ...config, baaRevokedAt: new Date() }]) as never,
        submission,
        transport,
      ),
    ).resolves.toBe(false);
    await expect(
      claimSubmissionBindingMatches(txFor([config]) as never, submission, {
        binding: { vendor: "claimmd" },
      } as never),
    ).resolves.toBe(false);
  });

  it("refuses a send once the recorded BAA has ended, and not before (an expiry never moves the status off active)", async () => {
    const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
    const dayOffset = (days: number): string =>
      eastern.format(new Date(Date.now() + days * 86_400_000));
    const bind = (baaExpiresOn: string | null) =>
      claimSubmissionBindingMatches(
        txFor([{ ...config, baaExpiresOn }]) as never,
        submission,
        transport,
      );
    await expect(bind(null)).resolves.toBe(true); // no end date stated: never ended
    await expect(bind(dayOffset(0))).resolves.toBe(true); // the last day is still in force
    await expect(bind(dayOffset(-2))).resolves.toBe(false); // ended
  });

  it("accepts a platform fallback only while no tenant configuration row exists", async () => {
    const fallback = {
      ...submission,
      clearinghouseConfigId: null,
      clearinghouseConfigVersion: null,
      clearinghouseCredentialFingerprint: null,
    } as Parameters<typeof claimSubmissionBindingMatches>[1];
    await expect(
      claimSubmissionBindingMatches(txFor([]) as never, fallback, transport),
    ).resolves.toBe(true);
    await expect(
      claimSubmissionBindingMatches(txFor([config]) as never, fallback, transport),
    ).resolves.toBe(false);
  });

  it("accepts a draft tenant row only through the exact server-owned offline authorization and route", async () => {
    const offlineSubmission = {
      ...submission,
      organizationId: ORG,
      clearinghouseVendor: "claimmd",
      clearinghouseAccountReference: "tenant-account-1",
      clearinghouseMode: "test",
      expectedRouteFingerprint: ROUTE,
      claimId: "30000000-0000-4000-8000-000000000003",
      providerEntityId: "40000000-0000-4000-8000-000000000004",
    };
    const offlineConfig = { ...config, vendor: "claimmd", status: "draft" };
    const claimRow = {
      id: offlineSubmission.claimId,
      providerEntityId: offlineSubmission.providerEntityId,
      serviceFrom: "2026-10-01",
    };
    const offlineTransport = {
      binding: { vendor: "claimmd" },
      offlineExecution: { authorizeConfiguration: async () => true },
      contexts: {
        contextFor: async () => ({ usage: "test", claimMdRouteFingerprint: ROUTE }),
      },
    };

    await expect(
      claimSubmissionBindingMatches(
        offlineTxFor(offlineConfig, claimRow) as never,
        offlineSubmission,
        offlineTransport as never,
      ),
    ).resolves.toBe(true);
    await expect(
      claimSubmissionBindingMatches(
        offlineTxFor(offlineConfig, claimRow) as never,
        offlineSubmission,
        {
          ...offlineTransport,
          contexts: {
            contextFor: async () => ({ usage: "test", claimMdRouteFingerprint: "c".repeat(64) }),
          },
        } as never,
      ),
    ).resolves.toBe(false);
    await expect(
      claimSubmissionBindingMatches(
        offlineTxFor(offlineConfig, claimRow) as never,
        offlineSubmission,
        {
          ...offlineTransport,
          offlineExecution: { authorizeConfiguration: async () => false },
        } as never,
      ),
    ).resolves.toBe(false);
  });
});

describe("claim retry identity", () => {
  it("uses the persisted winner when an idempotent append loses a concurrent race", () => {
    expect(
      persistedRetryAttempt({
        id: "30000000-0000-4000-8000-000000000003",
        claimControlNumber: "PERSISTED-CCN",
        externalPatientControlNumber: "PERSISTED-PCN",
        attemptIndex: 2,
        dispatchState: "pending",
        outcome: "queued",
      }),
    ).toEqual({
      claimControlNumber: "PERSISTED-CCN",
      externalPatientControlNumber: "PERSISTED-PCN",
      attemptIndex: 2,
      submissionId: "30000000-0000-4000-8000-000000000003",
    });
  });

  it("refuses a persisted retry without an external patient control number", () => {
    expect(() =>
      persistedRetryAttempt({
        id: "30000000-0000-4000-8000-000000000003",
        claimControlNumber: "PERSISTED-CCN",
        externalPatientControlNumber: null,
        attemptIndex: 2,
        dispatchState: "pending",
        outcome: "queued",
      }),
    ).toThrow("persisted retry has no external patient control number");
  });
});
