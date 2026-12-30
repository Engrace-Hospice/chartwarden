/**
 * FY2027 hospice CoP — M6 face-to-face R-F2F-05 (telehealth modality, 42 CFR 418.22(a)(4)(ii)) and R-F2F-06
 * (signed clinical-note attestation, § 418.22(b)(4)). PURE unit tests over the validators and the F2F machine.
 * Source: docs/research/FY2027_HOSPICE_COP_RESEARCH.md §3.
 */
import { describe, expect, it } from "vitest";
import type { AdmissionStateError } from "../src/modules/06-admission/state-machines/errors";
import {
  type SignedNoteFacts,
  TELEHEALTH_F2F_ALLOWED_THROUGH,
  TELEHEALTH_F2F_EXCLUSIONS_FROM,
  TELEHEALTH_F2F_POLICY_VERSION,
  type TelehealthEligibilityAttestation,
  buildF2fTelehealthRecord,
  checkF2fModality,
  checkF2fSignedNote,
} from "../src/modules/06-admission/state-machines/f2f-attestation-rules";
import { transitionFaceToFace } from "../src/modules/06-admission/state-machines/face-to-face";

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return (e as AdmissionStateError).code;
  }
  return undefined;
};

const ELIGIBLE: TelehealthEligibilityAttestation = {
  patientInMoratoriumArea: false,
  hospiceUnderEnhancedOversight: false,
  performerMedicareEnrolledOrOptedOut: true,
};

const modality = (
  encounterDate: string,
  telehealthEligibility: TelehealthEligibilityAttestation | null = ELIGIBLE,
  encounterLocation: "telehealth" | "patient_home" | null = "telehealth",
) => code(() => checkF2fModality({ encounterLocation, encounterDate, telehealthEligibility }));

describe("R-F2F-05 checkF2fModality — telehealth sunset and (A)-(C) exclusions", () => {
  it("pins the regulatory dates", () => {
    expect(TELEHEALTH_F2F_ALLOWED_THROUGH).toBe("2027-12-31");
    expect(TELEHEALTH_F2F_EXCLUSIONS_FROM).toBe("2026-01-31");
  });

  it("allows telehealth on 2027-12-31 and refuses it on 2028-01-01 (sunset boundary)", () => {
    expect(modality("2027-12-31")).toBeUndefined();
    expect(modality("2028-01-01")).toBe("F2F_TELEHEALTH_NOT_PERMITTED");
  });

  it("in-person and unrecorded locations are never restricted, even after the sunset", () => {
    expect(modality("2028-06-01", null, "patient_home")).toBeUndefined();
    expect(modality("2028-06-01", null, null)).toBeUndefined();
  });

  it("requires the attestation from 2026-01-31, not before (exclusions boundary)", () => {
    expect(modality("2026-01-30", null)).toBeUndefined();
    expect(modality("2026-01-31", null)).toBe("F2F_TELEHEALTH_ATTESTATION_REQUIRED");
  });

  it.each([
    ["(A) moratorium area", { ...ELIGIBLE, patientInMoratoriumArea: true }],
    ["(B) enhanced oversight", { ...ELIGIBLE, hospiceUnderEnhancedOversight: true }],
    [
      "(C) performer not enrolled / opted out",
      { ...ELIGIBLE, performerMedicareEnrolledOrOptedOut: false },
    ],
  ])("refuses telehealth when %s", (_label, eligibility) => {
    expect(modality("2026-10-15", eligibility)).toBe("F2F_TELEHEALTH_NOT_PERMITTED");
  });

  it("accepts an eligible telehealth encounter inside the window", () => {
    expect(modality("2026-10-15")).toBeUndefined();
  });

  it("is enforced by the F2F machine's recordCompletion", () => {
    const complete = (encounterDate: string, periodStart: string) =>
      code(() =>
        transitionFaceToFace("scheduled", {
          type: "recordCompletion",
          performerRole: "hospice_md",
          periodStart,
          encounterDate,
          hasOverride: false,
          encounterLocation: "telehealth",
          telehealthEligibility: ELIGIBLE,
        }),
      );
    expect(complete("2027-12-20", "2028-01-05")).toBeUndefined();
    expect(complete("2028-01-02", "2028-01-20")).toBe("F2F_TELEHEALTH_NOT_PERMITTED");
  });
});

const PERFORMER = "user-np-1";
const PATIENT = "patient-1";

const CLAIM: TelehealthEligibilityAttestation = {
  ...ELIGIBLE,
  audioVideoTwoWayRealTime: true,
  patientPresent: true,
  platformSource: "external",
  patientLocation: { setting: "patient_home", state: "OR" },
  performerNpi: "1234567893",
  performerEnrollmentBasis: "medicare_enrolled",
  performerEnrollmentVerifiedOn: "2026-10-01",
  oversightVerifiedOn: "2026-10-02",
};
const HOSPICE = {
  organizationId: "org-1",
  organizationLegalName: "Synthetic Org",
  providerEntityId: "pe-1",
  providerLegalName: "Synthetic Hospice",
  ccn: "000000",
  npi: "1234567893",
};
const record = (over: Partial<Parameters<typeof buildF2fTelehealthRecord>[0]> = {}) =>
  buildF2fTelehealthRecord({
    claim: CLAIM,
    performerUserId: PERFORMER,
    actorUserId: PERFORMER,
    performerRole: "hospice_np",
    performerName: "Synthetic Practitioner",
    hospice: HOSPICE,
    today: "2026-10-16",
    attestedAt: "2026-10-16T10:00:00.000Z",
    ...over,
  });
const refusal = (over: Partial<Parameters<typeof buildF2fTelehealthRecord>[0]>) => {
  try {
    record(over);
  } catch (e) {
    const err = e as AdmissionStateError;
    return `${err.code} ${err.message}`;
  }
  return "accepted";
};

describe("telehealth completion evidence (version 2 record)", () => {
  it("records the facts, both identities, the policy version and the attester", () => {
    expect(record()).toEqual({
      ...CLAIM,
      performerNpi: undefined,
      schemaVersion: 2,
      hospice: HOSPICE,
      performer: {
        userId: PERFORMER,
        name: "Synthetic Practitioner",
        role: "hospice_np",
        npi: "1234567893",
      },
      policyVersion: TELEHEALTH_F2F_POLICY_VERSION,
      attestedByUserId: PERFORMER,
      attestedAt: "2026-10-16T10:00:00.000Z",
    });
  });

  it("names the CMS moratorium FAQ revision the answers are given under", () => {
    expect(record().policyVersion).toContain("CMS hospice moratorium FAQ Q15 (rev. 2026-12-21)");
  });

  it("accepts an external platform with no room, and copies no unknown key", () => {
    const r = record({ claim: { ...CLAIM, roomId: "x" } as TelehealthEligibilityAttestation });
    expect(r.platformSource).toBe("external");
    expect(r).not.toHaveProperty("roomId");
  });

  it.each([
    "audioVideoTwoWayRealTime",
    "patientPresent",
    "platformSource",
    "patientLocation",
    "performerNpi",
    "performerEnrollmentBasis",
    "performerEnrollmentVerifiedOn",
    "oversightVerifiedOn",
  ] as const)("refuses favourable answers with no %s, naming it", (key) => {
    const { [key]: _omitted, ...claim } = CLAIM;
    expect(refusal({ claim })).toMatch(new RegExp(`^F2F_TELEHEALTH_EVIDENCE_REQUIRED .*${key}`));
  });

  it("refuses with no attestation at all, even before the 2026-01-31 exclusions", () => {
    expect(refusal({ claim: null })).toMatch(/^F2F_TELEHEALTH_EVIDENCE_REQUIRED /);
  });

  it.each(["audioVideoTwoWayRealTime", "patientPresent"] as const)(
    "refuses %s: false as telehealth",
    (key) => {
      expect(refusal({ claim: { ...CLAIM, [key]: false } })).toMatch(
        /^F2F_TELEHEALTH_NOT_PERMITTED /,
      );
    },
  );

  it.each(["someone-else", ""])("refuses acting user '%s' who is not the performer", (actor) => {
    expect(refusal({ actorUserId: actor })).toMatch(/^F2F_INVALID_PERFORMER /);
  });

  it.each([
    ["a future verification date", { performerEnrollmentVerifiedOn: "2026-10-17" }],
    ["an impossible verification date", { oversightVerifiedOn: "2026-02-30" }],
    ["an NPI that fails its check digit", { performerNpi: "1234567890" }],
    ["a state that is not two letters", { patientLocation: { setting: "alf", state: "Oregon" } }],
  ])("refuses %s", (_label, over) => {
    expect(refusal({ claim: { ...CLAIM, ...over } as TelehealthEligibilityAttestation })).toMatch(
      /^F2F_TELEHEALTH_EVIDENCE_REQUIRED /,
    );
  });

  it.each([
    ["hospice provider identity", { hospice: null }],
    ["hospice provider identity", { hospice: { ...HOSPICE, ccn: " " } }],
    ["performer name", { performerName: null }],
  ])("refuses a missing %s", (item, over) => {
    expect(refusal(over)).toMatch(new RegExp(`^F2F_TELEHEALTH_EVIDENCE_REQUIRED .*${item}`));
  });
});
const NOTE: SignedNoteFacts = {
  encounterId: "enc-1",
  patientId: PATIENT,
  serviceDate: "2026-09-20",
  signed: true,
  signedAt: "2026-09-20T18:00:00.000Z",
  signerUserId: PERFORMER,
  admissionId: "adm-1",
  encounterType: "face_to_face",
  confirmedModality: "video",
  faceToFaceEncounterId: "f2f-1",
  clinicalFindingsComplete: true,
  performerAttestationPresent: true,
  noteVersion: 0,
};
const MATCH = {
  acceptedVersion: 0,
  f2fId: "f2f-1",
  admissionId: "adm-1",
  patientId: PATIENT,
  performerUserId: PERFORMER,
  encounterDate: "2026-09-20",
  encounterLocation: "telehealth",
} as const;
const noteCheck = (
  note: SignedNoteFacts | null,
  over: Partial<Omit<Parameters<typeof checkF2fSignedNote>[0], "note">> = {},
) => code(() => checkF2fSignedNote({ ...MATCH, ...over, note }));

describe("R-F2F-06 checkF2fSignedNote — the § 418.22(b)(4) clinical-note attestation", () => {
  it("accepts a note signed by the performer on the encounter date for the same patient", () => {
    expect(noteCheck(NOTE)).toBeUndefined();
  });

  it.each([
    ["not found", null],
    ["unsigned", { ...NOTE, signed: false, signedAt: null }],
    ["signed flag with no signature date", { ...NOTE, signedAt: null }],
    ["signed by someone other than the performer", { ...NOTE, signerUserId: "user-rn-9" }],
    ["signer unresolved", { ...NOTE, signerUserId: null }],
    ["wrong visit date", { ...NOTE, serviceDate: "2026-09-21" }],
    ["another patient's note", { ...NOTE, patientId: "patient-2" }],
    ["on another admission", { ...NOTE, admissionId: "adm-2" }],
    ["a same-day telephonic note", { ...NOTE, encounterType: "telephonic" }],
    ["a same-day IDG follow-up note", { ...NOTE, encounterType: "idg_followup" }],
    ["a routine visit note", { ...NOTE, encounterType: "routine_visit" }],
    ["linked to another F2F", { ...NOTE, faceToFaceEncounterId: "f2f-2" }],
    ["linked to no F2F", { ...NOTE, faceToFaceEncounterId: null }],
    ["telephonic on a telehealth F2F", { ...NOTE, confirmedModality: "telephonic" }],
    ["in person on a telehealth F2F", { ...NOTE, confirmedModality: "in_person" }],
    ["of unconfirmed modality", { ...NOTE, confirmedModality: null }],
    ["missing its clinical findings", { ...NOTE, clinicalFindingsComplete: false }],
    ["missing the performer attestation", { ...NOTE, performerAttestationPresent: false }],
  ])("refuses a note that is %s", (_label, note) => {
    expect(noteCheck(note as SignedNoteFacts | null)).toBe("F2F_ATTESTATION_NOTE_INVALID");
  });

  it.each([
    ["an addendum was signed after the note was shown", { ...NOTE, noteVersion: 1 }, 0],
    ["no version was accepted", NOTE, null],
  ])("refuses as stale when %s", (_label, note, acceptedVersion) => {
    expect(noteCheck(note, { acceptedVersion })).toBe("F2F_ATTESTATION_NOTE_STALE");
  });

  it("refuses when the F2F has no recorded encounter date", () => {
    expect(noteCheck(NOTE, { encounterDate: null })).toBe("F2F_ATTESTATION_NOTE_INVALID");
  });

  it.each(["patient_home", null] as const)(
    "needs a confirmed in-person note when the encounter location is %s",
    (encounterLocation) => {
      const inPerson = { ...NOTE, confirmedModality: "in_person" } as const;
      expect(noteCheck(inPerson, { encounterLocation })).toBeUndefined();
      expect(noteCheck(NOTE, { encounterLocation })).toBe("F2F_ATTESTATION_NOTE_INVALID");
    },
  );
});

describe("F2F attest — either the narrative or a linked signed note satisfies it", () => {
  const attest = (
    narrative: string | null,
    signedNote: Parameters<typeof checkF2fSignedNote>[0] | null,
  ) =>
    transitionFaceToFace("completed", {
      type: "attest",
      narrative,
      signedNote,
      performerIsActor: true,
    });

  it("a valid linked note attests with NO narrative", () => {
    const t = attest(null, { ...MATCH, note: NOTE });
    expect(t.to).toBe("attested");
  });

  it("an invalid linked note refuses even with a long narrative alongside", () => {
    expect(
      code(() =>
        attest("x".repeat(200), { ...MATCH, note: { ...NOTE, signerUserId: "someone-else" } }),
      ),
    ).toBe("F2F_ATTESTATION_NOTE_INVALID");
  });

  it("the narrative path keeps its >= 100-character minimum", () => {
    expect(code(() => attest("too short", null))).toBe("F2F_ATTESTATION_TOO_SHORT");
    expect(code(() => attest(null, null))).toBe("F2F_ATTESTATION_TOO_SHORT");
    expect(attest("x".repeat(100), null).to).toBe("attested");
  });

  it("the attester must still be the performer on the note path", () => {
    expect(
      code(() =>
        transitionFaceToFace("completed", {
          type: "attest",
          narrative: null,
          signedNote: { ...MATCH, note: NOTE },
          performerIsActor: false,
        }),
      ),
    ).toBe("F2F_INVALID_PERFORMER");
  });
});
