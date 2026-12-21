import { describe, expect, it } from "vitest";
import {
  type StagingSyntheticProvenanceCandidate,
  buildStagingSyntheticM40ReadPort,
  buildStagingSyntheticProvenanceRecord,
  stagingSyntheticContentFingerprint,
  stagingSyntheticNoeSnapshot,
  stagingSyntheticValidationBindingIsCurrent,
  verifyStagingSyntheticProvenanceFingerprint,
} from "./staging-synthetic-provenance";
import {
  bindStediTestStagingTarget,
  stediTestStagingRuntimeFromEnv,
} from "./stedi-test-staging-runtime";

const ORG = "10000000-0000-4000-8000-000000000001";
const PROVIDER = "10000000-0000-4000-8000-000000000002";
const CLAIM = "10000000-0000-4000-8000-000000000003";
const PATIENT = "10000000-0000-4000-8000-000000000004";
const ADMISSION = "10000000-0000-4000-8000-000000000005";
const OPERATOR = "10000000-0000-4000-8000-000000000006";
const PHYSICIAN = "10000000-0000-4000-8000-000000000007";
const LICENSE = "10000000-0000-4000-8000-000000000008";
const HEX = "a".repeat(64);
const ROUTE = "c".repeat(64);
const DEPLOYMENT = "stage-fixture-2026";
const FIXTURE = "synthetic-hospice-claim-01";

function runtime() {
  const configured = stediTestStagingRuntimeFromEnv({
    NODE_ENV: "production",
    PROCESS_ROLE: "api",
    CHARTWARDEN_DEPLOYMENT_ENV: "staging",
    STEDI_TEST_STAGING_ENABLED: "true",
    STEDI_TEST_STAGING_DEPLOYMENT_ID: DEPLOYMENT,
    STEDI_TEST_STAGING_ORGANIZATION_ID: ORG,
    STEDI_TEST_STAGING_PROVIDER_ENTITY_ID: PROVIDER,
    STEDI_TEST_STAGING_OPERATOR_USER_ID: OPERATOR,
    STEDI_TEST_STAGING_ELECTION_DATE: "2026-12-10",
    STEDI_TEST_STAGING_SERVICE_FROM: "2026-12-10",
    STEDI_TEST_STAGING_SERVICE_TO: "2026-12-12",
    STEDI_TEST_STAGING_FIXTURE_ID: FIXTURE,
    STEDI_TEST_STAGING_ACCOUNT_REFERENCE: `stedi:credential-sha256:${HEX}`,
    STEDI_TEST_STAGING_CREDENTIAL_REFERENCE: "chartwarden-stedi-api-key",
    STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT: HEX,
    STEDI_TEST_STAGING_CREDENTIAL_FINGERPRINT_KEY_ID: "staging-key-01",
    STEDI_TEST_STAGING_ROUTE_FINGERPRINT: ROUTE,
    DATABASE_URL: `postgres://chartwarden_app@stedi-test-postgres:5432/cw_stedi_test_${DEPLOYMENT}`,
    REDIS_URL: "redis://stedi-test-redis:6379/0",
  });
  return configured
    ? bindStediTestStagingTarget(configured, {
        claimId: CLAIM,
        patientId: PATIENT,
        admissionId: ADMISSION,
        routeFingerprint: ROUTE,
      })
    : null;
}

function candidate(
  now = new Date("2026-12-20T12:00:00.000Z"),
): StagingSyntheticProvenanceCandidate {
  return {
    organizationId: ORG,
    providerEntityId: PROVIDER,
    patientId: PATIENT,
    admissionId: ADMISSION,
    electionEffectiveDate: "2026-12-10",
    serviceFrom: "2026-12-10",
    serviceTo: "2026-12-12",
    claimId: CLAIM,
    claimVersion: 0,
    fixtureId: FIXTURE,
    routeFingerprint: ROUTE,
    physicianLicenseBindings: [
      {
        evidenceId: LICENSE,
        physicianId: PHYSICIAN,
        jurisdiction: "OR",
        validFrom: "2026-01-01",
        validThrough: "2027-12-31",
        verificationStatus: "synthetic_test",
        provenance: "synthetic_test",
        evidenceSourceType: "synthetic_test_fixture",
      },
    ],
    noeScenario: "accepted",
    noeTestClock: now,
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    now,
  };
}

describe("durable staging synthetic provenance", () => {
  it("binds only the server-pinned target, synthetic M40 rows, route, account, and deterministic NOE", () => {
    const record = buildStagingSyntheticProvenanceRecord({
      runtime: runtime(),
      operatorUserId: OPERATOR,
      candidate: candidate(),
    });

    expect(record).toMatchObject({
      organizationId: ORG,
      providerEntityId: PROVIDER,
      patientId: PATIENT,
      admissionId: ADMISSION,
      claimId: CLAIM,
      deploymentId: DEPLOYMENT,
      provenance: "synthetic_test",
      credentialReference: "chartwarden-stedi-api-key",
      accountReference: `stedi:credential-sha256:${HEX}`,
      physicianLicenseBindings: [
        { verificationStatus: "synthetic_test", provenance: "synthetic_test" },
      ],
    });
    expect(record.contentFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyStagingSyntheticProvenanceFingerprint(record as never)).toBe(true);
    expect(
      stagingSyntheticNoeSnapshot(record as never, new Date("2026-12-20T12:01:00.000Z")),
    ).toMatchObject({
      outcome: "usable",
      snapshot: {
        state: "ack_accepted",
        syntheticTestProvenance: { kind: "synthetic_test", intendedTransport: "test" },
      },
    });
  });

  it("refuses a tenant-selected target, wrong operator, unverified license, or overlong evidence window", () => {
    const staging = runtime();
    const base = candidate();
    expect(() =>
      buildStagingSyntheticProvenanceRecord({
        runtime: staging,
        operatorUserId: OPERATOR,
        candidate: { ...base, organizationId: "10000000-0000-4000-8000-000000000099" },
      }),
    ).toThrow(/target_scope_mismatch/);
    expect(() =>
      buildStagingSyntheticProvenanceRecord({
        runtime: staging,
        operatorUserId: "10000000-0000-4000-8000-000000000099",
        candidate: base,
      }),
    ).toThrow(/staging_operator_mismatch/);
    expect(() =>
      buildStagingSyntheticProvenanceRecord({
        runtime: staging,
        operatorUserId: OPERATOR,
        candidate: {
          ...base,
          physicianLicenseBindings: [
            { ...base.physicianLicenseBindings[0]!, verificationStatus: "verified" as never },
          ],
        },
      }),
    ).toThrow(/license_evidence_mismatch/);
    expect(() =>
      buildStagingSyntheticProvenanceRecord({
        runtime: staging,
        operatorUserId: OPERATOR,
        candidate: { ...base, expiresAt: new Date(base.now.getTime() + 48 * 60 * 60 * 1000) },
      }),
    ).toThrow(/target_scope_mismatch/);
  });

  it("detects changed provenance and expires without changing the simulated payer distinction", () => {
    const row = buildStagingSyntheticProvenanceRecord({
      runtime: runtime(),
      operatorUserId: OPERATOR,
      candidate: candidate(),
    });
    expect(
      verifyStagingSyntheticProvenanceFingerprint({
        ...row,
        routeFingerprint: "b".repeat(64),
      } as never),
    ).toBe(false);
    expect(
      stagingSyntheticNoeSnapshot(row as never, new Date("2026-12-20T13:00:01.000Z")),
    ).toMatchObject({ outcome: "refused", refusalReason: "evidence_expired" });
  });

  it("keeps the license binding fingerprint stable when PostgreSQL jsonb reorders object keys", () => {
    const row = buildStagingSyntheticProvenanceRecord({
      runtime: runtime(),
      operatorUserId: OPERATOR,
      candidate: candidate(),
    });
    const binding = row.physicianLicenseBindings[0]!;
    const fingerprintInput = row as Parameters<typeof stagingSyntheticContentFingerprint>[0];
    const reorderedBinding = Object.fromEntries(
      Object.entries(binding).reverse(),
    ) as typeof binding;

    expect(
      stagingSyntheticContentFingerprint({
        ...fingerprintInput,
        physicianLicenseBindings: [reorderedBinding],
      }),
    ).toBe(row.contentFingerprint);
    expect(
      verifyStagingSyntheticProvenanceFingerprint({
        ...row,
        physicianLicenseBindings: [reorderedBinding],
      } as never),
    ).toBe(true);
  });

  it("accepts the source-to-READY version transition only through the persisted validation binding", () => {
    const row = buildStagingSyntheticProvenanceRecord({
      runtime: runtime(),
      operatorUserId: OPERATOR,
      candidate: candidate(),
    });
    const binding = {
      provenanceId: row.id ?? "provenance-id",
      sourceClaimVersion: 0,
      readyClaimVersion: 1,
      contentFingerprint: row.contentFingerprint,
      runInputHash: "d".repeat(64),
    };
    const provenance = {
      id: binding.provenanceId,
      claimVersion: 0,
      contentFingerprint: row.contentFingerprint,
    };

    expect(
      stagingSyntheticValidationBindingIsCurrent({
        provenance,
        binding,
        claimVersion: 1,
        runInputHash: binding.runInputHash,
      }),
    ).toBe(true);
    expect(
      stagingSyntheticValidationBindingIsCurrent({
        provenance,
        binding: { ...binding, readyClaimVersion: 0 },
        claimVersion: 1,
        runInputHash: binding.runInputHash,
      }),
    ).toBe(false);
  });

  it("rechecks M40 date-bounded synthetic evidence by exact physician and evidence identity", async () => {
    const requests: Array<{
      organizationId: string;
      physicianId: string;
      jurisdiction: string;
      serviceFrom: string;
      serviceTo: string;
    }> = [];
    const port = buildStagingSyntheticM40ReadPort({
      async assessPhysicianLicense(request) {
        requests.push(request);
        return {
          valid: true,
          provenance: "synthetic_test",
          evidenceId: LICENSE,
        };
      },
    });
    const bindings = candidate().physicianLicenseBindings;
    const input = {
      organizationId: ORG,
      providerEntityId: PROVIDER,
      serviceFrom: "2026-12-10",
      serviceTo: "2026-12-12",
      bindings,
    };

    expect(await port.verifyCurrentSyntheticLicenseBindings(input)).toBe(true);
    expect(requests).toEqual([
      {
        organizationId: ORG,
        physicianId: PHYSICIAN,
        jurisdiction: "OR",
        serviceFrom: "2026-12-10",
        serviceTo: "2026-12-12",
      },
    ]);

    const mismatchedPort = buildStagingSyntheticM40ReadPort({
      async assessPhysicianLicense() {
        return { valid: true, provenance: "synthetic_test", evidenceId: "different-evidence" };
      },
    });
    expect(await mismatchedPort.verifyCurrentSyntheticLicenseBindings(input)).toBe(false);
  });
});
