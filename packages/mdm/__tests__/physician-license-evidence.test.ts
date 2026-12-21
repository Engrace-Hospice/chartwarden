import { describe, expect, it } from "vitest";
import {
  type PhysicianLicenseEvidence,
  assessPhysicianLicenseEvidence,
} from "../src/physician-license/evidence";
import { createMdmEntityProvider } from "../src/provider/provider";
import { createInMemoryMdmStore } from "../src/provider/store";
import { createInMemoryMdmBackend } from "../src/routes/service";

// Non-persisted predicate input modelling a row already verified by a human. This is not a
// synthetic license record or evidence assertion; persisted synthetic fixtures below always carry
// synthetic_test provenance and can pass only under isolated_test context.
const base: PhysicianLicenseEvidence = {
  id: "evidence-1",
  organizationId: "org-a",
  physicianId: "physician-a",
  jurisdiction: "OR",
  licenseIdentifier: null,
  validFrom: "2025-01-01",
  validThrough: "2027-12-31",
  verificationStatus: "verified",
  evidenceSourceType: "manual_state_board_review",
  sourceReference: "opaque-evidence-reference-1",
  verifiedAt: "2026-12-18T12:00:00.000Z",
  verifiedBy: "reviewer-a",
  provenance: "genuine",
  supersedesEvidenceId: null,
  supersededAt: null,
  supersededBy: null,
  revokedAt: null,
  revokedBy: null,
  recordedAt: "2026-12-18T12:00:00.000Z",
  recordedBy: "reviewer-a",
};

const request = {
  organizationId: "org-a",
  physicianId: "physician-a",
  jurisdiction: "OR",
  serviceFrom: "2026-12-10",
  serviceTo: "2026-12-12",
};

describe("M40 date-bounded physician license evidence", () => {
  const canonical = {
    kind: "physician" as const,
    redirect: { id: "physician-a", status: "active" as const, mergedIntoId: null },
    fields: {
      id: "physician-a",
      identifierType: "npi" as const,
      identifierValue: "1234567893",
      displayName: "Dr. Casey Testclinician",
      firstName: "Casey",
      lastName: "Testclinician",
      credentials: "MD",
      isNp: false,
      specialtyTaxonomy: null,
      licenseStates: ["OR"],
    },
  };

  it("accepts genuine verified evidence covering the complete service period", () => {
    expect(assessPhysicianLicenseEvidence([base], request, "production").valid).toBe(true);
  });

  it("fails closed when the license starts after service begins or expires before service ends", () => {
    expect(
      assessPhysicianLicenseEvidence([{ ...base, validFrom: "2026-12-11" }], request, "production")
        .valid,
    ).toBe(false);
    expect(
      assessPhysicianLicenseEvidence(
        [{ ...base, validThrough: "2026-12-11" }],
        request,
        "production",
      ).valid,
    ).toBe(false);
  });

  it.each(["unverified", "revoked", "rejected", "superseded"] as const)(
    "refuses %s evidence",
    (verificationStatus) => {
      expect(
        assessPhysicianLicenseEvidence([{ ...base, verificationStatus }], request, "production")
          .valid,
      ).toBe(false);
    },
  );

  it("requires a verified actor and recorded source for genuine evidence", () => {
    expect(
      assessPhysicianLicenseEvidence(
        [{ ...base, verifiedAt: null, verifiedBy: null }],
        request,
        "production",
      ).valid,
    ).toBe(false);
    expect(
      assessPhysicianLicenseEvidence([{ ...base, sourceReference: null }], request, "production")
        .valid,
    ).toBe(false);
  });

  it("requires exact tenant, physician, and jurisdiction binding", () => {
    expect(
      assessPhysicianLicenseEvidence([base], { ...request, organizationId: "org-b" }, "production")
        .valid,
    ).toBe(false);
    expect(
      assessPhysicianLicenseEvidence(
        [base],
        { ...request, physicianId: "physician-b" },
        "production",
      ).valid,
    ).toBe(false);
    expect(
      assessPhysicianLicenseEvidence([base], { ...request, jurisdiction: "WA" }, "production")
        .valid,
    ).toBe(false);
  });

  it("does not turn expiry-only M40 records into verification evidence", () => {
    expect(assessPhysicianLicenseEvidence([], request, "production").valid).toBe(false);
  });

  it("keeps NPPES state lists separate from license verification", () => {
    const { store } = createInMemoryMdmStore({
      canonicals: [
        {
          kind: "physician",
          redirect: { id: "physician-a", status: "active", mergedIntoId: null },
          fields: {
            id: "physician-a",
            identifierType: "npi",
            identifierValue: "1234567893",
            displayName: "Synthetic Physician",
            firstName: "Casey",
            lastName: "Testclinician",
            credentials: "MD",
            isNp: false,
            specialtyTaxonomy: null,
            licenseStates: ["OR"],
          },
        },
      ],
    });
    return expect(
      createMdmEntityProvider(store).assessPhysicianLicense(request),
    ).resolves.toMatchObject({
      valid: false,
      status: "missing",
    });
  });

  it("does not allow synthetic evidence in ordinary validation", () => {
    const synthetic: PhysicianLicenseEvidence = {
      ...base,
      verificationStatus: "synthetic_test",
      evidenceSourceType: "synthetic_test_fixture",
      sourceReference: "test-fixture:license-1",
      verifiedAt: null,
      verifiedBy: null,
      provenance: "synthetic_test",
    };
    expect(assessPhysicianLicenseEvidence([synthetic], request, "production").valid).toBe(false);
  });

  it("requires an explicit provider composition to assess synthetic fixture evidence", async () => {
    const synthetic: PhysicianLicenseEvidence = {
      ...base,
      verificationStatus: "synthetic_test",
      evidenceSourceType: "synthetic_test_fixture",
      sourceReference: "test-fixture:license-1",
      verifiedAt: null,
      verifiedBy: null,
      provenance: "synthetic_test",
    };
    const { store } = createInMemoryMdmStore({
      canonicals: [canonical],
      physicianLicenseEvidence: [synthetic],
    });
    const request = {
      organizationId: "org-a",
      physicianId: "physician-a",
      jurisdiction: "OR",
      serviceFrom: "2026-12-10",
      serviceTo: "2026-12-12",
    };
    await expect(
      createMdmEntityProvider(store).assessPhysicianLicense(request),
    ).resolves.toMatchObject({
      valid: false,
    });
    await expect(
      createMdmEntityProvider(store, {
        physicianLicenseAssessmentContext: "isolated_test",
      }).assessPhysicianLicense(request),
    ).resolves.toMatchObject({
      valid: true,
      provenance: "synthetic_test",
      evidenceId: "evidence-1",
    });
  });

  it("allows synthetic evidence only under the explicit isolated-test evaluator", () => {
    const synthetic: PhysicianLicenseEvidence = {
      ...base,
      verificationStatus: "synthetic_test",
      evidenceSourceType: "synthetic_test_fixture",
      sourceReference: "test-fixture:license-1",
      verifiedAt: null,
      verifiedBy: null,
      provenance: "synthetic_test",
    };
    expect(assessPhysicianLicenseEvidence([synthetic], request, "isolated_test").valid).toBe(true);
  });

  it("rejects an invalid interval before the genuine verification service records evidence", async () => {
    const { store, service } = createInMemoryMdmBackend({ canonicals: [canonical] });
    await expect(
      service.recordPhysicianLicenseVerification(
        "org-a",
        {
          canonicalPhysicianId: "physician-a",
          jurisdiction: "OR",
          validFrom: "2027-01-01",
          validThrough: "2026-12-31",
          evidenceSourceType: "manual_state_board_review",
          sourceReference: "opaque-review-ref-2",
        },
        "reviewer-a",
      ),
    ).rejects.toThrow(/input is invalid/);
    await expect(
      createMdmEntityProvider(store).assessPhysicianLicense(request),
    ).resolves.toMatchObject({
      valid: false,
      status: "missing",
    });
  });

  it("does not promote synthetic fixture evidence through the genuine verification service", async () => {
    const synthetic: PhysicianLicenseEvidence = {
      ...base,
      verificationStatus: "synthetic_test",
      evidenceSourceType: "synthetic_test_fixture",
      sourceReference: "test-fixture:license-1",
      verifiedAt: null,
      verifiedBy: null,
      provenance: "synthetic_test",
    };
    const { service } = createInMemoryMdmBackend({
      canonicals: [canonical],
      physicianLicenseEvidence: [synthetic],
    });
    await expect(
      service.recordPhysicianLicenseVerification(
        "org-a",
        {
          canonicalPhysicianId: "physician-a",
          jurisdiction: "OR",
          validFrom: "2025-01-01",
          validThrough: "2027-12-31",
          evidenceSourceType: "documented_license_copy",
          sourceReference: "board-record:review-3",
        },
        "reviewer-a",
      ),
    ).rejects.toThrow(/synthetic evidence cannot be promoted/);
  });
});
