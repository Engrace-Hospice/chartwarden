import { randomUUID } from "node:crypto";
import type { DbClient } from "@chartwarden/db";
import * as schema from "@chartwarden/db/schema";
import { sql } from "drizzle-orm";

const STAGING_BOOTSTRAP_ROLE = "m40_staging_synthetic_bootstrap";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$/;

export interface StagingSyntheticPhysicianLicenseInput {
  readonly organizationId: string;
  readonly canonicalPhysicianId: string;
  readonly jurisdiction: string;
  readonly validFrom: string;
  readonly validThrough: string;
  readonly sourceReference: string;
  readonly actorUserId: string;
}

/**
 * M40-owned write capability for isolated staging fixtures. The caller must already hold the
 * separately provisioned NOLOGIN m40_staging_synthetic_bootstrap role; this never routes through
 * the genuine manual-verification service or the ordinary chartwarden_app role.
 */
export async function provisionStagingSyntheticPhysicianLicenseEvidence(
  tx: DbClient,
  input: StagingSyntheticPhysicianLicenseInput,
): Promise<{ readonly evidenceId: string }> {
  const jurisdiction = input.jurisdiction.trim().toUpperCase();
  const validDay = (value: string) => {
    if (!ISO_DATE.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  };
  if (
    !/^[A-Z]{2}$/.test(jurisdiction) ||
    !validDay(input.validFrom) ||
    !validDay(input.validThrough) ||
    input.validFrom > input.validThrough ||
    !SOURCE_REFERENCE.test(input.sourceReference) ||
    !input.organizationId ||
    !input.canonicalPhysicianId ||
    !input.actorUserId
  ) {
    throw new Error("staging M40 synthetic license input is invalid");
  }

  const identityResult = await tx.execute(sql`
    SELECT current_database() AS database_name, current_user AS role_name,
           current_setting('app.org_id', true) AS organization_id
  `);
  const identity = (
    identityResult as unknown as {
      rows?: readonly {
        database_name: string;
        role_name: string;
        organization_id: string | null;
      }[];
    }
  ).rows?.[0];
  if (
    !identity ||
    identity.role_name !== STAGING_BOOTSTRAP_ROLE ||
    !/^cw_stedi_test_[a-z0-9][a-z0-9-]{2,39}$/.test(identity.database_name) ||
    identity.organization_id !== input.organizationId
  ) {
    throw new Error("staging M40 synthetic license setup is unavailable");
  }

  const evidenceId = randomUUID();
  await tx.insert(schema.mdmPhysicianLicenseEvidence).values({
    id: evidenceId,
    organizationId: input.organizationId,
    canonicalPhysicianId: input.canonicalPhysicianId,
    licenseState: jurisdiction,
    validFrom: input.validFrom,
    validThrough: input.validThrough,
    verificationStatus: "synthetic_test",
    evidenceSourceType: "synthetic_test_fixture",
    sourceReference: input.sourceReference,
    provenance: "synthetic_test",
    recordedBy: input.actorUserId,
  });
  return { evidenceId };
}
