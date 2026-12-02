// apps/backend/src/modules/03-authorization/break-glass-patient.ts — the patient an invoke names must be there (CW-AC-03, #1220).
//
// `POST /api/v1/breakglass` used to accept any uuid: M3 reads no patient table, so a glass could name an id that is no patient of
// the organization. It disclosed nothing (RLS returns no row) but, on a patient-keyed route, wrote a critical access row that counts
// toward the heavy-use alert. The invoke now asks M5's id-only existence read (`PatientReader.existenceById`, #1205) before it opens
// anything: the organization's own patient, and not one the eraser has tombstoned.
//
// What the seam guarantees, and so what the refusal can promise: the read is org-scoped behind RLS with an explicit organization
// predicate, so an absent id, another tenant's patient and (here) an erased patient all answer the same (`null` or `destroyed`), and
// the route turns all three into the one 404. It loads no identity and no identifier, follows no merge redirect, and compares the id
// as Postgres does (a uuid is case-insensitive). A merged-away id still counts as a patient, as it does for every other consumer: its
// survivor is the live chart and a glass opens the chart of the id it names. The reader is resolved per call, so a late-wired seam is
// picked up, and an unbound deny-stub throws, which is a 500 and never "exists".
import { type PatientReader, isLivePatient } from "@chartwarden/types";

/** Does `patientId` name a live (not erased) patient of `organizationId`? */
export type BreakGlassPatientExists = (
  organizationId: string,
  patientId: string,
) => Promise<boolean>;

/** The `patientExists` port over M5's id-only existence read. */
export function breakGlassPatientExistsOver(
  reader: () => Pick<PatientReader, "existenceById">,
): BreakGlassPatientExists {
  return async (organizationId, patientId) =>
    isLivePatient(await reader().existenceById({ organizationId, id: patientId }));
}
