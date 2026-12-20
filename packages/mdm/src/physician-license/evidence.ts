/** Source provenance stays distinct from the verification result. */
export type PhysicianLicenseProvenance = "genuine" | "synthetic_test";

export type PhysicianLicenseVerificationStatus =
  | "unverified"
  | "verified"
  | "rejected"
  | "revoked"
  | "superseded"
  | "synthetic_test";

export type PhysicianLicenseEvidenceSource =
  | "manual_state_board_review"
  | "documented_license_copy"
  | "synthetic_test_fixture";

/** The tenant-scoped evidence history row. License identifiers never leave this M40 record type. */
export interface PhysicianLicenseEvidence {
  readonly id: string;
  readonly organizationId: string;
  readonly physicianId: string;
  readonly jurisdiction: string;
  readonly licenseIdentifier: string | null;
  readonly validFrom: string;
  readonly validThrough: string;
  readonly verificationStatus: PhysicianLicenseVerificationStatus;
  readonly evidenceSourceType: PhysicianLicenseEvidenceSource;
  readonly sourceReference: string | null;
  readonly verifiedAt: string | null;
  readonly verifiedBy: string | null;
  readonly provenance: PhysicianLicenseProvenance;
  readonly supersedesEvidenceId: string | null;
  readonly supersededAt: string | null;
  readonly supersededBy: string | null;
  readonly revokedAt: string | null;
  readonly revokedBy: string | null;
  readonly recordedAt: string;
  readonly recordedBy: string;
}

export interface PhysicianLicenseAssessmentRequest {
  readonly organizationId: string;
  readonly physicianId: string;
  readonly jurisdiction: string;
  readonly serviceFrom: string;
  readonly serviceTo: string;
}

export interface PhysicianLicenseAssessment {
  readonly valid: boolean;
  readonly status: PhysicianLicenseVerificationStatus | "missing" | "ambiguous";
  readonly provenance: PhysicianLicenseProvenance | null;
  readonly jurisdiction: string;
  readonly validFrom: string | null;
  readonly validThrough: string | null;
  /** Opaque M40 evidence identity for a unique current row; never contains license source material. */
  readonly evidenceId?: string;
}

export type PhysicianLicenseAssessmentContext = "production" | "isolated_test";

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function assessment(
  valid: boolean,
  status: PhysicianLicenseAssessment["status"],
  provenance: PhysicianLicenseProvenance | null,
  jurisdiction: string,
  validFrom: string | null = null,
  validThrough: string | null = null,
  evidenceId?: string,
): PhysicianLicenseAssessment {
  return {
    valid,
    status,
    provenance,
    jurisdiction,
    validFrom,
    validThrough,
    ...(evidenceId ? { evidenceId } : {}),
  };
}

/**
 * Pure date and provenance decision used by the M40 provider. Production callers always pass
 * `production`; `isolated_test` is for task-owned synthetic test composition only and is never
 * accepted from an HTTP request or runtime environment variable.
 */
export function assessPhysicianLicenseEvidence(
  records: readonly PhysicianLicenseEvidence[],
  request: PhysicianLicenseAssessmentRequest,
  context: PhysicianLicenseAssessmentContext,
): PhysicianLicenseAssessment {
  const jurisdiction = request.jurisdiction.trim().toUpperCase();
  if (
    !/^[A-Z]{2}$/.test(jurisdiction) ||
    !isIsoDate(request.serviceFrom) ||
    !isIsoDate(request.serviceTo) ||
    request.serviceFrom > request.serviceTo
  ) {
    return assessment(false, "missing", null, jurisdiction);
  }

  const matching = records.filter(
    (record) =>
      record.organizationId === request.organizationId &&
      record.physicianId === request.physicianId &&
      record.jurisdiction === jurisdiction,
  );
  const current = matching.filter((record) => record.verificationStatus !== "superseded");
  if (current.length === 0) {
    return matching.length > 0
      ? assessment(false, "superseded", matching.at(-1)?.provenance ?? null, jurisdiction)
      : assessment(false, "missing", null, jurisdiction);
  }
  if (current.length !== 1) return assessment(false, "ambiguous", null, jurisdiction);

  const record = current[0]!;
  if (record.verificationStatus === "synthetic_test") {
    const syntheticAllowed =
      context === "isolated_test" &&
      record.provenance === "synthetic_test" &&
      record.evidenceSourceType === "synthetic_test_fixture" &&
      record.sourceReference !== null &&
      record.recordedBy !== null;
    const dateCoverage =
      isIsoDate(record.validFrom) &&
      isIsoDate(record.validThrough) &&
      record.validFrom <= request.serviceFrom &&
      record.validThrough >= request.serviceTo;
    return assessment(
      syntheticAllowed && dateCoverage,
      record.verificationStatus,
      record.provenance,
      jurisdiction,
      record.validFrom,
      record.validThrough,
      record.id,
    );
  }

  const genuineVerified =
    record.verificationStatus === "verified" &&
    record.provenance === "genuine" &&
    record.evidenceSourceType !== "synthetic_test_fixture" &&
    record.sourceReference !== null &&
    record.verifiedAt !== null &&
    record.verifiedBy !== null &&
    record.recordedBy !== null;
  const dateCoverage =
    isIsoDate(record.validFrom) &&
    isIsoDate(record.validThrough) &&
    record.validFrom <= request.serviceFrom &&
    record.validThrough >= request.serviceTo;

  return assessment(
    genuineVerified && dateCoverage,
    record.verificationStatus,
    record.provenance,
    jurisdiction,
    record.validFrom,
    record.validThrough,
    record.id,
  );
}
