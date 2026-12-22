import { describe, expect, it } from "vitest";
import {
  type M40PhysicianReader,
  buildM23ClinicalParticipantsAdapter,
} from "../services/claim-assembly-seam-adapters";

describe("buildM23ClinicalParticipantsAdapter — physician license evidence", () => {
  const homeCareRange = {
    forRange: async () => ({
      admission: { hospicePhysicianId: "doc-h" },
      electionPeriods: [{ attendingPhysicianId: "doc-a" }],
      levelOfCarePeriods: [
        { levelOfCare: "routine_home_care", from: "2026-01-01", to: "2026-01-31" },
      ],
    }),
  };
  const m40: M40PhysicianReader = {
    resolvePhysician: async (_org, id) =>
      id === "doc-a"
        ? {
            id: "canonical-doc-a",
            canonical: { identifierValue: "1234567893", firstName: "Ada", lastName: "Lovelace" },
            status: "active",
          }
        : { id: "canonical-doc-h", canonical: { identifierValue: "1982736455" }, status: "active" },
    assessPhysicianLicense: async () => ({ valid: false, provenance: "genuine" }),
  };
  const range = { from: "2026-01-01", to: "2026-01-31" };
  const jurisdiction = {
    forServicePeriod: async (_org: string, _patient: string, period: typeof range) => [
      { jurisdiction: "OR", serviceFrom: period.from, serviceTo: period.to },
    ],
  };

  it("carries canonical names and keeps license validation fail-closed without a claim period", async () => {
    const adapter = buildM23ClinicalParticipantsAdapter(homeCareRange as never, () => m40);
    const result = await adapter.resolveClinicalParticipants("org", "pat", "2026-01-01");
    expect(result.attending).toMatchObject({
      npi: "1234567893",
      firstName: "Ada",
      lastName: "Lovelace",
      licenseUnexpiredOnServiceDates: false,
    });
    expect(result.hospicePhysician?.npi).toBe("1982736455");
    expect(result.hospicePhysician).not.toHaveProperty("firstName");
  });

  it("assesses each physician against every state span covering the full service period", async () => {
    const assessments: Array<Record<string, string>> = [];
    const testM40: M40PhysicianReader = {
      ...m40,
      assessPhysicianLicense: async (request) => {
        assessments.push(request);
        return { valid: true, provenance: "genuine" };
      },
    };
    const twoStates = {
      forServicePeriod: async () => [
        { jurisdiction: "OR", serviceFrom: "2026-01-01", serviceTo: "2026-01-15" },
        { jurisdiction: "WA", serviceFrom: "2026-01-16", serviceTo: "2026-01-31" },
      ],
    };
    const adapter = buildM23ClinicalParticipantsAdapter(
      homeCareRange as never,
      () => testM40,
      undefined,
      twoStates,
    );
    const result = await adapter.resolveClinicalParticipants("org", "pat", "2026-01-01", range);
    expect(result.hospicePhysician?.licenseUnexpiredOnServiceDates).toBe(true);
    expect(result.attending?.licenseUnexpiredOnServiceDates).toBe(true);
    expect(assessments).toEqual([
      {
        organizationId: "org",
        physicianId: "canonical-doc-h",
        jurisdiction: "OR",
        serviceFrom: "2026-01-01",
        serviceTo: "2026-01-15",
      },
      {
        organizationId: "org",
        physicianId: "canonical-doc-h",
        jurisdiction: "WA",
        serviceFrom: "2026-01-16",
        serviceTo: "2026-01-31",
      },
      {
        organizationId: "org",
        physicianId: "canonical-doc-a",
        jurisdiction: "OR",
        serviceFrom: "2026-01-01",
        serviceTo: "2026-01-15",
      },
      {
        organizationId: "org",
        physicianId: "canonical-doc-a",
        jurisdiction: "WA",
        serviceFrom: "2026-01-16",
        serviceTo: "2026-01-31",
      },
    ]);
  });

  it("fails closed when address jurisdiction coverage has gaps or overlaps", async () => {
    const calls: unknown[] = [];
    const testM40: M40PhysicianReader = {
      ...m40,
      assessPhysicianLicense: async (request) => {
        calls.push(request);
        return { valid: true, provenance: "genuine" };
      },
    };
    const incomplete = {
      forServicePeriod: async () => [
        { jurisdiction: "OR", serviceFrom: "2026-01-02", serviceTo: "2026-01-31" },
      ],
    };
    const adapter = buildM23ClinicalParticipantsAdapter(
      homeCareRange as never,
      () => testM40,
      undefined,
      incomplete,
    );
    const result = await adapter.resolveClinicalParticipants("org", "pat", "2026-01-01", range);
    expect(result.hospicePhysician?.licenseUnexpiredOnServiceDates).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("requires complete home-care periods before using patient residence jurisdiction", async () => {
    const calls: unknown[] = [];
    const testM40: M40PhysicianReader = {
      ...m40,
      assessPhysicianLicense: async (request) => {
        calls.push(request);
        return { valid: true, provenance: "genuine" };
      },
    };
    const partialHomeCareRange = {
      forRange: async () => ({
        admission: { hospicePhysicianId: "doc-h" },
        electionPeriods: [{ attendingPhysicianId: "doc-a" }],
        levelOfCarePeriods: [
          { levelOfCare: "routine_home_care", from: "2026-01-02", to: "2026-01-31" },
        ],
      }),
    };
    const adapter = buildM23ClinicalParticipantsAdapter(
      partialHomeCareRange as never,
      () => testM40,
      undefined,
      jurisdiction,
    );
    const result = await adapter.resolveClinicalParticipants("org", "pat", "2026-01-01", range);
    expect(result.hospicePhysician?.licenseUnexpiredOnServiceDates).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("does not infer service jurisdiction from a patient address for inpatient hospice care", async () => {
    const calls: unknown[] = [];
    const testM40: M40PhysicianReader = {
      ...m40,
      assessPhysicianLicense: async (request) => {
        calls.push(request);
        return { valid: true, provenance: "genuine" };
      },
    };
    const inpatientRange = {
      forRange: async () => ({
        admission: { hospicePhysicianId: "doc-h" },
        electionPeriods: [],
        levelOfCarePeriods: [
          { levelOfCare: "general_inpatient_care", from: "2026-01-01", to: "2026-01-31" },
        ],
      }),
    };
    const adapter = buildM23ClinicalParticipantsAdapter(
      inpatientRange as never,
      () => testM40,
      undefined,
      jurisdiction,
    );
    const result = await adapter.resolveClinicalParticipants("org", "pat", "2026-01-01", range);
    expect(result.hospicePhysician?.licenseUnexpiredOnServiceDates).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("accepts synthetic provenance only in an explicitly isolated in-process test composition", async () => {
    const syntheticM40: M40PhysicianReader = {
      ...m40,
      assessPhysicianLicense: async () => ({ valid: true, provenance: "synthetic_test" }),
    };
    const ordinary = buildM23ClinicalParticipantsAdapter(
      homeCareRange as never,
      () => syntheticM40,
      undefined,
      jurisdiction,
    );
    const isolated = buildM23ClinicalParticipantsAdapter(
      homeCareRange as never,
      () => syntheticM40,
      undefined,
      jurisdiction,
      "isolated_test",
    );
    await expect(
      ordinary.resolveClinicalParticipants("org", "pat", "2026-01-01", range),
    ).resolves.toMatchObject({ hospicePhysician: { licenseUnexpiredOnServiceDates: false } });
    await expect(
      isolated.resolveClinicalParticipants("org", "pat", "2026-01-01", range),
    ).resolves.toMatchObject({ hospicePhysician: { licenseUnexpiredOnServiceDates: true } });
  });

  it("selects isolated synthetic M40 evidence only for an organization approved by the server composition", async () => {
    const syntheticM40: M40PhysicianReader = {
      ...m40,
      assessPhysicianLicense: async () => ({ valid: true, provenance: "synthetic_test" }),
    };
    const checked: string[] = [];
    const adapter = buildM23ClinicalParticipantsAdapter(
      homeCareRange as never,
      () => syntheticM40,
      undefined,
      jurisdiction,
      async (organizationId) => {
        checked.push(organizationId);
        return organizationId === "org-uat" ? "isolated_test" : "production";
      },
    );
    await expect(
      adapter.resolveClinicalParticipants("org-uat", "pat", "2026-01-01", range),
    ).resolves.toMatchObject({ hospicePhysician: { licenseUnexpiredOnServiceDates: true } });
    await expect(
      adapter.resolveClinicalParticipants("org-production", "pat", "2026-01-01", range),
    ).resolves.toMatchObject({ hospicePhysician: { licenseUnexpiredOnServiceDates: false } });
    expect(checked).toEqual(["org-uat", "org-production"]);
  });
});
