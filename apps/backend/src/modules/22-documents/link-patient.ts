import { type DbClient, schema } from "@chartwarden/db";
import { NotFoundError, type OrgId } from "@chartwarden/types";
import { and, eq } from "drizzle-orm";

/** #641 — a link names a patient that exists in this org. (Admission/patient agreement is checked at the route
 *  through M6's `AdmissionStatusReader` seam: M22 may not read M6's table.) */
export async function assertLinkPatient(
  tx: DbClient,
  organizationId: OrgId,
  patientId: string | null | undefined,
): Promise<void> {
  if (!patientId) return;
  const [p] = await tx
    .select({ id: schema.patients.id })
    .from(schema.patients)
    .where(
      and(eq(schema.patients.id, patientId), eq(schema.patients.organizationId, organizationId)),
    )
    .limit(1);
  if (!p) throw new NotFoundError("patient");
}
