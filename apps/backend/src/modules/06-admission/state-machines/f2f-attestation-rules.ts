// apps/backend/src/modules/06-admission/state-machines/f2f-attestation-rules.ts — FY2027 CoP update (§2.4
// R-F2F-05 / R-F2F-06). Pure validators for the two 42 CFR 418.22 changes the face-to-face lifecycle
// enforces. Source: docs/research/FY2027_HOSPICE_COP_RESEARCH.md §3.
//
// R-F2F-05 — § 418.22(a)(4)(ii), as revised by CMS-1851-F (effective 2026-10-01): a recertification F2F
// may occur via telecommunications technology "during a PHE ... or through December 31, 2027, whichever is
// later". From 2026-01-31 (CAA 2026 § 6209(f)(1)(B)) telehealth is barred when (A) the patient is in a
// hospice enrollment-moratorium area, (B) the hospice is under enhanced oversight, or (C) the performer is
// neither Medicare-enrolled nor an opt-out practitioner. ChartWarden has no natural home for those three facts
// (no moratorium / oversight flag on `provider_entity`, no practitioner enrollment registry), so they are
// captured as an EXPLICIT ATTESTATION on completion and persisted on the encounter
// (`face_to_face_encounter.telehealth_eligibility`). The PHE branch is not modelled: the sunset is the named
// constant below, to be moved if a PHE is declared.
//
// R-F2F-06 — § 418.22(b)(4) (effective 2025-10-01, FY 2026 rule): the attestation may be a clinical note
// that indicates the encounter occurred, includes its clinical findings and the visit date, and carries the
// performer's signature and signature date. The note is an M8 encounter, validated through the injected
// signed-note reader; when linked, the separate ≥ 100-char narrative is not required.
//
// No IO: every fact is resolved by the caller and passed in.
import type { schema } from "@chartwarden/db";
import type { EncounterType, EncounterVisitModality, LocalDate } from "@chartwarden/types";
import { isNpiCheckDigitValid } from "../discharge/transfer-in";
import { AdmissionStateError, require_ } from "./errors";

/** The §3.2 `f2f_encounter_location` values. */
export const F2F_ENCOUNTER_LOCATIONS = [
  "patient_home",
  "alf",
  "snf",
  "ipu",
  "hospital",
  "telehealth",
] as const;
export type F2fEncounterLocation = (typeof F2F_ENCOUNTER_LOCATIONS)[number];

/**
 * Last encounter date on which a telehealth recertification F2F is permitted (§ 418.22(a)(4)(ii) "through
 * December 31, 2027"). The "or the end of a PHE, whichever is later" branch is NOT modelled — no PHE is in
 * effect; change this constant if one is declared.
 */
export const TELEHEALTH_F2F_ALLOWED_THROUGH: LocalDate = "2027-12-31" as LocalDate;

/** First encounter date the (A)–(C) telehealth exclusions apply to (CAA 2026 § 6209(f)(1)(B)). */
export const TELEHEALTH_F2F_EXCLUSIONS_FROM: LocalDate = "2026-01-31" as LocalDate;

/** The rule text the answers are given under; stored with each telehealth completion. */
export const TELEHEALTH_F2F_POLICY_VERSION =
  "42CFR418.22(a)(4)(ii); CMS-1851-F; CAA2026-6209(f); CMS hospice moratorium FAQ Q15 (rev. 2026-12-21)";

export const F2F_PLATFORM_SOURCES = ["external", "chartwarden_room"] as const;
export const F2F_ENROLLMENT_BASES = ["medicare_enrolled", "opted_out"] as const;
/** Where the patient physically was during a telehealth encounter. */
export const F2F_PATIENT_SETTINGS = ["patient_home", "alf", "snf", "ipu", "hospital"] as const;

/**
 * The completing clinician's attestation of the three § 418.22(a)(4)(ii)(A)–(C) facts. Each is answered
 * explicitly; there is no default. The optional keys are required to complete a telehealth encounter
 * ({@link buildF2fTelehealthRecord}); they stay optional here so a missing one is refused by name.
 */
export interface TelehealthEligibilityAttestation {
  /** (A) the patient is located in an area subject to a hospice enrollment moratorium. */
  readonly patientInMoratoriumArea: boolean;
  /** (B) the hospice is subject to enhanced oversight under § 1866(j)(3). */
  readonly hospiceUnderEnhancedOversight: boolean;
  /** (C) the performer is Medicare-enrolled under § 1866(j) OR is an opt-out practitioner. */
  readonly performerMedicareEnrolledOrOptedOut: boolean;
  /** § 418.22(a)(4)(ii): the encounter used two-way, real-time audio and video. */
  readonly audioVideoTwoWayRealTime?: boolean;
  readonly patientPresent?: boolean;
  readonly platformSource?: (typeof F2F_PLATFORM_SOURCES)[number];
  readonly patientLocation?: {
    readonly setting: (typeof F2F_PATIENT_SETTINGS)[number];
    readonly state: string;
  };
  readonly performerNpi?: string;
  readonly performerEnrollmentBasis?: (typeof F2F_ENROLLMENT_BASES)[number];
  readonly performerEnrollmentVerifiedOn?: LocalDate;
  readonly oversightVerifiedOn?: LocalDate;
}

/** The hospice entity as stored on the day of completion. */
export type F2fHospiceIdentity = schema.F2fTelehealthEvidenceRecord["hospice"];

function evidence<T>(value: T | null | undefined, item: string): T {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) {
    throw new AdmissionStateError(
      "F2F_TELEHEALTH_EVIDENCE_REQUIRED",
      `Telehealth face-to-face evidence is missing or invalid: ${item}`,
    );
  }
  return value;
}

/** A real calendar date that is not after `today`. */
function verificationDate(value: string | undefined, item: string, today: LocalDate): string {
  const date = evidence(value, item);
  const at = Date.parse(`${date}T00:00:00Z`);
  const real = !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === date;
  return evidence(real && date <= today ? date : null, item);
}

/**
 * The version-2 record of a telehealth completion. Only the performer may record one, every fact and both
 * identities must be present, and audio-video or presence answered "no" is not a telehealth face-to-face.
 * Built key by key: nothing the caller adds is stored.
 */
export function buildF2fTelehealthRecord(input: {
  readonly claim: TelehealthEligibilityAttestation | null;
  readonly performerUserId: string;
  readonly actorUserId: string;
  readonly performerRole: "hospice_md" | "hospice_np";
  readonly performerName: string | null;
  readonly hospice: F2fHospiceIdentity | null;
  readonly today: LocalDate;
  readonly attestedAt: string;
}): schema.F2fTelehealthEvidenceRecord {
  require_(
    input.actorUserId !== "" && input.actorUserId === input.performerUserId,
    "F2F_INVALID_PERFORMER",
    "Only the clinician who performed a telehealth face-to-face can record it",
  );
  const c = evidence(input.claim, "the telehealth attestation");
  require_(
    evidence(c.audioVideoTwoWayRealTime, "audioVideoTwoWayRealTime") === true,
    "F2F_TELEHEALTH_NOT_PERMITTED",
    "A telehealth face-to-face requires two-way, real-time audio and video (42 CFR 418.22(a)(4)(ii))",
  );
  require_(
    evidence(c.patientPresent, "patientPresent") === true,
    "F2F_TELEHEALTH_NOT_PERMITTED",
    "A telehealth face-to-face requires the patient to be present",
  );
  const location = evidence(c.patientLocation, "patientLocation");
  const setting = evidence(
    F2F_PATIENT_SETTINGS.find((s) => s === location.setting),
    "patientLocation.setting",
  );
  const state = evidence(
    /^[A-Z]{2}$/.test(location.state) ? location.state : null,
    "patientLocation.state",
  );
  const npi = evidence(c.performerNpi, "performerNpi");
  evidence(isNpiCheckDigitValid(npi) ? npi : null, "performerNpi");
  const hospiceItem = "hospice provider identity";
  const hospice = evidence(input.hospice, hospiceItem);
  return {
    schemaVersion: 2,
    patientInMoratoriumArea: c.patientInMoratoriumArea,
    hospiceUnderEnhancedOversight: c.hospiceUnderEnhancedOversight,
    performerMedicareEnrolledOrOptedOut: c.performerMedicareEnrolledOrOptedOut,
    audioVideoTwoWayRealTime: true,
    patientPresent: true,
    platformSource: evidence(
      F2F_PLATFORM_SOURCES.find((s) => s === c.platformSource),
      "platformSource",
    ),
    patientLocation: { setting, state },
    performerEnrollmentBasis: evidence(
      F2F_ENROLLMENT_BASES.find((b) => b === c.performerEnrollmentBasis),
      "performerEnrollmentBasis",
    ),
    performerEnrollmentVerifiedOn: verificationDate(
      c.performerEnrollmentVerifiedOn,
      "performerEnrollmentVerifiedOn",
      input.today,
    ),
    oversightVerifiedOn: verificationDate(
      c.oversightVerifiedOn,
      "oversightVerifiedOn",
      input.today,
    ),
    hospice: {
      organizationId: evidence(hospice.organizationId, hospiceItem),
      organizationLegalName: evidence(hospice.organizationLegalName, hospiceItem),
      providerEntityId: evidence(hospice.providerEntityId, hospiceItem),
      providerLegalName: evidence(hospice.providerLegalName, hospiceItem),
      ccn: evidence(hospice.ccn, hospiceItem),
      npi: evidence(hospice.npi, hospiceItem),
    },
    performer: {
      userId: input.performerUserId,
      name: evidence(input.performerName, "performer name"),
      role: input.performerRole,
      npi,
    },
    policyVersion: TELEHEALTH_F2F_POLICY_VERSION,
    attestedByUserId: input.actorUserId,
    attestedAt: input.attestedAt,
  };
}

/**
 * R-F2F-05 — validate the encounter modality. In-person locations always pass. Telehealth requires an
 * encounter on or before {@link TELEHEALTH_F2F_ALLOWED_THROUGH}; from {@link TELEHEALTH_F2F_EXCLUSIONS_FROM}
 * it also requires the (A)–(C) attestation with no disqualifying answer.
 */
export function checkF2fModality(input: {
  readonly encounterLocation: F2fEncounterLocation | null;
  readonly encounterDate: LocalDate;
  readonly telehealthEligibility: TelehealthEligibilityAttestation | null;
}): void {
  if (input.encounterLocation !== "telehealth") return;
  require_(
    input.encounterDate <= TELEHEALTH_F2F_ALLOWED_THROUGH,
    "F2F_TELEHEALTH_NOT_PERMITTED",
    `A telehealth recertification face-to-face is permitted only through ${TELEHEALTH_F2F_ALLOWED_THROUGH} (42 CFR 418.22(a)(4)(ii)); record an in-person encounter`,
  );
  if (input.encounterDate < TELEHEALTH_F2F_EXCLUSIONS_FROM) return;
  const e = input.telehealthEligibility;
  if (e === null) {
    throw new AdmissionStateError(
      "F2F_TELEHEALTH_ATTESTATION_REQUIRED",
      "A telehealth face-to-face requires the 42 CFR 418.22(a)(4)(ii)(A)-(C) eligibility attestation",
    );
  }
  require_(
    !e.patientInMoratoriumArea,
    "F2F_TELEHEALTH_NOT_PERMITTED",
    "Telehealth face-to-face is not permitted: the patient is in a hospice enrollment moratorium area (42 CFR 418.22(a)(4)(ii)(A))",
  );
  require_(
    !e.hospiceUnderEnhancedOversight,
    "F2F_TELEHEALTH_NOT_PERMITTED",
    "Telehealth face-to-face is not permitted: the hospice is subject to enhanced oversight (42 CFR 418.22(a)(4)(ii)(B))",
  );
  require_(
    e.performerMedicareEnrolledOrOptedOut,
    "F2F_TELEHEALTH_NOT_PERMITTED",
    "Telehealth face-to-face is not permitted: the performer is neither Medicare-enrolled nor an opt-out practitioner (42 CFR 418.22(a)(4)(ii)(C))",
  );
}

/** The facts the M8 signed-note reader returns for one encounter (no narrative, no PHI beyond ids). */
export interface SignedNoteFacts {
  readonly encounterId: string;
  readonly patientId: string;
  /** Org-local date the visit occurred (`encounter.service_date`). */
  readonly serviceDate: LocalDate;
  /** True when the note reached primary signature and is not voided. */
  readonly signed: boolean;
  /** The primary signature instant (`encounter.signed_at`), ISO; null when unsigned. */
  readonly signedAt: string | null;
  /** The M1 user who authored and signed the note; null when the author membership cannot be resolved. */
  readonly signerUserId: string | null;
  readonly admissionId: string;
  readonly encounterType: EncounterType;
  /** How the visit was delivered, only when a clinician confirmed it; null otherwise. */
  readonly confirmedModality: EncounterVisitModality | null;
  /** The F2F row the note is linked to (`encounter.face_to_face_encounter_id`). */
  readonly faceToFaceEncounterId: string | null;
  /** The note's clinical findings (prognostic indicators) section is completed. */
  readonly clinicalFindingsComplete: boolean;
  /** The note's face-to-face attestation section is completed. */
  readonly performerAttestationPresent: boolean;
  /** How many signed addenda the note has; it changes whenever the signed content does. */
  readonly noteVersion: number;
}

/**
 * R-F2F-06 — a linked clinical note satisfies § 418.22(b)(4) only when it is a signed face-to-face note linked
 * to THIS F2F row, for the same patient and admission, signed by the F2F performer, documenting a visit on the
 * encounter date, delivered as the row says (video for telehealth, otherwise in person), with its clinical
 * findings and performer attestation completed. `note === null` means the reader found no such encounter.
 */
export function checkF2fSignedNote(input: {
  readonly note: SignedNoteFacts | null;
  readonly f2fId: string;
  readonly patientId: string;
  readonly admissionId: string;
  readonly performerUserId: string;
  readonly encounterDate: LocalDate | null;
  readonly encounterLocation: F2fEncounterLocation | null;
  /** The version the performer was shown; the note must still be at it. */
  readonly acceptedVersion: number | null;
}): void {
  const { note } = input;
  const must = (condition: boolean, message: string): void =>
    require_(condition, "F2F_ATTESTATION_NOTE_INVALID", message);
  if (note === null) {
    throw new AdmissionStateError(
      "F2F_ATTESTATION_NOTE_INVALID",
      "The linked clinical note was not found",
    );
  }
  must(
    note.patientId === input.patientId,
    "The linked clinical note belongs to a different patient",
  );
  must(
    note.admissionId === input.admissionId,
    "The linked clinical note belongs to a different admission",
  );
  must(note.signed && note.signedAt !== null, "The linked clinical note is not signed");
  must(
    note.signerUserId !== null && note.signerUserId === input.performerUserId,
    "The linked clinical note was not signed by the face-to-face performer",
  );
  must(
    input.encounterDate !== null && note.serviceDate === input.encounterDate,
    "The linked clinical note's visit date does not match the face-to-face encounter date",
  );
  must(
    note.encounterType === "face_to_face",
    "The linked clinical note is not a face-to-face note",
  );
  must(
    note.faceToFaceEncounterId === input.f2fId,
    "The linked clinical note is not linked to this face-to-face encounter",
  );
  must(
    note.confirmedModality === (input.encounterLocation === "telehealth" ? "video" : "in_person"),
    "The linked clinical note's confirmed visit modality does not match the face-to-face encounter",
  );
  must(
    note.clinicalFindingsComplete,
    "The linked clinical note has no completed clinical findings",
  );
  must(note.performerAttestationPresent, "The linked clinical note has no performer attestation");
  require_(
    note.noteVersion === input.acceptedVersion,
    "F2F_ATTESTATION_NOTE_STALE",
    "The linked clinical note changed since it was shown; review it and accept it again",
  );
}
