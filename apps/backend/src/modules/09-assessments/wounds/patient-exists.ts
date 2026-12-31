// apps/backend/src/modules/09-assessments/wounds/patient-exists.ts — WF09 (CW-AC-54): a wound is registered only for a patient that exists
// in the caller's own organisation.
//
// `wound.patient_id` has no foreign key (M9 reads no M5 table), and the registration route authorises on `assessment.author` and the caseload
// predicate alone, so without this a clinician could register a wound against a uuid that names no patient of the organisation. M5's
// `PatientReader` seam answers (an org-scoped read behind RLS, so another tenant's patient answers the same as an absent one). It opens its own
// tenant context, so the check runs OUTSIDE any open transaction. The seam fails closed: an unbound registry entry is a deny stub that throws,
// which surfaces as a 500, never as "exists".
import { NotFoundError, type PatientReader, isLivePatient } from "@chartwarden/types";
import { getSeam } from "../../../bootstrap/index";

/** What the wound services ask of M5: whether the patient exists in the organisation. */
export interface WoundPatientReader {
  exists(input: { readonly organizationId: string; readonly patientId: string }): Promise<boolean>;
}

/** The production reader: M5's seam through the M1 registry, resolved per call so a late-wired seam is picked up; the deny-stub fails closed. */
export const seamWoundPatientReader: WoundPatientReader = woundPatientReaderOver({
  existenceById: (input) => getSeam("PatientReader").existenceById(input),
});

/**
 * A reader over M5's id-only `PatientReader.existenceById` (#1205): two flags, no identity read, no merge redirect. An absent id, another tenant's
 * patient (RLS) and an erased patient (`destroyed`) all answer the same refusal. A merged-away id is refused too: a wound filed under a retired id
 * would be invisible to every read keyed on the survivor. Postgres compares the uuid case-insensitively, so the id is passed as asked.
 */
export function woundPatientReaderOver(
  reader: Pick<PatientReader, "existenceById">,
): WoundPatientReader {
  return {
    exists: async ({ organizationId, patientId }) => {
      const found = await reader.existenceById({ organizationId, id: patientId });
      return isLivePatient(found) && !found?.merged;
    },
  };
}

/** The reader the in-memory service uses when a test names none: it has no patient table, so every patient exists. Never wired in production. */
export const everyWoundPatientExists: WoundPatientReader = { exists: async () => true };

/** Throws the one 404 an unknown patient answers (the caller's organisation only; no distinction for another tenant's patient). */
export async function assertPatientExists(
  patients: WoundPatientReader,
  input: { readonly organizationId: string; readonly patientId: string },
): Promise<void> {
  if (!(await patients.exists(input))) throw new NotFoundError("patient", input.patientId);
}
