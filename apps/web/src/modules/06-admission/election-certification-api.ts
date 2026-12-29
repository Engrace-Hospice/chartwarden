import type { ApiClient } from "@chartwarden/ui";

/** The three existing detail routes currently publish the same OpenAPI summary response. */
export interface ElectionCertificationResourceDetail {
  id: string;
  state: string;
  version: number;
  patientId?: string | null;
}

export type ElectionStatementDetail = ElectionCertificationResourceDetail;
export type CtiDetail = ElectionCertificationResourceDetail;
/** A face-to-face, with its correction (if requested) and the record it replaces. */
export interface FaceToFaceDetail extends ElectionCertificationResourceDetail {
  encounterDate?: string | null;
  correction?: {
    reason: string;
    createReplacement: boolean;
    requestedByUserId: string;
    requestedAt: string;
    approvedByUserId: string | null;
    approvedAt: string | null;
    replacementFaceToFaceId: string | null;
  } | null;
  correctsFaceToFaceId?: string | null;
  /** The accepted note changed afterwards; it has to be reviewed and accepted again. */
  noteChanged?: boolean;
}

/** The §3.2 `f2f_encounter_location` alphabet (R-F2F-05). */
export type F2fEncounterLocation =
  | "patient_home"
  | "alf"
  | "snf"
  | "ipu"
  | "hospital"
  | "telehealth";

/** The § 418.22(a)(4)(ii) facts the performer attests for a telehealth F2F (the server requires them). */
export interface TelehealthEligibility {
  patientInMoratoriumArea: boolean;
  hospiceUnderEnhancedOversight: boolean;
  performerMedicareEnrolledOrOptedOut: boolean;
  audioVideoTwoWayRealTime?: boolean;
  patientPresent?: boolean;
  platformSource?: "external" | "chartwarden_room";
  patientLocation?: { setting: "patient_home" | "alf" | "snf" | "ipu" | "hospital"; state: string };
  performerNpi?: string;
  performerEnrollmentBasis?: "medicare_enrolled" | "opted_out";
  performerEnrollmentVerifiedOn?: string;
  oversightVerifiedOn?: string;
}

export interface CompleteFaceToFaceInput {
  encounterDate: string;
  encounterLocation: F2fEncounterLocation;
  telehealthEligibility?: TelehealthEligibility;
  ifVersion: number;
}

/** Exactly one source (§ 418.22(b)(4)): a written narrative or a linked signed visit note. */
export type AttestFaceToFaceInput =
  | { attestationNarrative: string; ifVersion: number }
  | { signedNoteEncounterId: string; signedNoteVersion: number; ifVersion: number };

/** A signed M8 visit note that could serve as the F2F attestation (R-F2F-06). */
export interface SignedVisitNote {
  id: string;
  encounterType: string;
  discipline: string;
  serviceDate: string;
  status: string;
  /** The authoring MEMBERSHIP id (what the encounter list returns under this name). */
  authoredByUserId: string;
  signedAt: string | null;
  faceToFaceEncounterId: string | null;
  admissionId: string;
  visitModality?: string | null;
  visitModalityConfirmed?: boolean;
  /** Its signed addenda when listed for acceptance; sent back so a later one refuses the acceptance. */
  noteVersion?: number;
}

/** What a note must match to be offered as one face-to-face row's attestation. */
export interface SignedNoteMatch {
  faceToFaceId: string;
  location: F2fEncounterLocation | null;
  serviceDate: string;
  /** The performer's membership id; null when the viewer is not the performer. */
  authorMembershipId: string | null;
}

const PRIMARY_SIGNED = ["signed", "cosign_pending", "cosigned"];

/** POST /admissions/:id/face-to-face body (R-F2F schedule). */
export interface ScheduleFaceToFaceInput {
  electionPeriodId: string;
  scheduledDate: string;
  windowStart: string;
  windowEnd: string;
  clinicianRole: "hospice_np" | "hospice_md";
  scheduledClinicianId: string;
}

export interface ElectionCertificationApi {
  scheduleFaceToFace(admissionId: string, input: ScheduleFaceToFaceInput): Promise<void>;
  overrideFaceToFaceWindow(id: string, input: { reason: string; ifVersion: number }): Promise<void>;
  getElectionStatement(id: string): Promise<ElectionStatementDetail>;
  getCti(id: string): Promise<CtiDetail>;
  getFaceToFace(id: string): Promise<FaceToFaceDetail>;
  requestFaceToFaceCorrection(
    id: string,
    input: { reason: string; createReplacement: boolean },
  ): Promise<void>;
  approveFaceToFaceCorrection(id: string, input: { ifVersion: number }): Promise<void>;
  completeFaceToFace(id: string, input: CompleteFaceToFaceInput): Promise<void>;
  attestFaceToFace(id: string, input: AttestFaceToFaceInput): Promise<void>;
  /** The patient's notes that can attest this face-to-face (R-F2F-06); the server re-checks each rule. */
  signedNotesOn(patientId: string, match: SignedNoteMatch): Promise<SignedVisitNote[]>;
  /** The patient's face-to-face notes on one day, whatever their status (to open, link or start one). */
  faceToFaceNotesOn(patientId: string, serviceDate: string): Promise<SignedVisitNote[]>;
  /** A new draft face-to-face note already linked to this face-to-face. */
  startFaceToFaceNote(input: StartFaceToFaceNoteInput): Promise<string>;
  linkFaceToFaceNote(encounterId: string, faceToFaceId: string): Promise<void>;
}

export interface StartFaceToFaceNoteInput {
  patientId: string;
  admissionId: string;
  faceToFaceId: string;
  discipline: "md" | "np";
  serviceDate: string;
}

/** The server's machine-readable error code, when the envelope carries one. */
export class FaceToFaceWriteError extends Error {
  constructor(
    readonly code: string | null,
    /** The server's message, kept only where it names the refused item (never a value). */
    readonly detail: string | null = null,
  ) {
    super(code ?? "F2F_WRITE_FAILED");
  }
}

function errorDetail(error: unknown): string | null {
  const message = (error as { error?: { message?: unknown } } | undefined)?.error?.message;
  return typeof message === "string" ? message : null;
}

function errorCode(error: unknown): string | null {
  const code = (error as { error?: { code?: unknown } } | undefined)?.error?.code;
  return typeof code === "string" ? code : null;
}

function detailOrThrow<T extends ElectionCertificationResourceDetail>(
  data: T | undefined,
  error: unknown,
): T {
  if (error || !data) throw new Error("DETAIL_LOAD_FAILED");
  return data;
}

/** Centralized, typed read API for the patient Election & Certification workspace. */
export function createElectionCertificationApi(client: ApiClient): ElectionCertificationApi {
  return {
    async getElectionStatement(id) {
      const { data, error } = await client.GET("/api/v1/election-statements/{id}", {
        params: { path: { id } },
      });
      return detailOrThrow(data, error);
    },

    async getCti(id) {
      const { data, error } = await client.GET("/api/v1/cti/{id}", {
        params: { path: { id } },
      });
      return detailOrThrow(data, error);
    },

    async getFaceToFace(id) {
      const { data, error } = await client.GET("/api/v1/face-to-face/{id}", {
        params: { path: { id } },
      });
      return detailOrThrow(data, error);
    },

    async requestFaceToFaceCorrection(id, input) {
      const { error } = await client.POST("/api/v1/face-to-face/{id}/correction", {
        params: { path: { id } },
        body: input,
      });
      if (error) throw new FaceToFaceWriteError(errorCode(error));
    },

    async approveFaceToFaceCorrection(id, input) {
      const { error } = await client.POST("/api/v1/face-to-face/{id}/correction/approve", {
        params: { path: { id } },
        body: input,
      });
      if (error) throw new FaceToFaceWriteError(errorCode(error));
    },

    async completeFaceToFace(id, input) {
      const { error } = await client.POST("/api/v1/face-to-face/{id}/complete", {
        params: { path: { id } },
        body: input,
      });
      if (error) throw new FaceToFaceWriteError(errorCode(error), errorDetail(error));
    },

    async attestFaceToFace(id, input) {
      const { error } = await client.POST("/api/v1/face-to-face/{id}/attest", {
        params: { path: { id } },
        body: input,
      });
      if (error) throw new FaceToFaceWriteError(errorCode(error));
    },

    async scheduleFaceToFace(admissionId, input) {
      const { error } = await client.POST("/api/v1/admissions/{id}/face-to-face", {
        params: { path: { id: admissionId } },
        body: input,
      });
      if (error) throw new FaceToFaceWriteError(errorCode(error));
    },

    async overrideFaceToFaceWindow(id, input) {
      const { error } = await client.POST("/api/v1/face-to-face/{id}/override-window", {
        params: { path: { id } },
        body: input,
      });
      if (error) throw new FaceToFaceWriteError(errorCode(error));
    },

    async signedNotesOn(patientId, match) {
      const modality = match.location === "telehealth" ? "video" : "in_person";
      const rows = await faceToFaceNotes(client, patientId, match.serviceDate);
      const eligible = rows.filter(
        (n) =>
          PRIMARY_SIGNED.includes(n.status) &&
          n.signedAt !== null &&
          n.faceToFaceEncounterId === match.faceToFaceId &&
          n.visitModalityConfirmed === true &&
          n.visitModality === modality &&
          n.authoredByUserId === match.authorMembershipId,
      );
      return Promise.all(
        eligible.map(async (n) => {
          const { data, error } = await client.GET("/api/v1/encounters/{encounterId}", {
            params: { path: { encounterId: n.id } },
          });
          if (error || !data) throw new Error("NOTES_LOAD_FAILED");
          const addenda = (data as { addenda?: { status: string }[] }).addenda ?? [];
          return { ...n, noteVersion: addenda.filter((a) => a.status === "signed").length };
        }),
      );
    },

    faceToFaceNotesOn(patientId, serviceDate) {
      return faceToFaceNotes(client, patientId, serviceDate);
    },

    async startFaceToFaceNote({ faceToFaceId, ...input }) {
      const { data, error } = await client.POST("/api/v1/encounters", {
        body: { ...input, encounterType: "face_to_face", faceToFaceEncounterId: faceToFaceId },
      });
      if (error || !data) throw new FaceToFaceWriteError(errorCode(error));
      return (data as { id: string }).id;
    },

    async linkFaceToFaceNote(encounterId, faceToFaceId) {
      const { error } = await client.POST("/api/v1/encounters/{encounterId}/face-to-face-link", {
        params: { path: { encounterId } },
        body: { faceToFaceEncounterId: faceToFaceId },
      });
      if (error) throw new FaceToFaceWriteError(errorCode(error));
    },
  };
}

async function faceToFaceNotes(
  client: ApiClient,
  patientId: string,
  serviceDate: string,
): Promise<SignedVisitNote[]> {
  const { data, error } = await client.GET("/api/v1/encounters", {
    params: { query: { patientId, from: serviceDate, to: serviceDate, limit: 50 } },
  });
  if (error || !data) throw new Error("NOTES_LOAD_FAILED");
  const rows = (data as { encounters?: SignedVisitNote[] }).encounters ?? [];
  return rows.filter((n) => n.serviceDate === serviceDate && n.encounterType === "face_to_face");
}
